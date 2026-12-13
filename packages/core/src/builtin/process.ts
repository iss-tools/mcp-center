import { spawn } from 'node:child_process'

/**
 * 后台任务以 detached 方式启动，pid 同时也是进程组 id。
 * 向负 pid 发信号可以整棵进程树一起结束，Windows 则通过 taskkill /T 递归终止。
 */
export function killJobTree(pid: number): void {
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    return
  }
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      return
    }
  }
  setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // already gone
      }
    }
  }, 1500).unref?.()
}
