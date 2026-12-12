/*
 * Patches 358 and 359: MY WRITING and REVIEWS (letters.html?v=writing|reviews).
 *
 * My writing lists every SOP, motivation letter, LOR and CV the signed-in
 * person writes, across students: their move first (what was sent back or
 * the student asked to change at the top), then what waits on others, then
 * what is final. A row opens the working pane: the latest version, notes,
 * the brief, the student's profile, versions, and the one or two buttons
 * that move it on (upload, send for review).
 *
 * Reviews lists every item the signed-in person reviews — never their own
 * work. A row opens the review pane over the page: the document, what the
 * university asks, what changed since the last version, the student; Approve
 * (A) or Send back (B), ← → through the queue; the next item opens by itself.
 *
 * Every rule is the server's (server/letters.js); the screens show its words.
 */
(function () {
  'use strict';
  var ME = null, VIEW = 'writing', DATA = null, TAB = '', OPEN = null, ITEM = null, BUSY = false, SHOWDIFF = true;
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var dayOf = function (iso) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? Number(m[3]) + ' ' + MON[Number(m[2]) - 1] : ''; };
  var initials = function (n) { return String(n || '').trim().split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0).toUpperCase(); }).join('') || '?'; };
  var days = function (n) { return n === 0 ? 'Today' : n === 1 ? '1 day' : n + ' days'; };
  var when = function (iso) { if (!iso) return ''; var d = Math.round((Date.now() - new Date(iso).getTime()) / 864e5); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago'; };
  var TYPE_LONG = { sop: 'Statement of purpose', ml: 'Motivation letter', lor: 'Letter of recommendation', cv: 'Academic CV' };

  /* ------------------------------------------------------------- look */
  function css() {
    if (document.getElementById('wkCss')) return;
    var s = document.createElement('style'); s.id = 'wkCss';
    s.textContent = ''
      + '#wkApp{font-family:var(--sans,inherit);color:#14213d}'
      + '.wk-h1{margin:6px 0 4px;font:800 28px/1.15 Inter,var(--sans,inherit);letter-spacing:-.3px}'
      + '.wk-sum{margin:0 0 14px;font-size:13.5px;color:#667089}.wk-sum b{color:#14213d}.wk-sum .sb{color:#5b4bc4;font-weight:600}.wk-sum .late{color:#b93a2a;font-weight:600}'
      + '.wk-rule{display:flex;gap:10px;align-items:center;margin:0 0 14px;padding:10px 14px;border:1px solid #e5e7ee;border-radius:12px;background:#fff;font-size:13px;color:#3a4560}'
      + '.wk-rule:before{content:"";width:4px;align-self:stretch;border-radius:2px;background:#e3b23c}'
      + '.wk-ban{display:flex;gap:12px;align-items:center;margin:0 0 14px;padding:12px 14px;border:1px solid #ddd6fb;border-radius:14px;background:#f6f4ff;font-size:13.4px;color:#3a2f86;box-shadow:inset 3px 0 0 #5b4bc4}'
      + '.wk-ban p{margin:0;flex:1;line-height:1.5}.wk-ban q{color:#3a4560;font-style:normal;quotes:none}#wkPaneH:focus,#wkPaneH:focus-visible{outline:none!important;box-shadow:none!important}'
      + '.wk-views{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 14px}'
      + '.wk-views button{display:inline-flex;align-items:center;gap:8px;border:1px solid #e5e7ee;background:#fff;border-radius:12px;padding:8px 13px;font:600 13px/1.2 var(--sans,inherit);color:#3a4560;cursor:pointer}'
      + '.wk-views button i{font-style:normal;min-width:20px;padding:0 6px;border-radius:999px;background:#eef1f5;font:700 11.5px/18px var(--sans,inherit);text-align:center;color:#3a4560}'
      + '.wk-views button[aria-pressed="true"]{background:linear-gradient(180deg,#1f3059,#14213d);border-color:#14213d;color:#fff}.wk-views button[aria-pressed="true"] i{background:#e3b23c;color:#14213d}'
      + '.wk-card{border:1px solid #e8eaf0;border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(20,33,61,.04),0 10px 28px -24px rgba(20,33,61,.3);overflow:hidden}'
      + '.wk-scroll{overflow-x:auto}'
      + '.wk-t{width:100%;border-collapse:collapse;table-layout:fixed;min-width:860px}'
      + '.wk-t th{text-align:left;font:700 10.5px/1.3 Inter,var(--sans,inherit);letter-spacing:.6px;text-transform:uppercase;color:#667089;padding:10px 10px;border-bottom:1px solid #e5e7ee;background:linear-gradient(#fbfcfd,#f5f7fa);white-space:nowrap}'
      + '.wk-t td{padding:11px 10px;border-bottom:1px solid #eef0f4;vertical-align:middle;font-size:13.2px;line-height:1.35;overflow:hidden}'
      + '.wk-t th:first-child,.wk-t td:first-child{padding-left:18px}'
      + '.wk-t tbody tr[data-wk]{cursor:pointer}.wk-t tbody tr[data-wk]:hover{background:#f7f9fe}.wk-t tbody tr[data-wk]:focus-visible{outline:2px solid #2563c9;outline-offset:-2px}'
      + '.wk-t tbody tr.gold td:first-child{box-shadow:inset 3px 0 0 #e3b23c}'
      + '.wk-t tr.grp td{background:#fafbfc;font:700 11px/1.3 Inter,var(--sans,inherit);letter-spacing:.6px;text-transform:uppercase;color:#667089;padding:8px 18px;cursor:default}'
      + '.wk-nm{display:flex;gap:8px;align-items:flex-start;font:700 13.6px/1.3 Inter,var(--sans,inherit)}.wk-nm span{overflow-wrap:break-word;min-width:0}'
      + '.wk-ty{display:inline-block;font:800 10.5px/1.4 Inter,var(--sans,inherit);border:1px solid #cfd5e1;border-radius:5px;padding:0 6px;color:#3a4560;background:#f6f7fa;flex:none;margin-top:1px}'
      + '.wk-tag{display:inline-block;margin-left:6px;font:700 10.5px/1.5 var(--sans,inherit);border-radius:5px;padding:0 6px;background:#efedfb;color:#5b4bc4;vertical-align:1px}'
      + '.wk-sub{font-size:12px;color:#667089;margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
      + '.wk-uni b{display:block;font-weight:600;overflow-wrap:break-word}.wk-uni b em{font:600 12px Inter,var(--sans,inherit);color:#667089;font-style:normal}.wk-uni span{display:block;font-size:12px;color:#667089;margin-top:2px}'
      + '.wk-st{display:inline-flex;align-items:center;gap:6px;border-radius:20px;padding:3px 10px 3px 9px;font:600 12.2px/1.3 var(--sans,inherit);white-space:nowrap}.wk-st:before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}'
      + '.c-us{background:#fdf3e2;color:#a86512}.c-stu{background:#eaf1fc;color:#2563c9}.c-rev{background:#efedfb;color:#5b4bc4}.c-done{background:#e6f4ec;color:#16794f}'
      + '.t-us{color:#a86512}.t-stu{color:#2563c9}.t-rev{color:#5b4bc4}.t-done{color:#16794f}'
      + '.wk-do{font-size:12.4px;color:#3a4560;margin-top:5px}.wk-do b{font-weight:700}'
      + '.wk-note{margin-top:6px;padding:6px 9px;border-radius:9px;background:#f6f4ff;color:#3a2f86;font-size:12.2px;line-height:1.45;overflow-wrap:anywhere}'
      + '.wk-fl a{font-size:12.6px;font-weight:600;color:#2563c9;text-decoration:none;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wk-fl .none{font-size:12.4px;color:#9aa1b2}'
      + '.wk-up{display:inline-flex;align-items:center;gap:5px;margin-top:6px;border:1px solid #cfd8e5;background:#fff;border-radius:9px;padding:4px 9px;font:700 12px/1.3 var(--sans,inherit);color:#13203a;cursor:pointer;white-space:nowrap;max-width:100%}'
      + '.wk-up.pri{background:linear-gradient(180deg,#1c2c52,#14213d);border-color:#14213d;color:#fff}'
      + '.wk-co{display:flex;gap:8px;align-items:center}.wk-av{flex:none;width:26px;height:26px;border-radius:50%;background:#e6e9f0;color:#3a4560;display:grid;place-items:center;font:700 10px Inter,var(--sans,inherit)}'
      + '.wk-due b{display:block;font-weight:600;font-size:13px}.wk-due span{display:block;font-size:12px;color:#667089}.wk-due.late b{color:#b93a2a}.wk-due.soon b{color:#a86512}.wk-due.done b{color:#16794f}'
      + '.wk-wait.red b{color:#b93a2a}.wk-wait b{display:block;font-weight:600}.wk-wait span{display:block;font-size:12px;color:#667089}'
      + '.wk-ok{color:#16794f;font-weight:600}.wk-warn{color:#a86512;font-weight:600}'
      + '.wk-foot{padding:10px 18px;font-size:12.4px;color:#667089;border-top:1px solid #eef0f4}'
      + '.wk-empty{padding:28px 22px;text-align:center;color:#667089;font-size:13.6px}.wk-empty b{display:block;color:#14213d;font-size:15px;margin-bottom:4px}'
      + '.wk-btn{display:inline-flex;align-items:center;gap:6px;border:1px solid #cfd8e5;background:#fff;border-radius:10px;padding:8px 14px;font:700 13px/1.2 var(--sans,inherit);color:#13203a;cursor:pointer;white-space:nowrap;text-decoration:none}'
      + '.wk-btn.pri{background:linear-gradient(180deg,#1c2c52,#14213d);border-color:#14213d;color:#fff}.wk-btn.ok{background:linear-gradient(180deg,#1f8a5c,#16794f);border-color:#16794f;color:#fff}'
      + '.wk-btn[disabled]{opacity:.45;cursor:not-allowed}'
      /* the pane */
      + '.wk-scrim{position:fixed;inset:0;background:rgba(15,23,42,.34);z-index:1090}'
      + '.wk-pane{position:fixed;top:0;right:0;bottom:0;left:max(0px,calc(100vw - 1120px));background:#fff;z-index:1100;display:flex;flex-direction:column;border-radius:18px 0 0 18px;overflow:hidden;box-shadow:-24px 0 60px -20px rgba(20,33,61,.4);font-family:var(--sans,inherit);color:#14213d}'
      + '.wk-ph{display:flex;gap:14px;align-items:flex-start;background:radial-gradient(420px 180px at 92% -30%,rgba(227,178,60,.28),transparent 62%),linear-gradient(135deg,#1c2d55,#14213d);color:#fff;padding:16px 20px}'
      + '.wk-ph h3{margin:0;font:800 19px/1.25 Inter,var(--sans,inherit);color:#fff}.wk-ph p{margin:4px 0 0;font-size:12.6px;color:#b9c2d6}.wk-ph .grow{flex:1;min-width:0}'
      + '.wk-ph .x,.wk-ph .nv{border:0;background:rgba(255,255,255,.12);color:#fff;border-radius:10px;height:32px;min-width:32px;padding:0 10px;font:700 12.5px var(--sans,inherit);cursor:pointer}.wk-ph .nv[disabled]{opacity:.35;cursor:not-allowed}'
      + '.wk-ph .pos{font-size:12px;color:#b9c2d6;white-space:nowrap;align-self:center}'
      + '.wk-pb{flex:1;display:grid;grid-template-columns:minmax(0,1fr) 330px;min-height:0}'
      + '.wk-doc{overflow:auto;padding:16px 20px;background:radial-gradient(circle at 1px 1px,#d9dde6 1px,transparent 1.5px) 0 0/16px 16px,#eceef3}'
      + '.wk-dh{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px;font-size:12.6px;color:#3a4560}.wk-dh b{background:#fff;border:1px solid #e5e7ee;border-radius:8px;padding:4px 9px}.wk-dh .sp{flex:1}'
      + '.wk-paper{background:#fff;border-radius:6px;box-shadow:0 10px 30px -16px rgba(20,33,61,.5);padding:34px 44px;min-height:240px;font:400 14.5px/1.75 Georgia,serif;color:#1d2433}'
      + '.wk-paper p{margin:0 0 12px}.wk-paper .chg{background:#fff4c7;box-shadow:-6px 0 0 #fff4c7,6px 0 0 #fff4c7}.wk-paper mark{background:#fde2cf;color:inherit;border-radius:3px;padding:0 2px}'
      + '.wk-paper.nodiff .chg{background:none;box-shadow:none}'
      + '.wk-frame{width:100%;height:calc(100vh - 230px);border:0;border-radius:6px;background:#fff;box-shadow:0 10px 30px -16px rgba(20,33,61,.5)}'
      + '.wk-nodoc{padding:40px 24px;text-align:center;font-size:13.6px;color:#3a4560;background:#fff;border-radius:10px}'
      + '.wk-side{overflow:auto;padding:4px 18px 18px;border-left:1px solid #eef0f4}'
      + '.wk-sec{padding:14px 0;border-bottom:1px solid #eef0f4}.wk-sec:last-child{border:0}'
      + '.wk-sec h4{display:flex;align-items:center;gap:8px;margin:0 0 9px;font:700 11px Inter,var(--sans,inherit);letter-spacing:.7px;text-transform:uppercase;color:#667089}.wk-sec h4:before{content:"";width:3px;height:12px;border-radius:2px;background:#e3b23c}'
      + '.wk-sec p{margin:0 0 6px;font-size:13px;line-height:1.55;color:#3a4560}'
      + '.wk-box{padding:9px 11px;border-radius:11px;background:#f6f4ff;color:#2d246d;font-size:13px;line-height:1.5;margin-bottom:8px;overflow-wrap:anywhere}.wk-box small{display:block;color:#6a5fb8;font-size:11.6px;margin-bottom:3px}'
      + '.wk-box.stu{background:#eaf1fc;color:#173e7d}.wk-box.stu small{color:#3d6bb3}.wk-box.plain{background:#f6f7fa;color:#3a4560}.wk-box.plain small{color:#667089}'
      + '.wk-kv{display:grid;grid-template-columns:88px 1fr;gap:6px 10px;font-size:13px}.wk-kv span{color:#667089}.wk-kv b{font-weight:600;overflow-wrap:anywhere}'
      + '.wk-ul{list-style:none;margin:0;padding:0;font-size:13px}.wk-ul li{display:flex;justify-content:space-between;gap:10px;padding:5px 0;border-bottom:1px solid #f1f2f6}.wk-ul li:last-child{border:0}.wk-ul li span{color:#667089;font-size:12.2px;text-align:right}'
      + '.wk-ck{list-style:none;margin:0;padding:0;font-size:13px}.wk-ck li{display:flex;gap:8px;padding:4px 0}.wk-ck i{flex:none;width:18px;height:18px;border-radius:50%;display:grid;place-items:center;font:800 11px/1 var(--sans,inherit);font-style:normal}.wk-ck .w i{background:#fdf3e2;color:#a86512}.wk-ck .o i{background:#e6f4ec;color:#16794f}.wk-ck .g{color:#667089}.wk-ck .g i{background:#eef1f5;color:#667089}'
      + '.wk-pf{display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:12px 20px;border-top:1px solid #e5e7ee;background:#fbfcfd}.wk-pf p{margin:0;flex:1;min-width:240px;font-size:12.8px;color:#3a4560;line-height:1.5}.wk-pf .bt{display:flex;gap:8px;margin-left:auto}'
      + '.wk-ro{padding:12px 14px;border-radius:12px;background:#f6f7fa;font-size:13.2px;color:#3a4560;margin-bottom:12px}'
      + '.wk-sw{display:inline-flex;align-items:center;gap:6px;font-size:12.4px;color:#3a4560;cursor:pointer}'
      /* dialogs and toast */
      + '.wk-dlgw{position:fixed;inset:0;z-index:1300;background:rgba(15,23,42,.42);display:grid;place-items:center;padding:16px}'
      + '.wk-dlg{background:#fff;border-radius:18px;box-shadow:0 30px 80px -20px rgba(20,33,61,.5);width:min(520px,100%);max-height:92vh;overflow:auto;padding:20px 22px;color:#14213d}'
      + '.wk-dlg h3{margin:0;font:800 18px/1.3 Inter,var(--sans,inherit)}.wk-dlg>p{margin:4px 0 0;font-size:13px;color:#667089}'
      + '.wk-dlg textarea{width:100%;box-sizing:border-box;border:1px solid #d8dde4;border-radius:11px;padding:8px 10px;min-height:96px;resize:vertical;font:inherit;font-size:13.4px;margin-top:10px}'
      + '.wk-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}.wk-chips button{border:1px solid #d8dde4;background:#fff;border-radius:999px;padding:5px 10px;font:600 12px/1.2 var(--sans,inherit);color:#3a4560;cursor:pointer}'
      + '.wk-dlg .err{margin-top:10px;padding:8px 11px;border-radius:9px;background:#fbecea;color:#b93a2a;font-size:12.8px;font-weight:600}.wk-dlg .ft{display:flex;justify-content:flex-end;gap:8px;margin-top:16px}.wk-cnt{font-size:11.5px;color:#9aa1b2;text-align:right;margin-top:3px}'
      + '.wk-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:1400;display:flex;align-items:center;gap:10px;background:#14213d;color:#fff;border-radius:12px;padding:11px 16px;font:600 13px/1.4 var(--sans,inherit);box-shadow:0 18px 40px -12px rgba(20,33,61,.55);max-width:min(640px,92vw)}'
      + '.wk-toast.bad{background:#8f2a1d}.wk-toast button{border:0;background:rgba(255,255,255,.16);color:#fff;border-radius:7px;padding:4px 10px;font:700 12.4px/1.2 var(--sans,inherit);cursor:pointer}'
      + '@media (max-width:1100px){.wk-pane{left:0;border-radius:0}.wk-pb{grid-template-columns:1fr;overflow:auto}.wk-doc,.wk-side{overflow:visible}.wk-side{border-left:0;border-top:1px solid #eef0f4}.wk-frame{height:60vh}}';
    document.head.appendChild(s);
  }

  /* ---------------------------------------------------------- helpers */
  function api(method, url, body) {
    var o = { method: method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); }
    return fetch(url, o).then(function (r) {
      if (r.status === 401) { location.href = 'login.html?next=' + encodeURIComponent(location.pathname + location.search); throw new Error('signed out'); }
      return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || 'That did not go through.'); e.status = r.status; e.body = d; throw e; } return d; });
    });
  }
  var tT = 0;
  function toast(msg, undo, bad) {
    var o = document.getElementById('wkToast'); if (o) o.remove(); clearTimeout(tT);
    var t = document.createElement('div'); t.className = 'wk-toast' + (bad ? ' bad' : ''); t.id = 'wkToast'; t.setAttribute('role', 'status');
    t.innerHTML = '<span>' + esc(msg) + '</span>' + (undo ? '<button type="button" id="wkUndo">Undo</button>' : '');
    document.body.appendChild(t);
    if (undo) t.querySelector('button').onclick = function () { t.remove(); undo(); };
    tT = setTimeout(function () { t.remove(); }, undo ? 6000 : 4200);
  }
  var counts = function () { try { if (window.glvLettersCounts) window.glvLettersCounts(); } catch (e) { /* the menu catches up */ } };
  function undoer(it, token) {
    return function () {
      api('POST', '/api/staff/items/' + it + '/undo', { token: token }).then(function () { toast('Undone'); return reload(OPEN); })
        .catch(function (e) { toast(e.message, null, true); reload(OPEN); });
    };
  }
  function act(make, msgOk) {
    if (BUSY) { toast('Wait a moment — the last change is still saving.', null, true); return Promise.reject(new Error('busy')); }
    BUSY = true;
    return make().then(function (d) { BUSY = false; counts(); return d; }, function (e) { BUSY = false; counts(); throw e; });
  }
  var itemOf = function (id) { return ((DATA && DATA.items) || []).find(function (x) { return String(x.id) === String(id); }); };
  function uniLine(unis) {
    if (!unis || !unis.length) return '<b>General</b><span>No university yet</span>';
    return '<b>' + esc(unis[0].university) + (unis.length > 1 ? ' <em>+' + (unis.length - 1) + '</em>' : '') + '</b><span>' + esc(unis[0].program || '') + '</span>';
  }
  function dueCell(it) {
    var d = it.due || {};
    if (it.status === 'final') return '<div class="wk-due done"><b>Final</b></div>';
    if (!d.date) return '<div class="wk-due"><b>No date yet</b></div>';
    var rel = d.days < 0 ? (-d.days) + (d.days === -1 ? ' day late' : ' days late') : d.days === 0 ? 'today' : 'in ' + d.days + (d.days === 1 ? ' day' : ' days');
    return '<div class="wk-due' + (d.late ? ' late' : d.soon ? ' soon' : '') + '"><b>' + esc(dayOf(d.date)) + '</b><span>' + esc(rel) + (d.deadline && VIEW === 'reviews' ? ' · deadline ' + dayOf(d.deadline) : '') + '</span></div>';
  }
  var COL = { tostart: 'us', drafting: 'us', revising: 'us', review: 'rev', student: 'stu', recommender: 'rev', final: 'done' };

  /* ------------------------------------------------------- My writing */
  function pillW(it) {
    if (it.sentBackOpen) return '<span class="wk-st c-rev">Sent back</span>';
    if (it.askedOpen) return '<span class="wk-st c-rev">Student asked for changes</span>';
    return '<span class="wk-st c-' + COL[it.status] + '">' + esc(it.statusLabel) + '</span>';
  }
  function whatToDo(it) {
    var rv = it.reviewer ? it.reviewer.name : 'the reviewer';
    var n = it.latest ? it.latest.n : 0;
    switch (it.status) {
      case 'tostart': return '<b class="t-us">You</b> · ' + (it.type === 'lor' && !it.recommender ? 'ask the counsellor who the recommender is, then upload the first draft' : 'upload the first draft');
      case 'drafting':
      case 'revising':
        if (it.sentBackOpen || it.askedOpen) return '<b class="t-us">You</b> · upload v' + (n + 1) + ' with the changes';
        if (!it.latest) return '<b class="t-us">You</b> · upload the first draft';
        return '<b class="t-us">You</b> · send v' + n + ' to ' + esc(rv) + ' when ready';
      case 'review': return '<b class="t-rev">' + esc(rv) + '</b> · reviewing v' + n + (it.waitingDays != null ? ' · ' + days(it.waitingDays) : '');
      case 'student': return '<b class="t-stu">Student</b> · reading v' + n + (it.waitingDays != null ? ' · ' + days(it.waitingDays) : '');
      case 'recommender': return '<b class="t-rev">Recommender</b> · signing' + (it.waitingDays != null ? ' · ' + days(it.waitingDays) : '') + ' · upload the signed copy when it is back';
      default: return '<b class="t-done">Done</b> · filed' + (it.type === 'ml' ? '' : ' in Documents');
    }
  }
  function upBtn(it, cls) {
    if (!it.upload) return '';
    return '<button type="button" class="' + (cls || 'wk-up') + (it.uploadNext ? ' pri' : '') + '" data-wka="upload" data-id="' + esc(it.id) + '">↑ ' + esc(it.status === 'recommender' ? 'Upload signed' : it.upload) + '</button>';
  }
  function rowW(it) {
    var showUp = it.writersMove || it.status === 'recommender';
    var f = it.status === 'final' && it.signed ? it.signed : it.latest;
    var note = it.sentBackOpen && it.sentBack ? '<div class="wk-note">“' + esc(it.sentBack.note) + '”</div>'
      : it.askedOpen && it.studentAsked ? '<div class="wk-note" style="background:#eaf1fc;color:#173e7d">“' + esc(it.studentAsked.note) + '”</div>' : '';
    return '<tr tabindex="0" data-wk="' + esc(it.id) + '"' + (it.writersMove ? ' class="gold"' : '') + '>'
      + '<td><div class="wk-nm"><span class="wk-ty">' + esc(it.tag) + '</span><span>' + esc(it.type === 'lor' ? 'LOR · ' + (it.recommender || 'recommender not set') : TYPE_LONG[it.type]) + '</span></div>'
      + '<div class="wk-sub">' + esc(it.student.name + ' · ' + it.student.code + (it.counsellor ? ' · counsellor ' + it.counsellor.name : '')) + '</div></td>'
      + '<td><div class="wk-uni">' + uniLine(it.unis) + '</div></td>'
      + '<td>' + pillW(it) + '<div class="wk-do">' + whatToDo(it) + '</div>' + note + '</td>'
      + '<td><div class="wk-fl">' + (f ? '<a href="' + esc(f.url) + '" title="' + esc(f.file) + '" data-wka="file">' + esc((it.latest ? 'v' + it.latest.n : 'Signed') + ' · ' + dayOf(f.at)) + '</a>' : '<span class="none">No file yet</span>') + '</div>' + (showUp ? upBtn(it) : '') + '</td>'
      + '<td><div class="wk-co"><span class="wk-av">' + esc(it.reviewer ? initials(it.reviewer.name) : '?') + '</span><span>' + esc(it.reviewer ? it.reviewer.name : 'No reviewer') + '</span></div></td>'
      + '<td>' + dueCell(it) + '</td></tr>';
  }
  var W_VIEWS = [['move', 'My move'], ['sentback', 'Sent back to me'], ['waiting', 'Waiting on others'], ['week', 'Due in 7 days'], ['late', 'Late'], ['final', 'Final']];
  function inViewW(it, v) {
    var open = it.status !== 'final';
    if (v === 'move') return it.writersMove;
    if (v === 'sentback') return it.sentBackOpen || it.askedOpen;
    if (v === 'waiting') return ['review', 'student', 'recommender'].indexOf(it.status) >= 0;
    if (v === 'week') return open && it.due.days != null && it.due.days >= 0 && it.due.days <= 7;
    if (v === 'late') return open && it.due.late;
    return it.status === 'final';
  }
  function paintWriting() {
    var c = DATA.counts, items = DATA.items;
    var bits = [];
    if (c.move) bits.push('<b>' + c.move + ' need you</b>');
    if (c.sentback) bits.push('<span class="sb">' + c.sentback + ' sent back</span>');
    if (c.week) bits.push(c.week + ' due this week');
    if (c.late) bits.push('<span class="late">' + c.late + ' late</span>');
    if (c.waiting) bits.push(c.waiting + ' waiting on others');
    var sum = bits.length && c.move ? bits.join(' · ') : (bits.length ? 'Nothing needs you right now · ' + bits.join(' · ') : 'Nothing needs you right now');
    var back = items.filter(function (x) { return x.sentBackOpen; });
    var ban = '';
    if (back.length) {
      var b0 = back[0], one = back.length === 1, same = back.every(function (x) { return x.sentBack.by === b0.sentBack.by; });
      ban = '<div class="wk-ban" id="wkBanner" role="status"><span aria-hidden="true">↩</span><p><b>' + esc(one ? b0.sentBack.by + ' sent ' + TYPE_LONG[b0.type] + ' for ' + b0.student.name + ' back to you ' + when(b0.sentBack.at) + '.'
        : (same ? b0.sentBack.by + ' sent ' : '') + back.length + ' items ' + (same ? 'back to you.' : 'were sent back to you.')) + '</b>'
        + (one ? ' <q>“' + esc(b0.sentBack.note) + '”</q>' : '') + '</p><button type="button" class="wk-btn" data-wka="open" data-id="' + esc(b0.id) + '">Open it</button></div>';
    }
    if (!TAB) TAB = 'move';
    var list = items.filter(function (x) { return inViewW(x, TAB); });
    var rows;
    if (TAB === 'week' || TAB === 'late') {
      var mine = list.filter(function (x) { return x.writersMove; }), others = list.filter(function (x) { return !x.writersMove; });
      rows = (mine.length ? '<tr class="grp"><td colspan="6">Your move</td></tr>' + mine.map(rowW).join('') : '')
        + (others.length ? '<tr class="grp"><td colspan="6">Waiting on others</td></tr>' + others.map(rowW).join('') : '');
    } else rows = list.map(rowW).join('');
    var empty = { move: '<b>Nothing needs you right now.</b>Everything you write is with a reviewer, the student or a recommender, or final.', sentback: '<b>Nothing sent back.</b>', waiting: '<b>Nothing waiting on others.</b>', week: '<b>Nothing due in the next 7 days.</b>', late: '<b>Nothing late.</b>', final: '<b>Nothing final yet.</b>' }[TAB];
    document.getElementById('wkApp').innerHTML = '<h1 class="wk-h1">My writing</h1><p class="wk-sum" id="wkSum">' + sum + '</p>' + ban
      + '<div class="wk-views" role="group" aria-label="Show">' + W_VIEWS.map(function (v) { return '<button type="button" data-wkv="' + v[0] + '" aria-pressed="' + (TAB === v[0]) + '">' + esc(v[1]) + '<i>' + (c[v[0]] || 0) + '</i></button>'; }).join('') + '</div>'
      + '<div class="wk-card">' + (rows ? '<div class="wk-scroll"><table class="wk-t" id="wkTable"><colgroup><col style="width:24%"><col style="width:16%"><col style="width:26%"><col style="width:13%"><col style="width:11%"><col style="width:10%"></colgroup>'
        + '<thead><tr><th>What</th><th>For</th><th>Status · what to do</th><th>File</th><th>Reviewer</th><th>Due</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        + '<p class="wk-foot">Your move first, then work waiting on others · within each, the nearest due date first · due dates are 10 days before the university deadline</p>'
        : '<div class="wk-empty">' + empty + '</div>') + '</div>';
  }
  /* ---- the working pane ---- */
  function paneWriting(it) {
    var rv = it.reviewer ? it.reviewer.name : 'the reviewer';
    var lt = it.latest, n = lt ? lt.n : 0;
    var docHead = lt ? '<div class="wk-dh"><b>Version ' + n + '</b>' + (lt.sent ? '' : '<span>new, not sent yet</span>') + '<span>' + esc(lt.file) + ' · uploaded ' + esc(dayOf(lt.at)) + '</span><span class="sp"></span><a class="wk-btn" href="' + esc(lt.url) + '" data-wka="file">Download to edit</a></div>' : '';
    var doc = lt ? docBody(it, lt) : '<div class="wk-nodoc"><b style="display:block;margin-bottom:6px">No draft yet.</b>Write it in Word using the brief on the right, then upload it here.<div style="margin-top:14px">' + upBtn(it, 'wk-btn') + '</div></div>';
    var notes = [];
    if (it.sentBack && (it.sentBackOpen || it.status === 'drafting')) notes.push('<div class="wk-box"><small>' + esc(it.sentBack.by + ' sent it back · ' + when(it.sentBack.at)) + '</small>' + esc(it.sentBack.note) + '</div>');
    if (it.studentAsked && (it.askedOpen || it.status === 'revising')) notes.push('<div class="wk-box stu"><small>The student asked · ' + esc(when(it.studentAsked.at)) + '</small>' + esc(it.studentAsked.note) + '</div>');
    (it.comments || []).filter(function (c) { return c.kind !== 'sendback'; }).slice(0, 4).forEach(function (c) { notes.push('<div class="wk-box plain"><small>' + esc(c.by + ' · ' + when(c.at)) + '</small>' + esc(c.body) + '</div>'); });
    if (it.profile && it.profile.why) notes.push('<div class="wk-box plain"><small>The student’s own notes (profile)</small>' + esc(it.profile.why) + '</div>');
    var brief = briefHtml(it);
    var pf = it.profile || {};
    var prof = [['Degree', pf.degree], ['CGPA', pf.cgpa], ['English', pf.english], ['Work', pf.work], ['Papers', pf.papers]].filter(function (x) { return x[1]; });
    var vers = (it.versions || []).map(function (v) { return '<li><a href="' + esc(v.url) + '" title="' + esc(v.file) + '">v' + v.n + '</a><span>' + esc(dayOf(v.at)) + ' · ' + esc(v.approvedBy ? 'approved by ' + v.approvedBy : v.sentAt ? 'sent for review' : 'not sent') + '</span></li>'; }).join('');
    var side = '<div class="wk-sec"><h4>Notes for you</h4>' + (notes.join('') || '<p>No notes.</p>') + '</div>'
      + '<div class="wk-sec"><h4>The brief</h4>' + brief + '</div>'
      + '<div class="wk-sec" id="wkChecks"><h4>Checks ' + esc(rv) + ' will see</h4>' + checksHtml(it) + '</div>'
      + '<div class="wk-sec"><h4>From the student’s profile</h4>' + (prof.length ? '<div class="wk-kv">' + prof.map(function (x) { return '<span>' + esc(x[0]) + '</span><b>' + esc(x[1]) + '</b>'; }).join('') + '</div>' : '<p>Nothing on the profile yet.</p>')
      + (it.canSeeFile ? '<p style="margin-top:10px"><a class="wk-btn" href="counsellor.html?student=' + esc(it.student.id) + '&tab=file&go=letters">Open the student’s file</a></p>' : '') + '</div>'
      + '<div class="wk-sec"><h4>Versions</h4>' + (vers ? '<ul class="wk-ul">' + vers + '</ul>' : '<p>None yet.</p>') + '</div>';
    /* the footer */
    var foot, send = (it.buttons || []).find(function (b) { return b[0] === 'send'; });
    if (it.writersMove) {
      var blocked = it.needsNew || !lt;
      foot = '<p>' + esc(blocked && lt ? 'Upload version ' + (n + 1) + ' with ' + (it.sentBackOpen ? rv + '’s' : 'the student’s') + ' changes before it can go back for review.'
          : !lt ? 'Upload the first version, then send it to ' + rv + ' for review.' : 'Uploading never sends anything. Send it to ' + rv + ' when it is ready.') + '</p>'
        + '<span class="bt">' + upBtn(it, 'wk-btn') + (lt ? '<button type="button" class="wk-btn' + (blocked ? '' : ' pri') + '" data-wka="send" data-id="' + esc(it.id) + '"' + (blocked || !send ? ' disabled' : '') + '>Send v' + n + ' to ' + esc(rv) + ' for review</button>' : '') + '</span>';
    } else if (it.status === 'review' || it.status === 'student') {
      foot = '<p>' + esc(it.status === 'review' ? 'With ' + rv + ' for review for ' + days(it.waitingDays || 0).toLowerCase() + '.' : 'With the student for ' + days(it.waitingDays || 0).toLowerCase() + '.') + ' You will see it here again if it is sent back.</p><span class="bt">' + upBtn(it, 'wk-btn').replace(' pri', '') + '</span>';
    } else if (it.status === 'recommender') {
      foot = '<p>With ' + esc(it.recommender || 'the recommender') + ' to sign. Upload the signed copy when it comes back — it is filed under Documents.</p><span class="bt">' + upBtn(it, 'wk-btn') + '</span>';
    } else {
      foot = '<p>Approved by ' + esc(it.lastApproved ? it.lastApproved.by : rv) + ' and filed in ' + esc(it.student.name) + '’s Documents. Nothing more to do.</p>';
      if (it.type === 'ml') foot = '<p>Approved by ' + esc(it.lastApproved ? it.lastApproved.by : rv) + ' and final. Nothing more to do.</p>';
    }
    return head(it, '<span class="wk-st c-' + (it.sentBackOpen || it.askedOpen ? 'rev' : COL[it.status]) + '">' + esc(it.sentBackOpen ? 'Sent back' : it.askedOpen ? 'Student asked for changes' : it.statusLabel) + '</span>', '')
      + '<div class="wk-pb"><div class="wk-doc">' + docHead + doc + '</div><div class="wk-side">' + side + '</div></div>'
      + '<div class="wk-pf">' + foot + '</div>';
  }
  function briefHtml(it) {
    var out = '<p><b>' + esc(TYPE_LONG[it.type]) + '</b>' + (it.type === 'cv' ? ' — one CV is used for every application; it names no university.' : '') + '</p>';
    (it.brief || []).forEach(function (b) {
      out += '<p>' + esc(b.university + (b.program ? ' · ' + b.program : '')) + (b.words && it.type !== 'cv' && it.type !== 'lor' ? ' — <b>up to ' + b.words + ' words</b>' : '') + '</p>';
    });
    if (it.type === 'lor') out += it.recommender ? '<p>Recommender: <b>' + esc(it.recommender) + '</b></p>' : '<p class="wk-warn">No recommender yet — ask the counsellor' + (it.counsellor ? ' (' + esc(it.counsellor.name) + ')' : '') + ' for the recommender’s name and role first.</p>';
    if (!(it.brief || []).length) out += '<p>No university yet — a general version.</p>';
    return out;
  }
  /* Patch 360 fills these from the text of each version. */
  function checksHtml(it) {
    var c = it.checks;
    if (!c) return '<p>Checks run on the text of each version once it is uploaded.</p>';
    if (c.unreadable) return '<p>Could not read the text of this file</p>';
    if (c.pending) return '<p>Preparing the preview…</p>';
    return '<ul class="wk-ck">' + (c.list || []).map(function (x) {
      return '<li class="' + (x.state === 'warn' ? 'w' : x.state === 'grey' ? 'g' : 'o') + '"><i>' + (x.state === 'warn' ? '!' : x.state === 'grey' ? '–' : '✓') + '</i><span>' + esc(x.text) + '</span></li>';
    }).join('') + '</ul>';
  }
  /* The document as the reader sees it. Patch 360 gives paragraphs (with the
     changed ones and the flagged words marked); until then a PDF shows in
     the browser and a Word file is downloaded. */
  function docBody(it, lt) {
    var t = it.text;
    if (t && t.paras && t.paras.length) {
      return '<div class="wk-paper' + (SHOWDIFF ? '' : ' nodiff') + '" id="wkPaper">' + t.paras.map(function (p) {
        /* The flagged phrases are found in the plain text, whole words only,
           and each piece is escaped on its own. */
        var fl = (t.flags || []).filter(function (w) { return w && String(w).length >= 3; }).map(function (w) { return String(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); });
        var h = '';
        if (fl.length) {
          var re = new RegExp('(^|[^0-9A-Za-z])(' + fl.join('|') + ')(?![0-9A-Za-z])', 'gi'), last = 0, mm;
          while ((mm = re.exec(p.text))) { var st0 = mm.index + mm[1].length; h += esc(p.text.slice(last, st0)) + '<mark>' + esc(mm[2]) + '</mark>'; last = st0 + mm[2].length; if (re.lastIndex === mm.index) re.lastIndex++; }
          h += esc(p.text.slice(last));
        } else h = esc(p.text);
        return '<p' + (p.changed ? ' class="chg"' : '') + '>' + h + '</p>';
      }).join('') + '</div>';
    }
    if (t && t.pending) return '<div class="wk-nodoc">Preparing the preview…</div>';
    if (/\.pdf$/i.test(lt.file || '')) return '<iframe class="wk-frame" tabindex="-1" title="' + esc(lt.file) + '" src="' + esc(lt.url) + '?view=1"></iframe>';
    return '<div class="wk-nodoc">' + esc(lt.file) + ' is a Word file.<div style="margin-top:12px"><a class="wk-btn" href="' + esc(lt.url) + '" data-wka="file">Download to read</a></div></div>';
  }
  function head(it, pill, nav) {
    var unis = (it.unis || []).map(function (u) { return u.university; }).join(', ') || 'General';
    var prog = it.unis && it.unis[0] && it.unis[0].program ? ' · ' + it.unis[0].program : '';
    return '<div class="wk-ph"><div class="grow"><h3 id="wkPaneH">' + esc((it.type === 'lor' ? 'LOR' + (it.recommender ? ' · ' + it.recommender : '') : TYPE_LONG[it.type]) + ' · ' + it.student.name) + '</h3>'
      + '<p>' + esc('For ' + unis + prog + ' · ' + (VIEW === 'reviews' ? 'written by ' + (it.writer ? it.writer.name : 'nobody yet') + ' · version ' + (it.latest ? it.latest.n : '—') + (it.sentAt ? ' · sent ' + when(it.sentAt) : '') : 'reviewer ' + (it.reviewer ? it.reviewer.name : 'none yet') + (it.due && it.due.date ? ' · due ' + dayOf(it.due.date) : ''))) + '</p></div>'
      + nav + pill + '<button type="button" class="x" data-wka="close" aria-label="Close">✕</button></div>';
  }

  /* ---------------------------------------------------------- Reviews */
  var R_VIEWS = [['review', 'To review'], ['soon', 'Due in 3 days'], ['late', 'Late'], ['warn', 'With a warning'], ['sentback', 'Sent back'], ['approved', 'Approved']];
  function inViewR(it, v) {
    if (v === 'review') return it.view === 'review';
    if (v === 'soon') return it.view === 'review' && it.due.days != null && it.due.days >= 0 && it.due.days <= 3;
    if (v === 'late') return it.view === 'review' && it.due.late;
    if (v === 'warn') return it.view === 'review' && it.warnings > 0;
    if (v === 'sentback') return it.view === 'sentback';
    return !!it.approvedByMe;
  }
  function rowR(it) {
    var tag = it.view === 'review' ? (it.studentAskedNew ? '<span class="wk-tag">student asked</span>' : it.reReview ? '<span class="wk-tag">re-review</span>' : '') : '';
    var wait = TAB === 'sentback' ? '<div class="wk-wait"><b>' + esc(dayOf(it.sentBack && it.sentBack.at)) + '</b><span>with ' + esc(it.writer ? it.writer.name : 'the writer') + '</span></div>'
      : TAB === 'approved' && it.approvedByMe ? '<div class="wk-wait"><b>' + esc(dayOf(it.approvedByMe.at)) + '</b><span>v' + it.approvedByMe.n + ' · with the student</span></div>'
      : '<div class="wk-wait' + ((it.waitingDays || 0) >= 3 ? ' red' : '') + '"><b>' + esc(days(it.waitingDays || 0)) + '</b><span>' + (it.reviewRound > 1 ? 'round ' + it.reviewRound : 'first review') + '</span></div>';
    var checks = TAB === 'sentback' && it.sentBack ? '<div class="wk-note">“' + esc(it.sentBack.note) + '”</div>'
      : it.warnings ? '<span class="wk-warn">' + it.warnings + (it.warnings === 1 ? ' warning' : ' warnings') + '</span>' : it.checksRan ? '<span class="wk-ok">all clear</span>' : '<span style="color:#9aa1b2">—</span>';
    return '<tr tabindex="0" data-wk="' + esc(it.id) + '">'
      + '<td><div class="wk-nm"><span class="wk-ty">' + esc(it.tag) + '</span><span>' + esc(it.type === 'lor' ? 'LOR · ' + (it.recommender || 'recommender not set') : TYPE_LONG[it.type]) + tag + '</span></div>'
      + '<div class="wk-sub">' + esc(it.student.name + ' · ' + it.student.code + ' · v' + (it.latest ? it.latest.n : '—')) + '</div></td>'
      + '<td><div class="wk-uni">' + uniLine(it.unis) + '</div></td>'
      + '<td><div class="wk-co"><span class="wk-av">' + esc(it.writer ? initials(it.writer.name) : '?') + '</span><span>' + esc(it.writer ? it.writer.name : 'Unassigned') + '</span></div></td>'
      + '<td>' + wait + '</td><td>' + dueCell(it) + '</td><td>' + checks + '</td></tr>';
  }
  function paintReviews() {
    var c = DATA.counts;
    if (!TAB) TAB = 'review';
    var list = DATA.items.filter(function (x) { return inViewR(x, TAB); });
    var sum = c.review ? '<b>' + c.review + ' waiting for you</b>' + (c.late ? ' · <span class="late">' + c.late + ' late</span>' : '') + ' · oldest waiting ' + days(c.oldest).toLowerCase()
      : 'Nothing waiting for you';
    var vc = { review: c.review, soon: c.soon, late: c.late, warn: c.warn, sentback: c.sentback, approved: c.approved };
    var empty = TAB === 'review' ? '<b>Nothing waiting for your review.</b>New work appears here as soon as a writer sends it to you.' : '<b>Nothing here.</b>';
    document.getElementById('wkApp').innerHTML = '<h1 class="wk-h1">My reviews</h1><p class="wk-sum" id="wkSum">' + sum + '</p>'
      + '<div class="wk-rule" id="wkRule">Nothing reaches a student until its reviewer approves it. You only see work written by someone else; you never review your own.</div>'
      + '<div class="wk-views" role="group" aria-label="Show">' + R_VIEWS.map(function (v) { return '<button type="button" data-wkv="' + v[0] + '" aria-pressed="' + (TAB === v[0]) + '">' + esc(v[1]) + '<i>' + (vc[v[0]] || 0) + '</i></button>'; }).join('') + '</div>'
      + '<div class="wk-card">' + (list.length ? '<div class="wk-scroll"><table class="wk-t" id="wkTable"><colgroup><col style="width:27%"><col style="width:19%"><col style="width:15%"><col style="width:13%"><col style="width:13%"><col style="width:13%"></colgroup>'
        + '<thead><tr><th>What</th><th>For</th><th>Written by</th><th>' + (TAB === 'sentback' ? 'Sent back' : TAB === 'approved' ? 'Approved' : 'Waiting for you') + '</th><th>Due</th><th>' + (TAB === 'sentback' ? 'Your note' : 'Checks') + '</th></tr></thead><tbody>' + list.map(rowR).join('') + '</tbody></table></div>'
        : '<div class="wk-empty" id="wkEmpty">' + empty + '</div>') + '</div>';
  }
  function queue() { return DATA.items.filter(function (x) { return x.view === 'review'; }); }
  function paneReview(it) {
    var q = queue(), i = q.findIndex(function (x) { return String(x.id) === String(it.id); });
    var nav = it.status === 'review' && i >= 0 ? '<span class="pos">' + (i + 1) + ' of ' + q.length + ' to review</span>'
      + '<button type="button" class="nv" data-wka="prev"' + (i <= 0 ? ' disabled' : '') + ' aria-label="Previous">←</button>'
      + '<button type="button" class="nv" data-wka="next"' + (i >= q.length - 1 ? ' disabled' : '') + ' aria-label="Next">→</button>' : '';
    var lt = it.latest;
    if (it.status !== 'review') {
      /* Read-only: approved by this reviewer, or sent back and waiting on the writer. */
      var ro = it.approvedByMe && !(it.view === 'sentback')
        ? '<div class="wk-ro" id="wkRo"><b>Approved ' + esc(dayOf(it.approvedByMe.at)) + ' · Version ' + it.approvedByMe.n + ' is with the student</b></div>'
        : '<div class="wk-ro" id="wkRo"><b>Sent back ' + esc(dayOf(it.sentBack && it.sentBack.at)) + '</b><div class="wk-box" style="margin:8px 0 6px">' + esc(it.sentBack ? it.sentBack.note : '') + '</div>It comes back to this list when ' + esc(it.writer ? it.writer.name : 'the writer') + ' sends a new version.</div>';
      return head(it, '<span class="wk-st c-' + COL[it.status] + '">' + esc(it.statusLabel) + '</span>', '')
        + '<div class="wk-pb"><div class="wk-doc">' + ro + (lt ? docBody(it, lt) : '') + '</div><div class="wk-side">' + reviewSide(it) + '</div></div>';
    }
    var sw = it.text && it.text.paras && it.text.paras.some(function (p) { return p.changed; }) && lt && lt.n > 1
      ? '<label class="wk-sw"><input type="checkbox" id="wkDiff"' + (SHOWDIFF ? ' checked' : '') + '> Show what changed since version ' + (lt.n - 1) + '</label>' : '';
    var docHead = lt ? '<div class="wk-dh"><b>Version ' + lt.n + '</b><span>' + esc(lt.file) + '</span><span class="sp"></span>' + sw + '<a class="wk-btn" href="' + esc(lt.url) + '" data-wka="file">Download</a></div>' : '';
    return head(it, '', nav)
      + '<div class="wk-pb"><div class="wk-doc">' + docHead + (lt ? docBody(it, lt) : '<div class="wk-nodoc">No version uploaded.</div>') + '</div><div class="wk-side">' + reviewSide(it) + '</div></div>'
      + '<div class="wk-pf"><p>Approving sends version ' + (lt ? lt.n : '') + ' to the student' + (it.type === 'lor' ? ' (then to the recommender to sign)' : '') + ', and records you as the approver. Sending back returns it to ' + esc(it.writer ? it.writer.name : 'the writer') + ' with your note. Keys: A approve, B send back, ← →.</p>'
      + '<span class="bt"><button type="button" class="wk-btn" data-wka="sendback" data-id="' + esc(it.id) + '">Send back…</button><button type="button" class="wk-btn ok" data-wka="approve" data-id="' + esc(it.id) + '">✓ Approve and send to the student</button></span></div>';
  }
  function reviewSide(it) {
    var since = [];
    if (it.sentBack && it.reReview) since.push('<div class="wk-box"><small>Your last note · ' + esc(dayOf(it.sentBack.at)) + '</small>' + esc(it.sentBack.note) + '</div>');
    else (it.comments || []).filter(function (c) { return c.kind === 'sendback'; }).slice(0, 1).forEach(function (c) { since.push('<div class="wk-box"><small>' + esc(c.by) + ' sent it back · ' + esc(dayOf(c.at)) + '</small>' + esc(c.body) + '</div>'); });
    if (it.studentAsked) since.push('<div class="wk-box stu"><small>The student asked · ' + esc(dayOf(it.studentAsked.at)) + '</small>' + esc(it.studentAsked.note) + '</div>');
    (it.comments || []).filter(function (c) { return c.kind !== 'sendback' && it.writer && Number(c.byId) === Number(it.writer.id); }).slice(0, 2).forEach(function (c) { since.push('<div class="wk-box plain"><small>' + esc(c.by) + ' says · ' + esc(dayOf(c.at)) + '</small>' + esc(c.body) + '</div>'); });
    return '<div class="wk-sec" id="wkChecks"><h4>Checks</h4>' + checksHtml(it) + '</div>'
      + '<div class="wk-sec"><h4>What the university asks</h4>' + briefHtml(it) + '</div>'
      + (since.length ? '<div class="wk-sec"><h4>Since the last version</h4>' + since.join('') + '</div>' : '')
      + '<div class="wk-sec"><h4>Student</h4><div class="wk-kv"><span>Name</span><b>' + esc(it.student.name) + '</b><span>ID</span><b>' + esc(it.student.code) + '</b><span>Counsellor</span><b>' + esc(it.counsellor ? it.counsellor.name : 'none') + '</b>'
      + '<span>Due</span><b>' + esc(it.due && it.due.date ? dayOf(it.due.date) : 'No date') + '</b><span>Deadline</span><b>' + esc(it.due && it.due.deadline ? dayOf(it.due.deadline) : '—') + '</b></div>'
      + (it.canSeeFile ? '<p style="margin-top:10px"><a class="wk-btn" href="counsellor.html?student=' + esc(it.student.id) + '&tab=file&go=letters">Open the student’s file</a></p>' : '') + '</div>';
  }

  /* ----------------------------------------------------- loading, panes */
  function paint() { if (VIEW === 'reviews') paintReviews(); else paintWriting(); }
  function load() {
    return api('GET', VIEW === 'reviews' ? '/api/staff/reviews' : '/api/staff/my-writing').then(function (d) { DATA = d; paint(); counts(); return d; })
      .catch(function (e) { document.getElementById('wkApp').innerHTML = '<div class="wk-empty"><b>Could not load.</b>' + esc(e.message) + '</div>'; });
  }
  function reload(keep) { return load().then(function () { if (keep) { if (itemOf(keep) || VIEW === 'writing') openPane(keep); else closePane(); } }); }
  var lastFocus = null;
  function openPane(id) {
    if (!OPEN) lastFocus = document.activeElement;
    OPEN = id;
    return api('GET', '/api/staff/items/' + id).then(function (d) {
      if (String(OPEN) !== String(id)) return;
      ITEM = d.item;
      var base = itemOf(id); if (base) { ITEM.view = base.view; ITEM.approvedByMe = base.approvedByMe; ITEM.warnings = base.warnings; }
      var p = document.getElementById('wkPane'), fresh = !p;
      if (!p) {
        var sc = document.createElement('div'); sc.className = 'wk-scrim'; sc.id = 'wkScrim'; sc.setAttribute('data-wka', 'close');
        p = document.createElement('aside'); p.className = 'wk-pane'; p.id = 'wkPane'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-modal', 'true'); p.setAttribute('aria-labelledby', 'wkPaneH');
        document.body.appendChild(sc); document.body.appendChild(p);
      }
      p.innerHTML = VIEW === 'reviews' ? paneReview(ITEM) : paneWriting(ITEM);
      /* Focus on the heading, so A, B and the arrows work at once (and not
         inside a PDF viewer, which keeps the keys to itself). */
      var h = p.querySelector('#wkPaneH');
      if (h && (fresh || !p.contains(document.activeElement) || document.activeElement === document.body)) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
      else if (h) h.setAttribute('tabindex', '-1');
      /* A PDF viewer takes the focus when it loads; give it back, so the
         keys still work, unless somebody clicked into the document. */
      var fr = p.querySelector('iframe.wk-frame');
      if (fr && h) {
        var t0 = Date.now();
        var back = function () { if (Date.now() - t0 < 4000 && document.activeElement === fr && document.getElementById('wkPane') === p) h.focus({ preventScroll: true }); };
        fr.addEventListener('load', function () { t0 = Date.now(); [30, 250, 800, 1600].forEach(function (ms) { setTimeout(back, ms); }); });
      }
      try { history.replaceState(null, '', location.pathname + '?v=' + VIEW + '&item=' + id); } catch (e) { /* fine */ }
    }).catch(function (e) { toast(e.message, null, true); closePane(); });
  }
  function closePane() {
    OPEN = null; ITEM = null;
    ['wkPane', 'wkScrim'].forEach(function (k) { var e = document.getElementById(k); if (e) e.remove(); });
    try { history.replaceState(null, '', location.pathname + '?v=' + VIEW); } catch (e) { /* fine */ }
    if (lastFocus && document.body.contains(lastFocus)) { try { lastFocus.focus({ preventScroll: true }); } catch (e) { /* gone */ } }
    lastFocus = null;
  }

  /* ----------------------------------------------------------- actions */
  function afterReview(prevQueue, id, msg, undo) {
    /* The next item in the queue opens by itself; none left, the pane closes. */
    var i = prevQueue.findIndex(function (x) { return String(x.id) === String(id); });
    return load().then(function () {
      var q = queue();
      var next = q.find(function (x, k) { return k >= i && String(x.id) !== String(id); }) || q.find(function (x) { return String(x.id) !== String(id); });
      if (next) openPane(next.id); else closePane();
      toast(msg, undo);
    });
  }
  function approve(it) {
    var before = queue();
    act(function () { return api('POST', '/api/staff/items/' + it.id + '/approve', { version: it.latest && it.latest.n }); })
      .then(function (d) { return afterReview(before, it.id, d.message || 'Approved', d.undo ? undoer(it.id, d.undo) : null); })
      .catch(function (e) {
        if (e.message === 'busy') return;
        toast(e.message, null, true);
        if (e.status === 409) reload(it.id);
      });
  }
  var CHIPS = ['Too long for the limit', 'Generic · not about this programme', 'Facts do not match the profile', 'Wrong university named', 'Grammar and tone'];
  function sendBack(it) {
    var w = document.createElement('div'); w.className = 'wk-dlgw'; w.id = 'wkDlg';
    w.innerHTML = '<div class="wk-dlg" role="dialog" aria-modal="true" aria-labelledby="wkDlgH"><h3 id="wkDlgH">Send back to ' + esc(it.writer ? it.writer.name : 'the writer') + '</h3>'
      + '<p>What needs changing in version ' + esc(it.latest ? it.latest.n : '') + '. A quick reason starts the note; say more.</p>'
      + '<div class="wk-chips">' + CHIPS.map(function (c) { return '<button type="button" data-chip="' + esc(c) + '">' + esc(c) + '</button>'; }).join('') + '</div>'
      + '<label class="sf-sr" for="wkNote">What needs changing</label><textarea id="wkNote" maxlength="800" rows="4"></textarea><div class="wk-cnt" id="wkNoteN">0 / 800</div>'
      + '<p class="err" id="wkDlgErr" hidden></p><div class="ft"><button type="button" class="wk-btn" data-dlg="cancel">Cancel</button><button type="button" class="wk-btn pri" data-dlg="ok">Send back</button></div></div>';
    document.body.appendChild(w);
    var ta = w.querySelector('#wkNote'), n = w.querySelector('#wkNoteN'), err = w.querySelector('#wkDlgErr');
    var close = function () { w.remove(); var p = document.getElementById('wkPane'); if (p) { var b = p.querySelector('[data-wka="sendback"]'); if (b) b.focus(); } };
    ta.addEventListener('input', function () { n.textContent = ta.value.length + ' / 800'; });
    w.addEventListener('keydown', function (e) { e.stopPropagation(); if (e.key === 'Escape') close(); });
    w.addEventListener('click', function (e) {
      if (e.target === w || e.target.closest('[data-dlg="cancel"]')) return close();
      var c = e.target.closest('[data-chip]');
      if (c) { if (ta.value.indexOf(c.dataset.chip) < 0) ta.value = (ta.value ? ta.value.replace(/\s*$/, '\n') : '') + c.dataset.chip + ': '; ta.focus(); n.textContent = ta.value.length + ' / 800'; return; }
      if (e.target.closest('[data-dlg="ok"]')) {
        var note = ta.value.trim();
        if (!note || CHIPS.some(function (c2) { return note.replace(/[\s.:;,—-]+$/, '') === c2; })) { err.textContent = 'Say what needs changing'; err.hidden = false; ta.focus(); return; }
        var before = queue();
        act(function () { return api('POST', '/api/staff/items/' + it.id + '/send-back', { note: note, version: it.latest && it.latest.n }); })
          .then(function (d) { close(); return afterReview(before, it.id, d.message || 'Sent back', d.undo ? undoer(it.id, d.undo) : null); })
          .catch(function (e2) { if (e2.message === 'busy') return; err.textContent = e2.message; err.hidden = false; if (e2.status === 409) { close(); reload(it.id); } });
      }
    });
    ta.focus();
  }
  var picker = null;
  function pick(it) {
    if (!picker) {
      picker = document.createElement('input'); picker.type = 'file'; picker.id = 'wkPick'; picker.style.display = 'none';
      picker.accept = '.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      document.body.appendChild(picker);
      picker.addEventListener('change', function () { var f = picker.files && picker.files[0], id = picker.dataset.id; picker.value = ''; if (f) upload(id, f); });
    }
    picker.dataset.id = it.id; picker.click();
  }
  function upload(id, f) {
    var ext = String(f.name).toLowerCase().split('.').pop();
    if (['pdf', 'doc', 'docx'].indexOf(ext) < 0) { toast('Upload a PDF or Word file', null, true); return; }
    if (f.size > 10 * 1024 * 1024) { toast('The file is over 10 MB', null, true); return; }
    var it = (ITEM && String(ITEM.id) === String(id)) ? ITEM : itemOf(id);
    var fd = new FormData(); if (it) fd.append('rev', String(it.rev)); fd.append('file', f, f.name);
    toast('Uploading ' + f.name + '…');
    act(function () {
      return fetch('/api/staff/items/' + id + '/versions', { method: 'POST', credentials: 'same-origin', body: fd }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || 'That did not upload.'); e.status = r.status; throw e; } return d; });
      });
    }).then(function (d) { return reload(OPEN).then(function () { toast(d.message, d.undo ? undoer(id, d.undo) : null); }); })
      .catch(function (e) { if (e.message !== 'busy') { toast(e.message, null, true); if (e.status === 409) reload(OPEN); } });
  }
  function sendForReview(it) {
    act(function () { return api('POST', '/api/staff/items/' + it.id + '/move', { to: 'review', rev: it.rev }); })
      .then(function (d) { return reload(OPEN).then(function () { toast(d.message, d.undo ? undoer(it.id, d.undo) : null); }); })
      .catch(function (e) { if (e.message !== 'busy') { toast(e.message, null, true); if (e.status === 409) reload(OPEN); } });
  }

  /* ------------------------------------------------------------ events */
  function bind() {
    document.addEventListener('click', function (e) {
      var v = e.target.closest('[data-wkv]');
      if (v) { TAB = v.dataset.wkv; paint(); return; }
      var a = e.target.closest('[data-wka]');
      if (a) {
        var k = a.dataset.wka;
        if (k === 'file') return;
        e.preventDefault();
        var it = ITEM && (!a.dataset.id || String(a.dataset.id) === String(ITEM.id)) ? ITEM : itemOf(a.dataset.id);
        if (k === 'close') return closePane();
        if (k === 'open') return openPane(a.dataset.id);
        if (k === 'upload' && it) return pick(it);
        if (k === 'send' && it) return sendForReview(it);
        if (k === 'approve' && it) return approve(it);
        if (k === 'sendback' && it) return sendBack(it);
        if ((k === 'prev' || k === 'next') && ITEM) return step(k === 'next' ? 1 : -1);
        return;
      }
      var tr = e.target.closest('#wkTable tr[data-wk]');
      if (tr && !e.target.closest('a,button')) openPane(tr.dataset.wk);
    });
    document.addEventListener('change', function (e) {
      if (e.target && e.target.id === 'wkDiff') {
        SHOWDIFF = e.target.checked;
        var pp = document.getElementById('wkPaper'); if (pp) pp.classList.toggle('nodiff', !SHOWDIFF);
        /* The keys keep working: focus goes back to the pane. */
        var h = document.getElementById('wkPaneH'); if (h) h.focus({ preventScroll: true });
      }
    });
    document.addEventListener('keydown', function (e) {
      if (document.getElementById('wkDlg')) return;
      if (e.key === 'Escape' && OPEN) { closePane(); return; }
      if (e.key === 'Enter' && e.target.matches && e.target.matches('#wkTable tr[data-wk]')) { e.preventDefault(); openPane(e.target.dataset.wk); return; }
      if (VIEW !== 'reviews' || !ITEM || !document.getElementById('wkPane')) return;
      var tg = e.target && e.target.tagName;
      if (tg === 'TEXTAREA' || (tg === 'INPUT' && e.target.type !== 'checkbox') || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.key === 'a' || e.key === 'A') && ITEM.status === 'review') { e.preventDefault(); approve(ITEM); }
      else if ((e.key === 'b' || e.key === 'B') && ITEM.status === 'review') { e.preventDefault(); sendBack(ITEM); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    });
  }
  function step(d) {
    var q = queue(), i = q.findIndex(function (x) { return String(x.id) === String(ITEM.id); });
    var n = q[i + d];
    if (i >= 0 && n) openPane(n.id);
  }

  function mount(me, view) {
    css(); bind();
    ME = me; VIEW = view === 'reviews' ? 'reviews' : 'writing';
    var want = new URLSearchParams(location.search).get('item');
    load().then(function () { if (want) openPane(want); });
  }
  window.GlvWork = { mount: mount, reload: reload };
})();
