/**
 * Patch 352: WEBSITE CHAT PAGE (/chat) — SHOW WEBSITE CHATS ONLY
 * (owner's change request and test cases WC-01…WC-25, 10 Dec).
 *
 *   W-1 a chat with no name or number; W-2 a chat that left a name and
 *   number; W-3 a chat waiting for a reply, started today; L-1 a lead logged
 *   by staff (WhatsApp); L-2 logged by staff (Instagram); L-3 a website form.
 *
 *   CHROME=/usr/bin/google-chrome node tests/websitechatonlytest.js
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = '/home/claude/glovels/build';
const PORT = 8352;
const BASE = 'http://localhost:' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + note : ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = x => JSON.stringify(x);
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };

const jar = {}, ips = {}; let ipn = 1;
async function req(who, method, p, body) {
  ips[who] = ips[who] || ('10.152.' + (ipn++) + '.9');
  const h = { 'content-type': 'application/json', 'x-forwarded-for': ips[who] };
  if (jar[who]) h.cookie = jar[who];
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (set.length) jar[who] = (jar[who] ? jar[who] + '; ' : '') + set.map(c => c.split(';')[0]).join('; ');
  let j = {}; try { j = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body: j };
}

(async () => {
  const dir = '/tmp/db-chatonly-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off', GUARD: 'off' }) });
  let browser = null;
  const D = () => new DatabaseSync(path.join(dir, 'glovels.db'));
  try {
    for (let i = 0; i < 90; i++) { await sleep(400); try { if ((await req('x', 'GET', '/api/health')).status === 200) break; } catch (e) { /* not up yet */ } }
    await req('a', 'POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    await req('A', 'POST', '/api/auth/login', { email: 'kavya@glovels.com', password: 'glovels123' });
    const S = String(Date.now()).slice(-6);
    const BOOK = async who => (await req(who || 'a', 'GET', '/api/staff/leadbook?q=')).body;
    const CH = async who => (await req(who || 'a', 'GET', '/api/staff/chats')).body;

    /* ---------------------------------------------------------- set-up */
    const L1 = (await req('a', 'POST', '/api/staff/leads', { name: 'Lone WhatsApp ' + S, phone: '97001' + S.slice(0, 5), source: 'whatsapp', note: 'Job visa related question' })).body.lead;
    const L2 = (await req('a', 'POST', '/api/staff/leads', { name: 'Insta Logged ' + S, phone: '97002' + S.slice(0, 5), source: 'instagram' })).body.lead;
    const f3 = await req('form', 'POST', '/api/enquiries', { name: 'Form Filler ' + S, phone: '+9197003' + S.slice(0, 5), email: 'form' + S + '@example.com', consent: 'yes', destination: 'Germany' });
    check('setup: two staff-logged leads and one website form', !!(L1 && L2) && f3.status === 200, J([!!L1, !!L2, f3.status, f3.body]));
    const w2 = await req('v2', 'POST', '/api/chat/start', { name: 'Chat Visitor ' + S, phone: '+9197004' + S.slice(0, 5), email: 'chat' + S + '@example.com', page: '/study-in-germany' });
    await req('v2', 'POST', '/api/chat/send', { body: 'Hello, I want to study in Germany' });
    const w3 = await req('v3', 'POST', '/api/chat/start', { name: 'Waiting Visitor ' + S, phone: '+9197005' + S.slice(0, 5), email: 'wait' + S + '@example.com', page: '/' });
    await req('v3', 'POST', '/api/chat/send', { body: 'Is anyone there?' });
    check('setup: two website chats started', w2.status === 200 && w3.status === 200, J([w2.status, w3.status]));
    /* W-1: a chat with no name or number yet (the chat box asks for both; an
       older one, or one whose details were never sent, is written directly). */
    let d = D();
    const now = new Date().toISOString();
    d.prepare("INSERT INTO chats (token, name, phone, email, page, status, created_at, last_at) VALUES (?, '', '', '', '/', 'open', ?, ?)").run('w1-' + S, now, now);
    const w1Id = Number(d.prepare('SELECT id FROM chats WHERE token = ?').get('w1-' + S).id);
    d.prepare("INSERT INTO chat_messages (chat_id, sender, body, created_at) VALUES (?, 'me', 'just looking', ?)").run(w1Id, now);
    const chatCountDb = d.prepare("SELECT COUNT(*) n FROM chats").get().n;
    d.close();
    const bookBefore = (await BOOK()).total;

    /* ---------------------------------------------------------- server */
    const ch = await CH();
    check('WC-03: "All chats" is the number of chats — not the Leads book', ch.counts.all === chatCountDb && ch.counts.all !== bookBefore, J({ all: ch.counts.all, db: chatCountDb, book: bookBefore }));
    check('WC-04: "Waiting for a reply" counts chats with an unanswered visitor message (W-3 included)', ch.counts.waiting === 3, J(ch.counts));
    check('WC-05: "Started today" — every chat started today', ch.started.length === 3 && ch.started.every(x => new Date(x).toDateString() === new Date().toDateString()));
    const names = ch.chats.map(c => c.name).join(' | ');
    check('WC-07/10: no staff-logged lead and no form enquiry among the chats', !/Lone WhatsApp|Insta Logged|Form Filler/.test(names), names);
    const cw2 = ch.chats.find(c => /Chat Visitor/.test(c.name));
    check('WC-11: W-2 is linked to its lead (GLV-E-…)', !!cw2 && !!cw2.leadId && /^GLV-E-\d+/.test(cw2.ref), J(cw2 && { r: cw2.ref, l: cw2.leadId }));
    const hist2 = (await req('a', 'GET', '/api/staff/lead/' + cw2.leadId + '/history')).body.lead;
    check('WC-12: the lead — source "Website chat", their name and number, and the link back', hist2.sourceLabel === 'Website chat' && /Chat Visitor/.test(hist2.name) && hist2.phone.includes(S.slice(0, 5)) && hist2.chatId === cw2.id && hist2.form === false, J({ s: hist2.sourceLabel, c: hist2.chatId, f: hist2.form }));
    const book1 = await BOOK();
    const chatLeads = book1.leads.filter(l => l.source === 'chat');
    check('WC-13: one lead per chat that left a name and number', chatLeads.length === 2, J(chatLeads.map(l => l.name)));
    await req('v2', 'POST', '/api/chat/send', { body: 'Second message' });
    await req('v2', 'POST', '/api/chat/send', { body: 'Third message' });
    check('WC-14: more messages in the same chat — no second lead', (await BOOK()).leads.filter(l => l.source === 'chat').length === 2);
    const cw1 = (await CH()).chats.find(c => c.id === w1Id);
    check('WC-15: W-1 (no name or number) — no lead link, no lead', !!cw1 && !cw1.leadId && !cw1.ref);
    const l1b = book1.leads.find(l => l.id === L1.id), l2b = book1.leads.find(l => l.id === L2.id), l3b = book1.leads.find(l => /Form Filler/.test(l.name));
    check('WC-09: L-1 and L-2 are in the Leads book, unchanged, with owner and source', !!l1b && !!l2b && l1b.source === 'whatsapp' && l2b.source === 'instagram' && !!l1b.owner, J([l1b && l1b.owner, l2b && l2b.source]));
    check('WC-17: no "Form" flag on L-1 and L-2', l1b && l2b && !l1b.form && !l2b.form);
    check('WC-18: L-3 (website form) carries "Form"', !!l3b && l3b.form === true);
    check('WC-23: the form enquiry is in the Leads book as before', !!l3b && l3b.source !== 'chat');

    /* WC-08: log another lead; nothing on the chat page changes */
    const before8 = await CH();
    const L8 = (await req('a', 'POST', '/api/staff/leads', { name: 'Logged Now ' + S, phone: '97006' + S.slice(0, 5), source: 'whatsapp' })).body.lead;
    const after8 = await CH();
    check('WC-08: a new staff-logged lead changes no count and does not appear', !!L8 && J(after8.counts) === J(before8.counts) && after8.started.length === before8.started.length && !after8.chats.some(c => /Logged Now/.test(c.name)));

    /* ---------------------------------------------------------- screens */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const ctxOf = async (who, w) => {
      const c = await browser.newContext({ viewport: { width: w || 1500, height: 950 } });
      await c.addCookies(jar[who].split('; ').map(kv => ({ name: kv.split('=')[0], value: kv.split('=').slice(1).join('='), url: BASE })));
      return c;
    };
    const errs = [];
    const txt = (p, sel) => p.$eval(sel, e => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
    const open = async (ctx, url) => {
      const p = await ctx.newPage(); p.on('pageerror', e => errs.push(e.message));
      await p.goto(BASE + (url || '/chat'), { waitUntil: 'domcontentloaded' });
      await until(async () => /\d/.test(await txt(p, '#kAll')), 10000);
      return p;
    };
    const ac = await ctxOf('a');
    let p = await open(ac);
    const body = await txt(p, 'main');
    check('WC-01: no "Enquiry forms" tab and no filter row', !/Enquiry forms/.test(body) && !(await p.$('.wc-chips')) && !(await p.$('.tab[data-t="enq"]')) && !(await p.$('#t-enq')));
    const kpis = await p.$$eval('.wc-kpi span', s => s.map(x => x.textContent.trim()));
    check('WC-02: three counts only — Waiting for a reply, Started today, All chats', J(kpis) === J(['Waiting for a reply', 'Started today', 'All chats']) && !/Enquiries in the book/.test(body), J(kpis));
    check('WC-03/04/05: the numbers on the page', await txt(p, '#kAll') === String(chatCountDb) && await txt(p, '#kOpen') === '3' && await txt(p, '#kToday') === '3', [await txt(p, '#kOpen'), await txt(p, '#kToday'), await txt(p, '#kAll')].join('/'));
    check('WC-19: no "Form" badge anywhere on the page', !/\bForm\b/.test(body));
    await p.click('#onlyOpen'); await sleep(200);
    const listTxt = await txt(p, '#chatList');
    check('WC-07/08/10: staff-logged leads and the form are not listed', !/Lone WhatsApp|Insta Logged|Logged Now|Form Filler/.test(listTxt) && /Chat Visitor/.test(listTxt), listTxt.slice(0, 200));
    for (const q of ['Lone WhatsApp', '97001' + S.slice(0, 5), 'Insta Logged', 'Form Filler']) {
      await p.fill('#wcSearch', q); await sleep(300);
      check('WC-07: search "' + q.replace(/\d{5}$/, '…') + '" finds nothing', !(await p.$('#chatList [data-chat]')));
    }
    await p.fill('#wcSearch', 'Chat Visitor'); await sleep(300);
    check('WC-21: search by a chat visitor’s name finds the chat', (await p.$$('#chatList [data-chat]')).length === 1);
    await p.fill('#wcSearch', ''); await sleep(300);
    /* WC-11/12: the link */
    await p.click('#chatList [data-chat="' + cw2.id + '"]');
    await until(async () => !!(await p.$('#chatPane .wc-lead')), 6000);
    const linkTxt = await txt(p, '#chatPane .wc-lead');
    check('WC-11: the chat shows "Linked to lead GLV-E-…"', linkTxt === 'Linked to lead ' + cw2.ref, linkTxt);
    check('WC-12: the link opens that lead in the Leads book', (await p.getAttribute('#chatPane .wc-lead', 'href')) === 'leads.html?lead=' + cw2.leadId);
    /* WC-15: W-1 */
    await p.click('#chatList [data-chat="' + w1Id + '"]');
    await until(async () => (await txt(p, '#chatThread')).includes('just looking'), 6000);
    check('WC-15: W-1 shows no lead link', !(await p.$('#chatPane .wc-lead')));
    /* WC-20: reply to W-3 */
    const cw3 = (await CH()).chats.find(c => /Waiting Visitor/.test(c.name));
    await p.click('#chatList [data-chat="' + cw3.id + '"]');
    await until(async () => /Waiting Visitor/.test(await txt(p, '#chatPane .who')) && !!(await p.$('#chatBox')), 8000);
    await p.fill('#chatBox', 'Yes, how can we help?');
    await p.press('#chatBox', 'Enter');
    await until(async () => (await txt(p, '#kOpen')) === '2', 12000);
    const vis = await req('v3', 'GET', '/api/chat');
    check('WC-20: the reply reaches the visitor; W-3 leaves Waiting, the count falls by one', await txt(p, '#kOpen') === '2' && J(vis.body).includes('how can we help'), await txt(p, '#kOpen') + ' ' + J((await CH()).counts) + ' ' + J(vis.body).slice(0, 300) + ' thread:' + (await txt(p, '#chatThread')).slice(-80));
    /* WC-06 */
    check('WC-06: "Open the Leads book" goes to the Leads page', (await p.getAttribute('a.wc-book-link', 'href')) === 'leads.html' && await txt(p, 'a.wc-book-link') === 'Open the Leads book');
    await p.close();

    /* the Leads page: the badge and the way back */
    p = await ac.newPage(); p.on('pageerror', e => errs.push(e.message));
    await p.goto(BASE + '/leads', { waitUntil: 'domcontentloaded' });
    await until(async () => /Form Filler/.test(await txt(p, 'body')), 10000);
    const rowOf = async n => p.$$eval('tr[data-row]', (rs, n) => { const r = rs.find(x => x.textContent.includes(n)); return r ? { t: r.textContent, form: !!r.querySelector('.lbform'), ft: (r.querySelector('.lbform') || {}).textContent || '' } : { t: '', form: false }; }, n);
    const r1 = await rowOf('Lone WhatsApp'), r2 = await rowOf('Insta Logged'), r3 = await rowOf('Form Filler'), rc = await rowOf('Chat Visitor');
    check('WC-17: Leads page — L-1 and L-2 have no "Form" badge', !!r1.t && !!r2.t && !r1.form && !r2.form);
    check('WC-18: Leads page — L-3 shows "Form"', r3.form && r3.ft === 'Form', r3.t.replace(/\s+/g, ' ').slice(0, 120));
    check('WC-12: Leads page — the chat lead says "Website chat", no "Form"', /Website chat/.test(rc.t) && !rc.form, rc.t.replace(/\s+/g, ' ').slice(0, 120));
    await p.goto(BASE + '/leads?lead=' + cw2.leadId, { waitUntil: 'domcontentloaded' });
    await until(async () => /Open the chat/.test(await txt(p, 'body')), 10000);
    const back = await p.$$eval('a', as => (as.find(a => a.textContent.trim() === 'Open the chat') || {}).getAttribute ? as.find(a => a.textContent.trim() === 'Open the chat').getAttribute('href') : '');
    check('WC-12: the lead links back to the chat', back === 'chat.html?chat=' + cw2.id, back);
    await p.goto(BASE + '/chat?chat=' + cw2.id, { waitUntil: 'domcontentloaded' });
    await until(async () => (await txt(p, '#chatThread')).includes('Germany'), 8000);
    check('WC-12: …and the chat opens from it', (await txt(p, '#chatThread')).includes('Germany') && /Linked to lead/.test(await txt(p, '#chatPane')));
    await p.goto(BASE + '/chat?chat=999999', { waitUntil: 'domcontentloaded' });
    await sleep(2500);
    check('a link to a chat that no longer exists says so and leaves the list usable', (await p.$$('#chatList [data-chat]')).length > 0 && !(await p.$('#chatPane .wc-lead')));
    await p.close();

    /* WC-24: Counsellor A */
    const kc = await ctxOf('A');
    p = await open(kc);
    const kb = await txt(p, 'main');
    check('WC-24: Counsellor A — the same layout, no leads listed', !/Enquiry forms|Enquiries in the book/.test(kb) && !(await p.$('.wc-chips')) && !/Lone WhatsApp|Form Filler/.test(kb) && (await p.$$('.wc-kpi')).length === 3);
    await p.close();
    /* WC-25: phone width */
    const ph = await ctxOf('a', 380);
    p = await open(ph);
    await sleep(800);
    const wide = await p.evaluate(() => [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > window.innerWidth + 1 && getComputedStyle(e).position !== 'fixed'; }).slice(0, 4).map(e => e.tagName + '.' + (e.className || '') + '#' + e.id + ' ' + Math.round(e.getBoundingClientRect().right)));
    check('WC-25: fits a phone without sideways scrolling', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), String(await p.evaluate(() => document.documentElement.scrollWidth)) + ' ' + J(wide));
    await p.close();

    /* WC-22: nothing removed or duplicated */
    const bookAfter = (await BOOK()).total;
    check('WC-22: the Leads book total is the start total plus the one lead logged in WC-08', bookAfter === bookBefore + 1, bookBefore + ' → ' + bookAfter);
    check('no script errors', !errs.length, errs.slice(0, 3).join(' | '));
  } catch (e) {
    bad.push('the test itself threw: ' + (e && e.stack || e));
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  ok.forEach(n => console.log('  ok   ' + n));
  bad.forEach(n => console.log('  FAIL ' + n));
  console.log('\nwebsitechatonlytest: ' + ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
