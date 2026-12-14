/**
 * Patch 356: Letters & CV on the student file.
 *
 * Follows "Letters & CV, Reviews and My writing — Test cases" (12 Dec 2026):
 * the QA accounts (QA Admin, QA Counsellor A, QA Writer B, QA Reviewer C,
 * QA Staff D), the QA students S-1 … S-4 and the catalogue's QA Uni A, B, C
 * and D, and the cases of groups 2, 3 and 4 (LC, UP, AP, DS) and the
 * permission cases PS-01 … PS-07, PS-09 and PS-10 that this patch covers.
 * The rules are resent straight to the routes as well as used on the screen.
 *
 *   node tests/letterstest.js        (its own server on 8357)
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8357);
const BASE = 'http://localhost:' + PORT;
const DIR = '/tmp/db-letters-' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note == null ? '' : ' — ' + String(note).slice(0, 300)));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };
const jar = {};
async function req(who, method, p, body, hdrs) {
  const h = Object.assign({ 'content-type': 'application/json' }, hdrs || {});
  if (jar[who]) h.cookie = jar[who];
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (set.length) jar[who] = set.map(c => c.split(';')[0]).join('; ');
  let j = {}; try { j = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body: j };
}
async function upload(who, itemId, name, buf, rev) {
  const fd = new FormData();
  fd.append('file', new Blob([buf]), name);
  if (rev != null) fd.append('rev', String(rev));
  const r = await fetch(BASE + '/api/staff/items/' + itemId + '/versions', { method: 'POST', headers: jar[who] ? { cookie: jar[who] } : {}, body: fd });
  let j = {}; try { j = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body: j };
}

/* A file sent straight onto the student's Documents (the staff route). */
async function docUpload(who, sid, key, name, buf) {
  const fd = new FormData();
  fd.append('file', new Blob([buf]), name);
  const r = await fetch(BASE + '/api/staff/student/' + sid + '/document/' + key + '/file', { method: 'POST', headers: jar[who] ? { cookie: jar[who] } : {}, body: fd });
  let j = {}; try { j = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body: j };
}

/* ------------------------------------------------------------ the files */
/* A real .docx is a zip; a PDF starts %PDF. Small enough to write here. */
const PDF = t => Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n% ' + t + '\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const DOCX = t => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(' word/document.xml ' + t)]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const BIG = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(12 * 1024 * 1024, 32)]);

const istDay = (offset) => { const t = new Date(Date.now() + 5.5 * 3600e3 + (offset || 0) * 864e5); return t.toISOString().slice(0, 10); };

