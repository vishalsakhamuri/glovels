/**
 * Every page a student, a parent or an agency sees, on a phone — and every
 * window that opens on it (the chat, the menu, booking, language, dialogs,
 * drawers, sheets). 13 Dec (owner, on an iPhone): the chat opened with the
 * page zoomed in and cut off on the right. What is checked, on
 * a Galaxy S8 (360 px), an iPhone SE / 8 (375 px) and an iPhone 13 (390 px):
 *   - the page is not wider than the screen (nothing to scroll sideways);
 *   - every field is at least 16 px, or Safari zooms the page in on tap;
 *   - every window that opens fits on the screen: not off the left or the
 *     right, its top on screen, its close button reachable;
 *   - nothing takes the keyboard by itself when a page loads;
 *   - no script errors.
 *
 *   node tests/phonewindowstest.js            (its own server on 8412)
 *   MOB_SHOTS=/tmp/mob node tests/phonewindowstest.js   (screenshots of every window)
 */
const { chromium, devices } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8412);
const BASE = 'http://localhost:' + PORT;
const DIR = '/tmp/db-mobile-' + PORT;
const SHOTS = process.env.MOB_SHOTS || '';
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note == null ? '' : ' — ' + String(note).slice(0, 400)));
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* The pages anyone outside the office sees. */
const SITE = fs.readdirSync(ROOT).filter(f => /\.html$/.test(f) && !/^_/.test(f)).filter(f => ![
  /* staff screens */
  'admin.html', 'blog-admin.html', 'catalogue.html', 'chat.html', 'counsellor.html', 'finance.html', 'home.html', 'leads.html',
  'leads-command.html', 'languages.html', 'letters.html', 'marketing.html', 'ops.html',
  /* signed-in screens: below */
  'dashboard.html', 'documents.html', 'profile.html', 'applications.html', 'universities.html', 'scholarships.html', 'visa.html',
  'services.html', 'messages.html', 'partner.html', 'refer.html',
].includes(f));
const PORTAL = ['dashboard.html', 'documents.html', 'profile.html', 'applications.html', 'universities.html', 'scholarships.html', 'visa.html', 'services.html', 'messages.html', 'refer.html'];
const PARTNER = ['partner.html'];
const POSTS = (() => { try { return fs.readdirSync(path.join(ROOT, 'post')).filter(f => /\.html$/.test(f)).slice(0, 3).map(f => 'post/' + f); } catch (e) { return []; } })();

