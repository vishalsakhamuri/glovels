/**
 * Patch 365: the SLA switch and limits live under Organisation → Settings.
 * (They left the Command centre in Patch 364.)
 *
 *   node tests/slasettingstest.js        (its own server on 8365)
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8365);
const BASE = 'http://localhost:' + PORT;
const DIR = '/tmp/db-slaset-' + PORT;
const CHROME = process.env.CHROME || undefined;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note == null ? '' : ' — ' + String(note).slice(0, 300)));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };
let cookie = '';
async function req(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (set.length) cookie = set.map(c => c.split(';')[0]).join('; ');
  let j = {}; try { j = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body: j };
}

(async () => {
  fs.rmSync(DIR, { recursive: true, force: true }); fs.mkdirSync(DIR, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DIR, FX_AUTO: 'off', GEO_AUTO: 'off', GUARD: 'off' }) });
  let browser = null;
  try {
    for (let i = 0; i < 90; i++) { await sleep(400); try { if ((await req('GET', '/api/health')).status === 200) break; } catch (e) { /* up soon */ } }
    await req('POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    const before = (await req('GET', '/api/staff/command/sla')).body;
    check('the SLA clocks start on', before.on === true, JSON.stringify(before));
    browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
    const cks = cookie.split('; ').map(x => { const i = x.indexOf('='); return { name: x.slice(0, i), value: x.slice(i + 1), domain: 'localhost', path: '/' }; });
    for (const [w, h, mob] of [[1300, 900, false], [390, 844, true]]) {
      const c = await browser.newContext({ viewport: { width: w, height: h }, isMobile: mob, hasTouch: mob });
      await c.addCookies(cks);
      const p = await c.newPage();
      const errs = []; p.on('pageerror', e => errs.push(e.message));
      await p.goto(BASE + '/admin.html');
      await p.click('.otab[data-o="settings"]');
      const shown = await until(() => p.evaluate(() => !!document.getElementById('slaOnSw') && document.querySelectorAll('#slaSet [data-rule]').length > 0));
      check(w + ': Organisation → Settings shows SLAs with the switch, response times and steps', shown && (await p.$$('#slaSet input[name^="c_"]')).length === 4);
      check(w + ': nothing sideways', (await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0);
      if (w === 1300) {
        await p.click('#slaOnSw');
        check('switching off says what it means', /nothing is shown as late/.test(await p.textContent('#slaWS')) && !(await p.$eval('#slaOffNote', e => e.hidden)));
        await p.fill('#slaSet input[name="c_docs"]', '36');
        await p.click('#slaSet button[type=submit]');
        await until(async () => /Saved/.test(await p.textContent('#slaMsg')));
        const after = (await req('GET', '/api/staff/command/sla')).body;
        check('Save: the clocks are off, the limit is kept', after.on === false && Number(after.clocks.docs) === 36, JSON.stringify(after));
        await p.reload(); await p.click('.otab[data-o="settings"]');
        await until(() => p.evaluate(() => !!document.getElementById('slaOnSw')));
        check('after a reload the switch reads off', (await p.getAttribute('#slaOnSw', 'aria-checked')) === 'false');
        await p.click('#slaOnSw'); await p.click('#slaSet button[type=submit]');
        await until(async () => /Saved/.test(await p.textContent('#slaMsg')));
        check('switching back on saves', (await req('GET', '/api/staff/command/sla')).body.on === true);
        const firstRule = await p.getAttribute('#slaSet [data-rule]', 'data-rule');
        await p.click('#slaSet [data-rule="' + firstRule + '"] [data-sw]'); await p.click('#slaSet button[type=submit]');
        await until(async () => /Saved/.test(await p.textContent('#slaMsg')));
        const rules = (await req('GET', '/api/staff/task-rules')).body.rules || [];
        check('a step switched off is saved', (rules.find(r => r.key === firstRule) || {}).off === true, firstRule);
      }
      check(w + ': no page errors', !errs.length, errs.join(' | '));
      await c.close();
    }
  } catch (e) {
    check('test ran to the end', false, e.stack);
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
    fs.rmSync(DIR, { recursive: true, force: true });
    ok.forEach(x => console.log('PASS ' + x));
    bad.forEach(x => console.log('FAIL ' + x));
    console.log('\n' + ok.length + ' passed, ' + bad.length + ' failed');
    process.exit(bad.length ? 1 : 0);
  }
})();
