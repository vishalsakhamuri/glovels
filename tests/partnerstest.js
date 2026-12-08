/**
 * Patch 341: Partners (phase 1 of the owner's mock).
 *
 *   API  GET /api/staff/partners/summary (admins), PUT …/partners/:id/manager
 *        (hands the agency's waiting students to the manager; new students
 *        from the agency go to them too), POST /api/staff/students/assign.
 *   UI   Command centre → Partners: the agencies, one agency, the account
 *        manager, "See their students", "Copy update for the agency"; on
 *        Students the partner filter, the "via" chip and bulk Assign; the
 *        Partners link in the menu (admins only) with its badge.
 *
 *   node tests/partnerstest.js
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = '/home/claude/glovels/build';
const PORT = 8341;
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
  return String((r.headers['set-cookie'] || [])[0] || '').split(';')[0];
};
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(150); } return false; };

(async () => {
  const dir = '/tmp/db-partners-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off' }) });
  let browser = null;
  try {
    for (let i = 0; i < 50; i++) { await sleep(400); if ((await call('/api/health')).status === 200) break; }
    const admin = await login('admin@glovels.com'), kavya = await login('kavya@glovels.com');
    const A = { headers: { Cookie: admin } }, K = { headers: { Cookie: kavya } };
    const B0 = (await call('/api/staff/students/board', A)).body;
    const kavyaId = B0.counsellors.find(c => /Kavya/.test(c.name)).id;

    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const S = Date.now().toString(36);
    const made = {};
    for (const who of ['Ravi Counsellor', 'Sunrise Owner', 'Lotus Owner', 'Asha One', 'Bina Two', 'Chetan Three', 'Dev Lotus', 'Esha Direct']) {
      const ctx = await browser.newContext();
      const email = who.split(' ')[0].toLowerCase() + S + '@student.example';
      const r = await ctx.request.post(BASE + '/api/auth/signup', { data: { name: who, email, phone: '98767' + String(Object.keys(made).length).padStart(5, '0'), password: 'pw-' + S + '-pw1', terms: true } });
      const me = await (await ctx.request.get(BASE + '/api/auth/me')).json();
      made[who] = { id: (me.user || me).id, email, ok: r.ok() };
      await ctx.close();
    }
    const sun = made['Sunrise Owner'].id, lot = made['Lotus Owner'].id, id = w => made[w].id;
    const adminId = id('Ravi Counsellor');
    const SUN = 'Sunrise Overseas ' + S, LOT = 'Lotus Pathways ' + S;
    const dbx = new DatabaseSync(path.join(dir, 'glovels.db'));
    dbx.prepare("UPDATE students SET role = 'counsellor' WHERE id = ?").run(id('Ravi Counsellor'));
    dbx.prepare("UPDATE students SET role = 'partner', name = ? WHERE id = ?").run(SUN, sun);
    dbx.prepare("UPDATE students SET role = 'partner', name = ? WHERE id = ?").run(LOT, lot);
    dbx.prepare('UPDATE students SET partner_id = ? WHERE id IN (?, ?, ?)').run(sun, id('Asha One'), id('Bina Two'), id('Chetan Three'));
    dbx.prepare('UPDATE students SET partner_id = ? WHERE id = ?').run(lot, id('Dev Lotus'));
    dbx.close();
    check('made a counsellor, two agencies and five students', Object.values(made).every(m => m.ok && m.id));

    /* ------------------------------------------------------ summary */
    /* Patch 351: a counsellor who manages no agency gets an empty list, not a refusal. */
    { const ks = await call('/api/staff/partners/summary', K); check('summary: a counsellor managing no agency sees none', ks.status === 200 && !ks.body.agencies.length && !(ks.body.counsellors || []).length, ks.status + ''); }
    let sum = (await call('/api/staff/partners/summary', A)).body;
    let ag = x => (sum.agencies || []).find(a => a.id === x);
    check('summary: Sunrise has 3 open, 3 new in 30 days, 3 with no counsellor, no manager',
      ag(sun) && ag(sun).open === 3 && ag(sun).new30 === 3 && ag(sun).noCounsellor === 3 && ag(sun).am === null && ag(sun).name === SUN, JSON.stringify(ag(sun)));
    check('summary: Lotus has 1', ag(lot) && ag(lot).open === 1 && ag(lot).noCounsellor === 1);
    check('summary: totals', sum.totals.students >= 4 && sum.totals.noCounsellor >= 4 && sum.totals.noManager >= 2, JSON.stringify(sum.totals));
    check('summary: the counsellors to choose from', (sum.counsellors || []).some(c => c.id === kavyaId));

    /* ------------------------------------------------------ manager */
    check('manager: counsellors are refused', (await call('/api/staff/partners/' + sun + '/manager', { method: 'PUT', headers: { Cookie: kavya }, body: { counsellorId: kavyaId } })).status === 403);
    check('manager: a student is not an agency', (await call('/api/staff/partners/' + id('Asha One') + '/manager', { method: 'PUT', headers: { Cookie: admin }, body: { counsellorId: kavyaId } })).status === 404);
    check('manager: only an active counsellor or admin', (await call('/api/staff/partners/' + sun + '/manager', { method: 'PUT', headers: { Cookie: admin }, body: { counsellorId: id('Esha Direct') } })).status === 422);
    const setM = await call('/api/staff/partners/' + sun + '/manager', { method: 'PUT', headers: { Cookie: admin }, body: { counsellorId: kavyaId } });
    check('manager: Kavya manages Sunrise, and takes its 3 waiting students', setM.status === 200 && setM.body.assigned === 3 && setM.body.am.id === kavyaId, JSON.stringify(setM.body));
    /* Patch 342: a request that does not say who never clears the manager. */
    for (const body of ['{bad json', '{}', 'null', '[1,2]', JSON.stringify({ counsellorId: true }), JSON.stringify({ counsellorId: [kavyaId] }), JSON.stringify({ counsellorId: 1.5 })]) {
      const r = await call('/api/staff/partners/' + sun + '/manager', { method: 'PUT', headers: { Cookie: admin }, body });
      check('manager: ' + body + ' is refused (422) and changes nothing', r.status === 422 && ((await call('/api/staff/partners/summary', A)).body.agencies.find(a => a.id === sun).am || {}).id === kavyaId, r.status + '');
    }
    { const r = await call('/api/staff/students/assign', { method: 'POST', headers: { Cookie: admin }, body: { ids: [id('Dev Lotus')], counsellorId: true } });
      check('bulk: counsellorId true is refused', r.status === 422, String(r.status)); }
    const board = async h => (await call('/api/staff/students/board', h || A)).body;
    let b = await board();
    const row = w => b.students.find(r => r.id === id(w));
    check('manager: the students show Kavya on the board', ['Asha One', 'Bina Two', 'Chetan Three'].every(w => row(w).counsellor && row(w).counsellor.id === kavyaId));
    check('manager: Lotus untouched', !row('Dev Lotus').counsellor);
    { const d4 = new DatabaseSync(path.join(dir, 'glovels.db'));
      const n4 = d4.prepare('SELECT COUNT(*) n FROM tasks WHERE student_id = ? AND owner_id = ?').get(id('Bina Two'), kavyaId).n; d4.close();
      check('manager: the manager owns the handed-over files\u2019 tasks at once (patch 342)', n4 > 0, String(n4)); }
    const db2 = new DatabaseSync(path.join(dir, 'glovels.db'));
    const told = db2.prepare("SELECT COUNT(*) n FROM messages WHERE student_id = ? AND body LIKE 'Your counsellor is now Kavya%'").get(id('Asha One')).n;
    const logged = db2.prepare("SELECT COUNT(*) n FROM audit WHERE what = 'chose an account manager'").get().n;
    db2.close();
    check('manager: the student is told on their thread', told === 1, String(told));
    check('manager: the choice is in the audit log', logged === 1, String(logged));
    sum = (await call('/api/staff/partners/summary', A)).body;
    check('summary: Sunrise now shows Kavya and nobody waiting', ag(sun).am && ag(sun).am.id === kavyaId && ag(sun).noCounsellor === 0);

    /* ------------------------------------------- the agency adds students */
    const asSun = await login(made['Sunrise Owner'].email, 'pw-' + S + '-pw1');
    const addS = await call('/api/partner/students', { method: 'POST', headers: { Cookie: asSun }, body: { students: [{ name: 'Farah New', email: 'farah' + S + '@student.example', phone: '9876799001' }] } });
    check('the agency adds a student', addS.status === 200 && (addS.body.added || []).length === 1, JSON.stringify(addS.body).slice(0, 200));
    const asLot = await login(made['Lotus Owner'].email, 'pw-' + S + '-pw1');
    const addL = await call('/api/partner/students', { method: 'POST', headers: { Cookie: asLot }, body: { students: [{ name: 'Gauri New', email: 'gauri' + S + '@student.example', phone: '9876799002' }] } });
    b = await board();
    const farah = b.students.find(r => r.email === 'farah' + S + '@student.example'), gauri = b.students.find(r => r.email === 'gauri' + S + '@student.example');
    check('a new Sunrise student goes straight to Kavya', farah && farah.counsellor && farah.counsellor.id === kavyaId, JSON.stringify(farah && farah.counsellor));
    check('a new Lotus student (no manager) waits for one', addL.status === 200 && gauri && !gauri.counsellor);

    /* ------------------------------------------------------ bulk assign */
    check('bulk: counsellors are refused', (await call('/api/staff/students/assign', { method: 'POST', headers: { Cookie: kavya }, body: { ids: [id('Dev Lotus')], counsellorId: kavyaId } })).status === 403);
    check('bulk: nobody chosen is refused', (await call('/api/staff/students/assign', { method: 'POST', headers: { Cookie: admin }, body: { ids: [], counsellorId: kavyaId } })).status === 422);
    check('bulk: a bad counsellor is refused', (await call('/api/staff/students/assign', { method: 'POST', headers: { Cookie: admin }, body: { ids: [id('Dev Lotus')], counsellorId: id('Esha Direct') } })).status === 422);
    await call('/api/staff/student/' + id('Esha Direct') + '/status', { method: 'PUT', headers: { Cookie: admin }, body: { status: 'completed', note: '' } });
    const bulk = await call('/api/staff/students/assign', { method: 'POST', headers: { Cookie: admin }, body: { ids: [id('Dev Lotus'), id('Asha One'), id('Esha Direct')], counsellorId: adminId } });
    check('bulk: two moved, a closed file skipped', bulk.status === 200 && bulk.body.assigned === 2 && bulk.body.skipped.length === 1 && /not an open file/.test(bulk.body.skipped[0].why), JSON.stringify(bulk.body));
    b = await board();
    const db3 = new DatabaseSync(path.join(dir, 'glovels.db'));
    const tk = db3.prepare('SELECT COUNT(*) n FROM tasks WHERE student_id = ? AND owner_id = ?').get(id('Dev Lotus'), adminId).n;
    db3.close();
    check('bulk: the new counsellor owns the file\u2019s tasks at once (patch 342)', tk > 0, String(tk));
    check('bulk: the board agrees', row('Dev Lotus').counsellor && row('Dev Lotus').counsellor.id === adminId && row('Asha One').counsellor.id === adminId);
    const again = await call('/api/staff/students/assign', { method: 'POST', headers: { Cookie: admin }, body: { ids: [id('Dev Lotus')], counsellorId: adminId } });
    check('bulk: already there is skipped, not repeated', again.body.assigned === 0 && /already with/.test(again.body.skipped[0].why));
    /* put Dev back to nobody for the screen */
    await call('/api/staff/student/' + id('Dev Lotus') + '/counsellor', { method: 'PUT', headers: { Cookie: admin }, body: { counsellorId: null } });

    /* ---------------------------------------------------------- screens */
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    await ctx.addCookies([{ name: admin.split('=')[0], value: admin.split('=').slice(1).join('='), url: BASE }]);
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e && e.message || e)));
    page.on('dialog', d => d.accept());
    await page.goto(BASE + '/ops#partners', { waitUntil: 'domcontentloaded' });
    await until(async () => await page.$('#parRows tr[data-pid="' + sun + '"]'));
    check('Partners opens as a tab of the Command centre', await page.getAttribute('#tabPartners', 'aria-selected') === 'true' && await page.isVisible('#parView') && !(await page.isVisible('#stuView')));
    check('the agencies are listed with counts and the manager', /Kavya/.test(await page.textContent('#parRows tr[data-pid="' + sun + '"]')) && await page.$('#parRows tr[data-pid="' + lot + '"]'));
    check('the lede counts students and agencies', /open students? from \d+ agenc/.test(await page.textContent('#parLede')), await page.textContent('#parLede'));
    await until(async () => await page.$('aside a[href="ops.html#partners"]'));
    check('the menu has Partners under Students, marked as here', await page.evaluate(() => { const a = document.querySelector('aside a[href="ops.html#partners"]'); return !!a && a.previousElementSibling && a.previousElementSibling.getAttribute('href') === 'ops.html#students' && a.classList.contains('on'); }));
    await until(async () => /\d/.test(await page.textContent('aside a[href="ops.html#partners"] .glv-pbadge')));
    check('the menu badge counts partner students waiting for a counsellor', Number(await page.textContent('aside a[href="ops.html#partners"] .glv-pbadge')) >= 2);
    await page.screenshot({ path: '/tmp/partners-list.png' });
    /* No account manager */
    await page.click('#parNoAm'); await sleep(150);
    const noAmIds = await page.$$eval('#parRows tr[data-pid]', t => t.map(x => Number(x.dataset.pid)));
    check('"No account manager" shows Lotus, not Sunrise', noAmIds.includes(lot) && !noAmIds.includes(sun), noAmIds.join(','));
    await page.click('#parNoAm'); await sleep(150);
    await page.fill('#parQ', 'lotus pathways'); await sleep(150);
    check('search finds an agency', (await page.$$('#parRows tr[data-pid]')).length === 1);
    await page.fill('#parQ', ''); await sleep(150);
    /* Choose a manager for Lotus from the table */
    await page.selectOption('#parRows tr[data-pid="' + lot + '"] [data-pam]', String(kavyaId));
    await until(async () => (((await call('/api/staff/partners/summary', A)).body.agencies || []).find(a => a.id === lot) || {}).am);
    sum = (await call('/api/staff/partners/summary', A)).body;
    check('choosing a manager on the table saves and assigns', ag(lot).am && ag(lot).am.id === kavyaId && ag(lot).noCounsellor === 0, JSON.stringify(ag(lot)));
    /* One agency */
    await until(async () => /Kavya/.test(await page.textContent('#parRows tr[data-pid="' + lot + '"]')));
    await page.click('#parRows tr[data-pid="' + sun + '"] td:first-child');
    await until(async () => await page.isVisible('#parOne') && /Sunrise/.test(await page.textContent('#parOne h2')));
    check('a row opens the agency (#partners/<id>)', new RegExp('#partners/' + sun + '$').test(page.url()), page.url());
    const stats = await page.$$eval('#parOne .pstat', e => e.map(x => x.textContent.replace(/\s+/g, ' ').trim()));
    check('the agency page: open, new, waiting on us, need a counsellor, with an offer', stats.length === 5 && /^4\s*open/.test(stats[0]) && /need a counsellor/.test(stats[3]), stats.join(' | '));
    check('the agency page names the manager', /Kavya/.test(await page.$eval('#parOne [data-pam]', s => s.options[s.selectedIndex].text)));
    await page.screenshot({ path: '/tmp/partners-one.png' });
    await page.click('#parUpd');
    await until(async () => await page.evaluate(() => document.getElementById('parDUpd').open));
    const txt = await page.inputValue('#parUpdText');
    check('Copy update: a ready message for the agency', new RegExp('^Hi ' + SUN + ' team,').test(txt) && /NEEDED FROM YOUR STUDENTS/.test(txt) && /GOOD NEWS/.test(txt) && /WITH US/.test(txt) && /Your contact: Kavya Menon, Glovels/.test(txt), txt.slice(0, 160));
    await page.click('#parDUpd [data-dx]');
    /* See their students */
    await page.click('#parSee');
    await until(async () => /#students$/.test(page.url()) && await page.$('#stuRows tr[data-stu]'));
    await sleep(300);
    const sids = await page.$$eval('#stuRows tr[data-stu]', t => t.map(x => Number(x.dataset.stu)));
    check('"See their students" opens Students filtered to the agency', await page.inputValue('#stuPartner') === String(sun) && sids.length === 4 && sids.includes(id('Bina Two')) && !sids.includes(id('Dev Lotus')), sids.join(','));
    /* via chip */
    await page.selectOption('#stuPartner', ''); await sleep(200);
    await page.click('#stuRows tr[data-stu="' + id('Dev Lotus') + '"] [data-spartner]');
    await sleep(200);
    check('the "via" chip filters to that agency (and does not open the file)', /#students$/.test(page.url()) && await page.inputValue('#stuPartner') === String(lot)
      && (await page.$$eval('#stuRows tr[data-stu]', t => t.map(x => Number(x.dataset.stu)))).every(x => x === id('Dev Lotus') || x === (gauri && gauri.id)));
    await page.selectOption('#stuPartner', ''); await sleep(200);
    /* bulk assign on the screen */
    await page.check('[data-ssel="' + id('Bina Two') + '"]');
    await page.check('[data-ssel="' + id('Chetan Three') + '"]');
    check('the bulk bar offers Assign to, with nobody chosen yet', await page.isVisible('#stuBulkAssign') && (await page.$$('#stuBulkWho option')).length >= 2 && await page.inputValue('#stuBulkWho') === '');
    await page.click('#stuBulkAssign'); await sleep(300);
    b = await board();
    check('Assign with nobody chosen does nothing', !row('Bina Two').counsellor || row('Bina Two').counsellor.id !== adminId);
    await page.selectOption('#stuBulkWho', String(adminId));
    await page.click('#stuBulkAssign');
    await until(async () => { const bb = await board(); return ['Bina Two', 'Chetan Three'].every(w => { const r = bb.students.find(x => x.id === id(w)); return r.counsellor && r.counsellor.id === adminId; }); });
    b = await board();
    check('bulk Assign on the screen moves both', ['Bina Two', 'Chetan Three'].every(w => row(w).counsellor && row(w).counsellor.id === adminId));
    await page.click('#stuSeg [data-sview="1"]');
    await until(async () => await page.getAttribute('#stuSeg [data-sview="1"]', 'aria-pressed') === 'true');
    await sleep(300);
    check('no Assign on the Closed list', !(await page.isVisible('#stuBulkAs')));
    /* the menu on another screen */
    await page.goto(BASE + '/leads.html', { waitUntil: 'domcontentloaded' });
    await until(async () => await page.$('aside a[href="ops.html#partners"]'));
    check('Partners is in the menu on other screens too (Leads)', !!(await page.$('aside a[href="ops.html#partners"]')) && /Partners/.test(await page.textContent('aside a[href="ops.html#partners"]')));
    await page.goto(BASE + '/admin.html', { waitUntil: 'domcontentloaded' });
    await until(async () => await page.$('aside a[href="ops.html#partners"]'));
    check('… and on Organisation', !!(await page.$('aside a[href="ops.html#partners"]')));
    await page.click('aside a[href="ops.html#partners"]');
    await until(async () => /ops(\.html)?#partners$/.test(page.url()) && await page.isVisible('#parView'));
    check('the menu link opens Partners', await page.isVisible('#parView'));

    /* A counsellor: no Partners */
    const kc = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    await kc.addCookies([{ name: kavya.split('=')[0], value: kavya.split('=').slice(1).join('='), url: BASE }]);
    const kp = await kc.newPage();
    kp.on('pageerror', e => errs.push('kavya: ' + String(e && e.message || e)));
    await kp.goto(BASE + '/ops#partners', { waitUntil: 'domcontentloaded' });
    await sleep(2500);
    /* Patch 351: an account manager now opens Partners — only the agencies they
       manage, the manager shown but not changeable. (A counsellor who manages
       none still gets nothing: tests/partneraddtest.js, PA-03.) */
    await until(async () => await kp.isVisible('#parView') && (await kp.$$('#parRows tr[data-pid]')).length > 0, 8000);
    const kRows = await kp.$$eval('#parRows tr[data-pid]', t => t.map(x => x.textContent));
    check('an account manager gets Partners with only the agencies they manage, manager not changeable',
      await kp.isVisible('#tabPartners') && !!(await kp.$('aside a[href="ops.html#partners"]')) && kRows.length >= 1
      && kRows.every(t => /Kavya/.test(t)) && !(await kp.$('#parRows select[data-pam]')), JSON.stringify(kRows));
    check('a counsellor sees no partner filter or Assign', !(await kp.isVisible('#stuPartner')));
    await kp.goto(BASE + '/ops#students', { waitUntil: 'domcontentloaded' });
    await until(async () => await kp.$('#stuRows tr[data-stu]'));
    check('a counsellor sees the agency as a plain label, not a filter (patch 342)', !(await kp.$('#stuRows [data-spartner]')) && (await kp.$$('#stuRows .stuag')).length > 0);

    await page.goto(BASE + '/ops#partners/999999', { waitUntil: 'domcontentloaded' });
    await until(async () => /#partners$/.test(page.url()));
    check('an unknown agency falls back to the list (patch 342)', /#partners$/.test(page.url()) && await page.isVisible('#parList'), page.url());
    /* Phone */
    const ph = await ctx.newPage();
    await ph.setViewportSize({ width: 390, height: 844 });
    ph.on('pageerror', e => errs.push('390: ' + String(e && e.message || e)));
    await ph.goto(BASE + '/ops#partners/' + sun, { waitUntil: 'domcontentloaded' });
    await until(async () => await ph.isVisible('#parOne') && await ph.$('#parOne h2'));
    /* (The header row of the Command centre is wider than a phone already — the
       same on every tab; this checks the Partners view itself.) */
    check('phone: the agency page fits the screen', await ph.evaluate(() => [...document.querySelectorAll('#parOne *')].every(e => e.getBoundingClientRect().right <= window.innerWidth + 1)));
    await ph.screenshot({ path: '/tmp/partners-390.png', fullPage: true });

    { const d5 = new DatabaseSync(path.join(dir, 'glovels.db'));
      d5.prepare("UPDATE students SET status = 'closed' WHERE id = ?").run(lot); d5.close();
      const r = await call('/api/staff/partners/' + lot + '/manager', { method: 'PUT', headers: { Cookie: admin }, body: { counsellorId: kavyaId } });
      check('a closed agency account gets no manager (patch 342)', r.status === 422, String(r.status)); }
    /* Clearing the manager leaves the files where they are */
    const clr = await call('/api/staff/partners/' + sun + '/manager', { method: 'PUT', headers: { Cookie: admin }, body: { counsellorId: null } });
    b = await board();
    check('clearing the manager keeps the students with their counsellors', clr.status === 200 && clr.body.am === null && farah && b.students.find(r => r.id === farah.id).counsellor.id === kavyaId);

    const real = errs.filter(e => !/unsafe-eval|Content Security Policy/.test(e));
    check('no script errors', !real.length, real.join(' | ').slice(0, 300));
  } catch (e) {
    check('ran to the end', false, String(e && e.stack || e).slice(0, 500));
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  console.log(ok.map(x => '  ✓ ' + x).join('\n'));
  if (bad.length) console.log(bad.map(x => '  ✗ ' + x).join('\n'));
  console.log('\n' + ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
