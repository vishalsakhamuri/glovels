/**
 * Patch 336: the office's SLA switch, and no "Late" on the Command centre's
 * work board.
 *
 * Owner, 30 Nov: "We need SLA toggle and Late should not be displayed."
 *
 * Boots its own server on a fresh database, then makes real lateness: a
 * student message waiting three days, a step on the file due a month ago, and
 * a lead nobody has called for two days. Then:
 *   - with the clocks ON, the late work is counted where it was before, but
 *     the "All work in the company" board has no Late tile or column and the
 *     top of the screen reports work done, not work late;
 *   - the admin switches the clocks OFF on the screen (Set SLAs → SLA clocks
 *     → Save), and nothing anywhere is late: the Command centre, the tasks
 *     board, the Leads command, Conversations, the 10am sweep, the lead
 *     watch's escalations; the screen carries no SLA words, columns or
 *     filters;
 *   - the limits are untouched, and switching back ON brings the lateness back.
 *
 *   node tests/slaswitchtest.js
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = '/home/claude/glovels/build';
const PORT = 8336;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + note : ''));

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
const login = async email => {
  const r = await call('/api/auth/login', { method: 'POST', body: { email, password: 'glovels123' } });
  return String((r.headers['set-cookie'] || [])[0] || '').split(';')[0];
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const dir = '/tmp/db-slaswitch-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off' }) });
  let browser = null;
  try {
    for (let i = 0; i < 50; i++) { await sleep(400); if ((await call('/api/health')).status === 200) break; }
    const admin = await login('admin@glovels.com');
    const kavya = await login('kavya@glovels.com');
    const student = await login('student@glovels.com');
    const A = { headers: { Cookie: admin } };

    /* ------------------------------------------------ real lateness */
    await call('/api/messages', { method: 'POST', headers: { Cookie: student }, body: { body: 'Can you check my SOP?' } });
    await call('/api/state', { headers: { Cookie: student } });
    await call('/api/staff/command', A);                       // brings the file's steps into being
    const db = new DatabaseSync(path.join(dir, 'glovels.db'));
    const long = new Date(Date.now() - 3 * 864e5).toISOString();
    db.prepare('UPDATE messages SET created_at = ?').run(long);
    const open = db.prepare("SELECT id FROM tasks WHERE status NOT IN ('done','dropped') ORDER BY id LIMIT 3").all();
    open.forEach(t => db.prepare("UPDATE tasks SET due_at = ?, due_basis = 'set' WHERE id = ?").run('2026-10-01', t.id));
    db.prepare(`INSERT INTO enquiries (name, phone, email, consent, source, status, created_at, updated_at)
      VALUES ('Waiting Lead', '7399999999', 'waiting@example.org', 'yes', 'website', 'new', ?, ?)`).run(long, long);
    db.close();
    check('there is open work to make late', open.length > 0, open.length + ' steps');

    const sla0 = (await call('/api/staff/command/sla', A)).body;
    check('the switch starts ON for every office', sla0.on === true, JSON.stringify(sla0.on));
    /* A limit of the office's own, to see that it survives the switch. */
    await call('/api/staff/command/sla', { method: 'PUT', headers: { Cookie: admin }, body: { leads: 30 } });

    /* ------------------------------------------------ ON: as before */
    let c = (await call('/api/staff/command', A)).body;
    check('ON: the board says the clocks are running', c.slaOn === true);
    check('ON: late work is counted', c.headline.late > 0, 'late ' + c.headline.late);
    check('ON: the message queue is late', (c.queues.find(q => q.key === 'messages') || {}).late > 0);
    let lc = { summary: (await call('/api/staff/leads/command?summary=1', A)).body };
    check('ON: the Leads command has the lead past its SLA', lc.summary && lc.summary.overdue > 0, JSON.stringify(lc.summary && lc.summary.overdue));
    const tON = (await call('/api/staff/tasks?state=late', A)).body;
    const lateTasksOn = (tON.tasks || tON.rows || []).length;
    check('ON: the tasks board lists late steps', lateTasksOn > 0, String(lateTasksOn));

    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    await ctx.addCookies([{ name: admin.split('=')[0], value: admin.split('=').slice(1).join('='), domain: 'localhost', path: '/' }]);
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    await page.goto('http://localhost:' + PORT + '/ops', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#wsum button');
    await page.waitForTimeout(500);

    const tiles = await page.$$eval('#wsum button span', s => s.map(x => x.textContent));
    check('the work board has no Late tile', !tiles.some(t => /late/i.test(t)) && tiles.length === 6, tiles.join(' | '));
    const heads = await page.$$eval('#wbHead th', s => s.map(x => x.textContent));
    check('and no Late column', !heads.some(t => /^late$/i.test(t.trim())), heads.join(' | '));
    check('and no "late" in any of its cells', !/\blate\b/i.test(await page.textContent('#workSec')));
    const sum = await page.textContent('#summary');
    check('the top says how much work is done, not what is late', /of \d+ pieces of work are done/.test(sum) && !/SLA|late/i.test(sum), sum);
    const g = await page.textContent('#gnum');
    check('the ring is the share done', g === Math.round(100 * c.work.done / c.work.total) + '%', g + ' vs ' + c.work.done + '/' + c.work.total);
    check('ON: the queues still say their SLA', /SLA/.test(await page.textContent('#lanes')));
    await page.screenshot({ path: '/tmp/sla-on.png' });

    /* ------------------------------------- switch OFF, on the screen */
    await page.click('#slaBtn');
    await page.waitForSelector('#slaOnSw');
    check('Set SLAs opens with the SLA clocks switch, on', (await page.$eval('#slaOnSw', b => b.getAttribute('aria-checked'))) === 'true'
      && /queues show time limits/.test(await page.textContent('#slaWS')));
    check('the switch is first, above the limits', await page.evaluate(() => {
      const f = document.getElementById('slaForm'); return f.firstElementChild.classList.contains('slaw'); }));
    await page.click('#slaOnSw');
    check('switching it says what off means', /nothing is shown as late/i.test(await page.textContent('#slaWS'))
      && !(await page.$eval('#slaOffNote', n => n.hidden)));
    await page.screenshot({ path: '/tmp/sla-switch-off.png' });
    await page.click('#slaForm .slasave button');
    let said = '';
    for (let i = 0; i < 40 && !/off for the whole office/.test(said); i++) { await page.waitForTimeout(150); said = await page.textContent('#slaMsg'); }
    check('saving says the clocks are off', /off for the whole office/.test(said), said);
    await page.waitForTimeout(800);

    const sla1 = (await call('/api/staff/command/sla', A)).body;
    check('the switch is stored OFF', sla1.on === false);
    check('the limits are kept as they were', sla1.clocks.leads === 30 && sla1.clocks.messages === 24, JSON.stringify(sla1.clocks));

    c = (await call('/api/staff/command', A)).body;
    check('OFF: the board says so', c.slaOn === false);
    check('OFF: nothing is late in the headline', c.headline.late === 0);
    check('OFF: no queue has anything late or close', c.queues.every(q => !q.late && !q.soon), c.queues.filter(q => q.late || q.soon).map(q => q.key).join(','));
    check('OFF: no row anywhere is late or close', JSON.stringify(c.queues.map(q => q.rows)).match(/"state":"(late|soon)"/) === null);
    check('OFF: no counsellor is behind or late', c.counsellors.every(x => !x.late && !x.lateMessages && x.health !== 'behind' && x.onTime == null));
    check('OFF: no stop on the journey has late students', (c.journey || []).every(p => !p.late));
    check('OFF: the work board counts no late work', !c.work.late);
    check('OFF: the work is still all there', c.work.total > 0 && c.queues.find(q => q.key === 'messages').total > 0);
    lc = (await call('/api/staff/leads/command', A)).body;
    lc.summary = (await call('/api/staff/leads/command?summary=1', A)).body;
    check('OFF: the Leads command has nothing overdue or escalated', lc.summary.overdue === 0 && lc.summary.escalated === 0 && lc.slaOn === false,
      JSON.stringify({ o: lc.summary.overdue, e: lc.summary.escalated }));
    check('OFF: the lead is still in the call list', (lc.queue || []).some(q => q.name === 'Waiting Lead'));
    check('OFF: nobody is scored against the lead SLA', (lc.board || []).every(p => p.inSla == null));
    const tOFF = (await call('/api/staff/tasks?state=late', A)).body;
    check('OFF: the tasks board has no late steps', (tOFF.tasks || tOFF.rows || []).length === 0);
    const conv = (await call('/api/staff/conversations', A)).body;
    if (conv && conv.summary) check('OFF: no conversation is late', conv.summary.late === 0);
    const mine = (await call('/api/staff/command', { headers: { Cookie: kavya } })).body;
    check('OFF: a counsellor\'s own board has nothing late', mine.headline && mine.headline.late === 0);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#wsum button');
    await page.waitForTimeout(500);
    check('OFF: the screen knows', await page.evaluate(() => document.body.classList.contains('sla-off')));
    const lanes = await page.textContent('#lanes');
    check('OFF: the queues carry no SLA, late, close or on-time words', !/SLA|\blate\b|\bclose\b|on time/i.test(lanes), lanes.slice(0, 160));
    check('OFF: the counsellor table hides Status, Late steps, Oldest late, On time', await page.evaluate(() =>
      [...document.querySelectorAll('.crew th')].filter(t => /Status|Late steps|Oldest late|On time/.test(t.textContent)).every(t => getComputedStyle(t).display === 'none')));
    const visibleText = await page.evaluate(() => document.querySelector('main').innerText);
    check('OFF: the word "late" appears nowhere on the screen', !/\blate\b/i.test(visibleText), (visibleText.match(/.{30}\blate\b.{30}/i) || [''])[0]);
    check('OFF: nor "past the SLA"', !/past the/i.test(visibleText));
    check('OFF: no "SLA" anywhere on the screen', !/\bSLAs?\b/.test(visibleText.replace(/Set SLAs/g, '')), (visibleText.match(/.{30}\bSLA.{30}/) || [''])[0]);
    check('OFF: the Leads waiting tile says who is waiting, in calm colours', /waiting for a first call/.test(await page.textContent('#lwT'))
      && !(await page.$eval('#leadW', e => e.classList.contains('bad'))));
    check('OFF: no red badge on the journey', (await page.$$('.stop .late')).length === 0);
    await page.click('[data-q="messages"]');
    await page.waitForTimeout(400);
    check('OFF: a queue opens with no Late / Close / On time filters', (await page.$$('#dFilters [data-f]')).length === 0);
    const drawer = await page.textContent('#dList');
    check('OFF: its rows say how long, never how late', /waiting/.test(drawer) && !/past the|\blate\b|left of/i.test(drawer), drawer.slice(0, 120));
    check('OFF: and its heading names no SLA', !/SLA/.test(await page.textContent('#dSub')));
    await page.screenshot({ path: '/tmp/sla-off.png' });
    await page.keyboard.press('Escape');
    await page.goBack().catch(() => {});

    /* ------------------------------------ the other screens, OFF */
    const other = async (url, sel) => {
      await page.goto('http://localhost:' + PORT + url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1800);
      return page.evaluate(s => (document.querySelector(s) || document.body).innerText, sel || 'main');
    };
    const LCtext = await other('/leads-command');
    await page.screenshot({ path: '/tmp/sla-off-leadcommand.png', fullPage: true });
    const hits = t => (t.replace(/Set SLAs/g, '').match(/.{0,40}(\bSLAs?\b|\blate\b|overdue|escalat|past the).{0,40}/gi) || []);
    check('OFF: the Leads command page carries no SLA, late, overdue or escalated words', hits(LCtext).length === 0, hits(LCtext).join(' | '));
    check('OFF: and still lists the lead waiting', /Waiting Lead/.test(LCtext));
    await page.goto('http://localhost:' + PORT + '/ops', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#wsum button');
    await page.click('[data-optab="students"]').catch(() => {});
    await page.waitForTimeout(800);
    const STtext = await page.evaluate(() => document.querySelector('main').innerText);
    check('OFF: the Students tab carries none of them', hits(STtext).length === 0, hits(STtext).join(' | '));
    const cs = await ctx.newPage();
    await cs.goto('http://localhost:' + PORT + '/counsellor', { waitUntil: 'domcontentloaded' });
    await cs.waitForTimeout(2000);
    const CStext = await cs.evaluate(() => document.body.innerText);
    check('OFF: nor the counsellor screen', hits(CStext).length === 0, hits(CStext).join(' | '));
    await cs.close();

    /* ------------------------------------ the sweeps, with the switch */
    const SLASW = require(path.join(ROOT, 'server/slaswitch.js'));
    const SLA = require(path.join(ROOT, 'server/sla.js'));
    const TASKS = require(path.join(ROOT, 'server/tasks.js'));
    const store = { v: { on: false }, content: () => store.v, setContent: (k, v) => { store.v = v; } };
    SLASW.bind(store);
    const row = { due_at: '2026-10-01', status: 'open', due_basis: 'set' };
    check('OFF: a step a month past its date is not late', TASKS.lateness(row) === null && TASKS.isLate(row) === false);
    const fakeDb = { allStudents: () => [{ id: 1, name: 'A' }], allTasks: () => [Object.assign({ id: 1, student_id: 1, title: 'SOP' }, row)] };
    let plan = null; try { plan = SLA.plan(fakeDb, Date.now()); } catch (e) { plan = { err: e.message }; }
    check('OFF: the 10am sweep chases nobody', plan && Array.isArray(plan.jobs) && plan.jobs.length === 0, JSON.stringify(plan).slice(0, 80));
    SLASW.set(true, 'test');
    check('ON again: the same step is late', TASKS.lateness(row) > 0);
    SLASW.bind(null);

    /* ------------------------------------------------ the guard rails */
    const bad1 = await call('/api/staff/command/sla', { method: 'PUT', headers: { Cookie: admin }, body: { on: 'no' } });
    check('a switch that is not on or off is refused', bad1.status === 422);
    const notAdmin = await call('/api/staff/command/sla', { method: 'PUT', headers: { Cookie: kavya }, body: { on: true } });
    check('only an administrator can switch it', notAdmin.status === 403, String(notAdmin.status));
    check('so it is still off', (await call('/api/staff/command/sla', A)).body.on === false);

    /* ------------------------------------------------ back ON */
    const back = await call('/api/staff/command/sla', { method: 'PUT', headers: { Cookie: admin }, body: { on: true } });
    check('switching back on is accepted', back.status === 200 && back.body.on === true && back.body.switched === true);
    c = (await call('/api/staff/command', A)).body;
    check('ON again: the late work is back', c.slaOn === true && c.headline.late > 0);
    check('ON again: with the same limits', back.body.clocks.leads === 30);
    lc = { summary: (await call('/api/staff/leads/command?summary=1', A)).body };
    check('ON again: the lead is overdue again', lc.summary.overdue > 0);

    /* ------------------------------------------------ phones */
    const ph = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
    await ph.addCookies([{ name: admin.split('=')[0], value: admin.split('=').slice(1).join('='), domain: 'localhost', path: '/' }]);
    const pp = await ph.newPage();
    await pp.goto('http://localhost:' + PORT + '/ops', { waitUntil: 'domcontentloaded' });
    await pp.waitForSelector('#wsum button');
    await pp.waitForTimeout(400);
    await pp.click('#slaBtn').catch(() => {});
    await pp.waitForSelector('#slaOnSw').catch(() => {});
    await pp.waitForTimeout(700);
    const fits = await pp.$eval('#slaOnSw', b => { const r = b.getBoundingClientRect(); return r.right <= innerWidth && r.width >= 50; }).catch(() => false);
    check('on a phone the switch is on screen and big enough to tap', fits);
    await pp.screenshot({ path: '/tmp/sla-phone.png' });

    check('no script errors', errs.length === 0, errs.join(' | '));
  } catch (e) {
    check('crashed', false, e.stack || e.message);
  } finally {
    if (browser) await browser.close();
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  console.log(ok.map(x => '  ok   ' + x).join('\n'));
  console.log(bad.map(x => '  FAIL ' + x).join('\n'));
  console.log('slaswitchtest: ' + ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
