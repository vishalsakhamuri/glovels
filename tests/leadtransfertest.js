/**
 * Patch 362: the team transfers lead ownership.
 *
 * Follows "Leads — transfer ownership: test cases" (15 Dec 2026), LT-01 …
 * LT-17: QA Admin, QA Counsellor A, B and C; L-1 owned by A, L-2 by B, L-3
 * unassigned, L-4 A's and archived, L-5 A's and converted. Every rule is
 * also resent straight to the routes. And the transfer popover on a phone.
 *
 *   node tests/leadtransfertest.js        (its own server on 8362)
 */
const { chromium, devices } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8362);
const BASE = 'http://localhost:' + PORT;
const DIR = '/tmp/db-leadxfer-' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note == null ? '' : ' — ' + String(note).slice(0, 300)));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };
const jar = {};
async function req(who, method, p, body) {
  const h = { 'content-type': 'application/json' };
  if (jar[who]) h.cookie = jar[who];
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (set.length) jar[who] = set.map(c => c.split(';')[0]).join('; ');
  let j = {}; try { j = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body: j };
}
const IST = 5.5 * 36e5;
const istDay = (n) => new Date(Date.now() + IST + (n || 0) * 864e5).toISOString().slice(0, 10);

(async () => {
  fs.rmSync(DIR, { recursive: true, force: true }); fs.mkdirSync(DIR, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DIR, FX_AUTO: 'off', GEO_AUTO: 'off', GUARD: 'off' }) });
  let browser = null;
  const D = () => new DatabaseSync(path.join(DIR, 'glovels.db'));
  try {
    for (let i = 0; i < 90; i++) { await sleep(400); try { if ((await req('x', 'GET', '/api/health')).status === 200) break; } catch (e) { /* up soon */ } }
    await req('ad', 'POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });

    /* ------------------------------------------------------- the people */
    const S = Date.now().toString(36), PW = 'pw-lt-' + S + '-x', made = {};
    let n = 0;
    for (const [tag, name] of [['A', 'QA Counsellor A'], ['B', 'QA Counsellor B'], ['C', 'QA Counsellor C'], ['ST', 'QA Student Five']]) {
      const email = 'lt' + tag.toLowerCase() + S + '@example.com';
      await req(tag, 'POST', '/api/auth/signup', { name, email, phone: '97' + String(10 + n++) + String(Date.now()).slice(-6), password: PW, terms: true });
      const d = D(); const row = d.prepare('SELECT id FROM students WHERE email = ?').get(email);
      if (tag !== 'ST') d.prepare("UPDATE students SET role = 'counsellor' WHERE id = ?").run(row.id);
      d.close();
      made[tag] = { id: Number(row.id), email, name };
    }
    for (const t of ['A', 'B', 'C']) await req(t, 'POST', '/api/auth/login', { email: made[t].email, password: PW });
    const id = t => made[t].id;

    /* ------------------------------------------------------- the leads */
    const L = {};
    {
      const d = D();
      d.prepare('DELETE FROM enquiries WHERE id > 0').run();
      const ins = d.prepare(`INSERT INTO enquiries (name, phone, email, destination, consent, source_page, referrer, created_at,
        note, source, status, owner_id, next_at, next_what, updated_at, student_id) VALUES (?, ?, ?, '', 'yes', '', '', ?, ?, 'website', ?, ?, ?, ?, ?, ?)`);
      const add = (k, name, o) => {
        const at = new Date(Date.now() - 3600e3).toISOString();
        ins.run(name, '+9170001' + String(Object.keys(L).length).padStart(4, '0'), k.toLowerCase() + S + '@example.com', at, 'Masters in Germany',
          o.status || 'new', o.owner || null, o.next || '', o.next ? 'Call back' : '', at, o.student || null);
        L[k] = Number(d.prepare('SELECT max(id) AS m FROM enquiries').get().m);
      };
      add('L1', 'QA Lead One', { owner: id('A'), status: 'contacted', next: istDay(0) });
      add('L2', 'QA Lead Two', { owner: id('B'), status: 'contacted', next: istDay(2) });
      add('L3', 'QA Lead Three', {});
      add('L4', 'QA Lead Four', { owner: id('A') });
      add('L5', 'QA Lead Five', { owner: id('A'), status: 'converted', student: id('ST') });
      add('L6', 'QA Lead Six', {});
      add('L7', 'QA Lead Seven', { owner: id('C'), status: 'interested', next: istDay(1) });
      d.prepare('UPDATE enquiries SET archived_at = ?, archive_reason = ? WHERE id = ?').run(new Date().toISOString(), 'test', L.L4);
      d.prepare(`INSERT INTO lead_notes (lead_id, who, kind, body, created_at, outcome, by_id) VALUES (?, ?, 'call', 'Spoke', ?, 'spoke', ?)`).run(L.L1, 'QA Counsellor A', new Date(Date.now() - 1800e3).toISOString(), id('A'));
      d.close();
    }
    const leadAs = async (who, k) => (await req(who, 'GET', '/api/staff/lead/' + L[k] + '/history?peek=1')).body;
    const ownerOf = async k => (await leadAs('ad', k)).lead.ownerId;
    const setOwner = async (k, t) => { const d = D(); d.prepare('UPDATE enquiries SET owner_id = ?, updated_at = ? WHERE id = ?').run(t ? id(t) : null, new Date().toISOString(), L[k]); d.close(); };

    /* ---------------------------------------------------- the rule (API) */
    let r = await leadAs('A', 'L1');
    check('1: A may transfer their own L-1 (can.assign)', r.lead.can.assign === true);
    r = await leadAs('A', 'L2');
    check('1: A may not transfer B’s L-2; the reason names B', r.lead.can.assign === false && r.lead.can.assignWhy === 'Only QA Counsellor B or an admin can transfer this lead', JSON.stringify(r.lead.can));
    r = await leadAs('C', 'L3');
    check('1: anybody may hand on unassigned L-3', r.lead.can.assign === true);
    r = await leadAs('ad', 'L2');
    check('1: an admin may transfer any lead', r.lead.can.assign === true);
    r = await leadAs('A', 'L5');
    check('1: nobody transfers converted L-5', r.lead.can.assign === false && /became a student/.test(r.lead.can.assignWhy));
    r = await leadAs('ad', 'L5');
    check('1: …not even an admin', r.lead.can.assign === false);
    r = await leadAs('ad', 'L4');
    check('1: nobody transfers archived L-4', r.lead.can.assign === false && /archived/.test(r.lead.can.assignWhy));
    r = await req('A', 'PUT', '/api/staff/lead/' + L.L2 + '/owner', { owner: id('A') });
    check('LT-09: A resending the owner change for B’s L-2 → 403; the owner is unchanged', r.status === 403 && (await ownerOf('L2')) === id('B'), r.status + ' ' + r.body.error);
    r = await req('ad', 'PUT', '/api/staff/lead/' + L.L5 + '/owner', { owner: id('B') });
    check('LT-12: converted L-5 → 403 even for the admin', r.status === 403);
    r = await req('A', 'PUT', '/api/staff/lead/' + L.L4 + '/owner', { owner: id('B') });
    check('LT-12: archived L-4 → 403', r.status === 403);
    r = await req('A', 'PUT', '/api/staff/lead/' + L.L1 + '/owner', { owner: id('B'), note: 'x'.repeat(301) });
    check('2: a note over 300 characters is refused; nothing changes', r.status === 422 && (await ownerOf('L1')) === id('A'), r.status);
    r = await req('A', 'PUT', '/api/staff/lead/' + L.L1 + '/owner', { owner: 999999 });
    check('1: only somebody active on the owner list', r.status === 400);

    /* ---------------------------------------------------- the screens */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const errors = [];
    const pageFor = async (who, dev) => {
      const ctx = await browser.newContext(dev || { viewport: { width: 1440, height: 900 } });
      await ctx.route(/fonts\.(googleapis|gstatic)/, rr => rr.fulfill({ status: 200, body: '' }));
      await ctx.addCookies(jar[who].split('; ').map(kv => { const i = kv.indexOf('='); return { name: kv.slice(0, i), value: kv.slice(i + 1), url: BASE }; }));
      const p = await ctx.newPage();
      p.on('pageerror', e => errors.push(who + ': ' + e.message));
      p.on('dialog', d => { errors.push(who + ' dialog: ' + d.message()); d.dismiss(); });
      return p;
    };
    const text = (p, sel) => p.$eval(sel, e => e.innerText.replace(/\s+/g, ' ').trim()).catch(() => '');
    const row = k => '#lbRows tr[data-row="' + L[k] + '"]';
    const sel = k => row(k) + ' [data-owner]';
    const openBook = async p => { await p.goto(BASE + '/leads'); await until(() => p.$(row('L1')), 15000); await sleep(400); };

    const pa = await pageFor('A');
    await openBook(pa);
    /* LT-01 */
    const s1 = await pa.$eval(sel('L1'), e => ({ dis: e.disabled, opts: [...e.options].map(o => o.text) }));
    check('LT-01: A’s Owner box on L-1 is enabled and lists the team', !s1.dis && ['QA Counsellor A', 'QA Counsellor B', 'QA Counsellor C'].every(x => s1.opts.includes(x)), JSON.stringify(s1));
    /* LT-02 */
    await pa.selectOption(sel('L1'), String(id('B')));
    await until(() => pa.$('.lbxfer'));
    const pop = await text(pa, '.lbpop');
    check('LT-02: "Transfer QA Lead One to QA Counsellor B?" with an optional "Note for QA Counsellor B"; nothing changed yet', /Transfer QA Lead One to QA Counsellor B\?/.test(pop) && /Note for QA Counsellor B/.test(pop) && (await ownerOf('L1')) === id('A'), pop);
    if (process.env.SHOTS) await pa.screenshot({ path: process.env.SHOTS + '/lt-02-popover.png' });
    /* LT-03 */
    await pa.click('.lbxfer [data-x]');
    await until(async () => !(await pa.$('.lbxfer')));
    check('LT-03: Cancel — the box shows A again; the owner is unchanged', (await pa.$eval(sel('L1'), e => e.value)) === String(id('A')) && (await ownerOf('L1')) === id('A'));
    /* LT-04 */
    await pa.selectOption(sel('L1'), String(id('B')));
    await until(() => pa.$('.lbxfer textarea'));
    await pa.fill('.lbxfer textarea', 'Prefers calls after 6 pm');
    await pa.click('.lbxfer [type=submit]');
    await until(async () => (await ownerOf('L1')) === id('B'));
    await until(async () => /now/.test(await text(pa, '#lbToast')), 6000);
    const toast1 = await text(pa, '#lbToast');
    let h = await leadAs('ad', 'L1');
    const hand = h.entries.find(x => x.kind === 'comment' && x.text === 'Handover: Prefers calls after 6 pm');
    const line = h.entries.find(x => x.kind === 'change' && /^Transferred from QA Counsellor A to QA Counsellor B by QA Counsellor A · Prefers calls after 6 pm$/.test(x.text));
    check('LT-04: toast "QA Lead One is QA Counsellor B’s now" with Undo', /QA Lead One is QA Counsellor B’s now/.test(toast1) && /Undo/.test(toast1), toast1);
    check('LT-04: owner B; comment "Handover: Prefers calls after 6 pm" by A; History "Transferred from A to B by A"', !!hand && hand.by === 'QA Counsellor A' && !!line, JSON.stringify(h.entries.slice(0, 3).map(x => x.kind + ':' + x.text)));
    check('3: the follow-up date, stage and contact log stay', h.lead.next && h.lead.next.date === istDay(0) && h.lead.stage === 'contacted' && h.entries.some(x => x.kind === 'contact'), JSON.stringify(h.lead.next));
    /* LT-05 */
    await pa.click('#lbToast button');
    await until(async () => (await ownerOf('L1')) === id('A'));
    h = await leadAs('ad', 'L1');
    check('LT-05: Undo — owner A again; the handover comment and the history line are gone', (await ownerOf('L1')) === id('A') && !h.entries.some(x => /Handover:|Transferred from/.test(x.text)), JSON.stringify(h.entries.map(x => x.text)));
    let al = (await req('B', 'GET', '/api/staff/alerts')).body;
    check('LT-05: …and B has no notification left from it', !JSON.stringify(al).includes('gave you QA Lead One'));
    /* LT-06 */
    await sleep(300);
    await pa.selectOption(sel('L1'), String(id('B')));
    await until(() => pa.$('.lbxfer'));
    await pa.click('.lbxfer [type=submit]');
    await until(async () => (await ownerOf('L1')) === id('B'));
    al = (await req('B', 'GET', '/api/staff/alerts')).body;
    check('LT-06: B has a notification "QA Counsellor A gave you QA Lead One"', JSON.stringify(al).includes('QA Counsellor A gave you QA Lead One'), JSON.stringify(al).slice(0, 300));
    let phB = (await req('B', 'GET', '/api/staff/leadbook/phone')).body;
    check('LT-06: L-1 is in B’s Follow-ups due; its follow-up date is unchanged', phB.due.some(l => l.id === L.L1 && l.next.date === istDay(0)), JSON.stringify(phB.due.map(l => l.id)));
    let bk = (await req('B', 'GET', '/api/staff/leadbook?owner=' + id('B'))).body;
    check('LT-06: filtered by owner B, the book has L-1', bk.leads.some(l => l.id === L.L1));
    /* opening the lead clears the notification */
    await req('B', 'GET', '/api/staff/lead/' + L.L1 + '/history');
    al = (await req('B', 'GET', '/api/staff/alerts')).body;
    check('3: the notification goes once B opens the lead', !JSON.stringify(al).includes('gave you QA Lead One'));
    /* LT-07 */
    const phA = (await req('A', 'GET', '/api/staff/leadbook/phone')).body;
    h = await leadAs('A', 'L1');
    check('LT-07: L-1 is out of A’s Follow-ups due', !phA.due.some(l => l.id === L.L1) && !phA.contact.some(l => l.id === L.L1));
    check('LT-07: A can view it but not work it (no stage change or Log contact)', h.lead && h.lead.can.work === false);
    r = await req('A', 'POST', '/api/staff/lead/' + L.L1 + '/comments', { text: 'Old owner can still comment' });
    check('LT-07: A can still comment', r.status === 200);
    r = await req('A', 'PUT', '/api/staff/lead/' + L.L1 + '/stage', { to: 'interested' });
    check('LT-07: A’s stage change is refused', r.status === 403);
    r = await req('A', 'POST', '/api/staff/lead/' + L.L1 + '/contact', { how: 'call', outcome: 'spoke', next: { date: istDay(1) } });
    check('LT-07: A’s Log contact is refused', r.status === 403);
    await openBook(pa);
    check('LT-07 (screen): L-1’s stage is read-only for A now', await pa.$eval(row('L1') + ' [data-stagebtn]', e => e.disabled));
    /* LT-08 */
    const s2 = await pa.$eval(sel('L2'), e => [e.disabled, e.title]);
    check('LT-08: B’s L-2 — the box is disabled; hover "Only QA Counsellor B or an admin can transfer this lead"', s2[0] === true && s2[1] === 'Only QA Counsellor B or an admin can transfer this lead', JSON.stringify(s2));
    /* LT-10 */
    const pc = await pageFor('C');
    await openBook(pc);
    await pc.selectOption(sel('L3'), String(id('C')));
    await until(() => pc.$('.lbxfer'));
    check('LT-10: C taking unassigned L-3 asks first', /Transfer QA Lead Three to QA Counsellor C\?/.test(await text(pc, '.lbpop')));
    await pc.click('.lbxfer [type=submit]');
    await until(async () => (await ownerOf('L3')) === id('C'));
    await pc.selectOption(sel('L6'), String(id('B')));
    await until(() => pc.$('.lbxfer'));
    await pc.click('.lbxfer [type=submit]');
    await until(async () => (await ownerOf('L6')) === id('B'));
    check('LT-10: C gave unassigned L-3 to C and L-6 to B', (await ownerOf('L3')) === id('C') && (await ownerOf('L6')) === id('B'));
    al = (await req('B', 'GET', '/api/staff/alerts')).body;
    check('3: B is told "QA Counsellor C gave you QA Lead Six"', JSON.stringify(al).includes('QA Counsellor C gave you QA Lead Six'));
    /* LT-11 */
    r = await req('ad', 'PUT', '/api/staff/lead/' + L.L2 + '/owner', { owner: id('C'), v: (await leadAs('ad', 'L2')).lead.v });
    check('LT-11: the admin transfers L-2 from B to C', r.status === 200 && (await ownerOf('L2')) === id('C'));
    /* LT-12 (screen) */
    const s5 = await pa.$eval(sel('L5'), e => e.disabled).catch(() => 'absent');
    check('LT-12: converted L-5 — the box is disabled', s5 === true, s5);
    const pad = await pageFor('ad');
    await pad.goto(BASE + '/leads');
    await until(() => pad.$(row('L1')), 15000);
    check('LT-12: …for the admin too', await pad.$eval(sel('L5'), e => e.disabled));
    /* LT-13: bulk */
    await setOwner('L1', 'A'); await setOwner('L2', 'B'); await setOwner('L3', null);
    await openBook(pa);
    for (const k of ['L1', 'L2', 'L3']) await pa.check(row(k) + ' [data-pick]');
    await pa.click('#lbSelOwner');
    await until(() => pa.$('.lbpop [data-bown="' + id('C') + '"]'));
    await pa.click('.lbpop [data-bown="' + id('C') + '"]');
    await until(() => pa.$('.lbxfer'));
    check('LT-13: "Transfer 3 leads to QA Counsellor C?"', /Transfer 3 leads to QA Counsellor C\?/.test(await text(pa, '.lbpop')));
    await pa.click('.lbxfer [type=submit]');
    await until(async () => (await ownerOf('L1')) === id('C'));
    await until(async () => /transferred/.test(await text(pa, '#lbToast')));
    const t13 = await text(pa, '#lbToast');
    check('LT-13: L-1 and L-3 to C; B’s L-2 skipped; toast "2 transferred to QA Counsellor C · 1 skipped: not yours"', (await ownerOf('L1')) === id('C') && (await ownerOf('L3')) === id('C') && (await ownerOf('L2')) === id('B') && /2 transferred to QA Counsellor C · 1 skipped: not yours/.test(t13), t13);
    r = await req('A', 'PUT', '/api/staff/leads/owner', { ids: [L.L2], owner: id('A') });
    check('LT-13: bulk with only other people’s leads → 403', r.status === 403);
    al = (await req('C', 'GET', '/api/staff/alerts')).body;
    check('4: the bulk gives C ONE notification, "QA Counsellor A gave you 2 leads"', (al.alerts || []).filter(a => /QA Counsellor A gave you/.test(a.title)).length === 1 && /QA Counsellor A gave you 2 leads/.test(JSON.stringify(al)), JSON.stringify(al).slice(0, 300));
    /* a lead moved on before its new owner opened it no longer counts */
    await req('ad', 'PUT', '/api/staff/lead/' + L.L3 + '/owner', { owner: id('B') });
    al = (await req('C', 'GET', '/api/staff/alerts')).body;
    check('review: once the admin moves L-3 on, C’s notification names the one lead left', /QA Counsellor A gave you QA Lead One/.test(JSON.stringify(al)) && !/gave you 2 leads/.test(JSON.stringify(al)), JSON.stringify(al).slice(0, 300));
    /* bulk from a stale screen: a lead changed since is skipped, not overwritten */
    {
      const before = (await leadAs('ad', 'L7')).lead.v;
      await req('ad', 'PUT', '/api/staff/lead/' + L.L7 + '/owner', { owner: id('B') });
      r = await req('ad', 'PUT', '/api/staff/leads/owner', { ids: [L.L7], owner: id('A'), v: { [L.L7]: before } });
      check('review: bulk with a stale version skips the lead ("changed since")', r.status === 422 && r.body.skipped[0].why === 'changed since' && (await ownerOf('L7')) === id('B'), JSON.stringify(r.body));
      await req('ad', 'PUT', '/api/staff/lead/' + L.L7 + '/owner', { owner: id('C') });
      r = await req('ad', 'PUT', '/api/staff/leads/owner', { ids: [999999], owner: id('A') });
      check('review: bulk with nothing left to change says "Nothing to change."', r.status === 422 && r.body.error === 'Nothing to change.', JSON.stringify(r.body));
    }
    /* LT-14 */
    await setOwner('L1', 'A');
    await openBook(pa);
    await pa.selectOption(sel('L1'), '');
    await until(() => pa.$('.lbxfer'));
    const p14 = await text(pa, '.lbpop');
    check('LT-14: "Unassign QA Lead One?"', /Unassign QA Lead One\?/.test(p14) && !(await pa.$('.lbxfer textarea')), p14);
    await pa.click('.lbxfer [type=submit]');
    await until(async () => (await ownerOf('L1')) === null);
    const un = (await req('A', 'GET', '/api/staff/leadbook?count=unassigned')).body;
    check('LT-14: L-1 shows Assign… and counts under Unassigned', (await pa.$eval(sel('L1'), e => e.options[e.selectedIndex].text)) === 'Assign…' && un.leads.some(l => l.id === L.L1));
    /* LT-15: two tabs */
    await setOwner('L1', 'A');
    const lines0 = (await leadAs('ad', 'L1')).entries.filter(x => /^Transferred from /.test(x.text)).length;
    const t1 = await pageFor('A'), t2 = await pageFor('A');
    await openBook(t1); await openBook(t2);
    await t1.selectOption(sel('L1'), String(id('B'))); await until(() => t1.$('.lbxfer')); await t1.click('.lbxfer [type=submit]');
    await until(async () => (await ownerOf('L1')) === id('B'));
    await t2.selectOption(sel('L1'), String(id('C'))); await until(() => t2.$('.lbxfer')); await t2.click('.lbxfer [type=submit]');
    await until(async () => /just updated|refresh/i.test(await text(t2, '#lbToast')), 8000);
    const t15 = await text(t2, '#lbToast');
    h = await leadAs('ad', 'L1');
    check('LT-15: tab 2 gets the conflict message and refreshes; one transfer, no double entry', /just updated by .* refresh/i.test(t15) && (await ownerOf('L1')) === id('B')
      && h.entries.filter(x => /^Transferred from /.test(x.text)).length === lines0 + 1, t15);
    await until(async () => (await t2.$eval(sel('L1'), e => e.value)) === String(id('B')), 6000);
    check('LT-15: tab 2 now shows B', (await t2.$eval(sel('L1'), e => e.value)) === String(id('B')));
    await t1.context().close(); await t2.context().close();
    /* LT-16 */
    await setOwner('L1', 'A');
    await openBook(pa);
    await pa.selectOption(sel('L1'), String(id('C'))); await until(() => pa.$('.lbxfer textarea'));
    await pa.fill('.lbxfer textarea', '<b>x</b> and <img src=x onerror=alert(1)>');
    await pa.click('.lbxfer [type=submit]');
    await until(async () => (await ownerOf('L1')) === id('C'));
    await pa.click(row('L1') + ' .lbcm .txt');
    await until(() => pa.$('#lbPanel.open .lbtl'), 10000);
    await sleep(500);
    const tl = await text(pa, '#lbPanel .lbtl');
    const imgs = await pa.$$eval('#lbPanel .lbtl img, #lbPanel .lbtl b', x => x.length);
    check('LT-16: the note shows as plain text in the comment and History; no pop-up', /Handover: <b>x<\/b> and <img src=x onerror=alert\(1\)>/.test(tl) && imgs === 0 && !errors.some(e => /dialog/.test(e)), tl.slice(0, 300));
    /* the lead view's own owner box */
    const pnl = await pa.$eval('#lbPanel [data-owner]', e => [e.disabled, e.title]).catch(() => null);
    check('2: the lead view has the owner box (disabled for A now: C’s lead)', pnl && pnl[0] === true && /Only QA Counsellor C or an admin/.test(pnl[1]), JSON.stringify(pnl));
    await pa.keyboard.press('Escape');
    /* transfer from the lead view */
    const pcc = await pageFor('C');
    await openBook(pcc);
    await pcc.click(row('L1') + ' .lbcm .txt');
    await until(() => pcc.$('#lbPanel.open [data-owner]:not([disabled])'), 10000);
    await pcc.selectOption('#lbPanel [data-owner]', String(id('A')));
    await until(() => pcc.$('.lbxfer'));
    check('2: from the lead view — "Transfer QA Lead One to QA Counsellor A?"', /Transfer QA Lead One to QA Counsellor A\?/.test(await text(pcc, '.lbpop')));
    await pcc.click('.lbxfer [type=submit]');
    await until(async () => (await ownerOf('L1')) === id('A'));
    check('2: done from the lead view', (await ownerOf('L1')) === id('A'));
    /* LT-17 */
    r = await req('C', 'PUT', '/api/staff/lead/' + L.L7 + '/stage', { to: 'contacted', v: (await leadAs('C', 'L7')).lead.v });
    check('LT-17: stage changes on other leads work as before', r.status === 200 || r.status === 400, r.status + ' ' + r.body.error);
    r = await req('C', 'POST', '/api/staff/lead/' + L.L7 + '/contact', { how: 'call', outcome: 'spoke', next: { date: istDay(2) } });
    check('LT-17: Log contact works as before', r.status === 200, r.status + ' ' + r.body.error);
    r = await req('B', 'POST', '/api/staff/lead/' + L.L7 + '/comments', { text: 'A comment from B' });
    check('LT-17: comments work as before', r.status === 200);
    bk = (await req('C', 'GET', '/api/staff/leadbook?owner=none')).body;
    check('LT-17: the Unassigned filter works', bk.leads.every(l => !l.ownerId));

    /* LT-18: the admin moves 5 of B's leads to C — one notification */
    {
      const d = D();
      const ins = d.prepare(`INSERT INTO enquiries (name, phone, email, destination, consent, source_page, referrer, created_at, note, source, status, owner_id, next_at, next_what, updated_at)
        VALUES (?, ?, ?, '', 'yes', '', '', ?, 'Masters', 'website', 'contacted', ?, ?, 'Call back', ?)`);
      const at = new Date().toISOString();
      for (let i = 1; i <= 5; i++) ins.run('QA Bulk ' + i, '+91700020000' + i, 'bulk' + i + S + '@example.com', at, id('B'), istDay(0), at);
      L.bulk = d.prepare("SELECT id FROM enquiries WHERE name LIKE 'QA Bulk %' ORDER BY id").all().map(x => Number(x.id));
      d.close();
    }
    const dueB0 = (await req('B', 'GET', '/api/staff/leadbook/phone')).body.due.length;
    const al0 = (await req('C', 'GET', '/api/staff/alerts')).body;
    const gave0 = (al0.alerts || []).filter(a => /gave you/.test(a.title)).length;
    await pad.goto(BASE + '/leads');
    await until(() => pad.$('#lbRows tr[data-row="' + L.bulk[4] + '"]'), 15000);
    for (const lid of L.bulk) await pad.check('#lbRows tr[data-row="' + lid + '"] [data-pick]');
    await pad.click('#lbSelOwner');
    await until(() => pad.$('.lbpop [data-bown="' + id('C') + '"]'));
    await pad.click('.lbpop [data-bown="' + id('C') + '"]');
    await until(() => pad.$('.lbxfer'));
    await pad.click('.lbxfer [type=submit]');
    await until(async () => /5 transferred to QA Counsellor C/.test(await text(pad, '#lbToast')), 8000);
    const owners = await Promise.all(L.bulk.map(async lid => (await req('ad', 'GET', '/api/staff/lead/' + lid + '/history?peek=1')).body.lead.ownerId));
    const dueB1 = (await req('B', 'GET', '/api/staff/leadbook/phone')).body.due.length;
    check('LT-18: all 5 move to C; B’s Follow-ups due drop by 5', owners.every(o => o === id('C')) && dueB0 - dueB1 === 5, owners.join(',') + ' ' + dueB0 + '→' + dueB1);
    al = (await req('C', 'GET', '/api/staff/alerts')).body;
    const flat = (al.alerts || []).filter(a => /gave you/.test(a.title));
    const bulkA = flat.find(a => /^Glovels Admin gave you 5 leads$/.test(a.title));
    check('LT-18: C gets exactly ONE new notification, "<admin> gave you 5 leads"', flat.length === gave0 + 1 && !!bulkA, JSON.stringify(flat.map(a => a.title)));
    /* it opens Leads filtered to those 5 */
    const pcl = await pageFor('C');
    await pcl.goto(BASE + (bulkA ? bulkA.subject.href : '/leads'));
    await until(async () => (await pcl.$$('#lbRows tr[data-row]')).length === 5, 12000);
    const shownIds = await pcl.$$eval('#lbRows tr[data-row]', xs => xs.map(x => Number(x.dataset.row)).sort((a, b) => a - b));
    check('LT-18: it opens Leads showing those 5 leads ("Showing the 5 leads given to you")', JSON.stringify(shownIds) === JSON.stringify(L.bulk.slice().sort((a, b) => a - b)) && /Showing the 5 leads given to you/.test(await text(pcl, '#lbShow')), JSON.stringify(shownIds));
    al = (await req('C', 'GET', '/api/staff/alerts')).body;
    check('LT-18: once opened, the notification is gone', !JSON.stringify(al).includes('gave you 5 leads'));
    await pcl.click('#lbShow [data-clearall]');
    await until(async () => (await pcl.$$('#lbRows tr[data-row]')).length > 5, 8000);
    check('LT-18: "Show all leads" goes back to the whole book', (await pcl.$$('#lbRows tr[data-row]')).length > 5 && !/ids=/.test(pcl.url()));
    await pcl.context().close();
    /* LT-19: a single transfer names the lead */
    await setOwner('L6', 'A');
    r = await req('A', 'PUT', '/api/staff/lead/' + L.L6 + '/owner', { owner: id('C'), v: (await leadAs('A', 'L6')).lead.v });
    al = (await req('C', 'GET', '/api/staff/alerts')).body;
    check('LT-19: a single transfer gives C one notification naming the lead, "QA Counsellor A gave you QA Lead Six"', r.status === 200 && (al.alerts || []).filter(a => a.title === 'QA Counsellor A gave you QA Lead Six').length === 1, JSON.stringify(al).slice(0, 300));

    /* ---------------------------------------------------- on a phone */
    for (const [dn, dev] of [['Galaxy S8', devices['Galaxy S8']], ['iPhone 13', devices['iPhone 13']]]) {
      const pp = await pageFor('A', dev);
      await pp.goto(BASE + '/leads');
      await sleep(2500);
      /* the phone list, or the book on a wide phone: open the lead and transfer from its view */
      const opened = await until(async () => {
        const t = await pp.$('[data-open="' + L.L1 + '"]');
        if (t) { await t.click(); return true; }
        return false;
      }, 8000);
      if (!opened) { await pp.evaluate(n => { const x = document.querySelector('[data-open="' + n + '"]'); if (x) x.click(); }, L.L1); }
      await until(() => pp.$('#lbPanel.open [data-owner]:not([disabled])'), 10000);
      await pp.selectOption('#lbPanel [data-owner]', String(id('B')));
      await until(() => pp.$('.lbxfer'));
      await sleep(300);
      const m = await pp.evaluate(() => {
        const x = document.querySelector('.lbpop'); const b = x.getBoundingClientRect(); const vw = Math.min(innerWidth, screen.width);
        const small = [...x.querySelectorAll('textarea,input,select')].filter(e => parseFloat(getComputedStyle(e).fontSize) < 16).length;
        const focusField = document.activeElement && /TEXTAREA|INPUT/.test(document.activeElement.tagName);
        return { l: b.left, r: b.right, t: b.top, bt: b.bottom, vw, vh: innerHeight, small, focusField, sw: document.documentElement.scrollWidth };
      });
      check(dn + ': the transfer popover fits the phone (' + JSON.stringify(m) + ')', m.l >= 0 && m.r <= m.vw + 1 && m.t >= 0 && m.bt <= m.vh + 1 && m.sw <= m.vw + 1);
      check(dn + ': its note box is 16px (no zoom) and does not take the keyboard by itself', m.small === 0 && !m.focusField, JSON.stringify(m));
      if (process.env.SHOTS) await pp.screenshot({ path: process.env.SHOTS + '/lt-phone-' + dn.replace(/\s/g, '') + '.png' });
      await pp.click('.lbxfer [data-x]');
      await pp.context().close();
    }

    check('no page errors on any screen', errors.length === 0, errors.join(' | '));
  } catch (e) {
    check('crashed', false, e.stack);
  } finally {
    if (browser) await browser.close();
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  for (const b of bad) console.log('FAIL ' + b);
  console.log(ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
