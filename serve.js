#!/usr/bin/env node
/**
 * Glovels — local application server.
 *
 * Serves the site the way the live Apache host does, and runs the API that the
 * portal stores student data in.
 *
 * Three things a plain static server gets wrong, and this does not:
 *
 *   1. Clean URLs.  /study-in-germany serves study-in-germany.html. Every
 *      internal link is written that way, so without this rule the whole site
 *      404s locally and looks broken when it is not.
 *   2. The .html redirect. /terms.html sends you to /terms, exactly as the
 *      .htaccess does, so you cannot develop against a URL the live site will
 *      not serve.
 *   3. send.php. There is no PHP here, so the counselling form is answered by
 *      the API and the enquiry is written to the database.
 *
 * No dependencies. Node 18+.
 *
 *   node serve.js            -> http://localhost:8080
 *   node serve.js 3000       -> http://localhost:3000
 */

'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const HERO = require('./server/hero.js');
const url = require('url');

const ROOT = __dirname;
const configure = require('./server/config.js');
const CFG = configure.load();

/* A port on the command line still wins, so `node serve.js 3000` behaves the
   way it always has. */
const PORT = Number(process.argv[2]) || CFG.port;
const DATA = CFG.dataDir ? path.resolve(CFG.dataDir) : path.join(ROOT, 'data');

/* Refuse to start rather than come up unsafely. A server that boots anyway and
   prints a warning is a server whose warning nobody reads. */
if (!CFG.ok) {
  console.error('\n  Refusing to start in production mode:\n');
  CFG.problems.forEach(p => console.error('    · ' + p));
  console.error('\n  Fix those and start again. See DEPLOY.md.\n');
  process.exit(1);
}

const store = require('./server/store.js');
const { makeApi, hashPassword, newSalt } = require('./server/api.js');
const seed = require('./server/seed.js');
const mailer = require('./server/mail.js');
const notifier = require('./server/notify.js');
const { Live } = require('./server/live.js');
const { makeContent } = require('./server/content.js');
const PROSE = require('./server/prose.js');
const SQUEEZE = require('./server/squeeze.js');
const UNIS = require('./server/unis.js');
const LOGOS = require('./server/logos.js');
const DAAD = require('./server/daad.js');

/* catalogue.json is now the SEED, not the source of truth. Once it is in the
   database the staff screens own it, and this file is only read again on a
   fresh install. */
let seedCat = [], seedCountries = {};
try {
  seedCat = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalogue.json'), 'utf8'));
} catch (e) {
  console.error('  ! catalogue.json missing — run: python3 build_portal.py');
}
try {
  seedCountries = JSON.parse(fs.readFileSync(path.join(ROOT, 'countries.json'), 'utf8'));
} catch (e) { /* the seeder copes with an empty set */ }

const db = store.open(DATA);
const UPLOADS = path.join(DATA, 'uploads');
/* Pictures in blog posts. Public, and on the data disk so they survive a deploy. */
const IMAGES_DIR = path.join(DATA, 'images');
const IMAGES = require('./server/images.js');

/* The shape the rest of the application expects, read fresh from the database
   every time — so a programme a counsellor adds is live on the next request
   rather than on the next restart. */
/*
 * The catalogue, asked of the database.
 *
 * "In future we will have 200k universities." Nothing here holds the
 * catalogue in memory any more: the finder gets the rows the office put on
 * the site (a few hundred), a university page gets that university's rows,
 * a country page gets fifty universities, the search box asks the full-text
 * index. Each is one indexed query, so a million rows answer like a hundred
 * (server/store.js, "the catalogue, asked of the database").
 */
const fromRow = UNIS.fromRow;
/** The rows on the site — the finder's catalogue. */
function liveCatalogue() { return db.rowsOnSite().map(fromRow); }
/** One university, from its page address, or null. */
function universityRows(slug) { return UNIS.group(db.rowsForUniversity(slug).map(fromRow))[0] || null; }
/** The universities on the site (in a country, or all), grouped. */
/*
 * THE PORTAL PAGES' BAKED CATALOGUE, WITHOUT ITS PUBLIC ROWS (patch 146).
 *
 * Nine portal pages carry `const CAT = [...]` (and the dashboard a FALLBACK)
 * from the build: 153 public programmes, named, under the same ids the home
 * page's locked rows use. Anybody could read the page source and unlock the
 * finder's profile-matched rows without a package. A signed-in student's own
 * public universities reach these screens from /api/state (their shortlist),
 * so the page never needed them baked in. Private rows stay: they are free to
 * browse and apply to.
 */
const seedStrip = new Map();
function withoutPublicSeed(html, file, keys) {
  let at = 0;
  try { at = fs.statSync(file).mtimeMs; } catch (e) { /* not cached */ }
  const hit = seedStrip.get(file);
  if (hit && hit.at === at) return hit.html;
  let out = html;
  for (const key of keys || ['const CAT = [', 'const FALLBACK = [']) {
    const i = out.indexOf(key);
    if (i < 0) continue;
    const j = i + key.length - 1;
    let depth = 0, k = j, inStr = false;
    for (; k < out.length; k++) {
      const ch = out[k];
      if (inStr) { if (ch === '\\') k++; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === '[' || ch === '{') depth++;
      else if ((ch === ']' || ch === '}') && --depth === 0) break;
    }
    try {
      const arr = JSON.parse(out.slice(j, k + 1));
      const kept = arr.filter(p => !(p && (p.isPublic === true || p.is_public === 1 || p.is_public === true)));
      out = out.slice(0, j) + JSON.stringify(kept) + out.slice(k + 1);
    } catch (e) { /* leave the page as it is rather than break it */ }
  }
  seedStrip.set(file, { at, html: out });
  return out;
}

/* Patch 180: the universities on the site, one university at a time — its
   on-site rows grouped as UNIS.group always did, then its programme list let
   go — and remembered until the catalogue changes. Grouping every on-site row
   at once was 60,000 rows in memory once the UK and USA were listed. */
const listedMemo = new Map();
function listedUniversities(country) {
  const v = typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0;
  const k = String(country || '');
  const hit = listedMemo.get(k);
  if (hit && hit.v === v) return hit.list;
  if (typeof db.uniSlugs !== 'function') return UNIS.group(db.rowsOnSite(country).map(fromRow));
  const out = [];
  for (const slug of db.uniSlugs({ country: country || undefined, listed: true })) {
    const rows = db.rowsForUniversity(slug).filter(r => !r.search_only && (!country || r.country === country));
    if (!rows.length) continue;
    UNIS.group(rows.map(fromRow)).forEach(u => {
      const n = u.programmes.length;
      const slim = Object.assign({}, u, { programmes: [], listed: u.listed, programmeCount: n });
      delete slim._sites;
      out.push(slim);
    });
  }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (listedMemo.size > 40) listedMemo.clear();
  listedMemo.set(k, { v, list: out });
  return out;
}
/* Which university pages the office took off search — read once per request
   that needs all of them, rather than one content row per university. */
function hiddenUniversitySlugs() {
  const out = new Set();
  try {
    db.contentKeys('university:').forEach(k => {
      try { if (UNIS.cleanExtras(db.content(k)).hidden) out.add(k.slice('university:'.length)); } catch (e) { /* skip */ }
    });
  } catch (e) { /* none */ }
  return out;
}
/* Patch 184 (owner: "15 destination countries"): every destination the
   office keeps, switched on or not — the home page's "15" — not only the
   ones switched on (which read "10 countries"). */
function destinationCount() {
  try { const all = db.countries(true) || []; if (all.length) return all.length; } catch (e) { /* below */ }
  return Object.keys(liveCountries()).length;
}
function liveCountries() {
  const out = {};
  db.countries().forEach(c => {
    let facts = {};
    /* Stored as JSON in one column. A country whose facts are unreadable gets
       an empty set rather than taking the whole catalogue endpoint down with
       it — the finder then shows the destination with no requirements panel,
       which is recoverable; a 500 on /api/catalogue is not. */
    try { facts = JSON.parse(c.facts || '{}') || {}; } catch (e) { facts = {}; }
    out[c.code] = Object.assign({}, facts,
      { code: c.code, name: c.name, flag: c.flag, region: c.region || '' });
  });
  return out;
}
const SITE_URL = CFG.siteUrl || ('http://localhost:' + PORT);
require('./server/emails.js').setSiteUrl(SITE_URL);   /* the logo in every email header */

/* mail.env sits next to the server and is the only file with a password in it.
   Absent, mail is written to data/outbox/ instead of sent — which is what you
   want on a laptop, and what one.com forces anyway since they only accept SMTP
   from sites hosted with them. */
const MAIL_CFG = path.join(ROOT, 'mail.env');
/* The file OR the environment — the environment wins. On a hosted deployment
   there is no file, there is an Environment tab, and that is the right place
   for a password: nothing on disk, nothing in a repository. */
const mail = mailer.open({
  dir: DATA, configFile: MAIL_CFG, siteUrl: SITE_URL, env: process.env,
  /* And whatever an administrator saved on Organisation → Email, read fresh on
     every send so a corrected password works on the next message rather than
     after a redeploy. */
  stored: () => db.content('mail'),
});
/*
 * Patch 283: one WhatsApp / phone number for the whole site. The files carry
 * the official number (+91 70933 14089); if the office types a different one
 * on Home page → Finder & contact, every page and every email is rewritten to
 * it as it goes out — no code change, no redeploy.
 */
const SHIPPED_WA = '917093314089';
function contactDigits() {
  try {
    const c = ((db.content('finder') || {}).contact) || {};
    const d = String(c.whatsapp || c.phone || '').replace(/\D/g, '');
    return d.length >= 10 && d.length <= 15 ? (d.length === 10 ? '91' + d : d) : SHIPPED_WA;
  } catch (e) { return SHIPPED_WA; }
}
function withContact(text) {
  if (typeof text !== 'string' || text.indexOf('70933') < 0) return text;
  const d = contactDigits();
  if (d === SHIPPED_WA) return text;
  const pretty = d.startsWith('91') && d.length === 12 ? '+91 ' + d.slice(2, 7) + ' ' + d.slice(7) : '+' + d;
  return text.split(SHIPPED_WA).join(d)
    .split('+91 70933 14089').join(pretty)
    .split('+91-70933-14089').join(pretty.replace(/ /g, '-'))
    .split('70933 14089').join(pretty.replace(/^\+91 /, ''));
}
{
  const realSend = mail.send.bind(mail);
  mail.send = m => realSend(Object.assign({}, m, { text: withContact(m && m.text), html: withContact(m && m.html), subject: withContact(m && m.subject) }));
}
/* Patch 325: Instagram direct messages — the same file or the environment. */
const instagram = require('./server/instagram.js').open({ config: (() => {
  const cfg = {};
  try { fs.readFileSync(MAIL_CFG, 'utf8').split(/\r?\n/).forEach(l => { const t = l.trim(); const i = t.indexOf('='); if (t && !t.startsWith('#') && i > 0) cfg[t.slice(0, i).trim()] = t.slice(i + 1).trim(); }); } catch (e) { /* no file */ }
  ['INSTAGRAM_TOKEN', 'INSTAGRAM_ACCOUNT_ID', 'INSTAGRAM_APP_SECRET', 'INSTAGRAM_VERIFY_TOKEN', 'INSTAGRAM_GRAPH'].forEach(k => {
    const v = String(process.env[k] == null ? '' : process.env[k]).trim(); if (v) cfg[k] = v;
  });
  return cfg;
})() });
const notify = notifier.open({
  mail,
  config: (() => {
    const cfg = {};
    try {
      fs.readFileSync(MAIL_CFG, 'utf8').split(/\r?\n/).forEach(l => {
        const t = l.trim();
        if (!t || t.startsWith('#')) return;
        const i = t.indexOf('=');
        if (i > 0) cfg[t.slice(0, i).trim()] = t.slice(i + 1).trim();
      });
    } catch (e) {}
    /* The environment wins, as it does for mail: on a host there is no file,
       there is an Environment tab. */
    ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_ID', 'WHATSAPP_TEMPLATE', 'WHATSAPP_LANG',
      'WHATSAPP_VERIFY_TOKEN', 'WHATSAPP_APP_SECRET', 'WHATSAPP_GRAPH'].forEach(k => {
      const v = String(process.env[k] == null ? '' : process.env[k]).trim();
      if (v) cfg[k] = v;
    });
    return cfg;
  })(),
  siteUrl: SITE_URL,
});
const live = new Live();

/* The home page's packages, numbers, FAQ and testimonials. content.json is the
   seed — what the page shipped with; anything edited on the Home page screen
   overrides it from the database, so a rebuild of the marketing pages cannot
   undo a counsellor's price change. */
const content = makeContent({ db, file: path.join(ROOT, 'content.json') });

/* A phone that buzzes when a student writes. The VAPID key pair is generated on
   first run and kept on the disk beside the database — regenerating it drops
   every registered device silently, so it must survive a redeploy. */
const push = require('./server/push.js').open({ db, siteUrl: SITE_URL, log: console });

/* The programme ids index.html was BUILT with. The finder renders those
   before it asks the server, so the server has to name the ones that have
   since been hidden or made search-only — and only those: naming every
   hidden row in the table meant sixteen thousand ids in every finder
   response. Re-read when the file changes. */
