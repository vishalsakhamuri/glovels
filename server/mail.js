'use strict';
/**
 * Mail.
 *
 * Two drivers behind one `send()`:
 *
 *   outbox  The default. Every message is written to `data/outbox/` as a real
 *           .eml file you can double-click and read. Nothing leaves the
 *           machine. This is not a stub — it is the same message, addressed and
 *           encoded the same way, so what you read locally is what arrives.
 *
 *   smtp    Used the moment `mail.env` has a password in it. A small SMTP
 *           client, written here rather than pulled in, because a mail library
 *           is a large dependency for what is a dozen commands over a socket.
 *
 * one.com allows `mailout.one.com` only from sites hosted on their servers, so
 * on a laptop the smtp driver will be refused. That is expected, and why outbox
 * is the default rather than an afterthought.
 *
 * Nothing in here throws into a request handler. A student's sign-up must not
 * fail because a mail server was slow.
 */

const fs = require('fs');
const path = require('path');
const net = require('net');
const tls = require('tls');
const https = require('https');
const crypto = require('crypto');

/* ------------------------------------------------------------------ config */

/*
 * The settings the mailer needs, from wherever they were put.
 *
 * This read a FILE and nothing else, while DEPLOY.md said "create mail.env, or
 * set the same names as environment variables". The documentation promised
 * something the code did not do, and the failure is silent by design: mail is
 * never allowed to fail a request, so an unconfigured mailer writes .eml files
 * to disk and reports success. Everything looked fine and nothing was
 * delivered — password resets, receipts, the sign-in details a ₹99 buyer needs.
 *
 * On a hosted deployment there is no file. There is an Environment tab, which
 * is the right place for a password: nothing on disk, nothing in a repository.
 * So the environment is read too, and it WINS over the file — the file is a
 * developer's convenience on a laptop, the environment is what the deployment
 * was actually configured with.
 */
const MAIL_KEYS = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS',
  'MAIL_FROM', 'MAIL_TO', 'MAIL_PROVIDER', 'MAIL_API_KEY'];

/* The three without which nothing can be sent. The port is not one of them —
   it defaults to 587 — and naming it as missing would send somebody looking
   for a setting they do not need. */
const REQUIRED = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'];

function readEnv(file, env) {
  const cfg = {};
  try {
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach(line => {
      const t = line.trim();
      if (!t || t.startsWith('#')) return;
      const i = t.indexOf('=');
      if (i > 0) cfg[t.slice(0, i).trim()] = t.slice(i + 1).trim();
    });
  } catch (e) { /* no file: the environment, or outbox mode */ }

  const from = env || process.env;
  MAIL_KEYS.forEach(k => {
    const v = String(from[k] == null ? '' : from[k]).trim();
    /* An empty variable is not a setting. Hosting panels create blank ones by
       accident, and a blank SMTP_HOST that overrode a working file would be a
       nasty way to turn the mail off. */
    if (v) cfg[k] = v;
  });
  /* Round 176 (go-live): BREVO_API_KEY alone is enough — the provider is
     implied by the name. MAIL_PROVIDER + MAIL_API_KEY, when set, win. */
  const brevo = String(from.BREVO_API_KEY == null ? '' : from.BREVO_API_KEY).trim();
  if (brevo && !cfg.MAIL_API_KEY) { cfg.MAIL_PROVIDER = 'brevo'; cfg.MAIL_API_KEY = brevo; }
  const brevoFrom = String(from.BREVO_FROM == null ? '' : from.BREVO_FROM).trim();
  if (brevoFrom && !cfg.MAIL_FROM) cfg.MAIL_FROM = brevoFrom;
  return cfg;
}

/* ----------------------------------------------------------- MIME encoding */

/* Anything outside ASCII in a header — a rupee sign, a name with an accent —
   has to be encoded or it arrives as mojibake. */
const encodeHeader = s =>
  /^[\x20-\x7e]*$/.test(s) ? s
    : '=?UTF-8?B?' + Buffer.from(String(s), 'utf8').toString('base64') + '?=';

/* Quoted-printable, so a plain-text body survives every mail server on the way
   and long lines are not silently wrapped mid-word. */
