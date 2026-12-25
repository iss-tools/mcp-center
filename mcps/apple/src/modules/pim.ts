import {
  OPERATION_PROFILES,
  assertIsoDateRangeWithinDays,
  escapeJxa,
  getRunner,
  runInLane,
  type AppleContext
} from '../runner.js'
import type {
  CalendarCreateEventResult,
  CalendarDeleteEventResult,
  CalendarEventInfo,
  CalendarEventsListResult,
  CalendarInfo,
  CalendarListCalendarsResult,
  CalendarUpdateEventResult,
  ContactDetailResult,
  ContactGroupInfo,
  ContactSummary,
  ContactsListGroupsResult,
  ContactsSearchResult,
  ReminderItem,
  ReminderListInfo,
  RemindersCompleteReminderResult,
  RemindersCreateListResult,
  RemindersCreateReminderResult,
  RemindersDeleteReminderResult,
  RemindersListListsResult,
  RemindersListResult,
  RemindersUpdateReminderResult
} from '../types.js'

const MAX_CALENDAR_DAYS = 31

// -------------------- Calendar (JXA) --------------------

export async function calendarListCalendars(
  _input: Record<string, never>,
  ctx: AppleContext = {}
): Promise<CalendarListCalendarsResult> {
  const script = `
var app = Application("Calendar");
var cals = app.calendars();
var out = [];
for (var i = 0; i < cals.length; i++) {
  var c = cals[i];
  out.push({
    name: c.name(),
    description: c.description() || "",
    writable: Boolean(c.writable())
  });
}
JSON.stringify(out);`
  const raw = await runInLane(OPERATION_PROFILES.calendar, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Calendar' })
  )
  const calendars = JSON.parse(raw || '[]') as CalendarInfo[]
  return { count: calendars.length, calendars }
}

export async function calendarListEvents(
  input: { start: string; end: string; calendar?: string; limit?: number },
  ctx: AppleContext = {}
): Promise<CalendarEventsListResult> {
  assertIsoDateRangeWithinDays(input.start, input.end, MAX_CALENDAR_DAYS, 'calendar_list_events')
  const limit = input.limit ?? 100
  const calFilter = input.calendar ? `var targetName = "${escapeJxa(input.calendar)}";` : 'var targetName = null;'
  const script = `
var app = Application("Calendar");
var startMs = Date.parse("${escapeJxa(input.start)}");
var endMs = Date.parse("${escapeJxa(input.end)}");
${calFilter}
var limit = ${limit};
var cals = targetName ? [app.calendars.byName(targetName)] : app.calendars();
var out = [];
for (var i = 0; i < cals.length && out.length < limit; i++) {
  var c = cals[i];
  var calName = c.name();
  var evs = [];
  try { evs = c.events(); } catch (e) { continue; }
  for (var j = 0; j < evs.length && out.length < limit; j++) {
    var ev = evs[j];
    var sd = ev.startDate();
    if (!sd) continue;
    var sMs = sd.getTime();
    var ed = ev.endDate();
    var eMs = ed ? ed.getTime() : sMs;
    if (eMs < startMs || sMs > endMs) continue;
    out.push({
      uid: ev.uid(),
      calendar: calName,
      summary: ev.summary() || "",
      start: sd.toISOString(),
      end: ed ? ed.toISOString() : sd.toISOString(),
      allDay: Boolean(ev.alldayEvent()),
      location: ev.location() || "",
      description: ev.description() || ""
    });
  }
}
out.sort(function(a, b) { return a.start.localeCompare(b.start); });
JSON.stringify(out);`
  const raw = await runInLane(OPERATION_PROFILES.calendar, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 25_000, appName: 'Calendar' })
  )
  const events = JSON.parse(raw || '[]') as CalendarEventInfo[]
  return { count: events.length, events }
}

export async function calendarToday(
  _input: Record<string, never>,
  ctx: AppleContext = {}
): Promise<CalendarEventsListResult> {
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString()
  return calendarListEvents({ start, end }, ctx)
}

