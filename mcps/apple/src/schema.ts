import { z } from 'zod'
import {
  keynoteAddSlide,
  keynoteCreate,
  keynoteEditSlide,
  keynoteExport,
  keynoteInfo,
  keynoteListThemes,
  keynoteRead,
  keynoteRemoveSlide,
  keynoteReorderSlides,
  keynoteSearch
} from './modules/keynote.js'
import {
  mailCreateDraft,
  mailFlagged,
  mailListAccounts,
  mailReadMessage,
  mailSaveAttachment,
  mailSearch,
  mailUnreadSummary
} from './modules/mail.js'
import { notesListFolders, notesListNotes, notesReadNote, notesSearch } from './modules/notes.js'
import {
  numbersAddSheet,
  numbersCreate,
  numbersExport,
  numbersGetFormulas,
  numbersInfo,
  numbersListSheets,
  numbersRead,
  numbersRemoveSheet,
  numbersSearch,
  numbersWrite
} from './modules/numbers.js'
import {
  pagesCreate,
  pagesExport,
  pagesFindReplace,
  pagesInfo,
  pagesInsertTable,
  pagesListSections,
  pagesRead,
  pagesSearch,
  pagesWrite
} from './modules/pages.js'
import {
  calendarListCalendars,
  calendarListEvents,
  calendarSearch,
  calendarToday,
  contactsListGroups,
  contactsReadContact,
  contactsSearch,
  remindersCompleteReminder,
  remindersCreateList,
  remindersCreateReminder,
  remindersDeleteReminder,
  remindersListLists,
  remindersListReminders,
  remindersToday
} from './modules/pim.js'

const matrixSchema = z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))

// -------------------- Numbers --------------------

export const numbersSearchSchema = {
  name: 'numbers_search',
  description: '通过 Spotlight 搜索本机 Numbers 表格文件（.numbers）',
  operation: 'read',
  shape: {
    query: z.string().min(1).describe('文件名关键词'),
    limit: z.number().int().min(1).max(100).optional().describe('返回条数上限，默认 20')
  }
} as const

export const numbersInfoSchema = {
  name: 'numbers_info',
  description: '查看 Numbers 表格文档基本信息（工作表数、数据表数）',
  operation: 'read',
  shape: { file: z.string().min(1).describe('.numbers 文件路径') }
} as const

export const numbersListSheetsSchema = {
  name: 'numbers_list_sheets',
  description: '列出 Numbers 文档的所有工作表与数据表名称及行列数',
  operation: 'read',
  shape: { file: z.string().min(1).describe('.numbers 文件路径') }
} as const

export const numbersReadSchema = {
  name: 'numbers_read',
  description: '读取 Numbers 表格指定单元格范围的数据（必须指定 range，单次最多 2000 单元格）',
  operation: 'read',
  shape: {
    file: z.string().min(1).describe('.numbers 文件路径'),
    range: z.string().min(1).describe('单元格范围（如 A1:D20）'),
    sheet: z.string().optional().describe('工作表名，默认首个工作表'),
    table: z.string().optional().describe('数据表名，默认首个数据表')
  }
} as const

export const numbersGetFormulasSchema = {
  name: 'numbers_get_formulas',
  description: '读取 Numbers 表格指定单元格范围的公式（必须指定 range）',
  operation: 'read',
  shape: {
    file: z.string().min(1).describe('.numbers 文件路径'),
    range: z.string().min(1).describe('单元格范围（如 A1:D20）'),
    sheet: z.string().optional().describe('工作表名，默认首个工作表'),
    table: z.string().optional().describe('数据表名，默认首个数据表')
  }
} as const

export const numbersWriteSchema = {
  name: 'numbers_write',
  description: '向 Numbers 表格写入二维数组数据并保存',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('.numbers 文件路径'),
    data: matrixSchema.describe('二维数组数据，例如 [["项目","金额"],["餐饮",120]]'),
    sheet: z.string().optional().describe('工作表名，默认首个工作表'),
    table: z.string().optional().describe('数据表名，默认首个数据表'),
    range: z.string().optional().describe('起始单元格坐标（如 B2），默认 A1')
  }
} as const

