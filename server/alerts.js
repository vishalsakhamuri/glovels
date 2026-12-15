'use strict';
/**
 * What needs doing, and who it needs doing by.
 *
 * Four things go wrong quietly in this business, and every one of them was
 * invisible until somebody complained:
 *
 *   a deadline arrives     An application deadline is a date on a university's
 *                          website. Nothing on this site knew it was coming,
 *                          so the first anyone heard about a missed intake was
 *                          the student asking why.
 *
 *   a counsellor goes quiet  A student writes, and nobody answers. There was no
 *                          number anywhere that said how long they had been
 *                          waiting, so the only way to find out was to be told.
 *
 *   a profile stays empty  Half a profile blocks the application and the visa.
 *                          The student is not being obstructive; nobody has
 *                          said which four boxes are missing.
 *
 *   a lead goes cold       Somebody said "call me Tuesday" and Tuesday went
 *                          past.
 *
 * Every alert has the same shape, so one panel can show all of them and one
 * email can list them:
 *
 *   kind      what sort of thing it is
 *   urgency   'now' | 'soon' | 'watch' — decided here, once, so the screen and
 *             the email cannot disagree about what is urgent
 *   title     one line, readable on its own in a notification
 *   detail    the sentence under it
 *   who       the staff id it is for, or null for "anybody"
 *   subject   {studentId} or {leadId}, so a screen can open the thing
 *   at        when it became true, or the date it is about
 *
 * Computed on read rather than stored. An alert is a fact about the data —
 * "this deadline is in six days" — and a stored copy of a fact is a copy that
 * goes stale the moment somebody uploads the document.
 */

const DAY = 864e5;
const PLANS = require('./plans.js');
const DAYS = require('./days.js');
const SLASW = require('./slaswitch.js');   // patch 336: the office's SLA switch
const { slotStatus } = require('./store.js');

const iso = d => new Date(d).toISOString();
const inr = paise => '₹' + Number(Math.round((paise || 0) / 100)).toLocaleString('en-IN');
/* Calendar days in Hyderabad, not a rounded difference in milliseconds.
   Five things on the watchlist are counted with this — how long somebody has
   been waiting for a counsellor, how late an installment is, how old an
   untouched lead is — and every one of them could be a day out either side
   of IST midnight, which is the middle of the evening in UTC. days.js is
   where this application decides what day it is; this file now asks it. */
const daysBetween = (a, b) => DAYS.daysBetweenDays(DAYS.istDay(b), DAYS.istDay(a));
/* CNS-05: dates in an alert read "26 Aug 2026", never "2026-08-26". */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const humanDay = v => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
  return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1] : String(v || '');
};
/* CNS-05: one person, however many enquiry rows — the last ten digits of the
   phone, else the email. */
const personKey = e => {
  const d = String(e.phone || '').replace(/\D/g, '').slice(-10);
  if (d.length === 10) return 'p:' + d;
  const m = String(e.email || '').trim().toLowerCase();
  return m ? 'e:' + m : 'id:' + e.id;
};

/* What a student has to have. Kept in step with the profile screen's own
   section list and the documents screen's — both are authored as data there,
   and this is the third reader of the same truth. A field that is optional
   depending on an answer is not counted as missing. */
/*
 * WHAT IS ACTUALLY REQUIRED DEPENDS ON WHAT THEY BOUGHT.
 *
 * "These are not mandatory for everyone. They are only mandatory for students
 *  where applications are filed and the visa process is selected in the
 *  package. For other services these are not mandatory — whatever is required
 *  to complete the service, they need to fill it."
 *
 * This list used to be flat, and every one of the twenty-seven items was
 * demanded of everybody. Somebody who paid ₹99 for three university names, or
 * ₹599 for an SOP rewrite, signed in to "your file is 0% complete" and a
 * demand for their Class 10 marksheet and their financial documents. Neither
 * has anything to do with what they bought, and being told a purchase is 0%
 * complete when it is finished and delivered is simply wrong.
 *
 * So every requirement carries the stage that needs it:
 *
 *   always  we cannot contact them or address them without it
 *   match   the matcher reads it to pick universities
 *   apply   a university's application form asks for it
 *   visa    a consulate asks for it
 *
 * and a student is asked only for the stages their orders have actually
 * reached. A ₹99 buyer is asked for four things. Somebody on Boarding Pass,
 * which files applications and runs the visa, is asked for all of it — and for
 * them the old wording is exactly right.
 */
