'use strict';

/**
 * A RENTED RUNPOD MACHINE IS WATCHED BY LAIN ITSELF. While LAIN is open and the Runpod MCP server is signed in, LAIN reads
 * the pod list and each running pod's GPU and CPU use. A pod that bills while doing nothing is said to the person, and to
 * the model when this conversation is about that pod. It only ever READS: stopping or deleting is a decision, not a timer.
 */

const FIRST_MS = 20 * 1000;
const BUSY_MS = 2 * 60 * 1000;            // a pod is running: a look every two minutes
const QUIET_MS = 10 * 60 * 1000;          // none is: often enough to notice one started elsewhere
const IDLE_AFTER_MS = 10 * 60 * 1000;     // idle on every look for this long (a download or a model load is shorter, or uses the CPU)
const AGAIN_MS = 30 * 60 * 1000;          // still idle: said again this often
const GPU_IDLE = 3; const CPU_IDLE = 10;  // percent

const mins = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 120 ? `${m} min` : `${Math.round(m / 60)} h`; };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clean = (s) => String(s || '').replace(/[^\w .:-]/g, '').slice(0, 60);   // a pod's name is text from outside

/** true: doing nothing · false: working · null: Runpod did not say. */
function idle(pod) {
  const r = pod && pod.runtime;
  const gpu = num(r && r.gpu_util); const cpu = num(r && r.cpu_util);
  if (pod.gpu ? gpu === null : cpu === null) return null;
  return (!pod.gpu || gpu <= GPU_IDLE) && (cpu === null || cpu <= CPU_IDLE);
}

/** The decisions, without a clock or a network: step(pods, now) → [{ pod, say, wake, level }]. */
function tracker() {
  const seen = new Map();   // pod id -> { since, saidAt, stopped }
  return {
    step(pods, now) {
      const out = [];
      for (const id of [...seen.keys()]) if (!pods.some((p) => p.id === id)) seen.delete(id);
      for (const pod of pods) {
        const s = seen.get(pod.id) || { since: null, saidAt: null, stopped: false };
        seen.set(pod.id, s);
        const name = `Runpod pod "${clean(pod.name) || clean(pod.id)}"`;
        if (pod.status === 'EXITED') {
          s.since = null; s.saidAt = null;
          const disk = pod.mounts && pod.mounts.persistent && num(pod.mounts.persistent.size);
          if (disk && !s.stopped) out.push({ pod, level: 'warn', wake: false, say: `${name} is stopped but not deleted. Its ${disk} GB disk still costs money.` });
          s.stopped = true;
          continue;
        }
        s.stopped = false;
        const is = pod.status === 'RUNNING' ? idle(pod) : false;
        if (is === null) continue;   // not reported: neither idle nor working
        if (!is) { s.since = null; s.saidAt = null; continue; }
        if (s.since === null) s.since = now;
        if (now - s.since < IDLE_AFTER_MS || (s.saidAt !== null && now - s.saidAt < AGAIN_MS)) continue;
        const cost = num(pod.cost);
        out.push({ pod, level: 'warn', wake: s.saidAt === null,
          say: `${name} has been idle for ${mins(now - s.since)} and is still billing${cost ? ` $${cost.toFixed(2)} an hour` : ''}. Stop or delete it if its work is done and saved.` });
        s.saidAt = now;
      }
      return out;
    },
  };
}

/** The Runpod server's id, when there is one LAIN may read from. */
function serverOf(app) {
  const reg = require('../mcpreg');
  const mcp = require('../integrations').store(app).mcp;
  return Object.keys(mcp).find((id) => {
    let host = ''; try { host = new URL(mcp[id].url || '').hostname; } catch { host = ''; }
    return (/(^|\.)runpod\.(io|ai)$/i.test(host) || id === 'runpod') && reg.health(app, id).state !== 'DISABLED'
      && ['list-pods', 'get-pod'].every((n) => reg.toolsOf(id).some((t) => t.name === n && t.readOnly && !t.destructive));
  }) || null;
}

