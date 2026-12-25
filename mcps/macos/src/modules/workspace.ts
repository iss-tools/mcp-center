import fs from 'node:fs'
import path from 'node:path'
import { escapeJxa, getRunner, resolveLocalPath, type MacOsContext } from '../runner.js'
import type {
  MacOsBrowserActivateTabResult,
  MacOsBrowserCloseTabResult,
  MacOsBrowserOpenResult,
  MacOsBrowserTab,
  MacOsBrowserTabsResult,
  MacOsFileMetadataResult,
  MacOsFinderCurrentFolderResult,
  MacOsFinderRevealResult,
  MacOsFinderSelectionResult,
  MacOsSpotlightSearchResult
} from '../types.js'

export type SupportedBrowser = 'Safari' | 'Google Chrome' | 'Arc' | 'Microsoft Edge' | 'Brave Browser'

export async function macosFinderSelection(
  _input: Record<string, never>,
  ctx: MacOsContext = {}
): Promise<MacOsFinderSelectionResult> {
  const script = `
var finder = Application("Finder");
var sel = finder.selection();
var out = [];
for (var i = 0; i < sel.length; i++) {
  try {
    var item = sel[i];
    var url = item.url();
    if (url && url.indexOf("file://") === 0) {
      out.push(decodeURIComponent(url.replace(/^file:\\/\\//, "")));
    }
  } catch (e) {}
}
JSON.stringify(out);`
  const raw = await getRunner(ctx).runJxa(script, {
    timeoutMs: ctx.timeoutMs ?? 10_000,
    label: 'Finder selection'
  })
  const paths: string[] = JSON.parse(raw.trim() || '[]')
  return { count: paths.length, paths }
}

export async function macosFinderCurrentFolder(
  _input: Record<string, never>,
  ctx: MacOsContext = {}
): Promise<MacOsFinderCurrentFolderResult> {
  const script = `
var finder = Application("Finder");
var wins = finder.finderWindows();
if (!wins.length) {
  JSON.stringify({ hasWindow: false, path: null });
} else {
  var url = "";
  try { url = wins[0].target().url() || ""; } catch (e) {}
  if (url && url.indexOf("file://") === 0) {
    var p = decodeURIComponent(url.replace(/^file:\\/\\//, "")).replace(/\\/$/, "") || "/";
    JSON.stringify({ hasWindow: true, path: p });
  } else {
    JSON.stringify({ hasWindow: true, path: null });
  }
}`
  const raw = await getRunner(ctx).runJxa(script, {
    timeoutMs: ctx.timeoutMs ?? 10_000,
    label: 'Finder current folder'
  })
  return JSON.parse(raw.trim() || '{"hasWindow":false,"path":null}') as MacOsFinderCurrentFolderResult
}

export async function macosFinderReveal(
  input: { path: string },
  ctx: MacOsContext = {}
): Promise<MacOsFinderRevealResult> {
  const resolved = resolveLocalPath(input.path, { workspace: ctx.workspace, mustExist: true })
  await getRunner(ctx).exec('/usr/bin/open', ['-R', resolved], {
    timeoutMs: ctx.timeoutMs ?? 10_000,
    label: 'open -R'
  })
  return { revealed: true, path: resolved }
}

export async function macosSpotlightSearch(
  input: { query: string; dir?: string; nameOnly?: boolean; limit?: number },
  ctx: MacOsContext = {}
): Promise<MacOsSpotlightSearchResult> {
  const args: string[] = []
  if (input.dir) {
    const resolvedDir = resolveLocalPath(input.dir, { workspace: ctx.workspace, mustExist: true })
    args.push('-onlyin', resolvedDir)
  }
  if (input.nameOnly) {
    args.push('-name', input.query)
  } else {
    args.push(input.query)
  }
  const out = await getRunner(ctx).exec('/usr/bin/mdfind', args, {
    timeoutMs: ctx.timeoutMs ?? 15_000,
    label: 'mdfind'
  })
  const limit = input.limit ?? 30
  const rawPaths = out
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  const files = rawPaths.slice(0, limit).map((p) => {
    try {
      const st = fs.statSync(p)
      return { path: p, name: path.basename(p), size: st.size, modified: st.mtime.toISOString() }
    } catch {
      return { path: p, name: path.basename(p) }
    }
  })
  return { total: rawPaths.length, count: files.length, files }
}

