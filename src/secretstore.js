'use strict';

/** AN OS-BACKED SECRET STORE — so a new kind of credential does not become one more plaintext field in config.json. */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, spawn } = require('child_process');

const NAME = /^[a-z0-9][a-z0-9._-]{0,80}$/i;

function dir() { return path.join(require('./config').configDir(), 'secrets'); }
function fileOf(name) {
  if (!NAME.test(String(name || ''))) throw new Error('a secret name is letters, digits, dot, dash and underscore');
  return path.join(dir(), `${name}.dpapi`);
}

/** LINUX, THE OS SECRET SERVICE FIRST — when `secret-tool` (libsecret) is present AND the
 *  Secret Service behind it actually answers, that is where a secret belongs: the desktop
 *  keyring holds it unlocked by the login session, not in a file beside a key file. When it
 *  does not answer, the AES file backend below is still the fallback, so a secret stored
 *  before this preference existed stays readable (reads try the service, then the file).
 *
 *  HOW AVAILABILITY IS DECIDED, measured on a machine where it works: `secret-tool search
 *  service lain` exits 0 with empty output when the service is reachable and nothing is
 *  stored, while `lookup` exits 1 — silently — for a missing item. So SEARCH is the probe
 *  (0 = reachable), and lookup's 1 means "not there", never "service down". A missing
 *  binary (spawn ENOENT), a non-zero search, or D-Bus / no-provider complaints in the
 *  output all mean unavailable. The answer is cached per process: probing beside every
 *  read would spawn `search` next to every lookup a listing already pays for.
 *
 *  One measured correction to the obvious command: `secret-tool store` REQUIRES a
 *  `--label` (without it, exit 2, "must specify a label for the new item"), so the label
 *  `lain:<name>` is part of every store. The secret itself goes on stdin, no newline added:
 *  on this machine a lookup then returns it byte-for-byte, and one trailing newline in a
 *  lookup result — a tool's line ending on some other build — is stripped on read, because
 *  a key or a JSON blob never legitimately ends with one. */
const LIBSECRET_SERVICE = 'lain';
/** THE ACCOUNT IS NAMESPACED BY CONFIG HOME: the keyring is machine-global, LAIN homes are not.
 *  Without this, one home's (or one test run's) secret leaks into another home sharing the
 *  keyring — describe() then finds a secret its own credentials.json never recorded (masked: null).
 *  The label stays human-readable (`lain:<name>`); only the account attribute carries the home hash. */
function libsecretAccount(name) {
  const homeHash = crypto.createHash('sha1').update(require('./config').configDir()).digest('hex').slice(0, 10);
  return `${name}@${homeHash}`;
}
/** The cached probe: null = not asked yet in this process. */
let libsecretOk = null;
/** Tests only: spawn `secret-tool` through this instead of the real binary. */
let libsecretSpawn = null;

function secretTool(args, input, timeoutMs = 10000) {
  const run = libsecretSpawn || spawnSync;
  try {
    return run('secret-tool', args, { input, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 1024 * 1024 }) || { status: null, stdout: '', stderr: '' };
  } catch (e) {
    return { error: e, status: null, stdout: '', stderr: String((e && e.message) || e) };
  }
}

/** Per-process lookup cache: a redraw must never spawn secret-tool.
 *  found/secret is filled by a lookup (sync for a request's own key, async for everything else). */
const lookupCache = new Map();   // name -> { found, secret }
const lookupsRunning = new Map(); // name -> Promise (dedupes concurrent warmups)
function cacheLookup(name, found, secret) {
  lookupCache.set(name, { found: Boolean(found), secret: found ? secret : null });
}
/** The next read asks the service again. */
function forget(name) { lookupCache.delete(name); }
/** Read a cached result, or start an ASYNC lookup (never blocks a keystroke/render). */
function warmLookup(name) {
  if (lookupCache.has(name) || lookupsRunning.has(name) || libsecretOk === false) return lookupsRunning.get(name) || Promise.resolve({ found: false, secret: null });
  if (libsecretSpawn) {   // tests: the fake spawner is synchronous by design
    const r = libsecretLookup(name);
    return Promise.resolve(r);
  }
  let child;
  const done = new Promise((resolve) => {
    let finished = false;
    let timer = null;
    const finish = (r) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      lookupsRunning.delete(name);
      if (!r.error && r.status === 0) {
        cacheLookup(name, true, r.stdout);
        try { require('./appcatalog').invalidate(); } catch { /* not loaded */ }
        resolve({ found: true, secret: lookupCache.get(name).secret });
      } else if (!r.error && r.status === 1) {
        if (libsecretOk === null) libsecretOk = true;
        cacheLookup(name, false, null);
        resolve({ found: false, secret: null });
      } else {
        if (libsecretUnavailable(r) || r.error || r.status === null) libsecretOk = false;
        cacheLookup(name, false, null);
        resolve({ found: false, secret: null });
      }
    };
    timer = setTimeout(() => { try { child && child.kill(); } catch { /* gone */ } finish({ error: new Error('secret-tool timed out'), status: null, stdout: '', stderr: '' }); }, 4000);
    let out = ''; let err = '';
    try {
      child = spawn('secret-tool', ['lookup', 'service', LIBSECRET_SERVICE, 'account', libsecretAccount(name)], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { finish({ error: e, status: null, stdout: '', stderr: '' }); return; }
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => finish({ error: e, status: null, stdout: out, stderr: err }));
    child.on('close', (code) => finish({ status: code == null ? null : code, stdout: out, stderr: err }));
  });
  lookupsRunning.set(name, done);
  return done;
}

