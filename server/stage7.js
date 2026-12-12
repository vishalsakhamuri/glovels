'use strict';
/*
 * Patch 344: THE SEVEN STAGES AND THE STATUS INSIDE EACH (owner's spec
 * "Students list — Stage, Status & Comments", 5 Dec 2026).
 *
 * The stage is now something people set: Onboarding → Profile & documents →
 * Shortlisting → Writing → Applying → Offers → Visa. Each stage has a fixed
 * list of statuses. Stages 1–4 fill their status in AUTOMATICALLY from data
 * Glovels already records (tasks, document checks, the shortlist, the
 * drafts) unless somebody overrides it with a reason; stages 5–7 happen
 * outside Glovels (university portals, the embassy) and are SET BY HAND.
 *
 * Stored on the student as one JSON value (students.stage7):
 *   { key, status: { key, source: auto|manual|override, by, byId, at, note,
 *     details }, hold: { reason, by, byId, at } | null, v, migrated }
 * A student with nothing stored (before the migration is run) reads as the
 * migration would set them — so the list never shows a blank stage.
 *
 * The student portal keeps its own progress view (journey.js); none of this
 * is sent to a student or a partner agency.
 */
const TASKS = require('./tasks.js');
const APPS = require('./apps.js');
const LETTERS = require('./letters.js');   // patch 357: Writing from the letters
const UNIS = require('./unis.js');

const STAGES = [
  { key: 'onboarding', label: 'Onboarding', auto: true, from: 'tasks' },
  { key: 'profile', label: 'Profile & documents', auto: true, from: 'document checks' },
  { key: 'shortlist', label: 'Shortlisting', auto: true, from: 'the shortlist' },
  { key: 'writing', label: 'Writing', auto: true, from: 'drafts' },
  { key: 'applying', label: 'Applying', auto: false },
  { key: 'offers', label: 'Offers', auto: false },
  { key: 'visa', label: 'Visa', auto: false },
];
const STAGE_KEYS = STAGES.map(s => s.key);
const stageAt = k => STAGE_KEYS.indexOf(String(k || ''));
const stageOf = k => STAGES[stageAt(k)] || null;

/* [key, label, colour] — the colour carries the meaning and always comes with
   the word: green done, blue moving, amber someone must act, red rejected or
   refused, grey not started; a conditional offer is a green outline. The
   last of each list ends the stage. */
const STATUSES = {
  onboarding: [['pending', 'Welcome call pending', 'amber'], ['called', 'Call done', 'blue'], ['opened', 'File opened', 'green']],
  profile: [['student', 'Waiting on student', 'amber'], ['check', 'Documents to check', 'blue'], ['reupload', 'Re-upload asked', 'amber'], ['verified', 'All verified', 'green']],
  shortlist: [['building', 'Building shortlist', 'grey'], ['sent', 'Sent to student', 'blue'], ['approved', 'Approved', 'green']],
  writing: [['drafting', 'Drafting', 'grey'], ['review', 'With student for review', 'amber'], ['recommender', 'With recommender', 'blue'], ['final', 'Final', 'green']],
  applying: [['prep', 'Preparing', 'grey'], ['ready', 'Ready to submit', 'amber'], ['submitted', 'Submitted', 'blue'], ['action', 'Action needed', 'amber']],
  offers: [['waiting', 'Waiting for decisions', 'blue'], ['cond', 'Conditional offer', 'green-outline'], ['uncond', 'Unconditional offer', 'green'], ['accepted', 'Offer accepted', 'green'], ['rejected', 'All rejected', 'red']],
  visa: [['gathering', 'Gathering documents', 'amber'], ['ready', 'Ready to file', 'amber'], ['booked', 'Appointment booked', 'blue'], ['submitted', 'Submitted', 'blue'], ['more', 'More documents asked', 'amber'], ['approved', 'Approved', 'green'], ['refused', 'Refused', 'red']],
};
/* The status that ends each stage (the spec's bold one). */
const ENDS = { onboarding: 'opened', profile: 'verified', shortlist: 'approved', writing: 'final', applying: 'submitted', offers: 'accepted', visa: 'approved' };
const statusOf = (stage, key) => {
  const row = (STATUSES[stage] || []).find(x => x[0] === key);
  return row ? { key: row[0], label: row[1], color: row[2] } : null;
};
const firstStatus = stage => (STATUSES[stage] || [])[0][0];

