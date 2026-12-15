'use strict';
/**
 * The work owed on a student's file, and when it is owed by.
 *
 * The office's problem, in the owner's words: "we assign a student to a
 * counsellor, there are a list of tasks — confirming the shortlisted
 * university, application processing, LOR, SOP, visa filing — everything has a
 * date and by when it has to be completed. We need to track all the tasks and
 * make sure these are completed on time."
 *
 * Two things follow from that, and they are the whole of this file.
 *
 * WHICH TASKS EXIST is decided by what the student bought. The same rule the
 * alerts engine already uses to decide which profile fields are compulsory —
 * alerts.stagesFor, which reads the paid orders and returns a set of stages —
 * decides which tasks appear. Somebody who bought a shortlist does not owe a
 * visa filing, and a template that would put one on their file is a task the
 * counsellor will close as not-applicable every month until they stop reading
 * the list.
 *
 * WHEN A TASK IS DUE has two answers, and the office wanted both:
 *
 *   from the deadline, backwards   Anything that has to be finished before a
 *                                  university closes is dated from that
 *                                  university's own closing date, so the work
 *                                  lands with room to spare. "So what we
 *                                  update for student before we get to last
 *                                  date, we need to make sure these tasks are
 *                                  completed within the timeline."
 *
 *   from the start, forwards       Everything with no deadline behind it —
 *                                  the welcome call, collecting documents,
 *                                  agreeing the shortlist — is a service
 *                                  promise: N days from the day the file
 *                                  opened.
 *
 * The submission task is the one there is one of per university, because
 * "university application submission, every uni has a date" — so that task
 * carries a prog_id and reads the deadline off that programme's own intakes.
 *
 * Nothing here decides who is late. Lateness is a comparison between due_at
 * and today, and that lives in alerts.js with every other derived fact.
 */

const ALERTS = require('./alerts.js');
const DAYS = require('./days.js');
const SLASW = require('./slaswitch.js');   // patch 336: the office's SLA switch
const APPS = require('./apps.js');

const DAY = DAYS.DAY;
/* Calendar days in India, from one place — see server/days.js for why all
   three of these used to be computed differently in different files. */
const plus = (from, days) => DAYS.addDays(from, days);

/**
 * The default list. An administrator can change the days and the titles on the
 * Tasks screen; the keys and the stages are structural and are not editable,
 * because a template whose key changed is a new template and every task
 * already on a file would be orphaned by it.
 *
 *   key     stable identity. One task per key per student.
 *   stage   which entitlement turns it on ('always' is everybody). A list
 *           means any one of them: an SOP is owed both to somebody who paid
 *           for one to be written and to somebody whose applications we are
 *           filing, and those are two different purchases.
 *   per     'student' — one of them; 'uni' — one per shortlisted university.
 *   due     {sla: N}      N days after the file opened
 *           {before: N}   N days before the deadline it is working back from
 *   order   the order the list reads in, which is the order the work happens.
 *
 * NEVER DELETE A KEY FROM THIS ARRAY. Switch a step off through the office's
 * own screen instead, which keeps the key and leaves the tasks already
 * carrying it where they are. A key removed here still exists on every file
 * that has one, matches no template, and is therefore classified as
 * 'service' — second to last — so every student holding one would read as
 * FURTHER ALONG than they are, which is the one direction a progress figure
 * must never be wrong in.
 */
/**
 * WHERE A STUDENT HAS GOT TO, as a single word.
 *
 * Not to be confused with a template's `stage`, which is the entitlement that
 * turns a task on. A PHASE is a place in the journey, and it is DERIVED —
 * nobody sets it. The office's instruction was exactly this: "these are
 * tracked and updated based on the completion, and asked for status to
 * counsellors in case not completed."
 *
 * Derived rather than set for one reason. A status somebody has to remember
 * to change is a status that is wrong, and a stage field that lags reality by
 * three weeks is worse than no stage field at all, because people plan
 * against it. The tasks are already being kept up to date — they have dates
 * and somebody is chased about them — so the phase rides on the back of work
 * that is happening anyway.
 *
 * And it deliberately does NOT work the other way round. Letting somebody
 * move a student to "Applying" and having that close the four tasks
 * underneath would clear an overdue list with one click, stamp work as
 * finished on a day it was not, and put every counsellor's on-time figure at
 * a hundred per cent forever. The one shortcut worth refusing is the one that
 * makes the board stop meaning anything.
 */
const PHASES = [
  { key: 'enrolled',  label: 'Enrolled',          short: 'Enrolled' },
  { key: 'profile',   label: 'Profile and documents', short: 'Profile' },
  { key: 'shortlist', label: 'Shortlisting',      short: 'Shortlisting' },
  { key: 'writing',   label: 'Writing (SOP/LOR)', short: 'Writing' },
  { key: 'applying',  label: 'Applying',          short: 'Applying' },
  { key: 'offers',    label: 'Waiting on offers', short: 'Offers' },
  { key: 'visa',      label: 'Visa',              short: 'Visa' },
  /* Work that is not on the university journey at all: a loan, a blocked
     account, IELTS coaching, accommodation — and anything an administrator
     typed by hand on one file. Somebody may buy one of these and nothing
     else, and they have no application to be a phase of. It sits last
     because a package customer reaches it only once everything else is
     done — but it still blocks Departed, because a student with an open
     loan application has not finished. */
  { key: 'service',   label: 'Services and extra work', short: 'Services' },
  { key: 'departed',  label: 'Departed',          short: 'Departed' },
];
const PHASE_AT = new Map(PHASES.map((p, i) => [p.key, i]));

const TEMPLATES = [
  { key: 'welcome', order: 10, stage: 'always', phase: 'enrolled', per: 'student', due: { sla: 2 },
    title: 'Welcome call and file opened' },
  { key: 'profile', order: 20, stage: 'always', phase: 'profile', per: 'student', due: { sla: 7 },
    title: 'Profile completed and documents collected' },
  /* N17-01 (16 Oct): `core` steps are on EVERY file, package or not. A
     lead-converted student with no order had only the welcome call and the
     documents step, and once both were ticked the journey had nothing left
     and read "Departed" on day one. The core journey — shortlist, applying,
     offers, visa, the decision, pre-departure — is the same for everybody;
     what a package adds on top (SOP, LOR, one submission per university,
     services) still comes from what was bought. */
  { key: 'shortlist', order: 30, stage: 'match', core: true, phase: 'shortlist', per: 'student', due: { sla: 14 },
    title: 'Shortlist confirmed with the student' },
  /* `service` names the exact thing that was bought. The two used to share a
     'write' stage, so buying an SOP put an LOR on the file and buying a CV
     put both on it and no CV — the counsellor owed work nobody had paid for
     and owed nothing for the work somebody had. */
  { key: 'sop', order: 40, stage: 'apply', service: 'sop', phase: 'writing',
    per: 'student', due: { before: 30 },
    title: 'Statement of Purpose written and approved' },
  { key: 'lor', order: 50, stage: 'apply', service: 'lor', phase: 'writing',
    per: 'student', due: { before: 30 },
    title: 'Letters of Recommendation collected' },
  { key: 'appdocs', order: 60, stage: 'apply', core: true, phase: 'applying', per: 'student', due: { before: 21 },
    title: 'Application documents assembled' },
  /* The one there is one of per university. */
  { key: 'submit', order: 70, stage: 'apply', phase: 'applying', per: 'uni', due: { before: 7 },
    title: 'Application submitted' },
  { key: 'offer', order: 80, stage: 'apply', core: true, phase: 'offers', per: 'student', due: { before: -45 },
    title: 'Offer letter received and recorded' },
  /* Both carry the service they track, so buying it is covered while EITHER
     is live. Neither did, so the visa service — a real, expensive purchase
     in the default configuration — got its two journey tasks AND a generic
     twin on top. */
  { key: 'visadocs', order: 90, stage: 'visa', service: 'visa', core: true, phase: 'visa',
    per: 'student', due: { before: -60 },
    title: 'Visa documents ready' },
  { key: 'visa', order: 100, stage: 'visa', service: 'visa', core: true, phase: 'visa',
    per: 'student', due: { before: -75 },
    title: 'Visa application filed' },
  /* N17-05: the result. Closed by recording the decision (PUT
     /api/staff/student/:id/visa), never by a tick — "granted" needs the visa
     decision letter on file, and a refusal re-opens the two steps above. */
  { key: 'visadecision', order: 105, stage: 'visa', core: true, phase: 'visa',
    per: 'student', due: { before: -90 },
    title: 'Visa decision recorded' },
  /* Needs a granted visa and a travel date. Departed needs both too. */
  { key: 'predeparture', order: 110, stage: 'visa', core: true, phase: 'visa',
    per: 'student', due: { before: -100 },
    title: 'Pre-departure briefing and travel date' },
];

/* Statuses a task can be in. 'dropped' is the honest name for not-applicable:
   it leaves the row on the file saying somebody decided, rather than deleting
   the evidence that the task was ever owed. */
const STATUSES = ['open', 'doing', 'done', 'blocked', 'dropped'];
/* Neither owed nor late. */
const CLOSED = new Set(['done', 'dropped']);

/* The services a paid order actually contains. `stagesFor` next door
   answers the coarse question — may we ask for their passport — and this
   answers the precise one: what did they buy, item by item. */
function servicesBought(db, student) {
  /* id -> the day the EARLIEST paid order containing it was placed.
   *
   * The day matters. A service promise runs from the day it was bought, not
   * from the day the file opened: an existing customer of six months who
   * buys a loan today was being handed a task dated six months ago and was
   * overdue the instant it existed. */
  const out = new Map();
  let orders = [];
  try { orders = db.ordersFor(student.id) || []; } catch (e) { orders = []; }
  orders.forEach(o => {
    if (!EARNED.has(String(o.status))) return;
    let items = [];
    try { items = JSON.parse(o.items || '[]') || []; } catch (e) { items = []; }
    /* When the promise actually starts. An order placed in March and paid
       in September is a September promise: dating it from March hands the
       counsellor a task six months overdue the moment the payment clears.
       Falls back to the order date for anything with no payment stamp. */
    const when = o.paid_at || o.created_at || null;
    items.forEach(x => {
      const id = String((x && x.id) || '').trim();
      if (!id) return;
      const had = out.get(id);
      if (!had || (when && String(when) < String(had))) out.set(id, when);
    });
  });
  return out;
}
/* Kept in step with EARNED_STATES in alerts.js and EARNED in api.js: money
   in, or money agreed. A gateway mid-collection has confirmed nothing. */
const EARNED = new Set(['paid', 'owing', 'part']);

/*
 * Services that already have a task of their own, or that drive one.
 *
 * Everything else a student buys gets a generic task named after the service
 * itself. That matters more than it sounds: there are thirty-eight sellable
 * services and only a handful had any task at all, so somebody who bought an
 * education loan, a blocked account, IELTS coaching or accommodation had
 * their entire purchase invisible to this system. It could not be late, could
 * not be chased and never appeared on the board — which for a single-service
 * customer meant nothing about their order was tracked.
 */
