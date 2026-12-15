'use strict';
/**
 * Storage.
 *
 * Student data lives in a real database on disk — `glovels.db` next to the
 * server — not in the browser. Clearing your browser, switching browsers or
 * reinstalling the machine does not lose a student's profile, documents or
 * shortlist, which is the whole point of the change.
 *
 * Two drivers, one interface:
 *
 *   sqlite  Node 22.5+ ships `node:sqlite`. Real SQL, real tables, real
 *           foreign keys. This is what runs on any current Node.
 *   json    Older Node has no SQLite and no way to get one without a native
 *           module. Rather than refuse to start, the same tables are held as
 *           arrays in one file, written atomically (write to a temp file, then
 *           rename — a rename is atomic on macOS, so a crash mid-write leaves
 *           the previous good file rather than half of a new one).
 *
 * The API layer never learns which one it got. Moving to MySQL on the live host
 * means writing a third driver against this same interface — every query the
 * application makes is in this file.
 */

const UNIS = require('./unis.js');
const REQS = require('./reqs.js');
const COUNTRIES = require('./countries.js');

/* A staff account made for testing: its name or the part of its email before
   the @ starts with test / qwe / asdf / dummy / demo. Real counsellors are
   never named like that; the testers' throwaway accounts always are. */
/* Patch 356: a letter_items row with its JSON read. */
function letterRow(r) {
  if (!r) return null;
  let data = {};
  try { data = JSON.parse(r.data || '{}') || {}; } catch (e) { data = {}; }
  return { id: Number(r.id), student_id: Number(r.student_id), type: String(r.type), status: String(r.status),
    writer_id: r.writer_id == null ? null : Number(r.writer_id), reviewer_id: r.reviewer_id == null ? null : Number(r.reviewer_id),
    data, rev: Number(r.rev || 1), created_at: r.created_at, updated_at: r.updated_at };
}

function isTestAccount(p) {
  const re = /^(test|qwe|asdf?|dummy|demo)/i;
  return re.test(String(p.name || '').trim()) || re.test(String(p.email || '').split('@')[0]);
}

/* Round 176 (go-live): a record the testing team made. The markers the QA
   rounds used, and nothing wider: an @example.com address, a +sudhin /
   -sudhin tag in the address, a name carrying "QA ", "Test " or "-Sudhin".
   A real student is never named like that; a tester's throwaway always is.
   The purge requires this AND no live payment on any of their orders. */
