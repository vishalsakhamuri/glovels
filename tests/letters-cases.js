/* Patch 356: the cases of tests/letterstest.js (set-up there). */
module.exports = async function cases(T, getBrowser, setBrowser) {
  const { req, upload, check, id, U, D, PDF, DOCX, PNG, BIG, istDay } = T;
  const items = async (who, t) => (await req(who, 'GET', '/api/staff/student/' + id(t) + '/items')).body;
  const add = (who, t, b) => req(who, 'POST', '/api/staff/student/' + id(t) + '/items', b);
  const move = (who, it, to, extra) => req(who, 'POST', '/api/staff/items/' + it + '/move', Object.assign({ to }, extra || {}));
  const put = (who, it, b) => req(who, 'PUT', '/api/staff/items/' + it, b);
  const approve = async (who, it) => { const cur = await one(it); return req(who, 'POST', '/api/staff/items/' + it + '/approve', { version: cur.latest && cur.latest.n }); };
  const one = async (itemId, who) => {
    const d = D(); const row = d.prepare('SELECT student_id FROM letter_items WHERE id = ?').get(itemId); d.close();
    const st = Object.keys(T.made).find(t => T.made[t].id === Number(row.student_id));
    return (await items(who || 'a', st)).items.find(x => x.id === itemId);
  };
  const W = id('WB'), R = id('RC'), CA = id('CA');

  /* ---------------------------------------------------------------- set-up */
  let r;
  /* S-1: SOP Drafting v1; LOR To start (no recommender yet); ML With student v2;
     LOR "Prof. QA" Final; CV In review v1. Writer QA Writer B on all of them. */
  r = await add('a', 'S1', { type: 'sop', unis: [U.A], writerId: W });
  check('set-up: add the S-1 SOP', r.status === 200 && r.body.item && r.body.item.reviewer && r.body.item.reviewer.id === R, JSON.stringify(r.body).slice(0, 200));
  const sop1 = r.body.item.id;
  check('set-up: a new item starts To start, reviewer pre-filled with the default reviewer', r.body.item.status === 'tostart');
  r = await upload('WB', sop1, 'qa_draft.docx', DOCX('S-1 SOP v1'));
  check('set-up: S-1 SOP v1 → Drafting', r.status === 200 && r.body.item.status === 'drafting', JSON.stringify(r.body).slice(0, 200));

  r = await add('a', 'S1', { type: 'lor', unis: [U.A], writerId: W, allowNoRecommender: true });
  const lorS1 = r.body.item.id;
  check('set-up: S-1 LOR To start, "Recommender not set"', r.body.item.name === 'Recommender not set', r.body.item && r.body.item.name);

  r = await add('a', 'S1', { type: 'ml', unis: [U.B], writerId: W });
  const ml1 = r.body.item.id;
  await upload('WB', ml1, 'ml_v1.pdf', PDF('ml v1'));
  await move('WB', ml1, 'review');
  await approve('RC', ml1);
  await move('CA', ml1, 'revising', { note: 'Shorter please', via: 'whatsapp' });
  await upload('WB', ml1, 'ml_v2.pdf', PDF('ml v2'));
  await move('WB', ml1, 'review');
  r = await approve('RC', ml1);
  check('set-up: S-1 ML With student at v2 (approved), one round with the student', r.status === 200 && r.body.item.status === 'student' && r.body.item.latest.n === 2 && r.body.item.rounds === 1, JSON.stringify(r.body).slice(0, 240));

  r = await add('a', 'S1', { type: 'lor', unis: [U.B], writerId: W, recommender: 'Prof. QA' });
  const lorQA = r.body.item.id;
  await upload('WB', lorQA, 'lor_qa.docx', DOCX('lor qa'));
  await move('WB', lorQA, 'review'); await approve('RC', lorQA);
  await move('CA', lorQA, 'recommender', { via: 'phone' });
  r = await move('CA', lorQA, 'final');
  check('set-up: S-1 LOR "Prof. QA" Final', r.status === 200 && r.body.item.status === 'final', JSON.stringify(r.body).slice(0, 200));

  r = await add('a', 'S1', { type: 'cv', unis: [U.A, U.B], writerId: W });
  const cv1 = r.body.item.id;
  await upload('WB', cv1, 'cv_v1.pdf', PDF('cv v1'));
  r = await move('WB', cv1, 'review');
  check('set-up: S-1 CV In review v1', r.status === 200 && r.body.item.status === 'review', JSON.stringify(r.body).slice(0, 200));

  /* S-3: SOP In review v3, 5 days late (QA Uni C closes in 5 days). */
  r = await add('a', 'S3', { type: 'sop', unis: [U.C], writerId: W });
  const sop3 = r.body.item.id;
  for (let v = 1; v <= 3; v++) {
    await upload('WB', sop3, 'sop3_v' + v + '.docx', DOCX('s3 v' + v));
    if (v < 3) { await move('WB', sop3, 'review'); await req('RC', 'POST', '/api/staff/items/' + sop3 + '/send-back', { note: 'Round ' + v + ': tighten the opening.', version: v }); }
  }
  r = await move('WB', sop3, 'review');
  check('set-up: S-3 SOP In review at v3', r.status === 200 && r.body.item.status === 'review' && r.body.item.latest.n === 3, JSON.stringify(r.body).slice(0, 200));

  /* S-4: SOP Final; LOR With recommender. */
  r = await add('a', 'S4', { type: 'sop', unis: [U.A], writerId: W }); const sop4 = r.body.item.id;
  await upload('WB', sop4, 'sop4.pdf', PDF('s4')); await move('WB', sop4, 'review'); await approve('RC', sop4);
  r = await move('CA', sop4, 'final', { via: 'meeting' });
  check('set-up: S-4 SOP Final', r.status === 200 && r.body.item.status === 'final', JSON.stringify(r.body).slice(0, 200));
  r = await add('a', 'S4', { type: 'lor', unis: [U.A], writerId: W, recommender: 'Dr Four' }); const lor4 = r.body.item.id;
  await upload('WB', lor4, 'lor4.pdf', PDF('l4')); await move('WB', lor4, 'review'); await approve('RC', lor4);
  r = await move('CA', lor4, 'recommender', { via: 'conversation' });
  check('set-up: S-4 LOR With recommender', r.status === 200 && r.body.item.status === 'recommender', JSON.stringify(r.body).slice(0, 200));

  /* ------------------------------------------------- LC: the API's reading */
  let L1 = await items('a', 'S1');
  check('LC-02: S-1 counts "1 of 6 final" (5 items + 1 missing LOR)', L1.counts.final === 1 && L1.counts.total === 6, JSON.stringify(L1.counts));
  const order = L1.items.map(x => x.id);
  check('LC-03: open items first by due date, the Final LOR last', order[order.length - 1] === lorQA && L1.items.slice(0, -1).every((x, i, a) => i === 0 || (a[i - 1].due.date || '9') <= (x.due.date || '9')), order.join(','));
  check('LC-04: one missing LOR for QA Uni A', L1.missing.length === 1 && L1.missing[0].type === 'lor' && L1.missing[0].unis.length === 1 && L1.missing[0].unis[0].progId === U.A, JSON.stringify(L1.missing));
  const dueA = istDay(6), dueB = istDay(24);
  const sopRow = L1.items.find(x => x.id === sop1), mlRow = L1.items.find(x => x.id === ml1);
  check('LC-06: QA Uni A items due 10 days before its deadline (in 6 days, amber)', sopRow.due.date === dueA && sopRow.due.days === 6 && sopRow.due.soon, JSON.stringify(sopRow.due));
  check('LC-06: the ML for QA Uni B is due in 24 days', mlRow.due.date === dueB && mlRow.due.days === 24 && !mlRow.due.soon, JSON.stringify(mlRow.due));
  const L3 = await items('a', 'S3');
  check('LC-07: the S-3 SOP is 5 days late', L3.items[0].due.days === -5 && L3.items[0].due.late, JSON.stringify(L3.items[0].due));
  check('LC-03: a Final row shows its writer and the reviewer who approved it', (() => { const f = L1.items.find(x => x.id === lorQA); return f.lastApproved && f.lastApproved.by === 'QA Reviewer C'; })());

  /* LC-08/09: assign, and undo. */
  r = await put('a', sop1, { writerId: CA });
  check('LC-08: change the S-1 SOP writer to QA Counsellor A', r.status === 200 && r.body.item.writer.id === CA && !!r.body.undo, JSON.stringify(r.body).slice(0, 160));
  check('LC-08: history shows "Assigned to QA Counsellor A"', r.body.item.history[0].what === 'Assigned to QA Counsellor A', r.body.item.history[0] && r.body.item.history[0].what);
  const h0 = r.body.item.history.length;
  r = await req('a', 'POST', '/api/staff/items/' + sop1 + '/undo', { token: r.body.undo });
  check('LC-09: Undo puts QA Writer B back and the history entry is gone', r.status === 200 && r.body.item.writer.id === W && r.body.item.history.length === h0 - 1, JSON.stringify(r.body).slice(0, 160));
  r = await req('a', 'POST', '/api/staff/items/' + sop1 + '/undo', { token: 'nope' });
  check('LC-09: a spent or unknown undo is refused', r.status === 410);

  /* LC-11: the writer moved onto the reviewer's seat. */
  r = await put('a', ml1, { writerId: R });
  check('LC-11: writer = the reviewer → the reviewer becomes the counsellor (the writer is the default reviewer)', r.status === 200 && r.body.item.writer.id === R && r.body.item.reviewer.id === CA && /cannot review their own/.test(r.body.message), JSON.stringify(r.body).slice(0, 220));
  await req('a', 'POST', '/api/staff/items/' + ml1 + '/undo', { token: r.body.undo });
  r = await put('a', cv1, { writerId: CA, reviewerId: undefined });
  const cvTok = r.body.undo;
  r = await put('a', cv1, { writerId: W });
  /* back to B; now make the CA-reviewed case: reviewer CA, writer → CA → default reviewer C */
  r = await put('a', cv1, { reviewerId: CA });
  r = await put('a', cv1, { writerId: CA });
  check('LC-11: writer = the reviewer → the reviewer becomes the default reviewer', r.status === 200 && r.body.item.reviewer.id === R && /QA Reviewer C/.test(r.body.message), JSON.stringify(r.body).slice(0, 220));
  await put('a', cv1, { writerId: W });
  void cvTok;

  /* LC-12: unassigned. */
  r = await put('a', lorS1, { writerId: 0 });
  check('LC-12: Unassigned — the next step reads "Unassigned"', r.status === 200 && !r.body.item.writer && r.body.item.next.what === 'Unassigned' && r.body.item.next.unassigned, JSON.stringify(r.body.item && r.body.item.next));
  await put('a', lorS1, { writerId: W });

  /* LC-16: the due date by hand. */
  r = await put('a', sop1, { dueOverride: istDay(3) });
  check('LC-16: due date set by hand — "Set by hand", history records it', r.status === 200 && r.body.item.due.source === 'hand' && r.body.item.due.date === istDay(3) && /Due date set by hand/.test(r.body.item.history[0].what), JSON.stringify(r.body.item && r.body.item.due));
  r = await put('a', sop1, { dueOverride: '' });
  check('LC-16: back to automatic', r.body.item.due.source === 'auto' && r.body.item.due.date === dueA);

  /* LC-17: comments. */
  r = await req('RC', 'POST', '/api/staff/items/' + sop1 + '/comments', { body: 'Looks close.' });
  check('LC-17: a comment shows with its author', r.status === 200 && r.body.item.comments[0].by === 'QA Reviewer C' && r.body.item.comments[0].body === 'Looks close.');
  r = await req('RC', 'POST', '/api/staff/items/' + sop1 + '/comments', { body: '   ' });
  check('LC-17: an empty comment is not added', r.status === 422);

  /* LC-18 … LC-21: adding. */
  r = await add('a', 'S1', { type: 'lor', unis: [U.A], writerId: W });
  check('LC-18: a LOR with no recommender is refused', r.status === 422 && r.body.error === 'Name the recommender, so two LORs can be told apart.', JSON.stringify(r.body));
  r = await add('a', 'S1', { type: 'lor', unis: [U.A], writerId: W, recommender: 'Dr QA Two' });
  const lor2 = r.body.item && r.body.item.id;
  check('LC-19: LOR "Dr QA Two" created To start, default reviewer, due from QA Uni A', r.status === 200 && r.body.item.status === 'tostart' && r.body.item.reviewer.id === R && r.body.item.due.date === dueA, JSON.stringify(r.body).slice(0, 200));
  L1 = await items('a', 'S1');
  check('LC-19: the missing LOR row is gone once a second LOR covers QA Uni A', L1.missing.length === 0, JSON.stringify(L1.missing));
  r = await req('a', 'POST', '/api/staff/items/' + lor2 + '/undo', { token: r.body.undo });
  check('LC-19: undo of adding removes it again', r.status === 200 && r.body.removed === lor2);
  r = await add('a', 'S1', { type: 'cv', unis: [U.A], writerId: W });
  check('LC-20: a second Academic CV is refused', r.status === 422 && r.body.error === 'This student already has an Academic CV here. One CV is used for every application.', JSON.stringify(r.body));
  r = await add('a', 'S1', { type: 'ml', unis: [U.B], writerId: W, reviewerId: W });
  check('LC-21 / PS-03: the reviewer cannot be the writer (add)', r.status === 422 && /cannot be the person writing it/.test(r.body.error), JSON.stringify(r.body));

  /* LC-24/25: empty state on S-2. */
  const L2 = await items('a', 'S2');
  check('LC-24: S-2 has no items and nothing missing', L2.items.length === 0 && L2.missing.length === 0 && L2.counts.total === 0);
  r = await add('CA', 'S2', { type: 'cv', unis: [] });
  check('LC-25: "Start the Academic CV": assigned to the counsellor, default reviewer, no date', r.status === 200 && r.body.item.writer.id === CA && r.body.item.reviewer.id === R && r.body.item.due.source === 'none', JSON.stringify(r.body).slice(0, 200));
  const cv2 = r.body.item.id;
  r = await req('CA', 'POST', '/api/staff/items/' + cv2 + '/undo', { token: r.body.undo });

  /* ------------------------------------------------- UP: uploading */
  L1 = await items('a', 'S1');
  const byId = x => L1.items.find(i => i.id === x);
  check('UP-01: File column — "No file yet" on the To start LOR, the version on the others', !byId(lorS1).latest && byId(sop1).latest.n === 1 && byId(lorQA).status === 'final');
  check('UP-02: upload buttons — v1 on To start, v2 on the SOP, v3 on the ML, none on Final', byId(lorS1).upload === 'Upload v1' && byId(sop1).upload === 'Upload v2' && byId(ml1).upload === 'Upload v3' && byId(lorQA).upload === '', [byId(lorS1).upload, byId(sop1).upload, byId(ml1).upload, byId(lorQA).upload].join('|'));
  check('UP-02: the To start button is the filled one', byId(lorS1).uploadNext && !byId(sop1).uploadNext);

  r = await upload('WB', lorS1, 'qa_draft.docx', DOCX('lor v1'));
  check('UP-03: v1 on the To start LOR → Drafting, the message names the reviewer', r.status === 200 && r.body.item.status === 'drafting' && r.body.message === 'Version 1 uploaded · Drafting · send it to QA Reviewer C when ready', r.body.message);
  check('UP-03: history "Version 1 uploaded · qa_draft.docx"', r.body.item.history[0].what === 'Version 1 uploaded · qa_draft.docx');
  const upTok = r.body.undo;
  r = await req('WB', 'POST', '/api/staff/items/' + lorS1 + '/undo', { token: upTok });
  check('UP-07: Undo removes the version and restores To start', r.status === 200 && r.body.item.status === 'tostart' && !r.body.item.latest, JSON.stringify(r.body).slice(0, 160));

  r = await upload('WB', sop1, 'sop_v2.docx', DOCX('sop v2'));
  check('UP-04: v2 on the Drafting SOP — stays Drafting, nothing sent', r.status === 200 && r.body.item.status === 'drafting' && r.body.item.latest.n === 2 && !r.body.item.latest.sent, JSON.stringify(r.body).slice(0, 160));
  r = await upload('WB', cv1, 'cv_v2.pdf', PDF('cv v2'));
  check('UP-05: v2 on the CV In review — stays In review, QA Reviewer C will review this version', r.status === 200 && r.body.item.status === 'review' && r.body.item.latest.n === 2 && /QA Reviewer C will review this version/.test(r.body.message), r.body.message);
  r = await upload('WB', ml1, 'ml_v3.docx', DOCX('ml v3'));
  check('UP-06: v3 on the ML With student → Revising, needs the reviewer again', r.status === 200 && r.body.item.status === 'revising' && /needs QA Reviewer C’s approval again/.test(r.body.message), r.body.message);
  const mlTok = r.body.undo;
  r = await req('WB', 'POST', '/api/staff/items/' + ml1 + '/undo', { token: mlTok });
  check('UP-07: undo puts the ML back With student at v2', r.body.item && r.body.item.status === 'student' && r.body.item.latest.n === 2);

  r = await upload('WB', lorS1, 'qa_photo.png', PNG);
  check('UP-08/UP-10: a PNG is refused "Upload a PDF or Word file"', r.status === 415 && r.body.error === 'Upload a PDF or Word file', JSON.stringify(r.body));
  r = await upload('WB', lorS1, 'renamed.pdf', PNG);
  check('UP-10: a picture renamed .pdf is refused too', r.status === 415);
  r = await upload('WB', lorS1, 'qa_big.pdf', BIG);
  check('UP-09: a 12 MB PDF is refused "The file is over 10 MB"', r.status === 413 && r.body.error === 'The file is over 10 MB', JSON.stringify(r.body));
  check('UP-08/09/10: nothing was stored', !(await one(lorS1)).latest);

  r = await upload('WB', lor4, 'qa_signed.pdf', PDF('signed'));
  check('UP-11: the signed copy on S-4’s LOR → Final, filed under Documents', r.status === 200 && r.body.item.status === 'final' && r.body.message === 'Signed copy uploaded · Final · filed under Documents', JSON.stringify(r.body).slice(0, 200));
  {
    const d = D(); const rows = d.prepare("SELECT * FROM documents WHERE student_id = ? AND doc_key = 'lor'").all(id('S4')); d.close();
    check('UP-11: the LOR row in Documents holds the signed copy, verified', rows.length === 1 && rows[0].filename === 'qa_signed.pdf' && rows[0].status === 'ok' && /Letters & CV/.test(rows[0].uploaded_name), JSON.stringify(rows));
  }
  r = await upload('WB', lor4, 'again.pdf', PDF('x'));
  check('UP: no upload on a Final item', r.status === 422);

  /* ------------------------------------------------- AP: approval rules */
  r = await move('WB', lorS1, 'review');
  check('AP-01: To start → In review refused "Upload version 1 first"', r.status === 422 && r.body.error === 'Upload version 1 first', JSON.stringify(r.body));
  r = await move('CA', sop1, 'student');
  check('AP-02: Drafting → With student refused "QA Reviewer C has to approve this version first"', r.status === 422 && r.body.error === 'QA Reviewer C has to approve this version first', JSON.stringify(r.body));
  r = await move('CA', sop1, 'final');
  check('AP-02: Drafting → Final refused the same way', r.status === 422 && r.body.error === 'QA Reviewer C has to approve this version first', JSON.stringify(r.body));
  r = await move('WB', sop1, 'review');
  check('AP-03: send the SOP for review — In review; history "Sent to QA Reviewer C for review · version 2"', r.status === 200 && r.body.item.status === 'review' && r.body.item.history[0].what === 'Sent to QA Reviewer C for review · version 2', JSON.stringify(r.body).slice(0, 200));
  r = await req('WB', 'POST', '/api/staff/items/' + sop1 + '/approve', { version: 2 });
  check('PS-01: the writer resending an approve for their own item gets 403', r.status === 403, r.status);
  r = await req('SD', 'POST', '/api/staff/items/' + sop1 + '/approve', { version: 2 });
  check('PS-04: QA Staff D — approve 403', r.status === 403);
  r = await req('SD', 'POST', '/api/staff/items/' + sop1 + '/send-back', { note: 'x' });
  check('PS-04: QA Staff D — send back 403', r.status === 403);
  r = await move('SD', sop1, 'drafting', { note: 'x' });
  check('PS-04: QA Staff D — move 403', r.status === 403);
  r = await upload('SD', sop1, 'x.pdf', PDF('x'));
  check('PS-04: QA Staff D — upload 403', r.status === 403);
  r = await req('SD', 'GET', '/api/staff/student/' + id('S1') + '/items');
  check('PS-04: QA Staff D cannot read S-1’s letters', r.status === 403);
  r = await upload('RC', sop1, 'x.pdf', PDF('x'));
  check('PS-07: the reviewer uploading a version — 403 (assumed)', r.status === 403);
  r = await put('WB', sop1, { reviewerId: CA });
  check('PS-06: the writer changing the reviewer — 403', r.status === 403);
  r = await put('WB', sop1, { writerId: CA });
  check('PS-06: the writer changing the writer — 403', r.status === 403);
  r = await req('RC', 'POST', '/api/staff/items/' + sop1 + '/send-back', { note: '', version: 2 });
  check('AP-05: send back with no note is refused', r.status === 422 && r.body.error === 'Say what needs changing', JSON.stringify(r.body));
  r = await approve('RC', sop1);
  check('AP-04: QA Reviewer C approves — With student, "approved by QA Reviewer C"', r.status === 200 && r.body.item.status === 'student' && r.body.item.versions[0].approvedBy === 'QA Reviewer C' && r.body.item.latest.approved, JSON.stringify(r.body).slice(0, 200));
  let tok = r.body.undo;
  r = await req('RC', 'POST', '/api/staff/items/' + sop1 + '/undo', { token: tok });
  check('RV-13 (API): undo the approval — back In review, no approver', r.status === 200 && r.body.item.status === 'review' && !r.body.item.versions[0].approvedBy);
  r = await req('RC', 'POST', '/api/staff/items/' + sop1 + '/send-back', { note: 'Too generic — name the programme.', version: 2 });
  check('AP-06: sent back with a note — Drafting; the note is a comment by QA Reviewer C and in history', r.status === 200 && r.body.item.status === 'drafting' && r.body.item.comments[0].by === 'QA Reviewer C' && r.body.item.comments[0].body === 'Too generic — name the programme.' && r.body.item.history[0].note === 'Too generic — name the programme.', JSON.stringify(r.body).slice(0, 240));
  check('AP-06: the upload is the next step again (filled)', r.body.item.uploadNext && r.body.item.needsNew);
  r = await move('WB', sop1, 'review');
  check('AP-07: sending again without a new version — "Upload the changed version first"', r.status === 422 && r.body.error === 'Upload the changed version first', JSON.stringify(r.body));
  await upload('WB', sop1, 'sop_v3.docx', DOCX('sop v3'));
  r = await move('WB', sop1, 'review');
  check('AP-07: after the upload it goes', r.status === 200 && r.body.item.status === 'review');

  /* AP-12: a version uploaded during the review; the open v3 approval is stale. */
  await upload('WB', sop1, 'sop_v4.docx', DOCX('sop v4'));
  r = await req('RC', 'POST', '/api/staff/items/' + sop1 + '/approve', { version: 3 });
  check('AP-12: approving v3 after v4 arrived is refused (409) and shows v4', r.status === 409 && r.body.item && r.body.item.latest.n === 4, JSON.stringify(r.body).slice(0, 200));
  /* AP-13: two approvals at once. */
  const [a1, a2] = await Promise.all([req('RC', 'POST', '/api/staff/items/' + sop1 + '/approve', { version: 4 }), req('a', 'POST', '/api/staff/items/' + sop1 + '/approve', { version: 4 })]);
  const okN = [a1, a2].filter(x => x.status === 200).length;
  const after = await one(sop1);
  check('AP-13: one approval succeeds, the other gets the current state (409)', okN === 1 && [a1, a2].some(x => x.status === 409 && x.body.item), [a1.status, a2.status].join(','));
  check('AP-13: no double entry in history', after.history.filter(h => /^Approved version 4/.test(h.what)).length === 1);
  /* A stale rev on a write is refused with the current state. */
  r = await put('a', sop1, { dueOverride: istDay(2), rev: after.rev - 1 });
  check('409: a write against an older rev gets the current state', r.status === 409 && r.body.item && r.body.item.rev === after.rev);

  /* AP-08: the student asked for changes. */
  r = await move('CA', sop1, 'revising', { via: 'whatsapp' });
  check('VC-05 (API): "Student asked for changes" with no note is refused', r.status === 422);
  r = await move('CA', sop1, 'revising', { note: 'Mention the internship', via: 'whatsapp' });
  check('AP-08: Revising, rounds +1, history names the channel and who recorded it', r.status === 200 && r.body.item.status === 'revising' && r.body.item.rounds === 1 && r.body.item.history[0].what === 'Student asked for changes, via WhatsApp, recorded by QA Counsellor A', JSON.stringify(r.body).slice(0, 240));
  r = await move('WB', sop1, 'review');
  check('AP-08: sending refused until a new version is uploaded', r.status === 422 && r.body.error === 'Upload the changed version first');
  await upload('WB', sop1, 'sop_v5.docx', DOCX('sop v5'));
  await move('WB', sop1, 'review');
  await approve('RC', sop1);

  /* AP-09: a LOR With student and no recommender. */
  await upload('WB', lorS1, 'lor_v1.docx', DOCX('lor v1'));
  await move('WB', lorS1, 'review'); await approve('RC', lorS1);
  r = await move('CA', lorS1, 'recommender', { via: 'phone' });
  check('AP-09: "Name the recommender first"', r.status === 422 && r.body.error === 'Name the recommender first', JSON.stringify(r.body));
  r = await put('CA', lorS1, { recommender: 'Dr QA Three' });
  check('PS-05: the counsellor sets the recommender', r.status === 200 && r.body.item.name === 'Dr QA Three');
  r = await move('CA', lorS1, 'recommender', { via: 'phone' });
  check('AP-09: then With recommender', r.status === 200 && r.body.item.status === 'recommender');
  r = await move('CA', lorS1, 'final');
  check('AP: "Signed copy received · mark final"', r.status === 200 && r.body.item.status === 'final');

  /* AP-10, DS-06: the SOP final. */
  r = await move('CA', sop1, 'final');
  check('AP-10: mark final needs how the student answered', r.status === 422 && /how the student answered/.test(r.body.error));
  r = await move('CA', sop1, 'final', { via: 'phone' });
  check('AP-10: "Student approved · mark final" → Final, filed', r.status === 200 && r.body.item.status === 'final' && r.body.item.history[0].what === 'Student approved, via phone, recorded by QA Counsellor A', JSON.stringify(r.body).slice(0, 220));
  const docsOf = (t, k) => { const d = D(); const rows = d.prepare('SELECT * FROM documents WHERE student_id = ? AND doc_key = ?').all(id(t), k); d.close(); return rows; };
  check('DS-06: the approved SOP is on the Statement of Purpose row, verified, from Letters & CV', (() => { const rows = docsOf('S1', 'sop'); return rows.length === 1 && rows[0].filename === 'sop_v5.docx' && rows[0].status === 'ok' && /Letters & CV/.test(rows[0].uploaded_name); })(), JSON.stringify(docsOf('S1', 'sop')));
  check('DS-07: the Letters of Recommendation row holds both final LORs', docsOf('S1', 'lor').length === 2, docsOf('S1', 'lor').map(x => x.filename).join(','));
  /* DS-08: the ML final leaves Documents alone. */
  r = await move('CA', ml1, 'final', { via: 'conversation' });
  const anyMl = (() => { const d = D(); const n = d.prepare("SELECT COUNT(*) AS n FROM documents WHERE student_id = ? AND doc_key NOT IN ('sop','lor','cv') AND doc_key NOT LIKE 'removed:%'").get(id('S1')).n; d.close(); return n; })();
  check('DS-08: the ML final — no Documents row changes', r.status === 200 && r.body.item.status === 'final' && anyMl === 0);
  /* AP-11 / DS-09: reopen. */
  r = await move('WB', sop1, 'revising');
  check('PS: the writer cannot reopen a Final item', r.status === 403);
  r = await move('CA', sop1, 'revising');
  check('AP-11 / DS-09: reopen → Revising; its file leaves Documents', r.status === 200 && r.body.item.status === 'revising' && docsOf('S1', 'sop').length === 0, JSON.stringify(r.body).slice(0, 160));
  tok = r.body.undo;
  r = await req('CA', 'POST', '/api/staff/items/' + sop1 + '/undo', { token: tok });
  check('undo of a reopen puts it back Final and the file back in Documents', r.status === 200 && r.body.item.status === 'final' && docsOf('S1', 'sop').length === 1, JSON.stringify(r.body).slice(0, 160));
  await move('CA', sop1, 'revising');

  /* AP-14: history. */
  const hs = (await one(sop1)).history;
  check('AP-14: every step listed with who and when, newest first', hs.length >= 10 && hs.every(h => h.by && h.at) && hs.every((h, i) => i === 0 || hs[i - 1].at >= h.at), hs.length);
  r = await req('a', 'PUT', '/api/staff/items/' + sop1, { history: [] });
  check('AP-14: history cannot be edited', r.status === 422);

  /* PS-02: an admin who wrote an item cannot approve it. */
  r = await add('a', 'S3', { type: 'cv', unis: [U.C], writerId: T.adminId, reviewerId: R });
  const cvA = r.body.item.id;
  await upload('a', cvA, 'cv.pdf', PDF('a'));
  await move('a', cvA, 'review');
  r = await req('a', 'POST', '/api/staff/items/' + cvA + '/approve', { version: 1 });
  check('PS-02: an admin who wrote the item cannot approve it', r.status === 403 && /cannot approve your own work/.test(r.body.error), JSON.stringify(r.body));
  r = await put('a', cvA, { reviewerId: T.adminId });
  check('PS-03: a PUT making reviewer = writer is refused', r.status === 422 && r.body.error === 'The reviewer cannot be the person writing it', JSON.stringify(r.body));
  r = await put('CA', sop3, { dueOverride: istDay(1), writerId: W, reviewerId: R });
  check('PS-05: the counsellor changes writer, reviewer and due date', r.status === 200);

  /* PS-09: the version link. */
  const it3 = await one(sop3);
  let op = await fetch(T.BASE + it3.latest.url, { headers: { cookie: T.cookie('a') }, redirect: 'manual' });
  check('5: the screens’ link (/open/) hands a signed-in member of staff a fresh signed link', op.status === 302 && /\/file\/3\?e=\d+&t=/.test(op.headers.get('location') || ''), op.status + ' ' + op.headers.get('location'));
  const link = op.headers.get('location');
  op = await fetch(T.BASE + it3.latest.url, { redirect: 'manual' });
  check('PS-09: the /open/ link signed out is refused', op.status === 401 || op.status === 403, op.status);
  op = await fetch(T.BASE + it3.latest.url, { headers: { cookie: T.cookie('SD') }, redirect: 'manual' });
  check('PS-04: the /open/ link for QA Staff D is refused', op.status === 403, op.status);
  let rr = await fetch(T.BASE + link, { headers: { cookie: '' } });
  check('PS-09: a version link signed out is refused', rr.status === 401 || rr.status === 403, rr.status);
  rr = await fetch(T.BASE + link.replace(/t=[^&]+/, 't=' + 'x'.repeat(32)), { headers: { cookie: T.cookie('a') } });
  check('PS-09: a forged link is refused', rr.status === 403, rr.status);
  rr = await fetch(T.BASE + link.replace(/t=[^&]+/, 't=' + encodeURIComponent('é'.repeat(32))), { headers: { cookie: T.cookie('a') } });
  check('PS-09: a forged link with other characters is refused (403, not an error)', rr.status === 403, rr.status);
  rr = await fetch(T.BASE + link.replace(/e=\d+/, 'e=' + (Date.now() - 1000)), { headers: { cookie: T.cookie('a') } });
  check('PS-09: an expired link is refused', rr.status === 401 || rr.status === 403, rr.status);
  rr = await fetch(T.BASE + link, { headers: { cookie: T.cookie('a') } });
  check('PS-09: the fresh link works for staff', rr.status === 200 && (await rr.text()).indexOf('s3 v3') >= 0, rr.status);
  rr = await fetch(T.BASE + link, { headers: { cookie: T.cookie('S1') } });
  check('PS-08: a student cannot fetch a version', rr.status === 403 || rr.status === 401, rr.status);
  r = await req('S1', 'GET', '/api/staff/student/' + id('S1') + '/items');
  check('PS-08: a student cannot read items', r.status === 403 || r.status === 401, r.status);
  r = await req('S1', 'POST', '/api/staff/items/' + sop3 + '/move', { to: 'final', via: 'phone' });
  check('VC-04 (API): a status change resent by a student gets 403', r.status === 403 || r.status === 401, r.status);

  /* Review fixes. (a) Nobody approves a version they uploaded, admins included. */
  r = await add('a', 'S3', { type: 'ml', unis: [U.C], writerId: W, reviewerId: R });
  const mlA = r.body.item.id;
  await upload('a', mlA, 'admin_up.pdf', PDF('admin up'));
  await move('a', mlA, 'review');
  r = await req('a', 'POST', '/api/staff/items/' + mlA + '/approve', { version: 1 });
  check('PS-02+: an admin who uploaded the version under review cannot approve it', r.status === 403 && /cannot approve your own work/.test(r.body.error), JSON.stringify(r.body));
  r = await req('a', 'POST', '/api/staff/items/' + mlA + '/send-back', { note: 'x', version: 1 });
  check('PS-02+: … nor send it back', r.status === 403);
  /* (b) the writer moved to the reviewer's seat cannot approve what they uploaded. */
  await upload('WB', mlA, 'b_up.pdf', PDF('b up'));
  await put('CA', mlA, { writerId: CA, reviewerId: W });
  r = await req('WB', 'POST', '/api/staff/items/' + mlA + '/approve', { version: 2 });
  check('PS-02+: QA Writer B, made the reviewer after uploading v2, cannot approve v2', r.status === 403, JSON.stringify(r.body));
  r = await req('RC', 'POST', '/api/staff/items/' + mlA + '/approve', {});
  check('6: an approval that does not say which version is refused', r.status === 403 || r.status === 422, r.status);
  await put('CA', mlA, { reviewerId: R });
  r = await req('RC', 'POST', '/api/staff/items/' + mlA + '/approve', {});
  check('6: an approval without the version is refused (422)', r.status === 422 && /which version/.test(r.body.error), JSON.stringify(r.body));
  r = await move('RC', mlA, 'student', { version: 2 });
  check('the move route approves only with the version too', r.status === 200 && r.body.item.status === 'student', JSON.stringify(r.body).slice(0, 160));

  /* (c) Reopen, a new version, Final again: Documents gets the NEW file. */
  r = await add('a', 'S3', { type: 'sop', unis: [U.C], writerId: W }); const sopR = r.body.item.id;
  await upload('WB', sopR, 'round1.pdf', PDF('r1')); await move('WB', sopR, 'review'); await approve('RC', sopR);
  await move('CA', sopR, 'final', { via: 'phone' });
  await move('CA', sopR, 'revising');
  await upload('WB', sopR, 'round2.pdf', PDF('r2')); await move('WB', sopR, 'review'); await approve('RC', sopR);
  r = await move('CA', sopR, 'final', { via: 'phone' });
  const s3sop = (() => { const d = D(); const rows = d.prepare("SELECT filename FROM documents WHERE student_id = ? AND doc_key = 'sop'").all(id('S3')); d.close(); return rows.map(x => x.filename); })();
  check('review 1: reopened and final again — the Statement of Purpose row holds round 2, not round 1', r.status === 200 && s3sop.length === 1 && s3sop[0] === 'round2.pdf', s3sop.join(','));
  /* (d) Two "mark final" at once: one wins, Documents gets one file. */
  r = await add('a', 'S3', { type: 'lor', unis: [U.C], writerId: W, recommender: 'Dr Race' }); const lorR = r.body.item.id;
  await upload('WB', lorR, 'race.pdf', PDF('race')); await move('WB', lorR, 'review'); await approve('RC', lorR);
  await move('CA', lorR, 'recommender', { via: 'phone' });
  const [f1, f2] = await Promise.all([move('CA', lorR, 'final'), move('a', lorR, 'final')]);
  const lorRows = (() => { const d = D(); const n = d.prepare("SELECT COUNT(*) AS n FROM documents WHERE student_id = ? AND doc_key = 'lor'").get(id('S3')).n; d.close(); return n; })();
  check('review 2: two "Signed copy received" at once — one succeeds, one file in Documents', [f1, f2].filter(x => x.status === 200).length === 1 && lorRows === 1, [f1.status, f2.status, lorRows].join(','));
  /* (e) A LOR reopened drops its old signed copy. */
  r = await move('CA', lorR, 'revising');
  check('review 1: a reopened LOR has no signed copy any more', r.status === 200 && !r.body.item.signed, JSON.stringify(r.body.item && r.body.item.signed));

  /* PS-10: plain text everywhere. */
  r = await put('CA', lorS1, { recommender: '<b>x</b><img src=x onerror=alert(1)>' });
  T.xssItem = lorS1;
  await req('RC', 'POST', '/api/staff/items/' + cv1 + '/comments', { body: '<img src=x onerror=alert(1)> <b>x</b>' });

  /* --- the screens --- */
  if (process.env.LC_API_ONLY) return;
  return require('./letters-ui.js')(T, { items, one, add, move, put, approve, sop1, lorS1, ml1, lorQA, cv1, sop3, sop4, lor4 }, getBrowser, setBrowser);
};
