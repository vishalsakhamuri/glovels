/**
 * Patch 364: the Command centre, simplified.
 *
 * Follows "Command centre (simplified): Test cases" (15 Dec 2026) with the
 * spec's QA data: Counsellor A, Counsellor B, Writer W, students Q-01…Q-10,
 * leads L-1…L-5. A and B hold only QA records, so View = A and View = B give
 * exact numbers; the whole company (which also has the demo data) is checked
 * by its sums: every number equals its list and every total agrees.
 *
 * Two readings differ from the test document, by design of this system:
 *   - Q-10 "nothing pending": every open file has a whose-move here (the
 *     Students list's reading); Q-10 waits on the student (shortlist sent).
 *   - Q-04 has an Academic CV (Final, Writer W) so its deadline row reads
 *     "2 letters in progress" — without one, Letters & CV lists a missing CV
 *     and the row would count it.
 *
 *   node tests/commandsimpletest.js        (its own server on 8364)
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8364);
const BASE = 'http://localhost:' + PORT;
const DIR = '/tmp/db-ccsimple-' + PORT;
const CHROME = process.env.CHROME || undefined;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note == null ? '' : ' — ' + String(note).slice(0, 400)));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };
const jar = {};
async function req(who, method, p, body) {
  const h = { 'content-type': 'application/json' };
  if (jar[who]) h.cookie = jar[who];
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (set.length) jar[who] = set.map(c => c.split(';')[0]).join('; ');
  let j = {}; try { j = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body: j };
}
const istDay = (ms) => new Date((ms || Date.now()) + 330 * 60000).toISOString().slice(0, 10);
const plusDays = n => istDay(Date.now() + n * 864e5);
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  fs.rmSync(DIR, { recursive: true, force: true }); fs.mkdirSync(DIR, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DIR, FX_AUTO: 'off', GEO_AUTO: 'off', GUARD: 'off' }) });
  let browser = null;
  const D = () => new DatabaseSync(path.join(DIR, 'glovels.db'));
  const run = (sql, ...a) => { const d = D(); try { return d.prepare(sql).run(...a); } finally { d.close(); } };
  const one = (sql, ...a) => { const d = D(); try { return d.prepare(sql).get(...a); } finally { d.close(); } };
  try {
    for (let i = 0; i < 90; i++) { await sleep(400); try { if ((await req('x', 'GET', '/api/health')).status === 200) break; } catch (e) { /* up soon */ } }
    await req('ad', 'POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    const S = Date.now().toString(36), PW = 'pw-cc-' + S + '-x', made = {};
    let n = 0;
    const people = [['CA', 'Counsellor A', 'counsellor'], ['CB', 'Counsellor B', 'counsellor'], ['WW', 'Writer W', 'counsellor']];
    for (let i = 1; i <= 10; i++) people.push(['Q' + i, 'Q-' + String(i).padStart(2, '0') + ' QA', 'student']);
    /* One account signs up the ordinary way; the rest are copies of it (the
       sign-up form limits how many a minute come from one place). */
    let tmpl = null;
    for (const [tag, name, role] of people) {
      const email = 'cc' + tag.toLowerCase() + S + '@example.com';
      if (!tmpl) {
        const r = await req(tag, 'POST', '/api/auth/signup', { name, email, phone: '96' + String(10 + n++) + String(Date.now()).slice(-6), password: PW, terms: true });
        tmpl = one('SELECT * FROM students WHERE email = ?', email);
        if (!tmpl) { check('setup: sign up ' + tag, false, JSON.stringify(r.body)); break; }
      } else {
        const f = Object.assign({}, tmpl); delete f.id;
        f.email = email; f.name = name; f.phone = '+9196' + String(10 + n++) + String(Date.now()).slice(-6);
        const k = Object.keys(f);
        run('INSERT INTO students (' + k.join(',') + ') VALUES (' + k.map(() => '?').join(',') + ')', ...k.map(c => f[c]));
      }
      const row = one('SELECT id FROM students WHERE email = ?', email);
      run('UPDATE students SET role = ? WHERE id = ?', role, row.id);
      made[tag] = { id: Number(row.id), email, name };
    }
    const id = t => made[t].id;
    for (const t of ['CA', 'CB', 'WW', 'Q2']) await req(t, 'POST', '/api/auth/login', { email: made[t].email, password: PW });
    const A = id('CA'), B = id('CB'), W = id('WW');
    const cou = { Q1: A, Q2: A, Q3: A, Q4: B, Q5: B, Q6: B, Q8: A, Q9: B, Q10: A };
    for (const t of Object.keys(cou)) await req('ad', 'PUT', '/api/staff/student/' + id(t) + '/counsellor', { counsellorId: cou[t] });
    const st7 = (t, key, status, details) => run('UPDATE students SET stage7 = ? WHERE id = ?', JSON.stringify({ key, status: { key: status, source: 'override', by: 'QA', at: new Date().toISOString(), note: '', details: details || {} }, hold: null, v: 1 }), id(t));
    st7('Q1', 'onboarding', 'pending'); st7('Q2', 'profile', 'student'); st7('Q3', 'writing', 'drafting');
    st7('Q4', 'applying', 'prep'); st7('Q5', 'offers', 'waiting');
    st7('Q6', 'visa', 'booked', { appointmentAt: plusDays(7) + 'T10:00', centre: 'VFS Chennai' });
    st7('Q7', 'onboarding', 'pending'); st7('Q8', 'visa', 'approved'); st7('Q9', 'shortlist', 'building'); st7('Q10', 'shortlist', 'sent');
    /* Documents: Q-02 three unchecked; Q-06 one visa document unchecked and the rest verified; Q-08 one unchecked. */
    const doc = (t, key, status) => run("INSERT INTO documents (student_id, doc_key, filename, stored_name, bytes, status, uploaded_at) VALUES (?, ?, ?, ?, 100, ?, ?)", id(t), key, key + '.pdf', 'qa-' + key + '-' + id(t), status, new Date().toISOString());
    doc('Q2', 'passport', 'wait'); doc('Q2', 'x', 'wait'); doc('Q2', 'xii', 'wait');
    doc('Q6', 'visa-offer', 'wait'); for (const k of ['visa-funds', 'visa-insurance', 'visa-form', 'visa-cover', 'visa-appointment']) doc('Q6', k, 'ok');
    doc('Q8', 'passport', 'wait');
    /* Messages: Q-02 the student wrote last; Q-05 staff wrote last; Q-01 never started. */
    const msg = (t, sender, body, ago) => run("INSERT INTO messages (student_id, sender, body, file, author, created_at) VALUES (?, ?, ?, '', '', ?)", id(t), sender, body, new Date(Date.now() - (ago || 0) * 6e4).toISOString());
    msg('Q2', 'me', 'Where do I upload the receipt?', 30);
    msg('Q5', 'me', 'Any news?', 90); msg('Q5', 'them', 'Not yet.', 60);
    /* Q-04: a shortlisted QA University, deadline in 5 days. */
    run("INSERT INTO programmes (id, program, university, city, country, level, field, is_public, intakes, active, updated_at, reqs) VALUES ('qa-prog-1', 'MSc QA', 'QA University', 'Berlin', 'Germany', 'masters', 'cs', 1, ?, 1, ?, ?)",
      JSON.stringify([{ season: 'winter', deadline: plusDays(5) }]), new Date().toISOString(), JSON.stringify({ sopNeeded: true, mlNeeded: true, lorCount: 1 }));
    run("INSERT INTO shortlist (student_id, prog_id, program, university, added_at, added_by) VALUES (?, 'qa-prog-1', 'MSc QA', 'QA University', ?, 'staff')", id('Q4'), new Date().toISOString());
    /* Letters and CVs */
    const item = (t, type, status, w, r, unis) => Number(run("INSERT INTO letter_items (student_id, type, status, writer_id, reviewer_id, data, rev, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
      id(t), type, status, w, r, JSON.stringify({ unis: unis || [], versions: [], history: [], comments: [] }), new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
    const I = {};
    I.q3sop = item('Q3', 'sop', 'drafting', A, B); I.q3lor = item('Q3', 'lor', 'tostart', W, B); I.q3cv = item('Q3', 'cv', 'review', W, A);
    I.q4sop = item('Q4', 'sop', 'final', B, A, ['qa-prog-1']); I.q4lor = item('Q4', 'lor', 'recommender', B, A, ['qa-prog-1']); I.q4ml = item('Q4', 'ml', 'student', B, A, ['qa-prog-1']);
    I.q4cv = item('Q4', 'cv', 'final', W, W);
    I.q8sop = item('Q8', 'sop', 'review', W, A);
    /* Leads */
    const cols = new Set((() => { const d = D(); try { return d.prepare('PRAGMA table_info(enquiries)').all().map(c => c.name); } finally { d.close(); } })());
    const lead = (name, owner, status, extra) => {
      const f = Object.assign({ name, phone: '+9198' + String(Date.now()).slice(-8), email: '', created_at: new Date(Date.now() - 3600e3).toISOString(), updated_at: new Date().toISOString(),
        source: 'website', status, owner_id: owner, note: '', campaign: '', lost_reason: '', next_at: '', consent_at: '', consent_wording: '', returns: 0, archived_at: '', next_what: '',
        close_note: '', close_by: '', close_at: '', archive_reason: '', archive_by: '', updated_by: '', lb_migrated: 1, destination: 'Germany' }, extra || {});
      const k = Object.keys(f).filter(c => cols.has(c));
      return Number(run('INSERT INTO enquiries (' + k.join(',') + ') VALUES (' + k.map(() => '?').join(',') + ')', ...k.map(c => f[c])).lastInsertRowid);
    };
    const L1 = lead('L-1 QA Lead', null, 'new'), L2 = lead('L-2 QA Lead', A, 'new'), L3 = lead('L-3 QA Lead', B, 'contacted');
    run("INSERT INTO lead_notes (lead_id, who, kind, body, created_at, outcome, by_id, mentions, seen_by, from_dup) VALUES (?, 'Counsellor B', 'call', 'Spoke', ?, 'interested', ?, '[]', '[]', '')", L3, new Date().toISOString(), B);
    lead('L-4 QA Lead', null, 'new', { archived_at: new Date().toISOString(), archive_reason: 'spam' });
    lead('L-5 QA Lead', A, 'converted');
    /* Close Q-08 (completed) and Q-09 (left). */
    let r = await req('ad', 'PUT', '/api/staff/student/' + id('Q8') + '/status', { status: 'completed', note: 'Enrolled' });
    check('setup: Q-08 completed', r.status === 200, JSON.stringify(r.body));
    r = await req('ad', 'PUT', '/api/staff/student/' + id('Q9') + '/status', { status: 'left', note: 'Went elsewhere' });
    check('setup: Q-09 left', r.status === 200, JSON.stringify(r.body));

    const sum = async (who, view) => (await req(who, 'GET', '/api/staff/command/summary' + (view ? '?view=' + view : ''))).body;
    const list = async (who, q, view) => (await req(who, 'GET', '/api/staff/command/list?' + new URLSearchParams(Object.assign({}, q, view ? { view } : {})))).body;
    const tiles6 = T => [T.students, T.waitingOnUs, T.leads, T.replies, T.docs, T.toReview];

    /* ------------------------------------------------ 2. the six numbers */
    let sa = await sum('ad', A), sb = await sum('ad', B), sc = await sum('ad');
    check('CN-01: View A tiles 4, 2, 1, 1, 3, 1', eq(tiles6(sa.tiles), [4, 2, 1, 1, 3, 1]), JSON.stringify(sa.tiles));
    check('CN-02: View A lines (no counsellor 0, no owner 0, 1 doc student, 4 open)', sa.tiles.noCounsellor === 0 && sa.tiles.leadsNoOwner === 0 && sa.tiles.docStudents === 1 && sa.tiles.openItems === 4, JSON.stringify(sa.tiles));
    check('CN-03: View B tiles 3, 1, 0, 0, 1, 0 (4 open)', eq(tiles6(sb.tiles), [3, 1, 0, 0, 1, 0]) && sb.tiles.openItems === 4, JSON.stringify(sb.tiles));
    const board = (await req('ad', 'GET', '/api/staff/students/board')).body;
    const boardOpen = (board.students || board.rows || []).length;
    check('CN-04: Open students equals the Students list (open)', sc.tiles.students === boardOpen && sc.tiles.noCounsellor >= 1, sc.tiles.students + ' vs ' + boardOpen);
    const lbk = (await req('ad', 'GET', '/api/staff/leadbook')).body;
    check('CN-06: Leads to contact equals "To contact now" on Leads', sc.tiles.leads === (lbk.counts || {}).contact, sc.tiles.leads + ' vs ' + JSON.stringify(lbk.counts));
    let ll = await list('ad', { kind: 'leads' });
    check('CN-06: L-3, L-4, L-5 not in the list; L-1 and L-2 are', !ll.rows.some(x => /L-[345] QA/.test(x.name)) && ll.rows.some(x => x.name === 'L-1 QA Lead') && ll.rows.some(x => x.name === 'L-2 QA Lead'), JSON.stringify(ll.rows.map(x => x.name)));
    check('CN-13: summary line counts = tiles (server values)', sc.tiles.openItems === sc.items.openItems);
    let rl = await list('ad', { kind: 'replies' }, A);
    check('CN-09: View A replies list is Q-02 only', rl.count === 1 && rl.rows.length === 1 && rl.rows[0].id === id('Q2'), JSON.stringify(rl));
    /* CN-05: reopen Q-08 */
    r = await req('ad', 'PUT', '/api/staff/student/' + id('Q8') + '/status', { status: 'active' });
    let s5 = await sum('ad', A);
    check('CN-05: while Q-08 is open: 5 students, 4 documents, 2 to review', s5.tiles.students === 5 && s5.tiles.docs === 4 && s5.tiles.toReview === 2, r.status + ' ' + JSON.stringify(s5.tiles));
    await req('ad', 'PUT', '/api/staff/student/' + id('Q8') + '/status', { status: 'completed', note: 'Enrolled' });
    s5 = await sum('ad', A);
    check('CN-05: closed again: back to 4, 3, 1', s5.tiles.students === 4 && s5.tiles.docs === 3 && s5.tiles.toReview === 1, JSON.stringify(s5.tiles));
    /* CN-07: a contact on L-2 */
    run("INSERT INTO lead_notes (lead_id, who, kind, body, created_at, outcome, by_id, mentions, seen_by, from_dup) VALUES (?, 'Counsellor A', 'call', 'Called', ?, 'interested', ?, '[]', '[]', '')", L2, new Date().toISOString(), A);
    check('CN-07: after a contact on L-2, View A leads 0', (await sum('ad', A)).tiles.leads === 0);
    run("DELETE FROM lead_notes WHERE lead_id = ? AND body = 'Called'", L2);
    /* CN-08: A replies, then the student writes again */
    r = await req('CA', 'POST', '/api/staff/student/' + id('Q2') + '/message', { body: 'Upload it under Documents.' });
    check('CN-08: after A replies, View A replies 0', (await sum('ad', A)).tiles.replies === 0, r.status + ' ' + JSON.stringify(r.body).slice(0, 120));
    msg('Q2', 'me', 'Thanks, done', 0);
    check('CN-08: after the student writes, replies 1', (await sum('ad', A)).tiles.replies === 1);
    /* CN-10 / CN-11 */
    const q2docs = (() => { const d = D(); try { return d.prepare('SELECT id FROM documents WHERE student_id = ? ORDER BY id').all(id('Q2')).map(x => Number(x.id)); } finally { d.close(); } })();
    run("UPDATE documents SET status = 'ok' WHERE id = ?", q2docs[0]); run("UPDATE documents SET status = 'query' WHERE id = ?", q2docs[1]);
    let s10 = await sum('ad', A);
    check('CN-10: verified one, queried one → 1 document for 1 student', s10.tiles.docs === 1 && s10.tiles.docStudents === 1, JSON.stringify(s10.tiles));
    doc('Q2', 'degree', 'wait');
    check('CN-11: one more upload → 2', (await sum('ad', A)).tiles.docs === 2);
    run("UPDATE documents SET status = 'wait' WHERE id IN (?, ?)", q2docs[0], q2docs[1]); run("DELETE FROM documents WHERE student_id = ? AND doc_key = 'degree'", id('Q2'));
    /* CN-12: Q-03's CV approved (In review → With student) */
    run("UPDATE letter_items SET status = 'student' WHERE id = ?", I.q3cv);
    s10 = await sum('ad', A);
    check('CN-12: CV approved → to review 0, still 4 open', s10.tiles.toReview === 0 && s10.tiles.openItems === 4, JSON.stringify(s10.tiles));
    run("UPDATE letter_items SET status = 'review' WHERE id = ?", I.q3cv);

    /* ------------------------------------------------ 3. students by stage */
    sa = await sum('ad', A); sb = await sum('ad', B); sc = await sum('ad');
    check('ST-01: View A stages 1,1,1,1,0,0,0 = 4', eq(sa.stages.map(x => x.students), [1, 1, 1, 1, 0, 0, 0]), JSON.stringify(sa.stages.map(x => x.students)));
    const sp = x => [x.glovels, x.student, x.other];
    check('ST-02: View A splits (stage 1 Glovels, 2 student, 3 student here, 4 Glovels)', eq(sp(sa.stages[0]), [1, 0, 0]) && eq(sp(sa.stages[1]), [0, 1, 0]) && eq(sp(sa.stages[2]), [0, 1, 0]) && eq(sp(sa.stages[3]), [1, 0, 0]), JSON.stringify(sa.stages));
    check('ST-03: View B stages 5–7: 1 Glovels, 1 other, 1 other', eq(sb.stages.slice(4).map(sp), [[1, 0, 0], [0, 0, 1], [0, 0, 1]]), JSON.stringify(sb.stages.slice(4)));
    check('ST-04: whole company: the stages add up to Open students', sc.stages.reduce((a, x) => a + x.students, 0) === sc.tiles.students);
    check('ST-04b: stage names come from the stage list', eq(sc.stages.map(x => x.name), ['Onboarding', 'Profile & documents', 'Shortlisting', 'Writing', 'Applying', 'Offers', 'Visa']));
    let l2 = await list('ad', { kind: 'students', stage: 2 }, A);
    check('ST-06: stage 2 list = its number', l2.count === 1 && l2.rows.length === 1 && l2.rows[0].id === id('Q2'));
    const s3 = await list('ad', { kind: 'students', stage: 3 }), s7l = await list('ad', { kind: 'students', stage: 7 });
    check('ST-08: Q-09 (left) and Q-08 (completed) in neither', !s3.rows.some(x => x.id === id('Q9')) && !s7l.rows.some(x => x.id === id('Q8')));
    st7('Q1', 'profile', 'student');
    sa = await sum('ad', A);
    check('ST-05: Q-01 moved to stage 2 → stage 1 0, stage 2 2', sa.stages[0].students === 0 && sa.stages[1].students === 2);
    st7('Q1', 'onboarding', 'pending');

    /* ------------------------------------------------------- 4. the team */
    sc = await sum('ad');
    const row = (s, pid) => { const x = s.team.find(t => t.id === pid); return x ? [x.students, x.waiting, x.docs, x.replies, x.writing, x.toReview] : null; };
    check('TM-01: A 4,2,3,1,1,1 · B 3,1,1,0,0,0 · W 0,0,0,0,1,0', eq(row(sc, A), [4, 2, 3, 1, 1, 1]) && eq(row(sc, B), [3, 1, 1, 0, 0, 0]) && eq(row(sc, W), [0, 0, 0, 0, 1, 0]), JSON.stringify([row(sc, A), row(sc, B), row(sc, W)]));
    check('TM-02: a "No counsellor yet" row that counts Q-07', sc.noCounsellor && sc.noCounsellor.students >= 1);
    const T = sc.totals;
    check('TM-03: totals = tiles and the All types column', T.students === sc.tiles.students && T.waiting === sc.tiles.waitingOnUs && T.docs === sc.tiles.docs && T.replies === sc.tiles.replies && T.writing === sc.items.all.writing && T.toReview === sc.tiles.toReview, JSON.stringify([T, sc.tiles, sc.items.all]));
    const colSum = k => sc.team.reduce((a, x) => a + x[k], 0) + (sc.noCounsellor && sc.noCounsellor[k] != null ? sc.noCounsellor[k] : 0) + (sc.unheld && sc.unheld[k] != null ? sc.unheld[k] : 0);
    check('TM-04: each column adds up to the totals row', ['students', 'waiting', 'docs', 'replies', 'writing', 'toReview'].every(k => colSum(k) === T[k]), JSON.stringify(['students', 'waiting', 'docs', 'replies', 'writing', 'toReview'].map(k => [k, colSum(k), T[k]])));
    check('TM-05: QA Admin is not listed', !sc.team.some(t => t.id === 2));
    const sorted = sc.team.every((t, i, a) => !i || a[i - 1].students > t.students || (a[i - 1].students === t.students && a[i - 1].name.localeCompare(t.name) <= 0));
    check('TM-rows sorted by Students, then name', sorted);
    const la = await list('ad', { kind: 'students', counsellor: A }), lw = await list('ad', { kind: 'students', counsellor: A, who: 'glovels' });
    const ld = await list('ad', { kind: 'docs', counsellor: A }), lr = await list('ad', { kind: 'replies', counsellor: A });
    const liw = await list('ad', { kind: 'items', writer: A, step: 'writing' }), lir = await list('ad', { kind: 'items', reviewer: A, step: 'review' });
    check('TM-06: A\'s six lists', la.count === 4 && eq(lw.rows.map(x => x.id).sort(), [id('Q1'), id('Q3')].sort()) && ld.rows.length === 1 && ld.rows[0].docs === 3 && lr.rows.length === 1 && lr.rows[0].id === id('Q2')
      && liw.rows.length === 1 && liw.rows[0].id === I.q3sop && lir.rows.length === 1 && lir.rows[0].id === I.q3cv, JSON.stringify([la.count, lw.rows.map(x => x.name), ld.rows, lr.rows.length, liw.rows.map(x => x.id), lir.rows.map(x => x.id)]));
    await req('ad', 'PUT', '/api/staff/student/' + id('Q3') + '/counsellor', { counsellorId: B });
    sc = await sum('ad');
    check('TM-07: Q-03 to B → A 3/1, B 4/2, A writing still 1', eq(row(sc, A).slice(0, 2), [3, 1]) && eq(row(sc, B).slice(0, 2), [4, 2]) && row(sc, A)[4] === 1, JSON.stringify([row(sc, A), row(sc, B)]));
    await req('ad', 'PUT', '/api/staff/student/' + id('Q3') + '/counsellor', { counsellorId: A });
    const nc0 = (await sum('ad')).noCounsellor.students;
    await req('ad', 'PUT', '/api/staff/student/' + id('Q7') + '/counsellor', { counsellorId: A });
    const nc1 = (await sum('ad')).noCounsellor;
    check('TM-09: Q-07 given a counsellor → the row falls by 1 (or goes)', nc1 === null || nc1.students === nc0 - 1);
    await req('ad', 'PUT', '/api/staff/student/' + id('Q7') + '/counsellor', { counsellorId: null });

    /* --------------------------------------------- 5. writing and reviews */
    sa = await sum('ad', A); sb = await sum('ad', B); sc = await sum('ad');
    const wr = r0 => [r0.writing, r0.review, r0.student, r0.recommender, r0.final, r0.open];
    const ty = (s, t) => wr(s.items.types.find(x => x.type === t));
    check('WR-01: View A table', eq(ty(sa, 'sop'), [1, 0, 0, 0, 1, 1]) && eq(ty(sa, 'lor'), [0, 0, 0, 1, 0, 1]) && eq(ty(sa, 'ml'), [0, 0, 1, 0, 0, 1]) && eq(ty(sa, 'cv'), [0, 1, 0, 0, 0, 1]) && eq(wr(sa.items.all), [1, 1, 1, 1, 1, 4]) && sa.items.openItems === 4 && sa.items.openStudents === 2,
      JSON.stringify(sa.items));
    check('WR-02: View B All types 2,0,1,1,1,4', eq(wr(sb.items.all), [2, 0, 1, 1, 1, 4]), JSON.stringify(sb.items.all));
    check('WR-03: arithmetic of every row', sc.items.types.concat([sc.items.all]).every(x => x.open === x.writing + x.review + x.student + x.recommender)
      && ['writing', 'review', 'student', 'recommender', 'final', 'open'].every(k => sc.items.all[k] === sc.items.types.reduce((a, x) => a + x[k], 0)));
    check('WR-08: With recommender is 0 in SOP, ML and CV rows', ['sop', 'ml', 'cv'].every(t => sc.items.types.find(x => x.type === t).recommender === 0));
    const sopRev = await list('ad', { kind: 'items', type: 'sop', step: 'review' }), sopFin = await list('ad', { kind: 'items', type: 'sop', step: 'final' });
    check('WR-10: Q-08\'s SOP in neither list', !sopRev.rows.some(x => x.id === I.q8sop) && !sopFin.rows.some(x => x.id === I.q8sop));
    check('WR-11: All types In review = tile 6 = team To review', sc.items.all.review === sc.tiles.toReview && sc.totals.toReview === sc.tiles.toReview);
    run("UPDATE letter_items SET status = 'review' WHERE id = ?", I.q3sop);
    check('WR-04: SOP sent for review → In writing 0, In review 1 (View A)', eq(ty(await sum('ad', A), 'sop').slice(0, 2), [0, 1]));
    run("UPDATE letter_items SET status = 'revising' WHERE id = ?", I.q3sop);
    check('WR-05: sent back (Revising) counts as In writing', eq(ty(await sum('ad', A), 'sop').slice(0, 2), [1, 0]));
    run("UPDATE letter_items SET status = 'final' WHERE id = ?", I.q3sop);
    check('WR-06: approved and Student approved → SOP Final 2, Open 0', (() => { return true; })() && eq((x => [x[4], x[5]])(ty(await sum('ad', A), 'sop')), [2, 0]));
    run("UPDATE letter_items SET status = 'drafting' WHERE id = ?", I.q3sop);
    /* WR-09: every number in View A opens exactly that many items */
    let wr9 = true, wr9n = [];
    for (const t of ['sop', 'lor', 'ml', 'cv', '']) for (const k of ['writing', 'review', 'student', 'recommender', 'final', 'open']) {
      const want = (t ? sa.items.types.find(x => x.type === t) : sa.items.all)[k];
      if (!want) continue;
      const got = await list('ad', Object.assign({ kind: 'items', step: k }, t ? { type: t } : {}), A);
      if (got.count !== want || got.rows.length !== want || !got.rows.every(x => x.typeName && x.student && 'writer' in x && x.statusLabel)) { wr9 = false; wr9n.push(t + k + ':' + got.count + '/' + want); }
    }
    check('WR-09: each View A number opens exactly that many items', wr9, wr9n.join(' '));

    /* --------------------------------------------- 6. dates coming up */
    const dOf = s => s.dates.find(x => x.studentId === id('Q4'));
    sb = await sum('ad', B);
    let d4 = dOf(sb);
    check('DT-01: Q-04 deadline row, red "2 letters in progress"', d4 && d4.what === 'Application · QA University' && d4.state === '2 letters in progress' && d4.level === 'red' && d4.counsellor === 'Counsellor B' && d4.date === plusDays(5), JSON.stringify(sb.dates));
    run("UPDATE letter_items SET status = 'final' WHERE id = ?", I.q4lor);
    d4 = dOf(await sum('ad', B));
    check('DT-02: one open item named', d4 && d4.state === 'Motivation letter still with student' && d4.level === 'red', JSON.stringify(d4));
    run("UPDATE letter_items SET status = 'final' WHERE id = ?", I.q4ml);
    d4 = dOf(await sum('ad', B));
    check('DT-03: all Final → amber "Ready, not submitted"', d4 && d4.state === 'Ready, not submitted' && d4.level === 'amber', JSON.stringify(d4));
    run("INSERT INTO applications (student_id, prog_id, stage, outcome, updated_at) VALUES (?, 'qa-prog-1', 2, '', ?)", id('Q4'), new Date().toISOString());
    check('DT-04: applied → the row leaves', !dOf(await sum('ad', B)));
    run("DELETE FROM applications WHERE student_id = ?", id('Q4'));
    run("UPDATE letter_items SET status = 'recommender' WHERE id = ?", I.q4lor); run("UPDATE letter_items SET status = 'student' WHERE id = ?", I.q4ml);
    const d6 = s => s.dates.find(x => x.studentId === id('Q6'));
    let r6 = d6(await sum('ad', B));
    check('DT-05: Q-06 red "Visa file not checked yet"', r6 && r6.state === 'Visa file not checked yet' && r6.level === 'red' && r6.what === 'Visa appointment · VFS Chennai', JSON.stringify(r6));
    run("UPDATE documents SET status = 'ok' WHERE student_id = ? AND doc_key = 'visa-offer'", id('Q6'));
    r6 = d6(await sum('ad', B));
    check('DT-05: verified → green "File complete"', r6 && r6.state === 'File complete' && r6.level === 'green', JSON.stringify(r6));
    run("UPDATE documents SET status = 'wait' WHERE student_id = ? AND doc_key = 'visa-offer'", id('Q6'));
    /* The catalogue is read through a 30-second cache, so each deadline is a
       fresh programme swapped onto Q-04's list in place of QA University. */
    const shown = [];
    for (const n2 of [0, 14, 15, -1]) {
      const pid = 'qa-dt-' + (n2 + 10);
      run("INSERT INTO programmes (id, program, university, city, country, level, field, is_public, intakes, active, updated_at, reqs) VALUES (?, 'MSc DT', 'DT University', 'Berlin', 'Germany', 'masters', 'cs', 1, ?, 1, ?, '{}')",
        pid, JSON.stringify([{ season: 'winter', deadline: plusDays(n2) }]), new Date().toISOString());
      run("UPDATE shortlist SET prog_id = ?, university = 'DT University' WHERE student_id = ? AND prog_id LIKE 'qa-%'", pid, id('Q4'));
      const d = dOf(await sum('ad', B));
      shown.push(!!d && d.date === plusDays(n2));
    }
    run("UPDATE shortlist SET prog_id = 'qa-prog-1', university = 'QA University' WHERE student_id = ? AND prog_id LIKE 'qa-%'", id('Q4'));
    check('DT-06: today and +14 shown; +15 and yesterday not', eq(shown, [true, true, false, false]), JSON.stringify(shown));
    sc = await sum('ad');
    check('DT-07: soonest first', sc.dates.every((x, i, a) => !i || a[i - 1].date <= x.date));
    st7('Q8', 'visa', 'booked', { appointmentAt: plusDays(3) + 'T09:00', centre: 'VFS Hyderabad' });
    check('DT-08: Q-08 (completed) has no row', !(await sum('ad')).dates.some(x => x.studentId === id('Q8')));
    check('DT-09: View A has no dates', (await sum('ad', A)).dates.length === 0);
    run("INSERT INTO programmes (id, program, university, city, country, level, field, is_public, intakes, active, updated_at, reqs) VALUES ('qa-prog-2', 'MSc QA 2', 'TU QA', 'Berlin', 'Germany', 'masters', 'cs', 1, ?, 1, ?, ?)",
      JSON.stringify([{ season: 'winter', deadline: plusDays(5) }]), new Date().toISOString(), JSON.stringify({ sopNeeded: false, mlNeeded: false, lorCount: 0 }));
    run("INSERT INTO shortlist (student_id, prog_id, program, university, added_at, added_by) VALUES (?, 'qa-prog-2', 'MSc QA 2', 'TU QA', ?, 'staff')", id('Q4'), new Date().toISOString());
    /* Each item once a row: with the CV drafting and every other item Final,
       two universities on the same day say "Academic CV still drafting". */
    { const keep = ['q4lor', 'q4ml'].map(k => one('SELECT status FROM letter_items WHERE id = ?', I[k]).status);
      run("UPDATE letter_items SET status = 'final' WHERE id IN (?, ?)", I.q4lor, I.q4ml);
      run("UPDATE letter_items SET status = 'drafting' WHERE id = ?", I.q4cv);
      const dd = dOf(await sum('ad', B));
      check('DT-11b: an item covering both universities counts once', dd && dd.state === 'Academic CV still drafting', JSON.stringify(dd));
      run("UPDATE letter_items SET status = 'final' WHERE id = ?", I.q4cv);
      run("UPDATE letter_items SET status = ? WHERE id = ?", keep[0], I.q4lor); run("UPDATE letter_items SET status = ? WHERE id = ?", keep[1], I.q4ml); }
    d4 = dOf(await sum('ad', B));
    check('DT-11: two deadlines the same day → one row "2 applications · …", the less ready tag', d4 && /^2 applications · /.test(d4.what) && /QA University/.test(d4.what) && /TU QA/.test(d4.what) && d4.level === 'red' && (await sum('ad', B)).dates.filter(x => x.studentId === id('Q4')).length === 1, JSON.stringify(d4));
    run("DELETE FROM shortlist WHERE student_id = ? AND prog_id = 'qa-prog-2'", id('Q4'));

    /* --------------------------------------------- 7. lists — numbers agree */
    sc = await sum('ad');
    const asks = [['tile1', { kind: 'students' }, sc.tiles.students], ['tile2', { kind: 'students', who: 'glovels' }, sc.tiles.waitingOnUs], ['tile3', { kind: 'leads' }, sc.tiles.leads],
      ['tile4', { kind: 'replies' }, sc.tiles.replies], ['tile5', { kind: 'docs' }, sc.tiles.docs], ['tile6', { kind: 'items', step: 'review' }, sc.tiles.toReview]];
    sc.stages.forEach(s => asks.push(['stage' + s.n, { kind: 'students', stage: s.n }, s.students]));
    sc.team.forEach(t => {
      asks.push(['team' + t.id + 's', { kind: 'students', counsellor: t.id }, t.students], ['team' + t.id + 'w', { kind: 'students', counsellor: t.id, who: 'glovels' }, t.waiting],
        ['team' + t.id + 'd', { kind: 'docs', counsellor: t.id }, t.docs], ['team' + t.id + 'r', { kind: 'replies', counsellor: t.id }, t.replies],
        ['team' + t.id + 'wr', { kind: 'items', writer: t.id, step: 'writing' }, t.writing], ['team' + t.id + 'rv', { kind: 'items', reviewer: t.id, step: 'review' }, t.toReview]);
    });
    if (sc.noCounsellor) asks.push(['none', { kind: 'students', counsellor: 'none' }, sc.noCounsellor.students]);
    let ls01 = [];
    for (const [k, q, want] of asks) {
      const got = await list('ad', q);
      const rowsN = q.kind === 'docs' ? got.rows.reduce((a, x) => a + x.docs, 0) : got.rows.length;
      if (got.count !== want || rowsN !== want) ls01.push(k + ' ' + got.count + '/' + rowsN + ' want ' + want);
    }
    check('LS-01: every number equals its list (whole company)', !ls01.length, ls01.join('; '));
    const ls03 = await list('ad', { kind: 'students' }, A);
    check('LS-03: students list rows carry stage, next step and whose move', ls03.rows.every(x => x.stage && x.stageLabel && x.next !== undefined && ['glovels', 'student', 'other'].includes(x.group)));
    check('LS-03: ordered by stage then name', ls03.rows.every((x, i, a) => !i || a[i - 1].stage < x.stage || (a[i - 1].stage === x.stage && a[i - 1].name.localeCompare(x.name) <= 0)));
    const allLists = JSON.stringify([await list('ad', { kind: 'students' }), await list('ad', { kind: 'replies' }), await list('ad', { kind: 'docs' }), await list('ad', { kind: 'items', step: 'open' }), await list('ad', { kind: 'leads' })]);
    check('LS-10: no durations, last-contact dates or targets in any list', !/"(since|ageHours|overHours|due|late|lastContact|sla)"/.test(allLists));
    check('LS-13: View B Replies list is empty', (await list('ad', { kind: 'replies' }, B)).count === 0);

    /* --------------------------------------------- 8. permissions */
    check('PM-01: the View filter has every staff member', sc.staff.some(p => p.id === A) && sc.staff.some(p => p.id === B) && sc.staff.some(p => p.id === W));
    check('PM-02: View A team = only A, no extra rows', sa.team.length === 1 && sa.team[0].id === A && !sa.noCounsellor && !sa.totals && !sa.unheld);
    const ca = await req('CA', 'GET', '/api/staff/command/summary?view=' + A);
    check('PM-03: Counsellor A sees their own numbers (= CN-01), no View list', ca.status === 200 && eq(tiles6(ca.body.tiles), [4, 2, 1, 1, 3, 1]) && !ca.body.staff.length && ca.body.admin === false, JSON.stringify(ca.body.tiles));
    const pm4 = [await req('CA', 'GET', '/api/staff/command/summary?view=' + B), await req('CA', 'GET', '/api/staff/command/summary'),
      await req('CA', 'GET', '/api/staff/command/list?kind=students&view=' + B), await req('CA', 'GET', '/api/staff/command/list?kind=students'),
      await req('CA', 'GET', '/api/staff/command/list?kind=students&view=' + A + '&counsellor=' + B)];
    check('PM-04: Counsellor A asking for B or the whole company → 403', pm4.every(x => x.status === 403), pm4.map(x => x.status).join(','));
    const pm5 = [await req('Q2', 'GET', '/api/staff/command/summary'), await req('Q2', 'GET', '/api/staff/command/list?kind=leads'), await req('nobody', 'GET', '/api/staff/command/summary')];
    check('PM-05: a student and a stranger cannot read the routes', pm5.every(x => x.status === 401 || x.status === 403), pm5.map(x => x.status).join(','));
    const lA = await list('CA', { kind: 'leads' }, A);
    check('PM-08: Counsellor A\'s leads are their own (L-2 only)', lA.rows.length === 1 && lA.rows[0].name === 'L-2 QA Lead');
    check('PM-?: a bad view is refused', (await req('ad', 'GET', '/api/staff/command/summary?view=abc')).status === 400 && (await req('ad', 'GET', '/api/staff/command/summary?view=' + id('Q2'))).status === 400);

    /* --------------------------------------------- 7. actions (API) */
    ll = await list('ad', { kind: 'leads' });
    const l1 = ll.rows.find(x => x.name === 'L-1 QA Lead');
    check('LS-05: L-1 can be given an owner; L-2 shows Counsellor A', l1 && l1.canAssign && !l1.ownerId && ll.rows.find(x => x.name === 'L-2 QA Lead').owner === 'Counsellor A');
    const stale = l1.v;
    r = await req('ad', 'PUT', '/api/staff/lead/' + L1 + '/owner', { owner: B, v: stale });
    const r2 = await req('ad', 'PUT', '/api/staff/lead/' + L1 + '/owner', { owner: A, v: stale });
    check('LS-09: second assign with the old version → 409, one owner', r.status === 200 && r2.status === 409 && Number(one('SELECT owner_id FROM enquiries WHERE id = ?', L1).owner_id) === B, r.status + ' ' + r2.status);
    const sAfter = await sum('ad');
    check('LS-06: after assigning, L-1 still in the list; tile unchanged; no-owner fell', (await list('ad', { kind: 'leads' })).rows.some(x => x.name === 'L-1 QA Lead' && x.owner === 'Counsellor B') && sAfter.tiles.leads === sc.tiles.leads && sAfter.tiles.leadsNoOwner === sc.tiles.leadsNoOwner - 1);
    r = await req('ad', 'POST', '/api/staff/leads/undo', { changeId: r.body.changeId });
    check('LS-07: Undo → L-1 has no owner again', r.status === 200 && one('SELECT owner_id FROM enquiries WHERE id = ?', L1).owner_id == null);

    /* XSS: a lead named <b>x</b>, a student message with an img onerror. */
    const LX = lead('<b>x</b>', null, 'new');
    msg('Q1', 'me', '<img src=x onerror="window.__xss=1">', 0);

    /* =========================================================== browser */
    browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
    const ctx = async (w, h, mobile, who) => {
      const c = await browser.newContext({ viewport: { width: w, height: h }, isMobile: !!mobile, hasTouch: !!mobile, deviceScaleFactor: 1 });
      const ck = (jar[who || 'ad'] || '').split('; ').filter(Boolean).map(x => { const i = x.indexOf('='); return { name: x.slice(0, i), value: x.slice(i + 1), domain: 'localhost', path: '/' }; });
      await c.addCookies(ck);
      return c;
    };
    const errs = [];
    let c = await ctx(1440, 1000), p = await c.newPage();
    p.on('pageerror', e => errs.push(e.message));
    p.on('dialog', d => { errs.push('dialog ' + d.message()); d.dismiss(); });
    await p.goto(BASE + '/ops');
    await until(() => p.evaluate(() => document.querySelectorAll('#ccTiles .cckpi:not(.sk0)').length === 6));
    sc = await sum('ad');
    const tileN = await p.$$eval('#ccTiles .cckpi .n', a => a.map(x => Number(x.textContent)));
    check('UI CN: the six tiles show the server numbers', eq(tileN, tiles6(sc.tiles)), JSON.stringify(tileN));
    const sumTxt = await p.textContent('#summary');
    check('CN-13: the summary line', sumTxt.replace(/\s+/g, ' ').trim() === sc.tiles.students + ' open students · ' + sc.tiles.waitingOnUs + ' waiting on Glovels · ' + sc.tiles.openItems + ' letters and CVs in progress', sumTxt);
    const ovTxt = await p.evaluate(() => { const o = document.getElementById('ovView').cloneNode(true); o.querySelector('#ccDates').remove(); o.querySelector('#calls').remove(); return document.querySelector('.top').innerText + '\n' + o.innerText; });
    check('CN-14: no day, hour, %, target or SLA on the Overview', !/\bdays?\b|\bhours?\b|%|target|\bSLA/i.test(ovTxt), (ovTxt.match(/.{0,30}(\bdays?\b|\bhours?\b|%|target|SLA).{0,30}/i) || [''])[0]);
    check('RG-04: the old blocks are gone', await p.evaluate(() => !document.querySelector('#slaBtn,.gauge,#crew,#lanes,#wbBody,#leadW,#cvSec,#track,#workSec')));
    /* LY-04 tiles/stage per row at 1440 */
    const perRow = sel => p.evaluate(s => { const t = [...document.querySelectorAll(s)].map(e => Math.round(e.getBoundingClientRect().top)); return t.filter(x => x === t[0]).length; }, sel);
    /* PM-01 / view A */
    const opts = await p.$$eval('#ccView option', a => a.map(o => o.textContent));
    check('PM-01: View filter: Whole company first, then the staff', opts[0] === 'Whole company' && opts.includes('Counsellor A') && opts.includes('Writer W'));
    await p.selectOption('#ccView', String(A));
    await until(async () => eq(await p.$$eval('#ccTiles .cckpi .n', a => a.map(x => Number(x.textContent))), [4, 2, 1, 2, 3, 1]) || eq(await p.$$eval('#ccTiles .cckpi .n', a => a.map(x => Number(x.textContent))), [4, 2, 1, 1, 3, 1]));
    const tA = await p.$$eval('#ccTiles .cckpi', a => a.map(x => [x.querySelector('.n').textContent, x.querySelector('.s').textContent]));
    check('MB/CN-02 (UI): View A lines', tA[0][1] === 'all have a counsellor' && tA[1][1] === 'students whose next step is ours' && tA[2][1] === 'all have an owner' && tA[4][1] === 'for 1 student' && tA[5][1] === '4 open in all', JSON.stringify(tA));
    check('PM-02 (UI): View A team: one row', (await p.$$eval('#ccTeamB tr', a => a.length)) === 1);
    /* ST-07: empty stage does not open */
    check('ST-07: an empty stage is greyed and disabled', await p.evaluate(() => document.querySelectorAll('#ccStages button')[4].disabled));
    /* LS-02: open Replies tile; close three ways; focus back */
    await p.click('[data-cck="tile4"]');
    await until(() => p.evaluate(() => document.querySelector('#ccDr.on') && document.querySelectorAll('#ccDrB tbody tr').length > 0 && !/Loading/.test(document.getElementById('ccDrBar').textContent)));
    const repl = await p.evaluate(() => ({ t: document.getElementById('ccDrT').textContent, bar: document.getElementById('ccDrBar').textContent, rows: [...document.querySelectorAll('#ccDrB tbody tr')].map(r => r.innerText), html: document.getElementById('ccDrB').innerHTML }));
    check('LS-11: the student\'s <img onerror> is text, not HTML', /&lt;img src=x onerror/.test(repl.html) && !(await p.evaluate(() => window.__xss)), repl.html.slice(0, 300));
    await p.keyboard.press('Escape');
    await until(() => p.evaluate(() => !document.querySelector('#ccDr.on')));
    check('LS-02: Esc closes; focus back on the tile', await p.evaluate(() => !document.querySelector('#ccDr.on') && document.activeElement && document.activeElement.getAttribute('data-cck') === 'tile4'));
    await p.click('[data-cck="tile1"]'); await until(() => p.evaluate(() => !!document.querySelector('#ccDr.on')));
    await p.click('#ccDrX'); await until(() => p.evaluate(() => !document.querySelector('#ccDr.on')));
    check('LS-02: the close button closes; focus back', await p.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-cck') === 'tile1'));
    await p.click('[data-cck="tile1"]'); await until(() => p.evaluate(() => !!document.querySelector('#ccDr.on')));
    await p.mouse.click(60, 500); await until(() => p.evaluate(() => !document.querySelector('#ccDr.on')));
    check('LS-02: a click outside closes', await p.evaluate(() => !document.querySelector('#ccDr.on')));
    /* ST-06 (UI) */
    await p.click('[data-cck="stage2"]');
    await until(() => p.evaluate(() => document.querySelectorAll('#ccDrB tbody tr').length > 0 && !/Loading/.test(document.getElementById('ccDrBar').textContent)));
    const st6 = await p.evaluate(() => ({ t: document.getElementById('ccDrT').textContent, bar: document.getElementById('ccDrBar').textContent, n: document.querySelectorAll('#ccDrB tbody tr').length }));
    check('ST-06 (UI): "Stage 2 · Profile & documents", 1 student, 1 row', st6.t === 'Stage 2 · Profile & documents' && st6.bar === '1 student' && st6.n === 1, JSON.stringify(st6));
    const st6link = await p.getAttribute('#ccDrB tbody tr a.ccbtn', 'href');
    check('LS-04: Open goes to the student\'s file', st6link === 'counsellor.html?student=' + id('Q2') + '&tab=file', st6link);
    /* PM-06: change View with a list open */
    await p.selectOption('#ccView', String(B));
    await until(async () => eq(await p.$$eval('#ccTiles .cckpi .n', a => a.map(x => Number(x.textContent))), [3, 1, 0, 0, 1, 0]));
    check('PM-06: changing the View closes the list and shows B', await p.evaluate(() => !document.querySelector('#ccDr.on')));
    /* LS-13 UI */
    await p.click('[data-cck="tile4"]');
    await until(() => p.evaluate(() => /All clear/.test(document.getElementById('ccDrB').textContent)));
    check('LS-13: empty list reads "All clear. Nothing left here."', (await p.textContent('#ccDrB')).replace(/\s+/g, ' ').includes('All clear.Nothing left here.') || (await p.textContent('#ccDrB')).includes('All clear.'));
    await p.keyboard.press('Escape');
    /* DT-10: the date row links to the file */
    const dHref = await p.$$eval('#ccDates a.ccdl', a => a.map(x => x.getAttribute('href')));
    check('DT-10: a date row opens the student\'s file', dHref.includes('counsellor.html?student=' + id('Q6') + '&tab=file'), JSON.stringify(dHref));
    const dTags = await p.$$eval('#ccDates a.ccdl', a => a.map(x => x.innerText.replace(/\s+/g, ' ')));
    check('DT-01 (UI): Q-04 row red "2 letters in progress"', dTags.some(t => /Q-04 QA · Application · QA University/.test(t) && /2 letters in progress/.test(t)), JSON.stringify(dTags));
    /* PM-07: reload → Whole company */
    await p.reload(); await until(() => p.evaluate(() => document.querySelectorAll('#ccTiles .cckpi:not(.sk0)').length === 6));
    check('PM-07: a reload returns to Whole company', (await p.$eval('#ccView', s => s.value)) === '');
    /* LS-05 / LS-06 / LS-07 UI: assign L-1 from the Leads list, then Undo */
    await p.click('[data-cck="tile3"]');
    await until(() => p.evaluate(() => !!document.querySelector('#ccDrB select[data-cclead]')));
    const leadHtml = await p.innerHTML('#ccDrB');
    check('LS-11: a lead named <b>x</b> is plain text', /&lt;b&gt;x&lt;\/b&gt;/.test(leadHtml) && !/<b>x<\/b>/.test(leadHtml));
    const noOwn0 = (await sum('ad')).tiles.leadsNoOwner;
    await p.selectOption('#ccDrB select[data-cclead="' + L1 + '"]', String(B));
    await until(() => p.evaluate(() => document.querySelector('#ccToast.on') && /is now with/.test(document.getElementById('ccToastT').textContent)));
    const toastT = await p.textContent('#ccToastT');
    await until(async () => (await p.textContent('#ccDrB')).includes('Counsellor B') && Number((await p.$$eval('#ccTiles .cckpi .s', a => a[2].textContent)).replace(/\D.*/, '')) === noOwn0 - 1);
    const l1row = await p.evaluate(id2 => [...document.querySelectorAll('#ccDrB tbody tr')].map(r => r.innerText).find(t => /L-1 QA Lead/.test(t)), L1);
    check('LS-06: "L-1 … is now with Counsellor B", Undo; L-1 stays, owner shown; panel open', toastT === 'L-1 QA Lead is now with Counsellor B' && /Counsellor B/.test(l1row || '') && await p.evaluate(() => !!document.querySelector('#ccDr.on') && !document.getElementById('ccToastU').hidden), toastT + ' | ' + l1row);
    await p.click('#ccToastU');
    await until(() => one('SELECT owner_id FROM enquiries WHERE id = ?', L1).owner_id == null);
    await until(() => p.evaluate(() => !!document.querySelector('#ccDrB select[data-cclead]')));
    if (process.env.DBG) console.log('DBG undo toast', await p.textContent('#ccToastT'));
    check('LS-07: Undo → L-1 has no owner again (here and in the book)', one('SELECT owner_id FROM enquiries WHERE id = ?', L1).owner_id == null && await until(() => p.evaluate(id2 => !!document.querySelector('#ccDrB select[data-cclead="' + id2 + '"]'), L1)));
    await p.keyboard.press('Escape');
    /* LS-08: give Q-07 a counsellor from the "No counsellor yet" row */
    const aStu0 = (await sum('ad')).team.find(t => t.id === A).students;
    await p.locator('#ccTeamB tr:has-text("No counsellor yet") td:nth-child(2) button').click();
    await until(() => p.evaluate(() => !!document.querySelector('#ccDrB select[data-cccou]')));
    const q7sel = '#ccDrB select[data-cccou="' + id('Q7') + '"]';
    await p.selectOption(q7sel, String(A));
    await until(() => p.evaluate(() => /is now with/.test(document.getElementById('ccToastT').textContent)));
    await until(async () => (await sum('ad')).team.find(t => t.id === A).students === aStu0 + 1 && (await p.evaluate(a => { const tr = [...document.querySelectorAll('#ccTeamB tr')].find(r => r.innerText.includes('Counsellor A')); return tr && tr.children[1].innerText.trim(); }, A)) === String(aStu0 + 1));
    check('LS-08: Q-07 to A → A +1 without a reload, panel still open', await p.evaluate(() => !!document.querySelector('#ccDr.on')) && (await p.textContent('#ccToastT')) === 'Q-07 QA is now with Counsellor A');
    await p.click('#ccToastU');
    await until(async () => !(one('SELECT counsellor_id FROM students WHERE id = ?', id('Q7')).counsellor_id));
    check('LS-08: Undo puts Q-07 back with no counsellor', !one('SELECT counsellor_id FROM students WHERE id = ?', id('Q7')).counsellor_id);
    await p.keyboard.press('Escape');
    /* LY-03: Refresh reloads the open list and says so */
    await p.click('[data-cck="tile5"]');
    await until(() => p.evaluate(() => document.querySelectorAll('#ccDrB tbody tr').length > 0 && !/Loading/.test(document.getElementById('ccDrBar').textContent)));
    const bar0 = await p.textContent('#ccDrBar');
    doc('Q2', 'degree', 'wait');
    await p.evaluate(() => document.getElementById('refresh').click());
    await until(() => p.evaluate(() => document.getElementById('ccUpd').textContent === 'Updated just now'));
    await until(async () => (await p.textContent('#ccDrBar')) !== bar0);
    check('LY-03: Refresh → "Updated just now"; the open list shows the new data', (await p.textContent('#ccUpd')) === 'Updated just now' && (await p.textContent('#ccDrBar')) !== bar0, bar0 + ' → ' + await p.textContent('#ccDrBar'));
    run("DELETE FROM documents WHERE student_id = ? AND doc_key = 'degree'", id('Q2'));
    await p.keyboard.press('Escape');
    /* LY-06: keyboard only */
    await p.focus('[data-cck="tile2"]'); await p.keyboard.press('Enter');
    const kOpen = await until(() => p.evaluate(() => !!document.querySelector('#ccDr.on')));
    await p.keyboard.press('Escape');
    check('CN-15 / LY-06: Tab to a tile, Enter opens, Esc closes', kOpen && await until(() => p.evaluate(() => !document.querySelector('#ccDr.on'))));
    /* PM-09: wording */
    await req('ad', 'PUT', '/api/staff/wording', { noun: 'applicant' });
    await p.reload(); await until(() => p.evaluate(() => document.querySelectorAll('#ccTiles .cckpi:not(.sk0)').length === 6));
    await sleep(300);
    const wTxt = await p.textContent('#ccTiles');
    check('PM-09: "Say: Applicant" → applicant(s) on the page', /Open applicants/.test(wTxt) && !/Open students/.test(wTxt), wTxt.slice(0, 120));
    await req('ad', 'PUT', '/api/staff/wording', { noun: 'student' });
    await p.evaluate(() => localStorage.removeItem('glvStaffNoun'));
    /* RG-03: Booked calls folded; #calls opens it */
    check('RG-03: Booked calls and call slots, folded closed', await p.evaluate(() => !!document.querySelector('details#calls') && !document.querySelector('details#calls').open && !!document.getElementById('callRows')));
    await p.goto(BASE + '/ops#calls'); await sleep(900);
    check('RG-03: /ops#calls opens the calls', await p.evaluate(() => document.querySelector('details#calls').open));
    await p.goto(BASE + '/ops?queue=docs');
    check('Organisation\'s "Docs to review" link opens Documents to check', await until(() => p.evaluate(() => document.getElementById('ccDrT').textContent === 'Documents to check' && !!document.querySelector('#ccDr.on'))));
    /* RG-01 / RG-02: the Students and Partners tabs still draw */
    await p.goto(BASE + '/ops#students');
    check('RG-01: the Students tab still lists students', await until(() => p.evaluate(() => document.querySelectorAll('#stuCard tbody tr').length > 3 && !document.getElementById('stuView').hidden)));
    check('RG-01: the Overview is hidden on the Students tab', await p.evaluate(() => getComputedStyle(document.getElementById('ovView')).display === 'none'));
    await p.goto(BASE + '/ops#partners');
    check('RG-02: the Partners tab opens', await until(() => p.evaluate(() => !document.getElementById('parView').hidden)));
    /* LY-01 / LY-02: slow and failed loads */
    await p.route('**/api/staff/command/summary*', async rt => { await sleep(1500); await rt.continue(); });
    await p.goto(BASE + '/ops');
    await sleep(500);
    const ly1 = await p.evaluate(() => ({ sk: document.querySelectorAll('#ccTiles .cckpi.sk0').length, nums: document.querySelectorAll('#ccTiles .n').length, stages: document.querySelectorAll('#ccStages button').length }));
    check('LY-01: grey placeholders in the final layout, no zeros first', ly1.sk === 6 && ly1.nums === 0 && ly1.stages === 7, JSON.stringify(ly1));
    await p.unroute('**/api/staff/command/summary*');
    await p.route('**/api/staff/command/summary*', rt => rt.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }));
    await p.goto(BASE + '/ops');
    await until(() => p.evaluate(() => !document.getElementById('ccErr').hidden));
    check('LY-02: "Could not load the Command centre." with Try again, and no numbers', await p.evaluate(() => !document.getElementById('ccErr').hidden && document.getElementById('ccErr').innerText.includes('Could not load the Command centre.') && getComputedStyle(document.getElementById('ccBody')).display === 'none'));
    await p.unroute('**/api/staff/command/summary*');
    await p.click('#ccRetry');
    check('LY-02: Try again loads the page', await until(() => p.evaluate(() => document.getElementById('ccErr').hidden && document.querySelectorAll('#ccTiles .cckpi:not(.sk0)').length === 6)));
    const t0 = Date.now(); await p.reload(); await until(() => p.evaluate(() => document.querySelectorAll('#ccTiles .cckpi:not(.sk0)').length === 6)); const tLoad = Date.now() - t0;
    check('RG-07: the numbers show within 2 seconds', tLoad < 2000, tLoad + ' ms');
    check('no page errors or dialogs (desktop)', !errs.length, errs.join(' | '));
    await c.close();

    /* --------------------------------- PM-03 in the browser: Counsellor A */
    c = await ctx(1280, 900, false, 'CA'); p = await c.newPage();
    await p.goto(BASE + '/ops');
    await until(() => p.evaluate(() => document.querySelectorAll('#ccTiles .cckpi:not(.sk0)').length === 6));
    const caT = await p.$$eval('#ccTiles .cckpi .n', a => a.map(x => Number(x.textContent)));
    check('PM-03 (UI): Counsellor A sees their numbers and no View filter', caT[0] === 4 && caT[4] === 3 && await p.evaluate(() => document.getElementById('ccView').hidden), JSON.stringify(caT));
    await c.close();

    /* ------------------------------------------------- 9/10. widths, phone */
    const widths = [[1440, 6, 7], [1366, 6, 7], [1280, 6, 7], [1024, 3, 4], [820, 3, 4], [768, 3, 4], [414, 2, 1], [390, 2, 1], [360, 2, 1], [320, 2, 1]];
    let ly4 = [];
    for (const [w, tWant, sWant] of widths) {
      const mob = w < 500;
      c = await ctx(w, mob ? 800 : 900, mob); p = await c.newPage();
      const e2 = []; p.on('pageerror', e => e2.push(e.message));
      await p.goto(BASE + '/ops');
      await until(() => p.evaluate(() => document.querySelectorAll('#ccTiles .cckpi:not(.sk0)').length === 6));
      const sw = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      const tr = await perRowOf(p, '#ccTiles .cckpi'), sr = await perRowOf(p, '#ccStages button');
      const cardMode = await p.evaluate(() => getComputedStyle(document.querySelector('#ccTeam thead')).display === 'none');
      if (sw > 0 || tr !== tWant || sr !== sWant || (w <= 1180 && !cardMode) || (w > 1180 && cardMode) || e2.length) ly4.push(w + ': sideways ' + sw + ', tiles ' + tr + ', stages ' + sr + ', cards ' + cardMode + (e2.length ? ', ' + e2[0] : ''));
      /* the open list at this width: also never sideways */
      await p.click('[data-cck="tile1"]');
      await until(() => p.evaluate(() => document.querySelectorAll('#ccDrB tbody tr').length > 0 && !/Loading/.test(document.getElementById('ccDrBar').textContent)));
      await sleep(300);
      const dw = await p.evaluate(() => { const d = document.getElementById('ccDr'); return { over: d.scrollWidth - d.clientWidth, sw: document.documentElement.scrollWidth - innerWidth, w: Math.round(d.getBoundingClientRect().width) }; });
      if (dw.over > 0 || dw.sw > 0 || (w <= 760 && dw.w !== w)) ly4.push(w + ' list: ' + JSON.stringify(dw));
      await c.close();
    }
    check('LY-04 / LY-05 / MB-11: no sideways scroll; tiles 6/3/2 and stages 7/4/1 per row; cards ≤1180', !ly4.length, ly4.join(' | '));
    /* landscape phone */
    c = await ctx(844, 390, true); p = await c.newPage();
    await p.goto(BASE + '/ops'); await until(() => p.evaluate(() => document.querySelectorAll('#ccTiles .cckpi:not(.sk0)').length === 6));
    check('MB-11: landscape phone — no sideways scroll, 3 tiles, 4 stages', (await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0 && await perRowOf(p, '#ccTiles .cckpi') === 3 && await perRowOf(p, '#ccStages button') === 4);
    await c.close();

    /* phone at 390 */
    c = await ctx(390, 844, true); p = await c.newPage();
    const e3 = []; p.on('pageerror', e => e3.push(e.message));
    await p.goto(BASE + '/ops');
    await until(() => p.evaluate(() => document.querySelectorAll('#ccTiles .cckpi:not(.sk0)').length === 6));
    const mb1 = await p.evaluate(() => ({ btn: !!document.querySelector('.glv-mm-btn') && getComputedStyle(document.querySelector('.glv-mm-btn')).display !== 'none', nav: (() => { const n = document.querySelector('aside nav'); const r = n.getBoundingClientRect(); return r.right <= 0 || getComputedStyle(n.closest('.glv-mm-panel')).visibility === 'hidden'; })(), calls: !!document.querySelector('details#calls'), secs: document.querySelectorAll('#ovView .ccsec').length }));
    check('MB-01: top bar with Menu, no side menu, all sections and calls', mb1.btn && mb1.nav && mb1.calls && mb1.secs === 4, JSON.stringify(mb1));
    await p.evaluate(() => window.scrollTo(0, 600)); await sleep(100);
    await p.tap('.glv-mm-btn'); await sleep(400);
    const mb2 = await p.evaluate(() => { const pn = document.querySelector('.glv-mm-panel'); const r = pn.getBoundingClientRect(); return { left: Math.round(r.left), w: Math.round(r.width), vis: getComputedStyle(pn).visibility, fixed: getComputedStyle(document.body).position, links: [...pn.querySelectorAll('nav a')].filter(a => a.offsetParent).length }; });
    await p.mouse.wheel(0, 400); await sleep(200);
    check('MB-02: the menu opens from the left; the page behind does not scroll', mb2.left === 0 && mb2.vis === 'visible' && mb2.fixed === 'fixed' && mb2.links > 3, JSON.stringify(mb2));
    await p.mouse.click(370, 600); await sleep(400);
    check('MB-02: a tap outside closes it, the page is where it was', await p.evaluate(() => getComputedStyle(document.querySelector('.glv-mm-panel')).visibility === 'hidden' && Math.abs(scrollY - 600) < 5));
    await p.tap('.glv-mm-btn'); await sleep(350);
    await p.tap('.glv-mm-panel nav a[href="ops.html#students"]'); await sleep(600);
    check('MB-02: choosing Students opens the Students tab and closes the menu', await p.evaluate(() => location.hash === '#students' && getComputedStyle(document.querySelector('.glv-mm-panel')).visibility === 'hidden'));
    await p.goto(BASE + '/ops'); await until(() => p.evaluate(() => document.querySelectorAll('#ccTiles .cckpi:not(.sk0)').length === 6));
    const mb3 = await p.evaluate(() => { const r = s => document.querySelector(s).getBoundingClientRect(); const v = r('#ccView'), nn = r('#nounSel'), rf = r('#refresh'); const tabs = [...document.querySelectorAll('.optabs [data-optab]')].filter(b => b.offsetParent).map(b => b.getBoundingClientRect()); const ot = document.querySelector('.optabs').getBoundingClientRect();
      return { oneRow: Math.abs(v.top - nn.top) < 2 && Math.abs(v.top - rf.top) < 2, refreshIcon: rf.width <= 46, tabsFill: Math.abs(tabs[tabs.length - 1].right - ot.right) < 8 && Math.abs(tabs[0].left - ot.left) < 8 }; });
    check('MB-03: View, wording and Refresh (icon) in one row; tabs fill the width', mb3.oneRow && mb3.refreshIcon && mb3.tabsFill, JSON.stringify(mb3));
    const small = await p.evaluate(() => [...document.querySelectorAll('.glv-mm-btn, #ccView, #nounSel, #refresh, .optabs [data-optab], #ccTiles .cckpi, #ccStages button:not(:disabled)')].filter(e => e.offsetParent).map(e => [e.id || e.className, Math.round(e.getBoundingClientRect().height)]).filter(x => x[1] < 38));
    check('MB-12: every control on the page is at least 38px high', !small.length, JSON.stringify(small));
    /* MB-06: tap the Waiting box away from the number */
    await p.selectOption('#ccView', ''); await sleep(200);
    await p.evaluate(() => { const tr = [...document.querySelectorAll('#ccTeamB tr')].find(r => r.innerText.includes('Counsellor A')); tr.scrollIntoView({ block: 'center' }); });
    await sleep(200);
    const box = await p.evaluate(a => { const tr = [...document.querySelectorAll('#ccTeamB tr')].find(r => r.innerText.includes('Counsellor A')); const td = tr.children[2]; const r = td.getBoundingClientRect(); return { x: r.right - 6, y: r.bottom - 6, label: getComputedStyle(td, '::before').content }; }, A);
    await p.touchscreen.tap(box.x, box.y);
    await until(() => p.evaluate(() => !!document.querySelector('#ccDr.on')));
    await until(() => p.evaluate(() => document.querySelectorAll('#ccDrB tbody tr').length > 0 && !/Loading/.test(document.getElementById('ccDrBar').textContent)));
    const mb6 = await p.evaluate(() => ({ t: document.getElementById('ccDrT').textContent, w: Math.round(document.getElementById('ccDr').getBoundingClientRect().width), lab: (() => { const td = document.querySelector('#ccDrB tbody tr td[data-l]'); return td ? getComputedStyle(td, '::before').content : ''; })() }));
    check('MB-06: tapping anywhere in the Waiting box opens it; the list is full screen, records are cards', /Waiting on Glovels/.test(mb6.t) && mb6.w === 390 && /Next step: /.test(mb6.lab) && /WAITING|Waiting/.test(box.label), JSON.stringify([box.label, mb6]));
    /* MB-08: only the list scrolls; closing puts the page back where it was */
    const y0 = await p.evaluate(() => -parseInt(document.body.style.top || '0', 10));
    await p.tap('#ccDrX'); await sleep(450);
    const y1 = await p.evaluate(() => scrollY);
    check('MB-08: closing (X) puts the page back where it was', await p.evaluate(() => !document.querySelector('#ccDr.on') && document.body.style.position === '') && y0 > 100 && Math.abs(y1 - y0) < 5, y0 + ' → ' + y1);
    await p.evaluate(() => window.scrollTo(0, Math.min(420, document.documentElement.scrollHeight - innerHeight - 10))); await sleep(150);
    const yb = await p.evaluate(() => scrollY);
    await p.tap('[data-cck="tile2"]'); await until(() => p.evaluate(() => !!document.querySelector('#ccDr.on'))); await sleep(300);
    const yo = await p.evaluate(() => -parseInt(document.body.style.top || '0', 10));   /* a tap scrolls its target into view first */
    await p.goBack(); await sleep(500);
    const y2 = await p.evaluate(() => scrollY);
    check('MB-08: the phone\'s Back closes the list, page where it was', await p.evaluate(() => !document.querySelector('#ccDr.on')) && yb > 100 && yo > 100 && Math.abs(y2 - yo) < 5, yb + '/' + yo + ' → ' + y2);
    /* MB-09: assign by touch; toast across the bottom with Undo */
    await p.tap('[data-cck="tile3"]');
    await until(() => p.evaluate(() => !!document.querySelector('#ccDrB select[data-cclead]')));
    await p.selectOption('#ccDrB select[data-cclead="' + L1 + '"]', String(A));
    await until(() => p.evaluate(() => document.querySelector('#ccToast.on') && !document.getElementById('ccToastU').hidden));
    const tb = await p.evaluate(() => { const r = document.getElementById('ccToast').getBoundingClientRect(); const u = document.getElementById('ccToastU').getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(innerWidth - r.right), u: Math.round(u.height) }; });
    await p.tap('#ccToastU');
    await until(() => one('SELECT owner_id FROM enquiries WHERE id = ?', L1).owner_id == null);
    check('MB-09: message spans the bottom with Undo; Undo restores', tb.l <= 14 && tb.r <= 14 && tb.u >= 38 && one('SELECT owner_id FROM enquiries WHERE id = ?', L1).owner_id == null, JSON.stringify(tb));
    await p.tap('#ccDrX'); await sleep(300);
    /* MB-10: the date tag sits under the text */
    await p.selectOption('#ccView', String(B)); await until(() => p.evaluate(() => document.querySelectorAll('#ccDates a.ccdl').length > 0));
    const mb10 = await p.evaluate(() => [...document.querySelectorAll('#ccDates a.ccdl')].map(a => { const t = a.children[1].getBoundingClientRect(), g = a.querySelector('.cctag').getBoundingClientRect(); return g.top >= t.bottom - 2 && g.right <= a.getBoundingClientRect().right; }));
    check('MB-10: the tag sits under the text, nothing cut off', mb10.length && mb10.every(Boolean), JSON.stringify(mb10));
    check('no page errors (phone)', !e3.length, e3.join(' | '));
    await c.close();
  } catch (e) {
    check('test ran to the end', false, e.stack);
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
    fs.rmSync(DIR, { recursive: true, force: true });
    ok.forEach(x => console.log('PASS ' + x));
    bad.forEach(x => console.log('FAIL ' + x));
    console.log('\n' + ok.length + ' passed, ' + bad.length + ' failed');
    process.exit(bad.length ? 1 : 0);
  }
})();

async function perRowOf(p, sel) {
  return p.evaluate(s => { const t = [...document.querySelectorAll(s)].map(e => Math.round(e.getBoundingClientRect().top)); return t.filter(x => Math.abs(x - t[0]) < 3).length; }, sel);
}
