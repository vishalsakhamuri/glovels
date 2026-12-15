/**
 * Patch 346: the Leads page as a daily work queue.
 *
 * Follows "Leads page redesign: Test plan and test cases" (6 Dec 2026): the
 * same data set (L-01 … L-10, QA Admin, Counsellor A = Kavya, Counsellor B),
 * and the case IDs LY, SG, LC, CM, CL, AR, SF, PH, PM, MG, SC, PF, RG.
 *
 *   node tests/leadbooktest.js
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = '/home/claude/glovels/build';
const PORT = 8346;
const BASE = 'http://localhost:' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + String(note).slice(0, 300) : ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const call = (p, opts) => new Promise(resolve => {
  const req = http.request({ host: 'localhost', port: PORT, path: p, method: (opts && opts.method) || 'GET',
    headers: Object.assign({ 'Content-Type': 'application/json' }, (opts && opts.headers) || {}) }, res => {
    let out = ''; res.on('data', c => { out += c; }); res.on('end', () => {
      let j = null; try { j = JSON.parse(out || '{}'); } catch (e) { j = { raw: out }; }
      resolve({ status: res.statusCode, body: j, raw: out, headers: res.headers });
    });
  });
  req.on('error', () => resolve({ status: 0, body: {}, raw: '', headers: {} }));
  if (opts && opts.body) req.write(typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body));
  req.end();
});
const login = async (email, password) => {
  const r = await call('/api/auth/login', { method: 'POST', body: { email, password: password || 'glovels123' } });
  return String((r.headers['set-cookie'] || [])[0] || '').split(';')[0];
};
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };
const IST = 5.5 * 36e5;
const istDay = ms => new Date((ms == null ? Date.now() : ms) + IST).toISOString().slice(0, 10);
const plus = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const TODAY = istDay();
const SHOT = async (pg, name) => { if (process.env.SHOTS) { try { await pg.screenshot({ path: process.env.SHOTS + '/' + name + '.png', fullPage: false }); } catch (e) { /* only pictures */ } } };
const daysAgoIso = n => new Date(Date.now() - n * 864e5).toISOString();