const REQUESTS = ['Interview requested', 'Extra documents requested', 'Course descriptions requested', 'APS certificate requested', 'Application fee pending'];
const CENTRES = ['VFS Chennai', 'VFS Hyderabad', 'VFS Bengaluru', 'VFS Mumbai', 'VFS New Delhi'];

/* Today's nine office phases, folded into the seven. Services and Departed
   are gone: Visa · Approved ends the journey and the file is closed. */
const FROM_PHASE = { enrolled: 'onboarding', profile: 'profile', shortlist: 'shortlist', writing: 'writing', applying: 'applying', offers: 'offers', visa: 'visa', service: 'visa', departed: 'visa' };

function readStored(st) {
  if (!st || !st.stage7) return null;
  try { const v = JSON.parse(st.stage7); return v && v.key && stageAt(v.key) >= 0 ? v : null; } catch (e) { return null; }
}

/* Which stages the package leaves out. A Visa-only student skips 2–6; a
   student whose package ends with the applications skips 7. No package (or
   one nobody can read) skips nothing. `on` is alerts.stagesFor's set. */
function skipsFrom(on) {
  const s = new Set();
  if (!on) return s;
  const match = on.has('match'), apply = on.has('apply'), write = on.has('write'), visa = on.has('visa');
  if (visa && !match && !apply && !write) ['profile', 'shortlist', 'writing', 'applying', 'offers'].forEach(k => s.add(k));
  if (apply && !visa) s.add('visa');
  return s;
}

/* The data the automatic statuses and the detail lines read — each piece
   only when something asks for it (patch 344 review: the board reads this
   for every student, and a stage 5–7 file needs only its applications). */
function factsFor(db, st, now) {
  const F = { counsellor: !!st.counsellor_id };
  const lazy = (k, fn) => { let v, done = false; Object.defineProperty(F, k, { enumerable: true, get() { if (!done) { try { v = fn(); } catch (e) { v = null; } done = true; } return v; } }); };
  lazy('facts', () => TASKS.factsOf(db, st) || { docs: { ok: 0, of: 10, docs: [] }, visaDocs: { ok: 0, of: 6, docs: [] }, visa: {} });
  lazy('tasks', () => (TASKS.effectiveTasks(db, st, null, now) || []).filter(t => String(t.status) !== 'dropped'));
  F.task = k => (F.tasks || []).filter(t => t.task_key === k);
  lazy('list', () => (db.getShortlist(st.id) || []).filter(r => String(r.added_by || '') !== 'held'));
  lazy('apps', () => {
    const list = F.list || [], listed = new Set(list.map(r => String(r.prog_id)));
    return (db.getApplications(st.id) || []).filter(a => listed.has(String(a.prog_id))).map(a => {
      const row = list.find(r => String(r.prog_id) === String(a.prog_id)) || {};
      return Object.assign({}, a, { university: row.university || '', program: row.program || '' });
    });
  });
  lazy('drafts', () => (db.drafts ? db.drafts(st.id) : []) || []);
  lazy('letters', () => LETTERS.factsOf(db, UNIS, st.id));
  return F;
}
const doneAll = rows => rows.length > 0 && rows.every(t => String(t.status) === 'done');
const anyDone = rows => rows.some(t => String(t.status) === 'done');
const moving = rows => rows.some(t => ['doing', 'done', 'blocked'].includes(String(t.status)));

