'use strict';

/**
 * A PROJECT FOLDER THAT MOVED. `~/.lain/moved.json` maps an old folder to its new place: { "/mnt/win/app": "/home/me/app" }.
 *
 * A session file keeps the folder it was made in. The files are never rewritten: the folder is translated when it is
 * READ, so a window still open on the old folder can go on saving its session without undoing the move.
 */

const fs = require('fs');
const path = require('path');

function file() { return path.join(require('./config').configDir(), 'moved.json'); }

let memo = { stamp: null, rows: [] };
/** [[from, to]], longest `from` first. Only moves whose new folder is really there. */
function moves() {
  const f = file();
  let stamp;
  try { const st = fs.statSync(f); stamp = `${f}|${st.mtimeMs}|${st.size}`; } catch { return []; }
  if (memo.stamp === stamp) return memo.rows;
  let rows = [];
  try {
    rows = Object.entries(JSON.parse(fs.readFileSync(f, 'utf8')) || {})
      .filter(([a, b]) => path.isAbsolute(a) && typeof b === 'string' && path.isAbsolute(b) && fs.existsSync(b))
      .sort((x, y) => y[0].length - x[0].length);
  } catch { rows = []; }
  memo = { stamp, rows };
  return rows;
}

/** Where `p` is now: itself, or the same place inside the folder's new home. */
function current(p) {
  if (typeof p !== 'string' || !p) return p;
  for (const [from, to] of moves()) {
    if (p === from) return to;
    if (p.startsWith(from) && /[\\/]/.test(p[from.length] || '')) return path.join(to, p.slice(from.length + 1));
  }
  return p;
}

/** LAIN started in the old folder: go to the new one. */
function enter() {
  let here;
  try { here = process.cwd(); } catch { return null; }
  const now = current(here);
  if (now === here) return null;
  try { process.chdir(now); return now; } catch { return null; }
}

/** Record a move. The project's memory is shared by a link, so both folders see one memory. */
function record(from, to) {
  const a = path.resolve(String(from || '')); const b = path.resolve(String(to || ''));
  try { if (!fs.statSync(b).isDirectory()) return { ok: false, why: `${b} is not a folder` }; } catch { return { ok: false, why: `${b} does not exist` }; }
  const inside = (x, y) => x === y || x.startsWith(y + path.sep);
  if (inside(a, b) || inside(b, a)) return { ok: false, why: 'the new folder must be outside the old one' };
  let map = {};
  try { map = JSON.parse(fs.readFileSync(file(), 'utf8')) || {}; } catch (e) {
    if (e.code !== 'ENOENT') return { ok: false, why: `${file()} cannot be read: ${e.message}` };
  }
  if (Object.keys(map).some((k) => inside(b, k))) return { ok: false, why: `${b} is itself recorded as moved` };
  map[a] = b;
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2) + '\n');
  fs.renameSync(tmp, file());
  memo = { stamp: null, rows: [] };

  const { projectId } = require('./memdir');
  const base = path.join(require('./config').configDir(), 'projects');
  const old = path.join(base, projectId(a)); const now = path.join(base, projectId(b));
  let memory = 'none';
  if (fs.existsSync(old)) {
    if (fs.existsSync(now)) memory = 'separate';
    else { try { fs.symlinkSync(old, now, 'junction'); memory = 'shared'; } catch { memory = 'separate'; } }
  }
  return { ok: true, from: a, to: b, memory };
}

/** `lain project moved <old folder> <new folder>` */
function cli(args) {
  if (args.length !== 2) { process.stderr.write('usage: lain project moved <old folder> <new folder>\n'); return 2; }
  const r = record(args[0], args[1]);
  if (!r.ok) { process.stderr.write(`lain: ${r.why}\n`); return 1; }
  process.stdout.write(`Sessions from ${r.from} now open in ${r.to}.\n`);
  if (r.memory === 'separate') process.stdout.write('The new folder already had its own memory; the two were not joined.\n');
  return 0;
}

module.exports = { current, enter, record, cli };