export const numbersCreateSchema = {
  name: 'numbers_create',
  description: '新建 Numbers 表格文件，可选指定模板与初始数据',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('目标 .numbers 文件路径'),
    data: matrixSchema.optional().describe('可选初始二维数组数据'),
    template: z.string().optional().describe('可选 Numbers 模板名称')
  }
} as const

export const numbersAddSheetSchema = {
  name: 'numbers_add_sheet',
  description: '在 Numbers 文档中新增一个工作表',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('.numbers 文件路径'),
    name: z.string().min(1).describe('新工作表名称')
  }
} as const

export const numbersRemoveSheetSchema = {
  name: 'numbers_remove_sheet',
  description: '删除 Numbers 文档中的指定工作表',
  operation: 'delete',
  shape: {
    file: z.string().min(1).describe('.numbers 文件路径'),
    name: z.string().min(1).describe('要删除的工作表名称')
  }
} as const

export const numbersExportSchema = {
  name: 'numbers_export',
  description: '将 Numbers 文档导出为 CSV、PDF 或 XLSX',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('.numbers 文件路径'),
    format: z.enum(['csv', 'pdf', 'xlsx']).describe('导出格式'),
    dest: z.string().optional().describe('导出目标路径，默认同目录同名替换后缀')
  }
} as const

// -------------------- Pages --------------------

export const pagesSearchSchema = {
  name: 'pages_search',
  description: '通过 Spotlight 搜索本机 Pages 文档（.pages）',
  operation: 'read',
  shape: {
    query: z.string().min(1).describe('文件名关键词'),
    limit: z.number().int().min(1).max(100).optional().describe('返回条数上限，默认 20')
  }
} as const

export const pagesInfoSchema = {
  name: 'pages_info',
  description: '查看 Pages 文档元信息（字数、页数）',
  operation: 'read',
  shape: { file: z.string().min(1).describe('.pages 文件路径') }
} as const

export const pagesReadSchema = {
  name: 'pages_read',
  description: '读取 Pages 文档正文文本',
  operation: 'read',
  shape: { file: z.string().min(1).describe('.pages 文件路径') }
} as const

export const pagesWriteSchema = {
  name: 'pages_write',
  description: '替换 Pages 文档正文内容并保存',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('.pages 文件路径'),
    text: z.string().describe('新的正文文本')
  }
} as const

export const pagesCreateSchema = {
  name: 'pages_create',
  description: '新建 Pages 文档，可选指定模板与正文',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('目标 .pages 文件路径'),
    text: z.string().optional().describe('初始正文文本'),
    template: z.string().optional().describe('可选 Pages 模板名称')
  }
} as const

export const pagesFindReplaceSchema = {
  name: 'pages_find_replace',
  description: '在 Pages 文档中查找并替换文本',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('.pages 文件路径'),
    find: z.string().min(1).describe('要查找的文本'),
    replace: z.string().describe('替换后的文本'),
    all: z.boolean().optional().describe('是否全部替换，默认 true')
  }
} as const

export const pagesInsertTableSchema = {
  name: 'pages_insert_table',
  description: '向 Pages 文档中插入二维表格数据',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('.pages 文件路径'),
    data: matrixSchema.describe('二维表格数据')
  }
} as const

export const pagesListSectionsSchema = {
  name: 'pages_list_sections',
  description: '列出 Pages 文档的各个章节预览及字数',
  operation: 'read',
  shape: { file: z.string().min(1).describe('.pages 文件路径') }
} as const

export const pagesExportSchema = {
  name: 'pages_export',
  description: '将 Pages 文档导出为 PDF、DOCX、TXT 或 EPUB',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('.pages 文件路径'),
    format: z.enum(['pdf', 'docx', 'txt', 'epub']).describe('导出格式'),
    dest: z.string().optional().describe('导出目标路径，默认同目录同名替换后缀')
  }
} as const

// -------------------- Keynote --------------------

