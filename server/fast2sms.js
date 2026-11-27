'use strict';
/*
 * Patch 332: WHATSAPP THROUGH FAST2SMS (coexistence).
 *
 * Owner, 27 Nov: the business number +91 70933 14089 stays in the WhatsApp
 * Business app — the team assigns chats, labels them, runs Meta ads to it —
 * and the website must still see every message, so each new person becomes
 * a lead. Meta only lets an app number onto the API through a provider
 * ("coexistence"); Fast2SMS does it with no monthly fee.
 *
 * Fast2SMS posts each received message to an address of ours, as JSON in a
 * shape we give it (a "payload template" with {{variables}}). It signs
 * nothing: its only proof is a fixed 40-character `webhook_secret_key`
 * header, set up in its old panel. So the address carries a long random key
 * of OUR OWN as well, and when the header secret is typed on the card it is
 * checked too. Either one wrong: refused.
 *
 * Replies typed on the website go back through Fast2SMS's session-message
 * API when its API key is on the card; otherwise the team answers from the
 * WhatsApp app, as now.
 */
const https = require('https');
const http = require('http');
const crypto = require('crypto');

/* What to paste into Fast2SMS → Webhooks → payload template. */
const TEMPLATE = '{"webhook_type":"{{webhook_type}}","from":"{{from}}","message_type":"{{message_type}}",'
  + '"body":"{{body}}","caption":"{{caption}}","media_url":"{{media_url}}","message_id":"{{message_id}}",'
  + '"phone_number_id":"{{phone_number_id}}","display_phone_number":"{{display_phone_number}}","timestamp":"{{timestamp}}"}';
const FIELDS = ['webhook_type', 'from', 'message_type', 'body', 'caption', 'media_url', 'message_id', 'phone_number_id', 'display_phone_number', 'timestamp', 'status'];

const newKey = () => crypto.randomBytes(20).toString('hex');
function same(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

/* A template filled in by plain text substitution is not always valid JSON
   (a student's message with a quote or a line break in it). Parsed properly
   when it is; field by field when it is not. */
function readBody(raw, type) {
  const s = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw || '');
  if (/x-www-form-urlencoded/i.test(String(type || ''))) {
    const o = {}; new URLSearchParams(s).forEach((v, k) => { o[k] = v; }); return o;
  }
  try { const j = JSON.parse(s); if (j && typeof j === 'object') return Array.isArray(j) ? j[0] || {} : j; } catch (e) { /* below */ }
  const o = {};
  FIELDS.forEach((k, i) => {
    const after = FIELDS.slice(i + 1).map(n => '"' + n + '"').join('|');
    const re = new RegExp('"' + k + '"\\s*:\\s*"([\\s\\S]*?)"\\s*(?:,\\s*(?:' + (after || '"__none__"') + ')\\s*:|\\}\\s*$)');
    const m = re.exec(s);
    if (m) o[k] = m[1];
  });
  return o;
}

const KIND_SAID = { image: 'a photo', video: 'a video', audio: 'a voice note', voice: 'a voice note', document: 'a document', sticker: 'a sticker', location: 'a location', contacts: 'a contact', reaction: 'a reaction' };
/** → [{ id, from, name, text, at, numberId, display }] for messages received; [] for anything else. */
function parse(o) {
  const b = o || {};
  const kind = String(b.webhook_type || '').toLowerCase();
  if (kind && !/incoming|received|message_received|inbound/.test(kind)) return [];
  if (b.status && !b.body && !b.media_url) return [];
  const from = String(b.from || '').replace(/\D+/g, '');
  if (from.length < 8) return [];
  const mt = String(b.message_type || 'text').toLowerCase();
  let text = String(b.body || '').trim();
  if (!text || /^\{\{.*\}\}$/.test(text)) text = '';
  const cap = String(b.caption || '').trim();
  if (mt !== 'text' && mt !== 'button' && mt !== 'interactive') {
    text = '[' + (KIND_SAID[mt] || mt) + ']' + (cap && !/^\{\{/.test(cap) ? ' ' + cap : text ? ' ' + text : '')
      + (b.media_url && !/^\{\{/.test(String(b.media_url)) ? ' ' + String(b.media_url) : '');
  }
  if (!text) return [];
  const ts = Number(b.timestamp);
  return [{ id: String(b.message_id || ''), from, name: '', text: text.slice(0, 2000),
    at: ts > 1e9 ? new Date((ts < 1e12 ? ts * 1000 : ts)).toISOString() : new Date().toISOString(),
    numberId: String(b.phone_number_id || '').replace(/\D+/g, ''), display: String(b.display_phone_number || '').replace(/[^\d+ ]/g, '') }];
}

/** Send a reply in the 24-hour window. → { ok, error? } */
function send(cfg, to, text) {
  return new Promise(resolve => {
    if (!cfg || !cfg.apiKey || !cfg.numberId) return resolve({ ok: false, error: 'no Fast2SMS API key on the card' });
    const host = String(cfg.host || 'https://www.fast2sms.com').replace(/\/+$/, '');
    const u = new URL(host + '/dev/whatsapp-session?phone_number_id=' + encodeURIComponent(cfg.numberId) + '&to=' + encodeURIComponent(String(to).replace(/\D+/g, '')));
    const data = JSON.stringify({ type: 'text', text: String(text).slice(0, 4000) });
    const req = (u.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(u.hostname) ? http : https).request({
      hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: 'POST', timeout: 10000,
      headers: { Authorization: cfg.apiKey, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, res => {
      let out = ''; res.on('data', c => { out += c; });
      res.on('end', () => {
        let j = {}; try { j = JSON.parse(out || '{}'); } catch (e) { j = {}; }
        const ok = res.statusCode >= 200 && res.statusCode < 300 && !/fail|error/i.test(String(j.status || '')) && j.return !== false;
        resolve(ok ? { ok: true } : { ok: false, error: (j.message || j.status || ('HTTP ' + res.statusCode)) + '' });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', e => resolve({ ok: false, error: e.message }));
    req.end(data);
  });
}

module.exports = { TEMPLATE, newKey, same, readBody, parse, send };