let bakedAt = 0;
let bakedList = [];
function bakedIds() {
  try {
    const f = path.join(ROOT, 'index.html');
    const at = fs.statSync(f).mtimeMs;
    if (at !== bakedAt) {
      const html = fs.readFileSync(f, 'utf8');
      const i = html.indexOf('"programs": [');
      let out = [];
      if (i >= 0) {
        let depth = 0, j = i + 12, k = j;
        for (; k < html.length; k++) {
          if (html[k] === '[') depth++;
          else if (html[k] === ']' && --depth === 0) break;
        }
        /* Quoted or not. Ids 90003, 90012 and 90014 were baked as numbers,
           never matched, and so three hidden IU rows stayed in the finder
           (patch 143). */
        out = [...html.slice(j, k + 1).matchAll(/\{"id": (?:"([^"]+)"|(\d+))/g)].map(m => m[1] || m[2]);
      }
      bakedList = out;
      bakedAt = at;
    }
  } catch (e) { /* no page, nothing baked */ }
  return bakedList;
}

const backup = require('./server/backup.js').open({ db, dataDir: DATA, log: console });
const traffic = require('./server/traffic.js').open({ db, log: console });
/* Patch 275: training crawlers, SEO tools and scrapers turned away; search
   and answer bots slowed to a fair rate (server/botgate.js). */
const BOTGATE = require('./server/botgate.js').open({ traffic, config: CFG, log: console });
/* Patch 204: where each lead, account and payment came from (server/marketing.js). */
const marketing = require('./server/marketing.js').open({ db, fx: require('./server/fx.js'), log: console });
/* Patch 267: the marketing team's tags (GA4, GTM, Google Ads, Meta Pixel,
   Clarity), the consent banner, and IndexNow. server/tags.js. */
const MTAGS = require('./server/marktags.js');
const GEOIP = require('./server/geo.js');
/* Patch 208: the guard — on in production (GUARD=off turns it off), off on a
   laptop and in the test suites unless GUARD=on. */
const guard = require('./server/guard.js').open({ db, log: console,
  limits: Object.fromEntries([['guest', 'GUARD_GUEST'], ['member', 'GUARD_MEMBER'], ['paid', 'GUARD_PAID'], ['hourly', 'GUARD_HOURLY']]
    .filter(([, k]) => Number(process.env[k]) > 0).map(([n, k]) => [n, Number(process.env[k])])),
  enabled: process.env.GUARD ? /^(on|1|true|yes)$/i.test(process.env.GUARD) : !!CFG.production });
/* Patch 280: Cloudflare Turnstile on the public forms (server/turnstile.js).
   Off until TURNSTILE_SITEKEY and TURNSTILE_SECRET are both set on Render;
   TURNSTILE=off turns it off again. */
const TURNSTILE = require('./server/turnstile.js').open({ log: console,
  sitekey: process.env.TURNSTILE_SITEKEY, secret: process.env.TURNSTILE_SECRET,
  enabled: !/^(off|0|false|no)$/i.test(String(process.env.TURNSTILE || '')) });
if (TURNSTILE.enabled) console.log('  turnstile: on — sign-up, enquiry, chat, apply and forgot-password ask "are you human"');
/* Patch 221: the lead watch — an alert to every phone the moment a lead
   arrives, and a second one when nobody has called (server/leadwatch.js). */
const leadwatch = require('./server/leadwatch.js').open({ db, live, push, mail,
  emails: require('./server/emails.js'), siteUrl: SITE_URL, log: console });
/* patch 265: the website in nine languages — the page pass (server/i18n.js)
   and the translator that fills its dictionary (server/translate.js). */
const I18N = require('./server/i18n.js');
const TRANSLATOR = require('./server/translate.js').open({ db, siteUrl: SITE_URL, log: console });
/* A student's emails in their language: the subject, the text and the HTML
   go through the same dictionary as the pages, keyed on the account's
   language (set from the pages they read). */
mail.localize = ({ to, subject, text, html }) => {
  let lang = '';
  try { const st = db.studentByEmail(String(to || '').replace(/^.*<|>.*$/g, '')); lang = st && st.role === 'student' ? String(st.lang || '') : ''; } catch (e) { lang = ''; }
  if (!lang || lang === 'en' || !TRANSLATOR.enabledLangs().includes(lang)) return null;
  const lookup = TRANSLATOR.lookupFor(lang);
  const missing = [];
  const out = { subject: I18N.translateString(subject, lookup, missing), text: I18N.translateText(text, lookup, missing) };
  if (html) { const r = I18N.translatePage(String(html), lang, { lookup }); out.html = r.html.replace(/<!--t-->/g, ''); missing.push(...r.missing); }
  if (missing.length) TRANSLATOR.learn(missing, { page: 'email', kind: 'email' });
  return out;
};
/* Patch 351: "Glovels does not email this student" — checked for every
   message, by every sender (server/mail.js). A list of addresses is refused
   whole if any of them is such a student. */
mail.blocked = to => {
  const list = String(to || '').split(',').map(x => x.replace(/^.*<|>.*$/g, '').trim().toLowerCase()).filter(Boolean);
  if (!list.length) return 'no address';
  let past = [];
  try { const v = db.content('noEmailPast'); past = Array.isArray(v) ? v : []; } catch (e) { past = []; }
  for (const a of list) {
    if (/\.invalid$/.test(a)) return 'no address';
    if (past.includes(a)) return 'Glovels does not email this student (an address they used to have)';
    /* If the check itself fails, nothing goes: better a held message than one
       to a student who must not get any. */
    let st = null; try { st = db.studentByEmail(a); } catch (e) { return 'could not check the address'; }
    if (st && Number(st.no_email)) return 'Glovels does not email this student';
  }
  return '';
};
const api = makeApi({ leadwatch, guard, turnstile: TURNSTILE, marketing, db, i18n: I18N, translator: TRANSLATOR, uploadDir: UPLOADS, imageDir: IMAGES_DIR, catalogue: liveCatalogue, countries: liveCountries,
  universityRows, bakedIds,
  mail, notify, instagram, live, push, siteUrl: SITE_URL, config: CFG, content, backup, traffic,
  /* Round 176: the go-live readiness report, for /api/staff/golive. */
  golive: () => require('./server/golive.js').report({ cfg: CFG, siteUrl: SITE_URL, mail, content, db, backup, dataDir: DATA, gaId: () => gaId() }) });

/* First run only: a demo account with a shortlist, documents, applications and
   an order, so there is something to look at before anyone signs up. */
const importedCat = seed.seedCatalogue({ db, catalogue: seedCat, countries: seedCountries });
const seeded = CFG.seedDemo
  /* Patch 180: a few thousand on-site rows are plenty to pick a demo
     shortlist from; every on-site row (60,000 with the UK and USA listed)
     was read on every start just to be ignored once the demo exists. */
  ? seed.run({ db, uploadDir: UPLOADS, catalogue: (typeof db.findCandidates === 'function' ? db.findCandidates({ limit: 4000 }).rows.map(fromRow) : liveCatalogue()), hashPassword, newSalt,
      password: CFG.demoPassword })
  : null;
const adminSeed = seed.seedAdmin({ db, admin: CFG.admin, hashPassword, newSalt,
  reset: CFG.admin.reset });
/* The blog posts already on the site, brought in as drafts to finish. Not
   behind seedDemo: these are real pages with real titles, not demo data. */
const importedPosts = seed.seedPosts({ db, root: ROOT });
seed.bumpBrowseCaps({ db });
/* Services shipped since this database was seeded. Added hidden — the office
   turns each on when there is somebody briefed to sell it. */
const newServices = seed.addMissingServices({ db, content: content.shipped() });
/* Destinations shipped since the database was seeded — the eight that came with
   their own pages. Their pages exist either way; this puts them on the
   Destinations tab so programmes can be filed under them. */
const newCountries = seed.addMissingCountries({ db, countries: seedCountries });
/* The ₹99, ₹999 and ₹4,999 tiers on a deployment seeded before they existed.
   Visible immediately — a hidden ₹99 card is the same as no ₹99 card. */
const newTiers = seed.addEntryTiers({ db, content: content.shipped() });
/* ₹99 and ₹999 shipped as packages one deploy ago and belong in Services — the
   packages section is headed "Public University Admission" and those two
   deliver private ones. Runs before addMissingServices so they arrive visible
   rather than as hidden new arrivals. */
const movedTiers = seed.moveEntryTiersToServices({ db, content: content.shipped() });
/* And the sentence that said the cheapest way to a public university name was
   ₹9,999. It is ₹4,999 — only rewritten where nobody has edited that answer. */
seed.fixCheapestPackagePrice({ db });
seed.messagesSayWhoSentThem({ db });
/* Round 178: the automatic notices leave the conversation for the Activity
   timeline (BUG-094), and every earlier application gets the start of a
   history (BUG-092). Once each. */
seed.noticesOutOfTheChat({ db });
seed.applicationsKeepHistory({ db });
seed.renameEntryOffers({ db });
/* The ones priced "on request" go straight on: there is no price to get wrong
   and the only button on them starts a conversation, which is the point. */
/* Every package that names public universities now hands them over. Somebody
   who paid ₹74,999 before this ran signed in to an empty shortlist. */
const deliveringPkgs = seed.packagesDeliverWhatTheyUnlock({ db });
/* And the fourth success story that showed visitors the code that draws
   success stories, plus its twin in the FAQ. */
const phantomCards = seed.removeTheCardsThatWereSourceCode({ db });
/* And the question each studio chip asks, which did not exist when this
   deployment's writing block was seeded. */
const chipAsks = seed.chipsAskWhatItWas({ db, content: content.shipped() });
/* And the invented headline numbers and success stories, on a deployment
   seeded before the real ones went into content.json. */
const placeholders = seed.placeholdersOut({ db, content: content.shipped() });
/* Round 178: no catalogue-size counts in the home page's numbers. */
seed.catalogueCountsOut({ db, content: content.shipped() });
const openedServices = seed.openOnRequestServices({ db });
/* Round 169: three services move from Most Booked to a More Services tab. */
seed.moreServicesTab({ db });
/* Round 15 Oct (4): …and back into Most Booked as well, once. */
seed.mostBookedAgain({ db });
/* Round 178 (owner, 30 Oct): "affiliated universities", never "partner universities". */
seed.affiliatedWording({ db });
/* What applying to each university costs the student through us. Read off
   public-versus-private for the rows already on the shelf — we are partnered
   with the private places, so those are free to apply to, and the public names
   are what a package buys — and correctable from the catalogue sheet after. */
const feeModels = seed.everyRowSaysWhatItCosts({ db });
/* The first pass ran with that sentence backwards, so every row it touched is
   put the right way up here. Only rows still holding what it wrote. */
const feeFixed = seed.feeModelIsFreeToApply({ db });
/* Two study tabs — Germany, and the other six destinations, which have a
   ladder of their own because the German packages are all about public
   universities that only Germany has. */
const destPkgs = seed.packagesBelongToADestination({ db });
/* Bodies for the six posts that shipped as empty drafts. Never overwrites one
   somebody has started, and leaves them as drafts to read before publishing. */
const filledPosts = seed.fillEmptyPosts({ db, root: ROOT });
/* Round 172: links to nowhere — [M.Sc](http://M.Sc), a Wix auto-link — taken
   out of every stored post, once. The renderer refuses them regardless. */
seed.repairBlogLinks({ db });
/* 27 Oct: baked German rows that duplicate an office-sheet row are retired
   once, with students' records moved to the sheet row. */
seed.retireSeedDuplicates({ db });

/*
 * One email a morning, to the people who can do something about it.
 *
 * The bell in the operations site tells somebody who is already looking. This
 * is for the deadline that arrives on a day nobody opens the screen, which is
 * the day it matters. With no SMTP configured the mailer writes .eml files to
 * data/outbox, so this works from today and starts arriving in inboxes the day
 * the mail details are filled in.
 */
const digest = require('./server/digest.js');
digest.start({
  db, mail, siteUrl: SITE_URL,
  hour: process.env.DIGEST_HOUR_IST ? Number(process.env.DIGEST_HOUR_IST) : 9,
  shell: require('./server/emails.js').shell,
});

/*
 * And the one that watches the dates the office agreed to.
 *
 * Every ten minutes it brings each student's task list into step with what
 * they bought and where they have applied; once a morning it tells the
 * counsellor who is behind, and the office, in the same message. Separate from
 * the digest above because the digest is "here is your day" and this is "this
 * one is late" — and because an office that mutes one should not lose the
 * other.
 */
/* Round 175 (item 5): files on students' records that fail today's type and
   size checks — uploaded before the checks existed — are marked 'bad' at
   startup and every ten minutes, so no screen can call them verified.
   Nothing is deleted (server/filecheck.js). */
const FILECHECK = require('./server/filecheck.js');
const docSweep = () => { try { FILECHECK.sweep(db, UPLOADS, line => console.log(line)); } catch (e) { console.error('  [docs] sweep failed:', e && e.message); } };
docSweep();
const docSweepTimer = setInterval(docSweep, 10 * 60 * 1000);
if (docSweepTimer.unref) docSweepTimer.unref();

leadwatch.start();

const sla = require('./server/sla.js');
sla.start({
  db, mail, notify, live, push, emails: require('./server/emails.js'),
  siteUrl: SITE_URL,
  hour: process.env.SLA_HOUR_IST ? Number(process.env.SLA_HOUR_IST) : 10,
});

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.pdf': 'application/pdf', '.xml': 'application/xml; charset=utf-8',
  /* Served with the right type or the browser ignores it, and "Add to Home
     Screen" quietly falls back to a bookmark with a screenshot for an icon. */
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/*
 * What a page may load and do, said to the browser.
 *
 * Honest about its strength: the portal pages carry their scripts inline, so
 * script-src must allow inline script, and that is the one thing a content
 * policy most wants to forbid. What it does still close off is worth having —
 * no plugins, no <base> hijack, no framing by another site, nothing at all
 * over plain HTTP, and the Razorpay checkout as the only frame. A page that
 * needs a new outside origin adds it here, on purpose, rather than the whole
 * internet being allowed by default.
 */
const CSP = [
  "default-src 'self'",
  /* Patch 267: the marketing tags — Google (gtag, Tag Manager, Ads),
     Meta's pixel and Clarity. Each is loaded only when its ID is set. */
  "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com https://*.razorpay.com https://www.googletagmanager.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://connect.facebook.net https://www.clarity.ms https://*.clarity.ms",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://challenges.cloudflare.com https://*.razorpay.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://*.google.com https://*.doubleclick.net https://www.facebook.com https://*.clarity.ms",
  /* Razorpay's checkout, the office on Google Maps in the footer, Tag
     Manager's noscript frame and Google Ads' conversion frame. */
  /* Patch 347: 'self' — the student file's preview pane shows a PDF from
     our own protected address. */
  "frame-src 'self' https://challenges.cloudflare.com https://*.razorpay.com https://www.google.com https://maps.google.com https://www.googletagmanager.com https://td.doubleclick.net https://*.doubleclick.net",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'",
  "form-action 'self' https://*.razorpay.com",
].join('; ');

/* The browser features a page may use. None of these pages ask for a
   camera, a microphone or the visitor's location; a script that arrived by
   some other route should not be able to either. */
/* Patch 331: geolocation=(self) — the site's own pages may ask (counsellors'
   check-in reads the location once, with the browser's own prompt); no
   embedded page from anywhere else can. */
const PERMISSIONS = 'camera=(), microphone=(), geolocation=(self), payment=(self "https://api.razorpay.com" "https://checkout.razorpay.com")';

/* A public page served is a visit, counted (server/traffic.js). The portal,
   the API and the page scripts are not visits. */
const PUBLIC_VISIT = req => {
  if (!req || req.method !== 'GET') return false;
  const p = String(req.url || '').split('?')[0];
  if (p.startsWith('/js/') || p.startsWith('/api/')) return false;
  const first = p.split('/')[1] || '';
  return !PORTAL_PAGES.has(first) && first !== 'acceptance' && first !== 'app';
};

/* Patch 208: every page carries a short-lived signed token, and a few lines
   that send it with the site's own searches and forms — and, when a guest
   has used their free searches, ask them to sign in. */
const GUARD_JS = `(function(){if(window.__glvT)return;var m=document.querySelector('meta[name="glv-t"]');var t=m&&m.content;if(!t)return;window.__glvT=t;
var own=function(u){try{var x=new URL(u,location.href);return x.origin===location.origin&&/^\\/(api\\/|send\\.php)/.test(x.pathname);}catch(e){return false;}};
var shown=0;function wall(j){if(shown)return;shown=1;var here=location.pathname+location.search+'#finder';var pk=!!j.packageRequired;var d=document.createElement('div');
d.setAttribute('role','dialog');d.setAttribute('aria-modal','true');d.style.cssText='position:fixed;inset:0;background:rgba(11,31,58,.55);display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px';
d.innerHTML='<div style="background:#fff;border-radius:18px;max-width:420px;width:100%;padding:26px;font-family:system-ui,sans-serif;color:#0b1f3a;box-shadow:0 30px 80px rgba(0,0,0,.3)"><div style="font:800 20px/1.25 system-ui;margin-bottom:8px">'+(pk?'Keep searching today':'Keep searching for free')+'</div><p style="margin:0 0 18px;color:#4a5b70;font-size:14.5px;line-height:1.55">'+String(j.error||'').replace(/[<>&]/g,'')+'</p>'+(pk?'<a href="services.html?buy='+encodeURIComponent(j.service||'first-three')+'" style="display:block;text-align:center;background:linear-gradient(160deg,#d4ad55,#b8913a);color:#0b1f3a;font-weight:800;border-radius:12px;padding:13px;text-decoration:none;margin-bottom:8px">Get it for ₹99</a>':'<a href="login.html?signup=1&next='+encodeURIComponent(here)+'" style="display:block;text-align:center;background:linear-gradient(160deg,#d4ad55,#b8913a);color:#0b1f3a;font-weight:800;border-radius:12px;padding:13px;text-decoration:none;margin-bottom:8px">Create a free account</a><a href="login.html?next='+encodeURIComponent(here)+'" style="display:block;text-align:center;border:1px solid #d8dde4;color:#0b1f3a;font-weight:800;border-radius:12px;padding:12px;text-decoration:none">I have an account — sign in</a>')+'<button type="button" style="display:block;margin:12px auto 0;background:none;border:0;color:#6b7a8c;cursor:pointer;font-size:13px">Not now</button></div>';
d.querySelector('button').onclick=function(){d.remove();shown=0;};document.body.appendChild(d);if(window.glvTrack)try{glvTrack('search_wall',{label:'login asked'})}catch(e){}}
var F=window.fetch;if(F){window.fetch=function(u,o){var url=typeof u==='string'?u:(u&&u.url)||'';if(own(url)){o=Object.assign({},o||{});var h=new Headers(o.headers||(typeof u!=='string'&&u.headers)||{});h.set('X-Glv-T',t);o.headers=h;}
return F.call(this,u,o).then(function(r){if((r.status===401||r.status===402)&&own(url)){r.clone().json().then(function(j){if(j&&(j.loginRequired||j.packageRequired))wall(j);}).catch(function(){});}return r;});};}
var X=XMLHttpRequest.prototype,O=X.open,S=X.send;X.open=function(mt,u){this.__glvOwn=own(u);return O.apply(this,arguments);};X.send=function(){if(this.__glvOwn)try{this.setRequestHeader('X-Glv-T',t);}catch(e){}return S.apply(this,arguments);};})();`;
/* Patch 208: copying friction on the lists of programmes — no selecting,
   no copy, no right-click save. It stops casual copying, not a determined
   one; the server-side allowance is what stops that. */
const NOCOPY = '<style data-nocopy>#results,#rows,#flist,.uni-progs,.prog-list,.uni-list{-webkit-user-select:none;user-select:none}</style>'
  + '<script data-nocopy>(function(){var sel="#results,#rows,#flist,.uni-progs,.prog-list,.uni-list";'
  + '["copy","cut","contextmenu","dragstart"].forEach(function(ev){document.addEventListener(ev,function(e){var t=e.target;'
  + 'if(t&&t.closest&&t.closest(sel)&&!t.closest("input,textarea,select")){e.preventDefault();}},true);});})();</script>';
function withTurnstile(html) {
  if (!TURNSTILE.enabled || html.indexOf('name="glv-ts"') >= 0) return html;
  const m = /<head[^>]*>/i.exec(html);
  if (!m) return html;
  const at = m.index + m[0].length;
  return html.slice(0, at) + TURNSTILE.meta() + '<script data-glvts>' + require('./server/turnstile.js').CLIENT_JS + '</script>' + html.slice(at);
}
function withGuard(html) {
  html = withTurnstile(html);
  if (!guard.enabled || html.indexOf('name="glv-t"') >= 0) return html;
  if (html.indexOf('data-nocopy') < 0 && /id="(results|rows|flist)"|class="(uni-progs|prog-list|uni-list)"/.test(html)) html = html.replace('</head>', NOCOPY + '</head>');
  const m = /<head[^>]*>/i.exec(html);
  if (!m) return html;
  const at = m.index + m[0].length;
  return html.slice(0, at) + '<meta name="glv-t" content="' + guard.pageToken() + '"><script data-glvt>' + GUARD_JS + '</script>' + html.slice(at);
}

/* Patch 219: the website chat box is on (owner, 1 Nov). SITE_CHAT=off puts
   the visitor's button away again without touching a page. */
const SITE_CHAT_OFF = String(process.env.SITE_CHAT || '').toLowerCase() === 'off';
/*
 * Patch 265: a finished page, in the language the address asked for.
 *
 * English pages get the hreflang links that tell Google where the other
 * languages are (public, indexable pages only). Every other language gets
 * the dictionary pass (server/i18n.js), the units the dictionary lacks are
 * queued for the translator, the page's units are recorded for the script
 * in the browser, and the head and links are finished under the prefix.
 */
function localize(html, req, pathname, isPublic) {
  const lang = (req && req.__lang) || 'en';
  const langs = TRANSLATOR.enabledLangs();
  const indexable = isPublic && CFG.allowIndexing && /<meta name="robots" content="index/i.test(html);
  if (lang === 'en') {
    if (langs.length < 2 || !indexable) return { html };
    return { html: I18N.finishPage(html, 'en', { pathname, siteUrl: CFG.siteUrl, indexable, langs }) };
  }
  const page = I18N.pageKeyOf(pathname);
  const r = I18N.translatePage(html, lang, { lookup: TRANSLATOR.lookupFor(lang), skip: req.__i18nSkip || [] });
  if (r.missing.length) { try { TRANSLATOR.learn(r.missing, { page, instance: pathname, kind: 'html' }); } catch (e) { /* the page still serves */ } }
  try { TRANSLATOR.pageUnits(page, r.seen); } catch (e) { /* likewise */ }
  /* Patch 270: a preview of a language not live yet — never indexed, never
     remembered as the reader's choice, links only to the live languages. */
  if (req.__i18nPreview) {
    const prev = I18N.finishPage(r.html, lang, { pathname, siteUrl: CFG.siteUrl, indexable: false, langs: langs.concat(lang), pageKey: page, dict: TRANSLATOR.pageDict(lang, page) });
    return { html: prev, extra: { 'Content-Language': lang, 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store' } };
  }
  const out = I18N.finishPage(r.html, lang, { pathname, siteUrl: CFG.siteUrl, indexable, langs, pageKey: page, dict: TRANSLATOR.pageDict(lang, page) });
  return { html: out, extra: { 'Content-Language': lang, 'Set-Cookie': 'glv_lang=' + lang + '; Path=/; Max-Age=31536000; SameSite=Lax' } };
}

/* Two Set-Cookie headers are two headers, not one overwriting the other. */
function mergeExtra(extra, more) {
  const out = Object.assign({}, extra || {});
  Object.keys(more || {}).forEach(k => {
    if (k === 'Set-Cookie' && out[k]) out[k] = [].concat(out[k], more[k]);
    else out[k] = more[k];
  });
  return out;
}

/*
 * Patch 283 (team checklist, item 12): links in written content look like
 * links — underlined, in a blue with 7:1 contrast on white, with hover,
 * focus, visited and active states — on every page that has article text
 * (class "prose": posts, the blog, the written pages). Buttons, tag chips and
 * post cards keep their own look.
 */
const LINK_CSS = '<style id="glv-links">'
  + '.prose a:not(.btn):not(.tagchip):not(.postcard):not([class*="btn"]){color:#1a4fb4;text-decoration:underline;'
  + 'text-decoration-thickness:1px;text-underline-offset:3px;text-decoration-skip-ink:auto}'
  + '.prose a:not(.btn):not(.tagchip):not(.postcard):not([class*="btn"]):visited{color:#5a3d9a}'
  + '.prose a:not(.btn):not(.tagchip):not(.postcard):not([class*="btn"]):hover{color:#0b3a8a;text-decoration-thickness:2px}'
  + '.prose a:not(.btn):not(.tagchip):not(.postcard):not([class*="btn"]):active{color:#08306f}'
  + '.prose a:focus-visible,.tagchip:focus-visible,.postcard:focus-visible{outline:2px solid #1a4fb4;outline-offset:2px;border-radius:3px}'
  + '</style>';
/* 13 Dec (owner, on an iPhone): Safari zooms the whole page in when a field
   with text under 16px is tapped, and leaves it zoomed — the page and any
   window on it then show cut off on the right. Every form on the site was
   13–14.5px. On phones and touch screens every field is 16px, on every page,
   public, portal and staff (tests/phonewindowstest.js checks it). */
const TAP_ZOOM_CSS = '<style id="glv-tapzoom">@media (max-width:900px),(pointer:coarse){input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=submit]):not([type=button]),select,textarea{font-size:16px!important}}'
  /* The smallest phones: the header's logo, button and menu fit (see MOBILE_CSS; here too for pages without the kit). */
  + '@media (max-width:360px){header.site .nav{gap:8px !important}header.site .logo-img{width:82px !important;height:auto !important}header.site .nav-cta{gap:6px !important}'
  + 'header.site .nav-cta .btn{padding:9px 10px !important;font-size:12px !important}header.site .nav-cta .btn-green{font-size:0 !important}header.site .nav-cta .btn-green::after{content:"Free counselling";font-size:12px}}</style>';
function send(res, code, body, type, extra) {
  if (typeof body === 'string' && /^text\/html/.test(String(type || ''))) body = withContact(body);
  if (typeof body === 'string' && /^text\/html/.test(String(type || '')) && body.indexOf('id="glv-tapzoom"') < 0 && body.indexOf('</head>') >= 0) body = body.replace('</head>', TAP_ZOOM_CSS + '</head>');
  /* Patch 283 (item 1): the home page is "/", never /index.html — every logo
     and "home" link, desktop and mobile, whatever page it is on. */
  if (typeof body === 'string' && /^text\/html/.test(String(type || '')) && body.indexOf('index.html') >= 0) body = body.replace(/href="(?:\.\.\/|\/)?index\.html(#[A-Za-z0-9_-]*)?"/g, (m, h) => 'href="/' + (h || '') + '"');
  if (typeof body === 'string' && /^text\/html/.test(String(type || '')) && body.indexOf('prose') >= 0 && body.indexOf('id="glv-links"') < 0) body = body.replace('</head>', LINK_CSS + '</head>');
  if (code === 200 && typeof body === 'string' && /^text\/html/.test(String(type || ''))) body = withGuard(body);
  if (SITE_CHAT_OFF && code === 200 && typeof body === 'string' && /^text\/html/.test(String(type || ''))) body = body.replace('</head>', '<script>window.__glvSiteChat=false</script></head>');
  if (code === 200 && /^text\/html/.test(String(type || '')) && PUBLIC_VISIT(res.req)) {
    const u = url.parse(res.req.url, true);
    /* Round 176: the office's own visits are not traffic. A request carrying
       a staff session (counsellor, admin, editor, partner) is skipped;
       traffic.js skips the QA user agents on its own. */
    let staffHere = false;
    if (res.req.headers.cookie) {
      try { const w = whoIsIt(res.req); staffHere = !!(w && w.role && w.role !== 'student'); } catch (e) { staffHere = false; }
    }
    if (!staffHere) {
      const row = traffic.record(res.req, u.pathname === '/index' ? '/' : u.pathname, u.query);
      /* Patch 204: the visitor's first touch, for crediting a later lead. */
      try { const ck = marketing.cookieFor(res.req, row); if (ck) extra = Object.assign({}, extra || {}, { 'Set-Cookie': ck }); } catch (e) {}
    }
    /* Round 15 Oct (6): the inside-page banner, redrawn once here (server/hero.js). */
    if (typeof body === 'string') body = withMobileKit(globalFooter(withPublicChrome(withAnalytics(withSocials(HERO.upgrade(body, u.pathname), u.pathname), res.req))), u.pathname);
    if (typeof body === 'string') { const l = localize(body, res.req, u.pathname, true); body = l.html; if (l.extra) extra = mergeExtra(extra, l.extra); }
  } else if (code === 200 && typeof body === 'string' && /^text\/html/.test(String(type || '')) && res.req && res.req.method === 'GET') {
    /* Patch 195: a student's portal page — money in their currency too. */
    const pth = String(res.req.url || '').split('?')[0];
    if (STUDENT_PAGES.test(pth)) { body = withMobileKit(body, pth); const l = localize(body, res.req, pth, false); body = l.html; if (l.extra) extra = mergeExtra(extra, l.extra); }
    else if (/^\/(login|acceptance)(\/|$|\.)/.test(pth)) { const l = localize(body, res.req, pth, false); body = l.html; if (l.extra) extra = mergeExtra(extra, l.extra); }
    else body = staffGuard(body, pth);
  }
  /* Patch 276: any page that uploads files makes photos smaller first
     (assets/shrink.js) — student, partner and office screens alike. */
  if (typeof body === 'string' && /^text\/html/.test(String(type || '')) && body.indexOf('new FormData') >= 0 && body.indexOf('/js/shrink.js') < 0) {
    const at = body.lastIndexOf('</body>');
    if (at >= 0) body = body.slice(0, at) + '<script src="/js/shrink.js?v=276" defer></script>\n' + body.slice(at);
  }
  /* patch 265: a redirect under /zh/ stays under /zh/. */
  if (res.req && res.req.__lang && extra && extra.Location && typeof extra.Location === 'string' && extra.Location.charAt(0) === '/') {
    extra = Object.assign({}, extra, { Location: I18N.prefixHref(res.req.__lang, extra.Location) });
  }
  const headers = {
    'Content-Type': type || 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    'Permissions-Policy': PERMISSIONS,
    /* Pages and API answers are never cached — a hidden programme has to be
       gone on the next click. Pictures, icons and fonts are fetched once a
       day: they change rarely, and re-downloading the logo on every page of
       a visit is what a slow site is made of. */
    'Cache-Control': /^(image\/|font\/|application\/manifest)/.test(String(type || ''))
      ? 'public, max-age=86400' : 'no-store',
  };
  /* Patch 275: no search engine keeps a cached copy of a page — the owner's
     "do not allow unnecessary data cache". Pages stay no-store here too. */
  if (/^text\/html/.test(String(type || '')) && !(extra && extra['X-Robots-Tag'])) headers['X-Robots-Tag'] = 'noarchive';
  /* Only on HTTPS. Sending HSTS over plain HTTP does nothing, and sending it
     from a laptop would pin localhost to HTTPS in the developer's browser. */
  if (CFG.production) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
    headers['Content-Security-Policy'] = CSP + '; upgrade-insecure-requests';
  } else if (/^text\/html/.test(String(type || ''))) {
    headers['Content-Security-Policy'] = CSP;
  }
  /* Squeezed for the browser that asked (server/squeeze.js). A HEAD gets the
     headers and no body. */
  const out = SQUEEZE.squeeze(res.req, body, headers['Content-Type'], Object.assign(headers, extra || {}));
  res.writeHead(code, out.headers);
  res.end(res.req && res.req.method === 'HEAD' ? undefined : out.body);
}

function notFound(res) {
  const p = path.join(ROOT, '404.html');
  /* Round 169 (WEB-09): every link absolute. The page is served at whatever
     address missed — /post/old-article, /university/x/y — and a relative
     "about-us.html" there resolved to /post/about-us.html: another 404. */
  if (fs.existsSync(p)) {
    const html = withPublicChrome(HERO.upgrade(fs.readFileSync(p, 'utf8'), '/404')
      .replace(/(href|src)="(?![/#]|[a-z]+:)([^"]*)"/gi, (m, a, v) => a + '="/' + (v === 'index.html' ? '' : v) + '"')
      .replace(/href="\/index\.html#/g, 'href="/#'));
    return send(res, 404, html, TYPES['.html']);
  }
  send(res, 404, 'Not found');
}

/** Refuse anything that climbs out of the site folder. */
function resolveSafe(pathname) {
  /* Decoded already by the caller (and refused there if it could not be);
     a second decodeURIComponent on a name that legitimately contains "%"
     would throw, so this takes the string as it stands. */
  const clean = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(ROOT, clean);
  return full.startsWith(ROOT + path.sep) || full === ROOT ? full : null;
}

/*
 * robots.txt and sitemap.xml, generated rather than shipped.
 *
 * The file on disk said "Disallow: /" — correct for a preview build, and a
 * quiet disaster on a live marketing site: the blog posts, the country pages
 * and every SEO title the office can edit would never be read by a search
 * engine at all. Generating it means the answer follows the setting instead of
 * whatever was last committed. See allowIndexing in server/config.js.
 */
function robotsTxt() {
  if (!CFG.allowIndexing) {
    return '# Not the live address yet — nothing here is for indexing.\n'
         + 'User-agent: *\nDisallow: /\n';
  }
  /* Round 178 (A): the search and AI crawlers named one by one, in the same
     group as everybody else — a group of its own would replace the rules
     below for that crawler, not add to them (RFC 9309 §2.2.1), and the
     portal would open up to it. One group, every crawler welcome to the
     public pages, none to the portal. */
  return [
    '# The public pages are for reading. The portal and the API are not.',
    '# Search engines and AI assistants are welcome to the public pages.',
    /* Patch 275: the crawlers that copy the web for model training or SEO
       data get nothing — a group of their own, "Disallow: /". The server
       turns them away too (server/botgate.js) for the ones that do not read
       this file. Search engines and the assistants that fetch a page for a
       person stay welcome. */
    '# Crawlers that copy the site for training data or SEO databases: nothing here is for them.',
    ...require('./server/botgate.js').BLOCK_AGENTS.map(a => 'User-agent: ' + a),
    'Disallow: /',
    '',
    'User-agent: *',
    'User-agent: Googlebot',
    'User-agent: Bingbot',
    'User-agent: OAI-SearchBot',
    'User-agent: ChatGPT-User',
    'User-agent: Claude-SearchBot',
    'User-agent: Claude-User',
    'User-agent: PerplexityBot',
    'User-agent: Perplexity-User',
    'User-agent: Applebot',
    'User-agent: DuckDuckBot',
    'Disallow: /api/',
    /* Patch 275: every filter combination of the finder is a new address. */
    'Disallow: /find-university?',
    'Disallow: /*/find-university?',
    'Disallow: /dashboard',
    'Disallow: /profile',
    'Disallow: /documents',
    'Disallow: /messages',
    'Disallow: /applications',
    'Disallow: /services',
    'Disallow: /universities',
    'Disallow: /scholarships',
    /* Round 178: "/visa" alone is a PREFIX and blocked /visa-processing, a
       public service page. The student's visa screen only, then. */
    'Disallow: /visa$',
    'Disallow: /visa.html',
    'Disallow: /visa?',
    'Disallow: /admin',
    'Disallow: /counsellor',
    'Disallow: /ops',
    'Disallow: /marketing',
    'Disallow: /chat',
    'Disallow: /home',
    'Disallow: /catalogue',
    'Disallow: /blog-admin',
    'Disallow: /leads',
    'Disallow: /leads-command',
    'Disallow: /languages',
    'Disallow: /finance',
    'Disallow: /letters',
    'Disallow: /acceptance/',
    'Disallow: /login',
    'Disallow: /app/',
    'Allow: /',
    '',
    'Sitemap: ' + (CFG.siteUrl || '') + '/sitemap.xml',
    '',
  ].join('\n');
}

/*
 * Round 178 (A): /llms.txt — who Glovels is, in plain text, for the AI
 * assistants that read a site the way a person skims it (llmstxt.org). The
 * contact lines come from the same place as the footer (Finder & contact),
 * the destinations from the country pages that exist, and every link is on
 * the canonical address. No catalogue counts: the owner's rule.
 */
function llmsTxt() {
  const base = SITE_URL;
  let contact = {};
  try { contact = ((content.get('finder') || {}).contact) || {}; } catch (e) { contact = {}; }
  const phone = prettyPhone(contact.phone || '+917093314089');
  const email = String(contact.email || 'info@glovels.com');
  const dest = [];
  try {
    fs.readdirSync(ROOT).filter(f => /^study-in-[a-z0-9-]+\.html$/.test(f)).sort().forEach(f => {
      const m = /<h1>([^<]{3,60})<\/h1>/.exec(fs.readFileSync(path.join(ROOT, f), 'utf8'));
      dest.push([m ? m[1].trim() : f.slice(0, -5), '/' + f.slice(0, -5)]);
    });
    addedDestinations().forEach(c => dest.push(['Study in ' + c.name, '/study-in-' + studySlugOf(c)]));
  } catch (e) { /* the list without them */ }
  const ln = (name, p, note) => '- [' + name + '](' + base + p + ')' + (note ? ': ' + note : '');
  return [
    '# Glovels',
    '',
    '> Glovels (Glovels Consultants Private Limited) is a study-abroad and work-abroad consultancy in Hyderabad, India,'
      + ' with people in Germany. It matches Indian students to public universities abroad — mainly in Germany, where'
      + ' public universities charge no tuition — and to private universities, then runs the applications, the funding'
      + ' and the visa from one online account. Every service is priced on the site.',
    '',
    'Office: Metro Pillar C1734, Plot No 60, H No 1-102, 1st Floor, behind Big C Mobiles, Madhapur, Hyderabad, Telangana 500081, India.',
    'Phone and WhatsApp: ' + phone + '. Email: ' + email + '. Hours: Monday to Saturday, 9:30–19:30 IST.',
    '',
    '## Start here',
    ln('Home', '/', 'what Glovels does, the packages and how to start'),
    ln('Find a university', '/find-university', 'search programmes by country, level, field, budget and entry requirements'),
    ln('Universities', '/university', 'one page per university'),
    ln('Success stories', '/success-stories', 'admissions and visas our students received'),
    ln('Blog', '/blog', 'guides on public universities, blocked accounts, CGPA cut-offs and deadlines'),
    ln('About Glovels', '/about-us'),
    ln('Contact', '/contact-us', 'free first counselling session, reply within one working day'),
    '',
    '## Study abroad — country guides',
    ...dest.map(([n, p]) => ln(n, p)),
    '',
    /* Round 178 (Part D): the Germany master's guides that have a list today. */
    ...(() => { let g = []; try { g = GUIDES.llmsLines(); } catch (e) { g = []; }
      return g.length ? ['## Guides — master\'s in Germany', ln("Germany master's guides", '/germany-masters-guides', 'every guide below, built from the live catalogue'), ...g, ''] : []; })(),
    '## Services',
    ln('Visa processing', '/visa-processing', 'student visas, German work visas, Canada and Australia PR'),
    ln('Germany Opportunity Card', '/work-opportunity-card', 'the points-based job-seeker route to Germany'),
    ln('Nursing jobs in Germany', '/work-nursing-germany'),
    ln('Pharma jobs in Germany', '/work-pharma-germany'),
    ln('Medical PG in Germany', '/work-medical-pg-germany'),
    ln('Canada PR', '/migrate-canada-pr'),
    ln('Australia PR', '/migrate-australia-pr'),
    ln('German classes (A1–B2)', '/language-german'),
    ln('French classes', '/language-french'),
    ln('IELTS, TOEFL and PTE preparation', '/test-ielts-toefl-pte'),
    ln('GRE, GMAT and SAT preparation', '/test-gre-gmat-sat'),
    ln('Glossary', '/glossary', 'APS, blocked account, uni-assist, VPD and other terms'),
    '',
    '## Policies',
    ln('Terms of use', '/terms'),
    ln('Privacy policy', '/privacy'),
    ln('Refund and cancellation', '/refunds'),
    '',
  ].join('\n');
}

/**
 * Digital Asset Links, from what the office has saved.
 *
 * `android_app` + the package name + the SHA-256 of the certificate Google
 * signs the app with. More than one fingerprint is normal and not a mistake:
 * Play App Signing gives you an upload certificate and an app signing
 * certificate, and during testing a build signed with either has to verify.
 */
function assetLinks() {
  let cfg = null;
  try { cfg = db.content('androidApp'); } catch (e) { cfg = null; }
  const pkg = (cfg && cfg.package) || '';
  const prints = (cfg && Array.isArray(cfg.fingerprints) ? cfg.fingerprints : [])
    .filter(Boolean);
  if (!pkg || !prints.length) return [];
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: pkg,
      sha256_cert_fingerprints: prints,
    },
  }];
}

/* Patch 186: which addresses open in the iPhone app. Everything except the
   office screens and the files; with no app configured, an empty list, which
   is valid and claims nothing. */
function appleSiteAssociation() {
  let cfg = null;
  try { cfg = db.content('iosApp'); } catch (e) { cfg = null; }
  const id = cfg && cfg.teamId && cfg.bundleId ? cfg.teamId + '.' + cfg.bundleId : '';
  return {
    applinks: {
      details: id ? [{
        appIDs: [id],
        components: [
          { '/': '/admin*', exclude: true }, { '/': '/counsellor*', exclude: true },
          { '/': '/ops*', exclude: true },
          { '/': '/marketing*', exclude: true },
          { '/': '/api/*', exclude: true }, { '/': '/images/*', exclude: true },
          { '/': '/*' },
        ],
      }] : [],
    },
    webcredentials: { apps: id ? [id] : [] },
  };
}

/* The public pages only: everything behind a sign-in is left out, and so is
   404.html, which exists to be reached by accident. */
/* 'services' is the student's Services screen (it sends a visitor to sign
   in) — it was missing from this list, so the sitemap offered Google a page
   that answers with the sign-in form, and robots.txt let it in. */
const PORTAL_PAGES = new Set(['dashboard', 'profile', 'documents', 'messages', 'services',
  'applications', 'universities', 'scholarships', 'visa', 'admin', 'counsellor',
  'chat', 'home', 'catalogue', 'blog-admin', 'leads', 'partner', 'login', '404', 'ops', 'marketing',
  'leads-command', 'languages', 'finance', 'letters']);

/*
 * Round 178 (A): the day a page's WORDS last changed, for <lastmod>.
 *
 * A file's mtime is the deploy, not the content — every push to Render
 * re-checks-out every file and would tell Google all fifty pages changed
 * today. Instead the visible text of the page (scripts, styles and tags
 * stripped) is hashed, and the day that hash was first seen is remembered in
 * the database (content key "pageDates"). A redeploy of the same words keeps
 * the date; an edited paragraph moves it.
 */
const PAGE_DATES = new Map();        // rel -> { mtimeMs, date }
function pageContentDate(rel, file) {
  let st;
  try { st = fs.statSync(file); } catch (e) { return ''; }
  const hit = PAGE_DATES.get(rel);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.date;
  let text = '';
  try {
    const html = fs.readFileSync(file, 'utf8');
    const b = html.indexOf('<body');
    text = (b >= 0 ? html.slice(b) : html)
      .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  } catch (e) { return ''; }
  const h = require('crypto').createHash('sha1').update(text).digest('hex').slice(0, 16);
  let all = {};
  try { all = Object.assign({}, db.content('pageDates') || {}); } catch (e) { all = {}; }
  const was = all[rel];
  let date = was && was.h === h ? was.at : '';
  if (!date) {
    /* First sight of this text: the older of the file's own date and today. */
    const t = Math.min(st.mtimeMs, Date.now());
    date = new Date(t).toISOString().slice(0, 10);
    all[rel] = { h, at: date };
    try { db.setContent('pageDates', all, 'system'); } catch (e) { /* read-only: no date kept */ }
  }
  PAGE_DATES.set(rel, { mtimeMs: st.mtimeMs, date });
  return date;
}

/* Patch 183: GUIDES.sitemapEntries() split into the guide pages and the
   programme pages, remembered per catalogue version (and for an hour). It
   walks every university, which is seconds of work with 70,000 rows. */
let sitemapGuideMemo = null, sitemapBuilding = false;
function rebuildSitemapGuides() {
  if (sitemapBuilding || typeof GUIDES.sitemapEntriesAsync !== 'function') return;
  sitemapBuilding = true;
  const v = typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0;
  GUIDES.sitemapEntriesAsync().then(all => {
    sitemapGuideMemo = { v, at: Date.now(),
      guides: all.filter(e => !/^university\/[^/]+\/./.test(e.path)),
      programmes: all.filter(e => /^university\/[^/]+\/./.test(e.path)) };
  }).catch(() => {}).then(() => { sitemapBuilding = false; });
}
/* The last list built; a newer one is started in the background when the
   catalogue has changed or it is an hour old. Before the first build ends,
   the guides alone (cheap) are listed and the programme files are empty. */
function sitemapGuideEntries() {
  const v = typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0;
  /* A catalogue small enough to walk in a moment (under 15,000 rows) is
     walked now, so a programme added a minute ago is in the very next
     sitemap. The large one (70,000) is walked in the background. */
  let total = 0;
  try { total = Number((db.catalogueStats() || {}).total || 0); } catch (e) { total = 0; }
  if (total <= 15000) {
    let all = [];
    try { all = GUIDES.sitemapEntries(); } catch (e) { all = []; }
    return { guides: all.filter(e => !/^university\/[^/]+\/./.test(e.path)), programmes: all.filter(e => /^university\/[^/]+\/./.test(e.path)) };
  }
  if (!sitemapGuideMemo || sitemapGuideMemo.v !== v || Date.now() - sitemapGuideMemo.at > 60 * 60 * 1000) rebuildSitemapGuides();
  if (sitemapGuideMemo) return sitemapGuideMemo;
  /* Before the first background walk ends: the guides themselves (built from
     Germany's rows, which are cached and quick) — never an empty list. */
  let guides = [];
  try { guides = (GUIDES.guideSitemapEntries ? GUIDES.guideSitemapEntries() : []); } catch (e) { guides = []; }
  return { guides, programmes: [] };
}
/* Built once shortly after start, so the first crawler visit finds it ready. */
setTimeout(() => { try { if (CFG.allowIndexing) rebuildSitemapGuides(); } catch (e) { /* later */ } }, 60 * 1000).unref();

function sitemapXml(part, partNo) {
  let pages = [];
  const walk = (dir, prefix) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) {
        /* `app/` holds the installed app's own furniture — today the service
           worker's offline screen. Not pages anybody meant to publish, and a
           search result reading "You are offline" would be a bug. */
        if (name === 'data' || name === 'server' || name === 'app'
            || name.startsWith('.')) continue;
        walk(full, prefix + name + '/');
        continue;
      }
      if (!name.endsWith('.html')) continue;
      if (name.startsWith('_')) continue;          // templates, not pages
      const slug = name.slice(0, -5);
      if (!prefix && PORTAL_PAGES.has(slug)) continue;
      pages.push(prefix === '' && slug === 'index' ? '' : prefix + slug);
    }
  };
  walk(ROOT, '');
  /* The blog comes from the database, not from the files still sitting in
     post/. A draft has an address that works for staff and must not be in
     here — a sitemap is a list of pages we are asking to have indexed. */
  /* A draft written in the editor has an address that works for staff and must
     not be listed — a sitemap is a request to index. The static files that are
     already live stay, because they are already live; they are dropped the
     moment the post that replaces them is published. */
  const live = new Set(db.postSlugs(true).map(p => 'post/' + p.slug));
  /* A post/ file stays listed while its post is still a draft — the six
     pages that predate the editor. Looked up per file (there are six), not
     by reading every draft (there may be thousands). */
  const stillDraft = p => { const row = db.postBySlug(p.slice(5)); return !!row && row.status !== 'published' && row.status !== 'archived'; };
  const kept = new Set();
  for (const p of pages) {
    if (!p.startsWith('post/') || live.has(p) || stillDraft(p)) kept.add(p);
  }
  /* Sets, not includes(): ten thousand posts against ten thousand pages
     is a hundred million comparisons the other way. */
  live.forEach(p => kept.add(p));
  /* Patch 283: the topic pages with enough posts to be worth a search result. */
  try { tagTable().forEach(tg => { if (tg.posts.length >= TAG_INDEX_MIN) kept.add('blog/tag/' + tg.slug); }); } catch (e) { /* none */ }
  pages = [...kept];
  /* Rendered from the database rather than sitting on disk, so the walk above
     cannot find it — and a page nobody has asked to have indexed is a page
     that will not be. */
  if (!pages.includes('success-stories')) pages.push('success-stories');
  /* The university pages, from the catalogue — every one the office has not
     taken off search. */
  pages.push('university');
  /* Patch 159: the results page. Patch 304: its filtered addresses
     (find-university?country=DE, …&level=master) are no longer listed —
     since patch 275 robots.txt disallows them and the crawler gate answers
     403, so Search Console reported 36 "submitted but blocked" addresses. */
  pages.push('find-university');
  addedDestinations().forEach(c => pages.push('study-in-' + studySlugOf(c)));
  pages.sort();
  const base = CFG.siteUrl || '';
  /* Round 178 (A): <lastmod> is when the CONTENT last changed — never the
     time of the request or of the deploy. A post: its significant-update date,
     else its publication date. A university page: its newest programme row.
     A page on disk: the day its words last changed (pageContentDate). Pages
     with no honest date (a filtered finder address) carry none. */
  const LM = new Map();
  const day = iso => { const d = new Date(iso || ''); return isNaN(d) ? '' : d.toISOString().slice(0, 10); };
  try { db.postSlugs(true).forEach(p => LM.set('post/' + p.slug, day(p.modified_at || p.published_at || p.created_at))); } catch (e) { /* none */ }
  let uniLm = new Map();
  try { uniLm = db.uniLastmods ? db.uniLastmods() : new Map(); } catch (e) { uniLm = new Map(); }
  let newestUni = '';
  uniLm.forEach(v => { if (v > newestUni) newestUni = v; });
  pages.forEach(p => {
    if (LM.has(p)) return;
    if (p === 'university' || p === 'find-university') { if (newestUni) LM.set(p, day(newestUni)); return; }
    /* The blog index changes when a post does. */
    if (p === 'blog') { let n = ''; LM.forEach((v, k) => { if (k.startsWith('post/') && v > n) n = v; }); if (n) LM.set(p, n); return; }
    const f = path.join(ROOT, (p || 'index') + '.html');
    if (!p.includes('?') && fs.existsSync(f)) { const d = pageContentDate(p || 'index', f); if (d) LM.set(p, d); }
  });
  /* Round 178 (Part D): the Germany master's guides, their hub and every
     NAMED programme page, dated by their rows' newest change (server/guides.js). */
  /* Patch 183: the programme pages (university/<uni>/<programme>, 68,000 with
     the UK and USA) go in their own files of 40,000 — in the pages file they
     took it past Google's 50,000-address limit — and the list is worked out
     once per catalogue version, not on every sitemap request. */
  const guideAll = sitemapGuideEntries();
  guideAll.guides.forEach(e => { pages.push(e.path); if (e.lastmod) LM.set(e.path, day(e.lastmod)); });
  /* patch 265: the same pages in every language the office has switched on —
     the written pages, the blog and the posts, under /zh/, /ar/ … The
     university and programme files are English-addressed only; their
     translated twins are reached through the hreflang links on each page. */
  {
    const langs = TRANSLATOR.enabledLangs().filter(l => l !== 'en');
    if (langs.length) {
      const basePages = pages.filter(p => !p.includes('?') && !p.startsWith('university/'));
      basePages.forEach(p => langs.forEach(l => { const lp = l + '/' + p; pages.push(lp); if (LM.has(p)) LM.set(lp, LM.get(p)); }));
    }
  }
  const progs = guideAll.programmes;
  const lmOf = p => LM.get(p) || (p.startsWith('university/') ?day(uniLm.get(p.slice(11))) : '');
  const urlset = list => '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + list.map(p => '  <url><loc>' + base + '/' + p + '</loc>'
      + (lmOf(p) ? '<lastmod>' + lmOf(p) + '</lastmod>' : '') + '</url>').join('\n')
    + '\n</urlset>\n';
  /* Google reads at most 50,000 addresses from one sitemap file. The pages
     and the posts fit in one; the university pages come in files of 40,000
     (sitemap-universities-1.xml, -2.xml, …), and /sitemap.xml is then an
     index that names them all. Under the limit it stays one plain file, as
     it always was. */
  const hidden = hiddenUniversitySlugs();
  const nUnis = db.countUniversities({});
  /* SITEMAP_PER: the file size, overridable so a test can see the index on a small catalogue. */
  const PER = Math.max(10, Number(process.env.SITEMAP_PER || 40000));
  progs.forEach(e => { if (e.lastmod) LM.set(e.path, day(e.lastmod)); });
  if (part === 'universities') {
    const slugs = db.uniSlugs({ limit: PER, offset: (Math.max(1, Number(partNo) || 1) - 1) * PER }).filter(sl => !hidden.has(sl));
    return urlset(slugs.map(sl => 'university/' + sl));
  }
  if (part === 'programmes') {
    const from = (Math.max(1, Number(partNo) || 1) - 1) * PER;
    return urlset(progs.slice(from, from + PER).map(e => e.path));
  }
  if (nUnis + pages.length + progs.length <= PER + Math.min(5000, PER)) {
    return urlset(pages.concat(db.uniSlugs({}).filter(sl => !hidden.has(sl)).map(sl => 'university/' + sl), progs.map(e => e.path)));
  }
  if (part === 'pages') return urlset(pages);
  /* Patch 268: each file in the index carries the newest <lastmod> of what
     it lists, so after the move from Wix a crawler knows which file changed
     and goes there first. The university files take the newest university
     date (the per-file split would mean reading 40,000 slugs per file). */
  const newest = list => list.reduce((m, p) => { const d = lmOf(p); return d && d > m ? d : m; }, '');
  const uniNewest = (() => { let m = ''; uniLm.forEach(v => { const d = day(v); if (d && d > m) m = d; }); return m; })();
  const files = [['sitemap-pages.xml', newest(pages)]];
  for (let n = 1; (n - 1) * PER < nUnis; n++) files.push(['sitemap-universities-' + n + '.xml', uniNewest]);
  for (let n = 1; (n - 1) * PER < progs.length; n++) files.push(['sitemap-programmes-' + n + '.xml', newest(progs.slice((n - 1) * PER, n * PER).map(e => e.path))]);
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + files.map(f => '  <sitemap><loc>' + base + '/' + f[0] + '</loc>' + (f[1] ? '<lastmod>' + f[1] + '</lastmod>' : '') + '</sitemap>').join('\n')
    + '\n</sitemapindex>\n';
}

/*
 * The noindex meta tag, taken off the public pages when the site is live.
 *
 * Every one of the fifty pages shipped with
 * `<meta name="robots" content="noindex,nofollow">` in its head — right for a
 * preview build, and the single thing that would have kept this site out of
 * Google no matter what robots.txt said. robots.txt asks a crawler not to
 * fetch; a noindex tells it not to list, and it is written per page, so fixing
 * only robots.txt would have achieved nothing at all.
 *
 * It is rewritten on the way out rather than at build time, because the build
 * has no idea which address it is going to be served from. Same setting as
 * robots.txt, one place, so the two can never disagree. The portal pages and
 * the 404 keep theirs whatever happens.
 */