export const keynoteSearchSchema = {
  name: 'keynote_search',
  description: '通过 Spotlight 搜索本机 Keynote 演示文稿（.key）',
  operation: 'read',
  shape: {
    query: z.string().min(1).describe('文件名关键词'),
    limit: z.number().int().min(1).max(100).optional().describe('返回条数上限，默认 20')
  }
} as const

export const keynoteInfoSchema = {
  name: 'keynote_info',
  description: '查看 Keynote 演示文稿元信息（页数、主题）',
  operation: 'read',
  shape: { file: z.string().min(1).describe('.key 文件路径') }
} as const

export const keynoteReadSchema = {
  name: 'keynote_read',
  description: '读取 Keynote 全部或指定页的标题、正文、演讲者备注和版式',
  operation: 'read',
  shape: {
    file: z.string().min(1).describe('.key 文件路径'),
    slideIndex: z.number().int().min(1).optional().describe('可选页码（从 1 开始），不传则返回全部页')
  }
} as const

export const keynoteCreateSchema = {
  name: 'keynote_create',
  description: '新建 Keynote 演示文稿，可选指定主题',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('目标 .key 文件路径'),
    theme: z.string().optional().describe('可选主题名称（可通过 keynote_list_themes 查看）')
  }
} as const

export const keynoteAddSlideSchema = {
  name: 'keynote_add_slide',
  description: '向 Keynote 添加一页幻灯片',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('.key 文件路径'),
    layout: z.string().optional().describe('版式名称'),
    title: z.string().optional().describe('标题文本'),
    body: z.string().optional().describe('正文文本'),
    notes: z.string().optional().describe('演讲者备注'),
    position: z.number().int().min(1).optional().describe('插入到第几页之后，不传则追加到末尾')
  }
} as const

export const keynoteEditSlideSchema = {
  name: 'keynote_edit_slide',
  description: '编辑 Keynote 指定页的标题、正文或演讲者备注',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('.key 文件路径'),
    slideIndex: z.number().int().min(1).describe('页码（从 1 开始）'),
    title: z.string().optional().describe('新标题'),
    body: z.string().optional().describe('新正文'),
    notes: z.string().optional().describe('新演讲者备注')
  }
} as const

export const keynoteRemoveSlideSchema = {
  name: 'keynote_remove_slide',
  description: '删除 Keynote 指定页幻灯片',
  operation: 'delete',
  shape: {
    file: z.string().min(1).describe('.key 文件路径'),
    slideIndex: z.number().int().min(1).describe('要删除的页码（从 1 开始）')
  }
} as const

export const keynoteReorderSlidesSchema = {
  name: 'keynote_reorder_slides',
  description: '调整 Keynote 幻灯片顺序',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('.key 文件路径'),
    from: z.number().int().min(1).describe('源页码（从 1 开始）'),
    to: z.number().int().min(1).describe('目标页码（从 1 开始）')
  }
} as const

export const keynoteListThemesSchema = {
  name: 'keynote_list_themes',
  description: '列出当前系统 Keynote 可用的全部主题名称',
  operation: 'read',
  shape: {}
} as const

export const keynoteExportSchema = {
  name: 'keynote_export',
  description: '将 Keynote 导出为 PDF、PPTX、PNG 或 JPEG（导出图片必须指定 slideIndex）',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('.key 文件路径'),
    format: z.enum(['pdf', 'pptx', 'png', 'jpeg']).describe('导出格式'),
    dest: z.string().optional().describe('导出目标路径'),
    slideIndex: z.number().int().min(1).optional().describe('导出 png/jpeg 时必填，指定单页页码')
  }
} as const

// -------------------- Notes --------------------

export const notesListFoldersSchema = {
  name: 'notes_list_folders',
  description: '列出 Apple 备忘录的所有账号文件夹及备忘录数量',
  operation: 'read',
  shape: {}
} as const

