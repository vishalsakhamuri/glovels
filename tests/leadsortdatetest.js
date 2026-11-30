/**
 * Patch 335: the date filter and the Sort menu on the Leads screen.
 *
 * Leads are written straight into the database with the creation times the
 * test needs — just after midnight in Hyderabad (still the day before in UTC),
 * the last minute of last month, the first minute of this one — because those
 * edges are where a date filter is wrong. Then the screen is driven the way a
 * counsellor would: pick a period, pick an order, combine them with the other
 * filters, change page, leave and come back, clear.
 *
 *   ./tests/srv.sh 8099 && node tests/leadsortdatetest.js
 */
const { chromium } = require('playwright');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const BASE = 'http://localhost:' + (process.env.PORT || 8099);
const DB = path.join(process.env.DATA_DIR || '/tmp/db-' + (process.env.PORT || 8099), 'glovels.db');
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + note : ''));

/* India's calendar, done independently of the code under test. */
const IST = 5.5 * 36e5;
const now = Date.now();
const today = new Date(now + IST).toISOString().slice(0, 10);
const Y = Number(today.slice(0, 4)), M = Number(today.slice(5, 7));
const ist = (day, hhmm) => new Date(Date.parse(day + 'T' + hhmm + ':00+05:30')).toISOString();
const plus = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const monthFirst = back => new Date(Date.UTC(Y, M - 1 - back, 1)).toISOString().slice(0, 10);
const wd = new Date(Date.parse(today + 'T00:00:00Z')).getUTCDay();
const monday = plus(today, -((wd + 6) % 7));

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const staff = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await staff.request.post(BASE + '/api/auth/login', { data: { email: 'admin@glovels.com', password: 'glovels123' } });
  const boot = await (await staff.request.get(BASE + '/api/staff/leads')).json();
  const crew = boot.counsellors || [];
  check('there is a counsellor to give leads to', crew.length > 0, crew.length + ' counsellors');
  const A = crew[0] ? crew[0].id : null, B = crew[1] ? crew[1].id : A;

  /* ------------------------------------------------------------- the book */
  const db = new DatabaseSync(DB);
  const ids = {}, owner = {};
  let n = 0;
  const add = (key, at, o) => {
    o = o || {};
    n++;
    const r = db.prepare(`INSERT INTO enquiries (name, phone, email, consent, source, status, owner_id, next_at, created_at, updated_at)
      VALUES (?, ?, ?, 'yes', ?, ?, ?, ?, ?, ?)`).run(o.name || ('T335 ' + key), String(7300000000 + n), 't335-' + n + '@example.org',
      o.source || 'website', o.status || 'new', o.owner === undefined ? null : o.owner, o.next || '', at, at);
    ids[key] = Number(r.lastInsertRowid);
    owner[key] = o.owner === undefined ? null : o.owner;
    (o.calls ? Array.from({ length: o.calls }) : []).forEach((_, i) =>
      db.prepare(`INSERT INTO lead_notes (lead_id, who, kind, body, created_at) VALUES (?, 'Test', 'call', 'Rang', ?)`).run(ids[key], at));
  };
  add('today', ist(today, '23:58'),   /* the newest, whatever the hour */ { name: 'Zara Today', source: 'whatsapp', owner: A, calls: 2, next: plus(today, 3) });
  add('midnight', ist(today, '00:20'), { name: 'Aarav Midnight', source: 'website', owner: B });   // still yesterday in UTC
  add('yday', ist(plus(today, -1), '23:50'), { name: 'Bina Yesterday', source: 'whatsapp', owner: A, next: plus(today, -1) });
  add('monday', ist(monday, '09:05'), { name: 'Chetan Monday', source: 'facebook', owner: A, calls: 5 });
  add('first', ist(monthFirst(0), '00:05'), { name: 'Deepa First', source: 'google', owner: A, calls: 1, next: plus(today, 1) });
  add('lmEnd', ist(plus(monthFirst(0), -1), '23:59'), { name: 'Esha LastMonthEnd', source: 'whatsapp', owner: A });
  add('lmMid', ist(plus(monthFirst(1), 14), '12:00'), { name: 'farhan lastmonthmid', source: 'website', owner: B, calls: 3, next: plus(today, -6) });
  add('lmStart', ist(monthFirst(1), '00:01'), { name: 'Gauri LastMonthStart', source: 'website', status: 'converted', owner: A });
  add('m2', ist(plus(monthFirst(2), 9), '12:00'), { name: 'Harsh TwoBack', source: 'blog', status: 'lost', calls: 1 });
  add('m3', ist(plus(monthFirst(3), 9), '12:00'), { name: 'Isha ThreeBack', source: 'website' });
  add('m6', ist(plus(monthFirst(6), 9), '12:00'), { name: 'Jai SixBack', source: 'website' });
  add('lastYear', ist((Y - 1) + '-12-31', '23:30'), { name: 'Kavya LastYear', source: 'website' });
  add('noname', ist(plus(today, -2), '11:00'), { name: ' ', source: 'website' });
  /* Enough of this month to need a second page. */
  for (let i = 0; i < 28; i++) add('fill' + i, ist(monthFirst(0) <= plus(today, -1) ? plus(today, -1) : today, String(10 + (i % 9)).padStart(2, '0') + ':' + String(i).padStart(2, '0')),
    { name: 'Filler ' + String(i).padStart(2, '0'), source: 'instagram' });
  db.close();

  /* What each period must hold, worked out here. */
  const dayOf = k => { const r = new DatabaseSync(DB); const v = r.prepare('SELECT created_at FROM enquiries WHERE id = ?').get(ids[k]).created_at; r.close(); return new Date(Date.parse(v) + IST).toISOString().slice(0, 10); };
  const all = Object.keys(ids);
  const within = (from, to) => all.filter(k => { const d = dayOf(k); return d >= from && d <= to; });
  const expect = {
    today: within(today, today),
    week: within(monday, today),
    month: within(monthFirst(0), today),
    lastmonth: within(monthFirst(1), plus(monthFirst(0), -1)),
    last3: within(monthFirst(2), today),
    last6: within(monthFirst(5), today),
    year: within(Y + '-01-01', today),
  };
  const idsOf = keys => keys.map(k => ids[k]).sort((a, b) => a - b);

  /* -------------------------------------------------------- on the screen */
  const page = await staff.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.goto(BASE + '/leads', { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => sessionStorage.clear());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#leadRows tr[data-lead]');
  await page.waitForTimeout(600);

  const ours = new Set(Object.values(ids));
  const visible = async () => (await page.$$eval('#leadRows tr[data-lead]', r => r.map(x => Number(x.dataset.lead)))).filter(i => ours.has(i));
  /* Every row of the filtered book, across every page — read from the screen. */
  const everyRow = async () => {
    const got = [];
    await page.evaluate(() => { PAGE_AT.lead = 0; paint(); });
    for (let g = 0; g < 20; g++) {
      got.push(...await visible());
      const next = await page.$('#leadPager button.pgb:last-child:not([disabled])');
      if (!next) break;
      await next.click(); await page.waitForTimeout(60);
    }
    return got;
  };
  const choose = async (sel, v) => { await page.selectOption(sel, v); await page.waitForTimeout(120); };
  const sortBy = async k => { await page.click('#sortBtn'); await page.waitForTimeout(200); await page.click('#sortMenu [data-sort="' + k + '"]'); await page.waitForTimeout(150); };

  check('the date dropdown sits right after Anybody', await page.evaluate(() =>
    document.getElementById('fOwner').nextElementSibling === document.getElementById('fDate')));
  check('it opens on All time', (await page.$eval('#fDate', s => s.value)) === '' && (await page.$eval('#fDate option', o => o.textContent)) === 'All time');
  check('it offers the eight periods, in order', JSON.stringify(await page.$$eval('#fDate option', o => o.map(x => x.textContent))) ===
    JSON.stringify(['All time', 'Today', 'This week', 'This month', 'Last month', 'Last 3 months', 'Last 6 months', 'This year']));

  for (const p of Object.keys(expect)) {
    await choose('#fDate', p);
    const got = (await everyRow()).sort((a, b) => a - b);
    const want = idsOf(expect[p]);
    check('Select ' + p + ' → only that period\'s leads', JSON.stringify(got) === JSON.stringify(want), got.length + ' shown, ' + want.length + ' expected');
  }
  await choose('#fDate', 'today');
  check('a lead at 00:20 in India is today, though it is yesterday in UTC', (await everyRow()).includes(ids.midnight));
  check('and 23:50 yesterday is not', !(await everyRow()).includes(ids.yday));
  check('the selected period is marked as an active filter', await page.$eval('#fDate', s => s.classList.contains('on')));
  check('the book tab counts the rows shown', Number(await page.textContent('#nBook')) === expect.today.length, await page.textContent('#nBook'));
  check('the counter tiles count the period', Number(await page.textContent('#kAll')) === expect.today.length, await page.textContent('#kAll'));
  check('a sentence says what is shown', /Showing\s+\d+\s+of/.test(await page.textContent('#viewNote')), await page.textContent('#viewNote'));
  await choose('#fDate', '');

  /* -------------------------------------------------------------- sorting */
  check('the Sort button says the order', (await page.textContent('#sortLabel')) === 'Newest first');
  await page.click('#sortBtn'); await page.waitForTimeout(250);
  const menu = await page.$$eval('#sortMenu [data-sort]', b => b.map(x => x.textContent.trim()));
  check('the menu has the eight orders', menu.length === 8 && menu.includes('Follow-up overdue first') && menu.includes('Name Z–A'), menu.join(', '));
  check('grouped under Date, Follow-ups and Lead', JSON.stringify(await page.$$eval('#sortMenu h6', h => h.map(x => x.textContent))) === '["Date","Follow-ups","Lead"]');
  check('the current order is ticked', (await page.$eval('#sortMenu [aria-checked="true"]', b => b.dataset.sort)) === 'newest');
  await page.keyboard.press('Escape'); await page.waitForTimeout(100);
  check('Escape closes the menu', await page.$eval('#sortMenu', m => m.hidden));

  const at = id => { const r = new DatabaseSync(DB); const v = r.prepare('SELECT created_at FROM enquiries WHERE id = ?').get(id).created_at; r.close(); return Date.parse(v); };
  const sorted = (arr, f) => arr.every((x, i) => i === 0 || f(arr[i - 1], x));
  let rows = await everyRow();
  check('Newest first → latest leads first', sorted(rows, (a, b) => at(a) >= at(b)) && rows[0] === ids.today, 'first ' + rows[0]);
  await sortBy('oldest');
  rows = await everyRow();
  check('Oldest first → earliest leads first', sorted(rows, (a, b) => at(a) <= at(b)) && rows[0] === ids.lastYear, 'first ' + rows[0]);
  check('the button shows the order chosen, marked', (await page.textContent('#sortLabel')) === 'Oldest first' && await page.$eval('#sortBtn', b => b.classList.contains('on')));
  await page.click('#sortBtn'); await page.waitForTimeout(200);
  check('and the menu ticks it', (await page.$eval('#sortMenu [aria-checked="true"]', b => b.dataset.sort)) === 'oldest');
  await page.keyboard.press('Escape');

  await sortBy('overdue');
  rows = await everyRow();
  /* Overdue: lmMid's date passed six days ago, yday's yesterday; then the open
     leads nobody has called that came in a day or more ago, oldest first. */
  check('Follow-up overdue first → missed follow-up dates at the top, longest overdue first',
    rows[0] === ids.lmMid && rows[1] === ids.yday, JSON.stringify(rows.slice(0, 3)));
  check('then the leads nobody has called, oldest first', rows[2] === ids.lastYear && rows.indexOf(ids.lastYear) < rows.indexOf(ids.m6), JSON.stringify(rows.slice(2, 5)));
  check('a converted or lost lead is never overdue', rows.indexOf(ids.lmStart) > rows.indexOf(ids.fill0) && rows.indexOf(ids.m2) > rows.indexOf(ids.fill0));
  check('a lead with a date still to come is not overdue', rows.indexOf(ids.first) > rows.indexOf(ids.lmMid));

  await sortBy('due');
  rows = await everyRow();
  check('Follow-up due soonest → tomorrow, then in three days, then the late ones',
    rows[0] === ids.first && rows[1] === ids.today && rows.indexOf(ids.yday) < rows.indexOf(ids.lmMid) && rows.indexOf(ids.lmMid) < rows.indexOf(ids.fill0),
    JSON.stringify(rows.slice(0, 4)));

  await sortBy('most');
  rows = await everyRow();
  check('Most follow-ups → 5, 3, 2 …', rows[0] === ids.monday && rows[1] === ids.lmMid && rows[2] === ids.today, JSON.stringify(rows.slice(0, 3)));
  await sortBy('least');
  rows = await everyRow();
  check('Least follow-ups → nobody-called first, the 5 last', rows[rows.length - 1] === ids.monday);

  const names = async () => page.$$eval('#leadRows tr[data-lead] .lwho-t b', b => b.map(x => x.textContent));
  await sortBy('az');
  await page.evaluate(() => { PAGE_AT.lead = 0; paint(); });
  let nm = await names();
  check('Name A–Z → alphabetical, capitals or not', nm[0] === 'Aarav Midnight' && nm[1] === 'Bina Yesterday', nm.slice(0, 3).join(', '));
  rows = await everyRow();
  check('and a lead with no name goes last', rows[rows.length - 1] === ids.noname);
  await sortBy('za');
  await page.evaluate(() => { PAGE_AT.lead = 0; paint(); });
  nm = await names();
  check('Name Z–A → reverse', nm[0] === 'Zara Today', nm.slice(0, 2).join(', '));

  /* --------------------------------------------------------- combinations */
  await sortBy('newest');
  await choose('#fDate', 'today');
  await choose('#fSource', 'whatsapp');
  rows = await everyRow();
  check('Today + WhatsApp → only today\'s WhatsApp leads', JSON.stringify(rows) === JSON.stringify([ids.today]), JSON.stringify(rows));
  check('changing the source left the period alone', (await page.$eval('#fDate', s => s.value)) === 'today');
  await choose('#fSource', '');
  await choose('#fDate', 'month');
  await choose('#fOwner', String(A));
  rows = (await everyRow()).sort((a, b) => a - b);
  const wantA = idsOf(expect.month.filter(k => owner[k] === A));
  check('This month + one counsellor → only this month\'s leads that are theirs', JSON.stringify(rows) === JSON.stringify(wantA), JSON.stringify(rows) + ' vs ' + JSON.stringify(wantA));
  check('changing the owner left the period alone', (await page.$eval('#fDate', s => s.value)) === 'month');
  await choose('#fOwner', '');
  await page.fill('#fQ', 'filler 1'); await page.waitForTimeout(150);
  rows = await everyRow();
  check('Search + date filter → both apply', rows.length >= 1 && rows.every(id => expect.month.includes(Object.keys(ids).find(k => ids[k] === id))), rows.length + ' rows');
  await sortBy('oldest');
  check('sorting kept the search and the period', (await page.$eval('#fQ', i => i.value)) === 'filler 1' && (await page.$eval('#fDate', s => s.value)) === 'month');
  await page.fill('#fQ', ''); await page.waitForTimeout(150);

  /* ------------------------------------------------------------- paging */
  await page.evaluate(() => { PAGE_AT.lead = 0; paint(); });
  const p1 = await visible();
  check('This month, oldest first, runs to a second page', !!(await page.$('#leadPager [data-pg]')), p1.length + ' on page 1');
  await page.click('#leadPager button.pgb:last-child');
  await page.waitForTimeout(150);
  const p2 = await visible();
  check('Change page → the period and the order still apply', p2.length > 0 && p2.every(id => expect.month.includes(Object.keys(ids).find(k => ids[k] === id)))
    && at(p2[0]) >= at(p1[p1.length - 1]), p2.length + ' on page 2');
  check('the pager counts the filtered book', /of\s+\d+\s+enquiries/.test(await page.textContent('#leadPager')) &&
    Number((await page.textContent('#leadPager')).match(/of\s+(\d+)/)[1]) === expect.month.length);

  /* ------------------------------------------ leaving and coming back */
  await page.goto(BASE + '/leads-command', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(500);
  await page.goto(BASE + '/leads', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#leadRows tr[data-lead]');
  await page.waitForTimeout(600);
  check('coming back to Leads keeps the period', (await page.$eval('#fDate', s => s.value)) === 'month');
  check('and the order', (await page.textContent('#sortLabel')) === 'Oldest first');
  check('and the page they were on', JSON.stringify(await visible()) === JSON.stringify(p2));

  /* ------------------------------------------------------- empty, clear */
  await page.fill('#fQ', 'nobody-called-this-zzz'); await page.waitForTimeout(150);
  check('nothing matching → a proper empty state', /No leads match these filters/.test(await page.textContent('#leadRows')));
  check('with a way out', !!(await page.$('#leadRows [data-clear-filters]')));
  await page.click('#leadRows [data-clear-filters]'); await page.waitForTimeout(300);
  check('Clear filters → every filter back to its default', await page.evaluate(() =>
    ['fStatus', 'fSource', 'fOwner', 'fDate', 'fQ'].every(i => document.getElementById(i).value === '')));
  check('and Newest first', (await page.textContent('#sortLabel')) === 'Newest first');
  check('and the whole book, from page 1', (await page.textContent('#nBook')) === String(Object.keys(ids).length + (boot.total || 0))
    && (await visible())[0] === ids.today, await page.textContent('#nBook'));
  check('the Clear button goes when nothing is set', await page.$eval('#clearFilters', b => b.hidden));
  await choose('#fDate', 'lastmonth');
  check('it comes back when a filter is set', !(await page.$eval('#clearFilters', b => b.hidden)));
  await page.click('#clearFilters'); await page.waitForTimeout(200);
  check('and works from the bar too', (await page.$eval('#fDate', s => s.value)) === '');

  /* ---------------------------------------------------------- the server */
  const api = async q => (await (await staff.request.get(BASE + '/api/staff/leads' + q)).json());
  const sv = await api('?period=lastmonth&sort=oldest');
  const svIds = (sv.leads || []).map(l => l.id).filter(i => ours.has(i));
  check('the server gives the same last month, oldest first', JSON.stringify(svIds) === JSON.stringify(idsOf(expect.lastmonth).sort((a, b) => at(a) - at(b))), JSON.stringify(svIds));
  check('and says so', sv.period === 'lastmonth' && sv.sort === 'oldest');
  check('while the summary stays the whole book', sv.summary && sv.summary.total >= Object.keys(ids).length);
  const junk = await api('?period=<script>&sort=drop');
  check('a nonsense period or order is the default', junk.period === 'all' && junk.sort === 'newest');
  /* The screen and the server agree on every order. */
  for (const k of ['oldest', 'due', 'overdue', 'most', 'least', 'az', 'za']) {
    const s2 = (await api('?sort=' + k)).leads.map(l => l.id).filter(i => ours.has(i));
    await sortBy(k);
    const c2 = await everyRow();
    check('server and screen agree on ' + k, JSON.stringify(s2) === JSON.stringify(c2));
  }
  await sortBy('newest');

  /* ------------------------------------------------------------- phones */
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.request.post(BASE + '/api/auth/login', { data: { email: 'admin@glovels.com', password: 'glovels123' } });
  const pp = await phone.newPage();
  await pp.goto(BASE + '/leads', { waitUntil: 'domcontentloaded' });
  await pp.waitForSelector('#leadRows tr[data-lead]');
  await pp.waitForTimeout(500);
  const fits = await pp.evaluate(() => ['fDate', 'sortBtn'].every(i => { const r = document.getElementById(i).getBoundingClientRect(); return r.width > 80 && r.right <= innerWidth + 1; }));
  check('on a phone the date and Sort controls fit the screen', fits);
  await pp.click('#sortBtn'); await pp.waitForTimeout(250);
  const mr = await pp.$eval('#sortMenu', m => { const r = m.getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth }; });
  check('and the menu opens inside it', mr.l >= 0 && mr.r <= mr.w + 1, JSON.stringify(mr));
  await pp.screenshot({ path: '/tmp/leads-335-phone.png' });
  await pp.click('#sortMenu [data-sort="oldest"]'); await pp.waitForTimeout(200);
  check('and sorting works there', (await pp.textContent('#sortLabel')) === 'Oldest first');

  await page.setViewportSize({ width: 1600, height: 1000 });
  await choose('#fDate', 'month');
  await page.click('#sortBtn'); await page.waitForTimeout(250);
  await page.screenshot({ path: '/tmp/leads-335-desktop.png', clip: { x: 300, y: 380, width: 1300, height: 560 } });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 900, height: 1000 });
  await page.waitForTimeout(200);
  await page.screenshot({ path: '/tmp/leads-335-tablet.png' });

  check('no script errors', errs.length === 0, errs.join(' | '));

  await browser.close();
  console.log(ok.map(x => '  ok   ' + x).join('\n'));
  console.log(bad.map(x => '  FAIL ' + x).join('\n'));
  console.log(ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
