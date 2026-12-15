'use strict';
/*
 * Patch 346: THE LEADS PAGE AS A DAILY WORK QUEUE.
 *
 * Spec: "Leads page redesign: Development requirements" (6 Dec 2026). The
 * page shows who to call next, keeps one history per lead, records why a lead
 * was lost, and makes archiving safe and reversible.
 *
 * Kept on the tables the book already had, so Leads command, the lead watch,
 * the alerts and the Organisation counts read the same rows:
 *
 *   enquiries.status       the ONE stage: new, contacted, interested,
 *                          converted, lost ("Not interested"). The old
 *                          'following' reads as contacted until the
 *                          migration rewrites it.
 *   enquiries.lost_reason  the close reason, from the fixed list below (the
 *                          old codes are read through OLD_REASON)
 *   enquiries.next_at / next_what   the next follow-up and what it is
 *   enquiries.close_*      who closed it, when, and their note
 *   enquiries.archive_*    why it was archived, by whom, and the lead a
 *                          duplicate was folded into (dup_of)
 *   lead_notes             contacts (kind call/whatsapp/email + outcome),
 *                          comments (kind comment; the old kind 'note' is
 *                          read as a comment), CLOSED entries, and history
 *                          lines (kind change)
 *   lead_changes           what one action did, so Undo can put it back
 *
 * The rules are checked here on every request; the page only mirrors them.
 * Nothing here sends anything to a lead (Converted uses the existing
 * conversion, which emails a NEW student their sign-in, as it always has).
 */

const STAGES = [
  { key: 'new', label: 'New', color: 'amber', def: 'Enquiry received; nobody has spoken to them yet.' },
  { key: 'contacted', label: 'Contacted', color: 'blue', def: 'We have reached them at least once (call, WhatsApp or email).' },
  { key: 'interested', label: 'Interested', color: 'purple', def: 'Has a target country and intake, and agreed to a counselling session.' },
  { key: 'converted', label: 'Converted', color: 'green', def: 'Bought a package or signed up — a student file exists.' },
  { key: 'lost', label: 'Not interested', color: 'grey', def: 'A real enquiry that didn’t go ahead. Asks for a reason.' },
];
const STAGE = Object.fromEntries(STAGES.map(s => [s.key, s]));
const REASONS = [
  ['budget', 'Budget too low'],
  ['not-eligible', 'Not eligible (marks, gap, English score)'],
  ['other-consultant', 'Chose another consultant'],
  ['no-response', 'No response after 3 tries'],
  ['later-intake', 'Plans for a later intake'],
  ['wrong-number', 'Wrong number / not a real enquiry'],
  ['other', 'Other'],
];
const REASON = Object.fromEntries(REASONS);
/* The reasons the book used before this release, read as the new ones. */
const OLD_REASON = { 'went-elsewhere': 'other-consultant', deferred: 'later-intake', 'changed-plan': 'other' };
const ARCH = { spam: 'Spam or advertising', test: 'Test entry', dup: 'Duplicate of another lead', legacy: 'Not recorded (before this release)' };
const HOW = { call: 'Call', whatsapp: 'WhatsApp', email: 'Email', meeting: 'Meeting' };
const OUTCOME = { spoke: 'Spoke', noanswer: 'No answer', wasent: 'WhatsApp sent', wrong: 'Wrong number' };
const CONTACT = new Set(['call', 'whatsapp', 'email', 'meeting']);
const COMMENTISH = new Set(['comment', 'note']);
const SOURCE_LABEL = {
  website: 'Website', blog: 'Blog', chat: 'Website chat', facebook: 'Facebook', instagram: 'Instagram',
  whatsapp: 'WhatsApp', google: 'Google', bing: 'Bing', youtube: 'YouTube', linkedin: 'LinkedIn', x: 'X',
  quora: 'Quora', reddit: 'Reddit', phone: 'Phone call', 'walk-in': 'Walk-in', referral: 'Referral', other: 'Other',
  'no-match': 'No match',
};
const MAX_TEXT = 2000;
const PAGE = 15;
/* Undo is offered for 6 seconds; the server allows a little longer for the
   request to arrive. */
const UNDO_MS = 15000;
const DAY = 864e5;

