'use strict';

/** LOCAL-MODEL AUTO-CALIBRATION — the engine tunes itself once; LAIN surfaces it.
 *
 *  RustingStrata measures the best prefill chunk / MTP drafts / short-prompt threshold
 *  for a model on this machine (`rustingstrata calibrate --model <file>`, a few
 *  minutes) and writes a per-model calibration file that later loads read
 *  automatically. Until that file exists the engine runs its generic defaults —
 *  visibly slower prefill. The running server reports the state itself
 *  (`GET /api/models` → `options.calibrated`, plus the loaded model's path), so
 *  LAIN never guesses at the engine's private file layout: it asks the server,
 *  and `lain calibrate` runs the engine's own calibrator in the foreground.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

/** Where the RustingStrata binary lives, in the order a person would expect. */
function findBinary(env = process.env, home = os.homedir()) {
  const candidates = [
    env.LAIN_RUSTINGSTRATA_BIN,
    path.join(home, 'bin', 'rustingstrata'),
    path.join(home, '.local', 'bin', 'rustingstrata'),
    path.join(home, '.cargo', 'bin', 'rustingstrata'),
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch { /* keep looking */ }
  }
  try {
    const found = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['rustingstrata'], { encoding: 'utf8' });
    const first = String(found.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    if (first) return first;
  } catch { /* not on PATH */ }
  return null;
}

/** The server's own view: calibrated or not, and which model file is loaded. */
async function probe(app, { fetchFn = fetch } = {}) {
  const strata = require('./strata');
  const ep = strata.endpoint(app || null);
  const origin = ep.url.replace(/\/v1\/?$/, '');
  try {
    const r = await fetchFn(`${origin}/api/models`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return { calibrated: null, modelPath: null, endpoint: ep.url, why: `HTTP ${r.status} — this server does not report calibration` };
    const body = await r.json();
    const calibrated = body && body.options && typeof body.options.calibrated === 'boolean' ? body.options.calibrated : null;
    const loaded = ((body && body.models) || []).find((m) => m && m.loaded);
    return { calibrated, modelPath: (loaded && loaded.id) || null, endpoint: ep.url, why: null };
  } catch (e) {
    return { calibrated: null, modelPath: null, endpoint: ep.url, why: (e && e.message) || 'no server answered' };
  }
}

/** Run the engine's calibrator for the currently loaded model. Foreground by design:
 *  calibration is a few minutes of GPU benchmarking the person should watch finish. */
async function run(app, { spawnFn = spawnSync, fetchFn = fetch, out = process.stdout } = {}) {
  const p = await probe(app, { fetchFn });
  if (p.calibrated === true) return { ok: true, already: true, modelPath: p.modelPath };
  if (!p.modelPath) return { ok: false, why: `no model is loaded on ${p.endpoint} — load one first, then calibrate` };
  const bin = findBinary();
  if (!bin) return { ok: false, why: 'rustingstrata binary not found (looked in ~/bin, ~/.local/bin, ~/.cargo/bin and PATH; set LAIN_RUSTINGSTRATA_BIN to override)' };
  out.write(`Calibrating ${path.basename(p.modelPath)} on this machine — a few minutes of benchmarking; the result is written for later loads.\n`);
  const r = spawnFn(bin, ['calibrate', '--model', p.modelPath], { stdio: 'inherit' });
  const code = r && typeof r.status === 'number' ? r.status : 1;
  return { ok: code === 0, code, modelPath: p.modelPath };
}

module.exports = { findBinary, probe, run };