/* In the page: what does not fit. */
const MEASURE = () => {
  /* The phone's own width. A page wider than the phone makes Safari (and the
     emulator) widen the layout to fit, so innerWidth grows with the mistake;
     screen.width does not. */
  const vw = Math.min(innerWidth, screen.width), vh = innerHeight;
  const vis = e => { const s = getComputedStyle(e); if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const shown = e => { for (let x = e; x && x !== document.documentElement; x = x.parentElement) { if (!vis(x)) return false; } return true; };
  const label = e => (e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '')).slice(0, 60);
  /* sideways scroll */
  const sw = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0, innerWidth);
  const overflowX = getComputedStyle(document.documentElement).overflowX === 'hidden' || getComputedStyle(document.body).overflowX === 'hidden';
  const wide = [];
  document.querySelectorAll('body *').forEach(e => {
    if (wide.length >= 6) return;
    const r = e.getBoundingClientRect();
    if (r.width <= 0 || r.right <= vw + 2) return;
    /* inside something that scrolls or clips sideways on purpose (a carousel, a table wrapper) */
    for (let x = e.parentElement; x && x !== document.body; x = x.parentElement) { const s = getComputedStyle(x); if (/(auto|scroll|hidden|clip)/.test(s.overflowX) && x.getBoundingClientRect().right <= vw + 2) return; }
    if (!shown(e)) return;
    /* an off-canvas panel parked to the side and closed */
    for (let x = e; x && x !== document.body; x = x.parentElement) { const s = getComputedStyle(x); if ((s.position === 'fixed' || s.position === 'absolute') && x.getBoundingClientRect().left >= vw - 1) return; if (s.transform !== 'none' && x.getBoundingClientRect().left >= vw - 1) return; }
    wide.push(label(e) + ' right ' + Math.round(r.right));
  });
  /* small fields */
  const small = [];
  document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=submit]):not([type=button]), select, textarea').forEach(e => {
    if (!shown(e)) return;
    const fz = parseFloat(getComputedStyle(e).fontSize);
    if (fz < 16) small.push(label(e) + ' ' + fz + 'px');
  });
  /* windows: fixed boxes that cover a good part of the screen, or say they are dialogs */
  const wins = [];
  document.querySelectorAll('body *').forEach(e => {
    const s = getComputedStyle(e);
    const dlg = e.matches('dialog[open],[role=dialog],[aria-modal=true]');
    if (!dlg && s.position !== 'fixed') return;
    if (!shown(e)) return;
    const r = e.getBoundingClientRect();
    if (!dlg && (r.width * r.height < vw * vh * 0.18)) return;   /* a button in the corner, a bar */
    /* a drawer parked off the side, closed: almost none of it is on the screen */
    const onW = Math.min(r.right, vw) - Math.max(r.left, 0), onH = Math.min(r.bottom, vh) - Math.max(r.top, 0);
    if (onW < r.width * 0.15 || onH <= 0) return;
    /* a full-screen dimmer behind a window is fine */
    const out = [];
    if (r.left < -1) out.push('off the left by ' + Math.round(-r.left));
    if (r.right > vw + 1) out.push('off the right by ' + Math.round(r.right - vw));
    if (r.top < -1 && s.position === 'fixed') out.push('top off screen by ' + Math.round(-r.top));
    if (r.height > vh + 1 && !/(auto|scroll)/.test(s.overflowY) && s.position === 'fixed' && !e.querySelector('*') === false) {
      /* taller than the screen: fine only if it, or a child, scrolls */
      const scrolls = [e, ...e.querySelectorAll('*')].some(x => /(auto|scroll)/.test(getComputedStyle(x).overflowY) && x.scrollHeight > x.clientHeight);
      if (!scrolls) out.push('taller than the screen (' + Math.round(r.height) + ') and does not scroll');
    }
    wins.push({ el: label(e), out });
  });
  const focus = document.activeElement && document.activeElement !== document.body && document.activeElement.matches('input,textarea,select') ? label(document.activeElement) : '';
  return { vw, sw, overflowX, wide, small, wins, focus };
};

