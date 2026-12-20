'use strict';

/**
 * WHO MAY SEND FROM A PHONE. A browser that holds the KEY may. It gets the key from the QR code, or by entering the
 * 8-digit CODE that `/phone` and `lain phone` show, or the PASSWORD the person set on the phone; it then keeps it, so
 * a device is asked once. Read from disk each time: the page and the terminal that resets it are different processes.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MIN = 8; const MAX = 128;
const FREE_TRIES = 5; const WAIT_MS = 60_000; const MAX_WAIT_MS = 60 * 60_000;
const at = (name) => path.join(require('./config').configDir(), name);
const damaged = (f) => new Error(`${f} is damaged — /phone reset makes a new one`);

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
/** Made once and kept; two processes starting together agree on the first one written. */
function once(file, make) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { fs.writeFileSync(file, make(), { flag: 'wx', mode: 0o600 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  return fs.readFileSync(file, 'utf8').trim();
}
const newKey = () => crypto.randomBytes(16).toString('base64url');
const newAccess = () => JSON.stringify({ code: String(crypto.randomInt(1e8)).padStart(8, '0') });

function key() {
  const f = at('phone.key'); const k = once(f, newKey);
  if (!/^[A-Za-z0-9_-]{22}$/.test(k)) throw damaged(f);
  return k;
}
function access() {
  const f = at('phone.access');
  try { const a = JSON.parse(once(f, newAccess)); if (/^\d{8}$/.test(a.code)) return a; } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  throw damaged(f);
}
const code = () => access().code;
const hasPassword = () => Boolean(access().hash);

function same(given, real) { const a = Buffer.from(String(given || '')); const b = Buffer.from(real); return a.length === b.length && crypto.timingSafeEqual(a, b); }
const hashOf = (password, salt) => crypto.scryptSync(password, salt, 32).toString('base64url');

let wrong = 0; let until = 0;
/** The key, for the right code or password. Wrong ones slow everybody down: eight digits must not be guessable. */
function unlock(given, now = Date.now()) {
  if (now < until) return { ok: false, code: 429, why: `too many wrong tries; try again in ${Math.ceil((until - now) / 60_000)} min` };
  const g = String(given || '').slice(0, MAX); const a = access();
  if (same(g.replace(/[\s-]/g, ''), a.code) || (a.hash && same(hashOf(g, a.salt), a.hash))) { wrong = 0; return { ok: true, key: key(), password: Boolean(a.hash) }; }
  if (++wrong >= FREE_TRIES) until = now + Math.min(MAX_WAIT_MS, WAIT_MS * 2 ** (wrong - FREE_TRIES));
  return { ok: false, code: 403, why: 'that code or password is wrong' };
}

/** Only its hash is kept. The code keeps working, so a forgotten password never locks the person out. */
function setPassword(given) {
  const p = String(given || '');
  if (p.length < MIN || p.length > MAX) return { ok: false, why: `the password needs ${MIN} to ${MAX} characters` };
  const salt = newKey();
  write(at('phone.access'), JSON.stringify({ code: code(), salt, hash: hashOf(p, salt) }));
  return { ok: true };
}

/** A new code, no password, and every remembered device has to unlock again. */
function reset() { write(at('phone.access'), newAccess()); write(at('phone.key'), newKey()); }

module.exports = { key, code, hasPassword, same, unlock, setPassword, reset };