function quotedPrintable(text) {
  const out = [];
  for (const rawLine of String(text).replace(/\r\n/g, '\n').split('\n')) {
    let line = '';
    for (const ch of rawLine) {
      const bytes = Buffer.from(ch, 'utf8');
      let piece = '';
      if (bytes.length === 1 && ch !== '=' && bytes[0] >= 32 && bytes[0] <= 126) piece = ch;
      else piece = [...bytes].map(b => '=' + b.toString(16).toUpperCase().padStart(2, '0')).join('');
      if (line.length + piece.length > 73) { out.push(line + '='); line = ''; }
      line += piece;
    }
    // a trailing space would be stripped in transit, so encode it
    out.push(line.replace(/ $/, '=20'));
  }
  return out.join('\r\n');
}

/* A header is one line. An address with a line break in it — from a form,
   say — would end the header and start writing its own: a Bcc to a thousand
   people, a different subject. Nothing that validates addresses today lets a
   line break through; this is so that nothing tomorrow can either. */
const oneLine = v => String(v == null ? '' : v).replace(/[\r\n\0]+/g, ' ').trim();

function buildMessage({ from, to, replyTo, subject, text, html, messageId, date }) {
  const boundary = 'glv-' + crypto.randomBytes(12).toString('hex');
  const head = [
    'From: ' + oneLine(from),
    'To: ' + oneLine(to),
    replyTo ? 'Reply-To: ' + oneLine(replyTo) : null,
    'Subject: ' + encodeHeader(subject),
    'Date: ' + date,
    'Message-ID: ' + messageId,
    'MIME-Version: 1.0',
  ].filter(Boolean);

  if (!html) {
    return head.concat([
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: quoted-printable',
      '', quotedPrintable(text),
    ]).join('\r\n');
  }
  return head.concat([
    'Content-Type: multipart/alternative; boundary="' + boundary + '"',
    '',
    '--' + boundary,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: quoted-printable',
    '', quotedPrintable(text), '',
    '--' + boundary,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: quoted-printable',
    '', quotedPrintable(html), '',
    '--' + boundary + '--', '',
  ]).join('\r\n');
}

/* -------------------------------------------------------------- SMTP client */

/*
 * What actually went wrong, in words.
 *
 * "The mail server refused it: no reason given" was this file's own doing.
 * Node wraps a failed connection to a host that has several addresses — every
 * real mail server does — in an AggregateError whose OWN message is the empty
 * string; the reasons sit in `.errors`. Reading `e.message` gets nothing, and
 * an empty reason is worse than a technical one: it says something is broken
 * and nothing about what.
 */
function describe(e) {
  if (!e) return 'no reason given';
  const parts = [];
  if (e.message) parts.push(e.message);
  if (Array.isArray(e.errors) && e.errors.length) {
    parts.push(e.errors
      .map(x => (x && (x.message || x.code)) || String(x))
      .filter(Boolean).join('; '));
  }
  if (!parts.length && e.code) parts.push(e.code);
  return parts.join(' \u2014 ') || String(e) || 'no reason given';
}

/* Where the conversation had got to when it died. A mail server that closes
   the connection at hello is blocking this machine; one that closes after AUTH
   is rejecting the password. Same silence, opposite fixes. */
const STAGE_NAME = [
  'connecting', 'the greeting', 'STARTTLS', 'the encrypted greeting',
  'AUTH LOGIN', 'the username', 'the password', 'the sender address',
  'the recipient address', 'DATA', 'the message body',
];

