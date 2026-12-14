'use strict';
/*
 * Patch 356: LETTERS & CV — the items Glovels writes for a student.
 *
 * "Glovels staff write each student's SOP, LORs, motivation letters and
 * Academic CV, and every one must be approved by a second person before the
 * student sees it." (Letters & CV, Reviews and My writing — Development
 * requirements, 12 Dec 2026.)
 *
 * An ITEM is one SOP, one motivation letter, one LOR (one per recommender) or
 * the student's one Academic CV. It belongs to the student, not to a
 * university, and lists the universities it is used for. This file holds the
 * rules — the statuses, who may move what, what an upload does, the due date
 * and the words the screens show — with no database and no HTTP, so the rules
 * are tested on their own and every screen and route asks the same function.
 *
 * Statuses: tostart → drafting → review → student → (lor: recommender) → final;
 * a send-back returns review → drafting, the student's changes return
 * student → revising, and a final item can be reopened to revising.
 */

const DAYS = require('./days');

const TYPES = {
  sop: { tag: 'SOP', name: 'Statement of purpose', long: 'Statement of Purpose', slot: 'sop' },
  ml: { tag: 'ML', name: 'Motivation letter', long: 'Motivation letter', slot: '' },
  lor: { tag: 'LOR', name: 'Letter of recommendation', long: 'Letter of recommendation', slot: 'lor' },
  cv: { tag: 'CV', name: 'Academic CV', long: 'Academic CV', slot: 'cv' },
};
const TYPE_KEYS = Object.keys(TYPES);

/* who: whose move it is — writer, reviewer, student, recommender, done. The
   colour follows it: amber Glovels (the writer), blue the student, violet the
   reviewer or the recommender, green done. */
const STATUSES = [
  { key: 'tostart', label: 'To start', who: 'writer', next: 'Draft to start' },
  { key: 'drafting', label: 'Drafting', who: 'writer', next: 'Draft to finish' },
  { key: 'review', label: 'In review', who: 'reviewer', next: 'Draft to approve' },
  { key: 'student', label: 'With student', who: 'student', next: 'Reply awaited' },
  { key: 'revising', label: 'Revising', who: 'writer', next: 'Changes to make' },
  { key: 'recommender', label: 'With recommender', who: 'recommender', next: 'Signature awaited', lorOnly: true },
  { key: 'final', label: 'Final', who: 'done', next: 'Ready for the application' },
];
const ST = Object.fromEntries(STATUSES.map(s => [s.key, s]));
const COLOUR = { writer: 'us', reviewer: 'rev', student: 'stu', recommender: 'rev', done: 'done' };
const WHO_SAID = { writer: 'Glovels', reviewer: 'Reviewer', student: 'Student', recommender: 'Recommender', done: 'Done' };

const VIA = { conversation: 'Conversation', whatsapp: 'WhatsApp', phone: 'phone', meeting: 'a meeting', partner: 'partner agency' };
const VIA_SAID = { conversation: 'via Conversation', whatsapp: 'via WhatsApp', phone: 'via phone', meeting: 'in a meeting', partner: 'via partner agency' };

const SEND_BACK_MAX = 800;
const ASK_MAX = 600;
const COMMENT_MAX = 2000;
const RECOMMENDER_MAX = 120;
const DUE_BEFORE = 10;
const WAIT_FROM = 3;
const MAX_BYTES = 10 * 1024 * 1024;

const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
const oneLine = (v, n) => clean(v, n).replace(/\s+/g, ' ');
const isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/* --------------------------------------------------------------- the file */
/**
 * What an upload is allowed to be, from its name and its first bytes. A PDF
 * starts "%PDF", a .docx is a zip ("PK"), an old .doc is an OLE file. The
 * extension alone would let a renamed picture through.
 */
function fileProblem(name, data) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (!['pdf', 'doc', 'docx'].includes(ext)) return { status: 415, error: 'Upload a PDF or Word file' };
  const b = data || Buffer.alloc(0);
  if (b.length > MAX_BYTES) return { status: 413, error: 'The file is over 10 MB' };
  if (!b.length) return { status: 400, error: 'No file arrived. Try again.' };
  const head = b.slice(0, 8);
  const ok = ext === 'pdf' ? head.slice(0, 4).toString('latin1') === '%PDF'
    : ext === 'docx' ? head[0] === 0x50 && head[1] === 0x4b
    : head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0;
  if (!ok) return { status: 415, error: 'Upload a PDF or Word file' };
  return null;
}

