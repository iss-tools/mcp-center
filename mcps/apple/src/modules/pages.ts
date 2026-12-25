import {
  OPERATION_PROFILES,
  escapeAppleScript,
  getRunner,
  resolveLocalPath,
  runInLane,
  sanitizeMdfindQuery,
  statSpotlightPaths,
  type AppleContext
} from '../runner.js'
import type {
  AppleFileSearchResult,
  PagesCreateResult,
  PagesExportResult,
  PagesFindReplaceResult,
  PagesInfoResult,
  PagesInsertTableResult,
  PagesListSectionsResult,
  PagesListTemplatesResult,
  PagesReadResult,
  PagesWriteResult
} from '../types.js'

export async function pagesSearch(
  input: { query: string; limit?: number },
  ctx: AppleContext = {}
): Promise<AppleFileSearchResult> {
  const sanitized = sanitizeMdfindQuery(input.query)
  const limit = input.limit ?? 20
  const paths = await runInLane(OPERATION_PROFILES.spotlight, () =>
    getRunner(ctx).runMdfind(
      `kMDItemContentType == 'com.apple.iWork.pages.sffpages' && kMDItemDisplayName == '*${sanitized}*'cd`,
      { timeoutMs: ctx.timeoutMs ?? OPERATION_PROFILES.spotlight.timeoutMs, appName: 'Spotlight' }
    )
  )
  return { count: Math.min(paths.length, limit), files: statSpotlightPaths(paths, limit) }
}

export async function pagesInfo(input: { file: string }, ctx: AppleContext = {}): Promise<PagesInfoResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const script = `
tell application "Pages"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  set docName to name of doc
  set bodyText to body text of doc
  set wc to count of words of bodyText
  set pc to count of pages of doc
  close doc saving no
  return docName & "|||" & (wc as string) & "|||" & (pc as string)
end tell`
  const raw = await runInLane(OPERATION_PROFILES.pages, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Pages' })
  )
  const parts = raw.split('|||')
  if (parts.length < 3) throw new Error('Pages 返回格式异常')
  return {
    name: parts[0]!.trim(),
    wordCount: Number.parseInt(parts[1]!.trim(), 10) || 0,
    pageCount: Number.parseInt(parts[2]!.trim(), 10) || 0,
    path: resolved
  }
}

export async function pagesRead(input: { file: string }, ctx: AppleContext = {}): Promise<PagesReadResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const script = `
tell application "Pages"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  set bodyText to body text of doc
  set wc to count of words of bodyText
  set pc to count of pages of doc
  close doc saving no
  return bodyText & "|||" & (wc as string) & "|||" & (pc as string)
end tell`
  const raw = await runInLane(OPERATION_PROFILES.pages, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Pages' })
  )
  const parts = raw.split('|||')
  if (parts.length < 3) throw new Error('Pages 返回格式异常')
  const pageCount = Number.parseInt(parts[parts.length - 1]!.trim(), 10) || 0
  const wordCount = Number.parseInt(parts[parts.length - 2]!.trim(), 10) || 0
  const text = parts.slice(0, -2).join('|||')
  return { text, wordCount, pageCount, path: resolved }
}

export async function pagesWrite(
  input: { file: string; text: string },
  ctx: AppleContext = {}
): Promise<PagesWriteResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const script = `
tell application "Pages"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  set body text of doc to "${escapeAppleScript(input.text)}"
  save doc
  close doc
  return "ok"
end tell`
  await runInLane(OPERATION_PROFILES.pages, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Pages' })
  )
  return { path: resolved, written: true }
}

export async function pagesCreate(
  input: { file: string; text?: string; template?: string },
  ctx: AppleContext = {}
): Promise<PagesCreateResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: false })
  const templateClause = input.template
    ? `set doc to make new document with properties {document template:template "${escapeAppleScript(input.template)}"}`
    : 'set doc to make new document'
  const textClause = input.text ? `set body text of doc to "${escapeAppleScript(input.text)}"` : ''
  const script = `
tell application "Pages"
  ${templateClause}
  ${textClause}
  set docPath to POSIX file "${escapeAppleScript(resolved)}"
  save doc in docPath
  close doc
  return "ok"
end tell`
  await runInLane(OPERATION_PROFILES.pages, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Pages' })
  )
  return { path: resolved, created: true }
}