function smtpSend({ host, port, user, pass, envelopeFrom, recipients, message, timeoutMs = 20000 }) {
  return new Promise((resolve, reject) => {
    const secure = Number(port) === 465;
    let socket = secure
      ? tls.connect({ host, port: Number(port), servername: host })
      : net.connect({ host, port: Number(port) });

    let buf = '';
    let stage = 0;
    let done = false;
    const finish = (err, info) => {
      if (done) return;
      done = true;
      try { socket.end(); } catch (e) {}
      err ? reject(err) : resolve(info);
    };

    const where = () => STAGE_NAME[stage] || ('step ' + stage);

    const timer = setTimeout(
      () => finish(new Error('the mail server stopped answering at ' + where()
        + ' (waited ' + Math.round(timeoutMs / 1000) + ' seconds)')), timeoutMs);
    socket.setTimeout(timeoutMs);
    socket.on('error', e => {
      clearTimeout(timer);
      finish(new Error(describe(e) + ' (at ' + where() + ')'));
    });
    socket.on('timeout', () => {
      clearTimeout(timer);
      finish(new Error('the mail server stopped answering at ' + where()));
    });
    /* A server that blocks by IP address often accepts the connection and then
       drops it without saying anything at all. Without this the promise waited
       out the full timeout and reported nothing useful. */
    socket.on('close', () => {
      clearTimeout(timer);
      finish(new Error('the mail server closed the connection at ' + where()
        + ' without giving a reason'));
    });

    const say = line => socket.write(line + '\r\n');

    /* The conversation, in order. Each step waits for a 2xx/3xx before the next
       — an SMTP server that is unhappy says so, and pipelining past it turns one
       clear error into a confusing one. */
    const steps = [
      () => say('EHLO glovels.local'),
      () => (secure ? next() : say('STARTTLS')),
      () => {
        if (secure) return next();
        socket.removeAllListeners('data');
        socket = tls.connect({ socket, servername: host }, () => { stage = 2; say('EHLO glovels.local'); });
        socket.on('error', e => finish(e));
        socket.on('data', onData);
      },
      () => say('AUTH LOGIN'),
      () => say(Buffer.from(user, 'utf8').toString('base64')),
      () => say(Buffer.from(pass, 'utf8').toString('base64')),
      () => say('MAIL FROM:<' + envelopeFrom + '>'),
      () => say('RCPT TO:<' + recipients[0] + '>'),
      () => say('DATA'),
      () => {
        // a lone "." ends DATA, so any line that is just "." must be escaped
        socket.write(message.replace(/\r\n\./g, '\r\n..') + '\r\n.\r\n');
      },
      () => { clearTimeout(timer); finish(null, { ok: true }); },
    ];

    const next = () => { stage++; if (steps[stage]) steps[stage](); };

    function onData(chunk) {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) !== -1) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (/^\d{3}-/.test(line)) continue;              // multi-line reply, wait for the last
        const code = Number(line.slice(0, 3));
        if (code >= 400) { clearTimeout(timer); return finish(new Error('SMTP ' + line)); }
        next();
      }
    }

    socket.on('data', onData);
  });
}

/* --------------------------------------------------------- the other door
 *
 * Render's free plan blocks outbound traffic to ports 25, 465 and 587 — every
 * SMTP port there is — so on that plan no mail server setting can ever work,
 * whoever the provider is. The symptom is twenty seconds of silence at connect,
 * because the packets never leave the machine.
 *
 * Port 443 is not blocked and never will be: it is how the site is served. So
 * the same email goes through the provider's ordinary HTTP API instead. Two are
 * supported because they are the two with usable free tiers, and both are a
 * single POST with a JSON body — no dependency, no SDK.
 *
 * This is the better transport anyway. A transactional provider handles
 * bounces, complaints and reputation; a mailbox at a domain host does not.
 */
