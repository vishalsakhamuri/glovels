/*
 * Patch 347: THE STUDENT FILE, REBUILT (counsellor.html → a student).
 *
 * Reads in three steps: who the student is (the band), what to do next (the
 * stepper, stage and status, the pending line, the journey), and where
 * everything is (the navigation deck and the sections). Every field, button
 * and sentence of the old page is kept; four things behave differently:
 *
 *   - the status follows the stage (the seven-stage model of the Students
 *     list, drawn from the same `stage7` row the list reads);
 *   - Query asks for a reason and a message, which the student reads;
 *   - a file opens in a preview pane beside the list, not in a new tab;
 *   - the tabs read Their file, Comments, Tasks, Activity, Conversation.
 *
 * counsellor.html builds the page skeleton with the pieces this file returns
 * (band, deck, profile, documents shell, section heads) and calls
 * GlvFile.mount(record) once it is in the page. Everything a document action
 * changes is redrawn from the server's answer (docs, readiness, visaReady,
 * stage7, standing) — the page never works the status out itself.
 *
 * Everything people typed — names, notes, file names, query messages — goes
 * through esc() and is shown as text.
 */
(function () {
  'use strict';
  if (window.GlvFile) return;

  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var H = {};          /* hooks from the page: onStage7(row), toast(msg, bad), list() */
  var R = null;        /* the open record (the page's CASE) */
  var ST = { sid: null, filter: null, groups: {}, ev: {}, pane: null, q: null, busy: {} };

  /* ------------------------------------------------------------------ look */
  var css = ''
    + ':root{--sf-navy:#14213d;--sf-gold:#e3b23c;--sf-line:#e3e8ef;--sf-mut:#5d6877}.sf{font-family:var(--sans,inherit);color:#13203a}'
    + '.sf *{box-sizing:border-box}'
    + '.sf :focus-visible{outline:3px solid #1a4fb4;outline-offset:2px;border-radius:8px}'
    + '.sf-band{display:flex;gap:16px;align-items:center;flex-wrap:wrap;background:var(--sf-navy);color:#fff;border-radius:18px;padding:16px 18px}'
    + '.sf-av{flex:none;width:52px;height:52px;border-radius:50%;display:grid;place-items:center;background:var(--sf-gold);color:var(--sf-navy);font:800 18px/1 var(--sans,inherit)}'
    + '.sf-who{flex:1 1 320px;min-width:0}.sf-who h3{margin:0;font:800 19px/1.25 var(--sans,inherit);color:#fff;overflow-wrap:anywhere}'
    + '.sf-meta{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:6px;font:600 12.6px/1.5 var(--sans,inherit);color:#d9e0ec}'
    + '.sf-meta b{color:#fff;font-weight:700}.sf-meta .sf-ref{color:#f3d58e}'
    + '.sf-copy{display:inline-flex;align-items:center;gap:5px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.06);color:#fff;border-radius:8px;padding:3px 8px;font:600 12.4px/1.4 var(--sans,inherit);cursor:pointer;max-width:100%;overflow-wrap:anywhere;text-align:left}'
    + '.sf-copy:hover{background:rgba(255,255,255,.14)}'
    + '.sf-right{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-left:auto}'
    + '.sf-right select{padding:7px 10px;border-radius:9px;border:1px solid rgba(255,255,255,.3);background:#fff;color:var(--sf-navy);font:700 12.4px/1.3 var(--sans,inherit)}'
    + '.sf-fs{display:inline-block;padding:5px 11px;border-radius:999px;background:rgba(255,255,255,.12);font:700 12px/1.4 var(--sans,inherit)}'
    + '.sf-acct{position:relative}.sf-acct>button{border:1px solid rgba(255,255,255,.35);background:transparent;color:#fff;border-radius:9px;padding:7px 12px;font:700 12.4px/1.3 var(--sans,inherit);cursor:pointer}'
    + '.sf-acctm{position:absolute;right:0;top:calc(100% + 6px);z-index:60;min-width:200px;background:#fff;border:1px solid var(--sf-line);border-radius:12px;padding:6px;box-shadow:0 20px 50px -18px rgba(11,30,49,.45)}'
    + '.sf-acctm button{display:block;width:100%;text-align:left;border:0;background:transparent;border-radius:8px;padding:8px 10px;font:600 13px/1.3 var(--sans,inherit);color:#13203a;cursor:pointer}.sf-acctm button:hover,.sf-acctm button:focus-visible{background:#eef3fb}'
    + '#pwOut{margin:10px 0 0 !important}'
    /* stepper */
    + '.sf-step{list-style:none;margin:16px 0 0;padding:0 4px;display:grid;grid-template-columns:repeat(7,minmax(0,1fr))}'
    + '.sf-step li{position:relative;text-align:center;font:600 11.6px/1.3 var(--sans,inherit);color:var(--sf-mut)}'
    + '.sf-step li:not(:first-child)::before{content:"";position:absolute;top:14px;right:50%;width:100%;height:3px;background:var(--sf-line);z-index:0}'
    + '.sf-step li.done::before,.sf-step li.cur::before{background:var(--sf-navy)}'
    + '.sf-dot{position:relative;z-index:1;display:grid;place-items:center;width:30px;height:30px;margin:0 auto 6px;border-radius:50%;border:2px solid #c3ccd8;background:#fff;color:#5d6877;font:800 12.5px/1 var(--sans,inherit)}'
    + '.sf-step li.done .sf-dot{background:var(--sf-navy);border-color:var(--sf-navy);color:#fff}'
    + '.sf-step li.cur .sf-dot{background:var(--sf-gold);border-color:var(--sf-gold);color:var(--sf-navy);animation:sfpulse 2.4s ease-in-out infinite}'
    + '.sf-step li.cur{color:var(--sf-navy);font-weight:800}.sf-step li.skip .sf-dot{border-style:dashed}'
    + '@keyframes sfpulse{0%,100%{box-shadow:0 0 0 0 rgba(227,178,60,.55)}50%{box-shadow:0 0 0 8px rgba(227,178,60,0)}}'
    /* stage and status bar */
    + '.sf-bar{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px 14px;margin:14px 0 0;padding:12px 14px;border:1px solid var(--sf-line);border-radius:14px;background:#fff}'
    + '.sf-pair{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px 12px}'
    + '.sf-ctl{display:grid;gap:4px}.sf-ctl>span{font:700 11.4px/1.2 var(--sans,inherit);color:var(--sf-mut);letter-spacing:.02em}.sf-ctl>span i{font-style:normal;font-weight:600;margin-left:6px;color:#8a95a5}'
    + '.sf-dd{display:inline-flex;align-items:center;gap:8px;border:1px solid #cfd8e5;background:#fff;border-radius:10px;padding:6px 11px 6px 7px;font:700 13.4px/1.3 var(--sans,inherit);color:#13203a;cursor:pointer;max-width:100%}'
    + '.sf-dd:hover{border-color:#94a6c0}.sf-dd.ro{cursor:default;border-color:transparent;background:transparent;padding-left:0}'
    + '.sf-dd .n{display:grid;place-items:center;width:22px;height:22px;border-radius:50%;background:var(--sf-gold);color:var(--sf-navy);font:800 12px/1 var(--sans,inherit)}'
    + '.sf-dd .d{width:9px;height:9px;border-radius:50%;background:currentColor;flex:none}.sf-dd svg{flex:none;opacity:.6}'
    + '.sf-arrow{color:#9aa5b5;padding-bottom:8px}'
    + '.sf-src{font:600 12px/1.4 var(--sans,inherit);color:var(--sf-mut);padding-bottom:8px}.sf-src.auto{color:#14603a}.sf-src.ovr{color:#7a4a00}'
    + '.sf-src small{display:block;font-weight:500;color:#7b8798}'
    + '.sf-ro{font:600 11.6px/1.4 var(--sans,inherit);color:#7a4a00;padding-bottom:8px}'
    + '.c-green .d{color:#1b6e43}.c-blue .d{color:#1d4f9e}.c-amber .d{color:#b9771a}.c-red .d{color:#a8343a}.c-grey .d{color:#7b8798}.c-green-outline .d{color:#3f9a68}.c-hold .d{color:#5b4bc4}'
    /* pending line */
    + '.sf-pend{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:12px 0 0;padding:11px 14px;border-radius:14px;border:1px solid #c9d6f2;background:#eef3fd;font:500 13.4px/1.5 var(--sans,inherit)}'
    + '.sf-pend.gold{border-color:#ecd39a;background:#fdf6e4}'
    + '.sf-pend .tag{display:inline-block;padding:3px 9px;border-radius:999px;background:#d7e3fa;color:#143c8a;font:800 11.2px/1.4 var(--sans,inherit)}'
    + '.sf-pend.sf-closed{border-color:#dde1e7;background:#f4f5f7}.sf-pend.sf-closed .tag{background:#e3e6eb;color:#3d4756}'
    + '.sf-pend.gold .tag{background:#f4dfa6;color:#5c3b00}.sf-pend p{margin:0;flex:1 1 280px;min-width:0}.sf-pend .sf-ph{display:block;margin-top:2px;font:500 12px/1.45 var(--sans,inherit);color:#5d6877}'
    + '.sfd-exc{margin:-6px 0 12px;padding:8px 11px;border-radius:10px;background:#fdf8ea;border:1px solid #ecd9a8;font:600 12.4px/1.5 var(--sans,inherit);color:#5c3b00;overflow-wrap:anywhere}'
    /* journey */
    + '.sf-jr{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px;margin:12px 0 0}'
    + '@media (max-width:1279px){.sf-jr{grid-template-columns:repeat(3,minmax(0,1fr))}}'
    /* Six cards need room: wherever the file column itself is narrow (the list open beside it), two rows of three. */
    + '#sfRoot{container-type:inline-size;container-name:sffile}@container sffile (max-width:900px){.sf-jr{grid-template-columns:repeat(3,minmax(0,1fr))}}@container sffile (max-width:560px){.sf-jr{grid-template-columns:repeat(2,minmax(0,1fr))}}'
    + '.sf-card{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 6px;align-content:start;text-align:left;padding:10px 11px;border:1px solid var(--sf-line);border-radius:14px;background:#fff;cursor:pointer;font:inherit;color:inherit;min-width:0}'
    + '.sf-card:hover{border-color:#b8c5d8}.sf-card.now{border-color:var(--sf-gold);background:#fffaf0;box-shadow:inset 0 0 0 1px var(--sf-gold)}'
    + '.sf-card .t{grid-column:1/-1;grid-row:2;display:flex;gap:6px;align-items:center;font:800 12.4px/1.3 var(--sans,inherit);color:#13203a;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.sf-card .t svg{flex:none}'
    + '.sf-card .l{grid-column:1/-1;grid-row:1;font:700 10.4px/1.4 var(--sans,inherit);letter-spacing:.06em;text-transform:uppercase;color:#7b8798}'
    + '.sf-card.now .l{color:#7a4a00}.sf-card .v{grid-column:1;font:800 19px/1.2 var(--sans,inherit);color:#13203a;margin-top:4px}.sf-card .v.ok{color:#14603a}'
    + '.sf-card .s{grid-column:1/-1;font:500 11.8px/1.4 var(--sans,inherit);color:var(--sf-mut);overflow-wrap:anywhere}'
    + '.sf-card .v{grid-row:3}.sf-card .r{grid-column:2;grid-row:3;align-self:center}.sf-card .s{grid-row:4}'
    /* deck */
    + '@media (max-width:980px){.sf-deck{position:static !important}.sf-lt{display:none !important}}'
    + '.sf-deck{position:sticky;top:var(--sf-top,0px);z-index:30;margin:14px 0 14px;padding:6px;border:1px solid var(--sf-line);border-radius:16px;background:#fff;box-shadow:0 10px 24px -20px rgba(11,30,49,.5)}'
    + '.sf-deck .tabs{display:flex;flex-wrap:wrap;gap:4px;margin:0 !important;border:0 !important;padding:0}'
    + '.sf-deck .tab{display:inline-flex;align-items:center;gap:6px;border:0;background:transparent;border-radius:999px;padding:7px 13px;font:700 13px/1.3 var(--sans,inherit);color:#33415a;cursor:pointer}'
    + '.sf-deck .tab .ico{color:#7b8798}.sf-deck .tab[aria-selected="true"]{background:var(--sf-navy);color:#fff}.sf-deck .tab[aria-selected="true"] .ico{color:var(--sf-gold)}'
    + '.sf-badge{display:inline-block;padding:1px 7px;border-radius:999px;background:#eef1f5;color:#4d5868;font:800 10.8px/1.6 var(--sans,inherit)}'
    + '.sf-badge.amb{background:#fcf1dc;color:#7a4a00}'
    + '.sf-links{display:flex;flex-wrap:wrap;gap:2px 6px;margin:6px 4px 0;padding-top:6px;border-top:1px solid #eef1f5}'
    + '.sf-links button{display:inline-flex;align-items:center;gap:6px;border:0;background:transparent;padding:6px 8px 7px;font:700 12.4px/1.3 var(--sans,inherit);color:#4d5868;cursor:pointer;border-bottom:2px solid transparent;border-radius:0}'
    + '.sf-links button.on{color:#13203a;border-bottom-color:var(--sf-gold)}'
    /* sections */
    + '.sf-sec{scroll-margin-top:var(--sf-gap,120px);margin:0 0 22px;padding:16px 16px 18px;border:1px solid var(--sf-line);border-radius:16px;background:#fff}'
    + '.sf-sh{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 12px;margin:0 0 12px}'
    + '.sf-sh h3{margin:0;font:800 15.5px/1.3 var(--sans,inherit);color:#13203a}.sf-sh .c{font:600 12.4px/1.4 var(--sans,inherit);color:var(--sf-mut)}'
    + '.sf-sh .b{margin-left:auto;display:flex;flex-wrap:wrap;gap:8px}'
    + '.sf-empty{display:flex;gap:12px;align-items:center;padding:12px 14px;border:1px dashed #d3dbe6;border-radius:12px;background:#fafbfd;font:500 13px/1.55 var(--sans,inherit);color:var(--sf-mut)}'
    + '.sf-empty .i{flex:none;width:38px;height:38px;border-radius:10px;display:grid;place-items:center;background:#eef3fb;color:#1d4f9e}'
    /* profile */
    + '.sf-prof{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 28px;margin:0;padding:0;list-style:none}'
    + '.sf-prof li{display:flex;gap:12px;align-items:baseline;padding:8px 0;border-bottom:1px solid #eef1f5;min-width:0}'
    + '.sf-prof li>span{flex:0 0 96px;font:600 12.4px/1.4 var(--sans,inherit);color:var(--sf-mut)}'
    + '.sf-prof li>b{flex:1;min-width:0;font:700 13px/1.45 var(--sans,inherit);color:#13203a;overflow-wrap:anywhere}.sf-prof li>b.no{color:#8a95a5;font-weight:500}'
    + '.sf-mini{border:0;background:transparent;color:#1d4f9e;font:700 11.6px/1 var(--sans,inherit);cursor:pointer;padding:3px 4px;border-radius:6px}'
    /* documents */
    + '.sfd-sum{margin:-6px 0 12px;font:600 12.8px/1.5 var(--sans,inherit);color:var(--sf-mut)}'
    + '.sfd-filters{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 12px}'
    + '.sfd-filters button{border:1px solid #d3dbe6;background:#fff;border-radius:999px;padding:5px 12px;font:700 12.4px/1.3 var(--sans,inherit);color:#33415a;cursor:pointer}'
    + '.sfd-filters button[aria-pressed="true"]{background:var(--sf-navy);border-color:var(--sf-navy);color:#fff}'
    + '.sfd-filters button i{font-style:normal;margin-left:5px;opacity:.8}'
    + '.sfd-g{border:1px solid var(--sf-line);border-radius:14px;margin:0 0 10px;overflow:hidden}'
    + '.sfd-gh{display:flex;width:100%;align-items:center;gap:10px;flex-wrap:wrap;border:0;background:#f6f8fb;padding:10px 14px;text-align:left;font:800 13.2px/1.3 var(--sans,inherit);color:#13203a;cursor:pointer}'
    + '.sfd-gh small{font:600 12px/1.4 var(--sans,inherit);color:var(--sf-mut)}.sfd-gh svg{flex:none;transition:transform .15s}.sfd-gh[aria-expanded="false"] svg{transform:rotate(-90deg)}'
    + '.sfd-row{display:grid;grid-template-columns:minmax(150px,1.05fr) minmax(0,2.3fr) auto;gap:8px 14px;align-items:start;padding:12px 14px;border-top:1px solid #eef1f5}'
    + '.sfd-row.flash{box-shadow:inset 0 0 0 3px #1a4fb4}'
    + '.sfd-doc b{display:block;font:700 13.2px/1.35 var(--sans,inherit);color:#13203a;overflow-wrap:anywhere}'
    + '.sfd-doc .rq{display:inline-block;margin:3px 0 0;padding:0 6px;border-radius:5px;background:#f1f3f6;color:#4d5868;font:700 10.6px/1.6 var(--sans,inherit);text-transform:uppercase;letter-spacing:.05em}'
    + '.sfd-doc small{display:block;margin-top:3px;font:500 11.6px/1.45 var(--sans,inherit);color:var(--sf-mut)}'
    + '.sfd-file{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:flex-start;padding:2px 0 8px}.sfd-file+.sfd-file{border-top:1px dashed #e8edf3;padding-top:8px}'
    + '.sfd-tile{flex:none;display:grid;place-items:center;width:34px;height:38px;border-radius:7px;background:#fbe8e6;color:#9a2a2f;font:800 10px/1 var(--sans,inherit)}.sfd-tile.img{background:#e8effb;color:#1d4f9e}.sfd-tile.oth{background:#eef1f5;color:#4d5868}'
    + '.sfd-fm{flex:1 1 180px;min-width:0}'
    + '.sfd-fn{display:inline;border:0;background:transparent;padding:0;text-align:left;font:700 13px/1.4 var(--sans,inherit);color:#1d4f9e;cursor:pointer;text-decoration:underline;text-underline-offset:2px;overflow-wrap:anywhere;white-space:pre-wrap}'
    + '.sfd-fm small{display:block;font:500 11.6px/1.45 var(--sans,inherit);color:var(--sf-mut)}'
    + '.sfd-q{display:block;margin-top:4px;padding:5px 8px;border-radius:8px;background:#f2eefc;color:#4b2f93;font:600 11.8px/1.45 var(--sans,inherit);overflow-wrap:anywhere;white-space:pre-wrap}'
    + '.sfd-q em{display:block;font-style:normal;font-weight:500;color:#3d2a73}'
    + '.sfd-acts{display:flex;flex-wrap:wrap;gap:6px;margin-left:auto}'
    + '.sfd-acts button,.sf-btn{display:inline-flex;align-items:center;gap:5px;border:1px solid #cfd8e5;background:#fff;border-radius:9px;padding:5px 10px;font:700 12.2px/1.3 var(--sans,inherit);color:#13203a;cursor:pointer;white-space:nowrap}'
    + '.sfd-acts button:hover,.sf-btn:hover{border-color:#94a6c0}.sfd-acts button:disabled,.sf-btn:disabled{opacity:.5;cursor:default}'
    + '.sfd-acts .acc,.sf-btn.acc{background:#1b6e43;border-color:#1b6e43;color:#fff}.sfd-acts .rm,.sf-btn.rm{color:#9a2a2f}'
    + '.sf-btn.pri{background:var(--sf-navy);border-color:var(--sf-navy);color:#fff}'
    + '.sfd-none{font:500 12.6px/1.5 var(--sans,inherit);color:var(--sf-mut);padding:6px 0}'
    + '.sfd-bad{flex-basis:100%;font:600 11.4px/1.4 var(--sans,inherit);color:#9a2a2f}'
    + '.sfd-fs{font:700 10.8px/1.4 var(--sans,inherit);color:#14603a}'
    + '.sfd-ev{margin-top:2px;border:0;background:transparent;padding:2px 0;font:700 11.8px/1.4 var(--sans,inherit);color:#33415a;cursor:pointer}'
    + '.sfd-evl{list-style:none;margin:4px 0 0;padding:6px 10px;border-radius:10px;background:#f6f8fb}.sfd-evl li{padding:3px 0;font:500 11.8px/1.45 var(--sans,inherit);color:var(--sf-mut)}'
    + '.sfd-evl .sfd-fn{font-size:12px}'
    + '.sfd-busy{font:700 11.8px/1.4 var(--sans,inherit);color:#1d4f9e}'
    + '.sfd-nil{padding:12px 14px;border-top:1px solid #eef1f5;font:500 12.6px/1.5 var(--sans,inherit);color:var(--sf-mut)}'
    + '.sfp{display:inline-flex;align-items:center;gap:6px;padding:2px 10px 2px 8px;border-radius:999px;font:700 12px/1.6 var(--sans,inherit);white-space:nowrap}.sfp i{width:7px;height:7px;border-radius:50%;background:currentColor}'
    + '.sfp.review{background:#fcf1dc;color:#7a4a00}.sfp.queried{background:#efe9fb;color:#4b2f93}.sfp.verified{background:#e3f3ea;color:#14603a}.sfp.missing{background:#fbe8e6;color:#9a2a2f}.sfp.none,.sfp.early{background:#eef1f5;color:#4d5868}'
    + '.sfd-up{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 12px;padding:10px 12px;border-radius:12px;background:#f6f8fb;border:1px solid var(--sf-line)}'
    + '#sfs-docs select{max-width:100%}.sf-sec{min-width:0;max-width:100%}'
    + '.sfd-up select{padding:7px 9px;border:1px solid #cfd8e5;border-radius:9px;font:600 12.6px/1.3 var(--sans,inherit);max-width:100%}'
    + '@media (max-width:1099px){.sfd-row{grid-template-columns:minmax(0,1fr) auto}.sfd-row .sfd-files{grid-column:1/-1;grid-row:2}.sf-prof{grid-template-columns:minmax(0,1fr)}.sf-step li:not(.cur) .lb{display:none}}'
    /* preview pane */
    + '.sfpv-scrim{position:fixed;inset:0;z-index:300;background:rgba(11,30,49,.42);animation:sffade .15s ease-out}'
    + '.sfpv{position:fixed;top:0;right:0;bottom:0;z-index:301;width:min(760px,92vw);display:flex;flex-direction:column;background:#fff;box-shadow:-30px 0 60px -30px rgba(11,30,49,.55);animation:sfslide .2s ease-out;font-family:var(--sans,inherit);color:#13203a}'
    + '@keyframes sfslide{from{transform:translateX(40px);opacity:.4}to{transform:none;opacity:1}}@keyframes sffade{from{opacity:0}to{opacity:1}}'
    + '.sfpv-h{display:flex;gap:12px;align-items:flex-start;padding:16px 18px 10px;border-bottom:1px solid var(--sf-line,#e3e8ef)}'
    + '.sfpv-h h2{margin:0;font:800 16px/1.35 var(--sans,inherit);overflow-wrap:anywhere;white-space:pre-wrap}.sfpv-h small{display:block;margin-top:3px;font:500 12.2px/1.5 var(--sans,inherit);color:#5d6877}'
    + '.sfpv-x{margin-left:auto;flex:none;width:34px;height:34px;border-radius:9px;border:1px solid #d3dbe6;background:#fff;font:700 18px/1 var(--sans,inherit);cursor:pointer;color:#13203a}'
    + '.sfpv-n{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 18px;border-bottom:1px solid #eef1f5;font:700 12.4px/1.4 var(--sans,inherit);color:#5d6877}.sfpv-n .sp{margin-left:auto;display:flex;gap:6px}'
    + '.sfpv-b{flex:1;min-height:0;background:#f1f3f6;display:flex}.sfpv-b iframe{flex:1;width:100%;height:100%;border:0;background:#fff}'
    + '.sfpv-b .img{flex:1;overflow:auto;padding:12px}.sfpv-b img{display:block;width:100%;height:auto;border-radius:6px;background:#fff}'
    + '.sfpv-dl{margin:auto;padding:24px;text-align:center;font:600 13.4px/1.6 var(--sans,inherit);color:#33415a}.sfpv-dl a{display:inline-block;margin-top:8px;font-weight:800;color:#1d4f9e}'
    + '.sfpv-k{padding:6px 18px;border-top:1px solid #eef1f5;font:600 11.4px/1.5 var(--sans,inherit);color:#7b8798}.sfpv-k kbd{display:inline-block;min-width:18px;padding:0 5px;margin:0 2px;border:1px solid #cfd8e5;border-bottom-width:2px;border-radius:5px;background:#fff;font:700 11px/1.5 ui-monospace,monospace;color:#33415a;text-align:center}'
    + '.sfpv-a{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px 18px;border-top:1px solid var(--sf-line,#e3e8ef)}.sfpv-a .sp{margin-left:auto;display:flex;flex-wrap:wrap;gap:8px}'
    + '.sfpv-a .sfpv-q{flex-basis:100%;margin:0}'
    /* query dialog */
    + '#sfQ{border:0;border-radius:16px;padding:0;width:min(540px,94vw);box-shadow:0 24px 60px -20px rgba(11,30,49,.5);font-family:var(--sans,inherit);color:#13203a}#sfQ::backdrop{background:rgba(11,30,49,.45)}'
    + '#sfQ form{margin:0}#sfQ .h{padding:18px 20px 4px}#sfQ h3{margin:0;font:800 16px/1.35 var(--sans,inherit);overflow-wrap:anywhere}#sfQ .h p{margin:6px 0 0;font:500 12.8px/1.5 var(--sans,inherit);color:#5d6877}'
    + '#sfQ fieldset{border:0;margin:0;padding:10px 20px 0;display:grid;gap:4px}#sfQ legend{padding:0;margin-bottom:4px;font:800 12.6px/1.3 var(--sans,inherit)}'
    + '#sfQ fieldset label{display:flex;gap:8px;align-items:center;padding:5px 8px;border-radius:8px;font:600 13px/1.35 var(--sans,inherit);cursor:pointer}#sfQ fieldset label:hover{background:#f3f6fa}'
    + '#sfQ .m{padding:10px 20px 0}#sfQ .m label{display:block;font:800 12.6px/1.3 var(--sans,inherit);margin-bottom:5px}'
    + '#sfQ textarea{width:100%;min-height:92px;box-sizing:border-box;border:1px solid #cfd8e5;border-radius:10px;padding:9px 11px;font:500 13.2px/1.5 var(--sans,inherit);resize:vertical}#sfQ textarea.bad{border-color:#a8343a;box-shadow:0 0 0 3px rgba(168,52,58,.12)}'
    + '#sfQ .cnt{display:block;text-align:right;margin-top:3px;font:600 11.2px/1.4 var(--sans,inherit);color:#7b8798}#sfQ .err{margin:6px 20px 0;color:#9a2a2f;font:700 12.6px/1.4 var(--sans,inherit)}'
    + '#sfQ .f{display:flex;justify-content:flex-end;gap:8px;padding:14px 20px 18px}'
    /* edit profile dialog */
    + '#sfP{border:0;border-radius:16px;padding:0;width:min(560px,94vw);box-shadow:0 24px 60px -20px rgba(11,30,49,.5);font-family:var(--sans,inherit)}#sfP::backdrop{background:rgba(11,30,49,.45)}'
    + '#sfP form{margin:0;padding:18px 20px}#sfP h3{margin:0 0 4px;font:800 16px/1.3 var(--sans,inherit)}#sfP p{margin:0 0 10px;font:500 12.6px/1.5 var(--sans,inherit);color:#5d6877}'
    + '#sfP .g{display:grid;grid-template-columns:1fr 1fr;gap:10px}#sfP label{display:grid;gap:4px;font:700 12.2px/1.3 var(--sans,inherit)}#sfP input{padding:8px 10px;border:1px solid #cfd8e5;border-radius:9px;font:500 13px/1.4 var(--sans,inherit)}'
    + '#sfP .err{color:#9a2a2f;font:700 12.6px/1.4 var(--sans,inherit);margin:10px 0 0}#sfP .f{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}'
    /* the student list rail */
    + '@media (min-width:981px){.p-cols.aside.sf-rail{grid-template-columns:64px minmax(0,1fr) !important}}'
    + '.sf-lt{flex:none;width:30px;height:30px;display:grid;place-items:center;border:1px solid #d3dbe6;background:#fff;border-radius:8px;cursor:pointer;color:#33415a}'
    + '@media (min-width:981px){.sf-rail .sf-listcard .sf-lh>:not(.sf-lt),.sf-rail .sf-listcard .sf-lf,.sf-rail #casePager,.sf-rail #caseList [data-open]>span:not(:first-child){display:none !important}'
    + '.sf-rail .sf-listcard .sf-lh{justify-content:center;padding:12px 4px !important}.sf-rail #caseList [data-open]{justify-content:center;padding:10px 4px !important}.sf-rail .sf-lt svg{transform:rotate(180deg)}}'
    + '.sf-rowst{display:block;margin-top:5px;font:700 11.6px/1.4 var(--sans,inherit);color:#13203a}'
    /* messages, bottom-left */
    + '.sf-toast{position:fixed;left:20px;bottom:76px;z-index:500;display:flex;align-items:center;gap:12px;max-width:min(440px,calc(100vw - 40px));padding:11px 15px;border-radius:12px;background:#13203a;color:#fff;font:700 13.2px/1.45 var(--sans,inherit);box-shadow:0 18px 44px -18px rgba(11,30,49,.6);opacity:0;transform:translateY(8px);transition:opacity .16s,transform .16s;pointer-events:none}'
    + '.sf-toast.on{opacity:1;transform:none;pointer-events:auto}.sf-toast.bad{background:#7a2118}.sf-toast button{border:0;background:#fff;color:#13203a;border-radius:8px;padding:4px 10px;font:800 12.4px/1.3 var(--sans,inherit);cursor:pointer}'
    + '.sf-sr{position:absolute !important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}'
    /* ===== The prototype's look (glovels-student-file-redesign.html) ===== */
    + '.sf,.sfpv,#sfQ,#sfP,.sf-toast{font-family:Inter,var(--sans,system-ui),sans-serif}'
    + '.sf h3,.sf .sf-card .v,.sf .sf-dot,.sf .sf-av,.sf .sf-dd .n,.sfpv-h h2,#sfQ h3,#sfP h3{font-family:"Plus Jakarta Sans",Inter,var(--sans,system-ui),sans-serif}'
    + '.sf-hdr{background:#fff;border-radius:16px;box-shadow:0 1px 2px rgba(20,33,61,.05),0 14px 36px -22px rgba(20,33,61,.28)}'
    + '.sf-band{border-radius:16px 16px 0 0;padding:22px 24px 20px;background:radial-gradient(circle at 94% -20%,rgba(227,178,60,.24),transparent 36%),radial-gradient(circle at 1px 1px,rgba(255,255,255,.07) 1px,transparent 1.5px) 0 0/18px 18px,linear-gradient(110deg,#14213d 0,#1c2c52 55%,#23356a 100%)}'
    + '.sf-av{width:56px;height:56px;border-radius:16px;background:linear-gradient(135deg,#e3b23c,#c9961f);font-size:18px;box-shadow:0 0 0 3px rgba(255,255,255,.14),0 10px 24px -8px rgba(227,178,60,.6)}'
    + '.sf-who h3{font-size:24px;font-weight:800;letter-spacing:-.4px}'
    + '.sf-meta{gap:7px;align-items:center;margin-top:8px;color:rgba(255,255,255,.8)}'
    + '.sf-chip{display:inline-flex;align-items:center;gap:6px;background:rgba(255,255,255,.09);border:1px solid rgba(255,255,255,.16);border-radius:20px;padding:3px 10px;font:500 12.5px/1.5 Inter,var(--sans,inherit);color:rgba(255,255,255,.85)}'
    + '.sf-chip b{color:#fff;font-weight:600}.sf-chip svg{color:#f4d58a}.sf-copy.sf-chip:hover{background:rgba(255,255,255,.18);border-color:rgba(255,255,255,.3)}'
    + '.sf-chip .cav{width:18px;height:18px;border-radius:50%;background:#f4d58a;color:#14213d;font-style:normal;font-size:8.5px;font-weight:800;display:grid;place-items:center;margin-left:-5px}'
    + '.sf-idc{font:600 11.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.16);border-radius:5px;padding:3px 8px;color:#fff;letter-spacing:.3px}'
    /* The staff theme paints every select white: keep the text navy on it. */
    + '.sf-band .sf-right select{background-color:#fff !important;color:#14213d !important;border-color:rgba(255,255,255,.4);min-height:34px}'
    + '.sf-step{margin:0;padding:20px 24px 4px}.sf-step li:not(:first-child)::before{top:13px}'
    + '.sf-step li.done::before,.sf-step li.cur::before{background:linear-gradient(90deg,#14213d,#e3b23c)}'
    + '.sf-step li.cur .sf-dot{box-shadow:0 0 0 4px #fdf3d6}'
    + '.sf-bar{margin:14px 24px 0;padding:14px 16px;border:1px solid #eef0f4;border-radius:14px;background:linear-gradient(180deg,#fafbfd,#f5f7fb)}'
    + '.sf-ctl>span{font-size:10.5px;letter-spacing:.6px;text-transform:uppercase;font-weight:700;color:#667089}.sf-ctl>span i{text-transform:none;letter-spacing:.3px}'
    + '.sf-dd{min-height:42px;min-width:220px;border-radius:12px;padding:8px 12px;font-size:14px;font-weight:600;box-shadow:0 1px 2px rgba(20,33,61,.05)}.sf-dd svg{margin-left:auto}'
    + '.sf-dd:hover{border-color:#c5ccd9;box-shadow:0 4px 12px -6px rgba(20,33,61,.25)}.sf-dd.ro{min-width:0;box-shadow:none}'
    + '#sfPend .sf-pend{margin:14px 24px 20px;border-radius:14px;padding:13px 16px;background:linear-gradient(90deg,#f1f4fb,#fafbfe);border-color:#dfe5f1;box-shadow:inset 3px 0 0 #2563c9}'
    + '#sfPend .sf-pend.gold{background:linear-gradient(90deg,#fff7e6,#fffdf7);border-color:#f0dcae;box-shadow:inset 3px 0 0 #e3b23c}'
    + '.sf-pend .tag{display:inline-flex;align-items:center;gap:6px;background:none;padding:0;font-size:11px;letter-spacing:.4px;text-transform:uppercase;color:#2563c9}'
    + '.sf-pend.gold .tag{background:none;color:#8a5a10}'
    + '.sf-jr{margin-top:16px}'
    + '.sf-card{display:flex;flex-direction:column;padding:13px 14px;border-color:#e5e7ee;box-shadow:0 1px 2px rgba(20,33,61,.04);transition:.15s}'
    + '.sf-card:hover{transform:translateY(-1px);box-shadow:0 8px 20px -12px rgba(20,33,61,.3);border-color:#c9cfdb}'
    + '.sf-card .w{display:grid;grid-template-columns:26px minmax(0,1fr);column-gap:9px;align-items:center}'
    + '.sf-card .jic{grid-row:1/3;width:26px;height:26px;border-radius:8px;background:#f0f1f4;color:#3a4560;display:grid;place-items:center}'
    + '.sf-card .t{grid-row:auto;grid-column:2;font:600 12.5px/1.2 Inter,var(--sans,inherit);display:block}'
    + '.sf-card .l{grid-row:auto;grid-column:2;font-size:10px;letter-spacing:.5px;line-height:1.2;color:#9aa1b2}'
    + '.sf-card .nr{display:flex;align-items:center;justify-content:space-between;margin-top:8px;min-height:38px}'
    + '.sf-card .v{margin:0;font-size:24px;font-weight:800;letter-spacing:-.4px}.sf-card .s{margin-top:4px;font-size:12px;color:#667089}'
    + '.sf-card.now{background:linear-gradient(180deg,#fffaf0,#fff);border-color:#e3b23c;box-shadow:inset 0 3px 0 #e3b23c}'
    + '.sf-card.now .jic{background:#e3b23c;color:#14213d}.sf-card.now .l,.sf-card.now .v{color:#8a5a10}'
    + '.sf-card.done{border-color:#cfe6d8}.sf-card.done .jic{background:#e6f4ec;color:#16794f}.sf-card.done .v{color:#16794f}'
    + '.sf-deck{top:var(--sf-top,0px);margin:18px 0 16px;border-radius:18px;border-color:#e8eaf0;background:rgba(255,255,255,.94);backdrop-filter:saturate(1.4) blur(12px);box-shadow:0 1px 2px rgba(20,33,61,.05),0 14px 30px -22px rgba(20,33,61,.4)}'
    + '.sf-deck .tab{border-radius:12px;padding:10px 15px;font:600 13.5px/1.3 Inter,var(--sans,inherit);color:#667089}.sf-deck .tab:hover{background:#f2f4f8;color:#14213d}'
    + '.sf-deck .tab[aria-selected="true"]{background:linear-gradient(180deg,#1f3059,#14213d);box-shadow:0 6px 14px -6px rgba(20,33,61,.6),inset 0 1px 0 rgba(255,255,255,.12)}'
    + '.sf-deck .tab[aria-selected="true"] .sf-badge{background:rgba(255,255,255,.16);color:#fff}'
    + '.sf-links button{padding:10px 9px 11px;font:500 13px/1.3 Inter,var(--sans,inherit);color:#667089;border-bottom:3px solid transparent}.sf-links button.on{font-weight:700;color:#14213d;border-bottom-color:#e3b23c}'
    + '.sf-sec{padding:0 0 20px;border-radius:16px;border-color:#e8eaf0;box-shadow:0 1px 2px rgba(20,33,61,.04),0 10px 28px -24px rgba(20,33,61,.3)}'
    + '.sf-sec>*{margin-left:22px;margin-right:22px}'
    + '.sf-sec>.sf-sh{margin:0 0 16px;padding:15px 22px;border-bottom:1px solid #eef0f4}'
    + '.sf-sh h3{display:flex;align-items:center;gap:10px;font-size:15.5px;font-weight:700}.sf-sh h3:before{content:"";width:4px;height:15px;border-radius:2px;background:#e3b23c}'
    + '.sf-empty{border-style:solid;border-color:transparent;background:none;padding:0;font-size:13.5px;color:#3a4560}'
    + '.sf-empty .i{width:44px;height:44px;border-radius:12px;background:linear-gradient(135deg,#f3f5fa,#e9edf6);border:1px solid #eef0f4;color:#3a4560}'
    + '#sfs-docs>#sfdF{margin:0 0 14px;padding:10px 22px;background:#fafbfc;border-top:1px solid #eef0f4;border-bottom:1px solid #eef0f4;margin-left:0;margin-right:0}'
    + '#sfdF{gap:0}#sfdF button{border:0;border-radius:7px;padding:6px 12px;font-weight:500;color:#667089;background:none}#sfdF button[aria-pressed="true"]{background:#14213d;color:#fff;box-shadow:0 2px 6px -2px rgba(20,33,61,.5)}'
    + '.sfd-g{border-color:#eef0f4;border-radius:12px}.sfd-gh{background:#fbfbfd;padding:11px 16px}'
    + '.sfd-gh .gt{font:700 12px/1.3 Inter,var(--sans,inherit);letter-spacing:.5px;text-transform:uppercase;color:#3a4560}.sfd-gh svg{margin-left:auto;color:#9aa1b2}'
    + '.sfd-row{border-top-color:#eef0f4;transition:background .12s}.sfd-row:hover{background:#fafbfe;box-shadow:inset 3px 0 0 #e3b23c}'
    + '.sfd-tile{width:30px;height:34px;border-radius:6px;background:linear-gradient(180deg,#fbecea,#f7dcd8);border:1px solid #f0cfca;color:#9a3b2c;font-size:9px}'
    + '.sfd-acts .acc,.sf-btn.acc{background:linear-gradient(180deg,#1f8a5c,#16794f);box-shadow:0 2px 6px -2px rgba(22,121,79,.5)}'
    + '.sf-btn.pri{background:linear-gradient(180deg,#1c2c52,#14213d);box-shadow:0 2px 6px -2px rgba(20,33,61,.5)}'
    + '.sfpv{border-radius:18px 0 0 18px;overflow:hidden}.sfpv-h{background:linear-gradient(110deg,#14213d,#1c2c52);color:#fff;border:0}.sfpv-h small{color:rgba(255,255,255,.72)}'
    + '.sfpv-x{background:rgba(255,255,255,.12);border-color:transparent;color:#fff}.sfpv-b{background:radial-gradient(circle at 1px 1px,#d9dde6 1px,transparent 1.5px) 0 0/16px 16px,#eceef3}'
    + '.sfpv-k{text-align:center;background:#fafbfc}.sfpv-k a{color:#2563c9}'
    + '.sf-toast{display:flex;align-items:center;gap:9px;border-radius:12px;padding:11px 18px;background:#14213d}.sf-toast>i{width:18px;height:18px;border-radius:50%;background:#2fae77;flex:none;position:relative}'
    + '.sf-toast>i:after{content:"";position:absolute;left:6px;top:3px;width:4px;height:8px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(45deg)}.sf-toast.bad>i{background:#e0685a}.sf-toast.bad>i:after{display:none}'
    + '#sfRoot .p-card{border-radius:16px}'
    + '.sf-card .v{white-space:nowrap}'
    + '#sfQ fieldset label{border:1px solid #e5e7ee;padding:8px 11px;border-radius:9px}#sfQ fieldset label:has(input:checked){border-color:#14213d;background:#f4f6fa}'
    + '@media (max-width:1099px){.sf-dd{min-width:180px}.sf-bar,#sfPend .sf-pend{margin-left:14px;margin-right:14px}.sf-sec>*{margin-left:14px;margin-right:14px}.sf-sec>.sf-sh{padding:13px 14px}}'
    /* Patch 350: Edit beside the name, the package chip that goes to Orders & money, and the dialog. */
    + '.sf-nm{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}'
    + '.sf-edit{display:inline-flex;align-items:center;gap:5px;border:1px solid rgba(255,255,255,.3);background:rgba(255,255,255,.1);color:#fff;border-radius:8px;padding:4px 10px;font:600 12px/1.4 Inter,var(--sans,inherit);cursor:pointer}'
    + '.sf-edit:hover{background:rgba(255,255,255,.2);border-color:rgba(255,255,255,.45)}.sf-edit:focus-visible,.sf-pkg:focus-visible{outline:2px solid #f4d58a;outline-offset:2px}.sf-edit svg{width:13px;height:13px}'
    + 'button.sf-pkg{cursor:pointer;font:inherit;font-size:12.5px}button.sf-pkg:hover{background:rgba(255,255,255,.18);border-color:rgba(255,255,255,.3)}'
    + '#sfD{border:0;border-radius:16px;padding:0;width:min(560px,94vw);box-shadow:0 24px 60px -20px rgba(11,30,49,.5);font-family:var(--sans,inherit)}#sfD::backdrop{background:rgba(11,30,49,.45)}'
    + '#sfD form{margin:0;padding:20px 22px}#sfD h3{margin:0 0 4px;font:800 17px/1.3 var(--sans,inherit);color:#14213d}#sfD .sub{margin:0 0 14px;font:500 12.6px/1.5 var(--sans,inherit);color:#5d6877}'
    + '#sfD .g{display:grid;grid-template-columns:1fr 1fr;gap:12px}#sfD .full{grid-column:1/-1}'
    + '#sfD label,#sfD .ro{display:grid;gap:5px;font:700 12.2px/1.3 var(--sans,inherit);color:#14213d}#sfD label i{font-style:normal;font-weight:500;color:#667089}'
    + '#sfD input,#sfD select{padding:9px 11px;border:1px solid #cfd8e5;border-radius:9px;font:500 13.5px/1.4 var(--sans,inherit);color:#14213d;background:#fff}'
    + '#sfD input:focus,#sfD select:focus{outline:2px solid #2563c9;outline-offset:0;border-color:#2563c9}'
    + '#sfD [aria-invalid="true"]{border-color:#c2413b;background:#fff8f7}'
    + '#sfD .fe{margin:0;color:#9a2a2f;font:600 12px/1.4 var(--sans,inherit)}'
    + '#sfD .ro b{font:600 13.5px/1.4 var(--sans,inherit);padding:9px 11px;border-radius:9px;background:#f4f6fa;border:1px solid #e5e7ee;color:#3a4560}'
    + '#sfD .warn{margin:12px 0 0;padding:10px 12px;border-radius:10px;background:#fff7e6;border:1px solid #f0dcae;color:#7a4c08;font:600 12.4px/1.5 var(--sans,inherit)}'
    + '.sf-chip.sf-quiet{background:rgba(244,213,138,.16);border-color:rgba(244,213,138,.45);color:#fbe7b5}.sf-acctn{margin:4px 10px 6px;max-width:220px;font:500 11.8px/1.4 var(--sans,inherit);color:#5d6877}'
    + '#sfD .err{color:#9a2a2f;font:700 12.6px/1.4 var(--sans,inherit);margin:12px 0 0}#sfD .f{display:flex;justify-content:flex-end;gap:8px;margin-top:16px}'
    + '@media (max-width:560px){#sfD .g{grid-template-columns:1fr}}'
    + '@media (prefers-reduced-motion:reduce){.sf-step li.cur .sf-dot{animation:none}.sfpv,.sfpv-scrim{animation:none}.sf-toast{transition:none}.sf-card{transition:none}.sf-card:hover{transform:none}}';
  var tag = document.createElement('style'); tag.textContent = css; document.head.appendChild(tag);

  var SVG = function (d, w) { return '<svg width="' + (w || 14) + '" height="' + (w || 14) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'; };
  var I = {
    caret: SVG('<path d="M6 9l6 6 6-6"/>', 12), copy: SVG('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>', 12),
    phone: SVG('<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>', 15),
    doc: SVG('<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>', 15),
    uni: SVG('<path d="M3 10l9-6 9 6-9 6z"/><path d="M7 12v5c3 2 7 2 10 0v-5"/>', 15),
    pen: SVG('<path d="M4 20h4L19 9l-4-4L4 16z"/>', 15), apps: SVG('<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>', 15),
    visa: SVG('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="11" r="2.5"/><path d="M14 9h4M14 13h4M6 17h12"/>', 15),
    money: SVG('<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/>', 17), list: SVG('<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>', 17),
    draft: SVG('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>', 17), tick: SVG('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 13),
    side: SVG('<path d="M15 18l-6-6 6-6"/>', 15),
  };

  /* ------------------------------------------------------------- helpers */
  var oid = function () { return typeof openId !== 'undefined' ? openId : null; };
  var canEdit = function () { return !!(R && R.canEdit); };
  var tz = { timeZone: 'Asia/Kolkata' };
  function day(at) {
    if (!at) return '';
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(at));
    var d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(at);
    if (isNaN(d)) return '';
    return d.toLocaleDateString('en-GB', Object.assign({ day: 'numeric', month: 'short', year: 'numeric' }, m ? {} : tz));
  }
  var plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : many); };
  var extOf = function (n) { return String(n || '').toLowerCase().split('.').pop(); };
  var kindOf = function (n) { var e = extOf(n); return e === 'pdf' ? 'pdf' : /^(jpe?g|png|webp|gif)$/.test(e) ? 'img' : 'oth'; };
  var href = function (f) { return '/api/staff/student/' + encodeURIComponent(oid()) + '/document/' + encodeURIComponent(f.key) + '/file/' + encodeURIComponent(f.id); };
  var initials = function (n) { return String(n || '?').trim().split(/\s+/).slice(0, 2).map(function (x) { return x[0]; }).join('').toUpperCase(); };
  var toast = function (msg, bad, undo) { if (H.toast) return H.toast(msg, bad, undo); };
  function sfToast(msg, bad, undo) {
    var t = document.getElementById('sfToast');
    if (!t) { t = document.createElement('div'); t.id = 'sfToast'; t.className = 'sf-toast'; t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite'); document.body.appendChild(t); }
    t.className = 'sf-toast' + (bad ? ' bad' : '');
    t.innerHTML = '<i aria-hidden="true"></i><span></span>' + (undo ? '<button type="button">Undo</button>' : '');
    t.querySelector('span').textContent = msg;
    if (undo) t.querySelector('button').onclick = function () { t.classList.remove('on'); undo(); };
    void t.offsetWidth; t.classList.add('on');
    clearTimeout(t._h); t._h = setTimeout(function () { t.classList.remove('on'); }, undo ? 6000 : 2500);
  }
  function copy(text, what) {
    var done = function () { toast(what + ' copied'); };
    try {
      if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(done, function () { fallback(); });
    } catch (e) { /* the fallback below */ }
    fallback();
    function fallback() {
      var ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(ta); ta.select();
      var ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      if (ok) done(); else toast('Could not copy — select it and press Ctrl+C', true);
    }
  }

  /* ---------------------------------------------------- the stage model */
  var STAGES = [['onboarding', 'Onboarding', 'Onboarding'], ['profile', 'Profile & documents', 'Profile & docs'], ['shortlist', 'Shortlisting', 'Shortlist'],
    ['writing', 'Writing', 'Writing'], ['applying', 'Applying', 'Applying'], ['offers', 'Offers', 'Offers'], ['visa', 'Visa', 'Visa']];
  var stageAt = function (k) { for (var i = 0; i < STAGES.length; i++) if (STAGES[i][0] === k) return i + 1; return 0; };
  function nextStage(r7) {
    if (!r7) return null;
    var skips = r7.skips || [];
    for (var i = r7.stageIndex; i < STAGES.length; i++) if (skips.indexOf(STAGES[i][0]) < 0) return { key: STAGES[i][0], label: STAGES[i][1] };
    return null;
  }

  /* ------------------------------------------------------ the documents */
  var cfgApp = function () { return typeof DOCS !== 'undefined' ? DOCS : []; };
  var cfgVisa = function () { return typeof VISA_DOCS !== 'undefined' ? VISA_DOCS : []; };
  var titleOf = function (key, said) { try { if (typeof docTitle === 'function') return docTitle(key, said); } catch (e) { /* below */ } return said || key; };
  var ST_WORD = { review: 'In review', queried: 'Queried', verified: 'Verified', missing: 'Missing — required', none: 'Not uploaded', prep: 'Being prepared' };
  /* Patch 356: a Documents row Glovels is writing under Letters & CV. */
  var prepping = function (k) { return !!(window.GlvLetters && R && R.letters && (R.letters.preparing || []).indexOf(k) >= 0); };
  function model(r) {
    var rows = (r && r.docs) || [], by = {};
    rows.forEach(function (d) { (by[d.key] || (by[d.key] = [])).push(d); });
    var reqKeys = r && r.readiness && r.readiness.docs ? r.readiness.docs.map(function (d) { return d.key; }) : cfgApp().filter(function (d) { return d.need; }).map(function (d) { return d.id; });
    var visaReq = r && r.visaReady && r.visaReady.docs ? r.visaReady.docs.map(function (d) { return d.key; }) : cfgVisa().filter(function (d) { return d.need; }).map(function (d) { return d.id; });
    var known = {};
    var mk = function (id, name, note, required, group) {
      known[id] = 1;
      var all = by[id] || [];
      var curKnown = all.some(function (f) { return f.current !== undefined; });
      var cur = all.filter(function (f) { return !curKnown || f.current; }).sort(function (a, b) { return Number(a.id) - Number(b.id); });
      var earlier = curKnown ? all.filter(function (f) { return !f.current; }).sort(function (a, b) { return Number(b.id) - Number(a.id); }) : [];
      var slot = all.length ? String(all[0].slot || '') : '';
      var status = !cur.length ? (prepping(id) ? 'prep' : required ? 'missing' : 'none') : slot === 'ok' ? 'verified' : slot === 'rescan' ? 'queried' : 'review';
      return { key: id, name: titleOf(id, name), note: note || '', required: !!required, group: group, files: cur, earlier: earlier, status: status };
    };
    var req = [], str = [], visa = [];
    cfgApp().forEach(function (d) { var need = reqKeys.indexOf(d.id) >= 0; (need ? req : str).push(mk(d.id, d.name, d.blocks || d.note, need, need ? 'req' : 'str')); });
    reqKeys.forEach(function (k) { if (!known[k]) req.push(mk(k, k, '', true, 'req')); });
    cfgVisa().forEach(function (d) { visa.push(mk(d.id, d.name, d.blocks || d.note, visaReq.indexOf(d.id) >= 0, 'visa')); });
    /* A file under a key the lists do not name (a file sent from the
       conversation, say) is still on the file: it is shown with the extras. */
    Object.keys(by).forEach(function (k) { if (!known[k]) str.push(mk(k, by[k][0].name, '', false, 'str')); });
    var all = req.concat(str, visa);
    var files = [];
    all.forEach(function (d) { d.files.forEach(function (f) { files.push({ f: f, d: d }); }); });
    var cnt = function (list, st) { return list.filter(function (d) { return d.status === st; }).length; };
    return {
      req: req, str: str, visa: visa, all: all, files: files,
      toCheck: cnt(all, 'review'), queried: cnt(all, 'queried'),
      appReview: cnt(req, 'review') + cnt(str, 'review'), appQueried: cnt(req, 'queried') + cnt(str, 'queried'),
      reqOk: cnt(req, 'verified'), reqOf: req.length, reqMissing: req.filter(function (d) { return d.status === 'missing'; }),
      reqNotOk: all.filter(function (d) { return d.required && d.status !== 'verified' && d.status !== 'prep'; }).length,
      prep: all.filter(function (d) { return d.status === 'prep'; }),
      visaOk: visa.filter(function (d) { return d.required && d.status === 'verified'; }).length, visaOf: visa.filter(function (d) { return d.required; }).length,
    };
  }
  var M = null;

  /* ------------------------------------------------------------ the band */
  function band(r, role) {
    var p = r.profile || {}, st = (r.student && r.student.status) || 'active';
    var pkg = r.package && r.package.package
      ? r.package.package + (r.package.addOnCount ? ' · +' + r.package.addOnCount + ' add-on' + (r.package.addOnCount === 1 ? '' : 's') : '')
      : (r.orders && r.orders[0] && r.orders[0].package) || 'No package';
    var FS = [['active', 'File open'], ['completed', 'Completed'], ['left', 'Left']];
    var admin = role === 'admin';
    return '<div class="sf-hdr"><header class="sf-band" aria-label="The student">'
      + '<span class="sf-av" aria-hidden="true">' + esc(initials(r.student.name)) + '</span>'
      + '<div class="sf-who"><div class="sf-nm"><h3>' + esc(r.student.name) + '</h3>'
      + (r.canEditDetails ? '<button type="button" class="sf-edit" id="sfEditDet" aria-haspopup="dialog" aria-label="Edit student details">' + I.pen + ' Edit</button>' : '') + '</div>'
      + '<div class="sf-meta"><span class="sf-idc">ID ' + esc(r.student.id) + '</span>'
      + '<span class="sf-chip">' + (r.counsellor ? '<i class="cav" aria-hidden="true">' + esc(initials(r.counsellor.name)) + '</i>' : '') + 'Counsellor <b>' + esc(r.counsellor ? r.counsellor.name : 'Unassigned') + '</b></span>'
      /* Patch 350: the package chip goes to Orders & money (it is not edited here). */
      + '<button type="button" class="sf-chip sf-pkg" data-sfgo="money" title="' + esc((((r.package && r.package.addOns) || []).join(', ') ? ((r.package.addOns || []).join(', ') + ' — ') : '') + 'Go to Orders & money') + '"><span class="sf-sr">Package </span><b>' + esc(pkg) + '</b></button>'
      + (r.partner ? '<span class="sf-chip" title="Added by the partner agency' + (r.partner.closed ? ' (account closed)' : '') + '">Referred by <b>' + esc(r.partner.agency) + '</b></span>' : '')
      /* Patch 351: an agency's customer, whom Glovels never emails. */
      + (r.student.noEmail ? '<span class="sf-chip sf-quiet" title="Added for a partner agency. Glovels sends this student no email of any kind.">No emails from Glovels</span>' : '')
      + (r.student.email ? '<button type="button" class="sf-copy sf-chip" data-sfcopy="' + esc(r.student.email) + '" data-sfwhat="Email" aria-label="Copy the email address ' + esc(r.student.email) + '">' + I.copy + esc(r.student.email) + '</button>' : '')
      + (r.student.phone ? '<button type="button" class="sf-copy sf-chip" data-sfcopy="' + esc(r.student.phone) + '" data-sfwhat="Mobile number" aria-label="Copy the mobile number ' + esc(r.student.phone) + '">' + I.copy + esc(r.student.phone) + '</button>' : '<span class="sf-nomob">No mobile</span>')
      + '</div></div>'
      + '<div class="sf-right">'
      + (admin
        ? '<label class="sf-sr" for="fileState">The file</label><select id="fileState" data-was="' + esc(st) + '">' + FS.map(function (o) { return '<option value="' + o[0] + '"' + (st === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>'
          + '<div class="sf-acct"><button type="button" id="sfAcct" aria-haspopup="menu" aria-expanded="false">Account ' + I.caret + '</button>'
          + '<div class="sf-acctm" id="sfAcctM" role="menu" hidden>'
          /* Patch 351: no email, no sign-in — nothing to send or reset. */
          + (r.student.email
            ? '<button type="button" role="menuitem" id="inviteLink" title="Email them a link to set their password">Send sign-in link</button>'
              + '<button type="button" role="menuitem" id="pwReset">Reset password</button>'
            : '<button type="button" role="menuitem" disabled title="Add an email on Edit first">Send sign-in link</button>'
              + '<button type="button" role="menuitem" disabled title="Add an email on Edit first">Reset password</button>'
              + '<p class="sf-acctn">No email, so no sign-in. Add an email on Edit first.</p>')
          + '</div></div>'
        : '<span class="sf-fs">' + esc((FS.find(function (o) { return o[0] === st; }) || FS[0])[1]) + '</span>')
      + '</div></header>'
      + '<ol class="sf-step" id="sfStep" aria-label="Stages"></ol>'
      + '<div class="sf-bar" id="sfBar"></div>'
      + '<div id="sfPend"></div></div>'
      + '<p id="pwOut" style="display:none;margin:12px 0 0;padding:12px 14px;border-radius:10px;background:#f1f8f3;border:1px solid #c8e3d0;color:#14603a;font:600 13px/1.6 var(--sans)"></p>'
      + '<div class="sf-jr" id="sfJr" role="list" aria-label="Journey"></div>';
  }

  /* ------------------------------------------------------------ the deck */
  var TABS = [['file', 'user', 'Their file'], ['comments', 'chat', 'Comments'], ['tasks', 'check', 'Tasks'], ['activity', 'clock', 'Activity'], ['chat', 'chat', 'Conversation']];
  var LINKS = [['profile', 'Profile'], ['docs', 'Documents'], ['unis', 'Universities'], ['letters', 'Letters & CV'], ['money', 'Orders & money'], ['drafts', 'Drafts']];
  var icon = function (n) { return '<svg class="ico" aria-hidden="true"><use href="#i-' + n + '"/></svg>'; };
  /* Open tasks: the step in hand and any past its date — not those
     finished, nor those still waiting for an earlier step. */
  function openTasks(r) {
    var steps = r && r.timeline && r.timeline.steps;
    if (Array.isArray(steps)) return steps.filter(function (x) { return x.state === 'current' || x.state === 'overdue'; }).length;
    return ((r && r.tasks) || []).filter(function (t) { return ['done', 'dropped'].indexOf(String(t.status)) < 0 && !t.lock; }).length;
  }
  function deck(r, tab) {
    var n = openTasks(r), a = (r.activity || []).length;
    return '<nav class="sf-deck" id="sfDeck" aria-label="The file">'
      + '<div class="tabs" role="tablist">' + TABS.map(function (t) {
        var badge = t[0] === 'tasks' && n ? ' <span class="sf-badge amb">' + n + ' to do</span>'
          : t[0] === 'activity' && a ? ' <span class="sf-badge">' + a + '</span>'
          : '';
        return '<button type="button" class="tab" role="tab" data-t="' + t[0] + '" aria-selected="' + (t[0] === tab) + '">' + icon(t[1]) + ' ' + t[2] + badge + '</button>';
      }).join('') + '</div>'
      + '<div class="sf-links" id="sfLinks"' + (tab === 'file' ? '' : ' hidden') + '>' + LINKS.map(function (l) {
        return '<button type="button" data-sfgo="' + l[0] + '">' + esc(l[1]) + ' <span class="sf-lb" data-sflb="' + l[0] + '"></span></button>';
      }).join('') + '</div></nav>';
  }

  /* --------------------------------------------------------- the profile */
  function profile(r) {
    var p = r.profile || {};
    var no = function (v) { return v == null || String(v).trim() === '' || String(v).trim() === '—'; };
    var F = [['Email', r.student.email, 1], ['Mobile', r.student.phone, 1],
      ['Degree', p.d_course ? p.d_course + (p.d_uni ? ' · ' + p.d_uni : '') : ''], ['CGPA', p.d_cgpa],
      ['English', p.e_test ? p.e_test + (p.e_score ? ' ' + p.e_score : '') : ''], ['Destination', p.g_country],
      ['Intake', p.g_intake], ['Budget', p.b_total]];
    var filled = Object.values(p).filter(function (v) { return String(v || '').trim(); }).length;
    return '<section class="sf-sec" id="sfs-profile" data-sfsec="profile" aria-labelledby="sfh-profile">'
      + '<div class="sf-sh"><h3 id="sfh-profile">Profile</h3><span class="c">' + plural(filled, 'field', 'fields') + ' filled</span>'
      + '<span class="b"><button type="button" class="sf-btn" id="sfEditProf">' + I.pen + ' Edit profile</button></span></div>'
      + '<ul class="sf-prof">' + F.map(function (f) {
        return '<li><span>' + esc(f[0]) + '</span>' + (no(f[1]) ? '<b class="no">Not given</b>' : '<b>' + esc(f[1]) + '</b>'
          + (f[2] ? '<button type="button" class="sf-mini" data-sfcopy="' + esc(f[1]) + '" data-sfwhat="' + esc(f[0]) + '" aria-label="Copy ' + esc(f[0].toLowerCase()) + '">copy</button>' : '')) + '</li>';
      }).join('') + '</ul></section>';
  }

  /* -------------------------------------------- the documents section */
  function docsHead(r) {
    if (r) R = r;
    return '<div class="sf-sh"><h3 id="sfh-docs">Documents</h3><span class="c" id="sfdSum"></span>'
      + '<span class="b">' + '<button type="button" class="sf-btn" data-sfa="next">Check the next file</button>'
      + (canEdit() ? '<button type="button" class="sf-btn pri" data-sfa="upfor" aria-expanded="false">Upload for the student</button>' : '') + '</span></div>'
      + '<p class="sfd-exc" id="sfdExc" hidden></p>'
      + '<div class="sfd-up" id="sfdUp" hidden></div>'
      + '<div class="sfd-filters" id="sfdF" role="group" aria-label="Show"></div>'
      + '<div id="docs"><div id="sfdList"></div></div>';
  }
  function head(id, title, count, buttons) {
    return '<div class="sf-sh"><h3 id="sfh-' + id + '">' + esc(title) + '</h3><span class="c" id="sfc-' + id + '">' + esc(count || '') + '</span>'
      + (buttons ? '<span class="b">' + buttons + '</span>' : '') + '</div>';
  }
  function empty(icn, text, id) { return '<div class="sf-empty"' + (id ? ' id="' + id + '"' : '') + '><span class="i">' + icn + '</span><span>' + esc(text) + '</span></div>'; }

  function sumLine() {
    var bits = [];
    if (M.toCheck) bits.push(M.toCheck + ' to check');
    bits.push(M.reqOk + ' of ' + M.reqOf + ' application documents verified');
    bits.push(M.visaOk + ' of ' + M.visaOf + ' visa documents verified');
    return bits.join(' · ');
  }
  function groupCount(g, list) {
    var n = function (st) { return list.filter(function (d) { return d.status === st; }).length; };
    var reqd = g === 'visa' ? list.filter(function (d) { return d.required; }) : list;
    var parts = [];
    if (g === 'str') {
      var up = list.filter(function (d) { return d.files.length; }).length;
      parts.push(up + ' of ' + list.length + ' uploaded');
      if (n('prep')) parts.push(n('prep') + ' being prepared by Glovels');
      if (n('review')) parts.push(n('review') + ' to check');
      if (n('queried')) parts.push(n('queried') + ' queried');
      return parts.join(' · ');
    }
    parts.push(reqd.filter(function (d) { return d.status === 'verified'; }).length + ' of ' + reqd.length + ' verified');
    if (n('review')) parts.push(n('review') + ' to check');
    if (n('queried')) parts.push(n('queried') + ' queried');
    var miss = reqd.filter(function (d) { return !d.files.length && d.status !== 'prep'; }).length;
    if (miss) parts.push(miss + ' not uploaded');
    var prep = list.filter(function (d) { return d.status === 'prep'; }).length;
    if (prep) parts.push(prep + ' being prepared by Glovels');
    return parts.join(' · ');
  }
  var FILTERS = [['all', 'All'], ['check', 'To check'], ['req', 'Required, not verified'], ['ver', 'Verified']];
  var passes = function (d, f) {
    return f === 'check' ? (d.status === 'review' || d.status === 'queried')
      : f === 'req' ? (d.required && d.status !== 'verified')
      : f === 'ver' ? d.status === 'verified' : true;
  };
  function groupOpen(g) {
    if (ST.groups[g] !== undefined) return ST.groups[g];
    if (g === 'str') return M.str.some(function (d) { return d.files.length; });
    if (g === 'visa') return !!(R.stage7 && R.stage7.stageIndex >= 6);
    return true;
  }
  function fileLine(d, f) {
    var k = kindOf(f.file), ed = canEdit(), st = f.state === 'bad' ? 'bad' : String(f.status || f.state || '');
    var who = f.by === 'staff' ? 'Uploaded by ' + (f.byName || 'the office') : f.by === 'partner' ? 'From the agency' : 'From the student';
    var busy = ST.busy[f.id];
    var acts = '';
    if (ed && !busy) {
      var ids = ' data-key="' + esc(d.key) + '" data-fid="' + esc(f.id) + '"';
      if (st === 'ok') acts = '<button type="button" data-sfa="replace"' + ids + '>Replace</button><button type="button" data-sfa="undo"' + ids + '>Undo accept</button>';
      else acts = (st === 'bad'
          ? '<button type="button" class="acc" disabled title="' + esc(f.stateSaid || 'This file cannot be accepted') + '">' + I.tick + 'Accept</button>'
          : '<button type="button" class="acc" data-sfa="accept"' + ids + '>' + I.tick + 'Accept</button>')
        + '<button type="button" data-sfa="query"' + ids + '>Query</button>'
        + '<button type="button" data-sfa="replace"' + ids + '>Replace</button>'
        + '<button type="button" class="rm" data-sfa="remove"' + ids + '>Remove</button>';
    }
    var q = '';
    if (st === 'rescan') {
      var Q = f.query || {};
      q = '<span class="sfd-q">' + esc(['Queried', Q.reasonLabel, day(Q.at), Q.by].filter(Boolean).join(' · '))
        + (Q.message ? '<em>' + esc(Q.message) + '</em>' : '') + '</span>';
    }
    return '<div class="sfd-file" data-fileid="' + esc(f.id) + '">'
      + '<span class="sfd-tile ' + (k === 'pdf' ? '' : k) + '" aria-hidden="true">' + (k === 'pdf' ? 'PDF' : k === 'img' ? 'IMG' : esc(extOf(f.file).slice(0, 4).toUpperCase() || 'FILE')) + '</span>'
      + '<div class="sfd-fm"><a class="sfd-fn" href="' + esc(href(f)) + '" data-sfa="view" data-fid="' + esc(f.id) + '">' + esc(f.file) + '</a>'
      + '<small>' + esc(who + (f.at ? ' · ' + day(f.at) : '')) + (d.files.length > 1 && st === 'ok' ? ' · <span class="sfd-fs">Verified</span>' : '') + '</small>' + q
      + (st === 'bad' ? '<span class="sfd-bad">' + esc((f.stateSaid || 'Not accepted') + (f.bad ? ' (' + f.bad + ')' : '')) + '</span>' : '')
      + '</div>'
      + (busy ? '<span class="sfd-busy" role="status">' + esc(busy) + '</span>' : acts ? '<div class="sfd-acts">' + acts + '</div>' : '')
      + '</div>';
  }
  function docRow(d) {
    /* Patch 356: being written by Glovels under Letters & CV — no Upload here,
       so the file goes through its reviewer. */
    if (d.status === 'prep') {
      return '<div class="sfd-row" role="listitem" data-dockey="' + esc(d.key) + '" data-st="prep">'
        + '<div class="sfd-doc"><b>' + esc(d.name) + '</b>' + (d.required ? '<span class="rq">required</span>' : '')
        + (d.note ? '<small>' + esc(d.note) + '</small>' : '') + '</div>'
        + '<div class="sfd-files"><div class="sfd-file"><button type="button" class="lx-dl" data-lxgo="1">Being prepared by Glovels \u00b7 see Letters &amp; CV</button>'
        + '<div class="sfd-acts"><button type="button" data-lxgo="1">Open in Letters &amp; CV</button></div></div></div>'
        + '<div class="sfd-st"><span class="sfp prep"><i></i>' + esc(ST_WORD.prep) + '</span></div></div>';
    }
    var files = d.files.length
      ? d.files.map(function (f) { return fileLine(d, f); }).join('')
      : '<div class="sfd-file"><span class="sfd-none">' + (d.required ? 'Not uploaded by the student yet' : '—') + '</span>'
        + (canEdit() ? (ST.busy['k:' + d.key] ? '<span class="sfd-busy" role="status">' + esc(ST.busy['k:' + d.key]) + '</span>'
          : '<div class="sfd-acts"><button type="button" data-sfa="upload" data-key="' + esc(d.key) + '">Upload</button></div>') : '') + '</div>';
    var ev = '';
    if (d.earlier.length) {
      var open = !!ST.ev[d.key];
      ev = '<button type="button" class="sfd-ev" data-sfa="ev" data-key="' + esc(d.key) + '" aria-expanded="' + open + '">Earlier versions (' + d.earlier.length + ')</button>'
        + '<ul class="sfd-evl"' + (open ? '' : ' hidden') + '>' + d.earlier.map(function (f) {
          var was = f.state === 'bad' ? (f.stateSaid || 'Not accepted') : f.status === 'rescan' ? 'Queried' : f.status === 'ok' ? 'Verified' : f.status === 'replaced' ? 'Replaced' : 'Earlier copy';
          return '<li><a class="sfd-fn" href="' + esc(href(f)) + '" data-sfa="view" data-fid="' + esc(f.id) + '">' + esc(f.file) + '</a> · ' + esc(day(f.at)) + ' · ' + esc(was) + '</li>';
        }).join('') + '</ul>';
    }
    return '<div class="sfd-row" role="listitem" data-dockey="' + esc(d.key) + '" data-st="' + d.status + '">'
      + '<div class="sfd-doc"><b>' + esc(d.name) + '</b>' + (d.required ? '<span class="rq">required</span>' : '')
      + (d.note ? '<small>' + esc(d.note) + '</small>' : '') + (d.files.length > 1 ? '<small>' + d.files.length + ' files</small>' : '') + '</div>'
      + '<div class="sfd-files">' + files + ev + '</div>'
      + '<div class="sfd-st"><span class="sfp ' + d.status + '"><i></i>' + esc(ST_WORD[d.status]) + '</span></div></div>';
  }
  function paintDocs() {
    var box = document.getElementById('sfdList'); if (!box) return;
    var f = ST.filter;
    var cnt = function (k) { return M.all.filter(function (d) { return passes(d, k); }).length; };
    document.getElementById('sfdF').innerHTML = FILTERS.map(function (x) {
      return '<button type="button" data-sfa="filter" data-f="' + x[0] + '" aria-pressed="' + (f === x[0]) + '">' + esc(x[1]) + (x[0] === 'all' ? '' : '<i>' + cnt(x[0]) + '</i>') + '</button>';
    }).join('');
    document.getElementById('sfdSum').textContent = sumLine();
    var ex = document.getElementById('sfdExc'), el0 = excLine();
    if (ex) { ex.hidden = !el0; ex.textContent = el0; }
    var G = [['req', 'Application documents · required', M.req], ['str', 'Application documents · strengthen the file', M.str], ['visa', 'Visa documents', M.visa]];
    box.innerHTML = G.map(function (g) {
      var open = groupOpen(g[0]);
      /* Every row is in the page; the filter hides the ones it leaves out. */
      var shown = g[2].filter(function (d) { return passes(d, f); }).length;
      return '<div class="sfd-g" data-g="' + g[0] + '"><button type="button" class="sfd-gh" data-sfa="group" data-g="' + g[0] + '" aria-expanded="' + open + '"><span class="gt">' + esc(g[1]) + '</span><small>' + esc(groupCount(g[0], g[2])) + '</small>' + I.caret + '</button>'
        + '<div class="sfd-gb" role="list"' + (open ? '' : ' hidden') + '>' + g[2].map(function (d) { var h = docRow(d); return passes(d, f) ? h : h.replace('<div class="sfd-row"', '<div hidden class="sfd-row"'); }).join('')
        + (shown ? '' : '<p class="sfd-nil">Nothing here for this filter.</p>') + '</div></div>';
    }).join('');
  }

  /* ------------------------------------- stepper, bar, pending, journey */
  function paintStep() {
    var el = document.getElementById('sfStep'); if (!el) return;
    var r7 = R.stage7, at = r7 ? r7.stageIndex : 0, skips = (r7 && r7.skips) || [];
    el.innerHTML = STAGES.map(function (s, i) {
      var n = i + 1, cls = n < at ? 'done' : n === at ? 'cur' : '';
      if (skips.indexOf(s[0]) >= 0 && n !== at) cls += ' skip';
      return '<li class="' + cls + '"' + (n === at ? ' aria-current="step"' : '') + (skips.indexOf(s[0]) >= 0 ? ' title="Not in the package"' : '') + '><span class="sf-dot">' + (n < at ? I.tick : n) + '</span><span class="lb">' + esc(s[2]) + '</span>'
        + '<span class="sf-sr">' + (n < at ? ' — done' : n === at ? ' — current stage' : ' — later') + '</span></li>';
    }).join('');
  }
  function sourceLine(r7) {
    var x = r7.status;
    if (r7.onHold) return '<span class="sf-src">On hold · by ' + esc(r7.onHold.by) + (r7.onHold.at ? ' · ' + esc(day(r7.onHold.at)) : '') + '<small>' + esc(r7.onHold.reason || '') + '</small></span>';
    var detail = x.detail ? '<small>' + esc(x.detail) + '</small>' : '';
    if (x.source === 'auto') return '<span class="sf-src auto">Automatic · from ' + esc(x.from) + detail + '</span>';
    if (x.source === 'override') return '<span class="sf-src ovr">Override by ' + esc(x.by || 'staff') + (x.at ? ' · ' + esc(day(x.at)) : '') + detail + '</span>';
    if (x.by) return '<span class="sf-src">Set by ' + esc(x.by) + (x.at ? ' · ' + esc(day(x.at)) : '') + detail + '</span>';
    return '<span class="sf-src">Set by the counsellor or an admin' + detail + '</span>';
  }
  function paintBar() {
    var el = document.getElementById('sfBar'); if (!el) return;
    var r7 = R.stage7, id = oid();
    if (!r7) { el.innerHTML = '<span class="sf-src">The stage could not be read.</span>'; return; }
    var ed = !!r7.canEdit, x = r7.status;
    var stageInner = '<span class="n">' + r7.stageIndex + '</span>' + esc(r7.stageLabel) + (ed ? I.caret : '');
    var stInner = r7.onHold ? '<span class="d c-hold" style="color:#5b4bc4"></span>On hold' + (ed ? I.caret : '')
      : '<span class="c-' + esc(x.color) + '" style="display:inline-flex"><span class="d"></span></span>' + esc(x.label) + (ed ? I.caret : '');
    el.innerHTML = '<div class="sf-pair">'
      + '<div class="sf-ctl"><span id="sfStL">Stage<i>' + r7.stageIndex + ' of ' + r7.of + '</i></span>'
      + (ed ? '<button type="button" class="sf-dd" data-s7stage="' + esc(id) + '" aria-haspopup="menu" aria-labelledby="sfStL sfStB" id="sfStB">' + stageInner + '</button>'
        : '<span class="sf-dd ro" id="sfStB">' + stageInner + '</span>') + '</div>'
      + '<span class="sf-arrow" aria-hidden="true">→</span>'
      + '<div class="sf-ctl"><span id="sfSsL">Status in ' + esc(r7.stageLabel) + '</span>'
      + (ed ? '<button type="button" class="sf-dd" data-s7status="' + esc(id) + '" aria-haspopup="menu" aria-labelledby="sfSsL sfSsB" id="sfSsB">' + stInner + '</button>'
        : '<span class="sf-dd ro" id="sfSsB">' + stInner + '</span>') + '</div>'
      + '</div>' + sourceLine(r7)
      + (ed ? '' : '<span class="sf-ro">' + (r7.closed ? 'View only — the file is closed' : 'View only — ' + esc(r7.holderName || 'another counsellor') + '’s student') + '</span>');
  }
  var namesSaid = function (list) { return list.map(function (d) { return d.name; }).join(', '); };
  function pendingOf() {
    var r7 = R.stage7; if (!r7) return null;
    var k = r7.stageKey, x = r7.status, nx = nextStage(r7);
    var live = R.standing && R.standing.pending;
    if (r7.onHold) return { who: 'counsellor', text: 'On hold' + (r7.onHold.reason ? ': ' + r7.onHold.reason : '') + '. Resume the file from the Stage menu when it can move again.' };
    if (x.ends && k !== 'visa' && nx) return { who: 'counsellor', text: x.label + '. This ends ' + r7.stageLabel + ' — move the student to ' + nx.label + ' when ready.', btn: ['move', 'Move to ' + nx.label, nx.key], edit: true };
    if (k === 'onboarding') {
      var wel = welcome();
      return wel.done
        ? { who: 'counsellor', text: 'File to open. The welcome call is done; opening the file ends Onboarding.', btn: ['tasks', 'Open tasks'] }
        : { who: 'counsellor', text: 'Welcome call to make and the file to open. The call is not made yet — it is the only thing between this student and Stage 2.', btn: ['tasks', 'Open tasks'] };
    }
    if (k === 'profile') {
      if (M.appReview) return { who: 'counsellor', text: plural(M.appReview, 'document', 'documents') + ' to check. The student has uploaded ' + (M.appReview === 1 ? 'it' : 'them') + '; accept or query ' + (M.appReview === 1 ? 'it' : 'each one') + '.', btn: ['next', 'Check the next file'] };
      if (M.appQueried) return { who: 'student', text: 'Re-upload asked on ' + plural(M.appQueried, 'document', 'documents') + '. Waiting for the student to send the corrected ' + (M.appQueried === 1 ? 'file' : 'files') + '.', btn: ['docs', 'Open documents'] };
      if (M.reqMissing.length) return { who: 'student', text: plural(M.reqMissing.length, 'required document', 'required documents') + ' still to upload: ' + namesSaid(M.reqMissing) + '.', btn: ['docs', 'Open documents'] };
      return { who: 'counsellor', text: (x.label || 'Documents') + '.', btn: ['docs', 'Open documents'] };
    }
    var WHO = { student: 'student', university: 'universities' };
    var fromLive = function (btn) { return live && live.what ? { who: WHO[live.with] || 'counsellor', label: live.withLabel, text: live.what, btn: btn } : null; };
    /* Patch 357: with Letters & CV, the pending lines come from the letters. */
    var LXo = R.letters;
    var officeN = (R.shortlist || []).filter(function (p) { return p.addedBy !== 'student'; }).length;
    if (k === 'shortlist' && LXo && officeN) return { who: 'counsellor', text: plural(officeN, 'university', 'universities') + ' on the shortlist. Agree it with the student, then move to Writing — the letters each university asks for are already listed under Letters.', btn: ['unis', 'Open universities'] };
    if (k === 'writing' && LXo && LXo.items && LXo.items.length && x.key !== 'final') { var lp = lettersPending(LXo); if (lp) return lp; }
    if (k === 'shortlist') return ((R.shortlist || []).length && fromLive(['unis', 'Open universities'])) || { who: 'counsellor', text: 'Shortlist to build. Nothing on their list yet — agree the universities on a call and add them.', btn: ['unis', 'Open universities'] };
    if (k === 'writing') return fromLive(['drafts', 'Open drafts']) || { who: 'counsellor', text: 'SOP and recommendation letters to draft.', btn: ['drafts', 'Open drafts'] };
    if (k === 'applying') return fromLive(['unis', 'Open universities']) || { who: 'counsellor', text: 'Applications to prepare.', btn: ['unis', 'Open universities'] };
    if (k === 'offers') return fromLive(['unis', 'Open universities']) || { who: 'universities', text: 'Waiting for decisions. Record each offer or rejection as it arrives.', btn: ['unis', 'Open universities'] };
    if (k === 'visa') return { who: 'student', text: 'Visa documents to gather. ' + M.visaOk + ' of ' + M.visaOf + ' required visa documents verified.', btn: ['docs', 'Open documents'] };
    return null;
  }
  /* Patch 357: "Pending from Glovels staff: 3 to finish: Academic CV (Meera S
     to approve, due 18 Dec), SOP (Anita R, due 18 Dec) …". The counsellor's
     own when every open item is their move. */
  function lettersPending(LXo) {
    var items = LXo.items || [], cou = LXo.counsellor ? Number(LXo.counsellor.id) : 0;
    var open = items.filter(function (it) { return it.status !== 'final'; });
    var ours = open.filter(function (it) { return ['tostart', 'drafting', 'revising', 'review'].indexOf(it.status) >= 0; });
    var stu = open.filter(function (it) { return it.status === 'student'; }), rec = open.filter(function (it) { return it.status === 'recommender'; });
    var miss = (LXo.missing || []).length;
    var btn = ['letters', 'Open letters & CV'];
    var tag = function (it) { return it.type === 'sop' ? 'SOP' : it.type === 'ml' ? 'Motivation letter' : it.type === 'cv' ? 'Academic CV' : 'LOR' + (it.recommender ? ' ' + it.recommender : ''); };
    var whoOf = function (it) { return it.status === 'review' ? (it.reviewer ? it.reviewer.name + ' to approve' : 'no reviewer') : (it.writer ? it.writer.name : 'unassigned'); };
    var idOf = function (it) { return it.status === 'review' ? (it.reviewer ? Number(it.reviewer.id) : 0) : (it.writer ? Number(it.writer.id) : 0); };
    if (ours.length || miss) {
      var mineAll = !!cou && !miss && ours.every(function (it) { return idOf(it) === cou; });
      var parts = ours.slice(0, 3).map(function (it) { return tag(it) + ' (' + whoOf(it) + (it.due && it.due.date ? ', due ' + day(it.due.date) : '') + ')'; });
      var more = ours.length > 3 ? ' and ' + (ours.length - 3) + ' more' : '';
      var tail = [];
      if (miss) tail.push(miss + ' missing — nobody is assigned');
      if (stu.length) tail.push(stu.length + (stu.length === 1 ? ' more is' : ' more are') + ' with the student');
      if (rec.length) tail.push(rec.length + ' with ' + (rec.length === 1 ? 'a recommender' : 'recommenders'));
      return { who: 'counsellor', label: mineAll ? 'counsellor' : 'Glovels staff',
        text: (ours.length ? ours.length + ' to finish: ' + parts.join(', ') + more + '.' : '') + (tail.length ? ' ' + tail.join('. ') + '.' : ''), btn: btn };
    }
    if (stu.length) return { who: 'student', text: plural(stu.length, 'letter', 'letters') + ' with the student to read: ' + stu.map(tag).join(', ') + '. Record their answer on each.' + (rec.length ? ' ' + rec.length + ' with ' + (rec.length === 1 ? 'a recommender' : 'recommenders') + ' to sign.' : ''), btn: btn };
    if (rec.length) return { who: 'student', label: 'recommender', text: plural(rec.length, 'letter', 'letters') + ' with the recommender to sign: ' + rec.map(tag).join(', ') + '. Upload the signed copy when it comes back.', btn: btn };
    return null;
  }
  /* Kept from the old header: how long the file has been where it is, what
     is late, what it waits on. */
  function phaseLine() {
    var ph = R && R.phase; if (!ph || ph.finished) return '';
    var bits = [ph.days ? 'Here ' + plural(ph.days, 'day', 'days') + '.' : 'Just arrived here.'];
    if (ph.late) bits.push(ph.late + ' past its date.'); else if (ph.waiting) bits.push('Nothing late, but nothing has moved.');
    if (ph.waitingOn) bits.push('Waiting on: ' + ph.waitingOn + '.');
    return bits.join(' ');
  }
  function excLine() {
    var x = R && R.docException && R.docException.profile; if (!x) return '';
    return 'Documents moved forward by exceptional approval \u2014 ' + (x.by || 'Staff') + (x.at ? ', ' + day(String(x.at).slice(0, 10)) : '') + ': \u201c' + (x.note || '') + '\u201d';
  }
  /* Patch 363: a closed file — "File closed · Left on 7 Dec". Nothing is
     pending from anybody and nothing is chased; reopening (File open) brings
     the pending line back. */
  function closedOf() {
    var s = R && R.student; if (!s || s.open !== false) return null;
    var w = s.status === 'left' ? 'Left' : s.status === 'completed' ? 'Completed' : 'Closed by the agency';
    var dt = s.closedAt ? new Date(s.closedAt) : null;
    var d = dt && !isNaN(dt) ? dt.getDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][dt.getMonth()] : '';
    return { w: w, d: d };
  }
  function paintPend() {
    var el = document.getElementById('sfPend'); if (!el) return;
    var cl = closedOf();
    if (cl) {
      el.innerHTML = '<div class="sf-pend sf-closed" role="status"><span class="tag">File closed · ' + esc(cl.w) + (cl.d ? ' on ' + esc(cl.d) : '') + '</span>'
        + '<p>Nothing is chased on a closed file. Comments and Conversation still work; setting it back to \u201cFile open\u201d brings everything back.</p></div>';
      return;
    }
    var p = pendingOf();
    if (!p) { el.innerHTML = ''; return; }
    var gold = p.who === 'counsellor';
    var said = p.label ? 'Pending from ' + (/^Glovels/.test(p.label) ? p.label : String(p.label).toLowerCase()) : 'Pending from ' + (p.who === 'universities' ? 'universities' : p.who);
    var btn = p.btn && !(p.edit && !canEditStage()) && !(p.btn[0] === 'next' && !M.files.some(function (x) { return isReview(x.f); }))
      ? '<button type="button" class="sf-btn' + (gold ? ' pri' : '') + '" data-sfa="pend" data-do="' + esc(p.btn[0]) + '"' + (p.btn[2] ? ' data-to="' + esc(p.btn[2]) + '"' : '') + '>' + esc(p.btn[1]) + '</button>' : '';
    var pl = phaseLine();
    el.innerHTML = '<div class="sf-pend' + (gold ? ' gold' : '') + '" role="status"><span class="tag"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>' + esc(said) + '</span><p>' + esc(p.text)
      + (pl ? '<small class="sf-ph">' + esc(pl) + '</small>' : '') + '</p>' + btn + '</div>';
  }
  var canEditStage = function () { return !!(R.stage7 && R.stage7.canEdit); };
  function welcome() {
    var t = ((R && R.tasks) || []).find(function (x) { return x.key === 'welcome'; });
    return t && String(t.status) === 'done' ? { done: true, at: t.done, by: t.doneBy || '' } : { done: false };
  }
  function ring(ok, of) {
    if (!of) return '';
    var p = Math.max(0, Math.min(1, ok / of)), C = 2 * Math.PI * 13;
    return '<svg class="r" width="34" height="34" viewBox="0 0 34 34" aria-hidden="true"><circle cx="17" cy="17" r="13" fill="none" stroke="#e8edf3" stroke-width="4"/>'
      + '<circle cx="17" cy="17" r="13" fill="none" stroke="' + (p >= 1 ? '#1b6e43' : '#e3b23c') + '" stroke-width="4" stroke-linecap="round" stroke-dasharray="' + (C * p).toFixed(2) + ' ' + C.toFixed(2) + '" transform="rotate(-90 17 17)"/></svg>';
  }
  function paintJourney() {
    var el = document.getElementById('sfJr'); if (!el) return;
    var at = R.stage7 ? R.stage7.stageIndex : 0;
    var S = {}; ((R.standing && R.standing.stages) || []).forEach(function (g) { S[g.key] = g; });
    var w = welcome();
    var docOf = function (k) { return M.all.find(function (d) { return d.key === k; }) || { status: 'none' }; };
    var word = function (d) { return d.status === 'verified' ? 'verified' : d.status === 'review' ? 'in review' : d.status === 'queried' ? 'queried' : 'not uploaded'; };
    var sop = docOf('sop'), lor = docOf('lor');
    var miss = M.req.filter(function (d) { return d.status !== 'verified' && d.status !== 'prep'; });
    var prep = M.req.filter(function (d) { return d.status === 'prep'; });
    var LC = R.letters && R.letters.counts && R.letters.counts.items ? R.letters.counts : null;
    var apps = (R.standing && R.standing.apps) || { applied: 0, listed: (R.shortlist || []).length };
    var listed = (R.shortlist || []).filter(function (p) { return p.addedBy !== 'student'; }).length;
    var C = [
      ['welcome', 'Welcome call', I.phone, [1], w.done ? 'Done' : 'To do', w.done ? 'Call made' + (w.at ? ' ' + day(w.at) : '') + (w.by ? ' by ' + w.by : '') : 'Not made yet', 'tasks', null, w.done],
      ['documents', 'Documents', I.doc, [2], M.reqOk + ' / ' + M.reqOf, !miss.length ? (prep.length ? prep.length + ' being prepared by Glovels: ' + prep.map(function (d) { return d.name; }).join(', ') : 'All required documents verified')
        : miss.length + ' missing: ' + miss.slice(0, 3).map(function (d) { return d.name; }).join(', ') + (miss.length > 3 ? ' and ' + (miss.length - 3) + ' more' : '') + (prep.length ? ' \u00b7 ' + prep.length + ' being prepared by Glovels' : ''), 'docs', [M.reqOk, M.reqOf]],
      ['shortlist', 'Shortlist', I.uni, [3], String(listed), listed ? (function () {
        /* Patch 357: the names, short. */
        var names = (R.shortlist || []).filter(function (p) { return p.addedBy !== 'student'; }).map(function (p) { return String(p.university || ''); });
        return names.slice(0, 3).join(', ') + (names.length > 3 ? ' and ' + (names.length - 3) + ' more' : '');
      })() : 'Nothing shortlisted yet', 'unis'],
      /* Patch 356: once Letters & CV has items, this card counts them. */
      LC ? ['writing', 'SOP and LOR', I.pen, [4], LC.final + ' / ' + LC.total, [LC.late ? LC.late + ' late' : '', LC.notStarted ? LC.notStarted + ' not started' : '', LC.inProgress ? LC.inProgress + ' in progress' : ''].filter(Boolean).join(' · ') || 'All final', 'letters', [LC.final, LC.total], LC.total > 0 && LC.final === LC.total]
      : ['writing', 'SOP and LOR', I.pen, [4], [sop, lor].filter(function (d) { return d.status === 'verified'; }).length + ' / 2', 'SOP: ' + word(sop) + ' · LOR: ' + word(lor), 'docs', [[sop, lor].filter(function (d) { return d.status === 'verified'; }).length, 2]],
      ['applications', 'Applications', I.apps, [5, 6], (apps.applied || 0) + ' / ' + (apps.listed || 0), (S.applications && S.applications.small) || (apps.listed ? 'applied' : 'No university to apply to yet'), 'unis', apps.listed ? [apps.applied || 0, apps.listed] : null],
      ['visa', 'Visa', I.visa, [7], (S.visa && /^(Granted|Refused|More documents asked)$/.test(S.visa.big)) ? S.visa.big : M.visaOk + ' / ' + M.visaOf,
        (S.visa && S.visa.big && /^(Granted|Refused|More)/.test(S.visa.big)) ? S.visa.small : 'visa documents verified' + (at >= 7 ? '' : ' · not started'), 'docs', [M.visaOk, M.visaOf]],
    ];
    el.innerHTML = C.map(function (c) {
      /* Patch 363: a closed file has no "Now" — nothing on it is being worked. */
      var now = !closedOf() && c[3].indexOf(at) >= 0, lab = now ? 'Now' : c[3][c[3].length - 1] < at ? 'Earlier' : 'Later';
      return '<button type="button" role="listitem" class="sf-card' + (now ? ' now' : '') + (c[8] ? ' done' : '') + '" data-sfa="jr" data-go="' + c[6] + '" data-card="' + c[0] + '" aria-label="' + esc(c[1] + ': ' + c[4] + '. ' + c[5] + '. ' + lab) + '">'
        + '<span class="w"><span class="jic">' + c[2] + '</span><span class="t">' + esc(c[1]) + '</span><span class="l">' + lab + '</span></span>'
        + '<span class="nr"><span class="v' + (c[8] ? ' ok' : '') + '">' + esc(c[4]) + '</span>' + (c[7] ? ring(c[7][0], c[7][1]) : '') + '</span>'
        + '<span class="s">' + esc(c[5]) + '</span></button>';
    }).join('');
  }
  function paintBadges() {
    var set = function (k, html) { var b = document.querySelector('[data-sflb="' + k + '"]'); if (b) b.innerHTML = html; };
    set('docs', M.toCheck ? '<span class="sf-badge amb">' + M.toCheck + ' to check</span>' : M.reqNotOk ? '<span class="sf-badge">' + M.reqNotOk + ' needed</span>' : '');
    var listed = (R.shortlist || []).filter(function (p) { return p.addedBy !== 'student'; }).length;
    set('unis', '<span class="sf-badge">' + listed + '</span>');
    set('money', '<span class="sf-badge">' + ((R.orders || []).length) + '</span>');
  }
  function paintAll() {
    M = model(R);
    paintStep(); paintBar(); paintPend(); paintJourney(); paintBadges(); paintDocs();
    if (ST.pane) paintPane();
    var line = window.GlvFile ? GlvFile.rowLine({ id: ST.sid }) : '';
    if (H.list && line !== ST.line) { ST.line = line; try { H.list(); } catch (e) { /* the list repaints next time */ } }
  }

  /* -------------------------------------------- scrolling and the deck */
  function scroller() {
    var el = document.getElementById('sfRoot');
    for (var p = el && el.parentElement; p && p !== document.body; p = p.parentElement) {
      var o = getComputedStyle(p).overflowY;
      if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight + 2) return p;
    }
    return window;
  }
  function topBar() {
    /* A bar pinned along the top of the window (the staff header) — the deck
       sits under it rather than behind it. */
    var best = 0;
    document.querySelectorAll('header, .glv-top, .p-top, .topbar, nav').forEach(function (n) {
      if (n.closest('#sfRoot')) return;
      var cs = getComputedStyle(n);
      if (cs.position !== 'fixed' && cs.position !== 'sticky') return;
      var b = n.getBoundingClientRect();
      if (b.top <= 1 && b.height > 0 && b.height <= 140 && b.width >= window.innerWidth * 0.6) best = Math.max(best, b.bottom);
    });
    return Math.round(best);
  }
  function placeDeck() {
    var root = document.getElementById('sfRoot'), dk = document.getElementById('sfDeck'); if (!root || !dk) return;
    var top = scroller() === window ? topBar() : 0;
    root.style.setProperty('--sf-top', top + 'px');
    root.style.setProperty('--sf-gap', (top + dk.offsetHeight + 16) + 'px');
  }
  function goSection(k, focus) {
    var sec = document.getElementById('sfs-' + k), dk = document.getElementById('sfDeck'); if (!sec) return;
    if (!activeTab('file')) selectTab('file');
    var sc = scroller(), off = (parseInt(getComputedStyle(document.getElementById('sfRoot')).getPropertyValue('--sf-top'), 10) || 0) + (dk ? dk.offsetHeight : 0) + 12;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (sc === window) window.scrollTo({ top: sec.getBoundingClientRect().top + window.scrollY - off, behavior: reduce ? 'auto' : 'smooth' });
    else sc.scrollTo({ top: sec.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - off + (sc.getBoundingClientRect().top > 0 ? 0 : 0), behavior: reduce ? 'auto' : 'smooth' });
    if (focus) { var h = sec.querySelector('h3'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); } }
    spySoon(k);
  }
  var spyLock = 0, spyWant = '';
  function spySoon(k) { spyLock = Date.now() + 900; spyWant = k; markLink(k); }
  function markLink(k) { document.querySelectorAll('#sfLinks [data-sfgo]').forEach(function (b) { b.classList.toggle('on', b.dataset.sfgo === k); if (b.dataset.sfgo === k) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); }); }
  function spy() {
    if (Date.now() < spyLock || !activeTab('file')) return;
    var dk = document.getElementById('sfDeck'); if (!dk) return;
    var line = dk.getBoundingClientRect().bottom + 24, cur = 'profile';
    LINKS.forEach(function (l) { var s = document.getElementById('sfs-' + l[0]); if (s && s.getBoundingClientRect().top <= line) cur = l[0]; });
    /* Patch 356: at the foot of the page a short section cannot reach the
       top; the one somebody just asked for stays underlined while it is on
       the screen. */
    var sc = scroller(), atEnd = sc === window
      ? window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4
      : sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4;
    if (atEnd && spyWant) { var w = document.getElementById('sfs-' + spyWant); if (w && w.getBoundingClientRect().top < window.innerHeight - 40) cur = spyWant; }
    markLink(cur);
  }
  var spyT = 0;
  var onScroll = function () { if (spyT) return; spyT = requestAnimationFrame(function () { spyT = 0; spy(); }); };
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', function () { placeDeck(); spy(); });

  /* ---------------------------------------------------------------- tabs */
  var activeTab = function (t) { var b = document.querySelector('#sfDeck .tab[data-t="' + t + '"]'); return !!(b && b.getAttribute('aria-selected') === 'true'); };
  function selectTab(t) { var b = document.querySelector('#sfDeck .tab[data-t="' + t + '"]'); if (b) b.click(); }
  /* After the page's own tab handler has switched the panes. */
  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('#sfDeck .tab[data-t]'); if (!t) return;
    ST.tab = t.dataset.t;
    var L = document.getElementById('sfLinks'); if (L) L.hidden = t.dataset.t !== 'file';
    try { var u = new URL(location.href); u.searchParams.set('tab', t.dataset.t); if (oid()) u.searchParams.set('student', oid()); history.replaceState(history.state, '', u.toString()); } catch (x) { /* the address stays */ }
    setTimeout(function () { placeDeck(); spy(); }, 0);
  });

  /* ------------------------------------------------------- the actions */
  function post(path, body) {
    return fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) })
      .then(answer);
  }
  function answer(r) {
    if (r.status === 401) { location.href = 'login.html?next=' + encodeURIComponent(location.pathname); throw new Error('signed out'); }
    return r.json().catch(function () { return {}; }).then(function (j) {
      if (!r.ok) { var e = new Error(r.status === 403 ? 'You don’t have permission to do that.' : (j.error || 'That did not go through.')); e.field = j.field; e.status = r.status; throw e; }
      return j;
    });
  }
  function apply(fresh, poll) {
    if (!fresh || !R) return;
    if (!poll) ST.act = Date.now();
    if (fresh.docs) R.docs = fresh.docs;
    if (fresh.readiness !== undefined) R.readiness = fresh.readiness;
    if (fresh.visaReady !== undefined) R.visaReady = fresh.visaReady;
    if (fresh.standing) R.standing = fresh.standing;
    if (fresh.stage7) { R.stage7 = fresh.stage7; if (H.onStage7) H.onStage7(fresh.stage7); }
    try { if (typeof DOCSIG !== 'undefined' && typeof docSig === 'function') DOCSIG = docSig(R.docs); } catch (e) { /* the poll repaints once */ }
    paintAll();
  }
  function findFile(fid) {
    var hit = null;
    M.all.forEach(function (d) { d.files.concat(d.earlier).forEach(function (f) { if (String(f.id) === String(fid)) hit = { f: f, d: d, early: d.earlier.indexOf(f) >= 0 }; }); });
    return hit;
  }
  var isReview = function (f) { var s = String(f.state === 'bad' ? 'bad' : f.status || f.state); return s === 'wait' || s === 'bad'; };
  function verdict(fid, status, extra, quiet) {
    var hit = findFile(fid); if (!hit) return Promise.reject(new Error('That file is no longer on the list.'));
    var sid = oid();
    ST.busy[fid] = status === 'ok' ? 'Accepting…' : status === 'rescan' ? 'Sending the query…' : 'Undoing…';
    paintDocs();
    return post('/api/staff/student/' + sid + '/document/' + encodeURIComponent(hit.d.key) + '/file/' + encodeURIComponent(fid) + '/verdict', Object.assign({ status: status }, extra || {}))
      .then(function (j) {
        delete ST.busy[fid];
        if (String(oid()) !== String(sid)) return j;
        apply(j);
        if (!quiet) toast(status === 'ok' ? hit.d.name + ' verified' : status === 'rescan' ? 'Query sent · ' + hit.d.name : hit.d.name + ' is back in review');
        return j;
      }, function (er) { delete ST.busy[fid]; paintDocs(); throw er; });
  }
  function remove(fid) {
    var hit = findFile(fid); if (!hit) return Promise.resolve(null);
    if (!window.confirm('Remove ' + hit.f.file + ' from ' + hit.d.name + '? The student will see it as not uploaded.')) return Promise.resolve(null);
    var sid = oid();
    ST.busy[fid] = 'Removing…'; paintDocs();
    return fetch('/api/staff/student/' + sid + '/document/' + encodeURIComponent(hit.d.key) + '/file/' + encodeURIComponent(fid), { method: 'DELETE', credentials: 'same-origin' })
      .then(answer).then(function (j) { delete ST.busy[fid]; if (String(oid()) !== String(sid)) return null; apply(j); toast(hit.f.file + ' removed from ' + hit.d.name); return j; },
        function (er) { delete ST.busy[fid]; paintDocs(); toast(er.message, true); throw er; });
  }
  var PICK = null;
  function pick(cb) {
    if (!PICK) { PICK = document.createElement('input'); PICK.type = 'file'; PICK.hidden = true; PICK.id = 'sfPick'; document.body.appendChild(PICK); }
    try { if (typeof UPLOAD_ACCEPT !== 'undefined') PICK.accept = UPLOAD_ACCEPT; } catch (e) { /* any */ }
    PICK.value = '';
    PICK.onchange = function () { var f = PICK.files && PICK.files[0]; PICK.value = ''; if (f) cb(f); };
    PICK.click();
  }
  function upload(key, file, replaces) {
    var max = (typeof MAX_UPLOAD_MB !== 'undefined' ? MAX_UPLOAD_MB : 10);
    var bad = null;
    try { if (typeof notOurType === 'function') bad = notOurType(file.name); } catch (e) { bad = null; }
    if (bad) { toast(bad, true); return Promise.resolve(null); }
    if (file.size > max * 1024 * 1024) { toast('That file is over ' + max + ' MB. Nothing was uploaded.', true); return Promise.resolve(null); }
    var sid = oid(), slot = replaces ? replaces : 'k:' + key;
    ST.busy[slot] = 'Uploading… 0%'; paintDocs();
    return new Promise(function (ok, no) {
      var fd = new FormData();
      if (replaces) fd.append('replaces', replaces);
      fd.append('file', file, file.name);
      var x = new XMLHttpRequest();
      x.open('POST', '/api/staff/student/' + sid + '/document/' + encodeURIComponent(key) + '/file');
      x.withCredentials = true;
      x.upload.onprogress = function (e) { if (e.lengthComputable) { ST.busy[slot] = 'Uploading… ' + Math.round(100 * e.loaded / e.total) + '%'; var b = document.querySelector('.sfd-busy'); if (b) paintDocs(); } };
      x.onload = function () {
        delete ST.busy[slot];
        var j = {}; try { j = JSON.parse(x.responseText || '{}'); } catch (e) { j = {}; }
        if (x.status === 401) { location.href = 'login.html?next=' + encodeURIComponent(location.pathname); return; }
        if (x.status < 200 || x.status >= 300) { paintDocs(); var er = new Error(x.status === 403 ? 'You don’t have permission to do that.' : (j.error || 'That did not go through.')); toast(er.message, true); return no(er); }
        if (String(oid()) === String(sid)) apply(j);
        toast((replaces ? 'Replaced · ' : 'Uploaded · ') + titleOf(key) + (j.status === 'ok' ? ' — verified' : j.said ? ' — ' + String(j.said).toLowerCase() : ''));
        ok(j);
      };
      x.onerror = function () { delete ST.busy[slot]; paintDocs(); var er = new Error('The upload did not reach the server. Check the connection and try again.'); toast(er.message, true); no(er); };
      x.send(fd);
    });
  }

  /* ------------------------------------------------------ the query box */
  var REASONS = [
    ['unreadable', 'Unreadable, cut off or blurred', 'Please upload a clear scan of the full page — this one is hard to read.'],
    ['wrong', 'Wrong document uploaded', 'This looks like a different document. Please upload the one named here.'],
    ['expired', 'Expired or out of date', 'This one has expired. Please upload the current one.'],
    ['pages', 'Pages missing', 'Some pages are missing. Please upload the complete document.'],
    ['name', 'Name does not match the passport', 'The name on this document does not match your passport. Please check and re-upload, or send us the proof of name change.'],
    ['other', 'Something else (say what below)', ''],
  ];
  function queryBox(fid, back) {
    var hit = findFile(fid); if (!hit) return;
    var d = document.getElementById('sfQ');
    if (!d) { d = document.createElement('dialog'); d.id = 'sfQ'; d.setAttribute('aria-labelledby', 'sfQh'); document.body.appendChild(d); }
    d.innerHTML = '<form method="dialog" novalidate><div class="h"><h3 id="sfQh">Query · ' + esc(hit.d.name) + '</h3>'
      + '<p>Tell the student what is wrong. They see the reason and your message on their Documents screen and by email.</p></div>'
      + '<fieldset><legend>What is wrong</legend>' + REASONS.map(function (x, i) {
        return '<label><input type="radio" name="sfqr" value="' + x[0] + '"' + (i === 0 ? ' checked' : '') + '> ' + esc(x[1]) + '</label>';
      }).join('') + '</fieldset>'
      + '<div class="m"><label for="sfQm">Message to the student</label><textarea id="sfQm" maxlength="500"></textarea><span class="cnt" id="sfQc"></span></div>'
      + '<p class="err" id="sfQe" role="alert" hidden></p>'
      + '<div class="f"><button type="button" class="sf-btn" id="sfQx">Cancel</button><button type="submit" class="sf-btn pri" id="sfQs">Send query</button></div></form>';
    var ta = d.querySelector('#sfQm'), cnt = d.querySelector('#sfQc'), er = d.querySelector('#sfQe');
    var count = function () { cnt.textContent = ta.value.length + ' / 500'; };
    ta.value = REASONS[0][2]; count();
    d.querySelectorAll('input[name="sfqr"]').forEach(function (r0) { r0.onchange = function () { var x = REASONS.find(function (y) { return y[0] === r0.value; }); ta.value = x ? x[2] : ''; count(); ta.classList.remove('bad'); er.hidden = true; }; });
    ta.oninput = function () { count(); if (ta.value.trim()) { ta.classList.remove('bad'); er.hidden = true; } };
    var close = function () {
      if (d.open) d.close(); ST.q = null;
      /* The button that opened it may have been drawn again since. */
      var again = back && back.id !== 'sfPv' && document.body.contains(back) ? back
        : ST.pane ? (document.querySelector('#sfPv [data-pv="query"]') || document.querySelector('#sfPv [data-pv="remove"]') || document.getElementById('sfPvX'))
        : (document.querySelector('#sfdList [data-sfa="query"][data-fid="' + fid + '"]') || document.querySelector('#sfdList [data-sfa="view"][data-fid="' + fid + '"]') || document.getElementById('sfh-docs'));
      if (again) { if (again.id === 'sfh-docs') again.setAttribute('tabindex', '-1'); again.focus(); }
    };
    d.querySelector('#sfQx').onclick = close;
    d.oncancel = function (e) { e.preventDefault(); close(); };
    d.querySelector('form').onsubmit = function (e) {
      e.preventDefault();
      var reason = (d.querySelector('input[name="sfqr"]:checked') || {}).value || 'unreadable';
      var msg = ta.value.trim();
      if (reason === 'other' && !msg) { er.textContent = 'Say what is wrong'; er.hidden = false; ta.classList.add('bad'); ta.focus(); return; }
      if (msg.length > 500) { er.textContent = 'The message can be at most 500 characters.'; er.hidden = false; ta.focus(); return; }
      var go = d.querySelector('#sfQs'); go.disabled = true;
      verdict(fid, 'rescan', { reasonKey: reason, message: msg }).then(function () { close(); }, function (x) {
        go.disabled = false; er.textContent = x.message; er.hidden = false;
        if (x.field === 'message') { ta.classList.add('bad'); ta.focus(); }
      });
    };
    ST.q = { fid: fid };
    d.showModal();
    var first = d.querySelector('input[name="sfqr"]:checked'); if (first) first.focus();
  }

  /* ------------------------------------------------- the preview pane */
  function inReviewFiles() { return M.files.filter(function (x) { return isReview(x.f); }); }
  function openPane(fid, opener) {
    var hit = findFile(fid); if (!hit) return toast('That file is no longer on the list.', true);
    if (!ST.pane) {
      var sc = document.createElement('div'); sc.className = 'sfpv-scrim'; sc.id = 'sfPvS';
      var p = document.createElement('aside'); p.className = 'sfpv'; p.id = 'sfPv';
      p.setAttribute('role', 'dialog'); p.setAttribute('aria-modal', 'true'); p.setAttribute('aria-labelledby', 'sfPvH'); p.tabIndex = -1;
      document.body.appendChild(sc); document.body.appendChild(p);
      sc.addEventListener('click', function () { closePane(); });
      ST.pane = { fid: null, opener: opener || document.activeElement, shown: null };
    }
    if (ST.pane.fid !== String(fid)) ST.pane.at = Date.now();
    ST.pane.fid = String(fid);
    paintPane();
    var x = document.getElementById('sfPvX'); if (x) x.focus();
  }
  function closePane(msg) {
    if (!ST.pane) return;
    var back = ST.pane.opener;
    ['sfPv', 'sfPvS'].forEach(function (i) { var n = document.getElementById(i); if (n) n.remove(); });
    ST.pane = null;
    if (msg) toast(msg);
    if (back && document.body.contains(back)) back.focus();
    else { var h = document.getElementById('sfh-docs'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); } }
  }
  function paintPane() {
    var p = document.getElementById('sfPv'); if (!p || !ST.pane) return;
    var hit = findFile(ST.pane.fid);
    if (!hit) { closePane(); return; }
    var f = hit.f, d = hit.d, early = hit.early, st = String(f.state === 'bad' ? 'bad' : f.status || f.state);
    var k = d.files.indexOf(f), rev = inReviewFiles();
    var who = f.by === 'staff' ? 'Uploaded by ' + (f.byName || 'the office') : f.by === 'partner' ? 'From the agency' : 'From the student';
    var word = early ? ['early', 'Earlier version'] : st === 'ok' ? ['verified', 'Verified'] : st === 'rescan' ? ['queried', 'Queried'] : ['review', 'In review'];
    var idx = M.files.findIndex(function (x) { return String(x.f.id) === String(f.id); });
    var src = href(f), kind = kindOf(f.file), ed = canEdit() && !early;
    var Q = st === 'rescan' && f.query ? f.query : null;
    if (ST.pane.shown !== String(f.id)) {
      ST.pane.shown = String(f.id);
      p.innerHTML = '<div class="sfpv-h"><div><h2 id="sfPvH"></h2><small id="sfPvSub"></small></div><button type="button" class="sfpv-x" id="sfPvX" aria-label="Close the preview">×</button></div>'
        + '<div class="sfpv-n" id="sfPvN"></div>'
        + '<div class="sfpv-b" id="sfPvB">' + (kind === 'pdf' ? '<iframe title="Preview of ' + esc(f.file) + '" src="' + esc(src) + '?view=1"></iframe>'
          : kind === 'img' ? '<div class="img"><img alt="' + esc(f.file) + '" src="' + esc(src) + '?view=1"></div>'
          : '<div class="sfpv-dl">This file cannot be shown here.<br><a href="' + esc(src) + '" download>Download to view</a></div>') + '</div>'
        + '<div class="sfpv-k" id="sfPvK"></div><div class="sfpv-a" id="sfPvA"></div>';
      p.querySelector('#sfPvX').onclick = function () { closePane(); };
    }
    p.querySelector('#sfPvH').textContent = f.file;
    p.querySelector('#sfPvSub').textContent = [d.name + (d.required ? ' · required' : ''), who + (f.at ? ' · ' + day(f.at) : ''), !early && d.files.length > 1 ? 'file ' + (k + 1) + ' of ' + d.files.length : early ? 'earlier version' : ''].filter(Boolean).join(' · ');
    p.querySelector('#sfPvN').innerHTML = '<span>' + plural(rev.length, 'file', 'files') + ' still to check</span><span class="sp">'
      + '<button type="button" class="sf-btn" data-pv="prev"' + (idx <= 0 ? ' disabled' : '') + '>← Previous</button>'
      + '<button type="button" class="sf-btn" data-pv="next"' + (rev.length && !(rev.length === 1 && String(rev[0].f.id) === String(f.id)) ? '' : ' disabled') + '>Next to check →</button></span>';
    p.querySelector('#sfPvK').innerHTML = (ed && st !== 'ok' ? '<kbd>A</kbd> accept · <kbd>Q</kbd> query · ' : '') + '<kbd>←</kbd><kbd>→</kbd> previous / next to check · <kbd>Esc</kbd> close'
      + ' · <a href="' + esc(src) + '" download>Download</a>';
    var busy = ST.busy[f.id];
    p.querySelector('#sfPvA').innerHTML = (Q ? '<p class="sfd-q sfpv-q">' + esc(['Queried', Q.reasonLabel, day(Q.at), Q.by].filter(Boolean).join(' · ')) + (Q.message ? '<em>' + esc(Q.message) + '</em>' : '') + '</p>' : '')
      + '<span class="sfp ' + word[0] + '"><i></i>' + word[1] + '</span>'
      + (busy ? '<span class="sfd-busy" role="status">' + esc(busy) + '</span>' : ed ? '<span class="sp">'
        + '<button type="button" class="sf-btn rm" data-pv="remove">Remove</button>'
        + '<button type="button" class="sf-btn" data-pv="replace">Replace</button>'
        + (st === 'ok' ? '' : '<button type="button" class="sf-btn" data-pv="query">Query…</button>'
          + (st === 'bad' ? '<button type="button" class="sf-btn acc" disabled title="' + esc(f.stateSaid || '') + '">Accept</button>' : '<button type="button" class="sf-btn acc" data-pv="accept">' + I.tick + 'Accept</button>'))
        + '</span>' : '');
  }
  function paneNext(fromId) {
    var rev = inReviewFiles(); if (!rev.length) return null;
    var i = M.files.findIndex(function (x) { return String(x.f.id) === String(fromId); });
    for (var n = 1; n <= M.files.length; n++) {
      var x = M.files[((i < 0 ? -1 : i) + n) % M.files.length];
      if (x && isReview(x.f) && String(x.f.id) !== String(fromId)) return x.f.id;
    }
    return null;
  }
  function paneAct(what) {
    if (!ST.pane) return;
    var fid = ST.pane.fid, hit = findFile(fid); if (!hit) return;
    var st = String(hit.f.state === 'bad' ? 'bad' : hit.f.status || hit.f.state);
    var edit = canEdit() && !hit.early;
    if (what === 'next') { var n = paneNext(fid); if (n) openPane(n); return; }
    if (what === 'prev') { var i = M.files.findIndex(function (x) { return String(x.f.id) === String(fid); }); if (i > 0) openPane(M.files[i - 1].f.id); return; }
    if (!edit) return;
    if (what === 'accept' && st !== 'ok' && st !== 'bad') {
      verdict(fid, 'ok', null, true).then(function () {
        toast(hit.d.name + ' verified');
        var n = paneNext(fid);
        if (n) openPane(n); else closePane('All checked — nothing left in review');
      }, function (er) { toast(er.message, true); paintPane(); });
    } else if (what === 'query' && st !== 'ok') queryBox(fid, document.getElementById('sfPv'));
    else if (what === 'replace') pick(function (file) {
      var before = {}; hit.d.files.forEach(function (f) { before[f.id] = 1; });
      upload(hit.d.key, file, fid).then(function (j) {
        if (!j || !ST.pane) return;
        var d2 = M.all.find(function (d) { return d.key === hit.d.key; });
        var nf = d2 && d2.files.find(function (f) { return !before[f.id]; });
        if (nf) openPane(nf.id); else paintPane();
      }, function () { /* said */ });
    });
    else if (what === 'remove') remove(fid).then(function (j) {
      if (!j) return;
      var n = paneNext(fid); if (n) openPane(n); else closePane();
    }, function () { /* said */ });
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('#sfPv [data-pv]'); if (!b || b.disabled) return;
    paneAct(b.dataset.pv);
  });
  document.addEventListener('keydown', function (e) {
    if (!ST.pane) return;
    var qd = document.getElementById('sfQ');
    if (qd && qd.open) return;
    if (e.key === 'Tab') {
      var p = document.getElementById('sfPv'); if (!p) return;
      var F = [].slice.call(p.querySelectorAll('button:not([disabled]),a[href],iframe,[tabindex]:not([tabindex="-1"])')).filter(function (n) { return n.offsetParent !== null || n.tagName === 'IFRAME'; });
      if (!F.length) return;
      var i = F.indexOf(document.activeElement);
      if (!p.contains(document.activeElement)) { e.preventDefault(); F[0].focus(); return; }
      if (e.shiftKey && i <= 0) { e.preventDefault(); F[F.length - 1].focus(); }
      else if (!e.shiftKey && i === F.length - 1) { e.preventDefault(); F[0].focus(); }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.repeat && e.key !== 'Escape') { e.preventDefault(); return; }
    var t = e.target, tn = t && t.tagName;
    if (tn === 'INPUT' || tn === 'TEXTAREA' || tn === 'SELECT' || (t && t.isContentEditable)) return;
    if (e.key === 'Escape') { e.preventDefault(); closePane(); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); paneAct('next'); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); paneAct('prev'); return; }
    var k = String(e.key).toLowerCase();
    if (k === 'a' || k === 'q') {
      var hit = findFile(ST.pane.fid); if (!hit || hit.early) return;
      var st = String(hit.f.state === 'bad' ? 'bad' : hit.f.status || hit.f.state);
      if (st === 'ok' || ST.busy[hit.f.id]) return;
      /* A key held or pressed twice never accepts a file nobody has seen. */
      if (Date.now() - (ST.pane.at || 0) < 350) { e.preventDefault(); return; }
      e.preventDefault(); paneAct(k === 'a' ? 'accept' : 'query');
    }
  });

  /* ----------------------------------------------- the page's buttons */
  function uploadFor(btn) {
    var box = document.getElementById('sfdUp'); if (!box) return;
    var open = box.hidden;
    box.hidden = !open; if (btn) btn.setAttribute('aria-expanded', String(open));
    if (!open) return;
    var opt = function (d) { return '<option value="' + esc(d.key) + '">' + esc(d.name) + '</option>'; };
    box.innerHTML = '<label for="sfUpK" style="font:700 12.4px var(--sans)">Which document</label>'
      + '<select id="sfUpK"><optgroup label="Application documents · required">' + M.req.map(opt).join('') + '</optgroup>'
      + '<optgroup label="Application documents · strengthen the file">' + M.str.map(opt).join('') + '</optgroup>'
      + '<optgroup label="Visa documents">' + M.visa.map(opt).join('') + '</optgroup></select>'
      + '<button type="button" class="sf-btn pri" data-sfa="upgo">Choose the file</button>'
      + '<button type="button" class="sf-btn" data-sfa="upfor">Cancel</button>';
    box.querySelector('select').focus();
  }
  function flashRow(key) {
    var row = document.querySelector('.sfd-row[data-dockey="' + (window.CSS && CSS.escape ? CSS.escape(key) : key) + '"]');
    if (!row) return;
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    row.classList.add('flash'); setTimeout(function () { row.classList.remove('flash'); }, 3000);
  }
  function editProfile() {
    var p = (R && R.profile) || {};
    var d = document.getElementById('sfP');
    if (!d) { d = document.createElement('dialog'); d.id = 'sfP'; d.setAttribute('aria-labelledby', 'sfPh'); document.body.appendChild(d); }
    var F = [['d_course', 'Degree'], ['d_uni', 'University'], ['d_cgpa', 'CGPA'], ['e_test', 'English test'], ['e_score', 'English score'], ['g_country', 'Destination'], ['g_intake', 'Intake'], ['b_total', 'Budget']];
    d.innerHTML = '<form novalidate><h3 id="sfPh">Edit profile</h3><p>The student is told on their thread which boxes changed. The rest of their profile is on their own Profile screen.</p>'
      + '<div class="g">' + F.map(function (f) { return '<label>' + esc(f[1]) + '<input name="' + f[0] + '" value="' + esc(p[f[0]] == null ? '' : p[f[0]]) + '" maxlength="200"></label>'; }).join('') + '</div>'
      + '<p class="err" role="alert" hidden></p><div class="f"><button type="button" class="sf-btn" data-x>Cancel</button><button type="submit" class="sf-btn pri">Save</button></div></form>';
    var back = document.activeElement;
    var close = function () { if (d.open) d.close(); if (back && document.body.contains(back)) back.focus(); };
    d.querySelector('[data-x]').onclick = close;
    d.oncancel = function (e) { e.preventDefault(); close(); };
    d.querySelector('form').onsubmit = function (e) {
      e.preventDefault();
      var body = {}, er = d.querySelector('.err');
      F.forEach(function (f) { var v = d.querySelector('[name="' + f[0] + '"]').value.trim(); if (v !== String(p[f[0]] == null ? '' : p[f[0]])) body[f[0]] = v; });
      if (!Object.keys(body).length) { close(); return; }
      var sid = oid();
      fetch('/api/staff/student/' + sid + '/profile', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: body }) })
        .then(answer).then(function () { close(); toast('Profile saved'); if (H.reload) H.reload(); }, function (x) { er.textContent = x.message; er.hidden = false; });
    };
    d.showModal();
    var i0 = d.querySelector('input'); if (i0) i0.focus();
  }
  /* ------------------------------------- patch 350: edit student details */
  /*
   * The name, the sign-in email and the mobile, for an admin or the
   * student's own counsellor (the server checks again); the counsellor for an
   * admin only, through the same route as the Students list's dropdown.
   * Errors stay in the dialog beside their box with what was typed kept, and
   * an error goes as soon as its box is changed. Nothing changed, nothing
   * written: Save just closes.
   */
  var DET_MSG = { name: 'Enter the student’s full name.', email: 'Enter a valid email address, e.g. name@example.com.', phone: 'Enter the mobile number with its country code, e.g. +91 98765 43210.' };
  function detCheck(v) {
    var e = {};
    var n = v.name.replace(/\s+/g, ' ').trim();
    if (n.length < 2) e.name = DET_MSG.name; else if (n.length > 80) e.name = 'Keep the name to 80 characters or fewer.';
    if (!(v.noneOk && !v.email.trim()) && (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email.trim()) || v.email.trim().length > 120)) e.email = DET_MSG.email;
    var ph = v.phone.trim();
    if (ph) {
      var dg = ph.replace(/\D/g, ''), t10 = dg.length === 12 && /^91/.test(dg) ? dg.slice(2) : dg.length === 11 && /^0/.test(dg) ? dg.slice(1) : dg;
      var indian = /^[6-9]\d{9}$/.test(t10) && /^[\d\s()+-]+$/.test(ph);
      if (!indian && (!/^\+[\d\s().-]+$/.test(ph) || dg.length < 8 || dg.length > 15)) e.phone = DET_MSG.phone;
    }
    return e;
  }
  function editDetails() {
    if (!R || !R.canEditDetails) return;
    var r = R, admin = H.role ? H.role() === 'admin' : false;
    var sid = String(r.student.id);
    var base = { name: r.student.name || '', email: r.student.email || '', phone: r.student.phone || '', cid: r.counsellor ? String(r.counsellor.id) : '' };
    var pkg = r.package && r.package.package ? r.package.package : (r.orders && r.orders[0] && r.orders[0].package) || 'No package';
    var first = String(base.name).split(' ')[0] || 'the student';
    var d = document.getElementById('sfD');
    if (!d) { d = document.createElement('dialog'); d.id = 'sfD'; d.setAttribute('aria-labelledby', 'sfDh'); document.body.appendChild(d); }
    var field = function (k, label, type, extra) {
      return '<label class="' + (k === 'email' ? 'full' : '') + '">' + label
        + '<input name="' + k + '" type="' + type + '" value="' + esc(base[k]) + '" aria-describedby="sfDe-' + k + '"' + (extra || '') + '>'
        + '<p class="fe" id="sfDe-' + k + '" hidden></p></label>';
    };
    d.innerHTML = '<form novalidate><h3 id="sfDh">Edit student details</h3>'
      + '<p class="sub">Changes are saved to ' + esc(first) + '’s account and written to the file’s Activity.</p>'
      + '<div class="g">'
      + field('name', 'Full name', 'text', ' maxlength="80" autocomplete="off" required')
      + field('email', base.email ? 'Email <i>— they sign in with this</i>' : 'Email <i>— optional; none on the file yet</i>', 'email', ' maxlength="120" autocomplete="off"' + (base.email ? ' required' : ''))
      + field('phone', 'Mobile <i>— optional, with country code</i>', 'tel', ' maxlength="24" autocomplete="off" placeholder="+91 98765 43210"')
      + (admin
        ? '<label>Counsellor<select name="cid" aria-describedby="sfDe-cid"><option value="">Unassigned</option>'
          + (r.counsellor ? '<option value="' + esc(r.counsellor.id) + '" selected>' + esc(r.counsellor.name) + '</option>' : '') + '</select><p class="fe" id="sfDe-cid" hidden></p></label>'
        : '<div class="ro">Counsellor<b>' + esc(r.counsellor ? r.counsellor.name : 'Unassigned') + '</b></div>')
      + '<div class="ro">Student ID<b>' + esc(r.student.id) + '</b></div>'
      + '<div class="ro">Package<b>' + esc(pkg) + '</b></div>'
      + '</div>'
      + '<p class="warn" id="sfDw" role="status" hidden></p>'
      + '<p class="err" role="alert" hidden></p>'
      + '<div class="f"><button type="button" class="sf-btn" data-x>Cancel</button><button type="submit" class="sf-btn pri" id="sfDs">Save changes</button></div></form>';
    var form = d.querySelector('form'), er = d.querySelector('.err'), warn = d.querySelector('#sfDw');
    var inp = function (k) { return d.querySelector('[name="' + k + '"]'); };
    var setErr = function (k, msg) {
      var el = inp(k), p = d.querySelector('#sfDe-' + k); if (!el || !p) return;
      if (msg) { p.textContent = msg; p.hidden = false; el.setAttribute('aria-invalid', 'true'); }
      else { p.textContent = ''; p.hidden = true; el.removeAttribute('aria-invalid'); }
    };
    var showWarn = function () {
      var now = inp('email').value.trim().toLowerCase();
      if (now && now !== String(base.email).toLowerCase()) {
        warn.textContent = r.student.noEmail
          ? 'Glovels does not email this student, so nobody is told about the change.'
          : !base.email ? 'This becomes the email ' + first + ' signs in with. We will email the new address.'
          : 'Changing the email changes how ' + first + ' signs in. The password stays the same, and we will email both the old and the new address.';
        warn.hidden = false;
      } else warn.hidden = true;
    };
    ['name', 'email', 'phone', 'cid'].forEach(function (k) {
      var el = inp(k); if (!el) return;
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', function () { setErr(k, ''); er.hidden = true; if (k === 'email') showWarn(); });
    });
    if (admin) {
      fetch('/api/staff/counsellors', { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(answer).then(function (j) {
        var sel = inp('cid'); if (!sel) return;
        var keep = sel.value;
        var list = (j.counsellors || []).slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
        sel.innerHTML = '<option value="">Unassigned</option>' + list.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name) + (c.role === 'admin' ? ' (admin)' : '') + '</option>'; }).join('')
          + (base.cid && !list.some(function (c) { return String(c.id) === base.cid; }) && r.counsellor ? '<option value="' + esc(base.cid) + '">' + esc(r.counsellor.name) + ' (account closed)</option>' : '');
        sel.value = keep;
      }, function () { /* the current one stays offered */ });
    }
    var back = document.activeElement, busy = false;
    var close = function () { if (d.open) d.close(); var eb = document.getElementById('sfEditDet'); var to = back && document.body.contains(back) ? back : eb; if (to) to.focus(); };
    d.querySelector('[data-x]').onclick = function () { if (!busy) close(); };
    d.oncancel = function (e) { e.preventDefault(); if (!busy) close(); };
    form.onsubmit = function (e) {
      e.preventDefault();
      if (busy) return;
      er.hidden = true;
      var v = { name: inp('name').value, email: inp('email').value, phone: inp('phone').value, cid: inp('cid') ? inp('cid').value : base.cid, noneOk: !String(base.email).trim() };
      var bad = detCheck(v), keys = Object.keys(bad);
      ['name', 'email', 'phone'].forEach(function (k) { setErr(k, bad[k] || ''); });
      if (keys.length) { inp(keys[0]).focus(); return; }
      var body = {}, nm = v.name.replace(/\s+/g, ' ').trim();
      if (nm !== String(base.name).replace(/\s+/g, ' ').trim()) body.name = nm;
      if (v.email.trim().toLowerCase() !== String(base.email).toLowerCase()) body.email = v.email.trim();
      if (v.phone.trim() !== String(base.phone)) body.phone = v.phone.trim();
      var cidChanged = admin && String(v.cid) !== String(base.cid);
      if (!Object.keys(body).length && !cidChanged) { close(); return; }
      busy = true;
      var btn = d.querySelector('#sfDs'), cx = d.querySelector('[data-x]'); btn.disabled = true; cx.disabled = true; btn.textContent = 'Saving…';
      var done = function () { busy = false; btn.disabled = false; cx.disabled = false; btn.textContent = 'Save changes'; };
      var said = [];
      var step1 = Object.keys(body).length
        ? fetch('/api/staff/student/' + encodeURIComponent(sid) + '/details', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) })
          .then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (j) {
              if (res.status === 401) { location.href = 'login.html?next=' + encodeURIComponent(location.pathname); throw new Error('signed out'); }
              if (!res.ok) { var x = new Error(j.error || (res.status === 403 ? 'You don’t have permission to do that.' : 'That did not go through.')); x.fields = j.fields || (j.field ? [{ field: j.field, why: j.error }] : []); throw x; }
              return j;
            });
          }).then(function (j) {
            /* Saved: what is now stored is the new starting point, so a
               counsellor change that fails below is retried alone. */
            if (j.student) { base.name = j.student.name; base.email = j.student.email; base.phone = j.student.phone || ''; }
            (j.changed || []).forEach(function (k) { said.push(k === 'phone' ? 'mobile' : k); });
            if (H.details) { try { H.details(j); } catch (x) { /* the page repaints next time */ } }
          })
        : Promise.resolve();
      step1.then(function () {
        if (!cidChanged) return;
        return fetch('/api/staff/student/' + encodeURIComponent(sid) + '/counsellor', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ counsellorId: v.cid ? Number(v.cid) : null }) })
          .then(answer).then(function () { base.cid = String(v.cid); said.push('counsellor'); }, function (x) { x.fields = [{ field: 'cid', why: x.message }]; throw x; });
      }).then(function () {
        done(); close();
        toast(said.length ? 'Saved · ' + said.join(', ').replace(/^./, function (c) { return c.toUpperCase(); }) + ' updated' : 'Saved');
        if (H.saved) H.saved(); else if (H.reload) H.reload();
      }, function (x) {
        done();
        if (x && x.message === 'signed out') return;
        var f = (x && x.fields) || [];
        f.forEach(function (o) { setErr(o.field, o.why); });
        if (!f.length || !f.some(function (o) { return inp(o.field); })) { er.textContent = (x && x.message) || 'That did not go through.'; er.hidden = false; }
        var firstBad = f.length && inp(f[0].field); if (firstBad) firstBad.focus();
        if (said.length) { if (H.saved) H.saved(); else if (H.reload) H.reload(); }
      });
    };
    d.showModal();
    showWarn();
    inp('name').focus();
  }
  document.addEventListener('click', function (e) {
    var c = e.target.closest && e.target.closest('[data-sfcopy]');
    if (c) { copy(c.dataset.sfcopy, c.dataset.sfwhat || 'Text'); return; }
    var acct = e.target.closest && e.target.closest('#sfAcct');
    var menu = document.getElementById('sfAcctM');
    if (acct && menu) { var op = menu.hidden; menu.hidden = !op; acct.setAttribute('aria-expanded', String(op)); if (op) { var f0 = menu.querySelector('button'); if (f0) f0.focus(); } return; }
    if (menu && !menu.hidden && !(e.target.closest && e.target.closest('#sfAcctM'))) { menu.hidden = true; var a0 = document.getElementById('sfAcct'); if (a0) a0.setAttribute('aria-expanded', 'false'); }
    if (menu && !menu.hidden && e.target.closest && e.target.closest('#sfAcctM button')) { setTimeout(function () { menu.hidden = true; var a1 = document.getElementById('sfAcct'); if (a1) a1.setAttribute('aria-expanded', 'false'); }, 0); }
    if (e.target.closest && e.target.closest('#sfEditProf')) { editProfile(); return; }
    if (e.target.closest && e.target.closest('#sfEditDet')) { editDetails(); return; }
    var g = e.target.closest && e.target.closest('[data-sfgo]');
    if (g) { goSection(g.dataset.sfgo, true); return; }
    var b = e.target.closest && e.target.closest('#sfRoot [data-sfa]');
    if (!b || b.disabled) return;
    var a = b.dataset.sfa, fid = b.dataset.fid, key = b.dataset.key;
    if (a === 'view') {
      /* A plain click previews; Ctrl/⌘-click still opens the address. */
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return;
      e.preventDefault(); return openPane(fid, b);
    }
    if (a === 'filter') { ST.filter = b.dataset.f; paintDocs(); var nb = document.querySelector('#sfdF [data-f="' + ST.filter + '"]'); if (nb) nb.focus(); return; }
    if (a === 'group') { ST.groups[b.dataset.g] = b.getAttribute('aria-expanded') !== 'true'; paintDocs(); var gb = document.querySelector('#sfdList [data-sfa="group"][data-g="' + b.dataset.g + '"]'); if (gb) gb.focus(); return; }
    if (a === 'ev') { ST.ev[key] = !ST.ev[key]; paintDocs(); var eb = document.querySelector('#sfdList [data-sfa="ev"][data-key="' + key + '"]'); if (eb) eb.focus(); return; }
    if (a === 'accept') return verdict(fid, 'ok').catch(function (er) { toast(er.message, true); });
    if (a === 'undo') return verdict(fid, '').catch(function (er) { toast(er.message, true); });
    if (a === 'query') return queryBox(fid, b);
    if (a === 'remove') return remove(fid).catch(function () { /* said */ });
    if (a === 'replace') return pick(function (file) { upload(key, file, fid).catch(function () { /* said */ }); });
    if (a === 'upload') return pick(function (file) { upload(key, file).catch(function () { /* said */ }); });
    if (a === 'upfor') return uploadFor(document.querySelector('#sfRoot [data-sfa="upfor"].pri'));
    if (a === 'upgo') { var k2 = (document.getElementById('sfUpK') || {}).value; if (!k2) return; return pick(function (file) { upload(k2, file).then(function (j) { if (!j) return; var bx = document.getElementById('sfdUp'); if (bx) bx.hidden = true; ST.filter = 'all'; paintDocs(); flashRow(k2); }, function () { /* said */ }); }); }
    if (a === 'next') { var n = inReviewFiles(); if (!n.length) return toast('Nothing left to check'); return openPane(n[0].f.id, b); }
    if (a === 'jr') { var go = b.dataset.go; if (go === 'tasks') selectTab('tasks'); else goSection(go); return; }
    if (a === 'pend') {
      var dd = b.dataset.do;
      if (dd === 'tasks') return selectTab('tasks');
      if (dd === 'next') { var n2 = inReviewFiles(); if (n2.length) openPane(n2[0].f.id, b); else toast('Nothing left to check'); return; }
      if (dd === 'move') { if (window.GlvS7 && GlvS7.moveTo) { b.disabled = true; GlvS7.moveTo(oid(), b.dataset.to).catch(function () { b.disabled = false; }); } return; }
      return goSection(dd, true);
    }
  });
  document.addEventListener('keydown', function (e) {
    var menu = document.getElementById('sfAcctM');
    if (menu && !menu.hidden && e.key === 'Escape') { menu.hidden = true; var a = document.getElementById('sfAcct'); if (a) { a.setAttribute('aria-expanded', 'false'); a.focus(); } }
    if (menu && !menu.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      var L = [].slice.call(menu.querySelectorAll('button')), i = L.indexOf(document.activeElement);
      e.preventDefault(); L[(i + (e.key === 'ArrowDown' ? 1 : -1) + L.length) % L.length].focus();
    }
  });

  /* -------------------------------------------- the student list rail */
  var RAIL_KEY = 'glovels:sfList';
  function railOn() {
    var v = null; try { v = localStorage.getItem(RAIL_KEY); } catch (e) { v = null; }
    return v ? v === 'rail' : window.innerWidth < 1100;
  }
  function setRail(on, remember) {
    var cols = document.querySelector('.p-cols.aside'); if (!cols) return;
    cols.classList.toggle('sf-rail', on);
    var b = document.getElementById('sfListT');
    if (b) { b.setAttribute('aria-expanded', String(!on)); b.setAttribute('aria-label', on ? 'Open the student list' : 'Collapse the student list'); b.title = on ? 'Open the student list' : 'Collapse the student list'; }
    if (remember) { try { localStorage.setItem(RAIL_KEY, on ? 'rail' : 'open'); } catch (e) { /* this visit only */ } }
    setTimeout(function () { placeDeck(); }, 0);
  }
  function railInit() {
    var cols = document.querySelector('.p-cols.aside'); if (!cols || document.getElementById('sfListT')) return;
    var card = cols.firstElementChild; if (!card) return;
    card.classList.add('sf-listcard');
    var h = card.firstElementChild; if (h) h.classList.add('sf-lh');
    if (h && h.nextElementSibling) h.nextElementSibling.classList.add('sf-lf');
    var b = document.createElement('button'); b.type = 'button'; b.id = 'sfListT'; b.className = 'sf-lt'; b.innerHTML = I.side;
    b.onclick = function () { setRail(!cols.classList.contains('sf-rail'), true); };
    if (h) h.insertBefore(b, h.firstChild);
    setRail(railOn(), false);
  }

  /* --------------------------------------------------------- the API */
  window.GlvFile = {
    init: function (hooks) { H = hooks || {}; if (!H.toast) H.toast = sfToast; if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', railInit); else railInit(); },
    toast: sfToast,
    band: band, deck: deck, profile: profile, docsHead: docsHead, head: head, empty: empty, icons: I,
    /* The open file is in the page; draw everything that moves. */
    mount: function (r) {
      var sid = r && r.student ? String(r.student.id) : null;
      if (sid !== ST.sid) { ST = { sid: sid, filter: null, groups: {}, ev: {}, pane: null, q: null, busy: {}, tab: 'file' }; var o1 = document.getElementById('sfPv'); if (o1) o1.remove(); var o2 = document.getElementById('sfPvS'); if (o2) o2.remove(); }
      R = r;
      M = model(R);
      if (!ST.filter) ST.filter = M.all.some(function (d) { return d.status === 'review' || d.status === 'queried'; }) ? 'check' : 'all';
      paintAll();
      placeDeck(); spy();
    },
    stage7: function (row) { if (!R || !row) return; R.stage7 = row; paintAll(); },
    apply: apply,
    model: function () { return M; },
    record: function () { return R; },
    rowLine: function (s) {
      if (!R || !R.stage7 || !s || String(s.id) !== String(ST.sid)) return '';
      if (closedOf()) return '';
      var r7 = R.stage7;
      return (r7.onHold ? 'On hold' : r7.status.label) + ' · Stage ' + r7.stageIndex;
    },
    /* Patch 288's deep link (…&doc=<key>): open the row wherever it is. */
    showDoc: function (key) {
      if (!M) return false;
      var d = M.all.find(function (x) { return x.key === String(key); }); if (!d) return false;
      if (!passes(d, ST.filter)) ST.filter = 'all';
      ST.groups[d.group] = true;
      paintDocs();
      setTimeout(function () { flashRow(d.key); }, 30);
      return true;
    },
    lastAct: function () { return ST.act || 0; },
    openTab: function (sid) { return sid != null && String(sid) !== String(ST.sid) ? 'file' : (ST.tab || 'file'); },
    rail: setRail,
    editDetails: editDetails,
  };
})();
