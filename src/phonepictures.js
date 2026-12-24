'use strict';

/**
 * THE PICTURES LAIN MADE, OPENED OR NAMED — found by path in what a tool was given and printed, and in a reply.
 * The phone page is given a key per picture, never a way to ask for a path: only what its session shows can be opened.
 * EACH ONE SHOWN IS COPIED, named by its content: the agent writes the next picture over the same file, or deletes it,
 * and the message that showed the first must still show that one.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_EACH = 8;                 // per tool step or reply
const MAX_LOOKS = 60;               // files looked at per text: a long listing is not searched to its end
const MAX_TEXT = 64 * 1024;
const KEEP_BYTES = 300 * 1024 * 1024;   // per session; the oldest go first
const KEY = /^[a-f0-9]{24}$/;
const SLACK_MS = 2000;              // some disks keep a file's time to two seconds
const EXT = '\\.(?:png|jpe?g|gif|webp)';
const NAMED = new RegExp(`\`([^\`\\n]+${EXT})\`|"([^"\\n]+${EXT})"|'([^'\\n]+${EXT})'|([^\\s"'\`()<>\\[\\]{}|,;=]+${EXT})(?![\\w/-])`, 'gi');

/** { file, at } when this is a real picture; null for anything else, whatever it is called. */
function look(file) {
  try {
    const st = fs.statSync(file); const inbox = require('./phoneinbox');
    return st.isFile() && st.size <= inbox.MAX_FILE && inbox.pictureType(inbox.head(file)) ? { file, at: st.mtimeMs } : null;
  } catch { return null; }
}

/** The pictures a text names, as { file, at }. Relative names are tried in each of `bases`; `since` keeps only files written after it. */
function named(text, bases, { since = 0 } = {}) {
  const out = new Map(); const tried = new Set();
  for (const m of String(text || '').slice(-MAX_TEXT).matchAll(NAMED)) {
    const name = (m[1] || m[2] || m[3] || m[4]).trim().replace(/^file:\/\/(?=\/)/, '').replace(/^~(?=[\\/])/, os.homedir());
    if (/^[a-z][a-z0-9+.-]+:\/\//i.test(name)) continue;   // on the web, not on this computer
    for (const base of path.isAbsolute(name) ? ['/'] : bases) {
      const file = path.resolve(base, name);
      if (tried.has(file)) continue;
      if (tried.size >= MAX_LOOKS) return [...out.values()];
      tried.add(file);
      const p = look(file);
      if (p && p.at >= since - SLACK_MS) { out.set(file, p); if (out.size >= MAX_EACH) return [...out.values()]; break; }
    }
  }
  return [...out.values()];
}

/** What one finished tool step made or opened, as paths. A picture merely listed by a command is neither. */
function ofTool(name, input, output, { cwd, startedAt }) {
  const i = input || {}; const bases = [i.cwd ? path.resolve(cwd, String(i.cwd)) : cwd];
  if (name === 'read_file') { const p = look(path.resolve(cwd, String(i.path || i.file_path || ''))); return p ? [p.file] : []; }
  if (!startedAt) return [];
  const command = String(i.command || '');
  for (const m of command.matchAll(/\bcd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g)) bases.unshift(path.resolve(bases[0], m[1] || m[2] || m[3]));
  const said = [i.path, i.file_path, command, output].filter((x) => typeof x === 'string').join('\n');
  return named(said, bases, { since: startedAt }).map((p) => p.file);
}

function shownDir(id) { return path.join(require('./images').dir(id), 'shown'); }
/** The kept copy behind a key, or null. */
function kept(id, key) { const file = path.join(shownDir(id), String(key)); return KEY.test(String(key)) && fs.existsSync(file) ? file : null; }

/** Copy these pictures for the session: [{ key, name }]. One that cannot be read is left out. */
function keep(id, list) {
  const d = shownDir(id); const out = []; let wrote = false;
  for (const file of list.slice(0, MAX_EACH)) {
    try {
      if (!look(file)) continue;
      const buf = fs.readFileSync(file); const key = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24); const to = path.join(d, key);
      if (!fs.existsSync(to)) {
        fs.mkdirSync(d, { recursive: true, mode: 0o700 });
        const tmp = `${to}.${process.pid}.tmp`; fs.writeFileSync(tmp, buf, { mode: 0o600 }); fs.renameSync(tmp, to); wrote = true;
      }
      out.push({ key, name: path.basename(file) });
    } catch { /* gone meanwhile, or the disk is full */ }
  }
  if (wrote) prune(d);
  return out;
}
function prune(d) {
  let left = KEEP_BYTES;
  const all = fs.readdirSync(d).filter((n) => KEY.test(n)).map((n) => { const st = fs.statSync(path.join(d, n)); return { n, at: st.mtimeMs, size: st.size }; }).sort((a, b) => b.at - a.at);
  for (const f of all) { left -= f.size; if (left < 0) fs.unlinkSync(path.join(d, f.n)); }
}
/** A deleted session takes its copies with it. */
function forget(id) { fs.rmSync(shownDir(id), { recursive: true, force: true }); }

/** Give each item its pictures as [{ key, name }]; `kept` opens them. */
function attach(items, cwd, id) {
  // A LAIN FROM BEFORE COPIES WERE KEPT journals only paths: copied when the page first shows them, and remembered per message.
  const book = path.join(shownDir(id), 'first.json'); let first = {}; let grew = false;
  try { first = JSON.parse(fs.readFileSync(book, 'utf8')) || {}; } catch { /* none yet */ }
  const give = (x, found) => {
    if (!found.length) return;
    x.pics = found.slice(0, MAX_EACH).filter((p) => kept(id, p.key)).map(({ key, name }) => ({ key, name }));
  };
  const seen = (x, list) => {
    const at = `${x.kind}:${x.at}`; const had = first[at] || [];
    const more = list.filter((f) => !had.some((p) => p.file === f)).flatMap((f) => keep(id, [f]).map((p) => ({ ...p, file: f })));
    if (more.length) { first[at] = [...had, ...more]; grew = true; }
    return [...had, ...more];
  };
  for (const x of items) {
    const shown = x.shown; delete x.shown;
    if (shown) { delete x.made; give(x, shown); }
    else if (x.kind === 'text') give(x, seen(x, named(x.text, [cwd]).map((p) => p.file)));
    else if (x.kind === 'tool') {
      const made = x.made || []; delete x.made;
      const opened = x.name === 'read_file' && x.target ? [path.resolve(cwd, x.target)] : [];   // also for steps from before `made` was kept
      give(x, seen(x, [...new Set([...made, ...opened])]));
    }
  }
  if (grew) { try { fs.writeFileSync(`${book}.tmp`, JSON.stringify(first), { mode: 0o600 }); fs.renameSync(`${book}.tmp`, book); } catch { /* looked at again next time */ } }
}

module.exports = { named, ofTool, attach, keep, kept, forget };
