'use strict';

/** THE FILES A REWIND PUTS BACK — every edit LAIN made from one prompt on, undone as a whole or not at all. */

const fs = require('fs');
const path = require('path');
const { digest, digestOf, MAX_FILE_BYTES } = require('./checkpoint');

/** The checkpoints from `index`'s turn to the newest one: the first edit of that turn, or of any later one, and everything after it. */
function entriesFrom(app, index) {
  const entries = (app.checkpoints && app.checkpoints.entries) || [];
  const turns = (app.session && app.session.turns) || [];
  const ids = new Set(turns.slice(index).map((t) => t && t.turnId).filter(Boolean));
  const at = entries.findIndex((e) => ids.has(e.turnId));
  return at < 0 ? [] : entries.slice(at);
}

function filesFrom(app, index) {
  return [...new Set(entriesFrom(app, index).flatMap((e) => e.files.map((f) => f.path)))];
}

/** Why these edits cannot be undone, or null. Checked BEFORE the first write, so a refusal leaves every file as it was. */
function blocked(app, entries) {
  const rel = (p) => path.relative((app.session && app.session.cwd) || '', p) || p;
  const changed = new Set(); const large = new Set();
  const state = new Map();   // path -> its fingerprint once the newer edits are undone
  for (let i = entries.length - 1; i >= 0; i--) {
    for (const f of entries[i].files) {
      const now = state.has(f.path) ? state.get(f.path) : digestOf(f.path);
      if (f.after != null && now !== f.after) changed.add(rel(f.path));
      if (f.existed && !f.bytes) large.add(rel(f.path));
      state.set(f.path, f.existed && f.bytes ? digest(f.bytes) : null);
    }
  }
  if (changed.size) return `${[...changed].slice(0, 3).join(', ')} changed outside LAIN's edits, so nothing was reverted`;
  if (large.size) return `${[...large].slice(0, 3).join(', ')} was too large to snapshot, so nothing was reverted`;
  return null;
}

/** Undo them. @returns {{ok:true, files:string[], snapshot:object}|{ok:false, why:string}} `snapshot` is what `putBack` needs. */
function revert(app, index) {
  const entries = entriesFrom(app, index);
  if (!entries.length) return { ok: true, files: [], snapshot: null };
  const why = blocked(app, entries);
  if (why) return { ok: false, why };
  const files = filesFrom(app, index);
  const before = [];
  for (const p of files) {
    let bytes = null;
    try { if (fs.statSync(p).size > MAX_FILE_BYTES) return { ok: false, why: `${path.basename(p)} is too large to bring back later, so nothing was reverted` }; bytes = fs.readFileSync(p); } catch { bytes = null; }
    before.push({ path: p, bytes });
  }
  // The bytes are read now: undoing an entry deletes its copy on disk.
  const kept = entries.map((e) => ({ ...e, files: e.files.map((f) => ({ path: f.path, existed: f.existed, bytes: f.bytes, after: f.after })) }));
  const snapshot = { entries: kept, files: before };
  for (let i = 0; i < entries.length; i++) {
    const r = app.checkpoints.undo();
    const failed = r.ok ? (r.restored || []).find((x) => /^failed/.test(x.action)) : { path: '', action: r.error };
    if (failed) { write(app, snapshot); return { ok: false, why: `${path.basename(failed.path)} ${failed.action}`.trim() }; }
  }
  for (const f of before) f.reverted = digestOf(f.path);
  return { ok: true, files, snapshot };
}

function write(app, snapshot) {
  for (const f of snapshot.files) {
    if (f.bytes) { fs.mkdirSync(path.dirname(f.path), { recursive: true }); fs.writeFileSync(f.path, f.bytes); } else fs.rmSync(f.path, { force: true });
  }
  const have = new Set(app.checkpoints.entries.map((e) => e.id));
  for (const e of snapshot.entries) if (!have.has(e.id)) { app.checkpoints.entries.push(e); app.checkpoints._persist(e); }
}

/** UNDO THE REVERT — refused when a file changed since, because that change would be lost. */
function putBack(app, snapshot) {
  if (!snapshot) return { ok: true };
  const changed = snapshot.files.filter((f) => digestOf(f.path) !== f.reverted);
  if (changed.length) return { ok: false, why: `${changed.map((f) => path.basename(f.path)).slice(0, 3).join(', ')} changed since the rewind, so nothing was put back` };
  try { write(app, snapshot); } catch (e) { return { ok: false, why: e.message }; }
  return { ok: true };
}

module.exports = { filesFrom, revert, putBack };
