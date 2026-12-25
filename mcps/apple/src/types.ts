export type AppleCellValue = string | number | boolean | null

export interface AppleSpotlightFile {
  path: string
  name: string
  size?: number
  modified?: string
}

export interface AppleFileSearchResult {
  count: number
  files: AppleSpotlightFile[]
}

// -------------------- Numbers --------------------

export interface NumbersInfoResult {
  name: string
  sheetCount: number
  tableCount: number
  path: string
}

export interface NumbersTableSummary {
  name: string
  rowCount: number
  columnCount: number
}

export interface NumbersSheetSummary {
  name: string
  tables: NumbersTableSummary[]
}

export interface NumbersListSheetsResult {
  path: string
  sheets: NumbersSheetSummary[]
}

export interface NumbersReadResult {
  sheet: string
  table: string
  range: string
  rows: AppleCellValue[][]
  rowCount: number
  columnCount: number
}

export interface NumbersGetFormulasResult {
  sheet: string
  table: string
  range: string
  formulas: string[][]
  rowCount: number
  columnCount: number
}

export interface NumbersWriteResult {
  path: string
  cellsWritten: number
  rows: number
  columns: number
}

export interface NumbersCreateResult {
  path: string
  created: boolean
  cellsWritten?: number
  rows?: number
  columns?: number
}

export interface NumbersAddSheetResult {
  path: string
  sheet: string
  added: boolean
}

export interface NumbersRemoveSheetResult {
  path: string
  sheet: string
  removed: boolean
}

export interface NumbersExportResult {
  path: string
  format: 'csv' | 'pdf' | 'xlsx'
}

export interface NumbersListTemplatesResult {
  count: number
  templates: string[]
}

// -------------------- Pages --------------------

export interface PagesInfoResult {
  name: string
  wordCount: number
  pageCount: number
  path: string
}

export interface PagesReadResult {
  text: string
  wordCount: number
  pageCount: number
  path: string
}

export interface PagesWriteResult {
  path: string
  written: boolean
}

export interface PagesCreateResult {
  path: string
  created: boolean
}

export interface PagesFindReplaceResult {
  path: string
  replacements: number
}

export interface PagesInsertTableResult {
  path: string
  rows: number
  columns: number
  inserted: boolean
}

export interface PagesSectionSummary {
  index: number
  preview: string
  wordCount: number
}

export interface PagesListSectionsResult {
  path: string
  sections: PagesSectionSummary[]
}

export interface PagesExportResult {
  path: string
  format: 'pdf' | 'docx' | 'txt' | 'epub'
}

export interface PagesListTemplatesResult {
  count: number
  templates: string[]
}

// -------------------- Keynote --------------------

export interface KeynoteInfoResult {
  name: string
  slideCount: number
  theme: string
  path: string
}

export interface KeynoteSlideInfo {
  index: number
  title: string
  body: string
  notes: string
  layout: string
  skipped: boolean
}

export interface KeynoteReadResult {
  path: string
  slides: KeynoteSlideInfo[]
}

export interface KeynoteCreateResult {
  path: string
  created: boolean
}

export interface KeynoteAddSlideResult {
  path: string
  slideCount: number
}

export interface KeynoteEditSlideResult {
  path: string
  slideIndex: number
  edited: boolean
}

export interface KeynoteRemoveSlideResult {
  path: string
  remainingSlides: number
}

export interface KeynoteReorderSlidesResult {
  path: string
  movedFrom: number
  movedTo: number
}

export interface KeynoteListThemesResult {
  count: number
  themes: string[]
}

export interface KeynoteExportResult {
  path: string
  format: 'pdf' | 'pptx' | 'png' | 'jpeg'
  slideIndex?: number
}

// -------------------- Notes --------------------

export interface NotesFolderInfo {
  account: string
  name: string
  noteCount: number
}

export interface NotesListFoldersResult {
  count: number
  folders: NotesFolderInfo[]
}

export interface NotesSummaryItem {
  id: string
  title: string
  modified: string
}

export interface NotesListResult {
  notes: NotesSummaryItem[]
  total: number
  limit: number
  hasMore: boolean
}

export interface NotesReadResult {
  id: string
  title: string
  created: string
  modified: string
  body: string
}

export interface NotesCreateResult {
  id: string
  title: string
  modified: string
  created: boolean
}

