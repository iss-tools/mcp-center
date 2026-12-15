import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isApprovalSoundEnabled,
  playApprovalSound,
  resetApprovalSoundForTest,
  setApprovalSoundEnabled
} from '../src/lib/approval-sound.js'

describe('approval-sound', () => {
  const storage = new Map<string, string>()

  beforeEach(() => {
    storage.clear()
    resetApprovalSoundForTest()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value)
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('默认开启提示音，并支持持久化静音开关', () => {
    expect(isApprovalSoundEnabled()).toBe(true)
    setApprovalSoundEnabled(false)
    expect(isApprovalSoundEnabled()).toBe(false)
    setApprovalSoundEnabled(true)
    expect(isApprovalSoundEnabled()).toBe(true)
  })

  it('静音时不播放，开启时通过 Web Audio 合成双音提示', () => {
    const start = vi.fn()
    const stop = vi.fn()
    const connect = vi.fn()
    const resume = vi.fn(async () => undefined)

    class MockAudioContext {
      state = 'suspended'
      currentTime = 1
      destination = {}
      resume = resume
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime: vi.fn() },
          connect,
          start,
          stop
        }
      }
      createGain() {
        return {
          gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
          connect
        }
      }
    }

    vi.stubGlobal('window', { AudioContext: MockAudioContext })

    setApprovalSoundEnabled(false)
    expect(playApprovalSound()).toBe(false)
    expect(start).not.toHaveBeenCalled()

    setApprovalSoundEnabled(true)
    expect(playApprovalSound()).toBe(true)
    expect(resume).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledTimes(2)
    expect(stop).toHaveBeenCalledTimes(2)
  })
})