const PROFILE_MUST = [
  ['fullName', 'full name', ['always']],
  ['phone', 'mobile number', ['always']],
  /* The four the matcher reads. `usable()` in matches.js is the other reader
     of this same truth. */
  ['g_level', 'what they want to study', ['match', 'write', 'apply']],
  ['g_country', 'where', ['match', 'write', 'apply']],
  ['d_cgpa', 'degree CGPA', ['match', 'write', 'apply']],
  ['g_intake', 'which intake', ['match', 'apply']],
  /* What somebody writing an SOP, an LOR or a CV needs to know about them —
     and nothing beyond it. A ₹599 SOP rewrite does not need a Class 10
     marksheet, and asking for one is how a finished purchase reads as 0%. */
  ['d_uni', 'degree university', ['write', 'apply']],
  ['d_course', 'degree course', ['write', 'apply']],
  ['d_year', 'degree year', ['write', 'apply']],
  /* Everything a university's application form asks for on top of that. */
  ['dob', 'date of birth', ['apply']],
  ['city', 'city', ['apply']],
  ['x_board', 'Class 10 board', ['apply']],
  ['x_year', 'Class 10 year', ['apply']],
  ['x_score', 'Class 10 score', ['apply']],
  ['xii_board', 'Class 12 board', ['apply']],
  ['xii_year', 'Class 12 year', ['apply']],
  ['xii_score', 'Class 12 score', ['apply']],
  /* And what a consulate asks for. */
  ['p_has', 'whether they have a passport', ['visa']],
];

const DOCS_MUST = [
  ['x', 'Class 10 marksheet', ['apply']],
  ['xii', 'Class 12 marksheet', ['apply']],
  ['degree', 'Semester-wise marksheets', ['apply']],
  /* Not the same document as the marksheets above, and asked for alongside
     them by most universities abroad. A student who sends eight semester
     sheets and no consolidated card has an application that stops. */
  ['consol', 'Consolidated grade card', ['apply']],
  ['english', 'English test scorecard', ['apply']],
  /* Never asked of somebody who is BUYING one of these. The CV service writes
     the CV; demanding they upload a CV first is the screen not knowing what
     was sold. Applications need them, so an application customer is asked. */
  ['cv', 'Academic CV', ['apply']],
  ['sop', 'Statement of Purpose', ['apply']],
  ['lor', 'Letters of Recommendation', ['apply']],
  ['passport', 'Passport', ['visa']],
  ['finance', 'Financial documents', ['visa']],
];

/* Which stages this student's orders have reached. Always at least `always`,
   because a name and a number are needed whatever was bought. */
const STAGES = ['always', 'match', 'write', 'apply', 'visa'];

function stagesFor(db, student) {
  const on = new Set(['always']);
  if (!db || !student) return on;
  let orders = [];
  try { orders = db.ordersFor(student.id) || []; } catch (e) { orders = []; }
  orders.forEach(o => {
    if (!EARNED_STATES.has(String(o.status))) return;
    /* Anything that shortlists universities needs the matcher's six. */
    if (Number(o.public_unis || 0) > 0) on.add('match');
    let items = [];
    try { items = JSON.parse(o.items || '[]') || []; } catch (e) { items = []; }
    const ids = items.map(x => String(x.id || ''));
    if (ids.some(id => /first-three|shortlist-ten|scholar/.test(id))) on.add('match');
    /* And the two stages that are the whole reason this list is long. Read off
       the order's own package, so a package the office renames still behaves. */
    const pkg = String(o.package_id || o.package || '');
    if (/offer|boarding/i.test(pkg)) { on.add('match'); on.add('apply'); }
    if (/boarding/i.test(pkg)) on.add('visa');
    if (ids.some(id => /^visa$/.test(id))) on.add('visa');
    /* Writing services need to know who they are writing about, not what a
       consulate wants. */
    if (ids.some(id => /^(sop|lor|cv|reeval|interview|career|profile)$/.test(id))) on.add('write');
  });
  return on;
}

/* `paid`, `owing` and `part` are money in or money agreed. `awaiting` is a
   gateway mid-collection and has confirmed nothing. Kept in step with EARNED
   in api.js, which is the other reader of this rule. */
const EARNED_STATES = new Set(['paid', 'owing', 'part']);

/* Kept here rather than imported from tasks.js, which imports this file: the
   two would form a cycle and one of them would get a half-built module. Same
   two words, in step with tasks.CLOSED. */