module.exports = function leadbook(x) {
  const { db, route, json, readJson, leadsOnly, enqRef, convertLead, live, DAYS, url, canMarket } = x;
  const profileLine = typeof x.profileLine === 'function' ? x.profileLine : () => '';
  const responded = typeof x.responded === 'function' ? x.responded : () => {};

  const today = () => DAYS.istDay(Date.now());
  const dayOf = v => {
    const s = String(v || '').trim();
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    return DAYS.istDay(s) || '';
  };
  const stageOf = e => {
    const s = String((e && e.status) || 'new');
    if (s === 'following') return 'contacted';
    return STAGE[s] ? s : 'new';
  };
  const reasonOf = e => {
    const r = String((e && e.lost_reason) || '');
    if (REASON[r]) return r;
    if (OLD_REASON[r]) return OLD_REASON[r];
    return r ? 'other' : '';
  };
  const isOpen = st => st !== 'converted' && st !== 'lost';

  /* Who could own a lead, and who can be @mentioned: the active counsellors
     and administrators. */
  const staffList = () => (db.activeCaseworkers() || []).map(p => ({ id: Number(p.id), name: String(p.name || '').trim(), role: p.role }))
    .filter(p => p.name).sort((a, b) => a.name.localeCompare(b.name));
  const allStaffMap = () => new Map((db.caseworkers() || []).map(p => [Number(p.id), p]));

  /* ---------------------------------------------------------- permissions */
  const isAdmin = s => !!s && s.role === 'admin';
  const owns = (s, e) => !!e.owner_id && Number(e.owner_id) === Number(s.id);
  /* Change the stage, log a contact, add a name: an admin, the owner, or
     anybody on an unassigned lead. */
  const canWork = (s, e) => isAdmin(s) || owns(s, e) || !e.owner_id;
  /* Handing a lead to somebody: an administrator — and the marketing level,
     whose job is handing leads to counsellors (3 Nov, owner). */
  const canAssign = s => isAdmin(s) || (s.role === 'editor' && canMarket(s));
  /* Patch 362 (owner, 15 Dec): the team transfers leads too. An admin (and
     the marketing level) any lead; the owner their own; anybody an
     unassigned one. Never an archived lead or one that became a student. */
  const canTransfer = (s, e) => !e.archived_at && stageOf(e) !== 'converted' && (canAssign(s) || owns(s, e) || !e.owner_id);
  const transferWhy = (s, e, people) => {
    if (canTransfer(s, e)) return '';
    if (e.archived_at) return 'An archived lead keeps its owner — restore it first';
    if (stageOf(e) === 'converted') return 'This lead became a student — change the counsellor on their student file';
    const o = people.get(Number(e.owner_id));
    return 'Only ' + (o ? o.name : 'its owner') + ' or an admin can transfer this lead';
  };
  const NOTE_MAX = 300;
  const canArchive = (s, e) => isAdmin(s) || owns(s, e);
  const canRestore = (s, e) => isAdmin(s) || owns(s, e) || (e.archive_by_id && Number(e.archive_by_id) === Number(s.id));
  /* A country admin's writes stay inside their countries, like their reads. */
  const inScope = (s, e) => scopeTest(s)(e);
  const SCOPE_NO = 'That lead is outside your countries.';
  const workRefusal = (e, people) => {
    const o = people.get(Number(e.owner_id));
    return 'This lead is ' + (o ? o.name + '’s' : 'somebody else’s') + ' — only they or an admin can change it. You can still add a comment.';
  };
  /* A counsellor sees the whole book (spec: "See all leads, counts, Archived
     tab — yes" for everybody). A country admin keeps their countries: their
     own leads, and the others for their destinations. */
  const scopeTest = s => {
    if (isAdmin(s)) return () => true;
    const sc = (db.scopeOf ? db.scopeOf(s) || [] : []).map(c => String(c).toUpperCase());
    if (!sc.length) return () => true;
    const COUNTRIES = x.countryCode || (v => String(v || '').trim().toUpperCase());
    return e => owns(s, e) || sc.includes(COUNTRIES(e.destination));
  };

  /* ----------------------------------------------------- one lead, shaped */
  /* Per lead, from the thread: the last contact, the latest comment or
     contact note, and whether a CLOSED entry exists. One pass over every
     note, not one query per lead. */
  function threadInfo(notes) {
    const out = new Map();
    notes.forEach(n => {
      const k = Number(n.lead_id);
      let o = out.get(k);
      if (!o) { o = { last: null, latest: null, contacts: 0, closed: false }; out.set(k, o); }
      const kind = String(n.kind || '');
      if (CONTACT.has(kind)) {
        o.contacts++;
        if (!o.last || String(n.created_at) >= String(o.last.created_at)) o.last = n;
      }
      if (kind === 'closed') o.closed = true;
      if (CONTACT.has(kind) || COMMENTISH.has(kind)) {
        if (!o.latest || String(n.created_at) > String(o.latest.created_at)
          || (String(n.created_at) === String(o.latest.created_at) && Number(n.id) > Number(o.latest.id))) o.latest = n;
      }
    });
    return out;
  }
  const contactLabel = n => (HOW[n.kind] || n.kind).toUpperCase() + (n.outcome ? ' · ' + (OUTCOME[n.outcome] || n.outcome).toUpperCase() : '');
  const entryLabel = n => {
    const k = String(n.kind || '');
    if (CONTACT.has(k)) return contactLabel(n);
    if (k === 'closed') return 'CLOSED';
    return '';
  };

  /* Patch 352: lead -> its chat, read once a second at most (a page of 15
     leads asks 15 times). */
  let CHATMAP = null, CHATMAP_AT = 0;
  const chatIdFor = id => {
    try {
      if (!CHATMAP || Date.now() - CHATMAP_AT > 1000) { CHATMAP = db.chatLeadMap ? db.chatLeadMap() : new Map(); CHATMAP_AT = Date.now(); }
      return CHATMAP.get(Number(id)) || null;
    } catch (err) { return null; }
  };
  function shape(e, info, people, s, internal) {
    const st = stageOf(e);
    const i = info.get(Number(e.id)) || { last: null, latest: null, contacts: 0 };
    const owner = e.owner_id ? people.get(Number(e.owner_id)) : null;
    const nd = isOpen(st) ? dayOf(e.next_at) : '';
    const t = today();
    const late = nd ? Math.round((Date.parse(t) - Date.parse(nd)) / DAY) : null;
    const reason = st === 'lost' ? reasonOf(e) : '';
    const archived = String(e.archived_at || '') ? {
      reason: e.archive_reason || 'legacy', label: ARCH[e.archive_reason || 'legacy'] || ARCH.legacy,
      by: e.archive_by || '', at: e.archived_at, dupOf: e.dup_of ? Number(e.dup_of) : null,
      dupRef: e.dup_of ? enqRef(e.dup_of) : '',
    } : null;
    const lat = i.latest;
    return {
      id: Number(e.id), ref: enqRef(e.id), name: String(e.name || '').trim(), phone: e.phone || '', email: e.email || '',
      enquiry: String(e.note || '').trim(), destination: e.destination || '',
      /* Patch 266, kept: how they reached us, and for an account made on the
         site what its profile says they are after; and how often they came back. */
      how: e.consent === 'chat' ? 'chat' : e.consent === 'signup' ? 'signup' : 'form',
      /* Patch 352 (owner, 10 Dec): "Form" only for an enquiry somebody filled
         in on the website (consent 'yes' — the form's tick box). Not a lead
         staff logged ('staff'), a chat, WhatsApp, Instagram or a sign-up. */
      form: ['yes', 'apply'].includes(String(e.consent || '')),
      /* …and the website chat a lead came from, to open it. */
      chatId: chatIdFor(e.id),
      wants: e.student_id && e.consent === 'signup' ? profileLine(e.student_id) : '',
      returns: Number(e.returns || 0),
      source: e.source || 'website', sourceLabel: SOURCE_LABEL[e.source || 'website'] || String(e.source || 'Website'),
      at: e.created_at, stage: st,
      ownerId: e.owner_id ? Number(e.owner_id) : null,
      owner: e.owner_id ? (owner ? owner.name : 'Somebody who has left') : '',
      contacted: i.contacts > 0,
      lastContact: i.last ? { at: i.last.created_at, how: i.last.kind, howLabel: HOW[i.last.kind] || i.last.kind,
        outcome: i.last.outcome || '', outcomeLabel: OUTCOME[i.last.outcome] || '', by: i.last.who || '' } : null,
      next: nd ? { date: nd, what: e.next_what || 'Follow up', late } : null,
      close: st === 'lost' ? { reason, label: REASON[reason] || 'Other', note: e.close_note || '', by: e.close_by || '', at: e.close_at || '' } : null,
      latest: lat ? { by: lat.who || '', at: lat.created_at, text: String(lat.body || '').slice(0, 400),
        kind: CONTACT.has(lat.kind) ? 'contact' : 'comment', label: entryLabel(lat) } : null,
      studentId: e.student_id ? Number(e.student_id) : null,
      archived,
      internal: !!(internal && internal(e)),
      v: String(e.updated_at || e.created_at || ''),
      can: s ? {
        work: canWork(s, e), assign: canTransfer(s, e), assignWhy: transferWhy(s, e, people), archive: canArchive(s, e), restore: !!archived && canRestore(s, e),
      } : null,
    };
  }

  /* ------------------------------------------------- the counts and sorts */
  const COUNTS = {
    contact: l => l.stage === 'new' && !l.contacted,
    due: l => isOpen(l.stage) && !!l.next && l.next.late >= 0,
    unassigned: l => isOpen(l.stage) && !l.ownerId,
    won: l => l.stage === 'converted' && (Date.now() - Date.parse(l.at)) <= 30 * DAY,
  };
  const at = l => Date.parse(l.at) || 0;
  function actionRank(l) {
    if (l.stage === 'new' && !l.contacted) return [1, at(l)];
    if (isOpen(l.stage) && l.next && l.next.late >= 0) return [2, Date.parse(l.next.date)];
    if (isOpen(l.stage) && !l.ownerId) return [3, at(l)];
    if (isOpen(l.stage) && !l.next) return [4, at(l)];
    if (isOpen(l.stage)) return [5, Date.parse(l.next.date)];
    return [6, -at(l)];
  }
  function sortBy(list, how) {
    const newest = (a, b) => at(b) - at(a) || b.id - a.id;
    if (how === 'newest') return list.sort(newest);
    if (how === 'next') {
      return list.sort((a, b) => {
        const x = a.next ? Date.parse(a.next.date) : Infinity, y = b.next ? Date.parse(b.next.date) : Infinity;
        return (x - y) || newest(a, b);
      });
    }
    return list.sort((a, b) => { const x = actionRank(a), y = actionRank(b); return x[0] - y[0] || x[1] - y[1] || a.id - b.id; });
  }
  const digits = v => String(v || '').replace(/\D/g, '');
  function matchesQ(l, q) {
    if (!q) return true;
    const t = q.toLowerCase();
    /* A lead ID ("GLV-E-00008", "E-8") matches that lead only, not every
       phone number that happens to contain the same digits. */
    const ref = /^(glv-?)?e-?0*(\d+)$/i.exec(t.replace(/\s+/g, ''));
    if (ref) return l.id === Number(ref[2]);
    const hay = [l.name, l.email, l.ref, l.phone].join(' ').toLowerCase();
    if (hay.includes(t)) return true;
    const d = digits(q);
    if (d.length >= 2) {
      if (digits(l.phone).includes(d)) return true;
      if (String(l.id) === d.replace(/^0+/, '')) return true;
    }
    return false;
  }

  /* Everything the page needs in one read: the book (or the archived list)
     for this person, shaped once. */
  function book(s, archived) {
    const people = allStaffMap();
    const inScope = scopeTest(s);
    const rows = (archived ? db.archivedEnquiries() : db.allEnquiries()).filter(inScope);
    const info = threadInfo(db.lbNotes());
    const internal = db.internalEnquiryTest();
    return rows.map(e => shape(e, info, people, s, internal));
  }
  function countsOf(list, archivedN) {
    const c = { book: list.length, archived: archivedN };
    Object.keys(COUNTS).forEach(k => { c[k] = list.filter(COUNTS[k]).length; });
    return c;
  }
  const archivedCount = s => { const t = scopeTest(s); return db.archivedEnquiries().filter(t).length; };
  /* One lead, shaped for this person. */
  function one(s, id) {
    const e = db.enquiryById(Number(id));
    if (!e) return null;
    const info = threadInfo(db.lbNotesFor(e.id));
    return shape(e, info, allStaffMap(), s, db.internalEnquiryTest());
  }
  /* The counts again after a write, so the four buttons stay right. */
  const countsNow = s => countsOf(book(s, false), archivedCount(s));

  const SORTS = ['action', 'newest', 'next'];
  route('GET', '/api/staff/leadbook', leadsOnly(async (req, res, s) => {
    const q = url.parse(req.url, true).query || {};
    const view = q.view === 'archived' ? 'archived' : 'book';
    const all = book(s, false);
    const counts = countsOf(all, archivedCount(s));
    let list = view === 'archived' ? book(s, true) : all;
    const text = String(q.q || '').trim().slice(0, 120);
    /* Patch 353: When they came in — Indian calendar days, both ends kept,
       on the day the lead was filed. The same on the book and Archived. */
    const came = DAYS.cameInRange(q.time, q.from, q.to, Date.now());
    if (came && came.error) return json(res, 422, { error: came.error });
    if (came) list = list.filter(l => DAYS.inCameIn(came, l.at));
    if (view === 'archived') {
      const r = String(q.reason || '');
      if (ARCH[r]) list = list.filter(l => l.archived && l.archived.reason === r);
      list = list.filter(l => matchesQ(l, text));
      list.sort((a, b) => String(b.archived.at).localeCompare(String(a.archived.at)) || b.id - a.id);
    } else {
      const cnt = String(q.count || '');
      if (COUNTS[cnt]) list = list.filter(COUNTS[cnt]);
      const stage = String(q.stage || '');
      if (STAGE[stage]) list = list.filter(l => l.stage === stage);
      if (stage === 'lost' && REASON[String(q.reason || '')]) list = list.filter(l => l.close && l.close.reason === String(q.reason));
      const src = String(q.source || '');
      if (src === 'how:signup') list = list.filter(l => l.how === 'signup');
      else if (src) list = list.filter(l => l.source === src);
      const own = String(q.owner || '');
      if (own === 'none') list = list.filter(l => !l.ownerId);
      else if (/^\d+$/.test(own)) list = list.filter(l => l.ownerId === Number(own));
      /* Patch 363: "<who> gave you N leads" opens the book on those leads. */
      const only = String(q.ids || '').split(',').map(Number).filter(n => n > 0).slice(0, 500);
      if (only.length) list = list.filter(l => only.includes(l.id));
      if (/^\d+$/.test(String(q.seen || ''))) { try { db.lbSeeNote(Number(q.seen), s.id); } catch (err) { /* the bell stays */ } }
      list = list.filter(l => matchesQ(l, text));
      sortBy(list, SORTS.includes(String(q.sort)) ? String(q.sort) : 'action');
    }
    const total = list.length;
    const pages = Math.max(1, Math.ceil(total / PAGE));
    const page = Math.min(pages, Math.max(1, Number(q.page) || 1));
    const people = staffList();
    return json(res, 200, {
      view, total, page, pages, pageSize: PAGE,
      came: came ? { key: came.key, from: came.from, to: came.to } : null,
      leads: list.slice((page - 1) * PAGE, page * PAGE),
      counts,
      /* Every source in the book, for the filter. */
      sources: [...new Set(all.map(l => l.source))].map(k => ({ key: k, label: SOURCE_LABEL[k] || k }))
        .concat(all.some(l => l.how === 'signup') ? [{ key: 'how:signup', label: 'Signed up on the website' }] : []),
      people: people.map(p => ({ id: p.id, name: p.name })),
      /* Owners on leads who are not active any more, so the filter still
         finds their leads. */
      owners: [...new Map(all.filter(l => l.ownerId).map(l => [l.ownerId, l.owner])).entries()].map(([id, name]) => ({ id, name })),
      stages: STAGES, reasons: REASONS.map(([key, label]) => ({ key, label })),
      archReasons: Object.keys(ARCH).filter(k => k !== 'legacy').map(k => ({ key: k, label: ARCH[k] })),
      me: { id: Number(s.id), name: s.name || '', role: s.role, admin: isAdmin(s), assign: canAssign(s),
        counsellor: s.role === 'counsellor' },
    });
  }));

  /* The phone view: two lists. A counsellor sees their own leads and the
     unassigned New ones; an administrator sees everybody's. */
  route('GET', '/api/staff/leadbook/phone', leadsOnly(async (req, res, s) => {
    const all = book(s, false);
    const mineOrFree = l => isAdmin(s) || l.ownerId === Number(s.id) || (!l.ownerId && l.stage === 'new');
    const contact = all.filter(l => COUNTS.contact(l) && mineOrFree(l)).sort((a, b) => at(a) - at(b) || a.id - b.id);
    const due = all.filter(l => COUNTS.due(l) && (isAdmin(s) || l.ownerId === Number(s.id)))
      .sort((a, b) => Date.parse(a.next.date) - Date.parse(b.next.date) || at(a) - at(b));
    return json(res, 200, { contact, due, me: { id: Number(s.id), name: s.name || '', admin: isAdmin(s) } });
  }));

  /* ------------------------------------------------------ change records */
  /* Every write goes through here: what the leads were, what the action
     added or hid on the thread, and the version each lead was left at. Undo
     is refused if anybody changed the lead since. */
  function record(s, what, ids, fn) {
    const before = ids.map(id => db.lbSnap(id)).filter(Boolean);
    const out = fn() || {};
    const after = {};
    ids.forEach(id => { const e = db.enquiryById(id); if (e) after[id] = String(e.updated_at || ''); });
    const ch = db.lbAddChange({ byId: s.id, what, before, after, added: out.added || [], hidden: out.hidden || [] });
    return { changeId: ch ? Number(ch.id) : null, out };
  }
  const stamp = s => ({ updated_at: new Date().toISOString(), updated_by: s.name || s.email || 'Staff' });
  function conflict(res, e, b) {
    const v = b && b.v != null ? String(b.v) : '';
    if (!v || v === String(e.updated_at || e.created_at || '')) return false;
    json(res, 409, { error: 'This lead was just updated by ' + (e.updated_by || 'somebody') + ' — refresh to see the change.', conflict: true });
    return true;
  }
  const histLine = (e, s, body) => db.lbAddNote({ leadId: e.id, who: s.name || 'Staff', byId: s.id, kind: 'change', body });

  route('POST', '/api/staff/leads/undo', leadsOnly(async (req, res, s) => {
    const b = await readJson(req);
    const ch = db.lbChange(Number(b && b.changeId));
    if (!ch || Number(ch.by_id) !== Number(s.id)) return json(res, 404, { error: 'There is nothing of yours to undo.' });
    if (ch.undone) return json(res, 409, { error: 'That was already undone.' });
    if (Date.now() - Date.parse(ch.at) > UNDO_MS) return json(res, 409, { error: 'Too late to undo — change it back by hand.' });
    let before = [], after = {}, added = [], hidden = [];
    try { before = JSON.parse(ch.before_json); after = JSON.parse(ch.after_json); added = JSON.parse(ch.added_notes); hidden = JSON.parse(ch.hidden_notes); } catch (e) { /* empty */ }
    for (const id of Object.keys(after)) {
      const e = db.enquiryById(Number(id));
      if (!e || String(e.updated_at || '') !== String(after[id])) {
        return json(res, 409, { error: 'Somebody changed this lead since — it was not undone. Refresh to see it.' });
      }
    }
    before.forEach(snap => { const f = Object.assign({}, snap); delete f.id; db.lbWrite(snap.id, f); });
    added.forEach(id => db.lbDropNote(id));
    hidden.forEach(id => db.lbHideNote(id, false));
    db.lbChangeUndone(ch.id);
    const ids = [...new Set(before.map(x => x.id).concat(Object.keys(after).map(Number)))];
    return json(res, 200, { ok: true, leads: ids.map(id => one(s, id)).filter(Boolean), counts: countsNow(s) });
  }));

  /* -------------------------------------------------------------- stage */
  const nameOf = e => String(e.name || '').trim() || String(e.phone || '') || enqRef(e.id);
  function closeFields(s, reason, note) {
    return { status: 'lost', lost_reason: reason, close_note: String(note || '').trim().slice(0, MAX_TEXT),
      close_by: s.name || 'Staff', close_at: new Date().toISOString(), next_at: '', next_what: '' };
  }
  const clearClose = { lost_reason: '', close_note: '', close_by: '', close_at: '' };
  function closedEntry(e, s, reason, note) {
    return db.lbAddNote({ leadId: e.id, who: s.name || 'Staff', byId: s.id, kind: 'closed',
      body: (REASON[reason] || 'Other') + (String(note || '').trim() ? ' — ' + String(note).trim().slice(0, MAX_TEXT) : '') });
  }
  /* Moves one lead (already checked). Returns the notes it wrote. */
  function moveStage(e, s, to, reason, note) {
    const from = stageOf(e);
    const added = [];
    const f = Object.assign({ status: to }, stamp(s));
    if (to === 'lost') Object.assign(f, closeFields(s, reason, note));
    else if (from === 'lost') Object.assign(f, clearClose);
    db.lbWrite(e.id, f);
    const h = histLine(e, s, 'Stage: ' + STAGE[from].label + ' → ' + STAGE[to].label + (to === 'lost' ? ' · ' + (REASON[reason] || 'Other') : ''));
    if (h) added.push(Number(h.id));
    if (to === 'lost') { const c = closedEntry(e, s, reason, note); if (c) added.push(Number(c.id)); }
    if (from === 'new') { try { responded(db.enquiryById(e.id), s.name, to); } catch (err) { /* the move is saved */ } }
    return added;
  }

  /* Comments and contact notes go with the lead into the new student file. */
  function copyToStudent(e, studentId) {
    let n = 0;
    db.lbNotesFor(e.id).forEach(x => {
      const k = String(x.kind || '');
      if (!CONTACT.has(k) && !COMMENTISH.has(k) && k !== 'closed') return;
      const label = entryLabel(x);
      const body = (label ? label + (String(x.body || '').trim() ? ' — ' : '') : '') + String(x.body || '').trim();
      if (!body.trim()) return;
      try {
        if (db.commentFromNote && db.commentFromNote(-Number(x.id))) return;
        db.addCommentFromNote({ studentId, authorId: x.by_id || 0, authorName: x.who || 'Staff',
          body: ('[from lead ' + enqRef(e.id) + '] ' + body).slice(0, MAX_TEXT + 60), at: x.created_at, noteId: -Number(x.id) });
        n++;
      } catch (err) { /* one entry is not the conversion */ }
    });
    return n;
  }

  route('PUT', /^\/api\/staff\/lead\/(\d+)\/stage$/, leadsOnly(async (req, res, s, m) => {
    const e = db.enquiryById(Number(m[1]));
    if (!e || e.archived_at) return json(res, 404, { error: 'No such lead in the book.' });
    const b = await readJson(req);
    const to = String((b && b.to) || '');
    if (!STAGE[to]) return json(res, 400, { error: 'Choose one of: ' + STAGES.map(x => x.label).join(', ') + '.' });
    if (!inScope(s, e)) return json(res, 403, { error: SCOPE_NO });
    if (!canWork(s, e)) return json(res, 403, { error: workRefusal(e, allStaffMap()) });
    if (conflict(res, e, b)) return true;
    const from = stageOf(e);
    if (from === to) return json(res, 422, { error: 'It is already ' + STAGE[to].label + '.' });
    if (from === 'converted') return json(res, 422, { error: 'This lead became a student — change things on their student file.' });
    if (to === 'contacted' && !(threadInfo(db.lbNotesFor(e.id)).get(Number(e.id)) || {}).contacts) {
      return json(res, 400, { error: 'Log the contact first — Contacted means somebody has spoken to them.', needContact: true });
    }
    if (to === 'lost' && !REASON[String((b && b.closeReason) || '')]) {
      return json(res, 400, { error: 'Choose why it is closing.', field: 'closeReason' });
    }
    if (to === 'converted') {
      const out = convertLead(e, s, {});
      if (out.code !== 200) return json(res, out.code, out.body);
      const row = db.enquiryById(e.id);
      db.lbWrite(e.id, Object.assign({ next_what: '' }, clearClose, stamp(s)));
      histLine(row, s, 'Stage: ' + STAGE[from].label + ' → Converted');
      const copied = out.body.student ? copyToStudent(row, out.body.student.id) : 0;
      if (from === 'new') { try { responded(db.enquiryById(e.id), s.name, 'converted'); } catch (err) { /* saved */ } }
      return json(res, 200, { lead: one(s, e.id), counts: countsNow(s), copied,
        student: out.body.student, accountCreated: !!out.body.accountCreated, password: out.body.password || '' });
    }
    const note = String((b && b.closeNote) || '');
    if (note.length > MAX_TEXT) return json(res, 422, { error: 'The note can be at most 2,000 characters.' });
    const r = record(s, 'stage', [e.id], () => ({ added: moveStage(e, s, to, String(b.closeReason || ''), note) }));
    return json(res, 200, { lead: one(s, e.id), counts: countsNow(s), changeId: r.changeId });
  }));

  route('PUT', '/api/staff/leads/stage', leadsOnly(async (req, res, s) => {
    const b = await readJson(req);
    const ids = [...new Set((Array.isArray(b && b.ids) ? b.ids : []).map(Number).filter(n => n > 0))].slice(0, 500);
    const to = String((b && b.to) || '');
    if (!ids.length) return json(res, 400, { error: 'Tick the leads first.' });
    if (!STAGE[to] || to === 'converted') return json(res, 400, { error: 'Choose New, Contacted, Interested or Not interested.' });
    if (to === 'lost' && !REASON[String(b.closeReason || '')]) return json(res, 400, { error: 'Choose why they are closing.', field: 'closeReason' });
    const note = String(b.closeNote || '');
    if (note.length > MAX_TEXT) return json(res, 422, { error: 'The note can be at most 2,000 characters.' });
    const people = allStaffMap();
    const done = [], skipped = [];
    const leads = ids.map(id => db.enquiryById(id)).filter(e => e && !e.archived_at);
    const ok = leads.filter(e => {
      const st = stageOf(e);
      let why = '';
      if (!inScope(s, e)) why = 'outside your countries';
      else if (!canWork(s, e)) why = workRefusal(e, people);
      else if (st === to) why = 'already ' + STAGE[to].label;
      else if (st === 'converted') why = 'already a student';
      else if (to === 'contacted' && !(threadInfo(db.lbNotesFor(e.id)).get(Number(e.id)) || {}).contacts) why = 'no contact logged yet';
      if (why) { skipped.push({ id: Number(e.id), name: nameOf(e), why }); return false; }
      return true;
    });
    if (!ok.length) return json(res, skipped.some(x => /only they or an admin/.test(x.why)) ? 403 : 422,
      { error: skipped.length ? 'None of those can move: ' + skipped.slice(0, 3).map(x => x.name + ' (' + x.why + ')').join('; ') : 'Nothing to change.', skipped });
    const r = record(s, 'stage-many', ok.map(e => Number(e.id)), () => {
      const added = [];
      ok.forEach(e => { added.push(...moveStage(e, s, to, String(b.closeReason || ''), note)); done.push(Number(e.id)); });
      return { added };
    });
    return json(res, 200, { leads: done.map(id => one(s, id)), skipped, counts: countsNow(s), changeId: r.changeId });
  }));

  /* -------------------------------------------------------- log contact */
  function nextDateProblem(v) {
    const raw = String(v || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(raw + 'T00:00:00Z'))) return 'Pick the date of the next follow-up.';
    if (raw < today()) return 'The next follow-up cannot be in the past — today or later.';
    if (raw > DAYS.addDays(today(), 731)) return 'That is more than two years away — check the year.';
    return null;
  }
  route('POST', /^\/api\/staff\/lead\/(\d+)\/contact$/, leadsOnly(async (req, res, s, m) => {
    const e = db.enquiryById(Number(m[1]));
    if (!e || e.archived_at) return json(res, 404, { error: 'No such lead in the book.' });
    const b = (await readJson(req)) || {};
    if (!HOW[b.how] || b.how === 'meeting') return json(res, 400, { error: 'How: Call, WhatsApp or Email.', field: 'how' });
    if (!OUTCOME[b.outcome]) return json(res, 400, { error: 'Choose the outcome.', field: 'outcome' });
    const note = typeof b.note === 'string' ? b.note.replace(/\r\n?/g, '\n').trim() : '';
    if (note.length > MAX_TEXT) return json(res, 422, { error: 'The note can be at most 2,000 characters — this one is ' + note.length.toLocaleString('en-IN') + '.', field: 'note' });
    const closing = b.next === null || b.next === undefined;
    if (closing && !REASON[String(b.closeReason || '')]) return json(res, 400, { error: 'Choose why it is closing.', field: 'closeReason' });
    let nextDate = '';
    if (!closing) {
      nextDate = String((b.next && b.next.date) || '').trim();
      const bad = nextDateProblem(nextDate);
      if (bad) return json(res, 400, { error: bad, field: 'next' });
    }
    if (!inScope(s, e)) return json(res, 403, { error: SCOPE_NO });
    if (!canWork(s, e)) return json(res, 403, { error: workRefusal(e, allStaffMap()) });
    if (conflict(res, e, b)) return true;
    const from = stageOf(e);
    if (!isOpen(from)) return json(res, 422, { error: from === 'converted' ? 'This lead became a student — log it on their student file.' : 'This lead is closed. Move it to another stage first.' });
    /* "now yours": a counsellor logging on an unassigned lead takes it. An
       administrator or the marketing team leaves it for an owner to be
       picked. */
    const takes = !e.owner_id && s.role === 'counsellor' && (db.activeCaseworkers() || []).some(p => Number(p.id) === Number(s.id));
    const what = b.outcome === 'noanswer' ? 'Call back' : (b.how === 'whatsapp' || b.outcome === 'wasent') ? 'WhatsApp reminder' : 'Follow up';
    const r = record(s, 'contact', [e.id], () => {
      const added = [];
      const c = db.lbAddNote({ leadId: e.id, who: s.name || 'Staff', byId: s.id, kind: b.how, outcome: b.outcome, body: note });
      if (c) added.push(Number(c.id));
      const f = stamp(s);
      if (takes) f.owner_id = Number(s.id);
      if (closing) {
        Object.assign(f, closeFields(s, String(b.closeReason), ''));
        db.lbWrite(e.id, f);
        const h = histLine(e, s, 'Stage: ' + STAGE[from].label + ' → Not interested · ' + REASON[String(b.closeReason)]);
        if (h) added.push(Number(h.id));
        const cl = closedEntry(e, s, String(b.closeReason), String(b.closeNote || ''));
        if (cl) added.push(Number(cl.id));
      } else {
        f.next_at = nextDate; f.next_what = what;
        if (from === 'new') f.status = 'contacted';
        db.lbWrite(e.id, f);
        if (from === 'new') { const h = histLine(e, s, 'Stage: New → Contacted'); if (h) added.push(Number(h.id)); }
      }
      if (takes) { const h = histLine(e, s, 'Owner: nobody → ' + (s.name || 'Staff')); if (h) added.push(Number(h.id)); }
      return { added };
    });
    if (from === 'new') { try { responded(db.enquiryById(e.id), s.name, b.how); } catch (err) { /* saved */ } }
    return json(res, 200, { lead: one(s, e.id), counts: countsNow(s), changeId: r.changeId,
      nowYours: takes, stillUnassigned: !takes && !e.owner_id });
  }));

  /* -------------------------------------------------------------- owner */
  /* Patch 362: a transfer. The owner changes; the follow-up, stage, comments
     and contact log stay. A note becomes a comment "Handover: …" by the
     person handing over; History says "Transferred from <old> to <new> by
     <who>"; the new owner's bell says "<who> gave you <lead>" (the history
     line names them, as a mention does). Undo takes all of it back. */
  /* `bulk`: on a "Transfer to…" of many, only the first lead's history line
     carries the notification, marked with every lead given ("bulk:1,2,3"):
     the new owner gets ONE "<who> gave you N leads" (spec, 15 Dec). */
  function transferOne(s, e, want, note, all, people, bulk) {
    const was = e.owner_id ? ((all.get(Number(e.owner_id)) || {}).name || 'somebody who has left') : 'Unassigned';
    const now = want ? people.find(p => p.id === want).name : 'Unassigned';
    const added = [];
    db.lbWrite(e.id, Object.assign({ owner_id: want }, stamp(s)));
    if (note) {
      const c = db.lbAddNote({ leadId: e.id, who: s.name || 'Staff', byId: s.id, kind: 'comment', body: 'Handover: ' + note });
      if (c) added.push(Number(c.id));
    }
    const tell = want && want !== Number(s.id) && (!bulk || bulk.first) ? [want] : [];
    const h = db.lbAddNote({ leadId: e.id, who: s.name || 'Staff', byId: s.id, kind: 'change',
      body: 'Transferred from ' + was + ' to ' + now + ' by ' + (s.name || 'Staff') + (note ? ' · ' + note : ''), mentions: tell,
      outcome: bulk && bulk.first ? 'bulk:' + bulk.ids.join(',') : '' });
    if (h) added.push(Number(h.id));
    return { added, tell };
  }
  function transferInput(b) {
    const want = b.owner == null || b.owner === '' ? null : Number(b.owner);
    const note = typeof b.note === 'string' ? b.note.replace(/\r\n?/g, '\n').replace(/^\s+|\s+$/g, '') : '';
    return { want, note };
  }
  route('PUT', /^\/api\/staff\/lead\/(\d+)\/owner$/, leadsOnly(async (req, res, s, m) => {
    const e = db.enquiryById(Number(m[1]));
    if (!e) return json(res, 404, { error: 'No such lead in the book.' });
    if (!inScope(s, e)) return json(res, 403, { error: SCOPE_NO });
    const all = allStaffMap();
    const b = (await readJson(req)) || {};
    /* A screen that loaded the lead before somebody else changed it hears
       that first (LT-15), not "only <new owner> can transfer this". */
    if (conflict(res, e, b)) return true;
    if (!canTransfer(s, e)) return json(res, 403, { error: transferWhy(s, e, all) + '.' });
    const { want, note } = transferInput(b);
    const people = staffList();
    if (want != null && !people.some(p => p.id === want)) return json(res, 400, { error: 'Pick somebody from the list.' });
    if (note.length > NOTE_MAX) return json(res, 422, { error: 'The note can be at most ' + NOTE_MAX + ' characters — this one is ' + note.length + '.', field: 'note' });
    if (conflict(res, e, b)) return true;
    if (Number(e.owner_id || 0) === Number(want || 0)) return json(res, 200, { lead: one(s, e.id), counts: countsNow(s), changeId: null });
    let tell = [];
    const r = record(s, 'owner', [e.id], () => { const o = transferOne(s, e, want, note, all, people); tell = o.tell; return { added: o.added }; });
    tell.forEach(id => { try { live.toStaff(id, 'mention', { leadId: e.id, leadName: nameOf(e) }); } catch (err) { /* the bell shows it */ } });
    return json(res, 200, { lead: one(s, e.id), counts: countsNow(s), changeId: r.changeId });
  }));
  /* Transfer to… on the ticked leads: the ones this person may transfer
     move; the rest are skipped and counted. */
  route('PUT', '/api/staff/leads/owner', leadsOnly(async (req, res, s) => {
    const b = (await readJson(req)) || {};
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(n => n > 0))].slice(0, 500);
    if (!ids.length) return json(res, 400, { error: 'Tick the leads first.' });
    const { want, note } = transferInput(b);
    const people = staffList();
    if (want != null && !people.some(p => p.id === want)) return json(res, 400, { error: 'Pick somebody from the list.' });
    if (note.length > NOTE_MAX) return json(res, 422, { error: 'The note can be at most ' + NOTE_MAX + ' characters — this one is ' + note.length + '.', field: 'note' });
    const all = allStaffMap();
    const skipped = [];
    const ok = [];
    /* The version each lead had on the screen, when sent: a lead somebody
       changed since is skipped, not overwritten. */
    const vs = b.v && typeof b.v === 'object' ? b.v : {};
    ids.map(id => db.enquiryById(id)).forEach(e => {
      if (!e) return;
      let why = '';
      const sv = vs[String(e.id)];
      if (sv != null && String(sv) !== String(e.updated_at || e.created_at || '')) why = 'changed since';
      else if (!inScope(s, e)) why = 'outside your countries';
      else if (e.archived_at) why = 'archived';
      else if (stageOf(e) === 'converted') why = 'already a student';
      else if (!canTransfer(s, e)) why = 'not yours';
      else if (Number(e.owner_id || 0) === Number(want || 0)) why = 'already ' + (want ? 'theirs' : 'unassigned');
      if (why) skipped.push({ id: Number(e.id), name: nameOf(e), why }); else ok.push(e);
    });
    if (!ok.length && !skipped.length) return json(res, 422, { error: 'Nothing to change.', skipped });
    if (!ok.length) return json(res, skipped.some(x => x.why === 'not yours') ? 403 : 422,
      { error: 'None of those can be transferred: ' + skipped.slice(0, 3).map(x => x.name + ' (' + x.why + ')').join('; '), skipped });
    const tells = new Map();
    const r = record(s, 'owner-many', ok.map(e => Number(e.id)), () => {
      const added = [];
      const many = ok.length > 1 ? ok.map(e => Number(e.id)) : null;
      ok.forEach((e, i) => { const o = transferOne(s, e, want, note, all, people, many ? { first: i === 0, ids: many } : null); added.push(...o.added); o.tell.forEach(id => tells.set(id, e)); });
      return { added };
    });
    tells.forEach((e, id) => { try { live.toStaff(id, 'mention', { leadId: e.id, leadName: nameOf(e) }); } catch (err) { /* the bell shows it */ } });
    return json(res, 200, { leads: ok.map(e => one(s, e.id)), skipped, counts: countsNow(s), changeId: r.changeId,
      to: want ? people.find(p => p.id === want).name : 'Unassigned' });
  }));

  /* "+ Add name" on a lead that arrived as a number. */
  route('PUT', /^\/api\/staff\/lead\/(\d+)\/name$/, leadsOnly(async (req, res, s, m) => {
    const e = db.enquiryById(Number(m[1]));
    if (!e || e.archived_at) return json(res, 404, { error: 'No such lead in the book.' });
    if (!inScope(s, e)) return json(res, 403, { error: SCOPE_NO });
    if (!canWork(s, e)) return json(res, 403, { error: workRefusal(e, allStaffMap()) });
    const b = (await readJson(req)) || {};
    const name = String(b.name || '').replace(/\s+/g, ' ').trim();
    if (!name) return json(res, 400, { error: 'Type their name.' });
    if (name.length > 80) return json(res, 422, { error: 'A name can be at most 80 characters.' });
    if (conflict(res, e, b)) return true;
    const r = record(s, 'name', [e.id], () => {
      db.lbWrite(e.id, Object.assign({ name }, stamp(s)));
      const h = histLine(e, s, 'Name: ' + (String(e.name || '').trim() || 'none') + ' → ' + name);
      return { added: h ? [Number(h.id)] : [] };
    });
    return json(res, 200, { lead: one(s, e.id), counts: countsNow(s), changeId: r.changeId });
  }));

  /* -------------------------------------------------- history & comments */
  function entryOut(n, s, people) {
    const k = String(n.kind || '');
    const kind = CONTACT.has(k) ? 'contact' : COMMENTISH.has(k) ? 'comment' : k === 'closed' ? 'closed' : k === 'change' ? 'change' : 'system';
    let mentions = [];
    try { mentions = JSON.parse(n.mentions || '[]').map(Number).map(id => (people.get(id) || {}).name).filter(Boolean); } catch (e) { mentions = []; }
    const mine = n.by_id != null && Number(n.by_id) === Number(s.id);
    return {
      id: Number(n.id), kind, label: kind === 'contact' ? contactLabel(n) : kind === 'closed' ? 'CLOSED'
        : kind === 'change' ? 'HISTORY' : kind === 'system' ? ({ enquiry: 'ENQUIRED AGAIN', added: 'ADDED', converted: 'CONVERTED' }[k] || k.toUpperCase()) : '',
      by: n.who || 'Staff', at: n.created_at, text: String(n.body || ''), fromDup: n.from_dup || '',
      mentions, mine, canDelete: kind === 'comment' && mine,
    };
  }
  /* Everybody on the leads screens who can be @mentioned. */
  const mentionPeople = () => staffList().map(p => ({ id: p.id, name: p.name }));
  function mentionsIn(text, people) {
    const t = String(text || ''), out = [];
    const byLen = people.slice().sort((a, b) => b.name.length - a.name.length);
    const re = /(^|[^\w@])@/g; let mm;
    while ((mm = re.exec(t))) {
      const pos = mm.index + mm[0].length, rest = t.slice(pos).toLowerCase();
      const hit = byLen.find(p => rest.startsWith(p.name.toLowerCase()) && !/\w/.test(rest.charAt(p.name.length) || ''));
      if (hit && !out.some(o => o.id === hit.id)) out.push(hit);
    }
    return out;
  }
  function history(s, e) {
    const people = allStaffMap();
    const notes = db.lbNotesFor(e.id);
    const entries = notes.map(n => entryOut(n, s, people));
    /* A lead closed before CLOSED entries were written still shows why. */
    if (stageOf(e) === 'lost' && !notes.some(n => n.kind === 'closed')) {
      entries.push({ id: 0, kind: 'closed', label: 'CLOSED', by: e.close_by || '', at: e.close_at || e.updated_at || e.created_at,
        text: (REASON[reasonOf(e)] || 'Other') + (e.close_note ? ' — ' + e.close_note : ''), fromDup: '', mentions: [], mine: false, canDelete: false });
    }
    entries.sort((a, b) => String(b.at).localeCompare(String(a.at)) || b.id - a.id);
    return entries;
  }
  route('GET', /^\/api\/staff\/lead\/(\d+)\/history$/, leadsOnly(async (req, res, s, m) => {
    const e = db.enquiryById(Number(m[1]));
    if (!e) return json(res, 404, { error: 'No such lead.' });
    if (!scopeTest(s)(e)) return json(res, 403, { error: 'That lead is outside your countries.' });
    const q = url.parse(req.url, true).query || {};
    if (String(q.peek || '') !== '1') { try { db.lbSeeMentions(e.id, s.id); } catch (err) { /* not fatal */ } }
    return json(res, 200, { lead: one(s, e.id), entries: history(s, e), people: mentionPeople(), max: MAX_TEXT,
      rule: 'Comments are for colleagues. What the lead said on a call or WhatsApp goes in Log contact.' });
  }));

  route('POST', /^\/api\/staff\/lead\/(\d+)\/comments$/, leadsOnly(async (req, res, s, m) => {
    const e = db.enquiryById(Number(m[1]));
    if (!e) return json(res, 404, { error: 'No such lead.' });
    if (!scopeTest(s)(e)) return json(res, 403, { error: 'That lead is outside your countries.' });
    const b = (await readJson(req)) || {};
    const text = typeof b.text === 'string' ? b.text.replace(/\r\n?/g, '\n').replace(/^\s+|\s+$/g, '') : '';
    if (!text) return json(res, 400, { error: 'Write something first.', field: 'text' });
    if (text.length > MAX_TEXT) return json(res, 422, { error: 'A comment can be at most 2,000 characters — this one is ' + text.length.toLocaleString('en-IN') + '.', field: 'text' });
    const mentioned = mentionsIn(text, mentionPeople()).filter(p => p.id !== Number(s.id));
    const r = record(s, 'comment', [], () => {
      const c = db.lbAddNote({ leadId: e.id, who: s.name || 'Staff', byId: s.id, kind: 'comment', body: text, mentions: mentioned.map(p => p.id) });
      return { added: c ? [Number(c.id)] : [], c };
    });
    mentioned.forEach(p => {
      try { live.toStaff(p.id, 'mention', { leadId: e.id, leadName: nameOf(e) }); } catch (err) { /* the bell shows it */ }
    });
    return json(res, 200, { entry: r.out.c ? entryOut(r.out.c, s, allStaffMap()) : null, lead: one(s, e.id),
      changeId: r.changeId, mentioned: mentioned.map(p => p.name) });
  }));

  route('DELETE', /^\/api\/staff\/lead\/(\d+)\/comments\/(\d+)$/, leadsOnly(async (req, res, s, m) => {
    const e = db.enquiryById(Number(m[1]));
    if (!e) return json(res, 404, { error: 'No such lead.' });
    const n = db.lbNote(Number(m[2]));
    if (!n || Number(n.lead_id) !== Number(e.id) || n.deleted_at) return json(res, 404, { error: 'That comment is not there.' });
    if (!inScope(s, e)) return json(res, 403, { error: SCOPE_NO });
    if (!COMMENTISH.has(String(n.kind))) return json(res, 403, { error: 'Contact notes and history stay — only comments can be deleted.' });
    if (n.by_id == null || Number(n.by_id) !== Number(s.id)) return json(res, 403, { error: 'Only the person who wrote a comment can delete it.' });
    const r = record(s, 'uncomment', [], () => { db.lbHideNote(n.id, true); return { hidden: [Number(n.id)] }; });
    return json(res, 200, { deleted: Number(n.id), lead: one(s, e.id), changeId: r.changeId });
  }));

  /* ------------------------------------------------ archive and restore */
  const last10 = v => digits(v).slice(-10);
  /* For the Duplicate picker: leads in the book like these (same phone
     first), or matching what was typed. */
  route('GET', '/api/staff/leads/pick', leadsOnly(async (req, res, s) => {
    const q = url.parse(req.url, true).query || {};
    const not = new Set(String(q.not || '').split(',').map(Number).filter(Boolean));
    const list = book(s, false).filter(l => !not.has(l.id));
    const phones = new Set([...not].map(id => { const e = db.enquiryById(id); return e ? last10(e.phone) : ''; }).filter(p => p.length === 10));
    const same = list.filter(l => phones.has(last10(l.phone)));
    const text = String(q.q || '').trim();
    const hits = (text ? list.filter(l => matchesQ(l, text)) : list).slice(0, 60);
    const out = l => ({ id: l.id, ref: l.ref, name: l.name, phone: l.phone });
    return json(res, 200, { same: same.map(out), list: hits.map(out) });
  }));

  route('POST', '/api/staff/leads/archive', leadsOnly(async (req, res, s) => {
    const b = (await readJson(req)) || {};
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(n => n > 0))].slice(0, 500);
    if (!ids.length) return json(res, 400, { error: 'Tick the leads to archive.' });
    const reason = String(b.reason || '');
    if (!['spam', 'test', 'dup'].includes(reason)) return json(res, 400, { error: 'Choose why: spam, test or duplicate.', field: 'reason' });
    let keep = null;
    if (reason === 'dup') {
      keep = db.enquiryById(Number(b.duplicateOf || 0));
      if (!keep || keep.archived_at) return json(res, 400, { error: 'Choose the lead it duplicates.', field: 'duplicateOf' });
      if (ids.includes(Number(keep.id))) return json(res, 400, { error: 'A lead cannot be a duplicate of itself.', field: 'duplicateOf' });
    }
    const leads = ids.map(id => db.enquiryById(id)).filter(e => e && !e.archived_at);
    const ok = leads.filter(e => canArchive(s, e) && inScope(s, e));
    const skipped = leads.filter(e => !(canArchive(s, e) && inScope(s, e))).map(e => ({ id: Number(e.id), name: nameOf(e) }));
    if (keep && !inScope(s, keep)) return json(res, 403, { error: SCOPE_NO });
    if (!ok.length) return json(res, 403, { error: 'You can archive only your own leads — ask an admin.', skipped });
    if (ok.length === 1 && conflict(res, ok[0], b)) return true;
    const touched = ok.map(e => Number(e.id)).concat(keep ? [Number(keep.id)] : []);
    const r = record(s, 'archive', touched, () => {
      const added = [];
      const t = new Date().toISOString();
      ok.forEach(e => {
        db.lbWrite(e.id, Object.assign({ archived_at: t, archive_reason: reason, archive_by: s.name || 'Staff',
          archive_by_id: Number(s.id), dup_of: keep ? Number(keep.id) : null }, stamp(s)));
        const h = histLine(e, s, 'Archived · ' + ARCH[reason] + (keep ? ' (of ' + enqRef(keep.id) + ')' : ''));
        if (h) added.push(Number(h.id));
        if (keep) {
          const tag = '[from duplicate ' + enqRef(e.id) + '] ';
          db.lbNotesFor(e.id).forEach(n => {
            const k = String(n.kind || '');
            if (!CONTACT.has(k) && !COMMENTISH.has(k)) return;
            const c = db.lbAddNote({ leadId: keep.id, who: n.who, byId: n.by_id, kind: k === 'note' ? 'comment' : k,
              outcome: n.outcome || '', body: tag + String(n.body || ''), at: n.created_at, fromDup: enqRef(e.id) });
            if (c) added.push(Number(c.id));
          });
          const line = db.lbAddNote({ leadId: keep.id, who: s.name || 'Staff', byId: s.id, kind: 'change',
            body: 'Duplicate ' + enqRef(e.id) + (e.phone ? ' (' + e.phone + ')' : '') + ' archived and merged into this lead.' });
          if (line) added.push(Number(line.id));
        }
      });
      if (keep) db.lbWrite(keep.id, stamp(s));
      return { added };
    });
    return json(res, 200, { archived: ok.length, ids: ok.map(e => Number(e.id)), skipped, reason, reasonLabel: ARCH[reason],
      keptRef: keep ? enqRef(keep.id) : '', kept: keep ? one(s, keep.id) : null, counts: countsNow(s), changeId: r.changeId });
  }));

  route('POST', '/api/staff/leads/restore', leadsOnly(async (req, res, s) => {
    const b = (await readJson(req)) || {};
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(n => n > 0))].slice(0, 500);
    const leads = ids.map(id => db.enquiryById(id)).filter(e => e && e.archived_at);
    if (!leads.length) return json(res, 400, { error: 'Nothing archived to restore.' });
    const ok = leads.filter(e => canRestore(s, e) && inScope(s, e));
    if (!ok.length) return json(res, 403, { error: 'Admin only — you can restore a lead you owned or archived.' });
    const r = record(s, 'restore', ok.map(e => Number(e.id)), () => {
      const added = [];
      ok.forEach(e => {
        db.lbWrite(e.id, Object.assign({ archived_at: '', archive_reason: '', archive_by: '', archive_by_id: null, dup_of: null }, stamp(s)));
        const h = histLine(e, s, 'Restored to the book');
        if (h) added.push(Number(h.id));
      });
      return { added };
    });
    return json(res, 200, { restored: ok.length, leads: ok.map(e => one(s, e.id)), counts: countsNow(s), changeId: r.changeId });
  }));

  /* ---------------------------------------------------------- migration */
  /* Run once, by an administrator, after the dry run. Leads already moved
     are left alone, so running it twice changes nothing. */
  function plan() {
    const rows = db.allEnquiriesEver ? db.allEnquiriesEver() : db.allEnquiries();
    const notes = db.lbNotes();
    const byLead = new Map();
    notes.forEach(n => { const k = Number(n.lead_id); if (!byLead.has(k)) byLead.set(k, []); byLead.get(k).push(n); });
    const lines = {};
    const add = k => { lines[k] = (lines[k] || 0) + 1; };
    const todo = [];
    let already = 0, comments = 0, contacts = 0;
    /* Once it has run, a lead that came in afterwards was born on the new
       stage list: nothing to move, so running it again changes nothing. */
    const firstRun = rows.map(e => String(e.lb_migrated || '')).filter(Boolean).sort()[0] || '';
    rows.forEach(e => {
      if (String(e.lb_migrated || '') || (firstRun && String(e.created_at || '') > firstRun)) { already++; return; }
      const st = String(e.status || 'new');
      const ns = stageOf(e);
      const ln = byLead.get(Number(e.id)) || [];
      const c1 = ln.filter(n => n.kind === 'note').length;
      const c2 = ln.filter(n => CONTACT.has(String(n.kind)) && !n.outcome).length;
      comments += c1; contacts += c2;
      let line = 'Status ' + ({ new: 'New', contacted: 'Contacted', following: 'Followed up', converted: 'Converted', lost: 'Not converting', interested: 'Interested' }[st] || st)
        + ' → Stage ' + STAGE[ns].label;
      if (ns === 'lost') {
        const r0 = String(e.lost_reason || '');
        line += r0 ? ' (' + (REASON[reasonOf(e)] || 'Other') + ')' : ' (Other — closed before reasons were recorded)';
      }
      if (e.archived_at) line += ' · archived' + (e.archive_reason ? '' : ', reason "Not recorded"');
      add(line);
      todo.push({ e, notes: ln });
    });
    return { rows, todo, already, comments, contacts, lines };
  }
  route('GET', '/api/staff/leadbook/migration', leadsOnly(async (req, res, s) => {
    if (!isAdmin(s)) return json(res, 403, { error: 'Only an administrator can move the leads.' });
    const p = plan();
    return json(res, 200, { total: p.rows.length, toMove: p.todo.length, already: p.already,
      notesToComments: p.comments, callsToContacts: p.contacts,
      lines: Object.keys(p.lines).sort().map(k => ({ what: k, n: p.lines[k] })) });
  }));
  route('POST', '/api/staff/leadbook/migration', leadsOnly(async (req, res, s) => {
    if (!isAdmin(s)) return json(res, 403, { error: 'Only an administrator can move the leads.' });
    const b0 = (await readJson(req)) || {};
    if (b0.confirm !== true) return json(res, 400, { error: 'Run the dry run first, then confirm.' });
    const p = plan();
    const byName = new Map((db.caseworkers() || []).map(x => [String(x.name || '').trim().toLowerCase(), Number(x.id)]));
    let moved = 0, failed = 0;
    const t = new Date().toISOString();
    p.todo.forEach(({ e, notes }) => {
      try {
        const st = String(e.status || 'new');
        const f = { lb_migrated: t, updated_at: t, updated_by: s.name || 'Staff' };
        if (st === 'following' || !STAGE[st]) f.status = stageOf(e);
        if (stageOf(e) === 'lost') {
          const r0 = String(e.lost_reason || '');
          f.lost_reason = reasonOf(e) || 'other';
          if (!r0 && !e.close_note) f.close_note = 'Closed before reasons were recorded';
          if (!e.close_at) f.close_at = String(e.updated_at || e.created_at || t);
          f.next_at = ''; f.next_what = '';
        }
        if (e.archived_at && !e.archive_reason) f.archive_reason = 'legacy';
        if (isOpen(stageOf(e)) && e.next_at && !e.next_what) f.next_what = 'Follow up';
        db.lbWrite(e.id, f);
        notes.forEach(n => {
          if (n.kind === 'note') db.lbSetNote(n.id, { kind: 'comment', by_id: n.by_id != null ? n.by_id : (byName.get(String(n.who || '').trim().toLowerCase()) || null) });
          else if (CONTACT.has(String(n.kind)) && !n.outcome) db.lbSetNote(n.id, { outcome: 'spoke' });
        });
        db.lbAddNote({ leadId: e.id, who: s.name || 'Staff', byId: s.id, kind: 'change', body: 'Moved to the new stage list' });
        moved++;
      } catch (err) { failed++; }
    });
    try { db.log(s.name, 'moved the leads to the new stage list', moved + ' lead' + (moved === 1 ? '' : 's') + (failed ? ', ' + failed + ' failed' : '')); } catch (err) { /* a log line */ }
    return json(res, 200, { moved, failed, already: p.already });
  }));

  return {
    STAGES, REASONS, ARCH,
    /* Patch 364: the Command centre's "Leads to contact" — exactly "To
       contact now" on this page for the same person, shaped the same way
       (with `v` and `can`), and who a lead can be given to. */
    toContact: s => book(s, false).filter(COUNTS.contact),
    owners: () => staffList(),
    /* Mentions on leads for the bell. */
    mentionAlerts(s) {
      const out = [];
      const mineStill = e => e && !e.archived_at && Number(e.owner_id || 0) === Number(s.id) && stageOf(e) !== 'converted';
      (db.lbUnseenMentions(s.id) || []).forEach(n => {
        /* Patch 362/363: a transfer — while the lead is still theirs and
           still a lead. A bulk transfer is one line, "<who> gave you N leads",
           opening Leads on those leads. */
        if (n.kind === 'change' && /^Transferred from /.test(String(n.body || ''))) {
          const bulk = /^bulk:([\d,]+)$/.exec(String(n.outcome || ''));
          if (bulk) {
            const ids = bulk[1].split(',').map(Number).filter(Boolean);
            const left = ids.map(id => db.enquiryById(id)).filter(mineStill);
            if (!left.length) return;
            out.push({ kind: 'mention', urgency: 'soon', who: s.id,
              title: (n.who || 'Staff') + ' gave you ' + (left.length === 1 ? nameOf(left[0]) : left.length + ' leads'),
              detail: (left.length === 1 ? '' : left.slice(0, 3).map(nameOf).join(', ') + (left.length > 3 ? ' and ' + (left.length - 3) + ' more' : '') + ' — ') + 'open them on Leads',
              subject: { href: '/leads.html?ids=' + left.map(e => e.id).join(',') + '&seen=' + Number(n.id) }, at: n.created_at });
            return;
          }
          const e = db.enquiryById(Number(n.lead_id));
          if (!mineStill(e)) return;
          out.push({ kind: 'mention', urgency: 'soon', who: s.id,
            title: (n.who || 'Staff') + ' gave you ' + nameOf(e),
            detail: String(n.body || '').replace(/\s+/g, ' ').slice(0, 140) + ' — open the lead',
            subject: { leadId: Number(e.id) }, at: n.created_at });
          return;
        }
        const e = db.enquiryById(Number(n.lead_id));
        if (!e || e.archived_at) return;
        out.push({ kind: 'mention', urgency: 'soon', who: s.id,
          title: (n.who || 'Staff') + ' mentioned you on ' + nameOf(e),
          detail: String(n.body || '').replace(/\s+/g, ' ').slice(0, 140) + ' — open the lead',
          subject: { leadId: Number(e.id) }, at: n.created_at });
      });
      return out;
    },
  };
};