/* --------------------------------------------------------- the item, read */
const latest = it => (it.data.versions || [])[(it.data.versions || []).length - 1] || null;
const lastApproved = it => (it.data.versions || []).slice().reverse().find(v => v.approvedAt) || null;
/** The latest version is approved (what With student and Final need). */
const latestApproved = it => { const v = latest(it); return !!(v && v.approvedAt); };
/** After a send-back or the student's changes: a new version is needed first. */
const needsNew = it => {
  const v = latest(it);
  const after = Number(it.data.needNewAfter || 0);
  return !!after && (!v || Number(v.n) <= after);
};

function nameOf(it) {
  if (it.type === 'lor') return it.data.recommender || 'Recommender not set';
  return TYPES[it.type].name;
}
/** "Statement of Purpose", "LOR · Prof. S Rao" — for messages and history. */
function itemSaid(it) {
  if (it.type === 'lor') return 'LOR' + (it.data.recommender ? ' · ' + it.data.recommender : '');
  return TYPES[it.type].long;
}
const code = it => 'W-' + (100 + Number(it.id));

/* ------------------------------------------------------------- due dates */
/**
 * The item's due date: 10 days before the earliest deadline among its
 * universities, unless somebody set it by hand. `deadlineOf(progId)` gives a
 * university's next deadline as YYYY-MM-DD (or '').
 */
function dueOf(it, deadlineOf, today) {
  const t = today || DAYS.istDay(Date.now());
  const ds = (it.data.unis || []).map(p => deadlineOf(p)).filter(isDay).sort();
  const deadline = ds[0] || '';
  let date = '', source = 'none';
  if (isDay(it.data.dueOverride)) { date = it.data.dueOverride; source = 'hand'; }
  else if (deadline) { date = DAYS.addDays(deadline, -DUE_BEFORE); source = 'auto'; }
  const days = date ? DAYS.daysBetweenDays(t, date) : null;   // >0 in the future
  return { date, source, deadline, days,
    late: it.status !== 'final' && days != null && days < 0,
    soon: it.status !== 'final' && days != null && days >= 0 && days <= 7 };
}

/* ------------------------------------------------------------ permissions */
/**
 * Who someone is to one item. `who` = { id, role }, `st` = the student row.
 * Admins are admins, except that nobody — an admin included — approves work
 * they wrote.
 */
function rolesOf(who, st, it) {
  const id = Number(who && who.id);
  const admin = !!who && who.role === 'admin';
  const counsellor = !!st && !!st.counsellor_id && Number(st.counsellor_id) === id;
  const writer = !!it && !!it.writer_id && Number(it.writer_id) === id;
  const reviewer = !!it && !!it.reviewer_id && Number(it.reviewer_id) === id;
  return { admin, counsellor, writer, reviewer };
}
/** Did `who` upload a version since the last approval (or the signed copy)? */
function uploadedSinceApproval(it, who) {
  const id = Number(who && who.id);
  if (!id) return false;
  const vs = (it.data && it.data.versions) || [];
  let from = 0;
  vs.forEach((v, i) => { if (v.approvedAt) from = i + 1; });
  return vs.slice(from).some(v => Number(v.byId) === id);
}
function can(who, st, it) {
  const R = rolesOf(who, st, it);
  const manage = R.admin || R.counsellor;
  /* Nobody approves a version they uploaded, whatever their seat now. */
  const own = !!it && uploadedSinceApproval(it, who);
  return {
    manage,                                         // add, writer, reviewer, due date, recommender
    upload: R.admin || R.writer,
    send: R.admin || R.writer,
    approve: (R.admin || R.reviewer) && !R.writer && !own,
    ownUpload: own,
    answer: R.admin || R.counsellor || R.writer,    // student approved / asked for changes / signed copy received
    reopen: R.admin || R.counsellor,
    comment: R.admin || R.counsellor || R.writer || R.reviewer,
    see: R.admin || R.counsellor || R.writer || R.reviewer,
    roles: R,
  };
}

/* ------------------------------------------------------------- the moves */
const NO = (status, error) => ({ ok: false, status, error });

/**
 * Whether `who` may move `it` to `to`, and what that move is. Returns
 * { ok, action } or { ok:false, status, error } — the error is the sentence
 * the screens show as is. `names` = { reviewer, writer } display names.
 *
 * The action names the route's work: draft, send, approve, sendback, asked,
 * approved (student approved → final), torecommender, signed, reopen.
 */
