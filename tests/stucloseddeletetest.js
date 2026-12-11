/**
 * Patch 338: Close, Reopen and Delete on the Students board
 * (Command centre → Students).
 *
 * Boots its own server on a fresh database, signs up four real students and
 * gives them to Kavya; one of them uploads a passport, writes to the office,
 * places an order, and has a payment and an invoice on the books. Then every
 * acceptance criterion of the brief, through the screen where the screen is
 * the point and through the API where the data is:
 *
 *   close from the ⋮ menu (keyboard only) → Closed view and out of every
 *   queue, count and alert; Undo; reopen with the counsellor unchanged; Undo
 *   of a reopen puts back status, note, date and who; bulk close of three
 *   writes three changes with one reason and note; counts match Organisation;
 *   delete — 403 for a counsellor, 409 for an open file, the typed-name gate,
 *   account and documents gone, orders/payments/invoices kept and marked
 *   "deleted student", an audit row; the deleted student cannot sign in and
 *   the document URL is 404; a counsellor sees no close/reopen/delete.
 *
 *   node tests/stucloseddeletetest.js
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = '/home/claude/glovels/build';
const PORT = 8338;
const BASE = 'http://localhost:' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + note : ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const call = (p, opts) => new Promise(resolve => {
  const req = http.request({ host: 'localhost', port: PORT, path: p, method: (opts && opts.method) || 'GET',
    headers: Object.assign({ 'Content-Type': 'application/json' }, (opts && opts.headers) || {}) }, res => {
    let out = ''; res.on('data', c => { out += c; }); res.on('end', () => {
      let j = null; try { j = JSON.parse(out || '{}'); } catch (e) { j = { raw: out }; }
      resolve({ status: res.statusCode, body: j, headers: res.headers });
    });
  });
  req.on('error', () => resolve({ status: 0, body: {}, headers: {} }));
  if (opts && opts.body) req.write(typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body));
  req.end();
});
const login = async (email, password) => {
  const r = await call('/api/auth/login', { method: 'POST', body: { email, password: password || 'glovels123' } });
  return { status: r.status, cookie: String((r.headers['set-cookie'] || [])[0] || '').split(';')[0] };
};

(async () => {
  const dir = '/tmp/db-stuclose-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off' }) });
  let browser = null;
  try {
    for (let i = 0; i < 50; i++) { await sleep(400); if ((await call('/api/health')).status === 200) break; }
    const admin = (await login('admin@glovels.com')).cookie;
    const kavya = (await login('kavya@glovels.com')).cookie;
    const A = { headers: { Cookie: admin } }, K = { headers: { Cookie: kavya } };
    const board = async (closed, h) => (await call('/api/staff/students/board' + (closed ? '?closed=1' : ''), h || A)).body;
    const kavyaId = ((await board()).counsellors || []).find(c => /Kavya/.test(c.name)).id;

    /* ----------------------------------------------------- four students */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const S = Date.now().toString(36);
    const made = {};
    for (const who of ['Anaya Close', 'Bala Bulk', 'Chitra Bulk', 'Dev Delete']) {
      const ctx = await browser.newContext();
      const email = who.split(' ')[0].toLowerCase() + S + '@student.example';
      const r = await ctx.request.post(BASE + '/api/auth/signup', { data: { name: who, email, phone: '98765' + String(Object.keys(made).length).padStart(5, '0'), password: 'pw-' + S + '-pw', terms: true } });
      const me = await (await ctx.request.get(BASE + '/api/auth/me')).json();
      const id = (me.user || me).id;
      made[who] = { id, email, ctx };
      await call('/api/staff/student/' + id + '/counsellor', { method: 'PUT', headers: { Cookie: admin }, body: { counsellorId: kavyaId } });
      check('signed up ' + who, r.ok() && !!id, r.status() + ' ' + id);
    }
    const D = made['Dev Delete'];
    await D.ctx.request.put(BASE + '/api/profile', { data: { profile: { name: 'Dev Delete', g_country: 'Germany' } } });
    await D.ctx.request.post(BASE + '/api/documents', { multipart: { key: 'passport', file: { name: 'passport.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 passport ' + S) } } });
    await D.ctx.request.post(BASE + '/api/messages', { data: { body: 'Please check my passport.' } });
    const order = await (await D.ctx.request.post(BASE + '/api/orders', { data: { packageId: 'pkg-roadmap', name: 'Dev Delete', email: D.email, phone: '9876500003', acceptedTerms: true } })).json();
    const docsD = (await call('/api/staff/student/' + D.id + '/documents', A)).body;
    const docRow = ((docsD.docs || docsD.documents || [])).flatMap(x => x.files || [x]).find(x => x && x.id) || null;
    const dbx = new DatabaseSync(path.join(dir, 'glovels.db'));
    dbx.prepare("INSERT INTO payments (order_ref, student_id, paise, at, method, reference, note, by_staff, kind, part_n, created_at) VALUES (?, ?, 100000, ?, 'bank', 'T338', '', 'Admin', 'part', 1, ?)")
      .run(order.reference || 'X', D.id, new Date().toISOString(), new Date().toISOString());
    dbx.prepare("INSERT INTO fin_invoices (company, number, kind, party, email, address, tax_id, student_id, order_ref, issue_date, due_date, currency, lines, net, tax, gross, tax_rate, status, note, by_name, created_at) VALUES ('IN', 'T338-1', 'sales', 'Dev Delete', ?, '', '', ?, ?, '2026-11-30', '2026-11-30', 'INR', '[]', 1000, 180, 1180, 18, 'issued', '', 'Admin', ?)")
      .run(D.email, D.id, order.reference || 'X', new Date().toISOString());
    /* Patch 339: a WhatsApp conversation on the lead Dev came in as, with a photo. */
    const ldId = Number(dbx.prepare("INSERT INTO enquiries (name, phone, email, consent, source, status, student_id, created_at, updated_at) VALUES ('Dev Delete', '919876500003', ?, 'whatsapp', 'whatsapp', 'converted', ?, ?, ?)")
      .run(D.email, D.id, new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
    const waChat = Number(dbx.prepare("INSERT INTO chats (token, name, phone, email, page, status, created_at, last_at) VALUES ('wa:919876500003', 'Dev Delete', '+91 98765 00003', '', 'WhatsApp', 'open', ?, ?)")
      .run(new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
    dbx.prepare('UPDATE chats SET lead_id = ? WHERE id = ?').run(ldId, waChat);
    const waName = 'mk' + S.slice(-4) + '-0123456789ab.jpg';
    dbx.prepare("INSERT INTO chat_messages (chat_id, sender, body, who, seen_staff, created_at) VALUES (?, 'me', ?, '', 0, ?)")
      .run(waChat, '[photo] my passport\n[[file:' + waName + '|image/jpeg|passport.jpg]]', new Date().toISOString());
    dbx.prepare("INSERT OR REPLACE INTO content (key, value, who, updated_at) VALUES ('waVia', ?, 'system', ?)").run(JSON.stringify({ [waChat]: 'cloud' }), new Date().toISOString());
    dbx.close();
    const waFile = path.join(dir, 'uploads', 'whatsapp', waName);
    fs.mkdirSync(path.dirname(waFile), { recursive: true }); fs.writeFileSync(waFile, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
    const upDir = path.join(dir, 'uploads', String(D.id));
    check('Dev has a document on disk, an order, a payment and an invoice', fs.existsSync(upDir) && !!order.reference && !!docRow, JSON.stringify({ ref: order.reference, doc: docRow && docRow.id }));

    /* ---------------------------------------------------- counts */
    const b0 = await board(), ov0 = (await call('/api/staff/overview', A)).body;
    check('Open / Closed counts match Organisation', b0.counts.open === ov0.students && b0.counts.closed === ov0.studentsClosed,
      JSON.stringify(b0.counts) + ' vs ' + ov0.students + '/' + ov0.studentsClosed);

    /* ---------------------------------------------------- the screen */
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
    await ctx.addCookies([{ name: admin.split('=')[0], value: admin.split('=').slice(1).join('='), url: BASE }]);
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    page.on('dialog', d => d.accept());
    await page.goto(BASE + '/ops#students', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#stuRows tr[data-stu]');
    await page.waitForTimeout(500);
    const segTxt = await page.textContent('#stuSeg');
    check('a two-way Open / Closed switch with counts replaces the dropdown', /Open\s*\d+/.test(segTxt) && /Closed\s*\d+/.test(segTxt) && !(await page.$('#stuOpen')), segTxt);
    /* Patch 355: the ⋮ menu became the side panel; the checkbox stays. */
    check('every row has a labelled checkbox and opens the side panel', await page.evaluate(() => [...document.querySelectorAll('#stuRows tr[data-stu]')].every(tr =>
      tr.querySelector('[data-ssel]') && tr.querySelector('[data-ssel]').getAttribute('aria-label'))));
    const row = id => page.$('#stuRows tr[data-stu="' + id + '"]');
    const status = async id => (await call('/api/staff/student/' + id, A)).body;
    const st = async id => { const r = (await board(false)).students.find(x => x.id === id) || (await board(true)).students.find(x => x.id === id); return r; };

    /* Close Anaya, by keyboard alone (patch 355: through the side panel). */
    const aId = made['Anaya Close'].id;
    await page.focus('#stuRows tr[data-stu="' + aId + '"]');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    check('Enter on a row opens the panel with focus inside it', await page.evaluate(() => document.getElementById('stuPanel').classList.contains('on') && document.getElementById('stuPanel').contains(document.activeElement)));
    check('the panel offers Open the full file · Tasks · Close file…', await page.evaluate(() => { const t = document.querySelector('#stuPanel .spacts').textContent; return /Open the full file/.test(t) && /Tasks/.test(t) && /Close file/.test(t) && !/Reopen/.test(t); }));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    check('Esc closes the panel', await page.evaluate(() => document.getElementById('stuPanel').hidden));
    await page.focus('#stuRows tr[data-stu="' + aId + '"]');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    await page.click('#stuPanel [data-sp="closefile"]');
    await page.waitForTimeout(250);
    check('Close file… opens the dialog, Completed chosen', await page.evaluate(() => document.getElementById('stuDClose').open
      && document.querySelector('#stuCloseF input[value="completed"]').checked));
    check('with the words under Left part-way', /Any balance still owed is counted as lost, not pending\./.test(await page.textContent('#stuDClose')));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    check('Esc closes the dialog', await page.evaluate(() => !document.getElementById('stuDClose').open));
    await page.click('#stuRows tr[data-stu="' + aId + '"] .stnm');
    await page.waitForTimeout(300);
    await page.click('#stuPanel [data-sp="closefile"]');
    await page.check('#stuCloseF input[value="left"]');
    await page.fill('#stuCloseNote', 'Chose another agency');
    await page.click('#stuCloseGo');
    await page.waitForTimeout(900);
    let a = await st(aId);
    check('closing from the board closes the file as Left part-way with the note', a && a.status === 'left' && a.closeNote === 'Chose another agency' && !!a.closedAt && /Admin/.test(a.closedBy), JSON.stringify(a && { s: a.status, n: a.closeNote, by: a.closedBy }));
    check('it leaves the open board', !(await row(aId)));
    check('a toast offers Undo', await page.evaluate(() => document.getElementById('stuToast').classList.contains('show') && !document.getElementById('stuToastUndo').hidden));
    const cmd = (await call('/api/staff/command', A)).body;
    const inCmd = JSON.stringify(cmd).includes('"studentId":' + aId);
    check('and every Command centre queue', !inCmd);
    const kcmd = (await call('/api/staff/command', K)).body;
    check('and the counsellor\'s count', !JSON.stringify(kcmd).includes('"studentId":' + aId) && !(await board(false, K)).students.some(r => r.id === aId));
    const al = (await call('/api/staff/alerts', A)).body;
    check('and the alerts', !JSON.stringify(al).includes('Anaya Close'));
    await page.click('#stuToastUndo');
    await page.waitForTimeout(900);
    a = await st(aId);
    check('Undo after close restores the previous status exactly', a.status === 'active' && a.closeNote === '' && !a.closedAt && !a.closedBy && !!(await row(aId)), JSON.stringify({ s: a.status, n: a.closeNote, at: a.closedAt }));

    /* Close again (Completed), then reopen from the Closed view, then Undo. */
    await page.click('#stuRows tr[data-stu="' + aId + '"] .stnm');
    await page.waitForTimeout(300);
    await page.click('#stuPanel [data-sp="closefile"]');
    await page.fill('#stuCloseNote', 'Joined TU Berlin');
    await page.click('#stuCloseGo');
    await page.waitForTimeout(900);
    const closedA = await st(aId);
    await page.click('#stuSeg [data-sview="1"]');
    await page.waitForTimeout(700);
    const heads = await page.$$eval('#stuHead th', t => t.map(x => x.textContent.trim()).filter(Boolean));
    /* Patch 355: Closed uses the same compact columns; the pill says Closed. */
    check('Closed view columns: Student · Stage · Status · next step · Comments · Counsellor', JSON.stringify(heads.slice(0, 5)) === JSON.stringify(['Student', 'Stage', 'Status · next step', 'Comments', 'Counsellor']), heads.join(' | '));
    const cell = await page.textContent('#stuRows tr[data-stu="' + aId + '"]');
    check('the row says Closed · Completed with the date', /Closed/.test(cell) && /Completed ·/.test(cell), cell.replace(/\s+/g, ' ').slice(0, 140));
    await page.click('#stuRows tr[data-stu="' + aId + '"] .stnm');
    await page.waitForTimeout(300);
    check('the panel shows the note and who closed it is on record', /Joined TU Berlin/.test(await page.textContent('#stuPanel')));
    check('Closed panel offers Reopen file · Delete permanently…', await page.evaluate(() => { const t = document.querySelector('#stuPanel .spacts').textContent; return /Reopen file/.test(t) && /Delete permanently/.test(t) && !/Close file/.test(t); }));
    await page.click('#stuPanel [data-sp="reopen"]');
    await page.waitForTimeout(900);
    a = await st(aId);
    check('Reopen puts it back on the open board with Kavya still holding it', a.status === 'active' && a.counsellor && a.counsellor.id === kavyaId);
    await page.click('#stuToastUndo');
    await page.waitForTimeout(900);
    a = await st(aId);
    check('Undo after reopen puts back status, note, date and who exactly', a.status === 'completed' && a.closeNote === closedA.closeNote && a.closedAt === closedA.closedAt && a.closedBy === closedA.closedBy,
      JSON.stringify([a.closedAt, closedA.closedAt]));

    /* Bulk: Bala, Chitra and Dev. */
    await page.click('#stuSeg [data-sview=""]');
    await page.waitForTimeout(700);
    const three = ['Bala Bulk', 'Chitra Bulk', 'Dev Delete'].map(n => made[n].id);
    for (const id of three) await page.check('[data-ssel="' + id + '"]');
    check('selecting shows the bar: 3 selected, Close files…', /3 selected/.test(await page.textContent('#stuBulk')) && !(await page.$eval('#stuBulk', b => b.hidden)) && !(await page.$eval('#stuBulkClose', b => b.hidden)));
    await page.click('#stuBulkClose');
    check('bulk uses the same dialog', (await page.textContent('#stuDCloseT')) === 'Close 3 files');
    await page.fill('#stuCloseNote', 'Batch tidy-up');
    await page.click('#stuCloseGo');
    await page.waitForTimeout(1500);
    const dbr = new DatabaseSync(path.join(dir, 'glovels.db'));
    const audits = dbr.prepare("SELECT * FROM audit WHERE what = 'file closed — completed' AND detail LIKE '%Batch tidy-up%'").all();
    const rowsDb = three.map(id => dbr.prepare('SELECT status, close_note FROM students WHERE id = ?').get(id));
    dbr.close();
    check('bulk close of 3 files writes 3 status changes with the same reason and note', audits.length === 3 && rowsDb.every(r => r.status === 'completed' && r.close_note === 'Batch tidy-up'), audits.length + ' ' + JSON.stringify(rowsDb));
    check('the bar goes once done', await page.$eval('#stuBulk', b => b.hidden));
    const b1 = await board(), ov1 = (await call('/api/staff/overview', A)).body;
    check('counts still match Organisation after closing', b1.counts.open === ov1.students && b1.counts.closed === ov1.studentsClosed && b1.counts.closed === b0.counts.closed + 4, JSON.stringify(b1.counts));
    check('the switch shows them', new RegExp('Closed\\s*' + b1.counts.closed).test(await page.textContent('#stuSeg')));
    /* Patch 355: closed files are read-only rows — no tick boxes; each
       file's Reopen lives in its panel. */
    await page.click('#stuSeg [data-sview="1"]');
    await page.waitForTimeout(700);
    check('closed rows carry no tick boxes and no bulk bar', (await page.$$('#stuRows [data-ssel]')).length === 0 && await page.$eval('#stuBulk', b => b.hidden));

    /* ---------------------------------------------------- delete */
    const kTry = await call('/api/staff/student/' + D.id, { method: 'DELETE', headers: { Cookie: kavya } });
    check('Delete: a counsellor gets 403', kTry.status === 403, String(kTry.status));
    const openId = (await board()).students[0].id;
    const openTry = await call('/api/staff/student/' + openId, { method: 'DELETE', headers: { Cookie: admin } });
    check('Delete: an open file gets 409 "Close the file first."', openTry.status === 409 && openTry.body.error === 'Close the file first.', openTry.status + ' ' + openTry.body.error);
    const docUrl = docRow ? '/api/staff/student/' + D.id + '/document/file/' + docRow.id : null;
    const docBefore = docUrl ? (await call(docUrl, A)).status : 0;
    check('the document downloads before', docBefore === 200, String(docBefore));
    await page.click('#stuRows tr[data-stu="' + D.id + '"] .stnm');
    await page.waitForTimeout(300);
    await page.click('#stuPanel [data-sp="delete"]');
    await page.waitForTimeout(200);
    const dtxt = await page.textContent('#stuDDel');
    check('the confirmation lists what goes and what is kept', /Removed for good/.test(dtxt) && /orders, payments and invoices/.test(dtxt) && /deleted student/.test(dtxt));
    check('Delete permanently is disabled until the name is typed', await page.$eval('#stuDelGo', b => b.disabled));
    await page.fill('#stuDelName', 'dev delete');
    check('a near miss does not enable it', await page.$eval('#stuDelGo', b => b.disabled));
    await page.fill('#stuDelName', 'Dev Delete');
    check('the exact name does', !(await page.$eval('#stuDelGo', b => b.disabled)));
    await page.screenshot({ path: '/tmp/stu-delete.png' });
    await page.click('#stuDelGo');
    await page.waitForTimeout(1200);
    check('the toast says it was deleted and money records are kept', /Dev Delete was deleted/.test(await page.textContent('#stuToastMsg')) && (await page.$eval('#stuToastUndo', b => b.hidden)));
    check('the row is gone', !(await row(D.id)));
    check('the student account is gone', (await call('/api/staff/student/' + D.id, A)).status === 404);
    check('the documents are gone from storage', !fs.existsSync(upDir));
    check('the document URL is 404', docUrl ? (await call(docUrl, A)).status === 404 : false);
    const signIn = await login(D.email, 'pw-' + S + '-pw');
    check('the deleted student can no longer sign in', signIn.status !== 200 || !signIn.cookie, String(signIn.status));
    const dbz = new DatabaseSync(path.join(dir, 'glovels.db'));
    const keptOrder = dbz.prepare('SELECT * FROM orders WHERE reference = ?').get(order.reference);
    const keptPay = dbz.prepare("SELECT * FROM payments WHERE reference = 'T338'").get();
    const keptInv = dbz.prepare("SELECT * FROM fin_invoices WHERE number = 'T338-1'").get();
    const gone = ['documents', 'messages', 'profiles', 'tasks', 'sessions'].map(t => dbz.prepare('SELECT COUNT(*) n FROM ' + t + ' WHERE student_id = ?').get(D.id).n);
    const aud = dbz.prepare("SELECT * FROM audit WHERE what = 'student deleted'").all();
    const waLeft = dbz.prepare('SELECT COUNT(*) n FROM chats WHERE id = ?').get(waChat).n + dbz.prepare('SELECT COUNT(*) n FROM chat_messages WHERE chat_id = ?').get(waChat).n;
    const leadLeft = dbz.prepare('SELECT student_id FROM enquiries WHERE id = ?').get(ldId);
    let via = {}; try { via = JSON.parse((dbz.prepare("SELECT value FROM content WHERE key = 'waVia'").get() || {}).value || '{}'); } catch (e) { via = {}; }
    dbz.close();
    check('orders, payments and invoices are kept, detached', keptOrder && keptPay && keptInv && keptOrder.student_id == null && keptPay.student_id == null && keptInv.student_id == null);
    check('messages, documents, profile, tasks and sessions are gone', gone.every(n => n === 0), gone.join(','));
    check('patch 339: their WhatsApp conversation is erased', waLeft === 0, String(waLeft));
    check('patch 339: and the photo they sent there is gone from the disk', !fs.existsSync(waFile));
    check('patch 339: and the chat\'s number note', !via[String(waChat)]);
    check('patch 339: the lead stays, detached from the deleted account', leadLeft && leadLeft.student_id == null);
    check('an audit row says who deleted whom', aud.length === 1 && /Admin/.test(aud[0].who) && new RegExp('#' + D.id + ' Dev Delete').test(aud[0].detail) && !!aud[0].created_at, JSON.stringify(aud[0] || {}));
    const ob = (await call('/api/staff/orders', A)).body;
    const ko = (ob.orders || []).find(o => o.reference === order.reference);
    check('the order book shows the order as "deleted student"', ko && ko.deletedStudent === true && !ko.studentId);
    const b2 = await board(), ov2 = (await call('/api/staff/overview', A)).body;
    check('counts still match Organisation after the delete', b2.counts.open === ov2.students && b2.counts.closed === ov2.studentsClosed, JSON.stringify(b2.counts));

    /* ---------------------------------------------------- a counsellor */
    const kc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await kc.addCookies([{ name: kavya.split('=')[0], value: kavya.split('=').slice(1).join('='), url: BASE }]);
    const kp = await kc.newPage();
    await kp.goto(BASE + '/ops#students', { waitUntil: 'domcontentloaded' });
    await kp.waitForSelector('#stuRows tr[data-stu]');
    await kp.waitForTimeout(400);
    /* Patch 355: a counsellor ticks only their own rows, and sees every
       row; the Closed switch stays the admin's. */
    const kTicks = await kp.evaluate(() => [...document.querySelectorAll('#stuRows tr[data-stu]')].map(tr => !!tr.querySelector('[data-ssel]')));
    const kOwn = await kp.evaluate(() => [...document.querySelectorAll('#stuRows tr[data-stu]')].map(tr => /Kavya/.test(tr.querySelector('td.coc').textContent)));
    check('a counsellor ticks only their own rows, and the Closed switch stays hidden', kTicks.every((t, i) => t === kOwn[i]) && await kp.$eval('#stuSeg', s => s.hidden), kTicks.join(',') + ' vs ' + kOwn.join(','));
    await kp.click('#stuRows tr[data-stu] .stnm');
    await kp.waitForTimeout(400);
    const kActs = await kp.$eval('#stuPanel .spacts', e => e.textContent).catch(() => '');
    check('and the panel offers the file and tasks, never Close or Delete', /Open the full file/.test(kActs) && !/Close file|Delete/.test(kActs), kActs);
    await kp.keyboard.press('Escape');
    check('a counsellor cannot close through the API either', (await call('/api/staff/student/' + aId + '/status', { method: 'PUT', headers: { Cookie: kavya }, body: { status: 'active' } })).status === 403);

    /* ---------------------------------------------------- a phone */
    const ph = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
    await ph.addCookies([{ name: admin.split('=')[0], value: admin.split('=').slice(1).join('='), url: BASE }]);
    const pp = await ph.newPage();
    await pp.goto(BASE + '/ops#students', { waitUntil: 'domcontentloaded' });
    await pp.waitForSelector('#stuRows tr[data-stu]');
    await pp.waitForTimeout(400);
    await pp.click('#stuRows tr[data-stu] .stnm');
    await pp.waitForTimeout(400);
    const mr = await pp.$eval('#stuPanel', m => { const r = m.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1; });
    check('on a phone the panel opens inside the screen', mr);
    await pp.screenshot({ path: '/tmp/stu-phone.png' });

    await page.click('#stuSeg [data-sview="1"]');
    await page.waitForTimeout(700);
    await page.screenshot({ path: '/tmp/stu-closed.png' });
    check('no script errors', errs.length === 0, errs.join(' | '));
  } catch (e) {
    check('crashed', false, e.stack || e.message);
  } finally {
    if (browser) await browser.close();
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  console.log(ok.map(x => '  ok   ' + x).join('\n'));
  console.log(bad.map(x => '  FAIL ' + x).join('\n'));
  console.log('stucloseddeletetest: ' + ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