export async function calendarSearch(
  input: { query: string; start: string; end: string; limit?: number },
  ctx: AppleContext = {}
): Promise<CalendarEventsListResult> {
  assertIsoDateRangeWithinDays(input.start, input.end, MAX_CALENDAR_DAYS, 'calendar_search')
  const res = await calendarListEvents({ start: input.start, end: input.end, limit: 500 }, ctx)
  const q = input.query.trim().toLowerCase()
  const matched = res.events
    .filter((ev) => {
      const hay = `${ev.summary} ${ev.location} ${ev.description}`.toLowerCase()
      return hay.includes(q)
    })
    .slice(0, input.limit ?? 50)
  return { count: matched.length, events: matched }
}

export async function calendarCreateEvent(
  input: {
    summary: string
    start: string
    end: string
    calendar?: string
    location?: string
    description?: string
    allDay?: boolean
  },
  ctx: AppleContext = {}
): Promise<CalendarCreateEventResult> {
  const startMs = Date.parse(input.start)
  const endMs = Date.parse(input.end)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    throw new Error('calendar_create_event 需要有效的 ISO 8601 开始与结束时间')
  }
  if (endMs < startMs) {
    throw new Error('calendar_create_event 的结束时间 end 不能早于开始时间 start')
  }
  const calLookup = input.calendar
    ? `var cal = app.calendars.byName("${escapeJxa(input.calendar)}"); if (!cal.exists()) throw new Error("未找到日历: ${escapeJxa(input.calendar)}");`
    : `var cals = app.calendars(); var cal = null; for (var i = 0; i < cals.length; i++) { if (cals[i].writable()) { cal = cals[i]; break; } } if (!cal) throw new Error("未找到可写日历");`

  const props: string[] = [
    `summary: "${escapeJxa(input.summary)}"`,
    `startDate: new Date("${escapeJxa(new Date(startMs).toISOString())}")`,
    `endDate: new Date("${escapeJxa(new Date(endMs).toISOString())}")`,
    `alldayEvent: ${input.allDay ? 'true' : 'false'}`
  ]
  if (input.location !== undefined) props.push(`location: "${escapeJxa(input.location)}"`)
  if (input.description !== undefined) props.push(`description: "${escapeJxa(input.description)}"`)

  const script = `
var app = Application("Calendar");
${calLookup}
var ev = app.Event({${props.join(', ')}});
cal.events.push(ev);
JSON.stringify({
  uid: ev.uid(),
  calendar: cal.name(),
  summary: ev.summary() || "",
  start: ev.startDate().toISOString(),
  end: ev.endDate().toISOString(),
  allDay: Boolean(ev.alldayEvent()),
  location: ev.location() || "",
  description: ev.description() || "",
  created: true
});`
  const raw = await runInLane(OPERATION_PROFILES.calendar, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Calendar' })
  )
  return JSON.parse(raw) as CalendarCreateEventResult
}

export async function calendarUpdateEvent(
  input: {
    uid: string
    calendar?: string
    summary?: string
    start?: string
    end?: string
    location?: string
    description?: string
    allDay?: boolean
  },
  ctx: AppleContext = {}
): Promise<CalendarUpdateEventResult> {
  if (input.start !== undefined && !Number.isFinite(Date.parse(input.start))) {
    throw new Error('calendar_update_event 的 start 不是有效的 ISO 8601 时间')
  }
  if (input.end !== undefined && !Number.isFinite(Date.parse(input.end))) {
    throw new Error('calendar_update_event 的 end 不是有效的 ISO 8601 时间')
  }
  if (input.start !== undefined && input.end !== undefined && Date.parse(input.end) < Date.parse(input.start)) {
    throw new Error('calendar_update_event 的结束时间 end 不能早于开始时间 start')
  }
  const updates: string[] = []
  if (input.summary !== undefined) updates.push(`target.summary = "${escapeJxa(input.summary)}";`)
  if (input.start !== undefined) {
    updates.push(`target.startDate = new Date("${escapeJxa(new Date(Date.parse(input.start)).toISOString())}");`)
  }
  if (input.end !== undefined) {
    updates.push(`target.endDate = new Date("${escapeJxa(new Date(Date.parse(input.end)).toISOString())}");`)
  }
  if (input.location !== undefined) updates.push(`target.location = "${escapeJxa(input.location)}";`)
  if (input.description !== undefined) updates.push(`target.description = "${escapeJxa(input.description)}";`)
  if (input.allDay !== undefined) updates.push(`target.alldayEvent = ${input.allDay ? 'true' : 'false'};`)

  const calExpr = input.calendar ? `[app.calendars.byName("${escapeJxa(input.calendar)}")]` : 'app.calendars()'

  const script = `
var app = Application("Calendar");
var uid = "${escapeJxa(input.uid)}";
var cals = ${calExpr};
var target = null;
var calName = "";
for (var i = 0; i < cals.length && !target; i++) {
  var c = cals[i];
  try {
    var matches = c.events.whose({uid: uid})();
    if (matches.length > 0) {
      target = matches[0];
      calName = c.name();
    }
  } catch (e) {}
}
if (!target) throw new Error("未找到指定 uid 的日程: " + uid);
${updates.join('\n')}
JSON.stringify({
  uid: target.uid(),
  calendar: calName,
  summary: target.summary() || "",
  start: target.startDate().toISOString(),
  end: target.endDate().toISOString(),
  allDay: Boolean(target.alldayEvent()),
  location: target.location() || "",
  description: target.description() || "",
  updated: true
});`
  const raw = await runInLane(OPERATION_PROFILES.calendar, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Calendar' })
  )
  return JSON.parse(raw) as CalendarUpdateEventResult
}