/*
 * Which services are already covered is decided PER STUDENT, in syncTasks,
 * from the templates actually live for them — not from a list here.
 *
 * A static list was a real bug. The office switching the SOP step off in
 * the standard list removed its template AND kept the exclusion, so a paid
 * SOP was tracked by nothing at all: exactly the invisibility described
 * above, reachable from a checkbox.
 *
 * These three are the exception, because they buy UNIVERSITIES rather than
 * a deliverable of their own — the shortlist task is the thing they
 * produce, and they are covered only while it exists.
 */
const MATCH_SERVICES = ['first-three', 'shortlist-ten', 'scholar'];

/**
 * How long a service has, in days.
 *
 * Fourteen unless the office says otherwise. The guard is strict about what
 * counts as a number: `Number(null)` is 0 and `Number([])` is 0, so a
 * cleared field used to mean "due today" rather than "use the default", and
 * a task born due today is a task born almost late.
 */
function serviceSlaOf(db) {
  let v;
  try { v = (db.content('taskRules') || {}).serviceSla; } catch (e) { v = undefined; }
  if (typeof v !== 'number' && typeof v !== 'string') return 14;
  if (typeof v === 'string' && !v.trim()) return 14;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 365 ? Math.round(n) : 14;
}

/**
 * The office's own name for a service, for the task that tracks it.
 *
 * The catalogue lives in two places and both have to be read: content.json
 * is what shipped, and the content table holds whatever the office has since
 * changed. Reading only the table names every task after its id — "loan —
 * delivered" instead of "Education Loan Assistance — delivered" — because on
 * a site nobody has edited the table is empty.
 *
 * The shipped file is parsed once and kept; it changes only on deploy.
 */
let SHIPPED_SERVICES = null;
function shippedServices() {
  if (SHIPPED_SERVICES) return SHIPPED_SERVICES;
  SHIPPED_SERVICES = [];
  try {
    const fs = require('fs'), path = require('path');
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'content.json'), 'utf8'));
    SHIPPED_SERVICES = ((j.services || {}).items) || [];
  } catch (e) { SHIPPED_SERVICES = []; }
  return SHIPPED_SERVICES;
}
function serviceNames(db) {
  const out = new Map();
  const add = items => (items || []).forEach(x => {
    if (x && x.id && x.name) out.set(String(x.id), String(x.name));
  });
  add(shippedServices());
  /* The office's own edits win over what shipped. */
  try { add(((db.content('services') || {}).items) || []); } catch (e) {}
  return out;
}

/**
 * The templates as they are actually in force: the defaults above, with the
 * office's own days and titles laid over them.
 */
function rules(db) {
  let saved = {};
  try { saved = db.content('taskRules') || {}; } catch (e) { saved = {}; }
  return TEMPLATES.map(t => {
    const o = saved[t.key] || {};
    const due = Object.prototype.hasOwnProperty.call(t.due, 'sla')
      ? { sla: Number.isFinite(Number(o.sla)) ? Number(o.sla) : t.due.sla }
      : { before: Number.isFinite(Number(o.before)) ? Number(o.before) : t.due.before };
    return Object.assign({}, t, {
      title: o.title ? String(o.title).slice(0, 140) : t.title,
      due,
      /* An office that does not want a template at all switches it off rather
         than setting its days to something absurd. */
      off: !!o.off,
    });
  });
}

/** What an administrator may change, in the shape the screen sends back. */
function saveRules(db, body, who) {
  const keep = {};
  TEMPLATES.forEach(t => {
    const o = (body && body[t.key]) || {};
    const one = {};
    if (o.title != null && String(o.title).trim()) one.title = String(o.title).trim().slice(0, 140);
    if (o.off) one.off = true;
    if (Object.prototype.hasOwnProperty.call(t.due, 'sla')) {
      const n = Number(o.sla);
      if (Number.isFinite(n) && n >= 0 && n <= 365) one.sla = Math.round(n);
    } else {
      const n = Number(o.before);
      if (Number.isFinite(n) && n >= -365 && n <= 365) one.before = Math.round(n);
    }
    if (Object.keys(one).length) keep[t.key] = one;
  });
  /* How long a bought service has. It lives in the same block, and this is
     the block's only writer — so leaving it out meant every save from the
     Tasks screen silently wiped it and every service task went back to
     fourteen days. Carried through when the caller does not send one. */
  const askedSla = body && body.serviceSla;
  if (askedSla != null && askedSla !== '') {
    const n = Number(askedSla);
    if (Number.isFinite(n) && n >= 0 && n <= 365) keep.serviceSla = Math.round(n);
  } else {
    let had;
    try { had = (db.content('taskRules') || {}).serviceSla; } catch (e) { had = undefined; }
    if (had != null) keep.serviceSla = had;
  }
  /* Patch 210: the one step clock, in hours — carried through when not sent. */
  const askedH = body && body.stepHours;
  if (askedH != null && askedH !== '') {
    const n = Number(askedH);
    if (Number.isFinite(n) && n >= 0 && n <= 24 * 60) keep.stepHours = Math.round(n * 100) / 100;
  } else {
    let had;
    try { had = (db.content('taskRules') || {}).stepHours; } catch (e) { had = undefined; }
    if (had != null) keep.stepHours = had;
  }
  db.setContent('taskRules', keep, who || '');
  return rules(db);
}

/*
 * Patch 210 (owner, 1 Nov): "SLA for now is 24 hours for all tasks — we can
 * later change to 5 days or 5 hours."
 *
 * ONE clock for every step: once a step STARTS — the step before it on the
 * journey is finished (or, for the first, the file opened) — it is due that
 * many hours later. Every task is made the day a student buys, so a clock
 * from the purchase would make the whole journey late the next morning; a
 * clock from when the step can actually begin is what "24 hours a task"
 * means. Two steps wait on somebody outside the office — the university's
 * offer and the consulate's visa decision — and keep their own timing.
 * A service bought separately is due that many hours after it was bought.
 * 0 switches the step clock off (the per-step days are used, as before).
 */
const STEP_HOURS_DEFAULT = 24;
const OUTSIDE = new Set(['offer', 'visadecision']);
function stepHoursOf(db) {
  let v;
  try { v = (db.content('taskRules') || {}).stepHours; } catch (e) { v = undefined; }
  const n = Number(v);
  /* TASK_STEP_HOURS sets the default (the older test suites run the per-step
     day rules with TASK_STEP_HOURS=0); the office's own setting wins. */
  const envDefault = process.env.TASK_STEP_HOURS != null && process.env.TASK_STEP_HOURS !== ''
    ? Math.max(0, Number(process.env.TASK_STEP_HOURS) || 0) : STEP_HOURS_DEFAULT;
  return v == null || v === '' || !Number.isFinite(n) ? envDefault : Math.max(0, Math.min(24 * 60, n));
}
const plusHours = (iso, h) => new Date(Date.parse(iso) + h * 3600000).toISOString();

/** The whole standard list as a screen needs it: the steps and the service SLA. */
function ruleSettings(db) {
  return { rules: rules(db), serviceSla: serviceSlaOf(db), stepHours: stepHoursOf(db), outside: [...OUTSIDE] };
}

/**
 * The deadlines on a shortlist row, as days.
 *
 * `intakes` is stored as JSON on both the programme and the copy the shortlist
 * keeps, and a row can have several — a winter and a summer intake. The one
 * that matters is the next one that has not gone.
 */
function deadlinesOf(row, T) {
  let intakes = [];
  try { intakes = JSON.parse(row.intakes || '[]') || []; } catch (e) { intakes = []; }
  return intakes
    .map(i => i && i.deadline)
    .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')))
    .sort();
}

/**
 * The next deadline on this row that has not already passed.
 *
 * Null when every one of them has gone, and that is the whole point of this
 * function. It used to fall back to the last one, which on a shortlist of
 * closed intakes produced a Statement of Purpose due on the last day of 2021
 * and permanently seventeen hundred days late. A deadline in the past is not
 * a thing to plan backwards from; it is the absence of one.
 */
function nextDeadline(row, T) {
  const ds = deadlinesOf(row, T);
  if (!ds.length) return null;
  const today = DAYS.istDay(T);
  return ds.find(d => d >= today) || null;
}

/**
 * The date the whole file is working backwards from: the earliest deadline
 * still ahead on anything the student has shortlisted. Earliest, not latest,
 * because the SOP has to be ready for the first university that closes, not
 * the last.
 */
function fileDeadline(shortlist, T) {
  const ds = shortlist.map(r => nextDeadline(r, T)).filter(Boolean).sort();
  return ds[0] || null;
}

/**
 * When a task is due.
 *
 * Returns {dueAt, basis} — basis being the word the screen shows to explain
 * the date, because an unexplained date is a date people argue with.
 * A backwards rule with no deadline to work back from falls through to the
 * start date plus the same number of days, so the task still has a date: a
 * task with no date is a task nobody is accountable for.
 */
function dueFor(tpl, opts) {
  const { start, deadline } = opts;
  if (Object.prototype.hasOwnProperty.call(tpl.due, 'sla')) {
    return { dueAt: plus(start, tpl.due.sla), basis: 'sla' };
  }
  if (deadline) return { dueAt: plus(deadline, -tpl.due.before), basis: 'deadline' };
  /* A step that is defined as "so many days before the university closes" has
     no date at all until there is a university with an intake still open. It
     waits, visibly, rather than being given an invented one: a made-up date
     is either nagging about work that cannot start or, worse, quietly late
     the day it is created. It picks up a real date the moment a live deadline
     appears on the shortlist, on the next sweep. */
  return { dueAt: null, basis: 'pending' };
}

/**
 * Bring one student's task list into step with what they bought and where they
 * have applied.
 *
 * Adds what is missing, re-dates what is still open when the deadline behind it
 * moved, and leaves everything a person has touched alone. It never deletes:
 * a university dropped from a shortlist leaves its submission task behind for
 * somebody to close, because a task that disappears is a task nobody answers
 * for.
 *
 * Safe to call as often as you like — on every order, every shortlist change,
 * and on the sweep. Returns the student's tasks.
 */
