'use strict';
/**
 * The JSON API the site and the portal talk to.
 *
 * Rules this file exists to enforce:
 *
 *   - The browser never decides who it is. Every portal route resolves the
 *     student from an HttpOnly session cookie, and a request for someone else's
 *     data cannot be expressed — the student id comes from the session, never
 *     from the request body.
 *   - The browser never decides what anything costs. The price list is derived
 *     from the packages block of the home page content, on the server, on every
 *     order; an `amount` arriving from the client is ignored. Editing a package
 *     price on the Home page screen therefore changes what checkout charges —
 *     which is the only way the price on the card and the price in the receipt
 *     can be guaranteed to agree.
 *   - Money is integer paise. Never floats.
 */

const crypto = require('crypto');
/* See the locked rows in /api/catalogue (patch 146). */
const OPAQUE_KEY = crypto.randomBytes(24);
const OPAQUE = (kind, v) => 'x' + kind + crypto.createHmac('sha256', OPAQUE_KEY).update(kind + ':' + String(v)).digest('hex').slice(0, 14);
/* Round 175: the university key on a locked row is salted PER RESPONSE. A
   key that held still across requests (and matched what /api/find/unis
   handed back) let two responses be joined, and a joined key plus the
   public university list named the hidden university. A fresh nonce per
   /api/catalogue response keeps the grouping inside that one response —
   "12 public universities" still counts — and says nothing outside it. */
const OPAQUE_NONCE = () => crypto.randomBytes(12).toString('hex');
const OPAQUE_SALTED = (nonce, kind, v) => 'x' + kind + crypto.createHmac('sha256', OPAQUE_KEY).update(nonce + ':' + kind + ':' + String(v)).digest('hex').slice(0, 14);
const FX = require('./fx.js');
const GEO = require('./geo.js');
const MTAGS = require('./marktags.js');   // patch 267: marketing tags, Conversions API, IndexNow
const PAY = require('./pay.js');
/* Patch 195: Stripe, for buyers outside India (Glovels UG). */
const STRIPE = require('./stripe.js');
const fs = require('fs');
const path = require('path');
const url = require('url');
const EMAILS = require('./emails.js');
const SHEET = require('./sheet.js');
const LINKS = require('./linkcheck.js');
const WRITING = require('./writing.js');
const PROSE = require('./prose.js');
const ALERTS = require('./alerts.js');
const TASKS = require('./tasks.js');
const DAYS = require('./days.js');
const SLASW = require('./slaswitch.js');   // patch 336: the office's SLA switch
const ATTEND = require('./attendance.js');
const F2S = require('./fast2sms.js');
const GRADES = require('./grades.js');
const ISO_COUNTRIES = require('./countries.js');
const APPS = require('./apps.js');
const PLANS = require('./plans.js');
const MONEY = require('./money.js');
const MATCHES = require('./matches.js');
const { cleanWriting: CLEAN_WRITING } = require('./content.js');
const IMAGES = require('./images.js');
const WIX = require('./wix.js');
const SQUEEZE = require('./squeeze.js');
const UNIS = require('./unis.js');
const DAAD = require('./daad.js');
const REQS = require('./reqs.js');
const TAGS = require('./tags.js');
const HEAVYLIB = require('./heavy.js');   // patch 316: long catalogue work, off the web server's thread
const FITCORE = require('./fitcore.js');
const FIND = require('./find.js');
/* CNS-04 (12 Oct): ONE UNIVERSITY, ONE NAME IN A SEARCH.
 * The tag dictionary holds a university under its full name AND its short
 * one — "Bremen University of Applied Sciences" and "HS Bremen", 14
 * programmes each — and + Add a university listed both. Two names that the
 * logo index files under the same logo, and that the dictionary counts on
 * the same number of rows, are one university: the longest name leads and the
 * others become its aliases (suggestions carry them; a tag chosen by any of
 * them matches rows filed under the others). */
function uniAliasGroups() {
  const LOGOS_ = require('./logos.js');
  const by = new Map();
  TAGS.dictionary().filter(e => e.type === 'University').forEach(e => {
    const f = LOGOS_.logoFor(e.value, '');
    if (!f) return;
    if (!by.has(f)) by.set(f, []);
    by.get(f).push(e);
  });
  return [...by.values()]
    .filter(g => g.length > 1 && g.every(e => e.count === g[0].count))
    .map(g => g.map(e => e.value).sort((a, b) => b.length - a.length || a.localeCompare(b)));
}
try { TAGS.setAliases(uniAliasGroups()); } catch (e) { /* no logo index: names stay separate */ }
/* The leading name of a university's alias group; "X (Y)" is tried as X and
   as Y. A name in no group is its own. */
function uniCanonical(name) {
  const n = String(name || '').trim();
  const g = TAGS.aliasesOf(n);
  if (g) return g[0];
  const m = /^([^()]+?)\s*\(([^()]+)\)\s*$/.exec(n);
  const g2 = m && (TAGS.aliasesOf(m[1]) || TAGS.aliasesOf(m[2]));
  return g2 ? g2[0] : n;
}
/* CNS-07 (3): the longest message either side of a conversation may send. */
const MSG_MAX = 5000;
const msgTooLong = n => 'A message can be 5,000 characters at most — this one is '
  + Number(n).toLocaleString('en-IN') + '. Split it in two, or attach it as a document.';

const DAY = 864e5;

/* Prices live here, not in the page. Kept in sync with the package cards by
   `npm test`-style drift checks upstream; if these disagree with the site, the
   server wins and the visitor is charged what the server says. */
/* The list of last resort. It is used only if the content module is absent —
   a caller constructing the API without it, which the test harness does — so
   that an order in that case is priced wrongly-but-safely rather than crashing.
   In the running server the real list comes from the packages block. */
const FALLBACK_PACKAGES = {
  'pkg-roadmap':  { id: 'pkg-roadmap',  name: 'Roadmap',       paise:  999900, publicUnis: 5  },
  'pkg-offer':    { id: 'pkg-offer',    name: 'Offer Letter',  paise: 4999900, publicUnis: 10 },
  'pkg-boarding': { id: 'pkg-boarding', name: 'Boarding Pass', paise: 7499900, publicUnis: 15 },
};

/*
 * The slots WE fill rather than the student.
 *
 * Everything else on the documents checklist is something a student uploads
 * and a counsellor verifies. These three are the other direction: the
 * counsellor writes them and hands them back, so they arrive verified and the
 * screens that show them offer a download rather than an upload box.
 */
const DOCSLOTS = require('./docs.js');
const FILECHECK = require('./filecheck.js');
/* Patch 169: the student's one progress model and the one readiness count. */
const JOURNEY = require('./journey.js');
/* What Glovels writes. The wider list of everything a counsellor may upload —
   including the student's own documents, arriving by email or WhatsApp — is in
   docs.js, checked against the screens at build time. */
const DELIVERABLE_SLOTS = DOCSLOTS.OURS;
const SLOT_SAID = {
  sop: 'Statement of Purpose',
  lor: 'recommendation letters',
  'visa-cover': 'visa cover letter',
};

/* A checkbox, as it arrives from a browser: true, "true", "on", "yes", 1.
   Anything else is not an agreement. */
const YES_TERMS = v => v === true || /^(true|on|yes|y|1|accepted)$/i.test(String(v == null ? '' : v).trim());

const GST_RATE = 0.18;
/* Patch 209: EU buyers pay the price plus VAT (default 19%, Glovels UG). */
const EU27 = new Set(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU',
  'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE']);

/*
 * The order states that have bought something.
 *
 * `paid` is obvious. `owing` counts because it is the state on a site with no
 * gateway, where a counsellor collects and the office has decided the student
 * may proceed. `part` counts because the student HAS paid — the first
 * instalment is money in the account and the work has started; withholding
 * what they bought until the last part lands would make paying in parts
 * pointless. `awaiting` does not: a gateway is mid-collection and has confirmed
 * nothing.
 */
const EARNED = new Set(['paid', 'owing', 'part']);
/* Patch 215 (QA, critical): what OPENS the public universities' names. An
   `owing` order is still money the office expects (EARNED, for the books),
   but it no longer unlocks anything: with no gateway connected, anyone who
   pressed Confirm saw every name they were "owed" for free. The names open
   when money arrives — a gateway payment, or the office recording one. */
const UNLOCKS = new Set(process.env.UNLOCK_UNPAID === 'on' ? ['paid', 'owing', 'part'] : ['paid', 'part']);
/* UNLOCK_UNPAID=on: the old rule, for the legacy test suites written before
   this change (as TASK_STEP_HOURS=0 is for the step clock). Never on Render. */

/* ------------------------------------------------------------------ helpers */

const json = (res, code, obj, headers) => {
  const out = SQUEEZE.squeeze(res.req, Buffer.from(JSON.stringify(obj)), 'application/json', Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  }, headers || {}));
  res.writeHead(code, out.headers);
  res.end(out.body);
};

/*
 * How much a request may carry, by what it is. A passport scan is ten
 * megabytes; a contact form is a few hundred bytes. One cap for both meant
 * any visitor could make the server buffer and parse twenty-five megabytes of
 * JSON on the enquiry endpoint, before a single check had run.
 */
const MAX_UPLOAD_BODY = 25 * 1024 * 1024;
const MAX_JSON_BODY = 64 * 1024;
const MAX_WEBHOOK_BODY = 1024 * 1024;
/* The one route that is meant to carry something big in JSON: a partner's
   logo arrives as a data URL, and the route itself allows 300KB of it. The
   general 64KB limit was quietly refusing every logo above about 48KB of
   picture — the upload died with no status and no message, and the route's
   own polite "300KB or under, please" was unreachable. */
const BIG_JSON = new Map([['/api/partner/logo', 640 * 1024], ['/api/i18n/learn', 256 * 1024]]);

const readBody = (req, max = MAX_UPLOAD_BODY) => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > max) { req.destroy(); reject(new Error('too large')); return; }
  req.on('data', c => {
    size += c.length;
    if (size > max) { req.destroy(); reject(new Error('too large')); return; }
    chunks.push(c);
  });
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});

/**
 * The request body as an object, or an empty one.
 *
 * Every caller writes `b.something` immediately, so this has to return
 * something with properties — always. It used to hand back whatever
 * JSON.parse produced, which for the perfectly legal body `null` is `null`,
 * and for `[1,2]` or `"hi"` is a value with no properties. A POST of the
 * four characters `null` therefore crashed the handler, including on
 * /api/auth/login, where nobody has signed in yet.
 *
 * An array or a string is not an object either, and every route here expects
 * named fields, so those become {} too rather than a surprise further down.
 */
const readJson = async (req, max) => {
  let raw = '';
  try { raw = (await readBody(req, max || MAX_JSON_BODY)).toString('utf8'); } catch (e) { return {}; }
  if (!raw) return {};
  let v;
  try { v = JSON.parse(raw); } catch (e) { return {}; }
  return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
};

/* The bytes exactly as they arrived. A webhook signature is computed over those
   bytes, and JSON.parse followed by JSON.stringify is not the identity — key
   order and whitespace both move — so a re-serialised body never verifies. */
const readRaw = req => readBody(req, MAX_WEBHOOK_BODY);

/* Patch 186: a request from the Glovels app (it sends X-Glovels-Client:
   app/<platform>/<version>). Sign-in answers it with the session token in the
   body, since it cannot read an HttpOnly cookie. */
const fromApp = req => /^app\b/i.test(String(req.headers['x-glovels-client'] || ''));
const withToken = (req, body, token) => (fromApp(req) ? Object.assign({}, body, { token }) : body);

const inrOf = paise => '\u20b9' + Math.round(Number(paise || 0) / 100).toLocaleString('en-IN');

function cookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  /* Patch 186: the Android and iPhone apps sign in with the same session, sent
     as `Authorization: Bearer <token>` because an app keeps no cookie jar.
     A browser cannot attach this header to another site's request without a
     CORS grant this server never gives, so it opens no cross-site hole. */
  if (!out.glovels_session) {
    const m = /^Bearer\s+([A-Za-z0-9._~+\/=-]{16,200})$/.exec(String(req.headers.authorization || '').trim());
    if (m) out.glovels_session = m[1];
  }
  return out;
}

/* scrypt, from the standard library. Storing a password any other way — plain,
   or a bare SHA — is the difference between an embarrassing breach and a
   catastrophic one, because people reuse passwords. */
const hashPassword = (pw, salt) =>
  crypto.scryptSync(String(pw), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');

const newSalt = () => crypto.randomBytes(16).toString('hex');

/*
 * A password somebody will have to read out over a bad phone line.
 *
 * base64url gives 0/O and l/1/I in the same string, which is fine for a machine
 * and miserable for a counsellor dictating it to a student in a noisy office.
 * These are the letters and digits that survive being spoken, grouped so the
 * eye can hold them: `nutmeg-4718-cobalt`.
 *
 * Three groups of that shape is about 40 bits — weak as a permanent password
 * and entirely adequate for one that must be replaced at first sign-in, which
 * is enforced rather than suggested.
 */
const PW_WORDS = ['amber', 'basalt', 'cobalt', 'cedar', 'delta', 'ember', 'flint', 'garnet',
  'harbour', 'indigo', 'jasper', 'kestrel', 'lantern', 'meadow', 'nutmeg', 'onyx',
  'pepper', 'quartz', 'rowan', 'saffron', 'topaz', 'umber', 'violet', 'willow'];
const pick = arr => arr[crypto.randomInt(arr.length)];
const newPassword = () =>
  pick(PW_WORDS) + '-' + String(crypto.randomInt(1000, 9999)) + '-' + pick(PW_WORDS);
const newToken = () => crypto.randomBytes(32).toString('hex');

const safeEqual = (a, b) => {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
};

const validEmail = e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(e || ''));
/*
 * Reduce anything a person might type to the ten digits of an Indian mobile.
 *
 * The obvious version — strip non-digits, then strip a leading "91" — is wrong,
 * and wrong in a way that only shows up for real customers: 91 is also the
 * start of a legitimate ten-digit mobile. 9123456781 became 23456781 and was
 * refused as "not a valid Indian mobile" at sign-up, at checkout and on the
 * counselling form. Every number in the 91xxxxxxxx range — a whole live series —
 * could not buy anything.
 *
 * So the country code is only removed when removing it actually leaves ten
 * digits: length decides, not the prefix.
 */
const tenDigits = p => {
  const d = String(p || '').replace(/\D+/g, '');
  if (d.length === 12 && d.startsWith('91')) return d.slice(2);   // +91 98765 43210
  if (d.length === 11 && d.startsWith('0')) return d.slice(1);    // 0 98765 43210
  if (d.length > 10) return d.slice(-10);                          // 0091..., +91-0...
  return d;
};
const validPhone = p => /^[6-9]\d{9}$/.test(tenDigits(p));
/* A phone number from anywhere — the team has people in Germany. Digits,
   with a leading +, spaces, hyphens and brackets allowed; 8 to 15 digits
   once those are stripped; and not a single letter, because
   "$%qwere13123123456" was accepted as a mobile number and stored. */
/* Patch 186: how a number is stored. An Indian mobile as +91 and ten
   digits, as before; anything else as typed, + and digits only — a Lagos
   number must not come back as +91 and the last ten of its digits. */
const storePhone = p => {
  const v = String(p == null ? '' : p).trim();
  if (!v) return '';
  if (validPhone(v) && !(/^\+/.test(v) && !/^\+\s*91/.test(v))) return '+91' + tenDigits(v);
  const d = v.replace(/\D/g, '');
  return d ? (/^\+/.test(v) ? '+' : '') + d : '';
};
const anyPhone = p => {
  const v = String(p == null ? '' : p).trim();
  if (!/^\+?[\d\s().-]+$/.test(v)) return false;
  const d = v.replace(/\D/g, '');
  return d.length >= 8 && d.length <= 15;
};

/* Very small multipart parser — one file field plus text fields, which is all
   the upload form sends. A general parser is a dependency; this is 30 lines. */
/*
 * A filename that can be stored and handed back.
 *
 * Carriage returns were the obvious half: Node will not write a header
 * containing one, so a document uploaded with a line break in its name could
 * never be downloaded again, by the student or anybody else. But the same is
 * true of every other character Node's header serialiser refuses — the C1
 * block, and the bidirectional and invisible formatting marks, which is how
 * "gnp.exe.pdf" is written to look like a PDF in the first place. So the test
 * here is not a list of bad characters; it is whether the character is one
 * this application is willing to put in a header at all.
 */
function cleanFilename(f) {
  const out = String(f == null ? '' : f)
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/g, '')
    .slice(0, 200).trim();
  return out || 'upload';
}

/*
 * The header itself, built once rather than at each of the five places a file
 * leaves the application. Anything outside plain printable ASCII is put in
 * the RFC 5987 form instead of the quoted one, so an Indian or Chinese
 * filename reaches the browser intact and no byte of it reaches the header
 * unescaped.
 */
function disposition(name) {
  const clean = cleanFilename(name);
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '') || 'download';
  const plain = 'attachment; filename="' + ascii + '"';
  return clean === ascii ? plain : plain + "; filename*=UTF-8''" + encodeURIComponent(clean);
}

/* Patch 283: every part, files included, in order — for an upload that
   carries several files at once (the small copies of one picture). */
function parseMultipartAll(buf, boundary) {
  const out = [];
  const sep = Buffer.from('--' + boundary);
  let start = buf.indexOf(sep);
  while (start !== -1) {
    const next = buf.indexOf(sep, start + sep.length);
    if (next === -1) break;
    const part = buf.slice(start + sep.length, next);
    const headEnd = part.indexOf('\r\n\r\n');
    if (headEnd > 0) {
      const head = part.slice(0, headEnd).toString('utf8');
      const name = /name="([^"]*)"/.exec(head);
      const file = /filename="([^"]*)"/.exec(head);
      if (name) out.push({ name: name[1], filename: file ? cleanFilename(file[1]) : '', data: part.slice(headEnd + 4, part.length - 2) });
    }
    start = next;
  }
  return out;
}
function parseMultipart(buf, boundary) {
  const out = { fields: {}, file: null };
  const sep = Buffer.from('--' + boundary);
  let start = buf.indexOf(sep);
  while (start !== -1) {
    const next = buf.indexOf(sep, start + sep.length);
    if (next === -1) break;
    const part = buf.slice(start + sep.length, next);
    const headEnd = part.indexOf('\r\n\r\n');
    if (headEnd > 0) {
      const head = part.slice(0, headEnd).toString('utf8');
      const body = part.slice(headEnd + 4, part.length - 2);   // strip trailing CRLF
      const name = /name="([^"]*)"/.exec(head);
      const file = /filename="([^"]*)"/.exec(head);
      if (name) {
        /* A filename is echoed back in a Content-Disposition header on every
           download. A carriage return inside it is not a header Node will
           write, so it threw — and the upload had already been accepted, so
           the document was stored in a state where nobody, student or
           counsellor, could ever open it again. Control characters are taken
           out here, at the one place a filename enters the application,
           rather than at each of the five places one leaves it. */
        const clean = f => cleanFilename(f);
        if (file && file[1]) out.file = { field: name[1], filename: clean(file[1]), data: body };
        else out.fields[name[1]] = body.toString('utf8');
      }
    }
    start = next;
  }
  return out;
}

/* ------------------------------------------------------------------- routes */

function makeApi({ leadwatch, guard, turnstile, marketing, db, uploadDir, imageDir, catalogue, countries, universityRows, bakedIds, mail, notify, instagram, live, push, siteUrl, config, content, backup, traffic, golive, i18n, translator }) {
  /* Razorpay, or a stand-in that reports itself off. Off is a working state:
     the order is recorded and a counsellor collects, which is how this site
     ran before there was a gateway at all. */
  const pay = PAY.makePay((config && config.razorpay) || {});
  /* Patch 195 (owner): "for India it's Razorpay and anywhere else in the world
     it's Stripe." Stripe is the German company's (Glovels UG) gateway; off
     until STRIPE_SECRET_KEY is set, and then buyers abroad pay via Razorpay. */
  const stripe = STRIPE.makeStripe((config && config.stripe) || {});

  /*
   * Paying in your own currency (patches 185, 186).
   *
   * Prices are set in rupees and the rupee figure stays the order's truth. A
   * buyer abroad is charged the same price in their own currency — about 50
   * of them, the ones Razorpay accepts across South and South-East Asia, the
   * Middle East, Africa and South America — at the day's market rate plus a
   * 2% cushion, rounded UP (server/fx.js). Razorpay settles in rupees. The
   * browser only ever names a currency; every amount is worked out here.
   */
  FX.start(db);
  /* Patch 187: the visitor's country from their IP (server/geo.js), to offer
     their own currency. Started once, here, beside the rates. */
  GEO.start(path.dirname(uploadDir));
  /** The currency to suggest to this visitor: their country's, if it can be
   *  charged; US dollars for anywhere else abroad; rupees in India or when the
   *  country is not known (the page then asks the browser's clock). */
  const geoFor = req => {
    const g = GEO.forRequest(req, clientIp(req));
    const offered = payCurrenciesLazy();
    const currency = !g.country ? '' : offered.includes(g.currency) ? g.currency : 'USD';
    return { country: g.country, currency, source: g.source };
  };
  const payFx = () => FX.rates();
  const payCurrencies = () => FX.currencies();
  function payCurrenciesLazy() { return FX.currencies(); }
  const inCurrency = (inrPaise, currency) => FX.convert(inrPaise, currency);
  /** One gateway order for `inrPaise` of ours, in the buyer's currency, and a
   *  record of exactly what it asked for — the webhook checks against that. */
  async function gatewayOrderFor({ reference, partN, inrPaise, currency, receipt, notes }) {
    const c = inCurrency(inrPaise, currency);
    const made = await pay.createOrder({
      amountMinor: c.amountMinor, currency: c.currency, receipt,
      notes: Object.assign({}, notes || {}, c.currency === 'INR' ? {} : {
        inr: String(Math.round(inrPaise) / 100), rate: String(c.rate),
      }),
    });
    try {
      db.putGatewayOrder({ gatewayOrderId: made.id, reference, partN: partN == null ? null : partN,
        currency: c.currency, amountMinor: c.amountMinor, inrPaise: Math.round(inrPaise) });
    } catch (e) { /* the order row still carries the id; the old checks apply */ }
    db.setOrderGateway(reference, made.id);
    return { orderId: made.id, keyId: pay.keyId, amountPaise: Math.round(inrPaise),
      amountMinor: c.amountMinor, currency: c.currency };
  }
  /*
   * Patch 195: which gateway takes this buyer. India — a rupee price, or a
   * connection from India whatever the currency — is Razorpay (Glovels
   * Consultants Private Limited). Anywhere else, paying in their own currency,
   * is Stripe (Glovels UG) when Stripe is switched on. Exactly the test that
   * makes a sale an export (no GST), so a Stripe sale is always an export.
   */
  const viaStripeFor = (currency, req) => {
    if (!stripe.enabled) return false;
    const c = String(currency || '').toUpperCase();
    return !!c && c !== 'INR' && FX.currencies().includes(c) && geoFor(req).country !== 'IN';
  };
  /** Where Stripe sends the buyer back: our own route, which asks Stripe. */
  const baseFor = req => String(siteUrl || ('http://' + String((req && req.headers && req.headers.host) || 'localhost:8080'))).replace(/\/+$/, '');
  const safeBack = p => (/^\/[A-Za-z0-9\-_/.]*$/.test(String(p || '')) && !/^\/\//.test(String(p)) ? String(p) : '/');
  /** One Stripe Checkout Session for `inrPaise` of ours, in the buyer's
   *  currency, recorded (currency + Stripe's own minor units) so the return
   *  and the webhook check against exactly what was asked for. */
  async function stripeOrderFor({ req, reference, partN, inrPaise, currency, email, description, back }) {
    const c = FX.convert(inrPaise, currency);
    if (c.currency === 'INR') throw new Error('Stripe is for buyers abroad; ' + currency + ' is not offered.');
    const minor = STRIPE.minorFor(c.currency, c.units);
    const base = baseFor(req);
    const ref = encodeURIComponent(reference);
    const made = await stripe.createSession({
      amountMinor: minor, currency: c.currency, reference, partN, email, description,
      successUrl: base + '/api/stripe/return?ref=' + ref + '&session_id={CHECKOUT_SESSION_ID}',
      cancelUrl: base + '/api/stripe/return?ref=' + ref + '&cancel=1&back=' + encodeURIComponent(safeBack(back)),
    });
    db.putGatewayOrder({ gatewayOrderId: made.id, reference, partN: partN == null ? null : partN,
      currency: c.currency, amountMinor: minor, inrPaise: Math.round(inrPaise) });
    db.setOrderGateway(reference, made.id);
    return { url: made.url, sessionId: made.id, currency: c.currency, amountMinor: minor,
      units: minor / Math.pow(10, STRIPE.exponentFor(c.currency)), amountPaise: Math.round(inrPaise),
      seller: stripe.seller };
  }
  /**
   * A Checkout Session Stripe itself reported (by the API or the signed
   * webhook). Settles the order — or its part — only when it was paid, in the
   * currency and for the exact amount we asked for. Safe to call twice: the
   * return and the webhook both arrive for the same payment.
   */
  function settleStripe(session) {
    const id = String((session && session.id) || '');
    let rec = null;
    try { rec = id ? db.gatewayOrder(id) : null; } catch (e) { rec = null; }
    if (!rec) return { state: 'unknown' };
    const order = db.orderByReference(rec.reference);
    if (!order) return { state: 'unknown' };
    const meta = session.metadata || {};
    if (meta.reference && meta.reference !== rec.reference) {
      db.log('system', 'Stripe session refused', rec.reference + ' — session belongs to ' + meta.reference);
      return { state: 'refused', order };
    }
    if (session.payment_status !== 'paid') return { state: session.status === 'expired' ? 'expired' : 'pending', order };
    const cur = String(session.currency || '').toUpperCase();
    const amount = Number(session.amount_total);
    if (cur !== String(rec.currency) || amount !== Number(rec.amount_minor)) {
      db.log('system', 'Stripe amount mismatch', order.reference + ': Stripe says ' + cur + ' ' + amount
        + ', we asked for ' + rec.currency + ' ' + rec.amount_minor);
      return { state: 'refused', order };
    }
    const plan = planOf(order);
    const partN = rec.part_n != null && plan ? Number(rec.part_n) : null;
    const already = partN != null
      ? (plan.find(p => Number(p.n) === partN) || {}).status === 'paid'
      : order.status === 'paid';
    if (already) return { state: 'paid', order };
    const done = recordPayment(order, String(session.payment_intent || id), partN, 'Stripe');
    db.log('system', 'Payment captured (Stripe)', order.reference + ' — ' + inrOf(Number(rec.inr_paise))
      + ' (charged ' + cur + ' ' + (amount / Math.pow(10, STRIPE.exponentFor(cur))) + ', ' + stripe.seller + ')'
      + (done.outstanding ? ' (' + inrOf(done.outstanding) + ' still to come)' : ''));
    return { state: 'paid', order };
  }

  /* Prices are read per request, never captured. A package edited at 11:02 is
     charged at the new price at 11:03, without a restart. */
  const PACKAGES = () => (content ? content.priceList() : FALLBACK_PACKAGES);
  const CFG = config || { secureCookies: false, maxLoginAttempts: 1e9, loginWindowMs: 60000 };
  fs.mkdirSync(uploadDir, { recursive: true });
  /* Pictures for the blog. Public, unlike uploads/, and its own directory
     for exactly that reason. */
  const IMG_DIR = imageDir || path.join(path.dirname(uploadDir), 'images');
  fs.mkdirSync(IMG_DIR, { recursive: true });

  /* The catalogue is editable now, so it cannot be captured once at start-up.
     Both are read fresh — a programme a counsellor adds is valid on the very
     next request, not after a restart. */
  const cat = () => (typeof catalogue === 'function' ? catalogue() : (catalogue || []));
  const countryMap = () => (typeof countries === 'function' ? countries() : (countries || {}));
  /* One university by its page address — the server's lookup (one indexed
     query) when it lends one, a grouping of the catalogue otherwise (tests
     hand in a plain array). */
  const uniOf = slug => (typeof universityRows === 'function' ? universityRows(slug) : (UNIS.find(cat(), slug) || null));
  /* The rows the matcher works from: the student's destinations, from the
     database — not the whole catalogue, which at its planned size is not a
     thing to hold in memory per request. No destination chosen: the rows on
     the site. */
  /* Patch 316: the second reader (server/heavy.js). Work that reads the
     whole catalogue — a tag search with no word typed, the fit test — is
     handed to it, so the thread that answers visitors is never the one
     doing it. `heavyOk()` is whether it can be used; when it cannot and the
     catalogue is big, the screen is told "busy" (heavyBusy) rather than the
     work being done here, which is what took the site down on 26 Nov. */
  const HEAVY = HEAVYLIB.open({ file: db.dbFile || '', aliases: (() => { try { return uniAliasGroups(); } catch (e) { return []; } })(),
    log: line => { try { console.log(line); } catch (e) { /* no console */ } } });
  const HEAVY_SMALL = 8000;   // rows under which the old way is quick enough to be safe
  const catVer = () => (typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0);
  const catalogueIsBig = () => { try { return (typeof db.countProgrammes === 'function' ? Number(db.countProgrammes()) || 0 : cat().length) > HEAVY_SMALL; } catch (e) { return false; } };
  const heavyBusy = res => json(res, 503, { error: 'The server is busy working this out for someone else \u2014 please try again in a minute.', busy: true }, { 'Retry-After': '30' });
  /* Run `job` on the second reader; `inline` is the same work done here.
     Answers { value } or { busy: true }. */
  const heavyDo = async (key, job, inline) => {
    if (HEAVY.possible) {
      try { return { value: await HEAVY.cached([catVer(), key, job], 120000, () => HEAVY.run(job)) }; }
      catch (e) {
        try { console.log('heavy  ' + job.type + ' could not be handed over: ' + ((e && e.message) || e)); } catch (e2) { /* */ }
        if (catalogueIsBig()) return { busy: true };
      }
    } else if (String(process.env.HEAVY || '').toLowerCase() === 'off' && catalogueIsBig()) return { busy: true };
    return { value: inline() };
  };
  /* The tag index is read once the site is up, so the first counsellor to
     choose a tag does not wait for it. */
  if (HEAVY.possible) { const t = setTimeout(() => { if (catalogueIsBig()) HEAVY.run({ type: 'warm', v: catVer() }, 180000).catch(() => {}); }, 20000); if (t.unref) t.unref(); }

  const rowsFor = profile => {
    const cs = (profile && profile.countries && profile.countries.length) ? profile.countries : null;
    if (typeof db.rowsForCountries !== 'function') return cat();
    /* Patch 179: only the levels this profile can be matched at (its own and
       the neighbours it may bend to) come out of the database. */
    const levels = MATCHES.levelsFor ? MATCHES.levelsFor(profile) : null;
    if (!cs) return (levels ? db.rowsForCountries([], { levels, onSite: true }) : db.rowsOnSite()).map(UNIS.fromRow);
    return db.rowsForCountries(cs, { levels }).map(UNIS.fromRow);
  };
  /* One programme by id — any live one, including the search-only rows that
     never reach the finder (a student shortlists from a university page). */
  const lookup = id => {
    if (typeof db.programme === 'function' && typeof UNIS.fromRow === 'function') {
      const r = db.programme(String(id));
      return r && r.active ? UNIS.fromRow(r) : null;
    }
    return cat().find(p => p.id === String(id)) || null;
  };

  /* How a programme is named to a student, in one place.
   *
   * Every message about a shortlist said the university and nothing else, so a
   * student with three courses at TU Berlin got three messages that read the
   * same. The course is the thing; the university is where it is. A catalogue
   * row calls the course `program` and a shortlist row calls it `program` too,
   * so this reads both. */
  /* A file the student may READ but may not write or remove: the screenshot
     proving we filed their application, and the letter the university sent
     back. Both are the office's record of its own work, so a student clearing
     one out — as they can any of their own uploads, and should be able to —
     would be deleting our evidence rather than their own document. */
  /* WHAT A STUDENT MAY TAKE BACK OFF THEIR OWN FILE.
   *
   * Everything they put there, and nothing anybody else did.
   *
   * "Disable in student view whichever the counsellor will attach."
   *
   * They can still OPEN all of it — that is the whole point of putting it on
   * their file — and the counsellor's own screen can remove any of it. What
   * they cannot do is delete a submission confirmation, a decision letter, an
   * SOP we wrote, or a marksheet their agency filed for them.
   *
   * ASKED OF THE ROW, not of the key. This started as a test on the `app:`
   * prefix, which was right for those two slots and silently wrong for every
   * other thing a counsellor uploads — and the set of things a counsellor can
   * upload is now every slot there is. A prefix cannot answer "who put this
   * here"; the row can, so the row is asked.
   */
  /* Patch 177 (item 5): a file the student's AGENCY filed is not theirs either. */
  const notTheirs = rec => ['staff', 'partner'].includes(String((rec || {}).uploaded_by || 'student'));
  const refuseAppFile = res => json(res, 403, {
    error: 'That one was put on your file by your counsellor, so it stays there '
         + '— it is the office’s record, not an upload of yours. Message your '
         + 'counsellor if it looks wrong.',
  });

  const progSaid = p => {
    const uni = (p && (p.university || p.id)) || 'that programme';
    const course = p && String(p.program || '').trim();
    return course ? course + ' at ' + uni : String(uni);
  };

  /* Secure is added in production only. Setting it on plain HTTP means the
     browser silently drops the cookie and sign-in appears to do nothing. */
  const sessionCookie = (token, days) =>
    'glovels_session=' + token + '; Path=/; HttpOnly; SameSite=Lax'
    + (CFG.secureCookies ? '; Secure' : '')
    + '; Max-Age=' + Math.round(days * 86400);

  const me = req => {
    const s = db.sessionStudent(cookies(req).glovels_session);
    /* patch 265: the language a student reads the site in, remembered on
       the account so their emails come in it. Written only when it changes. */
    if (s && s.role === 'student' && i18n) {
      const l = String(cookies(req).glv_lang || '');
      if (l && i18n.CODES.includes(l) && l !== String(s.lang || '')) { try { db.setStudentLang(s.id, l); s.lang = l; } catch (e) { /* next time */ } }
    }
    return s;
  };

  /* `perms` travels with the user everywhere, including to a student, where it
     is always empty. One shape for one thing beats two, and the sign-in
     redirect needs it before it knows what kind of account it has. */
  const publicStudent = s => ({
    id: s.id, name: s.name, email: s.email, phone: s.phone, role: s.role,
    perms: db.permsOf(s),
    /* patch 265: the language the student reads the site in ('' = English). */
    lang: String(s.lang || ''),
  });

  /*
   * A file shared in the conversation.
   *
   * "He should be able to share documents in the chatbox and these should be
   * available for the counsellor in the documents folder of the student."
   *
   * So an attachment is not a copy of a file that lives in a chat thread — it
   * IS a document on the student's file, and the message is a pointer to it.
   * One upload, one place it lives, and it is on the Documents screen the
   * moment it is sent. A thread with the only copy of somebody's passport in
   * it is a thread nobody can find the passport in six weeks later.
   *
   * The message column holds the document's key. Everything a screen needs to
   * draw the attachment — its name, its size, whether it has been verified —
   * is resolved from the document itself, so renaming or replacing the
   * document does not leave the thread quoting a name that no longer exists.
   */
  const attachmentOf = (studentId, key) => {
    if (!key) return null;
    const d = db.docByKey(studentId, key);
    if (!d) return { key, name: key, missing: true };
    return {
      key: d.doc_key,
      name: d.filename,
      bytes: d.bytes,
      size: d.bytes > 1048576 ? (d.bytes / 1048576).toFixed(1) + ' MB'
                              : Math.max(1, Math.round(d.bytes / 1024)) + ' KB',
      status: d.status,
    };
  };

  /* How big a file is, in one place. It was written out three times. */
  const sizeSaid = b => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB'
                                     : Math.max(1, Math.round(b / 1024)) + ' KB');

  /*
   * WHO IT IS FROM, not merely which side it came from.
   *
   * `sender` says 'me' or 'them', and 'them' covered a counsellor typing a
   * sentence, the welcome template, a shortlist notice and a payment
   * confirmation alike — so on the student's screen a question from the person
   * handling their file looked exactly like an automatic notice, and read as
   * one. `author` carries the name from now on.
   *
   * Old rows have none and cannot honestly be given one: the person who typed
   * them was not recorded, and guessing from today's assignment would put a
   * name on a sentence somebody else wrote. They fall back to the office's own
   * name, which is true of every message the building sends.
   */
  const FROM_OFFICE = 'Glovels';
  const msgShape = studentId => m => ({
    who: m.sender, t: m.body, file: m.file, at: m.created_at,
    from: m.sender === 'me' ? '' : (String(m.author || '').trim() || FROM_OFFICE),
    attachment: attachmentOf(studentId, m.file),
  });
  /* 8 Oct: a notice written to a student's thread, pushed to their open
     Messages screen with the message ITSELF — the screen reads `msg.who` and
     an empty payload threw on it. */
  /* Round 178 (BUG-094): every caller of this has just written a NOTICE,
     which is not in the conversation — so what goes to their open screens is
     "the activity moved", never a chat message (it re-sent the last real one,
     which drew it twice). */
  const pingThread = studentId => {
    try { live.toStudent(studentId, 'activity', { studentId }); } catch (e) { /* the notice is on the file either way */ }
  };
  /* A SYSTEM NOTICE: on the Activity timeline (the student file, the
     dashboard's "What's happened"), not in the conversation, counted by no
     unread badge, and not written twice inside ten minutes. The emails and
     pushes the callers send beside it are theirs and unchanged. */
  const notice = (studentId, body, author, sender) => {
    try { return db.addNotice(studentId, body, author, sender); } catch (e) { return false; }
  };
  /* The timeline itself, newest first. */
  const activityOf = (studentId, max) => db.getNotices(studentId).slice(-(max || 300)).reverse().map(m => ({
    t: m.body, at: m.created_at, who: m.sender,
    from: m.sender === 'me' ? '' : (String(m.author || '').trim() || FROM_OFFICE),
  }));

  /*
   * Where an attachment is written, and what it is called on the file.
   *
   * The key is stamped with the time so two people sending `scan.pdf` on the
   * same file do not overwrite each other — which is what would happen if the
   * key were the filename, and it would happen silently.
   */
  function storeAttachment(studentId, file, who) {
    const dir = path.join(uploadDir, String(studentId));
    fs.mkdirSync(dir, { recursive: true });
    const ext = (path.extname(file.filename) || '').slice(0, 10).replace(/[^.a-z0-9]/gi, '');
    const key = 'shared-' + Date.now() + '-' + crypto.randomInt(100, 999);
    const stored = key + ext;
    fs.writeFileSync(path.join(dir, stored), file.data);
    db.addDocument(studentId, key, file.filename, stored, file.data.length,
      who === 'them' ? 'staff' : 'student');
    /* A file the counsellor sent is not waiting for the counsellor to check
       it. A file the student sent is. */
    if (who === 'them') db.setDocStatus(studentId, key, 'ok');
    return key;
  }

  /* Ten megabytes, in ONE place.
   *
   * A passport scan is under one; a phone photo of a degree certificate is
   * three. Anything above this is a video somebody attached by accident.
   *
   * The number was written into the check here and, separately, into the
   * sentence the student reads, and separately again into the upload screen —
   * where it said 20. So a 15 MB scan passed the friendly check, uploaded in
   * full, and was refused. One constant, one sentence built from it, and the
   * screen reads the same constant. */
  const MAX_UPLOAD_MB = 10;
  const tooBig = bytes =>
    'That file is ' + (bytes / 1048576).toFixed(1) + ' MB, and ' + MAX_UPLOAD_MB
    + ' MB is the limit. Photograph the pages rather than scanning them at full '
    + 'size, or save it as a PDF.';

  /* And the TYPE, in the same one place, for the same reason.
   *
   * The upload card advertised "PDF, JPG, PNG or Word" and the file picker
   * carried an accept list — and both of those are a hint to the person
   * choosing. `accept` is a filter on a dialog, not a rule: every browser lets
   * somebody switch it to All Files, and nothing that arrives here had been
   * looked at. A plain .txt and an .html went into the Class 12 and CV slots
   * and sat there as though they were documents.
   *
   * Two halves, and one without the other is not a check:
   *
   *   THE NAME must end in something we accept. That refuses the .txt and the
   *   .html — files whose extension says plainly what they are.
   *
   *   THE BYTES must agree with the name. Renaming that .html to .pdf defeats
   *   an extension check on its own, and every real file of these kinds starts
   *   with a signature that cannot be typed by accident.
   *
   * HEIC is on the list and says so on the screen. The card tells a student to
   * photograph the pages when a scan is too big, and an iPhone photographing
   * pages produces HEIC — telling somebody to take a photo and then refusing
   * the format their phone takes photos in is the same self-contradiction this
   * is fixing, one step along. */
  /* Round 175: the kinds, the per-slot rule and the per-file judgement live
     in server/filecheck.js, so the sweep that marks old files reads the same
     rules as the upload and Accept routes. */
  const FILE_KINDS = FILECHECK.FILE_KINDS;
  const FILE_LIST = FILECHECK.FILE_LIST;

  /* CNS-07 (4): WHAT EACH SLOT TAKES. Every slot takes a PDF or a photo
     (JPG, PNG, HEIC); Word only where the document is something WRITTEN — the
     SOP, the letters, the CV, a work letter, a sponsor's letter, the visa
     form and cover letter, "other". A passport, a marksheet or a certificate
     is a scan of a paper document, and a .docx in the Passport slot is not
     one. Kinds outside the list (.txt, .html) are already refused by
     wrongType(). */
  const WORD_SLOTS = FILECHECK.WORD_SLOTS;
  const slotRefuses = FILECHECK.slotRefuses;

  /** null when the file is one we take, or the sentence saying why not. */
  function wrongType(name, buf) {
    const ext = String(name || '').toLowerCase().split('.').pop();
    const kind = FILE_KINDS.find(k => k.ext.includes(ext));
    if (!kind) {
      return 'Glovels takes ' + FILE_LIST + '. "' + String(name || 'That file').slice(0, 60)
        + '" is not one of those — open it, and save or export it as a PDF.';
    }
    if (!kind.sig(buf)) {
      return '"' + String(name).slice(0, 60) + '" is named as a ' + kind.what
        + ' but is not one inside. Save it again from whatever opens it, and send that.';
    }
    return null;
  }

  /*
   * ONE STUDENT'S SHARE OF THE DISK (go-live spam test, 3 Nov).
   *
   * The site runs on one 1 GB disk, and the database is on it. A free account
   * uploading ten-megabyte "scans" in a loop put 400 MB there in ten seconds;
   * at the gigabyte the database stops writing and the site stops for
   * everybody. So one student's file is capped: `MAX_STUDENT_MB` on disk and
   * `MAX_STUDENT_FILES` files in all (eight semesters of marksheets, every
   * test score, a visa file and a dozen shared files fit several times over),
   * and `UPLOADS_HOUR` uploads an hour. Staff uploads are not counted against
   * the student — the office is not the attacker — but they do count towards
   * what the student may still add.
   *
   * Returns the sentence refusing the file, or '' when it may be stored.
   */
  const MAX_STUDENT_MB = Number(process.env.MAX_STUDENT_MB) > 0 ? Number(process.env.MAX_STUDENT_MB) : 150;
  const MAX_STUDENT_FILES = Number(process.env.MAX_STUDENT_FILES) > 0 ? Number(process.env.MAX_STUDENT_FILES) : 150;
  const UPLOADS_HOUR = Number(process.env.UPLOADS_HOUR) > 0 ? Number(process.env.UPLOADS_HOUR) : 60;
  function storageRefuses(studentId, bytes) {
    const u = db.docUsage ? db.docUsage(studentId) : { files: 0, bytes: 0 };
    if (u.files >= MAX_STUDENT_FILES) {
      return 'This file already holds ' + u.files + ' documents, which is the most it can. Remove the ones that are no longer needed, or ask your counsellor.';
    }
    if (u.bytes + Number(bytes || 0) > MAX_STUDENT_MB * 1048576) {
      return 'Your documents take ' + (u.bytes / 1048576).toFixed(0) + ' MB, and ' + MAX_STUDENT_MB + ' MB is the most one file holds. Remove a file that is no longer needed, or send this one smaller.';
    }
    if (floodedBy('s' + studentId, 'upload', UPLOADS_HOUR, 60 * 60 * 1000)) {
      return 'That is a lot of uploads in one hour — ' + UPLOADS_HOUR + ' is the most. Try again a little later.';
    }
    return '';
  }

  /** The multipart body, or null with the reason already sent. */
  async function oneFile(req, res) {
    const ct = req.headers['content-type'] || '';
    const bm = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
    if (!bm) { json(res, 400, { error: 'Expected a file upload' }); return null; }
    const parsed = parseMultipart(await readBody(req), (bm[1] || bm[2]).trim());
    if (!parsed.file || !parsed.file.data || !parsed.file.data.length) {
      json(res, 400, { error: 'No file arrived. Try again, or send it as an email.' });
      return null;
    }
    if (parsed.file.data.length > MAX_UPLOAD_MB * 1024 * 1024) {
      json(res, 413, { error: tooBig(parsed.file.data.length) });
      return null;
    }
    const bad = wrongType(parsed.file.filename, parsed.file.data);
    if (bad) { json(res, 415, { error: bad }); return null; }
    return parsed;
  }

  /* The whole of a student's portal in one response. The portal screens each
     need a slice of it and there is no benefit in six round trips on load. */
  /*
   * 8 Oct (F4): WHICH ORDER IS "THE PACKAGE".
   *
   * Every list took orders[0] — the newest — so a ₹0 insurance add-on bought
   * last became the student's package over the ₹49,999 they had actually
   * paid for. The main order is the one that was taken on (paid, owing or
   * part-paid) and carries a package, the one that unlocks universities
   * first; failing that the highest-value order. Everything else bought is an
   * add-on, listed by name.
   */
  function packageOf(orders) {
    const rows = orders || [];
    const earned = rows.filter(o => MONEY.EARNED.has(o.status));
    const pool = earned.length ? earned
      : rows.filter(o => o.status !== 'failed' && o.status !== 'refunded');
    const main = pool.slice().sort((a, b) =>
      (!!b.package_id - !!a.package_id)
      || (((b.public_unis || 0) > 0) - ((a.public_unis || 0) > 0))
      || ((b.gross_paise || 0) - (a.gross_paise || 0))
      || (Number(b.id || 0) - Number(a.id || 0)))[0] || null;
    const addOns = pool.filter(o => o !== main).map(o => o.package || '').filter(Boolean);
    return {
      package: main ? (main.package || '') : '',
      packageId: main ? (main.package_id || '') : '',
      reference: main ? main.reference : '',
      grossPaise: main ? (main.gross_paise || 0) : 0,
      status: main ? main.status : '',
      addOns, addOnCount: addOns.length,
      orders: rows.length,
    };
  }

  /* Patch 172 (N17-02): the counsellor's Documents list — one row per FILE,
     oldest first, carrying the document it belongs to. */
  function staffDocRows(id) {
    const all = db.getDocuments(id);
    /* Round 175: a file's own state (filecheck.stateOf) — a file that fails
       today's checks is 'bad' whatever the slot's status says.
       Patch 177 (item 4): `status` is THIS row's own state (wait / rescan /
       ok / replaced / bad); `slot` is the document's derived status, the
       same one the checklist and the counters read. */
    const slots = {};
    all.forEach(d => { const k = String(d.doc_key); (slots[k] || (slots[k] = [])).push(d); });
    const curOf = {};
    Object.keys(slots).forEach(k => { curOf[k] = currentFileIds(k, slots[k]); });
    return all.map(d => {
      const st = FILECHECK.stateOf(d.doc_key, d, false);
      return {
        /* Round 178 (BUG-093): this file is the current one (else an earlier version). */
        current: curOf[String(d.doc_key)].has(Number(d.id)),
        id: d.id, key: d.doc_key, name: DOCSLOTS.nameOf(d.doc_key),
        file: d.filename, status: st.state === 'bad' ? 'bad' : d.status, at: d.uploaded_at, bytes: d.bytes,
        by: String(d.uploaded_by || 'student'), verdict: String(d.verdict || ''),
        state: st.state, stateSaid: st.said, bad: st.why,
        slot: slotOf(slots[String(d.doc_key)]),
      };
    });
  }
  /* Patch 177 (item 5): WHO SENT THIS STUDENT. `partner_id` names the
     agency's owning account (set when the agency added them, kept through
     reassignment and closure); a converted lead carries its enquiry; the
     rest signed up themselves. `partner` is null when none. */
  function partnerOf(st) {
    const pid = Number((st || {}).partner_id || 0);
    if (!pid) return null;
    const owner = db.studentById(pid);
    return { id: pid, agency: owner ? owner.name : 'a closed agency', closed: !owner || String(owner.status || 'active') !== 'active' };
  }
  function studentSourceOf(st) {
    if (Number((st || {}).partner_id || 0)) return 'partner';
    try { if (db.convertedLeadOf(st.id)) return 'lead'; } catch (e) { /* no enquiries table on this store */ }
    return 'direct';
  }
  /* Patch 177 (item 4): a slot's derived status, with a file that fails
     today's cheap checks (type, slot, size) read as 'bad' even before the
     sweep has marked it. The one way any screen or counter in this file
     reads a document's status. */
  const slotOf = files => db.slotStatus((files || []).map(f => FILECHECK.fails(f.doc_key, f) ? { status: 'bad' } : f));
  /* Slots that hold a SET of documents rather than copies of one: accepting
     a file in these does not mark the other accepted files 'replaced'. */
  const SET_SLOTS = new Set(['english', 'other']);
  /* Round 178 (BUG-093): WHICH FILES IN A SLOT ARE CURRENT — the rest are
     earlier versions, shown collapsed under "Earlier versions (N)".
     One document: the accepted copy (and anything uploaded after it that is
     still waiting to be looked at), else the newest file. A set (English
     tests, other documents): every accepted or waiting file, else the newest.
     Returns the ids as a Set of numbers. */
  function currentFileIds(key, rows) {
    const list = (rows || []).slice().sort((a, b) => Number(a.id) - Number(b.id));
    const st = d => FILECHECK.stateOf(d.doc_key || key, d, false).state;
    let cur;
    if (SET_SLOTS.has(String(key))) {
      cur = list.filter(d => st(d) === 'ok' || st(d) === 'wait');
    } else {
      const ok = list.filter(d => st(d) === 'ok');
      const last = ok[ok.length - 1];
      cur = last ? [last].concat(list.filter(d => Number(d.id) > Number(last.id) && st(d) === 'wait')) : [];
    }
    if (!cur.length && list.length) cur = [list[list.length - 1]];
    return new Set(cur.map(d => Number(d.id)));
  }
  /* The documents on a record counted ONCE each, however many files a slot
     holds: `total` slots, `ok` slots with a verified copy, `wait` slots with
     a file still to be looked at (a new file beside a verified copy counts —
     it is what "to review" means). Every "N docs verified" reads this. */
  function docCounts(rows) {
    const by = {};
    (rows || []).forEach(d => { const k = String(d.doc_key); (by[k] || (by[k] = [])).push(d); });
    const slots = Object.values(by);
    return {
      total: slots.length,
      ok: slots.filter(files => slotOf(files) === 'ok').length,
      wait: slots.filter(files => files.some(f => String(f.status || 'wait') === 'wait' && !FILECHECK.fails(f.doc_key, f))).length,
      rescan: slots.filter(files => slotOf(files) === 'rescan').length,
    };
  }

  /* Round 178 (BUG-092): AN APPLICATION'S HISTORY, per programme, oldest
     first, each event with the sentence the screens print. `office` adds the
     office-only notes; every other caller (the student, the agency) gets the
     stage, outcome, note, added and removed events and nothing else. */
  const PUBLIC_EVENTS = new Set(['created', 'stage', 'outcome', 'note', 'removed']);
  const stageName = v => ((APPS.STAGES[Number(v) || 0] || {}).n || String(v));
  const outcomeName = v => APPS.outcomeOf(v).n;
  function eventSaid(e) {
    switch (e.kind) {
      case 'created': return 'Added to the list';
      case 'removed': return 'Taken off the list';
      case 'stage': return stageName(e.from_val) + ' → ' + stageName(e.to_val);
      case 'outcome': return outcomeName(e.from_val) + ' → ' + outcomeName(e.to_val);
      case 'note': return e.to_val === 'cleared' ? 'Note cleared' : 'Note: ' + e.text;
      case 'internal_note': return e.to_val === 'cleared' ? 'Office note cleared' : 'Office note: ' + e.text;
      default: return String(e.kind);
    }
  }
  function historyOf(studentId, office) {
    const out = {};
    let rows = [];
    try { rows = db.appEvents(studentId); } catch (e) { rows = []; }
    rows.forEach(e => {
      if (!office && !PUBLIC_EVENTS.has(String(e.kind))) return;
      (out[e.prog_id] || (out[e.prog_id] = [])).push({
        at: e.at, who: e.who, role: e.who_role, kind: e.kind,
        from: e.from_val, to: e.to_val, text: e.text, said: eventSaid(e),
      });
    });
    return out;
  }
  /* When it first reached "Submitted" in its current life on the list: the
     stage event that took it there, else the submission confirmation's
     upload date, else '' (an application filed before history was kept and
     with no confirmation on file has no honest date). */
  const SENT_AT = APPS.STAGES.findIndex(x => x.k === 'sent');
  function submittedAt(events, stage, proof) {
    if (Number(stage || 0) < SENT_AT) return '';
    const list = events || [];
    let start = 0;
    list.forEach((e, i) => { if (e.kind === 'created') start = i; });
    const hit = list.slice(start).find(e => e.kind === 'stage' && Number(e.to) >= SENT_AT && Number(e.from) < SENT_AT);
    if (hit) return hit.at;
    return (proof && proof.at) || '';
  }

  function chargedOf(head) {
    try {
      const g = head.gateway_order_id && db.gatewayOrder ? db.gatewayOrder(head.gateway_order_id) : null;
      if (g && g.currency && g.currency !== 'INR') return { currency: g.currency, amountMinor: Number(g.amount_minor), exponent: FX.exponent(g.currency) };
      /* Patch 237: no gateway yet — the currency recorded when it was ordered. */
      return head.currency && head.currency !== 'INR' && head.local_minor ? { currency: head.currency, amountMinor: Number(head.local_minor), exponent: FX.exponent(head.currency) } : null;
    } catch (e) { return null; }
  }
  function stateFor(s) {
    const orders = db.ordersFor(s.id);
    /* A SLOT HOLDS A SET, and still answers as one thing.
     *
     * `file`, `size` and `status` are the newest file and the slot's status,
     * exactly as before, because a dozen readers across five screens depend on
     * that shape — the readiness ring, the counsellor's download link, the
     * agency's cards, the visa checklist. `files` is new and carries the whole
     * set, oldest first, for the screens that show it.
     *
     * Adding rather than replacing is what makes this safe to ship in one
     * patch: nothing that reads a slot as one document had to change. */
    const docs = {};
    const allDocs = db.getDocuments(s.id);
    /* Patch 177 (item 4): each row's status is its own; the slot's is
       derived from the set (slotOf) once the rows are gathered. */
    const rowsOf = {};
    allDocs.forEach(d => { const k = String(d.doc_key); (rowsOf[k] || (rowsOf[k] = [])).push(d); });
    const curOf = {};
    Object.keys(rowsOf).forEach(k => { curOf[k] = currentFileIds(k, rowsOf[k]); });
    allDocs.forEach(d => {
      const fst = FILECHECK.stateOf(d.doc_key, d, false);
      const one = {
        /* Round 178 (BUG-093): the current file, or an earlier version. */
        current: curOf[String(d.doc_key)].has(Number(d.id)),
        id: d.id,
        file: d.filename,
        bytes: d.bytes,
        size: sizeSaid(d.bytes),
        at: d.uploaded_at,
        status: fst.state === 'bad' ? 'bad' : String(d.status || 'wait'),
        /* Round 175: this file's own state — 'bad' (fails today's type or
           size checks: not accepted, can be removed), 'ok' (verified copy),
           'rescan' (scan asked) or 'wait'. Never read off the slot. */
        state: fst.state, stateSaid: fst.said,
        /* 'student' or 'staff'. The card hides its own Remove on a file the
           office put there — and the route refuses it too, because a control
           absent from a page is not the same as a rule. */
        by: String(d.uploaded_by || 'student'),
        /* Patch 172 (N17-02): the counsellor's word on THIS file — 'ok' is
           the verified copy, which the student cannot remove. */
        verdict: String(d.verdict || ''),
      };
      const slot = docs[d.doc_key] || (docs[d.doc_key] = { files: [] });
      slot.files.push(one);
      /* Newest wins for the single-file view; the status is the SLOT's,
         derived from every file in it (patch 177). */
      slot.id = one.id;
      slot.file = one.file;
      slot.size = one.size;
      slot.status = slotOf(rowsOf[String(d.doc_key)]);
    });
    /* THE FILES THAT BELONG TO AN APPLICATION, in their own basket.
     *
     * Not folded into `docs` above, and `getDocuments` deliberately leaves
     * them out — see the note on it in store.js. `docs` is the CHECKLIST, and
     * six counters read it as "how far through their documents is this
     * student". A submission screenshot is not one of the fourteen things they
     * were asked for, and counting it would move every one of those numbers
     * without a document arriving.
     *
     * Keyed `proof` / `decision` under the programme id, so the application
     * card can draw its own two slots without parsing keys. */
    const appFiles = {};
    db.getAppFiles(s.id).forEach(d => {
      const m = /^app:(.+):(proof|decision)$/.exec(d.doc_key);
      if (!m) return;
      const bag = appFiles[m[1]] || (appFiles[m[1]] = {});
      const slot = bag[m[2]] || (bag[m[2]] = { key: d.doc_key, files: [] });
      slot.files.push({ id: d.id, file: d.filename, bytes: d.bytes,
        size: sizeSaid(d.bytes), at: d.uploaded_at });
      slot.file = d.filename;
      slot.at = d.uploaded_at;
    });
    const apps = {};
    /* Patch 160 (D11): only the applications for programmes ON THE LIST.
       A record for a programme since taken off the shortlist stays in the
       database — nothing is deleted — but the counsellor's header said "23
       applications" over a list of 18, because this carried every row ever
       written and the student's own screen walks the shortlist. One rule for
       both screens, here. */
    const listed = new Set(db.getShortlist(s.id).map(r => String(r.prog_id)));
    /* Round 178 (BUG-092): the public history — never the office's notes. */
    const hist = historyOf(s.id, false);
    db.getApplications(s.id).forEach(a => {
      if (!listed.has(String(a.prog_id))) return;
      const proof = ((appFiles[a.prog_id] || {}).proof || {});
      apps[a.prog_id] = {
        history: hist[a.prog_id] || [],
        submittedAt: submittedAt(hist[a.prog_id], a.stage, (proof.files || [])[0]),
        stage: a.stage, outcome: a.outcome,
        /* The counsellor's sentence about this one application, and when it
           was written. Read-only to the student — the endpoint that sets it is
           behind caseworkOnly — but shown to them, because a note nobody reads
           is a note nobody writes. */
        note: String(a.note || ''), noteAt: String(a.note_at || ''),
        /* Round 177 (item 6): the version the counsellor's save carries back
           as `ifUpdatedAt`, so a second person's change is caught. */
        updatedAt: String(a.updated_at || ''),
      };
    });
    const c = s.counsellor_id ? db.studentById(s.counsellor_id) : null;
    return {
      user: publicStudent(s),
      counsellor: c ? { name: c.name, id: c.id } : null,
      unread: db.unreadForStudent(s.id),
      profile: db.getProfile(s.id),
      /* Patch 169 (STU-03): the facts on a shortlist row come from the LIVE
         catalogue record when there is one — the same record My Programs
         reads — not from the copy taken the day it was added. The dashboard
         said 1 Nov where My Programs said 15 Nov for one programme. A
         withdrawn programme has no live record and keeps its copy. */
      shortlist: db.getShortlist(s.id).map(r0 => { let L = null;
        try { L = lookup(r0.prog_id); } catch (e) { L = null; }
        const r = L ? Object.assign({}, r0, { program: L.program || r0.program,
          university: L.university || r0.university, city: L.city || r0.city,
          /* Round 178: an indicative (agent-portal) fee is not the student's to see. */
          country: L.country || r0.country, total_inr: L.feeIndicative ? 0 : L.totalInr, is_public: L.isPublic ? 1 : 0,
          fee_hidden: L.feeIndicative ? 1 : 0,
          url: L.url || r0.url, intakes: JSON.stringify(L.intakes || []), short_name: L.shortName || '' }) : r0;
        /* Round 178: a withdrawn programme keeps its copy — and the copy
           kept the indicative fee taken the day it was added. The stored
           programme row still says whether it was one. */
        if (!L) {
          let pr = null;
          try { pr = typeof db.programme === 'function' ? db.programme(String(r0.prog_id)) : null; } catch (e) { pr = null; }
          if (pr && pr.fee_indicative) return Object.assign({}, r0, { total_inr: 0, fee_hidden: 1 });
        }
        return r; }).map(r => ({
        id: r.prog_id, program: r.program, university: r.university, city: r.city,
        country: r.country, totalInr: r.total_inr, isPublic: !!r.is_public, url: r.url,
        /* Round 178: `feeIndicative` too — the screens say "Fee on request"
           and print no public/private label (its status is not known). */
        ...(r.fee_hidden ? { feeHidden: true, feeIndicative: true } : {}),
        shortName: r.short_name || '',
        fit: r.fit || null,
        /* 'office' or 'student'. Two lists on the screen, and the screen must
           not have to guess which is which. */
        addedBy: r.added_by === 'student' ? 'student'
          : r.added_by === 'matched' ? 'matched' : 'office',
        intakes: (() => { try { return JSON.parse(r.intakes); } catch (e) { return []; } })(),
        /* Patch 143: the office hid this programme after it went on the list.
           It stays — an application may be under way — but it is marked, so
           nobody applies to a course that is no longer offered without asking. */
        withdrawn: (() => {
          try { const pr = typeof db.programme === 'function' ? db.programme(String(r.prog_id)) : null;
            return !!(pr && !pr.active); } catch (e) { return false; }
        })(),
      })),
      apps,
      docs,
      appFiles,
      /* WHERE THEIR APPLICATION HAS GOT TO, as a list of steps.
       *
       * "Student can also see progress of the tasks." What they get is the
       * work and its target dates and nothing else: no counsellor's name, no
       * overdue flag, no note the office wrote to itself. A student who can
       * see that their counsellor is nine days late is a student making a
       * phone call about a thing the office already knows, and the internal
       * accounting of who is behind is not theirs to police.
       *
       * Brought up to date on read, so a step appears the moment the order
       * or the shortlist that creates it does. */
      progress: (() => {
        try { TASKS.syncTasks(db, s); } catch (e) { /* never block the dashboard */ }
        try {
          const p = TASKS.progressOf(db, s.id);
          if (!p) return null;
          /* Where they are, in one word, above the steps. The phase only —
             not how long they have been in it, and not whether anything is
             late, which are the office's business. */
          const ph = TASKS.phaseOf(db, s);
          if (ph) p.phase = { label: ph.label, index: ph.index, of: ph.of,
            done: ph.done, total: ph.total, finished: !!ph.finished };
          return p;
        } catch (e) { return null; }
      })(),
      /* Patch 169 (STU-02): the ONE progress model the dashboard draws —
         six stages decided by the applications first and the tasks second.
         See server/journey.js. */
      journey: (() => { try { return JOURNEY.of(db, s); } catch (e) { return null; } })(),
      /* Patch 169 (STU-09.2): the one readiness count — dashboard, Documents
         and the counsellor's tile all read this. */
      readiness: (() => { try { return JOURNEY.readiness(db, s.id); } catch (e) { return null; } })(),
      /* What was bought that the machine delivers, and whether it has been.
         The dashboard needs to say one of three things — it is on your
         shortlist, it is waiting on six questions, or you have not bought one
         — and it cannot work that out from a shortlist alone. */
      matched: (() => {
        const owed = matchEntitlement(s);
        if (!owed.count) return null;
        const got = db.getShortlist(s.id).filter(r => r.added_by === 'matched').length;
        const prof = db.getProfile(s.id);
        const usable = MATCHES.usable(prof);
        /* Owed five and delivered none, with a complete profile, is not the
           same screen as "waiting on six questions" — and it must not render
           as an empty shortlist with no explanation. */
        let held = 0;
        if (usable && got < owed.count) {
          try {
            const cat = rowsFor(prof);
            held = (owed.parts || [owed]).reduce((n, part) =>
              n + (MATCHES.plan(cat, prof, part.count, part.kind, countryMap()).cgpaHeld || 0), 0);
          } catch (e) { held = 0; }
        }
        return {
          owed: owed.count, kind: owed.kind, package: owed.package,
          delivered: got, needsProfile: !usable,
          /* How many universities their CGPA is keeping off the list. */
          cgpaHeld: held,
          /* Patch 153: how many picks are waiting on a counsellor's review
             because of a special condition. The count only — the names are
             what the review decides. */
          held: typeof db.getHeld === 'function' ? db.getHeld(s.id).length : 0,
        };
      })(),
      /* What is still missing from their own file, named. "Your profile is 62%
         complete" is a number; "we still need your Class 12 marksheet and your
         date of birth" is something somebody can act on in a minute. */
      todo: ALERTS.forStudent(db, s),
      saved: db.getSaved(s.id),
      drafts: draftsFor(s.id),
      msgs: db.getMessages(s.id).map(msgShape(s.id)),
      /* Round 178 (BUG-094): "What's happened" — the notices, newest first. */
      activity: activityOf(s.id, 60),
      /* The headline plan. Round 30 Sep (issue 8): the newest order was taken,
         so a ₹0 insurance add-on bought last became the student's "plan" over
         the ₹4,999 package. The package that unlocks universities, then the
         one that cost something, then the newest. */
      order: (() => {
        /* 8 Oct (F4): the same rule every staff list uses (packageOf). */
        const main = packageOf(orders);
        const head = main.reference ? orders.find(o => o.reference === main.reference) : null;
        return head ? {
          reference: head.reference, package: head.package,
          publicUnis: head.public_unis, grossPaise: head.gross_paise,
          /* Patch 215 (QA): the real state — an unpaid order is not "Paid
             1 Nov" — the tax it was sold under, and what the gateway charged
             (a euro buyer's receipt in euros, not today's conversion). */
          status: head.status, placedAt: head.created_at,
          paidAt: UNLOCKS.has(head.status) ? (head.paid_at || head.created_at) : '',
          taxMode: head.tax_mode || '',
          charged: chargedOf(head),
          addOns: main.addOns,
        } : null;
      })(),
      orders: orders.map(o => ({
        reference: o.reference, package: o.package, grossPaise: o.gross_paise,
        publicUnis: o.public_unis, status: o.status, paidAt: UNLOCKS.has(o.status) ? (o.paid_at || o.created_at) : '', placedAt: o.created_at,
        kind: o.kind || 'package',
        /* What was in it. An order placed before this column existed has none,
           and shows as it always did — the package name and the total. */
        items: (() => { try { return JSON.parse(o.items || '[]') || []; } catch (e) { return []; } })(),
        /* The schedule, for an order being paid in parts: what has been paid,
           what is next, and when. A student who agreed to pay in three parts
           and cannot see the other two on their own screen has been given a
           debt rather than a plan. */
        plan: (() => { try { return o.plan ? JSON.parse(o.plan) : null; } catch (e) { return null; } })(),
        paidPaise: o.paid_paise || 0,
        /* Patch 261: the currency it was charged in, on every order. */
        charged: chargedOf(o),
      })),
    };
  }

  /* ------------------------------------------------- what the machine delivers
   *
   * The ₹99 tier is only possible if nobody works on it. Ninety-nine rupees
   * inclusive is ₹84 after GST and about ₹82 after the gateway, so ten minutes
   * of a counsellor's time turns the sale into a loss. The shortlist has to be
   * picked and delivered by the machine, and this is where that happens.
   *
   * Run at three moments, all of them server-side, because a student should
   * never have to press a button to receive something they have paid for:
   *
   *   when the order is placed, if their profile is already filled in;
   *   when they save their profile, which is the usual order of events;
   *   and on demand, for the button on the dashboard that says "run it again".
   */

  const PACKAGE_ITEMS = () => {
    try { return (content ? (content.get('packages').items || []) : []); } catch (e) { return []; }
  };

  /**
   * The biggest automatic shortlist this student has bought.
   *
   * The biggest, not the latest: somebody who buys ₹999 and then ₹99 has not
   * asked for their ten universities to be taken away.
   */
  /* The two entry tiers began life as packages and moved to Services one patch
     later, at Vishal's instruction — the Packages section is headed "Public
     University Admission" and both of them deliver PRIVATE universities. An
     order placed in the day they existed as packages still has to be honoured,
     and it names an id that no longer exists. */
  const RETIRED = { 'pkg-first-three': 'first-three', 'pkg-shortlist-ten': 'shortlist-ten' };

  function matchEntitlement(student) {
    const pkgs = PACKAGE_ITEMS();
    const byPkg = new Map(pkgs.map(p => [p.id, p]));
    const svcs = SERVICES_OF();
    /* THE BIGGEST PROMISE OF EACH KIND, and both kinds. Before 143 only the
       single biggest promise counted, so buying Public University Unlock and
       then the ₹999 private shortlist took the three public universities away
       — they were a different kind, and the smaller number. A public promise
       and a private one are two deliverables. */
    const best = { public: null, private: null };

    const consider = (owed, label, reference) => {
      if (!owed.count) return;
      const k = owed.kind === 'public' ? 'public' : 'private';
      if (!best[k] || owed.count > best[k].count) {
        best[k] = { count: owed.count, kind: k, package: label, reference };
      }
    };

    db.ordersFor(student.id).forEach(o => {
      if (!UNLOCKS.has(o.status)) return;

      /* The package half. By id, and by name only for orders placed before the
         id was recorded. */
      const p = byPkg.get(o.package_id)
        || byPkg.get(RETIRED[o.package_id] || '')
        || pkgs.find(x => x.title && x.title === o.package)
        || null;
      if (p) consider(MATCHES.promise(p), p.title, o.reference);

      /* The services half — where ₹99 and ₹999 live now. An order can hold
         several, and each one is its own promise. */
      let items = [];
      try { items = JSON.parse(o.items || '[]') || []; } catch (e) { items = []; }
      items.forEach(it => {
        const id = String(it.id || '');
        const svc = svcs[id] || svcs[RETIRED[id] || ''] || null;
        if (!svc || !svc.matches) return;
        consider(MATCHES.promise({ unlocks: 0, matches: svc.matches }),
          svc.name || it.name || 'your matching service', o.reference);
      });
    });
    const parts = [best.public, best.private].filter(Boolean);
    /* The old single-promise shape, for every screen that reads it: the total
       count, the kind when there is only one, and the name of the bigger. */
    const top = parts.slice().sort((a, b) => b.count - a.count)[0];
    return {
      count: parts.reduce((n, x) => n + x.count, 0),
      kind: parts.length === 1 ? parts[0].kind : (parts.length ? 'any' : 'any'),
      package: parts.map(x => x.package).join(' + ') || '',
      reference: top ? top.reference : '',
      parts,
    };
  }

  /* Patch 168: what each bought package still owes, for the office bell
     (server/alerts.js). Null until the profile can be matched at all — an
     empty profile is "waiting on six questions", not a counsellor's task. */
  ALERTS.configure({ places: st => {
    const owed = matchEntitlement(st);
    if (!owed.count) return null;
    if (!MATCHES.usable(db.getProfile(st.id))) return null;
    const list = db.getShortlist(st.id), held = db.getHeld(st.id);
    return (owed.parts || [owed]).map(part => {
      const ofKind = r => { const p = db.programme(String(r.prog_id)); return !!p && (part.kind === 'public' ? !!p.is_public : !p.is_public); };
      const got = list.filter(r => r.added_by === 'matched' && ofKind(r)).length;
      const h = held.filter(ofKind).length;
      return { kind: part.kind, count: part.count, got, held: h, open: Math.max(0, part.count - got - h), package: part.package };
    });
  } });

  /* The matcher's rank for a row the office put on the list (round 165): its
     university's place in the strict ranking of its kind for this profile —
     the same one-per-university order the machine's own picks are numbered
     in — or, when the matcher would not pick it, after everything the
     machine delivers. `after` is how many the machine picked this time. */
  /* Patch 318: the same ordering with the matcher's lists made by the second
     reader (server/heavy.js) — reading the student's countries here was a
     second in which the site answered nobody, each time a counsellor added a
     university by hand. When the reader cannot take it on a big catalogue
     the row keeps the place it has: the order is cosmetic, the pause is not. */
  async function rankOfficeRowsOff(studentId, profile, dismissed, after) {
    const rows = db.getShortlist(studentId).filter(r => r.added_by === 'office');
    if (!rows.length) return;
    const kinds = [...new Set(rows.map(r => (r.is_public ? 'public' : 'private')))];
    const got = await heavyDo('rank', { type: 'rank', prof: profile, kinds, dismissed: (dismissed || []).map(String),
      countries: JSON.parse(JSON.stringify(countryMap() || {})), rows: FITCORE.rowsSpec(profile) }, () => null);
    if (got.busy) return;
    if (!got.value) return rankOfficeRows(studentId, profile, rowsFor(profile), dismissed, after);
    return rankOfficeRows(studentId, profile, null, dismissed, after, got.value);
  }
  function rankOfficeRows(studentId, profile, catalogue, dismissed, after, lists) {
    const rows = db.getShortlist(studentId).filter(r => r.added_by === 'office');
    if (!rows.length) return;
    const skip = new Set((dismissed || []).map(String));
    const cat = lists ? [] : (catalogue || []).filter(p => !skip.has(String(p.id)));
    const strict = lists ? Object.assign({}, lists) : {};
    const rankIn = (kind, row) => {
      if (!strict[kind]) {
        try { strict[kind] = MATCHES.pick(cat, profile, 10000, kind, [], countryMap()); } catch (e) { strict[kind] = []; }
      }
      const keys = MATCHES.uniKeys({ id: row.prog_id, university: row.university, city: row.city, isPublic: !!row.is_public });
      const i = strict[kind].findIndex(p => String(p.id) === String(row.prog_id) || MATCHES.uniKeys(p).some(k => keys.includes(k)));
      return i < 0 ? 0 : i + 1;
    };
    let tail = Number(after) || 0;
    rows.forEach(r => {
      const rk = rankIn(r.is_public ? 'public' : 'private', r);
      const want = rk || (++tail);
      if (Number(r.rank) !== want) db.setShortlistRank(studentId, r.prog_id, want);
    });
  }

  /**
   * Pick them, and put them on the shortlist.
   *
   * Safe to run as often as anybody likes: the same profile over the same
   * catalogue produces the same universities, and adding one that is already
   * there changes nothing. Which is why "it re-runs when you update your
   * profile" is a feature rather than a promise nobody can keep.
   */
  function deliverMatches(student, opts) {
    const owed = matchEntitlement(student);
    const out = {
      owed: owed.count, kind: owed.kind, package: owed.package,
      added: 0, delivered: 0, needsProfile: false,
    };
    if (!owed.count) return out;

    const profile = db.getProfile(student.id);
    if (!MATCHES.usable(profile)) {
      /* Not a failure. They have paid and they will be delivered the moment
         they say what they are looking for — which the dashboard asks them
         for, in six questions. */
      out.needsProfile = true;
      return out;
    }

    /* The destinations' entry rules travel with the catalogue now. Without
       them the matcher only ever saw a programme's OWN CGPA bar, which almost
       no row states — the rule lives on the country — so the paid shortlist
       ignored a requirement the free finder enforced. */
    const before = db.getShortlist(student.id);
    const have = new Set(before.map(r => String(r.prog_id)));
    const applied = new Set(db.getApplications(student.id)
      .filter(a => Number(a.stage || 0) > 0 || a.outcome).map(a => String(a.prog_id)));
    const dismissedRows = typeof db.dismissedRows === 'function' ? db.dismissedRows(student.id)
      : (typeof db.dismissedFor === 'function' ? db.dismissedFor(student.id) : []).map(id => ({ progId: id, was: 'matched' }));
    const dismissed = dismissedRows.map(d => d.progId);
    const catalogue = rowsFor(profile);
    /*
     * ROUND 165 — THE RULE, AS VISHAL STATED IT.
     *
     * Country, level, field and CGPA decide the SET; everything else only
     * ranks; the student sees the best N for the package. So a re-pick is
     * made FROM SCRATCH against the profile as it is now: the machine's
     * earlier picks are not preferred (the old +25 kept picks made for a
     * CGPA of 6.0 on the list after the student corrected it to 8.2). What
     * stays regardless: a pick an application has started on (progress is
     * a fact the matcher does not get to undo), a counsellor's row and the
     * student's own.
     *
     * And the package is a FLOOR, not a cap: the machine always delivers its
     * N, and a counsellor's add sits on top. The one exception is a swap —
     * the counsellor took one of the machine's picks off (dismissed, it
     * stays off) and put another on: that add fills the place the removed
     * pick left, so the student still sees N, not N + 1. Adds beyond the
     * number of machine picks taken off are extras.
     */
    const kindOf = r => (r.is_public ? 'public' : 'private');
    const kindOfProg = id => { const p = lookup(id); return p ? (p.isPublic ? 'public' : 'private') : ''; };
    const picks = [];
    const notes = [];
    const made = { relaxed: [], short: 0, cgpaHeld: 0 };
    (owed.parts || [{ count: owed.count, kind: owed.kind }]).forEach(part => {
      const ofKind = r => part.kind === 'any' || kindOf(r) === part.kind;
      const mine = before.filter(r => r.added_by === 'matched' && ofKind(r));
      /* The machine's picks already under way: kept, and part of its N. */
      const progress = mine.filter(r => applied.has(String(r.prog_id))).map(r => String(r.prog_id));
      /* The office's and the student's rows: not the machine's to pick
         again, and only a swap-in counts towards N. */
      const byHand = before.filter(r => r.added_by !== 'matched' && ofKind(r)).map(r => String(r.prog_id));
      const office = before.filter(r => r.added_by === 'office' && ofKind(r)).length;
      const freed = dismissedRows.filter(d => (d.was === 'matched' || d.was === 'held')
        && (part.kind === 'any' || kindOfProg(d.progId) === part.kind || kindOfProg(d.progId) === '')).length;
      const swapped = Math.min(office, freed);
      const need = Math.max(0, part.count - progress.length - swapped);
      const taken = new Set(byHand.concat(progress));
      const one = MATCHES.plan(catalogue.filter(p => !taken.has(String(p.id))),
        profile, need, part.kind, countryMap(), { exclude: dismissed });
      one.items.forEach(p => picks.push(p));
      if (one.note) notes.push(one.note);
      one.relaxed.forEach(r => { if (!made.relaxed.includes(r)) made.relaxed.push(r); });
      made.short += one.short;
      made.cgpaHeld += one.cgpaHeld;
    });
    made.items = picks;
    made.note = notes.join(' ');
    const picked = new Set(picks.map(p => String(p.id)));
    /*
     * CLEAR-CUT PICKS GO ON THE LIST; THE REST ARE HELD (patch 153).
     *
     * A pick "fits" when it fails nothing the student has answered. Three
     * kinds of fit still want a person before a student is told "apply
     * here": admission is a ranked competition (NC); English is cleared only
     * by an MOI letter they have yet to obtain; the programme states a
     * requirement they have not answered. Those are stored as held rows —
     * the student sees how many and why in general terms, the counsellor
     * sees the names and releases them — and one task, due in two days,
     * stands behind the promise. A university already on the list by
     * anybody's hand is never demoted to held: being on the list is the
     * stronger fact.
     */
    const heldNow = [];
    const heldWas = new Set((typeof db.getHeld === 'function' ? db.getHeld(student.id) : []).map(r => String(r.prog_id)));
    picks.forEach((p, rank) => {
      const id = String(p.id);
      const reasons = have.has(id) ? [] : MATCHES.holdReasons(p, profile);
      if (reasons.length) {
        db.addHeld(student.id, p, reasons.join('; '), rank + 1);
        heldNow.push(p);
        return;
      }
      if (!have.has(id)) out.added++;
      db.addShortlist(student.id, p, 'matched', rank + 1);
    });
    /* The counsellor's rows take the matcher's rank for this profile too, so
       the student's list reads in one order — a hand-added university the
       matcher ranks third sits third. One the matcher would not pick at all
       sits after the machine's picks (round 165). */
    if (typeof db.setShortlistRank === 'function') {
      try { rankOfficeRows(student.id, profile, catalogue, dismissed, picks.length); } catch (e) { /* the order stands */ }
    }
    /* A re-pick REPLACES the machine's earlier picks, it does not pile on
       them. Rows a counsellor or the student put there are theirs and stay —
       and so does any machine pick an application has already started on:
       taking a university off the list while the counsellor is filing it left
       an orphan tracker row and nobody told. */
    let dropped = 0;
    before.forEach(r => {
      if (r.added_by === 'matched' && !picked.has(String(r.prog_id)) && !applied.has(String(r.prog_id))) {
        db.removeShortlist(student.id, r.prog_id);
        db.removeApplication(student.id, r.prog_id);
        dropped++;
      }
    });
    /* And the held rows the same way: one the machine no longer picks is
       not waiting for anybody's review. */
    const heldIds = new Set(heldNow.map(p => String(p.id)));
    let heldChanged = false;
    (typeof db.getHeld === 'function' ? db.getHeld(student.id) : []).forEach(r => {
      if (!heldIds.has(String(r.prog_id))) { db.removeShortlist(student.id, r.prog_id); heldChanged = true; }
    });
    heldNow.forEach(p => { if (!heldWas.has(String(p.id))) heldChanged = true; });
    out.held = heldNow.length;
    try { TASKS.holdReview(db, student, heldNow.length); } catch (e) { /* the hold stands without its task */ }
    out.dropped = dropped;
    out.delivered = picks.length - heldNow.length;
    out.relaxed = made.relaxed;
    out.note = made.note;
    /* How many of the promised places could not be filled, and how many of
       those the CGPA bar is holding. A shortlist of two where five were paid
       for must account for the other three on the screen. */
    out.short = made.short;
    out.cgpaHeld = made.cgpaHeld;

    /* What the student is told about the held ones: the number and the kind
       of condition, never a name — the name is what the review decides. */
    const HELD_SAID = n => 'Another ' + n + ' universit' + (n === 1 ? 'y is' : 'ies are')
      + ' being checked by your counsellor because of special conditions (restricted admission, '
      + 'English proof) and will be released to your list within 48 hours. ';
    if (out.added || dropped || heldChanged) {
      db.log('system', 'matches delivered',
        student.email + ' — ' + out.added + ' of ' + owed.count
        + (dropped ? ', ' + dropped + ' earlier pick(s) replaced' : '')
        + (heldNow.length ? ', ' + heldNow.length + ' held for review' : '')
        + ' (' + (owed.package || 'package') + ')');
      /* And say so, in the thread they will look in. A shortlist that appears
         silently is a shortlist somebody has to be told about on the phone.
         Once per sitting, though: a student filling in six profile sections
         one after another got the same message six times. If the thread's
         last message is this one and it is under an hour old, it is replaced
         rather than repeated. */
      const SAME = 'on your shortlist now';
      /* Round 178: a notice now, so the one to replace is the last NOTICE. */
      const thread = db.getNotices(student.id);
      const last = thread[thread.length - 1];
      const recent = last && last.sender === 'them' && String(last.body).includes(SAME)
        && (Date.now() - Date.parse(last.created_at)) < 60 * 60 * 1000;
      if (recent && typeof db.deleteMessage === 'function') db.deleteMessage(last.id);
      if (!(opts && opts.quiet) && (!recent || typeof db.deleteMessage === 'function')) {
        notice(student.id, !out.delivered && heldNow.length
          /* Patch 153: everything picked is waiting on a person. Not "none
             fit" — they do — and not "on your shortlist now" — they are not. */
          ? 'Your ' + heldNow.length + ' matched universit' + (heldNow.length === 1 ? 'y is' : 'ies are')
            + ' being checked by your counsellor before ' + (heldNow.length === 1 ? 'it goes' : 'they go')
            + ' on your shortlist now — each has a special condition (restricted admission, English proof) '
            + 'that a person should look at first. They will be released within 48 hours, and this thread '
            + 'will say so. ' + (made.note ? made.note : '')
          : !out.delivered
          /* "Your 0 matched universities are on your shortlist now" was what a
             student read after lowering their CGPA. Say what happened. */
          ? 'With the profile you have just saved, none of the universities we match '
            + 'automatically fit — so your earlier matches have come off the list. '
            + (made.note ? made.note + ' ' : '')
            + 'If something on your profile is wrong, correct it and the list is picked again; '
            + 'otherwise your counsellor will go through the options with you.'
          : 'Your ' + out.delivered + ' matched '
          + (owed.kind === 'public' ? 'public ' : '')
          + (out.delivered === 1 ? 'university is' : 'universities are')
          + ' on your shortlist now — with the fee on each, and the deadline wherever the university publishes one. '
          /* Patch 145: say it when fewer fit than were bought, rather than
             letting "your shortlist is ready" imply the full number. */
          + (heldNow.length ? HELD_SAID(heldNow.length) : '')
          + (made.short ? 'Only ' + (out.delivered + heldNow.length) + ' of the ' + owed.count + ' places could be filled with '
            + 'universities that genuinely fit you right now; the other ' + made.short
            + ' stay open, and your counsellor will fill them with you rather than pad the list. ' : '')
          + 'They are picked from what you told us about yourself, so if you change '
          + 'your profile the list is picked again.'
          /* And if we had to widen the search to fill it, say so here rather
             than letting them work it out from a fee that is wrong. */
          + (made.note ? ' ' + made.note : ''), '');
      }
    } else if (!picks.length && !db.getShortlist(student.id).length) {
      /*
       * Nothing at all, on a package that was paid for.
       *
       * This is new, and it is the honest consequence of the matcher finally
       * reading the entry rules: a student below every public bar in the
       * catalogue used to be sold five universities that would all have
       * rejected them on the first line of the form, and now gets none. None
       * is the right list. SILENTLY none is not — they paid, and an empty
       * screen with no words on it is the worst thing this site can do.
       *
       * So it is said out loud, in the thread, with the reason and a person to
       * take it to. A counsellor picking this up has everything they need in
       * the message itself.
       */
      const why = made.cgpaHeld
        ? made.note
        : 'Nothing in the catalogue matches what you have told us yet.';
      db.log('system', 'matches delivered NOTHING',
        student.email + ' — 0 of ' + owed.count + ' (' + (owed.package || 'package')
        + ')' + (made.cgpaHeld ? ' — ' + made.cgpaHeld + ' held by the CGPA bar' : ''));
      if (!(opts && opts.quiet)) {
        db.addMessage(student.id, 'them',
          'I have looked through the whole catalogue against your profile and I '
          + 'cannot put a university on your shortlist honestly yet. ' + why
          + ' Nothing is lost — your ' + (owed.package || 'package') + ' still owes you '
          + owed.count + ', and I would rather tell you this than send you a list you '
          + 'would be turned down by. Reply here and we will go through what does '
          + 'work: a different country, a bridging year, or a foundation route.', '');
      }
      out.blocked = true;
    }
    return out;
  }

  /* The counsellor's first two messages. Seeded server-side on the student's
     first visit so the thread is identical on every device they sign in from. */
  /* Patch 284: the APS certificate and the blocked account are Germany's.
     The tip about them goes only to a student whose destination includes
     Germany — at the first visit if that is already known, otherwise the
     moment Germany is saved on the profile, or at the next sign-in. Once
     only; never on the entry-tier (₹99 / ₹999) threads. APS is asked of
     students educated in India, China, Vietnam or Mongolia: where the home
     country is known and is none of these, the tip names the blocked account
     alone. */
  const APS_HOMES = new Set(['india', 'in', 'china', 'cn', 'vietnam', 'viet nam', 'vn', 'mongolia', 'mn']);
  const wantsGermany = prof => String((prof && (prof.g_country || prof.destination)) || '')
    .split(/[,;\/|]+/).map(x => x.trim().toLowerCase()).some(x => x === 'de' || x === 'germany' || x === 'deutschland');
  const entryThread = s => matchEntitlement(s).count > 0
    && !db.ordersFor(s.id).some(o => EARNED.has(o.status) && Number(o.public_unis) >= 5);
  function germanyTip(s) {
    try {
      if (!s || s.role !== 'student') return false;
      const thread = db.getMessages(s.id) || [];
      if (!thread.length) return false;                       // not welcomed yet
      if (thread.some(m => /blocked account/i.test(String(m.body || '')))) return false;
      if (entryThread(s)) return false;
      const prof = db.getProfile(s.id) || {};
      if (!wantsGermany(prof)) return false;
      const home = String(prof.addr_country || '').trim().toLowerCase();
      const aps = !home || APS_HOMES.has(home);
      db.addMessage(s.id, 'them', aps
        ? 'Two things worth starting now for Germany, because they are the slowest: the APS certificate '
          + '(6–8 weeks) and your blocked account. Everything else can follow.'
        : 'One thing worth starting now for Germany, because it is the slowest: your blocked account. '
          + 'Everything else can follow.', '');
      return true;
    } catch (e) { return false; }
  }

  function seedMessages(s) {
    if (db.getMessages(s.id).length) { germanyTip(s); return; }

    /* Two different people are reading this.
     *
     * Somebody who bought a ₹49,999 package has a counsellor, and telling them
     * one is on their file is the truth. Somebody who spent ₹99 does not — and
     * "I will confirm the shortlist with you on a call" is exactly the promise
     * of a phone call that the entry tiers exist to avoid making. It would also
     * be a promise the office cannot afford to keep at that price. */
    const entry = entryThread(s);

    if (entry) {
      db.addMessage(s.id, 'them',
        'Welcome. Your universities are picked from what you tell us about yourself, so '
        + 'the six questions on your profile are the only thing standing between you and '
        + 'the list — nobody has to ring you for it.', '');
      db.addMessage(s.id, 'them',
        'If you decide you want somebody working on the applications themselves, every '
        + 'bigger package includes a counsellor, and what you have paid today comes off '
        + 'the price within 30 days. No hurry, and no phone calls from us.', '');
      return;
    }

    /* No name here. The message used to open "Hi! I am Kavya" — the demo
       counsellor — and went out over the signature of whoever was actually
       assigned. The person's name is on the card beside the thread. */
    db.addMessage(s.id, 'them',
      'Welcome — your counsellor has your profile open. Once your documents are '
      + 'verified they will confirm the shortlist with you on a call.', '');
    /* Patch 284: the second message is Germany's, and only Germany's. */
    germanyTip(s);
  }

  /*
   * Sign-in throttling. Counted per email AND per address, because either on its
   * own is easy to walk around: one address trying a thousand emails, or a
   * thousand addresses trying one email.
   *
   * In memory, so it resets on restart — which is fine for slowing a guesser
   * down and honest about what it is. A real deployment behind a CDN should let
   * the CDN do this too.
   */
  const attempts = new Map();
  function tooMany(key) {
    const now = Date.now();
    const rec = attempts.get(key);
    if (!rec || now - rec.first > CFG.loginWindowMs) return false;
    return rec.n >= CFG.maxLoginAttempts;
  }
  function noteFailure(key) {
    const now = Date.now();
    const rec = attempts.get(key);
    if (!rec || now - rec.first > CFG.loginWindowMs) attempts.set(key, { n: 1, first: now });
    else rec.n++;
    if (attempts.size > 5000) {                       // never grow without bound
      for (const [k, v] of attempts) if (now - v.first > CFG.loginWindowMs) attempts.delete(k);
    }
  }
  const clearFailures = key => attempts.delete(key);

  /*
   * Slowing down the things a robot does, on the endpoints anybody can reach.
   *
   * The honeypot catches the lazy ones — a script that fills every field it
   * finds, including the one no human can see. It does nothing about a script
   * written for THIS form, and once a site is indexed those arrive.
   *
   * So: a plain per-address budget on the public write endpoints. It is
   * generous enough that a family sharing an office connection never meets it,
   * and mean enough that a loop posting a thousand enquiries stops after a
   * handful. In memory, and honest about it — it resets on restart, and a real
   * front door would put a CDN in front as well.
   */
  const posts = new Map();
  function floodedBy(ip, what, limit, windowMs) {
    const now = Date.now();
    const key = what + ':' + ip;
    const rec = posts.get(key);
    if (!rec || now - rec.first > windowMs) {
      posts.set(key, { n: 1, first: now });
      if (posts.size > 5000) {
        for (const [k, v] of posts) if (now - v.first > windowMs) posts.delete(k);
      }
      return false;
    }
    rec.n++;
    return rec.n > limit;
  }

  /* One shape of answer for every flood, so a script learns nothing from the
     difference between "too many" and "we ignored you". */
  const slowDown = res => json(res, 429, {
    ok: false,
    error: 'That is a lot of messages in a short time. Wait a few minutes, '
         + 'or call us on +91 70933 14089 — a person answers faster than this form.',
  });

  /*
   * THE PERSON BEHIND THE SAME ADDRESS AS THE SPAMMER (go-live spam test, 3 Nov).
   *
   * Indian mobile networks put thousands of phones behind one IPv4 address
   * (carrier-grade NAT), and a college puts its whole lab behind one. The
   * six-an-hour budget above was keyed on the address alone, so a script
   * sending its seventh enquiry from Jio's NAT locked every real student on
   * that NAT out of the form for an hour — and they saw the "that is a lot of
   * messages" sentence, about messages they never sent.
   *
   * So a public form is budgeted in two layers:
   *
   *   the PERSON — address + the email and phone they typed — gets `each` an
   *   hour (three: an enquiry, a correction, and one more);
   *   the ADDRESS as a whole gets `ceiling` an hour (thirty), which is the
   *   most a script rotating made-up contacts can file from one address, and
   *   more than a NAT's worth of real students send in an hour.
   *
   * And the CONTACT on its own gets `each` an hour from anywhere, so a script
   * typing somebody else's address into the form from thirty addresses cannot
   * make the site mail that person thirty acknowledgements.
   *
   * Returns true (and answers) when this one must stop.
   */
  function floodedForm(req, res, what, { email, phone, each = 3, ceiling = 30, windowMs = 60 * 60 * 1000 } = {}) {
    const ip = clientIp(req);
    const mail = String(email || '').trim().toLowerCase();
    const digits = String(phone || '').replace(/\D/g, '').slice(-10);
    if (floodedBy(ip, what + '-ip', ceiling, windowMs)) return slowDown(res), true;
    const who = ip + '|' + mail + '|' + digits;
    if (floodedBy(who, what, each, windowMs)) return slowDown(res), true;
    if (mail && floodedBy(mail, what + '-mail', each, windowMs)) return slowDown(res), true;
    if (digits.length >= 10 && floodedBy(digits, what + '-phone', each, windowMs)) return slowDown(res), true;
    return false;
  }

  /*
   * THE MAIL BUDGET (go-live spam test, 3 Nov).
   *
   * Every public form sends two emails — the office's copy and the enquirer's
   * acknowledgement — and every sign-up sends a welcome. The office's mail
   * provider is on a small daily quota; two hundred spam enquiries from
   * rotating addresses would spend it before lunch, and then a REAL student's
   * password-reset link would not go.
   *
   * So mail that a stranger can cause is budgeted:
   *   to one address, `MAIL_EACH` an hour (the office's own address excepted);
   *   per kind, `MAIL_KIND_HOUR` an hour across the whole site.
   * Over budget, the message is not sent (and is logged once an hour so the
   * office can see it happened). Nothing is lost: the lead is in the book, the
   * live alert and the combined push still go, and a real student's mail goes
   * when the hour turns. Resets, receipts and messages from counsellors do
   * not come through here and are never held.
   */
  const MAIL_EACH = Number(process.env.MAIL_EACH_HOUR) > 0 ? Number(process.env.MAIL_EACH_HOUR) : 4;
  /* 3 Nov (owner, go-live): 40 a kind an hour — three kinds (ack, office
     copy, welcome) is 120 an hour at worst, under a 300-a-day tier's hour.
     Raise MAIL_KIND_HOUR on Render when the Brevo plan grows. */
  const MAIL_KIND_HOUR = Number(process.env.MAIL_KIND_HOUR) > 0 ? Number(process.env.MAIL_KIND_HOUR) : 40;
  const mailHeld = { n: 0, loggedAt: 0 };
  function publicMail(kind, msg) {
    const to = String((msg && msg.to) || '').trim().toLowerCase();
    if (!to) return Promise.resolve({ ok: false, held: true });
    const isOffice = !!(mail && mail.office) && to === String(mail.office).trim().toLowerCase();
    const H = 60 * 60 * 1000;
    const over = (!isOffice && floodedBy(to, 'mail-to', MAIL_EACH, H)) || floodedBy('*', 'mail-' + kind, MAIL_KIND_HOUR, H);
    if (over) {
      mailHeld.n++;
      if (Date.now() - mailHeld.loggedAt > H) {
        mailHeld.loggedAt = Date.now();
        try { db.log('system', 'mail held', 'over the hourly budget for "' + kind + '" mail (' + mailHeld.n + ' held so far) — a flood, or a very busy day'); } catch (e) {}
      }
      return Promise.resolve({ ok: false, held: true });
    }
    return Promise.resolve(mail.send(msg)).catch(() => ({ ok: false }));
  }
  /*
   * Whose address this is. Behind Render the socket is the proxy, and the
   * visitor is in X-Forwarded-For. That header is a list, and anything a
   * client sends is at the LEFT of it — the proxy appends the address it
   * actually saw. Reading the first entry, as this did, let a script put a
   * fresh made-up address on every request and never meet a limit at all.
   *
   * So: the rightmost entry that is not a private or loopback address. That
   * is the last hop that came in from the internet, whatever the client
   * wrote before it, and it still works with no proxy at all.
   */
  const privateIp = a => /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80|::ffff:(10\.|127\.|192\.168\.))/i.test(a);
  /* Patch 208: the guard — allowance, pattern and robots (server/guard.js).
     Answers and returns true when the request must stop here. */
  const actorOf = req => {
    const s = me(req);
    if (!s) return null;
    let paid = false;
    if (s.role === 'student') { try { paid = db.ordersFor(s.id).some(o => EARNED.has(o.status)); } catch (e) { paid = false; } }
    return { staff: s.role !== 'student', userId: s.role === 'student' ? s.id : null, paid, name: s.name, email: s.email };
  };
  const guardSearch = (req, res, sig, combo) => {
    if (!guard || !guard.enabled) return false;
    const g = guard.search(req, actorOf(req), String(sig || ''), combo || '');
    if (g.setCookie) res.setHeader('Set-Cookie', g.setCookie);
    if (g.ok) return false;
    json(res, g.status, Object.assign({ ok: false }, g.body));
    return true;
  };
  /* Patch 280: async now — after the guard, Cloudflare Turnstile is asked
     whether a person sent this (server/turnstile.js). Staff and signed-in
     students are never asked. Callers must `await guardForm(...)`. */
  const guardForm = async (req, res) => {
    const s = me(req);
    if (s && s.role !== 'student') return false;
    if (guard && guard.enabled) {
      const g = guard.form(req);
      if (!g.ok) { json(res, g.status, Object.assign({ ok: false }, g.body)); return true; }
    }
    return humanCheck(req, res, s);
  };
  const humanCheck = async (req, res, s) => {
    if (!turnstile || !turnstile.enabled || s) return false;
    const t = await turnstile.check(req, clientIp(req));
    if (t.ok) return false;
    json(res, t.status, Object.assign({ ok: false }, t.body));
    return true;
  };
  /* Patch 204: a search a visitor ran, with what it found — never a staff
     member's, never a crawler's. */
  const logSearch = (req, x) => {
    if (!marketing) return;
    try {
      const ua = String(req.headers['user-agent'] || '');
      if (!ua || (traffic && traffic.botOf && traffic.botOf(ua)) || /GlovelsQA|glovels-test/i.test(ua)) return;
      const who = me(req);
      if (who && who.role !== 'student') return;
      let country = '';
      try { country = GEO.forRequest(req, clientIp(req)).country || ''; } catch (e) { country = ''; }
      marketing.search(req, Object.assign({}, x, { studentId: who ? who.id : null }), country);
    } catch (e) { /* a search is never worth a failed answer */ }
  };
  /* Patch 214: the hop before Cloudflare's, not Cloudflare's own (server/geo.js). */
  const clientIp = req => GEO.clientIpOf(req) || 'unknown';

  /* Patch 267: one event to Meta from this server, with what the request
     knows about the person — fire-and-forget, never awaited. The browser
     pixel skips Lead when this is on (dedup by event_id would need the id
     round-tripped through every form); Purchase goes both ways with the
     same id, 'purchase-<reference>', and Meta keeps one. */
  const metaEvent = (req, name, id, who, extra) => {
    try {
      const S = MTAGS.settingsOf(db);
      if (!S.pixelId || !S.capiToken) return;
      const ck = req ? cookies(req) : {};
      MTAGS.capi(S, Object.assign({
        name, id, email: who && who.email, phone: who && who.phone,
        ip: req ? clientIp(req) : '', ua: req ? String(req.headers['user-agent'] || '') : '',
        url: req ? String(req.headers.referer || '').slice(0, 300) : '',
        fbp: ck._fbp || '', fbc: ck._fbc || '',
      }, extra || {}));
    } catch (e) { /* an ad platform's count is never worth a failed request */ }
  };

  const ROUTES = [];
  /*
   * `open` means "no sign-in required". It also meant "do not look the session
   * up at all", which is not the same thing and cost an afternoon: the studio's
   * draft endpoint is open — a visitor may try it before making an account —
   * but when a student IS signed in the draft has to be saved to their account,
   * and the handler was always handed a null session.
   *
   * `soft` is the missing third state: anyone may call this, and if they happen
   * to be signed in the handler is told who they are. It is opt-in rather than
   * the default for every open route, because handing a live session to a
   * handler written on the assumption of null is how a public endpoint starts
   * quietly returning private data.
   */
  const route = (method, pattern, handler, opts) =>
    ROUTES.push({ method, pattern, handler,
      auth: !(opts && opts.open), soft: !!(opts && opts.soft) });

  /* Patch 172 (15 Oct, item 10): on start, say how many students sit on a
     closed or test account. They are NOT reassigned — every list and the
     unassigned alert already treat them as unassigned (liveCounsellorOf), and
     the office decides who takes them. */
  try {
    const stranded = db.allStudents().filter(st => st.counsellor_id && !db.liveCounsellorOf(st));
    if (stranded.length) {
      console.log('[assign] ' + stranded.length + ' student(s) held by a closed or test account — shown as Unassigned: '
        + stranded.slice(0, 10).map(st => '#' + st.id).join(', '));
    }
  } catch (e) { /* a log line, nothing more */ }

  /* The four things an account with a temporary password may still do.
   *
   * Leaving is one of them. Making somebody set up an account they have
   * decided to delete is the sort of obstruction the deletion rule exists to
   * prevent — and it would be the only door out of a screen that otherwise
   * opens nothing. The route asks for the email typed out instead, which is
   * proof enough from a session that already holds the account. */
  const CHANGE_ALLOWED = new Set([
    '/api/auth/change', '/api/auth/logout', '/api/auth/me', '/api/account',
  ]);

  /* Patch 164 (Q1): what a COMPLETED student may still write. Their file is
     finished, so the profile, shortlist, applications, documents and orders
     are read-only — but they can still talk to their counsellor, sign out,
     change their password, and leave. Everything GET stays open. */
  const COMPLETED_MAY_WRITE = [/^\/api\/auth\//, /^\/api\/account$/, /^\/api\/messages/, /^\/api\/chat/, /^\/api\/push/, /^\/api\/read/];

  /* ---------------------------------------------------------------- auth */

  route('POST', '/api/auth/signup', async (req, res) => {
    if (await guardForm(req, res)) return true;
    const b = await readJson(req);
    /* Every account made here sends a welcome email. Ten an hour from one
       address is a family or a college lab; a hundred is a script. */
    if (floodedBy(clientIp(req), 'signup', 10, 60 * 60 * 1000)) return slowDown(res);
    const name = String(b.name || '').trim();
    const email = String(b.email || '').trim().toLowerCase();
    const phone = String(b.phone || '').trim();
    const pw = String(b.password || '');

    if (!name) return json(res, 422, { error: 'Tell us your name' });
    /* Round 169 (WEB-15): the contact form's rule — "12345" is not a name. */
    if (name.length > 100) return json(res, 422, { error: 'That name is too long — 100 characters at most.', fields: [{ field: 'name', why: 'too long' }] });
    if (!/\p{L}/u.test(name)) return json(res, 422, { error: 'A name needs at least one letter.', fields: [{ field: 'name', why: 'no letter' }] });
    if (!validEmail(email)) return json(res, 422, { error: 'That email address is not valid' });
    /* Patch 186: a mobile from any country (the apps are for South Asia and beyond). */
    if (phone && !anyPhone(phone)) return json(res, 422, { error: 'A mobile number, please \u2014 add the country code if you are outside India' });
    if (pw.length < 8) return json(res, 422, { error: 'Use at least 8 characters' });
    /*
     * THE TERMS BOX WAS A GATE IN THE BROWSER AND NOWHERE ELSE.
     *
     * The screen refused to submit without it and the server neither read it
     * nor wrote it down, so nothing on the account said anybody had agreed to
     * anything — while an order, which is the same act with money attached,
     * has recorded its consent line all along. Asked for and stored, with the
     * date, because a consent nobody can produce is not one.
     */
    if (!YES_TERMS(b.terms !== undefined ? b.terms : b.acceptedTerms)) {
      return json(res, 422, {
        error: 'Please accept the Terms of Service and Privacy Policy to create an account.',
        fields: [{ field: 'terms', why: 'not accepted' }],
      });
    }
    if (db.studentByEmail(email)) return json(res, 409, { error: 'That email already has an account. Sign in instead.' });

    const salt = newSalt();
    const s = db.createStudent(email, name, storePhone(phone),
      hashPassword(pw, salt), salt, 'student', new Date().toISOString());
    /* Patch 215 (QA): what they typed at sign-up is the start of their
       profile — not "2 things still needed: full name, mobile number" a
       second after giving both. */
    try {
      const seed = { fullName: String(name || '').trim(), email: String(email || '').trim() };
      if (phone) seed.phone = storePhone(phone);
      db.putProfile(s.id, Object.assign({}, db.getProfile(s.id) || {}, seed));
    } catch (e) { /* the account stands; the profile screen asks again */ }
    const claimed = db.claimOrders(s.id, email);
    seedMessages(s);

    /*
     * PATCH 266: A SIGN-UP IS A LEAD.
     *
     * Three people made accounts on one morning and the office could not see
     * them anywhere a lead is looked for: not in the Leads book, not in
     * "Leads waiting", no push to a phone — only as a thread on Conversations
     * whose last line read "You: Two things worth starting now…", the
     * welcome the building writes by itself. So a person who had just told
     * us their name, number and email looked like somebody already answered.
     *
     * Filed through the same door as every form (fileEnquiry), so a visitor
     * who enquired last week and signs up today lands on their own lead as a
     * note, not as a second row; the channel is `signup`, the source is where
     * they came from (Google, Facebook, the site), and the lead watch rings
     * every phone the way it does for a form. The lead knows the account, so
     * "open their file" works, and the account's profile is read live on the
     * lead row — what they are looking for, as they fill it in.
     */
    let signupLead = null;
    try {
      const why = String(b.why || '').replace(/\s+/g, ' ').trim().slice(0, 300);
      const from = sourceOf(req, { referrer: b.referrer });
      const rec = {
        name, email, phone: storePhone(phone), destination: String(b.destination || '').slice(0, 60),
        consent: 'signup', consentAt: new Date().toISOString(),
        consentWording: 'Created an account on the website and accepted the Terms of Service and Privacy Policy.',
        note: ('Signed up on the website' + (why ? ' \u2014 \u201c' + why + '\u201d' : '')).slice(0, 2000),
        source: from.source, campaign: from.campaign,
        sourcePage: pageOf(req, b), referrer: String(b.referrer || '').slice(0, 300),
        studentId: s.id,
      };
      signupLead = db.fileEnquiry(rec);
      leadArrived({ kind: 'signup', row: signupLead, name });
      metaEvent(req, 'Lead', 'signup-' + s.id, { email, phone: storePhone(phone) }, { contentName: 'signup' });
    } catch (e) { /* the account stands; the lead book is a second record of it */ }

    publicMail('welcome', Object.assign({ to: s.email },
      EMAILS.welcome({ name: s.name, email: s.email, siteUrl })));
    /* Patch 282: their website chat comes with them. */
    carryChat(req, s);

    const token = newToken();
    db.createSession(token, s.id, 30);
    return json(res, 200, withToken(req, { user: publicStudent(s), claimedOrders: claimed }, token),
      { 'Set-Cookie': sessionCookie(token, 30) });
  }, { open: true });

  route('POST', '/api/auth/login', async (req, res) => {
    const b = await readJson(req);
    const email = String(b.email || '').trim().toLowerCase();
    const ip = clientIp(req);

    if (tooMany('e:' + email) || tooMany('i:' + ip)) {
      return json(res, 429, {
        error: 'Too many sign-in attempts. Wait '
          + Math.round(CFG.loginWindowMs / 60000) + ' minutes and try again, '
          + 'or use "Forgot password?".',
      });
    }

    const s = db.studentByEmail(email);
    /* One message for "no such account" and "wrong password". Telling them
       apart is a way to find out which addresses are registered. */
    const bad = () => {
      noteFailure('e:' + email);
      noteFailure('i:' + ip);
      return json(res, 401, { error: 'That email and password do not match an account.' });
    };
    if (!s) return bad();
    if (!safeEqual(hashPassword(String(b.password || ''), s.pass_salt), s.pass_hash)) return bad();
    clearFailures('e:' + email);
    clearFailures('i:' + ip);

    /* A closed file cannot sign in.
     *
     * Said plainly and with a way back, because the commonest reason somebody
     * hits this is that the work finished months ago and they have come back
     * with a question — not that they are unwelcome. The password was right;
     * pretending it was not would send them round the reset loop for ever. */
    /* Patch 164 (Q1): a file closed as COMPLETED still opens — the student
       may need their documents, visa letters and messages before travel —
       read-only (see READ_ONLY_WHEN_COMPLETED). Only a file closed as LEFT
       is shut. */
    if (s.role === 'student' && (s.status || 'active') === 'left') {
      return json(res, 403, {
        error: 'Your Glovels file has been closed, so this account no longer opens. '
             + 'If you need anything, write to us and we will reopen it.',
        closed: s.status,
      });
    }

    db.claimOrders(s.id, email);
    seedMessages(s);
    const token = newToken();
    const days = b.remember === false ? 1 : 30;
    db.createSession(token, s.id, days);
    /* Patch 282: a student signing in with a website chat open on this
       browser keeps it — it moves into their Messages. */
    if (s.role === 'student') carryChat(req, s);
    /* Patch 331: a counsellor's sign-in is noted — when, which device, office network or not. */
    if (s.role === 'counsellor') { try { ATTEND.login(db, s, { ua: req.headers['user-agent'], ip: clientIp(req) }); } catch (e) { /* only a note */ } }
    return json(res, 200, withToken(req, { user: publicStudent(s) }, token), { 'Set-Cookie': sessionCookie(token, days) });
  }, { open: true });

  route('POST', '/api/auth/logout', async (req, res) => {
    /* No session cookie at all (a second press, an expired tab) was a 500. */
    const sid = cookies(req).glovels_session;
    if (sid) db.dropSession(sid);
    /* Round 169 (W17 / STU-08): every sign-out button on every screen ends on
       login.html. This marks that it was a sign-out, and the sign-in page then
       clears every glovels_* and glv-* key the browser holds — the order, the
       shortlist, the profile — so the next person at this computer inherits
       nothing. Readable by the page on purpose; it says nothing but "signed out". */
    return json(res, 200, { ok: true },
      { 'Set-Cookie': ['glovels_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
        'glv_out=1; Path=/; SameSite=Lax; Max-Age=600'] });
  }, { open: true });

  /* A student's password needs 8 characters and a member of staff's needs 10 —
     a real difference, because a staff account can read every student's file.
     It was stated in three places in this file and in none of the screens: the
     forced-change form said "At least 8 characters" to everybody and the server
     answered "Use at least 10" to half of them, which is the size limit and the
     accept list wearing a third hat. The number travels with the session now,
     and the screen writes its own sentence from it. */
  const passwordFloor = s => (s && s.role && s.role !== 'student' ? 10 : 8);

  route('GET', '/api/auth/me', async (req, res) => {
    const s = me(req);
    return json(res, 200, s
      ? { user: publicStudent(s), mustChange: !!s.must_change, passwordMin: passwordFloor(s) }
      : { user: null, passwordMin: 8 });
  }, { open: true });

  /* --------------------------------------------------------------- state */

  route('GET', '/api/state', async (req, res, s) => json(res, 200, stateFor(s)));

  /**
   * One name, from two boxes.
   *
   * The profile form asks for a first name and a last name separately, because
   * every university form, every visa form and every airline ticket does — and
   * because splitting one "full name" ourselves means guessing which half is
   * the surname, which for a great many Indian names is the wrong way round.
   *
   * `fullName` is still the field everything else reads: the account name, the
   * matcher, the alerts, the counsellor's caseload, the partner portal. It is
   * composed here so none of them had to change, and so a record written
   * before the split — which has fullName and neither of the halves — is left
   * exactly as it is rather than being blanked by a form that did not ask.
   */
  const withFullName = p => {
    const first = String(p.firstName || '').trim();
    const last = String(p.lastName || '').trim();
    if (!first && !last) return p;
    return Object.assign({}, p, { fullName: [first, last].filter(Boolean).join(' ') });
  };

  /* Round 30 Sep (issue 3): a save that sent two fields replaced a 56-field
     profile with those two, and answered "ok". A save is now MERGED into what
     is stored — a field sent blank is cleared, a field not sent is kept. Only
     problems this save introduces are refused, so an old bad value elsewhere
     in the record cannot block saving an unrelated section. */
  const mergeProfile = (id, sent) => {
    const before = db.getProfile(id) || {};
    const merged = withFullName(Object.assign({}, before, sent));
    if (merged.p_num != null) merged.p_num = GRADES.passportOf(merged.p_num);
    const key = w => w.field + '|' + w.said + '|' + w.why;
    const old = new Set(GRADES.problems(before).map(key));
    const wrong = GRADES.problems(merged).filter(w => !old.has(key(w)));
    /* Patch 160 (D6): a save that CLEARS the first name is refused.
       The same merge rule as every other check above — only a problem this
       save introduces is a reason to refuse it. A record that never had a
       first name is not made worse by a save of the Goals section, and the
       profile page sends the whole form on every save, so "blank and sent"
       cannot by itself be the test: it would lock every section until the
       name was typed. Blanking a name that was there is a new problem, and
       is refused. Last name stays optional: a great many single-name
       passports are real passports. */
    const blank = v => String(v == null ? '' : v).trim() === '';
    if (sent && Object.prototype.hasOwnProperty.call(sent, 'firstName')
        && blank(sent.firstName) && !blank(before.firstName)) {
      wrong.unshift({ field: 'firstName', label: 'First name', said: '',
        why: 'First name is required' });
    }
    return { merged, wrong };
  };

  route('PUT', '/api/profile', async (req, res, s) => {
    const b = await readJson(req);
    /* A profile of the four characters `"x"` replaced the whole record with a
       string, with a 200 and an ok:true. Nothing crashed — a property read on
       a string is undefined, not an error — so every grade check found no
       fields to object to and the dashboard was then served a profile that is
       not a profile. This file refuses bad data rather than storing it; that
       has to include a body that is the wrong shape entirely. */
    if (b.profile != null
        && (typeof b.profile !== 'object' || Array.isArray(b.profile))) {
      return json(res, 422, { error: 'That is not a profile.' });
    }
    const { merged: prof, wrong } = mergeProfile(s.id, b.profile || {});
    /* REFUSED, not clamped, and not stored.
     *
     * A CGPA of 47.9 was accepted and then compared against every programme's
     * bar, so the student was shown 174 of 174 as open to them. Rewriting it
     * to 10 would be worse than refusing: it stores a grade they never got and
     * nobody ever finds out where it came from. */
    if (wrong.length) {
      /* Patch 241: one impossible box no longer blocks every other section.
         The rest of the save is kept — the refused fields keep what was
         stored before — and the student is still told which box to fix. */
      const before = db.getProfile(s.id) || {};
      const rest = Object.assign({}, b.profile || {});
      for (const w of wrong) {
        if (Object.prototype.hasOwnProperty.call(before, w.field)) rest[w.field] = before[w.field];
        else delete rest[w.field];
      }
      const again = mergeProfile(s.id, rest);
      let keptRest = false;
      if (!again.wrong.length) {
        db.putProfile(s.id, again.merged);
        keptRest = true;
      }
      return json(res, 422, {
        error: wrong[0].why,
        fields: wrong.map(w => ({ field: w.field, why: w.why })),
        keptRest,
      });
    }
    db.putProfile(s.id, prof);
    /* Patch 284: Germany just saved as the destination — the tip goes now. */
    germanyTip(s);
    /* Name and phone typed into the profile are the student's own record, so
       they update the account too rather than living in two places. */
    const p = prof;
    if (p.fullName || p.phone) {
      db.updateStudent(s.id, p.fullName || s.name,
        anyPhone(p.phone) || validPhone(p.phone) ? storePhone(p.phone) : s.phone);
    }
    /* The usual order of events: somebody buys ₹99 at eleven at night, fills
       the profile in afterwards, and their universities are waiting when they
       press Save. Nobody has to ask for what they already paid for. */
    const matched = deliverMatches(s);
    return json(res, 200, { ok: true, matched });
  });

  /* Run it again — for the dashboard, and for a student who has updated their
     profile somewhere other than the profile screen. Nothing to be paid for
     twice: it re-picks from the same catalogue and the same answers. */
  route('POST', '/api/matches/run', async (req, res, s) =>
    json(res, 200, Object.assign({ shortlist: stateFor(s).shortlist },
      deliverMatches(s))));

  /* ----------------------------------------------------------- shortlist */

  route('POST', '/api/shortlist', async (req, res, s) => {
    const b = await readJson(req);
    /* The client sends an id. The server looks the programme up in its own
       catalogue — so a fabricated price or university name cannot be stored. */
    const p = lookup(b.id);
    if (!p) return json(res, 404, { error: 'No such programme' });
    /*
     * A PUBLIC UNIVERSITY IS NOT A STUDENT'S TO ADD.
     *
     * "Only private unis student can add, public can only be added by
     *  counsellors… these public unis are assigned based on the student's
     *  marks etc."
     *
     * The public list is the deliverable a package buys: the office picks it
     * against the grades, and how many of them depends on what was paid for.
     * A student adding one themselves put a row on their file that nobody had
     * matched, nobody had counted against their entitlement, and — because the
     * name of a public university is blurred until it is bought — one they
     * were not meant to be able to name at all. The screen never offered it;
     * this is the half that matters, because a screen is not a permission.
     */
    if (p.isPublic) {
      return json(res, 403, {
        error: 'Public universities are chosen for you by your counsellor, against your '
             + 'grades and the package you bought. Message them and they will add it with you.',
      });
    }
    db.addShortlist(s.id, p, 'student');
    return json(res, 200, { shortlist: stateFor(s).shortlist });
  });

  /* A student cannot take a university off their own shortlist.
   *
   * It is what their package delivered and what the counsellor confirms with
   * them before anything is submitted, and removing one also destroyed the
   * application row attached to it — no undo, nobody told. The button is gone
   * from the screen; this is the half that matters, because a screen is not a
   * permission.
   *
   * The office can still remove one, from the counsellor's own route below,
   * which is a decision somebody made rather than a mis-tap. */
  route('DELETE', /^\/api\/shortlist\/(.+)$/, async (req, res, s, m) => {
    /* Patch 143: except what they added themselves and nothing has been
       started on. A university a student marked while browsing is their own
       interest, not the deliverable, and "message your counsellor to take off
       the one you clicked by mistake" was a phone call about nothing. */
    if (s && s.role === 'student') {
      const progId = decodeURIComponent(m[1]);
      const row = db.getShortlist(s.id).find(x => String(x.prog_id) === progId);
      const app = db.getApplications(s.id).find(a => String(a.prog_id) === progId);
      if (row && row.added_by === 'student' && !(app && (Number(app.stage || 0) > 0 || app.outcome))) {
        db.removeShortlist(s.id, progId, { name: s.name, role: 'student' });
        db.removeApplication(s.id, progId);
        return json(res, 200, { removed: true, shortlist: stateFor(s).shortlist });
      }
    }
    return json(res, 403, {
      error: 'Your shortlist is confirmed with your counsellor. Message them to '
           + 'swap a university and they will do it with you.',
    });
  });

  /* Used once, right after checkout, to store what the sales page matched. */
  route('POST', '/api/shortlist/bulk', async (req, res, s) => {
    await readJson(req);
    /* Patch 143: this used to store whatever rows the home page had in view
       as "your counsellor's shortlist" — up to twelve, from any country, any
       level, Pre-Masters included — right after a purchase. What a purchase
       delivers is picked on the server, against the profile, by
       deliverMatches. The endpoint stays so an old page open in a tab does
       not error; it adds nothing. */
    return json(res, 200, { added: 0, skipped: 0, shortlist: s ? stateFor(s).shortlist : [] });
  });

  /*
   * Applying, from the finder on the home page.
   *
   * "Apply Now" did two untrue things. On a private university — the ones the
   * site says are free to view and free to apply to — it opened the packages
   * section, which is the paywall, for something nothing is charged for. And
   * on a public one, for somebody who had actually paid, it opened a box that
   * said "Demo. Nothing has been filed." Both buttons went nowhere.
   *
   * One endpoint answers both now, and what it does depends on who is asking:
   *
   *   signed in      the university goes on their real shortlist and their
   *                  counsellor is told. That is what applying means here.
   *   not signed in  their details are taken and it becomes an enquiry with
   *                  the programme written on it, which a counsellor picks up
   *                  from the same book every other lead arrives in.
   *
   * A public university still needs a package — the quota is counted here, in
   * universities, the same way the package card counts it. A private one never
   * does, whoever is asking.
   */
  route('POST', '/api/apply', async (req, res, s) => {
    /* Go-live spam test (3 Nov): the one public form the guard did not
       cover. A script with no browser, no page token and a made-up address
       on every request filed a lead and sent two emails per call. The same
       rule as every other form: a person, from a page, not instantly. */
    if (!(s && s.role === 'student') && await guardForm(req, res)) return true;
    const b = await readJson(req);
    const p = lookup(String(b.id || ''));
    if (!p) return json(res, 404, { error: 'No such programme' });

    if (s && s.role === 'student') {
      if (p.isPublic) {
        const earned = db.ordersFor(s.id)
          .filter(o => UNLOCKS.has(o.status));
        const quota = earned.reduce((n, o) => Math.max(n, Number(o.public_unis || 0)), 0);
        const list = db.getShortlist(s.id);
        const already = list.some(x => String(x.prog_id) === String(p.id));
        /* Counted in universities, not rows: a second course at a university
           already on the list costs nothing, exactly as the package says. */
        const unis = new Set(list.filter(x => x.is_public).map(x => x.university));
        if (!already && !unis.has(p.university) && unis.size >= quota) {
          return json(res, 402, {
            error: quota
              ? 'Your package covers ' + quota + ' public universit'
                + (quota === 1 ? 'y' : 'ies') + ', and they are all on your list. '
                + 'Your counsellor can swap one, or a larger package adds more.'
              : 'Public universities are covered by a package. Private ones are free '
                + 'to apply to and always will be.',
            needsPackage: true,
          });
        }
      }
      const had = db.getShortlist(s.id).some(x => String(x.prog_id) === String(p.id));
      /* Patch 232 (owner, 2 Nov): "he can add as many private universities as
         he wants — up to 15". Counted in universities: a second course at one
         already on the list is free. Public ones are counted by the package. */
      if (!p.isPublic && !had) {
        const PRIVATE_CAP = 15;
        const mine = db.getShortlist(s.id).filter(x => !x.is_public);
        const unis = new Set(mine.map(x => x.university));
        if (!unis.has(p.university) && unis.size >= PRIVATE_CAP) {
          return json(res, 409, {
            error: 'You have ' + PRIVATE_CAP + ' private universities on your list, which is the most we file. '
              + 'Remove one on My Programs, or ask your counsellor to swap it.',
            atCap: true,
          });
        }
      }
      db.addShortlist(s.id, p, 'student');
      if (!had) {
        /* Round 178: a MESSAGE, not a notice — a request from a person that
           the counsellor has to answer, so it raises the unread count and the
           waiting-for-reply alert. */
        db.addMessage(s.id, 'me', 'I would like to apply to '
          + (p.university || '') + (p.program ? ' — ' + p.program : '') + '.');
        db.log(s.name, 'applied', (p.university || p.id));
      }
      return json(res, 200, {
        applied: true, signedIn: true, already: had,
        university: p.university, program: p.program,
        shortlist: stateFor(s).shortlist,
      });
    }

    /* Nobody signed in. Without contact details there is nothing to act on, so
       say so rather than storing an application against no one — the page asks
       for them and calls back. */
    const name = String(b.name || '').trim();
    const email = String(b.email || '').trim();
    const phone = String(b.phone || '').trim();
    if (!name || !email || !phone) {
      return json(res, 200, {
        needDetails: true, isPublic: !!p.isPublic,
        university: p.isPublic ? '' : p.university,
        program: p.isPublic ? '' : p.program,
      });
    }
    /* 3 Nov (pen + spam tests): this is a public form — it files a lead and
       sends two emails — and it was the one form the guard did not watch
       (the page-token check is above, for guests). Per person, per address
       and per contact — floodedForm, the enquiry form's rule — so a student
       on a spammer's phone network still applies. */
    if (floodedForm(req, res, 'apply', { email, phone, each: 15 })) return true;
    /* Round 169 (WEB-15): the contact form's name rule. */
    if (name.length > 100) return json(res, 422, { error: 'That name is too long — 100 characters at most.' });
    if (!/\p{L}/u.test(name)) return json(res, 422, { error: 'A name needs at least one letter.' });
    if (!validEmail(email)) return json(res, 422, { error: 'That email address is not valid' });
    if (!anyPhone(phone)) return json(res, 422, { error: 'That does not look like a mobile number \u2014 add the country code if you are outside India' });

    const where = (p.university || '') + (p.program ? ' — ' + p.program : '');
    const from = sourceOf(req, b);
    const record = {
      name, email, phone: storePhone(phone),
      destination: p.country || '',
      consent: b.consent || '',
      /* Patch 237: what they told the finder, so the counsellor calls knowing it. */
      note: 'Wants to apply: ' + where + (() => {
        const a = b.answers && typeof b.answers === 'object' ? b.answers : {};
        const bits = [a.g_level, a.g_field, a.d_cgpa ? 'CGPA ' + a.d_cgpa : '', a.e_test ? a.e_test + (a.e_score ? ' ' + a.e_score : '') : '',
          a.w_months ? a.w_months + ' months work' : '', a.g_intake].map(x => String(x || '').slice(0, 60)).filter(Boolean);
        return bits.length ? ' — ' + bits.join(' · ') : '';
      })(),
      source: from.source, campaign: from.campaign,
      sourcePage: pageOf(req, b) || '/', referrer: String(b.referrer || '').slice(0, 300),
    };
    /* Filed on this person's open lead if they have one (2 Oct). */
    const filed = db.fileEnquiry(record);
    const ref = enqRef(filed && filed.id);
    publicMail('office', Object.assign({ to: mail.office, replyTo: email },
      EMAILS.enquiryToOffice(Object.assign({ ref }, record))));
    publicMail('ack', Object.assign({ to: email },
      EMAILS.enquiryToStudent({ name, destination: record.destination, ref })));
    /* Go-live spam test (3 Nov): an application IS a lead — every phone in
       the office hears about it, combined when they come in a burst, exactly
       as the enquiry form's do (server/leadwatch.js). */
    leadArrived({ kind: 'form', row: filed, name });

    return json(res, 200, {
      applied: true, signedIn: false,
      university: p.university, program: p.program,
    });
  }, { open: true, soft: true });

  /* -------------------------------------------------------- applications */

  /* A student cannot move their own application forward.
   *
   * "The student can mark Documents Collected as Done, whereas the counsellor
   * is the one who verifies and marks it as done."
   *
   * Every stage on that tracker is something GLOVELS does — collect the
   * documents and check them, draft the application, file it, follow it up,
   * record what came back. A student who could set the stage was writing the
   * office's record of the office's own work, and "Submitted" is the one that
   * matters: their dashboard, their counsellor's list and the office's
   * counters would all say an application had been filed that had not.
   *
   * The buttons are gone from the screen. This is the endpoint, closed
   * separately, because a control being absent from a page is not the same
   * thing as a route refusing to do it — and the browser is not where a rule
   * about who may do what belongs.
   *
   * Going BACKWARDS is still allowed. It is the only correction available to
   * somebody who advanced a stage before this landed, it takes nothing away
   * from anybody, and a student cannot claim progress with it. */
  route('PUT', /^\/api\/applications\/(.+)$/, async (req, res, s, m) => {
    const b = await readJson(req);
    const progId = decodeURIComponent(m[1]);
    const want = Math.max(0, Math.min(4, Number(b.stage) || 0));
    const now = (db.getApplications(s.id) || [])
      .find(a => String(a.prog_id) === String(progId));
    const had = now ? Number(now.stage) || 0 : 0;
    if (want > had) {
      return json(res, 403, {
        error: 'Your counsellor moves an application on as each step is done — '
             + 'they are the one who checks the documents and files it. Send them '
             + 'a message if something is ready and they have not seen it yet.',
      });
    }
    /* And an outcome is the university's answer, arriving through the office.
       A student recording their own offer moves money, deadlines and the visa
       file behind it. */
    const outcome = now ? (now.outcome || '') : '';
    db.putApplication(s.id, progId, want, outcome, undefined, { name: s.name, role: 'student' });
    return json(res, 200, { ok: true, stage: want });
  });

  /* ----------------------------------------------------------- documents */

  route('POST', '/api/documents', async (req, res, s) => {
    /* oneFile, not its own copy of the parsing. This route had its own, and
       therefore did not have the size limit at all — the limit existed, it was
       tested, and the single route every student actually uploads through was
       the one that did not run it. An 11 MB scan was accepted and written to
       disk while the screen said 10 MB was the limit. */
    const parsed = await oneFile(req, res);
    if (!parsed) return undefined;
    const asked = String(parsed.fields.key || '').trim();
    const key = asked.replace(/[^a-z0-9_-]/gi, '');
    if (!key) return json(res, 400, { error: 'Missing file or key' });

    /* THE FILES THAT BELONG TO AN APPLICATION ARE THE OFFICE'S RECORD.
     *
     * The screenshot proving we filed on the 14th, and the letter the
     * university sent back. A student uploading either would be writing our
     * evidence that we did our job — and the staff route that puts them there
     * is behind caseworkOnly for that reason.
     *
     * Refused on the RAW key, before the sanitiser above has had its way with
     * it. `app:x:proof` loses its colons to that regex and lands as
     * `appxproof`, which the check below happens to refuse — so this rule was
     * already being enforced, by accident, by a character class written for
     * something else. Anybody widening that regex to allow a colon would have
     * opened this route without knowing it existed. */
    if (/^app:/i.test(asked)) {
      return json(res, 403, {
        error: 'Submission screenshots and decision letters are added by your '
             + 'counsellor — they are our record of filing your application.',
      });
    }
    /* And a slot no screen will ever draw. The staff route has refused an
       invented key since the document sets went in; this one — the route every
       student actually uploads through — accepted anything the sanitiser left
       behind, and a typo in a key made a file that existed and was invisible. */
    if (!DOCSLOTS.known(key)) {
      return json(res, 422, {
        error: 'There is no document slot called "' + key + '".',
        slots: DOCSLOTS.ALL,
      });
    }
    const slotBad = slotRefuses(key, parsed.file.filename);
    if (slotBad) return json(res, 415, { error: slotBad });
    const full = storageRefuses(s.id, parsed.file.data.length);
    if (full) return json(res, 429, { error: full, storage: true });

    const dir = path.join(uploadDir, String(s.id));
    fs.mkdirSync(dir, { recursive: true });
    const ext = (path.extname(parsed.file.filename) || '').slice(0, 10).replace(/[^.a-z0-9]/gi, '');
    const stored = key + '-' + Date.now() + ext;
    fs.writeFileSync(path.join(dir, stored), parsed.file.data);

    /* A SLOT HOLDS A SET NOW, so this ADDS rather than replaces.
     *
     * "Add multi doc upload option for English tests, semester mark sheets,
     * GRE/GMAT etc." Eight semester marksheets are eight files, and telling a
     * student to merge them into one PDF first is asking them to do a job with
     * software they do not have.
     *
     * `replace=yes` keeps the old behaviour for the screens that mean it — a
     * passport is one document and a second one is a correction, not a second
     * page. The card says which it is doing. */
    /* Patch 172 (STU-05 kept): never over an ACCEPTED document — the verified
       copy is the counsellor's to replace. The new file joins the set instead,
       and the counsellor sees it arrive. */
    const acceptedHere = db.docsInKey(s.id, key).some(r => String(r.status) === 'ok' || String(r.verdict || '') === 'ok')
      && key !== 'other';
    if (!acceptedHere && /^(y|yes|1|true)$/i.test(String(parsed.fields.replace || ''))) {
      /* Replacing removes the previous files rather than leaving them on disk:
         these are passport scans, not build artifacts. */
      for (const prev of db.docsInKey(s.id, key)) {
        try { fs.unlinkSync(path.join(dir, prev.stored_name)); } catch (e) {}
      }
      db.removeDocument(s.id, key);
    }
    /* A new file puts the whole slot back in front of the counsellor. Adding a
       ninth marksheet to a set they already accepted has to be looked at
       again — otherwise "accepted" means "accepted as it was last week". */
    /* 'student' explicitly, though it is also the default. This is THE route a
       student uploads through, and the one line that decides they may take
       their own file away again should say so rather than rely on a default
       somebody could change. */
    db.addDocument(s.id, key, parsed.file.filename, stored, parsed.file.data.length,
      'student');
    /* Patch 177 (item 4): the new row arrives 'wait' on its own; nothing is
       written on the other files. A document with a verified copy keeps it
       (the new file is "In review" beside it); one that was waiting for a
       scan reads as in review again because a file in review is now in it. */
    /* Patch 172 (N17-02): the counsellor's open Documents list refreshes
       itself — the same live stream the messages use. */
    try { live.toThreadStaff(s.id, s.counsellor_id, 'documents', { studentId: s.id, key }); } catch (e) { /* the poll catches it */ }
    return json(res, 200, { docs: stateFor(s).docs });
  });

  /* Remove ONE file, or the whole slot.
   *
   * /api/documents/<key>      — the slot and everything in it, as before.
   * /api/documents/file/<id>  — one file out of a set, leaving the rest.
   *
   * The id route is first because the key route's pattern would swallow it. */
  route('DELETE', /^\/api\/documents\/file\/(\d+)$/, async (req, res, s, m) => {
    const rec = db.docById(s.id, Number(m[1]));
    /* Resolved from the SESSION and the id together, so an id from another
       student's file finds nothing rather than deleting it. */
    /* Patch 172: a file the counsellor took out of the slot is not theirs to
       reach any more (it is kept for the record). */
    if (!rec || /^removed:/.test(String(rec.doc_key))) return json(res, 404, { error: 'Not found' });
    if (notTheirs(rec)) return refuseAppFile(res);
    /* Patch 172 (N17-02): the file the counsellor accepted is the verified
       copy, even after a newer file put the slot back in review. */
    if (String(s.role || 'student') === 'student' && String(rec.verdict || '') === 'ok'
        && String(rec.doc_key) !== 'other') {
      return json(res, 409, { error: 'This file is the copy your counsellor accepted. Ask your counsellor to replace it.', accepted: true });
    }
    /* Patch 169 (STU-05): an ACCEPTED document is the counsellor's verified
       copy. A student cannot delete it — they ask for it to be replaced. */
    /* Not the catch-all "Other documents" slot: it holds anything, its status
       is set by whatever the office last added, and a student's own spare
       files in it stay theirs to take off. */
    /* Round 175: a file that fails today's checks is not the accepted copy,
       whatever the slot says — the student may take it off. */
    if (String(s.role || 'student') === 'student' && String(rec.status) === 'ok' && !FILECHECK.fails(rec.doc_key, rec)
        && String(rec.doc_key) !== 'other' && DOCSLOTS.known(rec.doc_key) && !DOCSLOTS.APP_FILE.test(String(rec.doc_key))) {
      return json(res, 409, { error: 'This document has been accepted by your counsellor. Ask your counsellor to replace it.', accepted: true });
    }
    try { fs.unlinkSync(path.join(uploadDir, String(s.id), rec.stored_name)); } catch (e) {}
    db.removeDocFile(s.id, rec.id);
    try { live.toThreadStaff(s.id, s.counsellor_id, 'documents', { studentId: s.id, key: rec.doc_key }); } catch (e) { /* the poll catches it */ }
    return json(res, 200, { docs: stateFor(s).docs });
  });

  route('DELETE', /^\/api\/documents\/(.+)$/, async (req, res, s, m) => {
    const key = decodeURIComponent(m[1]);
    /* Patch 172: the files a counsellor took out are kept, not the student's to clear. */
    if (/^removed:/.test(key)) return json(res, 404, { error: 'Not found' });
    /* CLEARING A SLOT CLEARS THE STUDENT'S OWN FILES IN IT, and leaves
       anything the office put there.
       *
       * A slot holds a set now, and a set can be mixed: three marksheets the
       * student uploaded and a fourth their counsellor had on email. Refusing
       * the whole clear because one file is ours would leave them unable to
       * remove their own; clearing the lot would let one press delete ours.
       * So it removes what is theirs and says how many it left behind. */
    const all = db.docsInKey(s.id, key);
    const mine = all.filter(r => !notTheirs(r));
    if (!mine.length) {
      return all.length ? refuseAppFile(res) : json(res, 404, { error: 'Not found' });
    }
    /* Patch 169 (STU-05): not on an accepted document — see the file route. */
    if (String(s.role || 'student') === 'student' && all.some(r => String(r.status) === 'ok' || String(r.verdict || '') === 'ok')
        && String(key) !== 'other' && DOCSLOTS.known(key) && !DOCSLOTS.APP_FILE.test(String(key))) {
      return json(res, 409, { error: 'This document has been accepted by your counsellor. Ask your counsellor to replace it.', accepted: true });
    }
    for (const rec of mine) {
      try { fs.unlinkSync(path.join(uploadDir, String(s.id), rec.stored_name)); } catch (e) {}
      db.removeDocFile(s.id, rec.id);
    }
    return json(res, 200, { docs: stateFor(s).docs, kept: all.length - mine.length });
  });

  /* THERE IS NO STUDENT ROUTE THAT VERIFIES A DOCUMENT, and there was.
   *
   * It carried the note "PROD: this belongs on the counsellor's screen, not the
   * student's" — a thing left to be done later, which then shipped, and which
   * the student's own Documents screen offered as a link called "Simulate
   * counsellor verification". It worked. One press moved every waiting file to
   * verified.
   *
   * Verified is not decoration. The same screen defines it: a file is verified
   * once a counsellor has opened it and confirmed it is readable, current and
   * matches the profile — and it is what the visa appointment and the
   * university application are gated on. A student marking their own files
   * verified removes the only signal on the site that says somebody looked.
   *
   * The counsellor's route is POST /api/staff/student/:id/document/:key, which
   * is behind caseworkOnly and checks canSee. That is the whole of it. This
   * path is gone rather than refusing, because nothing legitimate ever called
   * it: the button was the only caller and it went in the same patch. */

  /* Serves a student their own file back, and nobody else's — the path is
     built from the session, so an id in the URL cannot reach another student. */
  /* One file by its own id, when a slot holds several. Ahead of the key route
     because that pattern would otherwise swallow "file/12". */
  route('GET', /^\/api\/documents\/file\/(\d+)$/, async (req, res, s, m) => {
    const rec = db.docById(s.id, Number(m[1]));
    if (!rec || /^removed:/.test(String(rec.doc_key))) return json(res, 404, { error: 'Not found' });
    const file = path.join(uploadDir, String(s.id), rec.stored_name);
    if (!fs.existsSync(file)) return json(res, 404, { error: 'Not found' });
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': disposition(rec.filename),
      'Cache-Control': 'no-store',
    });
    return fs.createReadStream(file).pipe(res);
  });

  /* Patch 172 (N17-02): one file of one document — /api/documents/<key>/file/<id>
     serves THAT file, not the newest, and only when it is in that slot. */
  route('GET', /^\/api\/documents\/([^/]+)\/file\/(\d+)$/, async (req, res, s, m) => {
    let key = String(m[1]);
    try { key = decodeURIComponent(key); } catch (e) { /* as sent */ }
    const rec = db.docById(s.id, Number(m[2]));
    if (!rec || String(rec.doc_key) !== key) return json(res, 404, { error: 'Not found' });
    const file = path.join(uploadDir, String(s.id), rec.stored_name);
    if (!fs.existsSync(file)) return json(res, 404, { error: 'Not found' });
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': disposition(rec.filename),
      'Cache-Control': 'no-store',
    });
    return fs.createReadStream(file).pipe(res);
  });

  route('GET', /^\/api\/documents\/(.+)\/file$/, async (req, res, s, m) => {
    const rec = /^removed:/.test(decodeURIComponent(m[1])) ? null : db.docByKey(s.id, decodeURIComponent(m[1]));
    if (!rec) return json(res, 404, { error: 'Not found' });
    const file = path.join(uploadDir, String(s.id), rec.stored_name);
    if (!fs.existsSync(file)) return json(res, 404, { error: 'Not found' });
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': disposition(rec.filename),
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(file).pipe(res);
  });

  /* ------------------------------------------------------------ messages */

  /*
   * A file, sent in the conversation.
   *
   * It lands on the student's own file at the same moment — same upload, same
   * folder, visible on the Documents screen and in the counsellor's list. The
   * message is the announcement; the document is the thing.
   */
  route('POST', '/api/messages/attach', async (req, res, s) => {
    const parsed = await oneFile(req, res);
    if (!parsed) return true;
    const full = storageRefuses(s.id, parsed.file.data.length);
    if (full) return json(res, 429, { error: full, storage: true });
    const key = storeAttachment(s.id, parsed.file, 'me');
    const note = String(parsed.fields.body || '').slice(0, 400);
    db.addMessage(s.id, 'me', note || 'Sent ' + parsed.file.filename, key);

    const msgs = stateFor(s).msgs;
    const last = msgs[msgs.length - 1];
    live.toThread(s.id, s.counsellor_id, 'message', {
      studentId: s.id, studentName: s.name, msg: last,
    });
    return json(res, 200, { msgs, docs: stateFor(s).docs });
  });

  route('POST', '/api/messages', async (req, res, s) => {
    const b = await readJson(req);
    /* Only spaces is nothing to send (round 30 Sep) — it showed as an empty bubble. */
    /* CNS-07 (3): 5,000 characters, refused rather than cut — the box says
       the same, and a message cut silently is a message half-sent. */
    if (String(b.body || '').length > MSG_MAX) return json(res, 422, { error: msgTooLong(String(b.body).length) });
    const body = String(b.body || '').trim() ? String(b.body).slice(0, MSG_MAX) : '';
    const file = String(b.file || '').slice(0, 200);
    if (!body && !file) return json(res, 422, { error: 'Nothing to send' });

    db.addMessage(s.id, 'me', body, file);
    const msgs = stateFor(s).msgs;
    const last = msgs[msgs.length - 1];

    /* Push it to the counsellor's open workspace immediately. This is the whole
       point of the change: a message that needs a refresh to appear is not a
       conversation, it is a form. */
    live.toThread(s.id, s.counsellor_id, 'message', {
      studentId: s.id, studentName: s.name, msg: last,
    });

    /* Nobody watching means it has to leave the building, or it waits until
       somebody happens to log in. Online, the push already did the job and an
       email as well would just be noise. */
    const counsellor = s.counsellor_id ? db.studentById(s.counsellor_id) : null;
    const target = counsellor || db.staffByRole('admin')[0] || null;
    if (target && !live.isOnline('staff', target.id)) {
      /* The phone first. It is the one that arrives in seconds and the one
         somebody is actually looking at; the email is the record and the
         fallback for a device that never registered. Tagged per student so a
         run of five messages replaces itself rather than stacking. */
      if (push) {
        push.toStaff(target.id, {
          title: s.name,
          body: body || ('Sent a file: ' + file),
          url: (siteUrl || '') + '/counsellor?student=' + s.id,
          tag: 'student-' + s.id,
        }).catch(() => {});
      }
      notify.notify({
        to: target.email,
        phone: target.phone,
        email: EMAILS.newStudentMessage({
          studentName: s.name, studentEmail: s.email,
          body: body || ('Sent a file: ' + file), siteUrl,
        }),
        whatsapp: { text: `New Glovels message from ${s.name}: "${String(body).slice(0, 120)}"` },
      }).catch(() => {});
    }

    return json(res, 200, { msgs });
  });

  /* Reading the thread clears the student's unread count. */
  route('POST', '/api/messages/read', async (req, res, s) => {
    db.markRead(s.id, 'student');
    return json(res, 200, { unread: 0 });
  });

  /* -------------------------------------------------------- scholarships */

  route('PUT', /^\/api\/scholarships\/(.+)$/, async (req, res, s, m) => {
    const b = await readJson(req);
    const id = decodeURIComponent(m[1]);
    if (b.saved) db.saveScholarship(s.id, id); else db.unsaveScholarship(s.id, id);
    return json(res, 200, { saved: db.getSaved(s.id) });
  });

  /* -------------------------------------------------------------- orders */

  /*
   * An order.
   *
   * Two shapes arrive here, and until now only one of them existed. A package
   * has always come through as an id the server prices. The a-la-carte services
   * — the grid a visitor ticks their way down — went to the enquiry endpoint as
   * a line of text with a reference the BROWSER made up, so nothing was ever
   * recorded against the student: they paid for four services and signed in to
   * an empty dashboard.
   *
   * Both now make an order. The rule is the same for both and it is the only
   * rule that matters here: the browser sends ids, the server decides what they
   * cost. An `amount` in the request is ignored, and there is a test named for
   * that.
   */
  const SERVICES_OF = () => (content ? content.serviceList() : {});

  /*
   * What the student accepted, recorded so it can be shown back to them.
   *
   * "They ticked a box" is evidence of nothing a year later, when the terms
   * have been reworded twice and nobody can say which version was on the
   * screen. So the record carries the words that were actually shown, the
   * package's own terms in full as they read that day, and a fingerprint of
   * each legal page — which is what makes "this is what you accepted" a
   * statement rather than an assertion.
   *
   * Built HERE, from our own copies. Nothing the browser sends about what it
   * displayed is trusted: a page that reported its own consent wording could
   * report anything.
   */
  const fingerprint = text => crypto.createHash('sha256')
    .update(String(text == null ? '' : text), 'utf8').digest('hex').slice(0, 16);

  const pageFingerprint = name => {
    try {
      const f = path.join(__dirname, '..', name + '.html');
      const html = fs.readFileSync(f, 'utf8');
      /* The readable part only. The head carries a build time and the footer a
         year, and hashing those would make every page look edited every time
         anything at all was rebuilt. */
      const m = /<main[\s\S]*?<\/main>/i.exec(html) || /<body[\s\S]*<\/body>/i.exec(html);
      return fingerprint((m ? m[0] : html).replace(/\s+/g, ' '));
    } catch (e) { return ''; }
  };

  /*
   * The sentence somebody actually ticks.
   *
   * Every order carries the base line, whatever was bought — a package with no
   * pledge of its own is still sold under the Terms and the Refund policy, and
   * an order with no acceptance recorded against it is exactly the one that
   * gets argued about. A package that makes its own promise adds its sentence
   * to it rather than replacing it.
   */
  const baseAcceptance = () => {
    try {
      const block_ = content && content.get('packages');
      if (block_ && block_.acceptance) return block_.acceptance;
    } catch (e) { /* content not loaded */ }
    return 'I have read and accept the Terms of Service, the Refund & Cancellation '
         + 'policy and the Privacy policy.';
  };

  const acceptanceLine = pkg => {
    const own = pkg ? String(pkg.consent || '').trim() : '';
    return own ? baseAcceptance() + ' ' + own : baseAcceptance();
  };

  function acceptanceRecord({ req, line, pkg, name, email }) {
    let legal = {};
    try { legal = (content && content.get('legal')) || {}; } catch (e) { /* stubs */ }
    let packageTerms = '';
    if (pkg && pkg.id) {
      try {
        const block_ = content && content.get('packages');
        const row = ((block_ && block_.items) || []).find(x => x.id === pkg.id);
        packageTerms = (row && row.terms) || '';
      } catch (e) { /* none authored */ }
    }
    return {
      at: new Date().toISOString(),
      ip: clientIp(req),
      /* Their own browser, because "somebody with my email did it" is the first
         thing a disputed charge says. */
      agent: String(req.headers['user-agent'] || '').slice(0, 200),
      name, email,
      line,
      packageTerms,
      entity: legal.entity || '',
      effective: legal.effective || '',
      docs: [
        { name: 'Terms of Service', url: '/terms', sha256: pageFingerprint('terms') },
        { name: 'Refund & Cancellation policy', url: '/refunds', sha256: pageFingerprint('refunds') },
        { name: 'Privacy policy', url: '/privacy', sha256: pageFingerprint('privacy') },
      ].filter(d => d.sha256),
      packageTermsSha256: packageTerms ? fingerprint(packageTerms) : '',
    };
  }

  /*
   * Money arriving against an order that is being paid in parts.
   *
   * One place, because there are three ways it can arrive — the browser coming
   * back from the card sheet, the gateway's webhook, and a counsellor writing
   * down a bank transfer — and three copies of "mark it paid and work out
   * whether that was the last one" is how a student ends up owing nothing and
   * still being chased.
   */
  const planOf = order => {
    try { return order.plan ? JSON.parse(order.plan) : null; } catch (e) { return null; }
  };

  /*
   * Patch 197: "you can see your universities within seconds of paying."
   * An order is `awaiting` while a gateway collects, and an awaiting order
   * unlocks nothing — so the checkout's delivery found nothing owed, and the
   * universities only arrived the next time the student saved their profile.
   * The moment a payment is recorded (Razorpay handback or webhook, Stripe
   * return or webhook) the shortlist is delivered.
   */
  function recordPayment(order, paymentId, which, via, req) {
    const done = recordPayment0(order, paymentId, which, via);
    try {
      const st = order.student_id ? db.studentById(order.student_id) : null;
      if (st) done.matched = deliverMatches(st);
    } catch (e) { /* the payment stands; the dashboard can still re-run it */ }
    /* Patch 267: the purchase, from the server — so an ad is credited even
       when the browser never came back from the gateway. */
    try {
      const st = order.student_id ? db.studentById(order.student_id) : null;
      metaEvent(req || null, 'Purchase', 'purchase-' + order.reference,
        { email: order.email || (st && st.email), phone: order.phone || (st && st.phone) },
        { value: Math.round(Number(order.gross_paise || 0) / 100), currency: 'INR', contentName: order.package || '' });
    } catch (e) { /* likewise */ }
    return done;
  }
  function recordPayment0(order, paymentId, which, via) {
    const plan = planOf(order);
    /* 8 Oct (F2): the gateway's money goes in the same ledger as the office's,
       so GET /api/staff/order/:ref lists a card payment beside a bank
       transfer. */
    const ledger = paise => {
      try {
        db.addPayment({ orderRef: order.reference, studentId: order.student_id, paise,
          at: new Date().toISOString(), method: 'card', reference: paymentId || '',
          note: via || 'Razorpay', byStaff: String(via || 'Razorpay').toLowerCase(), kind: 'payment', partN: null });
      } catch (e) { /* the order is marked paid either way */ }
    };
    if (!plan) {
      /* Paid in one go: the order is simply paid. */
      db.setOrderPaid(order.reference, paymentId || '');
      ledger(Number(order.gross_paise || 0));
      return { status: 'paid', plan: null, outstanding: 0 };
    }
    const part = which
      ? plan.find(p => Number(p.n) === Number(which) && p.status !== 'paid')
      : PLANS.nextDue(plan);
    if (part) {
      part.status = 'paid';
      part.paidAt = new Date().toISOString();
      part.method = 'card';
      if (paymentId) part.paymentId = String(paymentId).slice(0, 60);
      ledger(Number(part.paise || 0) - Math.max(0, Number(part.partPaise || 0)));
      part.partPaise = Number(part.paise || 0);
    }
    const got = PLANS.collected(plan);
    const left = PLANS.outstanding(plan);
    db.setOrderPlan(order.reference, plan, got);
    /* `part` is a status of its own. It is not `paid` — money is still owed —
       and it is not `owing`, which would read as nothing having arrived. The
       entitlement treats it like a paid order, because the work has started. */
    if (left <= 0) db.setOrderPaid(order.reference, paymentId || '');
    else db.setOrderStatus(order.reference, 'part');
    return { status: left <= 0 ? 'paid' : 'part', plan, outstanding: left, collected: got };
  }

  /*
   * What is in the basket: the package (if any) and the services, priced from
   * OUR catalogue. Shared by the public checkout and by the office making an
   * order on a student's file (F2), so the two can never price a thing
   * differently.
   */
  /* `opts.quote` (patch 177, item 18): the OFFICE's order route only — an
     administrator may book a service priced "on request" at the price they
     quoted ({id, priceInr}). The public checkout never passes it, so a
     browser cannot name its own price. */
  /* Patch 190: an export sale is one paid in a foreign currency we take. */
  /* Patch 209: EU VAT — on, at 19%, unless the office changes it. */
  const euVatSettings = () => Object.assign({ on: true, rate: 19 }, db.content('euVat') || {});
  const chosenCountry = req => { const m = String(req.headers.cookie || '').match(/(?:^|;\s*)glv_country=([A-Z]{2})/); return m ? m[1] : ''; };
  function euVatFor(req, exportSale) {
    const v = euVatSettings();
    if (!v.on || !exportSale) return null;
    const g = String(geoFor(req).country || '').toUpperCase();
    if (g === 'IN') return null;
    return EU27.has(g) || EU27.has(chosenCountry(req)) ? { rate: Number(v.rate) || 19 } : null;
  }
  function withVat(basket, rate) {
    const k = 1 + rate / 100;
    const items = (basket.items || []).map(x => Object.assign({}, x, { paise: Math.round(Number(x.paise || 0) * k) }));
    return Object.assign({}, basket, { items, gross: Math.round(Number(basket.gross || 0) * k), vatRate: rate });
  }
  const isExport = currency => {
    const c = String(currency || '').toUpperCase();
    return !!c && c !== 'INR' && FX.currencies().includes(c);
  };

  /* 3 Nov (pen test): a price list is a plain object, and a plain object
     answers to "constructor", "toString" and "__proto__" as well as to its
     own keys. packageId "constructor" made an order (and an account) for a
     package called "Object" at a null price; "__proto__" was a 500. Only a
     key the list itself carries is a package or a service. */
  const own = (map, key) => (map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined);
  function basketFrom(b, opts) {
    const pkg = b.packageId ? own(PACKAGES(), String(b.packageId)) : null;
    if (b.packageId && !pkg) return { error: 'No such package', code: 400 };

    /* Services: [{id, level}] or plain ids. Anything not on the list today is
       dropped rather than guessed at — a service that has been retired must not
       be sellable through a stale page. */
    const catalogue = SERVICES_OF();
    const asked = Array.isArray(b.services) ? b.services.slice(0, 30) : [];
    const items = [];
    asked.forEach(raw => {
      const id = String((raw && raw.id) || raw || '').trim();
      const svc = own(catalogue, id);
      if (!svc || items.some(x => x.id === id)) return;
      const wanted = String((raw && raw.level) || '').trim();
      const codes = Object.keys(svc.levels || {});
      /* A level is only honoured if this service HAS that level. "B2 at the A1
         price" is exactly what a hand-rolled request would try. */
      const level = codes.length ? (own(svc.levels, wanted) != null ? wanted : codes[0]) : '';
      const quoted = opts && opts.quote && !level && !svc.isFree && !(svc.paise > 0)
        ? Math.max(0, Math.min(9999999, Math.round(Number((raw && raw.priceInr) || 0)))) : 0;
      items.push({
        id, name: svc.name, level,
        paise: level ? svc.levels[level] * 100 : quoted ? quoted * 100 : svc.paise,
        quoted: !!quoted,
        ai: svc.ai || '',
        isFree: !!svc.isFree,
        perLevel: codes.length > 0,
      });
    });

    if (!pkg && !items.length) return { error: 'Nothing was selected', code: 400 };
    /* Patch 177 (item 18): NO ₹0 ORDER FOR SOMETHING THAT IS NOT FREE. A
       service priced "on request" / "insurer's rates" has priceInr 0 and no
       free flag; a language course is priced per level. Either used to make
       an order that read "owing · ₹0 to collect". Only a service marked free
       (Book Counselling, the loan and forex help) may be ordered at ₹0. */
    const unpriced = items.find(x => !x.isFree && Number(x.paise || 0) <= 0);
    if (unpriced) {
      return { code: 422, error: unpriced.perLevel
        ? 'This service is priced per level — pick a level to book it.'
        : 'This service is priced on request — book a counselling call and we will quote it.',
        unpriced: unpriced.id, perLevel: unpriced.perLevel };
    }

    const gross = (pkg ? pkg.paise : 0) + items.reduce((t, x) => t + x.paise, 0);
    /* What the order is CALLED. A package keeps its name; a basket of services
       is named by what is in it, because "Order GLV-4821" on a dashboard tells
       a student nothing about what they bought. */
    const label = pkg ? pkg.name
      : items.length === 1 ? items[0].name
      : items.length + ' services';
    return { pkg, items, gross, label };
  }

  /*
   * The order row itself, from a priced basket. The schedule is worked out
   * here, from our own price and our own phases — a browser asking to pay ₹1
   * of ₹74,999 "in parts" is asking for the schedule to come from the
   * request, and it does not.
   */
  /* FIX (3 Nov e2e run): a four-digit reference has 9,000 values and the
     column is UNIQUE, so the birthday problem bit on the 150th order of the
     simulation — INSERT failed with "UNIQUE constraint failed:
     orders.reference" and the buyer saw "Something went wrong on the
     server" at the checkout. At the live site's volume a collision was a
     matter of weeks. A reference is checked against the book before it is
     used; when the short ones run thin, longer ones are drawn. */
  const newReference = () => {
    for (let i = 0; i < 25; i++) {
      const r = 'GLV-' + crypto.randomInt(1000, 9999);
      if (!db.orderByReference(r)) return r;
    }
    for (;;) {
      const r = 'GLV-' + crypto.randomInt(10000, 9999999);
      if (!db.orderByReference(r)) return r;
    }
  };
  function placeOrder({ basket, name, email, phone, studentId, status, payIn, accepted, reference }) {
    const { pkg, items, gross, label } = basket;
    reference = reference || newReference();
    /* Packages and baskets of services alike — the rule is the price, not what
       was bought. A student buying four services for ₹32,000 is in exactly the
       position the rule exists for. */
    const canSplit = PLANS.allowed(gross);
    const inParts = canSplit && payIn === 'parts';
    const plan = inParts ? PLANS.split(gross, pkg, Date.now()) : null;
    /* The gateway collects the first part, not the total. This is the number
       that has to be right: charging the full amount and calling it an
       instalment is the worst possible version of this feature. */
    const chargeNow = plan ? plan[0].paise : gross;
    const order = db.addOrder({
      plan,
      studentId: studentId || null, reference, package: label,
      /* The id as well as the name. The name is editable on the Home page
         screen; what a student is owed is not. */
      packageId: pkg ? pkg.id : '',
      publicUnis: pkg ? pkg.publicUnis : 0, grossPaise: gross, name, email, phone,
      /* Patch 177 (item 18): nothing to collect on a free basket — it is
         settled the moment it is placed, never "owing · ₹0 to collect". */
      status: gross > 0 ? status : 'paid', kind: pkg ? 'package' : 'services',
      items: items.map(x => ({ id: x.id, name: x.name, level: x.level, paise: x.paise })),
      accepted,
    });
    return { order, reference, plan, chargeNow, canSplit, gross, label, pkg, items };
  }

  /*
   * 8 Oct (F1): WHOSE ORDER THIS IS.
   *
   * An order's student_id is a STUDENT's id. The checkout used to attach the
   * order to whoever was signed in, so a partner, an administrator or a
   * counsellor placing a test order from the public site put it on their own
   * account. Now: a signed-in student takes their own order; otherwise the
   * buyer's email is matched to an existing student, and failing that a
   * student account is made from the buyer details (the path a signed-out
   * guest always took). A staff account is never linked — if the email IS a
   * staff address, the order stays a guest order.
   *
   * Returns { buyer, created, newSession } — `newSession` is true only when
   * nobody was signed in and the account was made here, which is the one
   * case the browser should be signed in to it.
   */
  function buyerFor({ who, name, email, phone, reference }) {
    if (who && who.role === 'student') return { buyer: who, created: null, newSession: false };
    const existing = db.studentByEmail(email);
    if (existing && existing.role === 'student') {
      return { buyer: existing, created: null, newSession: false };
    }
    if (existing) {
      /* A staff address. There is no student to make and no staff account to
         link, so the order waits for its account like any guest order. */
      db.log('system', 'order left unlinked',
        reference + ' — ' + email + ' is a ' + existing.role + ' account, not a student');
      return { buyer: null, created: null, newSession: false };
    }
    /* A password nobody will ever use or see. The account is unusable until
       the set-password link is followed, which is the point — there is no
       weak default sitting on it. */
    const salt = newSalt();
    const temp = newPassword();
    const created = db.createStudent(email, name, storePhone(phone),
      hashPassword(temp, salt), salt);
    db.setMustChange(created.id, true);
    db.claimOrders(created.id, email);
    /* The welcome messages are seeded by the caller once the order is on the
       account — they read the entitlement, and an account seeded before its
       ₹99 order exists reads as a counsellor's client. */

    /* Both ways in, because they fail differently. The password is what a
       counsellor reads out when a student phones to say nothing arrived; the
       link is what works when they have forgotten it. Neither survives first
       use — the account demands its own password either way. */
    const invite = newToken();
    /* Days, not the 30 minutes a forgotten password gets. This one is an
       invitation — it may sit unread over a weekend, and a student coming
       back to a dead link after paying is the worst version of this. */
    db.createReset(invite, created.id, 60 * 24 * 7);
    mail.send(Object.assign({ to: created.email }, EMAILS.credentials({
      name: created.name, email: created.email, password: temp, siteUrl,
      role: 'student', madeBy: who ? who.name : '',
    }))).catch(() => {});
    db.log(who ? who.name : 'system', 'Account created at checkout', email + ' — ' + reference
      + (who ? ' (order placed by ' + who.role + ' ' + who.email + ')' : ''));
    return { buyer: db.studentById(created.id), created, newSession: !who };
  }

  route('POST', '/api/orders', async (req, res) => {
    const b = await readJson(req);

    const basket0 = basketFrom(b);
    if (basket0.error) return json(res, basket0.code, { error: basket0.error });
    /* Patch 190/192 (owner): a buyer abroad paying in their own currency is
       an export of services — zero-rated: the order is marked as an export
       and carries no GST. The price itself does not change. Paying in rupees
       is an Indian sale, GST included, as before. */
    /* Not for a buyer whose connection is in India: paying in dollars from
       Hyderabad is still an Indian sale, GST included. */
    const exportSale = isExport(b.currency) && geoFor(req).country !== 'IN';
    /* Patch 192 (owner): the PRICE is the same for everyone — an export sale
       is not cheaper; the whole amount is simply revenue with no GST in it. */
    /* Patch 209 (owner, 1 Nov): "add 19% to the existing prices and show for
       EU". A buyer in the EU — by their connection, or the country they chose
       — paying in a foreign currency pays the price plus VAT. Every part of a
       plan is a share of the total, so the VAT is in each part too. */
    const vat = euVatFor(req, exportSale);
    const basket = vat ? withVat(basket0, vat.rate) : basket0;
    const { pkg, items, gross, label } = basket;

    /* ADM-06 / STU-07: a signed-in STUDENT buys as themselves. The order
       carries the account's name, email and mobile — whatever the form sent —
       so it is linked to the account and reads the same on every screen. A
       mobile the form sends is used only when the account has none. */
    const acct = (() => { const w = me(req); return w && w.role === 'student' ? w : null; })();
    /* Patch 185: a buyer anywhere — a mobile from any country, not only India. */
    const acctPhone = acct && anyPhone(String(acct.phone || '').trim()) ? String(acct.phone).trim() : '';
    const name = acct && String(acct.name || '').trim() ? String(acct.name).trim() : String(b.name || '').trim();
    const email = acct ? String(acct.email || '').trim().toLowerCase() : String(b.email || '').trim().toLowerCase();
    const phone = acctPhone || String(b.phone || '').trim();
    if (!name) return json(res, 422, { error: 'Tell us your name' });
    if (!validEmail(email)) return json(res, 422, { error: 'That email address is not valid' });
    if (!anyPhone(phone) && !(acct && !phone)) {
      return json(res, 422, { error: 'A mobile number, please — with the country code if you are outside India (e.g. +49 151 2345 6789)' });
    }

    /* Ten an hour. Somebody genuinely buying a package and then three services
       makes four in a minute; a script making orders forever creates accounts
       and sends email, which is the expensive kind of junk. */
    if (floodedBy(clientIp(req), 'order', 10, 60 * 60 * 1000)) return slowDown(res);

    /* Who is at the keyboard — which is not the same as whose order it is. */
    const who = me(req);
    const s = who && who.role === 'student' ? who : null;

    /*
     * `awaiting` when a gateway is going to collect, `owing` when a counsellor
     * is.
     *
     * It used to be `paid` in both cases, which was true of neither: nothing
     * was ever charged. Once Razorpay is on, marking an order paid at the
     * moment it is created would hand over the universities before a single
     * rupee had moved, to anybody who pressed the button and closed the tab.
     */
    /*
     * The terms, accepted before the money and recorded with it.
     *
     * The wording comes from OUR copy of the package, not from what the page
     * says it displayed — a browser that reports its own consent line could
     * report anything, and this is the part that has to hold up when somebody
     * disputes a charge. If a package carries a consent line and the tick is
     * not there, the order does not exist: refusing here rather than in the
     * page means a hand-rolled request cannot skip it either.
     */
    const consentLine = acceptanceLine(pkg);
    if (b.acceptedTerms !== true) {
      return json(res, 422, {
        error: 'Accept the terms shown before paying — we record what you accepted '
             + 'and show it back to you.',
        needsAcceptance: true, line: consentLine,
      });
    }
    const accepted = acceptanceRecord({ req, line: consentLine, pkg, name, email });

    /*
     * Paying in parts.
     *
     * Anything over ₹10,000 may be spread (placeOrder works the schedule out).
     */
    /* Patch 195: abroad → Stripe (Glovels UG); India → Razorpay. */
    const viaStripe = viaStripeFor(b.currency, req);
    const collecting = pay.enabled || viaStripe;
    /* Whose order this is — decided BEFORE the row is written, so the row
       never carries a staff id even for a moment. */
    const ref = newReference();
    const linked = buyerFor({ who, name, email, phone, reference: ref });
    const placed = placeOrder({
      basket, name, email, phone, reference: ref,
      studentId: linked.buyer ? linked.buyer.id : null,
      status: collecting ? 'awaiting' : 'owing',
      payIn: b.payIn, accepted,
    });
    const { order, reference, plan, chargeNow, canSplit } = placed;
    if (exportSale) { try { db.setOrderTaxMode(reference, vat ? 'eu-vat-' + vat.rate : 'export'); } catch (e) { /* receipt still says so */ } }
    /* Patch 237: the buyer's currency and residence, on the order itself. */
    /* The figure the buyer was shown — "£81", not "₹9,999" — kept for the
       receipt below. The card is charged in that currency; a receipt that
       names only the rupee price names a number the buyer never saw. */
    let local = null;
    try {
      const cur0 = String(b.currency || 'INR').toUpperCase();
      const res0 = /^[A-Z]{2}$/.test(String(b.residence || '').toUpperCase()) ? String(b.residence).toUpperCase() : '';
      const loc0 = cur0 !== 'INR' && FX.currencies().includes(cur0) ? inCurrency(gross, cur0) : null;
      if (loc0 && loc0.currency !== 'INR') local = { currency: loc0.currency, units: loc0.units };
      if (db.setOrderLocal) db.setOrderLocal(reference, loc0 ? loc0.currency : 'INR', loc0 ? loc0.amountMinor : gross, res0);
    } catch (e) { /* the order stands */ }
    if (linked.created) seedMessages(linked.created);
    if (linked.buyer && who && who.role !== 'student') {
      db.log(who.name, 'placed an order for a student',
        reference + ' \u2192 ' + linked.buyer.email + ' (signed in as ' + who.role + ')');
    }

    /* The gateway's own order, created from OUR total. The browser is handed an
       id and the public key id; the amount it displays comes from Razorpay,
       which got it from here, so there is no number in this flow that a page
       could have tampered with. */
    let rzp = null;
    let st = null;
    if (viaStripe && chargeNow > 0) {
      try {
        st = await stripeOrderFor({ req, reference, partN: plan ? plan[0].n : null, inrPaise: chargeNow,
          currency: b.currency, email, back: b.sourcePage,
          description: label + (plan ? ' — part 1 of ' + plan.length : '') });
      } catch (e) {
        /* Stripe refused (a currency it does not take, a bad minute): Razorpay
           takes it if it can, a counsellor otherwise. */
        db.log('system', 'Stripe session could not be created', reference + ': ' + e.message);
        if (!pay.enabled) db.setOrderStatus(reference, 'owing');
      }
    }
    if (!st && pay.enabled && chargeNow > 0) {
      try {
        rzp = await gatewayOrderFor({
          reference, partN: plan ? plan[0].n : null, inrPaise: chargeNow,
          currency: b.currency, receipt: reference,
          notes: { reference, email, package: label,
            part: plan ? '1 of ' + plan.length : 'in full' },
        });
      } catch (e) {
        /* The gateway is down or misconfigured. The order still exists and a
           counsellor can still collect — losing the sale because a third party
           had a bad minute would be the worse failure. */
        db.setOrderStatus(reference, 'owing');
        db.log('system', 'Razorpay order could not be created', reference + ': ' + e.message);
      }
    }

    /*
     * The account is made here, not asked for later.
     *
     * A guest used to finish the checkout and be told to go and sign up. Some
     * did. The ones who did not had paid for universities they could not see,
     * and the office had an order with nobody attached to it — which is exactly
     * what "no account yet" in the order book has been counting.
     *
     * So: if they are not signed in and that email has no account, we make one.
     * They are signed in on this browser straight away, because this is the
     * browser that just placed the order, and a set-password link goes to the
     * email so they can get back in from anywhere else.
     *
     * NOT if an account already exists on that address. Creating a session for
     * an existing account because somebody typed its address into a checkout
     * would be a way into it.
     */
    const created = linked.created;
    let sessionCookieHeader = null;
    /* Signed in on this browser straight away — ONLY when nobody was signed
       in and this is the browser that just placed the order. An administrator
       placing an order for a student must not be signed out into the
       student's account; and creating a session for an EXISTING account
       because somebody typed its address into a checkout would be a way in. */
    if (created && linked.newSession) {
      const sess = newToken();
      db.createSession(sess, created.id, 30);
      sessionCookieHeader = sessionCookie(sess, 30);
    }

    /* If they were already signed in with a profile filled in, the shortlist
       they just bought is on their screen before they have finished reading
       the confirmation. A brand-new account has no profile yet and is picked
       up the moment they save one. */
    const buyer = linked.buyer;

    /*
     * Somebody to talk to, from the minute they pay.
     *
     * They were left unassigned — no counsellor on their screen, no counsellor
     * on ours — until an administrator noticed the Unassigned counter and did
     * it by hand. A student who has just paid ₹49,999 for a service that is
     * substantially a named person, signing in to find nobody, is the wrong
     * first impression to give at exactly the wrong moment.
     *
     * Whoever has the fewest open files takes it, so the load spreads by
     * itself. Never reassigns: a student the office has already placed with
     * somebody stays there, whatever else they buy.
     */
    let assigned = null;
    if (buyer && !buyer.counsellor_id) {
      const who = db.lightestCounsellor(buyer);
      if (who) {
        db.assignCounsellor(buyer.id, who.id);
        buyer.counsellor_id = who.id;
        assigned = who;
        db.log('system', 'counsellor assigned on purchase',
          buyer.email + ' \u2192 ' + who.name + ' (' + reference + ')');
      }
    }

    /* Patch 226 (owner, 1 Nov): the answers given on the finder travel with
       the order, so the universities just bought are picked straight away
       instead of waiting for a profile form nobody fills in before paying.
       Only BLANK fields are filled — anything the student already typed in
       their profile wins — and a value the grade checks reject is dropped,
       never stored. Keys outside this list are ignored. */
    /* Patch 230: the name, mobile and email typed at checkout are the
       student's own — into the profile's blank boxes, so the dashboard does
       not ask for them again a minute later. */
    /* Patch 237: only into an account that is THIS buyer's — one just made at
       this checkout, or the student signed in on this browser. An email typed
       at a signed-out checkout that belongs to an existing account still gets
       the order on that account, but writes nothing into its profile. */
    const mayFill = !!buyer && (!!created || (!!acct && acct.id === buyer.id));
    if (mayFill) {
      try {
        const before0 = db.getProfile(buyer.id) || {};
        const blank0 = v => String(v == null ? '' : v).trim() === '';
        const nm = String(buyer.name || name || '').trim().split(/\s+/);
        const add0 = {};
        if (blank0(before0.firstName) && blank0(before0.fullName) && nm[0]) {
          add0.lastName = nm.length > 1 ? nm.pop() : ''; add0.firstName = nm.join(' ');
        }
        if (blank0(before0.phone) && buyer.phone) add0.phone = String(buyer.phone);
        /* Patch 233: "Where do you live?" from the checkout. */
        const rc = String(b.residence || '').toUpperCase();
        if (blank0(before0.addr_country) && /^[A-Z]{2}$/.test(rc)) {
          try { add0.addr_country = new Intl.DisplayNames(['en'], { type: 'region' }).of(rc) || rc; } catch (e) { add0.addr_country = rc; }
        }
        if (blank0(before0.email) && buyer.email) add0.email = String(buyer.email);
        if (Object.keys(add0).length) {
          const r0 = mergeProfile(buyer.id, add0);
          if (!r0.wrong.length) db.putProfile(buyer.id, r0.merged);
        }
      } catch (e) { /* the order stands */ }
    }
    if (mayFill && b.answers && typeof b.answers === 'object' && !Array.isArray(b.answers)) {
      try {
        const ALLOWED = ['d_cgpa','d_max','d_dur','d_course','e_test','e_score','a_test','a_score',
          'w_has','w_months','g_level','g_field','g_country','g_intake','g_german','g_papers'];
        const before = db.getProfile(buyer.id) || {};
        const blank = v => String(v == null ? '' : v).trim() === '';
        const add = {};
        ALLOWED.forEach(k => {
          const v = b.answers[k];
          if (v == null || typeof v === 'object' || blank(v) || !blank(before[k])) return;
          add[k] = String(v).slice(0, 200);
        });
        if (Object.keys(add).length) {
          let { merged, wrong } = mergeProfile(buyer.id, add);
          if (wrong.length) {
            wrong.forEach(w => { delete add[w.field]; });
            ({ merged, wrong } = mergeProfile(buyer.id, add));
          }
          if (!wrong.length && Object.keys(add).length) {
            db.putProfile(buyer.id, merged);
            db.log('system', 'profile seeded from the finder',
              buyer.email + ' — ' + Object.keys(add).join(', ') + ' (' + reference + ')');
          }
        }
      } catch (e) { /* the order stands; the profile can be filled later */ }
    }

    const matched = buyer ? deliverMatches(buyer) : { owed: 0, added: 0, needsProfile: false };

    const vatNow = String((db.orderByReference ? (db.orderByReference(reference) || {}).tax_mode : '') || '').match(/^eu-vat-(\d+(?:\.\d+)?)$/);
    const vatRate = vatNow ? Number(vatNow[1]) : 0;
    const tax = vatRate ? Math.round(gross - gross / (1 + vatRate / 100)) : exportSale ? 0 : Math.round(gross - gross / (1 + GST_RATE));

    /* The receipt is the message that tells a guest how to get into the portal
       they just paid for, so it goes out whether or not they have an account. */
    mail.send(Object.assign({ to: email }, EMAILS.orderReceipt({ exportSale, vatRate, seller: st ? stripe.seller : '', local,
      name, email, reference, packageName: label, grossPaise: gross,
      /* An account made for this order counts — the email said "create your
         account" to people whose account was made seven milliseconds earlier. */
      publicUnis: pkg ? pkg.publicUnis : 0, siteUrl, hasAccount: !!(s || buyer),
      matchedOnly: !pkg && items.length > 0 && items.every(x => {
        const svc = own(SERVICES_OF(), String(x.id || '')) || {};
        return !!svc.matches;
      }),
      services: items.map(x => x.name + (x.level ? ' (' + x.level + ')' : '')),
    }))).catch(() => {});

    return json(res, 200, {
      /* What the machine owes them and whether it has been delivered yet, so
         the confirmation can say "on your shortlist now" or "answer six
         questions and they appear" rather than nothing at all. */
      matched,
      reference, package: label, publicUnis: pkg ? pkg.publicUnis : 0,
      grossPaise: gross, taxablePaise: gross - tax, taxPaise: tax, exportSale, vatRate,
      services: items.map(x => ({ id: x.id, name: x.name, level: x.level, priceInr: x.paise / 100 })),
      linkedToAccount: !!buyer,
      /* So the confirmation can say "your dashboard is ready" rather than
         "now go and make an account", which is what it said to somebody whose
         account had just been made for them. */
      accountCreated: !!created,
      /* Patch 229: whether the buyer can see their dashboard in THIS browser
         right now — a new account signed in here, or the student who was
         already signed in. False when a staff member placed it (their own
         session stays theirs) or the email already had an account. */
      signedInHere: !!sessionCookieHeader || (!!acct && !!buyer && acct.id === buyer.id),
      placedByStaff: !!(who && who.role && who.role !== 'student'),
      /* Whose it is (F1) — never the staff account that pressed the button. */
      studentId: buyer ? buyer.id : null,
      createdAt: order.created_at,
      /* Present only when there is genuinely a card form to open. The page
         decides which confirmation to show from this and nothing else. */
      razorpay: rzp,
      /* Patch 195: present when the buyer pays on Stripe's page instead. */
      stripe: st,
      status: (rzp || st) ? 'awaiting' : 'owing',
      /* The schedule, so the confirmation can say what was charged now and
         what is left rather than showing the full price against a payment that
         was a fraction of it. */
      plan,
      chargedNowPaise: chargeNow,
      outstandingPaise: plan ? gross - plan[0].paise : 0,
      /* Whether this could have been split, so the page knows to offer it. */
      canSplit: !!canSplit,
    }, sessionCookieHeader ? { 'Set-Cookie': sessionCookieHeader } : undefined);
  }, { open: true });

  /*
   * The browser comes back from Razorpay saying it worked.
   *
   * It might be right. The signature is the only reason to believe it: Razorpay
   * computes it over `order_id|payment_id` with the key secret, which no
   * browser has ever seen. Wrong signature, nothing happens — and the webhook
   * will settle it properly a moment later if the payment was real.
   */
  route('POST', /^\/api\/orders\/(GLV-\d+)\/paid$/, async (req, res, s, m) => {
    const reference = m[1];
    const b = await readJson(req);
    const order = db.orderByReference(reference);
    if (!order) return json(res, 404, { error: 'No such order.' });
    if (order.status === 'paid') return json(res, 200, { status: 'paid', reference });

    if (!pay.enabled) return json(res, 409, { error: 'No gateway is collecting on this site.' });

    const okSig = pay.verifyHandback({
      orderId: String(b.razorpay_order_id || ''),
      paymentId: String(b.razorpay_payment_id || ''),
      signature: String(b.razorpay_signature || ''),
    });
    /* And it must be the signature for THIS order — a valid signature from
       somebody else's ₹1 payment is still a valid signature. */
    const sameOrder = order.gateway_order_id
      && order.gateway_order_id === String(b.razorpay_order_id || '');

    if (!okSig || !sameOrder) {
      db.log('system', 'Payment handback refused', reference
        + (okSig ? ' — signature was for a different order' : ' — signature did not verify'));
      return json(res, 400, {
        error: 'That payment could not be confirmed. If money has left your account it is '
             + 'safe — tell us the reference and we will find it.',
      });
    }

    const done = recordPayment(order, String(b.razorpay_payment_id || ''), null, '', req);
    db.log('system', 'Payment confirmed', reference + ' — '
      + inrOf(done.plan ? (done.collected || 0) : order.gross_paise)
      + (done.outstanding ? ' (' + inrOf(done.outstanding) + ' still to come)' : ''));
    return json(res, 200, {
      status: done.status, reference,
      outstandingPaise: done.outstanding, plan: done.plan,
    });
  }, { open: true });

  /*
   * Razorpay tells us directly.
   *
   * This is the one that matters. A student whose phone died on the bank's
   * 3-D Secure page never sends a handback, and their money has still left
   * their account. The webhook arrives regardless.
   *
   * Signed over the RAW bytes, so the route reads them itself rather than
   * taking a parsed object — re-serialising JSON reorders keys and the
   * signature stops matching.
   */
  route('POST', '/api/razorpay/webhook', async (req, res) => {
    const raw = await readRaw(req);
    const sig = req.headers['x-razorpay-signature'];

    if (!pay.webhookReady) {
      /* Not configured to verify: refuse rather than trust. An unverifiable
         webhook is an open endpoint for marking any order paid. */
      return json(res, 503, { error: 'No webhook secret is configured.' });
    }
    if (!pay.verifyWebhook(raw, sig)) {
      db.log('system', 'Webhook refused', 'signature did not verify');
      return json(res, 400, { error: 'Signature did not verify.' });
    }

    let body = {};
    try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch (e) { body = {}; }
    const event = String(body.event || '');
    const entity = ((body.payload || {}).payment || {}).entity || {};
    const gatewayOrderId = entity.order_id || '';
    const order = gatewayOrderId ? db.orderByGateway(gatewayOrderId) : null;

    /* 200 even when we do nothing. Razorpay retries anything that is not a 2xx,
       and retrying an event we have deliberately ignored forever helps nobody. */
    if (!order) return json(res, 200, { ok: true, note: 'no matching order' });

    if (event === 'payment.captured') {
      /* The amount is checked, not assumed. A payment for less than the order
         is not that order being paid — unless the order is being paid in
         parts, in which case the amount has to match a part that is still
         owed, and it settles THAT part rather than the order. */
      const amount = Number(entity.amount || 0);
      const parts = planOf(order);
      /* Patch 185: what we ASKED this gateway order for — its currency and
         amount — is the check, because a USD payment reports cents. The rupee
         figure it stood for is what settles the part or the order. */
      let rec = null;
      try { rec = db.gatewayOrder(gatewayOrderId); } catch (e) { rec = null; }
      if (rec) {
        const cur = String(entity.currency || 'INR').toUpperCase();
        if (cur !== String(rec.currency) || amount !== Number(rec.amount_minor)) {
          db.log('system', 'Webhook amount mismatch',
            order.reference + ': gateway says ' + cur + ' ' + amount + ', we asked for '
            + rec.currency + ' ' + rec.amount_minor);
          return json(res, 200, { ok: true, note: 'amount mismatch, left alone' });
        }
        if (order.status !== 'paid') {
          const which = rec.part_n != null && parts ? rec.part_n : null;
          const done = recordPayment(order, entity.id || '', which);
          db.log('system', 'Payment captured', order.reference + ' — ' + inrOf(Number(rec.inr_paise))
            + (cur !== 'INR' ? ' (charged ' + cur + ' ' + (amount / Math.pow(10, FX.exponent(cur))) + ')' : '')
            + (done.outstanding ? ' (' + inrOf(done.outstanding) + ' still to come)' : ''));
        }
        return json(res, 200, { ok: true });
      }
      const part = parts && parts.find(x => x.status !== 'paid' && Number(x.paise) === amount);
      if (!part && amount !== Number(order.gross_paise || 0)) {
        db.log('system', 'Webhook amount mismatch',
          order.reference + ': gateway says ' + amount + ', order is ' + order.gross_paise
          + (parts ? ' and no unpaid part is that size' : ''));
        return json(res, 200, { ok: true, note: 'amount mismatch, left alone' });
      }
      if (order.status !== 'paid') {
        const done = recordPayment(order, entity.id || '', part ? part.n : null);
        db.log('system', 'Payment captured', order.reference + ' — ' + inrOf(amount)
          + (done.outstanding ? ' (' + inrOf(done.outstanding) + ' still to come)' : ''));
      }
    } else if (event === 'payment.failed' && order.status !== 'paid') {
      db.setOrderStatus(order.reference, 'failed');
      db.log('system', 'Payment failed', order.reference);
    }
    return json(res, 200, { ok: true });
  }, { open: true });

  /* Whether to offer a card at all, and under whose key. The secret is not here
     and never will be — the key id is public by design. */
  /* Patch 215: "why did it not pick my IP?" — what the server sees for the
     person asking, and only for them: their own address, the country it maps
     to, and how each forwarded hop was read. Nothing is stored. */
  route('GET', '/api/whereami', async (req, res) => {
    const hops = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean)
      .map(h => ({ ip: h, kind: GEO.isCloudflare(h) ? 'cloudflare' : privateIp(h) ? 'private' : 'public', country: GEO.countryOfIp(h) || '' }));
    const ip = clientIp(req);
    return json(res, 200, { ip, country: GEO.countryOfIp(ip) || '', geo: geoFor(req), hops,
      cfCountry: String(req.headers['cf-ipcountry'] || ''), geoData: GEO.status ? GEO.status() : null });
  }, { open: true });
  route('GET', '/api/pay/config', async (req, res) => json(res, 200, {
    enabled: pay.enabled,
    keyId: pay.keyId,
    /* Patch 185: which currencies a buyer may pay in, and the rupees per unit
       the office converts with — so the checkout can show the figure before
       the card sheet opens. The server works the charged amount out again. */
    currencies: payCurrencies(),
    fx: payFx(),
    regions: FX.regions(),
    /* Patch 207: the header's country picker — every country, and the
       currency each one pays in (USD where the office cannot take theirs). */
    countries: ISO_COUNTRIES.all().map(c => c.code),
    currencyOf: Object.fromEntries(ISO_COUNTRIES.all().map(c => [c.code, payCurrencies().includes(GEO.currencyFor(c.code)) ? GEO.currencyFor(c.code) : 'USD'])),
    /* patch 265: the languages the office has switched on, native names. */
    languages: (translator ? translator.enabledLangs() : ['en']).map(c => ({ code: c, name: (i18n.BY_CODE[c] || {}).native || c })),
    exponents: Object.fromEntries(payCurrencies().map(c => [c, FX.exponent(c)])),
    ratesAt: FX.status().at,
    /* Patch 187: where this visitor is, from their IP — never stored. */
    geo: geoFor(req),
    /* Patch 190: a foreign-currency (export) sale is priced without GST. */
    gstRate: GST_RATE, exportNoGst: true,
    /* Patch 209: EU buyers pay the price plus VAT. */
    euVat: Object.assign({ countries: [...EU27] }, euVatSettings()),
    /* Patch 195: whether buyers abroad pay on Stripe (Glovels UG). */
    stripe: stripe.enabled,
    sellerAbroad: stripe.enabled ? stripe.seller : '',
  }), { open: true });

  /*
   * Patch 195: back from Stripe's payment page.
   *
   * The address says which session it was; it does not say whether it was
   * paid, and nothing here believes the address. We ask Stripe, with the
   * secret key, then send the buyer on: to the dashboard when it is paid, back
   * where they came from when they cancelled.
   */
  route('GET', '/api/stripe/return', async (req, res) => {
    const q = url.parse(req.url, true).query || {};
    const reference = String(q.ref || '').slice(0, 30);
    const go = to => { res.writeHead(303, { Location: to, 'Cache-Control': 'no-store' }); res.end(); };
    if (q.cancel) return go(safeBack(q.back) + '?payment=cancelled&ref=' + encodeURIComponent(reference));
    if (!stripe.enabled) return go('/dashboard');
    try {
      const sess = await stripe.session(String(q.session_id || ''));
      const out = settleStripe(sess);
      if (out.order && out.order.reference !== reference) return go('/dashboard');
      if (out.state === 'paid') return go('/dashboard?paid=' + encodeURIComponent(reference));
      return go('/dashboard?payment=processing&ref=' + encodeURIComponent(reference));
    } catch (e) {
      db.log('system', 'Stripe return could not be checked', reference + ': ' + e.message);
      /* The webhook still settles it; say it is on its way, never that it failed. */
      return go('/dashboard?payment=processing&ref=' + encodeURIComponent(reference));
    }
  }, { open: true });

  /*
   * Patch 195: Stripe tells us directly — the authority, as Razorpay's is.
   * Signed over the RAW bytes with a timestamp; see server/stripe.js.
   */
  route('POST', '/api/stripe/webhook', async (req, res) => {
    const raw = await readRaw(req);
    if (!stripe.webhookReady) return json(res, 503, { error: 'No Stripe webhook secret is configured.' });
    if (!stripe.verifyWebhook(raw, req.headers['stripe-signature'])) {
      db.log('system', 'Stripe webhook refused', 'signature did not verify');
      return json(res, 400, { error: 'Signature did not verify.' });
    }
    let body = {};
    try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch (e) { body = {}; }
    const type = String(body.type || '');
    const sess = (body.data || {}).object || {};
    if (type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded') {
      settleStripe(sess);
    } else if (type === 'checkout.session.async_payment_failed' || type === 'checkout.session.expired') {
      let rec = null;
      try { rec = sess.id ? db.gatewayOrder(sess.id) : null; } catch (e) { rec = null; }
      const order = rec ? db.orderByReference(rec.reference) : null;
      /* Only a whole order that is still waiting, and only for the session
         that order is currently waiting on — never a part already paid. */
      if (order && order.status === 'awaiting' && order.gateway_order_id === sess.id) {
        db.setOrderStatus(order.reference, 'failed');
        db.log('system', 'Payment failed (Stripe)', order.reference + ' — ' + type);
      }
    }
    return json(res, 200, { ok: true });
  }, { open: true });

  /*
   * What you accepted, shown back to you.
   *
   * "The student should be shown proof that during payment he accepted all
   * conditions" — so the record is readable by the person it is about, by the
   * office, and by nobody else. An order still waiting for its account is
   * readable by whoever knows its reference AND its email address, because the
   * person who just paid has no account to sign in to yet and is exactly who
   * needs to see this.
   */
  route('GET', /^\/api\/orders\/([A-Za-z0-9-]{3,30})\/acceptance$/,
    async (req, res, s, m) => {
      const order = db.orderByReference(m[1]);
      if (!order) return json(res, 404, { error: 'No such order' });

      const staff = s && s.role !== 'student';
      const mine = s && Number(order.student_id) === Number(s.id);
      const asked = String((url.parse(req.url, true).query || {}).email || '')
        .trim().toLowerCase();
      const byEmail = asked && asked === String(order.email || '').toLowerCase();
      if (!staff && !mine && !byEmail) {
        return json(res, 403, {
          error: 'Sign in with the email this order was placed under to see it.',
        });
      }

      let accepted = null;
      try { accepted = order.accepted ? JSON.parse(order.accepted) : null; } catch (e) { /* none */ }
      return json(res, 200, {
        order: {
          reference: order.reference, package: order.package,
          grossPaise: order.gross_paise, status: order.status,
          name: order.name, email: order.email, at: order.created_at,
          paidAt: order.paid_at || '',
        },
        accepted,
      });
    }, { open: true, soft: true });

  route('GET', '/api/orders', async (req, res, s) => json(res, 200, { orders: stateFor(s).orders }));

  /*
   * The next part, paid by the student.
   *
   * A schedule the student can see and cannot act on is a bill. This makes a
   * fresh gateway order for the part that is due — for ITS amount, worked out
   * here — and the card sheet opens on the dashboard the same way it does at
   * the checkout.
   */
  route('POST', /^\/api\/orders\/(GLV-\d+)\/pay-part$/, async (req, res, s) => {
    const order = db.orderByReference(String(req.url.split('/')[3]));
    if (!order) return json(res, 404, { error: 'No such order' });
    if (Number(order.student_id) !== Number(s.id)) {
      return json(res, 403, { error: 'That order is not yours' });
    }
    const plan = planOf(order);
    if (!plan) return json(res, 409, { error: 'That order is not being paid in parts.' });
    const part = PLANS.nextDue(plan);
    if (!part) return json(res, 409, { error: 'It is all paid.' });
    const b0 = await readJson(req).catch(() => ({}));
    const partStripe = viaStripeFor(b0 && b0.currency, req);
    if (!pay.enabled && !partStripe) {
      return json(res, 409, {
        error: 'Card payment is not switched on yet. Your counsellor can take this part '
             + 'and record it against your order.',
      });
    }
    try {
      const b = b0 || {};
      if (partStripe) {
        let stp = null;
        try {
          stp = await stripeOrderFor({ req, reference: order.reference, partN: part.n, inrPaise: part.paise,
            currency: b.currency, email: order.email, back: '/dashboard',
            description: (order.package || 'Glovels') + ' — part ' + part.n + ' of ' + plan.length });
        } catch (e) {
          db.log('system', 'Stripe session could not be created', order.reference + '-' + part.n + ': ' + e.message);
          if (!pay.enabled) throw e;
        }
        if (stp) {
          return json(res, 200, { reference: order.reference, razorpay: null, stripe: stp,
            part: { n: part.n, label: part.label, paise: part.paise } });
        }
      }
      /* The gateway id is stored (with what it charges) so the webhook can find
         this order when it arrives — it has only the gateway's identifiers. */
      const rzp = await gatewayOrderFor({
        reference: order.reference, partN: part.n, inrPaise: part.paise,
        currency: b && b.currency, receipt: order.reference + '-' + part.n,
        notes: { reference: order.reference, part: part.n + ' of ' + plan.length },
      });
      return json(res, 200, {
        reference: order.reference,
        razorpay: rzp,
        part: { n: part.n, label: part.label, paise: part.paise },
      });
    } catch (e) {
      return json(res, 502, {
        error: 'The card system did not answer. Try again in a minute, or your counsellor '
             + 'can take this part over the phone.',
      });
    }
  });

  /* ----------------------------------------------------------- enquiries */

  /*
   * Where a lead came from.
   *
   * Every enquiry landed in one undifferentiated list, so "how many did
   * Facebook bring us, and how many of those converted" had no answer — the
   * money going into ads was being judged on a feeling.
   *
   * Two things are read, and they answer different questions. The page they
   * were on when they filled the form carries the campaign parameters, because
   * the browser sends the full URL of that page as Referer on the POST. The
   * `referrer` the page reports is where they came from BEFORE they landed —
   * facebook.com, a Google search. Either can name the source; the campaign
   * only ever comes from the first.
   */
  const HOSTS = [
    [/(?:^|\.)(?:facebook|fb|m\.facebook)\.com$/i, 'facebook'],
    [/(?:^|\.)instagram\.com$/i, 'instagram'],
    [/(?:^|\.)(?:wa\.me|whatsapp\.com|api\.whatsapp\.com)$/i, 'whatsapp'],
    [/(?:^|\.)google\./i, 'google'],
    [/(?:^|\.)bing\.com$/i, 'bing'],
    [/(?:^|\.)(?:youtube\.com|youtu\.be)$/i, 'youtube'],
    [/(?:^|\.)linkedin\.com$/i, 'linkedin'],
    [/(?:^|\.)(?:x\.com|twitter\.com|t\.co)$/i, 'x'],
    [/(?:^|\.)quora\.com$/i, 'quora'],
    [/(?:^|\.)reddit\.com$/i, 'reddit'],
  ];
  const SOURCES = new Set(['website', 'blog', 'chat', 'facebook', 'instagram', 'whatsapp',
    'google', 'bing', 'youtube', 'linkedin', 'x', 'quora', 'reddit', 'phone', 'walk-in',
    'referral', 'other',
    /* Patch 153: the finder found nothing for them and they asked a person. */
    'no-match']);

  const paramsOf = u => {
    try { return new URL(u).searchParams; } catch (e) { return new URLSearchParams(); }
  };
  const hostOf = u => { try { return new URL(u).hostname; } catch (e) { return ''; } };

  function sourceOf(req, b) {
    /* Said outright — a counsellor logging a call, or a form that knows. */
    const said = String(b.source || '').trim().toLowerCase();
    if (SOURCES.has(said)) return { source: said, campaign: String(b.campaign || '').slice(0, 90) };

    const here = String(req.headers.referer || '');
    const q = paramsOf(here);
    const campaign = String(q.get('utm_campaign') || q.get('utm_content') || '').slice(0, 90);

    const utm = String(q.get('utm_source') || '').toLowerCase();
    if (utm) {
      for (const [re, name] of HOSTS) if (re.test(utm) || utm === name) return { source: name, campaign };
      if (SOURCES.has(utm)) return { source: utm, campaign };
      return { source: 'other', campaign: campaign || utm.slice(0, 90) };
    }
    /* The click ids, for when the utm tags were forgotten — which is most of
       the time, because they are added by hand. */
    if (q.get('gclid') || q.get('gad_source')) return { source: 'google', campaign };
    if (q.get('fbclid')) return { source: 'facebook', campaign };

    const from = hostOf(String(b.referrer || ''));
    if (from && !/glovels/i.test(from)) {
      for (const [re, name] of HOSTS) if (re.test(from)) return { source: name, campaign };
      return { source: 'other', campaign: campaign || from.slice(0, 90) };
    }

    /* Nothing external: it is the site itself, and which part of it. */
    const how = String(b.consent || '').toLowerCase();
    if (how === 'chat') return { source: 'chat', campaign };
    if (how === 'blog') return { source: 'blog', campaign };
    return { source: 'website', campaign };
  }

  /* ADM-07: the page every lead came from. The form says so when it can
     (`sourcePage` or `page`); when it does not — the contact page did not —
     the browser's Referer header names the page the form was sent from. */
  function pageOf(req, b) {
    const said = String(b.sourcePage || b.page || '').trim();
    if (said) return said.slice(0, 200);
    const ref = String(req.headers.referer || '');
    try { const u = new URL(ref); return (u.pathname + u.search).slice(0, 200); } catch (e) { return ''; }
  }

  /* `shape`, when given, rewrites the body before it is validated — the way
     /api/assist turns a finder's filter set into an enquiry (patch 153). One
     validator, one rate limit, one record shape for every form on the site. */
  const enquiry = async (req, res, shape) => {
    if (await guardForm(req, res)) return true;
    let b = await readJson(req);
    if (b.website) return json(res, 200, { ok: true });          // honeypot
    /* Round 177 (item 17): ONE limit, 2,000 characters — the form's own
       maxlength — and a message over it is refused with the reason, not cut
       at 1,800 without a word (the lead store cut it again at 1,800). Read
       before `shape`, which composes /api/assist's message from the filters. */
    const MESSAGE_MAX = 2000;
    const rawMessage = String(b.message || b.note || '');
    if (rawMessage.trim().length > MESSAGE_MAX) return json(res, 422, { ok: false, error: 'Please keep the message under 2,000 characters', fields: [{ field: 'message', why: 'too long' }] });
    if (typeof shape === 'function') b = shape(b) || b;
    const name = String(b.name || '').trim();
    const email = String(b.email || '').trim();
    const phone = String(b.phone || '').trim();
    /* Three an hour from one PERSON (address + email + phone), thirty from
       one address however many contacts it invents, three to one contact from
       anywhere — see floodedForm. A real person sending a second enquiry
       because they forgot to mention their intake is normal; a fourth in the
       same hour is not a person, and a student on the same phone network as a
       spammer is not the spammer. Counted before validation so that rubbish
       from one address is bounded too. */
    if (floodedForm(req, res, 'enq', { email, phone })) return true;
    if (!name || !phone || !email) return json(res, 422, { ok: false, error: 'Name, phone and email are required' });
    /* Round 30 Sep (issues 4, 20): the tick box was only checked in the
       browser, and a 3,000-character name filled the Leads screen. */
    if (name.length > 100) return json(res, 422, { ok: false, error: 'That name is too long — 100 characters at most.' });
    /* Round 15 Oct (9): "12345" is told what is wrong with it, by field. */
    if (!/\p{L}/u.test(name)) return json(res, 422, { ok: false, error: 'A name needs at least one letter.', fields: [{ field: 'name', why: 'no letter' }] });
    if (!/^[\p{L}\p{M}\d .'’-]+$/u.test(name)) return json(res, 422, { ok: false, fields: [{ field: 'name', why: 'characters' }], error: 'A name can only have letters, spaces and . -\u2019' });
    if (String(b.consent || '').toLowerCase() !== 'yes') {
      return json(res, 422, { ok: false, error: 'Please tick the box to agree that Glovels may contact you.' });
    }
    const consentWording = String(b.consentWording || '').replace(/\s+/g, ' ').trim().slice(0, 400)
      || 'I agree that Glovels may contact me about my enquiry.';
    if (!validEmail(email)) return json(res, 422, { ok: false, error: 'That email address is not valid' });
    if (!anyPhone(phone)) return json(res, 422, { ok: false, error: 'That does not look like a mobile number \u2014 add the country code if you are outside India' });
    /* What it is about, in their words or in the page's.
       Every form on the site writes here, and until now they all wrote the
       same shape: a name, a number and a country. A lead from a blog post that
       does not say which post, or from a form where somebody typed a question
       that was then thrown away, is a lead the counsellor starts from
       nothing. */
    /* Patch 154: a special-assistance lead carries the whole search. */
    /* Patch 160 (D21): the message is cut at 2,000 characters, the way every
       other free-text box on the site is cut — truncated, not refused. */
    const said = String(b.message || b.note || '').trim().slice(0, MESSAGE_MAX);
    const about = String(b.note || '').trim().slice(0, 200);
    const from = sourceOf(req, b);
    const record = {
      name, email, phone: storePhone(phone),
      destination: b.destination, consent: 'yes', consentAt: new Date().toISOString(), consentWording,
      note: about && said && said !== about ? about + ' — “' + said + '”' : (about || said),
      source: from.source, campaign: from.campaign,
      sourcePage: pageOf(req, b), referrer: String(b.referrer || '').slice(0, 300),
    };
    /* 2 Oct: a second enquiry from a number or email that already has an
       open lead is filed on that lead as a note, not as a ninth row. The
       response is the same either way — the form does not need to know. */
    /* Patch 206: a call booked with the enquiry. The slot is checked first:
       one that filled while they were typing is refused with a sentence. */
    const BOOK = require('./booking.js');
    const bset = db.content('booking') || {};
    let slot = null;
    if (b.slot) {
      const ok = BOOK.check(bset, Date.now(), at => db.bookingsHeld(at), String(b.slot));
      if (!ok.ok) {
        return json(res, 409, { ok: false, slotTaken: true, fields: [{ field: 'slot', why: ok.why }],
          error: ok.why === 'taken' ? 'That time was just taken — please pick another.' : 'That time is no longer offered — please pick another.' });
      }
      slot = String(b.slot);
      const S0 = BOOK.settingsOf(bset);
      record.note = ('Call booked for ' + BOOK.say(slot, S0.tz) + ' office time' + (record.note ? ' — ' + record.note : '')).slice(0, 2000);
    }
    const filed = db.fileEnquiry(record);
    const ref = enqRef(filed && filed.id);
    metaEvent(req, 'Lead', 'lead-' + (filed && filed.id ? filed.id : Date.now()), { email, phone: storePhone(phone) }, { contentName: record.source });
    if (slot) {
      const S = BOOK.settingsOf(bset);
      let tz = String(b.tz || '').slice(0, 60);
      try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch (e) { tz = ''; }
      tz = tz || 'Asia/Kolkata';
      const owner = filed && filed.owner_id ? Number(filed.owner_id) : null;
      const bk = db.addBooking({ at: slot, minutes: S.minutes, enquiryId: filed && filed.id, name, email, phone: storePhone(phone),
        destination: String(b.destination || '').replace(/[\u{1F1E6}-\u{1F1FF}]/gu, '').trim().slice(0, 60), tz, ownerId: owner });
      if (filed && filed.id) db.setEnquiryNext(filed.id, slot, null);
      publicMail('ack', Object.assign({ to: email, replyTo: mail.office }, EMAILS.callBooked({ name, when: BOOK.say(slot, tz), whenOffice: BOOK.say(slot, S.tz) })));
      publicMail('office', Object.assign({ to: mail.office, replyTo: email }, EMAILS.enquiryToOffice(Object.assign({ ref }, record))));
      if (owner) { const c = db.studentById(owner); if (c) callToCounsellor(bk, c); }
      try { notify && notify.staff && notify.staff('New call booked: ' + name + ' — ' + BOOK.say(slot, S.tz)); } catch (e) {}
      /* Patch 221: every phone in the office, now. */
      leadArrived({ kind: 'booking', row: filed, name });
      return json(res, 200, { ok: true, ref, booking: { at: slot, when: BOOK.say(slot, tz), whenOffice: BOOK.say(slot, S.tz) } });
    }

    /* Two messages: the office gets the lead, the enquirer gets an
       acknowledgement. A form that goes quiet is a lead that calls a competitor
       to check they were heard. Reply-To is set to the enquirer so the office
       can just hit reply. */
    publicMail('office', Object.assign({ to: mail.office, replyTo: email },
      EMAILS.enquiryToOffice(Object.assign({ ref }, record))));
    publicMail('ack', Object.assign({ to: email },
      EMAILS.enquiryToStudent({ name, destination: b.destination, ref })));
    /* Patch 221: every phone in the office, now — combined when they come in
       a burst (server/leadwatch.js). */
    leadArrived({ kind: record.source === 'no-match' ? 'finder' : 'form', row: filed, name });

    return json(res, 200, { ok: true, ref });
  };
  route('POST', '/api/enquiries', enquiry, { open: true });
  route('POST', '/send.php', enquiry, { open: true });     // the live host's path

  /*
   * NOTHING MATCHED, SO A PERSON WILL LOOK (patch 153).
   *
   * The finder on the home page can now say no — a profile that no
   * programme in the catalogue fits gets an empty list rather than a padded
   * one — and an empty list with nothing under it is where a visitor leaves.
   * The form under it is this: name, phone, email, a line if they want, and
   * the filters they had set, so the counsellor who rings them knows what
   * was asked for without asking again. It is an enquiry like any other,
   * through the same validator and the same six-an-hour limit, filed under
   * its own source so the Leads screen can count how often the catalogue
   * comes up empty — which is a number the office wants.
   */
  /* Patch 154: the whole search, not a sample of it. The lead is the only
     record of what the student typed, and the counsellor is asked to review
     it, so every box and the profile the finder read (`filters.profile`, one
     level down) are written out — longer than before, still bounded. */
  const filterSummary = f => {
    const o = f && typeof f === 'object' ? f : {};
    const line = (k, v) => String(k).replace(/[^\w .-]/g, '').slice(0, 24) + ': ' + String(v).replace(/\s+/g, ' ').slice(0, 80);
    const parts = [];
    Object.keys(o).slice(0, 48).forEach(k => {
      const v = o[k];
      if (v === undefined || v === null || v === '' || v === false) return;
      if (Array.isArray(v)) { parts.push(line(k, v.join('/'))); return; }
      if (typeof v === 'object') {
        Object.keys(v).slice(0, 32).forEach(kk => {
          const vv = v[kk];
          if (vv === undefined || vv === null || vv === '' || vv === false) return;
          parts.push(line(k + '.' + kk, Array.isArray(vv) ? vv.join('/') : vv));
        });
        return;
      }
      parts.push(line(k, v));
    });
    return parts.join('; ').slice(0, 1500);
  };
  route('POST', '/api/assist', (req, res) => enquiry(req, res, b => {
    const filters = filterSummary(b.filters);
    const said = String(b.note || b.message || '').trim().slice(0, 200);
    return Object.assign({}, b, {
      source: 'no-match',
      destination: b.country || b.destination || (b.filters && b.filters.country) || '',
      note: 'Special assistance — no programme matched',
      message: [filters ? 'Looked for: ' + filters : '', said].filter(Boolean).join(' — '),
      consent: String(b.consent || '').toLowerCase() === 'yes' ? 'yes' : b.consent,
    });
  }), { open: true });

  /* Drafts as the portal shows them: the stored JSON parsed back, newest first,
     capped at what a screen can sensibly list. */
  const draftsFor = id => db.drafts(id).slice(0, 30).map(r => {
    let body = {};
    try { body = JSON.parse(r.body) || {}; } catch (e) {}
    return {
      id: r.id, kind: r.kind, programme: r.programme, university: r.university,
      at: r.created_at, paragraphs: body.paragraphs || [], words: body.words || 0,
      caveat: body.caveat || '',
    };
  });

  /* ------------------------------------------------------ the chat box */
  /*
   * The chat box on the marketing site.
   *
   * A visitor who is not signed in is the whole point. Making them create an
   * account before they can ask "do I need IELTS for Germany?" is how a chat
   * box becomes decoration — so a chat is identified by a random token in a
   * cookie, and the only thing asked for up front is a name and a way to call
   * back, which is what makes it a lead rather than an anonymous question.
   *
   * A student who IS signed in gets their real thread instead: the same
   * conversation as the Messages screen, with the same counsellor, so a
   * question asked from the home page does not start a second conversation
   * nobody joins up.
   */
  /* Patch 282 (owner, 7 Nov): every enquiry has a number the person can
     quote — "so when he calls we can see the history using name or enquiry
     no". The lead's own id, so a returning person keeps one number. */
  const enqRef = id => id ? 'GLV-E-' + String(id).padStart(5, '0') : '';
  const chatCookie = token =>
    'glovels_chat=' + token + '; Path=/; HttpOnly; SameSite=Lax'
    + (CFG.secureCookies ? '; Secure' : '')
    + '; Max-Age=' + (60 * 86400);

  const chatOf = req => {
    const t = cookies(req).glovels_chat;
    return t ? db.chatByToken(t) : null;
  };

  const chatShape = c => ({
    id: c.id, name: c.name, phone: c.phone, email: c.email,
    ref: (() => { try { const l = leadForChat(c); return l ? enqRef(l.id) : ''; } catch (e) { return ''; } })(),
    status: c.status, at: c.created_at, lastAt: c.last_at, channel: String(c.token || '').indexOf('wa:') === 0 ? 'whatsapp' : String(c.token || '').indexOf('ig:') === 0 ? 'instagram' : 'site',
    messages: db.chatMessages(c.id).map(m => ({
      who: m.sender, t: m.body, name: m.who, at: m.created_at,
    })),
    /* Patch 333: which WhatsApp number this chat came in on (the direct one or
       the app number through Fast2SMS), and what the screen may offer. */
    ...(String(c.token || '').indexOf('wa:') === 0 ? (() => {
      const via = waViaOf(c.id);
      const lastIn = (db.chatMessages(c.id).filter(m => m.sender === 'me').slice(-1)[0] || {}).created_at || '';
      const open24 = !!lastIn && Date.now() - Date.parse(lastIn) < 24 * 3600 * 1000;
      const direct = via === 'cloud' && !!(notify && notify.whatsappReady);
      return { via, waWindow: open24, canFile: direct, canFollowUp: direct && !!waFollowUp().name };
    })() : {}),
  });

  /* Where a signed-in student's chat goes: their real thread, not a guest one. */
  const studentThread = s => ({
    signedIn: true,
    name: s.name,
    counsellor: s.counsellor_id ? (db.studentById(s.counsellor_id) || {}).name || '' : '',
    /* Who each one is from — the counsellor's name, or the office for what
       the machine sent. This said '' for every message, so the chat panel
       labelled a counsellor's own words "Glovels". */
    messages: db.getMessages(s.id).map(m => ({
      who: m.sender, t: m.body, at: m.created_at,
      name: m.sender === 'me' ? '' : (String(m.author || '').trim() || FROM_OFFICE),
    })),
  });

  /*
   * Patch 282 (owner, 7 Nov: "if I send a reply will it go like an email to
   * him?"): a reply in the website chat reaches a visitor only while their
   * tab is open. Now, if they have not seen it within CHAT_MAIL_MINUTES (5),
   * it is emailed to the address the chat asked for, with a link that opens
   * the same chat in whatever browser they read it on. Several replies in
   * those minutes go as one email. Held in memory: a restart in the window
   * drops that one email, never the reply itself, which stays in the chat.
   */
  const CHAT_MAIL_MS = (Number(process.env.CHAT_MAIL_MINUTES) > 0 ? Number(process.env.CHAT_MAIL_MINUTES) : 5) * 60000;
  const chatSeenAt = new Map();      // chat id → when the visitor last had it on screen
  const chatMailDue = new Map();     // chat id → { timer, since, by }
  const guestSeen = c => {
    chatSeenAt.set(c.id, Date.now());
    const due = chatMailDue.get(c.id);
    if (due) { clearTimeout(due.timer); chatMailDue.delete(c.id); }
  };
  const chatMailLater = (c, by, sentAt) => {
    if (!c.email || !mail) return;
    const old = chatMailDue.get(c.id);
    if (old) clearTimeout(old.timer);
    const since = old ? old.since : sentAt;
    const timer = setTimeout(() => {
      chatMailDue.delete(c.id);
      try {
        const cur = db.chatById(c.id);
        if (!cur || !cur.email) return;
        if ((chatSeenAt.get(c.id) || 0) >= since) return;
        if (live && live.isGuestOnline && live.isGuestOnline(cur.token)) return;
        const bodies = db.chatMessages(cur.id).filter(m => m.sender === 'them' && Date.parse(m.created_at) >= since - 1000).map(m => m.body);
        if (!bodies.length) return;
        const link = (siteUrl || '') + '/api/chat/open?t=' + encodeURIComponent(cur.token);
        const signup = (siteUrl || '') + '/api/chat/open?t=' + encodeURIComponent(cur.token) + '&to=signup';
        const replyTo = chatReplyTo(cur);
        Promise.resolve(mail.send(Object.assign({ to: cur.email }, replyTo ? { replyTo } : {}, EMAILS.guestChatReply({ name: cur.name, counsellorName: by, bodies, link, signup, byEmail: !!INBOUND_DOMAIN, ref: (() => { try { const l = leadForChat(cur); return l ? enqRef(l.id) : ''; } catch (e) { return ''; } })() }))))
          .then(() => { try { db.log('system', 'chat reply emailed', cur.name + ' <' + cur.email + '>'); } catch (e) {} })
          .catch(() => {});
      } catch (e) { /* the reply is in the chat whatever happens here */ }
    }, CHAT_MAIL_MS);
    if (timer.unref) timer.unref();
    chatMailDue.set(c.id, { timer, since, by });
  };

  /*
   * Patch 282: answering by email. With INBOUND_DOMAIN (reply.glovels.com,
   * its MX records pointing at Brevo) and INBOUND_KEY set, the email's
   * Reply-To is chat-<id>-<check>@reply.glovels.com and Brevo's inbound
   * parsing posts the answer to /api/inbound/brevo?k=<INBOUND_KEY>; it lands
   * in the same chat (or the account's Messages, once they have one), live
   * on the office screens. Without them, Reply-To is the office inbox.
   */
  const INBOUND_DOMAIN = String(process.env.INBOUND_DOMAIN || '').trim().toLowerCase();
  const INBOUND_KEY = String(process.env.INBOUND_KEY || '').trim();
  const chatCheck = id => crypto.createHmac('sha256', (INBOUND_KEY || 'glovels') + '|chat').update(String(id)).digest('hex').slice(0, 10);
  const chatReplyTo = c => INBOUND_DOMAIN && INBOUND_KEY ? 'chat-' + c.id + '-' + chatCheck(c.id) + '@' + INBOUND_DOMAIN : ((mail && mail.office) || '');

  /* A visitor who creates an account (or signs in) keeps the conversation:
     the website chat is copied into their Messages, once, oldest first, and
     the chat is closed on the office screen with a pointer to the account. */
  const CARRIED = id => 'website-chat#' + id;
  function carryChat(req, st) {
    try {
      let c = chatOf(req);
      if (!c && st.email) c = (db.chats(500) || []).find(x => String(x.email || '').toLowerCase() === String(st.email).toLowerCase() && x.status !== 'done');
      if (!c) return 0;
      const have = db.getMessages(st.id) || [];
      if (have.some(m => m.author === CARRIED(c.id))) return 0;
      const msgs = db.chatMessages(c.id) || [];
      if (!msgs.length) return 0;
      db.addMessage(st.id, 'them', 'Your website chat with us' + (c.created_at ? ' from ' + String(c.created_at).slice(0, 10) : '') + ' is below, so the whole conversation is in one place.', '', CARRIED(c.id));
      msgs.forEach(m => db.addMessage(st.id, m.sender === 'me' ? 'me' : 'them', m.body, '', m.sender === 'me' ? '' : (m.who || 'Glovels')));
      db.addChatMessage(c.id, 'them', '[Moved to ' + st.name + '\'s account — continue under Students → Messages]', 'Glovels');
      db.setChatStatus(c.id, 'done');
      live.toAllStaff('chat', { id: c.id, kind: 'moved', at: new Date().toISOString() });
      db.log(st.name, 'website chat moved to account', c.name + ' → ' + st.email);
      return msgs.length;
    } catch (e) { return 0; }
  }

  route('POST', '/api/inbound/brevo', async (req, res) => {
    if (!INBOUND_KEY || !INBOUND_DOMAIN) return json(res, 503, { error: 'Inbound email is not set up' });
    const k = String((new URL(req.url, 'http://x')).searchParams.get('k') || '');
    const a = Buffer.from(k), b0 = Buffer.from(INBOUND_KEY);
    if (a.length !== b0.length || !crypto.timingSafeEqual(a, b0)) return json(res, 403, { error: 'Wrong key' });
    const body = await readJson(req, MAX_WEBHOOK_BODY);
    let took = 0;
    for (const it of [].concat(body.items || [])) {
      try {
        if (it && it.Spam && Number(it.Spam.Score) > 5) continue;
        const to = [].concat(it.To || [], it.Cc || []).map(x => String((x && x.Address) || '').toLowerCase());
        let hit = null;
        for (const addr of to) {
          const m = /^chat-(\d+)-([a-f0-9]{10})@(.+)$/.exec(addr);
          if (m && m[3] === INBOUND_DOMAIN && m[2] === chatCheck(m[1])) { hit = Number(m[1]); break; }
        }
        if (!hit) continue;
        const c = db.chatById(hit);
        if (!c) continue;
        const from = String((it.From && it.From.Address) || '').toLowerCase();
        let text = String(it.ExtractedMarkdownMessage || it.RawTextBody || '').trim();
        if (!text) continue;
        text = text.slice(0, 2000);
        const stranger = c.email && from && from !== String(c.email).toLowerCase();
        if (stranger) text = '(by email from ' + from + ') ' + text;
        const st = c.email ? db.studentByEmail && db.studentByEmail(String(c.email).toLowerCase()) : null;
        if (st && st.role === 'student' && (db.getMessages(st.id) || []).some(m => m.author === CARRIED(c.id))) {
          db.addMessage(st.id, 'me', text, '');
          const msgs = stateFor(st).msgs;
          live.toThread(st.id, st.counsellor_id, 'message', { studentId: st.id, studentName: st.name, msg: msgs[msgs.length - 1] });
        } else {
          const m = db.addChatMessage(c.id, 'me', text, c.name + ' (email)');
          if (c.status === 'done') db.setChatStatus(c.id, 'open');
          live.toAllStaff('chat', { id: c.id, name: c.name, kind: 'message', t: text, at: m.created_at });
          leadArrived({ kind: 'chat-msg', row: leadForChat(c), chatId: c.id, name: c.name, text });
        }
        db.log(c.name, 'answered a chat by email', from);
        took++;
      } catch (e) { /* one bad item does not lose the others */ }
    }
    return json(res, 200, { ok: true, took });
  }, { open: true });

  /* The link in that email: this browser joins the same chat, and the chat
     box opens on the home page. */
  route('GET', '/api/chat/open', async (req, res) => {
    const q = (new URL(req.url, 'http://x')).searchParams;
    const t = String(q.get('t') || '');
    const toSignup = q.get('to') === 'signup';
    const c = t && t.length <= 200 ? db.chatByToken(t) : null;
    const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
    if (c) headers['Set-Cookie'] = chatCookie(c.token);
    res.writeHead(200, headers);
    res.end('<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Glovels chat</title>'
      + (toSignup
        ? '<script>location.replace("/login.html?signup=1&next=" + encodeURIComponent("/messages"))</script>'
        : '<script>try{sessionStorage.setItem("glovels_chat_open","1")}catch(e){}location.replace("/")</script>')
      + '<p style="font-family:system-ui,sans-serif">Opening your chat… <a href="/">Continue</a></p>');
    return true;
  }, { open: true, soft: true });

  route('GET', '/api/chat', async (req, res, s) => {
    /* 3 Nov (owner): the widget says "Live now" when a staff screen is open
       and "Someone will reply" when none is — never the office hours. A
       count of open staff screens is all it needs; who they are stays here. */
    const staffOnline = !!(live && live.counts && live.counts().staff > 0);
    if (s && s.role === 'student') return json(res, 200, Object.assign({ staffOnline }, studentThread(s)));
    const c = chatOf(req);
    if (c) guestSeen(c);
    return json(res, 200, c ? Object.assign({ signedIn: false, staffOnline }, chatShape(c))
                            : { signedIn: false, staffOnline, messages: [], started: false });
  }, { open: true, soft: true });

  route('POST', '/api/chat/start', async (req, res, s) => {
    if (await guardForm(req, res)) return true;
    if (s && s.role === 'student') return json(res, 200, studentThread(s));

    const b = await readJson(req);
    /* Three new conversations an hour from one address. A student who closes
       the tab and comes back is fine; a script opening threads in a loop fills
       the office's screen with nothing. */
    if (floodedBy(clientIp(req), 'chat', 3, 60 * 60 * 1000)) return slowDown(res);
    const name = String(b.name || '').trim().slice(0, 80);
    if (!name) return json(res, 422, { error: 'Your name, so we know who we are talking to.' });

    /* Patch 278 (owner, 7 Nov: "I want mobile no and email id both"): the
       chat box asks for both, and both are needed. The one-box `contact`
       form (an older page still open, the app) keeps working as it did. */
    if (b.phone !== undefined || b.email !== undefined) {
      const ph = String(b.phone || '').trim().slice(0, 40);
      const em = String(b.email || '').trim().toLowerCase().slice(0, 120);
      if (!(anyPhone(ph) || validPhone(ph))) return json(res, 422, { error: 'Your mobile number, with its country code.' });
      if (!validEmail(em)) return json(res, 422, { error: 'Your email address — that one does not look right.' });
      b.contact = ph;
      b.email2 = em;
    }
    const contact = String(b.contact || '').trim().slice(0, 120);

    const isEmail = contact.includes('@');
    /* Patch 274: any country. The box sends the number with its country code
       (assets/phone-cc.js); it used to keep the last ten digits and put +91
       in front, so a Lahore 0333 861 9199 was stored as +91 333 861 9199. */
    const phone = !isEmail && (anyPhone(contact) || validPhone(contact)) ? storePhone(contact) : '';
    if (isEmail && !validEmail(contact)) {
      return json(res, 422, { error: 'That email address does not look right.' });
    }
    if (!isEmail && !phone) {
      return json(res, 422, { error: 'Your mobile number with its country code, or an email address.' });
    }

    /* One chat per browser. Coming back the next day continues the same
       conversation rather than starting a second one a different counsellor
       picks up with no history. */
    const existing = chatOf(req);
    if (existing) return json(res, 200, Object.assign({ signedIn: false }, chatShape(existing)));

    const token = newToken();
    const email = b.email2 || (isEmail ? contact.toLowerCase() : '');
    const c = db.createChat(token, {
      name, phone, email,
      page: String(b.page || '').slice(0, 200),
    });

    /* A chat is a lead. It goes in the enquiries book the same as the form, so
       nobody has to remember to look in two places for the same person. */
    let chatLead = null;
    try {
      const from = sourceOf(req, { consent: 'chat', referrer: b.referrer });
      chatLead = db.fileEnquiry({
        name, phone, email,
        destination: '', consent: 'chat', sourcePage: String(b.page || '').slice(0, 200),
        source: from.source, campaign: from.campaign,
        referrer: String(req.headers.referer || '').slice(0, 200),
      });
    } catch (e) { /* a lead that could not be filed must not lose the chat */ }

    live.toAllStaff('chat', { id: c.id, name: c.name, at: c.created_at, kind: 'started' });
    leadArrived({ kind: 'chat', row: chatLead && chatLead.id ? chatLead : null, chatId: c.id, name: c.name });
    return json(res, 200, Object.assign({ signedIn: false }, chatShape(c)),
      { 'Set-Cookie': chatCookie(token) });
  }, { open: true, soft: true });

  route('POST', '/api/chat/send', async (req, res, s) => {
    const b = await readJson(req);
    const body = String(b.body || '').trim().slice(0, 2000);
    if (!body) return json(res, 422, { error: 'Nothing to send' });
    /* Starting a chat is limited; sending into one was not, so a single
       cookie could push messages at every counsellor's screen for as long
       as it liked. Two a second, sustained, is more than a person types. */
    if (floodedBy(clientIp(req), 'chat-send', 120, 60 * 1000)) return slowDown(res);

    /* Signed in: this is their real conversation with their counsellor. */
    if (s && s.role === 'student') {
      db.addMessage(s.id, 'me', body, '');
      const msgs = stateFor(s).msgs;
      /* The same shape the Messages screen's own sends produce, so a message
         typed into the chat box lands in the counsellor's open thread exactly
         as one typed into the full screen does. Two shapes for one event is how
         a message arrives live on one screen and not the other. */
      live.toThread(s.id, s.counsellor_id, 'message', {
        studentId: s.id, studentName: s.name, msg: msgs[msgs.length - 1],
      });
      const counsellor = s.counsellor_id ? db.studentById(s.counsellor_id) : null;
      const target = counsellor || db.staffByRole('admin')[0] || null;
      if (target && !live.isOnline('staff', target.id)) {
        notify.notify({
          to: target.email, phone: target.phone,
          email: EMAILS.newStudentMessage({
            studentName: s.name, studentEmail: s.email, body, siteUrl,
          }),
          whatsapp: { text: `New Glovels message from ${s.name}: "${body.slice(0, 120)}"` },
        }).catch(() => {});
      }
      return json(res, 200, studentThread(s));
    }

    const c = chatOf(req);
    if (!c) return json(res, 409, { error: 'Tell us your name first.' });
    /* Patch 221: somebody answered in the last five minutes — they are on
       it, and the screens hear the message without a phone buzzing. Read
       before this message is added. */
    const prior = db.chatMessages(c.id) || [];
    const lastReply = prior.filter(x => x.sender === 'them').map(x => x.created_at).sort().pop() || '';
    const m = db.addChatMessage(c.id, 'me', body, c.name);
    live.toAllStaff('chat', {
      id: c.id, name: c.name, kind: 'message', t: body, at: m.created_at,
    });
    leadArrived({ kind: 'chat-msg', row: leadForChat(c), chatId: c.id, name: c.name, text: body,
      quiet: !!lastReply && Date.now() - new Date(lastReply).getTime() < 5 * 60 * 1000 });
    return json(res, 200, Object.assign({ signedIn: false }, chatShape(db.chatById(c.id))));
  }, { open: true, soft: true });

  /* The visitor's live channel. Keyed by the cookie, so it cannot be used to
     listen to anybody else's conversation. */
  route('GET', '/api/chat/live', async (req, res) => {
    const c = chatOf(req);
    if (!c) return json(res, 404, { error: 'No chat here yet' });
    guestSeen(c);
    live.subscribe(req, res, { id: c.token, role: 'guest' });
    return true;
  }, { open: true });

  /* ------------------------------------------------------- the AI studio */
  /*
   * The SOP and LOR studio.
   *
   * The drafting moved off the page and onto the server for three reasons, in
   * order of how much they matter:
   *
   *   The wording is editable. It lives in the `writing` content block, so the
   *   office rewrites how a draft opens without a developer and without a
   *   rebuild.
   *
   *   A draft can be kept. A student who is signed in gets theirs saved, sees
   *   it in their portal, and their counsellor sees it too — which is the
   *   point, since the thing being sold is a human rewrite of exactly this.
   *
   *   The phrasing is not in the page source for anyone to lift.
   *
   * Open to visitors who are not signed in: the studio sits on the public home
   * page and asking people to make an account before they can see what it does
   * is how you find out nobody tries it. Signed out, the draft is returned and
   * not stored.
   */
  const DRAFT_LIMIT = 40;                     // per address, per hour
  const draftHits = new Map();
  function draftAllowed(ip) {
    const now = Date.now();
    const rec = draftHits.get(ip);
    if (!rec || now - rec.first > 36e5) { draftHits.set(ip, { n: 1, first: now }); return true; }
    rec.n++;
    if (draftHits.size > 5000) {
      for (const [k, v] of draftHits) if (now - v.first > 36e5) draftHits.delete(k);
    }
    return rec.n <= DRAFT_LIMIT;
  }

  route('POST', '/api/ai/draft', async (req, res, s) => {
    if (!content) return noContent(res);
    if (!draftAllowed(clientIp(req))) {
      return json(res, 429, {
        error: 'That is a lot of drafts in one hour. Try again shortly, or talk to a '
             + 'counsellor — they can write it with you.',
      });
    }

    const b = await readJson(req);
    const kind = b.kind === 'lor' ? 'lor' : 'sop';
    const bank = content.get('writing');

    /* Refusing an empty pick here as well as in the page. The page's check is a
       courtesy; this one is the rule, because a draft assembled from nothing is
       four sentences of scaffolding with no evidence in them — exactly the
       thing this studio must never produce. */
    const picked = (Array.isArray(b.signals) ? b.signals : []).filter(Boolean);
    if (!picked.length) {
      return json(res, 422, {
        error: kind === 'sop'
          ? 'Pick at least one thing for the draft to draw on.'
          : 'Pick at least one thing the referee actually saw.',
      });
    }

    /* Patch 160 (D7): the letter needs the programme, as the statement always
       has — and the university too, because a reference written to "this
       programme at your chosen university" is not one anybody can send. The
       statement keeps its one requirement: its page asks for the programme
       and a student writing to a shortlist of six fills the university in
       by hand on each copy. */
    if (!String(b.programme || '').trim()) {
      return json(res, 422, { error: 'Which programme is this for? Type its name — the draft is written to it.' });
    }
    if (kind === 'lor' && !String(b.university || '').trim()) {
      return json(res, 422, { error: 'Which university is this for? Type its name — the letter is written to it.' });
    }
    const out = WRITING.draft(bank, {
      kind,
      programme: b.programme, university: b.university,
      signals: picked, motives: b.motives,
      /* What each ticked thing actually was, in the student's own words. The
         writer takes these verbatim and drops any whose chip is not ticked. */
      details: b.details,
      who: b.who, span: b.span, instance: b.instance,
    }, b.pass);

    if (!out.paragraphs.length) {
      return json(res, 500, {
        error: 'The studio has nothing to write with at the moment. A counsellor can '
             + 'write it with you — tell them the writing bank is empty.',
      });
    }

    /* Saved only for a signed-in student. Staff drafting on a student's behalf
       is a different feature and would need to say whose it is. */
    let saved = null;
    if (s && s.role === 'student') {
      const row = db.addDraft(s.id, out);
      saved = { id: row.id, at: row.created_at };
    }

    return json(res, 200, { draft: out, saved });
  }, { open: true, soft: true });

  /* The chips the studio shows. Labels and keys only — the phrases stay on the
     server, both because the page has no use for them and because they are the
     part worth keeping off a competitor's clipboard. */
  route('GET', '/api/ai/chips', async (req, res) => {
    if (!content) return noContent(res);
    const w = content.get('writing');
    /* Key and label, plus the question this chip asks once it is ticked and an
       example to put in the box. Never the phrase: what the draft is allowed
       to SAY stays on the server, so a page cannot dictate a claim. `ask` and
       `eg` are prompts to the student and assert nothing. */
    const strip = a => (a || []).map(c => ({
      key: c.key, label: c.label, ask: c.ask || '', eg: c.eg || '',
    }));
    return json(res, 200, {
      sop: { signals: strip(w.sop.signals), motives: strip(w.sop.motives) },
      lor: { signals: strip(w.lor.signals) },
    });
  }, { open: true });

  route('GET', '/api/ai/drafts', async (req, res, s) => {
    if (!s) return json(res, 401, { error: 'Please sign in' });
    return json(res, 200, { drafts: draftsFor(s.id) });
  });

  route('DELETE', /^\/api\/ai\/draft\/(\d+)$/, async (req, res, s, m) => {
    if (!s) return json(res, 401, { error: 'Please sign in' });
    db.deleteDraft(s.id, Number(m[1]));
    return json(res, 200, { deleted: true, drafts: draftsFor(s.id) });
  });

  /* --------------------------------------------------------- catalogue */

  /* The home page reads this, so a university added on the operations screen
     shows up in the finder without anyone rebuilding the site. */
  /* 10 Oct: suggestions for the tag search — what the home page, Find
     University and the counsellor's boxes offer as somebody types. From the
     dictionary (assets/tags-de.json); when nothing in it matches, programme
     names from the catalogue, as type 'Programme', so a course the sheet
     never tagged can still be reached. Names here are the public ones. */
  route('GET', '/api/tags', async (req, res) => {
    const qs = url.parse(req.url, true).query;
    const q = String(qs.q || '').trim().slice(0, 80);
    const limit = Math.max(1, Math.min(60, Number(qs.limit) || 24));
    const types = String(qs.types || '').split(',').map(t => t.trim()).filter(Boolean);
    if (q.length < 2) return json(res, 200, { suggestions: [] });
    /* Patch 183 (secrecy, review 31 Oct): this box is open to anyone, and it
       handed a signed-out visitor German PUBLIC programme names ("Manuscript
       Cultures · 1") with counts. Now, unless the viewer is staff or the
       office has published names: no count on any suggestion, and a
       programme name is offered only when a row the viewer may see named
       carries it (a private one, or a public one their package names). */
    const ent = entitlement(req);
    const open = ent.staff || ent.gate === 'open' || ent.gate === 'names';
    const namedProg = open ? null : namedProgrammeKeys(ent);
    const allowed = sg => sg.type !== 'Programme' || open || namedProg.has(TAGS.fold(sg.value));
    let suggestions = TAGS.suggest(q, { limit: Math.min(60, limit * 2), types: types.length ? types : null }).filter(allowed).slice(0, limit);
    if (!suggestions.length && (!types.length || types.includes('Programme'))) {
      const seen = new Set();
      const rows = (typeof db.searchRows === 'function' ? db.searchRows(q, 200).map(UNIS.fromRow) : cat().filter(p => TAGS.match(p, [], q)));
      rows.forEach(p => {
        const name = String(p.program || '').trim();
        const k = TAGS.fold(name);
        if (!name || !k || seen.has(k) || p.searchOnly) return;
        if (p.isPublic && !ent.mayName(p)) return;
        seen.add(k);
        suggestions.push({ value: name, type: 'Programme', count: 1 });
      });
      suggestions = suggestions.slice(0, limit);
    }
    if (!ent.staff) suggestions = suggestions.map(sg => { const o = Object.assign({}, sg); delete o.count; return o; });
    return json(res, 200, { suggestions });
  }, { open: true });

  /* Round 169 (WEB-06): the universities a Find University search names —
     by name, short name, alias or city (server/unisearch.js). Both keys of
     each: the real one a named row carries and the stand-in a locked row
     carries, so the browser can keep the rows without ever being told the
     name behind a locked one. */
  /*
   * Round 175: what THIS viewer may be told about public universities — one
   * answer, read by /api/catalogue and /api/find/unis alike, so the search
   * box can never name a university the catalogue withholds.
   *
   *   gate   the office's setting (gated / names / open)
   *   quota  public universities the viewer's biggest paid order reveals
   *   named  the real uKeys of the public universities that order names,
   *          spent first on the viewer's own shortlist, then in catalogue
   *          order — the same walk /api/catalogue takes, so the two agree
   *   mayName(p)  whether a public row comes back with its name
   */
  /* Patch 183: the folded programme names a viewer may be offered — every
     private on-site programme, plus the public ones at universities their
     package names. The private list is remembered per catalogue version. */
  let progNameMemo = null;
  function namedProgrammeKeys(ent) {
    const v = typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0;
    if (!progNameMemo || progNameMemo.v !== v) {
      const rows = typeof db.programmeNamesOnSite === 'function' ? db.programmeNamesOnSite()
        : cat().filter(p => !p.searchOnly).map(p => ({ program: p.program, university: p.university, is_public: p.isPublic }));
      const priv = new Set(), pubByUni = new Map();
      rows.forEach(r => {
        const k = TAGS.fold(r.program);
        if (!k) return;
        if (!r.is_public) priv.add(k);
        else { const u = UNIS.uKeyOf(r.university); if (!pubByUni.has(u)) pubByUni.set(u, []); pubByUni.get(u).push(k); }
      });
      progNameMemo = { v, priv, pubByUni };
    }
    if (!ent.named || !ent.named.size) return progNameMemo.priv;
    const out = new Set(progNameMemo.priv);
    ent.named.forEach(u => (progNameMemo.pubByUni.get(u) || []).forEach(k => out.add(k)));
    return out;
  }
  /* Patch 180: { id, uKey } of every public on-site row, in rowsOnSite order. */
  const publicWalk = () => (typeof db.publicOnSite === 'function'
    ? db.publicOnSite().map(r => ({ id: r.id, uKey: UNIS.uKeyOf(r.university) }))
    : cat().filter(p => p.isPublic && !p.searchOnly).map(p => ({ id: p.id, uKey: p.uKey })));
  /* Patch 180: on-site rows as the finder reads them, without reading them
     all. findCandidates narrows in the database on what it can (destination,
     level, field, how one applies); the finder's own rules run on the rest.
     Over CAND_MAX the words typed narrow it too; `more` says it was cut. */
  const CAND_MAX = 4000;
  function candidatesFor(f, extra) {
    if (typeof db.findCandidates !== 'function') {
      return { rows: cat().filter(p => !p.searchOnly && (!extra || !extra.publicOnly || p.isPublic)), more: false };
    }
    const base = Object.assign({ country: f.country, level: f.level, field: f.field, apply: f.apply, sort: f.sort, limit: CAND_MAX }, extra || {});
    /* 3 Nov (live scale): with words typed, ask the full-text index FIRST.
       This read the whole on-site set (4,001 wide rows, "more"), and only
       then the narrowed set — two reads of 4,000 rows for every "business"
       or "london", 600 ms of the search. The broad read is now the fallback
       for words the index does not know (a feature such as "moi", a tag),
       which find.js's own matching still answers. */
    let got = null;
    if (f.q) {
      const ix = uniIndex();
      const keys = new Set(require('./unisearch.js').match(ix.rows, f.q));
      const names = [...new Set(ix.rows.filter(r => keys.has(r.uKey)).map(r => r.university))];
      const narrowed = db.findCandidates(Object.assign({}, base, { match: f.q, universities: names }));
      if (narrowed.rows.length) got = narrowed;
    }
    if (!got) got = db.findCandidates(base);
    return { rows: got.rows.map(UNIS.fromRow), more: !!got.more };
  }
  /* A named row as the finder receives it (the same shape /api/catalogue
     has always sent): staff see the office's row; a visitor or student gets
     an indicative fee withheld, and with the "names" gate no fee at all. */
  /* 3 Nov (live scale): a row's tags, once per row until the catalogue
     changes (tags.js memoTagsOf) — derive() ran for 4,000 rows a search. */
  const tagsOfMemo = TAGS.memoTagsOf(() => (typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0), 12000);
  function namedShape(ent, p) {
    if (ent.staff) return Object.assign({}, p, { tags: tagsOfMemo(p) });
    if (p.isPublic && ent.gate === 'names') return Object.assign({}, UNIS.publicFee(p), { totalInr: 0, freeTuition: false, feeHidden: true, tags: tagsOfMemo(p) });
    return Object.assign({}, UNIS.publicFee(p), { tags: tagsOfMemo(p) });
  }
  /* The finder's facet lists over every on-site row, remembered until the
     catalogue changes (and for an hour at most — the open terms move with
     the calendar). Four columns a row. */
  let facetMemo = null;
  function onSiteFacets() {
    const v = typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0;
    if (facetMemo && facetMemo.v === v && Date.now() - facetMemo.at < 60 * 60 * 1000) return facetMemo.facets;
    const rows = typeof db.facetRowsOnSite === 'function'
      ? db.facetRowsOnSite().map(r => ({ country: r.country, level: r.level, field: r.field,
        intakes: (() => { try { return JSON.parse(r.intakes) || []; } catch (e) { return []; } })() }))
      : cat().filter(p => !p.searchOnly && p.level && p.field);
    const facets = FIND.facetValues(rows);
    facetMemo = { v, at: Date.now(), facets };
    return facets;
  }

  function entitlement(req) {
    const me_ = me(req);
    const me_orders = me_ ? db.ordersFor(me_.id) : [];
    const earned = me_orders.filter(o => UNLOCKS.has(o.status));
    const quota = earned.reduce((n, o) => Math.max(n, Number(o.public_unis || 0)), 0);
    let gate = 'gated';
    try {
      const f = content && content.get('finder');
      if (f && f.gate) gate = f.gate;
    } catch (e) { /* the strictest reading is the safe one */ }
    const named = new Set();
    if (me_ && quota) {
      const mine = new Set(db.getShortlist(me_.id)
        .filter(r => r.is_public).map(r => String(r.prog_id)));
      /* Patch 180: the public on-site rows, four columns from the database,
         in the catalogue's order — not every on-site row mapped (60,000 once
         the UK and USA are listed) to walk the few hundred public ones. */
      const pubs = publicWalk();
      if (mine.size) {
        for (const p of pubs) {
          if (named.size >= quota) break;
          if (!mine.has(String(p.id))) continue;
          named.add(p.uKey);
        }
      }
      for (const p of pubs) {
        if (named.has(p.uKey)) continue;
        if (named.size >= quota) break;
        named.add(p.uKey);
      }
    }
    /* Round 176: signed-in staff keep everything — the office reads the
       catalogue it keeps; the cap and the withholding are for visitors and
       students. */
    const staff = !!(me_ && me_.role && me_.role !== 'student' && me_.role !== 'partner');
    const mayName = p => !p.isPublic || staff || gate === 'open' || gate === 'names' || named.has(p.uKey);
    return { me: me_, gate, quota, named, mayName, staff };
  }

  /* Round 176 (owner, go-live): what a locked public row looks like to a
     viewer whose package does not cover it — the facts the filters read and
     nothing that names it. Shared by /api/catalogue and /api/find/locked so
     the two cannot drift. `nonce` salts the stand-in keys per response
     (round 175). */
  const LOCKED_CAP = FIND.LOCKED_CAP;
  function lockedPlaceholder(p, nonce) {
    /* Round 178: an indicative fee never travels on a locked row either. */
    p = UNIS.publicFee(p);
    return {
      ...(p.feeHidden ? { feeHidden: true } : {}),
      id: OPAQUE_SALTED(nonce, 'p', p.id), country: p.country, level: p.level, field: p.field,
      /* What it is about — never who it is (tags.js publicTags). */
      tags: TAGS.publicTags(p),
      band: p.band, isPublic: true, fit: p.fit, intakes: p.intakes,
      /* Whether applying costs anything travels on a locked row, for the
         same reason the CGPA bar does: it is a fact about what this row
         would ask of you, not a way to tell which university it is. */
      feeModel: p.feeModel,
      totalInr: p.totalInr, freeTuition: (p.totalInr || 0) === 0,
      /* The CGPA it asks for, and the German grade: requirements, not
         identities — withholding them would make the finder judge a locked
         row by the country's rule and a named one by its own. */
      minCgpa: p.minCgpa == null ? null : p.minCgpa,
      germanGpa: p.germanGpa == null ? null : p.germanGpa,
      reqs: p.reqs,
      /* uKey groups the rows of one university inside THIS response (salted
         per response, round 175); featured/featureSort say where the row
         sits. No nLen / uLen: the blur is a fixed width (find.js). */
      uKey: OPAQUE_SALTED(nonce, 'u', p.uKey), featured: p.featured, featureSort: p.featureSort,
    };
  }
  /* The rows this viewer is NOT entitled to name: the locked set. */
  /* Patch 180: the public on-site rows from the database (a few thousand at
     most — every non-German destination is private), not the whole on-site set. */
  const lockedRowsFor = ent => candidatesFor({}, { publicOnly: true, limit: 20000 }).rows.filter(p => p.isPublic && !ent.mayName(p));
  /* Light throttle on the two open catalogue reads, per address: a page
     asks a few times a minute, a script walking every filter does not. */
  const FIND_BUDGET = 240, FIND_WINDOW_MS = 60 * 1000;
  /* FIND.run over the locked set, per filter string, for a minute. The
     cache holds REAL rows (the server's own), never the salted placeholders,
     so every response is salted afresh. Keyed on the viewer's entitlement
     too, so a student's cache line is not a visitor's. */
  const lockedRunCache = new Map();
  const lockedSetCache = new Map();
  function lockedMatches(ent, f) {
    const key = FIND.toQuery(f) + '|' + ent.gate + '|' + [...ent.named].sort().join(',') + '|' + (ent.staff ? 's' : '');
    const now = Date.now();
    const hit = lockedRunCache.get(key);
    if (hit && now - hit.at < 60 * 1000) return hit.rows;
    /* 3 Nov (live scale): the locked set — every public on-site row this
       viewer may not name, read, mapped and given its public tags — is the
       same for every filter this viewer tries; it was rebuilt on every
       distinct filter (650 ms of a 2.5 s finder miss at 68,000 rows). Kept
       per viewer-entitlement for a minute, or until the catalogue changes;
       only FIND.run over it is per filter. */
    const entKey = ent.gate + '|' + [...ent.named].sort().join(',') + '|' + (ent.staff ? 's' : '');
    const v = typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0;
    let set = lockedSetCache.get(entKey);
    if (!set || set.v !== v || now - set.at > 60 * 1000) {
      const rows = lockedRowsFor(ent).filter(p => p.level && p.field);
      /* Run on a shape that find.js reads as locked (no `university`), but
         keep the real row behind each one so the placeholder is made from it. */
      /* Round 178: filtered on what the viewer may see — an indicative fee
         is not there to be narrowed on by budget. */
      set = { v, at: now, shaped: rows.map(p => Object.assign({}, UNIS.publicFee(p), { university: '', program: '', tags: TAGS.publicTags(p), _real: p })) };
      if (lockedSetCache.size >= 20) lockedSetCache.delete(lockedSetCache.keys().next().value);
      lockedSetCache.set(entKey, set);
    }
    const shaped = set.shaped;
    const R = FIND.run(shaped, f, REQS, { countries: countryMap(), uniKeys: null, noFacets: true });
    const out = R.rows.map(p => p._real);
    if (lockedRunCache.size > 500) {
      for (const [k, v] of lockedRunCache) if (now - v.at > 60 * 1000) lockedRunCache.delete(k);
    }
    lockedRunCache.set(key, { at: now, rows: out });
    return out;
  }

  /* The universities the words name, among the on-site rows this viewer may
     see named. Patch 180: the full-text index finds the candidates (by
     university, short name, city, programme, field) rather than every
     on-site row being read; unisearch.js then decides as it always has. */
  let uniIndexMemo = null;
  function uniIndex() {
    const v = typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0;
    if (uniIndexMemo && uniIndexMemo.v === v) return uniIndexMemo;
    const rows = (typeof db.uniNamesOnSite === 'function' ? db.uniNamesOnSite() : cat().filter(p => !p.searchOnly)
      .map(p => ({ university: p.university, short_name: p.shortName, city: p.city, is_public: p.isPublic })))
      .map(r => ({ university: r.university, shortName: r.short_name || '', city: r.city || '', uKey: UNIS.uKeyOf(r.university), isPublic: !!r.is_public }));
    const anyPrivate = new Set(rows.filter(r => !r.isPublic).map(r => r.uKey));
    uniIndexMemo = { v, rows, anyPrivate };
    return uniIndexMemo;
  }
  function namedUniKeys(ent, q) {
    /* Patch 180: one line per university (name, short name, city) from the
       database, remembered until the catalogue changes — unisearch.js matches
       on it exactly as before (acronyms, logo aliases, cities) — and a public
       university's key comes back only when this viewer may see it named. */
    const ix = uniIndex();
    return require('./unisearch.js').match(ix.rows, q)
      .filter(k => ix.anyPrivate.has(k) || ent.mayName({ isPublic: true, uKey: k }));
  }

  route('GET', '/api/find/unis', async (req, res) => {
    if (guard && guard.enabled && !(actorOf(req) || {}).staff && guard.robot(req)) return json(res, 403, { keys: [] });
    const q = String(url.parse(req.url, true).query.q || '').trim().slice(0, 80);
    if (q.length < 2) return json(res, 200, { keys: [] });
    /* Round 175: only the universities this viewer would see NAMED. A locked
       row's key is salted per /api/catalogue response and never matches
       anything handed out here, and a hidden university's real key is not
       handed out either — so typing "Aalen" signed out lights up nothing. */
    const ent = entitlement(req);
    const real = namedUniKeys(ent, q);
    return json(res, 200, { keys: real });
  }, { open: true });

  const catalogueCache = new Map();
  /* 3 Nov (load test): the baked ids that are off the site — one query per
     baked id per request before; the same list until the catalogue changes. */
  let inactiveMemo = null;
  function inactiveBaked() {
    const v = typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0;
    if (!inactiveMemo || inactiveMemo.v !== v) {
      inactiveMemo = { v, ids: (typeof bakedIds === 'function' ? bakedIds() : db.programmes(true).map(r => r.id))
        .filter(id => { const r = db.programme(id); return r && (!r.active || r.search_only); }) };
    }
    return inactiveMemo.ids;
  }
  function buildCatalogue(ent, gate, quota, mayShow) {
    const named = ent.named;
    const SAMPLE_PER_COUNTRY = 300;
    const facetsAll = onSiteFacets();
    const seenIds = new Set();
    const all = [];
    const take = list => list.forEach(p => { const k = String(p.id); if (seenIds.has(k)) return; seenIds.add(k); all.push(p); });
    take(candidatesFor({}, { publicOnly: true, limit: 20000 }).rows);
    let sampled = false; let spent = 0;
    (facetsAll.country || []).forEach(code => {
      const got = candidatesFor({ country: code }, { privateOnly: true, limit: SAMPLE_PER_COUNTRY });
      if (got.more) sampled = true;
      take(got.rows);
    });
    /* In the order the catalogue always came (rowsOnSite: by university),
       so anything that takes "the first" of a kind still gets the same one. */
    all.sort((a, b) => (a.university < b.university ? -1 : a.university > b.university ? 1 : 0));
    const named_ = [], lockedReal = [];
    all.forEach(p => {
      /* 10 Oct: the tags the home page's tag search narrows on — the
         office's where imported, derived from the row otherwise. A locked
         row carries them too, less the ones that would name it. */
      /* Round 178 (owner, 30 Oct): an agent-portal fee is indicative — the
         office sees it, flagged; a visitor or a student gets the row with
         no fee (UNIS.publicFee: totalInr 0, feeHidden, no band). */
      if (ent.staff) return named_.push(Object.assign({}, p, { tags: TAGS.tagsOf(p) }));
      if (!p.isPublic) return named_.push(Object.assign({}, UNIS.publicFee(p), { tags: TAGS.tagsOf(p) }));   // never gated
      if (gate === 'open') return named_.push(Object.assign({}, UNIS.publicFee(p), { tags: TAGS.tagsOf(p) }));
      if (gate === 'names') {
        /* The name, and enough to place it, but not what it costs. */
        return named_.push(Object.assign({}, UNIS.publicFee(p), { totalInr: 0, freeTuition: false, feeHidden: true, tags: TAGS.tagsOf(p) }));
      }
      const mayName = quota > 0 && mayShow(p);
      if (mayName) spent = named.size;
      if (mayName) named_.push(Object.assign({}, UNIS.publicFee(p), { tags: TAGS.tagsOf(p) }));
      else lockedReal.push(p);
    });
    void spent;
    return { facetsAll, named_, lockedReal, sampled };
  }

  route('GET', '/api/catalogue', async (req, res) => {
    /* 3 Nov (pen test): the same door /api/find/unis shuts — a crawler or a
       script gets nothing from the catalogue sample either. The page's own
       fetch is a browser and passes. */
    if (guard && guard.enabled && !(actorOf(req) || {}).staff && guard.robot(req)) return json(res, 403, { error: 'Searches are for people using a browser.', robot: true });
    if (guard && guard.enabled && !(actorOf(req) || {}).staff && guard.robot(req)) return json(res, 403, { error: 'This is for people using a browser.' });
    /*
     * The home page reads this, so a university added on the operations screen
     * shows up in the finder without a rebuild.
     *
     * A PUBLIC university's name is the thing a package buys. So this endpoint —
     * which anyone can call — returns the facts a locked row needs to render
     * (country, level, field, band, fee band, deadlines, and the LENGTH of the
     * name so the blurred placeholder is the right width) and not the name
     * itself. Private universities were never gated and come back in full.
     *
     * Signed in with a paid order, the names come back up to what that package
     * covers — decided here, from the order, not from anything the browser says.
     *
     * ⚠️ unlocked.json is still served as a static file and does leak the names.
     * It is the last piece of the old build to remove; this endpoint does not
     * widen the hole.
     */
    /*
     * The BIGGEST paid entitlement, not the most recent order.
     *
     * Two changes here, both of which matter once money moves. It used to take
     * `ordersFor(id)[0]` — the newest order, whatever its state — so an order
     * that had only been created would unlock the names before anybody paid for
     * them, and a small package bought after a large one would take the large
     * one's universities away again.
     *
     * `owing` counts: that is the state on a site with no gateway, where a
     * counsellor collects and the office has decided the student may proceed.
     * `awaiting` does not: a gateway is mid-collection and has not confirmed.
     */
    /* Round 175: the quota, the gate and the universities it names are worked
       out ONCE, in entitlement() above, and shared with /api/find/unis — so
       the search box names exactly the universities this response names. */
    const ent = entitlement(req);
    const quota = ent.quota;
    /* Round 175: a fresh salt for the locked rows' university keys. */
    const nonce = OPAQUE_NONCE();

    /*
     * How much of a public university a visitor who has not paid may see. Set
     * on the Home page screen, under Finder & contact, and enforced HERE
     * because the name has to be withheld by the server — a page that hides it
     * with CSS has already sent it.
     *
     *   gated  the match, not the name. The default, and the business model.
     *   names  the name, not the fee.
     *   open   everything, free to all.
     */
    const gate = ent.gate;

    /* The quota counts UNIVERSITIES, because that is what the package says on
       the card: "Reveals 5 public universities". Counting programmes instead
       spends the allowance on five courses at three universities, which is a
       worse deal than the one that was sold. Every programme at an already
       revealed university is free. */
    const named = ent.named;

    /* Spend the allowance on the universities they have already been given.
     *
     * Without this the quota is spent on whatever the browse list happens to
     * reach first, so a student who bought "three public universities matched
     * to you" gets three names on their shortlist and three DIFFERENT names
     * unlocked in the finder — six universities, three of them a coincidence of
     * scroll order, and no way to tell which three they paid for.
     *
     * Their own shortlist comes first. Whatever is left of the quota is spent
     * as it always was. (Both walks live in entitlement() now — round 175.) */
    const mayShow = p => named.has(p.uKey);

    /* Search-only rows are on their university's page and in the search
       box, not here. Their ids go in `inactive` below, so a row the home
       page was BUILT with and later made search-only comes off the finder
       the way a hidden one does. */
    /* Patch 180: not every on-site row any more — at most SAMPLE_PER_COUNTRY
       a destination (the office's featured first, then by fit), plus every
       public row (a few thousand at most), so the locked dozen is chosen from
       the whole public set as before. The page asks /api/find/match for the
       rows that fit its boxes as they change, so nothing is out of reach;
       sending all 60,000 UK and USA rows to every visitor is what this stops. */
    /* 3 Nov (load test, go-live): everything from here to the capped
       placeholders depends only on the catalogue and on what this viewer may
       name — not on the request — yet it was rebuilt for every call: the
       public set plus 300 rows a destination shaped and tagged, 0.4 s of CPU
       per visit of the home page (which asks twice). Fifty concurrent
       visitors was the ceiling. Kept two minutes per viewer entitlement, as
       /api/find/match keeps its answers (patch 182); every visitor shares one
       line, a student with a package has their own. */
    const catKey = (typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0) + '|' + ent.gate + '|' + [...ent.named].sort().join(',') + '|' + (ent.staff ? 's' : '');
    let built = catalogueCache.get(catKey);
    if (!built || Date.now() - built.at > MATCH_TTL_MS) {
      built = buildCatalogue(ent, gate, quota, mayShow);
      built.at = Date.now();
      catalogueCache.delete(catKey);
      catalogueCache.set(catKey, built);
      while (catalogueCache.size > 50) catalogueCache.delete(catalogueCache.keys().next().value);
    }
    const { facetsAll, named_, lockedReal } = built;
    let sampled = built.sampled;
    /*
     * Round 176 (owner, go-live): "Students should not know how many
     * universities are in the filter at the back end — 30 or 40 — as we only
     * show as per the package selected."
     *
     * Every locked row used to travel as a placeholder — 1,605 of them on
     * the live site — so a visitor could count the hidden set from the JSON
     * or from the page. Now a viewer gets at most LOCKED_CAP placeholders,
     * chosen across countries, levels and fields (find.js capLocked), and the
     * page asks /api/find/locked for the ones that fit a filter as it
     * changes. No total travels, and nothing says how many were left out.
     */
    const capped = FIND.capLocked(lockedReal.map(p => Object.assign({}, p, { _locked: true })), LOCKED_CAP);
    /* Patch 207: "one search output should bring at most 30 records for the
       home page, so the site is faster; in the counsellor login, everything."
       The home page asks with ?limit=30; a visitor gets that many named rows,
       taken across destinations in turn, and the page asks the server for
       what fits each search. Staff are never capped. */
    let namedOut = named_;
    const homeLimit = Number(url.parse(req.url, true).query.limit) || 0;
    if (homeLimit > 0 && !ent.staff && named_.length > homeLimit) {
      /* A student's unlocked (public, named) universities are never cut. */
      const mine = named_.filter(p => p.isPublic);
      const rest = named_.filter(p => !p.isPublic);
      const room = Math.max(10, Math.min(200, homeLimit)) - mine.length;
      namedOut = mine.concat(room > 0 ? takeAcross(rest, room, p => p.country) : []);
      sampled = true;
    }
    const programmes = namedOut.concat(capped.rows.map(p => lockedPlaceholder(p, nonce)));

    return json(res, 200, {
      programmes,
      /* Said out loud, so the page does not have to infer it from the shape of
         the rows it got. */
      gate,
      countries: countryMap(),
      /* Round 176: which values the boxes may offer — over the WHOLE set,
         locked rows included, as plain lists with no count on any value —
         so the dropdowns are complete without carrying the rows. */
      facets: facetsAll,
      /* True when locked rows were left out of this response (never how many). */
      more: capped.more,
      /* Patch 180: true when a destination's named rows were sampled — the
         page then asks /api/find/match for what fits its boxes. */
      sampled,
      /* Explicitly listed, so the page removes exactly what was switched off and
         nothing else. Filtering by "not in this list" would delete every row the
         database has never heard of. */
      inactive: inactiveBaked(),
      /* Round 176: no `unlockedCount` — no number about the public set
         travels to a student or a visitor. The named rows ARE the answer. */
    });
  }, { open: true });

  /*
   * Round 176: the locked rows that fit ONE filter, capped.
   *
   *   GET /api/find/locked?country=&level=&field=&cgpa=&intake=&tags=&q=…
   *     (the same keys FIND.parse / toQuery read — the Find University
   *     address)
   *   → { locked: [placeholder…] (≤ LOCKED_CAP), more: true|false }
   *
   * The server runs the same FIND.run the page runs, over the rows this
   * viewer is not entitled to name, and hands back at most LOCKED_CAP
   * placeholders — opaque id, country, level, field, band, fee band,
   * intakes, public tags, requirements — salted per response. `more` says
   * the cap was hit; nothing says by how much. Cached per filter string
   * for a minute; lightly throttled per address.
   */
  route('GET', '/api/find/locked', async (req, res) => {
    if (floodedBy(clientIp(req), 'find-locked', FIND_BUDGET, FIND_WINDOW_MS)) return slowDown(res);
    const f = FIND.parse(url.parse(req.url).query || '');
    delete f.sort; delete f.view;
    if (guardSearch(req, res, 'm|' + [f.country, f.level, f.field, f.spec, f.q, f.tags].map(v => String(v || '').toLowerCase()).join('|'),
      [f.country || '', f.field || '', f.level || ''].join('|'))) return true;
    const ent = entitlement(req);
    const nonce = OPAQUE_NONCE();
    const matched = lockedMatches(ent, f);
    const capped = FIND.capLocked(matched.map(p => Object.assign({}, p, { _locked: true })), LOCKED_CAP);
    return json(res, 200, { locked: capped.rows.map(p => lockedPlaceholder(p, nonce)), more: capped.more },
      { 'Cache-Control': 'private, no-store' });
  }, { open: true });

  /*
   * Patch 180: the rows that fit ONE set of boxes — named and locked.
   *
   *   GET /api/find/match?country=&level=&field=&…   (FIND.parse keys)
   *   → { named: [row…] (≤ NAMED_CAP, in the finder's order),
   *       locked: [placeholder…] (≤ LOCKED_CAP), more, moreNamed }
   *
   * The home page, /find-university and the portal's browse screens send
   * their boxes here as they change, so a destination with tens of thousands
   * of programmes is searched on the server and only the first screen or so
   * travels. Named rows have the shape /api/catalogue gives them (fees
   * withheld the same way); locked rows are the round-176 placeholders, from
   * the same lockedMatches() /api/find/locked uses. `moreNamed` says the
   * named list was cut — never by how much.
   */
  /* Patch 183 (review): 600 named rows a response (a UK master's search in
     one field is ~465) — the page shows 40 and "Show more" walks the rest
     without asking again. The cache holds 20 answers at that size. */
  const NAMED_CAP = 600;
  /* Patch 207: `n` rows from `list`, one group at a time in turn, keeping
     each group's own order — so a short answer still shows the spread. */
  function takeAcross(list, n, keyOf) {
    const groups = new Map();
    list.forEach(p => { const k = keyOf(p); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); });
    const lists = [...groups.values()], picked = new Set();
    for (let round = 0; picked.size < n; round++) {
      let any = false;
      for (const g of lists) { if (picked.size >= n) break; if (round < g.length) { picked.add(g[round]); any = true; } }
      if (!any) break;
    }
    return list.filter(p => picked.has(p));
  }
  const matchCache = new Map();
  const shapedCache = new Map();   /* 3 Nov: shaped candidates per search (see the match route) */
  const MATCH_CACHE_MAX = 20, MATCH_TTL_MS = 2 * 60 * 1000;
  route('GET', '/api/find/match', async (req, res) => {
    if (floodedBy(clientIp(req), 'find-locked', FIND_BUDGET, FIND_WINDOW_MS)) return slowDown(res);
    const f = FIND.parse(url.parse(req.url).query || '');
    delete f.view;
    /* Patch 208: a "search" is what they looked FOR — destination, level,
       subject, words, tags. Changing their CGPA or scores is not a new one. */
    if (guardSearch(req, res, 'm|' + [f.country, f.level, f.field, f.spec, f.q, f.tags].map(v => String(v || '').toLowerCase()).join('|'),
      [f.country || '', f.field || '', f.level || ''].join('|'))) return true;
    const ent = entitlement(req);
    const nonce = OPAQUE_NONCE();
    /* Patch 182: the same boxes asked again within two minutes (a visitor
       going back, or many visitors trying "data science") are answered
       from memory — keyed on the filter AND on what this viewer may see
       (the gate, the universities their package names, staff or not), and
       dropped the moment the catalogue changes. The REAL rows are kept, so
       every response still salts its placeholders afresh. 50 answers at
       most (~200 rows each). */
    const v = typeof db.catalogueVersion === 'function' ? db.catalogueVersion() : 0;
    const key = FIND.toQuery(f) + '|' + ent.gate + '|' + [...ent.named].sort().join(',') + '|' + (ent.staff ? 's' : '');
    const now = Date.now();
    let hit = matchCache.get(key);
    if (!hit || hit.v !== v || now - hit.at > MATCH_TTL_MS) {
      /* 3 Nov (load test, go-live): the candidates and their shaping are
         the same for every CGPA, score and intake a visitor tries on one
         search (patch 208's definition: destination, level, subject, words,
         tags) — and they were 0.5-0.8 s of the 1 s a miss cost at 4,000
         rows, while the answer cache above keyed on every box, so each
         CGPA was a miss. The shaped candidates are kept two minutes per
         search and viewer entitlement (twelve searches, ~3 MB each); only
         FIND.run (0.1-0.3 s) runs per request. */
      const sKey = v + '|' + ent.gate + '|' + [...ent.named].sort().join(',') + '|' + (ent.staff ? 's' : '') + '|'
        + [f.country, f.level, f.field, f.apply, f.sort, f.q, f.tags].map(x => String(x || '').toLowerCase()).join('|');
      let sc = shapedCache.get(sKey);
      if (!sc || now - sc.at > MATCH_TTL_MS) {
        const cand = candidatesFor(f);
        sc = { at: now, cand, shaped: cand.rows.filter(p => !p.isPublic || ent.mayName(p)).map(p => namedShape(ent, p)) };
        shapedCache.delete(sKey);
        shapedCache.set(sKey, sc);
        while (shapedCache.size > 12) shapedCache.delete(shapedCache.keys().next().value);
      }
      const cand = sc.cand, shaped = sc.shaped;
      const uniKeys = f.q ? namedUniKeys(ent, f.q) : null;
      const R = FIND.run(shaped, f, REQS, { countries: countryMap(), uniKeys, noFacets: true });
      const strip = p => { const o = {}; Object.keys(p).forEach(k => { if (k[0] !== '_') o[k] = p[k]; }); return o; };
      const lf = Object.assign({}, f); delete lf.sort;
      const capped = FIND.capLocked(lockedMatches(ent, lf).map(p => Object.assign({}, p, { _locked: true })), LOCKED_CAP);
      /* Patch 183 (review): when the list has to be cut, take the universities
         in turn (each one's rows in the finder's order) so a wide search shows
         every university it matched — "london" was 600 rows of three. The
         page sorts what it receives, so this decides only WHICH rows travel. */
      let keep = R.rows;
      if (keep.length > NAMED_CAP) {
        const groups = new Map();
        keep.forEach(p => { const k = p.uKey || p.university || p.id; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); });
        const lists = [...groups.values()], picked = [];
        for (let round = 0; picked.length < NAMED_CAP; round++) {
          let any = false;
          for (const g of lists) { if (picked.length >= NAMED_CAP) break; if (round < g.length) { picked.push(g[round]); any = true; } }
          if (!any) break;
        }
        const chosen = new Set(picked);
        keep = R.rows.filter(p => chosen.has(p));
      }
      hit = { v, at: now, named: keep.slice(0, NAMED_CAP).map(strip), lockedReal: capped.rows,
        more: capped.more, moreNamed: cand.more || R.rows.length > NAMED_CAP };
      matchCache.delete(key);
      matchCache.set(key, hit);
      while (matchCache.size > MATCH_CACHE_MAX) matchCache.delete(matchCache.keys().next().value);
    }
    {
      const rest = Object.assign({}, f); ['q', 'country', 'level', 'field', 'sort'].forEach(k => delete rest[k]);
      logSearch(req, { kind: 'finder', q: f.q, dest: f.country, level: f.level, field: f.field,
        filters: FIND.toQuery(rest), results: hit.named.length + hit.lockedReal.length });
    }
    /* Patch 207: a visitor's search brings at most `limit` named rows (the
       home page asks for 30), taken across universities in turn; staff get
       the whole answer. */
    const lim = Number(url.parse(req.url, true).query.limit) || 0;
    const cut = lim > 0 && !ent.staff && hit.named.length > lim;
    const keepMine = hit.named.filter(p => p.isPublic);
    const namedOut = cut ? keepMine.concat(takeAcross(hit.named.filter(p => !p.isPublic), Math.max(0, Math.max(10, Math.min(200, lim)) - keepMine.length), p => p.uKey || p.university || p.id)) : hit.named;
    return json(res, 200, {
      named: namedOut, locked: hit.lockedReal.map(p => lockedPlaceholder(p, nonce)),
      more: hit.more, moreNamed: hit.moreNamed || cut,
    }, { 'Cache-Control': 'private, no-store' });
  }, { open: true });

  /* ------------------------------------------------------------ live feed */

  /* One long-lived response per open tab. Everything below that says "push"
     ends up here. */
  route('GET', '/api/live', async (req, res, s) => {
    live.subscribe(req, res, { id: s.id, role: s.role === 'student' ? 'student' : 'staff' });
    return true;   // the response is deliberately left open
  });

  /* ------------------------------------------------------- password reset */

  /*
   * Choosing your own password, from inside the session.
   *
   * Separate from /api/auth/reset, which takes an emailed token and belongs to
   * somebody who is locked out. This one belongs to somebody already signed in
   * with a password we gave them, and it asks for that password again — so a
   * borrowed laptop with a live session cannot be used to take the account
   * over.
   */
  /**
   * Deleting your own account.
   *
   * Required by Apple of any app that lets somebody create an account, and by
   * the DPDP Act of anybody holding this much of a person's life — a passport
   * number, a date of birth, their marksheets and every message they sent
   * their counsellor. Staff could already delete other people's accounts; the
   * person it belongs to could not, which is the wrong way round.
   *
   * Two gates, and they are different on purpose:
   *
   *   The EMAIL, typed out. Not a checkbox. This is irreversible and the
   *   deliberate action has to be deliberate.
   *
   *   The PASSWORD, unless the account is on one they never chose. An account
   *   made at checkout was given a generated password and emailed it; asking
   *   for it back proves nothing, because whoever holds this session already
   *   holds the account. Same reasoning as changing a password, one door along.
   *
   * The counsellor is told, because a student vanishing off a caseload with no
   * explanation is a phone call somebody makes on Monday morning.
   */
  route('DELETE', '/api/account', async (req, res, s) => {
    const b = await readJson(req);

    /* Staff have their own screen for this, and it refuses to let the last
       administrator lock everybody out. Reusing that logic here badly is how
       an organisation loses its only admin at half past eleven at night. */
    if (s.role && s.role !== 'student') {
      return json(res, 403, {
        error: 'Staff accounts are closed from the Organisation screen, not here.',
      });
    }

    if (String(b.confirm || '').trim() !== 'DELETE') {
      return json(res, 422, { error: 'Type DELETE in capitals to confirm.' });
    }
    const typed = String(b.email || '').trim().toLowerCase();
    if (typed !== String(s.email || '').trim().toLowerCase()) {
      return json(res, 422, {
        error: 'Type your email address exactly as it appears on your account to confirm.',
      });
    }
    if (!s.must_change) {
      if (!safeEqual(hashPassword(String(b.password || ''), s.pass_salt), s.pass_hash)) {
        /* 422, not 401. Everything in the portal goes through one fetch helper
           that treats 401 as "your session has expired" and bounces to the
           sign-in screen — so answering a mistyped password with 401 threw the
           person out of the account they were still deciding whether to keep.
           Nothing is wrong with the session here; a field on the form is
           wrong, which is what 422 means. */
        return json(res, 422, { error: 'That is not your password.' });
      }
    }

    /* Read before deleting: after closeAccount there is nobody left to ask. */
    const counsellor = s.counsellor_id ? db.studentById(s.counsellor_id) : null;
    const name = s.name || s.email;

    /* The files, then the rows. A passport scan left on the disk after the
       record pointing at it is gone is the one leftover nobody would ever
       find again. */
    try {
      fs.rmSync(path.join(uploadDir, String(s.id)), { recursive: true, force: true });
    } catch (e) { /* nothing uploaded, or already gone */ }

    const gone = db.closeAccount(s.id);
    eraseChatLeftovers(gone);   // patch 339
    db.log('system', 'account deleted by its owner',
      name + (gone.orders ? ' — ' + gone.orders + ' paid order(s) kept' : ''));

    if (counsellor && counsellor.email) {
      notify.notify({
        to: counsellor.email,
        phone: counsellor.phone,
        email: {
          subject: name + ' has deleted their Glovels account',
          text: name + ' deleted their account, so they are off your caseload and '
            + 'their messages and documents are gone. '
            + (gone.orders
              ? 'They had ' + gone.orders + ' paid order(s); those records are kept '
                + 'for accounting and are in the order book under their reference.'
              : 'They had no paid orders.')
            + ' Nothing needs doing unless you want to reach out.',
        },
      }).catch(() => {});
    }

    return json(res, 200, {
      deleted: true,
      ordersKept: gone.orders,
    }, { 'Set-Cookie': 'glovels_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' });
  });

  route('POST', '/api/auth/change', async (req, res, s) => {
    const b = await readJson(req);
    const current = String(b.current || '');
    const pw = String(b.password || '');

    const floor = passwordFloor(s);
    if (pw.length < floor) {
      return json(res, 422, { error: 'Use at least ' + floor + ' characters.' });
    }
    /*
     * The current password, EXCEPT when there isn't one they ever knew.
     *
     * An account made at checkout is signed in on the browser that just paid,
     * and its first password was generated here and emailed. Demanding it back
     * before anything opens is a dead end for the exact person this site is now
     * built around: somebody who paid ₹99 at eleven at night, has not opened
     * their email, and is looking at the universities they bought behind a
     * form asking for a password they have never seen.
     *
     * `must_change` means the password on this account is not private and is
     * not theirs. Asking them to repeat it proves nothing — whoever holds this
     * session already holds the account. So on a must-change account the new
     * password is enough, and on every other account the old one is still
     * required, because there the old password IS the proof.
     */
    if (!s.must_change) {
      if (!safeEqual(hashPassword(current, s.pass_salt), s.pass_hash)) {
        return json(res, 401, { error: 'That is not your current password.' });
      }
    }
    if (current && pw === current) {
      return json(res, 422, { error: 'That is the password you were given. Pick a different one.' });
    }

    const salt = newSalt();
    /* setPassword drops every session, including this one — which is right
       after a password change, but it would sign them out of the browser they
       are standing in front of. So a fresh session is issued immediately. */
    db.setPassword(s.id, hashPassword(pw, salt), salt);
    db.setMustChange(s.id, false);
    const token = newToken();
    db.createSession(token, s.id, 30);
    db.log(s.name, 'chose their own password', '');
    return json(res, 200, withToken(req, { ok: true }, token), { 'Set-Cookie': sessionCookie(token, 30) });
  });

  route('POST', '/api/auth/forgot', async (req, res) => {
    if (await humanCheck(req, res, me(req))) return true;
    const b = await readJson(req);
    const email = String(b.email || '').trim().toLowerCase();
    /* Round 177 (item 13): "not-an-email" was answered with the success
       line. A malformed address is refused by name (422) — it is not a
       hint about who has an account, since no address of that shape can
       have one. A well-formed unknown address still gets the one answer. */
    if (!validEmail(email)) return json(res, 422, { ok: false, error: 'That does not look like an email address — check it and try again.' });
    /* Each of these sends an email, to an address the caller chose. Without a
       limit this form is a way to pour mail at somebody's inbox, and to burn
       through the day's sending allowance doing it. Per address AND per
       target, for the same reason sign-in counts both. */
    if (floodedBy(clientIp(req), 'forgot', 6, 60 * 60 * 1000)
      || floodedBy(email, 'forgot-to', 3, 60 * 60 * 1000)) return slowDown(res);
    const s = db.studentByEmail(email);

    /* The same answer whether or not the account exists. Saying "no such
       account" turns this form into a way to find out who has one. */
    const answer = () => json(res, 200, {
      ok: true,
      message: 'If that email has an account, a reset link is on its way. It expires in 30 minutes.',
    });
    if (!s) return answer();

    const token = newToken();
    db.createReset(token, s.id, 30);
    const link = siteUrl + '/login?token=' + token;
    mail.send(Object.assign({ to: s.email },
      EMAILS.passwordReset({ name: s.name, link, minutes: 30 }))).catch(() => {});
    return answer();
  }, { open: true });

  route('POST', '/api/auth/reset', async (req, res) => {
    const b = await readJson(req);
    if (floodedBy(clientIp(req), 'reset', 10, 60 * 60 * 1000)) return slowDown(res);
    const pw = String(b.password || '');
    if (pw.length < 8) return json(res, 422, { error: 'Use at least 8 characters' });
    const s = db.useReset(String(b.token || ''));
    if (!s) return json(res, 400, { error: 'That link has expired or has already been used. Ask for a new one.' });

    const salt = newSalt();
    db.setPassword(s.id, hashPassword(pw, salt), salt);   // also drops every session
    /* They have chosen this one themselves, so whatever we gave them before is
       spent. */
    db.setMustChange(s.id, false);
    const token = newToken();
    db.createSession(token, s.id, 30);
    return json(res, 200, withToken(req, { user: publicStudent(db.studentById(s.id)) }, token),
      { 'Set-Cookie': sessionCookie(token, 30) });
  }, { open: true });

  /* --------------------------------------------------------------- health */
  /*
   * What a host asks before it sends traffic to a new deploy.
   *
   * It touches the database on purpose. A process that has started but cannot
   * read its own disk is exactly the failure a health check exists to catch,
   * and answering "ok" from memory would hide it — the deploy would go live
   * and every request after it would fail.
   */
  route('GET', '/api/health', async (req, res) => {
    try {
      const n = db.countStudents();
      /* `demoAccounts` is read by the sign-in page, which hides its yellow
         "use student@glovels.com" box when there are none. It is not a secret:
         it says whether a well-known account exists, which anyone could
         discover by trying it once. */
      /* Round 30 Sep (issue 25): the account count and the storage engine
         are nobody's business on a public address. */
      if (!n && n !== 0) throw new Error('unreadable');
      return json(res, 200, {
        ok: true,
        demoAccounts: !!(CFG.seedDemo && !CFG.production),
      });
    } catch (e) {
      return json(res, 503, { ok: false, error: 'the database is not readable' });
    }
  }, { open: true });

  /* --------------------------------------------------------------- staff */

  /* Every staff route goes through this. A counsellor sees the students
     assigned to them; an admin sees everyone. The check is here, on the
     server, because a screen that hides a row is not a permission. */
  const STAFF_ROLES = ['counsellor', 'admin', 'editor'];
  const staffOnly = handler => async (req, res, s, m) => {
    if (!STAFF_ROLES.includes(s.role)) {
      return json(res, 403, { error: 'Not your workspace' });
    }
    /* Patch 201: before the first admin action, the existing administrators
       become super admins — never after somebody has been added. */
    if (s.role === 'admin' && !superSeen) { ensureSuper(); const me = db.studentById(s.id); if (me) s.super = me.super; }
    return handler(req, res, s, m);
  };

  /*
   * Three roles, and the difference between them is the point.
   *
   *   admin       everything, including who else gets in
   *   counsellor  their own students, and the chat
   *   editor      the website, and nothing else — no student, no document, no
   *               conversation. This is the account you hand to whoever writes
   *               the copy or keeps the university list current, and it is the
   *               reason the role exists rather than being a counsellor with a
   *               tick box: the safest permission is the one that was never
   *               granted.
   *
   * On top of the role, two permissions decide what may be CHANGED on the
   * website: `catalogue` (universities and destinations) and `content` (the
   * home page). An admin has both, always. Anybody else has what they were
   * given, which starts as nothing.
   */
  const can = (s, perm) => db.permsOf(s).includes(perm);
  /* after start-up has finished (the first-run seed adds its people before this runs) */
  setImmediate(() => { try { const moved = db.migrateCatalogueView(); if (moved) console.log('  catalogue: ' + moved + ' counsellor(s) given "Universities: view", which they had without a tick box until now'); } catch (e) { console.error('  catalogue view migration ✗ ' + (e && e.message)); } });

  /*
   * Patch 201: who is what.
   *
   *   super admin     an administrator who may also manage administrators,
   *                   money, settings, keys, backups and the catalogue export
   *   admin           runs the office, every country
   *   country admin   a counsellor account flagged `manager`, with countries:
   *                   sees every student going to those countries (canSee),
   *                   and none of the office-wide screens
   *   counsellor      their own students; may be limited to countries, which
   *                   decides who they are given automatically
   *
   * Every account also says what it is: employee, external or b2b.
   */
  /* There is always a super administrator: when none is left (a fresh site,
     or the first start after this upgrade) every active administrator is one. */
  let superSeen = false;
  const ensureSuper = () => {
    if (superSeen) return;
    try {
      if (db.countSupers() > 0) { superSeen = true; return; }
      {
        db.staffByRole('admin').filter(a => (a.status || 'active') === 'active')
          .forEach(a => db.setStaffShape(a.id, { super: true }));
        superSeen = db.countSupers() > 0;
      }
    } catch (e) { /* the rest still works: isSuper falls back below */ }
  };
  const isSuper = s => !!s && s.role === 'admin' && (Number(s.super) === 1 || db.countSupers() === 0);
  const superOnly = (s, res) => {
    if (isSuper(s)) return false;
    json(res, 403, { error: 'Only a super administrator can do that.' });
    return true;
  };
  const STAFF_KINDS = ['employee', 'external', 'b2b'];
  const kindOf = p => (p.role === 'partner' ? 'b2b' : (STAFF_KINDS.includes(p.staff_kind) ? p.staff_kind : 'employee'));
  const cleanScope = v => (Array.isArray(v) ? v : String(v || '').split(','))
    .map(x => String(x).trim().toUpperCase()).filter(x => /^[A-Z]{2}$/.test(x) && ISO_COUNTRIES.byCode(x))
    .filter((x, i, a) => a.indexOf(x) === i).slice(0, 40).join(',');
  const levelOf = p => p.role === 'admin' ? (Number(p.super) ? 'super' : 'admin')
    : p.role === 'counsellor' ? (Number(p.manager) ? 'country-admin' : 'counsellor')
    : p.role === 'editor' && String(p.perms || '').split(',').includes('marketing') ? 'marketing'
    /* Patch 315 (owner, 26 Nov: "can I give access to the accountant — accountant
       only to Finance?"): a website-only account whose one permission is Finance
       is the accountant: the books, and nothing else on the site. */
    : p.role === 'editor' && (l => l.includes('finance') && !l.includes('content') && !l.includes('catalogue'))(String(p.perms || '').split(',')) ? 'accountant'
    : p.role;

  /** For routes that read or write a student's own record. */
  const caseworkOnly = handler => staffOnly(async (req, res, s, m) => {
    if (s.role === 'editor') {
      return json(res, 403, {
        error: 'That account is for the website only. It cannot open student records.',
      });
    }
    return handler(req, res, s, m);
  });

  /* 3 Nov (owner): the lead book is for the counsellors, the administrators
     AND the marketing level — an editor with the marketing permission, whose
     job is to qualify leads, follow them up and hand them to a counsellor.
     Student records stay behind caseworkOnly. */
  const leadsOnly = handler => staffOnly(async (req, res, s, m) => {
    if (s.role === 'editor' && !canMarket(s)) {
      return json(res, 403, {
        error: 'That account is for the website only. It cannot open the lead book.',
      });
    }
    return handler(req, res, s, m);
  });

  /* Patch 211 (owner): "country admins upload country-level data". Anyone
     who is not an administrator and has countries (a country admin, or a
     counsellor limited to countries) changes the catalogue for those
     countries only. null = no limit. */
  const catScope = s => {
    if (!s || s.role === 'admin') return null;
    const sc = (db.scopeOf(s) || []).map(c => String(c).toUpperCase());
    return sc.length ? sc : null;
  };
  const catAllows = (s, country) => { const sc = catScope(s); return !sc || sc.includes(String(country || '').toUpperCase()); };
  const scopeRefusal = (s, country) => ({ error: 'You look after ' + catScope(s).map(c => (ISO_COUNTRIES.byCode(c) || { name: c }).name).join(', ')
    + ' — ' + ((ISO_COUNTRIES.byCode(String(country || '').toUpperCase()) || {}).name || 'that destination') + ' is for its own country admin or an administrator.', scope: catScope(s) });

  /** For routes that change the website. */
  const needs = (perm, handler) => staffOnly(async (req, res, s, m) => {
    if (!can(s, perm)) {
      return json(res, 403, {
        error: perm === 'catalogue'
          ? 'You do not have access to change the universities on this site. An administrator '
            + 'can give it to you on the Organisation screen.'
          : 'You do not have access to change the website content (home page and blog). An '
            + 'administrator can give it to you on the Organisation screen.',
      });
    }
    return handler(req, res, s, m);
  });

  /*
   * ======================================================== B2B partners ===
   *
   * "we need b2b login like we have for student where B2B counsellors can
   * upload multiple students profiles and also track their status, shortlist
   * unis and visa process etc from that login."
   *
   * A partner is an agency that sends Glovels students. It is a fifth role in
   * the same table — sign-in, sessions and password reset come free — and the
   * role alone is what separates it from staff: every endpoint below asks for
   * `partner`, and `staffOnly` refuses it, so a partner cannot reach a single
   * staff screen however the request is shaped.
   *
   * Vishal's four decisions, which cut this roughly in half:
   *
   *   "partners student will not login only partner will login and upload
   *    files of multiple students in one login"   — the students a partner
   *    adds are RECORDS, not accounts. No password, no invite, no dashboard.
   *   "yes partners can see the short list of the universities"  — the public
   *    name gate does not apply to them; they are the ones selling.
   *   "there is no chat option for partner"  — no messaging at all.
   *   "one login for each partner"  — no sub-users, no second permission
   *    system inside the first.
   *
   * What a partner must never see is as much of the design as what they can:
   * another partner's students, that other partners exist, the money, the
   * leads, anything under Organisation, and the guidance notes a counsellor
   * writes about a student. That last one is the easiest to leak and the
   * worst to: the student never sees those, and neither does the agency.
   */
  const partnerOnly = handler => async (req, res, s, m) => {
    if (!s || s.role !== 'partner') {
      return json(res, 403, { error: 'Not your workspace' });
    }
    return handler(req, res, s, m);
  };

  /* One student, as an agency is allowed to see them. Everything on this
     object is either something the partner typed or something they need in
     order to answer "where is this one" without ringing the office. */
  /* Patch 177 (item 4): the agency's view of one student's documents — the
     newest file per slot, with the SLOT's derived status. */
  function partnerDocs(studentId) {
    const docs = {};
    const slots = db.docSlots(studentId);
    Object.keys(slots).forEach(k => {
      /* Round 178 (BUG-093): the CURRENT file — the accepted copy, else the
         newest — not merely the last one uploaded. */
      const files = slots[k].files;
      const cur = currentFileIds(k, files);
      const d = files.slice().reverse().find(f => cur.has(Number(f.id)) && String(f.status) === 'ok')
        || files.slice().reverse().find(f => cur.has(Number(f.id))) || files[files.length - 1];
      docs[k] = { key: k, file: d.filename, status: slotOf(files), at: d.uploaded_at, size: d.bytes || 0, files: files.length };
    });
    return docs;
  }
  const forPartner = (st) => {
    const docs = db.getDocuments(st.id);
    const orders = db.ordersFor(st.id);
    const c = st.counsellor_id ? db.studentById(st.counsellor_id) : null;
    let profile = {};
    try { profile = db.getProfile(st.id) || {}; } catch (e) { profile = {}; }
    const apps = new Map(db.getApplications(st.id)
      .map(a => [String(a.prog_id), { stage: a.stage || 0, outcome: a.outcome || '' }]));
    const hist = historyOf(st.id, false);
    return {
      id: st.id, name: st.name, email: st.email, phone: st.phone,
      added: st.created_at,
      /* Patch 157: a file the partner closed reads 'closed' here, not the
         account's 'active' — the two were disagreeing in the same payload. */
      status: Number(st.partner_closed) ? 'closed' : (st.status || 'active'),
      /* The name only. A partner knowing their file is with somebody is the
         point; a phone number for that person is how the office stops being
         the single door it was asked to be. */
      counsellor: c ? c.name : '',
      /* Patch 289: who at the AGENCY holds this student — one of its
         counsellor logins, or null for the agency's admin. */
      heldBy: (() => {
        const o = Number(st.partner_owner_id) ? db.studentById(Number(st.partner_owner_id)) : null;
        return o && o.role === 'partner' && Number(o.partner_id) === Number(st.partner_id) ? { id: o.id, name: o.name } : null;
      })(),
      package: packageOf(orders).package,
      addOns: packageOf(orders).addOns,
      destination: profile.g_country || profile.destination || '',
      level: profile.g_level || '',
      field: profile.g_field || '',
      docsTotal: docCounts(docs).total,
      docsVerified: docCounts(docs).ok,
      docsWaiting: docCounts(docs).wait,
      /* By name. This is the one place the gate is deliberately open — an
         agency that cannot tell its own student which universities are on
         their shortlist has nothing to sell. */
      shortlist: db.getShortlist(st.id).map(r => ({
        university: r.university, program: r.program, country: r.country,
        isPublic: !!r.is_public, by: r.added_by || 'office',
        /* How far this one has got. The applications table holds a stage
           against a programme id and nothing else, so the name comes from
           the shortlist row it belongs to — which is why this is joined here
           rather than listed separately. */
        stage: (apps.get(String(r.prog_id)) || {}).stage || 0,
        outcome: (apps.get(String(r.prog_id)) || {}).outcome || '',
        /* Round 178 (BUG-092): read-only, the public events only — never the
           office's notes. */
        history: (hist[String(r.prog_id)] || []),
      })),
      /* One number for the row, so a list of twenty students can be read
         without opening any of them. */
      furthest: db.getShortlist(st.id).reduce((n, r) =>
        Math.max(n, (apps.get(String(r.prog_id)) || {}).stage || 0), 0),
      /* Closed by the agency once the student is done with. It hides the row
         from their book and nothing else: we still hold the file, the
         counsellor still sees it, and the student still has their login. */
      closed: !!Number(st.partner_closed),
      /* Whether Remove can succeed, decided here rather than in the browser
         so the button and the endpoint can never disagree. A student somebody
         is working on, or one who has paid, is not the agency's to erase. */
      canRemove: !st.counsellor_id && orders.length === 0,
    };
  };

  /*
   * WHICH AGENCY, not which login.
   *
   * An agency can add colleagues, so "the partner" is no longer one account.
   * A colleague carries partner_id pointing at the account that created them;
   * the owner carries none and is their own agency. Every scoping decision on
   * every endpoint below goes through this one expression, so two people at
   * the same agency see one book and nobody else's.
   */
  const agencyOf = s => Number(s.partner_id) || Number(s.id);

  /*
   * Patch 289: ONE ADMIN AND UP TO TEN COUNSELLORS, each with their own book.
   *
   * Owner, 24 Nov: "every B2B customer is asking for a main admin and
   * counsellors. We can have up to 10 counsellors and one admin in B2B. The
   * B2B admin can see the list of all students, and also do what the current
   * B2B login can do. He will ask our main admin to create sub-logins for
   * his counsellors. A counsellor can upload students. The B2B admin can see
   * total students and a counsellor can see his uploaded students. The admin
   * can move students from one counsellor to another and the data also
   * moves."
   *
   * So "two people at the same agency see one book" is no longer true. The
   * account that owns the agency is its ADMIN and sees everything; every
   * other login is a COUNSELLOR and sees the students they hold — the ones
   * they added, and the ones the admin moved to them. A student is one record
   * (profile, documents, shortlist, applications), so moving it moves all of
   * it. Counsellor logins are made by a Glovels administrator on the
   * Organisation screen, never by the agency itself.
   */
  const MAX_PARTNER_COUNSELLORS = 10;
  const isAgencyAdmin = s => !Number(s.partner_id);
  const agencyTeam = agencyId => db.partners().filter(p => Number(p.partner_id) === Number(agencyId));
  /* The students this login may see: all of the agency's for its admin, the
     ones they hold for a counsellor. */
  const bookOf = s => {
    const all = db.partnerStudents(agencyOf(s));
    return isAgencyAdmin(s) ? all : all.filter(st => Number(st.partner_owner_id) === Number(s.id));
  };

  /* And the only gate on a student. A partner reaching for an id that is not
     theirs gets the same answer as one reaching for an id that does not
     exist — there is no way to learn from this endpoint that a student is
     real but belongs to somebody else. */
  const theirStudent = (s, id) => {
    const st = db.studentById(Number(id));
    if (!st || st.role !== 'student') return null;
    if (Number(st.partner_id) !== agencyOf(s)) return null;
    /* Patch 289: a counsellor reaching for a colleague's student gets the same
       answer as for a student that does not exist. */
    if (!isAgencyAdmin(s) && Number(st.partner_owner_id) !== Number(s.id)) return null;
    return st;
  };

  route('GET', '/api/partner/me', partnerOnly(async (req, res, s) => {
    const mine = bookOf(s);
    const owner = Number(s.partner_id) ? db.studentById(Number(s.partner_id)) : s;
    return json(res, 200, {
      partner: {
        id: s.id, name: s.name, email: s.email, phone: s.phone,
        /* The AGENCY's logo, whoever is signed in. A colleague seeing the
           Glovels mark while the owner sees their own would be two products. */
        logo: (owner && owner.logo) || '',
        agency: owner ? owner.name : s.name,
        /* Only the account that owns the agency may add colleagues to it, and
           the screen has to know which one it is looking at. */
        isOwner: !Number(s.partner_id),
        /* Patch 289 */
        role: isAgencyAdmin(s) ? 'admin' : 'counsellor',
      },
      counts: {
        students: mine.length,
        unassigned: mine.filter(x => !x.counsellor_id).length,
        shortlisted: mine.filter(x => db.getShortlist(x.id).length).length,
      },
    });
  }));

  route('GET', '/api/partner/students', partnerOnly(async (req, res, s) =>
    json(res, 200, { students: bookOf(s).map(forPartner) })));

  /* One student, opened. The profile they typed, every document with its
     state, and the shortlist by name — the same three things the student's own
     login shows, for an agency that is doing the paperwork on their behalf. */
  route('GET', /^\/api\/partner\/student\/(\d+)$/, partnerOnly(async (req, res, s, m) => {
    const st = theirStudent(s, m[1]);
    if (!st) return json(res, 404, { error: 'No such student' });
    const docs = partnerDocs(st.id);
    let profile = {};
    try { profile = db.getProfile(st.id) || {}; } catch (e) { profile = {}; }
    return json(res, 200, Object.assign(forPartner(st), { profile, docs }));
  }));

  /*
   * The student's details, filled in by the agency.
   *
   * An agency doing the paperwork has the passport and the marksheets in front
   * of them; the student very often does not, and on this arrangement the
   * student has no login at all. So the same profile the student would fill in
   * is editable here — and it is the SAME record, so the counsellor, the
   * matcher and the alerts all read what the agency typed.
   */
  route('PUT', /^\/api\/partner\/student\/(\d+)\/profile$/,
    partnerOnly(async (req, res, s, m) => {
      const st = theirStudent(s, m[1]);
      if (!st) return json(res, 404, { error: 'No such student' });
      const b = await readJson(req);
      /* The same two-boxes-into-one rule as the student's own save. An agency
         fills in the same record on a student's behalf; if it composed a name
         differently the two screens would disagree about what somebody is
         called, which is the whole reason this field list is shared. */
      if (b && b.profile != null && (typeof b.profile !== 'object' || Array.isArray(b.profile))) {
        return json(res, 422, { error: 'That is not a profile.' });
      }
      /* Patch 169 (B2B-02): a file the agency closed is read-only. */
      if (Number(st.partner_closed)) {
        return json(res, 409, { error: 'This file is closed. Reopen it to change their details.', closed: true });
      }
      /* Patch 169 (B2B-02): the first name is required. The student's own
         rule refuses only CLEARING one; a save that sends it blank on a record
         that never had one went through with a 200. */
      {
        const sentP = (b && b.profile) || {};
        if (Object.prototype.hasOwnProperty.call(sentP, 'firstName') && !String(sentP.firstName == null ? '' : sentP.firstName).trim()) {
          /* An agency that added the student with one full name never filled
             a separate first name: take it from that name rather than refuse
             their first save. Only a record with no name at all is refused. */
          const parts = String(st.name || '').trim().split(/\s+/).filter(Boolean);
          if (parts.length && /\p{L}/u.test(parts[0])) {
            sentP.firstName = parts[0];
            if (!String(sentP.lastName || '').trim() && parts.length > 1) sentP.lastName = parts.slice(1).join(' ');
          } else {
            return json(res, 422, { error: 'First name is required',
              fields: [{ field: 'firstName', why: 'First name is required' }] });
          }
        }
      }
      const { merged: prof, wrong } = mergeProfile(st.id, (b && b.profile) || {});
      /* Same bounds as the student's own save. An agency typing a CGPA of 47.9
         into a student's record corrupts that student's matching exactly as
         thoroughly, and it is harder to notice because the student never saw
         the form. */
      if (wrong.length) {
        return json(res, 422, {
          error: wrong[0].why,
          fields: wrong.map(w => ({ field: w.field, why: w.why })),
        });
      }
      db.putProfile(st.id, prof);
      /* Name and phone typed into the profile are the student's own record, so
         they update the account too rather than living in two places. */
      if (prof.fullName || prof.phone) {
        db.updatePerson(st.id, {
          name: String(prof.fullName || st.name).slice(0, 80),
          email: st.email,
          phone: anyPhone(prof.phone) || validPhone(prof.phone) ? storePhone(prof.phone) : st.phone,
        });
      }
      db.log(s.email, 'partner updated a profile', s.name + ' \u2192 ' + st.name);
      return json(res, 200, { profile: db.getProfile(st.id) });
    }));

  /*
   * A document, uploaded by the agency on the student's behalf.
   *
   * Written into the STUDENT's own folder under their own id, exactly where
   * their counsellor already looks — not into a partner area that somebody
   * would then have to copy across. It arrives 'wait', like every other
   * upload, because a document nobody at Glovels has looked at is not
   * verified whoever sent it.
   */
  route('POST', /^\/api\/partner\/student\/(\d+)\/document$/,
    partnerOnly(async (req, res, s, m) => {
      const st = theirStudent(s, m[1]);
      if (!st) return json(res, 404, { error: 'No such student' });
      /* Patch 172 (15 Oct, item 13): a file the agency closed is read-only —
         its documents as much as its details (patch 169, B2B-02). Nothing
         is written; the body is drained so the answer arrives cleanly. */
      if (Number(st.partner_closed)) {
        try { await readBody(req, (MAX_UPLOAD_MB + 1) * 1024 * 1024); } catch (e) { /* refused anyway */ }
        return json(res, 409, { error: 'This file is closed. Reopen it from Closed files to upload documents.', closed: true });
      }

      /* Same limit as the student's own upload, and for the same reason: this
         file lands in the student's folder and their counsellor opens it, so
         an agency must not be able to put a 40 MB scan somewhere the student
         could not have. */
      const parsed = await oneFile(req, res);
      if (!parsed) return undefined;
      const key = String(parsed.fields.key || '').replace(/[^a-z0-9_-]/gi, '');
      if (!key) return json(res, 400, { error: 'Missing file or key' });
      const slotBad = slotRefuses(key, parsed.file.filename);
      if (slotBad) return json(res, 415, { error: slotBad });
      /* The student's share of the disk, whoever is filling it. */
      const full = storageRefuses(st.id, parsed.file.data.length);
      if (full) return json(res, 429, { error: full, storage: true });

      const dir = path.join(uploadDir, String(st.id));
      fs.mkdirSync(dir, { recursive: true });
      const ext = (path.extname(parsed.file.filename) || '').slice(0, 10)
        .replace(/[^.a-z0-9]/gi, '');
      const stored = key + '-' + Date.now() + ext;
      fs.writeFileSync(path.join(dir, stored), parsed.file.data);

      /* Replacing removes the previous file rather than leaving it on disk —
         it is a passport scan, not a build artifact. */
      const prev = db.docByKey(st.id, key);
      if (prev) {
        try { fs.unlinkSync(path.join(dir, prev.stored_name)); } catch (e) {}
        db.removeDocument(st.id, key);
      }
      /* 'staff'. An agency is not the office — that distinction is enforced
         everywhere else in this file — but it is not the STUDENT either, and
         this column answers one question only: may the student remove this
         row? A file the agency filed on their behalf is not theirs to delete
         out from under the people doing their paperwork. */
      /* Patch 177 (item 5): recorded as the AGENCY's upload — the office
         sees "From the agency", and it is no more the student's to remove
         than a counsellor's file is. */
      db.addDocument(st.id, key, parsed.file.filename, stored, parsed.file.data.length,
        'partner');
      db.log(s.email, 'partner uploaded a document',
        s.name + ' \u2192 ' + st.name + ' \u00b7 ' + key);
      try { live.toThreadStaff(st.id, st.counsellor_id, 'documents', { studentId: st.id, key }); } catch (e) { /* the poll catches it */ }

      return json(res, 200, { docs: partnerDocs(st.id) });
    }));

  /* Their own student's file back. The path is built from the id the gate
     above resolved, never from the URL, so an id that is not theirs cannot
     reach a byte of it. */
  route('GET', /^\/api\/partner\/student\/(\d+)\/document\/(.+)\/file$/,
    partnerOnly(async (req, res, s, m) => {
      const st = theirStudent(s, m[1]);
      if (!st) return json(res, 404, { error: 'Not found' });
      const rec = db.docByKey(st.id, decodeURIComponent(m[2]));
      if (!rec) return json(res, 404, { error: 'Not found' });
      const file = path.join(uploadDir, String(st.id), rec.stored_name);
      if (!fs.existsSync(file)) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': disposition(rec.filename),
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(file).pipe(res);
    }));

  /*
   * Colleagues.
   *
   * "he should be able to add his own login" — so an agency is a group now
   * rather than a single account. The account that created the agency owns it;
   * everyone it adds carries partner_id pointing back at it, and agencyOf()
   * above means all of them read one book.
   *
   * Only the owner may add. A colleague who could add colleagues is a second
   * permission system inside a role that exists to have none.
   */
  /* Close a finished file, or open it again. Vishal: "we should be able to
     close the file and remove from the screen ... once student processing is
     completed". Deliberately NOT a delete: the admit, the documents and the
     student's own account all outlive the agency's interest in them. */
  route('PUT', /^\/api\/partner\/student\/(\d+)\/closed$/,
    partnerOnly(async (req, res, s, m) => {
      const st = theirStudent(s, m[1]);
      if (!st) return json(res, 404, { error: 'Not one of your students.' });
      const b = await readJson(req);
      db.setPartnerClosed(st.id, b.closed ? 1 : 0);
      return json(res, 200, { closed: !!b.closed });
    }));

  /* Remove a record the agency should not have made — a typo, a duplicate, a
     student who never went ahead. The moment a counsellor is on it or money
     has changed hands it stops being theirs to delete, because the file is
     then ours as well as theirs. Closing is what they want in that case, and
     the error says so rather than just refusing. */
  route('DELETE', /^\/api\/partner\/student\/(\d+)$/,
    partnerOnly(async (req, res, s, m) => {
      const st = theirStudent(s, m[1]);
      if (!st) return json(res, 404, { error: 'Not one of your students.' });
      if (db.ordersFor(st.id).length) {
        return json(res, 409, {
          error: 'This student has paid for a package, so their record has to stay. '
            + 'Close the file instead — it comes off your list either way.',
        });
      }
      if (st.counsellor_id) {
        return json(res, 409, {
          error: 'A counsellor is working on this student, so their record has to stay. '
            + 'Close the file instead — it comes off your list either way.',
        });
      }
      db.removeStudent(st.id);
      db.log('partner', 'Student removed', st.email + ' by ' + s.email);
      return json(res, 200, { removed: st.id });
    }));

  route('GET', '/api/partner/team', partnerOnly(async (req, res, s) => {
    const owner = agencyOf(s);
    /* Patch 289: the admin sees the team and how many students each holds; a
       counsellor sees only themself. */
    if (!isAgencyAdmin(s)) {
      return json(res, 200, { team: [{ id: s.id, name: s.name, email: s.email, owner: false, me: true,
        students: bookOf(s).length }], isOwner: false, max: MAX_PARTNER_COUNSELLORS });
    }
    const rows = db.partners().filter(p => Number(p.id) === owner
      || Number(p.partner_id) === owner);
    const all = db.partnerStudents(owner);
    const teamIds = new Set(rows.filter(p => Number(p.partner_id)).map(p => Number(p.id)));
    return json(res, 200, {
      team: rows.map(p => ({
        id: p.id, name: p.name, email: p.email,
        owner: !Number(p.partner_id), me: Number(p.id) === Number(s.id),
        /* The admin holds everything nobody else does — including whatever
           points at a login that has since gone. */
        students: Number(p.partner_id)
          ? all.filter(st => Number(st.partner_owner_id) === Number(p.id)).length
          : all.filter(st => !teamIds.has(Number(st.partner_owner_id))).length,
      })),
      isOwner: true, max: MAX_PARTNER_COUNSELLORS,
      counsellors: teamIds.size, total: all.length,
    });
  }));

  /* Patch 289: move students to another login at the same agency — the
     admin's alone. `ownerId` null (or the admin's own id) takes them back. */
  route('PUT', '/api/partner/students/owner', partnerOnly(async (req, res, s) => {
    if (!isAgencyAdmin(s)) {
      return json(res, 403, { error: 'Only the agency\u2019s admin can move students between counsellors.' });
    }
    const b = await readJson(req);
    const ids = (Array.isArray(b.ids) ? b.ids : [b.id]).map(Number).filter(n => n > 0);
    if (!ids.length) return json(res, 422, { error: 'Choose at least one student to move.' });
    if (ids.length > 500) return json(res, 422, { error: 'Move up to 500 students at a time.' });
    let target = null;
    const want = Number(b.ownerId) || 0;
    if (want && want !== Number(s.id)) {
      target = db.studentById(want);
      if (!target || target.role !== 'partner' || Number(target.partner_id) !== Number(s.id)) {
        return json(res, 404, { error: 'That is not one of your counsellors.' });
      }
    }
    const moved = [];
    for (const id of ids) {
      const st = theirStudent(s, id);
      if (!st) return json(res, 404, { error: 'No such student', id });
      if (Number(st.partner_owner_id || 0) === (target ? Number(target.id) : 0)) continue;
      db.setPartnerOwner(st.id, target ? target.id : null);
      moved.push(st.id);
    }
    if (moved.length) {
      db.log(s.email, 'partner moved students', s.name + ' moved ' + moved.length + ' student(s) to '
        + (target ? target.name : 'themself (admin)'));
    }
    return json(res, 200, { moved, to: target ? { id: target.id, name: target.name } : null });
  }));

  route('POST', '/api/partner/team', partnerOnly(async (req, res, s) => {
    /* Patch 289: counsellor logins are made by Glovels, on request — "he will
       ask our main admin to create sub-logins for his counsellors so that we
       can give access". The agency's own door is shut. */
    return json(res, 403, {
      /* No name of ours: the partner screen is white label (booktest). */
      error: 'Counsellor logins are created for you on request. Ask your account manager to add one (up to '
        + MAX_PARTNER_COUNSELLORS + ' per agency).',
    });
    /* eslint-disable-next-line no-unreachable */
    if (Number(s.partner_id)) {
      return json(res, 403, {
        error: 'Only the account that owns this agency can add colleagues.',
      });
    }
    const b = await readJson(req);
    const name = String(b.name || '').trim().slice(0, 80);
    const email = String(b.email || '').trim().toLowerCase();
    if (!name) return json(res, 422, { error: 'They need a name' });
    if (!validEmail(email)) return json(res, 422, { error: 'That email address is not valid' });
    if (db.studentByEmail(email)) {
      return json(res, 409, { error: 'Somebody already has that email address' });
    }
    /* Ten, and generated. An agency inventing passwords for its own staff is
       how one password ends up on four accounts here as well. */
    const password = String(b.password || '') || newPassword();
    if (password.length < 10) {
      return json(res, 422, { error: 'A password needs at least 10 characters' });
    }
    if (String(b.phone || '').trim() && !anyPhone(b.phone)) {
      return json(res, 422, { error: 'That is not a phone number — digits only, with the country code if it is not Indian.' });
    }
    const salt = newSalt();
    const person = db.createStudent(email, name, String(b.phone || '').trim(),
      hashPassword(password, salt), salt, 'partner');
    db.setPartner(person.id, s.id);
    db.setMustChange(person.id, true);
    mail.send(Object.assign({ to: person.email }, EMAILS.credentials({
      name: person.name, email: person.email, password, siteUrl,
      role: 'partner', madeBy: s.name,
    }))).catch(() => {});
    db.log(s.email, 'partner added a colleague', s.name + ' \u2192 ' + name);
    return json(res, 200, { person: { id: person.id, name, email }, password });
  }));

  route('DELETE', /^\/api\/partner\/team\/(\d+)$/, partnerOnly(async (req, res, s, m) => {
    if (Number(s.partner_id)) {
      return json(res, 403, {
        error: 'Only the account that owns this agency can remove a colleague.',
      });
    }
    const id = Number(m[1]);
    if (id === Number(s.id)) {
      return json(res, 400, { error: 'You cannot remove yourself — you own this agency.' });
    }
    const who = db.studentById(id);
    if (!who || who.role !== 'partner' || Number(who.partner_id) !== Number(s.id)) {
      return json(res, 404, { error: 'Not one of yours' });
    }
    const out = db.deletePerson(id);
    if (out.error) return json(res, 409, { error: out.error });
    /* Patch 289: what they held goes back to the admin. */
    let back = 0;
    try { back = db.releasePartnerOwner(id); } catch (e) { back = 0; }
    db.log(s.email, 'partner removed a colleague', s.name + ' \u2192 ' + who.name
      + (back ? ' \u2014 ' + back + ' student(s) back with the admin' : ''));
    return json(res, 200, { ok: true, returned: back });
  }));

  /*
   * Students added by an agency, one row or two hundred.
   *
   * Every row is stamped with the partner's own id from the SESSION, never
   * from the request — a partner cannot add a student to somebody else's
   * book by editing a field. They arrive unassigned and land in the
   * Unassigned counter on the Organisation screen, which is where Glovels
   * hands them to a counsellor. A partner cannot assign one: that is the
   * office's decision and it stays the office's.
   *
   * No password is set and no invite is sent, because these students do not
   * sign in. The row is a normal student in every other respect, so Glovels
   * can turn one into a real account later with the Send sign-in link button
   * that already exists.
   */
  const MAX_UPLOAD = 200;
  route('POST', '/api/partner/students', partnerOnly(async (req, res, s) => {
    const b = await readJson(req);
    const list = Array.isArray(b.students) ? b.students : [b];
    if (!list.length) return json(res, 422, { error: 'Nothing to add.' });
    if (list.length > MAX_UPLOAD) {
      return json(res, 422, {
        error: 'That is ' + list.length + ' rows. ' + MAX_UPLOAD + ' at a time is the limit — '
             + 'split the file and send it in two.',
      });
    }

    const added = [], rejected = [];
    list.forEach((row, i) => {
      const at = 'Row ' + (i + 1);
      const name = String(row.name || '').trim().slice(0, 80);
      const email = String(row.email || '').trim().toLowerCase().slice(0, 120);
      /* Patch 274: any country, stored the way every other form stores it. */
      const phone = storePhone(String(row.phone || '').trim().slice(0, 24));

      if (!name) return rejected.push({ at, why: 'no name' });
      /* Patch 169 (B2B-01): a name has a letter in it — "12345" is not one.
         The same checks as Admin → Leads, row by row. */
      if (!/\p{L}/u.test(name)) return rejected.push({ at, who: name, why: 'a name needs at least one letter' });
      if (!/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(email) || (typeof validEmail === 'function' && !validEmail(email))) {
        return rejected.push({ at, who: name, why: 'that is not an email address' });
      }
      if (String(row.phone || '').trim() && !/^\+?[\d\s()-]+$/.test(String(row.phone).trim())) {
        return rejected.push({ at, who: name, why: 'the mobile has to be digits \u2014 with the country code if it is not Indian' });
      }
      /* Round 30 Sep (issue 9): "zzzzz" and destination "ZZ" were accepted here
         while the student-details form refused them. The same rules now. */
      const nameWrong = GRADES.problems({ fullName: name }).find(w => w.field === 'fullName');
      if (nameWrong) return rejected.push({ at, who: name, why: nameWrong.why });
      if (String(row.phone || '').trim() && !anyPhone(row.phone) && !validPhone(row.phone)) {
        return rejected.push({ at, who: name, why: 'that is not a mobile number \u2014 add the country code if it is not Indian' });
      }
      const destSaid = String(row.destination || row.country || '').trim();
      let destination = '';
      if (destSaid && !/^(not (decided|sure)( yet)?|open to advice|any)$/i.test(destSaid)) {
        const cs = Object.values(countryMap() || {});
        const hit = cs.find(c => c && (String(c.code || '').toUpperCase() === destSaid.toUpperCase()
          || String(c.name || '').toLowerCase() === destSaid.toLowerCase()));
        if (!hit) return rejected.push({ at, who: name, why: '"' + destSaid.slice(0, 30) + '" is not a destination we place students in' });
        destination = hit.name;
      }
      const existing = db.studentByEmail(email);
      if (existing) {
        /* Already ours. Say WHOSE rather than "duplicate": an agency sending
           somebody Glovels already has needs to know that, and an agency
           sending the same file twice needs to know it is the same file. */
        return rejected.push({
          at, who: name,
          why: Number(existing.partner_id) === agencyOf(s)
            ? (isAgencyAdmin(s) || Number(existing.partner_owner_id) === Number(s.id)
                ? 'already on your list' : 'already on your agency\u2019s list')
            : 'already registered on the platform',
        });
      }

      const salt = newSalt();
      const person = db.createStudent(email, name, phone,
        hashPassword(newPassword(), salt), salt);
      /* The AGENCY, from the session. Never from the row, and never the
         signed-in account — a colleague's students belong to the agency, not
         to whichever colleague happened to type them in. */
      db.setPartner(person.id, agencyOf(s));
      /* Patch 289: a counsellor's upload is theirs to see; the admin's stays
         with the admin until it is moved. */
      if (!isAgencyAdmin(s)) db.setPartnerOwner(person.id, s.id);
      try {
        db.putProfile(person.id, {
          g_country: destination,
          g_level: String(row.level || '').slice(0, 40),
          g_field: String(row.field || '').slice(0, 80),
          g_budget: String(row.budget || '').slice(0, 40),
          a_cgpa: String(row.cgpa || '').slice(0, 10),
          g_intake: String(row.intake || '').slice(0, 40),
        });
      } catch (e) { /* the account is the thing; a profile field is not */ }
      added.push({ id: person.id, name, email });
    });

    if (added.length) {
      db.log(s.email, 'partner added students',
        s.name + ' added ' + added.length + ' student(s)'
        + (rejected.length ? ', ' + rejected.length + ' rejected' : ''));
      /* Patch 341: the agency's account manager, when it has one, takes them. */
      try { const ag = db.studentById(agencyOf(s)); partnerAutoAssign(agencyOf(s), added, ag ? ag.name : ''); } catch (e) { /* not fatal */ }
    }
    return json(res, 200, { added, rejected, total: list.length });
  }));

  /* Their own mark, in their own portal. Data URL, capped: a logo, not an
     asset library, and nothing new to authorise on the way in. */
  route('PUT', '/api/partner/logo', partnerOnly(async (req, res, s) => {
    const b = await readJson(req, BIG_JSON.get('/api/partner/logo'));
    const url_ = String(b.logo || '');
    if (url_ && !/^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);base64,/.test(url_)) {
      return json(res, 422, { error: 'That does not look like an image.' });
    }
    if (url_.length > 400000) {
      return json(res, 422, { error: 'That image is too big — 300KB or under, please.' });
    }
    /* Round 30 Sep (issue 21): an HTML file labelled as a PNG was accepted.
       The bytes have to be the kind of image the label says. */
    if (url_) {
      const m2 = /^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);base64,(.*)$/s.exec(url_);
      let buf = Buffer.alloc(0);
      try { buf = Buffer.from(m2[2], 'base64'); } catch (e) {}
      const kind = m2[1];
      const head = buf.slice(0, 12);
      const ok = kind === 'png' ? head.slice(0, 8).toString('hex') === '89504e470d0a1a0a'
        : (kind === 'jpeg' || kind === 'jpg') ? (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)
        : kind === 'gif' ? head.slice(0, 4).toString('latin1') === 'GIF8'
        : kind === 'webp' ? head.slice(0, 4).toString('latin1') === 'RIFF' && head.slice(8, 12).toString('latin1') === 'WEBP'
        : (() => { const t = buf.toString('utf8'); return /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(t) && !/<script|\son\w+\s*=|javascript:/i.test(t); })();
      if (!ok) return json(res, 422, { error: 'That file is not a real ' + (kind === 'svg+xml' ? 'SVG' : kind.toUpperCase()) + ' image. Save the logo again as a PNG or JPG and upload that.' });
    }
    /* The agency's mark, kept on the account that owns it, so a colleague
       changing it changes it for everybody — which is what a logo is. */
    if (Number(s.partner_id)) {
      return json(res, 403, {
        error: 'Only the account that owns this agency can change the logo.',
      });
    }
    db.setLogo(s.id, url_);
    return json(res, 200, { logo: url_ });
  }));

  route('GET', '/api/staff/me', staffOnly(async (req, res, s) => (ensureSuper(), json(res, 200, {
    /* Patch 201: what this person is, so screens can say it and offer only
       what they may do. The server checks every action regardless. */
    user: Object.assign(publicStudent(s), { level: levelOf(s), super: isSuper(s), kind: kindOf(s), scope: db.scopeOf(s) }),
    counsellors: s.role === 'admin'
      ? db.activeCaseworkers().map(c => ({ id: c.id, name: c.name, email: c.email }))
      : [],
    live: live.counts(),
    channels: notify.status(),
  }))));

  route('GET', '/api/staff/students', caseworkOnly(async (req, res, s) => {
    const rows = db.staffStudents(s).map(st => {
      const last = db.lastMessage(st.id);
      const docs = db.getDocuments(st.id);
      const orders = db.ordersFor(st.id);
      /* Patch 172 (15 Oct, item 10): a closed or test account holding the
         file shows as Unassigned (and counts there); `heldBy` names it. */
      const c = db.liveCounsellorOf(st);
      const held = !c && st.counsellor_id ? db.studentById(st.counsellor_id) : null;
      return {
        id: st.id, name: st.name, email: st.email, phone: st.phone,
        joined: st.created_at,
        /* Patch 177 (item 5): who referred them — the agency, a lead, or
           nobody (they signed up). `partner` is null when none. */
        partner: partnerOf(st),
        source: studentSourceOf(st),
        heldBy: held ? { id: held.id, name: held.name, closed: true } : null,
        /* Where they are in their life with us. The roster draws the closing
           control from this, and a control that cannot see the current value
           shows every file as open. */
        status: st.status || 'active',
        /* Patch 169 (B2B-03): the agency closed this file on their side. The
           office's own status is separate (and may still be "on the books"),
           so Admin says it in words rather than the two disagreeing. */
        agencyClosed: !!Number(st.partner_closed),
        closedAt: st.closed_at || '',
        closeNote: st.close_note || '',
        counsellor: c ? { id: c.id, name: c.name } : null,
        shortlist: db.getShortlist(st.id).length,
        /* Patch 177 (item 4): slots, counted once each (docCounts). */
        docsTotal: docCounts(docs).total,
        docsVerified: docCounts(docs).ok,
        docsWaiting: docCounts(docs).wait,
        unread: db.unreadForStaff(st.id),
        /* 8 Oct (F4): the MAIN package, not the newest order. */
        package: (() => { const m = packageOf(orders); return m.package || null; })(),
        addOns: packageOf(orders).addOns,
        addOnCount: packageOf(orders).addOnCount,
        /* Patch 266: `from` is the office's own name when the building wrote
           it (the welcome), the person's name when a person did — so the
           list stops reading "You:" over a message nobody typed. `spoken`
           says whether anybody at all has written in this thread: a sign-up
           whose only lines are the automatic welcome has not been contacted. */
        lastMessage: last ? { who: last.sender, body: last.body, at: last.created_at,
          from: last.sender === 'me' ? '' : (String(last.author || '').trim() || FROM_OFFICE),
          auto: last.sender !== 'me' && !String(last.author || '').trim() } : null,
        spoken: db.getMessages(st.id).some(m => m.sender === 'me' || String(m.author || '').trim()),
      };
    });
    /* Patch 177 (items 5, 14): `?source=partner|direct|lead` narrows the
       list; `?q=` matches name, email or PHONE — digits only, so
       "9000000228", "+91 90000 00228" and "+919000000228" all find the same
       person. The screen filters the same way on what it already holds. */
    const url = new URL(req.url, 'http://x');
    const srcQ = String(url.searchParams.get('source') || '').toLowerCase();
    const q = String(url.searchParams.get('q') || '').trim();
    let out = rows;
    if (['partner', 'direct', 'lead'].includes(srcQ)) out = out.filter(r => r.source === srcQ);
    if (q) out = out.filter(r => studentMatches(r, q));
    return json(res, 200, { students: out, role: s.role, name: s.name });
  }));
  /* Patch 177 (item 14): does a search string find this student? Words match
     the name, the email and the agency; a string with 7+ digits in it is a
     phone number and matches on digits alone (a leading 91 is dropped when
     ten digits remain). */
  function phoneDigits(x) {
    let d = String(x || '').replace(/\D+/g, '');
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    return d;
  }
  function studentMatches(r, q) {
    const s = String(q || '').trim().toLowerCase();
    if (!s) return true;
    const digits = phoneDigits(s);
    if (digits.length >= 7 && /^[\d\s()+-]+$/.test(s)) return phoneDigits(r.phone).includes(digits);
    return [r.name, r.email, r.partner && r.partner.agency].some(v => String(v || '').toLowerCase().includes(s));
  }

  route('GET', /^\/api\/staff\/student\/(\d+)$/, caseworkOnly(async (req, res, s, m) => {
    const id = Number(m[1]);
    if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
    const st = db.studentById(id);
    if (!st) return json(res, 404, { error: 'No such student' });
    db.markRead(id, 'staff');
    const c = st.counsellor_id ? db.studentById(st.counsellor_id) : null;
    return json(res, 200, {
      student: { id: st.id, name: st.name, email: st.email, phone: st.phone, joined: st.created_at, status: st.status || 'active' },
      /* Patch 177 (item 5): "Referred by <agency>" on the file header. */
      partner: partnerOf(st),
      source: studentSourceOf(st),
      counsellor: c ? { id: c.id, name: c.name } : null,
      profile: db.getProfile(id),
      shortlist: stateFor(st).shortlist,
      /* Patch 153: the machine's picks waiting on this counsellor, with the
         reason each is waiting. The student's own payload never carries
         these — their screen gets a count. */
      held: heldOf(id),
      apps: stateFor(st).apps,
      /* Round 178 (BUG-092): every event on each application, the office's
         own notes included — staff payload only. */
      appHistory: historyOf(id, true),
      /* Round 178 (BUG-094): the notices, newest first — the Activity tab. */
      activity: activityOf(id),
      /* The submission confirmations and decision letters, in their own basket
         and NOT in `docs` below — that list is the student's own checklist and
         the counters beside it read it as one. */
      appFiles: stateFor(st).appFiles,
      /* The office-only note per application (issue 3) — staff payload only. */
      internalNotes: (() => {
        /* Patch 160 (D11): the same shortlist rule as `apps`. */
        const listed = new Set(db.getShortlist(id).map(r => String(r.prog_id)));
        return Object.fromEntries(db.getApplications(id)
          .filter(a => listed.has(String(a.prog_id)) && String(a.internal_note || '').trim())
          .map(a => [a.prog_id, String(a.internal_note)]));
      })(),
      /* Patch 172 (N17-02): each FILE with its own id (its own link, its own
         Accept / Query), who sent it, its verdict, and the document's name —
         the screen groups them one block per document. */
      docs: staffDocRows(id),
      /* Patch 169 (STU-09.2): the student's own readiness figure, so the
         tile and their Documents screen say the same "N of 10". */
      readiness: (() => { try { return JOURNEY.readiness(db, id); } catch (e) { return null; } })(),
      orders: stateFor(st).orders,
      /* 8 Oct (F4): the main package and the add-ons, for the file header. */
      package: packageOf(db.ordersFor(id)),
      /* WHERE THIS FILE HAS GOT TO — derived from the tasks, never set.
         The header shows it, and when it stops moving it is what the office
         asks about. */
      phase: (() => {
        try { return TASKS.phaseOf(db, st); } catch (e) { return null; }
      })(),
      /* Patch 291: where this student stands, stage by stage. */
      standing: (() => { try { return standingOf(st, Date.now()); } catch (e) { return null; } })(),
      /* Patch 286: a documents step closed by exceptional approval — who,
         when, why, and which documents were missing. {} when none. */
      docException: (() => { try { return TASKS.docExceptionOf(db, id); } catch (e) { return {}; } })(),
      /* What is owed on this file and by when, brought up to date on open.
         The counsellor's own copy of the office's board, for one student —
         the same rows, with the same dates and the same lateness, so the two
         screens can never disagree about who is behind. */
      tasks: (() => {
        const now = Date.now();
        let rows = [];
        try { rows = TASKS.syncTasks(db, st, now); } catch (e) { rows = db.tasksFor(id); }
        /* CNS-01: steps the applications have overtaken read as done. */
        try { rows = TASKS.effectiveTasks(db, st, rows, now); } catch (e) { /* as stored */ }
        return rows.filter(t => String(t.status) !== 'dropped').map(t => ({
          id: t.id, title: t.title, due: t.due_at || '', basis: t.due_basis,
          status: t.status, note: t.note || '',
          over: TASKS.lateness(t, now),
          done: t.done_at ? String(t.done_at).slice(0, 10) : '',
          derived: !!t.derived, why: t.derivedWhy || '',
          /* Round 177 (item 3): overtaken by the applications but not backed
             by the file — "Applications are at Submitted but 10 of 10
             required documents are still missing". */
          waitingOn: t.waitingOn || '',
          /* N17-01: the template key, and why "done" is refused right now. */
          key: t.task_key,
          lock: TASKS.CLOSED.has(String(t.status)) ? ''
            : (() => { try { return TASKS.doneBlock(db, st, t); } catch (e) { return ''; } })(),
        }));
      })(),
      /* N17-05: the visa decision and travel date, and the visa file's
         readiness — the Tasks tab draws its "Visa decision" box from these. */
      visa: (() => { try { return TASKS.visaOf(db, id); } catch (e) { return null; } })(),
      visaReady: (() => { try { return JOURNEY.visaReadiness(db, id); } catch (e) { return null; } })(),
      /* Round 178 (BUG-091): the same steps as a timeline — done (when, by
         whom, or ticked by the applications), the one in hand, and what is
         still to come with the reason it cannot start. The Tasks tab draws
         this; `tasks` above stays for the counts and older callers. */
      timeline: (() => { try { return TASKS.timeline(db, st, Date.now()); } catch (e) { return null; } })(),
      /* The drafts the student wrote in the studio. The counsellor is the one
         being paid to rewrite them, so making them ask for a copy by email is
         a step that exists for no reason. */
      drafts: draftsFor(id),
      msgs: db.getMessages(id).map(msgShape(id)),
      /* What an administrator has said about this conversation, to the person
         having it. The student never sees this — it is not on their record and
         it is not in their messages. Opening the file is reading it, so it
         stops being unread here. */
      guidance: (() => {
        const notes = db.staffNotes(id);
        if (s.role !== 'admin') db.markStaffNotesSeen(id, s.id);
        return notes.map(guideShape);
      })(),
    });
  }));

  /*
   * The counsellor runs the student's list.
   *
   * This is the actual job. A counsellor agrees a shortlist on the phone and
   * then had no way to put it anywhere — the student had to add each university
   * themselves, from a finder, having just been told which ones over a call.
   * The agreed shortlist is also what the admission guarantee attaches to, so
   * "agreed" needs to mean a row in a database rather than a memory of a
   * conversation.
   *
   * The programme is looked up in OUR catalogue by id, exactly as it is for a
   * student, so a counsellor cannot invent a university or a fee either.
   */
  route('POST', /^\/api\/staff\/student\/(\d+)\/shortlist$/,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
      const st = db.studentById(id);
      if (!st) return json(res, 404, { error: 'No such student' });

      const b = await readJson(req);
      const p = lookup(String(b.id || ''));
      if (!p) return json(res, 404, { error: 'No such programme in the catalogue.' });

      const already = db.getShortlist(id).some(x => String(x.prog_id) === String(p.id));
      /* Round 175 (item 4): a programme whose every published deadline has
         passed is not added on a click. The screen is told (409, closed) and
         asks "Add anyway?"; a second request with force:true goes through,
         and the student is told that the next intake is not announced yet. */
      const dl = MATCHES.deadlineInfo(p);
      const lastSaid = dl.last ? dl.last.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
      if (dl.closed && !already && b.force !== true) {
        return json(res, 409, { closed: true, lastDeadline: MATCHES.isoDay(dl.last),
          error: 'Every deadline for this programme has passed' + (lastSaid ? ' (last ' + lastSaid + ')' : '') + '. Add anyway?' });
      }
      db.addShortlist(id, p, 'office', undefined, { name: s.name, role: s.role });
      if (typeof db.undismissShortlist === 'function') db.undismissShortlist(id, p.id);
      /* Where it sits on the student's list: the matcher's rank for their
         profile, or after the machine's picks (round 165). */
      try {
        const prof = db.getProfile(id);
        await rankOfficeRowsOff(id, prof, typeof db.dismissedFor === 'function' ? db.dismissedFor(id) : [],
          db.getShortlist(id).filter(x => x.added_by === 'matched').length);
      } catch (e) { /* the row is on the list; the order is cosmetic */ }
      if (!already) {
        db.log(s.name, 'added a university', st.name + ' — ' + (p.university || p.id));
        /* "University application submission, every uni has a date" — so the
           submission task for this one, dated back from its own deadline,
           exists from the moment the university does rather than from
           whenever the sweep next comes round. */
        try { TASKS.syncTasks(db, st); } catch (e) {}
        /* The student is told, on their own thread, because a university
           appearing on their list without explanation is unsettling — and
           because this is the counsellor doing visible work. */
        /* THE COURSE, NOT ONLY THE UNIVERSITY.
         *
         * "System is sending message to student with the university name only.
         * Course name is not mentioned."
         *
         * It was meant to. The line read `p.name`, and a catalogue row has no
         * `name` — the course is `program`. So the whole clause was undefined
         * on all 171 rows and fell away silently, and a student with three
         * programmes at one university got three identical messages.
         *
         * A university offers many courses; the course is the thing being
         * added. It leads. */
        /* "I have added" is a person speaking, so it carries that person's
           name. Left unstamped, the student read a counsellor's own decision
           as a notice from the building — which is exactly the complaint
           this whole column was added to answer, still true on the messages
           a counsellor actually causes. */
        notice(id, 'I have added ' + progSaid(p) + ' to your list.'
          + (dl.closed ? ' Its next intake is not announced yet; your counsellor will confirm.' : ''), s.name);
        pingThread(id);
        live.toStudent(id, 'shortlist', {});
      }
      return json(res, 200, { shortlist: stateFor(st).shortlist, apps: stateFor(st).apps, closed: dl.closed });
    }));

  /* ------------------------------------------------ what fits, for staff
   *
   * "We hide the university shortlist until paid by student, so we need these
   *  proper filters to work in the counsellor and admin panel so that
   *  shortlisting of the unis can be tested." (patch 147)
   *
   * The finder's filters, with names, run through the SAME rules the paid
   * shortlist uses (MATCHES.screen / MATCHES.plan). The student's profile is
   * the starting point; anything on the query overrides it for this search
   * only — nothing is saved to their file.
   */
  const FIT_KEYS = ['g_country', 'g_level', 'g_field', 'g_field2', 'g_intake', 'b_total', 'e_test', 'e_score',
    'g_german', 'w_has', 'w_months', 'd_course', 'd_dur', 'd_cgpa', 'd_max', 'd_pass', 'a_test', 'a_score', 'g_papers',
    /* Patch 153: the second English and aptitude tests, the GRE by section,
       the bachelor's in ECTS, class rank, and whether ranked admission is
       acceptable — every answer the home page's finder can now take. */
    'e2_test', 'e2_score', 'a2_test', 'a2_score', 'a_quant', 'a_verbal', 'a_awa', 'd_ects', 'd_top', 'g_restricted', 'g_field3',
    /* Round 175 (item 6): "MOI letter: yes / no" beside the English test. */
    'd_moi'];
  /* Round 175 (item 6): a score that cannot exist is not "not given" — a
     CGPA of 15, −3 or 'abc', or a maximum of 0, was accepted silently and
     counted as no CGPA, which fitted MORE programmes than a real 7.5. Each
     impossible value is named with its field, so the panel can say so
     beside the box (422, {error, fields:[{field, why}]}). Blank is still
     "not said". */
  const fitErrors = q => {
    const out = [];
    const given = k => q[k] !== undefined && q[k] !== null && String(q[k]).trim() !== '';
    const num = k => Number(String(q[k]).trim().replace(',', '.'));
    const bad = (field, why) => out.push({ field, why });
    const range = (k, lo, hi, what, field) => {
      if (!given(k)) return null;
      const n = num(k);
      if (!Number.isFinite(n)) { bad(field || k, what + ' must be a number'); return null; }
      if (n < lo || n > hi) { bad(field || k, what + ' must be between ' + lo + ' and ' + hi); return null; }
      return n;
    };
    const max = given('d_max') ? num('d_max') : 10;
    if (given('d_max') && !(Number.isFinite(max) && max > 0 && max <= 100)) bad('d_max', 'The CGPA scale (out of) must be a number above 0, at most 100');
    if (given('d_cgpa')) {
      const c = num('d_cgpa');
      if (!Number.isFinite(c)) bad('d_cgpa', 'The CGPA must be a number');
      else if (c <= 0) bad('d_cgpa', 'The CGPA must be above 0');
      else if (Number.isFinite(max) && max > 0 && c > max) bad('d_cgpa', 'The CGPA cannot be more than its scale (' + max + ')');
    }
    if (given('d_pass')) {
      const p = num('d_pass');
      if (!Number.isFinite(p) || p < 0) bad('d_pass', 'The pass mark must be a number, 0 or more');
      else if (Number.isFinite(max) && max > 0 && p >= max) bad('d_pass', 'The pass mark must be below the scale (' + max + ')');
      /* Round 177 (item 16): a pass mark of 9 with a CGPA of 7.8 ran — the
         German grade could not be worked out, so the row fitted MORE. A CGPA
         below the pass mark they gave is not a profile; it is a typo. */
      else if (given('d_cgpa') && Number.isFinite(num('d_cgpa')) && num('d_cgpa') > 0 && num('d_cgpa') < p) bad('d_pass', 'The CGPA is below the pass mark you gave');
    }
    /* Round 177 (item 16): "Atlantis" was read as no destination — any
       country. The destination is blank, or a country we can name (the
       catalogue's own, or any ISO name / code); each part of "Germany,
       Poland" is checked. "Open to advice" is the profile's own blank. */
    if (given('g_country')) {
      const parts = String(q.g_country).split(',').map(s => s.trim()).filter(Boolean);
      const known = s => /open to advice/i.test(s) || !!ISO_COUNTRIES.byName(s) || !!ISO_COUNTRIES.byCode(s.length === 2 ? s : '')
        || Object.keys(countryMap()).some(c => c.toUpperCase() === s.toUpperCase() || String((countryMap()[c] || {}).name || '').toLowerCase() === s.toLowerCase());
      const odd = parts.filter(s => !known(s));
      if (odd.length) bad('g_country', 'We do not know a country called "' + odd[0].slice(0, 40) + '" — pick one from the list, or leave it blank for any country');
    }
    const eng = String(q.e_test || '').toLowerCase();
    if (/ielts/.test(eng)) range('e_score', 0, 9, 'An IELTS score');
    else if (/toefl/.test(eng)) range('e_score', 0, 120, 'A TOEFL score');
    else if (/pte/.test(eng)) range('e_score', 10, 90, 'A PTE score');
    if (/^gre$/i.test(String(q.a_test || '').trim())) {
      range('a_score', 260, 340, 'A GRE total');
      range('a_quant', 130, 170, 'A GRE Quant score');
      range('a_verbal', 130, 170, 'A GRE Verbal score');
      range('a_awa', 0, 6, 'A GRE AWA score');
    }
    range('ggpa', 1, 4, 'A German grade (1.0 best, 4.0 pass)');
    range('w_months', 0, 600, 'Work experience in months');
    return out;
  };
  /* Patch 316: the fit test in two parts — what is asked (fitAsk: the
     profile with the screen's answers over it, and the filters), and the
     arithmetic (FITCORE.compute), which reads the whole catalogue and so
     runs on the second reader. fitRun answers { busy: true } when that
     reader cannot take it and the catalogue is too big to do it here. */
  const fitRun = async (profile, q, owedParts) => {
    const ask = fitAsk(profile, q);
    if (ask.early) return ask.early;
    const got = await heavyDo('fit', { type: 'fit', prof: ask.prof, opts: ask.opts, parts: owedParts || [],
      countries: JSON.parse(JSON.stringify(countryMap() || {})), rows: FITCORE.rowsSpec(ask.prof) },
      () => FITCORE.compute(rowsFor(ask.prof), ask.prof, ask.opts, owedParts || [], countryMap()));
    /* A remembered answer is shared: the route adds its own lines to a copy. */
    return got.busy ? got : Object.assign({}, got.value);
  };
  const fitAsk = (profile, q) => {
    const prof = Object.assign({}, profile || {});
    FIT_KEYS.forEach(k => { if (q[k] !== undefined) prof[k] = String(q[k]); });
    const opts = { kind: /^(public|private)$/.test(String(q.kind || '')) ? q.kind : 'any',
      field: String(q.field || '').trim(), q: String(q.q || '').slice(0, 80),
      ceiling: q.ceiling === undefined || q.ceiling === '' ? undefined : Number(q.ceiling) || 0,
      limit: Number(q.limit) || 100,
      ggpa: q.ggpa, tuitionMax: q.tuitionMax, spec: String(q.spec || '').slice(0, 80),
      feeModel: String(q.feeModel || ''), restricted: String(q.restricted || ''),
      /* 10 Oct: chosen tags, ';'-joined — screen() keeps the rows that carry every one. */
      tags: String(q.tags || '').slice(0, 2000) };
    /* Round 175 (item 4c): an empty profile is not a profile. With neither
       a level nor a field (words or the exact dropdown) and no CGPA, the
       screen "fitted" 2,707 of 2,740 programmes to nobody in particular —
       so nothing is counted; the answer names what is needed first. A tag
       or name search with a CGPA still runs (the admin's catalogue test). */
    {
      const w0 = MATCHES.wants(prof);
      const needs = [];
      if (!w0.level) needs.push('level');
      if (!w0.field && !opts.field) needs.push('field');
      if (needs.length === 2 && !w0.cgpa) {
        return { early: { profile: prof, usable: false, needs, fits: [], near: [],
          counts: { looked: 0, fits: 0, near: 0, unknownDates: 0 }, auto: [] } };
      }
    }
    return { prof, opts };
  };

  route('GET', /^\/api\/staff\/student\/(\d+)\/fit$/, caseworkOnly(async (req, res, s, m) => {
    const id = Number(m[1]);
    if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
    const st = db.studentById(id);
    if (!st) return json(res, 404, { error: 'No such student' });
    const q = url.parse(req.url, true).query || {};
    const owed = matchEntitlement(st);
    /* Nothing bought: the counts the packages on sale promise, so the test
       says what a purchase would deliver (patch 153). 3/10 only when the
       content has no packages at all. */
    const parts = owed.parts && owed.parts.length ? owed.parts
      : MATCHES.partsFor(content).map(p => Object.assign(p, {
          package: (p.kind === 'public' ? 'Public University Unlock' : 'Private shortlist of ' + p.count) + ' (not bought)' }));
    const bad = fitErrors(q);
    if (bad.length) return json(res, 422, { error: 'Some answers cannot be right: ' + bad.map(x => x.why).join('; ') + '.', fields: bad });
    const out = await fitRun(db.getProfile(id), q, parts);
    if (out.busy) return heavyBusy(res);
    out.bought = !!(owed.parts && owed.parts.length);
    out.onList = db.getShortlist(id).map(r => String(r.prog_id));
    out.dismissed = typeof db.dismissedFor === 'function' ? db.dismissedFor(id) : [];
    return json(res, 200, out);
  }));

  /*
   * Round 178 (F7.5): THE STUDENT'S SHORTLIST AS AN EXCEL FILE, for the
   * counsellor. One row per programme on the office's list (what the
   * counsellor agreed — not the ones the student only marked), exactly
   * these columns, in this order. Staff only, and only for a student this
   * counsellor may see. Reuses the catalogue export's writer (sheet.js).
   */
  const SHORTLIST_XLSX_COLUMNS = ['University', 'Programme', 'Tuition fee', 'IELTS/TOEFL requirement', 'GPA requirement',
    'Application start', 'Application end', 'Programme link'];
  function shortlistXlsxRows(studentId) {
    const day = v => { const d = new Date(String(v || '').slice(0, 10) + 'T00:00:00Z'); return isNaN(d) ? String(v || '') : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); };
    const season = i => (/summer|spring/i.test(String((i && i.season) || '')) ? 'Summer' : 'Winter');
    const inr = n => '₹' + Math.round(Number(n)).toLocaleString('en-IN');
    return db.getShortlist(studentId).filter(r => String(r.added_by) !== 'student').map(r => {
      const raw = (typeof db.programme === 'function' ? db.programme(r.prog_id) : null) || {};
      const p = raw.id ? UNIS.fromRow(raw) : {};
      const q = p.reqs || {};
      const indicative = !!(raw.fee_indicative || p.feeIndicative === true || /agent/i.test(String(raw.fee_source || p.feeSource || '')));
      const t = q.tuitionEurSem;
      let fee = t === 0 ? 'No tuition fee' : (t != null && t !== '') ? '€' + Number(t).toLocaleString('en-IN') + ' / semester'
        /* Patch 183: the catalogue row's fee as fromRow reads it (a sub-₹2 lakh
           portal figure is "not stated"), not the raw column behind it. */
        : Number(raw.id ? UNIS.fromRow(raw).totalInr : (p.totalInr || r.total_inr || 0)) > 0 ? inr(raw.id ? UNIS.fromRow(raw).totalInr : (p.totalInr || r.total_inr)) + ' total' : (p.isPublic || r.is_public ? 'No tuition fee' : 'Not stated');
      if (indicative && fee !== 'Not stated') fee += ' (indicative)';
      const eng = [q.ieltsMin != null ? 'IELTS ' + q.ieltsMin : '', q.toeflMin != null ? 'TOEFL ' + q.toeflMin : ''].filter(Boolean).join(' / ')
        + (q.moiAccepted === true ? '; MOI accepted' : q.moiAccepted === 'maybe' ? '; MOI possibly accepted' : '');
      const gpa = p.germanGpa != null ? (Number(p.germanGpa) >= 4 ? 'No minimum stated (German 4.0)' : 'German grade ' + Number(p.germanGpa).toFixed(1))
        : p.minCgpa != null ? 'CGPA ' + p.minCgpa : 'Not stated';
      const intakes = (p.intakes || []).filter(Boolean);
      const opens = intakes.map(i => { const o = i.opens || i.open || i.openDate || i.start || ''; return o ? season(i) + ': ' + day(o) : ''; }).filter(Boolean).join('; ');
      const ends = intakes.map(i => (i.deadline ? season(i) + ': ' + day(i.deadline) : '')).filter(Boolean).join('; ');
      return [p.university || r.university || '', p.program || r.program || '', fee, eng.replace(/^; /, '') || 'Not stated', gpa,
        opens || 'Not stated', ends || 'Not stated', p.url || r.url || ''];
    });
  }
  route('GET', /^\/api\/staff\/student\/(\d+)\/shortlist\.xlsx$/, caseworkOnly(async (req, res, s, m) => {
    const id = Number(m[1]);
    if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
    const st = db.studentById(id);
    if (!st) return json(res, 404, { error: 'No such student' });
    const body = SHEET.writeXlsx(SHORTLIST_XLSX_COLUMNS, shortlistXlsxRows(id), 'Shortlist');
    const who = String(st.name || 'student').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'student';
    db.log(s.name, 'exported a shortlist', st.name + ' — ' + db.getShortlist(id).filter(r => String(r.added_by) !== 'student').length + ' programmes');
    res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="glovels-shortlist-${who}-${new Date().toISOString().slice(0, 10)}.xlsx"`,
      'Content-Length': body.length, 'Cache-Control': 'no-store' });
    return res.end(body);
  }));

  /* The same, for a profile typed in on the admin screen — to test the
     matcher without a student, a payment or a shortlist. */
  route('POST', '/api/staff/fit', staffOnly(async (req, res) => {
    const b = await readJson(req);
    const q = Object.assign({}, b.filters || {});
    const bad = fitErrors(q);
    if (bad.length) return json(res, 422, { error: 'Some answers cannot be right: ' + bad.map(x => x.why).join('; ') + '.', fields: bad });
    const sold = MATCHES.partsFor(content);
    const parts = [{ kind: 'public', count: Number(b.publicCount) || sold[0].count, package: 'Public University Unlock' },
      { kind: 'private', count: Number(b.privateCount) || sold[1].count, package: 'Private shortlist of ' + (Number(b.privateCount) || sold[1].count) }];
    const out = await fitRun(b.profile || {}, q, parts);
    if (out.busy) return heavyBusy(res);
    return json(res, 200, out);
  }));

  route('DELETE', /^\/api\/staff\/student\/(\d+)\/shortlist\/(.+)$/,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
      const st = db.studentById(id);
      if (!st) return json(res, 404, { error: 'No such student' });

      const progId = decodeURIComponent(m[2]);
      const row = db.getShortlist(id).find(x => String(x.prog_id) === progId);
      /* Patch 153: a HELD pick dismissed here was never on the student's
         list, so there is nothing to tell them — it goes, it stays gone
         (dismissed), and the review task closes when it was the last one. */
      const heldRow = !row && typeof db.getHeld === 'function'
        ? db.getHeld(id).find(x => String(x.prog_id) === progId) : null;
      db.removeShortlist(id, progId, { name: s.name, role: s.role });
      /* The application goes with it. A tracker for a university nobody is
         applying to any more is a row that will be wrong forever. */
      db.removeApplication(id, progId);
      /* And the machine is told: a re-pick on the student's next profile save
         put a removed university straight back. */
      if (typeof db.dismissShortlist === 'function') db.dismissShortlist(id, progId, row ? row.added_by : (heldRow ? 'held' : 'matched'));
      if (row) {
        db.log(s.name, 'removed a university', st.name + ' — ' + (row.university || progId));
        notice(id, 'I have taken ' + progSaid(row)
          + ' off your list.', s.name);
        pingThread(id);
        live.toStudent(id, 'shortlist', {});
      } else if (heldRow) {
        db.log(s.name, 'dismissed a held pick', st.name + ' — ' + (heldRow.university || progId));
        try { TASKS.holdReview(db, st, db.getHeld(id).length); } catch (e) {}
      }
      return json(res, 200, { shortlist: stateFor(st).shortlist, apps: stateFor(st).apps, held: heldOf(id) });
    }));

  /*
   * THE COUNSELLOR HAS LOOKED: a held pick goes on the student's list
   * (patch 153). It becomes a machine pick — 'matched', the same as the
   * clear-cut ones — because that is what it was; the hold was a pause, not
   * a different kind of row. The student is told in the thread, with the
   * condition it was held for, so "restricted admission" is a thing they
   * have read before the counsellor rings. The review task closes with the
   * last one.
   */
  const heldOf = id => (typeof db.getHeld === 'function' ? db.getHeld(id) : []).map(r => ({
    id: r.prog_id, program: r.program, university: r.university, city: r.city,
    country: r.country, totalInr: r.total_inr, isPublic: !!r.is_public, url: r.url,
    reason: String(r.hold_reason || ''), heldAt: r.added_at,
  }));
  route('POST', /^\/api\/staff\/student\/(\d+)\/shortlist\/(.+)\/release$/,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
      const st = db.studentById(id);
      if (!st) return json(res, 404, { error: 'No such student' });
      const progId = decodeURIComponent(m[2]);
      const was = typeof db.getHeld === 'function' ? db.getHeld(id).find(x => String(x.prog_id) === progId) : null;
      if (!was) return json(res, 404, { error: 'That programme is not being held for review' });
      const row = db.releaseHeld(id, progId, { name: s.name, role: s.role });
      db.log(s.name, 'released a held pick', st.name + ' — ' + (was.university || progId)
        + (was.hold_reason ? ' (' + was.hold_reason + ')' : ''));
      notice(id, 'I have looked at ' + progSaid(row || was) + ' and it is on your list now.'
        + (was.hold_reason ? ' Worth knowing: ' + String(was.hold_reason) + '.' : ''),
        s.name);
      pingThread(id);
      try { TASKS.syncTasks(db, st); } catch (e) {}
      try { TASKS.holdReview(db, st, db.getHeld(id).length); } catch (e) {}
      live.toStudent(id, 'shortlist', {});
      return json(res, 200, { shortlist: stateFor(st).shortlist, apps: stateFor(st).apps, held: heldOf(id) });
    }));

  /*
   * Where each application has got to.
   *
   * The student's own screen has always shown a five-stage tracker; nobody
   * could move it. So it sat at stage zero for every student on the site while
   * their counsellor filed applications, and the one question a student asks —
   * "where is mine up to" — had no answer on the screen built to answer it.
   */
  route('PUT', /^\/api\/staff\/student\/(\d+)\/application\/(.+)$/,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
      const st = db.studentById(id);
      if (!st) return json(res, 404, { error: 'No such student' });

      const progId = decodeURIComponent(m[2]);
      const row = db.getShortlist(id).find(x => String(x.prog_id) === progId);
      if (!row) return json(res, 404, { error: 'That is not on this student\'s list.' });

      const b = await readJson(req);
      const before = db.getApplications(id).find(a => String(a.prog_id) === progId);
      /* Round 177 (item 6): A PARTIAL UPDATE. Saving a note alone used to
         send the stage back to 0 and clear the outcome — the screen worked
         round it by re-sending both, and anything else that called this
         lost the record. Only the fields in the body change; the rest is
         read off the row as it stands. */
      const hasStage = b.stage !== undefined && b.stage !== null;
      const hasOutcome = b.outcome !== undefined && b.outcome !== null;
      /* Round 177 (item 10): a stage that is not on the list, or an outcome
         nobody recognises, is refused with the reason — not quietly turned
         into 4, 0 or "no decision". */
      if (hasStage) {
        const n = Number(b.stage);
        if (!Number.isInteger(n) || n < 0 || n >= APPS.STAGES.length) {
          return json(res, 422, { error: 'The stage has to be a whole number from 0 to '
            + (APPS.STAGES.length - 1) + ' (' + APPS.STAGES[0].n + ' … ' + APPS.STAGES[APPS.STAGES.length - 1].n + ').' });
        }
      }
      if (hasOutcome && !APPS.OUT_KEYS.includes(String(b.outcome))) {
        return json(res, 422, { error: 'An outcome is one of: ' + APPS.OUTCOMES.map(o => o.n).join(', ') + '.' });
      }
      const stage = hasStage ? APPS.cleanStage(b.stage) : Number((before || {}).stage || 0);
      const outcome = hasOutcome ? APPS.cleanOutcome(b.outcome) : String((before || {}).outcome || '');
      /* Round 177 (item 6): OPTIMISTIC CONCURRENCY. Two people with the same
         row open: the second save carries the `updatedAt` it was read with
         and is refused when the row has moved, with the current row to
         reload from. A caller that sends nothing is not checked (the office's
         scripts and the older screens). */
      const ifAt = b.ifUpdatedAt === undefined || b.ifUpdatedAt === null ? undefined : String(b.ifUpdatedAt || '');
      if (ifAt !== undefined && String((before || {}).updated_at || '') !== ifAt) {
        return json(res, 409, {
          conflict: true,
          error: 'Someone else changed this application since you opened it — it has been reloaded.',
          current: before ? { stage: Number(before.stage || 0), outcome: String(before.outcome || ''),
            note: String(before.note || ''), internalNote: String(before.internal_note || ''),
            updatedAt: String(before.updated_at || '') } : null,
        });
      }
      /* ABSENT AND EMPTY ARE DIFFERENT ANSWERS. A screen that moves the stage
         and says nothing about the note must not erase the note; a counsellor
         clearing the box must be able to erase it. `undefined` keeps, `''`
         clears — and the store reads the same distinction. */
      const note = b.note === undefined ? undefined
        : String(b.note || '').replace(/\s+$/, '').slice(0, 600);
      /* N17-03 (16 Oct): AN OUTCOME IS WHAT THE UNIVERSITY SAID, so it can only
         be recorded at "Decision". One wrong click on an application at
         "Documents collected" told a student they had an offer that did not
         exist. A stage correction that keeps an outcome already recorded is
         allowed (and silent); a NEW outcome away from Decision is refused. */
      const DECIDED = APPS.STAGES.findIndex(x => x.k === 'decided');
      const wasOutcome = String((before || {}).outcome || '');
      const outcomeChanged = outcome !== wasOutcome;
      if (outcomeChanged && outcome && stage !== DECIDED) {
        return json(res, 409, {
          error: 'An outcome can only be recorded once the application is at “'
            + APPS.STAGES[DECIDED].n + '”. Move the stage to ' + APPS.STAGES[DECIDED].n + ' first.',
        });
      }
      /* …and a programme the office no longer offers needs it said twice. */
      if (outcomeChanged && outcome && b.confirmWithdrawn !== true) {
        let gone = false;
        try { const pr = typeof db.programme === 'function' ? db.programme(progId) : null; gone = !!(pr && !pr.active); } catch (e) { gone = false; }
        if (gone) {
          return json(res, 409, {
            needsConfirm: true,
            error: progSaid(row) + ' is no longer offered. Confirm that the university really sent “'
              + APPS.outcomeOf(outcome).n + '” before the student is told.',
          });
        }
      }
      /* Round 178 (BUG-092): signed — the store writes one dated event per change. */
      const who = { name: s.name, role: s.role };
      db.putApplication(id, progId, stage, outcome, note, who);
      /* Round 30 Sep (issue 3): the office-only note. Stored apart, never
         shown to the student and never messaged to them. */
      if (b.internalNote !== undefined) {
        db.putApplicationInternal(id, progId, String(b.internalNote || '').replace(/\s+$/, '').slice(0, 1000), who);
      }
      /* Round 177 (item 3): the counsellor records reality, so a stage ahead
         of the file is saved — but it is said back, and nothing on the
         journey is completed by it. "Application drafted" onwards needs the
         student's documents; the task list shows the same gap. */
      let warning = '';
      const DRAFT = APPS.STAGES.findIndex(x => x.k === 'draft');
      if (stage >= DRAFT && (!before || Number(before.stage || 0) < stage)) {
        try {
          const R = JOURNEY.readiness(db, id);
          if (R.ok < R.of) {
            warning = 'Saved at “' + APPS.STAGES[stage].n + '” — but only ' + R.ok + ' of ' + R.of
              + ' required documents are verified, so “Profile completed and documents collected” '
              + 'stays open and the journey stays at Profile and documents until they are.';
          }
        } catch (e) { warning = ''; }
      }

      /* The sentence the student reads, from the one list rather than written
         again here. It used to say "Offer" or "has said no" and nothing else,
         so a waitlist and a deferral both reached the student as the stage
         they happened to be on. */
      const said = outcome
        ? APPS.outcomeOf(outcome).said(progSaid(row))
        : progSaid(row) + ': ' + APPS.STAGES[stage].n;

      /* Only when it actually moved. A counsellor tidying up ten rows should
         not send a student ten messages saying nothing changed. */
      const moved = !before || before.stage !== stage || before.outcome !== outcome;
      /* N17-04 (16 Oct): WHAT THE STUDENT IS TOLD. The outcome sentence goes
         when the OUTCOME changes, and only then — each stage correction on an
         application with an offer re-sent "an offer from …" (three in two
         minutes). A stage move with no outcome on the file is said when it
         goes forward, never for "Decision" with nothing decided (it told the
         student nothing), and never for a correction backwards. */
      const wasStage = before ? Number(before.stage || 0) : -1;
      const tell = (outcomeChanged && outcome) ? said
        : (!outcomeChanged && !outcome && stage > wasStage && stage !== DECIDED) ? said
        : '';
      if (moved) db.log(s.name, 'moved an application', st.name + ' — ' + said);
      if (tell) { notice(id, 'Update on your applications — ' + tell + '.', s.name); pingThread(id); }
      /* The note is its own event, with its own sentence. Folding it into the
         one above would send "Update on your applications — Filed" to somebody
         whose stage did not move and whose counsellor had just explained why
         it had not — which is the opposite of what they were told. */
      const noted = note !== undefined && note !== String((before || {}).note || '');
      if (noted && note) {
        db.log(s.name, 'wrote an application note', st.name + ' — ' + progSaid(row));
        notice(id, progSaid(row) + ' — ' + note, s.name);
        pingThread(id);
      }
      if (moved || noted) live.toStudent(id, 'apps', {});
      /* Patch 330: an offer recorded on an application whose decision letter
         is already on it — that letter goes to the visa file as the offer. */
      if (outcomeChanged && APPS.hadOffer(outcome)) {
        try {
          const letters = db.docsInKey(id, 'app:' + progId + ':decision') || [];
          const hasOffer = db.docsInKey(id, 'visa-offer').some(d => String(d.status) === 'ok');
          const last = letters[letters.length - 1];
          if (last && !hasOffer) {
            const dir = path.join(uploadDir, String(id));
            const ext = (path.extname(String(last.stored_name || '')) || '').slice(0, 10).replace(/[^.a-z0-9]/gi, '');
            const copy = 'visa-offer-' + Date.now() + ext;
            fs.copyFileSync(path.join(dir, last.stored_name), path.join(dir, copy));
            const v = db.addDocument(id, 'visa-offer', last.filename || 'offer letter', copy, Number(last.bytes || 0), 'staff');
            if (v) db.setFileState(id, v.id, 'ok');
          }
        } catch (e) { /* the application keeps its letter either way */ }
      }
      const after = db.getApplications(id).find(a => String(a.prog_id) === progId) || {};
      return json(res, 200, { apps: stateFor(st).apps, moved, noted, told: !!tell,
        warning, updatedAt: String(after.updated_at || '') });
    }));

  route('POST', /^\/api\/staff\/student\/(\d+)\/message$/, caseworkOnly(async (req, res, s, m) => {
    const id = Number(m[1]);
    if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
    const b = await readJson(req);
    /* CNS-07 (3): the same 5,000 as the student's box. */
    if (String(b.body || '').length > MSG_MAX) return json(res, 422, { error: msgTooLong(String(b.body).length) });
    const body = String(b.body || '').trim().slice(0, MSG_MAX);
    if (!body) return json(res, 422, { error: 'Nothing to send' });

    /* The one message on the whole thread that a person actually typed, and
       the one place the person's name was in scope and thrown away. */
    db.addMessage(id, 'them', body, '', s.name);
    const st = db.studentById(id);
    const msgs = db.getMessages(id);
    const last = msgs[msgs.length - 1];
    const payload = { who: 'them', t: last.body, file: '', attachment: null,
      from: s.name, at: last.created_at };

    /* toThread already reaches the student — pushing to both delivered the same
       reply twice and it appeared as two bubbles. */
    live.toThread(id, st.counsellor_id, 'message',
      { studentId: id, studentName: st.name, msg: payload });

    if (!live.isOnline('student', id)) {
      /* The phone first, the same way round as the counsellor's side one
         screen over. This is the notification a student installed the app for:
         "we replied three days ago" is a complaint about a reply nobody was
         told had arrived. The email still goes, because it is the record and
         the fallback for a device that never registered. */
      if (push) {
        push.toPerson(id, {
          title: s.name,
          body,
          url: (siteUrl || '') + '/messages',
          /* One tag for the whole thread, so a counsellor sending three lines
             replaces itself on the lock screen rather than stacking. */
          tag: 'counsellor-reply',
        }).catch(() => {});
      }
      notify.notify({
        to: st.email,
        phone: st.phone,
        email: EMAILS.counsellorReplied({
          studentName: st.name, counsellorName: s.name, body, siteUrl,
        }),
        whatsapp: { text: `${s.name} replied on Glovels: "${body.slice(0, 120)}"` },
      }).catch(() => {});
    }
    return json(res, 200, { msg: payload });
  }));

  /* Somebody is typing. Nothing is stored — it is a hint, and a hint that
     arrives late is worse than none. */
  /* The other direction: a counsellor sending an offer letter, a form to
     sign, a checklist. It goes on the student's file too, because "where is
     that form they sent me" is the same question in reverse. */
  route('POST', /^\/api\/staff\/student\/(\d+)\/attach$/,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
      const st = db.studentById(id);
      if (!st) return json(res, 404, { error: 'No such student' });
      const parsed = await oneFile(req, res);
      if (!parsed) return true;

      const key = storeAttachment(id, parsed.file, 'them');
      const note = String(parsed.fields.body || '').slice(0, 400);
      db.addMessage(id, 'them', note || 'Sent you ' + parsed.file.filename, key, s.name);
      db.log(s.name, 'shared a document', st.name + ' — ' + parsed.file.filename);

      const msgs = db.getMessages(id).map(msgShape(id));
      live.toStudent(id, 'message', { studentId: id, msg: msgs[msgs.length - 1] });
      return json(res, 200, { msgs });
    }));

  /*
   * Finished work, handed back into the student's own file.
   *
   * Vishal: "lor and sop, visa check list of the counsellor has finalised. it
   * should be shared to the partner in the student documents. this place these
   * should be available."
   *
   * A counsellor could already send a file — but only as a chat attachment,
   * under a random `shared-…` key, which lands in the conversation and nowhere
   * else. The agency has no conversation (by design) and the student's own
   * Documents screen shows named slots, so a finished SOP sent that way was
   * invisible on both. This puts it in the slot it belongs to.
   *
   * It arrives VERIFIED, unlike every other upload, and that is the point: an
   * upload is 'wait' because somebody here has to look at it, and this one was
   * written by somebody here. Nobody verifies their own homework twice.
   */
  /* The colon is in this pattern for the application files — `app:<progId>:proof`.
     Without it the route could not be reached by the two slots this patch adds
     at all: the URL simply would not match, and the request would 404 on a
     route that was otherwise entirely ready for it. */
  route('POST', /^\/api\/staff\/student\/(\d+)\/document\/([a-z0-9_.:%-]+)\/file$/i,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
      const st = db.studentById(id);
      if (!st || st.role !== 'student') return json(res, 404, { error: 'No such student' });

      /* Lower-cased for a checklist slot, whose keys are all lower case and
         whose screens send them that way. NOT for an application file: the
         middle of that key is a programme id, and folding its case would file
         the screenshot against a programme that does not exist. */
      /* Percent-decoded first. The router matches on url.parse().pathname,
         which does not decode, so a client that escapes the colons sends
         `app%3A90001%3Aproof` — which reaches here only because the pattern
         above would not match it at all. Decoding anyway means a caller that
         escapes and one that does not both work, rather than one of them
         getting a 404 from a route that was ready for it. */
      let raw = String(m[2]);
      try { raw = decodeURIComponent(raw); } catch (e) { /* leave it as sent */ }
      const key = /^app:/i.test(raw) ? raw : raw.toLowerCase();
      /* Only the slots the screens actually draw. A typo in a URL must not
         create a document nothing will ever show.
         WIDER THAN IT WAS: this accepted the three things we write and nothing
         else, so a counsellor holding a marksheet a student had emailed them
         had no way to put it on the file. It now accepts every real slot, and
         the route above treats ours and theirs differently. */
      if (!DOCSLOTS.known(key)) {
        return json(res, 422, {
          error: 'There is no document slot called “' + key + '”.',
          slots: DOCSLOTS.ALL,
        });
      }
      /* An application file has to belong to an application. The key's shape
         is checked above; that only says it LOOKS like one. A programme id
         that is not on this student's list would file a decision letter
         against a course they never applied to, and it would sit in the
         database drawing nothing, on a screen that reads the shortlist. */
      const appOn = /^app:(.+):(proof|decision)$/.exec(key);
      if (appOn && !db.getShortlist(id).some(x => String(x.prog_id) === appOn[1])) {
        return json(res, 404, {
          error: 'That programme is not on this student\'s list, so there is no '
               + 'application to file it against.',
        });
      }

      const parsed = await oneFile(req, res);
      if (!parsed) return true;
      const slotBad = slotRefuses(key, parsed.file.filename);
      if (slotBad) { json(res, 415, { error: slotBad }); return true; }

      const dir = path.join(uploadDir, String(id));
      fs.mkdirSync(dir, { recursive: true });
      const ext = (path.extname(parsed.file.filename) || '').slice(0, 10)
        .replace(/[^.a-z0-9]/gi, '');
      /* The key goes into a FILENAME, and an application key carries colons.
         Windows refuses them outright and every shell quotes them; the stored
         name is ours to choose, so it is chosen to be dull. */
      const stored = key.replace(/[^a-z0-9_-]/gi, '-') + '-' + Date.now() + ext;
      fs.writeFileSync(path.join(dir, stored), parsed.file.data);

      /* TWO DIFFERENT ERRANDS THROUGH ONE ROUTE, and they are not the same.
       *
       * DELIVERING OUR OWN WORK — the SOP, the LORs, the visa cover letter.
       * A second draft replaces the first, on disk as well as in the table,
       * because a draft is not a page of a set. It lands verified, because we
       * wrote it. The student is told it is ready.
       *
       * PUTTING UP THE STUDENT'S OWN DOCUMENT, which is new. "Sometimes,
       * students share the docs on email or WhatsApp and ask us to use them.
       * If we can upload them in the portal, it will be a repository."
       *
       * That one is the student's marksheet arriving by another road. It joins
       * the set rather than replacing it, it is NOT automatically verified —
       * somebody still has to open it and say so, and a counsellor uploading a
       * file is not the same act as a counsellor checking one — and the
       * student is told it was added on their behalf rather than that we
       * finished something. */
      /* A THIRD ERRAND, and it is neither of the two above.
       *
       * "Option to upload the screenshot of the submitted application and the
       * decision PDF." Those are filed against ONE application, not against
       * the student, and the two questions this route asks about every other
       * file both have the wrong answer here.
       *
       * Does it replace? No — a submission can be two screenshots and a
       * decision can arrive as a letter and an attachment.
       *
       * Does it need verifying? No. "Verified" on this site means a counsellor
       * opened a student's document and confirmed it is readable, current and
       * matches their profile. Nobody verifies our own screenshot of our own
       * filing, and leaving it "In review" would put a permanent unfinished
       * item on a screen that lists what the student still has to do.
       *
       * And the message is different again. The student is not being told a
       * deliverable is ready or that we uploaded something for them to check —
       * they are being told what happened to an application. */
      const perApp = /^app:(.+):(proof|decision)$/.exec(key);
      /* A FOURTH CASE, and it is the counsellor's half of "Other documents".
       *
       * That slot is a catch-all either side can add to, so what arrives in it
       * from the office is a university letter, an accommodation contract, a
       * form somebody asked for — our own file, going the other way. It joins
       * the set like the student's own documents do (a welcome pack is not a
       * second draft of anything), but it is NOT waiting to be checked: a
       * counsellor does not verify a document they just sent. */
      const spare = !perApp && key === 'other';
      const ours = !perApp && Object.prototype.hasOwnProperty.call(SLOT_SAID, key);
      if (ours) {
        for (const prev of db.docsInKey(id, key)) {
          try { fs.unlinkSync(path.join(dir, prev.stored_name)); } catch (e) {}
        }
        db.removeDocument(id, key);
      }
      const added = db.addDocument(id, key, parsed.file.filename, stored, parsed.file.data.length,
        'staff');
      /* Patch 177 (item 4): THIS row only — the other files in the slot keep
         their own states. */
      if (added && (ours || perApp || spare)) db.setFileState(id, added.id, 'ok');
      /* Patch 330 (owner, 27 Nov: "give option to upload offer letter").
         The decision letter on an application that has an offer IS the offer
         letter the visa file starts with — so it is filed there too, verified
         (the office uploaded the university's own letter), and the visa
         checklist and the status panel move on without a second upload. */
      if (added && perApp && perApp[2] === 'decision') {
        try {
          const app = (db.getApplications(id) || []).find(a => String(a.prog_id) === perApp[1]);
          const hasOffer = db.docsInKey(id, 'visa-offer').some(d => String(d.status) === 'ok');
          if (app && APPS.hadOffer(app.outcome) && !hasOffer) {
            const copy = 'visa-offer-' + Date.now() + ext;
            fs.writeFileSync(path.join(dir, copy), parsed.file.data);
            const v = db.addDocument(id, 'visa-offer', parsed.file.filename, copy, parsed.file.data.length, 'staff');
            if (v) db.setFileState(id, v.id, 'ok');
          }
        } catch (e) { /* the application copy stands on its own */ }
      }
      /* Patch 172 (N17-02): REPLACE one file — `replaces=<fileId>` takes that
         file out of the slot (kept, logged) once the new one is in. */
      const replacesId = Number(parsed.fields.replaces || 0);
      if (replacesId && !ours && !perApp) {
        const old = db.docById(id, replacesId);
        if (old && String(old.doc_key) === key) removeStaffFile(s, id, key, old, 'replaced a document file');
      }
      db.log(s.name,
        perApp ? 'filed an application record'
          : ours ? 'delivered finished work' : 'uploaded a document for a student',
        st.name + ' \u00b7 ' + key + ' \u00b7 ' + parsed.file.filename);

      /* The student is told, in the one place they already watch. The agency
         is not — they have no conversation, and the file is simply on the
         student's Documents tab next time they open it. */
      /* Three files, three sentences. The one for an application file names
         the course rather than the Documents screen, because that is not where
         it went and sending somebody to look for it there is worse than saying
         nothing. */
      const onApp = perApp
        && db.getShortlist(id).find(x => String(x.prog_id) === perApp[1]);
      notice(id,
        spare
          ? 'I have added ' + parsed.file.filename + ' to Other documents on your '
            + 'Documents screen.'
          : perApp
          ? (perApp[2] === 'proof'
              ? 'Your application to ' + (onApp ? progSaid(onApp) : 'one of your universities')
                + ' has been submitted — the confirmation is on your Applications screen.'
              : 'The decision letter for ' + (onApp ? progSaid(onApp) : 'one of your applications')
                + ' is on your Applications screen.')
          : ours
          ? 'Your ' + SLOT_SAID[key] + ' is ready — it is on your Documents screen.'
          : 'I have put ' + parsed.file.filename + ' on your Documents screen for '
            + 'you. Check it is the right one — it still has to be verified.', '');
      /* Round 178: a notice, so their open screens hear "activity", not a message. */
      pingThread(id);

      /* Round 177 (item 11): THE STATE IT LANDED IN, not "ok" whatever
         happened. Our own work and an application file arrive verified; a
         student's document put up by the office is In review until somebody
         checks it. The file's own state (filecheck.stateOf) is what the
         screens show, so it is what the caller is told. */
      let landed = { state: ours || perApp || spare ? 'ok' : 'wait', said: '' };
      try {
        const inSlot = db.docsInKey(id, key) || [];
        const rec = inSlot.find(d => String(d.stored_name) === stored) || inSlot[inSlot.length - 1];
        const legacyOk = rec && !inSlot.some(d => String(d.verdict || '')) && String(rec.status) === 'ok';
        if (rec) landed = FILECHECK.stateOf(key, rec, legacyOk);
      } catch (e) { /* the default above */ }
      landed.said = landed.said || FILECHECK.STATE_SAID[landed.state] || '';
      return json(res, 200, { key, name: parsed.file.filename,
        status: landed.state, said: landed.said, verified: landed.state === 'ok' });
    }));

  /* A student's file, to the person looking after them. The student's own
     route builds the path from their session; this one builds it from the id
     in the URL, so it checks the assignment first — an id in a URL is a guess
     until somebody says otherwise. */
  /* One file out of a set, to the person looking after them. Same assignment
     check as the slot route below; ahead of it for the same reason. */
  route('GET', /^\/api\/staff\/student\/(\d+)\/document\/file\/(\d+)$/,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
      const rec = db.docById(id, Number(m[2]));
      if (!rec) return json(res, 404, { error: 'Not found' });
      const file = path.join(uploadDir, String(id), rec.stored_name);
      if (!fs.existsSync(file)) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': disposition(rec.filename),
        'Cache-Control': 'no-store',
      });
      return fs.createReadStream(file).pipe(res);
    }));

  /* ------------------------------------------------------------------
   * Patch 172 (N17-02): ONE FILE OF ONE DOCUMENT, for the counsellor.
   *
   * "Both rows link to the same address, which always downloads the newest
   * file: the older one cannot be opened at all. Accept on either row accepts
   * the whole document. If any older file in the slot is a type the server
   * refuses, Accept fails for the whole document."
   *
   * THE RULE, said once:
   *   - Every file has its own address: /document/<key>/file/<fileId>.
   *   - ACCEPT a file = the document is accepted, with THAT file as the
   *     verified copy (verdict 'ok'; the slot's status 'ok'). Only that file's
   *     type is checked — an older refused file does not block a valid newer
   *     one. Older files can be accepted the same way.
   *   - QUERY a file = verdict 'rescan'. If no other file in the document is
   *     an accepted copy, the document goes to "Waiting for a scan" and the
   *     student is told which file; if another file is the verified copy, the
   *     document stays accepted.
   *   - REMOVE a file = it leaves the slot (re-keyed `removed:<key>`, kept on
   *     disk and in the table, logged) — not a hard delete. REPLACE is an
   *     upload with `replaces=<fileId>`: the new file joins, the old one is
   *     removed the same way.
   *   - The student cannot remove a file with verdict 'ok' (STU-05).
   * ------------------------------------------------------------------ */
  const staffFileOf = (s, m) => {
    const id = Number(m[1]);
    if (!db.canSee(s, id)) return { err: [403, 'That student is not assigned to you'] };
    let key = String(m[2]);
    try { key = decodeURIComponent(key); } catch (e) { /* as sent */ }
    const rec = db.docById(id, Number(m[3]));
    if (!rec || String(rec.doc_key) !== key) return { err: [404, 'That file is not in this document'] };
    return { id, key, rec };
  };

  route('GET', /^\/api\/staff\/student\/(\d+)\/document\/([^/]+)\/file\/(\d+)$/,
    caseworkOnly(async (req, res, s, m) => {
      const f = staffFileOf(s, m);
      if (f.err) return json(res, f.err[0], { error: f.err[1] });
      const file = path.join(uploadDir, String(f.id), f.rec.stored_name);
      if (!fs.existsSync(file)) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': disposition(f.rec.filename),
        'Cache-Control': 'no-store',
      });
      return fs.createReadStream(file).pipe(res);
    }));

  /* The Documents list alone, for the open tab to poll (~20 s) without
     marking the conversation read the way opening the file does. */
  route('GET', /^\/api\/staff\/student\/(\d+)\/documents$/,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
      const rows = staffDocRows(id);
      return json(res, 200, { docs: rows,
        sig: rows.map(d => d.id + ':' + d.status + ':' + d.verdict).join(',') });
    }));

  route('POST', /^\/api\/staff\/student\/(\d+)\/document\/([^/]+)\/file\/(\d+)\/verdict$/,
    caseworkOnly(async (req, res, s, m) => {
      const f = staffFileOf(s, m);
      if (f.err) return json(res, f.err[0], { error: f.err[1] });
      const { id, key, rec } = f;
      if (DOCSLOTS.APP_FILE.test(key)) return json(res, 422, { error: 'Application files are not accepted or queried.' });
      const b = await readJson(req);
      const verdict = b.status === 'ok' ? 'ok' : b.status === 'rescan' ? 'rescan' : '';
      const files = db.docsInKey(id, key);
      const prevSlot = slotOf(files);
      if (verdict === 'ok') {
        /* THIS file only. Round 175: the extension, the slot, the size and
           the first bytes — a 31-byte .html, or a "PDF" that holds HTML, is
           refused here the way the upload route would refuse it today. */
        const ext = String(rec.filename || '').toLowerCase().split('.').pop();
        const why = FILECHECK.fails(key, rec, FILECHECK.headOf(uploadDir, id, rec));
        if (why) {
          if (String(rec.status || '') !== 'bad') db.setFileState(id, rec.id, 'bad');
          return json(res, 422, { error: '"' + String(rec.filename).slice(0, 60) + '" cannot be accepted here — '
            + (/^(doc|docx)$/.test(ext) && /Word file where/.test(why) ? 'this has to be a scan or photo (PDF, JPG, PNG or HEIC).'
              : /small|inside|text or HTML/.test(why) ? 'it is ' + why + '.' : 'Glovels takes ' + FILE_LIST + '.')
            + ' Remove it, or accept a valid file in this document.', why });
        }
        /* Patch 177 (item 4): THIS row becomes the verified copy; the file
           that was the verified copy before it reads 'replaced'. In a slot
           that holds a SET (English tests, Other documents) the other
           accepted files stay accepted — each is its own document. */
        db.setFileState(id, rec.id, 'ok');
        if (!SET_SLOTS.has(key)) {
          for (const x of files) {
            if (Number(x.id) !== Number(rec.id) && String(x.status) === 'ok') db.setFileState(id, x.id, 'replaced');
          }
        }
      } else {
        db.setFileState(id, rec.id, verdict === 'rescan' ? 'rescan' : 'wait');
      }
      const now0 = db.docsInKey(id, key);
      const slot = slotOf(now0);
      const st = db.studentById(id);
      db.log(s.name, verdict === 'ok' ? 'accepted a document file' : verdict === 'rescan' ? 'queried a document file' : 'put a document file back in review',
        (st ? st.name : '#' + id) + ' · ' + key + ' · ' + rec.filename);
      live.toStudent(id, 'documents', { key, status: slot });
      /* Into "Waiting for a scan": the student is told, naming the file. */
      /* Patch 177: told whenever a file is newly queried and the document
         has no verified copy (the slot may still read "in review" because
         another file is waiting — the student still owes a copy). */
      if (verdict === 'rescan' && String(rec.status || '') !== 'rescan' && slot !== 'ok' && prevSlot !== 'ok' && !DOCSLOTS.ours(key)) {
        const what = DOCSLOTS.nameOf(key);
        const why = str(b.note, 400);
        try {
          notice(id,
            'Your ' + what + ' needs another copy — "' + String(rec.filename).slice(0, 80) + '".'
            + (why ? ' ' + why : ' The one on file is not clear enough to send on.')
            + ' You can upload a new one on your Documents screen — the old one stays '
            + 'until the new one arrives.', s.name);
          pingThread(id);
        } catch (e) { /* the status is set either way */ }
        if (st && st.email) {
          mail.send(Object.assign({ to: st.email },
            EMAILS.documentRescan({ name: st.name, docName: what, note: why, siteUrl })))
            .catch(() => {});
        }
      }
      return json(res, 200, { ok: true, status: slot, verdict, fileId: rec.id, docs: staffDocRows(id) });
    }));

  route('DELETE', /^\/api\/staff\/student\/(\d+)\/document\/([^/]+)\/file\/(\d+)$/,
    caseworkOnly(async (req, res, s, m) => {
      const f = staffFileOf(s, m);
      if (f.err) return json(res, f.err[0], { error: f.err[1] });
      const { id, key, rec } = f;
      removeStaffFile(s, id, key, rec, 'removed a document file');
      return json(res, 200, { ok: true, removed: rec.id, docs: staffDocRows(id) });
    }));

  /* Out of the slot, kept, logged. If it was the only accepted copy and files
     remain, the document goes back to review. */
  function removeStaffFile(s, id, key, rec, what) {
    /* Patch 177 (item 4): the slot's status is derived from the files left
       in it — nothing to rewrite on them. */
    db.moveDocFileOut(id, rec.id, key);
    const st = db.studentById(id);
    db.log(s.name, what, (st ? st.name : '#' + id) + ' · ' + key + ' · ' + rec.filename
      + ' (file #' + rec.id + ', kept as removed)');
    try { live.toStudent(id, 'documents', { key }); } catch (e) { /* not fatal */ }
  }

  route('GET', /^\/api\/staff\/student\/(\d+)\/document\/(.+)\/file$/,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
      const rec = db.docByKey(id, decodeURIComponent(m[2]));
      if (!rec) return json(res, 404, { error: 'Not found' });
      const file = path.join(uploadDir, String(id), rec.stored_name);
      if (!fs.existsSync(file)) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': disposition(rec.filename),
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(file).pipe(res);
      return true;
    }));

  route('POST', /^\/api\/staff\/student\/(\d+)\/typing$/, caseworkOnly(async (req, res, s, m) => {
    const id = Number(m[1]);
    if (!db.canSee(s, id)) return json(res, 403, { error: 'Not yours' });
    live.toStudent(id, 'typing', { from: s.name });
    return json(res, 200, { ok: true });
  }));

  route('POST', '/api/typing', async (req, res, s) => {
    /* Staff only. This used to go through toThread, which writes to the
       student's own connections first — so the keystroke came straight back to
       the browser that sent it and the screen announced that the counsellor
       was typing. A hint about who is typing is the one event that must never
       reach the person it is about. */
    live.toThreadStaff(s.id, s.counsellor_id, 'typing', { studentId: s.id, from: s.name });
    return json(res, 200, { ok: true });
  });

  /* The counsellor confirming a document is real — the action the student's own
     "simulate" button was standing in for. */
  route('POST', /^\/api\/staff\/student\/(\d+)\/document\/([a-z0-9_-]+)$/i,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      if (!db.canSee(s, id)) return json(res, 403, { error: 'Not yours' });
      const b = await readJson(req);
      /* THREE ANSWERS, not two. "In the status of the document, keep the
         options as in review, upload a scanned copy or accepted."
         `rescan` is the one that was missing and the one that does work: a
         photograph of a certificate at an angle is not rejected and it is not
         accepted, and with only those two the counsellor had to pick one and
         say the rest in a message the student may not read. */
      const status = ['ok', 'wait', 'rescan', 'none'].includes(b.status)
        ? b.status : 'wait';
      /* Patch 177 (item 4): the slot's status before, derived. */
      const was = { status: db.docSlotStatus(id, String(m[2])) };
      /* Round 30 Sep (issue 12): a .docx was accepted as a passport and .txt
         files as marksheets — uploaded before the type rules existed. Nothing
         is accepted unless every file in the slot is a kind we take, and an
         identity document (passport, photo) has to be a scan or a photo. */
      if (status === 'ok') {
        const files = (db.getDocuments(id) || []).filter(d => String(d.doc_key) === String(m[2]));
        /* Round 175: the same judgement as the per-file Accept — extension,
           slot, size and first bytes (server/filecheck.js). Any file in the
           slot that fails refuses the whole document, and is marked. */
        let why0 = '';
        const bad = files.find(d => { why0 = FILECHECK.fails(m[2], d, FILECHECK.headOf(uploadDir, id, d)) || ''; return !!why0; });
        if (bad) {
          if (String(bad.status || '') !== 'bad') db.setFileState(id, bad.id, 'bad');
          const ext0 = String(bad.filename || '').toLowerCase().split('.').pop();
          return json(res, 422, { error: '"' + String(bad.filename).slice(0, 60) + '" cannot be accepted here — '
            + (/^(doc|docx)$/.test(ext0) && /Word file where/.test(why0) ? 'this has to be a scan or photo (PDF, JPG, PNG or HEIC).'
              : /small|inside|text or HTML/.test(why0) ? 'it is ' + why0 + '.' : 'Glovels takes ' + FILE_LIST + '.')
            + ' Ask the student for a scanned copy.', why: why0 });
        }
      }
      /* Patch 177 (item 4): the whole-document answer, written PER FILE.
         Accept: the newest valid file becomes the verified copy and the
         files accepted before it read 'replaced' (a SET slot — English
         tests, Other — keeps every valid file accepted). Anything else is
         written on every file that is not bad. */
      {
        const rows = db.docsInKey(id, m[2]).filter(f => !FILECHECK.fails(m[2], f));
        if (status === 'ok') {
          if (SET_SLOTS.has(String(m[2]))) {
            rows.forEach(f0 => db.setFileState(id, f0.id, 'ok'));
          } else {
            const newest = rows[rows.length - 1];
            rows.forEach(f0 => {
              if (newest && Number(f0.id) === Number(newest.id)) db.setFileState(id, f0.id, 'ok');
              else if (String(f0.status) === 'ok') db.setFileState(id, f0.id, 'replaced');
            });
          }
        } else {
          rows.forEach(f0 => db.setFileState(id, f0.id, status === 'rescan' ? 'rescan' : 'wait'));
        }
      }
      live.toStudent(id, 'documents', { key: m[2], status: db.docSlotStatus(id, String(m[2])) });
      /*
       * SENDING A DOCUMENT BACK IS SOMETHING THE STUDENT HAS TO BE TOLD.
       *
       * Until now it wrote a status and stopped. No message, no email, and the
       * dashboard's "what is missing" list is built from which documents are
       * PRESENT — so a rejected one counted as arrived and never appeared
       * there either. The single document being chased was the only one the
       * student had no way of learning about.
       *
       * Only on the way IN to rescan, so re-saving the same status does not
       * send it twice, and never for a document we wrote ourselves.
       */
      if (status === 'rescan' && String((was || {}).status) !== 'rescan'
          && !DOCSLOTS.ours(m[2])) {
        const st = db.studentById(id);
        const what = DOCSLOTS.nameOf(m[2]);
        const why = str(b.note, 400);
        try {
          notice(id,
            'Your ' + what + ' needs another copy.'
            + (why ? ' ' + why : ' The one on file is not clear enough to send on.')
            + ' You can upload a new one on your Documents screen — the old one stays '
            + 'until the new one arrives.', s.name);
          pingThread(id);
        } catch (e) { /* the status is set either way */ }
        if (st && st.email) {
          mail.send(Object.assign({ to: st.email },
            EMAILS.documentRescan({ name: st.name, docName: what, note: why, siteUrl })))
            .catch(() => {});
        }
      }
      return json(res, 200, { ok: true });
    }));

  /*
   * FIX (3 Nov e2e run): THE COUNSELLOR CORRECTS THE PROFILE.
   *
   * A counsellor could read a student's finder answers on the file and could
   * not change one — a CGPA typed as 7.8 instead of 8.7, a destination the
   * call settled, a test score that arrived by WhatsApp — only the student
   * (PUT /api/profile) and the agency (PUT /api/partner/…/profile) could.
   * The same merge, the same bounds, the same refusals as the student's own
   * save; the student is told in the thread which boxes changed, and the
   * machine's picks are re-run against the corrected profile.
   */
  route('PUT', /^\/api\/staff\/student\/(\d+)\/profile$/, caseworkOnly(async (req, res, s, m) => {
    const id = Number(m[1]);
    if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
    const st = db.studentById(id);
    if (!st || st.role !== 'student') return json(res, 404, { error: 'No such student' });
    if (!db.openFile(st)) return json(res, 409, { error: 'This file is closed. Reopen it to change their details.', closed: true });
    const b = await readJson(req);
    if (b.profile == null || typeof b.profile !== 'object' || Array.isArray(b.profile)) {
      return json(res, 422, { error: 'That is not a profile.' });
    }
    const sent = b.profile;
    if (Object.prototype.hasOwnProperty.call(sent, 'firstName') && !String(sent.firstName == null ? '' : sent.firstName).trim()) {
      return json(res, 422, { error: 'First name is required', fields: [{ field: 'firstName', why: 'First name is required' }] });
    }
    const before = db.getProfile(id) || {};
    const { merged: prof, wrong } = mergeProfile(id, sent);
    if (wrong.length) {
      return json(res, 422, { error: wrong[0].why, fields: wrong.map(w => ({ field: w.field, why: w.why })) });
    }
    db.putProfile(id, prof);
    /* Patch 284: a counsellor saving Germany for them counts the same. */
    try { germanyTip(db.studentById(id)); } catch (e) { /* the save stands */ }
    if (prof.fullName || prof.phone) {
      db.updateStudent(id, prof.fullName || st.name,
        anyPhone(prof.phone) || validPhone(prof.phone) ? storePhone(prof.phone) : st.phone);
    }
    const changed = Object.keys(sent).filter(k => String(before[k] == null ? '' : before[k]) !== String(prof[k] == null ? '' : prof[k]));
    if (changed.length) {
      db.log(s.name, 'edited a profile', st.name + ' — ' + changed.join(', '));
      try {
        notice(id, 'I have updated your profile (' + changed.slice(0, 6).join(', ') + (changed.length > 6 ? '…' : '') + '). Check it on your Profile screen and tell me if anything is wrong.', s.name);
        pingThread(id);
      } catch (e) { /* the save stands */ }
    }
    let matched = null;
    try { matched = deliverMatches(db.studentById(id)); } catch (e) { matched = null; }
    return json(res, 200, { ok: true, changed, profile: db.getProfile(id) || {}, matched });
  }));

  /* Assignment is the admin's decision and nobody else's — it is what unlocks a
     student's file for a counsellor. */
  route('PUT', /^\/api\/staff\/student\/(\d+)\/counsellor$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Only an admin can assign counsellors' });
    const b = await readJson(req);
    const id = Number(m[1]);
    const st = db.studentById(id);
    if (!st || st.role !== 'student') return json(res, 404, { error: 'No such student' });
    const cid = b.counsellorId === null || b.counsellorId === '' ? null : Number(b.counsellorId);
    let c = null;
    if (cid !== null) {
      c = db.studentById(cid);
      /* An administrator can be somebody's counsellor. In an office this size
         they usually are, for the hard files. */
      if (!c || !['counsellor', 'admin'].includes(c.role)) {
        return json(res, 400, { error: 'That person cannot be assigned students' });
      }
      if ((c.status || 'active') !== 'active') {
        return json(res, 400, { error: c.name + '\u2019s account is closed — pick somebody active.' });
      }
    }
    const before = st.counsellor_id ? Number(st.counsellor_id) : null;
    db.assignCounsellor(id, cid);
    const changed = before !== (cid === null ? null : Number(cid));
    /*
     * 8 Oct (F5): a change is an event, not a field edit.
     *
     * The student was handed to somebody else and nobody was told — not the
     * student, whose screen quietly showed a new name, and not the new
     * counsellor, who found the file by noticing their caseload had grown. So:
     * the student is told on their thread, the new counsellor is told on
     * their phone and by email, and the log says who did it.
     */
    if (changed) {
      const was = before ? db.studentById(before) : null;
      db.log(s.name, 'reassigned a counsellor',
        st.name + ' (' + st.email + '): ' + (was ? was.name : 'nobody') + ' \u2192 ' + (c ? c.name : 'nobody'));
      if (c) {
        try {
          notice(id,
            'Your counsellor is now ' + c.name + '. They have your whole file — nothing you have '
            + 'sent is lost, and this is where to reach them.', c.name);
          pingThread(id);
        } catch (e) { /* the assignment stands */ }
        if (Number(c.id) !== Number(s.id)) {
          if (push) {
            push.toStaff(c.id, {
              title: 'New student on your list',
              body: st.name + ' has been assigned to you by ' + s.name + '.',
              url: (siteUrl || '') + '/counsellor?student=' + id,
              tag: 'assigned-' + id,
            }).catch(() => {});
          }
          notify.notify({
            to: c.email, phone: c.phone,
            email: EMAILS.staffChase({
              toName: c.name, fromName: s.name, studentName: st.name, siteUrl,
              body: st.name + ' is now on your list' + (was ? ' (from ' + was.name + ')' : '')
                + '. Open the file and say hello — they have been told you are their counsellor.',
            }),
            whatsapp: { text: 'Glovels: ' + st.name + ' has been assigned to you by ' + s.name + '.' },
          }).catch(() => {});
        }
        /* The new owner has a welcome call to make. */
        try { TASKS.syncTasks(db, db.studentById(id)); } catch (e) { /* not fatal */ }
      } else if (was) {
        try {
          notice(id, 'Your file is being handed to a new counsellor — '
            + 'we will tell you who shortly.');
          pingThread(id);
        } catch (e) { /* the assignment stands */ }
      }
    }
    return json(res, 200, { ok: true, changed,
      counsellor: c ? { id: c.id, name: c.name } : null,
      was: before });
  }));

  /*
   * 8 Oct (F5): who a student can be given to. Active counsellors and
   * administrators only — a closed account resolves by id for old rows but is
   * not offered. With each one's open caseload, so the list can show load.
   */
  route('GET', '/api/staff/counsellors', caseworkOnly(async (req, res) => {
    const students = db.allStudents();
    const rows = db.activeCaseworkers().map(c => ({
      id: c.id, name: c.name, email: c.email, role: c.role,
      /* Patch 177 (item 12): OPEN files only (store.openFile). */
      caseload: students.filter(st => Number(st.counsellor_id) === Number(c.id) && db.openFile(st)).length,
    }));
    return json(res, 200, { counsellors: rows });
  }));

  /* ------------------------------------------------------ push notifications
   *
   * A counsellor's phone, buzzing when a student writes. The screen already
   * streams while it is open; this is for when it is not — which on a phone is
   * almost always.
   *
   * Staff only, and each subscription is stored against the person who was
   * signed in when the browser made it. There is deliberately no way to
   * subscribe on somebody else's behalf: a notification carrying a student's
   * words is not something one account may arrange to send to another.
   */
  /*
   * Notifications, for anybody signed in.
   *
   * These four were staff-only, which made sense while the only app was the
   * counsellors'. It stopped making sense the moment a student could install
   * one: an app that cannot tell you your counsellor has replied is a bookmark
   * with a nicer icon, and "we replied three days ago" is the complaint this
   * removes. Nothing in the machinery below was ever staff-specific — the
   * subscription is keyed on an account id, and the column is called staff_id
   * only because counsellors got here first.
   *
   * Still signed-in only, and still one person's own devices: none of these
   * takes an id, they all work on the session.
   */
  route('GET', '/api/push/key', async (req, res) =>
    json(res, 200, { key: push ? push.publicKey : null }));

  route('POST', '/api/push/subscribe', async (req, res, s) => {
    if (!push) return json(res, 503, { error: 'Notifications are not configured' });
    const b = await readJson(req);
    const sub = b && b.subscription;
    if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
      return json(res, 400, { error: 'That is not a push subscription' });
    }
    /*
     * A device belongs to one account at a time.
     *
     * The endpoint is the primary key and saving is an INSERT OR REPLACE, so
     * registering an endpoint that is already somebody else's MOVES it — and
     * their counsellor's messages start arriving on the new owner's phone.
     * While these routes were staff-only that was a hole nobody could reach.
     * Opening them to students opened it, so it is closed here.
     *
     * A browser makes one subscription per profile, not per account, so the
     * case this refuses is a genuinely shared browser — and the answer there is
     * for the first person to turn notifications off, which deletes the row,
     * rather than for the second to take them over without either of them
     * knowing.
     */
    const owner = db.pushSubscriptionOwner(sub.endpoint);
    if (owner && owner !== s.id) {
      return json(res, 409, {
        error: 'This browser is already receiving notifications for another '
             + 'Glovels account. Turn them off there first.',
      });
    }

    db.savePushSubscription(s.id, sub, req.headers['user-agent'] || '');
    /* The activity log is the office's. A student turning notifications on
       their own phone is not office business, and a line per student per
       device would bury the entries somebody actually reads. */
    if (s.role && s.role !== 'student') {
      db.log(s.name, 'notifications on', 'a device was registered');
    }
    return json(res, 200, { ok: true, devices: db.countPushSubscriptions(s.id) });
  });

  route('POST', '/api/push/unsubscribe', async (req, res, s) => {
    const b = await readJson(req);
    if (b && b.endpoint) db.deletePushSubscription(String(b.endpoint));
    return json(res, 200, { ok: true, devices: db.countPushSubscriptions(s.id) });
  });

  /* Prove it reaches the phone in the person's hand, from the person's own
     hand. "Did you get that?" is the only test that matters here, and without
     it the first real notification is also the first test. */
  route('POST', '/api/push/test', async (req, res, s) => {
    if (!push) return json(res, 503, { error: 'Notifications are not configured' });
    const home = s.role === 'admin' ? '/admin'
      : s.role === 'counsellor' || s.role === 'editor' ? '/counsellor'
      : s.role === 'partner' ? '/partner'
      : '/messages';
    const out = await push.toPerson(s.id, {
      title: 'Glovels',
      body: 'Notifications are working on this device.',
      url: (siteUrl || '') + home,
    });
    return json(res, 200, out);
  });

  /* --------------------------------------------------------------- the money
   *
   * Four numbers: agreed, received, still coming, and gone. Plus who to ring,
   * because a total nobody can act on is a total nobody looks at twice.
   *
   * Admins only. A counsellor seeing the whole book is a different decision
   * from a counsellor seeing their own students, and this is the whole book.
   */
  route('GET', '/api/staff/money', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (superOnly(s, res)) return;
    const sum = MONEY.summarise(db.allStudents(), db.allOrders(), Date.now(), db.paymentsByOrder());
    return json(res, 200, Object.assign({ gstRate: MONEY.GST_RATE }, sum));
  }));

  /*
   * A mail failure, turned into the next thing to do about it.
   *
   * "The mail server refused it" is true and useless. These four cases cover
   * essentially every way this goes wrong, and each has a different fix — the
   * first two look identical from the outside and are opposites.
   */
  function MAILFIX(why) {
    const t = String(why || '');
    const said = 'It did not go: ' + (t || 'no reason given') + '. ';

    /* A provider answering over HTTPS has already told us why in its own
       words; the only thing worth adding is which half is wrong. */
    if (/^(Brevo|Resend) said/i.test(t)) {
      /* Read this one BEFORE the key, because it arrives as a 401 and looks
         exactly like a wrong key while being nothing of the sort. Brevo only
         accepts API calls from IP addresses the account has approved, and a
         site on a hosting platform calls from one it has never seen. Sending
         somebody to re-copy a key that was right all along is the worst kind of
         wrong answer: it is confident, specific, and it wastes an afternoon. */
      if (/unrecognis|unrecogniz|ip address|authorised_ip|authorized_ip|allowlist|whitelist/i.test(t)) {
        return said + 'The key is fine \u2014 the provider is refusing the IP address '
          + 'this site calls from. Open the link in that message and add it, or '
          + 'switch the IP restriction off. Worth knowing: a hosting platform '
          + 'gives a service several outbound addresses and rotates between '
          + 'them, so an allowlist means adding all of them and revisiting it '
          + 'whenever they change \u2014 which is how mail breaks on a day nobody is '
          + 'looking.';
      }
      if (/\b401\b|\b403\b|unauthor|api.?key/i.test(t)) {
        return said + 'That is the API key being rejected. Copy it again from the '
          + 'provider \u2014 it is the key, not your account password, and it is '
          + 'shown once when you create it.';
      }
      if (/\b422\b|\b400\b|sender|domain|verif/i.test(t)) {
        return said + 'The provider will not send FROM that address until it is '
          + 'verified. Verify the sender (or the whole domain) in their dashboard, '
          + 'then try again \u2014 nothing here needs changing.';
      }
      return said + 'That wording is the provider\u2019s own.';
    }

    if (/stopped answering at connecting|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/i.test(t)) {
      return said + 'Nothing came back at all \u2014 the connection never left this '
        + 'machine. That is almost always the host blocking outbound mail: '
        + 'Render\u2019s free plan blocks ports 25, 465 and 587, so on that plan NO '
        + 'mail server setting can work, whoever the provider is. Two ways out: '
        + 'upgrade to a paid Render instance, or switch this to a provider over '
        + 'HTTPS above \u2014 pick Brevo or Resend, paste their API key, and it goes '
        + 'out on port 443, which is never blocked.';
    }
    if (/ECONNREFUSED|closed the connection at connecting|closed the connection at the greeting/i.test(t)) {
      return said + 'The connection was refused, which is the host turning this '
        + 'machine away rather than a wrong password. Check the server name is '
        + 'the SENDING one (one.com uses mailout.one.com, not mail.one.com, '
        + 'which is for reading mail). If it is right, one.com only accepts SMTP '
        + 'from sites hosted with them \u2014 use a provider over HTTPS above.';
    }
    if (/ENOTFOUND|getaddrinfo/i.test(t)) {
      return said + 'That hostname does not exist. Check SMTP_HOST for a typo.';
    }
    if (/\b535\b|\b534\b|\b530\b|authentication|auth failed|username and password/i.test(t)) {
      return said + 'That is the username or the password being rejected \u2014 the '
        + 'server is reachable. SMTP_USER is usually the full mailbox address, '
        + 'and the password is the mailbox\u2019s own, not the control-panel login.';
    }
    if (/\b550\b|\b553\b|relay|not permitted|sender/i.test(t)) {
      return said + 'The server will not send FROM that address. MAIL_FROM must be '
        + 'a real mailbox on the domain, and usually the same account as SMTP_USER.';
    }
    if (/at the password|at the username|at AUTH/i.test(t)) {
      return said + 'It closed the door at the sign-in step, which points at the '
        + 'username or password rather than the host.';
    }
    return said + 'The wording above comes straight from the mail server.';
  }

  /* ------------------------------------------------------------------ mail
   *
   * "Is the email connected? SMTP I connected."
   *
   * There was no way to answer that from inside the site. The only place the
   * mailer ever said what it was doing was one line in the server's start-up
   * log, so the question had to go to whoever has access to the host — and
   * until it was asked, every undelivered password reset and order receipt
   * looked exactly like a delivered one. Mail is never allowed to fail a
   * request, which is right, and which is why it has to be VISIBLE instead.
   */
  /*
   * The copy that leaves the building. Everything on the data disk as one
   * .tar — an administrator downloads it, and keeps it somewhere that is not
   * this host. Admins only, and logged: the file is every student's record.
   */
  route('GET', '/api/staff/backup.tar', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (superOnly(s, res)) return;
    if (!backup) return json(res, 503, { error: 'Backups are not set up on this server.' });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    db.log(s.name || s.email, 'Backup downloaded', stamp);
    try {
      await backup.tarTo(res, stamp);
    } catch (e) {
      if (!res.headersSent) return json(res, 500, { error: 'The backup could not be written: ' + (e && e.message) });
      res.destroy();
    }
  }));

  /*
   * How the site is found — the last N days, counted by the server
   * (server/traffic.js): visitors, where they came from, which assistants
   * and engines sent them, which crawlers have read which pages, and the
   * enquiries and orders over the same days. Admins only; it is the
   * business's numbers.
   */
  route('GET', '/api/staff/traffic', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (!traffic) return json(res, 503, { error: 'Traffic counting is not set up on this server.' });
    const q = new URL(req.url, 'http://x').searchParams;
    return json(res, 200, Object.assign({ ok: true }, await traffic.summary(q.get('days') || 30)));
  }));

  /*
   * ============================================== Patch 204: marketing ===
   *
   * Marketing is a PERMISSION, not a role: a counsellor can have it on top of
   * their students; a marketing-only person is a website account (no student
   * records, ever) with it ticked. Administrators have it always. What it
   * opens is counts — channels, countries, campaigns, pages, searches,
   * spend — never a named student.
   */
  const canMarket = s => !!s && (s.role === 'admin' || db.permsOf(s).includes('marketing'));
  const marketingOnly = handler => staffOnly(async (req, res, s, m) => {
    if (!canMarket(s)) return json(res, 403, { error: 'You do not have the marketing dashboard. An administrator can give it to you on the Organisation screen.' });
    return handler(req, res, s, m);
  });
  const MKT = require('./marketing.js');

  /* One click or "stayed and read" from a public page. Answered with 204
     whatever happens — a beacon has nobody to read an error. */
  route('POST', '/api/t', async (req, res) => {
    const done = () => { res.writeHead(204, { 'Cache-Control': 'no-store' }); res.end(); return true; };
    if (!marketing || !traffic) return done();
    const ua = String(req.headers['user-agent'] || '');
    if (traffic.botOf && traffic.botOf(ua)) return done();
    if (/GlovelsQA|glovels-test/i.test(ua)) return done();
    const who = me(req);
    if (who && who.role !== 'student') return done();
    const b = await readJson(req, 4096);
    /* Patch 275: "this browser ran the page for two seconds" — a person. */
    if (b && b.n === 'seen') { try { traffic.confirm && traffic.confirm(req, String(b.p || '').slice(0, 200)); } catch (e) {} return done(); }
    let country = '';
    try { country = GEO.forRequest(req, clientIp(req)).country || ''; } catch (e) { country = ''; }
    const TR = require('./traffic.js');
    try { marketing.event(req, b, marketing.visitorOf(req), country, TR.deviceOf(ua)); } catch (e) {}
    return done();
  }, { open: true });

  route('GET', '/api/marketing/report', marketingOnly(async (req, res) => {
    if (!marketing) return json(res, 503, { error: 'Marketing is not set up on this server.' });
    const q = new URL(req.url, 'http://x').searchParams;
    const r = await marketing.report(q.get('days') || 30, { country: q.get('country') || '', channel: q.get('channel') || '' });
    let ai = null;
    try { const t = traffic && await traffic.summary(r.days); ai = t ? { visits: t.ai, crawls: t.bots.filter(b => b.group === 'ai'), pages: t.aiPages } : null; } catch (e) { ai = null; }
    return json(res, 200, Object.assign({ ok: true, ai, spendChannels: MKT.SPEND_CHANNELS,
      connectors: CONN.status() }, r));
  }));

  /* The product team's "missing programmes" list: marketing or catalogue. */
  const gapsOnly = handler => staffOnly(async (req, res, s, m) => {
    if (!canMarket(s) && !can(s, 'catalogue')) return json(res, 403, { error: 'This list is for marketing and the catalogue team.' });
    return handler(req, res, s, m);
  });
  route('GET', '/api/product/gaps', gapsOnly(async (req, res) => {
    if (!marketing) return json(res, 503, { error: 'Not set up on this server.' });
    const q = new URL(req.url, 'http://x').searchParams;
    return json(res, 200, Object.assign({ ok: true }, marketing.gaps(q.get('days') || 90)));
  }));
  route('PUT', '/api/product/gaps', gapsOnly(async (req, res, s) => {
    const b = await readJson(req);
    if (!b.key) return json(res, 422, { error: 'Which search?' });
    if (!marketing.setGap(b.key, String(b.status || ''), b.note, s.name)) return json(res, 422, { error: 'Pick one of: new, adding data, seeking a partnership, added, won\'t add.' });
    return json(res, 200, { ok: true });
  }));

  /* The outside channels (server/connectors.js). */
  const CONN = require('./connectors.js').open({ db, log: console });
  const connectorStatus = () => CONN.status();
  route('GET', '/api/marketing/seo', marketingOnly(async (req, res) => {
    const q = new URL(req.url, 'http://x').searchParams;
    return json(res, 200, await CONN.seo(q.get('days') || 28, q.get('refresh') === '1'));
  }));
  route('GET', '/api/marketing/meta', marketingOnly(async (req, res) => {
    const q = new URL(req.url, 'http://x').searchParams;
    return json(res, 200, await CONN.meta(q.get('days') || 30, q.get('refresh') === '1'));
  }));

  /* ============================================ Patch 206: booked calls */
  const BOOKING = require('./booking.js');
  const callToCounsellor = (bk, c) => {
    const S = BOOKING.settingsOf(db.content('booking'));
    mail.send(Object.assign({ to: c.email }, EMAILS.callAssigned({ counsellor: String(c.name || '').split(' ')[0], student: bk.name,
      phone: bk.phone, email: bk.email, destination: bk.destination, when: BOOKING.say(bk.at, bk.tz || 'Asia/Kolkata'),
      whenOffice: BOOKING.say(bk.at, S.tz), link: (siteUrl || '') + '/ops#calls' }))).catch(() => {});
  };
  route('GET', '/api/booking/slots', async (req, res) => {
    const r = BOOKING.slots(db.content('booking'), Date.now(), at => db.bookingsHeld(at));
    return json(res, 200, Object.assign({ ok: true }, r), { 'Cache-Control': 'no-store' });
  }, { open: true });

  const callShape = (b, people, S) => {
    const o = b.owner_id ? people.get(Number(b.owner_id)) : null;
    return { id: b.id, at: b.at, minutes: b.minutes, name: b.name, email: b.email, phone: b.phone, destination: b.destination,
      tz: b.tz, enquiryId: b.enquiry_id, ownerId: b.owner_id || null, owner: o ? o.name : '', status: b.status, mode: b.mode,
      link: b.link, sentAt: b.sent_at, note: b.note,
      whenOffice: BOOKING.say(b.at, S.tz), whenTheirs: BOOKING.say(b.at, b.tz || 'Asia/Kolkata'), whenIndia: BOOKING.say(b.at, 'Asia/Kolkata') };
  };
  route('GET', '/api/staff/calls', caseworkOnly(async (req, res, s) => {
    const q = new URL(req.url, 'http://x').searchParams;
    const when = q.get('when') || 'upcoming';
    const S = BOOKING.settingsOf(db.content('booking'));
    const cut = new Date(Date.now() - 2 * 3600000).toISOString();
    const people = new Map(db.activeCaseworkers().concat(db.staffByRole('admin')).map(p => [Number(p.id), p]));
    const boss = s.role === 'admin' || Number(s.manager) === 1;
    /* Patch 215 (QA): a country admin (a manager with a scope) sees the calls
       for their own destinations and their own calls — not every caller's
       phone and email in every country. */
    const sc = s.role === 'admin' ? null : (db.scopeOf(s) || []).map(c => String(c).toUpperCase());
    const inScope = b => {
      if (!sc || !sc.length) return true;
      const d = String(b.destination || '').trim();
      const code = d.length === 2 ? d.toUpperCase() : ((ISO_COUNTRIES.byName(d) || {}).code || '');
      return !!code && sc.includes(code);
    };
    let rows = db.allBookings().filter(b => Number(b.owner_id) === Number(s.id) || (boss && inScope(b)));
    /* Patch 215 (QA): a call marked done, no-show or cancelled is past,
       whatever its time — it no longer sits under Upcoming. */
    const closed = b => ['done', 'noshow', 'cancelled'].includes(String(b.status));
    rows = when === 'past' ? rows.filter(b => b.at < cut || closed(b)).reverse() : when === 'all' ? rows : rows.filter(b => b.at >= cut && !closed(b));
    return json(res, 200, { ok: true, admin: s.role === 'admin', officeTz: S.tz, calls: rows.slice(0, 300).map(b => callShape(b, people, S)),
      counsellors: s.role === 'admin' ? db.activeCaseworkers().map(c => ({ id: c.id, name: c.name })) : [],
      unassigned: db.allBookings().filter(b => b.status === 'booked' && !b.owner_id && b.at >= cut).length });
  }));
  route('PUT', /^\/api\/staff\/calls\/(\d+)$/, caseworkOnly(async (req, res, s, m) => {
    const bk = db.bookingById(Number(m[1]));
    if (!bk) return json(res, 404, { error: 'No such call' });
    const boss = s.role === 'admin';
    if (!boss && Number(bk.owner_id) !== Number(s.id)) return json(res, 403, { error: 'That call is not yours. An administrator can give it to you.' });
    const b = await readJson(req);
    const f = {};
    if (b.ownerId !== undefined) {
      if (!boss) return json(res, 403, { error: 'Only an administrator can assign a call.' });
      const c = b.ownerId ? db.studentById(Number(b.ownerId)) : null;
      if (b.ownerId && (!c || !['counsellor', 'admin'].includes(c.role))) return json(res, 422, { error: 'Pick a counsellor.' });
      f.owner_id = c ? c.id : null;
    }
    if (b.status !== undefined) {
      if (!['booked', 'done', 'noshow', 'cancelled'].includes(b.status)) return json(res, 422, { error: 'Status is booked, done, no-show or cancelled.' });
      f.status = b.status;
    }
    if (b.mode !== undefined) {
      if (!['', 'video', 'phone'].includes(b.mode)) return json(res, 422, { error: 'A video link or a phone call.' });
      f.mode = b.mode;
    }
    if (b.link !== undefined) {
      const l = String(b.link || '').trim();
      if (l && !/^https:\/\/[^\s<>"']{4,300}$/.test(l)) return json(res, 422, { error: 'Paste the whole meeting link, starting with https://' });
      f.link = l;
    }
    if (b.note !== undefined) f.note = String(b.note || '').slice(0, 500);
    const mode = f.mode !== undefined ? f.mode : bk.mode;
    const link = f.link !== undefined ? f.link : bk.link;
    if (b.send) {
      if (mode === 'video' && !link) return json(res, 422, { error: 'Paste the meeting link first.' });
      if (!mode) return json(res, 422, { error: 'Say whether it is a video link or a phone call.' });
    }
    let n = db.updateBooking(bk.id, f);
    if (f.owner_id && Number(f.owner_id) !== Number(bk.owner_id)) {
      if (bk.enquiry_id) db.setEnquiryNext(bk.enquiry_id, bk.at, f.owner_id);
      const c = db.studentById(f.owner_id); if (c) callToCounsellor(n, c);
      db.log(s.name, 'call assigned', bk.name + ' → ' + (c ? c.name : ''));
    }
    if (f.status && bk.enquiry_id && f.status !== 'booked') db.setEnquiryNext(bk.enquiry_id, '', null);
    if (b.send) {
      const owner = n.owner_id ? db.studentById(n.owner_id) : s;
      mail.send(Object.assign({ to: n.email, replyTo: owner && owner.email }, EMAILS.callLink({ name: n.name,
        when: BOOKING.say(n.at, n.tz || 'Asia/Kolkata'), link: n.link, mode: n.mode, counsellor: owner ? String(owner.name || '').split(' ')[0] : 'Your counsellor' }))).catch(() => {});
      n = db.updateBooking(n.id, { sent_at: new Date().toISOString() });
      if (n.enquiry_id) try { db.addLeadNote(n.enquiry_id, s.name, 'email', (n.mode === 'video' ? 'Sent the call link: ' + n.link : 'Told them we will ring') + ' for ' + BOOKING.say(n.at, 'Asia/Kolkata') + ' IST'); } catch (e) {}
    }
    const S = BOOKING.settingsOf(db.content('booking'));
    const people = new Map(db.activeCaseworkers().concat(db.staffByRole('admin')).map(p => [Number(p.id), p]));
    return json(res, 200, { ok: true, call: callShape(n, people, S) });
  }));
  route('GET', '/api/staff/booking-settings', caseworkOnly(async (req, res) =>
    json(res, 200, { ok: true, settings: BOOKING.settingsOf(db.content('booking')) })));
  route('PUT', '/api/staff/booking-settings', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const b = await readJson(req);
    const clean = BOOKING.settingsOf(Object.assign({}, db.content('booking') || {}, b));
    db.setContent('booking', clean, s.name);
    db.log(s.name, 'call slots changed', clean.times.join(', ') + ' ' + clean.tz);
    return json(res, 200, { ok: true, settings: clean });
  }));

  /* Patch 208: who searched what, signed in; who is blocked. Admins only —
     these carry names, which the marketing board never does. */
  route('GET', '/api/staff/search-activity', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const q = new URL(req.url, 'http://x').searchParams;
    return json(res, 200, { ok: true, accounts: marketing ? marketing.activity(q.get('days') || 7) : [],
      guard: guard ? guard.status() : { enabled: false, blocked: [] } });
  }));
  route('POST', '/api/staff/search-activity/unblock', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const b = await readJson(req);
    const n = guard ? guard.unblock(String(b.key || '')) : 0;
    db.log(s.name, 'unblocked searching', String(b.key || ''));
    return json(res, 200, { ok: true, unblocked: n });
  }));

  route('GET', '/api/marketing/spend', marketingOnly(async (req, res) =>
    json(res, 200, { rows: db.adSpend(), channels: MKT.SPEND_CHANNELS })));

  route('POST', '/api/marketing/spend', marketingOnly(async (req, res, s) => {
    const b = await readJson(req);
    const month = String(b.month || '').trim();
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) return json(res, 422, { error: 'Pick the month the money was spent in.' });
    const channel = String(b.channel || '').trim().slice(0, 60);
    if (!channel) return json(res, 422, { error: 'Say which channel the money went to.' });
    const amount = Number(String(b.amount == null ? '' : b.amount).replace(/[, ]/g, ''));
    if (!(amount > 0) || amount > 1e9) return json(res, 422, { error: 'Type the amount spent, more than zero.' });
    const currency = String(b.currency || 'INR').toUpperCase();
    if (!['INR', 'EUR', 'USD', 'GBP', 'AED'].includes(currency)) return json(res, 422, { error: 'Use rupees, euros, dollars, pounds or dirhams.' });
    const country = String(b.country || '').trim().toUpperCase();
    if (country && !(/^[A-Z]{2}$/.test(country) && ISO_COUNTRIES.byCode(country))) return json(res, 422, { error: 'That is not a country we know.' });
    const row = db.addSpend({ month, channel, campaign: String(b.campaign || '').trim().slice(0, 80), country,
      amountMinor: Math.round(amount * 100), currency, note: String(b.note || '').trim().slice(0, 200), by: s.name });
    try { db.log(s.email, 'marketing.spend', 'Added ' + currency + ' ' + amount + ' for ' + channel + ' (' + month + ')'); } catch (e) {}
    return json(res, 201, { row });
  }));

  route('DELETE', /^\/api\/marketing\/spend\/(\d+)$/, marketingOnly(async (req, res, s, m) => {
    db.deleteSpend(Number(m[1]));
    return json(res, 200, { ok: true });
  }));

  /* The Google Analytics measurement ID (G-XXXXXXX), typed on the same
     screen. The tag goes onto the public pages within a minute of saving;
     an empty box takes it off again. */
  /* Patch 267: every tag the marketing team uses, on one screen. The
     Conversions API token is written, never read back whole. */
  route('GET', '/api/staff/analytics', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const S = MTAGS.settingsOf(db);
    return json(res, 200, Object.assign({ ok: true }, MTAGS.shown(S), { indexnowKey: MTAGS.indexnowKey(db), sent: MTAGS.log() }));
  }));
  route('PUT', '/api/staff/analytics', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const b = await readJson(req);
    const was = db.content('analytics') || {};
    /* A blank token box keeps the token that is there; "remove" clears it. */
    if (b.capiToken === undefined || String(b.capiToken).trim() === '' || /^•+/.test(String(b.capiToken))) b.capiToken = was.capiToken || '';
    if (String(b.capiToken).trim().toLowerCase() === 'remove') b.capiToken = '';
    const v = MTAGS.validate(b);
    if (!v.ok) return json(res, 422, { error: v.error, fields: [{ field: v.field, why: 'format' }] });
    const next = Object.assign({}, was, v.values, { updatedAt: new Date().toISOString(), by: s.name || s.email });
    db.setContent('analytics', next, s.name || s.email);
    const on = ['gaId', 'gtmId', 'adsId', 'pixelId', 'clarityId'].filter(k => v.values[k]).map(k => k.replace('Id', ''));
    db.log(s.name || s.email, 'marketing tags saved', (on.length ? on.join(', ') : 'none') + (v.values.capiToken ? ' + Conversions API' : '') + ' · consent ' + v.values.consent);
    return json(res, 200, Object.assign({ ok: true }, MTAGS.shown(MTAGS.settingsOf(db))));
  }));

  /* The copies on the disk, and a button to take one now. */
  route('GET', '/api/staff/backups', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (superOnly(s, res)) return;
    return json(res, 200, { ok: true, copies: backup ? backup.list() : [], dir: backup ? backup.dir : '' });
  }));
  route('POST', '/api/staff/backups', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (superOnly(s, res)) return;
    if (!backup) return json(res, 503, { error: 'Backups are not set up on this server.' });
    const file = await backup.nightly();
    db.log(s.name || s.email, 'Backup taken', path.basename(file));
    return json(res, 200, { ok: true, file: path.basename(file), copies: backup.list() });
  }));

  /*
   * Patch 276: what the uploads take on the disk, and the old photos made
   * smaller. Owner, 6 Nov: "compress all files which are uploaded by students
   * and make sure they are not taking too much space". New photos are made
   * smaller in the browser before they are sent (assets/shrink.js); the ones
   * already here are redrawn by the administrator's own browser, one at a
   * time, and come back through this route. The server keeps the smaller
   * copy only when it is a real JPEG and at least a fifth smaller; the old
   * file is then deleted. PDFs and Word files are never touched.
   */
  const PHOTO_EXT = /\.(jpe?g|png|webp)$/i;
  const SHRINK_MIN = 600 * 1024;
  /* A JPEG's width and height from its header (the SOF marker), or null. */
  function jpegSide(file) {
    let fd, buf = Buffer.alloc(65536), n = 0;
    try { fd = fs.openSync(file, 'r'); n = fs.readSync(fd, buf, 0, buf.length, 0); } catch (e) { return null; } finally { try { fs.closeSync(fd); } catch (e) {} }
    if (n < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
    let i = 2;
    while (i + 9 < n) {
      if (buf[i] !== 0xff) { i++; continue; }
      const mk = buf[i + 1];
      if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return Math.max(buf.readUInt16BE(i + 5), buf.readUInt16BE(i + 7));
      if (mk === 0xd8 || mk === 0x01 || (mk >= 0xd0 && mk <= 0xd7)) { i += 2; continue; }
      i += 2 + buf.readUInt16BE(i + 2);
    }
    return null;
  }
  function storageReport() {
    let all = [];
    try { all = db.docFilesAll ? db.docFilesAll() : []; } catch (e) { all = []; }
    const t = { files: 0, bytes: 0, photos: 0, photoBytes: 0, pdfs: 0, pdfBytes: 0, other: 0, otherBytes: 0 };
    const big = [];
    all.forEach(r => {
      const n = Number(r.bytes || 0);
      t.files++; t.bytes += n;
      if (PHOTO_EXT.test(r.stored_name)) {
        t.photos++; t.photoBytes += n;
        /* A JPEG already at most 2400 px has been made as small as it goes. */
        const done = /\.jpe?g$/i.test(r.stored_name) && (() => { const side = jpegSide(path.join(uploadDir, String(r.student_id), r.stored_name)); return side && side <= 2400; })();
        if (n >= SHRINK_MIN && !done && !/^removed:/.test(String(r.doc_key))) big.push({ student: r.student_id, id: r.id, bytes: n, name: r.filename });
      } else if (/\.pdf$/i.test(r.stored_name)) { t.pdfs++; t.pdfBytes += n; } else { t.other++; t.otherBytes += n; }
    });
    big.sort((a, b) => b.bytes - a.bytes);
    let disk = { freeBytes: -1, totalBytes: -1 };
    try { const st = fs.statfsSync(uploadDir); disk = { freeBytes: st.bavail * st.bsize, totalBytes: st.blocks * st.bsize }; } catch (e) {}
    return Object.assign(t, { disk, big: big.slice(0, 2000), bigCount: big.length, bigBytes: big.reduce((a, b) => a + b.bytes, 0) });
  }
  route('GET', '/api/staff/storage', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    return json(res, 200, Object.assign({ ok: true }, storageReport()));
  }));
  route('GET', /^\/api\/staff\/storage\/photo\/(\d+)\/(\d+)$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const rec = db.docById(Number(m[1]), Number(m[2]));
    if (!rec || !PHOTO_EXT.test(rec.stored_name)) return json(res, 404, { error: 'Not found' });
    const file = path.join(uploadDir, String(rec.student_id), rec.stored_name);
    if (!fs.existsSync(file)) return json(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'Content-Type': /\.png$/i.test(rec.stored_name) ? 'image/png' : /\.webp$/i.test(rec.stored_name) ? 'image/webp' : 'image/jpeg', 'Cache-Control': 'no-store' });
    return fs.createReadStream(file).pipe(res);
  }));
  route('POST', /^\/api\/staff\/storage\/photo\/(\d+)\/(\d+)$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const sid = Number(m[1]);
    const rec = db.docById(sid, Number(m[2]));
    if (!rec || !PHOTO_EXT.test(rec.stored_name)) return json(res, 404, { error: 'Not found' });
    const parsed = await oneFile(req, res);
    if (!parsed) return true;
    const buf = parsed.file.data;
    const dir = path.join(uploadDir, String(sid));
    const oldFile = path.join(dir, rec.stored_name);
    let oldBytes = 0;
    try { oldBytes = fs.statSync(oldFile).size; } catch (e) { return json(res, 404, { error: 'The file is not on the disk' }); }
    const isJpeg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    if (!isJpeg || buf.length < 2048) return json(res, 422, { error: 'Not a JPEG' });
    if (buf.length >= oldBytes * 0.8) return json(res, 200, { ok: true, kept: true, bytes: oldBytes, saved: 0 });
    const stored = String(rec.stored_name).replace(PHOTO_EXT, '') + '.jpg';
    const tmp = path.join(dir, stored + '.part');
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, path.join(dir, stored));
    const filename = String(rec.filename || 'photo').replace(PHOTO_EXT, '') + '.jpg';
    db.docShrunk(sid, rec.id, stored, filename, buf.length);
    if (stored !== rec.stored_name) { try { fs.unlinkSync(oldFile); } catch (e) {} }
    return json(res, 200, { ok: true, bytes: buf.length, saved: oldBytes - buf.length });
  }));
  route('POST', '/api/staff/storage/done', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const b = await readJson(req);
    db.log(s.name || s.email, 'Old photos made smaller', (Number(b.files) || 0) + ' files, ' + Math.round((Number(b.saved) || 0) / 1048576) + ' MB saved');
    return json(res, 200, { ok: true });
  }));

  /*
   * Round 176 (go-live): the readiness report — the same facts as the
   * [golive] block in the start-up log — and the QA clean-up. Admins only.
   *
   * The purge lists first (preview) and removes only on the typed phrase,
   * only what the preview showed, and never a record tied to a live
   * payment (server/store.js qaCandidates). Logged to the audit trail.
   */
  route('GET', '/api/staff/golive', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (!golive) return json(res, 503, { error: 'The readiness check is not set up on this server.' });
    return json(res, 200, golive());
  }));
  route('GET', '/api/staff/qa/preview', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const c = db.qaCandidates();
    const counts = { students: c.students.length, staff: c.staff.length, orders: c.orders.length,
      enquiries: c.enquiries.length, chats: c.chats.length, documents: c.documents.length, messages: c.messages };
    return json(res, 200, Object.assign({ ok: true, counts, total: counts.students + counts.staff + counts.orders + counts.enquiries + counts.chats,
      confirmWith: 'DELETE QA DATA' }, c));
  }));
  route('POST', '/api/staff/qa/purge', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (superOnly(s, res)) return;
    const b = await readJson(req);
    if (String((b && b.confirm) || '') !== 'DELETE QA DATA') {
      return json(res, 422, { error: 'Type DELETE QA DATA (exactly) to confirm. Nothing was removed.' });
    }
    const before = db.qaCandidates();
    if (before.staff.some(p => Number(p.id) === Number(s.id))) {
      return json(res, 409, { error: 'Your own account is on the QA list. Sign in as a real administrator before purging.' });
    }
    const n = db.qaPurge();
    (n.uploadDirs || []).forEach(id => {
      if (!/^\d+$/.test(String(id))) return;
      try { fs.rmSync(path.join(uploadDir, String(id)), { recursive: true, force: true }); } catch (e) {}
    });
    const summary = Object.keys(n).filter(k => k !== 'uploadDirs').map(k => k + ' ' + n[k]).join(', ');
    db.log(s.name || s.email, 'QA test data removed', summary);
    return json(res, 200, { ok: true, removed: n, names: {
      students: before.students.map(p => p.email), staff: before.staff.map(p => p.email),
      enquiries: before.enquiries.map(e => e.email), orders: before.orders.map(o => o.reference) } });
  }));

  /* Patch 266: a fresh start — everything from before a moment, the real
     students and the real money kept. Super administrator; typed confirm. */
  const cutoffOf = b => {
    const d = new Date(String((b && b.before) || ''));
    return isNaN(d) ? '' : d.toISOString();
  };
  route('POST', '/api/staff/fresh/preview', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (superOnly(s, res)) return;
    const b = await readJson(req);
    const before = cutoffOf(b);
    if (!before) return json(res, 422, { error: 'Give the moment to clear up to — everything created before it goes.' });
    const c = db.freshStartCandidates(before);
    return json(res, 200, Object.assign({ ok: true, confirmWith: 'FRESH START', counts: {
      students: c.students.length, orders: c.orders.length, enquiries: c.enquiries.length, chats: c.chats.length, bookings: c.bookings.length, kept: c.kept.length } }, c));
  }));
  route('POST', '/api/staff/fresh/start', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (superOnly(s, res)) return;
    const b = await readJson(req);
    const before = cutoffOf(b);
    if (!before) return json(res, 422, { error: 'Give the moment to clear up to.' });
    if (String((b && b.confirm) || '') !== 'FRESH START') {
      return json(res, 422, { error: 'Type FRESH START (exactly) to confirm. Nothing was removed.' });
    }
    const was = db.freshStartCandidates(before);
    const n = db.freshStart(before);
    (n.uploadDirs || []).forEach(id => {
      if (!/^\d+$/.test(String(id))) return;
      try { fs.rmSync(path.join(uploadDir, String(id)), { recursive: true, force: true }); } catch (e) {}
    });
    const summary = Object.keys(n).filter(k => k !== 'uploadDirs').map(k => k + ' ' + n[k]).join(', ');
    db.log(s.name || s.email, 'Fresh start — everything before ' + before + ' removed', summary);
    return json(res, 200, { ok: true, removed: n, kept: was.kept });
  }));

  route('GET', '/api/staff/mail', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    return json(res, 200, mail.status ? mail.status()
      : { mode: mail.mode, from: mail.from, office: mail.office, recent: [] });
  }));

  /*
   * The settings themselves, typed into the site.
   *
   * "Also we should be able to send the email from this setting." Right — and
   * more than convenient: a mail setting that can only be changed in a hosting
   * dashboard, behind a redeploy, is one nobody in the office can fix. The
   * layers are the file, then the environment, then this — the most recent
   * deliberate act wins, and the screen says which is in force so there is no
   * mystery about it.
   *
   * The password is written and never read back. The form shows whether one is
   * set; leaving the field empty keeps the stored one, typing a new one
   * replaces it. It is stored on the server in the same database as everything
   * else — an environment variable is the stronger place for a secret, which is
   * why the environment is still read and still supported.
   */
  /*
   * The Android app's identity, typed into the site.
   *
   * Android will only drop the browser's address bar from a Trusted Web
   * Activity if it can fetch /.well-known/assetlinks.json from this domain and
   * find the signing certificate of the app asking for it. That fingerprint
   * does not exist until Google has signed the first upload, and it can change
   * — so it belongs in a box somebody in the office can fill in, not in a file
   * that needs a developer and a redeploy.
   *
   * The fingerprint is CHECKED here rather than stored as typed. A wrong one
   * does not fail: the app installs, opens, works, and shows a URL bar across
   * the top of every screen with nothing anywhere saying why. That is the kind
   * of silent wrongness worth refusing at the point of entry.
   */
  route('GET', '/api/staff/android', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const cfg = db.content('androidApp') || {};
    return json(res, 200, {
      package: cfg.package || '',
      fingerprints: Array.isArray(cfg.fingerprints) ? cfg.fingerprints : [],
      /* So the screen can show what the world is being served rather than what
         was typed, which is the thing that actually has to be right. */
      live: (cfg.package && (cfg.fingerprints || []).length) ? true : false,
    });
  }));

  route('PUT', '/api/staff/android', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (superOnly(s, res)) return;
    const b = await readJson(req);

    /* Reverse-DNS, lower case, at least one dot. Play refuses anything else and
       the package name can never be changed once an app is published, so a
       typo here is not a typo, it is a second app. */
    const pkg = String(b.package || '').trim();
    if (pkg && !/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(pkg)) {
      return json(res, 422, {
        error: 'A package name looks like com.glovels.app — lower case, at least '
             + 'one dot, no spaces.',
      });
    }

    /* 32 bytes as hex pairs joined by colons, which is exactly what the Play
       Console shows and what a person will paste. Anything shorter is usually
       the SHA-1 above it on the same page, copied by mistake — a mistake that
       produces an app with an address bar and no explanation. */
    const raw = Array.isArray(b.fingerprints) ? b.fingerprints
      : String(b.fingerprints || '').split(/[\s,]+/);
    const prints = [];
    for (const one of raw) {
      const f = String(one || '').trim().toUpperCase().replace(/\s+/g, '');
      if (!f) continue;
      if (!/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f)) {
        return json(res, 422, {
          error: 'That is not a SHA-256 fingerprint. It is 32 pairs of characters '
               + 'separated by colons — the SHA-1 just above it on the same page '
               + 'is shorter and will not work.',
          bad: f.slice(0, 40),
        });
      }
      if (!prints.includes(f)) prints.push(f);
    }
    if (prints.length > 4) {
      return json(res, 422, { error: 'Four fingerprints is already more than anybody needs.' });
    }

    db.setContent('androidApp', { package: pkg, fingerprints: prints }, s.name);
    db.log(s.name, 'android app settings',
      pkg ? pkg + ' — ' + prints.length + ' fingerprint(s)' : 'cleared');
    return json(res, 200, {
      package: pkg, fingerprints: prints,
      live: !!(pkg && prints.length),
    });
  }));

  /*
   * Patch 186: the iPhone app. Universal links (a glovels.com address opening
   * in the app) need /.well-known/apple-app-site-association naming the app
   * as TEAMID.bundle.id. Both come from App Store Connect / the developer
   * account once the app exists, so they live in a box here, like Android's.
   */
  route('GET', '/api/staff/ios', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const cfg = db.content('iosApp') || {};
    return json(res, 200, { teamId: cfg.teamId || '', bundleId: cfg.bundleId || '',
      live: !!(cfg.teamId && cfg.bundleId) });
  }));

  route('PUT', '/api/staff/ios', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (superOnly(s, res)) return;
    const b = await readJson(req);
    const teamId = String(b.teamId || '').trim().toUpperCase();
    const bundleId = String(b.bundleId || '').trim();
    if (teamId && !/^[A-Z0-9]{10}$/.test(teamId)) {
      return json(res, 422, { error: 'A Team ID is 10 letters and digits, e.g. A1B2C3D4E5 — it is on the Membership page of the Apple developer account.' });
    }
    if (bundleId && !/^[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+$/.test(bundleId)) {
      return json(res, 422, { error: 'A bundle ID looks like com.glovels.app — at least one dot, no spaces.' });
    }
    db.setContent('iosApp', { teamId, bundleId }, s.name);
    db.log(s.name, 'iphone app settings', teamId && bundleId ? teamId + '.' + bundleId : 'cleared');
    return json(res, 200, { teamId, bundleId, live: !!(teamId && bundleId) });
  }));

  /*
   * Patch 186: what an app asks first. The same server, the same prices, the
   * same payments as the website — and the oldest app version still allowed
   * (office setting `appConfig.minVersion`), so an app that has fallen too far
   * behind can say "please update" instead of breaking.
   */
  route('GET', '/api/app/config', async (req, res) => {
    let app = {};
    try { app = db.content('appConfig') || {}; } catch (e) { app = {}; }
    return json(res, 200, {
      api: 1,
      site: siteUrl || '',
      minVersion: { android: String(app.minAndroid || ''), ios: String(app.minIos || '') },
      pay: { enabled: pay.enabled, keyId: pay.keyId, currencies: payCurrencies(), fx: payFx(),
        regions: FX.regions(), ratesAt: FX.status().at },
      phone: { defaultCountry: '+91' },
      geo: geoFor(req),
    });
  }, { open: true });

  route('PUT', '/api/staff/mail', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (superOnly(s, res)) return;
    const b = await readJson(req);
    const was = db.content('mail') || {};

    const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n || 200);
    /* The provider over HTTPS, which is the only thing that works at all on a
       host that blocks every SMTP port — Render's free plan blocks 25, 465 and
       587, so on that plan no mail server setting can ever send anything. */
    const provider = /^(brevo|resend)?$/.test(str(b.provider, 20).toLowerCase())
      ? str(b.provider, 20).toLowerCase() : '';
    const apiKey = String(b.apiKey == null ? '' : b.apiKey).trim();
    const host = str(b.host, 120);
    const user = str(b.user, 160);
    /* Empty means "leave it as it was" — the form never receives the stored
       password, so an empty field is silence, not an instruction to erase. */
    const pass = String(b.pass == null ? '' : b.pass);
    const from = str(b.from, 160);
    const office = str(b.office, 160);
    const port = String(Math.max(1, Math.min(65535, Number(b.port) || 587)));

    if (host && !/^[a-z0-9.-]+$/i.test(host)) {
      return json(res, 400, { error: 'That is not a server name' });
    }
    if (from && !/[^@\s]+@[^@\s]+\.[^@\s]+/.test(from)) {
      return json(res, 400, { error: 'The From address needs a real email address in it' });
    }
    if (office && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(office)) {
      return json(res, 400, { error: 'That is not an email address' });
    }

    const next = {
      provider, host, port, user, from, office,
      pass: pass ? pass : (was.pass || ''),
      /* Same rule as the password: empty means "keep what is saved", because
         the form is never given the key back. */
      apiKey: apiKey ? apiKey : (was.apiKey || ''),
    };
    /* Clearing the server name clears the password with it, and choosing no
       provider clears the key. A secret kept for nothing is a secret kept for
       somebody else. */
    if (!host) next.pass = '';
    if (!provider) next.apiKey = '';

    db.setContent('mail', next, s.name);
    db.log(s.name, 'mail settings saved',
      (provider ? 'via ' + provider + (apiKey ? ' (new key)' : '') + '; ' : '')
      + (host || 'no mail server') + (host && port ? ':' + port : '')
      + (user ? ' as ' + user : '') + (pass ? ' (new password)' : ''));
    return json(res, 200, mail.status ? mail.status() : { ok: true });
  }));

  /* The same wording the panel shows, for a reason handed in rather than one
     that just happened. It exists so the sentence a person reads at four in the
     morning is testable — the classification is the whole value of it, and a
     mistake in it sends somebody to fix the wrong thing. */
  route('POST', '/api/staff/mail/explain', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const b = await readJson(req).catch(() => ({}));
    return json(res, 200, { said: MAILFIX(String(b.error || '').slice(0, 2000)) });
  }));

  /* Proving it, rather than believing it.
   *
   * Sent to the administrator's own address and nowhere else: a test button
   * that can be pointed at any address is a way to send mail from this domain
   * to a stranger, and the reply says exactly what the mail server said back,
   * which is the only useful thing when a password or a port is wrong. */
  route('POST', '/api/staff/mail/test', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const b = await readJson(req).catch(() => ({}));

    /* Their own address by default, any address on request — "how to send
       normal emails from admin panel to check whether emails are going".
       Proving it lands in a real inbox somewhere else is the only way to know
       the answer, and a message that reaches the sender can still be one the
       rest of the world rejects.

       Twenty an hour. This sends mail FROM the company's own domain, so it is
       exactly the button somebody would want if they got into this account. */
    const asked = String(b.to || '').trim().toLowerCase();
    if (asked && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(asked)) {
      return json(res, 400, { error: 'That is not an email address' });
    }
    if (asked && floodedBy('mailtest-' + s.id, 'mailtest', 20, 60 * 60 * 1000)) {
      return slowDown(res);
    }
    const target = asked || s.email;

    const when = new Date().toISOString().replace('T', ' ').slice(0, 16);
    const out = await mail.send({
      to: target,
      subject: 'Glovels test email — ' + when,
      text: 'This is a test, sent from the Organisation screen by ' + s.name + '.\n\n'
        + 'If it is in the inbox, the site can email your students: password '
        + 'resets, order receipts and the sign-in details somebody needs after '
        + 'they pay.\n\n' + siteUrl + '\n',
    });
    if (out.ok && out.mode !== 'outbox') {
      db.log(s.name, 'test email sent', target
        + (out.provider ? ' via ' + out.provider : ''));
      return json(res, 200, {
        ok: true, mode: out.mode, provider: out.provider || '', to: target,
        said: 'Sent to ' + target + '. If it is not there within a minute or two, '
            + 'look in spam \u2014 and if it is in spam, the From address is the '
            + 'thing to fix, not the settings.',
      });
    }
    if (out.mode === 'outbox') {
      return json(res, 200, {
        ok: false, mode: 'outbox', to: target,
        said: 'Nothing was sent. There are no mail settings, so the message was '
            + 'written to a file on the server instead. Set SMTP_HOST, SMTP_USER '
            + 'and SMTP_PASS in the hosting environment and redeploy.',
      });
    }
    db.log(s.name, 'test email failed', out.error || 'no reason given');
    return json(res, 200, {
      ok: false, mode: out.mode, provider: out.provider || '', to: target,
      error: out.error || '', said: MAILFIX(out.error || ''),
    });
  }));

  /* Closing a file.
   *
   * Two endings, and they are not the same thing. `completed` means the work
   * was delivered and there is nothing left to do — anything still owed is
   * still owed. `left` means they stopped part-way, and what was outstanding
   * stops being pending and becomes lost, which is the only way the office
   * ever finds out what drop-off actually costs.
   *
   * Either way the account can no longer sign in, and every session it has open
   * ends now rather than whenever the cookie happens to expire.
   */
  route('PUT', /^\/api\/staff\/student\/(\d+)\/status$/,
    caseworkOnly(async (req, res, s, m) => {
      if (s.role !== 'admin') return json(res, 403, { error: 'Only an admin can close a file' });
      const id = Number(m[1]);
      const st = db.studentById(id);
      if (!st || st.role !== 'student') return json(res, 404, { error: 'No such student' });
      const b = await readJson(req);
      if (!['active', 'completed', 'left'].includes(b.status)) {
        return json(res, 400, { error: 'Status must be active, completed or left' });
      }
      const was = st.status || 'active';
      /* Patch 338: who closed it, and — for Undo on the Students board — the
         moment and the person it had been closed by before. */
      const by = b.status !== 'active' && typeof b.closedBy === 'string' && b.closedBy.trim() && b.closedAt
        ? b.closedBy.trim() : s.name;
      const now = db.setStudentStatus(id, b.status, b.note, by, b.status !== 'active' ? b.closedAt : '');
      /* Leaving signs them out — an account that cannot sign in but is still
         signed in is not closed. Completed keeps its sessions: the file is
         read-only from here (patch 164), not shut. */
      if (now === 'left' && was !== 'left') db.dropSessions(id);
      db.log(s.name, now === 'active' ? 'file reopened' : 'file closed \u2014 ' + now,
        st.name + (b.note ? ' \u2014 ' + String(b.note).slice(0, 120) : ''));
      const after = db.studentById(id) || {};
      return json(res, 200, { id, status: now, note: b.note || '', was,
        closedAt: after.closed_at || '', closedBy: after.closed_by || '' });
    }));

  /*
   * Patch 338: DELETE A STUDENT, from the Students board's Closed view.
   *
   * Admins only, and only a file already closed — "Close the file first" is
   * the rule that stops anybody deleting a student somebody is still working.
   * The erasure is the student's own "Delete my account" (store.closeAccount):
   * the profile and sign-in, every document and version (the files on disk
   * too), the shortlist, applications, notes, messages, chats, tasks — and,
   * since patch 338, dismissed programmes, saved searches, the visa record and
   * document exceptions.
   *
   * KEPT, because the law says so: orders, payments and invoices. They are
   * detached from the account, and their references are remembered under
   * content `deletedStudents`, so the order book says "deleted student"
   * rather than offering to link the order to somebody.
   *
   * The audit says who deleted whom, and when. No undo.
   */
  route('DELETE', /^\/api\/staff\/student\/(\d+)$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Only an administrator can delete a student.' });
    const id = Number(m[1]);
    const st = db.studentById(id);
    if (!st || st.role !== 'student') return json(res, 404, { error: 'No such student' });
    if (db.openFile(st)) return json(res, 409, { error: 'Close the file first.' });
    const name = st.name || st.email || ('student ' + id);
    let refs = [];
    try { refs = (db.ordersFor ? db.ordersFor(id) : db.allOrders().filter(o => Number(o.student_id) === id)).map(o => String(o.reference)); }
    catch (e) { refs = []; }
    try { fs.rmSync(path.join(uploadDir, String(id)), { recursive: true, force: true }); } catch (e) { /* nothing uploaded */ }
    const gone = db.closeAccount(id);
    eraseChatLeftovers(gone);   // patch 339: their WhatsApp conversations and files
    if (refs.length) {
      let book = {};
      try { book = db.content('deletedStudents') || {}; } catch (e) { book = {}; }
      const at = new Date().toISOString();
      refs.forEach(r => { book[r] = { at, by: s.name }; });
      db.setContent('deletedStudents', book, s.name);
    }
    db.log(s.name, 'student deleted', '#' + id + ' ' + name
      + (gone.orders ? ' \u2014 ' + gone.orders + ' order(s), their payments and invoices kept' : ''));
    return json(res, 200, { deleted: true, id, name, ordersKept: gone.orders || 0 });
  }));

  route('GET', '/api/staff/overview', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const everyone = db.allStudents();
    /* Round 175 (item 7): the tiles count ACTIVE files. "24 Students" was 20
       active and 4 closed; "12 Unassigned" counted 2 closed files nobody is
       meant to be assigned to; all 7 "Docs to review" were on closed files.
       The closed ones are said beside each number, not mixed into it. */
    /* Patch 177 (item 12): one rule for an open file (store.openFile) —
       the team cards and the money screen count through the same one. */
    const isClosed = st => !db.openFile(st);
    const students = everyone.filter(st => !isClosed(st));
    const closed = everyone.filter(isClosed);
    const counsellors = db.caseworkers();
    /* Every order, not one per student. An order placed before the buyer made
       an account belongs to nobody yet, and walking the students to find the
       orders skipped exactly those — so the counter read zero to the person
       who had just placed four of them. */
    const orders = db.allOrders();
    const book = leadBook(s);
    const internal = db.internalEnquiryTest();
    return json(res, 200, {
      students: students.length,
      studentsClosed: closed.length,
      /* Patch 172 (item 10): held by a closed or test account = unassigned. */
      unassigned: students.filter(st => !db.liveCounsellorOf(st)).length,
      unassignedClosed: closed.filter(st => !db.liveCounsellorOf(st)).length,
      counsellors: counsellors.map(c => ({
        id: c.id, name: c.name, email: c.email,
        caseload: students.filter(st => Number(st.counsellor_id) === c.id).length,
      })),
      /* The same rows the leads book lists for this person (leadBook). */
      enquiries: book.length,
      enquiriesInternal: book.filter(internal).length,
      orders: orders.length,
      revenuePaise: orders.reduce((a, o) => a + (o.gross_paise || 0), 0),
      docsWaiting: students.reduce((n, st) => n + docCounts(db.getDocuments(st.id)).wait, 0),
      docsWaitingClosed: closed.reduce((n, st) => n + docCounts(db.getDocuments(st.id)).wait, 0),
      online: live.counts(),
      channels: notify.status(),
    });
  }));

  /*
   * The order book.
   *
   * There was no way to see an order. The Organisation screen counted them and
   * showed a rupee total, and that was all — no list, no reference, no way to
   * find out what somebody had bought. Orders placed by a visitor who had not
   * signed up were not even counted.
   */
  /*
   * The next part, collected by a counsellor.
   *
   * Bank transfer, UPI to the office account, cash at the desk — most of this
   * money will arrive that way for a while yet. Writing it down here is what
   * makes the student's screen and the order book agree.
   */
  route('POST', /^\/api\/staff\/order\/(GLV-\d+)\/part$/,
    caseworkOnly(async (req, res, s, m) => {
      const order = db.orderByReference(m[1]);
      if (!order) return json(res, 404, { error: 'No such order' });
      /* Whose money this is.
       *
       * Every other student-scoped route asks this and this one did not, so
       * any counsellor could mark a part paid on any order in the book — and
       * the student was then told on their own thread that money had arrived.
       * References are four digits, so the whole book could be walked. */
      if (order.student_id && !db.canSee(s, order.student_id)) {
        return json(res, 403, { error: 'That student is not assigned to you' });
      }
      if (!order.student_id && s.role !== 'admin') {
        return json(res, 403, { error: 'Only an administrator can record against an order with no student on it' });
      }
      const plan = planOf(order);
      if (!plan) return json(res, 409, { error: 'That order is not being paid in parts.' });
      const b = await readJson(req);
      const next = PLANS.nextDue(plan);
      if (!next && !b.n) return json(res, 409, { error: 'It is all paid.' });
      const which = Number(b.n || 0) || (next || {}).n;
      const part = plan.find(x => Number(x.n) === Number(which));
      if (!part) return json(res, 404, { error: 'No such part' });
      if (part.status === 'paid') return json(res, 409, { error: 'That part is already paid.' });

      /* 8 Oct (F2): through the same ledger as the newer routes, so a part
         collected here has a row in `payments` with a date, a method and the
         counsellor's name — and the student is told, as before. */
      const done = takePayment(order, {
        paise: Number(part.paise || 0) - PLANS.paidOn(part),
        day: cleanDay(b.date), method: cleanMethod(b.method),
        reference: String(b.reference || '').trim().slice(0, 80),
        note: String(b.note || 'collected by ' + s.name).trim().slice(0, 400),
        staff: s, partN: part.n,
      });
      return json(res, 200, {
        reference: order.reference, status: done.order.status,
        plan: planOf(done.order), outstandingPaise: done.outstanding,
        order: orderRow(done.order), payment: paymentShape(done.payment),
      });
    }));


  /* =========================================================== the money (F2)
   *
   * Recording what arrived, in the office's hand.
   *
   * There was one route — mark the next part of a plan paid — and nothing for
   * an order paid in one go, nothing for a partial amount, nothing for money
   * going back, and no record of HOW it arrived or who took it. Everything
   * below writes a row in `payments` and brings the order's own totals into
   * line with it, so the order book, the Money screen and the student's
   * dashboard all read the same ledger.
   *
   * Admins only on the writes, exactly as the Money screen is. A counsellor
   * can read an order.
   */
  const METHODS = new Set(['cash', 'bank', 'upi', 'card', 'other']);
  const cleanMethod = m => (METHODS.has(String(m || '').toLowerCase()) ? String(m).toLowerCase() : 'other');
  /* A day, as YYYY-MM-DD; today when blank or unreadable. Stored as the start
     of that day in UTC, so it sorts with the created_at columns beside it. */
  const cleanDay = d => {
    const raw = String(d || '').trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(new Date(raw + 'T00:00:00Z').getTime())) return raw;
    return new Date().toISOString().slice(0, 10);
  };
  const rupeesToPaise = v => Math.round((Number(v) || 0) * 100);
  /* ADM-04: money cannot be dated in the future. "Today" is India's today —
     the office is there — so a payment taken at 1am IST is not refused. */
  const futureDay = d => {
    const raw = String(d || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    return raw > today;
  };

  const paymentShape = p => ({
    id: p.id, reference: p.order_ref, paise: Number(p.paise || 0),
    amountInr: Math.round(Number(p.paise || 0)) / 100,
    at: String(p.at || '').slice(0, 10), method: p.method || 'other',
    ref: p.reference || '', note: p.note || '', by: p.by_staff || '',
    kind: p.kind || 'payment', part: p.part_n == null ? null : Number(p.part_n),
    recordedAt: p.created_at,
  });

  /*
   * One order, the way every staff screen sees it. `ctx` carries the lookups
   * the order book builds once for two hundred rows; a single-order caller
   * passes nothing and they are read on the spot.
   */
  function orderRow(o, ctx) {
    const c = ctx || {};
    const people = c.people || null;
    const who = o.student_id
      ? (people ? people.get(Number(o.student_id)) : db.studentById(o.student_id)) || null
      : null;
    const pays = c.payments ? (c.payments[String(o.reference)] || []) : db.paymentsFor(o.reference);
    let items = [];
    try { items = JSON.parse(o.items || '[]'); } catch (e) { items = []; }
    const fig = MONEY.figures(o);
    /* Whose file this is on — and whether that is even a student. The book
       must never offer "Open" on a row that points at a staff account. */
    const isStudent = !!who && who.role === 'student';
    return {
      reference: o.reference,
      kind: o.kind || 'package',
      package: o.package || '',
      packageId: o.package_id || '',
      items,
      publicUnis: o.public_unis || 0,
      grossPaise: o.gross_paise || 0,
      /* Patch 237: what the buyer chose — currency, the amount in it, where they live, the tax. */
      currency: o.currency || 'INR', localMinor: o.local_minor || 0, residence: o.residence || '', taxMode: o.tax_mode || '',
      /* Patch 177 (item 18): a row with nothing to collect is settled,
         whatever was written on it when it was placed. */
      status: ['owing', 'part', 'awaiting'].includes(String(o.status || '')) && Number(o.gross_paise || 0) === 0
        ? 'paid' : (o.status || ''),
      name: o.name || '',
      email: o.email || '',
      phone: o.phone || '',
      acceptedAt: (() => {
        try { return o.accepted ? (JSON.parse(o.accepted).at || '') : ''; }
        catch (e) { return ''; }
      })(),
      plan: (() => {
        try { return o.plan ? JSON.parse(o.plan) : null; } catch (e) { return null; }
      })(),
      paidPaise: o.paid_paise || 0,
      paidAt: o.paid_at || '',
      /* The three figures every money screen prints (F2). */
      receivedPaise: fig.receivedPaise,
      outstandingPaise: fig.outstandingPaise,
      refundedPaise: fig.refundedPaise,
      payments: pays.map(paymentShape),
      /* Patch 263: how the money came — Razorpay, Stripe, or by hand — and
         what the gateway charged, so the book reads "€2 · Stripe" rather
         than a rupee figure for a euro buyer. */
      via: (() => { const p = pays.find(x => x.kind !== 'refund' && Number(x.paise) > 0); return p ? (p.note && /^(razorpay|stripe)$/i.test(p.note) ? p.note : p.method === 'card' ? 'card' : p.method || '') : ''; })(),
      charged: chargedOf(o),
      at: o.created_at,
      studentId: o.student_id || null,
      studentName: who ? who.name : '',
      studentRole: who ? (who.role || 'student') : '',
      /* True only when the row can be opened as a student file. */
      isStudent,
      /* Patch 172 (item 10): a closed or test account is not an owner. */
      counsellorId: isStudent ? ((db.liveCounsellorOf(who) || {}).id || null) : null,
      counsellorName: isStudent ? ((db.liveCounsellorOf(who) || {}).name || '') : '',
    };
  }

  /* The student hears about money on their own thread — the one thing nobody
     should have to ask about. */
  function tellStudentMoney(order, text) {
    if (!order.student_id) return;
    try {
      notice(order.student_id, text);
      pingThread(order.student_id);
    } catch (e) { /* the payment is recorded either way */ }
  }

  /*
   * Money in. The amount is applied to the plan's unpaid parts in order: a
   * part covered in full is settled (status, date, method, reference on the
   * part); what is left over goes on the next; an amount that does not
   * cover a part is written on that part and the part stays due. An order
   * with no plan is paid when the running total reaches the price, and
   * carries a partial until then.
   *
   * Returns { order, payment, settled: [parts], outstanding }.
   */
  function takePayment(order, { paise, day, method, reference, note, staff, partN }) {
    const plan = planOf(order);
    const at = day + 'T00:00:00.000Z';
    const settled = [];
    let left = paise;
    if (plan) {
      /* A named part first, when the caller said which; then in order. */
      const queue = plan.filter(p => p.status !== 'paid')
        .sort((a, b) => Number(a.n) - Number(b.n));
      if (partN) {
        const i = queue.findIndex(p => Number(p.n) === Number(partN));
        if (i > 0) queue.unshift(queue.splice(i, 1)[0]);
      }
      for (const part of queue) {
        if (left <= 0) break;
        const owedOnPart = Number(part.paise || 0) - PLANS.paidOn(part);
        if (owedOnPart <= 0) continue;
        if (left >= owedOnPart) {
          part.status = 'paid';
          part.paidAt = at;
          part.method = method;
          if (reference) part.paymentId = String(reference).slice(0, 60);
          part.partPaise = Number(part.paise || 0);
          left -= owedOnPart;
          settled.push(part);
        } else {
          part.partPaise = PLANS.paidOn(part) + left;
          /* Money has started arriving on it, so it is due — whatever
             milestone it was waiting on. */
          if (part.status === 'later') part.status = 'due';
          left = 0;
        }
      }
      /* Anything beyond the schedule is still money received; it sits on the
         order's total and the book shows the order over-paid rather than
         losing a rupee somebody handed over. */
      const got = PLANS.collected(plan) + left;
      db.setOrderPlan(order.reference, plan, got);
      if (PLANS.outstanding(plan) <= 0) db.setOrderPaid(order.reference, reference || method);
      else db.setOrderStatus(order.reference, 'part');
    } else {
      const had = MONEY.grossIn(order);
      const got = had + paise;
      db.setOrderPlan(order.reference, null, got);
      if (got >= Number(order.gross_paise || 0)) db.setOrderPaid(order.reference, reference || method);
      else db.setOrderStatus(order.reference, 'part');
    }
    const payment = db.addPayment({
      orderRef: order.reference, studentId: order.student_id, paise, at,
      method, reference, note, byStaff: staff.name, kind: 'payment',
      partN: settled.length === 1 ? settled[0].n : (partN || null),
    });
    const fresh = db.orderByReference(order.reference);
    const fig = MONEY.figures(fresh);
    db.log(staff.name, 'recorded a payment',
      order.reference + ' — ' + inrOf(paise) + ' by ' + method
      + (reference ? ' (' + reference + ')' : '') + ' on ' + day
      + (settled.length ? ', settles part ' + settled.map(p => p.n).join(' and ') : '')
      + (fig.outstandingPaise ? ', ' + inrOf(fig.outstandingPaise) + ' still to come' : ', settled'));
    tellStudentMoney(fresh, 'Received ' + inrOf(paise) + ' for ' + order.reference
      + (settled.length === 1 ? ' — ' + settled[0].label : '') + '. '
      + (fig.outstandingPaise ? inrOf(fig.outstandingPaise) + ' left on this package.' : 'That settles it, thank you.'));
    /* Patch 215: money in is what opens the names — deliver now. */
    try { const st = fresh.student_id ? db.studentById(fresh.student_id) : null; if (st) deliverMatches(st); } catch (e) { /* the payment stands */ }
    return { order: fresh, payment, settled, outstanding: fig.outstandingPaise };
  }

  /* Money back. A negative row in the ledger; the order's refunded figure
     rises and "received" falls by the same amount. When everything that was
     received has gone back, the order is `refunded` and leaves the book. */
  function giveRefund(order, { paise, day, method, reference, note, staff }) {
    const at = day + 'T00:00:00.000Z';
    const had = MONEY.collected(order);
    const back = Math.min(paise, had);
    db.setOrderRefunded(order.reference, Number(order.refunded_paise || 0) + back);
    const payment = db.addPayment({
      orderRef: order.reference, studentId: order.student_id, paise: -back, at,
      method, reference, note, byStaff: staff.name, kind: 'refund', partN: null,
    });
    const after = db.orderByReference(order.reference);
    const fullyBack = MONEY.collected(after) <= 0;
    if (fullyBack) db.setOrderStatus(order.reference, 'refunded');
    const fresh = db.orderByReference(order.reference);
    db.log(staff.name, 'recorded a refund',
      order.reference + ' — ' + inrOf(back) + ' by ' + method
      + (reference ? ' (' + reference + ')' : '') + ' on ' + day
      + (fullyBack ? ', order refunded in full' : ', ' + inrOf(MONEY.collected(fresh)) + ' still held')
      + (note ? ' — ' + String(note).slice(0, 120) : ''));
    tellStudentMoney(fresh, 'Refunded ' + inrOf(back) + ' on ' + order.reference
      + (fullyBack ? '. The order is closed.' : '.'));
    return { order: fresh, payment, refunded: back, fullyBack };
  }

  /* The guard the Money screen uses, with the student scope the /part route
     always had on top. */
  const orderForStaff = (s, ref, write) => {
    const order = db.orderByReference(ref);
    if (!order) return { code: 404, error: 'No such order' };
    if (write && s.role !== 'admin') return { code: 403, error: 'Only an administrator can record money' };
    if (order.student_id && !db.canSee(s, order.student_id)) {
      return { code: 403, error: 'That student is not assigned to you' };
    }
    if (!order.student_id && s.role !== 'admin') {
      return { code: 403, error: 'Only an administrator can open an order with no student on it' };
    }
    return { order };
  };

  /* ====================================================================
   * Patch 309: Finance (server/finance.js) — administrators only, except
   * that a counsellor may raise and print invoices for a student they can
   * see ("our counsellors should be able to create multiple invoices for a
   * student"). Two companies, IN and DE, never read together: every call
   * names one.
   * ==================================================================== */
  const FIN = require('./finance.js');
  /* Patch 321: the day's rate for an invoice in another currency — how many of
     the book's currency one of the other is worth, from the site's own rates
     (FX.rates(): rupees per unit). The office can type its own over it. */
  const finFxRate = (cur, book) => { const r = FX.rates() || {}; const a = Number(r[cur]), b = Number(r[book]); return a > 0 && b > 0 ? Math.round(a / b * 10000) / 10000 : 0; };
  const fin = FIN.open({ db, MONEY, takePayment, log: console, fxRate: finFxRate });
  /* Patch 313 (owner, 26 Nov): "the Finance tab is only available to admin,
     and this should also be given as an extra role to the user — a few
     counsellors may have it; we should be able to give it." Finance is the
     administrators', and anyone on the staff (a counsellor, an editor) an
     administrator has ticked Finance for on the Organisation screen. Never
     a partner agency or its counsellors, never a student. */
  const canFinance = s => !!s && (s.role === 'admin' || ((s.role === 'counsellor' || s.role === 'editor') && db.permsOf(s).includes('finance')));
  const isAccountant = s => { const l = db.permsOf(s) || []; return !!s && s.role === 'editor' && l.includes('finance') && !l.includes('content') && !l.includes('catalogue'); };
  const finAdmin = handler => staffOnly(async (req, res, s, m) => {
    if (!canFinance(s)) return json(res, 403, { error: 'Finance is for administrators, and for staff an administrator has given Finance to on the Organisation screen.' });
    if (!fin.ok()) return json(res, 503, { error: 'Finance needs the SQLite database, which this server is not running on.' });
    /* Patch 320: the accountant looks and downloads; the office changes.
       "He can check, download … our employee will upload the statement,
       reconcile and inform the accountant it is done." An accountant's
       account (levelOf: Finance and nothing else) may read every Finance
       address and write to none. */
    if (req.method !== 'GET' && req.method !== 'HEAD' && isAccountant(s))
      return json(res, 403, { error: 'An accountant\u2019s account can look at the books and download them. Changes are made by the office: an administrator, or a counsellor with Finance.' });
    const q = new URL(req.url, 'http://x').searchParams;
    try { return await handler(req, res, s, m, q); }
    catch (e) {
      if (e && e.code && Number(e.code) >= 400 && Number(e.code) < 500) return json(res, Number(e.code), Object.assign({ error: e.message }, e.held ? { held: e.held } : {}));
      console.error('  finance ✗ ' + (e && e.stack || e));
      return json(res, 500, { error: 'That did not work: ' + (e && e.message) });
    }
  });
  const finKinds = () => Object.keys(FIN.KINDS).map(k => Object.assign({ id: k }, FIN.KINDS[k]));
  const finCompanies = () => Object.keys(FIN.COMPANIES).map(k => { const c = FIN.COMPANIES[k]; return { code: c.code, label: c.label, currency: c.currency, symbol: c.symbol, locale: c.locale, tax: c.tax, rates: c.rates }; });

  route('GET', '/api/staff/finance/books', finAdmin(async (req, res, s, m, q) =>
    json(res, 200, Object.assign({ ok: true, readOnly: isAccountant(s), fx: (c0 => FIN.FX_CURRENCIES.filter(x => x !== c0).map(x => ({ code: x, rate: finFxRate(x, c0) })))(FIN.COMPANIES[String(q.get('company') || 'IN').toUpperCase() === 'DE' ? 'DE' : 'IN'].currency), companies: finCompanies(), kindList: finKinds(), settings: fin.settings()[String(q.get('company') || 'IN').toUpperCase()] || null },
      fin.books(q.get('company') || 'IN', q.get('year') || '')))));
  route('GET', '/api/staff/finance/lines', finAdmin(async (req, res, s, m, q) =>
    json(res, 200, { ok: true, lines: fin.lines(q.get('company'), { from: q.get('from'), to: q.get('to'), dir: q.get('dir'), state: q.get('state'), account: q.get('account') }), batches: fin.batches(q.get('company')).map(b => Object.assign({}, b, { hasFile: fs.existsSync(stmtFile(b)) })), accounts: fin.accounts(q.get('company')) })));
  route('POST', '/api/staff/finance/statement', finAdmin(async (req, res, s, m, q) => {
    const ct = req.headers['content-type'] || '';
    const bm = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
    if (!bm) return json(res, 400, { error: 'Expected a file upload' });
    const parsed = parseMultipart(await readBody(req), (bm[1] || bm[2]).trim());
    if (!parsed.file) return json(res, 400, { error: 'No file in that upload' });
    if (parsed.file.data.length > 10 * 1024 * 1024) return json(res, 413, { error: 'That file is over 10 MB.' });
    let out;
    try { out = fin.importStatement(parsed.fields.company || q.get('company'), parsed.file.filename, parsed.file.data, s.name); }
    catch (e) { if (e && e.code) throw e; return json(res, 422, { error: e.message }); }
    /* Patch 315 (owner, 26 Nov): "give access to the accountant so that he can
       download the bank statement from it". The file the bank gave is kept as
       it came, beside what was read from it. */
    if (out.added > 0 && out.batchId) {
      try {
        const b0 = fin.batchById(out.batchId);
        if (b0) { fs.mkdirSync(stmtDir(b0.company), { recursive: true }); fs.writeFileSync(stmtFile(b0), parsed.file.data); }
      } catch (e) { console.error('  finance: the statement file was not kept — ' + (e && e.message)); }
    }
    return json(res, 200, Object.assign({ ok: true }, out));
  }));
  const stmtDir = company => path.join(uploadDir, 'finance-statements', String(company).toUpperCase() === 'DE' ? 'DE' : 'IN');
  const stmtExt = b => { const e = (path.extname(String(b.filename || '')) || '').toLowerCase(); return ['.pdf', '.csv', '.xlsx', '.xls', '.txt'].includes(e) ? e : '.pdf'; };
  const stmtFile = b => path.join(stmtDir(b.company), 'statement-' + Number(b.id) + stmtExt(b));
  route('GET', /^\/api\/staff\/finance\/statement\/(\d+)\/file$/, finAdmin(async (req, res, s, m) => {
    const b0 = fin.batchById(m[1]);
    if (!b0) return json(res, 404, { error: 'No such statement' });
    const file = stmtFile(b0);
    if (!fs.existsSync(file)) return json(res, 410, { error: 'That statement was uploaded before the files were kept. Upload it again to keep the file (nothing is added twice).' });
    const types = { '.pdf': 'application/pdf', '.csv': 'text/csv; charset=utf-8', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xls': 'application/vnd.ms-excel', '.txt': 'text/plain; charset=utf-8' };
    res.writeHead(200, { 'Content-Type': types[stmtExt(b0)], 'Content-Disposition': 'attachment; filename="' + (String(b0.filename).replace(/[^A-Za-z0-9._ -]/g, '_') || 'statement' + stmtExt(b0)) + '"',
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' });
    return fs.createReadStream(file).pipe(res);
  }));
  /* Patch 319: THE ACCOUNTANT'S PACK (server/finpack.js) — for a month or the
     year, on one screen: whether the book is reconciled against the bank
     (and if not, what is missing), the GST to pay, and everything the
     accountant is sent — the reports as pages to print, the registers as
     spreadsheets, the bank's own statements and the suppliers' bills as the
     files that were uploaded — one at a time or all in one ZIP. Reads only. */
  const FINPACK = require('./finpack.js').open({ fin, FIN, fs, path, stmtFile,
    billFile: b => path.join(billDir(b.company), path.basename(b.stored)) });
  const packQ = q => ({ month: q.get('month') || '', year: q.get('year') || '' });
  route('GET', '/api/staff/finance/pack', finAdmin(async (req, res, s, m, q) =>
    json(res, 200, Object.assign({ ok: true }, FINPACK.pack(q.get('company') || 'IN', packQ(q))))));
  route('GET', /^\/api\/staff\/finance\/pack\/report\/(gst|recon|pl|invoices)$/, finAdmin(async (req, res, s, m, q) => {
    const make = { gst: FINPACK.gstHtml, recon: FINPACK.reconHtml, pl: FINPACK.plHtml, invoices: FINPACK.invoicesHtml }[m[1]];
    const html = make(q.get('company') || 'IN', packQ(q));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:" });
    return res.end(html);
  }));
  route('GET', /^\/api\/staff\/finance\/pack\/register\/(lines|sales|purchases|invoices)\.csv$/, finAdmin(async (req, res, s, m, q) => {
    const R = FINPACK.registers(q.get('company') || 'IN', packQ(q));
    const P = FINPACK.period(q.get('company') || 'IN', packQ(q));
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'private, no-store',
      'Content-Disposition': 'attachment; filename="glovels-' + String(P.company).toLowerCase() + '-' + m[1] + '-' + String(P.slug).replace(/[^A-Za-z0-9-]/g, '-') + '.csv"' });
    return res.end(R[m[1]]);
  }));
  route('GET', '/api/staff/finance/pack.zip', finAdmin(async (req, res, s, m, q) => {
    const z = FINPACK.zipFor(q.get('company') || 'IN', packQ(q));
    try { db.log(s.name, 'downloaded the accountant\u2019s pack', z.name + ' (' + z.count + ' files)'); } catch (e) { /* the log is not the download */ }
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': z.data.length, 'Cache-Control': 'private, no-store',
      'Content-Disposition': 'attachment; filename="' + z.name.replace(/[^A-Za-z0-9._ -]/g, '_') + '"', 'X-Robots-Tag': 'noindex, nofollow' });
    return res.end(z.data);
  }));
  /* Patch 312: the supplier's bill for a purchase, kept as a file. */
  const billDir = company => path.join(uploadDir, 'finance-bills', String(company).toUpperCase() === 'DE' ? 'DE' : 'IN');
  route('GET', '/api/staff/finance/bills', finAdmin(async (req, res, s, m, q) =>
    json(res, 200, Object.assign({ ok: true }, fin.bills(q.get('company') || 'IN', q.get('year') || '')))));
  route('POST', '/api/staff/finance/bill', finAdmin(async (req, res, s, m, q) => {
    const ct = req.headers['content-type'] || '';
    const bm = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
    if (!bm) return json(res, 400, { error: 'Expected a file upload' });
    const parsed = parseMultipart(await readBody(req), (bm[1] || bm[2]).trim());
    if (!parsed.file || !parsed.file.data.length) return json(res, 400, { error: 'No file in that upload' });
    if (parsed.file.data.length > 10 * 1024 * 1024) return json(res, 413, { error: 'That file is over 10 MB.' });
    /* What the file IS, by its first bytes, decides — not what it is called.
       (The test of 26 Nov: a program renamed .jpg was kept as a "bill"; a
       real PDF with a very long name was refused, its extension cut off.) */
    const d0 = parsed.file.data, h4 = d0.slice(0, 4).toString('hex'), ascii = d0.slice(0, 16).toString('latin1');
    const is = ascii.slice(0, 5) === '%PDF-' ? '.pdf' : h4.slice(0, 6) === 'ffd8ff' ? '.jpg' : h4 === '89504e47' ? '.png'
      : (ascii.slice(0, 4) === 'RIFF' && ascii.slice(8, 12) === 'WEBP') ? '.webp' : (ascii.slice(4, 8) === 'ftyp' && /hei[cx]|mif1|msf1|hevc/.test(ascii.slice(8, 12))) ? '.heic' : '';
    const named = (path.extname(parsed.file.filename) || '').toLowerCase();
    if (!is) return json(res, 415, { error: 'A bill is a PDF or a photo (JPG, PNG, WEBP, HEIC).' });
    if (fin.BILL_TYPES[named] && (named === '.jpeg' ? '.jpg' : named) !== is) return json(res, 415, { error: 'That file is not what its name says. Send the PDF or the photo itself.' });
    if (named && !fin.BILL_TYPES[named] && parsed.file.filename.length < 190) return json(res, 415, { error: 'A bill is a PDF or a photo (JPG, PNG, WEBP, HEIC).' });
    if (is === '.pdf' && /<\s*(html|script|body)\b/i.test(d0.slice(0, 1024).toString('latin1'))) return json(res, 415, { error: 'That file is not a PDF bill.' });
    const ext = is;
    const f = parsed.fields, company = String(f.company || q.get('company') || 'IN').toUpperCase() === 'DE' ? 'DE' : 'IN';
    const dir = billDir(company);
    fs.mkdirSync(dir, { recursive: true });
    const stored = 'bill-' + Date.now() + '-' + crypto.randomInt(1000, 9999) + ext;
    fs.writeFileSync(path.join(dir, stored), parsed.file.data);
    try {
      const bill = fin.addBill(company, { lineId: f.lineId ? Number(f.lineId) : null, filename: parsed.file.filename, stored, size: parsed.file.data.length,
        date: f.date, party: f.party, amount: f.amount, category: f.category, note: f.note }, s.name);
      return json(res, 200, { ok: true, bill });
    } catch (e) { try { fs.unlinkSync(path.join(dir, stored)); } catch (x) { /* nothing to tidy */ } throw e; }
  }));
  route('GET', /^\/api\/staff\/finance\/bill\/(\d+)\/file$/, finAdmin(async (req, res, s, m) => {
    const b = fin.billAny(m[1]);
    if (!b) return json(res, 404, { error: 'No such bill' });
    const file = path.join(billDir(b.company), path.basename(b.stored));
    if (!fs.existsSync(file)) return json(res, 410, { error: 'The file for that bill is no longer on the server.' });
    const type = fin.BILL_TYPES[path.extname(b.stored).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Content-Disposition': 'inline; filename="' + String(b.filename).replace(/[^A-Za-z0-9._ -]/g, '_') + '"',
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' });
    return fs.createReadStream(file).pipe(res);
  }));
  route('PUT', /^\/api\/staff\/finance\/bill\/(\d+)$/, finAdmin(async (req, res, s, m) => {
    const b = await readJson(req);
    return json(res, 200, { ok: true, bill: fin.updateBill(b.company, m[1], b, s.name) });
  }));
  route('DELETE', /^\/api\/staff\/finance\/bill\/(\d+)$/, finAdmin(async (req, res, s, m, q) => {
    const gone = fin.removeBill(q.get('company'), m[1], s.name);
    try { fs.unlinkSync(path.join(billDir(q.get('company')), path.basename(gone.stored))); } catch (e) { /* the record is gone either way */ }
    return json(res, 200, { ok: true, removed: gone.filename });
  }));
  /* Patch 311: a statement uploaded by mistake comes off whole. */
  route('DELETE', /^\/api\/staff\/finance\/statement\/(\d+)$/, finAdmin(async (req, res, s, m, q) =>
  { const b0 = fin.batchById(m[1]); const gone = fin.removeStatement(q.get('company'), m[1], s.name, q.get('force') === '1'); if (b0) { try { fs.unlinkSync(stmtFile(b0)); } catch (e) { /* no file was kept */ } } return json(res, 200, Object.assign({ ok: true }, gone)); }));
  route('GET', '/api/staff/finance/students', finAdmin(async (req, res) => json(res, 200, { ok: true, students: fin.studentList() })));
  route('POST', /^\/api\/staff\/finance\/invoice\/(\d+)\/cash$/, finAdmin(async (req, res, s, m) => {
    const b = await readJson(req);
    return json(res, 200, { ok: true, invoice: fin.cashOnInvoice(b.company, m[1], b, s.name) });
  }));
  route('DELETE', /^\/api\/staff\/finance\/invoice\/(\d+)\/cash$/, finAdmin(async (req, res, s, m, q) =>
    json(res, 200, { ok: true, invoice: fin.undoCash(q.get('company'), m[1], s.name, q.get('link')) })));
  route('PUT', /^\/api\/staff\/finance\/line\/(\d+)$/, finAdmin(async (req, res, s, m) => {
    const b = await readJson(req);
    return json(res, 200, { ok: true, line: fin.nameLine(b.company, m[1], b, s.name) });
  }));
  route('GET', /^\/api\/staff\/finance\/line\/(\d+)\/candidates$/, finAdmin(async (req, res, s, m, q) =>
    json(res, 200, Object.assign({ ok: true }, fin.candidates(q.get('company'), m[1])))));
  route('POST', /^\/api\/staff\/finance\/line\/(\d+)\/match$/, finAdmin(async (req, res, s, m) => {
    const b = await readJson(req);
    return json(res, 200, Object.assign({ ok: true }, fin.match(b.company, m[1], b.targets, s)));
  }));
  route('DELETE', /^\/api\/staff\/finance\/line\/(\d+)\/match\/(\d+)$/, finAdmin(async (req, res, s, m, q) =>
    json(res, 200, { ok: true, line: fin.unmatch(q.get('company'), m[1], m[2]) })));
  route('GET', '/api/staff/finance/reconciliation', finAdmin(async (req, res, s, m, q) =>
    json(res, 200, Object.assign({ ok: true }, fin.reconciliation(q.get('company'))))));
  /* Patch 322: the customers invoices are raised to. */
  route('GET', '/api/staff/finance/customers', finAdmin(async (req, res, s, m, q) =>
    json(res, 200, { ok: true, customers: fin.customers(q.get('company') || 'IN') })));
  route('POST', '/api/staff/finance/customer', finAdmin(async (req, res, s) => {
    const b = await readJson(req);
    return json(res, 200, { ok: true, customer: fin.saveCustomer(b.company || 'IN', null, b, s.name) });
  }));
  route('PUT', /^\/api\/staff\/finance\/customer\/(\d+)$/, finAdmin(async (req, res, s, m) => {
    const b = await readJson(req);
    return json(res, 200, { ok: true, customer: fin.saveCustomer(b.company || 'IN', m[1], b, s.name) });
  }));
  route('DELETE', /^\/api\/staff\/finance\/customer\/(\d+)$/, finAdmin(async (req, res, s, m, q) =>
    json(res, 200, Object.assign({ ok: true }, fin.removeCustomer(q.get('company') || 'IN', m[1], s.name)))));
  route('GET', '/api/staff/finance/invoices', finAdmin(async (req, res, s, m, q) =>
    json(res, 200, { ok: true, invoices: fin.invoices(q.get('company'), { kind: q.get('kind'), state: q.get('state') }), orders: fin.openOrders(String(q.get('company') || '').toUpperCase()) })));
  route('POST', '/api/staff/finance/invoice', finAdmin(async (req, res, s) => {
    const b = await readJson(req);
    return json(res, 200, { ok: true, invoice: fin.createInvoice(b.company, b, s.name) });
  }));
  /* Patch 313: the office's own names for kinds of money in and out. */
  route('POST', '/api/staff/finance/kind', finAdmin(async (req, res, s) => json(res, 200, { ok: true, kind: fin.addKind(await readJson(req), s.name), kindList: finKinds() })));
  route('PUT', /^\/api\/staff\/finance\/kind\/(x-[a-z0-9-]+)$/, finAdmin(async (req, res, s, m) => json(res, 200, { ok: true, kind: fin.renameKind(m[1], await readJson(req), s.name), kindList: finKinds() })));
  route('DELETE', /^\/api\/staff\/finance\/kind\/(x-[a-z0-9-]+)$/, finAdmin(async (req, res, s, m) => { const gone = fin.removeKind(m[1], s.name); return json(res, 200, Object.assign({ ok: true }, gone, { kindList: finKinds() })); }));
  route('GET', /^\/api\/staff\/finance\/invoice\/(\d+)$/, finAdmin(async (req, res, s, m, q) =>
    json(res, 200, { ok: true, invoice: fin.invoiceDetail(q.get('company'), m[1]) })));
  route('PUT', /^\/api\/staff\/finance\/invoice\/(\d+)$/, finAdmin(async (req, res, s, m) => {
    const b = await readJson(req);
    return json(res, 200, { ok: true, invoice: fin.updateInvoice(b.company, m[1], b, s.name) });
  }));
  route('POST', /^\/api\/staff\/finance\/invoice\/(\d+)\/cancel$/, finAdmin(async (req, res, s, m) => {
    const b = await readJson(req);
    return json(res, 200, { ok: true, invoice: fin.cancelInvoice(b.company, m[1], s.name) });
  }));
  route('PUT', '/api/staff/finance/settings', finAdmin(async (req, res, s) => {
    const b = await readJson(req);
    return json(res, 200, { ok: true, settings: fin.saveSettings(b.company, b, s.name) });
  }));

  /* An invoice as a page. An administrator opens any; a counsellor opens one
     that belongs to a student they can see. */
  route('GET', /^\/api\/staff\/finance\/invoice\/(\d+)\/print$/, staffOnly(async (req, res, s, m) => {
    /* whoever keeps the books (the accountant is a website-only account), or the student's own counsellor */
    if (!canFinance(s) && s.role === 'editor') return json(res, 403, { error: 'That account is for the website only. It cannot open student records.' });
    if (!fin.ok()) return json(res, 503, { error: 'Finance is not available on this server.' });
    const inv = fin.invoiceRaw(m[1]);
    if (!inv) return json(res, 404, { error: 'No such invoice' });
    if (!canFinance(s) && !(inv.studentId && db.canSee(s, inv.studentId))) return json(res, 403, { error: 'That invoice is not for one of your students.' });
    const body = FIN.invoiceHtml(inv, inv.company, fin.settings()[inv.company]);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    return res.end(body);
  }));
  /* A student's invoices, on their file — the counsellor's side of it. */
  route('GET', /^\/api\/staff\/student\/(\d+)\/invoices$/, caseworkOnly(async (req, res, s, m) => {
    const id = Number(m[1]);
    if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
    if (!fin.ok()) return json(res, 200, { ok: true, orders: [], invoices: [] });
    return json(res, 200, Object.assign({ ok: true }, fin.invoicesOfStudent(id)));
  }));
  route('POST', /^\/api\/staff\/student\/(\d+)\/invoice$/, caseworkOnly(async (req, res, s, m) => {
    const id = Number(m[1]);
    if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
    if (!fin.ok()) return json(res, 503, { error: 'Finance is not available on this server.' });
    const b = await readJson(req);
    const o = b.orderRef ? db.orderByReference(String(b.orderRef)) : null;
    if (b.orderRef && (!o || Number(o.student_id) !== id)) return json(res, 404, { error: 'That order is not on this student’s file.' });
    try {
      /* Patch 311: with no order, the invoice is for an amount the
         counsellor agreed with the student — as many as there are instalments. */
      const invoice = o
        ? fin.createInvoice(fin.companyOfOrderRef(o.reference), { kind: 'student', orderRef: o.reference, amount: b.amount, text: b.text, due: b.due, note: b.note, date: canFinance(s) ? b.date : undefined }, s.name)
        /* (the test of 26 Nov) which company's book, and an earlier date, are
           for whoever keeps the books; a counsellor's invoice is the Indian
           company's, dated today */
        : fin.createInvoice(canFinance(s) && String(b.company || 'IN').toUpperCase() === 'DE' ? 'DE' : 'IN', { kind: 'student', studentId: id, amount: b.amount, text: b.text, taxRate: b.taxRate, due: b.due, note: b.note, date: canFinance(s) ? b.date : undefined }, s.name);
      return json(res, 200, Object.assign({ ok: true, invoice }, fin.invoicesOfStudent(id)));
    } catch (e) {
      if (e && e.code && Number(e.code) >= 400 && Number(e.code) < 500) return json(res, Number(e.code), { error: e.message });
      throw e;
    }
  }));

  /* GET /api/staff/order/:ref → { order, payments, plan } */
  route('GET', /^\/api\/staff\/order\/(GLV-\d+)$/, caseworkOnly(async (req, res, s, m) => {
    const got = orderForStaff(s, m[1], false);
    if (got.error) return json(res, got.code, { error: got.error });
    const row = orderRow(got.order);
    return json(res, 200, { order: row, payments: row.payments, plan: row.plan });
  }));

  /* POST /api/staff/order/:ref/payment {amount, date, method, reference, note} */
  route('POST', /^\/api\/staff\/order\/(GLV-\d+)\/payment$/, caseworkOnly(async (req, res, s, m) => {
    const got = orderForStaff(s, m[1], true);
    if (got.error) return json(res, got.code, { error: got.error });
    const order = got.order;
    if (order.status === 'refunded') return json(res, 409, { error: 'That order was refunded. Make a new order to take money again.' });
    const b = await readJson(req);
    const paise = rupeesToPaise(b.amount);
    if (!(paise > 0)) return json(res, 422, { error: 'An amount in rupees, more than zero.' });
    if (futureDay(b.date)) return json(res, 422, { error: 'The date cannot be in the future.' });
    const owed = MONEY.figures(order).outstandingPaise;
    if (owed <= 0) return json(res, 409, { error: 'It is all paid.' });
    if (paise > owed) return json(res, 422, { error: 'Only ' + inrOf(owed) + ' is outstanding on that order.' });
    const done = takePayment(order, {
      paise, day: cleanDay(b.date), method: cleanMethod(b.method),
      reference: String(b.reference || '').trim().slice(0, 80),
      note: String(b.note || '').trim().slice(0, 400), staff: s,
      partN: Number(b.part || b.n || 0) || null,
    });
    return json(res, 200, { order: orderRow(done.order), payment: paymentShape(done.payment),
      settled: done.settled.map(p => p.n), outstandingPaise: done.outstanding });
  }));

  /* POST /api/staff/order/:ref/part/:n/paid {date, method, reference} — that
     part, in full. The old /part route keeps working below. */
  const partPaid = async (req, res, s, ref, which) => {
    const got = orderForStaff(s, ref, true);
    if (got.error) return json(res, got.code, { error: got.error });
    const order = got.order;
    const plan = planOf(order);
    if (!plan) return json(res, 409, { error: 'That order is not being paid in parts.' });
    const b = await readJson(req);
    const next = PLANS.nextDue(plan);
    if (!next && !which && !b.n) return json(res, 409, { error: 'It is all paid.' });
    const n = Number(which || b.n || 0) || (next || {}).n;
    const part = plan.find(x => Number(x.n) === Number(n));
    if (!part) return json(res, 404, { error: 'No such part' });
    if (part.status === 'paid') return json(res, 409, { error: 'That part is already paid.' });
    if (futureDay(b.date)) return json(res, 422, { error: 'The date cannot be in the future.' });
    const owedOnPart =Number(part.paise || 0) - PLANS.paidOn(part);
    const done = takePayment(order, {
      paise: owedOnPart, day: cleanDay(b.date), method: cleanMethod(b.method),
      reference: String(b.reference || b.note || '').trim().slice(0, 80),
      note: String(b.note || '').trim().slice(0, 400), staff: s, partN: part.n,
    });
    return json(res, 200, {
      order: orderRow(done.order), payment: paymentShape(done.payment),
      /* The old route's shape, kept for the screens that read it. */
      reference: order.reference, status: done.order.status,
      plan: planOf(done.order), outstandingPaise: done.outstanding,
    });
  };
  route('POST', /^\/api\/staff\/order\/(GLV-\d+)\/part\/(\d+)\/paid$/,
    caseworkOnly((req, res, s, m) => partPaid(req, res, s, m[1], Number(m[2]))));

  /* POST /api/staff/order/:ref/refund {amount, date, method, reference, note} */
  route('POST', /^\/api\/staff\/order\/(GLV-\d+)\/refund$/, caseworkOnly(async (req, res, s, m) => {
    const got = orderForStaff(s, m[1], true);
    if (got.error) return json(res, got.code, { error: got.error });
    const order = got.order;
    const b = await readJson(req);
    const paise = rupeesToPaise(b.amount);
    if (!(paise > 0)) return json(res, 422, { error: 'An amount in rupees, more than zero.' });
    if (futureDay(b.date)) return json(res, 422, { error: 'The date cannot be in the future.' });
    const held = MONEY.collected(order);
    if (held <= 0) return json(res, 409, { error: 'Nothing has been received on that order, so there is nothing to refund.' });
    if (paise > held) {
      return json(res, 422, { error: 'Only ' + inrOf(held) + ' has been received on that order.' });
    }
    const done = giveRefund(order, {
      paise, day: cleanDay(b.date), method: cleanMethod(b.method),
      reference: String(b.reference || '').trim().slice(0, 80),
      note: String(b.note || '').trim().slice(0, 400), staff: s,
    });
    return json(res, 200, { order: orderRow(done.order), payment: paymentShape(done.payment),
      refundedPaise: done.refunded, fullyRefunded: done.fullyBack });
  }));

  /*
   * ADM-06: link an order that has no student to one, by hand.
   *
   * GET  /api/staff/order/:ref/link?q=<email or mobile>  → { students:[{id,name,email,phone}] }
   * POST /api/staff/order/:ref/link {studentId}          → { order }
   *
   * Administrators only, and only an order with no student on it — moving an
   * order between two students is a different (and rarer) decision.
   */
  const linkSearch = q => {
    const raw = String(q || '').trim().toLowerCase();
    if (raw.length < 3) return [];
    const digits = tenDigits(raw);
    return db.allAccounts().filter(p => p.role === 'student').filter(p => {
      if (String(p.email || '').toLowerCase().includes(raw)) return true;
      return digits && digits.length >= 6 && tenDigits(p.phone || '').includes(digits);
    }).slice(0, 10).map(p => ({ id: p.id, name: p.name, email: p.email, phone: p.phone || '' }));
  };
  route('GET', /^\/api\/staff\/order\/(GLV-\d+)\/link(?:\?.*)?$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Only an administrator can link an order' });
    const order = db.orderByReference(m[1]);
    if (!order) return json(res, 404, { error: 'No such order' });
    const q = new URL(req.url, 'http://x').searchParams.get('q') || '';
    return json(res, 200, { students: linkSearch(q) });
  }));
  route('POST', /^\/api\/staff\/order\/(GLV-\d+)\/link$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Only an administrator can link an order' });
    const order = db.orderByReference(m[1]);
    if (!order) return json(res, 404, { error: 'No such order' });
    const b = await readJson(req);
    const st = db.studentById(Number(b.studentId));
    if (!st || st.role !== 'student') return json(res, 422, { error: 'Choose a student account.' });
    if (order.student_id && Number(order.student_id) !== Number(st.id)) {
      const cur = db.studentById(Number(order.student_id));
      if (cur && cur.role === 'student') return json(res, 409, { error: 'That order already belongs to ' + cur.name + '.' });
    }
    db.setOrderStudent(order.reference, st.id);
    db.log(s.name, 'linked an order to a student', order.reference + ' → ' + st.email);
    return json(res, 200, { order: orderRow(db.orderByReference(order.reference)) });
  }));

  /*
   * POST /api/staff/student/:id/order {packageId | services:[{id,level}], note, method?, payIn?}
   *
   * An order made on a student's file by the office — the counsellor agreed
   * it on the phone and will collect. Built exactly as the checkout builds
   * one (same basket, same schedule), status `owing`, no gateway, no
   * receipt email until money moves.
   */
  route('POST', /^\/api\/staff\/student\/(\d+)\/order$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Only an administrator can make an order' });
    const id = Number(m[1]);
    const st = db.studentById(id);
    if (!st || st.role !== 'student') return json(res, 404, { error: 'No such student' });
    const b = await readJson(req);
    /* Patch 177 (item 18): the office may quote an "on request" service. */
    const basket0 = basketFrom(b, { quote: true });
    if (basket0.error) return json(res, basket0.code, { error: basket0.error });
    /* FIX (3 Nov e2e run): an order the office raises on a student's file
       was always an Indian sale — GST on the receipt and in the Money
       screen's GST figure — whoever the student was. A Nepali student's
       insurance quote read "GST @ 18%" on their dashboard. The same rule as
       the checkout, read off where the student lives (their profile, or a
       residence the office sends): abroad is an export (no GST); an EU
       resident pays the price plus VAT, as at the checkout. */
    const residence = (() => {
      const said = String(b.residence || '').trim().toUpperCase();
      if (/^[A-Z]{2}$/.test(said) && ISO_COUNTRIES.byCode(said)) return said;
      let prof = {};
      try { prof = db.getProfile(id) || {}; } catch (e) { prof = {}; }
      const ac = String(prof.addr_country || '').trim();
      if (/^[A-Za-z]{2}$/.test(ac) && ISO_COUNTRIES.byCode(ac.toUpperCase())) return ac.toUpperCase();
      const byName = ac ? ISO_COUNTRIES.byName(ac) : null;
      return byName ? byName.code : 'IN';
    })();
    const exportSale = residence !== 'IN';
    const vatOn = euVatSettings();
    const vat = exportSale && vatOn.on && EU27.has(residence) ? { rate: Number(vatOn.rate) || 19 } : null;
    const basket = vat ? withVat(basket0, vat.rate) : basket0;
    const placed = placeOrder({
      basket, name: st.name, email: st.email, phone: st.phone || '',
      studentId: st.id, status: 'owing', payIn: b.payIn,
      accepted: {
        at: new Date().toISOString(), ip: clientIp(req), agent: 'office',
        name: st.name, email: st.email, line: acceptanceLine(basket.pkg),
        by: s.name, note: String(b.note || '').trim().slice(0, 400),
      },
    });
    if (exportSale) {
      try { db.setOrderTaxMode(placed.reference, vat ? 'eu-vat-' + vat.rate : 'export'); } catch (e) { /* the order stands */ }
      try {
        const cur0 = payCurrencies().includes(GEO.currencyFor(residence)) ? GEO.currencyFor(residence) : 'USD';
        const loc0 = cur0 !== 'INR' ? inCurrency(placed.gross, cur0) : null;
        if (db.setOrderLocal) db.setOrderLocal(placed.reference, loc0 ? loc0.currency : 'INR', loc0 ? loc0.amountMinor : placed.gross, residence);
      } catch (e) { /* the receipt still says export */ }
    }
    db.log(s.name, 'created an order', placed.reference + ' — ' + placed.label + ', '
      + inrOf(placed.gross) + ' for ' + st.email
      + (placed.plan ? ', in ' + placed.plan.length + ' parts' : '')
      + (b.note ? ' — ' + String(b.note).trim().slice(0, 120) : '')
      + ' (created by ' + s.name + ')');
    /* The universities a package promises are owed from the moment the order
       exists, as at the checkout. */
    let matched = { owed: 0, added: 0 };
    try { matched = deliverMatches(st); } catch (e) { /* the order stands */ }
    try { TASKS.syncTasks(db, st); } catch (e) { /* likewise */ }
    tellStudentMoney(placed.order, 'Your order ' + placed.reference + ' — ' + placed.label
      + ' (' + inrOf(placed.gross) + ') — is on your file. '
      + (placed.plan ? inrOf(placed.plan[0].paise) + ' to start; your counsellor will take it.'
        : 'Your counsellor will take the payment.'));
    return json(res, 200, { order: orderRow(db.orderByReference(placed.reference) || placed.order), matched, exportSale, vatRate: vat ? vat.rate : 0 });
  }));

  /* ------------------------------------------------- reading the room */
  /*
   * Every conversation, and how long it has been waiting.
   *
   * "Admin should be able to see all the chats, everything related to the
   * student. In case a counsellor is not writing messages correctly he should
   * be able to guide him."
   *
   * An administrator could already open any student's file — one at a time,
   * having first guessed which one to open. That is not oversight. This is the
   * list: who is talking to whom, what was said last, and which conversations
   * have somebody sitting at the other end of them waiting.
   */
  route('GET', '/api/staff/conversations', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const people = peopleMap();
    const now = Date.now();

    const rows = db.allStudents().map(st => {
      const msgs = db.getMessages(st.id);
      const last = msgs[msgs.length - 1] || null;
      const waiting = ALERTS.waitingSince(msgs);
      const c = st.counsellor_id ? people.get(Number(st.counsellor_id)) : null;
      const notes = db.staffNotes(st.id);
      return {
        id: st.id, name: st.name, email: st.email,
        counsellor: c ? { id: c.id, name: c.name } : null,
        messages: msgs.length,
        /* Who spoke last is the whole of it: a thread where we spoke last is
           not waiting on anybody, whatever its age. */
        lastFrom: last ? (last.sender === 'me' ? 'student' : 'us') : '',
        lastBody: last ? String(last.body || '').slice(0, 140) : '',
        lastAt: last ? last.created_at : '',
        waitingSince: waiting || '',
        waitingHours: waiting ? Math.floor((now - new Date(waiting).getTime()) / 36e5) : 0,
        /* How much of the talking each side has done. A counsellor whose
           thread is nine messages from the student and one from them is not
           having a conversation. */
        fromUs: msgs.filter(m => m.sender === 'them').length,
        fromThem: msgs.filter(m => m.sender === 'me').length,
        guidance: notes.length,
        guidanceUnread: notes.filter(n => !n.seen).length,
      };
    });

    /* Every student, including the ones nobody has said a word to.
     *
     * This used to end `.filter(r => r.messages > 0)`, on the reasoning that a
     * thread with no messages is not a conversation. True, and exactly
     * backwards for the person reading this screen: a student who has been on
     * the books a week with silence on the file is the most urgent row here,
     * and filtering them out made them the only row an administrator could
     * never see. Two students, no messages, an empty screen, and no way to
     * tell that from "everything is answered".
     *
     * They sort to the top for the same reason. */
    rows.sort((a, b) =>
      (b.messages === 0) - (a.messages === 0)
      || b.waitingHours - a.waitingHours
      || String(b.lastAt).localeCompare(String(a.lastAt)));

    return json(res, 200, {
      conversations: rows,
      counsellors: db.activeCaseworkers().map(c => ({ id: c.id, name: c.name })),
      summary: {
        total: rows.length,
        waiting: rows.filter(r => !!r.waitingSince).length,
        /* Patch 336: SLA clocks off — a reply owed is waiting, never late. */
        late: SLASW.isOn() ? rows.filter(r => r.waitingHours >= 24).length : 0,
        /* Its own number, because it is its own problem. A student nobody has
           spoken to is not a slow reply — it is a student nobody has started. */
        silent: rows.filter(r => r.messages === 0).length,
        /* Per counsellor, because "this counsellor has nine students waiting"
           is the sentence an administrator is looking for. */
        byCounsellor: Object.values(rows.reduce((m, r) => {
          const k = r.counsellor ? String(r.counsellor.id) : 'none';
          if (!m[k]) {
            m[k] = { id: r.counsellor ? r.counsellor.id : null,
              name: r.counsellor ? r.counsellor.name : 'Nobody assigned',
              threads: 0, late: 0, fromUs: 0, fromThem: 0 };
          }
          m[k].threads++;
          m[k].fromUs += r.fromUs;
          m[k].fromThem += r.fromThem;
          if (r.waitingHours >= 24 && SLASW.isOn()) m[k].late++;
          return m;
        }, {})).sort((a, b) => b.late - a.late || b.threads - a.threads),
      },
    });
  }));

  /*
   * A word to the counsellor, about this student, that the student never sees.
   *
   * It is a separate table rather than a message with a different sender,
   * because "remember to filter this one out" is a rule that gets forgotten
   * exactly once — and the thing that leaks is a manager telling somebody
   * their tone was wrong.
   */
  route('POST', /^\/api\/staff\/student\/(\d+)\/guide$/,
    caseworkOnly(async (req, res, s, m) => {
      if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
      const id = Number(m[1]);
      const st = db.studentById(id);
      if (!st) return json(res, 404, { error: 'No such student' });
      const b = await readJson(req);
      const body = typeof b.body === 'string' ? b.body.trim().slice(0, 2000) : '';
      if (!body) return json(res, 422, { error: 'Nothing to say' });
      /* A question is a note that stays open until somebody answers it. The
         office picks which it is sending; the default is the old one-way
         note, so nothing that already called this route changed behaviour. */
      const kind = String(b.kind) === 'question' ? 'question' : 'note';
      let taskId = null;
      if (b.taskId != null && b.taskId !== '') {
        const t = db.getTask(Number(b.taskId));
        /* A question tied to somebody else's task would put the answer on the
           wrong file. */
        if (!t || Number(t.student_id) !== id) {
          return json(res, 422, { error: 'That task is not on this student’s file' });
        }
        taskId = t.id;
      }
      if (!st.counsellor_id) {
        return json(res, 409, {
          error: 'Nobody is looking after ' + st.name + ' yet, so there is nobody to tell. '
               + 'Assign a counsellor first.',
        });
      }
      db.addStaffNote(id, s.id, st.counsellor_id, body, { kind, taskId });
      db.log(s.name, kind === 'question' ? 'asked a counsellor' : 'guided a counsellor',
        (db.studentById(st.counsellor_id) || {}).name + ' — about ' + st.name);
      /* Straight to their screen if they are on it. A note about a
         conversation that arrives after the conversation is over is a note
         about nothing. */
      live.toStaff(st.counsellor_id, 'guidance', { studentId: id, studentName: st.name });
      /* And out of the building if they are not looking at it. "Admin should
         be able to send message to the counsellors who is working on file
         saying there is this much delay or task has to be completed by so and
         so time" — a note that waits for the next login is not that. */
      const c = db.studentById(st.counsellor_id);
      if (c && c.email && !live.isOnline('staff', c.id)) {
        if (push) {
          push.toStaff(c.id, {
            title: s.name + ' about ' + st.name,
            body: body.slice(0, 120),
            url: (siteUrl || '') + '/counsellor?student=' + id,
            tag: 'guide-' + id,
          }).catch(() => {});
        }
        notify.notify({
          to: c.email, phone: c.phone,
          email: EMAILS.staffChase({
            toName: c.name, fromName: s.name, studentName: st.name, body, siteUrl,
          }),
          whatsapp: { text: 'Glovels — ' + s.name + ' about ' + st.name + ': "' + body.slice(0, 120) + '"' },
        }).catch(() => {});
      }
      return json(res, 200, { notes: db.staffNotes(id).map(guideShape) });
    }));

  const guideShape = n => ({
    id: n.id, body: n.body, at: n.created_at, seen: !!n.seen,
    from: (db.studentById(n.from_id) || {}).name || 'An administrator',
    /* 'note' is the old one-way word. 'question' expects a reply and stays
       visibly open until it gets one; 'answer' is that reply. */
    kind: String(n.kind || 'note'),
    parentId: n.parent_id || null,
    taskId: n.task_id || null,
    /* What the question was about, resolved, so neither screen has to look
       it up — and so a question survives the task being renamed. */
    about: (() => {
      if (!n.task_id) return '';
      try { const t = db.getTask(n.task_id); return t ? t.title : ''; } catch (e) { return ''; }
    })(),
    answered: n.answered_at || '',
  });

  /* What has been said to me, and marking it read. A counsellor opening the
     student's file has seen it. */
  route('GET', /^\/api\/staff\/student\/(\d+)\/guidance$/,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
      const notes = db.staffNotes(id);
      if (s.role !== 'admin') db.markStaffNotesSeen(id, s.id);
      return json(res, 200, { notes: notes.map(guideShape) });
    }));

  /*
   * ============================================================== tasks ===
   *
   * "We assign a student to a counsellor. There are a list of tasks —
   *  confirming the shortlisted university, application processing, LOR, SOP,
   *  visa filing. Everything has a date and by when it has to be completed.
   *  We need to track all the tasks and make sure these are completed on
   *  time."
   *
   * The rules — which tasks exist and how their dates are worked out — are in
   * server/tasks.js. This is only the doors onto them.
   *
   * Who may touch what: an administrator sees and changes everything; a
   * counsellor sees and changes the files assigned to them, and may not
   * reassign a task to somebody else, because "this was never mine" is the
   * one move that makes the board stop meaning anything.
   */

  /*
   * A real string, not whatever String() makes of the thing that arrived.
   *
   * `String({})` is "[object Object]" and `String(['done'])` is "done" — so
   * an object became a task titled "[object Object]", and a one-element
   * array walked straight through the status whitelist. Every one of these
   * fields is a string or it is not acceptable.
   */
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : null);

  /*
   * A real calendar day, not merely ten characters shaped like one.
   *
   * `^\d{4}-\d{2}-\d{2}$` accepts 2026-13-45, and a task dated that can
   * never be late: every comparison against it is meaningless, so it is
   * never chased, never breaches, and never appears on the late list. A task
   * that silently cannot be tracked is the precise failure this whole
   * feature exists to prevent, so the date is parsed and checked to be the
   * day it claims to be.
   */
  const day = v => {
    const t = str(v, 10);
    if (!t || !/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
    const d = new Date(t + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === t ? t : null;
  };

  /* A staff member who exists, or null. An unchecked ownerId put phantom
     people on the scoreboard — `true` became id 1, which is somebody. */
  const ownerOrNull = v => {
    if (v == null || v === '') return { ok: true, id: null };
    if (typeof v !== 'number' && typeof v !== 'string') return { ok: false };
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) return { ok: false };
    const who = db.studentById(n);
    if (!who || !STAFF_ROLES.includes(String(who.role))) return { ok: false };
    return { ok: true, id: n };
  };

  /** The row as every screen wants it: the numbers resolved into names. */
  const taskShape = (t, now) => {
    const st = db.studentById(t.student_id) || {};
    const owner = TASKS.ownerOf(db, t);
    const late = TASKS.lateness(t, now);
    return {
      id: t.id,
      studentId: t.student_id, student: st.name || 'Unknown',
      key: t.task_key, title: t.title, progId: t.prog_id || '',
      due: t.due_at || '', basis: t.due_basis,
      status: t.status, note: t.note || '', source: t.source,
      ownerId: owner, owner: owner ? ((db.studentById(owner) || {}).name || '') : '',
      /* Days past the date. Negative is still to come, null is nothing owed. */
      over: late,
      done: t.done_at ? String(t.done_at).slice(0, 10) : '',
      doneBy: t.done_by ? ((db.studentById(t.done_by) || {}).name || '') : '',
      told: !!t.breached_at,
      /* CNS-01: done because the applications are past it, not ticked. */
      derived: !!t.derived, why: t.derivedWhy || '',
      /* Round 177 (item 3): overtaken by the applications, not backed by the file. */
      waitingOn: t.waitingOn || '',
      /* N17-01: why "done" is refused right now ('' when it is not). */
      lock: TASKS.CLOSED.has(String(t.status)) ? ''
        : (() => { try { return TASKS.doneBlock(db, st, t); } catch (e) { return ''; } })(),
    };
  };

  /* How each counsellor is doing, which is the number the owner actually
     asked for: "we need to help admin to identify, track and make sure
     counsellor completes the tasks". On-time is finished on or before the
     date; a task still open and past its date counts against them, because
     the alternative is a scoreboard you improve by never closing anything. */
  function scoreboard(rows, now) {
    const by = new Map();
    rows.forEach(t => {
      /* CNS-01: a step the applications overtook is neither owed by anybody
         nor credited to anybody — nobody ticked it. */
      if (t.derived) return;
      const id = TASKS.ownerOf(db, t);
      const k = id == null ? 'none' : String(id);
      if (!by.has(k)) {
        by.set(k, {
          id: id, name: id ? ((db.studentById(id) || {}).name || '') : 'Nobody',
          total: 0, done: 0, onTime: 0, late: 0, open: 0,
        });
      }
      const r = by.get(k);
      r.total += 1;
      if (String(t.status) === 'done') {
        r.done += 1;
        const on = t.due_at && t.done_at
          ? String(t.done_at).slice(0, 10) <= String(t.due_at).slice(0, 10) : true;
        if (on) r.onTime += 1;
      } else if (String(t.status) !== 'dropped') {
        r.open += 1;
        if ((TASKS.lateness(t, now) || -1) >= 0) r.late += 1;
      }
    });
    return [...by.values()].map(r => Object.assign(r, {
      /* Out of the work that has actually been closed. A counsellor three
         weeks into a file has no percentage yet, and inventing one from
         nothing is how a board loses its readers. */
      /* Patch 336: with the SLA clocks off nothing is judged on time or late. */
      percent: r.done && SLASW.isOn() ? Math.round((r.onTime / r.done) * 100) : null,
    })).sort((a, b) => b.late - a.late || b.open - a.open);
  }

  /*
   * Patch 198 (owner, 31 Oct 2026): THE COMMAND CENTRE.
   *
   * "I want to clearly know the status of the students waiting for a
   *  counsellor, for universities, for visa processing, for university
   *  confirmations, any private university application, any open messages to
   *  address, any counsellor not owning and taking a long time — having SLAs
   *  for each task."
   *
   * One answer, computed here, so the screen only draws it. Every queue says
   * how many are in it, how many are past their SLA, how many are close, and
   * the oldest — and lists the students, worst first. Built from the same
   * tasks, messages, documents and leads every other screen reads; nothing
   * here is a second copy of the truth.
   *
   * Admins see everybody. A counsellor sees their own students (and the
   * leads that are theirs or nobody's), so the same screen works as "my day".
   */
  const COMMAND_SLA_DEFAULT = {
    counsellor: 24,    // hours a paying student may wait to be given a counsellor
    messages: 24,      // hours a student's message may wait for a reply
    docs: 48,          // hours an uploaded document may wait to be checked
    leads: 24,         // hours a new lead may wait for a first call
  };
  /* Patch 336: the office's SLA switch reads this database. */
  SLASW.bind(db);
  /* Patch 201: the office sets these (Command centre → SLAs). */
  const commandSlaOf = () => {
    let saved = {};
    try { saved = db.content('commandSla') || {}; } catch (e) { saved = {}; }
    const out = {};
    Object.keys(COMMAND_SLA_DEFAULT).forEach(k => {
      const n = Number(saved[k]);
      out[k] = Number.isFinite(n) && n >= 1 && n <= 24 * 60 ? Math.round(n) : COMMAND_SLA_DEFAULT[k];
    });
    return out;
  };
  const COMMAND_QUEUES = [
    { key: 'counsellor', label: 'Waiting for a counsellor', group: 'start', sla: '24 h' },
    { key: 'welcome', label: 'Welcome call', group: 'start', tasks: ['welcome'] },
    { key: 'messages', label: 'Students waiting for a reply', group: 'start', sla: '24 h' },
    { key: 'leads', label: 'New leads nobody has called', group: 'start', sla: '24 h' },
    { key: 'docs', label: 'Documents to check', group: 'file', sla: '48 h' },
    { key: 'profile', label: 'Profile and documents', group: 'file', tasks: ['profile'] },
    { key: 'shortlist', label: 'University shortlist', group: 'file', tasks: ['shortlist'] },
    { key: 'writing', label: 'SOP and LOR', group: 'file', tasks: ['sop', 'lor'] },
    { key: 'private', label: 'Private university applications', group: 'apply', tasks: ['submit'], only: 'private' },
    { key: 'public', label: 'Public university applications', group: 'apply', tasks: ['submit', 'appdocs'], only: 'public' },
    { key: 'decisions', label: 'Waiting on university decisions', group: 'apply', tasks: ['offer'] },
    { key: 'visa', label: 'Visa processing', group: 'visa', tasks: ['visadocs', 'visa', 'visadecision'] },
    { key: 'departure', label: 'Pre-departure', group: 'visa', tasks: ['predeparture'] },
    { key: 'services', label: 'Services and extra work', group: 'visa', tasks: ['*'] },
  ];
  const TEMPLATE_KEYS = new Set(COMMAND_QUEUES.reduce((a, q) => a.concat(q.tasks || []), []).filter(k => k !== '*'));

  /* Patch 291: hoisted from the command centre so the student's own file
     reads the same counts — "3 / 5 applied" is one sum, wherever it is shown. */
  function appsSummaryOf(sid) {
    let list = [], rows = [];
    try { list = db.getShortlist(sid) || []; } catch (e) { list = []; }
    try { rows = db.getApplications(sid) || []; } catch (e) { rows = []; }
    const by = new Map(rows.map(r => [String(r.prog_id), r]));
    const items = list
      .filter(r => String(r.added_by) !== 'student' || by.has(String(r.prog_id)))
      .map(r => {
        const app = by.get(String(r.prog_id)) || null;
        const stage = app ? APPS.cleanStage(app.stage) : -1;
        const applied = stage >= SENT_AT;
        const oc = APPS.outcomeOf(app ? app.outcome : '');
        return {
          university: r.university || '', program: r.program || '',
          isPublic: !!r.is_public, applied,
          stage: stage < 0 ? 'Not started' : stageName(stage),
          outcome: applied ? oc.k : '', outcomeName: applied ? oc.n : '',
          tone: applied ? (oc.tone || '') : '',
          waiting: applied && !!oc.open,
          at: app ? (app.updated_at || '') : '',
        };
      });
    const sum = {
      listed: items.length,
      applied: items.filter(x => x.applied).length,
      waiting: items.filter(x => x.waiting).length,
      offers: items.filter(x => x.applied && APPS.hadOffer(x.outcome)).length,
      items: items.sort((x, y) => (y.applied - x.applied) || x.university.localeCompare(y.university)).slice(0, 20),
    };
    sum.pending = sum.listed - sum.applied;
    return sum;
  }

  const PEND_WITH = { student: 'Student', counsellor: 'Counsellor', university: 'University', consulate: 'Consulate', office: 'Office' };
  const listSaid = (names, n) => names.slice(0, n).join(', ') + (names.length > n ? ' and ' + (names.length - n) + ' more' : '');
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  /* Whose move a file is, and what for. `nextTask` is the file's next open
     step and `apps` its applications summary, when the caller has them. */
  function pendingOfFile(st, now, nextTask, apps) {
    const sid = Number(st.id);
    let ph = null, F = null;
    try { ph = TASKS.phaseOf(db, st, now); } catch (e) { ph = null; }
    try { F = TASKS.factsOf(db, st); } catch (e) { F = null; }
    const A = apps || appsSummaryOf(sid);
    const stage = ph ? (ph.short || ph.label || '') : '';
    const say = (who, what) => ({ with: who, withLabel: PEND_WITH[who], what, stage, key: ph ? ph.key : '' });
    if (!db.liveCounsellorOf(st)) return say('office', 'No counsellor is assigned to this file');
    const key = ph ? ph.key : '';
    const docs = (F && F.docs && F.docs.docs) || [];
    const toCheck = docs.filter(d => d.status === 'wait');
    const toSend = docs.filter(d => d.status === 'none' || d.status === 'rescan');
    if (key === 'enrolled') return say('counsellor', 'Welcome call to make and the file to open');
    if (key === 'profile') {
      const exc = F && F.docException && F.docException.profile;
      /* What the office can do today comes first; what it is waiting for follows. */
      if (toCheck.length) {
        return say('counsellor', plural(toCheck.length, 'document', 'documents') + ' uploaded and waiting to be checked: ' + listSaid(toCheck.map(d => d.name), 4)
          + (toSend.length ? ' (and ' + toSend.length + ' still to come from the student)' : ''));
      }
      if (toSend.length && !exc) {
        return say('student', plural(toSend.length, 'required document', 'required documents') + ' to upload: ' + listSaid(toSend.map(d => d.name), 5));
      }
      return say('counsellor', 'Documents are in — the step “Profile completed and documents collected” is to be closed');
    }
    if (key === 'shortlist') {
      return A.listed ? say('counsellor', 'Shortlist of ' + A.listed + ' to confirm with the student')
        : say('counsellor', 'Shortlist to prepare — nothing is on the list yet');
    }
    if (key === 'writing') return say('counsellor', 'SOP and LOR to finish and approve');
    if (key === 'applying' || key === 'offers') {
      const todo = A.items.filter(x => !x.applied), wait = A.items.filter(x => x.waiting);
      if (!A.listed) return say('counsellor', 'No university is on the shortlist to apply to');
      if (todo.length) {
        return say('counsellor', plural(A.pending, 'application', 'applications') + ' still to submit (' + A.applied + ' of ' + A.listed + ' applied): '
          + listSaid(todo.map(x => x.university), 3));
      }
      if (wait.length) return say('university', 'Decision awaited from ' + listSaid(wait.map(x => x.university), 3)
        + ' (' + A.applied + ' of ' + A.listed + ' applied)');
      if (A.offers) return say('student', plural(A.offers, 'offer', 'offers') + ' in — the student is to choose and accept');
      return say('counsellor', 'Every application has an answer and none is an offer — the next step is to be agreed');
    }
    if (key === 'visa') {
      const V = (F && F.visaDocs) || { ok: 0, of: 0, docs: [] };
      const vCheck = (V.docs || []).filter(d => d.status === 'wait');
      const vSend = (V.docs || []).filter(d => d.status === 'none' || d.status === 'rescan');
      const dec = F && F.visa ? F.visa.decision : '';
      if (dec === 'granted') return say(F.visa.travelDate ? 'counsellor' : 'student',
        F.visa.travelDate ? 'Visa granted — pre-departure steps to finish' : 'Visa granted — travel date to come from the student');
      if (dec === 'more') return say('student', 'The consulate has asked for more documents');
      if (dec === 'refused') return say('counsellor', 'Visa refused — the next step is to be agreed with the student');
      if (vCheck.length) return say('counsellor', plural(vCheck.length, 'visa document', 'visa documents') + ' waiting to be checked');
      if (vSend.length) return say('student', plural(vSend.length, 'visa document', 'visa documents') + ' to upload: ' + listSaid(vSend.map(d => d.name), 5));
      const nt = nextTask || null;
      return nt && String(nt.task_key) !== 'visadecision' ? say('counsellor', 'Visa file complete — ' + nt.title)
        : say('consulate', 'Visa application filed — decision awaited');
    }
    const nt = nextTask || null;
    return nt ? say('counsellor', 'Next step: ' + nt.title) : say('counsellor', 'Nothing is open on this file');
  }

  /*
   * Patch 291: WHERE ONE STUDENT STANDS, stage by stage, for the top of their
   * file. Owner, 24 Nov: "when we open the student file it should clearly
   * show the student status like application process, visa etc. In the
   * application process, how many completed and how many pending."
   *
   * Six stages, each with a figure and a line: welcome call, documents,
   * shortlist, SOP and LOR, applications, visa. `state` is done / now / todo by
   * where the journey has got to; the figures are read from the file itself
   * (the same sums the command centre shows), so a stage that is ahead of the
   * journey — an application sent before the documents were complete — still
   * shows what is true.
   */
  function standingOf(st, now) {
    const sid = Number(st.id);
    const A = appsSummaryOf(sid);
    let ph = null, F = null, T = null;
    try { ph = TASKS.phaseOf(db, st, now); } catch (e) { ph = null; }
    try { F = TASKS.factsOf(db, st); } catch (e) { F = null; }
    try { T = TASKS.timeline(db, st, now); } catch (e) { T = null; }
    const steps = (T && T.steps) || [];
    const stepOf = k => steps.find(x => x.key === k) || null;
    const order = TASKS.PHASES.map(p => p.key);
    const at = ph ? (ph.finished ? order.length : order.indexOf(ph.key)) : -1;
    const stateOf = (from, to) => (at > to ? 'done' : at >= from ? 'now' : 'todo');
    const R = (F && F.docs) || { ok: 0, of: 10, docs: [] };
    const V = (F && F.visaDocs) || { ok: 0, of: 6, docs: [] };
    const visa = (F && F.visa) || { decision: '', travelDate: '' };
    const miss = (R.docs || []).filter(d => d.status !== 'ok');
    const exc = F && F.docException && F.docException.profile;
    const wel = stepOf('welcome');
    const doc = k => (R.docs || []).find(d => d.key === k) || { status: 'none', word: 'Not uploaded' };
    const sop = doc('sop'), lor = doc('lor');
    const rejected = A.items.filter(x => x.applied && x.outcome === 'rejected').length;
    const visaSaid = { granted: 'Granted', refused: 'Refused', more: 'More documents asked' };
    const stages = [
      { key: 'welcome', label: 'Welcome call', state: stateOf(0, 0),
        big: wel && wel.state === 'done' ? 'Done' : 'To do',
        small: wel && wel.state === 'done' ? (wel.doneAt ? 'on ' + wel.doneAt : 'File opened')
          : wel && wel.overdue ? wel.over + (wel.over === 1 ? ' day' : ' days') + ' overdue' : 'Not made yet' },
      { key: 'documents', label: 'Documents', state: stateOf(1, 1),
        big: R.ok + ' / ' + R.of,
        small: !miss.length ? 'All required documents verified'
          : (exc ? 'Moved forward by exceptional approval \u2014 ' : '') + plural(miss.length, 'missing', 'missing') + ': ' + listSaid(miss.map(d => d.name), 3) },
      { key: 'shortlist', label: 'Shortlist', state: stateOf(2, 2),
        big: String(A.listed),
        small: A.listed ? (A.listed === 1 ? 'university' : 'universities') + ' shortlisted' : 'Nothing shortlisted yet' },
      { key: 'writing', label: 'SOP and LOR', state: stateOf(3, 3),
        big: [sop, lor].filter(d => d.status === 'ok').length + ' / 2',
        small: 'SOP: ' + String(sop.word || '').toLowerCase() + ' \u00b7 LOR: ' + String(lor.word || '').toLowerCase() },
      { key: 'applications', label: 'Applications', state: stateOf(4, 5),
        big: A.applied + ' / ' + A.listed,
        small: !A.listed ? 'No university to apply to yet'
          : ['applied', A.pending ? A.pending + ' pending' : '', A.waiting ? A.waiting + ' waiting to hear' : '',
             A.offers ? plural(A.offers, 'offer', 'offers') : '', rejected ? rejected + ' rejected' : ''].filter(Boolean).join(' \u00b7 ') },
      { key: 'visa', label: 'Visa', state: stateOf(6, 6),
        big: visaSaid[visa.decision] || (V.ok + ' / ' + V.of),
        small: visa.decision === 'granted' ? (visa.travelDate ? 'Travelling ' + visa.travelDate : 'Travel date not set')
          : visa.decision ? 'Visa documents ' + V.ok + ' of ' + V.of + ' verified'
          : 'visa documents verified' + (at >= 6 ? '' : ' \u00b7 not started') },
    ];
    let pending = null;
    try { pending = pendingOfFile(st, now, T && T.current ? { title: T.current.title, task_key: T.current.key } : null, A); } catch (e) { pending = null; }
    return { stage: ph ? ph.label : '', key: ph ? ph.key : '', stages, pending, apps: A };
  }

  function commandCentre(s, now, want) {
    const H = 36e5;
    const SLA_ON = SLASW.isOn();
    const COMMAND_SLA = commandSlaOf();
    const admin = s.role === 'admin';
    const people = peopleMap();
    const nameOf = id => (id && people.get(Number(id))) ? people.get(Number(id)).name : '';
    const files = (db.allStudents() || []).filter(st => st.role === 'student' && db.openFile(st)
      && (admin || db.canSee(s, Number(st.id))));
    const fileIds = new Set(files.map(st => Number(st.id)));
    const byId = new Map(files.map(st => [Number(st.id), st]));
    const counsellorOf = st => { const c = db.liveCounsellorOf(st); return c ? { id: c.id, name: c.name } : null; };
    const hoursSince = at => (at ? Math.max(0, Math.floor((now - new Date(at).getTime()) / H)) : 0);
    /* state: late (past the SLA), soon (within the last quarter of it, or due
       in two days), ok. `over` is in hours for the clock queues and in days
       for task queues — the row says which. */
    const clockRow = (st, what, at, slaH, extra) => {
      const h = hoursSince(at);
      return Object.assign({
        studentId: st ? st.id : null, student: st ? st.name : '',
        counsellor: st ? counsellorOf(st) : null, what, since: at || '',
        ageHours: h, slaHours: slaH, overHours: h - slaH,
        /* Patch 336: SLA clocks off — waiting, but never late or close. */
        state: !SLA_ON ? 'ok' : h > slaH ? 'late' : h >= slaH * 0.75 ? 'soon' : 'ok',
      }, extra || {});
    };
    const out = {};
    COMMAND_QUEUES.forEach(q => { out[q.key] = []; });

    /* Waiting for a counsellor: an open file with work on it and nobody live
       holding it. */
    let tasksAll = [];
    try { tasksAll = TASKS.effectiveAll(db, db.allTasks(), now); } catch (e) { tasksAll = []; }
    const withWork = new Set(tasksAll.filter(t => String(t.status) !== 'dropped').map(t => Number(t.student_id)));
    files.forEach(st => {
      if (!withWork.has(Number(st.id))) return;
      if (counsellorOf(st)) return;
      out.counsellor.push(clockRow(st, 'No counsellor assigned', st.created_at, COMMAND_SLA.counsellor));
    });

    /* Messages a student is waiting on. */
    files.forEach(st => {
      let msgs = [];
      try { msgs = db.getMessages(st.id) || []; } catch (e) { msgs = []; }
      const since = ALERTS.waitingSince(msgs);
      if (!since) return;
      const last = msgs[msgs.length - 1] || {};
      out.messages.push(clockRow(st, String(last.body || 'A message').slice(0, 90), since, COMMAND_SLA.messages));
    });

    /* Documents uploaded and not yet looked at — the oldest one per student. */
    files.forEach(st => {
      let docs = [];
      try { docs = (db.getDocuments(st.id) || []).filter(d => String(d.status) === 'wait'); } catch (e) { docs = []; }
      if (!docs.length) return;
      const oldest = docs.map(d => d.uploaded_at).sort()[0];
      /* Patch 288: WHICH document. "1 document to check" sent the admin into a
         file of twelve to find the one still in review (owner, 24 Nov: "when
         I click open file I don't see one doc to check"). The row names each
         one, and the link opens the file on it. */
      const keys = [...new Set(docs.map(d => String(d.doc_key)))];
      const named = keys.map(k => { let n = k; try { n = DOCSLOTS.nameOf(k) || k; } catch (e) { n = k; } return n.charAt(0).toUpperCase() + n.slice(1); });
      out.docs.push(clockRow(st, docs.length + (docs.length === 1 ? ' document' : ' documents') + ' to check: '
        + named.slice(0, 4).join(', ') + (named.length > 4 ? ' and ' + (named.length - 4) + ' more' : ''),
        oldest, COMMAND_SLA.docs, { count: docs.length, docKey: keys[0] }));
    });

    /* Leads nobody has called: new, no follow-up, not the office's own tests. */
    /* FIX (3 Nov e2e run): ONE clock for a new lead. This queue timed leads
       on its own 24-hour SLA while the "Leads waiting" tile above it (the
       lead watch, patch 221) timed the same leads on the office's 15-minute
       first-response SLA — so the board said "4 past the 15-minute SLA" and
       "4 on time" about the same four people. The queue now reads the lead
       watch's clock (minutes, office hours honoured) and says so. */
    const LS = LW ? LW.settings() : null;
    const minsSaid = m => (m >= 120 ? Math.round(m / 60) + ' h' : Math.round(m) + ' min');
    try {
      const counts = db.leadNoteCounts();
      const internal = db.internalEnquiryTest();
      leadBook(s).forEach(e => {
        const l = leadShape(e, counts, people, internal);
        if (l.internal || l.followUps || (l.status && l.status !== 'new')) return;
        const row = Object.assign(clockRow(null, (l.name || 'Somebody') + (l.note ? ' — ' + String(l.note).slice(0, 70) : ''),
          l.at, COMMAND_SLA.leads), { leadId: l.id, student: l.name || '', source: l.source || 'website',
          how: l.how, wants: l.wants || '',
          counsellor: l.ownerId ? { id: l.ownerId, name: l.owner } : null });
        if (LS) {
          const mins = LW.waitMins(l.at, now, LS);
          const over = mins - LS.firstMins;
          Object.assign(row, {
            ageMins: mins, slaMins: LS.firstMins, overMins: over,
            ageHours: mins / 60, slaHours: LS.firstMins / 60, overHours: over / 60,
            state: !SLA_ON ? 'ok' : mins > LS.firstMins ? 'late' : mins * 2 >= LS.firstMins ? 'soon' : 'ok',
            timer: !SLA_ON ? { big: minsSaid(mins) + ' waiting', small: 'came in ' + minsSaid(mins) + ' ago' }
              : over > 0
              ? { big: minsSaid(mins) + ' waiting', small: minsSaid(over) + ' past the ' + LS.firstMins + '-minute SLA' }
              : { big: minsSaid(mins) + ' waiting', small: minsSaid(-over) + ' left of ' + LS.firstMins + ' min' },
          });
        }
        out.leads.push(row);
      });
    } catch (e) { /* the rest of the board still stands */ }

    /* Patch 285: "3 / 5 applied" — and which. The board said a student was
       "waiting on university decisions" without saying which university, how
       many of the shortlist had been applied to, or what was still to send
       (owner, 24 Nov). Read once per student from the shortlist and the
       applications table, the same two the student's file shows:
         listed  — on the shortlist (the office's, plus any the student saved
                   that already has an application row)
         applied — the application has reached "Submitted" or later
         waiting — applied, and the university has not finished deciding
         pending — on the shortlist and not yet submitted */
    const appBook = new Map();
    const appsOf = sid => {
      if (!appBook.has(sid)) appBook.set(sid, appsSummaryOf(sid));
      return appBook.get(sid);
    };
    /* A student is "waiting on a university" only once something has been
       sent. Before that the open "offer" step is not work anybody can do, so
       it is counted beside the queue (`notYet`) rather than in it. */
    /* The same holds for every application and visa queue: all of a
       student's steps are opened on day one, so "Public university
       applications" listed seventeen students whose documents were not yet
       verified and who had no shortlist ("why is he shown here if documents
       not accepted", owner, 24 Nov). A step in those queues is shown once the
       student's journey has reached its phase, or once its date has passed;
       until then it is counted in `notYet`. The offer step goes by what has
       been sent, as above. */
    const notYet = {};
    const phaseIdx = new Map(TASKS.PHASES.map((p, i) => [p.key, i]));
    const tplOf = new Map(TASKS.TEMPLATES.map(t => [t.key, t]));
    const groupOf = new Map(COMMAND_QUEUES.map(x => [x.key, x.group]));
    const atCache = new Map();
    const atOf = st => {
      const id = Number(st.id);
      if (!atCache.has(id)) {
        let ph = null;
        try { ph = TASKS.phaseOf(db, st, now); } catch (e) { ph = null; }
        atCache.set(id, ph && phaseIdx.has(ph.key) ? phaseIdx.get(ph.key) : 1e9);
      }
      return atCache.get(id);
    };

    /* Task queues: open, not derived, on an open file this reader may see. */
    const pubCache = new Map();
    const isPublicProg = id => {
      if (!id) return false;
      if (!pubCache.has(id)) { let p = null; try { p = lookup(id); } catch (e) { p = null; } pubCache.set(id, !!(p && p.isPublic)); }
      return pubCache.get(id);
    };
    tasksAll.forEach(t => {
      if (t.derived || TASKS.CLOSED.has(String(t.status))) return;
      const sid = Number(t.student_id);
      if (!fileIds.has(sid)) return;
      const st = byId.get(sid);
      const key = String(t.task_key || '');
      let q = null;
      if (key === 'submit') q = isPublicProg(t.prog_id) ? 'public' : 'private';
      else if (key === 'appdocs') q = 'public';
      else q = (COMMAND_QUEUES.find(x => (x.tasks || []).includes(key)) || {}).key || (TEMPLATE_KEYS.has(key) ? null : 'services');
      if (!q) return;
      const over = TASKS.lateness(t, now);            // days past the date; negative = still to come
      const tpl = tplOf.get(key);
      if (tpl && q !== 'services' && (groupOf.get(q) === 'apply' || groupOf.get(q) === 'visa')) {
        const early = key === 'offer' ? !appsOf(sid).applied
          : (phaseIdx.has(tpl.phase) && phaseIdx.get(tpl.phase) > atOf(st) && !(over > 0));
        if (early) { notYet[q] = (notYet[q] || 0) + 1; return; }
      }
      const ownerId = TASKS.ownerOf(db, t);
      let uni = '';
      if (t.prog_id) { try { const p = lookup(t.prog_id); uni = p ? (p.university || '') + (p.name ? ' — ' + p.name : '') : ''; } catch (e) { uni = ''; } }
      out[q].push({
        studentId: sid, student: st.name, taskId: t.id,
        counsellor: ownerId ? { id: ownerId, name: nameOf(ownerId) } : counsellorOf(st),
        what: t.title + (uni ? ' · ' + uni : ''), due: t.due_at || '', status: t.status,
        overDays: over == null ? null : over,
        state: over == null ? 'ok' : over > 0 ? 'late' : over >= -2 ? 'soon' : 'ok',
      });
    });

    const rank = { late: 0, soon: 1, ok: 2 };
    const hrs = h => (h % 24 === 0 && h >= 48 ? (h / 24) + ' days' : h + ' h');
    const queues = COMMAND_QUEUES.map(q => {
      const rows = out[q.key].sort((a, b) => rank[a.state] - rank[b.state]
        || (b.overHours != null ? b.overHours - a.overHours : 0)
        || ((b.overDays == null ? -1e9 : b.overDays) - (a.overDays == null ? -1e9 : a.overDays)));
      const worst = rows.find(r => r.state === 'late') || null;
      return {
        key: q.key, label: q.label, group: q.group,
        sla: q.key === 'leads' && LS ? LS.firstMins + ' min' : COMMAND_SLA[q.key] ? hrs(COMMAND_SLA[q.key]) : 'per step',
        total: rows.length,
        late: rows.filter(r => r.state === 'late').length,
        soon: rows.filter(r => r.state === 'soon').length,
        worst: worst ? (worst.overMins != null ? minsSaid(worst.overMins) + ' over' : worst.overHours != null
          ? (worst.overHours >= 48 ? Math.round(worst.overHours / 24) + ' days over' : Math.round(worst.overHours) + ' h over')
          : worst.overDays + (worst.overDays === 1 ? ' day' : ' days') + ' over') : '',
        rows: rows.slice(0, 80),
        /* Patch 285: steps open on files that have not reached this stage. */
        notYet: notYet[q.key] || 0,
      };
    });
    /* Patch 285: one applications summary per open file, keyed by student. */
    const applications = {};
    files.forEach(st => { applications[Number(st.id)] = appsOf(Number(st.id)); });

    /* Patch 293: WHAT A COUNSELLOR HAS DONE, AND WHAT IS LEFT. "I am unable to
       understand what counsellor Kanchana has done, how many tasks are
       remaining, how many completed, last one week's tasks" (owner, 24 Nov).
       The row said nine late steps and nothing else. For each counsellor, on
       the open files the reader may see:
         total / done / remaining / late   every step they own
         week                              the steps closed in the last seven
                                           days — by them, on any file — with
                                           the student, the day, and whether
                                           it was on time
         open                              every step still to do, latest first
         messagesWeek                      messages they wrote to students in
                                           the last seven days
       A step the applications closed by themselves is nobody's work and is
       not counted, as on the scoreboard. Who checked a document is not
       recorded, so documents are not in the week's count. */
    const WEEK_MS = 7 * 24 * 3600 * 1000;
    const weekAgo = new Date(now - WEEK_MS).toISOString();
    /* Patch 293: all the work in the company, one row per piece of work.
       A step on a file is one piece. An application is one piece per
       university on the shortlist (done when it is submitted), so "50
       applications" reads as 50, not as one step. A CV, SOP or LOR is one
       piece per student who has reached applications: the step when that
       service has one, the document slot when it has not.
       Each piece belongs to whoever the step was given to, else the file's
       counsellor, so work handed to somebody else shows under their name. */
    const WORK_KINDS = [['welcome', 'Welcome call'], ['documents', 'Documents'], ['shortlist', 'Shortlist'],
      ['cv', 'CV'], ['sop', 'SOP'], ['lor', 'LOR'], ['applications', 'Applications'], ['offers', 'Decisions'],
      ['visa', 'Visa'], ['other', 'Other tasks']];
    const KIND_OF = { welcome: 'welcome', profile: 'documents', appdocs: 'documents', shortlist: 'shortlist',
      sop: 'sop', lor: 'lor', offer: 'offers', visadocs: 'visa', visa: 'visa', visadecision: 'visa', predeparture: 'visa' };
    const stById = new Map(files.map(st => [Number(st.id), st]));
    const units = [];
    {
      const live = tasksAll.filter(t => fileIds.has(Number(t.student_id)) && String(t.status) !== 'dropped');
      const submitOf = new Map(), appdocsOf = new Map(), hasKey = new Set();
      const counOf = sid => { const c = counsellorOf(stById.get(sid)); return c ? Number(c.id) : null; };
      const ownerOfTask = t => { const o = Number(TASKS.ownerOf(db, t)) || null; return o && people.get(o) ? o : counOf(Number(t.student_id)); };
      const lateOf = t => (t && t.due_at ? (TASKS.lateness(t, now) || 0) : null);
      live.forEach(t => {
        const sid = Number(t.student_id), key = String(t.task_key || '');
        hasKey.add(sid + '|' + key);
        if (key === 'submit') { submitOf.set(sid + '|' + String(t.prog_id || ''), t); return; }
        if (key === 'appdocs') appdocsOf.set(sid, t);
        const done = String(t.status) === 'done', over = lateOf(t);
        units.push({
          sid, student: stById.get(sid).name, taskId: t.id, kind: KIND_OF[key] || 'other', owner: ownerOfTask(t), coun: counOf(sid),
          what: String(t.title || ''), done, derived: !!t.derived, status: String(t.status || ''), due: t.due_at || '',
          overDays: done ? null : over, late: !done && over > 0, doneAt: done ? String(t.done_at || '') : '',
          doneBy: Number(t.done_by) || null,
        });
      });
      files.forEach(st => {
        const sid = Number(st.id);
        let list = [], rows = [];
        try { list = db.getShortlist(sid) || []; } catch (e) { list = []; }
        try { rows = db.getApplications(sid) || []; } catch (e) { rows = []; }
        const by = new Map(rows.map(r => [String(r.prog_id), r]));
        list.filter(r => String(r.added_by) !== 'student' || by.has(String(r.prog_id))).forEach(r => {
          const app = by.get(String(r.prog_id)) || null;
          const applied = !!app && APPS.cleanStage(app.stage) >= SENT_AT;
          const sub = submitOf.get(sid + '|' + String(r.prog_id)) || null;
          const over = applied ? null : lateOf(sub);
          units.push({
            sid, student: st.name, taskId: sub ? sub.id : null, kind: 'applications', owner: sub ? ownerOfTask(sub) : counOf(sid), coun: counOf(sid),
            what: (applied ? 'Applied: ' : 'To apply: ') + (r.university || 'University') + (r.program ? ' — ' + r.program : ''),
            done: applied, derived: false, status: applied ? 'done' : 'todo', due: sub ? (sub.due_at || '') : '',
            overDays: over, late: !applied && over > 0,
            doneAt: applied ? String((sub && sub.done_at) || app.updated_at || '') : '', doneBy: sub ? (Number(sub.done_by) || null) : null,
          });
        });
        const apd = appdocsOf.get(sid);
        if (!apd) return;
        let docs = [];
        try { docs = db.getDocuments(sid) || []; } catch (e) { docs = []; }
        [['cv', 'CV'], ['sop', 'SOP'], ['lor', 'LOR']].forEach(([k, label]) => {
          if (hasKey.has(sid + '|' + k)) return;            // the service has its own step
          const mine = docs.filter(d => String(d.doc_key) === k);
          const ok = mine.some(d => String(d.status) === 'ok');
          const done = ok || String(apd.status) === 'done';
          const over = done ? null : lateOf(apd);
          units.push({
            sid, student: st.name, taskId: null, kind: k, owner: ownerOfTask(apd), coun: counOf(sid),
            what: label + ': ' + (ok ? 'accepted' : done ? 'application documents closed' : mine.length ? 'uploaded, waiting to be checked' : 'not on the file yet'),
            done, derived: true, status: done ? 'done' : 'todo', due: apd.due_at || '', overDays: over, late: !done && over > 0,
            doneAt: '', doneBy: null, docKey: !done && mine.length ? k : '',
          });
        });
      });
    }
    const tally = list => {
      const done = list.filter(u => u.done).length, late = list.filter(u => u.late).length;
      return { total: list.length, done, remaining: list.length - done, late };
    };
    const byKinds = list => WORK_KINDS.reduce((o, k) => { o[k[0]] = tally(list.filter(u => u.kind === k[0])); return o; }, {});
    const onTimeOf = u => (u.due && u.doneAt ? String(u.doneAt).slice(0, 10) <= String(u.due).slice(0, 10) : true);
    /* "Done by": whoever ticked it; a piece with no name on it counts for its owner. */
    const closedBy = (u, cid) => (u.doneBy ? u.doneBy === cid : u.owner === cid);
    const inWeek = u => u.done && !u.derived && u.doneAt && String(u.doneAt) >= weekAgo;
    /* Patch 300: today and yesterday, by the office's (India) calendar — what
       the 10 am call looks at. */
    const dayToday = DAYS.istDay(now), dayYest = DAYS.addDays(dayToday, -1);
    const onDay = (u, day) => u.done && !u.derived && !!u.doneAt && DAYS.istDay(u.doneAt) === day;
    const dayCounts = list => ({ doneToday: list.filter(u => onDay(u, dayToday)).length, doneYesterday: list.filter(u => onDay(u, dayYest)).length });
    const unitRow = u => {
      const r = {
        studentId: u.sid, student: u.student, taskId: u.taskId, kind: u.kind,
        counsellor: u.owner ? { id: u.owner, name: nameOf(u.owner) } : null,
        what: u.what + (u.owner && u.coun && u.owner !== u.coun ? ' · the file is with ' + nameOf(u.coun) : ''),
        due: u.due, status: u.done ? 'done' : u.status, overDays: u.overDays,
        state: u.done ? 'ok' : u.late ? 'late' : (u.due && u.overDays != null && u.overDays >= -2) ? 'soon' : 'ok',
      };
      if (u.docKey) r.docKey = u.docKey;
      if (u.derived) r.derived = true;
      if (u.done) {
        r.doneAt = u.doneAt;
        r.timer = { big: u.doneAt ? 'Done ' + String(u.doneAt).slice(0, 10) : 'Done',
          small: !u.doneAt ? '' : !u.due ? 'no date was set' : onTimeOf(u) ? 'on time' : 'after its date (' + String(u.due).slice(0, 10) + ')' };
      }
      return r;
    };
    const openFirst = (a, b) => (a.done - b.done) || ((b.overDays == null ? -1e9 : b.overDays) - (a.overDays == null ? -1e9 : a.overDays))
      || String(b.doneAt).localeCompare(String(a.doneAt));
    /* The rows behind one number on the work board. */
    if (want) {
      const who = String(want.owner == null ? 'all' : want.owner), kind = String(want.kind || 'all'), state = String(want.state || 'all');
      const list = units.filter(u => (who === 'all' || Number(u.owner || 0) === Number(who))
        && (kind === 'all' || u.kind === kind)
        && (state === 'all' || (state === 'open' && !u.done) || (state === 'done' && u.done) || (state === 'late' && u.late)
          || (state === 'week' && inWeek(u)) || (state === 'today' && onDay(u, dayToday)) || (state === 'yesterday' && onDay(u, dayYest))));
      const k = WORK_KINDS.find(x => x[0] === kind);
      return {
        who: who === 'all' ? 'Everybody' : Number(who) ? (nameOf(Number(who)) || 'Somebody who has left') : 'Nobody assigned',
        kind: k ? k[1] : 'All work', state, counts: tally(list), total: list.length,
        rows: list.sort(openFirst).slice(0, 300).map(unitRow),
      };
    }
    const workOf = c => {
      const cid = Number(c.id);
      const owned = units.filter(u => u.owner === cid);
      const week = units.filter(u => inWeek(u) && closedBy(u, cid)).sort((a, b) => String(b.doneAt).localeCompare(String(a.doneAt)));
      let msgs = 0;
      try {
        files.filter(st => Number(st.counsellor_id) === cid).forEach(st => {
          (db.getMessages(st.id) || []).forEach(m => {
            if (String(m.sender) === 'them' && String(m.kind || 'msg') === 'msg' && String(m.author || '') === String(c.name)
              && String(m.created_at) >= weekAgo) msgs++;
          });
        });
      } catch (e) { msgs = 0; }
      return Object.assign(tally(owned), dayCounts(units.filter(u => closedBy(u, cid))), {
        doneWeek: week.length, onTimeWeek: week.filter(onTimeOf).length, messagesWeek: msgs,
        kinds: byKinds(owned),
        /* Handed over: their pieces on somebody else's file, and pieces on
           their files that somebody else holds. */
        forOthers: owned.filter(u => u.coun && u.coun !== cid).length,
        withOthers: units.filter(u => u.coun === cid && u.owner && u.owner !== cid).length,
        week: week.slice(0, 60).map(unitRow),
        open: owned.filter(u => !u.done).sort(openFirst).slice(0, 120).map(unitRow),
      });
    };
    /* The board itself: everybody who holds work, and the pieces nobody holds. */
    const workBoard = (() => {
      const ids = new Set((db.activeCaseworkers() || []).map(c => Number(c.id)));
      units.forEach(u => { if (u.owner) ids.add(u.owner); });
      const rowOf = (id, name, list) => Object.assign(tally(list), dayCounts(list), {
        id, name, kinds: byKinds(list), doneWeek: list.filter(inWeek).length,
        students: new Set(list.map(u => u.sid)).size,
        forOthers: id ? list.filter(u => u.coun && u.coun !== id).length : 0,
        withOthers: id ? units.filter(u => u.coun === id && u.owner && u.owner !== id).length : 0,
      });
      const rows = [...ids].filter(id => admin || id === Number(s.id) || units.some(u => u.owner === id))
        .map(id => rowOf(id, nameOf(id) || 'Somebody who has left', units.filter(u => u.owner === id)))
        .sort((a, b) => b.remaining - a.remaining || a.name.localeCompare(b.name));
      const loose = units.filter(u => !u.owner);
      if (loose.length) rows.push(rowOf(0, 'Nobody assigned', loose));
      return Object.assign(tally(units), dayCounts(units), {
        today: dayToday, yesterday: dayYest,
        kinds: WORK_KINDS.map(k => ({ key: k[0], label: k[1] })), byKind: byKinds(units),
        doneWeek: units.filter(inWeek).length, students: new Set(units.map(u => u.sid)).size, people: rows,
      });
    })();

    /* Counsellors: what they hold, what is late, and how fast they answer. */
    const staff = (db.activeCaseworkers() || []).filter(c => admin || Number(c.id) === Number(s.id));
    const board = scoreboard(tasksAll.filter(t => fileIds.has(Number(t.student_id))), now);
    const counsellors = staff.map(c => {
      const sb = board.find(r => String(r.id) === String(c.id)) || { open: 0, late: 0, percent: null, done: 0 };
      const mine = qk => out[qk].filter(r => r.counsellor && Number(r.counsellor.id) === Number(c.id));
      const lateTasks = Object.keys(out).filter(k => !COMMAND_SLA[k]).reduce((a, k) => a.concat(mine(k).filter(r => r.state === 'late')), []);
      const oldestLate = lateTasks.reduce((m, r) => Math.max(m, r.overDays || 0), 0);
      const msgs = mine('messages');
      return {
        id: c.id, name: c.name, email: c.email,
        students: files.filter(st => Number(st.counsellor_id) === Number(c.id)).length,
        open: sb.open, late: lateTasks.length, oldestLateDays: oldestLate,
        done: sb.done, onTime: sb.percent,
        waitingMessages: msgs.length, lateMessages: msgs.filter(r => r.state === 'late').length,
        longestWaitHours: msgs.reduce((m, r) => Math.max(m, r.ageHours || 0), 0),
        docs: mine('docs').reduce((n, r) => n + (r.count || 0), 0),
        /* Patch 293: what this counsellor has done and what is left. */
        work: workOf(c),
        health: (lateTasks.length || msgs.some(r => r.state === 'late')) ? 'behind'
          : (mine('messages').some(r => r.state === 'soon') || Object.keys(out).some(k => mine(k).some(r => r.state === 'soon'))) ? 'watch' : 'good',
      };
    }).sort((a, b) => (b.late + b.lateMessages) - (a.late + a.lateMessages) || b.open - a.open);

    /* The journey, left to right, as the tasks board counts it — and, since
       patch 201, who is at each stop, so a stop opens its students. */
    let journey = [];
    try {
      const byPhase = {};
      const openTask = new Map();
      tasksAll.forEach(t => {
        if (t.derived || TASKS.CLOSED.has(String(t.status))) return;
        const sid = Number(t.student_id);
        const was = openTask.get(sid);
        if (!was || String(t.due_at || '9') < String(was.due_at || '9')) openTask.set(sid, t);
      });
      /* Patch 344 (owner, 5 Dec): the journey is the seven stages people set
         — the stored stage — so the stops and the Students list agree. */
      files.forEach(st => {
        if (!withWork.has(Number(st.id))) return;
        let ph = null;
        try { ph = TASKS.phaseOf(db, st, now); } catch (e) { ph = null; }
        const k7 = (STG.readStored(st) || {}).key || STG.FROM_PHASE[ph && ph.key] || 'onboarding';
        ph = Object.assign({}, ph || {}, { key: k7 });
        const next = openTask.get(Number(st.id));
        const over = next ? TASKS.lateness(next, now) : null;
        (byPhase[ph.key] = byPhase[ph.key] || []).push({
          studentId: st.id, student: st.name, counsellor: counsellorOf(st),
          what: next ? 'Next: ' + next.title : 'Nothing open',
          due: next ? (next.due_at || '') : '', status: next ? next.status : '',
          overDays: over == null ? null : over,
          state: ph.late ? 'late' : over != null && over >= -2 ? 'soon' : 'ok',
          late: ph.late || 0,
        });
      });
      const rankS = { late: 0, soon: 1, ok: 2 };
      journey = STG.STAGES
        .map(p => {
          const rows = (byPhase[p.key] || []).sort((x, y) => rankS[x.state] - rankS[y.state] || (y.late - x.late));
          /* Counted from the same open files the list shows, so the number on
             the stop and the list it opens always agree. */
          return { key: p.key, label: p.label, students: rows.length,
            late: rows.filter(r => r.state === 'late').length, rows: rows.slice(0, 100) };
        });
    } catch (e) { journey = []; }

    /* Patch 287: WHO each file is waiting on — the student, the counsellor,
       the university, the consulate, or the office. "Command centre should
       not mislead us. It should clearly show the exact status, pending from
       whom as well" (owner, 24 Nov). Every row said "open" and "on time"
       while four documents had never been uploaded: the board knew a step
       was open, not whose move it was. One line per open file, worked out
       from the file itself — documents, shortlist, applications, visa — in
       the order somebody would ask: is there anything the office has not
       done, then what are we waiting for from outside. */
    const nextOpen = new Map();
    tasksAll.forEach(t => {
      if (t.derived || TASKS.CLOSED.has(String(t.status))) return;
      const sid = Number(t.student_id);
      const was = nextOpen.get(sid);
      if (!was || String(t.due_at || '9') < String(was.due_at || '9')) nextOpen.set(sid, t);
    });
    const pendingOf = st => pendingOfFile(st, now, nextOpen.get(Number(st.id)) || null, appsOf(Number(st.id)));
    const pending = {};
    const pendingFrom = { student: 0, counsellor: 0, university: 0, consulate: 0, office: 0 };
    files.forEach(st => {
      if (!withWork.has(Number(st.id))) return;
      let p = null;
      try { p = pendingOf(st); } catch (e) { p = null; }
      if (!p) return;
      pending[Number(st.id)] = Object.assign({ student: st.name, counsellor: counsellorOf(st) }, p);
      pendingFrom[p.with]++;
    });

    const lateAll = queues.reduce((n, q) => n + q.late, 0);
    const openAll = queues.reduce((n, q) => n + q.total, 0);
    return {
      at: new Date(now).toISOString(), admin, me: { id: s.id, name: s.name },
      /* Patch 336: whether the office's SLA clocks are running. */
      slaOn: SLA_ON,
      headline: {
        students: files.length,
        late: lateAll,
        open: openAll,
        onTrack: openAll ? Math.round(((openAll - lateAll) / openAll) * 100) : 100,
        waitingCounsellor: out.counsellor.length,
        waitingReply: out.messages.length,
      },
      queues, counsellors, journey, applications,
      /* Patch 293: all the work in the company, by person and by kind. */
      work: workBoard,
      /* Patch 287: whose move each file is, and the count by whom. */
      pending, pendingFrom,
      /* Patch 221: the lead SLA, on the main board too — the tile links to
         the Leads command centre. */
      leadWatch: (() => { try { return leadCommand(s, now, true); } catch (e) { return null; } })(),
    };
  }

  route('GET', '/api/staff/command', caseworkOnly(async (req, res, s) =>
    json(res, 200, commandCentre(s, Date.now()))));

  /* Patch 302: what the office calls the people on its files — "student"
     or "applicant". Every staff screen reads it; the administrator sets it.
     It changes words on the staff screens only: no data, no address, nothing
     a student or a visitor sees. */
  const staffNoun = () => { let v = null; try { v = db.content('staffNoun'); } catch (e) { v = null; }
    return v && v.noun === 'applicant' ? 'applicant' : 'student'; };
  route('GET', '/api/staff/wording', staffOnly(async (req, res) => json(res, 200, { noun: staffNoun() })));
  route('PUT', '/api/staff/wording', staffOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Only an administrator can change the wording.' });
    const b = await readJson(req);
    if (!['student', 'applicant'].includes(String(b.noun))) return json(res, 422, { error: 'Choose "student" or "applicant".' });
    db.setContent('staffNoun', { noun: String(b.noun), by: s.name, at: new Date().toISOString() }, s.name);
    db.log(s.name, 'changed the staff wording', 'now "' + String(b.noun) + '"');
    return json(res, 200, { noun: staffNoun() });
  }));

  /* Patch 298: the Students tab — every open file on one line: where it
     stands, whose move it is, and the latest thing the counsellor wrote
     (their note to the office on the file, or their message to the student,
     whichever is newer). A counsellor sees their own students; an administrator, all. */
  route('GET', '/api/staff/students/board', caseworkOnly(async (req, res, s) => {
    const now = Date.now(), admin = s.role === 'admin';
    const people = peopleMap();
    const nameOf = id => (id && people.get(Number(id))) ? people.get(Number(id)).name : '';
    /* Patch 327: an admin can list the closed files too, to reopen one — the
       student table on Organisation, which used to be the only place, is gone. */
    const closed = admin && String((url.parse(req.url, true).query || {}).closed || '') === '1';
    const files = (db.allStudents() || []).filter(st => st.role === 'student' && (closed ? !db.openFile(st) : db.openFile(st))
      && (admin || db.canSee(s, Number(st.id))));
    const clip = t => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > 180 ? x.slice(0, 177) + '\u2026' : x; };
    /* Patch 343: the comment count and the latest comment, for everybody at once. */
    let CS = {}; try { CS = db.commentSummary() || {}; } catch (e) { CS = {}; }
    const rows = files.map(st => {
      const sid = Number(st.id);
      let S = null, prof = {}, c = null, comment = null, last = String(st.created_at || '');
      try { S = standingOf(st, now); } catch (e) { S = null; }
      try { prof = db.getProfile(sid) || {}; } catch (e) { prof = {}; }
      try { c = db.liveCounsellorOf(st); } catch (e) { c = null; }
      try {
        (db.staffNotes(sid) || []).forEach(n => {
          if (String(n.created_at) > last) last = String(n.created_at);
          if (!String(n.body || '').trim()) return;
          /* The office's guidance TO the counsellor is not the counsellor's comment. */
          let who = null; try { who = db.studentById(Number(n.from_id)); } catch (e) { who = null; }
          if (!who || String(who.role) !== 'counsellor') return;
          if (!comment || String(n.created_at) >= comment.at) comment = { text: clip(n.body), by: nameOf(n.from_id) || 'Staff', at: String(n.created_at), kind: 'note' };
        });
      } catch (e) { /* no notes */ }
      try {
        (db.getMessages(sid) || []).forEach(m => {
          if (String(m.created_at) > last) last = String(m.created_at);
          if (String(m.sender) !== 'them' || String(m.kind || 'msg') !== 'msg' || !String(m.author || '').trim() || !String(m.body || '').trim()) return;
          if (!comment || String(m.created_at) >= comment.at) comment = { text: clip(m.body), by: String(m.author), at: String(m.created_at), kind: 'message' };
        });
      } catch (e) { /* no messages */ }
      let steps = { done: 0, total: 0, late: 0 };
      try {
        const raw = db.tasksFor(sid) || [];
        raw.forEach(t => { const u = String(t.updated_at || t.done_at || ''); if (u > last) last = u; });
        const eff = TASKS.effectiveAll(db, raw, now).filter(t => String(t.status) !== 'dropped');
        steps = { total: eff.length, done: eff.filter(t => String(t.status) === 'done').length,
          late: eff.filter(t => String(t.status) !== 'done' && (TASKS.lateness(t, now) || 0) > 0).length };
      } catch (e) { /* no tasks */ }
      const P = S && S.pending;
      return {
        id: sid, name: st.name || '', email: st.email || '', status: st.status || 'active',
        /* Patch 338: how and when a closed file was closed, and by whom. */
        closedAt: st.closed_at || '', closedBy: st.closed_by || '', closeNote: st.close_note || '',
        destination: prof.g_country || '', intake: prof.g_intake || '',
        stage: S ? S.stage : '', stageKey: S ? S.key : '',
        pendingWith: P ? P.with : '', pendingLabel: P ? P.withLabel : '', pendingWhat: P ? P.what : '',
        apps: S && S.apps ? { listed: S.apps.listed, applied: S.apps.applied, offers: S.apps.offers } : { listed: 0, applied: 0, offers: 0 },
        counsellor: c ? { id: c.id, name: c.name } : null, steps,
        comment, updated: last, updatedDay: last ? DAYS.istDay(last) : '',
        /* Patch 340: what the old "Every student" table showed, for the
           Source filter, the agency under the name and the package. Same
           values as GET /api/staff/students. */
        source: (() => { try { return studentSourceOf(st); } catch (e) { return 'direct'; } })(),
        partner: (() => { try { return partnerOf(st); } catch (e) { return null; } })(),
        package: (() => { try { return packageOf(db.ordersFor(sid)).package || null; } catch (e) { return null; } })(),
        /* Patch 344: the seven-stage stage and status (stage/stageKey above keep
           the office's nine phases for the screens that still read them). */
        stage7: (() => { try { const C = stgView(s, st, now, S ? S.key : null); delete C.universities; return C; } catch (e) { return null; } })(),
        commentCount: CS[String(sid)] ? CS[String(sid)].count : 0,
        latestComment: CS[String(sid)] && CS[String(sid)].latest ? { by: CS[String(sid)].latest.author_name || 'Staff', at: CS[String(sid)].latest.created_at, text: String(CS[String(sid)].latest.body || '').slice(0, 600) } : null,
      };
    }).sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
    const stages = TASKS.PHASES ? TASKS.PHASES.map(ph => ({ key: ph.key, label: ph.short || ph.label })) : [];
    /* Patch 338: both counts, for the Open / Closed switch — the same rule
       (store.openFile) as Organisation's overview. */
    const seen = (db.allStudents() || []).filter(st => st.role === 'student' && (admin || db.canSee(s, Number(st.id))));
    const counts = { open: seen.filter(st => db.openFile(st)).length, closed: admin ? seen.filter(st => !db.openFile(st)).length : 0 };
    json(res, 200, { at: new Date(now).toISOString(), admin, closed, total: rows.length, stages, students: rows, counts,
      canDelete: admin,
      today: DAYS.istDay(now), yesterday: DAYS.addDays(DAYS.istDay(now), -1),
      /* Patch 344: the seven stages and their statuses, and who is looking. */
      model7: { stages: STG.STAGES, statuses: STG.STATUSES, ends: STG.ENDS, requests: STG.REQUESTS, centres: STG.CENTRES },
      me: { id: s.id, name: s.name || s.email },
      counsellors: admin ? db.activeCaseworkers().map(c => ({ id: c.id, name: c.name })) : [] });
  }));

  /*
   * Patch 341: PARTNER AGENCIES (owner's "Partners" mock, phase 1).
   *
   * An agency is a B2B admin account (role 'partner', no partner_id); its
   * students carry partner_id = that account. Each agency can have an ACCOUNT
   * MANAGER — one of the office's active counsellors — kept in content
   * `partnerAM` as { agencyId: staffId }. Choosing one hands that person every
   * open student of the agency nobody holds yet, and every student the agency
   * adds later goes to them too (POST /api/partner/students).
   */
  const partnerAMs = () => { try { const v = db.content('partnerAM'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; } };
  const liveAM = agencyId => {
    const id = Number(partnerAMs()[String(agencyId)] || 0);
    if (!id) return null;
    return db.activeCaseworkers().find(c => Number(c.id) === id) || null;
  };
  /* One student handed to a counsellor by the office: the same record, the
     same line on the student's thread and the same log line as the single
     PUT …/counsellor. The counsellor is told once per batch by the caller. */
  function handTo(st, c, by) {
    const was = st.counsellor_id ? db.studentById(Number(st.counsellor_id)) : null;
    db.assignCounsellor(st.id, c.id);
    db.log(by, 'reassigned a counsellor', st.name + ' (' + st.email + '): ' + (was ? was.name : 'nobody') + ' → ' + c.name);
    /* Patch 342: the new owner's welcome call, as the single assign does. */
    try { TASKS.syncTasks(db, db.studentById(st.id)); } catch (e) { /* not fatal */ }
    try {
      notice(st.id, 'Your counsellor is now ' + c.name + '. They have your whole file — nothing you have '
        + 'sent is lost, and this is where to reach them.', c.name);
      pingThread(st.id);
    } catch (e) { /* the assignment stands */ }
  }
  function tellCounsellor(c, by, names, why) {
    if (!c || !names.length) return;
    const n = names.length, list = names.slice(0, 5).join(', ') + (n > 5 ? ' and ' + (n - 5) + ' more' : '');
    try {
      if (push) push.toStaff(c.id, { title: n === 1 ? 'New student on your list' : n + ' new students on your list',
        body: list + (why ? ' — ' + why : '') + '.', url: (siteUrl || '') + '/ops#students', tag: 'assigned-batch-' + Date.now() }).catch(() => {});
    } catch (e) { /* no push */ }
    try {
      notify.notify({ to: c.email, phone: c.phone,
        email: EMAILS.staffChase({ toName: c.name, fromName: by, studentName: names[0], siteUrl,
          body: list + (n === 1 ? ' is' : ' are') + ' now on your list' + (why ? ' (' + why + ')' : '') + '. Open the file' + (n === 1 ? '' : 's') + ' and say hello.' }),
        whatsapp: { text: 'Glovels: ' + n + ' student' + (n === 1 ? '' : 's') + ' assigned to you' + (why ? ' (' + why + ')' : '') + ': ' + list + '.' } }).catch(() => {});
    } catch (e) { /* not fatal */ }
  }
  /* For POST /api/partner/students: the agency's manager takes the new file. */
  function partnerAutoAssign(agencyId, people, agencyName) {
    const c = liveAM(agencyId);
    if (!c || !people.length) return 0;
    const names = [];
    people.forEach(p => { const st = db.studentById(p.id); if (st && !st.counsellor_id) { handTo(st, c, 'system'); names.push(st.name); } });
    tellCounsellor(c, 'Glovels', names, 'from ' + (agencyName || 'a partner agency') + ', which you manage');
    return names.length;
  }

  route('GET', '/api/staff/partners/summary', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const now = Date.now(), d30 = new Date(now - 30 * 864e5).toISOString();
    const ams = partnerAMs(), staff = db.activeCaseworkers();
    const agencies = db.partners().filter(p => !Number(p.partner_id)).map(a => {
      const all = db.partnerStudents(a.id) || [], open = all.filter(st => db.openFile(st));
      const lastNew = all.reduce((m, st) => (String(st.created_at || '') > m ? String(st.created_at) : m), '');
      const amId = Number(ams[String(a.id)] || 0), am = staff.find(c => Number(c.id) === amId) || null;
      return {
        id: a.id, name: a.name || '', email: a.email || '', since: a.created_at || '',
        active: String(a.status || 'active') === 'active',
        am: am ? { id: am.id, name: am.name } : null,
        open: open.length, closed: all.length - open.length,
        new30: open.filter(st => String(st.created_at || '') >= d30).length,
        noCounsellor: open.filter(st => { try { return !db.liveCounsellorOf(st); } catch (e) { return !st.counsellor_id; } }).length,
        lastNew,
      };
    });
    const totals = { agencies: agencies.length, withStudents: agencies.filter(a => a.open).length,
      students: agencies.reduce((n, a) => n + a.open, 0), noCounsellor: agencies.reduce((n, a) => n + a.noCounsellor, 0),
      noManager: agencies.filter(a => a.open && !a.am).length };
    return json(res, 200, { agencies, totals, counsellors: staff.map(c => ({ id: c.id, name: c.name })) });
  }));

  route('PUT', /^\/api\/staff\/partners\/(\d+)\/manager$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Only an admin can choose an account manager' });
    const agency = db.studentById(Number(m[1]));
    if (!agency || agency.role !== 'partner' || Number(agency.partner_id)) return json(res, 404, { error: 'That is not a partner agency.' });
    if (String(agency.status || 'active') !== 'active') return json(res, 422, { error: 'That agency\u2019s account is closed.' });
    const b = await readJson(req);
    /* Patch 342: say who, or say null to clear — never a guess. */
    if (!b || typeof b !== 'object' || Array.isArray(b) || !('counsellorId' in b)) return json(res, 422, { error: 'Say who: counsellorId, or null to clear.', field: 'counsellorId' });
    const raw = b.counsellorId;
    if (!(raw === null || raw === '' || (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) || (typeof raw === 'string' && /^\d+$/.test(raw)))) return json(res, 422, { error: 'Choose an active counsellor.', field: 'counsellorId' });
    const cid = raw === null || raw === '' ? null : Number(raw);
    let c = null;
    if (cid !== null) {
      c = db.activeCaseworkers().find(x => Number(x.id) === cid) || null;
      if (!c) return json(res, 422, { error: 'Choose an active counsellor.', field: 'counsellorId' });
    }
    const ams = Object.assign({}, partnerAMs());
    const was = Number(ams[String(agency.id)] || 0) || null;
    if (c) ams[String(agency.id)] = c.id; else delete ams[String(agency.id)];
    db.setContent('partnerAM', ams, s.name);
    if (was !== (c ? Number(c.id) : null)) {
      db.log(s.name, c ? 'chose an account manager' : 'cleared an account manager', agency.name + (c ? ' → ' + c.name : ''));
    }
    /* Everybody of theirs still waiting for somebody goes to the manager. */
    const names = [];
    if (c) {
      (db.partnerStudents(agency.id) || []).filter(st => db.openFile(st)).forEach(st => {
        let held = null; try { held = db.liveCounsellorOf(st); } catch (e) { held = null; }
        if (held) return;
        handTo(st, c, s.name); names.push(st.name);
      });
      if (Number(c.id) !== Number(s.id)) tellCounsellor(c, s.name, names, 'from ' + agency.name + ', which you now manage');
    }
    return json(res, 200, { agencyId: agency.id, am: c ? { id: c.id, name: c.name } : null, assigned: names.length });
  }));

  /* Patch 341: several students to one counsellor at once (Students → select →
     Assign). Admins only, open files only; each student is told, the
     counsellor once. A student already with that counsellor is skipped. */
  route('POST', '/api/staff/students/assign', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Only an admin can assign counsellors' });
    const b = await readJson(req);
    const isId = v => (typeof v === 'number' && Number.isInteger(v) && v > 0) || (typeof v === 'string' && /^\d+$/.test(v));
    if (!isId(b.counsellorId)) return json(res, 422, { error: 'Choose an active counsellor.', field: 'counsellorId' });
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).filter(isId).map(Number).filter(n => n > 0))];
    if (!ids.length) return json(res, 422, { error: 'Choose at least one student.' });
    if (ids.length > 500) return json(res, 422, { error: '500 at a time is the most.' });
    const c = db.activeCaseworkers().find(x => Number(x.id) === Number(b.counsellorId)) || null;
    if (!c) return json(res, 422, { error: 'Choose an active counsellor.', field: 'counsellorId' });
    const done = [], skipped = [];
    ids.forEach(id => {
      const st = db.studentById(id);
      if (!st || st.role !== 'student' || !db.openFile(st)) return skipped.push({ id, why: 'not an open file' });
      if (Number(st.counsellor_id) === Number(c.id)) return skipped.push({ id, why: 'already with ' + c.name });
      const was = st.counsellor_id ? db.studentById(Number(st.counsellor_id)) : null;
      db.assignCounsellor(st.id, c.id);
      db.log(s.name, 'reassigned a counsellor', st.name + ' (' + st.email + '): ' + (was ? was.name : 'nobody') + ' → ' + c.name);
      try { TASKS.syncTasks(db, db.studentById(st.id)); } catch (e) { /* not fatal */ }
      try {
        notice(st.id, 'Your counsellor is now ' + c.name + '. They have your whole file — nothing you have '
          + 'sent is lost, and this is where to reach them.', c.name);
        pingThread(st.id);
      } catch (e) { /* the assignment stands */ }
      done.push({ id: st.id, name: st.name });
    });
    if (Number(c.id) !== Number(s.id)) tellCounsellor(c, s.name, done.map(d => d.name), 'assigned by ' + s.name);
    return json(res, 200, { assigned: done.length, skipped, counsellor: { id: c.id, name: c.name } });
  }));

  /*
   * Patch 343: COMMENTS on a student — staff only (owner's "Stage, Status &
   * Comments" spec, part 1). Anyone who can open the student's file may read
   * and add; only the author may delete (and undo the delete). Text only, at
   * most 2,000 characters, kept and shown as plain text. @Name mentions a
   * member of staff who can open the file; they see it in their bell until
   * they open the student's Comments. Never logged in Activity, never sent to
   * the student or a partner, and changes no stage, status or task.
   */
  const COMMENT_MAX = 2000;
  function commentPeople(sid) {
    return (db.caseworkers() || []).filter(p => (p.role === 'admin' || p.role === 'counsellor')
      && String(p.status || 'active') === 'active'
      && (p.role === 'admin' || (() => { try { return db.canSee(p, Number(sid)); } catch (e) { return false; } })()))
      .map(p => ({ id: Number(p.id), name: String(p.name || '').trim() })).filter(p => p.name)
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  /* "@Meera S please check" → Meera S, if Meera S is somebody who can open the
     file. Longest name first, so "@Meera S" wins over "@Meera". */
  function mentionsIn(text, people) {
    const t = String(text || ''), out = [];
    const byLen = people.slice().sort((a, b) => b.name.length - a.name.length);
    const re = /(^|[^\w@])@/g; let m;
    while ((m = re.exec(t))) {
      const at = m.index + m[0].length, rest = t.slice(at).toLowerCase();
      const hit = byLen.find(p => rest.startsWith(p.name.toLowerCase()) && !/[\w]/.test(rest.charAt(p.name.length) || ''));
      if (hit && !out.some(x => x.id === hit.id)) out.push(hit);
    }
    return out;
  }
  const commentOut = (c, me) => ({
    id: c.id, by: c.author_name || 'Staff', byId: Number(c.author_id), at: c.created_at, text: String(c.body || ''),
    mine: Number(c.author_id) === Number(me.id),
    mentions: (() => { try { return JSON.parse(c.mentions || '[]'); } catch (e) { return []; } })(),
  });
  const commentSummaryOf = sid => {
    const all = db.commentsFor(sid) || [];
    const l = all[0];
    return { count: all.length, latest: l ? { id: l.id, by: l.author_name || 'Staff', at: l.created_at, text: String(l.body || '').slice(0, 600) } : null };
  };
  const commentStudent = (s, id) => {
    const st = db.studentById(Number(id));
    if (!st || st.role !== 'student') return { err: [404, { error: 'No such student.' }] };
    if (s.role !== 'admin' && !db.canSee(s, st.id)) return { err: [403, { error: 'That student is not one of yours.' }] };
    return { st };
  };

  route('GET', /^\/api\/staff\/student\/(\d+)\/comments$/, caseworkOnly(async (req, res, s, m) => {
    const r = commentStudent(s, m[1]); if (r.err) return json(res, r.err[0], r.err[1]);
    /* ?peek=1 is the list's small "Add comment" box: it needs the names for
       @mentions, and opening it is not reading the comments. */
    const peek = String((url.parse(req.url, true).query || {}).peek || '') === '1';
    if (!peek) { try { db.markMentionsSeen(r.st.id, s.id); } catch (e) { /* not fatal */ } }
    return json(res, 200, {
      studentId: r.st.id, studentName: r.st.name,
      comments: (db.commentsFor(r.st.id) || []).map(c => commentOut(c, s)),
      people: commentPeople(r.st.id), max: COMMENT_MAX,
    });
  }));

  route('POST', /^\/api\/staff\/student\/(\d+)\/comments$/, caseworkOnly(async (req, res, s, m) => {
    const r = commentStudent(s, m[1]); if (r.err) return json(res, r.err[0], r.err[1]);
    const b = await readJson(req);
    const text = typeof (b && b.text) === 'string' ? b.text.replace(/\r\n?/g, '\n').replace(/^\s+|\s+$/g, '') : '';
    if (!text) return json(res, 422, { error: 'Write something first.', field: 'text' });
    if (text.length > COMMENT_MAX) return json(res, 422, { error: 'A comment can be at most ' + COMMENT_MAX.toLocaleString('en-IN') + ' characters — this one is ' + text.length.toLocaleString('en-IN') + '.', field: 'text' });
    const people = commentPeople(r.st.id);
    const mentioned = mentionsIn(text, people).filter(p => p.id !== Number(s.id));
    const c = db.addComment({ studentId: r.st.id, authorId: s.id, authorName: s.name || s.email, body: text, mentions: mentioned.map(p => p.id) });
    mentioned.forEach(p => {
      try { live.toStaff(p.id, 'mention', { studentId: r.st.id, studentName: r.st.name }); } catch (e) { /* the bell will show it */ }
    });
    return json(res, 200, { comment: commentOut(c, s), summary: commentSummaryOf(r.st.id), mentioned: mentioned.map(p => p.name) });
  }));

  route('DELETE', /^\/api\/staff\/student\/(\d+)\/comments\/(\d+)$/, caseworkOnly(async (req, res, s, m) => {
    const r = commentStudent(s, m[1]); if (r.err) return json(res, r.err[0], r.err[1]);
    const c = db.getComment(Number(m[2]));
    if (!c || Number(c.student_id) !== Number(r.st.id) || c.deleted_at) return json(res, 404, { error: 'That comment is not there.' });
    if (Number(c.author_id) !== Number(s.id)) return json(res, 403, { error: 'Only the person who wrote a comment can delete it.' });
    db.deleteComment(c.id);
    return json(res, 200, { deleted: c.id, summary: commentSummaryOf(r.st.id) });
  }));

  /* Undo of a delete — the author, within ten minutes (the screen offers it for six seconds). */
  route('POST', /^\/api\/staff\/student\/(\d+)\/comments\/(\d+)\/restore$/, caseworkOnly(async (req, res, s, m) => {
    const r = commentStudent(s, m[1]); if (r.err) return json(res, r.err[0], r.err[1]);
    const c = db.getComment(Number(m[2]));
    if (!c || Number(c.student_id) !== Number(r.st.id) || !c.deleted_at) return json(res, 404, { error: 'That comment is not there.' });
    if (Number(c.author_id) !== Number(s.id)) return json(res, 403, { error: 'Only the person who wrote a comment can bring it back.' });
    if (Date.now() - new Date(c.deleted_at).getTime() > 600000) return json(res, 409, { error: 'Too late to undo.' });
    db.restoreComment(c.id);
    return json(res, 200, { comment: commentOut(db.getComment(c.id), s), summary: commentSummaryOf(r.st.id) });
  }));

  /*
   * Patch 344: STAGE AND STATUS on the Students list and the file (owner's
   * spec, part 2). The model lives in stage7.js; these routes change it.
   *
   * Who: an admin, or the student's own counsellor. Moving BACK a stage is
   * admin only. Skipping ahead, moving back, holding, overriding an automatic
   * status and Visa · Refused need a reason. Every change is written to the
   * file's staff Activity (stage_changes) as one batch, which Undo reverses
   * exactly — the stage, the status, its details and any university outcome
   * it changed. Nothing here messages a student or a partner.
   */
  const STG = require('./stage7.js');
  const STG_UNDO_MS = 60000;   /* the screen offers Undo for 6 s; the server allows a minute */
  const stgSays = (stage, key) => { const x = STG.statusOf(stage, key); return x ? x.label : key; };
  const stgStageLabel = k => (STG.stageOf(k) || {}).label || k;
  const stgCanEdit = (s, st) => s.role === 'admin' || Number(st.counsellor_id) === Number(s.id);
  function stgView(s, st, now, phaseKey) {
    const C = STG.current(db, st, now, phaseKey);
    const holder = st.counsellor_id ? db.studentById(Number(st.counsellor_id)) : null;
    C.canEdit = stgCanEdit(s, st);
    C.canMoveBack = s.role === 'admin';
    C.holderName = holder ? holder.name : '';
    return C;
  }
  /* What is stored, made whole from what is shown (so the first change on a
     file that was never migrated keeps what the screen said). */
  function stgBase(st) {
    const had = STG.readStored(st);
    if (had) return JSON.parse(JSON.stringify(had));
    const C = STG.current(db, st, Date.now());
    return { key: C.stageKey, status: C.status.source === 'auto' ? null : { key: C.status.key, source: C.status.source, by: C.status.by, byId: null, at: C.status.at, note: C.status.note, details: C.status.details || {} }, hold: null, v: 0 };
  }
  const stgLastBy = st => { const c = (db.stageChanges(st.id) || []).find(x => !x.undone); return c ? c.by_name : 'somebody'; };
  function stgGuard(req, res, s, m, b) {
    const st = db.studentById(Number(m[1]));
    if (!st || st.role !== 'student') { json(res, 404, { error: 'No such student.' }); return null; }
    if (s.role !== 'admin' && !db.canSee(s, st.id)) { json(res, 403, { error: 'That student is not one of yours.' }); return null; }
    if (!stgCanEdit(s, st)) {
      const h = st.counsellor_id ? db.studentById(Number(st.counsellor_id)) : null;
      json(res, 403, { error: 'View only — ' + (h ? h.name + '’s' : 'somebody else’s') + ' student. Ask an admin or the counsellor.' }); return null;
    }
    if (!db.openFile(st)) { json(res, 409, { error: 'The file is closed. Reopen it first.' }); return null; }
    const cur = (STG.readStored(st) || { v: 0 }).v || 0;
    if (b && b.v !== undefined && b.v !== null && Number(b.v) !== Number(cur)) {
      json(res, 409, { error: 'This student was just updated by ' + stgLastBy(st) + ' — refresh to see the change.', conflict: true }); return null;
    }
    return st;
  }
  const stgText = (v, max) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, max || 1000) : '');
  const stgDay = v => { if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return ''; const d = new Date(v + 'T00:00:00Z'); return !isNaN(d) && d.toISOString().slice(0, 10) === v ? v : ''; };
  /* Save a new value, write the Activity lines, answer with the fresh row. */
  function stgCommit(res, s, st, before, after, lines, appsBefore, extra) {
    after.v = Number(before.v || 0) + 1;
    db.setStage7(st.id, after);
    const batch = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const at = new Date().toISOString();
    let first = null;
    lines.forEach((l, i) => {
      const c = db.addStageChange({ studentId: st.id, byId: s.id, byName: s.name || s.email, at, what: l.what, from: l.from, to: l.to, note: l.note || '', batch,
        before: i === 0 ? { stage7: before, apps: appsBefore || [] } : null, after: i === 0 ? { stage7: after } : null });
      if (!first) first = c;
    });
    const fresh = db.studentById(st.id);
    return json(res, 200, Object.assign({ changeId: first ? first.id : null, batch, row: stgView(s, fresh, Date.now()), changes: lines.length }, extra || {}));
  }
  /* The next stage the package does not skip, or null at the end. */
  function stgNext(key, skips) {
    for (let i = STG.stageAt(key) + 1; i < STG.STAGE_KEYS.length; i++) if (!skips.includes(STG.STAGE_KEYS[i])) return STG.STAGE_KEYS[i];
    return null;
  }
  function stgEnter(after, to, s) {
    after.key = to;
    after.status = STG.stageOf(to).auto ? null
      : { key: STG.firstStatus(to), source: 'manual', by: s.name || s.email, byId: s.id, at: new Date().toISOString(), note: '', details: {} };
  }

  route('GET', /^\/api\/staff\/student\/(\d+)\/stage$/, caseworkOnly(async (req, res, s, m) => {
    const st = db.studentById(Number(m[1]));
    if (!st || st.role !== 'student') return json(res, 404, { error: 'No such student.' });
    if (s.role !== 'admin' && !db.canSee(s, st.id)) return json(res, 403, { error: 'That student is not one of yours.' });
    return json(res, 200, {
      row: stgView(s, st, Date.now()),
      model: { stages: STG.STAGES, statuses: STG.STATUSES, ends: STG.ENDS, requests: STG.REQUESTS, centres: STG.CENTRES },
      activity: (db.stageChanges(st.id) || []).map(c => ({ id: c.id, at: c.at, by: c.by_name, what: c.what, from: c.from_label, to: c.to_label, note: c.note, undone: !!c.undone })),
    });
  }));

  route('PUT', /^\/api\/staff\/student\/(\d+)\/stage$/, caseworkOnly(async (req, res, s, m) => {
    const b = await readJson(req);
    const st = stgGuard(req, res, s, m, b); if (!st) return;
    const to = String((b && b.to) || '');
    if (STG.stageAt(to) < 0) return json(res, 400, { error: 'Choose one of the seven stages.', field: 'to' });
    const C = STG.current(db, st, Date.now());
    if (C.skips.includes(to)) return json(res, 400, { error: stgStageLabel(to) + ' is not in this student’s package.', field: 'to' });
    if (to === C.stageKey) return json(res, 200, { unchanged: true, row: stgView(s, st, Date.now()) });
    const reason = stgText(b && b.reason, 500);
    const back = STG.stageAt(to) < STG.stageAt(C.stageKey);
    if (back && s.role !== 'admin') return json(res, 403, { error: 'Only an admin can move a file back a stage.' });
    const skip = !back && to !== stgNext(C.stageKey, C.skips);
    if ((back || skip) && !reason) return json(res, 400, { error: back ? 'Say why the file is moving back.' : 'Say why the file is skipping ahead.', field: 'reason' });
    const before = stgBase(st), after = JSON.parse(JSON.stringify(before));
    stgEnter(after, to, s);
    return stgCommit(res, s, st, before, after, [{ what: 'Stage changed', from: stgStageLabel(C.stageKey), to: stgStageLabel(to), note: reason }]);
  }));

  route('PUT', /^\/api\/staff\/student\/(\d+)\/hold$/, caseworkOnly(async (req, res, s, m) => {
    const b = await readJson(req);
    const st = stgGuard(req, res, s, m, b); if (!st) return;
    const on = !!(b && b.on === true), reason = stgText(b && b.reason, 500);
    const before = stgBase(st), after = JSON.parse(JSON.stringify(before));
    if (on) {
      if (!reason) return json(res, 400, { error: 'Say why the file is on hold.', field: 'reason' });
      if (before.hold) return json(res, 200, { unchanged: true, row: stgView(s, st, Date.now()) });
      after.hold = { reason, by: s.name || s.email, byId: s.id, at: new Date().toISOString() };
      return stgCommit(res, s, st, before, after, [{ what: 'File put on hold', from: '', to: 'On hold', note: reason }]);
    }
    if (!before.hold) return json(res, 200, { unchanged: true, row: stgView(s, st, Date.now()) });
    after.hold = null;
    return stgCommit(res, s, st, before, after, [{ what: 'File resumed', from: 'On hold', to: stgStageLabel(before.key), note: '' }]);
  }));

  route('PUT', /^\/api\/staff\/student\/(\d+)\/stage-status$/, caseworkOnly(async (req, res, s, m) => {
    const b = await readJson(req) || {};
    const st = stgGuard(req, res, s, m, b); if (!st) return;
    const C = STG.current(db, st, Date.now());
    if (C.onHold) return json(res, 409, { error: 'Resume the file first.' });
    const stage = C.stageKey, S = STG.stageOf(stage), want = String(b.status || '');
    const before = stgBase(st), after = JSON.parse(JSON.stringify(before));
    const note = stgText(b.note, 1000), reason = stgText(b.reason, 500);
    const who = { by: s.name || s.email, byId: s.id, at: new Date().toISOString() };
    const fromLabel = C.status.label;
    if (want === 'auto') {
      if (!S.auto) return json(res, 400, { error: S.label + ' is set by hand — it has no automatic status.', field: 'status' });
      if (C.status.source !== 'override') return json(res, 200, { unchanged: true, row: stgView(s, st, Date.now()) });
      after.status = null;
      const autoNow = (STG.autoStatus(stage, STG.factsFor(db, st, Date.now())) || {}).key;
      return stgCommit(res, s, st, before, after, [{ what: 'Status returned to automatic', from: fromLabel, to: stgSays(stage, autoNow), note: '' }]);
    }
    const meta = STG.statusOf(stage, want);
    if (!meta) return json(res, 400, { error: '“' + want + '” is not a status of ' + S.label + '.', field: 'status' });
    if (want === C.status.key && !(S.auto && C.status.source !== 'override') && stage !== 'applying' && stage !== 'offers' && stage !== 'visa') {
      return json(res, 200, { unchanged: true, row: stgView(s, st, Date.now()) });
    }
    const d = b.details && typeof b.details === 'object' && !Array.isArray(b.details) ? b.details : {};
    const details = {};
    const uniOf = pid => C.universities.find(u => u.progId === String(pid || ''));
    const lines = [], appsBefore = [];
    let moveTo = null, extra = {};
    if (S.auto) {
      if (!reason) return json(res, 400, { error: 'Say why you are overriding the automatic status.', field: 'reason' });
      after.status = Object.assign({ key: want, source: 'override', note: reason, details: {} }, who);
      lines.push({ what: 'Status overridden in ' + S.label, from: fromLabel, to: meta.label, note: reason });
      if (want === STG.ENDS[stage] && b.moveToNextStage !== false) moveTo = stgNext(stage, C.skips);
    } else {
      /* What each hand-set status needs. */
      const need = (ok, msg, field) => { if (!ok) { json(res, 400, { error: msg, field }); return false; } return true; };
      if (stage === 'applying' && want === 'action') {
        const u = uniOf(d.progId);
        if (!need(u, 'Choose the university.', 'progId') || !need(STG.REQUESTS.includes(String(d.request || '')), 'Choose what the university asked for.', 'request')) return;
        Object.assign(details, { progId: u.progId, university: u.university, request: String(d.request) });
      }
      if (stage === 'applying' && want === 'submitted' && b.moveToNextStage === true) moveTo = stgNext(stage, C.skips);
      if (stage === 'offers' && want === 'cond') {
        const u = uniOf(d.progId);
        const conds = (Array.isArray(d.conditions) ? d.conditions : String(d.conditions || '').split('\n')).map(x => stgText(String(x), 300)).filter(Boolean).slice(0, 20);
        if (!need(u, 'Choose the university.', 'progId') || !need(conds.length, 'Write at least one condition.', 'conditions') || !need(stgDay(d.deadline), 'Give the date the conditions must be met by.', 'deadline')) return;
        Object.assign(details, { progId: u.progId, university: u.university, conditions: conds, deadline: stgDay(d.deadline) });
      }
      if (stage === 'offers' && want === 'uncond') {
        const u = uniOf(d.progId);
        if (!need(u, 'Choose the university.', 'progId') || !need(stgDay(d.deadline), 'Give the date to accept or decline by.', 'deadline')) return;
        Object.assign(details, { progId: u.progId, university: u.university, deadline: stgDay(d.deadline) });
      }
      if (stage === 'offers' && want === 'accepted') {
        const u = uniOf(d.progId);
        if (!need(u, 'Choose the university whose offer was accepted.', 'progId')) return;
        Object.assign(details, { progId: u.progId, university: u.university });
        /* That university: an offer (taken). Every other open offer: withdrawn. */
        /* An outcome only ever sits on an application at Decision (N17-03),
           so the stage moves with it. No application is created here. */
        const DEC = APPS.STAGES.findIndex(x => x.k === 'decided');
        const who2 = { name: s.name, role: s.role };
        (db.getApplications(st.id) || []).forEach(a => {
          const pid = String(a.prog_id), o = String(a.outcome || ''), stg = Number(a.stage) || 0;
          if (pid === u.progId && o === '') { appsBefore.push({ progId: pid, stage: stg, outcome: '', wrote: 'offer' }); db.putApplication(st.id, pid, DEC, 'offer', undefined, who2); }
          else if (pid !== u.progId && o === 'offer') { appsBefore.push({ progId: pid, stage: stg, outcome: 'offer', wrote: 'relinquished' }); db.putApplication(st.id, pid, DEC, 'relinquished', undefined, who2); }
        });
        if (b.moveToNextStage !== false) moveTo = stgNext(stage, C.skips);
        if (!stgNext(stage, C.skips)) extra.endsHere = 'The package ends here — close the file as Completed from the Closed list.';
      }
      if (stage === 'offers' && want === 'rejected') {
        const SENT = APPS.STAGES.findIndex(x => x.k === 'sent'), DEC = APPS.STAGES.findIndex(x => x.k === 'decided');
        (db.getApplications(st.id) || []).forEach(a => {
          const o = String(a.outcome || '');
          if (o === 'offer' || (o === '' && Number(a.stage || 0) >= SENT) || o === 'waitlist' || o === 'deferred') {
            appsBefore.push({ progId: String(a.prog_id), stage: Number(a.stage) || 0, outcome: o, wrote: 'rejected' });
            db.putApplication(st.id, String(a.prog_id), DEC, 'rejected', undefined, { name: s.name, role: s.role });
          }
        });
        extra.warning = 'The file shows as Blocked until a new plan is agreed.';
      }
      if (stage === 'visa' && want === 'booked') {
        if (!need(stgDay(d.appointmentAt), 'Give the appointment date.', 'appointmentAt') || !need(STG.CENTRES.includes(String(d.centre || '')), 'Choose the centre.', 'centre')) return;
        Object.assign(details, { appointmentAt: stgDay(d.appointmentAt), centre: String(d.centre) });
      }
      if (stage === 'visa' && want === 'more') {
        const r = stgText(d.requested, 500);
        if (!need(r, 'Say what the embassy asked for.', 'requested')) return;
        details.requested = r;
      }
      if (stage === 'visa' && want === 'refused') {
        const r = stgText(d.reason || reason, 500);
        if (!need(r, 'Give the reason for the refusal.', 'reason')) return;
        details.reason = r;
      }
      if (stage === 'visa' && want === 'approved') extra.endsHere = 'The journey ends here — close the file as Completed from the Closed list.';
      after.status = Object.assign({ key: want, source: 'manual', note, details }, who);
      lines.push({ what: 'Status changed in ' + S.label, from: fromLabel, to: meta.label, note: note || details.reason || '' });
    }
    if (moveTo) {
      const fromStage = stgStageLabel(stage);
      stgEnter(after, moveTo, s);
      lines.push({ what: 'Stage changed', from: fromStage, to: stgStageLabel(moveTo), note: '' });
    }
    return stgCommit(res, s, st, before, after, lines, appsBefore, extra);
  }));

  route('POST', /^\/api\/staff\/student\/(\d+)\/undo$/, caseworkOnly(async (req, res, s, m) => {
    const b = await readJson(req) || {};
    const st = db.studentById(Number(m[1]));
    if (!st || st.role !== 'student') return json(res, 404, { error: 'No such student.' });
    const c = db.getStageChange(Number(b.changeId));
    if (!c || Number(c.student_id) !== Number(st.id) || !c.before_json) return json(res, 404, { error: 'Nothing to undo.' });
    if (Number(c.by_id) !== Number(s.id)) return json(res, 403, { error: 'Only the person who made a change can undo it.' });
    if (c.undone) return json(res, 409, { error: 'That change was already undone.' });
    if (Date.now() - new Date(c.at).getTime() > STG_UNDO_MS) return json(res, 409, { error: 'Too late to undo — change it back instead.' });
    if (!db.openFile(st)) return json(res, 409, { error: 'The file is closed. Reopen it first.' });
    const was = JSON.parse(c.before_json), now7 = STG.readStored(st), aft = JSON.parse(c.after_json || '{}').stage7;
    if (!now7 || !aft || Number(now7.v) !== Number(aft.v)) return json(res, 409, { error: 'This student was changed again since — refresh to see it.' });
    /* And the universities it changed are still as it left them. */
    const appsNow = db.getApplications(st.id) || [];
    if ((was.apps || []).some(a => { const cur = appsNow.find(x => String(x.prog_id) === String(a.progId)); return !cur || (a.wrote && String(cur.outcome || '') !== a.wrote); })) {
      return json(res, 409, { error: 'An application was changed since — change it back by hand.' });
    }
    (was.apps || []).forEach(a => {
      const cur = (db.getApplications(st.id) || []).find(x => String(x.prog_id) === String(a.progId));
      db.putApplication(st.id, a.progId, a.stage, a.outcome, undefined, { name: s.name, role: s.role });
    });
    const restore = was.stage7 ? Object.assign({}, was.stage7, { v: Number(now7.v) + 1 }) : null;
    db.setStage7(st.id, restore);
    db.markStageUndone(c.batch);
    const first = (db.stageBatch(st.id, c.batch) || [])[0] || c;
    db.addStageChange({ studentId: st.id, byId: s.id, byName: s.name || s.email, what: 'Change undone', from: first.to_label, to: first.from_label, note: first.what });
    return json(res, 200, { undone: true, row: stgView(s, db.studentById(st.id), Date.now()) });
  }));

  /* ------ the one-off move to the new stage list (dry run first) ------ */
  function stgMigrationPlan(apply, who) {
    const all = (db.allStudents() || []).filter(st => st.role === 'student');
    const counts = {}, toClose = [], now = Date.now();
    let already = 0, moved = 0, notes = 0, notesNew = 0;
    all.forEach(st => {
      const open = db.openFile(st);
      if (STG.readStored(st)) { already++; return; }
      let ph = null; try { ph = TASKS.phaseOf(db, st, now); } catch (e) { ph = null; }
      const old = ph ? ph.label : 'Enrolled', oldKey = ph ? ph.key : 'enrolled';
      let C = null;
      try { C = STG.current(db, st, now, oldKey); } catch (e) { counts['Could not be worked out (left as it is)'] = (counts['Could not be worked out (left as it is)'] || 0) + 1; return; }
      /* A stage the package leaves out: the last stage it does have, finished. */
      if (C.skips.includes(C.stageKey)) {
        let i = STG.stageAt(C.stageKey); while (i > 0 && C.skips.includes(STG.STAGE_KEYS[i])) i--;
        const k = STG.STAGE_KEYS[i], e = STG.ENDS[k], m = STG.statusOf(k, e);
        C = Object.assign({}, C, { stageKey: k, stageLabel: STG.stageOf(k).label, status: Object.assign({}, C.status, { key: e, label: m.label, source: STG.stageOf(k).auto ? 'override' : 'manual' }) });
      }
      const k = old + ' → ' + C.stageLabel + ' · ' + C.status.label + (C.status.source === 'auto' ? ' (automatic)' : '');
      counts[k] = (counts[k] || 0) + 1;
      if (open && (oldKey === 'service' || oldKey === 'departed')) toClose.push({ id: st.id, name: st.name, was: old });
      if (apply) {
        const auto = STG.stageOf(C.stageKey).auto && C.status.source === 'auto';
        const v = { key: C.stageKey, status: auto ? null : { key: C.status.key, source: STG.stageOf(C.stageKey).auto ? 'override' : 'manual', by: 'Migration', byId: null, at: new Date().toISOString(), note: STG.stageOf(C.stageKey).auto ? 'Moved to the new stage list' : '', details: {} }, hold: null, v: 1, migrated: true };
        try {
          db.setStage7(st.id, v);
          db.addStageChange({ studentId: st.id, byId: null, byName: 'Migration', what: 'Moved to the new stage list', from: old, to: C.stageLabel + ' · ' + C.status.label, note: '' });
          moved++;
        } catch (e) { counts['Could not be saved (run again)'] = (counts['Could not be saved (run again)'] || 0) + 1; }
      }
    });
    /* Existing notes on the file (staff notes of kind "note") become comments. */
    all.forEach(st => {
      (db.staffNotes(st.id) || []).filter(n => String(n.kind || 'note') === 'note' && String(n.body || '').trim()).forEach(n => {
        notes++;
        if (db.commentFromNote(n.id)) return;
        notesNew++;
        if (apply) {
          const a = n.from_id ? db.studentById(Number(n.from_id)) : null;
          db.addCommentFromNote({ studentId: st.id, authorId: n.from_id || 0, authorName: a ? a.name : 'Staff', body: String(n.body), at: n.created_at, noteId: n.id });
        }
      });
    });
    return { students: all.length, alreadyMoved: already, toMove: apply ? 0 : all.length - already, moved,
      counts: Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ change: k, students: n })),
      toClose, notes, notesToImport: apply ? 0 : notesNew, notesImported: apply ? notesNew : 0,
      open: all.filter(st => db.openFile(st)).length, closed: all.filter(st => !db.openFile(st)).length };
  }
  route('GET', '/api/staff/stage7/migration', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    return json(res, 200, Object.assign({ dryRun: true }, stgMigrationPlan(false)));
  }));
  route('POST', '/api/staff/stage7/migration', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const b = await readJson(req) || {};
    if (b.confirm !== true) return json(res, 400, { error: 'Look at the dry run first, then confirm.' });
    const r = stgMigrationPlan(true, s);
    db.log(s.name, 'moved students to the seven stages', r.moved + ' students, ' + r.notesImported + ' notes as comments');
    return json(res, 200, Object.assign({ dryRun: false }, r));
  }));

  /* Patch 293: the pieces of work behind one number on the work board.
     ?owner=<id | 0 for nobody | all>&kind=<key | all>&state=all|open|done|late|week */
  route('GET', '/api/staff/command/work', caseworkOnly(async (req, res, s) => {
    const q = url.parse(req.url, true).query;
    json(res, 200, commandCentre(s, Date.now(), {
      owner: /^\d+$/.test(String(q.owner || '')) ? Number(q.owner) : 'all',
      kind: String(q.kind || 'all').slice(0, 20), state: String(q.state || 'all').slice(0, 10) }));
  }));

  /* Patch 201: every SLA in one place — the four clocks here, the steps of
     the journey through /api/staff/task-rules. */
  route('GET', '/api/staff/command/sla', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    return json(res, 200, { clocks: commandSlaOf(), defaults: COMMAND_SLA_DEFAULT, on: SLASW.isOn() });
  }));
  route('PUT', '/api/staff/command/sla', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const b = await readJson(req);
    /* Patch 336: {on: true|false} switches the office's SLA clocks. Sent on
       its own or with the limits; the limits are kept either way. */
    let switched = null;
    if (b && Object.prototype.hasOwnProperty.call(b, 'on')) {
      if (typeof b.on !== 'boolean') return json(res, 422, { error: 'SLA clocks are on or off.', field: 'on' });
      if (b.on !== SLASW.isOn()) {
        SLASW.set(b.on, s.name);
        switched = b.on;
        db.log(s.name, b.on ? 'switched the SLA clocks on' : 'switched the SLA clocks off', '');
      }
    }
    const keep = {};
    for (const k of Object.keys(COMMAND_SLA_DEFAULT)) {
      if (b[k] == null || b[k] === '') continue;
      const n = Number(b[k]);
      if (!Number.isFinite(n) || n < 1 || n > 24 * 60) {
        return json(res, 422, { error: 'An SLA is between 1 hour and 60 days.', field: k });
      }
      keep[k] = Math.round(n);
    }
    const before = commandSlaOf();
    if (Object.keys(keep).some(k => keep[k] !== before[k])) {
      db.setContent('commandSla', Object.assign({}, before, keep), s.name);
      db.log(s.name, 'changed the SLAs', Object.keys(keep).filter(k => keep[k] !== before[k]).map(k => k + ' ' + keep[k] + ' h').join(', '));
    }
    return json(res, 200, { clocks: commandSlaOf(), on: SLASW.isOn(), switched });
  }));

  /*
   * Round 178 (BUG-087 / 088 / 089): THE BOARD, ONE ROW PER STUDENT.
   *
   *   GET /api/staff/tasks?view=students[&need=live|now|late|upcoming|done|all]
   *                                    [&who=<staff id>|none][&phase=<key>]
   *   → { students: [{ studentId, student, counsellorId, counsellor, phase,
   *        need, current, latestDone, nextLocked, progress:{done,total},
   *        overdue, open, steps:[…TASKS.timeline steps] }],
   *       total, counts: { students, overdue, now, upcoming, finished,
   *        late (overdue steps), open (steps that are work now) } }
   *
   * `need`: live = everybody with something left (the default, "Still to
   * do"); now = overdue or due inside a week; late = overdue; upcoming =
   * nothing due inside a week; done = finished work, latest first; all.
   * Sorted by urgency — most overdue first, then soonest due, then undated.
   * The counts are over the reader's students after `who` and `phase`, before
   * `need`, so the filter chips do not change as you click them.
   */
  function studentBoard(s, q, every, now) {
    const by = new Map();
    every.forEach(t => {
      const k = Number(t.student_id);
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(t);
    });
    const who = q.get('who') || '';
    const phase = q.get('phase') || '';
    const need = q.get('need') || q.get('state') || 'live';
    const out = [];
    by.forEach((list, sid) => {
      if (s.role !== 'admin' && !db.canSee(s, sid)) return;
      const st = db.studentById(sid);
      if (!st || st.role !== 'student') return;
      if (!list.some(t => String(t.status) !== 'dropped')) return;
      const cid = st.counsellor_id ? Number(st.counsellor_id) : null;
      if (who === 'none' ? cid != null : who && String(cid) !== String(who)) return;
      let ph = null;
      try { ph = TASKS.phaseOf(db, st, now); } catch (e) { ph = null; }
      if (phase && (!ph || ph.key !== phase)) return;
      let tl = null;
      try { tl = TASKS.timeline(db, st, now, list); } catch (e) { tl = null; }
      if (!tl) return;
      out.push(Object.assign({
        studentId: sid, student: st.name || 'Unknown',
        counsellorId: cid, counsellor: cid ? ((db.studentById(cid) || {}).name || '') : '',
        phase: ph ? { key: ph.key, label: ph.label } : null,
      }, tl));
    });
    const counts = {
      students: out.filter(x => x.need !== 'finished').length,
      overdue: out.filter(x => x.need === 'overdue').length,
      now: out.filter(x => x.need === 'now').length,
      upcoming: out.filter(x => x.need === 'upcoming').length,
      finished: out.filter(x => x.need === 'finished').length,
      late: out.reduce((n, x) => n + x.overdue, 0),
      open: out.reduce((n, x) => n + x.open, 0),
    };
    let rows = out;
    if (need === 'live') rows = out.filter(x => x.need !== 'finished');
    else if (need === 'now') rows = out.filter(x => x.need === 'overdue' || x.need === 'now');
    else if (need === 'late' || need === 'overdue') rows = out.filter(x => x.need === 'overdue');
    else if (need === 'upcoming') rows = out.filter(x => x.need === 'upcoming');
    else if (need === 'done' || need === 'finished') rows = out.filter(x => x.latestDone);
    const rank = { overdue: 0, now: 1, upcoming: 2, finished: 3 };
    if (need === 'done' || need === 'finished') {
      rows.sort((a, b) => String(b.latestDone.doneAt).localeCompare(String(a.latestDone.doneAt))
        || a.student.localeCompare(b.student));
    } else {
      rows.sort((a, b) => {
        const ca = a.current, cb = b.current;
        return (rank[a.need] - rank[b.need])
          || ((cb && cb.overdue ? cb.over : 0) - (ca && ca.overdue ? ca.over : 0))
          /* soonest first; undated after every dated one */
          || String((ca && ca.due) || '9999').localeCompare(String((cb && cb.due) || '9999'))
          || a.student.localeCompare(b.student);
      });
    }
    return { students: rows.slice(0, 400), total: rows.length, counts };
  }

  /** The board. Everything the reader is allowed to see, filtered. */
  route('GET', '/api/staff/tasks', caseworkOnly(async (req, res, s) => {
    const q = new URL(req.url, 'http://x').searchParams;
    const now = Date.now();
    /* CNS-01: counted after the derived completions, like every other screen. */
    const every = TASKS.effectiveAll(db, db.allTasks(), now);
    let rows = every;
    if (s.role !== 'admin') {
      /* Theirs by assignment of the student, not only by the owner column: a
         file handed to them last week still carries last month's owner on its
         older tasks, and hiding those would hide the backlog they inherited. */
      rows = rows.filter(t => db.canSee(s, Number(t.student_id)));
    }
    const who = q.get('who');
    if (who === 'none') rows = rows.filter(t => TASKS.ownerOf(db, t) == null);
    else if (who) rows = rows.filter(t => String(TASKS.ownerOf(db, t)) === String(who));
    const student = q.get('student');
    if (student) rows = rows.filter(t => String(t.student_id) === String(student));
    const state = q.get('state') || 'live';
    if (state === 'late') rows = rows.filter(t => TASKS.isLate(t, now));
    else if (state === 'live') rows = rows.filter(t => !TASKS.CLOSED.has(String(t.status)));
    else if (state !== 'all') rows = rows.filter(t => String(t.status) === state);
    /* The funnel is over everybody the reader may see, before the filters —
       a count that changes when you click a filter is a count nobody
       trusts. */
    let funnel = [];
    try {
      const mine = s.role === 'admin' ? null
        : new Set((db.allStudents() || []).filter(st => db.canSee(s, Number(st.id)))
            .map(st => Number(st.id)));
      funnel = TASKS.funnel(db, now, mine);
    } catch (e) { funnel = []; }
    /* A phase filter, so clicking a funnel step shows exactly those files. */
    const phase = q.get('phase');
    if (phase) {
      const inPhase = new Set();
      (db.allStudents() || []).forEach(st => {
        try { if ((TASKS.phaseOf(db, st, now) || {}).key === phase) inPhase.add(Number(st.id)); }
        catch (e) {}
      });
      rows = rows.filter(t => inPhase.has(Number(t.student_id)));
    }
    /* Round 178 (BUG-087/088/089): one row per student — see studentBoard. */
    if (q.get('view') === 'students') {
      return json(res, 200, Object.assign(studentBoard(s, q, every, now), {
        funnel,
        people: scoreboard(s.role === 'admin' ? every
          : every.filter(t => db.canSee(s, Number(t.student_id))), now),
      }));
    }
    const shaped = rows.map(t => taskShape(t, now));
    return json(res, 200, {
      tasks: shaped.slice(0, 600),
      total: shaped.length,
      funnel,
      /* The scoreboard is over everything the reader may see, not over the
         filtered page — a percentage that changes when you click a filter is
         a percentage nobody trusts. */
      people: scoreboard(s.role === 'admin' ? every
        : every.filter(t => db.canSee(s, Number(t.student_id))), now),
      counts: {
        /* Late means PAST the day, not on it. */
        late: shaped.filter(t => t.over != null && t.over > 0).length,
        open: shaped.filter(t => t.status === 'open' || t.status === 'doing').length,
      },
    });
  }));

  /** One file's list, brought up to date first. */
  route('GET', /^\/api\/staff\/student\/(\d+)\/tasks$/,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
      const now = Date.now();
      let rows = [];
      try { rows = TASKS.syncTasks(db, db.studentById(id), now); }
      catch (e) { rows = db.tasksFor(id); }
      try { rows = TASKS.effectiveTasks(db, id, rows, now); } catch (e) { /* as stored */ }
      let timeline = null;
      try { timeline = TASKS.timeline(db, db.studentById(id), now, rows); } catch (e) { timeline = null; }
      return json(res, 200, { tasks: rows.map(t => taskShape(t, now)), timeline });
    }));

  /** A task somebody thought of that no template covers. */
  route('POST', /^\/api\/staff\/student\/(\d+)\/tasks$/,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      const st = db.studentById(id);
      if (!st) return json(res, 404, { error: 'No such student' });
      if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
      const b = await readJson(req);
      const title = str(b.title, 140);
      if (!title) return json(res, 422, { error: 'A task needs a name' });
      const due = day(b.due);
      if (!due) {
        return json(res, 422, { error: 'A task needs a real date it has to be finished by' });
      }
      /* The whole feature is about dates being met. A date already gone is
         either a typo or a record of something that should be marked done,
         and both are better caught here than argued about later. */
      /* Today in Hyderabad, which is where the office is and what every
         other date in this feature means. Against the UTC day, a task
         created between midnight and half past five in the morning could be
         given a date that was already yesterday, and went straight onto the
         late list. */
      if (DAYS.isPast(due, Date.now())) {
        return json(res, 422, { error: 'That date has already passed. Pick today or later.' });
      }
      let ownerId = st.counsellor_id || s.id;
      if (s.role === 'admin' && b.ownerId != null && b.ownerId !== '') {
        const o = ownerOrNull(b.ownerId);
        if (!o.ok) return json(res, 422, { error: 'That is not somebody on the team' });
        ownerId = o.id;
      }
      const t = db.addTask({
        studentId: id, ownerId, key: 'custom', title, progId: '',
        dueAt: due, basis: 'sla', status: 'open', source: 'manual',
        note: str(b.note, 2000) || '',
      });
      db.log(s.name, 'added a task', st.name + ' — ' + title + ' (by ' + due + ')');
      if (ownerId && Number(ownerId) !== Number(s.id)) {
        live.toStaff(ownerId, 'task', { studentId: id, studentName: st.name, title });
      }
      return json(res, 200, { task: taskShape(t, Date.now()) });
    }));

  /*
   * N17-05 (16 Oct): THE VISA DECISION, and the travel date.
   *
   * There was no step for the result: after "Visa application filed" the
   * journey went to Departed with nothing asking whether the visa came. The
   * decision is granted / refused / more documents asked; granted and
   * refused need the visa decision letter on file; a refusal re-opens the
   * visa steps; Departed needs granted AND a travel date. The student hears
   * once per decision — not on a repeat save, not on a travel-date change.
   */
  route('PUT', /^\/api\/staff\/student\/(\d+)\/visa$/, caseworkOnly(async (req, res, s, m) => {
    const id = Number(m[1]);
    const st = db.studentById(id);
    if (!st || st.role !== 'student') return json(res, 404, { error: 'No such student' });
    if (!db.canSee(s, id)) return json(res, 403, { error: 'That student is not assigned to you' });
    const b = await readJson(req);
    const out = TASKS.setVisa(db, st, { decision: b.decision, travelDate: b.travelDate },
      { id: s.id, name: s.name });
    if (out.status !== 200) return json(res, out.status, { error: out.error });
    if (out.changed) {
      db.log(s.name, 'recorded a visa decision', st.name + ' — ' + (out.visa.decision || 'cleared'));
      notice(id, 'Update on your visa — ' + out.said + '.', s.name);
      try { pingThread(id); } catch (e) { /* the message is on the file */ }
    } else if (b.travelDate !== undefined) {
      db.log(s.name, 'set a travel date', st.name + ' — ' + (out.visa.travelDate || 'cleared'));
    }
    let phase = null;
    try { phase = TASKS.phaseOf(db, st); } catch (e) { phase = null; }
    return json(res, 200, { visa: out.visa, changed: out.changed, phase });
  }));

  /** Marking it done, moving the date, handing it on. */
  route('PUT', /^\/api\/staff\/task\/(\d+)$/, caseworkOnly(async (req, res, s, m) => {
    const t = db.getTask(Number(m[1]));
    if (!t) return json(res, 404, { error: 'No such task' });
    if (!db.canSee(s, Number(t.student_id))) {
      return json(res, 403, { error: 'That student is not assigned to you' });
    }
    const b = await readJson(req);
    const patch = {};
    if (b.status != null) {
      const want = str(b.status, 20);
      if (!want || !TASKS.STATUSES.includes(want)) {
        return json(res, 422, { error: 'That is not a state a task can be in' });
      }
      /* N17-01 / N17-05: a step the file cannot back up is not ticked —
         "documents collected" at 0 of 10, "visa documents ready" with the
         visa file unverified, the visa decision by hand. */
      if (want === 'done' && String(t.status) !== 'done') {
        let why = '';
        try { why = TASKS.doneBlock(db, db.studentById(t.student_id), t); } catch (e) { why = ''; }
        /* Patch 286: "exceptional approval, with some comment" — a documents
           step may be closed without every required document when the person
           closing it writes why. Patch 330: and so may EVERY step — one whose
           evidence is not on the file, or one still locked behind an earlier
           step. Kept on the file with their name, the time and what was
           stopping it; written to the audit log. */
        let lock = '';
        if (!why && b.exception != null) { try { lock = TASKS.lockReasonOf(db, db.studentById(t.student_id), t); } catch (e) { lock = ''; } }
        if ((why || lock) && b.exception != null) {
          const st0 = db.studentById(t.student_id);
          const ex = TASKS.setDocException(db, st0, String(t.task_key), b.exception, s, why || lock);
          if (ex.status !== 200) return json(res, ex.status, { error: ex.error });
          db.log(s.name, 'exceptional approval', (st0 || {}).name + ' — ' + t.title + ' — without: '
            + ex.exception.missing.join(', ') + ' — “' + ex.exception.note + '”');
          why = '';
        } else if (b.exception != null) {
          return json(res, 409, { error: 'Nothing is stopping this step — tick it as usual.' });
        }
        if (why) return json(res, 409, { error: why, locked: true, canException: true });
      }
      /* Reopening a step that was closed by exception withdraws the approval. */
      if (want !== 'done' && String(t.status) === 'done') {
        try {
          if (TASKS.clearDocException(db, db.studentById(t.student_id), String(t.task_key), s)) {
            db.log(s.name, 'withdrew an exceptional approval', (db.studentById(t.student_id) || {}).name + ' — ' + t.title);
          }
        } catch (e) { /* the reopen still stands */ }
      }
      patch.status = want;
      patch.by = s.id;
      /* A task being reopened is owed again, so it is allowed to raise its
         voice again. */
      if (String(b.status) !== 'done' && String(b.status) !== 'dropped') patch.breachedAt = null;
    }
    if (b.title != null) {
      const title = str(b.title, 140);
      if (!title) return json(res, 422, { error: 'A task needs a name' });
      patch.title = title;
    }
    if (b.due != null) {
      const asked = str(b.due, 10);
      /* Clearing the date is allowed: it puts the task back to waiting. */
      const due = asked ? day(asked) : '';
      if (asked && !due) return json(res, 422, { error: 'That is not a real date' });
      /* A date in the past IS allowed here, unlike on creation. Creating a
         task already overdue is a typo; re-dating one to record what was
         actually agreed last week is the office correcting its own record,
         and refusing that would only push people to lie about the date. */
      patch.dueAt = due || null;
      /* A date somebody typed is no longer a date the generator owns, so it
         stops being moved when a deadline shifts — and the row says so. */
      patch.basis = 'set';
    }
    if (b.note != null) {
      const note = str(b.note, 2000);
      if (note == null) return json(res, 422, { error: 'A note has to be text' });
      patch.note = note;
    }
    if (b.ownerId !== undefined) {
      if (s.role !== 'admin') {
        return json(res, 403, { error: 'Only an administrator can move a task to somebody else' });
      }
      const o = ownerOrNull(b.ownerId);
      if (!o.ok) return json(res, 422, { error: 'That is not somebody on the team' });
      patch.ownerId = o.id;
    }
    const out = db.updateTask(t.id, patch);
    if (b.status != null) {
      db.log(s.name, 'task ' + String(b.status),
        (db.studentById(t.student_id) || {}).name + ' — ' + t.title);
    }
    return json(res, 200, { task: taskShape(out, Date.now()) });
  }));

  /* Only the hand-made ones, and only by an administrator. A generated task
     deleted here comes straight back on the next sweep, which looks like a
     bug; the honest way to retire one is to mark it dropped. */
  route('DELETE', /^\/api\/staff\/task\/(\d+)$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const t = db.getTask(Number(m[1]));
    if (!t) return json(res, 404, { error: 'No such task' });
    if (String(t.source) !== 'manual') {
      return json(res, 409, {
        error: 'That task comes from the standard list, so removing it would only bring it '
             + 'back tomorrow. Mark it “does not apply” instead.',
      });
    }
    db.deleteTask(t.id);
    db.log(s.name, 'removed a task', (db.studentById(t.student_id) || {}).name + ' — ' + t.title);
    return json(res, 200, { ok: true });
  }));

  /*
   * ============================== asking, and being answered ==============
   *
   * The office can already see what is late. What it could not do was ask
   * about it and have the answer land somewhere other than a phone call
   * nobody wrote down.
   */

  /** The counsellor's answer to something the office asked. */
  route('POST', /^\/api\/staff\/note\/(\d+)\/reply$/,
    caseworkOnly(async (req, res, s, m) => {
      const q = db.getStaffNote(Number(m[1]));
      if (!q) return json(res, 404, { error: 'No such question' });
      if (String(q.kind) !== 'question') {
        return json(res, 409, { error: 'That was a note, not a question — there is nothing to answer.' });
      }
      const sid = Number(q.student_id);
      if (!db.canSee(s, sid)) return json(res, 403, { error: 'That student is not assigned to you' });
      const b = await readJson(req);
      const body = typeof b.body === 'string' ? b.body.trim().slice(0, 2000) : '';
      if (!body) return json(res, 422, { error: 'Write an answer first' });
      /* A second answer to a question already answered is allowed, on
         purpose. "Filing Thursday" followed by "it went out this morning" is
         two useful facts, and refusing the second would send the counsellor
         to the phone — which is the thing this whole screen exists to stop.
         Only the first stamps answered_at, so the question does not reopen
         and the office's list does not flicker.
         The answer goes back to whoever asked, not to whoever happens to be
         an administrator today. */
      db.addStaffNote(sid, s.id, q.from_id, body, { kind: 'answer', parentId: q.id, taskId: q.task_id });
      const st = db.studentById(sid) || {};
      db.log(s.name, 'answered the office', st.name + ' — ' + body.slice(0, 60));
      live.toStaff(q.from_id, 'guidance', { studentId: sid, studentName: st.name, answer: true });
      const asker = db.studentById(q.from_id);
      if (asker && asker.email && !live.isOnline('staff', asker.id)) {
        if (push) {
          push.toStaff(asker.id, {
            title: s.name + ' answered you about ' + st.name,
            body: body.slice(0, 120),
            url: (siteUrl || '') + '/admin#tasks',
            tag: 'answer-' + sid,
          }).catch(() => {});
        }
        notify.notify({
          to: asker.email, phone: asker.phone,
          email: EMAILS.staffChase({
            toName: asker.name, fromName: s.name, studentName: st.name, body, siteUrl,
          }),
        }).catch(() => {});
      }
      return json(res, 200, { notes: db.staffNotes(sid).map(guideShape) });
    }));

  /**
   * Every question the office has asked, across every file.
   *
   * Open ones first and oldest first, because a question asked nine days ago
   * that nobody has answered is a bigger problem than the task it was about.
   */
  route('GET', '/api/staff/questions', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const now = Date.now();
    const shape = q => {
      const st = db.studentById(q.student_id) || {};
      const answers = db.staffNotes(q.student_id)
        .filter(n => String(n.kind) === 'answer' && Number(n.parent_id) === Number(q.id));
      return {
        id: q.id, studentId: q.student_id, student: st.name || 'Unknown',
        to: (db.studentById(q.to_id) || {}).name || '',
        toId: q.to_id || null,
        body: q.body, at: q.created_at,
        /* The task itself, so asking again is the same question about the
           same thing and lands linked and correctly dated. */
        taskId: q.task_id || null,
        about: q.task_id ? ((db.getTask(q.task_id) || {}).title || '') : '',
        over: q.task_id ? TASKS.lateness(db.getTask(q.task_id), now) : null,
        waitingDays: Math.floor((now - new Date(q.created_at).getTime()) / 864e5),
        answered: q.answered_at || '',
        answers: answers.map(a => ({
          body: a.body, at: a.created_at,
          from: (db.studentById(a.from_id) || {}).name || '',
        })),
      };
    };
    const all = db.allQuestions().map(shape);
    return json(res, 200, {
      open: all.filter(q => !q.answered).sort((a, b) => b.waitingDays - a.waitingDays),
      answered: all.filter(q => q.answered).slice(0, 40),
    });
  }));

  /**
   * What one counsellor did over the last N days.
   *
   * "What have you done since one week, what tasks have you completed" —
   * answered off the record rather than asked of the person, so the office
   * walks into the conversation already knowing.
   */
  route('GET', /^\/api\/staff\/counsellor\/(\d+)\/activity$/,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      /* An administrator may read anyone's; anybody else may read only their
         own, which is the difference between a management tool and
         surveillance between colleagues. */
      if (s.role !== 'admin' && Number(s.id) !== id) {
        return json(res, 403, { error: 'That is not your record' });
      }
      const who = db.studentById(id);
      if (!who) return json(res, 404, { error: 'No such person' });
      const days = Number(new URL(req.url, 'http://x').searchParams.get('days')) || 7;
      return json(res, 200, {
        person: { id: who.id, name: who.name },
        activity: TASKS.activityOf(db, id, days),
      });
    }));

  /** The standard list and its days, as the office has them. */
  route('GET', '/api/staff/task-rules', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    return json(res, 200, TASKS.ruleSettings(db));
  }));

  route('PUT', '/api/staff/task-rules', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const b = await readJson(req);
    /* saveRules rebuilds the whole block from what it is handed, so anything
       that is not a map of rules resets every SLA in the office to its
       default and re-dates every open task — silently, with a 200. A body
       that does not carry rules is a mistake, not an instruction to wipe. */
    const asked = Object.prototype.hasOwnProperty.call(b, 'rules') ? b.rules : b;
    if (!asked || typeof asked !== 'object' || Array.isArray(asked)) {
      return json(res, 422, { error: 'Send the standard list as a set of rules.' });
    }
    if (!Object.keys(asked).length) {
      return json(res, 422, {
        error: 'That would clear every rule in the standard list. Switch the steps you do not '
             + 'want off individually instead.',
      });
    }
    /* The service SLA travels with the rules, in the same block — and is
       checked here rather than silently ignored. Out of range used to
       return 200, store nothing, and reset the office's own figure to the
       default: the worst combination, because the screen said Saved. */
    if (b.serviceSla != null && b.serviceSla !== '') {
      /* A number or a numeric string, and nothing else. `Number([])` is 0,
         so an empty array arriving here meant "every service is due the day
         it is bought" — the same trap the reader in tasks.js already guards
         against, one layer up. */
      const ok = typeof b.serviceSla === 'number'
        || (typeof b.serviceSla === 'string' && b.serviceSla.trim() !== '');
      const n = ok ? Number(b.serviceSla) : NaN;
      if (!Number.isFinite(n) || n < 0 || n > 365) {
        return json(res, 422, {
          error: 'Give a service between 0 and 365 days.',
        });
      }
      asked.serviceSla = Math.round(n);
    }
    /* Patch 210: the one step clock, in hours. */
    if (b.stepHours != null && b.stepHours !== '') {
      const h = Number(b.stepHours);
      if (!Number.isFinite(h) || h < 0 || h > 1440) return json(res, 422, { error: 'Give the step time in hours, between 0 and 1440 (60 days).' });
      asked.stepHours = h;
    }
    const rules = TASKS.saveRules(db, asked, s.name);
    /* The new days apply to work not yet done, at once rather than tomorrow:
       an administrator who shortens an SLA and sees nothing change assumes it
       did not save. */
    try { TASKS.syncAll(db); } catch (e) {}
    db.log(s.name, 'changed the task rules', '');
    return json(res, 200, TASKS.ruleSettings(db));
  }));

  /* Patch 262 (owner, 4 Nov: "only the 2 orders I bought today should
     remain"): an unpaid order off the book — a test buy, an abandoned card
     session. Super administrator only, and the store refuses anything money
     has touched. */
  route('DELETE', /^\/api\/staff\/orders\/([A-Za-z0-9-]{3,30})$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (superOnly(s, res)) return;
    const r = db.deleteUnpaidOrder(m[1]);
    if (r.error) return json(res, 409, { error: r.error });
    db.log(s.name || s.email, 'Unpaid order removed', r.reference);
    return json(res, 200, { ok: true, reference: r.reference });
  }));
  route('GET', '/api/staff/orders', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    /* Every account, not every student: an order that points at a staff
       account (F1, before the repair) has to be NAMED as such, with its
       role, so the screen never offers to open it as a student file. */
    const ctx = {
      people: new Map(db.allAccounts().map(p => [Number(p.id), p])),
      payments: db.paymentsByOrder(),
    };
    /* Patch 338: orders of a student an admin deleted say so. */
    let deletedRefs = {};
    try { deletedRefs = db.content('deletedStudents') || {}; } catch (e) { deletedRefs = {}; }
    const orders = db.allOrders().map(o => Object.assign(orderRow(o, ctx),
      !o.student_id && deletedRefs[String(o.reference)] ? { deletedStudent: true } : {}));
    return json(res, 200, {
      orders,
      grossPaise: orders.reduce((a, o) => a + o.grossPaise, 0),
      /* The two figures the book's header shows (F2), net of refunds. */
      receivedPaise: orders.reduce((a, o) => a + o.receivedPaise, 0),
      outstandingPaise: orders.filter(o => MONEY.EARNED.has(o.status))
        .reduce((a, o) => a + o.outstandingPaise, 0),
      refundedPaise: orders.reduce((a, o) => a + o.refundedPaise, 0),
      guests: orders.filter(o => !o.studentId && !o.deletedStudent).length,
      /* Rows still on a non-student account — zero after the start-up repair. */
      mislinked: orders.filter(o => o.studentId && !o.isStudent).length,
    });
  }));

  /*
   * Send a student their way in.
   *
   * The office could create an account and see its password once, on one
   * screen, and then had to get it to the student somehow — read out over the
   * phone, typed into WhatsApp. This does it properly: a link that sets a
   * password, good for seven days, used once.
   *
   * The link comes back in the response as well as going by email, because
   * email does not leave this building until SMTP is configured. Telling the
   * office "sent" while the message sits in a folder would be a lie they only
   * discover when a student says they never got it — so the answer says which
   * of the two actually happened, and hands over the link either way.
   */
  route('POST', /^\/api\/staff\/students\/(\d+)\/invite$/,
    caseworkOnly(async (req, res, s, m) => {
      const id = Number(m[1]);
      const student = db.studentById(id);
      if (!student) return json(res, 404, { error: 'No such student.' });

      /* A counsellor may only do this for their own. The rule is the same one
         that governs every other student action, and it is enforced here
         rather than by hiding the button. */
      if (!db.canSee(s, id)) {
        return json(res, 403, { error: 'That student is not assigned to you.' });
      }

      const token = newToken();
      db.createReset(token, student.id, 60 * 24 * 7);
      const link = siteUrl + '/login?token=' + token;

      const out = await mail.send(Object.assign({ to: student.email }, EMAILS.invite({
        name: student.name, email: student.email, link, days: 7, siteUrl,
      }))).catch(e => ({ ok: false, mode: 'error', error: e.message }));

      db.log(s.name, 'Sign-in link sent', student.email
        + (out && out.ok && out.mode !== 'outbox' ? ' — by email' : ' — written to the outbox'));

      return json(res, 200, {
        email: student.email,
        link,
        sent: !!(out && out.ok && out.mode !== 'outbox'),
        mode: (out && out.mode) || 'unknown',
        days: 7,
      });
    }));

  /* --------------------------------------------------------------- people */
  /*
   * Adding a counsellor.
   *
   * On a laptop the three demo accounts are created by the seeder, so this was
   * never needed. On a public address SEED_DEMO is off, and without this the
   * organisation is one administrator and nobody to answer the chat — and no
   * way in the interface to change that. The only route would be editing the
   * database by hand, which is not a route.
   */

  route('GET', '/api/staff/people', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    ensureSuper();
    const rows = db.staffByRole('counsellor')
      .concat(db.staffByRole('editor'))
      .concat(db.staffByRole('admin'))
      /* Partner agencies sit on this list too. They are not staff — every
         staff endpoint refuses them — but this is the screen where somebody
         creates one, and a partner nobody can see is a partner nobody can
         reset the password of. */
      .concat(db.staffByRole('partner'));
    return json(res, 200, {
      people: rows.map(p => ({
        id: p.id, name: p.name, email: p.email, phone: p.phone || '', role: p.role,
        perms: db.permsOf(p),
        /* Patch 201 */
        level: levelOf(p), super: Number(p.super) === 1, manager: Number(p.manager) === 1,
        kind: kindOf(p), scope: db.scopeOf(p), status: p.status || 'active',
        createdAt: p.created_at,
        /* For a partner this is how many students they have introduced; for
           everybody else it is how many files they are carrying. */
        /* Patch 177 (item 12): a counsellor's caseload is their OPEN files
           (store.openFile) — the same number the overview's team card and
           the counsellor picker show; `closedFiles` says the rest. */
        /* Patch 289: a B2B counsellor login belongs to an agency; the agency's
           own row says how many counsellor logins it has (of ten). */
        agencyId: p.role === 'partner' && Number(p.partner_id) ? Number(p.partner_id) : null,
        agency: p.role === 'partner' && Number(p.partner_id) ? ((db.studentById(Number(p.partner_id)) || {}).name || '') : '',
        b2bRole: p.role !== 'partner' ? '' : Number(p.partner_id) ? 'counsellor' : 'admin',
        b2bCounsellors: p.role === 'partner' && !Number(p.partner_id)
          ? db.partners().filter(x => Number(x.partner_id) === Number(p.id)).length : 0,
        caseload: p.role === 'partner' && Number(p.partner_id)
          ? db.partnerStudents(Number(p.partner_id)).filter(st => Number(st.partner_owner_id) === Number(p.id)).length
          : p.role === 'partner'
          ? db.partnerStudentCount(p.id)
          : db.allStudents().filter(st => Number(st.counsellor_id) === p.id && db.openFile(st)).length,
        closedFiles: p.role === 'partner' ? 0
          : db.allStudents().filter(st => Number(st.counsellor_id) === p.id && !db.openFile(st)).length,
      })).sort((a, b) => a.name.localeCompare(b.name)),
      me: s.id, meSuper: isSuper(s),
      countries: ISO_COUNTRIES.all().map(c => ({ code: c.code, name: c.name })),
    });
  }));

  route('POST', '/api/staff/people', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const b = await readJson(req);
    const name = String(b.name || '').trim().slice(0, 80);
    const email = String(b.email || '').trim().toLowerCase();
    /* `student` is here as well as the three staff roles. A counsellor sitting
       with a walk-in should be able to make them an account there and then,
       and it is also the only way to get a test login onto a live site without
       putting a seeded password in an environment variable. */
    const role = ['admin', 'editor', 'counsellor', 'student', 'partner'].includes(b.role)
      ? b.role : 'counsellor';
    const phone = String(b.phone || '').trim();
    /* Patch 201: only a super administrator makes administrators. */
    if ((role === 'admin' || b.super) && !isSuper(s)) {
      return json(res, 403, { error: 'Only a super administrator can add an administrator.' });
    }
    if (role === 'counsellor' && b.manager && !cleanScope(b.scope)) {
      return json(res, 422, { error: 'A country admin needs at least one country.' });
    }

    if (!name) return json(res, 422, { error: 'They need a name' });
    if (!validEmail(email)) return json(res, 422, { error: 'That email address is not valid' });
    if (phone && !anyPhone(phone)) {
      return json(res, 422, { error: 'That is not a phone number — digits only, with the country code if it is not Indian (+49 89 2019 4090).' });
    }
    if (db.studentByEmail(email)) {
      return json(res, 409, { error: 'Somebody already has that email address on this site' });
    }
    /* Patch 289: a B2B COUNSELLOR login, made here for an agency that asked
       for one. `agencyId` is the agency's own (admin) account; ten at most. */
    let agency = null;
    if (b.agencyId != null && b.agencyId !== '') {
      if (role !== 'partner') return json(res, 422, { error: 'Only a B2B login can belong to an agency.' });
      agency = db.studentById(Number(b.agencyId));
      if (!agency || agency.role !== 'partner' || Number(agency.partner_id)) {
        return json(res, 404, { error: 'That is not a B2B agency. Choose the agency\u2019s admin account.' });
      }
      const have = db.partners().filter(x => Number(x.partner_id) === Number(agency.id)).length;
      if (have >= MAX_PARTNER_COUNSELLORS) {
        return json(res, 409, { error: agency.name + ' already has ' + MAX_PARTNER_COUNSELLORS
          + ' counsellor logins, which is the most an agency can have. Remove one first.' });
      }
    }

    /* A password nobody has chosen, shown once. An admin inventing passwords
       for their staff is how "Glovels@123" ends up on four accounts. */
    const password = String(b.password || '') || newPassword();
    /* A student's own sign-up accepts eight; holding an account made FOR them
       to a longer one would mean a counsellor reading out a password the
       student could not then choose for themselves. */
    const floor = role === 'student' ? 8 : 10;
    if (password.length < floor) {
      return json(res, 422, {
        error: 'A password for ' + (role === 'student' ? 'a student' : 'a staff')
             + ' account needs at least ' + floor + ' characters',
      });
    }
    const salt = newSalt();
    const person = db.createStudent(email, name, phone, hashPassword(password, salt), salt, role);
    /* We chose this password, so it opens exactly one thing: the screen that
       replaces it. */
    db.setMustChange(person.id, true);
    mail.send(Object.assign({ to: person.email }, EMAILS.credentials({
      name: person.name, email: person.email, password, siteUrl,
      role: role === 'student' ? 'student' : role, madeBy: s.name,
    }))).catch(() => {});

    /* An editor with no permissions can sign in and see nothing, which reads as
       a broken account rather than a careful one. If none were asked for, give
       the one the role exists for. */
    let perms = Array.isArray(b.perms) ? b.perms : [];
    if (role === 'editor' && !perms.length) perms = ['content'];
    /* Patch 314: a counsellor looks universities up as part of the work; when nothing is said, they can */
    if (role === 'counsellor' && !Array.isArray(b.perms)) perms = ['catalogue-view'];
    if (role === 'student') perms = [];
    /* A partner has no permissions inside Glovels at all. Not an empty list
       by accident — an empty list on purpose, because everything they can do
       is decided by their role and their own students, and a permission
       granted here would be one nobody thought about. */
    if (role === 'partner') perms = [];
    /* Patch 289: tie the counsellor login to its agency. */
    if (agency) {
      db.setPartner(person.id, agency.id);
      db.log(s.name, 'B2B counsellor login created', agency.name + ' \u2192 ' + name + ' (' + email + ')');
    }
    if (role !== 'admin') db.setPerms(person.id, perms);
    /* Patch 201: what they are and where they work. */
    if (role !== 'student') {
      db.setStaffShape(person.id, {
        super: role === 'admin' && !!b.super,
        manager: role === 'counsellor' && !!b.manager,
        kind: role === 'partner' ? 'b2b' : (STAFF_KINDS.includes(b.kind) && b.kind !== 'b2b' ? b.kind : 'employee'),
        scope: role === 'admin' ? '' : cleanScope(b.scope),
      });
    }

    /* A student made by a COUNSELLOR is theirs — they are sitting with the
       person. One made by an administrator is left unassigned on purpose: an
       admin is not a caseload, the row's dropdown can only offer counsellors,
       and an unassigned student is visible in the Unassigned counter, which is
       where somebody will pick them up. */
    /* Patch 172 (item 10): not when the counsellor is a test account. */
    if (role === 'student' && s.role === 'counsellor'
        && db.activeCaseworkers().some(c => Number(c.id) === Number(s.id))) {
      try { db.assignCounsellor(person.id, s.id); } catch (e) { /* not fatal */ }
    }

    db.log(s.name,
      role === 'admin' ? 'administrator added'
        : role === 'editor' ? 'website editor added'
        : role === 'student' ? 'student account created' : 'counsellor added',
      name + ' (' + email + ')'
        + (role === 'admin' ? '' : ' — may change: ' + (db.permsOf(db.studentById(person.id)).join(', ') || 'nothing')));
    /* Returned once and never stored in the clear. If it is lost, the admin
       sets a new one — there is a button for that beside the person. */
    return json(res, 200, {
      person: { id: person.id, name: person.name, email: person.email, role,
        perms: db.permsOf(db.studentById(person.id)) },
      password,
    });
  }));

  /* Fixing a name, an email or a phone number.
   *
   * The email is the sign-in. A typo in it locks somebody out of their own
   * account with no way in from their side, so it has to be fixable — and it
   * has to refuse a duplicate, because two accounts on one address means the
   * second person to sign in gets the first one's file.
   */
  route('PUT', /^\/api\/staff\/people\/(\d+)$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const id = Number(m[1]);
    const person = db.studentById(id);
    if (!person) return json(res, 404, { error: 'No such person' });
    if (person.role === 'admin' && Number(id) !== Number(s.id) && superOnly(s, res)) return;
    const b = await readJson(req);
    if (b.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(b.email).trim())) {
      return json(res, 400, { error: 'That is not an email address' });
    }
    if (b.phone && String(b.phone).trim() && !anyPhone(b.phone)) {
      return json(res, 422, { error: 'That is not a phone number — digits only, with the country code if it is not Indian (+49 89 2019 4090).' });
    }
    const out = db.updatePerson(id, b);
    if (out.error) return json(res, 409, { error: out.error });
    const changed = [
      person.name !== out.person.name ? 'name' : '',
      person.email !== out.person.email ? 'email' : '',
      String(person.phone || '') !== String(out.person.phone || '') ? 'phone' : '',
    ].filter(Boolean);
    if (changed.length) {
      db.log(s.name, 'details changed',
        out.person.name + ' \u2014 ' + changed.join(', ')
        + (changed.includes('email') ? ' (was ' + person.email + ')' : ''));
    }
    return json(res, 200, { person: publicStudent(out.person) });
  }));

  /* Deleting somebody.
   *
   * Four things this refuses, each because the alternative is worse than a
   * cluttered list:
   *
   *   yourself — an admin who deletes their own account is locked out of the
   *   site they administer, and there is nobody left to undo it;
   *
   *   the last admin — same outcome, one step removed;
   *
   *   anybody with an order — that is the financial record. It carries what
   *   they accepted and what they paid, and it has to survive the account. Use
   *   "Left part-way" or "Completed" on the roster instead, which closes their
   *   access and keeps the books straight;
   *
   *   a person who does not exist, quietly, rather than reporting success.
   *
   * Everything else of theirs goes: profile, documents, messages, drafts,
   * sessions, registered devices. An orphaned document row points at a file on
   * disk that nobody can reach and nobody will ever delete.
   */
  route('DELETE', /^\/api\/staff\/people\/(\d+)$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const id = Number(m[1]);
    if (id === Number(s.id)) {
      return json(res, 400, {
        error: 'You cannot delete your own account \u2014 there would be nobody left '
             + 'signed in to undo it. Ask another administrator.',
      });
    }
    const person = db.studentById(id);
    if (!person) return json(res, 404, { error: 'No such person' });
    if (person.role === 'admin' && superOnly(s, res)) return;
    if (Number(person.super) === 1 && db.countSupers() <= 1) {
      return json(res, 400, { error: 'That is the only super administrator. Make somebody else one first.' });
    }

    if (person.role === 'admin' && db.countAdmins() <= 1) {
      return json(res, 400, {
        error: 'That is the only administrator. Make somebody else an admin first.',
      });
    }
    const orders = db.countOrdersFor(id);
    if (orders) {
      return json(res, 409, {
        error: person.name + ' has ' + orders + ' order' + (orders === 1 ? '' : 's')
             + ' on file, and an order is the financial record of what somebody '
             + 'accepted and paid. Close the file instead \u2014 Completed, or Left '
             + 'part-way \u2014 which ends their access and keeps the books straight.',
        orders,
      });
    }

    /* A partner agency with students on the books is not deletable, for the
       same reason an account with orders is not: those students exist and
       somebody introduced them. Deleting the agency would leave rows pointing
       at an id that is gone, and no way to answer "who sent us this one". */
    if (person.role === 'partner') {
      const brought = db.partnerStudentCount(id);
      if (brought) {
        return json(res, 409, {
          error: person.name + ' has introduced ' + brought + ' student'
               + (brought === 1 ? '' : 's')
               + '. Deleting the agency would leave those files with nobody they came '
               + 'from. Reset the password to lock them out instead, or move the '
               + 'students first.',
          students: brought,
        });
      }
    }

    /* Patch 289: an agency that still has counsellor logins keeps its admin. */
    if (person.role === 'partner' && !Number(person.partner_id)) {
      const logins = db.partners().filter(x => Number(x.partner_id) === Number(id)).length;
      if (logins) {
        return json(res, 409, { error: person.name + ' has ' + logins + ' counsellor login' + (logins === 1 ? '' : 's')
          + '. Remove ' + (logins === 1 ? 'it' : 'them') + ' first.' });
      }
    }
    const caseload = db.countStudentsOf(id);
    const out = db.deletePerson(id);
    if (out.error) return json(res, 409, { error: out.error });
    /* Patch 289: a B2B counsellor's students go back to the agency's admin. */
    if (person.role === 'partner' && Number(person.partner_id)) {
      let back = 0;
      try { back = db.releasePartnerOwner(id); } catch (e) { back = 0; }
      if (back) db.log(s.name, 'B2B counsellor removed', person.name + ' \u2014 ' + back + ' student(s) back with the agency admin');
    }
    db.log(s.name, 'account deleted',
      person.name + ' (' + person.email + ')'
      + (caseload ? ' \u2014 ' + caseload + ' student(s) are now unassigned' : ''));
    return json(res, 200, { ok: true, unassigned: caseload });
  }));

  route('PUT', /^\/api\/staff\/people\/(\d+)\/role$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const id = Number(m[1]);
    const b = await readJson(req);
    const role = ['student', 'counsellor', 'admin', 'editor', 'partner'].includes(b.role)
      ? b.role : null;
    if (!role) {
      return json(res, 422, {
        error: 'A role is student, counsellor, editor, admin or partner',
      });
    }

    const person = db.studentById(id);
    if (!person) return json(res, 404, { error: 'No such person' });
    if ((person.role === 'admin' || role === 'admin') && superOnly(s, res)) return;
    if (Number(person.super) === 1 && role !== 'admin' && db.countSupers() <= 1) {
      return json(res, 409, { error: 'That is the only super administrator. Make somebody else one first.' });
    }

    /* Two things this must never allow, both unrecoverable from inside the app:
       an organisation with no administrator, and an admin removing their own
       access by accident while tidying up. */
    if (person.role === 'admin' && role !== 'admin' && db.countAdmins() <= 1) {
      return json(res, 409, {
        error: 'That is the only administrator. Make somebody else an administrator first, '
             + 'or there is no way back into this screen.',
      });
    }
    if (Number(id) === Number(s.id) && role !== 'admin') {
      return json(res, 409, {
        error: 'That would take away your own access to this screen. Ask another administrator '
             + 'to do it.',
      });
    }

    /*
     * A role change that would orphan somebody's file.
     *
     * A partner's students carry that agency's id, and it is the answer to
     * "who sent us this one". Turning the agency into a counsellor leaves
     * those rows pointing at somebody who is not an agency, and there is no
     * screen anywhere that would ever show it again. The other direction is
     * the same problem from the other end: a counsellor carrying a caseload
     * who becomes a partner takes those students out of every staff list.
     *
     * Both refuse rather than warn, for the same reason the delete does: the
     * damage is silent and there is nothing in the interface that would show
     * it had happened.
     */
    if (person.role === 'partner' && role !== 'partner') {
      const brought = db.partnerStudentCount(id);
      if (brought) {
        return json(res, 409, {
          error: person.name + ' has introduced ' + brought + ' student'
               + (brought === 1 ? '' : 's') + '. Changing the role would leave those '
               + 'files with nobody they came from. Move the students first.',
        });
      }
    }
    if (person.role !== 'partner' && role === 'partner') {
      const holding = db.countStudentsOf(id);
      if (holding) {
        return json(res, 409, {
          error: person.name + ' is looking after ' + holding + ' student'
               + (holding === 1 ? '' : 's') + '. A partner agency is not staff and cannot '
               + 'hold a caseload \u2014 hand those students to somebody else first.',
        });
      }
    }

    db.setRole(id, role);
    /* Patch 201: the flags belong to a role; leaving it drops them. */
    db.setStaffShape(id, {
      super: role === 'admin' ? Number(person.super) === 1 : false,
      manager: role === 'counsellor' ? Number(person.manager) === 1 : false,
      kind: role === 'partner' ? 'b2b' : (person.staff_kind === 'b2b' ? 'employee' : (person.staff_kind || 'employee')),
      scope: role === 'admin' ? '' : (person.scope || ''),
    });
    db.log(s.name, 'role changed', person.name + ' is now a ' + role);
    return json(res, 200, { person: { id, name: person.name, role } });
  }));

  /*
   * Patch 201: what somebody is and where they work, changed in one place.
   *   { level: 'super'|'admin'|'country-admin'|'counsellor', kind, scope }
   * `level` only moves within the person's current role (the role itself
   * changes through /role, with its own safeguards).
   */
  route('PUT', /^\/api\/staff\/people\/(\d+)\/shape$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const id = Number(m[1]);
    const person = db.studentById(id);
    if (!person || person.role === 'student') return json(res, 404, { error: 'No such person' });
    if (person.role === 'admin' && superOnly(s, res)) return;
    const b = await readJson(req);
    const shape = {};
    if (b.level !== undefined) {
      if (person.role === 'admin') {
        const sup = b.level === 'super';
        if (!sup && Number(person.super) === 1 && db.countSupers() <= 1) {
          return json(res, 409, { error: 'That is the only super administrator. Make somebody else one first.' });
        }
        shape.super = sup;
      } else if (person.role === 'counsellor') {
        shape.manager = b.level === 'country-admin';
      }
    }
    if (b.kind !== undefined && person.role !== 'partner') {
      if (!['employee', 'external'].includes(b.kind)) return json(res, 422, { error: 'An account is an employee or external.' });
      shape.kind = b.kind;
    }
    if (b.scope !== undefined && person.role !== 'admin') shape.scope = cleanScope(b.scope);
    const after = Object.assign({}, person, {
      scope: shape.scope !== undefined ? shape.scope : person.scope,
      manager: shape.manager !== undefined ? (shape.manager ? 1 : 0) : person.manager,
    });
    if (Number(after.manager) && !db.scopeOf(after).length) {
      return json(res, 422, { error: 'A country admin needs at least one country.' });
    }
    db.setStaffShape(id, shape);
    const p = db.studentById(id);
    db.log(s.name, 'role details changed', p.name + ' \u2014 ' + levelOf(p) + ', ' + kindOf(p)
      + (db.scopeOf(p).length ? ', ' + db.scopeOf(p).join(' ') : ', every country'));
    return json(res, 200, { person: { id, level: levelOf(p), kind: kindOf(p), scope: db.scopeOf(p) } });
  }));

  route('PUT', /^\/api\/staff\/people\/(\d+)\/perms$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const id = Number(m[1]);
    const person = db.studentById(id);
    if (!person) return json(res, 404, { error: 'No such person' });
    if (person.role === 'admin') {
      return json(res, 409, {
        error: 'An administrator already has every permission. Make them a counsellor or an '
             + 'editor first if you want to narrow what they can change.',
      });
    }
    const b = await readJson(req);
    /* the books are not for a partner agency or its counsellors */
    if (person.role !== 'counsellor' && person.role !== 'editor' && (Array.isArray(b.perms) ? b.perms : String(b.perms || '').split(',')).map(x => String(x).trim().toLowerCase()).includes('finance')) {
      return json(res, 409, { error: 'Finance can be given to a counsellor or a website editor of the office, not to this account.' });
    }
    const perms = db.setPerms(id, b.perms);
    db.log(s.name, 'permissions changed',
      person.name + ' may change: ' + (perms || 'nothing'));
    return json(res, 200, { id, perms: perms ? perms.split(',') : [] });
  }));

  route('POST', /^\/api\/staff\/people\/(\d+)\/password$/, caseworkOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const id = Number(m[1]);
    const person = db.studentById(id);
    if (!person) return json(res, 404, { error: 'No such person' });
    if (person.role === 'admin' && Number(id) !== Number(s.id) && superOnly(s, res)) return;

    const password = newPassword();
    const salt = newSalt();
    /* setPassword also drops every session that person has open. That is the
       point of resetting a password, and doing it quietly would not be. */
    db.setPassword(id, hashPassword(password, salt), salt);
    db.setMustChange(id, true);
    const out = await mail.send(Object.assign({ to: person.email }, EMAILS.credentials({
      name: person.name, email: person.email, password, siteUrl,
      role: person.role || 'student', madeBy: s.name,
    }))).catch(e => ({ ok: false, mode: 'error' }));
    db.log(s.name, 'password reset', person.name
      + (out && out.ok && out.mode !== 'outbox' ? ' — emailed' : ' — written to the outbox'));
    return json(res, 200, {
      password, name: person.name, email: person.email,
      /* So the screen can say "read it to them" rather than "we sent it", when
         nothing was sent. */
      sent: !!(out && out.ok && out.mode !== 'outbox'),
    });
  }));

  /* ---------------------------------------------------- the office's side */

  route('GET', '/api/staff/chats', caseworkOnly(async (req, res) => {
    const unseen = db.unseenChats();
    return json(res, 200, {
      chats: db.chats(60).map(c => {
        const msgs = db.chatMessages(c.id);
        const last = msgs[msgs.length - 1];
        return {
          id: c.id, name: c.name, phone: c.phone, email: c.email,
          ref: (() => { try { const l = leadForChat(c); return l ? enqRef(l.id) : ''; } catch (e) { return ''; } })(),
          status: c.status, at: c.created_at, lastAt: c.last_at,
          page: c.page, messages: msgs.length, channel: isWaChat(c) ? 'whatsapp' : isIgChat(c) ? 'instagram' : 'site',
          unseen: unseen[c.id] || 0,
          preview: last ? String(last.body).replace(/\[\[file:[^\]]*\|([^|\]]*)\]\]/g, (x, n) => '\ud83d\udcce ' + (n || 'file')).slice(0, 90) : '',
          lastFrom: last ? last.sender : '',
        };
      }),
    });
  }));

  /*
   * The enquiry book.
   *
   * Every form on the website writes here, and so does every chat. Until now
   * the operations site showed a COUNT of them and nothing else — which means
   * the leads were being collected and nobody could read one. A number on a
   * dashboard is not a lead.
   */
  /*
   * THE SAME SCOPE THE LEADS BOOK USES, AND FOR THE SAME REASON.
   *
   * "Responsible person and admin should monitor it." So: whoever owns the
   * enquiry, plus everything nobody has picked up yet, plus an administrator
   * who sees all of it. That is exactly the rule /api/staff/leads has always
   * applied — and this endpoint reads the SAME TABLE and did not apply it, so
   * one tab across from the book that hides another counsellor's leads, the
   * Website chat screen listed every one of them with a working phone number
   * and email address.
   *
   * Left unscoped for a while on a reading of "they can also reply and close"
   * as "everybody sees everything". It meant the responsible person can act
   * on their own, which is a different sentence.
   */
  route('GET', '/api/staff/enquiries', caseworkOnly(async (req, res, s) => {
    const who = peopleMap();
    const mine = e => s.role === 'admin' || !e.owner_id
      || Number(e.owner_id) === Number(s.id);
    return json(res, 200, {
      enquiries: db.allEnquiries().filter(mine).slice(0, 200).map(e => ({
        id: e.id, name: e.name, phone: e.phone, email: e.email,
        destination: e.destination || '', destinationName: destName(e.destination),
        how: e.consent === 'chat' ? 'chat' : 'form',
        note: e.note || '', source: e.source || 'website', status: e.status || 'new',
        page: e.source_page || '', at: e.created_at,
        consent: e.consent || '', consentAt: e.consent_at || '', consentWording: e.consent_wording || '',
        ownerId: e.owner_id || null,
        owner: e.owner_id ? ((who.get(Number(e.owner_id)) || {}).name || 'Somebody who has left') : '',
        mine: e.owner_id ? Number(e.owner_id) === Number(s.id) : true,
      })),
    });
  }));

  /* ------------------------------------------------------------- the leads */
  /*
   * Every enquiry in one place, with what happened to it.
   *
   * They were already all in one table — the form, the chat box, the blog, the
   * Apply button — and that table was shown as a COUNT on a dashboard and, for
   * a while, as a read-only list. Nothing recorded who was chasing a lead, how
   * many times they had called, or why one did not convert. So the questions
   * the office actually asks — is Facebook worth it, are we following up, what
   * do we keep losing on — had no answer anywhere in the system.
   *
   * A lead is the enquiry row plus a thread of notes. The note thread is what
   * makes "how many follow-ups" a real number rather than a feeling.
   */

  /* Patch 346: 'interested' is a stage of the new Leads page. */
  const LEAD_STATUS = ['new', 'contacted', 'following', 'interested', 'converted', 'lost'];
  /* The reasons a lead does not convert, as a list rather than free text —
     free text cannot be counted, and counting them is the point. `other`
     carries the note. */
  const LOST_REASONS = ['budget', 'went-elsewhere', 'deferred', 'not-eligible',
    'no-response', 'changed-plan', 'other',
    /* Patch 346: the close reasons of the new Leads page — kept as they are
       when a lead is saved through these older routes. */
    'other-consultant', 'later-intake', 'wrong-number'];

  const destName = v => { const c = ISO_COUNTRIES.byCode(v); return c && /^[A-Z]{2}$/.test(String(v || '')) ? c.name : String(v || ''); };
  /* Patch 266: one line from a profile — "Germany · Master's · Computer
     Science · CGPA 7.74 · IELTS 7 · Summer 2027". Empty when nothing is
     filled in yet. */
  function profileLine(studentId) {
    let p = {};
    try { p = db.getProfile(Number(studentId)) || {}; } catch (e) { return ''; }
    const bits = [p.g_country ? destName(p.g_country) || p.g_country : '', p.g_level, p.g_field,
      p.d_cgpa ? 'CGPA ' + p.d_cgpa : '', p.e_test ? p.e_test + (p.e_score ? ' ' + p.e_score : '') : '',
      p.g_intake].map(x => String(x || '').trim().slice(0, 60)).filter(Boolean);
    return bits.join(' \u00b7 ').slice(0, 240);
  }

  const leadShape = (e, counts, people, internal) => {
    const owner = e.owner_id ? people.get(Number(e.owner_id)) : null;
    const c = counts[String(e.id)] || { n: 0, last: '', lastWho: '' };
    return {
      id: e.id, ref: enqRef(e.id), name: e.name, phone: e.phone, email: e.email,
      destination: e.destination || '',
      /* ADM-07: stored as a code, shown as a name. */
      destinationName: destName(e.destination),
      source: e.source || 'website', campaign: e.campaign || '',
      how: e.consent === 'chat' ? 'chat' : e.consent === 'signup' ? 'signup' : 'form',
      note: e.note || '',
      /* Patch 266: what they are looking for, read live from the account's
         profile when the lead has one — a sign-up never asked, and the
         profile is where they answer. */
      wants: e.student_id ? profileLine(e.student_id) : '',
      status: e.status || 'new',
      lostReason: e.lost_reason || '',
      ownerId: e.owner_id || null,
      owner: owner ? owner.name : '',
      studentId: e.student_id || null,
      nextAt: e.next_at || '',
      /* 8 Oct (F8): CONTACT only — call, WhatsApp, email, meeting. A note to
         oneself, a status change, "added by hand", the conversion line and a
         repeat enquiry are on the thread (`notes`, `lastNote`) but are not
         times anybody spoke to the person. */
      followUps: c.n, lastTouch: c.last, lastBy: c.lastWho,
      notes: c.all == null ? c.n : c.all, lastNote: c.lastAny || c.last,
      /* 2 Oct: how many times this person has come back through a public
         form since the lead was opened — each one is a note of kind
         'enquiry' on the thread, so it counts in `notes`, not in followUps. */
      returning: Number(e.returns || 0) > 0, returns: Number(e.returns || 0),
      page: e.source_page || '', referrer: e.referrer || '',
      at: e.created_at, updatedAt: e.updated_at || e.created_at,
      /* Patch 172 (item 7): when an administrator took it out of the book. */
      archivedAt: String(e.archived_at || ''),
      /* Round 175 (item 7): from a staff member's or a test account's own
         number or email — shown with an "Internal" chip, raises no alert. */
      internal: (internal || db.internalEnquiryTest())(e),
    };
  };

  /* Everybody who could own a lead, by id. Counsellors and administrators —
     a lead handed to a website editor is a lead nobody calls. */
  const peopleMap = () => new Map(db.caseworkers().map(p => [Number(p.id), p]));

  /* Round 175 (item 7): THE BOOK, as one function — the rows the leads
     screen lists for this person, and the number the Organisation tile
     counts. A counsellor sees the ones that are theirs and the ones nobody
     has taken; an administrator sees the book (archived left out). The two
     numbers used to be computed in two places and disagreed. */
  const leadBook = s => {
    const rows = db.allEnquiries();
    if (!s || s.role === 'admin') return rows;
    /* Patch 241: a country admin sees the unowned leads for their own
       destinations only — plus every lead that is theirs. */
    const sc = (db.scopeOf(s) || []).map(c => String(c).toUpperCase());
    const inScope = e => {
      if (!sc.length) return true;
      const d = String(e.destination || '').trim();
      const code = d.length === 2 ? d.toUpperCase() : ((ISO_COUNTRIES.byName(d) || {}).code || '');
      return !!code && sc.includes(code);
    };
    return rows.filter(e => Number(e.owner_id) === Number(s.id) || (!e.owner_id && inScope(e)));
  };

  /*
   * Patch 335: the date filter and the Sort menu on the Leads screen.
   *
   * The screen filters and sorts the book it already holds, so changing one
   * is instant. The server only needs to know when the book is bigger than
   * the 500 it sends: then ?period= and ?sort= decide WHICH 500, so "Oldest
   * first" or "Last month" on a big book shows the right leads rather than
   * the oldest of the newest 500. The same rules as leads.html (LEAD_PERIODS,
   * LEAD_SORTS); tests/leadsortdatetest.js holds the two to each other.
   *
   * Calendar days are India's (DAYS.istDay), like every other date here. A
   * week starts on Monday. "Last 3 months" is this month and the two before
   * it; "Last 6 months" this month and the five before.
   */
  const LEAD_PERIODS = ['all', 'today', 'week', 'month', 'lastmonth', 'last3', 'last6', 'year'];
  const LEAD_SORTS = ['newest', 'oldest', 'due', 'overdue', 'most', 'least', 'az', 'za'];
  function leadPeriodRange(p, now) {
    const today = DAYS.istDay(now);
    const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
    const first = back => new Date(Date.UTC(y, m - 1 - back, 1)).toISOString().slice(0, 10);
    switch (p) {
      case 'today': return { from: today, to: today };
      case 'week': {
        const wd = new Date(Date.parse(today + 'T00:00:00Z')).getUTCDay();
        return { from: DAYS.addDays(today, -((wd + 6) % 7)), to: today };
      }
      case 'month': return { from: first(0), to: today };
      case 'lastmonth': return { from: first(1), to: DAYS.addDays(first(0), -1) };
      case 'last3': return { from: first(2), to: today };
      case 'last6': return { from: first(5), to: today };
      case 'year': return { from: today.slice(0, 4) + '-01-01', to: today };
      default: return null;
    }
  }
  /* When a follow-up is due, in milliseconds. A plain day is due when the
     office opens (the lead watch's own rule); a moment is due at that moment. */
  const leadDueMs = (raw, S) => {
    const v = String(raw || '').trim();
    if (!v) return NaN;
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return Date.parse(v + 'T' + ((S && S.from) || '09:30') + ':00+05:30');
    return Date.parse(v);
  };
  function sortLeads(list, how, now, S) {
    const at = l => Date.parse(l.at) || 0;
    const newest = (a, b) => at(b) - at(a) || b.id - a.id;
    const open = l => l.status !== 'converted' && l.status !== 'lost';
    /* Overdue, in two kinds: [0, when] a follow-up date that has passed;
       [1, when] nobody has spoken to them and they came in a day or more ago
       (the red "Not called" row). null: not overdue. */
    const overdueKind = l => {
      if (!open(l)) return null;
      const d = leadDueMs(l.nextAt, S);
      if (Number.isFinite(d)) return d < now ? [0, d] : null;
      return !l.internal && !l.followUps && now - at(l) >= DAY ? [1, at(l)] : null;
    };
    const today = DAYS.istDay(now);
    const byName = dir => (a, b) => {
      const x = String(a.name || '').trim(), y = String(b.name || '').trim();
      if (!x !== !y) return x ? -1 : 1;
      return dir * x.localeCompare(y, 'en', { sensitivity: 'base' }) || newest(a, b);
    };
    const cmp = {
      newest,
      oldest: (a, b) => at(a) - at(b) || a.id - b.id,
      most: (a, b) => b.followUps - a.followUps || newest(a, b),
      least: (a, b) => a.followUps - b.followUps || newest(a, b),
      az: byName(1), za: byName(-1),
      /* Due soonest: what is coming up, earliest first; then what is already
         late, latest first; then leads with no date. */
      due: (a, b) => {
        const g = l => { const d = leadDueMs(l.nextAt, S); if (!open(l) || !Number.isFinite(d)) return [2, 0];
          return DAYS.istDay(d) >= today ? [0, d] : [1, -d]; };
        const x = g(a), y = g(b);
        return x[0] - y[0] || x[1] - y[1] || newest(a, b);
      },
      /* Overdue first: missed follow-up dates, longest overdue first; then
         leads nobody has called, oldest first; then what is due next. */
      overdue: (a, b) => {
        const g = l => { const o = overdueKind(l); if (o) return o;
          const d = leadDueMs(l.nextAt, S); return open(l) && Number.isFinite(d) ? [2, d] : [3, 0]; };
        const x = g(a), y = g(b);
        return x[0] - y[0] || x[1] - y[1] || newest(a, b);
      },
    }[how] || newest;
    return list.slice().sort(cmp);
  }

  route('GET', '/api/staff/leads', leadsOnly(async (req, res, s) => {
    const counts = db.leadNoteCounts();
    const people = peopleMap();
    const qs = url.parse(req.url, true).query;
    /* Patch 172 (item 7): ?archived=1 is the administrator's Archived filter —
       the leads taken out of the book, each with Restore. Everybody else, and
       the default, is the book without them. */
    const wantArchived = s.role === 'admin'
      && /^(1|yes|true)$/i.test(String(qs.archived || ''));
    const rows = wantArchived ? db.archivedEnquiries() : leadBook(s);
    const internal = db.internalEnquiryTest();
    const leads = rows.map(e => leadShape(e, counts, people, internal));
    /* Patch 335: which 500, when there are more than 500. The summary below
       stays the whole book; only the list sent is narrowed and ordered. */
    let list = leads;
    const period = LEAD_PERIODS.includes(String(qs.period || '')) ? String(qs.period) : 'all';
    const sort = LEAD_SORTS.includes(String(qs.sort || '')) ? String(qs.sort) : 'newest';
    const range = leadPeriodRange(period, Date.now());
    if (range) list = list.filter(l => { const d = DAYS.istDay(l.at); return d >= range.from && d <= range.to; });
    if (sort !== 'newest') list = sortLeads(list, sort, Date.now(), LW ? LW.settings() : null);

    /* The summary the office asks for, counted here so every screen showing it
       shows the same numbers. */
    const by = (key) => leads.reduce((m, l) => {
      const k = l[key] || 'unknown';
      m[k] = (m[k] || 0) + 1;
      return m;
    }, {});
    const won = leads.filter(l => l.status === 'converted');
    const bySource = {};
    leads.forEach(l => {
      const k = l.source || 'website';
      if (!bySource[k]) bySource[k] = { leads: 0, converted: 0, lost: 0, followUps: 0 };
      bySource[k].leads++;
      bySource[k].followUps += l.followUps;
      if (l.status === 'converted') bySource[k].converted++;
      if (l.status === 'lost') bySource[k].lost++;
    });

    return json(res, 200, {
      archivedView: wantArchived,
      period, sort,
      archivedCount: s.role === 'admin' ? db.archivedEnquiries().length : 0,
      /* Go-live spam test (3 Nov): the screen shows at most this many, newest
         first — and SAYS how many there are, so a flood that pushes the real
         leads past the edge is visible rather than silent. */
      leads: list.slice(0, 500),
      total: list.length,
      shown: Math.min(500, list.length),
      /* The same list peopleMap() accepts as an owner. These disagreed: a lead
         could be owned by an administrator and the dropdown that assigns one
         did not list any, so an admin-owned lead showed as unassigned and
         could not be handed back. */
      counsellors: db.activeCaseworkers().map(c => ({ id: c.id, name: c.name })),
      statuses: LEAD_STATUS, reasons: LOST_REASONS,
      summary: {
        total: leads.length,
        byStatus: by('status'),
        bySource,
        byReason: leads.filter(l => l.status === 'lost')
          .reduce((m, l) => { const k = l.lostReason || 'other'; m[k] = (m[k] || 0) + 1; return m; }, {}),
        followUps: leads.reduce((n, l) => n + l.followUps, 0),
        converted: won.length,
        /* Untouched, and old enough that it is a problem rather than a queue.
           This is the number that should make somebody uncomfortable. */
        cold: leads.filter(l => !l.internal && l.status !== 'converted' && l.status !== 'lost'
          && !l.followUps && Date.now() - new Date(l.at).getTime() > DAY).length,
        /* Round 175: the office's own test enquiries, in the book with a chip. */
        internal: leads.filter(l => l.internal).length,
      },
    });
  }));


  /*
   * ================================================ Patch 221: the lead watch
   *
   * "Similar build like command centre, we need for leads." The arrivals and
   * the escalation live in server/leadwatch.js; these are the three places
   * the API tells it something happened, and the screen it feeds.
   */
  const LW = leadwatch || null;
  const LWM = require('./leadwatch.js');
  function leadArrived(ev) {
    if (!LW) return;
    try { LW.arrived(ev); } catch (e) { /* an alert that fails is not a lost lead */ }
  }
  function leadResponded(row, who, how) {
    if (!LW || !row) return;
    try { LW.responded(row, who, how); } catch (e) { /* the note is saved either way */ }
  }
  /* The open lead a website chat filed: same phone (last ten) or email. */
  function leadForChat(c) {
    if (!c) return null;
    /* Patch 325: the lead this conversation filed, while it is still open —
       an Instagram message has no phone or email to find it by. */
    if (c.lead_id) {
      const own = db.allEnquiries().find(e => Number(e.id) === Number(c.lead_id));
      if (own && !['converted', 'lost'].includes(String(own.status || 'new'))) return own;
    }
    const d = String(c.phone || '').replace(/\D/g, '').slice(-10);
    const m = String(c.email || '').trim().toLowerCase();
    if (d.length !== 10 && !m) return null;
    return db.allEnquiries().find(e => !['converted', 'lost'].includes(String(e.status || 'new'))
      && ((d.length === 10 && String(e.phone || '').replace(/\D/g, '').slice(-10) === d)
        || (m && String(e.email || '').trim().toLowerCase() === m))) || null;
  }

  /*
   * GET /api/staff/leads/command — the Leads command centre, computed here so
   * the screen only draws it. The same book the Leads screen reads (leadBook:
   * a counsellor sees their own and the unowned, an administrator all of it),
   * the office's own test enquiries left out. One pass over the notes, one
   * over the enquiries — a few thousand leads is a few milliseconds.
   */
  function leadCommand(s, now, summaryOnly) {
    const SLA_ON = SLASW.isOn();   // patch 336: the office's SLA switch
    const S = LW ? LW.settings() : LWM.clean(null);
    const MINMS = LW ? LW.minuteMs : 60000;
    const minsBetween = (a, b) => (LW ? LW.waitMins(a, typeof b === 'number' ? b : new Date(b).getTime(), S)
      : Math.max(0, Math.floor(((typeof b === 'number' ? b : new Date(b).getTime()) - new Date(a).getTime()) / MINMS)));
    const admin = s.role === 'admin';
    const people = peopleMap();
    const counts = db.leadNoteCounts();
    const internal = db.internalEnquiryTest();
    const book = leadBook(s).filter(e => !internal(e));
    const visible = new Set(book.map(e => Number(e.id)));
    const today = DAYS.istDay(now);
    const firstTouch = new Map(), touchedToday = new Set(), convertedAt = new Map();
    (db.allLeadNotes() || []).forEach(n => {
      const id = Number(n.lead_id);
      if (!visible.has(id)) return;
      if (String(n.kind) === 'converted' && (!convertedAt.has(id) || n.created_at < convertedAt.get(id))) convertedAt.set(id, n.created_at);
      if (!LWM.isTouch(n)) return;
      const was = firstTouch.get(id);
      if (!was || String(n.created_at) < was.at) firstTouch.set(id, { at: String(n.created_at), who: n.who, kind: n.kind });
      if (DAYS.istDay(n.created_at) === today) touchedToday.add(id);
    });
    const booked = new Set();
    try { (db.allBookings() || []).forEach(b => { if (b.enquiry_id) booked.add(Number(b.enquiry_id)); }); } catch (e) { /* no bookings table yet */ }
    const ownerName = id => (id && people.get(Number(id)) ? people.get(Number(id)).name : (id ? 'Somebody who has left' : ''));
    const isOpen = e => !['converted', 'lost'].includes(String(e.status || 'new'));
    const waitingOf = e => (e.status || 'new') === 'new' && String(e.consent || '') !== 'staff'
      && !firstTouch.has(Number(e.id)) && !((counts[String(e.id)] || {}).n);
    /* Patch 274: a number stored with its + code keeps that code; only a bare
       Indian ten-digit mobile gets 91. */
    const waNum = p => { const v = String(p || '').trim(); const d = v.replace(/\D/g, ''); return !/^\+/.test(v) && d.length === 10 && /^[6-9]/.test(d) ? '91' + d : d; };
    const card = (e, extra) => Object.assign({
      id: e.id, name: e.name || '', phone: e.phone || '', email: e.email || '', wa: waNum(e.phone),
      destination: e.destination || '', destinationName: destName(e.destination),
      channel: LWM.channelOf(e, booked), channelLabel: LWM.CHANNEL_LABEL[LWM.channelOf(e, booked)],
      source: e.source || 'website', campaign: e.campaign || '', status: e.status || 'new',
      note: String(e.note || '').slice(0, 160), ownerId: e.owner_id || null, owner: ownerName(e.owner_id),
      at: e.created_at, nextAt: e.next_at || '', returning: Number(e.returns || 0) > 0,
    }, extra || {});

    /* ------------------------------------------------- needs a call now */
    const queue = [];
    book.forEach(e => {
      if (waitingOf(e)) {
        const age = minsBetween(e.created_at, now);
        const state = !SLA_ON ? 'ok' : age >= S.escalateMins ? 'escalated' : age >= S.firstMins ? 'late' : age * 2 >= S.firstMins ? 'soon' : 'ok';
        queue.push(card(e, { type: 'first', ageMins: age, overMins: age - S.firstMins, state }));
        return;
      }
      if (!isOpen(e) || !e.next_at) return;
      const raw = String(e.next_at);
      const due = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? Date.parse(raw + 'T' + S.from + ':00+05:30') : Date.parse(raw);
      if (!Number.isFinite(due) || due > now) return;
      const over = Math.floor((now - due) / MINMS);
      queue.push(card(e, { type: 'followup', ageMins: over, overMins: over - S.firstMins, dueAt: new Date(due).toISOString(),
        state: !SLA_ON ? 'ok' : over > S.firstMins ? 'late' : 'soon' }));
    });
    const rank = { escalated: 0, late: 1, soon: 2, ok: 3 };
    queue.sort((a, b) => rank[a.state] - rank[b.state] || (a.type === b.type ? 0 : a.type === 'first' ? -1 : 1) || b.overMins - a.overMins);
    const firstQ = queue.filter(q => q.type === 'first');
    const late = queue.filter(q => q.state === 'late' || q.state === 'escalated');
    const summary = {
      waiting: firstQ.length,
      overdue: late.length,
      overdueFirst: firstQ.filter(q => q.state === 'late' || q.state === 'escalated').length,
      overdueFollowups: queue.filter(q => q.type === 'followup' && q.state === 'late').length,
      escalated: firstQ.filter(q => q.state === 'escalated').length,
      queue: queue.length,
      firstMins: S.firstMins, escalateMins: S.escalateMins,
      slaOn: SLA_ON,   // patch 336
      worst: queue[0] ? { id: queue[0].id, name: queue[0].name, ageMins: queue[0].ageMins, state: queue[0].state, type: queue[0].type } : null,
    };
    if (summaryOnly) return summary;

    /* ------------------------------------------------------------- KPIs */
    const D = 864e5;
    const respMins = e => { const t = firstTouch.get(Number(e.id)); return t ? minsBetween(e.created_at, t.at) : null; };
    const recent = book.filter(e => String(e.consent || '') !== 'staff' && now - new Date(e.created_at).getTime() <= 30 * D);
    const times = recent.map(respMins).filter(v => v != null).sort((a, b) => a - b);
    const median = times.length ? (times.length % 2 ? times[(times.length - 1) / 2]
      : Math.round((times[times.length / 2 - 1] + times[times.length / 2]) / 2)) : null;
    const wd = new Date(Date.parse(today + 'T00:00:00Z')).getUTCDay();
    const weekStart = DAYS.addDays(today, -((wd + 6) % 7));
    const monthStart = today.slice(0, 8) + '01';
    const convDay = e => { const at = convertedAt.get(Number(e.id)) || (String(e.status) === 'converted' ? e.updated_at : ''); return at ? DAYS.istDay(at) : ''; };
    const won = book.filter(e => String(e.status) === 'converted');
    const last90 = book.filter(e => now - new Date(e.created_at).getTime() <= 90 * D);
    const kpis = Object.assign({}, summary, {
      newToday: book.filter(e => DAYS.istDay(e.created_at) === today).length,
      medianFirstMins: median,
      respondedSample: times.length,
      withinSla: times.length ? Math.round(100 * times.filter(m => m <= S.firstMins).length / times.length) : null,
      contactedToday: touchedToday.size,
      convertedWeek: won.filter(e => convDay(e) >= weekStart).length,
      convertedMonth: won.filter(e => convDay(e) >= monthStart).length,
      conversionRate: last90.length ? Math.round(1000 * last90.filter(e => String(e.status) === 'converted').length / last90.length) / 10 : null,
      leads90: last90.length,
      open: book.filter(isOpen).length,
    });

    /* --------------------------------------------- where they come from */
    const chan = {}, src = {};
    recent.concat(book.filter(e => String(e.consent || '') === 'staff' && now - new Date(e.created_at).getTime() <= 30 * D)).forEach(e => {
      const c = LWM.channelOf(e, booked), k = e.source || 'website';
      const m = respMins(e);
      chan[c] = chan[c] || { key: c, label: LWM.CHANNEL_LABEL[c], leads: 0, converted: 0, inSla: 0, responded: 0, waiting: 0 };
      src[k] = src[k] || { key: k, leads: 0, converted: 0 };
      chan[c].leads++; src[k].leads++;
      if (String(e.status) === 'converted') { chan[c].converted++; src[k].converted++; }
      if (m != null) { chan[c].responded++; if (m <= S.firstMins) chan[c].inSla++; }
      if (waitingOf(e)) chan[c].waiting++;
    });

    /* ------------------------------------------------------ the board */
    const crew = new Map();
    const addP = p => { if (p && !crew.has(Number(p.id))) crew.set(Number(p.id), { id: Number(p.id), name: p.name, email: p.email || '', role: p.role }); };
    db.activeCaseworkers().forEach(addP);
    (db.staffByRole('admin') || []).filter(a => (a.status || 'active') === 'active').forEach(addP);
    book.forEach(e => { if (e.owner_id && !crew.has(Number(e.owner_id))) crew.set(Number(e.owner_id), { id: Number(e.owner_id), name: ownerName(e.owner_id), email: '', role: '' }); });
    /* Patch 294: follow-ups by whoever made them — each call, WhatsApp, email,
       meeting or note recorded on a lead — in all and in seven days. */
    const weekAgoL = new Date(now - 7 * D).toISOString();
    const touchesBy = new Map();
    (db.allLeadNotes() || []).forEach(n => {
      if (!visible.has(Number(n.lead_id)) || !['call', 'whatsapp', 'email', 'meeting', 'note'].includes(String(n.kind || ''))) return;
      const k = String(n.who || '');
      const t = touchesBy.get(k) || { all: 0, week: 0 };
      t.all++; if (String(n.created_at) >= weekAgoL) t.week++;
      touchesBy.set(k, t);
    });
    const board = [...crew.values()].concat([{ id: 0, name: 'Unassigned', email: 'Leads nobody has picked up', role: '' }]).map(p => {
      const mine = book.filter(e => Number(e.owner_id || 0) === p.id);
      const st = k => mine.filter(e => String(e.status || 'new') === k).length;
      const tb = p.id ? (touchesBy.get(String(p.name)) || { all: 0, week: 0 }) : { all: 0, week: 0 };
      const rs = mine.filter(e => String(e.consent || '') !== 'staff' && now - new Date(e.created_at).getTime() <= 30 * D).map(respMins).filter(v => v != null);
      const conv = mine.filter(e => String(e.status) === 'converted').length;
      const ov = late.filter(q => Number(q.ownerId || 0) === p.id).length;
      return {
        id: p.id, name: p.name, email: p.email, role: p.role,
        assigned: mine.length, open: mine.filter(isOpen).length, waiting: firstQ.filter(q => Number(q.ownerId || 0) === p.id).length,
        overdue: ov,
        avgResponseMins: rs.length ? Math.round(rs.reduce((a, b) => a + b, 0) / rs.length) : null,
        inSla: SLA_ON && rs.length ? Math.round(100 * rs.filter(m => m <= S.firstMins).length / rs.length) : null,
        conversions: conv, rate: mine.length ? Math.round(1000 * conv / mine.length) / 10 : null,
        /* Patch 294: where each of their leads stands, and the follow-ups made. */
        fresh: st('new'), working: st('contacted') + st('following') + st('interested'), lost: st('lost'),
        noFollowUp: mine.filter(e => isOpen(e) && !((counts[String(e.id)] || {}).n) && !firstTouch.has(Number(e.id))).length,
        followUps: tb.all, followUpsWeek: tb.week,
        devices: p.id ? db.countPushSubscriptions(p.id) : null,
      };
    }).filter(r => admin || r.id === 0 || r.id === Number(s.id));

    /* ----------------------------------------------------- the trend */
    const trend = [];
    for (let i = 13; i >= 0; i--) {
      const day = DAYS.addDays(today, -i);
      const on = book.filter(e => DAYS.istDay(e.created_at) === day && String(e.consent || '') !== 'staff');
      const ms = on.map(respMins);
      trend.push({ day, leads: on.length, responded: ms.filter(v => v != null).length,
        inSla: ms.filter(v => v != null && v <= S.firstMins).length });
    }

    /* ------------------------------------------------------ the feed */
    const feed = (LW ? LW.log() : []).filter(f => !f.leadId || visible.has(Number(f.leadId))
      || (admin && !f.leadId)).slice(0, 40).map(f => Object.assign({
      n: f.n, at: f.at, kind: f.kind, leadId: f.leadId || null, chatId: f.chatId || null, name: f.name || '',
      destination: f.destination ? destName(f.destination) : '', text: f.text || '', minutes: f.minutes || null,
      by: f.by || '', how: f.how || '', count: f.count || 1, pushed: (f.pushed || []).length, emailed: !!f.emailed, pending: !!f.pending,
      combined: !!f.combined,
    }, admin ? { pushedTo: f.pushed || [] } : {}));

    const open = book.filter(isOpen).slice(0, 600).map(e => card(e, {
      waiting: waitingOf(e), followUps: (counts[String(e.id)] || {}).n || 0,
      responseMins: respMins(e),
    }));
    const team = LW ? LW.team() : [];
    return {
      at: new Date(now).toISOString(), admin, me: { id: s.id, name: s.name },
      settings: S, minuteMs: MINMS, officeOpen: LW ? LW.officeOpen(now) : true,
      /* Patch 336: whether the office's SLA clocks are running. */
      slaOn: SLA_ON,
      kpis, queue: queue.slice(0, 150), channels: Object.values(chan).sort((a, b) => b.leads - a.leads),
      sources: Object.values(src).sort((a, b) => b.leads - a.leads), board, trend, feed, open,
      /* Patch 294: the leads that did not convert, newest first, with why. */
      lost: book.filter(e => String(e.status) === 'lost').sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
        .slice(0, 300).map(e => card(e, { lostReason: e.lost_reason || '', followUps: (counts[String(e.id)] || {}).n || 0 })),
      wonAll: won.slice(0, 300).map(e => card(e, { convertedOn: convDay(e) })),
      totals: { leads: book.length, fresh: book.filter(e => String(e.status || 'new') === 'new').length,
        working: book.filter(e => ['contacted', 'following', 'interested'].includes(String(e.status))).length,
        converted: won.length, lost: book.filter(e => String(e.status) === 'lost').length,
        unassigned: book.filter(e => isOpen(e) && !e.owner_id).length },
      won: won.filter(e => convDay(e) >= monthStart).slice(0, 60).map(e => card(e, { convertedOn: convDay(e) })),
      alerting: { team: team.length, withPush: team.filter(p => db.countPushSubscriptions(p.id) > 0).length,
        without: admin ? team.filter(p => !db.countPushSubscriptions(p.id)).map(p => p.name) : [] },
    };
  }

  route('GET', '/api/staff/leads/command', leadsOnly(async (req, res, s) =>
    json(res, 200, leadCommand(s, Date.now(), /^(1|yes|true)$/i.test(String(url.parse(req.url, true).query.summary || ''))))));

  /* The two clocks, set by an administrator (Leads command → SLAs). */
  route('GET', '/api/staff/leads/sla', leadsOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    return json(res, 200, { settings: LW ? LW.settings() : LWM.clean(null), defaults: LWM.DEFAULTS });
  }));
  route('PUT', '/api/staff/leads/sla', leadsOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    if (!LW) return json(res, 503, { error: 'The lead watch is not running' });
    const b = await readJson(req);
    const out = LW.save(b, s.name);
    if (out.error) return json(res, 422, { error: out.error });
    db.log(s.name, 'changed the lead SLAs', 'first response ' + out.settings.firstMins + ' min, escalate ' + out.settings.escalateMins
      + ' min, combine ' + out.settings.burstMins + ' min' + (out.settings.officeHoursOnly ? ', office hours only' : ''));
    return json(res, 200, { settings: out.settings });
  }));

  route('GET', /^\/api\/staff\/lead\/(\d+)$/, leadsOnly(async (req, res, s, m) => {
    const e = db.enquiryById(Number(m[1]));
    if (!e) return json(res, 404, { error: 'No such enquiry' });
    /* Patch 172: an archived lead is out of the book for everybody but an
       administrator. */
    if (s.role !== 'admin' && String(e.archived_at || '')) return json(res, 404, { error: 'No such enquiry' });
    if (s.role !== 'admin' && e.owner_id && Number(e.owner_id) !== Number(s.id)) {
      return json(res, 403, { error: 'That lead belongs to somebody else' });
    }
    return json(res, 200, {
      lead: leadShape(e, db.leadNoteCounts(), peopleMap()),
      notes: db.leadNotes(e.id).map(n => ({
        id: n.id, who: n.who, kind: n.kind, body: n.body, at: n.created_at,
      })),
    });
  }));

  /* A lead that arrived by phone, or on somebody's personal WhatsApp. It is
     not in the book unless somebody puts it there, and a lead that is not in
     the book is not followed up. */
  route('POST', '/api/staff/leads', leadsOnly(async (req, res, s) => {
    const b = await readJson(req);
    const name = String(b.name || '').trim();
    const phone = String(b.phone || '').trim();
    const email = String(b.email || '').trim();
    if (!name) return json(res, 422, { error: 'A name, at least.' });
    if (!phone && !email) return json(res, 422, { error: 'A number or an email — otherwise there is no way to call them back.' });
    if (email && !validEmail(email)) return json(res, 422, { error: 'That email address is not valid' });
    if (phone && !anyPhone(phone) && !validPhone(phone)) return json(res, 422, { error: 'That does not look like a mobile number \u2014 add the country code if it is not Indian' });

    if (String(b.source || '').trim() && !SOURCES.has(String(b.source).toLowerCase())) {
      return json(res, 422, { error: '"' + String(b.source).slice(0, 30) + '" is not a lead source we track.' });
    }
    const source = SOURCES.has(String(b.source || '').toLowerCase())
      ? String(b.source).toLowerCase() : 'phone';
    /* Patch 295: a lead can be logged at the stage it is really at — a
       referral who has already joined is logged as converted, which makes
       the account in the same step — and given to a counsellor on the spot. */
    const wantStatus = String(b.status || '').trim() || 'contacted';
    if (!['contacted', 'following', 'converted'].includes(wantStatus)) {
      return json(res, 422, { error: 'A lead is logged as contacted, following up or converted.' });
    }
    const own = ownerOrNull(b.ownerId);
    if (!own.ok) return json(res, 422, { error: 'Pick a counsellor from the list.' });
    if (wantStatus === 'converted') {
      if (!validEmail(email)) {
        return json(res, 422, { error: 'A converted lead becomes a student account, and an account needs an email address \u2014 that is what they sign in with.' });
      }
      const known = db.studentByEmail(email.toLowerCase());
      if (known && known.role !== 'student') return json(res, 409, { error: 'That email address belongs to a staff account.' });
    }
    const row = db.addEnquiry({
      name, email, phone: storePhone(phone),
      destination: String(b.destination || '').slice(0, 60),
      consent: 'staff', note: String(b.note || '').trim().slice(0, 400),
      source, campaign: String(b.campaign || '').trim().slice(0, 90),
      sourcePage: 'added by ' + s.name, referrer: '',
      /* Whoever writes it down owns it, unless they say otherwise. A lead
         logged and left unowned is the one that goes cold. */
      ownerId: own.id || s.id,
      status: wantStatus === 'following' ? 'following' : 'contacted',
    });
    if (row) {
      db.addLeadNote(row.id, s.name, 'added',
        'Added by hand' + (b.note ? ' — ' + String(b.note).trim().slice(0, 300) : ''));
      db.log(s.name, 'logged a lead', name + ' (' + source + ')');
    }
    if (row && wantStatus === 'converted') {
      const out = convertLead(db.enquiryById(row.id), s, { counsellorId: own.id || s.id });
      /* The lead is in the book either way; say so if the account was not made. */
      if (out.code !== 200) {
        return json(res, 200, { lead: leadShape(db.enquiryById(row.id), db.leadNoteCounts(), peopleMap()),
          convertError: (out.body && out.body.error) || 'The account could not be made.' });
      }
      return json(res, 200, out.body);
    }
    return json(res, 200, { lead: row ? leadShape(row, db.leadNoteCounts(), peopleMap()) : null });
  }));

  /* A next follow-up is in the future, or it is not a next follow-up. A
     date of 2020 was accepted — and 1999 — and the lead then sat on the
     "overdue" list forever with nobody quite sure why. Blank clears it. */
  function nextFollowUpProblem(v) {
    const raw = String(v == null ? '' : v).trim().slice(0, 10);
    if (!raw) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (!m) return 'The next follow-up has to be a date.';
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const today = new Date(); today.setHours(0, 0, 0, 0);
    if (Number.isNaN(d.getTime())) return 'The next follow-up has to be a date.';
    if (d < today) return 'The next follow-up cannot be in the past — today or later.';
    const far = new Date(today.getFullYear() + 2, today.getMonth(), today.getDate());
    if (d > far) return 'The next follow-up is more than two years away — check the year.';
    return null;
  }

  route('PUT', /^\/api\/staff\/lead\/(\d+)$/, leadsOnly(async (req, res, s, m) => {
    const e = db.enquiryById(Number(m[1]));
    if (!e) return json(res, 404, { error: 'No such enquiry' });
    if (s.role !== 'admin' && e.owner_id && Number(e.owner_id) !== Number(s.id)) {
      return json(res, 403, { error: 'That lead belongs to somebody else' });
    }
    const b = await readJson(req);
    /* Round 30 Sep (issue 21): "banana" answered 200 and was ignored. */
    if (b.status !== undefined && b.status !== '' && !LEAD_STATUS.includes(b.status)) {
      return json(res, 422, { error: '"' + String(b.status).slice(0, 30) + '" is not a lead status. Use one of: ' + LEAD_STATUS.join(', ') + '.' });
    }
    if (b.source !== undefined && b.source !== '' && !SOURCES.has(String(b.source).toLowerCase())) {
      return json(res, 422, { error: '"' + String(b.source).slice(0, 30) + '" is not a lead source we track.' });
    }
    const status = LEAD_STATUS.includes(b.status) ? b.status : (e.status || 'new');
    /* A caller who says nothing about the reason keeps the one already
       recorded. This is not politeness: the leads book now assigns an owner
       from the row, sending ownerId and nothing else, and without this a lead
       already marked lost would come back 422 asking why it did not convert —
       a question it answered weeks ago. */
    const reason = status === 'lost'
      ? (LOST_REASONS.includes(b.lostReason) ? b.lostReason
         : (LOST_REASONS.includes(e.lost_reason) ? e.lost_reason : 'other'))
      : '';
    /* Lost, and no reason chosen — nor one on the record. The list exists so
       the reasons can be counted; free text and a shrug cannot be. */
    if (status === 'lost' && !b.lostReason && !e.lost_reason) {
      return json(res, 422, { error: 'Say why it did not convert — that is the half of this worth recording.' });
    }
    let ownerId = e.owner_id;
    if (b.ownerId !== undefined) {
      ownerId = b.ownerId ? Number(b.ownerId) : null;
      if (ownerId && !db.studentById(ownerId)) return json(res, 404, { error: 'No such person' });
      /* 3 Nov (owner): the marketing level hands leads to counsellors. */
      if (s.role !== 'admin' && !canMarket(s) && ownerId && Number(ownerId) !== Number(s.id)) {
        return json(res, 403, { error: 'Only an administrator or the marketing team can hand a lead to somebody else.' });
      }
    }

    if (b.nextAt !== undefined) {
      const bad = nextFollowUpProblem(b.nextAt);
      if (bad) return json(res, 422, { error: bad, fields: [{ field: 'nextAt', why: bad }] });
    }
    const row = db.updateEnquiry(e.id, {
      source: b.source && SOURCES.has(String(b.source).toLowerCase())
        ? String(b.source).toLowerCase() : (e.source || 'website'),
      campaign: b.campaign !== undefined ? String(b.campaign).slice(0, 90) : (e.campaign || ''),
      ownerId, status, lostReason: reason,
      nextAt: b.nextAt !== undefined ? String(b.nextAt).slice(0, 30) : (e.next_at || ''),
      studentId: e.student_id,
      note: b.note !== undefined ? String(b.note).slice(0, 400) : (e.note || ''),
      destination: b.destination !== undefined
        ? String(b.destination).slice(0, 60) : (e.destination || ''),
    });

    /* What changed, on the thread, so the history reads as a history rather
       than as a field that is different today. */
    const said = [];
    if ((e.status || 'new') !== status) {
      said.push('Moved to ' + status + (reason ? ' (' + reason.replace(/-/g, ' ') + ')' : ''));
    }
    if (Number(e.owner_id || 0) !== Number(ownerId || 0)) {
      const who = ownerId ? (db.studentById(ownerId) || {}).name : 'nobody';
      said.push('Given to ' + who);
    }
    if ((e.next_at || '') !== (row.next_at || '') && row.next_at) {
      said.push('Next follow-up ' + row.next_at);
    }
    if (said.length) db.addLeadNote(e.id, s.name, 'change', said.join('. '));
    if ((e.status || 'new') === 'new' && status !== 'new') leadResponded(row, s.name, status);

    return json(res, 200, {
      lead: leadShape(row, db.leadNoteCounts(), peopleMap()),
      notes: db.leadNotes(e.id).map(n => ({
        id: n.id, who: n.who, kind: n.kind, body: n.body, at: n.created_at,
      })),
    });
  }));

  /*
   * 8 Oct (F6): IS THIS PERSON ALREADY HERE?
   *
   * GET /api/staff/lead-lookup?email=&phone=
   *   → { student: {id, name, email} | null, leads: [{id, name, status, created_at, owner}] }
   *
   * Asked before a lead is written down by hand, and when one is opened: the
   * same number on three open leads is three counsellors ringing one person.
   * Email lowercased; phone by its last ten digits, so "+91 98765 43210" and
   * "9876543210" are one number. Converted and lost leads are finished
   * business and are left out of the list — but if the person converted, the
   * student they became is reported, because that is the answer.
   */
  route('GET', '/api/staff/lead-lookup', leadsOnly(async (req, res, s) => {
    const q = url.parse(req.url, true).query;
    const email = String(q.email || '').trim().toLowerCase();
    const digits = String(q.phone || '').replace(/\D/g, '').slice(-10);
    if (!email && digits.length < 10) {
      return json(res, 422, { error: 'An email address or a ten-digit number to look up.' });
    }
    const same = e => (email && String(e.email || '').trim().toLowerCase() === email)
      || (digits.length === 10 && String(e.phone || '').replace(/\D/g, '').slice(-10) === digits);
    const people = peopleMap();
    let rows = db.allEnquiries().filter(same);
    /* A counsellor sees their own and the unowned, as on the Leads screen. */
    if (s.role !== 'admin') rows = rows.filter(e => !e.owner_id || Number(e.owner_id) === Number(s.id));
    const open = rows.filter(e => e.status !== 'converted' && e.status !== 'lost');
    /* The student: by email first, then through a converted lead, then by
       phone among the students. */
    let student = email ? db.studentByEmail(email) : null;
    if (student && student.role !== 'student') student = null;
    if (!student) {
      const won = rows.find(e => e.status === 'converted' && e.student_id);
      if (won) student = db.studentById(won.student_id);
      if (student && student.role !== 'student') student = null;
    }
    if (!student && digits.length === 10) {
      student = db.allStudents().find(st => String(st.phone || '').replace(/\D/g, '').slice(-10) === digits) || null;
    }
    return json(res, 200, {
      student: student ? { id: student.id, name: student.name, email: student.email } : null,
      leads: open.map(e => ({
        id: e.id, name: e.name, status: e.status || 'new', created_at: e.created_at,
        owner: e.owner_id && people.get(Number(e.owner_id)) ? people.get(Number(e.owner_id)).name : '',
        ownerId: e.owner_id || null, source: e.source || 'website',
        phone: e.phone || '', email: e.email || '',
      })),
      /* How many finished leads matched, so the screen can say "and two
         older ones, closed". */
      closed: rows.length - open.length,
    });
  }));

  /*
   * POST /api/staff/lead/:id/merge {into: leadId} — fold a duplicate into the
   * lead that stays. Its notes move across; blanks on the keeper are filled
   * from the duplicate; the duplicate is deleted. Admins only, and logged.
   */
  route('POST', /^\/api\/staff\/lead\/(\d+)\/merge$/, leadsOnly(async (req, res, s, m) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Only an administrator can merge leads' });
    const from = db.enquiryById(Number(m[1]));
    if (!from) return json(res, 404, { error: 'No such enquiry' });
    const b = await readJson(req);
    const into = db.enquiryById(Number(b.into || 0));
    if (!into) return json(res, 404, { error: 'No such lead to merge into' });
    if (Number(into.id) === Number(from.id)) return json(res, 422, { error: 'That is the same lead.' });
    const out = db.mergeLead(from.id, into.id);
    if (out.error) return json(res, 400, { error: out.error });
    db.addLeadNote(into.id, s.name, 'change',
      'Merged in lead #' + from.id + ' (' + (from.name || from.email || from.phone || 'no name') + ')'
      + (out.moved ? ' with ' + out.moved + ' note' + (out.moved === 1 ? '' : 's') : ''));
    db.log(s.name, 'merged leads',
      '#' + from.id + ' (' + (from.name || from.email || from.phone) + ') into #' + into.id
      + ' (' + (into.name || into.email || into.phone) + ')');
    const row = db.enquiryById(into.id);
    return json(res, 200, {
      ok: true, merged: from.id, into: into.id, movedNotes: out.moved,
      lead: leadShape(row, db.leadNoteCounts(), peopleMap()),
      notes: db.leadNotes(into.id).map(n => ({
        id: n.id, who: n.who, kind: n.kind, body: n.body, at: n.created_at,
      })),
    });
  }));

  /* A lead that should not be in the book: a duplicate, a test, somebody who
     typed nonsense into the form. Kept simple — there is nothing downstream of
     an enquiry that a deletion could orphan except its own notes. */
  /* Patch 172 (15 Oct, item 7): DELETE IS AN ADMINISTRATOR'S, AND IT ARCHIVES.
   *
   * A counsellor could delete any unowned lead, and the tester's permission
   * check deleted lead #1 for good — there was no undo. Now: a counsellor gets
   * 403 on every lead. An administrator's DELETE archives (archived_at set,
   * the lead leaves every list and alert, Restore brings it back). Only an
   * ARCHIVED lead can be deleted for good, and only by asking for it in so
   * many words: DELETE ...?for=good (or {forGood: true}). */
  route('DELETE', /^\/api\/staff\/lead\/(\d+)$/, leadsOnly(async (req, res, s, m) => {
    const id = Number(m[1]);
    const lead = db.enquiryById(id);
    if (!lead) return json(res, 404, { error: 'No such enquiry' });
    if (s.role !== 'admin') {
      return json(res, 403, { error: 'Only an administrator can remove a lead. Mark it lost, or ask an administrator to archive it.' });
    }
    const q = url.parse(req.url, true).query;
    let b = {};
    try { b = (await readJson(req)) || {}; } catch (e) { b = {}; }
    const forGood = /^(good|1|yes|true)$/i.test(String(q.for || q.forGood || '')) || b.forGood === true;
    const label = (lead.name || lead.email || lead.phone) || ('#' + id);
    if (!String(lead.archived_at || '')) {
      if (forGood) {
        return json(res, 409, { error: 'Archive the lead first. Only an archived lead can be deleted for good.' });
      }
      db.setLeadArchived(id, true);
      db.addLeadNote(id, s.name, 'change', 'Archived — taken out of the book');
      db.log(s.name, 'lead archived', label + ' (#' + id + ')');
      return json(res, 200, { ok: true, archived: true });
    }
    if (!forGood) {
      return json(res, 409, { error: 'This lead is already archived. Restore it, or choose "Delete for good".', archived: true });
    }
    db.deleteLead(id);
    db.log(s.name, 'lead deleted for good', label + ' (#' + id + ', was archived)');
    return json(res, 200, { ok: true, deleted: true });
  }));

  route('POST', /^\/api\/staff\/lead\/(\d+)\/(archive|restore)$/, leadsOnly(async (req, res, s, m) => {
    const id = Number(m[1]);
    const lead = db.enquiryById(id);
    if (!lead) return json(res, 404, { error: 'No such enquiry' });
    if (s.role !== 'admin') return json(res, 403, { error: 'Only an administrator can archive or restore a lead.' });
    const on = m[2] === 'archive';
    db.setLeadArchived(id, on);
    db.addLeadNote(id, s.name, 'change', on ? 'Archived — taken out of the book' : 'Restored to the book');
    db.log(s.name, on ? 'lead archived' : 'lead restored', ((lead.name || lead.email || lead.phone) || '') + ' (#' + id + ')');
    const row = db.enquiryById(id);
    return json(res, 200, { ok: true, archived: on,
      lead: leadShape(row, db.leadNoteCounts(), peopleMap()) });
  }));

  /*
   * MANY AT ONCE (go-live spam test, 3 Nov). A flood is three hundred rows
   * in the book, each with its own fifteen-minute clock; archiving them one
   * press at a time is an afternoon, and until they are gone the real leads
   * are under them. An administrator sends the ids (the Leads screen sends
   * what its filters show); they leave the book, the queue and the alerts in
   * one transaction. Archived, not deleted — "Delete for good" stays one at a
   * time, on purpose.
   */
  route('POST', '/api/staff/leads/archive-many', leadsOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Only an administrator can archive leads.' });
    const b = await readJson(req);
    const ids = Array.isArray(b.ids) ? b.ids : [];
    if (!ids.length) return json(res, 422, { error: 'Which leads? Send their ids.' });
    if (ids.length > 2000) return json(res, 422, { error: 'Two thousand at a time at most.' });
    const why = String(b.why || '').trim().slice(0, 120) || 'archived with others';
    const n = db.archiveLeads(ids, s.name, why);
    db.log(s.name, 'leads archived', n + ' lead' + (n === 1 ? '' : 's') + ' — ' + why);
    return json(res, 200, { ok: true, archived: n, archivedCount: db.archivedEnquiries().length });
  }));

  route('POST', /^\/api\/staff\/lead\/(\d+)\/note$/, leadsOnly(async (req, res, s, m) => {
    const e = db.enquiryById(Number(m[1]));
    if (!e) return json(res, 404, { error: 'No such enquiry' });
    if (s.role !== 'admin' && e.owner_id && Number(e.owner_id) !== Number(s.id)) {
      return json(res, 403, { error: 'That lead belongs to somebody else' });
    }
    const b = await readJson(req);
    const body = String(b.body || '').trim().slice(0, 2000);
    if (!body) return json(res, 422, { error: 'Nothing to record.' });
    const kind = ['call', 'whatsapp', 'email', 'meeting', 'note'].includes(b.kind)
      ? b.kind : 'note';
    /* Checked BEFORE anything is written. The date was validated at the end,
       by which point the note was already on the record and the lead had
       already been moved to "contacted" — so a 422 that reads as "nothing
       happened" had in fact happened, and the counsellor who did the sensible
       thing and tried again logged the same call twice. */
    if (b.nextAt !== undefined) {
      const bad0 = nextFollowUpProblem(b.nextAt);
      if (bad0) return json(res, 422, { error: bad0, fields: [{ field: 'nextAt', why: bad0 }] });
    }
    db.addLeadNote(e.id, s.name, kind, body);
    if ((e.status || 'new') === 'new') leadResponded(Object.assign({}, e, { owner_id: e.owner_id || s.id }), s.name, kind);

    /* Writing down what you said to somebody IS contacting them — a lead that
       has a call logged against it is not "new" any more, and leaving it as
       new is how the untouched count lies. */
    const next = {};
    if ((e.status || 'new') === 'new') next.status = 'contacted';
    if (!e.owner_id) next.ownerId = s.id;
    if (Object.keys(next).length) {
      db.updateEnquiry(e.id, Object.assign({
        source: e.source, campaign: e.campaign, ownerId: e.owner_id,
        status: e.status || 'new', lostReason: e.lost_reason, nextAt: e.next_at,
        studentId: e.student_id, note: e.note, destination: e.destination,
      }, next));
    }
    if (b.nextAt !== undefined) {
      const bad = nextFollowUpProblem(b.nextAt);
      if (bad) return json(res, 422, { error: bad, fields: [{ field: 'nextAt', why: bad }] });
      const row0 = db.enquiryById(e.id);
      db.updateEnquiry(e.id, {
        source: row0.source, campaign: row0.campaign, ownerId: row0.owner_id,
        status: row0.status, lostReason: row0.lost_reason,
        nextAt: String(b.nextAt).slice(0, 30), studentId: row0.student_id,
        note: row0.note, destination: row0.destination,
      });
    }

    const row = db.enquiryById(e.id);
    return json(res, 200, {
      lead: leadShape(row, db.leadNoteCounts(), peopleMap()),
      notes: db.leadNotes(e.id).map(n => ({
        id: n.id, who: n.who, kind: n.kind, body: n.body, at: n.created_at,
      })),
    });
  }));


  /*
   * A lead becomes a student.
   *
   * This is the moment the business has been waiting for and there was no
   * button for it: a counsellor who talked somebody round had to go to a
   * different screen, retype the name, the email and the number they were
   * looking at, and hope they matched — and the lead stayed sitting in the
   * book as "new" forever, so the conversion rate was always zero.
   *
   * The account is made with a password nobody chose, which opens exactly one
   * thing: the screen that replaces it. The details are emailed. The lead is
   * marked converted and tied to the student, so the two are the same person
   * from here on.
   */
  /* The conversion itself: the account (made, or found), the counsellor, the
     lead closed as converted. Returns { code, body }. Since patch 295 the
     Log a lead form uses it too. */
  function convertLead(e, s, b) {
    const name = String(b.name || e.name || '').trim().slice(0, 80);
    const email = String(b.email || e.email || '').trim().toLowerCase();
    /* Patch 274: the number as the lead has it, country code and all. */
    const phone = storePhone(String(b.phone || e.phone || '').trim());

    if (!name) return { code: 422, body: { error: 'They need a name' } };
    if (!validEmail(email)) {
      return { code: 422, body: {
        error: 'An account needs an email address — that is what they sign in with. '
             + 'Ask them for one and put it on the lead first.',
      } };
    }

    /* Already has an account: tie the lead to it rather than refusing, because
       the person exists either way and two records for one student is worse
       than one that was made twice. */
    let person = db.studentByEmail(email);
    let password = '';
    let made = false;
    if (person) {
      if (person.role !== 'student') {
        return { code: 409, body: { error: 'That email address belongs to a staff account.' } };
      }
    } else {
      password = newPassword();
      const salt = newSalt();
      person = db.createStudent(email, name, phone,
        hashPassword(password, salt), salt, 'student');
      db.setMustChange(person.id, true);
      made = true;
      mail.send(Object.assign({ to: person.email }, EMAILS.credentials({
        name: person.name, email: person.email, password, siteUrl,
        role: 'student', madeBy: s.name,
      }))).catch(() => {});
      /* Any order already filed under that address — somebody who paid on the
         website before anybody talked to them — belongs to this account. */
      try { db.claimOrders(person.id, email); } catch (err) { /* not fatal */ }
      seedMessages(person);
    }

    /* Whoever converted them looks after them, unless an administrator did it,
       in which case the lead's owner does. */
    /* Patch 172 (15 Oct, item 10): only ever an ACTIVE counsellor — the lead's
       owner carried over could be a closed or a test account ("qwe"), and the
       converting counsellor could be a test account too. None: Unassigned. */
    const assignable = id => !!id && db.activeCaseworkers().some(c => Number(c.id) === Number(id));
    /* Patch 295: a counsellor named when the lead was logged as converted
       looks after them, whoever logged it. */
    const owner = assignable(b.counsellorId) ? Number(b.counsellorId)
      : s.role === 'counsellor' && assignable(s.id) ? s.id
      : (assignable(e.owner_id) ? Number(e.owner_id) : null);
    if (owner) { try { db.assignCounsellor(person.id, owner); } catch (err) { /* not fatal */ } }

    const row = db.updateEnquiry(e.id, {
      source: e.source, campaign: e.campaign, ownerId: e.owner_id || s.id,
      status: 'converted', lostReason: '', nextAt: '',
      studentId: person.id, note: e.note, destination: e.destination,
    });
    db.addLeadNote(e.id, s.name, 'converted',
      made ? 'Converted. Account made for ' + email + ' and the sign-in details emailed.'
           : 'Converted. They already had an account on ' + email + '.');
    db.log(s.name, 'converted a lead', name + ' — ' + email);

    return { code: 200, body: {
      lead: leadShape(row, db.leadNoteCounts(), peopleMap()),
      notes: db.leadNotes(e.id).map(n => ({
        id: n.id, who: n.who, kind: n.kind, body: n.body, at: n.created_at,
      })),
      student: { id: person.id, name: person.name, email: person.email },
      accountCreated: made,
      /* Shown once, on the screen, because email to a wrong address is the
         normal failure and a counsellor sitting with the student on the phone
         can read it out. */
      password: password || '',
    } };
  }

  /* Patch 346: the Leads page as a daily work queue — stages, Log contact,
     comments and history, close reasons, archive with reasons and Undo.
     server/leadbook.js; the routes above stay for Leads command. */
  const LEADBOOK = require('./leadbook.js')({
    db, route, json, readJson, leadsOnly, enqRef, convertLead, live, DAYS, url, canMarket, profileLine,
    responded: (row, who, how) => leadResponded(row, who, how),
    countryCode: v => { const d = String(v || '').trim(); return d.length === 2 ? d.toUpperCase() : ((ISO_COUNTRIES.byName(d) || {}).code || ''); },
  });

  route('POST', /^\/api\/staff\/lead\/(\d+)\/convert$/, leadsOnly(async (req, res, s, m) => {
    const e = db.enquiryById(Number(m[1]));
    if (!e) return json(res, 404, { error: 'No such enquiry' });
    if (s.role !== 'admin' && e.owner_id && Number(e.owner_id) !== Number(s.id)) {
      return json(res, 403, { error: 'That lead belongs to somebody else' });
    }
    const b = await readJson(req);
    const out = convertLead(e, s, b);
    return json(res, out.code, out.body);
  }));

  route('GET', /^\/api\/staff\/chat\/(\d+)$/, caseworkOnly(async (req, res, s, m) => {
    const c = db.chatById(Number(m[1]));
    if (!c) return json(res, 404, { error: 'No such chat' });
    db.markChatSeen(c.id);
    return json(res, 200, { chat: chatShape(c) });
  }));

  /* Patch 333: a file from the office on the direct WhatsApp number. */
  route('POST', /^\/api\/staff\/chat\/(\d+)\/file$/, caseworkOnly(async (req, res, s, m) => {
    const c = db.chatById(Number(m[1]));
    if (!c) return json(res, 404, { error: 'No such chat' });
    if (!isWaChat(c) || waViaOf(c.id) !== 'cloud' || !notify.whatsappReady) return json(res, 409, { error: 'Files can be sent from here only on the WhatsApp number connected directly. Send this one from the WhatsApp app.' });
    const parsed = await oneFile(req, res);
    if (!parsed) return true;
    const f = parsed.file;
    if (f.data.length > 15 * 1024 * 1024) return json(res, 413, { error: 'That file is over 15 MB.' });
    const ext0 = path.extname(String(f.filename || '')).toLowerCase();
    const mime = Object.keys(WA_EXT).find(k => WA_EXT[k] === ext0) || (ext0 === '.jpeg' ? 'image/jpeg' : 'application/octet-stream');
    const caption = String((parsed.fields || {}).caption || '').slice(0, 1000);
    const sent = await notify.whatsappFile(c.phone, { name: f.filename, mime, data: f.data }, caption);
    if (!sent.ok) return json(res, 502, { error: 'WhatsApp did not take this file (' + String(sent.error || '').slice(0, 160) + '). Files can be sent only within 24 hours of their last message.' });
    const n = waKeepFile(f.data, mime, f.filename);
    db.addChatMessage(c.id, 'them', ((caption ? caption + '\n' : '') + waFileMark(n, mime, f.filename)).slice(0, 2000), s.name);
    live.toAllStaff('chat', { id: c.id, kind: 'replied', at: new Date().toISOString() });
    db.log(s.name, 'sent a file on WhatsApp', c.name + ' \u00b7 ' + f.filename);
    return json(res, 200, { chat: chatShape(db.chatById(c.id)) });
  }));
  /* Patch 333: after 24 hours of silence only an approved message may go. */
  route('POST', /^\/api\/staff\/chat\/(\d+)\/followup$/, caseworkOnly(async (req, res, s, m) => {
    const c = db.chatById(Number(m[1]));
    if (!c) return json(res, 404, { error: 'No such chat' });
    const fu = waFollowUp();
    if (!isWaChat(c) || waViaOf(c.id) !== 'cloud' || !notify.whatsappReady) return json(res, 409, { error: 'The follow-up goes only on the WhatsApp number connected directly.' });
    if (!fu.name) return json(res, 409, { error: 'No follow-up message is set. Add the approved template name on Organisation \u2192 Settings \u2192 Connections.' });
    const first = String(c.name || '').replace(/^\+?\d[\d\s]+$/, '').split(' ')[0] || 'there';
    const sent = await notify.whatsappNamedTemplate(c.phone, fu.name, fu.lang, (await readJson(req)).noName ? [] : [first]);
    if (!sent.ok) return json(res, 502, { error: 'WhatsApp did not take the follow-up (' + String(sent.error || '').slice(0, 200) + ').' });
    db.addChatMessage(c.id, 'them', '[Follow-up sent \u2014 approved message \u201c' + fu.name + '\u201d]', s.name);
    live.toAllStaff('chat', { id: c.id, kind: 'replied', at: new Date().toISOString() });
    db.log(s.name, 'sent a WhatsApp follow-up', c.name);
    return json(res, 200, { chat: chatShape(db.chatById(c.id)) });
  }));
  /* Patch 333: the files on WhatsApp chats, for the office only. */
  route('GET', /^\/api\/staff\/wa-file\/([a-z0-9]+-[a-f0-9]{12}\.[a-z0-9]{1,6})$/, caseworkOnly(async (req, res, s, m) => {
    const fp = path.join(waFileDir, m[1]);
    if (!fs.existsSync(fp)) return json(res, 404, { error: 'That file is not here' });
    const ext = path.extname(fp).toLowerCase();
    const type = Object.keys(WA_EXT).find(k => WA_EXT[k] === ext) || 'application/octet-stream';
    const safe = /^(image\/(jpeg|png|webp)|application\/pdf|audio\/|video\/)/.test(type);
    res.writeHead(200, { 'Content-Type': type, 'Content-Disposition': (safe ? 'inline' : 'attachment') + '; filename="' + m[1] + '"',
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600', 'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox" });
    fs.createReadStream(fp).pipe(res);
    return true;
  }));

  route('POST', /^\/api\/staff\/chat\/(\d+)\/reply$/, caseworkOnly(async (req, res, s, m) => {
    const c = db.chatById(Number(m[1]));
    if (!c) return json(res, 404, { error: 'No such chat' });
    const b = await readJson(req);
    const body = String(b.body || '').trim().slice(0, 2000);
    if (!body) return json(res, 422, { error: 'Nothing to send' });

    /* Patch 325: a WhatsApp chat is answered on WhatsApp. Meta allows a
       free reply within 24 hours of their last message; after that it
       refuses, and the screen says so rather than pretending it went. */
    if (isIgChat(c)) {
      const sent = instagram ? await instagram.send(String(c.token).slice(3), body.slice(0, 1000)) : { ok: false, error: 'not connected' };
      if (!sent || !sent.ok) return json(res, 502, { error: 'Instagram did not take this reply' + (sent && sent.error ? ' (' + String(sent.error).slice(0, 160) + ')' : '') + '. Instagram only allows a reply within 24 hours of their last message; after that, answer from the Instagram app.' });
    }
    if (isWaChat(c) && (waViaOf(c.id) === 'f2' || !notify.whatsappReady)) {
      /* Patch 332: the number is on Fast2SMS — through its API when the key is on the card. */
      const f2 = f2Cfg();
      if (!f2.apiKey || !f2.numberId) return json(res, 503, { error: 'Replies from the website are not switched on for WhatsApp. Answer from the WhatsApp app — this conversation is already on the lead.' });
      const sent = await F2S.send(f2, c.phone, body);
      if (!sent.ok) return json(res, 502, { error: 'Fast2SMS did not take this reply (' + String(sent.error || '').slice(0, 160) + '). WhatsApp allows a free reply only within 24 hours of their last message; otherwise answer from the WhatsApp app.' });
    } else if (isWaChat(c)) {
      const sent = await notify.whatsappText(c.phone, body);
      if (!sent || !sent.ok) return json(res, 502, { followUp: !!waFollowUp().name, error: 'WhatsApp did not take this reply' + (sent && sent.error ? ' (' + String(sent.error).slice(0, 160) + ')' : '') + '. WhatsApp only allows a free reply within 24 hours of their last message' + (waFollowUp().name ? '; after that, send the approved follow-up message.' : '; after that, call them.') });
    }
    const msg = db.addChatMessage(c.id, 'them', body, s.name);
    if (!isWaChat(c) && !isIgChat(c)) {
      /* Straight down the visitor's open stream. This is the half that makes it a
         chat rather than a contact form with extra steps. */
      live.toGuest(c.token, 'chat', { who: 'them', t: body, name: s.name, at: msg.created_at });
      /* Patch 282: on screen now, or emailed in five minutes if not seen. */
      const onScreen = !!(live && live.isGuestOnline && live.isGuestOnline(c.token));
      if (onScreen) chatSeenAt.set(c.id, Date.now()); else chatMailLater(c, s.name, Date.parse(msg.created_at) || Date.now());
    }
    live.toAllStaff('chat', { id: c.id, kind: 'replied', at: msg.created_at });
    db.log(s.name, 'chat replied', c.name + (c.phone ? ' (' + c.phone + ')' : ''));
    /* Patch 221: a reply in the chat IS the first response. The lead the chat
       filed is moved off "new" and noted, so the queue, the SLA clock and the
       escalation all stop for it. */
    try {
      const lead = leadForChat(c);
      if (lead && (lead.status || 'new') === 'new') {
        db.addLeadNote(lead.id, s.name, isWaChat(c) ? 'whatsapp' : 'chat', (isWaChat(c) ? 'Replied on WhatsApp: \u201c' : isIgChat(c) ? 'Replied on Instagram: \u201c' : 'Replied in the website chat: \u201c') + body.slice(0, 300) + '\u201d');
        const row = db.updateEnquiry(lead.id, {
          source: lead.source, campaign: lead.campaign, ownerId: lead.owner_id || s.id,
          status: 'contacted', lostReason: lead.lost_reason, nextAt: lead.next_at,
          studentId: lead.student_id, note: lead.note, destination: lead.destination,
        });
        leadResponded(row, s.name, isWaChat(c) ? 'whatsapp' : 'chat');
      }
    } catch (e) { /* the reply went; the book catches up on the next one */ }
    return json(res, 200, { chat: chatShape(db.chatById(c.id)) });
  }));

  route('POST', /^\/api\/staff\/chat\/(\d+)\/close$/, caseworkOnly(async (req, res, s, m) => {
    const c = db.chatById(Number(m[1]));
    if (!c) return json(res, 404, { error: 'No such chat' });
    const next = c.status === 'open' ? 'done' : 'open';
    db.setChatStatus(c.id, next);
    return json(res, 200, { status: next });
  }));

  /* ------------------------------------------------------- the catalogue */
  /*
   * Counsellors edit this, not just admins: they are the ones who know that a
   * university has changed its fee or closed an intake, and making them file a
   * request to an admin is how a catalogue goes stale.
   *
   * Every write is logged with who did it. On a list several people edit, "who
   * put this on the site?" is a question that gets asked.
   */
  const FIELD_LIMITS = { program: 140, university: 140, city: 80, url: 400, field: 80,
    /* A short name is short. 40 is room for the longest real one and not
       room for somebody pasting the full name into the wrong column. */
    shortName: 40 };

  const FALLBACK_BANDS = [
    { id: 'u10', ceilInr: 1000000 }, { id: 'u20', ceilInr: 2000000 },
    { id: 'above20', ceilInr: 4000000 }, { id: 'elite', ceilInr: null },
  ];

  function topBand() {
    let bands = FALLBACK_BANDS;
    try { const f = content && content.get('finder'); if (f && f.bands && f.bands.length) bands = f.bands; } catch (e) {}
    const top = bands.find(b => b.ceilInr == null);
    return top ? top.id : bands[bands.length - 1].id;
  }
  /** Which budget bucket a fee falls in, by the ceilings the office set. */
  /* 3 Nov (live scale): the ceilings, read once and kept for two seconds —
     the start-up re-band called bandFor for 68,000 rows and each call read
     and cleaned the finder settings from the database (3 s of boot, 1.5 s
     of it the query). Two seconds is shorter than any edit-and-save. */
  let bandsMemo = null;
  function bandsNow() {
    const now = Date.now();
    if (bandsMemo && now - bandsMemo.at < 2000) return bandsMemo.bands;
    let bands = FALLBACK_BANDS;
    try {
      const f = content && content.get('finder');
      if (f && f.bands && f.bands.length) bands = f.bands;
    } catch (e) { /* fall back rather than refuse to save a programme */ }
    bandsMemo = { at: now, bands };
    return bands;
  }
  function bandFor(totalInr) {
    const bands = bandsNow();
    const fee = Math.max(0, Number(totalInr) || 0);
    for (const b of bands) {
      if (b.ceilInr == null) return b.id;      // the top band takes the rest
      if (fee <= b.ceilInr) return b.id;
    }
    return bands[bands.length - 1].id;
  }

  /**
   * Put every programme back in the right bucket.
   *
   * Called when the ceilings change. Without it a new boundary applies only to
   * programmes edited afterwards, so the filter would show a mix of the old
   * rule and the new one — which is harder to notice, and harder to explain,
   * than it simply not working.
   */
  function rebandAll(who) {
    bandsMemo = null;   // the ceilings have just changed: read them afresh
    let moved = 0;
    /* The database does it when it can: a million rows are not each read
       whole, re-saved and re-indexed for a band that lives in one column. */
    if (typeof db.rebandAll === 'function') return db.rebandAll(bandFor, who);
    db.programmes(true).forEach(r => {
      const want = bandFor(r.total_inr);
      if (want === r.band) return;
      db.saveProgramme({
        id: r.id, program: r.program, university: r.university, city: r.city,
        country: r.country, level: r.level, field: r.field, band: want,
        isPublic: !!r.is_public, fit: r.fit, minCgpa: r.min_cgpa,
        germanGpa: r.german_gpa == null ? null : Number(r.german_gpa),
        reqs: REQS.parse(r.reqs),
        shortName: shortNameOf(r.short_name),
        totalInr: r.total_inr, url: r.url,
      feeModel: r.fee_model || (r.is_public ? 'package' : 'free'),
        active: !!r.active, searchOnly: !!r.search_only,
        featured: !!r.featured, featureSort: r.feature_sort || 0,
        intakes: (() => { try { return JSON.parse(r.intakes) || []; } catch (e) { return []; } })(),
      }, who);
      moved++;
    });
    return moved;
  }

  /*
   * The words on the filters are `master`, `autumn`, `u20`. The words a
   * counsellor types into a spreadsheet are "Masters", "MSc", "Fall", "under
   * 20L". The old code compared against the first list and replaced anything
   * else with nothing — so a row that said "Masters" was imported with no
   * level at all, dropped out of the level filter on the home page, and looked
   * fine everywhere the counsellor thought to check. Silent is the problem:
   * translate what can be translated, and report the rest as a warning on the
   * row rather than swallowing it.
   */
  const LEVELS = {
    master: 'master', masters: 'master', ms: 'master', msc: 'master', ma: 'master',
    meng: 'master', mtech: 'master', pg: 'master', postgraduate: 'master', pgt: 'master',
    bachelor: 'bachelor', bachelors: 'bachelor', ba: 'bachelor', bsc: 'bachelor',
    beng: 'bachelor', undergraduate: 'bachelor', undergrad: 'bachelor', ug: 'bachelor',
    mba: 'mba', executivemba: 'mba', emba: 'mba',
    phd: 'phd', doctorate: 'phd', doctoral: 'phd',
    diploma: 'diploma', pgdiploma: 'diploma', pgdip: 'diploma',
    foundation: 'foundation', pathway: 'foundation', premasters: 'foundation',
  };
  const normLevel = v => LEVELS[String(v || '').toLowerCase().replace(/[^a-z]/g, '')] || '';

  const SEASONS = {
    winter: 'winter', jan: 'winter', january: 'winter',
    summer: 'summer', may: 'summer', june: 'summer',
    autumn: 'autumn', fall: 'autumn', sep: 'autumn', september: 'autumn',
    spring: 'spring', feb: 'spring', march: 'spring',
  };
  const normSeason = v => SEASONS[String(v || '').toLowerCase().replace(/[^a-z]/g, '')] || '';

  const BANDS = {
    u10: 'u10', under10: 'u10', under10l: 'u10',
    u20: 'u20', under20: 'u20', under20l: 'u20',
    above20: 'above20', over20: 'above20', above20l: 'above20',
    elite: 'elite', premium: 'elite',
  };
  const normBand = v => BANDS[String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '')] || '';

  /* A short name is text or it is nothing. `String(undefined)` is the word
     "undefined", and five rows reached the public pages with that as the
     university's name (2 Oct). Every write of shortName in this file goes
     through here, and so does every read that puts one on a page. */
  const shortNameOf = v => {
    if (v == null) return '';
    const s = String(v).trim();
    return /^(undefined|null|nan)$/i.test(s) ? '' : s;
  };

  function cleanProgramme(b, existing) {
    const t = (k, max) => String(b[k] == null ? (existing ? existing[k] : '') : b[k]).trim().slice(0, max);
    const country = String(b.country || '').toUpperCase().slice(0, 2);
    const out = {
      id: String(b.id || '').trim() || ('own-' + crypto.randomBytes(5).toString('hex')),
      /* CNS-07 (7): "MEngEngineering and…" — a degree glued to the name it
         precedes. A space goes back between them (MEng, MSc, MBA, MA, BSc…
         followed by a capitalised word); "(MScIH)" is left alone. */
      program: UNIS.spaceDegree(t('program', FIELD_LIMITS.program)),
      university: t('university', FIELD_LIMITS.university),
      /* WHAT THE UNIVERSITY IS ACTUALLY CALLED.
       *
       * "Let's use university name in German shortened format. For ex: TU
       * Dortmund, HAW Kiel, FH Dortmund, TU Berlin, FU Berlin, HU Berlin, HTW
       * Berlin, BHT Berlin etc."
       *
       * Nobody in Germany writes "Berliner Hochschule für Technik" and nobody
       * searching for it types that either — a counsellor on a call says BHT
       * Berlin, the student's own screen said the other thing, and they were
       * not obviously the same place.
       *
       * TYPED, not derived. "Technische Universität X" → "TU X" is a rule that
       * works until Darmstadt (h_da), Kiel (FH Kiel and HAW Kiel are different
       * institutions) and every Fachhochschule that renamed itself. A wrong
       * abbreviation on a shortlist is worse than a long correct one, and a
       * derived one cannot be corrected by the office. So it is a column, it
       * is blank for everything outside Germany, and blank means "use the full
       * name" rather than "guess". */
      /* The row from the database calls this column short_name, so the
         generic fallback above read existing.shortName — undefined — and
         String() made it the word. This is where "undefined" came from. */
      shortName: shortNameOf(b.shortName == null ? (existing ? existing.short_name : '') : b.shortName)
        .slice(0, FIELD_LIMITS.shortName),
      city: t('city', FIELD_LIMITS.city),
      country,
      level: normLevel(b.level),
      field: t('field', FIELD_LIMITS.field),
      band: normBand(b.band),
      isPublic: !!b.isPublic,
      /* Free or charged. Like `featured`, it survives an edit that says
         nothing about it: a sheet uploaded without the column, or a form that
         predates it, must not silently start charging for a university we are
         partnered with. Only when nothing is known at all does it fall back
         to the old axis. */
      /* Every private university is free to apply (Vishal, 1 Oct): the
         "Package" ones on the free-to-apply tab were sheet mistakes. Only a
         public university can come with a package. */
      feeModel: !b.isPublic ? 'free'
        : (b.feeModel === 'free' || b.feeModel === 'package') ? b.feeModel
        : ((existing && existing.fee_model) ? existing.fee_model
           : (b.isPublic ? 'package' : 'free')),
      fit: Math.max(0, Math.min(100, Number(b.fit) || 0)),
      /* Blank stays blank. An empty box means "this programme follows the
         country's rule", and writing it as 0 would mean "takes anybody". */
      minCgpa: (b.minCgpa === '' || b.minCgpa == null) ? null
        : Math.max(0, Math.min(10, Number(b.minCgpa) || 0)),
      /* 1.0 to 4.0 or nothing. Not clamped to a valid grade the way the CGPA
         is, because on this scale a clamp INVENTS a requirement: a mistyped 25
         becoming 4.0 would state a bar the university never published. */
      germanGpa: (() => {
        if (b.germanGpa === '' || b.germanGpa == null) return null;
        const n = Number(b.germanGpa);
        return Number.isFinite(n) && n >= 1 && n <= 4 ? n : null;
      })(),
      totalInr: Math.max(0, Math.round(Number(b.totalInr) || 0)),
      url: /^https?:\/\//i.test(b.url || '') ? String(b.url).slice(0, FIELD_LIMITS.url) : '',
      /* What it asks for. Sent as one object by the form; a caller that
         leaves it out leaves the stored record alone (the store does that),
         so a screen that never heard of it cannot blank it. */
      /* Round 178: a key the form does not carry (the 3-year rule, the GRE
         sections, ECTS…) keeps the stored value — the editor lists a few of
         the fields, and a save used to blank the rest. A "maybe" the form's
         yes/no box cannot show is kept unless the box was changed. */
      reqs: b.reqs && typeof b.reqs === 'object'
        ? (() => {
            const was = existing ? REQS.parse(existing.reqs) : {};
            const out = Object.assign({}, was, b.reqs);
            Object.keys(was).forEach(k => { if (was[k] === 'maybe' && b.reqs[k] === null) out[k] = 'maybe'; });
            return out;
          })()
        : undefined,
      /* The office's tags: a list or a ';'-joined string, at most 60 of
         them, each at most 60 characters. Left out, the stored ones stay
         (the store does that) — a sheet without the column must not wipe
         what the last one wrote. */
      tags: b.tags === undefined ? undefined : TAGS.parseList(b.tags),
      /* Round 178: the fee is an agent portal's (indicative — counsellors
         only), and who awards the degree. Left out, the row keeps its own
         (the store does that), like the tags. */
      feeIndicative: b.feeIndicative === undefined ? undefined : !!b.feeIndicative,
      awardingBody: b.awardingBody === undefined ? undefined
        : String(b.awardingBody == null ? '' : b.awardingBody).trim().slice(0, 120),
      active: b.active !== false,
      /* Search only: a page and a search hit, but not a row in the finder.
         Like featured, not a property of the programme, so an edit that says
         nothing about it leaves it as it was. */
      searchOnly: b.searchOnly === undefined ? !!(existing && existing.search_only) : !!b.searchOnly,
      /* Featured is the office saying "lead with this one". It is not a
         property of the programme, so it survives an edit that says nothing
         about it rather than being reset to false by omission. */
      featured: b.featured === undefined ? !!(existing && existing.featured) : !!b.featured,
      featureSort: Math.max(0, Math.min(999, Math.round(Number(
        b.featureSort === undefined ? (existing ? existing.feature_sort : 0) : b.featureSort) || 0))),
      intakes: Array.isArray(b.intakes)
        ? b.intakes.filter(i => i && i.deadline).slice(0, 6).map(i => ({
            season: normSeason(i.season) || 'winter',
            deadline: /^\d{4}-\d{2}-\d{2}$/.test(i.deadline) ? i.deadline : '',
          })).filter(i => i.deadline)
        : [],
    };
    /* The band is what the budget filter on the home page uses. Deriving it from
       the fee when it is left blank means a counsellor cannot accidentally put a
       ₹30 lakh course in the "under ₹10L" bucket.

       The ceilings come from the Finder tab rather than from three numbers
       written here, because otherwise editing them changes a label and nothing
       else — the buckets would keep their old boundaries and the screen would
       be lying about what it does. */
    /* Round 30 Sep: the v8 import carried each row's OLD band beside its new
       fee, so a ₹54L MBA stayed "Under ₹10L". A fee bucket cannot disagree
       with the fee: it is worked out whenever there is one. Only the top band
       ("Top-ranked") is a choice somebody makes, and that one is kept. */
    if (!out.band || (Number(out.totalInr) > 0 && out.band !== topBand())) out.band = bandFor(out.totalInr);
    if (!out.fit) out.fit = 75;
    return out;
  }

  /* Patch 179 (memory): a tag filter over the catalogue, read 2,000 rows at
     a time. Tags are partly derived, so the database cannot filter on them;
     reading every matching row in one go (per: 'all') was the whole table —
     70,000 rows, 200 MB — when no destination was chosen. Only the page asked
     for (and up to `keepIds` ids) is kept; the rest is counted and let go. */
  /* Patch 316: that walk is done by the second reader now (taggedFind) —
     it was ten seconds on this thread at 70,000 rows, and four of them in a
     row was the outage of 26 Nov. taggedScan stays for the file store and a
     small catalogue, where it is quick. */
  const taggedFind = async (args, tagList, from, to, keepIds) => {
    let spec = null;
    try { spec = db.kind === 'sqlite' ? db.programmesPage(Object.assign({}, args, { sqlOnly: true })) : null; } catch (e) { spec = null; }
    if (!spec || !spec.where) return { value: taggedScan(args, tagList, from, to, keepIds) };
    const got = await heavyDo('tags', { type: 'tags', v: catVer(), where: spec.where, params: spec.params, order: spec.order,
      tags: tagList, from, to, keep: keepIds || 0 }, () => null);
    if (got.busy) return got;
    if (!got.value) return { value: taggedScan(args, tagList, from, to, keepIds) };
    /* Only the page asked for is read whole. */
    const rows = got.value.page.map(id => db.programme(id)).filter(Boolean);
    return { value: { rows, ids: got.value.ids, total: got.value.total } };
  };
  const taggedScan = (args, tagList, from, to, keepIds) => {
    let total = 0; const rows = []; const ids = [];
    for (let pg = 1; pg < 1000; pg++) {
      const chunk = db.programmesPage(Object.assign({}, args, { page: pg, per: 2000 }));
      for (const r of chunk.rows) {
        if (!TAGS.match(UNIS.fromRow(r), tagList, '')) continue;
        if (total >= from && total < to) rows.push(r);
        if (keepIds && ids.length < keepIds) ids.push(r.id);
        total++;
      }
      if (chunk.rows.length < 2000) break;
    }
    return { rows, ids, total };
  };

  /* Patch 320: the catalogue is for the people who work with it. The audit
     found the accountant's account — Finance and nothing else on the screen —
     could still read every programme from this address. Administrators and
     counsellors read it as before; anyone else on the staff (an accountant, a
     blog or marketing account) needs "Universities: view" or "edit". */
  const catalogueReader = handler => staffOnly(async (req, res, s, m) => {
    const perms = db.permsOf(s) || [];
    if (s.role !== 'admin' && s.role !== 'counsellor' && !perms.includes('catalogue') && !perms.includes('catalogue-view'))
      return json(res, 403, { error: 'The universities are not part of your access. An administrator can give you \u201cUniversities: view\u201d on the Organisation screen.' });
    return handler(req, res, s, m);
  });
  route('GET', '/api/staff/catalogue', catalogueReader(async (req, res) => {
    /* A page of programmes, filtered and searched by the database — the
       screen used to take every row and filter in the browser, which at the
       size the catalogue is heading is a download nobody finishes. */
    const qs = url.parse(req.url, true).query;
    const perCountry = db.countByCountry();
    const countries = db.countries(true).map(c => {
      let facts = {};
      try { facts = JSON.parse(c.facts || '{}') || {}; } catch (e) {}
      return {
        code: c.code, name: c.name, flag: c.flag || '', region: c.region || '',
        active: !!c.active, sort: c.sort, facts,
        programmes: perCountry[c.code] || 0,
      };
    });
    const bars = {};
    countries.forEach(c => { bars[c.code] = { pub: c.facts.minCgpaPublic, priv: c.facts.minCgpaPrivate }; });
    /* 10 Oct: chosen tags (?tags=a;b) narrow the page the way the home
       page's chips do — every tag on the row, stored or derived. The
       database does not know a derived tag, so the rows are read wide and
       narrowed here, then paged. Round 165: the WHOLE matching set, not the
       first 2,000 of it — on 2,400 rows the tail was never looked at and
       the count was short by 370. Deriving tags costs ~0.06 ms a row, so
       the full German catalogue is under a quarter of a second. */
    const tagList = TAGS.parseList(qs.tags);
    /* Round 175 (item 8): the level the way the import stores it — the
       screen sent "pathway" and the rows say "foundation" (normLevel), so
       Foundation / Pathway listed nothing. Either spelling works now. */
    const levelQ = String(qs.level || '').trim() ? (normLevel(qs.level) || String(qs.level).trim()) : '';
    let page;
    if (tagList.length) {
      const perN = Math.max(1, Math.min(2000, Number(qs.per) || 100)), pageN = Math.max(1, Number(qs.page) || 1);
      const found = await taggedFind({ q: qs.q, country: qs.country, level: levelQ, field: qs.field,
        type: qs.type, band: qs.band, cgpa: qs.cgpa, bars,
        status: qs.status == null ? '' : String(qs.status) }, tagList, (pageN - 1) * perN, pageN * perN, 0);
      if (found.busy) return heavyBusy(res);
      const got = found.value;
      page = { rows: got.rows, total: got.total, page: pageN, per: perN };
    } else {
      page = db.programmesPage({ q: qs.q, country: qs.country, level: levelQ, field: qs.field,
        type: qs.type, band: qs.band, cgpa: qs.cgpa, bars,
        status: qs.status == null ? '' : String(qs.status), page: qs.page, per: qs.per || 100 });
    }
    return json(res, 200, {
      programmes: page.rows.map(r => ({
        id: r.id, program: r.program, university: r.university, city: r.city || '',
        country: r.country, level: r.level || '', field: r.field || '', band: r.band || '',
        isPublic: !!r.is_public, fit: r.fit, minCgpa: r.min_cgpa,
        germanGpa: r.german_gpa == null ? null : Number(r.german_gpa),
        reqs: REQS.parse(r.reqs),
        shortName: shortNameOf(r.short_name),
        totalInr: r.total_inr, url: r.url || '',
        feeModel: r.fee_model || (r.is_public ? 'package' : 'free'),
        active: !!r.active, searchOnly: !!r.search_only,
        updatedAt: r.updated_at, updatedBy: r.updated_by || '',
        featured: !!r.featured, featureSort: r.feature_sort || 0,
        intakes: (() => { try { return JSON.parse(r.intakes); } catch (e) { return []; } })(),
        /* 10 Oct: stored tags as written; `tagsOf` is what the search sees
           (derived when none are stored), the first few for the screen. */
        tags: String(r.tags || '').split(';').map(t => t.trim()).filter(Boolean),
        tagsShown: TAGS.tagsOf(UNIS.fromRow(r)).slice(0, 6),
        /* Round 178: the office sees an agent-portal fee, flagged as such. */
        feeIndicative: !!r.fee_indicative, awardingBody: r.awarding_body || '',
        /* CNS-04: the one name this university goes by in a list, whichever
           of its names the row was filed under ("HS Bremen" → "Bremen
           University of Applied Sciences"). */
        universityAs: uniCanonical(r.university),
      })),
      total: page.total, page: page.page, per: page.per,
      stats: db.catalogueStats(),
      fields: db.fieldCounts(),
      countries,
      /* Round 175 (item 8): the Catalogue screen's "Recent changes" are
         changes to the CATALOGUE — programmes, destinations, university
         pages, sheet and tag imports — not every event in the building
         (Organisation keeps the whole trail). */
      audit: db.auditTrail(400).filter(a => /programme|catalogue|destination|university page|tags imported/i.test(String(a.what || ''))).slice(0, 25)
        .map(a => ({ who: a.who, what: a.what, detail: a.detail, at: a.created_at })),
    });
  }));

  /* The ids the same filters match — what "select all" in the office covers.
     Capped at what one bulk change takes (2,000), and says how many there
     were in all. */
  route('GET', '/api/staff/catalogue/ids', catalogueReader(async (req, res) => {
    const qs = url.parse(req.url, true).query;
    const bars = {};
    db.countries(true).forEach(c => {
      let facts = {};
      try { facts = JSON.parse(c.facts || '{}') || {}; } catch (e) {}
      bars[c.code] = { pub: facts.minCgpaPublic, priv: facts.minCgpaPrivate };
    });
    /* Round 165: with a tags filter the whole matching set is read and
       narrowed, as the list is, then capped — so "select all" on a tag
       covers the rows the screen counts, not the first 2,000 before the
       tag was looked at. */
    const tagList = TAGS.parseList(qs.tags);
    const args = { q: qs.q, country: qs.country, level: qs.level, field: qs.field,
      type: qs.type, band: qs.band, cgpa: qs.cgpa, bars,
      status: qs.status == null ? '' : String(qs.status) };
    if (tagList.length) {
      const found = await taggedFind(args, tagList, 0, 0, 2000);
      if (found.busy) return heavyBusy(res);
      return json(res, 200, { ids: found.value.ids, total: found.value.total });
    }
    const page = db.programmesPage(Object.assign(args, { page: 1, per: 2000 }));
    return json(res, 200, { ids: page.rows.slice(0, 2000).map(r => r.id), total: page.total });
  }));

  /* ------------------------------------------------- search by name */
  /*
   * "We should have a search universities and programme option on the home
   *  page along with the current design."
   *
   * The finder filters by country, level, field and budget; this is the other
   * way people look — they type a name. Universities and programmes whose
   * name, short name or city contains what was typed, each pointing at the
   * university's page. Names are public here as they are on the pages.
   */
  route('GET', '/api/universities/search', async (req, res) => {
    { const qq = String(url.parse(req.url, true).query.q || '').trim().toLowerCase();
      if (qq.length >= 2 && guardSearch(req, res, 'q|' + qq, 'q|' + qq.slice(0, 3))) return true; }
    const q = String(url.parse(req.url, true).query.q || '').trim().toLowerCase()
      .normalize('NFKD').replace(/[̀-ͯ]/g, '');
    if (q.length < 2) return json(res, 200, { universities: [], programmes: [] });
    const norm = v => String(v || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
    const words = q.split(/\s+/).filter(Boolean);
    const hits = hay => words.every(w => hay.includes(w));
    const cm = countryMap();
    /* The full-text index answers with rows; grouped here into universities
       and programmes. A programme whose NAME matches comes before one whose
       field does: "data" should find "Data Science" before a diploma filed
       under it. */
    const rows = (typeof db.searchRows === 'function' ? db.searchRows(q, 400).map(UNIS.fromRow)
      : cat().filter(p => hits(norm(p.university + ' ' + p.shortName + ' ' + p.city + ' ' + p.program + ' ' + p.field))));
    const unis = UNIS.group(rows);
    const universities = unis
      .filter(u => hits(norm(u.name + ' ' + u.shortName + ' ' + u.city + ' ' + ((cm[u.country] || {}).name || ''))))
      .slice(0, 8)
      .map(u => ({ name: u.name, shortName: shortNameOf(u.shortName), slug: u.slug, city: u.city,
        country: u.country, countryName: (cm[u.country] || {}).name || u.country,
        /* Round 175: no programme count. "Aalen University, 9 programmes"
           plus the country and the hidden name's length picked 127 of the
           168 locked universities out; numbers are not required here. */
        url: '/university/' + u.slug }));
    const programmes = [];
    for (const u of unis) {
      /* Patch 170: a German public university's programme names are part of
         the packages — its university page withholds them, so this answer
         (public, cached, anyone's) does too. The university itself is still
         found above. */
      if (u.isPublic && String(u.country || '').toUpperCase() === 'DE') continue;
      for (const p of u.programmes) {
        const inName = hits(norm(p.program));
        if (inName || hits(norm(p.program + ' ' + p.field))) {
          programmes.push({ program: p.program, university: u.name, slug: u.slug,
            country: u.country, countryName: (cm[u.country] || {}).name || u.country,
            url: '/university/' + u.slug + '#' + UNIS.slugOf(p.program), _rank: inName ? 0 : 1 });
        }
      }
    }
    programmes.sort((a, b) => a._rank - b._rank);
    programmes.length = Math.min(programmes.length, 10);
    programmes.forEach(p => { delete p._rank; });
    logSearch(req, { kind: 'quick', q, results: universities.length + programmes.length });
    return json(res, 200, { universities, programmes }, { 'Cache-Control': 'public, max-age=60' });
  }, { open: true });

  /* ------------------------------------------------ filter, per country */
  /*
   * "If the user is on an individual country page he can search and select
   *  the universities he wants — we can have the home page criteria, filter,
   *  on the country screen as well."
   *
   * The finder's criteria — level, field, CGPA, German grade, intake, budget
   * — over ONE country's universities, search-only ones included, fifty at
   * most. A university is in if one of its programmes clears every filter,
   * and the reply says how many of its programmes did. The page asks this on
   * every change rather than carrying the country's whole catalogue, which
   * for the Germany that is coming would be the very list this exists to
   * avoid.
   */
  route('GET', '/api/universities/filter', async (req, res) => {
    /* 3 Nov (go-live): the same door as /api/find/match — a per-address
       flood limit (240 a minute, shared with the finder), and the guard:
       no scripts, a page token, 30 different searches a day for a guest,
       150 for a student, staff unlimited. A country page's filter is a
       search like any other; it was the one open route with no door. */
    if (floodedBy(clientIp(req), 'find-locked', FIND_BUDGET, FIND_WINDOW_MS)) return slowDown(res);
    const q = url.parse(req.url, true).query;
    const code = String(q.country || '').toUpperCase().slice(0, 2);
    const cm = countryMap();
    const c = cm[code];
    if (!c) return json(res, 404, { error: 'No such destination.' });
    const level = String(q.level || '').toLowerCase().trim();
    const field = String(q.field || '').trim();
    /* What they looked FOR — destination, level, subject, words; a CGPA or
       an intake is the same search (patch 208's rule for the finder). */
    if (guardSearch(req, res, 'f|' + [code, level, field, String(q.q || '').toLowerCase().trim()].join('|'), [code, field, level].join('|'))) return true;
    /* Round 175 (item 2): a CGPA is a number on the ten-point scale, nothing
       else. 'abc', 11, -3 or 0 are not a looser bar — they are no answer, and
       the page answers as if nothing had been chosen. The same for a German
       grade (1.0 best … 4.0 pass). */
    const inRange = (v, lo, hi) => { const n = Number(v); return String(v || '').trim() !== '' && Number.isFinite(n) && n > lo && n <= hi ? n : 0; };
    const cgpa = inRange(q.cgpa, 0, 10);
    const gg = inRange(q.ggpa, 0, 4);
    const season = /^(summer|winter)$/.test(String(q.intake || '')) ? String(q.intake) : '';
    const budget = Number(q.budget) || 0;       // total tuition, rupees; 0 = any
    const free = String(q.apply || '') === 'free';
    const words = String(q.q || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/\s+/).filter(Boolean).slice(0, 6);
    const hidden = slug => { try { return !!UNIS.cleanExtras(db.content('university:' + slug)).hidden; } catch (e) { return false; } };

    /* The bar a row that states none is held to: the destination's own, else
       the finder's default (Organisation → Finder: cgpaFull / cgpaPartial) —
       the home page's rule (index.html: minCgpaPublic ?? S.cgpaFull). With
       Germany's bar blank on the live site every CGPA choice returned the
       whole country, because a blank bar was read as a bar of zero. */
    let fin = {};
    try { fin = (content && content.get('finder')) || {}; } catch (e) { fin = {}; }
    const barOr = (own, dflt) => { const n = Number(own); return Number.isFinite(n) && n > 0 ? n : (Number(dflt) || 0); };
    const bars = { pub: barOr(c.minCgpaPublic, fin.cgpaFull), priv: barOr(c.minCgpaPrivate, fin.cgpaPartial) };
    /* A row that states a GERMAN grade and no CGPA is judged the way the
       /find-university finder judges it (find.js germanFrom, PASS_KIND): the
       student's grade at the kindest pass mark Indian universities use; worse
       than the row's grade even then, the row is out. */
    const PASS_KIND = 4;
    /* Round 178 (owner): a German grade typed in wins over the converted CGPA. */
    const cgpaAsGerman = cgpa ? (gg ? gg : cgpa < PASS_KIND ? 99 : Math.floor((1 + 3 * (10 - cgpa) / (10 - PASS_KIND)) * 10) / 10) : 0;

    /* The database picks the universities (store.filterUniversities); the
       office's off-search pages are dropped after. */
    const found = typeof db.filterUniversities === 'function'
      ? db.filterUniversities({ country: code, level, field, cgpa, cgpaAsGerman, ggpa: gg, season, budget, free, q: words,
          bars, limit: 60 })
      : Object.assign([], { total: 0 });
    const out = [];
    for (const u of found) {
      if (!u || !u.name || hidden(u.slug)) continue;
      /* 3 Nov: `u` is one aggregate row per university (store.js) — the
         database no longer hands over a university's every programme to
         say its name, city, kind and fee range. */
      /* Round 176: no programme counts on the row — `partial` says some of
         its programmes fall outside the filter, not how many. */
      /* Round 178: `typeLabel` '' when the status is not known (an
         agent-portal import); `feeOnRequest` when every fee is indicative. */
      out.push({ slug: u.slug, name: shortNameOf(u.shortName) || u.name, city: u.city, isPublic: !!u.isPublic,
        /* Patch 303: the row does not carry its country; the search does. */
        typeLabel: UNIS.typeLabel({ typeKnown: u.typeKnown, isPublic: u.isPublic, country: u.country || code }), feeOnRequest: !!u.feeOnRequest, feeModel: u.feeModel, feeMin: u.feeMin, feeMax: u.feeMax, listed: !!u.listed,
        featured: !!u.featured, partial: Number(u.matching) < Number(u.n),
        url: '/university/' + u.slug });
    }
    /* Round 176: no `total` — "numbers not required"; `more` says the list
       was cut at fifty, never by how much. */
    const total = found.total || out.length;
    const body = { country: code, more: total > 50 || out.length > 50, universities: out.slice(0, 50) };
    /* The office keeps its numbers (the rules suite reads them). */
    const who = me(req);
    if (who && STAFF_ROLES.includes(who.role)) body.total = total;
    return json(res, 200, body, { 'Cache-Control': who ? 'private, no-store' : 'public, max-age=60' });
  }, { open: true });

  /* ---------------------------------------------------- university pages */
  /*
   * What the office writes ABOUT a university, for its page at
   * /university/<slug>. The programmes come from the catalogue; this is the
   * paragraph, the picture and the search title that a table of fees does not
   * carry. Kept in the content table under university:<slug>, so it survives
   * every edit to the rows beneath it.
   */
  route('GET', '/api/staff/universities', staffOnly(async (req, res) => {
    /* A page of them, with a search — two hundred thousand do not fit a
       list, or a response. */
    const qs = url.parse(req.url, true).query;
    const page = db.universitiesPage({ q: qs.q, page: qs.page, per: qs.per || 100 });
    return json(res, 200, {
      universities: page.universities.map(u => {
        const x = UNIS.cleanExtras(db.content('university:' + u.slug));
        const meta = db.contentMeta('university:' + u.slug);
        return {
          slug: u.slug, name: u.name, shortName: shortNameOf(u.shortName), city: u.city || '', country: u.country,
          isPublic: !!u.isPublic, feeModel: u.feeModel || (u.isPublic ? 'package' : 'free'),
          programmes: u.n, listed: !!u.listed,
          url: '/university/' + u.slug,
          daadUrl: DAAD.daadUrl(u.slug, x.daad),
          written: !!(x.about || x.cover || x.metaTitle || x.metaDesc), hidden: x.hidden,
          updatedAt: meta ? meta.updated_at : '', updatedBy: meta ? meta.who : '',
        };
      }),
      total: page.total, page: page.page, per: page.per,
    });
  }));

  route('GET', /^\/api\/staff\/university\/([a-z0-9-]{1,90})$/, staffOnly(async (req, res, s, m) => {
    const u = uniOf(m[1]);
    if (!u) return json(res, 404, { error: 'No university at that address' });
    return json(res, 200, { university: { slug: u.slug, name: u.name, city: u.city,
      country: u.country, programmes: u.programmes.length },
      extras: UNIS.cleanExtras(db.content('university:' + u.slug)),
      /* The link the page will print — typed, or shipped for German universities. */
      daadUrl: DAAD.daadUrl(u.slug, UNIS.cleanExtras(db.content('university:' + u.slug)).daad),
      /* Round 169 (WEB-05): the site the page works out from the course links,
         shown beside the Official website box so the office sees what an
         empty box means. */
      derivedWebsite: u.url || '' });
  }));

  route('PUT', /^\/api\/staff\/university\/([a-z0-9-]{1,90})$/, needs('catalogue', async (req, res, s, m) => {
    const u = uniOf(m[1]);
    if (!u) return json(res, 404, { error: 'No university at that address' });
    if (!catAllows(s, u.country)) return json(res, 403, scopeRefusal(s, u.country));
    const rawX = await readJson(req);
    const x = UNIS.cleanExtras(rawX);
    if (rawX && String(rawX.website || '').trim() && !x.website) {
      return json(res, 422, { error: 'The official website has to be a web address starting https:// — for example https://www.rwth-aachen.de' });
    }
    if (x.cover && !PROSE.safeImg(x.cover)) {
      return json(res, 422, { error: 'The cover has to be a picture address — upload one, or paste a link ending in .jpg or .png.' });
    }
    const badDaad = DAAD.refuse(x.daad);
    if (badDaad) return json(res, 422, { error: badDaad });
    db.setContent('university:' + u.slug, x, s.name);
    db.log(s.name, x.hidden ? 'took a university page off search' : 'wrote a university page', u.name);
    return json(res, 200, { extras: x, html: PROSE.render(x.about) });
  }));

  /* REFUSED, not clamped. cleanProgramme() clamps a CGPA of 99 to 10 and a
     fit of 500 to 100, which is the right thing to do to a value that is
     already in the database and the wrong thing to do to one being typed: the
     office pressed Save, saw "Saved", and the row held a number they never
     entered. The sheet upload has its own per-column bounds; this is the form. */
  function programmeProblems(b) {
    const out = [];
    const num = (k, label, lo, hi, note) => {
      if (b[k] === '' || b[k] == null) return;
      const n = Number(String(b[k]).replace(',', '.'));
      if (!Number.isFinite(n)) out.push({ field: k, why: label + ' has to be a number.' });
      else if (n < lo || n > hi) out.push({ field: k, why: label + ' has to be between ' + lo
        + ' and ' + hi + '. You entered ' + b[k] + '.' + (note ? ' ' + note : '') });
    };
    num('minCgpa', 'Minimum CGPA', 0, 10, 'It is on the 10-point scale.');
    num('fit', 'Fit score', 0, 100, 'It is a percentage.');
    num('germanGpa', 'German grade', 1, 4, '1.0 is the best grade and 4.0 the pass.');
    num('totalInr', 'Total tuition', 0, 100000000, 'Whole course, in rupees.');
    num('featureSort', 'Feature order', 0, 999);
    /* The requirements, refused rather than clamped, in the same voice. */
    if (b.reqs && typeof b.reqs === 'object') {
      REQS.problems(b.reqs).forEach(x => out.push({ field: 'reqs.' + x.field, why: x.why }));
    }
    /* Length, said rather than trimmed. cleanProgramme() cuts a name at the
       column's limit, so a 300-character university name was saved as its
       first 140 characters under "Saved" — and the longest real names (a
       German Hochschule with its English name beside it) are under 100. A
       single "word" longer than 40 characters is not a name in any language
       the site serves; it is a key held down. */
    const text = (k, label, max) => {
      const v = String(b[k] == null ? '' : b[k]).trim();
      if (!v) return;
      if (v.length > max) out.push({ field: k, why: label + ' is ' + v.length + ' characters; the most the site shows is ' + max + '.' });
      else if (/\S{41,}/.test(v)) out.push({ field: k, why: label + ' has a run of ' + /\S{41,}/.exec(v)[0].length + ' characters without a space — that is not a name.' });
    };
    text('program', 'The programme name', FIELD_LIMITS.program);
    text('university', 'The university name', FIELD_LIMITS.university);
    text('city', 'The city', FIELD_LIMITS.city);
    text('shortName', 'The short name', FIELD_LIMITS.shortName);
    text('field', 'The field', FIELD_LIMITS.field);
    /* Round 30 Sep (issue 21): a level of "banana" was accepted. */
    if (String(b.level || '').trim() && !normLevel(b.level)) {
      out.push({ field: 'level', why: '"' + String(b.level).slice(0, 30) + '" is not a level — Master\u2019s, Bachelor\u2019s, MBA, PhD, Diploma or Foundation.' });
    }
    return out;
  }

  route('PUT', '/api/staff/programme', needs('catalogue', async (req, res, s) => {
    const b = await readJson(req);
    const wrong = programmeProblems(b);
    if (wrong.length) {
      return json(res, 422, { error: wrong.map(w => w.why).join(' '),
        fields: wrong.map(w => ({ field: w.field, why: w.why })) });
    }
    const existing = b.id ? db.programme(b.id) : null;
    const p = cleanProgramme(b, existing);
    if (existing && !catAllows(s, existing.country)) return json(res, 403, scopeRefusal(s, existing.country));
    if (!catAllows(s, p.country)) return json(res, 403, scopeRefusal(s, p.country));

    if (!p.program) return json(res, 422, { error: 'The programme needs a name' });
    if (!p.university) return json(res, 422, { error: 'The programme needs a university' });
    if (!db.country(p.country)) {
      return json(res, 422, {
        error: 'There is no destination with the code "' + p.country + '". '
             + 'Add it on the Destinations tab first.',
      });
    }
    db.saveProgramme(p, s.name);
    db.log(s.name, existing ? 'programme updated' : 'programme added',
      p.university + ' — ' + p.program);
    return json(res, 200, { programme: p });
  }));

  route('DELETE', /^\/api\/staff\/programme\/(.+)$/, needs('catalogue', async (req, res, s, m) => {
    const id = decodeURIComponent(m[1]);
    const p = db.programme(id);
    if (!p) return json(res, 404, { error: 'No such programme' });
    if (!catAllows(s, p.country)) return json(res, 403, scopeRefusal(s, p.country));
    /* Deactivate rather than delete when a student has it shortlisted: removing
       the row would blank out their shortlist card and their application. */
    const inUse = db.allStudents().some(st => db.getShortlist(st.id).some(r => r.prog_id === id));
    if (inUse) {
      db.saveProgramme(Object.assign({}, {
        id: p.id, program: p.program, university: p.university, city: p.city,
        country: p.country, level: p.level, field: p.field, band: p.band,
        isPublic: !!p.is_public, fit: p.fit, minCgpa: p.min_cgpa,
        germanGpa: p.german_gpa == null ? null : Number(p.german_gpa),
        reqs: REQS.parse(p.reqs),
        shortName: shortNameOf(p.short_name),
        totalInr: p.total_inr, url: p.url,
        feeModel: p.fee_model || (p.is_public ? 'package' : 'free'),
        intakes: (() => { try { return JSON.parse(p.intakes); } catch (e) { return []; } })(),
        active: false,
      }), s.name);
      db.log(s.name, 'programme hidden', p.university + ' — a student has it shortlisted, so it was hidden rather than deleted');
      return json(res, 200, { hidden: true });
    }
    db.deleteProgramme(id);
    db.log(s.name, 'programme deleted', p.university + ' — ' + p.program);
    return json(res, 200, { deleted: true });
  }));

  /* The list an admin can pick from: every ISO country, with its flag. */
  route('GET', '/api/staff/iso-countries', needs('catalogue', async (req, res) =>
    json(res, 200, { countries: ISO_COUNTRIES.all() })));

  route('PUT', '/api/staff/country', needs('catalogue', async (req, res, s) => {
    const b = await readJson(req);
    const code = String(b.code || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
    let name = String(b.name || '').trim().slice(0, 60);
    if (code.length !== 2) return json(res, 422, { error: 'A destination needs a two-letter code, like AU' });
    if (!catAllows(s, code)) return json(res, 403, scopeRefusal(s, code));
    /* A REAL country, and only one row of it.
     *
     * "In admin we can add any country with any code" — a code that is not a
     * country's went in, and a code that was already a destination's, with a
     * different name beside it, renamed the destination that was there. The
     * code has to be on the ISO list; the name has to be that country's, and
     * is filled in from the code when left blank; and the Add form cannot
     * land on a code that is already a destination. */
    const iso = ISO_COUNTRIES.byCode(code);
    if (!iso) {
      const guess = ISO_COUNTRIES.byName(name);
      return json(res, 422, { error: code + ' is not a country code.'
        + (guess ? ' ' + guess.name + ' is ' + guess.code + '.' : ' Codes are the two ISO letters — DE, GB, AU.') });
    }
    const existed = db.country(code);
    /* A row already there keeps the name it has when the form sends it back
       unchanged — the Hide switch and the requirements editor round-trip the
       name, and they must not be refused over a row added before this rule. */
    const unchanged = existed && name && name === String(existed.name || '');
    if (!name) name = iso.name;
    else if (!unchanged && !iso.names.some(n => n.toLowerCase() === name.toLowerCase())) {
      const other = ISO_COUNTRIES.byName(name);
      return json(res, 422, { error: code + ' is ' + iso.name + ', not "' + name + '".'
        + (other ? ' ' + other.name + ' is ' + other.code + '.' : '') });
    }
    if (!unchanged) name = iso.name;
    if (existed && b.create) {
      return json(res, 409, { error: iso.name + ' (' + code + ') is already a destination'
        + (existed.active ? '' : ', hidden at the moment') + ' — edit that row instead of adding it again.' });
    }
    const draft = { code, name, flag: String(b.flag || '').slice(0, 8) || ISO_COUNTRIES.flagOf(code),
      region: String(b.region || '').slice(0, 80), active: b.active !== false, sort: b.sort };
    /* Only when the caller sent them. saveCountry keeps whatever is stored
       otherwise, so the Destinations form cannot wipe the requirements and the
       requirements editor cannot wipe the flag. */
    if (b.facts !== undefined) {
      const wrong = factsProblems(b.facts);
      if (wrong.length) {
        return json(res, 422, { error: wrong.map(w => w.why).join(' '),
          fields: wrong.map(w => ({ field: w.field, why: w.why })) });
      }
      draft.facts = cleanFacts(b.facts);
    }
    db.saveCountry(draft);
    db.log(s.name, existed ? 'destination updated' : 'destination added',
      name + ' (' + code + ')' + (b.facts !== undefined ? ' — entry requirements' : ''));
    let facts = {};
    try { facts = JSON.parse((db.country(code) || {}).facts || '{}') || {}; } catch (e) {}
    return json(res, 200, { country: Object.assign({}, db.country(code), { facts }) });
  }));

  route('DELETE', /^\/api\/staff\/country\/([A-Za-z]{2})$/, needs('catalogue', async (req, res, s, m) => {
    const code = m[1].toUpperCase();
    if (!catAllows(s, code)) return json(res, 403, scopeRefusal(s, code));
    const n = db.countByCountry()[code] || 0;
    if (n) return json(res, 409, {
      error: n + ' programme' + (n === 1 ? '' : 's') + ' still use that destination. '
           + 'Move or remove them first.',
    });
    db.deleteCountry(code);
    db.log(s.name, 'destination deleted', code);
    return json(res, 200, { deleted: true });
  }));

  /*
   * Many at once.
   *
   * A partner list goes out of date in blocks, not one row at a time, and
   * clicking Edit → Remove → confirm two hundred times is how a catalogue stops
   * being maintained. The rules are the same as the single delete, deliberately:
   * a programme a student has shortlisted or applied to is hidden, never
   * removed, because deleting it blanks out their shortlist card mid-application.
   * The reply says which ones that happened to, by name, so nobody is left
   * wondering why the count came back smaller than the tick boxes.
   */
  route('POST', '/api/staff/programmes/bulk', needs('catalogue', async (req, res, s) => {
    const b = await readJson(req);
    const ids = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 2000) : [];
    const action = String(b.action || '');
    if (!ids.length) return json(res, 422, { error: 'Nothing was selected.' });
    /* show   on the site: finder, lists, page, search
       search search only: page and search, no finder, no lists
       hide   off the site altogether */
    if (!['delete', 'hide', 'show', 'search'].includes(action)) {
      return json(res, 422, { error: 'That is not something this can do.' });
    }

    const inUse = action === 'delete' ? db.programmesInUse() : null;
    const out = { deleted: 0, hidden: 0, shown: 0, searchOnly: 0, missing: 0, keptNames: [] };

    out.outOfScope = 0;
    ids.forEach(id => {
      const p = db.programme(id);
      if (!p) { out.missing++; return; }
      if (!catAllows(s, p.country)) { out.outOfScope++; return; }

      const asDraft = extra => Object.assign({
        id: p.id, program: p.program, university: p.university, city: p.city,
        country: p.country, level: p.level, field: p.field, band: p.band,
        isPublic: !!p.is_public, fit: p.fit, minCgpa: p.min_cgpa,
        germanGpa: p.german_gpa == null ? null : Number(p.german_gpa),
        reqs: REQS.parse(p.reqs),
        shortName: shortNameOf(p.short_name),
        totalInr: p.total_inr, url: p.url,
        feeModel: p.fee_model || (p.is_public ? 'package' : 'free'),
        featured: !!p.featured, featureSort: p.feature_sort || 0,
        intakes: (() => { try { return JSON.parse(p.intakes) || []; } catch (e) { return []; } })(),
        active: !!p.active, searchOnly: !!p.search_only,
      }, extra);

      if (action === 'delete') {
        if (inUse.has(String(id))) {
          db.saveProgramme(asDraft({ active: false }), s.name);
          out.hidden++;
          if (out.keptNames.length < 12) out.keptNames.push(p.university + ' — ' + p.program);
          return;
        }
        db.deleteProgramme(id);
        out.deleted++;
        return;
      }
      db.saveProgramme(asDraft({ active: action !== 'hide', searchOnly: action === 'search' }), s.name);
      action === 'show' ? out.shown++ : action === 'search' ? out.searchOnly++ : out.hidden++;
    });

    db.log(s.name, 'catalogue — ' + ids.length + ' selected',
      [out.deleted && out.deleted + ' removed', out.hidden && out.hidden + ' hidden',
        out.shown && out.shown + ' put back on the site',
        out.searchOnly && out.searchOnly + ' made search only',
        out.missing && out.missing + ' already gone'].filter(Boolean).join(', '));

    return json(res, 200, out);
  }));

  /*
   * What a destination is allowed to say about itself.
   *
   * These are read by a student deciding whether they qualify and how much
   * money they need to show a visa officer, so they are bounded and typed here
   * rather than trusted from a form. A CGPA of 47 or a funds figure with an
   * extra zero is not a typo anyone catches on the way past.
   */
  /* REFUSED before cleanFacts() gets to tidy it. cleanFacts() drops the
     sign and clamps, which is the right thing to do to what is already
     stored and the wrong thing to do to what was just typed: "-5" came back
     as 5 and 99 came back as 10, both under a green "Saved". A minus sign in
     a CGPA or a sum of money is a typo, and a typo is answered, not fixed. */
  function factsProblems(f) {
    const o = f && typeof f === 'object' ? f : {};
    const out = [];
    const num = (k, label, lo, hi, note) => {
      const raw = String(o[k] == null ? '' : o[k]).trim();
      if (!raw) return;
      const n = Number(raw.replace(/[,\s₹]/g, ''));
      if (!Number.isFinite(n)) out.push({ field: k, why: label + ' has to be a number — "' + raw.slice(0, 20) + '" is not one.' });
      else if (n < lo || n > hi) out.push({ field: k, why: label + ' has to be between ' + lo.toLocaleString('en-IN')
        + ' and ' + hi.toLocaleString('en-IN') + '. You entered ' + raw.slice(0, 20) + '.' + (note ? ' ' + note : '') });
    };
    num('minCgpaPublic', 'Minimum CGPA — public', 0, 10, 'It is on the 10-point scale.');
    num('minCgpaPrivate', 'Minimum CGPA — private', 0, 10, 'It is on the 10-point scale.');
    num('fundsInr', 'Funds to show', 0, 99999999, 'In rupees; the ceiling is ₹9.99 crore.');
    num('livingInr', 'Living costs', 0, 99999999, 'In rupees, for the year.');
    return out;
  }

  const cleanFacts = f => {
    const o = f && typeof f === 'object' ? f : {};
    const str = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
    const money = v => Math.max(0, Math.min(99999999,
      Math.round(Number(String(v == null ? '' : v).replace(/[^0-9.]/g, '')) || 0)));
    const cgpa = v => {
      const n = Number(String(v == null ? '' : v).replace(/[^0-9.]/g, ''));
      return Number.isFinite(n) && n > 0 ? Math.min(10, Math.round(n * 10) / 10) : 0;
    };
    const lines = v => (Array.isArray(v) ? v : String(v || '').split(/\n|\s*\|\s*/))
      .map(x => str(x, 160)).filter(Boolean).slice(0, 20);
    return {
      minCgpaPublic: cgpa(o.minCgpaPublic),
      minCgpaPrivate: cgpa(o.minCgpaPrivate),
      degreeRule: str(o.degreeRule, 400),
      backlogRule: str(o.backlogRule, 400),
      extraNote: str(o.extraNote, 400),
      tests: lines(o.tests),
      fundsLabel: str(o.fundsLabel, 60),
      fundsInr: money(o.fundsInr),
      fundsNote: str(o.fundsNote, 200),
      livingInr: money(o.livingInr),
      workRights: str(o.workRights, 300),
      deadlineNote: str(o.deadlineNote, 300),
      documents: lines(o.documents),
      hasPublicTrack: !!o.hasPublicTrack,
      tuitionFree: !!o.tuitionFree,
    };
  };

  /* ------------------------------------------------ the catalogue as a sheet */
  /*
   * Download it, edit it in Excel, upload it back.
   *
   * The screen's own editor is better for one change. This is for the other
   * case: fifty universities from a partner's list, or a fee revision across a
   * whole country, where clicking through a form fifty times is the wrong tool.
   *
   * An import NEVER writes on the first request. It comes back as a plan —
   * these are new, these change, these are unchanged, these are wrong — and
   * only applies when it is sent back with confirm. A bulk edit that silently
   * empties the catalogue because a column was renamed is not recoverable from
   * a screen that just says "done".
   */
  const SHEET_COLUMNS = [
    ['id', 'id'], ['programme', 'program'], ['university', 'university'],
    /* The name a counsellor says out loud. Beside the full name, because
       filling it in is reading the row you are already on. */
    ['short name', 'shortName'], ['city', 'city'],
    ['country code', 'country'], ['level', 'level'], ['field', 'field'],
    ['public university', 'isPublic'],
    /* Free or Package: what applying through us costs the student.
       Free    we are partnered with them, or it is a German public place —
               nothing to pay us for the application.
       Package we are not partnered, so the application is charged for.
       This is the column the screens filter on. Public-versus-private stays
       beside it because it is true and the CGPA rules read it, but it is a
       German fact — six of our seven destinations have no public row at all,
       so it could never be what a student was asked to choose between. */
    ['application', 'feeModel'],
    ['total tuition inr', 'totalInr'],
    ['budget band', 'band'], ['course url', 'url'],
    /* The two the filters read and the sheet never carried. Without them a
       bulk upload cannot describe what the finder actually filters on, which
       is the whole point of a bulk upload. */
    ['minimum cgpa', 'minCgpa'],
    /* The German grade this programme asks for, 1.0 best to 4.0 pass.
     *
     * Its own column, never `minimum cgpa`. The two scales run in OPPOSITE
     * directions — 2.5 German is a good grade, 2.5 on ten is a failing one —
     * so a German figure typed into the CGPA column reads as "asks for 2.5 out
     * of 10" and lets every applicant through, on every row, while looking
     * exactly like the sheet was filled in correctly. */
    ['german gpa', 'germanGpa'],
    /* READ-ONLY, and the reason the column beside it looks empty.
       `minimum cgpa` is an OVERRIDE: blank means "this programme follows its
       destination's rule", which is the right answer for almost every row and
       is why a fresh download has 171 blanks in it. That told nobody anything.
       This column says what the bar actually IS — the programme's own if it
       has one, the destination's if it does not — so the sheet can be read as
       well as typed into.
       It is deliberately not importable. Filling `minimum cgpa` with these
       numbers on download and taking them back would silently convert every
       "follows the rule" into a frozen per-programme number, and changing
       Germany from 7.5 to 7.0 afterwards would then move nothing at all. */
    ['cgpa in force', '_readonly_cgpa'],
    ['fit score', 'fit'],
    ['intake 1 season', 'i1s'], ['intake 1 deadline', 'i1d'],
    ['intake 2 season', 'i2s'], ['intake 2 deadline', 'i2d'],
    ['on the site', 'active'],
    ['showcase', 'featured'], ['showcase position', 'featureSort'],
    /* What the programme asks for — nine columns, one owner. server/reqs.js
       names them, reads them back, and refuses what it cannot read. */
    ...REQS.SHEET_HEADERS.map(h => [h, 'reqs.' + h]),
    /* Round 178: yes when the fee came from an agent portal (Crizac,
       ApplyBoard, UCOL) — shown to counsellors, flagged, and never to a
       visitor or a student. And who awards the degree (blank = the
       university itself). A sheet without either column leaves them be. */
    ['fee indicative', 'feeIndicative'], ['awarding body', 'awardingBody'],
    /* 10 Oct: the office's tags, ';'-separated, from the dictionary. Blank
       on a row keeps what is stored; a sheet without the column at all
       changes nothing (see tagsOf in the importer). */
    ['tags', 'tags'],
  ];

  const sheetRows = (country, given) => (given || (country && typeof db.rowsAll === 'function' ? db.rowsAll(country) : db.programmes(true))).map(r => {
    let ins = [];
    try { ins = JSON.parse(r.intakes) || []; } catch (e) {}
    return [
      /* In the same position as its header — a row whose cells are one column
         out of step is a row that silently rewrites the wrong fields. */
      r.id, r.program, r.university, shortNameOf(r.short_name), r.city || '', r.country,
      r.level || '', r.field || '',
      r.is_public ? 'yes' : 'no',
      r.fee_model === 'free' ? 'Free' : 'Package',
      Number(r.total_inr || 0), r.band || '', r.url || '',
      /* Empty rather than 0 when it has not been stated — the sheet has to be
         able to say "follows the country rule", and a downloaded 0 typed back
         in would mean the opposite. */
      r.min_cgpa == null ? '' : Number(r.min_cgpa),
      /* The German grade, in the same position as its header. Empty rather
         than 0: 0 is BETTER than the best grade that exists on this scale, so
         a downloaded 0 typed back in would mean "nobody qualifies". */
      r.german_gpa == null ? '' : Number(r.german_gpa),
      (() => {
        if (r.min_cgpa != null) return Number(r.min_cgpa);
        const f = countryMap()[String(r.country || '').toUpperCase()] || {};
        const own = r.is_public ? f.minCgpaPublic : f.minCgpaPrivate;
        return own == null || own === '' ? '' : Number(own);
      })(),
      Number(r.fit || 0),
      (ins[0] && ins[0].season) || '', (ins[0] && ins[0].deadline) || '',
      (ins[1] && ins[1].season) || '', (ins[1] && ins[1].deadline) || '',
      /* yes, no, or search — the third is "a page and a search hit, but not
         a row on the finder", which is what most of a very large catalogue
         is going to be. */
      !r.active ? 'no' : r.search_only ? 'search' : 'yes',
      r.featured ? 'yes' : 'no', r.feature_sort || '',
      ...REQS.toSheet(REQS.parse(r.reqs)),
      r.fee_indicative ? 'yes' : 'no', r.awarding_body || '',
      String(r.tags || ''),
    ];
  });

  /*
   * Reading the catalogue on the screen is one thing; walking out with it is
   * another.
   *
   * Every counsellor is meant to see the universities — that is the job, and
   * only the public ones are blurred, and only for students. Taking the whole
   * catalogue away as a file is not the same act, so the download asks for the
   * catalogue permission the way editing does.
   */
  /*
   * THE COURSE LINKS, CHECKED BY THE SERVER (server/linkcheck.js).
   *
   * POST starts a run over every programme on the site that has a link — one
   * destination with ?country=DE — and returns at once; it takes a few
   * minutes and runs in the background. GET says how far it has got. The
   * .csv / .xlsx is the answer, one line per link, with the verdict first so
   * it sorts. Only what is already in the catalogue is ever fetched.
   */
  route('POST', '/api/staff/linkcheck', needs('catalogue', async (req, res) => {
    const qs = url.parse(req.url, true).query;
    const country = String(qs.country || '').toUpperCase().slice(0, 3);
    /* Patch 179: a country at a time, keeping four short fields of each row. */
    const slim = list => list.filter(r => r.active !== 0 && r.active !== false)
      .map(r => ({ id: r.id, program: r.program, university: r.university, url: r.url }));
    let rows;
    if (typeof db.rowsAll !== 'function') rows = slim(db.programmes(true).filter(r => !country || r.country === country));
    else if (country) rows = slim(db.rowsAll(country));
    else { rows = []; Object.keys(db.countByCountry()).sort().forEach(code => { rows.push(...slim(db.rowsAll(code))); }); }
    LINKS.start(rows, { scope: country || 'all', allowLocal: process.env.LINKCHECK_ALLOW_LOCAL === 'true' });
    return json(res, 202, LINKS.status());
  }));
  route('GET', '/api/staff/linkcheck', needs('catalogue', async (req, res) => json(res, 200, LINKS.status())));
  route('GET', /^\/api\/staff\/linkcheck\.(csv|xlsx)$/, needs('catalogue', async (req, res, s, m) => {
    const ORDER = { dead: 0, home: 1, bad: 2, error: 3, blocked: 4, ok: 5 };
    const list = LINKS.results().sort((a, b) => (ORDER[a.verdict] ?? 9) - (ORDER[b.verdict] ?? 9)
      || String(a.university).localeCompare(String(b.university)));
    const headers = ['verdict', 'note', 'id', 'university', 'programme', 'status', 'course url', 'ended up at'];
    const rows = list.map(r => [r.verdict, r.note, r.id, r.university, r.program, r.status || '', r.url, r.finalUrl]);
    const stamp = new Date().toISOString().slice(0, 10);
    if (m[1] === 'csv') {
      const body = Buffer.from(SHEET.writeCsv(headers, rows), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Length': body.length,
        'Content-Disposition': `attachment; filename="glovels-link-check-${stamp}.csv"`, 'Cache-Control': 'no-store' });
      return res.end(body);
    }
    const body = SHEET.writeXlsx(headers, rows, 'Links');
    res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Length': body.length, 'Content-Disposition': `attachment; filename="glovels-link-check-${stamp}.xlsx"`,
      'Cache-Control': 'no-store' });
    return res.end(body);
  }));

  route('GET', /^\/api\/staff\/catalogue\.(xlsx|csv)$/, needs('catalogue', async (req, res, s, m) => {
    /* Patch 201: the whole catalogue is the business's secret sauce; only a
       super administrator may take a copy of it. */
    /* Patch 215 let a country admin download their own destinations; the
       owner closed that on 4 Nov 2026 ("even they can't") — a copy of any
       part of the catalogue leaves only with a super administrator. Country
       admins still upload: the import preview reads the sheet they send. */
    if (superOnly(s, res)) return;
    const headers = SHEET_COLUMNS.map(c => c[0]);
    /* ?country=DE — one destination's rows. The whole catalogue as one Excel
       file stops at 60,000 rows (a workbook of a million rows is built in
       memory and opened by nobody); the CSV has no cap. */
    const qs = url.parse(req.url, true).query;
    const country = String(qs.country || '').toUpperCase().slice(0, 3);
    const stamp = new Date().toISOString().slice(0, 10) + (country ? '-' + country : '');
    /* Patch 179 (memory): counted before anything is read. An Excel file is
       built whole in memory, so the whole catalogue (70,000 rows) is refused
       up front rather than read, built and then refused — on the 512 MB
       server that read alone restarted the site. */
    const n = country ? Number(db.countByCountry()[country] || 0)
      : (typeof db.catalogueStats === 'function' ? Number(db.catalogueStats().total || 0) : 0);
    /* Patch 183 (review): over 20,000 rows an Excel file is not built at all —
       the UK's 34,000 peaked at 500 MB and held the server for seconds — and
       the same rows come back as a CSV file, which Excel opens, instead of a
       page of JSON the office's download link showed raw. */
    /* Patch 318: 3,000 now. An Excel file is built whole, in one go, on the
       thread that answers every visitor; above a few thousand rows that is a
       pause the whole site feels. The CSV below is written a slice at a time
       with the server answering between slices, and Excel opens it. */
    const asCsv = m[1] === 'csv' || n > 3000;
    /* The whole catalogue as CSV: written one country at a time, so only one
       country's rows are ever in memory. */
    if (asCsv && typeof db.rowsAllPage === 'function') {
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="glovels-catalogue-${stamp}.csv"`,
        'Cache-Control': 'no-store',
      });
      /* 400 rows at a time, a country at a time: the header once, then each
         slice's lines. Nothing larger than a slice is ever in memory.
         Patch 318: and between slices the server answers whoever is waiting —
         the whole catalogue was eight seconds of 3,000-row slices back to
         back, in which nobody else was answered. A download given up halfway
         stops being written. */
      const codes = country ? [country] : Object.keys(db.countByCountry()).sort();
      res.write(SHEET.writeCsv(headers, []));
      const STEP = 400;
      for (const code of codes) {
        /* The country's rows in order, by number, once; then a slice of them at a time. */
        const numbers = typeof db.rowNumbersAll === 'function' ? db.rowNumbersAll(code) : null;
        for (let off = 0; ; off += STEP) {
          if (res.destroyed || res.writableEnded) return;
          const slice = numbers ? db.rowsByNumbers(numbers.slice(off, off + STEP)) : db.rowsAllPage(code, off, STEP);
          if (!slice.length) break;
          const part = SHEET.writeCsv(headers, sheetRows(code, slice));
          const i = part.indexOf('\r\n');
          const more = i >= 0 ? res.write(part.slice(i)) : true;
          if (!more) await new Promise(r => { res.once('drain', r); res.once('close', r); });
          /* Always, not only when the write went straight through: "drain"
             can come back without the server ever turning to anyone else. */
          await new Promise(r => setImmediate(r));
          if (slice.length < STEP) break;
        }
      }
      return res.end();
    }
    const rows = sheetRows(country);
    if (m[1] === 'csv') {
      const body = Buffer.from(SHEET.writeCsv(headers, rows), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="glovels-catalogue-${stamp}.csv"`,
        'Content-Length': body.length, 'Cache-Control': 'no-store',
      });
      return res.end(body);
    }
    const body = SHEET.writeXlsx(headers, rows, 'Catalogue');
    res.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="glovels-catalogue-${stamp}.xlsx"`,
      'Content-Length': body.length, 'Cache-Control': 'no-store',
    });
    return res.end(body);
  }));

  const YES = v => /^(y|yes|true|1|public|on|on the site|shown)$/i.test(String(v || '').trim());
  const NO_ = v => /^(n|no|false|0|private|off|hidden)$/i.test(String(v || '').trim());
  /* "search" (or "search only", "google") in the on-the-site column. */
  const SEARCH_ = v => /^(search|search[ -]?only|google|page[ -]?only)$/i.test(String(v || '').trim());

  route('POST', '/api/staff/catalogue/import', needs('catalogue', async (req, res, s) => {
    const ct = req.headers['content-type'] || '';
    const bm = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
    if (!bm) return json(res, 400, { error: 'Expected a file upload' });
    const parsed = parseMultipart(await readBody(req), (bm[1] || bm[2]).trim());
    if (!parsed.file) return json(res, 400, { error: 'No file in that upload' });

    const name = String(parsed.file.filename || '').toLowerCase();
    let rows;
    try {
      rows = /\.csv$/.test(name)
        ? SHEET.readCsv(parsed.file.data.toString('utf8'))
        : SHEET.readXlsx(parsed.file.data);
    } catch (e) {
      return json(res, 422, { error: 'Could not read that file: ' + e.message });
    }

    const objects = SHEET.toObjects(rows);
    if (!objects.length) return json(res, 422, { error: 'That sheet has no rows under its header.' });
    /* One upload is checked, previewed and applied in one request; fifty
       thousand rows is what that comfortably holds. A bigger catalogue comes
       in as several files — a country per file is the natural cut. */
    if (objects.length > 50000) {
      return json(res, 413, { error: 'That sheet has ' + objects.length.toLocaleString('en-IN')
        + ' rows. Upload at most 50,000 at a time — one destination per file is the easiest split.' });
    }

    /* Column names are matched loosely — "Country Code", "country code" and
       "country" all land in the same place — because the person editing the
       sheet did not write the header and should not have to preserve it
       exactly. Anything unrecognised is reported rather than ignored. */
    const alias = {};
    SHEET_COLUMNS.forEach(([label, key]) => { alias[label] = key; });
    Object.assign(alias, {
      country: 'country', programme: 'program', program: 'program',
      fee: 'totalInr', tuition: 'totalInr', 'total tuition': 'totalInr',
      'is public': 'isPublic', type: 'isPublic', active: 'active', status: 'active',
      url: 'url', band: 'band',
      /* Whatever somebody types at the top of that column. "Free or package"
         is what it was called in the request; "cost" and "charge" are what a
         person reaches for when retyping a header from memory. */
      'free or package': 'feeModel', 'application cost': 'feeModel',
      cost: 'feeModel', charge: 'feeModel', partnered: 'feeModel', affiliated: 'feeModel',
      /* What a person types at the top of that column when they are working
         from the Germany sheet rather than from ours. `gpa` alone is the header
         on the merged Germany workbook. */
      gpa: 'germanGpa', 'german grade': 'germanGpa',
      'german gpa': 'germanGpa', 'gpa (german)': 'germanGpa',
      'short name': 'shortName', 'shortname': 'shortName',
      'short': 'shortName', 'abbreviation': 'shortName', 'abbr': 'shortName',
    });
    /* Every heading a requirement may arrive under. Mapped to one key per
       field so an unrecognised-column check does not complain about
       "IELTS" while accepting "ielts min". */
    REQS.FIELDS.forEach(f => REQS.headingsFor(f).forEach(h => { alias[h] = 'reqs.' + f.key; }));
    /* 10 Oct: the tags column, under the names it arrives as. */
    Object.assign(alias, { tags: 'tags', tag: 'tags', keywords: 'tags', labels: 'tags' });
    /* Round 178: the indicative-fee flag, the awarding body, and "if this
       course is already here, update it" — a blank-id row that names a
       course the catalogue has (same university, programme, level, country)
       changes THAT row instead of being refused as a duplicate. Only on a
       sheet that asks for it; without the column a blank id still means
       "add", and a twin is still refused. */
    Object.assign(alias, {
      'indicative fee': 'feeIndicative', 'fee is indicative': 'feeIndicative', indicative: 'feeIndicative',
      'awarding body': 'awardingBody', 'awarded by': 'awardingBody', 'degree awarded by': 'awardingBody',
      'if already on the site': 'upsert', 'if already there': 'upsert', 'if it exists': 'upsert', upsert: 'upsert',
    });
    /* The tags on one row. No column at all: undefined, and the store keeps
       the row's. A blank cell in a sheet that has the column: ALSO keeps the
       row's — the Germany sheet is the only place these are written and a
       blank there is "not tagged yet", never "remove them". */
    const anyTagColumn = Object.keys(objects[0] || {}).some(h => alias[String(h).toLowerCase().replace(/\s+/g, ' ').trim()] === 'tags');
    const tagsOf = o => {
      if (!anyTagColumn) return undefined;
      for (const h of Object.keys(o)) {
        if (alias[String(h).toLowerCase().replace(/\s+/g, ' ').trim()] === 'tags') {
          const v = String(o[h] == null ? '' : o[h]).trim();
          return v ? TAGS.parseList(v) : undefined;
        }
      }
      return undefined;
    };
    /* The requirements on one row, whatever the columns were called.
       A sheet that carries NONE of these columns — last month's export, or
       one destination's short list — leaves every stored requirement exactly
       as it is: `undefined` here tells the store to keep the record. A sheet
       that carries the columns is the record, blanks included, because on
       this sheet blank means "not stated" and that is a thing to be able to
       say. */
    const anyReqColumn = Object.keys(objects[0] || {}).some(h =>
      String(alias[String(h).toLowerCase().replace(/\s+/g, ' ').trim()] || '').startsWith('reqs.'));
    const reqsOf = o => {
      if (!anyReqColumn) return undefined;
      const src = {};
      for (const h of Object.keys(o)) {
        const k = alias[String(h).toLowerCase().replace(/\s+/g, ' ').trim()];
        if (k && k.startsWith('reqs.')) {
          const v = o[h];
          if (v !== undefined && v !== null && String(v).trim() !== '') src[k.slice(5)] = v;
        }
      }
      return src;
    };

    const seen = Object.keys(objects[0] || {});
    const unknown = seen.filter(h => !alias[h]);
    /* Round 178: which columns this sheet carries. A column it does NOT
       carry says nothing about that field, so an existing row keeps what it
       has (keepAbsent below) — a sheet without "on the site" must not put
       every hidden row back, nor one without "showcase" clear the showcase. */
    const hasCol = key => seen.some(h => alias[h] === key);
    const keepAbsent = (row, ex) => {
      if (!ex) return row;
      if (!hasCol('active')) { row.active = !!ex.active; row.searchOnly = !!ex.search_only; }
      if (!hasCol('featured')) row.featured = !!ex.featured;
      if (!hasCol('featureSort')) row.featureSort = ex.feature_sort || 0;
      if (!hasCol('fit')) row.fit = Number(ex.fit || 0);
      if (!hasCol('minCgpa')) row.minCgpa = ex.min_cgpa == null ? null : Number(ex.min_cgpa);
      if (!hasCol('band')) row.band = ex.band || '';
      if (!hasCol('i1d') && !hasCol('i2d')) {
        try { row.intakes = JSON.parse(ex.intakes) || []; } catch (e) { row.intakes = []; }
      }
      return row;
    };
    const flagOf = o => {
      if (!hasCol('feeIndicative')) return undefined;
      for (const h of Object.keys(o)) if (alias[h] === 'feeIndicative') return YES(o[h]);
      return false;
    };
    const awardOf = o => {
      if (!hasCol('awardingBody')) return undefined;
      for (const h of Object.keys(o)) if (alias[h] === 'awardingBody') return String(o[h] == null ? '' : o[h]).trim();
      return '';
    };
    const upsertOf = o => {
      for (const h of Object.keys(o)) if (alias[h] === 'upsert') return /^(update|yes|y|match|true|1)$/i.test(String(o[h] || '').trim());
      return false;
    };

    /*
     * Is this the catalogue sheet at all?
     *
     * Refusing a wrong file here, once, beats refusing it 171 times below.
     * Somebody uploading last year's export — or a different spreadsheet
     * entirely — should be told the file is wrong and where to get the right
     * one, not handed a wall of identical row errors to read through.
     */
    const REQUIRED_COLUMNS = [
      ['country', 'country code'], ['feeModel', 'application'],
      ['level', 'level'], ['field', 'field'],
      ['program', 'programme'], ['university', 'university'],
    ];
    const missing = REQUIRED_COLUMNS
      .filter(([key]) => !seen.some(h => alias[h] === key))
      .map(([, label]) => label);

    /* Patch 165: a TAGS-ONLY sheet — `id` and `tags`, and none of the data
       columns (country, application, level, field). The office's Germany
       workbook carries the tags, and the first time they come across the
       sheet should not have to carry every other column back up with them:
       a full-row sheet built from a stale export would quietly rewrite a
       fee or a CGPA bar that somebody changed in between. So a sheet that
       says ONLY "this row has these tags" is applied as only that. The
       university and programme columns may ride along for the reader and
       are ignored. The same two passes: a preview, then confirm. */
    const hasId = seen.some(h => alias[h] === 'id');
    const dataCols = ['country', 'feeModel', 'level', 'field'];
    if (anyTagColumn && hasId && !dataCols.some(k => seen.some(h => alias[h] === k))) {
      const plan = { create: [], update: [], unchanged: [], rejected: [], warned: 0,
        unknownColumns: unknown, notes: ['This sheet carries only tags. Every other column of each programme is left exactly as it is.'], tagsOnly: true };
      const seenIds = new Set();
      objects.forEach((o, n) => {
        const line = n + 2;
        const g = key => { for (const h of Object.keys(o)) if (alias[h] === key) return o[h]; return ''; };
        const id = String(g('id') || '').trim();
        const tags = tagsOf(o);
        const row = id ? db.programme(id) : null;
        const what = row ? row.university + ' — ' + row.program
          : String(g('university') || '') + ' — ' + String(g('program') || '');
        if (!id) { plan.rejected.push({ line, what, why: ['a tags-only sheet needs the id of every row — a blank id cannot add a programme here'] }); return; }
        if (!row) { plan.rejected.push({ line, what, why: [`there is no programme with id ${id}`] }); return; }
        if (!catAllows(s, row.country)) { plan.rejected.push({ line, what, why: [row.country + ' is not one of your countries'] }); return; }
        if (seenIds.has(id)) { plan.rejected.push({ line, what, why: [`id ${id} appears twice in this file`] }); return; }
        seenIds.add(id);
        if (tags === undefined) { plan.unchanged.push({ line, id, what, note: 'no tags on this line' }); return; }
        const before = TAGS.parseList(String(row.tags || '')).join('; ');
        const after = tags.join('; ');
        if (before === after) plan.unchanged.push({ line, id, what });
        else plan.update.push({ line, id, what, changed: ['tags'], tags, warn: [] });
      });
      const body = parsed.fields || {};
      const counts = { create: 0, update: plan.update.length, unchanged: plan.unchanged.length,
        rejected: plan.rejected.length, warned: 0 };
      if (!YES(body.confirm)) {
        return json(res, 200, { preview: true, tagsOnly: true, counts, plan,
          note: 'Nothing has been changed. Send it again with confirm to apply.' });
      }
      if (plan.rejected.length && !YES(body.skipBad)) {
        return json(res, 422, { error: plan.rejected.length + ' row(s) cannot be imported. Fix them, or confirm '
          + 'again with "skip the bad rows".', plan });
      }
      let updated = 0;
      plan.update.forEach(u => { db.setTags(u.id, u.tags, s.name); updated++; });
      db.log(s.name, 'tags imported from a sheet', updated + ' updated, ' + plan.rejected.length + ' skipped');
      return json(res, 200, { applied: true, tagsOnly: true, created: 0, updated,
        skipped: plan.rejected.length, unchanged: plan.unchanged.length });
    }

    if (missing.length) {
      return json(res, 422, {
        error: 'That file is not the current catalogue sheet. '
          + (missing.length === 1
              ? `It has no "${missing[0]}" column.`
              : `It is missing these columns: ${missing.join(', ')}.`)
          + ' Press Download the sheet, edit that copy, and upload it back —'
          + ' every column has to come back up with it.',
        missingColumns: missing,
      });
    }

    const plan = { create: [], update: [], unchanged: [], rejected: [], warned: 0,
      unknownColumns: unknown, notes: [] };

    /* ------------------------------------------------------------------
     * THE SAME COURSE, TWICE.
     *
     * A blank id means one thing to this endpoint: I HAVE NEVER SEEN THIS
     * BEFORE. It does not mean "re-add", it does not mean "refresh", and
     * until now nothing checked whether it was true.
     *
     * So the accident was silent and it has already happened once on the live
     * site — Vistula University appearing twice, because a row that was
     * already in the catalogue came back up with its id cleared. The preview
     * said "1 added", which was accurate and useless.
     *
     * The one that will happen more often is the whole FILE: the sheet of new
     * universities, uploaded a second time. Every id in it is blank, because
     * every row was new when it was made — so a second upload adds all twenty
     * again. Two records per course, two ids, two cards in the finder, two
     * things a student can shortlist, and no screen anywhere saying they are
     * the same course. They then drift: somebody corrects the tuition on one
     * of them next month and the other keeps the old number.
     *
     * Refused rather than warned. A warning on a preview is read past, and by
     * the time anybody notices, the duplicate is on the site with a
     * shortlist pointing at it. The fix is one paste, and the message carries
     * the thing to paste.
     *
     * WHAT COUNTS AS THE SAME COURSE: university, programme, level and
     * country. Not the id — the id is what is missing. Not the city, because
     * a campus is not a distinguishing fact anybody types consistently, and
     * two rows differing only in a blank city are the duplicate this is for.
     *
     * HIDDEN ROWS COUNT. A programme removed from the site is hidden, not
     * deleted — students' shortlists still point at it. Re-uploading it as
     * new would leave those shortlists on the dead copy while the site shows
     * the fresh one. The right repair is to bring the original back, so the
     * message says so and names the column that does it.
     */
    const sameCourse = (uni, prog, level, country) =>
      [uni, prog, level, country]
        .map(v => String(v || '').toLowerCase().replace(/\s+/g, ' ').trim())
        .join(' | ');
    /* The rows already here at each university the sheet names — by the
       university's page address, one indexed read each, rather than the
       whole table. */
    const already = new Map();
    const seenUnis = new Set();
    objects.forEach(o => {
      const slug = UNIS.slugOf(o.university);
      if (!slug || seenUnis.has(slug)) return;
      seenUnis.add(slug);
      (db.rowsForUniversityAll ? db.rowsForUniversityAll(slug) : db.programmes(true).filter(r => UNIS.slugOf(r.university) === slug)).forEach(r => {
        const k = sameCourse(r.university, r.program, r.level, r.country);
        if (!already.has(k)) already.set(k, r);
      });
    });
    /* And the same row twice inside ONE file, which neither the check above
       nor the database can see: nothing has been written yet when the second
       one is read. */
    const inThisFile = new Map();

    objects.forEach((o, n) => {
      const line = n + 2;                        // +1 header, +1 for 1-based rows
      const g = key => {
        for (const h of Object.keys(o)) if (alias[h] === key) return o[h];
        return '';
      };
      const raw = key => String(g(key) || '').trim();

      /* A number the sheet actually carries, or a complaint about it.
       *
       * Every numeric column here was `Number(...) || 0` wrapped in a clamp, so
       * a fee of "not-a-number" became 0 — which on this site means FREE — a
       * CGPA of 99 became 10 and a fit of 900 became 100. Three requirements
       * invented by arithmetic, on a preview that mentioned none of them and
       * reported "0 CANNOT IMPORT".
       *
       * Same rule as a student's own profile: a number outside its range is
       * refused and quoted back, never rewritten. A counsellor who typed 99
       * meant something; 10 is not it, and neither of us can tell what is. */
      const numCell = (key, label, lo, hi) => {
        const s = raw(key);
        if (!s) return { blank: true };
        const cleaned = s.replace(/[₹,\s]/g, '');
        if (!/^-?\d*\.?\d+$/.test(cleaned)) {
          return { bad: `the ${label} reads "${s.slice(0, 24)}", which is not a number` };
        }
        const n = Number(cleaned);
        if (!Number.isFinite(n) || n < lo || n > hi) {
          return { bad: `the ${label} is ${n}, and it has to be between ${lo} and ${hi}` };
        }
        return { n };
      };
      const feeCell = numCell('totalInr', 'total tuition', 0, 100000000);
      const cgpaCell = numCell('minCgpa', 'minimum CGPA', 0, 10);
      const fitCell = numCell('fit', 'fit score', 0, 100);
      const sortCell = numCell('featureSort', 'showcase position', 0, 9999);
      /* `cgpa in force` comes back up with the sheet and is thrown away here.
         It exists so somebody reading the file can see what bar applies; the
         editable column is `minimum cgpa`, and only that one is stored. */
      const draft = {
        id: String(g('id') || '').trim(),
        reqs: reqsOf(o),
        tags: tagsOf(o),
        feeIndicative: flagOf(o), awardingBody: awardOf(o),
        program: g('program'), university: g('university'),
        /* The name a counsellor says out loud. Blank is a real answer and
           means "use the full name" — every row outside Germany has one —
           so this is read straight through rather than defaulted. */
        shortName: g('shortName'),
        city: g('city'),
        country: String(g('country') || '').toUpperCase().trim(),
        level: String(g('level') || '').toLowerCase().trim(),
        field: g('field'),
        isPublic: NO_(g('isPublic')) ? false : YES(g('isPublic')),
        /* A cell nobody filled in must not silently start charging for a
           university, nor silently stop. Blank means "leave this row's answer
           alone", which saveProgramme resolves from what is already there. */
        feeModel: (() => {
          const raw = String(g('feeModel') || '').trim().toLowerCase();
          if (!raw) return '';
          if (/^(free|yes|y|partner|partnered|affiliated|nil|no charge|0)$/.test(raw)) return 'free';
          if (/^(package|paid|charge|charged|chargeable|no|n)$/.test(raw)) return 'package';
          return '';
        })(),
        totalInr: feeCell.n || 0,
        band: String(g('band') || '').trim(),
        url: g('url'),
        minCgpa: cgpaCell.blank ? null : (cgpaCell.n == null ? null : cgpaCell.n),
        /* German grades are written with a comma in the sheet — 2,70 not 2.70 —
           because the workbook they come from is set to a German locale. Parsed
           here rather than asked of the person filling it in: nobody should have
           to retype 171 numbers to change a separator. Anything outside 1.0-4.0
           is not a German grade and is left unstated rather than clamped, since
           clamping a mistyped 25 to 4.0 would quietly invent a requirement. */
        germanGpa: (() => {
          const s = String(g('germanGpa') || '').trim().replace(',', '.');
          if (!s) return null;
          const n = Number(s.replace(/[^0-9.]/g, ''));
          return Number.isFinite(n) && n >= 1 && n <= 4 ? n : null;
        })(),
        fit: fitCell.blank ? 0 : (fitCell.n || 0),
        active: NO_(g('active')) ? false : true,
        searchOnly: SEARCH_(g('active')),
        featured: YES(g('featured')),
        featureSort: sortCell.blank ? 0 : (sortCell.n || 0),
        intakes: [[g('i1s'), g('i1d')], [g('i2s'), g('i2d')]]
          .filter(([, d]) => String(d || '').trim())
          .map(([sea, d]) => ({ season: String(sea || 'winter').toLowerCase().trim(), deadline: String(d).trim().slice(0, 10) })),
      };

      /* Warnings, not rejections. A word we cannot translate is worth saying
         out loud — "Masters" imported as no level at all is the kind of thing
         that is only discovered months later, by a student who cannot find the
         course — but it is not a reason to refuse the row. */
      const warn = [];
      const rawLevel = String(g('level') || '').trim();
      if (rawLevel && !normLevel(rawLevel)) {
        warn.push(`the level "${rawLevel}" is not one the filters know — it will be left blank`);
      }
      const rawBand = String(g('band') || '').trim();
      if (rawBand && !normBand(rawBand)) {
        warn.push(`the budget band "${rawBand}" is not one of u10 / u20 / above20 / elite — it will be worked out from the fee`);
      }
      [g('i1s'), g('i2s')].forEach(s => {
        const raw = String(s || '').trim();
        if (raw && !normSeason(raw)) warn.push(`the intake season "${raw}" was read as winter`);
      });
      /* Not a rejection — patch 79 settled that a mistyped German grade leaves
         the row's bar unstated rather than inventing one, and a whole row
         refused over one cell costs more than it saves. But it must not be
         SILENT: unstated and "no bar published" look identical afterwards, and
         only the person who typed it can tell them apart. */
      const rawGpa = String(g('germanGpa') || '').trim();
      if (rawGpa && draft.germanGpa == null) {
        warn.push(`the German grade "${rawGpa.slice(0, 16)}" is not between 1.0 and 4.0 `
          + '— this row will carry no German bar at all');
      }

      const why = [];
      [feeCell, cgpaCell, fitCell, sortCell].forEach(c => { if (c.bad) why.push(c.bad); });

      /* An id that matches nothing.
       *
       * The instruction at the top of the import screen says a row arriving
       * with an id is treated as a CHANGE to that programme. A row carrying
       * 888888 was queued as a new one instead, and 888888 became the new
       * record's primary key — a number nobody chose, in the column every
       * other screen looks a programme up by.
       *
       * There is no safe guess here. Either the office meant to edit a row and
       * mistyped the id, or they meant to add one and should have left it
       * blank. Both are one keystroke to fix and neither is ours to pick. */
      if (draft.id && !db.programme(draft.id)) {
        why.push(`there is no programme with id ${draft.id} — an id means a change to `
          + 'an existing row, so leave that cell empty to add a new one');
      }

      /* The other half of the same mistake, and the one nothing caught: an id
         that is MISSING on a course we already have. See the note above the
         loop.
         *
         * WHICH HALF DECIDES WHETHER THIS REFUSES OR ONLY SAYS SO, and the
         * distinction is not fussiness — it is the difference between a check
         * that protects the office and one that locks them out.
         *
         *   A BLANK id on a course we already have is the mistake being made
         *   right now, in this file, and applying it creates the duplicate.
         *   Refused.
         *
         *   An id'd row that matches another id'd row is a duplicate that is
         *   ALREADY in the catalogue — the two Vistula rows are both in the
         *   download, both carry ids, and both come back up on every ordinary
         *   edit. Refusing that would mean nobody can change a tuition fee
         *   until the old duplicate is cleaned up, and a check whose first act
         *   is to block unrelated work gets switched off. So it is said, once,
         *   loudly, and the file goes through. */
      /* The NORMALISED level, not the typed one, because that is what the
         database holds. "Masters" and "MSc" are one level here, and a level
         nothing recognises is stored blank — so a file carrying an
         unrecognised level, uploaded twice, has to match itself on blank
         rather than on two raw strings that happen to differ. */
      /* Round 178: the title as it will be STORED (cleanProgramme spaces a
         degree glued to the name) — or a file uploaded twice would not find
         the row its first upload wrote. */
      const dupKey = sameCourse(draft.university,
        UNIS.spaceDegree(String(draft.program || '').trim().slice(0, FIELD_LIMITS.program)),
        normLevel(draft.level), draft.country);
      const twin = already.get(dupKey);
      const earlier = inThisFile.get(dupKey);
      const clash = (earlier && earlier.line) || (twin && String(twin.id) !== String(draft.id) ? twin : null);
      const clashSaid = earlier
        ? `line ${earlier.line} of this file`
        : (twin ? `id ${twin.id}` : '');
      /* Round 178: the sheet asked for it — a blank id on a course already
         here updates that course, by its own id. Never across two lines of
         one file (that is still a duplicate in the file). */
      if (clash && !draft.id && !earlier && twin && upsertOf(o)) {
        draft.id = String(twin.id);
        plan.matched = (plan.matched || 0) + 1;
      } else if (clash && !draft.id) {
        why.push(`${draft.university} — ${draft.program} is already here, as ${clashSaid}`
          + (!earlier && twin && !twin.active ? ', currently removed from the site' : '')
          + `. A blank id always ADDS a new programme, so this line would put the same `
          + 'course on the site twice. '
          + (earlier
              ? 'Delete one of the two rows'
              : `Put ${twin.id} in the id column to change that row instead`
                + (twin.active ? '' : ' and set active to yes to bring it back')
                + ', or delete this line'));
      } else if (clash) {
        warn.push(`this row and ${clashSaid} are the same course — same university, `
          + 'programme, level and country. One of them is a duplicate: open the '
          + 'Catalogue screen and remove whichever one students are not already '
          + 'shortlisted onto');
      }
      if (!draft.program) why.push('no programme name');
      if (!draft.university) why.push('no university');
      if (!draft.country) why.push('no country code');
      else if (!db.country(draft.country)) why.push(`the destination "${draft.country}" does not exist yet`);
      /* Everything the student filters on has to be there.
         A blank in one of these does not fail loudly — it makes the row
         invisible to whoever filters on it, which is worse: the office
         believes 171 universities are on the site and a student searching
         Ireland at master's level is shown four of them. So the file is
         refused and the row is named.
         `minimum cgpa` is deliberately NOT on this list. Blank there means
         "follows the destination's rule", which is the right answer for all
         171 rows today; requiring it would freeze a number per programme and
         changing Germany from 7.5 to 7.0 would then move nothing at all. */
      if (!raw('feeModel')) {
        why.push('the application column is empty — say Free (we are affiliated) '
               + 'or Package (we are not)');
      } else if (!draft.feeModel) {
        why.push(`"${raw('feeModel')}" is not Free or Package`);
      }
      if (!draft.level) why.push('no level — the finder filters on it');
      if (!draft.field) why.push('no field — the finder filters on it');
      /* The budget band is deliberately NOT required. Blank there means "work
         it out from the tuition", which is what the form's own help text
         promises and what the row ends up carrying — so demanding it would
         take away something that already works. Only the columns where blank
         means "invisible to the filter" are required. */
      draft.intakes.forEach(i => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(i.deadline)) {
          why.push(`the deadline "${i.deadline}" is not YYYY-MM-DD`);
        }
      });
      /* A requirement the sheet states but this file cannot read — an IELTS
         of 12, a German level of "fluent" — refuses the row, in the same
         sentence the programme form would use. Storing null instead would
         quietly turn "asks for B1" into "not stated", which the finder then
         reads as "no German needed". */
      if (draft.reqs) REQS.problems(draft.reqs).forEach(x => why.push(x.why));
      /* Patch 211: a country admin's sheet changes their own countries only. */
      if (draft.country && !catAllows(s, draft.country)) {
        why.push(String(draft.country).toUpperCase() + ' is not one of your countries (' + catScope(s).join(', ') + ')');
      } else if (draft.id && db.programme(draft.id) && !catAllows(s, db.programme(draft.id).country)) {
        why.push('that programme belongs to ' + db.programme(draft.id).country + ', not one of your countries');
      }
      if (why.length) {
        plan.rejected.push({ line, what: draft.university + ' — ' + draft.program, why });
        return;
      }
      /* Claimed by the first row that survives, so the SECOND one is the one
         named as the duplicate. A rejected row does not claim it — otherwise a
         row refused for a missing country would make the good row further down
         read as "the same course as line 12", and the office would be sent to
         fix the wrong line. */
      if (!inThisFile.has(dupKey)) inThisFile.set(dupKey, { line, id: draft.id });

      const existing = draft.id ? db.programme(draft.id) : null;
      const clean = cleanProgramme(keepAbsent(draft, existing), existing);
      if (!existing) {
        plan.create.push({ line, id: clean.id, what: clean.university + ' — ' + clean.program, warn });
        if (warn.length) plan.warned++;
        return;
      }
      /* Every column the sheet carries has to be in this comparison. A field
         that is missing from it makes a row that changes only that field come
         back as "already right" — and the apply pass skips those, so the edit
         is reported as done and never written. Showcase and its position were
         the ones that mattered: ordering the university strip from Excel did
         nothing at all. */
      const oldIntakes = (() => {
        try { return JSON.parse(existing.intakes) || []; } catch (e) { return []; }
      })();
      const asIntakes = a => (a || []).map(i => i.season + '@' + i.deadline).join(',');
      /* Blank and 0 are different answers — "follows the country rule" and
         "takes anybody" — so they must not compare equal, and 9.4 read back
         from SQLite as 9.4000000000000004 must not compare different. */
      const bar = v => (v == null || v === '' ? '' : String(Number(v)));
      const before = {
        program: existing.program, university: existing.university, city: existing.city || '',
        country: existing.country, totalInr: existing.total_inr, isPublic: !!existing.is_public,
        active: !!existing.active, searchOnly: !!existing.search_only, url: existing.url || '',
        level: existing.level || '', field: existing.field || '', band: existing.band || '',
        featured: !!existing.featured, featureSort: existing.feature_sort || 0,
        /* The CGPA bar and the fit score, added the moment they became columns.
           Leaving them out of this comparison is not a cosmetic omission: a row
           where the only edit is the CGPA reads as "already right", lands in
           `unchanged`, and the apply pass below skips it. The office is told
           171 rows were fine and the number they typed is thrown away without a
           word. That is exactly what the paragraph above this one is about. */
        minCgpa: bar(existing.min_cgpa), fit: Number(existing.fit || 0),
        /* Same trap as the CGPA above, one column along: a sheet whose only
           edit is Free-to-Package would come back "already right" and the
           apply pass would skip it, so the office would be told the row was
           fine and the cell they typed would be thrown away. */
        feeModel: existing.fee_model || (existing.is_public ? 'package' : 'free'),
        /* And the German grade, for the third time in this comparison. The
           first upload of that column is a sheet where it is the ONLY edit on
           all 171 rows — precisely the case this list exists to catch. */
        germanGpa: bar(existing.german_gpa),
        /* And the short name, for the fourth time in this comparison, for the
           same reason every time: the FIRST upload of a new column is a sheet
           where that column is the only edit on all 171 rows. A field missing
           from this list makes every one of those rows read "already right",
           the apply pass skips them, the office is told nothing needed doing,
           and the whole upload is thrown away without a word. */
        shortName: shortNameOf(existing.short_name),
        intakes: asIntakes(oldIntakes),
        /* And the requirements, for the fifth time, for the same reason —
           and this one is the biggest: the first upload of these nine
           columns is a sheet where they are the ONLY edit on every row.
           Compared as one normalised record, and only when the sheet
           carries the columns at all; a sheet without them is not saying
           anything about them and must not read as a change. */
        reqs: clean.reqs === undefined ? '' : JSON.stringify(REQS.parse(existing.reqs)),
        /* And the tags — the first upload of that column is a sheet where
           it is the only edit on every row. */
        tags: clean.tags === undefined ? '' : String(existing.tags || ''),
        /* Round 178: the two new columns, for the reason every line above
           gives — the first upload of a column is a sheet where it is the
           only edit on every row. */
        feeIndicative: clean.feeIndicative === undefined ? '' : !!existing.fee_indicative,
        awardingBody: clean.awardingBody === undefined ? '' : String(existing.awarding_body || ''),
      };
      const after = {
        program: clean.program, university: clean.university, city: clean.city,
        country: clean.country, totalInr: clean.totalInr, isPublic: clean.isPublic,
        active: clean.active, searchOnly: clean.searchOnly, url: clean.url,
        level: clean.level, field: clean.field, band: clean.band,
        featured: clean.featured, featureSort: clean.featureSort,
        minCgpa: bar(clean.minCgpa), fit: Number(clean.fit || 0),
        feeModel: clean.feeModel,
        germanGpa: bar(clean.germanGpa),
        shortName: shortNameOf(clean.shortName),
        intakes: asIntakes(clean.intakes),
        reqs: clean.reqs === undefined ? '' : JSON.stringify(REQS.clean(clean.reqs).reqs),
        tags: clean.tags === undefined ? '' : clean.tags.join(';'),
        feeIndicative: clean.feeIndicative === undefined ? '' : !!clean.feeIndicative,
        awardingBody: clean.awardingBody === undefined ? '' : String(clean.awardingBody || ''),
      };
      const changed = Object.keys(after).filter(k => String(before[k]) !== String(after[k]));
      /* An unchanged row can still carry a warning, and used to swallow it.
         Somebody typing a German grade of 25 gets no change — the row already
         had no bar — and was told nothing at all, which is the exact silence
         this patch exists to remove. */
      if (!changed.length) {
        plan.unchanged.push({ line, id: clean.id,
          what: clean.university + ' — ' + clean.program, warn });
      }
      else plan.update.push({ line, id: clean.id, what: clean.university + ' — ' + clean.program, changed, warn });
      if (warn.length) plan.warned++;
    });

    /* Said once, at the top, rather than on each of a hundred rows.
     *
     * The year in a deadline is not used: an intake is annual, so the day and
     * the month are read from the sheet and the year is worked out from today.
     * That is why a date from a past cycle is not an error here — but somebody
     * uploading a sheet full of last July's dates should be told that on
     * purpose rather than left to infer it from the site not complaining. */
    if (objects.some(o => Object.keys(o).some(h => alias[h] === 'i1d' || alias[h] === 'i2d'))) {
      plan.notes.push('Deadlines are read as a day and a month. The year is worked out '
        + 'from today, so a date from a cycle that has ended still reads as the next '
        + 'one — you do not have to roll 171 dates forward every year.');
    }

    /* Nothing is written unless this is the confirm pass. */
    const body = parsed.fields || {};
    if (!YES(body.confirm)) {
      return json(res, 200, {
        preview: true,
        counts: {
          create: plan.create.length, update: plan.update.length,
          unchanged: plan.unchanged.length, rejected: plan.rejected.length,
          warned: plan.warned,
          /* Round 178: blank-id lines that found their course already here. */
          matched: plan.matched || 0,
        },
        plan,
        note: 'Nothing has been changed. Send it again with confirm to apply.',
      });
    }

    if (plan.rejected.length && !YES(body.skipBad)) {
      return json(res, 422, {
        error: plan.rejected.length + ' row(s) cannot be imported. Fix them, or confirm '
             + 'again with "skip the bad rows".',
        plan,
      });
    }

    let created = 0, updated = 0;
    objects.forEach((o, n) => {
      const line = n + 2;
      if (plan.rejected.some(r => r.line === line)) return;
      const c = plan.create.find(x => x.line === line);
      const u = plan.update.find(x => x.line === line);
      if (!c && !u) return;
      const g = key => {
        for (const h of Object.keys(o)) if (alias[h] === key) return o[h];
        return '';
      };
      const id = c ? c.id : u.id;
      const existing = db.programme(id);
      const clean = cleanProgramme(keepAbsent({
        id,
        reqs: reqsOf(o),
        tags: tagsOf(o),
        feeIndicative: flagOf(o), awardingBody: awardOf(o),
        program: g('program'), university: g('university'),
        /* Read here as well as in the plan above. The comment twenty lines
           down says why: a field the preview understands and the apply drops
           is the worst of both — the office is shown a change that then does
           not happen. */
        shortName: g('shortName'),
        city: g('city'),
        country: String(g('country') || '').toUpperCase().trim(),
        level: String(g('level') || '').toLowerCase().trim(), field: g('field'),
        isPublic: NO_(g('isPublic')) ? false : YES(g('isPublic')),
        /* A cell nobody filled in must not silently start charging for a
           university, nor silently stop. Blank means "leave this row's answer
           alone", which saveProgramme resolves from what is already there. */
        feeModel: (() => {
          const raw = String(g('feeModel') || '').trim().toLowerCase();
          if (!raw) return '';
          if (/^(free|yes|y|partner|partnered|affiliated|nil|no charge|0)$/.test(raw)) return 'free';
          if (/^(package|paid|charge|charged|chargeable|no|n)$/.test(raw)) return 'package';
          return '';
        })(),
        totalInr: Number(String(g('totalInr') || '0').replace(/[^0-9.]/g, '')) || 0,
        band: String(g('band') || '').trim(), url: g('url'),
        /* Same two the plan read. A field the preview understood and the apply
           dropped would be the worst of both: the office is shown a change
           that then does not happen. */
        minCgpa: String(g('minCgpa') || '').trim() === '' ? null
          : Math.max(0, Math.min(10, Number(String(g('minCgpa')).replace(/[^0-9.]/g, '')) || 0)),
        /* German grades are written with a comma in the sheet — 2,70 not 2.70 —
           because the workbook they come from is set to a German locale. Parsed
           here rather than asked of the person filling it in: nobody should have
           to retype 171 numbers to change a separator. Anything outside 1.0-4.0
           is not a German grade and is left unstated rather than clamped, since
           clamping a mistyped 25 to 4.0 would quietly invent a requirement. */
        germanGpa: (() => {
          const s = String(g('germanGpa') || '').trim().replace(',', '.');
          if (!s) return null;
          const n = Number(s.replace(/[^0-9.]/g, ''));
          return Number.isFinite(n) && n >= 1 && n <= 4 ? n : null;
        })(),
        fit: String(g('fit') || '').trim() === '' ? 0
          : Math.max(0, Math.min(100, Number(String(g('fit')).replace(/[^0-9.]/g, '')) || 0)),
        active: NO_(g('active')) ? false : true,
        searchOnly: SEARCH_(g('active')),
        featured: YES(g('featured')),
        featureSort: Number(String(g('featureSort') || '0').replace(/[^0-9]/g, '')) || 0,
        intakes: [[g('i1s'), g('i1d')], [g('i2s'), g('i2d')]]
          .filter(([, d]) => String(d || '').trim())
          .map(([sea, d]) => ({ season: String(sea || 'winter').toLowerCase().trim(), deadline: String(d).trim().slice(0, 10) })),
      }, existing), existing);
      db.saveProgramme(clean, s.name);
      c ? created++ : updated++;
    });

    db.log(s.name, 'catalogue imported from a sheet',
      created + ' added, ' + updated + ' updated, ' + plan.rejected.length + ' skipped');
    /* 27 Oct: a sheet row that names a programme the build baked in retires
       the baked copy, so the two never sit on the site together. */
    const retired = require('./seed.js').retireSeedDuplicates({ db, force: true });

    return json(res, 200, {
      applied: true, created, updated, retired,
      skipped: plan.rejected.length, unchanged: plan.unchanged.length,
    });
  }));

  /* --------------------------------------------------- the home page content */
  /*
   * The packages, the headline numbers, the FAQ and the testimonials.
   *
   * The public endpoint is deliberately dull: no session, no gating, cacheable
   * for a minute, and it returns exactly what the page paints. The staff
   * endpoints beside it are the same two-pass shape as the catalogue import —
   * a plan first, and only what has been seen gets written.
   */

  const CONTENT_KEYS = ['packages', 'stats', 'faq', 'testimonials', 'services', 'finder',
    'legal'];
  const noContent = res => json(res, 503, {
    error: 'The home page content is not loaded on this server. Run: python3 build_content.py',
  });

  route('GET', '/api/content', async (req, res) => {
    if (!content) return noContent(res);
    /* no-cache, not max-age. The browser may keep a copy, but it must ask
       before using it — a price edited in the office and then served from a
       cache for the next minute is a student shown one number and charged
       another. Revalidating a small JSON body on the same origin costs nothing
       worth having. */
    return json(res, 200, content.home(), { 'Cache-Control': 'no-cache' });
  }, { open: true });

  route('GET', '/api/staff/content', staffOnly(async (req, res, s) => {
    if (!content) return noContent(res);
    /* Round 30 Sep (issue 24): any counsellor could read the editor's payload,
       admin audit trail included. It is for people who edit the site. */
    if (!can(s, 'content') && s.role !== 'admin') {
      return json(res, 403, { error: 'You do not have access to the website content. An administrator can give it to you on the Organisation screen.' });
    }
    const out = content.home();
    /* Staff get the catalogue of editable lines, not the overrides map: they
       need to see every line on the page, including the ones nobody has
       touched, because that list IS the editor. */
    out.text = content.text();
    /* The writing bank is not part of `home()` — the public page never receives
       it — so it is added here explicitly for the screen that edits it. */
    out.writing = content.get('writing');
    out.updated = {};
    CONTENT_KEYS.concat(['writing', 'textOverrides']).forEach(k => { out.updated[k] = db.contentMeta(k) || null; });
    out.audit = s.role === 'admin' ? db.auditTrail(40) : [];
    return json(res, 200, out);
  }));

  /*
   * The writing bank saves on its own route.
   *
   * The shared route's guard counts `.length` to refuse an accidental empty
   * block, and this block is an object of six lists — the count would be
   * undefined and every save refused. Its own emptiness rule is also different
   * and worth stating: a kind with no openings and no closings can produce
   * nothing at all, so that is what gets refused, not "fewer sentences".
   */
  route('PUT', '/api/staff/content/writing', needs('content', async (req, res, s) => {
    if (!content) return noContent(res);
    const b = await readJson(req);
    const value = b && b.value !== undefined ? b.value : b;
    const empty = k => !((value && value[k] && value[k].openings) || []).length
                    || !((value && value[k] && value[k].closings) || []).length;
    if (empty('sop') || empty('lor')) {
      return json(res, 422, {
        error: 'Both the SOP and the LOR need at least one opening and one closing — '
             + 'without them the studio has nothing to write.',
      });
    }
    const saved = content.save('writing', value, s.name);
    db.log(s.name, 'home page \u2014 writing bank edited',
      saved.sop.openings.length + ' SOP openings, ' + saved.lor.openings.length + ' LOR openings');
    return json(res, 200, { saved });
  }));

  /* A draft written from the bank ON THE SCREEN, saved or not. Rewriting an
     opening and having to save it — over the live one — before you can see how
     it reads is how a bad sentence reaches the site. */
  route('POST', '/api/staff/content/writing/preview', needs('content', async (req, res) => {
    if (!content) return noContent(res);
    const b = await readJson(req);
    const value = b && b.value !== undefined ? b.value : b;
    const kind = b.kind === 'lor' ? 'lor' : 'sop';
    /* Cleaned through the same rules a save would apply, so the preview shows
       what would actually happen rather than what was typed. */
    const cleaned = CLEAN_WRITING(value);
    const sample = kind === 'sop'
      ? { kind, programme: 'M.Sc. Data Science', university: 'RWTH Aachen University',
          signals: (cleaned.sop.signals[0] ? [cleaned.sop.signals[0].key] : [])
            .concat(cleaned.sop.signals[1] ? [cleaned.sop.signals[1].key] : []),
          motives: cleaned.sop.motives[0] ? [cleaned.sop.motives[0].key] : [] }
      : { kind, programme: 'MSc Computer Science', university: 'TU Munich',
          signals: (cleaned.lor.signals[0] ? [cleaned.lor.signals[0].key] : []),
          who: 'their project supervisor', span: 'two years',
          instance: 'rebuilt the lab data pipeline in a week' };
    const out = WRITING.draft(cleaned, sample, 0);
    if (!out.paragraphs.length) {
      return json(res, 422, { error: 'There is nothing here to write with yet.' });
    }
    return json(res, 200, { draft: out });
  }));

  route('PUT', /^\/api\/staff\/content\/(packages|stats|faq|testimonials|services|finder|legal)$/,
    needs('content', async (req, res, s, m) => {
      if (!content) return noContent(res);
      const key = m[1];
      const b = await readJson(req);
      const value = b && b.value !== undefined ? b.value : b;
      /* Patch 241: a GSTIN is printed on every invoice — it has to look like one. */
      if (key === 'legal' && value && String(value.gstin || '').trim()
          && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(String(value.gstin).trim().toUpperCase())) {
        return json(res, 422, { error: 'That GSTIN is not valid. It is 15 characters, like 36AAAAA0000A1Z5.' });
      }

      /* A block arriving empty is almost always a bug in the screen, not an
         intention — and the cost of being wrong is a blank home page section
         that nobody notices for a week. Emptying one on purpose has to say so. */
      /* Packages and services arrive as {tabs, items}; the other three are bare
         arrays. Counting `.length` on the object form gives undefined, which
         reads as "empty" and refuses every save — the guard against emptying a
         section becomes a guard against editing it. */
      const grouped = key === 'packages' || key === 'services';
      /* The finder block is an object of settings, not a list. Counting it the
         way the lists are counted gives undefined, which reads as empty, and
         the guard against blanking a section would refuse every save. */
      /* `legal` is an object of particulars, like `finder`, and an EMPTY one is
         a legitimate save — clearing a CIN that was typed wrong is a thing
         somebody will do at 11pm. Counting its keys would refuse exactly that. */
      const n = key === 'finder' || key === 'legal' ? 1
        : grouped ? ((value && value.items) || []).length : (value || []).length;
      if (!n && !YES(b && b.allowEmpty)) {
        return json(res, 422, {
          error: 'That would leave the ' + key + ' section of the home page with nothing in it. '
               + 'If that is what you want, remove the section instead.',
        });
      }

      /* A price that is not a price.
       *
       * `fPrice` was a text box and the cleaner turned anything unreadable
       * into 0 — so -9999 and "abc-sudhin" both stored ₹0 and left the package
       * ON SALE at nothing. Silently. The cleaner cannot refuse, because it
       * returns a value rather than an answer, so the refusal is here, where
       * there is somebody to tell.
       *
       * Zero is only wrong for something marked as selling. A free service is
       * free and says so with its own flag. */
      if (grouped) {
        const wrong = [];
        for (const x of ((value && value.items) || [])) {
          const raw = String(x.priceInr == null ? '' : x.priceInr).trim();
          const name = String(x.title || x.name || x.id || 'That item');
          if (raw && !/^\s*-?\d+(\.\d+)?\s*$/.test(raw.replace(/[,₹\s]/g, ''))) {
            wrong.push([name, '“' + raw.slice(0, 20) + '” is not a number.']);
            continue;
          }
          const n = Number(raw.replace(/[^0-9.\-]/g, ''));
          if (raw && Number.isFinite(n) && n < 0) {
            wrong.push([name, 'A price cannot be negative. You entered ' + n + '.']);
            continue;
          }
          /* Round 30 Sep (issue 21): ₹99,99,99,999 was accepted (the cleaner
             then capped it silently). Nothing we sell costs over ₹50 lakh. */
          if (raw && Number.isFinite(n) && n > 5000000) {
            wrong.push([name, 'A price over ₹50,00,000 cannot be right. You entered ₹' + n.toLocaleString('en-IN') + '.']);
            continue;
          }
          /* Zero is a real answer for a SERVICE — twelve of them are priced on
             request and say so. It is never a real answer for a package that
             is marked as selling: that is a package on the site at nothing. */
          if (key === 'packages' && YES(x.sell) && (!raw || n === 0)) {
            wrong.push([name, 'It is marked as something people pay for, so it '
              + 'needs a price above zero — or turn selling off and it becomes '
              + 'a free listing.']);
          }
        }
        if (wrong.length) {
          return json(res, 422, {
            error: '“' + wrong[0][0] + '”: ' + wrong[0][1]
              + (wrong.length > 1 ? ' (and ' + (wrong.length - 1) + ' more)' : ''),
            fields: wrong.map(([n, why]) => ({ name: n, why })),
          });
        }

        /* TWO THINGS WITH THE SAME NAME.
         *
         * cleanServices renames a duplicate ID rather than dropping it, and it
         * is right to: "Add to plan" tracks a service by id, so two rows
         * sharing one would add and remove each other. But renaming the id
         * does nothing about the NAME, so adding a service that already exists
         * quietly produced a second row reading exactly like the first — two
         * "SOP Writing" cards on the public page, one of which the office
         * cannot tell from the other.
         *
         * It is the cleaner's shape that makes this the wrong place for it to
         * be caught: a cleaner returns a value, so its only options are to
         * mangle the row or drop it, and both lose something silently. Here
         * there is somebody to tell. Same reasoning as the price above.
         *
         * Case- and space-insensitive, because "SOP writing" and "SOP  Writing"
         * are the same service to everybody except a string comparison. */
        const byName = new Map();
        const twice = [];
        for (const x of ((value && value.items) || [])) {
          const name = String(x.title || x.name || '').trim().toLowerCase()
            .replace(/\s+/g, ' ');
          if (!name) continue;
          if (byName.has(name)) twice.push(String(x.title || x.name));
          else byName.set(name, true);
        }
        if (twice.length) {
          return json(res, 422, {
            error: 'There is already ' + (key === 'packages' ? 'a package' : 'a service')
              + ' called “' + twice[0] + '”. Two with the same name are '
              + 'indistinguishable on the page and to whoever has to edit one of '
              + 'them later — rename this one, or edit the one that exists.',
            fields: twice.map(n => ({ name: n, why: 'that name is already in use' })),
          });
        }
      }

      /*
       * A GRADE OUTSIDE THE SCALE, AND A RATE THAT IS NOT A NUMBER.
       *
       * Refused here for the same reason the price above is: a cleaner returns
       * a value, so all it can do with a bad one is mangle it or drop it, and
       * both happen without anybody being told. The CGPA field carried
       * min=0 max=10 and saved 88 anyway, which then drove the public finder's
       * grade gate. Worse, a rate typed as letters became NaN and the cleaner's
       * `if (r)` never wrote the key back — so the euro disappeared from the
       * conversion table altogether and euro-priced programmes stopped
       * converting, with a "saved" message on the screen.
       *
       * The standard already exists on the catalogue's own form: "Minimum CGPA
       * has to be between 0 and 10. You entered 99."
       */
      if (key === 'finder') {
        const bad = [];
        for (const [f, label] of [['cgpaFull', 'The full-access CGPA'],
          ['cgpaPartial', 'The partial-access CGPA']]) {
          if (value[f] === undefined || value[f] === null || value[f] === '') continue;
          const raw = String(value[f]).trim();
          const n = Number(raw);
          if (!/^\s*-?\d+(\.\d+)?\s*$/.test(raw) || !Number.isFinite(n)) {
            bad.push([label, '“' + raw.slice(0, 20) + '” is not a number.']);
          } else if (n < 0 || n > 10) {
            bad.push([label, 'has to be between 0 and 10. You entered ' + n
              + '. It is on the 10-point scale.']);
          }
        }
        /*
         * A KEY THAT IS THERE WITH NOTHING IN IT IS NOT A KEY THAT IS ABSENT.
         *
         * This skipped an empty value, and the browser is exactly what sends
         * one: the editor does `Number(whatever was typed)`, which for "abc"
         * is NaN, and JSON.stringify writes NaN as null. So the bad rate
         * arrived as null, was skipped here as "nothing to check", and the
         * cleaner then dropped the currency from the map — the very thing
         * this check was added to prevent, still happening, because the check
         * was written against a string the screen never sends.
         *
         * The first version of this was tested by posting the letters
         * directly, which the server does refuse. What nobody tested was the
         * path a person actually takes.
         */
        const fxIn = (value && value.fx) || {};
        for (const code of Object.keys(fxIn)) {
          const v = fxIn[code];
          const raw = String(v == null ? '' : v).trim();
          const n = Number(raw);
          if (!raw || !/^\s*\d+(\.\d+)?\s*$/.test(raw) || !Number.isFinite(n) || n <= 0) {
            bad.push(['The ' + code + ' rate',
              (raw ? '“' + raw.slice(0, 20) + '” is not a rate. ' : 'is empty. ')
              + 'It is how many rupees one ' + code
              + ' is worth, so it has to be a number above zero.'
              + ' To stop offering ' + code + ' at all, remove the row.']);
          }
        }
        if (bad.length) {
          return json(res, 422, {
            error: bad[0][0] + ' ' + bad[0][1]
              + (bad.length > 1 ? ' (and ' + (bad.length - 1) + ' more)' : ''),
            fields: bad.map(([n, why]) => ({ name: n, why })),
          });
        }
      }

      const saved = content.save(key, value, s.name);
      const count = key === 'finder' ? (saved.bands || []).length
        : key === 'legal' ? Object.keys(saved).length
        : grouped ? saved.items.length : saved.length;

      let moved = 0;
      if (key === 'finder') moved = rebandAll(s.name);

      db.log(s.name, 'home page — ' + key + ' edited',
        count + ' now on the page' + (moved ? ', ' + moved + ' programmes re-banded' : ''));
      return json(res, 200, { saved, count, moved });
    }));

  route('GET', /^\/api\/staff\/content\/(packages|stats|faq|testimonials|services|text)\.(xlsx|csv)$/,
    staffOnly(async (req, res, s, m) => {
      if (!content) return noContent(res);
      const key = m[1];
      const { headers, rows } = content.sheet(key);
      const stamp = new Date().toISOString().slice(0, 10);
      const file = `glovels-${key}-${stamp}.${m[2]}`;
      if (m[2] === 'csv') {
        const body = Buffer.from(SHEET.writeCsv(headers, rows), 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${file}"`,
          'Content-Length': body.length, 'Cache-Control': 'no-store',
        });
        return res.end(body);
      }
      const body = SHEET.writeXlsx(headers, rows, key);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${file}"`,
        'Content-Length': body.length, 'Cache-Control': 'no-store',
      });
      return res.end(body);
    }));

  route('POST', /^\/api\/staff\/content\/(packages|stats|faq|testimonials|services)\/import$/,
    needs('content', async (req, res, s, m) => {
      if (!content) return noContent(res);
      const key = m[1];
      const ct = req.headers['content-type'] || '';
      const bm = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
      if (!bm) return json(res, 400, { error: 'Expected a file upload' });
      const parsed = parseMultipart(await readBody(req), (bm[1] || bm[2]).trim());
      if (!parsed.file) return json(res, 400, { error: 'No file in that upload' });

      const name = String(parsed.file.filename || '').toLowerCase();
      let rows;
      try {
        rows = /\.csv$/.test(name)
          ? SHEET.readCsv(parsed.file.data.toString('utf8'))
          : SHEET.readXlsx(parsed.file.data);
      } catch (e) {
        return json(res, 422, { error: 'Could not read that file: ' + e.message });
      }

      const objects = SHEET.toObjects(rows);
      if (!objects.length) return json(res, 422, { error: 'That sheet has no rows under its header.' });

      let plan;
      try { plan = content.plan(key, objects); }
      catch (e) { return json(res, 422, { error: e.message }); }

      const fields = parsed.fields || {};
      if (!YES(fields.confirm)) {
        return json(res, 200, {
          preview: true,
          counts: {
            total: plan.total, create: plan.create.length,
            kept: plan.kept, removed: plan.removed.length, rejected: plan.rejected.length,
          },
          plan,
          /* Said plainly because it is the one way this differs from the
             catalogue: the sheet is the whole section, not a set of edits to
             it, so anything missing from the sheet comes off the page. */
          note: 'This sheet replaces the whole section. Anything not in it comes off the '
              + 'home page. Nothing has been changed yet.',
        });
      }

      if (!plan.total) {
        return json(res, 422, {
          error: 'Not one row in that sheet could be used, so applying it would empty the '
               + 'section. Nothing has been changed.',
          plan,
        });
      }

      content.apply(key, plan, s.name);
      db.log(s.name, 'home page — ' + key + ' replaced from a sheet',
        plan.total + ' on the page, ' + plan.create.length + ' new, '
        + plan.removed.length + ' removed');
      return json(res, 200, {
        applied: true, total: plan.total, created: plan.create.length,
        removed: plan.removed.length, rejected: plan.rejected.length,
      });
    }));

  /*
   * One line of the page, changed — or put back.
   *
   * Everything that is not a package, a number, an FAQ entry or a testimonial
   * is a line of text with a key, and this is how it moves. An empty value is
   * not an empty line: it means "stop overriding this, go back to what the
   * page says", which is the undo, and there has to be one.
   */
  route('PUT', '/api/staff/content/text', needs('content', async (req, res, s) => {
    if (!content) return noContent(res);
    const b = await readJson(req);

    if (b && b.map && typeof b.map === 'object') {
      const r = content.setTexts(b.map, s.name);
      db.log(s.name, 'home page — wording edited',
        r.changed + ' changed, ' + r.cleared + ' put back');
      return json(res, 200, r);
    }

    let r;
    try { r = content.setText(b.key, b.value, s.name); }
    catch (e) { return json(res, 422, { error: e.message }); }
    db.log(s.name, r.cleared ? 'home page — wording put back' : 'home page — wording edited',
      String(r.current || '').slice(0, 90));
    return json(res, 200, r);
  }));

  route('POST', '/api/staff/content/text/import', needs('content', async (req, res, s) => {
    if (!content) return noContent(res);
    const ct = req.headers['content-type'] || '';
    const bm = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
    if (!bm) return json(res, 400, { error: 'Expected a file upload' });
    const parsed = parseMultipart(await readBody(req), (bm[1] || bm[2]).trim());
    if (!parsed.file) return json(res, 400, { error: 'No file in that upload' });

    const name = String(parsed.file.filename || '').toLowerCase();
    let rows;
    try {
      rows = /\.csv$/.test(name)
        ? SHEET.readCsv(parsed.file.data.toString('utf8'))
        : SHEET.readXlsx(parsed.file.data);
    } catch (e) {
      return json(res, 422, { error: 'Could not read that file: ' + e.message });
    }
    const objects = SHEET.toObjects(rows);
    if (!objects.length) return json(res, 422, { error: 'That sheet has no rows under its header.' });

    const plan = content.planText(objects);
    const fields = parsed.fields || {};
    if (!YES(fields.confirm)) {
      return json(res, 200, {
        preview: true,
        counts: { change: plan.change.length, revert: plan.revert.length,
          rejected: plan.rejected.length, total: plan.total },
        plan,
        note: 'Only rows with something in the "new wording" column do anything. '
            + 'Nothing has been changed yet.',
      });
    }
    if (!plan.total) {
      return json(res, 422, { error: 'Nothing in that sheet changes anything.', plan });
    }
    const r = content.setTexts(plan.map, s.name);
    db.log(s.name, 'home page — wording replaced from a sheet',
      r.changed + ' changed, ' + r.cleared + ' put back');
    return json(res, 200, { applied: true, changed: plan.change.length,
      reverted: plan.revert.length, rejected: plan.rejected.length });
  }));

  /* -------------------------------------------------------- whatsapp hook */
  /*
   * Patch 331: COUNSELLORS' ATTENDANCE — check in, check out, idle check-out
   * after ten minutes, and where and on what each was done. Counsellors only;
   * administrators read the register on Organisation → Attendance. See
   * server/attendance.js for what is kept and what is not.
   */
  route('GET', '/api/staff/attendance/me', staffOnly(async (req, res, s) => {
    if (s.role !== 'counsellor') return json(res, 200, { counsellor: false });
    try { ATTEND.sweep(db); } catch (e) { /* the state still reads */ }
    const off = ATTEND.office(db);
    return json(res, 200, { counsellor: true, today: ATTEND.today(db, s), idleMinutes: ATTEND.IDLE_MS / 60000,
      office: { name: off.name, placeSet: off.lat != null } });
  }));
  route('POST', '/api/staff/attendance/check', staffOnly(async (req, res, s) => {
    if (s.role !== 'counsellor') return json(res, 403, { error: 'Check-in is for counsellors.' });
    const b = await readJson(req);
    const loc = b.loc && typeof b.loc === 'object' ? { lat: b.loc.lat, lng: b.loc.lng, acc: b.loc.acc, denied: !!b.loc.denied } : null;
    const r = ATTEND.check(db, s, String(b.action || ''), { ua: req.headers['user-agent'], ip: clientIp(req), loc });
    if (r.status !== 200) return json(res, r.status, { error: r.error, today: ATTEND.today(db, s) });
    return json(res, 200, { stamp: r.stamp, today: r.today });
  }));
  route('POST', '/api/staff/attendance/beat', staffOnly(async (req, res, s) => {
    if (s.role !== 'counsellor') return json(res, 200, { open: false });
    const b = await readJson(req);
    return json(res, 200, ATTEND.beat(db, s, Number(b.usedAt) || Date.now()));
  }));
  route('GET', '/api/staff/attendance', staffOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const q = url.parse(req.url, true).query || {};
    const month = /^\d{4}-\d{2}$/.test(String(q.month || '')) ? String(q.month) : ATTEND.monthOf(Date.now());
    try { ATTEND.sweep(db); } catch (e) { /* the register still reads */ }
    let cs = [];
    try { cs = (db.staffByRole('counsellor') || []).filter(c => (c.status || 'active') !== 'left'); } catch (e) { cs = []; }
    return json(res, 200, Object.assign(ATTEND.register(db, month, cs), { yourIp: clientIp(req) }));
  }));
  route('GET', '/api/staff/attendance/office', staffOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    return json(res, 200, { office: ATTEND.office(db), yourIp: clientIp(req) });
  }));
  route('PUT', '/api/staff/attendance/office', staffOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const r = ATTEND.setOffice(db, await readJson(req), s, clientIp(req));
    if (r.status !== 200) return json(res, r.status, { error: r.error });
    db.log(s.name, 'set the office for check-in', r.office.name + (r.office.lat != null ? ' · place set' : '') + ' · ' + r.office.ips.length + ' network(s)');
    return json(res, 200, { office: r.office, yourIp: clientIp(req) });
  }));
  { const t = setInterval(() => { try { ATTEND.sweep(db); } catch (e) { /* next minute */ } }, 60000); if (t.unref) t.unref(); }

  /*
   * Patch 328: CONNECTIONS — WhatsApp and Instagram, typed on Organisation →
   * Settings (owner, 27 Nov: "where is it … all connections should go into
   * settings").
   *
   * What is typed there is laid over what the server's environment says, so
   * nothing has to be set on Render. A secret is written, never read back:
   * the screen shows the last four characters. Each card says whether it is
   * connected, when the last message came in, and when Meta last knocked with
   * something that did not verify — the usual sign of a wrong app secret.
   *
   * An Instagram token lasts 60 days. One typed here is renewed by the site a
   * week after it was last renewed, so it never runs out.
   */
  const CONN_KEYS = {
    wa: { token: 'WHATSAPP_TOKEN', phoneId: 'WHATSAPP_PHONE_ID', appSecret: 'WHATSAPP_APP_SECRET', verify: 'WHATSAPP_VERIFY_TOKEN', followup: 'WHATSAPP_FOLLOWUP_TEMPLATE', followupLang: 'WHATSAPP_FOLLOWUP_LANG' },
    ig: { token: 'INSTAGRAM_TOKEN', accountId: 'INSTAGRAM_ACCOUNT_ID', appSecret: 'INSTAGRAM_APP_SECRET', verify: 'INSTAGRAM_VERIFY_TOKEN' },
  };
  const CONN_SECRET = { token: true, appSecret: true };
  const connSaved = () => { let v = null; try { v = db.content('connections'); } catch (e) { v = null; } return v && typeof v === 'object' ? v : {}; };
  const connEnv = (saved, side) => {
    const o = {}, part = (saved && saved[side]) || {};
    Object.keys(CONN_KEYS[side]).forEach(k => { if (part[k]) o[CONN_KEYS[side][k]] = part[k]; });
    return o;
  };
  function connApply() {
    const saved = connSaved();
    try { if (notify && notify.configure) notify.configure(connEnv(saved, 'wa')); } catch (e) { /* the file's settings stand */ }
    try { if (instagram && instagram.configure) instagram.configure(connEnv(saved, 'ig')); } catch (e) { /* the file's settings stand */ }
  }
  connApply();
  const connSeenAll = () => { let v = null; try { v = db.content('connectionsSeen'); } catch (e) { v = null; } return v && typeof v === 'object' ? v : {}; };
  /* Written at most once a minute per kind, so a busy number is not a write per message. */
  const connSeenAt = {};
  function connSeen(kind, detail) {
    const now = Date.now();
    if (connSeenAt[kind] && now - connSeenAt[kind] < 60000) return;
    connSeenAt[kind] = now;
    try { const all = connSeenAll(); all[kind] = { at: new Date(now).toISOString(), detail: String(detail || '').slice(0, 120) }; db.setContent('connectionsSeen', all, 'system'); } catch (e) { /* only a note */ }
  }
  const last4 = v => (v ? '••••' + String(v).slice(-4) : '');
  function connShown(req) {
    const base = baseFor(req);
    const seen = connSeenAll(), saved = connSaved();
    const wa = notify && notify.describe ? notify.describe() : {};
    const ig = instagram && instagram.describe ? instagram.describe() : {};
    const igSaved = saved.ig || {};
    return {
      whatsapp: {
        connected: !!(notify && notify.whatsappReady), verified: !!(notify && notify.webhookReady),
        token: last4(wa.token), phoneId: wa.phoneId || '', appSecret: last4(wa.appSecret), verify: wa.verify || 'glovels',
        from: wa.from || {}, webhook: base + '/api/whatsapp/webhook',
        number: (saved.wa && saved.wa.number) || '', name: (saved.wa && saved.wa.name) || '',
        followup: waFollowUp().name, followupLang: waFollowUp().lang,
        checkOk: saved.wa ? saved.wa.checkOk : undefined, checkSaid: (saved.wa && saved.wa.checkSaid) || '', checkAt: (saved.wa && saved.wa.checkAt) || null,
        lastIn: seen.waIn || null, lastBad: seen.waBad || null, lastHello: seen.waHello || null,
      },
      instagram: {
        connected: !!(instagram && instagram.ready), verified: !!(instagram && instagram.webhookReady),
        token: last4(ig.token), accountId: ig.accountId || '', appSecret: last4(ig.appSecret), verify: ig.verify || 'glovels',
        from: ig.from || {}, webhook: base + '/api/instagram/webhook',
        checkOk: saved.ig ? igSaved.checkOk : undefined, checkSaid: igSaved.checkSaid || '', checkAt: igSaved.checkAt || null,
        username: igSaved.username || '', expiresAt: igSaved.expiresAt || null, renewedAt: igSaved.renewedAt || null, renewError: igSaved.renewError || '',
        lastIn: seen.igIn || null, lastBad: seen.igBad || null, lastHello: seen.igHello || null,
      },
      fast2sms: (() => {
        const f = saved.f2 || {};
        return { on: !!f.urlKey, webhook: f.urlKey ? base + '/api/whatsapp/fast2sms?k=' + f.urlKey : '', template: F2S.TEMPLATE,
          secret: last4(f.secret), apiKey: last4(f.apiKey), numberId: f.numberId || '', display: f.display || '',
          lastIn: seen.f2In || null, lastBad: seen.f2Bad || null };
      })(),
      by: saved.by || '', at: saved.at || null,
    };
  }
  route('GET', '/api/staff/connections', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    return json(res, 200, connShown(req));
  }));
  route('PUT', '/api/staff/connections', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const b = await readJson(req);
    if (b.side === 'fast2sms') {
      const all = connSaved();
      const f = Object.assign({}, all.f2 || {});
      if (b.turnOn || b.newKey) f.urlKey = F2S.newKey();
      if (b.turnOff) { delete f.urlKey; }
      for (const k of ['secret', 'apiKey']) {
        if (b[k] === undefined) continue;
        const v = String(b[k] == null ? '' : b[k]).trim();
        if (!v || /^\u2022+/.test(v)) continue;
        if (v.toLowerCase() === 'remove') { delete f[k]; continue; }
        if (/\s/.test(v)) return json(res, 422, { error: 'There is a space in what was pasted. Paste it again without spaces.' });
        f[k] = v.slice(0, 200);
      }
      all.f2 = f; all.by = s.name || s.email; all.at = new Date().toISOString();
      db.setContent('connections', all, s.name || s.email);
      db.log(s.name || s.email, 'Fast2SMS connection saved', f.urlKey ? 'on' : 'off');
      return json(res, 200, connShown(req));
    }
    const side = b.side === 'instagram' ? 'ig' : b.side === 'whatsapp' ? 'wa' : '';
    if (!side) return json(res, 400, { error: 'Say which: whatsapp or instagram.' });
    const saved = connSaved();
    const was = Object.assign({}, saved[side] || {});
    const next = Object.assign({}, was);
    for (const k of Object.keys(CONN_KEYS[side])) {
      if (b[k] === undefined) continue;
      let v = String(b[k] == null ? '' : b[k]).trim();
      if (/^\u2022+/.test(v)) continue;                    /* the masked value shown back: unchanged */
      if (v.toLowerCase() === 'remove') { delete next[k]; continue; }
      if (!v && CONN_SECRET[k]) continue;                  /* an empty secret box keeps the secret */
      if (!v) { delete next[k]; continue; }
      if ((k === 'phoneId' || k === 'accountId') && !/^\d{5,30}$/.test(v)) {
        return json(res, 422, { error: (k === 'phoneId' ? 'The phone number ID' : 'The Instagram account ID') + ' is a long number \u2014 digits only. It is not the phone number itself.', field: k });
      }
      if (/\s/.test(v)) return json(res, 422, { error: 'There is a space in what was pasted. Paste it again without spaces.', field: k });
      next[k] = v.slice(0, 600);
    }
    /* a new Instagram token: it is renewed from now */
    if (side === 'ig' && next.token !== was.token) { delete next.expiresAt; delete next.renewedAt; delete next.renewError; delete next.username; next.typedAt = new Date().toISOString(); }
    saved[side] = next;
    saved.by = s.name || s.email; saved.at = new Date().toISOString();
    db.setContent('connections', saved, s.name || s.email);
    connApply();
    /* Ask Meta whether what was typed works, and say so. */
    let check = { ok: false, said: '' };
    try {
      if (side === 'wa' && notify && notify.whatsappReady) {
        const r = await notify.check();
        check = { ok: true, said: [r.display_phone_number, r.verified_name].filter(Boolean).join(' · ') };
        saved.wa = Object.assign({}, saved.wa, { number: r.display_phone_number || '', name: r.verified_name || '' });
        db.setContent('connections', saved, s.name || s.email);
      } else if (side === 'ig' && instagram && instagram.ready) {
        const r = await instagram.me();
        check = { ok: true, said: r.username ? '@' + r.username : (r.name || 'connected') };
        saved.ig = Object.assign({}, saved.ig, { username: r.username || '' });
        db.setContent('connections', saved, s.name || s.email);
      } else check = { ok: false, said: side === 'wa' ? 'Needs the access token and the phone number ID to send.' : 'Needs the access token and the account ID to reply.' };
    } catch (e) { check = { ok: false, said: String((e && e.message) || e).replace(/access_token=[^&\s"]+/g, 'access_token=…').slice(0, 240) }; }
    /* remembered, so the card says whether it worked the last time anybody checked */
    saved[side] = Object.assign({}, saved[side], { checkOk: !!check.ok, checkSaid: check.said, checkAt: new Date().toISOString() });
    db.setContent('connections', saved, s.name || s.email);
    db.log(s.name || s.email, (side === 'wa' ? 'WhatsApp' : 'Instagram') + ' connection saved', check.ok ? 'works: ' + check.said : 'not working yet');
    return json(res, 200, Object.assign(connShown(req), { check }));
  }));
  /* Instagram: renew a token typed here a week after it was last renewed. */
  async function igRenew(force) {
    const saved = connSaved(), ig = saved.ig || {};
    if (!ig.token || !instagram || !instagram.refresh) return { ok: false, said: 'No Instagram token typed on Settings.' };
    const since = Date.parse(ig.renewedAt || ig.typedAt || 0) || 0;
    if (!force && Date.now() - since < 7 * 86400000) return { ok: true, said: 'not due' };
    try {
      const r = await instagram.refresh(ig.token);
      if (!r.access_token) throw new Error('Instagram gave no new token back.');
      saved.ig = Object.assign({}, ig, { token: r.access_token, renewedAt: new Date().toISOString(), renewError: '',
        expiresAt: r.expires_in ? new Date(Date.now() + Number(r.expires_in) * 1000).toISOString() : ig.expiresAt || null });
      db.setContent('connections', saved, 'system');
      connApply();
      db.log('system', 'Instagram token renewed', 'good for ' + Math.round(Number(r.expires_in || 0) / 86400) + ' days');
      return { ok: true, said: 'renewed' };
    } catch (e) {
      saved.ig = Object.assign({}, ig, { renewError: String((e && e.message) || e).replace(/access_token=[^&\s"]+/g, 'access_token=…').slice(0, 240), renewTriedAt: new Date().toISOString() });
      try { db.setContent('connections', saved, 'system'); } catch (x) { /* noted in the log */ }
      return { ok: false, said: saved.ig.renewError };
    }
  }
  { const t = setInterval(() => { igRenew(false).catch(() => {}); }, 6 * 3600000); if (t.unref) t.unref(); }
  route('POST', '/api/staff/connections/instagram/renew', caseworkOnly(async (req, res, s) => {
    if (s.role !== 'admin') return json(res, 403, { error: 'Admins only' });
    const r = await igRenew(true);
    return json(res, r.ok ? 200 : 502, Object.assign(connShown(req), { check: r }));
  }));

  /* Meta verifies a webhook by asking for it with a challenge, then POSTs
     messages to the same URL. Both only work once the site is on a public
     HTTPS address — a laptop cannot receive either. */
  route('GET', '/api/whatsapp/webhook', async (req, res) => {
    const q = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
    const v = notify.verifyWebhook(q);
    if (!v.ok) return json(res, 403, { error: 'Verification failed' });
    connSeen('waHello', 'Meta checked the address');
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(String(v.challenge || ''));
    return true;
  }, { open: true });

  /*
   * Signed by Meta over the raw bytes, like Razorpay's. This route writes
   * messages into student conversations AS A COUNSELLOR — matched on the last
   * ten digits of the sender's number, which are on the website — so an
   * unverified body was a way for anybody to put words in a counsellor's
   * mouth. Refused outright when there is no secret to verify with.
   */
  /*
   * Patch 325: WHATSAPP CHATS ARE LEADS (owner, 27 Nov: "we are getting leads
   * in WhatsApp … I want leads to be automated from WhatsApp … chats from
   * WhatsApp").
   *
   * A message to the business number from somebody who is not on the staff:
   *   - becomes a conversation on the Website chat screen, marked WhatsApp,
   *     one per number (token "wa:<number>"), the newest message first in
   *     the list and "Needs a reply" until somebody answers;
   *   - the first time (or when that person's last lead is finished), files a
   *     lead in Leads with source WhatsApp, their WhatsApp name and number,
   *     and what they wrote — through the same rules a website enquiry goes
   *     through, so the same person on WhatsApp and on the form is one lead,
   *     and the owner, the SLA clock and the alerts work as for any lead;
   *   - a reply typed on that screen goes back to them on WhatsApp.
   * A message the office sent from the WhatsApp app on the same number comes
   * in as an echo and is shown as the office's reply, so the conversation on
   * the screen is the whole conversation.
   */
  const waSeen = new Set();
  /* Patch 333: which of the two WhatsApp numbers a chat belongs to:
     'cloud' (the number connected directly — +91 78393 99999) or 'f2' (the
     WhatsApp Business app number through Fast2SMS — +91 70933 14089). A
     reply goes back out the way the last message came in. */
  function waViaOf(chatId) {
    let v = null; try { v = db.content('waVia'); } catch (e) { v = null; }
    return (v && v[String(chatId)]) || ((notify && notify.whatsappReady) ? 'cloud' : 'f2');
  }
  function setWaVia(chatId, via) {
    let v = null; try { v = db.content('waVia'); } catch (e) { v = null; }
    v = v && typeof v === 'object' ? v : {};
    if (v[String(chatId)] === via) return;
    v[String(chatId)] = via; db.setContent('waVia', v, 'system');
  }
  /* The approved follow-up message (WhatsApp Manager → message templates). */
  function waFollowUp() {
    const w = (connSaved().wa || {});
    return { name: String(w.followup || process.env.WHATSAPP_FOLLOWUP_TEMPLATE || '').trim(), lang: String(w.followupLang || process.env.WHATSAPP_FOLLOWUP_LANG || 'en').trim() };
  }
  /* A photo, document or voice note from a student on the direct number:
     fetched from Meta with the token and kept with the chat's files. */
  const waFileDir = path.join(uploadDir, 'whatsapp');
  const WA_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf', 'audio/ogg': '.ogg', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'video/mp4': '.mp4', 'video/3gpp': '.3gp',
    'application/msword': '.doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx', 'application/vnd.ms-excel': '.xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx', 'text/plain': '.txt' };
  function waKeepFile(data, mime, original) {
    fs.mkdirSync(waFileDir, { recursive: true });
    /* Patch 339: an extension the file route can serve — lower case, 1–6 characters. */
    let own = path.extname(String(original || '')).toLowerCase();
    if (!/^\.[a-z0-9]{1,6}$/.test(own)) own = '.bin';
    const ext = WA_EXT[String(mime).split(';')[0].trim().toLowerCase()] || own;
    const name = Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex') + ext;
    fs.writeFileSync(path.join(waFileDir, name), data);
    return name;
  }
  /* Patch 339: when an account is deleted, the files of its WhatsApp
     conversations go from the disk, and the chats' "which number" notes. */
  function eraseChatLeftovers(gone) {
    ((gone && gone.chatFiles) || []).forEach(n => {
      if (!/^[a-z0-9]+-[a-f0-9]{12}\.[a-z0-9]{1,6}$/.test(n)) return;
      try { fs.rmSync(path.join(waFileDir, n), { force: true }); } catch (e) { /* already gone */ }
    });
    const ids = (gone && gone.chatIds) || [];
    if (!ids.length) return;
    try {
      const v = db.content('waVia');
      if (v && typeof v === 'object' && ids.some(i => v[String(i)])) { ids.forEach(i => { delete v[String(i)]; }); db.setContent('waVia', v, 'system'); }
    } catch (e) { /* nothing noted */ }
  }
  /* The marker a chat line carries for a file: [[file:<name>|<mime>|<original>]]. */
  const waFileMark = (name, mime, original) => '[[file:' + name + '|' + String(mime || '').split(';')[0] + '|' + String(original || '').replace(/[|\]\[]/g, ' ').slice(0, 80) + ']]';
  const waToken = num => 'wa:' + String(num || '').replace(/\D+/g, '');
  const isWaChat = c => !!c && String(c.token || '').indexOf('wa:') === 0;
  function waInbound(m) {
    const num = String(m.from || '').replace(/\D+/g, '');
    if (num.length < 8) return;
    const token = waToken(num);
    let c = db.chatByToken(token);
    const fresh = !c;
    const pretty = '+' + num;
    if (!c) c = db.createChat(token, { name: m.name || pretty, phone: pretty, email: '', page: 'WhatsApp' });
    if (m.echo) {
      db.addChatMessage(c.id, 'them', m.text.slice(0, 2000), 'WhatsApp app');
      live.toAllStaff('chat', { id: c.id, kind: 'replied', at: new Date().toISOString() });
      return;
    }
    /* last time a message from them came in: the 24-hour window for replies starts again */
    waLastIn.set(c.id, Date.now());
    if (m.via) { try { setWaVia(c.id, m.via); } catch (e) { /* the default stands */ } }
    /* duplicates that came after a restart: the same words from them a moment ago */
    const prev = db.chatMessages(c.id).slice(-1)[0];
    if (prev && prev.sender === 'me' && prev.body === m.text.slice(0, 2000) && Date.now() - Date.parse(prev.created_at) < 10 * 60000) return;
    if (c.status !== 'open') db.setChatStatus(c.id, 'open');
    if (m.name && (c.name === pretty || !c.name)) { try { c = db.setChatName(c.id, m.name) || c; } catch (e) { /* the number stands for the name */ } }
    db.addChatMessage(c.id, 'me', m.text.slice(0, 2000), c.name || m.name || pretty);
    /* the lead: filed the first time, and again only when their last one is finished */
    let lead = null;
    try { lead = leadForChat(c); } catch (e) { lead = null; }
    if (!lead) {
      try {
        /* Patch 333: a chat started from a Meta ad says so, with the ad's headline. */
        const ad = m.referral;
        lead = db.fileEnquiry({
          name: m.name || pretty, phone: pretty, email: '', destination: '', consent: 'whatsapp',
          sourcePage: ad ? 'Meta ad \u2192 WhatsApp' : 'WhatsApp', source: 'whatsapp',
          campaign: ad ? ('Meta ad' + (ad.headline ? ': ' + ad.headline : '')).slice(0, 120) : '', referrer: ad && ad.url ? ad.url : '',
          note: ((ad ? 'Came from a Meta ad' + (ad.headline ? ' \u201c' + ad.headline + '\u201d' : '') + (ad.url ? ' (' + ad.url + ')' : '') + '. ' : '') + 'WhatsApp: \u201c' + m.text + '\u201d').slice(0, 2000),
        });
      } catch (e) { lead = null; }
      if (lead && lead.id) { try { db.setChatLead(c.id, lead.id); } catch (e) { /* found by number anyway */ } }
      leadArrived({ kind: 'chat', row: lead && lead.id ? lead : null, chatId: c.id, name: m.name || pretty });
      live.toAllStaff('chat', { id: c.id, name: m.name || pretty, at: new Date().toISOString(), kind: 'started' });
      try { db.log('WhatsApp', fresh ? 'new WhatsApp lead' : 'WhatsApp lead again', (m.name || 'unknown name') + ' (\u2026' + num.slice(-4) + ')'); } catch (e) { /* filed */ }
    } else {
      live.toAllStaff('chat', { id: c.id, kind: 'message', at: new Date().toISOString() });
    }
  }
  const waLastIn = new Map();

  /* Patch 325: INSTAGRAM DIRECT MESSAGES ARE LEADS TOO — the same as
     WhatsApp: a conversation on the Website chat screen marked Instagram,
     and a lead with source Instagram the first time (and again when their
     lead is finished). Instagram gives no phone or email, so the lead is
     tied to the conversation and is named with their Instagram name and
     @username; the counsellor asks for a number in the chat. */
  const igSeen = new Set();
  const isIgChat = c => !!c && String(c.token || '').indexOf('ig:') === 0;
  async function igInbound(m) {
    const them = String(m.them || '').replace(/[^0-9A-Za-z_-]/g, '');
    if (!them) return;
    const token = 'ig:' + them;
    let c = db.chatByToken(token);
    if (m.echo) {
      if (!c) return;   /* the office starting a conversation is not a lead */
      const prev = db.chatMessages(c.id).slice(-1)[0];
      if (prev && prev.sender === 'them' && prev.body === m.text) return;   /* sent from here: already on the screen */
      db.addChatMessage(c.id, 'them', m.text, 'Instagram app');
      live.toAllStaff('chat', { id: c.id, kind: 'replied', at: new Date().toISOString() });
      return;
    }
    if (!c) {
      const p = await instagram.profile(them);
      const label = p.name ? p.name + (p.username ? ' (@' + p.username + ')' : '') : p.username ? '@' + p.username : 'Instagram user \u2026' + them.slice(-4);
      c = db.chatByToken(token) || db.createChat(token, { name: label, phone: '', email: '', page: 'Instagram' + (p.username ? ' @' + p.username : '') });
    }
    if (c.status !== 'open') db.setChatStatus(c.id, 'open');
    db.addChatMessage(c.id, 'me', m.text, c.name);
    let lead = null;
    try { lead = leadForChat(c); } catch (e) { lead = null; }
    if (!lead) {
      try {
        lead = db.addEnquiry({ name: c.name, phone: '', email: '', destination: '', consent: 'instagram', sourcePage: c.page || 'Instagram',
          source: 'instagram', campaign: '', referrer: '', note: ('Instagram: \u201c' + m.text + '\u201d').slice(0, 2000) });
      } catch (e) { lead = null; }
      if (lead && lead.id) { try { db.setChatLead(c.id, lead.id); } catch (e) { /* the chat stands */ } }
      leadArrived({ kind: 'chat', row: lead && lead.id ? lead : null, chatId: c.id, name: c.name });
      live.toAllStaff('chat', { id: c.id, name: c.name, at: new Date().toISOString(), kind: 'started' });
      try { db.log('Instagram', 'new Instagram lead', c.name); } catch (e) { /* filed */ }
    } else {
      live.toAllStaff('chat', { id: c.id, kind: 'message', at: new Date().toISOString() });
    }
  }
  route('GET', '/api/instagram/webhook', async (req, res) => {
    const q = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
    const v = instagram ? instagram.verifyWebhook(q) : { ok: false };
    if (!v.ok) return json(res, 403, { error: 'Verification failed' });
    connSeen('igHello', 'Meta checked the address');
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(String(v.challenge || ''));
    return true;
  }, { open: true });
  route('POST', '/api/instagram/webhook', async (req, res) => {
    const raw = await readRaw(req);
    if (!instagram || !instagram.webhookReady) return json(res, 503, { error: 'No INSTAGRAM_APP_SECRET is configured, so messages cannot be verified.' });
    if (!instagram.verifySignature(raw, req.headers['x-hub-signature-256'])) {
      db.log('system', 'Instagram webhook refused', 'signature did not verify');
      connSeen('igBad', 'signature did not verify — check the Instagram app secret');
      return json(res, 403, { error: 'Signature did not verify.' });
    }
    let b = {};
    try { b = JSON.parse(raw.toString('utf8') || '{}'); } catch (e) { b = {}; }
    const igMsgs = instagram.parse(b);
    if (igMsgs.some(m => !m.echo)) connSeen('igIn', 'a message came in');
    for (const m of igMsgs) {
      if (m.id) { if (igSeen.has(m.id)) continue; igSeen.add(m.id); if (igSeen.size > 5000) igSeen.delete(igSeen.values().next().value); }
      try { await igInbound(m); } catch (e) { console.log('  instagram \u2717 could not file a message: ' + ((e && e.message) || e)); }
    }
    return json(res, 200, { ok: true });
  }, { open: true });

  /* Patch 332: WhatsApp through Fast2SMS (coexistence) — the business number
     stays in the WhatsApp Business app; Fast2SMS posts each received message
     here. See server/fast2sms.js. */
  const f2Cfg = () => {
    const c = connSaved().f2 || {};
    return { urlKey: String(c.urlKey || ''), secret: String(c.secret || ''), apiKey: String(c.apiKey || ''),
      numberId: String(c.numberId || ''), display: String(c.display || ''), host: process.env.FAST2SMS_HOST || '' };
  };
  route('POST', '/api/whatsapp/fast2sms', async (req, res) => {
    const raw = await readRaw(req);
    const cfg = f2Cfg();
    const k = String((url.parse(req.url, true).query || {}).k || '');
    if (!cfg.urlKey || !F2S.same(k, cfg.urlKey)) {
      connSeen('f2Bad', 'a post came with the wrong address key');
      return json(res, 403, { error: 'Not this address.' });
    }
    if (cfg.secret && !F2S.same(req.headers['webhook_secret_key'] || req.headers['webhook-secret-key'], cfg.secret)) {
      connSeen('f2Bad', 'the webhook secret key did not match \u2014 check it on the card');
      db.log('system', 'Fast2SMS webhook refused', 'secret key did not match');
      return json(res, 403, { error: 'Secret did not match.' });
    }
    const msgs = F2S.parse(F2S.readBody(raw, req.headers['content-type']));
    if (msgs.length) connSeen('f2In', 'a message came in');
    msgs.forEach(m => {
      if (m.id) { if (waSeen.has(m.id)) return; waSeen.add(m.id); if (waSeen.size > 5000) waSeen.delete(waSeen.values().next().value); }
      /* the number Fast2SMS sends from, learned the first time */
      if ((m.numberId && m.numberId !== cfg.numberId) || (m.display && m.display !== cfg.display)) {
        try { const all = connSaved(); all.f2 = Object.assign({}, all.f2 || {}, m.numberId ? { numberId: m.numberId } : {}, m.display ? { display: m.display } : {}); db.setContent('connections', all, 'system'); } catch (e) { /* next one */ }
      }
      m.via = 'f2';
      try { waInbound(m); } catch (e) { console.log('  fast2sms ✗ could not file a message from ' + String(m.from).slice(-4) + ': ' + ((e && e.message) || e)); }
    });
    /* Anything else Fast2SMS sends (delivery reports) is accepted and ignored. */
    return json(res, 200, { ok: true, filed: msgs.length });
  }, { open: true });

  route('POST', '/api/whatsapp/webhook', async (req, res) => {
    const raw = await readRaw(req);
    if (!notify.webhookReady) {
      return json(res, 503, { error: 'No WHATSAPP_APP_SECRET is configured, so replies cannot be verified.' });
    }
    if (!notify.verifySignature(raw, req.headers['x-hub-signature-256'])) {
      db.log('system', 'WhatsApp webhook refused', 'signature did not verify');
      connSeen('waBad', 'signature did not verify — check the WhatsApp app secret');
      return json(res, 403, { error: 'Signature did not verify.' });
    }
    let b = {};
    try { b = JSON.parse(raw.toString('utf8') || '{}'); } catch (e) { b = {}; }
    const waMsgs = notify.parseWebhook(b);
    if (waMsgs.some(m => !m.echo)) connSeen('waIn', 'a message came in');
    waMsgs.forEach(m => {
      /* Patch 325: the same message twice (Meta retries) is filed once. */
      if (m.id) { if (waSeen.has(m.id)) return; waSeen.add(m.id); if (waSeen.size > 5000) waSeen.delete(waSeen.values().next().value); }
      /* A counsellor replying from their phone: match the sender's number to a
         staff account, and put the reply on the student they last spoke to. */
      const staff = m.echo ? null : db.staffByRole('counsellor').concat(db.staffByRole('admin'))
        .find(c => String(c.phone || '').replace(/\D+/g, '').endsWith(String(m.from).slice(-10)));
      /* Anybody else is a WhatsApp chat — and, the first time, a lead. */
      if (!staff) {
        const file = () => { try { waInbound(m); } catch (e) { console.log('  whatsapp ✗ could not file a message from ' + String(m.from).slice(-4) + ': ' + ((e && e.message) || e)); } };
        /* Patch 333: the file itself, fetched now; if Meta is slow the line
           still goes in, saying what it was. */
        if (m.media && notify.fetchMedia) {
          Promise.race([notify.fetchMedia(m.media.id), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 12000))])
            .then(got => { const n = waKeepFile(got.data, got.mime || m.media.mime, m.media.filename); m.text = m.text + '\n' + waFileMark(n, got.mime || m.media.mime, m.media.filename || m.media.kind); })
            .catch(() => { /* the placeholder stands */ })
            .then(file);
        } else file();
        return;
      }
      const mine = db.staffStudents(staff);
      const newest = mine
        .map(st => ({ st, last: db.lastMessage(st.id) }))
        .filter(x => x.last)
        .sort((a, b) => (a.last.created_at < b.last.created_at ? 1 : -1))[0];
      if (!newest) return;
      db.addMessage(newest.st.id, 'them', m.text, '');
      const msgs = db.getMessages(newest.st.id);
      const last = msgs[msgs.length - 1];
      live.toStudent(newest.st.id, 'message',
        { studentId: newest.st.id, msg: { who: 'them', t: last.body, file: '', at: last.created_at } });
    });
    return json(res, 200, { ok: true });
  }, { open: true });

  /* ---------------------------------------------------------------- blog */
  /*
   * Writing and publishing, without a developer.
   *
   * The six posts on the site today are static HTML files with a headline, a
   * lead paragraph and a note to ourselves where the article should be. The
   * office cannot write a seventh, cannot finish any of the six, and cannot
   * correct a fee that changed — the only route is a text editor and a deploy.
   *
   * The SEO fields sit on the same form as the words, because that is the only
   * way they get filled in. A separate "SEO settings" screen is a screen
   * nobody opens.
   */

  /* The original page for a slug, if it is still there. Read from disk rather
     than remembered, because that file is what the public actually gets. */
  /* An original page whose full article is published is redirected to it,
     not on the site any more (round 30 Sep, issue 4). Same list as serve.js. */
  const REPLACED = { 'expatrio-vs-fintiba-blocked-account': 'expatrio-vs-fintiba-blocked-account-comparison-2027',
    'german-universities-free-applications': 'german-public-universities-with-free-applications-no-uni-assist-or-vpd',
    'german-universities-moi-instead-of-ielts': 'german-public-universities-accepting-moi-without-ielts',
    'german-universities-lower-cgpa': 'german-public-universities-low-cgpa' };
  const replaced = sl => { const t = REPLACED[sl]; const q = t && db.postBySlug(t); return !!(q && q.status === 'published'); };
  const onDisk = slug => {
    if (replaced(String(slug))) return false;
    try {
      return fs.existsSync(path.join(__dirname, '..', 'post', String(slug) + '.html'));
    } catch (e) { return false; }
  };

  const postShape = (p, full) => {
    const o = {
      id: p.id, slug: p.slug, title: p.title,
      excerpt: p.excerpt || '', tag: p.tag || '', author: p.author || '',
      status: p.status, readMins: p.read_mins || 0,
      publishedAt: p.published_at || '', updatedAt: p.updated_at,
      modifiedAt: p.modified_at || '',
      updatedBy: p.updated_by || '', cover: p.cover || '',
      metaTitle: p.meta_title || '', metaDesc: p.meta_desc || '',
      keywords: p.keywords || '', ogImage: p.og_image || '',
      related: p.related || '',
      /* Whether this "draft" is nonetheless readable by the public, because
         the page it replaces is still on disk and still served.
         
         The blog index deliberately keeps the six pages that were on
         glovels.com before this screen existed, serving from their files until
         a written post replaces each one — dropping them the day the database
         took over would have taken six live pages off the site. That is right,
         and the office screen did not know about it: the tile said 5 DRAFTS
         while all five were readable at their address, and the admin believed
         nothing was published. */
      onDisk: !!onDisk(p.slug) && p.status !== 'published' && p.status !== 'archived',
      words: p.words != null && (p.body == null || String(p.body).length >= 900) ? Number(p.words) || 0
        : String(p.body || '').trim().split(/\s+/).filter(Boolean).length,
    };
    if (full) { o.body = p.body || ''; o.html = PROSE.render(p.body); }
    return o;
  };

  /* What a visitor may read. Published, and with something in it — a post with
     an empty body is a headline with a URL, which is worse than no post. */
  route('GET', '/api/posts', async (req, res) => {
    /* A page of them (?page=&per=, 50 by default) — the list is walked, not
       downloaded whole. */
    const qs = url.parse(req.url, true).query;
    const pg = db.livePostsPage(qs.page, qs.per || 50);
    /* Round 169 (WEB-20.2): who last edited a post is the office's business —
       a staff name is not published. */
    return json(res, 200, { posts: pg.rows.map(p => { const o = postShape(p, false); delete o.updatedBy; return o; }),
      total: pg.total, page: pg.page, per: pg.per });
  }, { open: true });

  route('GET', /^\/api\/posts\/([a-z0-9-]{1,90})$/, async (req, res, s, m) => {
    const p = db.postBySlug(m[1]);
    /* A draft is readable by the person writing it and by nobody else, which
       is what makes Preview honest — it is the same renderer and the same
       route, so what they see is what gets published. */
    const staff = me(req);
    const mayPreview = staff && staff.role !== 'student';
    if (!p || (p.status !== 'published' && !mayPreview)) {
      return json(res, 404, { error: 'No such post' });
    }
    const shaped = postShape(p, true);
    if (!mayPreview) delete shaped.updatedBy;
    return json(res, 200, { post: shaped, draft: p.status !== 'published' });
  }, { open: true, soft: true });

  /* ---- and the side that writes them ---- */

  route('GET', '/api/staff/posts', needs('content', async (req, res) => {
    /* The office's list, a page at a time with a search — ?q= over the
       headline, address, topic and author; ?status=published|draft; ?page=,
       ?per= (100). The four tiles are counted by the database over everything. */
    const qs = url.parse(req.url, true).query;
    const pg = db.postsPage({ q: qs.q, status: qs.status === 'published' ? 'published' : qs.status === 'archived' ? 'archived' : qs.status ? 'draft' : '',
      page: qs.page, per: qs.per || 100 });
    const stats = db.postStats();
    /* A draft whose original page is still on disk is on the site (see
       onDisk above) — counted from the handful of files, not from every
       draft. */
    let files = [];
    try { files = fs.readdirSync(path.join(__dirname, '..', 'post')).filter(f => f.endsWith('.html') && !f.startsWith('_')); } catch (e) {}
    const stillUp = files.map(f => db.postBySlug(f.slice(0, -5))).filter(p => p && p.status !== 'published' && p.status !== 'archived' && !replaced(p.slug)).length;
    stats.live += stillUp; stats.draft -= stillUp;
    return json(res, 200, { posts: pg.rows.map(p => postShape(p, false)),
      total: pg.total, page: pg.page, per: pg.per, stats });
  }));

  route('GET', /^\/api\/staff\/post\/(\d+)$/, needs('content', async (req, res, s, m) => {
    const p = db.postById(Number(m[1]));
    if (!p) return json(res, 404, { error: 'No such post' });
    return json(res, 200, { post: postShape(p, true) });
  }));

  /* One shape for save and for publish: the status is a field on the form, not
     a different endpoint, so "publish" cannot mean something the save did not
     see. */
  const readPost = async (req, s, existing) => {
    const b = await readJson(req);
    const title = String(b.title || '').trim().slice(0, 180);
    const body = String(b.body || '');
    const wants = b.status === 'published' ? 'published' : 'draft';

    if (!title) return { error: 'A post needs a headline.' };
    if (wants === 'published' && !body.trim()) {
      return { error: 'There is nothing in the body. A published post with no words is a '
        + 'headline with a URL on it.' };
    }

    /* A date the writer typed, as a date and nothing else. Anything we cannot
       read is ignored rather than stored, because a published_at of "soon"
       becomes an Invalid Date in every head tag on the page. */
    const stated = (() => {
      const raw = String(b.publishedAt || '').trim();
      if (!raw) return '';
      const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw + 'T09:00:00Z' : raw);
      return isNaN(d) ? '' : d.toISOString();
    })();
    /* A date this box takes is a date in the PAST. It is there to back-date a
       guide finished in March and published in April; the site does not hold a
       post back until a date, so 14-10-2030 went live the moment it was saved
       and then told every reader and Google that it was written four years
       from now. Refused rather than quietly corrected — the writer meant
       something by that date and only they know what. */
    /* Patch 160 (D22): a future date is ACCEPTED, and one more than a year
       ahead comes back with a warning beside the saved post rather than a
       refusal — the writer meant something by it, and the screen can say so
       without standing in the way of the save. */
    let warning = '';
    if (stated) {
      const yearAhead = new Date(); yearAhead.setFullYear(yearAhead.getFullYear() + 1);
      if (new Date(stated) > yearAhead) warning = 'Publish date is more than a year ahead';
    }

    /* Round 178 (B5): the address is stored apart from the headline. Editing
       the headline of an existing post NEVER moves it — only a different
       address typed into the Address box does, and that is a deliberate act
       (a published post's old address then 301s to the new one). */
    let slug = existing
      ? (b.slug && PROSE.slugify(b.slug) && PROSE.slugify(b.slug) !== existing.slug ? PROSE.slugify(b.slug) : existing.slug)
      : PROSE.slugify(b.slug || title);
    const clash = db.postBySlug(slug);
    if (clash && (!existing || clash.id !== existing.id)) {
      /* Two posts cannot share an address. Rather than refuse and make somebody
         invent one, take the next one along. */
      let n = 2;
      while (db.postBySlug(slug + '-' + n)) n++;
      slug = slug + '-' + n;
    }

    /* 500 characters, and cut at 500 rather than refused — a writer who has
       typed 520 wants the first 500, not an error and a paragraph to count by
       hand. The number is the counsellors': "excerpt, 500 characters". */
    const excerpt = String(b.excerpt || '').trim().slice(0, 500)
      || PROSE.summarise(body, 200);

    /* Related posts, as slugs. Only ones that exist and never itself: a
       related link to a post that was never written is a 404 with a byline. */
    const related = String(b.related || '').split(/[,\s]+/)
      .map(x => PROSE.slugify(x)).filter(Boolean)
      .filter((x, i, a) => a.indexOf(x) === i && x !== slug && !!db.postBySlug(x))
      .slice(0, 6).join(',');
    return {
      warning,
      post: {
        slug, title, body, excerpt,
        cover: String(b.cover || '').trim().slice(0, 400),
        author: String(b.author || s.name || '').trim().slice(0, 90),
        /* Patch 283: up to six tags, comma-separated; the first is the section. */
        tag: [...new Set(String(b.tag || '').split(',').map(x => x.replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean))].slice(0, 6).join(', '),
        status: wants,
        /* Empty is not a mistake to refuse — it is the common case, and the
           right answer is the headline and the first two sentences rather than
           an empty <title> or a description Google writes for us. */
        metaTitle: String(b.metaTitle || '').trim().slice(0, 200),
        metaDesc: String(b.metaDesc || '').trim().slice(0, 320),
        keywords: String(b.keywords || '').split(',').map(x => x.trim())
          .filter(Boolean).slice(0, 25).join(', '),
        ogImage: String(b.ogImage || '').trim().slice(0, 400),
        related,
        readMins: PROSE.readingMinutes(body),
        /* The date the office states wins over the day the button was pressed:
           a guide finished in March and published in April is dated March if
           that is what the writer says, and back-dating a post that was
           written earlier is a normal thing to want. Kept once set, so a
           correction does not silently move the publication date — that is
           what "updated on" is for. */
        /* Round 178 (B5): FIXED after the first publish. Once a post has been
           live, its datePublished is what Google holds and it is not moved by
           the editor. A draft keeps the exact stored timestamp (a Wix import's
           to the second) when the date box still shows the same day. */
        publishedAt: (existing && existing.status === 'published' && existing.published_at)
          ? existing.published_at
          : (() => {
            const kept = existing && existing.published_at;
            const sameDayAsKept = kept && stated && Math.abs(new Date(stated) - new Date(kept)) < 36 * 3600 * 1000
              && /^\d{4}-\d{2}-\d{2}$/.test(String(b.publishedAt || '').trim());
            const chosen = sameDayAsKept ? kept : stated;
            return wants === 'published'
              ? (chosen || kept || new Date().toISOString())
              : (chosen || kept || '');
          })(),
        /* Round 178 (B5): "This is a significant content update". Off (the
           default): dateModified, the visible Updated date and the sitemap
           lastmod stay as they were. On: they become now. */
        modifiedAt: (b.significant === true || b.significant === 'true' || b.significant === 'on')
          ? new Date().toISOString() : undefined,
        updatedBy: s.name,
      },
    };
  };

  /* ------------------------------------------------------------- pictures */
  /*
   * A picture goes from a laptop to the server here, and comes back as an
   * address the editor can print: `![what it shows](/images/name.jpg)`.
   *
   * The office could type that line from the day the editor existed and could
   * never use it, because every address had to already exist somewhere. This
   * is the upload. The rules are in images.js — what is accepted, how it is
   * named, where it lives — and the route is deliberately small.
   */
  /* Either permission: a picture goes into a blog post (content) or onto a
     university page (catalogue), and the same file may do both. */
  const eitherPerm = handler => staffOnly(async (req, res, s, m) => {
    if (!can(s, 'content') && !can(s, 'catalogue')) {
      return json(res, 403, { error: 'You do not have access to change the website. An '
        + 'administrator can give it to you on the Organisation screen.' });
    }
    return handler(req, res, s, m);
  });
  route('POST', '/api/staff/images', eitherPerm(async (req, res, s) => {
    const ct = req.headers['content-type'] || '';
    const bm = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
    if (!bm) return json(res, 400, { error: 'Expected a file upload' });
    const parsed = parseMultipart(await readBody(req), (bm[1] || bm[2]).trim());
    if (!parsed.file || !parsed.file.data || !parsed.file.data.length) {
      return json(res, 400, { error: 'No file arrived. Try again.' });
    }
    const r = IMAGES.store(IMG_DIR, parsed.file.filename, parsed.file.data);
    if (r.error) return json(res, 415, { error: r.error });
    db.log(s.name, 'uploaded a picture', r.name + ' · ' + Math.round(r.bytes / 1024) + ' KB');
    return json(res, 200, { image: r });
  }));

  /* The ones already up, newest first — so a picture used in one post can be
     put in another without uploading it twice. Patch 283: ?all=1 lists every
     one (for "Make blog pictures fast"), not only the latest 300. */
  route('GET', '/api/staff/images', eitherPerm(async (req, res) => {
    const all = /[?&]all=1/.test(req.url);
    return json(res, 200, { images: all ? IMAGES.list(IMG_DIR) : IMAGES.list(IMG_DIR).slice(0, 300) });
  }));

  /* Patch 283: the small copies of one picture, drawn in the office's browser
     (assets/blogimg.js). Fields w and h are the original's size. */
  route('POST', /^\/api\/staff\/images\/([a-z0-9][a-z0-9-]{0,120}\.(?:jpg|png|gif|webp))\/variants$/, eitherPerm(async (req, res, s, m) => {
    const ct = req.headers['content-type'] || '';
    const bm = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
    if (!bm) return json(res, 400, { error: 'Expected a file upload' });
    const body = await readBody(req, 4 * 1024 * 1024);
    const boundary = (bm[1] || bm[2]).trim();
    const parts = parseMultipartAll(body, boundary);
    const name = m[1];
    const saved = [];
    let w = 0, h = 0;
    for (const p of parts) {
      if (!p.filename) { if (p.name === 'w') w = Number(String(p.data)); if (p.name === 'h') h = Number(String(p.data)); continue; }
      const r = IMAGES.storeVariant(IMG_DIR, name, p.name, p.data);
      if (r.error) return json(res, 415, { error: r.error, size: p.name });
      saved.push(r);
    }
    if (w && h) IMAGES.setDims(IMG_DIR, name, w, h);
    if (!saved.length) return json(res, 400, { error: 'No copies arrived.' });
    db.log(s.name, 'made a picture fast', name + ' · ' + saved.map(x => Math.round(x.bytes / 1024) + ' KB').join(', '));
    return json(res, 200, { ok: true, saved, variants: IMAGES.variantsOf(IMG_DIR, name) });
  }));

  route('DELETE', /^\/api\/staff\/images\/([a-z0-9][a-z0-9-]{0,120}\.(?:jpg|png|gif|webp))$/,
    needs('content', async (req, res, s, m) => {
      const f = IMAGES.fileFor(IMG_DIR, m[1]);
      if (!f) return json(res, 404, { error: 'No such picture' });
      /* A picture a live post still prints is not deleted from under it. */
      const used = db.postsUsingImage('/images/' + m[1]);
      if (used.length) {
        return json(res, 409, { error: 'That picture is in ' + used.length + ' post(s): '
          + used.slice(0, 3).map(p => p.title).join(', ')
          + (used.length > 3 ? '…' : '') + '. Take it out of them first.' });
      }
      fs.unlinkSync(f.path);
      db.log(s.name, 'deleted a picture', m[1]);
      return json(res, 200, { ok: true });
    }));

  /* --------------------------------------------- the blog on glovels.com */
  /*
   * One job at a time, held in memory: the office presses the button, the
   * screen polls, and a hundred and twenty pages come across in a few minutes.
   * Nothing is published by it — see wix.js.
   */
  let wixJob = null;
  const wixBase = () => (config && config.wixBase) || process.env.WIX_BASE || WIX.DEFAULT_BASE;

  route('POST', '/api/staff/wix/import', needs('content', async (req, res, s) => {
    if (wixJob && wixJob.running) {
      return json(res, 409, { error: 'An import is already running.', status: wixJob });
    }
    const b = await readJson(req);
    const only = Array.isArray(b.only)
      ? b.only.map(x => PROSE.slugify(x)).filter(Boolean).slice(0, 500) : [];
    /* Patch 283: addresses pasted on the Blog screen — Wix pages only, each a
       /post/ address. */
    const urls = [];
    for (const raw of [].concat(b.urls || []).slice(0, 200)) {
      try {
        const u = new URL(String(raw).trim());
        if (u.protocol !== 'https:' || !/(^|\.)(wixstudio\.com|wixsite\.com)$/.test(u.hostname) || !/\/post\/[^/]+\/?$/.test(u.pathname)) continue;
        urls.push(u.origin + u.pathname.replace(/\/$/, ''));
      } catch (e) { /* not an address */ }
    }
    if (b.urls && !urls.length) return json(res, 422, { error: 'None of those is a Wix post address (…wixstudio.com/…/post/…).' });
    wixJob = { running: true, total: 0, done: 0, items: [] };
    db.log(s.name, 'started bringing the glovels.com blog across',
      only.length ? only.length + ' post(s)' : 'every post');
    /* Not awaited: the request returns at once and the screen watches. */
    WIX.importAll({
      db, imageDir: IMG_DIR, base: wixBase(), overwrite: !!b.overwrite, only, urls,
      author: String(b.author || '').slice(0, 90), by: s.name,
      report: st => { wixJob = st; },
    }).catch(e => { wixJob = { running: false, error: String(e && e.message || e), items: [] }; });
    return json(res, 202, { started: true, status: wixJob });
  }));

  /*
   * Patch 283 (team checklist, item 5): the suggested tags, kept by the
   * office, and "Tag the posts" — each post gets the tags its headline and
   * text plainly belong to, added after any it already has. Nothing is taken
   * away, and the screen shows the list before anything is saved.
   */
  const DEFAULT_TAGS = ['Study in Germany', 'Study in UK', 'Study in France', 'Study in Ireland', 'Study in USA',
    'Study in Canada', 'MBA', 'Business Schools', 'Job Seeker Visa', 'Opportunity Card', 'APS', 'dMAT',
    'Education Loans', 'Blocked Account', 'Scholarships', 'IELTS', 'Student Visa', 'Universities', 'ECTS'];
  const TAG_RULES = [
    ['Study in Germany', /\bgerman(y)?\b|\btu munich\b|\btum\b|\bdaad\b|\buni-assist\b/i],
    ['Study in UK', /\b(uk|united kingdom|britain|england|scotland|london)\b/i],
    ['Study in France', /\bfrance|french\b|\bparis\b|campus france/i],
    ['Study in Ireland', /\bireland|irish|dublin\b/i],
    ['Study in USA', /\b(usa|united states|america|us universities)\b/i],
    ['Study in Canada', /\bcanad(a|ian)\b/i],
    ['MBA', /\bmba\b/i],
    ['Business Schools', /business school|triple[- ](crown|accredit)|\baacsb\b|\bequis\b|\bamba\b/i],
    ['Job Seeker Visa', /job[- ]seeker/i],
    ['Opportunity Card', /opportunity card|chancenkarte/i],
    ['APS', /\baps\b|akademische pr[üu]fstelle/i],
    ['dMAT', /\bdmat\b/i],
    ['Education Loans', /education loan|student loan|\bloan\b/i],
    ['Blocked Account', /blocked account|sperrkonto|fintiba|expatrio/i],
    ['Scholarships', /scholarship/i],
    ['IELTS', /\bielts\b|\bmoi\b|medium of instruction|toefl|\bpte\b/i],
    ['Student Visa', /student visa|\bvisa\b/i],
    ['ECTS', /\bects\b|credit points/i],
  ];
  const blogTags = () => { const v = db.content('blogTags'); return Array.isArray(v) && v.length ? v : DEFAULT_TAGS; };
  const suggestTags = p => {
    const head = (p.title || '') + ' ' + (p.slug || '').replace(/-/g, ' ');
    const text = head + ' ' + String(p.body || '').slice(0, 4000);
    const have = String(p.tag || '').split(',').map(x => x.trim()).filter(Boolean);
    const lower = new Set(have.map(x => x.toLowerCase()));
    /* A headline match counts on its own; the text needs three mentions. */
    const add = TAG_RULES.filter(([t, re]) => !lower.has(t.toLowerCase())
      && (re.test(head) || (String(text).match(new RegExp(re.source, 'gi')) || []).length >= 3)).map(r => r[0]);
    return [...have, ...add].slice(0, 6);
  };
  /* Patch 283 (item 13): every http:// address still written in a post. */
  route('GET', '/api/staff/posts/insecure', needs('content', async (req, res) => {
    const out = [];
    db.postTagsAll().forEach(p => {
      const found = [...new Set((String(p.body || '').match(/http:\/\/[^\s)"'<>\]]+/g) || []))];
      if (found.length) out.push({ id: p.id, slug: p.slug, title: p.title, status: p.status,
        own: found.filter(u => /^http:\/\/(www\.)?glovels\.com/i.test(u)), other: found.filter(u => !/^http:\/\/(www\.)?glovels\.com/i.test(u)) });
    });
    return json(res, 200, { posts: out });
  }));
  route('GET', '/api/staff/blog/tags', needs('content', async (req, res) => json(res, 200, { tags: blogTags() })));
  route('PUT', '/api/staff/blog/tags', needs('content', async (req, res, s) => {
    const b = await readJson(req);
    const tags = [...new Set([].concat(b.tags || []).map(x => String(x).replace(/[,\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean))].slice(0, 80);
    db.setContent('blogTags', tags, s.name);
    db.log(s.name, 'changed the blog tags', tags.length + ' tags');
    return json(res, 200, { tags });
  }));
  route('POST', '/api/staff/posts/autotag', needs('content', async (req, res, s) => {
    const b = await readJson(req);
    const rows = db.postTagsAll();
    const plan = rows.map(p => ({ id: p.id, slug: p.slug, title: p.title, status: p.status, was: p.tag || '', now: suggestTags(p).join(', ') }))
      .filter(x => x.now !== x.was);
    if (!b.apply) return json(res, 200, { plan });
    const only = new Set([].concat(b.ids || []).map(Number));
    let n = 0;
    plan.forEach(x => { if (!only.size || only.has(x.id)) { db.setPostTag(x.id, x.now); n++; } });
    db.log(s.name, 'tagged the blog posts', n + ' posts');
    return json(res, 200, { ok: true, tagged: n });
  }));

  route('GET', '/api/staff/wix/status', needs('content', async (req, res) =>
    json(res, 200, { status: wixJob || { running: false, never: true }, base: wixBase() })));

  /* Patch 267: tell Bing (IndexNow) the moment a post goes live or changes;
     the blog index and sitemap with it. Google does not take IndexNow; the
     sitemap's lastmod covers it. Fire-and-forget. */
  const pingIndexNow = (row, oldSlug) => {
    try {
      if (!siteUrl || !/^https:/.test(String(siteUrl))) return;
      const base = String(siteUrl).replace(/\/+$/, '');
      const urls = [base + '/post/' + row.slug, base + '/blog', base + '/sitemap.xml'];
      if (oldSlug) urls.push(base + '/post/' + oldSlug);
      MTAGS.indexnow(db, base, urls);
    } catch (e) { /* the post is live either way */ }
  };

  route('POST', '/api/staff/posts', needs('content', async (req, res, s) => {
    const r = await readPost(req, s, null);
    if (r.error) return json(res, 422, { error: r.error });
    const row = db.addPost(r.post);
    db.log(s.name, r.post.status === 'published' ? 'published a post' : 'started a post',
      r.post.title);
    /* patch 265: a live post is translated whole, in the background. */
    if (translator && r.post.status === 'published') translator.kick();
    if (r.post.status === 'published') pingIndexNow(row);
    return json(res, 200, Object.assign({ post: postShape(row, true) },
      r.warning ? { warning: r.warning } : {}));
  }));

  route('PUT', /^\/api\/staff\/post\/(\d+)$/, needs('content', async (req, res, s, m) => {
    const was = db.postById(Number(m[1]));
    if (!was) return json(res, 404, { error: 'No such post' });
    const r = await readPost(req, s, was);
    if (r.error) return json(res, 422, { error: r.error });
    const row = db.updatePost(was.id, r.post);
    /* Round 178 (B5): an address changed on purpose. If the old one was ever
       public it hands over with a 301 (serve.js reads postMoves). */
    if (row && row.slug !== was.slug && (was.status === 'published' || was.published_at)) {
      let moves = {};
      try { moves = Object.assign({}, db.content('postMoves') || {}); } catch (e) { moves = {}; }
      Object.keys(moves).forEach(k => { if (moves[k] === was.slug) moves[k] = row.slug; });
      moves[was.slug] = row.slug;
      delete moves[row.slug];
      db.setContent('postMoves', moves, s.name);
      db.log(s.name, 'changed a post address', '/post/' + was.slug + ' → /post/' + row.slug);
    }
    db.log(s.name,
      was.status !== 'published' && r.post.status === 'published' ? 'published a post'
        : r.post.status === 'published' ? 'edited a live post' : 'saved a draft',
      r.post.title);
    /* patch 265: a live post is translated whole, in the background. */
    if (translator && r.post.status === 'published') translator.kick();
    if (r.post.status === 'published' || was.status === 'published') pingIndexNow(row, was.slug !== row.slug ? was.slug : '');
    return json(res, 200, Object.assign({ post: postShape(row, true) },
      r.warning ? { warning: r.warning } : {}));
  }));

  route('DELETE', /^\/api\/staff\/post\/(\d+)$/, needs('content', async (req, res, s, m) => {
    const p = db.postById(Number(m[1]));
    if (!p) return json(res, 404, { error: 'No such post' });
    /* A published post has an address people have shared and Google has
       indexed. Deleting the row is only for something that is not live.
       Patch 160 (D22): a live post is REFUSED here rather than quietly turned
       into a draft — the button said delete, and the writer who pressed it
       on a live post should be told to take it off the site first, as a
       deliberate step, not find it half-gone. */
    if (p.status === 'published') {
      return json(res, 409, {
        error: 'This post is live on the site. Take it off the site first — save it as a '
          + 'draft — and then delete it.',
        published: true,
      });
    }
    /* Round 178: an archived post was public once; it is kept, not deleted. */
    if (p.status === 'archived') {
      return json(res, 409, { error: 'This post is archived, and archived posts are kept so they can be restored. '
        + 'Press Save to bring it back as a draft.', archived: true });
    }
    db.deletePost(p.id);
    db.log(s.name, 'deleted a draft', p.title);
    return json(res, 200, { deleted: true });
  }));

  /* ===================== Patch 212: publish everywhere, and the news desk */
  const SOCIAL = require('./social.js');
  const sharesOf = () => { try { return db.content('postShares') || {}; } catch (e) { return {}; } };
  /* A post written by the news desk, saved like any other. */
  const newsPost = (p, status) => {
    const base0 = PROSE.slugify(p.title).slice(0, 90) || ('news-' + Date.now().toString(36));
    let slug = base0;
    for (let i = 2; db.postBySlug(slug); i++) slug = base0 + '-' + i;
    const body = String(p.body || '');
    const row = db.addPost({ slug, title: p.title, body, excerpt: p.excerpt || PROSE.summarise(body, 200), cover: '',
      author: 'Glovels News Desk', tag: p.tag || 'News', status, metaTitle: p.metaTitle || '', metaDesc: p.metaDesc || '',
      keywords: p.keywords || '', ogImage: '', related: '', readMins: PROSE.readingMinutes(body),
      publishedAt: status === 'published' ? new Date().toISOString() : '' });
    return row;
  };
  const NEWSDESK = require('./newsdesk.js').open({ db, social: SOCIAL, push, siteUrl, log: console, savePost: newsPost });
  try { NEWSDESK.start(); } catch (e) { /* the site runs without it */ }
  /* patch 265: and the translator, which picks up whatever is waiting. */
  try { if (translator) translator.start(); } catch (e) { /* likewise */ }

  route('GET', '/api/staff/social', needs('content', async (req, res) => json(res, 200, {
    ok: true, channels: SOCIAL.status(), pushPeople: (db.pushAudience ? db.pushAudience() : []).length,
    newsdesk: NEWSDESK.status(), shares: sharesOf() })));

  route('POST', /^\/api\/staff\/post\/(\d+)\/share$/, needs('content', async (req, res, s, m) => {
    const p = db.postById(Number(m[1]));
    if (!p) return json(res, 404, { error: 'No such post' });
    if (p.status !== 'published') return json(res, 409, { error: 'Publish the post on the website first — then share it.' });
    const b = await readJson(req);
    const want = { facebook: !!b.facebook, instagram: !!b.instagram, push: !!b.push };
    if (!want.facebook && !want.instagram && !want.push) return json(res, 422, { error: 'Tick at least one place to share it.' });
    const out = await SOCIAL.share({ db, push, siteUrl, post: p, want });
    const all = sharesOf();
    const mine = all[p.id] || {};
    Object.keys(out).forEach(k => { mine[k] = Object.assign({ at: new Date().toISOString(), by: s.name }, out[k]); });
    all[p.id] = mine;
    db.setContent('postShares', all, s.name);
    db.log(s.name, 'shared a post', p.title + ' → ' + Object.keys(out).map(k => k + (out[k].ok ? ' ✓' : ' ✗')).join(', '));
    return json(res, 200, { ok: true, results: out });
  }));

  route('GET', '/api/staff/newsdesk', needs('content', async (req, res) => json(res, 200, Object.assign({ ok: true }, NEWSDESK.status()))));
  route('PUT', '/api/staff/newsdesk', needs('content', async (req, res, s) => {
    const b = await readJson(req);
    const patch = {};
    if (b.on !== undefined) patch.on = !!b.on;
    if (b.auto !== undefined) patch.auto = !!b.auto;
    if (b.perWeek !== undefined) patch.perWeek = Math.max(1, Math.min(5, Number(b.perWeek) || 3));
    if (b.share && typeof b.share === 'object') patch.share = { facebook: !!b.share.facebook, instagram: !!b.share.instagram, push: !!b.share.push };
    NEWSDESK.save(patch, s.name);
    db.log(s.name, 'changed the news desk', JSON.stringify(patch));
    return json(res, 200, Object.assign({ ok: true }, NEWSDESK.status()));
  }));
  /* ======================= patch 265: the website in nine languages ===== */
  /* The script in a visitor's browser reports a line it drew and could not
     translate (assets/i18n-client.js). Open, small, and slow to flood: the
     server decides what is worth translating (server/translate.js). */
  route('POST', '/api/i18n/learn', async (req, res) => {
    if (!translator || !db.i18nReady) return json(res, 200, { ok: true, added: 0 });
    if (floodedBy(clientIp(req), 'i18n', 120, 60 * 60 * 1000)) return slowDown(res);
    const b = await readJson(req);
    /* The browser's address carries the language prefix; the page family
       does not. */
    const pathIn = (String(b.path || '/').slice(0, 300).replace(i18n.PREFIX_RE, '') || '/');
    const page = i18n.pageKeyOf(pathIn);
    const units = (Array.isArray(b.units) ? b.units : []).slice(0, 400)
      .map(u => ({ key: String((u && u.key) || '').replace(/\s+/g, ' ').trim() }))
      .filter(u => u.key && u.key.length <= 1500 && u.key.length >= 2 && /[A-Za-z]/.test(u.key))
      .map(u => Object.assign(u, { hash: i18n.hash(u.key) }));
    const added = translator.learn(units, { page, instance: pathIn, kind: 'js' });
    /* Known lines (whatever first taught them) join this page's dictionary
       for the script; a line the translator declined is not recorded. */
    const known = units.filter(u => db.i18nSrc(u.hash)).map(u => u.hash);
    if (known.length) { try { translator.pageUnits(page, known, true); } catch (e) {} }
    /* What was declined (a name, a code), so the browser stops reporting it. */
    const knownSet = new Set(known);
    return json(res, 200, { ok: true, added, declined: units.map(u => u.hash).filter(h => !knownSet.has(h)) });
  }, { open: true });

  const i18nStatus = () => Object.assign({ ok: true }, translator ? translator.status() : { ready: false, connected: false, languages: [] });
  route('GET', '/api/staff/i18n', needs('content', async (req, res) => json(res, 200, i18nStatus())));
  route('PUT', '/api/staff/i18n', needs('content', async (req, res, s) => {
    if (!translator) return json(res, 503, { error: 'Translation is not available on this server.' });
    const b = await readJson(req);
    const patch = {};
    if (b.on !== undefined) patch.on = !!b.on;
    if (b.blog !== undefined) patch.blog = !!b.blog;
    if (b.perDay !== undefined) patch.perDay = Math.max(100, Math.min(100000, Number(b.perDay) || 100000));
    /* Patch 270: how many languages at a time; one put live or taken off
       by hand; one moved to the front of the queue. */
    if (b.focus !== undefined) patch.focus = Math.max(1, Math.min(8, Number(b.focus) || 2));
    if (b.batch !== undefined) patch.batch = Math.max(5, Math.min(60, Number(b.batch) || 30));
    if (Object.keys(patch).length) translator.save(patch, s.name);
    if (Array.isArray(b.langs)) translator.setLangs(b.langs, s.name);
    if (b.live && i18n.OTHER.includes(String(b.live.lang || ''))) { translator.setLive(String(b.live.lang), !!b.live.on, s.name); patch.live = b.live; }
    if (b.next && i18n.OTHER.includes(String(b.next))) { translator.moveFirst(String(b.next), s.name); patch.next = b.next; }
    db.log(s.name, 'changed the languages', JSON.stringify(Object.assign(patch, Array.isArray(b.langs) ? { langs: b.langs } : {})));
    if (patch.on || patch.perDay) { if (translator.wake) translator.wake(); else translator.kick(); }
    return json(res, 200, i18nStatus());
  }));
  /* "Translate the whole site now": every public page is fetched in every
     language, so every unit is in the queue before the first visitor —
     rather than one page at a time as they are read. Runs in the background;
     the status says where it has got to. */
  const crawl = { running: false, done: 0, total: 0, startedAt: '', finishedAt: '', error: '' };
  async function crawlSite() {
    if (crawl.running) return;
    crawl.running = true; crawl.done = 0; crawl.error = ''; crawl.startedAt = new Date().toISOString(); crawl.finishedAt = '';
    try {
      const http_ = require('http');
      const port = (config && config.port) || 8080;
      const pages = new Set(['/', '/blog', '/university', '/find-university', '/success-stories', '/login', '/dashboard', '/profile', '/documents', '/applications', '/messages', '/visa', '/scholarships', '/universities', '/services']);
      try {
        fs.readdirSync(path.join(__dirname, '..')).filter(f => f.endsWith('.html') && !f.startsWith('_')).forEach(f => {
          const slug = f.slice(0, -5);
          if (!/^(admin|counsellor|chat|home|catalogue|blog-admin|leads|leads-command|ops|marketing|partner|404|index|languages)$/.test(slug)) pages.add('/' + slug);
        });
      } catch (e) { /* the list above, then */ }
      try { db.postSlugs(true).forEach(p => pages.add('/post/' + p.slug)); } catch (e) {}
      try { (db.uniSlugs ? db.uniSlugs({ limit: 12 }) : []).forEach(sl => pages.add('/university/' + sl)); } catch (e) {}
      /* Patch 270: one language is enough to read the site — a line seen
         once is queued for every language switched on. The first being
         translated (or any switched on), so 190 pages, not 1,520. */
      const langs = [(translator.translating()[0] || translator.allLangs().filter(l => l !== 'en')[0])].filter(Boolean);
      const list = [];
      pages.forEach(p => langs.forEach(l => list.push('/' + l + (p === '/' ? '' : p))));
      crawl.total = list.length;
      for (const p of list) {
        await new Promise(resolve => {
          const rq = http_.get({ host: '127.0.0.1', port, path: p, headers: { 'user-agent': 'glovels-i18n-crawl', 'x-forwarded-host': '' } }, rs => { rs.resume(); rs.on('end', resolve); rs.on('error', resolve); });
          rq.on('error', resolve); rq.setTimeout(20000, () => { rq.destroy(); resolve(); });
        });
        crawl.done++;
      }
    } catch (e) { crawl.error = String(e.message || e); }
    crawl.running = false; crawl.finishedAt = new Date().toISOString();
    translator.kick();
  }
  route('POST', '/api/staff/i18n/run', needs('content', async (req, res, s) => {
    if (!translator || !db.i18nReady) return json(res, 503, { error: 'Translation needs the SQLite database.' });
    const st = translator.status();
    if (!st.connected) return json(res, 409, { error: 'Add ANTHROPIC_API_KEY on Render to switch translation on.' });
    const b = await readJson(req);
    if (b.crawl) { crawlSite().catch(() => {}); db.log(s.name, 'asked for the whole site to be translated', ''); }
    else db.log(s.name, 'asked the translator to run now', '');
    if (translator.wake) translator.wake(); else translator.kick();
    return json(res, 200, Object.assign(i18nStatus(), { crawl }));
  }));
  route('GET', '/api/staff/i18n/crawl', needs('content', async (req, res) => json(res, 200, { ok: true, crawl })));
  route('GET', '/api/staff/i18n/units', needs('content', async (req, res) => {
    const q = url.parse(req.url, true).query || {};
    const lang = String(q.lang || '');
    if (!i18n.OTHER.includes(lang)) return json(res, 422, { error: 'Which language?' });
    return json(res, 200, Object.assign({ ok: true }, db.i18nList({ lang, q: String(q.q || '').slice(0, 100), status: String(q.status || ''), page: q.page, per: q.per })));
  }));
  /* Patch 272 (4 Nov): many lines in one request — translations made outside
     the site (the owner's Claude plan instead of the API). Every line is
     checked like an office edit (placeholders), saved as 'checked', and the
     language's dictionary is updated in place: the one-line PUT reloads the
     whole dictionary, and thirty-six of those at once took the server down.
     `skip`: hashes that are catalogue data, taken out of translation. */
  route('POST', '/api/staff/i18n/import', needs('content', async (req, res, s) => {
    if (!db.i18nReady) return json(res, 503, { error: 'Translation needs the SQLite database.' });
    const b = await readJson(req);
    const lang = String(b.lang || '');
    if (!i18n.OTHER.includes(lang)) return json(res, 422, { error: 'Which language?' });
    const items = Array.isArray(b.items) ? b.items.slice(0, 400) : [];
    const skips = Array.isArray(b.skip) ? b.skip.slice(0, 400).map(String) : [];
    const d = translator.dict(lang);
    const out = { saved: 0, skipped: 0, bad: [] };
    for (const it of items) {
      const hash = String((it && it.hash) || ''), text = String((it && it.text) || '').replace(/\s+/g, ' ').trim();
      const u = hash ? db.i18nUnit(hash, lang) : null;
      if (!u) { out.bad.push({ hash, why: 'no such line' }); continue; }
      if (!text) { out.bad.push({ hash, why: 'empty' }); continue; }
      if (!i18n.placeholdersMatch(u.src, text)) { out.bad.push({ hash, why: 'placeholders do not match the English', src: u.src }); continue; }
      db.i18nSave(hash, lang, text, 'checked', 'translated with Claude (' + s.name + ')', s.name);
      d.set(hash, text);
      out.saved++;
    }
    for (const h of skips) {
      if (!db.i18nSrc(h)) continue;
      db.i18nSkip(h, true);
      i18n.OTHER.forEach(l => translator.dict(l).delete(h));
      out.skipped++;
    }
    if (out.saved || out.skipped) {
      if (translator.touchPages) translator.touchPages();
      db.log(s.name, 'loaded translations', lang + ': ' + out.saved + ' lines, ' + out.skipped + ' taken out');
    }
    return json(res, 200, Object.assign({ ok: true }, out));
  }));
  route('PUT', '/api/staff/i18n/unit', needs('content', async (req, res, s) => {
    const b = await readJson(req);
    const hash = String(b.hash || ''), lang = String(b.lang || '');
    const u = db.i18nUnit(hash, lang);
    if (!u) return json(res, 404, { error: 'No such line' });
    const text = String(b.text || '').replace(/\s+/g, ' ').trim();
    if (!text) return json(res, 422, { error: 'Type the translation.' });
    if (!i18n.placeholdersMatch(u.src, text)) return json(res, 422, { error: 'The translation must carry every placeholder of the English exactly once — the <1>…</1> pairs, <2/> and {1} — and no HTML of its own.' });
    db.i18nSave(hash, lang, text, 'edited', 'edited by ' + s.name, s.name);
    translator.dict(lang).set(hash, text);
    translator.invalidate();
    db.log(s.name, 'corrected a translation', lang + ': ' + u.src.slice(0, 80));
    return json(res, 200, { ok: true, unit: db.i18nUnit(hash, lang) });
  }));
  route('POST', '/api/staff/i18n/unit/again', needs('content', async (req, res, s) => {
    const b = await readJson(req);
    const hash = String(b.hash || '');
    const langs = String(b.lang || '') ? [String(b.lang)] : translator.allLangs().filter(l => l !== 'en');
    let n = 0;
    langs.forEach(l => { const u = db.i18nUnit(hash, l); if (u) { db.i18nSave(hash, l, '', 'pending', '', s.name); translator.dict(l).delete(hash); n++; } });
    translator.invalidate(); translator.kick();
    return json(res, 200, { ok: true, queued: n });
  }));
  route('POST', '/api/staff/i18n/unit/skip', needs('content', async (req, res, s) => {
    const b = await readJson(req);
    const hash = String(b.hash || '');
    if (!db.i18nSrc(hash)) return json(res, 404, { error: 'No such line' });
    db.i18nSkip(hash, !!b.skip);
    if (b.skip) i18n.OTHER.forEach(l => translator.dict(l).delete(hash));
    translator.invalidate();
    db.log(s.name, b.skip ? 'took a line out of translation' : 'put a line back into translation', hash);
    return json(res, 200, { ok: true });
  }));
  route('DELETE', /^\/api\/staff\/i18n\/unit\/([0-9a-f]{16})$/, needs('content', async (req, res, s, m) => {
    db.i18nForget(m[1]);
    i18n.OTHER.forEach(l => translator.dict(l).delete(m[1]));
    translator.invalidate();
    return json(res, 200, { ok: true });
  }));
  /* The posts, each with its state in every language. */
  route('GET', '/api/staff/i18n/posts', needs('content', async (req, res) => {
    if (!db.i18nReady) return json(res, 200, { ok: true, posts: [] });
    const langs = translator.allLangs().filter(l => l !== 'en');
    const by = {};
    langs.forEach(l => db.postI18nByLang(l).forEach(r => { (by[r.post_id] = by[r.post_id] || {})[l] = r; }));
    const posts = db.postsForI18n().filter(p => String(p.body || '').trim()).map(p => {
      const h = translator.postSrc(p);
      const st = {};
      langs.forEach(l => { const r = (by[p.id] || {})[l]; st[l] = !r ? 'waiting' : r.status === 'edited' ? 'edited' : r.src_hash !== h && r.status !== 'pending' ? 'stale' : r.status; });
      return { id: p.id, slug: p.slug, title: p.title, status: st };
    });
    return json(res, 200, { ok: true, langs, posts });
  }));
  route('GET', /^\/api\/staff\/i18n\/post\/(\d+)\/([a-z]{2})$/, needs('content', async (req, res, s, m) => {
    const p = db.postById(Number(m[1]));
    if (!p) return json(res, 404, { error: 'No such post' });
    const t = db.postI18n(p.id, m[2]);
    return json(res, 200, { ok: true, post: { id: p.id, slug: p.slug, title: p.title, excerpt: p.excerpt, metaTitle: p.meta_title, metaDesc: p.meta_desc, body: p.body },
      translation: t ? { title: t.title, excerpt: t.excerpt, metaTitle: t.meta_title, metaDesc: t.meta_desc, body: t.body, status: t.status, note: t.note, updatedAt: t.updated_at, updatedBy: t.updated_by } : null });
  }));
  route('PUT', /^\/api\/staff\/i18n\/post\/(\d+)\/([a-z]{2})$/, needs('content', async (req, res, s, m) => {
    const p = db.postById(Number(m[1]));
    if (!p || !i18n.OTHER.includes(m[2])) return json(res, 404, { error: 'No such post' });
    const b = await readJson(req);
    const title = String(b.title || '').trim(), body = String(b.body || '').trim();
    if (!title || !body) return json(res, 422, { error: 'A title and a body, at least.' });
    db.postI18nSave(p.id, m[2], { title, excerpt: String(b.excerpt || ''), metaTitle: String(b.metaTitle || ''), metaDesc: String(b.metaDesc || ''), body,
      status: 'edited', srcHash: translator.postSrc(p), note: 'edited by ' + s.name, by: s.name });
    db.log(s.name, 'corrected a translated post', m[2] + ': ' + p.title);
    return json(res, 200, { ok: true });
  }));
  route('POST', /^\/api\/staff\/i18n\/post\/(\d+)\/again$/, needs('content', async (req, res, s, m) => {
    const p = db.postById(Number(m[1]));
    if (!p) return json(res, 404, { error: 'No such post' });
    const b = await readJson(req);
    const langs = i18n.OTHER.includes(String(b.lang || '')) ? [String(b.lang)] : translator.allLangs().filter(l => l !== 'en');
    langs.forEach(l => db.postI18nSave(p.id, l, { status: 'pending', srcHash: '', by: s.name }));
    translator.kick();
    db.log(s.name, 'asked for a post to be translated again', p.title);
    return json(res, 200, { ok: true });
  }));

  route('POST', '/api/staff/newsdesk/run', needs('content', async (req, res, s) => {
    const st = NEWSDESK.status();
    if (!st.connected) return json(res, 409, { error: 'Add ANTHROPIC_API_KEY on Render to switch the news desk on.' });
    if (st.running) return json(res, 409, { error: 'The news desk is already writing.' });
    db.log(s.name, 'asked the news desk to write now', '');
    const out = await NEWSDESK.run('asked by ' + s.name);
    return json(res, out.ok ? 200 : 502, out);
  }));

  /* Round 178 (B3/B4): the two lists the office reads before go-live — test /
     dummy posts and off-topic ones — from every post, whatever its status.
     Read-only; see server/blogreview.js. */
  const BLOGREVIEW = require('./blogreview.js');
  route('GET', '/api/staff/posts/review', needs('content', async (req, res) => {
    const all = [];
    for (let pg = 1; pg <= 200; pg++) {
      const r = db.postsPage({ page: pg, per: 500 });
      all.push(...r.rows);
      if (r.rows.length < 500) break;
    }
    const l = BLOGREVIEW.lists(all.map(p => postShape(p, false)));
    return json(res, 200, Object.assign(l, { checked: all.length }));
  }));

  /* "Archive selected": off the site, out of the blog, the sitemap and
     search, its address 301s to /blog — and nothing is deleted. Restore puts
     it back as a draft, to be published again on purpose. */
  route('POST', '/api/staff/posts/archive', needs('content', async (req, res, s) => {
    const b = await readJson(req);
    const restore = !!b.restore;
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter(n => n > 0).slice(0, 1000);
    if (!ids.length) return json(res, 422, { error: 'Tick at least one post.' });
    const done = [];
    ids.forEach(id => {
      const p = db.postById(id);
      if (!p) return;
      if (restore ? p.status !== 'archived' : p.status === 'archived') return;
      db.setPostStatus(p.id, restore ? 'draft' : 'archived');
      db.log(s.name, restore ? 'restored an archived post (as a draft)' : 'archived a post',
        p.title + ' · /post/' + p.slug + (restore ? '' : ' (was ' + (p.status || 'draft') + ')'));
      done.push({ id: p.id, slug: p.slug });
    });
    return json(res, 200, { ok: true, archived: restore ? 0 : done.length, restored: restore ? done.length : 0, posts: done });
  }));

  /* -------------------------------------------------------------- alerts */
  /*
   * What needs doing, and who it needs doing by.
   *
   * Four things went wrong quietly and none of them was visible anywhere: a
   * deadline arriving, a counsellor going silent on a student, a profile that
   * stays half-empty and blocks the visa, and a follow-up somebody promised
   * and forgot. Every one of them was found out about by being told.
   *
   * Computed on read. An alert is a fact about the data — "this deadline is in
   * six days" — and a stored copy of a fact is a copy that is wrong the moment
   * somebody uploads the document.
   */
  route('GET', '/api/staff/alerts', leadsOnly(async (req, res, s) => {
    const list = ALERTS.forStaff(db, s);
    /* Patch 343: "Admin mentioned you on Priya" — until they open her Comments. */
    try {
      (db.unseenMentions(s.id) || []).forEach(c => {
        if (s.role !== 'admin' && !db.canSee(s, Number(c.student_id))) return;
        const st = db.studentById(Number(c.student_id)); if (!st) return;
        list.unshift({ kind: 'mention', urgency: 'soon', who: s.id,
          title: (c.author_name || 'Staff') + ' mentioned you on ' + st.name,
          detail: String(c.body || '').replace(/\s+/g, ' ').slice(0, 140) + ' \u2014 open their Comments',
          subject: { studentId: st.id }, at: c.created_at });
      });
    } catch (e) { /* no mentions */ }
    /* Patch 346: and on a lead, until they open its history. */
    try { LEADBOOK.mentionAlerts(s).forEach(a => list.unshift(a)); } catch (e) { /* no mentions */ }
    /* Round 178 (BUG-095): ONE ENTRY PER STUDENT. 77 alerts read as a flat
       list, up to nine for one student. `groups` folds them: one per student
       (or lead), its most urgent alert first and the rest behind "+N more";
       the most urgent student first. `alerts` stays flat for older callers. */
    const RANK = { now: 0, soon: 1, watch: 2 };
    const groupMap = new Map();
    list.forEach((a, i) => {
      const sub = a.subject || {};
      const k = sub.studentId != null && sub.studentId !== '' ? 's:' + sub.studentId
        : sub.leadId != null && sub.leadId !== '' ? 'l:' + sub.leadId : 'a:' + i;
      if (!groupMap.has(k)) {
        let name = '';
        if (k.startsWith('s:')) { try { name = (db.studentById(Number(sub.studentId)) || {}).name || ''; } catch (e) { name = ''; } }
        groupMap.set(k, { key: k, studentId: k.startsWith('s:') ? Number(sub.studentId) : null,
          leadId: k.startsWith('l:') ? sub.leadId : null, name, now: 0, count: 0, alerts: [] });
      }
      const g = groupMap.get(k);
      g.alerts.push(a); g.count++;
      if (a.urgency === 'now') g.now++;
    });
    const groups = [...groupMap.values()].map(g => {
      g.alerts.sort((x, y) => (RANK[x.urgency] - RANK[y.urgency]) || String(x.at).localeCompare(String(y.at)));
      g.urgency = g.alerts[0].urgency;
      return g;
    }).sort((x, y) => (RANK[x.urgency] - RANK[y.urgency]) || y.now - x.now || y.count - x.count
      || String(x.alerts[0].at).localeCompare(String(y.alerts[0].at)));
    return json(res, 200, {
      alerts: list.slice(0, 200),
      groups: groups.slice(0, 150),
      counts: ALERTS.counts(list),
      /* An administrator is answerable for the counsellors, so the split by
         person is theirs — it is the only view that shows a counsellor with
         nine unanswered students. */
      byPerson: s.role === 'admin'
        ? Object.values(list.reduce((m, a) => {
            const k = String(a.who || 'nobody');
            if (!m[k]) {
              const p = a.who ? db.studentById(a.who) : null;
              m[k] = { id: a.who || null, name: p ? p.name : 'Nobody assigned', now: 0, total: 0 };
            }
            m[k].total++;
            if (a.urgency === 'now') m[k].now++;
            return m;
          }, {})).sort((x, y) => y.now - x.now || y.total - x.total)
        : [],
    });
  }));

  /* ------------------------------------------------------------ dispatch */

  /*
   * A request that changes something must come from this site. Browsers name
   * the page that made a request in Origin, and a page on another site —
   * one a student was lured to — cannot take that header off. The session
   * cookie is SameSite=Lax, which already stops most of this in a current
   * browser; this is the check for the ones it does not.
   *
   * Only when Origin is present: a webhook, a curl, a script has none and is
   * not a browser carrying somebody's cookie. `null` is a sandboxed frame or
   * a file:// page and is refused.
   */
  const crossSite = req => {
    if (req.method === 'GET' || req.method === 'HEAD') return false;
    const origin = req.headers.origin;
    if (!origin) return false;
    let host = '';
    try { host = new URL(origin).host; } catch (e) { return true; }
    return host.toLowerCase() !== String(req.headers.host || '').toLowerCase();
  };

  /* Once at start: put back any programme whose band disagrees with its fee
     (the v8 import left 29 like that). The top band is left alone. */
  try {
    const top = topBand();
    /* Patch 179: three columns, not every whole row (70,000 rows of it was
       200 MB at start-up on a 512 MB server). */
    const wrong = (typeof db.programmeBands === 'function' ? db.programmeBands() : db.programmes(true))
      .filter(r => Number(r.total_inr) > 0 && r.band !== top && r.band !== bandFor(r.total_inr));
    if (wrong.length) {
      if (typeof db.setBand === 'function') wrong.forEach(r => db.setBand(r.id, bandFor(r.total_inr), 'system'));
      console.log('  re-banded', wrong.length, 'programme(s) whose band disagreed with the fee');
    }
  } catch (e) { console.error('  re-band at start failed', e && e.message); }

  /* Patch 165: the success-stories data the office uploads (server/stories.js). */
  require('./stories.js').installRoutes(route, { db, content, needs, json, readBody, log: console });

  return async function handle(req, res, pathname) {
    if (crossSite(req)) {
      json(res, 403, { error: 'That request came from another site.' });
      return true;
    }
    /*
     * Too big to read, answered rather than hung up on.
     *
     * A body over the limit had its socket destroyed before any route ran, so
     * the caller got ECONNRESET — no status, no sentence, nothing a screen can
     * show. A partner picking a logo straight off their camera saw the upload
     * simply die. Said here, once, before dispatch: only for JSON, because an
     * upload is multipart and has its own much larger allowance, and not for
     * a payment webhook, which is allowed a megabyte of its own.
     */
    if (/json/i.test(String(req.headers['content-type'] || ''))
        && Number(req.headers['content-length'] || 0)
           > (BIG_JSON.get(pathname) || MAX_JSON_BODY)
        && !/webhook|^\/api\/inbound\//.test(pathname)) {
      json(res, 413, { error: 'That is too big to send in one go.' });
      req.resume();
      return true;
    }
    for (const r of ROUTES) {
      if (r.method !== req.method) continue;
      let m = null;
      if (typeof r.pattern === 'string') {
        if (r.pattern !== pathname) continue;
      } else {
        m = r.pattern.exec(pathname);
        if (!m) continue;
      }
      let s = null;
      if (r.soft) s = me(req);
      /* 3 Nov (pen test): a soft route hands the handler a live session, and
         /api/apply writes with it — so a student on a generated password (or
         a completed, read-only file) could add universities and file
         applications through the one door the two rules below did not
         watch. The same rules, for a write on a soft route; the chat stays
         open, as messaging does, because talking to the office is the one
         thing both kinds of account may still do. */
      if (r.soft && s && s.role === 'student' && req.method !== 'GET' && req.method !== 'HEAD'
          && !/^\/api\/chat\//.test(pathname)) {
        if (s.must_change) {
          json(res, 403, { error: 'Choose your own password before you go any further.', mustChange: true });
          return true;
        }
        if ((s.status || 'active') === 'completed' && !COMPLETED_MAY_WRITE.some(re => re.test(pathname))) {
          json(res, 403, { error: 'Your file is complete, so this is read-only now. Your documents, letters and messages stay here for you; message your counsellor if something needs changing.', completed: true });
          return true;
        }
      }
      if (r.auth) {
        s = me(req);
        /* `return json(...)` here would return undefined, and the caller reads
           that as "no route matched" and sends a 404 on top of the 401 — which
           throws ERR_HTTP_HEADERS_SENT and takes the server down. Every exit
           from this function must say whether it answered. */
        if (!s) { json(res, 401, { error: 'Please sign in' }); return true; }

        /*
         * A password somebody else chose opens nothing but the door to changing
         * it.
         *
         * Enforced here rather than by showing a screen, because a screen is a
         * suggestion — the API underneath it would still answer. Until the flag
         * is cleared this account can change its password, read who it is, and
         * sign out. Nothing else.
         */
        /* Patch 227 (owner, 1 Nov): a STUDENT whose password we generated —
           made at checkout, the login emailed to them — may LOOK at their own
           universities and message their counsellor before choosing one. They
           paid; the first thing they see is what they paid for, with a banner
           asking for a password, not a password form. Anything that changes
           their record still waits for their own password. Staff accounts
           are unchanged. */
        const lookOnly = s.role === 'student'
          && (req.method === 'GET' || req.method === 'HEAD' || pathname === '/api/messages');
        if (s.must_change && !CHANGE_ALLOWED.has(pathname) && !lookOnly) {
          json(res, 403, {
            error: 'Choose your own password before you go any further.',
            mustChange: true,
          });
          return true;
        }
        if (s.role === 'student' && (s.status || 'active') === 'completed' && req.method !== 'GET'
            && !COMPLETED_MAY_WRITE.some(re => re.test(pathname))) {
          json(res, 403, {
            error: 'Your file is complete, so this is read-only now. Your documents, letters and messages stay here for you; message your counsellor if something needs changing.',
            completed: true,
          });
          return true;
        }
      }
      try {
        /* Patch 204: a visitor's (or student's) own request carries their
           first touch to whatever the store creates — never a staff one. */
        if (marketing && (!s || s.role === 'student')) await marketing.within(req, () => r.handler(req, res, s, m));
        else await r.handler(req, res, s, m);
      } catch (e) {
        console.error('  api error', pathname, e && e.message);
        if (!res.headersSent) json(res, 500, { error: 'Something went wrong on the server' });
      }
      return true;
    }
    return false;
  };
}

module.exports = { makeApi, FALLBACK_PACKAGES, hashPassword, newSalt };
