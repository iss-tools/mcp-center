import { spawn } from 'node:child_process'

// On Windows pnpm is a .cmd shim: Node >= 18.20 refuses to spawn it without a
// shell (EINVAL), so the child processes below go through cmd.exe there.
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
const useShell = process.platform === 'win32'
const children = []
let shuttingDown = false

function run(script, extraEnv = {}) {
  const child = spawn(pnpm, ['run', script], {
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
    shell: useShell
  })
  children.push(child)
  child.on('exit', (code) => {
    if (!shuttingDown && code && code !== 0) {
      console.error(`[dev] ${script} 退出，代码 ${code}`)
      void shutdown(code)
    }
  })
  return child
}

/** pnpm.cmd runs under cmd.exe, whose own children survive a plain SIGTERM on Windows. */
function killTree(child) {
  if (child.exitCode !== null) return Promise.resolve()
  if (process.platform === 'win32' && child.pid) {
    return new Promise((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      })
      killer.once('exit', () => resolve())
      killer.once('error', () => resolve())
    })
  }
  if (!child.killed) child.kill('SIGTERM')
  return Promise.resolve()
}

async function shutdown(code = 0) {
  if (shuttingDown) return
  shuttingDown = true
  await Promise.all(children.map((child) => killTree(child)))
  process.exit(code)
}

process.on('SIGINT', () => void shutdown(0))
process.on('SIGTERM', () => void shutdown(0))

run('dev:worker')
run('dev:center', { MCP_CENTER_NO_AUTO_RELAY: '1' })
run('dev:web')
