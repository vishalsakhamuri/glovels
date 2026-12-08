/**
 * Patch 349: the Comments column on the Students list (owner's change
 * request, 8 Dec): no count, no "View all", the comment opens the thread,
 * and the author edits their own comments (list and thread). Test ids CE-xx.
 *
 *   CHROME=/usr/bin/google-chrome node tests/commentedittest.js
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = '/home/claude/glovels/build';
const PORT = 8349;
const BASE = 'http://localhost:' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + note : ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = x => JSON.stringify(x);
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };

const jar = {}, ips = {}; let ipn = 1;
async function req(who, method, p, body) {
  ips[who] = ips[who] || ('10.149.' + (ipn++) + '.9');
  const h = { 'content-type': 'application/json', 'x-forwarded-for': ips[who] };
  if (jar[who]) h.cookie = jar[who];
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (set.length) jar[who] = set.map(c => c.split(';')[0]).join('; ');
  let j = {}; try { j = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body: j };
}

(async () => {
  const dir = '/tmp/db-commentedit-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off' }) });
  let browser = null;
  try {
    for (let i = 0; i < 90; i++) { await sleep(400); try { if ((await req('x', 'GET', '/api/health')).status === 200) break; } catch (e) { /* not up yet */ } }
    await req('a', 'POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    await req('A', 'POST', '/api/auth/login', { email: 'kavya@glovels.com', password: 'glovels123' });
    const cs = (await req('a', 'GET', '/api/staff/counsellors')).body.counsellors || [];
    const kavya = cs.find(c => c.email === 'kavya@glovels.com');

    const S = String(Date.now()).slice(-6), made = {};
    async function mk(tag, name) {
      const email = 'ce' + tag.toLowerCase() + S + '@example.com';
      await req(tag, 'POST', '/api/auth/signup', { name, email, phone: '97' + String(10 + Object.keys(made).length) + S, password: 'pw-real-' + S + '-x', terms: true });
      const people = (await req('a', 'GET', '/api/staff/students')).body.students || [];
      made[tag] = { id: (people.find(x => x.email === email) || {}).id, email };
      return made[tag].id;
    }
    await mk('S1', 'QA Comments None'); await mk('S2', 'QA Comments Mine'); await mk('S3', 'QA Comments Theirs');
    await mk('B', 'Bina CounsellorB'); await mk('C', 'Cara CounsellorC');
    const id = t => made[t].id;
    for (const t of ['S1', 'S2', 'S3']) await req('a', 'PUT', '/api/staff/student/' + id(t) + '/counsellor', { counsellorId: kavya.id });
    const dbx = new DatabaseSync(path.join(dir, 'glovels.db'));
    /* Counsellor B and C are country admins for Germany; the QA students go to Germany. */
    dbx.prepare("UPDATE students SET role = 'counsellor', scope = 'DE', manager = 1 WHERE id IN (?, ?)").run(id('B'), id('C'));
    for (const t of ['S1', 'S2', 'S3']) dbx.prepare("INSERT OR REPLACE INTO profiles (student_id, data, updated_at) VALUES (?, ?, ?)").run(id(t), JSON.stringify({ g_country: 'Germany' }), new Date().toISOString());
    dbx.close();
    await req('B', 'POST', '/api/auth/login', { email: made.B.email, password: 'pw-real-' + S + '-x' });
    await req('C', 'POST', '/api/auth/login', { email: made.C.email, password: 'pw-real-' + S + '-x' });
    const C = (who, sid, text) => req(who, 'POST', '/api/staff/student/' + sid + '/comments', { text });
    const LIST = sid => req('A', 'GET', '/api/staff/student/' + sid + '/comments').then(r => r.body.comments || []);
    /* S-2: three comments, the latest by A. S-3: A's, then B's latest. */
    await C('a', id('S2'), 'First note from the admin.'); await C('B', id('S2'), 'Second, from Bina.');
    const a2 = (await C('A', id('S2'), 'Called the student; documents promised by Friday.')).body.comment;
    const a3 = (await C('A', id('S3'), 'Older note by Kavya on S-3.')).body.comment;
    await C('B', id('S3'), 'Latest on S-3, by Bina.');
    const b3 = (await LIST(id('S3')))[0];

    /* ============================================================ server */
    let r = await req('A', 'PUT', '/api/staff/student/' + id('S3') + '/comments/' + b3.id, { text: 'Kavya rewrites Bina' });
    check('CE-23 (server): editing somebody else’s comment is refused with 403', r.status === 403 && (await LIST(id('S3')))[0].text === 'Latest on S-3, by Bina.', r.status);
    r = await req('a', 'PUT', '/api/staff/student/' + id('S3') + '/comments/' + b3.id, { text: 'Admin rewrites Bina' });
    check('CE-22 (server): an admin cannot edit a counsellor’s comment either (403)', r.status === 403, r.status);
    r = await req('A', 'PUT', '/api/staff/student/' + id('S2') + '/comments/' + a2.id, { text: '   ' });
    check('CE-13 (server): empty text is not saved', r.status === 422 && (await LIST(id('S2')))[0].text === a2.text);
    r = await req('A', 'PUT', '/api/staff/student/' + id('S2') + '/comments/' + a2.id, { text: a2.text });
    check('CE-14 (server): the same text changes nothing — no "edited", no Activity', r.status === 200 && r.body.unchanged === true && !(await LIST(id('S2')))[0].editedAt
      && !((await req('A', 'GET', '/api/staff/student/' + id('S2') + '/stage')).body.activity || []).some(x => x.what === 'Comment edited'));
    r = await req('A', 'PUT', '/api/staff/student/' + id('S2') + '/comments/' + a2.id, { text: 'x'.repeat(2001) });
    check('the 2,000-character limit holds for an edit', r.status === 422);
    r = await req('A', 'PUT', '/api/staff/student/999999/comments/' + a2.id, { text: 'nope' });
    check('a comment of another student is not found through this one', r.status === 404 || r.status === 403, r.status);

    /* mentions: Bina was not mentioned; the edit mentions her and Cara; a second edit keeps them — not told again. */
    const bellOf = async who => ((await req(who, 'GET', '/api/staff/notifications')).body.items || (await req(who, 'GET', '/api/staff/notifications')).body.notifications || []);
    const mentionsOf = async () => { const d = new DatabaseSync(path.join(dir, 'glovels.db')); const row = d.prepare('SELECT mentions, seen_by, edited_at, edited_by FROM student_comments WHERE id = ?').get(a2.id); d.close(); return row; };
    r = await req('A', 'PUT', '/api/staff/student/' + id('S2') + '/comments/' + a2.id, { text: 'Called the student; documents promised by Monday. @Bina CounsellorB please check.' });
    check('CE-11 (server): the new text, editedAt and editedBy', r.status === 200 && r.body.comment.text.includes('Monday') && r.body.comment.editedAt && r.body.comment.editedBy === Number(kavya.id), J(r.body.comment));
    check('CE: a newly @mentioned person is told', J(r.body.mentioned) === J(['Bina CounsellorB']), J(r.body.mentioned));
    let m1 = await mentionsOf();
    check('… and lands in the comment’s mentions, unseen', JSON.parse(m1.mentions).map(Number).includes(id('B')) && !JSON.parse(m1.seen_by).map(Number).includes(id('B')));
    await req('B', 'GET', '/api/staff/student/' + id('S2') + '/comments');
    r = await req('A', 'PUT', '/api/staff/student/' + id('S2') + '/comments/' + a2.id, { text: 'Called the student; documents promised by Monday. @Bina CounsellorB please check, and @Cara CounsellorC too.' });
    m1 = await mentionsOf();
    check('CE: an edit that keeps a mention does not tell that person again; only the new one is told', J(r.body.mentioned) === J(['Cara CounsellorC']) && JSON.parse(m1.seen_by).map(Number).includes(id('B')), J(r.body.mentioned) + ' ' + m1.seen_by);
    const act = (await req('A', 'GET', '/api/staff/student/' + id('S2') + '/stage')).body.activity || [];
    const ed = act.filter(x => x.what === 'Comment edited');
    check('CE-21 (server): one Activity entry per edit — who, when, earlier and new wording', ed.length === 2 && /Kavya/.test(ed[0].by) && ed[0].at && /Monday\. @Bina CounsellorB please check\.$/.test(ed[0].from) && /Cara/.test(ed[0].to), J(ed[0]));
    const board = (await req('A', 'GET', '/api/staff/students/board')).body.students;
    const rowOf = t => board.find(x => x.id === id(t));
    check('the list row carries the latest comment with mine and editedAt', rowOf('S2').latestComment.mine === true && !!rowOf('S2').latestComment.editedAt && rowOf('S3').latestComment.mine === false, J(rowOf('S2').latestComment));
    /* No time limit: a comment written long ago is still editable. */
    const d0 = new DatabaseSync(path.join(dir, 'glovels.db')); d0.prepare("UPDATE student_comments SET created_at = '2025-01-01T10:00:00.000Z' WHERE id = ?").run(a3.id); d0.close();
    r = await req('A', 'PUT', '/api/staff/student/' + id('S3') + '/comments/' + a3.id, { text: 'Older note by Kavya on S-3, corrected.' });
    check('CE: no time limit on editing', r.status === 200 && r.body.comment.editedAt);
    /* Somebody mentioned, taken out, then mentioned again, sees it again. */
    await req('A', 'PUT', '/api/staff/student/' + id('S2') + '/comments/' + a2.id, { text: 'No mentions now.' });
    r = await req('A', 'PUT', '/api/staff/student/' + id('S2') + '/comments/' + a2.id, { text: 'Back again @Bina CounsellorB.' });
    m1 = await mentionsOf();
    check('CE: mentioned again after being taken out — told, and unseen again', J(r.body.mentioned) === J(['Bina CounsellorB']) && !JSON.parse(m1.seen_by).map(Number).includes(id('B')), m1.seen_by);
    r = await req('A', 'PUT', '/api/staff/student/' + id('S2') + '/comments/' + a2.id, { text: 'Overwrite', was: 'not what is stored' });
    check('CE: an edit started from older wording is refused (409), nothing overwritten', r.status === 409 && (await LIST(id('S2')))[0].text === 'Back again @Bina CounsellorB.');
    await req('A', 'PUT', '/api/staff/student/' + id('S2') + '/comments/' + a2.id, { text: 'Called the student; documents promised by Monday. @Bina CounsellorB please check, and @Cara CounsellorC too.' });
    /* undo of a stage change ignores comment edits */
    r = await req('A', 'POST', '/api/staff/student/' + id('S2') + '/undo', { changeId: ed[0].id });
    check('a comment edit is not a stage change to undo', r.status === 404, r.status);

    /* ============================================================ browser */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const ctxOf = async (who, w) => {
      const c = await browser.newContext({ viewport: { width: w || 1500, height: 950 } });
      await c.addCookies(jar[who].split('; ').map(kv => ({ name: kv.split('=')[0], value: kv.split('=').slice(1).join('='), url: BASE })));
      return c;
    };
    const errs = [];
    const txt = (p, sel) => p.$eval(sel, e => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
    const cell = t => 'tr[data-stu="' + id(t) + '"] td.cmt';
    const listPage = async ctx => {
      const p = await ctx.newPage();
      p.on('pageerror', e => errs.push(e.message));
      await p.goto(BASE + '/ops#students', { waitUntil: 'domcontentloaded' });
      await until(() => p.$(cell('S2')), 12000);
      return p;
    };
    const ka = await ctxOf('A');
    let p = await listPage(ka);
    const c2 = await txt(p, cell('S2'));
    check('CE-01: no number beside the speech bubble', !(await p.$(cell('S2') + ' .cmt-head b')) && !/^\d/.test(c2), c2.slice(0, 80));
    check('CE-02: no "View all" on S-2 or S-3', !/View all/.test(c2) && !/View all/.test(await txt(p, cell('S3'))));
    check('CE-03: author, date, the text, then "+ Add comment"', /Kavya/.test(c2) && /Monday/.test(c2) && /\+ Add comment/.test(c2), c2);
    check('CE-05: S-1 — "No comments", "+ Add comment", no Edit', /No comments/.test(await txt(p, cell('S1'))) && !(await p.$(cell('S1') + ' [data-cedit]')));
    check('CE-08: the latest is yours — Edit beside "+ Add comment"', !!(await p.$(cell('S2') + ' .cmt-acts [data-cedit]')));
    check('CE-09: the latest is Counsellor B’s — no Edit, though an older one is yours', !(await p.$(cell('S3') + ' [data-cedit]')));
    check('CE-11/20: "edited" beside the date in the list', /edited/.test(await txt(p, cell('S2') + ' .cmt-head')));
    const clamp = await p.$eval(cell('S2') + ' .cmt-txt', e => getComputedStyle(e).webkitLineClamp);
    check('CE-04: the text is cut at two lines', String(clamp) === '2', clamp);

    /* CE-10..15 edit from the list */
    await p.click(cell('S2') + ' [data-cedit]');
    await until(() => p.$('.cmtpop'));
    check('CE-10: "Edit your comment on <student>", filled with your text, "Save changes"', /^Edit your comment on QA Comments Mine/.test(await txt(p, '.cmtpop h4')) && /Cara CounsellorC too\.$/.test(await p.$eval('.cmtpop textarea', t => t.value)) && /Save changes/.test(await txt(p, '.cmtpop .cp-go')));
    await p.fill('.cmtpop textarea', 'Changed then cancelled');
    await p.click('.cmtpop .cp-x');
    check('CE-12: Cancel changes nothing', !(await p.$('.cmtpop')) && /Cara CounsellorC too/.test((await LIST(id('S2')))[0].text));
    await p.click(cell('S2') + ' [data-cedit]'); await until(() => p.$('.cmtpop'));
    await p.fill('.cmtpop textarea', 'Changed then Esc'); await p.keyboard.press('Escape');
    check('CE-12: Esc changes nothing', !(await p.$('.cmtpop')) && /Cara CounsellorC too/.test((await LIST(id('S2')))[0].text));
    await p.click(cell('S2') + ' [data-cedit]'); await until(() => p.$('.cmtpop'));
    await p.fill('.cmtpop textarea', '   '); await p.click('.cmtpop .cp-go');
    check('CE-13: emptied — nothing saved, the box says so', !!(await p.$('.cmtpop')) && /empty comment is not saved/.test(await txt(p, '.cmtpop .cp-err')) && /Cara CounsellorC too/.test((await LIST(id('S2')))[0].text));
    await p.keyboard.press('Escape');
    const actN = async () => ((await req('A', 'GET', '/api/staff/student/' + id('S2') + '/stage')).body.activity || []).filter(x => x.what === 'Comment edited').length;
    const n0 = await actN();
    await p.click(cell('S2') + ' [data-cedit]'); await until(() => p.$('.cmtpop'));
    await sleep(500);
    await p.click('.cmtpop .cp-go');
    check('CE-14: Save without a change — closes, no Activity entry', !(await p.$('.cmtpop')) && (await actN()) === n0);
    await p.click(cell('S2') + ' [data-cedit]'); await until(() => p.$('.cmtpop'));
    await p.fill('.cmtpop textarea', 'Rewritten from the list: documents by Tuesday.');
    await p.click('.cmtpop .cp-go');
    await until(async () => /Tuesday/.test(await txt(p, cell('S2'))));
    check('CE-11: the column shows the new text with "edited"; a message confirms', /Tuesday/.test(await txt(p, cell('S2'))) && /edited/.test(await txt(p, cell('S2'))) && /Comment updated/.test(await txt(p, '#stuToast')));
    await p.click(cell('S2') + ' [data-cedit]'); await until(() => p.$('.cmtpop'));
    await p.fill('.cmtpop textarea', 'Saved with Ctrl+Enter.');
    await p.keyboard.press('Control+Enter');
    check('CE-15: Ctrl+Enter saves', await until(async () => /Ctrl\+Enter/.test(await txt(p, cell('S2')))));
    await p.reload({ waitUntil: 'domcontentloaded' }); await until(() => p.$(cell('S2')), 12000);
    check('CE-20: after a reload the new text and "edited" stay', /Ctrl\+Enter/.test(await txt(p, cell('S2'))) && /edited/.test(await txt(p, cell('S2'))));
    /* A long comment (over the list's 600-character preview) is edited whole. */
    const long = 'Long note. ' + 'x'.repeat(900) + ' TAILMARK';
    await req('A', 'PUT', '/api/staff/student/' + id('S2') + '/comments/' + a2.id, { text: long });
    await p.reload({ waitUntil: 'domcontentloaded' }); await until(() => p.$(cell('S2')), 12000);
    await p.click(cell('S2') + ' [data-cedit]'); await until(() => p.$('.cmtpop'));
    check('CE: Edit on a long comment starts from every word, not the preview', /TAILMARK$/.test(await p.$eval('.cmtpop textarea', t => t.value)));
    await p.$eval('.cmtpop textarea', t => { t.value = t.value + ' fixed'; });
    await p.click('.cmtpop .cp-go');
    await until(async () => !(await p.$('.cmtpop')));
    check('CE: … and saves it whole', /TAILMARK fixed$/.test((await LIST(id('S2')))[0].text), ((await LIST(id('S2')))[0].text || '').slice(-30));
    await req('A', 'PUT', '/api/staff/student/' + id('S2') + '/comments/' + a2.id, { text: 'Saved with Ctrl+Enter.' });
    /* CE-07: add still works */
    await p.click(cell('S1') + ' [data-cadd]'); await until(() => p.$('.cmtpop'));
    check('CE-07: + Add comment opens the add box as before', /^Comment on QA Comments None/.test(await txt(p, '.cmtpop h4')) && /Post/.test(await txt(p, '.cmtpop .cp-go')));
    await p.fill('.cmtpop textarea', 'First comment on S-1.'); await p.click('.cmtpop .cp-go');
    check('CE-07: the new comment shows in the column, with Edit', await until(async () => /First comment on S-1/.test(await txt(p, cell('S1')))) && !!(await p.$(cell('S1') + ' [data-cedit]')));
    /* CE-06: the comment opens the thread */
    await p.click(cell('S2') + ' .cmt-txt');
    await until(() => /counsellor/.test(p.url()) && p.$('#cmList .cm-item'), 12000);
    await until(async () => (await p.$$('#cmList .cm-item')).length >= 3, 8000);
    const items = await p.$$eval('#cmList .cm-item .cm-text', a => a.map(x => x.textContent));
    check('CE-06: the comment text opens the full thread, newest first, all three', /tab=comments/.test(p.url()) && items.length === 3 && /Ctrl\+Enter/.test(items[0]) && /First note/.test(items[2]), J(items));
    check('CE-17/20: "edited" beside the date in the thread', /edited/.test(await txt(p, '#cmList .cm-item:first-child .cm-meta')));
    await p.close();

    /* CE-16..19 edit in the thread */
    p = await ka.newPage(); p.on('pageerror', e => errs.push(e.message));
    await p.goto(BASE + '/counsellor?student=' + id('S3') + '&tab=comments', { waitUntil: 'domcontentloaded' });
    await until(async () => (await p.$$('#cmList .cm-item')).length === 2, 12000);
    const mineRow = '#cmList .cm-item[data-cmid="' + a3.id + '"]', theirs = '#cmList .cm-item[data-cmid="' + b3.id + '"]';
    check('CE-16: your comment has Edit and Delete; Counsellor B’s has neither', !!(await p.$(mineRow + ' [data-cmedit]')) && !!(await p.$(mineRow + ' [data-cmdel]')) && !(await p.$(theirs + ' [data-cmedit]')) && !(await p.$(theirs + ' [data-cmdel]')));
    await p.click(mineRow + ' [data-cmedit]');
    check('the editor opens in place, filled, with the cursor in it', await until(() => p.$(mineRow + ' textarea')) && /corrected\.$/.test(await p.$eval(mineRow + ' textarea', t => t.value)) && await p.$eval(mineRow + ' textarea', t => document.activeElement === t));
    await p.fill(mineRow + ' textarea', 'Changed then Esc in the thread'); await p.keyboard.press('Escape');
    check('CE-19: Esc closes the editor; nothing changes', !(await p.$(mineRow + ' textarea')) && /corrected\.$/.test(await txt(p, mineRow + ' .cm-text')));
    await p.click(mineRow + ' [data-cmedit]'); await until(() => p.$(mineRow + ' textarea'));
    await p.fill(mineRow + ' textarea', '');
    await p.click(mineRow + ' [data-cmsave]');
    check('CE-13 (thread): empty is not saved', /empty comment is not saved/.test(await txt(p, mineRow + ' .cm-ee')));
    await p.fill(mineRow + ' textarea', 'Thread edit: line one\nline two');
    await p.keyboard.press('Control+Enter');
    await until(async () => /Thread edit/.test(await txt(p, mineRow + ' .cm-text')));
    check('CE-17: it changes in place, "edited" beside the date, line breaks kept', /Thread edit/.test(await txt(p, mineRow + ' .cm-text')) && /edited/.test(await txt(p, mineRow + ' .cm-meta')) && /line one\nline two/.test(await p.$eval(mineRow + ' .cm-text', e => e.textContent)));
    await p.click('.tab[data-t="activity"]');
    check('CE-21: Activity — "Comment edited", who, the earlier and the new wording', await until(async () => /Comment edited/.test(await txt(p, '#s7Act'))) && /Kavya/.test(await txt(p, '#s7Act')) && /Was .*corrected\./.test(await txt(p, '#s7Act')) && /Now Thread edit/.test(await txt(p, '#s7Act')), (await txt(p, '#s7Act')).slice(0, 300));
    await p.close();
    p = await listPage(ka);
    check('CE-18: the list still shows Counsellor B’s latest comment on S-3, unchanged', /Latest on S-3, by Bina\./.test(await txt(p, cell('S3'))) && !/edited/.test(await txt(p, cell('S3') + ' .cmt-head')));
    await p.close();

    /* CE-22: the admin sees no Edit on a counsellor's comment */
    const ac = await ctxOf('a');
    p = await listPage(ac);
    check('CE-22: the admin — no Edit in the list on a counsellor’s latest comment', !(await p.$(cell('S3') + ' [data-cedit]')) && !(await p.$(cell('S2') + ' [data-cedit]')));
    await p.close();
    p = await ac.newPage(); p.on('pageerror', e => errs.push(e.message));
    await p.goto(BASE + '/counsellor?student=' + id('S3') + '&tab=comments', { waitUntil: 'domcontentloaded' });
    await until(async () => (await p.$$('#cmList .cm-item')).length === 2, 12000);
    check('CE-22: … nor in the thread', (await p.$$('#cmList [data-cmedit]')).length === 0);
    await p.close();

    /* markup typed into an edit stays text */
    await req('A', 'PUT', '/api/staff/student/' + id('S1') + '/comments/' + (await LIST(id('S1')))[0].id, { text: '<img src=x onerror=alert(1)> edited' });
    p = await listPage(ka);
    check('an edited comment with markup shows as text', !(await p.$(cell('S1') + ' img')) && /<img src=x/.test(await txt(p, cell('S1') + ' .cmt-txt')));
    await p.close();
    check('no script errors', !errs.length, errs.slice(0, 3).join(' | '));
  } catch (e) {
    bad.push('the test itself threw: ' + (e && e.stack || e));
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  ok.forEach(n => console.log('  ok   ' + n));
  bad.forEach(n => console.log('  FAIL ' + n));
  console.log('\ncommentedittest: ' + ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