const TASK_CLOSED = new Set(['done', 'dropped']);

const wanted = (list, stages) => list.filter(([, , need]) => {
  const on = Array.isArray(need) ? need : [need || 'always'];
  return on.some(x => x === 'always' || stages.has(x));
});

function missingFrom(profile, stages) {
  const p = profile || {};
  const want = stages ? wanted(PROFILE_MUST, stages) : PROFILE_MUST;
  return want.filter(([k]) => !String(p[k] == null ? '' : p[k]).trim())
    .map(([, label]) => label);
}

function missingDocs(docs, stages) {
  /* A document sent back for a new copy is not a document we have.
     This was presence alone, so the one file being chased was counted as
     arrived and dropped off the "what is still needed" list — the only list
     where the student would have looked for it. */
  /* Patch 177 (item 4): judged per SLOT (store.slotStatus) — a file in
     review or accepted counts as having it; a slot whose files were all
     queried does not. */
  const by = {};
  (docs || []).forEach(d => { const k = String(d.doc_key || d.key); (by[k] || (by[k] = [])).push(d); });
  const have = new Set(Object.keys(by).filter(k => slotStatus(by[k]) !== 'rescan'));
  const want = stages ? wanted(DOCS_MUST, stages) : DOCS_MUST;
  return want.filter(([k]) => !have.has(k)).map(([, label]) => label);
}

/**
 * How long a student has been waiting for a reply.
 *
 * The last message being theirs is the whole test. A conversation where the
 * counsellor spoke last is not waiting on anybody, whatever its age.
 */
function waitingSince(msgs) {
  if (!msgs || !msgs.length) return null;
  const last = msgs[msgs.length - 1];
  if (String(last.sender) !== 'me') return null;      // 'me' is the student
  return last.created_at;
}

/**
 * Everything, for everybody. Filtered per person by the caller.
 *
 * `now` is passed in rather than read, so a test can ask what this looks like
 * next Tuesday without waiting until Tuesday.
 */
/* Patch 168: what the package still owes, worked out by the API (it owns the
   entitlement and the matcher) and handed in here, so the bell can say
   "2 of 10 places open on Priya's package" without this module re-reading
   orders. `places(student)` → [{kind, count, got, held, open, package}] or
   null when nothing was bought / the profile cannot be matched yet. */
let hooks = {};
function configure(h) { hooks = Object.assign({}, hooks, h || {}); }