/*
 * The blog, rendered here rather than shipped as files.
 *
 * Six static post pages is what a blog looks like when only a developer can
 * write one. The posts live in the database now, and /blog and /post/<slug>
 * are built from two templates on every request.
 *
 * Rendered on the SERVER, deliberately. A blog that paints itself from an API
 * after the page loads is a blog Google reads as an empty page and WhatsApp
 * previews as a headline with no description. The title, the description, the
 * keywords, the canonical, the Open Graph tags and the Article JSON-LD are in
 * the HTML before it leaves this process.
 */
const esc = PROSE.esc;

/* Who is asking, for the one case a page needs to know: a draft post is shown
   to staff and to nobody else. The API does its own session handling; this is
   the same cookie read the same way, and it is read-only. */
function whoIsIt(req) {
  const raw = req.headers.cookie || '';
  const hit = /(?:^|;\s*)glovels_session=([^;]+)/.exec(raw);
  if (!hit) return null;
  try { return db.sessionStudent(decodeURIComponent(hit[1])); } catch (e) { return null; }
}
let TPL = { post: null, index: null, page: null, at: 0 };

function templates() {
  /* Re-read when the file on disk is newer, so a rebuild shows up without a
     restart, and cached otherwise — this is on the path of every blog page. */
  const a = path.join(ROOT, 'post', '_post.tpl.html');
  const b = path.join(ROOT, '_blog.tpl.html');
  const c = path.join(ROOT, '_page.tpl.html');
  try {
    const at = Math.max(fs.statSync(a).mtimeMs, fs.statSync(b).mtimeMs,
      fs.statSync(c).mtimeMs);
    if (!TPL.post || at > TPL.at) {
      TPL = {
        post: fs.readFileSync(a, 'utf8'),
        index: fs.readFileSync(b, 'utf8'),
        page: fs.readFileSync(c, 'utf8'),
        at,
      };
    }
  } catch (e) {
    return null;                      // templates not built: fall through to files
  }
  return TPL;
}

const shownDate = iso => {
  const d = new Date(iso || Date.now());
  return isNaN(d) ? '' : d.toLocaleDateString('en-GB',
    { day: 'numeric', month: 'long', year: 'numeric' });
};

/** Fill the holes. Anything not supplied becomes an empty string, never "undefined". */
function fill(tpl, holes) {
  /* [A-Z0-9_], not [A-Z_]: the first version could not see {{H1}}, so every
     post shipped with the literal characters {{H1}} where its headline goes. */
  return tpl.replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, k) =>
    (Object.prototype.hasOwnProperty.call(holes, k) ? String(holes[k] == null ? '' : holes[k]) : ''));
}

const absolute = p => (CFG.siteUrl || '') + p;

/* The picture a link preview shows when the page has not named one.
 *
 * WhatsApp, Facebook, LinkedIn and iMessage all fall back to a grey rectangle
 * with the domain in it, which is what every Glovels link pasted into a group
 * looked like. One shipped image is not as good as a picture of the thing the
 * article is about, and it is far better than nothing — so the chain runs:
 * what the writer chose, then the first picture in the post, then this. */
const DEFAULT_OG = '/og/glovels.png';

function ogTags(image, alt) {
  if (!image) return '';
  /* Absolute. A relative og:image is the single most common reason a preview
     comes back blank: the crawler is not on our site and cannot resolve it. */
  const src = /^https?:\/\//i.test(image) ? image : absolute(image);
  const sized = /--og\.jpg$/.test(src)
    ? '<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">\n<meta property="og:image:type" content="image/jpeg">\n'
    : '';
  return '<meta property="og:image" content="' + esc(src) + '">\n' + sized
    + '<meta property="og:image:alt" content="' + esc(alt || 'Glovels') + '">\n'
    + '<meta name="twitter:image" content="' + esc(src) + '">\n';
}

/* Round 169 (WEB-20.3): what search engines show — a title of 65 characters
   at most and a description of 160 — cut on a word, with an ellipsis, rather
   than mid-word by Google. The " | Glovels" suffix is dropped before the
   title itself is cut. */
function clipWords(s, n) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  let cut = s.slice(0, n - 1);
  if (/\S/.test(s.charAt(n - 1))) cut = cut.replace(/\s+\S*$/, '');
  return cut.replace(/[\s,;:.–—-]+$/, '') + '…';
}
function headTitle(title) {
  const t = String(title == null ? '' : title).replace(/\s+/g, ' ').trim();
  return t.length + ' | Glovels'.length <= 65 ? t + ' | Glovels' : clipWords(t, 65);
}
function metaHoles({ title, desc, canonical, keywords, image, imageAlt, type, jsonld,
  indexable, article }) {
  return {
    HEAD_TITLE: esc(headTitle(title)),
    OG_TITLE: esc(clipWords(title, 65)),
    DESC: esc(clipWords(desc, 160)),
    CANONICAL: esc(canonical),
    KEYWORDS: keywords ? '<meta name="keywords" content="' + esc(keywords) + '">\n' : '',
    /* A draft being previewed must never be indexed, whatever the site
       setting says — the whole point of a preview is that it is not published. */
    ROBOTS: (CFG.allowIndexing && indexable)
      ? '<meta name="robots" content="index,follow,max-image-preview:large">'
      : '<meta name="robots" content="noindex,nofollow">',
    OG_TYPE: type || 'website',
    OG_IMAGE: ogTags(image, imageAlt),
    /* The four tags that turn a page into an article rather than a page, and
       the ones a counsellor was asked for by name. `article:modified_time` is
       the one that earns its keep: a guide corrected in March and stamped
       January reads as a year-old guide. */
    ARTICLE: article
      ? [
        article.author ? '<meta property="article:author" content="' + esc(article.author) + '">' : '',
        article.published ? '<meta property="article:published_time" content="' + esc(article.published) + '">' : '',
        article.modified ? '<meta property="article:modified_time" content="' + esc(article.modified) + '">' : '',
        article.section ? '<meta property="article:section" content="' + esc(article.section) + '">' : '',
      ].filter(Boolean).join('\n') + '\n'
      : '',
    TWITTER_CARD: image ? 'summary_large_image' : 'summary',
    JSONLD: jsonld
      ? '<script type="application/ld+json">' + JSON.stringify(jsonld)
        .replace(/</g, '\\u003c') + '</script>'
      : '',
  };
}

/** The slugs a writer picked as related, in the order they picked them. */
const relatedOf = post => String(post.related || '')
  .split(/[,\s]+/).map(s => s.trim()).filter(Boolean).slice(0, 6);

/* Two dates are the same day, so "updated on" is not printed against a post
   nobody has touched since it went up. */
const sameDay = (a, b) => shownDate(a) === shownDate(b);

function displayAuthor(a) {
  const s = String(a == null ? '' : a).trim();
  if (!s) return '';
  const handle = /^[a-z0-9._-]+$/.test(s);
  if (!handle) return s;
  try {
    const staff = ['admin', 'counsellor', 'editor'].flatMap(r => (db.staffByRole ? db.staffByRole(r) : []) || []);
    const who = staff.find(x => x && (String(x.email || '').split('@')[0].toLowerCase() === s
      || String(x.name || '').trim().toLowerCase() === s));
    if (who && who.name && !/^[a-z0-9._-]+$/.test(String(who.name).trim())) return String(who.name).trim();
  } catch (e) { /* no staff list: the team */ }
  return 'Glovels Editorial Team';
}
/* patch 265: a post as translated whole (server/translate.js), when the
   translation is for the English the post has now. Otherwise the English. */
function postInLang(post, lang) {
  if (!post || !lang || lang === 'en' || !db.i18nReady) return { post, translated: false };
  const tr = db.postI18n(post.id, lang);
  if (!tr || !['checked', 'machine', 'edited'].includes(tr.status) || !tr.title || !tr.body) return { post, translated: false };
  /* The list reads a 900-character head of the body; the whole post is
     compared on its page. Either way the English must be the one the
     translation was made from. */
  if (post.body && String(post.body).length > 900 && TRANSLATOR.postSrc(post) !== tr.src_hash) return { post, translated: false };
  return { post: Object.assign({}, post, { title: tr.title, excerpt: tr.excerpt || post.excerpt, meta_title: tr.meta_title || '', meta_desc: tr.meta_desc || '', body: tr.body }), translated: true };
}
const OFF = '<!--i18n:off-->', ON = '<!--i18n:on-->';

/*
 * Patch 283 (team checklist, item 11): a picture of ours that has small
 * copies (server/images.js) is offered as <picture> with WebP srcset, so a
 * phone downloads the 480-pixel copy, not the 2 MB original. The first one on
 * the page loads at once (it is what the reader sees); the rest wait until
 * they are scrolled to. Width and height are written when known, so the text
 * does not jump as pictures arrive.
 */
function responsiveImages(html) {
  let first = true;
  return String(html).replace(/<img\b([^>]*?)\bsrc="((?:https?:\/\/(?:www\.)?glovels\.com)?\/images\/([a-z0-9][a-z0-9-]{0,120}\.(?:jpg|png|gif|webp)))"([^>]*)>/g,
    (m, pre, src, name, post) => {
      const eager = first; first = false;
      let v = null;
      try { v = IMAGES.variantsOf(IMAGES_DIR, name); } catch (e) { v = null; }
      let attrs = (pre + post).replace(/\s+loading="[^"]*"/, '').replace(/\s+fetchpriority="[^"]*"/, '');
      attrs += eager ? ' loading="eager" fetchpriority="high"' : ' loading="lazy"';
      if (!/\bdecoding=/.test(attrs)) attrs += ' decoding="async"';
      if (v && v.w && v.h && !/\bwidth=/.test(attrs)) attrs += ' width="' + v.w + '" height="' + v.h + '"';
      /* The address first, as before, then everything else. */
      const img = '<img src="' + src + '"' + attrs.replace(/\s+$/, '') + '>';
      if (!v || !v.has.v480) return img;
      /* Each copy described by its real width: one made from a 700-pixel
         original is 700 wide, not 960. */
      const set = ['v480', 'v960', 'v1600'].filter(k => v.has[k]).map(k => v.has[k] + ' ' + (v.w ? Math.min(Number(k.slice(1)), v.w) : k.slice(1)) + 'w').join(', ');
      return '<picture><source type="image/webp" srcset="' + set + '" sizes="(max-width: 820px) 100vw, 760px">' + img + '</picture>';
    });
}
/* The 1200×630 preview copy of a picture of ours, when there is one. */
function ogCopy(image) {
  const m = /^(?:https?:\/\/(?:www\.)?glovels\.com)?\/images\/([a-z0-9][a-z0-9-]{0,120}\.(?:jpg|png|gif|webp))$/.exec(String(image || ''));
  if (!m) return null;
  try { const v = IMAGES.variantsOf(IMAGES_DIR, m[1]); return v && v.has.og ? v.has.og : null; } catch (e) { return null; }
}

function postPage(post, isDraft, lang) {
  const t = templates();
  if (!t) return null;
  const url_ = absolute('/post/' + post.slug);
  const title = post.meta_title || post.title;
  const desc = post.meta_desc || post.excerpt || PROSE.summarise(post.body);
  /* What the writer chose, then the first picture in the article, then the one
     the site ships — so a link pasted into a WhatsApp group is never a grey
     rectangle. */
  const inBody = PROSE.images(post.body)[0];
  const chosen = post.og_image || post.cover || (inBody && inBody.src) || DEFAULT_OG;
  /* Patch 283 (item 6): the 1200×630 JPEG copy when it has been made. */
  const image = ogCopy(chosen) || chosen;
  const imageAlt = (post.og_image || post.cover) ? post.title
    : (inBody && inBody.alt) || post.title;

  const published = post.published_at || post.created_at;
  /* Round 178 (B5/D4): the content date, not the last save. A typo fixed or
     a headline reworded leaves dateModified, the visible Updated line and the
     sitemap where they were; only "This is a significant content update"
     moves them (modified_at). The page and the JSON-LD read the same value. */
  const modified = post.modified_at && new Date(post.modified_at) > new Date(published) ? post.modified_at : published;
  /* Round 169 (WEB-20.7): "By maurya2pi" — the Wix member handle the old
     posts came in with. A handle is shown as the account's own name when a
     member of staff goes by it, and as the team otherwise. */
  post = Object.assign({}, post, { author: displayAuthor(post.author) });

  /* Who wrote it, when it went up, and when it was last put right. All three
     were asked for, and the third is the one that matters to a reader deciding
     whether a fee or a deadline on the page can still be trusted. */
  const byline = '<div class="byline">'
    + (post.author ? '<span>By <b>' + esc(post.author) + '</b></span>' : '')
    + '<span>Published <b>' + esc(shownDate(published)) + '</b></span>'
    + (isDraft || sameDay(modified, published) ? ''
      : '<span class="upd">Updated <b>' + esc(shownDate(modified)) + '</b></span>')
    + '<span>' + (post.read_mins || 1) + ' min read</span>'
    + '</div>';

  /* Chosen when the post was written, not computed from tags: "related posts
     should be selected while writing the blog". A slug that has since been
     unpublished simply does not appear — a related link to a 404 is worse than
     one fewer link. */
  const wanted = relatedOf(post).filter(s => s !== post.slug);
  const live = new Map(db.livePostsBySlugs(wanted).map(p => [p.slug, p]));
  const related = wanted.map(s => live.get(s)).filter(Boolean);
  const relatedBlock = related.length
    ? '<div class="postfoot"><h2>Read next</h2><ul class="related">'
      + related.map(p => postInLang(p, lang).post).map(p => '<li><a href="' + esc(p.slug) + '">'
        + '<b>' + OFF + esc(p.title) + ON + '</b>'
        + '<span>' + OFF + esc(PROSE.summarise(p.excerpt || p.body, 105)) + ON + '</span>'
        + '</a></li>').join('')
      + '</ul></div>'
    : '';

  /* The cover, printed under the headline when the office chose one. A
     relative address is fine here — the page is at /post/<slug> and the
     picture at /images/<name>, both absolute paths. */
  const coverBlock = PROSE.safeImg(post.cover || '')
    ? '<figure class="cover"><img src="' + esc(post.cover) + '" alt="' + esc(post.title)
      + '" decoding="async"></figure>'
    : '';

  const body =
      byline
    + (tagsOf(post).length ? TAG_CSS + tagChips(tagsOf(post)) : '')
    + (post.excerpt ? '<p class="lead">' + OFF + esc(post.excerpt) + ON + '</p>' : '')
    + coverBlock
    + (isDraft
        ? '<div style="margin:0 0 18px;padding:12px 15px;border-radius:11px;'
          + 'background:#fdf6e6;border:1px solid #e6d5a8;color:#5b4409;'
          + 'font:600 13px/1.6 system-ui,sans-serif">This is a draft. It is not on the '
          + 'site, it is not in the sitemap, and search engines are told to skip it.</div>'
        : '')
    + OFF + PROSE.render(post.body) + ON
    + relatedBlock;
  const bodyFast = responsiveImages(body);

  return fill(t.post, Object.assign(metaHoles({
    title, desc, canonical: url_, keywords: post.keywords, image, imageAlt,
    type: 'article', indexable: !isDraft,
    article: {
      author: post.author || 'Glovels',
      published, modified, section: tagsOf(post)[0] || '',
    },
    jsonld: {
      '@context': 'https://schema.org', '@type': 'BlogPosting',
      headline: post.title, description: desc, url: url_,
      datePublished: published,
      dateModified: modified,
      author: post.author
        ? { '@type': 'Person', name: post.author }
        : { '@type': 'Organization', name: 'Glovels' },
      publisher: { '@type': 'Organization', name: 'Glovels' },
      mainEntityOfPage: url_,
      image: /^https?:\/\//i.test(image) ? image : absolute(image),
      keywords: post.keywords || undefined,
    },
  }), {
    H1: OFF + esc(post.title) + ON,
    DATELINE: esc(shownDate(published))
      + ' &middot; ' + (post.read_mins || 1) + ' min read'
      + (post.author ? ' &middot; ' + esc(post.author) : ''),
    BODY: bodyFast,
  }));
}

/*
 * What the blog index lists.
 *
 * Published posts, and the pages that are ALREADY on glovels.com — the six
 * static files that were the blog before this. Those came in as drafts to
 * finish, and dropping them off the index the day the database took over would
 * quietly take six live pages off the site. They stay listed, and still serve
 * from their file, until the post that replaces them is published; then the
 * database version wins and the file is never reached again.
 */
const BLOG_PER = 24;
/* The original pages and the full articles that replace them (round 30 Sep). */
const REPLACED_BY = {
  'expatrio-vs-fintiba-blocked-account': 'expatrio-vs-fintiba-blocked-account-comparison-2027',
  'german-universities-free-applications': 'german-public-universities-with-free-applications-no-uni-assist-or-vpd',
  'german-universities-moi-instead-of-ielts': 'german-public-universities-accepting-moi-without-ielts',
  'german-universities-lower-cgpa': 'german-public-universities-low-cgpa',
};
const replacedLive = slug => { const to = REPLACED_BY[slug]; if (!to) return false; const p = db.postBySlug(to); return !!(p && p.status === 'published'); };

/*
 * Patch 283 (team checklist, item 5): tags. A post's "tag" field holds up to
 * six, separated by commas — the first is its section. Each tag has a page,
 * /blog/tag/<slug>; one with fewer than three posts is not asked to be
 * indexed (a thin page that competes with the post itself). The office keeps
 * the suggested list on the Blog screen (content key blogTags).
 */
const tagSlug = t => String(t || '').toLowerCase().normalize('NFKD').replace(/[^\x00-\x7f]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const tagsOf = p => String((p && p.tag) || '').split(',').map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 6);
const TAG_INDEX_MIN = 3;
function allLivePosts() {
  const out = [];
  for (let n = 1; n < 200; n++) {
    const pg = db.livePostsPage(n, 200);
    out.push(...pg.rows);
    if (n * pg.per >= pg.total || !pg.rows.length) break;
  }
  return out;
}
let tagCache = null, tagCacheAt = 0;
function tagTable() {
  if (tagCache && Date.now() - tagCacheAt < 60000) return tagCache;
  const by = new Map();
  allLivePosts().forEach(p => tagsOf(p).forEach(t => {
    const k = tagSlug(t); if (!k) return;
    if (!by.has(k)) by.set(k, { slug: k, name: t, posts: [] });
    by.get(k).posts.push(p);
  }));
  tagCache = by; tagCacheAt = Date.now();
  return by;
}
const tagChips = (tags, cls) => tags.length
  ? '<div class="' + (cls || 'tagrow') + '">' + tags.map(t => '<a class="tagchip" href="/blog/tag/' + esc(tagSlug(t)) + '">' + esc(t) + '</a>').join('') + '</div>'
  : '';
const TAG_CSS = '<style>/* GLOVELS-TAGS */.tagrow{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 20px}'
  + '.tagchip{display:inline-block;padding:6px 12px;border-radius:99px;border:1px solid var(--line,#dfe4ea);background:var(--paper,#fff);'
  + 'font:600 12.6px/1.3 var(--sans,system-ui);color:var(--navy-800,#12304f);text-decoration:none}'
  + '.tagchip:hover,.tagchip:focus-visible{border-color:#1a4fb4;color:#1a4fb4}.tagchip.on{background:#0b1f3a;border-color:#0b1f3a;color:#fff}</style>';

function blogList(pageNo) {
  /* A page of the live posts, from the database — ten thousand posts are
     not read, sorted and printed on every visit to /blog. The handful of
     old files still serving from disk ride along on the first page. */
  const pg = db.livePostsPage(pageNo || 1, BLOG_PER);
  let posts = pg.rows;
  if (pg.page === 1) {
    const shown = new Set(posts.map(p => p.slug));
    let files = [];
    try { files = fs.readdirSync(path.join(ROOT, 'post')).filter(f => f.endsWith('.html') && !f.startsWith('_')).map(f => f.slice(0, -5)); } catch (e) {}
    const stillOnDisk = files.filter(sl => !shown.has(sl)).map(sl => db.postBySlug(sl))
      .filter(p => p && p.status !== 'published' && p.status !== 'archived' && !replacedLive(p.slug));
    posts = posts.concat(stillOnDisk).sort((a, b) =>
      String(b.published_at || b.created_at).localeCompare(String(a.published_at || a.created_at)));
  }
  return Object.assign(posts, { total: pg.total, page: pg.page, per: pg.per,
    pages: Math.max(1, Math.ceil(pg.total / pg.per)) });
}

function blogIndexPage(posts, lang, tag) {
  const t = templates();
  if (!t) return null;
  const pageNo = posts.page || 1, pages = posts.pages || 1;
  const root = tag ? '/blog/tag/' + tag.slug : '/blog';
  const pageUrl = n => n <= 1 ? root : root + '?page=' + n;
  /* Patch 283: the tags with posts, most used first, as filters. */
  let tagNav = '';
  try {
    const all = [...tagTable().values()].sort((a, b) => b.posts.length - a.posts.length || a.name.localeCompare(b.name)).slice(0, 24);
    if (all.length) tagNav = TAG_CSS + '<nav class="tagrow" aria-label="Topics">'
      + '<a class="tagchip' + (tag ? '' : ' on') + '" href="/blog">All posts</a>'
      + all.map(x => '<a class="tagchip' + (tag && tag.slug === x.slug ? ' on' : '') + '" href="/blog/tag/' + esc(x.slug) + '">' + esc(x.name) + '</a>').join('')
      + '</nav>';
  } catch (e) { tagNav = ''; }
  /* Newer / older, and where in the run this page sits. Plain links, so a
     crawler walks every page of the blog from the first. */
  const pager = pages > 1
    ? '<nav class="blogpager" aria-label="More posts" style="display:flex;gap:10px;align-items:center;'
      + 'justify-content:space-between;margin:28px 0 0;padding-top:18px;border-top:1px solid var(--line);'
      + 'font:600 13.5px/1.4 var(--sans)">'
      + (pageNo > 1 ? '<a href="' + pageUrl(pageNo - 1) + '" rel="prev">&larr; Newer posts</a>' : '<span></span>')
      + '<span style="color:var(--muted)">Page ' + pageNo + ' of ' + pages + '</span>'
      + (pageNo < pages ? '<a href="' + pageUrl(pageNo + 1) + '" rel="next">Older posts &rarr;</a>' : '<span></span>')
      + '</nav>'
    : '';
  /* patch 265: a live post is translated whole (postInLang), so its title
     and excerpt are not lines for the dictionary; the handful of old pages
     still serving from disk are not live posts and are translated line by
     line like any page. */
  const whole = p => p.status === 'published';
  const cards = posts.map(p => Object.assign(postInLang(p, lang).post, { whole: whole(p) })).map(p =>
    '<a class="postcard" href="post/' + esc(p.slug) + '">'
    + (PROSE.safeImg(p.cover || '')
        ? '<img class="thumb" src="' + esc(p.cover) + '" alt="" loading="lazy" decoding="async">'
        : '')
    + '<div class="postmeta">' + esc(shownDate(p.published_at || p.created_at))
      + ' &middot; ' + (p.read_mins || 1) + ' min'
      + (tagsOf(p)[0] ? ' &middot; ' + esc(tagsOf(p)[0]) : '') + '</div>'
    + '<h3>' + (p.whole ? OFF : '') + esc(p.title) + (p.whole ? ON : '') + '</h3>'
    + '<p>' + (p.whole ? OFF : '') + esc(p.excerpt || PROSE.summarise(p.body)) + (p.whole ? ON : '') + '</p></a>').join('');

  return fill(t.index, Object.assign(metaHoles({
    title: (tag ? tag.name + ' — Glovels blog' : 'Blog — study-abroad guides for Indian students') + (pageNo > 1 ? ' (page ' + pageNo + ')' : ''),
    desc: tag ? 'Glovels guides on ' + tag.name + ': ' + tag.posts.length + ' article' + (tag.posts.length === 1 ? '' : 's') + ' for students planning to study abroad.'
      : 'Guides on public universities, blocked accounts, CGPA cut-offs and '
        + 'deadlines — the questions students actually ask.',
    canonical: absolute(pageUrl(pageNo)),
    keywords: 'study abroad blog, public universities germany, blocked account, '
            + 'student visa india',
    type: 'website', indexable: !tag || tag.posts.length >= TAG_INDEX_MIN,
    image: DEFAULT_OG, imageAlt: 'Glovels — public universities abroad',
    jsonld: {
      '@context': 'https://schema.org', '@type': 'Blog',
      name: 'Glovels blog', url: absolute('/blog'),
      blogPost: posts.slice(0, 20).map(p => ({
        '@type': 'BlogPosting', headline: p.title,
        url: absolute('/post/' + p.slug),
        datePublished: p.published_at || p.created_at,
      })),
    },
  }), {
    H1: tag ? esc(tag.name) : 'The blog',
    DATELINE: tag ? tag.posts.length + ' article' + (tag.posts.length === 1 ? '' : 's') + ' on ' + esc(tag.name) + '.'
      : 'Guides on public universities, blocked accounts, CGPA cut-offs and '
      + 'deadlines — the questions students actually ask.',
    BODY: tagNav + responsiveImages(cards || '<p style="color:var(--muted)">Nothing published yet. '
      + 'The first guides are being written.</p>') + pager,
  }));
}

/*
 * A page for each university, and the list of them.
 *
 * Rendered from the live catalogue on request — see server/unis.js. Nothing
 * here is in index.html; the finder links to it with "More details" and a
 * search engine reaches it through the sitemap.
 */
const UNI_CSS = `<style>/* GLOVELS-UNI-CSS */
.uni-lead{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 18px}
.uni-lead .pill{display:inline-flex;align-items:center;gap:6px;padding:5px 12px;border-radius:99px;
  font:700 11.6px/1.3 var(--sans);letter-spacing:.05em;text-transform:uppercase;border:1px solid var(--line);
  background:var(--paper)}
.uni-lead .pill.pub{color:#14603a;border-color:#bfe0cc;background:#eaf6ee}
.uni-lead .pill.priv{color:#5b4409;border-color:#e6d5a8;background:#fdf6e6}
.uni-lead a.pill.daad{color:#0b3d91;border-color:#b9cdf0;background:#eef3fc;text-decoration:none}
.daadbox{margin:0 0 22px;padding:13px 16px;border-radius:12px;background:#eef3fc;border:1px solid #b9cdf0;
  font:400 13.6px/1.65 var(--sans);color:var(--navy-800)}
.daadbox a{font-weight:700;color:#0b3d91}
.factbox{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:18px 0 26px}
.factbox>div{background:var(--paper);border:1px solid var(--line);border-radius:12px;padding:12px 14px}
.factbox span{display:block;font:600 11.2px/1.4 var(--sans);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.factbox b{display:block;margin-top:4px;font:700 15.5px/1.35 var(--sans);color:var(--navy-900)}
.uni-head{display:flex;align-items:center;gap:20px;flex-wrap:wrap}
.uni-head h1{margin:0;flex:1 1 240px;min-width:0}
.uni-logo{display:block;box-sizing:border-box;width:160px;height:72px;padding:8px 12px;object-fit:contain;background:#fff;border-radius:12px;border:1px solid rgba(255,255,255,.35);flex:none}
@media (max-width:600px){.uni-logo{width:120px;height:56px;padding:6px 10px}}
.ulist li a.haslogo{grid-template-columns:40px minmax(0,1fr) auto}
.ulogo{width:40px;height:40px;border-radius:9px;display:grid;place-items:center;overflow:hidden;flex:none;box-sizing:border-box}
.ulogo.img{background:#fff;border:1px solid var(--line);padding:3px}
.ulogo.img img{display:block;width:100%;height:100%;object-fit:contain}
.ulogo.ini{background:var(--navy-800);color:#fff;font:700 13px/1 var(--sans);letter-spacing:.02em}
@media (max-width:600px){.ulist li a.haslogo{grid-template-columns:40px minmax(0,1fr)}.ulist li a.haslogo .n{grid-column:2}}
.uni-cover{margin:0 0 24px}
.uni-cover img{display:block;width:100%;aspect-ratio:16/8;object-fit:cover;border-radius:14px;border:1px solid var(--line);background:#f2f5f9}
.progs{display:grid;gap:12px;margin:14px 0 8px}
.prog{display:grid;grid-template-columns:1fr auto;gap:12px 18px;align-items:center;background:var(--paper);
  border:1px solid var(--line);border-radius:14px;padding:15px 17px}
.prog h3{margin:0;font-size:16px;line-height:1.3;color:var(--navy-900)}
.prog .meta{margin:5px 0 0;font:400 12.8px/1.6 var(--sans);color:var(--muted)}
.prog .meta b{color:var(--navy-800);font-weight:700}
.prog .act{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;align-items:center}
.prog .act a.course{font:600 12.4px/1.4 var(--sans);color:var(--navy-700)}
@media (max-width:600px){.prog{grid-template-columns:1fr}.prog .act{justify-content:flex-start}}
.uni-steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:14px 0 6px;padding:0;list-style:none}
.uni-steps li{background:var(--paper);border:1px solid var(--line);border-radius:12px;padding:14px 16px;font:400 13.4px/1.6 var(--sans);color:var(--navy-800)}
.uni-steps li b{display:block;font:700 13.6px/1.4 var(--sans);color:var(--navy-900);margin-bottom:4px}
.utabs{display:flex;gap:8px;flex-wrap:wrap;margin:14px 0 4px}
.utab{padding:8px 14px;border:1px solid var(--line);border-radius:99px;background:var(--paper);font:700 12.6px/1.3 var(--sans);color:var(--navy-800);cursor:pointer}
.utab.on{background:var(--navy-900);border-color:var(--navy-900);color:#fff}
.upkgs{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px;margin:14px 0 8px}
.upkg{position:relative;display:flex;flex-direction:column;background:var(--paper);border:1px solid var(--line);border-radius:14px;padding:18px 18px 16px}
.upkg.featured{border-color:var(--navy-700);box-shadow:0 10px 28px rgba(11,30,49,.10)}
.upkg .ribbon{position:absolute;top:-11px;left:16px;background:var(--navy-700);color:#fff;font:700 10.6px/1.3 var(--sans);letter-spacing:.06em;text-transform:uppercase;padding:4px 10px;border-radius:99px}
.upkg h3{margin:0 0 6px;font-size:17px;line-height:1.3;color:var(--navy-900)}
.upkg p{margin:0 0 10px;font:400 13px/1.55 var(--sans);color:var(--muted)}
.upkg .quota{font:700 12.4px/1.4 var(--sans);color:var(--navy-700);margin:0 0 10px}
.upkg ul{margin:0 0 14px;padding-left:18px;font:400 12.8px/1.55 var(--sans);color:var(--navy-800)}
.upkg ul li{margin:0 0 4px}
.upkg .foot{margin-top:auto;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding-top:12px;border-top:1px solid var(--line)}
.upkg .price{font:700 20px/1.2 var(--serif,Georgia,serif);color:var(--navy-900)}
.upkg .price .from{display:block;font:600 10.6px/1.3 var(--sans);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.upkg .price .note{display:block;font:400 11.6px/1.4 var(--sans);color:var(--muted)}
.uni-others{columns:2;column-gap:28px;padding-left:18px;margin:12px 0 0}
@media (max-width:600px){.uni-others{columns:1}}
.uni-others li{break-inside:avoid;margin:0 0 7px;font-size:14px}
.ulist{list-style:none;padding:0;margin:14px 0 30px;display:grid;gap:10px;grid-template-columns:minmax(0,1fr)}
.ulist li{min-width:0}
.ulist li a{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:center;background:var(--paper);
  border:1px solid var(--line);border-radius:12px;padding:13px 16px;text-decoration:none;color:inherit;min-width:0}
.ulist li a>span{min-width:0;overflow-wrap:anywhere}
.ulist li a:hover{border-color:var(--navy-700)}
.ulist b{font:700 15px/1.35 var(--sans);color:var(--navy-900)}
.ulist small{display:block;margin-top:3px;font:400 12.4px/1.5 var(--sans);color:var(--muted)}
.ulist .n{font:700 12px/1.3 var(--sans);color:var(--navy-700);white-space:nowrap}
@media (max-width:600px){.ulist li a{grid-template-columns:minmax(0,1fr)}.ulist .n{white-space:normal}}
/* The apply sheet */
.apsheet{position:fixed;inset:0;background:rgba(6,18,30,.55);display:none;align-items:center;justify-content:center;z-index:500;padding:18px}
.apsheet.on{display:flex}
.apsheet .box{background:#fff;border-radius:16px;max-width:440px;width:100%;padding:22px 22px 18px;box-shadow:0 24px 60px rgba(0,0,0,.3)}
.apsheet h2{margin:0 0 4px;font-size:19px}
.apsheet p{margin:0 0 14px;font:400 13.2px/1.6 var(--sans);color:var(--muted)}
.apsheet label{display:block;font:600 12.4px/1.4 var(--sans);color:var(--navy-800);margin:10px 0 4px}
.apsheet input{width:100%;padding:10px 12px;border:1.5px solid #d8dde4;border-radius:9px;font:400 14px/1.4 var(--sans)}
.apsheet .row{display:flex;gap:10px;margin-top:16px;align-items:center;flex-wrap:wrap}
.apsheet .said{font:600 12.6px/1.5 var(--sans);margin-top:10px}
.apsheet .said.bad{color:#7a2118}.apsheet .said.ok{color:#14603a}
.progmore{margin:14px 0 30px;text-align:center}
/* Patch 170: a German public university's locked programme rows. */
.prog .masked{filter:blur(5px);color:var(--muted);user-select:none;letter-spacing:-.02em}
.prog.locked h3 .masked{color:var(--navy-800)}
/* Round 15 Oct (8): a run of 48 blocks has no place to break, and the 1fr
   column grew to fit it — 564px on a 375px phone. The card and its text
   column may shrink, and the placeholder is clipped to them. */
.prog.locked{min-width:0;overflow:hidden;grid-template-columns:minmax(0,1fr) auto}
.prog.locked>div{min-width:0}
.prog.locked .masked{display:inline-block;max-width:100%;overflow:hidden;white-space:nowrap;vertical-align:bottom}
@media (max-width:600px){.prog.locked{grid-template-columns:minmax(0,1fr)}.prog.locked .act{justify-content:flex-start}}
.prog .lockword{font:700 11.4px/1.3 var(--sans);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.prog .offscreen{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.uni-locknote{padding:13px 16px;border-radius:12px;background:#fdf6e6;border:1px solid #e6d5a8;color:var(--navy-800)}
.uni-locknote a{font-weight:700}
.progmore .btn{min-width:240px;justify-content:center}
/* The name search on the /university list — the finder's, with its own home. */
.usearch{position:relative;margin:0 0 22px}
.usearch>svg{position:absolute;left:14px;top:15px;width:17px;height:17px;color:var(--muted);pointer-events:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round}
.usearch input{width:100%;height:48px;padding:0 14px 0 40px;border:1.5px solid var(--line);border-radius:12px;
  background:var(--cream,#faf8f3);font:400 14.4px/1.4 var(--sans);color:var(--navy-900)}
.usearch input:focus{outline:none;border-color:var(--navy-700);background:#fff}
.usearch .fsres{position:absolute;left:0;right:0;top:calc(100% + 6px);z-index:60;background:#fff;border:1px solid var(--line);
  border-radius:14px;box-shadow:0 18px 40px rgba(10,30,60,.14);max-height:420px;overflow-y:auto;padding:6px}
.usearch .fsres h5{margin:8px 12px 4px;font:700 10.8px/1.3 var(--sans);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.usearch .fsres a{display:grid;grid-template-columns:1fr auto;gap:10px;align-items:center;padding:9px 12px;border-radius:9px;text-decoration:none;color:inherit}
.usearch .fsres a:hover,.usearch .fsres a:focus{background:#f0f5fb;outline:none}
.usearch .fsres a b{font:700 13.6px/1.35 var(--sans);color:var(--navy-900)}
.usearch .fsres a small{display:block;font:400 12px/1.4 var(--sans);color:var(--muted)}
.usearch .fsres a span.n{font:700 11.6px/1.3 var(--sans);color:var(--navy-700);white-space:nowrap}
.usearch .fsres .none{padding:12px;font:400 13px/1.5 var(--sans);color:var(--muted)}
</style>`;