export async function calendarDeleteEvent(
  input: { uid: string; calendar?: string },
  ctx: AppleContext = {}
): Promise<CalendarDeleteEventResult> {
  const calExpr = input.calendar ? `[app.calendars.byName("${escapeJxa(input.calendar)}")]` : 'app.calendars()'
  const script = `
var app = Application("Calendar");
var uid = "${escapeJxa(input.uid)}";
var cals = ${calExpr};
var target = null;
var calName = "";
for (var i = 0; i < cals.length && !target; i++) {
  var c = cals[i];
  try {
    var matches = c.events.whose({uid: uid})();
    if (matches.length > 0) {
      target = matches[0];
      calName = c.name();
    }
  } catch (e) {}
}
if (!target) throw new Error("未找到指定 uid 的日程: " + uid);
var summary = target.summary() || "";
app.delete(target);
JSON.stringify({
  uid: uid,
  calendar: calName,
  summary: summary,
  deleted: true
});`
  const raw = await runInLane(OPERATION_PROFILES.calendar, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Calendar' })
  )
  return JSON.parse(raw) as CalendarDeleteEventResult
}

// -------------------- Reminders (JXA) --------------------

export async function remindersListLists(
  _input: Record<string, never>,
  ctx: AppleContext = {}
): Promise<RemindersListListsResult> {
  const script = `
var app = Application("Reminders");
var lists = app.lists();
var out = [];
for (var i = 0; i < lists.length; i++) {
  var l = lists[i];
  out.push({
    id: l.id(),
    name: l.name(),
    count: l.reminders.length
  });
}
JSON.stringify(out);`
  const raw = await runInLane(OPERATION_PROFILES.reminders, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Reminders' })
  )
  const lists = JSON.parse(raw || '[]') as ReminderListInfo[]
  return { count: lists.length, lists }
}

export async function remindersListReminders(
  input: { list?: string; includeCompleted?: boolean; limit?: number },
  ctx: AppleContext = {}
): Promise<RemindersListResult> {
  const includeCompleted = Boolean(input.includeCompleted)
  const limit = input.limit ?? 100
  const listExpr = input.list ? `[app.lists.byName("${escapeJxa(input.list)}")]` : 'app.lists()'
  const script = `
var app = Application("Reminders");
var lists = ${listExpr};
var includeCompleted = ${includeCompleted ? 'true' : 'false'};
var limit = ${limit};
var out = [];
for (var i = 0; i < lists.length && out.length < limit; i++) {
  var l = lists[i];
  var listName = l.name();
  var items = includeCompleted ? l.reminders() : l.reminders.whose({completed: false})();
  for (var j = 0; j < items.length && out.length < limit; j++) {
    var r = items[j];
    var due = r.dueDate();
    out.push({
      id: r.id(),
      list: listName,
      name: r.name() || "",
      body: r.body() || "",
      completed: Boolean(r.completed()),
      priority: r.priority() || 0,
      dueDate: due ? due.toISOString() : null
    });
  }
}
JSON.stringify(out);`
  const raw = await runInLane(OPERATION_PROFILES.reminders, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Reminders' })
  )
  const reminders = JSON.parse(raw || '[]') as ReminderItem[]
  return { count: reminders.length, reminders }
}

