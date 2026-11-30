/**
 * Patch 331: counsellors' check-in, check-out, idle check-out and sign-ins.
 *
 * Part 1 drives server/attendance.js directly with a small stand-in for the
 * database, so the clock can be moved (the ten-minute idle check-out).
 * Part 2 boots its own server and uses the screens: an admin sets the office,
 * a counsellor on an iPhone is asked to check in, checks in at the office,
 * checks out from home; the register shows both, with the devices; nobody but
 * a counsellor can check in and nobody but an admin can read the register.
 *
 *   node attendancetest.js        (port 8331)
 */
const { chromium, devices } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const A = require(path.join(ROOT, 'server/attendance.js'));
const PORT = Number(process.env.PORT || 8331);
let pass = 0, fail = 0;
const check = (n, c, note) => { c ? pass++ : fail++; console.log((c ? '  ✓ ' : '  ✗ ') + n + (c || note == null ? '' : ' — ' + String(note).slice(0, 300))); };
const wait = ms => new Promise(r => setTimeout(r, ms));

/* ------------------------------------------------------------ part 1 */
{
  const store = {};
  const db = { content: k => (k in store ? JSON.parse(store[k]) : null), setContent: (k, v) => { store[k] = JSON.stringify(v); } };
  const me = { id: 7, name: 'Kavya Menon' };
  const MAD = { lat: 17.4483, lng: 78.3915 };
  A.setOffice(db, { name: 'Office (Madhapur)', lat: MAD.lat, lng: MAD.lng, radius: 200, addThisNetwork: true }, { name: 'Admin' }, '203.0.113.9');
  const t0 = Date.parse('2026-11-30T04:00:00Z');          // 09:30 IST
  const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
  let r = A.check(db, me, 'in', { ua: MAC, ip: '10.0.0.5', loc: { lat: 17.4489, lng: 78.3921, acc: 25 } }, t0);
  check('check-in inside the office radius is "office"', r.status === 200 && r.stamp.where.place === 'office' && r.stamp.device.kind === 'Desktop', JSON.stringify(r.stamp && r.stamp.where));
  check('a second check-in while checked in is refused', A.check(db, me, 'in', { ua: MAC }, t0 + 1000).status === 409);
  check('the exact coordinates are not kept', !JSON.stringify(store).includes('17.4489'));
  A.beat(db, me, t0 + 5 * 60000, t0 + 5 * 60000);
  check('still checked in after 9 minutes without use', A.sweep(db, t0 + 14 * 60000) === 0 && A.today(db, me, t0 + 14 * 60000).open);
  check('after 10 minutes without use the session is closed', A.sweep(db, t0 + 15 * 60000 + 1000) === 1);
  const td = A.today(db, me, t0 + 16 * 60000);
  check('…at the last moment of use, marked idle', !td.open && td.sessions[0].out.at === new Date(t0 + 5 * 60000).toISOString() && td.sessions[0].out.auto === 'idle', JSON.stringify(td.sessions[0].out));
  check('and the day says it was an idle check-out (the site asks again)', td.idleOutAt === new Date(t0 + 5 * 60000).toISOString());
  r = A.check(db, me, 'in', { ua: PHONE, ip: '49.36.1.1', loc: { lat: 17.385, lng: 78.4867, acc: 15 } }, t0 + 20 * 60000);
  check('checking in again from home on a phone says how far away', r.status === 200 && r.stamp.where.place === 'away' && /km from the office/.test(r.stamp.where.said) && r.stamp.device.kind === 'Phone', JSON.stringify(r.stamp.where));
  r = A.check(db, me, 'out', { ua: PHONE, ip: '203.0.113.9', loc: { denied: true } }, t0 + 80 * 60000);
  check('location refused but on the office network: office (by network)', r.status === 200 && r.stamp.where.place === 'office' && r.stamp.where.how === 'network', JSON.stringify(r.stamp.where));
  r = A.check(db, me, 'out', { ua: PHONE }, t0 + 81 * 60000);
  check('checking out twice is refused', r.status === 409);
  A.login(db, me, { ua: PHONE, ip: '203.0.113.9' }, t0 + 82 * 60000);
  const reg = A.register(db, '2026-11', [{ id: 7, name: 'Kavya Menon' }]);
  const row = reg.rows[0];
  check('the register has the day with both sessions and the minutes worked', row && row.sessions.length === 2 && row.minutes === 5 + 60 && row.idleOuts === 1, JSON.stringify(row && [row.sessions.length, row.minutes, row.idleOuts]));
  check('and the sign-in with its device and the office network', row && row.logins.length === 1 && row.logins[0].device.kind === 'Phone' && row.logins[0].where === 'office');
  check('devices used that day', row && row.devices.includes('Desktop') && row.devices.includes('Phone'));
}

