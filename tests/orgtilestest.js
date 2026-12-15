/**
 * Patch 340: Organisation without "Every student".
 *
 *   1. The five counts on Organisation open where that work now lives —
 *      Students, Students filtered to nobody assigned, the "Documents to
 *      check" queue, Leads, Orders — and none of them blanks the page.
 *   2. Students has a Source filter (All / Partner / Direct / Lead) on the
 *      Open and the Closed list; a partner student shows the agency.
 *   3. Every row on Students shows the package (or "No package").
 *   4. The hidden #o-students section is gone; old links still land.
 *   5. The board API adds source, partner and package, and nothing else.
 *
 *   node tests/orgtilestest.js
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = '/home/claude/glovels/build';
const PORT = 8340;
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
/* Poll in node, not with waitForFunction (the page's CSP forbids eval). */
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(150); } return false; };

(async () => {
  const dir = '/tmp/db-orgtiles-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off' }) });
  let browser = null;
  try {
    for (let i = 0; i < 50; i++) { await sleep(400); if ((await call('/api/health')).status === 200) break; }
    const admin = await login('admin@glovels.com');
    const A = { headers: { Cookie: admin } };

    /* ------------------------------------------- four students, three sources */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const S = Date.now().toString(36);
    const made = {};
    for (const who of ['Agency Owner', 'Pari Partner', 'Pia Partnerclosed', 'Dina Direct', 'Lalit Lead']) {
      const ctx = await browser.newContext();
      const email = who.split(' ')[0].toLowerCase() + S + '@student.example';
      const r = await ctx.request.post(BASE + '/api/auth/signup', { data: { name: who, email, phone: '98766' + String(Object.keys(made).length).padStart(5, '0'), password: 'pw-' + S + '-pw', terms: true } });
      const me = await (await ctx.request.get(BASE + '/api/auth/me')).json();
      made[who] = { id: (me.user || me).id, email, ctx, ok: r.ok() };
    }
    check('signed up five people', Object.values(made).every(m => m.ok && m.id));
    const ord = await (await made['Dina Direct'].ctx.request.post(BASE + '/api/orders', { data: { packageId: 'pkg-roadmap', name: 'Dina Direct', email: made['Dina Direct'].email, phone: '9876600003', acceptedTerms: true } })).json();
    const dbx = new DatabaseSync(path.join(dir, 'glovels.db'));
    const agency = made['Agency Owner'].id;
    dbx.prepare("UPDATE students SET role = 'partner', name = 'Sunrise Overseas " + S + "' WHERE id = ?").run(agency);
    dbx.prepare('UPDATE students SET partner_id = ? WHERE id IN (?, ?)').run(agency, made['Pari Partner'].id, made['Pia Partnerclosed'].id);
    dbx.prepare("INSERT INTO enquiries (name, phone, email, consent, source, status, student_id, created_at, updated_at) VALUES ('Lalit Lead', '919876600004', ?, 'web', 'web', 'converted', ?, ?, ?)")
      .run(made['Lalit Lead'].email, made['Lalit Lead'].id, new Date().toISOString(), new Date().toISOString());
    dbx.close();
    const cl = await call('/api/staff/student/' + made['Pia Partnerclosed'].id + '/status', { method: 'PUT', headers: { Cookie: admin }, body: { status: 'completed', note: 'done ' + S } });
    check('closed Pia (a partner student)', cl.status === 200, cl.status + ' ' + JSON.stringify(cl.body));

    /* --------------------------------------------------- the board API */
    const board = async closed => (await call('/api/staff/students/board' + (closed ? '?closed=1' : ''), A)).body;
    const b = await board(false), bc = await board(true);
    const row = (bd, who) => (bd.students || []).find(r => r.id === made[who].id);
    const pari = row(b, 'Pari Partner'), dina = row(b, 'Dina Direct'), lalit = row(b, 'Lalit Lead'), pia = row(bc, 'Pia Partnerclosed');
    check('board: a partner student says source partner and names the agency', pari && pari.source === 'partner' && pari.partner && pari.partner.id === agency && /Sunrise Overseas/.test(pari.partner.agency), JSON.stringify(pari && { s: pari.source, p: pari.partner }));
    check('board: a sign-up is direct with no partner', dina && dina.source === 'direct' && dina.partner === null);
    check('board: a converted lead is source lead', lalit && lalit.source === 'lead', lalit && lalit.source);
    check('board: the package bought is on the row', dina && /\w/.test(dina.package || ''), dina && dina.package);
    check('board: no order means package null', pari && pari.package === null);
    check('board ?closed=1 carries source, partner and package too', pia && pia.source === 'partner' && pia.partner && pia.partner.id === agency && 'package' in pia);
    const list = (await call('/api/staff/students', A)).body.students || [];
    const old = list.find(r => r.id === made['Dina Direct'].id);
    check('board package is the same value the old Package column used', old && old.package === dina.package, (old && old.package) + ' vs ' + dina.package);
    const keys = Object.keys(dina).sort().join(',');
    /* Patch 351 adds created, noEmail and staffAdded (a student the office added for an agency). */
    check('board rows: only the listed keys (patch 355: whose move, last moved, who may work)', keys === 'apps,canSeeFile,canWork,closeNote,closedAt,closedBy,comment,commentCount,counsellor,created,destination,email,id,intake,latestComment,mine,moved,name,noEmail,package,partner,partnerClosed,pendingLabel,pendingWhat,pendingWith,quietDays,source,staffAdded,stage,stage7,stageKey,status,steps,updated,updatedDay', keys);
    const top = Object.keys(b).sort().join(',');
    check('board response: same top-level keys as before', top === 'admin,at,canDelete,closed,counsellors,counts,me,model7,stages,students,today,total,yesterday', top);

    /* ------------------------------------------------- Organisation tiles */
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 950 } });
    await ctx.addCookies([{ name: admin.split('=')[0], value: admin.split('=').slice(1).join('='), url: BASE }]);
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e && e.message || e)));
    page.on('dialog', d => d.accept());
    const org = async () => {
      await page.goto(BASE + '/admin.html', { waitUntil: 'domcontentloaded' });
      await until(async () => /\d/.test(await page.textContent('#kStudents')));
    };
    await org();
    const vis = sel => page.evaluate(s => { const e = document.querySelector(s); return !!(e && e.offsetParent !== null && e.getBoundingClientRect().height > 0); }, sel);
    check('Organisation shows the five counts', await vis('#kTiles') && (await page.$$('#kTiles [data-go]')).length === 5);
    check('Organisation opens on Tasks', await vis('#o-tasks'));
    await page.screenshot({ path: '/tmp/orgtiles-org.png' });
    check('the Students count says "+N closed" under it', /\+\s*\d+\s*closed/.test(await page.textContent('#kTiles [data-go="all"]')), await page.textContent('#kTiles [data-go="all"]'));
    const notBlank = async () => page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').trim().length > 200);

    /* Students */
    await page.click('#kTiles [data-go="all"]');
    await until(async () => /ops/.test(page.url()) && await page.$('#stuRows tr[data-stu]'));
    check('Students → ops.html#students, Open list', /\/ops(\.html)?#students$/.test(page.url()) && await vis('#stuView') && await page.getAttribute('#stuSeg [data-sview=""]', 'aria-pressed') === 'true', page.url());
    check('Students → every counsellor, every source', await page.inputValue('#stuCoun') === '' && await page.inputValue('#stuSrc') === '');
    check('Students → not blank', await notBlank());

    /* Unassigned */
    await org();
    await page.click('#kTiles [data-go="unassigned"]');
    await until(async () => /ops/.test(page.url()) && await page.inputValue('#stuCoun') === '0');
    await sleep(300);
    const un = await page.evaluate(() => [...document.querySelectorAll('#stuRows tr[data-stu]')].map(tr => tr.querySelector('td.coc').textContent.trim()));
    check('Unassigned → Students filtered to Nobody assigned', await page.inputValue('#stuCoun') === '0' && un.length > 0 && un.every(v => v === 'No counsellor'), un.join(','));
    check('Unassigned → the address is plain ops.html#students again', /\/ops(\.html)?#students$/.test(page.url()), page.url());
    check('Unassigned → count matches Organisation', (await page.$$('#stuRows tr[data-stu]')).length === Number(await (async () => { await sleep(0); return (await call('/api/staff/overview', A)).body.unassigned; })()));

    /* Docs to review */
    await org();
    await page.click('#kTiles [data-go="docs"]');
    /* Patch 364: the Command centre's "Documents to check" list. */
    await until(async () => /ops/.test(page.url()) && await page.evaluate(() => !!document.querySelector('#ccDr.on')));
    check('Docs to review → the "Documents to check" list opens', await page.evaluate(() => !!document.querySelector('#ccDr.on')) && /Documents to check/.test(await page.textContent('#ccDrT')), await page.textContent('#ccDrT').catch(() => ''));
    check('Docs to review → the address loses ?queue', !/queue=/.test(page.url()), page.url());
    check('Docs to review → not blank', await notBlank());

    /* Enquiries */
    await org();
    await page.click('#kTiles [data-go="enquiries"]');
    await until(async () => /\/leads(\.html)?/.test(page.url()));
    check('Enquiries → leads.html', /\/leads(\.html)?$/.test(page.url().split('?')[0]), page.url());

    /* Orders placed */
    await org();
    await page.click('#kTiles [data-go="orders"]');
    await until(async () => (await page.evaluate(() => document.body.dataset.view)) === 'orders');
    check('Orders placed → admin.html#orders', /admin(\.html)?#orders$/.test(page.url()) && await page.evaluate(() => document.body.dataset.view) === 'orders' && await vis('#o-orders'), page.url());
    check('Orders placed → not blank', await notBlank());

    /* The old section is gone; old links land */
    await org();
    check('admin.html has no Every student section', !(await page.$('#o-students')) && !(await page.$('#everyStudent')) && !(await page.$('#findStudent')) && !(await page.$('#srcFilter')));
    check('no Students tab on Organisation', !(await page.$('.otab[data-o="students"]')));
    const html = fs.readFileSync(path.join(ROOT, 'admin.html'), 'utf8');
    check('admin.html no longer carries the table code', !/o-students|everyStudent"|findStudent|srcFilter|data-invite=|data-pwreset=|function sendInvite|function paintRoster/.test(html));
    await page.goto(BASE + '/admin.html#everyStudent', { waitUntil: 'domcontentloaded' });
    await until(async () => /ops/.test(page.url()));
    check('an old admin.html#everyStudent link lands on Students', /\/ops(\.html)?#students$/.test(page.url()), page.url());
    await page.goto(BASE + '/admin.html#students', { waitUntil: 'domcontentloaded' });
    await until(async () => /ops/.test(page.url()));
    check('an old admin.html#students link lands on Students', /\/ops(\.html)?#students$/.test(page.url()), page.url());

    /* ---------------------------------------------- Students: Source + package */
    await page.goto(BASE + '/ops#students', { waitUntil: 'domcontentloaded' });
    await until(async () => await page.$('#stuRows tr[data-stu]'));
    await page.screenshot({ path: '/tmp/orgtiles-students.png' });
    const opts = await page.$$eval('#stuSrc option', o => o.map(x => x.value));
    check('a Source filter: All / Partner / Direct / Lead', JSON.stringify(opts) === '["","partner","direct","lead"]', opts.join(','));
    check('the Source filter is in More filters, Open / Closed in the tools row', await page.evaluate(() => !!document.getElementById('stuSrc').closest('#stuMore') && !!document.getElementById('stuSeg').closest('.sttools')));
    const ids = () => page.$$eval('#stuRows tr[data-stu]', t => t.map(x => Number(x.dataset.stu)));
    const id = w => made[w].id;
    if (await page.$eval('#stuMore', e => e.hidden)) await page.click('#stuMoreBtn');
    await page.selectOption('#stuSrc', 'partner'); await sleep(200);
    let got = await ids();
    check('Partner on Open: only Pari', got.includes(id('Pari Partner')) && !got.includes(id('Dina Direct')) && !got.includes(id('Lalit Lead')), got.join(','));
    const pr = await page.textContent('#stuRows tr[data-stu="' + id('Pari Partner') + '"] td:nth-child(2)');
    check('a partner student shows the agency under the name', /Sunrise Overseas/.test(pr), pr);
    await page.selectOption('#stuSrc', 'direct'); await sleep(200);
    got = await ids();
    check('Direct: Dina, not Pari or Lalit', got.includes(id('Dina Direct')) && !got.includes(id('Pari Partner')) && !got.includes(id('Lalit Lead')), got.join(','));
    await page.selectOption('#stuSrc', 'lead'); await sleep(200);
    got = await ids();
    check('Lead: Lalit only', got.includes(id('Lalit Lead')) && !got.includes(id('Dina Direct')) && !got.includes(id('Pari Partner')), got.join(','));
    await page.selectOption('#stuSrc', ''); await sleep(200);
    got = await ids();
    check('All: everybody back', [id('Pari Partner'), id('Dina Direct'), id('Lalit Lead')].every(x => got.includes(x)));
    /* Patch 355: the package left the row for the side panel. */
    await page.click('#stuRows tr[data-stu="' + id('Dina Direct') + '"] .stnm'); await sleep(500);
    check('Dina’s panel shows the package bought', new RegExp(dina.package.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(await page.textContent('#stuPanel .sph .sub')), dina.package);
    await page.keyboard.press('Escape'); await sleep(250);
    await page.click('#stuRows tr[data-stu="' + id('Pari Partner') + '"] .stnm'); await sleep(500);
    check('Pari’s panel says No package', /No package/.test(await page.textContent('#stuPanel .sph .sub')));
    await page.keyboard.press('Escape'); await sleep(250);
    check('searching the agency name finds the partner student', await (async () => { await page.fill('#stuQ', 'sunrise overseas'); await sleep(200); const g = await ids(); await page.fill('#stuQ', ''); await sleep(150); return g.length === 1 && g[0] === id('Pari Partner'); })());
    /* Closed list */
    await page.click('#stuSeg [data-sview="1"]');
    await until(async () => await page.getAttribute('#stuSeg [data-sview="1"]', 'aria-pressed') === 'true' && (await ids()).includes(id('Pia Partnerclosed')));
    await page.selectOption('#stuSrc', 'partner'); await sleep(200);
    got = await ids();
    check('Partner on Closed: Pia, with the agency', got.length >= 1 && got.includes(id('Pia Partnerclosed')) && /Sunrise Overseas/.test(await page.textContent('#stuRows tr[data-stu="' + id('Pia Partnerclosed') + '"]')), got.join(','));
    await page.selectOption('#stuSrc', 'direct'); await sleep(200);
    got = await ids();
    check('Direct on Closed: not Pia', !got.includes(id('Pia Partnerclosed')), got.join(','));
    check('a closed row opens its panel with the package too', await (async () => { await page.selectOption('#stuSrc', 'partner'); await sleep(250); await page.click('#stuRows tr[data-stu="' + id('Pia Partnerclosed') + '"] .stnm'); await sleep(500); const t = await page.textContent('#stuPanel .sph .sub'); await page.keyboard.press('Escape'); await sleep(250); return /package/i.test(t); })());

    /* A phone: the bar still fits */
    const ph = await ctx.newPage();
    await ph.setViewportSize({ width: 390, height: 844 });
    ph.on('pageerror', e => errs.push('390: ' + String(e && e.message || e)));
    await ph.goto(BASE + '/ops#students', { waitUntil: 'domcontentloaded' });
    await until(async () => await ph.$('#stuRows tr[data-stu]'));
    await ph.click('#stuMoreBtn'); await sleep(200);
    check('phone: the Source filter is on screen (inside More filters)', await ph.evaluate(() => { const r = document.getElementById('stuSrc').getBoundingClientRect(); return r.width > 0 && r.right <= window.innerWidth + 1; }));

    /* A counsellor sees no admin-only filters, but Source and package work */
    const kav = await login('kavya@glovels.com');
    const kb = (await call('/api/staff/students/board', { headers: { Cookie: kav } })).body;
    check('a counsellor’s board rows carry source and package too', (kb.students || []).length > 0 && kb.students.every(r => 'source' in r && 'package' in r && 'partner' in r));

    const real = errs.filter(e => !/unsafe-eval|Content Security Policy/.test(e));
    check('no script errors', !real.length, real.join(' | ').slice(0, 300));
  } catch (e) {
    check('ran to the end', false, String(e && e.stack || e).slice(0, 400));
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  console.log(ok.map(x => '  ✓ ' + x).join('\n'));
  if (bad.length) console.log(bad.map(x => '  ✗ ' + x).join('\n'));
  console.log('\n' + ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
