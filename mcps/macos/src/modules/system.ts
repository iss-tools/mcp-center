import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getRunner, readFileAsBase64, resolveLocalPath, type MacOsContext } from '../runner.js'
import { macosOcrImage } from './vision.js'

export async function macosScreenshot(
  input: { dest?: string; display?: number; ocr?: boolean; languages?: string[]; returnBase64?: boolean } = {},
  ctx: MacOsContext = {}
) {
  const dest = input.dest
    ? resolveLocalPath(input.dest, { workspace: ctx.workspace, mustExist: false })
    : path.join(os.tmpdir(), `mcp-screenshot-${Date.now()}.png`)
  fs.mkdirSync(path.dirname(dest), { recursive: true })

  const args = ['-x']
  if (typeof input.display === 'number') {
    args.push('-D', String(input.display))
  }
  args.push(dest)

  await getRunner(ctx).exec('/usr/sbin/screencapture', args, {
    timeoutMs: ctx.timeoutMs ?? 15_000,
    label: 'screencapture'
  })

  const base64Payload = input.returnBase64 && fs.existsSync(dest) ? readFileAsBase64(dest, 'image/png') : undefined

  if (input.ocr) {
    const ocrResult = await macosOcrImage({ file: dest, languages: input.languages }, ctx)
    return { path: dest, ocr: ocrResult, ...(base64Payload ?? {}) }
  }
  return { path: dest, ...(base64Payload ?? {}) }
}

export async function macosAppsList(_input: Record<string, never>, ctx: MacOsContext = {}) {
  const script = `
var se = Application("System Events");
var procs = se.applicationProcesses.whose({backgroundOnly: false})();
var out = [];
for (var i = 0; i < procs.length; i++) {
  var p = procs[i];
  out.push({
    name: p.name(),
    bundleId: p.bundleIdentifier() || "",
    frontmost: Boolean(p.frontmost()),
    visible: Boolean(p.visible())
  });
}
JSON.stringify(out);`
  const raw = await getRunner(ctx).runJxa(script, {
    timeoutMs: ctx.timeoutMs ?? 10_000,
    label: 'System Events apps'
  })
  const apps = JSON.parse(raw.trim() || '[]')
  return { count: apps.length, apps }
}

export async function macosAppOpen(input: { app: string; target?: string }, ctx: MacOsContext = {}) {
  const args = ['-a', input.app]
  if (input.target) args.push(input.target)
  await getRunner(ctx).exec('/usr/bin/open', args, {
    timeoutMs: ctx.timeoutMs ?? 10_000,
    label: 'open -a'
  })
  return { opened: true, app: input.app, target: input.target ?? null }
}

export async function macosWindowsList(input: { app?: string } = {}, ctx: MacOsContext = {}) {
  const filter = input.app ? `var targetApp = ${JSON.stringify(input.app)};` : 'var targetApp = null;'
  const script = `
var se = Application("System Events");
${filter}
var procs = targetApp
  ? se.applicationProcesses.whose({name: targetApp})()
  : se.applicationProcesses.whose({backgroundOnly: false})();
var out = [];
for (var i = 0; i < procs.length; i++) {
  var p = procs[i];
  var appName = p.name();
  var wins = [];
  try { wins = p.windows(); } catch (e) { continue; }
  for (var j = 0; j < wins.length; j++) {
    var w = wins[j];
    var pos = [0, 0];
    var sz = [0, 0];
    try { pos = w.position(); } catch (e) {}
    try { sz = w.size(); } catch (e) {}
    out.push({
      app: appName,
      title: (function() { try { return w.name() || ""; } catch (e) { return ""; } })(),
      x: pos[0],
      y: pos[1],
      width: sz[0],
      height: sz[1]
    });
  }
}
JSON.stringify(out);`
  const raw = await getRunner(ctx).runJxa(script, {
    timeoutMs: ctx.timeoutMs ?? 15_000,
    label: 'System Events windows'
  })
  const windows = JSON.parse(raw.trim() || '[]')
  return { count: windows.length, windows }
}

export async function macosSystemStatus(_input: Record<string, never>, ctx: MacOsContext = {}) {
  const runner = getRunner(ctx)
  const [battRaw, swRaw, audioDarkRaw] = await Promise.all([
    runner.exec('/usr/bin/pmset', ['-g', 'batt'], { timeoutMs: 5_000, label: 'pmset' }).catch(() => ''),
    runner.exec('/usr/bin/sw_vers', [], { timeoutMs: 5_000, label: 'sw_vers' }).catch(() => ''),
    runner
      .runJxa(
        `
var app = Application.currentApplication();
app.includeStandardAdditions = true;
var vol = app.getVolumeSettings();
var dark = false;
try { dark = Boolean(Application("System Events").appearancePreferences.darkMode()); } catch (e) {}
JSON.stringify({
  outputVolume: vol.outputVolume,
  outputMuted: Boolean(vol.outputMuted),
  darkMode: dark
});`,
        { timeoutMs: 5_000, label: 'system status' }
      )
      .catch(() => '{}')
  ])

  const osInfo: Record<string, string> = {}
  for (const line of swRaw.split('\n')) {
    const idx = line.indexOf(':')
    if (idx > 0) osInfo[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
  }

  let audioDark: Record<string, unknown>
  try {
    audioDark = JSON.parse(audioDarkRaw.trim() || '{}')
  } catch {
    audioDark = {}
  }

  return {
    os: osInfo,
    battery: battRaw.trim(),
    ...audioDark
  }
}

export async function macosSetVolume(input: { volume?: number; muted?: boolean }, ctx: MacOsContext = {}) {
  const parts: string[] = []
  if (typeof input.volume === 'number') {
    const clamped = Math.max(0, Math.min(100, Math.round(input.volume)))
    parts.push(`set volume output volume ${clamped}`)
  }
  if (typeof input.muted === 'boolean') {
    parts.push(`set volume output muted ${input.muted ? 'true' : 'false'}`)
  }
  if (parts.length === 0) throw new Error('请至少提供 volume 或 muted 参数')
  await getRunner(ctx).runAppleScript(parts.join('\n'), {
    timeoutMs: ctx.timeoutMs ?? 5_000,
    label: 'set volume'
  })
  return { updated: true, volume: input.volume ?? null, muted: input.muted ?? null }
}

export async function macosSetAppearance(input: { mode: 'dark' | 'light' | 'toggle' }, ctx: MacOsContext = {}) {
  const expr =
    input.mode === 'toggle'
      ? 'se.appearancePreferences.darkMode = !se.appearancePreferences.darkMode();'
      : `se.appearancePreferences.darkMode = ${input.mode === 'dark' ? 'true' : 'false'};`
  const script = `
var se = Application("System Events");
${expr}
JSON.stringify({ darkMode: Boolean(se.appearancePreferences.darkMode()) });`
  const raw = await getRunner(ctx).runJxa(script, {
    timeoutMs: ctx.timeoutMs ?? 5_000,
    label: 'appearance'
  })
  return JSON.parse(raw.trim())
}
