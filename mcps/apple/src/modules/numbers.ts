import {
  OPERATION_PROFILES,
  escapeAppleScript,
  escapeJxa,
  getRunner,
  parseA1Range,
  resolveLocalPath,
  runInLane,
  sanitizeMdfindQuery,
  statSpotlightPaths,
  type AppleContext
} from '../runner.js'
import type {
  AppleFileSearchResult,
  NumbersAddSheetResult,
  NumbersCreateResult,
  NumbersExportResult,
  NumbersGetFormulasResult,
  NumbersInfoResult,
  NumbersListSheetsResult,
  NumbersListTemplatesResult,
  NumbersReadResult,
  NumbersRemoveSheetResult,
  NumbersSheetSummary,
  NumbersWriteResult
} from '../types.js'

function parseSheetList(raw: string): NumbersSheetSummary[] {
  if (!raw) return []
  return raw
    .split('###')
    .map((chunk) => {
      const parts = chunk.split('|||')
      const name = (parts[0] ?? '').trim()
      if (!name) return null
      const tables = (parts[1] ?? '')
        .split('^^^')
        .map((tStr) => {
          const fields = tStr.split('::')
          if (fields.length < 3) return null
          return {
            name: fields[0]!.trim(),
            rowCount: Number.parseInt(fields[1]!.trim(), 10) || 0,
            columnCount: Number.parseInt(fields[2]!.trim(), 10) || 0
          }
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
      return { name, tables }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
}

export async function numbersSearch(
  input: { query: string; limit?: number },
  ctx: AppleContext = {}
): Promise<AppleFileSearchResult> {
  const sanitized = sanitizeMdfindQuery(input.query)
  const limit = input.limit ?? 20
  const runner = getRunner(ctx)
  const paths = await runInLane(OPERATION_PROFILES.spotlight, () =>
    runner.runMdfind(
      `kMDItemContentType == 'com.apple.iWork.numbers.sffnumbers' && kMDItemDisplayName == '*${sanitized}*'cd`,
      { timeoutMs: ctx.timeoutMs ?? OPERATION_PROFILES.spotlight.timeoutMs, appName: 'Spotlight' }
    )
  )
  return { count: Math.min(paths.length, limit), files: statSpotlightPaths(paths, limit) }
}

export async function numbersInfo(input: { file: string }, ctx: AppleContext = {}): Promise<NumbersInfoResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const escaped = escapeAppleScript(resolved)
  const script = `
tell application "Numbers"
  set doc to open POSIX file "${escaped}"
  set sheetCount to count of sheets of doc
  set docName to name of doc
  set tableCount to 0
  repeat with s in sheets of doc
    set tableCount to tableCount + (count of tables of s)
  end repeat
  close doc saving no
  return docName & "|||" & (sheetCount as string) & "|||" & (tableCount as string)
end tell`
  const raw = await runInLane(OPERATION_PROFILES.numbers, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Numbers' })
  )
  const parts = raw.split('|||')
  if (parts.length < 3) throw new Error('Numbers 返回格式异常')
  return {
    name: parts[0]!.trim(),
    sheetCount: Number.parseInt(parts[1]!.trim(), 10) || 0,
    tableCount: Number.parseInt(parts[2]!.trim(), 10) || 0,
    path: resolved
  }
}

export async function numbersListSheets(
  input: { file: string },
  ctx: AppleContext = {}
): Promise<NumbersListSheetsResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const escaped = escapeAppleScript(resolved)
  const script = `
tell application "Numbers"
  set doc to open POSIX file "${escaped}"
  set resultList to {}
  repeat with s in sheets of doc
    set sheetName to name of s
    set tableNames to {}
    repeat with t in tables of s
      set tName to name of t
      set rowCount to row count of t
      set colCount to column count of t
      set end of tableNames to tName & "::" & (rowCount as string) & "::" & (colCount as string)
    end repeat
    set end of resultList to sheetName & "|||" & (my joinList(tableNames, "^^^"))
  end repeat
  close doc saving no
  return my joinList(resultList, "###")
end tell

on joinList(theList, delim)
  set oldDelim to AppleScript's text item delimiters
  set AppleScript's text item delimiters to delim
  set theResult to theList as string
  set AppleScript's text item delimiters to oldDelim
  return theResult
end joinList`
  const raw = await runInLane(OPERATION_PROFILES.numbers, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Numbers' })
  )
  return { path: resolved, sheets: parseSheetList(raw) }
}

export async function numbersRead(
  input: { file: string; sheet?: string; table?: string; range: string },
  ctx: AppleContext = {}
): Promise<NumbersReadResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const parsed = parseA1Range(input.range)
  const cellCount = (parsed.endRow - parsed.startRow + 1) * (parsed.endCol - parsed.startCol + 1)
  if (cellCount > 2000) {
    throw new Error(`单次读取单元格数量过多（${cellCount} > 2000），请缩小 range 范围`)
  }
  const sheetSelector = input.sheet ? `sheets.byName("${escapeJxa(input.sheet)}")` : 'sheets[0]'
  const tableSelector = input.table ? `tables.byName("${escapeJxa(input.table)}")` : 'tables[0]'
  const script = `
var app = Application("Numbers");
var doc = app.open(Path("${escapeJxa(resolved)}"));
var sht = doc.${sheetSelector};
var tbl = sht.${tableSelector};
var startRow = ${parsed.startRow}; var startCol = ${parsed.startCol};
var endRow = Math.min(${parsed.endRow}, tbl.rowCount() - 1);
var endCol = Math.min(${parsed.endCol}, tbl.columnCount() - 1);
var cols = tbl.columnCount();
var rows = [];
for (var r = startRow; r <= endRow; r++) {
  var row = [];
  for (var c = startCol; c <= endCol; c++) {
    var val = tbl.cells[r * cols + c].value();
    row.push(val === null || val === undefined ? "" : val);
  }
  rows.push(row);
}
var res = JSON.stringify({
  sheet: sht.name(),
  table: tbl.name(),
  range: "${escapeJxa(input.range)}",
  rows: rows,
  rowCount: rows.length,
  columnCount: rows[0] ? rows[0].length : 0
});
doc.close({saving: "no"});
res;`
  const raw = await runInLane(OPERATION_PROFILES.numbers, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Numbers' })
  )
  return JSON.parse(raw) as NumbersReadResult
}

export async function numbersGetFormulas(
  input: { file: string; sheet?: string; table?: string; range: string },
  ctx: AppleContext = {}
): Promise<NumbersGetFormulasResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const parsed = parseA1Range(input.range)
  const cellCount = (parsed.endRow - parsed.startRow + 1) * (parsed.endCol - parsed.startCol + 1)
  if (cellCount > 2000) {
    throw new Error(`单次读取公式单元格数量过多（${cellCount} > 2000），请缩小 range 范围`)
  }
  const sheetSelector = input.sheet ? `sheets.byName("${escapeJxa(input.sheet)}")` : 'sheets[0]'
  const tableSelector = input.table ? `tables.byName("${escapeJxa(input.table)}")` : 'tables[0]'
  const script = `
var app = Application("Numbers");
var doc = app.open(Path("${escapeJxa(resolved)}"));
var sht = doc.${sheetSelector};
var tbl = sht.${tableSelector};
var startRow = ${parsed.startRow}; var startCol = ${parsed.startCol};
var endRow = Math.min(${parsed.endRow}, tbl.rowCount() - 1);
var endCol = Math.min(${parsed.endCol}, tbl.columnCount() - 1);
var cols = tbl.columnCount();
var rows = [];
for (var r = startRow; r <= endRow; r++) {
  var row = [];
  for (var c = startCol; c <= endCol; c++) {
    var formula = tbl.cells[r * cols + c].formula();
    row.push(formula === null || formula === undefined ? "" : formula);
  }
  rows.push(row);
}
var res = JSON.stringify({
  sheet: sht.name(),
  table: tbl.name(),
  range: "${escapeJxa(input.range)}",
  formulas: rows,
  rowCount: rows.length,
  columnCount: rows[0] ? rows[0].length : 0
});
doc.close({saving: "no"});
res;`
  const raw = await runInLane(OPERATION_PROFILES.numbers, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Numbers' })
  )
  return JSON.parse(raw) as NumbersGetFormulasResult
}

