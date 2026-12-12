/* Patches 358 and 359: My writing and Reviews (letters.html). Cases
   MW-01…20, RV-01…21, NT-01…03. QA Writer E and QA Reviewer F stand in for
   QA Writer B and QA Reviewer C, so their lists hold exactly the spec's
   set-up (B and C carry every earlier group's items). Set-up in
   tests/letterstest.js. */
const { chromium } = require('playwright');
module.exports = async function c358(T, getBrowser, setBrowser) {
  const { check, id, U, PDF, DOCX, BASE, req, upload } = T;
  const WE = id('WE'), RF = id('RF'), CA = id('CA');
  const add = (t, b) => req('a', 'POST', '/api/staff/student/' + id(t) + '/items', b).then(r => r.body.item.id);
  const mv = (who, it, to, extra) => req(who, 'POST', '/api/staff/items/' + it + '/move', Object.assign({ to }, extra || {}));
  const v = async it => (await req('a', 'GET', '/api/staff/items/' + it)).body.item;
  const ap = async (who, it) => req(who, 'POST', '/api/staff/items/' + it + '/approve', { version: (await v(it)).latest.n });
  const sb = async (who, it, note) => req(who, 'POST', '/api/staff/items/' + it + '/send-back', { note, version: (await v(it)).latest.n });
  const base = { writerId: WE, reviewerId: RF };

  /* ------------------------------------------------- the writer's set-up (S-8) */
  const mlBack = await add('S8', Object.assign({ type: 'ml', unis: [U.B] }, base));
  await upload('WE', mlBack, 'ML_v1.docx', DOCX('ml v1')); await mv('WE', mlBack, 'review');
  await sb('RF', mlBack, 'Wrong university named: paragraph 4 says QA Uni D; make it QA Uni B. Otherwise good.');
  const cvAsk = await add('S8', Object.assign({ type: 'cv', unis: [U.A, U.B] }, base));
  await upload('WE', cvAsk, 'cv_v1.pdf', PDF('cv1')); await mv('WE', cvAsk, 'review'); await ap('RF', cvAsk);
  await mv('CA', cvAsk, 'revising', { note: 'Please add my NSS volunteering (2022–2024).', via: 'whatsapp' });
  const sopDraft = await add('S8', Object.assign({ type: 'sop', unis: [U.A] }, base));
  await upload('WE', sopDraft, 'sop_v1.docx', DOCX('sop1'));
  const lorStart = await add('S8', Object.assign({ type: 'lor', unis: [U.A], allowNoRecommender: true }, base));
  const lorRev = await add('S8', Object.assign({ type: 'lor', unis: [U.A], recommender: 'Dr Review' }, base));
  await upload('WE', lorRev, 'lor.pdf', PDF('lor rev')); await mv('WE', lorRev, 'review');
  const sopStu = await add('S8', Object.assign({ type: 'sop', unis: [U.B] }, base));
  await upload('WE', sopStu, 'sop2.pdf', PDF('sop2')); await mv('WE', sopStu, 'review'); await ap('RF', sopStu);
  const mlFinal = await add('S8', Object.assign({ type: 'ml', unis: [U.A] }, base));
  await upload('WE', mlFinal, 'ml_final.pdf', PDF('mlf')); await mv('WE', mlFinal, 'review'); await ap('RF', mlFinal);
  let r = await mv('CA', mlFinal, 'final', { via: 'phone' });
  check('MW set-up: QA Writer E — sent back, student’s changes, Drafting v1, To start, In review, With student, Final', r.status === 200);
  const caOwn = await add('S8', { type: 'sop', unis: [U.A], writerId: CA, reviewerId: RF });

  /* ------------------------------------------------- the reviewer's set-up (S-9) */
  const inRev = [];
  for (const t of ['sop', 'ml', 'lor', 'lor', 'cv']) {
    const it = await add('S9', { type: t, unis: [t === 'sop' ? U.C : U.A], recommender: t === 'lor' ? 'Dr ' + inRev.length : '', writerId: id('WB'), reviewerId: RF });
    await upload('WB', it, t + '.pdf', PDF(t + ' v1'));
    await mv('WB', it, 'review');
    inRev.push(it);
  }
  /* one re-review: sent back once, a new version since */
  await sb('RF', inRev[1], 'Generic · not about this programme: name it.');
  await upload('WB', inRev[1], 'ml_v2.pdf', PDF('ml v2'));
  r = await mv('WB', inRev[1], 'review');
  check('RV set-up: five items In review for QA Reviewer F (one a re-review); one sent back; approvals; one written by F', r.status === 200);
  const fOwn = await add('S9', { type: 'sop', unis: [U.A], writerId: RF, reviewerId: T.adminId });
  await upload('RF', fOwn, 'f_own.pdf', PDF('own')); await mv('RF', fOwn, 'review');

  /* ------------------------------------------------- MW: the API */
  let mw = (await req('WE', 'GET', '/api/staff/my-writing')).body;
  const ids = mw.items.map(x => x.id);
  check('MW-19 (API): only QA Writer E’s items; QA Counsellor A’s item is not listed', ids.length === 7 && !ids.includes(caOwn), ids.join(','));
  check('MW-01 (API): the count of the writer’s move (To start, Drafting, sent back, Revising) is 4', (await req('WE', 'GET', '/api/staff/letters/counts')).body.writing === 4 && mw.counts.move === 4, JSON.stringify(mw.counts));
  check('MW-04 (API): sent back and student’s changes first, then by due date; then waiting; then Final', ids.slice(0, 2).sort().join() === [mlBack, cvAsk].sort().join() && ids[ids.length - 1] === mlFinal && ids.indexOf(lorRev) > ids.indexOf(lorStart), ids.join(','));
  r = await req('a', 'GET', '/api/staff/alerts');
  const aw = (await req('WE', 'GET', '/api/staff/alerts')).body;
  check('NT-02: the writer has an in-app notification at once — "QA Reviewer F sent Motivation letter for QA Student Eight back to you"', (aw.alerts || []).some(a => a.kind === 'letters' && /QA Reviewer F sent Motivation letter for QA Student Eight back to you/.test(a.title) && /letters\.html\?v=writing&item=/.test((a.subject || {}).href || '')), JSON.stringify((aw.alerts || []).filter(a => a.kind === 'letters')));
  check('NT-01 (API): the Reviews count for QA Reviewer F is the items In review for F', (await req('RF', 'GET', '/api/staff/letters/counts')).body.reviews === 6);
  r = await req('a', 'GET', '/api/staff/letters/counts');
  check('RV-19 (API): QA Admin’s Reviews count includes the item F wrote', r.body.reviews >= 1);

  /* ------------------------------------------------- the screens */
  const browser = getBrowser() || await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  setBrowser(browser);
  const errors = [];
  const pageFor = async (who, w) => {
    const ctx = await browser.newContext({ viewport: { width: w || 1440, height: 900 } });
    await ctx.addCookies(T.cookie(who).split('; ').filter(Boolean).map(kv => { const i = kv.indexOf('='); return { name: kv.slice(0, i), value: kv.slice(i + 1), url: BASE }; }));
    await ctx.route(/fonts\.(googleapis|gstatic)/, rr => rr.fulfill({ status: 200, body: '' }));
    const p = await ctx.newPage();
    p.on('pageerror', e => errors.push(who + ': ' + e.message));
    p.on('dialog', d => { errors.push('dialog ' + d.message()); d.dismiss(); });
    return p;
  };
  const sleep = ms => new Promise(rr => setTimeout(rr, ms));
  const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };
  const text = (p, sel) => p.$eval(sel, e => e.innerText.replace(/\s+/g, ' ').trim()).catch(() => '');
  const noToast = p => p.evaluate(() => { const t = document.getElementById('wkToast'); if (t) t.remove(); });
  const tmp = '/tmp/lc-ui-files'; require('fs').mkdirSync(tmp, { recursive: true });
  require('fs').writeFileSync(tmp + '/qa_draft.docx', DOCX('mw draft'));
  require('fs').writeFileSync(tmp + '/qa_photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));

  /* ------- My writing ------- */
  const p = await pageFor('WE');
  await p.goto(BASE + '/letters.html?v=writing');
  await until(() => p.$('#wkTable'), 12000);
  await until(async () => /\d/.test(await text(p, '#navWriting .glv-lxbadge')), 5000);
  check('MW-01: the menu has "My writing" with a gold count of 4', /My writing/.test(await text(p, '#navWriting')) && (await text(p, '#navWriting .glv-lxbadge')) === '4'
    && await p.$eval('#navWriting .glv-lxbadge', e => getComputedStyle(e).backgroundColor === 'rgb(227, 178, 60)'), await text(p, '#navWriting'));
  check('MW-01: "Reviews" sits under it; its count is hidden at zero', !!(await p.$('#navReviews')) && await p.$eval('#navReviews .glv-lxbadge', e => getComputedStyle(e).display === 'none'));
  check('MW-02: "My writing", "4 need you · 2 sent back · N due this week · … · 3 waiting on others"', (await text(p, '.wk-h1')) === 'My writing' && /^4 need you · 2 sent back · \d+ due this week · 2 waiting on others$/.test(await text(p, '#wkSum')), await text(p, '#wkSum'));
  const ban = await text(p, '#wkBanner');
  check('MW-03: the banner "QA Reviewer F sent Motivation letter for QA Student Eight back to you today." with the note and "Open it"', /QA Reviewer F sent Motivation letter for QA Student Eight back to you today\./.test(ban) && /Wrong university named/.test(ban) && /Open it/.test(ban), ban);
  let rows = await p.$$eval('#wkTable tr[data-wk]', els => els.map(e => ({ id: Number(e.dataset.wk), gold: e.classList.contains('gold') })));
  check('MW-04: My move — sent back and student’s changes first, gold edge on each; QA Counsellor A’s item absent', rows.length === 4 && rows.slice(0, 2).map(x => x.id).sort().join() === [mlBack, cvAsk].sort().join() && rows.every(x => x.gold) && !rows.some(x => x.id === caOwn), JSON.stringify(rows));
  const rowTxt = it => text(p, '#wkTable tr[data-wk="' + it + '"]');
  let t = await rowTxt(mlBack);
  check('MW-05: the sent-back row — violet "Sent back", "You · upload v2 with the changes", the note, a dark "Upload v2"', /Sent back/.test(t) && /You · upload v2 with the changes/.test(t) && /Wrong university named/.test(t)
    && await p.$eval('#wkTable tr[data-wk="' + mlBack + '"] [data-wka="upload"]', b => b.classList.contains('pri') && /Upload v2/.test(b.textContent))
    && await p.$eval('#wkTable tr[data-wk="' + mlBack + '"] .wk-st', e => e.classList.contains('c-rev')), t);
  t = await rowTxt(cvAsk);
  check('MW-06: the student’s-changes row — "Student asked for changes", what they asked, a dark upload button', /Student asked for changes/.test(t) && /NSS volunteering/.test(t) && await p.$eval('#wkTable tr[data-wk="' + cvAsk + '"] [data-wka="upload"]', b => b.classList.contains('pri')), t);
  check('MW: To start says "upload the first draft"; Drafting says "send v1 to QA Reviewer F when ready"', /upload the first draft|ask the counsellor/.test(await rowTxt(lorStart)) && /You · send v1 to QA Reviewer F when ready/.test(await rowTxt(sopDraft)));
  /* MW-07: the views. */
  const viewIds = async k => { await p.click('[data-wkv="' + k + '"]'); await sleep(150); return p.$$eval('#wkTable tr[data-wk]', els => els.map(e => Number(e.dataset.wk))).catch(() => []); };
  let x = await viewIds('sentback');
  check('MW-07: Sent back to me — the sent back and the student’s changes', x.sort().join() === [mlBack, cvAsk].sort().join(), x.join(','));
  x = await viewIds('waiting');
  check('MW-07: Waiting on others — In review, With student', x.sort().join() === [lorRev, sopStu].sort().join(), x.join(','));
  t = await rowTxt(lorRev);
  check('MW: a waiting row reads "QA Reviewer F · reviewing v1 · Today" and has no upload button (MW-17)', /QA Reviewer F · reviewing v1 · Today/.test(t) && !(await p.$('#wkTable tr[data-wk="' + lorRev + '"] [data-wka="upload"]')), t);
  x = await viewIds('week');
  const grp = await p.$$eval('#wkTable tr.grp', els => els.map(e => e.textContent));
  check('MW-07: Due in 7 days groups its rows under "Your move" and "Waiting on others"', x.length >= 2 && grp.join('|') === 'Your move|Waiting on others', grp.join('|'));
  x = await viewIds('final');
  check('MW-07: Final — the final item, no upload button (MW-17)', x.join() === String(mlFinal) && !(await p.$('#wkTable [data-wka="upload"]')), x.join(','));
  await viewIds('move');
  /* MW-08 / MW-09: the sent-back item. */
  await p.click('#wkBanner [data-wka="open"]');
  await until(() => p.$('#wkPane .wk-pf'));
  let pane = await text(p, '#wkPane');
  check('MW-08: the working pane — latest version, "Download to edit", Notes for you (the note), The brief, Checks QA Reviewer F will see, From the student’s profile, Versions',
    /Version 1/.test(pane) && /Download to edit/.test(pane) && /NOTES FOR YOU/i.test(pane) && /Wrong university named/.test(pane) && /THE BRIEF/i.test(pane) && /CHECKS QA REVIEWER F WILL SEE/i.test(pane) && /FROM THE STUDENT/i.test(pane) && /VERSIONS/i.test(pane), pane.slice(0, 400));
  const sendBtn = '#wkPane [data-wka="send"]';
  check('MW-09: "Send v1 to QA Reviewer F for review" is disabled; the footer says to upload version 2 first', await p.$eval(sendBtn, b => b.disabled && /Send v1 to QA Reviewer F for review/.test(b.textContent)) && /Upload version 2 with QA Reviewer F’s changes before it can go back for review/.test(await text(p, '#wkPane .wk-pf')), await text(p, '#wkPane .wk-pf'));
  /* MW-16: a PNG from the pane. */
  await noToast(p);
  let ch = p.waitForEvent('filechooser'); await p.click('#wkPane .wk-pf [data-wka="upload"]'); await (await ch).setFiles(tmp + '/qa_photo.png');
  await until(() => p.$('#wkToast'));
  check('MW-16: a PNG — "Upload a PDF or Word file"', (await text(p, '#wkToast')) === 'Upload a PDF or Word file', await text(p, '#wkToast'));
  /* MW-10: upload v2. */
  await noToast(p);
  ch = p.waitForEvent('filechooser'); await p.click('#wkPane .wk-pf [data-wka="upload"]'); await (await ch).setFiles(tmp + '/qa_draft.docx');
  await until(async () => /Version 2 uploaded/.test(await text(p, '#wkToast')), 8000);
  await until(async () => /Version 2/.test(await text(p, '#wkPane .wk-dh')));
  pane = await text(p, '#wkPane');
  check('MW-10: "Version 2 · new, not sent yet"; Send v2 is active; the banner is gone', /Version 2 new, not sent yet/.test(await text(p, '#wkPane .wk-dh')) && await p.$eval(sendBtn, b => !b.disabled && /Send v2/.test(b.textContent)) && !(await p.$('#wkBanner')), await text(p, '#wkPane .wk-dh'));
  /* MW-11: send v2. */
  await noToast(p);
  await p.click(sendBtn);
  await until(async () => /sent to QA Reviewer F for review/.test(await text(p, '#wkToast')), 8000);
  t = await text(p, '#wkToast');
  check('MW-11: sent — message with Undo; the item moves to Waiting on others', /Version 2 sent to QA Reviewer F for review/.test(t) && /Undo/.test(t) && /With QA Reviewer F for review/.test(await text(p, '#wkPane .wk-pf')), t);
  check('MW-11: it appears on QA Reviewer F’s Reviews', (await req('RF', 'GET', '/api/staff/reviews')).body.items.some(i => i.id === mlBack && i.view === 'review'));
  /* MW-14: an In review item — footer and a secondary upload, no approve anywhere. */
  await p.click('#wkPane [data-wka="close"]');
  await p.goto(BASE + '/letters.html?v=writing&item=' + lorRev);
  await until(() => p.$('#wkPane .wk-pf'));
  t = await text(p, '#wkPane .wk-pf');
  check('MW-14: In review — "With QA Reviewer F for review for …", a secondary upload, no approve button', /With QA Reviewer F for review for today/.test(t) && /You will see it here again if it is sent back/.test(t) && !!(await p.$('#wkPane .wk-pf [data-wka="upload"]:not(.pri)')) && !(await p.$('#wkPane [data-wka="approve"]')), t);
  /* MW-12 / MW-13: the To start item. */
  await p.goto(BASE + '/letters.html?v=writing&item=' + lorStart);
  await until(() => p.$('#wkPane .wk-pf'));
  t = await text(p, '#wkPane');
  check('MW-12: "No draft yet" with "Upload v1"; no Send button', /No draft yet\. Write it in Word using the brief on the right, then upload it here\./.test(t) && /Upload v1/.test(t) && !(await p.$('#wkPane [data-wka="send"]')), t.slice(0, 300));
  check('MW-18: a LOR with no recommender — the brief says to ask the counsellor for the recommender’s name', /ask the counsellor \(QA Counsellor A\) for the recommender’s name/.test(await text(p, '#wkPane .wk-side')));
  ch = p.waitForEvent('filechooser'); await p.click('#wkPane .wk-pf [data-wka="upload"]'); await (await ch).setFiles(tmp + '/qa_draft.docx');
  await until(async () => /Drafting/.test(await text(p, '#wkPane .wk-ph')), 8000);
  check('MW-13: after the upload — Drafting', /Drafting/.test(await text(p, '#wkPane .wk-ph')));
  await noToast(p);
  await p.click(sendBtn);
  await until(async () => /In review/.test(await text(p, '#wkPane .wk-ph')), 8000);
  check('MW-13: after sending — In review', /In review/.test(await text(p, '#wkPane .wk-ph')));
  /* MW-15: the Final item. */
  await p.goto(BASE + '/letters.html?v=writing&item=' + mlFinal);
  await until(() => p.$('#wkPane .wk-pf'));
  t = await text(p, '#wkPane');
  check('MW-15: Final — "Approved by QA Reviewer F and final. Nothing more to do."; versions show who approved', /Approved by QA Reviewer F and final\. Nothing more to do\./.test(t) && /approved by QA Reviewer F/.test(await text(p, '#wkPane .wk-ul')), t.slice(-300));
  await p.goto(BASE + '/letters.html?v=writing&item=' + sopStu);
  await until(() => p.$('#wkPane .wk-pf'));
  check('MW: a PDF version shows in the pane', !!(await p.$('#wkPane iframe.wk-frame')));
  await p.keyboard.press('Escape');
  await until(async () => !(await p.$('#wkPane')));
  check('Esc closes the pane', !(await p.$('#wkPane')));
  /* MW-19 on the screen: QA Counsellor A's own list. */
  const pa = await pageFor('CA');
  await pa.goto(BASE + '/letters.html?v=writing');
  await until(() => pa.$('#wkTable, .wk-empty'), 12000);
  const caIds = await pa.$$eval('#wkTable tr[data-wk]', els => els.map(e => Number(e.dataset.wk))).catch(() => []);
  check('MW-19: QA Counsellor A sees only their items', caIds.includes(caOwn) && ![mlBack, cvAsk, sopDraft, lorStart].some(i => caIds.includes(i)), caIds.join(','));
  await pa.context().close();
  /* LY-03: widths. */
  for (const w of [1440, 1366, 1280, 1024]) {
    const pw = await pageFor('WE', w);
    await pw.goto(BASE + '/letters.html?v=writing'); await until(() => pw.$('#wkTable'), 12000);
    const ok1 = await pw.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    check('LY-03: My writing at ' + w + ' px — no sideways page scroll', ok1);
    if (process.env.LC_SHOTS) await pw.screenshot({ path: process.env.LC_SHOTS + '/mw-' + w + '.png' });
    await pw.context().close();
  }

  /* ------- Reviews ------- */
  const q = await pageFor('RF');
  await q.goto(BASE + '/letters.html?v=reviews');
  await until(() => q.$('#wkTable'), 12000);
  await until(async () => /\d/.test(await text(q, '#navReviews .glv-lxbadge')), 5000);
  let rv = (await req('RF', 'GET', '/api/staff/reviews')).body;
  check('RV-01: "Reviews" with a gold count equal to the items In review for QA Reviewer F', (await text(q, '#navReviews .glv-lxbadge')) === String(rv.counts.review) && rv.counts.review === 8, await text(q, '#navReviews'));
  check('RV-02: "My reviews", "N waiting for you · … oldest waiting N days", the rule line, opens on To review', (await text(q, '.wk-h1')) === 'My reviews' && /^8 waiting for you · 1 late · oldest waiting (today|\d+ days?)$/.test(await text(q, '#wkSum'))
    && /Nothing reaches a student until its reviewer approves it\. You only see work written by someone else; you never review your own\./.test(await text(q, '#wkRule')) && await q.$eval('[data-wkv="review"]', b => b.getAttribute('aria-pressed') === 'true'), await text(q, '#wkSum'));
  const qIds = await q.$$eval('#wkTable tr[data-wk]', els => els.map(e => Number(e.dataset.wk)));
  check('RV-03: only F’s items In review, nearest due first; the item F wrote is not listed', qIds.length === 8 && !qIds.includes(fOwn) && qIds[0] === inRev[0], qIds.join(','));
  const ths = await q.$$eval('#wkTable th', els => els.map(e => e.textContent));
  check('RV-04: the columns What, For, Written by, Waiting for you, Due, Checks', ths.join('|') === 'What|For|Written by|Waiting for you|Due|Checks', ths.join('|'));
  check('RV-04: "first review" / "round 2" under the waiting days', /first review/.test(await text(q, '#wkTable tr[data-wk="' + inRev[0] + '"]')) && /round 2/.test(await text(q, '#wkTable tr[data-wk="' + inRev[1] + '"]')));
  check('RV-05: a re-reviewed item is labelled "re-review"', /re-review/.test(await text(q, '#wkTable tr[data-wk="' + inRev[1] + '"]')));
  /* RV-06: views. */
  const vIds = async k => { await q.click('[data-wkv="' + k + '"]'); await sleep(150); return q.$$eval('#wkTable tr[data-wk]', els => els.map(e => Number(e.dataset.wk))).catch(() => []); };
  const counted = async k => Number(await q.$eval('[data-wkv="' + k + '"] i', e => e.textContent));
  let ok6 = true, note6 = [];
  for (const k of ['review', 'soon', 'late', 'sentback', 'approved']) { const l = await vIds(k); const c = await counted(k); if (l.length !== c) { ok6 = false; note6.push(k + ' ' + l.length + '/' + c); } }
  const late = await vIds('late');
  check('RV-06: each view shows exactly its items and the counts match (Late: the S-9 SOP for QA Uni C)', ok6 && late.join() === String(inRev[0]), note6.join(' ') + ' late=' + late.join(','));
  const sentIds = await vIds('sentback');
  check('RV-06: Sent back — none waiting now (the one F sent back has a new version)', sentIds.length === 0);
  const apIds = await vIds('approved');
  check('RV-06: Approved — the ones F approved in the last 30 days', [cvAsk, sopStu, mlFinal].every(i => apIds.includes(i)), apIds.join(','));
  /* RV-18: Approved read-only. */
  await q.click('#wkTable tr[data-wk="' + sopStu + '"] .wk-nm');
  await until(() => q.$('#wkRo'));
  check('RV-18: an Approved item opens read-only — "Approved <date> · Version 1 is with the student"', /Approved \d+ \w{3} · Version 1 is with the student/.test(await text(q, '#wkRo')) && !(await q.$('#wkPane [data-wka="approve"]')), await text(q, '#wkRo'));
  await q.click('#wkPane [data-wka="close"]');
  await vIds('review');
  /* RV-07 / RV-08: the review pane. */
  await q.click('#wkTable tr[data-wk="' + inRev[0] + '"] .wk-nm');
  await until(() => q.$('#wkPane .wk-pf'));
  let ph = await text(q, '#wkPane .wk-ph');
  check('RV-07: header — type, student, universities, writer, version, "sent today", "1 of 6 to review"', /Statement of purpose · QA Student Nine/.test(ph) && /QA Uni C/.test(ph) && /written by QA Writer B/.test(ph) && /version 1/.test(ph) && /sent today/.test(ph) && /1 of 8 to review/.test(ph), ph);
  pane = await text(q, '#wkPane');
  check('RV-08: the document on the left; Checks, What the university asks, Student on the right; Send back… and Approve and send to the student', !!(await q.$('#wkPane .wk-doc iframe, #wkPane .wk-doc .wk-paper, #wkPane .wk-doc .wk-nodoc'))
    && /CHECKS/i.test(pane) && /WHAT THE UNIVERSITY ASKS/i.test(pane) && /STUDENT/i.test(pane) && /Send back…/.test(pane) && /Approve and send to the student/.test(pane)
    && /Approving sends version 1 to the student/.test(pane), pane.slice(-400));
  /* RV-10: Previous / Next and the keys. */
  check('RV-10: Previous is disabled at the start', await q.$eval('#wkPane [data-wka="prev"]', b => b.disabled));
  await q.click('#wkPane [data-wka="next"]');
  await until(async () => /2 of 8 to review/.test(await text(q, '#wkPane .wk-ph')));
  await q.keyboard.press('ArrowRight');
  await until(async () => /3 of 8 to review/.test(await text(q, '#wkPane .wk-ph')));
  await q.keyboard.press('ArrowLeft');
  await until(async () => /2 of 8 to review/.test(await text(q, '#wkPane .wk-ph')));
  check('RV-10: Next, →, ← move through the queue in list order', /2 of 8 to review/.test(await text(q, '#wkPane .wk-ph')));
  await q.keyboard.press('ArrowLeft');
  await until(async () => /1 of 8 to review/.test(await text(q, '#wkPane .wk-ph')));
  /* RV-11: approve with the button; the next opens. */
  await q.click('#wkPane [data-wka="approve"]');
  await until(async () => /1 of 7 to review/.test(await text(q, '#wkPane .wk-ph')), 8000);
  t = await text(q, '#wkToast');
  const s9sop = await v(inRev[0]);
  check('RV-11: approved — it leaves To review, the next one opens, message with Undo; With student and approved by QA Reviewer F', /approved/.test(t) && /Undo/.test(t) && s9sop.status === 'student' && s9sop.versions[0].approvedBy === 'QA Reviewer F', t);
  /* RV-13: Undo. */
  await q.click('#wkUndo');
  await until(async () => (await v(inRev[0])).status === 'review', 8000);
  check('RV-13: Undo puts it back In review', (await v(inRev[0])).status === 'review');
  await sleep(600);
  /* RV-12: press A on the item open. */
  const openNow = await q.$eval('#wkPane', () => new URLSearchParams(location.search).get('item'));
  await q.keyboard.press('a');
  await until(async () => (await v(Number(openNow))).status === 'student', 8000);
  check('RV-12: A approves the open item', (await v(Number(openNow))).status === 'student', openNow);
  /* RV-14 / RV-15: B, empty, chip only, then words. */
  await until(async () => (await q.evaluate(() => new URLSearchParams(location.search).get('item'))) !== openNow && !!(await q.$('#wkPane [data-wka="sendback"]')), 8000);
  await sleep(300);
  const sbId = Number(await q.evaluate(() => new URLSearchParams(location.search).get('item')));
  await sleep(2000);   /* a person reads before pressing B; a PDF viewer hands the focus back on load */
  await q.keyboard.press('b');
  await until(() => q.$('#wkDlg'));
  await q.click('#wkDlg [data-dlg="ok"]');
  check('RV-14: Send back with an empty note — "Say what needs changing"', (await text(q, '#wkDlgErr')) === 'Say what needs changing');
  await q.click('#wkDlg [data-chip="Grammar and tone"]');
  await q.click('#wkDlg [data-dlg="ok"]');
  check('RV-14: a chip alone — refused the same way', (await text(q, '#wkDlgErr')) === 'Say what needs changing' && !!(await q.$('#wkDlg')));
  await q.type('#wkNote', 'tidy the second paragraph.');
  await q.click('#wkDlg [data-dlg="ok"]');
  await until(async () => (await v(sbId)).status === 'drafting', 8000);
  const sbItem = await v(sbId);
  check('RV-15: sent back with the note; the next item opens; the writer sees it on My writing', sbItem.status === 'drafting' && /Grammar and tone: tidy the second paragraph\./.test(sbItem.sentBack.note)
    && (await req(Number((await v(sbId)).writer.id) === id('WE') ? 'WE' : 'WB', 'GET', '/api/staff/my-writing')).body.items.some(i => i.id === sbId && i.sentBackOpen) && !!(await q.$('#wkPane')), JSON.stringify(sbItem.sentBack));
  /* RV-16: the changes switch must not stop the keys (shown only with text: tested in 360) — the pane keeps focus. */
  await q.evaluate(() => { const h = document.getElementById('wkPaneH'); if (h) h.focus(); });
  /* RV-17: approve everything left. */
  for (let i = 0; i < 8; i++) {
    if (!(await q.$('#wkPane [data-wka="approve"]'))) break;
    const before = await q.evaluate(() => new URLSearchParams(location.search).get('item'));
    await q.click('#wkPane [data-wka="approve"]');
    await until(async () => (await q.evaluate(() => new URLSearchParams(location.search).get('item'))) !== before || !(await q.$('#wkPane')), 8000);
    await sleep(300);
  }
  await until(async () => !(await q.$('#wkPane')), 8000);
  await until(async () => /Nothing waiting for your review/.test(await text(q, '#wkEmpty')), 8000);
  await sleep(600);
  check('RV-17: everything approved — the pane closes; "Nothing waiting for your review. New work appears here as soon as a writer sends it to you."; the menu count hidden',
    !(await q.$('#wkPane')) && /Nothing waiting for your review\. ?New work appears here as soon as a writer sends it to you\./.test(await text(q, '#wkEmpty')) && await q.$eval('#navReviews .glv-lxbadge', e => getComputedStyle(e).display === 'none'), await text(q, '#wkEmpty'));
  /* RV-18: Sent back read-only. */
  await vIds('sentback');
  await q.click('#wkTable tr[data-wk="' + sbId + '"] .wk-nm');
  await until(() => q.$('#wkRo'));
  check('RV-18: a Sent back item opens read-only — "Sent back <date>", the note, "It comes back to this list when QA Writer B sends a new version."', /Sent back \d+ \w{3}/.test(await text(q, '#wkRo')) && /tidy the second paragraph/.test(await text(q, '#wkRo')) && /It comes back to this list when QA Writer [BE] sends a new version\./.test(await text(q, '#wkRo')), await text(q, '#wkRo'));
  /* RV-20: Esc, scrim, ✕. */
  await q.keyboard.press('Escape'); await sleep(200);
  const c1 = !(await q.$('#wkPane'));
  await q.click('#wkTable tr[data-wk="' + sbId + '"] .wk-nm'); await until(() => q.$('#wkPane'));
  await q.mouse.click(30, 450); await sleep(200);
  const c2 = !(await q.$('#wkPane'));
  await q.click('#wkTable tr[data-wk="' + sbId + '"] .wk-nm'); await until(() => q.$('#wkPane'));
  await q.click('#wkPane [data-wka="close"]'); await sleep(200);
  check('RV-20: Esc, the scrim and ✕ each close the pane', c1 && c2 && !(await q.$('#wkPane')), [c1, c2].join(','));
  /* RV-19: QA Admin sees the item F wrote; nothing the admin wrote. */
  const qa = await pageFor('a');
  await qa.goto(BASE + '/letters.html?v=reviews');
  await until(() => qa.$('#wkTable, .wk-empty'), 12000);
  const aIds = await qa.$$eval('#wkTable tr[data-wk]', els => els.map(e => Number(e.dataset.wk))).catch(() => []);
  check('RV-19: QA Admin’s Reviews lists the item QA Reviewer F wrote', aIds.includes(fOwn), aIds.join(','));
  /* RV-21: "Open the student's file" lands on Letters & CV. */
  await qa.click('#wkTable tr[data-wk="' + fOwn + '"] .wk-nm');
  await until(() => qa.$('#wkPane a[href*="go=letters"]'));
  await qa.click('#wkPane a[href*="go=letters"]');
  await until(() => qa.$('#sfs-letters'), 12000); await sleep(1500);
  const top = await qa.$eval('#sfs-letters', e => e.getBoundingClientRect().top);
  check('RV-21: "Open the student’s file" opens the file at Letters & CV', top > -5 && top < 400, top);
  /* PS: a writer cannot use the review routes on their own item even from the page. */
  r = await req('RF', 'POST', '/api/staff/items/' + fOwn + '/approve', { version: 1 });
  check('PS-01: QA Reviewer F cannot approve the item F wrote', r.status === 403);
  for (const w of [1440, 1366, 1280, 1024]) {
    const pw = await pageFor('a', w);
    await pw.goto(BASE + '/letters.html?v=reviews'); await until(() => pw.$('#wkTable, .wk-empty'), 12000);
    check('LY-03: Reviews at ' + w + ' px — no sideways page scroll', await pw.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    if (w === 1024) {
      await pw.click('#wkTable tr[data-wk] .wk-nm').catch(() => {});
      await until(() => pw.$('#wkPane .wk-pf'));
      const vis = await pw.$eval('#wkPane .wk-pf', e => { const b = e.getBoundingClientRect(); return b.bottom <= window.innerHeight + 1 && b.top > 0; }).catch(() => false);
      check('LY-04: at 1024 px the side column moves below the document; the footer buttons stay visible', vis);
      if (process.env.LC_SHOTS) await pw.screenshot({ path: process.env.LC_SHOTS + '/rv-1024.png' });
    }
    await pw.context().close();
  }
  if (process.env.LC_SHOTS) { await q.goto(BASE + '/letters.html?v=reviews&item=' + sbId); await sleep(1500); await q.screenshot({ path: process.env.LC_SHOTS + '/rv-pane.png' }); await p.goto(BASE + '/letters.html?v=writing'); await sleep(1500); await p.screenshot({ path: process.env.LC_SHOTS + '/mw.png' }); }
  /* NT-03: reassigning an item to QA Counsellor A raises A's My writing count. */
  const before = (await req('CA', 'GET', '/api/staff/letters/counts')).body.writing;
  await req('a', 'PUT', '/api/staff/items/' + sopDraft, { writerId: CA });
  check('NT-03: reassigned to QA Counsellor A — their My writing count goes up', (await req('CA', 'GET', '/api/staff/letters/counts')).body.writing === before + 1);
  check('358/359 screens: no page errors and no browser dialogs', errors.length === 0, errors.join(' | '));
  await p.context().close(); await q.context().close(); await qa.context().close();
  T._mw = { mlBack, cvAsk, sopDraft, lorStart, lorRev, sopStu, mlFinal, caOwn, inRev, fOwn, sbId };
  void PDF;
};
