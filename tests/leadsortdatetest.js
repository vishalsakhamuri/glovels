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

  /* Patch 346: the Leads page no longer has the eight periods and the Sort
     menu of patch 335 — the spec gives it a Time filter (any, 7 days, 30
     days) and three orders (Needs action first, Newest first, Next
     follow-up), tested in tests/leadbooktest.js. The server's ?period= and
     ?sort= on /api/staff/leads stay (Leads command and other callers), and
     are checked here. */
  const ours = new Set(Object.values(ids));
  const at = id => { const r = new DatabaseSync(DB); const v = r.prepare('SELECT created_at FROM enquiries WHERE id = ?').get(id).created_at; r.close(); return Date.parse(v); };
  const api = async q => (await (await staff.request.get(BASE + '/api/staff/leads' + q)).json());
  for (const p of Object.keys(expect)) {
    const got = ((await api('?period=' + p)).leads || []).map(l => l.id).filter(i => ours.has(i)).sort((a, b) => a - b);
    check('the server\u2019s period "' + p + '" holds exactly its leads', JSON.stringify(got) === JSON.stringify(idsOf(expect[p])), JSON.stringify(got));
  }
  const sv = await api('?period=lastmonth&sort=oldest');
  const svIds = (sv.leads || []).map(l => l.id).filter(i => ours.has(i));
  check('the server gives the same last month, oldest first', JSON.stringify(svIds) === JSON.stringify(idsOf(expect.lastmonth).sort((a, b) => at(a) - at(b))), JSON.stringify(svIds));
  check('and says so', sv.period === 'lastmonth' && sv.sort === 'oldest');
  check('while the summary stays the whole book', sv.summary && sv.summary.total >= Object.keys(ids).length);
  const junk = await api('?period=<script>&sort=drop');
  check('a nonsense period or order is the default', junk.period === 'all' && junk.sort === 'newest');
  for (const k of ['oldest', 'due', 'overdue', 'most', 'least', 'az', 'za']) {
    const r2 = await api('?sort=' + k);
    check('the server answers the order ' + k, r2.sort === k && (r2.leads || []).filter(l => ours.has(l.id)).length === ours.size);
  }

  /* The new page: the Time filter and the three orders. */
  const page = await staff.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.goto(BASE + '/leads', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#lbRows tr[data-row]');
  /* Patch 353: the eight choices of "When they came in" (tests/leaddatefiltertest.js). */
  check('the Time filter offers the eight When they came in choices', JSON.stringify(await page.$$eval('#fTime option', o => o.map(x => x.textContent))) === '["Any time","Today","Yesterday","Last 7 days","This month","Last month","Last 30 days","Custom range…"]');
  check('the Sort offers the three orders, Needs action first by default', JSON.stringify(await page.$$eval('#fSort option', o => o.map(x => x.textContent))) === '["Needs action first","Newest first","Next follow-up"]' && (await page.$eval('#fSort', s => s.value)) === 'action');

  check('no script errors', errs.length === 0, errs.join(' | '));

  await browser.close();
  console.log(ok.map(x => '  ok   ' + x).join('\n'));
  console.log(bad.map(x => '  FAIL ' + x).join('\n'));
  console.log(ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