/* ------------------------------------------------------------ part 2 */
(async () => {
  const dir = '/tmp/db-attend-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off', GUARD: 'off', BOTGATE: 'off' }) });
  const B = 'http://localhost:' + PORT;
  let br;
  try {
    for (let i = 0; i < 120; i++) { await wait(500); try { if ((await fetch(B + '/api/health')).ok) break; } catch (e) { /* booting */ } }
    br = await chromium.launch();
    const MAD = { latitude: 17.4483, longitude: 78.3915 };
    /* the admin sets the office from where they are */
    const ac = await br.newContext({ viewport: { width: 1360, height: 900 }, geolocation: MAD, permissions: ['geolocation'] });
    await ac.request.post(B + '/api/auth/login', { data: { email: 'admin@glovels.com', password: 'glovels123' } });
    const ap = await ac.newPage(); const aerr = []; ap.on('pageerror', e => aerr.push(e.message));
    await ap.goto(B + '/admin#attCard', { waitUntil: 'domcontentloaded' }); await wait(1200);
    check('Organisation has an Attendance tab', !!(await ap.$('.otab[data-o="attend"]')) && await ap.isVisible('#o-attend'));
    await ap.click('#attOffHere'); await wait(1500);
    check('"Use where I am now" sets the office', /Place set/.test(await ap.textContent('#attOffPlace')), await ap.textContent('#attOffPlace'));
    check('an admin is not asked to check in', !(await ap.$('.glv-at')) && !(await ap.$('.glv-at-shade')));
    /* the counsellor, on an iPhone at the office */
    const cc = await br.newContext(Object.assign({}, devices['iPhone 13'], { geolocation: { latitude: 17.4486, longitude: 78.3918 }, permissions: ['geolocation'] }));
    await cc.request.post(B + '/api/auth/login', { data: { email: 'kavya@glovels.com', password: 'glovels123' } });
    await cc.addInitScript(() => { try { localStorage.setItem('glvAtForce', '1'); } catch (e) {} });
    const cp = await cc.newPage(); const cerr = []; cp.on('pageerror', e => cerr.push(e.message));
    await cp.goto(B + '/ops', { waitUntil: 'domcontentloaded' }); await wait(1500);
    check('a counsellor who has not checked in is asked to', await cp.isVisible('.glv-at-shade') && /check in/i.test(await cp.textContent('.glv-at-card')));
    check('and the card says the location is read once', /once/.test(await cp.textContent('.glv-at-card')));
    await cp.click('.glv-at-card .go'); await wait(2500);
    check('checking in closes the card', !(await cp.$('.glv-at-shade')));
    check('the pill says checked in, at the office', /Checked in \d\d:\d\d · Office/.test(await cp.textContent('.glv-at')), await cp.textContent('.glv-at'));
    await cp.reload({ waitUntil: 'domcontentloaded' }); await wait(1200);
    check('a reload does not ask again', !(await cp.$('.glv-at-shade')) && /Check out/.test(await cp.textContent('.glv-at button')));
    const beat = await cc.request.post(B + '/api/staff/attendance/beat', { data: { usedAt: Date.now() } });
    check('the page can say it is in use', beat.ok() && (await beat.json()).open === true);
    /* out from home */
    await cc.setGeolocation({ latitude: 17.385, longitude: 78.4867 });
    await cp.click('.glv-at button'); await wait(2500);
    check('checking out works from the pill', /Checked out/.test(await cp.textContent('.glv-at')), await cp.textContent('.glv-at'));
    /* the register */
    await ap.click('.otab[data-o="attend"]'); await wait(1500);
    const reg = await ap.textContent('#attRows');
    check('the register shows the check-in at the office on a phone', /Kavya/.test(reg) && /Office/.test(reg) && /Phone/.test(reg), reg.slice(0, 300));
    check('and the check-out away from the office', /Away/.test(reg) && /km from the office/.test(reg), reg.slice(0, 400));
    check('and the sign-in from a phone', /1 phone/.test(reg), reg.slice(0, 400));
    check('the summary counts the day at the office', /1 day checked in · 1 at the office/.test(await ap.textContent('#attSum')), await ap.textContent('#attSum'));
    /* who may */
    check('a counsellor cannot read the register', (await cc.request.get(B + '/api/staff/attendance')).status() === 403);
    check('nor set the office', (await cc.request.put(B + '/api/staff/attendance/office', { data: { lat: 1, lng: 1 } })).status() === 403);
    check('an admin cannot check in', (await ac.request.post(B + '/api/staff/attendance/check', { data: { action: 'in' } })).status() === 403);
    const sc = await br.newContext();
    await sc.request.post(B + '/api/auth/login', { data: { email: 'student@glovels.com', password: 'glovels123' } });
    check('a student cannot', (await sc.request.post(B + '/api/staff/attendance/check', { data: { action: 'in' } })).status() === 403);
    check('no script errors', aerr.length === 0 && cerr.length === 0, aerr.concat(cerr).join(' | '));
  } catch (e) {
    fail++; console.log('  ✗ the suite threw: ' + (e && e.stack || e));
  } finally {
    if (br) await br.close();
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  console.log('\nattendancetest: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
