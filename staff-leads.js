/* Patch 346: THE LEADS PAGE AS A DAILY WORK QUEUE.
 *
 * Spec: "Leads page redesign: Development requirements" (6 Dec 2026).
 * Four clickable counts, one Stage per lead, Log contact from the row, a
 * Comments column and a History & comments panel, a close reason for Not
 * interested, archiving only what was ticked (with a reason, Undo and an
 * Archived tab), "Needs action first", and a phone view for counsellors.
 *
 * Every rule is checked on the server (server/leadbook.js); this only draws
 * what the server says the person may do. Free text is always put on the
 * screen as text, never as HTML.
 *
 * window.GlvLeads = { start(me), reload(), openPanel(id), drawer }
 */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return [].slice.call((r || document).querySelectorAll(s)); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  /* ------------------------------------------------------------- styles */
  var CSS = [
    '.lb-top{display:flex;align-items:center;gap:14px;flex-wrap:wrap}.lb-top h1{margin:0}.lb-top .grow{flex:1}',
    '.lbcounts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:4px 0 16px}',
    '.lbcount{appearance:none;text-align:left;cursor:pointer;background:#fff;border:1px solid var(--line,#e3e8ef);border-radius:14px;padding:13px 16px;font:inherit;color:var(--navy-900,#0b1e31);transition:border-color .12s,background .12s,box-shadow .12s}',
    '.lbcount b{display:block;font:800 26px/1.1 var(--disp,inherit);color:#0b1e31}.lbcount.amber b{color:#a86a00}',
    '.lbcount span{display:block;margin-top:4px;font:600 12.8px/1.35 var(--sans,inherit);color:var(--muted,#5d6b7a)}',
    '.lbcount:hover{border-color:#1c4d78}.lbcount.on{border-color:#13385c;background:#f3f7fc;box-shadow:inset 0 0 0 1px #13385c}.lbcount.on span{color:#13385c}',
    '.lbcount:focus-visible,.lbt button:focus-visible,.lbt a:focus-visible,.lbt select:focus-visible,.lbpop button:focus-visible,.lbdlg button:focus-visible{outline:2px solid #1a4fb4;outline-offset:2px}',
    '.lbfilters{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 10px}',
    '.lbfilters select,.lbfilters input{padding:8px 10px;border:1.5px solid #d8dde4;border-radius:9px;font:500 13px/1.4 var(--sans,inherit);background:#fff;color:#0b1e31;max-width:200px}',
    '.lbfilters input.grow{flex:1;min-width:180px;max-width:none}.lbfilters .on{border-color:#13385c;background:#f3f7fc}',
    '.lbshow{margin:0 0 10px;font:600 12.6px/1.5 var(--sans,inherit);color:var(--muted,#5d6b7a)}.lbshow b{color:#0b1e31}',
    '.lbshow button{border:0;background:none;color:#1a4fb4;font:inherit;cursor:pointer;text-decoration:underline;padding:0 0 0 6px}',
    '.lbwhen{display:inline-flex;align-items:center;gap:2px}.lbwclr{border:0;background:none;color:#5d6b7a;font:700 16px/1 var(--sans,inherit);cursor:pointer;padding:4px 6px;border-radius:6px}.lbwclr:hover{color:#0b1e31;background:#eef2f6}',
    '.lbrange{padding:14px 16px;min-width:250px}.lbrange b{display:block;font:700 13px/1.4 var(--sans,inherit);color:#0b1e31;margin-bottom:10px}',
    '.lbrange label{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 8px;font:600 12.6px/1.3 var(--sans,inherit);color:#33465a}',
    '.lbrange input{padding:6px 8px;border:1.5px solid #d8dde4;border-radius:8px;font:500 13px/1.3 var(--sans,inherit);color:#0b1e31}',
    '.lbrange .err{margin:2px 0 8px;color:#a1261b;font:600 12.2px/1.4 var(--sans,inherit)}.lbrange .act{display:flex;justify-content:flex-end;gap:8px;margin-top:6px}',
    '.lbsel{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:9px 12px;margin:0 0 10px;border-radius:11px;background:#0d2338;color:#fff;font:600 13px/1.4 var(--sans,inherit)}',
    '.lbsel .btn{background:#fff;color:#0b1e31;border-color:#fff}.lbsel .lnk{border:0;background:none;color:#cfe0f5;cursor:pointer;font:inherit;text-decoration:underline}',
    '.lbcard{padding:0!important;overflow:visible}',
    /* the tab is not a card of its own: the filters sit on the page, the table is the card */
    '#t-book,#t-archived,#t-where{background:transparent!important;border:0!important;box-shadow:none!important;border-radius:0!important;padding:0!important}',
    '.lbt{width:100%;border-collapse:collapse;table-layout:fixed;font:500 13px/1.45 var(--sans,inherit)}',
    '.lbt th{text-align:left;font:700 11.2px/1.3 var(--sans,inherit);letter-spacing:.06em;text-transform:uppercase;color:var(--muted,#5d6b7a);padding:11px 10px;border-bottom:1px solid var(--line,#e3e8ef);background:#fafbfd}',
    '.lbt td{padding:12px 10px;border-bottom:1px solid #eef1f5;vertical-align:top;overflow-wrap:anywhere}',
    '.lbt tr:last-child td{border-bottom:0}.lbt tr.sel td{background:#f3f7fc}',
    '@media (max-width:1120px){.lbt col.c2{width:0}.lbt th:nth-child(3),#lbRows td:nth-child(3){display:none}}',
    '.lblog,.lbname,.lbline span,.lbstage,.lbsrc{white-space:nowrap}.lbname{max-width:100%;overflow:hidden;text-overflow:ellipsis;vertical-align:bottom}',
    '.lbt col.c0{width:36px}.lbt col.c1{width:27%}.lbt col.c2{width:92px}.lbt col.c3{width:128px}.lbt col.c4{width:21%}.lbt col.c5{width:136px}.lbt col.c6{width:19%}',
    '.lbwho{display:flex;gap:10px;align-items:flex-start;min-width:0}',
    '.lbav{flex:none;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;color:#fff;font:800 12px/1 var(--sans,inherit)}',
    '.lbwho-t{min-width:0;flex:1}.lbname{appearance:none;border:0;background:none;padding:0;font:700 13.6px/1.35 var(--sans,inherit);color:#0b1e31;cursor:pointer;text-align:left}',
    '.lbname:hover{text-decoration:underline}.lbref{font:600 11.2px/1.3 var(--sans,inherit);color:var(--muted,#5d6b7a);white-space:nowrap;margin-left:4px}',
    '.lbaddname{border:0;background:none;padding:0;margin-left:6px;color:#1a4fb4;font:700 11.8px/1 var(--sans,inherit);cursor:pointer}',
    '.lbenq{display:block;margin-top:2px;color:#33465a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:12.4px}',
    '.lbline{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px;font-size:12px;color:var(--muted,#5d6b7a)}',
    '.lbic{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:7px;border:1px solid #d8dde4;color:#13385c;background:#fff}',
    '.lbic:hover{border-color:#13385c}.lbic svg{width:13px;height:13px}.lbic.wa{color:#14803c}',
    '.lbsrc{display:inline-block;padding:2px 9px;border-radius:999px;font:700 11.4px/1.6 var(--sans,inherit);background:#eef2f6;color:#33465a;white-space:nowrap}',
    '.lbsrc.website{background:#eaf1fb;color:#13385c}.lbsrc.chat{background:#e6f3f6;color:#0f5e6e}.lbsrc.blog{background:#f1ecfb;color:#4b2e83}',
    '.lbform{display:inline-block;margin-left:4px;padding:1px 7px;border-radius:999px;border:1px solid #c9d6e8;background:#fff;color:#13385c;font:700 10.5px/1.6 var(--sans,inherit);white-space:nowrap;vertical-align:middle}',
    '.lbsrc.facebook{background:#e8eefc;color:#1d3f94}.lbsrc.whatsapp{background:#e6f6ec;color:#14603a}.lbsrc.google{background:#fdf2e3;color:#8a5a0b}',
    '.lbsrc.phone{background:#f0f0f2;color:#3d3d46}.lbsrc.instagram{background:#fdecf3;color:#a1246c}',
    '.lbstage{display:inline-flex;align-items:center;gap:5px;padding:4px 9px 4px 10px;border-radius:999px;border:1px solid transparent;cursor:pointer;font:700 12px/1.3 var(--sans,inherit);white-space:nowrap;background:#eef2f6;color:#33465a}',
    '.lbstage svg{width:11px;height:11px;flex:none}.lbstage:disabled{cursor:default}',
    '.lbstage.amber{background:#fdf3df;color:#8a5a0b;border-color:#f0d9a8}.lbstage.blue{background:#e7f0fc;color:#174a8b;border-color:#c8daf3}',
    '.lbstage.purple{background:#f2ecfc;color:#5a2f9a;border-color:#dccdf3}.lbstage.green{background:#e4f4ea;color:#14603a;border-color:#bfe0cc}',
    '.lbstage.grey{background:#eff1f4;color:#4a5665;border-color:#d9dee5}',
    '.lbreason{display:block;margin-top:4px;font-size:11.6px;color:var(--muted,#5d6b7a)}',
    '.lbcm{font-size:12.4px;color:#22364a}.lbcm .who{display:block;font:700 11.4px/1.4 var(--sans,inherit);color:var(--muted,#5d6b7a)}',
    '.lbcm .txt{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;cursor:pointer;white-space:pre-wrap}',
    '.lbcm .txt:hover{color:#0b1e31;text-decoration:underline}.lbcm .none{color:var(--muted,#5d6b7a)}',
    '.lbtag{display:inline-block;margin-right:5px;padding:0 6px;border-radius:5px;background:#eef2f6;color:#33465a;font:800 10px/1.7 var(--sans,inherit);letter-spacing:.05em;text-transform:uppercase}',
    '.lbtag.closed{background:#f6eceb;color:#7a2118}.lbtag.hist{background:#f2f4f7;color:#5d6b7a}',
    '.lblink{border:0;background:none;padding:0;margin-top:5px;color:#1a4fb4;font:700 12px/1.4 var(--sans,inherit);cursor:pointer;display:inline-block}',
    '.lblink:hover{text-decoration:underline}',
    '.lbown{width:100%;padding:6px 8px;border:1.5px solid #d8dde4;border-radius:8px;font:600 12.4px/1.3 var(--sans,inherit);background:#fff;color:#0b1e31}',
    '.lbown.empty{border-color:#e9c77d;background:#fff8e8;color:#8a5a0b}.lbown:disabled{opacity:1;background:#f7f8fa;color:#33465a;cursor:not-allowed}',
    '.lbown.empty:disabled{background:#fff8e8;color:#8a5a0b}',
    '.lbfu{font-size:12.3px;color:#22364a}.lbfu .l1{display:block;font-weight:700;color:#0b1e31}.lbfu .l2{display:block;color:var(--muted,#5d6b7a)}',
    '.lbfu .amber{color:#a86a00}.lbfu .late{color:#a86a00;font-weight:700}',
    '.lblog{margin-top:7px;padding:5px 11px;border-radius:8px;border:1.5px solid #13385c;background:#fff;color:#13385c;font:700 12px/1.3 var(--sans,inherit);cursor:pointer}',
    '.lblog:hover{background:#13385c;color:#fff}',
    '.lbempty{padding:36px 18px;text-align:center;color:var(--muted,#5d6b7a);font-size:13px}.lbempty b{display:block;color:#0b1e31;font-size:14.4px;margin-bottom:4px}',
    '.lbpager{display:flex;gap:6px;align-items:center;justify-content:flex-end;padding:10px 12px;border-top:1px solid #eef1f5;font:600 12.4px/1 var(--sans,inherit);color:var(--muted,#5d6b7a)}',
    '.lbpager button{padding:6px 11px;border-radius:8px;border:1px solid #d8dde4;background:#fff;cursor:pointer;font:inherit;color:#0b1e31}.lbpager button:disabled{opacity:.45;cursor:default}',
    /* popovers and dialogs */
    '.lbpop{position:absolute;z-index:320;width:340px;max-width:calc(100vw - 24px);background:#fff;border:1px solid #d6dde6;border-radius:14px;box-shadow:0 18px 50px rgba(11,30,49,.22);padding:14px 15px;font:500 13px/1.45 var(--sans,inherit);color:#0b1e31}',
    '.lbpop h4{margin:0 0 2px;font:800 14px/1.35 var(--sans,inherit)}.lbpop .sub{margin:0 0 10px;font-size:12px;color:var(--muted,#5d6b7a)}',
    '.lbpop .lbl{display:block;margin:10px 0 5px;font:700 11.4px/1.3 var(--sans,inherit);letter-spacing:.05em;text-transform:uppercase;color:var(--muted,#5d6b7a)}',
    '.lbseg{display:flex;flex-wrap:wrap;gap:5px}.lbseg label{position:relative}.lbseg input{position:absolute;opacity:0;pointer-events:none}',
    '.lbseg span{display:inline-block;padding:5px 10px;border-radius:8px;border:1.5px solid #d8dde4;font:600 12.4px/1.3 var(--sans,inherit);cursor:pointer;background:#fff}',
    '.lbseg input:checked+span{border-color:#13385c;background:#13385c;color:#fff}.lbseg input:focus-visible+span{outline:2px solid #1a4fb4;outline-offset:2px}',
    '.lbpop textarea,.lbdlg textarea,.lbpanel textarea{width:100%;box-sizing:border-box;padding:8px 10px;border:1.5px solid #d8dde4;border-radius:9px;font:500 13px/1.5 var(--sans,inherit);resize:vertical;min-height:62px;color:#0b1e31}',
    '.lbpop input[type=date],.lbpop input[type=text],.lbdlg input[type=text],.lbdlg select{padding:7px 9px;border:1.5px solid #d8dde4;border-radius:9px;font:500 13px/1.4 var(--sans,inherit);box-sizing:border-box}',
    '.lbhint{margin:10px 0 0;padding:7px 10px;border-radius:8px;background:#f3f7fc;color:#174a8b;font:600 12px/1.45 var(--sans,inherit)}',
    '.lberr{margin:10px 0 0;padding:7px 10px;border-radius:8px;background:#fdf3f2;border:1px solid #f0c8c4;color:#7a2118;font:600 12.2px/1.45 var(--sans,inherit)}',
    '.lbbtns{display:flex;gap:8px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap}',
    '.lbrsn{display:grid;gap:4px}.lbrsn label{display:flex;gap:8px;align-items:flex-start;padding:5px 7px;border-radius:8px;cursor:pointer;font:600 12.8px/1.4 var(--sans,inherit)}',
    '.lbrsn label:hover{background:#f3f7fc}.lbrsn.bad{outline:2px solid #e2a29a;border-radius:9px;background:#fdf6f5}',
    '.lbmenu{width:300px;padding:6px}.lbmenu button{display:block;width:100%;text-align:left;border:0;background:none;border-radius:9px;padding:8px 10px;cursor:pointer;font:inherit;color:#0b1e31}',
    '.lbmenu button:hover,.lbmenu button:focus{background:#f3f7fc;outline:none}.lbmenu button.cur{background:#eef3f9}',
    '.lbmenu button b{display:flex;align-items:center;gap:7px;font:700 13px/1.3 var(--sans,inherit)}.lbmenu button small{display:block;margin-top:2px;font:500 11.8px/1.4 var(--sans,inherit);color:var(--muted,#5d6b7a);padding-left:17px}',
    '.lbdot{width:10px;height:10px;border-radius:50%;flex:none}.lbdot.amber{background:#e0a32b}.lbdot.blue{background:#2f6fc4}.lbdot.purple{background:#7e4fc9}.lbdot.green{background:#2e9a5b}.lbdot.grey{background:#98a3b0}',
    '.lbscrim{position:fixed;inset:0;background:rgba(11,30,49,.38);z-index:330;display:grid;place-items:center;padding:16px}',
    '.lbdlg{width:470px;max-width:100%;max-height:calc(100vh - 32px);overflow:auto;background:#fff;border-radius:16px;box-shadow:0 26px 70px rgba(11,30,49,.42);padding:18px 20px;font:500 13px/1.5 var(--sans,inherit);color:#0b1e31}',
    '.lbdlg h3{margin:0 0 6px;font:800 16px/1.3 var(--disp,inherit)}.lbdlg p{margin:0 0 10px;color:#33465a}',
    '.lbdlg .warn{padding:8px 10px;border-radius:9px;background:#fff8e6;border:1px solid #f1d9a0;color:#6b4a07;font-weight:600}',
    '.lbtoast{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:420;display:flex;gap:14px;align-items:center;background:#0b1e31;color:#fff;padding:12px 16px 12px 18px;border-radius:13px;box-shadow:0 18px 50px rgba(11,30,49,.4);font:600 13.4px/1.45 var(--sans,inherit);max-width:min(560px,calc(100vw - 24px))}',
    '.lbtoast.bad{background:#7a2118}.lbtoast button{border:1.5px solid #fff;background:none;color:#fff;border-radius:8px;padding:5px 12px;font:800 12.6px/1 var(--sans,inherit);cursor:pointer}',
    /* the panel */
    '.lbpanel{position:fixed;top:0;right:0;bottom:0;width:min(520px,100vw);z-index:300;background:#fff;box-shadow:-18px 0 50px rgba(11,30,49,.2);display:flex;flex-direction:column;transform:translateX(102%);transition:transform .18s;font:500 13px/1.5 var(--sans,inherit);color:#0b1e31}',
    '.lbpanel.open{transform:none}.lbpanel .hd{padding:16px 18px 12px;border-bottom:1px solid #e9edf2}.lbpanel .bd{padding:14px 18px 24px;overflow:auto;flex:1}',
    '.lbpanel .x{position:absolute;top:10px;right:12px;width:34px;height:34px;border-radius:9px;border:1px solid #d8dde4;background:#fff;font:700 20px/1 var(--sans,inherit);cursor:pointer;color:#33465a}',
    '.lbpanel h3{margin:0 44px 2px 0;font:800 17px/1.3 var(--disp,inherit)}.lbmeta{display:flex;flex-wrap:wrap;gap:6px 12px;margin-top:6px;font-size:12.3px;color:#33465a}',
    '.lbmeta b{font-weight:700;color:#0b1e31}.lbenqbox{margin:0 0 12px;padding:10px 12px;border-radius:10px;background:#f7f9fc;border:1px solid #e9edf2;white-space:pre-wrap}',
    '.lbtl{list-style:none;margin:14px 0 0;padding:0;display:grid;gap:9px}',
    '.lbtl li{padding:9px 12px;border-radius:11px;border:1px solid #e9edf2;background:#fff}.lbtl li.change,.lbtl li.system{background:#fafbfc;border-style:dashed}',
    '.lbtl li.closed{background:#fdf6f5;border-color:#f0d4d0}.lbtl .meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font:700 11.6px/1.4 var(--sans,inherit);color:var(--muted,#5d6b7a)}',
    '.lbtl .body{margin-top:3px;white-space:pre-wrap;overflow-wrap:anywhere}.lbtl mark{background:#fff1c7;color:#5c3d00;border-radius:4px;padding:0 2px}',
    '.lbtl .del{margin-left:auto;border:0;background:none;color:#b03a2e;font:700 11.6px/1 var(--sans,inherit);cursor:pointer}',
    '.lbrule{margin:6px 0 0;font-size:11.8px;color:var(--muted,#5d6b7a)}',
    '.lbment{position:relative}.lbment ul{position:absolute;left:0;right:0;top:100%;z-index:5;margin:2px 0 0;padding:4px;list-style:none;background:#fff;border:1px solid #d6dde6;border-radius:9px;box-shadow:0 10px 30px rgba(11,30,49,.16);max-height:180px;overflow:auto}',
    '.lbment li button{display:block;width:100%;text-align:left;border:0;background:none;padding:6px 8px;border-radius:7px;cursor:pointer;font:600 12.6px/1.3 var(--sans,inherit)}.lbment li button:hover,.lbment li button:focus{background:#f3f7fc}',
    '.lbarch p.lead{margin:0 0 12px;color:#33465a;font-size:12.8px}',
    /* the phone view */
    '#lbPhone{display:none}',
    /* One column on a phone: the menu bar keeps its own height even when the list is short. */
    '@media (max-width:860px){.p-shell{grid-template-rows:auto 1fr;align-content:start}}',
    '@media (max-width:699.98px){body.lbphone .lbdesk{display:none!important}body.lbphone #lbPhone{display:block}}',
    '.lbph-hd{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin:4px 0 12px}.lbph-hd h2{margin:0;font:800 22px/1.2 var(--disp,inherit)}',
    '.lbph-hd span{font:600 13px/1.3 var(--sans,inherit);color:var(--muted,#5d6b7a)}',
    '.lbph-tabs{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:12px}',
    '.lbph-tabs button{min-height:44px;border-radius:11px;border:1.5px solid #d8dde4;background:#fff;font:700 13.4px/1.2 var(--sans,inherit);color:#0b1e31;cursor:pointer}',
    '.lbph-tabs button[aria-selected=true]{border-color:#13385c;background:#13385c;color:#fff}',
    '.lbcardp{background:#fff;border:1px solid #e3e8ef;border-radius:14px;padding:13px 14px;margin-bottom:10px}',
    '.lbcardp .t{display:flex;gap:8px;align-items:center;justify-content:space-between}.lbcardp .t b{font:800 15px/1.3 var(--sans,inherit)}',
    '.lbcardp .e{margin:4px 0 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#33465a;font-size:13px}',
    '.lbcardp .s{margin:6px 0 0;font:600 12.6px/1.45 var(--sans,inherit);color:#a86a00}',
    '.lbcardp .acts{display:grid;grid-template-columns:1fr 1fr 1.2fr;gap:7px;margin-top:11px}',
    '.lbcardp .acts a,.lbcardp .acts button{min-height:44px;display:flex;align-items:center;justify-content:center;border-radius:11px;border:1.5px solid #13385c;background:#fff;color:#13385c;font:800 13.4px/1 var(--sans,inherit);text-decoration:none;cursor:pointer}',
    '.lbcardp .acts button{background:#13385c;color:#fff}.lbcardp .acts a.wa{border-color:#14803c;color:#14803c}',
    '.lbpop.lbsheet{position:fixed;left:0;right:0;bottom:0;top:auto;width:auto;max-width:none;border-radius:18px 18px 0 0;max-height:88vh;overflow:auto;padding:16px 16px 22px;z-index:470;opacity:1;background:#fff;box-shadow:0 0 0 100vmax rgba(11,30,49,.42)}',
    '.lbpop.lbsheet .lbseg span{padding:9px 12px;font-size:13.4px}.lbpop.lbsheet .lbbtns .btn{min-height:44px;flex:1}',
    '#leadPane.lbadd.open{display:block!important;position:fixed!important;top:0;right:0;bottom:0;left:auto;width:min(520px,100vw);max-height:none;overflow-y:auto;z-index:300;border-radius:0!important;padding:22px 20px!important;box-shadow:-18px 0 50px rgba(11,30,49,.2)}',
    '#leadPane .lbx{position:absolute;top:10px;right:12px;width:34px;height:34px;border-radius:9px;border:1px solid #d8dde4;background:#fff;font:700 20px/1 var(--sans,inherit);cursor:pointer;color:#33465a}',
    '@media (prefers-reduced-motion:reduce){.lbpanel{transition:none}}',
  ].join('\n');
  var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);

  /* ---------------------------------------------------------- small helpers */
  var ICON = {
    call: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/></svg>',
    wa: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 20.5l1.4-4.2A8.5 8.5 0 1 1 8 19.4z"/><path d="M9 9.5c.3 2 2.2 4.2 4.5 5l1.3-1.3 2 1"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  };
  var AVC = ['#1a4fb4', '#7a3fb0', '#0f8a7a', '#c0582b', '#2e6f9e', '#9c3d64', '#4d7a1f', '#a4741c'];
  function initials(n) { return String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w[0].toUpperCase(); }).join('') || '#'; }
  var IST = 5.5 * 36e5;
  function istDay(ms) { return new Date((ms == null ? Date.now() : ms) + IST).toISOString().slice(0, 10); }
  function plusDays(d, n) { return new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10); }
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtDay(v) {
    if (!v) return '';
    var d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : istDay(Date.parse(v));
    if (!d || d === 'NaN') return '';
    var y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7)), dd = Number(d.slice(8, 10));
    return dd + ' ' + MON[m - 1] + (y !== Number(istDay().slice(0, 4)) ? ' ' + y : '');
  }
  function waLink(p) { var d = String(p || '').replace(/\D/g, ''); if (d.length === 10) d = '91' + d; return 'https://wa.me/' + d; }
  function telLink(p) { return 'tel:' + String(p || '').replace(/[^\d+]/g, ''); }
  function titleOf(l) { return l.name || l.phone || l.email || l.ref; }

  var api = async function (method, path, body) {
    var opts = { method: method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    var r = await fetch(path, opts);
    if (r.status === 401) { location.href = 'login.html?next=' + encodeURIComponent(location.pathname + location.search); throw new Error('signed out'); }
    var data = await r.json().catch(function () { return {}; });
    if (!r.ok) { var e = new Error(data.error || ('HTTP ' + r.status)); e.status = r.status; e.data = data; throw e; }
    return data;
  };

  /* ------------------------------------------------------------- state */
  var S = {
    me: null, data: null, view: 'book', count: '', stage: '', reason: '', source: '', owner: '', time: '', tfrom: '', tto: '', q: '',
    sort: 'action', page: 1, aq: '', areason: '', apage: 1, sel: new Map(), rows: new Map(), busy: false,
  };
  var COUNT_NAME = { contact: 'To contact now', due: 'Follow-ups due', unassigned: 'Unassigned', won: 'Converted in the last 30 days' };
  var STAGES = [], REASONS = [];
  function stageMeta(k) { return STAGES.find(function (x) { return x.key === k; }) || { key: k, label: k, color: 'grey', def: '' }; }
  function sortKey() { return 'glv.leads.sort.' + (S.me ? S.me.id : ''); }

  /* ------------------------------------------------- when they came in
     Patch 353. One choice for the book, Archived and Where they come from,
     counted in Indian calendar days on the day the lead was filed (the
     server does the counting; this only says which). It lives in the page
     address — ?time=7d, or ?time=custom&from=…&to=… — so a reload keeps it
     and a copied link opens the same list. */
  var WHEN = [['', 'Any time'], ['today', 'Today'], ['yesterday', 'Yesterday'], ['7d', 'Last 7 days'],
    ['thismonth', 'This month'], ['lastmonth', 'Last month'], ['30d', 'Last 30 days']];
  var DAYRE = /^\d{4}-\d{2}-\d{2}$/;
  function okRange(f, t) {
    if (!DAYRE.test(f || '') || !DAYRE.test(t || '')) return 'Choose both a From and a To date.';
    if (plusDays(f, 0) !== f || plusDays(t, 0) !== t) return 'Those dates are not real dates.';
    if (f > istDay() || t > istDay()) return 'The dates cannot be in the future.';
    if (t < f) return 'The To date cannot be before the From date.';
    return '';
  }
  function whenLabel() {
    if (S.time === 'custom') return S.tfrom === S.tto ? fmtDay(S.tfrom) : fmtDay(S.tfrom) + ' – ' + fmtDay(S.tto);
    var w = WHEN.find(function (x) { return x[0] === S.time; });
    return w ? w[1] : 'Any time';
  }
  function timeQs() {
    if (!S.time) return '';
    return S.time === 'custom' ? 'time=custom&from=' + S.tfrom + '&to=' + S.tto : 'time=' + S.time;
  }
  function setWhen(key, f, t) {
    S.time = key || ''; S.tfrom = key === 'custom' ? f : ''; S.tto = key === 'custom' ? t : '';
    S.page = 1; S.apage = 1;
    syncUrl(); paintWhen(); refresh();
    if (S.pane === 'where') loadWhere();
  }
  function paintWhen() {
    var html = WHEN.map(function (x) { return opt(x[0], x[1], S.time === x[0]); }).join('')
      + (S.time === 'custom' ? opt('custom:set', whenLabel(), true) : '') + opt('custom', 'Custom range…', false);
    $$('select[data-when]').forEach(function (sel) {
      /* Only when it changed: a live update repaints the filters, and
         rebuilding the list would close one somebody has open. */
      if (sel._whenHtml !== html) { sel.innerHTML = html; sel._whenHtml = html; }
      sel.value = S.time === 'custom' ? 'custom:set' : S.time;
      sel.classList.toggle('on', !!S.time);
      var x = sel.parentNode.querySelector('[data-whenclear]'); if (x) x.hidden = !S.time;
    });
  }
  function syncUrl() {
    if (!window.history || !history.replaceState) return;
    var u = new URLSearchParams(location.search);
    ['time', 'from', 'to', 'tab', 'seen'].forEach(function (k) { u.delete(k); });
    if (S.ids) u.set('ids', S.ids); else u.delete('ids');
    if (S.time) { u.set('time', S.time); if (S.time === 'custom') { u.set('from', S.tfrom); u.set('to', S.tto); } }
    var tab = S.pane === 'where' ? 'where' : S.view === 'archived' ? 'archived' : '';
    if (tab) u.set('tab', tab);
    var q = u.toString(), next = location.pathname + (q ? '?' + q : '') + location.hash;
    if (next === location.pathname + location.search + location.hash) return;
    try { history.replaceState(history.state, '', next); } catch (e) { /* the address stays */ }
  }
  function readUrl() {
    var u = new URLSearchParams(location.search);
    var t = u.get('time') || '';
    if (t === '7') t = '7d';
    if (t === '30') t = '30d';
    if (t === 'custom') {
      var f = u.get('from') || '', to = u.get('to') || '';
      if (!okRange(f, to)) { S.time = 'custom'; S.tfrom = f; S.tto = to; }
    } else if (WHEN.some(function (x) { return x[0] && x[0] === t; })) S.time = t;
    var ids = (u.get('ids') || '').split(',').map(Number).filter(function (n) { return n > 0; });
    if (ids.length) S.ids = ids.join(',');
    if (/^\d+$/.test(u.get('seen') || '')) S.seen = u.get('seen');
    var tab = u.get('tab');
    return tab === 'archived' || tab === 'where' ? tab : '';
  }
  async function loadWhere() {
    if (!window.GlvWhere) return;
    var r = await window.GlvWhere(timeQs());
    if (!r) return;
    var w = $('#wShow'); if (!w) return;
    if (r.error) {
      w.textContent = r.error;
      /* Not the bars of the time chosen before. */
      ['#srcBars', '#lostBars'].forEach(function (k) { var b = $(k); if (b) b.innerHTML = ''; });
      if (r.status === 422 && S.time === 'custom') setWhen('');
      return;
    }
    var n = (r.summary && r.summary.total) || 0;
    w.innerHTML = '<b>' + n + '</b> lead' + (n === 1 ? '' : 's') + (S.time ? ' came in ' + esc(S.time === 'custom' ? whenLabel() : whenLabel().toLowerCase())
      + '<button type="button" data-whenclear>Back to Any time</button>' : ' in the book, from the start');
  }
  function rangePicker(sel) {
    var today = istDay();
    var f0 = S.time === 'custom' ? S.tfrom : '', t0 = S.time === 'custom' ? S.tto : '';
    var el = openPop(sel, '<div class="lbrange"><b>Came in between</b>'
      + '<label>From <input type="date" data-rfrom max="' + today + '" value="' + esc(f0) + '"></label>'
      + '<label>To <input type="date" data-rto max="' + today + '"' + (f0 ? ' min="' + esc(f0) + '"' : '') + ' value="' + esc(t0) + '"></label>'
      + '<p class="err" role="alert" hidden></p>'
      + '<div class="act"><button type="button" class="btn btn-ghost btn-sm" data-rcancel>Cancel</button><button type="button" class="btn btn-sm" data-rapply>Apply</button></div></div>', 'lbrangepop');
    var fi = el.querySelector('[data-rfrom]'), ti = el.querySelector('[data-rto]'), er = el.querySelector('.err');
    fi.addEventListener('change', function () { ti.min = fi.value || ''; });
    function apply() {
      var msg = okRange(fi.value, ti.value);
      if (msg) { er.textContent = msg; er.hidden = false; return; }
      closePop(true); setWhen('custom', fi.value, ti.value);
    }
    el.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && ev.target.matches('input')) { ev.preventDefault(); apply(); } });
    el.addEventListener('click', function (ev) {
      if (ev.target.closest('[data-rcancel]')) return closePop(true);
      if (ev.target.closest('[data-rapply]')) apply();
    });
  }

  /* ------------------------------------------------------------- toasts */
  var toastT = null;
  function toast(msg, opts) {
    opts = opts || {};
    var t = $('#lbToast');
    if (!t) { t = document.createElement('div'); t.id = 'lbToast'; t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite'); document.body.appendChild(t); }
    t.className = 'lbtoast' + (opts.bad ? ' bad' : '');
    t.innerHTML = '<span></span>' + (opts.changeId ? '<button type="button">Undo</button>' : '');
    t.querySelector('span').textContent = msg;
    t.hidden = false;
    clearTimeout(toastT);
    if (opts.changeId) {
      t.querySelector('button').onclick = function () { t.hidden = true; undo(opts.changeId, opts.after); };
    }
    toastT = setTimeout(function () { t.hidden = true; }, opts.changeId ? 6000 : (opts.bad ? 5000 : 3200));
  }
  async function undo(changeId, after) {
    try {
      var r = await api('POST', '/api/staff/leads/undo', { changeId: changeId });
      (r.leads || []).forEach(putRow);
      if (r.counts) paintCounts(r.counts);
      if (PANEL.open && PANEL.lead && (r.leads || []).some(function (x) { return x && x.id === PANEL.lead.id; })) loadPanel(PANEL.lead.id);
      if (mq.matches) phoneLoad();
      toast('Undone');
      if (after) after(r); else refresh();
    } catch (e) { toast(e.message, { bad: true }); refresh(); }
  }

  /* ------------------------------------------------------------- loading */
  function qs() {
    var p = [];
    if (S.view === 'archived') {
      p.push('view=archived');
      if (S.aq) p.push('q=' + encodeURIComponent(S.aq));
      if (S.areason) p.push('reason=' + S.areason);
      if (S.time) p.push(timeQs());
      p.push('page=' + S.apage);
    } else {
      ['count', 'stage', 'source', 'owner', 'q'].forEach(function (k) { if (S[k]) p.push(k + '=' + encodeURIComponent(S[k])); });
      /* Patch 363: the leads a bulk transfer gave this person (from the bell). */
      if (S.ids) p.push('ids=' + S.ids);
      if (S.seen) p.push('seen=' + S.seen);
      if (S.time) p.push(timeQs());
      if (S.stage === 'lost' && S.reason) p.push('reason=' + S.reason);
      p.push('sort=' + S.sort, 'page=' + S.page);
    }
    return p.join('&');
  }
  var loadSeq = 0, lastQs = '';
  async function refresh() {
    var my = ++loadSeq;
    /* A ticked lead you can no longer see is not one to archive by
       accident: a new page, filter, count or search clears the selection. */
    var q0 = qs();
    if (q0 !== lastQs) { S.sel.clear(); lastQs = q0; }
    /* The address follows the tab and the time, whatever changed them (a
       count clicked on Archived goes back to the book). */
    syncUrl();
    var d;
    try { d = await api('GET', '/api/staff/leadbook?' + qs()); S.seen = ''; } catch (e) {
      if (e.message === 'signed out') return;
      toast(e.message, { bad: true });
      /* A date range the server would not take (an old link, a clock that
         was wrong): back to Any time rather than an empty screen. */
      if (e.status === 422 && S.time === 'custom' && my === loadSeq) { setWhen(''); }
      return;
    }
    if (my !== loadSeq) return;
    S.data = d; STAGES = d.stages; REASONS = d.reasons;
    S.rows = new Map(d.leads.map(function (l) { return [l.id, l]; }));
    if (d.view === 'archived') S.apage = d.page; else S.page = d.page;
    paintCounts(d.counts); paintFilters(); paint();
  }

  /* ------------------------------------------------------------- counts */
  function paintCounts(c) {
    if (!c) return;
    if (S.data) S.data.counts = c;
    ['contact', 'due', 'unassigned', 'won'].forEach(function (k) {
      var b = $('.lbcount[data-count="' + k + '"]');
      if (!b) return;
      b.querySelector('b').textContent = c[k];
      b.classList.toggle('on', S.view === 'book' && S.count === k);
      b.setAttribute('aria-pressed', String(S.view === 'book' && S.count === k));
    });
    $('#nBook').textContent = c.book;
    $('#nArch').textContent = c.archived;
  }

  /* ------------------------------------------------------------- filters */
  function opt(v, t, on) { return '<option value="' + esc(v) + '"' + (on ? ' selected' : '') + '>' + esc(t) + '</option>'; }
  function paintFilters() {
    var d = S.data; if (!d) return;
    $('#fStage').innerHTML = opt('', 'Any stage', !S.stage) + STAGES.map(function (x) { return opt(x.key, x.label, S.stage === x.key); }).join('');
    var rs = $('#fReason');
    rs.innerHTML = opt('', 'Any close reason', !S.reason) + REASONS.map(function (x) { return opt(x.key, x.label, S.reason === x.key); }).join('');
    rs.hidden = S.stage !== 'lost';
    $('#fSource').innerHTML = opt('', 'Any source', !S.source) + d.sources.map(function (x) { return opt(x.key, x.label, S.source === x.key); }).join('');
    var owners = new Map(d.people.map(function (p) { return [String(p.id), p.name]; }));
    (d.owners || []).forEach(function (o) { if (!owners.has(String(o.id))) owners.set(String(o.id), o.name); });
    $('#fOwner').innerHTML = opt('', 'Any owner', !S.owner) + opt('none', 'Unassigned', S.owner === 'none')
      + [].concat(Array.from(owners)).map(function (o) { return opt(o[0], o[1], S.owner === o[0]); }).join('');
    paintWhen(); $('#fSort').value = S.sort;
    ['#fStage', '#fReason', '#fSource', '#fOwner', '#fTime'].forEach(function (s) { $(s).classList.toggle('on', !!$(s).value); });
    $('#fSort').classList.toggle('on', S.sort !== 'action');
  }

  /* ------------------------------------------------------------- rows */
  function stagePill(l) {
    var m = stageMeta(l.stage);
    var can = l.can && l.can.work && l.stage !== 'converted' && !l.archived;
    return '<button type="button" class="lbstage ' + m.color + '" data-stagebtn="' + l.id + '" title="' + esc(m.label + ': ' + m.def) + '"'
      + (can ? ' aria-haspopup="menu"' : ' disabled aria-disabled="true"') + '>' + esc(m.label) + (can ? ICON.down : '') + '</button>'
      + (l.close ? '<span class="lbreason">' + esc(l.close.label) + '</span>' : '');
  }
  function leadCell(l) {
    var title = l.name ? esc(l.name) : esc(l.phone || l.email || l.ref);
    return '<div class="lbwho"><span class="lbav" style="background:' + AVC[l.id % AVC.length] + '" aria-hidden="true">' + esc(l.name ? initials(l.name) : '#') + '</span>'
      + '<div class="lbwho-t"><button type="button" class="lbname" data-open="' + l.id + '">' + title + '</button><span class="lbref">' + esc(l.ref) + '</span>'
      + (!l.name && l.can && l.can.work && !l.archived ? '<button type="button" class="lbaddname" data-addname="' + l.id + '">+ Add name</button>' : '')
      + (l.internal ? ' <span class="lbtag hist" title="From a staff or test account’s number or email">Internal</span>' : '')
      + (l.how === 'signup' ? ' <span class="lbtag" title="Made an account on the website">SIGNED UP</span>' : '')
      + (l.enquiry ? '<span class="lbenq" data-own-words title="' + esc(l.enquiry) + '">' + esc(l.enquiry) + '</span>' : '')
      + (l.wants ? '<span class="lbenq" title="' + esc(l.wants) + '">Looking for: ' + esc(l.wants) + '</span>' : '')
      + '<span class="lbline">' + (l.phone ? '<span>' + esc(l.phone) + '</span>'
        + '<a class="lbic" href="' + esc(telLink(l.phone)) + '" title="Call ' + esc(l.phone) + '" aria-label="Call">' + ICON.call + '</a>'
        + '<a class="lbic wa" href="' + esc(waLink(l.phone)) + '" target="_blank" rel="noopener" title="WhatsApp ' + esc(l.phone) + '" aria-label="WhatsApp">' + ICON.wa + '</a>'
        : (l.email ? '<span>' + esc(l.email) + '</span>' : ''))
      + '<span>came in ' + esc(fmtDay(l.at)) + '</span>' + (l.returns ? '<span title="The same person enquired again">\u00b7 enquired again \u00d7' + l.returns + '</span>' : '') + '</span></div></div>';
  }
  function latestHtml(l, clickable) {
    if (!l.latest) return '<span class="none">No comments</span>';
    var x = l.latest;
    return '<span class="who">' + esc(x.by || 'Staff') + ' · ' + esc(fmtDay(x.at)) + '</span>'
      + '<span class="txt" data-own-words' + (clickable ? ' data-open="' + l.id + '" role="button" tabindex="0"' : '') + '>'
      + (x.label ? '<span class="lbtag">' + esc(x.label) + '</span>' : '') + esc(x.text || '') + '</span>';
  }
  function commentCell(l) {
    return '<div class="lbcm">' + latestHtml(l, true) + '<br><button type="button" class="lblink" data-quick="' + l.id + '">+ Add comment</button></div>';
  }
  function ownerCell(l, inPanel) {
    var can = l.can && l.can.assign && !l.archived;
    var people = ((S.data && S.data.people) || PANEL.people || []).slice();
    if (l.ownerId && !people.some(function (p) { return p.id === l.ownerId; })) people.push({ id: l.ownerId, name: l.owner || 'Somebody who has left' });
    /* Patch 362: who may transfer is the server's call, per lead; the hover
       says who can when this person cannot. */
    var why = (l.can && l.can.assignWhy) || 'Only its owner or an admin can transfer this lead';
    return '<select class="lbown' + (l.ownerId ? '' : ' empty') + '" data-owner="' + l.id + '"' + (inPanel ? ' data-ownpanel="1" style="width:auto;min-width:150px"' : '') + ' aria-label="Owner of ' + esc(titleOf(l)) + '"'
      + (can ? '' : ' disabled title="' + esc(why) + '"') + '>'
      + opt('', 'Assign…', !l.ownerId) + people.map(function (p) { return opt(p.id, p.name, p.id === l.ownerId); }).join('') + '</select>';
  }
  function lastLine(l) {
    var c = l.lastContact; if (!c) return '';
    return 'Last: ' + c.howLabel + (c.outcomeLabel ? ' · ' + c.outcomeLabel.toLowerCase() : '') + ' · ' + fmtDay(c.at);
  }
  function dueWords(n) {
    if (n.late > 0) return 'due ' + n.late + ' day' + (n.late === 1 ? '' : 's') + ' ago';
    if (n.late === 0) return 'due today';
    return fmtDay(n.date);
  }
  function followCell(l) {
    var can = l.can && l.can.work;
    var log = can ? '<button type="button" class="lblog" data-log="' + l.id + '">Log contact</button>' : '';
    if (l.stage === 'converted') {
      return '<div class="lbfu"><span class="l1">Became a student</span>'
        + (l.studentId ? '<a class="lblink" href="counsellor.html?student=' + l.studentId + '">Open student file</a>' : '') + '</div>';
    }
    if (l.stage === 'lost') {
      return '<div class="lbfu"><span class="l1">Closed · ' + esc(l.close ? l.close.label : 'Other') + '</span>'
        + '<span class="l2">' + (l.lastContact ? 'Last contact ' + esc(fmtDay(l.lastContact.at)) : 'No contact logged') + '</span></div>';
    }
    if (!l.contacted) {
      return '<div class="lbfu"><span class="l1 amber">Not contacted yet</span><span class="l2">Waiting since ' + esc(fmtDay(l.at)) + '</span>'
        + (l.next ? '<span class="l2">Next: ' + esc(l.next.what) + ' · <span class="' + (l.next.late >= 0 ? 'late' : '') + '">' + esc(dueWords(l.next)) + '</span></span>' : '')
        + log + '</div>';
    }
    if (!l.next) {
      return '<div class="lbfu"><span class="l2">' + esc(lastLine(l)) + '</span>'
        + (can ? '<button type="button" class="lblink amber" data-log="' + l.id + '">No next step — set one</button>'
          : '<span class="l1 amber">No next step</span>') + '<br>' + log + '</div>';
    }
    return '<div class="lbfu"><span class="l2">' + esc(lastLine(l)) + '</span>'
      + '<span class="l1">Next: ' + esc(l.next.what) + ' · <span class="' + (l.next.late >= 0 ? 'late' : '') + '">' + esc(dueWords(l.next)) + '</span></span>'
      + log + '</div>';
  }
  /* Patch 352: the source, and "Form" beside it only for an enquiry filled in
     on a website form — never a lead somebody logged by hand. */
  function srcTag(l) {
    return '<span class="lbsrc ' + esc(String(l.source).replace(/[^a-z]/g, '')) + '">' + esc(l.sourceLabel) + '</span>'
      + (l.form ? ' <span class="lbform" title="Filled in on a form on the website">Form</span>' : '');
  }
  function rowHtml(l) {
    var on = S.sel.has(l.id);
    return '<tr data-row="' + l.id + '"' + (on ? ' class="sel"' : '') + '>'
      + '<td><input type="checkbox" data-pick="' + l.id + '"' + (on ? ' checked' : '') + ' aria-label="Select ' + esc(titleOf(l)) + '"></td>'
      + '<td>' + leadCell(l) + '</td>'
      + '<td>' + srcTag(l) + '</td>'
      + '<td>' + stagePill(l) + '</td>'
      + '<td>' + commentCell(l) + '</td>'
      + '<td>' + ownerCell(l) + '</td>'
      + '<td>' + followCell(l) + '</td></tr>';
  }
  /* Does this lead still belong on the list as filtered? Same rules as the
     server, so a lead that leaves a count leaves the table at once. */
  var COUNT_TEST = {
    contact: function (l) { return l.stage === 'new' && !l.contacted; },
    due: function (l) { return l.stage !== 'converted' && l.stage !== 'lost' && !!l.next && l.next.late >= 0; },
    unassigned: function (l) { return l.stage !== 'converted' && l.stage !== 'lost' && !l.ownerId; },
    won: function (l) { return l.stage === 'converted' && Date.now() - Date.parse(l.at) <= 30 * 864e5; },
  };
  function fits(l) {
    if (l.archived) return false;
    if (S.count && COUNT_TEST[S.count] && !COUNT_TEST[S.count](l)) return false;
    if (S.stage && l.stage !== S.stage) return false;
    if (S.stage === 'lost' && S.reason && (!l.close || l.close.reason !== S.reason)) return false;
    if (S.owner === 'none' && l.ownerId) return false;
    if (S.owner && S.owner !== 'none' && String(l.ownerId) !== S.owner) return false;
    return true;
  }
  /* A lead came back from a write: redraw its row where it is, or take it
     off a list it no longer belongs to. */
  function putRow(l) {
    if (!l) return;
    if (S.view !== 'book') return;
    var tr = $('#lbRows tr[data-row="' + l.id + '"]');
    S.rows.set(l.id, l);
    if (S.sel.has(l.id)) S.sel.set(l.id, l);
    if (!tr) return;
    var had = tr.contains(document.activeElement) ? keyOf(document.activeElement) : null;
    if (!fits(l)) {
      tr.remove(); S.rows.delete(l.id); S.sel.delete(l.id); paintSel(); paintShowing(-1);
      if (!$('#lbRows tr')) refresh();
      if (had) refocus(null, null);
      return;
    }
    tr.outerHTML = rowHtml(l);
    if (had) refocus(null, had);
  }
  function paintShowing(delta) {
    var d = S.data; if (!d) return;
    if (delta) d.total = Math.max(0, d.total + delta);
    var t = $('#lbShow');
    var filt = S.count || S.stage || S.source || S.owner || S.time || S.q || S.ids;
    if (S.ids && S.view === 'book') {
      t.innerHTML = 'Showing the <b>' + d.total + '</b> lead' + (d.total === 1 ? '' : 's') + ' given to you <button type="button" data-clearall>Show all leads</button>';
      return;
    }
    t.innerHTML = '<b>' + d.total + '</b> of ' + d.counts.book + ' lead' + (d.counts.book === 1 ? '' : 's')
      + (S.count ? ' · ' + esc(COUNT_NAME[S.count]) : '')
      + (S.time ? ' · came in ' + esc(S.time === 'custom' ? whenLabel() : whenLabel().toLowerCase()) : '')
      + (filt ? '<button type="button" data-clearall>Clear filters</button>' : '');
  }
  function paint() {
    var d = S.data; if (!d) return;
    if (S.pane !== 'where') $$('.tab[data-t]').forEach(function (x) { x.setAttribute('aria-selected', String(x.dataset.t === S.view)); });
    if (S.view === 'archived') return paintArchived();
    paintShowing(0);
    var rows = d.leads;
    $('#lbRows').innerHTML = rows.map(rowHtml).join('')
      || '<tr><td colspan="7"><div class="lbempty"><b>' + (S.count || S.stage || S.source || S.owner || S.time || S.q ? 'No leads match' : 'No leads yet') + '</b>'
        + (S.count === 'contact' ? 'Everybody new has been contacted.' : S.count === 'due' ? 'No follow-up is due.' : 'Try clearing a filter.') + '</div></td></tr>';
    var all = $('#lbAll'); if (all) all.checked = rows.length > 0 && rows.every(function (l) { return S.sel.has(l.id); });
    $('#lbPager').innerHTML = pagerHtml(d.page, d.pages, d.total);
    paintSel();
  }
  function pagerHtml(page, pages, total) {
    if (pages <= 1) return '';
    var from = (page - 1) * 15 + 1, to = Math.min(total, page * 15);
    return '<div class="lbpager"><span style="flex:1">' + from + '–' + to + ' of ' + total + '</span>'
      + '<button type="button" data-page="' + (page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '>Previous</button>'
      + '<span>Page ' + page + ' of ' + pages + '</span>'
      + '<button type="button" data-page="' + (page + 1) + '"' + (page >= pages ? ' disabled' : '') + '>Next</button></div>';
  }

  /* ------------------------------------------------------------- selection */
  function paintSel() {
    var bar = $('#lbSel'); if (!bar) return;
    var n = S.sel.size;
    bar.hidden = !n || S.view !== 'book';
    if (!n) return;
    $('#lbSelN').textContent = n + ' selected';
  }

  /* ------------------------------------------------------------- popovers */
  /* A row is redrawn after every write, so the button that opened a form is
     often a new element by the time focus goes back: find it again by what
     it is (its data-* attribute and the lead id). */
  var KEYS = ['data-log', 'data-stagebtn', 'data-quick', 'data-ownpanel', 'data-owner', 'data-open', 'data-addname', 'data-plog', 'data-parch', 'data-plogc', 'data-pick'];
  function keyOf(el) {
    if (!el || !el.getAttribute) return null;
    for (var i = 0; i < KEYS.length; i++) if (el.hasAttribute(KEYS[i])) return '[' + KEYS[i] + '="' + el.getAttribute(KEYS[i]) + '"]';
    if (el.id) return '#' + el.id;
    return null;
  }
  function refocus(el, key) {
    var k = key || keyOf(el);
    var t = el && document.contains(el) ? el : (k ? document.querySelector(k) : null);
    if (t && t.focus) { try { t.focus(); } catch (e) { /* gone */ } return; }
    var anchor = $('#lbRows') || document.body;
    if (anchor && anchor.focus) { anchor.setAttribute('tabindex', '-1'); anchor.focus(); }
  }
  var POP = null;   // { el, opener, key, onClose }
  function closePop(refocusIt) {
    if (!POP) return;
    var p = POP; POP = null;
    p.el.remove();
    if (p.onClose) p.onClose();
    if (refocusIt) refocus(p.opener, p.key);
  }
  function phoneMode() { return document.body.classList.contains('lbphone') && window.matchMedia('(max-width:699.98px)').matches; }
  function openPop(opener, html, cls) {
    closePop();
    var el = document.createElement('div');
    el.className = 'lbpop ' + (cls || '') + (phoneMode() && cls !== 'lbmenu' ? ' lbsheet' : '');
    el.setAttribute('role', cls === 'lbmenu' ? 'menu' : 'dialog');
    el.innerHTML = html;
    document.body.appendChild(el);
    if (!el.classList.contains('lbsheet')) {
      var r = opener.getBoundingClientRect();
      var w = el.offsetWidth, h = el.offsetHeight;
      var left = Math.min(Math.max(8, r.left + window.scrollX), window.scrollX + document.documentElement.clientWidth - w - 8);
      var top = r.bottom + window.scrollY + 6;
      if (r.bottom + h + 12 > window.innerHeight && r.top - h - 6 > 0) top = r.top + window.scrollY - h - 6;
      el.style.left = left + 'px'; el.style.top = top + 'px';
    }
    POP = { el: el, opener: opener, key: keyOf(opener) };
    /* Tab out of a popover closes it, rather than leaving it hanging open. */
    el.addEventListener('focusout', function (ev) {
      setTimeout(function () {
        if (POP && POP.el === el && !el.contains(document.activeElement) && !(document.activeElement && document.activeElement.closest && document.activeElement.closest('.lbscrim'))
          && document.activeElement !== document.body) closePop();
      }, 0);
    });
    var f = el.querySelector('[autofocus]') || el.querySelector('textarea,input:checked,button,input,select');
    if (f) setTimeout(function () { f.focus(); }, 0);
    return el;
  }
  document.addEventListener('mousedown', function (e) {
    if (POP && !POP.el.contains(e.target) && !e.target.closest('.lbscrim') && !(POP.opener && POP.opener.contains(e.target))) closePop();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    /* The @mention list closes first, and only it. */
    var ml = document.querySelector('.lbment ul');
    if (ml) { e.stopPropagation(); ml.remove(); return; }
    if (DLG) { e.stopPropagation(); closeDlg(); return; }
    if (POP) { e.stopPropagation(); closePop(true); return; }
    if (PANEL.open) { e.stopPropagation(); closePanel(); }
  }, true);

  /* ------------------------------------------------------------- dialogs */
  var DLG = null;
  function openDlg(html, opener) {
    closePop();
    closeDlg(true);
    var scrim = document.createElement('div');
    scrim.className = 'lbscrim';
    scrim.innerHTML = '<div class="lbdlg" role="dialog" aria-modal="true">' + html + '</div>';
    document.body.appendChild(scrim);
    var op = opener || document.activeElement;
    DLG = { el: scrim, opener: op, key: keyOf(op) };
    scrim.addEventListener('mousedown', function (e) { if (e.target === scrim) closeDlg(); });
    /* Tab stays inside the dialog. */
    scrim.addEventListener('keydown', function (e) {
      if (e.key !== 'Tab') return;
      var f = $$('button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea,a[href]', scrim).filter(function (x) { return x.offsetParent !== null; });
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    var f = scrim.querySelector('[autofocus]') || scrim.querySelector('input,button');
    if (f) setTimeout(function () { f.focus(); }, 0);
    return scrim.firstChild;
  }
  function closeDlg(silent) {
    if (!DLG) return;
    var d = DLG; DLG = null; d.el.remove();
    if (!silent) refocus(d.opener, d.key);
  }

  /* ------------------------------------------------------------- write helper */
  function lead(id) { return S.rows.get(Number(id)) || (PANEL.lead && PANEL.lead.id === Number(id) ? PANEL.lead : null) || PH.byId.get(Number(id)) || null; }
  function afterWrite(r) {
    if (r.counts) paintCounts(r.counts);
    if (r.lead) { putRow(r.lead); if (PANEL.open && PANEL.lead && PANEL.lead.id === r.lead.id) loadPanel(r.lead.id); }
    (r.leads || []).forEach(putRow);
  }
  function errMsg(e) { return e.message || 'That did not work.'; }

  /* ------------------------------------------------------------- stage menu */
  function stageMenu(btn) {
    var l = lead(btn.dataset.stagebtn); if (!l) return;
    var html = STAGES.map(function (x) {
      return '<button type="button" role="menuitemradio" aria-checked="' + (x.key === l.stage) + '" data-to="' + x.key + '"' + (x.key === l.stage ? ' class="cur"' : '') + '>'
        + '<b><span class="lbdot ' + x.color + '"></span>' + esc(x.label) + '</b><small>' + esc(x.def) + '</small></button>';
    }).join('');
    var el = openPop(btn, html, 'lbmenu');
    var cur = el.querySelector('.cur'); if (cur) setTimeout(function () { cur.focus(); }, 0);
    el.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      var items = $$('button', el), i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    });
    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-to]'); if (!b) return;
      closePop();
      chooseStage(l, b.dataset.to, btn);
    });
  }
  async function chooseStage(l, to, opener) {
    if (to === l.stage) return;
    if (to === 'contacted' && !l.contacted) return logContact(l.id, opener, { hintFromMenu: true });
    if (to === 'lost') return closeDialog([l], opener);
    if (to === 'converted') return convertDialog(l, opener);
    try {
      var r = await api('PUT', '/api/staff/lead/' + l.id + '/stage', { to: to, v: l.v });
      afterWrite(r);
      toast(titleOf(l) + ' → ' + stageMeta(to).label, { changeId: r.changeId });
    } catch (e) {
      if (e.data && e.data.needContact) return logContact(l.id, opener);
      toast(errMsg(e), { bad: true });
      if (e.status === 409) refresh();
    }
  }

  /* ------------------------------------------------------------- close dialog */
  function reasonsHtml(name) {
    return '<div class="lbrsn" role="radiogroup" aria-label="Why is it closing?">' + REASONS.map(function (r) {
      return '<label><input type="radio" name="' + name + '" value="' + r.key + '"> ' + esc(r.label) + '</label>';
    }).join('') + '</div>';
  }
  function closeDialog(leads, opener) {
    var many = leads.length > 1;
    var box = openDlg('<h3>' + (many ? 'Close ' + leads.length + ' leads as Not interested' : 'Close as Not interested') + '</h3>'
      + '<p>' + (many ? '' : '<b>' + esc(titleOf(leads[0])) + '</b> · ') + 'Not interested is for real enquiries that didn’t go ahead. Choose why.</p>'
      + reasonsHtml('cr')
      + '<label class="lbl" style="display:block;margin:12px 0 5px;font:700 11.4px/1.3 var(--sans);letter-spacing:.05em;text-transform:uppercase;color:var(--muted)" for="crNote">Note (optional)</label>'
      + '<textarea id="crNote" maxlength="2000" placeholder="Goes into the lead’s history"></textarea>'
      + '<p class="lberr" id="crErr" hidden></p>'
      + '<div class="lbbtns"><button type="button" class="btn btn-ghost btn-sm" data-x>Cancel</button><button type="button" class="btn btn-primary btn-sm" data-go>Close lead' + (many ? 's' : '') + '</button></div>', opener);
    box.querySelector('[data-x]').onclick = function () { closeDlg(); };
    box.addEventListener('change', function () { box.querySelector('.lbrsn').classList.remove('bad'); var er = $('#crErr', box); er.hidden = true; });
    var closing = false;
    box.querySelector('[data-go]').onclick = async function () {
      if (closing) return;
      var r0 = box.querySelector('input[name=cr]:checked');
      if (!r0) { box.querySelector('.lbrsn').classList.add('bad'); var er = $('#crErr', box); er.hidden = false; er.textContent = 'Choose why it is closing.'; return; }
      var note = $('#crNote', box).value;
      this.disabled = true; closing = true;
      try {
        var r = many
          ? await api('PUT', '/api/staff/leads/stage', { ids: leads.map(function (x) { return x.id; }), to: 'lost', closeReason: r0.value, closeNote: note })
          : await api('PUT', '/api/staff/lead/' + leads[0].id + '/stage', { to: 'lost', closeReason: r0.value, closeNote: note, v: leads[0].v });
        closeDlg(true);
        afterWrite(r);
        refocus(opener, keyOf(opener));
        var label = (REASONS.find(function (x) { return x.key === r0.value; }) || {}).label;
        toast((many ? (r.leads || []).length + ' leads' : titleOf(leads[0])) + ' closed · ' + label
          + (r.skipped && r.skipped.length ? ' · ' + r.skipped.length + ' left as they were' : ''), { changeId: r.changeId });
        if (many) { S.sel.clear(); refresh(); }
      } catch (e) {
        this.disabled = false; closing = false;
        var er2 = $('#crErr', box); er2.hidden = false; er2.textContent = errMsg(e);
        if (e.status === 409) refresh();
      }
    };
  }

  /* ------------------------------------------------------------- convert */
  async function convertDialog(l, opener) {
    var box = openDlg('<h3>Converted — they became a student</h3><p id="cvTxt">Checking whether they already have an account…</p>'
      + '<p class="lberr" id="cvErr" hidden></p><div class="lbbtns"><button type="button" class="btn btn-ghost btn-sm" data-x>Cancel</button>'
      + '<button type="button" class="btn btn-primary btn-sm" data-go disabled>Convert</button></div>', opener);
    box.querySelector('[data-x]').onclick = function () { closeDlg(); };
    var email = String(l.email || '').trim(), has = false;
    try {
      var d = await api('GET', '/api/staff/lead-lookup?email=' + encodeURIComponent(email) + '&phone=' + encodeURIComponent(String(l.phone || '').replace(/\D/g, '')));
      has = !!(d && d.student && (!email || String(d.student.email).toLowerCase() === email.toLowerCase()));
    } catch (e) { has = false; }
    if (!DLG || !document.contains(box)) return;
    var txt = $('#cvTxt', box);
    if (!email) { txt.innerHTML = '<b>An account needs an email address</b> — that is what they sign in with. Ask them for one first; it can be added when you log the lead again or on their file.'; return; }
    txt.innerHTML = (has
      ? '<b>' + esc(titleOf(l)) + '</b> already has an account on <b>' + esc(email) + '</b>. Converting ties this lead to it — nothing is emailed.'
      : 'A student account is made for <b>' + esc(email) + '</b> and the sign-in details are emailed to them, as with every conversion. The first password is shown here once.')
      + '<br><br>The lead’s comments and contact notes are copied into the student file’s Comments.';
    var go = box.querySelector('[data-go]'); go.disabled = false; go.focus();
    go.onclick = async function () {
      go.disabled = true; go.textContent = 'Converting…';
      try {
        var r = await api('PUT', '/api/staff/lead/' + l.id + '/stage', { to: 'converted', v: l.v });
        afterWrite(r);
        if (r.password) {
          var b2 = openDlg('<h3>Account made</h3><p>Sign-in details were emailed to <b>' + esc(r.student.email) + '</b>.</p><p>First password: <b style="font:700 15px/1.6 ui-monospace,monospace">'
            + esc(r.password) + '</b></p><p>They change it the first time they sign in. This is the only time it is shown.</p>'
            + '<div class="lbbtns"><button type="button" class="btn btn-primary btn-sm" data-x>Done</button></div>', opener);
          b2.querySelector('[data-x]').onclick = function () { closeDlg(); };
        } else { closeDlg(true); refocus(opener, keyOf(opener)); }
        toast(titleOf(l) + ' converted · history copied to the student file (' + (r.copied || 0) + ' entr' + (r.copied === 1 ? 'y' : 'ies') + ')');
      } catch (e) {
        go.disabled = false; go.textContent = 'Convert';
        var er = $('#cvErr', box); er.hidden = false; er.textContent = errMsg(e);
      }
    };
  }

  /* ------------------------------------------------------------- log contact */
  function logContact(id, opener, o) {
    var l = lead(id); if (!l) return;
    var t = istDay();
    var html = '<h4>Log contact</h4><p class="sub">' + esc(titleOf(l)) + ' · ' + esc(l.ref) + '</p>'
      + '<form data-logform novalidate>'
      + '<span class="lbl" id="lcH">How</span><div class="lbseg" role="radiogroup" aria-labelledby="lcH">'
      + [['call', 'Call'], ['whatsapp', 'WhatsApp'], ['email', 'Email']].map(function (x, i) { return '<label><input type="radio" name="how" value="' + x[0] + '"' + (i === 0 ? ' checked' : '') + '><span>' + x[1] + '</span></label>'; }).join('') + '</div>'
      + '<span class="lbl" id="lcO">Outcome</span><div class="lbseg" role="radiogroup" aria-labelledby="lcO">'
      + [['spoke', 'Spoke'], ['noanswer', 'No answer'], ['wasent', 'WhatsApp sent'], ['wrong', 'Wrong number']].map(function (x, i) { return '<label><input type="radio" name="outcome" value="' + x[0] + '"' + (i === 0 ? ' checked' : '') + '><span>' + x[1] + '</span></label>'; }).join('') + '</div>'
      + '<label class="lbl" for="lcNote">Note about this conversation</label><textarea id="lcNote" maxlength="2000" placeholder="What they said (optional)"></textarea>'
      + '<span class="lbl" id="lcN">Next follow-up</span><div class="lbseg" role="radiogroup" aria-labelledby="lcN">'
      + [['1', 'Tomorrow'], ['3', 'In 3 days'], ['7', 'Next week'], ['pick', 'Pick a date'], ['close', 'No follow-up — close']].map(function (x) { return '<label><input type="radio" name="next" value="' + x[0] + '"' + (x[0] === '3' ? ' checked' : '') + '><span>' + x[1] + '</span></label>'; }).join('') + '</div>'
      + '<div data-pickwrap hidden style="margin-top:7px"><input type="date" id="lcDate" min="' + t + '" max="' + plusDays(t, 730) + '" value="' + plusDays(t, 10) + '" aria-label="Date of the next follow-up"></div>'
      + '<div data-closewrap hidden><span class="lbl">Why is it closing?</span>' + reasonsHtml('lcr') + '</div>'
      + '<p class="lbhint" data-hint hidden></p><p class="lberr" data-err hidden></p>'
      + '<div class="lbbtns"><button type="button" class="btn btn-ghost btn-sm" data-x>Cancel</button><button type="submit" class="btn btn-primary btn-sm">Save</button></div></form>';
    var el = openPop(opener, html, 'lblogpop');
    var f = el.querySelector('form');
    function sync() {
      var nx = f.querySelector('input[name=next]:checked').value;
      f.querySelector('[data-pickwrap]').hidden = nx !== 'pick';
      f.querySelector('[data-closewrap]').hidden = nx !== 'close';
      var h = f.querySelector('[data-hint]');
      var txt = nx === 'close' ? 'The lead closes as Not interested with this reason.' : (l.stage === 'new' ? 'Saving moves the stage from New to Contacted.' : '');
      h.hidden = !txt; h.textContent = txt;
    }
    f.addEventListener('change', function () { var rr = f.querySelector('.lbrsn'); if (rr) rr.classList.remove('bad'); sync(); }); sync();
    f.querySelector('[data-x]').onclick = function () { closePop(true); };
    var sending = false;
    f.onsubmit = async function (e) {
      e.preventDefault();
      if (sending) return;
      var er = f.querySelector('[data-err]'); er.hidden = true;
      var nx = f.querySelector('input[name=next]:checked').value;
      var body = { how: f.querySelector('input[name=how]:checked').value, outcome: f.querySelector('input[name=outcome]:checked').value,
        note: $('#lcNote', f).value, v: l.v };
      if (nx === 'close') {
        var r0 = f.querySelector('input[name=lcr]:checked');
        if (!r0) { f.querySelector('.lbrsn').classList.add('bad'); er.hidden = false; er.textContent = 'Choose why it is closing.'; return; }
        body.next = null; body.closeReason = r0.value;
      } else {
        var date = nx === 'pick' ? $('#lcDate', f).value : plusDays(t, Number(nx));
        if (!date || date < t) { er.hidden = false; er.textContent = 'Pick a date — today or later.'; return; }
        body.next = { date: date };
      }
      sending = true;
      try {
        var r = await api('POST', '/api/staff/lead/' + l.id + '/contact', body);
        closePop(true);
        afterWrite(r);
        if (o && o.onSaved) o.onSaved(r);
        toast('Contact logged for ' + titleOf(l) + (r.nowYours ? ' · now yours' : r.stillUnassigned ? ' · still unassigned — pick an owner' : ''),
          { changeId: r.changeId, after: o && o.onUndo });
      } catch (e2) {
        sending = false;
        er.hidden = false; er.textContent = errMsg(e2);
        if (e2.status === 409) refresh();
      }
    };
  }

  /* ------------------------------------------------------------- mentions */
  function mentionWire(ta, people) {
    var wrap = ta.parentNode;
    wrap.classList.add('lbment');
    var ul = null;
    function shut() { if (ul) { ul.remove(); ul = null; } }
    ta.addEventListener('input', function () {
      var pos = ta.selectionStart, before = ta.value.slice(0, pos);
      var m = /(^|[^\w@])@([^\s@]{0,30}(?: [^\s@]{0,30})?)$/.exec(before);
      shut();
      if (!m) return;
      var q = m[2].toLowerCase();
      var hits = people.filter(function (p) { return p.name.toLowerCase().indexOf(q) === 0; }).slice(0, 6);
      if (!hits.length) return;
      ul = document.createElement('ul');
      ul.innerHTML = hits.map(function (p) { return '<li><button type="button" data-name="' + esc(p.name) + '">' + esc(p.name) + '</button></li>'; }).join('');
      wrap.appendChild(ul);
      ul.addEventListener('mousedown', function (e) { e.preventDefault(); });
      ul.addEventListener('click', function (e) {
        var b = e.target.closest('[data-name]'); if (!b) return;
        var start = pos - m[2].length;
        ta.value = ta.value.slice(0, start) + b.dataset.name + ' ' + ta.value.slice(pos);
        var c = start + b.dataset.name.length + 1;
        ta.focus(); ta.setSelectionRange(c, c); shut();
      });
    });
    ta.addEventListener('blur', function () { setTimeout(shut, 150); });
    ta.addEventListener('keydown', function (e) { if (e.key === 'Escape' && ul) { e.stopPropagation(); shut(); } });
  }
  function highlight(text, names) {
    var h = esc(text);
    (names || []).slice().sort(function (a, b) { return b.length - a.length; }).forEach(function (n) {
      var en = esc(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      h = h.replace(new RegExp('@' + en + '(?![\\w])', 'gi'), function (x) { return '<mark>' + x + '</mark>'; });
    });
    return h;
  }

  /* ------------------------------------------------------------- quick comment */
  var RULE = 'Comments are for colleagues. What the lead said on a call or WhatsApp goes in Log contact.';
  var PEOPLE_CACHE = null;
  function quickComment(btn) {
    var l = lead(btn.dataset.quick); if (!l) return;
    var html = '<h4>Comment on ' + esc(titleOf(l)) + '</h4><p class="sub">Staff only · ' + esc(l.ref) + '</p>'
      + (l.latest ? '<div class="lbcm" style="margin:0 0 8px;padding:8px 10px;border-radius:9px;background:#f7f9fc">' + latestHtml(l, false) + '</div>' : '')
      + '<div><textarea data-qtext maxlength="2000" placeholder="Write a comment for colleagues… @ to mention" aria-label="Comment" autofocus></textarea></div>'
      + '<p class="lbrule">' + esc(RULE) + '</p><p class="lberr" data-err hidden></p>'
      + '<div class="lbbtns"><button type="button" class="btn btn-ghost btn-sm" data-x>Cancel</button><button type="button" class="btn btn-primary btn-sm" data-go>Post</button></div>';
    var el = openPop(btn, html, 'lbquick');
    var ta = el.querySelector('[data-qtext]');
    mentionWire(ta, PEOPLE_CACHE || (S.data ? S.data.people : []));
    el.querySelector('[data-x]').onclick = function () { closePop(true); };
    var go = el.querySelector('[data-go]');
    var posting = false;
    var post = async function () {
      if (posting) return;
      var text = ta.value.trim(), er = el.querySelector('[data-err]');
      if (!text) { er.hidden = false; er.textContent = 'Write something first.'; ta.focus(); return; }
      if (text.length > 2000) { er.hidden = false; er.textContent = 'A comment can be at most 2,000 characters.'; return; }
      go.disabled = true; posting = true;
      try {
        var r = await api('POST', '/api/staff/lead/' + l.id + '/comments', { text: text });
        closePop(true); afterWrite(r);
        toast('Comment added' + (r.mentioned && r.mentioned.length ? ' · ' + r.mentioned.join(', ') + ' told' : ''), { changeId: r.changeId, after: function () { var x = one(l.id); if (x) x.then(putRow); } });
      } catch (e) { go.disabled = false; posting = false; er.hidden = false; er.textContent = errMsg(e); }
    };
    go.onclick = post;
    ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); post(); } });
  }
  function one(id) { return api('GET', '/api/staff/lead/' + id + '/history?peek=1').then(function (r) { return r.lead; }).catch(function () { return null; }); }

  /* ------------------------------------------------------------- add name */
  function addName(btn) {
    var l = lead(btn.dataset.addname); if (!l) return;
    var el = openPop(btn, '<h4>Add a name</h4><p class="sub">' + esc(l.phone || l.ref) + '</p><form data-nf><input type="text" maxlength="80" style="width:100%" aria-label="Name" autofocus>'
      + '<p class="lberr" data-err hidden></p><div class="lbbtns"><button type="button" class="btn btn-ghost btn-sm" data-x>Cancel</button><button type="submit" class="btn btn-primary btn-sm">Save</button></div></form>');
    el.querySelector('[data-x]').onclick = function () { closePop(true); };
    var naming = false;
    el.querySelector('form').onsubmit = async function (e) {
      e.preventDefault();
      if (naming) return;
      var v = el.querySelector('input').value.trim(), er = el.querySelector('[data-err]');
      if (!v) { er.hidden = false; er.textContent = 'Type their name.'; return; }
      naming = true;
      try { var r = await api('PUT', '/api/staff/lead/' + l.id + '/name', { name: v, v: l.v }); closePop(true); afterWrite(r); toast('Name saved', { changeId: r.changeId }); }
      catch (e2) { naming = false; er.hidden = false; er.textContent = errMsg(e2); }
    };
  }

  /* ------------------------------------------------------------- owner */
  /* Patch 362: picking a new owner asks first — "Transfer <lead> to <name>?"
     with an optional note for them (it becomes a "Handover:" comment), or
     "Unassign <lead>?". Cancel puts the box back as it was. */
  function personName(id) {
    var list = (S.data && S.data.people) || PANEL.people || [];
    return (list.find(function (x) { return String(x.id) === String(id); }) || {}).name || '';
  }
  var NOTE_MAX = 300;
  function transferPop(opener, title, who, onGo, onCancel) {
    var el = openPop(opener, '<form class="lbxfer"><b style="display:block;font-size:14px;margin-bottom:8px" data-xt></b>'
      + (who ? '<label style="display:block;font-weight:700;font-size:12.2px;margin:0 0 4px" for="lbXNote" data-xl></label>'
        + '<textarea id="lbXNote" maxlength="' + NOTE_MAX + '" rows="3" placeholder="Optional — what they should know"></textarea>'
        + '<div style="text-align:right;font-size:11.5px;color:#5b6b7e" data-xn>0 / ' + NOTE_MAX + '</div>' : '')
      + '<p class="lberr" data-err hidden></p><div class="lbbtns"><button type="button" class="btn btn-ghost btn-sm" data-x>Cancel</button>'
      + '<button type="submit" class="btn btn-primary btn-sm" autofocus>' + (who ? 'Transfer' : 'Unassign') + '</button></div></form>');
    el.querySelector('[data-xt]').textContent = title;
    if (who) {
      el.querySelector('[data-xl]').textContent = 'Note for ' + who;
      var ta = el.querySelector('textarea'), n = el.querySelector('[data-xn]');
      ta.addEventListener('input', function () { n.textContent = ta.value.length + ' / ' + NOTE_MAX; });
    }
    var done = false;
    POP.onClose = function () { if (!done) onCancel(); };
    el.querySelector('[data-x]').onclick = function () { closePop(true); };
    var busy = false;
    el.querySelector('form').onsubmit = async function (ev) {
      ev.preventDefault();
      if (busy) return; busy = true;
      var note = who ? el.querySelector('textarea').value.trim() : '';
      try { await onGo(note); done = true; if (POP && POP.el === el) closePop(true); }
      catch (e2) { busy = false; var er = el.querySelector('[data-err]'); er.hidden = false; er.textContent = errMsg(e2); if (e2.status === 409 || e2.status === 403) { done = true; if (POP && POP.el === el) closePop(); refresh(); } }
    };
    return el;
  }
  function setOwner(sel) {
    var l = lead(sel.dataset.owner); if (!l) return;
    /* Already asking about this lead (a late change event after the box was
       left with the keyboard): one question, not two. */
    if (POP && POP.el.classList.contains('lbxferpop') && POP.leadId === l.id) return;
    var want = sel.value;
    var back = function () { sel.value = l.ownerId ? String(l.ownerId) : ''; };
    var who = want ? personName(want) : '';
    transferPop(sel, want ? 'Transfer ' + titleOf(l) + ' to ' + who + '?' : 'Unassign ' + titleOf(l) + '?', who, async function (note) {
      try {
        var r = await api('PUT', '/api/staff/lead/' + l.id + '/owner', { owner: want || null, v: l.v, note: note });
        afterWrite(r);
        toast(who ? titleOf(l) + ' is ' + who + '’s now' : titleOf(l) + ' is unassigned', { changeId: r.changeId });
      } catch (e) {
        back();
        if (e.status === 409 || e.status === 403) toast(errMsg(e), { bad: true });
        throw e;
      }
    }, back);
    if (POP) { POP.el.classList.add('lbxferpop'); POP.leadId = l.id; }
  }
  /* Transfer to… on the ticked leads. */
  function bulkTransfer(btn) {
    var people = (S.data && S.data.people) || [];
    var el = openPop(btn, '<button type="button" data-bown=""><b>Unassigned</b><small>Nobody owns them</small></button>'
      + people.map(function (p) { return '<button type="button" data-bown="' + p.id + '"><b>' + esc(p.name) + '</b></button>'; }).join(''), 'lbmenu');
    el.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-bown]'); if (!b) return;
      var want = b.dataset.bown, who = want ? personName(want) : '';
      var leads = Array.from(S.sel.values());
      closePop();
      transferPop(btn, want ? 'Transfer ' + leads.length + ' lead' + (leads.length === 1 ? '' : 's') + ' to ' + who + '?' : 'Unassign ' + leads.length + ' lead' + (leads.length === 1 ? '' : 's') + '?', who, async function (note) {
        try {
          var vs = {}; leads.forEach(function (x) { vs[x.id] = x.v; });
          var r = await api('PUT', '/api/staff/leads/owner', { ids: leads.map(function (x) { return x.id; }), owner: want || null, note: note, v: vs });
          if (r.counts) paintCounts(r.counts);
          var n = (r.leads || []).length, sk = r.skipped || [];
          var why = {}; sk.forEach(function (x) { why[x.why] = (why[x.why] || 0) + 1; });
          toast(n + ' transferred to ' + (who || 'Unassigned') + (sk.length ? ' · ' + sk.length + ' skipped: ' + Object.keys(why).join(', ') : ''), { changeId: r.changeId });
          S.sel.clear(); refresh();
        } catch (e) {
          if (e.status === 403 || e.status === 422) { toast(errMsg(e), { bad: true }); return; }
          throw e;
        }
      }, function () {});
    });
  }

  /* ------------------------------------------------------------- archive */
  async function archiveDialog(leads, opener) {
    var mine = leads.filter(function (l) { return l.can && l.can.archive; });
    if (!mine.length) { toast('You can archive only your own leads — ask an admin', { bad: true }); return; }
    var notMine = leads.length - mine.length;
    var n = mine.length;
    var box = openDlg('<h3>Archive ' + n + ' lead' + (n === 1 ? '' : 's') + '?</h3>'
      + '<p>Archive is only for enquiries that were never real. A real enquiry that didn’t go ahead should be closed as Not interested, so we know why it was lost.</p>'
      + (notMine ? '<p class="warn">' + notMine + ' selected lead' + (notMine === 1 ? ' is' : 's are') + ' not yours and will be left as ' + (notMine === 1 ? 'it is' : 'they are') + '.</p>' : '')
      + '<div class="lbrsn" role="radiogroup" aria-label="Reason">' + (S.data.archReasons || []).map(function (r) { return '<label><input type="radio" name="ar" value="' + r.key + '"> ' + esc(r.label) + '</label>'; }).join('') + '</div>'
      + '<div data-dupwrap hidden style="margin-top:10px"><b style="display:block;margin-bottom:5px">Duplicate of which lead?</b>'
      + '<input type="text" data-dupq placeholder="Search name, number or ID" style="width:100%;margin-bottom:6px" aria-label="Search the book">'
      + '<select data-dup style="width:100%" aria-label="Duplicate of which lead?"><option value="">Choose the lead to keep…</option></select>'
      + '<p style="margin:7px 0 0;font-size:12.2px;color:var(--muted)">Its comments and contact notes are added to that lead’s history, so nothing is lost.</p></div>'
      + '<p class="lberr" data-err hidden></p>'
      + '<div class="lbbtns" style="justify-content:space-between"><button type="button" class="btn btn-ghost btn-sm" data-instead>Close as Not interested instead</button>'
      + '<span style="display:flex;gap:8px"><button type="button" class="btn btn-ghost btn-sm" data-x>Cancel</button><button type="button" class="btn btn-primary btn-sm" data-go>Archive</button></span></div>', opener);
    var ids = mine.map(function (l) { return l.id; });
    box.querySelector('[data-x]').onclick = function () { closeDlg(); };
    box.querySelector('[data-instead]').onclick = function () { closeDlg(true); closeDialog(mine.filter(function (l) { return l.stage !== 'converted' && l.stage !== 'lost'; }).length ? mine.filter(function (l) { return l.stage !== 'converted' && l.stage !== 'lost'; }) : mine, opener); };
    var dupSel = box.querySelector('[data-dup]'), dupQ = box.querySelector('[data-dupq]');
    var loaded = false;
    async function fill(q, pre) {
      try {
        var d = await api('GET', '/api/staff/leads/pick?not=' + ids.join(',') + (q ? '&q=' + encodeURIComponent(q) : ''));
        var keep = dupSel.value;
        var list = (d.same || []).concat((d.list || []).filter(function (x) { return !(d.same || []).some(function (y) { return y.id === x.id; }); }));
        dupSel.innerHTML = '<option value="">Choose the lead to keep…</option>' + list.map(function (x) {
          return opt(x.id, x.ref + ' · ' + (x.name || 'no name') + ' · ' + (x.phone || ''), false);
        }).join('');
        if (pre && d.same && d.same[0]) dupSel.value = String(d.same[0].id);
        else if (keep && list.some(function (x) { return String(x.id) === keep; })) dupSel.value = keep;
      } catch (e) { /* the list stays */ }
    }
    var qT = null;
    dupQ.addEventListener('input', function () { clearTimeout(qT); qT = setTimeout(function () { fill(dupQ.value.trim(), false); }, 250); });
    box.addEventListener('change', function (e) {
      if (e.target.name !== 'ar') return;
      box.querySelector('.lbrsn').classList.remove('bad');
      var dup = e.target.value === 'dup';
      box.querySelector('[data-dupwrap]').hidden = !dup;
      if (dup && !loaded) { loaded = true; fill('', true); }
    });
    box.querySelector('[data-go]').onclick = async function () {
      var er = box.querySelector('[data-err]'); er.hidden = true;
      var r0 = box.querySelector('input[name=ar]:checked');
      if (!r0) { box.querySelector('.lbrsn').classList.add('bad'); er.hidden = false; er.textContent = 'Choose why it is being archived.'; return; }
      var body = { ids: ids, reason: r0.value };
      if (r0.value === 'dup') {
        if (!dupSel.value) { dupSel.style.borderColor = '#d6584a'; er.hidden = false; er.textContent = 'Choose the lead it duplicates.'; dupSel.focus(); return; }
        body.duplicateOf = Number(dupSel.value);
      }
      if (n === 1) body.v = mine[0].v;
      this.disabled = true;
      try {
        var r = await api('POST', '/api/staff/leads/archive', body);
        closeDlg(true);
        if (PANEL.open && PANEL.lead && r.ids.indexOf(PANEL.lead.id) >= 0) closePanel();
        r.ids.forEach(function (id) { S.sel.delete(id); });
        if (r.counts) paintCounts(r.counts);
        toast(r.archived + ' archived · ' + r.reasonLabel + (r.keptRef ? ' (of ' + r.keptRef + ')' : ''), { changeId: r.changeId });
        refresh();
      } catch (e) {
        this.disabled = false; er.hidden = false; er.textContent = errMsg(e);
        if (e.status === 409) refresh();
      }
    };
  }
  async function restore(id, btn) {
    btn.disabled = true;
    try {
      var r = await api('POST', '/api/staff/leads/restore', { ids: [Number(id)] });
      if (r.counts) paintCounts(r.counts);
      if (PANEL.open && PANEL.lead && PANEL.lead.id === Number(id)) loadPanel(Number(id));
      toast('Restored to the book', { changeId: r.changeId });
      refresh();
    } catch (e) { btn.disabled = false; toast(errMsg(e), { bad: true }); }
  }

  /* ------------------------------------------------------------- archived tab */
  function paintArchived() {
    var d = S.data;
    $('#arReason').value = S.areason; paintWhen();
    $('#arRows').innerHTML = d.leads.map(function (l) {
      var a = l.archived || {};
      return '<tr data-row="' + l.id + '"><td><div class="lbwho-t"><button type="button" class="lbname" data-open="' + l.id + '">' + esc(titleOf(l)) + '</button><span class="lbref">' + esc(l.ref) + '</span>'
        + (l.enquiry ? '<span class="lbenq" data-own-words>' + esc(l.enquiry) + '</span>' : '') + '</div></td>'
        + '<td>' + srcTag(l) + '</td>'
        + '<td>' + (a.reason === 'dup' && a.dupOf
          ? 'Duplicate <button type="button" class="lblink" style="margin:0" data-open="' + a.dupOf + '">of ' + esc(a.dupRef) + '</button> — history merged'
          : esc(a.label)) + '</td>'
        + '<td>' + esc(a.by || '—') + '<br><span style="color:var(--muted);font-size:12px">' + esc(fmtDay(a.at)) + '</span></td>'
        + '<td>' + (l.can && l.can.restore ? '<button type="button" class="btn btn-ghost btn-sm" data-restore="' + l.id + '">Restore</button>' : '<span style="color:var(--muted);font-size:12px">Admin only</span>') + '</td></tr>';
    }).join('') || '<tr><td colspan="5"><div class="lbempty"><b>Nothing archived' + (S.aq || S.areason || S.time ? ' matches' : '') + '</b>Spam, tests and duplicates end up here.</div></td></tr>';
    $('#arPager').innerHTML = pagerHtml(d.page, d.pages, d.total);
  }

  /* ------------------------------------------------------------- the panel */
  var PANEL = { open: false, lead: null, people: [], opener: null, seq: 0 };
  function belowBar() {
    var bar = document.querySelector('.glv-mm');
    if (!bar || bar.offsetParent === null) return 0;
    var r = bar.getBoundingClientRect();
    /* Only the phone's short bar across the top — on a wide screen the same
       element can be the full-height sidebar. */
    return r.top < 5 && r.bottom > 0 && r.height <= 140 && r.width >= window.innerWidth - 40 ? Math.round(r.bottom) : 0;
  }
  function panelEl() {
    var p = $('#lbPanel');
    if (!p) {
      p = document.createElement('aside'); p.id = 'lbPanel'; p.className = 'lbpanel'; p.setAttribute('role', 'dialog');
      p.setAttribute('aria-label', 'History and comments'); p.hidden = true;
      document.body.appendChild(p);
    }
    return p;
  }
  function openPanel(id, opener) {
    closePop();
    PANEL.opener = opener || document.activeElement; PANEL.key = keyOf(PANEL.opener);
    if (window.glvScreen) { try { glvScreen(function () { closePanel(true); }); } catch (e) { /* back button only */ } }
    loadPanel(id, true);
  }
  function closePanel(fromBack) {
    var p = $('#lbPanel'); if (!p) return;
    PANEL.open = false; PANEL.lead = null;
    p.classList.remove('open');
    setTimeout(function () { if (!PANEL.open) p.hidden = true; }, 200);
    if (!fromBack && window.glvScreenDone) { try { glvScreenDone(); } catch (e) { /* fine */ } }
    if (PANEL.opener) refocus(PANEL.opener, PANEL.key);
  }
  async function loadPanel(id, first) {
    var my = ++PANEL.seq;
    var p = panelEl();
    if (first) {
      /* On a phone the menu bar stays on top; the panel starts below it so
         its × can be reached. */
      p.style.top = belowBar() + 'px';
      p.hidden = false; p.innerHTML = '<div class="hd"><h3>Loading…</h3></div>'; requestAnimationFrame(function () { p.classList.add('open'); }); PANEL.open = true;
    }
    var r;
    try { r = await api('GET', '/api/staff/lead/' + id + '/history'); } catch (e) { if (first) closePanel(); toast(errMsg(e), { bad: true }); return; }
    if (my !== PANEL.seq || !PANEL.open) return;
    PANEL.lead = r.lead; PANEL.people = r.people || []; PEOPLE_CACHE = PANEL.people;
    var l = r.lead, m = stageMeta(l.stage);
    var draft = $('#pnText', p) ? $('#pnText', p).value : '';
    var names = PANEL.people.map(function (x) { return x.name; });
    p.innerHTML = '<button type="button" class="x" data-pclose aria-label="Close">×</button>'
      + '<div class="hd"><h3>' + esc(titleOf(l)) + '</h3>'
      + '<div class="lbmeta"><span><b>' + esc(l.ref) + '</b></span>' + (l.phone ? '<span>' + esc(l.phone) + '</span>' : '') + (l.email ? '<span>' + esc(l.email) + '</span>' : '')
      + '<span>' + srcTag(l) + '</span>'
      + '<span><span class="lbstage ' + m.color + '" style="cursor:default">' + esc(m.label) + '</span>' + (l.close ? ' ' + esc(l.close.label) : '') + '</span>'
      + '<span style="display:inline-flex;align-items:center;gap:6px">Owner ' + (l.archived || l.stage === 'converted' ? '<b>' + esc(l.owner || 'Unassigned') + '</b>' : ownerCell(l, true)) + '</span><span>Came in <b>' + esc(fmtDay(l.at)) + '</b></span>'
      + (l.archived ? '<span><b>Archived</b> · ' + esc(l.archived.label) + '</span>' : '') + '</div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">'
      + (l.phone ? '<a class="btn btn-ghost btn-sm" href="' + esc(telLink(l.phone)) + '">Call</a><a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="' + esc(waLink(l.phone)) + '">WhatsApp</a>' : '')
      /* Patch 352: back to the website chat this lead came from. */
      + (l.chatId ? '<a class="btn btn-ghost btn-sm" href="chat.html?chat=' + Number(l.chatId) + '">Open the chat</a>' : '')
      + (l.can && l.can.work && !l.archived && l.stage !== 'converted' && l.stage !== 'lost' ? '<button type="button" class="btn btn-primary btn-sm" data-plog>Log contact</button>' : '')
      + (l.can && l.can.archive && !l.archived ? '<button type="button" class="btn btn-ghost btn-sm" data-parch style="margin-left:auto">Archive…</button>' : '')
      + (l.archived && l.can && l.can.restore ? '<button type="button" class="btn btn-ghost btn-sm" data-restore="' + l.id + '" style="margin-left:auto">Restore</button>' : '')
      + '</div></div>'
      + '<div class="bd">' + (l.enquiry ? '<div class="lbenqbox" data-own-words>' + esc(l.enquiry) + '</div>' : '')
      + '<div><textarea id="pnText" maxlength="2000" placeholder="Write a comment for colleagues… @ to mention" aria-label="Comment"></textarea></div>'
      + '<p class="lbrule">' + esc(r.rule || RULE) + '</p><p class="lberr" id="pnErr" hidden></p>'
      + '<div class="lbbtns" style="margin-top:6px"><button type="button" class="btn btn-primary btn-sm" data-ppost>Post</button></div>'
      + '<ul class="lbtl">' + r.entries.map(function (x) {
        return '<li class="' + esc(x.kind) + '"><div class="meta">' + (x.label ? '<span class="lbtag' + (x.kind === 'closed' ? ' closed' : x.kind === 'change' || x.kind === 'system' ? ' hist' : '') + '">' + esc(x.label) + '</span>' : '')
          + '<span>' + esc(x.by) + ' · ' + esc(fmtDay(x.at)) + ' ' + esc(new Date(x.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })) + '</span>'
          + (x.canDelete ? '<button type="button" class="del" data-pdel="' + x.id + '">Delete</button>' : '') + '</div>'
          + (x.text ? '<div class="body" data-own-words>' + (x.kind === 'comment' ? highlight(x.text, names) : esc(x.text)) + '</div>' : '') + '</li>';
      }).join('') + '</ul>'
      + (r.entries.length ? '' : '<p style="color:var(--muted);margin-top:12px">Nothing yet — the first comment or contact appears here.</p>')
      + '</div>';
    var ta = $('#pnText', p); ta.value = draft;
    mentionWire(ta, PANEL.people);
    ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); panelPost(); } });
    if (first) { var x0 = p.querySelector('[data-pclose]'); if (x0) x0.focus(); }
    putRow(l);
  }
  var panelPosting = false;
  async function panelPost() {
    if (panelPosting) return;
    var p = $('#lbPanel'), ta = $('#pnText', p), er = $('#pnErr', p), l = PANEL.lead;
    var text = ta.value.trim();
    if (!text) { er.hidden = false; er.textContent = 'Write something first.'; ta.focus(); return; }
    if (text.length > 2000) { er.hidden = false; er.textContent = 'A comment can be at most 2,000 characters.'; return; }
    var btn = p.querySelector('[data-ppost]'); if (btn) btn.disabled = true;
    panelPosting = true;
    try {
      var r = await api('POST', '/api/staff/lead/' + l.id + '/comments', { text: text });
      ta.value = '';
      afterWrite(r);
      toast('Comment added' + (r.mentioned && r.mentioned.length ? ' · ' + r.mentioned.join(', ') + ' told' : ''), { changeId: r.changeId, after: function () { loadPanel(l.id); one(l.id).then(putRow); } });
    } catch (e) { er.hidden = false; er.textContent = errMsg(e); }
    finally { panelPosting = false; var b2 = $('#lbPanel [data-ppost]'); if (b2) b2.disabled = false; }
  }
  document.addEventListener('click', async function (e) {
    var p = e.target.closest('#lbPanel'); if (!p) return;
    if (e.target.closest('[data-pclose]')) return closePanel();
    if (e.target.closest('[data-ppost]')) return panelPost();
    if (e.target.closest('[data-plog]')) return logContact(PANEL.lead.id, e.target.closest('[data-plog]'));
    if (e.target.closest('[data-parch]')) return archiveDialog([PANEL.lead], e.target.closest('[data-parch]'));
    var del = e.target.closest('[data-pdel]');
    if (del) {
      del.disabled = true;
      var l = PANEL.lead;
      try {
        var r = await api('DELETE', '/api/staff/lead/' + l.id + '/comments/' + del.dataset.pdel);
        afterWrite(r);
        toast('Comment deleted', { changeId: r.changeId, after: function () { loadPanel(l.id); one(l.id).then(putRow); } });
      } catch (e2) { del.disabled = false; toast(errMsg(e2), { bad: true }); }
    }
  });

  /* ------------------------------------------------------------- the phone view */
  var PH = { tab: 'contact', data: null, byId: new Map() };
  async function phoneLoad() {
    try { PH.data = await api('GET', '/api/staff/leadbook/phone'); } catch (e) { return; }
    PH.byId = new Map(PH.data.contact.concat(PH.data.due).map(function (l) { return [l.id, l]; }));
    phonePaint();
  }
  function phoneStatus(l) {
    if (!l.contacted) return 'Not contacted yet · waiting since ' + fmtDay(l.at);
    return (l.lastContact ? lastLine(l) : '') + (l.next ? ' / Next: ' + l.next.what + ' · ' + dueWords(l.next) : '');
  }
  function phonePaint() {
    var d = PH.data, box = $('#lbPhone'); if (!d || !box) return;
    var list = PH.tab === 'due' ? d.due : d.contact;
    box.innerHTML = '<div class="lbph-hd"><h2>Leads</h2><span>' + esc(d.me.admin ? 'Everyone' : d.me.name) + '</span></div>'
      + '<div class="lbph-tabs" role="tablist"><button type="button" role="tab" data-ph="contact" aria-selected="' + (PH.tab === 'contact') + '">To contact now (' + d.contact.length + ')</button>'
      + '<button type="button" role="tab" data-ph="due" aria-selected="' + (PH.tab === 'due') + '">Follow-ups due (' + d.due.length + ')</button></div>'
      + '<div class="lbph-list">' + (list.map(function (l) {
        return '<div class="lbcardp" data-card="' + l.id + '"><div class="t"><button type="button" class="lbname" data-open="' + l.id + '" style="font-size:15px">' + esc(titleOf(l)) + '</button>' + srcTag(l) + '</div>'
          + (l.enquiry ? '<p class="e" data-own-words>' + esc(l.enquiry) + '</p>' : '')
          + '<p class="s">' + esc(phoneStatus(l)) + '</p>'
          + '<div class="acts">' + (l.phone ? '<a href="' + esc(telLink(l.phone)) + '">Call</a><a class="wa" target="_blank" rel="noopener" href="' + esc(waLink(l.phone)) + '">WhatsApp</a>' : '<span></span><span></span>')
          + '<button type="button" data-plogc="' + l.id + '">Log contact</button></div></div>';
      }).join('') || '<div class="lbempty"><b>Nothing here — all caught up.</b></div>');
  }
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-ph]');
    if (t) { PH.tab = t.dataset.ph; phonePaint(); return; }
    var b = e.target.closest('[data-plogc]');
    if (b) {
      var id = Number(b.dataset.plogc);
      logContact(id, b, {
        onSaved: function () {
          PH.data.contact = PH.data.contact.filter(function (x) { return x.id !== id; });
          PH.data.due = PH.data.due.filter(function (x) { return x.id !== id; });
          phonePaint();
        },
        onUndo: function () { phoneLoad(); },
      });
    }
  });
  var mq = window.matchMedia('(max-width:699.98px)');
  function applyMode() {
    /* The leads given from the bell show as the book, on a phone too. */
    var phone = mq.matches && !S.ids;
    document.body.classList.toggle('lbphone', phone);
    if (phone && S.me) phoneLoad();
  }

  /* ------------------------------------------------------------- events */
  var qT = null;
  document.addEventListener('click', function (e) {
    if (e.target.closest('#lbPanel') || e.target.closest('.lbpop') || e.target.closest('.lbscrim')) return;
    var c = e.target.closest('.lbcount');
    if (c) {
      var k = c.dataset.count;
      S.count = S.view === 'book' && S.count === k ? '' : k;
      S.view = 'book'; S.page = 1; showPane('book'); refresh(); return;
    }
    var tab = e.target.closest('.tab[data-t]');
    if (tab) {
      var v = tab.dataset.t;
      showPane(v);
      if (v === 'where') { syncUrl(); loadWhere(); return; }
      if (v !== S.view) { S.view = v; closePop(); refresh(); }
      syncUrl();
      return;
    }
    if (e.target.closest('[data-clearall]')) {
      S.count = S.stage = S.reason = S.source = S.owner = S.time = S.tfrom = S.tto = S.q = S.ids = ''; S.page = 1; $('#fQ').value = '';
      applyMode();
      syncUrl(); paintWhen(); refresh(); return;
    }
    if (e.target.closest('[data-whenclear]')) { setWhen(''); return; }
    var pg = e.target.closest('[data-page]');
    if (pg && !pg.disabled) {
      if (S.view === 'archived') S.apage = Number(pg.dataset.page); else S.page = Number(pg.dataset.page);
      refresh(); var top = $(S.view === 'archived' ? '#t-archived' : '#t-book'); if (top && top.scrollIntoView) top.scrollIntoView({ block: 'start' }); return;
    }
    var o = e.target.closest('[data-open]');
    if (o) { openPanel(Number(o.dataset.open), o); return; }
    var sb = e.target.closest('[data-stagebtn]');
    if (sb && !sb.disabled) { if (POP && POP.opener === sb) return closePop(); return stageMenu(sb); }
    var lg = e.target.closest('[data-log]');
    if (lg) { if (POP && POP.opener === lg) return closePop(); return logContact(Number(lg.dataset.log), lg); }
    var qk = e.target.closest('[data-quick]');
    if (qk) { if (POP && POP.opener === qk) return closePop(); return quickComment(qk); }
    var an = e.target.closest('[data-addname]');
    if (an) return addName(an);
    var rs = e.target.closest('[data-restore]');
    if (rs) return restore(rs.dataset.restore, rs);
    if (e.target.closest('#lbSelClear')) { S.sel.clear(); paint(); return; }
    if (e.target.closest('#lbSelArch')) return archiveDialog(Array.from(S.sel.values()), e.target.closest('#lbSelArch'));
    if (e.target.closest('#lbSelOwner')) return bulkTransfer(e.target.closest('#lbSelOwner'));
    var sst = e.target.closest('#lbSelStage');
    if (sst) {
      var el = openPop(sst, STAGES.filter(function (x) { return x.key !== 'converted'; }).map(function (x) {
        return '<button type="button" data-bto="' + x.key + '"><b><span class="lbdot ' + x.color + '"></span>' + esc(x.label) + '</b><small>' + esc(x.def) + '</small></button>';
      }).join(''), 'lbmenu');
      el.addEventListener('click', async function (ev) {
        var b = ev.target.closest('[data-bto]'); if (!b) return;
        closePop();
        var leads = Array.from(S.sel.values());
        if (b.dataset.bto === 'lost') return closeDialog(leads, sst);
        try {
          var r = await api('PUT', '/api/staff/leads/stage', { ids: leads.map(function (x) { return x.id; }), to: b.dataset.bto });
          if (r.counts) paintCounts(r.counts);
          toast((r.leads || []).length + ' moved to ' + stageMeta(b.dataset.bto).label + (r.skipped && r.skipped.length ? ' · ' + r.skipped.length + ' left as they were' : ''), { changeId: r.changeId });
          S.sel.clear(); refresh();
        } catch (e2) { toast(errMsg(e2), { bad: true }); }
      });
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var t = e.target.closest && e.target.closest('.lbcm .txt[data-open]');
    if (t) { e.preventDefault(); openPanel(Number(t.dataset.open), t); }
  });
  /* Owner: a mouse pick saves at once; arrowing through the list with the
     keyboard waits for Enter or for leaving the box, so passing through a
     name does not hand the lead to that person. */
  var ownKbd = 0;
  document.addEventListener('keydown', function (e) {
    var t = e.target;
    if (!t.matches || !t.matches('[data-owner]')) return;
    if (/^Arrow|^Page|^Home|^End/.test(e.key) || (e.key.length === 1 && !e.ctrlKey && !e.metaKey)) { ownKbd = Date.now(); t.dataset.kbd = '1'; }
    if (e.key === 'Enter' && t.dataset.kbd) { e.preventDefault(); delete t.dataset.kbd; ownerCommit(t); }
    if (e.key === 'Escape' && t.dataset.kbd) { var l0 = lead(t.dataset.owner); delete t.dataset.kbd; if (l0) t.value = l0.ownerId ? String(l0.ownerId) : ''; }
  });
  document.addEventListener('focusout', function (e) {
    var t = e.target;
    if (t.matches && t.matches('[data-owner]') && t.dataset.kbd) { delete t.dataset.kbd; ownerCommit(t); }
  });
  var whenKbd = 0;
  function whenCommit(t) {
    delete t.dataset.kbd;
    var v = t.value;
    if (v === 'custom:set' || v === (S.time === 'custom' ? 'custom:set' : S.time)) return;
    if (v === 'custom') { paintWhen(); return rangePicker(t); }
    return setWhen(v);
  }
  document.addEventListener('keydown', function (e) {
    var t = e.target;
    if (!t.matches || !t.matches('select[data-when]')) return;
    if (/^Arrow|^Page|^Home|^End/.test(e.key) || (e.key.length === 1 && !e.ctrlKey && !e.metaKey)) { whenKbd = Date.now(); t.dataset.kbd = '1'; }
    if (e.key === 'Enter' && t.dataset.kbd) { e.preventDefault(); whenCommit(t); }
    if (e.key === 'Escape' && t.dataset.kbd) { delete t.dataset.kbd; paintWhen(); }
  });
  document.addEventListener('focusout', function (e) {
    var t = e.target;
    if (t.matches && t.matches('select[data-when]') && t.dataset.kbd) whenCommit(t);
  });
  function ownerCommit(t) {
    var l = lead(t.dataset.owner); if (!l) return;
    if (String(l.ownerId || '') === String(t.value || '')) return;
    setOwner(t);
  }
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.matches('[data-owner]')) { if (t.dataset.kbd && Date.now() - ownKbd < 1500) return; return ownerCommit(t); }
    if (t.matches('[data-pick]')) {
      var l = lead(t.dataset.pick); if (!l) return;
      if (t.checked) S.sel.set(l.id, l); else S.sel.delete(l.id);
      t.closest('tr').classList.toggle('sel', t.checked);
      var all = $('#lbAll'); if (all) all.checked = S.data.leads.every(function (x) { return S.sel.has(x.id); });
      return paintSel();
    }
    if (t.id === 'lbAll') { S.data.leads.forEach(function (x) { if (t.checked) S.sel.set(x.id, x); else S.sel.delete(x.id); }); return paint(); }
    if (t.matches('select[data-when]')) {
      /* Arrowing through a closed list fires a change per option on some
         systems: wait for Enter or for leaving the box. */
      if (t.dataset.kbd && Date.now() - whenKbd < 1500) return;
      return whenCommit(t);
    }
    var map = { fStage: 'stage', fReason: 'reason', fSource: 'source', fOwner: 'owner', fSort: 'sort' };

    if (map[t.id]) {
      S[map[t.id]] = t.value; S.page = 1;
      if (t.id === 'fStage' && t.value !== 'lost') S.reason = '';
      if (t.id === 'fSort') { try { localStorage.setItem(sortKey(), t.value); } catch (e2) { /* not kept */ } }
      return refresh();
    }
    if (t.id === 'arReason') { S.areason = t.value; S.apage = 1; return refresh(); }
  });
  document.addEventListener('input', function (e) {
    if (e.target.id === 'fQ') { clearTimeout(qT); qT = setTimeout(function () { S.q = e.target.value.trim(); S.page = 1; refresh(); }, 280); }
    if (e.target.id === 'arQ') { clearTimeout(qT); qT = setTimeout(function () { S.aq = e.target.value.trim(); S.apage = 1; refresh(); }, 280); }
  });
  function showPane(v) {
    S.pane = v;
    $$('.tab[data-t]').forEach(function (x) { x.setAttribute('aria-selected', String(x.dataset.t === v)); });
    $$('.pane').forEach(function (x) { x.classList.toggle('active', x.id === 't-' + v); });
    paintSel();
  }

  window.GlvLeads = {
    start: async function (me) {
      S.me = (me && me.user) || null;
      try { var s0 = localStorage.getItem(sortKey()); if (['action', 'newest', 'next'].indexOf(s0) >= 0) S.sort = s0; } catch (e) { /* default */ }
      var tab0 = readUrl();
      if (tab0 === 'archived') { S.view = 'archived'; showPane('archived'); }
      if (tab0 === 'where') showPane('where');
      paintWhen();
      mq.addEventListener ? mq.addEventListener('change', applyMode) : mq.addListener(applyMode);
      applyMode();
      await refresh();
      if (tab0 === 'where') loadWhere();
      var want = Number(new URLSearchParams(location.search).get('lead') || 0);
      if (want) openPanel(want);
    },
    reload: function () { if (!POP && !DLG) { refresh(); if (mq.matches) phoneLoad(); } },
    openPanel: openPanel,
    closePanel: closePanel,
    toast: toast,
  };
})();