export async function numbersWrite(
  input: { file: string; data: unknown[][]; sheet?: string; table?: string; range?: string },
  ctx: AppleContext = {}
): Promise<NumbersWriteResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  if (!Array.isArray(input.data) || input.data.length === 0) {
    throw new Error('写入数据 data 必须是非空二维数组')
  }
  const start = input.range ? parseA1Range(input.range) : { startRow: 0, startCol: 0 }
  const sheetSelector = input.sheet ? `sheets.byName("${escapeJxa(input.sheet)}")` : 'sheets[0]'
  const tableSelector = input.table ? `tables.byName("${escapeJxa(input.table)}")` : 'tables[0]'
  const dataJson = escapeJxa(JSON.stringify(input.data))
  const script = `
var app = Application("Numbers");
var doc = app.open(Path("${escapeJxa(resolved)}"));
var sht = doc.${sheetSelector};
var tbl = sht.${tableSelector};
var startRow = ${start.startRow}; var startCol = ${start.startCol};
var data = JSON.parse("${dataJson}");
var cols = tbl.columnCount();
var written = 0;
for (var r = 0; r < data.length; r++) {
  var row = data[r];
  for (var c = 0; c < row.length; c++) {
    tbl.cells[(startRow + r) * cols + (startCol + c)].value = row[c];
    written++;
  }
}
doc.close({saving: "yes"});
JSON.stringify({ path: "${escapeJxa(resolved)}", cellsWritten: written, rows: data.length, columns: data[0].length });`
  const raw = await runInLane(OPERATION_PROFILES.numbers, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Numbers' })
  )
  return JSON.parse(raw) as NumbersWriteResult
}