/* The search box on the /university list. The list shows the universities
   the office put on the site; every other university in the catalogue has a
   page too, and this is how a student reaches one without Google. The same
   /api/universities/search the home page asks. */
const USEARCH_HTML = '<div class="usearch" id="uSearchWrap">'
  + '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>'
  + '<label for="uSearch" class="offscreen" style="position:absolute;left:-9999px">Search every university and programme by name</label>'
  + '<input id="uSearch" type="search" autocomplete="off" spellcheck="false" '
  + 'placeholder="Search every university and programme we track — by name, city or subject">'
  + '<div class="fsres" id="uSearchRes" hidden role="listbox"></div></div>';
const USEARCH_JS = `<script>(function(){
  var box = document.getElementById('uSearch'), out = document.getElementById('uSearchRes');
  if (!box || !out) return;
  var t = null, last = '';
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  function draw(d) {
    var U = d.universities || [], P = d.programmes || [];
    if (!U.length && !P.length) {
      out.innerHTML = '<div class="none">Nothing by that name yet. <a href="/#counsel" style="display:inline;padding:0">Ask a counsellor</a> — we add universities on request.</div>';
      out.hidden = false; return;
    }
    out.innerHTML = (U.length ? '<h5>Universities</h5>' + U.map(function (u) {
        return '<a href="' + esc(u.url) + '"><span><b>' + esc(u.name) + '</b><small>'
          + esc([u.city, u.countryName].filter(Boolean).join(', ')) + '</small></span>'
          + '<span class="n">Open \u2192</span></a>'; }).join('') : '')
      + (P.length ? '<h5>Programmes</h5>' + P.map(function (p) {
        return '<a href="' + esc(p.url) + '"><span><b>' + esc(p.program) + '</b><small>'
          + esc(p.university) + ' \u00b7 ' + esc(p.countryName) + '</small></span><span class="n">Open \u2192</span></a>'; }).join('') : '');
    out.hidden = false;
  }
  function ask() {
    var q = box.value.trim();
    if (q.length < 2) { out.hidden = true; return; }
    if (q === last) { out.hidden = false; return; }
    last = q;
    fetch('/api/universities/search?q=' + encodeURIComponent(q)).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d && box.value.trim() === q) draw(d); }).catch(function () {});
  }
  box.addEventListener('input', function () { clearTimeout(t); t = setTimeout(ask, 180); });
  box.addEventListener('focus', function () { if (box.value.trim().length >= 2) ask(); });
  box.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { out.hidden = true; return; }
    var a = out.querySelector('a');
    if (e.key === 'ArrowDown' && !out.hidden && a) { e.preventDefault(); a.focus(); }
    if (e.key === 'Enter' && !out.hidden && a) { e.preventDefault(); location.href = a.href; }
  });
  out.addEventListener('keydown', function (e) {
    var links = [].slice.call(out.querySelectorAll('a')), i = links.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' && i < links.length - 1) { e.preventDefault(); links[i + 1].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); (i > 0 ? links[i - 1] : box).focus(); }
    if (e.key === 'Escape') { out.hidden = true; box.focus(); }
  });
  document.addEventListener('click', function (e) { if (!e.target.closest('#uSearchWrap')) out.hidden = true; });
})();</script>`;

/* Apply, from a university page. Signed-in students go on their own shortlist
   (the server checks the package); everybody else fills three boxes and a
   counsellor calls. The same /api/apply the finder uses — one rule, one place. */
const UNI_JS = `<div class="apsheet" id="apSheet" role="dialog" aria-modal="true" aria-labelledby="apT">
<div class="box"><h2 id="apT">Apply</h2><p id="apLead"></p>
<form id="apForm" novalidate>
<label for="apName">Your name</label><input id="apName" autocomplete="name" required>
<label for="apEmail">Email</label><input id="apEmail" type="email" autocomplete="email" required>
<label for="apPhone">Mobile (with country code outside India)</label><input id="apPhone" type="tel" inputmode="tel" autocomplete="tel" placeholder="98xxxxxxxx or +39 312 345 6789" required>
<div class="row"><button class="btn btn-primary" type="submit" id="apGo">Send</button>
<button class="btn btn-ghost" type="button" id="apClose">Cancel</button></div>
<div class="said" id="apSaid" role="status"></div>
<p style="margin:12px 0 0;font-size:11.6px">By sending you agree to be contacted about this application. <a href="../privacy.html">Privacy</a>.</p>
</form></div></div>
<script>(function(){
  var b = document.getElementById('progMore'), box = document.getElementById('progs');
  if (!b || !box) return;
  var open = function(){ box.querySelectorAll('.prog.folded').forEach(function(a){ a.hidden = false; });
    b.parentNode.hidden = true; b.setAttribute('aria-expanded', 'true'); };
  b.addEventListener('click', open);
  /* A link straight to a programme that is behind the button opens it. */
  var h = location.hash.slice(1);
  if (h) { var t = document.getElementById(h); if (t && t.classList.contains('folded')) { open(); t.scrollIntoView(); } }
})();</script>
<script>
(function(){
  var sheet = document.getElementById('apSheet'), form = document.getElementById('apForm');
  var said = document.getElementById('apSaid'), cur = null;
  function post(body){
    return fetch('/api/apply', { method:'POST', credentials:'same-origin',
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify(Object.assign({ sourcePage: location.pathname,
        referrer: document.referrer || 'direct' }, body)) })
      .then(function(r){ return r.json().catch(function(){ return {}; }).then(function(d){
        if (!r.ok) { var e = new Error(d.error || 'That did not go through.'); e.needsPackage = !!d.needsPackage; throw e; }
        return d; }); });
  }
  function say(msg, cls){ said.textContent = msg; said.className = 'said ' + (cls || ''); }
  function open(b){
    cur = b; say('');
    document.getElementById('apT').textContent = 'Apply to ' + b.dataset.uni;
    document.getElementById('apLead').textContent = b.dataset.prog
      + '. Three details and a counsellor calls you back within one working day to start it.';
    sheet.classList.add('on');
    document.getElementById('apName').focus();
  }
  function shut(){ sheet.classList.remove('on'); }
  document.getElementById('apClose').onclick = shut;
  sheet.addEventListener('click', function(e){ if (e.target === sheet) shut(); });
  document.addEventListener('click', function(e){
    var b = e.target.closest('[data-apply]');
    if (!b) return;
    e.preventDefault();
    b.disabled = true;
    post({ id: b.dataset.apply }).then(function(d){
      b.disabled = false;
      /* Nobody signed in, at a with-a-package university: what the home page
         does for a locked row — the package is the way in, so show the
         packages on this page rather than a form nobody can act on yet. A
         free university gets the three-detail form, as on the home page. A
         signed-in student never lands here: their apply went on their list,
         or the server said it needs a package (below). */
      if (d.needDetails && b.dataset.fee === 'package' && document.getElementById('packages')) {
        var why = document.getElementById('pkgWhy');
        var note = document.getElementById('apNeed') || (function(){
          var d2 = document.createElement('div'); d2.id = 'apNeed'; d2.className = 'daadbox';
          d2.style.borderColor = '#e6d5a8'; d2.style.background = '#fdf6e6';
          why.parentNode.insertBefore(d2, why); return d2; })();
        note.innerHTML = '<b>' + b.dataset.prog.replace(/</g, '&lt;') + '</b> is applied to through a package. '
          + 'Choose one below — it opens at the checkout, and a counsellor files this application as part of it.';
        document.getElementById('packages').scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if (d.needDetails) return open(b);
      if (d.signedIn) {
        b.textContent = d.already ? 'On your list' : 'Added to your list';
        b.classList.add('btn-ghost');
        var go = document.createElement('a'); go.className = 'course'; go.href = '../dashboard.html';
        go.textContent = 'Open your dashboard'; b.parentNode.appendChild(go);
      }
    }).catch(function(err){
      b.disabled = false;
      if (err.needsPackage) {
        /* What the home page says in its modal, said here above the packages
           that are already on the page — then scroll to them. */
        var why = document.getElementById('pkgWhy');
        var box = document.getElementById('apNeed') || (function(){
          var d = document.createElement('div'); d.id = 'apNeed'; d.className = 'daadbox';
          d.style.borderColor = '#e6d5a8'; d.style.background = '#fdf6e6';
          (why || document.getElementById('programmes')).parentNode.insertBefore(d, why || document.getElementById('programmes'));
          return d; })();
        box.innerHTML = '<b>That one needs a package.</b> ' + String(err.message).replace(/</g, '&lt;');
        var h = document.getElementById('packages') || box;
        h.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      alert(err.message);
    });
  });
  form.addEventListener('submit', function(e){
    e.preventDefault();
    if (!cur) return;
    var name = document.getElementById('apName').value.trim();
    var email = document.getElementById('apEmail').value.trim();
    var phone = document.getElementById('apPhone').value.trim();
    if (!name || !email || !phone) return say('All three are needed to call you back.', 'bad');
    /* Round 169 (WEB-15): the contact form's rule. */
    if (!/\\p{L}/u.test(name)) return say('A name needs at least one letter.', 'bad');
    var go = document.getElementById('apGo'); go.disabled = true;
    post({ id: cur.dataset.apply, name: name, email: email, phone: phone, consent: 'apply' })
      .then(function(d){
        go.disabled = false;
        say('Sent. A counsellor will call you within one working day about ' + cur.dataset.uni + '.', 'ok');
        cur.textContent = 'Applied'; cur.disabled = true;
        setTimeout(shut, 2600);
      })
      .catch(function(err){ go.disabled = false; say(err.message, 'bad'); });
  });
})();
</script>`;

const SEASON = s => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
const dateShort = d => d ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

/** Everything the page needs about one university, or null. */
function universityOf(slug) {
  const u = universityRows(String(slug));
  if (!u) return null;
  u.extras = UNIS.cleanExtras(db.content('university:' + u.slug));
  return u;
}

/*
 * PATCH 170. "For German universities it's a package for students."
 *
 * At a German PUBLIC university the programme list is what a package buys,
 * so the page is locked the way Find University locks a public row: the
 * university itself (name, logo, city, about, official site) is shown — the
 * page is about it — but no programme name, fee or deadline leaves this
 * process. Private German universities and every other country: unchanged.
 *
 * Who sees the names, decided here from the database, never from the browser:
 *   - the office's finder gate: 'open' shows everything, 'names' the names
 *     but not the fees (the same two settings /api/catalogue honours);
 *   - staff (they hold the catalogue anyway);
 *   - a student with this university on their own shortlist (a counsellor
 *     put it there — it is theirs);
 *   - a student whose PAID entitlement reveals it: the biggest public_unis
 *     quota across their earned orders ('paid', 'owing', 'part'), spent on
 *     their shortlisted public universities first and then in catalogue
 *     order — exactly the walk /api/catalogue does (server/api.js), so a
 *     university the finder names for them is named here too, and one it
 *     withholds stays withheld.
 */
const EARNED_ORDER = new Set(['paid', 'owing', 'part']);
function isLockedKind(u) { return !!u && !!u.isPublic && String(u.country || '').toUpperCase() === 'DE'; }
function uniAccess(u, req) {
  const all = { names: true, fees: true };
  if (!isLockedKind(u)) return all;
  let gate = 'gated';
  try { const f = content.get('finder'); if (f && f.gate) gate = f.gate; } catch (e) { /* strictest */ }
  if (gate === 'open') return all;
  const names = gate === 'names' ? { names: true, fees: false } : null;
  const who = req ? whoIsIt(req) : null;
  if (!who) return names || { names: false, fees: false };
  if (who.role && who.role !== 'student') return all;
  let shortlist = [];
  try { shortlist = db.getShortlist(who.id) || []; } catch (e) { shortlist = []; }
  const ids = new Set(u.programmes.map(p => String(p.id)));
  if (shortlist.some(r => ids.has(String(r.prog_id)))) return all;
  let quota = 0;
  try {
    quota = (db.ordersFor(who.id) || []).filter(o => EARNED_ORDER.has(o.status))
      .reduce((n, o) => Math.max(n, Number(o.public_unis || 0)), 0);
  } catch (e) { quota = 0; }
  if (!quota) return names || { names: false, fees: false };
  const key = UNIS.uKeyOf(u.name);
  /* Patch 180: the public on-site rows, four columns — the same walk
     api.js entitlement() takes, without mapping every on-site row. */
  const cat = (typeof db.publicOnSite === 'function' ? db.publicOnSite() : db.rowsOnSite().filter(r => r.is_public))
    .map(r => ({ id: r.id, uKey: UNIS.uKeyOf(r.university), isPublic: true, searchOnly: false }));
  const named = new Set();
  const mine = new Set(shortlist.filter(r => r.is_public).map(r => String(r.prog_id)));
  if (mine.size) {
    for (const p of cat) {
      if (named.size >= quota) break;
      if (p.isPublic && mine.has(String(p.id))) named.add(p.uKey);
    }
  }
  for (const p of cat) {
    if (named.has(key) || named.size >= quota) break;
    if (p.isPublic && !p.searchOnly) named.add(p.uKey);
  }
  return named.has(key) ? all : (names || { names: false, fees: false });
}

/* Round 178: the start of a university's line on a list — "Public · Berlin · ",
   or just "Seattle · " when its status is not known (UNIS.typeLabel: an
   agent-portal import). Always ends in the separator the fee follows. */
const uniLead = u => [UNIS.typeLabel(u), u.city ? esc(u.city) : ''].filter(Boolean).concat(['']).join(' · ');

function universityPage(u, req) {
  const t = templates();
  if (!t) return null;
  const countries = liveCountries();
  const c = countries[u.country] || { name: u.country, flag: '' };
  const x = u.extras || UNIS.cleanExtras(null);
  const url_ = absolute('/university/' + u.slug);
  const n = u.programmes.length;
  const called = u.shortName && u.shortName !== u.name ? u.shortName : '';
  const free = u.feeModel === 'free';
  /* The DAAD listing for this institution — Germany's own register of what
     it offers internationally. German universities only; typed on the
     University pages tab, or shipped in daad.js. */
  const daad = DAAD.daadUrl(u.slug, x.daad);

  const feeLine = u.feeOnRequest ? 'Fees from a counsellor'
    : u.feeMin == null ? 'Fees to be confirmed'
    : u.feeMin === 0 && u.feeMax === 0 ? 'No tuition — public university'
    : u.feeMin === u.feeMax ? UNIS.money(u.feeMin)
    /* Round 169 (WEB-14): never "₹0 to ₹38.5 lakh" — a tuition-free
       programme still has a semester fee and living costs, so the free end
       is said in words. */
    : u.feeMin === 0 ? 'No tuition fee on some programmes; others up to ' + UNIS.money(u.feeMax)
    : UNIS.money(u.feeMin) + ' to ' + UNIS.money(u.feeMax);

  const title = x.metaTitle
    || (called ? called + ' (' + u.name + ')' : u.name) + ' — courses, fees & deadlines';
  /* Round 176: no programme count in the description of a page whose
     programmes are locked (uniAccess — decided below, before the body). */
  const lockedDesc = isLockedKind(u) && !uniAccess(u, req).names;
  const desc = x.metaDesc
    /* Patch 183 (owner): no count in the description either (it is what
       Google and every share preview show a visitor). */
    || u.name + (u.city ? ' in ' + u.city : '') + ', ' + c.name + ': ' + (lockedDesc || true ? 'programmes' : n + ' programme'
      + (n === 1 ? '' : 's')) + ' for Indian students — ' + feeLine.toLowerCase()
      + (u.seasons.length ? ', ' + u.seasons.map(SEASON).join(' and ').toLowerCase() + ' intake' + (u.seasons.length > 1 ? 's' : '') : '')
      + ', the CGPA you need, and how to apply' + (free ? ' free through Glovels.' : ' with Glovels.');

  /* The next deadline across every programme, for the fact box. */
  const soonest = u.programmes.flatMap(p => (p.intakes || []).filter(i => i && i.deadline)
    .map(i => ({ season: i.season, at: UNIS.nextOn(i.deadline) }))).filter(i => i.at)
    .sort((a, b) => a.at - b.at)[0];

  const cgpa = u.minCgpa != null ? u.minCgpa.toFixed(1) + '+ on 10'
    : (u.isPublic && c.minCgpaPublic ? c.minCgpaPublic + '+ on 10 (' + c.name + ' public)'
      : (!u.isPublic && c.minCgpaPrivate ? c.minCgpaPrivate + '+ on 10' : 'Assessed on your profile'));

  /* Round 175: no "Programmes we track: N". Numbers are not required on a
     public page, and a public university's programme count was one of the
     three facts that picked it out from a locked finder row. */
  const facts = [
    /* Round 178: no Type row when the status is not known (UNIS.typeLabel). */
    UNIS.typeLabel(u) ? ['Type', UNIS.typeLabel(u) + ' university'] : null,
    ['Applying through Glovels', free ? 'Free — we are affiliated' : 'With a package'],
    ['Total cost', feeLine],
    ['Intakes', u.seasons.length ? u.seasons.map(SEASON).join(' & ') : 'Ask a counsellor'],
    ['Next deadline', soonest ? SEASON(soonest.season) + ' · ' + dateShort(soonest.at) : '—'],
    ['CGPA', cgpa],
    u.germanGpa != null ? ['German grade', 'up to ' + u.germanGpa.toFixed(1)] : null,
    u.city ? ['City', u.city + ', ' + c.name] : ['Country', c.name],
  ].filter(Boolean);

  const about = x.about
    ? PROSE.render(x.about)
    : '<p>' + esc(u.name) + ' is a ' + (UNIS.typeLabel(u) ? UNIS.typeLabel(u).toLowerCase() + ' ' : '') + 'university'
      + (u.city ? ' in ' + esc(u.city) : '') + ', ' + esc(c.name) + '. Glovels tracks '
      /* Patch 183 (owner): no counts for a visitor — "programmes", not "445 programmes". */
      + 'programmes here'
      + (u.fields.length ? ' in ' + esc(u.fields.slice(0, 4).join(', ')) : '') + ', with '
      + (u.tuitionFree ? 'no tuition fees' : u.feeOnRequest ? 'fees from a counsellor' : u.feeMin == null ? 'fees to be confirmed' : 'total costs from ' + esc(UNIS.money(u.feeMin)))
      + (u.seasons.length ? ' and ' + esc(u.seasons.map(SEASON).join(' and ').toLowerCase())
        + ' intake' + (u.seasons.length > 1 ? 's' : '') : '')
      + '. ' + (free
        ? 'We are affiliated with the university, so applying through Glovels costs you nothing — '
          + 'a counsellor checks your profile, prepares the file and follows it up.'
        : 'Applications here are filed by a counsellor as part of a Glovels package: the '
          + 'shortlist, the SOP and the follow-up are done for you.')
      + '</p>';

  /* "We can give an option, More programmes, then it opens the complete
     list." The first few are on the page as it loads — the ones the office
     put on the site ahead of the search-only ones — and the rest sit behind
     one button. All of them are in the HTML, so Google reads every programme
     and a link to #<programme> lands on it whether it was among the first
     or not (the script opens the list when the address names one). */
  const PROG_FIRST = 6;
  const access = uniAccess(u, req);
  /* Round 176 (owner, go-live): a page whose programme names are locked
     lists at most LOCKED_CAP of them and says nothing about how many there
     are — not in the description, the pill, the paragraph, the lock note or
     the button. "Numbers not required", and the count was one of the facts
     that picked a public university out of a locked finder row. */
  const LOCKED_CAP = require('./server/find.js').LOCKED_CAP;
  const lockedPage = !access.names;
  const ordered = u.programmes.slice().sort((a, b) => (!!a.searchOnly - !!b.searchOnly)).slice(0, lockedPage ? LOCKED_CAP : undefined);
  /* Patch 183 (owner: no counts for visitors or students): the number goes
     only to the office (staff keep "Show all N programmes"). */
  const staffViewer = (() => { try { const w = req ? whoIsIt(req) : null; return !!(w && w.role && w.role !== 'student' && w.role !== 'partner'); } catch (e) { return false; } })();
  const nShown = lockedPage || !staffViewer ? null : n;
  /* Patch 170: a locked row — level, field and what it asks for (CGPA,
     German grade: requirements, not identities, as on the finder's locked
     row); the name, fee and deadlines blurred placeholders; no id, no course
     link, no Apply — Unlock, to the packages, as the finder's does. */
  const blur = n => '█'.repeat(Math.max(6, Math.min(48, Number(n) || 18)));
  const lockedRow = (p, i) => {
    const folded = i >= PROG_FIRST;
    /* Round 176: a fixed blur (two widths by position), never the hidden
       name's length — the finder's rule (find.js, round 175). */
    return '<article class="prog locked' + (folded ? ' folded' : '') + '" id="prog-' + (i + 1) + '"' + (folded ? ' hidden' : '') + '>'
      + '<div><h3><span class="masked" aria-hidden="true">' + blur(i % 2 ? 26 : 22) + '</span>'
      + '<span class="offscreen">A programme at a German public university. Its name, fee and deadlines are part of our packages.</span></h3>'
      + '<p class="meta"><b>' + esc(UNIS.levelOf(p.level)) + '</b>'
      + (p.field ? ' · ' + esc(p.field) : '')
      + ' · <span class="masked" aria-hidden="true">████████</span>'
      + ' · <span class="masked" aria-hidden="true">██████████████</span>'
      + (p.minCgpa != null ? ' · CGPA ' + esc(Number(p.minCgpa).toFixed(1)) + '+' : '')
      + (p.germanGpa != null ? ' · German grade up to ' + esc(Number(p.germanGpa).toFixed(1)) : '')
      + '</p></div>'
      + '<div class="act"><span class="lockword">Locked</span>'
      + '<a class="btn btn-sm btn-navy" href="index.html#packages" data-unlock>Unlock</a></div></article>';
  };
  const progs = ordered.map((p, i) => {
    if (!access.names) return lockedRow(p, i);
    const folded = i >= PROG_FIRST;
    const dl = (p.intakes || []).filter(i => i && i.deadline)
      .map(i => ({ season: i.season, at: UNIS.nextOn(i.deadline) })).filter(i => i.at)
      .sort((a, b) => a.at - b.at);
    const fee = Number(p.totalInr) || 0;
    const courseUrl = /^https?:\/\//i.test(String(p.url || '')) ? p.url : '';
    const fm = p.feeModel === 'free' || p.feeModel === 'package' ? p.feeModel
      : (p.isPublic ? 'package' : 'free');
    return '<article class="prog' + (folded ? ' folded' : '') + '" id="' + esc(UNIS.slugOf(p.program)) + '"' + (folded ? ' hidden' : '') + '>'
      + '<div><h3>' + GUIDES.progTitleLink(u, p) + '</h3><p class="meta">'
      + '<b>' + esc(UNIS.levelOf(p.level)) + '</b>'
      + (p.field ? ' · ' + esc(p.field) : '')
      /* Round 178: an indicative (agent-portal) fee is the counsellor's,
         never the page's — "Fees from a counsellor", whoever is reading. */
      + (p.feeIndicative ? ' · <b>Fees from a counsellor</b>'
        : access.fees ? ' · <b>' + (fee ? esc(UNIS.money(fee)) + ' total' : 'No tuition') + '</b>' : ' · <b>Fee with a package</b>')
      + (dl.length ? ' · ' + dl.map(d => esc(SEASON(d.season)) + ' intake, apply by '
        + esc(dateShort(d.at))).join('; ') : '')
      + (p.minCgpa != null ? ' · CGPA ' + esc(Number(p.minCgpa).toFixed(1)) + '+' : '')
      + (p.germanGpa != null ? ' · German grade up to ' + esc(Number(p.germanGpa).toFixed(1)) : '')
      + '</p></div>'
      + '<div class="act">'
      + (courseUrl ? '<a class="course" href="' + esc(courseUrl) + '" target="_blank" rel="noopener nofollow">Course page ↗</a>' : '')
      + '<button type="button" class="btn btn-sm ' + (fm === 'free' ? 'btn-primary' : 'btn-gold')
        + '" data-apply="' + esc(p.id) + '" data-fee="' + fm + '" data-uni="' + esc(u.name) + '" data-prog="' + esc(p.program) + '">'
        + (fm === 'free' ? 'Apply free' : 'Apply') + '</button>'
      + '</div></article>';
  }).join('');

  /* Only the ones the office put on the site. A search-only university is
     reached from Google and the search box, not from a list — a list of
     every university in the catalogue is what "search only" exists to avoid. */
  const others = listedUniversities(u.country).filter(o => o.slug !== u.slug);
  /* Round 178: the FAQ (and its FAQPage record), in general terms from the rows. */
  const uniFaq = GUIDES.uniFaq(u, c);
  const othersBlock = others.length
    ? '<h2>Other universities in ' + esc(c.name) + '</h2><ul class="uni-others">'
      /* Round 176: no programme count beside a neighbour — numbers are not
         for the visitor, and a public university's count picked it out. */
      + others.slice(0, 40).map(o => '<li><a href="' + esc(o.slug) + '">' + esc(o.name) + '</a></li>').join('')
      + '</ul>'
    : '';

  const body =
      '<div class="uni-lead">'
    + (UNIS.typeLabel(u) ? '<span class="pill ' + (u.isPublic ? 'pub' : 'priv') + '">' + UNIS.typeLabel(u) + '</span>' : '')
    + '<span class="pill">' + (require('./server/find.js').flagImg(u.country, c.name, 20) || esc(c.flag || '')) + ' ' + esc(c.name) + '</span>'
    + (u.city ? '<span class="pill">' + esc(u.city) + '</span>' : '')
    /* Patch 183 (owner): no programme-count pill. */
    /* Round 169 (WEB-05): the office's address for the university when set
       (University pages → Official website), otherwise the domain most of
       its course pages sit on; no chip when neither exists. */
    + ((x.website || u.url) ? '<a class="pill" href="' + esc(x.website || u.url) + '" target="_blank" rel="noopener nofollow">Official site ↗</a>' : '')
    + (daad ? '<a class="pill daad" href="' + esc(daad) + '" target="_blank" rel="noopener">DAAD listing ↗</a>' : '')
    + '</div>'
    + (PROSE.safeImg(x.cover) ? '<figure class="uni-cover"><img src="' + esc(x.cover) + '" alt="' + esc(u.name) + '" decoding="async"></figure>' : '')
    /* Round 178: the direct answer and the subjects (fields, never names). */
    + GUIDES.uniAnswer(u, c)
    + '<div class="factbox">' + facts.map(f => '<div><span>' + esc(f[0]) + '</span><b>' + esc(f[1]) + '</b></div>').join('') + '</div>'
    + '<h2>About ' + esc(called || u.name) + '</h2>' + about
    + (daad
        ? '<div class="daadbox"><b>On the DAAD.</b> ' + esc(called || u.name) + ' is listed in the DAAD\'s '
          + 'International Programmes database — the German Academic Exchange Service\'s own register of '
          + 'what German universities offer international students. '
          + '<a href="' + esc(daad) + '" target="_blank" rel="noopener">See every programme it lists for '
          + esc(called || u.name) + ' ↗</a> — the fees, deadlines and language requirements there are the '
          + 'university\'s own words.</div>'
        : '')
    + '<h2 id="programmes">Programmes at ' + esc(called || u.name) + '</h2>'
    + (access.names
      ? '<p>Every programme below is one we have placed students in or checked ourselves. '
        + 'Fees are the total for the whole course, in rupees at today\'s rate; deadlines are the '
        + 'university\'s and come round every year.</p>'
      : '<p class="uni-locknote"><b>Programme names at German public universities are part of our packages.</b> '
        + 'We track programmes here'
        + (u.fields.length ? ' in ' + esc(u.fields.join(', ')) : '')
        + '. <a href="index.html#packages">See the packages</a> — the names, fees and deadlines open with one.</p>')
    + '<div class="progs" id="progs">' + progs + '</div>'
    + (ordered.length > PROG_FIRST ? '<p class="progmore"><button type="button" class="btn btn-ghost" id="progMore" aria-expanded="false" aria-controls="progs">'
      + (nShown == null ? 'Show more programmes' : 'Show all ' + nShown + ' programmes') + '</button></p>' : '')
    + (lockedPage && n > ordered.length ? '<p class="uni-locknote">More programmes here match — <a href="index.html#packages">a package opens them</a>.</p>' : '')
    + packagesBlock(u, c)
    + '<h2>How applying works</h2>'
    + '<ol class="uni-steps">'
    + '<li><b>1. Press Apply</b>Three details, and a counsellor calls you within one working day. '
      + 'Signed in already? It goes straight onto your list.</li>'
    + '<li><b>2. Your profile is read properly</b>Marksheets, backlogs, tests. You are told which '
      + 'programmes here you actually clear before anything is filed.</li>'
    + '<li><b>3. We file it</b>' + (free
        ? 'Free at this university — we are affiliated with it, so the application, the SOP and the follow-up cost you nothing.'
        : 'Through a Glovels package: SOP, documents, the application itself and every follow-up until the decision.')
      + '</li>'
    + '</ol>'
    + '<p style="margin-top:22px"><a class="btn btn-primary" href="../index.html#counsel">Book free counselling</a> '
    + '<a class="btn btn-ghost" href="../index.html#results">See how you match</a></p>'
    + uniFaq.html
    + othersBlock
    + '<p style="margin-top:26px"><a class="btn btn-ghost" href="../university">All universities</a></p>';

  const jsonld = [{
    '@context': 'https://schema.org', '@type': 'CollegeOrUniversity',
    name: u.name, alternateName: called || undefined, url: x.website || u.url || url_,
    address: { '@type': 'PostalAddress', addressLocality: u.city || undefined, addressCountry: u.country },
    sameAs: [u.url, daad].filter(Boolean),
  }, {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: absolute('/') },
      { '@type': 'ListItem', position: 2, name: 'Universities', item: absolute('/university') },
      { '@type': 'ListItem', position: 3, name: u.name, item: url_ },
    ],
  }];

  const page = fill(t.page, Object.assign(metaHoles({
    title, desc, canonical: url_,
    keywords: [u.name, called, u.city, c.name, 'study in ' + c.name, 'fees', 'admission', 'Indian students']
      .filter(Boolean).join(', '),
    image: PROSE.safeImg(x.cover) ? x.cover : DEFAULT_OG,
    imageAlt: u.name, type: 'website', indexable: !x.hidden,
    jsonld: jsonld[0],
  }), {
    H1: esc(u.name),
    /* Round 15 Oct (6): no programme count in the banner (owner rule); the
       chips say what kind of university and where. */
    HERO: HERO.attrs({ eyebrow: 'Study in ' + c.name, chips: [
      UNIS.typeLabel(u) ? [UNIS.typeLabel(u), 'university'] : null,
      [u.city || c.name, u.city ? c.name : 'study abroad'],
    ].filter(Boolean) }),
    DATELINE: esc((called ? called + ' · ' : '') + (UNIS.typeLabel(u) ? UNIS.typeLabel(u) + ' university' + (u.city ? ' in ' + u.city : '') + ', '
      : (u.city ? u.city + ', ' : '')) + c.name),
    CRUMBS: '<a href="../index.html">Home</a> / <a href="../university">Universities</a> / ' + esc(called || u.name),
    BODY: body,
  }));
  /* The logo beside the headline, on a white tile — the hero is navy — when
     logos/ has one (server/logos.js). The <h1> itself is left exactly as it
     was: the tests, and anything else that reads the headline, find it. */
  const withLogo = u.logo
    ? page.replace('<h1>' + esc(u.name) + '</h1>', '<div class="uni-head"><img class="uni-logo" src="' + esc(u.logo)
      + '" alt="' + esc(u.name) + ' logo" width="160" height="72" decoding="async"><h1>' + esc(u.name) + '</h1></div>')
    : page;
  /* The breadcrumb record beside the university's own, the stylesheet, and
     the apply sheet. */
  return rootLinks(withLogo.replace('</head>', UNI_CSS + GUIDES.css + '<script type="application/ld+json">'
      + JSON.stringify(jsonld[1]).replace(/</g, '\\u003c') + '</script>'
      + '<script type="application/ld+json">' + JSON.stringify(uniFaq.ld).replace(/</g, '\\u003c') + '</script>\n</head>')
    .replace('</body>', UNI_JS + '</body>'));
}

/*
 * The page template's links are written for a page at the root — `about-us.html`,
 * `index.html#counsel` — and this page lives one level down at
 * /university/<slug>, where the browser resolves them to
 * /university/about-us.html and every menu link is a 404. ("Home is not coming
 * after going to a university page.") So every relative page link becomes a
 * root one: `index.html` → `/`, `about-us.html` → `/about-us`, `../x.html` the
 * same. Links to other universities (`href="tu-munich"`), anchors, mailto and
 * full addresses are left alone.
 */