function syncTasks(db, student, now) {
  const T = now ? new Date(now).getTime() : Date.now();
  const st = typeof student === 'object' ? student : db.studentById(Number(student));
  if (!st) return [];
  const sid = Number(st.id);
  /* Patch 363: a closed file gets no new tasks and keeps its old ones as
     they are, for a reopening. */
  if (db.openFile && !db.openFile(db.studentById(sid) || st)) return db.tasksFor(sid);

  const stages = ALERTS.stagesFor(db, st);
  const bought = servicesBought(db, st);
  const live = rules(db).filter(t => !t.off
    && (t.core
        || (Array.isArray(t.stage) ? t.stage : [t.stage]).some(x => stages.has(x))
        /* …or they bought precisely this thing. */
        || (t.service && bought.has(t.service))));

  const shortlist = db.getShortlist(sid) || [];
  const owner = st.counsellor_id ? Number(st.counsellor_id) : null;
  /* The clock starts when the file opened, which is the day they signed up.
     Not the day the order was paid: a student who buys the visa service in
     March did not get a two-day welcome call owed to them in March. */
  const start = st.created_at || new Date(T).toISOString();
  const deadline = fileDeadline(shortlist, T);

  const have = new Map();
  db.tasksFor(sid).forEach(r => have.set(String(r.task_key) + '\u0000' + String(r.prog_id || ''), r));

  const want = [];
  live.forEach(tpl => {
    if (tpl.per === 'uni') {
      shortlist.forEach(row => {
        const d = nextDeadline(row, T);
        /* The UNIVERSITY AND THE PROGRAMME, both.
         *
         * A shortlist often holds two courses at one university, and naming
         * only the university produced two rows a counsellor could not tell
         * apart: same words, same date, different application. The one thing
         * a task in a list of forty has to do is say which thing it is. */
        const where = [row.university, row.program].filter(Boolean).join(' · ');
        want.push({
          tpl, progId: String(row.prog_id),
          title: tpl.title + ' — ' + (where || 'university'),
          due: dueFor(tpl, { start, deadline: d }),
        });
      });
    } else {
      want.push({ tpl, progId: '', title: tpl.title, due: dueFor(tpl, { start, deadline }) });
    }
  });

  /*
   * ONE TASK PER SERVICE BOUGHT, for everything the standard list does not
   * already cover — the loan, the blocked account, the IELTS coaching, the
   * accommodation search. Named from the office's own catalogue rather than
   * from a list written here, so a service the office adds tomorrow is
   * tracked tomorrow without anybody touching this file.
   *
   * Two weeks by default. It is a service promise like the others, and a
   * deliverable with no date is a deliverable nobody is accountable for —
   * which is precisely the state all of these were in.
   */
  const svcDays = serviceSlaOf(db);
  const names = serviceNames(db);
  /* A service is only "already covered" if a LIVE template covers it. The
     exclusion used to be unconditional, so an office that switched the SOP
     step off in the standard list left a paid SOP tracked by nothing at
     all — the template gone and the fallback suppressed. That is precisely
     the invisibility this was built to remove, reachable from a checkbox. */
  const covered = new Set();
  live.forEach(t => { if (t.service) covered.add(t.service); });
  MATCH_SERVICES.forEach(id => { if (live.some(t => t.key === 'shortlist')) covered.add(id); });

  /* A template switched off and then back on leaves the generic task it
     created behind, so one purchase shows as two open rows. The untouched
     ones retire themselves — an office trying the checkbox should not have
     to tidy up after it. Anything somebody has actually worked on is left
     alone, because that is a record. */
  bought.forEach((boughtOn, id) => {
    if (!covered.has(id)) return;
    const twin = have.get('svc:' + id + '\u0000');
    if (twin && String(twin.status) === 'open' && !String(twin.note || '').trim()
        && String(twin.source) === 'auto') {
      db.updateTask(twin.id, { status: 'dropped' });
    }
  });

  bought.forEach((boughtOn, id) => {
    if (covered.has(id)) return;
    const name = names.get(id);
    want.push({
      tpl: { key: 'svc:' + id, phase: 'service', per: 'student', source: 'service' },
      progId: '',
      /* A service the office has since DELETED from the catalogue keeps the
         title it was given. Falling back to the bare id here was not merely
         ugly: syncTasks re-titles open tasks, so a good stored title was
         overwritten with the id on the next sweep. */
      /* Capped on the NAME, so the words that say what the row is survive.
         Slicing the whole string cut " — delivered" off the end of any long
         one, leaving a truncated name and no verb. */
      title: name ? (name.slice(0, 126) + ' — delivered') : null,
      boughtOn: boughtOn || start,
      due: { dueAt: plus(boughtOn || start, svcDays), basis: 'sla' },
    });
  });

  /* Patch 210: the step clock. In journey order, a step starts when every
     step before it is closed; it is due `hours` after that. */
  const hours = stepHoursOf(db);
  if (hours > 0) {
    const orderOf = w => (ORDER_AT.has(w.tpl.key) ? ORDER_AT.get(w.tpl.key) : 500);
    /* Closed as the board sees it — a step the file's facts have already
       overtaken (an application sent, an offer recorded) counts as done. */
    const eff = new Map();
    try { effectiveTasks(db, st, db.tasksFor(sid), T).forEach(r => eff.set(String(r.task_key) + '\u0000' + String(r.prog_id || ''), r)); }
    catch (e) { have.forEach((r, k) => eff.set(k, r)); }
    const closedAt = k => { const r = eff.get(k) || have.get(k); return r && CLOSED.has(String(r.status)) ? String(r.done_at || r.updated_at || start) : null; };
    const sortedW = want.slice().sort((a, b) => orderOf(a) - orderOf(b));
    sortedW.forEach(w => {
      if (OUTSIDE.has(w.tpl.key)) return;
      if (w.tpl.source === 'service') {
        const svcStart = (w.boughtOn || start);
        w.due = { dueAt: plusHours(new Date(Date.parse(svcStart) || T).toISOString(), hours), basis: 'step' };
        return;
      }
      const me = orderOf(w);
      const before = sortedW.filter(x => orderOf(x) < me && x.tpl.source !== 'service' && !OUTSIDE.has(x.tpl.key));
      let begun = String(start);
      let blocked = false;
      for (const x of before) {
        const c = closedAt(x.tpl.key + '\u0000' + x.progId);
        if (c == null) { blocked = true; break; }
        if (c > begun) begun = c;
      }
      /* A university's deadline still wins: work due a week before the
         application closes is due then, even if the step clock would allow
         later — and it has that date even before the step starts. */
      const hard = w.due && w.due.basis === 'deadline' && w.due.dueAt ? String(w.due.dueAt) : '';
      const clock = blocked ? '' : plusHours(new Date(Date.parse(begun) || T).toISOString(), hours);
      w.due = hard && (!clock || hard < clock.slice(0, 10)) ? { dueAt: hard, basis: 'deadline' }
        : clock ? { dueAt: clock, basis: 'step' } : { dueAt: null, basis: 'waiting' };
    });
  }

  want.forEach(w => {
    const key = w.tpl.key + '\u0000' + w.progId;
    const row = have.get(key);
    if (!row) {
      db.addTask({
        studentId: sid, ownerId: owner, key: w.tpl.key,
        /* A service the catalogue has never heard of is named by its id —
           better than blank, and it is what somebody paid for. */
        title: w.title || (String(w.tpl.key).replace(/^svc:/, '') + ' — delivered'),
        progId: w.progId, dueAt: w.due.dueAt, basis: w.due.basis,
        status: 'open', source: 'auto',
      });
      return;
    }
    /* The deadline moved and this is still open: follow it. A task somebody has
       finished, dropped or hand-dated keeps the date it has. */
    if (CLOSED.has(String(row.status))) return;
    if (String(row.source) !== 'auto') return;
    /* A date a person typed is theirs. 'set' is the row saying so, and the
       generator does not argue with it when a deadline shifts underneath. */
    if (String(row.due_basis) === 'set') return;
    /* The office renaming a step in the standard list, or a university being
       renamed in the catalogue, reaches the open tasks that carry that name.
       A board where half the rows say the old thing is a board people stop
       reading carefully.
       But only when there IS a new name. A service the office deleted from
       the catalogue has none, and re-titling then rewrote a perfectly good
       stored title down to the bare id — losing, on a task somebody paid
       for, the only record of what they bought. */
    if (w.title && String(row.title || '') !== w.title) {
      db.updateTask(row.id, { title: w.title });
    }
    /* Patch 347: a file's steps now exist from the day it opens, often
       before anybody is assigned. An open step nobody owned goes to the
       counsellor the file is given to. */
    if (owner && row.owner_id == null && !CLOSED.has(String(row.status))) {
      db.updateTask(row.id, { ownerId: owner });
    }
    if ((row.due_at || null) !== w.due.dueAt || String(row.due_basis) !== w.due.basis) {
      /* A new date is a new promise, so it can be missed again.
         breached_at means "the late notice for this date has gone out". It
         was left standing when the date moved, so a submission that missed
         the January intake and rolled on to the September one was never
         chased again: the sweep saw a stamp, and skipped it forever. The
         stamp is cleared with the date it belonged to — and only when the
         task is still open, so a finished one is not made to speak again. */
      const patch = { dueAt: w.due.dueAt, basis: w.due.basis };
      if (row.breached_at && !CLOSED.has(String(row.status))) patch.breachedAt = null;
      db.updateTask(row.id, patch);
    }
  });

  return db.tasksFor(sid);
}

/** Every student's list brought up to date. The sweep's first move. */
function syncAll(db, now) {
  let n = 0;
  (db.allStudents() || []).forEach(st => {
    /* Patch 363: a closed file gets no new tasks; its old ones wait, untouched, for a reopening. */
    if (db.openFile && !db.openFile(st)) return;
    try { syncTasks(db, st, now); n += 1; } catch (e) { /* one bad file is not the sweep */ }
  });
  return n;
}

/**
 * How late a task is, in days. Positive means overdue, 0 means due today,
 * negative means still to come. Closed tasks are never late.
 */
function lateness(row, now) {
  if (!row || !row.due_at || CLOSED.has(String(row.status))) return null;
  /* Patch 336: with the office's SLA clocks off, nothing is late or close. */
  if (!SLASW.isOn()) return null;
  /* Patch 210: a due time (the step clock) is late the moment it passes. */
  if (String(row.due_at).length > 10 && String(row.due_basis) === 'step') {
    const diff = (now ? new Date(now).getTime() : Date.now()) - Date.parse(row.due_at);
    return diff > 0 ? Math.max(1, Math.ceil(diff / 86400000)) : -Math.floor(-diff / 86400000);
  }
  return DAYS.daysPast(String(row.due_at).slice(0, 10), now);
}

/** Owed, and the day it was owed by has gone. Due today is not late. */
function isLate(row, now) {
  const n = lateness(row, now);
  return n != null && n > 0;
}

/**
 * Who owes this task today.
 *
 * A task keeps the counsellor it was given to, so last month's record does not
 * change when a file is handed over. But a task with nobody on it, or one whose
 * person has gone, is owed by whoever holds the file now.
 */
function ownerOf(db, row) {
  if (row && row.owner_id) return Number(row.owner_id);
  try {
    const st = db.studentById(Number(row.student_id));
    return st && st.counsellor_id ? Number(st.counsellor_id) : null;
  } catch (e) { return null; }
}

