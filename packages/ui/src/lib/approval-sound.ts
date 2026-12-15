const SOUND_STORAGE_KEY = 'mcp-center:approval-sound'

type AudioContextCtor = typeof AudioContext

let sharedContext: AudioContext | null = null
let unlockBound = false

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null
  const win = window as Window & { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor }
  return win.AudioContext ?? win.webkitAudioContext ?? null
}

function getAudioContext(): AudioContext | null {
  if (sharedContext) return sharedContext
  const Ctor = audioContextCtor()
  if (!Ctor) return null
  try {
    sharedContext = new Ctor()
    return sharedContext
  } catch {
    return null
  }
}

/** 读取提示音开关；默认开启，异常环境（隐私模式/单测）安全回退为开启。 */
export function isApprovalSoundEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true
    const raw = localStorage.getItem(SOUND_STORAGE_KEY)
    return raw !== 'off'
  } catch {
    return true
  }
}

export function setApprovalSoundEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(SOUND_STORAGE_KEY, enabled ? 'on' : 'off')
  } catch {
    // ignore storage errors
  }
}

/**
 * 在首次用户交互时解锁 AudioContext，避免浏览器自动播放策略拦截后续异步到达的审批提示音。
 */
export function bindApprovalSoundUnlock(): () => void {
  if (typeof window === 'undefined' || unlockBound) return () => undefined
  unlockBound = true

  const unlock = () => {
    const ctx = getAudioContext()
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined)
    }
    cleanup()
  }

  const cleanup = () => {
    window.removeEventListener('pointerdown', unlock, true)
    window.removeEventListener('keydown', unlock, true)
    unlockBound = false
  }

  window.addEventListener('pointerdown', unlock, { capture: true, passive: true })
  window.addEventListener('keydown', unlock, { capture: true, passive: true })
  return cleanup
}

/**
 * 播放一段清脆的双音提示音（C6 → E6），纯 Web Audio 合成，无需外置音频文件。
 */
export function playApprovalSound(force = false): boolean {
  if (!force && !isApprovalSoundEnabled()) return false
  const ctx = getAudioContext()
  if (!ctx) return false

  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined)
    }

    const now = ctx.currentTime
    const notes: { freq: number; start: number; duration: number }[] = [
      { freq: 1046.5, start: now, duration: 0.14 },
      { freq: 1318.5, start: now + 0.11, duration: 0.22 }
    ]

    for (const note of notes) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'triangle'
      osc.frequency.setValueAtTime(note.freq, note.start)

      gain.gain.setValueAtTime(0.0001, note.start)
      gain.gain.exponentialRampToValueAtTime(0.18, note.start + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0001, note.start + note.duration)

      osc.connect(gain)
      gain.connect(ctx.destination)

      osc.start(note.start)
      osc.stop(note.start + note.duration + 0.02)
    }
    return true
  } catch {
    return false
  }
}

/** 仅供单元测试重置内部 AudioContext 状态。 */
export function resetApprovalSoundForTest(): void {
  sharedContext = null
  unlockBound = false
}
