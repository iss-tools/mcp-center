import type { MessageKey } from '@/i18n/messages'
import type { ServerEntry, ServerTransport } from '@/types'

type Translate = (key: MessageKey) => string

export function isServerActive(entry: ServerEntry): boolean {
  return entry.enabled && entry.expose
}

export function serverStatusText(t: Translate, value?: string): string {
  if (value === 'connecting') return t('common.status.connecting')
  if (value === 'ready') return t('common.status.ready')
  if (value === 'auth_required') return t('common.status.authRequired')
  if (value === 'error') return t('common.status.error')
  if (value === 'disabled') return t('common.status.disabled')
  return t('common.status.idle')
}

export function serverStatusTone(statusValue?: string): string {
  if (statusValue === 'ready') return 'bg-emerald-50 text-emerald-700 border-emerald-200'
  if (statusValue === 'connecting') return 'bg-amber-50 text-amber-700 border-amber-200'
  if (statusValue === 'auth_required') return 'bg-violet-50 text-violet-700 border-violet-200'
  if (statusValue === 'error') return 'bg-rose-50 text-rose-700 border-rose-200'
  return 'bg-slate-50 text-slate-600 border-slate-200'
}

export function serverTransportTone(transport: ServerTransport): string {
  if (transport === 'builtin') return 'bg-indigo-50 text-indigo-700 border-indigo-200'
  if (transport === 'stdio') return 'bg-sky-50 text-sky-700 border-sky-200'
  return 'bg-teal-50 text-teal-700 border-teal-200'
}

export function serverTransportLabel(t: Translate, transport: ServerTransport): string {
  if (transport === 'builtin') return t('common.builtin')
  return transport
}

export function serverSourceOf(t: Translate, entry: ServerEntry): string {
  if (entry.transport === 'builtin') return t('mcps.builtinSource')
  if (entry.transport === 'stdio') return [entry.command, ...(entry.args ?? [])].filter(Boolean).join(' ')
  return entry.url ?? ''
}