/**
 * Which phase a student is in, and how they are doing inside it.
 *
 * The phase is the FIRST one that is not finished. Not the furthest thing
 * they have touched: a student who has submitted to one university but never
 * agreed a shortlist is still shortlisting, and saying otherwise would hide
 * the thing that is actually stuck.
 *
 * A phase can hold many tasks — Applying holds one submission per
 * shortlisted university, so a ten-university shortlist is ten tasks — and
 * "Applying" on its own says nothing about whether that is day one or day
 * fifty. So the phase carries its own count, and the screens show it:
 * Applying, 6 of 10 submitted.
 *
 *   key/label   where they are
 *   done/total  how far through THIS phase
 *   since       when they entered it — the last thing finished before it
 *   days        how long they have been sitting in it
 *   late        tasks in this phase past their date
 *   blocking    those tasks, worst first, so "ask about it" has a subject
 *   waiting     true when nothing here is late but nothing is moving either:
 *               everything is open, and has been for a fortnight. This is the
 *               quiet failure — not a breached date, just a file nobody has
 *               touched — and it is the case the office asked to be able to
 *               ask about.
 */
function phaseOf(db, student, now) {
  const T = now ? new Date(now).getTime() : Date.now();
  const st = typeof student === 'object' ? student : db.studentById(Number(student));
  if (!st) return null;
  const base = taskPhaseOf(db, st, T);
  const out = base ? liftByApplications(db, st, base, T) : base;
  /* CNS-01: ONE late count. The header used to say "1 past its date" (the
     current phase's late work), the Tasks tab "7" and the bell "7 tasks
     past" — three numbers for one file. It is now every open task past its
     date, after the derived completions, which is what the tab and the bell
     count too. */
  if (out && !out.finished) {
    out.phaseLate = out.late || 0;
    out.late = lateCount(db, st, T);
    if (out.late) out.waiting = false;
  }
  return out;
}

/*
 * 8 Oct (F3): THE APPLICATIONS SAY WHERE THE FILE IS, TOO.
 *
 * A student with seven applications submitted read "Enrolled — here 40
 * days", because the phase came off the tasks alone and nobody had ticked
 * the welcome call. The tasks still drive it — nothing here closes one — but
 * an application that has been filed is proof the file is at least Applying,
 * and an offer in hand is proof it is at least waiting on offers. The floor
 * only ever lifts: a phase the tasks put further along stays where it is.
 */
function applicationFloor(db, st) {
  let apps = [];
  try { apps = db.getApplications(st.id) || []; } catch (e) { apps = []; }
  /* Only universities still on the list — an application against a row the
     counsellor took off the shortlist is history, not state. */
  let listed = null;
  try { listed = new Set((db.getShortlist(st.id) || []).map(r => String(r.prog_id))); } catch (e) { listed = null; }
  const live = apps.filter(a => !listed || listed.has(String(a.prog_id)));
  const SENT = APPS.STAGES.findIndex(x => x.k === 'sent');
  /* Submitted: the stage says so, or the university has answered — a decision
     is proof of a filing whatever the stage field reads. */
  const submitted = live.filter(a => Number(a.stage || 0) >= SENT || String(a.outcome || ''));
  const offers = live.filter(a => APPS.hadOffer(a.outcome));
  if (!submitted.length) return null;
  const since = submitted.map(a => a.updated_at).filter(Boolean).sort()[0] || '';
  if (offers.length) {
    return { key: 'offers', done: offers.length, total: submitted.length, since,
      since2: offers.map(a => a.updated_at).filter(Boolean).sort()[0] || since };
  }
  return { key: 'applying', done: submitted.length, total: live.length, since };
}

function liftByApplications(db, st, base, T) {
  let floor = null;
  try { floor = applicationFloor(db, st); } catch (e) { floor = null; }
  if (!floor) return base;
  const at = PHASES.find(p => p.key === floor.key);
  if (!at || base.finished || PHASE_AT.get(at.key) <= Number(base.index || 0)) return base;
  /* Round 177 (item 3): THE FLOOR NEVER STEPS OVER MISSING EVIDENCE. An
     application at Submitted with 0 of 10 documents verified lifted the file
     to Applying — and an offer on top put it at Visa on day one. The lift
     only happens when every phase behind the floor has its evidence on the
     file (documents verified, something shortlisted); otherwise the phase
     stays where the evidence is, and says what it is waiting on. */
  let F = null;
  try { F = factsOf(db, st); } catch (e) { F = null; }
  if (F) {
    for (const p of PHASES) {
      if (PHASE_AT.get(p.key) >= PHASE_AT.get(at.key)) break;
      if (evidenceGap(F, p.key)) return base;
    }
  }
  const since = (floor.key === 'offers' ? floor.since2 : floor.since) || floor.since || st.created_at;
  return {
    key: at.key, label: at.label, short: at.short,
    index: PHASE_AT.get(at.key), of: PHASES.length,
    done: floor.done, total: floor.total,
    since, days: DAYS.daysBetweenDays(DAYS.istDay(since), DAYS.istDay(T)) || 0,
    /* Late work from the phases behind is still late — it is carried, so the
       board does not lose it by moving the file on. */
    late: base.late || 0, waiting: false, blocking: base.blocking || [],
    finished: false,
    /* Where this came from, so a screen can say "from the applications"
       rather than imply a task was ticked. */
    from: 'applications',
    taskPhase: base.key,
  };
}

function taskPhaseOf(db, st, T) {
  const rows = effectiveTasks(db, st, null, T).filter(t => String(t.status) !== 'dropped');
  const phaseKey = t => {
    const tpl = TEMPLATES.find(x => x.key === t.task_key);
    if (tpl) return tpl.phase;
    /*
     * EVERYTHING ELSE LANDS HERE, and it must land somewhere.
     *
     * A service bought on its own — a loan, a language course — is not a
     * step on the university journey. Neither is a task an administrator
     * typed by hand, nor one whose template has since been removed. None of
     * them belong to a journey phase, and the first version returned null
     * for them, which was worse than wrong: a row in no phase could never be
     * the phase a student was IN, so "no phase has open work" read as
     * "everything is finished". A student with one open, overdue,
     * hand-written task was reported as Departed, with that very task
     * counted among the finished ones.
     */
    return 'service';
  };

  /* The phases this student actually has, in order. Somebody who bought a
     shortlist has no visa phase, and showing them stuck before one they will
     never reach would be nonsense. */
  const present = PHASES.filter(p => rows.some(t => phaseKey(t) === p.key));
  if (!present.length) {
    return { key: 'enrolled', label: 'Enrolled', index: 0, of: PHASES.length,
      done: 0, total: 0, since: st.created_at,
      /* How long they have been sitting here, like every other phase. Both
         shortcut returns used to answer 0 whatever the date, so a file open
         since January read as arriving today. */
      days: DAYS.daysBetweenDays(DAYS.istDay(st.created_at), DAYS.istDay(T)) || 0,
      late: 0, waiting: false, blocking: [], finished: false };
  }

  /*
   * N17-01 (16 Oct): A PHASE IS FINISHED WHEN ITS TASKS ARE CLOSED *AND* THE
   * FILE SAYS SO. "No open tasks left" alone put a student with no documents,
   * no shortlist, no applications and no visa at "Departed". Each phase now
   * also needs its evidence: the required documents verified, something on
   * the shortlist, an application submitted, an offer in, the visa granted.
   * And Departed needs a granted visa AND a travel date, whatever is ticked.
   */
  let F = null;
  try { F = factsOf(db, st); } catch (e) { F = null; }
  const gapOf = k => (F ? evidenceGap(F, k) : '');
  let at = present.find(p => rows.some(t => phaseKey(t) === p.key && !CLOSED.has(String(t.status)))
    || gapOf(p.key));
  let waitingOn = at ? gapOf(at.key) : '';
  if (!at) {
    const gap = F ? departGap(F) : '';
    if (gap) {
      /* Everything ticked, but no granted visa or no travel date: the file is
         at Visa, whatever the office bought. */
      at = PHASES.find(p => p.key === 'visa');
      waitingOn = gap;
    }
  }
  /* Everything they owe is finished, and the visa and the flight are real. */
  if (!at) {
    const last = rows.map(t => t.done_at).filter(Boolean).sort();
    const since = last[last.length - 1] || st.created_at;
    return { key: 'departed', label: 'Departed', index: PHASES.length - 1, of: PHASES.length,
      done: rows.length, total: rows.length, since,
      days: DAYS.daysBetweenDays(DAYS.istDay(since), DAYS.istDay(T)) || 0,
      late: 0, waiting: false, blocking: [], finished: true, waitingOn: '' };
  }

  const mine = rows.filter(t => phaseKey(t) === at.key);
  const done = mine.filter(t => String(t.status) === 'done');
  const open = mine.filter(t => !CLOSED.has(String(t.status)));
  const late = open.filter(t => isLate(t, T));

  /* Entered this phase when the last thing before it was finished — or, for
     the first phase, when the file opened. */
  const before = rows.filter(t => {
    const k = phaseKey(t);
    return k && PHASE_AT.get(k) < PHASE_AT.get(at.key) && t.done_at;
  }).map(t => t.done_at).sort();
  const since = before[before.length - 1] || st.created_at;
  const days = DAYS.daysBetweenDays(DAYS.istDay(since), DAYS.istDay(T)) || 0;

  return {
    key: at.key, label: at.label, short: at.short,
    index: PHASE_AT.get(at.key), of: PHASES.length,
    done: done.length, total: mine.length,
    since, days, late: late.length,
    /* Two weeks in one phase with nothing finished and nothing yet late is
       the file that quietly stops. It breaches no rule, so nothing chases
       it — which is exactly why it needs naming. */
    waiting: !late.length && !done.length && days >= 14,
    blocking: open
      .map(t => ({ id: t.id, title: t.title, due: t.due_at || '', over: lateness(t, T) }))
      .sort((a, b) => (b.over == null ? -1e9 : b.over) - (a.over == null ? -1e9 : a.over))
      .slice(0, 10),
    finished: false,
    /* What the file itself is still missing for this phase ("3 of 10
       required documents verified", "No application is marked Submitted
       yet") — '' when only tasks are open. */
    waitingOn,
  };
}

/*
 * ======================= WHAT IS ON THE FILE (N17-01 / N17-05) ==========
 *
 * The facts the phase is checked against, read fresh: documents verified,
 * the shortlist, the applications and their outcomes, the visa decision and
 * the travel date. journey.js is required lazily — it requires this file.
 */
const JOURNEY_ = () => require('./journey.js');
const VISA_KEY = sid => 'visa:' + Number(sid);
const VISA_DECISIONS = ['', 'granted', 'refused', 'more'];
const VISA_SAID = {
  granted: 'your visa has been granted',
  refused: 'your visa application was refused. Your counsellor will go through the letter with you and the next step',
  more: 'the consulate has asked for more documents. Your counsellor will tell you exactly what to send',
  '': 'the visa decision has been taken off your file while your counsellor checks it',
};

/** The visa decision and travel date on one file. Never throws. */
function visaOf(db, sid) {
  let v = null;
  try { v = db.content(VISA_KEY(sid)); } catch (e) { v = null; }
  v = v && typeof v === 'object' ? v : {};
  return {
    decision: VISA_DECISIONS.includes(String(v.decision || '')) ? String(v.decision || '') : '',
    decidedAt: String(v.decidedAt || ''), by: String(v.by || ''),
    travelDate: /^\d{4}-\d{2}-\d{2}$/.test(String(v.travelDate || '')) ? String(v.travelDate) : '',
  };
}