(async () => {
  fs.rmSync(DIR, { recursive: true, force: true }); fs.mkdirSync(DIR, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DIR, FX_AUTO: 'off', GEO_AUTO: 'off', GUARD: 'off', LETTERS_DIGEST_HOUR: '0', LETTERS_DIGEST_HOURS: '24', LETTERS_SWEEP_MS: '1500' }) });
  let browser = null;
  const D = () => new DatabaseSync(path.join(DIR, 'glovels.db'));
  try {
    for (let i = 0; i < 90; i++) { await sleep(400); try { if ((await req('x', 'GET', '/api/health')).status === 200) break; } catch (e) { /* up soon */ } }
    await req('a', 'POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    const adminId = ((await req('a', 'GET', '/api/auth/me')).body.user || {}).id;

    /* --------------------------------------------------------- the accounts */
    const S = String(Date.now()).slice(-6), PW = 'pw-lc-' + S + '-x', made = {};
    let n = 0;
    async function mk(tag, name) {
      const email = 'lc' + tag.toLowerCase().replace(/[^a-z0-9]/g, '') + S + '@example.com';
      const sr = await req(tag, 'POST', '/api/auth/signup', { name, email, phone: '96' + String(10 + n) + S, password: PW, terms: true }, { 'x-forwarded-for': '203.0.113.' + (40 + (n++)) });
      const d = D(); const row = d.prepare('SELECT id FROM students WHERE email = ?').get(email); d.close();
      if (!row) throw new Error('signup failed for ' + tag + ': ' + sr.status + ' ' + JSON.stringify(sr.body).slice(0, 200));
      made[tag] = { id: Number(row.id), email, name };
      return Number(row.id);
    }
    for (const [tag, name] of [['CA', 'QA Counsellor A'], ['WB', 'QA Writer B'], ['RC', 'QA Reviewer C'], ['SD', 'QA Staff D'],
      ['S1', 'QA Student One'], ['S2', 'QA Student Two'], ['S3', 'QA Student Three'], ['S4', 'QA Student Four'],
      ['S5', 'QA Student Five'], ['S6', 'QA Student Six'], ['S7', 'QA Student Seven'],
      /* Patches 358/359: a writer and a reviewer of their own, so My writing and Reviews hold exactly the spec's set-up. */
      ['WE', 'QA Writer E'], ['RF', 'QA Reviewer F'], ['S8', 'QA Student Eight'], ['S9', 'QA Student Nine'],
      /* Patch 360: a student with a profile, an agency's student, and two agencies. */
      ['S10', 'QA Student Ten'], ['S11', 'QA Student Eleven'], ['S12', 'QA Student Twelve'], ['S13', 'QA Student Thirteen'], ['P1', 'QA Partner P'], ['P2', 'QA Partner Two']]) await mk(tag, name);
    const id = t => made[t].id;
    {
      const d = D();
      for (const t of ['CA', 'WB', 'RC', 'SD', 'WE', 'RF']) d.prepare("UPDATE students SET role = 'counsellor' WHERE id = ?").run(id(t));
      d.close();
    }
    for (const t of ['CA', 'WB', 'RC', 'SD', 'WE', 'RF']) await req(t, 'POST', '/api/auth/login', { email: made[t].email, password: PW });
    for (const t of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10', 'S11']) await req('a', 'PUT', '/api/staff/student/' + id(t) + '/counsellor', { counsellorId: id('CA') });

    /* The organisation's default reviewer: QA Reviewer C. */
    let r = await req('CA', 'PUT', '/api/staff/letters/settings', { defaultReviewerId: id('RC') });
    check('settings: only an admin chooses the default reviewer', r.status === 403, r.status);
    r = await req('a', 'PUT', '/api/staff/letters/settings', { defaultReviewerId: id('RC') });
    check('settings: the admin sets QA Reviewer C as the default reviewer', r.status === 200 && r.body.defaultReviewer && r.body.defaultReviewer.id === id('RC'), JSON.stringify(r.body));

    /* ------------------------------------------------------ the catalogue */
    const uni = async (key, name, asks, deadlineIn) => {
      const rr = await req('a', 'PUT', '/api/staff/programme', {
        program: 'MSc ' + key + ' Management', university: name, country: 'DE', level: 'master', field: 'Business & Management',
        isPublic: false, feeModel: 'free', totalInr: 0, intakes: [{ season: 'winter', deadline: istDay(deadlineIn) }],
        reqs: Object.assign({ sopNeeded: 'no', mlNeeded: 'no', lorCount: '0' }, asks) });
      const pid = rr.body && (rr.body.id || (rr.body.programme && rr.body.programme.id));
      if (!pid) throw new Error('programme ' + key + ': ' + rr.status + ' ' + JSON.stringify(rr.body).slice(0, 200));
      return String(pid);
    };
    const U = {
      A: await uni('A', 'QA Uni A', { sopNeeded: 'yes', lorCount: '2', wordLimit: '1000' }, 16),
      B: await uni('B', 'QA Uni B', { mlNeeded: 'yes', lorCount: '1' }, 34),
      C: await uni('C', 'QA Uni C', { sopNeeded: 'yes' }, 5),
      D: await uni('D', 'QA Uni D', { sopNeeded: 'yes', mlNeeded: 'yes', lorCount: '1' }, 40),
    };
    r = await req('a', 'GET', '/api/catalogue');
    const pa = ((r.body && (r.body.programmes || r.body)) || []).find(p => String(p.id) === U.A);
    check('catalogue: SOP needed, motivation letter needed and the number of LORs are saved on a course', pa && pa.reqs && pa.reqs.sopNeeded === true && pa.reqs.mlNeeded === false && pa.reqs.lorCount === 2 && pa.reqs.wordLimit === 1000, JSON.stringify(pa && pa.reqs));
    r = await req('a', 'PUT', '/api/staff/programme', { id: U.D, program: 'MSc D Management', university: 'QA Uni D', country: 'DE', level: 'master', field: 'Business & Management', isPublic: false, feeModel: 'free', totalInr: 0, intakes: [{ season: 'winter', deadline: istDay(40) }], reqs: { lorCount: '4' } });
    check('catalogue: 4 LORs is refused (0–3)', r.status === 422, r.status + ' ' + JSON.stringify(r.body).slice(0, 120));

    /* The shortlists, straight in (what a counsellor's "+ Add a university" stores). */
    const list = (t, pid) => {
      const d = D();
      const p = d.prepare('SELECT * FROM programmes WHERE id = ?').get(pid);
      d.prepare('INSERT OR REPLACE INTO shortlist (student_id, prog_id, program, university, added_by, added_at, intakes) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id(t), pid, p.program, p.university, 'office', new Date().toISOString(), p.intakes || '[]');
      d.close();
    };
    list('S1', U.A); list('S1', U.B); list('S3', U.C); list('S4', U.A); list('S5', U.A); list('S5', U.B); list('S8', U.A); list('S8', U.B); list('S9', U.A); list('S9', U.C); list('S10', U.A); list('S10', U.B);

    module.exports = { req, upload, docUpload, check, id, U, D, PDF, DOCX, PNG, BIG, istDay, BASE, made, PW, adminId, DIR, cookie: w => jar[w] || '' };
    await require('./letters-cases.js')(module.exports, () => browser, b => { browser = b; });
    /* Patch 357: the shortlist adds letters; Writing from the letters. */
    if (!process.env.LC_API_ONLY && !process.env.LC_JOURNEY_ONLY) await require('./letters-357.js')(module.exports, () => browser, b => { browser = b; });
    /* Patches 358 and 359: My writing and Reviews. */
    if (!process.env.LC_API_ONLY && !process.env.LC_JOURNEY_ONLY) await require('./letters-358.js')(module.exports, () => browser, b => { browser = b; });
    /* Patch 360: checks, the view card, emails, the daily list, the day-3 task. */
    if (!process.env.LC_API_ONLY && !process.env.LC_JOURNEY_ONLY) await require('./letters-360.js')(module.exports, () => browser, b => { browser = b; });
    /* One student's letters start to finish, through the screens (screenshots in $LC_SHOTS). */
    if (!process.env.LC_API_ONLY) await require('./letters-journey.js')(module.exports, () => browser, b => { browser = b; });
  } catch (e) {
    bad.push('crashed: ' + (e && e.stack || e));
  } finally {
    try { if (browser) await browser.close(); } catch (e) { /* closing */ }
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
    console.log(ok.map(x => 'ok   ' + x).join('\n'));
    if (bad.length) console.log(bad.map(x => 'FAIL ' + x).join('\n'));
    console.log('\n' + ok.length + ' passed, ' + bad.length + ' failed');
    process.exit(bad.length ? 1 : 0);
  }
})();
