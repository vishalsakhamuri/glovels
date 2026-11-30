/**
 * Patch 337: "Turn on notifications" lives in the bell, not on the page.
 *
 * On every office screen with a bell: the banner is not on the page; the bell
 * wears an amber dot and says where to turn notifications on; opening it shows
 * the switch first, and it survives the bell repainting itself; once this
 * device's notifications are on, the line moves to the foot of the panel and
 * the dot goes. A phone sees the same, inside the screen.
 *
 *   ./tests/srv.sh 8099 && node tests/bellpushtest.js
 */
const { chromium } = require('playwright');
const BASE = 'http://localhost:' + (process.env.PORT || 8099);
const PAGES = ['leads', 'counsellor', 'chat', 'admin', 'home', 'blog-admin', 'catalogue'];
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + note : ''));

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const run = async (vp, label) => {
    const ctx = await browser.newContext(Object.assign({ viewport: vp }, label === 'phone' ? { isMobile: true, hasTouch: true } : {}));
    await ctx.request.post(BASE + '/api/auth/login', { data: { email: 'admin@glovels.com', password: 'glovels123' } });
    for (const name of PAGES) {
      const p = await ctx.newPage();
      const errs = [];
      p.on('pageerror', e => errs.push(String(e)));
      await p.goto(BASE + '/' + name, { waitUntil: 'domcontentloaded' });
      await p.waitForTimeout(1500);
      const t = label + ' ' + name + ': ';
      const where = await p.evaluate(() => {
        const bar = document.getElementById('pushBar');
        return { inBell: !!(bar && bar.closest('#bellPanel')), panelOpen: !document.getElementById('bellPanel').hidden };
      });
      check(t + 'the notifications strip is inside the bell, not on the page', where.inBell && !where.panelOpen);
      check(t + 'nothing about notifications shows on the page', !/Turn on notifications|Get a notification when/.test(
        await p.evaluate(() => { const m = document.querySelector('.p-main').cloneNode(true); const b = m.querySelector('#bellPanel'); if (b) b.remove(); return m.innerText; })));
      const dot = await p.evaluate(() => { const b = document.getElementById('bell'); return { on: b.classList.contains('push-off'), title: b.title }; });
      check(t + 'the bell has a dot and says to turn notifications on there', dot.on && /Turn on notifications here/.test(dot.title), dot.title);
      await p.click('#bell');
      await p.waitForTimeout(1200);                 // the bell loads and repaints its panel
      const inside = await p.evaluate(() => {
        const panel = document.getElementById('bellPanel');
        const h = document.getElementById('bellPush');
        const on = document.getElementById('pushOn');
        const r = on.getBoundingClientRect();
        return { first: panel.firstElementChild === h, shown: !h.hidden && !on.hidden && r.width > 0,
          label: on.textContent.trim(), still: !!panel.querySelector('h4'), right: r.right, w: innerWidth };
      });
      check(t + 'opening the bell shows "Turn on notifications" first', inside.first && inside.shown && inside.label === 'Turn on notifications', JSON.stringify(inside));
      check(t + 'with the bell\'s own list still under it', inside.still);
      check(t + 'and the button is on the screen', inside.right <= inside.w + 1);
      if (name === 'leads') await p.screenshot({ path: '/tmp/bell-' + label + '.png' });
      /* The bell repaints (it reloads every five minutes); the switch stays. */
      await p.evaluate(() => { document.getElementById('bellPanel').innerHTML = '<h4>What needs doing</h4><p>repainted</p>'; });
      await p.waitForTimeout(100);
      check(t + 'a repaint of the bell keeps the switch in it', await p.evaluate(() => document.getElementById('bellPanel').firstElementChild.id === 'bellPush'));
      /* This device turns notifications on: the page's own code shows Test and Turn off. */
      await p.evaluate(() => {
        document.getElementById('pushMsg').textContent = 'Notifications are on for this device.';
        document.getElementById('pushOn').hidden = true;
        document.getElementById('pushTest').hidden = false;
        document.getElementById('pushOff').hidden = false;
      });
      await p.waitForTimeout(100);
      const after = await p.evaluate(() => ({ last: document.getElementById('bellPanel').lastElementChild.id === 'bellPush',
        dot: document.getElementById('bell').classList.contains('push-off'), title: document.getElementById('bell').title }));
      check(t + 'once on, it moves to the foot of the panel and the dot goes', after.last && !after.dot && !/Turn on notifications here/.test(after.title), JSON.stringify(after));
      if (name === 'leads') await p.screenshot({ path: '/tmp/bell-' + label + '-on.png' });
      await p.mouse.click(5, (vp.height || 800) - 5);
      await p.waitForTimeout(150);
      check(t + 'clicking away still closes the bell', await p.evaluate(() => document.getElementById('bellPanel').hidden));
      check(t + 'no script errors', errs.length === 0, errs.join(' | '));
      await p.close();
    }
    await ctx.close();
  };
  await run({ width: 1500, height: 900 }, 'laptop');
  await run({ width: 390, height: 844 }, 'phone');
  /* The file is served. */
  const r = await (await browser.newContext()).request.get(BASE + '/staff-push.js?v=337');
  check('staff-push.js is served', r.status() === 200);
  await browser.close();
  console.log(ok.map(x => '  ok   ' + x).join('\n'));
  console.log(bad.map(x => '  FAIL ' + x).join('\n'));
  console.log('bellpushtest: ' + ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