/** Did the tool say no Secret Service is there to ask? A spawn failure is the same answer:
 *  no binary, nobody home. */
function libsecretUnavailable(r) {
  if (!r || r.error) return true;
  const text = `${r.stdout || ''}\n${r.stderr || ''}`;
  return /freedesktop\.secrets|secret service|not provided by any|no such host|dbus|d-bus|autolaunch|failed to connect/i.test(text);
}

/** Probe once per process (see the note above): search exits 0 when reachable. */
function libsecretAvailable() {
  if (libsecretOk !== null) return libsecretOk;
  if (process.platform !== 'linux') { libsecretOk = false; return false; }
  // Isolated runs (tests, throwaway homes) never touch the REAL keyring: per-home file backend only.
  // (A test seam spawn is not the real keyring, so it still probes — that is what it is for.)
  if (!libsecretSpawn && (process.env.LAIN_ISOLATED === '1' || process.env.NOEMA_ISOLATED === '1')) { libsecretOk = false; return false; }
  const r = secretTool(['search', 'service', LIBSECRET_SERVICE], undefined, 2000);
  libsecretOk = !r.error && r.status === 0;
  return libsecretOk;
}

function libsecretPut(name, secret) {
  const r = secretTool(['store', '--label', `lain:${name}`, 'service', LIBSECRET_SERVICE, 'account', libsecretAccount(name)], String(secret));
  if (!r.error && r.status === 0) { cacheLookup(name, true, String(secret)); return true; }
  if (libsecretUnavailable(r)) libsecretOk = false;
  cacheLookup(name, false, null);
  return false;
}

/** `{found, secret}` — found-but-empty is told apart from not-found, because the file
 *  fallback must only be consulted for the second. */
function libsecretLookup(name) {
  const cached = lookupCache.get(name);
  if (cached && lookupCache.has(name)) return cached;
  const r = secretTool(['lookup', 'service', LIBSECRET_SERVICE, 'account', libsecretAccount(name)]);
  if (!r.error && r.status === 0) {
    let s = String(r.stdout || '');
    if (s.endsWith('\r\n')) s = s.slice(0, -2); else if (s.endsWith('\n')) s = s.slice(0, -1);
    cacheLookup(name, true, s);
    return { found: true, secret: s };
  }
  // Exit 1, silent: no such item, service fine, caller falls back to the file. Anything
  // else — a spawn failure, a complaint, an unexpected status — means the service is not
  // answering in this process any more, so stop asking it (the cache is per-process).
  if (r.error || r.status !== 1 || libsecretUnavailable(r)) libsecretOk = false;
  cacheLookup(name, false, null);
  return { found: false, secret: null };
}

function libsecretClear(name) {
  const r = secretTool(['clear', 'service', LIBSECRET_SERVICE, 'account', libsecretAccount(name)]);
  if (!r.error && r.status === 0) { cacheLookup(name, false, null); return true; }
  if (libsecretUnavailable(r)) libsecretOk = false;
  // A failed clear (item absent, or service down): nothing is known to be there.
  cacheLookup(name, false, null);
  return false;
}

function available() {
  if (process.platform === 'win32') return { ok: true, kind: 'dpapi' };
  if (process.platform === 'linux') return { ok: true, kind: libsecretAvailable() ? 'libsecret' : 'linux-file' };
  return { ok: false, why: 'no OS secret store is wired on this platform; LAIN will not keep this credential in plaintext' };
}

