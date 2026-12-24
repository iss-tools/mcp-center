import { escapeAppleScript, getRunner, type MacOsContext } from '../runner.js'

export async function macosClipboardRead(_input: Record<string, never>, ctx: MacOsContext = {}) {
  const text = await getRunner(ctx).exec('/usr/bin/pbpaste', [], {
    timeoutMs: ctx.timeoutMs ?? 5_000,
    label: 'pbpaste'
  })
  return { text, length: text.length }
}

export async function macosClipboardWrite(input: { text: string }, ctx: MacOsContext = {}) {
  await getRunner(ctx).exec('/usr/bin/pbcopy', [], {
    stdin: input.text,
    timeoutMs: ctx.timeoutMs ?? 5_000,
    label: 'pbcopy'
  })
  return { written: true, length: input.text.length }
}

export async function macosNotify(
  input: { message: string; title?: string; subtitle?: string; sound?: string },
  ctx: MacOsContext = {}
) {
  const parts = [`display notification "${escapeAppleScript(input.message)}"`]
  if (input.title) parts.push(`with title "${escapeAppleScript(input.title)}"`)
  if (input.subtitle) parts.push(`subtitle "${escapeAppleScript(input.subtitle)}"`)
  if (input.sound) parts.push(`sound name "${escapeAppleScript(input.sound)}"`)
  await getRunner(ctx).runAppleScript(parts.join(' '), {
    timeoutMs: ctx.timeoutMs ?? 5_000,
    label: 'Notification'
  })
  return { sent: true, title: input.title ?? null, message: input.message }
}

export async function macosSay(input: { text: string; voice?: string; rate?: number }, ctx: MacOsContext = {}) {
  const args: string[] = []
  if (input.voice) args.push('-v', input.voice)
  if (typeof input.rate === 'number') args.push('-r', String(input.rate))
  args.push(input.text)
  await getRunner(ctx).exec('/usr/bin/say', args, {
    timeoutMs: ctx.timeoutMs ?? 60_000,
    label: 'say'
  })
  return { spoken: true, length: input.text.length }
}

export async function macosShortcutsList(input: { folder?: string } = {}, ctx: MacOsContext = {}) {
  const args = ['list']
  if (input.folder) args.push('--folder-name', input.folder)
  const out = await getRunner(ctx).exec('/usr/bin/shortcuts', args, {
    timeoutMs: ctx.timeoutMs ?? 15_000,
    label: 'shortcuts list'
  })
  const shortcuts = out
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  return { count: shortcuts.length, shortcuts }
}

export async function macosShortcutsRun(input: { name: string; inputText?: string }, ctx: MacOsContext = {}) {
  const args = ['run', input.name, '--output-path', '-']
  if (input.inputText !== undefined) {
    args.push('--input-path', '-')
  }
  const output = await getRunner(ctx).exec('/usr/bin/shortcuts', args, {
    stdin: input.inputText,
    timeoutMs: ctx.timeoutMs ?? 60_000,
    label: `shortcuts run "${input.name}"`
  })
  return { name: input.name, output: output.trim() }
}
