'use strict';
/*
 * Patch 360: the words in an uploaded letter, as paragraphs.
 *
 *   paragraphs(name, buffer) → { paras: [string], pages, words } or { unreadable: true }
 *
 * A .docx is a zip; its text is word/document.xml, one <w:p> per paragraph
 * and the words in <w:t>. A PDF written as text is read by pdftext.js and its
 * lines are joined into paragraphs where the gap between lines is wider than
 * usual. An old .doc, a scan (a PDF of pictures) or anything that cannot be
 * read gives { unreadable: true } — never a guess. No package is needed.
 */
const zlib = require('zlib');
const PDF = require('./pdftext');

const MAX_PARAS = 400, MAX_CHARS = 60000;

/* -------------------------------------------------------------- a zip */
function zipEntry(buf, want) {
  /* The end of central directory record, searched from the back. */
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    if (name === want) {
      if (buf.readUInt32LE(local) !== 0x04034b50) return null;
      const lnl = buf.readUInt16LE(local + 26), lxl = buf.readUInt16LE(local + 28);
      const start = local + 30 + lnl + lxl;
      const data = buf.slice(start, start + csize);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: 20 * 1024 * 1024 });
      return null;
    }
    p += 46 + nlen + xlen + clen;
  }
  return null;
}
const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, '&');

function docxParas(buf) {
  const xml = zipEntry(buf, 'word/document.xml');
  if (!xml) return null;
  /* A real letter's document.xml is a few hundred KB; anything far bigger
     is not read (and cannot keep the server busy). */
  if (xml.length > 5 * 1024 * 1024) return null;
  const s = xml.toString('utf8');
  const body = s.slice(Math.max(0, s.indexOf('<w:body')));
  const out = [];
  /* One pass, split on the closing tag: linear however the file is made. */
  const parts = body.split('</w:p>');
  for (let k = 0; k < parts.length - 1 && out.length < MAX_PARAS; k++) {
    const seg = parts[k];
    const at = Math.max(seg.lastIndexOf('<w:p>'), seg.lastIndexOf('<w:p '));
    if (at < 0) continue;
    const p = seg.slice(at);
    let t = '';
    const tRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g;
    let x;
    while ((x = tRe.exec(p))) t += x[1] != null ? unxml(x[1]) : ' ';
    t = t.replace(/\s+/g, ' ').trim();
    if (t) out.push(t);
  }
  return out;
}

function pdfParas(buf) {
  let pages;
  try { pages = PDF.read(buf); } catch (e) { return null; }
  if (!pages || !pages.length) return null;
  const out = [];
  let cur = '';
  pages.forEach(pg => {
    const lines = (pg.lines || []).map(l => ({ y: l.y, text: (l.items || []).map(i => i.text).join(' ').replace(/\s+/g, ' ').trim() })).filter(l => l.text);
    const gaps = [];
    for (let i = 1; i < lines.length; i++) gaps.push(Math.abs(lines[i - 1].y - lines[i].y));
    const sorted = gaps.slice().sort((a, b) => a - b);
    const usual = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    lines.forEach((l, i) => {
      const gap = i ? Math.abs(lines[i - 1].y - l.y) : 0;
      if (i && usual && gap > usual * 1.45) { if (cur) out.push(cur); cur = ''; }
      cur = cur ? (cur.endsWith('-') ? cur.slice(0, -1) + l.text : cur + ' ' + l.text) : l.text;
    });
    if (cur) { out.push(cur); cur = ''; }
  });
  return { paras: out.slice(0, MAX_PARAS), pages: pages.length };
}

function paragraphs(name, buf) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  let paras = null, pages = 0;
  try {
    if (ext === 'docx') paras = docxParas(buf);
    else if (ext === 'pdf') { const r = pdfParas(buf); if (r) { paras = r.paras; pages = r.pages; } }
  } catch (e) { paras = null; }
  if (!paras || !paras.join('').trim()) return { unreadable: true };
  let total = 0;
  const kept = [];
  for (const p of paras) { if (total + p.length > MAX_CHARS) break; kept.push(p); total += p.length; }
  const words = kept.join(' ').split(/\s+/).filter(w => /[A-Za-z0-9À-ɏ]/.test(w)).length;
  return { paras: kept, pages: pages || Math.max(1, Math.ceil(words / 500)), words, pagesExact: !!pages };
}

module.exports = { paragraphs, zipEntry };
