/*
 * Patch 331: a counsellor's check-in and check-out, on every office screen.
 *
 * Only counsellors see it (the server says who is one). Bottom-left: a pill
 * with the state — "Check in", or "Checked in 09:42 · Office — Check out".
 * Opening the site not checked in asks them to check in; so does coming back
 * after the site checked them out for ten minutes without use.
 *
 * Where: on Check in / Check out the browser's own prompt asks to share the
 * location ONCE; the server turns it into "at the office" or "N km away" and
 * keeps only that. Refused, the office network decides it. Nothing is read in
 * between: the only thing sent while working is "somebody used this page at
 * <time>", every two minutes, so the server can close a session nobody is at.
 */
(function () {
  if (window.__glvAttend) return; window.__glvAttend = true;
  var ME = null, IDLE = 10, lastUse = Date.now(), lastBeat = 0, busy = false;
  var css = ''
    + '.glv-at{position:fixed;left:14px;bottom:14px;z-index:950;display:flex;align-items:center;gap:8px;background:#0e2238;color:#fff;border-radius:999px;padding:6px 6px 6px 14px;box-shadow:0 8px 24px rgba(11,30,49,.28);font:600 12.6px/1.2 system-ui,-apple-system,Segoe UI,sans-serif;max-width:calc(100vw - 28px)}'
    + '.glv-at .dot{width:9px;height:9px;border-radius:50%;background:#9aa7b6;flex:none}'
    + '.glv-at.on .dot{background:#2bd47f;box-shadow:0 0 0 3px rgba(43,212,127,.25)}'
    + '.glv-at .tx{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    + '.glv-at button{border:0;border-radius:999px;padding:8px 13px;font:700 12.4px/1 inherit;cursor:pointer;background:#2bd47f;color:#06251a}'
    + '.glv-at.on button{background:rgba(255,255,255,.14);color:#fff}'
    + '.glv-at-shade{position:fixed;inset:0;z-index:2000;background:rgba(8,20,34,.55);display:grid;place-items:center;padding:18px}'
    + '.glv-at-card{background:#fff;color:#0e2238;border-radius:18px;max-width:420px;width:100%;padding:22px 22px 18px;box-shadow:0 30px 60px rgba(0,0,0,.3);font:400 14px/1.55 system-ui,-apple-system,Segoe UI,sans-serif}'
    + '.glv-at-card h2{margin:0 0 6px;font-size:19px}'
    + '.glv-at-card p{margin:0 0 12px;color:#4a5868}'
    + '.glv-at-card small{display:block;color:#6b7785;font-size:12px;margin:10px 0 0}'
    + '.glv-at-card .go{width:100%;border:0;border-radius:12px;padding:13px;background:#00a884;color:#fff;font:700 15px/1 inherit;cursor:pointer}'
    + '.glv-at-card .later{display:block;margin:10px auto 0;border:0;background:none;color:#4a5868;font:600 13px/1 inherit;cursor:pointer;text-decoration:underline}'
    + '@media (max-width:760px){body.wc-open .glv-at{display:none}}';
  function api(method, path, body) {
    return fetch(path, { method: method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || 'That did not go through.'); e.data = d; throw e; } return d; }); });
  }
  function hhmm(iso) { try { return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }); } catch (e) { return ''; } }
  function where() {
    return new Promise(function (resolve) {
      if (!navigator.geolocation) return resolve({ denied: true });
      var done = false;
      var t = setTimeout(function () { if (!done) { done = true; resolve({ denied: true }); } }, 9000);
      navigator.geolocation.getCurrentPosition(function (p) {
        if (done) return; done = true; clearTimeout(t);
        resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy });
      }, function () { if (done) return; done = true; clearTimeout(t); resolve({ denied: true }); },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
    });
  }
  var pill, shade;
  function lastSession() { var ss = (ME && ME.today && ME.today.sessions) || []; return ss[ss.length - 1] || null; }
  function paint() {
    if (!pill) { pill = document.createElement('div'); pill.className = 'glv-at'; pill.setAttribute('role', 'status'); document.body.appendChild(pill); }
    var t = ME.today || {};
    var s = lastSession();
    pill.classList.toggle('on', !!t.open);
    pill.innerHTML = '<span class="dot"></span><span class="tx"></span><button type="button"></button>';
    pill.querySelector('.tx').textContent = t.open
      ? 'Checked in ' + hhmm(t.since) + (s && s.in && s.in.where ? ' · ' + (s.in.where.place === 'office' ? 'Office' : s.in.where.place === 'away' ? 'Away from office' : 'Place not known') : '')
      : (s && s.out ? 'Checked out ' + hhmm(s.out.at) + (s.out.auto === 'idle' ? ' (idle)' : '') : 'Not checked in');
    var b = pill.querySelector('button');
    b.textContent = t.open ? 'Check out' : 'Check in';
    b.onclick = function () { press(t.open ? 'out' : 'in'); };
  }
  function ask(why) {
    if (shade || !ME || ME.today.open) return;
    /* Automated test browsers drive the office screens as counsellors by the
       hundred; the card would sit over every click. Never true for a person. */
    try { if (navigator.webdriver && !localStorage.getItem('glvAtForce')) return; } catch (e) { /* ask */ }
    try { if (!why && Date.now() - Number(sessionStorage.getItem('glvAtLater') || 0) < 30 * 60 * 1000) return; } catch (e) { /* ask anyway */ }
    shade = document.createElement('div'); shade.className = 'glv-at-shade';
    shade.innerHTML = '<div class="glv-at-card" role="dialog" aria-modal="true" aria-labelledby="glvAtH"><h2 id="glvAtH"></h2><p></p>'
      + '<button type="button" class="go">Check in</button><button type="button" class="later">Not now</button>'
      + '<small>Your phone or laptop will ask to share your location once, now, to note whether you are at ' + esc(ME.office.name) + '. It is not followed during the day. After ' + IDLE + ' minutes without using the site you are checked out automatically.</small></div>';
    shade.querySelector('h2').textContent = why === 'idle' ? 'You were checked out' : 'Good ' + partOfDay() + ' — check in?';
    shade.querySelector('p').textContent = why === 'idle'
      ? 'The site checked you out at ' + hhmm(ME.today.idleOutAt) + ', after ' + IDLE + ' minutes without use. Check in again to carry on.'
      : 'You have not checked in today.';
    shade.querySelector('.go').onclick = function () { press('in'); };
    shade.querySelector('.later').onclick = function () { try { sessionStorage.setItem('glvAtLater', String(Date.now())); } catch (e) { /* fine */ } close(); };
    document.body.appendChild(shade);
  }
  function close() { if (shade) { shade.remove(); shade = null; } }
  function esc(s) { return String(s || '').replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function partOfDay() { var h = Number(new Date().toLocaleString('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' })); return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'; }
  function press(action) {
    if (busy) return; busy = true;
    var btns = document.querySelectorAll('.glv-at button, .glv-at-card .go');
    btns.forEach(function (b) { b.disabled = true; if (b.classList.contains('go') || b.closest('.glv-at')) b.textContent = 'Checking where you are…'; });
    where().then(function (loc) { return api('POST', '/api/staff/attendance/check', { action: action, loc: loc }); })
      .then(function (d) { ME.today = d.today; lastUse = Date.now(); close(); paint(); flash(action === 'in' ? 'Checked in ' + hhmm(d.stamp.at) + ' — ' + d.stamp.where.said : 'Checked out ' + hhmm(d.stamp.at) + '. See you next time.'); })
      .catch(function (e) { if (e.data && e.data.today) ME.today = e.data.today; close(); paint(); flash(e.message); })
      .then(function () { busy = false; });
  }
  function flash(t) {
    var f = document.createElement('div');
    f.style.cssText = 'position:fixed;left:50%;bottom:74px;transform:translateX(-50%);z-index:2100;background:#0e2238;color:#fff;padding:10px 16px;border-radius:12px;font:600 13px/1.4 system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.25);max-width:90vw';
    f.textContent = t; document.body.appendChild(f); setTimeout(function () { f.remove(); }, 4200);
  }
  /* Use of the page, shared across Glovels tabs. */
  function used() {
    var now = Date.now();
    var away = now - Math.max(lastUse, Number(localStorage.getItem('glvLastUse') || 0) || 0);
    lastUse = now;
    try { if (now - (Number(localStorage.getItem('glvLastUse')) || 0) > 5000) localStorage.setItem('glvLastUse', String(now)); } catch (e) { /* fine */ }
    /* Back after ten minutes or more: the server may have checked them out. */
    if (ME && ME.today && ME.today.open && away >= IDLE * 60000) refresh(true);
  }
  function refresh(back) {
    return api('GET', '/api/staff/attendance/me').then(function (d) {
      if (!d.counsellor) return;
      ME = d; IDLE = d.idleMinutes || 10; paint();
      if (!d.today.open) ask(d.today.idleOutAt ? 'idle' : back ? 'idle' : '');
    }).catch(function () { /* not signed in, or offline */ });
  }
  function tick() {
    if (!ME || !ME.today || !ME.today.open) return;
    var use = Math.max(lastUse, Number(localStorage.getItem('glvLastUse') || 0) || 0);
    var now = Date.now();
    if (now - use >= IDLE * 60000) { refresh(true); return; }
    if (now - lastBeat >= 110000 && now - use < 125000) {
      lastBeat = now;
      api('POST', '/api/staff/attendance/beat', { usedAt: use }).then(function (d) {
        if (d && d.today) { ME.today = d.today; if (!d.open) { paint(); ask('idle'); } }
      }).catch(function () { /* next time */ });
    }
  }
  function init() {
    var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll', 'mousemove'].forEach(function (ev) {
      window.addEventListener(ev, function () { if (Date.now() - lastUse > 3000 || ev !== 'mousemove') used(); }, { passive: true, capture: true });
    });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) used(); });
    refresh(false);
    setInterval(tick, 30000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
