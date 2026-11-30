/*
 * Patch 337: notifications live in the bell.
 *
 * Owner, 30 Nov: "The notifications to go here [the bell] and turn on
 * notifications should be there only."
 *
 * Every office screen with a bell used to carry a full-width banner under its
 * title — "Get a notification when one of your students writes … Turn on
 * notifications". This script takes that same strip (#pushBar, with its own
 * buttons and the page's own code behind them: Turn on, Send me a test, Turn
 * off, the iPhone hint) out of the page and puts it inside the bell's panel:
 *
 *   - while this device has notifications off, at the TOP of the panel, and
 *     the bell wears a small amber dot so people know to look there;
 *   - once they are on, at the BOTTOM, as a quiet "Notifications are on" line
 *     with Send me a test and Turn off.
 *
 * The bell repaints its panel (innerHTML) every time it loads; the strip is
 * put back each time. A page with no bell (a website editor's, or a student
 * page) is left exactly as it was.
 *
 * Loaded straight after #pushBar, without defer, so the banner never shows on
 * the page even for a moment.
 */
(function () {
  var bar = document.getElementById('pushBar');
  var panel = document.getElementById('bellPanel');
  var bell = document.getElementById('bell');
  if (!bar || !panel || !bell) return;

  if (!document.getElementById('bellPushCss')) {
    var st = document.createElement('style');
    st.id = 'bellPushCss';
    st.textContent = ''
      + '.bell-push{padding:12px 14px 13px;background:#f5f8fd;border-bottom:1px solid var(--line,#e3e9f1)}'
      + '.bell-push.on{border-bottom:0;border-top:1px solid var(--line,#e3e9f1);background:#fafbfd}'
      + '.bell-push h5{margin:0 0 7px;font:700 11.6px/1.3 var(--sans,inherit);color:#5b6b80}'
      + '.bell-push #pushBar{margin:0!important;padding:0!important;background:none!important;border:0!important;'
      + 'border-radius:0!important;gap:8px 10px!important;color:#123a7b}'
      + '.bell-push #pushBar>.ico{display:none}'
      + '.bell-push #pushMsg{flex:1 1 100%!important;min-width:0!important;font:600 12.6px/1.5 var(--sans,inherit)}'
      + '.bell-push.on #pushMsg{color:#1b6b45}'
      + '.bell.push-off::after{content:"";position:absolute;right:3px;bottom:3px;width:9px;height:9px;border-radius:50%;'
      + 'background:#e0a526;box-shadow:0 0 0 2px #fff}';
    document.head.appendChild(st);
  }

  /* Found before the strip is moved: off the page, getElementById cannot. */
  var onBtn = bar.querySelector('#pushOn');
  var offBtn = bar.querySelector('#pushOff');

  var holder = document.createElement('div');
  holder.className = 'bell-push';
  holder.id = 'bellPush';
  holder.innerHTML = '<h5>Notifications on this device</h5>';
  holder.appendChild(bar);

  var HINT = ' \u00b7 Turn on notifications here';
  var HINT_RE = / \u00b7 Turn on notifications here$/;

  function state() {
    var shown = !bar.hidden;
    var isOn = !!(shown && offBtn && !offBtn.hidden);
    var offer = shown && !isOn;
    holder.hidden = !shown;
    holder.classList.toggle('on', isOn);
    return { offer: offer, isOn: isOn };
  }
  function place() {
    var s = state();
    /* Off: first thing in the panel. On: last, out of the way. */
    if (s.isOn) {
      if (holder.parentNode !== panel || holder !== panel.lastElementChild) panel.appendChild(holder);
    } else if (holder.parentNode !== panel || holder !== panel.firstElementChild) {
      panel.insertBefore(holder, panel.firstChild);
    }
    var offer = s.offer && !!onBtn && !onBtn.hidden;
    bell.classList.toggle('push-off', offer);
    var t = bell.getAttribute('title') || '';
    var want = t.replace(HINT_RE, '') + (offer ? HINT : '');
    if (want !== t) bell.setAttribute('title', want);   // only when it changes: the title is watched
  }

  var busy = false;
  function again() {
    if (busy) return;
    busy = true;
    place();
    busy = false;
  }
  place();
  new MutationObserver(again).observe(panel, { childList: true });
  new MutationObserver(again).observe(bar, { attributes: true, attributeFilter: ['hidden'], subtree: true });
  /* The bell's own code rewrites its title; keep the hint on it. */
  new MutationObserver(again).observe(bell, { attributes: true, attributeFilter: ['title'] });

  /* Open the bell from anywhere with #notifications, e.g. a link in an email. */
  if (location.hash === '#notifications') setTimeout(function () { bell.click(); }, 300);
})();