export const notesListNotesSchema = {
  name: 'notes_list_notes',
  description: '列出 Apple 备忘录摘要列表（id、标题、修改时间），支持按文件夹和账号筛选',
  operation: 'read',
  shape: {
    folder: z.string().optional().describe('文件夹名称'),
    account: z.string().optional().describe('账号名称（文件夹重名时配合指定）'),
    limit: z.number().int().min(1).max(200).optional().describe('返回条数上限，默认 50')
  }
} as const

export const notesSearchSchema = {
  name: 'notes_search',
  description: '按标题搜索 Apple 备忘录（为防止 Notes.app 卡死，仅允许按标题搜索）',
  operation: 'read',
  shape: {
    query: z.string().min(1).describe('标题搜索关键词'),
    searchIn: z.enum(['title', 'body', 'all']).optional().describe('搜索范围，仅允许 title（默认）'),
    limit: z.number().int().min(1).max(200).optional().describe('返回条数上限，默认 20')
  }
} as const

export const notesReadNoteSchema = {
  name: 'notes_read_note',
  description: '按 ID 读取 Apple 备忘录完整纯文本内容',
  operation: 'read',
  shape: {
    id: z.string().min(1).describe('备忘录 ID（来自 notes_list_notes 或 notes_search）'),
    maxBodyLength: z.number().int().min(0).max(1_000_000).optional().describe('正文最大字符数，默认 8000，0 为不截断')
  }
} as const

// -------------------- Mail --------------------

export const mailListAccountsSchema = {
  name: 'mail_list_accounts',
  description: '列出 Apple 邮件（Mail.app）已配置的账号及邮箱目录',
  operation: 'read',
  shape: {}
} as const

export const mailUnreadSummarySchema = {
  name: 'mail_unread_summary',
  description: '查看各 Apple 邮件账号的未读数量及近期未读邮件头信息',
  operation: 'read',
  shape: {
    limit: z.number().int().min(1).max(50).optional().describe('每个账号返回的近期未读条数，默认 10')
  }
} as const

export const mailSearchSchema = {
  name: 'mail_search',
  description: '搜索 Apple 邮件（支持按主题/发件人/正文筛选及分页，禁止全账号全邮箱正文扫描）',
  operation: 'read',
  shape: {
    query: z.string().min(1).describe('搜索关键词'),
    account: z.string().optional().describe('指定账号名（或 all）'),
    mailbox: z.string().optional().describe('指定邮箱名（默认 INBOX，或 all）'),
    searchIn: z.enum(['subject', 'sender', 'body', 'all']).optional().describe('匹配字段，默认 subject'),
    limit: z.number().int().min(1).max(100).optional().describe('每页条数，默认 20'),
    offset: z.number().int().min(0).optional().describe('分页偏移，默认 0')
  }
} as const

export const mailReadMessageSchema = {
  name: 'mail_read_message',
  description: '按 messageId 读取 Apple 邮件正文、收件人及附件清单',
  operation: 'read',
  shape: {
    messageId: z.string().min(1).describe('邮件 Message-ID'),
    account: z.string().optional().describe('所属账号名（推荐传入以加速定位）'),
    mailbox: z.string().optional().describe('所属邮箱名（如 INBOX）'),
    maxBodyLength: z.number().int().min(0).max(1_000_000).optional().describe('正文最大字符数，默认 8000')
  }
} as const

export const mailFlaggedSchema = {
  name: 'mail_flagged',
  description: '列出 Apple 邮件中所有已标旗（Flagged）的邮件',
  operation: 'read',
  shape: {
    limit: z.number().int().min(1).max(100).optional().describe('每页条数，默认 20'),
    offset: z.number().int().min(0).optional().describe('分页偏移，默认 0')
  }
} as const

export const mailCreateDraftSchema = {
  name: 'mail_create_draft',
  description: '在 Mail.app 中新建一封可见的邮件草稿供人工审阅发送',
  operation: 'write',
  shape: {
    to: z.array(z.string().min(1)).min(1).describe('收件人邮箱列表'),
    subject: z.string().describe('邮件主题'),
    body: z.string().describe('邮件正文'),
    cc: z.array(z.string().min(1)).optional().describe('抄送列表'),
    bcc: z.array(z.string().min(1)).optional().describe('密送列表'),
    account: z.string().optional().describe('发件人邮箱或账号')
  }
} as const

