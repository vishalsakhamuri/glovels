/**
 * Patch 347: the student file, rebuilt (owner's spec "Student file redesign —
 * Development requirements" and "Test plan and test cases"). Check names carry
 * the test-plan ids: HD, SS, PJ, NV, PR, DL, PV, QY, UP, OM, SL, PM, RS, AC,
 * SC, RG.
 *
 *   CHROME=/usr/bin/google-chrome node tests/studentfiletest.js
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = '/home/claude/glovels/build';
const PORT = 8347;
const BASE = 'http://localhost:' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + note : ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = x => JSON.stringify(x);
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };

const jar = {}, ips = {}; let ipn = 1;
async function req(who, method, p, body) {
  ips[who] = ips[who] || ('10.147.' + (ipn++) + '.9');
  const h = { 'content-type': 'application/json', 'x-forwarded-for': ips[who] };
  if (jar[who]) h.cookie = jar[who];
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)), redirect: 'manual' });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (set.length) jar[who] = set.map(c => c.split(';')[0]).join('; ');
  const buf = Buffer.from(await r.arrayBuffer());
  let j = {}; try { j = JSON.parse(buf.toString('utf8')); } catch (e) { /* not json */ }
  return { status: r.status, body: j, buf, headers: r.headers };
}
async function upload(who, p, fields, name, bytes) {
  const fd = new FormData();
  Object.keys(fields).forEach(k => fd.append(k, fields[k]));
  fd.append('file', new Blob([bytes]), name);
  const r = await fetch(BASE + p, { method: 'POST', headers: { cookie: jar[who] || '', 'x-forwarded-for': ips[who] || '10.147.0.1' }, body: fd });
  let j = {}; try { j = JSON.parse(await r.text()); } catch (e) { /* not json */ }
  return { status: r.status, body: j };
}
const pdf = tag => Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%' + tag + ' '), Buffer.from('A'.repeat(400))]);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