function all(db, now) {
  const T = now ? new Date(now).getTime() : Date.now();
  const out = [];
  const add = a => out.push(a);

  const students = db.allStudents();
  const byId = new Map(students.map(s => [Number(s.id), s]));

  /* Patch 363: a CLOSED file (completed or left) is chased for nothing —
     no documents, deadlines, tasks, silence or unread messages. Reopening
     brings every one of them back. */
  const isOpenFile = st => (db.openFile ? db.openFile(st) : String(st.status || 'active') === 'active');
  for (const st of students) {
    if (!isOpenFile(st)) continue;
    /* Patch 172 (15 Oct, item 10): a file held by a closed or test account is
       nobody's — it raises the unassigned alert rather than going quiet. */
    const live0 = db.liveCounsellorOf ? db.liveCounsellorOf(st) : (st.counsellor_id ? { id: st.counsellor_id } : null);
    const owner = live0 ? Number(live0.id) : null;

    /* N17-08 (16 Oct): A FILE THAT HAS GOT THERE IS NOT CHASED. A student
       marked enrolled and Departed still had "closes in 16 days", three "no
       longer offered" and "file is 4 item(s) short" in the bell. Enrolled at
       a programme still on the list → no deadline, withdrawn, file-short or
       places alerts; journey finished → no task or unassigned ones either.
       A message waiting for a reply and money owed are still raised.
       Required here, not at the top: tasks.js requires this file. Finished
       needs a granted visa and a travel date, so phaseOf runs only then. */
    let enrolledFile = false, finishedFile = false;
    try {
      const listed = new Set((db.getShortlist(st.id) || []).map(r => String(r.prog_id)));
      enrolledFile = (db.getApplications(st.id) || [])
        .some(a => String(a.outcome || '') === 'enrolled' && listed.has(String(a.prog_id)));
      const TASKS_ = require('./tasks.js');
      const v = TASKS_.visaOf(db, st.id);
      if (v.decision === 'granted' && v.travelDate) finishedFile = !!(TASKS_.phaseOf(db, st, T) || {}).finished;
    } catch (e) { enrolledFile = false; finishedFile = false; }
    const quiet = enrolledFile || finishedFile;

    /* ---- places on a bought package the machine could not fill ----
       Vishal, 11 Oct: "show what we have; the remaining the counsellor will
       assign". The student is told the places stay open; this is the other
       half — the counsellor is told to fill them, and told about the picks
       held for her confirmation. */
    if (!quiet && typeof hooks.places === 'function') {
      let parts = null;
      try { parts = hooks.places(st); } catch (e) { parts = null; }
      (parts || []).forEach(part => {
        if (!part || (!part.open && !part.held)) return;
        const bits = [];
        if (part.open) bits.push(part.open + ' of ' + part.count + ' place(s) open — only ' + part.got
          + (part.held ? ' + ' + part.held + ' held' : '') + ' fit from the catalogue; pick the rest with them');
        if (part.held) bits.push(part.held + ' pick(s) held for your confirmation');
        add({
          kind: 'places', urgency: part.open ? 'soon' : 'watch', who: owner,
          title: st.name + '’s ' + (part.package || (part.kind + ' package')) + ': '
            + (part.open ? part.open + ' place(s) to fill' : part.held + ' held pick(s) to confirm'),
          detail: bits.join(' · '),
          subject: { studentId: st.id }, at: st.created_at,
        });
      });
    }

    /* ---- nobody is looking after them ---- */
    if (!owner && !finishedFile) {
      add({
        kind: 'unassigned', urgency: 'soon', who: null,
        title: st.name + ' has no counsellor',
        detail: 'They signed up ' + daysBetween(T, st.created_at) + ' day(s) ago and nobody '
          + 'has been given their file. Assign somebody on the Organisation screen.',
        subject: { studentId: st.id }, at: st.created_at,
      });
    }

    /* ---- a deadline is coming ---- */
    const apps = {};
    db.getApplications(st.id).forEach(a => { apps[String(a.prog_id)] = a; });
    for (const row of db.getShortlist(st.id)) {
      let intakes = [];
      try { intakes = JSON.parse(row.intakes || '[]'); } catch (e) { intakes = []; }
      const app = apps[String(row.prog_id)] || { stage: 0, outcome: '' };
      /* Round 30 Sep (issue 19): a programme the office has taken off the
         site, still on a student's list with nothing applied. The counsellor
         is the one to replace it — tell them. */
      if (!quiet && !(Number(app.stage) >= 2 || app.outcome)) {
        let gone = false;
        try { const pr = typeof db.programme === 'function' ? db.programme(String(row.prog_id)) : null; gone = !!(pr && !pr.active); } catch (e) {}
        if (gone) {
          add({
            kind: 'withdrawn', urgency: 'soon', who: owner,
            title: (row.university || 'A university') + ' is no longer offered — on ' + st.name + '\u2019s list',
            detail: (row.program ? row.program + ' — ' : '') + 'taken off the catalogue. Replace it, or check with the university before applying.',
            subject: { studentId: st.id, progId: row.prog_id }, at: '',
          });
        }
      }
      /* Submitted, or decided. A deadline for an application that is already in
         is not a deadline, it is history. */
      if (Number(app.stage) >= 2 || app.outcome) continue;

      const next = intakes
        .map(i => i && i.deadline)
        .filter(Boolean)
        /* Calendar days in the office's own timezone, not a rounded
           difference in milliseconds. A deadline of today read as "closed
           yesterday" every evening from half past six, because the raw gap
           between a date at midnight UTC and the moment now is more than
           half a day. Everything else in the application settled on
           days.js for exactly this; this reader had been missed. */
        .map(d => {
          const past = DAYS.daysPast(String(d).slice(0, 10), T);
          return { d, in: past == null ? null : -past };
        })
        .filter(x => x.in != null && x.in >= -1)
        .sort((a, b) => a.in - b.in)[0];
      if (!next || next.in > 45 || quiet) continue;

      add({
        kind: 'deadline',
        urgency: next.in <= 7 ? 'now' : next.in <= 21 ? 'soon' : 'watch',
        who: owner,
        title: next.in < 0
          ? (row.university || 'A university') + ' closed yesterday for ' + st.name
          : next.in === 0
            ? (row.university || 'A university') + ' closes today for ' + st.name
            : (row.university || 'A university') + ' closes in ' + next.in + ' day'
              + (next.in === 1 ? '' : 's') + ' for ' + st.name,
        detail: (row.program ? row.program + ' — ' : '')
          + 'deadline ' + humanDay(next.d)
          + '. The application has not been submitted.',
        subject: { studentId: st.id, progId: row.prog_id }, at: next.d,
      });
    }

    /* ---- somebody is waiting for a reply ---- */
    const msgs = db.getMessages(st.id);
    const since = waitingSince(msgs);
    if (since) {
      const hours = Math.floor((T - new Date(since).getTime()) / 36e5);
      if (hours >= 24) {
        add({
          kind: 'silent',
          /* Two days without an answer is not a queue, it is a lost customer. */
          urgency: hours >= 48 ? 'now' : 'soon',
          who: owner,
          title: st.name + ' has been waiting ' + (hours >= 48
            ? Math.floor(hours / 24) + ' days' : hours + ' hours') + ' for a reply',
          detail: 'Their last message: “'
            + String(msgs[msgs.length - 1].body || '').slice(0, 120) + '”',
          subject: { studentId: st.id }, at: since,
        });
      }
    }

    /* ---- their file is not finished ---- */
    /* Scoped to what they bought, like the student's own screen. Chasing an
       SOP customer for their financial documents wastes the office's morning
       and the student's patience. */
    const stages = stagesFor(db, st);
    const gaps = missingFrom(db.getProfile(st.id), stages);
    const docGaps = missingDocs(db.getDocuments(st.id), stages);
    if (gaps.length || docGaps.length) {
      /* Only worth raising with the office once somebody has paid or been
         assigned — a browser who made an account yesterday has an empty
         profile because they made an account yesterday. */
      const engaged = owner || db.ordersFor(st.id).some(o => o.status === 'paid' || o.status === 'owing');
      const old = daysBetween(T, st.created_at) >= 3;
      if (engaged && old && !quiet) {
        add({
          kind: 'profile', urgency: docGaps.length > 4 ? 'soon' : 'watch', who: owner,
          title: st.name + '’s file is ' + (gaps.length + docGaps.length)
            + ' item(s) short',
          detail: [
            gaps.length ? gaps.length + ' profile field(s): ' + gaps.slice(0, 4).join(', ')
              + (gaps.length > 4 ? '…' : '') : '',
            docGaps.length ? docGaps.length + ' document(s): ' + docGaps.slice(0, 4).join(', ')
              + (docGaps.length > 4 ? '…' : '') : '',
          ].filter(Boolean).join(' · '),
          subject: { studentId: st.id }, at: st.created_at,
        });
      }
    }

    /* ---- work that was promised by a date that has gone ---- */
    /* The one alert here whose subject is stored rather than derived. A task
       is a thing somebody agreed to do by a day; the lateness is still worked
       out afresh, which is why it belongs in this file and not in the row. */
    let late = [];
    /* Patch 336: SLA clocks off — no late-work alert, in the bell or the digest. */
    if (SLASW.isOn()) try {
      /* CNS-01: after the derived completions — the same rows, and so the
         same count, as the file header and its Tasks tab. Required here,
         not at the top: tasks.js requires this file. */
      const TASKS_ = require('./tasks.js');
      const effRows = TASKS_.effectiveTasks(db, st, db.tasksFor(st.id) || [], T);
      /* Round 178: a step that cannot start yet is not late work — the same
         rule as lateCount, so the bell and the file header agree. */
      let lockedNow = new Set();
      try { lockedNow = TASKS_.lockedIds(db, st, effRows); } catch (e) { lockedNow = new Set(); }
      late = effRows
        .filter(t => !TASK_CLOSED.has(String(t.status)) && t.due_at && !lockedNow.has(Number(t.id)))
        /* Whole calendar days in India, the same arithmetic the sweep uses.
           These were two different calculations and they disagreed: the 9am
           digest and the 10am sweep described the same task, in the same
           database, as one day late and zero days late. */
        .map(t => ({ t, over: DAYS.daysPast(String(t.due_at).slice(0, 10), T) }))
        /* Due TODAY is not late. */
        .filter(x => x.over != null && x.over > 0)
        .sort((a, b) => b.over - a.over);
    } catch (e) { late = []; }
    if (late.length && !finishedFile) {
      /* Grouped by whoever OWES each task, not by whoever holds the student.
         A file handed over last week still carries the previous counsellor on
         its older tasks, and lumping them under the new one both blames the
         wrong person and lets the real owner off — the digest would email
         somebody who cannot act and never email the person who can. */
      const byOwner = new Map();
      late.forEach(x => {
        const who = x.t.owner_id ? Number(x.t.owner_id) : owner;
        const k = who == null ? 'none' : String(who);
        if (!byOwner.has(k)) byOwner.set(k, { who, items: [] });
        byOwner.get(k).items.push(x);
      });
      byOwner.forEach(({ who, items }) => {
        const worst = items[0];
        add({
          kind: 'task',
          /* A day past is a nudge. A fortnight past is the thing the owner
             asked to be told about. */
          urgency: worst.over >= 14 ? 'now' : worst.over >= 3 ? 'soon' : 'watch',
          who,
          title: st.name + ' — ' + items.length + ' task'
            + (items.length === 1 ? '' : 's') + ' past the agreed date',
          detail: '“' + String(worst.t.title || '').slice(0, 80) + '” was due '
            + humanDay(worst.t.due_at) + ', ' + worst.over + ' day'
            + (worst.over === 1 ? '' : 's') + ' ago'
            + (items.length > 1 ? ' — and ' + (items.length - 1) + ' more.' : '.'),
          subject: { studentId: st.id, taskId: worst.t.id }, at: worst.t.due_at,
        });
      });
    }
  }

  /* ---- money that just arrived (patch 263, owner, 4 Nov: "someone is
     paying, we should clearly see it") ---- every payment of the last two
     days, to the file's counsellor and to every administrator, pointing at
     the order book. */
  for (const o of db.allOrders()) {
    if (!o.paid_at || !/^(paid|part)$/.test(String(o.status || ''))) continue;
    const ms = T - new Date(o.paid_at).getTime();
    if (!(ms >= 0 && ms < 48 * 3600 * 1000)) continue;
    const st = o.student_id ? byId.get(Number(o.student_id)) : null;
    const owner = st && st.counsellor_id ? Number(st.counsellor_id) : null;
    const hrs = Math.floor(ms / 3600000);
    add({
      kind: 'paid', urgency: 'now', who: owner,
      title: '₹' + Math.round(Number(o.gross_paise || 0) / 100).toLocaleString('en-IN') + ' received from ' + (o.name || o.email || 'a buyer') + ' (' + o.reference + ')',
      detail: (o.package || 'Order') + ', paid ' + (hrs < 1 ? 'just now' : hrs < 24 ? hrs + ' hour(s) ago' : Math.floor(hrs / 24) + ' day(s) ago')
        + (owner ? '.' : ' — nobody is on this file yet. Assign somebody on the Organisation screen.'),
      subject: { studentId: o.student_id || null, orderRef: o.reference }, at: o.paid_at,
    });
  }

  /* ---- a part payment whose date has gone past ---- */
  for (const o of db.allOrders()) {
    /* 8 Oct (F2): a refunded order is finished business — nobody is chased
       for money that was handed back. */
    if (o.status === 'paid' || o.status === 'refunded') continue;
    let plan = null;
    try { plan = o.plan ? JSON.parse(o.plan) : null; } catch (e) { plan = null; }
    if (!plan) continue;
    const late = PLANS.overdue(plan, T, o.created_at);
    if (!late.length) continue;
    const st = o.student_id ? byId.get(Number(o.student_id)) : null;
    /* Patch 363: nor its money: completed keeps what is owed on Finance,
       left counts it as lost — neither is a reminder. */
    if (st && !isOpenFile(st)) continue;
    const owner = st && st.counsellor_id ? Number(st.counsellor_id) : null;
    /* An undated first part is late by the grace it was given from the day
       the order was placed. */
    const lateFrom = p => p.dueAt
      || new Date(new Date(o.created_at).getTime() + PLANS.GRACE_DAYS * 864e5).toISOString();
    const days = daysBetween(T, lateFrom(late[0]));
    add({
      kind: 'payment',
      /* A week late is a conversation. A month late is a decision somebody
         has to make about whether the work continues. */
      urgency: days >= 30 ? 'now' : days >= 7 ? 'soon' : 'watch',
      who: owner,
      title: (o.name || (st && st.name) || 'A student') + ' — '
        + inr(late.reduce((n, p) => n + Number(p.paise || 0), 0))
        + ' overdue on ' + o.reference,
      detail: late.map(p => p.label + ' (' + inr(p.paise) + ', due '
        + humanDay(lateFrom(p)) + ')').join(' · '),
      subject: { studentId: o.student_id || null, reference: o.reference },
      at: lateFrom(late[0]),
    });
  }

  /* ---- a lead nobody has called, or a follow-up that was promised ---- */
  /* 8 Oct (F8): `n` counts contact only — a call, a WhatsApp, an email, a
     meeting. A note somebody typed to themselves is not a call made, and a
     lead with three such notes and no call is still a lead nobody has rung. */
  const noteCounts = db.leadNoteCounts();
  /* CNS-05: one alert per PERSON (and owner). The same student enquiring
     eight times — before duplicates were filed on one lead — was eight
     "has been waiting 50 days" alerts. Each lead's alert is collected here
     and only the most urgent one per person goes out, saying how many more. */
  const byPerson = new Map();
  /* 12 Oct live check: the same person enquiring with one email and three
     phone numbers (or the email typed once with a capital) was still three
     alerts — the key was the phone first, else the email. Leads are now
     joined when they share EITHER the phone (last ten digits) or the email
     (lower-cased), transitively. */
  /* Round 175 (item 7): an enquiry from a staff member's own number or email,
     or from a test account, is the office testing its own form — never a
     lead nobody has called. Left in the book (with an "Internal" chip), left
     out of every alert. */
  const internal = typeof db.internalEnquiryTest === 'function' ? db.internalEnquiryTest() : (() => false);
  /* Patch 363: nor the sign-up "lead" of a student whose file is closed. */
  const closedSignup = e => { const fs = e.student_id ? byId.get(Number(e.student_id)) : null; return !!fs && !isOpenFile(fs); };
  const enquiries = db.allEnquiries().filter(e => !internal(e) && !closedSignup(e));
  const parent = new Map();
  const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const join = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  enquiries.forEach(e => {
    const me = 'id:' + e.id; parent.set(me, me);
    const d = String(e.phone || '').replace(/\D/g, '').slice(-10);
    const m = String(e.email || '').trim().toLowerCase();
    [d.length === 10 ? 'p:' + d : '', m ? 'e:' + m : ''].filter(Boolean).forEach(k => {
      if (!parent.has(k)) parent.set(k, k);
      join(me, k);
    });
  });
  const personOf = e => (parent.has('id:' + e.id) ? find('id:' + e.id) : personKey(e));
  const leadAdd = (e, a) => {
    const k = personOf(e) + '|' + (a.who == null ? '' : a.who);
    if (!byPerson.has(k)) byPerson.set(k, []);
    byPerson.get(k).push(a);
  };
  for (const e of enquiries) {
    if (e.status === 'converted' || e.status === 'lost') continue;
    const owner = e.owner_id ? Number(e.owner_id) : null;
    const touched = (noteCounts[String(e.id)] || { n: 0 }).n;

    if (e.next_at) {
      const due = daysBetween(String(e.next_at).slice(0, 10), T);
      /* Round 30 Sep (issue 24): "9871 day(s) late" — a follow-up date typed
         before the past-date check existed (year 1999 and similar). A date
         more than a year before the lead was even made is a typo, not a debt. */
      const madeAt = String(e.created_at || '').slice(0, 10);
      const yearBefore = madeAt ? (Number(madeAt.slice(0, 4)) - 1) + madeAt.slice(4) : '';
      if (yearBefore && String(e.next_at).slice(0, 10) < yearBefore) {
        leadAdd(e, {
          kind: 'followup', urgency: 'soon', who: owner,
          title: 'Follow-up date for ' + (e.name || 'a lead') + ' looks mistyped — set a new one',
          detail: 'Stored as ' + humanDay(e.next_at) + '.',
          subject: { leadId: e.id }, at: '',
        });
      } else if (due <= 0) {
        leadAdd(e, {
          kind: 'followup', urgency: due <= -2 ? 'now' : 'soon', who: owner,
          title: 'Follow up with ' + (e.name || 'a lead')
            + (due < 0 ? ' — ' + -due + ' day(s) late' : ' — today'),
          detail: (e.phone || e.email || 'no number given')
            + (e.note ? ' · ' + String(e.note).slice(0, 90) : ''),
          subject: { leadId: e.id }, at: e.next_at,
        });
        continue;
      }
    }

    if (!touched) {
      const age = daysBetween(T, e.created_at);
      if (age >= 1) {
        leadAdd(e, {
          kind: 'cold', urgency: age >= 3 ? 'now' : 'soon', who: owner,
          title: (e.name || 'A lead') + ' has been waiting ' + age + ' day'
            + (age === 1 ? '' : 's') + ' and nobody has called',
          detail: (e.source || 'website') + ' · ' + (e.phone || e.email || 'no number given'),
          subject: { leadId: e.id }, at: e.created_at,
        });
      }
    }
  }
  const URG = { now: 0, soon: 1, watch: 2 };
  byPerson.forEach(list => {
    /* Most urgent first; among equals the oldest — the longest wait is the
       one to name. */
    list.sort((a, b) => (URG[a.urgency] - URG[b.urgency]) || String(a.at).localeCompare(String(b.at)));
    const one = list[0];
    const ids = [...new Set(list.map(a => a.subject.leadId))];
    if (ids.length > 1) {
      one.detail = one.detail + ' · ' + (ids.length - 1) + ' more enquir'
        + (ids.length - 1 === 1 ? 'y' : 'ies') + ' from the same person';
      one.subject.leadIds = ids;
    }
    add(one);
  });

  const RANK = { now: 0, soon: 1, watch: 2 };
  out.sort((a, b) => (RANK[a.urgency] - RANK[b.urgency])
    || String(a.at).localeCompare(String(b.at)));
  return { alerts: out, byId };
}