export async function remindersToday(
  _input: Record<string, never>,
  ctx: AppleContext = {}
): Promise<RemindersListResult> {
  const now = new Date()
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime()
  const res = await remindersListReminders({ includeCompleted: false, limit: 300 }, ctx)
  const due = res.reminders.filter((r) => {
    if (!r.dueDate) return false
    const ms = Date.parse(r.dueDate)
    return Number.isFinite(ms) && ms < endOfToday
  })
  return { count: due.length, reminders: due }
}

export async function remindersCreateList(
  input: { name: string },
  ctx: AppleContext = {}
): Promise<RemindersCreateListResult> {
  const script = `
var app = Application("Reminders");
var list = app.List({name: "${escapeJxa(input.name)}"});
app.lists.push(list);
JSON.stringify({ id: list.id(), name: list.name(), created: true });`
  const raw = await runInLane(OPERATION_PROFILES.reminders, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Reminders' })
  )
  return JSON.parse(raw) as RemindersCreateListResult
}

export async function remindersCreateReminder(
  input: { title: string; list?: string; notes?: string; dueDate?: string; priority?: number },
  ctx: AppleContext = {}
): Promise<RemindersCreateReminderResult> {
  const targetList = input.list ? `app.lists.byName("${escapeJxa(input.list)}")` : 'app.defaultList()'
  const props: string[] = [`name: "${escapeJxa(input.title)}"`]
  if (input.notes) props.push(`body: "${escapeJxa(input.notes)}"`)
  if (typeof input.priority === 'number') props.push(`priority: ${input.priority}`)
  if (input.dueDate) props.push(`dueDate: new Date("${escapeJxa(input.dueDate)}")`)
  const script = `
var app = Application("Reminders");
var list = ${targetList};
var rem = app.Reminder({${props.join(', ')}});
list.reminders.push(rem);
JSON.stringify({ id: rem.id(), list: list.name(), name: rem.name(), created: true });`
  const raw = await runInLane(OPERATION_PROFILES.reminders, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Reminders' })
  )
  return JSON.parse(raw) as RemindersCreateReminderResult
}

export async function remindersCompleteReminder(
  input: { id: string },
  ctx: AppleContext = {}
): Promise<RemindersCompleteReminderResult> {
  const script = `
var app = Application("Reminders");
var rem = app.reminders.byId("${escapeJxa(input.id)}");
rem.completed = true;
JSON.stringify({ id: rem.id(), name: rem.name(), completed: true });`
  const raw = await runInLane(OPERATION_PROFILES.reminders, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Reminders' })
  )
  return JSON.parse(raw) as RemindersCompleteReminderResult
}

export async function remindersUpdateReminder(
  input: {
    id: string
    title?: string
    notes?: string
    dueDate?: string | null
    priority?: number
    completed?: boolean
  },
  ctx: AppleContext = {}
): Promise<RemindersUpdateReminderResult> {
  if (
    input.title === undefined &&
    input.notes === undefined &&
    input.dueDate === undefined &&
    input.priority === undefined &&
    input.completed === undefined
  ) {
    throw new Error('reminders_update_reminder 至少需要提供 title、notes、dueDate、priority 或 completed 之一')
  }
  if (typeof input.dueDate === 'string' && !Number.isFinite(Date.parse(input.dueDate))) {
    throw new Error('reminders_update_reminder 的 dueDate 不是有效的 ISO 8601 时间')
  }
  const updates: string[] = []
  if (input.title !== undefined) updates.push(`rem.name = "${escapeJxa(input.title)}";`)
  if (input.notes !== undefined) updates.push(`rem.body = "${escapeJxa(input.notes)}";`)
  if (input.dueDate === null) {
    updates.push('rem.dueDate = null;')
  } else if (typeof input.dueDate === 'string') {
    updates.push(`rem.dueDate = new Date("${escapeJxa(new Date(Date.parse(input.dueDate)).toISOString())}");`)
  }
  if (typeof input.priority === 'number') updates.push(`rem.priority = ${input.priority};`)
  if (typeof input.completed === 'boolean') updates.push(`rem.completed = ${input.completed ? 'true' : 'false'};`)

  const script = `
var app = Application("Reminders");
var rem = app.reminders.byId("${escapeJxa(input.id)}");
${updates.join('\n')}
var due = rem.dueDate();
var listName = "";
try { listName = rem.container().name() || ""; } catch (e) {}
JSON.stringify({
  id: rem.id(),
  list: listName,
  name: rem.name() || "",
  body: rem.body() || "",
  completed: Boolean(rem.completed()),
  priority: rem.priority() || 0,
  dueDate: due ? due.toISOString() : null,
  updated: true
});`
  const raw = await runInLane(OPERATION_PROFILES.reminders, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Reminders' })
  )
  return JSON.parse(raw) as RemindersUpdateReminderResult
}

