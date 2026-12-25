import fs from 'node:fs'
import {
  OPERATION_PROFILES,
  escapeAppleScript,
  getRunner,
  resolveLocalPath,
  runInLane,
  type AppleContext
} from '../runner.js'
import type {
  MailCreateDraftResult,
  MailListAccountsResult,
  MailMarkMessageResult,
  MailMessageHeader,
  MailMessageListResult,
  MailReadMessageResult,
  MailSaveAttachmentResult,
  MailUnreadSummaryResult
} from '../types.js'

const MAIL_TIMEOUT_HINT = '请缩小搜索范围（指定 account / mailbox，或改用 searchIn="subject"）。'

function parseMessageList(raw: string, flaggedDefault?: boolean): MailMessageHeader[] {
  if (!raw) return []
  return raw
    .split('^^^')
    .map((chunk) => {
      const f = chunk.split('|||')
      if (f.length < 4) return null
      const msg: MailMessageHeader = {
        id: f[0]!.trim(),
        subject: f[1]!.trim(),
        sender: f[2]!.trim(),
        date: f[3]!.trim()
      }
      if (flaggedDefault !== undefined) {
        msg.flagged = flaggedDefault
        if (f[4]) msg.account = f[4].trim()
        if (f[5]) {
          const count = Number.parseInt(f[5].trim(), 10) || 0
          msg.attachmentCount = count
          msg.hasAttachments = count > 0
        }
        if (f[6]) msg.mailbox = f[6].trim()
      } else {
        if (f[4] !== undefined) msg.read = f[4].trim() === 'true'
        if (f[5] !== undefined) msg.flagged = f[5].trim() === 'true'
        if (f[6] !== undefined) {
          const count = Number.parseInt(f[6].trim(), 10) || 0
          msg.attachmentCount = count
          msg.hasAttachments = count > 0
        }
        if (f[7]?.trim()) msg.account = f[7].trim()
        if (f[8]?.trim()) msg.mailbox = f[8].trim()
      }
      return msg
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
}

export async function mailListAccounts(
  _input: Record<string, never>,
  ctx: AppleContext = {}
): Promise<MailListAccountsResult> {
  const script = `
tell application "Mail"
  set resultList to {}
  set mailboxLimit to 50
  repeat with acct in every account
    set acctName to name of acct
    try
      set acctEmail to my joinList(email addresses of acct, ",")
    on error
      set acctEmail to ""
    end try
    set mboxList to {}
    set mailboxCount to 0
    try
      set childBoxes to every mailbox of acct
      set mailboxCount to count of childBoxes
      set maxItems to mailboxLimit
      if mailboxCount < maxItems then set maxItems to mailboxCount
      repeat with i from 1 to maxItems
        set end of mboxList to name of (item i of childBoxes)
      end repeat
    end try
    set wasTruncated to mailboxCount > mailboxLimit
    set end of resultList to acctName & "|||" & acctEmail & "|||" & (my joinList(mboxList, "^^^")) & "|||" & (wasTruncated as string) & "|||" & (mailboxCount as string)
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
  const raw = await runInLane(OPERATION_PROFILES.mailMetadata, () =>
    getRunner(ctx).runAppleScript(script, {
      timeoutMs: ctx.timeoutMs ?? 15_000,
      appName: 'Mail',
      timeoutHint: MAIL_TIMEOUT_HINT
    })
  )
  const accounts = raw
    ? raw
        .split('###')
        .map((chunk) => {
          const parts = chunk.split('|||')
          if (parts.length < 2) return null
          return {
            name: parts[0]!.trim(),
            email: parts[1]!.trim(),
            mailboxes: (parts[2] ?? '')
              .split('^^^')
              .map((s) => s.trim())
              .filter(Boolean),
            mailboxesTruncated: parts[3]?.trim() === 'true',
            mailboxCount: Number.parseInt(parts[4]?.trim() ?? '0', 10) || 0
          }
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
    : []
  return { count: accounts.length, accounts }
}

export async function mailUnreadSummary(
  input: { limit?: number },
  ctx: AppleContext = {}
): Promise<MailUnreadSummaryResult> {
  const limit = input.limit ?? 10
  const script = `
tell application "Mail"
  set resultList to {}
  repeat with acct in every account
    set acctName to name of acct
    set msgs to {}
    set msgCount to 0
    set sourceMailbox to "INBOX"
    try
      set msgs to (every message of inbox of acct whose read status is false)
      set msgCount to count of msgs
    on error
      try
        set msgs to (every message of mailbox "All Mail" of acct whose read status is false)
        set msgCount to count of msgs
        set sourceMailbox to "All Mail"
      end try
    end try
    set maxItems to ${limit}
    if msgCount < maxItems then set maxItems to msgCount
    set msgList to {}
    repeat with i from 1 to maxItems
      try
        set msg to item i of msgs
        set msgSubject to subject of msg
        set msgSender to sender of msg
        set msgDate to date received of msg as «class isot» as string
        set msgFlagged to flagged status of msg
        set msgId to message id of msg
        set end of msgList to msgId & "|||" & msgSubject & "|||" & msgSender & "|||" & msgDate & "|||" & (msgFlagged as string) & "|||" & ((count of mail attachments of msg) as string) & "|||" & acctName & "|||" & sourceMailbox
      end try
    end repeat
    set end of resultList to acctName & ":::" & (msgCount as string) & ":::" & (my joinList(msgList, "^^^"))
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
  const raw = await runInLane(OPERATION_PROFILES.mailMetadata, () =>
    getRunner(ctx).runAppleScript(script, {
      timeoutMs: ctx.timeoutMs ?? 20_000,
      appName: 'Mail',
      timeoutHint: MAIL_TIMEOUT_HINT
    })
  )
  const accounts = raw
    ? raw
        .split('###')
        .map((chunk) => {
          const parts = chunk.split(':::')
          if (parts.length < 2) return null
          const recentUnread = (parts[2] ?? '')
            .split('^^^')
            .map((m) => {
              const f = m.split('|||')
              if (f.length < 4) return null
              const attCount = Number.parseInt(f[5]?.trim() ?? '0', 10) || 0
              return {
                id: f[0]!.trim(),
                subject: f[1]!.trim(),
                sender: f[2]!.trim(),
                date: f[3]!.trim(),
                flagged: f[4]?.trim() === 'true',
                attachmentCount: attCount,
                hasAttachments: attCount > 0,
                account: f[6]?.trim() || undefined,
                mailbox: f[7]?.trim() || undefined
              }
            })
            .filter((x): x is NonNullable<typeof x> => x !== null)
          return {
            account: parts[0]!.trim(),
            unreadCount: Number.parseInt(parts[1]!.trim(), 10) || 0,
            recentUnread
          }
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
    : []
  return { accounts }
}

export async function mailSearch(
  input: {
    query: string
    account?: string
    mailbox?: string
    searchIn?: 'subject' | 'sender' | 'body' | 'all'
    limit?: number
    offset?: number
  },
  ctx: AppleContext = {}
): Promise<MailMessageListResult> {
  const searchIn = input.searchIn ?? 'subject'
  const limit = input.limit ?? 20
  const offset = input.offset ?? 0
  const searchesContent = searchIn === 'body' || searchIn === 'all'
  const allAccounts = !input.account || input.account === 'all'
  const allMailboxes = input.mailbox === 'all'
  if (searchesContent && allAccounts && allMailboxes) {
    throw new Error(
      '拒绝在所有账号的所有邮箱中执行正文/全字段搜索（会导致 Mail.app 长时间卡死）。请指定具体 account 或 mailbox，或改用 searchIn="subject" / "sender"。'
    )
  }

  const whereClause =
    searchIn === 'subject'
      ? 'whose subject contains searchQuery'
      : searchIn === 'sender'
        ? 'whose sender contains searchQuery'
        : searchIn === 'body'
          ? 'whose content contains searchQuery'
          : 'whose subject contains searchQuery or sender contains searchQuery or content contains searchQuery'

  const escapedQuery = escapeAppleScript(input.query)
  let script: string
  if (allMailboxes) {
    const acctLoop =
      input.account && input.account !== 'all'
        ? `set acctList to every account whose name is "${escapeAppleScript(input.account)}"`
        : 'set acctList to every account'
    script = `
tell application "Mail"
  set resultList to {}
  set searchQuery to "${escapedQuery}"
  ${acctLoop}
  set totalCount to 0
  set skipped to 0
  set collected to 0
  repeat with acct in acctList
    repeat with mbox in every mailbox of acct
      try
        set mboxMsgs to (every message of mbox ${whereClause})
        set mboxCount to count of mboxMsgs
        set totalCount to totalCount + mboxCount
        repeat with j from 1 to mboxCount
          if skipped < ${offset} then
            set skipped to skipped + 1
          else if collected < ${limit} then
            set msg to item j of mboxMsgs
            set end of resultList to (message id of msg) & "|||" & (subject of msg) & "|||" & (sender of msg) & "|||" & ((date received of msg) as «class isot» as string) & "|||" & ((read status of msg) as string) & "|||" & ((flagged status of msg) as string) & "|||" & ((count of mail attachments of msg) as string) & "|||" & (name of acct) & "|||" & (name of mbox)
            set collected to collected + 1
          end if
        end repeat
      end try
    end repeat
  end repeat
  return my joinList(resultList, "^^^") & "###TOTAL:::" & (totalCount as string)
end tell

on joinList(theList, delim)
  set oldDelim to AppleScript's text item delimiters
  set AppleScript's text item delimiters to delim
  set theResult to theList as string
  set AppleScript's text item delimiters to oldDelim
  return theResult
end joinList`
  } else {
    const acctFilter =
      input.account && input.account !== 'all' ? `of account "${escapeAppleScript(input.account)}"` : ''
    const mboxTarget = input.mailbox ? `mailbox "${escapeAppleScript(input.mailbox)}"` : 'inbox'
    script = `
tell application "Mail"
  set resultList to {}
  set searchQuery to "${escapedQuery}"
  set msgs to {}
  try
    set msgs to (every message of ${mboxTarget} ${acctFilter} ${whereClause})
  end try
  set msgCount to count of msgs
  set startIdx to ${offset} + 1
  set endIdx to startIdx + ${limit} - 1
  if endIdx > msgCount then set endIdx to msgCount
  repeat with i from startIdx to endIdx
    set msg to item i of msgs
    set end of resultList to (message id of msg) & "|||" & (subject of msg) & "|||" & (sender of msg) & "|||" & ((date received of msg) as «class isot» as string) & "|||" & ((read status of msg) as string) & "|||" & ((flagged status of msg) as string) & "|||" & ((count of mail attachments of msg) as string) & "|||" & "${escapeAppleScript(input.account ?? '')}" & "|||" & "${escapeAppleScript(input.mailbox ?? 'INBOX')}"
  end repeat
  return my joinList(resultList, "^^^") & "###TOTAL:::" & (msgCount as string)
end tell

on joinList(theList, delim)
  set oldDelim to AppleScript's text item delimiters
  set AppleScript's text item delimiters to delim
  set theResult to theList as string
  set AppleScript's text item delimiters to oldDelim
  return theResult
end joinList`
  }

  const raw = await runInLane(OPERATION_PROFILES.mailScan, () =>
    getRunner(ctx).runAppleScript(script, {
      timeoutMs: ctx.timeoutMs ?? 30_000,
      appName: 'Mail',
      timeoutHint: MAIL_TIMEOUT_HINT
    })
  )
  const parts = raw.split('###TOTAL:::')
  const total = parts.length > 1 ? Number.parseInt(parts[1]!.trim(), 10) || 0 : 0
  const messages = parseMessageList(parts[0] ?? '')
  return { messages, total, offset, limit, hasMore: offset + limit < total }
}

export async function mailReadMessage(
  input: { messageId: string; account?: string; mailbox?: string; maxBodyLength?: number },
  ctx: AppleContext = {}
): Promise<MailReadMessageResult> {
  const maxBodyLength = input.maxBodyLength ?? 8_000
  const escapedId = escapeAppleScript(input.messageId)
  const lookup =
    input.account && input.mailbox
      ? `first message of mailbox "${escapeAppleScript(input.mailbox)}" of account "${escapeAppleScript(input.account)}" whose message id is "${escapedId}"`
      : input.account
        ? `first message of inbox of account "${escapeAppleScript(input.account)}" whose message id is "${escapedId}"`
        : input.mailbox
          ? `first message of mailbox "${escapeAppleScript(input.mailbox)}" whose message id is "${escapedId}"`
          : `first message of inbox whose message id is "${escapedId}"`

  const script = `
tell application "Mail"
  set targetMsg to missing value
  try
    set targetMsg to ${lookup}
  end try
  if targetMsg is missing value then return "ERROR_NOT_FOUND"
  set msgSubject to subject of targetMsg
  set msgSender to sender of targetMsg
  set msgDate to date received of targetMsg as «class isot» as string
  set msgRead to read status of targetMsg
  set msgFlagged to flagged status of targetMsg
  set msgContent to content of targetMsg
  set msgTo to address of every to recipient of targetMsg
  set msgCc to address of every cc recipient of targetMsg
  set attachList to {}
  repeat with att in every mail attachment of targetMsg
    set attName to name of att
    try
      set attMime to MIME type of att
    on error
      set attMime to "application/octet-stream"
    end try
    set end of attachList to attName & ":::" & attMime
  end repeat
  return msgSubject & "|||" & msgSender & "|||" & msgDate & "|||" & (msgRead as string) & "|||" & (msgFlagged as string) & "|||" & msgContent & "|||" & (msgTo as string) & "|||" & (msgCc as string) & "|||" & (my joinList(attachList, "^^^"))
end tell

on joinList(theList, delim)
  set oldDelim to AppleScript's text item delimiters
  set AppleScript's text item delimiters to delim
  set theResult to theList as string
  set AppleScript's text item delimiters to oldDelim
  return theResult
end joinList`
  const raw = await runInLane(OPERATION_PROFILES.mailMetadata, () =>
    getRunner(ctx).runAppleScript(script, {
      timeoutMs: ctx.timeoutMs ?? 20_000,
      appName: 'Mail',
      timeoutHint: MAIL_TIMEOUT_HINT
    })
  )
  if (raw === 'ERROR_NOT_FOUND') {
    throw new Error('未在指定邮箱中找到该邮件，请先调用 mail_search 并传入返回的 account 和 mailbox')
  }
  const parts = raw.split('|||')
  if (parts.length < 6) throw new Error('Mail.app 返回格式异常')
  let body = parts[5]!
  if (maxBodyLength > 0 && body.length > maxBodyLength) {
    body = `${body.slice(0, maxBodyLength)}\n\n[已截断，共 ${body.length} 字符]`
  }
  const attachments = (parts[8] ?? '')
    .split('^^^')
    .filter(Boolean)
    .map((s, idx) => {
      const f = s.split(':::')
      return { index: idx, name: f[0] ?? '', mimeType: f[1] ?? 'application/octet-stream' }
    })
  return {
    id: input.messageId,
    subject: parts[0]!,
    sender: parts[1]!,
    date: parts[2]!,
    read: parts[3] === 'true',
    flagged: parts[4] === 'true',
    body,
    to: parts[6] ?? '',
    cc: parts[7] ?? '',
    account: input.account,
    mailbox: input.mailbox,
    attachments,
    attachmentCount: attachments.length,
    hasAttachments: attachments.length > 0
  }
}

export async function mailFlagged(
  input: { limit?: number; offset?: number },
  ctx: AppleContext = {}
): Promise<MailMessageListResult> {
  const limit = input.limit ?? 20
  const offset = input.offset ?? 0
  const script = `
tell application "Mail"
  set resultList to {}
  set totalCount to 0
  set skipped to 0
  set collected to 0
  repeat with acct in every account
    try
      repeat with mbox in every mailbox of acct
        set flaggedMsgs to (every message of mbox whose flagged status is true)
        set totalCount to totalCount + (count of flaggedMsgs)
        repeat with msg in flaggedMsgs
          if skipped < ${offset} then
            set skipped to skipped + 1
          else if collected < ${limit} then
            set end of resultList to (message id of msg) & "|||" & (subject of msg) & "|||" & (sender of msg) & "|||" & ((date received of msg) as «class isot» as string) & "|||" & (name of acct) & "|||" & ((count of mail attachments of msg) as string) & "|||" & (name of mbox)
            set collected to collected + 1
          end if
        end repeat
      end repeat
    end try
  end repeat
  return my joinList(resultList, "^^^") & "###TOTAL:::" & (totalCount as string)
end tell

on joinList(theList, delim)
  set oldDelim to AppleScript's text item delimiters
  set AppleScript's text item delimiters to delim
  set theResult to theList as string
  set AppleScript's text item delimiters to oldDelim
  return theResult
end joinList`
  const raw = await runInLane(OPERATION_PROFILES.mailScan, () =>
    getRunner(ctx).runAppleScript(script, {
      timeoutMs: ctx.timeoutMs ?? 30_000,
      appName: 'Mail',
      timeoutHint: MAIL_TIMEOUT_HINT
    })
  )
  const parts = raw.split('###TOTAL:::')
  const total = parts.length > 1 ? Number.parseInt(parts[1]!.trim(), 10) || 0 : 0
  const messages = parseMessageList(parts[0] ?? '', true)
  return { messages, total, offset, limit, hasMore: offset + limit < total }
}

export async function mailCreateDraft(
  input: {
    to: string[]
    cc?: string[]
    bcc?: string[]
    subject: string
    body: string
    account?: string
    attachments?: string[]
  },
  ctx: AppleContext = {}
): Promise<MailCreateDraftResult> {
  const lines: string[] = []
  for (const addr of input.to) {
    lines.push(`make new to recipient with properties {address:"${escapeAppleScript(addr)}"}`)
  }
  for (const addr of input.cc ?? []) {
    lines.push(`make new cc recipient with properties {address:"${escapeAppleScript(addr)}"}`)
  }
  for (const addr of input.bcc ?? []) {
    lines.push(`make new bcc recipient with properties {address:"${escapeAppleScript(addr)}"}`)
  }
  const resolvedAttachments: string[] = []
  for (const att of input.attachments ?? []) {
    const resolved = resolveLocalPath(att, { workspace: ctx.workspace, mustExist: true })
    resolvedAttachments.push(resolved)
    lines.push(
      `make new attachment with properties {file name:(POSIX file "${escapeAppleScript(resolved)}")} at after the last paragraph`
    )
  }
  const senderLine = input.account ? `set sender of newMsg to "${escapeAppleScript(input.account)}"` : ''
  const script = `
tell application "Mail"
  set newMsg to make new outgoing message with properties {subject:"${escapeAppleScript(input.subject)}", content:"${escapeAppleScript(input.body)}", visible:true}
  tell newMsg
    ${lines.join('\n    ')}
  end tell
  ${senderLine}
  return "ok"
end tell`
  await runInLane(OPERATION_PROFILES.mailWrite, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Mail' })
  )
  return {
    created: true,
    subject: input.subject,
    to: input.to,
    cc: input.cc,
    bcc: input.bcc,
    account: input.account,
    ...(resolvedAttachments.length > 0 ? { attachments: resolvedAttachments } : {})
  }
}

export async function mailSaveAttachment(
  input: { messageId: string; index: number; outputDir: string; account: string; mailbox: string },
  ctx: AppleContext = {}
): Promise<MailSaveAttachmentResult> {
  if (input.index < 0) throw new Error('附件索引 index 不能为负数')
  const resolvedDir = resolveLocalPath(input.outputDir, { workspace: ctx.workspace, mustExist: false })
  fs.mkdirSync(resolvedDir, { recursive: true })
  const asIndex = input.index + 1
  const script = `
tell application "Mail"
  set targetMsg to missing value
  try
    set targetMsg to first message of mailbox "${escapeAppleScript(input.mailbox)}" of account "${escapeAppleScript(input.account)}" whose message id is "${escapeAppleScript(input.messageId)}"
  end try
  if targetMsg is missing value then return "ERROR:::未在指定账号与邮箱中找到该邮件"
  set attList to every mail attachment of targetMsg
  if (count of attList) < ${asIndex} then return "ERROR:::附件索引越界，该邮件共有 " & ((count of attList) as string) & " 个附件"
  set att to item ${asIndex} of attList
  set attName to name of att
  try
    set attMime to MIME type of att
  on error
    set attMime to "application/octet-stream"
  end try
  set fullPath to "${escapeAppleScript(resolvedDir)}/" & attName
  save att in (POSIX file fullPath)
  return attName & ":::" & attMime & ":::" & fullPath
end tell`
  const raw = await runInLane(OPERATION_PROFILES.mailWrite, () =>
    getRunner(ctx).runAppleScript(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Mail' })
  )
  if (raw.startsWith('ERROR:::')) throw new Error(raw.slice('ERROR:::'.length))
  const parts = raw.split(':::')
  if (parts.length < 3) throw new Error('Mail.app 保存附件返回格式异常')
  return { name: parts[0]!, mimeType: parts[1]!, path: parts[2]! }
}

export async function mailMarkMessage(
  input: { messageId: string; read?: boolean; flagged?: boolean; account?: string; mailbox?: string },
  ctx: AppleContext = {}
): Promise<MailMarkMessageResult> {
  if (input.read === undefined && input.flagged === undefined) {
    throw new Error('mail_mark_message 至少需要提供 read 或 flagged 之一')
  }
  const escapedId = escapeAppleScript(input.messageId)
  const lookup =
    input.account && input.mailbox
      ? `first message of mailbox "${escapeAppleScript(input.mailbox)}" of account "${escapeAppleScript(input.account)}" whose message id is "${escapedId}"`
      : input.account
        ? `first message of inbox of account "${escapeAppleScript(input.account)}" whose message id is "${escapedId}"`
        : input.mailbox
          ? `first message of mailbox "${escapeAppleScript(input.mailbox)}" whose message id is "${escapedId}"`
          : `first message of inbox whose message id is "${escapedId}"`

  const updates: string[] = []
  if (input.read !== undefined) updates.push(`set read status of targetMsg to ${input.read ? 'true' : 'false'}`)
  if (input.flagged !== undefined) {
    updates.push(`set flagged status of targetMsg to ${input.flagged ? 'true' : 'false'}`)
  }

  const script = `
tell application "Mail"
  set targetMsg to missing value
  try
    set targetMsg to ${lookup}
  end try
  if targetMsg is missing value then return "ERROR_NOT_FOUND"
  ${updates.join('\n  ')}
  set msgRead to read status of targetMsg
  set msgFlagged to flagged status of targetMsg
  return (msgRead as string) & "|||" & (msgFlagged as string)
end tell`
  const raw = await runInLane(OPERATION_PROFILES.mailWrite, () =>
    getRunner(ctx).runAppleScript(script, {
      timeoutMs: ctx.timeoutMs ?? 20_000,
      appName: 'Mail',
      timeoutHint: MAIL_TIMEOUT_HINT
    })
  )
  if (raw === 'ERROR_NOT_FOUND') {
    throw new Error('未在指定邮箱中找到该邮件，请先调用 mail_search 并传入返回的 account 和 mailbox')
  }
  const parts = raw.split('|||')
  if (parts.length < 2) throw new Error('Mail.app 更新邮件状态返回格式异常')
  return {
    id: input.messageId,
    read: parts[0]!.trim() === 'true',
    flagged: parts[1]!.trim() === 'true',
    updated: true,
    ...(input.account ? { account: input.account } : {}),
    ...(input.mailbox ? { mailbox: input.mailbox } : {})
  }
}
