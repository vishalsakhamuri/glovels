const { chromium, devices } = require('playwright');
/* Patch 334: a Back arrow on the phone bar — in a file, between screens, and the phone's own back. */
const B = 'http://localhost:' + (process.env.PORT || 8099);
let pass = 0, fail = 0; const check = (n, ok, d) => { ok ? pass++ : fail++; console.log((ok ? '  ✓ ' : '  ✗ ') + n + (ok ? '' : ' — ' + (d || ''))); };
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext(Object.assign({}, devices['Pixel 7']));
  await ctx.request.post(B + '/api/auth/login', { data: { email: 'admin@glovels.com', password: 'glovels123' } });
  /* Patch 339: a lead to open, so "Back closes the lead" is really exercised. */
  try {
    const { DatabaseSync } = require('node:sqlite');
    const d0 = new DatabaseSync((process.env.DATA_DIR || '/tmp/db-' + (process.env.PORT || 8099)) + '/glovels.db');
    const t0 = new Date().toISOString();
    d0.prepare("INSERT INTO enquiries (name, phone, email, consent, source, status, created_at, updated_at) VALUES ('Back Test Lead', '9876512345', 'backtest@example.org', 'yes', 'website', 'new', ?, ?)").run(t0, t0);
    d0.close();
  } catch (e) { console.log('  (could not add a lead: ' + e.message + ')'); }
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  // counsellor: open a file, back returns to the list on the same page
  await p.goto(B + '/counsellor', { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1200);
  const y0 = await p.evaluate(() => scrollY);
  await p.click('[data-open]'); await p.waitForTimeout(1500);
  const y1 = await p.evaluate(() => scrollY);
  check('a back arrow is on the bar in a student file', await p.isVisible('.glv-mm-back'));

  await p.click('.glv-mm-back'); await p.waitForTimeout(900);
  check('back from the file returns to the list, same page', /\/counsellor/.test(p.url()) && (await p.evaluate(() => scrollY)) < y1 - 500, p.url() + ' ' + y1 + '→' + await p.evaluate(() => scrollY));
  // phone's own back gesture does the same
  await p.click('[data-open]'); await p.waitForTimeout(1200);
  await p.goBack(); await p.waitForTimeout(900);
  check("the phone's own back also returns to the list", /\/counsellor/.test(p.url()) && (await p.evaluate(() => scrollY)) < 800, p.url());
  // between screens: counsellor -> leads by the menu, back returns
  await p.click('.glv-mm-btn'); await p.waitForTimeout(300);
  await p.click('.glv-mm nav a[href*="leads"]:not([href*="command"])'); await p.waitForLoadState('domcontentloaded'); await p.waitForTimeout(1000);
  check('went to leads', /leads/.test(p.url()), p.url());
  /* Patch 346: on a phone the Leads page is cards; a card's name opens the
     History & comments panel. */
  await p.waitForTimeout(800);
  const row = p.locator('#lbPhone [data-open]:visible').first();
  check('there is a lead to open', (await row.count()) > 0);
  if (await row.count()) {
    await row.click(); await p.waitForTimeout(1200);
    check('patch 339: the lead opened', await p.evaluate(() => !!document.querySelector('#lbPanel.open')));
    await p.click('.glv-mm-back'); await p.waitForTimeout(900);
    check('back from a lead stays on leads', /leads/.test(p.url()), p.url());
    check('patch 339: and closes the lead', await p.evaluate(() => !document.querySelector('#lbPanel.open')));
    await row.click(); await p.waitForTimeout(1000);
    check('patch 339: on a phone the open lead\'s \u00d7 is below the menu bar, not under it', await p.evaluate(() => {
      const x = document.querySelector('#lbPanel [data-pclose]').getBoundingClientRect(), bar = document.querySelector('.glv-mm').getBoundingClientRect();
      return x.top >= bar.bottom - 1 && document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2).closest('[data-pclose]'); }));
    await p.click('#lbPanel [data-pclose]'); await p.waitForTimeout(600);
    check('patch 339: closing a lead with its \u00d7 leaves no dead Back step', await p.evaluate(() => !(history.state && history.state.glvScreen)));
  }
  await p.click('.glv-mm-back'); await p.waitForTimeout(1500);
  check('back on leads goes to the screen you came from', /counsellor/.test(p.url()), p.url());
  // chat list shows back
  await p.goto(B + '/chat', { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(800);
  check('chat list has the back arrow', await p.isVisible('.glv-mm-back'));

  // desktop untouched
  const d = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await d.request.post(B + '/api/auth/login', { data: { email: 'admin@glovels.com', password: 'glovels123' } });
  const q = await d.newPage(); await q.goto(B + '/counsellor', { waitUntil: 'domcontentloaded' });
  check('no back arrow on a laptop', !(await q.isVisible('.glv-mm-back')));
  check('no script errors', errs.length === 0, errs.join(' | '));
  console.log(pass + ' passed, ' + fail + ' failed');
  await b.close(); process.exit(fail ? 1 : 0);
})();
