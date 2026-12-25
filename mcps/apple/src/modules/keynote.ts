import fs from 'node:fs'
import path from 'node:path'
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
  KeynoteAddSlideResult,
  KeynoteCreateResult,
  KeynoteEditSlideResult,
  KeynoteExportResult,
  KeynoteInfoResult,
  KeynoteListThemesResult,
  KeynoteReadResult,
  KeynoteRemoveSlideResult,
  KeynoteReorderSlidesResult
} from '../types.js'

export async function keynoteSearch(
  input: { query: string; limit?: number },
  ctx: AppleContext = {}
): Promise<AppleFileSearchResult> {
  const sanitized = sanitizeMdfindQuery(input.query)
  const limit = input.limit ?? 20
  const paths = await runInLane(OPERATION_PROFILES.spotlight, () =>
    getRunner(ctx).runMdfind(
      `kMDItemContentType == 'com.apple.iWork.keynote.sffkey' && kMDItemDisplayName == '*${sanitized}*'cd`,
      { timeoutMs: ctx.timeoutMs ?? OPERATION_PROFILES.spotlight.timeoutMs, appName: 'Spotlight' }
    )
  )
  return { count: Math.min(paths.length, limit), files: statSpotlightPaths(paths, limit) }
}

export async function keynoteInfo(input: { file: string }, ctx: AppleContext = {}): Promise<KeynoteInfoResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const script = `
tell application "Keynote"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  set docName to name of doc
  set sc to count of slides of doc
  set themeName to name of document theme of doc
  close doc saving no
  return docName & "|||" & (sc as string) & "|||" & themeName
end tell`
  const raw = await runInLane(OPERATION_PROFILES.keynote, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Keynote' })
  )
  const parts = raw.split('|||')
  if (parts.length < 3) throw new Error('Keynote 返回格式异常')
  return {
    name: parts[0]!.trim(),
    slideCount: Number.parseInt(parts[1]!.trim(), 10) || 0,
    theme: parts[2]!.trim(),
    path: resolved
  }
}

export async function keynoteRead(
  input: { file: string; slideIndex?: number },
  ctx: AppleContext = {}
): Promise<KeynoteReadResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const slideScript = input.slideIndex
    ? `set slideList to {slide ${input.slideIndex} of doc}`
    : 'set slideList to every slide of doc'
  const script = `
tell application "Keynote"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  ${slideScript}
  set resultParts to {}
  set slideIdx to 0
  repeat with s in slideList
    set slideIdx to slideIdx + 1
    set actualIdx to slideIdx
    ${input.slideIndex ? `set actualIdx to ${input.slideIndex}` : ''}
    set slideTitle to ""
    try
      set slideTitle to object text of default title item of s
    end try
    set slideBody to ""
    try
      set slideBody to object text of default body item of s
    end try
    set slideNotes to presenter notes of s
    set slideLayout to name of base slide of s
    set slideSkipped to skipped of s
    set slideLine to (actualIdx as string) & "|||" & slideTitle & "|||" & slideBody & "|||" & slideNotes & "|||" & slideLayout & "|||" & (slideSkipped as string)
    set end of resultParts to slideLine
  end repeat
  close doc saving no
  set oldDelim to AppleScript's text item delimiters
  set AppleScript's text item delimiters to "###"
  set resultText to resultParts as string
  set AppleScript's text item delimiters to oldDelim
  return resultText
end tell`
  const raw = await runInLane(OPERATION_PROFILES.keynote, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Keynote' })
  )
  const slides = raw
    ? raw
        .split('###')
        .map((chunk) => {
          const parts = chunk.trim().split('|||')
          if (parts.length < 6) return null
          return {
            index: Number.parseInt(parts[0]!.trim(), 10) || 0,
            title: parts[1]!.trim(),
            body: parts[2]!.trim(),
            notes: parts[3]!.trim(),
            layout: parts[4]!.trim(),
            skipped: parts[5]!.trim().toLowerCase() === 'true'
          }
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
    : []
  return { path: resolved, slides }
}

export async function keynoteCreate(
  input: { file: string; theme?: string },
  ctx: AppleContext = {}
): Promise<KeynoteCreateResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: false })
  const themeClause = input.theme
    ? `set doc to make new document with properties {document theme:theme "${escapeAppleScript(input.theme)}"}`
    : 'set doc to make new document'
  const script = `
tell application "Keynote"
  ${themeClause}
  set docPath to POSIX file "${escapeAppleScript(resolved)}"
  save doc in docPath
  close doc
  return "ok"
end tell`
  await runInLane(OPERATION_PROFILES.keynote, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Keynote' })
  )
  return { path: resolved, created: true }
}

export async function keynoteAddSlide(
  input: { file: string; layout?: string; title?: string; body?: string; notes?: string; position?: number },
  ctx: AppleContext = {}
): Promise<KeynoteAddSlideResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const makeClause = input.position
    ? `set newSlide to make new slide at after slide ${input.position} of doc`
    : 'set newSlide to make new slide at end of doc'
  const layoutClause = input.layout
    ? `try\n  set base slide of newSlide to base slide "${escapeAppleScript(input.layout)}" of document theme of doc\nend try`
    : ''
  const titleClause = input.title
    ? `try\n  set object text of default title item of newSlide to "${escapeAppleScript(input.title)}"\nend try`
    : ''
  const bodyClause = input.body
    ? `try\n  set object text of default body item of newSlide to "${escapeAppleScript(input.body)}"\nend try`
    : ''
  const notesClause = input.notes ? `set presenter notes of newSlide to "${escapeAppleScript(input.notes)}"` : ''

  const script = `
tell application "Keynote"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  ${makeClause}
  ${layoutClause}
  ${titleClause}
  ${bodyClause}
  ${notesClause}
  set sc to count of slides of doc
  save doc
  close doc
  return sc as string
end tell`
  const raw = await runInLane(OPERATION_PROFILES.keynote, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Keynote' })
  )
  return { path: resolved, slideCount: Number.parseInt(raw.trim(), 10) || 0 }
}