export interface NotesAppendResult {
  id: string
  title: string
  modified: string
  appended: boolean
}

export interface NotesUpdateResult {
  id: string
  title: string
  modified: string
  updated: boolean
}

export interface NotesDeleteResult {
  id: string
  title: string
  deleted: boolean
}

// -------------------- Mail --------------------

export interface MailAccountInfo {
  name: string
  email: string
  mailboxes: string[]
  mailboxesTruncated: boolean
  mailboxCount: number
}

export interface MailListAccountsResult {
  count: number
  accounts: MailAccountInfo[]
}

export interface MailMessageHeader {
  id: string
  subject: string
  sender: string
  date: string
  read?: boolean
  flagged?: boolean
  attachmentCount?: number
  hasAttachments?: boolean
  account?: string
  mailbox?: string
}

export interface MailAccountUnreadSummary {
  account: string
  unreadCount: number
  recentUnread: MailMessageHeader[]
}

export interface MailUnreadSummaryResult {
  accounts: MailAccountUnreadSummary[]
}

export interface MailMessageListResult {
  messages: MailMessageHeader[]
  total: number
  offset: number
  limit: number
  hasMore: boolean
}

export interface MailAttachmentInfo {
  index: number
  name: string
  mimeType: string
}

export interface MailReadMessageResult {
  id: string
  subject: string
  sender: string
  date: string
  read: boolean
  flagged: boolean
  body: string
  to: string
  cc: string
  account?: string
  mailbox?: string
  attachments: MailAttachmentInfo[]
  attachmentCount: number
  hasAttachments: boolean
}

export interface MailCreateDraftResult {
  created: boolean
  subject: string
  to: string[]
  cc?: string[]
  bcc?: string[]
  account?: string
  attachments?: string[]
}

export interface MailSaveAttachmentResult {
  name: string
  mimeType: string
  path: string
}

export interface MailMarkMessageResult {
  id: string
  read: boolean
  flagged: boolean
  updated: boolean
  account?: string
  mailbox?: string
}

// -------------------- Calendar --------------------

export interface CalendarInfo {
  name: string
  description: string
  writable: boolean
}

export interface CalendarListCalendarsResult {
  count: number
  calendars: CalendarInfo[]
}

export interface CalendarEventInfo {
  uid: string
  calendar: string
  summary: string
  start: string
  end: string
  allDay: boolean
  location: string
  description: string
}

export interface CalendarEventsListResult {
  count: number
  events: CalendarEventInfo[]
}

export interface CalendarCreateEventResult extends CalendarEventInfo {
  created: boolean
}

export interface CalendarUpdateEventResult extends CalendarEventInfo {
  updated: boolean
}

export interface CalendarDeleteEventResult {
  uid: string
  calendar: string
  summary: string
  deleted: boolean
}

// -------------------- Reminders --------------------

export interface ReminderListInfo {
  id: string
  name: string
  count: number
}

export interface RemindersListListsResult {
  count: number
  lists: ReminderListInfo[]
}

export interface ReminderItem {
  id: string
  list: string
  name: string
  body: string
  completed: boolean
  priority: number
  dueDate: string | null
}

export interface RemindersListResult {
  count: number
  reminders: ReminderItem[]
}

export interface RemindersCreateListResult {
  id: string
  name: string
  created: boolean
}

export interface RemindersCreateReminderResult {
  id: string
  list: string
  name: string
  created: boolean
}

export interface RemindersCompleteReminderResult {
  id: string
  name: string
  completed: boolean
}

export interface RemindersUpdateReminderResult extends ReminderItem {
  updated: boolean
}

export interface RemindersDeleteReminderResult {
  id: string
  name: string
  deleted: boolean
}

// -------------------- Contacts --------------------

export interface ContactGroupInfo {
  id: string
  name: string
  count: number
}

export interface ContactsListGroupsResult {
  count: number
  groups: ContactGroupInfo[]
}

export interface ContactSummary {
  id: string
  name: string
  organization: string
  emails: string[]
  phones: string[]
}

export interface ContactsSearchResult {
  count: number
  contacts: ContactSummary[]
}

export interface ContactLabeledValue {
  label: string
  value: string
}

export interface ContactDetailResult {
  id: string
  name: string
  firstName: string
  lastName: string
  organization: string
  jobTitle: string
  note: string
  emails: ContactLabeledValue[]
  phones: ContactLabeledValue[]
}
