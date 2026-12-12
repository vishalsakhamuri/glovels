/*
 * Patch 360: the letters Glovels wrote, once a reviewer approved them —
 * one card each, under the SOP and LOR drafts. Read here, in the browser:
 * no download, print, edit or comment. Questions go to the counsellor.
 */
(function () {
  var KIND = window.__LETTERS_KIND || 'student';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var day = function (iso) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? Number(m[3]) + ' ' + MON[Number(m[2]) - 1] : ''; };
  function css() {
    if (document.getElementById('lcCss')) return;
    var s = document.createElement('style'); s.id = 'lcCss';
    s.textContent = '.lc-cards{display:grid;gap:10px}'
      + '.lc-card{display:flex;gap:14px;align-items:center;flex-wrap:wrap;padding:14px 16px;border:1px solid var(--line,#e6e2d7);border-radius:14px;background:#fff}'
      + '.lc-card .i{flex:none;width:40px;height:40px;border-radius:11px;display:grid;place-items:center;background:#eef3fb;color:#1a4fb4;font:800 11px/1 var(--sans,inherit)}'
      + '.lc-card .t{flex:1;min-width:220px}.lc-card b{display:block;font:700 14px/1.4 var(--sans,inherit);color:var(--navy-900,#0b1e31)}'
      + '.lc-card span{display:block;font-size:12.8px;color:var(--muted,#5b6b7e);margin-top:2px}.lc-card .chg{color:#8a5a00}.lc-card .fin{color:#14603a;font-weight:700}'
      + '.lc-w{position:fixed;inset:0;z-index:2000;background:rgba(11,30,49,.55);display:flex;align-items:stretch;justify-content:center;padding:18px}'
      + '.lc-v{background:#eceef3;border-radius:16px;width:min(860px,100%);display:flex;flex-direction:column;overflow:hidden}'
      + '.lc-h{display:flex;align-items:center;gap:10px;padding:12px 16px;background:#0b1e31;color:#fff;font:700 14px/1.3 var(--sans,inherit)}.lc-h span{flex:1}'
      + '.lc-h button{border:0;background:rgba(255,255,255,.14);color:#fff;border-radius:9px;width:34px;height:34px;font-size:15px;cursor:pointer}'
      + '.lc-b{flex:1;overflow:auto;padding:18px;-webkit-user-select:text;user-select:text}'
      + '.lc-paper{background:#fff;border-radius:6px;box-shadow:0 10px 30px -16px rgba(11,30,49,.5);padding:34px 40px;max-width:720px;margin:0 auto;font:400 15px/1.75 Georgia,serif;color:#1d2433}.lc-paper p{margin:0 0 12px}'
      + '.lc-frame{width:100%;height:100%;min-height:70vh;border:0;background:#fff;border-radius:6px}'
      + '.lc-f{padding:12px 16px;background:#fff;font:600 13px/1.5 var(--sans,inherit);color:#0b1e31;border-top:1px solid #e1e5ec}.lc-f a{color:#1a4fb4}'
      + '@media print{.lc-w{display:none!important}}';
    document.head.appendChild(s);
  }
  function line(c) {
    var unis = c.unis && c.unis.length ? ' for ' + c.unis.join(', ') : '';
    if (c.state === 'final') return '<span class="fin">Final' + (c.inDocuments ? ' · in ' + (KIND === 'partner' ? 'their' : 'your') + ' Documents' : '') + '</span>';
    var bits = ['version ' + c.version, c.updatedAt ? 'Updated ' + day(c.updatedAt) : 'shared ' + day(c.sharedAt)];
    if (c.state === 'changing') return '<span>' + esc(bits.join(' · ')) + '</span><span class="chg">' + (KIND === 'partner' ? 'Glovels is making the changes the student asked for' : 'Your counsellor is making the changes you asked for') + '</span>';
    if (c.state === 'recommender') return '<span>' + esc(bits.join(' · ')) + ' · with the recommender to sign</span>';
    return '<span>Ready to read · ' + esc(bits.join(' · ')) + '</span>';
  }
  function cardsHtml(cards) {
    return '<div class="lc-cards" id="lcCards">' + cards.map(function (c) {
      return '<div class="lc-card" data-lccard="' + esc(c.id) + '"><span class="i" aria-hidden="true">' + esc({ sop: 'SOP', ml: 'ML', lor: 'LOR', cv: 'CV' }[c.type] || '') + '</span>'
        + '<div class="t"><b>' + esc(c.what + (c.unis && c.unis.length ? ' for ' + c.unis.join(', ') : '')) + '</b>' + line(c) + '</div>'
        + '<button type="button" class="btn btn-primary btn-sm" data-lcview="' + esc(c.id) + '">View</button></div>';
    }).join('') + '</div>';
  }
  function open(id) {
    var base = KIND === 'partner' ? '/api/partner/letters/' : '/api/letters/';
    fetch(base + id + '/view', { credentials: 'same-origin' }).then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Not available'); return d; }); }).then(function (d) {
      var w = document.createElement('div'); w.className = 'lc-w'; w.id = 'lcView'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-label', d.what);
      var body = d.paras ? '<div class="lc-paper">' + d.paras.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') + '</div>'
        : d.pdf ? '<iframe class="lc-frame" title="' + esc(d.what) + '" src="' + base + id + '/pdf#toolbar=0&navpanes=0"></iframe>'
        : '<p style="text-align:center;color:#5b6b7e">This one cannot be shown here yet. ' + (KIND === 'partner' ? 'Ask your Glovels contact for a copy.' : 'Ask your counsellor for a copy.') + '</p>';
      w.innerHTML = '<div class="lc-v"><div class="lc-h"><span>' + esc(d.what + ' · version ' + d.version) + '</span><button type="button" data-lcclose aria-label="Close">✕</button></div>'
        + '<div class="lc-b" oncontextmenu="return false">' + body + '</div>'
        + '<div class="lc-f">Questions or changes? ' + (KIND === 'partner' ? 'Tell your Glovels contact.' : '<a href="messages.html">Message your counsellor.</a>') + '</div></div>';
      document.body.appendChild(w);
      w.querySelector('[data-lcclose]').focus();
      w.addEventListener('click', function (e) { if (e.target === w || e.target.closest('[data-lcclose]')) w.remove(); });
      w.addEventListener('keydown', function (e) { if (e.key === 'Escape') w.remove(); if ((e.ctrlKey || e.metaKey) && /^[ps]$/i.test(e.key)) e.preventDefault(); });
    }).catch(function (e) { var c = document.querySelector('[data-lccard="' + id + '"] .t'); if (c) c.insertAdjacentHTML('beforeend', '<span class="chg">' + esc(e.message) + '</span>'); });
  }
  document.addEventListener('click', function (e) { var b = e.target.closest('[data-lcview]'); if (b) { e.preventDefault(); open(b.dataset.lcview); } });
  window.GlvLetterCards = { css: css, html: cardsHtml, open: open };
})();
