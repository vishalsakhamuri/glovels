/*
 * Patch 344: the Stage and Status controls — one copy for the Students list
 * (ops.html) and the student's file (counsellor.html).
 *
 *   GlvS7.init({ model, toast(msg, undoFn), onRow(id, row), meName })
 *   GlvS7.stageCell(s) / GlvS7.statusCell(s)   s = { id, name, stage7 }
 *   Clicks on [data-s7stage] / [data-s7status] are handled here.
 *
 * Every change goes to the server (which checks who may do it), comes back
 * as the student's new row, and is offered for Undo for 6 seconds.
 */
(function () {
  'use strict';
  if (window.GlvS7) return;
  var M = null, CFG = {}, ROWS = {}, MENU = null;
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var css = ''
    + '.s7btn{display:inline-flex;align-items:center;gap:6px;max-width:100%;border:1px solid #d9e1ec;background:#fff;border-radius:9px;padding:5px 9px;font:700 12.6px/1.2 inherit;font-family:inherit;color:#0b1e31;cursor:pointer;white-space:nowrap;text-align:left}'
    + '.s7btn:hover{border-color:#9fb0c8}.s7btn:focus-visible{outline:none;box-shadow:0 0 0 3px rgba(26,79,180,.2)}'
    + '.s7btn.ro{cursor:default;border-color:transparent;background:transparent;padding-left:0}.s7btn .ar{flex:none;width:10px;height:6px;opacity:.6}'
    + '.s7bar{display:flex;gap:2px;margin:6px 0 3px}.s7bar i{width:14px;height:5px;border-radius:2px;background:#e3e8ef}.s7bar i.d{background:#9fb2cc}.s7bar i.c{background:#0b1e31}.s7bar i.k{background:transparent;border:1px dashed #b7c3d3;height:3px}'
    + '.s7of{display:block;font:500 11.5px/1.3 inherit;font-family:inherit;color:#7b8798}'
    + '.s7pill{display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:2px 10px 2px 8px;font:700 12px/1.5 inherit;font-family:inherit;white-space:nowrap}.s7pill i{width:7px;height:7px;border-radius:50%;background:currentColor;flex:none}'
    + '.c-green{background:#e6f4ec;color:#1b6e43}.c-blue{background:#e8effb;color:#1d4f9e}.c-amber{background:#fcf1dc;color:#8a5a14}.c-red{background:#fbe8e6;color:#a8343a}.c-grey{background:#eef1f5;color:#5b6676}.c-green-outline{background:#fff;color:#1b6e43;box-shadow:inset 0 0 0 1.5px #3f9a68}'
    + '.c-hold{background:#f2eefc;color:#5b4bc4}'
    + '.s7src{display:flex;align-items:center;gap:5px;margin-top:4px;font:600 11.3px/1.3 inherit;font-family:inherit;color:#6c7889}.s7src svg{flex:none}.s7src.auto{color:#1b6e43}.s7src.ovr{color:#8a5a14}'
    + '.s7det{display:block;margin-top:2px;font:500 11.5px/1.35 inherit;font-family:inherit;color:#7b8798;max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
    + '.s7menu{position:absolute;z-index:90;min-width:240px;max-width:320px;margin:0;padding:6px;list-style:none;background:#fff;border:1px solid #d9e1ec;border-radius:12px;box-shadow:0 24px 60px -20px rgba(11,30,49,.45);font-family:inherit}'
    + '.s7menu li{display:flex;align-items:center;gap:8px;padding:7px 9px;border-radius:8px;font:600 13px/1.3 inherit;font-family:inherit;color:#0b1e31;cursor:pointer}'
    + '.s7menu li[aria-disabled="true"]{color:#a3adba;cursor:default}.s7menu li:not([aria-disabled="true"]):hover,.s7menu li.f{background:#eef3fb}'
    + '.s7menu li .tk{width:14px;flex:none;color:#1d4f9e}.s7menu li small{margin-left:auto;color:#8a95a5;font-weight:500;font-size:11.3px;white-space:nowrap}'
    + '.s7menu .note{display:block;padding:7px 9px 8px;margin-bottom:4px;border-bottom:1px solid #eef1f5;color:#5b6676;font:500 12px/1.45 inherit;font-family:inherit;cursor:default}'
    + '.s7menu .sep{height:1px;background:#eef1f5;margin:4px 2px;padding:0;cursor:default}'
    + '#s7Dlg{border:0;border-radius:16px;padding:0;width:min(520px,94vw);box-shadow:0 24px 60px -20px rgba(11,30,49,.5);font-family:inherit}#s7Dlg::backdrop{background:rgba(11,30,49,.45)}'
    + '#s7Dlg .h{padding:18px 20px 6px}#s7Dlg h3{margin:0 0 8px;font:800 16px inherit;font-family:inherit;color:#0b1e31}'
    + '#s7Dlg .ft{display:flex;align-items:center;gap:8px;flex-wrap:wrap}#s7Dlg .ft .to{color:#8a95a5}#s7Dlg .by{display:block;margin-top:6px;color:#6c7889;font:500 12px inherit;font-family:inherit}'
    + '#s7Dlg .b{padding:6px 20px}#s7Dlg label{display:block;margin:10px 0 4px;font:700 12.5px inherit;font-family:inherit;color:#0b1e31}#s7Dlg label i{color:#a8343a;font-style:normal}'
    + '#s7Dlg input[type=text],#s7Dlg input[type=date],#s7Dlg select,#s7Dlg textarea{width:100%;box-sizing:border-box;border:1px solid #d9e1ec;border-radius:9px;padding:8px 10px;font:500 13px/1.4 inherit;font-family:inherit;background:#fff}'
    + '#s7Dlg textarea{min-height:70px;resize:vertical}#s7Dlg .bad{border-color:#a8343a!important;box-shadow:0 0 0 3px rgba(168,52,58,.12)}'
    + '#s7Dlg .chk{display:flex;gap:8px;align-items:flex-start;margin-top:12px;font:600 13px inherit;font-family:inherit}#s7Dlg .chk input{margin-top:3px}'
    + '#s7Dlg .msg{margin:12px 0 0;padding:9px 11px;border-radius:10px;background:#fcf1dc;color:#7a4f10;font:600 12.5px/1.45 inherit;font-family:inherit}#s7Dlg .msg.ok{background:#e6f4ec;color:#1b6e43}'
    + '#s7Dlg .err{margin:10px 0 0;color:#a8343a;font:700 12.5px inherit;font-family:inherit}'
    + '#s7Dlg .f{display:flex;justify-content:flex-end;gap:8px;padding:14px 20px 18px}#s7Dlg .f button{border:1px solid #d9e1ec;background:#fff;border-radius:9px;padding:8px 14px;font:700 13px inherit;font-family:inherit;cursor:pointer}#s7Dlg .f button.pri{background:#0b1e31;border-color:#0b1e31;color:#fff}#s7Dlg .f button:disabled{opacity:.5}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  var ARROW = '<svg class="ar" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  var I_AUTO = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M20 12a8 8 0 0 1-14 5.3M4 12a8 8 0 0 1 14-5.3M18 3v4h-4M6 21v-4h4"/></svg>';
  var I_PEN = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';
  var day = function (at) {
    var d = new Date(at); if (!at || isNaN(d)) return '';
    var f = function (x) { return x.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }); };
    return f(d) === f(new Date()) ? 'today' : f(d);
  };
  /* Patch 347: the file page words a stage change its own way. */
  function stageSaid(k) { return CFG.stageMsg ? CFG.stageMsg(stageLabel(k)) : stageLabel(k) + ' · saved to Activity'; }
  function stageLabel(k) { var s = (M.stages || []).find(function (x) { return x.key === k; }); return s ? s.label : k; }
  function stOf(stage, key) { var r = (M.statuses[stage] || []).find(function (x) { return x[0] === key; }); return r ? { key: r[0], label: r[1], color: r[2] } : null; }
  function pill(label, color) { return '<span class="s7pill c-' + esc(color) + '"><i></i>' + esc(label) + '</span>'; }

  function stageCell(s) {
    var r = s.stage7; if (!r) return '<span class="s7of">—</span>';
    ROWS[s.id] = s;
    var bar = (M.stages || []).map(function (x, i) {
      var cls = r.skips.indexOf(x.key) >= 0 ? 'k' : i + 1 < r.stageIndex ? 'd' : i + 1 === r.stageIndex ? 'c' : '';
      return '<i class="' + cls + '"></i>';
    }).join('');
    return '<button type="button" class="s7btn' + (r.canEdit ? '' : ' ro') + '" data-s7stage="' + s.id + '" aria-haspopup="menu" aria-label="Change stage — now ' + esc(r.stageLabel) + '">' + esc(r.stageLabel) + (r.canEdit ? ARROW : '') + '</button>'
      + '<span class="s7bar" aria-hidden="true">' + bar + '</span><span class="s7of">Stage ' + r.stageIndex + ' of ' + r.of + '</span>';
  }
  function statusCell(s) {
    var r = s.stage7; if (!r) return '<span class="s7of">—</span>';
    ROWS[s.id] = s;
    var x = r.status;
    if (r.onHold) {
      return '<button type="button" class="s7btn' + (r.canEdit ? '' : ' ro') + '" data-s7status="' + s.id + '" aria-label="Status — on hold">' + pill('On hold', 'hold') + '</button>'
        + '<span class="s7det" title="' + esc(r.onHold.reason) + '">' + esc(r.onHold.reason) + '</span>'
        + '<span class="s7src">' + I_PEN + 'By ' + esc(r.onHold.by) + ' · ' + esc(day(r.onHold.at)) + '</span>';
    }
    var src = x.source === 'auto' ? '<span class="s7src auto">' + I_AUTO + 'Automatic · from ' + esc(x.from) + '</span>'
      : x.source === 'override' ? '<span class="s7src ovr" title="' + esc(x.note) + '">' + I_PEN + 'Override by ' + esc(x.by) + ' · ' + esc(day(x.at)) + '</span>'
      : '<span class="s7src" title="' + esc(x.note) + '">' + I_PEN + 'Set by ' + esc(x.by || 'Migration') + (x.at ? ' · ' + esc(day(x.at)) : '') + '</span>';
    return '<button type="button" class="s7btn' + (r.canEdit ? '' : ' ro') + '" data-s7status="' + s.id + '" aria-haspopup="menu" aria-label="Change status — now ' + esc(x.label) + '">' + pill(x.label, x.color) + (r.canEdit ? ARROW : '') + '</button>'
      + src + (x.detail ? '<span class="s7det" title="' + esc(x.detail) + '">' + esc(x.detail) + '</span>' : '');
  }

  /* ---------------------------------------------------------------- menus */
  function closeMenu(back) {
    if (!MENU) return;
    var b = MENU.btn; MENU.el.remove(); MENU = null;
    if (back !== false && b && document.body.contains(b)) b.focus();
  }
  function openMenu(btn, items, note) {
    closeMenu(false);
    var el = document.createElement('ul'); el.className = 's7menu'; el.setAttribute('role', 'menu');
    el.innerHTML = (note ? '<li class="note" role="presentation">' + esc(note) + '</li>' : '') + items.map(function (it, i) {
      if (it.sep) return '<li class="sep" role="separator"></li>';
      return '<li role="menuitem" tabindex="-1" data-i="' + i + '"' + (it.disabled ? ' aria-disabled="true"' : '') + '><span class="tk">' + (it.current ? '✓' : '') + '</span>' + esc(it.label) + (it.hint ? '<small>' + esc(it.hint) + '</small>' : '') + '</li>';
    }).join('');
    document.body.appendChild(el);
    var b = btn.getBoundingClientRect();
    var left = Math.min(b.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - el.offsetWidth - 8);
    var top = b.bottom + window.scrollY + 4;
    if (b.bottom + el.offsetHeight + 10 > window.innerHeight && b.top - el.offsetHeight - 4 > 0) top = b.top + window.scrollY - el.offsetHeight - 4;
    el.style.left = Math.max(8, left) + 'px'; el.style.top = top + 'px';
    MENU = { el: el, btn: btn, items: items };
    var live = function () { return [].slice.call(el.querySelectorAll('li[data-i]:not([aria-disabled="true"])')); };
    var focusAt = function (n) { var L = live(); if (!L.length) return; var x = L[(n + L.length) % L.length]; L.forEach(function (li) { li.classList.remove('f'); }); x.classList.add('f'); x.focus(); };
    var cur = live().findIndex(function (li) { return li.querySelector('.tk').textContent; });
    focusAt(cur >= 0 ? cur : 0);
    el.addEventListener('click', function (e) {
      var li = e.target.closest('li[data-i]'); if (!li || li.getAttribute('aria-disabled') === 'true') return;
      var it = items[Number(li.dataset.i)]; closeMenu(false);
      var p = it.go(); if (p && typeof p.catch === 'function') p.catch(function () { /* the message is already shown */ });
    });
    el.addEventListener('keydown', function (e) {
      var L = live(), i = L.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); focusAt(i + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); focusAt(i - 1); }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (document.activeElement && document.activeElement.dataset.i != null) document.activeElement.click(); }
      else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeMenu(); }
    });
  }
  document.addEventListener('mousedown', function (e) { if (MENU && !e.target.closest('.s7menu') && !e.target.closest('[data-s7stage],[data-s7status]')) closeMenu(false); }, true);

  function viewOnly(r) { CFG.toast(r.closed ? 'View only — the file is closed. Set it back to “File open” to change the stage.' : 'View only — ' + (r.holderName ? r.holderName + '’s' : 'somebody else’s') + ' student. Ask an admin or the counsellor.'); }

  function stageMenu(btn, s) {
    var r = s.stage7;
    if (!r.canEdit) return viewOnly(r);
    var next = null;
    for (var i = r.stageIndex; i < M.stages.length; i++) if (r.skips.indexOf(M.stages[i].key) < 0) { next = M.stages[i].key; break; }
    var items = M.stages.map(function (x, i) {
      var idx = i + 1, skipped = r.skips.indexOf(x.key) >= 0, back = idx < r.stageIndex;
      return { label: idx + ' · ' + x.label, current: idx === r.stageIndex,
        disabled: skipped || (back && !r.canMoveBack), hint: skipped ? 'not in package' : back && !r.canMoveBack ? 'admin only' : '',
        go: function () {
          if (idx === r.stageIndex) return;
          if (x.key === next) return send(s, '/stage', { to: x.key }, stageSaid(x.key));
          dialog(s, { title: back ? 'Move back to ' + x.label + '?' : 'Skip ahead to ' + x.label + '?', from: [r.stageLabel, 'grey'], to: [x.label, 'blue'],
            msg: back ? 'Moving a file back is for admins. The status restarts in that stage.' : 'This skips ' + (idx - r.stageIndex - 1) + ' stage' + (idx - r.stageIndex - 1 === 1 ? '' : 's') + '. The status restarts in ' + x.label + '.',
            fields: [{ k: 'reason', label: 'Reason', type: 'textarea', req: true }],
            save: function (v) { return send(s, '/stage', { to: x.key, reason: v.reason }, stageSaid(x.key)); } });
        } };
    });
    items.push({ sep: true });
    items.push(r.onHold
      ? { label: 'Resume the file', go: function () { return send(s, '/hold', { on: false }, 'File resumed · saved to Activity'); } }
      : { label: 'Put on hold…', go: function () {
          dialog(s, { title: 'Put the file on hold?', from: [r.status.label, r.status.color], to: ['On hold', 'hold'], msg: 'The stage and status stay as they are; the list shows On hold and the reason.',
            fields: [{ k: 'reason', label: 'Reason', type: 'textarea', req: true }],
            save: function (v) { return send(s, '/hold', { on: true, reason: v.reason }, 'File put on hold · saved to Activity'); } });
        } });
    openMenu(btn, items);
  }

  function statusMenu(btn, s) {
    var r = s.stage7;
    if (!r.canEdit) return viewOnly(r);
    if (r.onHold) return CFG.toast('Resume the file first.');
    var stage = r.stageKey, S = M.stages.find(function (x) { return x.key === stage; }), list = M.statuses[stage] || [];
    var ends = M.ends[stage];
    var items = list.map(function (x) {
      return { label: x[1], current: x[0] === r.status.key, hint: x[0] === ends ? 'ends the stage' : '',
        go: function () { return pickStatus(s, x[0]); } };
    });
    if (S.auto && r.status.source === 'override') { items.push({ sep: true }); items.push({ label: CFG.autoLabel || 'Return to automatic', go: function () { return send(s, '/stage-status', { status: 'auto' }, 'Status returned to automatic · saved to Activity'); } }); }
    openMenu(btn, items, S.auto ? 'Automatic — Glovels fills this in from ' + S.from + '. Picking a status here overrides it and is recorded.' : '');
  }

  function pickStatus(s, key) {
    var r = s.stage7, stage = r.stageKey, S = M.stages.find(function (x) { return x.key === stage; }), meta = stOf(stage, key);
    var from = [r.status.label, r.status.color], to = [meta.label, meta.color];
    var saved = S.label + ' → ' + meta.label + ' · saved to Activity';
    var nextKey = null;
    for (var i = r.stageIndex; i < M.stages.length; i++) if (r.skips.indexOf(M.stages[i].key) < 0) { nextKey = M.stages[i].key; break; }
    if (S.auto) {
      if (key === r.status.key && r.status.source !== 'override') return;
      var f = [{ k: 'reason', label: 'Reason for overriding', type: 'textarea', req: true }];
      if (key === M.ends[stage] && nextKey) f.push({ k: 'move', type: 'check', label: 'Move to the next stage · ' + stageLabel(nextKey), checked: CFG.moveDefault !== false });
      return dialog(s, { title: 'Override the automatic status?', from: from, to: to, msg: 'Glovels fills this in from ' + S.from + '. Your choice stays until you return it to automatic.', fields: f,
        save: function (v) { return send(s, '/stage-status', { status: key, reason: v.reason, moveToNextStage: !!v.move }, saved); } });
    }
    var need = function (cfg) { return dialog(s, Object.assign({ from: from, to: to }, cfg)); };
    var uni = { k: 'progId', label: 'University', type: 'uni', req: true };
    var note = { k: 'note', label: 'Note', type: 'textarea' };
    var go = function (body) { return send(s, '/stage-status', Object.assign({ status: key }, body), saved); };
    if (stage === 'applying' && key === 'action') return need({ title: 'Action needed', fields: [uni, { k: 'request', label: 'What it asked for', type: 'select', options: M.requests, req: true }, note],
      save: function (v) { return go({ details: { progId: v.progId, request: v.request }, note: v.note }); } });
    if (stage === 'applying' && key === 'submitted') return need({ title: 'Submitted', fields: [note, { k: 'move', type: 'check', label: 'All applications are out — also move to stage 6 · Offers', checked: false }],
      save: function (v) { return go({ note: v.note, moveToNextStage: !!v.move }); } });
    if (stage === 'offers' && key === 'cond') return need({ title: 'Conditional offer', fields: [uni, { k: 'conditions', label: 'Conditions (one per line)', type: 'textarea', req: true }, { k: 'deadline', label: 'Conditions must be met by', type: 'date', req: true }, note],
      save: function (v) { return go({ details: { progId: v.progId, conditions: v.conditions.split('\n'), deadline: v.deadline }, note: v.note }); } });
    if (stage === 'offers' && key === 'uncond') return need({ title: 'Unconditional offer', fields: [uni, { k: 'deadline', label: 'Accept or decline by', type: 'date', req: true }, note],
      save: function (v) { return go({ details: { progId: v.progId, deadline: v.deadline }, note: v.note }); } });
    if (stage === 'offers' && key === 'accepted') {
      var f2 = [uni, note];
      if (nextKey) f2.push({ k: 'move', type: 'check', label: 'Move to stage 7 · Visa', checked: CFG.moveDefault !== false });
      return need({ title: 'Offer accepted', fields: f2, msg: nextKey ? 'The chosen university is marked as the offer taken; any other open offer is marked withdrawn.' : 'The package ends here — close the file as Completed from the Closed list.',
        save: function (v) { return go({ details: { progId: v.progId }, note: v.note, moveToNextStage: nextKey ? !!v.move : false }); } });
    }
    if (stage === 'offers' && key === 'rejected') return need({ title: 'All rejected', fields: [note], msg: 'Open offers and submitted applications are marked rejected. The file shows as Blocked until a new plan is agreed.',
      save: function (v) { return go({ note: v.note }); } });
    if (stage === 'visa' && key === 'booked') return need({ title: 'Appointment booked', fields: [{ k: 'appointmentAt', label: 'Appointment date', type: 'date', req: true }, { k: 'centre', label: 'Centre', type: 'select', options: M.centres, req: true }, note],
      save: function (v) { return go({ details: { appointmentAt: v.appointmentAt, centre: v.centre }, note: v.note }); } });
    if (stage === 'visa' && key === 'more') return need({ title: 'More documents asked', fields: [{ k: 'requested', label: 'What the embassy asked for', type: 'textarea', req: true }, note],
      save: function (v) { return go({ details: { requested: v.requested }, note: v.note }); } });
    if (stage === 'visa' && key === 'refused') return need({ title: 'Visa refused', fields: [{ k: 'reason', label: 'Reason', type: 'textarea', req: true }],
      save: function (v) { return go({ details: { reason: v.reason }, reason: v.reason }); } });
    if (stage === 'visa' && key === 'approved') return need({ title: 'Visa approved', fields: [note], msg: 'The journey ends here — close the file as Completed from the Closed list.', ok: true,
      save: function (v) { return go({ note: v.note }); } });
    if (key === r.status.key) return;
    return go({});
  }

  /* --------------------------------------------------------------- dialog */
  function dialog(s, cfg) {
    var d = document.getElementById('s7Dlg');
    if (!d) { d = document.createElement('dialog'); d.id = 's7Dlg'; document.body.appendChild(d); }
    var back = document.activeElement;
    var needUni = cfg.fields.some(function (f) { return f.type === 'uni'; });
    var field = function (f) {
      var id = 's7f_' + f.k;
      if (f.type === 'check') return '<label class="chk"><input type="checkbox" id="' + id + '"' + (f.checked ? ' checked' : '') + '> ' + esc(f.label) + '</label>';
      var lab = '<label for="' + id + '">' + esc(f.label) + (f.req ? ' <i>*</i>' : '') + '</label>';
      if (f.type === 'textarea') return lab + '<textarea id="' + id + '" maxlength="1000"></textarea>';
      if (f.type === 'date') return lab + '<input type="date" id="' + id + '">';
      if (f.type === 'select') return lab + '<select id="' + id + '"><option value="">Choose…</option>' + f.options.map(function (o) { return '<option>' + esc(o) + '</option>'; }).join('') + '</select>';
      if (f.type === 'uni') return lab + '<select id="' + id + '"><option value="">Loading the student’s universities…</option></select>';
      return lab + '<input type="text" id="' + id + '">';
    };
    d.innerHTML = '<form><div class="h"><h3>' + esc(cfg.title) + '</h3><div class="ft">' + pill(cfg.from[0], cfg.from[1]) + '<span class="to">→</span>' + pill(cfg.to[0], cfg.to[1]) + '</div>'
      + '<span class="by">by ' + esc(CFG.meName || 'you') + ' · ' + esc(s.name) + '</span></div>'
      + '<div class="b">' + cfg.fields.map(field).join('') + (cfg.msg ? '<p class="msg' + (cfg.ok ? ' ok' : '') + '">' + esc(cfg.msg) + '</p>' : '') + '<p class="err" hidden></p></div>'
      + '<div class="f"><button type="button" class="x">Cancel</button><button type="button" class="pri go">Save</button></div></form>';
    d.dataset.sid = String(s.id);
    if (needUni) {
      fetch('/api/staff/student/' + s.id + '/stage', { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (j) {
        var sel = d.querySelector('#s7f_progId'); if (!sel || d.dataset.sid !== String(s.id)) return;
        var us = (j.row && j.row.universities) || [];
        sel.innerHTML = '<option value="">' + (us.length ? 'Choose…' : 'No university on the student’s list') + '</option>' + us.map(function (u) { return '<option value="' + esc(u.progId) + '">' + esc(u.university + (u.program ? ' — ' + u.program : '')) + '</option>'; }).join('');
      }).catch(function () {});
    }
    var close = function () { if (d.open) d.close(); if (back && document.body.contains(back)) back.focus(); };
    /* Enter in a field is Save, never a silent close. */
    d.querySelector('form').onsubmit = function (e) { e.preventDefault(); d.querySelector('.go').click(); };
    d.querySelector('.x').onclick = close;
    d.oncancel = function (e) { e.preventDefault(); close(); };
    d.querySelector('.go').onclick = function () {
      var v = {}, bad = null;
      cfg.fields.forEach(function (f) {
        var el = d.querySelector('#s7f_' + f.k); if (!el) return;
        el.classList.remove('bad');
        v[f.k] = f.type === 'check' ? el.checked : String(el.value || '').trim();
        if (f.req && !v[f.k]) { el.classList.add('bad'); if (!bad) bad = el; }
      });
      if (bad) { var e1 = d.querySelector('.err'); e1.textContent = 'Fill in the highlighted ' + (d.querySelectorAll('.bad').length === 1 ? 'field' : 'fields') + '.'; e1.hidden = false; bad.focus(); return; }
      var btn = d.querySelector('.go'); btn.disabled = true;
      Promise.resolve(cfg.save(v)).then(function () { close(); }).catch(function (er) {
        btn.disabled = false; var e2 = d.querySelector('.err'); e2.textContent = er.message; e2.hidden = false;
        if (er.field) { var el = d.querySelector('#s7f_' + er.field); if (el) { el.classList.add('bad'); el.focus(); } }
      });
    };
    d.showModal();
    var firstIn = d.querySelector('textarea,select,input'); if (firstIn) firstIn.focus();
  }

  /* ----------------------------------------------------------------- save */
  function send(s, path, body, said) {
    body = Object.assign({ v: s.stage7 ? s.stage7.v : undefined }, body);
    return fetch('/api/staff/student/' + s.id + path, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.error || 'That did not save.'); e.field = j.field; e.conflict = j.conflict; throw e; } return j; }); })
      .then(function (j) {
        if (j.unchanged) return j;
        s.stage7 = j.row; CFG.onRow(s.id, j.row);
        var msg = said + (j.endsHere ? ' — ' + j.endsHere : '') + (j.warning ? ' — ' + j.warning : '');
        CFG.toast(msg, j.changeId ? function () { undo(s, j.changeId); } : null);
        return j;
      })
      .catch(function (er) { if (er.conflict || !document.getElementById('s7Dlg') || !document.getElementById('s7Dlg').open) CFG.toast(er.message); throw er; });
  }
  function undo(s, changeId) {
    fetch('/api/staff/student/' + s.id + '/undo', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changeId: changeId }) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'That did not undo.'); return j; }); })
      .then(function (j) { s.stage7 = j.row; CFG.onRow(s.id, j.row); CFG.toast('Change undone · saved to Activity'); })
      .catch(function (er) { CFG.toast(er.message); });
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-s7stage],[data-s7status]');
    if (!b || !M) return;
    e.preventDefault(); e.stopPropagation();
    var id = b.dataset.s7stage || b.dataset.s7status, s = ROWS[id];
    if (!s || !s.stage7) return;
    if (MENU && MENU.btn === b) return closeMenu();
    if (b.dataset.s7stage) stageMenu(b, s); else statusMenu(b, s);
  }, true);

  window.GlvS7 = {
    init: function (cfg) { CFG = cfg; M = cfg.model; },
    ready: function () { return !!M; },
    stageCell: stageCell, statusCell: statusCell, register: function (s) { ROWS[s.id] = s; },
    stageLabel: function (k) { return M ? stageLabel(k) : k; },
    /* Patch 347: the file's "Move to <next stage>" button. */
    moveTo: function (id, key) { var s = ROWS[id]; if (!s || !s.stage7) return Promise.reject(new Error('Not ready')); return send(s, '/stage', { to: key }, stageSaid(key)); },
    model: function () { return M; },
  };
})();
