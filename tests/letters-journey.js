/* One student's letters, start to finish, through the screens as each person
   sees them — the way the office will use it on the live site:
   1. the counsellor adds a university → the SOP, LOR and CV appear;
   2. the counsellor (writer) opens My writing, uploads the SOP and sends it;
   3. the reviewer opens Reviews, sees the checks, sends it back with a note;
   4. the writer sees the note, uploads v2, sends again;
   5. the reviewer approves with the A key;
   6. the student sees the card on their home page and reads it, and gets one email;
   7. the counsellor records "the student approved, by phone" → Final, filed in Documents.
   Screenshots in $LC_SHOTS (default /tmp/journey). Run from tests/letterstest.js. */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
module.exports = async function journey(T, getBrowser, setBrowser) {
  const { check, id, D, BASE, req, made, PW } = T;
  const SHOTS = process.env.LC_SHOTS || '/tmp/journey';
  fs.mkdirSync(SHOTS, { recursive: true });
  const FX = n => path.join(__dirname, 'fixtures', 'letters', n);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(150); } return false; };
  const browser = getBrowser() || await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  setBrowser(browser);
  const errors = [];
  const pageFor = async who => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.route(/fonts\.(googleapis|gstatic)/, rr => rr.fulfill({ status: 200, body: '' }));
    await ctx.addCookies(T.cookie(who).split('; ').filter(Boolean).map(kv => { const i = kv.indexOf('='); return { name: kv.slice(0, i), value: kv.slice(i + 1), url: BASE }; }));
    const p = await ctx.newPage();
    p.on('pageerror', e => errors.push(who + ': ' + e.message));
    p.on('dialog', d => { errors.push(who + ' dialog: ' + d.message()); d.dismiss(); });
    return p;
  };
  const text = (p, sel) => p.$eval(sel, e => e.innerText.replace(/\s+/g, ' ').trim()).catch(() => '');
  const shot = (p, n) => p.screenshot({ path: path.join(SHOTS, n + '.png') });
  const outbox = () => { try { return fs.readdirSync(path.join(T.DIR, 'outbox')); } catch (e) { return []; } };

  /* A new student, Shortlisting stage, with a profile; the counsellor is QA Counsellor A, the default reviewer QA Reviewer C. */
  const SJ = 'SJ';
  const email = 'lcjourney' + Date.now().toString(36) + '@example.com';
  await req(SJ, 'POST', '/api/auth/signup', { name: 'Ananya Rao', email, phone: '9988' + String(Date.now()).slice(-6), password: PW, terms: true }, { 'x-forwarded-for': '203.0.113.99' });
  const d0 = D(); const sid = Number(d0.prepare('SELECT id FROM students WHERE email = ?').get(email).id); d0.close();
  made[SJ] = { id: sid, email, name: 'Ananya Rao' };
  await req('a', 'PUT', '/api/staff/student/' + sid + '/counsellor', { counsellorId: id('CA') });
  await req('a', 'PUT', '/api/staff/student/' + sid + '/profile', { profile: { d_course: 'B.E. Mechanical', d_uni: 'QA College', d_start: '2021', d_pass: '2025', d_cgpa: '8.2', e_test: 'IELTS', e_score: '7.0' } });
  await req(SJ, 'POST', '/api/auth/login', { email, password: PW });

  /* 1. The counsellor adds QA Uni A (SOP, 2 LORs) on the student file. */
  const ca = await pageFor('CA');
  let r = await req('CA', 'POST', '/api/staff/student/' + sid + '/shortlist', { id: T.U.A, force: true });
  check('J1: adding QA Uni A says what the letters became', r.status === 200 && r.body.letters && /QA Uni A is on the list · Letters & CV: added SOP, 2 LORs, CV/.test(r.body.letters.message), JSON.stringify(r.body.letters));
  await ca.goto(BASE + '/counsellor.html?student=' + sid + '&tab=file&go=letters');
  await until(() => ca.$('#sfs-letters tr[data-lxrow]'), 15000);
  await sleep(800);
  const lx = await text(ca, '#sfs-letters');
  check('J1: Letters & CV lists the SOP, two LORs and the CV, all To start, assigned to QA Counsellor A', /Statement of purpose/i.test(lx) && /0 of 4 final/.test(lx) && /Academic CV/i.test(lx) && /QA Counsellor A/.test(lx), lx.slice(0, 400));
  await (await ca.$('#sfs-letters')).scrollIntoViewIfNeeded(); await shot(ca, '01-student-file-letters');
  const items = (await req('CA', 'GET', '/api/staff/student/' + sid + '/items')).body.items;
  const sop = items.find(x => x.type === 'sop').id;

  /* 2. My writing: upload the SOP, send it. */
  await ca.goto(BASE + '/letters.html?v=writing&item=' + sop);
  await until(() => ca.$('#wkPane .wk-pf [data-wka="upload"]'), 15000);
  await shot(ca, '02-my-writing-empty');
  let ch = ca.waitForEvent('filechooser'); await ca.click('#wkPane .wk-pf [data-wka="upload"]'); await (await ch).setFiles(FX('qa_wrong_uni.docx'));
  await until(async () => /Names QA Uni B in paragraph 5/.test(await text(ca, '#wkPane')), 15000);
  check('J2: the writer sees the warning before sending ("Names QA Uni B in paragraph 5")', /Names QA Uni B in paragraph 5/.test(await text(ca, '#wkPane')));
  await shot(ca, '03-my-writing-uploaded-with-warning');
  await ca.click('#wkPane [data-wka="send"]');
  await until(async () => (await req('a', 'GET', '/api/staff/items/' + sop)).body.item.status === 'review');
  check('J2: sent — In review with QA Reviewer C', (await req('a', 'GET', '/api/staff/items/' + sop)).body.item.status === 'review');

  /* 3. Reviews: the reviewer sees it, sends it back. */
  const rc = await pageFor('RC');
  await rc.goto(BASE + '/letters.html?v=reviews');
  await until(() => rc.$('#wkTable tr[data-wk="' + sop + '"]'), 15000);
  const row = await text(rc, '#wkTable tr[data-wk="' + sop + '"]');
  check('J3: the Reviews list shows Ananya’s SOP with "1 warning"', /Ananya Rao/.test(row) && /1 warning/.test(row), row);
  const badge = await rc.$eval('#navReviews', e => e.innerText).catch(() => '');
  check('J3: the menu shows a Reviews count', /\d/.test(badge), badge);
  await shot(rc, '04-reviews-list');
  await rc.click('#wkTable tr[data-wk="' + sop + '"]');
  await until(() => rc.$('#wkPaper mark'), 15000);
  await sleep(600);
  await shot(rc, '05-review-pane-flagged');
  await rc.click('#wkPane [data-wka="sendback"]');
  await until(() => rc.$('#lxNote, #wkNote, textarea'));
  await rc.fill('textarea', 'Paragraph 5 names QA Uni B. This letter is for QA Uni A.');
  await shot(rc, '06-send-back-dialog');
  await rc.click('[data-dlg="ok"]');
  await until(async () => (await req('a', 'GET', '/api/staff/items/' + sop)).body.item.status === 'drafting');
  check('J3: sent back — the SOP is Drafting again', (await req('a', 'GET', '/api/staff/items/' + sop)).body.item.status === 'drafting');

  /* 4. The writer sees the note, uploads v2, sends. */
  await ca.goto(BASE + '/letters.html?v=writing');
  await until(() => ca.$('#wkTable tr[data-wk="' + sop + '"]'), 15000);
  const back = await text(ca, 'body');
  check('J4: My writing shows it sent back with the reviewer’s note', /Paragraph 5 names QA Uni B/.test(back) && /sent back|Sent back/i.test(back), back.slice(0, 300));
  await shot(ca, '07-my-writing-sent-back');
  await ca.goto(BASE + '/letters.html?v=writing&item=' + sop);
  await until(() => ca.$('#wkPane .wk-pf [data-wka="upload"]'), 15000);
  ch = ca.waitForEvent('filechooser'); await ca.click('#wkPane .wk-pf [data-wka="upload"]'); await (await ch).setFiles(FX('qa_draft_v2.docx'));
  await until(async () => /Version 2|v2/.test(await text(ca, '#wkPane')) && !!(await ca.$('#wkPane [data-wka="send"]:not([disabled])')), 15000);
  await ca.click('#wkPane [data-wka="send"]');
  await until(async () => (await req('a', 'GET', '/api/staff/items/' + sop)).body.item.status === 'review');
  check('J4: version 2 sent for review', (await req('a', 'GET', '/api/staff/items/' + sop)).body.item.latest.n === 2);

  /* 5. The reviewer approves with A. */
  const mails = outbox();
  await rc.goto(BASE + '/letters.html?v=reviews&item=' + sop);
  await until(() => rc.$('#wkPaper p.chg'), 15000);
  await sleep(2200);
  check('J5: version 2 — the changed paragraph is highlighted; no warning left', (await rc.$$('#wkPaper p.chg')).length >= 1 && !/Names QA Uni B/.test(await text(rc, '#wkChecks')), await text(rc, '#wkChecks'));
  await shot(rc, '08-review-v2-changes');
  await rc.keyboard.press('a');
  await until(async () => (await req('a', 'GET', '/api/staff/items/' + sop)).body.item.status === 'student', 10000);
  check('J5: A approves — With student', (await req('a', 'GET', '/api/staff/items/' + sop)).body.item.status === 'student');

  /* 6. The student. */
  const st = await pageFor(SJ);
  await st.goto(BASE + '/dashboard.html');
  await until(() => st.$('[data-lcview="' + sop + '"]'), 15000);
  const card = await text(st, '#lettersSec');
  check('J6: the student’s home page — "Statement of Purpose for QA Uni A · Ready to read · version 2"; the LORs and CV are not shown', /Statement of Purpose for QA Uni A/.test(card) && /Ready to read · version 2/.test(card) && !/recommendation|Academic CV/i.test(card), card);
  await (await st.$('#lettersSec')).scrollIntoViewIfNeeded(); await shot(st, '09-student-home-card');
  await st.click('[data-lcview="' + sop + '"]');
  await until(() => st.$('#lcView .lc-paper'));
  const vt = await text(st, '#lcView');
  check('J6: View shows the approved text only — no reviewer, note or warning', /QA Uni A/.test(vt) && !/QA Reviewer|Paragraph 5 names|warning/i.test(vt), vt.slice(0, 200));
  await shot(st, '10-student-reads-sop');
  await until(() => outbox().filter(f => !mails.includes(f) && f.indexOf(email.replace(/[^a-z0-9@._-]/gi, '_')) >= 0).length > 0, 6000);
  const got = outbox().filter(f => !mails.includes(f) && f.indexOf(email.replace(/[^a-z0-9@._-]/gi, '_')) >= 0);
  check('J6: one email to the student, "Your Statement of Purpose is ready to read"', got.length === 1 && /ready to read/.test(fs.readFileSync(path.join(T.DIR, 'outbox', got[0]), 'utf8')), got.join(','));

  /* 7. The student says yes on the phone: the counsellor marks it final. */
  await ca.goto(BASE + '/counsellor.html?student=' + sid + '&tab=file&go=letters');
  await until(() => ca.$('tr[data-lxrow="' + sop + '"] [data-lx="status"]'), 15000);
  await sleep(1500);
  await ca.click('tr[data-lxrow="' + sop + '"] [data-lx="status"]');
  if (!(await until(() => ca.$('[data-lxto="final"]'), 5000))) { await shot(ca, 'debug-no-menu'); console.log('DEBUG', await text(ca, 'tr[data-lxrow="' + sop + '"]')); }
  await ca.click('[data-lxto="final"]');
  await until(() => ca.$('#lxVia'));
  await ca.selectOption('#lxVia', 'phone');
  await shot(ca, '11-mark-final-by-phone');
  await ca.click('[data-dlg="ok"]');
  await until(async () => /Final/.test(await text(ca, 'tr[data-lxrow="' + sop + '"] [data-lx="status"]')), 10000);
  const it = (await req('a', 'GET', '/api/staff/items/' + sop)).body.item;
  const dd = D(); const docs = dd.prepare("SELECT * FROM documents WHERE student_id = ? AND doc_key = 'sop'").all(sid); dd.close();
  check('J7: Final; history "Student approved, via phone, recorded by QA Counsellor A"; the SOP is filed in Documents', it.status === 'final' && /Student approved, via phone, recorded by QA Counsellor A/.test(JSON.stringify(it.history)) && docs.length === 1, JSON.stringify(docs.map(x => x.filename)));
  await (await ca.$('#sfs-letters')).scrollIntoViewIfNeeded(); await shot(ca, '12-final-on-student-file');
  await st.goto(BASE + '/dashboard.html');
  await until(() => st.$('[data-lcview="' + sop + '"]'), 15000);
  check('J7: the student’s card reads "Final · in your Documents"', /Final · in your Documents/.test(await text(st, '#lettersSec')));
  await (await st.$('#lettersSec')).scrollIntoViewIfNeeded(); await shot(st, '13-student-card-final');

  check('J: no page errors on any screen', errors.length === 0, errors.join(' | '));
  for (const p of [ca, rc, st]) await p.context().close();
};
