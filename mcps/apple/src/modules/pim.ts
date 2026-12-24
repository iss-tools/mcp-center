import {
  OPERATION_PROFILES,
  assertIsoDateRangeWithinDays,
  escapeJxa,
  getRunner,
  runInLane,
  type AppleContext
} from '../runner.js'

const MAX_CALENDAR_DAYS = 31

// -------------------- Calendar (JXA) --------------------

export async function calendarListCalendars(_input: Record<string, never>, ctx: AppleContext = {}) {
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
  const calendars = JSON.parse(raw || '[]')
  return { count: calendars.length, calendars }
}

export async function calendarListEvents(
  input: { start: string; end: string; calendar?: string; limit?: number },
  ctx: AppleContext = {}
) {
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
  const events = JSON.parse(raw || '[]')
  return { count: events.length, events }
}

export async function calendarToday(_input: Record<string, never>, ctx: AppleContext = {}) {
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString()
  return calendarListEvents({ start, end }, ctx)
}

export async function calendarSearch(
  input: { query: string; start: string; end: string; limit?: number },
  ctx: AppleContext = {}
) {
  assertIsoDateRangeWithinDays(input.start, input.end, MAX_CALENDAR_DAYS, 'calendar_search')
  const res = await calendarListEvents({ start: input.start, end: input.end, limit: 500 }, ctx)
  const q = input.query.trim().toLowerCase()
  const matched = (res.events as Array<Record<string, unknown>>)
    .filter((ev) => {
      const hay = `${ev.summary ?? ''} ${ev.location ?? ''} ${ev.description ?? ''}`.toLowerCase()
      return hay.includes(q)
    })
    .slice(0, input.limit ?? 50)
  return { count: matched.length, events: matched }
}

// -------------------- Reminders (JXA) --------------------

export async function remindersListLists(_input: Record<string, never>, ctx: AppleContext = {}) {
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
  const lists = JSON.parse(raw || '[]')
  return { count: lists.length, lists }
}

export async function remindersListReminders(
  input: { list?: string; includeCompleted?: boolean; limit?: number },
  ctx: AppleContext = {}
) {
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
  const reminders = JSON.parse(raw || '[]')
  return { count: reminders.length, reminders }
}

export async function remindersToday(_input: Record<string, never>, ctx: AppleContext = {}) {
  const now = new Date()
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime()
  const res = await remindersListReminders({ includeCompleted: false, limit: 300 }, ctx)
  const due = (res.reminders as Array<{ dueDate: string | null }>).filter((r) => {
    if (!r.dueDate) return false
    const ms = Date.parse(r.dueDate)
    return Number.isFinite(ms) && ms < endOfToday
  })
  return { count: due.length, reminders: due }
}

export async function remindersCreateList(input: { name: string }, ctx: AppleContext = {}) {
  const script = `
var app = Application("Reminders");
var list = app.List({name: "${escapeJxa(input.name)}"});
app.lists.push(list);
JSON.stringify({ id: list.id(), name: list.name(), created: true });`
  const raw = await runInLane(OPERATION_PROFILES.reminders, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Reminders' })
  )
  return JSON.parse(raw)
}

export async function remindersCreateReminder(
  input: { title: string; list?: string; notes?: string; dueDate?: string; priority?: number },
  ctx: AppleContext = {}
) {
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
  return JSON.parse(raw)
}

export async function remindersCompleteReminder(input: { id: string }, ctx: AppleContext = {}) {
  const script = `
var app = Application("Reminders");
var rem = app.reminders.byId("${escapeJxa(input.id)}");
rem.completed = true;
JSON.stringify({ id: rem.id(), name: rem.name(), completed: true });`
  const raw = await runInLane(OPERATION_PROFILES.reminders, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Reminders' })
  )
  return JSON.parse(raw)
}

export async function remindersDeleteReminder(input: { id: string }, ctx: AppleContext = {}) {
  const script = `
var app = Application("Reminders");
var rem = app.reminders.byId("${escapeJxa(input.id)}");
var name = rem.name();
app.delete(rem);
JSON.stringify({ id: "${escapeJxa(input.id)}", name: name, deleted: true });`
  const raw = await runInLane(OPERATION_PROFILES.reminders, () =>
    getRunner(ctx).runJxa(script, { timeoutMs: ctx.timeoutMs ?? 20_000, appName: 'Reminders' })
  )
  return JSON.parse(raw)
}

// -------------------- Contacts (JXA) --------------------

export async function contactsListGroups(_input: Record<string, never>, ctx: AppleContext = {}) {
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
  const groups = JSON.parse(raw || '[]')
  return { count: groups.length, groups }
}

export async function contactsSearch(input: { query: string; limit?: number }, ctx: AppleContext = {}) {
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
  const contacts = JSON.parse(raw || '[]')
  return { count: contacts.length, contacts }
}

export async function contactsReadContact(input: { id: string }, ctx: AppleContext = {}) {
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
  return JSON.parse(raw)
}