/** The automatic status of an automatic stage, with its detail line. */
function autoStatus(stage, F) {
  const R = (F.facts && F.facts.docs) || { ok: 0, of: 10, docs: [] };
  switch (stage) {
    case 'onboarding': {
      const wel = F.task('welcome'), prof = F.task('profile');
      if (!F.counsellor || !anyDone(wel)) return { key: 'pending', detail: F.counsellor ? '' : 'No counsellor yet' };
      /* "File opened": there is no separate task for it; the welcome call is
         done and the file has started moving (the profile step under way, or
         a document in). */
      if (moving(prof) || (R.docs || []).some(d => d.status !== 'none')) return { key: 'opened', detail: '' };
      return { key: 'called', detail: '' };
    }
    case 'profile': {
      const docs = R.docs || [];
      const detail = R.ok + ' of ' + R.of + ' documents verified';
      if (docs.some(d => d.status === 'wait')) return { key: 'check', detail };
      if (docs.some(d => d.status === 'rescan')) return { key: 'reupload', detail };
      if (R.ok >= R.of || ((F.facts || {}).docException && F.facts.docException.profile)) return { key: 'verified', detail };
      return { key: 'student', detail };
    }
    case 'shortlist': {
      const n = (F.list || []).length, sl = F.task('shortlist');
      const detail = n ? n + (n === 1 ? ' university' : ' universities') + ' proposed' : '';
      if (!n) return { key: 'building', detail };
      if (doneAll(sl) || ((F.facts || {}).docException && F.facts.docException.shortlist)) return { key: 'approved', detail };
      return { key: 'sent', detail };
    }
    case 'writing': {
      /* Patch 357: "from the letters" once Letters & CV has items. */
      const LF = F.letters;
      if (LF && LF.any) { const w = LETTERS.writingStatus(LF); return { key: w.key, detail: w.detail, from: 'the letters', letters: { missing: LF.missing.length } }; }
      const keys = ['sop', 'lor', 'cv'];
      const docs = (R.docs || []).filter(d => keys.includes(d.key));
      const tasks = F.task('sop').concat(F.task('lor'));
      const okN = docs.filter(d => d.status === 'ok').length;
      const detail = docs.length ? okN + ' of ' + docs.length + ' final' : '';
      if ((docs.length && okN === docs.length) || doneAll(tasks)) return { key: 'final', detail };
      if (docs.some(d => d.status === 'wait' || d.status === 'rescan') || (F.drafts || []).length) return { key: 'review', detail };
      return { key: 'drafting', detail };
    }
    default: return null;
  }
}

/* Where a student with nothing stored stands — the migration's own rules. */
function startingFor(db, st, F, phaseKey) {
  const stage = FROM_PHASE[phaseKey] || 'onboarding';
  if (stageOf(stage).auto) return { stage, status: null };
  const SENT = APPS.STAGES.findIndex(x => x.k === 'sent');
  const apps = F.apps || [];
  if (stage === 'applying') {
    const R = (F.facts && F.facts.docs) || { ok: 0, of: 10 };
    if (apps.some(a => Number(a.stage || 0) >= SENT || String(a.outcome || ''))) return { stage, status: 'submitted' };
    return { stage, status: R.ok >= R.of ? 'ready' : 'prep' };
  }
  if (stage === 'offers') {
    const sub = apps.filter(a => Number(a.stage || 0) >= SENT || String(a.outcome || ''));
    if (apps.some(a => String(a.outcome) === 'enrolled')) return { stage, status: 'accepted' };
    if (apps.some(a => String(a.outcome) === 'offer')) return { stage, status: 'uncond' };
    if (sub.length && sub.every(a => String(a.outcome) === 'rejected')) return { stage, status: 'rejected' };
    return { stage, status: 'waiting' };
  }
  /* visa */
  if (phaseKey === 'service' || phaseKey === 'departed') return { stage, status: 'approved' };
  const v = (F.facts && F.facts.visa) || {};
  if (v.decision === 'granted') return { stage, status: 'approved' };
  if (v.decision === 'refused') return { stage, status: 'refused' };
  const VR = (F.facts && F.facts.visaDocs) || { ok: 0, of: 6 };
  return { stage, status: VR.ok >= VR.of ? 'ready' : 'gathering' };
}

