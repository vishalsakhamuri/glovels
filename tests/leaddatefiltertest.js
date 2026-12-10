/**
 * Patch 353: "When they came in" on the Leads page.
 *
 * Follows the change request's test cases DF-01 … DF-18. Leads are written
 * straight into the database with the creation times the cases need — just
 * after midnight in India, the last minutes of yesterday, 6/7, 29/30/31 days
 * back, the first and last days of last month — because those edges are
 * where a date filter goes wrong. India's calendar is worked out here,
 * independently of the code under test.
 *
 *   node tests/leaddatefiltertest.js
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const ROOT = '/home/claude/glovels/build';
const PORT = Number(process.env.PORT || 8353);
const BASE = 'http://localhost:' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + String(note).slice(0, 300) : ''));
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
  if (opts && opts.body) req.write(JSON.stringify(opts.body));
  req.end();
});
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };

const IST = 5.5 * 36e5;
const istDay = ms => new Date((ms == null ? Date.now() : ms) + IST).toISOString().slice(0, 10);
const plus = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const TODAY = istDay();
const Y = Number(TODAY.slice(0, 4)), M = Number(TODAY.slice(5, 7));
const first = back => new Date(Date.UTC(Y, M - 1 - back, 1)).toISOString().slice(0, 10);
const ist = (day, hhmm) => new Date(Date.parse(day + 'T' + hhmm + ':00+05:30')).toISOString();
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const label = d => Number(d.slice(8, 10)) + ' ' + MON[Number(d.slice(5, 7)) - 1] + (Number(d.slice(0, 4)) !== Y ? ' ' + d.slice(0, 4) : '');

const RANGES = {
  today: [TODAY, TODAY],
  yesterday: [plus(TODAY, -1), plus(TODAY, -1)],
  '7d': [plus(TODAY, -6), TODAY],
  thismonth: [first(0), TODAY],
  lastmonth: [first(1), plus(first(0), -1)],
  '30d': [plus(TODAY, -29), TODAY],
};
const CF = plus(TODAY, -12), CT = plus(TODAY, -9);   // the custom range

(async () => {
  const dir = '/tmp/db-datefilter-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off' }) });
  let browser = null;
  try {
    for (let i = 0; i < 60; i++) { await sleep(400); if ((await call('/api/health')).status === 200) break; }
    const lr = await call('/api/auth/login', { method: 'POST', body: { email: 'admin@glovels.com', password: 'glovels123' } });
    const cookie = String((lr.headers['set-cookie'] || [])[0] || '').split(';')[0];
    const A = { headers: { Cookie: cookie } };
    const people = (await call('/api/staff/leadbook', A)).body.people || [];
    const P1 = people[0] && people[0].id;

    /* ------------------------------------------------------------ the data */
    const db = new DatabaseSync(dir + '/glovels.db');
    const L = {};
    let n = 0;
    const add = (key, at, o) => {
      o = o || {}; n++;
      const r = db.prepare(`INSERT INTO enquiries (name, phone, email, consent, source, status, owner_id, lost_reason, archived_at, archive_reason, created_at, updated_at)
        VALUES (?, ?, ?, 'yes', ?, ?, ?, ?, ?, ?, ?, ?)`).run('DF ' + key, String(7353000000 + n), 'df353-' + n + '@example.org',
        o.source || 'website', o.status || 'new', o.owner == null ? null : o.owner, o.lost || '', o.arch ? at : '', o.arch ? 'test' : '', at, at);
      L[key] = Number(r.lastInsertRowid);
    };
    if (ist(TODAY, '00:10') <= new Date().toISOString()) add('t0010', ist(TODAY, '00:10'), { source: 'whatsapp', owner: P1 });
    else add('t0010', new Date(Date.now() - 1000).toISOString(), { source: 'whatsapp', owner: P1 });
    add('tNow', new Date(Date.now() - 60e3).toISOString(), { source: 'facebook' });
    add('y2350', ist(plus(TODAY, -1), '23:50'), { source: 'whatsapp' });
    add('y0005', ist(plus(TODAY, -1), '00:05'), { source: 'google', status: 'lost', lost: 'budget' });
    add('d6', ist(plus(TODAY, -6), '12:00'));
    add('d7', ist(plus(TODAY, -7), '12:00'));
    add('d29', ist(plus(TODAY, -29), '12:00'));
    add('d30', ist(plus(TODAY, -30), '12:00'));
    add('d31', ist(plus(TODAY, -31), '12:00'));
    add('first', ist(first(0), '00:05'));
    add('lmLast', ist(plus(first(0), -1), '23:55'), { source: 'facebook', status: 'lost', lost: 'later-intake' });
    add('lmFirst', ist(first(1), '00:05'));
    add('lm2Last', ist(plus(first(1), -1), '23:55'));
    add('cBefore', ist(plus(CF, -1), '23:55'));
    add('cFrom', ist(CF, '00:05'));
    add('cTo', ist(CT, '23:55'));
    add('cAfter', ist(plus(CT, 1), '00:05'));
    add('archToday', new Date(Date.now() - 120e3).toISOString(), { arch: true });
    add('archOld', ist(plus(TODAY, -10), '12:00'), { arch: true });
    /* DF-14: filed today, but the contact it records happened five days ago. */
    add('loggedToday', new Date(Date.now() - 30e3).toISOString(), { source: 'phone' });
    db.prepare(`INSERT INTO lead_notes (lead_id, who, kind, body, created_at) VALUES (?, 'Test', 'call', 'Rang them last week', ?)`).run(L.loggedToday, ist(plus(TODAY, -5), '11:00'));
    db.close();
    const ours = new Set(Object.values(L));
    const name = id => Object.keys(L).find(k => L[k] === id);

    /* Every lead in the book and Archived, read without a filter, so the
       expected totals include whatever else the fresh database holds. */
    const every = async view => {
      const out = [];
      for (let p = 1; p < 100; p++) {
        const r = (await call('/api/staff/leadbook?sort=newest&page=' + p + (view ? '&view=' + view : ''), A)).body;
        out.push(...r.leads); if (p >= r.pages) break;
      }
      return out;
    };
    const BOOK = await every(''), ARCH = await every('archived');
    const within = (list, [f, t]) => list.filter(l => { const d = istDay(Date.parse(l.at)); return d >= f && d <= t; });
    const book = async q => (await call('/api/staff/leadbook?sort=newest&' + q, A)).body;
    const allOf = async q => {
      const out = []; let tot = 0;
      for (let p = 1; p < 100; p++) { const r = await book(q + '&page=' + p); tot = r.total; out.push(...r.leads); if (p >= r.pages) break; }
      return { ids: out.map(l => l.id), total: tot };
    };
    const ourNames = ids => ids.filter(i => ours.has(i)).map(name).sort().join(',');
    const expNames = (list, r) => ourNames(within(list, r).map(l => l.id));

    /* ------------------------------------------------------- the server */
    const SHOULD = {
      today: ['t0010', 'tNow', 'loggedToday'], yesterday: ['y2350', 'y0005'],
      '7d': ['t0010', 'tNow', 'loggedToday', 'y2350', 'y0005', 'd6'],
      '30d': ['d29'], lastmonth: ['lmLast', 'lmFirst'],
    };
    const NOT = { today: ['y2350'], yesterday: ['t0010', 'd6'], '7d': ['d7'], '30d': ['d30', 'd31'], lastmonth: ['lm2Last', 'first'], thismonth: ['lmLast'] };
    const CASE = { today: 'DF-02', yesterday: 'DF-03', '7d': 'DF-04', thismonth: 'DF-05', lastmonth: 'DF-06', '30d': 'DF-07' };
    for (const k of Object.keys(RANGES)) {
      const got = await allOf('time=' + k);
      const names = ourNames(got.ids);
      check(CASE[k] + ': ' + k + ' holds exactly the leads filed ' + RANGES[k].join('…') + ' (IST)', names === expNames(BOOK, RANGES[k]), names + ' vs ' + expNames(BOOK, RANGES[k]));
      check(CASE[k] + ': ' + k + ' total is every lead in that range, not only ours', got.total === within(BOOK, RANGES[k]).length && got.ids.length === got.total, got.total + ' vs ' + within(BOOK, RANGES[k]).length);
      (SHOULD[k] || []).forEach(x => check(CASE[k] + ': ' + k + ' includes ' + x, got.ids.includes(L[x])));
      (NOT[k] || []).forEach(x => check(CASE[k] + ': ' + k + ' leaves out ' + x, !got.ids.includes(L[x])));
    }
    check('DF-05: This month includes the 1st at 00:05', (await allOf('time=thismonth')).ids.includes(L.first));
    const cu = await allOf('time=custom&from=' + CF + '&to=' + CT);
    check('DF-08: custom range keeps both ends and nothing outside', ourNames(cu.ids) === expNames(BOOK, [CF, CT]) && cu.total === within(BOOK, [CF, CT]).length, ourNames(cu.ids));
    check('DF-08: custom includes the From day at 00:05 and the To day at 23:55', cu.ids.includes(L.cFrom) && cu.ids.includes(L.cTo) && !cu.ids.includes(L.cBefore) && !cu.ids.includes(L.cAfter));
    check('DF-09: To before From is refused', (await call('/api/staff/leadbook?time=custom&from=' + CT + '&to=' + CF, A)).status === 422);
    check('DF-09: a future date is refused', (await call('/api/staff/leadbook?time=custom&from=' + TODAY + '&to=' + plus(TODAY, 1), A)).status === 422);
    check('DF-09: a half range or a made-up date is refused', (await call('/api/staff/leadbook?time=custom&from=' + CF, A)).status === 422
      && (await call('/api/staff/leadbook?time=custom&from=2026-02-30&to=2026-03-01', A)).status === 422);
    check('the old 7 and 30 still work (saved links)', (await allOf('time=7')).total === within(BOOK, RANGES['7d']).length && (await allOf('time=30')).total === within(BOOK, RANGES['30d']).length);
    check('a nonsense time is Any time', (await book('time=%3Cscript%3E')).total === BOOK.length);
    const empty = await book('time=custom&from=2020-01-01&to=2020-01-02');
    check('DF-10: an empty range is 0, the book count is still the book', empty.total === 0 && empty.counts.book === BOOK.length, empty.total + ' / ' + empty.counts.book);
    const combo = await allOf('time=today&source=whatsapp');
    check('DF-12: Today + source', ourNames(combo.ids) === 't0010', ourNames(combo.ids));
    check('DF-12: Today + owner', ourNames((await allOf('time=today&owner=' + P1)).ids) === 't0010');
    check('DF-12: Yesterday + stage', ourNames((await allOf('time=yesterday&stage=lost')).ids) === 'y0005', ourNames((await allOf('time=yesterday&stage=lost')).ids));
    check('DF-12: Today + search', ourNames((await allOf('time=today&q=' + encodeURIComponent('DF tNow'))).ids) === 'tNow');
    check('DF-14: filed today with an earlier contact shows under Today, not 5 days back', (await allOf('time=today')).ids.includes(L.loggedToday)
      && !(await allOf('time=custom&from=' + plus(TODAY, -5) + '&to=' + plus(TODAY, -5))).ids.includes(L.loggedToday));
    const at = await allOf('view=archived&time=today');
    check('DF-17: Archived + Today', at.ids.includes(L.archToday) && !at.ids.includes(L.archOld) && at.total === within(ARCH, RANGES.today).length, ourNames(at.ids));
    check('DF-17: Archived + custom keeps the 10-days-back one', (await allOf('view=archived&time=custom&from=' + plus(TODAY, -10) + '&to=' + plus(TODAY, -10))).ids.includes(L.archOld));
    const wh = (await call('/api/staff/leads?time=yesterday', A)).body;
    const ylist = (await call('/api/staff/leads', A)).body.leads.filter(l => { const d = istDay(Date.parse(l.at)); return d === RANGES.yesterday[0]; });
    check('DF-17: Where they come from counts only that time', wh.summary.total === ylist.length && wh.came && wh.came.key === 'yesterday', wh.summary.total + ' vs ' + ylist.length);
    check('DF-17: Where — lost reasons for that time', (wh.summary.byReason || {}).budget >= 1 && !(wh.summary.byReason || {})['later-intake'], JSON.stringify(wh.summary.byReason));
    check('DF-17: Where — Any time is still the whole book', (await call('/api/staff/leads', A)).body.summary.total === BOOK.length);
    check('DF-17: Where refuses a range To before From', (await call('/api/staff/leads?time=custom&from=' + CT + '&to=' + CF, A)).status === 422);

    /* ------------------------------------------------------- the screen */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const run = async tz => {
      const ctx = await browser.newContext(Object.assign({ viewport: { width: 1500, height: 1000 } }, tz ? { timezoneId: tz } : {}));
      await ctx.request.post(BASE + '/api/auth/login', { data: { email: 'admin@glovels.com', password: 'glovels123' } });
      const pg = await ctx.newPage();
      const errs = []; pg.on('pageerror', e => errs.push(String(e)));
      return { ctx, pg, errs };
    };
    const { ctx, pg, errs } = await run('');
    await pg.goto(BASE + '/leads.html', { waitUntil: 'domcontentloaded' });
    await pg.waitForSelector('#lbRows tr[data-row]');
    const opts = await pg.$$eval('#fTime option', o => o.map(x => x.textContent));
    check('DF-01: the options, in order', JSON.stringify(opts) === JSON.stringify(['Any time', 'Today', 'Yesterday', 'Last 7 days', 'This month', 'Last month', 'Last 30 days', 'Custom range…']), JSON.stringify(opts));
    check('DF-01: Any time by default', (await pg.$eval('#fTime', s => s.value)) === '');
    const showing = () => pg.$eval('#lbShow', e => e.textContent);
    const shownN = async () => Number(((await showing()).match(/^(\d+) of/) || [])[1]);
    const rowIds = () => pg.$$eval('#lbRows tr[data-row]', t => t.map(r => Number(r.dataset.row)));

    for (const k of Object.keys(RANGES)) {
      await pg.selectOption('#fTime', k);
      const want = within(BOOK, RANGES[k]).length;
      await until(async () => (await shownN()) === want && new URL(pg.url()).searchParams.get('time') === k);
      check('DF-11: ' + k + ' — the count line says ' + want + ' of ' + BOOK.length, (await shownN()) === want && (await showing()).includes(' of ' + BOOK.length + ' lead'), await showing());
      const rows = await rowIds();
      check('DF-11: ' + k + ' — the rows match the count (first page)', rows.length === Math.min(15, want), rows.length + ' rows');
    }
    /* DF-08: custom from the screen */
    await pg.selectOption('#fTime', 'custom');
    await pg.waitForSelector('.lbrange');
    check('DF-09: the date pickers stop at today', (await pg.$eval('[data-rfrom]', i => i.max)) === TODAY && (await pg.$eval('[data-rto]', i => i.max)) === TODAY);
    await pg.fill('[data-rfrom]', CT); await pg.fill('[data-rto]', CF); await pg.click('[data-rapply]');
    check('DF-09: To before From is not applied', await until(async () => !(await pg.$eval('.lbrange .err', e => e.hidden)))
      && /before the From/.test(await pg.$eval('.lbrange .err', e => e.textContent)) && !new URL(pg.url()).searchParams.get('from'));
    check('DF-09: and the To picker cannot go before From', (await pg.$eval('[data-rto]', i => i.min)) === CT);
    await pg.fill('[data-rfrom]', CF); await pg.fill('[data-rto]', plus(TODAY, 2)); await pg.click('[data-rapply]');
    check('DF-09: a future To is not applied', /future/.test(await pg.$eval('.lbrange .err', e => e.textContent)));
    await pg.fill('[data-rto]', CT); await pg.click('[data-rapply]');
    const wantC = within(BOOK, [CF, CT]).length;
    await until(async () => (await shownN()) === wantC && !(await pg.$('.lbrange')));
    const lab = label(CF) + ' – ' + label(CT);
    check('DF-08: the filter shows the range', (await pg.$eval('#fTime', s => s.options[s.selectedIndex].textContent)) === lab, await pg.$eval('#fTime', s => s.options[s.selectedIndex].textContent));
    check('DF-08: both ends in the rows', (await rowIds()).includes(L.cFrom) && (await rowIds()).includes(L.cTo) && !(await rowIds()).includes(L.cBefore) && !(await rowIds()).includes(L.cAfter));
    check('DF-06/DF-15: the range is in the address', new URL(pg.url()).searchParams.get('time') === 'custom' && new URL(pg.url()).searchParams.get('from') === CF && new URL(pg.url()).searchParams.get('to') === CT, pg.url());
    check('DF-08: the count line names it', (await showing()).includes(lab), await showing());
    /* DF-15: reload, and a new tab with the link */
    await pg.reload({ waitUntil: 'domcontentloaded' });
    await until(async () => (await shownN()) === wantC);
    check('DF-15: a reload keeps the range', (await shownN()) === wantC && (await pg.$eval('#fTime', s => s.options[s.selectedIndex].textContent)) === lab);
    const pg2 = await ctx.newPage();
    await pg2.goto(pg.url(), { waitUntil: 'domcontentloaded' });
    await pg2.waitForSelector('#lbShow b');
    check('DF-15: the link opens the same list in a new tab', await until(async () => Number(await pg2.$eval('#lbShow b', b => b.textContent)) === wantC));
    await pg2.close();
    /* DF-16 */
    await pg.click('#t-book [data-whenclear]');
    await until(async () => (await shownN()) === BOOK.length);
    check('DF-16: clearing goes back to Any time', (await pg.$eval('#fTime', s => s.value)) === '' && !new URL(pg.url()).searchParams.get('time') && (await shownN()) === BOOK.length);
    /* DF-10 */
    await pg.goto(BASE + '/leads.html?time=custom&from=2020-01-01&to=2020-01-02', { waitUntil: 'domcontentloaded' });
    await until(async () => (await shownN()) === 0);
    check('DF-10: an empty range: "0 of ' + BOOK.length + ' leads" and an empty state', (await showing()).startsWith('0 of ' + BOOK.length + ' leads')
      && /No leads match/.test(await pg.$eval('#lbRows', e => e.textContent)), await showing());
    check('DF-16: Clear filters also clears the time', await (async () => { await pg.click('#lbShow [data-clearall]'); return until(async () => (await shownN()) === BOOK.length && !new URL(pg.url()).searchParams.get('time')); })());
    /* DF-12 from the screen */
    await pg.selectOption('#fTime', 'today');
    await until(async () => (await shownN()) === within(BOOK, RANGES.today).length);
    await pg.selectOption('#fSource', 'whatsapp');
    await until(async () => (await shownN()) === 1);
    check('DF-12: Today + WhatsApp on the screen', JSON.stringify(await rowIds()) === JSON.stringify([L.t0010]), JSON.stringify(await rowIds()));
    check('DF-12: the other filter is in the count line with the time', /came in today/.test(await showing()));
    await pg.click('#lbShow [data-clearall]');
    await until(async () => (await shownN()) === BOOK.length);
    /* DF-13: select every lead on the page and move them */
    await pg.selectOption('#fTime', 'yesterday');
    const yN = within(BOOK, RANGES.yesterday).length;
    await until(async () => (await shownN()) === yN);
    await pg.check('#lbAll');
    check('DF-13: select-all takes only the filtered leads', (await pg.$eval('#lbSelN', e => e.textContent)) === yN + ' selected', await pg.$eval('#lbSelN', e => e.textContent));
    const before = new Map(BOOK.map(l => [l.id, l.stage]));
    await pg.click('#lbSelStage'); await pg.click('[data-bto="interested"]');
    await until(async () => (await book('time=yesterday&stage=interested')).total >= 1);
    await sleep(400);
    const after = await every('');
    const changed = after.filter(l => l.stage !== before.get(l.id)).map(l => l.id);
    const yIds = within(BOOK, RANGES.yesterday).filter(l => l.stage !== 'converted').map(l => l.id);
    check('DF-13: the bulk action changed only yesterday’s leads', changed.length > 0 && changed.every(i => yIds.includes(i)), ourNames(changed) + ' / ' + changed.length);
    /* DF-17 on the screen: Archived and Where */
    await pg.goto(BASE + '/leads.html', { waitUntil: 'domcontentloaded' });
    await pg.waitForSelector('#lbRows tr[data-row]');
    await pg.click('.tab[data-t="archived"]');
    await pg.selectOption('#arTime', 'today');
    await until(async () => (await pg.$$eval('#arRows tr[data-row]', t => t.length)) === within(ARCH, RANGES.today).length);
    const arIds = await pg.$$eval('#arRows tr[data-row]', t => t.map(r => Number(r.dataset.row)));
    check('DF-17: Archived tab filtered to Today', arIds.includes(L.archToday) && !arIds.includes(L.archOld), JSON.stringify(arIds));
    check('DF-17: the address keeps the tab', new URL(pg.url()).searchParams.get('tab') === 'archived' && new URL(pg.url()).searchParams.get('time') === 'today');
    check('DF-17: the same choice shows on the book', (await pg.$eval('#fTime', s => s.value)) === 'today');
    await pg.click('.tab[data-t="where"]');
    await until(async () => /came in today/.test(await pg.$eval('#wShow', e => e.textContent)));
    const wT = (await call('/api/staff/leads?time=today', A)).body.summary.total;
    check('DF-17: Where they come from — for Today', Number(await pg.$eval('#wShow b', b => b.textContent)) === wT && (await pg.$eval('#wTime', s => s.value)) === 'today', await pg.$eval('#wShow', e => e.textContent));
    await pg.selectOption('#wTime', 'yesterday');
    await until(async () => /came in yesterday/.test(await pg.$eval('#wShow', e => e.textContent)));
    const bars = await pg.$eval('#srcBars', e => e.textContent);
    check('DF-17: the bars are for yesterday', /Google/i.test(bars) && Number(await pg.$eval('#wShow b', b => b.textContent)) === wh.summary.total, bars.slice(0, 120));
    /* (DF-13 moved yesterday's lost lead to Interested, so ask again.) */
    const wh2 = (await call('/api/staff/leads?time=yesterday', A)).body;
    check('DF-17: lost reasons are for yesterday', (await pg.$$eval('#lostBars .srcbar', b => b.length)) === Object.keys(wh2.summary.byReason).length
      && (await pg.$$eval('#lostBars .srcbar', b => b.length)) < Object.keys((await call('/api/staff/leads', A)).body.summary.byReason).length);
    await pg.reload({ waitUntil: 'domcontentloaded' });
    check('DF-15/17: a reload reopens Where, for yesterday', await until(async () => /came in yesterday/.test(await pg.$eval('#wShow', e => e.textContent)))
      && (await pg.$eval('#t-where', e => e.classList.contains('active'))));
    await pg.click('#wShow [data-whenclear]');
    check('DF-16: Back to Any time from Where', await until(async () => /from the start/.test(await pg.$eval('#wShow', e => e.textContent))) && !new URL(pg.url()).searchParams.get('time'));
    /* Review: a made-up date in a link is Any time, quietly. */
    await pg.goto(BASE + '/leads.html?time=custom&from=2026-02-31&to=2026-03-01', { waitUntil: 'domcontentloaded' });
    await until(async () => (await shownN()) === BOOK.length);
    check('a link with a made-up date opens on Any time', (await pg.$eval('#fTime', s => s.value)) === '' && !new URL(pg.url()).searchParams.get('time'));
    /* Review: arrowing through the closed list does not apply each choice. */
    await pg.focus('#fTime');
    await pg.keyboard.press('ArrowDown');
    await sleep(700);
    check('keyboard: arrowing onto a choice does not apply it yet', !new URL(pg.url()).searchParams.get('time') && (await shownN()) === BOOK.length, pg.url());
    await pg.keyboard.press('Enter');
    check('keyboard: Enter applies it', await until(async () => new URL(pg.url()).searchParams.get('time') === 'today' && (await shownN()) === within(BOOK, RANGES.today).length), pg.url());
    await pg.click('#t-book [data-whenclear]');
    await until(async () => (await shownN()) === BOOK.length);
    check('no script errors', errs.length === 0, errs.join(' | '));
    await ctx.close();

    /* DF-18: a browser somewhere else in the world sees the same days. */
    for (const tz of ['America/Los_Angeles', 'Pacific/Kiritimati']) {
      const o = await run(tz);
      await o.pg.goto(BASE + '/leads.html?time=today', { waitUntil: 'domcontentloaded' });
      const want = within(BOOK, RANGES.today).length;
      const okT = await until(async () => Number(await o.pg.$eval('#lbShow b', b => b.textContent)) === want);
      await o.pg.selectOption('#fTime', 'custom');
      await o.pg.waitForSelector('.lbrange');
      const mx = await o.pg.$eval('[data-rto]', i => i.max);
      check('DF-18: ' + tz + ' — Today is the same ' + want + ' leads, and today in the picker is India’s', okT && mx === TODAY, mx);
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
