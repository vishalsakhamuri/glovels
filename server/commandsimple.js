'use strict';
/*
 * Patch 364: the Command centre, simplified (spec "Command centre
 * (simplified): Development requirements", 15 Dec 2026).
 *
 *   GET /api/staff/command/summary?view=<staffId>   the whole Overview
 *   GET /api/staff/command/list?kind=…&…            the list behind a number
 *
 * One page of counts: six numbers, students by stage, the team, writing and
 * reviews, dates coming up. Every count is defined once (section 3) and both
 * routes read the same facts, so a number and the list it opens always
 * agree. Only open files count (status active, not closed by an agency):
 * Completed and Left files are never counted anywhere on the page.
 *
 *   D1 open student      an open file
 *   D2 whose move        the Students list's own reading (stage and status →
 *                        Glovels / student / university or consulate)
 *   D3 waiting on Glovels whose move is Glovels, or no counsellor at all
 *   D4 lead to contact   "To contact now" on the Leads page, for this person
 *   D5 reply to send     the conversation ends with the student's message
 *   D6 document to check uploaded, no decision yet — counted per document
 *   D7–D10 items         Letters & CV records of open students, by status
 *   D12 date coming up   a deadline of a listed university not yet applied
 *                        to, or a booked visa appointment — today to 14 days
 *
 * No number here is a duration, a percentage or a comparison with a target.
 */
const L = require('./letters');

const TYPE_ROWS = ['sop', 'lor', 'ml', 'cv'];
const TYPE_SAID = { sop: 'SOP', lor: 'LOR', ml: 'Motivation letter', cv: 'Academic CV' };
const STEP_OF = { tostart: 'writing', drafting: 'writing', revising: 'writing', review: 'review', student: 'student', recommender: 'recommender', final: 'final' };
const STEPS = ['writing', 'review', 'student', 'recommender', 'final'];
const STATUS_ORDER = ['tostart', 'drafting', 'revising', 'review', 'student', 'recommender', 'final'];
const AHEAD = 14;
const GROUP_OF = { us: 'glovels', done: 'glovels', stu: 'student', ext: 'other' };

