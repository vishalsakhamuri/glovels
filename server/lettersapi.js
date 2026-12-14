'use strict';
/*
 * Patch 356: the routes behind Letters & CV (server/letters.js holds the rules).
 *
 *   GET  /api/staff/student/:id/items          the student's items, missing rows, counts
 *   POST /api/staff/student/:id/items          add an item
 *   PUT  /api/staff/items/:id                  writer, reviewer, recommender, due date
 *   POST /api/staff/items/:id/versions         upload (multipart; checked again here)
 *   POST /api/staff/items/:id/move             { to, note?, via?, version? } — every rule of section 3
 *   POST /api/staff/items/:id/approve          { version } — the reviewer's approval of the latest version
 *   POST /api/staff/items/:id/send-back        { note } (required)
 *   POST /api/staff/items/:id/comments         { body }
 *   POST /api/staff/items/:id/undo             { token } — within a few minutes, if nothing changed since
 *   GET  /api/staff/items/:id/file/:n?t=       one version (or "signed"), staff only, signed short-lived link
 *   GET/PUT /api/staff/letters/settings        the organisation's default reviewer (admins set it)
 *
 * Every write takes an optional `rev`; a write against an older rev is
 * answered 409 with the item as it is now, so the screen refreshes the row.
 * Every change writes history (who, when, what, from, to); nothing edits it.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const L = require('./letters');
const DOCTEXT = require('./doctext');   // patch 360: the words in a version
const DAYS = require('./days');

const SETTINGS_KEY = 'lettersSettings';
const LINK_TTL = 15 * 60 * 1000;
const UNDO_TTL = 10 * 60 * 1000;
const SECRET = crypto.randomBytes(32);

module.exports = function mountLetters(ctx) {
  const { route, caseworkOnly, json, readJson, readBody, parseMultipart, db, uploadDir, disposition, MATCHES, UNIS } = ctx;

  /* ------------------------------------------------------------ helpers */
  const staffName = id => { if (!id) return ''; const p = db.studentById(Number(id)); return p ? String(p.name || '') : ''; };
  const isStaff = p => !!p && ['counsellor', 'admin'].includes(p.role) && (p.status || 'active') === 'active';
  /* Who can write or review: the office's active counsellors and
     administrators — never a test account the testers made. */
  const pool = () => db.caseworkers().filter(c => (c.status || 'active') === 'active' && !/^(test|qwe|asdf?|dummy|demo)/i.test(String(c.name || '').trim()))
    .map(c => ({ id: Number(c.id), name: String(c.name || ''), role: c.role }));
  const settings = () => { let v = null; try { v = db.content(SETTINGS_KEY); } catch (e) { v = null; } return v && typeof v === 'object' ? v : {}; };
  const defaultReviewerId = () => { const id = Number(settings().defaultReviewerId || 0); return id && isStaff(db.studentById(id)) ? id : 0; };

  /* A university's next application deadline, YYYY-MM-DD, from the
     catalogue (the same reading as the shortlist's "closes" line). */
  const progCache = new Map();
  const progOf = pid => {
    const k = String(pid);
    const hit = progCache.get(k);
    if (hit && Date.now() - hit.at < 30000) return hit.p;
    let p = null;
    try { const r = db.programme(k); p = r ? UNIS.fromRow(r) : null; } catch (e) { p = null; }
    progCache.set(k, { at: Date.now(), p });
    return p;
  };
  const ymd = d => d ? d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') : '';
  const deadlineOf = pid => { const p = progOf(pid); if (!p) return ''; try { return ymd(MATCHES.deadlineInfo(p).next); } catch (e) { return ''; } };
  const asksOf = L.asksOfProg;
  /* The office's list (not the universities the student marked themselves). */
  const officeList = sid => L.officeRows(db, sid);
  const uniView = pid => {
    const p = progOf(pid);
    return { progId: String(pid), university: p ? String(p.university || p.name || '') : 'A university no longer in the catalogue',
      program: p ? String(p.program || '') : '', deadline: deadlineOf(pid), asks: asksOf(p) };
  };

  /* -------------------------------------------------- signed file links */
  const sign = (itemId, n, exp) => crypto.createHmac('sha256', SECRET).update(itemId + ':' + n + ':' + exp).digest('base64url').slice(0, 32);
  const signedOf = (id, n) => { const exp = Date.now() + LINK_TTL; return '/api/staff/items/' + id + '/file/' + n + '?e=' + exp + '&t=' + sign(id, n, exp); };
  /* The screens link to /open/, which checks the session and who may see the
     item, then hands out a freshly signed link that lasts 15 minutes — so a
     file left open all afternoon still opens, and a copied link is no use to
     anyone who is not signed in and allowed to see it. */
  const linkOf = (it, n) => '/api/staff/items/' + it.id + '/open/' + n;

  /* ------------------------------------------------------- the item view */
  const day = iso => String(iso || '').slice(0, 10);
  function view(s, st, it, today) {
    const names = { writer: staffName(it.writer_id), reviewer: staffName(it.reviewer_id) };
    const C = L.can(s, st, it);
    const due = L.dueOf(it, deadlineOf, today);
    const vs = (it.data.versions || []).slice().reverse().map(v => ({
      n: v.n, file: v.file, at: v.at, by: v.by, sentAt: v.sentAt || '', approvedBy: v.approvedBy || '', approvedAt: v.approvedAt || '',
      url: linkOf(it, v.n),
    }));
    const lt = L.latest(it);
    const sg = it.data.signed || null;
    return {
      id: it.id, code: L.code(it), studentId: it.student_id, type: it.type, tag: L.TYPES[it.type].tag,
      name: L.nameOf(it), said: L.itemSaid(it), recommender: it.data.recommender || '',
      unis: (it.data.unis || []).map(uniView),
      writer: it.writer_id ? { id: it.writer_id, name: names.writer } : null,
      reviewer: it.reviewer_id ? { id: it.reviewer_id, name: names.reviewer } : null,
      status: it.status, statusLabel: L.ST[it.status].label,
      next: L.nextOf(it, names, today),
      buttons: L.buttonsOf(it, names, C),
      upload: C.upload ? L.uploadLabel(it) : '', uploadNext: L.uploadIsNext(it),
      needsNew: L.needsNew(it),
      latest: lt ? { n: lt.n, file: lt.file, at: lt.at, url: linkOf(it, lt.n), approved: !!lt.approvedAt, sent: !!lt.sentAt } : null,
      signed: sg ? { file: sg.file, at: sg.at, by: sg.by, url: linkOf(it, 'signed') } : null,
      lastApproved: (() => { const a = L.lastApproved(it); return a ? { n: a.n, by: a.approvedBy, at: a.approvedAt } : null; })(),
      versions: vs, rounds: Number(it.data.rounds || 0),
      due, dueOverride: it.data.dueOverride || '',
      sentBack: it.data.sentBack || null, studentAsked: it.data.studentAsked || null,
      sharedAt: it.data.sharedAt || '', finalAt: it.data.finalAt || '',
      history: (it.data.history || []).slice().reverse(),
      comments: (it.data.comments || []).slice().reverse(),
      createdFrom: it.data.createdFrom || 'hand',
      can: { manage: C.manage, upload: C.upload, send: C.send, approve: C.approve, answer: C.answer, reopen: C.reopen, comment: C.comment },
      rev: it.rev,
    };
  }

  /* Whether this person may see one item: the student's file is theirs to
     open, or they write or review it. */
  const seesItem = (s, it) => db.canSee(s, it.student_id) || Number(it.writer_id) === Number(s.id) || Number(it.reviewer_id) === Number(s.id);

  /** Everything Letters & CV draws for one student. Also carried on the file (GET /api/staff/student/:id). */
  function fileView(s, st, opts) {
    const today = DAYS.istDay(Date.now());
    const all = db.lettersFor(st.id);
    const full = db.canSee(s, st.id);
    const mine = full ? all : all.filter(it => Number(it.writer_id) === Number(s.id) || Number(it.reviewer_id) === Number(s.id));
    /* Someone who only writes or reviews here sees their own items, and the
       counts of those — not the student's shortlist or the rest. */
    const list = full ? officeList(st.id) : [];
    const asks = list.map(r => Object.assign({ progId: String(r.prog_id) }, asksOf(progOf(r.prog_id))));
    const missing = (full ? L.missingOf(asks, all) : []).map(m => ({ type: m.type, tag: L.TYPES[m.type].tag, name: L.TYPES[m.type].name, unis: m.unis.map(uniView) }));
    const counts = L.countsOf(mine, missing, deadlineOf, today);
    const manage = s.role === 'admin' || (!!st.counsellor_id && Number(st.counsellor_id) === Number(s.id));
    const dr = defaultReviewerId();
    const out = {
      items: L.order(mine, deadlineOf, today).map(it => view(s, st, it, today)),
      missing, counts,
      /* The Documents rows an open item is preparing (section 6). */
      preparing: full ? ['sop', 'lor', 'cv'].filter(k => all.some(it => it.type === k && it.status !== 'final')) : [],
      canAdd: manage,
      unis: list.map(r => uniView(r.prog_id)),
      fromShortlist: manage && list.length > 0 && all.length === 0,
      counsellor: st.counsellor_id ? { id: Number(st.counsellor_id), name: staffName(st.counsellor_id) } : null,
      defaultReviewer: dr ? { id: dr, name: staffName(dr) } : null,
      today,
    };
    if (!opts || !opts.lite) out.staff = pool();
    return out;
  }

  /* ---------------------------------------------------------------- undo */
  const UNDO = new Map();
  const clone = o => JSON.parse(JSON.stringify(o));
  function remember(before, after, extra) {
    const token = crypto.randomBytes(9).toString('base64url');
    const t = Date.now();
    for (const [k, v] of UNDO) if (t - v.at > UNDO_TTL) UNDO.delete(k);
    UNDO.set(token, Object.assign({ at: t, itemId: after.id, studentId: after.student_id, before: before ? clone(before) : null, afterRev: after.rev }, extra || {}));
    return token;
  }

  /* ------------------------------------------------- filing in Documents */
  /*
   * "A final SOP, LOR or CV is filed under Documents automatically." The
   * approved version (a LOR's signed copy, when there is one) goes on the
   * matching Documents row, verified, "From Glovels · Letters & CV". Reopening
   * takes it out again (kept, as every removed file is). Idempotent: it looks
   * at where the item stands and puts Documents in step.
   */
  /* Returns true when it changed it.data (a new docId). `restore` is Undo:
     the copy an undone reopen took out goes back, rather than a new one. */
  function syncFiling(it, restore) {
    const slot = L.TYPES[it.type].slot;
    if (!slot) return false;
    const sid = it.student_id;
    const want = it.status === 'final';
    const doc = it.data.docId ? db.docById(sid, it.data.docId) : null;
    const filed = !!doc && String(doc.doc_key) === slot;
    if (want && !filed) {
      if (restore && doc && String(doc.doc_key) === 'removed:' + slot) {
        db.moveDocFileIn(sid, doc.id, slot);
        return false;
      }
      const src = it.data.signed || L.lastApproved(it) || L.latest(it);
      if (!src || !src.stored) return false;
      const from = path.join(uploadDir, String(sid), 'letters', src.stored);
      if (!fs.existsSync(from)) return false;
      const dir = path.join(uploadDir, String(sid));
      const ext = (path.extname(src.file || '') || '').slice(0, 10).replace(/[^.a-z0-9]/gi, '');
      const stored = slot + '-letters-' + it.id + '-' + Date.now() + ext;
      fs.copyFileSync(from, path.join(dir, stored));
      const bytes = fs.statSync(path.join(dir, stored)).size;
      db.addDocument(sid, slot, src.file || (slot + ext), stored, bytes, 'staff');
      const rec = db.docsInKey(sid, slot).find(d => String(d.stored_name) === stored);
      if (rec) {
        db.setFileState(sid, rec.id, 'ok');
        db.setFileUploader(sid, rec.id, 'Glovels · Letters & CV');
        it.data.docId = Number(rec.id);
        return true;
      }
    } else if (!want && filed) {
      db.moveDocFileOut(sid, doc.id, slot);
    }
    return false;
  }

  /* ------------------------------------------------------------- history */
  const hist = (it, s, what, extra) => {
    const h = it.data.history || (it.data.history = []);
    const id = (h.length ? Math.max(...h.map(x => Number(x.id) || 0)) : 0) + 1;
    h.push(Object.assign({ id, at: new Date().toISOString(), by: String(s.name || ''), byId: Number(s.id), what }, extra || {}));
  };

  /* ------------------------------------------------------- the reading */
  const loadItem = (res, s, id) => {
    const it = db.letterById(id);
    if (!it) { json(res, 404, { error: 'No such letter or CV.' }); return null; }
    if (!seesItem(s, it)) { json(res, 403, { error: 'That student’s letters are not part of your access.' }); return null; }
    const st = db.studentById(it.student_id);
    if (!st || st.role !== 'student') { json(res, 404, { error: 'No such student' }); return null; }
    return { it, st };
  };
  /* The second of two people acting at once is told, with the row as it is now. */
  const stale = (res, s, st, it, b) => {
    if (b && b.rev != null && Number(b.rev) !== Number(it.rev)) {
      json(res, 409, { error: 'Someone else changed this a moment ago — it is shown as it is now.', conflict: true, item: view(s, st, it) });
      return true;
    }
    return false;
  };
  /* Save, or 409 if somebody saved first; then the answer every write gives. */
  function commit(res, s, st, it, before, message, extra) {
    const rev = before.rev;
    if (!db.saveLetter(it, rev)) {
      /* Nothing else has been touched yet; a file this request wrote goes. */
      ((extra && extra.files) || []).forEach(f => { try { fs.unlinkSync(f); } catch (e) { /* gone */ } });
      const now = db.letterById(it.id);
      json(res, 409, { error: 'Someone else changed this a moment ago — it is shown as it is now.', conflict: true, item: now ? view(s, st, now) : null });
      return true;
    }
    /* Documents moves only once the change itself is saved. */
    let after = db.letterById(it.id);
    if (syncFiling(after)) { db.saveLetter(after, after.rev); after = db.letterById(it.id); }
    const undo = remember(before, after, extra);
    try { db.log(s.name, 'letters: ' + (message || 'changed'), st.name + ' · ' + L.itemSaid(after) + ' (' + L.code(after) + ')'); } catch (e) { /* the change stands */ }
    try {
      if (ctx.live && ctx.live.toStaff) [...new Set([after.writer_id, after.reviewer_id, st.counsellor_id].map(Number).filter(Boolean))]
        .forEach(sid => ctx.live.toStaff(sid, 'letters', { studentId: st.id, itemId: after.id }));
    } catch (e) { /* not fatal */ }
    if (extra && typeof extra.then === 'function') { try { extra.then(after); } catch (e) { console.error('[letters] after', e && e.message); } }
    json(res, 200, { ok: true, message, undo, item: view(s, st, after), letters: fileView(s, st, { lite: true }) });
    return true;
  }

  /* ------------------------------------------------------- GET the list */
  route('GET', /^\/api\/staff\/student\/(\d+)\/items$/, caseworkOnly(async (req, res, s, m) => {
    const sid = Number(m[1]);
    const st = db.studentById(sid);
    if (!st || st.role !== 'student') return json(res, 404, { error: 'No such student' });
    const mineAny = db.lettersFor(sid).some(it => Number(it.writer_id) === Number(s.id) || Number(it.reviewer_id) === Number(s.id));
    if (!db.canSee(s, sid) && !mineAny) return json(res, 403, { error: 'That student is not assigned to you' });
    return json(res, 200, fileView(s, st));
  }));

  /* ----------------------------------------------------------- add one */
  const pickReviewer = (writerId, st, wanted) => {
    const w = Number(writerId || 0);
    if (wanted !== undefined) return Number(wanted || 0);
    const dr = defaultReviewerId();
    if (dr && dr !== w) return dr;
    const c = Number(st.counsellor_id || 0);
    if (c && c !== w && isStaff(db.studentById(c))) return c;
    return 0;
  };
  const validStaff = id => !id || pool().some(p => p.id === Number(id));

  route('POST', /^\/api\/staff\/student\/(\d+)\/items$/, caseworkOnly(async (req, res, s, m) => {
    const sid = Number(m[1]);
    const st = db.studentById(sid);
    if (!st || st.role !== 'student') return json(res, 404, { error: 'No such student' });
    if (!L.can(s, st, null).manage) return json(res, 403, { error: 'Only the student’s counsellor or an admin adds a letter or CV.' });
    const b = await readJson(req);
    const type = String(b.type || '');
    if (!L.TYPES[type]) return json(res, 422, { error: 'Choose what it is: SOP, motivation letter, LOR or Academic CV.' });
    const all = db.lettersFor(sid);
    if (type === 'cv' && all.some(it => it.type === 'cv'))
      return json(res, 422, { error: 'This student already has an Academic CV here. One CV is used for every application.' });
    const recommender = type === 'lor' ? L.oneLine(b.recommender, L.RECOMMENDER_MAX) : '';
    if (type === 'lor' && !recommender && !b.allowNoRecommender) return json(res, 422, { error: 'Name the recommender, so two LORs can be told apart.', field: 'recommender' });
    const listed = new Set(officeList(sid).map(r => String(r.prog_id)));
    const unis = (Array.isArray(b.unis) ? b.unis : []).map(String).filter((x, i, a) => listed.has(x) && a.indexOf(x) === i);
    const writerId = b.writerId === undefined ? Number(st.counsellor_id || 0) : Number(b.writerId || 0);
    if (!validStaff(writerId)) return json(res, 422, { error: 'Choose someone on the staff to write it.' });
    const reviewerId = pickReviewer(writerId, st, b.reviewerId);
    if (!validStaff(reviewerId)) return json(res, 422, { error: 'Choose someone on the staff to review it.' });
    if (reviewerId && writerId && reviewerId === writerId) return json(res, 422, { error: 'The reviewer cannot be the person writing it' });
    const created = db.addLetter({ studentId: sid, type, writerId, reviewerId,
      data: { unis, recommender, rounds: 0, createdFrom: b.from === 'shortlist' ? 'shortlist' : 'hand', versions: [], history: [], comments: [] } });
    const it = clone(created);
    hist(it, s, 'Added' + (writerId ? ' · assigned to ' + staffName(writerId) : ' · unassigned') + (reviewerId ? ' · reviewer ' + staffName(reviewerId) : ''));
    db.saveLetter(it, created.rev);
    const after = db.letterById(it.id);
    const undo = remember(null, after);
    try { db.log(s.name, 'letters: added', st.name + ' · ' + L.itemSaid(after) + ' (' + L.code(after) + ')'); } catch (e) { /* stands */ }
    return json(res, 200, { ok: true, message: L.itemSaid(after) + ' added', undo, item: view(s, st, after), letters: fileView(s, st, { lite: true }) });
  }));

  /* ----------------------------------- writer, reviewer, recommender, due */
  route('PUT', /^\/api\/staff\/items\/(\d+)$/, caseworkOnly(async (req, res, s, m) => {
    const b = await readJson(req);
    const got = loadItem(res, s, Number(m[1])); if (!got) return true;
    const { st } = got; const before = got.it; const it = clone(before);
    if (stale(res, s, st, before, b)) return true;
    const C = L.can(s, st, before);
    const said = [];
    const touches = ['writerId', 'reviewerId', 'recommender', 'dueOverride', 'unis'].filter(k => b[k] !== undefined);
    if (!touches.length) return json(res, 422, { error: 'Nothing to change.' });
    if (!C.manage) return json(res, 403, { error: 'Only the student’s counsellor or an admin changes this.' });
    if (it.status === 'final' && (b.writerId !== undefined || b.reviewerId !== undefined)) return json(res, 422, { error: 'This is final. Reopen it to change who writes or reviews it.' });
    if (b.writerId !== undefined) {
      const w = Number(b.writerId || 0);
      if (!validStaff(w)) return json(res, 422, { error: 'Choose someone on the staff to write it.' });
      if (w !== Number(it.writer_id || 0)) {
        const was = staffName(it.writer_id);
        it.writer_id = w || null;
        hist(it, s, w ? 'Assigned to ' + staffName(w) : 'Unassigned', { from: was, to: staffName(w) });
        said.push(w ? 'Assigned to ' + staffName(w) : 'Unassigned');
        /* The reviewer cannot be the writer: the writer moving onto the
           reviewer's seat hands the review to the default reviewer, or to
           the counsellor if the writer is the default reviewer. */
        if (w && Number(it.reviewer_id || 0) === w && b.reviewerId === undefined) {
          const nr = pickReviewer(w, st);
          it.reviewer_id = nr || null;
          hist(it, s, nr ? 'Reviewer changed to ' + staffName(nr) : 'Reviewer cleared', { from: staffName(w), to: staffName(nr), note: 'The reviewer cannot be the person writing it' });
          said.push(nr ? 'the reviewer is now ' + staffName(nr) + ', as the writer cannot review their own work' : 'choose a reviewer, as the writer cannot review their own work');
        }
      }
    }
    if (b.reviewerId !== undefined) {
      const r = Number(b.reviewerId || 0);
      if (!validStaff(r)) return json(res, 422, { error: 'Choose someone on the staff to review it.' });
      if (r && r === Number(it.writer_id || 0)) return json(res, 422, { error: 'The reviewer cannot be the person writing it' });
      if (r !== Number(it.reviewer_id || 0)) {
        const was = staffName(it.reviewer_id);
        it.reviewer_id = r || null;
        hist(it, s, r ? 'Reviewer changed to ' + staffName(r) : 'Reviewer cleared', { from: was, to: staffName(r) });
        said.push(r ? 'Reviewer: ' + staffName(r) : 'Reviewer cleared');
      }
    }
    if (b.recommender !== undefined) {
      if (it.type !== 'lor') return json(res, 422, { error: 'Only a LOR has a recommender.' });
      const r = L.oneLine(b.recommender, L.RECOMMENDER_MAX);
      if (!r) return json(res, 422, { error: 'Name the recommender, so two LORs can be told apart.', field: 'recommender' });
      if (r !== it.data.recommender) {
        hist(it, s, 'Recommender set to ' + r, { from: it.data.recommender || '', to: r });
        it.data.recommender = r; said.push('Recommender: ' + r);
      }
    }
    if (b.dueOverride !== undefined) {
      const d = String(b.dueOverride || '');
      if (d && !L.isDay(d)) return json(res, 422, { error: 'Give the date as a day.' });
      if (d !== String(it.data.dueOverride || '')) {
        it.data.dueOverride = d;
        hist(it, s, d ? 'Due date set by hand to ' + d : 'Due date back to 10 days before the deadline', { from: before.data.dueOverride || '', to: d });
        said.push(d ? 'Due date set by hand' : 'Due date back to automatic');
      }
    }
    if (b.unis !== undefined) {
      const listed = new Set(officeList(st.id).map(r => String(r.prog_id)));
      const unis = (Array.isArray(b.unis) ? b.unis : []).map(String).filter((x, i, a) => listed.has(x) && a.indexOf(x) === i);
      if (unis.join() !== (it.data.unis || []).join()) {
        it.data.unis = unis;
        hist(it, s, 'Universities changed', { to: unis.map(p => uniView(p).university).join(', ') });
        said.push('Universities updated');
      }
    }
    if (!said.length) return json(res, 200, { ok: true, message: 'Nothing changed', item: view(s, st, before), letters: fileView(s, st, { lite: true }) });
    const msg = said.join(' · ');
    return commit(res, s, st, it, before, msg.charAt(0).toUpperCase() + msg.slice(1));
  }));

  /* ---------------------------------------------------------------- upload */
  route('POST', /^\/api\/staff\/items\/(\d+)\/versions$/, caseworkOnly(async (req, res, s, m) => {
    const got = loadItem(res, s, Number(m[1])); if (!got) return true;
    const { st } = got; let before = got.it;
    let plan = L.planUpload(s, st, before);
    if (!plan.ok) { try { req.resume(); } catch (e) {} return json(res, plan.status, { error: plan.error }); }
    const ct = req.headers['content-type'] || '';
    const bm = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
    if (!bm) return json(res, 400, { error: 'Expected a file upload' });
    let raw;
    try { raw = await readBody(req, 25 * 1024 * 1024); } catch (e) { return json(res, 413, { error: 'The file is over 10 MB' }); }
    const parsed = parseMultipart(raw, (bm[1] || bm[2]).trim());
    const f = parsed.file;
    if (!f || !f.data || !f.data.length) return json(res, 400, { error: 'No file arrived. Try again.' });
    const bad = L.fileProblem(f.filename, f.data);
    if (bad) return json(res, bad.status, { error: bad.error });
    /* The item as it is now the file has arrived (an upload takes a while). */
    before = db.letterById(before.id);
    if (!before) return json(res, 404, { error: 'No such letter or CV.' });
    plan = L.planUpload(s, st, before);
    if (!plan.ok) return json(res, plan.status, { error: plan.error });
    const it = clone(before);
    if (parsed.fields && parsed.fields.rev != null && String(parsed.fields.rev) !== '' && Number(parsed.fields.rev) !== Number(before.rev))
      return stale(res, s, st, before, { rev: parsed.fields.rev }) && true;
    const dir = path.join(uploadDir, String(st.id), 'letters');
    fs.mkdirSync(dir, { recursive: true });
    const ext = '.' + String(f.filename).toLowerCase().split('.').pop();
    const stored = 'item-' + it.id + '-' + (plan.signed ? 'signed' : 'v' + plan.n) + '-' + Date.now() + ext;
    fs.writeFileSync(path.join(dir, stored), f.data);
    const file = L.oneLine(f.filename, 160) || ('upload' + ext);
    const at = new Date().toISOString();
    const rv = staffName(it.reviewer_id);
    if (plan.signed) {
      it.data.signed = { file, stored, bytes: f.data.length, by: String(s.name || ''), byId: Number(s.id), at };
      it.status = 'final'; it.data.finalAt = at;
      hist(it, s, 'Signed copy uploaded · ' + file, { from: L.ST.recommender.label, to: L.ST.final.label });
    } else {
      const v = { n: plan.n, file, stored, bytes: f.data.length, by: String(s.name || ''), byId: Number(s.id), at };
      /* Patch 360: the text, read once now, for the preview and the checks. */
      try { v.text = DOCTEXT.paragraphs(file, f.data); } catch (e) { v.text = { unreadable: true }; }
      if (plan.inReview) v.sentAt = at;
      (it.data.versions || (it.data.versions = [])).push(v);
      hist(it, s, 'Version ' + plan.n + ' uploaded · ' + file, plan.to !== it.status ? { from: L.ST[it.status].label, to: L.ST[plan.to].label } : {});
      it.status = plan.to;
    }
    return commit(res, s, st, it, before, plan.say(rv), { files: [path.join(dir, stored)] });
  }));

  /* ------------------------------------------------------------- moves */
  function doMove(res, s, st, before, b) {
    const it = clone(before);
    const names = { reviewer: staffName(it.reviewer_id), writer: staffName(it.writer_id) };
    const to = String(b.to || '');
    const plan = L.planMove(s, st, before, to, { note: b.note, via: b.via, version: b.version, names });
    if (!plan.ok) {
      if (plan.status === 409) return json(res, 409, { error: plan.error, conflict: true, item: view(s, st, before) });
      return json(res, plan.status, { error: plan.error });
    }
    const at = new Date().toISOString();
    const from = L.ST[it.status].label;
    const v = L.latest(it);
    const via = L.VIA_SAID[b.via] || '';
    let msg = '';
    const mv = (what, extra) => hist(it, s, what, Object.assign({ from, to: L.ST[to].label }, extra || {}));
    let wasShared = false;
    switch (plan.action) {
      case 'draft': mv('Marked as drafting'); msg = 'Marked as drafting'; break;
      case 'send':
        v.sentAt = at; it.data.needNewAfter = 0;
        mv('Sent to ' + names.reviewer + ' for review · version ' + v.n);
        msg = 'Version ' + v.n + ' sent to ' + names.reviewer + ' for review'; break;
      case 'approve':
        wasShared = !!L.lastApproved(it);
        v.approvedBy = String(s.name || ''); v.approvedById = Number(s.id); v.approvedAt = at;
        if (!v.sentAt) v.sentAt = at;
        it.data.sharedAt = at; it.data.sentBack = null;
        mv('Approved version ' + v.n + ' · sent to the student');
        msg = 'Version ' + v.n + ' approved · with the student'; break;
      case 'sendback': {
        const note = L.clean(b.note, L.SEND_BACK_MAX);
        it.data.needNewAfter = v ? v.n : 0;
        it.data.sentBack = { by: String(s.name || ''), byId: Number(s.id), at, note, v: v ? v.n : 0 };
        (it.data.comments || (it.data.comments = [])).push({ id: Date.now(), at, by: String(s.name || ''), byId: Number(s.id), body: note, kind: 'sendback' });
        mv('Sent back to ' + (names.writer || 'the writer'), { note });
        msg = 'Sent back to ' + (names.writer || 'the writer'); break;
      }
      case 'asked': {
        const note = L.clean(b.note, L.ASK_MAX);
        it.data.rounds = Number(it.data.rounds || 0) + 1;
        it.data.needNewAfter = v ? v.n : 0;
        it.data.studentAsked = { note, via: b.via, by: String(s.name || ''), at };
        mv('Student asked for changes, ' + via + ', recorded by ' + s.name, { note });
        msg = 'Student asked for changes · back to Revising'; break;
      }
      case 'approved':
        it.data.finalAt = at;
        mv('Student approved, ' + via + ', recorded by ' + s.name);
        msg = 'Student approved · Final' + (L.TYPES[it.type].slot ? ' · filed under Documents' : ''); break;
      case 'torecommender':
        it.data.recommenderAt = at;
        mv('Student approved, ' + via + ', recorded by ' + s.name + ' · sent to ' + it.data.recommender);
        msg = 'Student approved · with the recommender to sign'; break;
      case 'signed':
        it.data.finalAt = at;
        mv('Signed copy received · Final');
        msg = 'Signed copy received · Final · filed under Documents'; break;
      case 'reopen':
        it.data.finalAt = '';
        /* A LOR's signed copy belongs to the round that ended; the next
           round needs its own. */
        if (it.data.signed) { (it.data.earlierSigned || (it.data.earlierSigned = [])).push(it.data.signed); it.data.signed = null; }
        mv('Reopened');
        msg = 'Reopened · Revising' + (L.TYPES[it.type].slot ? ' · its file has left Documents' : ''); break;
    }
    it.status = to;
    /* Patch 360: an approval tells the student (or their agency). */
    return commit(res, s, st, it, before, msg, plan.action === 'approve' ? { then: after => tellReady(st, after, wasShared) } : null);
  }
  route('POST', /^\/api\/staff\/items\/(\d+)\/move$/, caseworkOnly(async (req, res, s, m) => {
    const b = await readJson(req);
    const got = loadItem(res, s, Number(m[1])); if (!got) return true;
    if (stale(res, s, got.st, got.it, b)) return true;
    return doMove(res, s, got.st, got.it, b);
  }));
  route('POST', /^\/api\/staff\/items\/(\d+)\/approve$/, caseworkOnly(async (req, res, s, m) => {
    const b = await readJson(req);
    const got = loadItem(res, s, Number(m[1])); if (!got) return true;
    const C0 = L.can(s, got.st, got.it);
    if (!C0.approve) return json(res, 403, { error: C0.roles.writer || C0.ownUpload ? 'You cannot approve your own work. The reviewer cannot be the writer.' : 'Only the reviewer or an admin approves it.' });
    if (got.it.status !== 'review') {
      const lt = L.latest(got.it);
      return json(res, 409, { error: got.it.status === 'student' && lt && lt.approvedAt ? 'This version was already approved.' : 'It is not waiting for review any more.', conflict: true, item: view(s, got.st, got.it) });
    }
    return doMove(res, s, got.st, got.it, { to: 'student', version: b.version });
  }));
  route('POST', /^\/api\/staff\/items\/(\d+)\/send-back$/, caseworkOnly(async (req, res, s, m) => {
    const b = await readJson(req);
    const got = loadItem(res, s, Number(m[1])); if (!got) return true;
    const C0 = L.can(s, got.st, got.it);
    if (!C0.approve) return json(res, 403, { error: C0.roles.writer || C0.ownUpload ? 'You cannot review your own work.' : 'Only the reviewer or an admin sends it back.' });
    if (got.it.status !== 'review') return json(res, 409, { error: 'It is not waiting for review any more.', conflict: true, item: view(s, got.st, got.it) });
    if (b.version != null && L.latest(got.it) && Number(b.version) !== Number(L.latest(got.it).n))
      return json(res, 409, { error: 'A newer version arrived while you were reading.', conflict: true, item: view(s, got.st, got.it) });
    return doMove(res, s, got.st, got.it, { to: 'drafting', note: b.note, version: b.version });
  }));

  /* ------------------------------------------------------------ comments */
  route('POST', /^\/api\/staff\/items\/(\d+)\/comments$/, caseworkOnly(async (req, res, s, m) => {
    const b = await readJson(req);
    const got = loadItem(res, s, Number(m[1])); if (!got) return true;
    const { st } = got; const before = got.it; const it = clone(before);
    if (!L.can(s, st, before).comment) return json(res, 403, { error: 'Only the counsellor, the writer, the reviewer or an admin comments here.' });
    const body = L.clean(b.body, L.COMMENT_MAX);
    if (!body) return json(res, 422, { error: 'Write the comment first.' });
    (it.data.comments || (it.data.comments = [])).push({ id: Date.now(), at: new Date().toISOString(), by: String(s.name || ''), byId: Number(s.id), body });
    return commit(res, s, st, it, before, 'Comment added');
  }));

  /* ---------------------------------------------------------------- undo */
  route('POST', /^\/api\/staff\/items\/(\d+)\/undo$/, caseworkOnly(async (req, res, s, m) => {
    const id = Number(m[1]);
    const b = await readJson(req);
    const u = UNDO.get(String(b.token || ''));
    if (!u || u.itemId !== id || Date.now() - u.at > UNDO_TTL) return json(res, 410, { error: 'That can no longer be undone.' });
    const cur = db.letterById(id);
    const st = db.studentById(u.studentId);
    if (!st) return json(res, 404, { error: 'No such student' });
    if (!cur) return json(res, 410, { error: 'That can no longer be undone.' });
    if (!seesItem(s, cur)) return json(res, 403, { error: 'That student’s letters are not part of your access.' });
    if (Number(cur.rev) !== Number(u.afterRev)) return json(res, 409, { error: 'It has changed since — not undone.', conflict: true, item: view(s, st, cur) });
    UNDO.delete(String(b.token));
    (u.files || []).forEach(f => { try { fs.unlinkSync(f); } catch (e) { /* already gone */ } });
    if (!u.before) {
      db.deleteLetter(id);
      try { db.log(s.name, 'letters: undid adding', st.name + ' · ' + L.itemSaid(cur)); } catch (e) {}
      return json(res, 200, { ok: true, message: 'Undone', removed: id, letters: fileView(s, st, { lite: true }) });
    }
    const back = clone(u.before);
    /* What the undone change filed in Documents comes out again. */
    const slot = L.TYPES[cur.type].slot;
    if (slot && cur.data.docId && Number(cur.data.docId) !== Number(back.data.docId || 0)) {
      const d = db.docById(cur.student_id, cur.data.docId);
      if (d && String(d.doc_key) === slot) db.moveDocFileOut(cur.student_id, d.id, slot);
    }
    db.saveLetter(back, cur.rev);
    { const b2 = db.letterById(id); if (syncFiling(b2, true)) db.saveLetter(b2, b2.rev); }
    try { db.log(s.name, 'letters: undid a change', st.name + ' · ' + L.itemSaid(back)); } catch (e) {}
    const after = db.letterById(id);
    return json(res, 200, { ok: true, message: 'Undone', item: view(s, st, after), letters: fileView(s, st, { lite: true }) });
  }));

  /* ------------------------------------------------------------ a file */
  route('GET', /^\/api\/staff\/items\/(\d+)\/open\/(\d+|signed)$/, caseworkOnly(async (req, res, s, m) => {
    const got = loadItem(res, s, Number(m[1])); if (!got) return true;
    const n = m[2];
    const ok = n === 'signed' ? !!got.it.data.signed : (got.it.data.versions || []).some(v => String(v.n) === n);
    if (!ok) return json(res, 404, { error: 'Not found' });
    const viewIt = new URL(req.url, 'http://x').searchParams.get('view') === '1';
    res.writeHead(302, { Location: signedOf(got.it.id, n) + (viewIt ? '&view=1' : ''), 'Cache-Control': 'no-store' });
    res.end();
    return true;
  }));

  route('GET', /^\/api\/staff\/items\/(\d+)\/file\/(\d+|signed)$/, caseworkOnly(async (req, res, s, m) => {
    const id = Number(m[1]); const n = m[2];
    const q = new URL(req.url, 'http://x').searchParams;
    const exp = Number(q.get('e') || 0), t = String(q.get('t') || '');
    const good = exp > Date.now() && /^[A-Za-z0-9_-]{32}$/.test(t) && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(sign(id, n, exp)));
    if (!good) return json(res, 403, { error: 'This link has expired. Open the letter again from Letters & CV.' });
    const got = loadItem(res, s, id); if (!got) return true;
    const it = got.it;
    const rec = n === 'signed' ? it.data.signed : (it.data.versions || []).find(v => String(v.n) === n);
    if (!rec || !rec.stored) return json(res, 404, { error: 'Not found' });
    const file = path.join(uploadDir, String(it.student_id), 'letters', rec.stored);
    if (!fs.existsSync(file)) return json(res, 404, { error: 'Not found' });
    const ext = String(rec.file || '').toLowerCase().split('.').pop();
    const inline = q.get('view') === '1' && ext === 'pdf';
    res.writeHead(200, {
      'Content-Type': inline ? 'application/pdf' : 'application/octet-stream',
      'Content-Disposition': inline ? 'inline' : disposition(rec.file || 'letter'),
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    });
    fs.createReadStream(file).pipe(res);
    return true;
  }));

  /* --------------------------------------------------------- the setting */
  route('GET', '/api/staff/letters/settings', caseworkOnly(async (req, res) => {
    const dr = defaultReviewerId();
    return json(res, 200, { defaultReviewer: dr ? { id: dr, name: staffName(dr) } : null, staff: pool() });
  }));
  route('PUT', '/api/staff/letters/settings', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Only an admin chooses the default reviewer.' });
    const b = await readJson(req);
    const id = Number(b.defaultReviewerId || 0);
    if (id && !pool().some(p => p.id === id)) return json(res, 422, { error: 'Choose someone on the staff.' });
    db.setContent(SETTINGS_KEY, Object.assign({}, settings(), { defaultReviewerId: id }), s.name || 'staff');
    try { db.log(s.name, 'letters: default reviewer', id ? staffName(id) : 'none'); } catch (e) {}
    return json(res, 200, { ok: true, defaultReviewer: id ? { id, name: staffName(id) } : null });
  }));

  /* ------------------------------------------- My writing and Reviews */
  /*
   * Patch 358/359: the writer's and the reviewer's lists, across students.
   * Each row is the item's view plus who the student is; a person sees the
   * items they write (My writing) or review (Reviews) — never anyone else's.
   */
  const profileBits = sid => {
    let p = {};
    try { p = db.getProfile(sid) || {}; } catch (e) { p = {}; }
    const yrs = [p.d_start, p.d_pass || p.d_year].filter(Boolean).map(x => String(x).slice(0, 4)).join('\u2013');
    return {
      degree: [p.d_course, p.d_uni].filter(Boolean).join(' · ') + (yrs ? ', ' + yrs : ''),
      cgpa: p.d_cgpa ? String(p.d_cgpa) + (p.d_max ? ' / ' + p.d_max : '') : '',
      english: p.e_test ? String(p.e_test) + (p.e_score ? ' ' + p.e_score : '') : '',
      work: String(p.w_has || '') === 'no' ? '' : [p.w_role, p.w_emp].filter(Boolean).join(', ') + (p.w_months ? ', ' + p.w_months + ' months' : ''),
      papers: p.g_papers ? String(p.g_papers) : '',
      why: p.g_why ? String(p.g_why).slice(0, 600) : '',
    };
  };
  function rowFor(s, it, today, full) {
    const st = db.studentById(it.student_id);
    if (!st || st.role !== 'student') return null;
    const v = view(s, st, it, today);
    v.student = { id: st.id, name: st.name, code: 'GLV-S-' + String(st.id).padStart(4, '0'), closed: !db.openFile(st) };
    v.counsellor = st.counsellor_id ? { id: Number(st.counsellor_id), name: staffName(st.counsellor_id) } : null;
    v.canSeeFile = db.canSee(s, st.id);
    /* What it is waiting on, and since when. */
    const lt = L.latest(it);
    const since = it.status === 'review' ? (lt && lt.sentAt) : it.status === 'student' ? it.data.sharedAt : it.status === 'recommender' ? it.data.recommenderAt : '';
    v.waitingDays = since ? Math.max(0, DAYS.daysBetweenDays(DAYS.istDay(since), today)) : null;
    v.sentAt = (lt && lt.sentAt) || '';
    /* Round with the reviewer: how many times a version went for review. */
    v.reviewRound = (it.data.versions || []).filter(x => x.sentAt).length;
    v.reReview = (it.data.history || []).some(h => /^Sent back to /.test(h.what));
    v.studentAskedNew = !!(it.data.studentAsked && it.status === 'review' && L.latest(it) && Number(L.latest(it).n) > Number((L.lastApproved(it) || {}).n || 0));
    const ck = checksFor(it);
    v.warnings = ck ? ck.warnings : 0;
    v.checksRan = !!ck && !ck.unreadable;
    if (full) {
      v.checks = ck;
      v.text = textFor(it);
      v.profile = profileBits(st.id);
      v.brief = (it.data.unis || []).map(pid => { const p = progOf(pid); const a = asksOf(p); return { university: p ? p.university : '', program: p ? p.program : '', words: a.words, asks: a }; });
    }
    return v;
  }
  /* Patch 360: what the checks compare a version with. */
  /* Every university in the catalogue, for "no other university is named"
     (section 9): a letter written for another student's university is the
     mistake this catches, and that university is seldom on this student's
     list. Short names are left out (too easy to match by chance). Kept for
     ten minutes. */
  let CAT_NAMES = { at: 0, list: [] };
  function catalogueNames() {
    if (Date.now() - CAT_NAMES.at < 10 * 60 * 1000) return CAT_NAMES.list;
    let list = [];
    try { list = [...new Set((db.uniNamesOnSite() || []).map(r => String(r.university || '').trim()).filter(n => n.length >= 8))]; } catch (e) { list = CAT_NAMES.list; }
    CAT_NAMES = { at: Date.now(), list };
    return list;
  }
  function checkCtx(it) {
    let p = {};
    try { p = db.getProfile(it.student_id) || {}; } catch (e) { p = {}; }
    const y4 = x => { const m = /((?:19|20)\d{2})/.exec(String(x || '')); return m ? m[1] : ''; };
    const mine = (it.data.unis || []).map(String);
    const unis = mine.map(pid => { const pr = progOf(pid); return pr ? { name: String(pr.university || ''), short: String(pr.shortName || ''), words: asksOf(pr).words } : null; }).filter(Boolean);
    const listed = (db.getShortlist(it.student_id) || []).filter(r => !mine.includes(String(r.prog_id))).map(r => String(r.university || '')).filter(Boolean);
    /* A CV is checked against the student's own list only: it can name the
       college they studied at, which may well be in the catalogue. */
    const others = [...new Set(it.type === 'cv' ? listed : listed.concat(catalogueNames()))];
    return { unis, others, recommender: it.data.recommender || '',
      profile: { start: y4(p.d_start), end: y4(p.d_pass || p.d_year), cgpa: p.d_cgpa ? String(p.d_cgpa).replace(/[^0-9.]/g, '') : '', english: p.e_score ? String(p.e_score).replace(/[^0-9.]/g, '') : '', englishTest: String(p.e_test || '') } };
  }
  function checksFor(it) {
    const vs = it.data.versions || [];
    const lt = vs[vs.length - 1];
    if (!lt || !lt.text) return null;
    return L.checksOf(it, lt.text, checkCtx(it));
  }
  function textFor(it) {
    const vs = it.data.versions || [];
    const lt = vs[vs.length - 1];
    if (!lt) return null;
    if (!lt.text) return null;
    if (lt.text.unreadable) return { unreadable: true };
    const c = checksFor(it);
    return { paras: L.diffParas(lt.text, vs.length > 1 ? vs[vs.length - 2].text : null), flags: c ? c.flags : [] };
  }
  const isWritersMove = it => ['tostart', 'drafting', 'revising'].includes(it.status);
  const sentBackOpen = it => it.status === 'drafting' && !!it.data.sentBack && L.needsNew(it);
  const askedOpen = it => it.status === 'revising' && !!it.data.studentAsked && L.needsNew(it);
  function writingList(s) {
    const today = DAYS.istDay(Date.now());
    const mine = db.lettersByWriter(s.id);
    const rows = mine.map(it => ({ it, v: rowFor(s, it, today) })).filter(x => x.v && !x.v.student.closed);
    const key = x => x.v.due.date || '9999-99-99';
    const rank = x => x.it.status === 'final' ? 3 : isWritersMove(x.it) ? ((sentBackOpen(x.it) || askedOpen(x.it)) ? 0 : 1) : 2;
    rows.sort((a, b) => rank(a) - rank(b) || key(a).localeCompare(key(b)) || a.it.id - b.it.id);
    rows.forEach(x => {
      x.v.writersMove = isWritersMove(x.it);
      x.v.sentBackOpen = sentBackOpen(x.it);
      x.v.askedOpen = askedOpen(x.it);
    });
    const open = rows.filter(x => x.it.status !== 'final');
    const counts = {
      move: rows.filter(x => x.v.writersMove).length,
      sentback: rows.filter(x => x.v.sentBackOpen || x.v.askedOpen).length,
      waiting: rows.filter(x => ['review', 'student', 'recommender'].includes(x.it.status)).length,
      week: open.filter(x => x.v.due.days != null && x.v.due.days >= 0 && x.v.due.days <= 7).length,
      late: open.filter(x => x.v.due.late).length,
      final: rows.filter(x => x.it.status === 'final').length,
    };
    return { items: rows.map(x => x.v), counts };
  }
  function reviewList(s) {
    const today = DAYS.istDay(Date.now());
    const thirty = DAYS.addDays(today, -30);
    const mine = db.lettersByReviewer(s.id).filter(it => Number(it.writer_id) !== Number(s.id));
    const rows = mine.map(it => ({ it, v: rowFor(s, it, today) })).filter(x => x.v && !x.v.student.closed);
    rows.forEach(x => {
      const it = x.it;
      const sb = it.data.sentBack;
      x.v.view = it.status === 'review' ? 'review'
        : (sb && Number(sb.byId) === Number(s.id) && ['drafting'].includes(it.status) && L.needsNew(it)) ? 'sentback'
        : null;
      const ap = (it.data.versions || []).filter(v2 => Number(v2.approvedById) === Number(s.id) && v2.approvedAt && DAYS.istDay(v2.approvedAt) >= thirty);
      x.v.approvedByMe = ap.length ? { n: ap[ap.length - 1].n, at: ap[ap.length - 1].approvedAt } : null;
    });
    const key = x => x.v.due.date || '9999-99-99';
    rows.sort((a, b) => key(a).localeCompare(key(b)) || a.it.id - b.it.id);
    const inRev = rows.filter(x => x.v.view === 'review');
    const counts = {
      review: inRev.length,
      soon: inRev.filter(x => x.v.due.days != null && x.v.due.days >= 0 && x.v.due.days <= 3).length,
      late: inRev.filter(x => x.v.due.late).length,
      warn: inRev.filter(x => x.v.warnings > 0).length,
      sentback: rows.filter(x => x.v.view === 'sentback').length,
      approved: rows.filter(x => x.v.approvedByMe).length,
      oldest: inRev.reduce((m, x) => Math.max(m, x.v.waitingDays || 0), 0),
    };
    return { items: rows.map(x => x.v).filter(v => v.view || v.approvedByMe), counts };
  }
  const countsFor = s => {
    const w = db.lettersByWriter(s.id).filter(it => isWritersMove(it) && (() => { const st = db.studentById(it.student_id); return st && db.openFile(st); })()).length;
    const r = db.lettersByReviewer(s.id).filter(it => it.status === 'review' && Number(it.writer_id) !== Number(s.id) && (() => { const st = db.studentById(it.student_id); return st && db.openFile(st); })()).length;
    return { writing: w, reviews: r };
  };
  route('GET', '/api/staff/my-writing', caseworkOnly(async (req, res, s) => json(res, 200, Object.assign(writingList(s), { me: { id: s.id, name: s.name } }))));
  route('GET', '/api/staff/reviews', caseworkOnly(async (req, res, s) => json(res, 200, Object.assign(reviewList(s), { me: { id: s.id, name: s.name } }))));
  route('GET', '/api/staff/letters/counts', caseworkOnly(async (req, res, s) => json(res, 200, countsFor(s))));
  /* One item with what the working and review panes need. */
  route('GET', /^\/api\/staff\/items\/(\d+)$/, caseworkOnly(async (req, res, s, m) => {
    const got = loadItem(res, s, Number(m[1])); if (!got) return true;
    const v = rowFor(s, got.it, DAYS.istDay(Date.now()), true);
    v.writersMove = isWritersMove(got.it); v.sentBackOpen = sentBackOpen(got.it); v.askedOpen = askedOpen(got.it);
    return json(res, 200, { item: v });
  }));
  /* The bell: a letter sent back to its writer, until a new version is up. */
  function alertsFor(s) {
    const out = [];
    db.lettersByWriter(s.id).forEach(it => {
      if (!sentBackOpen(it)) return;
      const st = db.studentById(it.student_id); if (!st || !db.openFile(st)) return;
      const sb = it.data.sentBack;
      out.push({ kind: 'letters', urgency: 'now', who: s.id,
        title: (sb.by || 'The reviewer') + ' sent ' + L.itemSaid(it) + ' for ' + st.name + ' back to you',
        detail: '\u201c' + String(sb.note || '').replace(/\s+/g, ' ').slice(0, 120) + '\u201d — open My writing',
        subject: { href: '/letters.html?v=writing&item=' + it.id }, at: sb.at });
    });
    return out;
  }

  /* ------------------------------------- what the student (or agency) sees */
  /*
   * Patch 360 (section 11.1): a view card per item once a version has been
   * approved — never before. The card keeps the last approved version while
   * changes the student asked for are being made, says "Updated <date>" when
   * a newer approved version replaced it, and "Final · in your Documents" at
   * the end. Notes, reviewers, checks and history never appear. For a
   * student an agency added, the card and the email go to the agency.
   */
  const viaAgency = st => !!(st && st.partner_id);
  function cardsFor(st) {
    return db.lettersFor(st.id).map(it => {
      const la = L.lastApproved(it);
      if (!la) return null;
      const approved = (it.data.versions || []).filter(x => x.approvedAt);
      const sa = it.data.studentAsked;
      const changing = it.status !== 'final' && it.status !== 'student' && it.status !== 'recommender' && !!sa && String(sa.at) > String(la.approvedAt);
      const unis = (it.data.unis || []).map(pid => { const p = progOf(pid); return p ? String(p.university || '') : ''; }).filter(Boolean);
      return { id: it.id, type: it.type, what: L.TYPES[it.type].long + (it.type === 'lor' && it.data.recommender ? ' (' + it.data.recommender + ')' : ''), unis,
        version: la.n, sharedAt: approved[0].approvedAt, updatedAt: approved.length > 1 ? la.approvedAt : '',
        state: it.status === 'final' ? 'final' : changing ? 'changing' : it.status === 'recommender' ? 'recommender' : 'ready',
        inDocuments: it.status === 'final' && !!L.TYPES[it.type].slot, pdf: /\.pdf$/i.test(la.file || '') };
    }).filter(Boolean);
  }
  function viewFor(it) {
    const la = L.lastApproved(it);
    if (!la) return null;
    const t = la.text && !la.text.unreadable ? la.text.paras : null;
    return { id: it.id, what: L.TYPES[it.type].long, version: la.n, paras: t, pdf: !t && /\.pdf$/i.test(la.file || '') };
  }
  function sendApprovedPdf(res, it, la) {
    const file = path.join(uploadDir, String(it.student_id), 'letters', la.stored);
    if (!/\.pdf$/i.test(la.file || '') || !fs.existsSync(file)) return json(res, 404, { error: 'Not found' });
    /* In the browser only: inline, never offered as a download. */
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(file).pipe(res);
    return true;
  }
  /* The student's own: GET /api/letters, …/:id/view, …/:id/pdf */
  const studentItem = (s, id) => {
    if (!s || s.role !== 'student') return null;
    const it = db.letterById(id);
    if (!it || Number(it.student_id) !== Number(s.id)) return null;
    const st = db.studentById(s.id);
    if (!st || viaAgency(st)) return null;
    return it;
  };
  route('GET', '/api/letters', async (req, res, s) => {
    if (!s || s.role !== 'student') return json(res, 403, { error: 'Not your workspace' });
    const st = db.studentById(s.id);
    return json(res, 200, { cards: st && !viaAgency(st) ? cardsFor(st) : [] });
  });
  route('GET', /^\/api\/letters\/(\d+)\/view$/, async (req, res, s, m) => {
    const it = studentItem(s, Number(m[1]));
    const v = it && viewFor(it);
    if (!v) return json(res, 403, { error: 'Not yours to read.' });
    return json(res, 200, v);
  });
  route('GET', /^\/api\/letters\/(\d+)\/pdf$/, async (req, res, s, m) => {
    const it = studentItem(s, Number(m[1]));
    const la = it && L.lastApproved(it);
    if (!la) return json(res, 403, { error: 'Not yours to read.' });
    return sendApprovedPdf(res, it, la);
  });
  /* The agency's: …/partner/letters/:id/view and /pdf, for its own students. */
  const agencyItem = (s, id) => {
    if (!s || s.role !== 'partner' || !ctx.theirStudent) return null;
    const it = db.letterById(id);
    if (!it) return null;
    const st = ctx.theirStudent(s, it.student_id);
    return st && viaAgency(st) ? it : null;
  };
  route('GET', /^\/api\/partner\/letters\/(\d+)\/view$/, async (req, res, s, m) => {
    const it = agencyItem(s, Number(m[1]));
    const v = it && viewFor(it);
    if (!v) return json(res, 403, { error: 'Not your student.' });
    return json(res, 200, v);
  });
  route('GET', /^\/api\/partner\/letters\/(\d+)\/pdf$/, async (req, res, s, m) => {
    const it = agencyItem(s, Number(m[1]));
    const la = it && L.lastApproved(it);
    if (!la) return json(res, 403, { error: 'Not your student.' });
    return sendApprovedPdf(res, it, la);
  });
  /* "Your <type> is ready to read" — when a version is first shared and
     when it is updated; to the agency for a student it added. */
  /* Which version of each item the student (or agency) was last told of,
     kept outside the item so it does not change the item's rev: an Undo and
     a second approval of the same version send nothing new. */
  const told = () => { try { return db.content('lettersTold') || {}; } catch (e) { return {}; } };
  function tellReady(st, it, update) {
    if (!ctx.mail || !ctx.EMAILS) return;
    const la = L.lastApproved(it);
    const n = la ? Number(la.n) : 0;
    const t0 = told();
    const had = Number(t0[it.id] || 0);
    if (n && had >= n) return;
    if (had) update = true;
    try { t0[it.id] = n; db.setContent('lettersTold', t0, 'system'); } catch (e) { /* send anyway */ }
    const what = L.TYPES[it.type].long;
    const site = String(ctx.siteUrl || '').replace(/\/+$/, '');
    let to = '', name = '', forWhom = '', link = '';
    if (viaAgency(st)) {
      const ag = db.studentById(st.partner_id);
      if (!ag || !ag.email) return;
      to = ag.email; name = ag.name || 'there'; forWhom = st.name; link = site + '/partner';
    } else {
      if (!st.email || Number(st.no_email)) return;
      to = st.email; name = st.name; link = site + '/dashboard#letters';
    }
    try { Promise.resolve(ctx.mail.send(Object.assign({ to }, ctx.EMAILS.letterReady({ name, what, forWhom, update, link })))).catch(() => {}); } catch (e) { /* the card is there either way */ }
  }

  /* ------------------------------- the morning list and the day-3 task */
  /*
   * Every few minutes, from 9:00 (India): each reviewer with work waiting
   * gets one email a day listing it, oldest first — never one per item. And
   * an item that has been with the student for 3 days gives the counsellor a
   * task: "Ask <student> about their <type>" (once per version shared).
   */
  const DIGEST_HOUR = process.env.LETTERS_DIGEST_HOUR != null && process.env.LETTERS_DIGEST_HOUR !== '' ? Number(process.env.LETTERS_DIGEST_HOUR) : 9;
  /* The list goes out in the morning only: a reviewer whose first item
     arrives in the evening hears the next morning, not at night. */
  const DIGEST_WINDOW = Number(process.env.LETTERS_DIGEST_HOURS) > 0 ? Number(process.env.LETTERS_DIGEST_HOURS) : 3;
  const SWEEP_MS = Number(process.env.LETTERS_SWEEP_MS) > 0 ? Number(process.env.LETTERS_SWEEP_MS) : 10 * 60 * 1000;
  function sweep(nowMs) {
    const t = nowMs || Date.now();
    const today = DAYS.istDay(t);
    let all;
    try { all = db.allLetters(); } catch (e) { return; }
    /* the day-3 tasks — which item was asked about is kept outside the item
       (content key lettersAsked: id → {at: sharedAt, task}), so the sweep
       never changes an item someone has open. A task whose item has moved
       on is closed. */
    let asked = {};
    try { asked = db.content('lettersAsked') || {}; } catch (e) { asked = {}; }
    let askedChanged = false;
    const byId = new Map(all.map(x => [String(x.id), x]));
    Object.keys(asked).forEach(k => {
      const x = byId.get(k), a = asked[k];
      if (x && x.status === 'student' && x.data.sharedAt === a.at) return;
      try { const tk = a.task && db.getTask(a.task); if (tk && String(tk.status) === 'open') db.updateTask(tk.id, { status: 'done' }); } catch (e) { /* gone */ }
      delete asked[k]; askedChanged = true;
    });
    all.forEach(it0 => {
      if (it0.status !== 'student' || !it0.data.sharedAt) return;
      const d = DAYS.daysBetweenDays(DAYS.istDay(it0.data.sharedAt), today);
      if (d < L.WAIT_FROM || it0.data.askTaskFor === it0.data.sharedAt || (asked[it0.id] && asked[it0.id].at === it0.data.sharedAt)) return;
      const st = db.studentById(it0.student_id);
      if (!st || !db.openFile(st) || !st.counsellor_id) return;
      const it = clone(it0);
      try {
        const task = db.addTask({ studentId: st.id, ownerId: st.counsellor_id, key: 'custom', title: 'Ask ' + String(st.name || '').split(' ')[0] + ' about their ' + L.TYPES[it.type].long,
          dueAt: today, basis: 'sla', status: 'open', source: 'manual', note: 'Letters & CV: with the student for ' + d + ' days. Record their answer on the item.' });
        asked[it.id] = { at: it.data.sharedAt, task: task ? Number(task.id) : 0 }; askedChanged = true;
        if (ctx.live && ctx.live.toStaff) ctx.live.toStaff(st.counsellor_id, 'task', { studentId: st.id, studentName: st.name, title: 'Ask about the letters' });
      } catch (e) { console.error('[letters] day-3 task', e && e.message); }
    });
    if (askedChanged) { try { db.setContent('lettersAsked', asked, 'system'); } catch (e) { /* next sweep */ } }
    /* the morning list */
    const hour = Number(new Date(t + 5.5 * 3600e3).getUTCHours());
    if (hour < DIGEST_HOUR || hour >= DIGEST_HOUR + DIGEST_WINDOW || !ctx.mail || !ctx.EMAILS) return;
    let state = {};
    try { state = db.content('lettersDigest') || {}; } catch (e) { state = {}; }
    if (state.day !== today) state = { day: today, sent: [] };
    const byReviewer = new Map();
    all.forEach(it => {
      if (it.status !== 'review' || !it.reviewer_id || Number(it.reviewer_id) === Number(it.writer_id)) return;
      const st = db.studentById(it.student_id); if (!st || !db.openFile(st)) return;
      if (!byReviewer.has(it.reviewer_id)) byReviewer.set(it.reviewer_id, []);
      byReviewer.get(it.reviewer_id).push({ it, st });
    });
    const site = String(ctx.siteUrl || '').replace(/\/+$/, '');
    let changed = false;
    for (const [rid, list] of byReviewer) {
      if ((state.sent || []).includes(Number(rid))) continue;
      const rv = db.studentById(rid);
      if (!rv || !rv.email || !isStaff(rv)) continue;
      const sentAt = x => { const lt = L.latest(x.it); return (lt && lt.sentAt) || x.it.updated_at || ''; };
      list.sort((a, b) => String(sentAt(a)).localeCompare(String(sentAt(b))));
      const rows = list.map(x => {
        const d = DAYS.daysBetweenDays(DAYS.istDay(sentAt(x)), today);
        const due = L.dueOf(x.it, deadlineOf, today);
        return { what: L.itemSaid(x.it), student: x.st.name, writer: staffName(x.it.writer_id) || 'nobody', waiting: d <= 0 ? 'since today' : d === 1 ? '1 day' : d + ' days', due: due.date ? due.date : '' };
      });
      try { Promise.resolve(ctx.mail.send(Object.assign({ to: rv.email }, ctx.EMAILS.reviewDigest({ name: rv.name, rows, link: site + '/letters?v=reviews' })))).catch(() => {}); } catch (e) { /* next sweep */ }
      state.sent = (state.sent || []).concat(Number(rid));
      changed = true;
    }
    if (changed || state.day === today) { try { db.setContent('lettersDigest', state, 'system'); } catch (e) { /* next sweep */ } }
  }
  if (!ctx.noTimers) {
    const timer = setInterval(() => { try { sweep(); } catch (e) { console.error('[letters] sweep', e && e.message); } }, SWEEP_MS);
    if (timer.unref) timer.unref();
    const first = setTimeout(() => { try { sweep(); } catch (e) { /* next */ } }, 5000);
    if (first.unref) first.unref();
  }

  /* ------------------------------------------ the shortlist adds letters */
  /*
   * Patch 357 (section 4.6): a university put on the office's list adds
   * what its catalogue entry asks for — an SOP or a motivation letter (or
   * the university joins the one there is), LORs up to the number asked
   * (existing ones first), and the Academic CV. New items go to the
   * student's counsellor with the default reviewer. Returns what was added
   * and extended, and an Undo token that also takes the university off the
   * list again.
   */
  function onListAdd(s, st, pid, opts) {
    const p = progOf(pid);
    const asks = asksOf(p);
    const uniName = p ? String(p.university || '') : 'the university';
    const items = db.lettersFor(st.id);
    const added = [], extended = [], ext = [];
    const cover = (it, said) => {
      if ((it.data.unis || []).map(String).includes(String(pid))) return false;
      const before = clone(it);
      it.data.unis = (it.data.unis || []).concat(String(pid));
      hist(it, s, 'Now also for ' + uniName + ' (added to the shortlist)');
      if (db.saveLetter(it, before.rev)) { ext.push({ id: it.id, before, afterRev: before.rev + 1 }); extended.push(said); return true; }
      return false;
    };
    const create = (type, said) => {
      const writerId = Number(st.counsellor_id || 0) && isStaff(db.studentById(st.counsellor_id)) ? Number(st.counsellor_id) : 0;
      const reviewerId = pickReviewer(writerId, st);
      const made = db.addLetter({ studentId: st.id, type, writerId, reviewerId,
        data: { unis: [String(pid)], recommender: '', rounds: 0, createdFrom: 'shortlist', versions: [], history: [], comments: [] } });
      const it = clone(made);
      hist(it, s, 'Created from the shortlist (' + uniName + ')' + (writerId ? ' · assigned to ' + staffName(writerId) : ' · unassigned'));
      db.saveLetter(it, made.rev);
      added.push(said);
      return Number(made.id);
    };
    const createdIds = [];
    ['sop', 'ml'].forEach(t => {
      if (!asks[t]) return;
      const mine = items.filter(it => it.type === t);
      if (!mine.length) createdIds.push(create(t, L.TYPES[t].tag));
      else if (!mine.some(it => (it.data.unis || []).map(String).includes(String(pid)))) cover(mine.find(it => it.status !== 'final') || mine[0], L.TYPES[t].tag);
    });
    if (asks.lors) {
      const lors = items.filter(it => it.type === 'lor');
      let have = lors.filter(it => (it.data.unis || []).map(String).includes(String(pid))).length;
      for (const it of lors.filter(x => !(x.data.unis || []).map(String).includes(String(pid))).sort((a, b) => (a.status === 'final') - (b.status === 'final'))) {
        if (have >= asks.lors) break;
        if (cover(it, 'LOR' + (it.data.recommender ? ' (' + it.data.recommender + ')' : ''))) have++;
      }
      for (; have < asks.lors; have++) createdIds.push(create('lor', 'LOR'));
    }
    const cv = items.find(it => it.type === 'cv');
    if (cv) cover(cv, 'CV'); else createdIds.push(create('cv', 'CV'));
    const token = crypto.randomBytes(9).toString('base64url');
    UNDO.set(token, { at: Date.now(), kind: 'list', studentId: st.id, pid: String(pid), wasOn: !!(opts && opts.wasOn),
      created: createdIds.map(id => ({ id, rev: (db.letterById(id) || {}).rev })), extended: ext });
    const n = (a, w) => { const c = {}; a.forEach(x => { const k = /^LOR/.test(x) ? 'LOR' : x; c[k] = (c[k] || 0) + 1; }); return Object.keys(c).map(k => (c[k] > 1 ? c[k] + ' ' + k + 's' : (k === 'LOR' && w ? 'one ' : '') + k)).join(', '); };
    const bits = [];
    if (added.length) bits.push('added ' + n(added));
    if (extended.length) bits.push(n(extended, true) + ' now also ' + (extended.length > 1 ? 'cover ' : 'covers ') + uniName);
    return { added, extended, undo: token, message: uniName + ' is on the list' + (bits.length ? ' · Letters & CV: ' + bits.join('; ') : '') };
  }
  /** A university off the list comes off every item; work is kept. */
  function onListRemove(s, st, pid) {
    const p = progOf(pid);
    const uniName = p ? String(p.university || '') : 'a university';
    let n = 0;
    db.lettersFor(st.id).forEach(it0 => {
      if (!(it0.data.unis || []).map(String).includes(String(pid))) return;
      const it = clone(it0);
      it.data.unis = (it.data.unis || []).filter(x => String(x) !== String(pid));
      hist(it, s, 'No longer for ' + uniName + ' (taken off the shortlist)');
      if (db.saveLetter(it, it0.rev)) n++;
    });
    return n;
  }
  /* Undo of a shortlist addition: the university comes off the list and
     every item is as it was — refused if one of them changed since. */
  route('POST', /^\/api\/staff\/student\/(\d+)\/shortlist-undo$/, caseworkOnly(async (req, res, s, m) => {
    const sid = Number(m[1]);
    const b = await readJson(req);
    const u = UNDO.get(String(b.token || ''));
    if (!u || u.kind !== 'list' || u.studentId !== sid || Date.now() - u.at > UNDO_TTL) return json(res, 410, { error: 'That can no longer be undone.' });
    if (!db.canSee(s, sid)) return json(res, 403, { error: 'That student is not assigned to you' });
    const st = db.studentById(sid);
    for (const c of u.created) { const it = db.letterById(c.id); if (it && Number(it.rev) !== Number(c.rev)) return json(res, 409, { error: 'A letter it added has changed since — not undone.' }); }
    for (const e of u.extended) { const it = db.letterById(e.id); if (it && Number(it.rev) !== Number(e.afterRev)) return json(res, 409, { error: 'A letter it extended has changed since — not undone.' }); }
    UNDO.delete(String(b.token));
    u.created.forEach(c => db.deleteLetter(c.id));
    u.extended.forEach(e => { const cur = db.letterById(e.id); if (cur) db.saveLetter(e.before, cur.rev); });
    if (!u.wasOn && ctx.unlist) ctx.unlist(s, st, u.pid);
    try { db.log(s.name, 'letters: undid a shortlist addition', st.name + ' · ' + u.pid); } catch (e) {}
    return json(res, 200, { ok: true, message: 'Undone' });
  }));
  /* "Create items from the shortlist": once, for a student already in
     Writing with a shortlist and no items (section 13). */
  route('POST', /^\/api\/staff\/student\/(\d+)\/items\/from-shortlist$/, caseworkOnly(async (req, res, s, m) => {
    const sid = Number(m[1]);
    const st = db.studentById(sid);
    if (!st || st.role !== 'student') return json(res, 404, { error: 'No such student' });
    if (!L.can(s, st, null).manage) return json(res, 403, { error: 'Only the student’s counsellor or an admin adds letters.' });
    if (db.lettersFor(sid).length) return json(res, 409, { error: 'This student already has letters here.' });
    const list = officeList(sid);
    if (!list.length) return json(res, 422, { error: 'Nothing on the shortlist yet.' });
    const tokens = [];
    let added = 0;
    list.forEach(r => { const o = onListAdd(s, st, r.prog_id, { wasOn: true }); tokens.push(o.undo); added += o.added.length; });
    const all = db.lettersFor(sid);
    try { db.log(s.name, 'letters: created from the shortlist', st.name + ' · ' + all.length + ' items'); } catch (e) {}
    return json(res, 200, { ok: true, message: all.length + (all.length === 1 ? ' letter' : ' letters') + ' created from the shortlist', created: all.length, letters: fileView(s, st, { lite: true }) });
  }));

  return { fileView, view, syncFiling, defaultReviewerId, deadlineOf, onListAdd, onListRemove, alertsFor, countsFor, cardsFor, sweep };
};