(async () => {
  const dir = '/tmp/db-studentfile-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off' }) });
  let browser = null;
  try {
    for (let i = 0; i < 90; i++) { await sleep(400); try { if ((await req('x', 'GET', '/api/health')).status === 200) break; } catch (e) { /* not up yet */ } }
    await req('a', 'POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    await req('k', 'POST', '/api/auth/login', { email: 'kavya@glovels.com', password: 'glovels123' });
    const cs = (await req('a', 'GET', '/api/staff/counsellors')).body.counsellors || [];
    const kavya = cs.find(c => c.email === 'kavya@glovels.com');

    /* ------------------------------------------------ the QA students */
    const S = String(Date.now()).slice(-6), made = {};
    async function mk(tag, name, counsellor) {
      const email = 'sf' + tag.toLowerCase() + S + '@example.com';
      const r = await req(tag, 'POST', '/api/auth/signup', { name, email, phone: '98' + String(10 + Object.keys(made).length) + S, password: 'pw-real-' + S + '-x', terms: true });
      const people = (await req('a', 'GET', '/api/staff/students')).body.students || [];
      const id = (people.find(x => x.email === email) || {}).id;
      if (counsellor !== null) await req('a', 'PUT', '/api/staff/student/' + id + '/counsellor', { counsellorId: counsellor || kavya.id });
      made[tag] = { id, email, signup: r.status };
      return id;
    }
    await mk('S01', 'QA Onboarding');
    await mk('S02', 'QA Documents');
    await mk('S03', 'QA Verified');
    await mk('S04', 'QA Offers');
    await mk('S05', 'QA Visa');
    await mk('RAVI', 'Ravi CounsellorB', null);
    await mk('S06', 'QA Other', null);
    const id = t => made[t].id;
    const dbx = new DatabaseSync(path.join(dir, 'glovels.db'));
    dbx.prepare("UPDATE students SET role = 'counsellor', name = 'Ravi CounsellorB', scope = 'DE', manager = 1 WHERE id = ?").run(id('RAVI'));
    /* Ravi is a country admin for Germany; S-02 goes to Germany, S-05 does not. */
    dbx.prepare("INSERT OR REPLACE INTO profiles (student_id, data, updated_at) VALUES (?, ?, ?)").run(id('S02'), JSON.stringify({ g_country: 'Germany' }), new Date().toISOString());
    dbx.prepare("INSERT OR REPLACE INTO profiles (student_id, data, updated_at) VALUES (?, ?, ?)").run(id('S05'), JSON.stringify({ g_country: 'Ireland' }), new Date().toISOString());
    dbx.prepare('UPDATE students SET counsellor_id = ? WHERE id = ?').run(id('RAVI'), id('S06'));
    const now = new Date().toISOString();
    dbx.prepare("INSERT INTO shortlist (student_id, prog_id, program, university, country, added_at) VALUES (?, 'p-tum', 'MSc Data', 'TUM', 'DE', ?)").run(id('S04'), now);
    dbx.prepare("INSERT INTO shortlist (student_id, prog_id, program, university, country, added_at) VALUES (?, 'p-kit', 'MSc Data', 'KIT', 'DE', ?)").run(id('S04'), now);
    dbx.close();
    await req('RAVI', 'POST', '/api/auth/login', { email: made.RAVI.email, password: 'pw-real-' + S + '-x' });

    /* S-02: ten documents In review (seven required, three optional); the
       English scorecard in three files; Class 12 with two earlier versions;
       CV and SOP not uploaded. */
    for (const key of ['passport', 'x', 'degree', 'consol', 'lor']) await upload('S02', '/api/documents', { key }, key + ' scan.pdf', pdf(key));
    for (const n of [1, 2, 3]) await upload('S02', '/api/documents', { key: 'english' }, 'IELTS part ' + n + '.pdf', pdf('en' + n));
    for (const n of [1, 2, 3]) await upload('S02', '/api/documents', { key: 'xii' }, 'Class 12 v' + n + '.pdf', pdf('xii' + n));
    for (const key of ['work', 'certs']) await upload('S02', '/api/documents', { key }, key + '.pdf', pdf(key));
    await upload('S02', '/api/documents', { key: 'photo' }, 'photo.png', png);
    const K = (p, b, m) => req('k', m || 'PUT', '/api/staff/student/' + p, b);
    await K(id('S02') + '/stage', { to: 'profile' });
    /* S-03: every required application document verified. */
    for (const key of ['passport', 'x', 'xii', 'degree', 'consol', 'english', 'cv', 'sop', 'lor']) await upload('S03', '/api/documents', { key }, key + '.pdf', pdf('v' + key));
    await K(id('S03') + '/stage', { to: 'profile' });
    for (const d of (await req('k', 'GET', '/api/staff/student/' + id('S03'))).body.docs) {
      await req('k', 'POST', '/api/staff/student/' + id('S03') + '/document/' + d.key + '/file/' + d.id + '/verdict', { status: 'ok' });
    }
    /* S-04 at Offers, S-05 at Visa (admin moves with a reason), S-06 Ravi's. */
    await req('a', 'PUT', '/api/staff/student/' + id('S04') + '/stage', { to: 'offers', reason: 'QA set-up' });
    await req('a', 'PUT', '/api/staff/student/' + id('S05') + '/stage', { to: 'visa', reason: 'QA set-up' });
    for (const key of ['visa-offer', 'visa-funds']) await upload('S05', '/api/documents', { key }, key + '.pdf', pdf(key));
    for (const key of ['passport', 'x']) await upload('S06', '/api/documents', { key }, key + '.pdf', pdf('o' + key));
    await req('a', 'PUT', '/api/staff/student/' + id('S06') + '/stage', { to: 'profile' });

    /* ============================================================ server */
    let F = (await req('k', 'GET', '/api/staff/student/' + id('S01'))).body;
    check('known fault: a new sign-up has the welcome-call task from the day the file opens', (F.tasks || []).some(t => t.key === 'welcome' && t.status !== 'done'), J((F.tasks || []).map(t => t.key)));
    check('SS: the file carries the same stage7 row as the Students list', F.stage7 && F.stage7.stageKey === 'onboarding' && F.stage7.status.label === 'Welcome call pending' && F.stage7.status.source === 'auto' && F.stage7.status.from === 'tasks');
    const board = (await req('k', 'GET', '/api/staff/students/board')).body;
    const bRow = (board.students || []).find(r => r.id === id('S02'));
    F = (await req('k', 'GET', '/api/staff/student/' + id('S02'))).body;
    check('SS-18: the file and the list agree (stage and status)', bRow && bRow.stage7.stageKey === F.stage7.stageKey && bRow.stage7.status.key === F.stage7.status.key, bRow && bRow.stage7.status.key + ' / ' + F.stage7.status.key);
    check('SS-07: S-02 is Documents to check, automatic from document checks', F.stage7.status.label === 'Documents to check' && F.stage7.status.from === 'document checks');
    check('the file says whether this person may act (own counsellor)', F.canEdit === true);
    check('the welcome task carries who did it (field present)', (F.tasks || []).every(t => 'doneBy' in t));
    const S02 = () => req('k', 'GET', '/api/staff/student/' + id('S02')).then(r => r.body);
    const fileOf = (f, key, n) => f.docs.filter(d => d.key === key)[n || 0];
    const VD = (sid, d, body, who) => req(who || 'k', 'POST', '/api/staff/student/' + sid + '/document/' + d.key + '/file/' + d.id + '/verdict', body);

    const pass0 = fileOf(F, 'passport');
    let r = await VD(id('S02'), pass0, { status: 'rescan', reasonKey: 'nonsense', message: 'x' });
    check('SC-02: a reason key that does not exist is refused, nothing changes', r.status === 400 && fileOf(await S02(), 'passport').status === 'wait', r.status);
    r = await VD(id('S02'), pass0, { status: 'rescan', reasonKey: 'other', message: '   ' });
    check('QY-06 (server): Something else with no message is refused — "Say what is wrong."', r.status === 400 && /Say what is wrong/.test(r.body.error));
    r = await VD(id('S02'), pass0, { status: 'rescan', reasonKey: 'wrong', message: 'x'.repeat(501) });
    check('QY-08 (server): 501 characters are refused', r.status === 422);
    /* Kavya may not act on Ravi's student. */
    const o0 = (await req('RAVI', 'GET', '/api/staff/student/' + id('S06'))).body.docs[0];
    const o0st = async () => (await req('RAVI', 'GET', '/api/staff/student/' + id('S06'))).body.docs[0].status;
    r = await VD(id('S06'), o0, { status: 'ok' });
    check('PM-05: another counsellor’s accept is refused with 403; the file stays In review', r.status === 403 && (await o0st()) === 'wait', r.status);
    r = await VD(id('S06'), o0, { status: 'rescan', reasonKey: 'wrong', message: 'Hack' });
    check('PM-06: and their query (403), no change', r.status === 403 && (await o0st()) === 'wait');
    r = await req('k', 'PUT', '/api/staff/student/' + id('S06') + '/stage', { to: 'shortlist' });
    check('PM-06: and their stage change (403)', r.status === 403);
    r = await req('k', 'DELETE', '/api/staff/student/' + id('S06') + '/document/' + o0.key + '/file/' + o0.id);
    check('SC-04: remove on a student you may not edit — 403', r.status === 403);
    r = await upload('k', '/api/staff/student/' + id('S06') + '/document/cv/file', {}, 'cv.pdf', pdf('cv'));
    check('PM: upload on a student you may not edit — 403', r.status === 403, r.status);
    /* Owner, 7 Dec: a country admin acts on the documents of a student going to one of their countries. */
    r = await req('RAVI', 'GET', '/api/staff/student/' + id('S02'));
    check('country admin: may act on the documents of a student going to their country', r.status === 200 && r.body.canEdit === true, r.status + ' ' + r.body.canEdit);
    r = await VD(id('S02'), pass0, { status: 'ok' }, 'RAVI');
    check('country admin: their accept goes through', r.status === 200 && fileOf(r.body, 'passport').status === 'ok', r.status);
    r = await VD(id('S02'), pass0, { status: '' }, 'RAVI');
    check('country admin: and their Undo accept', r.status === 200 && fileOf(r.body, 'passport').status === 'wait');
    r = await req('RAVI', 'PUT', '/api/staff/student/' + id('S02') + '/stage', { to: 'shortlist' });
    check('country admin: the stage stays the counsellor’s and the admin’s (403)', r.status === 403);
    r = await req('RAVI', 'GET', '/api/staff/student/' + id('S05'));
    check('country admin: not for a student going elsewhere', r.status === 403 || r.body.canEdit === false, r.status);
    r = await req('RAVI', 'GET', '/api/staff/student/' + id('S06'));
    check('PM-02: Ravi edits his own student (canEdit)', r.status === 200 && r.body.canEdit === true && r.body.stage7.canEdit === true);
    r = await req('a', 'GET', '/api/staff/student/' + id('S06'));
    check('PM-01: an admin may act on any file', r.body.canEdit === true);
    r = await req('k', 'GET', '/api/staff/student/' + id('S06'));
    check('PM-03/04: Kavya opens Ravi’s student as today (view only if at all)', r.status === 403 || (r.status === 200 && r.body.canEdit === false), r.status);

    r = await VD(id('S02'), pass0, { status: 'ok' });
    check('DL-14 (server): accept answers with fresh docs, counts and stage7', r.status === 200 && Array.isArray(r.body.docs) && r.body.readiness && r.body.readiness.ok === 1 && r.body.stage7 && r.body.standing, J(Object.keys(r.body)));
    r = await VD(id('S02'), pass0, { status: '' });
    check('DL-15 (server): Undo accept returns the file to In review', r.status === 200 && fileOf(r.body, 'passport').status === 'wait' && r.body.readiness.ok === 0);
    const x0 = fileOf(F, 'x');
    r = await VD(id('S02'), x0, { status: 'rescan', reasonKey: 'wrong', message: 'This looks like <img src=x onerror=alert(1)> a different document.' });
    const xq = fileOf(r.body, 'x');
    check('QY-03 (server): the query keeps reason, message, who and when', r.status === 200 && xq.status === 'rescan' && xq.query && xq.query.reasonKey === 'wrong' && xq.query.reasonLabel === 'Wrong document uploaded' && /Kavya/.test(xq.query.by) && xq.query.at, J(xq && xq.query));
    const st2 = (await req('S02', 'GET', '/api/state')).body;
    const xs = st2.docs && st2.docs.x;
    check('QY-04: the student’s Documents data carries the reason and the message', !!(xs && xs.files && xs.files.some(f => f.query && f.query.reason === 'Wrong document uploaded' && /different document/.test(f.query.message))), J(xs).slice(0, 300));
    check('QY-04: the student is not told who queried it', !!(xs && xs.files && xs.files.every(f => !f.query || !('by' in f.query))));
    await sleep(400);
    const box = path.join(dir, 'outbox');
    const mails = fs.existsSync(box) ? fs.readdirSync(box).map(f => fs.readFileSync(path.join(box, f), 'utf8')).filter(t => t.indexOf(made.S02.email) >= 0 && /different document/.test(t)) : [];
    check('QY-05: one query email, carrying the message', mails.length === 1, mails.length + ' mails');
    check('SC-01: the message in the email is escaped, never markup', mails.every(t => !/<img src=x/.test(t)), '');
    /* QY-10: the student sends a new file for the queried document. */
    await upload('S02', '/api/documents', { key: 'x' }, 'x fixed.pdf', pdf('xfix'));
    F = await S02();
    const xNow = F.docs.filter(d => d.key === 'x');
    check('QY-10: a new upload puts the document back In review; the query line goes with the old file', xNow[0].slot === 'wait' && xNow.filter(d => d.current).every(d => d.status !== 'rescan' || !d.current), J(xNow.map(d => [d.status, d.current, !!d.query])));

    /* SC-03: a status from another stage is refused. */
    r = await K(id('S02') + '/stage-status', { status: 'booked', reason: 'x' });
    check('SC-03: a status of another stage is refused', r.status >= 400, r.status);

    /* the preview address */
    r = await req('k', 'GET', '/api/staff/student/' + id('S02') + '/document/passport/file/' + pass0.id + '?view=1');
    check('PV-03 (server): ?view=1 shows a PDF in the page with the staff session, never cached', r.status === 200 && /application\/pdf/.test(r.headers.get('content-type')) && /^inline/.test(r.headers.get('content-disposition') || '') && /no-store/.test(r.headers.get('cache-control')), r.status + ' ' + r.headers.get('content-type'));
    const ph = F.docs.find(d => d.key === 'photo');
    r = await req('k', 'GET', '/api/staff/student/' + id('S02') + '/document/photo/file/' + ph.id + '?view=1');
    check('PV-03 (server): an image shows inline, locked down', r.status === 200 && /image\/png/.test(r.headers.get('content-type')) && /sandbox/.test(r.headers.get('content-security-policy') || ''));
    r = await req('anon', 'GET', '/api/staff/student/' + id('S02') + '/document/passport/file/' + pass0.id + '?view=1');
    check('PV-19 / PM-07: the preview address does not load signed out', r.status === 401 || r.status === 403 || (r.status >= 300 && r.status < 400), r.status);
    r = await req('k', 'GET', '/api/staff/student/' + id('S02') + '/documents');
    check('the 20-second poll carries the counts and the stage too', r.status === 200 && r.body.readiness && r.body.stage7 && r.body.sig);
    /* staff upload: "Uploaded by <name>" */
    r = await upload('k', '/api/staff/student/' + id('S02') + '/document/cv/file', {}, 'Academic CV.pdf', pdf('cvk'));
    F = await S02();
    const cv = F.docs.find(d => d.key === 'cv');
    check('UP-01 (server): a staff upload names who uploaded it, and follows today’s rule (In review)', r.status === 200 && cv && cv.by === 'staff' && /Kavya/.test(cv.byName) && cv.status === 'wait' && r.body.stage7, cv && J([cv.byName, cv.status]));
    r = await req('k', 'DELETE', '/api/staff/student/' + id('S02') + '/document/cv/file/' + cv.id);
    check('UP-07 (server): removing the only CV file leaves it not uploaded; fresh counts come back', r.status === 200 && !r.body.docs.some(d => d.key === 'cv' && d.current) && r.body.readiness);

    /* ============================================================ browser */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const ctxOf = async (who, w) => {
      const c = await browser.newContext({ viewport: { width: w || 1440, height: 1000 } });
      await c.addCookies(jar[who].split('; ').map(kv => ({ name: kv.split('=')[0], value: kv.split('=').slice(1).join('='), url: BASE })));
      return c;
    };
    const errs = [];
    const open = async (ctx, sid, tab) => {
      const p = await ctx.newPage();
      p.on('pageerror', e => errs.push(e.message));
      p.on('dialog', d => d.accept());
      await p.goto(BASE + '/counsellor?student=' + sid + (tab ? '&tab=' + tab : ''), { waitUntil: 'domcontentloaded' });
      await until(() => p.$('#sfJr .sf-card'), 10000);
      await until(async () => (await p.$('#sfBar [data-s7stage]')) || (await p.$('#sfBar .sf-dd.ro')), 6000);
      await sleep(600);
      return p;
    };
    const txt = (p, sel) => p.$eval(sel, e => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
    const kc = await ctxOf('k', 1440);
    let p = await open(kc, id('S02'), 'file');

    /* header */
    const bandT = await txt(p, '.sf-band');
    check('HD-01: the band has initials, name, ID, counsellor, package, email and mobile', /QD/.test(bandT) && /QA Documents/.test(bandT) && new RegExp('ID ' + id('S02')).test(bandT) && /Kavya/.test(bandT) && /Package/.test(bandT) && bandT.indexOf(made.S02.email) >= 0 && /98/.test(bandT), bandT.slice(0, 200));
    const order = await p.$$eval('#sfRoot .sf-band, #sfStep, #sfBar, #sfPend, #sfJr, #sfDeck, #sfs-profile', els => els.map(e => e.id || e.className).join(','));
    check('HD-02: band, stepper, stage and status bar, pending line, journey, deck, sections', /sf-band.*sfStep.*sfBar.*sfPend.*sfJr.*sfDeck.*sfs-profile/.test(order), order);
    check('HD-09: no "Now at" and no "Enrolled" in the header', !/Now at|Enrolled/.test(bandT));
    check('PJ-16: the four tiles, the phase banner and the two document banners are gone', !(await p.$('.out.tiles')) && !(await p.$('.doccheck')) && !(await p.$('.docneed')) && !(await p.$('.standing')));
    check('HD-05 (counsellor): no Account menu for a counsellor, as on the old page', !(await p.$('#sfAcct')) && !!(await p.$('.sf-fs')));
    await p.click('.sf-band [data-sfwhat="Email"]');
    check('HD-03: a click on the email confirms the copy', await until(async () => /Email copied/.test(await txt(p, '#sfToast'))));
    const toastBox = await p.$eval('#sfToast', e => { const b = e.getBoundingClientRect(); return { l: b.left, b: innerHeight - b.bottom }; });
    check('messages sit at the bottom-left', toastBox.l < 40 && toastBox.b < 140, J(toastBox));

    /* stage and status */
    const steps = await p.$$eval('#sfStep li', ls => ls.map(l => l.className.trim()));
    check('SS-01: step 1 done, step 2 current, 3–7 later', steps[0] === 'done' && steps[1] === 'cur' && steps.slice(2).every(c => c === ''), J(steps));
    const barT = await txt(p, '#sfBar');
    check('SS-02: Stage 2 of 7 · Profile & documents → Status in Profile & documents', /Stage\s*2 of 7/.test(barT) && /Profile & documents/.test(barT) && /Status in Profile & documents/.test(barT), barT);
    check('SS-07: Documents to check · Automatic · from document checks', /Documents to check/.test(barT) && /Automatic · from document checks/.test(barT));
    await p.click('#sfBar [data-s7stage]');
    await until(() => p.$('.s7menu'));
    const stItems = await p.$$eval('.s7menu li[data-i]', ls => ls.map(l => l.textContent));
    check('SS-03: the Stage menu lists the seven stages in order with a tick on the current one', stItems.slice(0, 7).map(x => x.replace(/^✓/, '').replace(/admin only$/, '')).join('|') === '1 · Onboarding|2 · Profile & documents|3 · Shortlisting|4 · Writing|5 · Applying|6 · Offers|7 · Visa' && /^✓\s*2 · Profile/.test(stItems[1]), J(stItems));
    await p.keyboard.press('Escape');
    await p.click('#sfBar [data-s7status]');
    await until(() => p.$('.s7menu'));
    const ssItems = await p.$$eval('.s7menu li[data-i]', ls => ls.map(l => l.textContent));
    check('SS-06: the Status menu lists only this stage’s statuses, the ending one marked', ssItems.length === 4 && /All verified.*ends the stage/.test(ssItems[3]), J(ssItems));
    await p.keyboard.press('Escape');

    /* pending line and journey */
    let pend = await txt(p, '#sfPend');
    check('PJ-04: "<n> documents to check" with Check the next file, gold', /\d+ documents to check/.test(pend) && /Check the next file/.test(pend) && !!(await p.$('#sfPend .sf-pend.gold')), pend);
    const cards = await p.$$eval('#sfJr .sf-card', cs => cs.map(c => c.dataset.card + ':' + c.querySelector('.l').textContent));
    check('PJ-12: six cards in order, Documents Now, Welcome call Earlier, the rest Later', cards.join(',') === 'welcome:Earlier,documents:Now,shortlist:Later,writing:Later,applications:Later,visa:Later', cards.join(','));
    const docCard = await txt(p, '#sfJr [data-card="documents"]');
    check('PJ-12: Documents reads 0 / 9 with the first three missing and "and 6 more"', /0 \/ 9/.test(docCard) && /9 missing: .*and 6 more/.test(docCard), docCard);

    /* tabs and links */
    const tabs = await p.$$eval('#sfDeck .tab', ts => ts.map(t => t.dataset.t + (t.getAttribute('aria-selected') === 'true' ? '*' : '')));
    check('NV-01: Their file, Comments, Tasks, Activity, Conversation — Their file selected', tabs.join(',') === 'file*,comments,tasks,activity,chat', tabs.join(','));
    const links = await txt(p, '#sfLinks');
    check('NV-05: Profile, Documents (to check), Universities, Orders & money, Drafts', /Profile.*Documents.*to check.*Universities.*Orders & money.*Drafts/.test(links), links);
    await p.click('#sfDeck .tab[data-t="comments"]');
    check('NV-09: the section links hide on Comments', await p.$eval('#sfLinks', e => e.hidden));
    check('NV-02: the address bar’s tab= follows the tab', /tab=comments/.test(p.url()), p.url());
    await p.click('#sfDeck .tab[data-t="file"]');
    check('NV-09: and come back on Their file', !(await p.$eval('#sfLinks', e => e.hidden)));
    await p.click('[data-sfgo="money"]');
    await sleep(1200);
    const vis = await p.evaluate(() => { void 0; const h = document.getElementById('sfh-money').getBoundingClientRect(), d = document.getElementById('sfDeck').getBoundingClientRect(); return { h: h.top, d: d.bottom }; });
    check('NV-07: Orders & money scrolls in with its heading under the pinned deck', vis.h >= vis.d - 1 && vis.h < 1000 - 40, J(vis));
    { const on8 = await p.$eval('#sfLinks .on', e => e.dataset.sfgo).catch(() => ''); check('NV-08: the gold underline is on Orders & money', on8 === 'money', on8); }
    await p.click('[data-sfgo="docs"]');
    await sleep(1200);
    const vd = await p.evaluate(() => { const h = document.getElementById('sfh-docs').getBoundingClientRect(), d = document.getElementById('sfDeck').getBoundingClientRect(); return { h: h.top, d: d.bottom }; });
    check('NV-07: Documents lands with its heading just under the pinned deck', vd.h >= vd.d && vd.h <= vd.d + 70, J(vd));
    check('NV-08: the underline follows (Documents)', (await p.$eval('#sfLinks .on', e => e.dataset.sfgo).catch(() => '')) === 'docs');
    await p.evaluate(() => window.scrollTo(0, 0));

    /* profile */
    const prof = await txt(p, '#sfs-profile');
    check('PR-01/03: the eight fields, Budget "Not given"', /Email.*Mobile.*Degree.*CGPA.*English.*Destination.*Intake.*Budget/.test(prof) && /Budget\s*Not given/.test(prof), prof.slice(0, 200));
    check('PR-02: the header counts the fields filled', /\d+ fields? filled/.test(prof));

    /* documents */
    const groups = await p.$$eval('#sfdList .sfd-gh', gs => gs.map(g => g.textContent.replace(/\s+/g, ' ').trim()));
    check('DL-01: three groups in order', /^Application documents · required/.test(groups[0]) && /strengthen the file/.test(groups[1]) && /^Visa documents/.test(groups[2]), J(groups));
    check('DL-05/09: To check shows only the documents In review or Queried', (await p.$$eval('#sfdList .sfd-row:not([hidden])', rs => rs.every(r => /review|queried/.test(r.dataset.st)))) && (await p.$$('#sfdList .sfd-row:not([hidden])')).length === 10, String((await p.$$('#sfdList .sfd-row:not([hidden])')).length));
    check('DL-05: opens on To check; the visa group collapsed before Offers', (await p.$eval('#sfdF [aria-pressed="true"]', b => b.dataset.f)) === 'check' && (await p.$eval('[data-g="visa"].sfd-gh', b => b.getAttribute('aria-expanded'))) === 'false');
    check('DL-04: the visa group counts 0 of 6 verified · 6 not uploaded', /0 of 6 verified · 6 not uploaded/.test(groups[2]), groups[2]);
    const sum = await txt(p, '#sfdSum');
    check('DL-03: the summary line', /to check · \d of 9 application documents verified · 0 of 6 visa documents verified/.test(sum), sum);
    const eng = await txt(p, '.sfd-row[data-dockey="english"]');
    check('DL-12: the English scorecard shows "3 files", three lines, each with its own buttons', /3 files/.test(eng) && (await p.$$('.sfd-row[data-dockey="english"] .sfd-file')).length === 3 && (await p.$$('.sfd-row[data-dockey="english"] [data-sfa="accept"]')).length === 3);
    check('DL-11: a row reads "From the student · <date>" with Accept, Query, Replace, Remove', /From the student · \d/.test(await txt(p, '.sfd-row[data-dockey="passport"]')) && (await p.$$('.sfd-row[data-dockey="passport"] .sfd-acts button')).length === 4);
    check('UP-05: Class 12 shows Earlier versions (2)', /Earlier versions \(2\)/.test(await txt(p, '.sfd-row[data-dockey="xii"]')));
    await p.click('.sfd-row[data-dockey="xii"] [data-sfa="ev"]');
    check('UP-05: it opens with two older files', (await p.$$('.sfd-row[data-dockey="xii"] .sfd-evl:not([hidden]) li')).length === 2);
    await p.click('#sfdF [data-f="all"]');
    const cvRow = await txt(p, '.sfd-row[data-dockey="cv"]');
    check('DL-13: Academic CV — "Not uploaded by the student yet", Missing — required, Upload', /Not uploaded by the student yet/.test(cvRow) && /Missing — required/.test(cvRow) && /Upload/.test(cvRow), cvRow);
    await p.click('[data-g="str"].sfd-gh[aria-expanded="false"]').catch(() => {});
    const aps = await txt(p, '.sfd-row[data-dockey="aps"]');
    check('DL-13: an optional document with no file — a dash and Not uploaded', /—/.test(aps) && /Not uploaded/.test(aps), aps);
    await p.click('#sfdF [data-f="ver"]');
    check('DL-10: Verified before anything is accepted — "Nothing here for this filter."', /Nothing here for this filter/.test(await txt(p, '#sfdList')));
    await p.click('#sfdF [data-f="check"]');

    /* accept and undo from the list */
    await p.click('.sfd-row[data-dockey="passport"] [data-sfa="accept"]');
    await until(async () => /Verified/.test(await txt(p, '.sfd-row[data-dockey="passport"] .sfd-st')));
    check('DL-18: with To check chosen, the accepted row leaves the view and the filter stays', !(await p.$('.sfd-row:not([hidden])[data-dockey="passport"]')) && (await p.$eval('#sfdF [aria-pressed="true"]', b => b.dataset.f)) === 'check');
    check('DL-14: the message "Passport verified"', /Passport verified/.test(await txt(p, '#sfToast')));
    check('PJ-13: the Documents card reads 1 / 9 without a reload', /1 \/ 9/.test(await txt(p, '#sfJr [data-card="documents"]')));
    await p.click('#sfdF [data-f="all"]');
    const passRow = await txt(p, '.sfd-row[data-dockey="passport"]');
    check('DL-14: Verified with Replace and Undo accept', /Verified/.test(passRow) && /Undo accept/.test(passRow) && /Replace/.test(passRow) && !/Query/.test(passRow), passRow);
    await p.click('.sfd-row[data-dockey="passport"] [data-sfa="undo"]');
    await until(async () => /In review/.test(await txt(p, '.sfd-row[data-dockey="passport"] .sfd-st')));
    check('DL-15: Undo accept — back to In review, counts back', /0 \/ 9/.test(await txt(p, '#sfJr [data-card="documents"]')) && (await p.$$('.sfd-row[data-dockey="passport"] .sfd-acts button')).length === 4);

    /* the preview pane */
    await p.click('#sfRoot [data-sfa="next"]');
    await until(() => p.$('#sfPv'));
    const pvT = await txt(p, '#sfPv');
    check('PV-01/02: the pane slides in with the file, the document, "still to check", Previous, Next, the shortcuts and the actions', !!(await p.$('#sfPvS')) && /still to check/.test(pvT) && /Previous/.test(pvT) && /Next to check/.test(pvT) && /Accept/.test(pvT) && /Query/.test(pvT) && /Esc/.test(pvT), pvT.slice(0, 200));
    check('PV-03: a PDF loads from the protected address in the page', /\?view=1$/.test(await p.$eval('#sfPv iframe', f => f.getAttribute('src')).catch(() => '')));
    check('AC-03: focus moves into the pane', await p.evaluate(() => document.getElementById('sfPv').contains(document.activeElement)));
    await sleep(450);
    const h1 = await txt(p, '#sfPvH');
    const left1 = await txt(p, '#sfPvN');
    await p.keyboard.press('a');
    await until(async () => (await txt(p, '#sfPvH')) !== h1);
    const left2 = await txt(p, '#sfPvN');
    check('PV-12/PV-05: A accepts and moves to the next file In review, the count drops', (await txt(p, '#sfPvH')) !== h1 && parseInt(left2, 10) === parseInt(left1, 10) - 1, left1 + ' → ' + left2);
    const h2 = await txt(p, '#sfPvH');
    await p.keyboard.press('ArrowRight'); await sleep(250);
    check('PV-14: → goes to the next file to check', (await txt(p, '#sfPvH')) !== h2);
    await p.keyboard.press('ArrowLeft'); await sleep(450);
    check('PV-14: ← goes back', (await txt(p, '#sfPvH')) === h2, await txt(p, '#sfPvH'));
    await p.keyboard.press('q');
    await until(async () => p.$eval('#sfQ', d => d.open).catch(() => false));
    check('PV-13: Q opens the query dialog', await p.$eval('#sfQ', d => d.open));
    const qT = await txt(p, '#sfQ');
    check('QY-01: "Query · <document>", six reasons, the first chosen, its text in the box', /^Query · /.test(qT) && (await p.$$('#sfQ input[name="sfqr"]')).length === 6 && (await p.$eval('#sfQ input[name="sfqr"]:checked', i => i.value)) === 'unreadable' && /clear scan of the full page/.test(await p.$eval('#sfQm', t => t.value)));
    await p.check('#sfQ input[value="expired"]');
    check('QY-02: another reason replaces the text', /has expired/.test(await p.$eval('#sfQm', t => t.value)));
    await p.check('#sfQ input[value="other"]');
    check('QY-02: Something else empties the box', (await p.$eval('#sfQm', t => t.value)) === '');
    const before = await txt(p, '#sfPvH');
    await p.click('#sfQm'); await p.keyboard.type('a quality scan');
    check('PV-15: typing in the box types, nothing is accepted', (await p.$eval('#sfQm', t => t.value)) === 'a quality scan' && (await txt(p, '#sfPvH')) === before);
    await p.fill('#sfQm', '');
    await p.click('#sfQs');
    check('QY-06: Something else with an empty message — "Say what is wrong", the dialog stays', /Say what is wrong/.test(await txt(p, '#sfQe')) && await p.$eval('#sfQ', d => d.open));
    check('QY-08: the box stops at 500 characters', (await p.$eval('#sfQm', t => t.maxLength)) === 500);
    await p.keyboard.press('Escape');
    check('QY-09: Esc closes the dialog, the pane stays', !(await p.$eval('#sfQ', d => d.open)) && !!(await p.$('#sfPv')));
    await p.click('#sfPv [data-pv="query"]');
    await until(async () => p.$eval('#sfQ', d => d.open).catch(() => false));
    await p.check('#sfQ input[value="wrong"]');
    const qFile = await txt(p, '#sfPvH');
    await p.click('#sfQs');
    await until(async () => /Queried/.test(await txt(p, '#sfPvA')));
    check('QY-11: after sending, the pane stays on the file and shows Queried with the reason', (await txt(p, '#sfPvH')) === qFile && /Queried · Wrong document uploaded/.test(await txt(p, '#sfPvA')));
    await p.keyboard.press('Escape');
    check('PV-11: Esc closes the pane', !(await p.$('#sfPv')));
    const st0 = await txt(p, '#sfdSum');
    await p.keyboard.press('a'); await p.keyboard.press('ArrowRight'); await sleep(400);
    check('PV-16: with the pane closed, A and the arrows do nothing', (await txt(p, '#sfdSum')) === st0 && !(await p.$('#sfPv')));
    /* PV-04: a Word file shows "Download to view" (staff upload of a .docx in Other documents). */
    await upload('k', '/api/staff/student/' + id('S02') + '/document/other/file', {}, 'letter.docx', Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(400, 1)]));
    await p.reload({ waitUntil: 'domcontentloaded' }); await until(() => p.$('#sfJr .sf-card')); await sleep(500);
    await p.click('#sfdF [data-f="all"]');
    const docx = await p.$('.sfd-row[data-dockey="other"] [data-sfa="view"]');
    if (docx) {
      await docx.click(); await until(() => p.$('#sfPv'));
      check('PV-04: a file the browser cannot show gets "Download to view"', /Download to view/.test(await txt(p, '#sfPvB')));
      await p.click('#sfPvS', { position: { x: 30, y: 300 } });
      check('PV-11: a click on the dimmed page closes it', !(await p.$('#sfPv')));
    } else check('PV-04: a file the browser cannot show gets "Download to view"', false, 'no other-documents row');

    /* a held key accepts one file, not a run of them */
    let c0 = (await S02()).docs.filter(d => d.current && d.status === 'ok').length;
    await p.click('#sfRoot [data-sfa="next"]'); await until(() => p.$('#sfPv')); await sleep(450);
    await p.keyboard.down('a'); await sleep(60); await p.keyboard.down('a'); await sleep(60); await p.keyboard.down('a'); await p.keyboard.up('a');
    await sleep(1500);
    let c1 = (await S02()).docs.filter(d => d.current && d.status === 'ok').length;
    check('PV-12: holding A accepts one file, not several', c1 === c0 + 1, c0 + ' → ' + c1);
    /* focus comes back after a query sent from the list */
    await p.keyboard.press('Escape');
    await p.click('#sfdF [data-f="check"]');
    const qb = await p.$('#sfdList [data-sfa="query"]');
    const qfid = qb ? await qb.getAttribute('data-fid') : '';
    if (qb) { await qb.click(); await until(async () => p.$eval('#sfQ', d => d.open).catch(() => false)); await p.click('#sfQs'); await until(async () => !(await p.$eval('#sfQ', d => d.open))); await sleep(300); }
    check('AC-03: after Send query, focus goes back to the file it was about', await p.evaluate(f => { const a = document.activeElement; return !!a && a !== document.body && (a.dataset.fid === f || a.id === 'sfh-docs'); }, qfid));
    /* ?doc= opens the row even when filtered out or in a closed group */
    const dp = await kc.newPage();
    await dp.goto(BASE + '/counsellor?student=' + id('S02') + '&tab=file&doc=visa-offer', { waitUntil: 'domcontentloaded' });
    check('patch 288 deep link: …&doc=<key> opens its group, filter and row', await until(() => dp.$('#sfdList .sfd-row.flash[data-dockey="visa-offer"]'), 8000));
    await dp.close();

    /* status follows the documents: query one, accept the rest */
    F = await S02();
    const waiting = F.docs.filter(d => d.current && d.status === 'wait' && ['passport','x','xii','degree','consol','english','lor','work','certs','photo','other'].includes(d.key));
    for (const d of waiting) await VD(id('S02'), d, { status: 'ok' });
    await p.reload({ waitUntil: 'domcontentloaded' }); await until(() => p.$('#sfJr .sf-card')); await sleep(800);
    check('SS-08: one queried, the rest accepted — Re-upload asked', /Re-upload asked/.test(await txt(p, '#sfBar')), await txt(p, '#sfBar'));
    pend = await txt(p, '#sfPend');
    check('PJ-08: "Pending from student" — Re-upload asked on <n> document', /Pending from student/.test(pend) && /Re-upload asked on \d+ documents?/.test(pend) && !(await p.$('#sfPend .gold')), pend);
    const rowLine = await txt(p, '#caseList [aria-current="true"] .sf-rowst');
    check('SL-04: the open row in the list reads "<status> · Stage 2"', /Re-upload asked · Stage 2/.test(rowLine), rowLine);
    check('NV-06: the Documents badge reads "<n> needed" once nothing is In review', /\d+ needed/.test(await txt(p, '[data-sflb="docs"]')), await txt(p, '[data-sflb="docs"]'));

    /* the override and back to automatic */
    await p.click('#sfBar [data-s7status]'); await until(() => p.$('.s7menu'));
    await p.click('.s7menu li:has-text("Waiting on student")');
    await until(async () => p.$eval('#s7Dlg', d => d.open).catch(() => false));
    await p.fill('#s7f_reason', 'QA override'); await p.click('#s7Dlg .go');
    await until(async () => /Override by/.test(await txt(p, '#sfBar')));
    check('SS-11: an override shows "Override by <name> · today"', new RegExp('Override by Kavya[^·]*· ' + new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })).test(await txt(p, '#sfBar')), await txt(p, '#sfBar'));
    await p.click('#sfBar [data-s7status]'); await until(() => p.$('.s7menu'));
    check('SS-11: the menu gains "Back to automatic"', /Back to automatic/.test(await txt(p, '.s7menu')));
    await p.click('.s7menu li:has-text("Back to automatic")');
    await until(async () => /Automatic · from document checks/.test(await txt(p, '#sfBar')));
    check('SS-12: back to automatic — Re-upload asked again', /Re-upload asked/.test(await txt(p, '#sfBar')) && /Automatic · from document checks/.test(await txt(p, '#sfBar')));
    await p.close();

    /* S-03: all verified → Move to Shortlisting */
    p = await open(kc, id('S03'), 'file');
    pend = await txt(p, '#sfPend');
    check('SS-10/PJ-09: "All verified. This ends Profile & documents — move the student to Shortlisting when ready."', /All verified\. This ends Profile & documents — move the student to Shortlisting when ready\./.test(pend) && /Move to Shortlisting/.test(pend), pend);
    check('DL-06: nothing to check — the All filter', (await p.$eval('#sfdF [aria-pressed="true"]', b => b.dataset.f)) === 'all');
    await p.click('#sfPend [data-do="move"]');
    await until(async () => /Shortlisting/.test(await txt(p, '#sfBar')));
    check('PJ-10: the stage becomes Shortlisting; stepper and journey follow', /Stage\s*3 of 7/.test(await txt(p, '#sfBar')) && (await p.$$eval('#sfStep li', ls => ls[2].className)).includes('cur') && /Now/.test(await txt(p, '#sfJr [data-card="shortlist"]')));
    check('SS-04: the message "Stage changed · Shortlisting (undo in Activity)"', /Stage changed · Shortlisting \(undo in Activity\)/.test(await txt(p, '#sfToast')), await txt(p, '#sfToast'));
    check('PJ: Shortlisting with nothing listed — "Shortlist to build…"', /Shortlist to build/.test(await txt(p, '#sfPend')));
    await p.reload({ waitUntil: 'domcontentloaded' }); await until(() => p.$('#sfJr .sf-card')); await sleep(500);
    check('SS-05: after a reload it is still Shortlisting', /Shortlisting/.test(await txt(p, '#sfBar')));
    const B2 = (await req('k', 'GET', '/api/staff/students/board')).body.students.find(x => x.id === id('S03'));
    check('SS-05: the Students list shows the same', B2 && B2.stage7.stageKey === 'shortlist');
    const acts = (await req('k', 'GET', '/api/staff/student/' + id('S03') + '/stage')).body.activity || [];
    check('SS-16: one Activity entry for the change, with who', acts.length >= 1 && /Kavya/.test(acts[0].by || ''), J(acts[0] || {}).slice(0, 160));
    await p.close();

    /* S-01: onboarding */
    p = await open(kc, id('S01'));
    pend = await txt(p, '#sfPend');
    check('PJ-01: gold, Pending from counsellor, the welcome-call sentence, Open tasks', /Pending from counsellor/.test(pend) && /Welcome call to make/.test(pend) && /Open tasks/.test(pend) && !!(await p.$('#sfPend .gold')), pend);
    check('NV: a file opened with no tab lands on Their file', (await p.$eval('#sfDeck .tab[aria-selected="true"]', t => t.dataset.t)) === 'file');
    check('HD-10: "No package", nothing reads undefined or null', /No package/.test(await txt(p, '.sf-band')) && !/undefined|null/.test(await txt(p, '#sfRoot')));
    check('NV-04: a new file with one task in hand shows an amber "1 to do"', /1 to do/.test(await txt(p, '#sfDeck .tab[data-t="tasks"]')) && !!(await p.$('#sfDeck .tab[data-t="tasks"] .amb')), await txt(p, '#sfDeck .tab[data-t="tasks"]'));
    check('DL-07: S-01 — the strengthen and visa groups start collapsed', (await p.$eval('[data-g="str"].sfd-gh', b => b.getAttribute('aria-expanded'))) === 'false' && (await p.$eval('[data-g="visa"].sfd-gh', b => b.getAttribute('aria-expanded'))) === 'false');
    await p.click('[data-g="req"].sfd-gh');
    check('DL-08: a group header closes its group', (await p.$eval('[data-g="req"].sfd-gh', b => b.getAttribute('aria-expanded'))) === 'false');
    await p.click('[data-g="req"].sfd-gh');
    const om = await txt(p, '#sfs-money');
    check('OM-04: "0 on the file · no invoice raised", Raise an invoice, the form closed, "No invoice raised yet."', /0 on the file · no invoice raised/.test(om) && /Raise an invoice/.test(om) && /No invoice raised yet/.test(om) && (await p.$eval('#invForm', f => f.hidden).catch(() => true)), om.slice(0, 160));
    check('OM-01: "0 on the list", the three buttons, the empty sentence', /0 on the list/.test(await txt(p, '#sfs-unis')) && /Find what fits/.test(await txt(p, '#sfs-unis')) && /Nothing on their list yet/.test(await txt(p, '#sfs-unis')));
    check('OM-11: "0 drafts" and the empty sentence', /0 drafts/.test(await txt(p, '#sfs-drafts')) && /They have not written one yet/.test(await txt(p, '#sfs-drafts')));
    await p.click('#invToggle');
    check('OM-05: Raise an invoice opens the form with the cursor in "What it is for"', !(await p.$eval('#invForm', f => f.hidden)) && (await p.evaluate(() => document.activeElement && document.activeElement.id)) === 'invLText');
    await p.click('#invForm [data-invgo=""]');
    check('OM-06: Raise with both empty — "What it is for, and the amount"', /What it is for, and the amount/.test(await txt(p, '#sfToast')));
    await p.fill('#invLText', 'QA package'); await p.fill('#invLAmt', '-5');
    await p.click('#invForm [data-invgo=""]');
    check('OM-08: a negative amount is refused', /not an amount/.test(await txt(p, '#sfToast')));
    await p.fill('#invLAmt', '25000');
    await p.click('#invForm [data-invgo=""]'); await sleep(150);
    await p.click('#invForm [data-invgo=""]');
    await until(async () => /1 invoice raised/.test(await txt(p, '#sfc-money')));
    check('OM-07: the invoice is raised; the header reads "1 invoice raised"; the form closes', /1 invoice raised/.test(await txt(p, '#sfc-money')) && (await p.$eval('#invForm', f => f.hidden)) && /QA package/.test(await txt(p, '#invBox')) && /Kavya/.test(await txt(p, '#invBox')), await txt(p, '#invBox'));
    await p.click('#invToggle'); await p.click('#invToggle');
    check('OM-05: a second click closes the form', await p.$eval('#invForm', f => f.hidden));
    await p.click('#sfPend [data-do="tasks"]');
    check('PJ-02: Open tasks opens the Tasks tab', (await p.$eval('#sfDeck .tab[aria-selected="true"]', t => t.dataset.t)) === 'tasks' && /tab=tasks/.test(p.url()));
    await p.close();
    p = await open(kc, id('S01'), 'tasks');
    check('NV-03: tab=tasks in the address opens on Tasks', (await p.$eval('#sfDeck .tab[aria-selected="true"]', t => t.dataset.t)) === 'tasks');
    await p.close();

    /* S-04 offers, S-05 visa */
    p = await open(kc, id('S04'));
    check('PJ-15: at Offers the Applications card is Now', /Now/.test(await txt(p, '#sfJr [data-card="applications"]')));
    check('DL-07: at Offers the visa group starts open', (await p.$eval('[data-g="visa"].sfd-gh', b => b.getAttribute('aria-expanded'))) === 'true');
    check('OM-02 / NV-05: Universities counts the list in the header and the link', /2 on the list/.test(await txt(p, '#sfs-unis')) && /2/.test(await txt(p, '[data-sflb="unis"]')));
    await p.close();
    p = await open(kc, id('S05'));
    pend = await txt(p, '#sfPend');
    check('PJ: Visa — "Visa documents to gather." with how many are verified', /Visa documents to gather\. 0 of 6 required visa documents verified/.test(pend), pend);
    await p.close();

    /* permissions in the browser */
    const rc = await ctxOf('k', 1440);
    const r6 = await req('k', 'GET', '/api/staff/student/' + id('S06'));
    if (r6.status === 200) {
      p = await open(rc, id('S06'));
      check('PM-04: view only — stage and status as plain text, no document buttons', !(await p.$('#sfBar [data-s7stage]')) && !!(await p.$('#sfBar .sf-dd.ro')) && !(await p.$('#sfdList [data-sfa="accept"]')) && !(await p.$('#sfdList [data-sfa="upload"]')));
      await p.close();
    } else check('PM-03: Kavya cannot open Ravi’s student, as on the old page', r6.status === 403);
    const ac = await ctxOf('a', 1440);
    p = await open(ac, id('S06'));
    check('PM-01: the admin sees the stage menu and the Accept buttons', !!(await p.$('#sfBar [data-s7stage]')) && !!(await p.$('#sfdList [data-sfa="accept"]')));
    await p.click('#sfAcct');
    const acctT = await txt(p, '#sfAcctM');
    check('HD-05: Account holds Send sign-in link and Reset password, nothing else', /Send sign-in link/.test(acctT) && /Reset password/.test(acctT) && (await p.$$('#sfAcctM button')).length === 2);
    await p.click('h3:has-text("Profile")');
    check('HD-05: it closes on a click outside', await p.$eval('#sfAcctM', m => m.hidden));
    await p.close();

    /* the list rail */
    p = await open(kc, id('S02'));
    await p.click('#sfListT');
    check('SL-05: the collapse control shrinks the list to a rail', await p.$eval('.p-cols.aside', e => e.classList.contains('sf-rail')));
    await p.reload({ waitUntil: 'domcontentloaded' }); await until(() => p.$('#sfJr .sf-card'));
    check('SL-06: still a rail after a reload', await p.$eval('.p-cols.aside', e => e.classList.contains('sf-rail')));
    await p.click('#sfListT');
    check('SL-05: and opens again', !(await p.$eval('.p-cols.aside', e => e.classList.contains('sf-rail'))));
    await p.close();
    const narrow = await ctxOf('k', 1050);
    p = await open(narrow, id('S02'));
    check('SL-07: below 1100 px the list starts as a rail, never missing', await p.$eval('.p-cols.aside', e => e.classList.contains('sf-rail')) && !!(await p.$('#sfListT')));
    check('RS-02: no sideways scrolling of the page', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), await p.evaluate(() => document.documentElement.scrollWidth + ' > ' + innerWidth));
    await p.close();

    /* file names as text */
    await upload('S02', '/api/documents', { key: 'certs' }, '<b>bold</b>.pdf', pdf('xss'));
    p = await open(kc, id('S02'));
    await p.click('#sfdF [data-f="all"]');
    check('UP-11: a file name with markup shows as typed, as plain text', (await p.$$eval('.sfd-fn', ns => ns.some(n => n.textContent === '<b>bold</b>.pdf'))) && !(await p.$('.sfd-fn b')));
    check('SC-01: the query message with markup is plain text on the staff page', !(await p.$('.sfd-q img')));
    await p.close();

    check('no script errors on the page', !errs.length, errs.slice(0, 3).join(' | '));
  } catch (e) {
    bad.push('the test itself threw: ' + (e && e.stack || e));
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  ok.forEach(n => console.log('  ok   ' + n));
  bad.forEach(n => console.log('  FAIL ' + n));
  console.log('\nstudentfiletest: ' + ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