function planMove(who, st, it, to, opts) {
  const o = opts || {};
  const C = can(who, st, it);
  const from = it.status;
  const revName = (o.names && o.names.reviewer) || 'The reviewer';
  if (!ST[to]) return NO(422, 'There is no such status.');
  if (to === 'recommender' && it.type !== 'lor') return NO(422, 'Only a LOR goes to a recommender.');
  if (to === from) return NO(422, 'It is already ' + ST[to].label + '.');

  /* The approval gate first: nothing reaches the student or becomes Final
     unless the latest version was approved. */
  const gate = () => {
    if (!latest(it)) return NO(422, 'Upload version 1 first');
    if (!latestApproved(it)) return NO(422, revName + ' has to approve this version first');
    return null;
  };

  if (to === 'drafting') {
    if (from === 'tostart') return C.send ? { ok: true, action: 'draft' } : NO(403, 'Only the writer or an admin can do that.');
    if (from === 'review') {
      if (!C.approve) return NO(403, C.roles.writer || C.ownUpload ? 'You cannot review your own work.' : 'Only the reviewer or an admin can send it back.');
      if (!clean(o.note, SEND_BACK_MAX)) return NO(422, 'Say what needs changing');
      if (o.version == null || o.version === '') return NO(422, 'Say which version you are sending back.');
      if (latest(it) && Number(o.version) !== Number(latest(it).n))
        return NO(409, 'Version ' + o.version + ' is no longer the latest — version ' + latest(it).n + ' is waiting for review.');
      return { ok: true, action: 'sendback' };
    }
    return NO(422, 'It cannot go back to Drafting from ' + ST[from].label + '.');
  }
  if (to === 'review') {
    if (!['drafting', 'revising'].includes(from)) {
      if (from === 'tostart') return NO(422, 'Upload version 1 first');
      return NO(422, 'It cannot be sent for review from ' + ST[from].label + '.');
    }
    if (!C.send) return NO(403, 'Only the writer or an admin can send it for review.');
    if (!latest(it)) return NO(422, 'Upload version 1 first');
    if (!it.writer_id || !it.reviewer_id) return NO(422, 'Set who it is assigned to and the reviewer first');
    if (Number(it.writer_id) === Number(it.reviewer_id)) return NO(422, 'The reviewer cannot be the person writing it');
    if (needsNew(it)) return NO(422, 'Upload the changed version first');
    const la = lastApproved(it), v = latest(it);
    if (from === 'revising' && la && Number(v.n) <= Number(la.n)) return NO(422, 'Upload the changed version first');
    return { ok: true, action: 'send' };
  }
  if (to === 'student') {
    if (from !== 'review') { const g = gate(); if (g) return g; return NO(422, 'It goes to the student when the reviewer approves it.'); }
    if (!C.approve) return NO(403, C.roles.writer || C.ownUpload ? 'You cannot approve your own work. The reviewer cannot be the writer.' : revName + ' has to approve this version first');
    if (!latest(it)) return NO(422, 'Upload version 1 first');
    if (o.version == null || o.version === '') return NO(422, 'Say which version you are approving.');
    if ( Number(o.version) !== Number(latest(it).n))
      return NO(409, 'Version ' + o.version + ' is no longer the latest — version ' + latest(it).n + ' is waiting for review.');
    return { ok: true, action: 'approve' };
  }
  if (to === 'revising') {
    if (from === 'student') {
      if (!C.answer) return NO(403, 'Only the counsellor, the writer or an admin records the student’s answer.');
      if (!clean(o.note, ASK_MAX)) return NO(422, 'Write what the student asked for.');
      if (!VIA[o.via]) return NO(422, 'Say how the student answered.');
      return { ok: true, action: 'asked' };
    }
    if (from === 'final') return C.reopen ? { ok: true, action: 'reopen' } : NO(403, 'Only the counsellor or an admin can reopen a final item.');
    return NO(422, 'It cannot move to Revising from ' + ST[from].label + '.');
  }
  if (to === 'recommender') {
    const g = gate(); if (g) return g;
    if (from !== 'student') return NO(422, 'It goes to the recommender after the student approves it.');
    if (!C.answer) return NO(403, 'Only the counsellor, the writer or an admin records the student’s answer.');
    if (!it.data.recommender) return NO(422, 'Name the recommender first');
    if (!VIA[o.via]) return NO(422, 'Say how the student answered.');
    return { ok: true, action: 'torecommender' };
  }
  if (to === 'final') {
    if (from === 'recommender') return C.answer ? { ok: true, action: 'signed' } : NO(403, 'Only the counsellor, the writer or an admin can mark it final.');
    const g = gate(); if (g) return g;
    if (from !== 'student') return NO(422, 'It becomes Final after the student approves it.');
    if (it.type === 'lor') return NO(422, 'A LOR goes to the recommender to sign before it is final.');
    if (!C.answer) return NO(403, 'Only the counsellor, the writer or an admin records the student’s answer.');
    if (!VIA[o.via]) return NO(422, 'Say how the student answered.');
    return { ok: true, action: 'approved' };
  }
  if (to === 'tostart') return NO(422, 'An item does not go back to To start.');
  return NO(422, 'That move is not allowed.');
}