export async function pagesFindReplace(
  input: { file: string; find: string; replace: string; all?: boolean },
  ctx: AppleContext = {}
): Promise<PagesFindReplaceResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const escapedFind = escapeAppleScript(input.find)
  const escapedReplace = escapeAppleScript(input.replace)
  const replaceAll = input.all !== false
  const replaceLogic = replaceAll
    ? `
set AppleScript's text item delimiters to "${escapedFind}"
set textItems to text items of bodyText
set matchCount to (count of textItems) - 1
set AppleScript's text item delimiters to "${escapedReplace}"
set newText to textItems as string
set AppleScript's text item delimiters to oldDelim`
    : `
set AppleScript's text item delimiters to "${escapedFind}"
set textItems to text items of bodyText
if (count of textItems) > 1 then
  set matchCount to 1
  set firstPart to item 1 of textItems
  set restItems to items 2 thru -1 of textItems
  set AppleScript's text item delimiters to "${escapedFind}"
  set restText to restItems as string
  set AppleScript's text item delimiters to oldDelim
  set newText to firstPart & "${escapedReplace}" & restText
else
  set matchCount to 0
  set newText to bodyText
end if
set AppleScript's text item delimiters to oldDelim`

  const script = `
tell application "Pages"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  set bodyText to body text of doc
end tell
set oldDelim to AppleScript's text item delimiters
set matchCount to 0
${replaceLogic}
tell application "Pages"
  set body text of doc to newText
  save doc
  close doc
  return matchCount as string
end tell`
  const raw = await runInLane(OPERATION_PROFILES.pages, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Pages' })
  )
  return { path: resolved, replacements: Number.parseInt(raw.trim(), 10) || 0 }
}

export async function pagesInsertTable(
  input: { file: string; data: unknown[][] },
  ctx: AppleContext = {}
): Promise<PagesInsertTableResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  if (!Array.isArray(input.data) || input.data.length === 0 || !Array.isArray(input.data[0])) {
    throw new Error('表格数据 data 必须是非空二维数组')
  }
  const rowCount = input.data.length
  const colCount = input.data[0].length
  const cellLines: string[] = []
  for (let r = 0; r < rowCount; r += 1) {
    const row = input.data[r] ?? []
    for (let c = 0; c < colCount; c += 1) {
      const val = row[c]
      const literal =
        typeof val === 'number' && Number.isFinite(val) ? String(val) : `"${escapeAppleScript(String(val ?? ''))}"`
      cellLines.push(`set value of cell ${c + 1} of row ${r + 1} of newTable to ${literal}`)
    }
  }
  const script = `
tell application "Pages"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  tell doc
    set newTable to make new table with properties {row count:${rowCount}, column count:${colCount}}
    ${cellLines.join('\n    ')}
  end tell
  save doc
  close doc
  return "ok"
end tell`
  await runInLane(OPERATION_PROFILES.pages, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Pages' })
  )
  return { path: resolved, rows: rowCount, columns: colCount, inserted: true }
}

export async function pagesListSections(
  input: { file: string },
  ctx: AppleContext = {}
): Promise<PagesListSectionsResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const script = `
tell application "Pages"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  set sectionList to {}
  repeat with s in sections of doc
    set sBody to body text of s
    set sWords to word count of s
    set preview to ""
    if (count of characters of sBody) > 200 then
      set preview to text 1 thru 200 of sBody
    else
      set preview to sBody
    end if
    set end of sectionList to preview & "|||" & (sWords as string)
  end repeat
  close doc saving no
  set oldDelim to AppleScript's text item delimiters
  set AppleScript's text item delimiters to "###"
  set resultText to sectionList as string
  set AppleScript's text item delimiters to oldDelim
  return resultText
end tell`
  const raw = await runInLane(OPERATION_PROFILES.pages, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Pages' })
  )
  const sections = raw
    ? raw
        .split('###')
        .map((chunk, index) => {
          const parts = chunk.split('|||')
          if (parts.length < 2) return null
          return {
            index,
            preview: parts[0]!.trim(),
            wordCount: Number.parseInt(parts[1]!.trim(), 10) || 0
          }
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
    : []
  return { path: resolved, sections }
}

export async function pagesExport(
  input: { file: string; format: 'pdf' | 'docx' | 'txt' | 'epub'; dest?: string },
  ctx: AppleContext = {}
): Promise<PagesExportResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const dest = input.dest
    ? resolveLocalPath(input.dest, { workspace: ctx.workspace, mustExist: false })
    : resolved.replace(/\.pages$/i, `.${input.format}`)
  const formatMap: Record<'pdf' | 'docx' | 'txt' | 'epub', string> = {
    pdf: 'PDF',
    docx: 'Microsoft Word',
    txt: 'unformatted text',
    epub: 'EPUB'
  }
  const script = `
tell application "Pages"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  export doc to POSIX file "${escapeAppleScript(dest)}" as ${formatMap[input.format]}
  close doc saving no
  return "ok"
end tell`
  await runInLane(OPERATION_PROFILES.pages, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Pages' })
  )
  return { path: dest, format: input.format }
}

export async function pagesListTemplates(
  _input: Record<string, never>,
  ctx: AppleContext = {}
): Promise<PagesListTemplatesResult> {
  const script = `
tell application "Pages"
  set tplNames to name of every template
  set oldDelim to AppleScript's text item delimiters
  set AppleScript's text item delimiters to "|||"
  set resultText to tplNames as string
  set AppleScript's text item delimiters to oldDelim
  return resultText
end tell`
  const raw = await runInLane(OPERATION_PROFILES.pages, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Pages' })
  )
  const templates = raw
    .split('|||')
    .map((s) => s.trim())
    .filter(Boolean)
  return { count: templates.length, templates }
}