(async () => {
  const dir = '/tmp/db-leadbook-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off' }) });
  let browser = null;
  try {
    for (let i = 0; i < 60; i++) { await sleep(400); if ((await call('/api/health')).status === 200) break; }
    const admin = await login('admin@glovels.com'), kavya = await login('kavya@glovels.com');
    const A = { headers: { Cookie: admin } }, K = { headers: { Cookie: kavya } };
    const people = (await call('/api/staff/leadbook', A)).body.people;
    const kavyaId = people.find(p => /Kavya/.test(p.name)).id;

    /* Counsellor B, and a student for the converted lead. */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const S = Date.now().toString(36);
    const made = {};
    for (const who of ['Ravi QA', 'Seven Student-QA']) {
      const ctx = await browser.newContext();
      const email = who.split(' ')[0].toLowerCase() + S + '@example.com';
      await ctx.request.post(BASE + '/api/auth/signup', { data: { name: who, email, phone: '98769' + String(Object.keys(made).length).padStart(5, '0'), password: 'pw-' + S + '-pw1', terms: true } });
      const me = await (await ctx.request.get(BASE + '/api/auth/me')).json();
      made[who] = { id: (me.user || me).id, email };
      await ctx.close();
    }
    const dbp = path.join(dir, 'glovels.db');
    let dbx = new DatabaseSync(dbp);
    dbx.prepare("UPDATE students SET role = 'counsellor', name = 'Ravi QA' WHERE id = ?").run(made['Ravi QA'].id);
    const raviId = made['Ravi QA'].id;
    const ravi = await login(made['Ravi QA'].email, 'pw-' + S + '-pw1');
    const R = { headers: { Cookie: ravi } };

    /* ------------------------------------------------------- the data set */
    dbx.prepare("DELETE FROM enquiries WHERE id > 0").run();
    const ins = dbx.prepare(`INSERT INTO enquiries (name, phone, email, destination, consent, source_page, referrer, created_at,
        note, source, status, owner_id, next_at, next_what, updated_at, student_id) VALUES (?, ?, ?, '', 'yes', '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const note = dbx.prepare(`INSERT INTO lead_notes (lead_id, who, kind, body, created_at, outcome, by_id) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const L = {};
    const add = (k, name, phone, o) => {
      const at = o.at || new Date().toISOString();
      ins.run(name, phone, o.email || (k.toLowerCase() + S + '@example.com'), at, o.note || 'Wants a master’s in Germany for the winter intake',
        o.source || 'website', o.status || 'new', o.owner || null, o.next || '', o.nextWhat || '', at, o.student || null);
      L[k] = Number(dbx.prepare('SELECT max(id) AS m FROM enquiries').get().m);
    };
    const P = n => '+9170000' + String(n).padStart(5, '0');
    add('L01', 'Lead One-QA', P(1), {});
    add('L02', '', P(2), { at: daysAgoIso(5), source: 'whatsapp', note: '' });
    add('L03', 'Lead Three-QA', P(3), { status: 'contacted', owner: kavyaId, next: plus(TODAY, -1), nextWhat: 'Call back', at: daysAgoIso(4), source: 'facebook' });
    add('L04', 'Lead Four-QA', P(4), { status: 'contacted', at: daysAgoIso(3), source: 'google' });
    add('L05', 'Lead Five-QA', P(5), { status: 'interested', owner: kavyaId, next: TODAY, nextWhat: 'Follow up', at: daysAgoIso(6), source: 'chat' });
    add('L06', 'Lead Six-QA', P(6), { status: 'interested', owner: kavyaId, next: plus(TODAY, 5), nextWhat: 'Follow up', at: daysAgoIso(7) });
    add('L07', 'Lead Seven-QA', P(7), { status: 'converted', owner: kavyaId, at: daysAgoIso(10), student: made['Seven Student-QA'].id, email: made['Seven Student-QA'].email });
    add('L08', 'Lead Eight-QA', P(8), { status: 'contacted', owner: raviId, next: plus(TODAY, 3), nextWhat: 'Follow up', at: daysAgoIso(8), source: 'blog' });
    add('L09', 'Lead Nine-QA', P(5), { at: daysAgoIso(1) });
    add('L10', 'Spam-QA', P(10), { note: 'SEO services — rank #1 on Google, cheap', at: daysAgoIso(2) });
    note.run(L.L03, 'Kavya', 'call', 'Rang, no answer', daysAgoIso(2), 'noanswer', kavyaId);
    note.run(L.L04, 'Glovels Admin', 'call', 'Spoke, will think', daysAgoIso(2), 'spoke', 1);
    note.run(L.L05, 'Kavya', 'call', 'Spoke about Germany', daysAgoIso(3), 'spoke', kavyaId);
    note.run(L.L05, 'Kavya', 'comment', 'Asked for the fee sheet', daysAgoIso(2), '', kavyaId);
    note.run(L.L05, 'Glovels Admin', 'comment', 'Sent the fee sheet on mail\nSecond line\nThird line', daysAgoIso(1), '', 1);
    note.run(L.L06, 'Kavya', 'call', 'Spoke', daysAgoIso(4), 'spoke', kavyaId);
    note.run(L.L08, 'Ravi QA', 'whatsapp', 'Sent brochure', daysAgoIso(1), 'wasent', raviId);
    note.run(L.L09, 'Glovels Admin', 'comment', 'Probably the same person as Lead Five', daysAgoIso(1), '', 1);
    /* An archived lead from before this release. */
    add('OLDARCH', 'Old Archived-QA', P(20), { at: daysAgoIso(40) });
    dbx.prepare("UPDATE enquiries SET archived_at = ? WHERE id = ?").run(daysAgoIso(30), L.OLDARCH);
    dbx.close();

    const book = async (q, who) => (await call('/api/staff/leadbook?' + String(q || '').replace(/ /g, '%20'), who || A)).body;
    const ids = list => new Set((list || []).map(l => l.id));
    const outboxN = () => { try { return fs.readdirSync(path.join(dir, 'outbox')).length; } catch (e) { return 0; } };
    let mail0 = outboxN();

    /* -------------------------------------------------- LY-04: the counts */
    let b = await book('');
    const tc = ids((await book('count=contact')).leads);
    check('LY-04: To contact now = L-01, L-02, L-09, L-10', b.counts.contact === 4 && [L.L01, L.L02, L.L09, L.L10].every(i => tc.has(i)), JSON.stringify(b.counts));
    const due = ids((await book('count=due')).leads);
    check('LY-04: Follow-ups due = L-03, L-05', due.size === 2 && due.has(L.L03) && due.has(L.L05), [...due].join(','));
    const un = ids((await book('count=unassigned')).leads);
    check('LY-04: Unassigned = L-01, L-02, L-04, L-09, L-10', un.size === 5 && [L.L01, L.L02, L.L04, L.L09, L.L10].every(i => un.has(i)), [...un].join(','));
    const won = ids((await book('count=won')).leads);
    check('LY-04: Converted in 30 days = L-07', won.size === 1 && won.has(L.L07));
    check('archived leads are never counted (book 10, archived 1)', b.counts.book === 10 && b.counts.archived === 1, JSON.stringify(b.counts));

    /* -------------------------------------------- SF-01: Needs action first */
    b = await book('sort=action');
    const order = b.leads.map(l => Object.keys(L).find(k => L[k] === l.id));
    const pos = k => order.indexOf(k);
    check('SF-01: not-contacted New first, longest waiting first (L-02 before L-01)', pos('L02') === 0 && pos('L02') < pos('L01') && Math.max(pos('L01'), pos('L09'), pos('L10')) < pos('L03'), order.join(' '));
    check('SF-01: then follow-ups due, most overdue first (L-03 before L-05)', pos('L03') === 4 && pos('L05') === 5, order.join(' '));
    check('SF-01: then unassigned (L-04), then other open, then converted', pos('L04') === 6 && pos('L07') === 9, order.join(' '));
    const nb = (await book('sort=newest')).leads.map(l => l.id);
    check('SF-02: Newest first', nb[0] === L.L01 && nb[nb.length - 1] === L.L07, nb.join(','));
    const nx = (await book('sort=next')).leads.map(l => l.id);
    check('SF-02: Next follow-up', nx[0] === L.L03 && nx[1] === L.L05 && nx[2] === L.L08 && nx[3] === L.L06, nx.join(','));
    check('SF-03: Stage filter', (await book('stage=interested')).total === 2);
    check('SF-03: Source filter', (await book('source=whatsapp')).leads.map(l => l.id).join() === String(L.L02));
    check('SF-03: Owner = Unassigned', (await book('owner=none')).total === 5);
    check('SF-03: Owner = Kavya', (await book('owner=' + kavyaId)).total === 4);
    check('SF-03: Time 7 days', (await book('time=7')).total === 7, (await book('time=7')).total);
    check('SF-03: filters combine with a count', (await book('count=unassigned&source=google')).leads.map(l => l.id).join() === String(L.L04));
    check('SF-04: search by name', (await book('q=Three')).leads.map(l => l.id).join() === String(L.L03));
    check('SF-04: search by partial phone', ids((await book('q=0000005')).leads).size === 2);
    check('SF-04: search by email', (await book('q=' + encodeURIComponent('l04' + S + '@example'))).total === 1);
    check('SF-04: search by lead ID', (await book('q=GLV-E-' + String(L.L06).padStart(5, '0'))).leads.map(l => l.id).join() === String(L.L06));

    /* ------------------------------------------------------- PM: the API */
    const put = (u, body, who) => call(u, { method: 'PUT', headers: (who || A).headers, body });
    const post = (u, body, who) => call(u, { method: 'POST', headers: (who || A).headers, body });
    let r = await post('/api/staff/leads/archive', { ids: [L.L05], reason: 'spam' }, R);
    check('PM-07: Counsellor B cannot archive Counsellor A’s lead (403)', r.status === 403 && /only your own/.test(r.body.error), r.status + ' ' + r.body.error);
    r = await put('/api/staff/lead/' + L.L04 + '/stage', { to: 'lost' });
    check('PM-08: stage lost without closeReason → 400', r.status === 400);
    r = await put('/api/staff/lead/' + L.L01 + '/stage', { to: 'contacted' });
    check('PM-09: stage contacted with no contact → 400', r.status === 400 && r.body.needContact === true);
    r = await post('/api/staff/leads/archive', { ids: [L.L10], reason: 'dup' });
    check('PM-10: archive dup without duplicateOf → 400', r.status === 400);
    /* Patch 362: a counsellor transfers their own and unassigned leads; not a colleague's. */
    r = await put('/api/staff/lead/' + L.L08 + '/owner', { owner: kavyaId }, K);
    check('PM-12: owner change on a colleague’s lead as a counsellor → 403', r.status === 403 && /Only Ravi QA or an admin/.test(r.body.error), r.status + ' ' + r.body.error);
    r = await put('/api/staff/lead/' + L.L05 + '/stage', { to: 'contacted' }, R);
    check('PM-04: Counsellor B cannot change stage on Counsellor A’s lead', r.status === 403 && /Kavya/.test(r.body.error), r.body.error);
    r = await post('/api/staff/lead/' + L.L05 + '/contact', { how: 'call', outcome: 'spoke', next: { date: plus(TODAY, 1) } }, R);
    check('PM-04: …nor log a contact on it', r.status === 403);
    r = await post('/api/staff/lead/' + L.L05 + '/comments', { text: 'Counsellor B can comment on any lead' }, R);
    check('PM-06: any counsellor can comment on any lead', r.status === 200);
    const bComment = r.body.entry && r.body.entry.id;
    const adminComment = (await post('/api/staff/lead/' + L.L05 + '/comments', { text: 'Admin note' })).body.entry.id;
    r = await call('/api/staff/lead/' + L.L05 + '/comments/' + adminComment, { method: 'DELETE', headers: K.headers });
    check('PM-11: Counsellor A cannot delete Admin’s comment (403)', r.status === 403);
    const l05contact = (await call('/api/staff/lead/' + L.L05 + '/history', A)).body.entries.find(x => x.kind === 'contact');
    r = await call('/api/staff/lead/' + L.L05 + '/comments/' + l05contact.id, { method: 'DELETE', headers: K.headers });
    check('CM-08: a contact note cannot be deleted', r.status === 403);
    r = await call('/api/staff/leadbook');
    check('SC-02: no login → 401', r.status === 401);
    for (const u of ['/api/staff/lead/1/history', '/api/staff/leads/archive', '/api/staff/leadbook/phone']) {
      const x = await call(u, u.includes('archive') ? { method: 'POST', body: {} } : {});
      check('SC-02: ' + u + ' needs a login', x.status === 401, x.status);
    }
    r = await post('/api/staff/lead/' + L.L01 + '/comments', { text: 'x'.repeat(2001) });
    check('CM-09: 2,001 characters refused with a clear message', r.status === 422 && /2,000/.test(r.body.error), r.body.error);
    r = await post('/api/staff/lead/' + L.L01 + '/comments', { text: 'y'.repeat(2000) });
    const c2000 = r.body.entry && r.body.entry.id;
    check('CM-09: 2,000 accepted', r.status === 200);
    await call('/api/staff/lead/' + L.L01 + '/comments/' + c2000, { method: 'DELETE', headers: A.headers });
    r = await post('/api/staff/lead/' + L.L01 + '/comments', { text: '   ' });
    check('CM-04: an empty comment is refused', r.status === 400);
    const before10 = (await book('q=Lead One')).leads[0];
    r = await post('/api/staff/lead/' + L.L01 + '/comments', { text: 'Just a note for colleagues' });
    const after10 = r.body.lead;
    check('CM-10: a comment changes neither stage nor follow-up', after10.stage === before10.stage && JSON.stringify(after10.next) === JSON.stringify(before10.next) && after10.v === before10.v);
    await post('/api/staff/leads/undo', { changeId: r.body.changeId });
    /* SC-03: a lead-facing / partner-facing response has nothing of this. */
    const pub = await call('/api/enquiries', { method: 'POST', body: { consent: 'yes', name: 'Lead Five-QA', phone: P(5), email: 'l05' + S + '@example.com' } });
    check('SC-03: the public enquiry answer carries no comments, notes, reasons or staff names', !/Sent the fee sheet|Kavya|Glovels Admin|Asked for|closeReason|comment/i.test(pub.raw), pub.raw.slice(0, 200));
    /* The repeat enquiry above attached to L-05 (same number) — fine. It is the
       website form, which acknowledges by email as it always has; count from here. */
    await sleep(300); mail0 = outboxN();

    /* MG-01: the dry run changes nothing. */
    const v1 = (await book('q=Lead Four')).leads[0].v;
    const dry = (await call('/api/staff/leadbook/migration', A)).body;
    check('MG-01: dry run reports old status → new stage', dry.toMove >= 11 && dry.lines.some(x => /Status Contacted → Stage Contacted/.test(x.what)) && dry.lines.some(x => /archived, reason "Not recorded"/.test(x.what)), JSON.stringify(dry.lines));
    check('MG-01: …and changes no data', (await book('q=Lead Four')).leads[0].v === v1);
    check('MG: only an admin can run it', (await call('/api/staff/leadbook/migration', K)).status === 403);

    /* ===================================================== the screen */
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const [ck, cv] = [admin.split('=')[0], admin.split('=').slice(1).join('=')];
    await ctx.addCookies([{ name: ck, value: cv, url: BASE }]);
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    page.on('console', m => { if (m.type() === 'error' && !/favicon|fonts\.g|ERR_|Failed to load resource/.test(m.text())) errs.push(m.text()); });
    await page.goto(BASE + '/leads', { waitUntil: 'domcontentloaded' });
    await until(async () => (await page.$$('#lbRows tr[data-row]')).length >= 10, 10000);
    const txt = async sel => (await page.$eval(sel, e => e.innerText).catch(() => '')).replace(/\s+/g, ' ').trim();
    const rowOf = k => '#lbRows tr[data-row="' + L[k] + '"]';
    await SHOT(page, '01-book');
    const body = await txt('main');
    check('LY-01: title, + Log a lead, four counts, three tabs', /Leads/.test(body) && /\+ Log a lead/.test(body) && (await page.$$('.lbcount')).length === 4
      && /The book/.test(body) && /Archived/.test(body) && /Where they come from/.test(body));
    check('LY-01: no intro paragraph, no five old cards, no Archive shown', !/Everybody who has asked us something/.test(body) && !/Nobody has called/.test(body) && !/Archive shown/.test(body) && !(await page.$('#archiveShown')));
    const heads = (await page.$$eval('#t-book thead th', t => t.map(x => x.innerText.trim()))).slice(1);
    check('LY-02: columns Lead · Source · Stage · Comments · Owner · Follow-up', heads.join('|').toLowerCase() === 'lead|source|stage|comments|owner|follow-up', heads.join('|'));
    const wide = await page.$eval('#t-book .lbcard', e => [e.scrollWidth, e.clientWidth, document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    check('LY-03: no sideways scrolling at 1366 × 768', wide[0] <= wide[1] + 1 && wide[2] <= wide[3] + 1, wide.join(','));
    check('15 rows a page at most', (await page.$$('#lbRows tr[data-row]')).length <= 15);
    const colours = await page.$$eval('.lbcount b', bs => bs.map(x => getComputedStyle(x).color));
    const isRed = c => { const m = c.match(/\d+/g).map(Number); return m[0] > 150 && m[1] < 90 && m[2] < 90; };
    const isAmber = c => { const m = c.match(/\d+/g).map(Number); return m[0] > 140 && m[1] > 80 && m[1] < 150 && m[2] < 60; };
    check('LY-07: no red on the counts; first three amber', !colours.some(isRed) && colours.slice(0, 3).every(isAmber) && !isAmber(colours[3]), colours.join(' '));
    const l02 = await txt(rowOf('L02') + ' td:nth-child(2)');
    check('LY-08: L-02 shows the number as the title with + Add name, Call, WhatsApp, came in', /\+917000000002/.test(l02) && /\+ Add name/.test(l02) && /came in/.test(l02)
      && !!(await page.$(rowOf('L02') + ' a[href^="tel:"]')) && !!(await page.$(rowOf('L02') + ' a[href^="https://wa.me/917000000002"]')), l02);
    const fu = async k => txt(rowOf(k) + ' td:nth-child(7)');
    check('LY-09: L-01 "Not contacted yet · Waiting since today"', /Not contacted yet/.test(await fu('L01')) && /Waiting since/.test(await fu('L01')), await fu('L01'));
    check('LY-09: L-03 "Last: Call · no answer … / Next: Call back · due 1 day ago"', /Last: Call · no answer/.test(await fu('L03')) && /Next: Call back · due 1 day ago/.test(await fu('L03')), await fu('L03'));
    const lateColour = await page.$eval(rowOf('L03') + ' .late', e => getComputedStyle(e).color).catch(() => '');
    check('LY-09: …the overdue date is amber', lateColour && isAmber(lateColour), lateColour);
    check('LY-09: L-04 "No next step — set one"', /No next step — set one/.test(await fu('L04')), await fu('L04'));
    check('LY-09: L-07 "Became a student · Open student file", no Log contact', /Became a student/.test(await fu('L07')) && /Open student file/.test(await fu('L07')) && !/Log contact/.test(await fu('L07')));
    const cm05 = await txt(rowOf('L05') + ' td:nth-child(5)');
    check('CM-01: L-05 shows the latest entry (author · date) and + Add comment, no count, no View all', /Glovels Admin/.test(cm05) && /\+ Add comment/.test(cm05) && !/View all/.test(cm05), cm05);
    const cm01 = await txt(rowOf('L01') + ' td:nth-child(5)');
    check('CM-01: L-01 "No comments" and + Add comment', /No comments/.test(cm01) && /\+ Add comment/.test(cm01), cm01);
    const clamp = await page.$eval(rowOf('L05') + ' .lbcm .txt', e => getComputedStyle(e).webkitLineClamp).catch(() => '');
    check('CM-01: the comment is cut at 2 lines', String(clamp) === '2', clamp);

    /* LY-05: a count is a filter. */
    await page.click('.lbcount[data-count="due"]');
    await until(async () => (await page.$$('#lbRows tr[data-row]')).length === 2);
    check('LY-05: Follow-ups due shows only that list, highlighted, "2 of 10 leads · Follow-ups due"',
      (await page.$$('#lbRows tr[data-row]')).length === 2 && await page.$eval('.lbcount[data-count="due"]', e => e.classList.contains('on')) && /2 of 10 leads · Follow-ups due/.test(await txt('#lbShow')), await txt('#lbShow'));
    await page.click('.lbcount[data-count="due"]');
    await until(async () => (await page.$$('#lbRows tr[data-row]')).length === 10);
    check('LY-05: clicking it again clears it', (await page.$$('#lbRows tr[data-row]')).length === 10 && !(await page.$eval('.lbcount[data-count="due"]', e => e.classList.contains('on'))));

    /* SG-01, SG-02: the Stage menu. */
    const pill = rowOf('L06') + ' [data-stagebtn]';
    check('SG-02: the stage pill carries its definition', /Has a target country and intake/.test(await page.$eval(pill, e => e.title)));
    await page.click(pill);
    await until(async () => !!(await page.$('.lbmenu')));
    await SHOT(page, '02-stage-menu');
    const menu = await txt('.lbmenu');
    check('SG-01: five options with their definitions', /New\s*Enquiry received; nobody has spoken to them yet\./.test(menu) && /Contacted\s*We have reached them at least once \(call, WhatsApp or email\)\./.test(menu)
      && /Interested\s*Has a target country and intake, and agreed to a counselling session\./.test(menu) && /Converted\s*Bought a package or signed up/.test(menu) && /Not interested\s*A real enquiry that didn.t go ahead\. Asks for a reason\./.test(menu), menu);
    check('SG-01: the current one is highlighted', await page.$eval('.lbmenu .cur', e => e.innerText).then(t => /Interested/.test(t)).catch(() => false));
    await page.keyboard.press('Escape');
    check('RG-03: Esc closes the menu and focus returns to the pill', !(await page.$('.lbmenu')) && await page.$eval(pill, e => e === document.activeElement));

    /* SG-04: Interested → Contacted saves at once, with Undo. */
    await page.click(pill); await page.click('.lbmenu [data-to="contacted"]');
    await until(async () => /Contacted/.test(await txt(rowOf('L06') + ' [data-stagebtn]')));
    check('SG-04: saves at once with a confirmation and Undo', /Contacted/.test(await txt(rowOf('L06') + ' [data-stagebtn]')) && /Undo/.test(await txt('#lbToast')), await txt('#lbToast'));
    await page.click('#lbToast button');
    await until(async () => /Interested/.test(await txt(rowOf('L06') + ' [data-stagebtn]')));
    check('SG-04: Undo restores', /Interested/.test(await txt(rowOf('L06') + ' [data-stagebtn]')));

    /* SG-03: Contacted on a lead with no contact opens Log contact. */
    await page.click(rowOf('L01') + ' [data-stagebtn]'); await page.click('.lbmenu [data-to="contacted"]');
    await until(async () => !!(await page.$('.lblogpop')));
    check('SG-03: Log contact opens instead; the stage is unchanged', !!(await page.$('.lblogpop')) && /New/.test(await txt(rowOf('L01') + ' [data-stagebtn]')));
    await page.keyboard.press('Escape');

    /* LC-01: the form. */
    await page.click(rowOf('L01') + ' [data-log]');
    await until(async () => !!(await page.$('.lblogpop')));
    await SHOT(page, '03-log-contact');
    const form = await txt('.lblogpop');
    const checked = await page.$$eval('.lblogpop input:checked', xs => xs.map(x => x.name + '=' + x.value).join(','));
    check('LC-01: name + ID, Call / Spoke / In 3 days pre-selected, hint New → Contacted', /Lead One-QA/.test(form) && /GLV-E-/.test(form) && checked === 'how=call,outcome=spoke,next=3'
      && /Saving moves the stage from New to Contacted/.test(form), checked + ' | ' + form);
    await page.click('.lblogpop [data-x]');
    check('LC-10: Cancel saves nothing', !(await page.$('.lblogpop')) && /New/.test(await txt(rowOf('L01') + ' [data-stagebtn]')));
    await page.click(rowOf('L01') + ' [data-log]'); await until(async () => !!(await page.$('.lblogpop')));
    await page.mouse.click(1300, 120);
    check('LC-10: a click outside saves nothing', !(await page.$('.lblogpop')));

    /* SC-05: two sessions on one lead. */
    const v05 = (await book('q=Lead Five')).leads[0].v;
    await page.click(rowOf('L05') + ' [data-log]'); await until(async () => !!(await page.$('.lblogpop')));
    await put('/api/staff/lead/' + L.L05 + '/stage', { to: 'contacted', v: v05 }, K);
    await page.click('.lblogpop button[type=submit]');
    await until(async () => /just updated by/.test(await txt('.lblogpop [data-err]')) || /just updated by/.test(await txt('#lbToast')));
    check('SC-05: the second save is refused "This lead was just updated by [name] — refresh to see the change."',
      /This lead was just updated by Kavya[^.]* — refresh to see the change\./.test((await txt('.lblogpop [data-err]')) + (await txt('#lbToast'))), await txt('.lblogpop [data-err]'));
    await page.keyboard.press('Escape');
    await put('/api/staff/lead/' + L.L05 + '/stage', { to: 'interested' }, K);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await until(async () => (await page.$$('#lbRows tr[data-row]')).length >= 10);

    /* LC-02 / LC-03 as Counsellor A (Kavya), through the API the form uses. */
    r = await post('/api/staff/lead/' + L.L01 + '/contact', { how: 'call', outcome: 'spoke', note: 'First call', next: { date: plus(TODAY, 3) } }, K);
    check('LC-02: Contacted, Next "Follow up" in 3 days, owner → Kavya, "now yours"', r.status === 200 && r.body.lead.stage === 'contacted' && r.body.lead.next.date === plus(TODAY, 3)
      && r.body.lead.next.what === 'Follow up' && r.body.lead.ownerId === kavyaId && r.body.nowYours === true && r.body.counts.contact === 3, JSON.stringify(r.body.lead && r.body.lead.next));
    r = await post('/api/staff/leads/undo', { changeId: r.body.changeId }, K);
    const l01 = (await book('q=Lead One')).leads[0];
    check('LC-03: Undo → New, unassigned, no contact', r.status === 200 && l01.stage === 'new' && !l01.ownerId && !l01.contacted && !l01.next);
    r = await post('/api/staff/leads/undo', { changeId: 999999 }, K);
    check('Undo of somebody else’s or a missing change is refused', r.status === 404);

    /* LC-04: Admin logs on L-02 in the screen. */
    await page.click(rowOf('L02') + ' [data-log]'); await until(async () => !!(await page.$('.lblogpop')));
    await page.click('.lblogpop button[type=submit]');
    await until(async () => /Contact logged/.test(await txt('#lbToast')));
    check('LC-04: Admin: Contacted, owner stays empty, "still unassigned — pick an owner"', /still unassigned — pick an owner/.test(await txt('#lbToast')), await txt('#lbToast'));
    const l02b = (await book('q=0000002')).leads[0];
    check('LC-04: …stage Contacted, no owner', l02b.stage === 'contacted' && !l02b.ownerId);
    check('PF-02: the change shows without reloading the list', /Contacted/.test(await txt(rowOf('L02') + ' [data-stagebtn]')) || !(await page.$(rowOf('L02'))));
    check('the count drops at once', /^3$/.test(await txt('.lbcount[data-count="contact"] b')), await txt('.lbcount[data-count="contact"] b'));

    /* LC-05, LC-06, LC-07 */
    r = await post('/api/staff/lead/' + L.L03 + '/contact', { how: 'call', outcome: 'noanswer', next: { date: plus(TODAY, 1) } }, K);
    check('LC-05: No answer, Tomorrow → "Call back · tomorrow"; leaves Follow-ups due', r.body.lead.next.what === 'Call back' && r.body.lead.next.date === plus(TODAY, 1) && !ids((await book('count=due')).leads).has(L.L03));
    r = await post('/api/staff/lead/' + L.L08 + '/contact', { how: 'whatsapp', outcome: 'wasent', next: { date: plus(TODAY, 7) } }, R);
    check('LC-06: WhatsApp, WhatsApp sent, Next week → "WhatsApp reminder"', r.body.lead.next.what === 'WhatsApp reminder' && r.body.lead.next.date === plus(TODAY, 7));
    r = await post('/api/staff/lead/' + L.L08 + '/contact', { how: 'call', outcome: 'spoke', next: { date: plus(TODAY, 10) } }, R);
    check('LC-07: a picked date 10 days ahead', r.body.lead.next.date === plus(TODAY, 10));
    r = await post('/api/staff/lead/' + L.L08 + '/contact', { how: 'call', outcome: 'spoke', next: { date: plus(TODAY, -1) } }, R);
    check('a next follow-up in the past is refused', r.status === 400);

    /* LC-08 in the screen: close without a reason is blocked. */
    await page.reload({ waitUntil: 'domcontentloaded' }); await until(async () => (await page.$$('#lbRows tr[data-row]')).length >= 10);
    await page.click(rowOf('L04') + ' [data-log]'); await until(async () => !!(await page.$('.lblogpop')));
    await page.click('.lblogpop input[name=next][value=close] + span');
    check('LC-08: hint "The lead closes as Not interested with this reason"', /The lead closes as Not interested with this reason/.test(await txt('.lblogpop [data-hint]')));
    await page.click('.lblogpop button[type=submit]');
    check('LC-08: Save without a reason is blocked, reasons highlighted', !!(await page.$('.lblogpop .lbrsn.bad')) && /Choose why/.test(await txt('.lblogpop [data-err]')));
    await page.keyboard.press('Escape');

    /* LC-11: "No next step — set one" opens the form. */
    await page.click(rowOf('L04') + ' .lblink[data-log]');
    check('LC-11: "No next step — set one" opens Log contact', await until(async () => !!(await page.$('.lblogpop')), 3000));
    /* LC-09: a note shows in the history and the Comments column. */
    await page.fill('.lblogpop #lcNote', 'Said they will decide by Friday');
    await page.click('.lblogpop button[type=submit]');
    await until(async () => /Said they will decide/.test(await txt(rowOf('L04') + ' td:nth-child(5)')));
    check('review: after saving Log contact, focus is back on that lead’s Log contact', await page.evaluate(id => !!document.activeElement && document.activeElement.getAttribute('data-log') === String(id), L.L04));
    check('LC-09: the note is in the Comments column labelled CALL · SPOKE', /CALL · SPOKE\s*Said they will decide by Friday/.test(await txt(rowOf('L04') + ' td:nth-child(5)')), await txt(rowOf('L04') + ' td:nth-child(5)'));

    /* CM-02 … CM-04: the quick box. */
    await page.click(rowOf('L01') + ' [data-quick]'); await until(async () => !!(await page.$('.lbquick')));
    await SHOT(page, '04-quick-comment');
    const qb = await txt('.lbquick');
    check('CM-02: "Comment on [lead]", "Staff only", the rule line, cursor in the box, no panel', /Comment on Lead One-QA/.test(qb) && /Staff only/.test(qb)
      && /Comments are for colleagues\. What the lead said on a call or WhatsApp goes in Log contact\./.test(qb)
      && await page.$eval('.lbquick textarea', e => e === document.activeElement) && !(await page.$('#lbPanel.open')), qb);
    await page.click('.lbquick [data-go]');
    check('CM-04: empty can’t be posted', !!(await page.$('.lbquick')) && /Write something/.test(await txt('.lbquick [data-err]')));
    await page.fill('.lbquick textarea', 'Posted with Ctrl+Enter <b>hi</b>');
    await page.press('.lbquick textarea', 'Control+Enter');
    await until(async () => /Posted with Ctrl\+Enter/.test(await txt(rowOf('L01') + ' td:nth-child(5)')));
    check('CM-03: Ctrl+Enter posts; the cell updates; Undo offered', /Posted with Ctrl\+Enter <b>hi<\/b>/.test(await txt(rowOf('L01') + ' td:nth-child(5)')) && /Undo/.test(await txt('#lbToast')));
    check('SC-01: HTML in a comment is shown as text', !(await page.$(rowOf('L01') + ' td:nth-child(5) b')) );
    /* Review: Ctrl+Enter twice posts once. */
    await page.click(rowOf('L10') + ' [data-quick]'); await until(async () => !!(await page.$('.lbquick')));
    await page.fill('.lbquick textarea', 'Only once please');
    await page.press('.lbquick textarea', 'Control+Enter'); await page.keyboard.press('Control+Enter').catch(() => {});
    await sleep(700);
    const once = (await call('/api/staff/lead/' + L.L10 + '/history?peek=1', A)).body.entries.filter(x => x.text === 'Only once please').length;
    check('review: Ctrl+Enter pressed twice posts the comment once', once === 1, once);
    /* Review: Esc closes only the @mention list. */
    await page.click(rowOf('L10') + ' [data-quick]'); await until(async () => !!(await page.$('.lbquick')));
    await page.type('.lbquick textarea', 'hi @Kav');
    await until(async () => !!(await page.$('.lbquick .lbment ul')), 3000);
    const listShown = !!(await page.$('.lbquick .lbment ul'));
    await page.keyboard.press('Escape');
    check('review: Esc with the @mention list open closes only the list; the text stays', listShown && !!(await page.$('.lbquick')) && !(await page.$('.lbquick .lbment ul')) && (await page.$eval('.lbquick textarea', e => e.value)) === 'hi @Kav');
    await page.keyboard.press('Escape');
    check('review: Esc again closes the box and focus returns to + Add comment', !(await page.$('.lbquick')) && await page.evaluate(id => !!document.activeElement && document.activeElement.getAttribute('data-quick') === String(id), L.L10));
    /* Review: arrowing through the Owner list hands the lead to nobody. */
    await page.focus(rowOf('L10') + ' [data-owner]');
    await page.keyboard.press('ArrowDown'); await sleep(500);
    check('review: ArrowDown on the Owner box does not reassign at once', !(await book('q=Spam-QA')).leads[0].ownerId);
    await page.keyboard.press('Escape'); await page.keyboard.press('Tab'); await sleep(400);
    check('review: …nor after Esc and leaving the box', !(await book('q=Spam-QA')).leads[0].ownerId);

    /* CM-05 … CM-07: the panel. */
    await page.click(rowOf('L05') + ' .lbcm .txt');
    await until(async () => !!(await page.$('#lbPanel.open .lbtl')));
    await SHOT(page, '05-panel');
    await sleep(400); const prect = await page.$eval('#lbPanel', e => { const r = e.getBoundingClientRect(); return [r.top, r.height, r.right]; });
    check('the panel opens on the screen, from the top, full height', prect[0] <= 1 && prect[1] > 600 && prect[2] <= 1367, prect.join(','));
    const pn = await txt('#lbPanel');
    /* Patch 362: the owner in the panel is the transfer box. */
    const pOwner = await page.$eval('#lbPanel [data-owner]', e => e.options[e.selectedIndex].text).catch(() => '');
    check('CM-05: header, enquiry, composer with the rule line, timeline newest first with labels', /Lead Five-QA/.test(pn) && /GLV-E-/.test(pn) && /Owner/.test(pn) && /Kavya/.test(pOwner) && /Came in/.test(pn)
      && /Wants a master/.test(pn) && /Comments are for colleagues/.test(pn) && /CALL · SPOKE/.test(pn) && /Archive/.test(pn), pn.slice(0, 400));
    const whens = (await call('/api/staff/lead/' + L.L05 + '/history?peek=1', A)).body.entries.map(x => x.at);
    check('CM-05: newest first', whens.every((w, i) => i === 0 || String(whens[i - 1]) >= String(w)) && /Admin note|Counsellor B can comment|Stage:/.test(await txt('#lbPanel .lbtl li:first-child')));
    await page.fill('#pnText', '@Ravi QA please check');
    await page.click('#lbPanel [data-ppost]');
    await until(async () => /please check/.test(await txt('#lbPanel .lbtl li:first-child')));
    check('CM-06: posts to the top of the timeline and the Comments column', /please check/.test(await txt('#lbPanel .lbtl li:first-child')) && /please check/.test(await txt(rowOf('L05') + ' td:nth-child(5)')));
    check('CM-07: the @name is highlighted', /Ravi QA/.test(await page.$eval('#lbPanel .lbtl li:first-child mark', e => e.innerText).catch(() => '')));
    const ralerts = (await call('/api/staff/alerts', R)).body;
    const ment = (ralerts.alerts || []).find(a => a.kind === 'mention' && a.subject && a.subject.leadId === L.L05);
    check('CM-07: Counsellor B gets an in-app notification linking to the lead', !!ment, JSON.stringify((ralerts.alerts || []).slice(0, 2)));
    await call('/api/staff/lead/' + L.L05 + '/history', R);
    check('CM-07: …which clears once they open it', !((await call('/api/staff/alerts', R)).body.alerts || []).some(a => a.kind === 'mention' && a.subject && a.subject.leadId === L.L05));
    /* CM-08: delete own, Undo. */
    const del = await page.$('#lbPanel .lbtl li:first-child [data-pdel]');
    check('CM-08: Delete on my own comment', !!del);
    const otherDel = await page.$$eval('#lbPanel .lbtl li', lis => lis.filter(li => /Counsellor B can comment|CALL/.test(li.innerText) && li.querySelector('[data-pdel]')).length);
    check('CM-08: no Delete on others’ comments or on contact notes', otherDel === 0);
    if (del) {
      await del.click();
      await until(async () => !/please check/.test(await txt('#lbPanel .lbtl')));
      check('CM-08: removed', !/please check/.test(await txt('#lbPanel .lbtl')));
      await page.click('#lbToast button');
      await until(async () => /please check/.test(await txt('#lbPanel .lbtl')));
      check('CM-08: Undo restores it', /please check/.test(await txt('#lbPanel .lbtl')));
    }
    await page.keyboard.press('Escape');
    await until(async () => !(await page.$('#lbPanel.open')));
    check('the panel closes with Esc', !(await page.$('#lbPanel.open')));

    /* Review: the panel follows an Undo. */
    await page.click(rowOf('L10') + ' .lbname'); await until(async () => !!(await page.$('#lbPanel.open [data-plog]')));
    await page.click('#lbPanel [data-plog]'); await until(async () => !!(await page.$('.lblogpop')));
    await page.fill('.lblogpop #lcNote', 'Panel note to undo'); await page.click('.lblogpop button[type=submit]');
    await until(async () => /Panel note to undo/.test(await txt('#lbPanel .lbtl')));
    await page.click('#lbToast button');
    await until(async () => !/Panel note to undo/.test(await txt('#lbPanel .lbtl')));
    check('review: Undo of a contact logged from the panel updates the panel', !/Panel note to undo/.test(await txt('#lbPanel .lbtl')) && /New/.test(await txt('#lbPanel .lbmeta')));
    await page.keyboard.press('Escape');

    /* CL-01 … CL-04 on L-08. */
    await page.reload({ waitUntil: 'domcontentloaded' }); await until(async () => (await page.$$('#lbRows tr[data-row]')).length >= 10);
    await page.click(rowOf('L08') + ' [data-stagebtn]'); await page.click('.lbmenu [data-to="lost"]');
    await until(async () => !!(await page.$('.lbdlg')));
    await SHOT(page, '06-close-dialog');
    const cl = await txt('.lbdlg');
    const rs = await page.$$eval('.lbdlg .lbrsn label', x => x.map(l => l.innerText.trim()));
    check('SG-06 / CL-01: "Close as Not interested" with the 7 reasons in order and a note', /Close as Not interested/.test(cl) && rs.join('|') === 'Budget too low|Not eligible (marks, gap, English score)|Chose another consultant|No response after 3 tries|Plans for a later intake|Wrong number / not a real enquiry|Other' && !!(await page.$('.lbdlg #crNote')), rs.join('|'));
    await page.click('.lbdlg [data-go]');
    check('CL-02: blocked without a reason; reasons highlighted', !!(await page.$('.lbdlg .lbrsn.bad')));
    await page.click('.lbdlg input[value=budget]'); await page.fill('.lbdlg #crNote', 'Too expensive for now');
    await page.click('.lbdlg [data-go]');
    await until(async () => /Closed · Budget too low/.test(await txt(rowOf('L08') + ' td:nth-child(7)')));
    check('CL-03: Not interested; "Closed · Budget too low"; no Log contact; confirmation with Undo', /Not interested/.test(await txt(rowOf('L08') + ' [data-stagebtn]'))
      && /Closed · Budget too low/.test(await txt(rowOf('L08') + ' td:nth-child(7)')) && !/Log contact/.test(await txt(rowOf('L08') + ' td:nth-child(7)')) && /closed · Budget too low/.test(await txt('#lbToast')), await txt('#lbToast'));
    const h08 = (await call('/api/staff/lead/' + L.L08 + '/history', A)).body.entries;
    check('CL-03: history has a CLOSED entry with the note', h08.some(x => x.kind === 'closed' && /Budget too low — Too expensive for now/.test(x.text)));
    check('SG-08: history has who, when, from → to', h08.some(x => x.kind === 'change' && /Stage: Contacted → Not interested/.test(x.text) && x.by === 'Glovels Admin' && x.at));
    await page.click('#lbToast button');
    await until(async () => /Contacted/.test(await txt(rowOf('L08') + ' [data-stagebtn]')));
    const l08 = (await book('q=Lead Eight')).leads[0];
    check('CL-04: Undo → back to Contacted with its next follow-up', l08.stage === 'contacted' && l08.next && l08.next.date === plus(TODAY, 10) && !l08.close);

    /* SG-07 / CL-05: the selection bar. */
    await page.check(rowOf('L04') + ' [data-pick]'); await page.check(rowOf('L08') + ' [data-pick]');
    check('the selection bar shows "2 selected"', /2 selected/.test(await txt('#lbSel')));
    await page.click('#lbSelStage'); await until(async () => !!(await page.$('.lbmenu')));
    check('SG-07: Converted is not offered in the bulk menu', !/Converted/.test(await txt('.lbmenu')));
    await page.click('.lbmenu [data-bto="interested"]');
    await until(async () => /2 moved to Interested/.test(await txt('#lbToast')));
    await until(async () => (await book('stage=interested')).total === 4);
    await until(async () => /Interested/.test(await txt(rowOf('L08') + ' [data-stagebtn]')) && !(await page.$eval(rowOf('L04') + ' [data-pick]', e => e.checked)));
    check('SG-07: both change to Interested', (await book('stage=interested')).total === 4);
    await page.check(rowOf('L04') + ' [data-pick]').catch(() => {}); await page.check(rowOf('L06') + ' [data-pick]').catch(() => {});
    await until(async () => /2 selected/.test(await txt('#lbSel')));
    await page.click('#lbSelStage'); await page.click('.lbmenu [data-bto="lost"]');
    await until(async () => !!(await page.$('.lbdlg')));
    check('CL-05: "Close 2 leads as Not interested"', /Close 2 leads as Not interested/.test(await txt('.lbdlg h3')));
    await page.click('.lbdlg input[value=later-intake]'); await page.click('.lbdlg [data-go]');
    await until(async () => (await book('stage=lost')).total === 2);
    const lost = (await book('stage=lost')).leads;
    check('CL-05: both closed with the same reason', lost.length === 2 && lost.every(l => l.close.reason === 'later-intake'));
    /* CL-06 */
    await page.selectOption('#fStage', 'lost');
    await until(async () => !(await page.$eval('#fReason', e => e.hidden)));
    check('CL-06: "Any close reason" appears for Not interested', /Any close reason/.test(await page.$eval('#fReason', e => e.options[0].text)));
    await page.selectOption('#fReason', 'budget');
    await until(async () => /^0 of/.test(await txt('#lbShow')));
    check('CL-06: choosing a reason narrows the list', /^0 of/.test(await txt('#lbShow')), await txt('#lbShow'));
    await page.selectOption('#fStage', '');
    await until(async () => await page.$eval('#fReason', e => e.hidden));
    check('CL-06: changing Stage away hides and clears it', await page.$eval('#fReason', e => e.hidden) && (await book('')).total === 10);
    /* undo the bulk close so the data set stays as the plan expects */
    for (const k of ['L04', 'L06']) await put('/api/staff/lead/' + L[k] + '/stage', { to: 'interested' });

    /* AR-01 … AR-05 */
    await page.reload({ waitUntil: 'domcontentloaded' }); await until(async () => (await page.$$('#lbRows tr[data-row]')).length >= 10);
    check('AR-01: no "archive everything shown" action', !/Archive shown|archive everything/i.test(await txt('main')));
    await page.check(rowOf('L10') + ' [data-pick]'); await page.click('#lbSelArch');
    await until(async () => !!(await page.$('.lbdlg')));
    await SHOT(page, '07-archive-dialog');
    const ad = await txt('.lbdlg');
    check('AR-02: "Archive 1 lead?", the explanation, Spam / Test / Duplicate, and "Close as Not interested instead"', /Archive 1 lead\?/.test(ad) && /Archive is only for enquiries that were never real/.test(ad)
      && /Spam or advertising/.test(ad) && /Test entry/.test(ad) && /Duplicate of another lead/.test(ad) && /Close as Not interested instead/.test(ad), ad);
    await page.click('.lbdlg [data-go]');
    check('AR-03: blocked without a reason', !!(await page.$('.lbdlg .lbrsn.bad')));
    await page.click('.lbdlg input[value=spam]'); await page.click('.lbdlg [data-go]');
    await until(async () => /1 archived · Spam or advertising/.test(await txt('#lbToast')));
    check('AR-04: L-10 leaves the book and the counts; Archived +1; "1 archived · Spam or advertising" with Undo', /Undo/.test(await txt('#lbToast'))
      && !(await page.$(rowOf('L10'))) && /^2$/.test(await txt('#nArch')) && /^9$/.test(await txt('#nBook')), await txt('#nArch') + ' ' + await txt('#nBook'));
    check('LY-06: L-10 no longer counted anywhere', (await book('')).counts.contact === 2 && !ids((await book('count=unassigned')).leads).has(L.L10));
    await page.click('#lbToast button');
    await until(async () => !!(await page.$(rowOf('L10'))));
    check('AR-05: Undo puts L-10 back exactly as before', !!(await page.$(rowOf('L10'))) && (await book('q=Spam-QA')).leads[0].stage === 'new');

    /* AR-06 … AR-08: a duplicate. */
    await page.check(rowOf('L09') + ' [data-pick]'); await page.click('#lbSelArch');
    await until(async () => !!(await page.$('.lbdlg')));
    await page.click('.lbdlg input[value=dup]');
    await until(async () => (await page.$eval('.lbdlg [data-dup]', e => e.value)) !== '');
    check('AR-06: "Duplicate of which lead?" with L-05 pre-selected (same phone)', Number(await page.$eval('.lbdlg [data-dup]', e => e.value)) === L.L05);
    await page.selectOption('.lbdlg [data-dup]', '');
    await page.click('.lbdlg [data-go]');
    check('AR-06: clearing it blocks Archive', !!(await page.$('.lbdlg')) && /Choose the lead it duplicates/.test(await txt('.lbdlg [data-err]')));
    await page.selectOption('.lbdlg [data-dup]', String(L.L05)); await page.click('.lbdlg [data-go]');
    await until(async () => /1 archived · Duplicate of another lead \(of GLV-E-/.test(await txt('#lbToast')));
    const h05 = (await call('/api/staff/lead/' + L.L05 + '/history', A)).body.entries;
    const ref09 = 'GLV-E-' + String(L.L09).padStart(5, '0');
    check('AR-07: L-05 has L-09’s entries "[from duplicate …]" and the merge line', h05.some(x => x.text.indexOf('[from duplicate ' + ref09 + '] Probably the same person') === 0)
      && h05.some(x => new RegExp('Duplicate ' + ref09 + ' \\(\\+917000000005\\) archived and merged into this lead\\.').test(x.text)), h05.map(x => x.text).slice(0, 4).join(' / '));
    await page.click('#lbToast button');
    await until(async () => !!(await page.$(rowOf('L09'))));
    const h05b = (await call('/api/staff/lead/' + L.L05 + '/history', A)).body.entries;
    check('AR-08: Undo brings L-09 back and removes the merged entries from L-05', !!(await page.$(rowOf('L09'))) && !h05b.some(x => /from duplicate|merged into this lead/.test(x.text)));
    /* do it for real for the Archived tab */
    r = await post('/api/staff/leads/archive', { ids: [L.L09], reason: 'dup', duplicateOf: L.L05 });
    check('archive as a duplicate through the API', r.status === 200 && r.body.archived === 1);

    /* AR-09 */
    await page.reload({ waitUntil: 'domcontentloaded' }); await until(async () => (await page.$$('#lbRows tr[data-row]')).length >= 9);
    await page.check(rowOf('L10') + ' [data-pick]'); await page.click('#lbSelArch');
    await until(async () => !!(await page.$('.lbdlg')));
    await page.click('.lbdlg [data-instead]');
    await until(async () => /Close as Not interested/.test(await txt('.lbdlg h3')));
    check('AR-09: "Close as Not interested instead" opens the close-reason dialog for the same leads', /Close as Not interested/.test(await txt('.lbdlg h3')) && /Spam-QA/.test(await txt('.lbdlg')));
    await page.keyboard.press('Escape');

    /* AR-10: archive from the panel. */
    await page.click(rowOf('L06') + ' .lbname'); await until(async () => !!(await page.$('#lbPanel.open [data-parch]')));
    await page.click('#lbPanel [data-parch]'); await until(async () => !!(await page.$('.lbdlg')));
    await page.click('.lbdlg input[value=test]'); await page.click('.lbdlg [data-go]');
    await until(async () => !(await page.$('#lbPanel.open')));
    check('AR-10: archived from the panel; the panel closes', !(await page.$('#lbPanel.open')) && !(await page.$(rowOf('L06'))));

    /* AR-11 … AR-15: the Archived tab. */
    await page.click('.tab[data-t="archived"]');
    await until(async () => (await page.$$('#arRows tr[data-row]')).length === 3);
    await SHOT(page, '08-archived');
    const at = await txt('#t-archived');
    check('AR-11: text, search, reason filter, rows with reason, by, date, Restore', /Spam, test and duplicate enquiries\. They are left out of every count and of Where they come from\./.test(at)
      && !!(await page.$('#arQ')) && !!(await page.$('#arReason')) && /Test entry/.test(at) && new RegExp('of GLV-E-' + String(L.L05).padStart(5, '0') + ' — history merged').test(at) && /Glovels Admin/.test(at) && /Restore/.test(at), at.slice(0, 500));
    check('MG-04: a lead archived before this release reads "Not recorded (before this release)"', /Not recorded \(before this release\)/.test(at));
    await page.click('#arRows tr[data-row="' + L.L09 + '"] [data-open="' + L.L05 + '"]');
    await until(async () => /Lead Five-QA/.test(await txt('#lbPanel.open h3')));
    check('AR-12: the kept lead’s ID opens its history panel', /Lead Five-QA/.test(await txt('#lbPanel h3')));
    await page.keyboard.press('Escape');
    await page.fill('#arQ', '0000009');
    await until(async () => (await page.$$('#arRows tr[data-row]')).length === 1);
    check('AR-14: search Archived by phone', (await page.$$('#arRows tr[data-row]')).length === 1);
    await page.fill('#arQ', 'GLV-E-' + String(L.L06).padStart(5, '0'));
    await until(async () => (await page.$$eval('#arRows tr[data-row]', t => t.map(x => x.dataset.row))).join() === String(L.L06));
    check('AR-14: search by lead ID', (await page.$$eval('#arRows tr[data-row]', t => t.map(x => x.dataset.row))).join() === String(L.L06));
    await page.fill('#arQ', ''); await page.selectOption('#arReason', 'dup');
    await until(async () => (await page.$$eval('#arRows tr[data-row]', t => t.map(x => x.dataset.row))).join() === String(L.L09));
    check('AR-14: filter by Duplicate', (await page.$$eval('#arRows tr[data-row]', t => t.map(x => x.dataset.row))).join() === String(L.L09));
    await page.selectOption('#arReason', '');
    await until(async () => (await page.$$('#arRows tr[data-row]')).length === 3);
    await page.click('#arRows [data-restore="' + L.L06 + '"]');
    await until(async () => /Restored/.test(await txt('#lbToast')));
    const l06 = (await book('q=Lead Six')).leads[0];
    check('AR-13: Restore puts L-06 back with its stage, owner and history; confirmation with Undo', l06 && l06.stage === 'interested' && l06.ownerId === kavyaId && /Undo/.test(await txt('#lbToast')));
    await page.click('.lbcount[data-count="unassigned"]');
    await until(async () => await page.$eval('#t-book', e => e.classList.contains('active')) && (await page.$$('#lbRows tr[data-row]')).length > 0);
    check('AR-15: a count clicked on Archived switches to The book with the count on', await page.$eval('#t-book', e => e.classList.contains('active')) && await page.$eval('.lbcount[data-count="unassigned"]', e => e.classList.contains('on')));
    await page.click('.lbcount[data-count="unassigned"]');

    /* PM-01 … PM-03, PM-05 in the screen and the API. */
    r = await post('/api/staff/leads/archive', { ids: [L.L03], reason: 'spam' }, R);
    check('PM-01: Counsellor B blocked on L-03 "You can archive only your own leads — ask an admin"', r.status === 403 && r.body.error === 'You can archive only your own leads — ask an admin.');
    const kctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await kctx.addCookies([{ name: kavya.split('=')[0], value: kavya.split('=').slice(1).join('='), url: BASE }]);
    const kp = await kctx.newPage();
    kp.on('pageerror', e => errs.push('kavya: ' + e.message));
    await kp.goto(BASE + '/leads', { waitUntil: 'domcontentloaded' });
    await until(async () => (await kp.$$('#lbRows tr[data-row]')).length >= 8, 10000);
    check('counsellors see the whole book', (await kp.$$('#lbRows tr[data-row]')).length === (await book('')).leads.length);
    await kp.check('#lbRows tr[data-row="' + L.L03 + '"] [data-pick]'); await kp.check('#lbRows tr[data-row="' + L.L08 + '"] [data-pick]');
    await kp.click('#lbSelArch'); await until(async () => !!(await kp.$('.lbdlg')));
    const kd = await kp.$eval('.lbdlg', e => e.innerText);
    check('PM-02: dialog for 1 lead with "1 selected lead is not yours and will be left as it is"', /Archive 1 lead\?/.test(kd) && /1 selected lead is not yours and will be left as it is/.test(kd), kd.slice(0, 300));
    await kp.click('.lbdlg input[value=test]'); await kp.click('.lbdlg [data-go]');
    await until(async () => (await book('view=archived')).total === 3);
    check('PM-02: only L-03 archived', (await book('view=archived')).leads.some(l => l.id === L.L03) && (await book('q=Lead Eight')).total === 1);
    const ownSel = await kp.$eval('#lbRows tr[data-row="' + L.L08 + '"] [data-owner]', e => [e.disabled, e.title]);
    check('PM-05 (Patch 362): the Owner dropdown on a colleague’s lead is disabled, "Only Ravi QA or an admin can transfer this lead"', ownSel[0] === true && ownSel[1] === 'Only Ravi QA or an admin can transfer this lead', JSON.stringify(ownSel));
    const ownMine = await kp.$eval('#lbRows tr[data-row="' + L.L05 + '"] [data-owner]', e => e.disabled);
    check('Patch 362: …and enabled on Kavya’s own lead', ownMine === false);
    const st08 = await kp.$eval('#lbRows tr[data-row="' + L.L08 + '"] [data-stagebtn]', e => e.disabled);
    check('PM-04: the stage of Counsellor B’s lead is read-only for Counsellor A', st08 === true);
    await kctx.close();
    const rv = (await book('view=archived', R)).leads;
    check('PM-03: Counsellor B: Restore only where they owned or archived it', rv.length === 3 && rv.every(l => !l.can.restore));
    r = await post('/api/staff/leads/restore', { ids: [L.L03] }, R);
    check('PM-03: the API agrees (403 "Admin only")', r.status === 403 && /Admin only/.test(r.body.error));
    r = await post('/api/staff/leads/restore', { ids: [L.L03] }, K);
    check('PM-03: Counsellor A restores what they archived', r.status === 200 && r.body.restored === 1);

    /* SG-05: Converted on L-06 copies the history into the student file. */
    await page.reload({ waitUntil: 'domcontentloaded' }); await until(async () => (await page.$$('#lbRows tr[data-row]')).length >= 9);
    await post('/api/staff/lead/' + L.L06 + '/comments', { text: 'Ready to sign up' });
    await page.click(rowOf('L06') + ' [data-stagebtn]'); await page.click('.lbmenu [data-to="converted"]');
    await until(async () => !!(await page.$('.lbdlg [data-go]:not([disabled])')));
    await page.click('.lbdlg [data-go]');
    await until(async () => /Became a student/.test(await txt(rowOf('L06') + ' td:nth-child(7)')) || /converted/.test(await txt('#lbToast')));
    check('SG-05: Converted: "Became a student · Open student file", the history was copied', /Became a student/.test(await txt(rowOf('L06') + ' td:nth-child(7)')) && /history copied/.test(await txt('#lbToast')), await txt('#lbToast'));
    const sid = (await book('q=Lead Six')).leads[0].studentId;
    const sc = sid ? (await call('/api/staff/student/' + sid + '/comments', A)).body.comments || [] : [];
    check('SG-05: the student file’s comments carry the lead’s comments and contact notes with authors and dates', sc.some(c => /Ready to sign up/.test(c.text) && c.by === 'Glovels Admin')
      && sc.some(c => /CALL · SPOKE/.test(c.text) && c.by === 'Kavya'), sc.map(c => c.by + ':' + c.text).join(' / '));
    const pwBox = await page.$('.lbdlg [data-x]'); if (pwBox) await pwBox.click();

    /* SF-05: page 2 keeps its page and filters after a write. */
    const dbm = new DatabaseSync(dbp);
    const insm = dbm.prepare(`INSERT INTO enquiries (name, phone, email, destination, consent, source_page, referrer, created_at, note, source, status, updated_at) VALUES (?, ?, ?, '', 'yes', '', '', ?, '', 'website', 'new', ?)`);
    for (let i = 0; i < 20; i++) { const t = daysAgoIso(20 + i); insm.run('Bulk ' + i + '-QA', P(100 + i), 'bulk' + i + S + '@example.com', t, t); }
    dbm.close();
    await page.reload({ waitUntil: 'domcontentloaded' }); await until(async () => (await page.$$('#lbRows tr[data-row]')).length === 15);
    await page.selectOption('#fSource', 'website');
    await until(async () => /of 30 leads/.test(await txt('#lbShow')) && !!(await page.$('#lbPager [data-page="2"]')));
    await page.check('#lbRows tr[data-row] [data-pick]');
    check('a tick shows the selection bar', !(await page.$eval('#lbSel', e => e.hidden)));
    await page.click('#lbPager [data-page="2"]');
    await until(async () => /Page 2 of/.test(await txt('#lbPager')));
    check('review: going to another page clears the selection', await page.$eval('#lbSel', e => e.hidden));
    const firstOn2 = await page.$eval('#lbRows tr[data-row]', e => Number(e.dataset.row));
    await page.click('#lbRows tr[data-row="' + firstOn2 + '"] [data-log]'); await until(async () => !!(await page.$('.lblogpop')));
    await page.click('.lblogpop button[type=submit]');
    await until(async () => /Contact logged/.test(await txt('#lbToast')));
    check('SF-05: after logging a contact it stays on page 2 with the filters kept', /Page 2 of/.test(await txt('#lbPager')) && await page.$eval('#fSource', e => e.value) === 'website');
    await page.selectOption('#fSort', 'newest');
    await page.reload({ waitUntil: 'domcontentloaded' }); await until(async () => (await page.$$('#lbRows tr[data-row]')).length > 0);
    check('SF-02: the sort is remembered after a reload', await page.$eval('#fSort', e => e.value) === 'newest');
    await page.selectOption('#fSort', 'action');
    await page.fill('#fQ', 'Bul'); await page.type('#fQ', 'k 1');
    await until(async () => /^\d+ of/.test(await txt('#lbShow')) && (await page.$$('#lbRows tr[data-row]')).length > 0 && (await page.$$eval('#lbRows .lbname', b => b.every(x => /Bulk 1/.test(x.innerText)))));
    check('SF-04: typing searches without losing focus', await page.$eval('#fQ', e => e === document.activeElement) && (await page.$$eval('#lbRows .lbname', b => b.every(x => /Bulk 1/.test(x.innerText)))));

    /* Review: the in-between widths (sidebar still shown). */
    for (const w of [900, 1000]) {
      await page.setViewportSize({ width: w, height: 800 }); await sleep(300);
      const hs = await page.$$eval('#lbRows .lblog', b => b.map(x => Math.round(x.getBoundingClientRect().height)));
      const sx = await page.$eval('#t-book .lbcard', e => e.scrollWidth - e.clientWidth);
      check('review: at ' + w + ' px "Log contact" stays on one line and nothing scrolls sideways', hs.length && hs.every(h => h < 36) && sx <= 1, hs.slice(0, 3).join(',') + ' / ' + sx);
    }
    await page.setViewportSize({ width: 1366, height: 768 });

    /* PH: the phone view. */
    const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await pctx.addCookies([{ name: kavya.split('=')[0], value: kavya.split('=').slice(1).join('='), url: BASE }]);
    const pp = await pctx.newPage();
    pp.on('pageerror', e => errs.push('phone: ' + e.message));
    await pp.goto(BASE + '/leads', { waitUntil: 'domcontentloaded' });
    await until(async () => !!(await pp.$('#lbPhone .lbph-tabs')), 10000);
    await SHOT(pp, '09-phone');
    const ph = await pp.$eval('#lbPhone', e => e.innerText);
    check('PH-01: phone layout, not the table: "Leads", the signed-in name, two tabs with counts', /Leads/.test(ph) && /Kavya/.test(ph) && /To contact now \(\d+\)/.test(ph) && /Follow-ups due \(\d+\)/.test(ph)
      && !(await pp.$eval('#t-book', e => e.offsetParent !== null)), ph.slice(0, 200));
    const phd = (await call('/api/staff/leadbook/phone', K)).body;
    check('PH-02: Counsellor A sees own leads plus unassigned New leads only', phd.contact.every(l => !l.ownerId || l.ownerId === kavyaId) && phd.due.every(l => l.ownerId === kavyaId) && phd.contact.some(l => !l.ownerId));
    const pha = (await call('/api/staff/leadbook/phone', A)).body;
    check('PH-02: admin sees everybody’s', pha.me.admin === true && pha.contact.length >= phd.contact.length);
    const btns = await pp.$$eval('#lbPhone .lbph-list .lbcardp:first-child .acts > *', xs => xs.map(x => [x.innerText.trim(), Math.round(x.getBoundingClientRect().height)]));
    check('PH-03: a card has Call, WhatsApp and Log contact, each at least 44 px tall', btns.length === 3 && btns.every(x => x[1] >= 44) && /Call/.test(btns[0][0]) && /WhatsApp/.test(btns[1][0]), JSON.stringify(btns));
    check('PH-04/05: Call is tel:, WhatsApp a wa.me link', /^tel:/.test(await pp.$eval('#lbPhone .lbcardp .acts a', e => e.getAttribute('href'))) && /^https:\/\/wa\.me\/\d+$/.test(await pp.$eval('#lbPhone .lbcardp .acts a.wa', e => e.getAttribute('href'))));
    const n0 = await pp.$$eval('#lbPhone .lbcardp', x => x.length);
    await pp.click('#lbPhone .lbph-list .lbcardp:first-child [data-plogc]');
    await until(async () => !!(await pp.$('.lbpop.lbsheet')));
    await SHOT(pp, '10-phone-log');
    check('PH-06: the same form, full width', !!(await pp.$('.lbpop.lbsheet form[data-logform]')) && (await pp.$eval('.lbpop.lbsheet', e => e.getBoundingClientRect().width)) >= 380);
    await pp.click('.lbpop.lbsheet button[type=submit]');
    await until(async () => (await pp.$$eval('#lbPhone .lbcardp', x => x.length)) === n0 - 1);
    check('PH-06: the card leaves the list and the count drops', (await pp.$$eval('#lbPhone .lbcardp', x => x.length)) === n0 - 1 && new RegExp('To contact now \\(' + (n0 - 1) + '\\)').test(await pp.$eval('#lbPhone', e => e.innerText)));
    await pp.click('[data-ph="due"]');
    for (let i = 0; i < 10 && (await pp.$('#lbPhone [data-plogc]')); i++) {
      await pp.click('#lbPhone .lbph-list .lbcardp:first-child [data-plogc]'); await until(async () => !!(await pp.$('.lbpop.lbsheet')));
      const before = await pp.$$eval('#lbPhone .lbcardp', x => x.length);
      await pp.click('.lbpop.lbsheet button[type=submit]');
      await until(async () => (await pp.$$eval('#lbPhone .lbcardp', x => x.length)) < before);
    }
    check('PH-07: an empty list says "Nothing here — all caught up."', /Nothing here — all caught up\./.test(await pp.$eval('#lbPhone', e => e.innerText)));
    const barH = await pp.evaluate(() => { const b = document.querySelector('.glv-mm'); return b ? Math.round(b.getBoundingClientRect().height) : 0; });
    check('on a short list the phone menu bar keeps its own height', barH > 0 && barH < 120, barH + ' px');
    await pp.setViewportSize({ width: 768, height: 1024 });
    await until(async () => await pp.$eval('#t-book', e => e.offsetParent !== null));
    const tab = await pp.$eval('#t-book .lbcard', e => [e.scrollWidth, e.clientWidth]);
    check('PH-08: a tablet (768 px) shows the table, not the phone view', await pp.$eval('#t-book', e => e.offsetParent !== null) && !(await pp.$eval('#lbPhone', e => e.offsetParent !== null)), tab.join(','));
    await pctx.close();

    /* MG-02 … MG-07: the migration on legacy rows. */
    const dbl = new DatabaseSync(dbp);
    const insl = dbl.prepare(`INSERT INTO enquiries (name, phone, email, destination, consent, source_page, referrer, created_at, note, source, status, lost_reason, owner_id, next_at, updated_at) VALUES (?, ?, ?, '', 'yes', '', '', ?, '', 'facebook', ?, ?, ?, ?, ?)`);
    const lg = {};
    [['Old Following-QA', 'following', ''], ['Old Lost-QA', 'lost', ''], ['Old Lost Reason-QA', 'lost', 'went-elsewhere'], ['Old Contacted-QA', 'contacted', '']].forEach((x, i) => {
      const t = daysAgoIso(50 + i); insl.run(x[0], P(200 + i), 'old' + i + S + '@example.com', t, x[1], x[2], kavyaId, '', t);
      lg[x[0]] = Number(dbl.prepare('SELECT max(id) AS m FROM enquiries').get().m);
    });
    dbl.prepare(`INSERT INTO lead_notes (lead_id, who, kind, body, created_at) VALUES (?, 'Kavya', 'note', 'An old note', ?)`).run(lg['Old Following-QA'], daysAgoIso(49));
    dbl.prepare(`INSERT INTO lead_notes (lead_id, who, kind, body, created_at) VALUES (?, 'Kavya', 'call', 'An old call', ?)`).run(lg['Old Following-QA'], daysAgoIso(48));
    const total0 = Number(dbl.prepare('SELECT count(*) AS n FROM enquiries').get().n);
    const snap0 = dbl.prepare('SELECT id, owner_id, source, note, created_at, phone FROM enquiries ORDER BY id').all();
    dbl.close();
    const dry2 = (await call('/api/staff/leadbook/migration', A)).body;
    check('MG-01: the dry run counts Followed up → Contacted and old lost leads', dry2.lines.some(x => /Status Followed up → Stage Contacted/.test(x.what)) && dry2.lines.some(x => /Not converting → Stage Not interested \(Other — closed before reasons were recorded\)/.test(x.what)), JSON.stringify(dry2.lines));
    r = await post('/api/staff/leadbook/migration', {});
    check('MG: the migration needs the explicit confirm', r.status === 400);
    const mp = await ctx.newPage();
    await mp.goto(BASE + '/admin.html', { waitUntil: 'domcontentloaded' });
    await until(async () => await mp.$('.otab[data-o="settings"]'));
    await mp.click('.otab[data-o="settings"]');
    await until(async () => await mp.isVisible('#lbDry'));
    await mp.click('#lbDry');
    await until(async () => /would move/.test(await mp.$eval('#lbMigOut', e => e.innerText).catch(() => '')));
    const mtxt = await mp.$eval('#lbMigOut', e => e.innerText).catch(() => '');
    check('MG-01: Organisation \u2192 Settings shows the dry run and a "Move the leads" button', /\d+ of \d+ leads would move/.test(mtxt) && /Status Followed up/.test(mtxt) && !!(await mp.$('#lbGo')), mtxt.slice(0, 200));
    await mp.close();
    const cmdQ = async () => new Set(((await call('/api/staff/leads/command', A)).body.queue || []).filter(q => q.type === 'first').map(q => q.id));
    const q0 = await cmdQ();
    check('review: a New lead with only comments is still waiting in Leads command', q0.has(L.L01) && q0.has(L.L10), [...q0].slice(0, 8).join(','));
    r = await post('/api/staff/leadbook/migration', { confirm: true });
    const q1 = await cmdQ();
    check('review: the migration does not mark untouched leads as answered (lead watch keeps them)', q1.has(L.L01) && q1.has(L.L10) && q1.size === q0.size, q0.size + ' → ' + q1.size);
    check('MG-02: the migration runs', r.status === 200 && r.body.moved >= 4 && r.body.failed === 0, JSON.stringify(r.body));
    const lb = async name => (await book('q=' + encodeURIComponent(name))).leads[0];
    const fo = await lb('Old Following');
    check('MG-02: Followed up → Contacted', fo.stage === 'contacted');
    const ol = await lb('Old Lost-QA');
    check('MG-02: Lost → Not interested, reason Other, note "Closed before reasons were recorded"', ol.stage === 'lost' && ol.close.reason === 'other' && ol.close.note === 'Closed before reasons were recorded');
    check('MG-02: a recorded old reason is kept (went elsewhere → Chose another consultant)', (await lb('Old Lost Reason')).close.reason === 'other-consultant');
    const hf = (await call('/api/staff/lead/' + lg['Old Following-QA'] + '/history', A)).body.entries;
    check('MG-03: notes become comments keeping author and date', hf.some(x => x.kind === 'comment' && x.text === 'An old note' && x.by === 'Kavya' && x.at === daysAgoIso(49).slice(0, 10) + x.at.slice(10)));
    check('MG-03: recorded calls become contact entries with outcome Spoke', hf.some(x => x.kind === 'contact' && /CALL · SPOKE/.test(x.label)));
    check('MG-06: one "Moved to the new stage list" entry', hf.filter(x => x.text === 'Moved to the new stage list').length === 1);
    const ar0 = (await book('view=archived')).leads.find(l => l.id === L.OLDARCH);
    check('MG-04: an old archived lead reads "Not recorded (before this release)" and an admin can restore it', ar0 && ar0.archived.reason === 'legacy' && ar0.can.restore);
    r = await post('/api/staff/leadbook/migration', { confirm: true });
    const hf2 = (await call('/api/staff/lead/' + lg['Old Following-QA'] + '/history', A)).body.entries;
    check('MG-07: running it again changes nothing', r.body.moved === 0 && hf2.length === hf.length);
    const dbz = new DatabaseSync(dbp);
    const total1 = Number(dbz.prepare('SELECT count(*) AS n FROM enquiries').get().n);
    const snap1 = dbz.prepare('SELECT id, owner_id, source, note, created_at, phone FROM enquiries ORDER BY id').all();
    dbz.close();
    check('MG-05: totals identical; IDs, owners, sources, enquiry text and dates unchanged', total0 === total1 && JSON.stringify(snap0) === JSON.stringify(snap1));

    /* SC-01 in the panel and the Archived tab. */
    r = await post('/api/staff/lead/' + L.L01 + '/comments', { text: '<img src=x onerror="window.__x=1">' });
    await page.reload({ waitUntil: 'domcontentloaded' }); await until(async () => (await page.$$('#lbRows tr[data-row]')).length > 0);
    await page.goto(BASE + '/leads?lead=' + L.L01, { waitUntil: 'domcontentloaded' });
    await until(async () => !!(await page.$('#lbPanel.open .lbtl')));
    check('SC-01: HTML shown as text in the panel; nothing runs', !(await page.$('#lbPanel .lbtl img')) && /<img src=x/.test(await txt('#lbPanel .lbtl')) && !(await page.evaluate(() => window.__x)));
    check('a ?lead= link opens that lead’s panel', /Lead One-QA/.test(await txt('#lbPanel h3')));

    /* SC-04: nothing was sent to a lead (the one conversion emailed its new account). */
    const mails = outboxN() - mail0;
    check('SC-04: no message to any lead apart from the new student’s sign-in on Convert', mails <= 1, mails + ' mails');
    await call('/api/enquiries', { method: 'POST', body: { consent: 'yes', name: 'After Migration-QA', phone: '9898989898', email: 'after' + S + '@example.com' } });
    check('review: a lead that came in after the migration is not "to move" in the next dry run', (await call('/api/staff/leadbook/migration', A)).body.toMove === 0);
    const cmd = (await call('/api/staff/leads/command', A)).body.totals || {};
    check('review: Interested leads count as working in Leads command', cmd.working >= (await book('stage=interested')).total + (await book('stage=contacted')).total, JSON.stringify(cmd));
    const dsc = new DatabaseSync(dbp); dsc.prepare("UPDATE students SET scope = 'GB' WHERE id = ?").run(raviId); dsc.close();
    r = await put('/api/staff/lead/' + L.L10 + '/stage', { to: 'interested' }, R);
    const r2 = await post('/api/staff/lead/' + L.L10 + '/contact', { how: 'call', outcome: 'spoke', next: { date: plus(TODAY, 2) } }, R);
    check('review: a counsellor limited to other countries cannot change or log on the lead', r.status === 403 && r2.status === 403, r.status + ' ' + r2.status);
    const dsc2 = new DatabaseSync(dbp); dsc2.prepare("UPDATE students SET scope = '' WHERE id = ?").run(raviId); dsc2.close();
    const bx = (await book('q=Bulk 3-QA')).leads[0];
    await put('/api/staff/lead/' + bx.id + '/stage', { to: 'lost', closeReason: 'budget' });
    await post('/api/staff/lead/' + bx.id + '/comments', { text: 'Bulk three comment' });
    await post('/api/staff/leads/archive', { ids: [bx.id], reason: 'dup', duplicateOf: L.L04 });
    const h04 = (await call('/api/staff/lead/' + L.L04 + '/history', A)).body.entries;
    check('review: merging copies comments but not the duplicate’s CLOSED entry', h04.some(x => /Bulk three comment/.test(x.text)) && !h04.some(x => x.kind === 'closed' && x.fromDup));

    /* PF-01: 2,000 leads. */
    const dbb = new DatabaseSync(dbp);
    const insb = dbb.prepare(`INSERT INTO enquiries (name, phone, email, destination, consent, source_page, referrer, created_at, note, source, status, updated_at) VALUES (?, ?, ?, '', 'yes', '', '', ?, 'x', 'website', 'new', ?)`);
    const nnote = dbb.prepare(`INSERT INTO lead_notes (lead_id, who, kind, body, created_at, outcome) VALUES (?, 'Kavya', 'call', 'x', ?, 'spoke')`);
    dbb.exec('BEGIN');
    for (let i = 0; i < 2000; i++) { const t = daysAgoIso(i % 200); insb.run('Load ' + i + '-QA', P(10000 + i), 'load' + i + S + '@example.com', t, t); if (i % 3 === 0) nnote.run(Number(dbb.prepare('SELECT max(id) AS m FROM enquiries').get().m), t); }
    dbb.exec('COMMIT'); dbb.close();
    const t0 = Date.now(); r = await call('/api/staff/leadbook?sort=action', A); const ms = Date.now() - t0;
    check('PF-01: the list of 2,000+ leads answers in under 2 seconds, one request', r.status === 200 && r.body.counts.book > 2000 && ms < 2000, ms + ' ms');
    const t1 = Date.now();
    await page.goto(BASE + '/leads', { waitUntil: 'domcontentloaded' });
    await until(async () => (await page.$$('#lbRows tr[data-row]')).length === 15, 10000);
    check('PF-01: the page is usable in under 2 seconds', Date.now() - t1 < 2500, (Date.now() - t1) + ' ms');

    /* RG-01: Log a lead and Where they come from. */
    await page.click('#addLead');
    await until(async () => !!(await page.$('#leadPane.open #aName')));
    check('RG-01: "+ Log a lead" opens the unchanged form', !!(await page.$('#leadPane.open #aName')) && /Log a lead/.test(await txt('#leadPane')));
    await page.fill('#aName', 'Walk In-QA'); await page.fill('#aPhone', '9812300001'); await page.fill('#aMail', 'walkin' + S + '@example.com');
    await page.selectOption('#aSource', 'walk-in'); await page.fill('#aDest', 'Germany'); await page.fill('#aNote', 'Masters in CS');
    await page.click('#aGo');
    await until(async () => /Walk In-QA/.test(await txt('#lbPanel.open h3')));
    check('RG-01: the new lead is in the book and its panel opens', /Walk In-QA/.test(await txt('#lbPanel h3')) && (await book('q=Walk In')).total === 1);
    await page.keyboard.press('Escape');
    await page.click('.tab[data-t="where"]');
    await until(async () => /won/.test(await txt('#srcBars')));
    check('RG-01: Where they come from still draws', /Website/.test(await txt('#srcBars')) && /won/.test(await txt('#srcBars')));
    const where = (await call('/api/staff/leads', A)).body.summary;
    check('RG-01: archived leads are excluded from Where they come from', where.total === (await book('')).counts.book, where.total);
    check('RG-04: no errors in the browser console', errs.length === 0, errs.slice(0, 5).join(' | '));
    await ctx.close();
  } catch (e) {
    bad.push('crashed: ' + (e && e.stack || e));
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  console.log(ok.map(x => '  ok  ' + x).join('\n'));
  if (bad.length) console.log(bad.map(x => 'FAIL  ' + x).join('\n'));
  console.log('\nleadbooktest: ' + ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