export const mailSaveAttachmentSchema = {
  name: 'mail_save_attachment',
  description: '将指定邮件的某个附件保存到本地目录（必须提供 account 与 mailbox）',
  operation: 'write',
  shape: {
    messageId: z.string().min(1).describe('邮件 Message-ID'),
    index: z.number().int().min(0).describe('附件序号（从 0 开始）'),
    outputDir: z.string().min(1).describe('保存目标目录'),
    account: z.string().min(1).describe('所属账号名'),
    mailbox: z.string().min(1).describe('所属邮箱名')
  }
} as const

// -------------------- Calendar / Reminders / Contacts --------------------

export const calendarListCalendarsSchema = {
  name: 'calendar_list_calendars',
  description: '列出 Apple 日历中的所有日历名称及可写状态',
  operation: 'read',
  shape: {}
} as const

export const calendarListEventsSchema = {
  name: 'calendar_list_events',
  description: '查询 Apple 日历指定时间范围内的日程（单次跨度上限 31 天）',
  operation: 'read',
  shape: {
    start: z.string().min(1).describe('开始时间（ISO 8601，如 2026-12-24）'),
    end: z.string().min(1).describe('结束时间（ISO 8601，如 2026-12-31）'),
    calendar: z.string().optional().describe('可选日历名称筛选'),
    limit: z.number().int().min(1).max(300).optional().describe('返回条数上限，默认 100')
  }
} as const

export const calendarTodaySchema = {
  name: 'calendar_today',
  description: '获取今日全部 Apple 日历日程',
  operation: 'read',
  shape: {}
} as const

export const calendarSearchSchema = {
  name: 'calendar_search',
  description: '在指定日期范围内按标题、地点或备注搜索 Apple 日历日程（上限 31 天）',
  operation: 'read',
  shape: {
    query: z.string().min(1).describe('搜索关键词'),
    start: z.string().min(1).describe('开始时间（ISO 8601）'),
    end: z.string().min(1).describe('结束时间（ISO 8601）'),
    limit: z.number().int().min(1).max(200).optional().describe('返回条数上限，默认 50')
  }
} as const

export const remindersListListsSchema = {
  name: 'reminders_list_lists',
  description: '列出 Apple 提醒事项的所有清单及条目数',
  operation: 'read',
  shape: {}
} as const

export const remindersListRemindersSchema = {
  name: 'reminders_list_reminders',
  description: '列出 Apple 提醒事项条目（支持按清单与完成状态筛选）',
  operation: 'read',
  shape: {
    list: z.string().optional().describe('清单名称，不传则查询全部清单'),
    includeCompleted: z.boolean().optional().describe('是否包含已完成条目，默认 false'),
    limit: z.number().int().min(1).max(300).optional().describe('返回条数上限，默认 100')
  }
} as const

export const remindersTodaySchema = {
  name: 'reminders_today',
  description: '列出今天到期及已逾期的未完成提醒事项',
  operation: 'read',
  shape: {}
} as const

export const remindersCreateListSchema = {
  name: 'reminders_create_list',
  description: '新建一个 Apple 提醒事项清单',
  operation: 'write',
  shape: { name: z.string().min(1).describe('清单名称') }
} as const

export const remindersCreateReminderSchema = {
  name: 'reminders_create_reminder',
  description: '新建一条 Apple 提醒事项',
  operation: 'write',
  shape: {
    title: z.string().min(1).describe('提醒标题'),
    list: z.string().optional().describe('目标清单名，不传则使用默认清单'),
    notes: z.string().optional().describe('备注说明'),
    dueDate: z.string().optional().describe('到期时间（ISO 8601）'),
    priority: z.number().int().min(0).max(9).optional().describe('优先级（0 无，1 高，5 中，9 低）')
  }
} as const