export async function remindersDeleteReminder(
  input: { id: string },
  ctx: AppleContext = {}
): Promise<RemindersDeleteReminderResult> {
  const script = `
var app = Application("Reminders");
var rem = app.reminders.byId("${escapeJxa(input.id)}");
var name = rem.name();
app.delete(rem);
JSON.stringify({ id: "${escapeJxa(input.id)}", name: name, deleted: true });`
  const raw = await runInLane(OPERATION_PROFILES.reminders, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Reminders' })
  )
  return JSON.parse(raw) as RemindersDeleteReminderResult
}

// -------------------- Contacts (JXA) --------------------

export async function contactsListGroups(
  _input: Record<string, never>,
  ctx: AppleContext = {}
): Promise<ContactsListGroupsResult> {
  const script = `
var app = Application("Contacts");
var groups = app.groups();
var out = [];
for (var i = 0; i < groups.length; i++) {
  var g = groups[i];
  out.push({ id: g.id(), name: g.name(), count: g.people.length });
}
JSON.stringify(out);`
  const raw = await runInLane(OPERATION_PROFILES.contacts, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Contacts' })
  )
  const groups = JSON.parse(raw || '[]') as ContactGroupInfo[]
  return { count: groups.length, groups }
}

export async function contactsSearch(
  input: { query: string; limit?: number },
  ctx: AppleContext = {}
): Promise<ContactsSearchResult> {
  const limit = input.limit ?? 30
  const script = `
var app = Application("Contacts");
var q = "${escapeJxa(input.query)}".toLowerCase();
var limit = ${limit};
var people = app.people();
var out = [];
for (var i = 0; i < people.length && out.length < limit; i++) {
  var p = people[i];
  var name = p.name() || "";
  var org = p.organization() || "";
  var emails = p.emails().map(function(e) { return e.value(); });
  var hay = (name + " " + org + " " + emails.join(" ")).toLowerCase();
  if (hay.indexOf(q) === -1) continue;
  out.push({
    id: p.id(),
    name: name,
    organization: org,
    emails: emails,
    phones: p.phones().map(function(ph) { return ph.value(); })
  });
}
JSON.stringify(out);`
  const raw = await runInLane(OPERATION_PROFILES.contacts, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Contacts' })
  )
  const contacts = JSON.parse(raw || '[]') as ContactSummary[]
  return { count: contacts.length, contacts }
}

export async function contactsReadContact(input: { id: string }, ctx: AppleContext = {}): Promise<ContactDetailResult> {
  const script = `
var app = Application("Contacts");
var p = app.people.byId("${escapeJxa(input.id)}");
JSON.stringify({
  id: p.id(),
  name: p.name() || "",
  firstName: p.firstName() || "",
  lastName: p.lastName() || "",
  organization: p.organization() || "",
  jobTitle: p.jobTitle() || "",
  note: p.note() || "",
  emails: p.emails().map(function(e) { return { label: e.label(), value: e.value() }; }),
  phones: p.phones().map(function(ph) { return { label: ph.label(), value: ph.value() }; })
});`
  const raw = await runInLane(OPERATION_PROFILES.contacts, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Contacts' })
  )
  return JSON.parse(raw) as ContactDetailResult
}
