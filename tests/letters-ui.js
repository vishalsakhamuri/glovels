/* Patch 356: the screen cases of tests/letterstest.js — on a fresh S-1
   (QA Student Five, set up exactly as S-1), S-2 and S-4. */
const { chromium } = require('playwright');
module.exports = async function ui(T, X, getBrowser, setBrowser) {
  const { check, id, U, D, PDF, DOCX, PNG, istDay, BASE, req, upload } = T;
  const fs = require('fs');
  const path = require('path');
  const SHOTS = process.env.LC_SHOTS || '';
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  setBrowser(browser);
  const errors = [];
  const pageFor = async (who, w, h) => {
    const ctx = await browser.newContext({ viewport: { width: w || 1440, height: h || 900 } });
    const c = T.cookie(who).split('; ').filter(Boolean).map(kv => { const i = kv.indexOf('='); return { name: kv.slice(0, i), value: kv.slice(i + 1), url: BASE }; });
    await ctx.addCookies(c);
    await ctx.route(/fonts\.(googleapis|gstatic)/, r => r.fulfill({ status: 200, body: '' }));
    const p = await ctx.newPage();
    p.on('pageerror', e => errors.push(who + ': ' + e.message + ' ' + String(e.stack || '').split('\n').slice(0, 4).join(' / ')));
    p.on('dialog', d => { errors.push('a browser dialog opened: ' + d.message()); d.dismiss(); });
    return p;
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };
  const openFile = async (p, t) => {
    await p.goto(BASE + '/counsellor.html?student=' + id(t) + '&tab=file');
    await until(() => p.$('#sfs-letters'), 12000);
    await sleep(350);
  };
  const shot = async (p, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: SHOTS + '/' + name + '.png' }); } };
  const text = (p, sel) => p.$eval(sel, e => e.innerText.replace(/\s+/g, ' ').trim()).catch(() => '');
  const toastSaid = async p => { await until(() => p.$('#lxToast'), 5000); return text(p, '#lxToast'); };
  const noToast = p => p.evaluate(() => { const t = document.getElementById('lxToast'); if (t) t.remove(); });
  const W = id('WB'), R = id('RC'), CA = id('CA');

  /* --------------------------------------------- S-5: a fresh copy of S-1 */
  const add = (who, b) => req(who, 'POST', '/api/staff/student/' + id('S5') + '/items', b);
  const mv = (who, it, to, extra) => req(who, 'POST', '/api/staff/items/' + it + '/move', Object.assign({ to }, extra || {}));
  const ap = (who, it, v) => req(who, 'POST', '/api/staff/items/' + it + '/approve', { version: v });
  let r = await add('a', { type: 'sop', unis: [U.A], writerId: W }); const sop = r.body.item.id;
  await upload('WB', sop, 'qa_draft.docx', DOCX('ui sop v1'));
  r = await add('a', { type: 'lor', unis: [U.A], writerId: W, allowNoRecommender: true }); const lorTs = r.body.item.id;
  r = await add('a', { type: 'ml', unis: [U.B], writerId: W }); const ml = r.body.item.id;
  await upload('WB', ml, 'ml_v1.pdf', PDF('ml1')); await mv('WB', ml, 'review'); await ap('RC', ml, 1);
  await mv('CA', ml, 'revising', { note: 'Shorter', via: 'whatsapp' }); await upload('WB', ml, 'ml_v2.pdf', PDF('ml2')); await mv('WB', ml, 'review'); await ap('RC', ml, 2);
  r = await add('a', { type: 'lor', unis: [U.B], writerId: W, recommender: 'Prof. QA' }); const lorF = r.body.item.id;
  await upload('WB', lorF, 'lor_qa.docx', DOCX('lorqa')); await mv('WB', lorF, 'review'); await ap('RC', lorF, 1); await mv('CA', lorF, 'recommender', { via: 'phone' }); await mv('CA', lorF, 'final');
  r = await add('a', { type: 'cv', unis: [U.A, U.B], writerId: W }); const cv = r.body.item.id;
  await upload('WB', cv, 'cv_v1.pdf', PDF('cv1')); r = await mv('WB', cv, 'review');
  check('UI set-up: S-5 is S-1 (SOP Drafting v1, LOR To start, ML With student v2, LOR Final, CV In review v1)', r.status === 200);

  /* ----------------------------------------------- LC: the section on S-5 */
  const p = await pageFor('a');
  await openFile(p, 'S5');
  const order = await p.$$eval('#sfRoot section.sf-sec[data-sfsec]', els => els.map(e => e.dataset.sfsec));
  const iU = order.indexOf('unis'), iL = order.indexOf('letters'), iM = order.indexOf('money');
  check('LC-01: Letters & CV sits between Their universities and Orders & money', iL === iU + 1 && iM === iL + 1, order.join(','));
  const links = await p.$$eval('#sfLinks [data-sfgo]', els => els.map(e => e.dataset.sfgo));
  check('LC-01: the section links show Letters & CV between Universities and Orders & money', links.indexOf('letters') === links.indexOf('unis') + 1 && links.indexOf('money') === links.indexOf('letters') + 1, links.join(','));
  const badge = await text(p, '[data-sflb="letters"]');
  check('LC-01: the link carries a count ("1 not started" — the missing LOR and the To start LOR)', /not started/.test(badge), badge);
  const head = await text(p, '#sfs-letters .sf-sh');
  check('LC-02: "Prepared by Glovels staff · approved by a reviewer", "1 of 6 final" with a bar, "+ Add a letter or CV"', /Prepared by Glovels staff · approved by a reviewer/.test(head) && /1 of 6 final/.test(head) && /\+ Add a letter or CV/.test(head) && !!(await p.$('#lxProg i b')), head);
  const ths = await p.$$eval('#lxTable thead th', els => els.map(e => e.textContent.trim()));
  check('LC-03: the columns', ths.join('|') === 'Letter / CV|For|Assigned · reviewer|Status · next step|File|Due', ths.join('|'));
  const rowIds = await p.$$eval('#lxTable tbody tr[data-lxrow]', els => els.map(e => Number(e.dataset.lxrow)));
  check('LC-03: open items first, the Final LOR last among the items', rowIds[rowIds.length - 1] === lorF && rowIds.length === 5, rowIds.join(','));
  const miss = await text(p, '#lxTable tr.lx-miss');
  check('LC-04: the red missing row: LOR · Not started · Missing · nobody is assigned · QA Uni A · Add and assign', /LOR/.test(miss) && /Not started/.test(miss) && /Missing · nobody is assigned/.test(miss) && /QA Uni A/.test(miss) && /Add and assign/.test(miss), miss);
  check('LC-04: the missing row is red', await p.$eval('#lxTable tr.lx-miss .lx-nm', e => getComputedStyle(e).color === 'rgb(185, 58, 42)'));
  const sopRowTxt = await text(p, '#lxTable tr[data-lxrow="' + sop + '"]');
  check('LC-06: the SOP for QA Uni A is due in 6 days (amber)', /in 6 days/.test(sopRowTxt) && await p.$eval('#lxTable tr[data-lxrow="' + sop + '"] .lx-due', e => e.classList.contains('soon')), sopRowTxt);
  const mlRowTxt = await text(p, '#lxTable tr[data-lxrow="' + ml + '"]');
  check('LC-06: the ML for QA Uni B is due in 24 days', /in 24 days/.test(mlRowTxt), mlRowTxt);
  check('UP-01: "No file yet" on the To start LOR, "Final · <date>" on the Final LOR, the file name on hover', /No file yet/.test(await text(p, 'tr[data-lxrow="' + lorTs + '"]'))
    && /Final · \d+ \w+/.test(await text(p, 'tr[data-lxrow="' + lorF + '"] .lx-fl')) && (await p.$eval('tr[data-lxrow="' + sop + '"] .lx-fl a', a => a.title)) === 'qa_draft.docx');
  const U2 = await p.$$eval('#lxTable tr[data-lxrow]', els => Object.fromEntries(els.map(e => [e.dataset.lxrow, (e.querySelector('[data-lx="upload"]') || { textContent: '' }).textContent.trim()])));
  check('UP-02: Upload v1 on To start, v2 on the SOP, v3 on the ML, none on Final', U2[lorTs] === 'Upload v1' && U2[sop] === 'Upload v2' && U2[ml] === 'Upload v3' && U2[lorF] === '', JSON.stringify(U2));
  check('UP-02: the To start button is filled (dark), the SOP’s is not', await p.$eval('tr[data-lxrow="' + lorTs + '"] [data-lx="upload"]', b => b.classList.contains('pri')) && !(await p.$eval('tr[data-lxrow="' + sop + '"] [data-lx="upload"]', b => b.classList.contains('pri'))));
  check('4.2: a Final row shows the writer and "Approved by" the reviewer, as text', /Approved by QA Reviewer C/.test(await text(p, 'tr[data-lxrow="' + lorF + '"]')) && !(await p.$('tr[data-lxrow="' + lorF + '"] select')));
  check('4.2: the line under the table', /Due dates are 10 days before the earliest deadline/.test(await text(p, '#sfs-letters .lx-foot')) && /filed under Documents automatically/.test(await text(p, '#sfs-letters .lx-foot')));
  if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await (await p.$('#sfs-letters')).screenshot({ path: SHOTS + '/lc-section.png' }); }

  /* LC-10: the reviewer list leaves out the writer. */
  const revOpts = await p.$$eval('tr[data-lxrow="' + sop + '"] select[data-lx="reviewer"] option', os => os.map(o => o.textContent));
  check('LC-10: QA Writer B is not in the SOP’s reviewer list', !revOpts.some(o => /QA Writer B/.test(o)) && revOpts.some(o => /QA Reviewer C/.test(o)), revOpts.join('|'));

  /* LC-08 / LC-09: change the writer on the row; Undo. */
  await noToast(p);
  await p.selectOption('tr[data-lxrow="' + sop + '"] select[data-lx="writer"]', String(CA));
  let t = await toastSaid(p);
  check('LC-08: the writer changes on the row, with Undo', /Assigned to QA Counsellor A/.test(t) && /Undo/.test(t), t);
  await until(async () => (await p.$eval('tr[data-lxrow="' + sop + '"] select[data-lx="writer"]', s => s.value)) === String(CA));
  await p.click('#lxUndo');
  await until(async () => (await p.$eval('tr[data-lxrow="' + sop + '"] select[data-lx="writer"]', s => s.value)) === String(W), 5000);
  r = await req('a', 'GET', '/api/staff/student/' + id('S5') + '/items');
  const sopNow = r.body.items.find(x => x.id === sop);
  check('LC-09: Undo — QA Writer B again, the history entry gone', sopNow.writer.id === W && !sopNow.history.some(h => /Assigned to QA Counsellor A/.test(h.what)), JSON.stringify(sopNow.history.map(h => h.what)));

  /* LC-12: Unassigned → dashed amber. */
  await p.selectOption('tr[data-lxrow="' + lorTs + '"] select[data-lx="writer"]', '0');
  await toastSaid(p);
  await until(() => p.$('tr[data-lxrow="' + lorTs + '"] .lx-wr.none'));
  check('LC-12: Unassigned — a dashed amber box, the next step reads "Unassigned"', !!(await p.$('tr[data-lxrow="' + lorTs + '"] .lx-wr.none')) && /Unassigned/.test(await text(p, 'tr[data-lxrow="' + lorTs + '"] .lx-nx'))
    && await p.$eval('tr[data-lxrow="' + lorTs + '"] .lx-wr.none', e => getComputedStyle(e).borderTopStyle === 'dashed'));
  await p.click('#lxUndo').catch(() => {});
  await until(async () => !(await p.$('tr[data-lxrow="' + lorTs + '"] .lx-wr.none')), 5000);

  /* LC-13: the status menu. */
  await p.click('tr[data-lxrow="' + sop + '"] [data-lx="status"]');
  await until(() => p.$('#lxMenu'));
  const menu = await p.$$eval('#lxMenu [data-lxto]', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
  check('LC-13: every status is listed with whose move it is (no With recommender on an SOP)', menu.length === 6 && /To start.*Writer/.test(menu[0]) && /In review.*Reviewer/.test(menu[2]) && /With student.*Student/.test(menu[3]) && /Final.*Done/.test(menu[5]), menu.join(' | '));
  await noToast(p);
  await p.click('#lxMenu [data-lxto="student"]');
  t = await toastSaid(p);
  check('AP-02 (screen): "QA Reviewer C has to approve this version first", the status unchanged', t === 'QA Reviewer C has to approve this version first' && /Drafting/.test(await text(p, 'tr[data-lxrow="' + sop + '"] [data-lx="status"]')), t);
  await p.click('tr[data-lxrow="' + lorTs + '"] [data-lx="status"]');
  await until(() => p.$('#lxMenu'));
  const lorMenu = await p.$$eval('#lxMenu [data-lxto]', els => els.map(e => e.dataset.lxto));
  check('LC-13: a LOR’s menu has With recommender', lorMenu.indexOf('recommender') >= 0);
  await noToast(p);
  await p.click('#lxMenu [data-lxto="review"]');
  t = await toastSaid(p);
  check('AP-01 (screen): "Upload version 1 first"', t === 'Upload version 1 first', t);

  /* LC-14 / LC-15: the panel. */
  await p.click('tr[data-lxrow="' + sop + '"] .lx-nm');
  await until(() => p.$('#lxPanel'));
  const pan = await text(p, '#lxPanel');
  check('LC-14: clicking the row’s name opens the item panel', !!(await p.$('#lxPanel')) && /Statement of purpose/.test(pan));
  check('LC-15: Where it is, status, next step, due date, the next-step buttons, Assigned to, Reviewer, Used for, Versions and history, Comments',
    ['WHERE IT IS', 'Status', 'Next step', 'Due', 'Send to QA Reviewer C for review', 'ASSIGNED TO', 'REVIEWER', 'USED FOR', 'VERSIONS AND HISTORY', 'COMMENTS'].every(w => pan.toUpperCase().indexOf(w.toUpperCase()) >= 0)
    && /10 days before the earliest deadline/.test(pan) && /The reviewer cannot be the person writing it/.test(pan), pan.slice(0, 600));
  check('LC-15: the life steps — To start, Drafting, In review, With student, Final (no With recommender on an SOP)', (await p.$$eval('#lxPanel .lx-life div', d => d.map(x => x.textContent))).join('|') === 'To start|Drafting|In review|With student|Final');
  await shot(p, 'lc-panel');
  await p.keyboard.press('Escape');
  await until(async () => !(await p.$('#lxPanel')));
  check('LC-14: Esc closes it', !(await p.$('#lxPanel')));
  await p.focus('tr[data-lxrow="' + ml + '"]');
  await p.keyboard.press('Enter');
  await until(() => p.$('#lxPanel'));
  check('LC-14 / LY-05: Enter on a focused row opens it', /Motivation letter/.test(await text(p, '#lxPanel')));
  check('4.5: the With student panel offers the student’s answer', /Student approved · mark final/.test(await text(p, '#lxPanel')) && /Student asked for changes/.test(await text(p, '#lxPanel')));
  await p.click('#lxPanel [data-lx="close"]');

  /* LC-16: the due date in the panel. */
  await p.click('tr[data-lxrow="' + sop + '"] .lx-nm');
  await until(() => p.$('#lxDue'));
  await noToast(p);
  await p.fill('#lxDue', istDay(3));
  await p.$eval('#lxDue', e => e.dispatchEvent(new Event('change', { bubbles: true })));
  t = await toastSaid(p);
  await until(async () => /Set by hand/.test(await text(p, '#lxDueHow')));
  check('LC-16: the panel says "Set by hand", the row shows the new date', /Set by hand/.test(await text(p, '#lxDueHow')) && /in 3 days/.test(await text(p, 'tr[data-lxrow="' + sop + '"] .lx-due')), t);
  check('LC-16: history records it', /Due date set by hand/.test(await text(p, '#lxPanel .lx-tl')));
  await p.click('#lxPanel [data-lx="dueauto"]');
  await until(async () => /10 days before the earliest deadline/.test(await text(p, '#lxDueHow')));

  /* LC-17: comments. */
  await p.click('#lxPanel [data-lx="comment"]');
  check('LC-17: an empty comment is not added', /Write the comment first/.test(await text(p, '#lxCmtSaid')));
  await p.fill('#lxCmt', 'Please name the programme in paragraph 1.');
  await p.click('#lxPanel [data-lx="comment"]');
  await until(async () => /Please name the programme/.test(await text(p, '#lxPanel .lx-cl')));
  const cm = await text(p, '#lxPanel .lx-cl li');
  check('LC-17: the comment shows with its author and "today"', /Glovels Admin/.test(cm) && /today/.test(cm) && /Please name the programme/.test(cm), cm);

  /* UP-12 + UP-08: upload from the panel; a PNG refused before it travels. */
  const tmp = '/tmp/lc-ui-files'; fs.mkdirSync(tmp, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'qa_photo.png'), PNG);
  fs.writeFileSync(path.join(tmp, 'qa_draft.docx'), DOCX('ui sop v2'));
  fs.writeFileSync(path.join(tmp, 'qa_big.pdf'), Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(11 * 1024 * 1024, 32)]));
  const pickFile = async (sel, file) => { const ch = p.waitForEvent('filechooser'); await p.click(sel); await (await ch).setFiles(file); };
  /* The uploads are tried on the ML (With student): an admin uploading the
     SOP would then be its uploader, and could not send it back below. */
  await p.click('#lxPanel [data-lx="close"]');
  await p.click('tr[data-lxrow="' + ml + '"] .lx-nm');
  await until(async () => /Motivation letter/.test(await text(p, '#lxPanel')));
  await noToast(p);
  await pickFile('#lxPanel [data-lx="upload"]', path.join(tmp, 'qa_photo.png'));
  t = await toastSaid(p);
  check('UP-08 / MW-16: a PNG — "Upload a PDF or Word file", nothing changes', t === 'Upload a PDF or Word file', t);
  await noToast(p);
  await pickFile('#lxPanel [data-lx="upload"]', path.join(tmp, 'qa_big.pdf'));
  t = await toastSaid(p);
  check('UP-09 (screen): over 10 MB — "The file is over 10 MB"', t === 'The file is over 10 MB', t);
  await pickFile('#lxPanel [data-lx="upload"]', path.join(tmp, 'qa_draft.docx'));
  await until(async () => /Version 3 uploaded/.test(await text(p, '#lxToast')), 8000);
  t = await text(p, '#lxToast');
  check('UP-12 / UP-06: upload from the panel — same result as the row (v3, back to Revising, Undo offered)', /Version 3 uploaded · back to Revising; it needs QA Reviewer C’s approval again/.test(t) && /Undo/.test(t), t);
  await until(async () => /Version 3 uploaded · qa_draft.docx/.test(await text(p, '#lxPanel .lx-tl')));
  check('UP-12: history "Version 3 uploaded · qa_draft.docx"; the row shows v3 and Revising', /Version 3 uploaded · qa_draft.docx/.test(await text(p, '#lxPanel .lx-tl')) && /v3/.test(await text(p, 'tr[data-lxrow="' + ml + '"] .lx-fl')) && /Revising/.test(await text(p, 'tr[data-lxrow="' + ml + '"] [data-lx="status"]')));
  await p.click('#lxUndo').catch(() => {});
  await until(async () => /With student/.test(await text(p, 'tr[data-lxrow="' + ml + '"] [data-lx="status"]')), 5000);
  check('UP-07 (screen): Undo puts the ML back With student at v2', /With student/.test(await text(p, 'tr[data-lxrow="' + ml + '"] [data-lx="status"]')) && /v2/.test(await text(p, 'tr[data-lxrow="' + ml + '"] .lx-fl')));
  /* The writer uploads v2 of the SOP (it is theirs to upload); the admin sends it from the panel. */
  await upload('WB', sop, 'qa_draft_v2.docx', DOCX('ui sop v2'));
  await p.click('#lxPanel [data-lx="close"]');
  await openFile(p, 'S5');
  await p.click('tr[data-lxrow="' + sop + '"] .lx-nm');
  await until(() => p.$('#lxPanel [data-act="send"]'));

  /* AP-03 from the panel; then the send-back dialog (as admin, who did not write it). */
  await p.click('#lxPanel [data-act="send"]');
  await until(async () => /In review/.test(await text(p, 'tr[data-lxrow="' + sop + '"] [data-lx="status"]')));
  check('AP-03 (screen): sent for review from the panel — In review', /In review/.test(await text(p, 'tr[data-lxrow="' + sop + '"] [data-lx="status"]')));
  await until(async () => /Send back to QA Writer B/.test(await text(p, '#lxPanel')));
  await p.click('#lxPanel [data-act="sendback"]');
  await until(() => p.$('#lxDlg'));
  check('7.6: the dialog "Send back to QA Writer B" with the five quick reasons', /Send back to QA Writer B/.test(await text(p, '#lxDlg')) && (await p.$$('#lxDlg [data-chip]')).length === 5);
  await p.click('#lxDlg [data-dlg="ok"]');
  check('AP-05 / RV-14: empty note — "Say what needs changing"', /Say what needs changing/.test(await text(p, '#lxDlgErr')));
  await p.click('#lxDlg [data-chip="Too long for the limit"]');
  await p.click('#lxDlg [data-dlg="ok"]');
  check('RV-14: a chip alone is not enough', /Say what needs changing/.test(await text(p, '#lxDlgErr')) && !!(await p.$('#lxDlg')));
  await p.type('#lxNote', 'cut paragraph 3.');
  await p.click('#lxDlg [data-dlg="ok"]');
  await until(async () => !(await p.$('#lxDlg')) && /Drafting/.test(await text(p, 'tr[data-lxrow="' + sop + '"] [data-lx="status"]')));
  check('AP-06 (screen): sent back — Drafting; the note is a comment', /Drafting/.test(await text(p, 'tr[data-lxrow="' + sop + '"] [data-lx="status"]')) && /Too long for the limit: cut paragraph 3\./.test(await text(p, '#lxPanel .lx-cl')));
  check('AP-07 (screen): the send button is disabled until a new version is uploaded', await p.$eval('#lxPanel [data-act="send"]', b => b.disabled).catch(() => false) && /Upload the changed version first/.test(await text(p, '#lxPanel .lx-acts')));
  await p.click('#lxPanel [data-lx="close"]');

  /* LC-05: Add and assign on the missing row. */
  await p.click('#lxTable tr.lx-miss [data-lx="addmiss"]');
  await until(() => p.$('#lxDlg'));
  const ty = await p.$eval('#lxAType', s => s.value);
  const ticked = await p.$$eval('#lxAUnis input', is => is.filter(i => i.checked).map(i => i.value));
  check('LC-05: the add dialog opens with LOR chosen and QA Uni A ticked', ty === 'lor' && ticked.length === 1 && ticked[0] === U.A, ty + ' ' + ticked.join(','));
  await p.click('#lxDlg [data-dlg="ok"]');
  check('LC-18: no recommender — "Name the recommender, so two LORs can be told apart."', (await text(p, '#lxDlgErr')) === 'Name the recommender, so two LORs can be told apart.');
  await p.selectOption('#lxAW', String(W));
  const rvA = await p.$$eval('#lxAR option', os => os.map(o => o.textContent));
  check('LC-21: with QA Writer B writing, the reviewer list leaves B out; the default reviewer is chosen', !rvA.some(o => /QA Writer B/.test(o)) && (await p.$eval('#lxAR', s => s.value)) === String(R), rvA.join('|'));
  await p.fill('#lxARec', 'Dr QA Two');
  await p.click('#lxDlg [data-dlg="ok"]');
  await until(async () => !(await p.$('#lxDlg')));
  await until(async () => !(await p.$('#lxTable tr.lx-miss')));
  check('LC-19 (screen): LOR "Dr QA Two" added To start; the missing row is gone', !(await p.$('#lxTable tr.lx-miss')) && /Dr QA Two/.test(await text(p, '#lxTable')), await text(p, '#lxToast'));
  await p.click('#sfs-letters [data-lx="add"]');
  await until(() => p.$('#lxDlg'));
  await p.selectOption('#lxAType', 'cv');
  await p.click('#lxDlg [data-dlg="ok"]');
  check('LC-20: a second Academic CV is refused', (await text(p, '#lxDlgErr')) === 'This student already has an Academic CV here. One CV is used for every application.');
  await p.keyboard.press('Escape');
  await until(async () => !(await p.$('#lxDlg')));

  /* DS-01 … DS-03: Documents on S-5. */
  await p.click('[data-sfgo="docs"]'); await sleep(500);
  const prepRows = await p.$$eval('.sfd-row[data-st="prep"]', els => els.map(e => e.dataset.dockey));
  check('DS-01: the Statement of Purpose and Academic CV rows read "Being prepared"', ['sop', 'cv'].every(k => prepRows.indexOf(k) >= 0), prepRows.join(','));
  const sopDoc = await text(p, '.sfd-row[data-dockey="sop"]');
  check('DS-01: "Being prepared by Glovels · see Letters & CV", amber "Being prepared", "Open in Letters & CV", no Upload', /Being prepared by Glovels · see Letters & CV/.test(sopDoc) && /Open in Letters & CV/.test(sopDoc) && !/\bUpload\b/.test(sopDoc)
    && await p.$eval('.sfd-row[data-dockey="sop"] .sfp', e => e.classList.contains('prep') && /Being prepared/.test(e.textContent)), sopDoc);
  const grp = await text(p, '.sfd-g[data-g="req"] .sfd-gh small') + ' ' + await text(p, '.sfd-g[data-g="str"] .sfd-gh small');
  check('DS-03: the group counts say "being prepared by Glovels"', /being prepared by Glovels/.test(grp), grp);
  const card = await text(p, '[data-card="documents"]');
  check('DS-03: the Documents card counts them as being prepared, not missing', /being prepared by Glovels/.test(card) && !/Statement of Purpose/.test((/missing: ([^·]*)/.exec(card) || ['', ''])[1]), card);
  await p.click('.sfd-row[data-dockey="sop"] .sfd-acts [data-lxgo]');
  await sleep(900);
  const top = await p.$eval('#sfs-letters', e => e.getBoundingClientRect().top);
  check('DS-02: "Open in Letters & CV" scrolls to the section', top > -5 && top < 300, top);
  const jc = await text(p, '[data-card="writing"]');
  check('DS-16: "SOP and LOR" keeps its name; final / total and "N not started · N in progress"', /SOP and LOR/.test(jc) && /1 \/ 6/.test(jc) && /in progress/.test(jc), jc);
  await p.click('[data-sfgo="profile"]'); await sleep(700);
  await p.click('[data-card="writing"]'); await sleep(900);
  const top2 = await p.$eval('#sfs-letters', e => e.getBoundingClientRect().top);
  check('DS-16: the card scrolls to Letters & CV', top2 > -5 && top2 < 300, top2);
  await p.selectOption('#delivKey', 'sop');
  fs.writeFileSync(path.join(tmp, 'finished_sop.pdf'), PDF('finished'));
  await p.setInputFiles('#delivFile', path.join(tmp, 'finished_sop.pdf'));
  await until(async () => /being prepared under Letters & CV/.test(await text(p, '#delivSaid')));
  check('DS-05: Send finished work → "… is being prepared under Letters & CV · upload it there so the reviewer approves it"; nothing uploaded',
    /The Statement of Purpose is being prepared under Letters & CV · upload it there so the reviewer approves it/.test(await text(p, '#delivSaid'))
    && (() => { const d = D(); const n = d.prepare("SELECT COUNT(*) AS n FROM documents WHERE student_id = ? AND doc_key = 'sop'").get(id('S5')).n; d.close(); return n === 0; })(), await text(p, '#delivSaid'));
  await shot(p, 'lc-docs');

  /* PS-10: plain text everywhere (S-1 carries the markup in a recommender and a comment). */
  await openFile(p, 'S1');
  const xs = await p.$$eval('#sfs-letters img', els => els.length);
  check('PS-10: markup in a recommender name shows as text; no image, no pop-up', xs === 0 && /<b>x<\/b><img src=x onerror=alert\(1\)>/.test(await text(p, '#lxTable')));
  await p.click('#lxTable tr[data-lxrow="' + X.cv1 + '"] .lx-nm');
  await until(() => p.$('#lxPanel'));
  check('PS-10: markup in a comment shows as text', (await p.$$('#lxPanel img')).length === 0 && /<img src=x onerror=alert\(1\)> <b>x<\/b>/.test(await text(p, '#lxPanel .lx-cl')));
  await p.keyboard.press('Escape');

  /* DS-04 / LC-24 / LC-25: S-2 has nothing. */
  await openFile(p, 'S2');
  check('DS-04: S-2’s rows are exactly as today (Upload, nothing being prepared)', !(await p.$('.sfd-row[data-st="prep"]')) && /Upload/.test(await text(p, '.sfd-row[data-dockey="sop"]')), await text(p, '.sfd-row[data-dockey="sop"]'));
  const em = await text(p, '#sfs-letters');
  check('LC-24: "No letters or CV yet", with "Start the Academic CV" and "Start a general SOP"', /No letters or CV yet/.test(em) && /Start the Academic CV/.test(em) && /Start a general SOP/.test(em), em);
  check('DS-17: the "SOP and LOR" card keeps today’s text on S-2', /SOP: .* · LOR: /.test(await text(p, '[data-card="writing"]')), await text(p, '[data-card="writing"]'));
  await p.click('#sfs-letters [data-lx="start"][data-type="cv"]');
  await until(() => p.$('#lxTable tr[data-lxrow]'), 8000);
  const cvRow = await text(p, '#lxTable tr[data-lxrow]');
  check('LC-25: a CV item, General, assigned to the counsellor, with the default reviewer, "No date yet"', /Academic CV/.test(cvRow) && /General/.test(cvRow) && /No date yet/.test(cvRow)
    && (await p.$eval('#lxTable tr[data-lxrow] select[data-lx="writer"]', s => s.value)) === String(CA) && (await p.$eval('#lxTable tr[data-lxrow] select[data-lx="reviewer"]', s => s.value)) === String(R), cvRow);
  await until(() => p.$('.sfd-row[data-dockey="cv"][data-st="prep"]'), 6000);
  check('the CV row in Documents now reads Being prepared (the file was redrawn)', !!(await p.$('.sfd-row[data-dockey="cv"][data-st="prep"]')));

  /* UP-11 / S-4. */
  await openFile(p, 'S4');
  check('UP-11 (screen): S-4’s LOR is Final and its file is on the LOR row in Documents', /Final/.test(await text(p, '#lxTable tr[data-lxrow="' + X.lor4 + '"]')) && /qa_signed\.pdf/.test(await text(p, '.sfd-row[data-dockey="lor"]')));
  check('UP-11: a Final item has no upload button', !(await p.$('#lxTable tr[data-lxrow="' + X.lor4 + '"] [data-lx="upload"]')));

  /* PS-05: the counsellor's own view. */
  const pc = await pageFor('CA');
  await openFile(pc, 'S5');
  check('PS-05 (screen): QA Counsellor A sees the writer and reviewer controls', (await pc.$$('#lxTable select[data-lx="writer"]')).length >= 3 && !!(await pc.$('#sfs-letters [data-lx="add"]')));
  await pc.context().close();
  r = await req('SD', 'GET', '/api/staff/student/' + id('S5'));
  check('PS-04: QA Staff D cannot open S-5’s file', r.status === 403);

  /* LY-01 / LY-02 / LY-04: widths. */
  const noSide = pg => pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  for (const w of [1920, 1440, 1366, 1280, 1024]) {
    const pw = await pageFor('a', w);
    await openFile(pw, 'S5');
    const ok1 = await noSide(pw);
    const overL = await pw.$$eval('#lxTable tr[data-lxrow] td', tds => tds.filter(td => td.scrollWidth > td.clientWidth + 2).map(td => td.cellIndex + ':' + td.scrollWidth + '/' + td.clientWidth));
    const over = overL.length;
    const inCard = await pw.$eval('#sfs-letters .lx-scroll', e => getComputedStyle(e).overflowX === 'auto');
    check('LY-01/02: ' + w + ' px — no sideways page scroll; nothing spills out of its cell; the table scrolls inside its card if it must', ok1 && over === 0 && inCard, 'page ' + ok1 + ', spilling cells ' + overL.join(' '));
    if (SHOTS) await (await pw.$('#sfs-letters')).screenshot({ path: SHOTS + '/lc-' + w + '.png' });
    await pw.click('#lxTable tr[data-lxrow] .lx-nm');
    await until(() => pw.$('#lxPanel'));
    const pr = await pw.$eval('#lxPanel', e => { const b = e.getBoundingClientRect(); return b.left >= 0 && b.right <= window.innerWidth + 1; });
    check('LY-04: ' + w + ' px — the item panel fits the window', pr);
    await pw.context().close();
  }

  /* RG-02: the five tabs and every section link still work. */
  await openFile(p, 'S5');
  let linksOk = true; const bad = [];
  for (const k of ['profile', 'docs', 'unis', 'letters', 'money', 'drafts']) {
    await p.click('[data-sfgo="' + k + '"]'); await sleep(1200);
    const tp = await p.$eval('#sfs-' + k, e => { const b = e.getBoundingClientRect(); return b.top < 500 || (b.top < window.innerHeight && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4); }).catch(() => false);
    if (!tp) { linksOk = false; bad.push(k); }
  }
  check('RG-02: every section link scrolls to its section, Letters & CV included', linksOk, bad.join(','));
  let tabsOk = true;
  for (const k of ['comments', 'tasks', 'activity', 'chat', 'file']) {
    await p.click('.sf-deck .tab[data-t="' + k + '"]'); await sleep(250);
    if (await p.$eval('.sf-deck .tab[data-t="' + k + '"]', b => b.getAttribute('aria-selected')) !== 'true') tabsOk = false;
  }
  check('RG-02: the five tabs work', tabsOk);

  /* Organisation → Settings: the default reviewer (section 2). */
  await p.goto(BASE + '/admin.html');
  await p.click('.otab[data-o="settings"]').catch(() => {});
  await until(async () => (await p.$$('#lxDefRev option')).length > 2, 10000);
  check('2: Organisation shows the default reviewer, QA Reviewer C chosen', (await p.$eval('#lxDefRev', s => s.options[s.selectedIndex].textContent)) === 'QA Reviewer C');
  await p.selectOption('#lxDefRev', String(CA));
  await p.click('#lxDefSave');
  await until(async () => /Saved/.test(await text(p, '#lxDefSaid')));
  r = await req('a', 'GET', '/api/staff/letters/settings');
  check('2: an admin changes the default reviewer and it is saved', /Saved — QA Counsellor A reviews new letters by default\./.test(await text(p, '#lxDefSaid')) && r.body.defaultReviewer.id === CA, await text(p, '#lxDefSaid'));
  await req('a', 'PUT', '/api/staff/letters/settings', { defaultReviewerId: R });

  check('UI: no page errors and no browser dialogs', errors.length === 0, errors.join(' | '));
};