/* The grey second line under a status. */
function detailLine(stage, status, details, F) {
  const d = details || {};
  const day = x => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(x || '')); if (!m) return ''; return Number(m[3]) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1] + ' ' + m[1]; };
  if (stage === 'applying' && status === 'action' && d.university) return d.university + ' · ' + (d.request || '');
  if (stage === 'applying') {
    const n = (F.apps || []).length, SENT = APPS.STAGES.findIndex(x => x.k === 'sent');
    const s = (F.apps || []).filter(a => Number(a.stage || 0) >= SENT || String(a.outcome || '')).length;
    return n ? s + ' of ' + n + ' applications submitted' : '';
  }
  if (stage === 'offers' && status === 'cond' && d.university) return d.university + ' · conditions by ' + day(d.deadline);
  if (stage === 'offers' && status === 'uncond' && d.university) return d.university + ' · decide by ' + day(d.deadline);
  if (stage === 'offers' && status === 'accepted' && d.university) return d.university;
  if (stage === 'offers') { const o = (F.apps || []).filter(a => APPS.hadOffer(a.outcome)).length; return o ? o + (o === 1 ? ' offer' : ' offers') + ' in' : ''; }
  if (stage === 'visa' && status === 'booked' && d.appointmentAt) return day(d.appointmentAt) + ' · ' + (d.centre || '');
  if (stage === 'visa' && status === 'more' && d.requested) return d.requested;
  if (stage === 'visa' && status === 'refused' && d.reason) return d.reason;
  if (stage === 'visa') { const VR = (F.facts && F.facts.visaDocs) || { ok: 0, of: 6 }; return VR.ok + ' of ' + VR.of + ' visa documents ok'; }
  return '';
}

/**
 * The stage and status of one student as the Students list shows them.
 * `phaseKey` is TASKS.phaseOf(...).key, passed in by callers that have it.
 */
function current(db, st, now, phaseKey) {
  const stored = readStored(st);
  const F = factsFor(db, st, now);
  let skips = new Set();
  try { skips = skipsFrom(require('./alerts.js').stagesFor(db, st)); } catch (e) { skips = new Set(); }
  let key, status = null, hold = null, v = 0, migrated = false;
  if (stored) {
    key = stored.key; status = stored.status || null; hold = stored.hold || null; v = Number(stored.v || 0); migrated = !!stored.migrated;
  } else {
    let pk = phaseKey;
    if (!pk) { try { pk = (TASKS.phaseOf(db, st, now) || {}).key; } catch (e) { pk = 'enrolled'; } }
    const s0 = startingFor(db, st, F, pk || 'enrolled');
    key = s0.stage;
    if (s0.status) status = { key: s0.status, source: 'manual', by: 'Migration', at: '', note: '', details: {} };
  }
  const S = stageOf(key);
  let out;
  if (S.auto && (!status || status.source !== 'override')) {
    const a = autoStatus(key, F) || { key: firstStatus(key), detail: '' };
    out = { key: a.key, source: 'auto', from: a.from || S.from, by: '', at: '', note: '', details: {}, detail: a.detail };
    if (a.letters) out.letters = a.letters;
  } else {
    const k = status && statusOf(key, status.key) ? status.key : firstStatus(key);
    out = { key: k, source: status ? status.source : 'manual', from: S.from || '', by: status ? status.by || '' : '', at: status ? status.at || '' : '',
      note: status ? status.note || '' : '', details: (status && status.details) || {}, detail: '' };
    if (S.auto) { const a = autoStatus(key, F); out.detail = a ? a.detail : ''; out.autoKey = a ? a.key : ''; if (a && a.from) out.from = a.from; }
    else out.detail = detailLine(key, k, out.details, F);
  }
  const meta = statusOf(key, out.key);
  out.label = meta.label; out.color = meta.color; out.ends = ENDS[key] === out.key;
  const res = {
    stageKey: key, stageLabel: S.label, stageIndex: stageAt(key) + 1, of: STAGES.length,
    status: out, onHold: hold, skips: [...skips], v, stored: !!stored, migrated,
  };
  /* Only the dialogs need the student's universities; computed when read. */
  Object.defineProperty(res, 'universities', { enumerable: true, configurable: true, get() { return (F.list || []).map(r => ({ progId: String(r.prog_id), university: r.university || '', program: r.program || '' })); } });
  return res;
}