/*
 * ============== EXCEPTIONAL APPROVAL ON A DOCUMENTS STEP (patch 286) ======
 *
 * Owner, 24 Nov: "counsellor has the option to move it forward in case a few
 * documents are missing, saying exceptional approval, with some comment —
 * sometimes a few documents may not be needed."
 *
 * The two steps that wait on documents — "Profile completed and documents
 * collected" and "Application documents assembled" — can be closed without
 * every required document, by a named person, with a written reason. It is
 * kept per student and per step: who, when, the comment, and exactly which
 * documents were missing at that moment, so the file never reads as complete
 * when it is not. Reopening the step withdraws it. The visa file has no such
 * door: a consulate does not take a reason in place of a document.
 */
const DOC_EXC_KEY = sid => 'docexception:' + Number(sid);
/* The two steps that wait on DOCUMENTS: their exception records which ones. */
const DOC_EXC_STEPS = ['profile', 'appdocs'];
/* Patch 330 (owner, 27 Nov: "every step needs an exceptional approval").
   Any step that cannot be ticked — because what it needs is not on the file,
   or because it is waiting on an earlier step — can be moved forward with a
   written reason by a named person. For the documents steps the record lists
   the documents that were missing; for every other step, what was stopping it. */
const EXC_ANY = key => !!String(key || '').trim();
const DOC_EXC_MIN = 10;
function docExceptionOf(db, sid) {
  let v = null;
  try { v = db.content(DOC_EXC_KEY(sid)); } catch (e) { v = null; }
  const out = {};
  Object.keys(v && typeof v === 'object' ? v : {}).forEach(k => {
    const x = v && typeof v === 'object' ? v[k] : null;
    if (x && typeof x === 'object' && String(x.note || '').trim()) {
      out[k] = { note: String(x.note), by: String(x.by || ''), byId: Number(x.byId) || 0,
        at: String(x.at || ''), missing: Array.isArray(x.missing) ? x.missing.map(String) : [] };
    }
  });
  return out;
}
/** The required documents this step is short of right now: [{key, name, status}]. */
function docsShortFor(db, sid, key) {
  let R = null;
  try { R = JOURNEY_().readiness(db, sid); } catch (e) { R = null; }
  const docs = (R && R.docs) || [];
  return docs.filter(d => d.status !== 'ok' && (key === 'appdocs' ? APPDOC_KEYS.includes(d.key) : true));
}
/** Returns { status, error?, exception? }. `who` is the signed-in member of staff;
    `stopping` is the sentence saying why the step could not be ticked. */
