'use strict';

/**
 * PICTURES IN A MESSAGE. A picture is a file, and the message names it with a marker:
 *
 *   [Image #1: <LAIN config dir>/attachments/<session>/image-1.png]
 *
 * The marker is plain text, so the session, compaction, history and resume carry it unchanged. Each wire
 * (provider.js, responsesapi.js, antigravityapi.js, claudecode.js) turns the markers of a user message
 * into that protocol's own image parts when the request is built — the bytes are never in the session.
 *
 * While the person types, the input shows only `[Image #1]`; `expand` names the file when it is sent.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const MARK = /\[Image(?: #(\d+))?: ([^\]\n]+?\.(png|jpe?g|gif|webp))\]/gi;
const MAX_BYTES = 5 * 1024 * 1024;   // the smallest provider limit (Anthropic) per image
const MAX_PER_REQUEST = 8;           // newest first; older pictures stay as their marker text

function dir(sessionId) { return path.join(require('./config').configDir(), 'attachments', String(sessionId || 'no-session').replace(/[^\w.-]/g, '_')); }

/** Keep the bytes of one picture; the path is what the message will name. */
function save(buf, mime, sessionId) {
  const ext = Object.keys(MIME).find((k) => MIME[k] === mime) || 'png';
  const d = dir(sessionId);
  fs.mkdirSync(d, { recursive: true });
  let n = 1;
  while (fs.existsSync(path.join(d, `image-${n}.${ext}`))) n++;
  const file = path.join(d, `image-${n}.${ext}`);
  fs.writeFileSync(file, buf, { mode: 0o600 });
  return file;
}

/** THE CLIPBOARD'S PICTURE, if it holds one: { buf, mime } or null. Never read as text. */
function fromClipboard({ run = spawnSync } = {}) {
  const read = (cmd, args) => {
    try {
      const r = run(cmd, args, { windowsHide: true, timeout: 5000, maxBuffer: 64 * 1024 * 1024 });
      return r && !r.error && r.status === 0 ? r.stdout : null;
    } catch { return null; }
  };
  const want = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  if (process.platform === 'win32') {
    const tmp = path.join(os.tmpdir(), `lain-clip-${process.pid}.png`);
    const ps = `Add-Type -AssemblyName System.Windows.Forms; $i=[Windows.Forms.Clipboard]::GetImage(); if ($i) { $i.Save('${tmp.replace(/'/g, "''")}', [Drawing.Imaging.ImageFormat]::Png); 'ok' }`;
    const out = read('powershell', ['-NoProfile', '-STA', '-Command', ps]);
    if (!out || !String(out).includes('ok')) return null;
    try { const buf = fs.readFileSync(tmp); fs.unlinkSync(tmp); return { buf, mime: 'image/png' }; } catch { return null; }
  }
  if (process.platform === 'darwin') {
    const tmp = path.join(os.tmpdir(), `lain-clip-${process.pid}.png`);
    const script = `try\nset d to (the clipboard as «class PNGf»)\nset f to open for access POSIX file "${tmp}" with write permission\nset eof f to 0\nwrite d to f\nclose access f\nreturn "ok"\nend try`;
    const out = read('osascript', ['-e', script]);
    if (!out || !String(out).includes('ok')) return null;
    try { const buf = fs.readFileSync(tmp); fs.unlinkSync(tmp); return buf.length ? { buf, mime: 'image/png' } : null; } catch { return null; }
  }
  // Wayland first, then X11. Each lists what the clipboard offers; only an image type is read, as bytes.
  const wl = read('wl-paste', ['--list-types']);
  if (wl) {
    const types = String(wl).split('\n').map((s) => s.trim());
    const mime = want.find((t) => types.includes(t));
    if (!mime) return null;
    const buf = read('wl-paste', ['--no-newline', '--type', mime]);
    return buf && buf.length ? { buf: Buffer.from(buf), mime } : null;
  }
  const x = read('xclip', ['-selection', 'clipboard', '-t', 'TARGETS', '-o']);
  if (x) {
    const types = String(x).split('\n').map((s) => s.trim());
    const mime = want.find((t) => types.includes(t));
    if (!mime) return null;
    const buf = read('xclip', ['-selection', 'clipboard', '-t', mime, '-o']);
    return buf && buf.length ? { buf: Buffer.from(buf), mime } : null;
  }
  return null;
}

