/**
 * Patch 350: EDIT STUDENT DETAILS on the student file (owner's change
 * request, 8 Dec). Test ids ED-xx.
 *
 *   Accounts: QA Admin (admin@glovels.com), Counsellor A (kavya, owns S-02),
 *   Counsellor B (owns S-06), Counsellor C (a country admin for Germany, who
 *   can see S-02 but may not edit it).
 *
 *   CHROME=/usr/bin/google-chrome node tests/studentdetailstest.js
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = '/home/claude/glovels/build';
const PORT = 8350;
const BASE = 'http://localhost:' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + note : ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = x => JSON.stringify(x);
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };

const jar = {}, ips = {}; let ipn = 1;
async function req(who, method, p, body) {
  ips[who] = ips[who] || ('10.150.' + (ipn++) + '.9');
  const h = { 'content-type': 'application/json', 'x-forwarded-for': ips[who] };
  if (jar[who]) h.cookie = jar[who];
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (set.length) jar[who] = set.map(c => c.split(';')[0]).join('; ');
  let j = {}; try { j = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body: j };
}

(async () => {
  const dir = '/tmp/db-studentdetails-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off', GUARD: 'off' }) });
  let browser = null;
  const outbox = () => { try { return fs.readdirSync(path.join(dir, 'outbox')); } catch (e) { return []; } };
  const mailText = f => fs.readFileSync(path.join(dir, 'outbox', f), 'utf8').replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  try {
    for (let i = 0; i < 90; i++) { await sleep(400); try { if ((await req('x', 'GET', '/api/health')).status === 200) break; } catch (e) { /* not up yet */ } }
    await req('a', 'POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    await req('A', 'POST', '/api/auth/login', { email: 'kavya@glovels.com', password: 'glovels123' });
    const kavya = ((await req('a', 'GET', '/api/staff/counsellors')).body.counsellors || []).find(c => c.email === 'kavya@glovels.com');

    const S = String(Date.now()).slice(-6), made = {}, PW = 'pw-real-' + S + '-x';
    async function mk(tag, name) {
      const email = 'ed' + tag.toLowerCase() + S + '@example.com';
      await req(tag, 'POST', '/api/auth/signup', { name, email, phone: '97' + String(10 + Object.keys(made).length) + S, password: PW, terms: true });
      const people = (await req('a', 'GET', '/api/staff/students')).body.students || [];
      made[tag] = { id: (people.find(x => x.email === email) || {}).id, email };
      return made[tag].id;
    }
    await mk('S02', 'Priya Sharma'); await mk('S06', 'Rahul Verma'); await mk('S07', 'Meera Iyer'); await mk('S08', 'Lead Converted');
    await mk('B', 'Bina CounsellorB'); await mk('C', 'Cara CountryAdmin');
    const id = t => made[t].id;
    const dbx = new DatabaseSync(path.join(dir, 'glovels.db'));
    dbx.prepare("UPDATE students SET role = 'counsellor' WHERE id = ?").run(id('B'));
    dbx.prepare("UPDATE students SET role = 'counsellor', scope = 'DE', manager = 1 WHERE id = ?").run(id('C'));
    dbx.prepare("INSERT OR REPLACE INTO profiles (student_id, data, updated_at) VALUES (?, ?, ?)").run(id('S02'), JSON.stringify({ g_country: 'Germany', firstName: 'Priya', lastName: 'Sharma', fullName: 'Priya Sharma', email: made.S02.email, phone: '+9197' + '10' + S }), new Date().toISOString());
    const leadId = Number(dbx.prepare("INSERT INTO enquiries (name, phone, email, consent, source, status, student_id, created_at, updated_at) VALUES ('Lead Converted', '919876600099', ?, 'web', 'web', 'converted', ?, ?, ?)")
      .run(made.S08.email, id('S08'), new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
    dbx.close();
    await req('B', 'POST', '/api/auth/login', { email: made.B.email, password: PW });
    await req('C', 'POST', '/api/auth/login', { email: made.C.email, password: PW });
    const B = ((await req('a', 'GET', '/api/staff/counsellors')).body.counsellors || []).find(c => c.id === id('B'));
    for (const t of ['S02', 'S07', 'S08']) await req('a', 'PUT', '/api/staff/student/' + id(t) + '/counsellor', { counsellorId: kavya.id });
    await req('a', 'PUT', '/api/staff/student/' + id('S06') + '/counsellor', { counsellorId: id('B') });
    const PUT = (who, t, body) => req(who, 'PUT', '/api/staff/student/' + id(t) + '/details', body);
    const ACT = async t => ((await req('a', 'GET', '/api/staff/student/' + id(t) + '/stage')).body.activity || []);
    const REC = async (who, t) => (await req(who, 'GET', '/api/staff/student/' + id(t))).body;

    /* ============================================================ server */
    check('setup: Counsellor B exists and is offered', !!B, J(B));
    let r = await PUT('A', 'S06', { name: 'Hacked Name' });
    check('ED-20: Counsellor A replaying a save on S-06 (B’s) gets 403, nothing changes', r.status === 403 && (await REC('a', 'S06')).student.name === 'Rahul Verma', r.status);
    r = await PUT('C', 'S02', { name: 'Country Admin Edit' });
    check('ED: a country admin who can see S-02 may not edit its details (403)', r.status === 403 && (await REC('a', 'S02')).student.name === 'Priya Sharma', r.status);
    check('ED: the file says who may edit — Counsellor A yes on S-02, the country admin no, the admin yes',
      (await REC('A', 'S02')).canEditDetails === true && (await REC('C', 'S02')).canEditDetails === false && (await REC('a', 'S02')).canEditDetails === true);
    r = await PUT('A', 'S02', { counsellorId: id('B') });
    check('ED-21: Counsellor A sending a counsellor in the details save — ignored (nothing changes)', r.status === 200 && r.body.unchanged === true && (await REC('a', 'S02')).counsellor.id === kavya.id, J(r.body));
    r = await req('A', 'PUT', '/api/staff/student/' + id('S02') + '/counsellor', { counsellorId: id('B') });
    check('ED-21: … and the counsellor route refuses a counsellor (403)', r.status === 403 && (await REC('a', 'S02')).counsellor.id === kavya.id, r.status);

    r = await PUT('A', 'S02', { name: '   ' });
    check('ED-05 (server): an empty name is refused with the spec’s words', r.status === 422 && r.body.field === 'name' && r.body.error === 'Enter the student’s full name.', J(r.body));
    r = await PUT('A', 'S02', { name: 'P' });
    check('ED (server): a one-letter name is refused', r.status === 422 && r.body.field === 'name');
    r = await PUT('A', 'S02', { name: 'x'.repeat(81) });
    check('ED (server): an 81-character name is refused', r.status === 422 && r.body.field === 'name');
    r = await PUT('A', 'S02', { email: 'not-an-email' });
    check('ED-06 (server): a bad email is refused', r.status === 422 && r.body.field === 'email' && /valid email/.test(r.body.error), J(r.body));
    r = await PUT('A', 'S02', { phone: '98ab76' });
    check('ED-07 (server): a mobile with letters is refused, asking for the country code', r.status === 422 && r.body.field === 'phone' && /country code/.test(r.body.error), J(r.body));
    r = await PUT('A', 'S02', { phone: '+49 123' });
    check('ED (server): a mobile under 8 digits is refused', r.status === 422 && r.body.field === 'phone');
    r = await PUT('A', 'S02', { phone: '12345678' });
    check('ED (server): a mobile without its country code is refused (an Indian 10-digit is the exception)', r.status === 422 && r.body.field === 'phone');
    r = await PUT('A', 'S02', { email: made.S06.email.toUpperCase() });
    check('ED-10 (server): another student’s email (any case) is refused, naming them', r.status === 409 || r.status === 422 ? r.body.error === 'This email already belongs to another student (Rahul Verma). One email can have only one student account.' : false, J(r.body));
    r = await PUT('A', 'S02', { email: 'kavya@glovels.com' });
    check('ED (server): a staff sign-in email is refused too', (r.status === 409 || r.status === 422) && r.body.field === 'email', J(r.body));
    const actBefore = (await ACT('S02')).length;
    r = await PUT('A', 'S02', { name: 'Priya Sharma', email: made.S02.email, phone: (await REC('a', 'S02')).student.phone });
    check('ED-23 (server): nothing changed — nothing written', r.status === 200 && r.body.unchanged === true && (await ACT('S02')).length === actBefore, J(r.body));

    await req('s-old', 'POST', '/api/auth/login', { email: made.S02.email, password: PW });
    const sessionBefore = (await req('s-old', 'GET', '/api/auth/me')).status;
    await req('x', 'POST', '/api/auth/forgot', { email: made.S02.email });
    const mailsBefore = outbox().length;
    const newEmail = 'priya.new' + S + '@Example.com';
    r = await PUT('A', 'S02', { name: 'Priya  K  Sharma', email: newEmail, phone: '+44 7700 900123' });
    check('ED-22: name, email and mobile in one save', r.status === 200 && J(r.body.changed) === J(['name', 'email', 'phone']) && r.body.student.email === newEmail.toLowerCase() && r.body.student.name === 'Priya K Sharma' && r.body.student.phone === '+447700900123', J(r.body));
    const a1 = (await ACT('S02')).slice(0, 3);
    check('ED-22: three Activity entries — who, when, from, to',
      a1.length === 3 && a1.every(x => /Kavya/.test(x.by) && x.at)
      && a1.some(x => x.what === 'Name changed' && x.from === 'Priya Sharma' && x.to === 'Priya K Sharma')
      && a1.some(x => x.what === 'Email changed' && x.from === made.S02.email && x.to === newEmail.toLowerCase())
      && a1.some(x => x.what === 'Mobile changed' && x.to === '+447700900123'), J(a1));
    await sleep(600);
    const fresh = outbox().slice(mailsBefore);
    const toOld = fresh.filter(f => f.includes(made.S02.email.replace(/[^a-z0-9@._-]/gi, '_')));
    const toNew = fresh.filter(f => f.includes(newEmail.toLowerCase().replace(/[^a-z0-9@._-]/gi, '_')));
    check('ED-12: one notice at the old address and one at the new', toOld.length === 1 && toNew.length === 1, J(fresh));
    check('ED-12: the new address is told the password has not changed', toNew.length && /password has not changed/i.test(mailText(toNew[0])));
    check('ED-12: the old address is told THAT it changed, never the new address', toOld.length && /has been changed/i.test(mailText(toOld[0])) && !mailText(toOld[0]).toLowerCase().includes('priya.new'));
    const dR = new DatabaseSync(path.join(dir, 'glovels.db'));
    const liveLinks = dR.prepare('SELECT COUNT(*) n FROM password_resets WHERE student_id = ? AND used = 0').get(id('S02')).n;
    const liveSess = dR.prepare('SELECT COUNT(*) n FROM sessions WHERE student_id = ?').get(id('S02')).n; dR.close();
    check('ED-11: an email change spends every sign-in link and ends every session', liveLinks === 0 && liveSess === 0 && sessionBefore === 200 && (await req('s-old', 'GET', '/api/auth/me')).body.user == null, J({ liveLinks, liveSess, sessionBefore }));
    let lg = await req('s-old', 'POST', '/api/auth/login', { email: made.S02.email, password: PW });
    check('ED-11: the old email no longer signs in', lg.status !== 200, lg.status);
    lg = await req('s-new', 'POST', '/api/auth/login', { email: newEmail.toUpperCase(), password: PW });
    check('ED-11: the new email signs in with the same password (any case)', lg.status === 200, lg.status);
    const me = (await req('s-new', 'GET', '/api/auth/me')).body;
    check('ED-04: the student’s own account shows the new name and email', J(me).includes('Priya K Sharma') && J(me).includes(newEmail.toLowerCase()), J(me).slice(0, 300));
    const d1 = new DatabaseSync(path.join(dir, 'glovels.db'));
    const prof = JSON.parse(d1.prepare('SELECT data FROM profiles WHERE student_id = ?').get(id('S02')).data); d1.close();
    check('ED-04: their profile follows (first name kept, the rest as last; full name, mobile, email)', prof.firstName === 'Priya' && prof.lastName === 'K Sharma' && prof.fullName === 'Priya K Sharma' && prof.phone === '+447700900123' && prof.email === newEmail.toLowerCase(), J(prof));
    /* A later profile save by the student keeps the new name and number. */
    await req('s-new', 'PUT', '/api/profile', { profile: { g_intake: 'Winter 2027' } });
    check('ED-04: the student’s next profile save does not put the old name back', (await REC('a', 'S02')).student.name === 'Priya K Sharma' && (await REC('a', 'S02')).student.phone === '+447700900123');
    const thread = (await REC('a', 'S02')).activity || [];
    check('ED: the student is told on their thread (sign in with the new email)', thread.some(x => /new email/.test(x.t || '')), J(thread.slice(0, 2)));

    r = await PUT('A', 'S02', { phone: '' });
    check('ED-09 (server): the mobile can be cleared', r.status === 200 && r.body.student.phone === '' && (await ACT('S02'))[0].to === 'No mobile', J(r.body));
    r = await PUT('a', 'S02', { name: '<b>Test</b>' });
    check('ED-24 (server): markup in the name is stored as typed', r.status === 200 && r.body.student.name === '<b>Test</b>');
    r = await PUT('a', 'S02', { name: 'Priya K Sharma', phone: '9876543210' });
    check('ED (server): an admin may edit; a ten-digit Indian mobile is stored with +91', r.status === 200 && r.body.student.phone === '+919876543210', J(r.body));

    r = await PUT('a', 'S08', { email: 'lead.moved' + S + '@example.com' });
    const lead = (await req('a', 'GET', '/api/staff/lead/' + leadId)).body.lead || {};
    check('ED-26: the converted lead stays linked after an email change', r.status === 200 && Number(lead.studentId) === id('S08') && /convert/i.test(J(lead.status)), J({ s: lead.studentId, st: lead.status }));

    r = await req('a', 'PUT', '/api/staff/student/' + id('S07') + '/counsellor', { counsellorId: id('B') });
    const aList = (await req('A', 'GET', '/api/staff/students')).body.students || [], bList = (await req('B', 'GET', '/api/staff/students')).body.students || [];
    check('ED-16: S-07 moves to B’s list and leaves A’s', r.status === 200 && bList.some(x => x.id === id('S07')) && !aList.some(x => x.id === id('S07')));
    check('ED-16: … with a "Counsellor changed" Activity entry', (await ACT('S07')).some(x => x.what === 'Counsellor changed' && /Kavya/.test(x.from) && /Bina/.test(x.to)), J((await ACT('S07'))[0]));
    r = await PUT('A', 'S07', { name: 'Not Yours Now' });
    check('ED: once moved, A may not edit S-07 (403)', r.status === 403);

    /* a closed file: no Edit, and the route refuses */
    const dC = new DatabaseSync(path.join(dir, 'glovels.db')); dC.prepare("UPDATE students SET status = 'left' WHERE id = ?").run(id('S08')); dC.close();
    r = await PUT('a', 'S08', { name: 'Closed Edit' });
    check('ED: a closed file is not edited (409), and offers no Edit', r.status === 409 && (await REC('a', 'S08')).canEditDetails === false, r.status);
    const dO = new DatabaseSync(path.join(dir, 'glovels.db')); dO.prepare("UPDATE students SET status = 'active' WHERE id = ?").run(id('S08')); dO.close();
    /* a student who never chose a password gets a link at the new address */
    const dM = new DatabaseSync(path.join(dir, 'glovels.db')); dM.prepare('UPDATE students SET must_change = 1 WHERE id = ?').run(id('S08')); dM.close();
    const mb2 = outbox().length;
    await PUT('a', 'S08', { email: 'lead.again' + S + '@example.com' }); await sleep(500);
    const nm2 = outbox().slice(mb2).filter(f => f.includes('lead.again'));
    check('ED-12: a student who never set a password gets a set-password link at the new address', nm2.length === 1 && /login\?token=/.test(mailText(nm2[0])));

    /* ============================================================ the screen */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const ctxOf = async (who, w) => {
      const c = await browser.newContext({ viewport: { width: w || 1500, height: 950 } });
      await c.addCookies(jar[who].split('; ').map(kv => ({ name: kv.split('=')[0], value: kv.split('=').slice(1).join('='), url: BASE })));
      return c;
    };
    const errs = [];
    const txt = (p, sel) => p.$eval(sel, e => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
    const open = async (ctx, t) => {
      const p = await ctx.newPage(); p.on('pageerror', e => errs.push(e.message));
      await p.goto(BASE + '/counsellor?student=' + id(t), { waitUntil: 'domcontentloaded' });
      await until(async () => !!(await p.$('#sfRoot .sf-who h3')), 15000);
      await p.evaluate(() => { window.__noReload = 1; });
      return p;
    };
    const ka = await ctxOf('A');
    let p = await open(ka, 'S02');
    check('ED-01: Counsellor A sees Edit beside the name on S-02', !!(await p.$('.sf-nm #sfEditDet')));
    await p.click('#sfEditDet');
    await until(async () => await p.$eval('#sfD', d => d.open).catch(() => false));
    check('ED-01: the dialog is "Edit student details" with the current values',
      /Edit student details/.test(await txt(p, '#sfDh')) && await p.inputValue('#sfD [name="name"]') === 'Priya K Sharma'
      && await p.inputValue('#sfD [name="email"]') === newEmail.toLowerCase() && await p.inputValue('#sfD [name="phone"]') === '+919876543210');
    const roText = await txt(p, '#sfD .g');
    check('ED-02: Student ID and Package are read-only; the counsellor is read-only text for a counsellor',
      roText.includes('Student ID' + id('S02')) && /Package\s*No package/.test(roText) && !(await p.$('#sfD select[name="cid"]')) && /Counsellor\s*Kavya/.test(roText), roText);
    check('ED: Cancel and Save changes', /Cancel/.test(await txt(p, '#sfD .f')) && /Save changes/.test(await txt(p, '#sfD .f')));
    /* ED-23: nothing changed — closes, writes nothing */
    let n0 = (await ACT('S02')).length;
    await p.click('#sfDs');
    await until(async () => !(await p.$eval('#sfD', d => d.open)));
    await sleep(500);
    check('ED-23: Save with nothing changed closes and writes nothing', !(await p.$eval('#sfD', d => d.open)) && (await ACT('S02')).length === n0);
    /* ED-05/06/07: errors inside the dialog */
    await p.click('#sfEditDet');
    await p.fill('#sfD [name="name"]', '');
    await p.fill('#sfD [name="phone"]', '12ab');
    await p.click('#sfDs');
    await sleep(300);
    check('ED-05: an empty name — the error in the dialog, which stays open', await p.$eval('#sfD', d => d.open) && await txt(p, '#sfDe-name') === 'Enter the student’s full name.');
    check('ED-07: a bad mobile — the error asks for the country code, typed value kept', /country code/.test(await txt(p, '#sfDe-phone')) && await p.inputValue('#sfD [name="phone"]') === '12ab');
    await p.type('#sfD [name="name"]', 'P');
    check('ED-08: an error clears when its box is edited (the other stays)', (await p.$eval('#sfDe-name', e => e.hidden)) && !(await p.$eval('#sfDe-phone', e => e.hidden)));
    await p.fill('#sfD [name="name"]', 'Priya K Sharma'); await p.fill('#sfD [name="phone"]', '+919876543210');
    await p.fill('#sfD [name="email"]', 'nope');
    await p.click('#sfDs'); await sleep(200);
    check('ED-06: a bad email — the error in the dialog', /valid email/.test(await txt(p, '#sfDe-email')));
    await p.fill('#sfD [name="email"]', made.S06.email.toUpperCase());
    check('ED-13: the warning shows as soon as the email differs', !(await p.$eval('#sfDw', e => e.hidden)) && /signs in/.test(await txt(p, '#sfDw')));
    await p.click('#sfDs');
    await until(async () => !(await p.$eval('#sfDe-email', e => e.hidden)));
    check('ED-10: another student’s email — the server’s error under the email, dialog open, value kept',
      await txt(p, '#sfDe-email') === 'This email already belongs to another student (Rahul Verma). One email can have only one student account.' && await p.$eval('#sfD', d => d.open) && await p.inputValue('#sfD [name="email"]') === made.S06.email.toUpperCase());
    await p.fill('#sfD [name="email"]', newEmail.toLowerCase());
    check('ED-13: back to the same email — no warning', await p.$eval('#sfDw', e => e.hidden));
    /* a real save: name and mobile; the page repaints without a reload */
    await p.fill('#sfD [name="name"]', 'Priya Kumari Sharma');
    await p.fill('#sfD [name="phone"]', '+49 151 23456789');
    await p.click('#sfDs');
    await until(async () => /Priya Kumari Sharma/.test(await txt(p, '.sf-who h3')), 8000);
    check('ED-03: the header band shows the new name at once', await txt(p, '.sf-who h3') === 'Priya Kumari Sharma');
    check('ED-03: the header’s mobile chip updates', /\+4915123456789/.test(await txt(p, '.sf-band .sf-meta')));
    check('ED-03: the Profile section’s Mobile updates', /Mobile\s*\+4915123456789/.test(await txt(p, '#sfs-profile .sf-prof')));
    await until(async () => /Priya Kumari Sharma/.test(await txt(p, '[data-open="' + id('S02') + '"]')));
    check('ED-03: the student list row updates', /Priya Kumari Sharma/.test(await txt(p, '[data-open="' + id('S02') + '"]')));
    check('ED-03: … without reloading the page', await p.evaluate(() => window.__noReload === 1));
    await until(async () => /Name changed/.test(await txt(p, '#s7Act')), 6000);
    check('ED-22: the Activity tab lists the change', /Name changed/.test(await txt(p, '#s7Act')) && /Mobile changed/.test(await txt(p, '#s7Act')));
    /* ED-09: clear the mobile */
    await p.click('#sfEditDet'); await p.fill('#sfD [name="phone"]', ''); await p.click('#sfDs');
    await until(async () => /No mobile/.test(await txt(p, '.sf-band .sf-meta')));
    check('ED-09: clearing the mobile — "No mobile" in the header, "Not given" in Profile', /No mobile/.test(await txt(p, '.sf-band .sf-meta')) && /Mobile\s*Not given/.test(await txt(p, '#sfs-profile .sf-prof')));
    /* ED-25: the package chip goes to Orders & money */
    await p.evaluate(() => { const s = document.querySelector('#sfs-money'); window.__moneyTop0 = s.getBoundingClientRect().top; });
    await p.click('.sf-pkg');
    await sleep(1200);
    const mv = await p.evaluate(() => {
      const s = document.querySelector('#sfs-money').getBoundingClientRect();
      let sc = document.scrollingElement, atEnd = false;
      for (let e = document.querySelector('#sfRoot').parentElement; e && e !== document.body; e = e.parentElement) { const o = getComputedStyle(e).overflowY; if ((o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight + 2) { sc = e; break; } }
      atEnd = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4;
      return { top: s.top, bottom: s.bottom, vh: window.innerHeight, atEnd, focus: document.activeElement && document.activeElement.id };
    });
    check('ED-25: the package chip scrolls to Orders & money', mv.top < mv.vh && mv.top > -50 && (mv.top < 400 || mv.atEnd) && await p.evaluate(() => window.__moneyTop0) > mv.top && mv.focus === 'sfh-money', J(mv));
    check('ED-25: the package chip is a button', await p.$eval('.sf-pkg', e => e.tagName) === 'BUTTON');
    await p.close();

    /* the country admin: can see S-02, no Edit */
    const kc = await ctxOf('C');
    p = await open(kc, 'S02');
    check('ED-19: someone who may not edit sees no Edit button', !(await p.$('#sfEditDet')));
    await p.close();

    /* the admin: the counsellor box, Unassigned, markup as text */
    const ac = await ctxOf('a');
    p = await open(ac, 'S06');
    await p.click('#sfEditDet');
    await until(async () => (await p.$$('#sfD select[name="cid"] option')).length > 2);
    const opts = await p.$$eval('#sfD select[name="cid"] option', o => o.map(x => x.textContent));
    check('ED-15: the admin gets a counsellor dropdown with Unassigned', opts[0] === 'Unassigned' && opts.some(x => /Bina/.test(x)) && opts.some(x => /Kavya/.test(x)), J(opts));
    await p.selectOption('#sfD select[name="cid"]', String(kavya.id));
    await p.click('#sfDs');
    await until(async () => /Kavya/.test(await txt(p, '.sf-band .sf-meta')));
    check('ED-16: the admin moves S-06 to Kavya; the header says so', /Counsellor\s*Kavya Menon/.test(await txt(p, '.sf-band .sf-meta')), await txt(p, '.sf-band .sf-meta'));
    check('ED-16: … and S-06 is in Kavya’s list', ((await req('A', 'GET', '/api/staff/students')).body.students || []).some(x => x.id === id('S06')));
    await p.click('#sfEditDet');
    await until(async () => (await p.$$('#sfD select[name="cid"] option')).length > 2);
    await p.selectOption('#sfD select[name="cid"]', '');
    await p.fill('#sfD [name="name"]', '<b>Test</b>');
    await p.click('#sfDs');
    await until(async () => /Unassigned/.test(await txt(p, '.sf-band .sf-meta')));
    check('ED-18: Unassigned shows "Unassigned" in the header', /Counsellor\s*Unassigned/.test(await txt(p, '.sf-band .sf-meta')));
    check('ED-24: <b>Test</b> as the name is shown as text', await txt(p, '.sf-who h3') === '<b>Test</b>' && !(await p.$('.sf-who h3 b')));
    const a6 = await ACT('S06');
    check('ED-17: a counsellor change and a name change in one save — both in Activity', a6.some(x => x.what === 'Counsellor changed' && x.to === 'Unassigned') && a6.some(x => x.what === 'Name changed' && x.to === '<b>Test</b>'));
    await p.close();

    /* a phone-width dialog */
    const narrow = await ctxOf('a', 380);
    p = await open(narrow, 'S06');
    await p.click('#sfEditDet');
    const fits = await p.$eval('#sfD', d => d.getBoundingClientRect().width <= window.innerWidth && d.scrollWidth <= d.clientWidth + 1);
    check('ED: the dialog fits a phone screen', fits);
    await p.keyboard.press('Escape');
    check('ED: Esc closes the dialog', !(await p.$eval('#sfD', d => d.open)));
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
  console.log('\nstudentdetailstest: ' + ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