function rootLinks(html) {
  return html.replace(/href="(?:\.\.\/)?([a-z0-9][a-z0-9-]*)\.html(#[^"]*)?"/g, (m, name, hash) =>
    'href="' + (name === 'index' ? '/' : '/' + name) + (hash || '') + '"')
    .replace(/href="(?:\.\.\/)?university"/g, 'href="/university"')
    .replace(/(href|src)="(?:\.\.\/)?(favicon\.(?:png|svg)|og\/[^"]+|assets\/[^"]+|app\.webmanifest|icon-\d+\.png)"/g,
      (m, attr, file) => attr + '="/' + file + '"');
}

/*
 * The packages a student at THIS university would buy.
 *
 * "Packages or other-country packages are not showing when the university is
 *  not free to apply." A university we are not partnered with is applied to
 * through a package, and the page said so and pointed at the home page. Now
 * the packages themselves are on the page: Germany's own set for a German
 * university, the Other-countries set for the rest, priced as the office has
 * them today, each button opening that package's checkout on the home page.
 * A free-to-apply university gets none — Apply is the button there.
 */
function packagesBlock(u, country) {
  /* A free-to-apply university needs none: Apply is the button there, and it
     behaves as it does on the home page. */
  if (u.feeModel === 'free') return '';
  let pk = null;
  try { pk = content.get('packages'); } catch (e) { pk = null; }
  const tabs = (pk && Array.isArray(pk.tabs) && pk.tabs.length ? pk.tabs
    : [{ key: 'study', label: 'Germany' }, { key: 'other', label: 'Other countries' }]);
  const all = (pk && Array.isArray(pk.items) ? pk.items : []).filter(p => p && p.active !== false);
  if (!all.length) return '';
  const money = n => '₹' + Number(n || 0).toLocaleString('en-IN');
  const card = p => {
    const priced = p.sell && Number(p.priceInr) > 0 && !p.priceBroken;
    return '<article class="upkg' + (p.featured ? ' featured' : '') + '">'
      + (p.ribbon ? '<span class="ribbon">' + esc(p.ribbon) + '</span>' : '')
      + '<h3>' + esc(p.title) + '</h3>'
      + (p.desc ? '<p>' + esc(p.desc) + '</p>' : '')
      + (p.unlocks ? '<div class="quota">Reveals <b>' + Number(p.unlocks) + '</b> public universit'
        + (Number(p.unlocks) === 1 ? 'y' : 'ies') + '</div>' : '')
      + (Array.isArray(p.features) && p.features.length
        ? '<ul>' + p.features.slice(0, 5).map(f => '<li>' + esc(f) + '</li>').join('') + '</ul>' : '')
      + '<div class="foot">'
      + (priced
        ? '<div class="price">' + (p.priceFrom ? '<span class="from">From</span>' : '') + esc(money(p.priceInr))
          + (p.priceNote ? '<span class="note">' + esc(p.priceNote) + '</span>' : '') + '</div>'
          + '<a class="btn ' + (p.featured || p.primary ? 'btn-primary' : 'btn-ghost') + ' btn-sm" href="/?buy='
          + encodeURIComponent(p.id) + '#packages">Choose ' + esc(p.title) + '</a>'
        : '<div class="price"><span class="note">' + esc(p.quote || 'Priced after we assess your case') + '</span></div>'
          + '<a class="btn btn-ghost btn-sm" href="/#counsel">Ask a counsellor</a>')
      + '</div></article>';
  };
  /* Every tab the home page shows, the one for this university's country open
     first: Germany's set for a German university, Other countries for the rest. */
  const mine = u.country === 'DE' ? 'study' : 'other';
  const panes = tabs.map(t => ({ t, items: all.filter(p => p.tab === t.key) })).filter(x => x.items.length);
  if (!panes.length) return '';
  const open = panes.some(x => x.t.key === mine) ? mine : panes[0].t.key;
  return '<h2 id="packages">Packages that cover ' + esc(u.shortName || u.name) + '</h2>'
    + '<p id="pkgWhy">' + esc(u.name) + ' is applied to through a Glovels package: the shortlist, the SOP, the application itself '
        + 'and every follow-up until the decision. The same packages as on the home page, at today\'s prices — press one and it opens at the checkout.'
    + '</p>'
    + '<div class="utabs" role="tablist">' + panes.map(x =>
      '<button type="button" class="utab' + (x.t.key === open ? ' on' : '') + '" data-utab="' + esc(x.t.key)
      + '" role="tab" aria-selected="' + (x.t.key === open) + '">' + esc(x.t.label) + '</button>').join('') + '</div>'
    + panes.map(x => '<div class="upkgs" data-upane="' + esc(x.t.key) + '"' + (x.t.key === open ? '' : ' hidden') + '>'
      + x.items.map(card).join('') + '</div>').join('')
    + '<script>document.querySelectorAll(".utab").forEach(function(b){b.onclick=function(){'
    + 'document.querySelectorAll(".utab").forEach(function(x){x.classList.toggle("on",x===b);x.setAttribute("aria-selected",x===b);});'
    + 'document.querySelectorAll("[data-upane]").forEach(function(p){p.hidden=p.dataset.upane!==b.dataset.utab;});};});</script>';
}

/* A 40px tile for a list row: the logo on white, or the initials on navy —
   the same tile the finder draws. */
function uniTile(u) {
  if (u.logo) return '<span class="ulogo img"><img src="' + esc(u.logo) + '" alt="" loading="lazy" decoding="async" width="34" height="34"></span>';
  const ini = String(u.shortName || u.name || '').replace(/[^A-Za-z ]/g, '').split(/\s+/)
    .filter(w => w && !/^(of|the|and|for|in|de|der|die|und)$/i.test(w)).slice(0, 2).map(w => w[0].toUpperCase()).join('') || 'U';
  return '<span class="ulogo ini" aria-hidden="true">' + esc(ini) + '</span>';
}

function universitiesIndexPage() {
  const t = templates();
  if (!t) return null;
  const countries = liveCountries();
  /* The ones on the site. Search-only universities have pages and are in the
     sitemap, but the list is not where a student meets them: they come up in
     the search box, and on Google. */
  const hidden = hiddenUniversitySlugs();
  const shown = listedUniversities().filter(u => !hidden.has(u.slug));
  const unlisted = Math.max(0, db.countUniversities({}) - db.countUniversities({ listed: true }));
  const byCountry = new Map();
  shown.forEach(u => { if (!byCountry.has(u.country)) byCountry.set(u.country, []); byCountry.get(u.country).push(u); });
  const order = [...byCountry.keys()].sort((a, b) => byCountry.get(b).length - byCountry.get(a).length);
  const body = order.map(code => {
    const c = countries[code] || { name: code, flag: '' };
    const list = byCountry.get(code);
    /* Round 176: no university count in the heading — numbers are not for
       the visitor. */
    return '<h2 id="' + esc(UNIS.slugOf(c.name)) + '">' + (require('./server/find.js').flagImg(code, c.name, 28) || esc(c.flag || '')) + ' ' + esc(c.name) + '</h2>'
      + '<ul class="ulist">' + list.map(u =>
        '<li><a class="haslogo" href="university/' + esc(u.slug) + '">' + uniTile(u) + '<span><b>' + esc(u.name) + '</b><small>'
        + uniLead(u)
        + (u.feeOnRequest ? 'fees from a counsellor' : u.feeMin == null ? 'fees to be confirmed' : u.feeMin === 0 ? (u.feeMax === 0 ? 'no tuition' : 'no tuition on some programmes') : 'from ' + esc(UNIS.money(u.feeMin)))
        + (u.feeModel === 'free' ? ' · free to apply through us' : '')
        + (DAAD.daadUrl(u.slug, UNIS.cleanExtras(db.content('university:' + u.slug)).daad) ? ' · on the DAAD' : '')
        /* Round 175: no programme count — numbers are not required, and a
           public university's count helped pick it out of a locked row. */
        + '</small></span><span class="n">Programmes →</span></a></li>').join('')
      + '</ul>';
  }).join('') || '<p style="color:var(--muted)">No universities are on the site yet.</p>';

  const page = fill(t.page, Object.assign(metaHoles({
    title: 'Universities abroad for Indian students — fees, intakes & how to apply',
    desc: 'Universities across ' + destinationCount() + ' countries that Glovels places '
      + 'students at: public and private, what each costs in total, when to apply, and which '
      + 'ones you can apply to free through us.',
    canonical: absolute('/university'),
    keywords: 'universities abroad, study abroad universities, public universities germany, fees, intakes, Indian students',
    image: DEFAULT_OG, imageAlt: 'Glovels — universities abroad', type: 'website', indexable: true,
    jsonld: {
      '@context': 'https://schema.org', '@type': 'ItemList',
      name: 'Universities Glovels places students at',
      itemListElement: shown.slice(0, 100).map((u, i) => ({
        '@type': 'ListItem', position: i + 1, name: u.name, url: absolute('/university/' + u.slug),
      })),
    },
  }), {
    H1: 'Universities we place students at',
    /* Patch 183: the destinations (owner: "15 destination countries"). */
    DATELINE: 'Universities in ' + destinationCount() + ' countries'
      + (unlisted ? ', and more you can search for' : '') + '. Every one has its own page '
      + 'with the programmes we track, what they cost in total, and a way to apply.',
    CRUMBS: '<a href="index.html">Home</a> / Universities',
    BODY: USEARCH_HTML
      + '<p class="lead">Pick a university to see its programmes, fees, intake deadlines and the CGPA '
      + 'it asks for. Not sure which ones you clear? <a href="index.html#results">The finder</a> reads '
      + 'your profile and tells you.</p>' + body,
  }));
  return page.replace('</head>', UNI_CSS + '</head>').replace('</body>', USEARCH_JS + '</body>');
}

/*
 * A few universities on a destination page.
 *
 * "We show via search or a dropdown on the home page; a few universities on
 *  the country pages; the other universities are displayed whenever there is
 *  a specific search from Google or in the search bar."
 *
 * The country page is static — written by build_destinations.py — and this
 * puts that country's universities into it as it goes out, fifty at most,
 * in front of the "Universities in X" button — on-the-site ones first, then
 * search-only ones, which have pages too. Past fifty they are counted, not
 * listed: "and 140 more you can search for". The page is not touched on
 * disk, so a rebuild cannot lose it and a country with no university gets no
 * empty heading.
 */
const DEST_CSS = `<style>/* GLOVELS-DEST-UNIS */
.ulist{list-style:none;padding:0;margin:14px 0 8px;display:grid;gap:10px;grid-template-columns:repeat(auto-fill,minmax(280px,1fr))}
.ulist li a{display:grid;grid-template-columns:1fr auto;gap:10px;align-items:center;background:var(--paper);
  border:1px solid var(--line);border-radius:12px;padding:13px 16px;text-decoration:none;color:inherit}
.ulist li a:hover{border-color:var(--navy-700)}
.ulist b{font:700 14.6px/1.35 var(--sans);color:var(--navy-900)}
.ulist small{display:block;margin-top:3px;font:400 12.2px/1.5 var(--sans);color:var(--muted)}
.ulist .n{font:700 12px/1.3 var(--sans);color:var(--navy-700);white-space:nowrap}
.umore{font:400 13.6px/1.6 var(--sans);color:var(--muted);margin:0 0 6px}
.ufilter{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:14px 0 6px;padding:14px;
  background:var(--paper);border:1px solid var(--line);border-radius:14px}
.ufilter .field label{display:block;font:600 11.2px/1.4 var(--sans);letter-spacing:.05em;text-transform:uppercase;color:var(--muted);margin:0 0 4px}
.ufilter select,.ufilter input{width:100%;height:40px;padding:0 10px;border:1.5px solid var(--line);border-radius:10px;background:#fff;
  font:400 13.4px/1.4 var(--sans);color:var(--navy-900)}
.ufilter select:focus,.ufilter input:focus{outline:none;border-color:var(--navy-700)}
.ufilter .act{display:flex;align-items:flex-end}
.ufilter .act .btn{height:40px;width:100%;justify-content:center}
.ucount{font:700 13px/1.5 var(--sans);color:var(--navy-800);margin:8px 0 0}
</style>`;
const DEST_MAX = 50;

/*
 * A "Study in …" page for a destination the office adds.
 *
 * "Admin should be able to add new countries and their universities."
 *
 * Fifteen countries have a page written for them on disk, at the addresses
 * glovels.com had (study-in-usa, study-in-czechrepublic). A destination added
 * on the Catalogue → Destinations tab has no file, so the server writes its
 * page on request from what the office typed there — the CGPA bars, the
 * funds, the tests, the documents — with the same university list, filters
 * and search box the written pages carry. It joins the Study Abroad menu on
 * every page and the sitemap. Write a page for it in build_destinations.py
 * later if it earns one; the file wins the moment it exists.
 */
const STUDY_SLUGS = { DE: 'germany', CA: 'canada', GB: 'united-kingdom', IE: 'ireland', PL: 'poland',
  ES: 'spain', IT: 'italy', US: 'usa', AU: 'australia', FR: 'france', CZ: 'czechrepublic',
  FI: 'finland', SG: 'singapore', JP: 'japan', NZ: 'new-zealand' };
const studySlugOf = c => STUDY_SLUGS[c.code] || UNIS.slugOf(c.name);
const hasStudyFile = slug => fs.existsSync(path.join(ROOT, 'study-in-' + slug + '.html'));
/** The active destinations without a page on disk — the ones the office added. */
function addedDestinations() {
  return Object.values(liveCountries()).filter(c => c.active !== false && c.name && !hasStudyFile(studySlugOf(c)));
}
const countryByStudySlug = want => Object.values(liveCountries()).find(c => studySlugOf(c) === want) || null;

/*
 * What a destination page says when we have nothing listed for it.
 *
 * Deliberately short on reasons. These are placements arranged one at a time,
 * and which ones are open depends on the student's marks and intake — so the
 * honest thing and the useful thing are the same sentence: it is not published,
 * tell us what you are after. The form is the site's own enquiry form and
 * lands in the same leads book as every other one.
 */
function noListingBlock(c) {
  const name = esc((c && c.name) || 'this destination');
  return '<h2 id="universities">Universities in ' + name + '</h2>'
    + '<div class="nolist">'
    + '<p class="nl-lead">We do not list universities for ' + name + ' publicly. These '
    + 'placements are arranged directly, and which of them are open depends on your '
    + 'marks, your subject and the intake you are aiming for \u2014 a counsellor holds '
    + 'that list.</p>'
    + '<p class="nl-lead">Leave your number and a counsellor will come back to you with '
    + 'what is actually available for ' + name + '.</p>'
    + '<form class="nl-form" id="nlForm" novalidate>'
    +   '<input id="nlName" placeholder="Your name" aria-label="Your name" autocomplete="name">'
    +   '<input id="nlPhone" placeholder="Mobile" aria-label="Mobile number" inputmode="tel" autocomplete="tel">'
    +   '<input id="nlEmail" placeholder="Email" aria-label="Email" inputmode="email" autocomplete="email">'
    +   '<input class="nl-hp" id="nlWeb" tabindex="-1" autocomplete="off" aria-hidden="true">'
    +   '<label class="nl-ok"><input type="checkbox" id="nlOk"><span>I agree that Glovels may contact me about my enquiry. I can ask for my details to be deleted at any time.</span></label>'
    +   '<button type="submit" class="btn btn-primary" id="nlGo">Send to a counsellor</button>'
    + '</form>'
    + '<p class="nl-err" id="nlErr" role="alert" hidden></p>'
    + '<input type="hidden" id="nlDest" value="' + esc((c && c.code) || '') + '">'
    + '</div>';
}

const NOLIST_CSS = `<style>
.nolist{background:var(--paper,#faf8f3);border:1px solid var(--line,#e6e9ee);border-radius:14px;
  padding:26px;margin:18px 0 26px}
.nl-lead{margin:0 0 12px;font:400 14.6px/1.7 var(--sans,inherit);color:var(--navy-800,#1d2b3a)}
.nl-form{display:flex;flex-wrap:wrap;gap:9px;margin-top:18px}
.nl-form input{flex:1 1 170px;min-width:0;padding:11px 13px;border:1px solid var(--line,#e6e9ee);
  border-radius:10px;font:400 14px/1.4 var(--sans,inherit);background:#fff}
.nl-form input:focus{outline:2px solid var(--blue,#1a4fb4);outline-offset:1px}
.nl-form .btn{flex:0 0 auto}
.nl-ok{flex:1 1 100%;display:flex;gap:8px;align-items:flex-start;font:400 12.6px/1.5 var(--sans,inherit);color:var(--muted,#5d6b7a)}
.nl-ok input{flex:0 0 auto!important;width:auto;margin-top:3px}
.nl-hp{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}
.nl-err{margin:11px 0 0;font:600 13px/1.5 var(--sans,inherit);color:#c0392b}
@media (max-width:560px){.nl-form input,.nl-form .btn{flex:1 1 100%}}
</style>`;

/* Round 178: delegated, so the same form drawn later by the finder (an empty
   result, find.js askFormHtml) sends too. */
const NOLIST_JS = `<script>(function(){
  document.addEventListener('submit', function(e){
    var f = e.target;
    if (!f || f.id !== 'nlForm') return;
    e.preventDefault();
    var err = document.getElementById('nlErr');
    function show(t){ if (!err) return; err.textContent = t || ''; err.hidden = !t; }
    var name = (document.getElementById('nlName').value || '').trim();
    var phone = (document.getElementById('nlPhone').value || '').trim();
    var email = (document.getElementById('nlEmail').value || '').trim();
    if (!name) return show('Your name, so we know who we are calling.');
    /* Round 15 Oct (9): the contact form's name rule. */
    /* Any script's letter is a letter (the server tests \\p{L} too). */
    if (!/\\p{L}/u.test(name)) return show('A name needs at least one letter.');
    /* A mobile from anywhere — the server's rule: digits with + ( ) - and
       spaces, 8 to 15 of them. "A 10-digit Indian mobile, please" turned
       away every visitor reading this page from Lagos, London or Dhaka. */
    var digits = phone.replace(/\\D/g, '').length;
    if (!/^\\+?[\\d\\s().-]+$/.test(phone) || digits < 8 || digits > 15) {
      return show('A mobile number, please \\u2014 with the country code if you are outside India.');
    }
    if (!/^[^@\\s]+@[^@\\s.]+\\.[^@\\s]+$/.test(email)) return show('That email does not look right.');
    var okBox = document.getElementById('nlOk');
    if (!okBox.checked) return show('Please tick the box so we can call you back.');
    show('');
    var btn = document.getElementById('nlGo');
    btn.disabled = true; btn.textContent = 'Sending\\u2026';
    fetch('/api/enquiries', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: name, phone: phone, email: email,
        website: document.getElementById('nlWeb').value,
        destination: (document.getElementById('nlDest') || {}).value || '',
        note: 'Destination page with nothing listed',
        consent: 'yes', consentWording: okBox.parentNode.textContent.trim(),
        sourcePage: location.pathname, referrer: document.referrer
      })
    }).then(function(r){
      btn.disabled = false; btn.textContent = 'Send to a counsellor';
      if (r.status >= 400 && r.status < 500) return r.json().catch(function(){ return {}; }).then(function(d){
        show(d.error || 'That did not send. Try again, or call the office.'); });
      if (!r.ok) return show('That did not send. Try again, or call the office.');
      var box = document.querySelector('.nolist');
      if (box) box.innerHTML = '<p class="nl-lead"><b>Thank you \\u2014 a counsellor has this.</b> '
        + 'They will come back to you with what is open for your profile, usually the same '
        + 'day and always within one working day.</p>';
    }).catch(function(){
      btn.disabled = false; btn.textContent = 'Send to a counsellor';
      show('That did not send. Try again, or call the office.');
    });
  });
})();</script>`;

/*
 * THE NUMBERS ON A DESTINATION PAGE, READ AT THE MOMENT IT IS ASKED FOR.
 *
 * Seven of these pages are hand-written files that nothing regenerates, so
 * every figure in them was typed once and then left. Germany's said 158
 * programmes and 41 universities while the catalogue held 2,179 and 223 — out
 * by a factor of fourteen — and the finder further down the SAME PAGE counted
 * live, so one screen showed two different answers to one question. Its CGPA
 * bar said 7.5 because somebody typed 7.5, which is why setting the office's
 * own field to something else changed nothing.
 *
 * Rather than regenerate seven files and wait for the next drift, the values
 * are replaced here, on the way out, from the same database the finder reads.
 * The baked number stays in the file as the fallback: if the office has not
 * set a bar for a destination, the page goes on saying what it has always
 * said rather than replacing a real figure with a dash.
 *
 * Matched on the LABEL beside each value, which is the part that describes
 * what the number means and is the same on all seventeen pages.
 */
function withLiveDestinationFacts(html, slug) {
  const want = String(slug || '').replace(/^study-in-/, '');
  const cc = countryByStudySlug(want);
  if (!cc || !cc.code) return html;
  const code = cc.code;

  let progs = 0, unis = 0;
  /* What the site actually offers in this country — active rows only, the
     same test the university count beside it applies. Counting every row in
     the table made the tile claim more programmes than the finder below it
     could find, which is the same class of disagreement this whole change
     exists to end. */
  try { progs = Number(db.countProgrammes({ country: code }) || 0); } catch (e) { progs = 0; }
  try { unis = Number(db.countUniversities({ country: code }) || 0); } catch (e) { unis = 0; }

  const cell = (label, value) => {
    if (value == null || value === '') return;
    const re = new RegExp('(<span>' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      + '</span><b>)[^<]*(</b>)', 'g');
    html = html.replace(re, (m, a, b) => a + value + b);
  };
  /* A bar the office has not set is not a bar of zero. Left alone, so a page
     that has always said 7.5 goes on saying it until somebody decides
     otherwise on the Destinations screen — where it will now actually take. */
  const bar = v => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n.toFixed(1) + '+ on 10' : null;
  };
  if (progs) cell('Programmes we track', progs.toLocaleString('en-IN'));
  if (unis) cell('Universities', unis.toLocaleString('en-IN'));
  /* THE BAR THE FINDER ACTUALLY APPLIES — the destination's own when the
     office has set one, the finder's default when it has not. "Public
     university CGPA 7.5+ on 10 is hard-wired": with Germany's bar blank the
     page kept the 7.5 it was written with, while the finder applied its own
     default — and the private tile said 6.0 while the finder used 7.0. The
     page and the finder now read the same two numbers. */
  let fin = {};
  try { fin = (content && content.get('finder')) || {}; } catch (e) { fin = {}; }
  const pub = bar(cc.minCgpaPublic) || bar(fin.cgpaFull);
  const priv = bar(cc.minCgpaPrivate) || bar(fin.cgpaPartial);
  cell('Public university CGPA', pub);
  cell('Private university CGPA', priv);
  /* The same number in the FAQ, and in its copy for search engines. */
  if (pub) {
    const n = pub.replace(/\+ on 10$/, '');
    html = html.replace(/My CGPA is below [\d.]+/g, 'My CGPA is below ' + n);
  }

  /* The same two numbers again, in the sentence above the box and in the line
     under the title. A page that argues with itself is worse than one that is
     merely out of date. */
  if (progs) {
    html = html.replace(/<b>[\d,]+ programmes<\/b>/g,
      '<b>' + progs.toLocaleString('en-IN') + ' programmes</b>');
    html = html.replace(/(<h1>Study in [^<]*<\/h1><p>)[\d,]+ programmes/,
      (m, a) => a + progs.toLocaleString('en-IN') + ' programmes');
    /* And the public share in the same line — "2,069 programmes, 153 at
       public universities" kept the 153 it was written with (patch 143). */
    let pubN = 0;
    try { pubN = Number(db.countProgrammes({ country: code, isPublic: true }) || 0); } catch (e) { pubN = 0; }
    /* Patch 179: no fall-back that read the whole country to count it again —
       countProgrammes is a COUNT(*), and zero is an answer. */
    if (pubN) html = html.replace(/(programmes, )[\d,]+( at public universit)/g,
      (m, a, b) => a + pubN.toLocaleString('en-IN') + b);
  }
  if (unis) {
    html = html.replace(/<b>[\d,]+ universit(y|ies)<\/b>/g,
      '<b>' + unis.toLocaleString('en-IN') + ' universit' + (unis === 1 ? 'y' : 'ies') + '</b>');
  }
  return destinationWords(html, code, progs);
}

/*
 * Round 169 (WEB-08): the sentences on a destination page come from the
 * counts. "11,140 programmes, 0 at public universities" followed by "Public
 * universities here charge a fraction of private tuition"; "1 programmes";
 * "₹1,200,000" where every other screen says "₹12 lakh".
 */
function destinationWords(html, code, progs) {
  let pubN = 0;
  try { pubN = Number(db.countProgrammes({ country: code, isPublic: true }) || 0); } catch (e) { pubN = 0; }
  /* Patch 179: no fall-back that read the whole country to count it again —
     countProgrammes is a COUNT(*), and zero is an answer. */
  /* Round 176 (owner, go-live): NO COUNTS on a destination page. "Students
     should not know how many universities are in the filter at the back
     end" — and "158 programmes, 153 at public universities" was exactly
     that number. The baked sentences are rewritten in words; the two count
     tiles come off the fact box. */
  void progs;
  /* Patch 183 (review): a destination built before its programmes arrived
     still said "We are adding the United States to the catalogue… until the
     programmes are on the finder" above a list of them. Once the country has
     programmes on the site, the lead says what is true now. */
  let listed = 0;
  try { listed = Number(db.countProgrammes({ country: code, listed: true }) || 0); } catch (e) { listed = 0; }
  if (listed) {
    const nm = ((liveCountries()[code] || {}).name) || code;
    html = html.replace(/<p class="lead">We are adding [^<]*<\/p>/,
      '<p class="lead">Universities in ' + esc(nm) + ' are on our finder — filter them by level, field and budget below. '
      + 'Or have a counsellor shortlist for you: the same honest reading of your marksheets, and no charge.</p>');
  }
  html = html.replace(/(<h1>Study in [^<]*<\/h1><p>)([\d,]+) programmes?, [\d,]+ at public universit(?:y|ies)\./, (m, a) => {
    return a + (pubN ? 'Public and private universities.' : 'Universities we place students at.');
  });
  html = html.replace(/We track <b>[\d,]+ programmes?<\/b> across\s*<b>[\d,]+ universit(?:y|ies)<\/b> in ([^,<]+),/g, 'We track programmes across universities in $1,');
  html = html.replace(/<div><span>Programmes we track<\/span><b>[^<]*<\/b><\/div>/g, '').replace(/<div><span>Universities<\/span><b>[^<]*<\/b><\/div>/g, '');
  html = html.replace(/<b>[\d,]+ programmes?<\/b>/g, '<b>programmes</b>').replace(/<b>[\d,]+ universit(?:y|ies)<\/b>/g, '<b>universities</b>');
  /* No public programme here: no sentence about what public universities charge. */
  if (!pubN) html = html.replace(/(<p class="lead">)Public universities here [^.]*\.\s*/g, '$1');
  /* Money in lakh and crore, as everywhere else — the page body only, from
     the title band to the footer; scripts and structured data are left be. */
  const from = html.indexOf('<section class="page-hero"'), to = html.lastIndexOf('<footer');
  if (from >= 0 && to > from) {
    const mid = html.slice(from, to).replace(/₹(\d{1,3}(?:,\d{3})+)(?![\d,])/g, (m, v) => {
      /* Ten lakh and up, in round lakh, as words (₹12 lakh); anything else
         in Indian grouping (₹1,10,000 a month). */
      const n = Number(v.replace(/,/g, ''));
      return n >= 1000000 && n % 100000 === 0 ? UNIS.money(n) : '₹' + n.toLocaleString('en-IN');
    });
    html = html.slice(0, from) + mid + html.slice(to);
  }
  return html;
}

function withDestinationUniversities(html, slug) {
  const want = String(slug || '').replace(/^study-in-/, '');
  const countries = liveCountries();
  const cc = countryByStudySlug(want);
  const code = cc && cc.code;
  if (!code) return html;
  /*
   * WHERE THE BLOCK GOES, on two kinds of page.
   *
   * The older hand-written destinations carry a "see the universities" button
   * and the list is spliced in front of it. The eight generated ones do not —
   * they end with "Talk to a counsellor about Japan" — so this returned early
   * on every one of them, which is how the empty-destination form shipped and
   * appeared nowhere: the pages it was written for were exactly the pages this
   * line refused to touch. Either button will do as a mark; failing both, the
   * end of the last section, which every one of them has.
   */
  let anchor = html.indexOf('<p style="margin-top:26px"><a class="btn btn-ghost" href="university#');
  if (anchor < 0) anchor = html.indexOf('<p style="margin-top:26px"><a class="btn btn-primary" href="index.html#counsel">');
  if (anchor < 0) anchor = html.indexOf('</div></section>\n\n<div class="cta-band">');
  if (anchor < 0) return html;
  const hidden = hiddenUniversitySlugs();
  const total = db.countUniversities({ country: code });
  /*
   * A DESTINATION WITH NOTHING ON IT IS THE PLACE TO ASK, NOT A GAP.
   *
   * "For any selection criteria we do not have any unis matching, or any
   *  country we do not have relevant universities, we need to display a
   *  contact form so that the student can contact us and a counsellor will
   *  get in touch. We should have a cryptic message that these are special,
   *  only counsellors can give the info and public listing is not available."
   *
   * Seven of these pages carry a full set of requirements and no universities
   * at all — a student could read the whole thing and find nothing to do. The
   * section is not omitted any more; it says the listing is not public and
   * takes their number.
   */
  if (!total) {
    return (html.slice(0, anchor) + noListingBlock(countries[code])
      + html.slice(anchor))
      .replace('</head>', UNI_CSS + DEST_CSS + NOLIST_CSS + '</head>')
      .replace('</body>', NOLIST_JS + '</body>');
  }
  const c = countries[code];
  /* Every university in the country with a page, search-only ones included —
     "the home page search for universities looks fine, no changes to it; on
     the country pages we can display up to 50". The ones the office put on
     the site lead, then the featured, then whoever has the most on offer —
     the database picks them (rowsForCountryPage). */
  /* 3 Nov (live scale): one summary row per university from the database
     (store.countryPageUniversities), not the UK's 12,000 rows read, mapped
     and grouped on every view of the page (0.9-2.2 s a view at 68,000). */
  const lead = db.countryPageUniversities(code, DEST_MAX + 10)
    .filter(u => !hidden.has(u.slug)).sort((a, b) =>
    (b.listed - a.listed)
    || (b.featured - a.featured)
    || (b.n - a.n) || a.name.localeCompare(b.name)).slice(0, DEST_MAX);
  const more = Math.max(0, total - lead.length);
  const li = u => '<li><a href="university/' + esc(u.slug) + '"><span><b>' + esc(u.shortName || u.name) + '</b><small>'
      + uniLead(u)
      + (u.feeOnRequest ? 'fees from a counsellor' : u.feeMin == null ? 'fees to be confirmed' : u.feeMin === 0 ? (u.feeMax === 0 ? 'no tuition' : 'no tuition on some programmes') : 'from ' + esc(UNIS.money(u.feeMin)))
      + (u.feeModel === 'free' ? ' · free to apply through us' : '')
      /* Round 175 (item 2): no programme count on the row either — numbers
         are not required (the /university list dropped its own). */
      + '</small></span><span class="n">Programmes →</span></a></li>';

  /* "We can have the home page criteria — filter — on the country screen as
     well." The finder's fields, minus the country, over this country's
     universities; every change asks /api/universities/filter. The options
     are what this country's programmes actually have, so nobody filters
     Germany to a level nothing there offers. */
  const opts = db.filterOptions(code);
  /* Round 178 (F7.1): Master's only — the MBAs are filed under it (the
     filter route asks for both when Master's is chosen). */
  const levels = [...new Set((opts.levels || []).map(l => (String(l).toLowerCase() === 'mba' ? 'master' : l)))];
  const fields = opts.fields;
  const LEVEL_NAMES = { bachelor: "Bachelor's", master: "Master's", mba: 'MBA', diploma: 'Diploma / PG Diploma',
    foundation: 'Foundation / Pathway', pathway: 'Foundation / Pathway', phd: 'PhD' };
  const opt = (v, t) => '<option value="' + esc(v) + '">' + esc(t) + '</option>';
  const sel = (id, label, options) => '<div class="field"><label for="' + id + '">' + label + '</label><select id="' + id + '">'
    + options + '</select></div>';
  const filterBar = '<form class="ufilter" id="uFilter" data-country="' + esc(code) + '" onsubmit="return false">'
    + '<div class="field"><label for="ufQ">University or city</label><input id="ufQ" type="search" autocomplete="off" placeholder="Munich, Heidelberg, RWTH…"></div>'
    + sel('ufLevel', 'Study level', opt('', 'Any level') + levels.map(l => opt(l, LEVEL_NAMES[l] || l)).join(''))
    + sel('ufField', 'Field', opt('', 'Any field') + fields.map(f => opt(f, f)).join(''))
    + sel('ufCgpa', 'Your CGPA', opt('', 'Any CGPA') + opt('9.5', '9.0 – 10.0') + opt('8.5', '8.0 – 8.9') + opt('7.5', '7.5 – 7.9')
      + opt('7.2', '7.0 – 7.4') + opt('6.5', '6.0 – 6.9') + opt('5.5', 'below 6.0'))
    + (code === 'DE' ? sel('ufGgpa', 'Your German grade', opt('', 'Any grade') + opt('1.5', '1.0 – 1.5 (excellent)') + opt('2.0', '1.6 – 2.0 (very good)')
      + opt('2.5', '2.1 – 2.5 (good)') + opt('3.0', '2.6 – 3.0 (satisfactory)') + opt('3.5', '3.1 – 3.5 (sufficient)') + opt('4.0', '3.6 – 4.0 (pass)')) : '')
    + sel('ufIntake', 'Intake', opt('', 'Any intake') + opt('winter', 'Winter') + opt('summer', 'Summer'))
    + sel('ufBudget', 'Total tuition', opt('', 'Any budget') + opt('1', 'No tuition') + opt('500000', 'Up to ₹5 lakh') + opt('1000000', 'Up to ₹10 lakh')
      + opt('2000000', 'Up to ₹20 lakh') + opt('4000000', 'Up to ₹40 lakh'))
    + sel('ufApply', 'Applying', opt('', 'Free or with a package') + opt('free', 'Free to apply through us'))
    + '<div class="field act"><button type="button" class="btn btn-ghost" id="ufClear" hidden>Clear filters</button></div>'
    /* Round 175 (item 2): no "Showing 50 of 206" — numbers are not for the
       visitor (owner rule); the line names what the list is, nothing more. */
    + '</form><p class="ucount" id="uCount" aria-live="polite">Universities in ' + esc(c.name)
    + (more ? ' — the ones we work with most are first; narrow the filters to find yours' : '') + '</p>';

  const block = '<h2 id="universities">Universities in ' + esc(c.name) + ' we place students at</h2>'
    + filterBar
    + '<ul class="ulist" id="uList">' + lead.map(li).join('') + '</ul>'
    + '<p class="umore" id="uMore">' + (more ? 'There are more in ' + esc(c.name) + ' — narrow the filters above, or search below.'
      : 'Looking for another university? Every one we track has its own page — search for it below.') + '</p>'
    /* "For more they can search — that option should be there." The same box
       the /university list has, on the country page itself. */
    + USEARCH_HTML;
  return (html.slice(0, anchor) + block + html.slice(anchor))
    .replace('</head>', UNI_CSS + DEST_CSS + '</head>').replace('</body>', USEARCH_JS + UFILTER_JS + '</body>');
}

