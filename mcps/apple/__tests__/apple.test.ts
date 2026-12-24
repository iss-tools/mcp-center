import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  appleToolMap,
  appleToolsSchema,
  calendarListEvents,
  calendarSearch,
  contactsSearch,
  keynoteExport,
  keynoteRead,
  mailSearch,
  notesListFolders,
  notesSearch,
  numbersRead,
  numbersSearch,
  pagesRead,
  parseA1Range,
  remindersCreateReminder,
  type AppleRunner
} from '../src/index.js'

function createMockRunner(overrides: Partial<AppleRunner> = {}): AppleRunner {
  return {
    runAppleScript: vi.fn(async () => ''),
    runJxa: vi.fn(async () => '[]'),
    runMdfind: vi.fn(async () => []),
    ...overrides
  }
}

describe('mcps/apple 工具集', () => {
  const tempFiles: string[] = []

  afterEach(() => {
    for (const file of tempFiles.splice(0)) {
      fs.rmSync(file, { force: true })
    }
    vi.restoreAllMocks()
  })

  function makeTempFile(name: string): string {
    const file = path.join(os.tmpdir(), `mcp-apple-test-${Date.now()}-${name}`)
    fs.writeFileSync(file, 'placeholder')
    tempFiles.push(file)
    return file
  }

  it('导出的 schema 与 toolMap 一一对应且覆盖 8 大 Apple 模块', () => {
    expect(appleToolsSchema.length).toBe(54)
    expect(Object.keys(appleToolMap).length).toBe(54)
    for (const prefix of [
      'numbers_',
      'pages_',
      'keynote_',
      'notes_',
      'mail_',
      'calendar_',
      'reminders_',
      'contacts_'
    ]) {
      expect(appleToolsSchema.some((s) => s.name.startsWith(prefix))).toBe(true)
    }
  })

  it('parseA1Range 正确解析单个单元格与区间并拒绝非法输入', () => {
    expect(parseA1Range('A1:C3')).toEqual({ startRow: 0, startCol: 0, endRow: 2, endCol: 2 })
    expect(parseA1Range('AA2')).toEqual({ startRow: 1, startCol: 26, endRow: 1, endCol: 26 })
    expect(() => parseA1Range('C3:A1')).toThrow()
    expect(() => parseA1Range('invalid')).toThrow()
  })

  it('numbers_search / numbers_read / pages_read / keynote_read 正确调用 mdfind 与 osascript', async () => {
    const numFile = makeTempFile('budget.numbers')
    const pagesFile = makeTempFile('brief.pages')
    const keyFile = makeTempFile('deck.key')

    const runner = createMockRunner({
      runMdfind: vi.fn(async () => [numFile]),
      runJxa: vi.fn(async () =>
        JSON.stringify({
          sheet: 'Sheet 1',
          table: 'Table 1',
          range: 'A1:B2',
          rows: [
            ['Item', 'Cost'],
            ['Coffee', 35]
          ],
          rowCount: 2,
          columnCount: 2
        })
      ),
      runAppleScript: vi.fn(async (script) => {
        if (script.includes('application "Pages"')) return 'Hello Pages World|||3|||1'
        if (script.includes('application "Keynote"')) return '1|||Intro|||Welcome|||Speaker note|||Title|||false'
        return ''
      })
    })

    const found = await numbersSearch({ query: 'budget' }, { runner })
    expect(found.count).toBe(1)
    expect(found.files[0]?.name).toContain('budget.numbers')

    const table = await numbersRead({ file: numFile, range: 'A1:B2' }, { runner })
    expect(table.rows).toEqual([
      ['Item', 'Cost'],
      ['Coffee', 35]
    ])

    const doc = await pagesRead({ file: pagesFile }, { runner })
    expect(doc.text).toBe('Hello Pages World')
    expect(doc.wordCount).toBe(3)

    const deck = await keynoteRead({ file: keyFile }, { runner })
    expect(deck.slides[0]?.title).toBe('Intro')
    expect(deck.slides[0]?.notes).toBe('Speaker note')

    await expect(keynoteExport({ file: keyFile, format: 'png' }, { runner })).rejects.toThrow(/slideIndex/)
  })

  it('安全护栏：拒绝超大单元格读取、Notes 正文搜索、Mail 全库正文扫描、Calendar 超 31 天查询', async () => {
    const numFile = makeTempFile('huge.numbers')
    const runner = createMockRunner()

    await expect(numbersRead({ file: numFile, range: 'A1:Z200' }, { runner })).rejects.toThrow(/2000/)
    await expect(notesSearch({ query: 'secret', searchIn: 'body' }, { runner })).rejects.toThrow(/标题/)
    await expect(
      mailSearch({ query: 'invoice', account: 'all', mailbox: 'all', searchIn: 'body' }, { runner })
    ).rejects.toThrow(/卡死/)
    await expect(calendarListEvents({ start: '2026-01-01', end: '2026-03-15' }, { runner })).rejects.toThrow(/31 天/)
  })

  it('Notes / Calendar / Reminders / Contacts 解析 JXA 与 AppleScript 输出', async () => {
    const runner = createMockRunner({
      runAppleScript: vi.fn(async () => 'iCloud|||Work|||12###On My Mac|||Drafts|||3'),
      runJxa: vi.fn(async (script) => {
        if (script.includes('Application("Calendar")')) {
          return JSON.stringify([
            {
              uid: 'ev-1',
              calendar: 'Work',
              summary: 'MCP Sync',
              start: '2026-12-24T02:00:00.000Z',
              end: '2026-12-24T03:00:00.000Z',
              allDay: false,
              location: 'Zoom',
              description: ''
            }
          ])
        }
        if (script.includes('Application("Reminders")')) {
          return JSON.stringify({ id: 'rem-1', list: 'Inbox', name: 'Buy milk', created: true })
        }
        if (script.includes('Application("Contacts")')) {
          return JSON.stringify([
            { id: 'c-1', name: 'Alice Chen', organization: 'Acme', emails: ['alice@example.test'], phones: [] }
          ])
        }
        return '[]'
      })
    })

    const folders = await notesListFolders({}, { runner })
    expect(folders.count).toBe(2)
    expect(folders.folders[0]?.name).toBe('Work')

    const events = await calendarSearch({ query: 'mcp', start: '2026-12-24', end: '2026-12-25' }, { runner })
    expect(events.count).toBe(1)

    const rem = await remindersCreateReminder({ title: 'Buy milk', list: 'Inbox' }, { runner })
    expect(rem.created).toBe(true)

    const people = await contactsSearch({ query: 'alice' }, { runner })
    expect(people.count).toBe(1)
    expect(people.contacts[0]?.name).toBe('Alice Chen')
  })
})