export async function macosFileMetadata(
  input: { file: string; keys?: string[] },
  ctx: MacOsContext = {}
): Promise<MacOsFileMetadataResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const args: string[] = []
  for (const key of input.keys ?? []) {
    args.push('-name', key)
  }
  args.push(resolved)
  const out = await getRunner(ctx).exec('/usr/bin/mdls', args, {
    timeoutMs: ctx.timeoutMs ?? 10_000,
    label: 'mdls'
  })
  const metadata: Record<string, string> = {}
  for (const line of out.split('\n')) {
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    const k = line.slice(0, idx).trim()
    const v = line.slice(idx + 1).trim()
    if (v !== '(null)') metadata[k] = v.replace(/^"|"$/g, '')
  }
  return { path: resolved, metadata }
}

export async function macosBrowserTabs(
  input: { browser?: SupportedBrowser } = {},
  ctx: MacOsContext = {}
): Promise<MacOsBrowserTabsResult> {
  const browser = input.browser ?? 'Google Chrome'
  const isSafari = browser === 'Safari'
  const script = isSafari
    ? `
var app = Application("Safari");
if (!app.running()) { JSON.stringify([]); } else {
  var wins = app.windows();
  var out = [];
  for (var w = 0; w < wins.length; w++) {
    var tabs = wins[w].tabs();
    var currentUrl = "";
    try { currentUrl = wins[w].currentTab().url(); } catch (e) {}
    for (var t = 0; t < tabs.length; t++) {
      var tab = tabs[t];
      var u = tab.url() || "";
      out.push({ windowIndex: w + 1, tabIndex: t + 1, title: tab.name() || "", url: u, active: u === currentUrl });
    }
  }
  JSON.stringify(out);
}`
    : `
var app = Application("${escapeJxa(browser)}");
if (!app.running()) { JSON.stringify([]); } else {
  var wins = app.windows();
  var out = [];
  for (var w = 0; w < wins.length; w++) {
    var tabs = wins[w].tabs();
    var activeIdx = -1;
    try { activeIdx = Number(wins[w].activeTabIndex()) - 1; } catch (e) {}
    for (var t = 0; t < tabs.length; t++) {
      var tab = tabs[t];
      out.push({ windowIndex: w + 1, tabIndex: t + 1, title: tab.title() || "", url: tab.url() || "", active: t === activeIdx });
    }
  }
  JSON.stringify(out);
}`
  const raw = await getRunner(ctx).runJxa(script, {
    timeoutMs: ctx.timeoutMs ?? 15_000,
    label: `${browser} tabs`
  })
  const tabs = JSON.parse(raw.trim() || '[]') as MacOsBrowserTab[]
  return { browser, count: tabs.length, tabs }
}

