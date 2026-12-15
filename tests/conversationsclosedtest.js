/**
 * Patch 363: Conversations hides closed students by default.
 *
 * Follows "Conversations — closed students: test cases" (15 Dec 2026),
 * CV-01 … CV-10, with QA students only: Q-1 open, Q-2 left, Q-3 completed,
 * all on QA Counsellor A. A left account cannot sign in (Patch 164), so
 * Q-2's message arrives the way it can — on its thread (as a WhatsApp or
 * website chat reply does); Q-3 (completed) writes from their own login.
 *
 *   node tests/conversationsclosedtest.js        (its own server on 8363)
 */
const { chromium, devices } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8363);
const BASE = 'http://localhost:' + PORT;
const DIR = '/tmp/db-convclosed-' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note == null ? '' : ' — ' + String(note).slice(0, 300)));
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
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

(async () => {
  fs.rmSync(DIR, { recursive: true, force: true }); fs.mkdirSync(DIR, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DIR, FX_AUTO: 'off', GEO_AUTO: 'off', GUARD: 'off' }) });
  let browser = null;
  const D = () => new DatabaseSync(path.join(DIR, 'glovels.db'));
  try {
    for (let i = 0; i < 90; i++) { await sleep(400); try { if ((await req('x', 'GET', '/api/health')).status === 200) break; } catch (e) { /* up soon */ } }
    await req('ad', 'POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    const S = Date.now().toString(36), PW = 'pw-cv-' + S + '-x', made = {};
    let n = 0;
    for (const [tag, name] of [['CA', 'QA Counsellor A'], ['Q1', 'Q-1 QA Student'], ['Q2', 'Q-2 QA Student'], ['Q3', 'Q-3 QA Student']]) {
      const email = 'cv' + tag.toLowerCase() + S + '@example.com';
      await req(tag, 'POST', '/api/auth/signup', { name, email, phone: '95' + String(10 + n++) + String(Date.now()).slice(-6), password: PW, terms: true });
      const d = D(); const row = d.prepare('SELECT id FROM students WHERE email = ?').get(email);
      if (tag === 'CA') d.prepare("UPDATE students SET role = 'counsellor' WHERE id = ?").run(row.id);
      d.close();
      made[tag] = { id: Number(row.id), email, name };
    }
    const id = t => made[t].id;
    await req('CA', 'POST', '/api/auth/login', { email: made.CA.email, password: PW });
    for (const t of ['Q1', 'Q2', 'Q3']) await req('ad', 'PUT', '/api/staff/student/' + id(t) + '/counsellor', { counsellorId: id('CA') });
    /* Everybody has something pending (no documents), and a message. */
    /* An unanswered question from 10 days ago on each: the bell's "waiting for a reply". */
    { const d = D(); const old = new Date(Date.now() - 10 * 864e5).toISOString();
      for (const t of ['Q1', 'Q2', 'Q3']) d.prepare("INSERT INTO messages (student_id, sender, body, file, author, created_at) VALUES (?, 'me', ?, '', '', ?)").run(id(t), 'Hello from ' + t, old);
      d.close(); }
    /* Close Q-2 (left, 7 Dec) and Q-3 (completed, 13 Dec). */
    let r = await req('ad', 'PUT', '/api/staff/student/' + id('Q2') + '/status', { status: 'left', note: 'Went elsewhere' });
    check('setup: Q-2 closed as left', r.status === 200, JSON.stringify(r.body));
    r = await req('ad', 'PUT', '/api/staff/student/' + id('Q3') + '/status', { status: 'completed', note: 'Enrolled' });
    check('setup: Q-3 closed as completed', r.status === 200);
    { const d = D(); d.prepare('UPDATE students SET closed_at = ? WHERE id = ?').run('2026-12-07T10:00:00.000Z', id('Q2'));
      d.prepare('UPDATE students SET closed_at = ? WHERE id = ?').run('2026-12-13T10:00:00.000Z', id('Q3')); d.close(); }
    const outbox = () => { try { return fs.readdirSync(path.join(DIR, 'outbox')); } catch (e) { return []; } };

    /* -------------------------------------------- CV-08: counts and alerts */
    let al = (await req('ad', 'GET', '/api/staff/alerts')).body;
    if (process.env.DBG) console.log('DBG', JSON.stringify(Object.keys(al)), JSON.stringify((al.alerts || []).filter(a => /Q-/.test(a.title)).map(a => [a.kind, a.title, a.subject])).slice(0, 800), (al.alerts || []).length);
    const aboutClosed = (al.alerts || []).filter(a => (a.subject && [id('Q2'), id('Q3')].includes(Number(a.subject.studentId))) || /Q-[23] QA Student/.test(a.title + ' ' + (a.detail || '')));
    const aboutOpen = (al.alerts || []).filter(a => a.subject && Number(a.subject.studentId) === id('Q1'));
    check('CV-08: the bell has nothing about Q-2 or Q-3 (it still has Q-1’s)', aboutClosed.length === 0 && aboutOpen.length > 0, JSON.stringify(aboutClosed.map(a => a.title)));
    const cmd = JSON.stringify((await req('ad', 'GET', '/api/staff/command')).body);
    check('CV-08: the Command centre counts nothing from Q-2 or Q-3', !cmd.includes('Q-2 QA Student') && !cmd.includes('Q-3 QA Student'), (cmd.match(/.{80}Q-[23] QA Student.{40}/g) || []).join(' || '));
    const tl = (await req('ad', 'GET', '/api/staff/tasks')).body;
    const tRows = (tl.tasks || tl.rows || []);
    check('CV-08 (review): the task list has nothing from Q-2 or Q-3', !tRows.some(t => [id('Q2'), id('Q3')].includes(Number(t.studentId || t.student_id))), JSON.stringify(Object.keys(tl)));
    const tasksQ2 = (await req('ad', 'GET', '/api/staff/student/' + id('Q2'))).body;
    check('7: a closed file’s stage and status are read-only (canEdit false)', tasksQ2.stage7 && tasksQ2.stage7.canEdit === false && tasksQ2.stage7.closed === true, JSON.stringify(tasksQ2.stage7 && tasksQ2.stage7.canEdit));
    r = await req('ad', 'PUT', '/api/staff/student/' + id('Q2') + '/stage', { to: 'writing', reason: 'test' });
    check('7: …and the server refuses a stage change on it', r.status === 409 || r.status === 404 || r.status === 403, r.status + ' ' + JSON.stringify(r.body).slice(0, 120));

    /* -------------------------------------------- the screens */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const errors = [];
    const pageFor = async who => {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await ctx.route(/fonts\.(googleapis|gstatic)/, rr => rr.fulfill({ status: 200, body: '' }));
      await ctx.addCookies(jar[who].split('; ').map(kv => { const i = kv.indexOf('='); return { name: kv.slice(0, i), value: kv.slice(i + 1), url: BASE }; }));
      const p = await ctx.newPage();
      p.on('pageerror', e => errors.push(who + ': ' + e.message));
      p.on('dialog', d => d.accept().catch(() => {}));
      return p;
    };
    const text = (p, sel) => p.$eval(sel, e => e.innerText.replace(/\s+/g, ' ').trim()).catch(() => '');
    const rowOf = t => '#caseList [data-open="' + id(t) + '"]';
    const pc = await pageFor('CA');
    const openConv = async () => { await pc.goto(BASE + '/counsellor.html'); await until(() => pc.$(rowOf('Q1')), 15000); await sleep(400); };
    await pc.evaluate(() => { try { localStorage.clear(); } catch (e) {} }).catch(() => {});
    await openConv();
    /* CV-01 */
    check('CV-01: Q-1 listed; Q-2 and Q-3 not; the count is the open files only (1)', !!(await pc.$(rowOf('Q1'))) && !(await pc.$(rowOf('Q2'))) && !(await pc.$(rowOf('Q3'))) && /^1\b/.test(await text(pc, '#caseCount')), await text(pc, '#caseCount'));
    /* CV-02 */
    await pc.fill('#findStudent', 'Q-2');
    await until(() => pc.$(rowOf('Q2')));
    check('CV-02: searching "Q-2" finds them, with a grey "Left" tag', /Left/.test(await text(pc, rowOf('Q2') + ' .cv-closed')), await text(pc, rowOf('Q2')));
    await pc.fill('#findStudent', '');
    await until(async () => !(await pc.$(rowOf('Q2'))));
    /* CV-03 */
    const foot = await text(pc, '#caseClosed');
    check('CV-03: the foot of the list says "Show closed (2)"', foot === 'Show closed (2)', foot);
    await pc.click('#caseClosedBtn');
    await until(() => pc.$(rowOf('Q3')));
    check('CV-03: Q-2 and Q-3 appear, tagged; the link reads "Hide closed"', /Left/.test(await text(pc, rowOf('Q2'))) && /Completed/.test(await text(pc, rowOf('Q3'))) && (await text(pc, '#caseClosed')) === 'Hide closed');
    /* CV-05 */
    const r2 = await text(pc, rowOf('Q2'));
    check('CV-05: Q-2’s row reads "Left · 7 Dec", no status or stage', /Left · 7 Dec/.test(r2) && !/Stage \d/.test(r2), r2);
    check('CV-05: Q-3’s row reads "Completed · 13 Dec"', /Completed · 13 Dec/.test(await text(pc, rowOf('Q3'))));
    if (process.env.SHOTS) await pc.screenshot({ path: process.env.SHOTS + '/cv-03-show-closed.png' });
    await openConv();
    check('CV-03: reloaded — the choice is remembered', !!(await pc.$(rowOf('Q2'))) && (await text(pc, '#caseClosed')) === 'Hide closed');
    await pc.click('#caseClosedBtn');
    await until(async () => !(await pc.$(rowOf('Q2'))));
    /* CV-04 / CV-10: Q-2 writes (on its thread), Q-3 writes from its login */
    const mails0 = outbox();
    { const d = D(); d.prepare("INSERT INTO messages (student_id, sender, body, file, author, created_at) VALUES (?, 'me', ?, '', '', ?)").run(id('Q2'), 'Can I come back?', new Date().toISOString()); d.close(); }
    r = await req('Q3', 'POST', '/api/messages', { body: 'One more question' });
    check('CV-10: Q-3 (completed) can still write', r.status === 200, r.status);
    await sleep(800);
    const mails1 = outbox().filter(f => !mails0.includes(f));
    check('CV-10: no email, push or WhatsApp to the counsellor for a closed file’s message', !mails1.some(f => f.includes(made.CA.email.replace(/[^a-z0-9@._-]/gi, '_'))), mails1.join(','));
    al = (await req('CA', 'GET', '/api/staff/alerts')).body;
    check('CV-10: no alert for the counsellor about them', !(al.alerts || []).some(a => a.subject && [id('Q2'), id('Q3')].includes(Number(a.subject.studentId))), JSON.stringify((al.alerts || []).map(a => a.title)).slice(0, 200));
    /* …an open file's message does tell them (unchanged) */
    await openConv();
    check('CV-04: with closed hidden, Q-2 and Q-3 come back with their tag and the unread mark', !!(await pc.$(rowOf('Q2'))) && /Left/.test(await text(pc, rowOf('Q2'))) && /\b1\b/.test(await text(pc, rowOf('Q2'))) && !!(await pc.$(rowOf('Q3'))), await text(pc, rowOf('Q2')));
    check('CV-04: the count stays the open files only', /^1\b/.test(await text(pc, '#caseCount')), await text(pc, '#caseCount'));
    /* CV-06: open Q-2's file */
    await pc.click(rowOf('Q2'));
    await until(async () => /File closed/.test(await text(pc, '#sfPend')), 15000);
    const pend = await text(pc, '#sfPend');
    check('CV-06: the pending line reads "File closed · Left on 7 Dec"; no Pending from, no document list', /^File closed · Left on 7 Dec/.test(pend) && !/Pending from/.test(pend) && !/Passport|missing|upload/i.test(pend), pend);
    const st7 = await pc.$$eval('#sfStage select, #sfStage button[aria-haspopup], .s7c select, [data-s7] select', xs => xs.filter(x => !x.disabled).length).catch(() => -1);
    check('CV-06: stage and status are read-only (no live control)', st7 === 0 || st7 === -1, st7);
    check('CV-06: it says why — "View only — the file is closed"; no card says "Now"', /View only — the file is closed/.test(await text(pc, '#pane')) && !(await pc.$('.sf-card.now')), (await text(pc, '.sf-ro')));
    if (process.env.SHOTS) await pc.screenshot({ path: process.env.SHOTS + '/cv-06-closed-file.png' });
    r = await req('CA', 'POST', '/api/staff/student/' + id('Q2') + '/message', { body: 'Of course — let’s talk.' });
    const r3 = await req('CA', 'POST', '/api/staff/student/' + id('Q2') + '/comments', { text: 'Wants to come back' });
    check('CV-06: Conversation and Comments still work on the closed file', r.status === 200 && r3.status === 200, r.status + '/' + r3.status + ' ' + JSON.stringify(r3.body).slice(0, 100));
    await openConv();
    check('CV-04: once read, Q-2 drops out again at the next load', !(await pc.$(rowOf('Q2'))));
    /* CV-07: reopen */
    r = await req('ad', 'PUT', '/api/staff/student/' + id('Q2') + '/status', { status: 'active' });
    await openConv();
    check('CV-07: reopened — Q-2 is back in the default list, no tag', !!(await pc.$(rowOf('Q2'))) && !(await pc.$(rowOf('Q2') + ' .cv-closed')));
    await pc.click(rowOf('Q2'));
    await until(async () => /Pending from/.test(await text(pc, '#sfPend')), 15000);
    check('CV-07: the pending line is back ("Pending from …")', /Pending from/.test(await text(pc, '#sfPend')), await text(pc, '#sfPend'));
    const st7b = (await req('ad', 'GET', '/api/staff/student/' + id('Q2'))).body.stage7;
    check('CV-07: stage and status editable again', st7b && st7b.canEdit === true);
    { const d = D(); d.prepare("INSERT INTO messages (student_id, sender, body, file, author, created_at) VALUES (?, 'me', ?, '', '', ?)").run(id('Q2'), 'Are you there?', new Date(Date.now() - 2 * 864e5).toISOString()); d.close(); }
    al = (await req('ad', 'GET', '/api/staff/alerts')).body;
    check('CV-07: …and its alerts come back', (al.alerts || []).some(a => a.subject && Number(a.subject.studentId) === id('Q2')));
    /* CV-09: close Q-1 while the list is open (as the admin, on the file) */
    const pa = await pageFor('ad');
    await pa.goto(BASE + '/counsellor.html?student=' + id('Q1'));
    await until(() => pa.$('#fileState'), 15000);
    await until(() => pa.$('#caseList [data-open="' + id('Q1') + '"]'), 10000);
    await pa.selectOption('#fileState', 'left');
    await until(async () => !(await pa.$('#caseList [data-open="' + id('Q1') + '"]')), 8000);
    check('CV-09: closing Q-1 as Left takes it out of the list at once', !(await pa.$('#caseList [data-open="' + id('Q1') + '"]')));
    await until(async () => /File closed/.test(await text(pa, '#sfPend')), 8000);
    check('CV-09: its file now reads "File closed · Left on …"', /^File closed · Left on /.test(await text(pa, '#sfPend')), await text(pa, '#sfPend'));
    /* On a phone: the list, its tags and "Show closed" fit. */
    {
      const ctx = await browser.newContext(devices['iPhone 13']);
      await ctx.addCookies(jar.CA.split('; ').map(kv => { const i = kv.indexOf('='); return { name: kv.slice(0, i), value: kv.slice(i + 1), url: BASE }; }));
      const pp = await ctx.newPage();
      pp.on('pageerror', e => errors.push('phone: ' + e.message));
      await pp.goto(BASE + '/counsellor.html');
      await until(() => pp.$('#caseClosedBtn'), 15000);
      const m = await pp.evaluate(() => ({ sw: document.documentElement.scrollWidth, vw: Math.min(innerWidth, screen.width), foot: (document.getElementById('caseClosedBtn') || {}).textContent || '' }));
      check('phone (390px): Conversations fits and shows "' + m.foot + '"', m.sw <= m.vw + 1 && /closed/i.test(m.foot), JSON.stringify(m));
      if (process.env.SHOTS) await pp.screenshot({ path: process.env.SHOTS + '/cv-phone.png' });
      await ctx.close();
    }
    check('no page errors', errors.length === 0, errors.join(' | '));
  } catch (e) {
    check('crashed', false, e.stack);
  } finally {
    if (browser) await browser.close();
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  for (const b of bad) console.log('FAIL ' + b);
  console.log(ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