const UFILTER_JS = `<script>(function(){
  var f = document.getElementById('uFilter'), list = document.getElementById('uList'),
      count = document.getElementById('uCount'), moreEl = document.getElementById('uMore'), clear = document.getElementById('ufClear');
  if (!f || !list) return;
  var code = f.dataset.country, first = list.innerHTML, firstCount = count.textContent, firstMore = moreEl.textContent, t = null, seq = 0;
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var money = function (v) { v = Number(v) || 0; if (!v) return '\u20b90';
    if (v >= 1e7) return '\u20b9' + (v / 1e7).toFixed(v % 1e7 ? 1 : 0).replace(/\\.0$/, '') + ' crore';
    if (v >= 1e5) return '\u20b9' + (v / 1e5).toFixed(v % 1e5 ? 1 : 0).replace(/\\.0$/, '') + ' lakh';
    return '\u20b9' + v.toLocaleString('en-IN'); };
  var val = function (id) { var el = document.getElementById(id); return el ? el.value.trim() : ''; };
  var state = function () { return { q: val('ufQ'), level: val('ufLevel'), field: val('ufField'), cgpa: val('ufCgpa'),
    ggpa: val('ufGgpa'), intake: val('ufIntake'), budget: val('ufBudget'), apply: val('ufApply') }; };
  var row = function (u) {
    var kind = u.typeLabel !== undefined ? u.typeLabel : (u.isPublic ? 'Public' : 'Private');
    return '<li><a href="' + esc(u.url) + '"><span><b>' + esc(u.name) + '</b><small>'
      + [kind, u.city ? esc(u.city) : ''].filter(Boolean).concat(['']).join(' \u00b7 ')
      + (u.feeOnRequest ? 'fees from a counsellor' : u.feeMin == null ? 'fees to be confirmed' : u.feeMin === 0 ? (u.feeMax === 0 ? 'no tuition' : 'no tuition on some programmes') : 'from ' + money(u.feeMin))
      + (u.feeModel === 'free' ? ' \u00b7 free to apply through us' : '')
      + '</small></span><span class="n">' + (u.partial ? 'Some programmes match' : 'Programmes') + ' \u2192</span></a></li>';
  };
  function ask() {
    var s = state(), on = Object.keys(s).some(function (k) { return s[k]; });
    clear.hidden = !on;
    if (!on) { list.innerHTML = first; count.textContent = firstCount; moreEl.textContent = firstMore; return; }
    var my = ++seq, qs = Object.keys(s).filter(function (k) { return s[k]; })
      .map(function (k) { return k + '=' + encodeURIComponent(s[k]); }).join('&');
    fetch('/api/universities/filter?country=' + code + '&' + qs).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d || my !== seq) return;
      var U = d.universities || [];
      list.innerHTML = U.map(row).join('') || '<li style="color:var(--muted);padding:8px 0">Nothing clears every filter. Loosen one, or <a href="index.html#counsel">ask a counsellor</a> \u2014 we add universities on request.</li>';
      count.textContent = U.length ? 'Universities that match your filters' : 'No university matches every filter';
      moreEl.textContent = d.more ? 'More match than fit here \u2014 narrow the filters, or search below.' : 'Every one has its own page. Search for another below.';
    }).catch(function () {});
  }
  f.addEventListener('change', ask);
  f.addEventListener('input', function (e) { if (e.target.id === 'ufQ') { clearTimeout(t); t = setTimeout(ask, 220); } });
  clear.addEventListener('click', function () { f.reset(); ask(); });
})();</script>`;

function studyPage(c) {
  const t = templates();
  if (!t) return null;
  const slug = studySlugOf(c);
  const f = c.facts || c;
  const money = n => UNIS.money(n);
  const n = db.countUniversities({ country: c.code });
  const free = typeof db.hasFeeModel === 'function' ? db.hasFeeModel(c.code, 'free') : db.rowsOnSite(c.code).some(r => r.fee_model === 'free');
  const title = 'Study in ' + c.name + ' for Indian students — requirements, universities & how to apply';
  const desc = 'Study in ' + c.name + ' from India: '
    + (f.minCgpaPublic || f.minCgpaPrivate ? 'the CGPA you need (' + (f.minCgpaPublic || f.minCgpaPrivate) + '+ on 10), ' : '')
    + (f.fundsInr ? 'the funds to show (' + money(f.fundsInr) + '), ' : '')
    + (f.tests && f.tests.length ? 'accepted tests, ' : '')
    /* Round 176: no university count — numbers are not for the visitor. */
    + (n ? 'the universities we track there with fees and intakes, ' : '')
    + 'and how Glovels gets you there' + (free ? ' — free to apply through us.' : '.');
  const fact = (label, value) => value ? '<div><span>' + label + '</span><b>' + value + '</b></div>' : '';
  const factbox = '<div class="factbox">'
    + fact('CGPA for public universities', f.minCgpaPublic ? f.minCgpaPublic + '+ on 10' : '')
    + fact('CGPA for private universities', f.minCgpaPrivate ? f.minCgpaPrivate + '+ on 10' : '')
    + fact(f.fundsLabel || 'Funds to show', f.fundsInr ? money(f.fundsInr) : '')
    + fact('Living costs, per year', f.livingInr ? money(f.livingInr) : '')
    + fact('Tuition', f.tuitionFree ? 'Free or near-free at public universities' : (f.hasPublicTrack ? 'Public and private routes' : ''))
    /* Round 176: no "Universities we track: N" tile. */
    + '</div>';
  const para = (h, v) => v ? '<h2>' + h + '</h2><p>' + esc(v) + '</p>' : '';
  const list = (h, arr) => arr && arr.length ? '<h2>' + h + '</h2><ul>' + arr.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '';
  const body = '<p class="lead">' + esc(c.name) + ' is a destination Glovels places students in. '
    + 'Below: what it asks of an Indian applicant, what to budget for, the universities we track there with their fees and intakes, and a way to apply. '
    + 'Not sure it is the right country for your profile? <a href="index.html#counsel">Talk to a counsellor</a> — the first call is free.</p>'
    + factbox
    + para('Your degree', f.degreeRule) + para('Backlogs', f.backlogRule)
    + list('Tests accepted', f.tests)
    + para('Funds', f.fundsNote) + para('Working, and staying', f.workRights) + para('Deadlines', f.deadlineNote)
    + list('Documents you will need', f.documents)
    + para('Good to know', f.extraNote)
    + '<p style="margin-top:26px"><a class="btn btn-ghost" href="university#' + esc(UNIS.slugOf(c.name)) + '" style="margin-right:8px">Universities in '
    + esc(c.name) + '</a><a class="btn btn-primary" href="index.html#results">See programmes in ' + esc(c.name) + '</a></p>';
  const page = fill(t.page, Object.assign(metaHoles({
    title, desc, canonical: absolute('/study-in-' + slug),
    keywords: ['study in ' + c.name, c.name + ' universities', 'Indian students', 'CGPA', 'fees', 'intakes', 'visa'].join(', '),
    image: DEFAULT_OG, imageAlt: 'Study in ' + c.name + ' with Glovels', type: 'website', indexable: true,
    jsonld: { '@context': 'https://schema.org', '@type': 'WebPage', name: title, url: absolute('/study-in-' + slug),
      description: desc, isPartOf: { '@type': 'WebSite', name: 'Glovels', url: absolute('/') } },
  }), {
    H1: 'Study in ' + esc(c.name),
    /* Round 15 Oct (1, 6): the flag as a picture in the banner's eyebrow
       row, no university count (owner rule). */
    HERO: HERO.attrs({ eyebrow: 'Study abroad', chips: [['Free', 'first counselling call'], ['1:1', 'shortlist & applications']] }),
    DATELINE: esc(c.name + (c.region ? ' · ' + c.region : '')),
    CRUMBS: '<a href="index.html">Home</a> / Study Abroad / ' + esc(c.name),
    BODY: body,
  }));
  return withDestinationUniversities(
    withLiveDestinationFacts(page.replace('</head>', UNI_CSS + '</head>'), 'study-in-' + slug),
    'study-in-' + slug);
}

/* The Study Abroad menu on every page lists the fifteen written pages. A
   destination the office added goes on the end of it — desktop and phone —
   as the page goes out, with the same href prefix its neighbours have. */
function withAddedDestinations(html) {
  const added = addedDestinations();
  if (!added.length) return html;
  /* Three spellings of the same link: `study-in-x.html` at the root,
     `../study-in-x.html` under /post/, `/study-in-x` on a university page
     after rootLinks. The new ones copy whichever their neighbour has. */
  return html.replace(/<a href="((?:\.\.\/|\/)?)study-in-new-zealand(\.html)?">Study in New Zealand<\/a>/g, (m, pre, ext) =>
    m + added.map(c => '<a href="' + pre + 'study-in-' + esc(studySlugOf(c)) + (ext || '') + '">Study in ' + esc(c.name) + '</a>').join(''));
}

/*
 * The receipt for what somebody accepted when they paid.
 *
 * "The student should be shown proof that during payment he has accepted all
 * conditions." A tick in a database is not proof to the person who ticked it —
 * this is the page that shows them the words that were on the screen, the day
 * and time, and the fingerprint of each document as it read then. It prints.
 *
 * Never indexed. It has somebody's name, their email and their order on it.
 */
function acceptancePage(order, accepted) {
  const t = templates();
  if (!t) return null;
  const money = p => '₹' + Number((p || 0) / 100).toLocaleString('en-IN');
  const when = iso => {
    const d = new Date(iso);
    return isNaN(d) ? String(iso || '') : d.toLocaleString('en-IN', {
      day: 'numeric', month: 'long', year: 'numeric',
      hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata',
    }) + ' IST';
  };

  const body = accepted
    ? '<div class="rc"><h2>What you accepted</h2>'
      + '<p class="rc-sub">Recorded when the order was placed. This page is the record; '
      + 'nothing on it is written from memory.</p>'
      + '<dl>'
      + '<dt>Order</dt><dd>' + esc(order.reference) + ' — ' + esc(order.package)
        + ' · ' + money(order.gross_paise) + '</dd>'
      + '<dt>Accepted by</dt><dd>' + esc(accepted.name || order.name)
        + ' (' + esc(accepted.email || order.email) + ')</dd>'
      + '<dt>Accepted at</dt><dd>' + esc(when(accepted.at)) + '</dd>'
      + (accepted.ip ? '<dt>From</dt><dd>' + esc(accepted.ip) + '</dd>' : '')
      + (accepted.entity ? '<dt>With</dt><dd>' + esc(accepted.entity) + '</dd>' : '')
      + (accepted.effective ? '<dt>Terms in effect from</dt><dd>'
        + esc(accepted.effective) + '</dd>' : '')
      + '</dl>'
      + '<div class="said">' + esc(accepted.line) + '</div>'
      + '</div>'

      + (accepted.docs && accepted.docs.length
          ? '<div class="rc"><h2>The documents, as they read that day</h2>'
            + '<p class="rc-sub">The code beside each one is a fingerprint of its text at '
            + 'the moment you accepted it. If a page is edited later, its fingerprint '
            + 'changes and this one stays — so what you agreed to can always be told apart '
            + 'from what the page says today.</p>'
            + '<ul class="rc-docs">'
            + accepted.docs.map(d => '<li><a href="' + esc(d.url) + '">' + esc(d.name)
              + '</a> <code>' + esc(d.sha256) + '</code></li>').join('')
            + '</ul></div>'
          : '')

      + (accepted.packageTerms
          ? '<div class="rc"><h2>' + esc(order.package) + ' — the terms in full</h2>'
            + '<p class="rc-sub">Stored word for word with the order, not linked to. '
            + (accepted.packageTermsSha256
                ? 'Fingerprint <code>' + esc(accepted.packageTermsSha256) + '</code>.' : '')
            + '</p>'
            + '<div class="rc-terms">' + esc(accepted.packageTerms) + '</div></div>'
          : '')

      + '<p style="margin:22px 0 0;font-size:12.6px;color:var(--muted);line-height:1.65">'
      + 'Keep this page, or print it. A copy is held against your order and your '
      + 'counsellor can send it again at any time.</p>'

    : '<div class="rc-none"><b>Nothing was recorded against this order.</b><br>'
      + 'It was placed before we started recording acceptance, or the package it was '
      + 'for carries no separate terms. The Terms of Service and the Refund policy '
      + 'still apply, and your counsellor can go through them with you.</div>';

  return fill(t.page, Object.assign(metaHoles({
    title: 'What you accepted — ' + order.reference,
    desc: 'The terms accepted with order ' + order.reference + '.',
    canonical: absolute('/acceptance/' + order.reference),
    type: 'website',
    /* Never. Somebody's name, their email and their order are on this page. */
    indexable: false,
  }), {
    CRUMBS: '<a href="index.html">Home</a> / Your order',
    H1: 'What you accepted',
    DATELINE: 'Order ' + esc(order.reference) + ' · ' + esc(when(order.created_at)),
    BODY: body,
  }));
}

/*
 * /success-stories — one card per admission offer, one per visa or work-route
 * outcome, from assets/success-stories.json (or the office's upload).
 *
 * The page lives in server/stories.js: the data, the fixed card order the
 * office signed off on (a port of the prototype's seeded spacing rule), the
 * JSON-LD and the office's upload routes. Rendered HERE, on the server, for
 * the same reason as before: a crawler — the AI crawlers in particular — does
 * not run the page's scripts, and 109 real admissions in the HTML are what
 * this page is for.
 *
 * First names only, as the students chose them, and nothing the public
 * export does not carry: no surname, no grade, no score.
 */
const STORIES = require('./server/stories.js');
function successStoriesPage() {
  return STORIES.render({ templates, fill, metaHoles, esc, absolute, logoFor: LOGOS.logoFor, db, content });
}

const NOINDEX = /<meta name="robots" content="noindex,nofollow"\s*\/?>/i;

/*
 * A diagnostic switch: ?nojs=<word>,<word> serves a public page with every
 * inline <script> whose text contains one of those words taken out, and
 * ?nojs=all with none at all. Public pages only, never the office's screens.
 *
 * It exists because PageSpeed Insights cannot score the home page — its
 * engine finds the first paint but not the largest one, an error nothing
 * here can reproduce with an older Chrome — while a university page scores
 * 99. Loading the home page through PageSpeed with one block of script
 * removed at a time says which block it is. A page without its scripts is
 * a page that does not work, so the switch is only ever typed by hand.
 */
function withoutScripts(html, query, slug) {
  const m = /(?:^|&)nojs=([^&]*)/.exec(query || '');
  if (!m || PORTAL_PAGES.has(slug)) return html;
  const words = decodeURIComponent(m[1]).split(',').map(w => w.trim()).filter(Boolean);
  if (!words.length) return html;
  const all = words.includes('all');
  return html.replace(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/g, block =>
    (all || words.some(w => block.includes(w))) ? '<!-- nojs -->' : block);
}

/*
 * The page's scripts, as one deferred file.
 *
 * "Our site should be super fast." The home page carries 360 KB of script
 * inline — the finder, the packages, the chat corner — and a phone parses
 * and runs all of it before it can show the first paint: PageSpeed's slow-4G
 * simulation put the first paint at 4.1 s with the real one at 0.7 s. Served
 * as one external file with `defer`, the HTML is a third of the size, the
 * first paint no longer waits for the scripts, and a return visitor has the
 * file cached for a year (the name carries a hash of its content, so a new
 * build is a new name). Done here, at serve time, so the build and its
 * patches stay exactly as they are.
 *
 * Only classic inline scripts move: JSON-LD stays where Google reads it,
 * and the office's screens are not touched. Deferred scripts run after the
 * whole document is parsed and before DOMContentLoaded, which is later than
 * inline ones ran — every script on these pages already waits for the DOM
 * or checks readyState, so nothing changes for them. On a miss after a
 * restart the file is rebuilt from the page it came from.
 */
const JS_STORE = new Map();
const JS_STORE_MAX = 300;
/* The page's content between the header and the footer is its <main> —
   the landmark a screen reader jumps to, and the one accessibility check
   the pages failed. Added here rather than in sixty files. */
function withMain(html) {
  if (/<main[\s>]/.test(html)) return html;
  const footer = html.lastIndexOf('<footer class="site"');
  if (footer < 0) return html;
  const body = html.indexOf('<body');
  const first = html.indexOf('<section', body);
  if (first < 0 || first > footer) return html;
  return html.slice(0, first) + '<main>' + html.slice(first, footer) + '</main>\n' + html.slice(footer);
}
/* The header knows who is looking at it.
 *
 * "The frontend site shows 'Sign in' to a student who is signed in." Every
 * public page carries the same header, written into the file, and the file
 * cannot know. This asks /api/auth/me — open, answers 200 either way — and
 * turns the Sign in link into the way back to their own screen: "My
 * dashboard" for a student, "My office" for staff, "My students" for a
 * partner. Nothing moves for a visitor who is signed out, which is nearly
 * everybody. Added here rather than in forty files. */
const SIGNED_IN_NAV = `<script>
(function(){
  if(location.protocol==='file:')return;
  var links=[].slice.call(document.querySelectorAll('a.signin,.mobile-menu>a[href="login.html"]'));
  if(!links.length)return;
  fetch('/api/auth/me',{credentials:'same-origin'}).then(function(r){return r.ok?r.json():null}).then(function(m){
    var u=m&&m.user; if(!u)return;
    var role=u.role, perms=u.perms||[];
    var home=role==='admin'?'ops.html':role==='editor'?(perms.indexOf('content')>=0?'home.html':perms.indexOf('marketing')>=0?'marketing.html':'catalogue.html')
      :role==='counsellor'?'counsellor.html':role==='partner'?'partner.html':'dashboard.html';
    var label=role==='student'?'My dashboard':role==='partner'?'My students':'My office';
    var first=String(u.name||'').trim().split(/\s+/)[0];
    links.forEach(function(a){a.href=home;a.textContent=label;a.title=first?('Signed in as '+first):'';a.classList.add('signed');});
    document.documentElement.classList.add('signed');
  }).catch(function(){});
})();
</script>
`;
function withSignedInNav(html) {
  if (html.indexOf('class="signin"') < 0 || html.indexOf('SIGNED-IN-NAV') >= 0) return html;
  const at = html.lastIndexOf('</body>');
  return at < 0 ? html : html.slice(0, at) + '<!-- SIGNED-IN-NAV -->' + SIGNED_IN_NAV + html.slice(at);
}
function externalizeScripts(html, key) {
  html = withSignedInNav(withMain(html));
  const parts = [];
  const out = html.replace(/<script(?:\s+type="text\/javascript")?>([\s\S]*?)<\/script>/g, (m, body) => {
    parts.push(body);
    return '';
  });
  if (!parts.length) return html;
  const js = parts.join('\n;\n');
  const hash = require('crypto').createHash('sha1').update(js).digest('hex').slice(0, 12);
  const name = key + '.' + hash + '.js';
  if (!JS_STORE.has(name)) {
    if (JS_STORE.size >= JS_STORE_MAX) JS_STORE.delete(JS_STORE.keys().next().value);
    JS_STORE.set(name, js);
  }
  return out.replace('</body>', '<script src="/js/' + name + '" defer></script>\n</body>');
}
/* The file behind /js/<key>.<hash>.js — from the store, or rebuilt from the
   page when the store has forgotten it (a restart, or a full store). */
function scriptFile(name) {
  if (JS_STORE.has(name)) return JS_STORE.get(name);
  const m = /^([a-z0-9-]+(?:__[a-z0-9-]+)?)\.([0-9a-f]{12})\.js$/.exec(name);
  if (!m) return null;
  const key = m[1];
  const rebuild = () => {
    if (key === 'blog') return externalizeScripts(blogIndexPage(blogList()) || '', key);
    if (key === 'university') return externalizeScripts(forIndexing(universitiesIndexPage() || '', 'university'), key);
    if (key.startsWith('post__')) {
      const post = db.postBySlug(key.slice(6));
      if (post && post.status === 'published' && post.body && String(post.body).trim()) {
        return externalizeScripts(postPage(post, false) || '', key);
      }
      /* The six original files, served until a written post replaces each. */
      const orig = path.join(ROOT, 'post', key.slice(6) + '.html');
      return fs.existsSync(orig) ? externalizeScripts(forIndexing(fs.readFileSync(orig, 'utf8'), key.slice(6)), key) : null;
    }
    if (key.startsWith('guide__')) {
      const g = GUIDES.rebuild(key);
      return g ? externalizeScripts(forIndexing(g, key), key) : null;
    }
    if (key.startsWith('university__')) {
      const u = universityOf(key.slice(12));
      if (!u) return null;
      const page = universityPage(u) || '';
      return externalizeScripts(u.extras.hidden ? page : forIndexing(page, 'university-' + u.slug), key);
    }
    const rel = key.replace('__', '/') + '.html';
    const file = path.join(ROOT, rel);
    if (file.startsWith(ROOT) && fs.existsSync(file)) {
      const slug = path.basename(file, '.html');
      let html = fs.readFileSync(file, 'utf8');
      if (slug.startsWith('study-in-')) {
        html = withDestinationUniversities(withLiveDestinationFacts(html, slug), slug);
      }
      return externalizeScripts(forIndexing(html, slug), key);
    }
    if (key.startsWith('study-in-')) {
      const c = countryByStudySlug(key.slice(9));
      return c ? externalizeScripts(forIndexing(studyPage(c) || '', key), key) : null;
    }
    return null;
  };
  try { rebuild(); } catch (e) { return null; }
  return JS_STORE.get(name) || null;
}

/*
 * The Google Analytics tag, on the public pages only, when the office has
 * typed a measurement ID on Organisation → Settings. Read on every page, so a
 * change lands on the next one without a redeploy. The office's visitors are never
 * tagged: the portal and the admin screens go without.
 *
 * The inline part carries an attribute so externalizeScripts() leaves it in
 * the head — gtag wants to be there before the page paints, and the deferred
 * bundle runs last. window.glvTrack is the one hook the forms call; it does
 * nothing when there is no tag, so the forms never need to know.
 */
function gaId() {
  /* One indexed read per page. Cheaper than getting a cache wrong, and it
     means the tag lands on the very next page after the office saves. */
  let id = '';
  try { id = String((db.content('analytics') || {}).gaId || '').trim(); } catch (e) {}
  /* Round 176: GA_ID in the environment is the fallback — set once on Render
     and the tag is on from the first deploy; what the office types wins. */
  if (!id) id = String(process.env.GA_ID || '').trim();
  return /^G-[A-Z0-9]{4,20}$/i.test(id) ? id.toUpperCase() : '';
}
/*
 * The office's accounts, in the footer of every public page.
 *
 * Home page → Finder & contact → Social links: a URL and a show/hide switch
 * per network. Rendered here at request time so a change lands on the next
 * page served, and drawn as named chips rather than logos — a word is read
 * by everybody, a glyph by those who know it. Where a page already carries
 * a .socials block (the home page) it is replaced; elsewhere the row goes in
 * above the copyright line. The home page also gets the accounts into its
 * structured data (sameAs), which is how Google ties them to the business.
 */
function socialLinks() {
  let f = null;
  try { f = content.get('finder'); } catch (e) { f = null; }
  return ((f && f.social) || []).filter(x => x && x.show && x.url);
}

/*
 * Round 169 — the public chrome every page shares, added in one place:
 *
 *   the header (owner, 10 Oct): "Find University" moves beside Contact as a
 *     button, and "About Us" leaves the header (the page and the footer link
 *     stay). Every static page, template and generated page carries the same
 *     header markup, so it is rewritten here rather than in fifty files.
 *   a skip-to-content link (WEB-20.8), aimed at the page's <main>.
 *   the office phone in the footer (WEB-20.10), from Finder & contact.
 *   the WhatsApp corner hides while a dialog is open (WEB-20.9).
 */
const CHROME_CSS = '<style data-chrome>'
  + '.skip-link{position:absolute;left:12px;top:-80px;z-index:10001;background:#0b1f3a;color:#fff;padding:11px 16px;'
  + 'border-radius:9px;font:700 14px/1 system-ui,sans-serif;text-decoration:none}.skip-link:focus{top:12px;outline:3px solid #c9a24b}'
  + 'nav.menu>a.nav-find{background:#0d2338;color:#fff;padding:10px 17px;border-radius:999px;'
  + 'box-shadow:0 6px 16px rgba(13,35,56,.22);font-weight:700}'
  + 'nav.menu>a.nav-find::after{display:none}nav.menu>a.nav-find:hover{background:#13385c;color:#fff}'
  + '.mobile-menu>a.nav-find{display:block;margin:12px 0 4px;padding:14px 16px;border:0;border-radius:12px;'
  + 'background:#0d2338;color:#fff;text-align:center;font-weight:700}'
  + 'html:has(.modal.on) .gv-corner,html:has(.modal.on) .wa-launch,html:has(.apsheet.on) .gv-corner,'
  + 'html:has(.apsheet.on) .wa-launch,html:has(.fmodal:not([hidden])) .gv-corner,html:has(.fmodal:not([hidden])) .wa-launch,'
  + 'html:has(.mobile-menu.open) .gv-corner,html:has(.mobile-menu.open) .wa-launch,'
  + 'html.glv-modal .gv-corner,html.glv-modal .wa-launch{display:none !important}'
  /* WEB-13: navy on gold everywhere, as the home page button — white on the
     gold gradient is well under 4.5 : 1. */
  + '.btn-gold,.btn-gold:hover,.btn-gold:focus{color:#0b1f3a}'
  + '</style>';
function prettyPhone(p) {
  const d = String(p || '').replace(/[^0-9]/g, '');
  const ten = d.length === 12 && d.startsWith('91') ? d.slice(2) : d.length === 10 ? d : '';
  return ten ? '+91 ' + ten.slice(0, 5) + ' ' + ten.slice(5) : String(p || '');
}
function withHeaderNav(html) {
  if (html.indexOf('class="nav-find"') >= 0) return html;
  /* Three spellings of every link: `x.html` at the root, `../x.html` under
     /post/, `/x` on a university page after rootLinks. */
  html = html.replace(/<a href="\/find-university">Find University<\/a><a href="(?:\.\.\/|\/)?about-us(?:\.html)?">About Us<\/a>/g, '');
  return html.replace(/(<a href="(?:\.\.\/|\/)?contact-us(?:\.html)?">Contact<\/a>)(<\/nav>|\s*<a href="(?:\.\.\/|\/)?login(?:\.html)?">Sign in<\/a>)/g,
    '$1<a class="nav-find" href="/find-university">Find University</a>$2');
}
/*
 * 31 Oct (owner: "most people will open from a phone"): the phone kit, on
 * every public page from one place.
 *
 *  - A bar along the bottom of the screen on phones — Find University,
 *    Packages, WhatsApp — in place of the floating WhatsApp bubble, which sat
 *    on top of prices and buttons. The page gets room for it at the bottom.
 *  - The menu opens full-screen on a phone rather than as a side panel.
 *  - The home page's journey is one compact row instead of two big rows, so
 *    the university search starts higher up.
 *  - The finder's "I also have an MOI letter" tick box is a tick box again
 *    (the form's input style was turning it into a tall empty box).
 * Hidden while a checkout or other sheet is open (html.glv-modal).
 */
const MOBILE_CSS = '<style data-mobile-kit>'
  + '.fmoil input[type=checkbox]{width:18px !important;height:18px !important;min-height:0 !important;padding:0 !important;'
  + 'flex:0 0 18px;border-radius:4px;box-shadow:none !important}'
  + '.glv-mbar{display:none}'
  /* The menu stays in the header on a laptop (owner, 31 Oct) — signed in or
     not — from 900px up. It tightens and drops Blog/Contact/About into the
     ☰ menu, which stays beside it for those, before it ever folds away. */
  + '@media (min-width:900px) and (max-width:1600px){'
  + 'html.signed nav.menu,html:has(a.signin.signed) nav.menu{display:flex !important}'
  + 'html.signed .nav-cta,html:has(a.signin.signed) .nav-cta{margin-left:0 !important}}'
  + '@media (min-width:900px) and (max-width:1160px){'
  + 'header.site nav.menu{display:flex !important}'
  + 'header.site .nav-cta{margin-left:0 !important}'
  + 'header.site .nav-cta .signin.signed{display:inline-flex !important}}'
  + '@media (min-width:900px) and (max-width:1400px){'
  + 'header.site .nav{gap:14px !important}'
  + 'header.site nav.menu{gap:12px !important}'
  + 'header.site nav.menu>a,header.site .ndt{font-size:12.6px !important}'
  + 'header.site nav.menu>a[href*="blog"],header.site nav.menu>a[href*="contact"],header.site nav.menu>a[href*="about"]{display:none !important}'
  + 'header.site .burger{display:flex !important}'
  + 'header.site .nav-cta{gap:8px !important}'
  + 'header.site .nav-cta .btn{padding:10px 13px !important;font-size:12.6px !important}'
  + 'header.site .signin{padding:10px 12px !important;font-size:12.6px !important}}'
  + '@media (min-width:900px) and (max-width:1120px){'
  + 'header.site .nav-cta .btn-green{font-size:0 !important}'
  + 'header.site .nav-cta .btn-green::after{content:"Free counselling";font-size:12.6px}'
  + 'header.site .logo-img{width:96px !important}'
  + 'header.site nav.menu{gap:10px !important}}'
  + '@media (min-width:900px) and (max-width:1060px){'
  + 'header.site nav.menu>a[href*="services"]{display:none !important}'
  + 'header.site nav.menu{gap:9px !important}header.site .nav{gap:10px !important}'
  + 'header.site nav.menu>a,header.site .ndt{font-size:12.2px !important}}'
  /* 13 Dec: on the smallest phones (320–360px) the logo, "Book Free
     Counselling" and the menu button were 14–16px wider than the screen, so
     every public page scrolled sideways. Smaller logo and button there. */
  + '@media (max-width:360px){'
  + 'header.site .nav{gap:8px !important}'
  + 'header.site .logo-img{width:82px !important;height:auto !important}'
  + 'header.site .nav-cta{gap:6px !important}'
  + 'header.site .nav-cta .btn{padding:9px 10px !important;font-size:12px !important}'
  + 'header.site .nav-cta .btn-green{font-size:0 !important}'
  + 'header.site .nav-cta .btn-green::after{content:"Free counselling";font-size:12px}}'
  + '@media (max-width:640px){'
  + 'body{padding-bottom:calc(66px + env(safe-area-inset-bottom,0px))}'
  + '.wa-launch,.gv-corner{display:none !important}'
  /* The finder's compare bar sat at bottom:0 — under this bar, which is
     z-index 118 to its 40 — so "Compare side by side" was a button nobody
     on a phone could reach. It sits on top of the quick-actions bar now. */
  + '.fcmp{bottom:calc(66px + env(safe-area-inset-bottom,0px)) !important}'
  + '.glv-mbar{display:grid;grid-template-columns:repeat(' + (SITE_CHAT_OFF ? 3 : 4) + ',1fr);position:fixed;left:0;right:0;bottom:0;z-index:118;'
  + 'background:rgba(255,255,255,.97);backdrop-filter:saturate(1.4) blur(8px);-webkit-backdrop-filter:saturate(1.4) blur(8px);'
  + 'border-top:1px solid #e3e7ec;box-shadow:0 -6px 20px rgba(11,30,49,.08);padding:6px 8px calc(6px + env(safe-area-inset-bottom,0px))}'
  + '.glv-mbar a,.glv-mbar button{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;'
  + 'min-height:50px;border:0;background:none;color:#0b1e31;font:700 11.5px/1.15 Inter,-apple-system,system-ui,sans-serif;'
  + 'text-decoration:none;border-radius:12px;cursor:pointer;-webkit-tap-highlight-color:transparent}'
  + '.glv-mbar a:active,.glv-mbar button:active{background:#eef2f6}'
  + '.glv-mbar svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}'
  + '.glv-mbar .wa{color:#128c4b}.glv-mbar .wa svg{fill:currentColor;stroke:none}'
  + '.glv-mbar .go{color:#fff;background:#0b1e31;margin:0 2px}.glv-mbar .go:active{background:#1a3350}'
  + 'html.glv-modal .glv-mbar,html:has(.modal.on) .glv-mbar,html:has(.apsheet.on) .glv-mbar,'
  + 'html:has(.fmodal:not([hidden])) .glv-mbar,html:has(.mobile-menu.open) .glv-mbar,html:has(.svc-co.on) .glv-mbar{display:none}'
  + '.mobile-menu{width:100vw !important;max-width:none !important;border-radius:0 !important}'
  + '.journey{margin-top:14px}.jrow{display:flex !important;gap:2px !important;grid-template-columns:none !important}'
  + '.jstep{flex:1 1 0;min-width:0}.jdot{width:34px !important;height:34px !important}'
  + '.jdot .ico{width:15px;height:15px}.jbadge{transform:scale(.82)}'
  + '.jlbl{font-size:10.2px !important;line-height:1.2 !important;margin-top:6px !important;word-break:normal;hyphens:auto}'
  + '.jflight{display:none !important}.jhead{margin-bottom:8px !important}'
  + '.hero-rate{gap:6px !important}.hero-rate .hchip{font-size:12px !important;padding:5px 10px !important}'
  + '}'
  + '</style>';

