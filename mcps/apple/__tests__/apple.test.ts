import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  appleToolMap,
  appleToolsSchema,
  calendarCreateEvent,
  calendarDeleteEvent,
  calendarListEvents,
  calendarSearch,
  calendarUpdateEvent,
  contactsSearch,
  keynoteExport,
  keynoteRead,
  mailCreateDraft,
  mailMarkMessage,
  mailSearch,
  notesAppend,
  notesCreate,
  notesDelete,
  notesListFolders,
  notesSearch,
  notesUpdate,
  numbersListTemplates,
  numbersRead,
  numbersSearch,
  pagesListTemplates,
  pagesRead,
  parseA1Range,
  remindersCreateReminder,
  remindersUpdateReminder,
  resolveLocalPath,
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
    expect(appleToolsSchema.length).toBe(65)
    expect(Object.keys(appleToolMap).length).toBe(65)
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

  it('支持备忘录创建/追加、日历创建/更新、邮件附件草稿与软链逃逸防护', async () => {
    const attFile = makeTempFile('report.pdf')
    const runner = createMockRunner({
      runAppleScript: vi.fn(async (script) => {
        if (script.includes('make new note')) return 'note-1|||Meeting Notes|||2026-12-24T10:00:00'
        if (script.includes('set body of n')) return 'Meeting Notes|||2026-12-24T10:05:00'
        return 'ok'
      }),
      runJxa: vi.fn(async (script) => {
        if (script.includes('cal.events.push')) {
          return JSON.stringify({
            uid: 'ev-new',
            calendar: 'Work',
            summary: 'Release Review',
            start: '2026-12-25T02:00:00.000Z',
            end: '2026-12-25T03:00:00.000Z',
            allDay: false,
            location: 'Room A',
            description: '',
            created: true
          })
        }
        return JSON.stringify({
          uid: 'ev-new',
          calendar: 'Work',
          summary: 'Release Review v2',
          start: '2026-12-25T02:00:00.000Z',
          end: '2026-12-25T03:30:00.000Z',
          allDay: false,
          location: 'Room B',
          description: '',
          updated: true
        })
      })
    })

    const created = await notesCreate({ title: 'Meeting Notes', body: 'Line 1' }, { runner })
    expect(created.created).toBe(true)
    const appended = await notesAppend({ id: 'note-1', text: 'Line 2' }, { runner })
    expect(appended.appended).toBe(true)

    const ev = await calendarCreateEvent(
      { summary: 'Release Review', start: '2026-12-25T02:00:00Z', end: '2026-12-25T03:00:00Z' },
      { runner }
    )
    expect(ev.created).toBe(true)
    const updated = await calendarUpdateEvent({ uid: 'ev-new', summary: 'Release Review v2' }, { runner })
    expect(updated.updated).toBe(true)

    const draft = await mailCreateDraft(
      { to: ['a@example.test'], subject: 'Report', body: 'See attached', attachments: [attFile] },
      { runner }
    )
    expect(draft.attachments?.length).toBe(1)

    const linkPath = path.join(os.tmpdir(), `mcp-apple-symlink-${Date.now()}`)
    fs.symlinkSync('/etc/hosts', linkPath)
    tempFiles.push(linkPath)
    expect(() => resolveLocalPath(linkPath, { mustExist: true })).toThrow(/不在允许目录/)
  })

  it('新增模板发现与 Notes/Mail/Calendar/Reminders CRUD 补齐工具正常工作', async () => {
    const runner = createMockRunner({
      runAppleScript: vi.fn(async (script) => {
        if (script.includes('tell application "Numbers"') && script.includes('every template')) {
          return 'Blank|||Personal Budget|||Invoice'
        }
        if (script.includes('tell application "Pages"') && script.includes('every template')) {
          return 'Blank|||Essay|||Resume'
        }
        if (script.includes('tell application "Notes"') && script.includes('delete n')) {
          return 'Old Note'
        }
        if (script.includes('tell application "Notes"')) {
          return 'Updated Note|||2026-12-24T12:00:00'
        }
        if (script.includes('tell application "Mail"')) {
          return 'true|||true'
        }
        return ''
      }),
      runJxa: vi.fn(async (script) => {
        if (script.includes('Application("Calendar")') && script.includes('app.delete(target)')) {
          return JSON.stringify({ uid: 'ev-del', calendar: 'Work', summary: 'Canceled Sync', deleted: true })
        }
        if (script.includes('Application("Reminders")')) {
          return JSON.stringify({
            id: 'rem-1',
            list: 'Inbox',
            name: 'Buy oat milk',
            body: '2 cartons',
            completed: false,
            priority: 1,
            dueDate: null,
            updated: true
          })
        }
        return '{}'
      })
    })

    const numTpls = await numbersListTemplates({}, { runner })
    expect(numTpls.count).toBe(3)
    expect(numTpls.templates).toContain('Personal Budget')

    const pageTpls = await pagesListTemplates({}, { runner })
    expect(pageTpls.count).toBe(3)
    expect(pageTpls.templates).toContain('Resume')

    await expect(notesUpdate({ id: 'note-1' }, { runner })).rejects.toThrow(/title.*body/)
    const nUpd = await notesUpdate({ id: 'note-1', title: 'Updated Note', body: 'New body' }, { runner })
    expect(nUpd.updated).toBe(true)
    expect(nUpd.title).toBe('Updated Note')

    const nDel = await notesDelete({ id: 'note-1' }, { runner })
    expect(nDel.deleted).toBe(true)
    expect(nDel.title).toBe('Old Note')

    await expect(mailMarkMessage({ messageId: 'm-1' }, { runner })).rejects.toThrow(/read.*flagged/)
    const mMark = await mailMarkMessage({ messageId: 'm-1', read: true, flagged: true, account: 'iCloud' }, { runner })
    expect(mMark.updated).toBe(true)
    expect(mMark.read).toBe(true)
    expect(mMark.flagged).toBe(true)

    const calDel = await calendarDeleteEvent({ uid: 'ev-del', calendar: 'Work' }, { runner })
    expect(calDel.deleted).toBe(true)
    expect(calDel.summary).toBe('Canceled Sync')

    await expect(remindersUpdateReminder({ id: 'rem-1' }, { runner })).rejects.toThrow(/至少需要提供/)
    const remUpd = await remindersUpdateReminder(
      { id: 'rem-1', title: 'Buy oat milk', notes: '2 cartons', dueDate: null, priority: 1 },
      { runner }
    )
    expect(remUpd.updated).toBe(true)
    expect(remUpd.dueDate).toBeNull()
  })
})