/** `[Image #N]` typed in the box → `[Image #N: <file>]`, for the pictures this LAIN pasted. Others stay as typed. */
function expand(text, pasted) {
  if (!pasted || !Object.keys(pasted).length) return text;
  return String(text).replace(/\[Image #(\d+)\]/g, (all, n) => (pasted[n] ? `[Image #${n}: ${pasted[n]}]` : all));
}

/** The pictures a text names, in order, that still exist and fit: [{ file, mime, n }]. */
function refs(text) {
  const out = [];
  if (typeof text !== 'string' || !text.includes('[Image')) return out;
  for (const m of text.matchAll(MARK)) {
    const file = m[2].trim().replace(/^~(?=\/|\\)/, os.homedir());
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > MAX_BYTES || !st.size) continue;
      out.push({ file, mime: MIME[m[3].toLowerCase()], n: m[1] || null });
    } catch { /* gone: the marker stays as text */ }
  }
  return out;
}

const b64 = (file) => fs.readFileSync(file).toString('base64');

/**
 * Which user messages carry their pictures on this request: the newest, up to MAX_PER_REQUEST pictures.
 * Returns Map(message → [{ mime, data }]).
 */
function plan(messages) {
  const out = new Map();
  let left = MAX_PER_REQUEST;
  for (let i = (messages || []).length - 1; i >= 0 && left > 0; i--) {
    const m = messages[i];
    if (!m || m.role !== 'user' || typeof m.content !== 'string') continue;
    const r = refs(m.content).slice(0, left);
    if (!r.length) continue;
    const parts = [];
    for (const x of r) { try { parts.push({ mime: x.mime, data: b64(x.file) }); } catch { /* unreadable: text only */ } }
    if (parts.length) { out.set(m, parts); left -= parts.length; }
  }
  return out;
}

/**
 * RAW BYTES TYPED AS TEXT — a picture that reached the box as characters (an older paste, a terminal that
 * pasted the clipboard's PNG as text). They are not a picture any more, and a NUL in them breaks every
 * process argument the text reaches, so the binary run is replaced by a note.
 */
const BIN = /[\u0000-\u0008\u000e-\u001f\ufffd]/;
function clean(text) {
  if (typeof text !== 'string' || !text.includes('\u0000')) return text;
  const chars = Array.from(text);
  let first = -1; let last = -1;
  for (let i = 0; i < chars.length; i++) if (BIN.test(chars[i])) { if (first < 0) first = i; last = i; }
  if (first < 0) return text.replace(/\u0000/g, '');
  const before = chars.slice(0, first).join('');
  // The PNG/JPEG signature's printable letters and the trailer's belong to the run too.
  const head = before.replace(/(\ufffd?PNG|JFIF|Exif)?$/, '');
  let after = chars.slice(last + 1).join('');
  return `${head.replace(/\s+$/, '')} [a picture was pasted here as raw bytes; it could not be kept — paste it again] ${after.replace(/^\s+/, '')}`.trimEnd().replace(/\u0000/g, '');
}

/** A picture pasted in any surface (terminal or window): kept as a file, numbered for this LAIN — `[Image #N]`. */
function keep(app, buf, mime) {
  if (!MIME[Object.keys(MIME).find((k) => MIME[k] === mime)]) return { ok: false, why: 'only PNG, JPEG, GIF or WebP pictures' };
  if (!buf || !buf.length) return { ok: false, why: 'the picture is empty' };
  if (buf.length > MAX_BYTES) return { ok: false, why: `that picture is ${Math.round(buf.length / 1048576)} MB — the limit is ${MAX_BYTES / 1048576} MB` };
  const file = save(buf, mime, app && app.session && app.session.id);
  app._pastedImages = app._pastedImages || {};
  const n = Object.keys(app._pastedImages).length + 1;
  app._pastedImages[n] = file;
  return { ok: true, n, token: `[Image #${n}]`, file };
}

module.exports = { keep, save, fromClipboard, expand, refs, plan, clean, dir, MIME, MAX_BYTES, MAX_PER_REQUEST };