export const remindersCompleteReminderSchema = {
  name: 'reminders_complete_reminder',
  description: '将指定 ID 的提醒事项标记为已完成',
  operation: 'write',
  shape: { id: z.string().min(1).describe('提醒事项 ID') }
} as const

export const remindersDeleteReminderSchema = {
  name: 'reminders_delete_reminder',
  description: '删除指定 ID 的提醒事项',
  operation: 'delete',
  shape: { id: z.string().min(1).describe('提醒事项 ID') }
} as const

export const contactsListGroupsSchema = {
  name: 'contacts_list_groups',
  description: '列出 Apple 通讯录分组列表',
  operation: 'read',
  shape: {}
} as const

export const contactsSearchSchema = {
  name: 'contacts_search',
  description: '按姓名、公司或邮箱搜索 Apple 通讯录联系人',
  operation: 'read',
  shape: {
    query: z.string().min(1).describe('搜索关键词'),
    limit: z.number().int().min(1).max(100).optional().describe('返回条数上限，默认 30')
  }
} as const

export const contactsReadContactSchema = {
  name: 'contacts_read_contact',
  description: '按 ID 读取 Apple 通讯录联系人完整信息',
  operation: 'read',
  shape: { id: z.string().min(1).describe('联系人 ID') }
} as const

export const appleToolsSchema = [
  numbersSearchSchema,
  numbersInfoSchema,
  numbersListSheetsSchema,
  numbersReadSchema,
  numbersGetFormulasSchema,
  numbersWriteSchema,
  numbersCreateSchema,
  numbersAddSheetSchema,
  numbersRemoveSheetSchema,
  numbersExportSchema,
  pagesSearchSchema,
  pagesInfoSchema,
  pagesReadSchema,
  pagesWriteSchema,
  pagesCreateSchema,
  pagesFindReplaceSchema,
  pagesInsertTableSchema,
  pagesListSectionsSchema,
  pagesExportSchema,
  keynoteSearchSchema,
  keynoteInfoSchema,
  keynoteReadSchema,
  keynoteCreateSchema,
  keynoteAddSlideSchema,
  keynoteEditSlideSchema,
  keynoteRemoveSlideSchema,
  keynoteReorderSlidesSchema,
  keynoteListThemesSchema,
  keynoteExportSchema,
  notesListFoldersSchema,
  notesListNotesSchema,
  notesSearchSchema,
  notesReadNoteSchema,
  mailListAccountsSchema,
  mailUnreadSummarySchema,
  mailSearchSchema,
  mailReadMessageSchema,
  mailFlaggedSchema,
  mailCreateDraftSchema,
  mailSaveAttachmentSchema,
  calendarListCalendarsSchema,
  calendarListEventsSchema,
  calendarTodaySchema,
  calendarSearchSchema,
  remindersListListsSchema,
  remindersListRemindersSchema,
  remindersTodaySchema,
  remindersCreateListSchema,
  remindersCreateReminderSchema,
  remindersCompleteReminderSchema,
  remindersDeleteReminderSchema,
  contactsListGroupsSchema,
  contactsSearchSchema,
  contactsReadContactSchema
] as const

