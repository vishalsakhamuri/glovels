/*
 * Patch 356: LETTERS & CV on the student file.
 *
 * The SOPs, motivation letters, LORs and the Academic CV Glovels writes for a
 * student: one row per item, who writes it and who reviews it, where it
 * stands and what is next, its file and its due date. A row opens a panel
 * with its life, its next step, its versions and history and its comments.
 *
 * Every rule is the server's (server/letters.js): a choice it refuses comes
 * back as the sentence to show, and nothing changes. Every change comes with
 * Undo for six seconds.
 *
 *   GlvLetters.section(r)   the section's markup, drawn with the file
 *   GlvLetters.mount(r, o)  after the file is drawn; o.refresh() redraws the
 *                           whole file (used when Documents changed)
 */
(function () {
  'use strict';
  var R = null, LX = null, O = {}, STAFF = [], OPEN = null, BUSY = false, MENU = null;

  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var dayOf = function (iso) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? Number(m[3]) + ' ' + MON[Number(m[2]) - 1] : ''; };
  var initials = function (n) { return String(n || '').trim().split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0).toUpperCase(); }).join('') || '?'; };
  var STATUSES = [['tostart', 'To start', 'Writer'], ['drafting', 'Drafting', 'Writer'], ['review', 'In review', 'Reviewer'], ['student', 'With student', 'Student'],
    ['revising', 'Revising', 'Writer'], ['recommender', 'With recommender', 'Recommender'], ['final', 'Final', 'Done']];
  var COLOUR = { tostart: 'us', drafting: 'us', review: 'rev', student: 'stu', revising: 'us', recommender: 'rev', final: 'done' };
  var TYPES = [['sop', 'SOP', 'Statement of purpose'], ['ml', 'ML', 'Motivation letter'], ['lor', 'LOR', 'Letter of recommendation'], ['cv', 'CV', 'Academic CV']];
  var VIA = [['conversation', 'Conversation'], ['whatsapp', 'WhatsApp'], ['phone', 'Phone'], ['meeting', 'Meeting'], ['partner', 'Partner agency']];

  /* ----------------------------------------------------------- the look */
  function css() {
    if (document.getElementById('lxCss')) return;
    var s = document.createElement('style'); s.id = 'lxCss';
    s.textContent = ''
      + '.lx-new{font:700 9.5px/1.4 Inter,var(--sans,inherit);letter-spacing:.5px;background:#14213d;color:#f0c862;border-radius:5px;padding:2px 6px;align-self:center}'
      + '.lx-prog{display:inline-flex;align-items:center;gap:8px;font:500 12.5px/1.3 var(--sans,inherit);color:#667089}'
      + '.lx-prog i{display:inline-block;width:110px;height:6px;border-radius:3px;background:#e3e7ee;overflow:hidden}.lx-prog i b{display:block;height:100%;background:#16794f}'
      + '#sfs-letters>.lx-scroll{margin-left:0;margin-right:0;overflow-x:auto}'
      + '.lx-t{width:100%;border-collapse:collapse;table-layout:fixed;min-width:720px}'
      + '.lx-t th{text-align:left;font:700 10.5px/1.3 Inter,var(--sans,inherit);letter-spacing:.6px;text-transform:uppercase;color:#667089;padding:10px 8px;border-bottom:1px solid #e5e7ee;background:linear-gradient(#fbfcfd,#f5f7fa);white-space:nowrap}'
      + '.lx-t th:first-child,.lx-t td:first-child{padding-left:22px}.lx-t th:last-child,.lx-t td:last-child{padding-right:18px}'
      + '.lx-t td{padding:10px 8px;border-bottom:1px solid #eef0f4;vertical-align:middle;font:400 13.2px/1.35 var(--sans,inherit);color:#14213d;overflow:hidden}'
      + '.lx-t tbody tr{cursor:pointer;transition:background .12s}.lx-t tbody tr:hover{background:#f7f9fe}.lx-t tbody tr:hover td:first-child{box-shadow:inset 3px 0 0 #e3b23c}'
      + '.lx-t tbody tr.open{background:#eef3fc}.lx-t tbody tr.open td:first-child{box-shadow:inset 3px 0 0 #14213d}'
      + '.lx-t tbody tr:focus-visible{outline:2px solid #2563c9;outline-offset:-2px}'
      + '.lx-nm{font:700 13.8px/1.3 Inter,var(--sans,inherit);display:flex;gap:8px;align-items:flex-start}.lx-nm span{overflow-wrap:break-word;min-width:0}'
      + '.lx-ty{display:inline-block;font:800 10.5px/1.4 Inter,var(--sans,inherit);letter-spacing:.4px;border:1px solid #cfd5e1;border-radius:5px;padding:0 6px;color:#3a4560;background:#f6f7fa;flex:none;margin-top:1px}'
      + '.lx-sub{font-size:12px;color:#667089;margin-top:3px}.lx-sub .ap{color:#16794f;font-weight:600}'
      + '.lx-uni b{display:block;font-weight:600;font-size:13.2px;overflow-wrap:anywhere}.lx-uni b em{font:600 12px Inter,var(--sans,inherit);color:#667089;font-style:normal}.lx-uni span{display:block;font-size:12px;color:#667089;margin-top:2px}'
      + '.lx-wr{display:flex;align-items:center;gap:7px;border:1px solid #e5e7ee;border-radius:10px;padding:3px 3px 3px 4px;background:#fff}'
      + '.lx-av{flex:none;width:24px;height:24px;border-radius:50%;background:#e6e9f0;color:#3a4560;display:grid;place-items:center;font:700 10px Inter,var(--sans,inherit);font-style:normal}'
      + '.lx-wr select{border:0;appearance:none;-webkit-appearance:none;font:inherit;font-size:13px;color:#14213d;width:100%;min-width:0;padding:4px 18px 4px 0;background:transparent url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'10\' height=\'6\'%3E%3Cpath d=\'M1 1l4 4 4-4\' fill=\'none\' stroke=\'%23667089\' stroke-width=\'1.5\'/%3E%3C/svg%3E") no-repeat right 5px center;outline:0;cursor:pointer}'
      + '.lx-wr.none{border-style:dashed;border-color:#e3c38d;background:#fffaf0}.lx-wr.none .lx-av{background:#f6e3c2;color:#a86512}.lx-wr.none select{color:#a86512;font-weight:600}'
      + '.lx-rv{display:flex;align-items:center;gap:5px;margin-top:5px;padding-left:5px;font-size:12px;color:#667089}.lx-rv span{flex:none}'
      + '.lx-rv select{border:0;appearance:none;-webkit-appearance:none;font:inherit;font-size:12px;font-weight:600;color:#3a4560;min-width:0;flex:1;padding:2px 16px 2px 2px;border-radius:6px;cursor:pointer;outline:0;background:transparent url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'10\' height=\'6\'%3E%3Cpath d=\'M1 1l4 4 4-4\' fill=\'none\' stroke=\'%23667089\' stroke-width=\'1.5\'/%3E%3C/svg%3E") no-repeat right 4px center}'
      + '.lx-rv select:hover{background-color:#f1f3f7}.lx-rv.none select{color:#a86512}'
      + '.lx-rv.ro b{font-weight:600;color:#3a4560;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
      + '.lx-co{display:flex;align-items:center;gap:8px;font-size:13px}.lx-co span{overflow:hidden;text-overflow:ellipsis}'
      + '.lx-st{white-space:nowrap;display:inline-flex;align-items:center;gap:6px;border:0;border-radius:20px;padding:4px 10px 4px 9px;font:600 12.4px/1.3 var(--sans,inherit);max-width:100%;overflow:hidden;cursor:pointer}'
      + '.lx-st:before{content:"";flex:none;width:6px;height:6px;border-radius:50%;background:currentColor}'
      + '.lx-st.dd:after{content:"";flex:none;width:5px;height:5px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg) translateY(-2px);opacity:.5}'
      + '.lx-st.ro{cursor:default}'
      + '.lx-c-us{background:#fdf3e2;color:#a86512}.lx-c-stu{background:#eaf1fc;color:#2563c9}.lx-c-rev{background:#efedfb;color:#5b4bc4}.lx-c-done{background:#e6f4ec;color:#16794f}'
      + '.lx-t-us{color:#a86512}.lx-t-stu{color:#2563c9}.lx-t-rev{color:#5b4bc4}.lx-t-done{color:#16794f}'
      + '.lx-nx{font-size:12.4px;color:#3a4560;margin-top:5px;padding-left:2px}.lx-nx b{font-size:11.6px;font-weight:700}'
      + '.lx-fl a{display:inline-flex;align-items:center;gap:5px;font-size:12.6px;font-weight:600;color:#2563c9;text-decoration:none;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.lx-fl a:hover{text-decoration:underline}'
      + '.lx-fl .none{font-size:12.4px;color:#9aa1b2}'
      + '.lx-up{display:inline-flex;align-items:center;gap:5px;margin-top:6px;border:1px solid #cfd8e5;background:#fff;border-radius:9px;padding:4px 8px;font:700 12px/1.3 var(--sans,inherit);color:#13203a;cursor:pointer;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}.lx-up svg{flex:none}'
      + '.lx-up.pri{background:linear-gradient(180deg,#1c2c52,#14213d);border-color:#14213d;color:#fff}'
      + '.lx-due b{display:block;font-weight:600;font-size:13px}.lx-due b em{font-style:normal;display:block;white-space:nowrap}.lx-due span{font-size:11.6px;color:#667089;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
      + '.lx-due.late b{color:#b93a2a}.lx-due.soon b{color:#a86512}.lx-due.done b{color:#16794f}'
      + '.lx-t tbody tr.lx-miss{cursor:default}.lx-t tbody tr.lx-miss td{background:#fffbfa}.lx-t tbody tr.lx-miss:hover td:first-child{box-shadow:none}'
      + '.lx-miss .lx-ty{border-style:dashed;border-color:#e0a59c;color:#b93a2a;background:#fff}.lx-miss .lx-nm{color:#b93a2a}'
      + '.lx-foot{margin-top:0;padding:10px 22px 0;font-size:12.4px;color:#667089;line-height:1.55;border-top:1px solid #eef0f4}#sfs-letters>.lx-foot{margin-left:0;margin-right:0}'
      + '.lx-empty{display:flex;flex-wrap:wrap;gap:14px;align-items:center;padding:6px 0 2px}.lx-empty b{display:block;font-size:14px;color:#14213d}.lx-empty p{margin:3px 0 0;font-size:13px;color:#667089;max-width:560px;line-height:1.55}.lx-empty .bt{display:flex;gap:8px;margin-left:auto}'
      /* the status menu */
      + '.lx-menu{position:fixed;z-index:1200;background:#fff;border:1px solid #e5e7ee;border-radius:14px;box-shadow:0 20px 44px -12px rgba(20,33,61,.3);padding:6px;min-width:250px}'
      + '.lx-menu h6{margin:5px 8px;font:700 10.5px Inter,var(--sans,inherit);letter-spacing:.7px;text-transform:uppercase;color:#667089}'
      + '.lx-menu button{display:flex;gap:9px;align-items:center;width:100%;text-align:left;border:0;background:none;border-radius:8px;padding:7px 9px;font:500 13px/1.3 var(--sans,inherit);color:#14213d;cursor:pointer}'
      + '.lx-menu button:hover,.lx-menu button:focus{background:#f4f6fa;outline:0}.lx-menu button.cur{font-weight:700;background:#f4f6fa}'
      + '.lx-menu .d{width:7px;height:7px;border-radius:50%;flex:none;background:currentColor}.lx-menu small{margin-left:auto;color:#9aa1b2;font-size:11px;padding-left:14px;white-space:nowrap}'
      /* the panel */
      + '.lx-scrim{position:fixed;inset:0;background:rgba(15,23,42,.28);z-index:1090}'
      + '.lx-panel{position:fixed;top:0;right:0;bottom:0;width:min(470px,100vw);background:#fff;z-index:1100;display:flex;flex-direction:column;border-radius:18px 0 0 18px;overflow:hidden;box-shadow:-24px 0 60px -20px rgba(20,33,61,.35);font-family:var(--sans,inherit)}'
      + '.lx-ph{background:radial-gradient(420px 180px at 92% -30%,rgba(227,178,60,.28),transparent 62%),linear-gradient(135deg,#1c2d55,#14213d);color:#fff;padding:18px 22px 16px}'
      + '.lx-ph h3{color:#fff;font:800 19px/1.25 Inter,var(--sans,inherit);margin:0;padding-right:44px;overflow-wrap:anywhere}.lx-ph p{color:#b9c2d6;font-size:12.6px;margin:4px 0 0}'
      + '.lx-ph .x{float:right;border:0;background:rgba(255,255,255,.12);color:#fff;border-radius:10px;width:32px;height:32px;font-size:15px;cursor:pointer}.lx-ph .x:hover{background:rgba(255,255,255,.22)}'
      + '.lx-pb{flex:1;overflow:auto;padding:4px 22px 22px}'
      + '.lx-sec{padding:14px 0;border-bottom:1px solid #eef0f4}.lx-sec:last-child{border:0}'
      + '.lx-sec h4{font:700 11px Inter,var(--sans,inherit);letter-spacing:.7px;text-transform:uppercase;color:#667089;margin:0 0 9px;display:flex;align-items:center;gap:8px}'
      + '.lx-sec h4:before{content:"";width:3px;height:12px;border-radius:2px;background:#e3b23c}'
      + '.lx-life{display:flex;gap:3px;margin:2px 0 12px}.lx-life div{flex:1;text-align:center;font-size:10.5px;color:#9aa1b2;font-weight:600;line-height:1.25}'
      + '.lx-life div:before{content:"";display:block;height:5px;border-radius:3px;background:#e7eaf0;margin-bottom:5px}.lx-life div.d:before{background:#9aa6c0}.lx-life div.c:before{background:#e3b23c}.lx-life div.c{color:#14213d}'
      + '.lx-kv{display:grid;grid-template-columns:92px 1fr;gap:9px 10px;align-items:center;font-size:13.4px}.lx-kv>label,.lx-kv>span.k{color:#667089;font-size:12.4px}'
      + '.lx-how{font-size:12px;color:#667089;margin-top:3px}'
      + '.lx-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}.lx-acts .why{font-size:12px;color:#667089;flex-basis:100%;margin-top:-2px;line-height:1.5}'
      + '.lx-inp{border:1px solid #e5e7ee;border-radius:9px;padding:6px 9px;font:inherit;font-size:13.4px;color:#14213d;background:#fff;max-width:100%}'
      + '.lx-sel{display:flex;align-items:center;gap:8px;border:1px solid #e5e7ee;border-radius:11px;padding:4px 6px}.lx-sel select{flex:1;border:0;font:inherit;font-size:13.4px;color:#14213d;background:transparent;padding:4px 2px;outline:0;min-width:0}'
      + '.lx-ul{list-style:none;margin:0;padding:0;font-size:13.4px}.lx-ul li{display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px solid #eef0f4}.lx-ul li:last-child{border:0}.lx-ul li b{font-weight:600;display:block}.lx-ul li small{color:#667089;font-size:12px}.lx-ul li>span{color:#667089;font-size:12.4px;white-space:nowrap}'
      + '.lx-tl{list-style:none;margin:0 0 8px;padding:0}.lx-tl li{position:relative;padding:0 0 12px 18px;font-size:13px;color:#3a4560;overflow-wrap:anywhere}'
      + '.lx-tl li:before{content:"";position:absolute;left:2px;top:6px;width:7px;height:7px;border-radius:50%;background:#c9cfdb}'
      + '.lx-tl li:not(:last-child):after{content:"";position:absolute;left:5px;top:15px;bottom:0;width:1px;background:#e5e7ee}.lx-tl li.ver:before{background:#e3b23c}.lx-tl li.ok:before{background:#16794f}'
      + '.lx-tl small{display:block;color:#667089;font-size:11.5px}.lx-tl q{display:block;margin-top:3px;padding:5px 8px;border-left:3px solid #e5e7ee;background:#fafbfc;color:#3a4560;font-style:normal;quotes:none}'
      + '.lx-cl{list-style:none;margin:0;padding:0}.lx-cl li{padding:9px 0;border-bottom:1px solid #eef0f4;font-size:13.4px;overflow-wrap:anywhere;white-space:pre-wrap}.lx-cl li:last-child{border:0}'
      + '.lx-cl .h{font-size:12px;color:#667089;display:flex;gap:8px;white-space:normal}.lx-cl .h b{color:#3a4560}'
      + '.lx-cbox textarea,.lx-dlg textarea{width:100%;box-sizing:border-box;border:1px solid #e5e7ee;border-radius:11px;padding:8px 10px;min-height:64px;resize:vertical;font:inherit;font-size:13.4px;margin-top:8px}'
      + '.lx-cbox div{display:flex;justify-content:flex-end;gap:8px;align-items:center;margin-top:6px}'
      /* dialogs */
      + '.lx-dlgw{position:fixed;inset:0;z-index:1300;background:rgba(15,23,42,.42);display:grid;place-items:center;padding:16px}'
      + '.lx-dlg{background:#fff;border-radius:18px;box-shadow:0 30px 80px -20px rgba(20,33,61,.5);width:min(520px,100%);max-height:92vh;overflow:auto;padding:20px 22px;font-family:var(--sans,inherit);color:#14213d}'
      + '.lx-dlg h3{margin:0;font:800 18px/1.3 Inter,var(--sans,inherit)}.lx-dlg>p{margin:4px 0 0;font-size:13px;color:#667089}'
      + '.lx-dlg .f{margin-top:14px}.lx-dlg .f>label,.lx-dlg .f>.l{display:block;font:600 12.8px/1.3 var(--sans,inherit);margin-bottom:6px}.lx-dlg .f>label small,.lx-dlg .f>.l small{font-weight:400;color:#667089;margin-left:6px}'
      + '.lx-dlg select,.lx-dlg input[type=text],.lx-dlg input[type=date]{width:100%;box-sizing:border-box;border:1px solid #d8dde4;border-radius:10px;padding:9px 11px;font:inherit;font-size:13.6px;background:#fff;color:#14213d}'
      + '.lx-dlg .ck{display:grid;gap:6px}.lx-dlg .ck label{display:flex;gap:8px;align-items:center;font-size:13px}.lx-dlg .ck small{color:#667089}'
      + '.lx-dlg .err{margin-top:12px;padding:8px 11px;border-radius:9px;background:#fbecea;color:#b93a2a;font-size:12.8px;font-weight:600}'
      + '.lx-dlg .ft{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}'
      + '.lx-chips{display:flex;flex-wrap:wrap;gap:6px}.lx-chips button{border:1px solid #d8dde4;background:#fff;border-radius:999px;padding:5px 10px;font:600 12px/1.2 var(--sans,inherit);color:#3a4560;cursor:pointer}.lx-chips button:hover{background:#f4f6fa}'
      + '.lx-cnt{font-size:11.5px;color:#9aa1b2;text-align:right;margin-top:3px}'
      /* toast */
      + '.lx-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:1400;display:flex;align-items:center;gap:10px;background:#14213d;color:#fff;border-radius:12px;padding:11px 16px;font:600 13px/1.4 var(--sans,inherit);box-shadow:0 18px 40px -12px rgba(20,33,61,.55);max-width:min(640px,92vw)}'
      + '.lx-toast.bad{background:#8f2a1d}.lx-toast button{border:0;background:rgba(255,255,255,.16);color:#fff;border-radius:7px;padding:4px 10px;font:700 12.4px/1.2 var(--sans,inherit);cursor:pointer;flex:none}'
      /* Documents rows being prepared (section 6) */
      + '.sfp.prep{background:#fdf3e2;color:#a86512}.sfp.prep i{background:#a86512}'
      + '.lx-dl{font-size:13px;color:#a86512;font-weight:600;text-decoration:none;cursor:pointer;background:none;border:0;padding:0;text-align:left}.lx-dl:hover{text-decoration:underline}'
      + '@media (max-width:1099px){.lx-foot{padding-left:14px;padding-right:14px}.lx-t th:first-child,.lx-t td:first-child{padding-left:14px}}';
    document.head.appendChild(s);
  }

  /* ----------------------------------------------------------- helpers */
  function api(method, url, body) {
    var opts = { method: method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e = new Error(d.error || 'That did not go through.'); e.status = r.status; e.body = d; throw e; }
        return d;
      });
    });
  }
  var toastT = 0;
  function toast(msg, undo, bad) {
    var old = document.getElementById('lxToast'); if (old) old.remove();
    clearTimeout(toastT);
    var t = document.createElement('div'); t.className = 'lx-toast' + (bad ? ' bad' : ''); t.id = 'lxToast'; t.setAttribute('role', 'status');
    t.innerHTML = '<span>' + esc(msg) + '</span>' + (undo ? '<button type="button" id="lxUndo">Undo</button>' : '');
    document.body.appendChild(t);
    if (undo) t.querySelector('button').onclick = function () { t.remove(); undo(); };
    toastT = setTimeout(function () { t.remove(); }, undo ? 6000 : 4200);
  }
  var itemOf = function (id) { return ((LX && LX.items) || []).find(function (x) { return String(x.id) === String(id); }); };
  var nameOf = function (id) { var p = STAFF.find(function (x) { return String(x.id) === String(id); }); return p ? p.name : ''; };
  var firstName = function (s) { return String(s || '').split(' ')[0]; };
  function staffOptions(sel, leaveOut, withNone, noneLabel, plain) {
    var out = withNone ? '<option value="0"' + (!sel ? ' selected' : '') + '>' + esc(noneLabel || 'Unassigned') + '</option>' : '';
    var list = STAFF.slice();
    if (sel && !list.some(function (p) { return String(p.id) === String(sel); })) list.push({ id: sel, name: nameOf(sel) || 'Former staff' });
    list.forEach(function (p) {
      if (leaveOut && String(p.id) === String(leaveOut)) return;
      var tag = plain ? '' : LX.counsellor && String(LX.counsellor.id) === String(p.id) ? ' · counsellor' : LX.defaultReviewer && String(LX.defaultReviewer.id) === String(p.id) ? ' · default reviewer' : '';
      out += '<option value="' + esc(p.id) + '"' + (String(p.id) === String(sel) ? ' selected' : '') + '>' + esc(p.name + tag) + '</option>';
    });
    return out;
  }
  function uniLine(unis) {
    if (!unis || !unis.length) return '<b>General</b><span>No university yet</span>';
    var u = unis[0];
    return '<b>' + esc(u.university) + (unis.length > 1 ? ' <em>+' + (unis.length - 1) + '</em>' : '') + '</b>'
      + '<span>' + esc(unis.length > 1 ? unis.slice(1).map(function (x) { return x.university; }).join(', ') : (u.program || '')) + '</span>';
  }
  function dueCell(it) {
    var d = it.due || {};
    if (it.status === 'final') return '<div class="lx-due done"><b>Final</b>' + (d.deadline ? '<span>deadline ' + esc(dayOf(d.deadline)) + '</span>' : '') + '</div>';
    if (!d.date) return '<div class="lx-due"><b>No date yet</b><span>' + (d.deadline ? '' : 'No university yet') + '</span></div>';
    var rel = d.days < 0 ? (-d.days) + (d.days === -1 ? ' day late' : ' days late') : d.days === 0 ? 'today' : 'in ' + d.days + (d.days === 1 ? ' day' : ' days');
    return '<div class="lx-due' + (d.late ? ' late' : d.soon ? ' soon' : '') + '"><b>' + esc(dayOf(d.date)) + '<em>' + esc(rel) + '</em></b>'
      + (d.deadline ? '<span>deadline ' + esc(dayOf(d.deadline)) + '</span>' : d.source === 'hand' ? '<span>set by hand</span>' : '') + '</div>';
  }
  function subLine(it) {
    var bits = [];
    if (it.latest) bits.push('v' + it.latest.n); else bits.push('not started');
    if (it.rounds) bits.push(it.rounds + (it.rounds === 1 ? ' round' : ' rounds') + ' with student');
    var html = esc(bits.join(' · '));
    if (it.latest && it.latest.approved) html += ' · <span class="ap">approved</span>';
    return html;
  }
  function pill(it, menu) {
    var c = COLOUR[it.status];
    return menu
      ? '<button type="button" class="lx-st dd lx-c-' + c + '" data-lx="status" data-id="' + esc(it.id) + '" aria-haspopup="menu" aria-label="Status: ' + esc(it.statusLabel) + '. Change">' + esc(it.statusLabel) + '</button>'
      : '<span class="lx-st ro lx-c-' + c + '">' + esc(it.statusLabel) + '</span>';
  }
  function nextLine(it) {
    var n = it.next || {};
    return '<div class="lx-nx"><b class="lx-t-' + esc(n.colour) + '">' + esc(n.who) + '</b> · ' + esc(n.what) + '</div>';
  }
  function upButton(it, where) {
    if (!it.upload) return '';
    return '<button type="button" class="lx-up' + (it.uploadNext ? ' pri' : '') + '" data-lx="upload" data-id="' + esc(it.id) + '" data-where="' + esc(where || 'row') + '">'
      + '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M12 16V4M6 10l6-6 6 6M4 20h16"/></svg>' + esc(it.upload) + '</button>';
  }
  function fileCell(it) {
    var f = it.status === 'final' && it.signed ? it.signed : it.latest;
    var link = f
      ? '<a href="' + esc(f.url) + '" title="' + esc(f.file) + '" data-lx="file">' + esc(it.status === 'final' ? 'Final · ' + dayOf(it.finalAt || f.at) : (it.latest ? 'v' + it.latest.n + ' · ' + dayOf(f.at) : dayOf(f.at))) + '</a>'
      : '<span class="none">No file yet</span>';
    return '<div class="lx-fl">' + link + '</div>' + upButton(it, 'row');
  }

  /* ----------------------------------------------------- the section */
  function headCount() {
    var c = LX.counts || { final: 0, total: 0 };
    var pct = c.total ? Math.round(100 * c.final / c.total) : 0;
    return '<span class="lx-prog" id="lxProg">' + c.final + ' of ' + c.total + ' final<i><b style="width:' + pct + '%"></b></i></span>';
  }
  function section(r) {
    css();
    R = r; LX = r.letters || null;
    if (LX && LX.staff) STAFF = LX.staff;
    if (!LX) return '<section class="sf-sec" id="sfs-letters" data-sfsec="letters" aria-labelledby="sfh-letters"><div class="sf-sh"><h3 id="sfh-letters">Letters &amp; CV</h3><span class="c">Could not be read</span></div></section>';
    return '<section class="sf-sec" id="sfs-letters" data-sfsec="letters" aria-labelledby="sfh-letters">' + inner() + '</section>';
  }
  function inner() {
    var add = (LX.fromShortlist ? '<button type="button" class="sf-btn" data-lx="fromlist" title="Once: the letters each university on the shortlist asks for">Create items from the shortlist</button>' : '')
      + (LX.canAdd ? '<button type="button" class="sf-btn pri" data-lx="add">+ Add a letter or CV</button>' : '');
    var head = '<div class="sf-sh"><h3 id="sfh-letters">Letters &amp; CV</h3><span class="lx-new">NEW</span><span class="c">Prepared by Glovels staff · approved by a reviewer</span>'
      + '<span class="b" style="align-items:center">' + (LX.counts.total ? headCount() : '') + add + '</span></div>';
    if (!LX.items.length && !LX.missing.length) {
      return head + '<div class="lx-empty" id="lxEmpty"><span class="sf-empty" style="flex:1;min-width:260px"><span class="i"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg></span>'
        + '<span><b>No letters or CV yet</b><p>The SOP, motivation letters, LORs and the Academic CV are written here by Glovels staff and approved by a reviewer before the student sees them. Adding a university to the shortlist lists what it asks for.</p></span></span>'
        + (LX.canAdd ? '<span class="bt"><button type="button" class="sf-btn" data-lx="start" data-type="cv">Start the Academic CV</button><button type="button" class="sf-btn" data-lx="start" data-type="sop">Start a general SOP</button></span>' : '') + '</div>';
    }
    var rows = LX.items.map(rowHtml).join('') + LX.missing.map(missRow).join('');
    return head + '<div class="lx-scroll"><table class="lx-t" id="lxTable"><colgroup><col style="width:22%"><col style="width:13%"><col style="width:17%"><col style="width:18%"><col style="width:16%"><col style="width:14%"></colgroup>'
      + '<thead><tr><th scope="col">Letter / CV</th><th scope="col">For</th><th scope="col">Assigned · reviewer</th><th scope="col">Status · next step</th><th scope="col">File</th><th scope="col">Due</th></tr></thead>'
      + '<tbody>' + rows + '</tbody></table></div>'
      + '<p class="lx-foot">Due dates are 10 days before the earliest deadline of the universities a letter covers. Nothing goes to the student or becomes Final until its reviewer approves it. A final SOP, LOR or CV is filed under Documents automatically.</p>';
  }
  function rowHtml(it) {
    var can = it.can || {};
    var who = can.manage && it.status !== 'final'
      ? '<label class="lx-wr' + (it.writer ? '' : ' none') + '"><i class="lx-av" aria-hidden="true">' + (it.writer ? esc(initials(it.writer.name)) : '?') + '</i><span class="sf-sr">Assigned to</span>'
        + '<select data-lx="writer" data-id="' + esc(it.id) + '" title="' + esc(it.writer ? it.writer.name : 'Unassigned') + '">' + staffOptions(it.writer && it.writer.id, null, true, '', true) + '</select></label>'
        + '<div class="lx-rv' + (it.reviewer ? '' : ' none') + '"><span>Reviewer</span><select data-lx="reviewer" data-id="' + esc(it.id) + '" aria-label="Reviewer">' + staffOptions(it.reviewer && it.reviewer.id, it.writer && it.writer.id, true, 'Choose a reviewer', true) + '</select></div>'
      : '<div class="lx-co"><i class="lx-av" aria-hidden="true">' + (it.writer ? esc(initials(it.writer.name)) : '?') + '</i><span>' + esc(it.writer ? it.writer.name : 'Unassigned') + '</span></div>'
        + '<div class="lx-rv ro"><span>' + (it.status === 'final' ? 'Approved by' : 'Reviewer') + '</span><b title="' + esc(it.status === 'final' && it.lastApproved ? it.lastApproved.by : (it.reviewer ? it.reviewer.name : '')) + '">' + esc(it.status === 'final' && it.lastApproved ? it.lastApproved.by : (it.reviewer ? it.reviewer.name : 'None yet')) + '</b></div>';
    return '<tr tabindex="0" data-lxrow="' + esc(it.id) + '"' + (OPEN && String(OPEN) === String(it.id) ? ' class="open"' : '') + ' aria-label="' + esc(it.tag + ' ' + it.name + ', ' + it.statusLabel) + '">'
      + '<td><div class="lx-nm"><span class="lx-ty">' + esc(it.tag) + '</span><span>' + esc(it.name) + '</span></div><div class="lx-sub">' + subLine(it) + '</div></td>'
      + '<td><div class="lx-uni">' + uniLine(it.unis) + '</div></td>'
      + '<td>' + who + '</td>'
      + '<td>' + pill(it, true) + nextLine(it) + '</td>'
      + '<td>' + fileCell(it) + '</td>'
      + '<td>' + dueCell(it) + '</td></tr>';
  }
  function missRow(m, i) {
    return '<tr class="lx-miss" data-lxmiss="' + i + '">'
      + '<td><div class="lx-nm"><span class="lx-ty">' + esc(m.tag) + '</span><span>Not started</span></div><div class="lx-sub">Missing · nobody is assigned</div></td>'
      + '<td><div class="lx-uni">' + uniLine(m.unis) + '</div></td>'
      + '<td colspan="3"><span style="font-size:12.6px;color:#b93a2a">' + esc(m.unis.map(function (u) { return u.university; }).join(', ')) + ' ' + (m.unis.length === 1 ? 'asks' : 'ask') + ' for ' + (m.type === 'lor' ? 'another LOR' : m.type === 'cv' ? 'the Academic CV' : 'a ' + m.name.toLowerCase()) + ' that nothing covers yet.</span></td>'
      + '<td>' + (LX.canAdd ? '<button type="button" class="sf-btn pri" data-lx="addmiss" data-i="' + i + '">Add and assign</button>' : '') + '</td></tr>';
  }
  function paintSection() {
    var sec = document.getElementById('sfs-letters'); if (!sec || !LX) return;
    var y = sec.getBoundingClientRect().top;
    sec.innerHTML = inner();
    var dy = sec.getBoundingClientRect().top - y;
    if (Math.abs(dy) > 1) window.scrollBy(0, dy);
    paintBadge();
  }
  function paintBadge() {
    var b = document.querySelector('[data-sflb="letters"]'); if (!b || !LX) return;
    var c = LX.counts;
    b.innerHTML = !c.total ? '' : c.late ? '<span class="sf-badge amb">' + c.late + ' late</span>'
      : c.notStarted ? '<span class="sf-badge amb">' + c.notStarted + ' not started</span>'
      : '<span class="sf-badge">' + c.final + '/' + c.total + '</span>';
  }

  /* ------------------------------------------------------- the panel */
  function lifeOf(it) {
    var steps = STATUSES.filter(function (s) { return s[0] !== 'revising' && (s[0] !== 'recommender' || it.type === 'lor'); });
    var at = it.status === 'revising' ? 'drafting' : it.status;
    var idx = steps.findIndex(function (s) { return s[0] === at; });
    return '<div class="lx-life" aria-label="Where it is">' + steps.map(function (s, i) {
      return '<div class="' + (i < idx ? 'd' : i === idx ? 'c' : '') + '"' + (i === idx ? ' aria-current="step"' : '') + '>' + esc(i === idx && it.status === 'revising' ? 'Revising' : s[1]) + '</div>';
    }).join('') + '</div>';
  }
  function whyLine(it) {
    var rv = it.reviewer ? it.reviewer.name : 'its reviewer';
    if (it.status === 'review') return 'Approving sends version ' + (it.latest ? it.latest.n : 1) + ' to the student' + (it.type === 'lor' ? ', then to the recommender to sign' : '') + '. Sending back returns it to ' + (it.writer ? it.writer.name : 'the writer') + ' with a note.';
    if ((it.status === 'drafting' || it.status === 'revising') && it.needsNew) return 'Upload the changed version first; then send it to ' + rv + '.';
    if (it.status === 'student') return 'Record what the student said, and how they said it.';
    if (it.status === 'final') return 'Final' + (it.type === 'ml' ? '.' : ' · filed in Documents.') + ' Reopening it takes its file out of Documents.';
    return 'Nothing goes to the student or becomes Final until ' + rv + ' approves it.';
  }
  function panelHtml(it) {
    var can = it.can || {};
    var cou = LX.counsellor ? LX.counsellor.name : 'no counsellor';
    var btns = (it.buttons || []).map(function (b) {
      if (b[0] === 'upload') return upButton(it, 'panel').replace('lx-up', 'sf-btn').replace(' pri', ' pri');
      return '<button type="button" class="sf-btn' + (b[2] === 'pri' ? ' pri' : '') + '" data-lx="act" data-act="' + esc(b[0]) + '" data-id="' + esc(it.id) + '"' + (b[2] === 'dis' ? ' disabled title="Upload the changed version first"' : '') + '>' + esc(b[1]) + '</button>';
    }).join('');
    var dueHow = it.due.source === 'hand' ? 'Set by hand' + (it.due.deadline ? ' · <button type="button" class="lx-dl" data-lx="dueauto" data-id="' + esc(it.id) + '">back to 10 days before the deadline</button>' : '')
      : it.due.source === 'auto' ? '10 days before the earliest deadline' : 'No university yet';
    var hist = (it.history || []).map(function (h) {
      var ver = /^Version \d+ uploaded|^Signed copy uploaded/.test(h.what), okd = /^Approved version/.test(h.what);
      var m = /^Version (\d+) uploaded/.exec(h.what);
      var v = m ? (it.versions || []).find(function (x) { return String(x.n) === m[1]; }) : null;
      return '<li class="' + (ver ? 'ver' : okd ? 'ok' : '') + '">' + (v ? '<a href="' + esc(v.url) + '" title="' + esc(v.file) + '">' + esc(h.what) + '</a>' : esc(h.what))
        + (h.note ? '<q>' + esc(h.note) + '</q>' : '') + '<small>' + esc(h.by || 'System') + ' · ' + esc(dayOf(h.at)) + '</small></li>';
    }).join('');
    var lastAp = it.lastApproved ? 'Version ' + it.lastApproved.n + ' approved by ' + it.lastApproved.by + '. ' : 'Nothing approved yet. ';
    return '<div class="lx-ph"><button type="button" class="x" data-lx="close" aria-label="Close">✕</button>'
      + '<h3 id="lxPanelH">' + esc(it.tag + (it.type === 'lor' ? ' · ' + it.name : it.type === 'sop' ? '' : '')) + (it.type === 'sop' ? ' · Statement of purpose' : it.type === 'ml' ? ' · Motivation letter' : it.type === 'cv' ? ' · Academic CV' : '') + '</h3>'
      + '<p>' + esc((R && R.student ? R.student.name : '') + ' · counsellor ' + cou + ' · ' + it.code + ' · ' + (it.createdFrom === 'shortlist' ? 'created from the shortlist' : 'added by hand')) + '</p></div>'
      + '<div class="lx-pb">'
      + '<div class="lx-sec"><h4>Where it is</h4>' + lifeOf(it)
      + '<div class="lx-kv"><span class="k">Status</span><span>' + pill(it, true) + '</span>'
      + '<span class="k">Next step</span><span><b class="lx-t-' + esc(it.next.colour) + '">' + esc(it.next.who) + '</b> · ' + esc(it.next.what) + '</span>'
      + '<label for="lxDue">Due</label><span>' + (can.manage && it.status !== 'final' ? '<input type="date" class="lx-inp" id="lxDue" data-lx="due" data-id="' + esc(it.id) + '" value="' + esc(it.due.date || '') + '">' : '<b style="font-weight:600">' + esc(it.due.date ? dayOf(it.due.date) : 'No date yet') + '</b>')
      + '<div class="lx-how" id="lxDueHow">' + dueHow + '</div></span></div>'
      + (btns ? '<div class="lx-acts">' + btns + '<span class="why">' + esc(whyLine(it)) + '</span></div>' : '<div class="lx-acts"><span class="why">' + esc(whyLine(it)) + '</span></div>')
      + '</div>'
      + '<div class="lx-sec"><h4>Assigned to</h4>' + (can.manage && it.status !== 'final'
        ? '<label class="lx-sel"><i class="lx-av" aria-hidden="true">' + esc(it.writer ? initials(it.writer.name) : '?') + '</i><span class="sf-sr">Assigned to</span><select data-lx="writer" data-id="' + esc(it.id) + '">' + staffOptions(it.writer && it.writer.id, null, true) + '</select></label>'
        : '<div class="lx-co"><i class="lx-av" aria-hidden="true">' + esc(it.writer ? initials(it.writer.name) : '?') + '</i><span>' + esc(it.writer ? it.writer.name : 'Unassigned') + '</span></div>') + '</div>'
      + '<div class="lx-sec"><h4>Reviewer</h4>' + (can.manage && it.status !== 'final'
        ? '<label class="lx-sel"><i class="lx-av" aria-hidden="true">' + esc(it.reviewer ? initials(it.reviewer.name) : '?') + '</i><span class="sf-sr">Reviewer</span><select data-lx="reviewer" data-id="' + esc(it.id) + '">' + staffOptions(it.reviewer && it.reviewer.id, it.writer && it.writer.id, true, 'Choose a reviewer') + '</select></label>'
        : '<div class="lx-co"><i class="lx-av" aria-hidden="true">' + esc(it.reviewer ? initials(it.reviewer.name) : '?') + '</i><span>' + esc(it.reviewer ? it.reviewer.name : 'None yet') + '</span></div>')
      + '<div class="lx-how">' + esc(lastAp) + 'The reviewer cannot be the person writing it.</div></div>'
      + (it.type === 'lor' ? '<div class="lx-sec"><h4>Recommender</h4>' + (can.manage
        ? '<div style="display:flex;gap:8px"><input type="text" class="lx-inp" style="flex:1" id="lxRec" maxlength="120" placeholder="e.g. Prof. S Rao, Head of Department" value="' + esc(it.recommender) + '"><button type="button" class="sf-btn" data-lx="recsave" data-id="' + esc(it.id) + '">Save</button></div>'
        : '<div>' + esc(it.recommender || 'Not set yet — ask the counsellor') + '</div>') + '</div>' : '')
      + '<div class="lx-sec"><h4>Used for</h4>' + (it.unis.length ? '<ul class="lx-ul">' + it.unis.map(function (u) {
        return '<li><div><b>' + esc(u.university) + '</b><small>' + esc(u.program || '') + '</small></div><span>' + (u.deadline ? 'closes ' + esc(dayOf(u.deadline)) : 'no deadline listed') + '</span></li>';
      }).join('') + '</ul>' : '<div class="lx-how">General — no university yet. ' + (it.type === 'cv' ? 'One CV is used for every application.' : '') + '</div>') + '</div>'
      + '<div class="lx-sec"><h4>Versions and history</h4>' + (hist ? '<ul class="lx-tl">' + hist + '</ul>' : '<div class="lx-how">Nothing yet.</div>')
      + (it.upload ? '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' + upButton(it, 'panel') + '<span class="lx-how" style="margin:6px 0 0">PDF or Word, up to 10 MB</span></div>' : '') + '</div>'
      + '<div class="lx-sec"><h4>Comments</h4>' + ((it.comments || []).length ? '<ul class="lx-cl">' + it.comments.map(function (c) {
        return '<li><div class="h"><b>' + esc(c.by) + '</b><span>' + esc(dayOf(c.at) === dayOf(new Date().toISOString()) ? 'today' : dayOf(c.at)) + (c.kind === 'sendback' ? ' · sent it back' : '') + '</span></div>' + esc(c.body) + '</li>';
      }).join('') + '</ul>' : '<div class="lx-how">No comments yet.</div>')
      + (can.comment ? '<div class="lx-cbox"><label class="sf-sr" for="lxCmt">Add a comment</label><textarea id="lxCmt" maxlength="2000" placeholder="Add a comment for the writer, the reviewer and the counsellor"></textarea><div><span class="lx-how" id="lxCmtSaid"></span><button type="button" class="sf-btn" data-lx="comment" data-id="' + esc(it.id) + '">Add comment</button></div></div>' : '')
      + '</div></div>';
  }
  var lastFocus = null;
  function openPanel(id) {
    var it = itemOf(id); if (!it) return;
    var fresh = String(OPEN) !== String(id);
    if (!OPEN) lastFocus = document.activeElement;
    OPEN = id;
    var p = document.getElementById('lxPanel');
    if (!p) {
      var sc = document.createElement('div'); sc.className = 'lx-scrim'; sc.id = 'lxScrim'; sc.setAttribute('data-lx', 'close');
      p = document.createElement('aside'); p.className = 'lx-panel'; p.id = 'lxPanel'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-labelledby', 'lxPanelH');
      document.body.appendChild(sc); document.body.appendChild(p);
    }
    var keep = document.getElementById('lxCmt'), draft = keep ? keep.value : '';
    var y = (p.querySelector('.lx-pb') || {}).scrollTop || 0;
    p.innerHTML = panelHtml(it);
    if (draft && document.getElementById('lxCmt')) document.getElementById('lxCmt').value = draft;
    var pb = p.querySelector('.lx-pb'); if (pb) pb.scrollTop = y;
    if (fresh) { var h = p.querySelector('#lxPanelH'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); } }
    document.querySelectorAll('[data-lxrow]').forEach(function (tr) { tr.classList.toggle('open', String(tr.dataset.lxrow) === String(id)); });
  }
  function closePanel() {
    OPEN = null;
    ['lxPanel', 'lxScrim'].forEach(function (k) { var e = document.getElementById(k); if (e) e.remove(); });
    document.querySelectorAll('[data-lxrow].open').forEach(function (tr) { tr.classList.remove('open'); });
    if (lastFocus && document.body.contains(lastFocus)) { try { lastFocus.focus({ preventScroll: true }); } catch (e) { /* gone */ } }
    lastFocus = null;
  }

  /* ---------------------------------------------- applying a response */
  /* The section and the panel from the answer. When Documents changed (an
     item went Final or left it, or an item that prepares a Documents row
     was added or removed), the whole file is redrawn so the Documents rows,
     the counts and the cards agree. */
  function apply(d, msg) {
    var prevPrep = (LX.preparing || []).join(), prevFinal = (LX.items || []).filter(function (x) { return x.status === 'final'; }).map(function (x) { return x.id; }).join();
    if (d.letters) { var staff = STAFF; LX = d.letters; if (!LX.staff) LX.staff = staff; if (R) R.letters = LX; }
    var nowFinal = (LX.items || []).filter(function (x) { return x.status === 'final'; }).map(function (x) { return x.id; }).join();
    var docs = prevPrep !== (LX.preparing || []).join() || prevFinal !== nowFinal;
    if (OPEN && !itemOf(OPEN)) closePanel();
    if (docs && O.refresh) { Promise.resolve(O.refresh()).catch(function () { paintSection(); }); }
    else { paintSection(); if (OPEN) openPanel(OPEN); }
    if (msg) toast(msg.text, msg.undo);
  }
  function undoer(itemId, token) {
    return function () {
      api('POST', '/api/staff/items/' + itemId + '/undo', { token: token })
        .then(function (d) { apply(d, { text: 'Undone' }); })
        .catch(function (e) { toast(e.message, null, true); if (e.body && e.body.item) reload(); });
    };
  }
  function reload() {
    return api('GET', '/api/staff/student/' + R.student.id + '/items').then(function (d) { apply({ letters: d }); });
  }
  /* One change at a time: a second click while one is on its way sends
     nothing (the request is a thunk, made only when it is going). */
  function act(make, itemId) {
    if (BUSY) {
      /* Nothing is sent; the screen goes back to what is saved. */
      paintSection(); if (OPEN) openPanel(OPEN);
      var e0 = new Error('Wait a moment — the last change is still saving.'); e0.busy = true;
      toast(e0.message, null, true);
      return Promise.reject(e0);
    }
    BUSY = true;
    var p;
    try { p = make(); } catch (e) { BUSY = false; return Promise.reject(e); }
    return p.then(function (d) {
      BUSY = false;
      apply(d, { text: d.message || 'Saved', undo: d.undo ? undoer(d.item ? d.item.id : itemId, d.undo) : null });
      return d;
    }).catch(function (e) {
      BUSY = false;
      toast(e.message || 'That did not go through.', null, true);
      if (e.status === 409) reload();
      else if (OPEN) openPanel(OPEN), paintSection();
      else paintSection();
      throw e;
    });
  }
  var put = function (id, body) { var it = itemOf(id); return act(() => api('PUT', '/api/staff/items/' + id, Object.assign({ rev: it ? it.rev : undefined }, body)), id).catch(function () {}); };
  var move = function (id, body) { var it = itemOf(id); return act(() => api('POST', '/api/staff/items/' + id + '/move', Object.assign({ rev: it ? it.rev : undefined }, body)), id); };

  /* ----------------------------------------------------------- dialogs */
  function dialog(html, onOk, init) {
    var w = document.createElement('div'); w.className = 'lx-dlgw'; w.id = 'lxDlg';
    w.innerHTML = '<div class="lx-dlg" role="dialog" aria-modal="true" aria-labelledby="lxDlgH">' + html + '<p class="err" id="lxDlgErr" hidden></p></div>';
    document.body.appendChild(w);
    var was = document.activeElement;
    var close = function () { w.remove(); if (was && document.body.contains(was)) { try { was.focus({ preventScroll: true }); } catch (e) { /* gone */ } } };
    var err = function (m) { var e = w.querySelector('#lxDlgErr'); e.textContent = m; e.hidden = !m; };
    w.addEventListener('click', function (e) {
      if (e.target === w || e.target.closest('[data-dlg="cancel"]')) close();
      var ok = e.target.closest('[data-dlg="ok"]');
      if (ok && !ok.disabled) {
        ok.disabled = true;
        Promise.resolve(onOk(w, err)).then(function (done) { if (done !== false) close(); else ok.disabled = false; })
          .catch(function (x) { ok.disabled = false; err(x && x.message || 'That did not go through.'); });
      }
    });
    w.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      if (e.key === 'Tab') {
        var f = Array.prototype.filter.call(w.querySelectorAll('button,select,input,textarea'), function (x) { return !x.disabled && x.offsetParent; });
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    });
    if (init) init(w, err);
    var first = w.querySelector('select,input,textarea,button[data-dlg="ok"]'); if (first) first.focus();
    return w;
  }
  function addDialog(pre) {
    var P = pre || {};
    var type0 = P.type || 'sop';
    var html = '<h3 id="lxDlgH">Add a letter or the CV</h3><p>For something the shortlist did not add, such as an extra LOR.</p>'
      + '<div class="f"><label for="lxAType">Letter</label><select id="lxAType">' + TYPES.map(function (t) { return '<option value="' + t[0] + '"' + (t[0] === type0 ? ' selected' : '') + '>' + esc(t[0] === 'sop' ? 'SOP' : t[2]) + '</option>'; }).join('') + '</select></div>'
      + '<div class="f" id="lxARecF"><label for="lxARec">Recommender <small>name and role</small></label><input type="text" id="lxARec" maxlength="120" placeholder="e.g. Prof. S Rao, Head of Department"></div>'
      + '<div class="f"><span class="l">For which universities</span><div class="ck" id="lxAUnis"></div></div>'
      + '<div class="f"><label for="lxAW">Assign to <small>in-house staff</small></label><select id="lxAW">' + staffOptions(P.writerId !== undefined ? P.writerId : (LX.counsellor && LX.counsellor.id), null, true, 'Unassigned for now') + '</select></div>'
      + '<div class="f"><label for="lxAR">Reviewer <small>must approve it · cannot be the person writing it</small></label><select id="lxAR"></select></div>'
      + '<div class="ft"><button type="button" class="sf-btn" data-dlg="cancel">Cancel</button><button type="button" class="sf-btn pri" data-dlg="ok">Add</button></div>';
    dialog(html, function (w, err) {
      var type = w.querySelector('#lxAType').value;
      var body = { type: type, recommender: w.querySelector('#lxARec').value, writerId: Number(w.querySelector('#lxAW').value || 0), reviewerId: Number(w.querySelector('#lxAR').value || 0),
        unis: Array.prototype.map.call(w.querySelectorAll('#lxAUnis input:checked'), function (x) { return x.value; }) };
      if (type === 'lor' && !body.recommender.trim()) { err('Name the recommender, so two LORs can be told apart.'); w.querySelector('#lxARec').focus(); return false; }
      if (type === 'cv' && (LX.items || []).some(function (x) { return x.type === 'cv'; })) { err('This student already has an Academic CV here. One CV is used for every application.'); return false; }
      return act(() => api('POST', '/api/staff/student/' + R.student.id + '/items', body)).then(function () { return true; }, function (e) { err(e.message); return false; });
    }, function (w) {
      var sync = function () {
        var type = w.querySelector('#lxAType').value;
        w.querySelector('#lxARecF').hidden = type !== 'lor';
        var picked = P.unis ? P.unis.map(String) : null;
        w.querySelector('#lxAUnis').innerHTML = (LX.unis || []).length ? LX.unis.map(function (u) {
          var asks = type === 'cv' ? true : type === 'lor' ? u.asks.lors > 0 : !!u.asks[type];
          var on = picked ? picked.indexOf(String(u.progId)) >= 0 : asks;
          return '<label><input type="checkbox" value="' + esc(u.progId) + '"' + (on ? ' checked' : '') + '> ' + esc(u.university) + ' <small>' + esc((u.program ? u.program + ' · ' : '') + (u.deadline ? 'closes ' + dayOf(u.deadline) : 'no deadline listed') + (asks ? '' : ' · does not ask for this')) + '</small></label>';
        }).join('') : '<small>Nothing on the shortlist yet — it can be added as a general one.</small>';
        P.unis = null;
        var wr = w.querySelector('#lxAW').value, rv = w.querySelector('#lxAR').value;
        var want = rv && rv !== wr ? rv : (LX.defaultReviewer && String(LX.defaultReviewer.id) !== String(wr) ? LX.defaultReviewer.id : (LX.counsellor && String(LX.counsellor.id) !== String(wr) ? LX.counsellor.id : 0));
        w.querySelector('#lxAR').innerHTML = staffOptions(want, wr, true, 'Choose a reviewer');
      };
      w.querySelector('#lxAType').addEventListener('change', function () { sync(); });
      w.querySelector('#lxAW').addEventListener('change', function () {
        var wr = w.querySelector('#lxAW').value, rv = w.querySelector('#lxAR').value;
        var want = rv && rv !== wr ? rv : (LX.defaultReviewer && String(LX.defaultReviewer.id) !== String(wr) ? LX.defaultReviewer.id : (LX.counsellor && String(LX.counsellor.id) !== String(wr) ? LX.counsellor.id : 0));
        w.querySelector('#lxAR').innerHTML = staffOptions(want, wr, true, 'Choose a reviewer');
      });
      sync();
    });
  }
  function noteDialog(it, kind) {
    var back = kind === 'sendback';
    var max = back ? 800 : 600;
    var chips = ['Too long for the limit', 'Generic · not about this programme', 'Facts do not match the profile', 'Wrong university named', 'Grammar and tone'];
    var html = back
      ? '<h3 id="lxDlgH">Send back to ' + esc(it.writer ? it.writer.name : 'the writer') + '</h3><p>What needs changing in version ' + esc(it.latest ? it.latest.n : '') + '. They see this note on the item and in their writing list.</p>'
        + '<div class="f"><span class="l">Quick reasons <small>start the note; say more</small></span><div class="lx-chips">' + chips.map(function (c) { return '<button type="button" data-chip="' + esc(c) + '">' + esc(c) + '</button>'; }).join('') + '</div></div>'
        + '<div class="f"><label for="lxNote">What needs changing</label><textarea id="lxNote" maxlength="' + max + '" rows="4"></textarea><div class="lx-cnt" id="lxNoteN">0 / ' + max + '</div></div>'
        + '<div class="ft"><button type="button" class="sf-btn" data-dlg="cancel">Cancel</button><button type="button" class="sf-btn pri" data-dlg="ok">Send back</button></div>'
      : '<h3 id="lxDlgH">The student asked for changes</h3><p>What they asked for goes to ' + esc(it.writer ? it.writer.name : 'the writer') + ', and the item goes back to Revising.</p>'
        + '<div class="f"><label for="lxNote">What they asked for</label><textarea id="lxNote" maxlength="' + max + '" rows="4"></textarea><div class="lx-cnt" id="lxNoteN">0 / ' + max + '</div></div>'
        + viaField()
        + '<div class="ft"><button type="button" class="sf-btn" data-dlg="cancel">Cancel</button><button type="button" class="sf-btn pri" data-dlg="ok">Record it</button></div>';
    dialog(html, function (w, err) {
      var note = w.querySelector('#lxNote').value.trim();
      var bare = chips.some(function (c) { return note.replace(/[\s.:;,—-]+$/, '') === c; });
      if (!note || (back && bare)) { err(back ? 'Say what needs changing' : 'Write what the student asked for.'); return false; }
      if (back) return act(() => api('POST', '/api/staff/items/' + it.id + '/send-back', { note: note, version: it.latest ? it.latest.n : undefined }), it.id).then(function () { return true; }, function (e) { if (e.status === 409) return true; err(e.message); return false; });
      var via = w.querySelector('#lxVia').value;
      if (!via) { err('Say how the student answered.'); return false; }
      return move(it.id, { to: 'revising', note: note, via: via }).then(function () { return true; }, function (e) { err(e.message); return false; });
    }, function (w) {
      var ta = w.querySelector('#lxNote'), n = w.querySelector('#lxNoteN');
      ta.addEventListener('input', function () { n.textContent = ta.value.length + ' / ' + max; });
      w.querySelectorAll('[data-chip]').forEach(function (b) {
        b.addEventListener('click', function () { if (ta.value.indexOf(b.dataset.chip) < 0) ta.value = (ta.value ? ta.value.replace(/\s*$/, '\n') : '') + b.dataset.chip + ': '; ta.focus(); n.textContent = ta.value.length + ' / ' + max; });
      });
    });
  }
  function viaField() {
    return '<div class="f"><label for="lxVia">How did the student answer?</label><select id="lxVia"><option value="">Choose…</option>'
      + VIA.map(function (v) { return '<option value="' + v[0] + '"' + (R && R.partner && v[0] === 'partner' ? ' selected' : '') + '>' + esc(v[1]) + '</option>'; }).join('') + '</select></div>';
  }
  function viaDialog(it, to) {
    var lor = to === 'recommender';
    var html = '<h3 id="lxDlgH">' + (lor ? 'The student approved · send to the recommender' : 'The student approved · mark final') + '</h3>'
      + '<p>' + esc(lor ? 'Version ' + (it.latest ? it.latest.n : '') + ' goes to ' + (it.recommender || 'the recommender') + ' to sign.' : 'Version ' + (it.latest ? it.latest.n : '') + ' becomes final' + (it.type === 'ml' ? '.' : ' and is filed under Documents.')) + '</p>'
      + viaField()
      + '<div class="ft"><button type="button" class="sf-btn" data-dlg="cancel">Cancel</button><button type="button" class="sf-btn pri" data-dlg="ok">' + (lor ? 'Send to recommender' : 'Mark final') + '</button></div>';
    dialog(html, function (w, err) {
      var via = w.querySelector('#lxVia').value;
      if (!via) { err('Say how the student answered.'); return false; }
      return move(it.id, { to: to, via: via }).then(function () { return true; }, function (e) { err(e.message); return false; });
    });
  }

  /* ----------------------------------------------------------- the menu */
  function closeMenu() { if (MENU) { MENU.remove(); MENU = null; } }
  function openMenu(btn, it) {
    closeMenu();
    var m = document.createElement('div'); m.className = 'lx-menu'; m.setAttribute('role', 'menu'); m.id = 'lxMenu';
    m.innerHTML = '<h6>Move to</h6>' + STATUSES.filter(function (s) { return s[0] !== 'recommender' || it.type === 'lor'; }).map(function (s) {
      return '<button type="button" role="menuitem" data-lxto="' + s[0] + '" data-id="' + esc(it.id) + '"' + (s[0] === it.status ? ' class="cur" aria-current="true"' : '') + '><span class="d lx-t-' + COLOUR[s[0]] + '"></span>' + esc(s[1]) + '<small>' + esc(s[2]) + '’s move</small></button>';
    }).join('');
    document.body.appendChild(m);
    var b = btn.getBoundingClientRect(), h = m.offsetHeight, w = m.offsetWidth;
    m.style.left = Math.max(8, Math.min(b.left, window.innerWidth - w - 8)) + 'px';
    m.style.top = (b.bottom + 6 + h > window.innerHeight ? Math.max(8, b.top - h - 6) : b.bottom + 6) + 'px';
    MENU = m;
    var first = m.querySelector('.cur') || m.querySelector('button'); if (first) first.focus();
    m.addEventListener('keydown', function (e) {
      var list = Array.prototype.slice.call(m.querySelectorAll('button')), i = list.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
      if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); btn.focus(); }
    });
  }
  function choose(it, to) {
    closeMenu();
    if (to === it.status) return;
    /* The choices that need words first open their dialog; the rest go to
       the server, which refuses what the rules refuse, in its own words. */
    if (it.status === 'review' && to === 'drafting' && it.can.approve) return noteDialog(it, 'sendback');
    if (it.status === 'review' && to === 'student' && it.can.approve) return act(() => api('POST', '/api/staff/items/' + it.id + '/approve', { version: it.latest && it.latest.n }), it.id).catch(function () {});
    if (it.status === 'student' && to === 'revising' && it.can.answer) return noteDialog(it, 'asked');
    if (it.status === 'student' && (to === 'final' || to === 'recommender') && it.can.answer && it.latest && it.latest.approved
      && (to === 'recommender' ? !!it.recommender : it.type !== 'lor')) return viaDialog(it, to);
    move(it.id, { to: to }).catch(function () {});
  }
  function doAct(it, a) {
    if (a === 'draft') return move(it.id, { to: 'drafting' }).catch(function () {});
    if (a === 'send') return move(it.id, { to: 'review' }).catch(function () {});
    if (a === 'approve') return act(() => api('POST', '/api/staff/items/' + it.id + '/approve', { version: it.latest && it.latest.n }), it.id).catch(function () {});
    if (a === 'sendback') return noteDialog(it, 'sendback');
    if (a === 'asked') return noteDialog(it, 'asked');
    if (a === 'approved') return viaDialog(it, 'final');
    if (a === 'torecommender') {
      if (!it.recommender) { toast('Name the recommender first', null, true); var rec = document.getElementById('lxRec'); if (rec) rec.focus(); return; }
      return viaDialog(it, 'recommender');
    }
    if (a === 'signed') return move(it.id, { to: 'final' }).catch(function () {});
    if (a === 'reopen') return move(it.id, { to: 'revising' }).catch(function () {});
  }

  /* ----------------------------------------------------------- uploads */
  var picker = null;
  function pick(it) {
    if (!picker) {
      picker = document.createElement('input'); picker.type = 'file'; picker.id = 'lxPick';
      picker.accept = '.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      picker.style.display = 'none'; document.body.appendChild(picker);
      picker.addEventListener('change', function () {
        var f = picker.files && picker.files[0]; var id = picker.dataset.id; picker.value = '';
        if (f) send(itemOf(id), f);
      });
    }
    picker.dataset.id = it.id;
    picker.click();
  }
  /* Refused here before anything travels; the server checks again. */
  function send(it, f) {
    if (!it || !f) return;
    var ext = String(f.name).toLowerCase().split('.').pop();
    if (['pdf', 'doc', 'docx'].indexOf(ext) < 0) { toast('Upload a PDF or Word file', null, true); return; }
    if (f.size > 10 * 1024 * 1024) { toast('The file is over 10 MB', null, true); return; }
    var fd = new FormData(); fd.append('rev', String(it.rev)); fd.append('file', f, f.name);
    toast('Uploading ' + f.name + '…');
    act(() => fetch('/api/staff/items/' + it.id + '/versions', { method: 'POST', credentials: 'same-origin', body: fd }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || 'That did not upload.'); e.status = r.status; throw e; } return d; });
    }), it.id).catch(function () {});
  }

  /* ----------------------------------------------------------- events */
  var bound = false;
  function bind() {
    if (bound) return; bound = true;
    document.addEventListener('click', function (e) {
      if (MENU && !e.target.closest('#lxMenu') && !e.target.closest('[data-lx="status"]')) closeMenu();
      var to = e.target.closest('[data-lxto]');
      if (to) { var it0 = itemOf(to.dataset.id); if (it0) choose(it0, to.dataset.lxto); return; }
      var b = e.target.closest('[data-lx]');
      if (b && (b.closest('#sfs-letters') || b.closest('#lxPanel') || b.id === 'lxScrim')) {
        var k = b.dataset.lx, it = itemOf(b.dataset.id);
        if (k === 'file' || k === 'writer' || k === 'reviewer' || k === 'due') return;
        e.preventDefault();
        if (k === 'close') return closePanel();
        if (k === 'add') return addDialog();
        if (k === 'addmiss') { var m = LX.missing[Number(b.dataset.i)]; return addDialog({ type: m.type, unis: m.unis.map(function (u) { return u.progId; }) }); }
        if (k === 'fromlist') return act(() => api('POST', '/api/staff/student/' + R.student.id + '/items/from-shortlist', {})).catch(function () {});
        if (k === 'start') return act(() => api('POST', '/api/staff/student/' + R.student.id + '/items', { type: b.dataset.type, unis: [] })).catch(function () {});
        if (k === 'status' && it) { if (MENU && MENU.dataset.for === String(it.id)) return closeMenu(); openMenu(b, it); MENU.dataset.for = String(it.id); return; }
        if (k === 'upload' && it) return pick(it);
        if (k === 'act' && it) return doAct(it, b.dataset.act);
        if (k === 'recsave' && it) { var v = (document.getElementById('lxRec') || {}).value || ''; if (!v.trim()) { toast('Name the recommender, so two LORs can be told apart.', null, true); return; } return put(it.id, { recommender: v }); }
        if (k === 'dueauto' && it) return put(it.id, { dueOverride: '' });
        if (k === 'comment' && it) {
          var ta = document.getElementById('lxCmt'), said = document.getElementById('lxCmtSaid');
          if (!ta || !ta.value.trim()) { if (said) said.textContent = 'Write the comment first.'; if (ta) ta.focus(); return; }
          var body = ta.value;
          return act(() => api('POST', '/api/staff/items/' + it.id + '/comments', { body: body, rev: it.rev }), it.id).then(function () { var t2 = document.getElementById('lxCmt'); if (t2) t2.value = ''; }).catch(function () {});
        }
        return;
      }
      /* A row (not a control in it) opens the panel. */
      var tr = e.target.closest('#sfs-letters tr[data-lxrow]');
      if (tr && !e.target.closest('a,button,select,input,label')) openPanel(tr.dataset.lxrow);
      /* "Open in Letters & CV" on a Documents row. */
      var go = e.target.closest('[data-lxgo]');
      if (go) { e.preventDefault(); goLetters(); }
    });
    document.addEventListener('change', function (e) {
      var s = e.target.closest('[data-lx="writer"],[data-lx="reviewer"],[data-lx="due"]'); if (!s) return;
      var id = s.dataset.id, it = itemOf(id); if (!it) return;
      if (s.dataset.lx === 'writer') put(id, { writerId: Number(s.value || 0) });
      if (s.dataset.lx === 'reviewer') put(id, { reviewerId: Number(s.value || 0) });
      if (s.dataset.lx === 'due') put(id, { dueOverride: s.value || '' });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !document.getElementById('lxDlg')) {
        if (MENU) { closeMenu(); return; }
        if (OPEN) { closePanel(); }
      }
      /* Tab stays inside the open panel. */
      var pn = document.getElementById('lxPanel');
      if (e.key === 'Tab' && pn && !document.getElementById('lxDlg') && !MENU) {
        var f = Array.prototype.filter.call(pn.querySelectorAll('a[href],button,select,input,textarea,[tabindex="-1"]#lxPanelH'), function (x) { return !x.disabled && x.offsetParent !== null; });
        if (f.length) {
          var i = f.indexOf(document.activeElement);
          if (i < 0) { e.preventDefault(); f[0].focus(); }
          else if (e.shiftKey && i === 0) { e.preventDefault(); f[f.length - 1].focus(); }
          else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
        }
      }
      if (e.key === 'Enter' && e.target.matches && e.target.matches('#sfs-letters tr[data-lxrow]')) { e.preventDefault(); openPanel(e.target.dataset.lxrow); }
    });
  }
  function goLetters() {
    var b = document.querySelector('[data-sfgo="letters"]');
    if (b) b.click(); else { var s = document.getElementById('sfs-letters'); if (s) s.scrollIntoView(); }
  }

  function mount(r, o) {
    css(); bind();
    O = o || {};
    R = r; LX = r.letters || LX;
    if (LX && LX.staff) STAFF = LX.staff;
    paintBadge();
    if (OPEN) { if (itemOf(OPEN)) openPanel(OPEN); else closePanel(); }
  }
  /* Whether a Documents row is being prepared here (section 6). */
  function preparing(key) { return !!(R && R.letters && (R.letters.preparing || []).indexOf(key) >= 0); }

  /* Patch 357: "+ Add a university" said what it added and extended; Undo
     takes the university off the list and every letter back. */
  function listAdded(L2, refresh) {
    if (!L2 || !L2.message) return;
    var sid = R && R.student ? R.student.id : null;
    toast(L2.message, L2.undo && sid ? function () {
      api('POST', '/api/staff/student/' + sid + '/shortlist-undo', { token: L2.undo })
        .then(function () { toast('Undone — the university is off the list and the letters are as they were.'); return refresh ? refresh() : null; })
        .catch(function (e) { toast(e.message, null, true); });
    } : null);
  }
  window.GlvLetters = { section: section, mount: mount, preparing: preparing, open: openPanel, close: closePanel, go: goLetters, listAdded: listAdded, toast: toast };
})();