export async function keynoteEditSlide(
  input: { file: string; slideIndex: number; title?: string; body?: string; notes?: string },
  ctx: AppleContext = {}
): Promise<KeynoteEditSlideResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const titleClause =
    input.title !== undefined
      ? `try\n  set object text of default title item of s to "${escapeAppleScript(input.title)}"\nend try`
      : ''
  const bodyClause =
    input.body !== undefined
      ? `try\n  set object text of default body item of s to "${escapeAppleScript(input.body)}"\nend try`
      : ''
  const notesClause = input.notes !== undefined ? `set presenter notes of s to "${escapeAppleScript(input.notes)}"` : ''

  const script = `
tell application "Keynote"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  set s to slide ${input.slideIndex} of doc
  ${titleClause}
  ${bodyClause}
  ${notesClause}
  save doc
  close doc
  return "ok"
end tell`
  await runInLane(OPERATION_PROFILES.keynote, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Keynote' })
  )
  return { path: resolved, slideIndex: input.slideIndex, edited: true }
}

export async function keynoteRemoveSlide(
  input: { file: string; slideIndex: number },
  ctx: AppleContext = {}
): Promise<KeynoteRemoveSlideResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const script = `
tell application "Keynote"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  delete slide ${input.slideIndex} of doc
  set sc to count of slides of doc
  save doc
  close doc
  return sc as string
end tell`
  const raw = await runInLane(OPERATION_PROFILES.keynote, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Keynote' })
  )
  return { path: resolved, remainingSlides: Number.parseInt(raw.trim(), 10) || 0 }
}

export async function keynoteReorderSlides(
  input: { file: string; from: number; to: number },
  ctx: AppleContext = {}
): Promise<KeynoteReorderSlidesResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const moveClause =
    input.to < input.from
      ? `move slide ${input.from} of doc to before slide ${input.to} of doc`
      : `move slide ${input.from} of doc to after slide ${input.to} of doc`
  const script = `
tell application "Keynote"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  ${moveClause}
  save doc
  close doc
  return "ok"
end tell`
  await runInLane(OPERATION_PROFILES.keynote, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Keynote' })
  )
  return { path: resolved, movedFrom: input.from, movedTo: input.to }
}

export async function keynoteListThemes(
  _input: Record<string, never>,
  ctx: AppleContext = {}
): Promise<KeynoteListThemesResult> {
  const script = `
tell application "Keynote"
  set themeNames to name of every theme
  set oldDelim to AppleScript's text item delimiters
  set AppleScript's text item delimiters to "|||"
  set resultText to themeNames as string
  set AppleScript's text item delimiters to oldDelim
  return resultText
end tell`
  const raw = await runInLane(OPERATION_PROFILES.keynote, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Keynote' })
  )
  const themes = raw
    .split('|||')
    .map((s) => s.trim())
    .filter(Boolean)
  return { count: themes.length, themes }
}

export async function keynoteExport(
  input: { file: string; format: 'pdf' | 'pptx' | 'png' | 'jpeg'; dest?: string; slideIndex?: number },
  ctx: AppleContext = {}
): Promise<KeynoteExportResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const isImage = input.format === 'png' || input.format === 'jpeg'
  if (isImage && !input.slideIndex) {
    throw new Error('导出 png/jpeg 图片时必须指定 slideIndex（单页导出，避免整套幻灯片渲染超时）')
  }
  const dest = input.dest
    ? resolveLocalPath(input.dest, { workspace: ctx.workspace, mustExist: false })
    : resolved.replace(/\.key$/i, `.${input.format}`)

  const formatMap: Record<'pdf' | 'pptx' | 'png' | 'jpeg', string> = {
    pdf: 'PDF',
    pptx: 'Microsoft PowerPoint',
    png: 'PNG',
    jpeg: 'JPEG'
  }

  if (isImage && input.slideIndex) {
    const outDir = path.dirname(dest)
    fs.mkdirSync(outDir, { recursive: true })
    const script = `
tell application "Keynote"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  export doc as slide images to POSIX file "${escapeAppleScript(outDir)}" with properties {image format:${formatMap[input.format]}, skipped slides:false}
  close doc saving no
  return "ok"
end tell`
    await runInLane(OPERATION_PROFILES.keynote, () =>
      getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Keynote' })
    )
    const ext = input.format === 'jpeg' ? 'jpeg' : 'png'
    const files = fs
      .readdirSync(outDir)
      .filter((f) => f.toLowerCase().endsWith(ext) || (ext === 'jpeg' && f.toLowerCase().endsWith('jpg')))
      .sort()
    const picked = files[input.slideIndex - 1]
    return { path: picked ? path.join(outDir, picked) : dest, format: input.format, slideIndex: input.slideIndex }
  }

  const script = `
tell application "Keynote"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  export doc to POSIX file "${escapeAppleScript(dest)}" as ${formatMap[input.format]}
  close doc saving no
  return "ok"
end tell`
  await runInLane(OPERATION_PROFILES.keynote, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Keynote' })
  )
  return { path: dest, format: input.format }
}
