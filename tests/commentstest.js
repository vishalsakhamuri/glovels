/**
 * Patch 343: Comments on a student — staff only (owner's spec "Students
 * list — Stage, Status & Comments", the Comments part; test ids CM-xx, PM-02,
 * PM-10 from the testing requirements).
 *
 *   node tests/commentstest.js
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = '/home/claude/glovels/build';
const PORT = 8343;
const BASE = 'http://localhost:' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + note : ''));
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
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(150); } return false; };

(async () => {
  const dir = '/tmp/db-comments-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off' }) });
  let browser = null;
  try {
    for (let i = 0; i < 50; i++) { await sleep(400); if ((await call('/api/health')).status === 200) break; }
    const admin = await login('admin@glovels.com'), kavya = await login('kavya@glovels.com');
    const A = { headers: { Cookie: admin } }, K = { headers: { Cookie: kavya } };
    const kavyaId = (await call('/api/staff/students/board', A)).body.counsellors.find(c => /Kavya/.test(c.name)).id;

    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const S = Date.now().toString(36), made = {};
    for (const who of ['Ravi Other', 'Mina QA', 'Nora QA', 'Agency Owner']) {
      const ctx = await browser.newContext();
      const email = who.split(' ')[0].toLowerCase() + S + '@example.com';
      await ctx.request.post(BASE + '/api/auth/signup', { data: { name: who, email, phone: '98768' + String(Object.keys(made).length).padStart(5, '0'), password: 'pw-' + S + '-pw1', terms: true } });
      const me = await (await ctx.request.get(BASE + '/api/auth/me')).json();
      made[who] = { id: (me.user || me).id, email };
      await ctx.close();
    }
    const id = w => made[w].id;
    const dbx = new DatabaseSync(path.join(dir, 'glovels.db'));
    dbx.prepare("UPDATE students SET role = 'counsellor', name = 'Ravi Other' WHERE id = ?").run(id('Ravi Other'));
    dbx.prepare("UPDATE students SET role = 'partner', name = 'Agency " + S + "' WHERE id = ?").run(id('Agency Owner'));
    dbx.prepare('UPDATE students SET counsellor_id = ? WHERE id IN (?, ?)').run(kavyaId, id('Mina QA'), id('Nora QA'));
    dbx.prepare('UPDATE students SET partner_id = ? WHERE id = ?').run(id('Agency Owner'), id('Mina QA'));
    dbx.close();
    const ravi = await login(made['Ravi Other'].email, 'pw-' + S + '-pw1');
    const mina = await login(made['Mina QA'].email, 'pw-' + S + '-pw1');
    const agency = await login(made['Agency Owner'].email, 'pw-' + S + '-pw1');
    const M = '/api/staff/student/' + id('Mina QA') + '/comments';

    /* ------------------------------------------------------------ API */
    check('a new student has no comments', (await call(M, A)).body.comments.length === 0);
    check('empty is refused', (await call(M, { method: 'POST', headers: { Cookie: admin }, body: { text: '   ' } })).status === 422);
    check('no text field is refused', (await call(M, { method: 'POST', headers: { Cookie: admin }, body: { body: 'x' } })).status === 422);
    const long = 'x'.repeat(2001);
    const r2001 = await call(M, { method: 'POST', headers: { Cookie: admin }, body: { text: long } });
    check('CM-13: 2,001 characters refused with a clear message', r2001.status === 422 && /2,000/.test(r2001.body.error), r2001.body.error);
    const r2000 = await call(M, { method: 'POST', headers: { Cookie: admin }, body: { text: 'y'.repeat(2000) } });
    check('CM-13: 2,000 characters accepted', r2000.status === 200);
    await call(M + '/' + r2000.body.comment.id, { method: 'DELETE', headers: { Cookie: admin } });
    const xss = '<img src=x onerror=window.__x=1>\nsecond line\nthird line';
    const c1 = await call(M, { method: 'POST', headers: { Cookie: admin }, body: { text: xss } });
    check('admin posts a comment; stored as typed', c1.status === 200 && c1.body.comment.text === xss && c1.body.summary.count === 1, JSON.stringify(c1.body).slice(0, 160));
    const c2 = await call(M, { method: 'POST', headers: { Cookie: kavya }, body: { text: 'Called her today. @Glovels Admin please check the fee.' } });
    check('the counsellor posts; @Glovels Admin is a mention', c2.status === 200 && c2.body.mentioned.length === 1 && /Admin/.test(c2.body.mentioned[0]), JSON.stringify(c2.body.mentioned));
    check('PM-02: a counsellor who cannot open the file cannot comment', (await call(M, { method: 'POST', headers: { Cookie: ravi }, body: { text: 'hi' } })).status === 403);
    check('… nor read', (await call(M, { headers: { Cookie: ravi } })).status === 403);
    check('the student cannot read or write comments', (await call(M, { headers: { Cookie: mina } })).status >= 401 && (await call(M, { method: 'POST', headers: { Cookie: mina }, body: { text: 'x' } })).status >= 401);
    check('the partner agency cannot either', (await call(M, { headers: { Cookie: agency } })).status >= 401);
    check('logged out: refused', (await call(M)).status === 401);
    const list = (await call(M + '?peek=1', A)).body;
    check('newest first', list.comments.length === 2 && list.comments[0].id === c2.body.comment.id);
    check('the people list holds who can open the file (for @)', list.people.some(p => p.id === kavyaId) && !list.people.some(p => p.id === id('Ravi Other')), list.people.map(p => p.name).join(','));
    /* mention in the bell */
    const bellA = (await call('/api/staff/alerts', A)).body;
    check('CM-10: the mentioned admin sees it in the bell', (bellA.alerts || []).some(a => a.kind === 'mention' && /Kavya.*mentioned you on Mina QA/.test(a.title)), JSON.stringify((bellA.alerts || []).filter(a => a.kind === 'mention')).slice(0, 200));
    check('nobody else gets that mention', !((await call('/api/staff/alerts', K)).body.alerts || []).some(a => a.kind === 'mention'));
    await call(M + '?peek=1', A);
    check('peeking (the list’s Add box) does not clear the mention', ((await call('/api/staff/alerts', A)).body.alerts || []).some(a => a.kind === 'mention'));
    await call(M, A);
    check('opening the Comments clears it', !((await call('/api/staff/alerts', A)).body.alerts || []).some(a => a.kind === 'mention'));
    /* delete */
    check('PM-10: a counsellor cannot delete the admin’s comment', (await call(M + '/' + c1.body.comment.id, { method: 'DELETE', headers: { Cookie: kavya } })).status === 403);
    const del = await call(M + '/' + c2.body.comment.id, { method: 'DELETE', headers: { Cookie: kavya } });
    check('CM-11: the author deletes their own', del.status === 200 && del.body.summary.count === 1);
    check('a deleted comment is gone from the list', (await call(M, A)).body.comments.length === 1);
    check('only the author can bring it back', (await call(M + '/' + c2.body.comment.id + '/restore', { method: 'POST', headers: { Cookie: admin } })).status === 403);
    const back = await call(M + '/' + c2.body.comment.id + '/restore', { method: 'POST', headers: { Cookie: kavya } });
    check('CM-11: Undo restores it in the same place', back.status === 200 && (await call(M, A)).body.comments[0].id === c2.body.comment.id);
    /* the board */
    const brd = (await call('/api/staff/students/board', A)).body.students.find(r => r.id === id('Mina QA'));
    check('the board carries the count and the latest comment', brd.commentCount === 2 && brd.latestComment && /Kavya/.test(brd.latestComment.by) && /Called her/.test(brd.latestComment.text), JSON.stringify(brd.latestComment));
    const brdN = (await call('/api/staff/students/board', A)).body.students.find(r => r.id === id('Nora QA'));
    check('no comments: count 0, latest null', brdN.commentCount === 0 && brdN.latestComment === null);
    /* never to students or partners */
    for (const p of ['/api/auth/me', '/api/state', '/api/chat', '/api/orders']) {
      const r = await call(p, { headers: { Cookie: mina } });
      check('the student never receives comment text (' + p + ')', !/Called her today|onerror=window/.test(r.raw || ''), String(r.status));
    }
    for (const p of ['/api/partner/students', '/api/partner/me']) {
      const r = await call(p, { headers: { Cookie: agency } });
      check('the partner never receives comment text (' + p + ')', !/Called her today|onerror=window|commentCount|latestComment/.test(r.raw || ''), String(r.status));
    }
    /* no stage/activity side-effects */
    const actBefore = (await call('/api/staff/student/' + id('Mina QA'), A)).body.activity || [];
    await call(M, { method: 'POST', headers: { Cookie: admin }, body: { text: 'side-effect check' } });
    const after = (await call('/api/staff/student/' + id('Mina QA'), A)).body;
    check('CM-15: posting writes nothing to Activity', (after.activity || []).length === actBefore.length);

    /* ------------------------------------------------------------ list UI */
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    await ctx.addCookies([{ name: admin.split('=')[0], value: admin.split('=').slice(1).join('='), url: BASE }]);
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e && e.message || e)));
    page.on('dialog', d => d.accept());
    await page.goto(BASE + '/ops#students', { waitUntil: 'domcontentloaded' });
    await until(async () => await page.$('#stuRows tr[data-stu="' + id('Mina QA') + '"] td.cmt'));
    const heads = await page.$$eval('#stuHead th', t => t.map(x => x.textContent.trim()));
    check('a Comments column, after Status · next step (patch 355)', heads.indexOf('Comments') === heads.indexOf('Status · next step') + 1 && !heads.some(h => /Latest from the counsellor/.test(h)), heads.join('|'));
    const minaCell = await page.textContent('#stuRows tr[data-stu="' + id('Mina QA') + '"] td.cmt');
    /* Patch 349: no count and no "View all" (owner, 8 Dec). */
    check('CM-01: with comments — latest author and date, text, + Add (no count, no View all)', /Glovels Admin/.test(minaCell) && /today/.test(minaCell) && /side-effect check/.test(minaCell) && /\+ Add comment/.test(minaCell) && !/View all/.test(minaCell), minaCell.replace(/\s+/g, ' '));
    const noraCell = await page.textContent('#stuRows tr[data-stu="' + id('Nora QA') + '"] td.cmt');
    check('CM-01: without — "No comments" and + Add comment', /No comments/.test(noraCell) && /\+ Add comment/.test(noraCell));
    check('the comment text is shown as text, never run', await page.evaluate(() => window.__x === undefined));
    await page.evaluate(() => window.scrollTo(0, 120));
    const y0 = await page.evaluate(() => window.scrollY);
    await page.fill('#stuQ', 'QA'); await sleep(200);
    await page.click('#stuRows tr[data-stu="' + id('Nora QA') + '"] [data-cadd]');
    await until(async () => await page.$('.cmtpop'));
    check('CM-02: a small box opens — title, Staff only, cursor in the box, panel not opened', /Comment on Nora QA/.test(await page.textContent('.cmtpop h4')) && /Staff only/.test(await page.textContent('.cmtpop')) && await page.evaluate(() => document.activeElement && document.activeElement.closest('.cmtpop') && document.activeElement.tagName === 'TEXTAREA') && /ops(\.html)?#students/.test(page.url()));
    await page.click('.cmtpop .cp-go'); await sleep(200);
    check('CM-05: Post with nothing typed — nothing posted, box stays open', !!(await page.$('.cmtpop')) && /Write something/.test(await page.textContent('.cmtpop .cp-err')));
    await page.keyboard.type('Waiting on her passport');
    await page.keyboard.press('Escape'); await sleep(150);
    check('CM-06: Esc closes without saving', !(await page.$('.cmtpop')) && (await call('/api/staff/student/' + id('Nora QA') + '/comments', A)).body.comments.length === 0);
    await page.click('#stuRows tr[data-stu="' + id('Nora QA') + '"] [data-cadd]');
    await until(async () => await page.$('.cmtpop'));
    await page.keyboard.type('Typed then clicked away');
    await page.mouse.click(5, 5); await sleep(150);
    check('CM-06: a click outside closes without saving', !(await page.$('.cmtpop')) && (await call('/api/staff/student/' + id('Nora QA') + '/comments', A)).body.comments.length === 0);
    await page.click('#stuRows tr[data-stu="' + id('Nora QA') + '"] [data-cadd]');
    await until(async () => await page.$('.cmtpop'));
    await page.keyboard.type('First line');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('second line @Kav');
    await until(async () => await page.$('.mentlist li'));
    check('CM-10: typing @ shows the names of who can open the file', /Kavya/.test(await page.textContent('.mentlist')));
    await page.keyboard.press('Enter');
    const val = await page.inputValue('.cmtpop textarea');
    check('… and picking one writes the full name', /@Kavya Menon $/.test(val), JSON.stringify(val));
    await page.click('.cmtpop .cp-go');
    await until(async () => /posted/.test(await page.textContent('#stuToastMsg')));
    const msg = await page.textContent('#stuToastMsg');
    check('CM-03: posted — message names the student and who was notified, with Undo', /Comment posted on Nora QA · staff only/.test(msg) && /Kavya Menon notified/.test(msg) && await page.isVisible('#stuToastUndo'), msg);
    const nc = await page.textContent('#stuRows tr[data-stu="' + id('Nora QA') + '"] td.cmt');
    check('CM-03: the cell updates at once (today, the text; no count since patch 349)', /today/.test(nc) && /First line/.test(nc), nc.replace(/\s+/g, ' '));
    check('CM-03: the list keeps its filter', await page.inputValue('#stuQ') === 'QA');
    check('CM-03: …and its scroll position', Math.abs((await page.evaluate(() => window.scrollY)) - y0) < 40, String(await page.evaluate(() => window.scrollY)));
    await page.click('#stuToastUndo');
    await until(async () => /No comments/.test(await page.textContent('#stuRows tr[data-stu="' + id('Nora QA') + '"] td.cmt')));
    check('CM-07: Undo removes it; count back', /No comments/.test(await page.textContent('#stuRows tr[data-stu="' + id('Nora QA') + '"] td.cmt')) && (await call('/api/staff/student/' + id('Nora QA') + '/comments', A)).body.comments.length === 0);
    await page.click('#stuRows tr[data-stu="' + id('Nora QA') + '"] [data-cadd]');
    await until(async () => await page.$('.cmtpop'));
    await page.keyboard.type('Posted with the keyboard');
    await page.keyboard.press('Control+Enter');
    await until(async () => /Posted with the keyboard/.test(await page.textContent('#stuRows tr[data-stu="' + id('Nora QA') + '"] td.cmt')));
    check('CM-04: Ctrl + Enter posts', /Posted with the keyboard/.test(await page.textContent('#stuRows tr[data-stu="' + id('Nora QA') + '"] td.cmt')));
    await page.screenshot({ path: '/tmp/comments-list.png' });
    /* The comment itself → the side panel's thread (patch 355; was the file page) */
    await page.click('#stuRows tr[data-stu="' + id('Mina QA') + '"] .cmt-txt');
    await until(async () => (await page.$$('#stuPanel .spcl li')).length === 3);
    check('CM-08: the comment opens the panel’s thread, newest first', /side-effect check/.test(await page.textContent('#stuPanel .spcl li:first-child')) && (await page.$$('#stuPanel .spcl li')).length === 3);
    check('CM-08: the cursor is in the box', await until(async () => await page.evaluate(() => document.activeElement && document.activeElement.id === 'spAdd'), 3000));
    await page.keyboard.press('Escape'); await sleep(300);
    /* Patch 347: the file page's Comments tab carries no badge (spec, section 5). */
    await page.goto(BASE + '/counsellor?student=' + id('Mina QA') + '&tab=comments', { waitUntil: 'domcontentloaded' });
    await until(async () => await page.$('#cmList .cm-item'));
    check('the Comments tab carries no badge', !(await page.$('#sfDeck .tab[data-t="comments"] .sf-badge')));
    const multi = await page.$$eval('#cmList .cm-text', t => t.map(x => x.innerText));
    check('CM-14: line breaks kept in the file', multi.some(t => /onerror=window.__x=1>\nsecond line\nthird line/.test(t)), JSON.stringify(multi).slice(0, 200));
    check('the typed HTML is shown, never run', await page.evaluate(() => window.__x === undefined) && /<img src=x/.test(multi.join('')));
    check('CM-12: no Delete on somebody else’s comment', (await page.$$('#cmList .cm-item[data-cmid="' + c2.body.comment.id + '"] [data-cmdel]')).length === 0);
    check('… Delete on your own', (await page.$$('#cmList .cm-item[data-cmid="' + c1.body.comment.id + '"] [data-cmdel]')).length === 1);
    await page.fill('#cmText', 'From the file @Kavya Menon');
    await page.click('#cmPost');
    await until(async () => /From the file/.test(await page.textContent('#cmList .cm-item:first-child')));
    check('CM-09: post from the file — at the top, count updates', /From the file/.test(await page.textContent('#cmList .cm-item:first-child')) && (await page.$$('#cmList .cm-item')).length === 4);
    check('the @name is highlighted', /Kavya Menon/.test(await page.textContent('#cmList .cm-item:first-child .cm-at')));
    await page.click('#cmList .cm-item:first-child [data-cmdel]');
    await until(async () => await page.isVisible('#cmUndo'));
    check('CM-11: Delete removes it at once, with Undo', (await page.$$('#cmList .cm-item')).length === 3 && await page.isVisible('#cmUndoBtn'));
    await page.click('#cmUndoBtn');
    await until(async () => (await page.$$('#cmList .cm-item')).length === 4);
    check('CM-11: Undo puts it back in the same place', /From the file/.test(await page.textContent('#cmList .cm-item:first-child')));
    await page.screenshot({ path: '/tmp/comments-file.png' });

    /* the counsellor's view */
    const kc = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    await kc.addCookies([{ name: kavya.split('=')[0], value: kavya.split('=').slice(1).join('='), url: BASE }]);
    const kp = await kc.newPage();
    kp.on('pageerror', e => errs.push('kavya: ' + String(e && e.message || e)));
    await kp.goto(BASE + '/ops#students', { waitUntil: 'domcontentloaded' });
    await until(async () => await kp.$('#stuRows tr[data-stu="' + id('Mina QA') + '"] td.cmt'));
    check('a counsellor sees Comments on their students and can add', /\+ Add comment/.test(await kp.textContent('#stuRows tr[data-stu="' + id('Mina QA') + '"] td.cmt')));

    /* phone */
    const ph = await ctx.newPage();
    await ph.setViewportSize({ width: 390, height: 844 });
    ph.on('pageerror', e => errs.push('390: ' + String(e && e.message || e)));
    await ph.goto(BASE + '/ops#students', { waitUntil: 'domcontentloaded' });
    await until(async () => await ph.$('#stuRows tr[data-stu="' + id('Nora QA') + '"] [data-cadd]'));
    await ph.click('#stuRows tr[data-stu="' + id('Nora QA') + '"] [data-cadd]');
    await until(async () => await ph.$('.cmtpop'));
    check('phone: the Add box fits the screen', await ph.evaluate(() => { const r = document.querySelector('.cmtpop').getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth + 1; }));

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