export async function numbersCreate(
  input: { file: string; data?: unknown[][]; template?: string },
  ctx: AppleContext = {}
): Promise<NumbersCreateResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: false })
  const escaped = escapeAppleScript(resolved)
  const templateClause = input.template
    ? `set doc to make new document with properties {document template:template "${escapeAppleScript(input.template)}"}`
    : 'set doc to make new document'
  const script = `
tell application "Numbers"
  ${templateClause}
  set docPath to POSIX file "${escaped}"
  save doc in docPath
  close doc
  return "ok"
end tell`
  await runInLane(OPERATION_PROFILES.numbers, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Numbers' })
  )
  if (input.data && input.data.length > 0) {
    const written = await numbersWrite({ file: resolved, data: input.data }, ctx)
    return { ...written, path: resolved, created: true }
  }
  return { path: resolved, created: true }
}

export async function numbersAddSheet(
  input: { file: string; name: string },
  ctx: AppleContext = {}
): Promise<NumbersAddSheetResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const script = `
tell application "Numbers"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  tell doc
    make new sheet with properties {name:"${escapeAppleScript(input.name)}"}
  end tell
  save doc
  close doc
  return "ok"
end tell`
  await runInLane(OPERATION_PROFILES.numbers, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Numbers' })
  )
  return { path: resolved, sheet: input.name, added: true }
}

export async function numbersRemoveSheet(
  input: { file: string; name: string },
  ctx: AppleContext = {}
): Promise<NumbersRemoveSheetResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const script = `
tell application "Numbers"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  tell doc
    delete sheet "${escapeAppleScript(input.name)}"
  end tell
  save doc
  close doc
  return "ok"
end tell`
  await runInLane(OPERATION_PROFILES.numbers, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Numbers' })
  )
  return { path: resolved, sheet: input.name, removed: true }
}

export async function numbersExport(
  input: { file: string; format: 'csv' | 'pdf' | 'xlsx'; dest?: string },
  ctx: AppleContext = {}
): Promise<NumbersExportResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const dest = input.dest
    ? resolveLocalPath(input.dest, { workspace: ctx.workspace, mustExist: false })
    : resolved.replace(/\.numbers$/i, `.${input.format}`)
  const formatMap: Record<'csv' | 'pdf' | 'xlsx', string> = {
    csv: 'CSV',
    pdf: 'PDF',
    xlsx: 'Microsoft Excel'
  }
  const script = `
tell application "Numbers"
  set doc to open POSIX file "${escapeAppleScript(resolved)}"
  export doc to POSIX file "${escapeAppleScript(dest)}" as ${formatMap[input.format]}
  close doc saving no
  return "ok"
end tell`
  await runInLane(OPERATION_PROFILES.numbers, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 30_000, appName: 'Numbers' })
  )
  return { path: dest, format: input.format }
}

export async function numbersListTemplates(
  _input: Record<string, never>,
  ctx: AppleContext = {}
): Promise<NumbersListTemplatesResult> {
  const script = `
tell application "Numbers"
  set tplNames to name of every template
  set oldDelim to AppleScript's text item delimiters
  set AppleScript's text item delimiters to "|||"
  set resultText to tplNames as string
  set AppleScript's text item delimiters to oldDelim
  return resultText
end tell`
  const raw = await runInLane(OPERATION_PROFILES.numbers, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Numbers' })
  )
  const templates = raw
    .split('|||')
    .map((s) => s.trim())
    .filter(Boolean)
  return { count: templates.length, templates }
}
