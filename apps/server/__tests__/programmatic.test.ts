import { describe, expect, it } from 'vitest'
import type { AppConfig, LogEntry } from '@iss-ai/mcp-center-shared'
import type { CommandRecord } from '@iss-ai/mcp-center-mcp-kit'
import * as serverPkg from '../src/index.js'

describe('@iss-ai/mcp-center programmatic exports', () => {
  it('exports embeddable server APIs without triggering CLI side effects on import', () => {
    expect(typeof serverPkg.startMcpCenter).toBe('function')
    expect(typeof serverPkg.createFileConfigStore).toBe('function')
    expect(typeof serverPkg.AuditLogger).toBe('function')
    expect(typeof serverPkg.CommandHistoryStore).toBe('function')
    expect(typeof serverPkg.startControlServer).toBe('function')
    expect(typeof serverPkg.dispatchApiV1).toBe('function')
    expect(typeof serverPkg.buildOpenApiSpec).toBe('function')
    expect(typeof serverPkg.uiDistDir).toBe('function')
    expect(Array.isArray(serverPkg.builtinMcps)).toBe(true)
    const expectedBuiltins =
      process.platform === 'darwin'
        ? ['files', 'shell', 'git', 'search', 'translate', 'tts', 'barcode', 'apple', 'macos']
        : ['files', 'shell', 'git', 'search', 'translate', 'tts', 'barcode']
    expect(serverPkg.builtinMcps.map((m) => m.id)).toEqual(expectedBuiltins)
  })

  it('supports injecting in-memory ConfigStore, AuditStore and CommandStore without disk writes', async () => {
    let saved: AppConfig | null = null
    let saveCount = 0
    const logs: LogEntry[] = []
    const logListeners = new Set<(entry: LogEntry) => void>()
    const commands: CommandRecord[] = []

    const memoryConfigStore: serverPkg.ConfigStore = {
      location: 'memory://mcp-center-test',
      load: () => saved,
      save: (cfg) => {
        saved = cfg
        saveCount += 1
      }
    }

    const memoryAuditStore: serverPkg.AuditStore = {
      log(input) {
        const entry: LogEntry = {
          ...input,
          id: `mem-${logs.length + 1}`,
          time: input.time ?? new Date().toISOString()
        }
        logs.push(entry)
        logListeners.forEach((fn) => fn(entry))
        return entry
      },
      recent: (limit = 200) => logs.slice(-limit).reverse(),
      clear: () => {
        logs.length = 0
      },
      onLog: (listener) => {
        logListeners.add(listener)
        return () => logListeners.delete(listener)
      }
    }

    const memoryCommandStore: serverPkg.CommandStore = {
      record: (entry) => {
        commands.push(entry)
      },
      dates: () => [],
      list: () => commands.slice().reverse()
    }

    const instance = await serverPkg.startMcpCenter({
      control: false,
      stdio: false,
      relay: false,
      writeRuntimeInfo: false,
      watchConfig: false,
      silent: true,
      configStore: memoryConfigStore,
      auditStore: memoryAuditStore,
      commandStore: memoryCommandStore
    })

    try {
      expect(saveCount).toBeGreaterThanOrEqual(1)
      expect(instance.runtime.statusSummary().configPath).toBe('memory://mcp-center-test')

      instance.runtime.updateConfig({ locale: 'en', theme: 'dark' })
      expect(saved?.locale).toBe('en')
      expect(saved?.theme).toBe('dark')
      expect(saveCount).toBeGreaterThanOrEqual(2)

      instance.runtime.logger.log({
        level: 'info',
        tool: 'probe_echo',
        operation: 'read',
        message: 'memory audit ok'
      })
      expect(logs.some((item) => item.message === 'memory audit ok')).toBe(true)

      instance.runtime.commandHistory.record({
        id: 'cmd-1',
        time: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        command: 'echo hi',
        cwd: '/tmp',
        mode: 'foreground',
        status: 'done',
        exitCode: 0
      })
      expect(instance.runtime.commandHistory.list()).toHaveLength(1)
    } finally {
      await instance.close()
    }
  })
})
