'use strict';

/**
 * WHAT THE PHONE SAYS TO AN OPEN SESSION — left as a file by `lain phone`, picked up by the terminal that has the
 * session in front. A terminal that listens says so (`<id>.here`, renewed while it runs), so the phone never offers
 * to send to a session that is closed, or that runs a LAIN from before this existed.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const POLL_MS = 700;
const HERE_MS = 4_000;
const HERE_STALE_MS = 15_000;
const STOP_MS = 10_000;           // a stop pressed longer ago than this was for work already over
const KEEP_MS = 10 * 60_000;      // a message nobody picked up is not run hours later
const MAX_TEXT = 8_000;
const MAX_WAITING = 20;
const MAX_FILE = 25 * 1024 * 1024;
const MAX_FILES = 8;               // as many pictures as one request carries (images.js)

// A HIDDEN SUBFOLDER, beside the leases and journals: never mistaken for a session.
function dir() { return path.join(require('./config').sessionsDir(), '.inbox'); }
const hereOf = (id) => path.join(dir(), `${id}.here`);
const stopOf = (id) => path.join(dir(), `${id}.stop`);

function writeAtomic(file, value) {
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function here(id) {
  try {
    const h = JSON.parse(fs.readFileSync(hereOf(id), 'utf8'));
    return Date.now() - h.at < HERE_STALE_MS && require('./instances').alive(h.pid) ? h : null;
  } catch { return null; }
}

/** Is a terminal listening for this session right now? */
function listening(id) { return Boolean(here(id)); }

/** Is it working on something the phone may stop? A terminal from before the stop button never says so. */
function stoppable(id) { const h = here(id); return Boolean(h && h.busy); }

/** When the provider limit it is waiting out ends, or null. */
function waitingUntil(id) { const h = here(id); return (h && h.busy && h.until) || null; }

/** Ask the terminal to stop what it is doing, as Ctrl+C there does. */
function askStop(id) {
  if (!stoppable(id)) return { ok: false, why: 'nothing is running in this session' };
  writeAtomic(stopOf(id), { at: Date.now() });
  return { ok: true };
}

/** Messages not picked up yet, oldest first. Expired ones are removed. */
function waiting(id) {
  let names = [];
  try { names = fs.readdirSync(dir()); } catch { return []; }
  const out = [];
  for (const n of names.filter((x) => x.startsWith(`${id}.`) && x.endsWith('.msg')).sort()) {
    const file = path.join(dir(), n);
    try {
      const m = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Date.now() - m.at > KEEP_MS) fs.unlinkSync(file); else out.push({ text: String(m.text), at: m.at, file });
    } catch { /* picked up meanwhile */ }
  }
  return out;
}

/** The picture type these bytes really are: a wrong one named to a provider fails every later request of the session. */
function pictureType(b) {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (/^GIF8[79]a/.test(b.toString('latin1', 0, 6))) return 'image/gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function head(file) {
  const b = Buffer.alloc(12); const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, b, 0, 12, 0); return b; } finally { fs.closeSync(fd); }
}

