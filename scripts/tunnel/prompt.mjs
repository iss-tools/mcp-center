import readline from 'node:readline/promises'

const interactive = Boolean(process.stdin.isTTY)

/**
 * 整段提问共用一个 readline 实例：多次开关会让提前输入（typeahead）丢失，
 * Ctrl+C / Ctrl+D 也会以 AbortError 的形式把栈吐到终端上。
 */
let promptRl = null

function promptInterface(onCancel) {
  if (promptRl) return promptRl
  promptRl = readline.createInterface({ input: process.stdin, output: process.stdout })
  promptRl.on('SIGINT', () => {
    closePrompt()
    process.stdout.write('\n')
    onCancel('已取消，未做任何改动。')
  })
  return promptRl
}

export function closePrompt() {
  if (!promptRl) return
  const rl = promptRl
  promptRl = null
  rl.close()
}

/** 返回 null 表示用户取消（Ctrl+D / EOF），调用方自行决定退出方式。 */
async function ask(question, onCancel) {
  try {
    return (await promptInterface(onCancel).question(question)).trim()
  } catch {
    return null
  }
}

/** hostname 只接受裸域名：协议、路径、端口都交给 ingress 之外的层去处理。 */
export function validateHostname(value) {
  if (!value || value.startsWith('-')) return '请输入域名本身，例如 mcp.example.com'
  if (/^[a-z]+:\/\//i.test(value)) return '不要带协议前缀，只填域名，例如 mcp.example.com'
  if (/[/:?#\s]/.test(value)) return '只填主机名，不要带路径、端口或查询串'
  if (!value.includes('.')) return '看起来不像完整域名（缺少点号）'
  return null
}

async function askHostname({ log, usageError }) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const answer = await ask('\n固定域名（需已托管在 Cloudflare，例如 mcp.example.com）: ', usageError)
    if (answer === null) usageError('已取消，未做任何改动。')
    const problem = validateHostname(answer)
    if (!problem) return answer
    log(problem)
  }
  return usageError('多次输入都不像域名，已退出。可用 pnpm run tunnel -- --hostname <域名> 直接指定。')
}

/**
 * 让用户选入口方式，并在需要时先把授权准备好。
 * 选择结果写回 options.hostname（空 = 临时域名）。
 */
export async function resolveTarget(engine, options, { log, usageError, fail }) {
  if (options.hostname) {
    const problem = validateHostname(options.hostname)
    if (problem) usageError(problem)
  } else if (!options.quick) {
    if (!interactive) {
      usageError(
        '当前不是交互式终端，请显式指定：pnpm run tunnel -- --quick 或 pnpm run tunnel -- --hostname mcp.example.com'
      )
    }

    process.stdout.write(
      [
        '',
        '请选择公网入口方式：',
        '  1) 随机临时域名  *.trycloudflare.com，不用 Cloudflare 账号，进程退出即失效',
        '  2) 命名隧道      固定域名，重启后不变；需要一次 Cloudflare 浏览器授权',
        ''
      ].join('\n')
    )

    let choice = ''
    let chosen = false
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const answer = await ask('输入 1 或 2 [1]: ', usageError)
      if (answer === null) usageError('已取消，未做任何改动。')
      if (answer === '' || answer === '1' || answer === '2') {
        choice = answer || '1'
        chosen = true
        break
      }
      log('只能输入 1 或 2（回车等于 1）')
    }
    if (!chosen) usageError('没有选择入口方式，已退出。')

    if (choice === '2') {
      log('命名隧道需要 Cloudflare 授权：浏览器里选一次域名并确认即可，授权会缓存在 ~/.cloudflared/cert.pem')
      options.hostname = await askHostname({ log, usageError })
    }
  }

  // 提问结束就交还终端，后面中继与 cloudflared 的输出不该被 readline 接管。
  closePrompt()

  if (!options.hostname) return

  log('检查 Cloudflare 授权…')
  try {
    await engine.ensureCloudflareAuth({
      allowInteractiveLogin: interactive,
      onLog: (message) => log(message)
    })
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
}
