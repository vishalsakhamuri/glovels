'use strict';
/*
 * Patch 336: THE OFFICE'S SLA SWITCH.
 *
 * Owner, 30 Nov: "We need SLA toggle and Late should not be displayed."
 *
 * One setting for the whole office, kept in content `slaClocks` as {on}.
 * On (the default, and what every office had before this patch): queues run
 * their clocks, overdue work is flagged, the 10am sweep and the lead watch
 * send their late and escalation notices.
 *
 * Off: nothing anywhere is late. Every reader of lateness asks here first —
 * tasks.lateness (and so isLate, every board, the students tab, the
 * counsellor's file, the bell and the digest), the response clocks on the
 * Command centre, the Leads command queue, the sla.js sweep and the lead
 * watch's escalations. The time limits themselves are left exactly as they
 * were, so switching back on restores them.
 *
 * The value is read from the database at most every two seconds, and set()
 * takes effect at once in this process. Unbound (a test that loads tasks.js
 * on its own) it is on, as before.
 */
const KEY = 'slaClocks';
const TTL = 2000;
let DB = null;
let cache = null;
let at = 0;

function bind(db) { DB = db; cache = null; at = 0; }

function isOn() {
  if (!DB) return true;
  const t = Date.now();
  if (cache === null || t - at > TTL) {
    let v = null;
    try { v = DB.content(KEY); } catch (e) { v = null; }
    cache = !(v && v.on === false);
    at = t;
  }
  return cache;
}

function set(on, who) {
  if (!DB) throw new Error('SLA switch is not connected to the database');
  const v = !!on;
  DB.setContent(KEY, { on: v }, who || 'system');
  cache = v;
  at = Date.now();
  return v;
}

module.exports = { bind, isOn, set, KEY };