function mobileBar(waNumber) {
  const wa = 'https://wa.me/' + String(waNumber || '').replace(/\D/g, '')
    + '?text=' + encodeURIComponent('Hi Glovels, I would like help with studying abroad.');
  return '<nav class="glv-mbar" aria-label="Quick actions">'
    + '<a href="/find-university"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>Find University</a>'
    + '<a class="go" href="/#packages" data-mbar-packages><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8l9-5 9 5-9 5-9-5z"/><path d="M3 8v8l9 5 9-5V8"/></svg>Packages</a>'
    + '<a class="wa" href="' + wa + '" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c1.7.7 2.4.8 3.2.7.5-.1 1.5-.6 1.7-1.2s.2-1.1.2-1.2-.2-.2-.4-.3z"/></svg>WhatsApp</a>'
    /* Patch 219: the website chat on a phone — the corner is hidden there, so
       the bar carries a Chat button that opens the same chat window. */
    + (SITE_CHAT_OFF ? '' : '<button type="button" data-mbar-chat><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.9-.9L3 21l1.9-4.6A8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5z"/></svg>Chat</button>')
    + '</nav>'
    + '<script>(function(){var c=document.querySelector("[data-mbar-chat]");if(c)c.addEventListener("click",function(){var f=document.querySelector(".gv-chat-fab");if(f){f.click();}else{location.href="/contact-us";}});})();</script>'
    + '<script>(function(){var b=document.querySelector("[data-mbar-packages]");if(!b)return;'
    + 'function show(){var s=document.querySelector("[data-show-packages]");if(s&&document.getElementById("packages")&&document.getElementById("packages").hidden){s.click();}'
    + 'var p=document.getElementById("packages");if(p){setTimeout(function(){p.scrollIntoView({behavior:"smooth",block:"start"});},60);return true;}return false;}'
    + 'b.addEventListener("click",function(e){if(show())e.preventDefault();});'
    + 'if(location.hash==="#packages"){var t=0,i=setInterval(function(){if(show()||++t>20)clearInterval(i);},250);}})();</script>';
}

/* Patch 195: the student's own portal pages show money in their currency
   too (the office's screens stay in rupees). */
const STUDENT_PAGES = /^\/(dashboard|profile|documents|universities|applications|visa|services|scholarships|messages)(\.html)?\/?$/;
/* Patch 241: a staff screen opened by an account that cannot use it says so
   plainly, with the way back to that account's own screen, instead of
   drawing the staff menu around an empty or broken page. */
const STAFF_GUARD = {
  marketing: 'marketing', ops: 'casework', 'leads-command': 'casework',
  leads: 'casework', chat: 'casework', counsellor: 'casework', letters: 'casework',
};
function staffGuard(html, pathname) {
  const m = /^\/([a-z-]+?)(\.html)?\/?$/.exec(String(pathname || ''));
  const need = m && STAFF_GUARD[m[1]];
  if (!need || html.indexOf('data-staff-guard') >= 0) return html;
  const js = '<script data-staff-guard>(function(){var need=' + JSON.stringify(need) + ';'
    + 'fetch("/api/auth/me",{credentials:"same-origin"}).then(function(r){return r.json();}).then(function(d){'
    + 'var u=d&&d.user;if(!u||d.mustChange)return;var p=u.perms||[];'
    + 'var ok=u.role==="admin"||(need==="casework"?u.role==="counsellor":p.indexOf("marketing")>=0);if(ok)return;'
    + 'var home=u.role==="student"?"/dashboard":u.role==="partner"?"/partner":p.indexOf("marketing")>=0?"/marketing":p.indexOf("content")>=0?"/home":p.indexOf("catalogue")>=0?"/catalogue":u.role==="counsellor"?"/ops":"/";'
    + 'var label=u.role==="student"?"Go to my dashboard":"Go to my screen";'
    + 'var w=document.createElement("div");w.setAttribute("role","alert");'
    + 'w.style.cssText="position:fixed;inset:0;z-index:9999;background:#f6f8fb;display:flex;align-items:center;justify-content:center;padding:24px;font:400 15px/1.6 system-ui,sans-serif;color:#0b1e31";'
    + 'w.innerHTML="<div style=\\"max-width:420px;text-align:center\\"><b style=\\"display:block;font-size:20px;margin-bottom:8px\\">This screen is not for your account</b><p style=\\"margin:0 0 18px;color:#5b6b7d\\">Your account opens a different part of Glovels.</p><a href=\\""+home+"\\" style=\\"display:inline-block;padding:11px 20px;border-radius:10px;background:#1e4fa3;color:#fff;font-weight:700;text-decoration:none\\">"+label+"</a></div>";'
    + 'document.body.appendChild(w);}).catch(function(){});})();</script>';
  const at = html.lastIndexOf('</body>');
  return at < 0 ? html : html.slice(0, at) + js + '\n' + html.slice(at);
}
function withMobileKit(html, pathname) {
  html = staffGuard(html, pathname);
  if (html.indexOf('<header class="site"') < 0) {
    if (STUDENT_PAGES.test(String(pathname || '')) && html.indexOf('<script src="/glovels-pay.js') < 0) {
      const end = html.lastIndexOf('</body>');
      if (end >= 0) return html.slice(0, end) + '<script src="/glovels-pay.js?v=279" defer></script>\n' + html.slice(end);
    }
    return html;
  }
  if (html.indexOf('data-mobile-kit') >= 0) return html;
  let wa = '';
  try { wa = String(((content.get('finder') || {}).contact || {}).whatsapp || ((content.get('finder') || {}).contact || {}).phone || ''); } catch (e) { wa = ''; }
  wa = wa || '917093314089';
  html = html.replace('</head>', MOBILE_CSS + '</head>');
  const at = html.lastIndexOf('</body>');
  /* Patch 194: the currency script on every public page, so every rupee
     figure is shown in the visitor's own money (it also runs the checkout). */
  const pay = html.indexOf('<script src="/glovels-pay.js') >= 0 ? '' : '<script src="/glovels-pay.js?v=279" defer></script>';
  return at < 0 ? html : html.slice(0, at) + mobileBar(wa) + pay + '\n' + html.slice(at);
}

function globalFooter(html) {
  const fi = html.lastIndexOf('<footer class="site"');
  if (fi < 0) return html;
  let foot = html.slice(fi);
  foot = foot
    .replace(/\s*<div class="office"><b>(?:Hyderabad|Phone)<\/b>[\s\S]*?<\/div>/g, '')
    .replace(/\s*<div class="fmap"[^>]*>[\s\S]*?<\/div>/g, '')
    .replace(/\s*<div class="mapbox">[\s\S]*?<\/button>\s*<\/div>/g, '')
    .replace(/(class="fbot">\s*(?:©|&copy;)[^<]*?)Glovels Consultants Private Limited\./, '$1Glovels.');
  return html.slice(0, fi) + foot;
}
function withPublicChrome(html) {
  if (html.indexOf('<style data-chrome>') >= 0 || html.indexOf('<header class="site"') < 0) return html;
  html = withHeaderNav(html);
  /* Skip link → the page's main landmark. */
  html = withMain(html);
  if (!/id="main"/.test(html)) html = html.replace(/<main(?=[\s>])/, '<main id="main" tabindex="-1"');
  if (/id="main"/.test(html)) html = html.replace(/(<body[^>]*>)/, '$1<a class="skip-link" href="#main">Skip to content</a>');
  /* 31 Oct (owner): a global footer. No office address, map or Indian phone
     number on every page — the contact page carries all of that — and the
     name is just Glovels. The company's legal particulars stay on the
     contact page and in the Terms. */
  return html.replace('</head>', CHROME_CSS + '</head>');
}
function socialsHtml(links) {
  if (!links.length) return '';
  const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return '<div class="socials" data-socials style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">'
    + links.map(l => '<a href="' + esc(l.url) + '" target="_blank" rel="noopener" aria-label="Glovels on ' + esc(l.label) + '"'
      + ' style="display:inline-flex;align-items:center;height:32px;padding:0 12px;border-radius:9px;background:rgba(255,255,255,.08);'
      + 'color:#c8d6e4;font:700 12.4px/1 inherit;text-decoration:none;letter-spacing:.01em">' + esc(l.label) + '</a>').join('')
    + '</div>';
}
function withSocials(html, pathname) {
  const links = socialLinks();
  const row = socialsHtml(links);
  const had = /<div class="socials">[\s\S]*?<\/div>/;
  if (had.test(html)) {
    html = html.replace(had, row);
  } else if (row) {
    /* Only the first footer; a page has one. */
    const i = html.indexOf('<div class="fbot">');
    if (i > 0) html = html.slice(0, i) + row + '\n  ' + html.slice(i);
  }
  /* Round 176: the Organization block is on the home page whether or not a
     social account is ticked — the name and the address are what Google
     ties a business listing to; sameAs is extra when there is one. */
  if ((pathname === '/' || pathname === '/index') && html.indexOf('"@type":"Organization"') < 0) {
    const org = {
      '@context': 'https://schema.org', '@type': 'Organization', name: 'Glovels',
      url: SITE_URL + '/', logo: SITE_URL + '/og/glovels.png',
    };
    if (links.length) org.sameAs = links.map(l => l.url);
    org['@id'] = SITE_URL + '/#organization';
    org.legalName = 'Glovels Consultants Private Limited';
    html = html.replace('</head>', '<script type="application/ld+json">' + JSON.stringify(org).replace(/</g, '\\u003c') + '</script>'
      + '<script type="application/ld+json">' + JSON.stringify(localBusiness(links)).replace(/</g, '\\u003c') + '</script></head>');
  }
  return html;
}

/*
 * Round 178 (A6): the Hyderabad office as a LocalBusiness — only what the
 * site itself already states (the contact page and the footer): the address,
 * the phone and email from Finder & contact, the hours, the social accounts
 * the office ticked. Not invented: no geo co-ordinates, no price range, no
 * rating — the owner supplies those (see the round 178 report).
 */
function localBusiness(links) {
  let c = {};
  try { c = ((content.get('finder') || {}).contact) || {}; } catch (e) { c = {}; }
  const tel = String(c.phone || '+917093314089').replace(/[^0-9+]/g, '');
  const lb = {
    '@context': 'https://schema.org', '@type': 'LocalBusiness',
    '@id': SITE_URL + '/#office',
    name: 'Glovels', legalName: 'Glovels Consultants Private Limited',
    description: 'Study-abroad and work-abroad consultancy in Hyderabad for Indian students: public universities in Germany and other countries, applications, funding and visas.',
    url: SITE_URL + '/', logo: SITE_URL + '/og/glovels.png', image: SITE_URL + '/og/glovels.png',
    telephone: tel, email: String(c.email || 'info@glovels.com'),
    address: {
      '@type': 'PostalAddress',
      streetAddress: 'Metro Pillar C1734, Plot No 60, H No 1-102, 1st Floor, behind Big C Mobiles, Madhapur',
      addressLocality: 'Hyderabad', addressRegion: 'Telangana', postalCode: '500081', addressCountry: 'IN',
    },
    openingHoursSpecification: [{
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
      opens: '09:30', closes: '19:30',
    }],
    hasMap: 'https://www.google.com/maps?q=Metro+Pillar+C1734,+Madhapur,+Hyderabad,+Telangana+500081',
    areaServed: 'IN',
    parentOrganization: { '@id': SITE_URL + '/#organization' },
  };
  if (links && links.length) lb.sameAs = links.map(l => l.url);
  return lb;
}

/* Round 178 (D5): the three service pages as Services, for the pages that
   do not already carry one. */
const SERVICE_LD = {
  'work-opportunity-card': { name: 'Germany Opportunity Card (Chancenkarte) application support', serviceType: 'Work visa consultancy' },
  'language-german': { name: 'German language classes, A1 to B2', serviceType: 'Language training' },
  'visa-processing': { name: 'Visa processing', serviceType: 'Visa consultancy' },
};
function withServiceLd(html, slug) {
  const s = SERVICE_LD[slug];
  if (!s || /"@type":\s*"Service"/.test(html)) return html;
  const d = /<meta name="description" content="([^"]*)"/.exec(html);
  const ld = {
    '@context': 'https://schema.org', '@type': 'Service', name: s.name, serviceType: s.serviceType,
    description: d ? d[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"') : undefined,
    provider: { '@type': 'Organization', '@id': SITE_URL + '/#organization', name: 'Glovels', url: SITE_URL + '/' },
    areaServed: 'IN', url: SITE_URL + '/' + slug,
  };
  return html.replace('</head>', '<script type="application/ld+json">' + JSON.stringify(ld).replace(/</g, '\\u003c') + '</script></head>');
}

/* Patch 204: every click on a public page, and every "stayed and read",
   sent to our own server (server/marketing.js) as well as to Google
   Analytics when that is set up. No cookies of its own, no person: a name,
   the button's words, where it pointed, the page. */
const TRACKER_JS = `(function(){
var S="/api/t";
function send(n,l,t){try{var b=JSON.stringify({n:n,l:String(l||"").slice(0,80),t:String(t||"").slice(0,160),p:location.pathname});
if(navigator.sendBeacon){navigator.sendBeacon(S,new Blob([b],{type:"application/json"}));}
else{fetch(S,{method:"POST",headers:{"Content-Type":"application/json"},body:b,keepalive:true,credentials:"same-origin"});}}catch(e){}}
window.glvTrack=function(n,p){try{if(window.gtag)gtag("event",n,p||{})}catch(e){}
try{if(window.glvTagEvent)glvTagEvent(n,p||{})}catch(e){}
try{var x=p||{};send(String(n).toLowerCase().replace(/[^a-z0-9_]/g,"_").slice(0,40),x.label||x.package||x.item_name||x.value||"",x.page||"")}catch(e){}};
function kind(el,href){
var d=el.getAttribute("data-track");if(d)return d.toLowerCase().replace(/[^a-z0-9_]/g,"_").slice(0,40);
if(/^tel:/i.test(href))return"call";if(/wa\.me|whatsapp/i.test(href))return"whatsapp";if(/^mailto:/i.test(href))return"email";
if(el.closest("[data-package],[data-buy],.pkg,.package"))return"package";
if(/[/](login|signup|register)/i.test(href))return"signup";
if(/^https?:/i.test(href)&&href.indexOf(location.host)<0)return"outbound";
if(el.closest("header,nav"))return"nav";if(el.closest("footer"))return"footer";
return el.tagName==="BUTTON"?"button":"link";}
document.addEventListener("click",function(e){var el=e.target&&e.target.closest&&e.target.closest("a,button,[data-track]");if(!el)return;
var href=el.getAttribute("href")||"";var label=el.getAttribute("data-track-label")||el.getAttribute("aria-label")||(el.textContent||"").replace(/\s+/g," ").trim()||el.getAttribute("title")||"";
var k=kind(el,href);send(k,label,href.split("?")[0]);
if(k==="call"||k==="whatsapp"||k==="email"){try{if(window.gtag)gtag("event","contact",{method:k,label:label.slice(0,80)})}catch(e){}try{if(window.glvTagEvent)glvTagEvent("contact",{method:k})}catch(e){}}},true);
var q=function(e){var el=e.target;if(!el||!el.matches)return;if(el.matches('input[type="search"],input[name="q"],input[data-search],[role="search"] input')){var v=(el.value||"").trim();if(v.length>1)send("search",v,"");}};
document.addEventListener("change",q,true);
var seen=0,on=0,ppl=0;function tick(){if(document.visibilityState==="visible"){seen+=1;if(seen>=2&&!ppl){ppl=1;send("seen","","");}if(seen>=15&&!on){on=1;send("engaged","","");}}}
setInterval(tick,1000);})();`;
function withAnalytics(html, req) {
  if (html.includes('<script data-track>')) return html;
  const hook = '<script data-track>' + TRACKER_JS + '</script>';
  /* Patch 267: every tag the office has pasted (server/tags.js), with the
     consent banner where the visitor's country needs one. */
  let S = null, consent = 'none';
  try {
    S = MTAGS.settingsOf(db);
    let country = '';
    try { country = req ? (GEOIP.forRequest(req, GEOIP.clientIpOf(req)).country || '') : ''; } catch (e) { country = ''; }
    const ck = /(?:^|;\s*)glv_consent=(all|essential)/.exec(String((req && req.headers && req.headers.cookie) || ''));
    consent = MTAGS.consentOf(S, country, ck ? ck[1] : '');
  } catch (e) { S = null; }
  const tag = S ? MTAGS.head(S, { consent }) : '';
  const after = S ? MTAGS.body(S, { consent }) : '';
  html = html.replace('</head>', hook + tag + '</head>');
  /* The real <body> tag starts a line; the home page's stylesheet quotes
     the word in a comment, which is not where a banner goes. */
  if (after) html = /^<body\b[^>]*>/m.test(html) ? html.replace(/^<body\b[^>]*>/m, m => m + after) : html.replace('</body>', after + '</body>');
  return html;
}

/*
 * Round 176 (go-live): the four policy pages, with the particulars missing.
 *
 * Each page hides the row for every particular not yet typed on Home page →
 * Legal, so with nothing typed the Terms read as a policy with no company
 * behind it. Until the office fills them in, a notice says so in plain
 * words, written on the server so it is there before any script runs.
 */
const GOLIVE = require('./server/golive.js');
const LEGAL_PAGES = new Set(['terms', 'privacy', 'refunds', 'grievance']);
function withLegalNotice(html) {
  const missing = GOLIVE.legalMissing(content);
  if (!missing.length || html.indexOf('data-legal-notice') >= 0) return html;
  const block = '<div class="legal-notice" data-legal-notice role="note" style="margin:14px 0 18px;padding:12px 14px;'
    + 'border-radius:10px;background:#fff8e6;border:1px solid #f1d9a0;font-size:13.4px;line-height:1.6;color:#0b1f3a">'
    + '<b>Company details are being updated.</b> The registered particulars this page quotes '
    + '(' + missing.map(esc).join(', ') + ') are being added. Until then, write to the office at the address in the footer.</div>';
  const i = html.indexOf('<ul class="legal-particulars">');
  if (i >= 0) return html.slice(0, i) + block + html.slice(i);
  return html.replace(/(<h1[^>]*>[\s\S]*?<\/h1>)/, '$1' + block);
}

/* Round 176 (go-live): a canonical on every static public page. The
   generated pages (blog, university, finder) write their own; the fifty
   built pages never carried one, so www / onrender / ?utm variants of the
   same page had nothing telling Google they are one page. */
function withCanonical(html, pathname) {
  if (!CFG.siteUrl) return html;
  html = withSiteOrigin(html, pathname);
  if (/<link rel="canonical"/i.test(html)) return html;
  const i = html.indexOf('</head>');
  if (i < 0) return html;
  return html.slice(0, i) + '<link rel="canonical" href="' + esc(CFG.siteUrl + pathname) + '">\n' + html.slice(i);
}

/*
 * The social tags, made to agree with the canonical.
 *
 * The pages on disk were written with https://www.glovels.com in og:url,
 * og:image and twitter:image, and one of them (visa-processing) in its own
 * canonical. The server then wrote a canonical for GLOVELS_URL under it —
 * https://glovels.com — so every public page named two origins for itself,
 * and the one the sharing crawlers read was the one that 301s. In the
 * <head> only, every glovels.com origin becomes the configured one.
 *
 * And a page with no og:image (the six blog posts that predate the editor)
 * or no og:title (the home page) gets the site's default picture and its
 * own <title> and description, so a link pasted into WhatsApp shows a
 * preview rather than a grey box.
 */
function withSiteOrigin(html, pathname) {
  const end = html.indexOf('</head>');
  if (end < 0) return html;
  let head = html.slice(0, end);
  head = head.replace(/https?:\/\/(?:www\.)?glovels\.com(?=[/"'])/gi, CFG.siteUrl);
  /* Every page's picture is 1200×630; "summary" asks X for a thumbnail. */
  head = head.replace(/<meta name="twitter:card" content="summary">/i, '<meta name="twitter:card" content="summary_large_image">');
  const add = [];
  if (!/property="og:title"/i.test(head)) {
    const t = /<title>([^<]*)<\/title>/i.exec(head);
    if (t && t[1].trim()) add.push('<meta property="og:title" content="' + t[1].trim() + '">');
  }
  if (!/property="og:description"/i.test(head)) {
    const d = /<meta name="description" content="([^"]*)"/i.exec(head);
    if (d && d[1].trim()) add.push('<meta property="og:description" content="' + d[1] + '">');
  }
  if (!/property="og:url"/i.test(head)) add.push('<meta property="og:url" content="' + esc(CFG.siteUrl + pathname) + '">');
  if (!/property="og:image"/i.test(head)) add.push(ogTags(DEFAULT_OG, 'Glovels').trim());
  if (add.length) head += add.join('\n') + '\n';
  return head + html.slice(end);
}

function forIndexing(html, slug) {
  /* Every public page goes through here, which makes it the one place to add
     the office's destinations to the menu. */
  if (!PORTAL_PAGES.has(slug)) html = withAddedDestinations(html);
  /* Round 178: the Germany master's guides in the footer and on /study-in-germany. */
  if (!PORTAL_PAGES.has(slug)) { try { html = GUIDES.withLinks(html, slug); } catch (e) { /* before boot, or no catalogue */ } }
  if (!CFG.allowIndexing) return html;
  if (PORTAL_PAGES.has(slug)) return html;
  return html.replace(NOINDEX,
    '<meta name="robots" content="index,follow,max-image-preview:large">');
}

/* Patch 159: /find-university — every programme, filtered, sorted, in the
   address. The module renders with the same code the browser runs. */
const FINDPAGE = require('./server/findpage.js');
/* Patch 180: the rows for one /find-university address, narrowed in the
   database (api.js candidatesFor does the same for /api/find/match), and
   the finder's option lists over the whole on-site set, remembered until
   the catalogue changes. */
function findCandidateRows(f) {
  if (typeof db.findCandidates !== 'function') return liveCatalogue();
  const base = { country: f.country, level: f.level, field: f.field, apply: f.apply, sort: f.sort, limit: 4000 };
  /* 3 Nov (live scale): with words typed, the full-text index first; the
     broad read is the fallback (api.js candidatesFor, the same change). */
  let got = null;
  if (f.q) {
    const ix = findUniIndex();
    const keys = new Set(require('./server/unisearch.js').match(ix, f.q));
    const names = [...new Set(ix.filter(r => keys.has(r.uKey)).map(r => r.university))];
    const n = db.findCandidates(Object.assign({}, base, { match: f.q, universities: names }));
    if (n.rows.length) got = n;
  }
  if (!got) got = db.findCandidates(base);
  return got.rows.map(fromRow);
}
/* One line per on-site university (name, short name, city) for the search
   box's narrowing above — remembered until the catalogue changes. */
let findUniMemo = null;
function findUniIndex() {
  const v = typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0;
  if (findUniMemo && findUniMemo.v === v) return findUniMemo.rows;
  const rows = (typeof db.uniNamesOnSite === 'function' ? db.uniNamesOnSite() : [])
    .map(r => ({ university: r.university, shortName: r.short_name || '', city: r.city || '', uKey: UNIS.uKeyOf(r.university), isPublic: !!r.is_public }));
  findUniMemo = { v, rows };
  return rows;
}
let findFacetMemo = null;
function findFacetLists() {
  const v = typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0;
  if (findFacetMemo && findFacetMemo.v === v && Date.now() - findFacetMemo.at < 60 * 60 * 1000) return findFacetMemo.lists;
  const FINDMOD = require('./server/find.js');
  const rows = typeof db.facetRowsOnSite === 'function'
    ? db.facetRowsOnSite().map(r => ({ country: r.country, level: r.level, field: r.field,
      intakes: (() => { try { return JSON.parse(r.intakes) || []; } catch (e) { return []; } })() }))
    : liveCatalogue().filter(p => !p.searchOnly && p.level && p.field);
  const lists = FINDMOD.facetValues(rows);
  findFacetMemo = { v, at: Date.now(), lists };
  return lists;
}
const findPageCache = new Map();
const findPage = FINDPAGE.makeFindPage({
  templates, fill, metaHoles, liveCatalogue, liveCountries, absolute, defaultOg: DEFAULT_OG, content, slugOf: UNIS.slugOf,
  candidates: findCandidateRows, facetLists: findFacetLists, destinationCount,
  tagsOf: require('./server/tags.js').memoTagsOf(() => (typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0), 12000),
});
/* Round 178 (Part D): a page per NAMED programme, the university FAQ and the
   Germany master's guides — server/guides.js. */
const GUIDES = require('./server/guides.js').makeGuides({
  db, esc, absolute, templates, fill, metaHoles, HERO, rootLinks, liveCountries, hiddenUniversitySlugs, universityOf,
  defaultOg: DEFAULT_OG, uniCss: () => UNI_CSS, uniJs: () => UNI_JS.replace("'../dashboard.html'", "'/dashboard'"),
});
const FIND_SRC = {
  'find.js': () => fs.readFileSync(path.join(__dirname, 'server', 'find.js'), 'utf8'),
  /* reqs.js is CommonJS; wrapped so the browser gets window.REQS. */
  'reqs.js': () => '(function(){var module={exports:{}};\n' + fs.readFileSync(path.join(__dirname, 'server', 'reqs.js'), 'utf8') + '\nwindow.REQS=module.exports;})();',
  'find-page.js': () => FINDPAGE.FIND_PAGE_JS,
  /* 10 Oct: the tag search — match()/tagsOf() for the browser's own rows;
     the dictionary itself stays on the server behind /api/tags. */
  'tags.js': () => fs.readFileSync(path.join(__dirname, 'server', 'tags.js'), 'utf8'),
};

/*
 * Round 176 (go-live): one address.
 *
 * Once GLOVELS_URL names the real domain, a page fetched as www.glovels.com
 * or as glovels.onrender.com is the same page at a second address — a
 * duplicate site to a search engine, and the old test address living on in
 * people's bookmarks. A GET or HEAD for any other host is sent to the
 * canonical one with a 301, same path and query. Never for localhost or a
 * bare IP (a laptop, the health check from inside the host), never when
 * GLOVELS_URL is unset, and CANONICAL_HOST_REDIRECT=false switches it off.
 */
const CANON = (() => {
  if (/^(0|false|no|off)$/i.test(String(process.env.CANONICAL_HOST_REDIRECT || ''))) return null;
  const u = String(process.env.GLOVELS_URL || '').trim();
  if (!/^https?:\/\//i.test(u)) return null;
  try { const p = new URL(u); return { host: p.host.toLowerCase(), origin: p.origin }; } catch (e) { return null; }
})();
function canonicalRedirect(req) {
  if (!CANON) return '';
  if (req.method !== 'GET' && req.method !== 'HEAD') return '';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  if (!host || host === CANON.host) return '';
  const bare = host.replace(/:\d+$/, '');
  if (bare === 'localhost' || bare === '127.0.0.1' || bare === '[::1]' || /^\d+\.\d+\.\d+\.\d+$/.test(bare)) return '';
  if (req.url === '/api/health') return '';
  return CANON.origin + req.url;
}

/*
 * 3 Nov (pen test): one request must never take the server down. The handler
 * is an async function, so anything it throws becomes a rejected promise,
 * and Node's default for an unhandled rejection is to exit — which is what a
 * malformed address did (see the decoding block below). Caught here, logged,
 * and answered with a 500 if nothing has been written yet.
 */
/*
 * Patch 290: WHAT FROZE IT. The site went down twice on 24 Nov (13:53 and
 * 16:07 IST): Render's health check timed out after five seconds, the one CPU
 * was at 100%, memory was a quarter of its limit — and the log held nothing
 * before the restart, because nothing here says what a request cost. So:
 *
 *   slow    any request that takes over a second is logged with its method,
 *           path (no query string — it can carry an email) and time;
 *   stall   the event loop is timed every second; a tick that arrives more
 *           than 1.5 s late means one piece of work held the whole server,
 *           and it is logged with the requests that were in flight.
 *
 * Both are one line each and rate-limited, so a bad minute cannot fill the
 * log. The next freeze names its cause in the Render log.
 */
const SLOW_MS = Number(process.env.SLOW_MS) || 1000;
const STALL_MS = Number(process.env.STALL_MS) || 1500;
const inFlight = new Map();
let reqSeq = 0, slowSaid = 0, slowWindow = 0;
const sayLimited = line => {
  const now = Date.now();
  if (now - slowWindow > 60000) { slowWindow = now; slowSaid = 0; }
  if (++slowSaid <= 30) console.warn(line);
  else if (slowSaid === 31) console.warn('  slow   (more this minute, not shown)');
};
const pathOnly = u => String(u || '').split('?')[0].slice(0, 120);
function watchRequest(req, res) {
  const id = ++reqSeq, at = Date.now();
  inFlight.set(id, { at, what: req.method + ' ' + pathOnly(req.url) });
  let done = false;
  const end = () => {
    if (done) return; done = true;
    inFlight.delete(id);
    const ms = Date.now() - at;
    /* A live stream is open for as long as the screen is: long, not slow. */
    if (/event-stream/.test(String(res.getHeader('content-type') || ''))) return;
    if (ms >= SLOW_MS) sayLimited('  slow   ' + ms + ' ms  ' + res.statusCode + '  ' + req.method + ' ' + pathOnly(req.url));
  };
  res.on('finish', end); res.on('close', end);
}
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now(), late = now - lastTick - 1000;
  lastTick = now;
  if (late >= STALL_MS) {
    const busy = [...inFlight.values()].filter(x => now - x.at < 120000).sort((a, b) => a.at - b.at).slice(0, 6)
      .map(x => x.what + ' (' + (now - x.at) + ' ms)').join(', ');
    sayLimited('  stall  the server did nothing else for ' + late + ' ms \u2014 in flight: ' + (busy || 'no request (a timer or a background job)'));
  }
}, 1000).unref();

const server = http.createServer((req, res) => {
  watchRequest(req, res);
  handleRequest(req, res).catch(e => {
    console.error('  request failed', req.method, String(req.url || '').slice(0, 200), e && e.message);
    try {
      if (!res.headersSent) send(res, 500, 'Something went wrong on the server');
      else res.destroy();
    } catch (e2) { try { res.destroy(); } catch (e3) { /* gone */ } }
  });
});

