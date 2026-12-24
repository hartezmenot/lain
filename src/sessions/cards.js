'use strict';

/**
 * THE SESSION INDEX ON DISK: one small card per saved conversation, so listing them never opens the conversations.
 * Only a cache — a card counts while its session file has the same time and size, and a lost index is simply rebuilt.
 */

const fs = require('fs');
const path = require('path');

const VERSION = 1;
const TEXT_MAX = 2000;

// A HIDDEN SUBFOLDER, like the leases: every `*.json` directly in the sessions folder is read as a session.
const fileOf = (dir) => path.join(dir, '.index', 'cards.json');

/** Session file name → { mtimeMs, size, cwd, row }. */
function load(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(dir), 'utf8'));
    return j && j.version === VERSION && j.cards && typeof j.cards === 'object' ? j.cards : {};
  } catch { return {}; }
}

function save(dir, cards) {
  const file = fileOf(dir);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, cards }), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch { try { fs.unlinkSync(tmp); } catch { /* never written */ } }
}

/** A description with its long texts cut, so the index stays small. */
function slim(row) {
  const out = { ...row };
  for (const k of Object.keys(out)) if (typeof out[k] === 'string' && out[k].length > TEXT_MAX) out[k] = `${out[k].slice(0, TEXT_MAX - 1)}…`;
  return out;
}

module.exports = { load, save, slim, fileOf };
