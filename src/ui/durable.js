'use strict';

/** WHICH OPERATIONS EARN A PERMANENT ROW, AND WHICH ARE LIVE STATE. */

const V = () => require('./phrasing');

/** Verbs whose effect is a change to the project rather than a look at it. */
const CHANGED = new Set(['Wrote', 'Edited', 'Patched', 'Appended', 'Inserted', 'Deleted', 'Moved']);

/** Calls that are durable for a reason the verb cannot express. */
const DURABLE_TOOLS = new Set(['run_tests', 'verify_task', 'ask_user', 'service_start']);

function durable(a) {
  if (!a) return false;
  // A FAILURE IS LIVE STATE (person, 2026-12-24): shown until the work moves on. `keepers` decides when that is.
  if (a.ok === false) return false;
  if (DURABLE_TOOLS.has(String(a.name || ''))) return true;
  if (CHANGED.has(V().verbOf(a.name))) return true;
  // THE SYMBOL EDITS HAVE NO VERB (replace_symbol, rename_symbol…), so a live edit through them left no row — and no [Diff] — until the turn settled…
  if (require('./turnsections').EDIT.has(String(a.name || ''))) return true;
  // WHOEVER PRODUCED THE ACTION MAY SAY SO.
  return Boolean(a.durable);
}

/**
 * WHICH OF A TURN'S CALLS ARE KEPT, as a set of the very objects to keep.
 *
 * A FAILED CALL is kept only while it is the last thing that happened: the next
 * call, the next words (`spokeAfter`) or the answer replace it. One exception in a
 * finished turn: a final check that failed after a change stays, because an
 * earlier pass must not stand as that turn's verdict.
 */
function keepers(actions, { spokeAfter = false, settled = false } = {}) {
  const list = Array.isArray(actions) ? actions : [];
  const keep = new Set();
  let verdict = null;
  let lastCheck = null;
  for (const a of list) {
    if (!a) continue;
    const check = !a.denied && (/^run_/.test(String(a.name || '')) || a.name === 'verify_task');
    if (check) { lastCheck = a; verdict = a.ok === false ? null : a; }
    if (durable(a)) keep.add(a);
  }
  if (verdict) keep.add(verdict);
  const last = list[list.length - 1];
  if (last && last.ok === false && !spokeAfter) keep.add(last);
  const { isChange } = require('./turnsections');
  if (settled && lastCheck && lastCheck.ok === false && list.some(isChange)) keep.add(lastCheck);
  return keep;
}

module.exports = { durable, keepers, CHANGED, DURABLE_TOOLS };