async function handleRequest(req, res) {
  let { pathname, query } = url.parse(req.url);

  const canon = canonicalRedirect(req);
  if (canon) return send(res, 301, '', 'text/html', { Location: canon });

  {
    const turned = BOTGATE.check(req, pathname, query);
    if (turned) { res.writeHead(turned.code, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(turned.body) }, turned.headers)); return res.end(req.method === 'HEAD' ? undefined : turned.body); }
  }

  /* patch 265: /zh/…, /ar/… — the same page in another language. The prefix
     comes off here and the request is answered exactly as the English one
     is; send() translates the finished page on its way out. The office's
     screens, the API and the files never take a prefix: they go back to the
     plain address. A language the office has switched off goes to English. */
  {
    const lm = I18N.PREFIX_RE.exec(pathname);
    if (lm) {
      const lang = lm[1];
      const rest = pathname.slice(lm[0].length) || '/';
      const q = query ? '?' + query : '';
      /* Patch 270: a language still being translated is not on the public
         site. The office previews it (any staff session) and the site-read
         reads it (from this machine), so its lines are queued; a visitor is
         sent to the English page until it is complete. */
      if (!TRANSLATOR.enabledLangs().includes(lang)) {
        const ip = String((req.socket && req.socket.remoteAddress) || '');
        const crawl = /glovels-i18n-crawl/.test(String(req.headers['user-agent'] || '')) && /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(ip);
        let staff = false;
        if (!crawl) { const w = whoIsIt(req); staff = !!(w && w.role && w.role !== 'student' && w.role !== 'partner'); }
        if (!(crawl || staff) || !TRANSLATOR.allLangs().includes(lang)) return send(res, 302, '', 'text/html', { Location: rest + q });
        req.__i18nPreview = true;
      }
      /* The home of a language is /zh/ — with the slash, so the relative
         links of the written pages resolve under the prefix. */
      if (rest === '/' && pathname.length === lm[0].length) return send(res, 301, '', 'text/html', { Location: '/' + lang + '/' + q });
      if (rest !== '/' && !I18N.prefixHref(lang, rest).startsWith('/' + lang + '/')) return send(res, 302, '', 'text/html', { Location: rest + q });
      req.__lang = lang;
      req.url = rest + q;
      pathname = rest;
    }
  }

  if (pathname === '/find-university' || pathname === '/find-university/' || pathname === '/find-university.html') {
    if (pathname !== '/find-university') return send(res, 301, '', 'text/html', { Location: '/find-university' + (query ? '?' + query : '') });
    /* 3 Nov (live scale): the page runs the finder over 4,000 rows for the
       address (0.6-1.1 s at 68,000 rows), is open to every visitor and
       crawler, and depends on nothing but the address and the catalogue.
       The same address asked again within two minutes is answered from
       memory; forty addresses are kept (~10 MB). The signed-in menu is put
       on after, per viewer, as before. */
    const fpKey = (typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0) + '|' + (query || '');
    let out = findPageCache.get(fpKey);
    if (!out || Date.now() - out.at > 2 * 60 * 1000) {
      out = Object.assign({ at: Date.now() }, findPage.render(query || '') || { html: '' });
      findPageCache.delete(fpKey);
      findPageCache.set(fpKey, out);
      while (findPageCache.size > 40) findPageCache.delete(findPageCache.keys().next().value);
    }
    if (out && out.html) {
      /* Round 178: an empty result carries the counsellor form (find.js askFormHtml) — its styles and its sender. */
      const html = (out.indexable ? forIndexing(out.html, 'find-university') : withAddedDestinations(out.html))
        .replace('</head>', NOLIST_CSS + '</head>').replace('</body>', NOLIST_JS + '</body>');
      return send(res, 200, withSignedInNav(html), TYPES['.html'], { 'Cache-Control': 'no-cache' });
    }
  }
  /* Patch 274: the country code on every phone box (assets/phone-cc.js). */
  if (pathname === '/js/blogimg.js') return send(res, 200, fs.readFileSync(path.join(ROOT, 'assets', 'blogimg.js')), TYPES['.js'], { 'Cache-Control': 'public, max-age=3600' });
  if (pathname === '/js/shrink.js') return send(res, 200, fs.readFileSync(path.join(ROOT, 'assets', 'shrink.js')), TYPES['.js'], { 'Cache-Control': 'public, max-age=3600' });
  if (pathname === '/js/phone.js') return send(res, 200, fs.readFileSync(path.join(ROOT, 'assets', 'phone-cc.js')), TYPES['.js'], { 'Cache-Control': 'public, max-age=3600' });
  if (pathname === '/js/i18n.js') return send(res, 200, fs.readFileSync(path.join(ROOT, 'assets', 'i18n-client.js')), TYPES['.js'], { 'Cache-Control': 'public, max-age=3600' });
  const findJs = /^\/js\/(find\.js|reqs\.js|find-page\.js|tags\.js)$/.exec(pathname);
  if (findJs) return send(res, 200, FIND_SRC[findJs[1]](), TYPES['.js'], { 'Cache-Control': 'no-cache' });

  /* Patch 186: /api/v1/… is the address the apps are built against — the same
     endpoints as /api/…, so a later change on the website side can move
     /api/ without breaking an app already on somebody's phone. */
  if (pathname.startsWith('/api/v1/')) {
    pathname = '/api/' + pathname.slice(8);
    req.url = '/api/' + req.url.slice(8);
  }

  // The API first — it owns /api/* and the form endpoint.
  if (pathname.startsWith('/api/') || pathname === '/send.php') {
    const handled = await api(req, res, pathname);
    if (handled || res.headersSent) return;      // belt and braces: never answer twice
    return send(res, 404, JSON.stringify({ error: 'No such endpoint' }), TYPES['.json']);
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');

  /* A trailing slash is the same page at a second address. /study-in-germany/
     and /blog/ answered 404 — a link typed with the slash, or copied from a
     site that adds one, lost the visitor and, to Google, the page. One 301 to
     the clean address, query kept; the root and the well-known folders are
     left alone. */
  /* Not for the folders that are never served: /data/uploads/ answered 301
     to /data/uploads, which is refused — a refusal needs no redirect. */
  if (pathname.startsWith('/data/') || pathname.startsWith('/server/')) return send(res, 403, 'Forbidden');
  if (pathname.length > 1 && pathname.endsWith('/') && !pathname.startsWith('/.well-known/')) {
    return send(res, 301, '', 'text/html',
      { Location: pathname.replace(/\/+$/, '') + (query ? '?' + query : '') });
  }

  /*
   * /reset is the sign-in page.
   *
   * The set-a-new-password form lives on login.html, which reads the token out
   * of the query string — one page rather than two copies of the same markup.
   * The emails, though, were built with `/reset?token=…`, and nothing serves
   * that: every reset link ever sent pointed at a 404. The links are written
   * correctly now, and this keeps the ones already in people's inboxes working.
   */
  if (pathname === '/reset') {
    return send(res, 302, '', 'text/html',
      { Location: '/login' + (query ? '?' + query : '') });
  }

  /*
   * /.well-known/assetlinks.json — what makes the Android app an app.
   *
   * A Trusted Web Activity is this site running full-screen inside an Android
   * shell. Android will only drop the browser's address bar if it can fetch
   * THIS file from THIS domain and find the signing certificate of the app
   * that is asking. Without it the app still works and still looks wrong: a
   * URL bar across the top of every screen, which reviewers read as a wrapped
   * website and users read as a browser pretending to be an app.
   *
   * Generated rather than shipped, for the reason robots.txt is: the
   * fingerprint is not known until Google has signed the first upload, it can
   * change, and a file on disk means a developer and a redeploy every time it
   * does. It comes from the Mobile app card in the office instead.
   *
   * With nothing configured this is an empty array — which is valid, and
   * verifies nothing, which is the honest answer before there is an app.
   */
  /* Patch 186: the iPhone app's universal links — the twin of assetlinks.
     Served at both addresses Apple checks, as JSON, without a redirect. */
  if (pathname === '/.well-known/apple-app-site-association' || pathname === '/apple-app-site-association') {
    return send(res, 200, JSON.stringify(appleSiteAssociation(), null, 2) + '\n',
      'application/json', { 'Cache-Control': 'public, max-age=3600' });
  }
  if (pathname === '/.well-known/assetlinks.json') {
    return send(res, 200, JSON.stringify(assetLinks(), null, 2) + '\n',
      TYPES['.json']);
  }

  /* Ahead of the static files, so the generated answer wins over the one on
     disk rather than depending on which is found first. */
  /* A picture somebody uploaded for a post. The name is minted by images.js and
     nothing else is looked up, so ../ cannot reach the database beside it. A
     name changes when the file does, hence the year-long cache. */
  const pic = /^\/images\/([a-z0-9][a-z0-9-]{0,120}\.(?:jpg|png|gif|webp))$/.exec(pathname);
  if (pic) {
    const f = IMAGES.fileFor(IMAGES_DIR, pic[1]);
    if (!f) return notFound(res);
    return send(res, 200, fs.readFileSync(f.path), f.mime,
      { 'Cache-Control': 'public, max-age=31536000, immutable' });
  }

  /* University logos (server/logos.js). Only a file the index names is
     served, by its bare name, so ../ cannot reach anything beside them; a
     name changes when the file does, hence the year-long cache. The index
     itself is at /logos/index.json for the scripts that draw a logo beside
     a name the server did not — the counsellor's matcher list. */
  if (pathname === '/logos/index.json') {
    return send(res, 200, JSON.stringify(LOGOS.index()), TYPES['.json'], { 'Cache-Control': 'public, max-age=3600' });
  }
  if (pathname.startsWith('/logos/')) {
    let name = '';
    try { name = decodeURIComponent(pathname.slice(7)); } catch (e) { name = ''; }
    const f = name ? LOGOS.pathFor(name) : null;
    if (!f) return notFound(res);
    return send(res, 200, fs.readFileSync(f), LOGOS.mimeOf(f),
      { 'Cache-Control': 'public, max-age=31536000, immutable' });
  }

  /* Round 15 Oct (1): a country flag as a picture. The emoji flag is two
     letters on Windows ("DE" in a box), so every badge draws one of these
     instead (assets/flags, from flag-icons, MIT). Only a bare two-letter name
     is looked up, so nothing beside the folder is reachable. */
  {
    const fm = /^\/flags\/([a-z]{2})\.svg$/.exec(pathname);
    if (fm) {
      const f = path.join(__dirname, 'assets', 'flags', fm[1] + '.svg');
      if (!fs.existsSync(f)) return notFound(res);
      return send(res, 200, fs.readFileSync(f), 'image/svg+xml',
        { 'Cache-Control': 'public, max-age=2592000' });
    }
  }

  if (pathname === '/robots.txt') return send(res, 200, robotsTxt(), TYPES['.txt']);
  /* Patch 267: IndexNow's proof that this host sent the ping — the key, at /<key>.txt. */
  const ink = /^\/([a-f0-9]{32})\.txt$/.exec(pathname);
  if (ink) { const key = MTAGS.settingsOf(db).indexnowKey; if (key && key === ink[1]) return send(res, 200, key, TYPES['.txt']); }
  if (pathname === '/llms.txt') return send(res, 200, llmsTxt(), 'text/plain; charset=utf-8', { 'Cache-Control': 'public, max-age=3600' });
  if (pathname === '/sitemap.xml') {
    if (!CFG.allowIndexing) return notFound(res);
    return send(res, 200, sitemapXml(), TYPES['.xml']);
  }
  const smPart = /^\/sitemap-(pages|universities-(\d{1,3})|programmes-(\d{1,3}))\.xml$/.exec(pathname);
  if (smPart) {
    if (!CFG.allowIndexing) return notFound(res);
    const kind = smPart[1] === 'pages' ? 'pages' : smPart[2] ? 'universities' : 'programmes';
    return send(res, 200, sitemapXml(kind, Number(smPart[2] || smPart[3] || 1)), TYPES['.xml']);
  }

  /*
   * /acceptance/<reference> — the receipt for what somebody accepted.
   *
   * Readable by the person it is about, by the office, and by nobody else. An
   * order still waiting for its account is readable with its email in the
   * query, because the person who has just paid has no account to sign in to
   * yet and is exactly who needs to see this.
   */
  /* Ahead of the static files, because there is no file — the page is the
     database, rendered. `success-stories.html` reaches it through the same
     .html redirect every other internal link on this site goes through. */
  /*
   * The addresses glovels.com has today, on Wix.
   *
   * "SEOs are ranked good and SEOs are working well. In the new website also we
   *  want to make sure we continue the same."
   *
   * The blog posts keep their addresses — /post/<slug> is the same on both
   * sites, which is why the import keeps the slug. The PAGES do not: the Wix
   * site says /canada-pr and /study-in-uk, this one says /migrate-canada-pr and
   * /study-in-united-kingdom. The day the domain moves, every one of those old
   * addresses is a link Google holds and a student has bookmarked, and a 404
   * on it throws the ranking away. A 301 hands it over.
   *
   * Only addresses that are on the Wix sitemap today, and only where this site
   * has the page. Not /services: that is the student's Services screen here.
   * Anything not listed is a 404, honestly.
   */
  const WIX_MOVED = {
    '/about': '/about-us', '/contact': '/contact-us', '/career': '/careers',
    '/french': '/language-french', '/glovels-referral-program': '/refer',
    '/terms-of-use': '/terms', '/privacy-policy': '/privacy',
    '/study-in-uk': '/study-in-united-kingdom',
    '/canada-pr': '/migrate-canada-pr', '/australia-pr': '/migrate-australia-pr',
    '/germanyopportunitycard': '/work-opportunity-card',
    '/nursing-jobs-in-germany': '/work-nursing-germany',
    '/pharma-jobs-in-germany': '/work-pharma-germany',
    '/medical-pg-in-germany': '/work-medical-pg-germany',
    '/ielts-toefl-pte': '/test-ielts-toefl-pte', '/gre-gmat-sat': '/test-gre-gmat-sat',
    '/pricing-india': '/#packages', '/pricing-global': '/#packages',
    '/book-online': '/#counsel',
    '/useful-links': '/glossary', '/project': '/success-stories',
  };
  /* Round 30 Sep (issue 4): an original one-paragraph page hands over to the
     full article that replaces it — once that article is published. */
  {
    const m = /^\/post\/([a-z0-9-]{1,90})(?:\.html)?$/.exec(pathname);
    const to = m && REPLACED_BY[m[1]];
    if (to) {
      const p = db.postBySlug(to);
      if (p && p.status === 'published') return send(res, 301, '', 'text/html', { Location: '/post/' + to });
    }
  }
  if (Object.prototype.hasOwnProperty.call(WIX_MOVED, pathname)) {
    return send(res, 301, '', 'text/html', { Location: WIX_MOVED[pathname] });
  }
  /* Wix's blog categories and tags: /blog/categories/german, /blog/tags/x.
     The posts keep their own addresses; the lists land on the index. */
  if (/^\/blog\/(?:categories|tags|hashtags|page)\//.test(pathname)) {
    return send(res, 301, '', 'text/html', { Location: '/blog' });
  }
  /* Round 178 (B2): Wix's author archives — /profile/<member>/profile and the
     like. /profile on its own is the student's profile screen here and is
     left alone; anything under it is an old Wix author page. */
  if (/^\/profile\/./.test(pathname)) {
    return send(res, 301, '', 'text/html', { Location: '/blog' });
  }

  /* A "Study in …" page for a destination the office added — only when no
     file of that name exists; the written pages keep the static path. */
  const studyUrl = /^\/study-in-([a-z0-9-]{1,60})(?:\.html|\/)?$/.exec(pathname);
  if (studyUrl && !hasStudyFile(studyUrl[1])) {
    const c = countryByStudySlug(studyUrl[1]);
    if (c && c.active !== false) {
      if (pathname !== '/study-in-' + studyUrl[1]) return send(res, 301, '', 'text/html', { Location: '/study-in-' + studyUrl[1] });
      const page = studyPage(c);
      if (page) return send(res, 200, externalizeScripts(forIndexing(page, 'study-in-' + studyUrl[1]), 'study-in-' + studyUrl[1]), TYPES['.html']);
    }
  }

  /* One page per university, and the list. Rendered from the live catalogue;
     not files, so they sit ahead of the static handler. A .html spelling or a
     trailing slash goes to the clean address like every other page. */
  if (pathname === '/university' || pathname === '/university/' || pathname === '/university.html') {
    if (pathname !== '/university') return send(res, 301, '', 'text/html', { Location: '/university' });
    const page = universitiesIndexPage();
    if (page) return send(res, 200, externalizeScripts(forIndexing(page, 'university'), 'university'), TYPES['.html']);
  }
  /* The scripts of a public page, as one file (externalizeScripts). */
  const jsUrl = /^\/js\/([a-z0-9-]+(?:__[a-z0-9-]+)?\.[0-9a-f]{12}\.js)$/.exec(pathname);
  if (jsUrl) {
    const js = scriptFile(jsUrl[1]);
    if (js == null) return notFound(res);
    return send(res, 200, js, TYPES['.js'], { 'Cache-Control': 'public, max-age=31536000, immutable' });
  }

  /* Round 178 (Part D): /university/<uni>/<programme> for a NAMED programme
     (a German public row has none — a 404 like any unknown address), and the
     Germany master's guides; an empty guide is a 404 too (server/guides.js). */
  {
    const g = GUIDES.route(pathname);
    if (g && g.redirect) return send(res, 301, '', 'text/html', { Location: g.redirect });
    if (g && g.status === 404) return notFound(res);
    if (g && g.html) return send(res, 200, externalizeScripts(g.noindex ? g.html : forIndexing(g.html, g.key), g.key), TYPES['.html']);
  }
  const uniUrl = /^\/university\/([a-z0-9-]{1,90})(?:\.html|\/)?$/.exec(pathname);
  if (uniUrl) {
    if (pathname !== '/university/' + uniUrl[1]) {
      return send(res, 301, '', 'text/html', { Location: '/university/' + uniUrl[1] });
    }
    const u = universityOf(uniUrl[1]);
    if (!u) return notFound(res);
    const page = universityPage(u, req);
    /* A page the office took off search keeps its noindex whatever the site
       setting says — forIndexing would put it back. */
    if (page) return send(res, 200, externalizeScripts(u.extras.hidden ? page : forIndexing(page, 'university-' + u.slug), 'university__' + u.slug), TYPES['.html']);
  }

  if (pathname === '/success-stories') {
    const page = successStoriesPage();
    /* The header script every other public page carries (withSignedInNav),
       so a signed-in student sees "My dashboard" here too, not "Sign in". */
    if (page) return send(res, 200, withSignedInNav(forIndexing(page, 'success-stories')), TYPES['.html']);
  }

  const acc = /^\/acceptance\/([A-Za-z0-9-]{3,30})$/.exec(pathname);
  if (acc) {
    const order = db.orderByReference(acc[1]);
    if (!order) return notFound(res);
    const who = whoIsIt(req);
    const asked = String((url.parse(req.url, true).query || {}).email || '')
      .trim().toLowerCase();
    const allowed = (who && who.role !== 'student')
      || (who && Number(order.student_id) === Number(who.id))
      || (asked && asked === String(order.email || '').toLowerCase());
    if (!allowed) {
      return send(res, 403,
        '<!doctype html><meta charset="utf-8"><title>Sign in to see this</title>'
        + '<body style="font:400 15px/1.6 system-ui,sans-serif;max-width:34em;margin:14vh auto;'
        + 'padding:0 20px;color:#0b1e31"><h1 style="font-size:22px">This one is yours, so '
        + 'we have to know it is you</h1><p>Sign in with the email address the order was '
        + 'placed under, and open it from your dashboard.</p>'
        + '<p><a href="/login" style="font-weight:700;color:#13385c">Sign in</a></p></body>',
        TYPES['.html']);
    }
    let accepted = null;
    try { accepted = order.accepted ? JSON.parse(order.accepted) : null; } catch (e) { /* none */ }
    const html = acceptancePage(order, accepted);
    /* Patch 260 (owner, 4 Nov): the page lives under /acceptance/, so the
       template's relative "login.html" resolved to /acceptance/login.html —
       a 404 from every link in the header. Root the links, and let the
       header know they are signed in, as every other public page does. */
    if (html) return send(res, 200, withSignedInNav(rootLinks(html)), TYPES['.html']);
  }

  /*
   * /blog and /post/<slug>, from the database.
   *
   * Ahead of the static files on purpose: the six .html files are still on
   * disk, and whichever answers first is what the world reads. The database is
   * the one the office can edit.
   */
  if (pathname === '/blog' || pathname === '/blog.html') {
    const list = blogList(Number(url.parse(req.url, true).query.page) || 1);
    if (list.page > list.pages) return notFound(res);
    const html = blogIndexPage(list, req.__lang);
    if (html) return send(res, 200, externalizeScripts(html, 'blog'), TYPES['.html']);
  }
  const tagUrl = /^\/blog\/tag\/([a-z0-9-]{1,60})\/?$/.exec(pathname);
  if (tagUrl) {
    const tg = tagTable().get(tagUrl[1]);
    if (!tg) return notFound(res);
    const pageNo = Math.max(1, Number(url.parse(req.url, true).query.page) || 1);
    const pages = Math.max(1, Math.ceil(tg.posts.length / BLOG_PER));
    if (pageNo > pages) return notFound(res);
    const list = Object.assign(tg.posts.slice((pageNo - 1) * BLOG_PER, pageNo * BLOG_PER), { page: pageNo, pages, total: tg.posts.length, per: BLOG_PER });
    const html = blogIndexPage(list, req.__lang, tg);
    if (html) return send(res, 200, externalizeScripts(html, 'blog'), TYPES['.html']);
  }
  const postUrl = /^\/post\/([a-z0-9-]{1,90})(?:\.html)?$/.exec(pathname);
  if (postUrl) {
    const post = db.postBySlug(postUrl[1]);
    /* Round 178 (B3/B5): an archived post's address hands over to the blog
       (staff can still open it to read it); an address the office changed on
       purpose hands over to the new one. 301 either way — never a 404. */
    if (post && post.status === 'archived') {
      const who = whoIsIt(req);
      if (!(who && who.role !== 'student')) return send(res, 301, '', 'text/html', { Location: '/blog' });
    }
    if (!post) {
      let moves = {};
      try { moves = db.content('postMoves') || {}; } catch (e) { moves = {}; }
      const to = Object.prototype.hasOwnProperty.call(moves, postUrl[1]) ? String(moves[postUrl[1]]) : '';
      if (to && /^[a-z0-9-]{1,90}$/.test(to)) return send(res, 301, '', 'text/html', { Location: '/post/' + to });
    }
    if (post && post.body && String(post.body).trim()) {
      /* A draft is visible to staff, so Preview shows the real page rather
         than an approximation of it, and to nobody else. */
      const who = post.status === 'published' ? null : whoIsIt(req);
      if (post.status === 'published' || (who && who.role !== 'student')) {
        /* patch 265: the post translated whole, under /zh/post/…; its title
           and description are then not units for the dictionary pass. */
        let shown = post;
        if (req.__lang) {
          const t = postInLang(post, req.__lang);
          if (t.translated) { shown = t.post; req.__i18nSkip = [shown.meta_title || shown.title, shown.meta_desc || shown.excerpt || '', headTitle(shown.meta_title || shown.title), clipWords(shown.meta_title || shown.title, 65), clipWords(shown.meta_desc || shown.excerpt || PROSE.summarise(shown.body), 160), shown.title]; }
        }
        const html = postPage(shown, post.status !== 'published', req.__lang);
        if (html) return send(res, 200, post.status === 'published' ? externalizeScripts(html, 'post__' + post.slug) : html, TYPES['.html']);
      }
      if (post.status !== 'published') {
        /* ...unless the page it is going to replace is still on disk.
         *
         * blogList() lists exactly these on the public index — the six pages
         * that were on glovels.com before the editor existed, kept until a
         * written post replaces each one, because dropping them the day the
         * database took over would have taken six live pages off the site.
         * That is the intention; the 404 here defeated it. Every card on the
         * public blog index answered 404, and the office screen said they were
         * drafts, so nobody was looking.
         *
         * The file is what a visitor gets until Publish, which is what the
         * comment on blogList has always said. */
        const orig = path.join(ROOT, 'post', post.slug + '.html');
        if (!fs.existsSync(orig)) return notFound(res);
        return send(res, 200, externalizeScripts(withCanonical(forIndexing(fs.readFileSync(orig, 'utf8'), post.slug), '/post/' + post.slug), 'post__' + post.slug),
          TYPES['.html']);
      }
    }
  }

  /*
   * 3 Nov (pen test): the address as the file system will read it, BEFORE
   * any of the refusals below look at it. They were matching the raw
   * pathname, and resolveSafe decoded and normalised it afterwards — so
   * /assets/%2e%2e/serve.js passed every check as "assets/…" and was served
   * as the server's own source (render.yaml, the Dockerfile and tests/ with
   * it). And decodeURIComponent throws on a bare "%", which nothing caught:
   * GET /% took the whole process down, for everybody, from one unsigned
   * request. Decoded once here, refused if it cannot be, and every check
   * from this point reads the same string the file system will.
   */
  {
    let decoded = '';
    try { decoded = decodeURIComponent(pathname); } catch (e) { return notFound(res); }
    if (decoded.indexOf('\0') >= 0) return notFound(res);
    pathname = path.posix.normalize(decoded.replace(/\\/g, '/'));
    if (!pathname.startsWith('/')) return notFound(res);
  }

  /* A file whose name starts with an underscore is a template, not a page.
     /post/_post.tpl answered 200 and served the blog template with {{H1}} in
     it — a page with holes where the words go, on a public address. */
  if (/(?:^|\/)_/.test(pathname)) return notFound(res);

  // The database and anything a student uploaded are never served as files.
  if (pathname.startsWith('/data/') || pathname.startsWith('/server/')
      || /\.(db|db-wal|db-shm)$/.test(pathname) || /enquiries.*\.log$/.test(pathname)) {
    return send(res, 403, 'Forbidden');
  }

  /* 23 Oct: the site's own source is not a page. /serve.js, /package.json,
     /tests/* and the build scripts all answered 200. Folders that hold
     tools, and every file at the top level except the pages, icons,
     manifests and the two scripts the browser loads, now answer 404. */
  {
    const segs = pathname.split('/').filter(Boolean);
    if (segs.some(s => s.startsWith('.'))
        || /^(tests|__pycache__|node_modules|scripts)$/.test(segs[0] || '')) return notFound(res);
    if (segs.length === 1) {
      const name = segs[0];
      const PUBLIC_TOP = /\.(html|ico|png|svg|jpg|jpeg|webp|webmanifest|txt|xml)$/i;
      const PUBLIC_FILES = ['fitpanel.js', 'sw.js', 'glovels-pay.js', 'staff-theme.css', 'staff-wording.js', 'staff-menu.js', 'staff-push.js', 'staff-attend.js', 'staff-stage7.js', 'staff-leads.js', 'staff-file.js', 'staff-letters.js', 'staff-work.js', 'letter-cards.js'];
      const hasExt = /\.[a-z0-9]+$/i.test(name);
      if (hasExt && !PUBLIC_TOP.test(name) && !PUBLIC_FILES.includes(name)) return notFound(res);
      if (!hasExt && /^(Dockerfile|LICENSE|Makefile|Procfile)$/i.test(name)) return notFound(res);
    }
  }

  /* Patch 185: the address a payment gateway's reviewer asks for. Glovels
     ships nothing; the delivery policy is a section of the refund page. */
  if (/^\/(shipping|shipping-policy|delivery|delivery-policy)(\.html)?\/?$/.test(pathname)) {
    return send(res, 301, '', 'text/html', { Location: '/refunds#delivery' });
  }

  let file = resolveSafe(pathname);
  if (!file) return send(res, 403, 'Forbidden');

  // A .html address redirects to the clean one, so the same page is never
  // reachable at two URLs — matching the live redirect.
  if (/\.html$/.test(pathname) && pathname !== '/index.html') {
    return send(res, 301, '', 'text/html',
      { Location: pathname.replace(/\.html$/, '') + (query ? '?' + query : '') });
  }
  if (pathname === '/index.html') {
    return send(res, 301, '', 'text/html', { Location: '/' + (query ? '?' + query : '') });
  }

  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    const idx = path.join(file, 'index.html');
    if (fs.existsSync(idx)) file = idx;
    else return notFound(res);
  }

  if (!fs.existsSync(file) && fs.existsSync(file + '.html')) file += '.html';
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return notFound(res);

  const ext = path.extname(file).toLowerCase();
  /* The seed catalogue, with every public programme named against the id the
     finder's locked rows carry. Search and university pages are free to
     browse — but this file matched the locked, profile-fitted rows to their
     names, which is what a package is for (patch 146). Staff only. */
  if (path.basename(file) === 'catalogue.json' && path.dirname(file) === ROOT) {
    const who = whoIsIt(req);
    if (!who || who.role === 'student' || who.role === 'partner') return notFound(res);
  }
  if (ext === '.html') {
    const slug = path.basename(file, '.html');
    let html = fs.readFileSync(file, 'utf8');
    /* The portal pages keep their baked list: a signed-in student browsing
       universities by name is searching, which is free — and since the
       finder's locked rows carry stand-in ids, nothing in that list can be
       matched back to them (patch 146). */
    /* The home page's baked public rows too: the live catalogue brings them
       back as locked rows with stand-in ids, and the baked ones carried the
       real ids (patch 146). */
    /* Round 175: the showcase's baked list (`const P = [`) as well — its
       public rows carried the real university key (a hash of the name, which
       the public university list reverses) and the hidden name's length. The
       live catalogue replaces the list on load, and in gated mode a public
       row never reaches the showcase anyway. */
    if (slug === 'index' && path.dirname(file) === ROOT) html = withoutPublicSeed(html, file, ['"programs": [', 'const P = [']);
    /* The "Real journeys, real outcomes" rail's link, straight to /success-stories. */
    if (slug === 'index' && path.dirname(file) === ROOT) html = STORIES.withHomeLink(html, { db, content, logoFor: LOGOS.logoFor });
    if (slug.startsWith('study-in-')) {
      html = withDestinationUniversities(withLiveDestinationFacts(html, slug), slug);
    }
    html = withoutScripts(html, query, slug);
    html = forIndexing(html, slug);
    if (LEGAL_PAGES.has(slug) && path.dirname(file) === ROOT) html = withLegalNotice(html);
    if (SERVICE_LD[slug] && path.dirname(file) === ROOT) html = withServiceLd(html, slug);
    if (!PORTAL_PAGES.has(slug)) {
      const rel = path.relative(ROOT, file).replace(/\.html$/, '').replace(/\\/g, '/');
      html = withCanonical(html, rel === 'index' ? '/' : '/' + rel);
    }
    /* Public pages only: the office's screens keep their scripts inline. The
       key is the page's path with / as __, so the file can be rebuilt. */
    if (!PORTAL_PAGES.has(slug)) html = externalizeScripts(html, path.relative(ROOT, file).replace(/\.html$/, '').replace(/[\\/]/g, '__'));
    return send(res, 200, html, TYPES['.html']);
  }

  send(res, 200, fs.readFileSync(file),
    TYPES[ext] || 'application/octet-stream');
}

process.on('SIGINT', () => {
  try { db.close(); } catch (e) {}
  console.log('\n  Stopped. Your data is saved in ' + path.relative(ROOT, DATA) + '/\n');
  process.exit(0);
});

/*
 * How long a request may dawdle. Node's defaults leave the request body open
 * indefinitely, so a client that sends one byte a minute holds a connection
 * for as long as it likes, and enough of them hold them all. Headers within
 * thirty seconds; a whole request — a ten-megabyte scan over a weak mobile
 * signal is the slow case — within five minutes. Neither touches a response
 * already being written, so the messenger's open connection is unaffected.
 */
/* Patch 273: Render's proxy keeps a connection to this server open and
   reuses it for up to 120 s. Node closes an idle one after 5 s by default,
   so now and then the proxy sent a visitor's request down a connection this
   server had just closed — a TCP reset, and Render shows that visitor its
   502 page while the site is otherwise fine. Render's guidance: keep-alive
   above 120 s, and headersTimeout above keep-alive. */
server.keepAliveTimeout = 125 * 1000;
server.headersTimeout = 126 * 1000;
server.requestTimeout = 5 * 60 * 1000;

/* Patch 318: the guide pages are built once here, before the site takes its
   first visitor, so that no visitor's request is the one that builds them.
   After this they are rebuilt behind the pages already being served. */
try { if (typeof GUIDES.warm === 'function') GUIDES.warm(); } catch (e) { /* no catalogue yet */ }
server.listen(PORT, CFG.host, () => {
  backup.schedule();
  /* The real path, not a hard-coded "data/". On a host DATA_DIR is a mounted
     volume somewhere else entirely, and a start-up line that names the wrong
     directory is the line you trust while looking for a database that is not
     where it says. */
  const where = path.join(DATA, db.kind === 'sqlite' ? 'glovels.db (SQLite)' : 'glovels-data.json');
  console.log(`
  Glovels is running.

${configure.describe(CFG)}

    Website    ${SITE_URL}/
    Sign in    ${SITE_URL}/login
    Portal     ${SITE_URL}/dashboard

  ${db.countStudents()} account(s), ${db.catalogueStats().onSite + db.catalogueStats().searchOnly} programmes across ${db.countries().length} destinations.
  Data is stored in ${where}.${importedCat ? '\n  Catalogue imported from catalogue.json (' + importedCat + ' programmes) — it lives in the database now.' : ''}
  Email: ${mail.mode === 'api' ? 'sending over HTTPS through ' + (mail.status().provider || 'the mail provider') : mail.mode === 'smtp' ? 'sending through ' + (mail.status().host || 'mail.env')
    : 'NOT SENDING \u2014 written to data/outbox/ as .eml files. Set SMTP_HOST,\n         SMTP_USER and SMTP_PASS in the environment (or mail.env) and restart.\n         Organisation \u2192 Email says the same thing, with a test button.'}.
  WhatsApp: ${notify.whatsappReady ? 'configured' : 'off — the messenger works without it'}.
${newTiers ? `  ${newTiers} entry package(s) added and live — the machine delivers them.\n` : ''}${movedTiers ? `  ${movedTiers} entry tier(s) moved into Services, where a private-university\n  shortlist belongs.\n` : ''}${newServices ? `  ${newServices} new service(s) added to the catalogue.\n` : ''}${newCountries ? `  ${newCountries} destination(s) added \u2014 they have pages on the site and are on the\n  Destinations tab now, with no programmes yet.\n` : ''}${openedServices ? `  ${openedServices} of them are priced on request and are live \u2014 the button asks a\n  counsellor.\n` : ''}${deliveringPkgs ? `  ${deliveringPkgs} package(s) now deliver the public universities they unlock \u2014 a\n  student who pays gets a shortlist without waiting for anybody.\n` : ''}${phantomCards ? `  ${phantomCards} home-page card(s) removed \u2014 they were the code that draws the\n  cards, scraped as if they were content.\n` : ''}${chipAsks ? `  The SOP and LOR studio now asks what each ticked thing actually was.\n` : ''}${placeholders ? `  The placeholder numbers and success stories are off the home page \u2014 the\n  figures and the nine testimonials from glovels.com are on it.\n` : ''}${feeModels ? `  ${feeModels} university row(s) now say what applying costs \u2014 free where we are\n  partnered, a package where we are not. The column is on the catalogue sheet.\n` : ''}${destPkgs ? `  Packages are scoped to a destination now: Germany keeps its four, and the\n  other six countries have three of their own on a second tab.\n` : ''}${filledPosts ? `  ${filledPosts} blog post(s) written into their drafts. Read them and press Publish in\n  Blog \u2192 the post.\n` : ''}${adminSeed && adminSeed.created ? `  Administrator created: ${adminSeed.email}\n` : ''}${adminSeed && adminSeed.existed ? `  Administrator: ${adminSeed.email} (already existed — ADMIN_PASSWORD does not reset it.\n  Lost it? Set ADMIN_RESET=true, redeploy, sign in, then set it back to false.)\n` : ''}${adminSeed && adminSeed.reset ? `  ⚠ ADMIN PASSWORD WAS RESET for ${adminSeed.email} from ADMIN_PASSWORD.\n    Every session it had is signed out. TURN ADMIN_RESET OFF NOW — left on, it\n    resets the password on every single deploy.\n` : ''}${seeded ? `  Three accounts created, all with the password ${seeded.password_all}:
    student     ${seeded.email}      ${seeded.shortlisted} universities, 6 documents, 1 paid order
    counsellor  ${seeded.counsellor}       answers the chat — open /counsellor
    admin       ${seeded.admin}        assigns counsellors — open /admin
` : ''}
  Uploaded documents go to data/uploads/. Neither is served over HTTP.

  Create an account on the sign-in page — it is a real one.
  Stop the server with Control-C.
`);
  /* Round 176: the go-live self-check, one block, the same facts as
     /api/staff/golive and the readiness card on Organisation. */
  try {
    const deps = { cfg: CFG, siteUrl: SITE_URL, mail, content, db, backup, dataDir: DATA, gaId: () => gaId() };
    const ps = GOLIVE.paymentsState(CFG.razorpay);
    const missing = GOLIVE.legalMissing(content);
    console.log('  [golive] url: ' + SITE_URL + ' — indexing ' + (CFG.allowIndexing ? 'ON' : 'OFF')
      + (CANON ? ' — other hosts 301 → ' + CANON.host : ''));
    console.log('  [golive] email: ' + (mail.mode === 'outbox'
      ? 'Brevo not configured — mail is queued in the outbox'
      : 'configured (' + (mail.mode === 'api' ? (mail.status().providerLabel || 'HTTPS provider') : 'SMTP ' + (mail.status().host || '')) + ')'));
    console.log('  [golive] payments: ' + ps.label + (ps.state === 'off' ? '' : (CFG.razorpay.webhookSecret ? ', webhook secret set' : ', NO webhook secret')));
    { const ss = require('./server/stripe.js').stripeState(CFG.stripe);
      console.log('  [golive] payments abroad (Stripe, ' + ((CFG.stripe && CFG.stripe.seller) || 'Glovels UG') + '): ' + ss.label
        + (ss.state === 'off' ? ' — buyers outside India pay through Razorpay' : (CFG.stripe.webhookSecret ? ', webhook secret set' : ', NO webhook secret'))); }
    console.log('  [golive] analytics: ' + (gaId() ? 'GA id ' + gaId() + ' on public pages' : 'no GA id'));
    if (missing.length) console.log('  [golive] legal details missing: ' + missing.join(', '));
    else console.log('  [golive] legal details: complete');
    GOLIVE.lines(deps).forEach(l => console.log(l));
    console.log('');
  } catch (e) { console.error('  [golive] self-check failed: ' + (e && e.message)); }
});
