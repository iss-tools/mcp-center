import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadDesktopPrefs, normalizeDesktopPrefs, saveDesktopPrefs } from '../src/prefs'
import {
  DesktopServerManager,
  buildDesktopPath,
  buildServerEnv,
  resolveConfiguredUiPort,
  resolveRuntimePaths,
  type ManagedProcess
} from '../src/server-manager'

describe('electron server-manager', () => {
  it('resolves monorepo paths when unpackaged', () => {
    const paths = resolveRuntimePaths({
      isPackaged: false,
      appDir: '/repo/apps/electron',
      resourcesPath: '/ignored'
    })

    expect(paths.serverEntry).toBe(path.join('/repo/apps', 'server', 'dist', 'index.js'))
    expect(paths.workerEntry).toBe(path.join('/repo/apps', 'worker', 'dist', 'index.js'))
    expect(paths.webDist).toBe(path.join('/repo/apps', 'web', 'dist'))
  })

  it('resolves bundled resource paths when packaged', () => {
    const paths = resolveRuntimePaths({
      isPackaged: true,
      appDir: '/Applications/MCP Center.app/Contents/Resources/app.asar',
      resourcesPath: '/Applications/MCP Center.app/Contents/Resources'
    })

    expect(paths.serverEntry).toBe('/Applications/MCP Center.app/Contents/Resources/server/index.mjs')
    expect(paths.workerEntry).toBe('/Applications/MCP Center.app/Contents/Resources/worker/index.mjs')
    expect(paths.webDist).toBe('/Applications/MCP Center.app/Contents/Resources/web')
  })

  it('does not override MCP_CENTER_UI_PORT unless explicitly pinned', () => {
    const paths = {
      serverEntry: '/res/server/index.mjs',
      workerEntry: '/res/worker/index.mjs',
      webDist: '/res/web'
    }

    const unpinned = buildServerEnv({
      baseEnv: { PATH: '/usr/bin', MCP_CENTER_UI_PORT: '9000' },
      paths,
      uiPort: 8899,
      forceUiPort: false,
      workspace: '/tmp/demo',
      platform: 'darwin',
      home: '/Users/tester'
    })
    expect(unpinned.MCP_CENTER_UI_PORT).toBeUndefined()
    expect(unpinned.MCP_CENTER_UI_DIST).toBe('/res/web')
    expect(unpinned.MCP_CENTER_RELAY_ENTRY).toBe('/res/worker/index.mjs')
    expect(unpinned.MCP_CENTER_WORKSPACE).toBe('/tmp/demo')
    expect(unpinned.PATH?.split(path.delimiter)).toContain('/opt/homebrew/bin')
    expect(unpinned.PATH?.split(path.delimiter)).toContain('/Users/tester/.local/bin')

    const pinned = buildServerEnv({
      baseEnv: { PATH: '/usr/bin' },
      paths,
      uiPort: 9900,
      forceUiPort: true,
      platform: 'darwin',
      home: '/Users/tester'
    })
    expect(pinned.MCP_CENTER_UI_PORT).toBe('9900')
  })

  it('resolves uiPort from config.json when not pinned by env', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-electron-port-'))
    const configFile = path.join(dir, 'config.json')
    fs.writeFileSync(configFile, JSON.stringify({ uiPort: 9123 }), 'utf8')

    try {
      expect(resolveConfiguredUiPort({ env: {}, configFile })).toEqual({ port: 9123, pinned: false })
      expect(resolveConfiguredUiPort({ env: { MCP_CENTER_UI_PORT: '9200' }, configFile })).toEqual({
        port: 9200,
        pinned: true
      })
      expect(resolveConfiguredUiPort({ explicitPort: 9300, env: { MCP_CENTER_UI_PORT: '9200' }, configFile })).toEqual({
        port: 9300,
        pinned: true
      })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('merges desktop PATH entries without duplicates on darwin', () => {
    const merged = buildDesktopPath('/usr/bin:/usr/local/bin', 'darwin', '/Users/demo')
    const parts = (merged ?? '').split(path.delimiter)
    expect(parts[0]).toBe('/usr/bin')
    expect(parts[1]).toBe('/usr/local/bin')
    expect(parts).toContain('/opt/homebrew/bin')
    expect(parts).toContain('/Users/demo/.local/bin')
    expect(new Set(parts).size).toBe(parts.length)
  })

  it('uses 127.0.0.1 origin and reuses running server', async () => {
    const probe = vi.fn(async () => true)
    const launch = vi.fn()
    const manager = new DesktopServerManager({
      paths: { serverEntry: '/unused', workerEntry: '/unused', webDist: '/unused' },
      uiPort: 9401,
      probe,
      launch
    })

    expect(manager.origin).toBe('http://127.0.0.1:9401')
    const url = await manager.ensureStarted()
    expect(url).toBe('http://127.0.0.1:9401')
    expect(probe).toHaveBeenCalledWith('http://127.0.0.1:9401')
    expect(launch).not.toHaveBeenCalled()
  })

  it('detects premature exit with code 0 during startup', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-electron-entry-'))
    const serverEntry = path.join(dir, 'index.js')
    fs.writeFileSync(serverEntry, '', 'utf8')

    try {
      const emitter = new EventEmitter()
      const proc: ManagedProcess = {
        stdout: null,
        stderr: null,
        on: (event, listener) => {
          emitter.on(event, listener)
        },
        once: (event, listener) => {
          emitter.once(event, listener)
        },
        kill: vi.fn(() => true)
      }

      const manager = new DesktopServerManager({
        paths: { serverEntry, workerEntry: serverEntry, webDist: dir },
        uiPort: 9402,
        startTimeoutMs: 5000,
        probe: async () => false,
        launch: () => {
          queueMicrotask(() => emitter.emit('exit', 0))
          return proc
        }
      })

      await expect(manager.ensureStarted()).rejects.toThrow(/code 0/)
      expect(manager.owned).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stops and kills the process on startup timeout', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-electron-timeout-'))
    const serverEntry = path.join(dir, 'index.js')
    fs.writeFileSync(serverEntry, '', 'utf8')

    try {
      const emitter = new EventEmitter()
      const postMessage = vi.fn()
      const kill = vi.fn(() => {
        emitter.emit('exit', 1)
        return true
      })
      const proc: ManagedProcess = {
        stdout: null,
        stderr: null,
        on: (event, listener) => {
          emitter.on(event, listener)
        },
        once: (event, listener) => {
          emitter.once(event, listener)
        },
        postMessage,
        kill
      }

      const manager = new DesktopServerManager({
        paths: { serverEntry, workerEntry: serverEntry, webDist: dir },
        uiPort: 9403,
        startTimeoutMs: 60,
        stopTimeoutMs: 40,
        probe: async () => false,
        launch: () => proc
      })

      await expect(manager.ensureStarted()).rejects.toThrow(/http:\/\/127\.0\.0\.1:9403.*超时/)
      expect(postMessage).toHaveBeenCalledWith({ type: 'shutdown' })
      expect(kill).toHaveBeenCalledTimes(1)
      expect(manager.owned).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('sends postMessage shutdown first and skips kill when process exits gracefully', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-electron-stop-'))
    const serverEntry = path.join(dir, 'index.js')
    fs.writeFileSync(serverEntry, '', 'utf8')

    try {
      const emitter = new EventEmitter()
      let probeCount = 0
      const postMessage = vi.fn((msg: unknown) => {
        if ((msg as { type?: string })?.type === 'shutdown') {
          queueMicrotask(() => emitter.emit('exit', 0))
        }
      })
      const kill = vi.fn(() => true)
      const proc: ManagedProcess = {
        stdout: null,
        stderr: null,
        on: (event, listener) => {
          emitter.on(event, listener)
        },
        once: (event, listener) => {
          emitter.once(event, listener)
        },
        postMessage,
        kill
      }

      const manager = new DesktopServerManager({
        paths: { serverEntry, workerEntry: serverEntry, webDist: dir },
        uiPort: 9404,
        stopTimeoutMs: 500,
        probe: async () => {
          probeCount += 1
          return probeCount >= 2
        },
        launch: () => proc
      })

      await manager.ensureStarted()
      expect(manager.owned).toBe(true)

      await manager.stop()
      expect(postMessage).toHaveBeenCalledWith({ type: 'shutdown' })
      expect(kill).not.toHaveBeenCalled()
      expect(manager.owned).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('electron desktop prefs', () => {
  it('persists and clamps window bounds and tray preference', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-electron-prefs-'))
    const file = path.join(dir, 'desktop-prefs.json')
    try {
      expect(loadDesktopPrefs(file)).toEqual({
        minimizeToTray: true,
        launchAtLogin: false,
        approvalPopup: true
      })

      saveDesktopPrefs(file, {
        minimizeToTray: false,
        launchAtLogin: true,
        approvalPopup: false,
        windowBounds: { x: 100, y: 120, width: 1440, height: 900 }
      })
      expect(loadDesktopPrefs(file)).toEqual({
        minimizeToTray: false,
        launchAtLogin: true,
        approvalPopup: false,
        windowBounds: { x: 100, y: 120, width: 1440, height: 900 }
      })

      expect(normalizeDesktopPrefs({ windowBounds: { width: 300, height: 200 } })).toEqual({
        minimizeToTray: true,
        launchAtLogin: false,
        approvalPopup: true,
        windowBounds: { width: 960, height: 640 }
      })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