/* ---------------------------------------------------------------- uploads */
/**
 * What an upload does in each status (section 5). Returns
 * { ok, to, signed, message(reviewerName) } or a refusal.
 */
function planUpload(who, st, it) {
  const C = can(who, st, it);
  if (!C.upload) return NO(403, 'Only the writer or an admin uploads a version.');
  if (it.status === 'final') return NO(422, 'This is final. Reopen it first.');
  const n = (it.data.versions || []).length + 1;
  const rev = nm => nm || 'the reviewer';
  switch (it.status) {
    case 'tostart': return { ok: true, n, to: 'drafting', say: nm => 'Version ' + n + ' uploaded · Drafting · send it to ' + rev(nm) + ' when ready' };
    case 'drafting':
    case 'revising': return { ok: true, n, to: it.status, say: nm => 'Version ' + n + ' uploaded · send it to ' + rev(nm) + ' for review when ready' };
    case 'review': return { ok: true, n, to: 'review', inReview: true, say: nm => 'Version ' + n + ' uploaded · ' + rev(nm) + ' will review this version' };
    case 'student': return { ok: true, n, to: 'revising', say: nm => 'Version ' + n + ' uploaded · back to Revising; it needs ' + rev(nm) + '’s approval again' };
    case 'recommender': return { ok: true, signed: true, to: 'final', say: () => 'Signed copy uploaded · Final · filed under Documents' };
    default: return NO(422, 'That cannot be uploaded now.');
  }
}
function uploadLabel(it) {
  if (it.status === 'final') return '';
  if (it.status === 'recommender') return 'Upload signed';
  const n = (it.data.versions || []).length;
  return 'Upload v' + (n + 1);
}
/** The upload button is filled when uploading is the next step. */
function uploadIsNext(it) {
  if (it.status === 'tostart') return true;
  if (it.status === 'recommender') return true;
  if (['drafting', 'revising'].includes(it.status) && (needsNew(it) || !latest(it))) return true;
  if (it.status === 'revising') { const la = lastApproved(it), v = latest(it); if (la && v && Number(v.n) <= Number(la.n)) return true; }
  return false;
}

/* -------------------------------------------------------------- next step */
/** The grey "who · what" under the status pill. */
function nextOf(it, names, today) {
  const s = ST[it.status];
  const who = s.who === 'writer' ? (names.writer || 'Unassigned')
    : s.who === 'reviewer' ? (names.reviewer || 'No reviewer')
    : WHO_SAID[s.who];
  let what = s.next;
  if (it.status === 'tostart' && !it.writer_id) what = 'Unassigned';
  if ((it.status === 'student' || it.status === 'recommender')) {
    const since = it.status === 'student' ? it.data.sharedAt : it.data.recommenderAt;
    const d = since ? DAYS.daysBetweenDays(DAYS.istDay(since), today || DAYS.istDay(Date.now())) : 0;
    /* "With student · shared N days ago" from day 3 (section 11.1). */
    if (d >= WAIT_FROM) what = it.status === 'student' ? 'shared ' + d + ' days ago' : 'waiting ' + d + ' days';
  }
  if (['drafting', 'revising'].includes(it.status) && needsNew(it)) what = 'Changes to make';
  return { who, what, colour: COLOUR[s.who], whoKey: s.who, unassigned: s.who === 'writer' && !it.writer_id };
}

