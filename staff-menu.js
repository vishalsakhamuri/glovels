/*
 * Patch 329 (owner, 27 Nov: "in mobile top menu can be like a menu where we
 * click it, it opens, and we click them instead of displaying everything …
 * so that space is allocated … this is only for mobile").
 *
 * On a phone every office screen opened with the whole side menu laid out
 * across the top — seventeen links, the logo and the account card — before a
 * single line of the screen itself. Here, on screens 860px wide or less, the
 * menu folds into one bar: the logo, the name of the screen you are on, and a
 * Menu button. Pressing it opens the full list; choosing a screen goes there.
 * The page intro paragraph under the title is hidden on a phone too.
 *
 * Patch 334 (owner, 27 Nov: "in mobile when I open a chat or go into a screen
 * I am unable to click back … there is no back button, I need to again click
 * menu"). The bar now starts with a Back arrow. Inside a page, opening a
 * student file, a lead, an invoice or a list marks a step in the phone's
 * history (window.glvScreen), so the arrow — and the phone's own back
 * gesture — closes it and puts you back where you were in the list. With no
 * step open, the arrow goes to the screen you came from, or to the first
 * screen in the menu.
 *
 * Works with both menus the office screens use (.p-side with .p-nav, and
 * aside.rail with nav.nav). Laptops and tablets wider than 860px are untouched.
 */
