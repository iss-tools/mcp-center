import { OPERATION_PROFILES, escapeAppleScript, getRunner, runInLane, type AppleContext } from '../runner.js'
import type {
  NotesAppendResult,
  NotesCreateResult,
  NotesDeleteResult,
  NotesFolderInfo,
  NotesListFoldersResult,
  NotesListResult,
  NotesReadResult,
  NotesSummaryItem,
  NotesUpdateResult
} from '../types.js'

function parseFolderList(raw: string): NotesFolderInfo[] {
  if (!raw) return []
  return raw
    .split('###')
    .map((chunk) => {
      const parts = chunk.split('|||')
      if (parts.length < 3) return null
      return {
        account: parts[0]!.trim(),
        name: parts[1]!.trim(),
        noteCount: Number.parseInt(parts[2]!.trim(), 10) || 0
      }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
}

function parseNoteList(raw: string): NotesSummaryItem[] {
  if (!raw) return []
  return raw
    .split('###')
    .map((chunk) => {
      const parts = chunk.split('|||')
      if (parts.length < 3) return null
      return {
        id: parts[0]!.trim(),
        title: parts[1]!.trim(),
        modified: parts[2]!.trim()
      }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
}

export async function notesListFolders(
  _input: Record<string, never>,
  ctx: AppleContext = {}
): Promise<NotesListFoldersResult> {
  const script = `
tell application "Notes"
  set resultList to {}
  repeat with acct in every account
    set acctName to name of acct
    repeat with f in every folder of acct
      set fName to name of f
      set fCount to count of notes of f
      set end of resultList to acctName & "|||" & fName & "|||" & (fCount as string)
    end repeat
  end repeat
  return my joinList(resultList, "###")
end tell

on joinList(theList, delim)
  set oldDelim to AppleScript's text item delimiters
  set AppleScript's text item delimiters to delim
  set theResult to theList as string
  set AppleScript's text item delimiters to oldDelim
  return theResult
end joinList`
  const raw = await runInLane(OPERATION_PROFILES.notes, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Notes' })
  )
  const folders = parseFolderList(raw)
  return { count: folders.length, folders }
}

export async function notesListNotes(
  input: { folder?: string; account?: string; limit?: number },
  ctx: AppleContext = {}
): Promise<NotesListResult> {
  const limit = input.limit ?? 50
  const target =
    input.folder && input.account
      ? `every note of folder "${escapeAppleScript(input.folder)}" of account "${escapeAppleScript(input.account)}"`
      : input.folder
        ? `every note of folder "${escapeAppleScript(input.folder)}"`
        : 'every note'
  const script = `
tell application "Notes"
  set resultList to {}
  set noteList to (${target})
  set noteCount to count of noteList
  set maxItems to ${limit}
  if noteCount < maxItems then set maxItems to noteCount
  repeat with i from 1 to maxItems
    set n to item i of noteList
    set nId to id of n
    set nName to name of n
    set nModified to (modification date of n) as «class isot» as string
    set end of resultList to nId & "|||" & nName & "|||" & nModified
  end repeat
  return my joinList(resultList, "###") & "###TOTAL:::" & (noteCount as string)
end tell

on joinList(theList, delim)
  set oldDelim to AppleScript's text item delimiters
  set AppleScript's text item delimiters to delim
  set theResult to theList as string
  set AppleScript's text item delimiters to oldDelim
  return theResult
end joinList`
  const raw = await runInLane(OPERATION_PROFILES.notes, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Notes' })
  )
  const parts = raw.split('###TOTAL:::')
  const total = parts.length > 1 ? Number.parseInt(parts[1]!.trim(), 10) || 0 : 0
  const notes = parseNoteList(parts[0] ?? '')
  return { notes, total, limit, hasMore: notes.length < total }
}

export async function notesSearch(
  input: { query: string; searchIn?: 'title' | 'body' | 'all'; limit?: number },
  ctx: AppleContext = {}
): Promise<NotesListResult> {
  const mode = input.searchIn ?? 'title'
  if (mode !== 'title') {
    throw new Error(
      '为避免 Notes.app 全文扫描卡死，notes_search 仅允许按标题搜索（searchIn="title"）；请先按标题定位再调用 notes_read_note'
    )
  }
  const limit = input.limit ?? 20
  const script = `
tell application "Notes"
  set searchQuery to "${escapeAppleScript(input.query)}"
  set resultList to {}
  set matches to (every note whose name contains searchQuery)
  set matchCount to count of matches
  set maxItems to ${limit}
  if matchCount < maxItems then set maxItems to matchCount
  repeat with i from 1 to maxItems
    set n to item i of matches
    set nId to id of n
    set nName to name of n
    set nModified to (modification date of n) as «class isot» as string
    set end of resultList to nId & "|||" & nName & "|||" & nModified
  end repeat
  return my joinList(resultList, "###") & "###TOTAL:::" & (matchCount as string)
end tell

on joinList(theList, delim)
  set oldDelim to AppleScript's text item delimiters
  set AppleScript's text item delimiters to delim
  set theResult to theList as string
  set AppleScript's text item delimiters to oldDelim
  return theResult
end joinList`
  const raw = await runInLane(OPERATION_PROFILES.notes, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Notes' })
  )
  const parts = raw.split('###TOTAL:::')
  const total = parts.length > 1 ? Number.parseInt(parts[1]!.trim(), 10) || 0 : 0
  const notes = parseNoteList(parts[0] ?? '')
  return { notes, total, limit, hasMore: notes.length < total }
}

export async function notesReadNote(
  input: { id: string; maxBodyLength?: number },
  ctx: AppleContext = {}
): Promise<NotesReadResult> {
  const maxBodyLength = input.maxBodyLength ?? 8_000
  const script = `
tell application "Notes"
  try
    set n to note id "${escapeAppleScript(input.id)}"
  on error
    return "ERROR_NOT_FOUND"
  end try
  set nName to name of n
  set nModified to (modification date of n) as «class isot» as string
  set nCreated to (creation date of n) as «class isot» as string
  set nBody to plaintext of n
  return nName & "|||" & nCreated & "|||" & nModified & "|||" & nBody
end tell`
  const raw = await runInLane(OPERATION_PROFILES.notes, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Notes' })
  )
  if (raw === 'ERROR_NOT_FOUND') throw new Error(`未找到备忘录：${input.id}`)
  const parts = raw.split('|||')
  if (parts.length < 4) throw new Error('Notes.app 返回格式异常')
  let body = parts.slice(3).join('|||')
  if (maxBodyLength > 0 && body.length > maxBodyLength) {
    body = `${body.slice(0, maxBodyLength)}\n\n[已截断，共 ${body.length} 字符]`
  }
  return {
    id: input.id,
    title: parts[0]!.trim(),
    created: parts[1]!.trim(),
    modified: parts[2]!.trim(),
    body
  }
}

function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, '<br>')
}

export async function notesCreate(
  input: { title: string; body: string; folder?: string; account?: string },
  ctx: AppleContext = {}
): Promise<NotesCreateResult> {
  const htmlBody = `<div><h1>${escapeHtmlText(input.title)}</h1></div><div>${escapeHtmlText(input.body)}</div>`
  const targetFolder =
    input.folder && input.account
      ? `folder "${escapeAppleScript(input.folder)}" of account "${escapeAppleScript(input.account)}"`
      : input.folder
        ? `folder "${escapeAppleScript(input.folder)}"`
        : input.account
          ? `default folder of account "${escapeAppleScript(input.account)}"`
          : 'default account'

  const createStmt =
    !input.folder && !input.account
      ? `set newNote to make new note at default account with properties {body:"${escapeAppleScript(htmlBody)}"}`
      : `set newNote to make new note at ${targetFolder} with properties {body:"${escapeAppleScript(htmlBody)}"}`

  const script = `
tell application "Notes"
  ${createStmt}
  set nId to id of newNote
  set nName to name of newNote
  set nModified to (modification date of newNote) as «class isot» as string
  return nId & "|||" & nName & "|||" & nModified
end tell`
  const raw = await runInLane(OPERATION_PROFILES.notes, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Notes' })
  )
  const parts = raw.split('|||')
  if (parts.length < 3) throw new Error('Notes.app 创建备忘录返回格式异常')
  return {
    id: parts[0]!.trim(),
    title: parts[1]!.trim(),
    modified: parts[2]!.trim(),
    created: true
  }
}

export async function notesAppend(
  input: { id: string; text: string },
  ctx: AppleContext = {}
): Promise<NotesAppendResult> {
  const htmlChunk = `<div>${escapeHtmlText(input.text)}</div>`
  const script = `
tell application "Notes"
  try
    set n to note id "${escapeAppleScript(input.id)}"
  on error
    return "ERROR_NOT_FOUND"
  end try
  set body of n to (body of n) & "${escapeAppleScript(htmlChunk)}"
  set nName to name of n
  set nModified to (modification date of n) as «class isot» as string
  return nName & "|||" & nModified
end tell`
  const raw = await runInLane(OPERATION_PROFILES.notes, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Notes' })
  )
  if (raw === 'ERROR_NOT_FOUND') throw new Error(`未找到备忘录：${input.id}`)
  const parts = raw.split('|||')
  if (parts.length < 2) throw new Error('Notes.app 追加备忘录返回格式异常')
  return {
    id: input.id,
    title: parts[0]!.trim(),
    modified: parts[1]!.trim(),
    appended: true
  }
}

export async function notesUpdate(
  input: { id: string; title?: string; body?: string },
  ctx: AppleContext = {}
): Promise<NotesUpdateResult> {
  if (input.title === undefined && input.body === undefined) {
    throw new Error('notes_update 至少需要提供 title 或 body 之一')
  }
  const updateLines: string[] = []
  if (input.body !== undefined) {
    const htmlBody =
      input.title !== undefined
        ? `<div><h1>${escapeHtmlText(input.title)}</h1></div><div>${escapeHtmlText(input.body)}</div>`
        : `<div>${escapeHtmlText(input.body)}</div>`
    updateLines.push(`set body of n to "${escapeAppleScript(htmlBody)}"`)
  } else if (input.title !== undefined) {
    updateLines.push(`set name of n to "${escapeAppleScript(input.title)}"`)
  }
  const script = `
tell application "Notes"
  try
    set n to note id "${escapeAppleScript(input.id)}"
  on error
    return "ERROR_NOT_FOUND"
  end try
  ${updateLines.join('\n  ')}
  set nName to name of n
  set nModified to (modification date of n) as «class isot» as string
  return nName & "|||" & nModified
end tell`
  const raw = await runInLane(OPERATION_PROFILES.notes, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Notes' })
  )
  if (raw === 'ERROR_NOT_FOUND') throw new Error(`未找到备忘录：${input.id}`)
  const parts = raw.split('|||')
  if (parts.length < 2) throw new Error('Notes.app 更新备忘录返回格式异常')
  return {
    id: input.id,
    title: parts[0]!.trim(),
    modified: parts[1]!.trim(),
    updated: true
  }
}

export async function notesDelete(input: { id: string }, ctx: AppleContext = {}): Promise<NotesDeleteResult> {
  const script = `
tell application "Notes"
  try
    set n to note id "${escapeAppleScript(input.id)}"
  on error
    return "ERROR_NOT_FOUND"
  end try
  set nName to name of n
  delete n
  return nName
end tell`
  const raw = await runInLane(OPERATION_PROFILES.notes, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Notes' })
  )
  if (raw === 'ERROR_NOT_FOUND') throw new Error(`未找到备忘录：${input.id}`)
  return {
    id: input.id,
    title: raw.trim(),
    deleted: true
  }
}