/** LINUX: AES-256-GCM with a per-install key file (0600) beside the blobs in secrets/. Never plaintext:
 *  the blob alone is useless without the key file, and both stay owner-only. (DPAPI remains the
 *  Windows backend above; a Linux blob is never readable by the DPAPI code path or vice versa.) */
function unixKey() {
  const kf = path.join(dir(), '.key');
  try { const k = fs.readFileSync(kf); if (k.length === 32) return k; } catch { /* create below */ }
  fs.mkdirSync(dir(), { recursive: true });
  const k = crypto.randomBytes(32);
  try { fs.writeFileSync(kf, k, { mode: 0o600, flag: 'wx' }); return k; }
  catch { try { return fs.readFileSync(kf); } catch { return k; } }
}
function unixPut(name, secret) {
  const f = fileOf(name);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', unixKey(), iv);
  const enc = Buffer.concat([cipher.update(String(secret), 'utf8'), cipher.final()]);
  const blob = Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(`${f}.tmp`, blob, { mode: 0o600 });
  fs.renameSync(`${f}.tmp`, f);
  return { ok: true };
}
function unixGet(name) {
  let blob;
  try { blob = fs.readFileSync(fileOf(name), 'utf8'); } catch { return null; }
  try {
    const raw = Buffer.from(blob.trim(), 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', unixKey(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch { return null; }
}

function ps(script, input) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input, encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 4 * 1024 * 1024,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(String(r.stderr || 'the secret store refused').trim().split('\n')[0]);
  return String(r.stdout || '').trim();
}

const PROTECT = "Add-Type -AssemblyName System.Security; $s=[Console]::In.ReadToEnd(); $b=[Text.Encoding]::UTF8.GetBytes($s); "
  + '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))';
const UNPROTECT = "Add-Type -AssemblyName System.Security; $s=[Console]::In.ReadToEnd().Trim(); $b=[Convert]::FromBase64String($s); "
  + '[Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))';

/** Keep a secret (a string; callers JSON-encode objects). */
function put(name, secret) {
  const a = available();
  if (!a.ok) return { ok: false, why: a.why };
  if (process.platform === 'linux') {
    if (libsecretAvailable()) {
      if (libsecretPut(name, secret)) {
        // A file-backend copy from before the service was reachable must not survive to
        // resurrect an old secret in a later process where the service is down again.
        try { fs.unlinkSync(fileOf(name)); } catch { /* no file copy to retire */ }
        return { ok: true };
      }
      // The service was asked and refused: clear its older copy (best effort) so it cannot
      // shadow the file write below in a later process, then fall back to the file.
      libsecretClear(name);
    }
    return unixPut(name, secret);
  }
  const f = fileOf(name);
  const blob = ps(PROTECT, String(secret));
  if (!/^[A-Za-z0-9+/=]+$/.test(blob)) return { ok: false, why: 'the secret store returned something unexpected' };
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(`${f}.tmp`, blob);
  fs.renameSync(`${f}.tmp`, f);
  return { ok: true };
}

/** Read it back, or null when there is none. */
function get(name) {
  const a = available();
  if (!a.ok) return null;
  if (process.platform === 'linux') {
    // Service first, file second: a secret stored before the preference existed lives
    // only in the file, and a lookup miss there is exactly the not-found case above.
    if (lookupCache.has(name)) {
      const hit = lookupCache.get(name);
      if (hit.found) return hit.secret;
    } else if (libsecretAvailable()) {
      const hit = libsecretLookup(name);
      if (hit.found) return hit.secret;
    }
    return unixGet(name);
  }
  let blob;
  try { blob = fs.readFileSync(fileOf(name), 'utf8'); } catch { return null; }
  try { return ps(UNPROTECT, blob); } catch { return null; }
}

/** MANY AT ONCE (Phase 8.1 performance): one PowerShell for every name instead of one each — listing ten API routes cost ten spawns (~2.5 s) on every… */
const UNPROTECT_MANY = "Add-Type -AssemblyName System.Security; foreach ($l in ([Console]::In.ReadToEnd() -split \"`n\")) { $l=$l.Trim(); if (-not $l) { continue }; "
  + "try { $b=[Convert]::FromBase64String($l); $o=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); "
  + "[Console]::Out.WriteLine([Convert]::ToBase64String($o)) } catch { [Console]::Out.WriteLine('-') } }";
/** LINUX MANY: one `secret-tool lookup` per name — there is no batch form, and a listing
 *  names a handful of routes, so the loop is the honest cost — with the file backend as
 *  the per-name fallback, exactly as in get(). Names with no file blob must not be
 *  short-circuited by the Windows path's "nothing on disk" return below. */
function linuxGetMany(names, out) {
  for (const n of names || []) {
    let s = null;
    if (libsecretAvailable()) {
      const hit = lookupCache.get(n) || libsecretLookup(n);
      if (hit.found) s = hit.secret;
    }
    out[n] = s === null ? unixGet(n) : s;
  }
  return out;
}

function getMany(names) {
  const out = {};
  const want = [];
  for (const n of names || []) {
    out[n] = null;
    try { want.push({ n, blob: fs.readFileSync(fileOf(n), 'utf8').trim() }); } catch { /* none */ }
  }
  if (process.platform === 'linux' && available().ok) return linuxGetMany(names, out);
  if (!want.length || !available().ok) return out;
  let text = '';
  try { text = ps(UNPROTECT_MANY, want.map((w) => w.blob).join('\n')); } catch { return out; }
  const lines = text.split(/\r?\n/);
  want.forEach((w, i) => { const l = (lines[i] || '').trim(); if (l && l !== '-') { try { out[w.n] = Buffer.from(l, 'base64').toString('utf8'); } catch { out[w.n] = null; } } });
  return out;
}

/** THE SAME, WITHOUT BLOCKING (Phase 8.2): a CLI start used to wait ~250 ms on this PowerShell before its first prompt. */
function getManyAsync(names) {
  const out = {};
  const want = [];
  for (const n of names || []) {
    out[n] = null;
    try { want.push({ n, blob: fs.readFileSync(fileOf(n), 'utf8').trim() }); } catch { /* none */ }
  }
  // Linux: the lookups run as child processes, never spawnSync — a locked keyring must
  // not freeze the event loop during launch or a redraw.
  if (process.platform === 'linux') {
    if (libsecretOk === false) return Promise.resolve(out);
    if (libsecretSpawn) {
      if (available().ok) return Promise.resolve(linuxGetMany(names, out));
    }
    return Promise.all((names || []).map(async (n) => {
      let s = null;
      if (libsecretOk !== false) {
        const hit = await warmLookup(n);
        if (hit && hit.found) s = hit.secret;
      }
      return s === null ? unixGet(n) : s;
    })).then((list) => {
      (names || []).forEach((n, i) => { out[n] = list[i]; });
      return out;
    });
  }
  if (!want.length || !available().ok) return Promise.resolve(out);
  return new Promise((resolve) => {
    let text = '';
    let child;
    try { child = require('child_process').spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', UNPROTECT_MANY], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }); } catch { resolve(out); return; }
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { text += d; });
    child.on('error', () => resolve(out));
    child.on('close', (code) => {
      if (code === 0) {
        const lines = text.split(/\r?\n/);
        want.forEach((w, i) => { const l = (lines[i] || '').trim(); if (l && l !== '-') { try { out[w.n] = Buffer.from(l, 'base64').toString('utf8'); } catch { out[w.n] = null; } } });
      }
      resolve(out);
    });
    child.stdin.on('error', () => { /* reported by close */ });
    child.stdin.end(want.map((w) => w.blob).join('\n'));
  });
}

/** Either backend has it. On Linux that means asking the service too: a secret written
 *  there has no file blob, and a listing that only looked on disk would call a stored key
 *  missing. (On Windows this stays the file check it always was.) */
function has(name) {
  try {
    if (fs.existsSync(fileOf(name))) return true;
    if (process.platform !== 'linux') return false;
    const cached = lookupCache.get(name);
    if (cached) return cached.found;
    // Never spawn secret-tool here: has() runs on the redraw path. Ask in the
    // background; appcatalog is invalidated when the answer arrives, so the
    // next frame is right.
    warmLookup(name);
    return false;
  } catch { return false; }
}

function remove(name) {
  // Both backends, always: whichever one holds the copy, a removal that left the other
  // behind would bring the secret back in a process where the order flips.
  let gone = false;
  try { fs.unlinkSync(fileOf(name)); gone = true; } catch { /* no file copy */ }
  if (process.platform === 'linux' && libsecretAvailable() && libsecretClear(name)) gone = true;
  return gone;
}

/** TESTS ONLY: run `secret-tool` through `fn(cmd, args, opts)` instead of the real binary,
 *  and forget the cached probe so the preference can be asked again. Pass null to restore. */
function _useSpawnForTest(fn) {
  libsecretSpawn = fn || null;
  libsecretOk = null;
  lookupCache.clear();
  lookupsRunning.clear();
}

module.exports = { available, put, get, getMany, getManyAsync, has, remove, forget, dir, _useSpawnForTest, libsecretAccount };
