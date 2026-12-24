import { OPERATION_PROFILES, escapeAppleScript, getRunner, runInLane, type AppleContext } from '../runner.js'

function parseFolderList(raw: string): Array<{ account: string; name: string; noteCount: number }> {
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

function parseNoteList(raw: string): Array<{ id: string; title: string; modified: string }> {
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

export async function notesListFolders(_input: Record<string, never>, ctx: AppleContext = {}) {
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
) {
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
) {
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

export async function notesReadNote(input: { id: string; maxBodyLength?: number }, ctx: AppleContext = {}) {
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