export async function macosBrowserOpen(
  input: { url: string; browser?: string },
  ctx: MacOsContext = {}
): Promise<MacOsBrowserOpenResult> {
  let parsed: URL
  try {
    parsed = new URL(input.url.trim())
  } catch {
    throw new Error(`非法的 URL：${input.url}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`macos_browser_open 仅允许打开 http:// 或 https:// 链接，已拒绝：${parsed.protocol}`)
  }
  const safeUrl = parsed.toString()
  const args = input.browser ? ['-a', input.browser, safeUrl] : [safeUrl]
  await getRunner(ctx).exec('/usr/bin/open', args, {
    timeoutMs: ctx.timeoutMs ?? 10_000,
    label: 'open url'
  })
  return { opened: true, url: safeUrl, browser: input.browser ?? 'default' }
}

export async function macosBrowserActivateTab(
  input: { browser?: SupportedBrowser; windowIndex: number; tabIndex: number },
  ctx: MacOsContext = {}
): Promise<MacOsBrowserActivateTabResult> {
  const browser = input.browser ?? 'Google Chrome'
  const isSafari = browser === 'Safari'
  const wIdx = input.windowIndex - 1
  const tIdx = input.tabIndex - 1
  const script = isSafari
    ? `
var app = Application("Safari");
if (!app.running()) throw new Error("Safari 未运行");
var wins = app.windows();
if (${wIdx} < 0 || ${wIdx} >= wins.length) throw new Error("窗口序号越界：" + ${input.windowIndex});
var win = wins[${wIdx}];
var tabs = win.tabs();
if (${tIdx} < 0 || ${tIdx} >= tabs.length) throw new Error("标签页序号越界：" + ${input.tabIndex});
var tab = tabs[${tIdx}];
win.currentTab = tab;
win.index = 1;
app.activate();
JSON.stringify({ activated: true, browser: "Safari", windowIndex: ${input.windowIndex}, tabIndex: ${input.tabIndex}, title: tab.name() || "", url: tab.url() || "" });`
    : `
var app = Application("${escapeJxa(browser)}");
if (!app.running()) throw new Error("${escapeJxa(browser)} 未运行");
var wins = app.windows();
if (${wIdx} < 0 || ${wIdx} >= wins.length) throw new Error("窗口序号越界：" + ${input.windowIndex});
var win = wins[${wIdx}];
var tabs = win.tabs();
if (${tIdx} < 0 || ${tIdx} >= tabs.length) throw new Error("标签页序号越界：" + ${input.tabIndex});
var tab = tabs[${tIdx}];
win.activeTabIndex = ${input.tabIndex};
win.index = 1;
app.activate();
JSON.stringify({ activated: true, browser: "${escapeJxa(browser)}", windowIndex: ${input.windowIndex}, tabIndex: ${input.tabIndex}, title: tab.title() || "", url: tab.url() || "" });`
  const raw = await getRunner(ctx).runJxa(script, {
    timeoutMs: ctx.timeoutMs ?? 15_000,
    label: `${browser} activate tab`
  })
  return JSON.parse(raw.trim()) as MacOsBrowserActivateTabResult
}

export async function macosBrowserCloseTab(
  input: { browser?: SupportedBrowser; windowIndex: number; tabIndex: number },
  ctx: MacOsContext = {}
): Promise<MacOsBrowserCloseTabResult> {
  const browser = input.browser ?? 'Google Chrome'
  const isSafari = browser === 'Safari'
  const wIdx = input.windowIndex - 1
  const tIdx = input.tabIndex - 1
  const script = isSafari
    ? `
var app = Application("Safari");
if (!app.running()) throw new Error("Safari 未运行");
var wins = app.windows();
if (${wIdx} < 0 || ${wIdx} >= wins.length) throw new Error("窗口序号越界：" + ${input.windowIndex});
var tabs = wins[${wIdx}].tabs();
if (${tIdx} < 0 || ${tIdx} >= tabs.length) throw new Error("标签页序号越界：" + ${input.tabIndex});
var tab = tabs[${tIdx}];
var title = tab.name() || "";
var url = tab.url() || "";
tab.close();
JSON.stringify({ closed: true, browser: "Safari", windowIndex: ${input.windowIndex}, tabIndex: ${input.tabIndex}, title: title, url: url });`
    : `
var app = Application("${escapeJxa(browser)}");
if (!app.running()) throw new Error("${escapeJxa(browser)} 未运行");
var wins = app.windows();
if (${wIdx} < 0 || ${wIdx} >= wins.length) throw new Error("窗口序号越界：" + ${input.windowIndex});
var tabs = wins[${wIdx}].tabs();
if (${tIdx} < 0 || ${tIdx} >= tabs.length) throw new Error("标签页序号越界：" + ${input.tabIndex});
var tab = tabs[${tIdx}];
var title = tab.title() || "";
var url = tab.url() || "";
tab.close();
JSON.stringify({ closed: true, browser: "${escapeJxa(browser)}", windowIndex: ${input.windowIndex}, tabIndex: ${input.tabIndex}, title: title, url: url });`
  const raw = await getRunner(ctx).runJxa(script, {
    timeoutMs: ctx.timeoutMs ?? 15_000,
    label: `${browser} close tab`
  })
  return JSON.parse(raw.trim()) as MacOsBrowserCloseTabResult
}
