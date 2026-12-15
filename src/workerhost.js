'use strict';

/** THE CLIENT FOR THE WORKER HOST (workerhostmain.js) — the only thing in LAIN that talks to it. */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const TIMEOUT_MS = 3000;
/** The wire version this client speaks — MUST match `VERSION` in workerhostmain.js
 *  (bump both together). A host announcing a different version is stale: endpoint()
 *  hides it and ensure() retires it, instead of speaking a protocol it may not have. */
const PROTOCOL_VERSION = 1;

function dir() {
  if (process.env.LAIN_WORKERHOST_DIR) return path.resolve(process.env.LAIN_WORKERHOST_DIR);
  return path.join(require('./supervisor').stateDir(), '..', 'workerhost');
}

/** A named pipe on Windows, a unix socket elsewhere — never a TCP port. */
function pipeName(d = dir()) {
  const h = crypto.createHash('sha1').update(path.resolve(d).toLowerCase()).digest('hex').slice(0, 12);
  return process.platform === 'win32' ? `\\\\.\\pipe\\lain-workerhost-${h}` : path.join(d, 'host.sock');
}

function alive(pid) { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

/** The live host's record, or null. The pid is the truth; the file is a hint.
 *  A record announcing another wire version is stale and reads as absent. */
function endpoint(d = dir()) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(d, 'endpoint.json'), 'utf8'));
    if (!v || !v.pid || !alive(v.pid)) return null;
    if (v.version != null && v.version !== PROTOCOL_VERSION) return null;
    return v;
  } catch { return null; }
}

/** One request, one reply (framing: pipeclient.js, shared with the supervisor).
 *  `{ok:false, error}` when nothing answers — never an exception. */
function send(msg, { timeoutMs = TIMEOUT_MS, d = dir() } = {}) {
  return require('./pipeclient').send({ socket: pipeName(d) }, { client: process.pid, ...msg }, { timeoutMs, label: 'worker host' });
}

function spawnHost(d) {
  const child = spawn(process.execPath, [require.resolve('./workerhostmain'), '--dir', d], {
    detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, LAIN_WORKERHOST_DIR: d },
  });
  child.on('error', () => { /* reported by the readiness poll */ });
  child.unref();
}

/** MAKE SURE A HOST IS RUNNING. A host on another wire version is retired and replaced. */
const starting = new Map();
function ensure({ d = dir(), startTimeoutMs = 8000 } = {}) {
  if (starting.has(d)) return starting.get(d);
  const p = (async () => {
    const first = await send({ op: 'ping' }, { d, timeoutMs: 800 });
    if (first.ok && first.version === PROTOCOL_VERSION) return { running: true, pid: first.pid, started: false };
    if (first.ok) await send({ op: 'shutdown', why: 'stale wire version' }, { d, timeoutMs: 1500 }).catch(() => null);
    try { fs.mkdirSync(d, { recursive: true }); } catch { /* reported below */ }
    try { spawnHost(d); } catch (e) { return { running: false, why: `could not start the worker host: ${e.message}` }; }
    const until = Date.now() + startTimeoutMs;
    while (Date.now() < until) {
      const pong = await send({ op: 'ping' }, { d, timeoutMs: 500 });
      if (pong.ok && pong.version === PROTOCOL_VERSION) return { running: true, pid: pong.pid, started: true };
      if (pong.ok) {   // a stale host answered first (or the old one is still closing down)
        await send({ op: 'shutdown', why: 'stale wire version' }, { d, timeoutMs: 1500 }).catch(() => null);
        try { spawnHost(d); } catch { /* the poll reports it */ }
      }
      await new Promise((r) => setTimeout(r, 60));
    }
    return { running: false, why: 'the worker host did not answer in time' };
  })().finally(() => starting.delete(d));
  starting.set(d, p);
  return p;
}

/** Start a worker's load in the host; resolves when the host has ACCEPTED it, not when it is hot. */
async function load(id, spec, opts = {}) {
  const up = await ensure();
  if (!up.running) return { ok: false, state: 'UNAVAILABLE', why: up.why };
  return send({ op: 'load', id, spec, ...opts });
}

/** Block until a worker is hot. For benchmarks and diagnostics — never from a turn. */
function wait(id, timeoutMs = 10 * 60 * 1000) { return send({ op: 'wait', id, timeoutMs }, { timeoutMs: timeoutMs + 5000 }); }

/** ONE BOUNDED REQUEST to a worker. */
function call(id, req, { timeoutMs = 20000, availableWithinMs = 0 } = {}) {
  return send({ op: 'call', id, req, timeoutMs, availableWithinMs }, { timeoutMs: timeoutMs + availableWithinMs + 2000 });
}

function status({ measure = false } = {}) { return send({ op: 'status', measure }, { timeoutMs: measure ? 30000 : TIMEOUT_MS }); }
function unload(id, why = 'requested') { return send({ op: 'unload', id, why }); }
function shutdown(why = 'requested') { return send({ op: 'shutdown', why }); }

/** Every start this process has in flight — for teardown, which must not race a host that is still booting. */
function pending() { return Promise.all([...starting.values()]); }

module.exports = { dir, pipeName, endpoint, send, ensure, load, wait, call, status, unload, shutdown, alive, pending, PROTOCOL_VERSION };
