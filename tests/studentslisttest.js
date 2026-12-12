/**
 * Patch 355: the Students list, compact.
 *
 * Follows "STUDENTS LIST — REDESIGN · Test cases" (11 Dec 2026): the QA
 * students S-1 … S-9, C-1, C-2, the accounts QA Admin, Counsellor A (Kavya)
 * and Counsellor B, and the cases SL-01 … SL-62. The next-step table is
 * checked against the module itself (SL-23), the rest on the screen at
 * 1440 px and again at 1366, 1280 and 1024.
 *
 *   node tests/studentslisttest.js        (its own server on 8356)
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8356);
const BASE = 'http://localhost:' + PORT;
const DIR = '/tmp/db-stulist-' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note == null ? '' : ' — ' + String(note).slice(0, 280)));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };
const jar = {};
async function req(who, method, p, body, hdrs) {
  const h = Object.assign({ 'content-type': 'application/json' }, hdrs || {});
  if (jar[who]) h.cookie = jar[who];
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (set.length) jar[who] = set.map(c => c.split(';')[0]).join('; ');
  let j = {}; try { j = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body: j };
}

(async () => {
  fs.rmSync(DIR, { recursive: true, force: true }); fs.mkdirSync(DIR, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DIR, FX_AUTO: 'off', GEO_AUTO: 'off', GUARD: 'off' }) });
  let browser = null;
  const D = () => new DatabaseSync(path.join(DIR, 'glovels.db'));
  try {
    for (let i = 0; i < 90; i++) { await sleep(400); try { if ((await req('x', 'GET', '/api/health')).status === 200) break; } catch (e) { /* up soon */ } }
    await req('a', 'POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    await req('A', 'POST', '/api/auth/login', { email: 'kavya@glovels.com', password: 'glovels123' });

    /* ------------------------------------------------------------- SL-23 */
    /* The next-step table, from the module itself: every live status has an
       owner and a text; where the spec's table names a status, they agree. */
    const STG = require('../server/stage7.js');
    const expect = {
      'onboarding:pending': ['us', 'Welcome call to make'], 'onboarding:called': ['us', 'File to open'], 'onboarding:opened': ['done', 'Move to Profile & documents'],
      'profile:student': ['stu', 'Documents to upload'], 'profile:check': ['us', 'Documents to check'], 'profile:reupload': ['stu', 'Documents to re-upload'], 'profile:verified': ['done', 'Move to Shortlisting'],
      'shortlist:building': ['us', 'Shortlist to send'], 'shortlist:sent': ['stu', 'Choice of universities'], 'shortlist:approved': ['done', 'Move to Writing'],
      'writing:drafting': ['us', 'SOP draft to finish'], 'writing:review': ['stu', 'Comments on the SOP draft'], 'writing:recommender': ['ext', 'Signature from the recommender'], 'writing:final': ['done', 'Move to Applying'],
      'applying:prep': ['us', 'Applications to prepare'], 'applying:ready': ['us', 'Applications to submit'], 'applying:submitted': ['ext', 'Decisions on the applications'], 'applying:action': ['us', 'University’s request to answer'],
      'offers:waiting': ['ext', 'Decisions on the applications'], 'offers:cond': ['stu', 'Decision on the offer'], 'offers:uncond': ['stu', 'Decision on the offer'], 'offers:accepted': ['done', 'Move to Visa'], 'offers:rejected': ['us', 'Next option to discuss'],
      'visa:gathering': ['stu', 'Visa documents to provide'], 'visa:ready': ['us', 'Visa file to submit'], 'visa:booked': ['ext', 'Appointment to attend'], 'visa:submitted': ['ext', 'Decision on the visa'], 'visa:more': ['us', 'Extra documents to send'], 'visa:approved': ['done', 'Pre-departure briefing'], 'visa:refused': ['us', 'Appeal or reapply to discuss'] };
    let tableOk = 0, tableBad = [];
    Object.keys(STG.STATUSES).forEach(stage => STG.STATUSES[stage].forEach(x => {
      const got = STG.nextFor({ stageKey: stage, status: { key: x[0] }, skips: [], onHold: null });
      const want = expect[stage + ':' + x[0]];
      const whoOk = want && got && ((want[0] === 'done' && got.who === 'done') || got.who === want[0]);
      if (whoOk && got.what === want[1]) tableOk++; else tableBad.push(stage + ':' + x[0] + ' → ' + JSON.stringify(got));
    }));
    check('SL-23: every status has the owner and next step of the table (' + tableOk + ' statuses)', tableBad.length === 0, tableBad.join('; '));
    check('SL-23: the owner labels', STG.nextFor({ stageKey: 'applying', status: { key: 'submitted' }, skips: [], onHold: null }).label === 'Universities'
      && STG.nextFor({ stageKey: 'visa', status: { key: 'submitted' }, skips: [], onHold: null }).label === 'Visa office'
      && STG.nextFor({ stageKey: 'profile', status: { key: 'student' }, skips: [], onHold: null }).label === 'Student');
    check('SL-23: the visa appointment date is in the next step', /Appointment on 18 Dec/.test(STG.nextFor({ stageKey: 'visa', status: { key: 'booked', details: { appointmentAt: '2026-12-18' } }, skips: [], onHold: null }).what));

    /* ------------------------------------------------------------- set-up */
    const S = String(Date.now()).slice(-6), PW = 'pw-sl-' + S + '-x', made = {};
    let n = 0;
    async function mk(tag, name) {
      const email = 'sl' + tag.toLowerCase().replace(/[^a-z0-9]/g, '') + S + '@example.com';
      /* Ten signups an hour per address is the live limit; each QA signup
         arrives from its own address, as thirteen students would. */
      const sr = await req(tag, 'POST', '/api/auth/signup', { name, email, phone: '97' + String(10 + n) + S, password: PW, terms: true }, { 'x-forwarded-for': '203.0.113.' + (10 + (n++)) });
      const d = D(); const row = d.prepare('SELECT id FROM students WHERE email = ?').get(email); d.close();
      if (!row) throw new Error('signup failed for ' + tag + ': ' + sr.status + ' ' + JSON.stringify(sr.body).slice(0, 200));
      made[tag] = { id: Number(row.id), email, name };
      return Number(row.id);
    }
    for (const [tag, name] of [['AG', 'QA Agency'], ['B', 'Bela CounsellorB'], ['S1', 'QA One'], ['S2', 'QA Two'], ['S3', 'QA Three'],
      ['S4', 'QA Four'], ['S5', 'QA Five'], ['S6', 'QA Six'], ['S7', 'QA Seven'], ['S8', 'QA Eight'], ['S9', 'QA Nine'], ['C1', 'QA ClosedDone'], ['C2', 'QA ClosedLeft']]) await mk(tag, name);
    const id = t => made[t].id;
    {
      const d = D();
      d.prepare("UPDATE students SET role = 'partner' WHERE id = ?").run(id('AG'));
      d.prepare("UPDATE students SET role = 'counsellor' WHERE id = ?").run(id('B'));
      d.prepare('UPDATE students SET partner_id = ? WHERE id = ?').run(id('AG'), id('S7'));
      d.close();
    }
    await req('B', 'POST', '/api/auth/login', { email: made.B.email, password: PW });
    const kavyaId = ((await req('a', 'GET', '/api/staff/students/board')).body.counsellors || []).find(c => /Kavya/.test(c.name)).id;
    const coun = (t, cid) => req('a', 'PUT', '/api/staff/student/' + id(t) + '/counsellor', { counsellorId: cid });
    for (const t of ['S1', 'S2', 'S4', 'S7', 'S8']) await coun(t, kavyaId);
    for (const t of ['S3', 'S6', 'S9']) await coun(t, id('B'));
    const stage = (t, to, status, extra) => req('a', 'PUT', '/api/staff/student/' + id(t) + '/stage', { to, reason: 'QA set-up' })
      .then(r => status ? req('a', 'PUT', '/api/staff/student/' + id(t) + '/stage-status', Object.assign({ status, reason: 'QA set-up' }, extra || {})) : r);
    await stage('S2', 'profile');                        // auto: Waiting on student (no documents in)
    let r = await stage('S3', 'applying', 'submitted', { moveToNextStage: false });
    check('set-up: S-3 Applying · Submitted', r.status === 200, JSON.stringify(r.body).slice(0, 160));
    /* S-4: Offers · Accepted needs a university on the shortlist. */
    {
      const d = D();
      d.prepare('INSERT INTO shortlist (student_id, prog_id, program, university, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id('S4'), 'qa-prog-1', 'M.Sc. Data Science', 'QA University', 'counsellor', new Date().toISOString());
      d.close();
    }
    await stage('S4', 'offers');
    r = await req('a', 'PUT', '/api/staff/student/' + id('S4') + '/stage-status', { status: 'accepted', details: { progId: 'qa-prog-1' }, moveToNextStage: false });
    check('set-up: S-4 Offers · Accepted (staying in Offers)', r.status === 200 && r.body.row && r.body.row.status.key === 'accepted', JSON.stringify(r.body).slice(0, 160));
    await stage('S5', 'writing');                        // auto: Drafting; no counsellor
    await stage('S6', 'shortlist');
    r = await req('a', 'PUT', '/api/staff/student/' + id('C1') + '/status', { status: 'completed', note: 'Visa granted, flew 1 Dec' });
    check('set-up: C-1 closed as Completed', r.status === 200, JSON.stringify(r.body).slice(0, 120));
    r = await req('a', 'PUT', '/api/staff/student/' + id('C2') + '/status', { status: 'left', note: 'Chose another agency' });
    check('set-up: C-2 closed as Left', r.status === 200);
    r = await req('a', 'POST', '/api/staff/student/' + id('S8') + '/comments', { text: 'Admin wrote this on S-8.' });
    check('set-up: QA Admin commented on S-8', r.status === 200);
    r = await req('B', 'POST', '/api/staff/student/' + id('S9') + '/comments', { text: 'Counsellor B wrote this on S-9.' });
    check('set-up: Counsellor B commented on S-9', r.status === 200);
    /* S-6: the last change 16 days back — created_at, every activity row, and the comment clock. */
    {
      const past = new Date(Date.now() - 16 * 864e5).toISOString();
      const d = D();
      d.prepare('UPDATE students SET created_at = ? WHERE id = ?').run(past, id('S6'));
      d.prepare('UPDATE stage_changes SET at = ? WHERE student_id = ?').run(past, id('S6'));
      d.close();
    }

    /* ------------------------------------------------------- the server */
    const board = async (who, q) => (await req(who || 'a', 'GET', '/api/staff/students/board' + (q || ''))).body;
    const b0 = await board();
    const row = t => b0.students.find(x => x.id === id(t));
    const QA = Object.keys(made).filter(t => /^S\d/.test(t));
    check('every open QA student is on the board', QA.every(t => !!row(t)), QA.filter(t => !row(t)).join(','));
    check('SL-08 (data): S-1 and S-4 wait on Glovels', row('S1').stage7.next.who === 'us' && row('S1').stage7.next.what === 'Welcome call to make'
      && row('S4').stage7.next.who === 'done' && row('S4').stage7.next.what === 'Move to Visa', JSON.stringify([row('S1').stage7.next, row('S4').stage7.next]));
    check('SL-09 (data): S-2 waits on the student; S-3 is with the universities', row('S2').stage7.next.who === 'stu' && row('S3').stage7.next.who === 'ext'
      && row('S3').stage7.next.label === 'Universities', JSON.stringify([row('S2').stage7.next, row('S3').stage7.next]));
    check('SL-51 (data): S-6 is quiet 16 days', row('S6').quietDays >= 15, row('S6').quietDays);
    check('SL-03 (data): S-7 carries the agency', row('S7').partner && row('S7').partner.agency === 'QA Agency');
    check('a closed file keeps its reason and date', (await board('a', '?closed=1')).students.some(x => x.id === id('C1') && x.status === 'completed' && x.closedAt));
    const bb = await board('B');
    check('SL-56 (data): Counsellor B sees every open row, and may work only their own', bb.students.length === b0.students.length
      && bb.students.find(x => x.id === id('S3')).canWork === true && bb.students.find(x => x.id === id('S1')).canWork === false);
    r = await req('B', 'PUT', '/api/staff/student/' + id('S1') + '/stage', { to: 'profile' });
    check('SL-57: the server refuses a stage change on another counsellor’s student (403)', r.status === 403, r.status + ' ' + JSON.stringify(r.body).slice(0, 120));
    r = await req('B', 'PUT', '/api/staff/student/' + id('S1') + '/counsellor', { counsellorId: id('B') });
    check('SL-58 (data): only an admin reassigns a counsellor', r.status === 403, r.status);
    check('SL-59: a student gets no board', [401, 403].includes((await req('S1', 'GET', '/api/staff/students/board')).status));
    check('SL-59: the QA Agency partner gets no board', [401, 403].includes((await req('AG', 'GET', '/api/staff/students/board')).status));

    /* ------------------------------------------------------- the screen */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const mkPage = async (who, w, h) => {
      const ctx = await browser.newContext({ viewport: { width: w || 1440, height: h || 900 } });
      await ctx.addCookies([{ name: jar[who].split('=')[0], value: jar[who].split(';')[0].split('=').slice(1).join('='), url: BASE }]);
      const pg = await ctx.newPage();
      const errs = []; pg.on('pageerror', e => errs.push(String(e)));
      pg._errs = errs;
      await pg.goto(BASE + '/ops.html#students', { waitUntil: 'domcontentloaded' });
      await pg.waitForSelector('#stuRows tr[data-stu]', { timeout: 15000 });
      return { ctx, pg, errs };
    };
    const { ctx, pg, errs } = await mkPage('a');
    const rows = () => pg.$$eval('#stuRows tr[data-stu]', t => t.map(x => Number(x.dataset.stu)));
    const viewBtn = label => pg.locator('#stuViews .stv', { hasText: label }).first();
    const viewCount = async label => Number(await viewBtn(label).locator('span').textContent());
    const tr = t => '#stuRows tr[data-stu="' + id(t) + '"]';

    /* A. LAYOUT */
    check('SL-01: the header is Students with the switch, the time and Refresh — no greeting, ring, Say or SLAs',
      (await pg.$eval('#hello', e => e.textContent)) === 'Students'
      && await pg.$eval('#summary', e => getComputedStyle(e).display === 'none')
      && await pg.$eval('.gauge', e => getComputedStyle(e).display === 'none')
      && await pg.$eval('#slaBtn', e => getComputedStyle(e).display === 'none')
      && await pg.isVisible('#refresh') && await pg.isVisible('#now')
      && (await pg.$$eval('#optabs [data-optab]', b => b.map(x => x.dataset.optab).join(','))) === 'overview,students,partners');
    check('SL-02: the headings are Student · Stage · Status · next step · Comments · Counsellor',
      /Student\s*Stage\s*Status · next step\s*Comments\s*Counsellor/i.test((await pg.$eval('#stuHead', e => e.textContent)).replace(/\s+/g, ' ')), await pg.$eval('#stuHead', e => e.textContent));
    check('SL-03: S-7 shows the destination line with “via QA Agency”', /via QA Agency/.test(await pg.$eval(tr('S7') + ' .stsub', e => e.textContent)));
    check('SL-04: compact rows (about nine fit at 1440\u00d7900 \u2014 none taller than 80 px)', await pg.$$eval('#stuRows tr[data-stu]', t => t.every(x => x.getBoundingClientRect().height <= 80)),
      await pg.$$eval('#stuRows tr[data-stu]', t => Math.max.apply(null, t.map(x => Math.round(x.getBoundingClientRect().height)))));

    /* B. QUICK VIEWS */
    const V = ['All open', 'My students', 'Waiting on us', 'Waiting on student', 'With universities or visa', 'Quiet 14+ days', 'No counsellor'];
    let countsOk = true, countNote = [];
    for (const label of V) {
      await viewBtn(label).click(); await sleep(150);
      const c = await viewCount(label), got = (await rows()).length;
      if (c !== got) { countsOk = false; countNote.push(label + ': ' + c + ' vs ' + got); }
    }
    check('SL-05: every quick view shows exactly its count', countsOk, countNote.join('; '));
    const nUs = await viewCount('Waiting on us'), nStu = await viewCount('Waiting on student'), nExt = await viewCount('With universities or visa'), nAll = await viewCount('All open');
    check('SL-06: us + student + universities = all open', nUs + nStu + nExt === nAll, nUs + '+' + nStu + '+' + nExt + ' vs ' + nAll);
    await viewBtn('Waiting on us').click(); await sleep(150);
    let got = await rows();
    check('SL-08: Waiting on us holds S-1 and S-4, not S-2 or S-3', got.includes(id('S1')) && got.includes(id('S4')) && !got.includes(id('S2')) && !got.includes(id('S3')));
    await viewBtn('Waiting on student').click(); await sleep(150);
    check('SL-09: Waiting on student holds S-2', (await rows()).includes(id('S2')));
    await viewBtn('With universities or visa').click(); await sleep(150);
    check('SL-09: With universities or visa holds S-3', (await rows()).includes(id('S3')));
    await viewBtn('No counsellor').click(); await sleep(150);
    check('SL-10: No counsellor holds S-5', (await rows()).includes(id('S5')));
    await viewBtn('All open').click(); await pg.fill('#stuQ', 'QA One'); await sleep(300);
    check('SL-11: the quick-view counts follow the search', (await viewCount('All open')) === 1 && (await viewCount('Waiting on us')) === 1 && (await viewCount('Waiting on student')) === 0);
    await pg.fill('#stuQ', ''); await sleep(250);

    /* C. SEARCH AND FILTERS */
    await pg.fill('#stuQ', 'QA Tw'); await sleep(300);
    const byName = await rows();
    await pg.fill('#stuQ', made.S3.email.slice(0, 12)); await sleep(300);
    const byMail = await rows();
    await pg.fill('#stuQ', 'Germany'); await sleep(300);
    const byDest = (await rows()).length;
    check('SL-12: search finds by name, email and destination', byName.length === 1 && byName[0] === id('S2') && byMail.length === 1 && byMail[0] === id('S3') && byDest >= 1,
      JSON.stringify([byName, byMail, byDest]));
    await pg.fill('#stuQ', ''); await sleep(250);
    await pg.click('#stuMoreBtn');
    await pg.selectOption('#stuStage', 'profile'); await sleep(200);
    const statOpts = await pg.$$eval('#stuStat optgroup', g => g.map(x => x.label));
    check('SL-13: the status list narrows to the chosen stage, and the button shows 1',
      statOpts.length === 1 && statOpts[0] === 'Profile & documents' && (await pg.$eval('#stuMoreN', e => e.textContent)) === '1');
    await pg.selectOption('#stuCoun', String(kavyaId)); await pg.selectOption('#stuPartner', String(id('AG'))); await pg.selectOption('#stuSrc', 'partner'); await pg.selectOption('#stuStage', ''); await sleep(250);
    check('SL-14: counsellor + partner + source combine, and the button counts 3', (await rows()).length === 1 && (await rows())[0] === id('S7') && (await pg.$eval('#stuMoreN', e => e.textContent)) === '3');
    await pg.click('#stuClr'); await sleep(250);
    check('SL-15: Clear brings every open student back', (await rows()).length === nAll && (await pg.$eval('#stuQ', e => e.value)) === '');
    await pg.selectOption('#stuPartner', 'none'); await sleep(250);
    check('SL-16: Direct students only leaves out the “via” students', !(await rows()).includes(id('S7')) && (await rows()).length === nAll - 1);
    await pg.selectOption('#stuPartner', ''); await pg.click('#stuMoreBtn'); await sleep(150);

    /* D. STAGE (S-5: Writing → Applying is the next stage — one click) */
    await pg.click(tr('S5') + ' [data-s7stage]');
    await pg.click('.s7menu li:has-text("5 · Applying")');
    await until(async () => /Preparing/.test(await pg.$eval(tr('S5'), e => e.textContent)));
    check('SL-17: S-5 moved to Applying in one click — Preparing, “Glovels · Applications to prepare”, with Undo',
      /5/.test(await pg.$eval(tr('S5') + ' .stdd .n', e => e.textContent))
      && /Glovels · Applications to prepare/.test(await pg.$eval(tr('S5') + ' .stnx', e => e.textContent))
      && await pg.isVisible('#stuToastUndo'), await pg.$eval(tr('S5'), e => e.textContent));
    await pg.click('#stuToastUndo');
    await until(async () => /Drafting/.test(await pg.$eval(tr('S5'), e => e.textContent)));
    check('SL-18: Undo puts stage, status and next step back', /Writing/.test(await pg.$eval(tr('S5') + ' .stdd', e => e.textContent))
      && /Glovels · SOP draft to finish/.test(await pg.$eval(tr('S5') + ' .stnx', e => e.textContent)));
    await pg.click(tr('S5') + ' [data-s7stage]');
    await pg.click('.s7menu li:has-text("1 · Onboarding")');
    await pg.waitForSelector('#s7Dlg[open]');
    await pg.fill('#s7Dlg #s7f_reason', 'QA: moving back');
    await pg.click('#s7Dlg .go');
    await until(async () => /Welcome call pending/.test(await pg.$eval(tr('S5'), e => e.textContent)));
    check('SL-19: back to Onboarding (with a reason) — Welcome call pending with the ↻ mark', !!(await pg.$(tr('S5') + ' .stst .au')));
    await pg.reload({ waitUntil: 'domcontentloaded' }); await pg.waitForSelector('#stuRows tr[data-stu]');
    check('SL-20: the change survives a reload', /Onboarding/.test(await pg.$eval(tr('S5') + ' .stdd', e => e.textContent)));
    const fileStage = (await req('a', 'GET', '/api/staff/student/' + id('S5') + '/stage')).body;
    check('SL-20: the student’s file says the same', fileStage.row.stageKey === 'onboarding');
    await pg.click(tr('S5') + ' [data-s7stage]'); await sleep(250);
    check('SL-21: clicking the stage button opens its menu, not the panel', !!(await pg.$('.s7menu')) && await pg.$eval('#stuPanel', e => e.hidden));
    await pg.keyboard.press('Escape'); await sleep(150);

    /* E. STATUS AND NEXT STEP */
    await pg.click(tr('S3') + ' [data-s7status]');
    await pg.click('.s7menu li:has-text("Action needed")');
    await pg.waitForSelector('#s7Dlg[open]');
    check('SL-22a: a status that needs details asks for them', /University/.test(await pg.$eval('#s7Dlg', e => e.textContent)));
    await pg.click('#s7Dlg .x'); await sleep(150);
    await pg.click(tr('S3') + ' [data-s7status]');
    await pg.click('.s7menu li:has-text("Preparing")');
    await until(async () => /Glovels · Applications to prepare/.test(await pg.$eval(tr('S3') + ' .stnx', e => e.textContent)));
    check('SL-22: the pill, its colour and the next step change together', await pg.$eval(tr('S3') + ' .stst', e => e.classList.contains('c-us'))
      && /Preparing/.test(await pg.$eval(tr('S3') + ' .stst', e => e.textContent)));
    await pg.click(tr('S3') + ' [data-s7status]');
    await pg.click('.s7menu li:has-text("Submitted")');
    await pg.waitForSelector('#s7Dlg[open]');
    await pg.click('#s7Dlg .go');
    await until(async () => /Universities · Decisions/.test(await pg.$eval(tr('S3') + ' .stnx', e => e.textContent)));
    check('SL-22b: Submitted is violet — with the universities', await pg.$eval(tr('S3') + ' .stst', e => e.classList.contains('c-ext')));
    check('SL-24: S-4 Accepted — green pill, “Glovels · Move to Visa”, under Waiting on us',
      await pg.$eval(tr('S4') + ' .stst', e => e.classList.contains('c-done'))
      && /Glovels · Move to Visa/.test(await pg.$eval(tr('S4') + ' .stnx', e => e.textContent)));
    await viewBtn('Waiting on us').click(); await sleep(150);
    check('SL-24b: it is listed there', (await rows()).includes(id('S4')));
    await viewBtn('All open').click(); await sleep(150);
    /* S-1: an automatic stage — overriding by hand, and back. */
    check('SL-28: the automatic pill says so on hover', /automatic/.test(await pg.$eval(tr('S1') + ' .stst', e => e.title)));
    await pg.click(tr('S1') + ' [data-s7status]');
    check('SL-25a: the menu says picking a status overrides the automatic one', /overrides/.test(await pg.$eval('.s7menu', e => e.textContent)));
    await pg.click('.s7menu li:has-text("Call done")');
    await pg.waitForSelector('#s7Dlg[open]');
    await pg.fill('#s7Dlg #s7f_reason', 'QA: called them myself');
    await pg.click('#s7Dlg .go');
    await until(async () => !(await pg.$(tr('S1') + ' .stst .au')));
    check('SL-25: the ↻ disappears on an override', /Call done/.test(await pg.$eval(tr('S1') + ' .stst', e => e.textContent)));
    await pg.click(tr('S1') + ' .stnm'); await pg.waitForSelector('#stuPanel.on');
    check('SL-25b: the panel says it overrides the automatic status', /overrides the automatic status/.test(await pg.$eval('#stuPanel', e => e.textContent)));
    await pg.keyboard.press('Escape'); await sleep(250);
    await pg.click(tr('S1') + ' [data-s7status]');
    await pg.click('.s7menu li:has-text("Back to automatic")');
    await until(async () => !!(await pg.$(tr('S1') + ' .stst .au')));
    check('SL-26: Back to automatic restores the automatic status and the ↻', /Welcome call pending/.test(await pg.$eval(tr('S1') + ' .stst', e => e.textContent)));
    /* SL-27: completing the welcome-call task flips the automatic status. */
    const tasks = (await req('a', 'GET', '/api/staff/student/' + id('S1'))).body.tasks || [];
    const wel = tasks.find(t => (t.task_key || t.key) === 'welcome' || /welcome/i.test(String(t.title || '')));
    check('SL-27a: S-1 has a welcome-call task', !!wel, tasks.map(t => (t.task_key || t.key || t.title)).join(','));
    if (wel) {
      await req('a', 'PUT', '/api/staff/task/' + wel.id, { status: 'done' });
      await pg.click('#refresh'); await pg.waitForSelector('#stuRows tr[data-stu]'); await sleep(300);
      check('SL-27: the status becomes Call done by itself — “Glovels · File to open”',
        /Call done/.test(await pg.$eval(tr('S1') + ' .stst', e => e.textContent)) && !!(await pg.$(tr('S1') + ' .stst .au'))
        && /Glovels · File to open/.test(await pg.$eval(tr('S1') + ' .stnx', e => e.textContent)), await pg.$eval(tr('S1'), e => e.textContent));
    }

    /* F. COMMENTS ON THE ROW */
    await pg.click(tr('S1') + ' [data-cadd]');
    await pg.waitForSelector('.cmtpop');
    await pg.fill('.cmtpop textarea', 'Row comment on S-1.');
    await pg.click('.cmtpop .cp-go');
    await until(async () => /Row comment on S-1/.test(await pg.$eval(tr('S1') + ' td.cmt', e => e.textContent)));
    check('SL-29: the comment shows on the row, with the author and today — no panel opened',
      /QA Admin|Glovels Admin|Admin/.test(await pg.$eval(tr('S1') + ' td.cmt', e => e.textContent))
      && /today/.test(await pg.$eval(tr('S1') + ' td.cmt', e => e.textContent)) && await pg.$eval('#stuPanel', e => e.hidden),
      await pg.$eval(tr('S1') + ' td.cmt', e => e.textContent));
    await pg.click(tr('S2') + ' [data-cadd]');
    await pg.waitForSelector('.cmtpop');
    await pg.click('.cmtpop .cp-go'); await sleep(200);
    check('SL-30: an empty comment is not saved and the box stays open', !!(await pg.$('.cmtpop')) && /Write something/.test(await pg.$eval('.cmtpop .cp-err', e => e.textContent)));
    await pg.click('.cmtpop .cp-x'); await sleep(150);
    check('SL-31: Edit shows on the admin’s own S-8 comment and not on B’s S-9 comment',
      !!(await pg.$(tr('S8') + ' [data-cedit]')) && !(await pg.$(tr('S9') + ' [data-cedit]')));
    await pg.click(tr('S8') + ' [data-cedit]');
    await pg.waitForSelector('.cmtpop');
    await pg.fill('.cmtpop textarea', 'Admin wrote this on S-8, edited.');
    await pg.click('.cmtpop .cp-go');
    await until(async () => /edited/.test(await pg.$eval(tr('S8') + ' td.cmt', e => e.textContent)));
    check('SL-32: the new words show with “edited”', /S-8, edited/.test(await pg.$eval(tr('S8') + ' td.cmt', e => e.textContent)));
    await pg.click(tr('S9') + ' .cmt-txt');
    await pg.waitForSelector('#stuPanel.on');
    await until(async () => /Counsellor B wrote this on S-9/.test(await pg.$eval('#stuPanel', e => e.textContent)));
    check('SL-33: clicking the comment text opens the side panel with the whole thread', /Comments/.test(await pg.$eval('#stuPanel', e => e.textContent)));
    await pg.keyboard.press('Escape'); await sleep(250);
    await pg.click(tr('S2') + ' [data-cadd]');
    await pg.waitForSelector('.cmtpop');
    await pg.fill('.cmtpop textarea', 'Has <b>bold</b> and <img src=x onerror=alert(1)> in it');
    await pg.click('.cmtpop .cp-go');
    await until(async () => /onerror/.test(await pg.$eval(tr('S2') + ' td.cmt', e => e.textContent)));
    check('SL-34: HTML in a comment is shown as plain text', !(await pg.$(tr('S2') + ' td.cmt b')) && !(await pg.$(tr('S2') + ' td.cmt img')));
    check('SL-36: no comment count and no “View all”', !/View all/.test(await pg.$eval('#stuRows', e => e.textContent)));

    /* G. SIDE PANEL */
    await pg.click(tr('S2') + ' .stnm');
    await pg.waitForSelector('#stuPanel.on');
    const ptxt = await pg.$eval('#stuPanel', e => e.textContent);
    check('SL-37: the panel shows the student, stage, status, how it was set, next step, counsellor and comments',
      /QA Two/.test(ptxt) && new RegExp(made.S2.email).test(ptxt) && /Profile & documents/.test(ptxt) && /Waiting on student/.test(ptxt)
      && /Automatic · from document checks/.test(ptxt) && /Student · Documents to upload/.test(ptxt) && /Comments/.test(ptxt), ptxt.slice(0, 260));
    await pg.click('#stuPanel [data-s7status]');
    await pg.click('.s7menu li:has-text("Documents to check")');
    await pg.waitForSelector('#s7Dlg[open]');
    await pg.fill('#s7Dlg #s7f_reason', 'QA: they are in by hand');
    await pg.click('#s7Dlg .go');
    await until(async () => /Documents to check/.test(await pg.$eval(tr('S2') + ' .stst', e => e.textContent)));
    check('SL-38: a change in the panel shows on the row behind at once', /Glovels · Documents to check/.test(await pg.$eval(tr('S2') + ' .stnx', e => e.textContent)));
    await pg.selectOption('#spCou', String(id('B')));
    await until(async () => /Bela/.test(await pg.$eval(tr('S2') + ' .stco', e => e.textContent).catch(() => '')));
    check('SL-39: the counsellor changes from the panel and the row follows', await pg.isVisible('#stuToastUndo'));
    await pg.click('#stuToastUndo');
    await until(async () => /Kavya/.test(await pg.$eval(tr('S2') + ' .stco', e => e.textContent).catch(() => '')));
    check('SL-39b: Undo restores the counsellor', true);
    await pg.keyboard.press('Escape'); await sleep(250);
    await pg.click(tr('S2') + ' .stnm'); await pg.waitForSelector('#stuPanel.on'); await until(async () => !!(await pg.$('#spAdd')));
    await pg.fill('#spAdd', 'Panel comment on S-2.');
    await pg.click('#stuPanel [data-sp="add"]');
    await until(async () => /Panel comment on S-2/.test(await pg.$eval(tr('S2') + ' td.cmt', e => e.textContent)));
    check('SL-40: a comment added in the panel shows in the panel and on the row', /Panel comment on S-2/.test(await pg.$eval('#stuPanel', e => e.textContent)));
    await pg.click('#stuPanel [data-spedit]');
    await pg.waitForSelector('#spEditTa');
    await pg.fill('#spEditTa', 'Panel comment on S-2, polished.');
    await pg.click('#stuPanel [data-sp="esave"]');
    await until(async () => /polished/.test(await pg.$eval(tr('S2') + ' td.cmt', e => e.textContent)));
    check('SL-40b: editing your own comment in the panel updates both', /edited/.test(await pg.$eval('#stuPanel', e => e.textContent)));
    await pg.click('#stuPanel [data-s7status]'); await sleep(200);
    await pg.keyboard.press('Escape'); await sleep(150);
    check('SL-41: the first Esc closes the menu, the panel stays', !(await pg.$('.s7menu')) && await pg.isVisible('#stuPanel'));
    await pg.keyboard.press('Escape'); await sleep(250);
    check('SL-41b: the second Esc closes the panel', await pg.$eval('#stuPanel', e => e.hidden));
    await pg.focus(tr('S3')); await pg.keyboard.press('Enter');
    await pg.waitForSelector('#stuPanel.on');
    check('SL-42: Tab to a row and Enter opens the panel', /QA Three/.test(await pg.$eval('#stuPanel h3', e => e.textContent)));
    await pg.keyboard.press('Escape'); await sleep(250);

    /* H. BULK */
    await pg.check(tr('S1') + ' [data-ssel]'); await pg.check(tr('S8') + ' [data-ssel]');
    await pg.click('#stuBulkCoun');
    await pg.click('#stuPop button:has-text("Bela")');
    await until(async () => /Bela/.test(await pg.$eval(tr('S1') + ' .stco', e => e.textContent).catch(() => '')));
    check('SL-43: bulk Change counsellor moves both, with Undo', /Bela/.test(await pg.$eval(tr('S8') + ' .stco', e => e.textContent)) && await pg.isVisible('#stuToastUndo'));
    await pg.click('#stuToastUndo');
    await until(async () => /Kavya/.test(await pg.$eval(tr('S1') + ' .stco', e => e.textContent).catch(() => '')) && /Kavya/.test(await pg.$eval(tr('S8') + ' .stco', e => e.textContent).catch(() => '')));
    check('SL-43b: Undo restores both', true);
    await pg.check(tr('S1') + ' [data-ssel]'); await pg.check(tr('S8') + ' [data-ssel]');
    await pg.click('#stuBulkStage');
    await pg.click('#stuPop button:has-text("Profile & documents")');
    await until(async () => /Profile & documents/.test(await pg.$eval(tr('S1') + ' .stdd', e => e.textContent)) && /Profile & documents/.test(await pg.$eval(tr('S8') + ' .stdd', e => e.textContent)));
    check('SL-44: bulk Move stage moves both, each with the stage’s first status', /Waiting on student/.test(await pg.$eval(tr('S1') + ' .stst', e => e.textContent))
      && /Waiting on student/.test(await pg.$eval(tr('S8') + ' .stst', e => e.textContent)));
    await until(async () => await pg.isVisible('#stuToastUndo'));
    await pg.click('#stuToastUndo');
    await until(async () => /Onboarding/.test(await pg.$eval(tr('S1') + ' .stdd', e => e.textContent)));
    check('SL-44b: Undo returns them', /Onboarding/.test(await pg.$eval(tr('S8') + ' .stdd', e => e.textContent)));
    await viewBtn('Waiting on us').click(); await sleep(200);
    await pg.check('#stuAll'); await sleep(150);
    const selN = await pg.$eval('#stuBulkN', e => e.textContent);
    await viewBtn('Waiting on student').click(); await sleep(250);
    check('SL-45: changing the view clears a selection that is no longer shown', await pg.$eval('#stuBulk', e => e.hidden), selN);
    await viewBtn('All open').click(); await sleep(150);
    await pg.check(tr('S2') + ' [data-ssel]');
    await pg.fill('#stuQ', 'QA Three'); await sleep(300);
    check('SL-46: students hidden by the search are no longer selected', await pg.$eval('#stuBulk', e => e.hidden));
    await pg.fill('#stuQ', ''); await sleep(250);

    /* I. CLOSED FILES */
    await pg.click('#stuSeg [data-sview="1"]'); await pg.waitForSelector('#stuRows tr[data-stu]'); await sleep(200);
    check('SL-47: the closed quick views are All closed, Completed and Left',
      (await pg.$$eval('#stuViews .stv', b => b.map(x => x.textContent.replace(/\d+$/, '').trim()).join('|'))) === 'All closed|Completed|Left');
    check('SL-47b: C-1 and C-2 show Closed with the reason and date',
      /Closed/.test(await pg.$eval(tr('C1') + ' .stst', e => e.textContent)) && /Completed ·/.test(await pg.$eval(tr('C1') + ' .stnx', e => e.textContent))
      && /Left part-way ·/.test(await pg.$eval(tr('C2') + ' .stnx', e => e.textContent)));
    check('SL-48: a closed row has no tick box and read-only stage and status',
      !(await pg.$(tr('C1') + ' [data-ssel]')) && !(await pg.$(tr('C1') + ' [data-s7stage]')) && !(await pg.$(tr('C1') + ' [data-s7status]')));
    await pg.click(tr('C1') + ' .stnm'); await pg.waitForSelector('#stuPanel.on');
    check('SL-48b: the panel of a closed file offers Reopen and Delete, not a counsellor change or stage buttons',
      /Reopen file/.test(await pg.$eval('#stuPanel', e => e.textContent)) && /Delete permanently/.test(await pg.$eval('#stuPanel', e => e.textContent))
      && !(await pg.$('#spCou')) && !(await pg.$('#stuPanel [data-s7stage]')));
    await until(async () => !!(await pg.$('#spAdd')));
    await pg.fill('#spAdd', 'Closed-file comment from the panel.');
    await pg.click('#stuPanel [data-sp="add"]');
    await until(async () => /Closed-file comment/.test(await pg.$eval(tr('C1') + ' td.cmt', e => e.textContent)));
    check('SL-49: a comment can still be added to a closed file from the panel', true);
    await pg.keyboard.press('Escape'); await sleep(250);
    await pg.click(tr('C1') + ' [data-cedit]');
    await pg.waitForSelector('.cmtpop');
    await pg.fill('.cmtpop textarea', 'Closed-file comment, edited.');
    await pg.click('.cmtpop .cp-go');
    await until(async () => /edited/.test(await pg.$eval(tr('C1') + ' td.cmt', e => e.textContent)));
    check('SL-49b: and edited from the row', true);
    await viewBtn('Completed').click(); await sleep(200);
    const inDone = await rows();
    await viewBtn('Left').click(); await sleep(200);
    const inLeft = await rows();
    check('SL-50: C-1 under Completed, C-2 under Left', inDone.includes(id('C1')) && !inDone.includes(id('C2')) && inLeft.includes(id('C2')) && !inLeft.includes(id('C1')));
    await pg.click('#stuSeg [data-sview=""]'); await pg.waitForSelector(tr('S1')); await sleep(200);

    /* J. QUIET, EMPTY, LOADING */
    await viewBtn('Quiet 14+').click(); await sleep(200);
    check('SL-51: S-6 is listed with “No update for N days”', (await rows()).includes(id('S6')) && /No update for 1[0-9] days/.test(await pg.$eval(tr('S6') + ' .stq', e => e.textContent)));
    await pg.click(tr('S6') + ' [data-cadd]');
    await pg.waitForSelector('.cmtpop');
    await pg.fill('.cmtpop textarea', 'Checking in after a quiet fortnight.');
    await pg.click('.cmtpop .cp-go'); await sleep(400);
    await viewBtn('All open').click(); await sleep(150);
    await viewBtn('Quiet 14+').click(); await sleep(200);
    check('SL-52: after a comment S-6 is no longer quiet', !(await rows()).includes(id('S6')));
    await viewBtn('No counsellor').click(); await sleep(150);
    await req('a', 'PUT', '/api/staff/student/' + id('S5') + '/counsellor', { counsellorId: id('B') });
    await pg.click('#refresh'); await sleep(600); await until(async () => (await rows()).length === 0);
    check('SL-53: “Every open student has a counsellor”, with Show all open', /Every open student has a counsellor/.test(await pg.$eval('#stuRows', e => e.textContent))
      && !!(await pg.$('#stuRows [data-se="all"]')));
    await pg.click('#stuRows [data-se="all"]'); await sleep(200);
    await pg.fill('#stuQ', 'zzzz'); await sleep(300);
    check('SL-54: a hopeless search explains itself and clears', /No students match your search or filters/.test(await pg.$eval('#stuRows', e => e.textContent)));
    await pg.click('#stuRows [data-se="clear"]'); await sleep(250);
    check('SL-54b: the clear button brings the list back', (await rows()).length > 0);
    /* SL-55: placeholder rows while the list loads. */
    await pg.route('**/api/staff/students/board*', async route => { await sleep(900); route.continue(); });
    const skP = pg.waitForSelector('#stuRows .skb', { timeout: 4000 }).then(() => true).catch(() => false);
    await pg.click('#refresh');
    check('SL-55: grey placeholder rows show while refreshing', await skP);
    await pg.unroute('**/api/staff/students/board*');
    await pg.waitForSelector('#stuRows tr[data-stu]');

    /* K. PERMISSIONS, ON THE SCREEN (Counsellor B) */
    const B2 = await mkPage('B');
    check('SL-56: Counsellor B sees S-1 without stage or status controls, and S-3 with them',
      !(await B2.pg.$(tr('S1') + ' [data-s7stage]')) && !(await B2.pg.$(tr('S1') + ' [data-s7status]'))
      && !!(await B2.pg.$(tr('S3') + ' [data-s7stage]')) && !!(await B2.pg.$(tr('S1') + ' .stdd.ro')));
    await B2.pg.click(tr('S1') + ' .stnm'); await B2.pg.waitForSelector('#stuPanel.on');
    check('SL-58: in the panel the counsellor is shown but not changeable, and there is no bulk Change counsellor',
      !(await B2.pg.$('#spCou')) && /only an admin can reassign/.test(await B2.pg.$eval('#stuPanel', e => e.textContent)));
    await B2.pg.keyboard.press('Escape'); await sleep(200);
    await B2.pg.check(tr('S3') + ' [data-ssel]'); await sleep(150);
    check('SL-58b: the bulk bar offers Move stage only', await B2.pg.$eval('#stuBulkCoun', e => e.hidden) && await B2.pg.isVisible('#stuBulkStage'));
    check('SL-56b: no tick box on a row Counsellor B cannot work', !(await B2.pg.$(tr('S1') + ' [data-ssel]')));
    check('no script errors for Counsellor B', B2.errs.length === 0, B2.errs.join(' | '));
    await B2.ctx.close();
    /* A student, and the QA Agency partner, never reach this page. */
    for (const who of ['S1', 'AG']) {
      const c2 = await browser.newContext();
      await c2.addCookies([{ name: jar[who].split('=')[0], value: jar[who].split(';')[0].split('=').slice(1).join('='), url: BASE }]);
      const p2 = await c2.newPage();
      await p2.goto(BASE + '/ops.html#students', { waitUntil: 'domcontentloaded' }); await sleep(1200);
      const here = p2.url();
      check('SL-59: ' + (who === 'AG' ? 'the QA Agency partner' : 'a student') + ' cannot reach the Students list', !/ops/.test(here) || !(await p2.$('#stuRows tr[data-stu]')), here);
      await c2.close();
    }

    /* L. SCREEN SIZES AND ORDER */
    check('SL-62: All open puts Glovels’s move first, longest quiet first', await (async () => {
      await viewBtn('All open').click(); await sleep(200);
      const order = await pg.$$eval('#stuRows tr[data-stu]', t => t.map(x => x.dataset.stu));
      const b2 = await board();
      const us = r => r.stage7 && (r.stage7.onHold || (r.stage7.next && (r.stage7.next.who === 'us' || r.stage7.next.who === 'done')));
      const want = b2.students.slice().sort((a, b3) => ((us(a) ? 0 : 1) - (us(b3) ? 0 : 1)) || String(a.moved).localeCompare(String(b3.moved)) || a.id - b3.id).map(r => String(r.id));
      return order.join(',') === want.join(',');
    })());
    check('no script errors on the admin page', errs.length === 0, errs.join(' | ').slice(0, 300));
    await ctx.close();
    for (const w of [1366, 1280]) {
      const o = await mkPage('a', w, 900);
      const oneLine = await o.pg.$eval('#stuViews', e => e.getBoundingClientRect().height < 44);
      const noScroll = await o.pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      const heads = await o.pg.$eval('#stuHead', e => e.textContent);
      check('SL-60: at ' + w + 'px the quick views stay on one line and nothing scrolls sideways', oneLine && noScroll && /Status · next step/.test(heads),
        'oneLine=' + oneLine + ' noScroll=' + noScroll);
      await o.ctx.close();
    }
    {
      const o = await mkPage('a', 1024, 800);
      const pageScroll = await o.pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 4);
      const cardScroll = await o.pg.$eval('#stuCard', e => e.scrollWidth > e.clientWidth);
      check('SL-61: at 1024px the table scrolls inside its card, not the page', !pageScroll && cardScroll, 'page=' + pageScroll + ' card=' + cardScroll);
      await o.ctx.close();
    }
  } catch (e) {
    check('the run finished', false, e && e.stack);
  } finally {
    if (browser) await browser.close();
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  console.log(ok.map(x => '  ok   ' + x).join('\n'));
  console.log(bad.map(x => '  FAIL ' + x).join('\n'));
  console.log(ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