export const appleToolMap = {
  numbers_search: { schema: numbersSearchSchema, handler: numbersSearch },
  numbers_info: { schema: numbersInfoSchema, handler: numbersInfo },
  numbers_list_sheets: { schema: numbersListSheetsSchema, handler: numbersListSheets },
  numbers_read: { schema: numbersReadSchema, handler: numbersRead },
  numbers_get_formulas: { schema: numbersGetFormulasSchema, handler: numbersGetFormulas },
  numbers_write: { schema: numbersWriteSchema, handler: numbersWrite },
  numbers_create: { schema: numbersCreateSchema, handler: numbersCreate },
  numbers_add_sheet: { schema: numbersAddSheetSchema, handler: numbersAddSheet },
  numbers_remove_sheet: { schema: numbersRemoveSheetSchema, handler: numbersRemoveSheet },
  numbers_export: { schema: numbersExportSchema, handler: numbersExport },
  pages_search: { schema: pagesSearchSchema, handler: pagesSearch },
  pages_info: { schema: pagesInfoSchema, handler: pagesInfo },
  pages_read: { schema: pagesReadSchema, handler: pagesRead },
  pages_write: { schema: pagesWriteSchema, handler: pagesWrite },
  pages_create: { schema: pagesCreateSchema, handler: pagesCreate },
  pages_find_replace: { schema: pagesFindReplaceSchema, handler: pagesFindReplace },
  pages_insert_table: { schema: pagesInsertTableSchema, handler: pagesInsertTable },
  pages_list_sections: { schema: pagesListSectionsSchema, handler: pagesListSections },
  pages_export: { schema: pagesExportSchema, handler: pagesExport },
  keynote_search: { schema: keynoteSearchSchema, handler: keynoteSearch },
  keynote_info: { schema: keynoteInfoSchema, handler: keynoteInfo },
  keynote_read: { schema: keynoteReadSchema, handler: keynoteRead },
  keynote_create: { schema: keynoteCreateSchema, handler: keynoteCreate },
  keynote_add_slide: { schema: keynoteAddSlideSchema, handler: keynoteAddSlide },
  keynote_edit_slide: { schema: keynoteEditSlideSchema, handler: keynoteEditSlide },
  keynote_remove_slide: { schema: keynoteRemoveSlideSchema, handler: keynoteRemoveSlide },
  keynote_reorder_slides: { schema: keynoteReorderSlidesSchema, handler: keynoteReorderSlides },
  keynote_list_themes: { schema: keynoteListThemesSchema, handler: keynoteListThemes },
  keynote_export: { schema: keynoteExportSchema, handler: keynoteExport },
  notes_list_folders: { schema: notesListFoldersSchema, handler: notesListFolders },
  notes_list_notes: { schema: notesListNotesSchema, handler: notesListNotes },
  notes_search: { schema: notesSearchSchema, handler: notesSearch },
  notes_read_note: { schema: notesReadNoteSchema, handler: notesReadNote },
  mail_list_accounts: { schema: mailListAccountsSchema, handler: mailListAccounts },
  mail_unread_summary: { schema: mailUnreadSummarySchema, handler: mailUnreadSummary },
  mail_search: { schema: mailSearchSchema, handler: mailSearch },
  mail_read_message: { schema: mailReadMessageSchema, handler: mailReadMessage },
  mail_flagged: { schema: mailFlaggedSchema, handler: mailFlagged },
  mail_create_draft: { schema: mailCreateDraftSchema, handler: mailCreateDraft },
  mail_save_attachment: { schema: mailSaveAttachmentSchema, handler: mailSaveAttachment },
  calendar_list_calendars: { schema: calendarListCalendarsSchema, handler: calendarListCalendars },
  calendar_list_events: { schema: calendarListEventsSchema, handler: calendarListEvents },
  calendar_today: { schema: calendarTodaySchema, handler: calendarToday },
  calendar_search: { schema: calendarSearchSchema, handler: calendarSearch },
  reminders_list_lists: { schema: remindersListListsSchema, handler: remindersListLists },
  reminders_list_reminders: { schema: remindersListRemindersSchema, handler: remindersListReminders },
  reminders_today: { schema: remindersTodaySchema, handler: remindersToday },
  reminders_create_list: { schema: remindersCreateListSchema, handler: remindersCreateList },
  reminders_create_reminder: { schema: remindersCreateReminderSchema, handler: remindersCreateReminder },
  reminders_complete_reminder: { schema: remindersCompleteReminderSchema, handler: remindersCompleteReminder },
  reminders_delete_reminder: { schema: remindersDeleteReminderSchema, handler: remindersDeleteReminder },
  contacts_list_groups: { schema: contactsListGroupsSchema, handler: contactsListGroups },
  contacts_search: { schema: contactsSearchSchema, handler: contactsSearch },
  contacts_read_contact: { schema: contactsReadContactSchema, handler: contactsReadContact }
} as const

export const toolsSchema = appleToolsSchema
export const toolMap = appleToolMap
