'use strict';

/** OPENING FROM A COLD DISK. LAIN loads about 280 small files one after another; on a hard drive each is its own seek
 *  (7 s measured after the files left memory, 0.2 s when they are in it). So a session notes which files it loaded, and
 *  the launcher (bin/lain-launch.js) reads them all at once, in disk order, while the next one starts. Only the
 *  system's file cache is filled: LAIN still loads every file itself, so an old list can never run old code.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const READERS = 128;
const MAX_FILES = 1500;

function listFile(env = process.env) {
  const home = env.LAIN_CONFIG_DIR || env.LAIN_HOME || path.join(os.homedir(), '.lain');
  return path.join(home, 'cache', 'start-files.json');
}

/** The remembered files, relative to the app. Anything that leads out of the app is dropped. */
function list(file = listFile()) {
  try {
    const l = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(l)) return [];
    return l.filter((f) => typeof f === 'string' && f && !path.isAbsolute(f) && !f.split(/[\\/]/).includes('..')).slice(0, MAX_FILES);
  } catch { return []; }
}

/** Launcher side: start reading, never wait, never throw. Resolves to how many files were read. */
function readAhead(root, { file = listFile() } = {}) {
  const files = list(file);
  if (!files.length) return Promise.resolve(0);
  // The pool takes its size at its first use; the variable must not reach the program the launcher starts.
  const was = process.env.UV_THREADPOOL_SIZE;
  if (was === undefined) process.env.UV_THREADPOOL_SIZE = String(READERS);
  const reads = files.map((f) => new Promise((done) => {
    fs.readFile(path.join(root, f), (e) => done(e ? 0 : 1));
  }));
  if (was === undefined) delete process.env.UV_THREADPOOL_SIZE;
  return Promise.all(reads).then((r) => r.reduce((a, b) => a + b, 0));
}

/** Session side: remember what this start loaded, in disk order. Writes only when something new was loaded. */
function remember(root, { file = listFile(), loaded = Object.keys(require.cache) } = {}) {
  const now = loaded.map((f) => path.relative(root, f)).filter((f) => f && !path.isAbsolute(f) && !f.startsWith('..'));
  const before = list(file);
  const known = new Set(before);
  if (!now.length || now.every((f) => known.has(f))) return false;
  const rows = [];
  for (const f of new Set([...now, ...before])) {
    try { rows.push({ f, ino: fs.statSync(path.join(root, f)).ino }); } catch { /* the file is gone */ }
  }
  rows.sort((a, b) => a.ino - b.ino);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rows.slice(0, MAX_FILES).map((r) => r.f)));
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

module.exports = { readAhead, remember, list, listFile };
