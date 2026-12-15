/**
 * Patch 344: Stage & Status (owner's spec "Students list — Stage, Status &
 * Comments", part 2). Test ids from the testing requirements: ST, SS, AU, DL,
 * PM, AC, FL, LY, MG.
 *
 *   node tests/stage7test.js
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = '/home/claude/glovels/build';
const PORT = 8344;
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
  const dir = '/tmp/db-stage7-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off' }) });
  let browser = null;
  try {
    for (let i = 0; i < 50; i++) { await sleep(400); if ((await call('/api/health')).status === 200) break; }
    const admin = await login('admin@glovels.com'), kavya = await login('kavya@glovels.com');
    const A = { headers: { Cookie: admin } }, K = { headers: { Cookie: kavya } };
    const B0 = (await call('/api/staff/students/board', A)).body;
    const kavyaId = B0.counsellors.find(c => /Kavya/.test(c.name)).id;

    /* ---------------------------------------------------- the QA data set */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const S = Date.now().toString(36), made = {};
    const names = ['Ravi CounsellorB', 'QA-01', 'QA-02', 'QA-05', 'QA-07', 'QA-08', 'QA-09', 'QA-10', 'QA-11', 'QA-12'];
    for (const who of names) {
      const ctx = await browser.newContext();
      const email = who.toLowerCase().replace(/[^a-z0-9]/g, '') + S + '@example.com';
      await ctx.request.post(BASE + '/api/auth/signup', { data: { name: who + ' -QA', email, phone: '98769' + String(Object.keys(made).length).padStart(5, '0'), password: 'pw-' + S + '-pw1', terms: true } });
      const me = await (await ctx.request.get(BASE + '/api/auth/me')).json();
      made[who] = { id: (me.user || me).id, email };
      await ctx.close();
    }
    const id = w => made[w].id;
    const dbx = new DatabaseSync(path.join(dir, 'glovels.db'));
    dbx.prepare("UPDATE students SET role = 'counsellor', name = 'Ravi CounsellorB', scope = 'DE', manager = 1 WHERE id = ?").run(id('Ravi CounsellorB'));
    dbx.prepare("INSERT OR REPLACE INTO profiles (student_id, data, updated_at) VALUES (?, ?, ?)").run(id('QA-02'), JSON.stringify({ g_country: 'Germany' }), new Date().toISOString());
    ['QA-02', 'QA-05', 'QA-07', 'QA-08', 'QA-09', 'QA-10', 'QA-11', 'QA-12'].forEach(w => dbx.prepare('UPDATE students SET counsellor_id = ? WHERE id = ?').run(kavyaId, id(w)));
    const now = new Date().toISOString();
    const order = (w, pkg, pkgId, items, unis) => dbx.prepare("INSERT INTO orders (student_id, reference, package, public_unis, gross_paise, status, created_at, items, package_id) VALUES (?, ?, ?, ?, 100000, 'paid', ?, ?, ?)")
      .run(id(w), 'QA-' + w + '-' + S, pkg, unis, now, JSON.stringify(items), pkgId);
    order('QA-10', 'Visa service', '', [{ id: 'visa' }], 0);
    order('QA-11', 'Offer Letter', 'pkg-offer', [], 10);
    order('QA-08', 'Boarding Pass', 'pkg-boarding', [], 15);
    const uni = (w, pid, u) => dbx.prepare("INSERT INTO shortlist (student_id, prog_id, program, university, country, added_at) VALUES (?, ?, 'MSc Data', ?, 'DE', ?)").run(id(w), pid, u, now);
    ['QA-07', 'QA-08', 'QA-11'].forEach(w => { uni(w, 'p-tum', 'TUM'); uni(w, 'p-rwth', 'RWTH Aachen'); uni(w, 'p-kit', 'KIT'); });
    const app = (w, pid, stage, outcome) => dbx.prepare('INSERT OR REPLACE INTO applications (student_id, prog_id, stage, outcome, updated_at) VALUES (?, ?, ?, ?, ?)').run(id(w), pid, stage, outcome, now);
    ['p-tum', 'p-rwth', 'p-kit'].forEach(p => { app('QA-08', p, 2, ''); app('QA-11', p, 2, ''); });
    app('QA-08', 'p-rwth', 4, 'offer'); app('QA-11', 'p-rwth', 4, 'offer');
    /* an old internal note, to become a comment */
    dbx.prepare("INSERT INTO staff_notes (student_id, from_id, to_id, body, seen, created_at, kind) VALUES (?, ?, NULL, 'Old note from the file', 1, '2026-11-01T10:00:00.000Z', 'note')").run(id('QA-07'), kavyaId);
    dbx.close();
    const ravi = await login(made['Ravi CounsellorB'].email, 'pw-' + S + '-pw1');
    const RV = { headers: { Cookie: ravi } };

    const board = async (h) => (await call('/api/staff/students/board', h || A)).body;
    let B = await board();
    const row = w => B.students.find(r => r.id === id(w));
    const P = (w, p, body, who) => call('/api/staff/student/' + id(w) + p, { method: 'PUT', headers: { Cookie: who || kavya }, body });
    const acts = async w => (await call('/api/staff/student/' + id(w) + '/stage', A)).body.activity;

    /* ----------------------------------------------------- the model */
    check('the board carries the seven stages and their statuses', B.model7 && B.model7.stages.map(s => s.label).join('|') === 'Onboarding|Profile & documents|Shortlisting|Writing|Applying|Offers|Visa', B.model7 && B.model7.stages.map(s => s.label).join('|'));
    check('status labels match the spec exactly', JSON.stringify(B.model7.statuses.offers.map(x => x[1])) === JSON.stringify(['Waiting for decisions', 'Conditional offer', 'Unconditional offer', 'Offer accepted', 'All rejected'])
      && JSON.stringify(B.model7.statuses.visa.map(x => x[1])) === JSON.stringify(['Gathering documents', 'Ready to file', 'Appointment booked', 'Submitted', 'More documents asked', 'Approved', 'Refused']));
    check('SS-03: colours as the spec (Conditional offer a green outline, Refused red)', B.model7.statuses.offers[1][2] === 'green-outline' && B.model7.statuses.visa[6][2] === 'red' && B.model7.statuses.profile[0][2] === 'amber');
    check('ST-01: a new student is Onboarding · Stage 1 of 7', row('QA-01').stage7.stageLabel === 'Onboarding' && row('QA-01').stage7.stageIndex === 1 && row('QA-01').stage7.of === 7);
    check('SS-01: QA-01 (no counsellor) is Welcome call pending, automatic from tasks', row('QA-01').stage7.status.label === 'Welcome call pending' && row('QA-01').stage7.status.source === 'auto' && row('QA-01').stage7.status.from === 'tasks');
    check('ST-02: Visa only skips stages 2–6', JSON.stringify(row('QA-10').stage7.skips.sort()) === JSON.stringify(['applying', 'offers', 'profile', 'shortlist', 'writing']), row('QA-10').stage7.skips.join(','));
    check('ST-02: Applications only (Offer Letter) skips stage 7', JSON.stringify(row('QA-11').stage7.skips) === JSON.stringify(['visa']));
    check('a full package skips nothing', row('QA-08').stage7.skips.length === 0);
    check('the student’s own counsellor can edit; the admin can move back', row('QA-02').stage7.canEdit && (await board(K)).students.find(r => r.id === id('QA-02')).stage7.canMoveBack === false && row('QA-02').stage7.canMoveBack === true);

    /* ------------------------------------------------- stage changes */
    let r = await P('QA-02', '/stage', { to: 'profile' });
    check('ST-04: next stage saves at once (no reason)', r.status === 200 && r.body.row.stageKey === 'profile' && r.body.changeId, JSON.stringify(r.body).slice(0, 160));
    check('ST-04: the status is that stage’s automatic one', r.body.row.status.source === 'auto' && r.body.row.status.label === 'Waiting on student' && /0 of \d+ documents verified/.test(r.body.row.status.detail), JSON.stringify(r.body.row.status));
    check('SS-07: the detail line counts the verified documents', /documents verified/.test(r.body.row.status.detail));
    r = await P('QA-02', '/stage', { to: 'profile' });
    check('ST-11: choosing the current stage changes nothing', r.status === 200 && r.body.unchanged === true && (await acts('QA-02')).length === 1);
    r = await P('QA-05', '/stage', { to: 'visa' });
    check('ST-05: skipping ahead needs a reason', r.status === 400 && r.body.field === 'reason');
    r = await P('QA-05', '/stage', { to: 'visa', reason: 'Visa-first plan agreed' });
    check('ST-05: with a reason it saves; the status starts at Gathering documents, set by the person', r.status === 200 && r.body.row.status.label === 'Gathering documents' && r.body.row.status.source === 'manual' && /Kavya/.test(r.body.row.status.by), JSON.stringify(r.body.row && r.body.row.status));
    r = await P('QA-05', '/stage', { to: 'applying', reason: 'x' });
    check('PM-07: a counsellor cannot move a file back', r.status === 403);
    r = await P('QA-05', '/stage', { to: 'applying' }, admin);
    check('ST-06: moving back needs a reason (admin)', r.status === 400 && r.body.field === 'reason');
    r = await P('QA-05', '/stage', { to: 'applying', reason: 'Visa can wait' }, admin);
    check('ST-06: the admin moves back with a reason; status resets to Preparing', r.status === 200 && r.body.row.stageKey === 'applying' && r.body.row.status.label === 'Preparing');
    r = await P('QA-10', '/stage', { to: 'profile' }, admin);
    check('ST-07: a stage not in the package cannot be set', r.status === 400 && /not in this student’s package/.test(r.body.error));
    check('a stage that does not exist is refused', (await P('QA-02', '/stage', { to: 'departed' })).status === 400);

    /* ----------------------------------------------------------- hold */
    check('ST-09: hold needs a reason', (await P('QA-02', '/hold', { on: true })).status === 400);
    r = await P('QA-02', '/hold', { on: true, reason: 'Student travelling until January' });
    check('ST-09: on hold — stage unchanged, reason kept', r.status === 200 && r.body.row.stageKey === 'profile' && r.body.row.onHold && r.body.row.onHold.reason === 'Student travelling until January');
    r = await P('QA-02', '/stage-status', { status: 'verified', reason: 'x' });
    check('ST-09: the status cannot change while on hold ("Resume the file first")', r.status === 409 && /Resume the file first/.test(r.body.error));
    r = await P('QA-02', '/hold', { on: false });
    check('ST-10: resume clears it; stage and status back', r.status === 200 && !r.body.row.onHold && r.body.row.stageKey === 'profile');

    /* -------------------------------------------- automatic + overrides */
    r = await P('QA-02', '/stage-status', { status: 'verified' });
    check('AU-11: an override needs a reason', r.status === 400 && r.body.field === 'reason');
    r = await P('QA-02', '/stage-status', { status: 'reupload', reason: 'Passport scan was blurred on WhatsApp' });
    check('AU-08: override saved — source override, by the person', r.status === 200 && r.body.row.status.source === 'override' && r.body.row.status.label === 'Re-upload asked' && /Kavya/.test(r.body.row.status.by));
    r = await P('QA-02', '/stage-status', { status: 'auto' });
    check('AU-10: Return to automatic recalculates', r.status === 200 && r.body.row.status.source === 'auto' && r.body.row.status.label === 'Waiting on student');
    r = await P('QA-02', '/stage-status', { status: 'verified', reason: 'All checked on paper', moveToNextStage: true });
    check('AU-12: picking the stage’s last status with "move to the next stage" moves it', r.status === 200 && r.body.row.stageKey === 'shortlist' && r.body.changes === 2, JSON.stringify(r.body).slice(0, 200));
    let a = await acts('QA-02');
    check('AC-04: Activity shows overridden / returned to automatic', a.some(x => x.what === 'Status overridden in Profile & documents') && a.some(x => x.what === 'Status returned to automatic'));
    check('AC-05: Activity shows on hold (with reason) and resumed', a.some(x => x.what === 'File put on hold' && /travelling/.test(x.note)) && a.some(x => x.what === 'File resumed'));
    check('AC-01/02: newest first, with from → to and the reason', a[0].what === 'Stage changed' && a[0].from === 'Profile & documents' && a[0].to === 'Shortlisting' && a[1].what === 'Status overridden in Profile & documents' && a[1].note === 'All checked on paper');
    /* AU-01: the welcome call done in the tasks → Call done */
    { const d = new DatabaseSync(path.join(dir, 'glovels.db')); d.prepare("UPDATE students SET counsellor_id = ? WHERE id = ?").run(kavyaId, id('QA-01')); d.close(); }
    await call('/api/staff/student/' + id('QA-01'), A);
    await P('QA-01', '/hold', { on: true, reason: 'pin the stage for AU-01' }, admin); await P('QA-01', '/hold', { on: false }, admin);
    const before01 = (await acts('QA-01')).length;
    { const d = new DatabaseSync(path.join(dir, 'glovels.db')); d.prepare("UPDATE tasks SET status = 'done' WHERE student_id = ? AND task_key = 'welcome'").run(id('QA-01')); d.close(); }
    B = await board();
    check('AU-01: welcome call done → Call done (automatic, no Activity entry)', row('QA-01').stage7.status.label === 'Call done' && (await acts('QA-01')).length === before01, row('QA-01').stage7.status.label);

    /* --------------------------------------------- set-by-hand stages */
    await P('QA-07', '/stage', { to: 'applying', reason: 'QA set-up' }, admin);
    await P('QA-08', '/stage', { to: 'offers', reason: 'QA set-up' }, admin);
    await P('QA-09', '/stage', { to: 'visa', reason: 'QA set-up' }, admin);
    await P('QA-11', '/stage', { to: 'offers', reason: 'QA set-up' }, admin);
    r = await P('QA-07', '/stage-status', { status: 'ready' });
    check('SS-04: Ready to submit saves at once, set by the counsellor', r.status === 200 && r.body.row.status.label === 'Ready to submit' && r.body.row.status.source === 'manual' && /Kavya/.test(r.body.row.status.by));
    r = await P('QA-07', '/stage-status', { status: 'booked', details: { appointmentAt: '2027-01-10', centre: 'VFS Chennai' } });
    check('PM-08: a status of another stage is refused (400)', r.status === 400 && /not a status of Applying/.test(r.body.error));
    r = await P('QA-07', '/stage-status', { status: 'action', details: { progId: 'p-tum' } });
    check('DL-01: Action needed needs what it asked for', r.status === 400 && r.body.field === 'request');
    r = await P('QA-07', '/stage-status', { status: 'action', details: { progId: 'p-tum', request: 'Interview requested' } });
    check('DL-01: saved; detail "university · request"', r.status === 200 && r.body.row.status.detail === 'TUM · Interview requested', r.body.row && r.body.row.status.detail);
    r = await P('QA-07', '/stage-status', { status: 'submitted', note: 'Two of three filed' });
    check('DL-02: Submitted without the box stays in Applying', r.status === 200 && r.body.row.stageKey === 'applying');
    r = await P('QA-07', '/stage-status', { status: 'submitted', moveToNextStage: true });
    check('DL-02: …with it ticked moves to Offers · Waiting for decisions', r.status === 200 && r.body.row.stageKey === 'offers' && r.body.row.status.label === 'Waiting for decisions');
    r = await P('QA-08', '/stage-status', { status: 'waiting' });
    check('SS-05: Waiting for decisions saves (Undo offered)', r.status === 200 && !!r.body.changeId);
    r = await P('QA-08', '/stage-status', { status: 'cond', details: { progId: 'p-tum', conditions: [], deadline: '2027-03-31' } });
    check('DL-03: Conditional offer with no conditions is blocked', r.status === 400 && r.body.field === 'conditions');
    r = await P('QA-08', '/stage-status', { status: 'cond', details: { progId: 'p-tum', conditions: ['IELTS 7.0', 'Final transcript'], deadline: '2027-03-31' } });
    check('SS-08: Conditional offer — detail "TUM · conditions by [date]"', r.status === 200 && r.body.row.status.detail === 'TUM · conditions by 31 Mar 2027', r.body.row && r.body.row.status.detail);
    check('a date that does not exist (31 Feb) is refused', (await P('QA-08', '/stage-status', { status: 'uncond', details: { progId: 'p-tum', deadline: '2027-02-31' } })).status === 400);
    check('DL-04: Unconditional offer without a date is blocked', (await P('QA-08', '/stage-status', { status: 'uncond', details: { progId: 'p-tum' } })).status === 400);
    const vBefore = (await board()).students.find(x => x.id === id('QA-08')).stage7.v;
    r = await P('QA-08', '/stage-status', { status: 'accepted', details: { progId: 'p-tum' } });
    check('DL-05: Offer accepted moves to Visa · Gathering documents (box ticked by default)', r.status === 200 && r.body.row.stageKey === 'visa' && r.body.row.status.label === 'Gathering documents' && r.body.changes === 2);
    const outc = pid => { const d = new DatabaseSync(path.join(dir, 'glovels.db')); const x = d.prepare('SELECT outcome FROM applications WHERE student_id = ? AND prog_id = ?').get(id('QA-08'), pid); d.close(); return x ? String(x.outcome || '') : '?'; };
    check('DL-05: TUM is the offer taken; the other open offer (RWTH) is withdrawn', outc('p-tum') === 'offer' && outc('p-rwth') === 'relinquished', 'tum=' + outc('p-tum') + ' rwth=' + outc('p-rwth'));
    { const d = new DatabaseSync(path.join(dir, 'glovels.db')); const st4 = d.prepare('SELECT stage FROM applications WHERE student_id = ? AND prog_id = ?').get(id('QA-08'), 'p-tum').stage; d.close();
      check('…and an outcome only ever sits at the Decision stage', Number(st4) === 4, String(st4)); }
    a = await acts('QA-08');
    check('AC-03: two Activity entries (status, then stage)', a[0].what === 'Stage changed' && a[0].to === 'Visa' && a[1].what === 'Status changed in Offers' && a[1].to === 'Offer accepted');
    /* AC-06: undo restores exactly */
    const und = await call('/api/staff/student/' + id('QA-08') + '/undo', { method: 'POST', headers: { Cookie: admin }, body: { changeId: r.body.changeId } });
    check('only the person who made a change can undo it', und.status === 403);
    const und2 = await call('/api/staff/student/' + id('QA-08') + '/undo', { method: 'POST', headers: { Cookie: kavya }, body: { changeId: r.body.changeId } });
    check('AC-06: Undo puts back stage, status, details and the universities', und2.status === 200 && und2.body.row.stageKey === 'offers' && und2.body.row.status.label === 'Conditional offer' && und2.body.row.status.detail === 'TUM · conditions by 31 Mar 2027' && outc('p-rwth') === 'offer', JSON.stringify(und2.body).slice(0, 200));
    check('AC-06: "Change undone" in Activity', (await acts('QA-08'))[0].what === 'Change undone');
    check('a change cannot be undone twice', (await call('/api/staff/student/' + id('QA-08') + '/undo', { method: 'POST', headers: { Cookie: kavya }, body: { changeId: r.body.changeId } })).status === 409);
    r = await P('QA-08', '/stage-status', { status: 'waiting', v: vBefore });
    check('AC-09: a save from a stale screen is refused with who changed it', r.status === 409 && /just updated by Kavya Menon — refresh/.test(r.body.error), r.body.error);
    r = await P('QA-08', '/stage-status', { status: 'rejected', note: 'Back to the drawing board' });
    check('DL-07: All rejected marks open offers and submitted applications rejected; warns Blocked', r.status === 200 && /Blocked/.test(r.body.warning || '') && ['p-tum', 'p-rwth', 'p-kit'].every(p => outc(p) === 'rejected'), ['p-tum', 'p-rwth', 'p-kit'].map(outc).join(','));
    r = await P('QA-11', '/stage-status', { status: 'accepted', details: { progId: 'p-tum' } });
    check('DL-06: Applications only — accepted stays in Offers; the package ends here', r.status === 200 && r.body.row.stageKey === 'offers' && /package ends here/.test(r.body.endsHere || ''));
    { const d = new DatabaseSync(path.join(dir, 'glovels.db')); d.prepare("UPDATE applications SET outcome = 'rejected' WHERE student_id = ? AND prog_id = 'p-rwth'").run(id('QA-11')); d.close();
      const u = await call('/api/staff/student/' + id('QA-11') + '/undo', { method: 'POST', headers: { Cookie: kavya }, body: { changeId: r.body.changeId } });
      check('Undo refuses when somebody changed one of those applications since', u.status === 409 && /application was changed/.test(u.body.error), JSON.stringify(u.body)); }
    check('DL-08: Appointment booked without a centre is blocked', (await P('QA-09', '/stage-status', { status: 'booked', details: { appointmentAt: '2027-01-10' } })).status === 400);
    r = await P('QA-09', '/stage-status', { status: 'booked', details: { appointmentAt: '2027-01-10', centre: 'VFS Hyderabad' } });
    check('SS-09: detail "[date] · [centre]"', r.status === 200 && r.body.row.status.detail === '10 Jan 2027 · VFS Hyderabad');
    r = await P('QA-09', '/stage-status', { status: 'more', details: { requested: 'Bank statement for 6 months' } });
    check('DL-09: More documents asked — detail shows the request', r.status === 200 && r.body.row.status.detail === 'Bank statement for 6 months');
    check('DL-10: Refused without a reason is blocked', (await P('QA-09', '/stage-status', { status: 'refused' })).status === 400);
    r = await P('QA-09', '/stage-status', { status: 'approved', note: 'Granted' });
    check('DL-11: Approved — the journey ends here', r.status === 200 && /journey ends here/.test(r.body.endsHere || ''));

    /* ---------------------------------------------------- permissions */
    const RB = await board(RV);
    const r2 = RB.students.find(x => x.id === id('QA-02'));
    check('a counsellor in the student’s country sees the row, view only', !!r2 && r2.stage7.canEdit === false && /Kavya Menon/.test(r2.stage7.holderName), JSON.stringify(r2 && r2.stage7 && { e: r2.stage7.canEdit, h: r2.stage7.holderName }));
    r = await P('QA-02', '/stage-status', { status: 'sent', reason: 'x' }, ravi);
    check('PM-06: …and the server refuses their status change (403, "View only")', r.status === 403 && /View only — Kavya Menon’s student/.test(r.body.error), r.body.error);
    check('PM-06: …and their stage change', (await P('QA-02', '/stage', { to: 'writing' }, ravi)).status === 403);
    check('only admins see the migration', (await call('/api/staff/stage7/migration', K)).status === 403);
    const mina = await login(made['QA-07'].email, 'pw-' + S + '-pw1');
    const st = await call('/api/state', { headers: { Cookie: mina } });
    check('the student’s own screens carry no stage7 or status data', !/stage7|Interview requested|Ready to submit/.test(st.raw || ''));
    check('a student cannot call the stage routes', (await call('/api/staff/student/' + id('QA-07') + '/stage', { headers: { Cookie: mina } })).status >= 401);

    /* ---------------------------------------- migration, on the screen */
    { const mc = await browser.newContext({ viewport: { width: 1366, height: 900 } });
      await mc.addCookies([{ name: admin.split('=')[0], value: admin.split('=').slice(1).join('='), url: BASE }]);
      const mp = await mc.newPage();
      await mp.goto(BASE + '/admin.html', { waitUntil: 'domcontentloaded' });
      await until(async () => await mp.$('.otab[data-o="settings"]'));
      await mp.click('.otab[data-o="settings"]');
      await until(async () => await mp.isVisible('#s7Dry'));
      await mp.click('#s7Dry');
      await until(async () => /would move/.test(await mp.textContent('#s7MigOut')));
      const t = await mp.textContent('#s7MigOut');
      check('MG-01 (screen): Organisation → Settings runs the dry run and offers "Move the students"', /students would move/.test(t) && /Today → new stage/.test(t) && !!(await mp.$('#s7Go')), t.slice(0, 200));
      await mc.close(); }
    /* ------------------------------------------------------ migration */
    const dry = (await call('/api/staff/stage7/migration', A)).body;
    const openBefore = B.counts ? B.counts.open : null;
    check('MG-01: the dry run lists old → new counts and changes nothing', dry.dryRun === true && dry.counts.length > 0 && dry.toMove > 0 && dry.notesToImport === 1 && (await board()).students.find(x => x.id === id('QA-12')).stage7.stored === false, JSON.stringify(dry).slice(0, 220));
    check('MG-01: …refused without confirm', (await call('/api/staff/stage7/migration', { method: 'POST', headers: { Cookie: admin }, body: {} })).status === 400);
    const run1 = (await call('/api/staff/stage7/migration', { method: 'POST', headers: { Cookie: admin }, body: { confirm: true } })).body;
    check('MG-02: the migration moves the students not yet moved', run1.moved === dry.toMove && run1.notesImported === 1, JSON.stringify(run1).slice(0, 200));
    B = await board();
    check('MG-02/03: Enrolled → Onboarding, automatic', row('QA-12').stage7.stored && row('QA-12').stage7.stageKey === 'onboarding' && row('QA-12').stage7.status.source === 'auto', JSON.stringify(row('QA-12').stage7).slice(0, 160));
    check('MG-05: the old note is now a comment, author and date kept', (await call('/api/staff/student/' + id('QA-07') + '/comments?peek=1', A)).body.comments.some(c => c.text === 'Old note from the file' && /Kavya/.test(c.by) && /^2026-11-01/.test(c.at)));
    check('MG-06: one Activity entry "Moved to the new stage list"', (await acts('QA-12')).filter(x => x.what === 'Moved to the new stage list').length === 1);
    check('MG-07: open and closed counts unchanged', !openBefore || B.counts.open === openBefore);
    const run2 = (await call('/api/staff/stage7/migration', { method: 'POST', headers: { Cookie: admin }, body: { confirm: true } })).body;
    check('MG-08: a second run changes nothing', run2.moved === 0 && run2.notesImported === 0 && (await acts('QA-12')).filter(x => x.what === 'Moved to the new stage list').length === 1);

    /* ---------------------------------------------------------- screens */
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await ctx.addCookies([{ name: kavya.split('=')[0], value: kavya.split('=').slice(1).join('='), url: BASE }]);
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e && e.message || e)));
    await page.goto(BASE + '/ops#students', { waitUntil: 'domcontentloaded' });
    await until(async () => await page.$('#stuRows tr[data-stu="' + id('QA-02') + '"] [data-s7stage]'));
    const heads = await page.$$eval('#stuHead th:not(.km):not(.cbx)', t => t.map(x => x.textContent.trim()).filter(Boolean));
    /* Patch 355: the compact columns — the next step joined Status, and
       Pending from left for the quick views. */
    check('LY-01: column order Student · Stage · Status · next step · Comments · Counsellor', heads.join('|') === 'Student|Stage|Status · next step|Comments|Counsellor', heads.join('|'));
    check('LY-02: no sideways scrolling at 1366 px', await page.evaluate(() => { const t = document.querySelector('#stuView .stutbl'); return t.scrollWidth <= t.clientWidth + 1; }), String(await page.evaluate(() => { const t = document.querySelector('#stuView .stutbl'); return t.scrollWidth + ' > ' + t.clientWidth + ' ' + [...t.querySelectorAll('thead th')].map(x => x.textContent.trim().slice(0, 8) + ':' + Math.round(x.getBoundingClientRect().width)).join(','); })));
    const cell = await page.textContent('#stuRows tr[data-stu="' + id('QA-02') + '"] td.s7s');
    check('ST-01: the Stage cell — the number and the name, no days', /Shortlisting/.test(cell) && (await page.textContent('#stuRows tr[data-stu="' + id('QA-02') + '"] .stdd .n')) === '3' && !/day/.test(cell), cell);
    /* The seven-segment bar lives in the side panel now. */
    await page.click('#stuRows tr[data-stu="' + id('QA-10') + '"] .stnm');
    await until(async () => (await page.$$('#stuPanel .s7bar i')).length === 7);
    check('ST-02: QA-10’s panel shows dashed segments for the skipped stages', (await page.$$('#stuPanel .s7bar i.k')).length === 5);
    await page.keyboard.press('Escape'); await sleep(250);
    /* ST-03 the counsellor's stage menu */
    await page.click('#stuRows tr[data-stu="' + id('QA-02') + '"] [data-s7stage]');
    await until(async () => await page.$('.s7menu'));
    const items = await page.$$eval('.s7menu li[data-i]', l => l.map(x => ({ t: x.textContent, d: x.getAttribute('aria-disabled') === 'true' })));
    check('ST-03: seven stages, current ticked, earlier ones "admin only", then Put on hold…', items.length === 8 && /✓3 · Shortlisting/.test(items[2].t) && items[0].d && /admin only/.test(items[0].t) && /Put on hold/.test(items[7].t), JSON.stringify(items).slice(0, 300));
    check('LY-03: the menu takes the keyboard focus', await page.evaluate(() => !!document.activeElement.closest('.s7menu')));
    await page.keyboard.press('Escape'); await sleep(150);
    check('LY-03: Esc closes the menu and focus goes back to the control', !(await page.$('.s7menu')) && await page.evaluate(() => !!document.activeElement.closest('[data-s7stage]')));
    /* ST-04 via the screen, then Undo */
    await page.click('#stuRows tr[data-stu="' + id('QA-02') + '"] [data-s7stage]');
    await until(async () => await page.$('.s7menu'));
    await page.click('.s7menu li[data-i="3"]');
    await until(async () => /Writing/.test(await page.textContent('#stuRows tr[data-stu="' + id('QA-02') + '"] td.s7s')));
    check('ST-04: next stage saves at once with a message and Undo', /Writing · saved to Activity/.test(await page.textContent('#stuToastMsg')) && await page.isVisible('#stuToastUndo'));
    check('the row updates without reloading the list', (await page.textContent('#stuRows tr[data-stu="' + id('QA-02') + '"] .stdd .n')) === '4');
    await page.click('#stuToastUndo');
    await until(async () => /Shortlisting/.test(await page.textContent('#stuRows tr[data-stu="' + id('QA-02') + '"] td.s7s')));
    check('AC-06: Undo from the screen puts it back', await until(async () => (await page.textContent('#stuRows tr[data-stu="' + id('QA-02') + '"] .stdd .n')) === '3'));
    /* AU-07 the automatic note, "ends the stage" */
    await page.click('#stuRows tr[data-stu="' + id('QA-02') + '"] [data-s7status]');
    await until(async () => await page.$('.s7menu'));
    const mt = await page.textContent('.s7menu');
    check('AU-07 / SS-02: automatic note at the top; the stage’s statuses in order; "ends the stage" on the last', /Automatic — Glovels fills this in from the shortlist\. Picking a status here overrides it/.test(mt) && /Building shortlist.*Sent to student.*Approvedends the stage/.test(mt), mt);
    const a02 = (await acts('QA-02')).length;
    /* DL-12: a dialog, then Esc */
    await page.click('.s7menu li[data-i="1"]');
    await until(async () => await page.evaluate(() => { const d = document.getElementById('s7Dlg'); return d && d.open; }));
    const dh = await page.textContent('#s7Dlg .h');
    check('DL-13: the dialog shows from → to and "by [user] · [student]"', /Override the automatic status/.test(dh) && /Approved|Sent to student/.test(dh) && /by Kavya Menon · QA-02 -QA/.test(dh), dh);
    await page.click('#s7Dlg .go'); await sleep(150);
    check('AU-11: Save without a reason is blocked; the box is highlighted', await page.evaluate(() => document.getElementById('s7Dlg').open) && (await page.$$('#s7Dlg .bad')).length === 1);
    await page.keyboard.press('Escape'); await sleep(200);
    check('DL-12: Esc closes and nothing changes', !(await page.evaluate(() => document.getElementById('s7Dlg').open)) && (await acts('QA-02')).length === a02);
    /* FL (patch 355: the filters live in More filters) */
    if (await page.$eval('#stuMore', e => e.hidden)) await page.click('#stuMoreBtn');
    await page.selectOption('#stuStage', 'visa'); await sleep(150);
    const vopts = await page.$$eval('#stuStat option', o => o.map(x => x.textContent).filter(t => t !== 'Every status'));
    check('FL-02: with Visa chosen, only the seven Visa statuses', vopts.length === 7 && vopts[0] === 'Gathering documents', vopts.join(','));
    await page.selectOption('#stuStat', 'visa:approved'); await sleep(150);
    const vis = await page.$$eval('#stuRows tr[data-stu]', t => t.map(x => Number(x.dataset.stu)));
    check('FL-02: choosing Approved lists only those students', vis.length === 1 && vis[0] === id('QA-09'), vis.join(','));
    await page.selectOption('#stuStage', 'offers'); await sleep(150);
    check('FL-03: changing the stage clears a status from another stage', await page.inputValue('#stuStat') === '');
    await page.selectOption('#stuStage', ''); await sleep(100);
    const groups = await page.$$eval('#stuStat optgroup', g => g.length);
    check('FL-01: no stage chosen — statuses grouped by stage (7 groups)', groups === 7);
    await page.selectOption('#stuFill', 'manual'); await sleep(150);
    const man = await page.$$eval('#stuRows tr[data-stu]', t => t.length);
    check('FL-04: "Set by hand" lists only files with a hand-set status', man >= 4 && !(await page.$('#stuRows tr[data-stu="' + id('QA-01') + '"]')));
    await page.selectOption('#stuFill', ''); await sleep(100);
    await page.screenshot({ path: '/tmp/stage7-list.png' });

    /* PM-01 view only on the screen */
    const rc = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await rc.addCookies([{ name: ravi.split('=')[0], value: ravi.split('=').slice(1).join('='), url: BASE }]);
    const rp = await rc.newPage();
    rp.on('pageerror', e => errs.push('ravi: ' + String(e && e.message || e)));
    await rp.goto(BASE + '/ops#students', { waitUntil: 'domcontentloaded' });
    await until(async () => await rp.$('#stuRows tr[data-stu="' + id('QA-02') + '"]'));
    /* Patch 355 (spec SL-56): somebody else's student has no stage or
       status controls on the row — read-only labels, nothing to click. */
    const qa2 = '#stuRows tr[data-stu="' + id('QA-02') + '"]';
    check('PM-01: Stage and Status show as read-only labels for somebody else’s student', !!(await rp.$(qa2 + ' .stdd.ro')) && !!(await rp.$(qa2 + ' .stst.ro'))
      && !(await rp.$(qa2 + ' [data-s7stage]')) && !(await rp.$(qa2 + ' [data-s7status]')));
    await rp.click(qa2 + ' .stst.ro'); await sleep(300);
    check('PM-01: clicking the label opens no menu', !(await rp.$('.s7menu')));
    await rc.close();

    /* The file */
    await page.goto(BASE + '/counsellor.html?student=' + id('QA-08') + '&tab=activity', { waitUntil: 'domcontentloaded' });
    /* Patch 347: the file draws the stage and status in its own bar. */
    await until(async () => await page.$('#sfBar [data-s7status]') && await page.$('#s7Act .s7a li'));
    check('ST-12 / SS-10: the file shows the Stage and "Status in Offers"', /Offers/.test(await page.textContent('#sfBar')) && /Status in Offers/.test(await page.textContent('#sfBar')) && /All rejected/.test(await page.textContent('#sfBar')));
    check('AC-01: the file’s Activity lists the stage and status changes, newest first', /Status changed in Offers/.test(await page.textContent('#s7Act .s7a li:first-child')) && /Change undone/.test(await page.textContent('#s7Act')));
    await page.click('#sfBar [data-s7status]');
    await until(async () => await page.$('.s7menu'));
    await page.click('.s7menu li[data-i="0"]');
    await until(async () => /Waiting for decisions/.test(await page.textContent('#sfBar')));
    check('SS-10: a change in the file shows there at once, with Undo', /Waiting for decisions/.test(await page.textContent('#sfBar')) && await until(async () => await page.isVisible('#sfToast button'), 3000));
    B = await board();
    check('…and on the list', row('QA-08').stage7.status.label === 'Waiting for decisions');
    await page.screenshot({ path: '/tmp/stage7-file.png' });

    /* Command centre: the seven stops */
    const ap = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
    await ap.context().addCookies([{ name: admin.split('=')[0], value: admin.split('=').slice(1).join('='), url: BASE }]);
    await ap.goto(BASE + '/ops', { waitUntil: 'domcontentloaded' });
    /* Patch 364: "Students by stage" — seven cells, the stage names from the stage list. */
    await until(async () => (await ap.$$('#ccStages button[data-cck]')).length === 7);
    const stops = await ap.$$eval('#ccStages button .k span', s => s.map(x => x.textContent));
    check('the Command centre journey is the seven stages', stops.join('|') === 'Onboarding|Profile & documents|Shortlisting|Writing|Applying|Offers|Visa', stops.join('|'));

    const real = errs.filter(e => !/unsafe-eval|Content Security Policy/.test(e));
    check('no script errors', !real.length, real.join(' | ').slice(0, 300));
  } catch (e) {
    check('ran to the end', false, String(e && e.stack || e).slice(0, 600));
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  console.log(ok.map(x => '  ✓ ' + x).join('\n'));
  if (bad.length) console.log(bad.map(x => '  ✗ ' + x).join('\n'));
  console.log('\n' + ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