async function ask(app, id, tool, input) {
  const r = await require('../mcpreg').call(app, id, tool, input);
  if (r.isError) throw new Error(r.output);
  return JSON.parse(r.output);
}

/** Every pod, with live use for the running ones. Throws when Runpod could not be read. */
async function read(app, id) {
  const pods = [];
  let cursor;
  for (let page = 0; page < 10; page++) {
    const l = await ask(app, id, 'list-pods', cursor ? { limit: 20, cursor } : { limit: 20 });   // eslint-disable-line no-await-in-loop
    pods.push(...(Array.isArray(l.pods) ? l.pods : []));
    cursor = l.pagination && l.pagination.hasNextPage ? l.pagination.nextCursor : null;
    if (!cursor) break;
  }
  return Promise.all(pods.map(async (p) => {
    if (p.status !== 'RUNNING') return p;
    try { const one = await ask(app, id, 'get-pod', { id: p.id }); return one.pod || one; } catch { return p; }   // unknown use, never "idle"
  }));
}

/** Is this conversation about that pod? Only then is its model told: another window's pod is not its business. */
function concerns(session, pod) {
  const text = JSON.stringify([(session && session.messages) || [], ((session && session.turns) || []).slice(-50)]);
  return [pod.id, pod.name].some((x) => String(x || '').length >= 6 && text.includes(String(x)));
}

function speak(app, { pod, say, wake, level }) {
  app.ui.noteSystem(say, level);
  try { require('../notify').attention(app, 'BACKGROUND_UPDATE', say, { jobId: 'runpod' }); } catch { /* best effort */ }
  if (!wake || !concerns(app.session, pod)) return;
  require('../bgdetach').progress(app, app.session, { jobId: 'runpod', label: 'Runpod watch', say,
    line: `pod ${clean(pod.id)}: GPU ${num(pod.runtime && pod.runtime.gpu_util) ?? '?'}%, CPU ${num(pod.runtime && pod.runtime.cpu_util) ?? '?'}%. Look at it now. If you started it for this task and its results are saved off the pod, end the billing and confirm it is gone; otherwise tell the person.` });
}

/** Watch for as long as the terminal is open. */
function start(app, { firstMs = FIRST_MS, busyMs = BUSY_MS, quietMs = QUIET_MS } = {}) {
  if (!app || app._runpodWatch || !app.interactive || !app.ui || !app.ui.enabled) return false;
  const w = { timer: null, track: tracker(), running: false, blind: false };
  app._runpodWatch = w;
  const again = (ms) => { if (app._runpodWatch !== w) return; w.timer = setTimeout(look, ms); if (w.timer.unref) w.timer.unref(); };
  async function look() {
    if (app.wantExit) { stop(app); return; }
    try {
      const id = serverOf(app);
      if (id) {
        const pods = await read(app, id);
        if (app._runpodWatch !== w) return;
        w.running = pods.some((p) => p.status === 'RUNNING'); w.blind = false;
        for (const o of w.track.step(pods, Date.now())) speak(app, o);
      } else w.running = false;
    } catch {
      // A POD WAS RUNNING AND NOW NOBODY IS LOOKING: that is worth a line, once.
      if (w.running && !w.blind && app._runpodWatch === w) { w.blind = true; app.ui.noteSystem('LAIN cannot read Runpod right now, and a pod was running at the last look. Check it at console.runpod.io.', 'warn'); }
    }
    again(w.running ? busyMs : quietMs);
  }
  again(firstMs);
  return true;
}

function stop(app) { const w = app && app._runpodWatch; if (w) { clearTimeout(w.timer); app._runpodWatch = null; } }

module.exports = { start, stop, tracker, idle, read, serverOf, concerns, IDLE_AFTER_MS, AGAIN_MS };
