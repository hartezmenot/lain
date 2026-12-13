'use strict';

/** THE LAIN UPDATER — one implementation, used by the CLI, the Harness and `lain update`. */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const M = require('./manifest');

const CHECK_MS = 6 * 3600 * 1000;
const RESTART_CODE = 75;

/** A staged/installed version folder holds a LAIN entry point (or the Noema-era one). */
function entryIn(dir) { return fs.existsSync(path.join(dir, 'app', 'bin', 'lain.js')) || fs.existsSync(path.join(dir, 'app', 'bin', 'noema.js')); }

function home() { return require('../config').configDir(); }
function stateFile() { return path.join(home(), 'update', 'state.json'); }
function readState() { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) || {}; } catch { return {}; } }
function writeState(s) {
  fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
  const t = `${stateFile()}.tmp`;
  fs.writeFileSync(t, JSON.stringify(s, null, 2));
  fs.renameSync(t, stateFile());
}

/** What this build is (app/build-info.json, written by the release build; a checkout reports "development"). */
function build() {
  let info = {};
  try { info = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'build-info.json'), 'utf8')) || {}; } catch { info = {}; }
  const pkg = require('../../package.json');
  return {
    product: 'LAIN', version: info.version || pkg.version, channel: info.channel || 'development',
    revision: info.revision || null, built: info.built || null, feed: info.feed || null, protocol: require('./compat').PROTOCOL,
  };
}

/**
 * THE PHASE every surface reads (2026-10-07): CURRENT · CHECKING · AVAILABLE · DOWNLOADING · VERIFYING · STAGED ·
 * RESTART_REQUIRED · FAILED. The transient ones are written to the shared state file while they happen, so the CLI and
 * the Harness — separate processes — show the same thing. A transient phase older than 10 minutes is a crash, not news.
 */
const PHASES = Object.freeze(['CURRENT', 'CHECKING', 'AVAILABLE', 'DOWNLOADING', 'VERIFYING', 'STAGED', 'RESTART_REQUIRED', 'FAILED']);
function setPhase(phase, extra = {}) { try { writeState({ ...readState(), phase, phaseAt: Date.now(), ...extra }); } catch { /* the next read says what is true */ } }

/** THE HIGHEST SEQUENCE EVER ACCEPTED — in the state AND beside the install, so a data reset cannot reopen a replay. */
function highestSequence() {
  let a = 0; let b = 0;
  try { a = Number(readState().highestSequence) || 0; } catch { a = 0; }
  try { const r = installRoot(); if (r) b = Number(fs.readFileSync(path.join(r, 'feed-sequence'), 'utf8').trim()) || 0; } catch { b = 0; }
  return Math.max(a, b);
}
function rememberSequence(n) {
  const hi = Math.max(highestSequence(), n);
  try { const r = installRoot(); if (r) fs.writeFileSync(path.join(r, 'feed-sequence'), String(hi)); } catch { /* the state still has it */ }
  return hi;
}

function installRoot() {
  const r = process.env.LAIN_INSTALL_ROOT || process.env.NOEMA_INSTALL_ROOT;
  return r && fs.existsSync(path.join(r, 'current')) ? r : null;
}
function pointer(name) { try { return fs.readFileSync(path.join(installRoot(), name), 'utf8').trim(); } catch { return null; } }
function setPointer(name, value) {
  const p = path.join(installRoot(), name); const t = `${p}.tmp`;
  fs.writeFileSync(t, value);
  fs.renameSync(t, p);
}

function settings(cfg = {}) {
  const u = (cfg && cfg.update) || {};
  return {
    channel: M.CHANNELS.includes(u.channel) ? u.channel : 'stable',
    feed: process.env.LAIN_UPDATE_FEED || process.env.NOEMA_UPDATE_FEED || u.feed || build().feed || null,
    auto: u.auto !== false,
  };
}

