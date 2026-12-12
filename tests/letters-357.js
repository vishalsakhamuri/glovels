/* Patch 357: a university on the shortlist adds its letters (4.6); Create
   items from the shortlist (13); Status in Writing from the letters, the
   pending lines and the cards (section 6). Cases LC-22/23/26/27, DS-10…15,
   DS-18/19. Set-up from tests/letterstest.js. */
const { chromium } = require('playwright');
module.exports = async function c357(T, getBrowser, setBrowser) {
  const { check, id, U, D, PDF, DOCX, BASE, req, upload } = T;
  const W = id('WB'), R = id('RC'), CA = id('CA');
  const items = async t => (await req('a', 'GET', '/api/staff/student/' + id(t) + '/items')).body;
  const addUni = (t, pid) => req('CA', 'POST', '/api/staff/student/' + id(t) + '/shortlist', { id: pid, force: true });
  const mv = (who, it, to, extra) => req(who, 'POST', '/api/staff/items/' + it + '/move', Object.assign({ to }, extra || {}));
  const ap = async (it) => { const x = (await items(T._st[it])).items.find(i => i.id === it); return req('RC', 'POST', '/api/staff/items/' + it + '/approve', { version: x.latest.n }); };
  T._st = {};
  const unisOf = (L, type) => L.items.filter(x => x.type === type).map(x => x.unis.map(u => u.university).sort().join('+'));

  /* ---------------------------------------- LC-22: adding universities */
  let r = await addUni('S7', U.A);
  check('4.6: + Add a university (QA Uni A) answers with what it added', r.status === 200 && r.body.letters && /added SOP, 2 LORs, CV/.test(r.body.letters.message), JSON.stringify(r.body.letters));
  let L7 = await items('S7');
  check('4.6: QA Uni A — an SOP, two LORs and the CV, assigned to the counsellor with the default reviewer, from the shortlist',
    L7.items.length === 4 && L7.items.every(x => x.writer && x.writer.id === CA && x.reviewer && x.reviewer.id === R && x.createdFrom === 'shortlist') && L7.missing.length === 0, JSON.stringify(L7.items.map(x => x.type)));
  r = await addUni('S7', U.B);
  check('4.6: QA Uni B — a motivation letter added; one LOR and the CV extended', /added ML/.test(r.body.letters.message) && /one LOR, CV now also cover QA Uni B|LOR.*CV now also cover QA Uni B/.test(r.body.letters.message), r.body.letters.message);
  L7 = await items('S7');
  check('4.6: after QA Uni B — 5 items, the ML for B, one LOR for A+B, the CV for both', L7.items.length === 5 && unisOf(L7, 'ml')[0] === 'QA Uni B' && unisOf(L7, 'lor').sort().join('|') === 'QA Uni A|QA Uni A+QA Uni B' && unisOf(L7, 'cv')[0] === 'QA Uni A+QA Uni B', JSON.stringify([unisOf(L7, 'lor'), unisOf(L7, 'cv')]));
  const snap = JSON.stringify(L7.items.map(x => [x.id, x.unis.map(u => u.progId)]));
  r = await addUni('S7', U.D);
  const msgD = r.body.letters && r.body.letters.message;
  L7 = await items('S7');
  check('LC-22: QA Uni D — nothing new; the SOP, the ML, one LOR and the CV now also cover QA Uni D', L7.items.length === 5 && /now also cover QA Uni D/.test(msgD) && !/added/.test(msgD)
    && L7.items.filter(x => x.unis.some(u => u.university === 'QA Uni D')).length === 4, msgD);
  check('LC-22: due dates move only if QA Uni D’s deadline is earlier (it is later: the SOP is still due 10 days before QA Uni A)', L7.items.find(x => x.type === 'sop').due.date === T.istDay(6));
  /* LC-23: Undo. */
  r = await req('CA', 'POST', '/api/staff/student/' + id('S7') + '/shortlist-undo', { token: r.body.letters.undo });
  L7 = await items('S7');
  const onList = (await req('a', 'GET', '/api/staff/student/' + id('S7'))).body.shortlist.some(p => String(p.id) === U.D);
  check('LC-23: Undo of the QA Uni D addition — the shortlist and every item as they were', r.status === 200 && !onList && JSON.stringify(L7.items.map(x => [x.id, x.unis.map(u => u.progId)])) === snap, JSON.stringify(r.body));
  r = await req('CA', 'POST', '/api/staff/student/' + id('S7') + '/shortlist-undo', { token: 'x' });
  check('LC-23: a spent undo is refused', r.status === 410);
  /* Review: a university the student had marked is taken onto the list, then Undo — the student's own pick stays. */
  {
    const d = T.D(); const p = d.prepare('SELECT program, university, intakes FROM shortlist WHERE prog_id = ? LIMIT 1').get(U.D) || { program: 'QA', university: 'QA Uni D', intakes: '[]' };
    d.prepare('INSERT OR REPLACE INTO shortlist (student_id, prog_id, program, university, added_by, added_at, intakes) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id('S7'), U.D, p.program, p.university, 'student', new Date().toISOString(), p.intakes || '[]');
    d.close();
    const rr = await addUni('S7', U.D);
    const u2 = await req('CA', 'POST', '/api/staff/student/' + id('S7') + '/shortlist-undo', { token: rr.body.letters && rr.body.letters.undo });
    const still = (await req('a', 'GET', '/api/staff/student/' + id('S7'))).body.shortlist.some(p2 => String(p2.id) === U.D);
    check('LC-23 (review): Undo after taking the student’s own pick onto the list keeps the pick on the shortlist', u2.status === 200 && still, JSON.stringify(u2.body));
    const d2 = T.D(); d2.prepare('DELETE FROM shortlist WHERE student_id = ? AND prog_id = ?').run(id('S7'), U.D); d2.close();
  }
  r = await req('SD', 'POST', '/api/staff/student/' + id('S7') + '/shortlist', { id: U.D });
  check('PS: QA Staff D cannot add to S-7’s list', r.status === 403);

  /* ---------------------------------------- LC-26 / LC-27 on S-2 */
  let L2 = await items('S2');
  check('LC-26 set-up: S-2 has its general CV (LC-25) and no shortlist', L2.items.length === 1 && L2.items[0].type === 'cv' && L2.items[0].due.source === 'none');
  r = await addUni('S2', U.A);
  L2 = await items('S2');
  const cv2 = L2.items.find(x => x.type === 'cv');
  check('LC-26: QA Uni A on S-2 — the CV covers it and gets a due date; an SOP and two LORs are created', cv2.unis.length === 1 && cv2.due.date === T.istDay(6)
    && L2.items.filter(x => x.type === 'sop').length === 1 && L2.items.filter(x => x.type === 'lor').length === 2, JSON.stringify(L2.items.map(x => x.type)));
  const sop2 = L2.items.find(x => x.type === 'sop');
  await upload('CA', sop2.id, 'kept.pdf', PDF('kept work'));
  r = await req('CA', 'DELETE', '/api/staff/student/' + id('S2') + '/shortlist/' + encodeURIComponent(U.A));
  L2 = await items('S2');
  check('LC-27: off the shortlist — off every item; their work is kept; "No date yet"', r.status === 200 && L2.items.every(x => x.unis.length === 0 && x.due.source === 'none')
    && L2.items.find(x => x.id === sop2.id).latest && /No longer for QA Uni A/.test(L2.items.find(x => x.id === sop2.id).history[0].what), JSON.stringify(L2.items.map(x => [x.type, x.unis.length])));

  /* ---------------------------------------- 13: Create items from the shortlist (S-6) */
  {
    const d = D();
    for (const pid of [U.A, U.B]) {
      const p = d.prepare('SELECT * FROM programmes WHERE id = ?').get(pid);
      d.prepare('INSERT OR REPLACE INTO shortlist (student_id, prog_id, program, university, added_by, added_at, intakes) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id('S6'), pid, p.program, p.university, 'office', new Date().toISOString(), p.intakes || '[]');
    }
    d.close();
  }
  let L6 = await items('S6');
  check('13: a student with a shortlist and no items is offered "Create items from the shortlist"; the missing rows are listed', L6.fromShortlist === true && L6.missing.length >= 4, JSON.stringify(L6.missing.map(m => m.type)));
  r = await req('WB', 'POST', '/api/staff/student/' + id('S6') + '/items/from-shortlist', {});
  check('13: only the counsellor or an admin creates them', r.status === 403);
  r = await req('CA', 'POST', '/api/staff/student/' + id('S6') + '/items/from-shortlist', {});
  L6 = await items('S6');
  check('13: created — SOP, ML, 2 LORs (one also for B), CV; nothing missing; the button is gone', r.status === 200 && L6.items.length === 5 && L6.missing.length === 0 && L6.fromShortlist === false, JSON.stringify(L6.items.map(x => x.type + ':' + x.unis.length)));
  r = await req('CA', 'POST', '/api/staff/student/' + id('S6') + '/items/from-shortlist', {});
  check('13: once only', r.status === 409);

  /* ---------------------------------------- DS-10 … DS-13: Status in Writing */
  await req('a', 'PUT', '/api/staff/student/' + id('S7') + '/stage', { to: 'writing', reason: 'QA set-up' });
  const st7 = async () => (await req('a', 'GET', '/api/staff/student/' + id('S7'))).body.stage7;
  let s7 = await st7();
  check('DS-10: Status in Writing "Drafting", "Automatic · from the letters"', s7.stageKey === 'writing' && s7.status.key === 'drafting' && s7.status.source === 'auto' && s7.status.from === 'the letters', JSON.stringify(s7.status));
  L7 = await items('S7');
  for (const it of L7.items) T._st[it.id] = 'S7';
  for (const it of L7.items) {
    await upload('CA', it.id, 'ds.pdf', PDF('ds ' + it.id));
    await mv('CA', it.id, 'review');
    await ap(it.id);
  }
  s7 = await st7();
  check('DS-11: every open item With student → "With student for review"', s7.status.key === 'review' && s7.status.label === 'With student for review', JSON.stringify(s7.status));
  const board = (await req('a', 'GET', '/api/staff/students/board')).body.students.find(x => x.id === id('S7'));
  check('DS-19: the Students list shows the same Writing status', board && board.stage7 && board.stage7.status.key === 'review', JSON.stringify(board && board.stage7 && board.stage7.status));
  L7 = await items('S7');
  for (const it of L7.items.filter(x => x.type === 'lor')) { await req('CA', 'PUT', '/api/staff/items/' + it.id, { recommender: 'Dr ' + it.id }); await mv('CA', it.id, 'recommender', { via: 'phone' }); }
  for (const it of L7.items.filter(x => x.type !== 'lor')) await mv('CA', it.id, 'final', { via: 'phone' });
  s7 = await st7();
  check('6: every open item With recommender → "With recommender"', s7.status.key === 'recommender', JSON.stringify(s7.status));
  r = await req('a', 'PUT', '/api/staff/student/' + id('S7') + '/stage-status', { status: 'drafting', reason: 'QA override' });
  s7 = await st7();
  check('DS-13: an override shows "Override by…"', s7.status.source === 'override' && s7.status.key === 'drafting', JSON.stringify(s7.status));
  r = await req('a', 'PUT', '/api/staff/student/' + id('S7') + '/stage-status', { status: 'auto' });
  s7 = await st7();
  check('DS-13: "Back to automatic" restores the rule', s7.status.source === 'auto' && s7.status.key === 'recommender', JSON.stringify(s7.status));

  /* ---------------------------------------- the screens */
  const browser = getBrowser() || await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  setBrowser(browser);
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addCookies(T.cookie('a').split('; ').filter(Boolean).map(kv => { const i = kv.indexOf('='); return { name: kv.slice(0, i), value: kv.slice(i + 1), url: BASE }; }));
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(e.message));
  const sleep = ms => new Promise(r2 => setTimeout(r2, ms));
  const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };
  const text = (sel) => p.$eval(sel, e => e.innerText.replace(/\s+/g, ' ').trim()).catch(() => '');
  const open = async t => { await p.goto(BASE + '/counsellor.html?student=' + id(t) + '&tab=file'); await until(() => p.$('#sfs-letters'), 12000); await sleep(400); };

  /* DS-14 / DS-15: the pending line on a Writing student with work to do (S-6). */
  await req('a', 'PUT', '/api/staff/student/' + id('S6') + '/stage', { to: 'writing', reason: 'QA set-up' });
  L6 = await items('S6');
  await req('CA', 'PUT', '/api/staff/items/' + L6.items[0].id, { writerId: W });
  await open('S6');
  let pend = await text('#sfPend');
  check('DS-14: "Pending from Glovels staff: N to finish: …" naming up to three items with who and due date; "Open letters & CV"', /Pending from Glovels staff/.test(pend) && /5 to finish: /.test(pend) && /QA Writer B/.test(pend) && /due \d+ \w{3}/.test(pend) && /and 2 more/.test(pend) && /Open letters & CV/.test(pend), pend);
  check('DS-10 (screen): "Automatic · from the letters"', /Automatic · from the letters/.test(await text('#sfBar')), await text('#sfBar'));
  await p.click('#sfPend [data-do="letters"]'); await sleep(900);
  const top = await p.$eval('#sfs-letters', e => e.getBoundingClientRect().top);
  check('DS-14: the button scrolls to Letters & CV', top > -5 && top < 320, top);
  await req('CA', 'PUT', '/api/staff/items/' + L6.items[0].id, { writerId: CA });
  await open('S6');
  pend = await text('#sfPend');
  check('DS-15: every open item the counsellor’s move → "Pending from counsellor"', /Pending from counsellor/.test(pend), pend);
  const sc = await text('[data-card="shortlist"]');
  check('DS-18: the Shortlist card names the universities', /QA Uni A/.test(sc) && /QA Uni B/.test(sc) && /\b2\b/.test(sc), sc);
  check('DS-18: Applications "0 / 2"', /0 \/ 2/.test(await text('[data-card="applications"]')), await text('[data-card="applications"]'));

  /* DS-12: everything final → "Final" and "move the student to Applying". */
  L7 = await items('S7');
  for (const it of L7.items.filter(x => x.status === 'recommender')) await mv('CA', it.id, 'final');
  s7 = await st7();
  check('DS-12: every item Final → Status in Writing "Final"', s7.status.key === 'final', JSON.stringify(s7.status));
  await open('S7');
  pend = await text('#sfPend');
  check('DS-12: the pending line says to move the student to Applying', /move the student to Applying/.test(pend), pend);

  /* Shortlisting pending line. */
  await req('a', 'PUT', '/api/staff/student/' + id('S5') + '/stage', { to: 'shortlist', reason: 'QA set-up' });
  await open('S5');
  pend = await text('#sfPend');
  check('6: Shortlisting — "N on the shortlist. Agree it with the student, then move to Writing — the letters each university asks for are already listed under Letters."', /2 universities on the shortlist\. Agree it with the student, then move to Writing — the letters each university asks for are already listed under Letters\./.test(pend), pend);

  /* 4.6 on the screen: + Add a university (QA Uni D on S-5) → message with Undo. */
  await p.click('#addUni');
  await until(async () => !(await p.$eval('#uniAdd', e => e.hidden)));
  await p.fill('#uniQ', 'QA Uni D');
  await until(() => p.$('[data-uniadd="' + U.D + '"]'), 8000);
  await p.click('[data-uniadd="' + U.D + '"]');
  await until(async () => /now also cover QA Uni D/.test(await text('#lxToast')), 8000);
  const tmsg = await text('#lxToast');
  check('LC-22 (screen): the message lists what was added and extended, with Undo', /QA Uni D is on the list/.test(tmsg) && /Undo/.test(tmsg), tmsg);
  await p.click('#lxUndo');
  await until(async () => /Undone/.test(await text('#lxToast')), 8000);
  await sleep(800);
  const stillD = (await req('a', 'GET', '/api/staff/student/' + id('S5'))).body.shortlist.some(x => String(x.id) === U.D);
  check('LC-23 (screen): Undo takes QA Uni D off the list again', !stillD && /Undone/.test(await text('#lxToast')));
  check('357 screens: no page errors', errors.length === 0, errors.join(' | '));
  await ctx.close();
  void DOCX; void upload;
};
