'use strict';

/** LAIN NEVER STARTS A LOCAL MODEL SERVER: the person does.
 *
 *  `local.strata.engines` in config.json maps each local model name (without `strata/`) to the person's
 *  own systemd user service (Linux). Picking a local model stops the other configured engines, and when
 *  its server is not answering, says how to start it on THIS machine (startHint). Picking an online model
 *  stops them all.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function engines(app) {
  try { return require('./local/strata').engines(app); } catch { return {}; }
}
function targetFor(app, modelId) {
  const id = String(modelId || '');
  if (!id.startsWith('strata/')) return null;
  const map = engines(app);
  return map[id.slice(7)] || null;
}

async function serving(app, modelId, fetchFn) {
  const name = String(modelId || '').replace(/^strata\//, '');
  try {
    if (name.startsWith('ollama/')) return (await fetchFn(`${require('./local/ollama').endpoint(app).url}/api/version`, { signal: AbortSignal.timeout(1000) })).ok;
    const r = await fetchFn(`${require('./local/strata').endpoint(app).url}/models`, { signal: AbortSignal.timeout(1000) });
    if (!r.ok) return false;
    const body = await r.json();
    const list = body && Array.isArray(body.data) ? body.data : [];
    return list.some((m) => m && (m.id === name || m.id === `strata/${name}`));
  } catch { return false; }
}

function systemctl(args) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn('systemctl', ['--user', ...args], { stdio: 'ignore', windowsHide: true }); }
    catch (e) { resolve({ ok: false, why: e.message }); return; }
    child.on('error', (e) => resolve({ ok: false, why: e.message }));
    child.on('exit', (code) => resolve({ ok: code === 0, code }));
  });
}

/** Is `name` on PATH? Reads the folders; runs nothing. */
function onPath(name, { env = process.env, platform = process.platform } = {}) {
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  for (const dir of String(env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':')) {
    if (dir && exts.some((x) => { try { return fs.statSync(path.join(dir, name + x)).isFile(); } catch { return false; } })) return true;
  }
  return false;
}

/** HOW THIS PERSON STARTS THIS MODEL: their own service first, then the runtime found on this machine. */
function startHint(app, modelId, { platform = process.platform, has = (n) => onPath(n, { platform }) } = {}) {
  const id = String(modelId || '');
  if (id.startsWith('ollama/')) {
    if (has('ollama')) return 'run: ollama serve';
    return platform === 'linux' ? 'install Ollama, then run: ollama serve' : 'open the Ollama app';
  }
  if (!id.startsWith('strata/')) return null;
  const unit = targetFor(app, id);
  if (unit && platform === 'linux') return `run: systemctl --user start ${unit}`;
  const url = require('./local/strata').endpoint(app).url;
  let port = '8080';
  try { port = new URL(url).port || port; } catch { /* the default port */ }
  if (has('llama-server')) return `run: llama-server -m <your model>.gguf --port ${port} --jinja`;
  if (has('lms')) return `run: lms server start --port ${port}`;
  return `start your model server so it answers at ${url}`;
}

/** Follow a model pick: free the other engines, never start one. `needsStart` carries the hint. */
async function sync(app, modelId, { run = null, fetchFn = fetch, platform = process.platform, has } = {}) {
  const stopped = [];
  const target = targetFor(app, modelId);
  if (platform === 'linux') {
    const exec = run ? (args) => Promise.resolve(run(args)) : systemctl;
    for (const u of new Set(Object.values(engines(app)))) {
      if (u === target) continue;
      // eslint-disable-next-line no-await-in-loop -- one unit at a time, so the port and memory are free
      const r = await exec(['stop', u]);
      if (r && r.ok) stopped.push(u);
    }
  }
  if (!/^(strata|ollama)\//.test(String(modelId || ''))) return { ok: true, action: 'stopped', stopped };
  if (await serving(app, modelId, fetchFn)) return { ok: true, action: 'kept', stopped };
  return { ok: true, action: 'needsStart', stopped, hint: startHint(app, modelId, { platform, ...(has ? { has } : {}) }) };
}

module.exports = { sync, serving, startHint, targetFor, engines };