module.exports = function mountCommandSimple(ctx) {
  const { route, json, caseworkOnly, url, db, DAYS, ALERTS, TASKS, APPS, SENT_AT, stgView, deadlineOf, leadbook } = ctx;

  const nameOfStaff = (people, id) => {
    if (!id) return '';
    const p = people.get(Number(id)) || db.studentById(Number(id));
    return p ? String(p.name || '').trim() || 'Staff' : 'Somebody who has left';
  };
  const oneLine = (t, n) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '…' : x; };
  const shortDay = d => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || '')); return m ? Number(m[3]) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1] : ''; };

  /* Who may see whose page. An admin: the whole company, or any person.
     Anybody else: their own view only (section 10). */
  function viewOf(s, q) {
    const raw = String(q.view == null ? '' : q.view).trim();
    const admin = s.role === 'admin';
    if (!raw) return admin ? { ok: true, id: 0 } : { ok: false, code: 403, error: 'You can see your own numbers only.' };
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) return { ok: false, code: 400, error: 'Pick somebody from the list.' };
    if (!admin && id !== Number(s.id)) return { ok: false, code: 403, error: 'You can see your own numbers only.' };
    const p = db.studentById(id);
    if (!p || !['counsellor', 'admin'].includes(p.role)) return { ok: false, code: 400, error: 'Pick somebody from the list.' };
    return { ok: true, id };
  }

  /* ------------------------------------------------------------ the facts */
  /* Every open student and every item of theirs, read once per request. */
  function factsOf(s, now) {
    const people = new Map((db.caseworkers() || []).map(p => [Number(p.id), p]));
    const today = DAYS.istDay(now);
    const until = DAYS.addDays(today, AHEAD);
    const files = (db.allStudents() || []).filter(st => st.role === 'student' && db.openFile(st));
    const byId = new Map(files.map(st => [Number(st.id), st]));
    const students = files.map(st => {
      const sid = Number(st.id);
      let C = null; try { C = stgView(s, st, now); } catch (e) { C = null; }
      let cou = null; try { cou = db.liveCounsellorOf(st); } catch (e) { cou = null; }
      const nx = C && C.next ? C.next : null;
      /* D3: no counsellor is always Glovels's move. */
      const group = !cou ? 'glovels' : (GROUP_OF[nx ? nx.who : 'us'] || 'glovels');
      const said = nx ? String(nx.what || '') : '';
      let docs = 0, docKey = '';
      try {
        const w = (db.getDocuments(sid) || []).filter(d => String(d.status) === 'wait');
        docs = w.length;
        /* "Check" opens the file at Documents on the first of them (To check),
           as the old board's "Open the document" did. */
        docKey = w.length ? String(w[0].doc_key) : '';
      } catch (e) { docs = 0; }
      let msgs = []; try { msgs = db.getMessages(sid) || []; } catch (e) { msgs = []; }
      const since = ALERTS.waitingSince(msgs);
      const last = since ? msgs[msgs.length - 1] : null;
      return {
        id: sid, name: String(st.name || st.email || '').trim(), st, C,
        stage: C ? Number(C.stageIndex) || 1 : 1, stageLabel: C ? C.stageLabel : '',
        group, next: !cou ? (said ? 'No counsellor yet · ' + said : 'No counsellor yet') : said,
        cid: cou ? Number(cou.id) : 0, counsellor: cou ? { id: Number(cou.id), name: String(cou.name || '') } : null,
        heldBy: st.counsellor_id ? Number(st.counsellor_id) : null,
        docs, docKey, since: since || '', said: last ? (oneLine(last.body, 160) || (last.file ? 'Sent a file' : 'A message')) : '',
      };
    });
    const stuOf = new Map(students.map(x => [x.id, x]));
    let all = []; try { all = db.allLetters() || []; } catch (e) { all = []; }
    const items = all.filter(it => byId.has(Number(it.student_id)) && STEP_OF[it.status] && TYPE_SAID[it.type]).map(it => ({
      id: Number(it.id), sid: Number(it.student_id), type: it.type, status: it.status, step: STEP_OF[it.status],
      writer: it.writer_id ? Number(it.writer_id) : 0, reviewer: it.reviewer_id ? Number(it.reviewer_id) : 0,
      unis: ((it.data && it.data.unis) || []).map(String), raw: it,
    }));
    return { s, now, today, until, people, students, stuOf, items };
  }

  /* --------------------------------------------------- dates coming up (D12) */
  function datesOf(F, students) {
    const rows = [];
    const applied = sid => {
      let apps = []; try { apps = db.getApplications(sid) || []; } catch (e) { apps = []; }
      return new Set(apps.filter(a => APPS.cleanStage(a.stage) >= SENT_AT).map(a => String(a.prog_id)));
    };
    students.forEach(x => {
      /* Application deadlines: the office's list, not yet applied. */
      let list = []; try { list = L.officeRows(db, x.id) || []; } catch (e) { list = []; }
      if (list.length) {
        const done = applied(x.id);
        const mine = F.items.filter(i => i.sid === x.id).map(i => i.raw);
        const byDay = new Map();
        list.forEach(r => {
          const pid = String(r.prog_id);
          if (done.has(pid)) return;
          let d = ''; try { d = deadlineOf(pid) || ''; } catch (e) { d = ''; }
          if (!d || d < F.today || d > F.until) return;
          const was = byDay.get(d) || { unis: [], pids: [] };
          was.unis.push(String(r.university || r.program || 'A university')); was.pids.push(pid);
          byDay.set(d, was);
        });
        byDay.forEach((v, d) => {
          /* The items that cover that day's universities, plus the Academic
             CV — each item once however many of the day's universities it
             covers; an item they ask for and nobody has made is not Final. */
          const covers = it => it.type === 'cv' || ((it.data && it.data.unis) || []).map(String).some(p => v.pids.includes(p));
          v.open = mine.filter(it => it.status !== 'final' && covers(it))
            .map(it => ({ type: it.type, label: L.ST[it.status] ? L.ST[it.status].label : it.status }));
          const asks = [];
          v.pids.forEach(pid => { try { asks.push(Object.assign({ progId: pid }, L.asksOfProg(ctx.progOf(pid)))); } catch (e) { /* not in the catalogue */ } });
          if (asks.length) { try { L.missingOf(asks, mine).forEach(m => v.open.push({ type: m.type, label: 'To start' })); } catch (e) { /* none */ } }
          const n = v.open.length;
          const cvs = v.open.some(o => o.type === 'cv');
          const state = n === 0 ? 'Ready, not submitted'
            : n === 1 ? TYPE_SAID[v.open[0].type] + ' still ' + v.open[0].label.toLowerCase()
              : n + (cvs ? ' letters and CVs in progress' : ' letters in progress');
          rows.push({ date: d, day: shortDay(d), studentId: x.id, student: x.name,
            what: v.unis.length === 1 ? 'Application · ' + v.unis[0] : v.unis.length + ' applications · ' + v.unis.join(', '),
            counsellor: x.counsellor ? x.counsellor.name : '', state, level: n ? 'red' : 'amber' });
        });
      }
      /* Visa appointments: the visa stage, Appointment booked, its date. */
      const C = x.C;
      if (C && C.stageKey === 'visa' && C.status && C.status.key === 'booked') {
        const det = C.status.details || {};
        const d = String(det.appointmentAt || '').slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d >= F.today && d <= F.until) {
          let V = null; try { V = (TASKS.factsOf(db, x.st) || {}).visaDocs || null; } catch (e) { V = null; }
          const ok = !!V && Number(V.of) > 0 && Number(V.ok) >= Number(V.of);
          rows.push({ date: d, day: shortDay(d), studentId: x.id, student: x.name,
            what: 'Visa appointment' + (det.centre ? ' · ' + det.centre : ''),
            counsellor: x.counsellor ? x.counsellor.name : '',
            state: ok ? 'File complete' : 'Visa file not checked yet', level: ok ? 'green' : 'red' });
        }
      }
    });
    return rows.sort((a, b) => a.date.localeCompare(b.date) || a.student.localeCompare(b.student) || a.what.localeCompare(b.what));
  }

  /* ---------------------------------------------------------- the summary */
  const zeroSteps = () => ({ writing: 0, review: 0, student: 0, recommender: 0, final: 0 });
  function summaryOf(F, V, admin) {
    const inView = x => !V || x.cid === V;
    const S = F.students.filter(inView);
    const I = V ? F.items.filter(i => i.writer === V || i.reviewer === V) : F.items;
    const leadsAll = (() => { try { return leadbook().toContact(F.s) || []; } catch (e) { return []; } })();
    const leads = V ? leadsAll.filter(l => Number(l.ownerId || 0) === V) : leadsAll;
    const openI = I.filter(i => i.step !== 'final');
    const toReview = (V ? F.items.filter(i => i.reviewer === V) : F.items).filter(i => i.step === 'review');
    const tiles = {
      students: S.length, noCounsellor: S.filter(x => !x.cid).length,
      waitingOnUs: S.filter(x => x.group === 'glovels').length,
      leads: leads.length, leadsNoOwner: leads.filter(l => !l.ownerId).length,
      replies: S.filter(x => x.since).length,
      docs: S.reduce((n, x) => n + x.docs, 0), docStudents: S.filter(x => x.docs).length,
      toReview: toReview.length, openItems: openI.length,
    };
    const stages = [1, 2, 3, 4, 5, 6, 7].map(n => {
      const here = S.filter(x => x.stage === n);
      let name = ''; try { name = ctx.STG.STAGES[n - 1].label; } catch (e) { name = ''; }
      return { n, name, students: here.length,
        glovels: here.filter(x => x.group === 'glovels').length, student: here.filter(x => x.group === 'student').length,
        other: here.filter(x => x.group === 'other').length };
    });
    /* The team: anyone who is the counsellor of an open student, or the
       writer or reviewer of an open item. */
    const rowFor = id => {
      const mine = F.students.filter(x => x.cid === id);
      return { id, name: nameOfStaff(F.people, id), students: mine.length,
        waiting: mine.filter(x => x.group === 'glovels').length,
        docs: mine.reduce((n, x) => n + x.docs, 0), replies: mine.filter(x => x.since).length,
        writing: F.items.filter(i => i.writer === id && i.step === 'writing').length,
        toReview: F.items.filter(i => i.reviewer === id && i.step === 'review').length };
    };
    const ids = new Set();
    F.students.forEach(x => { if (x.cid) ids.add(x.cid); });
    F.items.forEach(i => { if (i.step !== 'final') { if (i.writer) ids.add(i.writer); if (i.reviewer) ids.add(i.reviewer); } });
    let team = [...ids].filter(id => !V || id === V).map(rowFor)
      .sort((a, b) => b.students - a.students || a.name.localeCompare(b.name) || a.id - b.id);
    const none = F.students.filter(x => !x.cid);
    const noCounsellor = !V && none.length ? { students: none.length, waiting: none.filter(x => x.group === 'glovels').length,
      docs: none.reduce((n, x) => n + x.docs, 0), replies: none.filter(x => x.since).length } : null;
    /* Items nobody holds yet (a To start item with no writer) would fall
       outside every row, and the columns would stop adding up. */
    const unheld = !V ? { writing: F.items.filter(i => !i.writer && i.step === 'writing').length,
      toReview: F.items.filter(i => !i.reviewer && i.step === 'review').length } : null;
    const totals = !V ? { students: S.length, waiting: tiles.waitingOnUs, docs: tiles.docs, replies: tiles.replies,
      writing: F.items.filter(i => i.step === 'writing').length, toReview: tiles.toReview } : null;
    /* Writing and reviews. */
    const byType = {};
    TYPE_ROWS.forEach(t => { byType[t] = zeroSteps(); });
    I.forEach(i => { byType[i.type][i.step]++; });
    const items = { types: TYPE_ROWS.map(t => Object.assign({ type: t, name: TYPE_SAID[t], tag: L.TYPES[t].tag }, byType[t], { open: byType[t].writing + byType[t].review + byType[t].student + byType[t].recommender })) };
    const sum = zeroSteps(); items.types.forEach(r => STEPS.forEach(k => { sum[k] += r[k]; }));
    items.all = Object.assign(sum, { open: sum.writing + sum.review + sum.student + sum.recommender });
    items.openItems = openI.length;
    items.openStudents = new Set(openI.map(i => i.sid)).size;
    return {
      tiles, stages, team, noCounsellor, unheld: unheld && (unheld.writing || unheld.toReview) ? unheld : null, totals, items,
      dates: datesOf(F, S),
    };
  }

  /* ------------------------------------------------------------ the lists */
  const idOrNone = v => (v === 'none' ? 'none' : (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null));
  function listOf(F, V, q) {
    const kind = String(q.kind || '');
    const cq = q.counsellor != null && q.counsellor !== '' ? idOrNone(q.counsellor) : null;
    const byCounsellor = x => cq === null ? (!V || x.cid === V) : cq === 'none' ? !x.cid : x.cid === cq;
    const stu = x => ({ id: x.id, name: x.name, stage: x.stage, stageLabel: x.stageLabel, group: x.group, next: x.next,
      counsellor: x.counsellor, heldBy: x.counsellor ? x.counsellor.id : x.heldBy });
    if (kind === 'students' || kind === 'docs' || kind === 'replies') {
      let rows = F.students.filter(byCounsellor);
      const stage = Number(q.stage || 0);
      if (stage >= 1 && stage <= 7) rows = rows.filter(x => x.stage === stage);
      if (q.who === 'glovels') rows = rows.filter(x => x.group === 'glovels');
      if (kind === 'students') {
        rows.sort((a, b) => a.stage - b.stage || a.name.localeCompare(b.name) || a.id - b.id);
        return { count: rows.length, rows: rows.map(stu) };
      }
      if (kind === 'docs') {
        rows = rows.filter(x => x.docs).sort((a, b) => b.docs - a.docs || a.name.localeCompare(b.name) || a.id - b.id);
        return { count: rows.reduce((n, x) => n + x.docs, 0), students: rows.length,
          rows: rows.map(x => Object.assign(stu(x), { docs: x.docs, docKey: x.docKey })) };
      }
      rows = rows.filter(x => x.since).sort((a, b) => String(a.since).localeCompare(String(b.since)) || a.id - b.id);
      return { count: rows.length, rows: rows.map(x => Object.assign(stu(x), { said: x.said })) };
    }
    if (kind === 'items') {
      const wq = q.writer != null && q.writer !== '' ? idOrNone(q.writer) : null;
      const rq = q.reviewer != null && q.reviewer !== '' ? idOrNone(q.reviewer) : null;
      let rows = F.items;
      if (wq !== null) rows = rows.filter(i => (wq === 'none' ? !i.writer : i.writer === wq));
      if (rq !== null) rows = rows.filter(i => (rq === 'none' ? !i.reviewer : i.reviewer === rq));
      if (wq === null && rq === null && V) rows = rows.filter(i => i.writer === V || i.reviewer === V);
      if (L.TYPES[q.type]) rows = rows.filter(i => i.type === q.type);
      const step = String(q.step || '');
      if (step === 'open') rows = rows.filter(i => i.step !== 'final');
      else if (STEPS.includes(step)) rows = rows.filter(i => i.step === step);
      rows = rows.slice().sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)
        || (F.stuOf.get(a.sid).name).localeCompare(F.stuOf.get(b.sid).name) || a.type.localeCompare(b.type) || a.id - b.id);
      return { count: rows.length, rows: rows.map(i => ({
        id: i.id, studentId: i.sid, student: F.stuOf.get(i.sid).name, type: i.type, tag: L.TYPES[i.type].tag, typeName: TYPE_SAID[i.type],
        writer: i.writer ? nameOfStaff(F.people, i.writer) : '', reviewer: i.reviewer ? nameOfStaff(F.people, i.reviewer) : '',
        status: i.status, statusLabel: L.ST[i.status].label, step: i.step })) };
    }
    if (kind === 'leads') {
      let rows = []; try { rows = leadbook().toContact(F.s) || []; } catch (e) { rows = []; }
      if (V) rows = rows.filter(l => Number(l.ownerId || 0) === V);
      rows = rows.slice().sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0) || a.id - b.id);
      return { count: rows.length, noOwner: rows.filter(l => !l.ownerId).length, rows: rows.map(l => ({
        id: l.id, ref: l.ref, name: l.name || l.phone || l.email || l.ref,
        came: l.sourceLabel || '', wants: oneLine([l.wants, l.destination, l.enquiry].filter(Boolean)[0] || '', 120),
        ownerId: l.ownerId, owner: l.owner || '', v: l.v, canAssign: !!(l.can && l.can.assign) })) };
    }
    return null;
  }

  /* ------------------------------------------------------------ the routes */
  route('GET', '/api/staff/command/summary', caseworkOnly(async (req, res, s) => {
    const q = url.parse(req.url, true).query || {};
    const v = viewOf(s, q);
    if (!v.ok) return json(res, v.code, { error: v.error });
    const now = Date.now();
    const F = factsOf(s, now);
    const admin = s.role === 'admin';
    /* Who a student can be given to: the office's active counsellors (the
       same list as everywhere else). The View filter also has anybody who
       holds open work today — an administrator on some files, say. */
    const counsellors = (db.activeCaseworkers() || []).map(p => ({ id: Number(p.id), name: String(p.name || '').trim() }))
      .filter(p => p.name).sort((a, b) => a.name.localeCompare(b.name));
    const S = summaryOf(F, v.id, admin);
    const staff = counsellors.slice();
    if (admin) {
      const whole = v.id ? summaryOf(F, 0, admin) : S;
      whole.team.forEach(t => { if (!staff.some(p => p.id === t.id) && F.people.has(t.id)) staff.push({ id: t.id, name: t.name }); });
      staff.sort((a, b) => a.name.localeCompare(b.name));
    }
    let owners = []; try { owners = leadbook().owners(); } catch (e) { owners = []; }
    return json(res, 200, Object.assign({
      at: new Date(now).toISOString(), admin, me: { id: Number(s.id), name: s.name || '' },
      view: v.id ? { id: v.id, name: nameOfStaff(F.people, v.id) } : null,
      /* The View filter (admins), and who a lead or a student can be given to. */
      staff: admin ? staff : [],
      choices: { owners: owners.map(p => ({ id: p.id, name: p.name })), counsellors: admin ? counsellors : [] },
      canCounsel: admin,
    }, S));
  }));

  route('GET', '/api/staff/command/list', caseworkOnly(async (req, res, s) => {
    const q = url.parse(req.url, true).query || {};
    const v = viewOf(s, q);
    if (!v.ok) return json(res, v.code, { error: v.error });
    /* A person's page lists that person's work only: a filter naming somebody
       else is refused, as the page itself is. */
    if (v.id && ['counsellor', 'writer', 'reviewer'].some(k => q[k] != null && q[k] !== '' && Number(q[k]) !== v.id)) {
      return json(res, 403, { error: 'You can see your own numbers only.' });
    }
    const F = factsOf(s, Date.now());
    const out = listOf(F, v.id, q);
    if (!out) return json(res, 400, { error: 'No such list.' });
    return json(res, 200, out);
  }));

  return { factsOf, summaryOf, listOf };
};
