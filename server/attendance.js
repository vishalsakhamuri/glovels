'use strict';
/*
 * Patch 331: COUNSELLORS' CHECK-IN AND CHECK-OUT.
 *
 * Owner, 27 Nov: "for counsellors, check-in and check-out time, and track
 * logging in via phone or desktop, in the office in Madhapur or at home …
 * only for counsellors."
 *
 * What is recorded, and when:
 *   - a CHECK-IN and a CHECK-OUT the counsellor presses themselves: the time,
 *     the device (phone / tablet / desktop, with system and browser), the
 *     network address, and WHERE — at the office or not — worked out from
 *     the phone's or laptop's location read ONCE, at that press, with the
 *     browser's own permission prompt; or, if location is not shared, from
 *     whether the press came from the office network.
 *   - every SIGN-IN: the time, the device and whether it came from the
 *     office network. No location is asked for at sign-in.
 * Nothing is tracked in between. The exact coordinates are not kept — only
 * "at the office" or how far away, in kilometres.
 *
 * IDLE CHECK-OUT (owner, same day: "checkout is automatic when desktop is idle
 * for 10 mins and will ask for check in again"). While checked in, the open
 * page tells the server every couple of minutes that somebody is using it
 * (mouse, keys, touch, scrolling — in any Glovels tab). When ten minutes pass
 * with no use — the page left alone, the laptop shut, the phone locked — the
 * session is closed at the LAST moment of use, marked "idle", and the next
 * time the counsellor opens the site it asks them to check in again.
 *
 * Stored in the content table, one entry per month ("attendance:2026-11"),
 * so it works on both database drivers and needs no new table.
 */
const DAYS = require('./days.js');

const MONTH_KEY = m => 'attendance:' + m;
const OFFICE_KEY = 'attendanceOffice';
const IST = 5.5 * 3600 * 1000;
const dayOf = t => DAYS.istDay(t);
const monthOf = t => dayOf(t).slice(0, 7);
const iso = () => new Date().toISOString();

function deviceOf(ua) {
  const u = String(ua || '');
  const tablet = /iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(u);
  const phone = !tablet && /iPhone|iPod|Android.*Mobile|Mobile Safari|Windows Phone|Opera Mini|IEMobile/i.test(u);
  const kind = tablet ? 'Tablet' : phone ? 'Phone' : 'Desktop';
  const os = /iPhone|iPad|iPod/i.test(u) ? 'iOS' : /Android/i.test(u) ? 'Android' : /Mac OS X|Macintosh/i.test(u) ? 'Mac'
    : /Windows/i.test(u) ? 'Windows' : /CrOS/i.test(u) ? 'ChromeOS' : /Linux/i.test(u) ? 'Linux' : '';
  const browser = /Edg\//.test(u) ? 'Edge' : /OPR\/|Opera/.test(u) ? 'Opera' : /SamsungBrowser/.test(u) ? 'Samsung Internet'
    : /CriOS|Chrome\//.test(u) ? 'Chrome' : /FxiOS|Firefox\//.test(u) ? 'Firefox' : /Safari\//.test(u) ? 'Safari' : '';
  return { kind, os, browser, label: kind + (os || browser ? ' · ' + [os, browser].filter(Boolean).join(' ') : '') };
}

