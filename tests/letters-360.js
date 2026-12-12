/* Patch 360: automatic checks and change highlighting (CK-01…06, RV-09,
   RV-16), the student's view card (VC-01…12), the emails and the daily list
   (NT-04, NT-05), the day-3 task (VC-09). The test files are real Word and
   PDF documents in tests/fixtures/letters. Set-up in tests/letterstest.js. */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
module.exports = async function c360(T, getBrowser, setBrowser) {
  const { check, id, U, D, BASE, req, upload } = T;
  const FX = n => fs.readFileSync(path.join(__dirname, 'fixtures', 'letters', n));
  const W = id('WB'), R = id('RC'), CA = id('CA');
  const add = (t, b) => req('a', 'POST', '/api/staff/student/' + id(t) + '/items', b).then(r => r.body.item.id);
  const mv = (who, it, to, extra) => req(who, 'POST', '/api/staff/items/' + it + '/move', Object.assign({ to }, extra || {}));
  const v = async it => (await req('a', 'GET', '/api/staff/items/' + it)).body.item;
  const ap = async it => req('RC', 'POST', '/api/staff/items/' + it + '/approve', { version: (await v(it)).latest.n });
  const outbox = () => { try { return fs.readdirSync(path.join(T.DIR, 'outbox')); } catch (e) { return []; } };
  const mailTo = (email, after) => outbox().filter(f => f.indexOf(email.replace(/[^a-z0-9@._-]/gi, '_')) >= 0 && !after.includes(f));
  const read = f => fs.readFileSync(path.join(T.DIR, 'outbox', f), 'utf8');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(150); } return false; };

  /* S-10: a profile to check against — 2021–2025, CGPA 8.2, IELTS 7.0. */
  await req('a', 'PUT', '/api/staff/student/' + id('S10') + '/profile', { profile: { d_course: 'B.E. Mechanical', d_uni: 'QA College', d_start: '2021', d_pass: '2025', d_cgpa: '8.2', e_test: 'IELTS', e_score: '7.0' } });
  /* CK-01: an SOP for QA Uni A that names QA Uni B. */
  const sop = await add('S10', { type: 'sop', unis: [U.A], writerId: W, reviewerId: R });
  let r = await upload('WB', sop, 'qa_wrong_uni.docx', FX('qa_wrong_uni.docx'));
  let it = await v(sop);
  const ck = x => (it.checks && it.checks.list || []).map(c => c.state + ':' + c.text).join(' | ');
  check('CK-01: "Names QA Uni B in paragraph 5 · this letter is for QA Uni A"; the words are flagged; it can still be sent and approved',
    /warn:Names QA Uni B in paragraph 5 · this letter is for QA Uni A/.test(ck()) && (it.text.flags || []).includes('QA Uni B'), ck());
  check('CK: the length is within the 1,000-word limit; the years and CGPA match the profile', /ok:6\d\d of 1000 words/.test(ck()) && /ok:Study years match the profile/.test(ck()) && /ok:CGPA matches the profile/.test(ck()), ck());
  check('9: checks for a new version run on upload, so the writer sees them before sending', !!it.checks && it.warnings === 1);
  r = await mv('WB', sop, 'review');
  check('CK-01: a warning does not block sending', r.status === 200);
  let rv = (await req('RC', 'GET', '/api/staff/reviews')).body;
  const row = rv.items.find(x => x.id === sop);
  check('RV-04 / 7.2: the Reviews row says "1 warning"; With a warning counts it', row && row.warnings === 1 && rv.counts.warn >= 1, JSON.stringify(row && row.warnings));
  /* RV-09: version 2 — the changed paragraph is marked. */
  await req('RC', 'POST', '/api/staff/items/' + sop + '/send-back', { note: 'Wrong university named: make it QA Uni A.', version: 1 });
  await upload('WB', sop, 'qa_draft_v2.docx', FX('qa_draft_v2.docx'));
  await mv('WB', sop, 'review');
  it = await v(sop);
  const changed = it.text.paras.filter(p => p.changed).map(p => p.text.slice(0, 40));
  check('RV-09: on version 2 the paragraphs changed since version 1 are marked (and only those)', changed.length === 2 && it.text.paras.length === 6, JSON.stringify(changed));
  check('CK-01 fixed: version 2 names only QA Uni A — no warning', it.warnings === 0, ck());
  /* CK-02: too long. */
  const ml = await add('S10', { type: 'sop', unis: [U.A], writerId: W, reviewerId: R });
  await upload('WB', ml, 'qa_long.docx', FX('qa_long.docx'));
  it = await v(ml);
  check('CK-02: a 1,400-word SOP for a 1,000-word limit — a warning with the word count', /warn:14\d\d of 1000 words/.test(ck()), ck());
  /* CK-03: a CV that names a university. */
  const cv = await add('S10', { type: 'cv', unis: [U.A], writerId: W, reviewerId: R });
  await upload('WB', cv, 'qa_cv_uni.docx', FX('qa_cv_uni.docx'));
  it = await v(cv);
  check('CK-03: a CV that names a university — "Names QA Uni B · one CV is used for every application"', /warn:Names QA Uni (A|B) · one CV is used for every application/.test(ck()), ck());
  /* CK-04: a LOR whose study years differ. */
  const lor = await add('S10', { type: 'lor', unis: [U.A], writerId: W, reviewerId: R, recommender: 'Dr QA Three' });
  await upload('WB', lor, 'qa_lor_years.docx', FX('qa_lor_years.docx'));
  it = await v(lor);
  check('CK-04: "Says 2020–2024 · the profile says 2021–2025"; the recommender’s name is found', /warn:Says 2020–2024 · the profile says 2021–2025/.test(ck()) && /ok:Recommender’s name found/.test(ck()), ck());
  /* CK-05: a scan. */
  const scan = await add('S10', { type: 'lor', unis: [U.A], writerId: W, reviewerId: R, recommender: 'Dr Scan' });
  await upload('WB', scan, 'qa_scan.pdf', FX('qa_scan.pdf'));
  it = await v(scan);
  check('CK-05: a scanned PDF — "Could not read the text of this file", nothing else, no error', it.checks && it.checks.unreadable && it.checks.list.length === 0 && it.text && it.text.unreadable);
  /* CK-06: a fact not on the profile — grey. */
  const s11ml = await add('S11', { type: 'ml', unis: [], writerId: W, reviewerId: R });
  await upload('WB', s11ml, 'qa_text.pdf', FX('qa_text.pdf'));
  it = await v(s11ml);
  check('CK-06: S-11 has no profile — the CGPA and years are grey "cannot be checked" lines, not warnings', /grey:CGPA 8\.2 cannot be checked · not on the profile/.test(ck()) && /grey:Study years 2021–2025 cannot be checked/.test(ck()) && it.warnings === 0, ck());
  check('9: a text PDF is read too', it.text && it.text.paras && it.text.paras.length === 3, JSON.stringify(it.text && it.text.paras && it.text.paras.length));

  /* ------------------------------------------------- VC: the student */
  const s10 = T.made.S10;
  await req('S10', 'POST', '/api/auth/login', { email: s10.email, password: T.PW });
  r = await req('S10', 'GET', '/api/letters');
  check('VC-01: before any approval the student sees no card', r.status === 200 && r.body.cards.length === 0, JSON.stringify(r.body));
  r = await req('S10', 'GET', '/api/letters/' + sop + '/view');
  check('VC-01: … and cannot read the item', r.status === 403);
  const mails0 = outbox();
  r = await ap(sop);
  check('VC-02 set-up: QA Reviewer C approves the S-10 SOP', r.status === 200);
  r = await req('S10', 'GET', '/api/letters');
  let card = r.body.cards.find(c => c.id === sop);
  check('VC-02: a card "Statement of Purpose for QA Uni A · ready to read · version 2 · shared <date>"', card && card.what === 'Statement of Purpose' && card.unis.join() === 'QA Uni A' && card.version === 2 && card.state === 'ready' && !!card.sharedAt, JSON.stringify(card));
  check('VC-02: no notes, reviewer names, checks or history on the card', !/QA Reviewer|warn|Sent back|history|note/i.test(JSON.stringify(r.body)), JSON.stringify(r.body));
  r = await req('S10', 'GET', '/api/letters/' + sop + '/view');
  check('VC-03: View — the approved version’s text, nothing else', r.status === 200 && r.body.version === 2 && r.body.paras.length === 6 && !/QA Reviewer/.test(JSON.stringify(r.body)), JSON.stringify(r.body).slice(0, 200));
  await until(() => mailTo(s10.email, mails0).length > 0, 5000);
  const m1 = mailTo(s10.email, mails0);
  check('NT-05: S-10 gets "Your Statement of Purpose is ready to read"; no notes, reviewer names or checks in it', m1.length === 1 && /Your Statement of Purpose is ready to read/.test(read(m1[0])) && !/QA Reviewer|Wrong university|warning/i.test(read(m1[0])), m1.join(','));
  r = await req('S10', 'POST', '/api/staff/items/' + sop + '/move', { to: 'final', via: 'phone' });
  check('VC-04: a status change resent as the student gets 403', r.status === 403 || r.status === 401, r.status);
  /* VC-05: the student asked for changes. */
  r = await mv('CA', sop, 'revising', { via: 'whatsapp' });
  check('VC-05: "Student asked for changes" with no note — refused', r.status === 422);
  r = await mv('CA', sop, 'revising', { note: 'Mention the robotics club.', via: 'whatsapp' });
  card = (await req('S10', 'GET', '/api/letters')).body.cards.find(c => c.id === sop);
  check('VC-05: Revising; the card keeps the approved version and says "Your counsellor is making the changes you asked for"', r.status === 200 && r.body.item.history[0].what === 'Student asked for changes, via WhatsApp, recorded by QA Counsellor A' && card.state === 'changing' && card.version === 2, JSON.stringify(card));
  /* VC-06: v3, sent, approved — the card shows v3, "Updated", one email. */
  const mails1 = outbox();
  await upload('WB', sop, 'qa_draft.docx', FX('qa_draft.docx'));
  await mv('WB', sop, 'review');
  card = (await req('S10', 'GET', '/api/letters')).body.cards.find(c => c.id === sop);
  check('VC-05: In review again — the card still says the changes are being made', card.state === 'changing' && card.version === 2);
  await ap(sop);
  card = (await req('S10', 'GET', '/api/letters')).body.cards.find(c => c.id === sop);
  await until(() => mailTo(s10.email, mails1).length > 0, 5000);
  const m2 = mailTo(s10.email, mails1);
  check('VC-06: the card shows v3, "Updated <date>"; one email', card.version === 3 && !!card.updatedAt && card.state === 'ready' && m2.length === 1 && /has been updated/.test(read(m2[0])), JSON.stringify(card) + ' ' + m2.length);
  /* VC-07: final, via phone. */
  r = await mv('CA', sop, 'final', { via: 'phone' });
  card = (await req('S10', 'GET', '/api/letters')).body.cards.find(c => c.id === sop);
  const doc = (() => { const d = D(); const x = d.prepare("SELECT filename FROM documents WHERE student_id = ? AND doc_key = 'sop'").all(id('S10')); d.close(); return x; })();
  check('VC-07: "Final · in your Documents"; the file is in Documents; history names the channel and who recorded it', card.state === 'final' && card.inDocuments && doc.length === 1 && r.body.item.history[0].what === 'Student approved, via phone, recorded by QA Counsellor A', JSON.stringify(card));
  /* VC-08: a LOR card shows the text sent to the recommender. */
  await mv('WB', lor, 'review'); await ap(lor);
  r = await req('S10', 'GET', '/api/letters/' + lor + '/view');
  check('VC-08: approving a LOR — its card shows the text that goes to the recommender', r.status === 200 && /I taught the student from 2020–2024/.test(r.body.paras.join(' ')), JSON.stringify(r.body).slice(0, 160));
  /* VC-09: three days With student — the task, and the row. */
  {
    const d = D();
    const row = d.prepare('SELECT data FROM letter_items WHERE id = ?').get(lor);
    const data = JSON.parse(row.data); data.sharedAt = new Date(Date.now() - 3 * 864e5).toISOString();
    d.prepare('UPDATE letter_items SET data = ?, rev = rev + 1 WHERE id = ?').run(JSON.stringify(data), lor);
    d.close();
  }
  await until(() => { const d = D(); const n = d.prepare("SELECT COUNT(*) AS n FROM tasks WHERE student_id = ? AND title LIKE 'Ask %about their Letter of recommendation'").get(id('S10')).n; d.close(); return n === 1; }, 8000);
  const tk = (() => { const d = D(); const x = d.prepare("SELECT * FROM tasks WHERE student_id = ? AND title LIKE 'Ask %'").all(id('S10')); d.close(); return x; })();
  it = await v(lor);
  check('VC-09: after 3 days With student, QA Counsellor A gets a task "Ask QA about their Letter of recommendation"; the row reads "shared 3 days ago"', tk.length === 1 && Number(tk[0].owner_id) === CA && /^Ask QA about their Letter of recommendation$/.test(tk[0].title) && it.next.what === 'shared 3 days ago', JSON.stringify(tk.map(x => x.title)) + ' ' + it.next.what);
  await sleep(3500);
  check('VC-09 (review): the sweep does not change the item (no new rev for a pane someone has open)', (await v(lor)).rev === it.rev, (await v(lor)).rev + ' ' + it.rev);
  check('VC-09: once only', (() => { const d = D(); const n = d.prepare("SELECT COUNT(*) AS n FROM tasks WHERE student_id = ? AND title LIKE 'Ask %'").get(id('S10')).n; d.close(); return n === 1; })());

  /* Review: the student answers — the "Ask …" task closes by itself. */
  await mv('CA', lor, 'recommender', { via: 'phone' });
  await until(() => { const d = D(); const r0 = d.prepare("SELECT status FROM tasks WHERE id = ?").get(tk[0].id); d.close(); return r0 && r0.status === 'done'; }, 8000);
  check('VC-09 (review): once the item leaves With student the "Ask …" task is done', (() => { const d = D(); const r0 = d.prepare("SELECT status FROM tasks WHERE id = ?").get(tk[0].id); d.close(); return r0.status; })() === 'done');
  /* Review: approve, Undo, approve again — one email, not two. */
  {
    const sopU = await add('S10', { type: 'ml', unis: [U.A], writerId: W, reviewerId: R });
    await upload('WB', sopU, 'qa_draft.docx', FX('qa_draft.docx')); await mv('WB', sopU, 'review');
    const before = outbox();
    const a1 = await ap(sopU);
    await req('RC', 'POST', '/api/staff/items/' + sopU + '/undo', { token: a1.body.undo });
    await ap(sopU);
    await sleep(1500);
    const got = mailTo(s10.email, before).filter(f => /Motivation letter/.test(read(f)));
    check('NT-05 (review): approve, Undo, approve again — the student gets one email', got.length === 1, got.join(','));
  }

  /* ------------------------------------------------- VC-10 … VC-12: an agency's student */
  {
    const d = D();
    d.prepare("UPDATE students SET role = 'partner' WHERE id IN (?, ?)").run(id('P1'), id('P2'));
    d.prepare('UPDATE students SET partner_id = ? WHERE id = ?').run(id('P1'), id('S11'));
    d.close();
  }
  await req('P1', 'POST', '/api/auth/login', { email: T.made.P1.email, password: T.PW });
  await req('P2', 'POST', '/api/auth/login', { email: T.made.P2.email, password: T.PW });
  await req('S11', 'POST', '/api/auth/login', { email: T.made.S11.email, password: T.PW });
  const mails2 = outbox();
  await mv('WB', s11ml, 'review');
  r = await ap(s11ml);
  check('VC-10 set-up: approve the ML of S-11, a student QA Partner P added', r.status === 200);
  await until(() => mailTo(T.made.P1.email, mails2).length > 0, 5000);
  r = await req('S11', 'GET', '/api/letters');
  check('VC-10: no card for the student', r.status === 200 && r.body.cards.length === 0, JSON.stringify(r.body));
  check('VC-10: no email to the student; the agency gets it', mailTo(T.made.S11.email, mails2).length === 0 && mailTo(T.made.P1.email, mails2).length === 1 && /Motivation letter is ready to read/.test(read(mailTo(T.made.P1.email, mails2)[0])) && /QA Student Eleven/.test(read(mailTo(T.made.P1.email, mails2)[0])), mailTo(T.made.P1.email, mails2).join(','));
  r = await req('P1', 'GET', '/api/partner/student/' + id('S11'));
  check('VC-10: the card is on the student in QA Partner P’s portal', r.status === 200 && (r.body.letters || []).some(c => c.id === s11ml && c.state === 'ready'), JSON.stringify(r.body.letters));
  r = await req('P1', 'GET', '/api/partner/letters/' + s11ml + '/view');
  check('VC-10: … and QA Partner P can read it', r.status === 200 && r.body.paras.length === 3);
  r = await req('P2', 'GET', '/api/partner/letters/' + s11ml + '/view');
  const r2 = await req('P2', 'GET', '/api/partner/student/' + id('S11'));
  check('VC-11: a second agency cannot see it', r.status === 403 && r2.status === 404, r.status + ' ' + r2.status);
  r = await req('S11', 'GET', '/api/letters/' + s11ml + '/view');
  check('PS-08: the agency’s student cannot read it either', r.status === 403);
  r = await mv('CA', s11ml, 'final', { via: 'partner' });
  const pc = (await req('P1', 'GET', '/api/partner/student/' + id('S11'))).body.letters.find(c => c.id === s11ml);
  check('VC-12: "Student approved, via partner agency, recorded by QA Counsellor A"; the agency’s card reads Final', r.body.item.history[0].what === 'Student approved, via partner agency, recorded by QA Counsellor A' && pc.state === 'final', JSON.stringify(pc));

  /* ------------------------------------------------- NT-04: the morning list */
  const rc = T.made.RC.email.replace(/[^a-z0-9@._-]/gi, '_');
  const rcMails = outbox().filter(f => f.indexOf(rc) >= 0 && /waiting for your review/i.test(read(f)));
  check('NT-04: QA Reviewer C gets one email listing what is waiting, oldest first; not one per item', rcMails.length === 1 && /waiting for your review/.test(read(rcMails[0])), rcMails.join(',') + rc);
  if (rcMails.length) {
    const body = read(rcMails[0]);
    const lines = body.split('\n').filter(l => /^- /.test(l));
    check('NT-04: oldest first — the waiting days never go up down the list', lines.length >= 1 && lines.every((l, i) => { if (!i) return true; const a = (/waiting (\d+) days?/.exec(lines[i - 1]) || [0, 0])[1], b = (/waiting (\d+) days?/.exec(l) || [0, 0])[1]; return Number(a) >= Number(b); }), lines.length);
  }

  /* ------------------------------------------------- section 13 and Documents (regression run) */
  {
    /* S-12 is already in Applying with no letters: adding a university creates nothing. */
    const d = D(); d.prepare('UPDATE students SET counsellor_id = ?, stage7 = ? WHERE id = ?').run(CA, JSON.stringify({ key: 'applying', status: { key: 'prep', source: 'manual' }, v: 1 }), id('S12')); d.close();
    let rr = await req('CA', 'POST', '/api/staff/student/' + id('S12') + '/shortlist', { id: U.A, force: true });
    const n12 = (await req('a', 'GET', '/api/staff/student/' + id('S12') + '/items')).body.items.length;
    check('13: a student already past Shortlisting with no letters — adding a university creates none (the office uses "Create items from the shortlist")', rr.status === 200 && !rr.body.letters && n12 === 0, JSON.stringify(rr.body.letters) + ' ' + n12);
    /* S-13 is new: the CV item is created, but nobody has started it, so a finished CV can still go onto Documents. */
    const d2 = D(); d2.prepare('UPDATE students SET counsellor_id = ? WHERE id = ?').run(CA, id('S13')); d2.close();
    rr = await req('CA', 'POST', '/api/staff/student/' + id('S13') + '/shortlist', { id: U.A, force: true });
    const items13 = (await req('a', 'GET', '/api/staff/student/' + id('S13') + '/items')).body.items;
    const cv13 = items13.find(x => x.type === 'cv');
    check('4.6: a new student — adding a university creates the CV item (To start)', !!cv13 && cv13.status === 'tostart', JSON.stringify(items13.map(x => x.type + ':' + x.status)));
    rr = await T.docUpload('CA', id('S13'), 'cv', 'own_cv.pdf', T.PDF('own cv'));
    check('Documents: a CV item nobody has started does not stop a finished CV going onto Documents', rr.status === 200, rr.status + ' ' + JSON.stringify(rr.body).slice(0, 160));
    const up13 = await upload('CA', cv13.id, 'qa_cv_uni.docx', FX('qa_cv_uni.docx'));
    check('set-up: QA Counsellor A (the writer) uploads version 1', up13.status === 200, up13.status + ' ' + JSON.stringify(up13.body).slice(0, 120));
    rr = await T.docUpload('CA', id('S13'), 'cv', 'own_cv2.pdf', T.PDF('own cv 2'));
    check('DS-05: once a version is uploaded, a CV sent to Documents is refused ("… is being prepared under Letters & CV")', rr.status === 409 && /being prepared under Letters & CV/.test(rr.body.error || ''), rr.status);
  }

  /* ------------------------------------------------- the screens */
  const browser = getBrowser() || await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  setBrowser(browser);
  const errors = [];
  const pageFor = async (who) => {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await ctx.addCookies(T.cookie(who).split('; ').filter(Boolean).map(kv => { const i = kv.indexOf('='); return { name: kv.slice(0, i), value: kv.slice(i + 1), url: BASE }; }));
    await ctx.route(/fonts\.(googleapis|gstatic)/, rr => rr.fulfill({ status: 200, body: '' }));
    const p = await ctx.newPage();
    p.on('pageerror', e => errors.push(who + ': ' + e.message));
    p.on('dialog', d => { errors.push('dialog ' + d.message()); d.dismiss(); });
    return p;
  };
  const text = (p, sel) => p.$eval(sel, e => e.innerText.replace(/\s+/g, ' ').trim()).catch(() => '');
  /* VC-02 / VC-03 on the student's home page. */
  const ps = await pageFor('S10');
  await ps.goto(BASE + '/dashboard.html');
  await until(() => ps.$('#lcCards'), 12000);
  const cs = await text(ps, '#lettersSec');
  check('VC-02 (screen): the student’s home page — "Statement of Purpose for QA Uni A" Final · in your Documents; the LOR ready to read; View', /Statement of Purpose for QA Uni A/.test(cs) && /Final · in your Documents/.test(cs) && /Ready to read · version 1/.test(cs) && /View/.test(cs), cs);
  await ps.click('[data-lcview="' + lor + '"]');
  await until(() => ps.$('#lcView .lc-paper'));
  const vtext = await text(ps, '#lcView');
  check('VC-03 (screen): View shows the letter; no download, print, edit or comment controls; "Questions or changes? Message your counsellor."', /I taught the student/.test(vtext) && /Questions or changes\? Message your counsellor\./.test(vtext)
    && (await ps.$$('#lcView button')).length === 1 && !(await ps.$('#lcView a[download], #lcView textarea, #lcView input')) && (await ps.$eval('#lcView .lc-f a', a => a.getAttribute('href'))) === 'messages.html', vtext.slice(0, 200));
  await ps.keyboard.press('Escape');
  check('VC-03: Esc closes it', !(await ps.$('#lcView')));
  /* VC-10 (screen): the agency's portal. */
  const pp = await pageFor('P1');
  await pp.goto(BASE + '/partner.html');
  await until(() => pp.evaluate(() => typeof openStudent === 'function'), 12000);
  await pp.evaluate(id2 => openStudent(id2), id('S11'));
  await until(() => pp.$('#lettersCard'), 8000);
  check('VC-10 (screen): the card on the student in the agency’s portal', /Motivation letter/.test(await text(pp, '#lettersCard')) && /Final/.test(await text(pp, '#lettersCard')), await text(pp, '#lettersCard'));
  /* RV-09 / RV-16 on the review pane: the switch, and A still works. */
  const sop2 = await add('S10', { type: 'sop', unis: [U.A], writerId: W, reviewerId: R });
  await upload('WB', sop2, 'qa_draft.docx', FX('qa_draft.docx')); await mv('WB', sop2, 'review');
  await req('RC', 'POST', '/api/staff/items/' + sop2 + '/send-back', { note: 'Tighten paragraph 3, please.', version: 1 });
  await upload('WB', sop2, 'qa_draft_v2.docx', FX('qa_draft_v2.docx')); await mv('WB', sop2, 'review');
  const pr = await pageFor('RC');
  await pr.goto(BASE + '/letters.html?v=reviews&item=' + sop2);
  await until(() => pr.$('#wkPaper'), 12000);
  check('RV-09 (screen): version 2 — the paragraph changed since version 1 is highlighted (one in this file), the others are not', (await pr.$$('#wkPaper p.chg')).length === 1 && (await pr.$$('#wkPaper p')).length === 6 && !!(await pr.$('#wkDiff')));
  check('CK (screen): the Checks list in the pane', /Study years match the profile/.test(await text(pr, '#wkChecks')), await text(pr, '#wkChecks'));
  check('8.5 / 7.4: "Since the last version" shows the reviewer’s own note', /Tighten paragraph 3/.test(await text(pr, '#wkPane')));
  await pr.click('#wkDiff');
  check('RV-09: the switch hides the highlight', await pr.$eval('#wkPaper', e => e.classList.contains('nodiff')));
  await pr.keyboard.press('a');
  await until(async () => (await v(sop2)).status === 'student', 8000);
  check('RV-16: after ticking the switch, A still approves', (await v(sop2)).status === 'student');
  /* CK-01 (screen): the flagged words are highlighted. */
  const sop3 = await add('S10', { type: 'sop', unis: [U.A], writerId: W, reviewerId: R });
  await upload('WB', sop3, 'qa_wrong_uni.docx', FX('qa_wrong_uni.docx')); await mv('WB', sop3, 'review');
  await pr.goto(BASE + '/letters.html?v=reviews&item=' + sop3);
  await until(() => pr.$('#wkPaper'), 12000);
  check('CK-01 (screen): "QA Uni B" is highlighted in the document; the warning is listed; Approve is still offered', (await pr.$$eval('#wkPaper mark', ms => ms.map(m => m.textContent))).includes('QA Uni B') && /Names QA Uni B in paragraph 5/.test(await text(pr, '#wkChecks')) && !!(await pr.$('#wkPane [data-wka="approve"]')));
  if (process.env.LC_SHOTS) await pr.screenshot({ path: process.env.LC_SHOTS + '/rv-checks.png' });
  /* CK-05 (screen) */
  await pr.goto(BASE + '/letters.html?v=reviews');
  check('360 screens: no page errors', errors.length === 0, errors.join(' | '));
  await ps.context().close(); await pp.context().close(); await pr.context().close();
};