async function fetchBytes(url) {
  if (/^file:/i.test(url)) return fs.readFileSync(require('url').fileURLToPath(url));
  if (/^[a-z]:[\\/]/i.test(url) || url.startsWith('\\\\')) return fs.readFileSync(url);
  if (!/^https?:\/\//i.test(url)) return fs.readFileSync(url);   // a POSIX path (resolveUrl joins feed dirs as paths): read it as the file it is
  const r = await fetch(url, { redirect: 'follow', cache: 'no-store' });
  if (!r.ok) { const e = new Error(`${r.status} ${r.statusText}`); e.status = r.status; throw e; }
  return Buffer.from(await r.arrayBuffer());
}
function resolveUrl(base, u) {
  if (/^(https?:|file:)/i.test(u)) return u;
  if (/^(https?:|file:)/i.test(base)) return new URL(u, base.endsWith('/') ? base : `${base}/`).href;
  return path.join(base, u);
}

/** CHECK. { state: 'current'|'available'|'staged'|'unconfigured'|'error', ... } — cached; `force` skips the interval. */
async function check({ cfg = {}, force = false, now = Date.now() } = {}) {
  const s = settings(cfg);
  const st = readState();
  const b = build();
  if (!s.feed) return { state: 'unconfigured', current: b.version, why: 'this build has no update source configured' };
  if (!force && st.checkedAt && now - st.checkedAt < CHECK_MS && st.channel === s.channel) return summarize(st, b);
  setPhase('CHECKING');
  const base = s.feed.replace(/[\\/]+$/, '');
  let bytes; let sig;
  try {
    bytes = await fetchBytes(resolveUrl(base, `manifest-${s.channel}.json`));
    sig = (await fetchBytes(resolveUrl(base, `manifest-${s.channel}.json.sig`))).toString('utf8');
  } catch (e) {
    const out = { ...st, channel: s.channel, checkedAt: now, lastError: e.status === 404 ? 'no release has been published on this channel yet' : `the update source did not answer (${e.message})` };
    writeState(out);
    return { state: 'error', phase: 'FAILED', current: b.version, why: out.lastError };
  }
  const v = M.verifySignature(bytes, sig, require('./trust').publicKeys());
  if (!v.ok) { writeState({ ...st, channel: s.channel, checkedAt: now, lastError: v.why }); return { state: 'error', phase: 'FAILED', current: b.version, why: v.why }; }
  const p = M.parse(bytes);
  if (!p.ok) { writeState({ ...st, channel: s.channel, checkedAt: now, lastError: p.why }); return { state: 'error', phase: 'FAILED', current: b.version, why: p.why }; }
  const m = p.manifest;
  const f = M.fresh(m, { now, highest: highestSequence() });
  if (!f.ok) { writeState({ ...st, channel: s.channel, checkedAt: now, lastError: f.why }); return { state: 'error', phase: 'FAILED', current: b.version, why: f.why }; }
  const highest = rememberSequence(m.sequence);
  const newer = M.compare(m.version, b.version) > 0;
  const reachable = !m.minimumCompatible || M.compare(b.version, m.minimumCompatible) >= 0;
  const asset = M.assetFor(m);
  const out = {
    ...st, channel: s.channel, checkedAt: now, lastError: null, highestSequence: highest, phase: null,
    available: newer && asset ? {
      version: m.version, released: m.released || null, notes: m.notes || null, summary: Array.isArray(m.summary) ? m.summary.slice(0, 12).map(String) : [],
      mandatory: Boolean(m.mandatory), security: Boolean(m.security), reachable, minimumCompatible: m.minimumCompatible || null,
      protocol: m.protocol || null, asset: { name: asset.name || path.basename(asset.url), url: resolveUrl(base, asset.url), size: asset.size || null, sha256: asset.sha256.toLowerCase() },
    } : null,
  };
  if (out.staged && M.compare(out.staged.version, b.version) <= 0) out.staged = null;
  writeState(out);
  return summarize(out, b);
}

function summarize(st, b = build()) {
  const live = st.phase && ['CHECKING', 'DOWNLOADING', 'VERIFYING'].includes(st.phase) && Date.now() - (st.phaseAt || 0) < 10 * 60 * 1000 ? st.phase : null;
  if (st.staged && M.compare(st.staged.version, b.version) > 0) return { state: 'staged', phase: 'STAGED', current: b.version, staged: st.staged, available: st.available || null };
  if (st.available && M.compare(st.available.version, b.version) > 0) return { state: 'available', phase: live || 'AVAILABLE', current: b.version, available: st.available };
  if (st.lastError) return { state: 'error', phase: live || 'FAILED', current: b.version, why: st.lastError };
  return { state: 'current', phase: live || 'CURRENT', current: b.version, checkedAt: st.checkedAt || null };
}
function status() { return summarize(readState()); }

/** DOWNLOAD + VERIFY + STAGE. */
async function stage({ cfg = {} } = {}) {
  const root = installRoot();
  if (!root) return { ok: false, why: 'updates apply to an installed LAIN — this is a development checkout' };
  const st = readState();
  const a = st.available;
  if (!a) return { ok: false, why: 'no update is available — check first' };
  if (!a.reachable) return { ok: false, why: `LAIN ${a.version} needs ${a.minimumCompatible} or newer installed first` };
  if (!/^[\w.+-]+$/.test(a.version)) return { ok: false, why: 'the release version is not a safe directory name' };
  const target = path.join(root, 'versions', a.version);
  if (entryIn(target)) {
    writeState({ ...st, staged: { version: a.version, at: Date.now(), dir: target } });
    setPointer('staged', a.version);
    return { ok: true, staged: { version: a.version, dir: target }, already: true };
  }
  const stagingDir = path.join(root, 'staging');
  fs.mkdirSync(stagingDir, { recursive: true });
  const file = path.join(stagingDir, `${a.version}.zip`);
  setPhase('DOWNLOADING');
  const bytes = await fetchBytes(a.asset.url).catch((e) => { setPhase('FAILED', { lastError: `the download failed: ${e.message}` }); throw new Error(`the download failed: ${e.message}`); });
  fs.writeFileSync(`${file}.part`, bytes);
  setPhase('VERIFYING');
  const hash = await M.sha256File(`${file}.part`);
  if (hash !== a.asset.sha256) {
    try { fs.unlinkSync(`${file}.part`); } catch { /* gone */ }
    writeState({ ...readState(), phase: 'FAILED', phaseAt: Date.now(), lastError: `the downloaded package did not match the signed manifest (SHA-256) — rejected` });
    return { ok: false, why: 'the downloaded package did not match the signed manifest (SHA-256) — rejected; the installed version is unchanged' };
  }
  fs.renameSync(`${file}.part`, file);
  const tmp = `${target}.staging`;
  require('../safedelete').removeTree(tmp, { within: root });
  fs.mkdirSync(tmp, { recursive: true });
  try {
    if (process.platform === 'win32') {
      // tar.exe (bsdtar, part of Windows 10/11) reads zip.
      execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', file, '-C', tmp], { stdio: 'ignore', windowsHide: true, timeout: 300000 });
    } else {
      // Linux/macOS: unzip where present, else python3's zipfile — either way the zip layout is the release's.
      try { execFileSync('unzip', ['-q', '-o', file, '-d', tmp], { stdio: 'ignore', timeout: 300000 }); }
      catch { execFileSync('python3', ['-m', 'zipfile', '-e', file, tmp], { stdio: 'ignore', timeout: 300000 }); }
    }
  } catch (e) {
    require('../safedelete').removeTree(tmp, { within: root });
    setPhase('FAILED', { lastError: `the package could not be unpacked: ${e.message}` });
    return { ok: false, why: `the package could not be unpacked: ${e.message}` };
  }
  const reject = (why) => { require('../safedelete').removeTree(tmp, { within: root }); setPhase('FAILED', { lastError: why }); return { ok: false, why }; };
  const nodeBin = fs.existsSync(path.join(tmp, 'runtime', 'node.exe')) ? path.join(tmp, 'runtime', 'node.exe') : path.join(tmp, 'runtime', 'node');
  if (!(fs.existsSync(nodeBin) && entryIn(tmp))) return reject('the package is not a LAIN build (runtime/node(.exe) and app/bin/lain.js missing) — rejected');
  try { fs.chmodSync(nodeBin, 0o755); } catch { /* Windows has no mode to set */ }
  // ITS OWN VERSION must be the one the signed manifest names (a release always writes app/build-info.json).
  let info = null;
  try { info = JSON.parse(fs.readFileSync(path.join(tmp, 'app', 'build-info.json'), 'utf8')); } catch { info = null; }
  if (info && info.version && info.version !== a.version) return reject(`the package says it is LAIN ${info.version}, the signed manifest says ${a.version} — rejected`);
  // THE SWAP: one rename of a fully verified folder; nothing that is running is touched.
  fs.renameSync(tmp, target);
  try { fs.unlinkSync(file); } catch { /* kept */ }
  writeState({ ...readState(), staged: { version: a.version, at: Date.now(), dir: target }, lastError: null, phase: 'STAGED', phaseAt: Date.now() });
  // THE LAUNCHER'S VIEW OF IT: at the next cold start at Windows sign-in, the launcher switches to this verified version BEFORE anything runs…
  setPointer('staged', a.version);
  return { ok: true, staged: { version: a.version, dir: target } };
}

/** APPLY — point the install at the staged version and ask the launcher to restart into it with `args` (the session to resume). */
function apply({ args = [], cwd = process.cwd() } = {}) {
  const root = installRoot();
  if (!root) return { ok: false, why: 'updates apply to an installed LAIN' };
  const st = readState();
  const v = st.staged && st.staged.version;
  if (!v || !entryIn(path.join(root, 'versions', v))) return { ok: false, why: 'no staged update to apply' };
  const cur = pointer('current');
  if (cur && cur !== v) setPointer('previous', cur);
  setPointer('pending', v);
  setPointer('current', v);
  try { fs.unlinkSync(path.join(root, 'staged')); } catch { /* none */ }
  fs.writeFileSync(path.join(root, 'restart.json'), JSON.stringify({ args: args.map(String), cwd }));
  writeState({ ...st, applied: { version: v, from: cur, at: Date.now() } });
  return { ok: true, version: v, from: cur, restartCode: RESTART_CODE };
}

/** A restart WITHOUT a version change (the same launcher protocol). */
function requestRestart({ args = [], cwd = process.cwd() } = {}) {
  const root = installRoot();
  if (!root) return { ok: false, why: 'not started by the LAIN launcher' };
  fs.writeFileSync(path.join(root, 'restart.json'), JSON.stringify({ args: args.map(String), cwd }));
  return { ok: true, restartCode: RESTART_CODE };
}

/** STARTED WELL: tell the launcher this version is healthy (it clears `pending`, so no rollback). */
function markHealthy() {
  const f = process.env.LAIN_HEALTH_FILE || process.env.NOEMA_HEALTH_FILE;
  if (!f) return false;
  try { fs.writeFileSync(f, new Date().toISOString()); } catch { return false; }
  try {
    const st = readState();
    // `applied` stays (marked healthy): the restarted session says "Updated from X" from it (update/cli.js afterRestart).
    if (st.staged && M.compare(build().version, st.staged.version) >= 0) writeState({ ...st, staged: null, available: null, applied: st.applied ? { ...st.applied, healthyAt: Date.now() } : null });
  } catch { /* the next check corrects it */ }
  return true;
}

/** Old versions: keep current and previous, remove the rest (never one that is running — Windows refuses anyway). */
function prune() {
  const root = installRoot();
  if (!root) return { removed: [] };
  const keep = new Set([pointer('current'), pointer('previous'), pointer('pending')].filter(Boolean));
  const removed = [];
  for (const v of fs.readdirSync(path.join(root, 'versions'))) {
    if (keep.has(v)) continue;
    const r = require('../safedelete').removeTree(path.join(root, 'versions', v), { within: path.join(root, 'versions') });
    if (r.ok) removed.push(v);   // else in use — removed next time
  }
  return { removed };
}

module.exports = { CHECK_MS, RESTART_CODE, PHASES, build, installRoot, settings, check, status, stage, apply, requestRestart, markHealthy, prune, readState, writeState, highestSequence };