/*
 * Patch 355: whose move each status is, and the one next step — the compact
 * Students list's third column. 'us' is Glovels (amber), 'stu' the student
 * (blue), 'ext' a university or the visa office (violet), 'done' the stage
 * is finished — still Glovels's move: move the file on (green). A null text
 * means "Move to <the next stage the package does not skip>".
 */
const NEXT = {
  onboarding: { pending: ['us', 'Welcome call to make'], called: ['us', 'File to open'], opened: ['done', null] },
  profile: { student: ['stu', 'Documents to upload'], check: ['us', 'Documents to check'], reupload: ['stu', 'Documents to re-upload'], verified: ['done', null] },
  shortlist: { building: ['us', 'Shortlist to send'], sent: ['stu', 'Choice of universities'], approved: ['done', null] },
  writing: { drafting: ['us', 'SOP draft to finish'], review: ['stu', 'Comments on the SOP draft'], recommender: ['ext', 'Signature from the recommender'], final: ['done', null] },
  applying: { prep: ['us', 'Applications to prepare'], ready: ['us', 'Applications to submit'], submitted: ['ext', 'Decisions on the applications'], action: ['us', 'University\u2019s request to answer'] },
  offers: { waiting: ['ext', 'Decisions on the applications'], cond: ['stu', 'Decision on the offer'], uncond: ['stu', 'Decision on the offer'], accepted: ['done', null], rejected: ['us', 'Next option to discuss'] },
  visa: { gathering: ['stu', 'Visa documents to provide'], ready: ['us', 'Visa file to submit'], booked: ['ext', 'Appointment to attend'], submitted: ['ext', 'Decision on the visa'], more: ['us', 'Extra documents to send'], approved: ['done', 'Pre-departure briefing'], refused: ['us', 'Appeal or reapply to discuss'] },
};
const shortDay = x => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(x || '')); return m ? Number(m[3]) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1] : ''; };
function nextFor(view) {
  if (!view || !view.stageKey) return null;
  if (view.onHold) return { who: 'us', label: 'Glovels', what: 'On hold \u2014 resume when ready' };
  const key = view.status && view.status.key;
  const row = (NEXT[view.stageKey] || {})[key] || ['us', ''];
  const who = row[0];
  let what = row[1];
  if (what === null) {
    const skips = view.skips || [];
    let nk = null;
    for (let i = stageAt(view.stageKey) + 1; i < STAGE_KEYS.length; i++) if (!skips.includes(STAGE_KEYS[i])) { nk = STAGE_KEYS[i]; break; }
    what = nk ? 'Move to ' + stageOf(nk).label : 'Close the file as Completed';
  }
  if (view.stageKey === 'visa' && key === 'booked') {
    const at = shortDay(((view.status || {}).details || {}).appointmentAt);
    if (at) what = 'Appointment on ' + at;
  }
  /* Patch 357: in Writing, with the letters, the next step comes from them. */
  if (view.stageKey === 'writing' && view.status && view.status.letters) {
    const L2 = view.status.letters;
    if (key === 'drafting') what = L2.missing ? 'Letters to add and finish' : 'Letters to finish';
    if (key === 'review') what = 'Answer on the letters';
  }
  const label = who === 'ext' ? (view.stageKey === 'visa' ? 'Visa office' : view.stageKey === 'writing' ? 'Recommender' : 'Universities') : who === 'stu' ? 'Student' : 'Glovels';
  return { who, label, what };
}

module.exports = { STAGES, STAGE_KEYS, STATUSES, ENDS, REQUESTS, CENTRES, FROM_PHASE, NEXT, stageAt, stageOf, statusOf, firstStatus, readStored, skipsFrom, factsFor, autoStatus, startingFor, detailLine, current, nextFor };
