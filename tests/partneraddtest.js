/**
 * Patch 351: PARTNERS — ADD A STUDENT ON BEHALF OF AN AGENCY (owner's
 * requirements and test cases PA-01…PA-42, 8 Dec).
 *
 *   QA Admin; Counsellor A (kavya) = account manager of QA Agency;
 *   Counsellor B, not; QA Agency (owner login) with two team members and
 *   P-1; QA Agency Two with P-2; S-1, a direct student.
 *
 *   CHROME=/usr/bin/google-chrome node tests/partneraddtest.js
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = '/home/claude/glovels/build';
const PORT = 8351;
const BASE = 'http://localhost:' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + note : ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = x => JSON.stringify(x);
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };

const jar = {}, ips = {}; let ipn = 1;
async function req(who, method, p, body) {
  ips[who] = ips[who] || ('10.151.' + (ipn++) + '.9');
  const h = { 'content-type': 'application/json', 'x-forwarded-for': ips[who] };
  if (jar[who]) h.cookie = jar[who];
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (set.length) jar[who] = set.map(c => c.split(';')[0]).join('; ');
  let j = {}; try { j = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body: j };
}

(async () => {
  const dir = '/tmp/db-partneradd-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off', GUARD: 'off' }) });
  let browser = null;
  const outbox = () => { try { return fs.readdirSync(path.join(dir, 'outbox')); } catch (e) { return []; } };
  const D = () => new DatabaseSync(path.join(dir, 'glovels.db'));
  try {
    for (let i = 0; i < 90; i++) { await sleep(400); try { if ((await req('x', 'GET', '/api/health')).status === 200) break; } catch (e) { /* not up yet */ } }
    await req('a', 'POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    await req('A', 'POST', '/api/auth/login', { email: 'kavya@glovels.com', password: 'glovels123' });
    const kavya = ((await req('a', 'GET', '/api/staff/counsellors')).body.counsellors || []).find(c => c.email === 'kavya@glovels.com');

    const S = String(Date.now()).slice(-6), PW = 'pw-real-' + S + '-x', made = {};
    let n = 0;
    async function mk(tag, name, phone) {
      const email = 'pa' + tag.toLowerCase() + S + '@example.com';
      await req(tag, 'POST', '/api/auth/signup', { name, email, phone: phone || ('96' + String(10 + (n++)) + S), password: PW, terms: true });
      const d = D(); const row = d.prepare('SELECT id, phone FROM students WHERE email = ?').get(email); d.close();
      made[tag] = { id: row.id, email, phone: row.phone, name };
      return row.id;
    }
    await mk('AG', 'QA Agency'); await mk('AG2', 'QA Agency Two'); await mk('T1', 'Tara Team'); await mk('T2', 'Tom Team');
    await mk('P1', 'Priya PartnerOne'); await mk('P2', 'Pavel PartnerTwo'); await mk('S1', 'Sam Direct'); await mk('B', 'Bina CounsellorB');
    const id = t => made[t].id;
    let d = D();
    d.prepare("UPDATE students SET role = 'partner' WHERE id IN (?, ?)").run(id('AG'), id('AG2'));
    d.prepare("UPDATE students SET role = 'partner', partner_id = ? WHERE id IN (?, ?)").run(id('AG'), id('T1'), id('T2'));
    d.prepare('UPDATE students SET partner_id = ? WHERE id = ?').run(id('AG'), id('P1'));
    d.prepare('UPDATE students SET partner_id = ? WHERE id = ?').run(id('AG2'), id('P2'));
    d.prepare("UPDATE students SET role = 'counsellor' WHERE id = ?").run(id('B'));
    d.close();
    await req('B', 'POST', '/api/auth/login', { email: made.B.email, password: PW });
    await req('AGlog', 'POST', '/api/auth/login', { email: made.AG.email, password: PW });
    let r = await req('a', 'PUT', '/api/staff/partners/' + id('AG') + '/manager', { counsellorId: kavya.id });
    check('setup: Counsellor A manages QA Agency', r.status === 200, J(r.body));
    const ADD = (who, body, ag) => req(who, 'POST', '/api/staff/partners/' + id(ag || 'AG') + '/students', body);
    const BOARD = async who => (await req(who || 'a', 'GET', '/api/staff/students/board')).body;
    const mails0 = outbox().length;

    /* ===================================================== server */
    r = await req('B', 'GET', '/api/staff/partners/' + id('AG') + '/add');
    check('PA-03 (server): Counsellor B may not open the form (403)', r.status === 403);
    r = await ADD('B', { name: 'From B' });
    check('PA-39: Counsellor B’s create request is refused (403), nothing created', r.status === 403 && !(await BOARD()).students.some(x => x.name === 'From B'));
    r = await req('B', 'GET', '/api/staff/partners/summary');
    check('PA-03: Counsellor B (manages no agency) gets an empty Partners summary', r.status === 200 && !r.body.agencies.length && !r.body.counsellors.length);
    r = await req('A', 'GET', '/api/staff/partners/summary');
    check('PA-02: Counsellor A sees the agencies they manage — and only those', r.status === 200 && r.body.agencies.length === 1 && r.body.agencies[0].id === id('AG') && r.body.admin === false && !r.body.counsellors.length, J(r.body.agencies && r.body.agencies.map(x => x.name)));
    r = await req('AGlog', 'POST', '/api/staff/partners/' + id('AG') + '/students', { name: 'Agency Tries Staff Route' });
    check('PA (safety): a partner login gains nothing from the staff route', r.status === 401 || r.status === 403, r.status);

    r = await ADD('a', { name: '' });
    check('PA-08: empty name refused with the spec’s words', r.status === 422 && r.body.field === 'name' && r.body.error === 'Enter the student’s name.');
    r = await ADD('a', { name: 'Q' });
    check('PA-08: one letter refused', r.status === 422 && r.body.field === 'name');
    for (const e of ['abc', 'abc@x']) {
      r = await ADD('a', { name: 'Valid Name', email: e });
      check('PA-09: "' + e + '" refused as an email', r.status === 422 && r.body.field === 'email' && /^That is not an email address\./.test(r.body.error), J(r.body));
    }
    for (const p of ['12345', 'abcdefghij', '+44 7700 900123']) {
      r = await ADD('a', { name: 'Valid Name', phone: p });
      check('PA-10: mobile "' + p + '" refused (10 digits, +91 allowed)', r.status === 422 && r.body.field === 'phone' && r.body.error === 'Enter a 10-digit mobile number; +91 in front is allowed.');
    }
    check('PA-08/09/10: nothing created by a refused save', !(await BOARD()).students.some(x => x.name === 'Valid Name'));

    r = await ADD('a', { name: 'Dup One', email: made.P1.email });
    check('PA-14: P-1’s email refused, naming P-1 and the agency, saying to open their file', r.status === 409 && /Priya PartnerOne/.test(r.body.error) && /QA Agency/.test(r.body.error) && /Open their file/.test(r.body.error), r.body.error);
    r = await ADD('a', { name: 'Dup Two', email: made.S1.email });
    check('PA-15: S-1’s email refused, "a direct Glovels student"', r.status === 409 && /Sam Direct/.test(r.body.error) && /direct Glovels student/.test(r.body.error), r.body.error);
    r = await ADD('a', { name: 'Dup Three', email: made.P2.email });
    check('PA-15: P-2’s email refused, naming QA Agency Two', r.status === 409 && /Pavel PartnerTwo/.test(r.body.error) && /QA Agency Two’s student/.test(r.body.error), r.body.error);
    r = await ADD('a', { name: 'Dup Four', email: made.S1.email.toUpperCase() });
    check('PA-15: capital letters do not matter', r.status === 409 && /Sam Direct/.test(r.body.error));
    r = await ADD('a', { name: 'Dup Five', email: 'kavya@glovels.com' });
    check('PA (dup): a staff sign-in email is refused too', r.status === 409);

    const ck = await req('a', 'POST', '/api/staff/partners/' + id('AG') + '/students/check', { email: 'fresh' + S + '@example.com', phone: made.P1.phone.slice(-10), name: 'Fresh Person' });
    check('PA-16 (check): P-1’s mobile — a warning naming P-1, no block', ck.status === 200 && !ck.body.email && ck.body.warnings.some(w => w.field === 'phone' && /Priya PartnerOne/.test(w.why)), J(ck.body));
    r = await ADD('a', { name: 'Mobile Shared', email: 'mshared' + S + '@example.com', phone: '+91' + made.P1.phone.slice(-10) });
    check('PA-16: saving still works, and the answer carries the warning', r.status === 200 && r.body.warnings.some(w => /Priya PartnerOne/.test(w.why)), J(r.body.warnings));
    r = await ADD('a', { name: 'Priya PartnerOne', phone: '9800011122' });
    check('PA-17: same name, no email — warned, saved', r.status === 200 && r.body.warnings.some(w => w.field === 'name' && /Priya PartnerOne/.test(w.why)), J(r.body.warnings));
    r = await ADD('a', { name: 'Only Name One' });
    check('PA-12: name only — "can only be told apart by name", created', r.status === 200 && r.body.warnings.some(w => w.field === 'contact' && /told apart by name/.test(w.why)) && r.body.student.email === '', J(r.body));
    const noEmailId = r.body.student.id;
    r = await ADD('a', { name: 'Only Name Two' });
    check('PA-18: a second student with no email is not a duplicate', r.status === 200);
    r = await ADD('a', { name: 'Name And Mobile', phone: '9811122233' });
    check('PA-13: name and mobile, no email — created, no missing-details warning', r.status === 200 && !r.body.warnings.some(w => w.field === 'contact'), J(r.body.warnings));
    r = await ADD('a', { name: 'Plus Ninety One', phone: '+91 98111 22244' });
    check('PA-11: +91 in front accepted and stored as +91…', r.status === 200 && r.body.student.phone === '+919811122244', J(r.body.student));

    const sumBefore = (await req('a', 'GET', '/api/staff/partners/summary')).body.agencies.find(x => x.id === id('AG'));
    const brdBefore = await BOARD();
    const full = { name: 'Full Fields Student', email: 'full' + S + '@example.com', phone: '9822233344', destination: 'Germany', ownerId: id('T1'), counsellorId: kavya.id, note: 'Sent on WhatsApp: 12th marks <img src=x onerror=alert(1)>' };
    r = await ADD('a', full);
    const fullId = r.body.student && r.body.student.id;
    check('PA-19: every field — created; the answer has the student and the agency’s new numbers',
      r.status === 200 && r.body.student.heldBy === 'Tara Team' && r.body.agency.open === sumBefore.open + 1 && r.body.agency.new30 === sumBefore.new30 + 1 && r.body.agency.lastNew >= sumBefore.lastNew, J(r.body.agency));
    const brd = await BOARD(), row = brd.students.find(x => x.id === fullId);
    check('PA-24: a normal Students row — destination, via QA Agency, Stage 1 of 7 Onboarding, Welcome call pending, the counsellor',
      row && row.destination === 'Germany' && row.partner && row.partner.agency === 'QA Agency' && row.source === 'partner' && row.stage7.stageIndex === 1 && row.stage7.of === 7 && row.stage7.stageLabel === 'Onboarding'
      && row.stage7.status.label === 'Welcome call pending' && row.counsellor && row.counsellor.id === kavya.id, J(row && { d: row.destination, p: row.partner, s: row.source, st: row.stage7 && [row.stage7.stageIndex, row.stage7.stageLabel, row.stage7.status.label] }));
    check('PA-25: the Open count rises by one', brd.counts.open === brdBefore.counts.open + 1, brdBefore.counts.open + ' → ' + brd.counts.open);
    check('PA-28: the agency’s note is the latest comment, by the staff member', row && row.latestComment && /^Sent on WhatsApp/.test(row.latestComment.text) && /Admin/.test(row.latestComment.by));
    check('PA-06/19: marked added by Glovels and never emailed', row && row.staffAdded && /Admin/.test(row.staffAdded.by) && row.noEmail === true);
    const file = (await req('a', 'GET', '/api/staff/student/' + fullId)).body;
    check('PA-29: the welcome-call task exists and is To do', (file.tasks || []).some(t => t.key === 'welcome' && t.status === 'open'), J((file.tasks || []).map(t => [t.key, t.status])));
    const act = (await req('a', 'GET', '/api/staff/student/' + fullId + '/stage')).body.activity || [];
    check('PA-21: Activity — added for QA Agency, by the admin', act.some(x => x.what === 'Added for agency' && x.to === 'QA Agency' && /Admin/.test(x.by)), J(act));
    const cm = (await req('a', 'GET', '/api/staff/student/' + fullId + '/comments')).body;
    check('PA-21: the note is a staff comment', J(cm).includes('Sent on WhatsApp'), J(cm).slice(0, 200));
    const pList = (await req('AGlog', 'GET', '/api/partner/students')).body;
    const pRow = (pList.students || []).find(x => x.id === fullId);
    check('PA-20: the agency sees the student in its own list, held by the person chosen', !!pRow && J(pRow).includes('Tara'), J(pRow).slice(0, 300));
    check('PA-20: …and the name-only students too', (pList.students || []).some(x => x.id === noEmailId));
    const myA = (await req('A', 'GET', '/api/staff/students')).body.students || [];
    check('PA-30: in the assigned counsellor’s students', myA.some(x => x.id === fullId));

    r = await ADD('a', { name: 'Nobody Yet', counsellorId: null, phone: '9833344455' });
    const nbId = r.body.student && r.body.student.id;
    const sum2 = (await req('a', 'GET', '/api/staff/partners/summary')).body.agencies.find(x => x.id === id('AG'));
    check('PA-22: "No counsellor yet" — under Need a counsellor, the count rises', r.status === 200 && !r.body.student.counsellor && r.body.agency.noCounsellor >= 1 && sum2.noCounsellor === r.body.agency.noCounsellor, J(r.body.agency));
    r = await req('a', 'PUT', '/api/staff/student/' + nbId + '/counsellor', { counsellorId: id('B') });
    check('PA-31: … and can be assigned from the Students list (the counsellor route)', r.status === 200);
    r = await ADD('A', { name: 'From A Naming B', counsellorId: id('B'), phone: '9844455566' });
    check('PA-40: Counsellor A naming Counsellor B — created with the account manager', r.status === 200 && r.body.student.counsellor && r.body.student.counsellor.id === kavya.id, J(r.body.student));
    r = await ADD('a', { name: '<b>Test</b>', note: '<img src=x onerror=alert(1)>', phone: '9855566677' });
    check('PA-41 (server): markup stored as typed', r.status === 200 && r.body.student.name === '<b>Test</b>');

    /* F. No email to the student (or the agency) */
    await sleep(800);
    const sentList = outbox().slice(mails0);
    const toStudents = sentList.filter(f => /full|mshared|noemail|invalid/i.test(f));
    const toAgency = sentList.filter(f => f.includes(made.AG.email.replace(/[^a-z0-9@._-]/gi, '_')));
    check('PA-32/36: nothing to the students, nothing to the agency', !toStudents.length && !toAgency.length, J(sentList));
    r = await req('a', 'PUT', '/api/staff/partners/' + id('AG') + '/manager', { counsellorId: id('B') });
    await req('a', 'PUT', '/api/staff/student/' + fullId + '/counsellor', { counsellorId: kavya.id });
    await req('a', 'PUT', '/api/staff/student/' + fullId + '/details', { email: 'full.moved' + S + '@example.com' });
    r = await req('a', 'POST', '/api/staff/students/' + fullId + '/invite');
    check('PA-37: a sign-in link for such a student is not emailed (the link is handed over)', r.status === 200 && r.body.suppressed === true && r.body.sent === false);
    await sleep(800);
    const later = outbox().slice(mails0).filter(f => /full/i.test(f));
    check('PA-33/34: manager change, counsellor change, email change, sign-in link — still nothing to the student', !later.length, J(later));
    await req('a', 'PUT', '/api/staff/partners/' + id('AG') + '/manager', { counsellorId: kavya.id });
    d = D(); const pastRow = d.prepare("SELECT value FROM content WHERE key = 'noEmailPast'").get(); d.close();
    check('PA-34: the address such a student had before stays blocked', !!pastRow && String(pastRow.value).includes('full' + S + '@example.com'), J(pastRow));
    r = await ADD('a', { name: 'Typed Invalid', email: 'x@no-email.glovels.invalid' });
    check('PA (safety): a reserved .invalid address is not an email address', r.status === 422 && r.body.field === 'email');
    /* PA-35: anything later or scheduled goes through the same check */
    d = D(); const flag = d.prepare('SELECT no_email, staff_added_by, staff_added_at FROM students WHERE id = ?').get(fullId); d.close();
    check('PA-35: the flag "Glovels does not email this student" is stored, with who and when', flag.no_email === 1 && /Admin/.test(flag.staff_added_by) && !!flag.staff_added_at, J(flag));

    /* G. No email */
    r = await req('a', 'POST', '/api/staff/students/' + noEmailId + '/invite');
    check('PA-37: no email — no sign-in link (422)', r.status === 422, r.status);
    r = await req('a', 'POST', '/api/staff/people/' + noEmailId + '/password');
    check('PA-37: no email — no password reset (422)', r.status === 422, r.status);
    const ne = (await req('a', 'GET', '/api/staff/student/' + noEmailId)).body;
    check('PA-37: the file says "" — never null or undefined', ne.student.email === '' && !/@no-email|undefined|null/.test(J(ne.student)), J(ne.student));
    r = await req('a', 'PUT', '/api/staff/student/' + noEmailId + '/details', { email: made.S1.email });
    check('PA-38: adding S-1’s email later is refused', r.status === 409 || r.status === 422);
    r = await req('a', 'PUT', '/api/staff/student/' + noEmailId + '/details', { name: 'Only Name One', email: '', phone: '' });
    check('PA-38: a no-email file can be saved without one', r.status === 200, J(r.body));
    r = await req('a', 'PUT', '/api/staff/student/' + noEmailId + '/details', { email: 'added.later' + S + '@example.com' });
    check('PA-38: a new email saves, and shows on the Students list', r.status === 200 && (await BOARD()).students.some(x => x.id === noEmailId && x.email === 'added.later' + S + '@example.com'));
    const login = await req('x2', 'POST', '/api/auth/login', { email: '', password: 'anything' });
    check('PA (safety): an empty email signs nobody in', login.status !== 200);

    /* H. The partner portal is unchanged */
    r = await req('AGlog', 'POST', '/api/partner/students', { name: 'Portal No Email' });
    check('PA-42: the agency’s own form still requires an email', r.status === 200 && r.body.added.length === 0 && /email/.test(J(r.body.rejected)), J(r.body));
    r = await req('AGlog', 'POST', '/api/partner/students', { name: 'Portal Student', email: 'portal' + S + '@example.com', phone: '9866677788' });
    check('PA-42: and works as before', r.status === 200 && r.body.added.length === 1);
    d = D(); const pf = d.prepare('SELECT no_email, staff_added_at FROM students WHERE email = ?').get('portal' + S + '@example.com'); d.close();
    check('PA-42: a portal student is not marked "added by Glovels"', pf && !pf.no_email && !pf.staff_added_at);

    /* ===================================================== screens */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const ctxOf = async (who, w) => {
      const c = await browser.newContext({ viewport: { width: w || 1500, height: 950 } });
      await c.addCookies(jar[who].split('; ').map(kv => ({ name: kv.split('=')[0], value: kv.split('=').slice(1).join('='), url: BASE })));
      return c;
    };
    const errs = [], dialogs = [];
    const txt = (p, sel) => p.$eval(sel, e => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
    const agencyPage = async (ctx, ag) => {
      const p = await ctx.newPage(); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', dl => { dialogs.push(dl.message()); dl.dismiss(); });
      await p.goto(BASE + '/ops#partners/' + id(ag || 'AG'), { waitUntil: 'domcontentloaded' });
      await until(async () => !!(await p.$('#parOne .phero h2')) && !(await p.$('#parOne .sk')), 15000);
      await p.evaluate(() => { window.__noReload = 1; });
      return p;
    };
    const ac = await ctxOf('a');
    let p = await agencyPage(ac);
    check('PA-01: the admin sees "+ Add a student" (gold, first) beside "See their n students"', !!(await p.$('#parAdd.gold + #parSee')) && /\+ Add a student/.test(await txt(p, '#parAdd')));
    check('PA-19: the agency page lists students the office added with "Added by Glovels"', /Full Fields Student\s*Added by Glovels/.test(await txt(p, '#parOne .pcols')));
    if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/agency.png' });
    await p.click('#parAdd');
    await until(async () => !!(await p.$('#paName')));
    if (process.env.SHOTS) { await sleep(300); await p.screenshot({ path: process.env.SHOTS + '/form.png' }); }
    const form = await txt(p, '#parDAdd');
    check('PA-04: "Add a student for QA Agency" with every field and the notice',
      /Add a student for QA Agency/.test(form) && ['Name', 'Email', 'Mobile', 'Where they want to go', 'Held by', 'Counsellor at Glovels', 'What the agency sent', 'Add another after this'].every(x => form.includes(x))
      && /No email goes to this student\.\s*They are QA Agency’s customer\. Glovels sends no welcome, no sign-in details and no counsellor notice\. The agency sees the student in its own list straight away\./.test(form)
      && /Kept on the file if given\. Never emailed by Glovels\./.test(form), form.slice(0, 400));
    check('PA-04: the notice cannot be dismissed', !(await p.$('#parDAdd .pnote button')));
    const cOpts = await p.$$eval('#paCoun option', o => o.map(x => [x.textContent, x.selected]));
    check('PA-05: admin — defaults to the account manager, can change, "No counsellor yet" offered', cOpts.some(x => /Kavya/.test(x[0]) && x[1]) && cOpts.some(x => x[0] === 'No counsellor yet') && cOpts.some(x => /Bina/.test(x[0])), J(cOpts));
    const held = await p.$$eval('#paHeld option', o => o.map(x => [x.textContent, x.selected]));
    check('Held by: the agency’s team, the owner by default', held[0][1] && /QA Agency/.test(held[0][0]) && held.some(x => /Tara/.test(x[0])) && held.some(x => /Tom/.test(x[0])), J(held));
    const dest = await p.$$eval('#paDest option', o => o.map(x => x.textContent));
    check('Where they want to go: the portal’s list plus "Not decided"', dest[0] === 'Not decided' && ['Germany', 'France', 'Canada', 'United Kingdom', 'Ireland', 'Poland', 'Spain', 'Italy'].every(x => dest.includes(x)), J(dest));
    /* PA-07 */
    await p.fill('#paName', 'Cancelled Person'); await p.click('#paCancel');
    check('PA-07: Cancel closes', !(await p.$eval('#parDAdd', x => x.open)));
    await p.click('#parAdd'); await until(async () => !!(await p.$('#paName')));
    check('PA-07: reopened empty, nothing created', await p.inputValue('#paName') === '' && !(await BOARD()).students.some(x => x.name === 'Cancelled Person'));
    /* validation in the form */
    await p.click('#paGo'); await sleep(200);
    check('PA-08: empty name — the error in the form, which stays open', await p.$eval('#parDAdd', x => x.open) && await txt(p, '#paNameE') === 'Enter the student’s name.');
    await p.fill('#paName', 'Form Student');
    check('PA-08: the error clears when the name is edited', await p.$eval('#paNameE', e => e.hidden));
    await p.fill('#paEmail', 'abc@x'); await p.fill('#paPhone', '12345'); await p.click('#paGo'); await sleep(200);
    check('PA-09/10: bad email and mobile — both errors shown, typed values kept', /^That is not an email address\./.test(await txt(p, '#paEmailE')) && /10-digit/.test(await txt(p, '#paPhoneE')) && await p.inputValue('#paEmail') === 'abc@x');
    await p.fill('#paEmail', made.S1.email.toUpperCase()); await p.fill('#paPhone', '');
    await until(async () => /Sam Direct/.test(await txt(p, '#paEmailE')), 5000);
    check('PA-15 (form): a taken email is refused as it is typed, saying whose', /a direct Glovels student/.test(await txt(p, '#paEmailE')));
    await p.click('#paGo'); await sleep(300);
    check('PA-15 (form): …and Add student does not create it', await p.$eval('#parDAdd', x => x.open) && !(await BOARD()).students.some(x => x.name === 'Form Student'));
    await p.fill('#paEmail', ''); await p.fill('#paPhone', made.P1.phone.slice(-10));
    await until(async () => /Priya PartnerOne/.test(await txt(p, '#paWarn')), 5000);
    check('PA-16 (form): P-1’s mobile — a warning names P-1', /Priya PartnerOne/.test(await txt(p, '#paWarn')));
    await p.fill('#paPhone', '');
    await until(async () => /told apart by name/.test(await txt(p, '#paWarn')), 5000);
    check('PA-12 (form): name only — the warning shows before saving', /told apart by name/.test(await txt(p, '#paWarn')));
    /* a full save from the form */
    const openBefore = Number(await txt(p, '.pstat b')), lastNewBefore = await txt(p, '.pchips');
    await p.fill('#paEmail', 'formstudent' + S + '@example.com'); await p.fill('#paPhone', '+91 9877766655');
    await p.selectOption('#paDest', 'Canada'); await p.selectOption('#paHeld', String(id('T2')));
    await p.fill('#paNote', 'Agency mail: <b>please call</b>');
    await p.click('#paGo');
    await until(async () => !(await p.$eval('#parDAdd', x => x.open)), 8000);
    await until(async () => /Form Student/.test(await txt(p, '#parOne .pcols')), 8000);
    check('PA-19: the form closes and says "<name> added to QA Agency · no email sent to the student"', /Form Student added to QA Agency · no email sent to the student/.test(await txt(p, '#parToast')) && /See in Students/.test(await txt(p, '#parToast')));
    check('PA-19: the student is on the agency page with "Added by Glovels"', /Form Student\s*Added by Glovels/.test(await txt(p, '#parOne .pcols')));
    check('PA-19: "open students" rose by one, without a reload', Number(await txt(p, '.pstat b')) === openBefore + 1 && await p.evaluate(() => window.__noReload === 1), openBefore + ' → ' + await txt(p, '.pstat b'));
    check('PA-19: "Last new student" says today', /Last new student: today/.test(await txt(p, '.pchips')), lastNewBefore);
    /* PA-23: add another */
    await p.click('#parAdd'); await until(async () => !!(await p.$('#paName')));
    await p.fill('#paName', 'Another One'); await p.fill('#paPhone', '9888877766'); await p.check('#paMore');
    await p.click('#paGo');
    await until(async () => /Another One added/.test(await txt(p, '#parToast')), 8000);
    check('PA-23: "Add another after this" — created, the form stays open and empty', await p.$eval('#parDAdd', x => x.open) && await p.inputValue('#paName') === '' && await p.inputValue('#paPhone') === '' && (await BOARD()).students.some(x => x.name === 'Another One'));
    await p.click('#paCancel');
    /* PA-24…27: the Students section, no reload */
    await p.click('#parToast button').catch(async () => { await p.evaluate(() => { location.hash = 'students'; }); });
    await until(async () => /Another One|Form Student/.test(await txt(p, '#stuRows')), 10000);
    const fsRow = await p.$$eval('#stuRows tr', trs => (trs.find(t => /Form Student/.test(t.textContent)) || {}).textContent || '');
    check('PA-24: Students — name, destination, via QA Agency, Stage 1 of 7 Onboarding, Welcome call pending, counsellor',
      /Form Student/.test(fsRow) && /Canada/.test(fsRow) && /via QA Agency/.test(fsRow) && /Onboarding/.test(fsRow) && /Welcome call pending/.test(fsRow) && /Kavya/.test(fsRow), fsRow.replace(/\s+/g, ' ').slice(0, 300));
    check('PA-28: the agency note is in the Comments column', /Agency mail: <b>please call<\/b>/.test(fsRow));
    check('PA-24: without reloading the page', await p.evaluate(() => window.__noReload === 1));
    /* Patch 355: these filters live in the More filters panel. */
    if (await p.$eval('#stuMore', e => e.hidden)) await p.click('#stuMoreBtn');
    const filt = async (sel, val) => { await p.selectOption(sel, val); await sleep(250); return p.$$eval('#stuRows tr', trs => trs.map(t => t.textContent)); };
    await p.evaluate(() => { const q = document.getElementById('stuQ'); q.value = ''; q.dispatchEvent(new Event('input', { bubbles: true })); });
    let rows = await filt('#stuPartner', String(id('AG')));
    check('PA-26: partner = QA Agency shows them', rows.some(t => /Form Student/.test(t)));
    rows = await filt('#stuPartner', String(id('AG2')));
    check('PA-27: partner = QA Agency Two does not', !rows.some(t => /Form Student/.test(t)));
    await filt('#stuPartner', '');
    rows = await filt('#stuSrc', 'partner');
    check('PA-26: source = partner shows them', rows.some(t => /Form Student/.test(t)));
    await filt('#stuSrc', '');
    rows = await filt('#stuCoun', String(kavya.id));
    check('PA-26: counsellor = Kavya shows them', rows.some(t => /Form Student/.test(t)));
    await filt('#stuCoun', '');
    rows = await filt('#stuStage', 'onboarding');
    check('PA-26: stage = Onboarding shows them', rows.some(t => /Form Student/.test(t)));
    await filt('#stuStage', '');
    await p.fill('#stuQ', 'Form Student'); await sleep(300);
    rows = await p.$$eval('#stuRows tr', trs => trs.map(t => t.textContent));
    check('PA-26: search finds them', rows.some(t => /Form Student/.test(t)));
    await p.close();

    /* Counsellor A and B on the agency page */
    const ka = await ctxOf('A');
    p = await agencyPage(ka);
    check('PA-02: Counsellor A (account manager) sees "+ Add a student"', !!(await p.$('#parAdd')));
    await p.click('#parAdd'); await until(async () => !!(await p.$('#paName')));
    check('PA-06: Counsellor A — the counsellor is shown and cannot be changed', !(await p.$('#paCoun')) && /Kavya/.test(await txt(p, '#paCounRo')));
    await p.click('#paCancel'); await p.close();
    const kb = await ctxOf('B');
    p = await kb.newPage(); p.on('pageerror', e => errs.push(e.message));
    await p.goto(BASE + '/ops#partners/' + id('AG'), { waitUntil: 'domcontentloaded' }); await sleep(2500);
    check('PA-03: Counsellor B — no "+ Add a student"', !(await p.$('#parAdd')));
    await p.close();

    /* PA-41: markup is text on the agency page, the list and the file */
    p = await agencyPage(ac);
    check('PA-41: <b>Test</b> is text on the agency page', /<b>Test<\/b>/.test(await txt(p, '#parOne .pcols')) && !(await p.$('#parOne .pcols li b b')));
    await p.evaluate(() => { location.hash = 'students'; });
    await until(async () => /&lt;|<b>Test<\/b>/.test(await txt(p, '#stuRows')), 10000);
    check('PA-41: …and in the Students list, note included, with no pop-up', /<b>Test<\/b>/.test(await txt(p, '#stuRows')) && /<img src=x onerror=alert\(1\)>/.test(await txt(p, '#stuRows')) && !dialogs.length, J(dialogs));
    await p.close();

    /* PA-37: the file of a student with no email */
    const nid = (await BOARD()).students.find(x => x.name === 'Only Name Two').id;
    p = await ac.newPage(); p.on('pageerror', e => errs.push(e.message));
    await p.goto(BASE + '/counsellor?student=' + nid, { waitUntil: 'domcontentloaded' });
    await until(async () => !!(await p.$('#sfRoot .sf-who h3')), 15000);
    const head = await txt(p, '.sf-band'), prof = await txt(p, '#sfs-profile');
    check('PA-37: header and Profile show no email; nothing reads undefined or null', !/@|undefined|null/.test(head) && /Email\s*Not given/.test(prof) && !/undefined|null|no-email/.test(prof), head.slice(0, 200));
    check('PA-37: "No emails from Glovels" on the header', /No emails from Glovels/.test(head));
    const acct = await p.$$eval('#sfAcctM button', b => b.map(x => [x.textContent, x.disabled]));
    check('PA-37: Send sign-in link and Reset password are disabled', acct.length === 2 && acct.every(x => x[1]) && !(await p.$('#inviteLink')) && !(await p.$('#pwReset')), J(acct));
    await until(async () => /Added by/.test(await txt(p, '#s7Act')), 8000);
    check('PA-21: Activity reads "Added by <staff> on behalf of QA Agency"', /Added by Glovels Admin on behalf of QA Agency/.test(await txt(p, '#s7Act')), (await txt(p, '#s7Act')).slice(0, 200));
    /* PA-38 in the dialog: the email may stay empty */
    await p.click('#sfEditDet'); await until(async () => await p.$eval('#sfD', x => x.open));
    await p.fill('#sfD [name="name"]', 'Only Name Two B'); await p.click('#sfDs');
    await until(async () => /Only Name Two B/.test(await txt(p, '.sf-who h3')), 8000);
    check('PA-38: Edit saves a no-email file without asking for an email', await txt(p, '.sf-who h3') === 'Only Name Two B');
    await p.close();

    /* PA-20 in the portal */
    const pc = await ctxOf('AGlog');
    p = await pc.newPage(); p.on('pageerror', e => errs.push(e.message));
    await p.goto(BASE + '/partner', { waitUntil: 'domcontentloaded' });
    await until(async () => /Form Student/.test(await p.evaluate(() => document.body.innerText)), 12000);
    const ptxt = await p.evaluate(() => document.body.innerText);
    check('PA-20: the agency’s portal lists the student', /Form Student/.test(ptxt) && /Only Name One/.test(ptxt));
    check('PA-37: the portal shows no "undefined"/"null"/stand-in for a student with no email', !/undefined|no-email\.glovels|\bnull\b/.test(ptxt));
    await p.close();
    check('no script errors', !errs.length, errs.slice(0, 3).join(' | '));
  } catch (e) {
    bad.push('the test itself threw: ' + (e && e.stack || e));
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  ok.forEach(n => console.log('  ok   ' + n));
  bad.forEach(n => console.log('  FAIL ' + n));
  console.log('\npartneraddtest: ' + ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