/** The one or two buttons for the next step (4.5), as [action, label, kind]. */
function buttonsOf(it, names, C) {
  const out = [];
  const up = uploadLabel(it);
  const rv = names.reviewer || 'the reviewer', wr = names.writer || 'the writer';
  switch (it.status) {
    case 'tostart':
      if (C.upload) out.push(['upload', up, 'pri']);
      if (C.send) out.push(['draft', 'Mark as drafting', '']);
      break;
    case 'drafting':
    case 'revising':
      if (!latest(it) || needsNew(it) || (it.status === 'revising' && lastApproved(it) && Number(latest(it).n) <= Number(lastApproved(it).n))) {
        if (C.upload) out.push(['upload', up, 'pri']);
        if (C.send && latest(it)) out.push(['send', 'Send to ' + rv + ' for review', 'dis']);
      } else if (C.send) out.push(['send', 'Send to ' + rv + ' for review', 'pri']);
      break;
    case 'review':
      if (C.approve) { out.push(['approve', 'Approve and send to the student', 'pri']); out.push(['sendback', 'Send back to ' + wr, '']); }
      break;
    case 'student':
      if (C.answer) {
        out.push(it.type === 'lor' ? ['torecommender', 'Student approved · send to recommender', 'pri'] : ['approved', 'Student approved · mark final', 'pri']);
        out.push(['asked', 'Student asked for changes', '']);
      }
      break;
    case 'recommender':
      if (C.answer) out.push(['signed', 'Signed copy received · mark final', 'pri']);
      break;
    case 'final':
      if (C.reopen) out.push(['reopen', 'Reopen', '']);
      break;
  }
  return out;
}

/* -------------------------------------------- what the shortlist asks for */
/**
 * The items a student is missing. `asks` = [{ progId, sop, ml, lors }] for
 * every university on the office's list (catalogue fields), `items` the
 * student's items. Every list needs a CV; each university needs an SOP or
 * a motivation letter if it asks, and as many LORs as it asks.
 *
 * Returns [{ type, unis: [progId] }] — one row per thing missing.
 */
function missingOf(asks, items) {
  const out = [];
  const covers = (it, p) => (it.data.unis || []).map(String).includes(String(p));
  const of = t => items.filter(it => it.type === t);
  ['sop', 'ml'].forEach(t => {
    const need = asks.filter(a => a[t] && !of(t).some(it => covers(it, a.progId))).map(a => String(a.progId));
    if (need.length) out.push({ type: t, unis: need });
  });
  /* LORs: the k-th missing letter is wanted by every university that asks
     for more than it has, by at least k. */
  const gap = asks.map(a => ({ p: String(a.progId), g: Math.max(0, Number(a.lors || 0) - of('lor').filter(it => covers(it, a.progId)).length) }));
  const most = Math.max(0, ...gap.map(x => x.g));
  for (let k = 1; k <= most; k++) out.push({ type: 'lor', unis: gap.filter(x => x.g >= k).map(x => x.p) });
  if (asks.length && !of('cv').length) out.push({ type: 'cv', unis: asks.map(a => String(a.progId)) });
  return out;
}

/* ------------------------------------------------------------- the summary */
/**
 * The numbers the header, the section link and the journey card show.
 * total = items + missing; notStarted = To start items + missing rows.
 */
function countsOf(items, missing, deadlineOf, today) {
  const fin = items.filter(it => it.status === 'final').length;
  let late = 0;
  items.forEach(it => { if (dueOf(it, deadlineOf, today).late) late++; });
  const notStarted = items.filter(it => it.status === 'tostart').length + missing.length;
  const inProgress = items.filter(it => !['tostart', 'final'].includes(it.status)).length;
  return { final: fin, total: items.length + missing.length, items: items.length, missing: missing.length, late, notStarted, inProgress };
}

/** Open items first by due date (no date last), Final items last. */
function order(items, deadlineOf, today) {
  const key = it => { const d = dueOf(it, deadlineOf, today).date; return d || '9999-99-99'; };
  return items.slice().sort((a, b) => (a.status === 'final') - (b.status === 'final')
    || key(a).localeCompare(key(b)) || Number(a.id) - Number(b.id));
}

/* ------------------------------------------------------------ checks */
/*
 * Patch 360 (section 9): checks on the text of a version, against the
 * student's profile and the item's universities. They only warn; they never
 * block sending or approval. A fact the profile does not hold is a grey
 * "cannot be checked" line, not a warning.
 *
 *   ctx = { unis: [{ name, short, words }], others: [name], profile: { start, end, cgpa, english, englishTest }, recommender }
 */