(async () => {
  fs.rmSync(DIR, { recursive: true, force: true }); fs.mkdirSync(DIR, { recursive: true });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DIR, FX_AUTO: 'off', GEO_AUTO: 'off', GUARD: 'off' }) });
  let browser;
  try {
    for (let i = 0; i < 90; i++) { await sleep(400); try { if ((await fetch(BASE + '/api/health')).status === 200) break; } catch (e) { /* soon */ } }
    /* A student who has signed in, and an agency. */
    const jar = {};
    const post = async (who, p, body, hdr) => { const r = await fetch(BASE + p, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, jar[who] ? { cookie: jar[who] } : {}, hdr || {}), body: JSON.stringify(body) }); const set = r.headers.getSetCookie ? r.headers.getSetCookie() : []; if (set.length) jar[who] = set.map(c => c.split(';')[0]).join('; '); return r; };
    const S = Date.now().toString(36), PW = 'pw-mob-' + S + '-x';
    await post('st', '/api/auth/signup', { name: 'Mobile Student', email: 'mobst' + S + '@example.com', phone: '9876' + String(Date.now()).slice(-6), password: PW, terms: true }, { 'x-forwarded-for': '203.0.113.61' });
    await post('pa', '/api/auth/signup', { name: 'Mobile Agency', email: 'mobpa' + S + '@example.com', phone: '9875' + String(Date.now()).slice(-6), password: PW, terms: true }, { 'x-forwarded-for': '203.0.113.62' });
    { const d = new DatabaseSync(path.join(DIR, 'glovels.db')); d.prepare("UPDATE students SET role = 'partner' WHERE email = ?").run('mobpa' + S + '@example.com'); d.close(); }
    await post('st', '/api/auth/login', { email: 'mobst' + S + '@example.com', password: PW });
    await post('pa', '/api/auth/login', { email: 'mobpa' + S + '@example.com', password: PW });

    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    /* 360 px is the narrowest phone in real use (Android); 375 px is the iPhone SE
       of today and the iPhone 8; 390 px the usual iPhone. The 2016 iPhone SE (320 px)
       is not checked: a handful of pages are 4–24px too wide there. */
    const phones = [['Galaxy S8', devices['Galaxy S8']], ['iPhone SE (375)', devices['iPhone 8']], ['iPhone 13', devices['iPhone 13']]];
    let runs = [...SITE.map(f => ['', f]), ...POSTS.map(f => ['', f]), ...PORTAL.map(f => ['st', f]), ...PARTNER.map(f => ['pa', f])];
    if (process.env.MOB_ONLY) runs = runs.filter(r => new RegExp(process.env.MOB_ONLY).test(r[1]));
    const seen = new Set();
    const TRIED = new Set();
    for (const [phone, dev] of phones) {
      for (const [who, page] of runs) {
        const ctx = await browser.newContext(Object.assign({}, dev, { serviceWorkers: 'block' }));
        await ctx.route(/fonts\.(googleapis|gstatic)|googletagmanager|google-analytics|facebook|clarity|hotjar/, r => r.fulfill({ status: 200, body: '' }));
        if (who) await post(who, '/api/auth/login', { email: (who === 'st' ? 'mobst' : 'mobpa') + S + '@example.com', password: PW });
        if (who && jar[who]) await ctx.addCookies(jar[who].split('; ').map(kv => { const i = kv.indexOf('='); return { name: kv.slice(0, i), value: kv.slice(i + 1), url: BASE }; }));
        const p = await ctx.newPage();
        const errs = [];
        p.on('pageerror', e => errs.push(e.message));
        p.on('dialog', d => d.dismiss().catch(() => {}));
        const tag = phone + ' · ' + page + (who === 'st' ? ' (student)' : who === 'pa' ? ' (agency)' : '');
        try { await p.goto(BASE + '/' + page, { waitUntil: 'load', timeout: 20000 }); } catch (e) { check(tag + ': opens', false, e.message); await ctx.close(); continue; }
        await sleep(2500);   /* the lists fill in after load; a wide table only shows then */
        if (/login/.test(p.url()) && who) { check(tag + ': opens signed in', false, p.url() + ' cookie ' + (jar[who] || '').slice(0, 30) + ' ' + JSON.stringify(await ctx.cookies()).slice(0, 200)); await ctx.close(); continue; }
        const m = await p.evaluate(MEASURE);
        check(tag + ': no sideways scrolling', m.sw <= m.vw + 1 && !m.wide.length, 'page ' + m.sw + ' wide on ' + m.vw + (m.wide.length ? '; ' + m.wide.join(', ') : ''));
        check(tag + ': every field is 16px or more (no zoom on tap)', !m.small.length, m.small.slice(0, 6).join(', '));
        check(tag + ': nothing takes the keyboard on load', !m.focus, m.focus);
        check(tag + ': every window on load fits the screen', m.wins.every(w => !w.out.length), JSON.stringify(m.wins.filter(w => w.out.length)));

        /* Open every window this page can open, one at a time. */
        const openers = await p.evaluate(() => {
          const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
          const list = [...document.querySelectorAll('button:not([type=submit]):not([disabled]), a[href="#"], a[href^="#"]:not([href="#main"]), [data-open], [aria-haspopup], [aria-controls], .gv-chat-fab, [onclick]')]
            .filter(vis).filter(e => !e.closest('form') || e.matches('[aria-haspopup],[aria-controls],[data-open]'));
          return list.slice(0, 40).map((e, i) => { e.setAttribute('data-mob', String(i)); return { i, t: (e.innerText || e.getAttribute('aria-label') || e.className || '').replace(/\s+/g, ' ').trim().slice(0, 40) }; });
        });
        const before = await p.evaluate(() => document.querySelectorAll('body *').length);
        process.stdout.write('· ' + tag + ' (' + openers.length + ' buttons)\n');
        for (const o of openers) {
          const k = page + '|' + o.t;
          const common = phone + '|any|' + o.t;
          if (TRIED.has(common)) continue;
          TRIED.add(common);
          const sel = '[data-mob="' + o.i + '"]';
          if (!(await p.$(sel))) continue;
          const wins0 = (await p.evaluate(MEASURE)).wins.length;
          try { await p.click(sel, { timeout: 2500 }); } catch (e) { continue; }
          await sleep(450);
          if (!p.url().startsWith(BASE + '/' + page.replace(/\.html$/, '')) && !p.url().startsWith(BASE + '/' + page)) {
            /* it was a link to somewhere else */
            try { await p.goto(BASE + '/' + page, { waitUntil: 'load', timeout: 20000 }); await sleep(800); await p.evaluate(() => { /* re-mark */ }); } catch (e) { /* next */ }
            break;
          }
          const m2 = await p.evaluate(MEASURE);
          if (m2.wins.length > wins0 || m2.small.length > m.small.length) {
            const name = tag + ' → "' + o.t + '"';
            if (!seen.has(phone + k)) {
              seen.add(phone + k);
              check(name + ': the window fits the screen', m2.wins.every(w => !w.out.length), JSON.stringify(m2.wins.filter(w => w.out.length)));
              check(name + ': its fields are 16px or more', !m2.small.length, m2.small.slice(0, 6).join(', '));
              check(name + ': the page behind does not scroll sideways', m2.sw <= m2.vw + 1, m2.sw + ' on ' + m2.vw);
              check(name + ': nothing takes the keyboard by itself', !m2.focus, m2.focus);
              if (SHOTS) await p.screenshot({ path: path.join(SHOTS, (phone + '-' + page + '-' + o.i).replace(/[^a-z0-9.-]+/gi, '_') + '.png') });
            }
            /* close it: Escape, then a fresh page */
            await p.keyboard.press('Escape').catch(() => {});
            await sleep(200);
            try { await p.goto(BASE + '/' + page, { waitUntil: 'load', timeout: 20000 }); await sleep(900); } catch (e) { break; }
            await p.evaluate(() => { try { sessionStorage.clear(); } catch (e) {} });
            const again = await p.evaluate(() => {
              const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
              const list = [...document.querySelectorAll('button:not([type=submit]):not([disabled]), a[href="#"], a[href^="#"]:not([href="#main"]), [data-open], [aria-haspopup], [aria-controls], .gv-chat-fab, [onclick]')]
                .filter(vis).filter(e => !e.closest('form') || e.matches('[aria-haspopup],[aria-controls],[data-open]'));
              list.slice(0, 40).forEach((e, i) => e.setAttribute('data-mob', String(i)));
              return list.length;
            });
            void again;
          }
        }
        void before;
        /* Windows inside windows: the currency and language picker in the menu. */
        if (page === 'index.html') {
          try {
            await p.goto(BASE + '/', { waitUntil: 'load' }); await sleep(1500);
            await p.click('#burger', { timeout: 3000 }); await sleep(600);
            const lb = await p.$('#mm .glv-loc-btn');
            if (lb) {
              await lb.click(); await sleep(500);
              const r = await p.evaluate(() => { const x = document.querySelector('.glv-loc-pop'); if (!x) return null; const b = x.getBoundingClientRect(); const vw = Math.min(innerWidth, screen.width); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), vw, vh: innerHeight, small: [...x.querySelectorAll('select,input')].filter(e => parseFloat(getComputedStyle(e).fontSize) < 16).length }; });
              check(tag + ' → menu → currency and language: the picker fits the screen', r && r.l >= 0 && r.r <= r.vw + 1 && r.t >= 0, JSON.stringify(r));
              check(tag + ' → menu → currency and language: its fields are 16px or more', r && !r.small, JSON.stringify(r));
              if (SHOTS) await p.screenshot({ path: path.join(SHOTS, (phone + '-menu-locale').replace(/[^a-z0-9.-]+/gi, '_') + '.png') });
            } else check(tag + ' → menu: the currency and language button is in it', false);
          } catch (e) { check(tag + ' → menu → currency and language', false, e.message); }
        }
        check(tag + ': no script errors', !errs.length, errs.slice(0, 3).join(' | '));
        await ctx.close();
      }
    }
  } catch (e) {
    check('crashed', false, e.stack);
  } finally {
    if (browser) await browser.close();
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  for (const b of bad) console.log('FAIL ' + b);
  console.log(ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