function kmBetween(a, b) {
  const R = 6371, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function office(db) {
  let v = null;
  try { v = db.content(OFFICE_KEY); } catch (e) { v = null; }
  v = v && typeof v === 'object' ? v : {};
  const lat = Number(v.lat), lng = Number(v.lng);
  return {
    name: String(v.name || 'Office (Madhapur)'),
    lat: Number.isFinite(lat) && v.lat !== '' && v.lat != null ? lat : null,
    lng: Number.isFinite(lng) && v.lng !== '' && v.lng != null ? lng : null,
    radius: Math.max(50, Math.min(2000, Number(v.radius) || 200)),
    ips: Array.isArray(v.ips) ? v.ips.map(String).filter(Boolean).slice(0, 10) : [],
    by: String(v.by || ''), at: String(v.at || ''),
  };
}
function setOffice(db, body, who, ipNow) {
  const was = office(db), b = body || {};
  const next = { name: was.name, lat: was.lat, lng: was.lng, radius: was.radius, ips: was.ips.slice() };
  if (b.name != null) next.name = String(b.name).replace(/\s+/g, ' ').trim().slice(0, 80) || 'Office';
  if (b.lat != null && b.lng != null) {
    const lat = Number(b.lat), lng = Number(b.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return { status: 422, error: 'That is not a place on the map.' };
    }
    next.lat = Math.round(lat * 1e6) / 1e6; next.lng = Math.round(lng * 1e6) / 1e6;
  }
  if (b.clearPlace) { next.lat = null; next.lng = null; }
  if (b.radius != null) next.radius = Math.max(50, Math.min(2000, Number(b.radius) || 200));
  if (b.addThisNetwork && ipNow && ipNow !== 'unknown' && !next.ips.includes(ipNow)) next.ips.push(ipNow);
  if (Array.isArray(b.ips)) next.ips = b.ips.map(x => String(x).trim()).filter(x => /^[0-9a-f:.]{3,45}$/i.test(x)).slice(0, 10);
  next.by = String((who && who.name) || ''); next.at = iso();
  db.setContent(OFFICE_KEY, next, next.by);
  return { status: 200, office: office(db) };
}

/** Where a press came from: { place: 'office'|'away'|'unknown', said, km?, how }. */
function placeOf(off, loc, ip) {
  const onNet = !!ip && off.ips.includes(ip);
  const l = loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lng)) ? { lat: Number(loc.lat), lng: Number(loc.lng), acc: Math.max(0, Number(loc.acc) || 0) } : null;
  if (l && off.lat != null) {
    const km = kmBetween(off, l);
    /* A phone's fix inside a building can be off by a hundred metres or so;
       its own stated accuracy (capped) is allowed for before calling it away. */
    const slack = Math.min(l.acc, 300) / 1000;
    if (km <= off.radius / 1000 + slack) return { place: 'office', said: off.name, km: Math.round(km * 1000) / 1000, how: 'location', acc: Math.round(l.acc) };
    return { place: 'away', said: (km < 1 ? Math.round(km * 1000) + ' m' : (Math.round(km * 10) / 10) + ' km') + ' from the office' + (onNet ? ' (but on the office network)' : ''),
      km: Math.round(km * 10) / 10, how: 'location', acc: Math.round(l.acc) };
  }
  if (onNet) return { place: 'office', said: off.name + ' (office network)', how: 'network' };
  if (l) return { place: 'unknown', said: 'Location shared, but the office is not set yet', how: 'location' };
  return { place: 'unknown', said: off.ips.length ? 'Location not shared — not on the office network' : 'Location not shared', how: loc && loc.denied ? 'denied' : 'none' };
}

function monthData(db, month) {
  let v = null;
  try { v = db.content(MONTH_KEY(month)); } catch (e) { v = null; }
  return v && typeof v === 'object' && v.days ? v : { days: {} };
}
function save(db, month, data) { db.setContent(MONTH_KEY(month), data, 'attendance'); }
function personDay(data, day, s) {
  const d = data.days[day] || (data.days[day] = {});
  const p = d[String(s.id)] || (d[String(s.id)] = { name: String(s.name || ''), sessions: [], logins: [] });
  p.name = String(s.name || p.name || '');
  if (!Array.isArray(p.sessions)) p.sessions = [];
  if (!Array.isArray(p.logins)) p.logins = [];
  return p;
}

/** The counsellor's own day. */
function today(db, s, now) {
  const t = now || Date.now(), day = dayOf(t);
  const p = ((monthData(db, monthOf(t)).days[day] || {})[String(s.id)]) || { sessions: [], logins: [] };
  const open = (p.sessions || []).find(x => x.in && !x.out) || null;
  const last = (p.sessions || [])[(p.sessions || []).length - 1];
  return { day, sessions: p.sessions || [], open: !!open, since: open ? open.in.at : null,
    idleOutAt: last && last.out && last.out.auto === 'idle' ? last.out.at : null };
}

/** action 'in' | 'out'. info: { ua, ip, loc } */
function check(db, s, action, info, now) {
  const t = now || Date.now(), day = dayOf(t), month = monthOf(t);
  const data = monthData(db, month);
  const p = personDay(data, day, s);
  const open = p.sessions.find(x => x.in && !x.out);
  const off = office(db);
  const stamp = { at: new Date(t).toISOString(), device: deviceOf(info.ua), ip: String(info.ip || ''),
    where: placeOf(off, info.loc, String(info.ip || '')) };
  if (action === 'in') {
    if (open) return { status: 409, error: 'You are already checked in since ' + timeOf(open.in.at) + '.' };
    p.sessions.push({ in: stamp, out: null });
  } else if (action === 'out') {
    if (!open) {
      /* Checked in yesterday and never out: close that one, not today's. */
      return { status: 409, error: 'You have not checked in today.' };
    }
    open.out = stamp;
  } else return { status: 422, error: 'Check in or check out.' };
  save(db, month, data);
  return { status: 200, stamp, today: today(db, s, t) };
}

function login(db, s, info, now) {
  const t = now || Date.now(), month = monthOf(t), day = dayOf(t);
  const data = monthData(db, month);
  const p = personDay(data, day, s);
  const off = office(db);
  p.logins.push({ at: new Date(t).toISOString(), device: deviceOf(info.ua), ip: String(info.ip || ''),
    where: off.ips.includes(String(info.ip || '')) ? 'office' : off.ips.length ? 'outside' : 'unknown' });
  if (p.logins.length > 40) p.logins = p.logins.slice(-40);
  save(db, month, data);
}