function setDocException(db, student, key, note, who, stopping) {
  const st = typeof student === 'object' ? student : db.studentById(Number(student));
  if (!st) return { status: 404, error: 'No such student' };
  if (!EXC_ANY(key)) return { status: 422, error: 'Say which step.' };
  const said = String(note == null ? '' : note).replace(/\s+/g, ' ').trim().slice(0, 600);
  if (said.length < DOC_EXC_MIN) {
    return { status: 422, error: 'Write the reason for the exceptional approval (at least ' + DOC_EXC_MIN
      + ' characters) — which documents are not needed, or why the file can move on without them.' };
  }
  const isDocStep = DOC_EXC_STEPS.includes(String(key));
  const short = isDocStep ? docsShortFor(db, st.id, key) : [];
  const stop = String(stopping || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (isDocStep ? !short.length && !stop : !stop) return { status: 409, error: 'Nothing is stopping this step — tick it as usual.' };
  let all = null;
  try { all = db.content(DOC_EXC_KEY(st.id)); } catch (e) { all = null; }
  all = all && typeof all === 'object' ? Object.assign({}, all) : {};
  all[key] = { note: said, by: String((who && who.name) || ''), byId: Number(who && who.id) || 0,
    at: new Date().toISOString(), missing: short.length ? short.map(d => d.name) : [stop] };
  db.setContent(DOC_EXC_KEY(st.id), all, String((who && who.name) || ''));
  return { status: 200, exception: docExceptionOf(db, st.id)[key] };
}
function clearDocException(db, student, key, who) {
  const st = typeof student === 'object' ? student : db.studentById(Number(student));
  if (!st) return false;
  let all = null;
  try { all = db.content(DOC_EXC_KEY(st.id)); } catch (e) { all = null; }
  if (!all || typeof all !== 'object' || !all[key]) return false;
  all = Object.assign({}, all); delete all[key];
  db.setContent(DOC_EXC_KEY(st.id), all, String((who && who.name) || ''));
  return true;
}

function factsOf(db, st) {
  const J = JOURNEY_();
  let docs = { ok: 0, of: 10 }, visaDocs = { ok: 0, of: 6 };
  try { docs = J.readiness(db, st.id); } catch (e) { /* counted as nothing verified */ }
  try { visaDocs = J.visaReadiness(db, st.id); } catch (e) { /* likewise */ }
  let list = [];
  try { list = db.getShortlist(st.id) || []; } catch (e) { list = []; }
  let apps = [];
  try { apps = db.getApplications(st.id) || []; } catch (e) { apps = []; }
  const listed = new Set(list.map(r => String(r.prog_id)));
  const live = apps.filter(a => listed.has(String(a.prog_id)));
  const SENT = APPS.STAGES.findIndex(x => x.k === 'sent');
  const submitted = live.filter(a => Number(a.stage || 0) >= SENT || String(a.outcome || '')).length;
  const offers = live.filter(a => APPS.hadOffer(a.outcome)).length;
  const enrolled = live.filter(a => String(a.outcome || '') === 'enrolled').map(a => {
    const row = list.find(r => String(r.prog_id) === String(a.prog_id)) || {};
    return { progId: String(a.prog_id), university: row.university || '', program: row.program || '' };
  });
  return { docs, visaDocs, listed: list.length, submitted, offers, enrolled, visa: visaOf(db, st.id),
    /* Patch 286: a documents step closed by exceptional approval. */
    docException: docExceptionOf(db, st.id) };
}

/** " — still needed: A (not uploaded), B (in review)" from a readiness count, or ''. */
function docsMissingSaid(R) {
  const SAID = { none: 'not uploaded', wait: 'uploaded, waiting to be checked', rescan: 'sent back for a scanned copy' };
  const miss = ((R && R.docs) || []).filter(d => d.status !== 'ok');
  return miss.length ? ' — still needed: ' + miss.map(d => d.name + ' (' + (SAID[d.status] || 'not accepted yet') + ')').join(', ') : '';
}

/** '' when the file shows this phase is finished; otherwise what is missing. */
function evidenceGap(F, key) {
  switch (key) {
    case 'profile':
      /* Round 177 (item 3): a submitted application used to stand in for the
         documents — so moving a stage to Submitted on a file with 0 of 10
         verified read "Profile and documents: done". The documents are the
         only evidence for this phase. */
      /* Patch 285: and WHICH. "6 of 10 required documents verified" on a file
         where the counsellor had accepted everything on it sent the office
         looking for a document to accept; the four missing had never been
         uploaded (owner, 24 Nov). The banner now names each one and why. */
      /* Patch 286: an exceptional approval stands in for the ones missing. */
      return F.docs.ok >= F.docs.of || (F.docException && F.docException.profile) ? ''
        : F.docs.ok + ' of ' + F.docs.of + ' required documents verified' + docsMissingSaid(F.docs);
    case 'shortlist':
      return F.listed || F.submitted || EXCD(F, 'shortlist') ? '' : 'Nothing is on the shortlist yet';
    case 'applying':
      return F.submitted || EXCD(F, 'submit') ? '' : 'No application is marked Submitted yet';
    case 'offers':
      return F.offers || EXCD(F, 'offer') ? '' : 'No offer recorded yet';
    case 'visa':
      return EXCD(F, 'visadecision') ? '' : visaGap(F.visa);
    default: return '';
  }
}
/* Patch 330: a step moved forward by exceptional approval. */
function EXCD(F, key) { return !!(F && F.docException && F.docException[key]); }
function visaGap(v) {
  if (v.decision === 'granted') return '';
  if (v.decision === 'refused') return 'The visa was refused — the visa steps are open again';
  if (v.decision === 'more') return 'The consulate asked for more documents';
  return 'Waiting for the visa decision';
}
/** Departed needs a granted visa and a travel date. */
function departGap(F) {
  const g = visaGap(F.visa);
  if (g) return g;
  return F.visa.travelDate ? '' : 'No travel date yet';
}

/**
 * Why a task cannot be ticked done yet, or '' when it can. The server refuses
 * with this sentence and the counsellor's screen disables the button with it.
 */
/* Round 177 (item 7): what "Application documents assembled" means on the
   file — the written pieces and the transcripts, in the student's own slots
   (the keys are journey.js REQUIRED's). */
const APPDOC_KEYS = ['sop', 'lor', 'cv', 'degree', 'consol'];

function doneBlock(db, student, t) {
  const st = typeof student === 'object' ? student : db.studentById(Number(student));
  if (!st || !t) return '';
  const key = String(t.task_key || t.key || '');
  const J = JOURNEY_();
  /* Patch 286: approved by exception — the step may be ticked as it stands. */
  if (docExceptionOf(db, st.id)[key]) return '';
  if (key === 'profile') {
    const R = J.readiness(db, st.id);
    if (R.ok < R.of) {
      /* Patch 285: "Accept the rest" read as if the rest were on the file
         waiting to be accepted. Usually they have not been uploaded at all, so
         the sentence names each one and says which it is. */
      const miss = (R.docs || []).filter(d => d.status !== 'ok');
      const none = miss.filter(d => d.status === 'none').length;
      return R.ok + ' of ' + R.of + ' required documents are verified' + docsMissingSaid(R) + '. '
        + (none === miss.length ? 'Ask the student for them, or upload them yourself on Their file → Documents, then accept them'
          : none ? 'Get the missing ones uploaded and accept the rest on Their file → Documents'
          : 'Accept the rest on Their file → Documents')
        + ' before ticking this.';
    }
  }
  /* Round 177 (item 7): the four steps that could be ticked with nothing
     behind them. Each needs the thing it says happened to be on the file. */
  if (key === 'shortlist') {
    let n = 0;
    try { n = (db.getShortlist(st.id) || []).length; } catch (e) { n = 0; }
    if (!n) {
      return 'Nothing is on the shortlist yet. Add at least one programme to the '
        + 'student’s list before ticking this.';
    }
  }
  if (key === 'appdocs') {
    const R = J.readiness(db, st.id);
    const miss = R.docs.filter(d => APPDOC_KEYS.includes(d.key) && d.status !== 'ok');
    if (miss.length) {
      return miss.length + ' of ' + APPDOC_KEYS.length + ' application documents are not '
        + 'verified yet — still to verify: ' + miss.map(d => d.name).join(', ') + '.';
    }
  }
  if (key === 'offer') {
    let apps = [], listed = new Set();
    try { listed = new Set((db.getShortlist(st.id) || []).map(r => String(r.prog_id))); } catch (e) {}
    try { apps = db.getApplications(st.id) || []; } catch (e) { apps = []; }
    if (!apps.some(a => listed.has(String(a.prog_id)) && APPS.hadOffer(a.outcome))) {
      return 'No offer is recorded yet. Record “Offer” on the application (at Decision) '
        + 'under Their file → Universities; this step follows from it.';
    }
  }
  if (key === 'visadocs' || key === 'visa') {
    const V = J.visaReadiness(db, st.id);
    if (V.ok < V.of) {
      const miss = V.docs.filter(d => d.status !== 'ok').map(d => d.name);
      return V.ok + ' of ' + V.of + ' visa documents are verified — still to verify: '
        + miss.join(', ') + '.' + (key === 'visa' ? ' The application cannot be filed before the visa file is complete.' : '');
    }
  }
  if (key === 'visadecision') {
    if (visaOf(db, st.id).decision !== 'granted') {
      return 'Record the decision under “Visa decision” (granted, refused or more documents '
        + 'asked, with the decision letter). This step closes itself when the visa is granted.';
    }
  }
  if (key === 'predeparture') {
    const v = visaOf(db, st.id);
    if (v.decision !== 'granted') return 'Pre-departure comes after a granted visa.';
    if (!v.travelDate) return 'Add the travel date under “Visa decision” first.';
  }
  return '';
}

/**
 * Record the visa decision and/or the travel date.
 *   body: { decision?: ''|'granted'|'refused'|'more', travelDate?: 'YYYY-MM-DD'|'' }
 * Returns { status, error?, visa, changed } — `changed` is true when the
 * decision itself changed (the caller tells the student, once).
 */
function setVisa(db, student, body, who) {
  const st = typeof student === 'object' ? student : db.studentById(Number(student));
  if (!st) return { status: 404, error: 'No such student' };
  const b = body || {};
  const was = visaOf(db, st.id);
  const next = Object.assign({}, was);
  if (b.decision !== undefined) {
    const d = String(b.decision || '');
    if (!VISA_DECISIONS.includes(d)) {
      return { status: 422, error: 'A visa decision is granted, refused or more documents asked.' };
    }
    if (d === 'granted' || d === 'refused') {
      let letter = null;
      /* Patch 177 (item 4): the slot's derived status, not one row's. */
      try { letter = { status: db.docSlotStatus(st.id, 'visa-decision') }; if (letter.status === 'none') letter = null; } catch (e) { letter = null; }
      if (!letter || String(letter.status || '') === 'rescan') {
        return { status: 409, error: 'Upload the visa decision letter (Visa → “Visa decision letter”) '
          + 'before recording a ' + (d === 'granted' ? 'grant' : 'refusal') + '.' };
      }
    }
    next.decision = d;
  }
  if (b.travelDate !== undefined) {
    const t = String(b.travelDate || '').trim();
    if (t && !/^\d{4}-\d{2}-\d{2}$/.test(t)) return { status: 422, error: 'That is not a real date.' };
    if (t && isNaN(Date.parse(t + 'T00:00:00Z'))) return { status: 422, error: 'That is not a real date.' };
    next.travelDate = t;
  }
  const changed = next.decision !== was.decision;
  if (changed) { next.decidedAt = new Date().toISOString(); next.by = String((who && who.name) || ''); }
  db.setContent(VISA_KEY(st.id), next, String((who && who.name) || ''));

  if (changed) {
    try { syncTasks(db, st); } catch (e) { /* the record stands */ }
    const rows = db.tasksFor(st.id) || [];
    const one = k => rows.find(t => String(t.task_key) === k && String(t.status) !== 'dropped');
    const reopen = keys => keys.forEach(k => {
      const t = one(k);
      if (t && String(t.status) !== 'open') db.updateTask(t.id, { status: 'open' });
    });
    const by = who && who.id != null ? Number(who.id) : null;
    if (next.decision === 'granted') {
      const t = one('visadecision');
      if (t && String(t.status) !== 'done') db.updateTask(t.id, { status: 'done', by });
    } else if (next.decision === 'refused') {
      reopen(['visadocs', 'visa', 'visadecision', 'predeparture']);
    } else if (next.decision === 'more') {
      reopen(['visadocs', 'visadecision', 'predeparture']);
    } else {
      reopen(['visadecision', 'predeparture']);
    }
  }
  return { status: 200, visa: visaOf(db, st.id), changed,
    said: changed ? VISA_SAID[next.decision] : '' };
}

/**
 * The book by phase, for the office's funnel.
 *
 * `only` limits it to a set of student ids — a counsellor sees their own
 * caseload shaped the same way, not the whole company's.
 */
function funnel(db, now, only) {
  const counts = new Map(PHASES.map(p => [p.key, { ...p, students: 0, late: 0, waiting: 0 }]));
  (db.allStudents() || []).forEach(st => {
    if (only && !only.has(Number(st.id))) return;
    /* Patch 363: the funnel is open files. */
    if (db.openFile && !db.openFile(st)) return;
    /* Somebody who signed up and bought nothing has no journey to be at a
       point in. Counting them inflated Enrolled with people the office has
       no work for, which is the column most likely to be acted on. */
    let mineRows = [];
    try { mineRows = (db.tasksFor(st.id) || []).filter(t => String(t.status) !== 'dropped'); }
    catch (e) { mineRows = []; }
    if (!mineRows.length) return;
    let ph = null;
    try { ph = phaseOf(db, st, now); } catch (e) { ph = null; }
    if (!ph) return;
    const row = counts.get(ph.key);
    if (!row) return;
    row.students += 1;
    if (ph.late) row.late += 1;
    if (ph.waiting) row.waiting += 1;
  });
  return [...counts.values()];
}

/** One student's progress, in the shape the student's own screen shows. */
function progressOf(db, studentId, now) {
  const rows = effectiveTasks(db, Number(studentId), null, now)
    .filter(r => String(r.status) !== 'dropped');
  const byKey = new Map(TEMPLATES.map((t, i) => [t.key, i]));
  rows.sort((a, b) => (byKey.get(a.task_key) ?? 999) - (byKey.get(b.task_key) ?? 999)
    || String(a.due_at || '').localeCompare(String(b.due_at || '')));
  const done = rows.filter(r => String(r.status) === 'done').length;
  return {
    done, total: rows.length,
    percent: rows.length ? Math.round((done / rows.length) * 100) : 0,
    steps: rows.map(r => ({
      /* "Academic CV & Resume — delivered · To come" read as a contradiction
         (round 30 Sep): the student sees the thing, not the office's verb. */
      title: String(r.title || '').replace(/\s+—\s+delivered$/, ''),
      /* Whether the target day has gone. NOT how late it is and NOT whose
         fault — the student is told the work is running behind, which is
         theirs to know, and nothing about who owes it, which is not. */
      behind: String(r.status) !== 'done' && DAYS.isPast(String(r.due_at || '').slice(0, 10), now),
      /* The student sees three states, not five. 'blocked' reads as in hand,
         because "blocked" to a student means "something is wrong with me". */
      state: String(r.status) === 'done' ? 'done'
        : String(r.status) === 'doing' || String(r.status) === 'blocked' ? 'doing' : 'next',
      /* Their own target date, and nothing about who owes it or whether
         anybody is late: that is the office's business, not theirs. */
      by: r.due_at || '',
      on: String(r.status) === 'done' ? String(r.done_at || '').slice(0, 10) : '',
      /* CNS-01: finished because the applications are past it, not ticked. */
      derived: !!r.derived,
    })),
  };
}

/**
 * What one counsellor actually did, over a window of days.
 *
 * "What have you done since one week, what tasks have you completed." That is
 * a question about a record, not about a person, and asking a person to
 * assemble their own week from memory produces the answer they can most
 * easily defend rather than the one that is true. The office reads it here
 * and then asks the question worth asking.
 *
 * Counted on the work, not on effort: finished, finished late, started,
 * still owed, newly gone past its date, and the files that had anything
 * happen on them at all.
 */
function activityOf(db, staffId, days, now) {
  const T = now ? new Date(now).getTime() : Date.now();
  /* `days` is honoured as given, including 0 — which means today. It used to
     go through `Number(days) || 7`, so somebody asking for today's work was
     handed the week's and had no way to tell. */
  const asked = Number(days);
  const window = Number.isFinite(asked) ? Math.min(3650, Math.max(0, Math.round(asked))) : 7;
  const since = new Date(DAYS.addDays(DAYS.istDay(T), -window) + 'T00:00:00Z').getTime()
    - DAYS.IST_OFFSET;
  const id = Number(staffId);
  const mine = (db.allTasks() || []).filter(t => {
    const owner = ownerOf(db, t);
    return owner != null && Number(owner) === id;
  });

  const inWindow = at => at && new Date(at).getTime() >= since;
  const done = mine.filter(t => String(t.status) === 'done' && inWindow(t.done_at));
  /* Finished on or before the agreed day, IN INDIA. Comparing the raw
     timestamps' first ten characters compares UTC days, so work finished at
     00:30 in the office — 19:00 UTC the previous day — scored as on time
     when it was in fact a day late. It only ever erred in the flattering
     direction, which is the worst way for a scoreboard to be wrong. */
  const onDay = t => (t ? DAYS.istDay(t) : '');
  const finishedOnTime = t => !t.due_at || !t.done_at
    || onDay(t.done_at) <= String(t.due_at).slice(0, 10);
  const onTime = done.filter(finishedOnTime);
  /* CNS-01: work the applications have already overtaken is not owed — but
     it is not credited as "finished" this week either (done counts the
     stored rows above), because nobody did it on this screen. */
  const open = effectiveAll(db, mine, T).filter(t => !CLOSED.has(String(t.status)));
  const late = open.filter(t => isLate(t, T));
  /* Went past its date DURING the window — the ones that slipped on their
     watch this week, as distinct from the backlog they inherited. */
  const slipped = late.filter(t => t.due_at
    && Date.parse(String(t.due_at).slice(0, 10) + 'T00:00:00Z') >= since);
  const started = mine.filter(t => String(t.status) === 'doing');
  const stuck = mine.filter(t => String(t.status) === 'blocked');

  const name = t => {
    const st = db.studentById(Number(t.student_id));
    return (st ? st.name : 'Unknown') + ' — ' + String(t.title || '');
  };
  return {
    days: window,
    students: new Set(mine.map(t => Number(t.student_id))).size,
    finished: done.length,
    finishedOnTime: onTime.length,
    finishedList: done
      .sort((a, b) => String(b.done_at).localeCompare(String(a.done_at)))
      .slice(0, 40)
      .map(t => ({ title: name(t), on: onDay(t.done_at),
        due: t.due_at || '', late: !finishedOnTime(t) })),
    stillOwed: open.length,
    late: late.length,
    slipped: slipped.length,
    inHand: started.length,
    stuck: stuck.length,
    stuckList: stuck.slice(0, 20).map(t => ({ title: name(t), why: t.note || '' })),
    /* The ones to ask about: longest past their date first. */
    worst: late
      .map(t => ({ id: t.id, studentId: t.student_id, title: name(t),
        due: t.due_at, over: lateness(t, T) }))
      .sort((a, b) => b.over - a.over)
      .slice(0, 12),
  };
}

/*
 * THE HELD PICKS, AS ONE TASK (patch 153).
 *
 * When the matcher delivers a package it puts the clear-cut universities on
 * the student's list and HOLDS the ones with a special condition — ranked
 * admission, English cleared only by an MOI letter, an unanswered
 * requirement — for a person to look at. The student is told they will be
 * released within 48 hours, and a promise with no task behind it is the
 * exact kind of promise this file exists to stop the office making.
 *
 * One task per student, not one per university: the counsellor opens the
 * case once and goes down the held rows there. A delivery that runs again
 * (the student saved their profile) updates the count on the open task
 * rather than making a second one. Dated two days out from today — not from
 * the file opening, because the hold happened today.
 *
 * Returns the task row, or null when there is nothing held (and the open
 * task, if any, has been closed).
 */
const HELD_KEY = 'held-review';
function holdReview(db, student, count, now) {
  const st = typeof student === 'object' ? student : db.studentById(Number(student));
  if (!st) return null;
  const T = now ? new Date(now).getTime() : Date.now();
  const open = (db.tasksFor(st.id) || []).find(t => String(t.task_key) === HELD_KEY && !CLOSED.has(String(t.status)));
  const n = Math.max(0, Number(count) || 0);
  if (!n) {
    /* Nothing is held any more — released, dismissed, or re-picked away. */
    if (open) db.updateTask(open.id, { status: 'done' });
    return null;
  }
  const title = 'Review ' + n + ' held programme' + (n === 1 ? '' : 's') + ' for ' + String(st.name || 'the student');
  if (open) {
    if (String(open.title) !== title) db.updateTask(open.id, { title });
    return db.getTask(open.id);
  }
  return db.addTask({
    studentId: st.id, ownerId: st.counsellor_id ? Number(st.counsellor_id) : null,
    key: HELD_KEY, title, progId: '',
    dueAt: plus(new Date(T).toISOString(), 2), basis: 'sla',
    status: 'open', source: 'auto',
  });
}

/*
 * CNS-01 (12 Oct): TASKS THE APPLICATIONS HAVE OVERTAKEN ARE DONE.
 *
 * A student with seven applications filed and two offers in hand had a Tasks
 * tab reading "Not started" on everything — "Welcome call and file opened"
 * 47 days late, "Shortlist confirmed" 35 — because nobody had gone back to
 * tick them. The applications are the evidence those steps happened.
 *
 * DERIVED, NOT WRITTEN. The stored row is left exactly as it is; every reader
 * that counts or shows tasks goes through effectiveTasks(), which reports an
 * overtaken task as done (`derived: true`, `derivedWhy`). So the counsellor's
 * on-time record is not credited with work nobody ticked, and if the
 * application is withdrawn the task is owed again on the next read.
 *
 * What counts as overtaken, once at least one application on a programme
 * still on the list is submitted (stage "sent" or a decision recorded):
 *   - every step in a phase before Applying (welcome, profile, shortlist,
 *     SOP, LOR), and "Application documents assembled";
 *   - "Application submitted — <that programme>", for each programme whose
 *     own application is submitted (the others stay owed);
 *   - "Offer letter received", once an offer is in.
 * Visa work, bought services and hand-written tasks are never derived.
 */
const DERIVED_WHY = 'Done because the applications are past this stage';

function evidenceOf(db, st) {
  let apps = [];
  try { apps = db.getApplications(st.id) || []; } catch (e) { apps = []; }
  let listed = null;
  try { listed = new Set((db.getShortlist(st.id) || []).map(r => String(r.prog_id))); } catch (e) { listed = null; }
  const live = apps.filter(a => !listed || listed.has(String(a.prog_id)));
  const SENT = APPS.STAGES.findIndex(x => x.k === 'sent');
  const sent = new Map();
  live.forEach(a => {
    if (Number(a.stage || 0) >= SENT || String(a.outcome || '')) sent.set(String(a.prog_id), String(a.updated_at || ''));
  });
  const offers = live.filter(a => APPS.hadOffer(a.outcome));
  return {
    sent, offers: offers.length,
    firstSent: [...sent.values()].filter(Boolean).sort()[0] || '',
    firstOffer: offers.map(a => String(a.updated_at || '')).filter(Boolean).sort()[0] || '',
  };
}

/** One student's task rows as every screen should count them. `rows`
    defaults to the stored list; pass the rows you already have to avoid a
    second read. Returns copies — the stored rows are never touched. */
function effectiveTasks(db, student, rows, now) {
  const st = typeof student === 'object' ? student : db.studentById(Number(student));
  if (!st) return rows || [];
  const list = rows || db.tasksFor(Number(st.id)) || [];
  let ev;
  try { ev = evidenceOf(db, st); } catch (e) { return list; }
  if (!ev.sent.size) return list;
  const applyingAt = PHASE_AT.get('applying');
  /* Round 177 (item 3): the furthest stage the applications have reached,
     for the sentence on a step they have overtaken but the file has not. */
  let stageSaid = '';
  try {
    let apps = db.getApplications(st.id) || [];
    const top = apps.reduce((m, a) => Math.max(m, Number(a.stage || 0)), 0);
    stageSaid = (APPS.STAGES[top] || {}).n || 'Submitted';
    if (apps.some(a => APPS.hadOffer(a.outcome))) stageSaid = 'Offer';
  } catch (e) { stageSaid = 'Submitted'; }
  const cache = {};
  return list.map(r => {
    if (CLOSED.has(String(r.status))) return r;
    const tpl = TEMPLATES.find(x => x.key === r.task_key);
    if (!tpl) return r;
    let at;
    if (tpl.per === 'uni') {
      if (!ev.sent.has(String(r.prog_id))) return r;
      at = ev.sent.get(String(r.prog_id)) || ev.firstSent;
    } else if (tpl.key === 'offer') {
      if (!ev.offers) return r;
      at = ev.firstOffer || ev.firstSent;
    } else if (PHASE_AT.get(tpl.phase) < applyingAt || tpl.key === 'appdocs') {
      at = ev.firstSent;
    } else return r;
    /* Round 177 (item 3): A DERIVED "DONE" PASSES THE SAME LOCK AS A TICK.
       An application moved to stage 3 marked "Profile completed and
       documents collected" done with 0 of 10 documents verified, "Offer
       letter received" done at stage 4 with no offer, and the SOP and LOR
       steps finished with nothing in their slots. The applications are
       evidence that the step was PASSED, not that it was done: where the
       file cannot back it up the task stays open and says so. */
    let why = '';
    try { why = derivedBlock(db, st, r, cache); } catch (e) { why = ''; }
    if (why) {
      return Object.assign({}, r, {
        waitingOn: 'Applications are at ' + stageSaid + ' but ' + why,
      });
    }
    return Object.assign({}, r, {
      status: 'done', done_at: r.done_at || at || r.updated_at || r.created_at,
      derived: true, derivedWhy: DERIVED_WHY, storedStatus: r.status,
    });
  });
}

/* Why the applications cannot stand in for this step: the tick's own lock,
   and for the two written pieces (which have no tick lock — the office
   approves them by hand) the finished document in its slot. The sentence is
   written to follow "Applications are at Submitted but …". */
function derivedBlock(db, st, r, cache) {
  const key = String(r.task_key || '');
  const J = JOURNEY_();
  const c = cache || {};
  const readiness = () => (c.R = c.R || J.readiness(db, st.id));
  if (docExceptionOf(db, st.id)[key]) return '';
  if (key === 'profile') {
    const R = readiness();
    if (R.ok < R.of) return (R.of - R.ok) + ' of ' + R.of + ' required documents are still missing';
  }
  if (key === 'appdocs') {
    const R = readiness();
    const miss = R.docs.filter(d => APPDOC_KEYS.includes(d.key) && d.status !== 'ok');
    if (miss.length) return miss.length + ' application document' + (miss.length === 1 ? ' is' : 's are') + ' still missing: ' + miss.map(d => d.name).join(', ');
  }
  if (key === 'sop' || key === 'lor') {
    const R = readiness();
    const d = R.docs.find(x => x.key === key);
    if (!d || d.status !== 'ok') return 'the ' + (d ? d.name : key) + ' is not on the file yet';
  }
  const lock = doneBlock(db, st, r);
  if (lock) return lock.charAt(0).toLowerCase() + lock.slice(1);
  return '';
}

/** effectiveTasks over rows from many students (the board, the sweep). */
function effectiveAll(db, rows, now) {
  const by = new Map();
  (rows || []).forEach(r => {
    const k = Number(r.student_id);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  });
  const fixed = new Map();
  by.forEach((list, sid) => {
    let out = list;
    try { out = effectiveTasks(db, sid, list, now); } catch (e) { out = list; }
    out.forEach(r => fixed.set(Number(r.id), r));
  });
  return (rows || []).map(r => fixed.get(Number(r.id)) || r);
}

/** THE late count for a file: open tasks past their date, after the
    derived completions. Header, Tasks tab and the bell all read this. */
function lateCount(db, student, now) {
  const T = now ? new Date(now).getTime() : Date.now();
  const st = typeof student === 'object' ? student : db.studentById(Number(student));
  const rows = effectiveTasks(db, student, null, T);
  /* Round 178: a step that cannot start yet (lockedIds) is not late work —
     the header, the Tasks badge, the bell and the board all agree on that. */
  let locked = new Set();
  try { locked = st ? lockedIds(db, st, rows) : locked; } catch (e) { locked = new Set(); }
  return rows.filter(t => isLate(t, T) && !locked.has(Number(t.id))).length;
}

/**
 * Round 178: the ids of the open steps on this file that cannot start yet —
 * an earlier stage has to happen first (UNLOCK below). `rows` are the
 * effective rows (effectiveTasks). Never late, never current, never counted
 * as open work.
 */
function lockedIds(db, st, rows) {
  const list = (rows || []).filter(t => String(t.status) !== 'dropped');
  const out = new Set();
  if (!list.some(t => UNLOCK[String(t.task_key)] && String(t.status) !== 'done')) return out;
  const F = factsOf(db, st);
  let stages = new Set(), bought = new Map();
  try { stages = ALERTS.stagesFor(db, st); } catch (e) { /* none */ }
  try { bought = servicesBought(db, st); } catch (e) { /* none */ }
  F.visaOnly = bought.has('visa') && !stages.has('apply');
  const doneKey = k => {
    const r = list.filter(t => String(t.task_key) === k);
    return r.length ? r.every(t => String(t.status) === 'done') : undefined;
  };
  list.forEach(t => {
    const rule = UNLOCK[String(t.task_key)];
    if (rule && String(t.status) !== 'done' && rule(F, doneKey)) out.add(Number(t.id));
  });
  return out;
}

/**
 * CNS-01 / STU-02: one student's progress in one shape, for any screen.
 *
 *   TASKS.progress(db, student, now?) → {
 *     stage:     { key, label, short }   where the file is (phaseOf, lifted by
 *                                        the applications),
 *     stepIndex: 0-based index of that stage in `steps`,
 *     steps:     [{ key, label, short, state: 'done'|'current'|'next' }],
 *     done, total   tasks finished / owed (dropped excluded, derived counted done),
 *     late:      the one late count (lateCount),
 *     tasks:     progressOf(...).steps — the task list in the student's shape,
 *     finished:  true when everything is done
 *   }
 * `student` is a row or an id. Never throws for a missing student: null.
 */
function progress(db, student, now) {
  const T = now ? new Date(now).getTime() : Date.now();
  const st = typeof student === 'object' ? student : db.studentById(Number(student));
  if (!st) return null;
  const ph = phaseOf(db, st, T) || { key: 'enrolled', label: 'Enrolled', index: 0 };
  const p = progressOf(db, st.id, T);
  const at = Number.isFinite(Number(ph.index)) ? Number(ph.index) : (PHASE_AT.get(ph.key) || 0);
  return {
    stage: { key: ph.key, label: ph.label, short: ph.short || ph.label },
    stepIndex: at,
    steps: PHASES.map((x, i) => ({ key: x.key, label: x.label, short: x.short,
      state: ph.finished || i < at ? 'done' : i === at ? 'current' : 'next' })),
    done: p.done, total: p.total,
    late: ph.finished ? 0 : lateCount(db, st, T),
    tasks: p.steps,
    finished: !!ph.finished,
  };
}

/*
 * ===================== ONE STUDENT'S STEPS AS A TIMELINE (round 178) =====
 *
 * BUG-087 / 088 / 089 / 090 / 091 (30 Oct "Status and History" review). The
 * office board listed every remaining step for every student — 27 rows for
 * one counsellor's three students, "Offer letter received", "Visa decision"
 * and "Pre-departure" shown as open work on files with no application at all.
 * What a person needs is ONE line per student: the step that needs doing now,
 * its date, how far through the file is, and — on request — the whole
 * timeline: what was done, when and by whom (or that the applications ticked
 * it), the step in hand, and what is still to come with the reason it cannot
 * start yet.
 *
 * Two different "not yet"s, kept apart on purpose:
 *   lockReason   the step is not work yet — an earlier stage has to happen
 *                first ("Unlocks after the offer letter is recorded"). It is
 *                upcoming in the timeline, never current, never overdue.
 *   block        the step IS the work now, but cannot be ticked until the
 *                file backs it (doneBlock: "3 of 10 required documents are
 *                verified …"). Shown as text under the step (BUG-090).
 *
 * Step states:  done · current (the one to do now; `overdue` says if it is
 * late) · overdue (another open step past its date) · upcoming (open, not
 * late, not the one in hand) · locked (lockReason).
 */
const UNLOCK = {
  offer: F => (F.submitted ? '' : 'Unlocks after an application is submitted'),
  visadocs: F => (F.offers || F.visaOnly ? '' : 'Unlocks after the offer letter is recorded'),
  visa: (F, done) => (!(F.offers || F.visaOnly) ? 'Unlocks after the offer letter is recorded'
    : done('visadocs') === false ? 'Unlocks after the visa documents are ready' : ''),
  visadecision: (F, done) => (!(F.offers || F.visaOnly) ? 'Unlocks after the offer letter is recorded'
    : done('visa') === false ? 'Unlocks after the visa application is filed' : ''),
  predeparture: F => (!(F.offers || F.visaOnly) ? 'Unlocks after the offer letter is recorded'
    : F.visa.decision === 'granted' ? '' : 'Unlocks after the visa is granted'),
};

const ORDER_AT = new Map(TEMPLATES.map(t => [t.key, t.order]));

/** Patch 330: why a step is still locked behind an earlier one, or ''. */
function lockReasonOf(db, student, t) {
  const st = typeof student === 'object' ? student : db.studentById(Number(student));
  if (!st || !t) return '';
  let tl = null;
  try { tl = timeline(db, st); } catch (e) { tl = null; }
  const hit = tl && (tl.steps || []).find(x => Number(x.id) === Number(t.id));
  return hit ? String(hit.lockReason || '') : '';
}

function timeline(db, student, now, effRows) {
  const T = now ? new Date(now).getTime() : Date.now();
  const st = typeof student === 'object' ? student : db.studentById(Number(student));
  if (!st) return null;
  let rows = effRows;
  if (!rows) { try { rows = effectiveTasks(db, st, null, T); } catch (e) { rows = db.tasksFor(st.id) || []; } }
  rows = (rows || []).filter(t => String(t.status) !== 'dropped');
  let F = null;
  try { F = factsOf(db, st); } catch (e) { F = null; }
  if (F) {
    /* Somebody who bought the visa service and nothing on the application
       side has their offer from elsewhere: their visa work is not waiting on
       an offer we will never record. */
    let stages = new Set(), bought = new Map();
    try { stages = ALERTS.stagesFor(db, st); } catch (e) { /* none */ }
    try { bought = servicesBought(db, st); } catch (e) { /* none */ }
    F.visaOnly = bought.has('visa') && !stages.has('apply');
  }
  /* true / false for a step on this file, undefined when it is not on it. */
  const doneKey = k => {
    const r = rows.filter(t => String(t.task_key) === k);
    return r.length ? r.every(t => String(t.status) === 'done') : undefined;
  };
  const name = id => { if (!id) return ''; try { return (db.studentById(Number(id)) || {}).name || ''; } catch (e) { return ''; } };
  const phaseLabel = k => {
    const tpl = TEMPLATES.find(x => x.key === k);
    const p = PHASES.find(x => x.key === (tpl ? tpl.phase : 'service'));
    return p ? p.label : '';
  };
  const sorted = rows.slice().sort((a, b) =>
    (ORDER_AT.has(a.task_key) ? ORDER_AT.get(a.task_key) : 500) - (ORDER_AT.has(b.task_key) ? ORDER_AT.get(b.task_key) : 500)
    || String(a.due_at || '9999').localeCompare(String(b.due_at || '9999'))
    || Number(a.id) - Number(b.id));

  let EXC = {};
  try { EXC = docExceptionOf(db, st.id); } catch (e) { EXC = {}; }
  /* Patch 330: a step moved forward by exception opens what waits on it —
     an offer approved by exception unlocks the visa steps, a visa decision
     approved by exception unlocks pre-departure. */
  if (F) {
    if (EXC.submit && !F.submitted) F.submitted = 1;
    if (EXC.offer && !F.offers) F.offers = 1;
    if (EXC.visadecision && F.visa && F.visa.decision !== 'granted') F.visa = Object.assign({}, F.visa, { decision: 'granted', byException: true });
  }
  const steps = sorted.map(t => {
    const isDone = String(t.status) === 'done';
    const rule = UNLOCK[String(t.task_key)];
    const lockReason = !isDone && F && rule ? rule(F, doneKey) : '';
    const over = isDone ? null : lateness(t, T);
    let block = '';
    if (!isDone && !lockReason) { try { block = doneBlock(db, st, t); } catch (e) { block = ''; } }
    const owner = ownerOf(db, t);
    return {
      id: t.id, key: t.task_key, title: String(t.title || ''), phase: phaseLabel(t.task_key),
      status: String(t.status), note: t.note || '',
      state: isDone ? 'done' : lockReason ? 'locked' : (over != null && over > 0) ? 'overdue' : 'upcoming',
      current: false, overdue: !isDone && !lockReason && over != null && over > 0,
      due: t.due_at ? (String(t.due_basis) === 'step' ? String(t.due_at) : String(t.due_at).slice(0, 10)) : '', basis: t.due_basis || '',
      over: lockReason ? null : over,
      doneAt: isDone && t.done_at ? DAYS.istDay(t.done_at) : '',
      doneBy: isDone && !t.derived ? name(t.done_by) : '',
      derived: !!t.derived, derivedWhy: t.derivedWhy || '',
      lockReason, block, waitingOn: t.waitingOn || '',
      /* Patch 286: this step can be closed by exceptional approval (it waits
         on documents), and the approval it was closed with, if any. */
      canException: !isDone && !!(block || lockReason),
      exception: EXC[String(t.task_key)] || null,
      ownerId: owner, owner: name(owner),
    };
  });

  /* The step that needs doing now: the most overdue; else the one due
     soonest; else the first open one on the journey. Never a locked one. */
  const live = steps.filter(x => x.state === 'overdue' || x.state === 'upcoming');
  let cur = null;
  const late = live.filter(x => x.overdue).sort((a, b) => b.over - a.over);
  if (late.length) cur = late[0];
  else {
    const dated = live.filter(x => x.due).sort((a, b) => a.due.localeCompare(b.due));
    cur = dated[0] || live[0] || null;
  }
  if (cur) { cur.current = true; cur.state = 'current'; }

  const done = steps.filter(x => x.state === 'done');
  const latestDone = done.slice().sort((a, b) => String(b.doneAt).localeCompare(String(a.doneAt)))[0] || null;
  const nextLocked = steps.find(x => x.state === 'locked') || null;
  /*
   * What this file needs, as one word, for the board's filters:
   *   overdue    the step in hand is past its date
   *   now        due within a week (or today), or somebody marked it stuck
   *   upcoming   later, undated, or nothing can start until something else
   *              happens
   *   finished   every step done
   */
  let need;
  if (!steps.some(x => x.state !== 'done')) need = 'finished';
  else if (cur && cur.overdue) need = 'overdue';
  else if (cur && ((cur.over != null && cur.over >= -7) || cur.status === 'blocked')) need = 'now';
  else need = 'upcoming';
  return {
    need, current: cur, latestDone, nextLocked,
    progress: { done: done.length, total: steps.length },
    overdue: steps.filter(x => x.overdue).length,
    open: live.length,
    steps,
  };
}

module.exports = {
  timeline, lockedIds,
  effectiveTasks, effectiveAll, lateCount, progress, DERIVED_WHY,
  TEMPLATES, STATUSES, CLOSED,
  PHASES, rules, saveRules, ruleSettings, serviceSlaOf, syncTasks, syncAll,
  lateness, isLate, ownerOf,
  progressOf, activityOf, phaseOf, funnel,
  nextDeadline, fileDeadline, dueFor,
  holdReview, HELD_KEY,
  /* N17-01 / N17-05 */
  visaOf, setVisa, doneBlock, factsOf, VISA_DECISIONS,
  /* Patch 286 */
  docExceptionOf, setDocException, clearDocException, docsShortFor, DOC_EXC_STEPS, EXC_ANY, lockReasonOf,
};