/**
 * The ones a particular person is answerable for.
 *
 * An administrator sees everything, because "the counsellor has not replied in
 * 24 hours" is an alert ABOUT a counsellor and is no use only to them. A
 * counsellor sees their own students and their own leads, plus the ones nobody
 * owns — an alert nobody can see is an alert nobody acts on.
 */
function forStaff(db, staff, now) {
  const { alerts } = all(db, now);
  return alerts.filter(a => visibleTo(db, staff, a));
}

/**
 * May this member of staff see this alert? The one place the rule lives, so
 * the bell and the morning email cannot disagree.
 *
 * Patch 160 (D2): an alert ABOUT A STUDENT follows the student file. A
 * counsellor who cannot open the file (`canSee`: the student is assigned to
 * somebody else, or to nobody yet) does not get told the student's deadline,
 * their silence, their unpaid instalment or the text of their last message —
 * a task they personally owe on somebody else's student included, since the
 * alert names the student. Lead alerts keep the old rule: their own leads,
 * and the ones nobody owns. An administrator sees everything.
 */
function visibleTo(db, staff, a) {
  if (!staff || staff.role === 'admin') return true;
  /* Patch 263: money is the office's business, not a partner agency's. */
  if (a && a.kind === 'paid' && staff.role === 'partner') return false;
  const studentId = a && a.subject && a.subject.studentId;
  if (studentId != null && studentId !== '') {
    try { return !!db.canSee(staff, Number(studentId)); } catch (e) { return false; }
  }
  return a.who == null || Number(a.who) === Number(staff.id);
}