/* ---------------------------------------------------------------- idle */
const IDLE_MS = 10 * 60 * 1000;
const seen = new Map();             // staffId -> last use (ms), in memory
const persisted = new Map();        // staffId -> when lastSeen was last written

/** The page says somebody used it at `usedAt` (ms). */
function beat(db, s, usedAt, now) {
  const t = now || Date.now();
  const used = Math.min(t, Math.max(t - IDLE_MS * 3, Number(usedAt) || t));
  const was = seen.get(Number(s.id)) || 0;
  if (used > was) seen.set(Number(s.id), used);
  const month = monthOf(t), day = dayOf(t);
  const data = monthData(db, month);
  const p = ((data.days[day] || {})[String(s.id)]);
  const open = p && (p.sessions || []).find(x => x.in && !x.out);
  if (!open) return { open: false, today: today(db, s, t) };
  /* Written now and then, so a restart still knows roughly when they were last here. */
  if (t - (persisted.get(Number(s.id)) || 0) > 5 * 60 * 1000) {
    open.lastSeen = new Date(Math.max(used, Date.parse(open.lastSeen || 0) || 0)).toISOString();
    save(db, month, data);
    persisted.set(Number(s.id), t);
  }
  return { open: true, today: today(db, s, t) };
}

/** Close every session nobody has used for ten minutes, at the last use. Returns how many. */
function sweep(db, now) {
  const t = now || Date.now();
  let closed = 0;
  /* Today and yesterday (a session left open over midnight). */
  const days = [dayOf(t), dayOf(t - 86400000)];
  [...new Set(days.map(d => d.slice(0, 7)))].forEach(month => {
    const data = monthData(db, month);
    let dirty = false;
    Object.keys(data.days).filter(d => days.includes(d)).forEach(day => {
      Object.keys(data.days[day]).forEach(id => {
        const p = data.days[day][id];
        (p.sessions || []).forEach(x => {
          if (!x.in || x.out) return;
          const last = Math.max(Date.parse(x.in.at) || 0, Date.parse(x.lastSeen || 0) || 0, seen.get(Number(id)) || 0);
          if (t - last >= IDLE_MS) {
            x.out = { at: new Date(last).toISOString(), auto: 'idle', device: x.in.device, ip: '', where: { place: 'unknown', said: 'Checked out automatically after 10 minutes without use', how: 'idle' } };
            x.lastSeen = x.out.at;
            dirty = true; closed++;
          }
        });
      });
    });
    if (dirty) save(db, month, data);
  });
  return closed;
}

/** The latest session today that was closed automatically, if it is the last one. */
function idleOut(db, s, now) {
  const t = now || Date.now();
  const p = ((monthData(db, monthOf(t)).days[dayOf(t)] || {})[String(s.id)]);
  const last = p && (p.sessions || [])[p.sessions.length - 1];
  return last && last.out && last.out.auto === 'idle' ? last.out.at : null;
}

const timeOf = iso => { const d = new Date(Date.parse(iso) + IST); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };

/** The month's register: one row per counsellor per day they did anything. */
function register(db, month, counsellors) {
  const data = monthData(db, month);
  const rows = [];
  Object.keys(data.days).sort().reverse().forEach(day => {
    const d = data.days[day];
    Object.keys(d).forEach(id => {
      const p = d[id];
      const ss = (p.sessions || []).filter(x => x.in);
      let mins = 0;
      ss.forEach(x => { if (x.out) mins += Math.max(0, (Date.parse(x.out.at) - Date.parse(x.in.at)) / 60000); });
      const first = ss[0], last = ss[ss.length - 1];
      rows.push({ day, staffId: Number(id), name: p.name, sessions: ss, logins: p.logins || [],
        firstIn: first ? first.in : null, lastOut: last ? last.out : null, open: !!(last && !last.out),
        minutes: Math.round(mins), idleOuts: ss.filter(x => x.out && x.out.auto === 'idle').length,
        atOffice: ss.some(x => x.in.where && x.in.where.place === 'office'),
        devices: [...new Set([].concat(ss.map(x => x.in.device.kind), (p.logins || []).map(l => l.device.kind)))] });
    });
  });
  const list = (counsellors || []).map(c => ({ id: Number(c.id), name: c.name }));
  return { month, rows, counsellors: list, office: office(db) };
}

module.exports = { deviceOf, kmBetween, placeOf, office, setOffice, today, check, login, register, timeOf, dayOf, monthOf,
  beat, sweep, idleOut, IDLE_MS, _seen: seen };