const norm = s => String(s || '').toLowerCase().replace(/[\u2010-\u2015]/g, '-').replace(/\s+/g, ' ').trim();
const PAGE_LIMIT = { lor: 2, cv: 3 };
function named(text, u) {
  const t = norm(text);
  return [u.name, u.short].filter(Boolean).some(n => norm(n).length > 2 && t.includes(norm(n)));
}
function checksOf(it, txt, ctx) {
  if (!txt) return null;
  if (txt.unreadable) return { unreadable: true, list: [], warnings: 0, flags: [] };
  const list = [], flags = [];
  const warn = text => list.push({ state: 'warn', text });
  const ok = text => list.push({ state: 'ok', text });
  const grey = text => list.push({ state: 'grey', text });
  const paras = txt.paras || [];
  const all = paras.join('\n');
  const C = ctx || {};
  /* Length */
  if (it.type === 'sop' || it.type === 'ml') {
    const lims = (C.unis || []).map(u => Number(u.words) || 0).filter(n => n > 0);
    const lim = lims.length ? Math.min(...lims) : 0;
    if (lim) (txt.words > lim ? warn : ok)(txt.words + ' of ' + lim + ' words');
    else grey(txt.words + ' words · no word limit on the catalogue');
  } else {
    const lim = PAGE_LIMIT[it.type];
    const pg = Number(txt.pages || 1);
    if (pg > lim) warn(pg + ' pages · over the limit'); else ok(pg + (pg === 1 ? ' page' : ' pages'));
  }
  /* The universities */
  if (it.type === 'cv') {
    const hit = (C.others || []).concat((C.unis || []).map(u => u.name)).find(n => n && norm(all).includes(norm(n)));
    if (hit) { warn('Names ' + hit + ' · one CV is used for every application'); flags.push(hit); }
    else ok('Names no university');
  } else {
    const missing = (C.unis || []).filter(u => !named(all, u));
    missing.forEach(u => warn('Does not name ' + u.name));
    if ((C.unis || []).length && !missing.length) ok('Names ' + C.unis.map(u => u.name).join(', '));
    const mine = (C.unis || []).map(u => norm(u.name));
    /* An item not yet for any university (a general SOP) has nothing to be
       "another" university to. */
    if ((C.unis || []).length) (C.others || []).filter(n => n && !mine.some(m => m.includes(norm(n)) || norm(n).includes(m))).forEach(n => {
      const i = paras.findIndex(p => norm(p).includes(norm(n)));
      if (i >= 0) { warn('Names ' + n + ' in paragraph ' + (i + 1) + ' · this letter is for ' + ((C.unis || [])[0] ? C.unis[0].name : 'another university')); flags.push(n); }
    });
  }
  /* Profile facts: study years, CGPA, English score */
  const P = C.profile || {};
  const yr = /\b((?:19|20)\d{2})\s*(?:-|\u2013|—|to)\s*((?:19|20)\d{2})\b/.exec(all.replace(/[\u2010-\u2015]/g, '-'));
  if (yr) {
    if (P.start && P.end) {
      if (yr[1] !== String(P.start) || yr[2] !== String(P.end)) { warn('Says ' + yr[1] + '\u2013' + yr[2] + ' · the profile says ' + P.start + '\u2013' + P.end); flags.push(yr[0]); }
      else ok('Study years match the profile');
    } else grey('Study years ' + yr[1] + '\u2013' + yr[2] + ' cannot be checked · not on the profile');
  }
  const cg = /\bCGPA\b(?:\s*(?:of|is|:|was))?\s*(\d{1,2}(?:\.\d{1,2})?)/i.exec(all) || /(\d{1,2}\.\d{1,2})\s*(?:\/\s*10\s*)?CGPA/i.exec(all);
  if (cg) {
    if (P.cgpa) { if (Math.abs(Number(cg[1]) - Number(P.cgpa)) > 0.001) { warn('Says CGPA ' + cg[1] + ' · the profile says ' + P.cgpa); flags.push(cg[0].trim()); } else ok('CGPA matches the profile'); }
    else grey('CGPA ' + cg[1] + ' cannot be checked · not on the profile');
  }
  const en = /\b(IELTS|TOEFL|PTE|Duolingo)\b[^0-9]{0,20}(\d{1,3}(?:\.\d)?)/i.exec(all);
  if (en) {
    if (P.english && P.englishTest && norm(P.englishTest).includes(en[1].toLowerCase())) {
      if (Math.abs(Number(en[2]) - Number(P.english)) > 0.001) { warn('Says ' + en[1].toUpperCase() + ' ' + en[2] + ' · the profile says ' + P.english); flags.push(en[0].trim()); }
      else ok(en[1].toUpperCase() + ' score matches the profile');
    } else grey(en[1].toUpperCase() + ' ' + en[2] + ' cannot be checked · not on the profile');
  }
  /* The recommender */
  if (it.type === 'lor') {
    const r = String(C.recommender || '').replace(/^(dr|prof|professor|mr|mrs|ms)\.?\s+/i, '').split(/[,(]/)[0].trim();
    const key = r.split(/\s+/).filter(w => w.length > 1).pop() || '';
    if (!key) grey('Recommender not set · cannot be checked');
    else if (norm(all).includes(norm(key))) ok('Recommender’s name found');
    else warn('Recommender’s name not found');
  }
  return { list, warnings: list.filter(x => x.state === 'warn').length, flags };
}
/** Paragraphs of the latest version, marked where they changed since the one before. */
function diffParas(cur, prev) {
  if (!cur || cur.unreadable) return null;
  const before = new Set(((prev && !prev.unreadable && prev.paras) || []).map(norm));
  const has = !!(prev && !prev.unreadable && prev.paras);
  return (cur.paras || []).map(p => ({ text: p, changed: has && !before.has(norm(p)) }));
}

/* ------------------------------------------------ the shortlist's asks */
/* Patch 357: what each university on the office's list asks for, read from
   the catalogue — shared by the routes, the Writing status and the board. */
const officeRows = (db, sid) => (db.getShortlist(sid) || []).filter(r => !['student', 'held'].includes(String(r.added_by || '')));
function asksOfProg(p) {
  const r = (p && p.reqs) || {};
  return { sop: r.sopNeeded === true, ml: r.mlNeeded === true, lors: Math.max(0, Math.min(3, Number(r.lorCount) || 0)), words: Number(r.wordLimit) || 0 };
}
function progOf(db, UNIS, pid) {
  try { const r = db.programme(String(pid)); return r ? UNIS.fromRow(r) : null; } catch (e) { return null; }
}
/** { items, missing, open } for one student: everything Writing reads. */
function factsOf(db, UNIS, sid) {
  const items = (db.lettersFor ? db.lettersFor(sid) : []) || [];
  if (!items.length) return { items, missing: [], any: false };
  const asks = officeRows(db, sid).map(r => Object.assign({ progId: String(r.prog_id) }, asksOfProg(progOf(db, UNIS, r.prog_id))));
  return { items, missing: missingOf(asks, items), any: true };
}
/**
 * Status in Writing "from the letters" (section 6): Final when every item
 * is Final; With recommender when every open item is with a recommender;
 * With student for review when every open item is with the student or a
 * recommender; otherwise Drafting (an item is the writer's or reviewer's
 * move, or something is missing).
 */
function writingStatus(f) {
  const open = f.items.filter(it => it.status !== 'final');
  const fin = f.items.length - open.length, of = f.items.length + f.missing.length;
  const detail = fin + ' of ' + of + ' final';
  if (!f.missing.length && !open.length) return { key: 'final', detail };
  if (!f.missing.length && open.every(it => it.status === 'recommender')) return { key: 'recommender', detail };
  if (!f.missing.length && open.every(it => it.status === 'student' || it.status === 'recommender')) return { key: 'review', detail };
  return { key: 'drafting', detail };
}

module.exports = {
  officeRows, asksOfProg, factsOf, writingStatus, checksOf, diffParas,
  TYPES, TYPE_KEYS, STATUSES, ST, COLOUR, VIA, VIA_SAID, SEND_BACK_MAX, ASK_MAX, COMMENT_MAX, RECOMMENDER_MAX,
  DUE_BEFORE, WAIT_FROM, MAX_BYTES,
  clean, oneLine, isDay, fileProblem, uploadedSinceApproval, latest, lastApproved, latestApproved, needsNew, nameOf, itemSaid, code,
  dueOf, rolesOf, can, planMove, planUpload, uploadLabel, uploadIsNext, nextOf, buttonsOf, missingOf, countsOf, order,
};
