import { spawn, type ChildProcess } from 'node:child_process'

import { ensureCloudflared } from './cloudflared.js'
import { cloudflareCertPath, hasCloudflareAuth } from './tunnel.js'

export interface CloudflareLoginStatus {
  state: 'idle' | 'pending' | 'done' | 'failed'
  /** Authorization page handed to the browser; shown as a fallback link in the console. */
  url?: string
  startedAt?: string
  finishedAt?: string
  error?: string
}

const LOGIN_TIMEOUT_MS = 10 * 60_000
const URL_WAIT_MS = 25_000
const LINK_RE = /https:\/\/[^\s"'<>]+/g

/** cloudflared 会在日志里打印授权地址；只认它，别把无关链接当成授权页。 */
function extractLoginUrl(text: string): string | undefined {
  const matches = text.match(LINK_RE)
  if (!matches) return undefined
  const preferred = matches.find((item) => /argotunnel|dash\.cloudflare\.com|cloudflareaccess/i.test(item))
  return preferred ?? matches[0]
}

function tail(text: string, lines = 6): string {
  return text.trim().split('\n').slice(-lines).join(' ')
}

/**
 * 控制台里的 Cloudflare 授权。
 *
 * 与 CLI 的区别只有一件事：这里 **绝不能** 用 `stdio: 'inherit'` —— 执行端的
 * stdout 就是 MCP 的 JSON-RPC 通道，子进程继承后写一个字节都会让客户端收到
 * 无法解析的报文（表现为 -32001）。所以改成管道捕获输出，从日志里取出授权
 * 地址回传给前端：浏览器由用户在页面上点开，凭据写盘后再回传成功。
 *
 * 真正的「点确认」必须在浏览器里由账号持有人完成，这一步无法脚本化；
 * 但除此之外的下载、拉起、等待、校验都不需要用户再开终端。
 */
export class CloudflareLogin {
  private child?: ChildProcess
  private state: CloudflareLoginStatus['state'] = 'idle'
  private url?: string
  private startedAt?: string
  private finishedAt?: string
  private error?: string
  private output = ''
  private timer?: NodeJS.Timeout
  private watcher?: NodeJS.Timeout

  constructor(private readonly onChange: () => void) {}

  status(): CloudflareLoginStatus {
    // cert.pem 可能由终端里的另一条命令写入：状态以磁盘为准，避免「界面说未授权」。
    // 这里只读取、不改状态——get() 会在渲染状态时调用本方法，写状态会触发递归 publish。
    const settled = this.state === 'pending' && hasCloudflareAuth()
    return {
      state: settled ? 'done' : this.state,
      url: settled ? undefined : this.url,
      startedAt: this.startedAt,
      finishedAt: settled ? new Date().toISOString() : this.finishedAt,
      error: settled ? undefined : this.error
    }
  }

  /** 已授权就直接返回 done；正在等授权则复用同一次会话。 */
  async start(): Promise<CloudflareLoginStatus> {
    if (hasCloudflareAuth()) {
      this.state = 'done'
      this.url = undefined
      this.error = undefined
      this.finishedAt = new Date().toISOString()
      return this.status()
    }
    if (this.state === 'pending' && this.child) return this.status()

    const binary = await ensureCloudflared()
    this.reset()
    this.state = 'pending'
    this.startedAt = new Date().toISOString()

    const child = spawn(binary.path, ['tunnel', 'login'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.child = child

    const collect = (chunk: Buffer): void => {
      this.output = `${this.output}${chunk.toString()}`.slice(-8_000)
      if (!this.url) {
        const found = extractLoginUrl(this.output)
        if (found) {
          this.url = found
          this.onChange()
        }
      }
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)

    child.on('error', (cause) => {
      this.error = `无法启动 cloudflared：${cause.message}`
      this.finish('failed')
    })

    child.on('exit', (code) => {
      if (this.state !== 'pending') return
      if (hasCloudflareAuth()) {
        this.finish('done')
        return
      }
      this.error = `授权未完成（cloudflared 退出 code ${code ?? 0}）${this.output ? `：${tail(this.output, 3)}` : ''}`
      this.finish('failed')
    })

    this.timer = setTimeout(() => {
      if (this.state !== 'pending') return
      this.error = '授权等待超时（10 分钟），请重试'
      this.finish('failed')
    }, LOGIN_TIMEOUT_MS)
    this.timer.unref?.()

    // 授权地址一般 1–2 秒内出现；等不到也先回执，前端仍可通过按钮重试。
    this.watcher = setInterval(() => {
      if (this.state !== 'pending') return
      if (hasCloudflareAuth()) this.finish('done')
    }, 1_000)
    this.watcher.unref?.()

    await this.waitForUrl(URL_WAIT_MS)
    return this.status()
  }

  dispose(): void {
    if (this.state === 'pending') this.kill()
    this.clear()
  }

  private waitForUrl(timeoutMs: number): Promise<void> {
    if (this.url || this.state !== 'pending') return Promise.resolve()
    return new Promise((resolve) => {
      const deadline = setTimeout(resolve, timeoutMs)
      deadline.unref?.()
      const tick = setInterval(() => {
        if (this.url || this.state !== 'pending') {
          clearInterval(tick)
          clearTimeout(deadline)
          resolve()
        }
      }, 150)
      tick.unref?.()
    })
  }

  private reset(): void {
    this.clear()
    this.url = undefined
    this.error = undefined
    this.output = ''
    this.finishedAt = undefined
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer)
    if (this.watcher) clearInterval(this.watcher)
    this.timer = undefined
    this.watcher = undefined
  }

  private finish(state: 'done' | 'failed'): void {
    this.state = state
    this.finishedAt = new Date().toISOString()
    this.clear()
    // 无论是成功、失败还是超时，都收掉残留的 cloudflared 子进程。
    this.kill()
    this.onChange()
  }

  private kill(): void {
    const child = this.child
    this.child = undefined
    if (!child || child.killed) return
    try {
      child.kill('SIGTERM')
    } catch {
      /* 已经退出 */
    }
  }
}

/** 授权凭据路径，供状态展示使用。 */
export function cloudflareAuthPath(): string {
  return cloudflareCertPath()
}
