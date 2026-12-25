import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { escapeJxa, getRunner, readFileAsBase64, resolveLocalPath, runMacOsLane, type MacOsContext } from '../runner.js'
import type {
  MacOsAppInfo,
  MacOsAppOpenResult,
  MacOsAppQuitResult,
  MacOsAppsInstalledResult,
  MacOsAppsListResult,
  MacOsDisplayInfo,
  MacOsDisplaysListResult,
  MacOsScreenshotResult,
  MacOsSetAppearanceResult,
  MacOsSetVolumeResult,
  MacOsSystemStatusResult,
  MacOsWindowInfo,
  MacOsWindowManageResult,
  MacOsWindowsListResult
} from '../types.js'
import { macosOcrImage } from './vision.js'

const STALE_SCREENSHOT_MS = 60 * 60_000

function cleanupStaleTempScreenshots(): void {
  try {
    const tmpDir = os.tmpdir()
    const cutoff = Date.now() - STALE_SCREENSHOT_MS
    for (const name of fs.readdirSync(tmpDir)) {
      if (!name.startsWith('mcp-screenshot-') || !name.endsWith('.png')) continue
      const full = path.join(tmpDir, name)
      try {
        const st = fs.statSync(full)
        if (st.mtimeMs < cutoff) fs.rmSync(full, { force: true })
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

async function resolveWindowId(app: string, titleContains: string | undefined, ctx: MacOsContext): Promise<number> {
  const script = `
ObjC.import("CoreGraphics");
ObjC.import("Foundation");
var targetApp = "${escapeJxa(app.toLowerCase())}";
var needle = ${titleContains ? JSON.stringify(titleContains.toLowerCase()) : 'null'};
var list = ObjC.deepUnwrap($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0)) || [];
var fallback = null;
var matched = null;
for (var i = 0; i < list.length; i++) {
  var item = list[i];
  var owner = String(item.kCGWindowOwnerName || "").toLowerCase();
  var layer = Number(item.kCGWindowLayer || 0);
  if (layer !== 0 || owner !== targetApp) continue;
  var winId = Number(item.kCGWindowNumber || 0);
  if (!winId) continue;
  var title = String(item.kCGWindowName || "").toLowerCase();
  if (needle) {
    if (title.indexOf(needle) !== -1) { matched = winId; break; }
  } else {
    matched = winId;
    break;
  }
  if (fallback === null) fallback = winId;
}
JSON.stringify({ windowId: matched !== null ? matched : fallback });`
  const raw = await getRunner(ctx).runJxa(script, {
    timeoutMs: ctx.timeoutMs ?? 10_000,
    label: 'CGWindowList lookup'
  })
  const parsed = JSON.parse(raw.trim() || '{}') as { windowId?: number | null }
  if (!parsed.windowId) {
    throw new Error(`未找到应用「${app}」当前可见的窗口，无法按窗口截屏`)
  }
  return parsed.windowId
}

export async function macosScreenshot(
  input: {
    dest?: string
    display?: number
    region?: { x: number; y: number; width: number; height: number }
    windowApp?: string
    windowTitle?: string
    ocr?: boolean
    languages?: string[]
    maxDimension?: number
    returnBase64?: boolean
    returnImage?: boolean
  } = {},
  ctx: MacOsContext = {}
): Promise<MacOsScreenshotResult> {
  cleanupStaleTempScreenshots()
  const isTemp = !input.dest
  const dest = input.dest
    ? resolveLocalPath(input.dest, { workspace: ctx.workspace, mustExist: false })
    : path.join(os.tmpdir(), `mcp-screenshot-${Date.now()}.png`)
  fs.mkdirSync(path.dirname(dest), { recursive: true })

  const args = ['-x']
  if (input.windowApp) {
    const windowId = await resolveWindowId(input.windowApp, input.windowTitle, ctx)
    args.push('-l', String(windowId))
  } else if (input.region) {
    const { x, y, width, height } = input.region
    args.push('-R', `${Math.round(x)},${Math.round(y)},${Math.round(width)},${Math.round(height)}`)
  } else if (typeof input.display === 'number') {
    args.push('-D', String(input.display))
  }
  args.push(dest)

  await getRunner(ctx).exec('/usr/sbin/screencapture', args, {
    timeoutMs: ctx.timeoutMs ?? 15_000,
    label: 'screencapture'
  })

  const needInlineBytes = Boolean(input.returnBase64 || input.returnImage)
  const resizeLimit = input.maxDimension ?? (needInlineBytes ? 1920 : undefined)
  if (resizeLimit && resizeLimit > 0 && fs.existsSync(dest)) {
    await getRunner(ctx)
      .exec('/usr/bin/sips', ['-Z', String(Math.round(resizeLimit)), dest], {
        timeoutMs: 10_000,
        label: 'sips resize screenshot'
      })
      .catch(() => undefined)
  }

  try {
    const encoded = needInlineBytes && fs.existsSync(dest) ? readFileAsBase64(dest, 'image/png') : undefined
    const ocrResult = input.ocr ? await macosOcrImage({ file: dest, languages: input.languages }, ctx) : undefined
    const removeAfterRead = isTemp && needInlineBytes
    return {
      path: removeAfterRead ? null : dest,
      ...(ocrResult ? { ocr: ocrResult } : {}),
      ...(input.returnBase64 && encoded ? encoded : {}),
      ...(input.returnImage && encoded ? { __mcpImage: { data: encoded.base64, mimeType: 'image/png' } } : {})
    }
  } finally {
    if (isTemp && needInlineBytes) {
      try {
        fs.rmSync(dest, { force: true })
      } catch {
        // ignore
      }
    }
  }
}

export async function macosDisplaysList(
  _input: Record<string, never>,
  ctx: MacOsContext = {}
): Promise<MacOsDisplaysListResult> {
  const script = `
ObjC.import("AppKit");
ObjC.import("Foundation");

var screens = ObjC.unwrap($.NSScreen.screens) || [];
var mainScreen = $.NSScreen.mainScreen;
var primaryHeight = screens.length > 0 ? Number(screens[0].frame.size.height) : 0;
var out = [];
for (var i = 0; i < screens.length; i++) {
  var s = screens[i];
  var f = s.frame;
  var vf = s.visibleFrame;
  var name = "";
  try { name = ObjC.unwrap(s.localizedName) || ""; } catch (e) {}
  out.push({
    index: i + 1,
    name: name || ("Display " + (i + 1)),
    isMain: mainScreen ? Boolean(s.isEqual(mainScreen)) : i === 0,
    scale: Number(s.backingScaleFactor) || 1,
    frame: {
      x: Math.round(Number(f.origin.x)),
      y: Math.round(primaryHeight - Number(f.origin.y) - Number(f.size.height)),
      width: Math.round(Number(f.size.width)),
      height: Math.round(Number(f.size.height))
    },
    visibleFrame: {
      x: Math.round(Number(vf.origin.x)),
      y: Math.round(primaryHeight - Number(vf.origin.y) - Number(vf.size.height)),
      width: Math.round(Number(vf.size.width)),
      height: Math.round(Number(vf.size.height))
    }
  });
}
JSON.stringify(out);`
  const raw = await getRunner(ctx).runJxa(script, {
    timeoutMs: ctx.timeoutMs ?? 10_000,
    label: 'NSScreen displays'
  })
  const displays = JSON.parse(raw.trim() || '[]') as MacOsDisplayInfo[]
  return { count: displays.length, displays }
}

export async function macosAppsList(
  _input: Record<string, never>,
  ctx: MacOsContext = {}
): Promise<MacOsAppsListResult> {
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
  const raw = await runMacOsLane('system-events', () =>
    getRunner(ctx).runJxa(script, {
      timeoutMs: ctx.timeoutMs ?? 10_000,
      label: 'System Events apps'
    })
  )
  const apps = JSON.parse(raw.trim() || '[]') as MacOsAppInfo[]
  return { count: apps.length, apps }
}

export async function macosAppsInstalled(
  input: { query?: string; limit?: number } = {},
  ctx: MacOsContext = {}
): Promise<MacOsAppsInstalledResult> {
  const out = await getRunner(ctx).exec('/usr/bin/mdfind', ["kMDItemContentType == 'com.apple.application-bundle'"], {
    timeoutMs: ctx.timeoutMs ?? 15_000,
    label: 'mdfind installed apps'
  })
  const needle = input.query?.trim().toLowerCase()
  const limit = input.limit ?? 50
  const allApps = out
    .split('\n')
    .map((s) => s.trim())
    .filter((p) => p.endsWith('.app'))
    .map((p) => ({ name: path.basename(p, '.app'), path: p }))
    .filter((app) => !needle || app.name.toLowerCase().includes(needle) || app.path.toLowerCase().includes(needle))
    .sort((a, b) => a.name.localeCompare(b.name))
  const apps = allApps.slice(0, limit)
  return { total: allApps.length, count: apps.length, apps }
}

export async function macosAppOpen(
  input: { app: string; target?: string },
  ctx: MacOsContext = {}
): Promise<MacOsAppOpenResult> {
  const args = ['-a', input.app]
  let safeTarget: string | null = null
  if (input.target) {
    const trimmed = input.target.trim()
    if (/^https?:\/\//i.test(trimmed)) {
      let parsed: URL
      try {
        parsed = new URL(trimmed)
      } catch {
        throw new Error(`非法的目标 URL：${trimmed}`)
      }
      safeTarget = parsed.toString()
    } else {
      safeTarget = resolveLocalPath(trimmed, { workspace: ctx.workspace, mustExist: true })
    }
    args.push(safeTarget)
  }
  await getRunner(ctx).exec('/usr/bin/open', args, {
    timeoutMs: ctx.timeoutMs ?? 10_000,
    label: 'open -a'
  })
  return { opened: true, app: input.app, target: safeTarget }
}

export async function macosAppQuit(input: { app: string }, ctx: MacOsContext = {}): Promise<MacOsAppQuitResult> {
  const script = `
var app = Application("${escapeJxa(input.app)}");
var wasRunning = Boolean(app.running());
if (wasRunning) {
  app.quit();
}
JSON.stringify({ quit: true, app: "${escapeJxa(input.app)}", wasRunning: wasRunning });`
  const raw = await runMacOsLane('system-events', () =>
    getRunner(ctx).runJxa(script, {
      timeoutMs: ctx.timeoutMs ?? 15_000,
      label: `quit ${input.app}`
    })
  )
  return JSON.parse(raw.trim()) as MacOsAppQuitResult
}

export async function macosWindowsList(
  input: { app?: string } = {},
  ctx: MacOsContext = {}
): Promise<MacOsWindowsListResult> {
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
  const raw = await runMacOsLane('system-events', () =>
    getRunner(ctx).runJxa(script, {
      timeoutMs: ctx.timeoutMs ?? 15_000,
      label: 'System Events windows'
    })
  )
  const windows = JSON.parse(raw.trim() || '[]') as MacOsWindowInfo[]
  return { count: windows.length, windows }
}

export async function macosWindowManage(
  input: {
    app: string
    action: 'focus' | 'move_resize' | 'tile_left' | 'tile_right' | 'maximize' | 'center' | 'minimize'
    titleContains?: string
    x?: number
    y?: number
    width?: number
    height?: number
  },
  ctx: MacOsContext = {}
): Promise<MacOsWindowManageResult> {
  if (
    input.action === 'move_resize' &&
    input.x === undefined &&
    input.y === undefined &&
    input.width === undefined &&
    input.height === undefined
  ) {
    throw new Error('move_resize 动作至少需要提供 x、y、width、height 之一')
  }
  const script = `
ObjC.import("AppKit");
var se = Application("System Events");
var appName = "${escapeJxa(input.app)}";
var procs = se.applicationProcesses.whose({name: appName})();
if (!procs.length) throw new Error("未找到正在运行的应用：" + appName);
var proc = procs[0];
var wins = [];
try { wins = proc.windows(); } catch (e) { wins = []; }
if (!wins.length) throw new Error("应用没有可操作的窗口：" + appName);

var needle = ${input.titleContains ? JSON.stringify(input.titleContains.toLowerCase()) : 'null'};
var win = wins[0];
if (needle) {
  for (var i = 0; i < wins.length; i++) {
    var t = "";
    try { t = (wins[i].name() || "").toLowerCase(); } catch (e) {}
    if (t.indexOf(needle) !== -1) { win = wins[i]; break; }
  }
}

var action = "${input.action}";
var screen = $.NSScreen.mainScreen;
var fullFrame = screen.frame;
var visFrame = screen.visibleFrame;
var sx = Math.round(visFrame.origin.x);
var sy = Math.round(fullFrame.size.height - visFrame.origin.y - visFrame.size.height);
var sw = Math.round(visFrame.size.width);
var sh = Math.round(visFrame.size.height);

if (action === "minimize") {
  try { win.attributes.byName("AXMinimized").value = true; } catch (e) { throw new Error("无法最小化窗口：" + e); }
} else {
  proc.frontmost = true;
  try { win.actions.byName("AXRaise").perform(); } catch (e) {}
  if (action === "tile_left") {
    win.position = [sx, sy];
    win.size = [Math.floor(sw / 2), sh];
  } else if (action === "tile_right") {
    win.position = [sx + Math.floor(sw / 2), sy];
    win.size = [Math.floor(sw / 2), sh];
  } else if (action === "maximize") {
    win.position = [sx, sy];
    win.size = [sw, sh];
  } else if (action === "center") {
    var curSz = win.size();
    var cx = sx + Math.max(0, Math.round((sw - curSz[0]) / 2));
    var cy = sy + Math.max(0, Math.round((sh - curSz[1]) / 2));
    win.position = [cx, cy];
  } else if (action === "move_resize") {
    var p0 = win.position();
    var s0 = win.size();
    var nx = ${typeof input.x === 'number' ? Math.round(input.x) : 'p0[0]'};
    var ny = ${typeof input.y === 'number' ? Math.round(input.y) : 'p0[1]'};
    var nw = ${typeof input.width === 'number' ? Math.round(input.width) : 's0[0]'};
    var nh = ${typeof input.height === 'number' ? Math.round(input.height) : 's0[1]'};
    win.position = [nx, ny];
    win.size = [nw, nh];
  }
}

var finalPos = [0, 0];
var finalSz = [0, 0];
try { finalPos = win.position(); } catch (e) {}
try { finalSz = win.size(); } catch (e) {}
JSON.stringify({
  app: appName,
  title: (function() { try { return win.name() || ""; } catch (e) { return ""; } })(),
  action: action,
  x: finalPos[0],
  y: finalPos[1],
  width: finalSz[0],
  height: finalSz[1]
});`
  const raw = await runMacOsLane('system-events', () =>
    getRunner(ctx).runJxa(script, {
      timeoutMs: ctx.timeoutMs ?? 15_000,
      label: `window ${input.action}`
    })
  )
  return JSON.parse(raw.trim()) as MacOsWindowManageResult
}

export async function macosSystemStatus(
  _input: Record<string, never>,
  ctx: MacOsContext = {}
): Promise<MacOsSystemStatusResult> {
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

  let audioDark: Pick<MacOsSystemStatusResult, 'outputVolume' | 'outputMuted' | 'darkMode'>
  try {
    audioDark = JSON.parse(audioDarkRaw.trim() || '{}') as Pick<
      MacOsSystemStatusResult,
      'outputVolume' | 'outputMuted' | 'darkMode'
    >
  } catch {
    audioDark = {}
  }

  return {
    os: osInfo,
    battery: battRaw.trim(),
    ...audioDark
  }
}

export async function macosSetVolume(
  input: { volume?: number; muted?: boolean },
  ctx: MacOsContext = {}
): Promise<MacOsSetVolumeResult> {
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

export async function macosSetAppearance(
  input: { mode: 'dark' | 'light' | 'toggle' },
  ctx: MacOsContext = {}
): Promise<MacOsSetAppearanceResult> {
  const expr =
    input.mode === 'toggle'
      ? 'se.appearancePreferences.darkMode = !se.appearancePreferences.darkMode();'
      : `se.appearancePreferences.darkMode = ${input.mode === 'dark' ? 'true' : 'false'};`
  const script = `
var se = Application("System Events");
${expr}
JSON.stringify({ darkMode: Boolean(se.appearancePreferences.darkMode()) });`
  const raw = await runMacOsLane('system-events', () =>
    getRunner(ctx).runJxa(script, {
      timeoutMs: ctx.timeoutMs ?? 5_000,
      label: 'appearance'
    })
  )
  return JSON.parse(raw.trim()) as MacOsSetAppearanceResult
}
