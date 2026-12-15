import { nextTick } from 'vue'
import { describe, expect, it } from 'vitest'
import {
  createCenterApi,
  DEFAULT_API_ENDPOINTS,
  type CenterApi,
  type CenterRealtimeClient,
  type CenterRealtimeEvent
} from '@/lib/api'
import { createCenterClient } from '@/composables/useCenter'
import { configureI18n, setLocaleMessages, useI18n } from '@/composables/useI18n'
import { configureTheme, useTheme } from '@/composables/useTheme'
import type { LogEntry, StatePayload } from '@/types'

describe('UI i18n, theme & custom transport integration', () => {
  it('supports custom i18n message overrides and sync storage adapter', async () => {
    const store = new Map<string, string>()
    configureI18n({
      persist: true,
      syncDocumentLang: false,
      storage: {
        get: () => store.get('locale') ?? null,
        set: (value) => {
          store.set('locale', value)
        }
      },
      messages: {
        en: {
          'nav.api': 'Custom Open API'
        }
      }
    })

    const i18n = useI18n()
    i18n.setLocale('en')
    await nextTick()

    expect(i18n.t('nav.api')).toBe('Custom Open API')
    expect(store.get('locale')).toBe('en')

    setLocaleMessages(undefined)
    expect(i18n.t('nav.api')).toBe('Open API')
  })

  it('supports async StorageAdapter for i18n and theme', async () => {
    const asyncStore = new Map<string, string>([
      ['locale', 'ja'],
      ['theme', 'light']
    ])

    configureI18n({
      persist: true,
      syncDocumentLang: false,
      storage: {
        get: async () => asyncStore.get('locale') ?? null,
        set: async (value) => {
          asyncStore.set('locale', value)
        }
      }
    })

    configureTheme({
      persist: true,
      syncDocument: false,
      storage: {
        get: async () => asyncStore.get('theme') ?? null,
        set: async (value) => {
          asyncStore.set('theme', value)
        }
      }
    })

    await new Promise((resolve) => setTimeout(resolve, 10))
    await nextTick()

    expect(useI18n().preference.value).toBe('ja')
    expect(useTheme().preference.value).toBe('light')
  })

  it('supports custom CenterApi and CenterRealtimeClient implementations', async () => {
    const listeners = new Set<(event: CenterRealtimeEvent) => void>()
    const statusListeners = new Set<(connected: boolean) => void>()
    let connectedFlag = false

    const customRealtime: CenterRealtimeClient = {
      connect() {
        connectedFlag = true
        statusListeners.forEach((fn) => fn(true))
      },
      disconnect() {
        connectedFlag = false
        statusListeners.forEach((fn) => fn(false))
      },
      onMessage(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      onStatusChange(listener) {
        statusListeners.add(listener)
        return () => statusListeners.delete(listener)
      }
    }

    const fakeSnapshot = {
      config: { locale: 'en', theme: 'dark', plugins: {} },
      status: { pendingApprovals: 0 },
      servers: [],
      endpoints: [],
      catalog: [],
      plugins: [],
      approvals: [],
      logs: [],
      tools: []
    } as unknown as StatePayload

    const customApi: CenterApi = {
      ...createCenterApi({ baseUrl: '' }),
      endpoints: DEFAULT_API_ENDPOINTS,
      getState: async () => fakeSnapshot,
      getApprovals: async () => ({ pending: [], history: [] })
    }

    const client = createCenterClient({
      api: customApi,
      realtime: customRealtime
    })
    expect(client.api).toBe(customApi)
    expect(client.realtime).toBe(customRealtime)

    await client.start()
    expect(connectedFlag).toBe(true)
    expect(client.connected.value).toBe(true)
    expect(client.state.value).toStrictEqual(fakeSnapshot)

    const testLog: LogEntry = {
      id: 'log-1',
      time: new Date().toISOString(),
      level: 'info',
      tool: 'probe_echo',
      operation: 'read',
      message: 'realtime log delivered'
    }
    listeners.forEach((fn) => fn({ type: 'log', data: testLog }))
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(client.logs.value[0]?.id).toBe('log-1')

    client.stop()
    expect(connectedFlag).toBe(false)
    expect(client.connected.value).toBe(false)
  })
})
