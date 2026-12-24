'use strict';

/** THE NAME INDEX — every compound code name of the project and where it first appears, the way an editor's symbol
 *  index knows a variable. Built when LAIN opens a project, in a worker thread with no time limit (a slow build costs
 *  seconds; a name it did not read costs a wrong guess), and kept on disk in `.lain/names.json`, so a later pass reads
 *  only files whose size or time changed. Read by the ghost check (ghost.js): a project too big for peek's 2.5-second
 *  walk gets the same safe fixes as a small one.
 *  Only names the ghost check can act on are kept: 2+ words, at least ghost.MIN long. A one-word name has no close
 *  match it would fix, so leaving it out changes no answer and keeps the file small. */

const fs = require('fs');
const path = require('path');

const VERSION = 1;
const FILE = 'names.json';
const MAX_FILE_BYTES = 2_000_000;
/** The longest the ghost check waits for a pass still running before it treats the project as partly read. */
const INDEX_WAIT_MS = 120_000;

function fileFor(root) { return path.join(require('./projectmeta').dir(root), FILE); }

function load(root) {
  try {
    const j = JSON.parse(fs.readFileSync(fileFor(root), 'utf8'));
    if (j && j.version === VERSION && j.files && typeof j.files === 'object') return j.files;
  } catch { /* none yet */ }
  return {};
}

/** One pass over the project: a file with the same size and time keeps its names; every other code file is read. */
function scan(root, prev = {}) {
  const ghost = require('./ghost');
  const search = require('./tools/search');
  const meta = require('./projectmeta');
  const files = {}; let read = 0; let reused = 0;
  for (const f of search.walk(root)) {
    if (!ghost.CODE.test(f.rel) || meta.isMetaName(f.rel.split('/')[0])) continue;
    let st;
    try { st = fs.statSync(f.abs); } catch { continue; }
    if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
    const mtime = Math.floor(st.mtimeMs); const p = prev[f.rel];
    if (p && p.size === st.size && p.mtime === mtime) { files[f.rel] = p; reused += 1; continue; }
    let buf;
    try { buf = fs.readFileSync(f.abs); } catch { continue; }
    if (search.looksBinary(buf)) continue;
    const names = {};
    for (const [n, line] of ghost.namesOf(buf.toString('utf8'), ghost.PY.test(f.rel))) if (ghost.worth(n)) names[n] = line;
    files[f.rel] = { size: st.size, mtime, names };
    read += 1;
  }
  return { files, read, reused };
}

function save(root, files) {
  try {
    fs.mkdirSync(path.dirname(fileFor(root)), { recursive: true });
    const tmp = `${fileFor(root)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, files }));
    fs.renameSync(tmp, fileFor(root));
  } catch { /* a project that cannot be written still gets this session's index */ }
}

// ---- THE WORKER --------------------------------------------------------------

const wt = require('worker_threads');
if (!wt.isMainThread && wt.workerData && wt.workerData.nameindex) {
  const { root, persist } = wt.workerData;
  let out;
  try {
    out = scan(root, load(root));
    if (persist) save(root, out.files);
  } catch (e) { out = { error: String((e && e.message) || e) }; }
  wt.parentPort.postMessage(out);
}

// ---- THE MAIN THREAD -----------------------------------------------------------

/** root -> { startedAt, promise, done }: the latest pass per project. */
const passes = new Map();

function run(root) {
  const persist = !require('./lainstore').held(root);   // a held (read-only) project writes nothing
  return new Promise((resolve) => {
    let w; let settled = false;
    const end = (v) => { if (!settled) { settled = true; resolve(v); } };
    try {
      w = new wt.Worker(__filename, { workerData: { nameindex: true, root, persist } });
    } catch {
      try { const out = scan(root, load(root)); if (persist) save(root, out.files); end(out); } catch { end(null); }
      return;
    }
    w.unref();
    w.once('message', (m) => end(m && m.files ? m : null));
    w.once('error', () => end(null));
    w.once('exit', () => end(null));
  });
}

/** Start a pass now unless one started at or after `since` (0 = any). Returns the pass. */
function start(root, since = 0) {
  const r = path.resolve(String(root));
  const cur = passes.get(r);
  if (cur && cur.startedAt >= since) return cur;
  const p = { startedAt: Date.now(), done: null, finished: false };
  // A pass still running finishes first: the next one then reuses what it read instead of reading every file again.
  const after = cur && !cur.finished ? cur.promise.catch(() => null) : Promise.resolve();
  p.promise = after.then(() => run(r)).then((v) => { p.done = v; p.finished = true; return v; });
  passes.set(r, p);
  return p;
}

/** The project's names as fresh as `since`: { files: Map(abs -> { rel, names: Map }), partial }.
 *  A pass still running is waited for (time is cheaper than a wrong fix); past INDEX_WAIT_MS it counts as partial. */
async function get(root, { since = 0, waitMs = INDEX_WAIT_MS } = {}) {
  const r = path.resolve(String(root));
  const p = start(r, since);
  let timer;
  const late = new Promise((res) => { timer = setTimeout(() => res(undefined), waitMs); if (timer.unref) timer.unref(); });
  const got = await Promise.race([p.promise, late]);
  clearTimeout(timer);
  if (!got) return null;
  const files = new Map();
  for (const [rel, e] of Object.entries(got.files)) files.set(path.join(r, rel), { rel, names: new Map(Object.entries(e.names)) });
  return { files, partial: false, read: got.read, reused: got.reused };
}

module.exports = { VERSION, FILE, INDEX_WAIT_MS, fileFor, load, scan, start, get };