function isQaRecord(r) {
  const email = String((r && r.email) || '').trim().toLowerCase();
  const name = String((r && r.name) || '').trim();
  if (/@example\.(com|org|net)$/.test(email)) return true;
  if (/^[^@]*[+-]sudhin/i.test(email)) return true;
  if (/(^|\s|\()(qa|test)\s/i.test(name) || /-sudhin/i.test(name)) return true;
  return false;
}

/* ADM-07: a lead's destination is an ISO code — "DE" — whatever the form
   sent: "Germany", "🇩🇪 Germany", "de" or the flag alone. Something that is
   not a country ("Not sure yet") is kept as typed. */
function destCode(v) {
  const raw = String(v == null ? '' : v).trim();
  if (!raw) return '';
  /* A flag is two regional-indicator letters; read it back as its code. */
  const flags = [...raw].filter(ch => { const c = ch.codePointAt(0); return c >= 0x1F1E6 && c <= 0x1F1FF; });
  const words = raw.replace(/[\u{1F1E6}-\u{1F1FF}]/gu, '').replace(/[^\p{L}\p{M} .,'’()-]/gu, '').trim();
  if (words) {
    if (/^[A-Za-z]{2}$/.test(words) && COUNTRIES.byCode(words)) return words.toUpperCase();
    const n = COUNTRIES.byName(words);
    if (n) return n.code;
  }
  if (flags.length === 2) {
    const code = flags.map(ch => String.fromCharCode(ch.codePointAt(0) - 0x1F1E6 + 65)).join('');
    if (COUNTRIES.byCode(code)) return code;
  }
  return raw.slice(0, 80);
}

/* The two task states that owe nobody anything. Kept in step with
   tasks.CLOSED, and duplicated rather than imported because tasks.js is a
   layer above this one. */
const CLOSED_TASK = new Set(['done', 'dropped']);
/* Patch 204: the visitor's channel, copied onto what they create. The API
   dispatcher puts the touch in reach (server/marketing.js); the store writes
   it beside the new row. Only ever adds; never fails the record itself. */
const MKT = require('./marketing.js');
let stampStore = null;
function stampTouch(subject, id) {
  const t = MKT.ctx.getStore();
  if (!t || !stampStore || id == null) return;
  try { stampStore.addAttribution(subject, id, t); } catch (e) { /* attribution is never worth a failed sign-up */ }
}
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* Patch 351: STUDENTS WITH NO EMAIL. An agency may send a student with no
   email address. students.email is NOT NULL UNIQUE (and changing a column on a
   live SQLite table means rebuilding it), so such a student is stored with a
   stand-in on a reserved domain that can never receive mail (.invalid, RFC
   2606), unique per student — and reads turn it back into ''. */
const NO_EMAIL_DOMAIN = '@no-email.glovels.invalid';
const isNoEmail = e => typeof e === 'string' && e.toLowerCase().endsWith(NO_EMAIL_DOMAIN);
const noEmailStandIn = () => 'none-' + crypto.randomBytes(9).toString('hex') + NO_EMAIL_DOMAIN;
const noEmailRow = r => { if (r && isNoEmail(r.email)) r.email = ''; return r; };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS students (
  id          INTEGER PRIMARY KEY,
  email       TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  phone       TEXT,
  pass_hash   TEXT NOT NULL,
  pass_salt   TEXT NOT NULL,
  role        TEXT NOT NULL DEFAULT 'student',
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  student_id  INTEGER NOT NULL,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS profiles (
  student_id  INTEGER PRIMARY KEY,
  data        TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS shortlist (
  student_id  INTEGER NOT NULL,
  prog_id     TEXT NOT NULL,
  program     TEXT,
  university  TEXT,
  city        TEXT,
  country     TEXT,
  total_inr   INTEGER,
  is_public   INTEGER,
  url         TEXT,
  intakes     TEXT,
  fit         INTEGER,
  added_at    TEXT NOT NULL,
  PRIMARY KEY (student_id, prog_id)
);
/* Programmes the office took off a student's list. The machine's re-pick
   reads this so a counsellor's "not this one" sticks (patch 143). */
CREATE TABLE IF NOT EXISTS shortlist_dismissed (
  student_id  INTEGER NOT NULL,
  prog_id     TEXT NOT NULL,
  at          TEXT NOT NULL,
  PRIMARY KEY (student_id, prog_id)
);
CREATE TABLE IF NOT EXISTS applications (
  student_id  INTEGER NOT NULL,
  prog_id     TEXT NOT NULL,
  stage       INTEGER NOT NULL DEFAULT 0,
  outcome     TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (student_id, prog_id)
);
CREATE TABLE IF NOT EXISTS documents (
  id          INTEGER PRIMARY KEY,
  student_id  INTEGER NOT NULL,
  doc_key     TEXT NOT NULL,
  filename    TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  bytes       INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'wait',
  uploaded_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY,
  student_id  INTEGER NOT NULL,
  sender      TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  file        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_scholarships (
  student_id  INTEGER NOT NULL,
  sch_id      TEXT NOT NULL,
  saved_at    TEXT NOT NULL,
  PRIMARY KEY (student_id, sch_id)
);
CREATE TABLE IF NOT EXISTS orders (
  id          INTEGER PRIMARY KEY,
  student_id  INTEGER,
  reference   TEXT NOT NULL UNIQUE,
  package     TEXT NOT NULL,
  public_unis INTEGER NOT NULL DEFAULT 0,
  gross_paise INTEGER NOT NULL DEFAULT 0,
  name        TEXT,
  email       TEXT,
  phone       TEXT,
  status      TEXT NOT NULL DEFAULT 'paid',
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS enquiries (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  phone       TEXT NOT NULL,
  email       TEXT NOT NULL,
  destination TEXT,
  consent     TEXT,
  source_page TEXT,
  referrer    TEXT,
  created_at  TEXT NOT NULL
);
/* What was said to a lead, and when.
   "How many follow-ups have we done" is the question the office actually
   asks, and it cannot be answered by a status field — a status says where
   something got to, not how much work went into getting it there. One row per
   call, message or note, so the count is real. */
/* An administrator's word to a counsellor about one student.
   NOT a message — a message is something the student can read, and the whole
   point of this is that they cannot. It is a separate table rather than a
   sender value on the messages table because "remember to filter this one out"
   is a rule that gets forgotten exactly once, and the thing that leaks is a
   manager telling somebody their tone was wrong. */
CREATE TABLE IF NOT EXISTS staff_notes (
  id          INTEGER PRIMARY KEY,
  student_id  INTEGER NOT NULL,
  from_id     INTEGER NOT NULL,
  to_id       INTEGER,
  body        TEXT NOT NULL,
  seen        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
/* One row per page served to the public. Who is reading the site and how
   they found it — the referrer, the campaign, the device — and, kept apart,
   which crawlers came by: Google, Bing, and the AI assistants' readers, whose
   visits are the only evidence that ChatGPT or Claude has read a page. No
   address is stored; the visitor column is a hash that changes every day. */
CREATE TABLE IF NOT EXISTS hits (
  id          INTEGER PRIMARY KEY,
  day         TEXT NOT NULL,
  ts          TEXT NOT NULL,
  path        TEXT NOT NULL,
  kind        TEXT NOT NULL,
  source      TEXT NOT NULL DEFAULT '',
  site        TEXT NOT NULL DEFAULT '',
  campaign    TEXT NOT NULL DEFAULT '',
  medium      TEXT NOT NULL DEFAULT '',
  device      TEXT NOT NULL DEFAULT '',
  bot         TEXT NOT NULL DEFAULT '',
  visitor     TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_hits_day ON hits(day, kind);
CREATE TABLE IF NOT EXISTS lead_notes (
  id          INTEGER PRIMARY KEY,
  lead_id     INTEGER NOT NULL,
  who         TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'note',
  body        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS programmes (
  id          TEXT PRIMARY KEY,
  program     TEXT NOT NULL,
  university  TEXT NOT NULL,
  city        TEXT,
  country     TEXT NOT NULL,
  level       TEXT,
  field       TEXT,
  band        TEXT,
  is_public   INTEGER NOT NULL DEFAULT 1,
  fit         INTEGER,
  /* The CGPA this programme asks for, on 10. NULL means it has not been
     stated, and the country's rule applies instead. */
  min_cgpa    REAL,
  total_inr   INTEGER NOT NULL DEFAULT 0,
  url         TEXT,
  intakes     TEXT,
  active      INTEGER NOT NULL DEFAULT 1,
  updated_at  TEXT NOT NULL,
  updated_by  TEXT
);
CREATE TABLE IF NOT EXISTS countries (
  code        TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  flag        TEXT,
  region      TEXT,
  active      INTEGER NOT NULL DEFAULT 1,
  sort        INTEGER NOT NULL DEFAULT 100,
  updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
  id          INTEGER PRIMARY KEY,
  who         TEXT NOT NULL,
  what        TEXT NOT NULL,
  detail      TEXT,
  created_at  TEXT NOT NULL
);
/* The home page's own words and numbers — packages, the headline figures, the
   FAQ, the testimonials. One row per block, the value a JSON document, because
   the shape of a package is going to change and a column per field would mean
   a migration every time somebody wants a new line on a card. */
CREATE TABLE IF NOT EXISTS content (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  who         TEXT,
  updated_at  TEXT NOT NULL
);
/* A blog post.
 *
 * The six posts on glovels.com today are static HTML with a headline, a lead
 * paragraph and a note to ourselves where the article should be. Nobody
 * without a text editor and a deploy can write one, which is the same as
 * saying nobody can.
 *
 * The SEO fields are columns rather than a JSON blob because they are the
 * point: the title Google prints, the sentence under it, the words we are
 * trying to rank for, and the picture that shows when the link is pasted into
 * WhatsApp. A writer who has to open a second screen to fill them in does not
 * fill them in.
 */
CREATE TABLE IF NOT EXISTS posts (
  id           INTEGER PRIMARY KEY,
  slug         TEXT NOT NULL UNIQUE,
  title        TEXT NOT NULL,
  excerpt      TEXT,
  body         TEXT,
  cover        TEXT,
  author       TEXT,
  tag          TEXT,
  status       TEXT NOT NULL DEFAULT 'draft',
  meta_title   TEXT,
  meta_desc    TEXT,
  keywords     TEXT,
  og_image     TEXT,
  read_mins    INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  updated_by   TEXT
);
CREATE TABLE IF NOT EXISTS password_resets (
  token       TEXT PRIMARY KEY,
  student_id  INTEGER NOT NULL,
  expires_at  TEXT NOT NULL,
  used        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
/* A draft the SOP/LOR studio wrote. Kept because a student who writes one at
   eleven at night expects it to be there in the morning, and because the
   counsellor doing the paid rewrite should not have to ask them to paste it. */
CREATE TABLE IF NOT EXISTS drafts (
  id          INTEGER PRIMARY KEY,
  student_id  INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  programme   TEXT NOT NULL DEFAULT '',
  university  TEXT NOT NULL DEFAULT '',
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
/* A conversation with somebody who is not signed in.
   The chat box on the marketing site is the first thing a visitor uses and the
   last place they should be asked to make an account. A chat is identified by a
   random token in a cookie, carries the name and number they gave, and is a
   lead the moment it starts — which is why it is a table of its own rather than
   a shell student record polluting the caseload. */
CREATE TABLE IF NOT EXISTS chats (
  id          INTEGER PRIMARY KEY,
  token       TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT '',
  email       TEXT NOT NULL DEFAULT '',
  page        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'open',
  student_id  INTEGER,
  created_at  TEXT NOT NULL,
  last_at     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id          INTEGER PRIMARY KEY,
  chat_id     INTEGER NOT NULL,
  sender      TEXT NOT NULL,
  body        TEXT NOT NULL,
  who         TEXT NOT NULL DEFAULT '',
  seen_staff  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chatmsg_chat   ON chat_messages(chat_id);
CREATE INDEX IF NOT EXISTS idx_drafts_student  ON drafts(student_id);
CREATE INDEX IF NOT EXISTS idx_sessions_student ON sessions(student_id);
CREATE INDEX IF NOT EXISTS idx_docs_student    ON documents(student_id);
CREATE INDEX IF NOT EXISTS idx_msgs_student    ON messages(student_id);
CREATE INDEX IF NOT EXISTS idx_orders_email    ON orders(email);
`;

const now = () => new Date().toISOString();
/* The lead-note kinds that mean somebody actually spoke to the person (F8). */
const CONTACT_KINDS = new Set(['call', 'whatsapp', 'email', 'meeting']);

/* A university's short name as it may be stored: text, or nothing.
   Five rows reached the public pages reading "undefined" — a programme
   editor fell back to a field that did not exist and String(undefined) was
   written as if somebody had typed it. The words JavaScript prints for
   "nothing" are never a short name, so they are blank here, at the one
   place the column is written. */
const cleanShortName = v => {
  if (v == null) return '';
  const s = String(v).trim();
  return /^(undefined|null|nan)$/i.test(s) ? '' : s;
};

/* A file that belongs to one APPLICATION rather than to the student — the
   screenshot of a submission, the decision letter that came back. The shape is
   owned by server/docs.js (`app:<progId>:proof` / `:decision`); matched here on
   the prefix alone, because this file must not depend on that one to answer
   "is this a document?" — it is asked on every read of every document. */
const isAppFile = key => String(key || '').startsWith('app:');
/* Patch 172 (N17-02): a file a counsellor took out of its slot. The row and
   the bytes stay (re-keyed `removed:<key>`) so the audit log entry points at
   something; no reader of documents or app files sees it. */
const isRemovedFile = key => String(key || '').startsWith('removed:');
/* Patch 177 (item 4): THE SLOT'S STATUS, derived from its files' own states.
   Any verified copy → the document is accepted; else a file still in review
   → in review; else one queried → waiting for a scan; else (every file bad
   or replaced, or none) → wait. Every counter and every checklist reads a
   slot through this and nothing else, so a slot counts ONCE however many
   files it holds. */
/* Patch 177 (item 12): AN OPEN FILE, once. On the books (status active) and
   not closed by the agency on its side. The overview tiles, the team cards'
   caseloads and the money screen all count students through this, so they
   cannot disagree about how many are open. */
const openFile = st => !!st && String(st.status || 'active') === 'active' && Number(st.partner_closed || 0) !== 1;

function slotStatus(files) {
  const st = (files || []).map(f => String((f && f.status) || 'wait'));
  if (st.includes('ok')) return 'ok';
  if (st.includes('wait')) return 'wait';
  if (st.includes('rescan')) return 'rescan';
  return 'wait';
}

/* ------------------------------------------------------------------ sqlite */

function sqliteDriver(file) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');   // survives a hard kill mid-write
  /* 3 Nov (load test): every page view writes a traffic hit; with WAL and
     synchronous=FULL each write waited for the disk. NORMAL is durable past a
     process crash (the WAL is synced at checkpoint), and a hit lost to a
     power cut is the only risk. */
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);

  /* Columns added after the first release. CREATE TABLE IF NOT EXISTS does not
     add a column to a table that already exists, so an existing database would
     silently keep the old shape and fail on the first query that used the new
     one. ALTER TABLE throws when the column is already there — which is the
     signal that this migration has run. */
  ['ALTER TABLE students ADD COLUMN counsellor_id INTEGER',
   /* Patch 325: the lead a WhatsApp or Instagram conversation filed — an
      Instagram message carries no phone or email to find it by. */
   'ALTER TABLE chats ADD COLUMN lead_id INTEGER',
   'ALTER TABLE messages ADD COLUMN read_by_student INTEGER NOT NULL DEFAULT 0',
   'ALTER TABLE messages ADD COLUMN read_by_staff INTEGER NOT NULL DEFAULT 0',
   /* What this person is allowed to change, beyond their own students: a
      comma-separated list of `catalogue` and `content`. Empty for everyone
      until an administrator ticks a box, because "every counsellor can edit
      the prices on the home page" is not a permission model. */
   "ALTER TABLE students ADD COLUMN perms TEXT NOT NULL DEFAULT ''",
   /* Which programmes lead the showcase on the home page, and in what order.
      Chosen on the Catalogue screen. Nothing featured means the grid falls
      back to cheapest-first, which is what it always did. */
   /* The CGPA a student needs for THIS programme, on 10.
      The finder has always preferred a programme's own cut-off over the
      country's — the code reads `p.minCgpa` and falls back to the country rule
      — but the column never existed, so the preference could never fire and
      every programme in a country shared one bar. That is wrong at the level
      it matters: a student with 6.8 is turned away from a whole country when a
      dozen of its universities would have taken them.
      NULL means "not stated", which is different from 0 and is what makes the
      country rule apply. */
   'ALTER TABLE programmes ADD COLUMN min_cgpa REAL',
   'ALTER TABLE programmes ADD COLUMN featured INTEGER NOT NULL DEFAULT 0',
   'ALTER TABLE programmes ADD COLUMN feature_sort INTEGER NOT NULL DEFAULT 0',
   /* The entry requirements a visitor reads before deciding to pay: minimum
      CGPA, the funds to show, accepted tests, work rights, the document list.
      One JSON column rather than thirteen, because the list of facts a country
      cares about changes and a migration per fact is how it stops being kept
      up to date. */
   "ALTER TABLE countries ADD COLUMN facts TEXT NOT NULL DEFAULT ''",
   /* What was actually bought, as JSON. An order used to be one package and a
      total; the a-la-carte services never became an order at all, so a student
      who bought four of them signed in to an empty dashboard. */
   "ALTER TABLE orders ADD COLUMN items TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE orders ADD COLUMN kind TEXT NOT NULL DEFAULT 'package'",
   /* The gateway's own identifiers. Kept because a refund, a chargeback or a
      reconciliation against a Razorpay settlement report is done by THEIR id —
      our reference means nothing at their end. */
   "ALTER TABLE orders ADD COLUMN gateway_order_id TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE orders ADD COLUMN gateway_payment_id TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE orders ADD COLUMN paid_at TEXT NOT NULL DEFAULT ''",
   /* A password somebody else chose is a password that has been read aloud, or
      typed into WhatsApp, or left sitting in an inbox. It gets one use: this
      flag makes the account refuse to do anything until its owner replaces it. */
   "ALTER TABLE students ADD COLUMN must_change INTEGER NOT NULL DEFAULT 0",
   /* What this enquiry is about, in the enquirer's own terms — which programme
      at which university they pressed Apply on. A lead that says only "someone
      from Hyderabad" is a lead the counsellor has to start from nothing. */
   "ALTER TABLE enquiries ADD COLUMN note TEXT NOT NULL DEFAULT ''",
   /* What the student accepted, and when, as one JSON document.
      Not a boolean. "They ticked a box" is evidence of nothing a year later,
      when the terms have been reworded twice — the record has to carry the
      words that were on the screen, the documents as they read that day, and
      a fingerprint that shows neither has been edited since. */
   "ALTER TABLE orders ADD COLUMN accepted TEXT NOT NULL DEFAULT ''",
   /* The instalments, as JSON, and what has actually been received.
      A schedule is not a property of the package — it is a property of THIS
      order, agreed at the checkout and then chased for months, so it has to be
      stored rather than recomputed from a price that may have changed twice by
      the time the last part is collected. */
   "ALTER TABLE orders ADD COLUMN plan TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE orders ADD COLUMN paid_paise INTEGER NOT NULL DEFAULT 0",
   /* WHICH package was bought, not just what it was called at the time.
      An order recorded the package's title, which is editable on the Home page
      screen — so an office that renames "Roadmap" loses the only link between
      an order and the thing it bought. Nothing needed that link until the
      entry tiers arrived, where what a student is owed (three matched
      universities, or ten) is a property of the package and has to be read
      back months later. */
   "ALTER TABLE orders ADD COLUMN package_id TEXT NOT NULL DEFAULT ''",
   /* Where the lead came from — a Facebook ad, a WhatsApp message, a Google
      search, the chat box, a blog post, or somebody who walked in. Every
      enquiry landed in one undifferentiated list, so "which of these is
      working" had no answer at all. Detected from the page and the referrer
      where it can be, set by hand where it cannot. */
   "ALTER TABLE enquiries ADD COLUMN source TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE enquiries ADD COLUMN campaign TEXT NOT NULL DEFAULT ''",
   /* Whose it is, where it got to, and why it stopped. A lead nobody owns is a
      lead nobody calls. */
   "ALTER TABLE enquiries ADD COLUMN owner_id INTEGER",
   "ALTER TABLE enquiries ADD COLUMN status TEXT NOT NULL DEFAULT 'new'",
   "ALTER TABLE enquiries ADD COLUMN lost_reason TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE enquiries ADD COLUMN next_at TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE enquiries ADD COLUMN student_id INTEGER",
   "ALTER TABLE enquiries ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''",
   /* Round 30 Sep (issue 4, DPDP): proof of consent — when, and to what words. */
   "ALTER TABLE enquiries ADD COLUMN consent_at TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE enquiries ADD COLUMN consent_wording TEXT NOT NULL DEFAULT ''",
   /* 2 Oct: HOW MANY TIMES THIS PERSON HAS COME BACK.
      One phone number had eight open leads, one per form it filled in. A
      second enquiry from a number or an email that already has an open lead
      is now filed on that lead as a note (fileEnquiry), and this counts
      them, so the Leads screen can say "returning" instead of listing the
      same student eight times. Zero for a lead that has enquired once. */
   "ALTER TABLE enquiries ADD COLUMN returns INTEGER NOT NULL DEFAULT 0",
   /* Who put this university on the list.
    *
    * One list conflated two different things: what the student liked the look
    * of while browsing, and what their counsellor agreed with them and is
    * going to apply to. They are not the same list and they do not carry the
    * same weight — the second is what the package delivered and what a
    * guarantee attaches to.
    *
    * Defaults to 'office' rather than 'student', because every row that
    * already exists was written either by the purchase match or by a
    * counsellor. Calling those 'student' would move somebody's real shortlist
    * into a list of idle interest. */
   "ALTER TABLE shortlist ADD COLUMN added_by TEXT NOT NULL DEFAULT 'office'",
   /* Patch 153. A fourth owner, 'held': the machine picked it but a person
      has to look at it first — restricted admission, English cleared only by
      an MOI letter, a requirement the student has not answered. The reason is
      kept with the row so the counsellor's screen can say why without
      re-running the matcher, and so the student can be told "special
      conditions" without being told the name. */
   "ALTER TABLE shortlist ADD COLUMN hold_reason TEXT NOT NULL DEFAULT ''",
   /* Patch 162: the matcher's order. Picks share one added_at, so without
      this the "best three" came back in whatever order SQLite felt like. */
   "ALTER TABLE shortlist ADD COLUMN rank INTEGER NOT NULL DEFAULT 0",
   /* 11 Oct (round 165): what kind of row the office took off — 'matched'
      frees a place in the package that a hand-added row then fills (a swap);
      an 'office' or 'student' row taken off frees nothing. Rows dismissed
      before this column existed were the machine's: that is what the table
      was made for (patch 143). */
   "ALTER TABLE shortlist_dismissed ADD COLUMN was TEXT NOT NULL DEFAULT 'matched'",
   /* One row per device a member of staff has allowed notifications on. The
      endpoint is the identity — a browser that rotates a subscription gives us
      a new endpoint, and the old one starts returning 410, which is how dead
      ones get cleaned up. */
   `CREATE TABLE IF NOT EXISTS push_subs (
      endpoint    TEXT PRIMARY KEY,
      staff_id    INTEGER NOT NULL,
      p256dh      TEXT NOT NULL,
      auth        TEXT NOT NULL,
      agent       TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL
    )`,
   /* Where a student is in their life with us.
    *
    *   active     on the books
    *   completed  the services were delivered and there is nothing left to do
    *   left       they stopped part-way
    *
    * It is one column and it decides three things: whether they can sign in,
    * whether they are in a counsellor's caseload, and — the one that matters to
    * the office — whether money still owed is PENDING or LOST. Those two are
    * the same number until somebody says which it is, and nobody ever does
    * unless the screen asks. */
   "ALTER TABLE students ADD COLUMN status TEXT NOT NULL DEFAULT 'active'",
   "ALTER TABLE students ADD COLUMN closed_at TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE students ADD COLUMN close_note TEXT NOT NULL DEFAULT ''",
   /* Patch 338: who closed the file, for the Students board's Closed view. */
   "ALTER TABLE students ADD COLUMN closed_by TEXT NOT NULL DEFAULT ''",
   "CREATE INDEX IF NOT EXISTS idx_push_staff ON push_subs(staff_id)",
   'CREATE INDEX IF NOT EXISTS idx_prog_active ON programmes(active)',
   /* Patch 185: each gateway order made for one of ours — what it charges, in
      which currency, and for which part — so the webhook checks the amount the
      gateway was ASKED for (a USD order reports cents, not paise) and settles
      the right part. INR is still the order's truth (gross_paise). */
   `CREATE TABLE IF NOT EXISTS gateway_orders (
      gateway_order_id TEXT PRIMARY KEY,
      reference        TEXT NOT NULL,
      part_n           INTEGER,
      currency         TEXT NOT NULL DEFAULT 'INR',
      amount_minor     INTEGER NOT NULL,
      inr_paise        INTEGER NOT NULL,
      created_at       TEXT NOT NULL DEFAULT ''
    )`,
   "CREATE INDEX IF NOT EXISTS idx_lead_notes ON lead_notes(lead_id)",
   /* After the ALTERs, not in the schema above: the schema runs first, and an
      index on a column that does not exist yet fails on every fresh database. */
   /* The agency that introduced this student, and it never changes.
      DELIBERATELY separate from counsellor_id: a partner is not a replacement
      for a Glovels counsellor, it is who the student came from. A
      partner-sourced student has both, and anything that collapses the two
      into one field will have to be undone the first time a partner sends
      somebody Glovels has to work on directly. */
   'ALTER TABLE students ADD COLUMN partner_id INTEGER',
   /* Patch 289: WHICH LOGIN AT THE AGENCY holds this student. An agency now
      has one admin and up to ten counsellors; a counsellor sees the students
      they hold, the admin sees them all and can move one to another
      counsellor. NULL means the agency's admin holds it — which is every
      student added before this existed. Only meaningful on a student row
      whose partner_id is set; it always names a partner login of that same
      agency. */
   'ALTER TABLE students ADD COLUMN partner_owner_id INTEGER',
   /* A partner's own mark, shown in their portal in place of the Glovels one.
      Held as a data URL rather than a file so there is no second upload path
      to authorise, and capped small — this is a logo, not an asset library. */
   "ALTER TABLE students ADD COLUMN logo TEXT NOT NULL DEFAULT ''",
   /* An agency closing a finished file. It hides the row from THEIR book and
      nothing else — we keep the student, the counsellor keeps the case, and
      the student keeps their login. Which is why this is a partner-scoped
      column and not a status on the student. */
   'ALTER TABLE students ADD COLUMN partner_closed INTEGER NOT NULL DEFAULT 0',
   /* What applying to this university costs the student through us.
      'free'    we are partnered, or it is a German public place — they pay
                us nothing to apply. They still pay the university whatever
                the university charges.
      'package' we are not partnered, so the application is charged for.

      This replaces is_public as the axis the screens filter on. is_public is
      a German fact — 153 of the 171 rows are German public places and the
      other six destinations have no public row at all — so "Public only" on
      any country but Germany showed an empty screen, and a package promising
      public universities delivered nothing there.

      is_public stays: it is true, it is on the sheet, and the CGPA rules read
      it. It is simply no longer what the student is asked to choose between. */
   "ALTER TABLE programmes ADD COLUMN fee_model TEXT NOT NULL DEFAULT ''",
   /* The grade this programme asks for ON THE GERMAN SCALE, 1.0 best to 4.0
      pass. A separate column from min_cgpa and never mixed with it: the two
      run in OPPOSITE directions, so a German 2.5 dropped into min_cgpa would
      be read as "needs 2.5 out of 10" and let every applicant through.
      NULL means the programme has not stated one. */
   'ALTER TABLE programmes ADD COLUMN german_gpa REAL',
   /* Where an active programme is allowed to show.
      "We do not want to display everything on the site — we show them when
       someone searches on Google, or on our site. Otherwise the list will be
       very big, with 100k universities, as in future all universities will be
       added to the catalogue. For display in different countries we can show
       some."
      0  on the site: in the home-page finder, on the /university list, and
         on its own page.
      1  search only: its university has a page, the page is in the sitemap
         and comes up when a student types the name in the search box — but
         it is not in the finder and not on any list. This is how a catalogue
         of a hundred thousand rows stays a home page of a hundred.
      Separate from `active` on purpose: hidden is hidden, and an office that
      has learned "on the site / hidden" keeps both words. */
   'ALTER TABLE programmes ADD COLUMN search_only INTEGER NOT NULL DEFAULT 0',
   /* What the university is CALLED — TU Dortmund, HAW Kiel, BHT Berlin.
      Typed by the office in the catalogue sheet, blank for every row outside
      Germany, and blank means "use the full name" rather than "abbreviate it
      yourself". Nothing derives one: FH Kiel and HAW Kiel are two different
      institutions, and a rule that turns one into the other cannot be
      corrected by the person who noticed. */
   "ALTER TABLE programmes ADD COLUMN short_name TEXT NOT NULL DEFAULT ''",
   /* The posts a writer chose to send the reader to next, as slugs, in the
      order they chose them. Picked while writing rather than computed from
      tags — "related posts should be selected while writing the blog" — because
      the person who wrote the guide knows which one answers the next question
      and a tag match does not. */
   "ALTER TABLE posts ADD COLUMN related TEXT NOT NULL DEFAULT ''",
   /* WHAT IS ACTUALLY HAPPENING ON THIS ONE APPLICATION, in a counsellor's own
      words. "A status update text box for each application."
      *
      * The stage says which of five steps it has reached and the outcome says
      * what the university answered. Neither can say "their portal was down on
      * Friday, we filed on Monday and the reference is TUM-4471" — and that is
      * the sentence a student writes in asking for. Without somewhere to put
      * it, it went into the chat, where it scrolled away from the application
      * it was about. */
   "ALTER TABLE applications ADD COLUMN note TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE applications ADD COLUMN note_at TEXT NOT NULL DEFAULT ''",
   /* Round 30 Sep (issue 3): an office-only note, never shown to the student. */
   "ALTER TABLE applications ADD COLUMN internal_note TEXT NOT NULL DEFAULT ''",
   /* WHO PUT THIS FILE HERE — 'student' or 'staff'.
      *
      * Asked because the answer decides who may take it away again. A student
      * may remove anything they uploaded, and must not be able to remove what
      * their counsellor put on the file: a submission confirmation, a decision
      * letter, a document the office produced. Before this the row could not
      * say, so the rule had to be guessed from the KEY — which worked for the
      * `app:` files and for nothing else.
      *
      * Defaults to 'student' so every row written before this column existed
      * reads as the student's own, which is what almost all of them are and
      * the answer that takes nothing away from anybody. */
   "ALTER TABLE documents ADD COLUMN uploaded_by TEXT NOT NULL DEFAULT 'student'",
   /* Patch 172 (N17-02): the counsellor's word on ONE FILE — '' (not looked
      at on its own), 'ok' (accepted: this file is the verified copy) or
      'rescan' (queried). The slot keeps its own status as before; this is what
      lets an older file be opened, accepted or queried without the newest one
      answering for it. */
   "ALTER TABLE documents ADD COLUMN verdict TEXT NOT NULL DEFAULT ''",
   /* Patch 172 (15 Oct, item 7): a lead an administrator took out of the book.
      '' = in the book. Archived leads are hidden from every list and alert and
      can be restored; only an archived lead can be deleted for good. */
   "ALTER TABLE enquiries ADD COLUMN archived_at TEXT NOT NULL DEFAULT ''",
   "CREATE INDEX IF NOT EXISTS idx_students_partner ON students(partner_id)",
   "CREATE INDEX IF NOT EXISTS idx_orders_gateway ON orders(gateway_order_id)",
   /* Patch 342: the Students and Partners lists look up each student's
      orders and converted lead; without these each lookup reads the table. */
   "CREATE INDEX IF NOT EXISTS idx_orders_student ON orders(student_id)",
   "CREATE INDEX IF NOT EXISTS idx_enquiries_student ON enquiries(student_id, status)",
   /* Patch 343: COMMENTS — staff-only notes about a student, on the Students
      list and in the file. Never in a student's or a partner's response. */
   `CREATE TABLE IF NOT EXISTS student_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      author_id INTEGER NOT NULL,
      author_name TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      mentions TEXT NOT NULL DEFAULT '[]',
      seen_by TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      deleted_at TEXT
    )`,
   "CREATE INDEX IF NOT EXISTS idx_comments_student ON student_comments(student_id)",
   "ALTER TABLE student_comments ADD COLUMN from_note_id INTEGER",
   "CREATE INDEX IF NOT EXISTS idx_comments_note ON student_comments(from_note_id)",
   /* Patch 349: a comment its author changed afterwards — when, and by whom. */
   "ALTER TABLE student_comments ADD COLUMN edited_at TEXT",
   "ALTER TABLE student_comments ADD COLUMN edited_by INTEGER",
   /* Patch 351: "Glovels does not email this student", and a student the
      office added for an agency — who, and when. */
   "ALTER TABLE students ADD COLUMN no_email INTEGER NOT NULL DEFAULT 0",
   "ALTER TABLE students ADD COLUMN staff_added_by_id INTEGER",
   "ALTER TABLE students ADD COLUMN staff_added_by TEXT",
   "ALTER TABLE students ADD COLUMN staff_added_at TEXT",
   /* Patch 344: the seven stages. The student's stage and status, and every
      change made to them (the staff Activity and Undo). */
   "ALTER TABLE students ADD COLUMN stage7 TEXT",
   `CREATE TABLE IF NOT EXISTS stage_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      by_id INTEGER,
      by_name TEXT NOT NULL DEFAULT '',
      at TEXT NOT NULL,
      what TEXT NOT NULL,
      from_label TEXT NOT NULL DEFAULT '',
      to_label TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      batch TEXT NOT NULL DEFAULT '',
      before_json TEXT,
      after_json TEXT,
      undone INTEGER NOT NULL DEFAULT 0
    )`,
   "CREATE INDEX IF NOT EXISTS idx_stage_changes_student ON stage_changes(student_id)",
   /* Patch 346: THE LEADS PAGE AS A WORK QUEUE. One stage per lead (the
      status column: new, contacted, interested, converted, lost), what was
      agreed next, why it closed, why it was archived and which lead a
      duplicate was folded into. Contacts, comments and history stay on the
      lead_notes thread, with the outcome of a contact, who wrote it (by id,
      for "only the author deletes"), @mentions, and where a copied entry came
      from. lead_changes holds what one action did, so Undo puts it back. */
   "ALTER TABLE enquiries ADD COLUMN next_what TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE enquiries ADD COLUMN close_note TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE enquiries ADD COLUMN close_by TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE enquiries ADD COLUMN close_at TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE enquiries ADD COLUMN archive_reason TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE enquiries ADD COLUMN archive_by TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE enquiries ADD COLUMN archive_by_id INTEGER",
   "ALTER TABLE enquiries ADD COLUMN dup_of INTEGER",
   "ALTER TABLE enquiries ADD COLUMN updated_by TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE enquiries ADD COLUMN lb_migrated TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE lead_notes ADD COLUMN outcome TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE lead_notes ADD COLUMN by_id INTEGER",
   "ALTER TABLE lead_notes ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]'",
   "ALTER TABLE lead_notes ADD COLUMN seen_by TEXT NOT NULL DEFAULT '[]'",
   "ALTER TABLE lead_notes ADD COLUMN from_dup TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE lead_notes ADD COLUMN deleted_at TEXT",
   /* Patch 347: a query on a document file carries a reason and a message
      the student reads on their Documents screen and in the email. */
   "ALTER TABLE documents ADD COLUMN query_reason TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE documents ADD COLUMN query_msg TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE documents ADD COLUMN query_by TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE documents ADD COLUMN query_at TEXT NOT NULL DEFAULT ''",
   /* Patch 347: "Uploaded by <name>" on a file the office put up. */
   "ALTER TABLE documents ADD COLUMN uploaded_name TEXT NOT NULL DEFAULT ''",
   /* Patch 356: Letters & CV — one row per SOP, motivation letter, LOR or
      Academic CV Glovels writes for a student. The columns the lists filter
      on are columns; the rest (universities, versions, history, comments,
      the recommender, the due date set by hand) is one JSON document, and
      `rev` goes up on every change so two people acting at once are told. */
   `CREATE TABLE IF NOT EXISTS letter_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'tostart',
      writer_id INTEGER,
      reviewer_id INTEGER,
      data TEXT NOT NULL DEFAULT '{}',
      rev INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
   "CREATE INDEX IF NOT EXISTS idx_letter_items_student ON letter_items(student_id)",
   "CREATE INDEX IF NOT EXISTS idx_letter_items_writer ON letter_items(writer_id)",
   "CREATE INDEX IF NOT EXISTS idx_letter_items_reviewer ON letter_items(reviewer_id)",
   `CREATE TABLE IF NOT EXISTS lead_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      by_id INTEGER,
      at TEXT NOT NULL,
      what TEXT NOT NULL DEFAULT '',
      before_json TEXT NOT NULL DEFAULT '[]',
      after_json TEXT NOT NULL DEFAULT '{}',
      added_notes TEXT NOT NULL DEFAULT '[]',
      hidden_notes TEXT NOT NULL DEFAULT '[]',
      undone INTEGER NOT NULL DEFAULT 0
    )`,
   /* The catalogue at the size it is going to be — "200k universities".
      Every question the site asks of it is answered by the database on an
      index, never by reading the table into memory:
        uni_slug   the university's page address, so /university/<slug> is one
                   indexed read; derived from the name in saveProgramme.
        the composite indexes  the on-site rows, a country's rows, a
                   university's rows.
        prog_fts   a full-text index over the words a student types — name,
                   short name, city, programme, field — kept in step by
                   saveProgramme/deleteProgramme and rebuilt on start when it
                   is out of step (an old database, a crash mid-write). */
   "ALTER TABLE programmes ADD COLUMN uni_slug TEXT NOT NULL DEFAULT ''",
   'CREATE INDEX IF NOT EXISTS idx_prog_slug ON programmes(uni_slug, active)',
   'CREATE INDEX IF NOT EXISTS idx_prog_site ON programmes(active, search_only, country)',
   'CREATE INDEX IF NOT EXISTS idx_prog_country ON programmes(country, active, search_only, uni_slug)',
   /* The office's table walks the catalogue in name order, a page at a time;
      without this the first page is a sort of every row. */
   'CREATE INDEX IF NOT EXISTS idx_prog_order ON programmes(uni_slug, program)',
   "CREATE VIRTUAL TABLE IF NOT EXISTS prog_fts USING fts5(id UNINDEXED, university, short_name, city, program, field, tags, tokenize='unicode61 remove_diacritics 2')",
   /* Ten thousand posts: the lists (the public index, the office's list, the
      sitemap) read a page of them without the bodies, so the word count a
      list prints is a column kept at save time rather than a body read. */
   'ALTER TABLE posts ADD COLUMN words INTEGER NOT NULL DEFAULT 0',
   'DROP INDEX IF EXISTS idx_posts_status',
   'CREATE INDEX IF NOT EXISTS idx_posts_live ON posts(status, published_at, id, words)',
   'CREATE INDEX IF NOT EXISTS idx_posts_updated ON posts(updated_at, id)',
   /* Round 178 (SEO, B5): the date the CONTENT last changed in a way worth
      telling a reader about — dateModified, the visible "Updated" line and the
      sitemap <lastmod>. Set only when the writer ticks "This is a significant
      content update"; updated_at goes on recording every save for the office. */
   "ALTER TABLE posts ADD COLUMN modified_at TEXT NOT NULL DEFAULT ''",
   /* ---- one row per piece of work owed to a student ----
    *
    * The alerts engine next door is deliberately not stored: an alert is a
    * fact about the data and recomputing it is how it stays true. A task is
    * the other thing. It has a state somebody set — started, done, blocked —
    * and a date somebody agreed to. There is nothing to recompute it FROM, so
    * it is a table.
    *
    *   owner_id    who owes it. Copied from the student's counsellor when the
    *               task is made, and kept, so reassigning a student does not
    *               quietly rewrite who was late last month. NULL means it
    *               follows whoever holds the file today.
    *   prog_id     set on the tasks there is one of per university — the
    *               submission. That university's own deadline is then the
    *               date this task works backwards from.
    *   due_at      a day, not a moment. Worked out once at creation and then
    *               left alone unless the deadline it came from moves.
    *   due_basis   'sla' if it is N days from the start, 'deadline' if it is
    *               N days before a university's closing date. The screen says
    *               which, because "why is this due Tuesday" is the first
    *               question anybody asks.
    *   breached_at stamped when the late notice went out, so it goes out once
    *               and not every ten minutes for the rest of the month.
    */
   `CREATE TABLE IF NOT EXISTS tasks (
      id          INTEGER PRIMARY KEY,
      student_id  INTEGER NOT NULL,
      owner_id    INTEGER,
      task_key    TEXT NOT NULL,
      title       TEXT NOT NULL,
      prog_id     TEXT NOT NULL DEFAULT '',
      due_at      TEXT,
      due_basis   TEXT NOT NULL DEFAULT 'sla',
      status      TEXT NOT NULL DEFAULT 'open',
      note        TEXT NOT NULL DEFAULT '',
      source      TEXT NOT NULL DEFAULT 'auto',
      done_at     TEXT,
      done_by     INTEGER,
      breached_at TEXT,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    )`,
   'CREATE INDEX IF NOT EXISTS idx_tasks_student ON tasks(student_id, due_at)',
   'CREATE INDEX IF NOT EXISTS idx_tasks_owner ON tasks(owner_id, status, due_at)',
   'CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(status, due_at)',
   /* A task made twice is a task somebody does twice. The generator reads this
      index to ask whether it has already been here; uniqueness itself is
      enforced in syncTasks, because the json driver has no indexes at all and
      a rule only one of the two drivers keeps is not a rule. */
   'CREATE INDEX IF NOT EXISTS idx_tasks_key ON tasks(student_id, task_key, prog_id)',
   /* ---- a word to a counsellor becomes a question with an answer ----
    *
    * "Admin should be able to monitor the student process and ask questions
    *  to counsellor — why this has not happened, why this much delay, what
    *  you have done since one week, what tasks you have completed."
    *
    * The first half of that the system answers itself, off the tasks table.
    * The second half needs a person, and a question nobody can reply to is
    * not a question — it is a complaint with no record of the answer. These
    * four columns turn the existing one-way note into a thread:
    *
    *   kind        'note' as before, 'question' when an answer is expected,
    *               'answer' for the reply to one.
    *   parent_id   which question this answers.
    *   task_id     which piece of work it is about, when it is about one, so
    *               "why has this not happened" carries what "this" was.
    *   answered_at stamped on the QUESTION when its first answer arrives, so
    *               "asked four days ago, still nothing back" is one read
    *               rather than a join nobody remembers to write.
    */
   "ALTER TABLE staff_notes ADD COLUMN kind TEXT NOT NULL DEFAULT 'note'",
   'ALTER TABLE staff_notes ADD COLUMN parent_id INTEGER',
   'ALTER TABLE staff_notes ADD COLUMN task_id INTEGER',
   'ALTER TABLE staff_notes ADD COLUMN answered_at TEXT',
   'CREATE INDEX IF NOT EXISTS idx_notes_open ON staff_notes(kind, answered_at)',
   /* WHEN THEY AGREED TO THE TERMS.
    *
    * The box on the create-account screen was a gate in the browser and
    * nowhere else: the server never read it and never wrote it down, so an
    * account carried no evidence that anybody had agreed to anything. An
    * order records its consent line; an account did not. The date is the
    * whole record — empty means no agreement was captured, which is the
    * honest state for every account made before this. */
   "ALTER TABLE students ADD COLUMN terms_at TEXT NOT NULL DEFAULT ''",
   /* Who actually sent a message.
    *
    * `sender` only ever says 'me' or 'them', so a sentence a counsellor typed
    * and an automatic notice were the same thing on the student's screen.
    * lead_notes has carried the author's name since it was written; this is
    * the same column, arriving late. Empty on every old row, because it
    * cannot be worked out after the fact without inventing it. */
   "ALTER TABLE messages ADD COLUMN author TEXT NOT NULL DEFAULT ''",
   /* What a programme asks for beyond a grade — IELTS, German level, the
      bachelor's it wants, tuition per semester and the rest — as ONE JSON
      record, the way `intakes` is. server/reqs.js is the only file that knows
      what is inside it. Blank means not stated, never zero. */
   "ALTER TABLE programmes ADD COLUMN reqs TEXT NOT NULL DEFAULT ''",
   /* Round 30 Sep (issue 7): the old welcome opened "Hi! I am Kavya" — the demo
      counsellor — whoever was really assigned. Reworded where it was sent. */
   "UPDATE messages SET body = 'Welcome — your counsellor has your profile open. Once your documents are verified they will confirm the shortlist with you on a call.' WHERE body LIKE 'Hi! I am Kavya, your counsellor%'",
   /* Round 30 Sep (issue 12): files accepted before the type rules existed
      (.txt, .html, a .docx passport) go back for a proper scan. */
   "UPDATE documents SET status = 'rescan' WHERE status = 'ok' AND doc_key NOT LIKE 'app:%' AND NOT (lower(filename) LIKE '%.pdf' OR lower(filename) LIKE '%.jpg' OR lower(filename) LIKE '%.jpeg' OR lower(filename) LIKE '%.png' OR lower(filename) LIKE '%.heic' OR lower(filename) LIKE '%.heif' OR lower(filename) LIKE '%.doc' OR lower(filename) LIKE '%.docx')",
   "UPDATE documents SET status = 'rescan' WHERE status = 'ok' AND (doc_key LIKE 'passport%' OR doc_key LIKE 'photo%') AND (lower(filename) LIKE '%.doc' OR lower(filename) LIKE '%.docx')",
   /* 1 Oct: every private university is free to apply — 120 rows were marked
      "Package" by the sheet and sat on the free-to-apply tab badged otherwise. */
   "UPDATE programmes SET fee_model = 'free' WHERE is_public = 0 AND fee_model <> 'free'",
   /* 8 Oct (F2): every rupee that moved, as its own row.
    *
    * The order carried a running total and the plan carried a status per
    * part, and that was the whole record — "₹30,000 arrived" with no date,
    * no method and nobody's name on it. A payment is a fact of its own: who
    * took it, how (cash, bank, UPI, card), against which part, under what
    * reference. A refund is the same row with a negative amount and
    * kind 'refund'. The order's totals are still kept on the order, so every
    * screen that read them keeps working; this is the ledger behind them. */
   `CREATE TABLE IF NOT EXISTS payments (
      id          INTEGER PRIMARY KEY,
      order_ref   TEXT NOT NULL,
      student_id  INTEGER,
      paise       INTEGER NOT NULL,
      at          TEXT NOT NULL,
      method      TEXT NOT NULL DEFAULT 'other',
      reference   TEXT NOT NULL DEFAULT '',
      note        TEXT NOT NULL DEFAULT '',
      by_staff    TEXT NOT NULL DEFAULT '',
      kind        TEXT NOT NULL DEFAULT 'payment',
      part_n      INTEGER,
      created_at  TEXT NOT NULL
    )`,
   'CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_ref)',
   /* Money given back, kept apart from money received. A refund does not
      un-pay a part — the part WAS paid, on a date, by a method — so what came
      back is its own figure and "received" is the difference. */
   'ALTER TABLE orders ADD COLUMN refunded_paise INTEGER NOT NULL DEFAULT 0',
   /* Patch 190: 'export' for a buyer abroad paying in foreign currency —
      export of services, zero-rated, so the price carries no GST. */
   "ALTER TABLE orders ADD COLUMN tax_mode TEXT NOT NULL DEFAULT ''",
   /* Patch 237: the currency the buyer chose, what that came to in it at the
      time, and where they said they live — so an order in euros is shown in
      euros even before any payment gateway is switched on. */
   "ALTER TABLE orders ADD COLUMN currency TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE orders ADD COLUMN local_minor INTEGER NOT NULL DEFAULT 0",
   "ALTER TABLE orders ADD COLUMN residence TEXT NOT NULL DEFAULT ''",
   /* 10 Oct: the office's tags on a programme — "No German Required;
      MOI Accepted; TU Munich; Data" — semicolon-separated values from the
      tag dictionary (assets/tags-de.json, server/tags.js). Blank means
      none imported yet, and server/tags.js derives a set from the row's own
      fields so the tag search works before and without the import. */
   "ALTER TABLE programmes ADD COLUMN tags TEXT NOT NULL DEFAULT ''",
   /* Round 178 (owner, 30 Oct): a fee taken from an agent portal (Crizac,
      ApplyBoard, UCOL) is INDICATIVE — the counsellor sees it, flagged; a
      visitor or a student never does (api.js /api/catalogue, serve.js
      university and destination pages). 1 = indicative. */
   'ALTER TABLE programmes ADD COLUMN fee_indicative INTEGER NOT NULL DEFAULT 0',
   /* Round 178 (F8): who awards the degree when it is not the campus — a UK,
      US, French, Italian or Dutch degree taught at a German private campus.
      Blank = the university itself. */
   "ALTER TABLE programmes ADD COLUMN awarding_body TEXT NOT NULL DEFAULT ''",
   /* Round 178 (BUG-092): AN APPLICATION'S HISTORY, one row per change.
      The applications row holds where it is NOW — stage, outcome, the latest
      note — and every save overwrote the one before, undated and unsigned.
      This is the record of how it got there: who, when, from what to what.
      kind: created | stage | outcome | note | internal_note | removed.
      `from_val` / `to_val` because FROM and TO are SQL words. */
   `CREATE TABLE IF NOT EXISTS application_events (
      id          INTEGER PRIMARY KEY,
      student_id  INTEGER NOT NULL,
      prog_id     TEXT NOT NULL,
      at          TEXT NOT NULL,
      who         TEXT NOT NULL DEFAULT '',
      who_role    TEXT NOT NULL DEFAULT '',
      kind        TEXT NOT NULL,
      from_val    TEXT NOT NULL DEFAULT '',
      to_val      TEXT NOT NULL DEFAULT '',
      text        TEXT NOT NULL DEFAULT ''
    )`,
   'CREATE INDEX IF NOT EXISTS idx_appev_student ON application_events(student_id, prog_id)',
   /* Round 178 (BUG-094): 'msg' is a person writing; 'notice' is the system
      saying something happened (a university added, a document asked for, a
      payment received). Notices live in the Activity timeline, not in the
      conversation, and no unread counter counts them. */
   "ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'msg'",
   /* Patch 187: the visitor's country (two letters, from their IP), for the
      Traffic screen's "Visitors by country". The address itself is never kept. */
   "ALTER TABLE hits ADD COLUMN country TEXT NOT NULL DEFAULT ''",
   /* Patch 201: who is what, and where.
      super       an administrator who may also manage administrators, money,
                  settings, keys, backups and the catalogue export
      manager     a counsellor account that is a COUNTRY ADMIN: it sees every
                  student going to its countries, not only its own
      staff_kind  employee | external | b2b — said on the team screen
      scope       the study destinations this person works on, as two-letter
                  codes ("DE,CA"); empty means every country */
   "ALTER TABLE students ADD COLUMN super INTEGER NOT NULL DEFAULT 0",
   "ALTER TABLE students ADD COLUMN manager INTEGER NOT NULL DEFAULT 0",
   "ALTER TABLE students ADD COLUMN staff_kind TEXT NOT NULL DEFAULT ''",
   "ALTER TABLE students ADD COLUMN scope TEXT NOT NULL DEFAULT ''",
   /* Patch 204 (marketing): the channel, campaign, landing page and country
      a lead, an account or an order arrived through — copied from the
      visitor's first-touch cookie when the record is made. */
   `CREATE TABLE IF NOT EXISTS attribution (
      id          INTEGER PRIMARY KEY,
      subject     TEXT NOT NULL,
      subject_id  INTEGER NOT NULL,
      source      TEXT NOT NULL DEFAULT '',
      site        TEXT NOT NULL DEFAULT '',
      campaign    TEXT NOT NULL DEFAULT '',
      medium      TEXT NOT NULL DEFAULT '',
      landing     TEXT NOT NULL DEFAULT '',
      country     TEXT NOT NULL DEFAULT '',
      first_day   TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL
    )`,
   'CREATE INDEX IF NOT EXISTS idx_attr_subject ON attribution(subject, subject_id)',
   /* One click (or one "stayed and read") on a public page. No person in it. */
   `CREATE TABLE IF NOT EXISTS events (
      id          INTEGER PRIMARY KEY,
      day         TEXT NOT NULL,
      ts          TEXT NOT NULL,
      visitor     TEXT NOT NULL DEFAULT '',
      path        TEXT NOT NULL DEFAULT '',
      name        TEXT NOT NULL,
      label       TEXT NOT NULL DEFAULT '',
      target      TEXT NOT NULL DEFAULT '',
      channel     TEXT NOT NULL DEFAULT '',
      campaign    TEXT NOT NULL DEFAULT '',
      country     TEXT NOT NULL DEFAULT '',
      device      TEXT NOT NULL DEFAULT ''
    )`,
   'CREATE INDEX IF NOT EXISTS idx_events_day ON events(day)',
   /* Every search a visitor ran — the finder's boxes or the quick search —
      and how many programmes it found. The ones that found NOTHING are the
      product team's list of universities and programmes to add. */
   `CREATE TABLE IF NOT EXISTS searches (
      id          INTEGER PRIMARY KEY,
      day         TEXT NOT NULL,
      ts          TEXT NOT NULL,
      visitor     TEXT NOT NULL DEFAULT '',
      kind        TEXT NOT NULL DEFAULT 'finder',
      q           TEXT NOT NULL DEFAULT '',
      dest        TEXT NOT NULL DEFAULT '',
      level       TEXT NOT NULL DEFAULT '',
      field       TEXT NOT NULL DEFAULT '',
      filters     TEXT NOT NULL DEFAULT '',
      results     INTEGER NOT NULL DEFAULT 0,
      country     TEXT NOT NULL DEFAULT '',
      channel     TEXT NOT NULL DEFAULT ''
    )`,
   'CREATE INDEX IF NOT EXISTS idx_searches_day ON searches(day)',
   /* Patch 208: whose search, when they were signed in. */
   'ALTER TABLE searches ADD COLUMN student_id INTEGER',
   /* Patch 206: a call booked from the website. `at` is the instant (UTC);
      the office and the student each read it on their own clock. */
   `CREATE TABLE IF NOT EXISTS bookings (
      id          INTEGER PRIMARY KEY,
      at          TEXT NOT NULL,
      minutes     INTEGER NOT NULL DEFAULT 30,
      enquiry_id  INTEGER,
      name        TEXT NOT NULL DEFAULT '',
      email       TEXT NOT NULL DEFAULT '',
      phone       TEXT NOT NULL DEFAULT '',
      destination TEXT NOT NULL DEFAULT '',
      tz          TEXT NOT NULL DEFAULT '',
      owner_id    INTEGER,
      status      TEXT NOT NULL DEFAULT 'booked',
      mode        TEXT NOT NULL DEFAULT '',
      link        TEXT NOT NULL DEFAULT '',
      sent_at     TEXT NOT NULL DEFAULT '',
      note        TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL DEFAULT ''
    )`,
   'CREATE INDEX IF NOT EXISTS idx_bookings_at ON bookings(at)',
   /* What a month of advertising cost, per channel (and campaign/country). */
   `CREATE TABLE IF NOT EXISTS ad_spend (
      id           INTEGER PRIMARY KEY,
      month        TEXT NOT NULL,
      channel      TEXT NOT NULL,
      campaign     TEXT NOT NULL DEFAULT '',
      country      TEXT NOT NULL DEFAULT '',
      amount_minor INTEGER NOT NULL DEFAULT 0,
      currency     TEXT NOT NULL DEFAULT 'INR',
      note         TEXT NOT NULL DEFAULT '',
      by_name      TEXT NOT NULL DEFAULT '',
      source       TEXT NOT NULL DEFAULT 'manual',
      created_at   TEXT NOT NULL
    )`,
   /* patch 265: the website in nine languages (server/i18n.js). The English
      of every unit once; a translation of it per language; which page
      family each unit was seen on; and a post translated whole. */
   `CREATE TABLE IF NOT EXISTS i18n_src (
      hash        TEXT PRIMARY KEY,
      src         TEXT NOT NULL,
      kind        TEXT NOT NULL DEFAULT 'html',
      page        TEXT NOT NULL DEFAULT '',
      skip        INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL
    )`,
   `CREATE TABLE IF NOT EXISTS i18n_units (
      hash        TEXT NOT NULL,
      lang        TEXT NOT NULL,
      text        TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'pending',
      note        TEXT NOT NULL DEFAULT '',
      updated_at  TEXT NOT NULL DEFAULT '',
      updated_by  TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (hash, lang)
    )`,
   'CREATE INDEX IF NOT EXISTS idx_i18n_units_lang ON i18n_units(lang, status)',
   `CREATE TABLE IF NOT EXISTS i18n_pages (
      page        TEXT NOT NULL,
      hash        TEXT NOT NULL,
      js          INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (page, hash)
    )`,
   `CREATE TABLE IF NOT EXISTS post_i18n (
      post_id     INTEGER NOT NULL,
      lang        TEXT NOT NULL,
      title       TEXT NOT NULL DEFAULT '',
      excerpt     TEXT NOT NULL DEFAULT '',
      meta_title  TEXT NOT NULL DEFAULT '',
      meta_desc   TEXT NOT NULL DEFAULT '',
      body        TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'pending',
      src_hash    TEXT NOT NULL DEFAULT '',
      note        TEXT NOT NULL DEFAULT '',
      updated_at  TEXT NOT NULL DEFAULT '',
      updated_by  TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (post_id, lang)
    )`,
   "ALTER TABLE students ADD COLUMN lang TEXT NOT NULL DEFAULT ''",
   /* Patch 275: crawler hits counted per day and crawler, not one row each —
      ClaudeBot alone wrote 220,000 rows in two days, and every Traffic and
      Marketing screen read them all back. */
   `CREATE TABLE IF NOT EXISTS bot_days (
      day     TEXT NOT NULL,
      bot     TEXT NOT NULL,
      grp     TEXT NOT NULL DEFAULT '',
      hits    INTEGER NOT NULL DEFAULT 0,
      pages   INTEGER NOT NULL DEFAULT 0,
      blocked INTEGER NOT NULL DEFAULT 0,
      last    TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (day, bot)
    )`,
   /* Patch 275: the pages the AI crawlers read, per day — what the Traffic
      screen's "Pages the AI crawlers read most" shows. */
   `CREATE TABLE IF NOT EXISTS bot_pages (
      day  TEXT NOT NULL,
      path TEXT NOT NULL,
      hits INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, path)
    )`,
   /* Patch 309: the Finance screen (server/finance.js). A statement that was
      uploaded, its lines (money in is positive, money out negative, in the
      smallest unit of that company's currency), what each line was matched
      to, and the invoices raised. `company` is IN or DE and nothing is ever
      read across the two. */
   `CREATE TABLE IF NOT EXISTS fin_batches (
      id INTEGER PRIMARY KEY, company TEXT NOT NULL, filename TEXT NOT NULL DEFAULT '', format TEXT NOT NULL DEFAULT '',
      account TEXT NOT NULL DEFAULT '', d_from TEXT NOT NULL DEFAULT '', d_to TEXT NOT NULL DEFAULT '',
      n_lines INTEGER NOT NULL DEFAULT 0, n_new INTEGER NOT NULL DEFAULT 0, opening INTEGER, closing INTEGER,
      by_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
   `CREATE TABLE IF NOT EXISTS fin_lines (
      id INTEGER PRIMARY KEY, company TEXT NOT NULL, batch_id INTEGER, account TEXT NOT NULL DEFAULT '',
      date TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', ref TEXT NOT NULL DEFAULT '',
      amount INTEGER NOT NULL, balance INTEGER, hash TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '', party TEXT NOT NULL DEFAULT '', tax_rate INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '', by_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
      UNIQUE (company, hash))`,
   'CREATE INDEX IF NOT EXISTS idx_fin_lines_day ON fin_lines(company, date)',
   `CREATE TABLE IF NOT EXISTS fin_links (
      id INTEGER PRIMARY KEY, line_id INTEGER NOT NULL, kind TEXT NOT NULL, order_ref TEXT NOT NULL DEFAULT '',
      payment_id INTEGER, invoice_id INTEGER, amount INTEGER NOT NULL, by_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
   'CREATE INDEX IF NOT EXISTS idx_fin_links_line ON fin_links(line_id)',
   `CREATE TABLE IF NOT EXISTS fin_invoices (
      id INTEGER PRIMARY KEY, company TEXT NOT NULL, number TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'manual',
      party TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', tax_id TEXT NOT NULL DEFAULT '',
      student_id INTEGER, order_ref TEXT NOT NULL DEFAULT '', issue_date TEXT NOT NULL, due_date TEXT NOT NULL DEFAULT '',
      currency TEXT NOT NULL, lines TEXT NOT NULL DEFAULT '[]', net INTEGER NOT NULL DEFAULT 0, tax INTEGER NOT NULL DEFAULT 0,
      gross INTEGER NOT NULL DEFAULT 0, tax_rate INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'open',
      note TEXT NOT NULL DEFAULT '', by_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
      UNIQUE (company, number))`,
   /* Patch 312: the supplier's bill for a purchase — the file is on disk,
      this is what it is and which bank line (if any) paid it. */
   `CREATE TABLE IF NOT EXISTS fin_bills (
      id INTEGER PRIMARY KEY, company TEXT NOT NULL, line_id INTEGER, filename TEXT NOT NULL DEFAULT '', stored TEXT NOT NULL,
      size INTEGER NOT NULL DEFAULT 0, date TEXT NOT NULL DEFAULT '', party TEXT NOT NULL DEFAULT '', amount INTEGER NOT NULL DEFAULT 0,
      category TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', by_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
   'CREATE INDEX IF NOT EXISTS idx_fin_bills_line ON fin_bills(line_id)',
   /* Patch 313: a line that a LATER statement also contains (two statements
      that overlap) — so removing the first does not take it from the second. */
   'CREATE TABLE IF NOT EXISTS fin_seen (batch_id INTEGER NOT NULL, line_id INTEGER NOT NULL, PRIMARY KEY (batch_id, line_id))',
   /* Patch 322: the customers invoices are raised to — a university, a
      partner company, anyone — kept once, with their address and tax
      number, and picked when an invoice is raised. */
   `CREATE TABLE IF NOT EXISTS fin_customers (
      id INTEGER PRIMARY KEY, company TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'company',
      contact TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
      country TEXT NOT NULL DEFAULT '', tax_id TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
      by_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT '')`,
  ].forEach(sql => { try { db.exec(sql); } catch (e) { /* already applied */ } });

  /* Patch 351: a student with no email is stored with a private stand-in
     (students.email is NOT NULL UNIQUE), and every row read back says ''
     for it — so no screen, export, search or mail ever sees the stand-in. */
  const all = (sql, ...a) => db.prepare(sql).all(...a).map(noEmailRow);
  const one = (sql, ...a) => noEmailRow(db.prepare(sql).get(...a) || null);
  const run = (sql, ...a) => db.prepare(sql).run(...a);

  /* Patch 201: there is always a super administrator. On the first start
     after the upgrade — and whenever none is left — every administrator is
     one, so nobody is locked out of their own office. */
  try {
    if (!all('SELECT * FROM students WHERE super = ?', 1).length) {
      all('SELECT * FROM students WHERE role = ?', 'admin').forEach(a =>
        run('UPDATE students SET super = ? WHERE id = ?', 1, Number(a.id)));
    }
  } catch (e) { /* an old driver without the column: nothing to promote */ }

  /*
   * A consistent copy of the database in another file, while the server keeps
   * running. Node's own backup API where it has one (22.16+); otherwise the
   * WAL is folded into the main file and the file copied in the same
   * synchronous tick, which — with one process and a synchronous driver — is
   * a moment in which nothing else can write.
   *
   * Not VACUUM INTO: the full-text index is aligned to rowids, and a vacuum
   * is allowed to renumber them, so a restore from such a copy could search
   * and find the wrong programme.
   */
  async function snapshot(toFile) {
    const sqlite = require('node:sqlite');
    if (typeof sqlite.backup === 'function') {
      await sqlite.backup(db, toFile);
      return;
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    fs.copyFileSync(file, toFile);
  }

  return { kind: 'sqlite', all, one, run, snapshot, close: () => db.close() };
}

/* -------------------------------------------------------------------- json */
/* A tiny query layer over arrays. It understands only the handful of shapes
   this application actually issues — deliberately, because a general SQL
   interpreter here would be a much bigger thing to get wrong. */

function jsonDriver(file) {
  const TABLES = ['students', 'sessions', 'profiles', 'shortlist', 'applications',
    'documents', 'messages', 'saved_scholarships', 'orders', 'enquiries',
    'password_resets', 'programmes', 'countries', 'audit', 'content', 'drafts',
    'chats', 'chat_messages', 'posts', 'lead_notes', 'staff_notes', 'hits', 'tasks', 'shortlist_dismissed', 'student_comments', 'stage_changes', 'lead_changes', 'letter_items',
    /* Missing from this list, so on the fallback driver the table was not
       there at all and subscribing a device threw rather than registering
       one. Every table the code touches has to be named here. */
    'push_subs', 'payments', 'application_events', 'attribution', 'events', 'ad_spend', 'searches', 'bookings', 'gateway_orders', 'bot_days', 'bot_pages',
    'i18n_src', 'i18n_units', 'i18n_pages', 'post_i18n',
    /* Finance (patch 309). Its screens need SQLite and say so on this driver;
       the names are here so the rule above holds for every table. */
    'fin_batches', 'fin_lines', 'fin_links', 'fin_invoices', 'fin_bills', 'fin_seen', 'fin_customers'];
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    data = {};
  }
  TABLES.forEach(t => { if (!Array.isArray(data[t])) data[t] = []; });
  if (typeof data._seq !== 'number') data._seq = 0;

  function flush() {
    const tmp = file + '.tmp';
    const fd = fs.openSync(tmp, 'w');
    fs.writeSync(fd, JSON.stringify(data));
    fs.fsyncSync(fd);              // on disk, not just in the OS cache
    fs.closeSync(fd);
    fs.renameSync(tmp, file);      // atomic: readers see old or new, never half
  }

  // "SELECT ... FROM t WHERE a = ? AND b = ?" is all we need to parse.
  function parse(sql) {
    const m = /(?:from|into|update|delete\s+from)\s+([a-z_]+)/i.exec(sql);
    const table = m ? m[1] : null;
    const wm = /where\s+(.+?)(?:\s+order\s+by\s+(.+?))?(?:\s+limit\s+\d+)?\s*$/is.exec(sql);
    const cols = wm ? [...wm[1].matchAll(/([a-z_]+)\s*=\s*\?/gi)].map(x => x[1]) : [];
    const order = wm && wm[2] ? wm[2].trim() : null;
    return { table, cols, order };
  }
  const match = (row, cols, args) => cols.every((c, i) => String(row[c]) === String(args[i]));
  function sorted(rows, order) {
    if (!order) return rows;
    const [col, dir] = order.split(/\s+/);
    const s = [...rows].sort((a, b) => (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0));
    return /desc/i.test(dir || '') ? s.reverse() : s;
  }

  function all(sql, ...args) {
    const { table, cols, order } = parse(sql);
    const rows = sorted((data[table] || []).filter(r => match(r, cols, args)), order);
    /* COUNT(*) AS n — a dozen callers ask for one and every one of them
       reads `[0].n` straight off the answer. This driver handed back the
       rows themselves, so the count came out undefined where there were
       matches and threw where there were none. The visible damage was in
       the two places it is used as a guard: deleting a person went 500
       whenever they had no orders, and `countAdmins() <= 1` — the check
       that stops the last administrator deleting themselves — was
       `undefined <= 1`, which is false, so it never stopped anybody. */
    if (/^\s*select\s+count\s*\(/i.test(sql)) {
      const as = (/\)\s+as\s+([a-z_]+)/i.exec(sql) || [, 'n'])[1];
      const out = {}; out[as] = rows.length;
      return [out];
    }
    return rows;
  }
  const one = (sql, ...args) => { const r = all(sql, ...args)[0] || null; return r && isNoEmail(r.email) ? Object.assign({}, r, { email: '' }) : r; };

  function run(sql, ...args) {
    const s = sql.trim();
    const { table, cols } = parse(s);

    if (/^insert/i.test(s)) {
      const names = /\(([^)]+)\)\s*values/i.exec(s)[1].split(',').map(x => x.trim());
      const row = {};
      names.forEach((n, i) => { row[n] = args[i]; });
      if (!('id' in row) && table !== 'profiles' && table !== 'shortlist'
          && table !== 'applications' && table !== 'saved_scholarships'
          && table !== 'password_resets' && table !== 'sessions'
          && table !== 'programmes' && table !== 'countries'
          && table !== 'content') {
        row.id = ++data._seq;
      }
      // INSERT OR REPLACE / ON CONFLICT: drop any row with the same key first
      if (/or\s+replace|on\s+conflict/i.test(s)) {
        const keys = {profiles: ['student_id'], shortlist: ['student_id', 'prog_id'],
          shortlist_dismissed: ['student_id', 'prog_id'],
          applications: ['student_id', 'prog_id'], saved_scholarships: ['student_id', 'sch_id'],
          password_resets: ['token'], programmes: ['id'], countries: ['code'],
          content: ['key'], gateway_orders: ['gateway_order_id']}[table];
        if (keys) data[table] = data[table].filter(r => !keys.every(k => String(r[k]) === String(row[k])));
      }
      data[table].push(row);
      flush();
      return { lastInsertRowid: row.id, changes: 1 };
    }

    if (/^update/i.test(s)) {
      const setPart = /set\s+(.+?)\s+where/is.exec(s)[1];
      const setCols = [...setPart.matchAll(/([a-z_]+)\s*=\s*\?/gi)].map(x => x[1]);
      const setArgs = args.slice(0, setCols.length);
      const whereArgs = args.slice(setCols.length);
      let n = 0;
      data[table].forEach(r => {
        if (match(r, cols, whereArgs)) {
          setCols.forEach((c, i) => { r[c] = setArgs[i]; });
          n++;
        }
      });
      flush();
      return { changes: n };
    }

    if (/^delete/i.test(s)) {
      const before = data[table].length;
      data[table] = data[table].filter(r => !match(r, cols, args));
      flush();
      return { changes: before - data[table].length };
    }

    throw new Error('json driver cannot run: ' + s.slice(0, 60));
  }

  const snapshot = async toFile => { flush(); fs.copyFileSync(file, toFile); };
  return { kind: 'json', all, one, run, snapshot, close: flush };
}

/* ------------------------------------------------------------------ facade */

/* The student's list in the order it is shown (round 165): the matcher's rank
   first (1 before 2; a row without one — 0 — after every row with one), then
   when the row arrived, then the row itself. */
function rankOrder(rows) {
  const key = r => (Number(r.rank) > 0 ? Number(r.rank) : Infinity);
  return rows.map((r, i) => ({ r, i })).sort((a, b) => (key(a.r) - key(b.r))
    || String(a.r.added_at || '').localeCompare(String(b.r.added_at || ''))
    || (a.i - b.i)).map(x => x.r);
}

function open(dir) {
  fs.mkdirSync(dir, { recursive: true });
  let db;
  try {
    db = sqliteDriver(path.join(dir, 'glovels.db'));
  } catch (e) {
    db = jsonDriver(path.join(dir, 'glovels-data.json'));
  }
  let catVersion = 1;

  /* The full-text index, kept in step with the table.

     Each index row sits at the programme's rowid. The id column in the
     index is not indexed (FTS5 UNINDEXED), so a DELETE by id is a scan of
     the whole index — at a million rows, one save took twelve milliseconds
     and a sheet of fifty thousand took ten minutes. By rowid it is one
     lookup. INSERT OR REPLACE gives a row a NEW rowid, so the old index row
     is dropped BEFORE the save (ftsDrop) and the new one written after
     (ftsPut). The database is never VACUUMed, which is what keeps rowids. */
  const ftsPut = p => {
    if (db.kind !== 'sqlite') return;
    try {
      db.run('INSERT INTO prog_fts (rowid, id, university, short_name, city, program, field, tags) VALUES ((SELECT rowid FROM programmes WHERE id = ?), ?, ?, ?, ?, ?, ?, ?)',
        String(p.id), String(p.id), String(p.university || ''), cleanShortName(p.shortName), String(p.city || ''),
        String(p.program || ''), String(p.field || ''), tagsText(p.tags));
    } catch (e) { /* the index is a convenience; the table is the truth */ }
  };
  /* The tags column as stored: one string, values joined by ';'. An array or
     a string is accepted; undefined is the caller saying nothing (see
     saveProgramme, which then keeps what the row has). */
  const tagsText = v => {
    if (v == null) return '';
    const list = Array.isArray(v) ? v : String(v).split(';');
    const seen = new Set(), out = [];
    /* Round 178: 160 characters and 120 tags — tags.js parseList's limits. */
    list.forEach(t => { const s = String(t == null ? '' : t).trim().slice(0, 160); const k = s.toLowerCase(); if (s && !seen.has(k)) { seen.add(k); out.push(s); } });
    return out.slice(0, 120).join(';');
  };
  /* The FTS5 query for what somebody typed: each word as a prefix. */
  const ftsMatch = q => {
    /* Split where the tokenizer splits — on anything that is not a letter or
       a digit — so "Bauhaus-Universität" asks for bauhaus AND universitat,
       which is how the index holds it. */
    const words = String(q || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .split(/[^a-z0-9]+/).filter(Boolean).slice(0, 8);
    return words.length ? words.map(w => '"' + w + '"*').join(' ') : '';
  };
  /* 3 Nov: what the country page's filter says about one university, from
     its rows — the development store's answer; SQLite aggregates the same
     facts in filterUniversities. */
  const uniSummary = rows => {
    const u = UNIS.group((rows || []).map(UNIS.fromRow))[0] || {};
    return { n: (rows || []).length, name: u.name || '', shortName: u.shortName || '', city: u.city || '',
      typeKnown: !!u.typeKnown, isPublic: !!u.typeKnown && !!u.isPublic, feeOnRequest: !!u.feeOnRequest,
      feeModel: u.feeModel || 'free', feeMin: u.feeMin == null ? null : u.feeMin, feeMax: u.feeMax == null ? null : u.feeMax,
      listed: !!u.listed, featured: (u.programmes || []).some(p => p.featured) };
  };
  /* The same facts for a list of universities in one country, in two SQL
     statements (one aggregate row each; the cities grouped), from the live
     rows. uni_slug -> summary. SQLite only; the development store goes
     through uniSummary above. A row saved from the office screen carries
     reqs '' (not JSON): json_extract on it throws "malformed JSON" and the
     whole country page answered 500 — hence json_valid first. */
  const summariesFor = (country, slugs) => {
    const out = {};
    if (!slugs.length) return out;
    const marks = slugs.map(() => '?').join(',');
    const agg = db.all(`SELECT uni_slug, COUNT(*) AS n, MAX(university) AS university, MAX(short_name) AS short_name,
        MIN(search_only) AS so, MAX(featured) AS featured,
        SUM(CASE WHEN fee_indicative = 0 THEN 1 ELSE 0 END) AS known_kind,
        MAX(CASE WHEN fee_indicative = 0 THEN is_public END) AS is_public,
        MIN(CASE WHEN fee_model IN ('free', 'package') THEN fee_model WHEN is_public = 1 THEN 'package' ELSE 'free' END) AS fee_model,
        MIN(CASE WHEN fee_indicative = 0 AND (is_public = 1 OR total_inr > 0 OR (json_valid(reqs) AND json_extract(reqs, '$.tuitionEurSem') = 0)) THEN total_inr END) AS fee_min,
        MAX(CASE WHEN fee_indicative = 0 AND (is_public = 1 OR total_inr > 0 OR (json_valid(reqs) AND json_extract(reqs, '$.tuitionEurSem') = 0)) THEN total_inr END) AS fee_max
      FROM programmes WHERE active = 1 AND country = ? AND uni_slug IN (${marks}) GROUP BY uni_slug`, country, ...slugs);
    /* The main campus (unis.js group): a city named in the university's
       own name, else the city most of its programmes are in. */
    const cities = db.all(`SELECT uni_slug, city, COUNT(*) AS n FROM programmes WHERE active = 1 AND country = ? AND uni_slug IN (${marks})
      AND COALESCE(city, '') <> '' GROUP BY uni_slug, city ORDER BY n DESC`, country, ...slugs);
    const cityOf = {}; cities.forEach(r => { (cityOf[r.uni_slug] = cityOf[r.uni_slug] || []).push(r); });
    agg.forEach(r => {
      const name = String(r.university || '').trim(), lc = name.toLowerCase();
      const cs = cityOf[r.uni_slug] || [];
      const named = cs.find(c => lc.includes(String(c.city).trim().toLowerCase().split(/[\s,(/]/)[0]));
      const typeKnown = Number(r.known_kind) > 0;
      out[r.uni_slug] = { n: r.n || 0, name, shortName: String(r.short_name || '').trim(),
        city: String((named || cs[0] || {}).city || '').trim(),
        typeKnown, isPublic: typeKnown ? !!r.is_public : false, feeOnRequest: !typeKnown,
        feeModel: r.fee_model || 'free', feeMin: r.fee_min == null ? null : Number(r.fee_min), feeMax: r.fee_max == null ? null : Number(r.fee_max),
        listed: Number(r.so) === 0, featured: Number(r.featured) === 1 };
    });
    return out;
  };
  const wordsOf = body => String(body || '').trim().split(/\s+/).filter(Boolean).length;
  /* Everything on a post except the body — what a list needs. The body head
     comes along for the excerpt the index prints when none was written. */
  const POST_LITE = 'id, slug, title, excerpt, cover, author, tag, status, meta_title, meta_desc, keywords, og_image, related, read_mins, published_at, created_at, updated_at, updated_by, words, substr(body, 1, 900) AS body';
  const POST_LITE_P = POST_LITE.replace(/(^|, )(?=[a-z_]+(, |$))/g, '$1p.').replace('substr(body', 'substr(p.body');
  const ftsDrop = id => { if (db.kind === 'sqlite') { try { db.run('DELETE FROM prog_fts WHERE rowid IN (SELECT rowid FROM programmes WHERE id = ?)', String(id)); } catch (e) {} } };
  /* On start: page addresses for rows written before the column existed,
     and the index rebuilt when it does not match the table. Both are a
     one-off on an old database and nothing on a new one. */
  if (db.kind === 'sqlite') {
    /* 2 Oct: the five rows whose short name read "undefined" on the public
       pages. Blanked, and their index rows rewritten, before the count check
       below so a rebuild (if one happens) already sees the blank. Idempotent:
       nothing matches on the second start. */
    try {
      const bad = db.all("SELECT id, university, city, program, field, tags FROM programmes WHERE short_name IN ('undefined', 'null', 'NaN', 'Undefined', 'NULL')");
      if (bad.length) {
        db.run('BEGIN');
        bad.forEach(r => {
          db.run("UPDATE programmes SET short_name = '' WHERE id = ?", r.id);
          ftsDrop(r.id);
          ftsPut({ id: r.id, university: r.university, shortName: '', city: r.city, program: r.program, field: r.field, tags: r.tags });
        });
        db.run('COMMIT');
      }
    } catch (e) { try { db.run('ROLLBACK'); } catch (e2) {} }
    try {
      const missing = db.all("SELECT id, university FROM programmes WHERE uni_slug = ''");
      if (missing.length) {
        db.run('BEGIN');
        missing.forEach(r => db.run('UPDATE programmes SET uni_slug = ? WHERE id = ?', UNIS.slugOf(r.university), r.id));
        db.run('COMMIT');
      }
      /* 10 Oct: the index gained a `tags` column. FTS5 cannot ALTER one in,
         so an index without it is dropped and made again — once, on an old
         database; the rebuild below then fills it. */
      const ftsCols = db.all("PRAGMA table_info('prog_fts')").map(c => c.name);
      let remade = false;
      if (ftsCols.length && !ftsCols.includes('tags')) {
        db.run('DROP TABLE IF EXISTS prog_fts');
        db.run("CREATE VIRTUAL TABLE IF NOT EXISTS prog_fts USING fts5(id UNINDEXED, university, short_name, city, program, field, tags, tokenize='unicode61 remove_diacritics 2')");
        remade = true;
      }
      const n = (db.one('SELECT COUNT(*) AS n FROM programmes') || {}).n || 0;
      const f = (db.one('SELECT COUNT(*) AS n FROM prog_fts') || {}).n || 0;
      /* Rebuilt when the counts differ, or once when the index predates the
         rowid scheme (a flag in the content table says which). */
      const keyed = !!db.one('SELECT key FROM content WHERE key = ?', 'ftsRowidV2');
      if (n !== f || !keyed || remade) {
        db.run('DELETE FROM prog_fts');
        db.run('BEGIN');
        db.all('SELECT rowid AS rid, id, university, short_name, city, program, field, tags FROM programmes').forEach(r =>
          db.run('INSERT INTO prog_fts (rowid, id, university, short_name, city, program, field, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            r.rid, r.id, r.university || '', r.short_name || '', r.city || '', r.program || '', r.field || '', r.tags || ''));
        db.run('INSERT OR REPLACE INTO content (key, value, who, updated_at) VALUES (?, ?, ?, ?)', 'ftsRowidV2', '{"done":true}', 'system', now());
        db.run('COMMIT');
      }
    } catch (e) { try { db.run('ROLLBACK'); } catch (e2) {} }
    /* Word counts for posts written before the column existed. */
    try {
      const uncounted = db.all("SELECT id, body FROM posts WHERE words = 0 AND body IS NOT NULL AND body <> ''");
      if (uncounted.length) {
        db.run('BEGIN');
        uncounted.forEach(r => { const n = wordsOf(r.body); if (n) db.run('UPDATE posts SET words = ? WHERE id = ?', n, r.id); });
        db.run('COMMIT');
      }
    } catch (e) { try { db.run('ROLLBACK'); } catch (e2) {} }
  }

  const livePostsAll = () => db.all('SELECT * FROM posts WHERE status = ?', 'published')
    .filter(p => p.body && String(p.body).trim())
    .sort((a, b) => String(b.published_at || b.created_at)
      .localeCompare(String(a.published_at || a.created_at)));

  const store = {
    kind: db.kind,
    /* Patch 316: where the database is, for the second reader (server/heavy.js). */
    dbFile: db.kind === 'sqlite' ? path.join(dir, 'glovels.db') : '',
    close: db.close,
    /** A consistent copy of the whole database, written to `toFile`. */
    snapshot: toFile => db.snapshot(toFile),

    /* ---- students ---- */
    createStudent(email, name, phone, hash, salt, role, termsAt) {
      const r = db.run(
        `INSERT INTO students (email, name, phone, pass_hash, pass_salt, role, terms_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        String(email || '').trim() ? String(email).trim().toLowerCase() : noEmailStandIn(), name, phone || '', hash, salt, role || 'student',
        termsAt ? String(termsAt) : '', now());
      if ((role || 'student') === 'student') stampTouch('student', Number(r.lastInsertRowid));
      return this.studentById(Number(r.lastInsertRowid));
    },
    /* Somebody accepting the terms later — on an account the office made for
       them, or one created at checkout. Never overwritten: the first
       agreement is the one that counts, and a second visit is not a second
       consent. */
    acceptTerms(id) {
      db.run("UPDATE students SET terms_at = ? WHERE id = ? AND (terms_at IS NULL OR terms_at = '')",
        now(), Number(id));
      return this.studentById(Number(id));
    },
    /* Patch 351: nobody is found by "no email" — two students without one are
       two students, never a clash. */
    studentByEmail: e => { const x = String(e == null ? '' : e).trim().toLowerCase(); return x && !isNoEmail(x) ? db.one('SELECT * FROM students WHERE email = ?', x) : null; },
    isNoEmail,
    /* Patch 351: "Glovels does not email this student" — set for a student an
       agency's account manager or an admin added for the agency. Checked by
       mail.send (serve.js) for every message, whatever sent it. */
    setNoEmail: (id, on) => db.run('UPDATE students SET no_email = ? WHERE id = ?', on ? 1 : 0, Number(id)),
    setStaffAdded: (id, byId, byName) => db.run('UPDATE students SET staff_added_by_id = ?, staff_added_by = ?, staff_added_at = ? WHERE id = ?', Number(byId) || null, String(byName || ''), now(), Number(id)),
    /* Other students on the same mobile (stored form), for the duplicate warning. */
    studentsByPhone: (phone, notId) => { const p = String(phone || '').trim(); return p ? db.all("SELECT id, name, partner_id, role FROM students WHERE role = 'student' AND phone = ? AND id != ?", p, Number(notId) || 0) : []; },
    studentById:    id => db.one('SELECT * FROM students WHERE id = ?', Number(id)),
    updateStudent(id, name, phone) {
      db.run('UPDATE students SET name = ?, phone = ? WHERE id = ?', name, phone, Number(id));
    },
    /* Patch 350: a student's sign-in email, corrected by the office. Lower
       case, as every lookup (studentByEmail) compares it. */
    setStudentEmail(id, email) {
      const e = String(email == null ? '' : email).trim().toLowerCase();
      db.run('UPDATE students SET email = ? WHERE id = ?', e && !isNoEmail(e) ? e : noEmailStandIn(), Number(id));
    },
    /* Every sign-in link the account has, spent: a link sent to an address
       that is no longer theirs must not open the account. */
    dropResets: studentId => db.run('UPDATE password_resets SET used = 1 WHERE student_id = ?', Number(studentId)),
    /* Permissions are a set, stored as a sorted comma-separated string so the
       same set is always the same string — which makes "did this change?"
       answerable without parsing. An administrator is not consulted: they have
       everything, and storing that would mean it could be taken away by an
       UPDATE that forgot to check. */
    setPerms(id, perms) {
      const clean = [...new Set((Array.isArray(perms) ? perms : String(perms || '').split(','))
        .map(x => String(x).trim().toLowerCase())
        .filter(x => x === 'catalogue' || x === 'catalogue-view' || x === 'content' || x === 'marketing' || x === 'finance'))];
      /* Patch 314 (owner, 26 Nov): "university view and edit should be
         different roles — they should be able to view, search but cannot
         edit." Two permissions now: catalogue-view opens the Catalogue screen
         to look things up; catalogue changes it. Whoever may change it may
         see it, so edit always carries view. */
      if (clean.includes('catalogue') && !clean.includes('catalogue-view')) clean.push('catalogue-view');
      const out = clean.sort().join(',');
      db.run('UPDATE students SET perms = ? WHERE id = ?', out, Number(id));
      return out;
    },
    /* Until patch 314 every counsellor could open the Catalogue screen to look
       things up, with no tick box for it. So that nobody loses that on the day
       the tick box arrives, each counsellor is given "view" once; from then on
       an administrator can take it away or give it like any other. */
    migrateCatalogueView() {
      const flags = this.content('migrations') || {};
      if (flags.catalogueView314) return 0;
      let n = 0;
      db.all("SELECT id, perms FROM students WHERE role = 'counsellor'").forEach(r => {
        const own = String(r.perms || '').split(',').map(x => x.trim()).filter(Boolean);
        if (!own.includes('catalogue-view')) { own.push('catalogue-view'); db.run('UPDATE students SET perms = ? WHERE id = ?', own.sort().join(','), Number(r.id)); n++; }
      });
      flags.catalogueView314 = new Date().toISOString();
      this.setContent('migrations', flags, 'system');
      return n;
    },
    permsOf(person) {
      if (!person) return [];
      if (person.role === 'admin') return ['catalogue', 'catalogue-view', 'content', 'finance', 'marketing'];
      const own = String(person.perms || '').split(',').map(x => x.trim()).filter(Boolean);
      /* Patch 215 (QA): a country admin (a manager with countries) uploads
         their own countries' data — that is the role (owner, patch 211) —
         so the catalogue comes with it; the scope still limits what changes. */
      if (Number(person.manager) === 1 && this.scopeOf(person).length && !own.includes('catalogue')) own.push('catalogue');
      if (own.includes('catalogue') && !own.includes('catalogue-view')) own.push('catalogue-view');
      return own;
    },
    setRole(id, role) {
      db.run('UPDATE students SET role = ? WHERE id = ?', String(role), Number(id));
      return this.studentById(id);
    },
    /* How many administrators exist. Asked before demoting one: an organisation
       with no admin cannot assign a counsellor, cannot add a counsellor, and
       cannot make itself an admin again. There is no way back from that except
       editing the database by hand. */
    countAdmins: () => db.all("SELECT * FROM students WHERE role = ?", 'admin').length,

    /* ---- sessions ---- */
    createSession(token, studentId, days = 30) {
      const exp = new Date(Date.now() + days * 864e5).toISOString();
      db.run('INSERT INTO sessions (token, student_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
        token, Number(studentId), now(), exp);
    },
    sessionStudent(token) {
      if (!token) return null;
      const s = db.one('SELECT * FROM sessions WHERE token = ?', token);
      if (!s) return null;
      if (new Date(s.expires_at) < new Date()) { this.dropSession(token); return null; }
      const who = this.studentById(s.student_id);
      /* A file closed while somebody was signed in. The sessions are dropped at
         the moment of closing, but a cookie can outlive a restore from backup or
         a race with a request already in flight — and "closed" has to mean
         closed on every path, not on the one we remembered to change. */
      /* Patch 164: completed is read-only, not closed — only a file closed as
         LEFT ends the session here. */
      if (who && who.role === 'student' && (who.status || 'active') === 'left') {
        this.dropSession(token);
        return null;
      }
      return who;
    },
    dropSession: t => db.run('DELETE FROM sessions WHERE token = ?', t),

    /* Every session one person has open. Closing a file that leaves the account
       signed in somewhere is not closing it. */
    dropSessions: studentId =>
      db.run('DELETE FROM sessions WHERE student_id = ?', Number(studentId)),

    /* ---- profile ---- */
    getProfile(studentId) {
      const r = db.one('SELECT * FROM profiles WHERE student_id = ?', Number(studentId));
      if (!r) return {};
      try { return JSON.parse(r.data); } catch (e) { return {}; }
    },
    putProfile(studentId, obj) {
      db.run(`INSERT OR REPLACE INTO profiles (student_id, data, updated_at) VALUES (?, ?, ?)`,
        Number(studentId), JSON.stringify(obj || {}), now());
    },

    /* ---- shortlist ---- */
    /* The list, WITHOUT the held rows. Twenty callers read this as "what is
       on the student's list", and a held row is precisely not on it yet —
       the dashboard, the tasks, the partner's book, the counts all go on
       seeing exactly what they saw. The held rows have their own reader. */
    /* 11 Oct (round 165): the order IS the matcher's rank (shortlist.rank,
       patch 162) — a released held pick keeps the place it was picked at, a
       counsellor's add sits where the matcher ranks it (or after the machine's
       picks when it fits nothing). added_at only breaks ties; rows that never
       got a rank (the student's own marks, rows from before patch 162) come
       last, oldest first. Sorted here rather than in SQL so both drivers
       agree. */
    getShortlist: id => rankOrder(db.all('SELECT * FROM shortlist WHERE student_id = ? ORDER BY rowid asc', Number(id))
      .filter(r => String(r.added_by) !== 'held')),
    /* Patch 153: the machine's picks a counsellor has yet to release. */
    getHeld: id => rankOrder(db.all('SELECT * FROM shortlist WHERE student_id = ? ORDER BY rowid asc', Number(id))
      .filter(r => String(r.added_by) === 'held')),
    /* The matcher's rank on one row — a counsellor's add, re-ranked on a
       profile save; the rows the machine writes carry theirs already. */
    setShortlistRank: (studentId, progId, rank) =>
      db.run('UPDATE shortlist SET rank = ? WHERE student_id = ? AND prog_id = ?',
        Number(rank || 0), Number(studentId), String(progId)),
    /* A held pick. Never over a row that is already on the list: a university
       the counsellor agreed, the machine delivered or the student marked is
       on the list, and holding it would take it away. */
    addHeld(studentId, p, reason, rank) {
      const existing = db.all('SELECT added_by, added_at FROM shortlist WHERE student_id = ? AND prog_id = ?',
        Number(studentId), String(p.id))[0];
      if (existing && String(existing.added_by) !== 'held') return false;
      /* The rank travels with the hold (round 165), so the pick goes on the
         student's list at the place it was picked at when it is released. A
         row already held keeps its first held-at time. */
      db.run(`INSERT OR REPLACE INTO shortlist
        (student_id, prog_id, program, university, city, country, total_inr, is_public, url, intakes, fit, added_at, added_by, hold_reason, rank)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        Number(studentId), String(p.id), p.program || '', p.university || '', p.city || '',
        p.country || '', Number(p.totalInr || 0), p.isPublic ? 1 : 0, p.url || '',
        JSON.stringify(p.intakes || []), Number(p.fit || 0), (existing && existing.added_at) || now(), 'held',
        String(reason || '').slice(0, 400), Number(rank || 0));
      return true;
    },
    /* The counsellor has looked: it becomes a machine pick the student can
       see. Only a held row moves — releasing what is not held is a no-op. */
    releaseHeld(studentId, progId, who) {
      const row = db.all('SELECT * FROM shortlist WHERE student_id = ? AND prog_id = ?',
        Number(studentId), String(progId))[0];
      if (!row || String(row.added_by) !== 'held') return null;
      /* Not added_at: the order is the rank, and stamping "now" here put a
         released #1 at the bottom of the student's list (round 165). */
      db.run('UPDATE shortlist SET added_by = ?, hold_reason = ? WHERE student_id = ? AND prog_id = ?',
        'matched', '', Number(studentId), String(progId));
      /* Round 178: released onto the student's list — its history starts. */
      try { this.appCreated(studentId, progId, who); } catch (e) { /* released either way */ }
      return db.all('SELECT * FROM shortlist WHERE student_id = ? AND prog_id = ?', Number(studentId), String(progId))[0] || null;
    },
    /**
     * `by` is 'student', 'matched' or 'office'.
     *
     * INSERT OR REPLACE, so a student marking interest in something their
     * counsellor already shortlisted would demote it to interest. So the
     * stronger claim wins, and there are three of them now:
     *
     *   office   a counsellor put it there, and nothing may demote it
     *   matched  the machine picked it for a package they bought
     *   student  they pressed the button themselves
     *
     * A counsellor confirming one of the machine's picks promotes it, which is
     * exactly what confirming means. The machine re-running over a university
     * a counsellor has already agreed does not demote it back.
     */
    addShortlist(studentId, p, by, rank, who) {
      const existing = db.all(
        'SELECT added_by, added_at, rank FROM shortlist WHERE student_id = ? AND prog_id = ?',
        Number(studentId), String(p.id))[0];
      const RANK = { student: 1, matched: 2, office: 3 };
      const want = RANK[by] ? by : 'office';
      const prior = existing && existing.added_by;
      const owner = prior && (RANK[prior] || 0) > RANK[want] ? prior : want;
      /* A row already on the list (not held) keeps when it arrived — the
         machine rewriting its picks on every profile save is not a new
         arrival — and keeps its rank when this write brings none. */
      const kept = existing && String(prior) !== 'held' ? existing : null;
      db.run(`INSERT OR REPLACE INTO shortlist
        (student_id, prog_id, program, university, city, country, total_inr, is_public, url, intakes, fit, added_at, added_by, rank)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        Number(studentId), String(p.id), p.program || '', p.university || '', p.city || '',
        p.country || '', Number(p.totalInr || 0), p.isPublic ? 1 : 0, p.url || '',
        JSON.stringify(p.intakes || []), Number(p.fit || 0), (kept && kept.added_at) || now(), owner,
        Number(rank || (kept && kept.rank) || 0));
      /* Round 178 (BUG-092): a programme arriving on the list is where its
         application's history starts. */
      if (!kept) {
        try { this.appCreated(studentId, p.id, who || this.whoFor(studentId, want)); } catch (e) { /* listed either way */ }
      }
    },
    /* The name on an event nobody passed a name for: the student themselves
       for 'student', the system for the machine's picks. */
    whoFor(studentId, by) {
      if (by === 'student') {
        const st = db.one('SELECT name FROM students WHERE id = ?', Number(studentId));
        return { name: (st && st.name) || 'The student', role: 'student' };
      }
      return { name: 'Glovels', role: 'system' };
    },
    removeShortlist(studentId, progId, who) {
      const was = db.one('SELECT added_by FROM shortlist WHERE student_id = ? AND prog_id = ?', Number(studentId), String(progId));
      const out = db.run('DELETE FROM shortlist WHERE student_id = ? AND prog_id = ?', Number(studentId), String(progId));
      if (was && String(was.added_by) !== 'held') {
        try { this.appRemoved(studentId, progId, who); } catch (e) { /* removed either way */ }
      }
      return out;
    },
    /* "Not this one", remembered — see shortlist_dismissed. Adding it back by
       hand clears it. */
    dismissShortlist: (studentId, progId, was) =>
      db.run('INSERT OR REPLACE INTO shortlist_dismissed (student_id, prog_id, at, was) VALUES (?, ?, ?, ?)',
        Number(studentId), String(progId), now(), String(was || 'matched')),
    undismissShortlist: (studentId, progId) =>
      db.run('DELETE FROM shortlist_dismissed WHERE student_id = ? AND prog_id = ?', Number(studentId), String(progId)),
    dismissedFor: studentId =>
      db.all('SELECT prog_id FROM shortlist_dismissed WHERE student_id = ?', Number(studentId)).map(r => String(r.prog_id)),
    /* The same with what each row was when it went (round 165). */
    dismissedRows: studentId =>
      db.all('SELECT prog_id, was, at FROM shortlist_dismissed WHERE student_id = ?', Number(studentId))
        .map(r => ({ progId: String(r.prog_id), was: String(r.was || 'matched'), at: r.at })),

    /* Every programme id any student has shortlisted or applied to, as one set.
       Deleting one of these blanks out that student's shortlist card and their
       application, so it is hidden instead. Asking per programme meant reading
       every student's shortlist once per row — fine for one delete, useless for
       two hundred. */
    programmesInUse() {
      const s = new Set();
      db.all('SELECT DISTINCT prog_id FROM shortlist').forEach(r => s.add(String(r.prog_id)));
      db.all('SELECT DISTINCT prog_id FROM applications').forEach(r => s.add(String(r.prog_id)));
      return s;
    },

    /* ---- the visitor chat ---- */
    chatByToken: t => db.one('SELECT * FROM chats WHERE token = ?', String(t)),
    chatById: id => db.one('SELECT * FROM chats WHERE id = ?', Number(id)),
    createChat(token, d) {
      const t = now();
      db.run(`INSERT INTO chats (token, name, phone, email, page, status, student_id, created_at, last_at)
        VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
        String(token), String(d.name || ''), String(d.phone || ''), String(d.email || ''),
        String(d.page || ''), d.studentId == null ? null : Number(d.studentId), t, t);
      return db.one('SELECT * FROM chats WHERE token = ?', String(token));
    },
    chatMessages: id => db.all('SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY id asc', Number(id)),
    addChatMessage(chatId, sender, body, who) {
      db.run(`INSERT INTO chat_messages (chat_id, sender, body, who, seen_staff, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`,
        Number(chatId), String(sender), String(body), String(who || ''),
        sender === 'them' ? 1 : 0, now());
      db.run('UPDATE chats SET last_at = ? WHERE id = ?', now(), Number(chatId));
      const all = db.all('SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY id asc', Number(chatId));
      return all[all.length - 1];
    },
    /* Newest activity first — a chat waiting on a reply is the one that matters,
       and it is the one that was written in most recently. */
    chats(limit) {
      const rows = db.all("SELECT * FROM chats WHERE token > ? ORDER BY last_at desc", '');
      return rows.slice(0, limit || 60);
    },
    /* Patch 352: the counts on the Website chat page, over EVERY chat (the
       list shows the newest 60): how many, when each started, and which are
       waiting — the last message is the visitor's, or one is unread. */
    chatStats() {
      const last = {};
      db.all('SELECT chat_id, sender FROM chat_messages WHERE id IN (SELECT MAX(id) FROM chat_messages GROUP BY chat_id)')
        .forEach(m => { last[m.chat_id] = m.sender; });
      const unseen = {};
      db.all('SELECT chat_id, COUNT(*) n FROM chat_messages WHERE seen_staff = 0 GROUP BY chat_id').forEach(r => { unseen[r.chat_id] = r.n; });
      return db.all("SELECT id, token, created_at FROM chats WHERE token > ?", '').map(c => ({
        id: c.id, token: c.token, at: c.created_at, waiting: last[c.id] === 'me' || (unseen[c.id] || 0) > 0,
      }));
    },
    /* Patch 352: lead id -> the chat it came from. */
    chatLeadMap() {
      const out = new Map();
      db.all('SELECT id, lead_id FROM chats WHERE lead_id IS NOT NULL ORDER BY id asc').forEach(c => { if (!out.has(Number(c.lead_id))) out.set(Number(c.lead_id), Number(c.id)); });
      return out;
    },
    setChatLead(id, leadId) {
      db.run('UPDATE chats SET lead_id = ? WHERE id = ?', leadId == null ? null : Number(leadId), Number(id));
    },
    /* Patch 325: a WhatsApp chat opened under the number is given the name WhatsApp sends. */
    setChatName(id, name) {
      db.run('UPDATE chats SET name = ? WHERE id = ?', String(name || '').slice(0, 120), Number(id));
      return db.one('SELECT * FROM chats WHERE id = ?', Number(id));
    },
    setChatStatus(id, status) {
      db.run('UPDATE chats SET status = ? WHERE id = ?', String(status), Number(id));
      return db.one('SELECT * FROM chats WHERE id = ?', Number(id));
    },
    markChatSeen(id) {
      db.all('SELECT * FROM chat_messages WHERE chat_id = ?', Number(id))
        .filter(m => !m.seen_staff)
        .forEach(m => db.run('UPDATE chat_messages SET seen_staff = 1 WHERE id = ?', Number(m.id)));
    },
    unseenChats() {
      const seen = {};
      db.all('SELECT * FROM chat_messages WHERE seen_staff = ?', 0)
        .forEach(m => { seen[m.chat_id] = (seen[m.chat_id] || 0) + 1; });
      return seen;
    },

    /* ---- drafts ---- */
    /* Newest first, and capped where it is read rather than where it is
       written: a student who regenerates twenty times still has all twenty,
       and the screen shows the ones they are likely to want. */
    drafts: id => db.all('SELECT * FROM drafts WHERE student_id = ? ORDER BY id desc', Number(id)),
    addDraft(studentId, d) {
      db.run(`INSERT INTO drafts (student_id, kind, programme, university, body, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`,
        Number(studentId), String(d.kind || 'sop'), String(d.programme || ''),
        String(d.university || ''), JSON.stringify(d), now());
      return db.all('SELECT * FROM drafts WHERE student_id = ? ORDER BY id desc', Number(studentId))[0];
    },
    deleteDraft: (studentId, id) =>
      db.run('DELETE FROM drafts WHERE id = ? AND student_id = ?', Number(id), Number(studentId)),

    /* ---- applications ---- */
    getApplications: id => db.all('SELECT * FROM applications WHERE student_id = ?', Number(id)),
    /* INSERT OR REPLACE writes the WHOLE row, so every column this does not
       mention is set back to its default. That was harmless while the row held
       nothing but the stage and the outcome, and stopped being harmless the
       moment it held a counsellor's note: advancing the stage would have wiped
       what somebody had typed, silently, on the screen that shows it. So the
       note is carried through unless this call is the one changing it. */
    putApplication(studentId, progId, stage, outcome, note, who) {
      const found = db.one('SELECT * FROM applications WHERE student_id = ? AND prog_id = ?',
        Number(studentId), String(progId));
      const had = found || {};
      const keep = note === undefined ? String(had.note || '') : String(note || '');
      const when = note === undefined ? String(had.note_at || '')
        : (keep ? now() : '');
      db.run(`INSERT OR REPLACE INTO applications
                (student_id, prog_id, stage, outcome, updated_at, note, note_at, internal_note)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        Number(studentId), String(progId), Number(stage) || 0, outcome || '', now(),
        keep, when, String(had.internal_note || ''));
      /* Round 178 (BUG-092): one event per thing that changed, dated and
         signed. A save that changes nothing writes nothing. */
      try {
        if (!found) this.appCreated(studentId, progId, who);
        const s0 = Number(had.stage) || 0, s1 = Number(stage) || 0;
        if (s1 !== s0) this.addAppEvent(studentId, progId, 'stage', who, s0, s1, '');
        const o0 = String(had.outcome || ''), o1 = String(outcome || '');
        if (o1 !== o0) this.addAppEvent(studentId, progId, 'outcome', who, o0, o1, '');
        if (note !== undefined && keep !== String(had.note || '')) {
          this.addAppEvent(studentId, progId, 'note', who, '', keep ? '' : 'cleared', keep);
        }
      } catch (e) { /* the application is saved either way */ }
    },
    /* ---- an application's history (round 178, BUG-092) ---- */
    appEvents(studentId, progId) {
      const rows = db.all('SELECT * FROM application_events WHERE student_id = ? ORDER BY id asc', Number(studentId));
      return progId === undefined ? rows : rows.filter(r => String(r.prog_id) === String(progId));
    },
    /* `who` is { name, role }. Nobody named is the system itself. */
    addAppEvent(studentId, progId, kind, who, from, to, text, at) {
      const w = who || {};
      db.run(`INSERT INTO application_events
                (student_id, prog_id, at, who, who_role, kind, from_val, to_val, text)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        Number(studentId), String(progId), String(at || now()),
        String(w.name || 'Glovels').slice(0, 80), String(w.role || 'system').slice(0, 20),
        String(kind), String(from == null ? '' : from).slice(0, 80),
        String(to == null ? '' : to).slice(0, 80), String(text || '').slice(0, 1000));
    },
    /* Once per life on the list: a programme added, removed and added again
       has two `created` events with a `removed` between them. */
    appCreated(studentId, progId, who, at) {
      const life = this.appEvents(studentId, progId).filter(e => e.kind === 'created' || e.kind === 'removed');
      const last = life[life.length - 1];
      if (last && last.kind === 'created') return false;
      this.addAppEvent(studentId, progId, 'created', who, '', '', '', at);
      return true;
    },
    /* Round 178: history for the applications that existed before it was
       kept — one `created` event per application (and per programme on a
       list) at the earliest date known for it, and its current note as one
       `note` event dated when it was written. Only where the pair has no
       events yet, so it is safe to run again. Returns how many written. */
    backfillAppHistory() {
      let n = 0;
      const sys = { name: 'Glovels', role: 'system' };
      const seen = new Set(db.all('SELECT * FROM application_events WHERE id > ?', 0)
        .map(e => e.student_id + '|' + e.prog_id));
      const first = new Map();
      const take = (sid, pid, at) => {
        const k = sid + '|' + pid;
        if (!at || seen.has(k)) return;
        const had = first.get(k);
        if (!had || String(at) < String(had.at)) first.set(k, { sid, pid, at: String(at) });
      };
      db.all('SELECT * FROM shortlist WHERE student_id > ?', 0)
        .filter(r => String(r.added_by) !== 'held')
        .forEach(r => take(r.student_id, r.prog_id, r.added_at));
      const apps = db.all('SELECT * FROM applications WHERE student_id > ?', 0);
      apps.forEach(a => { take(a.student_id, a.prog_id, a.updated_at); if (a.note_at) take(a.student_id, a.prog_id, a.note_at); });
      first.forEach(f => { this.addAppEvent(f.sid, f.pid, 'created', sys, '', '', '', f.at); n++; });
      apps.forEach(a => {
        if (seen.has(a.student_id + '|' + a.prog_id) || !String(a.note || '').trim()) return;
        this.addAppEvent(a.student_id, a.prog_id, 'note', sys, '', '', String(a.note), a.note_at || a.updated_at);
        n++;
      });
      return n;
    },
    appRemoved(studentId, progId, who) {
      const life = this.appEvents(studentId, progId).filter(e => e.kind === 'created' || e.kind === 'removed');
      const last = life[life.length - 1];
      if (!last || last.kind !== 'created') return false;
      this.addAppEvent(studentId, progId, 'removed', who, '', '', '');
      return true;
    },
    /* The note on its own, without having to know the stage to write it. The
       row may not exist yet — an application nobody has moved off stage zero
       is still an application somebody can say something about — so this
       creates it rather than failing quietly on zero rows updated. */
    putApplicationNote(studentId, progId, note) {
      const had = db.one('SELECT stage, outcome FROM applications WHERE student_id = ? AND prog_id = ?',
        Number(studentId), String(progId)) || {};
      this.putApplication(studentId, progId, Number(had.stage) || 0,
        had.outcome || '', String(note || ''));
    },
    /* The office's own note on one application. The row may not exist yet. */
    putApplicationInternal(studentId, progId, text, who) {
      const had = db.one('SELECT stage, outcome, internal_note FROM applications WHERE student_id = ? AND prog_id = ?',
        Number(studentId), String(progId));
      if (!had) this.putApplication(studentId, progId, 0, '', undefined, who);
      db.run('UPDATE applications SET internal_note = ? WHERE student_id = ? AND prog_id = ?',
        String(text || ''), Number(studentId), String(progId));
      /* Round 178: office-only, and so is its history — never on a student's
         or an agency's payload. */
      try {
        const t = String(text || '');
        if (t !== String((had && had.internal_note) || '')) {
          this.addAppEvent(studentId, progId, 'internal_note', who, '', t ? '' : 'cleared', t);
        }
      } catch (e) { /* the note is saved either way */ }
    },
    removeApplication: (studentId, progId) =>
      db.run('DELETE FROM applications WHERE student_id = ? AND prog_id = ?', Number(studentId), String(progId)),

    /* ---- documents ---- */
    /* THE CHECKLIST DOCUMENTS, AND ONLY THOSE.
     *
     * Files that belong to one APPLICATION rather than to the student — the
     * screenshot of a submission, the decision letter that came back — live in
     * this same table under an `app:<progId>:<kind>` key, because they are
     * files against a student and everything about storing, serving and
     * deleting them is already right here.
     *
     * They are not documents in the sense every counter in this codebase means
     * it. There are six of those counters — "8 of 14 uploaded", the readiness
     * ring, the agency's card, the office overview, the alert that chases a
     * missing marksheet — and filing two applications would have moved every
     * one of them without a single document arriving.
     *
     * So the DEFAULT excludes them, and code that wants them asks by name. A
     * counter written next year is then right without its author having heard
     * of any of this, which is the only kind of safe there is.
     *
     * SPLIT IN JAVASCRIPT, not in the WHERE clause. The JSON fallback parses
     * only "WHERE col = ? AND col = ?" — it would read `doc_key NOT LIKE
     * 'app:%'` as no condition at all and hand back every row, so the two
     * stores would disagree about what a document is, and only one of them is
     * ever running when anybody looks.
     */
    getDocuments: id => db.all(
      'SELECT * FROM documents WHERE student_id = ? ORDER BY id asc', Number(id))
      .filter(d => !isAppFile(d.doc_key) && !isRemovedFile(d.doc_key)),
    /** The per-application files, which getDocuments deliberately leaves out. */
    getAppFiles: id => db.all(
      'SELECT * FROM documents WHERE student_id = ? ORDER BY id asc', Number(id))
      .filter(d => isAppFile(d.doc_key)),
    /** Both, for the one projection that draws every file a student has. */
    getAllFiles: id => db.all(
      'SELECT * FROM documents WHERE student_id = ? ORDER BY id asc', Number(id))
      .filter(d => !isRemovedFile(d.doc_key)),
    /** Patch 172: the files a counsellor took out of a slot (kept, not shown). */
    getRemovedFiles: id => db.all(
      'SELECT * FROM documents WHERE student_id = ? ORDER BY id asc', Number(id))
      .filter(d => isRemovedFile(d.doc_key)),
    /** Round 175: every checklist file on every record — the file sweep
        (server/filecheck.js) reads them all and marks the ones that fail
        today's type and size checks. */
    allDocFiles: () => db.all('SELECT * FROM documents ORDER BY id asc')
      .filter(d => !isAppFile(d.doc_key) && !isRemovedFile(d.doc_key)),
    /** Patch 172 (N17-02): the counsellor's word on one file ('', 'ok',
        'rescan'; round 175 adds 'bad' — fails today's checks, set by the sweep). */
    setFileVerdict: (studentId, docId, verdict) =>
      db.run('UPDATE documents SET verdict = ? WHERE student_id = ? AND id = ?',
        String(verdict || ''), Number(studentId), Number(docId)),
    /* PATCH 177 (28 Oct, item 4): EACH ROW'S `status` IS ITS OWN STATE.
     *
     * The table has one row per FILE, and `status` used to belong to the
     * SLOT — setDocStatus wrote it on every row — so accepting the real CV
     * turned the 31-byte script beside it into a "verified" CV as well. Now:
     *   wait      in review (the default on upload)
     *   rescan    the counsellor asked for another copy of THIS file
     *   ok        the verified copy
     *   replaced  was the verified copy until a newer file was accepted
     *   bad       fails today's type/size checks (server/filecheck.js)
     * `verdict` mirrors it ('ok' | 'rescan' | 'bad' | '') so every reader
     * written for patch 172 still sees the same answer.
     *
     * The SLOT's status — what the checklist, the readiness ring and the
     * office's counters read — is DERIVED, by slotStatus() below, never
     * stored: any row ok → ok; else any row in review → wait; else any row
     * queried → rescan; else wait. */
    setFileState: (studentId, docId, status) => {
      const st = ['wait', 'rescan', 'ok', 'replaced', 'bad'].includes(String(status)) ? String(status) : 'wait';
      const verdict = st === 'ok' || st === 'rescan' || st === 'bad' ? st : '';
      return db.run('UPDATE documents SET status = ?, verdict = ? WHERE student_id = ? AND id = ?',
        st, verdict, Number(studentId), Number(docId));
    },
    /** Patch 347: why a file was queried, and what the student was told. */
    setFileQuery: (studentId, docId, q) => db.run('UPDATE documents SET query_reason = ?, query_msg = ?, query_by = ?, query_at = ? WHERE student_id = ? AND id = ?',
      String(q.reason || ''), String(q.message || ''), String(q.by || ''), String(q.at || ''), Number(studentId), Number(docId)),
    setFileUploader: (studentId, docId, name) => db.run('UPDATE documents SET uploaded_name = ? WHERE student_id = ? AND id = ?',
      String(name || '').slice(0, 80), Number(studentId), Number(docId)),
    /** The derived status of ONE slot from its rows (see setFileState). */
    slotStatus,
    /** Patch 177 (item 12): is this student's file open (active, not agency-closed)? */
    openFile,
    /** Every checklist slot a student has: key → { status, files } (oldest first). */
    docSlots(studentId) {
      const out = {};
      for (const d of this.getDocuments(studentId)) {
        const k = String(d.doc_key);
        (out[k] || (out[k] = { key: k, files: [] })).files.push(d);
      }
      Object.keys(out).forEach(k => { out[k].status = slotStatus(out[k].files); });
      return out;
    },
    /** One slot's derived status, 'none' when nothing is in it. */
    docSlotStatus(studentId, key) {
      const files = this.docsInKey(studentId, key);
      return files.length ? slotStatus(files) : 'none';
    },
    /** Patch 172 (N17-02): take one file out of its slot without deleting it. */
    /** Patch 356: put a file taken out of its slot back (an undone reopen). */
    moveDocFileIn: (studentId, docId, key) =>
      db.run('UPDATE documents SET doc_key = ?, verdict = ? WHERE student_id = ? AND id = ?',
        String(key), 'ok', Number(studentId), Number(docId)),
    moveDocFileOut: (studentId, docId, key) =>
      db.run('UPDATE documents SET doc_key = ?, verdict = ? WHERE student_id = ? AND id = ?',
        'removed:' + String(key), '', Number(studentId), Number(docId)),
    /* MANY FILES PER SLOT, ONE SLOT PER DOCUMENT.
     *
     * "Add multi doc upload option for English tests, semester mark sheets,
     * GRE/GMAT etc."
     *
     * The table always allowed it — addDocument INSERTs — but every reader took
     * one row and the upload path deleted the previous one first, so the slot
     * behaved as though it held a single file. A student with eight semester
     * marksheets had to merge them into one PDF before they could send them.
     *
     * docByKey keeps returning the NEWEST, because everything that reads a slot
     * as one thing (the counsellor's download link, the readiness ring, the
     * message that says a document is ready) is still right to: the verification
     * is of the SLOT. That is deliberate — verify each file separately and a
     * slot becomes partly verified, and every gate that reads "documents
     * verified" then has to decide what partly means. */
    docByKey: (studentId, key) =>
      db.one('SELECT * FROM documents WHERE student_id = ? AND doc_key = ? '
        + 'ORDER BY id desc LIMIT 1', Number(studentId), String(key)),
    /** Every file in one slot, oldest first — the order a set was sent in. */
    docsInKey: (studentId, key) => db.all(
      'SELECT * FROM documents WHERE student_id = ? AND doc_key = ? ORDER BY id asc',
      Number(studentId), String(key)),
    /** Go-live spam test (3 Nov): how much of the disk one student's files
        take — every row, the ones moved out of their slot included, because
        those files are still on the disk. */
    docUsage: studentId => {
      const r = db.one('SELECT COUNT(*) AS files, COALESCE(SUM(bytes), 0) AS bytes FROM documents WHERE student_id = ?', Number(studentId)) || {};
      return { files: Number(r.files || 0), bytes: Number(r.bytes || 0) };
    },
    /** Patch 276: every stored file's size, for the Storage card. */
    docFilesAll: () => db.all('SELECT id, student_id, doc_key, filename, stored_name, bytes FROM documents WHERE id > ?', 0),
    /** Patch 276: a photo replaced by its smaller copy. */
    docShrunk: (studentId, docId, storedName, filename, bytes) => db.run(
      'UPDATE documents SET stored_name = ?, filename = ?, bytes = ? WHERE student_id = ? AND id = ?',
      String(storedName), String(filename), Number(bytes), Number(studentId), Number(docId)),
    /** One file by its own id, checked against the student it belongs to. */
    docById: (studentId, docId) => db.one(
      'SELECT * FROM documents WHERE student_id = ? AND id = ?',
      Number(studentId), Number(docId)),
    /** One file out of a slot, leaving the rest of the set alone. */
    removeDocFile: (studentId, docId) => db.run(
      'DELETE FROM documents WHERE student_id = ? AND id = ?',
      Number(studentId), Number(docId)),
    /* `who` is 'student' or 'staff', and it decides who may remove the row
       later. It defaults to 'student' rather than being required: the one
       route that omits it is the student's own upload, and a caller who forgets
       gets the answer that grants nothing. */
    addDocument(studentId, key, filename, storedName, bytes, who) {
      /* Patch 347: a new copy answers the query on the old one — the reason
         and the message leave the Documents screen (Activity keeps them). */
      try { db.run("UPDATE documents SET query_reason = '', query_msg = '' WHERE student_id = ? AND doc_key = ? AND status = 'rescan'", Number(studentId), String(key)); } catch (e) { /* an older database */ }
      db.run(`INSERT INTO documents
                (student_id, doc_key, filename, stored_name, bytes, status, uploaded_at, uploaded_by)
              VALUES (?, ?, ?, ?, ?, 'wait', ?, ?)`,
        Number(studentId), String(key), filename, storedName, Number(bytes), now(),
        /* Patch 177 (item 5): 'partner' — the student's agency filed it. Not
           the student's to remove, and the office can see who sent it. */
        who === 'staff' ? 'staff' : who === 'partner' ? 'partner' : 'student');
      return this.docByKey(studentId, key);
    },
    /* Patch 177 (item 5): the lead this student was converted from, if any —
       the "Source: lead" the office's list filters on. */
    convertedLeadOf: studentId => db.one('SELECT * FROM enquiries WHERE student_id = ? AND status = ?',
      Number(studentId), 'converted'),
    setDocStatus: (studentId, key, status) =>
      db.run('UPDATE documents SET status = ? WHERE student_id = ? AND doc_key = ?',
        status, Number(studentId), String(key)),
    removeDocument: (studentId, key) =>
      db.run('DELETE FROM documents WHERE student_id = ? AND doc_key = ?', Number(studentId), String(key)),

    /* ---- messages ---- */
    /* Round 178 (BUG-094): the CONVERSATION — what people wrote. A notice
       ("I have added … to your list", a document request, a payment) is not
       in it; every reader of a thread (the screens, the unread counts, "who
       spoke last", the alerts) reads this and so leaves notices out. */
    getMessages: id => db.all('SELECT * FROM messages WHERE student_id = ? ORDER BY id asc', Number(id))
      .filter(m => String(m.kind || 'msg') !== 'notice'),
    /* …and the notices, for the Activity timeline. */
    getNotices: id => db.all('SELECT * FROM messages WHERE student_id = ? ORDER BY id asc', Number(id))
      .filter(m => String(m.kind || 'msg') === 'notice'),
    /* A notice, written once. The same sentence to the same student inside
       ten minutes is the same event (one document request was posted three
       times), so it is not written again. Returns whether it was written. */
    addNotice(studentId, body, author, sender) {
      const text = String(body || '');
      const cut = Date.now() - 10 * 60 * 1000;
      const dupe = db.all('SELECT * FROM messages WHERE student_id = ?', Number(studentId))
        .some(m => String(m.kind || 'msg') === 'notice' && String(m.body) === text
          && Date.parse(m.created_at) >= cut);
      if (dupe) return false;
      /* Read by both sides from the start: no unread counter counts a notice. */
      db.run(`INSERT INTO messages (student_id, sender, body, file, author, created_at, kind, read_by_student, read_by_staff)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        Number(studentId), sender === 'me' ? 'me' : 'them', text, '',
        String(author == null ? '' : author).slice(0, 80), now(), 'notice', 1, 1);
      return true;
    },
    /* Round 178: notices that should be messages, put back. `isMsg(row)`
       decides; returns how many. Safe to run on every boot. */
    unmarkNotices(isMsg) {
      let n = 0;
      db.all('SELECT * FROM messages WHERE id > ?', 0).forEach(m => {
        if (String(m.kind || 'msg') !== 'notice' || !isMsg(m)) return;
        db.run('UPDATE messages SET kind = ? WHERE id = ?', 'msg', m.id);
        n++;
      });
      return n;
    },
    /* Round 178: existing rows re-marked. `isNotice(row)` decides; returns how many. */
    markNotices(isNotice) {
      let n = 0;
      db.all('SELECT * FROM messages WHERE id > ?', 0).forEach(m => {
        if (String(m.kind || 'msg') === 'notice' || !isNotice(m)) return;
        db.run('UPDATE messages SET kind = ?, read_by_student = ?, read_by_staff = ? WHERE id = ?', 'notice', 1, 1, m.id);
        n++;
      });
      return n;
    },
    deleteMessage: id => db.run('DELETE FROM messages WHERE id = ?', Number(id)),
    /* `author` is who it is FROM, in words the student can read: a
       counsellor's own name, or the office's name for everything it sends
       itself. Optional, because the ninety-odd automatic messages elsewhere
       in this application pass nothing and are labelled where they are
       rendered — an empty author is "we do not know", not "nobody". */
    addMessage(studentId, sender, body, file, author) {
      db.run(`INSERT INTO messages (student_id, sender, body, file, author, created_at)
              VALUES (?, ?, ?, ?, ?, ?)`,
        Number(studentId), sender, body || '', file || '',
        String(author == null ? '' : author).slice(0, 80), now());
    },
    /* Messages from before the sender was recorded. `nameFor(row)` returns the
       name to stamp, or '' to leave the row as it is. Returns how many moved. */
    backfillMessageAuthors(nameFor) {
      let n = 0;
      db.all("SELECT * FROM messages WHERE sender = ? AND (author IS NULL OR author = '')", 'them').forEach(m => {
        const who = String(nameFor(m) || '').slice(0, 80);
        if (!who) return;
        db.run('UPDATE messages SET author = ? WHERE id = ?', who, m.id);
        n++;
      });
      return n;
    },

    /* ---- saved scholarships ---- */
    getSaved: id => db.all('SELECT * FROM saved_scholarships WHERE student_id = ?', Number(id)).map(r => r.sch_id),
    saveScholarship: (studentId, schId) =>
      db.run('INSERT OR REPLACE INTO saved_scholarships (student_id, sch_id, saved_at) VALUES (?, ?, ?)',
        Number(studentId), String(schId), now()),
    unsaveScholarship: (studentId, schId) =>
      db.run('DELETE FROM saved_scholarships WHERE student_id = ? AND sch_id = ?',
        Number(studentId), String(schId)),

    /* ---- orders ---- */
    addOrder(o) {
      db.run(`INSERT INTO orders
        (student_id, reference, package, package_id, public_unis, gross_paise, name, email, phone, status, created_at, items, kind, accepted, plan, paid_paise)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        o.studentId ? Number(o.studentId) : null, o.reference, o.package,
        String(o.packageId || ''),
        Number(o.publicUnis || 0), Number(o.grossPaise || 0),
        o.name || '', String(o.email || '').toLowerCase(), o.phone || '', o.status || 'paid', now(),
        JSON.stringify(o.items || []), o.kind || 'package',
        o.accepted ? JSON.stringify(o.accepted) : '',
        o.plan ? JSON.stringify(o.plan) : '', Number(o.paidPaise || 0));
      const made = db.one('SELECT * FROM orders WHERE reference = ?', o.reference);
      if (made) stampTouch('order', made.id);
      return made;
    },
    ordersFor: id => db.all('SELECT * FROM orders WHERE student_id = ? ORDER BY id desc', Number(id)),
    /* The schedule and the running total, written together — a plan that says
       a part is paid and a total that has not moved is a reconciliation nobody
       can do. */
    setOrderPlan(reference, plan, paidPaise) {
      db.run('UPDATE orders SET plan = ?, paid_paise = ? WHERE reference = ?',
        plan ? JSON.stringify(plan) : '', Number(paidPaise || 0), String(reference));
      return db.one('SELECT * FROM orders WHERE reference = ?', String(reference));
    },
    /*
     * EVERY order, including the ones nobody has signed up for yet.
     *
     * The office counted its orders by walking the students and asking each one
     * what they had bought. An order placed by a visitor who has not yet made
     * an account has no student to walk from — so it was counted nowhere, shown
     * nowhere, and the Organisation screen read "0 orders placed" to somebody
     * who had just placed four. Buying before signing up is the normal path on
     * this site; it cannot be the path that disappears.
     */
    allOrders: () => db.all('SELECT * FROM orders ORDER BY id desc'),
    orderByReference: r => db.one('SELECT * FROM orders WHERE reference = ?', String(r)),
    orderByGateway: g =>
      db.one('SELECT * FROM orders WHERE gateway_order_id = ?', String(g)),
    /** Patch 185: one gateway order — its currency, amount and part. */
    putGatewayOrder({ gatewayOrderId, reference, partN, currency, amountMinor, inrPaise }) {
      db.run('INSERT OR REPLACE INTO gateway_orders (gateway_order_id, reference, part_n, currency, amount_minor, inr_paise, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        String(gatewayOrderId), String(reference), partN == null ? null : Number(partN), String(currency || 'INR'),
        Math.round(Number(amountMinor) || 0), Math.round(Number(inrPaise) || 0), new Date().toISOString());
    },
    setOrderLocal: (reference, currency, localMinor, residence) =>
      db.run('UPDATE orders SET currency = ?, local_minor = ?, residence = ? WHERE reference = ?',
        String(currency || ''), Math.round(Number(localMinor) || 0), String(residence || ''), String(reference)),
    setOrderTaxMode: (reference, mode) =>
      db.run('UPDATE orders SET tax_mode = ? WHERE reference = ?', String(mode || ''), String(reference)),
    gatewayOrder: id => db.one('SELECT * FROM gateway_orders WHERE gateway_order_id = ?', String(id)),
    setOrderGateway: (reference, gatewayOrderId) =>
      db.run('UPDATE orders SET gateway_order_id = ? WHERE reference = ?',
        String(gatewayOrderId), String(reference)),
    setOrderStatus: (reference, status) =>
      db.run('UPDATE orders SET status = ? WHERE reference = ?',
        String(status), String(reference)),
    /*
     * Paid, and when, and by which payment.
     *
     * The payment id is kept because it is the only handle a refund or a
     * dispute can be raised against later — an order reference means nothing to
     * the gateway. `paid_at` is separate from `created_at`: an order created on
     * Friday and paid on Monday is a normal thing, and collapsing the two loses
     * the fact.
     */
    setOrderPaid: (reference, paymentId) =>
      db.run('UPDATE orders SET status = ?, gateway_payment_id = ?, paid_at = ? '
        + 'WHERE reference = ?',
        'paid', String(paymentId || ''), now(), String(reference)),
    ordersByEmail: e => db.all('SELECT * FROM orders WHERE email = ? ORDER BY id desc', String(e).toLowerCase()),
    /* An order placed before signing up is claimed the moment that email
       registers — otherwise a student who paid as a guest signs in to an empty
       dashboard, which is the worst possible first impression after paying. */
    claimOrders(studentId, email) {
      /* 8 Oct (F1): a STUDENT claims orders. This ran on every sign-in, so an
         administrator signing in with the address a test order was placed
         under took that order onto their own account — which is exactly the
         rule the order route now keeps, undone at the next login. */
      const who = this.studentById(studentId);
      if (!who || who.role !== 'student') return 0;
      const rows = db.all('SELECT * FROM orders WHERE email = ?', String(email).toLowerCase());
      rows.filter(r => !r.student_id).forEach(r =>
        db.run('UPDATE orders SET student_id = ? WHERE reference = ?', Number(studentId), r.reference));
      return rows.length;
    },
    /* Whose order it is. Used by the start-up repair and by nothing a browser
       can reach directly — the rule that the id must be a STUDENT's is kept by
       the callers, and both of them are in this file or next to the order
       route. */
    setOrderStudent: (reference, studentId) =>
      db.run('UPDATE orders SET student_id = ? WHERE reference = ?',
        studentId == null ? null : Number(studentId), String(reference)),
    /* What came back. Kept as its own running figure rather than subtracted
       from paid_paise, so the plan's "part 2 paid on the 14th by UPI" stays
       true after a refund. */
    setOrderRefunded: (reference, paise) =>
      db.run('UPDATE orders SET refunded_paise = ? WHERE reference = ?',
        Math.max(0, Math.round(Number(paise) || 0)), String(reference)),

    /* ---- payments: the ledger behind the order totals (F2) ---- */
    addPayment(p) {
      const r = db.run(`INSERT INTO payments
        (order_ref, student_id, paise, at, method, reference, note, by_staff, kind, part_n, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        String(p.orderRef), p.studentId == null ? null : Number(p.studentId),
        Math.round(Number(p.paise) || 0), String(p.at || now()),
        String(p.method || 'other').slice(0, 20), String(p.reference || '').slice(0, 80),
        String(p.note || '').slice(0, 400), String(p.byStaff || '').slice(0, 80),
        p.kind === 'refund' ? 'refund' : 'payment',
        p.partN == null ? null : Number(p.partN), now());
      return db.one('SELECT * FROM payments WHERE id = ?', Number(r.lastInsertRowid));
    },
    paymentsFor: ref => db.all('SELECT * FROM payments WHERE order_ref = ? ORDER BY id asc', String(ref)),
    /* Every payment, grouped by order, in one read — the order book draws two
       hundred rows and must not ask two hundred times. */
    paymentsByOrder() {
      const out = {};
      db.all('SELECT * FROM payments WHERE id > ? ORDER BY id asc', 0).forEach(p => {
        (out[String(p.order_ref)] = out[String(p.order_ref)] || []).push(p);
      });
      return out;
    },

    /* ---- the catalogue, asked of the database ----
     *
     * Nothing below reads the whole table. Each answers one question the
     * site asks — this university, this country's on-site universities, the
     * rows that match what a student typed — on an index, so a catalogue of
     * a million rows answers as fast as one of a hundred. The JSON driver
     * (no SQLite on the machine) answers the same questions by filtering in
     * JavaScript, which is fine for a development database. */
    catalogueStats() {
      if (db.kind !== 'sqlite') {
        const rows = db.all('SELECT * FROM programmes WHERE id > ?', '');
        return { total: rows.length, onSite: rows.filter(r => r.active && !r.search_only).length,
          searchOnly: rows.filter(r => r.active && r.search_only).length, hidden: rows.filter(r => !r.active).length,
          zeroTuition: rows.filter(r => r.active && !r.total_inr).length };
      }
      const r = db.one(`SELECT COUNT(*) AS total,
        SUM(CASE WHEN active = 1 AND search_only = 0 THEN 1 ELSE 0 END) AS onSite,
        SUM(CASE WHEN active = 1 AND search_only = 1 THEN 1 ELSE 0 END) AS searchOnly,
        SUM(CASE WHEN active = 0 THEN 1 ELSE 0 END) AS hidden,
        SUM(CASE WHEN active = 1 AND total_inr = 0 THEN 1 ELSE 0 END) AS zeroTuition
        FROM programmes`) || {};
      return { total: r.total || 0, onSite: r.onSite || 0, searchOnly: r.searchOnly || 0, hidden: r.hidden || 0, zeroTuition: r.zeroTuition || 0 };
    },
    /** Rows on the site — the finder's, and the lists'. Small by design. */
    rowsOnSite(country) {
      if (db.kind !== 'sqlite') {
        return db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => r.active && !r.search_only && (!country || r.country === country));
      }
      return country
        ? db.all('SELECT * FROM programmes WHERE active = 1 AND search_only = 0 AND country = ? ORDER BY university', country)
        : db.all('SELECT * FROM programmes WHERE active = 1 AND search_only = 0 ORDER BY university');
    },
    /**
     * Patch 180: the finder's candidates for one set of boxes — on-site live
     * rows narrowed by what the database can narrow on (destination, level
     * with MBAs under Master's, field, how one applies, the words typed),
     * the office's featured rows first, then by fit, at most `limit`.
     * Returns { rows, more } — `more` when the limit cut the set. The finder's
     * own rules (find.js run) then run over these rows only, so the UK and
     * USA (60,000 rows) are never all in memory for one visitor.
     */
    findCandidates({ country, level, field, apply, match, universities, publicOnly, privateOnly, limit, sort } = {}) {
      const lim = Math.max(1, Math.min(20000, Number(limit) || 4000));
      const lv = String(level || '').toLowerCase();
      const levels = !lv ? null : (lv === 'master' || lv === 'mba') ? ['master', 'mba'] : [lv];
      const feeSql = "CASE WHEN fee_model IN ('free', 'package') THEN fee_model WHEN is_public = 1 THEN 'package' ELSE 'free' END";
      if (db.kind !== 'sqlite') {
        const rows = db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => r.active && !r.search_only && r.level && r.field
          && (!country || r.country === country) && (!levels || levels.includes(String(r.level).toLowerCase()))
          && (!field || r.field === field) && (!publicOnly || r.is_public) && (!privateOnly || !r.is_public)
          && (!apply || ((r.fee_model === 'free' || r.fee_model === 'package') ? r.fee_model : (r.is_public ? 'package' : 'free')) === apply));
        return { rows: rows.slice(0, lim), more: rows.length > lim };
      }
      const w = ["active = 1", "search_only = 0", "COALESCE(level, '') <> ''", "COALESCE(field, '') <> ''"]; const a = [];
      if (country) { w.push('country = ?'); a.push(String(country)); }
      if (levels) { w.push('LOWER(level) IN (' + levels.map(() => '?').join(',') + ')'); a.push(...levels); }
      if (field) { w.push('field = ?'); a.push(String(field)); }
      if (publicOnly) w.push('is_public = 1');
      if (privateOnly) w.push('is_public = 0');
      if (apply === 'free' || apply === 'package') { w.push(feeSql + ' = ?'); a.push(apply); }
      const m = match ? ftsMatch(match) : '';
      /* The words typed: rows the full-text index finds, OR rows at the
         universities the search box names (by short name, alias or campus
         city — unisearch.js), which the index cannot know. */
      const unis = Array.isArray(universities) ? universities.filter(Boolean).slice(0, 400) : [];
      if (m && unis.length) {
        w.push('(rowid IN (SELECT rowid FROM prog_fts WHERE prog_fts MATCH ?) OR university IN (' + unis.map(() => '?').join(',') + '))');
        a.push(m, ...unis);
      } else if (m) { w.push('rowid IN (SELECT rowid FROM prog_fts WHERE prog_fts MATCH ?)'); a.push(m); }
      else if (unis.length) { w.push('university IN (' + unis.map(() => '?').join(',') + ')'); a.push(...unis); }
      /* Patch 183 (review): which rows survive when the set is cut follows
         the sort asked for — A–Z by programme, cost by the known fee — and
         otherwise spreads across universities (a fixed shuffle of rowid)
         instead of taking the alphabetical front: UK searches came back as
         "Aston" to "Coventry" only. */
      const order = sort === 'az' ? 'program ASC, university ASC'
        : sort === 'cost' ? "CASE WHEN fee_indicative = 1 OR total_inr <= 0 THEN 1 ELSE 0 END ASC, total_inr ASC, university ASC"
        : 'featured DESC, feature_sort ASC, COALESCE(fit, 0) DESC, ((rowid * 7919) % 10007) ASC';
      const rows = db.all('SELECT rowid AS _rid, * FROM programmes WHERE ' + w.join(' AND ')
        + ' ORDER BY ' + order + ' LIMIT ?', ...a, lim + 1);
      const kept = rows.slice(0, lim);
      /* Handed back in the order the finder always had them (rowsOnSite's,
         by university) — its sorts are stable, so ties keep falling the way
         they did before patch 180. */
      kept.sort((x, y) => (x.university < y.university ? -1 : x.university > y.university ? 1 : x._rid - y._rid));
      return { rows: kept, more: rows.length > lim };
    },
    /** Patch 180: the public on-site rows, four columns, in rowsOnSite's order — the package walk (who a quota names). */
    publicOnSite() {
      if (db.kind !== 'sqlite') return this.rowsOnSite().filter(r => r.is_public).map(r => ({ id: r.id, university: r.university, uni_slug: r.uni_slug, is_public: r.is_public }));
      return db.all('SELECT id, university, uni_slug, is_public FROM programmes WHERE active = 1 AND search_only = 0 AND is_public = 1 ORDER BY university');
    },
    /** Patch 183: distinct programme names on the site, with university and kind — the suggestion filter. */
    programmeNamesOnSite() {
      if (db.kind !== 'sqlite') return this.rowsOnSite().map(r => ({ program: r.program, university: r.university, is_public: r.is_public }));
      return db.all('SELECT DISTINCT program, university, is_public FROM programmes WHERE active = 1 AND search_only = 0');
    },
    /** Patch 180: one line per on-site university, city and kind — the search box's index. */
    uniNamesOnSite() {
      if (db.kind !== 'sqlite') {
        const seen = new Set();
        return this.rowsOnSite().filter(r => { const k = [r.university, r.short_name, r.city, r.is_public].join('|'); if (seen.has(k)) return false; seen.add(k); return true; })
          .map(r => ({ university: r.university, short_name: r.short_name, city: r.city, is_public: r.is_public }));
      }
      /* Only rows the finder can show (a level and a field), as findCandidates. */
      return db.all("SELECT DISTINCT university, short_name, city, is_public FROM programmes WHERE active = 1 AND search_only = 0 AND COALESCE(level, '') <> '' AND COALESCE(field, '') <> '' ORDER BY university");
    },
    /** Patch 180: country, level, field and intakes of every on-site row — the finder's facet lists, nothing else. */
    facetRowsOnSite() {
      if (db.kind !== 'sqlite') return this.rowsOnSite().map(r => ({ country: r.country, level: r.level, field: r.field, intakes: r.intakes }));
      return db.all("SELECT country, level, field, intakes FROM programmes WHERE active = 1 AND search_only = 0 AND COALESCE(level, '') <> '' AND COALESCE(field, '') <> ''");
    },
    /** Every live row at one university, by its page address. */
    rowsForUniversity(slug) {
      if (db.kind !== 'sqlite') return db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => r.active && r.uni_slug === String(slug));
      return db.all('SELECT * FROM programmes WHERE uni_slug = ? AND active = 1', String(slug));
    },
    /** Every row at one university, hidden ones too — the import's duplicate check. */
    rowsForUniversityAll(slug) {
      if (db.kind !== 'sqlite') return db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => r.uni_slug === String(slug));
      return db.all('SELECT * FROM programmes WHERE uni_slug = ?', String(slug));
    },
    /** Live rows in these countries — what the matcher works from. */
    /* Patch 318: rowsForCountries(codes) a slice at a time — the row numbers
       first (the same statement, so the same rows in the same order), then
       the rows behind any few hundred of them. For the reader that must let
       the server answer between slices (server/guides.js). */
    rowNumbersForCountries(codes) {
      if (db.kind !== 'sqlite') return null;
      const cs = [...new Set((codes || []).map(c => String(c || '').toUpperCase()).filter(Boolean))];
      const w = ['active = 1']; const a = [];
      if (cs.length) { w.push('country IN (' + cs.map(() => '?').join(',') + ')'); a.push(...cs); }
      return db.all('SELECT rowid AS n FROM programmes WHERE ' + w.join(' AND '), ...a).map(r => r.n);
    },
    rowsByNumbers(numbers) {
      const ns = (numbers || []).map(Number).filter(Number.isFinite);
      if (db.kind !== 'sqlite' || !ns.length) return [];
      const got = new Map(db.all('SELECT rowid AS _n, * FROM programmes WHERE rowid IN (' + ns.map(() => '?').join(',') + ')', ...ns)
        .map(r => { const n = r._n; delete r._n; return [n, r]; }));
      return ns.map(n => got.get(n)).filter(Boolean);
    },
    rowsForCountries(codes, opts) {
      const cs = [...new Set((codes || []).map(c => String(c || '').toUpperCase()).filter(Boolean))];
      /* Patch 179: `levels` narrows to those catalogue levels (lower case) —
         the matcher's rows, read by level in the database rather than every
         level read and most of it thrown away. */
      const lv = opts && Array.isArray(opts.levels) && opts.levels.length
        ? [...new Set(opts.levels.map(l => String(l || '').toLowerCase()).filter(Boolean))] : null;
      if (db.kind !== 'sqlite') return db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => r.active && (!cs.length || cs.includes(r.country))
        && (!lv || lv.includes(String(r.level || '').toLowerCase())) && (!(opts && opts.onSite) || !r.search_only));
      const w = ['active = 1']; const a = [];
      if (cs.length) { w.push('country IN (' + cs.map(() => '?').join(',') + ')'); a.push(...cs); }
      if (lv) { w.push('LOWER(level) IN (' + lv.map(() => '?').join(',') + ')'); a.push(...lv); }
      /* Patch 180: `onSite` — only the rows on the site (the matcher with no destination). */
      if (opts && opts.onSite) w.push('search_only = 0');
      return db.all('SELECT * FROM programmes WHERE ' + w.join(' AND ') + (opts && opts.onSite ? ' ORDER BY university' : ''), ...a);
    },
    /** Patch 179: the rows baked into the build (ids gated-… and 9000…), three columns. */
    bakedProgrammes() {
      if (db.kind !== 'sqlite') return db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => /^(gated-|9000)/.test(String(r.id))).map(r => ({ id: r.id, country: r.country, active: r.active }));
      return db.all("SELECT id, country, active FROM programmes WHERE id LIKE 'gated-%' OR id LIKE '9000%'");
    },
    /** Patch 179: id, fee and band of every priced row — the start-up band check, without whole rows. */
    programmeBands() {
      if (db.kind !== 'sqlite') return db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => Number(r.total_inr) > 0).map(r => ({ id: r.id, total_inr: r.total_inr, band: r.band }));
      return db.all('SELECT id, total_inr, band FROM programmes WHERE total_inr > 0');
    },
    /** Patch 179: the levels each country offers on the site (lower case) — the sitemap's finder addresses. */
    levelsOnSite() {
      const out = {};
      const rows = db.kind !== 'sqlite'
        ? db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => r.active && !r.search_only && r.level && r.field)
        : db.all("SELECT DISTINCT country, level FROM programmes WHERE active = 1 AND search_only = 0 AND COALESCE(level, '') <> '' AND COALESCE(field, '') <> ''");
      rows.forEach(r => { (out[r.country] = out[r.country] || new Set()).add(String(r.level).toLowerCase()); });
      return out;
    },
    /** Patch 179: does this country have a live programme with this fee model? */
    hasFeeModel(country, model) {
      if (db.kind !== 'sqlite') return db.all('SELECT * FROM programmes WHERE id > ?', '').some(r => r.active && !r.search_only && r.country === country && r.fee_model === model);
      return !!db.one('SELECT 1 AS x FROM programmes WHERE active = 1 AND search_only = 0 AND country = ? AND fee_model = ? LIMIT 1', String(country), String(model));
    },
    /** Live universities, counted. listed: on the site only. */
    /* Programmes, counted the way the site counts universities: only what is
       actually on it. countByCountry() counts every row in the table,
       search-only ones included, which is the right answer for the Catalogue
       screen and the wrong one for a destination page — it made the tile
       claim four more programmes than the finder underneath it could show. */
    countProgrammes({ country, listed, isPublic } = {}) {
      if (db.kind !== 'sqlite') {
        return db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r =>
          r.active && (!listed || !r.search_only) && (!country || r.country === country)
          && (isPublic === undefined || !!r.is_public === !!isPublic)).length;
      }
      const w = ['active = 1']; const a = [];
      if (listed) w.push('search_only = 0');
      if (isPublic !== undefined) w.push(isPublic ? 'is_public = 1' : 'is_public = 0');
      if (country) { w.push('country = ?'); a.push(country); }
      return (db.one('SELECT COUNT(*) AS n FROM programmes WHERE ' + w.join(' AND '), ...a) || {}).n || 0;
    },

    countUniversities({ country, listed } = {}) {
      if (db.kind !== 'sqlite') {
        const s = new Set();
        db.all('SELECT * FROM programmes WHERE id > ?', '').forEach(r => { if (r.active && (!listed || !r.search_only) && (!country || r.country === country)) s.add(r.uni_slug); });
        return s.size;
      }
      const w = ['active = 1']; const a = [];
      if (listed) w.push('search_only = 0');
      if (country) { w.push('country = ?'); a.push(country); }
      return (db.one('SELECT COUNT(DISTINCT uni_slug) AS n FROM programmes WHERE ' + w.join(' AND '), ...a) || {}).n || 0;
    },
    /** Live programmes per country — the office's counters. */
    countByCountry() {
      const out = {};
      if (db.kind !== 'sqlite') {
        db.all('SELECT * FROM programmes WHERE id > ?', '').forEach(r => { out[r.country] = (out[r.country] || 0) + 1; });
        return out;
      }
      db.all('SELECT country, COUNT(*) AS n FROM programmes GROUP BY country').forEach(r => { out[r.country] = r.n; });
      return out;
    },
    /** The page addresses of live universities, in slices — for the sitemap. */
    uniSlugs({ country, listed, limit, offset } = {}) {
      if (db.kind !== 'sqlite') {
        const s = [...new Set(db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => r.active && (!listed || !r.search_only) && (!country || r.country === country)).map(r => r.uni_slug))].sort();
        return s.slice(offset || 0, (offset || 0) + (limit || s.length));
      }
      const w = ['active = 1']; const a = [];
      if (listed) w.push('search_only = 0');
      if (country) { w.push('country = ?'); a.push(country); }
      return db.all('SELECT DISTINCT uni_slug FROM programmes WHERE ' + w.join(' AND ') + ' ORDER BY uni_slug'
        + (limit ? ' LIMIT ' + Number(limit) + ' OFFSET ' + Number(offset || 0) : ''), ...a).map(r => r.uni_slug);
    },
    /** Round 178 (sitemap): uni_slug → the newest updated_at of its live programmes. */
    uniLastmods() {
      const out = new Map();
      if (db.kind !== 'sqlite') {
        db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => r.active).forEach(r => {
          const t = String(r.updated_at || '');
          if (t > (out.get(r.uni_slug) || '')) out.set(r.uni_slug, t);
        });
        return out;
      }
      db.all('SELECT uni_slug, MAX(updated_at) AS at FROM programmes WHERE active = 1 GROUP BY uni_slug')
        .forEach(r => out.set(r.uni_slug, String(r.at || '')));
      return out;
    },
    /**
     * Universities in a country for its page: the ones on the site first,
     * then whoever has the most on offer, `limit` in all. Returns their rows.
     */
    rowsForCountryPage(country, limit) {
      if (db.kind !== 'sqlite') {
        const rows = db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => r.active && r.country === country);
        const by = {}; rows.forEach(r => { const u = by[r.uni_slug] = by[r.uni_slug] || { n: 0, listed: 0 }; u.n++; if (!r.search_only) u.listed = 1; });
        const keep = new Set(Object.entries(by).sort((a, b) => (b[1].listed - a[1].listed) || (b[1].n - a[1].n)).slice(0, limit).map(e => e[0]));
        return rows.filter(r => keep.has(r.uni_slug));
      }
      const top = db.all(`SELECT uni_slug FROM programmes WHERE active = 1 AND country = ?
        GROUP BY uni_slug ORDER BY MIN(search_only) ASC, MAX(featured) DESC, COUNT(*) DESC, MIN(university) ASC LIMIT ?`, country, Number(limit)).map(r => r.uni_slug);
      if (!top.length) return [];
      return db.all('SELECT * FROM programmes WHERE active = 1 AND country = ? AND uni_slug IN (' + top.map(() => '?').join(',') + ')', country, ...top);
    },
    /**
     * The search box: rows whose university, short name, city, programme or
     * field carry every word typed, each word as a prefix. Through the
     * full-text index; ids come back in the index's own order.
     */
    searchRows(q, limit) {
      const words = String(q || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .split(/\s+/).map(w => w.replace(/[^a-z0-9]/g, '')).filter(Boolean).slice(0, 6);
      if (!words.length) return [];
      if (db.kind !== 'sqlite') {
        return db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => r.active && words.every(w =>
          (r.university + ' ' + r.short_name + ' ' + r.city + ' ' + r.program + ' ' + r.field + ' ' + (r.tags || '')).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').includes(w)))
          .slice(0, limit || 200);
      }
      const match = ftsMatch(q);
      /* By rowid, which the index row shares with the programme (ftsPut):
         a thousand rowid lookups are eight milliseconds; the same list by
         the text id was four hundred. */
      const rids = db.all('SELECT rowid AS rid FROM prog_fts WHERE prog_fts MATCH ? LIMIT ?', match, Number(limit || 200) * 3).map(r => r.rid);
      if (!rids.length) return [];
      return db.all('SELECT * FROM programmes WHERE active = 1 AND rowid IN (' + rids.map(() => '?').join(',') + ')', ...rids).slice(0, limit || 200);
    },
    /**
     * The country page's filters, answered by the database: the live rows
     * in `country` clearing every filter, grouped by university with the
     * number that cleared, universities on the site first. `bars` are the
     * country's CGPA rules for rows that state none.
     */
    filterUniversities({ country, level, field, cgpa, cgpaAsGerman, ggpa, season, budget, free, q, bars, limit }) {
      const w = ['active = 1', 'country = ?']; const a = [country];
      /* Round 178 (F7.1): Master's takes the MBAs too. */
      const lvMba = String(level || '').toLowerCase() === 'master';
      if (level) { w.push("LOWER(COALESCE(NULLIF(level, ''), 'master')) " + (lvMba ? "IN (?, 'mba')" : '= ?')); a.push(String(level).toLowerCase()); }
      if (field) { w.push('field = ?'); a.push(field); }
      /* Round 175: a row with a German grade and no CGPA is held to that grade
         (cgpaAsGerman: the student's CGPA converted, api.js); one with
         neither to the destination's bar. */
      const gFromC = Number(cgpaAsGerman) || 0;
      if (cgpa) {
        w.push('((min_cgpa IS NOT NULL AND min_cgpa <= ?)'
          + (gFromC ? ' OR (min_cgpa IS NULL AND german_gpa IS NOT NULL AND german_gpa >= ?)' : '')
          + ' OR (min_cgpa IS NULL AND ' + (gFromC ? 'german_gpa IS NULL AND ' : '') + '((is_public = 1 AND ? <= ?) OR (is_public = 0 AND ? <= ?))))');
        if (gFromC) a.push(cgpa, gFromC); else a.push(cgpa);
        a.push(Number((bars || {}).pub) || 0, cgpa, Number((bars || {}).priv) || 0, cgpa);
      }
      if (ggpa) { w.push('(german_gpa IS NULL OR german_gpa >= ?)'); a.push(ggpa); }
      if (season) { w.push('intakes LIKE ?'); a.push('%"season":"' + season + '"%'); }
      /* Round 178: an indicative (agent-portal) fee is not one a visitor may
         filter on — passing a budget would tell them the range. */
      if (budget) { w.push('total_inr <= ? AND fee_indicative = 0'); a.push(budget); }
      if (free) w.push("fee_model = 'free'");
      /* The search words arrive with their accents stripped ("munchen"), so
         the names they are compared with are folded the same way — "münchen"
         and "köln" found nothing before patch 143. */
      (q || []).forEach(word => { w.push("REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(university || ' ' || short_name || ' ' || city), 'ü', 'u'), 'Ü', 'u'), 'ö', 'o'), 'Ö', 'o'), 'ä', 'a'), 'Ä', 'a'), 'ß', 'ss'), 'é', 'e'), 'è', 'e') LIKE ?"); a.push('%' + word + '%'); });
      if (db.kind !== 'sqlite') {
        /* The development store: the same question, in JavaScript. */
        const rows = db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => r.active && r.country === country);
        const ok = r => (!level || String(r.level || 'master').toLowerCase() === String(level).toLowerCase()
            || (lvMba && String(r.level || '').toLowerCase() === 'mba'))
          && (!field || r.field === field)
          && (!cgpa || (r.min_cgpa != null ? r.min_cgpa <= cgpa
            : (gFromC && r.german_gpa != null) ? r.german_gpa >= gFromC
            : ((r.is_public ? Number((bars || {}).pub) || 0 : Number((bars || {}).priv) || 0) <= cgpa)))
          && (!ggpa || r.german_gpa == null || r.german_gpa >= ggpa)
          && (!season || String(r.intakes || '').includes('"season":"' + season + '"'))
          && (!budget || ((r.total_inr || 0) <= budget && !r.fee_indicative)) && (!free || r.fee_model === 'free')
          && (q || []).every(word => (r.university + ' ' + r.short_name + ' ' + r.city).toLowerCase().includes(word));
        const by = {}; rows.forEach(r => { const u = by[r.uni_slug] = by[r.uni_slug] || { slug: r.uni_slug, matching: 0, rows: [] }; u.rows.push(r); if (ok(r)) u.matching++; });
        return Object.values(by).filter(u => u.matching).sort((x, y) => (y.rows.some(r => !r.search_only) - x.rows.some(r => !r.search_only)) || (y.matching - x.matching)).slice(0, limit || 50)
          .map(u => Object.assign(uniSummary(u.rows), { slug: u.slug, matching: u.matching }));
      }
      const groups = db.all('SELECT uni_slug, COUNT(*) AS matching, MIN(search_only) AS so, MAX(featured) AS f FROM programmes WHERE ' + w.join(' AND ')
        + ' GROUP BY uni_slug ORDER BY so ASC, f DESC, matching DESC, MIN(university) ASC LIMIT ?', ...a, Number(limit || 50));
      const total = (db.one('SELECT COUNT(DISTINCT uni_slug) AS n FROM programmes WHERE ' + w.join(' AND '), ...a) || {}).n || 0;
      if (!groups.length) return Object.assign([], { total });
      /* 3 Nov (go-live): ONE aggregate row per university, not every row of
         sixty universities. The UK's sixty biggest are 14,000–21,000 full
         rows (60–85 MB of objects) — read, mapped and grouped on every
         change of a filter box, and kept by the memo below (which counted
         sixty groups, not the rows inside them): eight different filters on
         the UK page filled the 300 MB heap and took the live site down
         ("Reached heap limit", 3 Nov). The page prints a name, a city, a
         kind, a fee range and two flags; SQL can say all of that. */
      const by = summariesFor(country, groups.map(g => g.uni_slug));
      return Object.assign(groups.map(g => Object.assign({ slug: g.uni_slug, matching: g.matching }, by[g.uni_slug] || uniSummary([]))), { total });
    },
    /**
     * 3 Nov: the country page's list — the universities rowsForCountryPage
     * picks, as summaries (the shape filterUniversities answers with), not
     * as 12,000 rows to be grouped on every view of /study-in-united-kingdom.
     */
    countryPageUniversities(country, limit) {
      if (db.kind !== 'sqlite') {
        const rows = this.rowsForCountryPage(country, limit);
        const by = {}; rows.forEach(r => { (by[r.uni_slug] = by[r.uni_slug] || []).push(r); });
        return Object.keys(by).map(slug => Object.assign({ slug }, uniSummary(by[slug])));
      }
      const top = db.all(`SELECT uni_slug FROM programmes WHERE active = 1 AND country = ?
        GROUP BY uni_slug ORDER BY MIN(search_only) ASC, MAX(featured) DESC, COUNT(*) DESC, MIN(university) ASC LIMIT ?`, country, Number(limit)).map(r => r.uni_slug);
      if (!top.length) return [];
      const by = summariesFor(country, top);
      return top.map(slug => Object.assign({ slug }, by[slug] || uniSummary([])));
    },
    /**
     * The office's list, a page at a time, with its own search. status:
     * '' everything, '1' on the site, '2' search only, '0' hidden.
     */
    programmesPage({ q, country, level, field, type, band, cgpa, status, page, per, bars, sqlOnly }) {
      const w = ['1 = 1']; const a = [];
      if (country) { w.push('country = ?'); a.push(country); }
      if (level) { w.push("LOWER(COALESCE(NULLIF(level, ''), 'master')) = ?"); a.push(String(level).toLowerCase()); }
      if (field) { w.push('field = ?'); a.push(field); }
      if (band) { w.push('band = ?'); a.push(band); }
      /* Two axes on one control, as on the screen: how the student applies
         (fee_model, with the same fallback the site uses) or whether the place
         is public. */
      const feeModelSql = "CASE WHEN fee_model IN ('free', 'package') THEN fee_model WHEN is_public = 1 THEN 'package' ELSE 'free' END";
      const feeOf = r => (r.fee_model === 'free' || r.fee_model === 'package') ? r.fee_model : (r.is_public ? 'package' : 'free');
      if (type === 'pub') w.push('is_public = 1');
      else if (type === 'pri') w.push('is_public = 0');
      else if (type === 'free' || type === 'package') { w.push(feeModelSql + ' = ?'); a.push(type); }
      /* The bar a programme asks for: its own, else its destination's rule for
         that kind of university (bars: {code: {pub, priv}}). Exactly what the
         public finder does with the same number. */
      const cg = Number(cgpa) || 0;
      const barRules = bars || {};
      const barOf = r => {
        if (r.min_cgpa != null && r.min_cgpa !== '') return Number(r.min_cgpa);
        const f = barRules[r.country] || {};
        const own = r.is_public ? f.pub : f.priv;
        return own == null || own === '' ? null : Number(own);
      };
      if (cg) {
        const cases = Object.keys(barRules).map(code => {
          const f = barRules[code];
          const pub = f.pub == null || f.pub === '' ? 'NULL' : Number(f.pub) || 0;
          const priv = f.priv == null || f.priv === '' ? 'NULL' : Number(f.priv) || 0;
          a.push(code);
          return 'WHEN ? THEN CASE WHEN is_public = 1 THEN ' + pub + ' ELSE ' + priv + ' END';
        });
        const rule = cases.length ? '(CASE country ' + cases.join(' ') + ' ELSE NULL END)' : 'NULL';
        w.push('COALESCE(min_cgpa, ' + rule + ', 0) <= ?'); a.push(cg);
      }
      if (status === '1') w.push('active = 1 AND search_only = 0');
      else if (status === '2') w.push('active = 1 AND search_only = 1');
      else if (status === '0') w.push('active = 0');
      const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
      /* The words go to the full-text index, not to LIKE over a million rows. */
      const match = ftsMatch(q);
      if (match) { w.push('rowid IN (SELECT rowid FROM prog_fts WHERE prog_fts MATCH ?)'); a.push(match); }
      /* per: 'all' — every matching row, unpaged (round 165): the tag filter
         runs on the rows after this query, so it needs the whole set, not
         the first 2,000 of it. */
      const every = per === 'all';
      const perN = every ? 0 : Math.max(1, Math.min(2000, Number(per) || 100));
      const pageN = Math.max(1, Number(page) || 1);
      if (db.kind !== 'sqlite') {
        const rows = db.all('SELECT * FROM programmes WHERE id > ? ORDER BY university asc', '').filter(r =>
          (!country || r.country === country) && (!level || String(r.level || 'master').toLowerCase() === String(level).toLowerCase())
          && (!field || r.field === field) && (!band || r.band === band)
          && (!type || (type === 'pub' ? !!r.is_public : type === 'pri' ? !r.is_public : feeOf(r) === type))
          && (!cg || barOf(r) == null || cg >= barOf(r))
          && (status === '' || status == null || (status === '1' ? (r.active && !r.search_only) : status === '2' ? (r.active && r.search_only) : !r.active))
          && words.every(word => (r.university + ' ' + r.program + ' ' + (r.field || '') + ' ' + (r.city || '') + ' ' + (r.tags || '')).toLowerCase().includes(word)));
        if (every) return { rows, total: rows.length, page: 1, per: rows.length };
        return { rows: rows.slice((pageN - 1) * perN, pageN * perN), total: rows.length, page: pageN, per: perN };
      }
      /* Patch 316: the filter itself, for the reader on its own thread
         (server/heavy.js) — the same WHERE, run there rather than here. */
      if (sqlOnly) return { where: w.join(' AND '), params: a, order: 'uni_slug ASC, program ASC' };
      if (every) {
        const rows = db.all('SELECT * FROM programmes WHERE ' + w.join(' AND ') + ' ORDER BY uni_slug ASC, program ASC', ...a);
        return { rows, total: rows.length, page: 1, per: rows.length };
      }
      const total = (db.one('SELECT COUNT(*) AS n FROM programmes WHERE ' + w.join(' AND '), ...a) || {}).n || 0;
      const rows = db.all('SELECT * FROM programmes WHERE ' + w.join(' AND ') + ' ORDER BY uni_slug ASC, program ASC LIMIT ? OFFSET ?', ...a, perN, (pageN - 1) * perN);
      return { rows, total, page: pageN, per: perN };
    },
    /** The two fee-model migrations, as one statement each rather than a read of every row. */
    feeModelFill() {
      if (db.kind !== 'sqlite') return null;
      const r = db.run("UPDATE programmes SET fee_model = CASE WHEN is_public = 1 THEN 'package' ELSE 'free' END WHERE fee_model NOT IN ('free', 'package')");
      return Number((r && r.changes) || 0);
    },
    feeModelFlip() {
      if (db.kind !== 'sqlite') return null;
      const r = db.run("UPDATE programmes SET fee_model = CASE WHEN is_public = 1 THEN 'package' ELSE 'free' END WHERE fee_model = CASE WHEN is_public = 1 THEN 'free' ELSE 'package' END");
      return Number((r && r.changes) || 0);
    },
    /** The rows with an & in a name — the only ones an entity repair can touch. */
    rowsWithAmpersand() {
      if (db.kind !== 'sqlite') return db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => /&/.test(r.program + r.university + (r.city || '') + (r.field || '')));
      /* 3 Nov (live scale): an ENTITY — "&amp;", "&#39;" — not any ampersand:
         forty of the catalogue's fields are "X & Y", so every row of a
         68,000-row catalogue matched, and the one-off repair on a fresh
         database read them all (a 230 MB heap at boot). */
      return db.all("SELECT * FROM programmes WHERE program LIKE '%&%;%' OR university LIKE '%&%;%' OR COALESCE(city, '') LIKE '%&%;%' OR COALESCE(field, '') LIKE '%&%;%'");
    },
    /** Every row of one country (or all), for the sheet download. */
    /** Patch 179: one country's rows a slice at a time, in rowsAll's order — the CSV download. */
    /* Patch 318: every row number of a country in the download's order,
       read once — rowsAllPage sorted the country again for every slice. */
    rowNumbersAll(country) {
      if (db.kind !== 'sqlite') return null;
      return db.all('SELECT rowid AS n FROM programmes WHERE country = ? ORDER BY university ASC, program ASC, id ASC', String(country)).map(r => r.n);
    },
    rowsAllPage(country, offset, limit) {
      if (db.kind !== 'sqlite') return this.rowsAll(country).slice(offset, offset + limit);
      return db.all('SELECT * FROM programmes WHERE country = ? ORDER BY university ASC, program ASC, id ASC LIMIT ? OFFSET ?',
        String(country), Number(limit), Number(offset));
    },
    rowsAll(country) {
      if (!country) return db.all('SELECT * FROM programmes WHERE id > ? ORDER BY university asc', '');
      if (db.kind !== 'sqlite') return db.all('SELECT * FROM programmes WHERE country = ?', country).sort((a, b) => a.university.localeCompare(b.university));
      return db.all('SELECT * FROM programmes WHERE country = ? ORDER BY university ASC, program ASC', country);
    },
    /** One programme's band, and nothing else. */
    setBand(id, band, who) {
      db.run('UPDATE programmes SET band = ?, updated_at = ?, updated_by = ? WHERE id = ?', band, now(), who || 'system', id);
      catVersion++;
    },
    /** Put every programme in the band its fee now falls in — one column, in one transaction. */
    rebandAll(bandFor, who) {
      const rows = db.all('SELECT * FROM programmes WHERE id > ?', '');
      let moved = 0;
      if (db.kind === 'sqlite') db.run('BEGIN');
      try {
        rows.forEach(r => {
          const want = bandFor(r.total_inr);
          if (want === r.band) return;
          db.run('UPDATE programmes SET band = ?, updated_at = ?, updated_by = ? WHERE id = ?', want, now(), who || 'system', r.id);
          moved++;
        });
        if (db.kind === 'sqlite') db.run('COMMIT');
      } catch (e) { if (db.kind === 'sqlite') db.run('ROLLBACK'); throw e; }
      if (moved) catVersion++;
      return moved;
    },
    /** Every field in the catalogue with how many programmes carry it — the office filter's options. */
    fieldCounts() {
      if (db.kind !== 'sqlite') {
        const n = {};
        db.all('SELECT * FROM programmes WHERE id > ?', '').forEach(r => { if (r.field) n[r.field] = (n[r.field] || 0) + 1; });
        return Object.keys(n).sort().map(f => ({ field: f, n: n[f] }));
      }
      return db.all("SELECT field, COUNT(*) AS n FROM programmes WHERE field <> '' GROUP BY field ORDER BY field");
    },
    /** Universities for the office's University pages tab: a page of them, by name. */
    universitiesPage({ q, page, per }) {
      const perN = Math.max(1, Math.min(500, Number(per) || 100));
      const pageN = Math.max(1, Number(page) || 1);
      const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
      if (db.kind !== 'sqlite') {
        const by = {};
        db.all('SELECT * FROM programmes WHERE id > ?', '').forEach(r => { if (!r.active) return; const fm = (r.fee_model === 'free' || r.fee_model === 'package') ? r.fee_model : (r.is_public ? 'package' : 'free'); const u = by[r.uni_slug] = by[r.uni_slug] || { slug: r.uni_slug, name: r.university, shortName: r.short_name || '', city: r.city || '', country: r.country, n: 0, listed: 0, isPublic: !!r.is_public, feeModel: fm }; u.n++; if (fm === 'free') u.feeModel = 'free'; if (!r.search_only) u.listed = 1; });
        const list = Object.values(by).filter(u => words.every(wd => (u.name + ' ' + u.shortName + ' ' + u.city).toLowerCase().includes(wd))).sort((x, y) => x.name.localeCompare(y.name));
        return { universities: list.slice((pageN - 1) * perN, pageN * perN), total: list.length, page: pageN, per: perN };
      }
      const w = ['active = 1']; const a = [];
      const match = ftsMatch(q);
      if (match) { w.push('rowid IN (SELECT rowid FROM prog_fts WHERE prog_fts MATCH ?)'); a.push(match); }
      const total = match
        ? (db.one('SELECT COUNT(DISTINCT uni_slug) AS n FROM programmes WHERE ' + w.join(' AND '), ...a) || {}).n || 0
        : store.countUniversities({});
      /* In slug order, which the (uni_slug, active) index hands over
         without sorting two hundred thousand groups by name. */
      const universities = db.all(`SELECT uni_slug AS slug, MIN(university) AS name, MAX(short_name) AS shortName, MAX(city) AS city,
        MIN(country) AS country, COUNT(*) AS n, MAX(CASE WHEN search_only = 0 THEN 1 ELSE 0 END) AS listed, MAX(is_public) AS isPublic,
        MIN(CASE WHEN fee_model IN ('free', 'package') THEN fee_model WHEN is_public = 1 THEN 'package' ELSE 'free' END) AS feeModel
        FROM programmes WHERE ` + w.join(' AND ') + ' GROUP BY uni_slug ORDER BY uni_slug ASC LIMIT ? OFFSET ?', ...a, perN, (pageN - 1) * perN)
        .map(u => Object.assign(u, { isPublic: !!u.isPublic, listed: !!u.listed }));
      /* The main campus rather than MAX(city) — "Straubing" for TUM was the
         alphabetically last campus (patch 145). Same rule as unis.js group(). */
      if (universities.length) {
        const rows = db.all('SELECT uni_slug AS slug, city, COUNT(*) AS n FROM programmes WHERE active = 1 AND city <> \'\' AND uni_slug IN ('
          + universities.map(() => '?').join(',') + ') GROUP BY uni_slug, city', ...universities.map(u => u.slug));
        const by = new Map();
        rows.forEach(r => { const l = by.get(r.slug) || []; l.push(r); by.set(r.slug, l); });
        universities.forEach(u => {
          const l = (by.get(u.slug) || []).sort((x, y) => y.n - x.n);
          const nm = String(u.name || '').toLowerCase();
          const named = l.find(r => nm.includes(String(r.city).toLowerCase().split(/[\s,(/]/)[0]));
          if (named) u.city = named.city; else if (l[0]) u.city = l[0].city;
        });
      }
      return { universities, total, page: pageN, per: perN };
    },

    /** The keys in the content table under a prefix — 'university:' for the pages the office wrote on. */
    contentKeys(prefix) {
      if (db.kind !== 'sqlite') return db.all('SELECT * FROM content WHERE key > ?', '').map(r => r.key).filter(k => k.startsWith(prefix));
      return db.all('SELECT key FROM content WHERE key LIKE ?', String(prefix) + '%').map(r => r.key);
    },
    /** The levels and fields a country's live programmes actually have — the country page's filter options. */
    filterOptions(country) {
      if (db.kind !== 'sqlite') {
        const rows = db.all('SELECT * FROM programmes WHERE id > ?', '').filter(r => r.active && r.country === country);
        return { levels: [...new Set(rows.map(r => String(r.level || 'master').toLowerCase()))].sort(),
          fields: [...new Set(rows.map(r => r.field).filter(Boolean))].sort() };
      }
      return {
        levels: db.all("SELECT DISTINCT LOWER(COALESCE(NULLIF(level, ''), 'master')) AS l FROM programmes WHERE active = 1 AND country = ? ORDER BY l", country).map(r => r.l),
        fields: db.all("SELECT DISTINCT field FROM programmes WHERE active = 1 AND country = ? AND field <> '' ORDER BY field", country).map(r => r.field),
      };
    },

    /* ---- the catalogue: what the site offers ---- */
    /* This used to be a build artefact — a JSON file generated from a
       spreadsheet nobody in the office had. It is a table now, so a counsellor
       can add a university from the operations screen and the site shows it
       without anyone running a build. */
    programmes(all) {
      /* The live rows are asked for on every finder request and every
         university page; the hidden ones outnumber them twenty to one. Let
         the database do the filtering, on its index, rather than reading
         seventeen thousand rows to keep seven hundred. */
      return all
        ? db.all('SELECT * FROM programmes WHERE id > ? ORDER BY university asc', '')
        : db.all('SELECT * FROM programmes WHERE active = ? ORDER BY university asc', 1);
    },
    /* Goes up on every write to the table, so a page that groups the whole
       catalogue can keep the grouping until something changes rather than
       redo it per request. Per process: a second server on the same file
       reads the table fresh on start, which is the same answer. */
    catalogueVersion: () => catVersion,
    /** Run fn inside one transaction — a sheet of fifty thousand rows is one write, not fifty thousand. */
    transaction(fn) {
      if (db.kind !== 'sqlite') return fn();
      db.run('BEGIN');
      try { const out = fn(); db.run('COMMIT'); return out; }
      catch (e) { try { db.run('ROLLBACK'); } catch (e2) {} throw e; }
    },
    programme: id => db.one('SELECT * FROM programmes WHERE id = ?', String(id)),
    saveProgramme(p, who) {
      /* Blank is not zero. A programme with no stated CGPA follows its
         country's rule; a programme with 0 would accept anybody. Writing an
         empty box as 0 is how a filter quietly stops filtering. */
      const bar = (p.minCgpa === '' || p.minCgpa == null || !Number.isFinite(Number(p.minCgpa)))
        ? null : Math.max(0, Math.min(10, Number(p.minCgpa)));
      /* Free or charged. Anything unrecognised falls back to the old axis
         rather than to a guess: a German public place is free to apply to,
         everything else is charged — which is what the 171 rows already on
         the shelf mean, and what the migration writes. A sheet that does not
         carry the column at all therefore changes nothing. */
      const fee = /^(free|package)$/i.test(String(p.feeModel || ''))
        ? String(p.feeModel).toLowerCase()
        : (p.isPublic ? 'package' : 'free');
      /* The German grade the programme asks for. Blank is NOT zero here either,
         and getting that wrong is worse than on the CGPA: 0 on this scale is
         better than the best grade that exists, so a blank stored as 0 would
         mean "nobody qualifies" rather than "anybody does". Only 1.0 to 4.0 is
         a grade; anything else is somebody's typo and is stored as unstated. */
      const gg = (p.germanGpa === '' || p.germanGpa == null
                  || !Number.isFinite(Number(p.germanGpa)))
        ? null : Math.max(1, Math.min(4, Number(p.germanGpa)));
      /* The requirements travel as one record. A caller that does not
         mention them keeps what the row already has — an edit of the title
         must not blank the IELTS bar, which is the exact fault a
         column-by-column save invites. */
      const prior = db.one('SELECT reqs, tags, fee_indicative, awarding_body FROM programmes WHERE id = ?', String(p.id));
      /* Round 178: the indicative-fee flag and the awarding body the same
         way — a caller that does not mention them (rebandAll, an older
         form) keeps what the row has. */
      const feeInd = p.feeIndicative === undefined ? ((prior && prior.fee_indicative) ? 1 : 0) : (p.feeIndicative ? 1 : 0);
      const awarding = p.awardingBody === undefined ? String((prior && prior.awarding_body) || '')
        : String(p.awardingBody == null ? '' : p.awardingBody).trim().slice(0, 120);
      const reqsText = p.reqs === undefined
        ? ((prior && prior.reqs) || '')
        : JSON.stringify(REQS.clean(p.reqs).reqs);
      /* The tags, the same way: a caller that says nothing keeps the row's. */
      const tagText = p.tags === undefined ? ((prior && prior.tags) || '') : tagsText(p.tags);
      catVersion++;
      ftsDrop(p.id);
      db.run(`INSERT OR REPLACE INTO programmes
        (id, program, university, short_name, city, country, level, field, band,
         is_public, fit, min_cgpa, total_inr, url, intakes, active, featured,
         feature_sort, fee_model, german_gpa, search_only, uni_slug, reqs, tags, updated_at, updated_by,
         fee_indicative, awarding_body)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        String(p.id), p.program, p.university,
        cleanShortName(p.shortName).slice(0, 40),
        p.city || '', p.country,
        p.level || '', p.field || '', p.band || '', p.isPublic ? 1 : 0,
        Number(p.fit || 0), bar, Number(p.totalInr || 0), p.url || '',
        JSON.stringify(p.intakes || []), p.active === false ? 0 : 1,
        p.featured ? 1 : 0, Number(p.featureSort || 0), fee, gg,
        p.searchOnly ? 1 : 0, UNIS.slugOf(p.university), reqsText, tagText, now(), who || '',
        feeInd, awarding);
      ftsPut(Object.assign({}, p, { tags: tagText }));
      return this.programme(p.id);
    },

    /* One column, for the migrations that correct it. Going through
       saveProgramme would mean rebuilding the whole row from the one being
       corrected, and a field forgotten on the way past is how an edit silently
       drops an intake list. */
    setFeeModel(id, fee) {
      catVersion++;
      db.run('UPDATE programmes SET fee_model = ? WHERE id = ?',
        /^(free|package)$/.test(String(fee)) ? String(fee) : '', String(id));
    },
    /* Patch 165: the tags alone — the tags-only sheet import. Nothing else
       on the row is touched, and the search index is told. */
    setTags(id, tags, who) {
      const row = this.programme(id);
      if (!row) return null;
      catVersion++;
      db.run('UPDATE programmes SET tags = ?, updated_at = ?, updated_by = ? WHERE id = ?',
        tagsText(tags), now(), who || '', String(id));
      ftsDrop(id);
      ftsPut({ id, university: row.university, shortName: row.short_name, city: row.city,
        program: row.program, field: row.field, tags: tagsText(tags) });
      return this.programme(id);
    },
    deleteProgramme: id => { catVersion++; ftsDrop(id); db.run('DELETE FROM programmes WHERE id = ?', String(id)); },
    /* 27 Oct: the one column, for the duplicate-retiring migration. */
    setProgrammeActive(id, active, who) {
      catVersion++;
      db.run('UPDATE programmes SET active = ?, updated_at = ?, updated_by = ? WHERE id = ?',
        active ? 1 : 0, now(), who || '', String(id));
    },
    /* Every student record that points at `fromId` points at `toId` after
       this — shortlists, dismissals and applications — so a row retired as a
       duplicate takes nobody's shortlist with it. A student who already holds
       the kept row keeps the one they have. */
    repointProgramme(fromId, toId) {
      const f = String(fromId), t = String(toId);
      let moved = 0;
      ['shortlist', 'shortlist_dismissed', 'applications'].forEach(tbl => {
        const rows = db.all('SELECT student_id FROM ' + tbl + ' WHERE prog_id = ?', f);
        rows.forEach(r => {
          const has = db.one('SELECT 1 AS x FROM ' + tbl + ' WHERE student_id = ? AND prog_id = ?', r.student_id, t);
          if (has) db.run('DELETE FROM ' + tbl + ' WHERE student_id = ? AND prog_id = ?', r.student_id, f);
          else db.run('UPDATE ' + tbl + ' SET prog_id = ? WHERE student_id = ? AND prog_id = ?', t, r.student_id, f);
          moved++;
        });
      });
      /* Round 178: the history follows the application it belongs to. */
      try { db.run('UPDATE application_events SET prog_id = ? WHERE prog_id = ?', t, f); } catch (e) { /* no history table */ }
      return moved;
    },

    countries(all) {
      const rows = db.all('SELECT * FROM countries WHERE code > ? ORDER BY sort asc', '');
      return all ? rows : rows.filter(r => r.active);
    },
    country: code => db.one('SELECT * FROM countries WHERE code = ?', String(code).toUpperCase()),
    saveCountry(c) {
      /* `facts` is left alone when the caller does not mention it. The
         Destinations form edits the name and the flag; the requirements editor
         edits the facts; neither should wipe the other's work by omission. */
      const had = this.country(c.code);
      const facts = c.facts === undefined
        ? (had ? had.facts || '' : '')
        : JSON.stringify(c.facts || {});
      db.run(`INSERT OR REPLACE INTO countries (code, name, flag, region, active, sort, updated_at, facts)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        String(c.code).toUpperCase(), c.name, c.flag || '', c.region || '',
        c.active === false ? 0 : 1, Number(c.sort || 100), now(), facts);
      return this.country(c.code);
    },
    deleteCountry: code => db.run('DELETE FROM countries WHERE code = ?', String(code).toUpperCase()),

    /* ---- home page content ---- */
    /* A block comes back parsed or it comes back null. A caller that gets a
       string here would have to remember to parse it, and the one place that
       forgets is the one that blanks the home page. */
    content(key) {
      const row = db.one('SELECT * FROM content WHERE key = ?', String(key));
      if (!row) return null;
      try { return JSON.parse(row.value); } catch (e) { return null; }
    },
    contentMeta: key => db.one('SELECT key, who, updated_at FROM content WHERE key = ?', String(key)),
    setContent(key, value, who) {
      db.run(`INSERT OR REPLACE INTO content (key, value, who, updated_at)
              VALUES (?, ?, ?, ?)`,
        String(key), JSON.stringify(value), who || '', now());
      return this.content(key);
    },

    /* Who changed what. Without it, "who put this university on the site?" has
       no answer, and on a catalogue several people edit that question gets
       asked. */
    log(who, what, detail) {
      db.run('INSERT INTO audit (who, what, detail, created_at) VALUES (?, ?, ?, ?)',
        who, what, detail || '', now());
    },
    /* Patch 179: the newest n in the database, not the whole trail read and sliced. */
    auditTrail: n => (db.kind === 'sqlite'
      ? db.all('SELECT * FROM audit ORDER BY id DESC LIMIT ?', Number(n || 40))
      : db.all('SELECT * FROM audit WHERE id > ? ORDER BY id desc', 0).slice(0, n || 40)),

    /* ---- staff: roles, caseload, assignment ---- */
    /* Who a counsellor may see is decided here and nowhere else. The rule is the
       assignment: a counsellor sees the students assigned to them, an admin sees
       everyone. A screen that filters the list client-side is not a permission. */
    /**
     * A counsellor's caseload, or every student for an admin.
     *
     * Closed files are out of a counsellor's list by default — a caseload that
     * includes everybody they have ever helped stops being a to-do list — but
     * an admin sees them, because the admin is the one who has to find them
     * again. `all` overrides it either way.
     */
    staffStudents(staff, all) {
      let rows = staff.role === 'admin'
        ? db.all("SELECT * FROM students WHERE role = ? ORDER BY id desc", 'student')
        : db.all('SELECT * FROM students WHERE counsellor_id = ? ORDER BY id desc', Number(staff.id));
      /* Patch 201: a country admin's list is their own students plus every
         student going to one of their countries. */
      if (staff.role === 'counsellor' && Number(staff.manager)) {
        const have = new Set(rows.map(r => Number(r.id)));
        db.all("SELECT * FROM students WHERE role = ? ORDER BY id desc", 'student')
          .forEach(r => { if (!have.has(Number(r.id)) && this.inScope(staff, r)) rows.push(r); });
        rows.sort((a, b) => Number(b.id) - Number(a.id));
      }
      if (all || staff.role === 'admin') return rows;
      return rows.filter(r => (r.status || 'active') === 'active');
    },

    /**
     * Edit a person's name, email or phone.
     *
     * The email is the sign-in, so a typo in it locks somebody out of their own
     * account and there is no way in from their side. It has to be fixable, and
     * it has to refuse a duplicate — two accounts on one address means the
     * second person to sign in gets the first one's file.
     */
    updatePerson(id, p) {
      const email = String(p.email || '').trim().toLowerCase();
      if (email) {
        const clash = db.one('SELECT id FROM students WHERE email = ? AND id != ?',
          email, Number(id));
        if (clash) return { error: 'Another account already uses that email address' };
      }
      const was = this.studentById(id);
      if (!was) return { error: 'No such person' };
      /* Patch 351: no email given keeps what is stored (a no-email student's
         stand-in is never read back, so it is never written back as ''). */
      if (email) db.run('UPDATE students SET email = ? WHERE id = ?', email, Number(id));
      db.run('UPDATE students SET name = ?, phone = ? WHERE id = ?',
        String(p.name || was.name).slice(0, 120),
        String(p.phone == null ? was.phone : p.phone).slice(0, 30),
        Number(id));
      return { person: this.studentById(id) };
    },

    /**
     * Delete a person, and everything of theirs.
     *
     * A row left behind in one of these tables is not tidy-but-harmless: an
     * orphaned document row points at a file on disk that nobody can reach and
     * nobody will ever delete, and an orphaned message turns up in a count.
     *
     * Orders are the exception and are NOT deleted — they are the financial
     * record, they carry what somebody accepted and what they paid, and they
     * survive the account. The caller refuses to delete anybody who has one;
     * this is the second line of that same rule, so a future caller cannot
     * quietly remove a paid order by removing a person.
     */
    deletePerson(id) {
      const n = Number(id);
      const orders = db.all('SELECT id FROM orders WHERE student_id = ?', n);
      if (orders.length) return { error: 'That person has orders on file' };

      [
        'sessions', 'profiles', 'shortlist', 'applications', 'documents',
        'messages', 'saved_scholarships', 'drafts', 'tasks', 'application_events',
      ].forEach(table => {
        try { db.run('DELETE FROM ' + table + ' WHERE student_id = ?', n); }
        catch (e) { /* a table this database has never had */ }
      });
      /* from_id / to_id, which is what the columns are actually called. This
         said `staff_id` — a column staff_notes has never had — so the
         statement threw on every delete and the catch below swallowed it,
         and no staff note has ever been removed for anybody. The visible
         symptom was a deleted student's questions still sitting on the
         office's board, addressed to "Unknown", answerable, forever. */
      /* The same mistake as the one below, in the same shape: push_subs is
         keyed by staff_id — for a student too — so deleting by student_id
         threw and the catch ate it, and a phone went on receiving
         notifications for an account that no longer exists. closeAccount got
         this right; the administrator's delete never did. */
      try { db.run('DELETE FROM push_subs WHERE staff_id = ?', n); } catch (e) {}
      try { db.run('DELETE FROM staff_notes WHERE student_id = ?', n); } catch (e) {}
      try { db.run('DELETE FROM staff_notes WHERE from_id = ? OR to_id = ?', n, n); }
      catch (e) {}
      /* Their students become unassigned rather than disappearing with them. */
      try { db.run('UPDATE students SET counsellor_id = NULL WHERE counsellor_id = ?', n); }
      catch (e) {}
      /* A lead they owned goes back in the pool, and a lead that became them
         loses the link rather than pointing at nothing. */
      try { db.run('UPDATE enquiries SET owner_id = NULL WHERE owner_id = ?', n); } catch (e) {}
      /* Work they owed goes back to whoever takes the file on, not out of the
         record: a task that vanishes with the person is a task nobody does. */
      try { db.run('UPDATE tasks SET owner_id = NULL WHERE owner_id = ?', n); } catch (e) {}
      try { db.run('UPDATE enquiries SET student_id = NULL WHERE student_id = ?', n); } catch (e) {}

      db.run('DELETE FROM students WHERE id = ?', n);
      return { ok: true };
    },

    countOrdersFor: id => db.all(
      'SELECT COUNT(*) AS n FROM orders WHERE student_id = ?', Number(id))[0].n,
    countStudentsOf: id => db.all(
      'SELECT COUNT(*) AS n FROM students WHERE counsellor_id = ?', Number(id))[0].n,
    /* countAdmins is declared once, further up, where it counts by a bound
       parameter. A second copy stood here and, being later in the same
       object, was the one every caller got — and it wrote 'admin' into the
       SQL as a literal, which the fallback driver's WHERE parser does not
       see at all, so it counted every person in the building as an
       administrator. Two definitions of one thing is how that happens. */

    /* The enquiry and the follow-ups written against it. Leaving the notes
       behind would mean somebody's account of a phone call sitting in a table
       attached to a lead that no longer exists — invisible, and counted. */
    deleteLead(id) {
      const n = Number(id);
      try { db.run('DELETE FROM lead_notes WHERE lead_id = ?', n); } catch (e) {}
      db.run('DELETE FROM enquiries WHERE id = ?', n);
      return { ok: true };
    },

    /*
     * Round 176 (go-live): what the testing rounds left behind, listed so
     * the office can see it before it goes, and removed on a typed
     * confirmation. Only rows carrying a QA marker (isQaRecord / a test
     * staff account), and never one tied to a live payment: an order with a
     * gateway payment id is real money and stays, and so does the person it
     * belongs to.
     */
    qaCandidates() {
      const livePaid = new Set();
      const liveMails = new Set();
      let orders = [];
      try { orders = db.all('SELECT * FROM orders WHERE id > ?', 0); } catch (e) { orders = []; }
      orders.forEach(o => {
        if (String(o.gateway_payment_id || '').trim()) {
          if (o.student_id) livePaid.add(Number(o.student_id));
          if (o.email) liveMails.add(String(o.email).toLowerCase());
        }
      });
      const people = db.all('SELECT * FROM students WHERE id > ?', 0);
      const students = people.filter(p => String(p.role || 'student') === 'student'
        && isQaRecord(p) && !livePaid.has(Number(p.id)) && !liveMails.has(String(p.email || '').toLowerCase()));
      const staff = people.filter(p => ['counsellor', 'admin', 'editor', 'partner'].includes(String(p.role || ''))
        && (isTestAccount(p) || isQaRecord(p)));
      const sids = new Set(students.map(p => Number(p.id)));
      const qaOrders = orders.filter(o => !String(o.gateway_payment_id || '').trim()
        && (sids.has(Number(o.student_id)) || isQaRecord(o)));
      let enquiries = [];
      try { enquiries = db.all('SELECT * FROM enquiries WHERE id > ?', 0).filter(e => isQaRecord(e) || sids.has(Number(e.student_id))); } catch (e) {}
      let chats = [];
      try { chats = db.all('SELECT * FROM chats WHERE id > ?', 0).filter(c => isQaRecord(c) || sids.has(Number(c.student_id))); } catch (e) {}
      let documents = [];
      try { documents = db.all('SELECT * FROM documents WHERE id > ?', 0).filter(d => sids.has(Number(d.student_id))); } catch (e) {}
      let messages = 0;
      try { messages = db.all('SELECT student_id FROM messages WHERE id > ?', 0).filter(m => sids.has(Number(m.student_id))).length; } catch (e) {}
      const brief = p => ({ id: p.id, name: p.name || '', email: p.email || '', role: p.role || '' });
      return {
        students: students.map(brief),
        staff: staff.map(brief),
        orders: qaOrders.map(o => ({ id: o.id, reference: o.reference, name: o.name || '', email: o.email || '', package: o.package, status: o.status })),
        enquiries: enquiries.map(e => ({ id: e.id, name: e.name || '', email: e.email || '' })),
        chats: chats.map(c => ({ id: c.id, name: c.name || '', email: c.email || '' })),
        documents: documents.map(d => ({ id: d.id, student_id: d.student_id, stored_name: d.stored_name })),
        messages,
        keptForPayment: people.filter(p => isQaRecord(p) && (livePaid.has(Number(p.id)) || liveMails.has(String(p.email || '').toLowerCase()))).map(brief),
      };
    },

    /** Patch 262: one unpaid order off the book — a test buy that was never
     *  completed, an abandoned card session. Refuses anything money has
     *  touched: a gateway payment id, a payment row, or a paid/part status. */
    deleteUnpaidOrder(reference) {
      const o = db.one('SELECT * FROM orders WHERE reference = ?', String(reference || ''));
      if (!o) return { error: 'No such order.' };
      const paid = db.one('SELECT COUNT(*) AS n FROM payments WHERE order_ref = ?', String(o.reference));
      if (String(o.gateway_payment_id || '').trim() || (paid && Number(paid.n) > 0)
          || /^(paid|part|refunded)$/.test(String(o.status || ''))) {
        return { error: 'Money has been recorded on ' + o.reference + '. A paid order stays on the book; refund it instead.' };
      }
      try { db.run('DELETE FROM gateway_orders WHERE reference = ?', String(o.reference)); } catch (e) {}
      db.run('DELETE FROM orders WHERE id = ?', Number(o.id));
      return { ok: true, reference: o.reference, studentId: o.student_id || 0 };
    },
    /*
     * Patch 266 (owner, 4 Nov, half an hour after going live: "remove all the
     * test data — only the two orders I bought today should remain"). The
     * QA purge only knows rows carrying a test marker; three months of
     * trying things out left plain-looking accounts, threads and enquiries
     * behind. This lists, and removes, EVERYTHING a student or a visitor
     * made before a moment the office chooses — the go-live moment — and
     * keeps: staff, anybody who has paid through a gateway (and their
     * orders), and anything created after the cutoff, which is the first
     * real students. Never run without the preview; the route asks for a
     * typed confirmation.
     */
    freshStartCandidates(before) {
      const cut = String(before || '');
      const olderThan = t => String(t || '') < cut;
      let orders = [];
      try { orders = db.all('SELECT * FROM orders WHERE id > ?', 0); } catch (e) { orders = []; }
      const paidSid = new Set(), paidMail = new Set();
      /* Patch 268 (owner, 4 Nov): real money is a GATEWAY payment — Razorpay
         or Stripe. An order marked paid by hand during the testing months
         ("other", nothing recorded) is a rehearsal and goes with the rest;
         only after the cutoff does an office-recorded payment count. */
      const realMoney = o => !!String(o.gateway_payment_id || '').trim()
        || (!olderThan(o.created_at) && /^(paid|part|refunded)$/.test(String(o.status || '')));
      orders.forEach(o => {
        if (realMoney(o)) {
          if (o.student_id) paidSid.add(Number(o.student_id));
          if (o.email) paidMail.add(String(o.email).toLowerCase());
        }
      });
      const people = db.all('SELECT * FROM students WHERE id > ?', 0);
      const isStu = p => String(p.role || 'student') === 'student';
      const students = people.filter(p => isStu(p) && olderThan(p.created_at)
        && !paidSid.has(Number(p.id)) && !paidMail.has(String(p.email || '').toLowerCase()));
      const kept = people.filter(p => isStu(p) && !students.includes(p));
      const sids = new Set(students.map(p => Number(p.id)));
      const unpaid = orders.filter(o => !realMoney(o)
        && (olderThan(o.created_at) || sids.has(Number(o.student_id))));
      const rowsOf = (table, extra) => { try { return db.all('SELECT * FROM ' + table + ' WHERE id > ?', 0).filter(extra); } catch (e) { return []; } };
      const enquiries = rowsOf('enquiries', e => olderThan(e.created_at) || sids.has(Number(e.student_id)));
      const chats = rowsOf('chats', c => olderThan(c.created_at) || sids.has(Number(c.student_id)));
      const bookings = rowsOf('bookings', b => olderThan(b.created_at) || sids.has(Number(b.student_id)));
      const brief = p => ({ id: p.id, name: p.name || '', email: p.email || '', createdAt: p.created_at || '' });
      return {
        before: cut,
        students: students.map(brief),
        kept: kept.map(p => Object.assign(brief(p), { why: paidSid.has(Number(p.id)) || paidMail.has(String(p.email || '').toLowerCase()) ? 'has paid' : 'after the cutoff' })),
        orders: unpaid.map(o => ({ id: o.id, reference: o.reference, email: o.email || '', package: o.package, status: o.status })),
        enquiries: enquiries.map(e => ({ id: e.id, name: e.name || '', email: e.email || '' })),
        chats: chats.map(c => ({ id: c.id, name: c.name || '', email: c.email || '' })),
        bookings: bookings.map(b => ({ id: b.id })),
      };
    },
    freshStart(before) {
      const c = this.freshStartCandidates(before);
      const n = { students: 0, orders: 0, enquiries: 0, chats: 0, bookings: 0 };
      c.students.forEach(p => { try { this.closeAccount(p.id); n.students++; } catch (e) {} });
      c.orders.forEach(o => {
        try { db.run('DELETE FROM payments WHERE order_ref = ?', String(o.reference)); } catch (e) {}
        try { db.run('DELETE FROM gateway_orders WHERE reference = ?', String(o.reference)); } catch (e) {}
        try { db.run('DELETE FROM orders WHERE id = ?', Number(o.id)); n.orders++; } catch (e) {}
      });
      c.enquiries.forEach(e => { try { this.deleteLead(e.id); n.enquiries++; } catch (err) {} });
      c.chats.forEach(ch => {
        try { db.run('DELETE FROM chat_messages WHERE chat_id = ?', Number(ch.id)); } catch (e) {}
        try { db.run('DELETE FROM chats WHERE id = ?', Number(ch.id)); n.chats++; } catch (e) {}
      });
      c.bookings.forEach(b => { try { db.run('DELETE FROM bookings WHERE id = ?', Number(b.id)); n.bookings++; } catch (e) {} });
      return Object.assign(n, { uploadDirs: c.students.map(p => String(p.id)) });
    },

    /** Removes exactly what qaCandidates() listed. Returns the counts. */
    qaPurge() {
      const c = this.qaCandidates();
      const n = { students: 0, staff: 0, orders: 0, enquiries: 0, chats: 0, documents: c.documents.length, messages: c.messages };
      c.students.forEach(p => { try { this.closeAccount(p.id); n.students++; } catch (e) {} });
      c.staff.forEach(p => { try { this.deletePerson(p.id); n.staff++; } catch (e) {} });
      c.orders.forEach(o => {
        try { db.run('DELETE FROM payments WHERE order_ref = ?', String(o.reference)); } catch (e) {}
        try { db.run('DELETE FROM orders WHERE id = ?', Number(o.id)); n.orders++; } catch (e) {}
      });
      c.enquiries.forEach(e => { try { this.deleteLead(e.id); n.enquiries++; } catch (err) {} });
      c.chats.forEach(ch => {
        try { db.run('DELETE FROM chat_messages WHERE chat_id = ?', Number(ch.id)); } catch (e) {}
        try { db.run('DELETE FROM chats WHERE id = ?', Number(ch.id)); n.chats++; } catch (e) {}
      });
      return Object.assign(n, { uploadDirs: c.students.map(p => String(p.id)) });
    },

    /* Patch 338: `by` is who closed it (shown on the Closed view); `at` lets
       Undo put back the exact moment a file had been closed. */
    setStudentStatus(studentId, status, note, by, at) {
      const s = ['active', 'completed', 'left'].includes(status) ? status : 'active';
      const when = s === 'active' ? '' : (at && !Number.isNaN(Date.parse(at)) && Date.parse(at) <= Date.now() + 60000 ? String(at) : now());
      db.run('UPDATE students SET status = ?, closed_at = ?, close_note = ? WHERE id = ?',
        s, when, String(note || '').slice(0, 400), Number(studentId));
      try { db.run('UPDATE students SET closed_by = ? WHERE id = ?', s === 'active' ? '' : String(by || '').slice(0, 120), Number(studentId)); }
      catch (e) { /* a database from before patch 338 */ }
      return s;
    },
    canSee(staff, studentId) {
      if (staff.role === 'admin') return true;
      const st = this.studentById(studentId);
      if (!st) return false;
      if (Number(st.counsellor_id) === Number(staff.id)) return true;
      /* Patch 201: a country admin also sees every student going to one of
         their countries. Nobody else sees a student they do not hold. */
      return this.inScope(staff, st);
    },
    /** The study destinations a person works on: [] means everywhere. */
    scopeOf(person) {
      return String((person && person.scope) || '').split(',').map(x => x.trim().toUpperCase())
        .filter(x => /^[A-Z]{2}$/.test(x));
    },
    /** Where a student wants to study, as two-letter codes. */
    destinationsOf(st) {
      let p = {};
      try { p = this.getProfile(Number(st.id)) || {}; } catch (e) { p = {}; }
      return String(p.g_country || p.destination || '').split(',').map(x => destCode(x.trim())).filter(Boolean);
    },
    /** A country admin, and the student is going to one of their countries. */
    inScope(staff, st) {
      if (!staff || !Number(staff.manager) || staff.role !== 'counsellor') return false;
      const mine = this.scopeOf(staff);
      if (!mine.length) return false;
      return this.destinationsOf(st).some(c => mine.includes(c));
    },
    setStaffShape(id, { super: sup, manager, kind, scope }) {
      if (sup !== undefined) db.run('UPDATE students SET super = ? WHERE id = ?', sup ? 1 : 0, Number(id));
      if (manager !== undefined) db.run('UPDATE students SET manager = ? WHERE id = ?', manager ? 1 : 0, Number(id));
      if (kind !== undefined) db.run('UPDATE students SET staff_kind = ? WHERE id = ?', String(kind || ''), Number(id));
      if (scope !== undefined) db.run('UPDATE students SET scope = ? WHERE id = ?', String(scope || ''), Number(id));
    },
    countSupers() {
      return db.all('SELECT * FROM students WHERE super = ?', 1).filter(r => r.role === 'admin'
        && (r.status || 'active') === 'active').length;
    },
    assignCounsellor: (studentId, counsellorId) =>
      db.run('UPDATE students SET counsellor_id = ? WHERE id = ?',
        counsellorId === null ? null : Number(counsellorId), Number(studentId)),

    /*
     * Whoever has the fewest students right now.
     *
     * A student who has just paid for a service built around a named person
     * was being left with nobody, on their screen and on ours, until somebody
     * in the office noticed the Unassigned counter. They would sign in, find
     * no counsellor, and message a blank.
     *
     * Fewest OPEN files, not fewest ever: a counsellor who has seen a hundred
     * students through to enrolment is not busy today because of it, and
     * counting closed files would push everything at whoever joined last.
     *
     * Counsellors only, never an administrator. An admin can already see every
     * student, so putting one on a caseload does not give them anything and
     * does quietly make them somebody's first point of contact.
     */
    lightestCounsellor(student) {
      /* Bound parameters, not literals written into the SQL. The fallback
         driver's WHERE reader only sees `column = ?`, so a literal is a
         condition it silently drops — and "every counsellor" quietly became
         "everybody", including students. */
      /* Patch 172 (15 Oct, item 10): the SAME list the assignment dropdowns
         offer — active counsellors, never a closed or a test account. This
         read role = 'counsellor' with status active and nothing else, so the
         testers' "qwe" account (active, a test name) took the next paying
         student on its turn of the round robin. None left: unassigned. */
      let staff = this.activeCaseworkers().slice()
        .sort((a, b) => Number(a.id) - Number(b.id));
      if (!staff.length) return null;
      /* Patch 201: country first. A student going to Germany goes to the
         lightest counsellor who works on Germany; if nobody does, to the
         lightest counsellor who works everywhere; only then to anybody. */
      if (student) {
        const dest = this.destinationsOf(student);
        const forDest = staff.filter(c => { const sc = this.scopeOf(c); return sc.length && dest.some(d => sc.includes(d)); });
        const global = staff.filter(c => !this.scopeOf(c).length);
        staff = forDest.length ? forDest : global.length ? global : staff;
      }
      const load = c => db.all(
        'SELECT * FROM students WHERE counsellor_id = ? AND role = ?', Number(c.id), 'student')
        .filter(r => r.status == null || r.status === 'active').length;
      let best = null, least = Infinity;
      staff.forEach(c => {
        const n = load(c);
        /* Ties go to the earlier id, so the same input gives the same answer
           twice — a round robin that depends on iteration order is a round
           robin nobody can reason about when it goes wrong. */
        if (n < least) { least = n; best = c; }
      });
      return best;
    },
    /* ------------------------------------------------------ push subscriptions */

    savePushSubscription(staffId, sub, agent) {
      db.run(`INSERT OR REPLACE INTO push_subs
        (endpoint, staff_id, p256dh, auth, agent, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        String(sub.endpoint), Number(staffId),
        String((sub.keys || {}).p256dh || ''), String((sub.keys || {}).auth || ''),
        String(agent || '').slice(0, 200), now());
    },
    /**
     * Who a device already belongs to, or null.
     *
     * The endpoint is the primary key, and savePushSubscription is an INSERT OR
     * REPLACE — so registering an endpoint somebody else has registered moves
     * it, silently, and their notifications start arriving on the new owner's
     * phone. That did not matter while only staff could reach the endpoint at
     * all. It matters the moment students can, so the route asks this first.
     */
    pushSubscriptionOwner(endpoint) {
      const rows = db.all('SELECT staff_id FROM push_subs WHERE endpoint = ?',
        String(endpoint));
      return rows.length ? Number(rows[0].staff_id) : null;
    },
    /* Patch 212: every student who has turned notifications on. */
    pushAudience: () => [...new Set(db.all('SELECT * FROM push_subs WHERE staff_id > ?', 0).map(r => Number(r.staff_id)))]
      .filter(id => { const st = db.one('SELECT * FROM students WHERE id = ?', id); return st && st.role === 'student'; }),
    pushSubscriptions: staffId => db.all(
      'SELECT * FROM push_subs WHERE staff_id = ?', Number(staffId))
      .map(r => ({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth },
        agent: r.agent, at: r.created_at })),
    deletePushSubscription: endpoint =>
      db.run('DELETE FROM push_subs WHERE endpoint = ?', String(endpoint)),
    countPushSubscriptions: staffId => db.all(
      'SELECT COUNT(*) AS n FROM push_subs WHERE staff_id = ?', Number(staffId))[0].n,

    counsellors: () => db.all("SELECT * FROM students WHERE role = ?", 'counsellor'),

    /* Everybody who can carry a student: counsellors, and administrators.
     *
     * In a five-person office the administrator IS a counsellor for some of
     * the students — usually the difficult ones — and there was no way to put
     * their name on a file. The assignment dropdown listed role='counsellor'
     * and nothing else, so those students sat unassigned, out of every
     * caseload count and every digest, looking like nobody's problem.
     *
     * Kept separate from counsellors() rather than widening it, because the
     * daily digest already reads counsellors().concat(staffByRole('admin'))
     * and widening the first would have emailed every admin twice. */
    caseworkers: () => db.all(
      "SELECT * FROM students WHERE role IN ('counsellor', 'admin') ORDER BY role, name"),
    /* 8 Oct (F5): the ones a student can be GIVEN to today. A counsellor whose
       file was closed (status completed/left) still resolves by id — their
       name stays on old rows — but is not offered in the dropdown. */
    /* 12 Oct (ADM-08, CNS-03): counsellors only — the administrator is not
       somebody a student or a lead is handed to — and not the test accounts
       ("qwe", "Test 13", "Testq") the testers made, which are still active.
       A file or lead already on an administrator or a test account keeps that
       owner: every assignment screen adds the current owner to its list. */
    activeCaseworkers() {
      return this.caseworkers().filter(c => c.role === 'counsellor'
        && (c.status || 'active') === 'active' && !isTestAccount(c));
    },
    /* Patch 172 (15 Oct, item 10): who is REALLY looking after a student, or
       null. A file held by a closed account, a test account, an account that
       is not staff any more or one that is gone reads as unassigned — counted
       in the Unassigned tile and the unassigned alert — rather than looking
       looked-after. Nothing is reassigned: the office picks them up. An
       administrator the office put on a file is a real owner. */
    liveCounsellorOf(st) {
      if (!st || !st.counsellor_id) return null;
      const c = this.studentById(st.counsellor_id);
      if (!c || !['counsellor', 'admin'].includes(c.role)) return null;
      if ((c.status || 'active') !== 'active' || isTestAccount(c)) return null;
      return c;
    },
    staffByRole: r => db.all('SELECT * FROM students WHERE role = ?', r),
    allStudents: () => db.all("SELECT * FROM students WHERE role = ? ORDER BY id desc", 'student'),

    /* ---- partners ---- */
    /*
     * A B2B agency and the students it introduced.
     *
     * The agency is a row in this same table with role='partner', so it gets
     * sign-in, sessions and password reset for free. What makes it a partner
     * rather than a member of staff is the role alone — every partner-facing
     * endpoint asks for that role and every staff endpoint refuses it.
     */
    partners: () => db.all("SELECT * FROM students WHERE role = ? ORDER BY name", 'partner'),

    /* THE scoping query. Everything a partner is allowed to see goes through
       this one function, so there is a single place to be wrong rather than
       one per screen — and a partner with no id gets nothing rather than
       everything, which is the failure mode that matters. */
    partnerStudents: partnerId => (Number(partnerId) > 0
      ? db.all("SELECT * FROM students WHERE role = 'student' AND partner_id = ? "
        + 'ORDER BY id desc', Number(partnerId))
      : []),

    partnerStudentCount: partnerId => (Number(partnerId) > 0
      ? db.all("SELECT * FROM students WHERE role = 'student' AND partner_id = ?",
        Number(partnerId)).length
      : 0),

    /* Patch 289: who at the agency holds a student (null = the agency's admin). */
    setPartnerOwner(studentId, ownerId) {
      db.run('UPDATE students SET partner_owner_id = ? WHERE id = ?',
        ownerId ? Number(ownerId) : null, Number(studentId));
    },
    /* A counsellor login is going away: what they held goes back to the admin. */
    releasePartnerOwner(ownerId) {
      const n = db.all("SELECT id FROM students WHERE role = 'student' AND partner_owner_id = ?", Number(ownerId)).length;
      db.run('UPDATE students SET partner_owner_id = NULL WHERE partner_owner_id = ?', Number(ownerId));
      return n;
    },
    setPartner(studentId, partnerId) {
      db.run('UPDATE students SET partner_id = ? WHERE id = ?',
        partnerId ? Number(partnerId) : null, Number(studentId));
    },

    setPartnerClosed(studentId, closed) {
      db.run('UPDATE students SET partner_closed = ? WHERE id = ?',
        Number(closed) ? 1 : 0, Number(studentId));
      /* Patch 363: the agency's closing has a date too (Conversations wakes
         a closed file only for messages after it). Only for a file the
         office itself has not closed, whose own date it keeps. */
      const st = db.one('SELECT * FROM students WHERE id = ?', Number(studentId));
      if (st && String(st.status || 'active') === 'active') {
        if (Number(closed) && !st.closed_at) db.run('UPDATE students SET closed_at = ? WHERE id = ?', new Date().toISOString(), Number(studentId));
        if (!Number(closed)) db.run("UPDATE students SET closed_at = '' WHERE id = ?", Number(studentId));
      }
    },

    /* Only ever reached after the route has checked there is no counsellor and
       no order, so this deletes the rows that hang off a record nobody has
       worked on yet. */
    removeStudent(id) {
      return this.closeAccount(id);
    },

    /**
     * A person deleting their own account.
     *
     * Everything personal goes: their profile, the documents they uploaded,
     * their shortlist, their applications, every message, their drafts, the
     * notes staff wrote about them, their chat threads, their sessions and any
     * password-reset link still outstanding.
     *
     * PAID ORDERS DO NOT GO, and this is deliberate. A tax invoice has to be
     * retained — that is a statutory obligation, not a preference — and
     * scrubbing the name off one does not protect anybody, it just breaks the
     * accounting and makes a refund impossible to trace. So the order row
     * survives with the invoice details it was issued with, and is detached
     * from the account that no longer exists. The screen says this in as many
     * words BEFORE anybody presses the button; a deletion that quietly keeps
     * something is worse than one that explains what it keeps.
     *
     * Returns what happened, so the route can say it back to them.
     */
    closeAccount(id) {
      const sid = Number(id);

      let orders = 0;
      try {
        orders = db.all('SELECT id FROM orders WHERE student_id = ?', sid).length;
        /* NULL through a parameter rather than written into the SQL, because
           the file-backed driver parses these statements by hand and only
           understands placeholders. */
        db.run('UPDATE orders SET student_id = ? WHERE student_id = ?', null, sid);
      } catch (e) { /* no orders table on an old database */ }

      /* A chat thread's messages hang off the thread, not off the student, so
         they have to go first or they outlive the person who wrote them. */
      try {
        db.all('SELECT id FROM chats WHERE student_id = ?', sid).forEach(c => {
          try { db.run('DELETE FROM chat_messages WHERE chat_id = ?', c.id); }
          catch (e) {}
        });
      } catch (e) {}

      ['documents', 'profiles', 'shortlist', 'applications', 'messages',
       'saved_scholarships', 'drafts', 'sessions', 'password_resets',
       'staff_notes', 'chats', 'tasks', 'application_events', 'student_comments', 'stage_changes', 'letter_items']
        .forEach(t => {
          try { db.run('DELETE FROM ' + t + ' WHERE student_id = ?', sid); }
          catch (e) { /* table without that column, or nothing to remove */ }
        });
      /* Push subscriptions are keyed on the person, whatever the column is
         called — a device that keeps receiving notifications for a deleted
         account is the worst kind of leftover. */
      try { db.run('DELETE FROM push_subs WHERE staff_id = ?', sid); } catch (e) {}
      /* Patch 338: the rest of what hangs off a person. Their dismissed
         programmes and saved searches go; the visa record and the document
         exceptions (kept as content, one per student) go. Payments and
         invoices are KEPT, like orders, and detached the same way — and a
         lead they came from loses its link to an account that no longer
         exists. Detaching matters: a deleted student's id can be handed to the
         next person who signs up, and nothing of this one's may follow them. */
      ['shortlist_dismissed', 'searches'].forEach(t => {
        try { db.run('DELETE FROM ' + t + ' WHERE student_id = ?', sid); } catch (e) {}
      });
      ['visa:', 'docexception:'].forEach(k => {
        try { db.run('DELETE FROM content WHERE key = ?', k + sid); } catch (e) {}
      });
      /* Patch 339: their WhatsApp and Instagram conversations hang off the lead
         they came in as, not off the account — so the person's own words and
         the photos and documents they sent there would outlive them. The
         conversations go; the files they named are handed back to the route,
         which removes them from the disk. The lead itself stays, detached. */
      const chatIds = [], chatFiles = [];
      try {
        db.all('SELECT id FROM enquiries WHERE student_id = ?', sid).forEach(l => {
          /* Patch 352: website chats now keep their lead too — only the
             WhatsApp and Instagram conversations go with the account, as before. */
          db.all("SELECT id FROM chats WHERE lead_id = ? AND (token LIKE 'wa:%' OR token LIKE 'ig:%')", Number(l.id)).forEach(c => {
            chatIds.push(Number(c.id));
            db.all('SELECT body FROM chat_messages WHERE chat_id = ?', Number(c.id)).forEach(m => {
              String(m.body || '').replace(/\[\[file:([a-z0-9]+-[a-f0-9]{12}\.[a-z0-9]{1,6})\|/g, (x, n) => { chatFiles.push(n); return x; });
            });
            try { db.run('DELETE FROM chat_messages WHERE chat_id = ?', Number(c.id)); } catch (e) {}
            try { db.run('DELETE FROM chats WHERE id = ?', Number(c.id)); } catch (e) {}
          });
        });
      } catch (e) { /* no lead, or an old database without chats.lead_id */ }
      ['payments', 'fin_invoices', 'enquiries'].forEach(t => {
        try { db.run('UPDATE ' + t + ' SET student_id = ? WHERE student_id = ?', null, sid); } catch (e) {}
      });

      db.run('DELETE FROM students WHERE id = ?', sid);
      return { orders, chatIds, chatFiles };
    },

    setLogo(id, dataUrl) {
      db.run('UPDATE students SET logo = ? WHERE id = ?',
        String(dataUrl || ''), Number(id));
    },

    /* ---- unread ---- */
    /* Round 178 (BUG-094): people's messages only — never a notice. */
    unreadForStudent: id =>
      db.all('SELECT * FROM messages WHERE student_id = ?', Number(id))
        .filter(m => m.sender !== 'me' && !m.read_by_student && String(m.kind || 'msg') !== 'notice').length,
    unreadForStaff: id =>
      db.all('SELECT * FROM messages WHERE student_id = ?', Number(id))
        .filter(m => m.sender === 'me' && !m.read_by_staff && String(m.kind || 'msg') !== 'notice').length,
    markRead(studentId, who) {
      const col = who === 'staff' ? 'read_by_staff' : 'read_by_student';
      const want = who === 'staff' ? 'me' : 'them';
      db.all('SELECT * FROM messages WHERE student_id = ?', Number(studentId))
        .filter(m => m.sender === want && !m[col])
        .forEach(m => db.run(`UPDATE messages SET ${col} = ? WHERE id = ?`, 1, m.id));
    },
    lastMessage(studentId) {
      const l = db.all('SELECT * FROM messages WHERE student_id = ? ORDER BY id asc', Number(studentId))
        .filter(m => String(m.kind || 'msg') !== 'notice');
      return l[l.length - 1] || null;
    },

    /* ---- password resets ---- */
    /* One-time and short-lived. A reset link that still works tomorrow, or works
       twice, is a spare key to the account sitting in an inbox. */
    /* Patch 215 (QA): the token is kept as a hash (a copy of the database is
       not a drawer of working links), and using one link spends every link
       the account had — an older email can no longer change the password
       again after a reset. */
    createReset(token, studentId, minutes) {
      const h = require('crypto').createHash('sha256').update(String(token)).digest('hex');
      db.run('INSERT INTO password_resets (token, student_id, expires_at, used, created_at) VALUES (?, ?, ?, 0, ?)',
        h, Number(studentId), new Date(Date.now() + minutes * 60000).toISOString(), now());
    },
    useReset(token) {
      const h = require('crypto').createHash('sha256').update(String(token)).digest('hex');
      const r = db.one('SELECT * FROM password_resets WHERE token = ?', h);
      if (!r || r.used || new Date(r.expires_at) < new Date()) return null;
      db.run('UPDATE password_resets SET used = ? WHERE student_id = ?', 1, Number(r.student_id));
      return this.studentById(r.student_id);
    },
    /* Set when we generate a password for somebody; cleared the moment they
       choose their own. */
    setMustChange: (id, on) =>
      db.run('UPDATE students SET must_change = ? WHERE id = ?', on ? 1 : 0, Number(id)),

    setPassword(studentId, hash, salt) {
      db.run('UPDATE students SET pass_hash = ?, pass_salt = ? WHERE id = ?',
        hash, salt, Number(studentId));
      /* Every existing session is dropped. If the reset was because somebody
         else had the password, leaving their session alive defeats the point. */
      db.all('SELECT * FROM sessions WHERE student_id = ?', Number(studentId))
        .forEach(x => db.run('DELETE FROM sessions WHERE token = ?', x.token));
    },

    /* ---- enquiries ---- */
    addEnquiry(e) {
      const t = now();
      db.run(`INSERT INTO enquiries (name, phone, email, destination, consent, source_page,
                referrer, note, source, campaign, status, owner_id, lost_reason, next_at,
                student_id, updated_at, created_at, consent_at, consent_wording)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        e.name, e.phone, e.email, destCode(e.destination), e.consent || '',
        e.sourcePage || '', e.referrer || '', e.note || '',
        e.source || 'website', e.campaign || '', e.status || 'new',
        e.ownerId == null ? null : Number(e.ownerId), '', e.nextAt || '',
        e.studentId == null ? null : Number(e.studentId), t, t,
        e.consentAt || '', String(e.consentWording || '').slice(0, 400));
      const made = db.all('SELECT * FROM enquiries WHERE id > ? ORDER BY id desc', 0)[0] || null;
      if (made) stampTouch('enquiry', made.id);
      return made;
    },
    /* THE SAME PERSON, AGAIN (2 Oct).
     *
     * Every form on the site filed a new lead, so a student who pressed Apply
     * on three universities and then filled in the contact form was four rows
     * on the Leads screen — one phone number had eight. The office cannot
     * tell a returning student from eight strangers, and three counsellors
     * can end up calling one person.
     *
     * A public enquiry is matched against the OPEN leads (not converted, not
     * lost) by phone — digits only, last ten, so "+91 98765 43210" and
     * "9876543210" are the same number — or by email, lowercased. A match is
     * filed as a note on that lead (what was said, where it came from, when),
     * the lead's updated time moves, and `returns` counts the visit so the
     * list can badge it "returning". A converted or lost lead is finished
     * business: a new enquiry from that person is a new lead, as before.
     *
     * Only the public forms come through here. A lead a counsellor adds by
     * hand (POST /api/staff/leads) still goes through addEnquiry: they know
     * who they are writing down.
     *
     * Returns the row the enquiry now lives on, with `attached: true` when it
     * was filed on an existing lead. */
    fileEnquiry(e) {
      const digits = String(e.phone || '').replace(/\D/g, '').slice(-10);
      const email = String(e.email || '').trim().toLowerCase();
      let open = null;
      if (digits.length === 10 || email) {
        const w = []; const a = [];
        if (digits.length === 10) { w.push('phone LIKE ?'); a.push('%' + digits); }
        if (email) { w.push('LOWER(email) = ?'); a.push(email); }
        const rows = db.all("SELECT * FROM enquiries WHERE status NOT IN ('converted', 'lost') AND ("
          + w.join(' OR ') + ') ORDER BY id desc', ...a);
        /* LIKE '%digits' can match a longer number ending the same way;
           the last-ten comparison is made again here, exactly. */
        /* Patch 172: an archived lead is out of the book — a new enquiry from
           that person is a new lead, not a note on a hidden one. */
        open = rows.filter(r => !String(r.archived_at || '')).find(r => (digits.length === 10 && String(r.phone || '').replace(/\D/g, '').slice(-10) === digits)
          || (email && String(r.email || '').trim().toLowerCase() === email)) || null;
      }
      if (!open) return Object.assign(this.addEnquiry(e) || {}, { attached: false });
      const t = now();
      const where = [e.source || 'website', e.campaign ? 'campaign ' + e.campaign : '', e.sourcePage ? 'on ' + e.sourcePage : '']
        .filter(Boolean).join(', ');
      /* Patch 266: a sign-up from somebody who already enquired is the same
         person coming back — filed on their lead, and the lead now knows
         the account, so "open their file" works from the Leads screen. */
      const signup = String(e.consent || '') === 'signup';
      if (signup && e.studentId != null && !open.student_id) {
        db.run('UPDATE enquiries SET student_id = ? WHERE id = ?', Number(e.studentId), Number(open.id));
      }
      const body = [(signup ? 'Created an account via ' : 'Enquired again via ') + where + ' at ' + t.slice(0, 16).replace('T', ' ') + ' UTC',
        e.destination ? 'Destination: ' + e.destination : '',
        /* Round 177 (item 17): the one limit, 2,000 — the form's. */
        e.note ? String(e.note).slice(0, 2000) : '']
        .filter(Boolean).join('\n');
      this.addLeadNote(open.id, 'website', 'enquiry', body);
      /* A destination they now name on a lead that had none is worth keeping;
         the one the counsellor already has is not overwritten. */
      db.run(`UPDATE enquiries SET returns = returns + 1, updated_at = ?,
                destination = CASE WHEN COALESCE(destination, '') = '' THEN ? ELSE destination END
              WHERE id = ?`, t, destCode(e.destination), Number(open.id));
      return Object.assign(db.one('SELECT * FROM enquiries WHERE id = ?', Number(open.id)) || open, { attached: true });
    },
    /* Patch 172 (15 Oct, item 7): the BOOK — archived leads left out, so every
       list, count, lookup and alert that reads this skips them without being
       told. `allEnquiriesEver` is for the counts of what arrived (traffic),
       `archivedEnquiries` for the Archived filter. */
    allEnquiries: () => db.all('SELECT * FROM enquiries WHERE id > ? ORDER BY id desc', 0)
      .filter(e => !String(e.archived_at || '')),
    allEnquiriesEver: () => db.all('SELECT * FROM enquiries WHERE id > ? ORDER BY id desc', 0),
    archivedEnquiries: () => db.all('SELECT * FROM enquiries WHERE id > ? ORDER BY id desc', 0)
      .filter(e => !!String(e.archived_at || '')),
    /* Round 175 (item 7): AN ENQUIRY FROM THE OFFICE ITSELF.
     *
     * The top cold-lead alert on the demo was "has been waiting 64 days and
     * nobody has called … 13 more enquiries from the same person" — fourteen
     * test enquiries from one team member's own number — and another alert
     * was for a member of staff. An enquiry whose phone (last ten digits) or
     * email belongs to a staff account, or to a test account, is INTERNAL:
     * the alerts skip it, the leads book shows it with an "Internal" chip so
     * the office can archive it. Computed, not stored, so a number added to
     * a staff account later still catches the old rows.
     *
     * Returns a function (enquiry) => boolean, built once per call. */
    internalEnquiryTest() {
      const phones = new Set(), mails = new Set();
      const tenOf = v => { const d = String(v || '').replace(/\D/g, '').slice(-10); return d.length === 10 ? d : ''; };
      db.all('SELECT name, email, phone, role FROM students WHERE id > ?', 0).forEach(p => {
        const staff = ['counsellor', 'admin'].includes(String(p.role || ''));
        if (!staff && !isTestAccount(p)) return;
        const d = tenOf(p.phone); if (d) phones.add(d);
        const m = String(p.email || '').trim().toLowerCase(); if (m) mails.add(m);
      });
      return e => {
        if (!e) return false;
        const d = tenOf(e.phone); if (d && phones.has(d)) return true;
        const m = String(e.email || '').trim().toLowerCase();
        return !!(m && mails.has(m));
      };
    },
    setLeadArchived: (id, on) => db.run('UPDATE enquiries SET archived_at = ?, updated_at = ? WHERE id = ?',
      on ? now() : '', now(), Number(id)),
    /** Go-live spam test (3 Nov): many leads out of the book in one
        transaction — a flood is hundreds of rows, and one request per row is
        an afternoon. Only leads not already archived are touched; returns
        how many were. */
    archiveLeads(ids, who, why) {
      const t = now();
      const list = [...new Set((ids || []).map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 2000);
      let n = 0;
      db.run('BEGIN');
      try {
        list.forEach(id => {
          const r = db.one("SELECT id FROM enquiries WHERE id = ? AND COALESCE(archived_at, '') = ''", id);
          if (!r) return;
          db.run('UPDATE enquiries SET archived_at = ?, updated_at = ? WHERE id = ?', t, t, id);
          db.run(`INSERT INTO lead_notes (lead_id, who, kind, body, created_at) VALUES (?, ?, 'change', ?, ?)`,
            id, String(who || 'system'), 'Archived — ' + String(why || 'taken out of the book').slice(0, 200), t);
          n++;
        });
        db.run('COMMIT');
      } catch (e) { try { db.run('ROLLBACK'); } catch (e2) {} throw e; }
      return n;
    },
    enquiryById: id => db.one('SELECT * FROM enquiries WHERE id = ?', Number(id)),
    updateEnquiry(id, e) {
      /* Patch 346: updated_by is the new Leads page's; a change made here is
         not theirs, so the "just updated by" message does not name them. */
      db.run(`UPDATE enquiries SET source = ?, campaign = ?, owner_id = ?, status = ?,
                lost_reason = ?, next_at = ?, student_id = ?, note = ?, destination = ?,
                updated_at = ?, updated_by = '' WHERE id = ?`,
        e.source || '', e.campaign || '', e.ownerId == null ? null : Number(e.ownerId),
        e.status || 'new', e.lostReason || '', e.nextAt || '',
        e.studentId == null ? null : Number(e.studentId), e.note || '',
        destCode(e.destination), now(), Number(id));
      return db.one('SELECT * FROM enquiries WHERE id = ?', Number(id));
    },
    leadNotes: id => db.all('SELECT * FROM lead_notes WHERE lead_id = ? ORDER BY id asc',
      Number(id)).filter(n => !n.deleted_at),
    addLeadNote(leadId, who, kind, body) {
      db.run(`INSERT INTO lead_notes (lead_id, who, kind, body, created_at)
              VALUES (?, ?, ?, ?, ?)`,
        Number(leadId), String(who || ''), String(kind || 'note'), String(body || ''), now());
      return db.all('SELECT * FROM lead_notes WHERE lead_id = ? ORDER BY id asc', Number(leadId));
    },
    /* Every note on every lead in one read. Asking per lead meant one query
       per row to draw a list of two hundred. */
    /* 8 Oct (F8): `n`, `last` and `lastWho` count CONTACT — a call, a WhatsApp,
       an email, a meeting. A note typed to oneself, a status change, "added by
       hand", the conversion line and a repeat enquiry from the website are
       things that happened to the row, not times anybody spoke to the person,
       and counting them made "Followed up" read eight on a lead nobody had
       rung. The whole thread is still counted, as `all` / `lastAny`. */
    leadNoteCounts() {
      const out = {};
      db.all('SELECT * FROM lead_notes WHERE id > ?', 0).forEach(n => {
        if (n.deleted_at) return;   // patch 346: a comment its author deleted
        const k = String(n.lead_id);
        if (!out[k]) out[k] = { n: 0, last: '', lastWho: '', all: 0, lastAny: '' };
        out[k].all++;
        if (String(n.created_at) > out[k].lastAny) out[k].lastAny = n.created_at;
        if (!CONTACT_KINDS.has(String(n.kind || ''))) return;
        out[k].n++;
        if (String(n.created_at) > out[k].last) {
          out[k].last = n.created_at;
          out[k].lastWho = n.who;
        }
      });
      return out;
    },
    /* Patch 221: every note on every lead, in one read — the Leads command
       centre and the lead watch work out first-response times from it. */
    allLeadNotes: () => db.all('SELECT * FROM lead_notes WHERE id > ?', 0),
    /* 8 Oct (F6): a duplicate lead folded into the one that stays. The notes
       move across — the account of a phone call is about the person, not the
       row — and the duplicate goes. */
    mergeLead(fromId, intoId) {
      const a = Number(fromId), b = Number(intoId);
      const from = this.enquiryById(a), into = this.enquiryById(b);
      if (!from || !into || a === b) return { error: 'No such lead' };
      const moved = db.all('SELECT * FROM lead_notes WHERE lead_id = ?', a).length;
      db.run('UPDATE lead_notes SET lead_id = ? WHERE lead_id = ?', b, a);
      /* What the duplicate knew that the keeper did not. */
      const fill = {};
      ['phone', 'email', 'destination', 'note', 'source', 'campaign'].forEach(k => {
        if (!String(into[k] || '').trim() && String(from[k] || '').trim()) fill[k] = from[k];
      });
      db.run(`UPDATE enquiries SET phone = ?, email = ?, destination = ?, note = ?, source = ?, campaign = ?,
                returns = ?, updated_at = ? WHERE id = ?`,
        fill.phone || into.phone || '', fill.email || into.email || '',
        fill.destination || into.destination || '', fill.note || into.note || '',
        fill.source || into.source || '', fill.campaign || into.campaign || '',
        Number(into.returns || 0) + Number(from.returns || 0) + 1, now(), b);
      db.run('DELETE FROM enquiries WHERE id = ?', a);
      return { ok: true, moved, lead: this.enquiryById(b) };
    },
    countStudents: () => db.all('SELECT * FROM students WHERE id > ?', 0).length,
    /* Every account, whatever its role — for the one screen (the order book)
       that has to name whoever an order is on, even when that is wrong. */
    allAccounts: () => db.all('SELECT * FROM students WHERE id > ?', 0),

    /* ---- the blog ---- */

    /* ---- patch 344: the seven stages ---- */
    setStage7: (id, v) => db.run('UPDATE students SET stage7 = ? WHERE id = ?', v == null ? null : JSON.stringify(v), Number(id)),
    /* Patch 356: Letters & CV items. `data` is parsed on the way out. */
    lettersFor: sid => db.all('SELECT * FROM letter_items WHERE student_id = ? ORDER BY id asc', Number(sid)).map(letterRow),
    letterById: id => letterRow(db.one('SELECT * FROM letter_items WHERE id = ?', Number(id))),
    lettersByWriter: uid => db.all('SELECT * FROM letter_items WHERE writer_id = ? ORDER BY id asc', Number(uid)).map(letterRow),
    lettersByReviewer: uid => db.all('SELECT * FROM letter_items WHERE reviewer_id = ? ORDER BY id asc', Number(uid)).map(letterRow),
    allLetters: () => db.all('SELECT * FROM letter_items WHERE id > ? ORDER BY id asc', 0).map(letterRow),
    addLetter(o) {
      const at = now();
      db.run(`INSERT INTO letter_items (student_id, type, status, writer_id, reviewer_id, data, rev, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        Number(o.studentId), String(o.type), String(o.status || 'tostart'),
        o.writerId ? Number(o.writerId) : null, o.reviewerId ? Number(o.reviewerId) : null,
        JSON.stringify(o.data || {}), 1, at, at);
      return letterRow(db.one('SELECT * FROM letter_items WHERE student_id = ? ORDER BY id desc LIMIT 1', Number(o.studentId)));
    },
    /** Write an item back; refused (false) if somebody changed it since `rev`. */
    saveLetter(it, rev) {
      const cur = db.one('SELECT rev FROM letter_items WHERE id = ?', Number(it.id));
      if (!cur || Number(cur.rev) !== Number(rev)) return false;
      db.run('UPDATE letter_items SET status = ?, writer_id = ?, reviewer_id = ?, data = ?, rev = ?, updated_at = ? WHERE id = ?',
        String(it.status), it.writer_id ? Number(it.writer_id) : null, it.reviewer_id ? Number(it.reviewer_id) : null,
        JSON.stringify(it.data || {}), Number(rev) + 1, now(), Number(it.id));
      return true;
    },
    deleteLetter: id => db.run('DELETE FROM letter_items WHERE id = ?', Number(id)),
    stageChanges: sid => db.all('SELECT * FROM stage_changes WHERE student_id = ? ORDER BY id desc', Number(sid)),
    /* Patch 355: when each student's file last changed hands — any stage,
       status, counsellor or comment-edit entry — in one query for the list. */
    lastStageChangeAt: () => { const m = {}; db.all('SELECT student_id AS s, MAX(at) AS a FROM stage_changes GROUP BY student_id').forEach(r => { m[String(r.s)] = String(r.a || ''); }); return m; },
    getStageChange: id => db.one('SELECT * FROM stage_changes WHERE id = ?', Number(id)),
    addStageChange(o) {
      db.run(`INSERT INTO stage_changes (student_id, by_id, by_name, at, what, from_label, to_label, note, batch, before_json, after_json)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        Number(o.studentId), o.byId == null ? null : Number(o.byId), String(o.byName || ''), o.at || now(), String(o.what),
        String(o.from || ''), String(o.to || ''), String(o.note || ''), String(o.batch || ''),
        o.before == null ? null : JSON.stringify(o.before), o.after == null ? null : JSON.stringify(o.after));
      return db.one('SELECT * FROM stage_changes WHERE student_id = ? ORDER BY id desc LIMIT 1', Number(o.studentId));
    },
    stageBatch: (sid, batch) => db.all('SELECT * FROM stage_changes WHERE student_id = ? AND batch = ? ORDER BY id asc', Number(sid), String(batch)),
    markStageUndone: batch => db.run('UPDATE stage_changes SET undone = 1 WHERE batch = ?', String(batch)),
    /* ---- patch 346: the leads work queue ---- */
    lbNotes: () => db.all('SELECT * FROM lead_notes WHERE id > ?', 0).filter(n => !n.deleted_at),
    lbNotesFor: id => db.all('SELECT * FROM lead_notes WHERE lead_id = ? ORDER BY id asc', Number(id)).filter(n => !n.deleted_at),
    lbNote: id => db.one('SELECT * FROM lead_notes WHERE id = ?', Number(id)),
    lbAddNote(o) {
      db.run(`INSERT INTO lead_notes (lead_id, who, kind, body, created_at, outcome, by_id, mentions, seen_by, from_dup)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`,
        Number(o.leadId), String(o.who || ''), String(o.kind || 'comment'), String(o.body || ''), String(o.at || now()),
        String(o.outcome || ''), o.byId == null ? null : Number(o.byId), JSON.stringify(o.mentions || []), String(o.fromDup || ''));
      return db.all('SELECT * FROM lead_notes WHERE lead_id = ? ORDER BY id desc LIMIT 1', Number(o.leadId))[0] || null;
    },
    lbHideNote: (id, on) => db.run('UPDATE lead_notes SET deleted_at = ? WHERE id = ?', on ? now() : null, Number(id)),
    lbDropNote: id => db.run('DELETE FROM lead_notes WHERE id = ?', Number(id)),
    lbSetNote(id, f) {
      const ok = ['kind', 'outcome', 'by_id', 'body'];
      Object.keys(f).filter(k => ok.includes(k)).forEach(k => db.run('UPDATE lead_notes SET ' + k + ' = ? WHERE id = ?', f[k], Number(id)));
    },
    lbSeeMentions(leadId, staffId) {
      const me = Number(staffId);
      db.all('SELECT * FROM lead_notes WHERE lead_id = ?', Number(leadId)).forEach(n => {
        let m = [], seen = [];
        try { m = JSON.parse(n.mentions || '[]').map(Number); seen = JSON.parse(n.seen_by || '[]').map(Number); } catch (e) { return; }
        /* A bulk transfer's note is seen from Leads (lbSeeNote), not by opening one of its leads. */
        if (/^bulk:/.test(String(n.outcome || ''))) return;
        if (m.includes(me) && !seen.includes(me)) { seen.push(me); db.run('UPDATE lead_notes SET seen_by = ? WHERE id = ?', JSON.stringify(seen), Number(n.id)); }
      });
    },
    /* Patch 363: one note seen (a bulk transfer's, opened from the bell). */
    lbSeeNote(noteId, staffId) {
      const me = Number(staffId), n = db.one('SELECT * FROM lead_notes WHERE id = ?', Number(noteId));
      if (!n) return;
      let m = [], seen = [];
      try { m = JSON.parse(n.mentions || '[]').map(Number); seen = JSON.parse(n.seen_by || '[]').map(Number); } catch (e) { return; }
      if (m.includes(me) && !seen.includes(me)) { seen.push(me); db.run('UPDATE lead_notes SET seen_by = ? WHERE id = ?', JSON.stringify(seen), Number(n.id)); }
    },
    lbUnseenMentions(staffId) {
      const me = Number(staffId);
      return db.all('SELECT * FROM lead_notes WHERE id > ?', 0).filter(n => {
        if (n.deleted_at || !n.mentions || n.mentions === '[]') return false;
        try { return JSON.parse(n.mentions).map(Number).includes(me) && !JSON.parse(n.seen_by || '[]').map(Number).includes(me); } catch (e) { return false; }
      });
    },
    /** The columns of a lead this page writes, and nothing else. */
    LB_COLS: ['status', 'lost_reason', 'next_at', 'next_what', 'owner_id', 'close_note', 'close_by', 'close_at',
      'archived_at', 'archive_reason', 'archive_by', 'archive_by_id', 'dup_of', 'name', 'student_id',
      'updated_at', 'updated_by', 'lb_migrated'],
    lbSnap(id) {
      const e = db.one('SELECT * FROM enquiries WHERE id = ?', Number(id));
      if (!e) return null;
      const o = { id: Number(e.id) };
      this.LB_COLS.forEach(k => { o[k] = e[k] === undefined ? null : e[k]; });
      return o;
    },
    lbWrite(id, f) {
      const keys = Object.keys(f).filter(k => this.LB_COLS.includes(k));
      if (!keys.length) return db.one('SELECT * FROM enquiries WHERE id = ?', Number(id));
      db.run('UPDATE enquiries SET ' + keys.map(k => k + ' = ?').join(', ') + ' WHERE id = ?',
        ...keys.map(k => (f[k] === undefined ? null : f[k])), Number(id));
      return db.one('SELECT * FROM enquiries WHERE id = ?', Number(id));
    },
    lbAddChange(o) {
      db.run(`INSERT INTO lead_changes (by_id, at, what, before_json, after_json, added_notes, hidden_notes)
              VALUES (?, ?, ?, ?, ?, ?, ?)`, Number(o.byId || 0), now(), String(o.what || ''),
        JSON.stringify(o.before || []), JSON.stringify(o.after || {}), JSON.stringify(o.added || []), JSON.stringify(o.hidden || []));
      return db.all('SELECT * FROM lead_changes WHERE by_id = ? ORDER BY id desc LIMIT 1', Number(o.byId || 0))[0] || null;
    },
    lbChange: id => db.one('SELECT * FROM lead_changes WHERE id = ?', Number(id)),
    lbChangeUndone: id => db.run('UPDATE lead_changes SET undone = 1 WHERE id = ?', Number(id)),
    commentFromNote: noteId => db.one('SELECT id FROM student_comments WHERE from_note_id = ?', Number(noteId)),
    addCommentFromNote(o) {
      db.run(`INSERT INTO student_comments (student_id, author_id, author_name, body, mentions, seen_by, created_at, from_note_id)
              VALUES (?, ?, ?, ?, '[]', '[]', ?, ?)`, Number(o.studentId), Number(o.authorId || 0), String(o.authorName || ''), String(o.body), String(o.at), Number(o.noteId));
    },

    /* ---- patch 343: comments, staff only ---- */

    commentsFor: sid => db.all('SELECT * FROM student_comments WHERE student_id = ? AND deleted_at IS NULL ORDER BY id desc', Number(sid)),
    getComment: id => db.one('SELECT * FROM student_comments WHERE id = ?', Number(id)),
    addComment(o) {
      db.run(`INSERT INTO student_comments (student_id, author_id, author_name, body, mentions, seen_by, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        Number(o.studentId), Number(o.authorId), String(o.authorName || ''), String(o.body),
        JSON.stringify(o.mentions || []), '[]', o.at || now());
      return db.one('SELECT * FROM student_comments WHERE student_id = ? AND author_id = ? ORDER BY id desc LIMIT 1',
        Number(o.studentId), Number(o.authorId));
    },
    deleteComment: id => db.run('UPDATE student_comments SET deleted_at = ? WHERE id = ?', now(), Number(id)),
    /* Patch 349: the author's new wording; the mentions follow the new text. */
    editComment(id, body, mentions, byId, fresh) {
      /* Somebody mentioned again after being taken out sees it in the bell again. */
      const c = db.one('SELECT seen_by FROM student_comments WHERE id = ?', Number(id));
      let seen = []; try { seen = JSON.parse((c && c.seen_by) || '[]').map(Number); } catch (e) { seen = []; }
      seen = seen.filter(x => !(fresh || []).map(Number).includes(x));
      db.run('UPDATE student_comments SET body = ?, mentions = ?, seen_by = ?, edited_at = ?, edited_by = ? WHERE id = ?',
        String(body), JSON.stringify(mentions || []), JSON.stringify(seen), now(), Number(byId), Number(id));
      return db.one('SELECT * FROM student_comments WHERE id = ?', Number(id));
    },
    restoreComment: id => db.run('UPDATE student_comments SET deleted_at = NULL WHERE id = ?', Number(id)),
    /** Everyone's comments at once, for the list: { sid: { count, latest } }. */
    commentSummary() {
      const out = {};
      db.all('SELECT id, student_id, author_id, author_name, body, created_at, edited_at FROM student_comments WHERE deleted_at IS NULL ORDER BY id asc')
        .forEach(c => {
          const k = String(c.student_id);
          const o = out[k] || (out[k] = { count: 0, latest: null });
          o.count++; o.latest = c;
        });
      return out;
    },
    /** Comments that mention this person and they have not opened yet. */
    unseenMentions(staffId) {
      const id = Number(staffId);
      return db.all("SELECT * FROM student_comments WHERE deleted_at IS NULL AND mentions LIKE ? ORDER BY id desc LIMIT 200", '%' + id + '%')
        .filter(c => { try { return JSON.parse(c.mentions || '[]').map(Number).includes(id) && !JSON.parse(c.seen_by || '[]').map(Number).includes(id); } catch (e) { return false; } });
    },
    markMentionsSeen(sid, staffId) {
      const id = Number(staffId);
      db.all("SELECT id, mentions, seen_by FROM student_comments WHERE student_id = ? AND mentions LIKE ?", Number(sid), '%' + id + '%').forEach(c => {
        let m = [], seen = [];
        try { m = JSON.parse(c.mentions || '[]').map(Number); seen = JSON.parse(c.seen_by || '[]').map(Number); } catch (e) { return; }
        if (m.includes(id) && !seen.includes(id)) { seen.push(id); db.run('UPDATE student_comments SET seen_by = ? WHERE id = ?', JSON.stringify(seen), c.id); }
      });
    },

    /* ---- what an administrator has said to a counsellor ---- */

    staffNotes: id => db.all('SELECT * FROM staff_notes WHERE student_id = ? ORDER BY id asc',
      Number(id)),
    staffNotesFor: toId => db.all('SELECT * FROM staff_notes WHERE to_id = ? ORDER BY id desc',
      Number(toId)),
    addStaffNote(studentId, fromId, toId, body, opts) {
      const o = opts || {};
      db.run(`INSERT INTO staff_notes (student_id, from_id, to_id, body, seen, created_at,
                kind, parent_id, task_id)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        Number(studentId), Number(fromId), toId == null ? null : Number(toId),
        String(body), 0, now(),
        String(o.kind || 'note'),
        o.parentId == null ? null : Number(o.parentId),
        o.taskId == null ? null : Number(o.taskId));
      /* An answer closes its question. Stamped here rather than by the caller,
         because a question left open by a route that forgot is a counsellor
         wrongly shown as ignoring the office. */
      if (o.kind === 'answer' && o.parentId != null) {
        const q = db.one('SELECT * FROM staff_notes WHERE id = ?', Number(o.parentId));
        if (q && !q.answered_at) {
          db.run('UPDATE staff_notes SET answered_at = ? WHERE id = ?', now(), Number(o.parentId));
        }
      }
      return db.all('SELECT * FROM staff_notes WHERE student_id = ? ORDER BY id asc',
        Number(studentId));
    },
    getStaffNote: id => db.one('SELECT * FROM staff_notes WHERE id = ?', Number(id)),
    /* Every question the office has asked that nobody has answered. The
       office's own list, across all files, oldest first — because the one
       that has been sitting longest is the one worth ringing about. */
    openQuestions: () => db.all("SELECT * FROM staff_notes WHERE kind = ? ORDER BY id asc", 'question')
      .filter(n => !n.answered_at),
    allQuestions: () => db.all("SELECT * FROM staff_notes WHERE kind = ? ORDER BY id desc", 'question'),
    markStaffNotesSeen(studentId, toId) {
      db.all('SELECT * FROM staff_notes WHERE student_id = ?', Number(studentId))
        .filter(n => Number(n.to_id) === Number(toId) && !n.seen)
        .forEach(n => db.run('UPDATE staff_notes SET seen = ? WHERE id = ?', 1, Number(n.id)));
    },

    /* ---- the work owed on a file ---- */

    tasksFor: id => db.all('SELECT * FROM tasks WHERE student_id = ? ORDER BY due_at asc, id asc',
      Number(id)),
    tasksOwnedBy: ownerId => db.all('SELECT * FROM tasks WHERE owner_id = ? ORDER BY due_at asc, id asc',
      Number(ownerId)),
    allTasks: () => db.all('SELECT * FROM tasks WHERE id > ? ORDER BY due_at asc, id asc', 0),
    getTask: id => db.one('SELECT * FROM tasks WHERE id = ?', Number(id)),
    addTask(t) {
      db.run(`INSERT INTO tasks (student_id, owner_id, task_key, title, prog_id, due_at,
                due_basis, status, note, source, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        Number(t.studentId), t.ownerId == null ? null : Number(t.ownerId),
        String(t.key || 'custom'), String(t.title || ''), String(t.progId || ''),
        /* Patch 210: a step-clock due keeps its hour. */
        t.dueAt ? (String(t.basis) === 'step' ? String(t.dueAt).slice(0, 24) : String(t.dueAt).slice(0, 10)) : null, String(t.basis || 'sla'),
        String(t.status || 'open'), String(t.note || ''), String(t.source || 'manual'),
        now(), now());
      const rows = db.all('SELECT * FROM tasks WHERE student_id = ? ORDER BY id desc',
        Number(t.studentId));
      return rows[0] || null;
    },
    /* Only the columns a caller passed. Everything else is left where it was,
       so a screen that knows about status does not blank a note it never saw. */
    updateTask(id, patch) {
      const row = db.one('SELECT * FROM tasks WHERE id = ?', Number(id));
      if (!row) return null;
      const p = patch || {};
      const has = k => Object.prototype.hasOwnProperty.call(p, k);
      const v = {
        owner_id: has('ownerId') ? (p.ownerId == null ? null : Number(p.ownerId)) : row.owner_id,
        title: has('title') ? String(p.title) : row.title,
        due_at: has('dueAt') ? (p.dueAt ? (String(has('basis') ? p.basis : row.due_basis) === 'step' ? String(p.dueAt).slice(0, 24) : String(p.dueAt).slice(0, 10)) : null) : row.due_at,
        due_basis: has('basis') ? String(p.basis) : row.due_basis,
        status: has('status') ? String(p.status) : row.status,
        note: has('note') ? String(p.note) : row.note,
        breached_at: has('breachedAt') ? (p.breachedAt || null) : row.breached_at,
      };
      /* Finishing stamps the day and the person; un-finishing takes both back
         off, because a done_at on an open task is a lie a report will believe. */
      let doneAt = row.done_at, doneBy = row.done_by;
      if (has('status')) {
        if (v.status === 'done' && row.status !== 'done') {
          doneAt = now(); doneBy = p.by == null ? null : Number(p.by);
        } else if (v.status !== 'done') { doneAt = null; doneBy = null; }
        /* Reopening a closed task makes it owed again, so it is allowed to
           raise its voice again. Done HERE rather than only in the route
           that happens to reopen things today: a task reopened by an import,
           a script or a future screen would otherwise be silenced for good,
           and a silently-never-chased task is the exact failure this whole
           feature exists to prevent. An explicit breachedAt in the patch
           still wins. */
        if (!has('breachedAt') && CLOSED_TASK.has(String(row.status))
            && !CLOSED_TASK.has(String(v.status))) {
          v.breached_at = null;
        }
      }
      db.run(`UPDATE tasks SET owner_id = ?, title = ?, due_at = ?, due_basis = ?, status = ?,
                note = ?, breached_at = ?, done_at = ?, done_by = ?, updated_at = ?
              WHERE id = ?`,
        v.owner_id, v.title, v.due_at, v.due_basis, v.status, v.note, v.breached_at,
        doneAt, doneBy, now(), Number(id));
      return db.one('SELECT * FROM tasks WHERE id = ?', Number(id));
    },
    deleteTask: id => { db.run('DELETE FROM tasks WHERE id = ?', Number(id)); },

    allPosts: () => db.all('SELECT * FROM posts WHERE id > ? ORDER BY id desc', 0),
    /* ---- posts, a page at a time (ten thousand of them do not fit a response) ---- */
    /** {live, draft, empty, words, total} over the whole table, counted by the database. */
    postStats() {
      if (db.kind !== 'sqlite') {
        const rows = db.all('SELECT * FROM posts WHERE id > ?', 0);
        const live = rows.filter(p => p.status === 'published' && wordsOf(p.body));
        return { total: rows.length, live: live.length, draft: rows.length - live.length,
          empty: rows.filter(p => !wordsOf(p.body)).length, words: live.reduce((n, p) => n + wordsOf(p.body), 0) };
      }
      const r = db.one(`SELECT COUNT(*) AS total,
        SUM(CASE WHEN status = 'published' AND words > 0 THEN 1 ELSE 0 END) AS live,
        SUM(CASE WHEN words = 0 THEN 1 ELSE 0 END) AS empty,
        SUM(CASE WHEN status = 'published' THEN words ELSE 0 END) AS words FROM posts`) || {};
      return { total: r.total || 0, live: r.live || 0, draft: (r.total || 0) - (r.live || 0), empty: r.empty || 0, words: r.words || 0 };
    },
    /** The office's list: status '' | 'published' | 'draft', a search over title/slug/tag, newest edit first. */
    postsPage({ q, status, page, per }) {
      const perN = Math.max(1, Math.min(500, Number(per) || 100));
      const pageN = Math.max(1, Number(page) || 1);
      const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
      const hit = p => words.every(w => (p.title + ' ' + p.slug + ' ' + (p.tag || '') + ' ' + (p.author || '')).toLowerCase().includes(w));
      if (db.kind !== 'sqlite') {
        const rows = db.all('SELECT * FROM posts WHERE id > ? ORDER BY id desc', 0)
          .filter(p => (!status || (status === 'published' ? p.status === 'published' : status === 'archived' ? p.status === 'archived' : (p.status !== 'published' && p.status !== 'archived'))) && hit(p))
          .map(p => Object.assign({}, p, { words: wordsOf(p.body) }));
        return { rows: rows.slice((pageN - 1) * perN, pageN * perN), total: rows.length, page: pageN, per: perN };
      }
      const w = ['1 = 1']; const a = [];
      if (status === 'published') w.push("status = 'published'");
      else if (status === 'archived') w.push("status = 'archived'");
      else if (status) w.push("status <> 'published' AND status <> 'archived'");
      words.forEach(word => { w.push("LOWER(title || ' ' || slug || ' ' || COALESCE(tag, '') || ' ' || COALESCE(author, '')) LIKE ?"); a.push('%' + word + '%'); });
      const total = (db.one('SELECT COUNT(*) AS n FROM posts WHERE ' + w.join(' AND '), ...a) || {}).n || 0;
      const rows = db.all('SELECT ' + POST_LITE_P + ' FROM (SELECT id, updated_at FROM posts WHERE ' + w.join(' AND ') + ' ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?) q JOIN posts p ON p.id = q.id ORDER BY q.updated_at DESC, q.id DESC', ...a, perN, (pageN - 1) * perN);
      return { rows, total, page: pageN, per: perN };
    },
    /** What a visitor sees: published posts with words in them, newest first, a page at a time. */
    livePostsPage(page, per) {
      const perN = Math.max(1, Math.min(200, Number(per) || 24));
      const pageN = Math.max(1, Number(page) || 1);
      if (db.kind !== 'sqlite') {
        const rows = livePostsAll().map(p => Object.assign({}, p, { words: wordsOf(p.body) }));
        return { rows: rows.slice((pageN - 1) * perN, pageN * perN), total: rows.length, page: pageN, per: perN };
      }
      const total = (db.one("SELECT COUNT(*) AS n FROM posts WHERE status = 'published' AND words > 0") || {}).n || 0;
      /* The ids are sorted first and the columns fetched after: sorting
         rows that already carry a body head copies every body once. */
      /* Publishing always stamps published_at (api readPost), so the
         (status, published_at) index hands the page over in order — no sort
         of ten thousand rows per visit. */
      const rows = db.all('SELECT ' + POST_LITE_P + " FROM (SELECT id, published_at FROM posts WHERE status = 'published' AND words > 0 ORDER BY published_at DESC, id DESC LIMIT ? OFFSET ?) q JOIN posts p ON p.id = q.id ORDER BY q.published_at DESC, q.id DESC", perN, (pageN - 1) * perN);
      return { rows, total, page: pageN, per: perN };
    },
    /** Slugs and dates only — the sitemap. published: true for the live ones, false for the drafts. */
    postSlugs(published) {
      if (db.kind !== 'sqlite') {
        return db.all('SELECT * FROM posts WHERE id > ?', 0)
          .filter(p => published ? (p.status === 'published' && wordsOf(p.body)) : p.status !== 'published')
          .map(p => ({ slug: p.slug, published_at: p.published_at || '', updated_at: p.updated_at, created_at: p.created_at, modified_at: p.modified_at || '' }));
      }
      return published
        ? db.all("SELECT slug, published_at, updated_at, created_at, modified_at FROM posts WHERE status = 'published' AND words > 0 ORDER BY id")
        : db.all("SELECT slug, published_at, updated_at, created_at FROM posts WHERE status <> 'published' ORDER BY id");
    },
    /** The live posts with these slugs (lite) — a post's "Read next". */
    livePostsBySlugs(slugs) {
      const want = [...new Set((slugs || []).map(String))].slice(0, 20);
      if (!want.length) return [];
      if (db.kind !== 'sqlite') return livePostsAll().filter(p => want.includes(p.slug));
      return db.all('SELECT ' + POST_LITE + " FROM posts WHERE status = 'published' AND words > 0 AND slug IN (" + want.map(() => '?').join(',') + ')', ...want);
    },
    /** The posts a picture is printed in — the check before it is deleted. */
    postsUsingImage(src) {
      const path_ = String(src);
      if (db.kind !== 'sqlite') {
        return db.all('SELECT * FROM posts WHERE id > ?', 0).filter(p =>
          String(p.body || '').includes(path_) || p.cover === path_ || p.og_image === path_);
      }
      return db.all('SELECT id, title FROM posts WHERE cover = ? OR og_image = ? OR instr(body, ?) > 0 LIMIT 50', path_, path_, path_);
    },
    /* Published only, newest first. The list a visitor sees is decided here
       rather than by a filter in a browser, because a draft that reaches the
       page is published whatever the badge on it says. */
    livePosts: livePostsAll,
    postById: id => db.one('SELECT * FROM posts WHERE id = ?', Number(id)),
    postBySlug: slug => db.one('SELECT * FROM posts WHERE slug = ?', String(slug)),
    addPost(p) {
      const t = now();
      db.run(`INSERT INTO posts (slug, title, excerpt, body, cover, author, tag, status,
                meta_title, meta_desc, keywords, og_image, related, read_mins, published_at,
                created_at, updated_at, updated_by, words)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        p.slug, p.title, p.excerpt || '', p.body || '', p.cover || '', p.author || '',
        p.tag || '', p.status || 'draft', p.metaTitle || '', p.metaDesc || '',
        p.keywords || '', p.ogImage || '', p.related || '', Number(p.readMins || 0),
        p.publishedAt || '', p.createdAt || t, t, p.updatedBy || '', wordsOf(p.body));
      if (p.modifiedAt) db.run('UPDATE posts SET modified_at = ? WHERE slug = ?', String(p.modifiedAt), p.slug);
      return db.one('SELECT * FROM posts WHERE slug = ?', p.slug);
    },
    updatePost(id, p) {
      db.run(`UPDATE posts SET slug = ?, title = ?, excerpt = ?, body = ?, cover = ?,
                author = ?, tag = ?, status = ?, meta_title = ?, meta_desc = ?,
                keywords = ?, og_image = ?, related = ?, read_mins = ?, published_at = ?,
                updated_at = ?, updated_by = ?, words = ? WHERE id = ?`,
        p.slug, p.title, p.excerpt || '', p.body || '', p.cover || '', p.author || '',
        p.tag || '', p.status || 'draft', p.metaTitle || '', p.metaDesc || '',
        p.keywords || '', p.ogImage || '', p.related || '', Number(p.readMins || 0),
        p.publishedAt || '', now(), p.updatedBy || '', wordsOf(p.body), Number(id));
      /* Round 178: modified_at moves only when told to (a significant update);
         left out, it keeps what it had. */
      if (p.modifiedAt != null) db.run('UPDATE posts SET modified_at = ? WHERE id = ?', String(p.modifiedAt), Number(id));
      return db.one('SELECT * FROM posts WHERE id = ?', Number(id));
    },
    /* Patch 283: tags alone, for "Tag the posts" — nothing else moves. */
    setPostTag(id, tag) { db.run('UPDATE posts SET tag = ? WHERE id = ?', String(tag || ''), Number(id)); },
    postTagsAll() { return db.all("SELECT id, slug, title, tag, status, body FROM posts WHERE status IN ('published','draft') ORDER BY id"); },
    /* Round 178 (B3): archive / restore — never a delete. The status alone
       moves; updated_at and the dates the page prints stay as they were. */
    setPostStatus(id, status) {
      db.run('UPDATE posts SET status = ? WHERE id = ?', String(status), Number(id));
      return db.one('SELECT * FROM posts WHERE id = ?', Number(id));
    },
    deletePost: id => db.run('DELETE FROM posts WHERE id = ?', Number(id)),
    /* Round 172: the body alone, for a start-up repair. Not updatePost — that
       stamps updated_at, and a repair of a dead link is not an edit the page
       should announce as "updated on". */
    setPostBody(id, body) {
      db.run('UPDATE posts SET body = ?, words = ? WHERE id = ?', String(body || ''), wordsOf(body), Number(id));
      return db.one('SELECT * FROM posts WHERE id = ?', Number(id));
    },

    /* ---- marketing (patch 204) ---- */
    addAttribution(subject, id, t) {
      if (db.one('SELECT * FROM attribution WHERE subject = ? AND subject_id = ?', String(subject), Number(id))) return;
      db.run(`INSERT INTO attribution (subject, subject_id, source, site, campaign, medium, landing, country, first_day, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        String(subject), Number(id), String(t.s || 'direct'), String(t.w || ''), String(t.c || ''), String(t.m || ''),
        String(t.l || ''), String(t.g || ''), String(t.d || ''), now());
    },
    attributionAll: () => db.all('SELECT * FROM attribution WHERE id > ? ORDER BY id', 0),
    attributionOf: (subject, id) => db.one('SELECT * FROM attribution WHERE subject = ? AND subject_id = ?', String(subject), Number(id)),
    addEvent(e) {
      db.run(`INSERT INTO events (day, ts, visitor, path, name, label, target, channel, campaign, country, device)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        e.day, e.ts, e.visitor || '', e.path || '', e.name, e.label || '', e.target || '',
        e.channel || '', e.campaign || '', e.country || '', e.device || '');
    },
    eventsSince: day => db.kind === 'sqlite'
      ? db.all('SELECT * FROM events WHERE day >= ? ORDER BY id', day)
      : db.all('SELECT * FROM events WHERE id > ?', 0).filter(h => h.day >= day),
    pruneEvents: day => {
      if (db.kind === 'sqlite') return db.run('DELETE FROM events WHERE day < ?', day);
      db.all('SELECT * FROM events WHERE id > ?', 0).filter(h => h.day < day)
        .forEach(h => db.run('DELETE FROM events WHERE id = ?', h.id));
    },
    addSearch(x) {
      db.run(`INSERT INTO searches (day, ts, visitor, kind, q, dest, level, field, filters, results, country, channel, student_id)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        x.day, x.ts, x.visitor || '', x.kind || 'finder', x.q || '', x.dest || '', x.level || '', x.field || '',
        x.filters || '', Number(x.results) || 0, x.country || '', x.channel || '', x.studentId == null ? null : Number(x.studentId));
    },
    searchesSince: day => db.kind === 'sqlite'
      ? db.all('SELECT * FROM searches WHERE day >= ? ORDER BY id', day)
      : db.all('SELECT * FROM searches WHERE id > ?', 0).filter(h => h.day >= day),
    pruneSearches: day => {
      if (db.kind === 'sqlite') return db.run('DELETE FROM searches WHERE day < ?', day);
      db.all('SELECT * FROM searches WHERE id > ?', 0).filter(h => h.day < day)
        .forEach(h => db.run('DELETE FROM searches WHERE id = ?', h.id));
    },
    /* ---- booked calls (patch 206) ---- */
    bookingsHeld: at => db.all("SELECT * FROM bookings WHERE at = ? AND status = ?", String(at), 'booked').length,
    addBooking(b) {
      const t = now();
      const r = db.run(`INSERT INTO bookings (at, minutes, enquiry_id, name, email, phone, destination, tz, owner_id, status, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        String(b.at), Number(b.minutes) || 30, b.enquiryId == null ? null : Number(b.enquiryId), b.name || '', String(b.email || '').toLowerCase(),
        b.phone || '', b.destination || '', b.tz || '', b.ownerId == null ? null : Number(b.ownerId), 'booked', t, t);
      return db.one('SELECT * FROM bookings WHERE id = ?', Number(r.lastInsertRowid));
    },
    bookingById: id => db.one('SELECT * FROM bookings WHERE id = ?', Number(id)),
    allBookings: () => db.all('SELECT * FROM bookings WHERE id > ? ORDER BY at asc', 0),
    updateBooking(id, f) {
      const b = db.one('SELECT * FROM bookings WHERE id = ?', Number(id));
      if (!b) return null;
      const n = Object.assign({}, b, f);
      db.run(`UPDATE bookings SET owner_id = ?, status = ?, mode = ?, link = ?, sent_at = ?, note = ?, at = ?, updated_at = ? WHERE id = ?`,
        n.owner_id == null ? null : Number(n.owner_id), n.status, n.mode || '', n.link || '', n.sent_at || '', n.note || '', n.at, now(), Number(id));
      return db.one('SELECT * FROM bookings WHERE id = ?', Number(id));
    },
    setEnquiryNext(id, nextAt, ownerId) {
      const e = db.one('SELECT * FROM enquiries WHERE id = ?', Number(id));
      if (!e) return;
      db.run('UPDATE enquiries SET next_at = ?, updated_at = ? WHERE id = ?', String(nextAt || ''), now(), Number(id));
      if (ownerId && !e.owner_id) db.run('UPDATE enquiries SET owner_id = ? WHERE id = ?', Number(ownerId), Number(id));
    },
    adSpend: () => db.all('SELECT * FROM ad_spend WHERE id > ? ORDER BY month desc, id desc', 0),
    addSpend(x) {
      const r = db.run(`INSERT INTO ad_spend (month, channel, campaign, country, amount_minor, currency, note, by_name, source, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        x.month, x.channel, x.campaign || '', x.country || '', Number(x.amountMinor) || 0,
        x.currency || 'INR', x.note || '', x.by || '', x.source || 'manual', now());
      return db.one('SELECT * FROM ad_spend WHERE id = ?', Number(r.lastInsertRowid));
    },
    deleteSpend: id => db.run('DELETE FROM ad_spend WHERE id = ?', Number(id)),
    /* Imported spend (Meta) is replaced month by month, never added twice. */
    replaceImportedSpend(source, month, rows) {
      db.all('SELECT * FROM ad_spend WHERE id > ?', 0).filter(r => r.source === source && r.month === month)
        .forEach(r => db.run('DELETE FROM ad_spend WHERE id = ?', r.id));
      rows.forEach(x => this.addSpend(Object.assign({}, x, { month, source })));
    },
    allStudentsLite: () => db.all("SELECT id, email, created_at FROM students WHERE role = ?", 'student'),
    allPaymentsLite: () => db.all('SELECT * FROM payments WHERE id > ? ORDER BY id', 0),

    /* ---- the website in nine languages (patch 265, server/i18n.js) ---- */
    /* The catalogue's own words — never translated. At 68,000 rows the
       distinct names are a few thousand universities, a few hundred cities
       and the programme titles; read once per catalogue version. */
    catalogueNames() {
      const out = [];
      db.all('SELECT DISTINCT university AS n FROM programmes').forEach(r => out.push(r.n));
      db.all('SELECT DISTINCT city AS n FROM programmes').forEach(r => out.push(r.n));
      db.all('SELECT DISTINCT program AS n FROM programmes').forEach(r => out.push(r.n));
      return out.filter(Boolean);
    },
    setStudentLang(id, lang) { db.run('UPDATE students SET lang = ? WHERE id = ?', String(lang || ''), Number(id)); },
    i18nSrc: hash => db.one('SELECT * FROM i18n_src WHERE hash = ?', String(hash)),
    /* A unit seen for the first time: its English, and a pending row per
       language. Already known: nothing changes. */
    i18nLearn(units, langs, page, kind) {
      const t = now();
      let added = 0;
      for (const u of units) {
        if (db.one('SELECT hash FROM i18n_src WHERE hash = ?', u.hash)) continue;
        db.run('INSERT INTO i18n_src (hash, src, kind, page, skip, created_at) VALUES (?, ?, ?, ?, ?, ?)', u.hash, u.key, kind || 'html', page || '', 0, t);
        for (const l of langs) db.run('INSERT OR IGNORE INTO i18n_units (hash, lang, text, status, updated_at) VALUES (?, ?, ?, ?, ?)', u.hash, l, '', 'pending', t);
        added++;
      }
      return added;
    },
    /* A language switched on later: every known unit gets its pending row. */
    i18nEnsureLang(lang) {
      const t = now();
      db.all('SELECT hash FROM i18n_src WHERE skip = ?', 0).forEach(r =>
        db.run('INSERT OR IGNORE INTO i18n_units (hash, lang, text, status, updated_at) VALUES (?, ?, ?, ?, ?)', r.hash, lang, '', 'pending', t));
    },
    /* `js`: a script in the browser drew this unit on this page family, so
       it belongs in the dictionary the page carries for that script. */
    i18nPageSeen(page, hashes, js) {
      hashes.forEach(h => {
        if (js) db.run('INSERT INTO i18n_pages (page, hash, js) VALUES (?, ?, 1) ON CONFLICT(page, hash) DO UPDATE SET js = 1', page, h);
        else db.run('INSERT OR IGNORE INTO i18n_pages (page, hash, js) VALUES (?, ?, 0)', page, h);
      });
    },
    /* The dictionary for one language: every usable translation. */
    i18nDict: lang => db.all('SELECT hash, text FROM i18n_units WHERE lang = ? AND status IN (?, ?, ?)', lang, 'checked', 'edited', 'machine'),
    /* The script-drawn units of a page family, translated. */
    i18nPageDict(lang, page) {
      return db.all(`SELECT u.hash, u.text FROM i18n_pages p JOIN i18n_units u ON u.hash = p.hash AND u.lang = ?
                     WHERE p.page = ? AND p.js = ? AND u.status IN (?, ?, ?)`, lang, page, 1, 'checked', 'edited', 'machine');
    },
    i18nPending: (lang, limit) => db.all(`SELECT u.hash, s.src, s.kind FROM i18n_units u JOIN i18n_src s ON s.hash = u.hash
                     WHERE u.lang = ? AND u.status = ? AND s.skip = ? ORDER BY s.created_at LIMIT ?`, lang, 'pending', 0, Number(limit) || 40),
    i18nSave(hash, lang, text, status, note, by) {
      db.run(`INSERT INTO i18n_units (hash, lang, text, status, note, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(hash, lang) DO UPDATE SET text = excluded.text, status = excluded.status, note = excluded.note, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        String(hash), String(lang), String(text || ''), String(status || 'pending'), String(note || ''), now(), String(by || ''));
    },
    i18nUnit: (hash, lang) => db.one('SELECT u.*, s.src, s.kind, s.page, s.skip FROM i18n_units u JOIN i18n_src s ON s.hash = u.hash WHERE u.hash = ? AND u.lang = ?', String(hash), String(lang)),
    i18nSkip(hash, skip) { db.run('UPDATE i18n_src SET skip = ? WHERE hash = ?', skip ? 1 : 0, String(hash)); },
    /* Patch 269: lines flagged for a service failure (the day's limit, an
       API error) were never looked at — back to the queue. Returns counts. */
    i18nUnflagServiceFailures() {
      const out = { units: 0, posts: 0 };
      try {
        out.units = db.all('SELECT COUNT(*) AS n FROM i18n_units WHERE status = ? AND note LIKE ?', 'flagged', 'no translation came back:%')[0].n;
        db.run('UPDATE i18n_units SET status = ?, note = ? WHERE status = ? AND note LIKE ?', 'pending', '', 'flagged', 'no translation came back:%');
      } catch (e) {}
      try {
        out.posts = db.all('SELECT COUNT(*) AS n FROM post_i18n WHERE status = ? AND note LIKE ?', 'flagged', 'no translation came back:%')[0].n;
        db.run('UPDATE post_i18n SET status = ?, note = ? WHERE status = ? AND note LIKE ?', 'pending', '', 'flagged', 'no translation came back:%');
      } catch (e) {}
      return out;
    },
    i18nForget(hash) {
      db.run('DELETE FROM i18n_units WHERE hash = ?', String(hash));
      db.run('DELETE FROM i18n_pages WHERE hash = ?', String(hash));
      db.run('DELETE FROM i18n_src WHERE hash = ?', String(hash));
    },
    /* Counts per language and status, for the Languages screen. */
    i18nCounts() {
      const out = {};
      db.all('SELECT lang, status, COUNT(*) AS n FROM i18n_units u JOIN i18n_src s ON s.hash = u.hash WHERE s.skip = ? GROUP BY lang, status', 0)
        .forEach(r => { (out[r.lang] = out[r.lang] || {})[r.status] = Number(r.n); });
      return out;
    },
    i18nSrcCount: () => Number((db.one('SELECT COUNT(*) AS n FROM i18n_src WHERE skip = ?', 0) || {}).n || 0),
    /* A page of units for review. */
    i18nList({ lang, q, status, page, per }) {
      const where = ['u.lang = ?'], args = [String(lang)];
      if (status) { where.push('u.status = ?'); args.push(String(status)); }
      if (q) { where.push('(s.src LIKE ? OR u.text LIKE ?)'); args.push('%' + q + '%', '%' + q + '%'); }
      const rows = db.all(`SELECT u.hash, u.lang, u.text, u.status, u.note, u.updated_at, u.updated_by, s.src, s.kind, s.page, s.skip, s.created_at
                           FROM i18n_units u JOIN i18n_src s ON s.hash = u.hash WHERE ${where.join(' AND ')} ORDER BY s.created_at DESC, s.hash`, ...args);
      const p = Math.max(1, Number(page) || 1), n = Math.max(1, Math.min(200, Number(per) || 50));
      return { total: rows.length, page: p, per: n, rows: rows.slice((p - 1) * n, p * n) };
    },
    /* ---- posts translated whole ---- */
    postI18n: (postId, lang) => db.one('SELECT * FROM post_i18n WHERE post_id = ? AND lang = ?', Number(postId), String(lang)),
    postI18nAll: postId => db.all('SELECT * FROM post_i18n WHERE post_id = ?', Number(postId)),
    postI18nByLang: lang => db.all('SELECT * FROM post_i18n WHERE lang = ?', String(lang)),
    postI18nSave(postId, lang, f) {
      db.run(`INSERT INTO post_i18n (post_id, lang, title, excerpt, meta_title, meta_desc, body, status, src_hash, note, updated_at, updated_by)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(post_id, lang) DO UPDATE SET title = excluded.title, excerpt = excluded.excerpt, meta_title = excluded.meta_title,
                meta_desc = excluded.meta_desc, body = excluded.body, status = excluded.status, src_hash = excluded.src_hash, note = excluded.note,
                updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        Number(postId), String(lang), String(f.title || ''), String(f.excerpt || ''), String(f.metaTitle || ''), String(f.metaDesc || ''),
        String(f.body || ''), String(f.status || 'pending'), String(f.srcHash || ''), String(f.note || ''), now(), String(f.by || ''));
    },
    postI18nDelete: postId => db.run('DELETE FROM post_i18n WHERE post_id = ?', Number(postId)),
    postI18nCounts() {
      const out = {};
      db.all('SELECT lang, status, COUNT(*) AS n FROM post_i18n GROUP BY lang, status').forEach(r => { (out[r.lang] = out[r.lang] || {})[r.status] = Number(r.n); });
      return out;
    },
    /* Every live post with its translations' state, for the worker and the screen. */
    postsForI18n: () => db.all('SELECT id, slug, title, excerpt, meta_title, meta_desc, body, status, updated_at, modified_at FROM posts WHERE status = ?', 'published'),

    /* ---- traffic ---- */
    hit(h) {
      db.run(`INSERT INTO hits (day, ts, path, kind, source, site, campaign, medium, device, bot, visitor, country)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        h.day, h.ts, h.path, h.kind, h.source || '', h.site || '', h.campaign || '',
        h.medium || '', h.device || '', h.bot || '', h.visitor || '', h.country || '');
    },
    /* Patch 275: `kinds` reads only those rows (the index is on day, kind). */
    hitsSince: (day, kinds) => {
      const ks = Array.isArray(kinds) && kinds.length ? kinds : null;
      if (db.kind === 'sqlite') {
        return ks ? db.all('SELECT * FROM hits WHERE day >= ? AND kind IN (' + ks.map(() => '?').join(',') + ') ORDER BY id', day, ...ks)
          : db.all('SELECT * FROM hits WHERE day >= ? ORDER BY id', day);
      }
      return db.all('SELECT * FROM hits WHERE id > ?', 0).filter(h => h.day >= day && (!ks || ks.includes(h.kind)));
    },
    /* Patch 307: the visits a slice of the table at a time (server/hitscan.js),
       so the Traffic and Marketing screens do not hold the server while they
       count. hitsSpan: the first and last row on or after `day` (null on the
       JSON driver). hitsSlice: the rows with from <= id < to — read by the
       row number, not the (day, kind) index, so a slice is never more than
       its own width of rows and comes back already in order. */
    hitsSpan: day => {
      if (db.kind !== 'sqlite') return null;
      return db.one('SELECT MIN(id) AS a, MAX(id) AS b FROM hits WHERE day >= ?', day) || { a: null, b: null };
    },
    hitsSlice: (from, to, day, kinds, lite) => {
      const ks = Array.isArray(kinds) && kinds.length ? kinds : null;
      return db.all('SELECT ' + (lite ? 'id, day, kind, visitor' : '*') + ' FROM hits NOT INDEXED WHERE id >= ? AND id < ? AND day >= ?'
        + (ks ? ' AND kind IN (' + ks.map(() => '?').join(',') + ')' : '') + ' ORDER BY id', Number(from), Number(to), day, ...(ks || []));
    },
    /* Patch 309: the Finance tables, read and written by server/finance.js
       and by nothing else. Only the fin_ tables can be named here, and only
       on the real database (the JSON fallback has no such tables). */
    fin: (() => {
      const only = sql => { if (db.kind !== 'sqlite') throw new Error('Finance needs the SQLite database.'); if (!/\bfin_(batches|lines|links|invoices|bills|seen|customers)\b/.test(sql) || /\b(orders|payments|students|users|sessions)\b/i.test(sql)) throw new Error('Finance reads only its own tables.'); return sql; };
      return { ok: () => db.kind === 'sqlite', all: (sql, ...a) => db.all(only(sql), ...a), one: (sql, ...a) => db.one(only(sql), ...a), run: (sql, ...a) => db.run(only(sql), ...a) };
    })(),
    /* Crawlers per day (patch 275). */
    botDayAdd(day, bot, grp, hits, pages, blocked, last) {
      if (db.kind !== 'sqlite') return;
      db.run(`INSERT INTO bot_days (day, bot, grp, hits, pages, blocked, last) VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(day, bot) DO UPDATE SET hits = hits + excluded.hits, pages = MAX(pages, excluded.pages),
                blocked = blocked + excluded.blocked, last = MAX(last, excluded.last)`,
        day, bot, grp || '', Number(hits) || 0, Number(pages) || 0, Number(blocked) || 0, last || '');
    },
    botPagesAdd(day, counts) {
      if (db.kind !== 'sqlite') return;
      Object.keys(counts || {}).forEach(path => {
        db.run(`INSERT INTO bot_pages (day, path, hits) VALUES (?, ?, ?)
                ON CONFLICT(day, path) DO UPDATE SET hits = hits + excluded.hits`, day, String(path).slice(0, 300), Number(counts[path]) || 0);
      });
    },
    botPagesSince: (day, limit) => db.kind === 'sqlite'
      ? db.all('SELECT day, path, SUM(hits) AS hits FROM bot_pages WHERE day >= ? GROUP BY day, path ORDER BY hits DESC LIMIT ?', day, Number(limit) || 2000) : [],
    botDaysSince: day => db.kind === 'sqlite' ? db.all('SELECT * FROM bot_days WHERE day >= ?', day) : [],
    /* The old one-row-per-crawler-hit rows, folded into bot_days a day at a
       time and deleted in slices, so the server never stops for long. */
    foldOldBotHits(maxRows) {
      if (db.kind !== 'sqlite') return 0;
      const d = db.one("SELECT day FROM hits WHERE kind = 'bot' ORDER BY day LIMIT 1");
      if (!d) return 0;
      const done = db.one('SELECT 1 AS x FROM bot_days WHERE day = ? AND bot = ?', d.day, '~folded');
      if (!done) {
        db.all("SELECT bot, source, COUNT(*) AS n, COUNT(DISTINCT path) AS p, MAX(ts) AS last FROM hits WHERE kind = 'bot' AND day = ? GROUP BY bot, source", d.day)
          .forEach(r => this.botDayAdd(d.day, r.bot, r.source, r.n, r.p, 0, r.last));
        const ap = {};
        db.all("SELECT path, COUNT(*) AS n FROM hits WHERE kind = 'bot' AND source = 'ai' AND day = ? GROUP BY path ORDER BY n DESC LIMIT 500", d.day)
          .forEach(r => { ap[r.path] = r.n; });
        this.botPagesAdd(d.day, ap);
        db.run('INSERT OR IGNORE INTO bot_days (day, bot, grp, hits) VALUES (?, ?, ?, 0)', d.day, '~folded', 'mark');
      }
      const ids = db.all("SELECT id FROM hits WHERE kind = 'bot' AND day = ? LIMIT ?", d.day, Number(maxRows) || 5000).map(r => r.id);
      if (ids.length) db.run('DELETE FROM hits WHERE id IN (' + ids.join(',') + ')');
      return ids.length;
    },
    pruneHits: day => {
      if (db.kind === 'sqlite') {
        /* in slices (patch 275): one DELETE of a million rows holds the server */
        for (let i = 0; i < 40; i++) {
          const ids = db.all('SELECT id FROM hits WHERE day < ? LIMIT 5000', day).map(r => r.id);
          if (!ids.length) break;
          db.run('DELETE FROM hits WHERE id IN (' + ids.join(',') + ')');
        }
        db.run('DELETE FROM bot_days WHERE day < ?', day);
        db.run('DELETE FROM bot_pages WHERE day < ?', day);
        return;
      }
      db.all('SELECT * FROM hits WHERE id > ?', 0).filter(h => h.day < day)
        .forEach(h => db.run('DELETE FROM hits WHERE id = ?', h.id));
    },
  };

  /* patch 265: the translation tables use joins, upserts and LIKE, which the
     JSON fallback driver does not parse. On that driver the site is English
     only and the Languages screen says so (i18nReady). */
  store.i18nReady = db.kind === 'sqlite';
  if (!store.i18nReady) {
    const empty = { i18nSrc: null, i18nLearn: 0, i18nEnsureLang: undefined, i18nPageSeen: undefined, i18nDict: [], i18nPageDict: [],
      i18nPending: [], i18nSave: undefined, i18nUnit: null, i18nSkip: undefined, i18nForget: undefined, i18nCounts: {}, i18nSrcCount: 0,
      i18nList: { total: 0, page: 1, per: 50, rows: [] }, postI18n: null, postI18nAll: [], postI18nByLang: [], postI18nSave: undefined,
      postI18nDelete: undefined, postI18nCounts: {}, postsForI18n: [] };
    Object.keys(empty).forEach(k => { store[k] = () => empty[k]; });
  }

  /* The whole-catalogue counts, remembered until the catalogue changes.
     COUNT(DISTINCT uni_slug) over a million rows is seven hundred
     milliseconds; the sitemap, the /university page, the status line and
     the office screen all ask for it, and it is the same number until
     somebody saves a programme (catVersion moves on every write). */
  const memo = new Map();
  const MEMO_MAX_ROWS = 300;
  ['catalogueStats', 'countUniversities', 'countProgrammes', 'countByCountry', 'uniSlugs', 'fieldCounts', 'filterOptions',
   'rowsForCountryPage', 'filterUniversities', 'countryPageUniversities', 'programmesPage', 'universitiesPage'].forEach(name => {
    const fn = store[name];
    store[name] = (...a) => {
      const k = catVersion + '|' + name + '|' + JSON.stringify(a);
      if (memo.has(k)) return memo.get(k);
      if (memo.size > 200) memo.clear();
      const v = fn.apply(store, a);
      /* Patch 179 (memory): only small answers are remembered — counts,
         slugs, a screen's page of rows. A 2,000-row page, or the 12,000 rows
         of a country page, kept 200 deep was the memory that restarted the
         site on 31 Oct (70,000 programmes, 512 MB). Big answers are read
         again when asked for, which the indexes make quick. */
      /* 3 Nov: the rows INSIDE the answer count too. filterUniversities
         answered sixty groups each carrying a university's every row —
         sixty "rows" by this measure, 14,000 in truth, 36 MB a filter —
         and eight filters on the UK page were the heap. */
      const size = Array.isArray(v)
        ? v.reduce((n, x) => n + 1 + (x && Array.isArray(x.rows) ? x.rows.length : 0), 0)
        : (v && Array.isArray(v.rows) ? v.rows.length : 0);
      if (size <= MEMO_MAX_ROWS) memo.set(k, v);
      return v;
    };
  });

  /*
   * 8 Oct (F1): ORDERS THAT BELONG TO A MEMBER OF STAFF.
   *
   * The checkout attached an order to whoever was signed in, so a partner,
   * an administrator and a counsellor placing test orders from the public
   * site each ended up with the order on their own account — GLV-6238 on a
   * partner, four on the admin, one on Kavya. An order's student_id is a
   * STUDENT's id and nothing else; the order route now keeps that rule, and
   * this puts right the rows written before it did.
   *
   * By the buyer's email: an existing student on that address takes the
   * order; otherwise a student account is made from the buyer details, with
   * a password nobody knows and the must-change flag set, the way imports
   * arrive — no email goes out from a start-up repair. If the email itself is
   * a staff address there is no student to make, so the order is detached
   * (student_id NULL — a guest order) rather than left on a staff account.
   * Idempotent: on the second start nothing matches.
   */
  try {
    const people = new Map(db.all('SELECT * FROM students WHERE id > ?', 0).map(p => [Number(p.id), p]));
    const bad = db.all('SELECT * FROM orders WHERE id > ?', 0).filter(o => {
      if (o.student_id == null) return false;
      const who = people.get(Number(o.student_id));
      return !!who && who.role !== 'student';
    });
    bad.forEach(o => {
      const email = String(o.email || '').trim().toLowerCase();
      const was = people.get(Number(o.student_id));
      let target = email ? store.studentByEmail(email) : null;
      let made = false;
      if (target && target.role !== 'student') target = null;
      if (!target && email && !store.studentByEmail(email)) {
        const crypto = require('crypto');
        const salt = crypto.randomBytes(16).toString('hex');
        const hash = crypto.scryptSync(crypto.randomBytes(24).toString('hex'), salt, 64,
          { N: 16384, r: 8, p: 1 }).toString('hex');
        target = store.createStudent(email, String(o.name || email).slice(0, 120),
          String(o.phone || '').slice(0, 30), hash, salt, 'student');
        store.setMustChange(target.id, true);
        people.set(Number(target.id), target);
        made = true;
      }
      store.setOrderStudent(o.reference, target ? target.id : null);
      store.log('system', 'order relinked to a student',
        o.reference + ': was on ' + (was ? was.role + ' ' + (was.email || was.id) : '#' + o.student_id)
        + ' → ' + (target ? (made ? 'new student ' : 'student ') + target.email : 'no student (' + (email || 'no email') + ' is a staff address)'));
    });
  } catch (e) { /* an old database with no orders table */ }

  /* ADM-07: leads written before destinations were stored as codes —
     "Germany", "🇩🇪 Germany" — are put right once, at start. Idempotent. */
  try {
    db.all('SELECT id, destination FROM enquiries WHERE id > ?', 0).forEach(r => {
      const was = String(r.destination || '');
      const code = destCode(was);
      if (code !== was) db.run('UPDATE enquiries SET destination = ? WHERE id = ?', code, Number(r.id));
    });
  } catch (e) { /* an old database with no enquiries table */ }
  stampStore = store;
  return store;
}

module.exports = { open, CONTACT_KINDS, destCode, slotStatus, openFile, isNoEmail, NO_EMAIL_DOMAIN };