function postJson({ url, headers, body, timeoutMs = 20000 }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const req = https.request({
      method: 'POST',
      hostname: u.hostname,
      path: u.pathname + u.search,
      headers: Object.assign({
        'Content-Type': 'application/json',
        'Content-Length': payload.length,
      }, headers),
      timeout: timeoutMs,
    }, res => {
      let text = '';
      res.on('data', c => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('timeout', () => { req.destroy(new Error('the provider did not answer in time')); });
    req.on('error', reject);
    req.end(payload);
  });
}

/* What the provider said, when it said no. Their bodies are JSON with the
   reason in one of three places depending on which one it is. */
function apiReason(text) {
  try {
    const j = JSON.parse(text);
    return j.message || j.error || (j.errors && JSON.stringify(j.errors)) || text;
  } catch (e) { return String(text || '').slice(0, 300); }
}

const PROVIDERS = {
  brevo: {
    label: 'Brevo',
    async send({ key, from, fromName, to, subject, text, html, replyTo }) {
      const r = await postJson({
        url: 'https://api.brevo.com/v3/smtp/email',
        headers: { 'api-key': key, accept: 'application/json' },
        body: Object.assign({
          sender: { email: from, name: fromName || undefined },
          to: [{ email: to }],
          subject,
          textContent: text || undefined,
          htmlContent: html || undefined,
        }, replyTo ? { replyTo: { email: replyTo } } : {}),
      });
      if (r.status >= 200 && r.status < 300) return { ok: true };
      return { ok: false, error: 'Brevo said ' + r.status + ': ' + apiReason(r.text) };
    },
  },
  resend: {
    label: 'Resend',
    async send({ key, from, fromName, to, subject, text, html, replyTo }) {
      const r = await postJson({
        url: 'https://api.resend.com/emails',
        headers: { Authorization: 'Bearer ' + key },
        body: Object.assign({
          from: fromName ? fromName + ' <' + from + '>' : from,
          to: [to],
          subject,
          text: text || undefined,
          html: html || undefined,
        }, replyTo ? { reply_to: replyTo } : {}),
      });
      if (r.status >= 200 && r.status < 300) return { ok: true };
      return { ok: false, error: 'Resend said ' + r.status + ': ' + apiReason(r.text) };
    },
  },
};

/* ------------------------------------------------------------------ facade */

/*
 * The settings an administrator typed into the site, as SMTP_ keys.
 *
 * Blank fields are dropped rather than stored as empty strings, so a half
 * filled form falls back to whatever the environment or the file had instead
 * of switching the mail off.
 */
function fromOffice(saved) {
  const out = {};
  if (!saved || typeof saved !== 'object') return out;
  const put = (k, v) => {
    const t = String(v == null ? '' : v).trim();
    if (t) out[k] = t;
  };
  put('MAIL_PROVIDER', saved.provider);
  put('MAIL_API_KEY', saved.apiKey);
  put('SMTP_HOST', saved.host);
  put('SMTP_PORT', saved.port);
  put('SMTP_USER', saved.user);
  put('SMTP_PASS', saved.pass);
  put('MAIL_FROM', saved.from);
  put('MAIL_TO', saved.office);
  return out;
}

/**
 * The mailer.
 *
 * `stored` is a function returning what an administrator saved on the Email
 * screen, and it is called on every send rather than once at start-up — so a
 * corrected password works on the next message instead of after a redeploy.
 * That is the whole point of the screen: this office should not have to open a
 * hosting dashboard and wait for a restart to fix a typo.
 *
 * Three layers, and the later ones win: the mail.env file (a developer's
 * laptop), the environment (how a deployment is configured), then the office's
 * own settings (the most recent deliberate act, and the only one anybody can
 * see from inside the site).
 */
function open({ dir, configFile, siteUrl, env, stored }) {
  const base = readEnv(configFile, env);
  const outbox = path.join(dir, 'outbox');
  fs.mkdirSync(outbox, { recursive: true });

  /* Which layer supplied the server we are pointing at, so the screen can say
     where the setting in force came from — otherwise an office that saved one
     thing while the environment says another has no way to tell which is
     winning. */
  const office = () => { try { return fromOffice(stored ? stored() : null); } catch (e) { return {}; } };
  const cfgNow = () => Object.assign({}, base, office());
  const sourceNow = () => {
    const o = office();
    if (o.MAIL_API_KEY || o.SMTP_HOST) return 'office';
    const e = (env || process.env) || {};
    if (e.MAIL_API_KEY || e.BREVO_API_KEY || e.SMTP_HOST) return 'environment';
    if (base.MAIL_API_KEY || base.SMTP_HOST) return 'file';
    return 'none';
  };

  /* Three ways this can be set up, in order of preference:
       api      a provider over HTTPS — works anywhere, including hosts that
                block every SMTP port, which the free plan of this one does
       smtp     a mail server the old way
       outbox   nothing configured; messages are written to disk and delivered
                to nobody, which must be said out loud rather than assumed */
  const apiOf = c => {
    const name = String(c.MAIL_PROVIDER || '').trim().toLowerCase();
    return PROVIDERS[name] && c.MAIL_API_KEY ? name : '';
  };
  const usableOf = c => !!(apiOf(c) || (c.SMTP_HOST && c.SMTP_USER && c.SMTP_PASS));
  const modeOf = c => (apiOf(c) ? 'api' : (c.SMTP_HOST && c.SMTP_USER && c.SMTP_PASS ? 'smtp' : 'outbox'));
  const fromOf = c => c.MAIL_FROM || 'Glovels <website@glovels.com>';
  const officeOf = c => c.MAIL_TO || 'info@glovels.com';

  const sent = [];

  async function send({ to, subject, text, html, replyTo }) {
    /* Patch 351: some addresses are never written to — a student the office
       added for an agency ("Glovels does not email this student"), and the
       no-email stand-in. Asked here, where every message passes, so no
       sender — a reply, a reminder, a digest, a reset — can forget to ask.
       Nothing is written to the outbox either: it was never sent. */
    try {
      const why = typeof self.blocked === 'function' ? self.blocked(to) : '';
      if (why || /\.invalid>?\s*$/i.test(String(to || '').trim())) {
        sent.push({ to, subject, at: new Date().toISOString(), mode: 'suppressed' });
        if (sent.length > 200) sent.shift();
        console.log(`  mail ✗ ${to}  "${subject}"  (not sent: ${why || 'no address'})`);
        return { ok: false, mode: 'suppressed', suppressed: true, why: why || 'no address' };
      }
    } catch (e) { /* a broken check must not stop the office's mail */ }
    /* patch 265: a student who reads the site in another language gets the
       email in it. The server sets `localize` once the dictionary is open;
       anything it cannot translate yet goes out in English. */
    if (typeof self.localize === 'function') {
      try {
        const t = self.localize({ to, subject, text, html });
        if (t) { subject = t.subject || subject; text = t.text || text; if (html && t.html) html = t.html; }
      } catch (e) { /* English, then */ }
    }
    /* Read every time. A password corrected two minutes ago must be the one
       used now. */
    const cfg = cfgNow();
    const mode = modeOf(cfg);
    const usable = mode !== 'outbox';
    const FROM = fromOf(cfg);
    const fromAddress = (/<([^>]+)>/.exec(FROM) || [null, FROM])[1];
    const fromName = (/^\s*([^<]+?)\s*</.exec(FROM) || [null, ''])[1];

    const stamp = new Date();
    const message = buildMessage({
      from: FROM,
      to,
      replyTo,
      subject,
      text,
      html,
      date: stamp.toUTCString(),
      messageId: '<' + crypto.randomBytes(12).toString('hex') + '@glovels.com>',
    });

    const record = { to, subject, at: stamp.toISOString(), mode };
    sent.push(record);
    if (sent.length > 200) sent.shift();

    /* Always write the copy first. If SMTP then fails, the message still exists
       on disk and can be re-sent or read — losing it because a server was down
       is the one outcome that is not recoverable. */
    const safe = String(to).replace(/[^a-z0-9@._-]/gi, '_');
    const file = path.join(outbox,
      stamp.toISOString().replace(/[:.]/g, '-') + '__' + safe + '.eml');
    try { fs.writeFileSync(file, message); } catch (e) { /* disk full: still try to send */ }

    if (!usable) {
      console.log(`  mail → ${to}  "${subject}"  (written to ${path.relative(process.cwd(), file)})`);
      return { ok: true, mode: 'outbox', file };
    }

    /* Over HTTPS, where SMTP cannot go. */
    if (mode === 'api') {
      const which = apiOf(cfg);
      try {
        const out = await PROVIDERS[which].send({
          key: cfg.MAIL_API_KEY, from: fromAddress, fromName,
          to, subject, text, html, replyTo,
        });
        if (out.ok) {
          console.log(`  mail → ${to}  "${subject}"  (sent via ${which})`);
          return { ok: true, mode: 'api', provider: which };
        }
        console.error(`  mail ✗ ${to}  "${subject}"  ${out.error}`);
        return { ok: false, mode: 'api', provider: which, error: out.error, file };
      } catch (e) {
        const why = describe(e);
        console.error(`  mail ✗ ${to}  "${subject}"  ${why}`);
        return { ok: false, mode: 'api', provider: which, error: why, file };
      }
    }

    try {
      await smtpSend({
        host: cfg.SMTP_HOST,
        port: cfg.SMTP_PORT || 587,
        user: cfg.SMTP_USER,
        pass: cfg.SMTP_PASS,
        envelopeFrom: fromAddress,
        recipients: [to],
        message,
      });
      console.log(`  mail → ${to}  "${subject}"  (sent)`);
      return { ok: true, mode: 'smtp' };
    } catch (e) {
      /* Never throw into a request handler: a student's sign-up must not fail
         because a mail server was slow. The copy is already on disk. */
      const why = describe(e);
      console.error(`  mail ✗ ${to}  "${subject}"  ${why}  (copy kept at ${path.basename(file)})`);
      return { ok: false, mode: 'smtp', error: why, file };
    }
  }

  /*
   * What the office can be told, without telling it the password.
   *
   * Nobody could answer "is our email working?" from inside the site — the
   * only place it was ever said was one line in the server's start-up log,
   * which means asking whoever has access to the host. That is not a question
   * anybody should have to escalate.
   */
  function status() {
    const cfg = cfgNow();
    const mode = modeOf(cfg);
    const usable = mode !== 'outbox';
    return {
      mode,
      /* Which provider, when it is going over HTTPS. */
      provider: apiOf(cfg),
      providerLabel: apiOf(cfg) ? PROVIDERS[apiOf(cfg)].label : '',
      providers: Object.keys(PROVIDERS).map(k => ({ id: k, label: PROVIDERS[k].label })),
      /* Where the setting in force came from: the office screen, the hosting
         environment, or a file on the server. */
      source: sourceNow(),
      /* What the office has saved, so the form can be filled in — never the
         password, which is stored and used and never handed back. */
      saved: (() => {
        const o = office();
        return {
          host: o.SMTP_HOST || '', port: o.SMTP_PORT || '',
          user: o.SMTP_USER || '', from: o.MAIL_FROM || '',
          office: o.MAIL_TO || '', hasPassword: !!o.SMTP_PASS,
          provider: o.MAIL_PROVIDER || '', hasApiKey: !!o.MAIL_API_KEY,
        };
      })(),
      /* Named, so "sending through which one?" has an answer. Never the user
         or the password. */
      host: mode === 'smtp' ? cfg.SMTP_HOST : '',
      port: mode === 'smtp' ? Number(cfg.SMTP_PORT || 587) : 0,
      /* Which of the three REQUIRED ones is missing, so a half-filled
         configuration says so rather than silently staying in outbox mode.
         SMTP_PORT is not one of them — it defaults to 587. */
      missing: mode === 'api' ? [] : REQUIRED.filter(k => !cfg[k]),
      from: fromOf(cfg),
      office: officeOf(cfg),
      outbox: path.relative(process.cwd(), outbox),
      /* How many are sitting on disk undelivered — the number that says how
         much went nowhere while nobody was looking. */
      waiting: (() => {
        try { return fs.readdirSync(outbox).filter(f => f.endsWith('.eml')).length; }
        catch (e) { return 0; }
      })(),
      recent: sent.slice(-8).reverse(),
    };
  }

  /* `mode`, `from` and `office` are read as properties all over the code base
     and are now settings that can change while the server is running, so they
     are getters rather than values captured at start-up. */
  const self = {
    send, status, siteUrl, localize: null, blocked: null,
    get mode() { return modeOf(cfgNow()); },
    get from() { return fromOf(cfgNow()); },
    get office() { return officeOf(cfgNow()); },
    recent: () => sent.slice(-20).reverse(),
  };
  return self;
}

module.exports = { open, readEnv, describe, buildMessage, quotedPrintable,
  MAIL_KEYS, REQUIRED, PROVIDERS };
