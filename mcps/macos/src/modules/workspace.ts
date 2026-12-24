import fs from 'node:fs'
import path from 'node:path'
import { escapeJxa, getRunner, resolveLocalPath, type MacOsContext } from '../runner.js'

export async function macosFinderSelection(_input: Record<string, never>, ctx: MacOsContext = {}) {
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

export async function macosFinderReveal(input: { path: string }, ctx: MacOsContext = {}) {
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
) {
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

export async function macosFileMetadata(input: { file: string; keys?: string[] }, ctx: MacOsContext = {}) {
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
  input: { browser?: 'Safari' | 'Google Chrome' | 'Arc' | 'Microsoft Edge' | 'Brave Browser' } = {},
  ctx: MacOsContext = {}
) {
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
  const tabs = JSON.parse(raw.trim() || '[]')
  return { browser, count: tabs.length, tabs }
}

export async function macosBrowserOpen(input: { url: string; browser?: string }, ctx: MacOsContext = {}) {
  const args = input.browser ? ['-a', input.browser, input.url] : [input.url]
  await getRunner(ctx).exec('/usr/bin/open', args, {
    timeoutMs: ctx.timeoutMs ?? 10_000,
    label: 'open url'
  })
  return { opened: true, url: input.url, browser: input.browser ?? 'default' }
}