/** What one student is being asked for. Their own file, and nothing else. */
function forStudent(db, student) {
  const stages = stagesFor(db, student);
  const gaps = missingFrom(db.getProfile(student.id), stages);
  const docGaps = missingDocs(db.getDocuments(student.id), stages);
  const wantP = wanted(PROFILE_MUST, stages).length;
  const wantD = wanted(DOCS_MUST, stages).length;
  const total = wantP + wantD;
  return {
    profileMissing: gaps,
    documentsMissing: docGaps,
    /* Which stages are being asked for, so the screen can say WHY rather than
       just how much is left. */
    stages: STAGES.filter(x => stages.has(x)),
    /* A percentage of what THIS student actually needs. Somebody who bought an
       SOP rewrite and gave us their name and number is finished, and a bar
       telling them they are 7% complete is the screen being wrong about their
       own purchase. */
    complete: total ? Math.round((total - gaps.length - docGaps.length) / total * 100) : 100,
  };
}

const counts = list => list.reduce((m, a) => {
  m[a.urgency] = (m[a.urgency] || 0) + 1;
  m.total = (m.total || 0) + 1;
  return m;
}, { now: 0, soon: 0, watch: 0, total: 0 });

module.exports = {
  all, forStaff, forStudent, counts, visibleTo, configure,
  missingFrom, missingDocs, waitingSince, stagesFor,
  PROFILE_MUST, DOCS_MUST, STAGES,
};
