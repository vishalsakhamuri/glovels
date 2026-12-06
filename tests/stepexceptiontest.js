/**
 * Patch 330: exceptional approval on EVERY step, and the visa documents on the file.
 *
 * Owner, 24 Nov: "counsellor has the option to move it forward in case a few
 * documents are missing, saying exceptional approval, with some comment —
 * sometimes a few documents may not be needed."
 *
 * Boots its own server on a fresh database (the demo student, whose required
 * documents are not all verified) and checks: the documents step is refused
 * as before and says the exception door is open; an approval needs a real
 * reason; a counsellor can give one and the step closes, with their name, the
 * time, the reason and the documents that were missing kept on the file and
 * in the audit log; the journey moves on; the documents count is NOT faked;
 * reopening withdraws it; other steps and students cannot use it; and the
 * counsellor's screen does all of this.
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');

const ROOT = '/home/claude/glovels/build';
const PORT = 8330;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + note : ''));

const call = (path, opts) => new Promise(resolve => {
  const req = http.request({ host: 'localhost', port: PORT, path, method: (opts && opts.method) || 'GET',
    headers: Object.assign({ 'Content-Type': 'application/json' }, (opts && opts.headers) || {}) }, res => {
    let out = ''; res.on('data', c => { out += c; }); res.on('end', () => {
      let j = null; try { j = JSON.parse(out || '{}'); } catch (e) { j = { raw: out }; }
      resolve({ status: res.statusCode, body: j, headers: res.headers });
    });
  });
  req.on('error', () => resolve({ status: 0, body: {}, headers: {} }));
  if (opts && opts.body) req.write(typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body));
  req.end();
});
const login = async (email) => {
  const r = await call('/api/auth/login', { method: 'POST', body: { email, password: 'glovels123' } });
  return String((r.headers['set-cookie'] || [])[0] || '').split(';')[0];
};

(async () => {
  const dir = '/tmp/db-stepexc-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off' }) });
  try {
    for (let i = 0; i < 50; i++) { await new Promise(r => setTimeout(r, 400)); if ((await call('/api/health')).status === 200) break; }
    const admin = await login('admin@glovels.com');
    const kavya = await login('kavya@glovels.com');
    const student = await login('student@glovels.com');
    const K = { Cookie: kavya };
    const roster = await call('/api/staff/students', { headers: { Cookie: admin } });
    const sid = ((roster.body.students || roster.body) || [])[0].id;
    const fileOf = async () => (await call('/api/staff/student/' + sid, { headers: K })).body;
    const tasksOf = async () => (await call('/api/staff/student/' + sid + '/tasks', { headers: K })).body.tasks || [];
    const put = (id, body, who) => call('/api/staff/task/' + id, { method: 'PUT', headers: who || K, body });

    const stepOf = async k => ((await fileOf()).timeline.steps || []).find(x => x.key === k);
    /* ---- a step locked behind an earlier one (the demo file: visa application, behind the visa documents) ---- */
    const v0 = await stepOf('visa');
    check('the visa application step is locked behind the visa documents', v0 && v0.state === 'locked' && /Unlocks after/.test(v0.lockReason), JSON.stringify(v0 && [v0.state, v0.lockReason]));
    check('and offers exceptional approval', v0 && v0.canException === true);
    const vd0 = await stepOf('visadecision');
    check('the visa decision step waits for it', vd0 && vd0.state === 'locked', vd0 && vd0.lockReason);
    const short = await put(v0.id, { status: 'done', exception: 'too short' });
    check('a reason of a few letters is refused', short.status === 422, String(short.status));
    const why = 'Visa filed by the family’s own agent on 20 Nov; we only follow the decision.';
    const yes = await put(v0.id, { status: 'done', exception: why });
    check('a counsellor can move a locked step forward with a reason', yes.status === 200, yes.status + ' ' + JSON.stringify(yes.body).slice(0, 160));
    const f1 = await fileOf();
    const ex = (f1.docException || {}).visa;
    check('the approval is on the file, with who and what was stopping it', !!ex && ex.note === why && /Kavya/.test(ex.by) && /visa documents/.test(ex.missing.join(' ')), JSON.stringify(ex).slice(0, 220));
    const v1 = (f1.timeline.steps || []).find(x => x.key === 'visa');
    check('the step is done and says so', v1 && v1.state === 'done' && v1.exception && v1.exception.note === why);
    const vd1 = (f1.timeline.steps || []).find(x => x.key === 'visadecision');
    check('which unlocks the visa decision step', vd1 && vd1.state !== 'locked', JSON.stringify(vd1 && [vd1.state, vd1.lockReason]));
    check('that step cannot be ticked without a decision, but offers the exception', vd1 && !!vd1.block && vd1.canException === true, vd1 && vd1.block);
    check('ticking it plainly is still refused', (await put(vd1.id, { status: 'done' })).status === 409);
    check('moving it forward by exception works too', (await put(vd1.id, { status: 'done', exception: 'Decision handled by the family; student has the visa stamped.' })).status === 200);
    const pd = await stepOf('predeparture');
    check('and pre-departure is no longer locked behind the visa', pd && pd.state !== 'locked', JSON.stringify(pd && [pd.state, pd.lockReason]));
    const vdocs = await stepOf('visadocs');
    const y3 = await put(vdocs.id, { status: 'done', exception: 'Visa documents are with the family’s agent, not with us.' });
    const ex3 = ((await fileOf()).docException || {}).visadocs;
    check('the visa documents step records which documents were missing', y3.status === 200 && !!ex3 && /visa documents are verified/.test(ex3.missing.join(' ')), JSON.stringify(ex3).slice(0, 200));
    const plain = ((await fileOf()).timeline.steps || []).find(x => x.state !== 'done' && x.state !== 'locked' && !x.block);
    if (plain) check('a step that can simply be ticked has no exception door', !plain.canException
      && (await put(plain.id, { status: 'done', exception: 'This step should not need anything more' })).status === 409);
    /* ---- reopening withdraws ---- */
    check('reopening the visa application step works', (await put(v0.id, { status: 'open' })).status === 200);
    const f3 = await fileOf();
    check('and withdraws its approval only', !(f3.docException || {}).visa && !!(f3.docException || {}).visadecision, JSON.stringify(Object.keys(f3.docException || {})));
    const aud = JSON.stringify((await call('/api/staff/content', { headers: { Cookie: admin } })).body || {});
    check('both are in the audit trail', /exceptional approval/.test(aud) && /withdrew an exceptional approval/.test(aud));
    /* undo the rest so the screen below starts from the demo file */
    await put(vd1.id, { status: 'open' }); await put(vdocs.id, { status: 'open' });

    /* ---- Financial documents are for the visa, not the profile step ---- */
    const fz = await fileOf();
    check('Financial documents are no longer required for the profile step', !(fz.readiness.docs || []).some(d => d.key === 'finance') && fz.readiness.of === 9, fz.readiness.of + ' ' + (fz.readiness.docs || []).map(d => d.key).join(','));

    /* ---- the offer letter, uploaded on the application, lands in the visa file ---- */
    const offerApp = Object.entries(fz.apps || {}).find(([k, a]) => ['offer', 'enrolled'].includes(String(a.outcome)));
    check('the demo file has an application with an offer', !!offerApp, JSON.stringify(Object.values(fz.apps || {}).map(a => a.outcome)));
    if (offerApp) {
      const boundary = '----x' + Date.now();
      const pdf = '%PDF-1.4\n1 0 obj<<>>endobj\n' + '% offer letter test padding\n'.repeat(12) + 'trailer<<>>\n%%EOF';
      const body = '--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="offer-letter.pdf"\r\nContent-Type: application/pdf\r\n\r\n' + pdf + '\r\n--' + boundary + '--\r\n';
      const up = await call('/api/staff/student/' + sid + '/document/app:' + offerApp[0] + ':decision/file',
        { method: 'POST', headers: { Cookie: kavya, 'Content-Type': 'multipart/form-data; boundary=' + boundary }, body });
      check('the offer letter uploads on the application', up.status === 200, up.status + ' ' + JSON.stringify(up.body).slice(0, 120));
      const fo = await fileOf();
      const vo = (fo.docs || []).filter(d => d.key === 'visa-offer');
      check('and is in the visa file as the offer letter, verified', vo.length === 1 && (vo[0].slot || vo[0].status) === 'ok', JSON.stringify(vo).slice(0, 200));
      const again = await call('/api/staff/student/' + sid + '/document/app:' + offerApp[0] + ':decision/file',
        { method: 'POST', headers: { Cookie: kavya, 'Content-Type': 'multipart/form-data; boundary=' + boundary }, body });
      check('a second letter does not file a second copy', again.status === 200 && ((await fileOf()).docs || []).filter(d => d.key === 'visa-offer').length === 1);
    }

    /* ---- the visa documents on the file ---- */
    const br = await chromium.launch();
    const ctx = await br.newContext({ viewport: { width: 1360, height: 900 } });
    await ctx.addCookies([{ name: kavya.split('=')[0], value: kavya.split('=').slice(1).join('='), url: 'http://localhost:' + PORT }]);
    const p = await ctx.newPage();
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.goto('http://localhost:' + PORT + '/counsellor.html?student=' + sid + '&tab=file'); await p.waitForTimeout(2500);
    /* Patch 347: the visa documents are a group of the one documents list. */
    await p.click('#sfdF [data-f="all"]');
    await p.click('#sfdList [data-sfa="group"][data-g="visa"][aria-expanded="false"]').catch(() => {});
    const vis = await p.$('#sfdList .sfd-g[data-g="visa"]');
    check('the file lists the visa documents', !!vis && /Blocked account or proof of funds/.test(await vis.textContent()) && /Travel and health insurance/.test(await vis.textContent()));
    const visRows = await p.$$('#sfdList .sfd-g[data-g="visa"] .sfd-row');
    const visUp = await p.$$('#sfdList .sfd-g[data-g="visa"] [data-sfa="upload"], #sfdList .sfd-g[data-g="visa"] [data-sfa="replace"]');
    check('each with its own Upload', visRows.length >= 8 && visUp.length >= visRows.length, visRows.length + ' rows, ' + visUp.length + ' buttons');
    check('and what is still missing for the application, with Upload', (await p.$$('#sfdList .sfd-g[data-g="req"] [data-sfa="upload"]')).length >= 1);
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('#sfdList [data-sfa="upload"][data-key="visa-insurance"]')]);
    await fc.setFiles({ name: 'insurance.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n' + '% insurance test padding\n'.repeat(12) + 'trailer<<>>\n%%EOF') });
    await p.waitForTimeout(2500);
    const said = await p.textContent('#sfToast').catch(() => '');
    const docs = ((await fileOf()).docs || []).filter(d => d.key === 'visa-insurance');
    check('a counsellor can upload a visa document from there', docs.length === 1, said + ' ' + docs.length);
    const row = await p.$('#sfdList .sfd-row[data-dockey="visa-insurance"]');
    check('and the row then shows it as In review', row && /In review/.test(await row.textContent()), row && (await row.textContent()).slice(0, 120));
    await p.click('.tab[data-t="tasks"]').catch(() => {}); await p.waitForTimeout(500);
    const tt = await p.textContent('#t-tasks').catch(() => '');
    check('the offer button says Upload offer letter', /Upload offer letter/.test(await p.textContent('body')));
    check('the Tasks tab offers exceptional approval on locked steps too', (await p.$$('#t-tasks li.locked [data-task-exc]')).length >= 1, tt.slice(0, 200));
    check('the page has no script errors', errs.length === 0, errs.join(' | '));
    await br.close();
  } catch (e) {
    bad.push('the suite ran to the end — ' + (e && e.stack || e));
  } finally {
    try { process.kill(-child.pid); } catch (e) {}
  }
  ok.forEach(n => console.log('  ✓ ' + n));
  bad.forEach(n => console.log('  ✗ ' + n));
  console.log('\nstepexceptiontest: ' + ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