(function () {
  if (window.__glvMenu) return; window.__glvMenu = true;
  /* Patch 364 (Command centre spec §12): a menu marked data-mm="drawer"
     folds at 1000px rather than 860px, and opens as a panel from the left
     that the page behind does not scroll under. Every other screen is as it was. */
  var side0 = document.querySelector('aside.p-side, aside.rail');
  var DRAWER = !!(side0 && side0.getAttribute('data-mm') === 'drawer');
  var BP = DRAWER ? 1000 : 860;
  var css = '.glv-mm-bar{display:none}.glv-mm-shade{display:none}.glv-mm-back{display:none}.glv-mm-panel{display:contents}'
    + '@media (max-width:' + BP + 'px){'
    + '.glv-mm{position:sticky!important;top:0;z-index:900;display:flex!important;flex-direction:row!important;flex-wrap:wrap!important;align-items:center!important;gap:10px!important;padding:8px 12px!important;min-height:0!important;height:auto!important;max-height:none!important;overflow:visible!important;box-shadow:0 2px 10px rgba(11,30,49,.18)}'
    + '.glv-mm > *{display:none!important}'
    + '.glv-mm > .glv-mm-logo{display:block!important;flex:none;margin:0!important}'
    + '.glv-mm > .glv-mm-back{display:inline-flex!important;flex:none;align-items:center;justify-content:center;width:40px;height:40px;margin:0 -2px 0 -4px!important;border:0;border-radius:10px;background:rgba(255,255,255,.1);color:#fff;cursor:pointer;padding:0}'
    + '.glv-mm > .glv-mm-back[hidden]{display:none!important}'
    + '.glv-mm-back svg{width:22px;height:22px}'
    + '.glv-mm.glv-mm-open > .glv-mm-back{display:none!important}'
    + '.glv-mm > .glv-mm-logo img{max-height:34px!important;width:auto!important;height:auto!important}'
    + '.glv-mm > .glv-mm-bar{display:flex!important;flex:1;min-width:0;align-items:center;gap:8px;justify-content:flex-end}'
    + '.glv-mm-here{flex:1;min-width:0;color:#fff;font:700 14.5px/1.2 system-ui,-apple-system,Segoe UI,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right}'
    + '.glv-mm-btn{flex:none;display:inline-flex;align-items:center;gap:7px;border:1px solid rgba(255,255,255,.28);background:rgba(255,255,255,.08);color:#fff;border-radius:10px;padding:8px 12px;font:700 13.5px/1 system-ui,-apple-system,Segoe UI,sans-serif;cursor:pointer}'
    + '.glv-mm-btn svg{width:18px;height:18px}'
    + '.glv-mm.glv-mm-open > *{display:revert!important}'
    + '.glv-mm.glv-mm-open > nav{display:flex!important;flex-direction:column!important;flex-wrap:nowrap!important;width:100%!important;flex-basis:100%!important;gap:2px!important;max-height:calc(100vh - 140px);max-height:calc(100dvh - 140px);overflow-y:auto!important;padding:6px 0!important;margin:0!important}'
    + '.glv-mm.glv-mm-open > nav a{display:flex!important;width:100%!important;padding:12px 10px!important;font-size:15px!important;border-radius:10px}'
    + '.glv-mm.glv-mm-open > :not(nav):not(.glv-mm-logo):not(.glv-mm-bar){flex-basis:100%!important;width:100%!important;margin:4px 0 0!important}'
    + '.glv-mm-shade{display:block;position:fixed;inset:0;background:rgba(11,30,49,.35);z-index:899}'
    + '.p-top > div > p, .p-top > p, .p-top > div > h1, .p-top > h1{display:none}'
    /* Patch 339: the folded bar sits on top of everything on a phone, so a
       panel that slides in full-height (a lead, a Command centre or Leads
       command list) starts below it — its heading and close in sight. */
    + '.drawer,#leadPane.open{top:var(--glv-mm-h,0px)!important;height:auto!important;max-height:none!important}'
    + '.glv-mm > .glv-mm-panel{display:flex!important;flex-direction:column;gap:14px;position:fixed;top:0;left:0;bottom:0;width:min(300px,84vw);z-index:902;background:#0b1e31;color:#c7d4e3;padding:calc(16px + env(safe-area-inset-top)) 12px calc(16px + env(safe-area-inset-bottom));overflow-y:auto;overscroll-behavior:contain;transform:translateX(-105%);visibility:hidden;transition:transform .22s,visibility 0s .22s}'
    + '.glv-mm.glv-mm-dopen > .glv-mm-panel{transform:none;visibility:visible;transition:transform .22s;box-shadow:24px 0 60px -20px rgba(5,12,24,.7)}'
    + '.glv-mm-panel > *{display:revert!important}'
    + '.glv-mm-panel > nav{display:flex!important;flex-direction:column!important;flex-wrap:nowrap!important;gap:2px!important;overflow:visible!important;margin:0!important;padding:0!important}'
    + '.glv-mm-panel > nav a[hidden]{display:none!important}.glv-mm-panel > nav a:not([hidden]){display:flex!important;white-space:normal!important;min-height:44px;padding:11px 12px!important;font-size:15px!important;border-radius:10px}'
    + '.glv-mm-drawer .glv-mm-btn{min-height:40px}'
    + '.glv-mm-panel > .who{padding:12px!important;border-radius:12px}'
    + '.glv-mm-panel > .who b,.glv-mm-panel > .who span{display:block!important}'
    + '@media (prefers-reduced-motion:reduce){.glv-mm > .glv-mm-panel{transition:none}}'
    + '}';
  var phone = function () { return !!(window.matchMedia && window.matchMedia('(max-width:' + BP + 'px)').matches); };
  /* One step inside a page: a file, a lead, an invoice, a list. */
  var stepClose = null, stepY = 0, refreshBack = function () {};
  window.glvScreen = function (close) {
    if (!phone()) return;
    if (!stepClose) stepY = window.scrollY || 0;
    stepClose = typeof close === 'function' ? close : function () {};
    try { if (!(history.state && history.state.glvScreen)) history.pushState({ glvScreen: 1 }, ''); } catch (e) { /* fine without it */ }
    refreshBack();
  };
  /* The page closed the step itself (its own X or Close): drop the history step too. */
  window.glvScreenDone = function () {
    if (!stepClose) return;
    stepClose = null;
    try { if (history.state && history.state.glvScreen) history.back(); } catch (e) { /* fine */ }
    refreshBack();
  };
  window.addEventListener('popstate', function () {
    if (stepClose && !(history.state && history.state.glvScreen)) {
      var f = stepClose, y = stepY; stepClose = null;
      try { f(); } catch (e) { /* the page's own close */ }
      setTimeout(function () { window.scrollTo(0, y); }, 40);
    }
    refreshBack();
  });
  function init() {
    if (!window.matchMedia) return;
    var side = document.querySelector('aside.p-side, aside.rail');
    if (!side || side.classList.contains('glv-mm')) return;
    var nav = side.querySelector('nav');
    if (!nav) return;
    var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    /* the logo: the first image block in the menu */
    var logo = side.querySelector('.p-logo, .logo, a.brand, .brand') || (side.querySelector('img') && side.querySelector('img').closest('a, div'));
    if (logo && logo.parentElement === side) logo.classList.add('glv-mm-logo');
    else if (logo) { var lw = document.createElement('div'); lw.className = 'glv-mm-logo'; lw.appendChild(logo.cloneNode(true)); side.insertBefore(lw, side.firstChild); }
    var on = nav.querySelector('a.on, a[aria-current="page"], a.active');
    var here = on ? on.textContent.replace(/\s+/g, ' ').trim() : (document.querySelector('h1') ? document.querySelector('h1').textContent.trim() : '');
    var bar = document.createElement('div');
    bar.className = 'glv-mm-bar';
    bar.innerHTML = '<span class="glv-mm-here"></span><button type="button" class="glv-mm-btn" aria-expanded="false" aria-label="Open the menu">'
      + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg><span>Menu</span></button>';
    bar.querySelector('.glv-mm-here').textContent = here;
    side.insertBefore(bar, (side.querySelector('.glv-mm-logo') || side.firstChild).nextSibling);
    /* Back */
    var home = nav.querySelector('a[href]');
    var homeHref = home ? home.getAttribute('href') : '/';
    var back = document.createElement('button');
    back.type = 'button'; back.className = 'glv-mm-back'; back.setAttribute('aria-label', 'Back');
    back.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>';
    side.insertBefore(back, side.firstChild);
    var sameRef = function () { var r = document.referrer || ''; return r.indexOf(location.origin + '/') === 0 && r.split('#')[0] !== location.href.split('#')[0]; };
    var onHome = function () { try { return new URL(homeHref, location.href).pathname.replace(/\.html$/, '') === location.pathname.replace(/\.html$/, ''); } catch (e) { return false; } };
    var inStep = function () { var h = history.state; return !!(h && (h.glvScreen || h.drawer || h.wcChat)); };
    refreshBack = function () { back.hidden = !(inStep() || stepClose || sameRef() || !onHome()); };
    back.addEventListener('click', function () {
      if (inStep() || stepClose) { history.back(); return; }
      if (sameRef() && history.length > 1) { history.back(); return; }
      location.href = homeHref;
    });
    refreshBack();
    side.classList.add('glv-mm');
    /* Patch 339: how tall the bar is, for the panels above. */
    var barH = function () {
      try { document.documentElement.style.setProperty('--glv-mm-h', phone() ? Math.round(side.getBoundingClientRect().height) + 'px' : '0px'); } catch (e) { /* fine */ }
    };
    barH();
    window.addEventListener('resize', barH);
    window.addEventListener('orientationchange', barH);
    setTimeout(barH, 400);
    var btn = bar.querySelector('.glv-mm-btn'), shade = null;
    if (DRAWER) {
      /* The menu and the account card go into one panel; on a laptop the
         panel is invisible to the layout (display:contents). */
      side.classList.add('glv-mm-drawer');
      var panel = document.createElement('div'); panel.className = 'glv-mm-panel';
      panel.setAttribute('aria-label', 'Menu');
      var who = side.querySelector('.who');
      if (who && who.parentElement === side) panel.appendChild(who);
      panel.appendChild(nav);
      side.appendChild(panel);
      var lockY = 0;
      var setD = function (open) {
        if (open === side.classList.contains('glv-mm-dopen')) return;
        side.classList.toggle('glv-mm-dopen', open);
        btn.setAttribute('aria-expanded', String(open));
        btn.querySelector('span').textContent = open ? 'Close' : 'Menu';
        var b = document.body;
        if (open) {
          lockY = window.scrollY || 0;
          b.style.position = 'fixed'; b.style.top = -lockY + 'px'; b.style.left = '0'; b.style.right = '0';
          shade = document.createElement('div'); shade.className = 'glv-mm-shade'; shade.onclick = function () { setD(false); }; document.body.appendChild(shade);
          setTimeout(function () { var f = nav.querySelector('a.on') || nav.querySelector('a'); if (f) try { f.focus({ preventScroll: true }); } catch (e) { /* fine */ } }, 60);
        } else {
          b.style.position = ''; b.style.top = ''; b.style.left = ''; b.style.right = '';
          window.scrollTo(0, lockY);
          if (shade) { shade.remove(); shade = null; }
        }
      };
      btn.addEventListener('click', function () { setD(!side.classList.contains('glv-mm-dopen')); });
      nav.addEventListener('click', function (e) { if (e.target.closest('a')) setD(false); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && side.classList.contains('glv-mm-dopen')) { setD(false); btn.focus(); } });
      window.addEventListener('resize', function () { if (!phone()) setD(false); });
      return;
    }
    function setOpen(open) {
      side.classList.toggle('glv-mm-open', open);
      btn.setAttribute('aria-expanded', String(open));
      btn.querySelector('span').textContent = open ? 'Close' : 'Menu';
      if (open && !shade) { shade = document.createElement('div'); shade.className = 'glv-mm-shade'; shade.onclick = function () { setOpen(false); }; document.body.appendChild(shade); }
      if (!open && shade) { shade.remove(); shade = null; }
    }
    btn.addEventListener('click', function () { setOpen(!side.classList.contains('glv-mm-open')); });
    nav.addEventListener('click', function (e) { if (e.target.closest('a')) setOpen(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setOpen(false); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();

/*
 * Patch 341: "Partners" in every office menu, under Students — administrators
 * only, with the number of partner students still waiting for a counsellor.
 * Added here, once, rather than in the menu of each of the twelve screens.
 */
(function () {
  if (window.__glvPartnersNav) return; window.__glvPartnersNav = true;
  function add() {
    var stu = document.querySelector('aside a[href="ops.html#students"]');
    if (!stu || document.querySelector('aside a[href="ops.html#partners"]')) return;
    fetch('/api/staff/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; }).then(function (me) {
        var u = me && (me.user || me);
        if (!u) return;
        /* Patch 351: an account manager gets the link too — to the agencies they manage. */
        if (u.role !== 'admin') {
          if (u.role !== 'counsellor') return;
          return fetch('/api/staff/partners/summary', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
            .then(function (r) { return r.ok ? r.json() : null; }).then(function (d) { if (d && d.agencies && d.agencies.length) addLink(d); });
        }
        return addLink(null);
      }).catch(function () { /* no link */ });
  }
  function addLink(pre) {
    var stu = document.querySelector('aside a[href="ops.html#students"]');
    if (!stu || document.querySelector('aside a[href="ops.html#partners"]')) return;
    {
        var a = stu.cloneNode(true);
        a.setAttribute('href', 'ops.html#partners');
        a.id = 'navPartners'; a.classList.remove('on'); a.removeAttribute('aria-current'); a.hidden = false;
        var svg = a.querySelector('svg');
        if (svg) svg.innerHTML = '<path d="M4 20V9l8-5 8 5v11"/><path d="M9 20v-6h6v6M3 20h18"/>';
        /* the label is the last text in the link */
        for (var i = a.childNodes.length - 1; i >= 0; i--) {
          var n = a.childNodes[i];
          if (n.nodeType === 3 && n.textContent.trim()) { n.textContent = n.textContent.replace(/\S.*$/, 'Partners'); break; }
        }
        var badge = document.createElement('span');
        badge.className = 'glv-pbadge'; badge.title = 'Partner students who need a counsellor';
        badge.style.cssText = 'margin-left:auto;background:#c98a1a;color:#fff;border-radius:999px;min-width:20px;padding:0 6px;font:700 11px/18px system-ui,-apple-system,sans-serif;text-align:center;display:none';
        a.appendChild(badge);
        stu.parentNode.insertBefore(a, stu.nextSibling);
        if (/\/ops(\.html)?$/.test(location.pathname) && /^#partners/.test(location.hash)) {
          [].forEach.call(document.querySelectorAll('aside a.on'), function (x) { x.classList.remove('on'); });
          a.classList.add('on');
        }
        return (pre ? Promise.resolve(pre) : fetch('/api/staff/partners/summary', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
          .then(function (r) { return r.ok ? r.json() : null; })).then(function (d) {
            var n = d && d.totals ? d.totals.noCounsellor : 0;
            if (n) { badge.textContent = n; badge.style.display = 'inline-block'; }
          }).catch(function () { /* no badge */ });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add); else add();
})();

/*
 * Patch 358/359: "My writing" and "Reviews" in every office menu, under
 * Students (and Partners), for counsellors and administrators — each with a
 * gold count of what is theirs to do, hidden at zero: the letters that are
 * the writer's move, and the letters waiting for this person's review.
 */
(function () {
  if (window.__glvLettersNav) return; window.__glvLettersNav = true;
  var ICON = {
    writing: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    reviews: '<path d="M12 3l7.5 3v6c0 4.4-3.1 7.9-7.5 9-4.4-1.1-7.5-4.6-7.5-9V6z"/><path d="M9 12.3l2.2 2.2L15.5 10"/>',
  };
  function link(stu, after, key, label) {
    var href = 'letters.html?v=' + key;
    if (document.querySelector('aside a[href="' + href + '"]')) return document.querySelector('aside a[href="' + href + '"]');
    var a = stu.cloneNode(true);
    a.setAttribute('href', href);
    a.id = key === 'writing' ? 'navWriting' : 'navReviews';
    a.classList.remove('on'); a.removeAttribute('aria-current'); a.hidden = false;
    var svg = a.querySelector('svg');
    if (svg) { svg.removeAttribute('class'); svg.setAttribute('class', 'ico'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.innerHTML = ICON[key]; }
    [].slice.call(a.querySelectorAll('.glv-pbadge')).forEach(function (x) { x.remove(); });
    for (var i = a.childNodes.length - 1; i >= 0; i--) {
      var n = a.childNodes[i];
      if (n.nodeType === 3 && n.textContent.trim()) { n.textContent = n.textContent.replace(/\S.*$/, label); break; }
    }
    var badge = document.createElement('span');
    badge.className = 'glv-lxbadge'; badge.setAttribute('data-lxcount', key);
    badge.style.cssText = 'margin-left:auto;background:#e3b23c;color:#14213d;border-radius:999px;min-width:20px;padding:0 6px;font:800 11px/18px system-ui,-apple-system,sans-serif;text-align:center;display:none';
    a.appendChild(badge);
    after.parentNode.insertBefore(a, after.nextSibling);
    var q = new URLSearchParams(location.search);
    if (/\/letters(\.html)?$/.test(location.pathname) && (q.get('v') || 'writing') === key) {
      [].forEach.call(document.querySelectorAll('aside a.on'), function (x) { x.classList.remove('on'); });
      a.classList.add('on'); a.setAttribute('aria-current', 'page');
    }
    return a;
  }
  function counts() {
    return fetch('/api/staff/letters/counts', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
        if (!d) return;
        [['writing', d.writing], ['reviews', d.reviews]].forEach(function (x) {
          var b = document.querySelector('[data-lxcount="' + x[0] + '"]'); if (!b) return;
          b.textContent = x[1] > 99 ? '99+' : String(x[1] || '');
          b.style.display = x[1] ? 'inline-block' : 'none';
          b.title = x[0] === 'writing' ? x[1] + ' letter(s) are your move' : x[1] + ' letter(s) waiting for your review';
        });
      }).catch(function () { /* no counts */ });
  }
  /* The page calls this after every action on it. */
  window.glvLettersCounts = counts;
  function add() {
    var stu = document.querySelector('aside a[href="ops.html#students"]');
    if (!stu) return;
    fetch('/api/staff/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; }).then(function (me) {
        var u = me && (me.user || me);
        if (!u || (u.role !== 'admin' && u.role !== 'counsellor')) return;
        /* After Partners when it is there (it arrives on its own fetch). */
        var go = function () {
          var after = document.querySelector('aside a[href="ops.html#partners"]') || stu;
          var w = link(stu, after, 'writing', 'My writing');
          link(stu, w, 'reviews', 'Reviews');
          counts();
        };
        go();
        /* Partners may arrive later and would sit under the new links; move it back above. */
        setTimeout(function () {
          var p = document.querySelector('aside a[href="ops.html#partners"]'), w = document.getElementById('navWriting');
          if (p && w && (p.compareDocumentPosition(w) & Node.DOCUMENT_POSITION_PRECEDING)) w.parentNode.insertBefore(p, w);
        }, 1500);
      }).catch(function () { /* no links */ });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add); else add();
})();