/** Keep one file from the phone beside the session's pasted pictures. `name` is what `leave` takes to send it. */
function attach(id, name, buf) {
  if (!listening(id)) return { ok: false, why: 'this session is not open in a terminal that can receive messages' };
  if (!buf.length) return { ok: false, why: 'the file is empty' };
  if (buf.length > MAX_FILE) return { ok: false, why: `the file is larger than ${MAX_FILE / 1048576} MB` };
  const images = require('./images');
  const mime = buf.length <= images.MAX_BYTES ? pictureType(buf) : null;
  if (mime) return { ok: true, name: path.basename(images.save(buf, mime, id)) };
  // ONLY LETTERS, DIGITS AND . _ - ( ) SPACE: the name goes into a path and into the message's [File: …] marker.
  const safe = path.basename(String(name || '').replace(/\\/g, '/')).replace(/[^\p{L}\p{N}._() -]/gu, '_').replace(/^[. ]+/, '').slice(-80).trim() || 'file';
  const { name: stem, ext } = path.parse(safe);
  fs.mkdirSync(images.dir(id), { recursive: true });
  for (let n = 1; n < 1000; n++) {
    const as = n === 1 ? safe : `${stem}-${n}${ext}`;
    try { fs.writeFileSync(path.join(images.dir(id), as), buf, { flag: 'wx', mode: 0o600 }); return { ok: true, name: as }; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  return { ok: false, why: 'too many files with that name' };
}

/** A picture kept for a session: { mime, buf }, or null. Only a real picture directly in that session's own attachments folder. */
function picture(id, name) {
  const file = path.join(require('./images').dir(id), String(name));
  if (!name || /[\\/]/.test(name) || path.basename(file) !== name) return null;
  try {
    const st = fs.lstatSync(file);   // a link could point anywhere
    if (!st.isFile() || st.size > MAX_FILE) return null;
    const buf = fs.readFileSync(file); const mime = pictureType(buf);
    return mime && { mime, buf };
  } catch { return null; }
}

/** The kept files as the markers a message names them with, or null when one is not there. */
function markers(id, files) {
  const images = require('./images'); const out = []; let pictures = 0;
  for (const f of files) {
    const file = path.join(images.dir(id), String(f));
    if (path.basename(String(f)) !== f || !fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
    out.push(images.refs(`[Image: ${file}]`).length && pictureType(head(file)) ? `[Image #${++pictures}: ${file}]` : `[File: ${file}]`);
  }
  return out;
}

let last = 0;
function leave(id, text, files = []) {
  let t = String(text || '').trim();
  if (!t && !files.length) return { ok: false, why: 'the message is empty' };
  if (t.length > MAX_TEXT) return { ok: false, why: `the message is longer than ${MAX_TEXT} characters` };
  if (!listening(id)) return { ok: false, why: 'this session is not open in a terminal that can receive messages' };
  if (waiting(id).length >= MAX_WAITING) return { ok: false, why: 'too many messages are already waiting' };
  if (files.length) {
    if (files.length > MAX_FILES) return { ok: false, why: `at most ${MAX_FILES} files in one message` };
    const named = markers(id, files);
    if (!named) return { ok: false, why: 'an attached file is gone; attach it again' };
    t = [t, ...named].filter(Boolean).join('\n');
  }
  // NEVER THE SAME MILLISECOND TWICE: the name's time is what keeps messages in the order they were sent.
  const at = last = Math.max(Date.now(), last + 1);
  writeAtomic(path.join(dir(), `${id}.${at}-${crypto.randomBytes(3).toString('hex')}.msg`), { text: t, at });
  return { ok: true };
}

/** One look: say this terminal is here, then hand over what is waiting — unless it cannot take a message now. */
function tick(app, st, { ready, take, busy = () => false, stop = () => {}, until = () => 0 }) {
  const id = app.session && app.session.id;
  const mine = Boolean(id) && require('./surfacehandoff').check(app).ok;
  if (st.id && (st.id !== id || !mine)) { gone(st.id); st.id = null; }
  if (!mine) return;
  // A STOP BEFORE THE MESSAGES: one sent after it is the next thing to do, not something to stop.
  let asked = null;
  try { asked = JSON.parse(fs.readFileSync(stopOf(id), 'utf8')); fs.unlinkSync(stopOf(id)); } catch { /* nobody pressed it */ }
  if (asked && Date.now() - asked.at < STOP_MS && busy()) stop();
  const now = Boolean(busy());
  if (st.id !== id || st.busy !== now || Date.now() - st.at >= HERE_MS) { writeAtomic(hereOf(id), { pid: process.pid, at: Date.now(), busy: now, until: until() || 0 }); st.id = id; st.at = Date.now(); st.busy = now; }
  for (const m of waiting(id)) {
    if (!ready()) return;
    try { fs.unlinkSync(m.file); } catch { continue; }   // whoever removes it runs it, once
    take(m.text);
  }
}

function gone(id) {
  try { if (JSON.parse(fs.readFileSync(hereOf(id), 'utf8')).pid === process.pid) fs.unlinkSync(hereOf(id)); } catch { /* not ours */ }
}

/** The terminal's side. Returns the function that stops listening. */
function listen(app, port) {
  const st = { id: null, at: 0 };
  const look = () => { try { tick(app, st, port); } catch { /* the next look tries again */ } };
  look();
  const timer = setInterval(look, POLL_MS);
  if (timer.unref) timer.unref();
  return () => { clearInterval(timer); if (st.id) gone(st.id); };
}

module.exports = { listen, listening, stoppable, waitingUntil, askStop, waiting, leave, attach, picture, pictureType, head, dir, MAX_TEXT, MAX_FILE, MAX_FILES };
