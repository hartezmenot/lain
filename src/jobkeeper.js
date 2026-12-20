'use strict';

/**
 * THE PROCESS BETWEEN LAIN AND A BACKGROUND SHELL — so the shell can outlive the LAIN that started it.
 *
 * `node jobkeeper.js <spec.json>`. It runs the command, writes the output to the job's log, passes it on to LAIN
 * while LAIN is there, and records the exit code in a status file a later LAIN reads (jobreattach.js).
 * stdin is the lifeline: it closes when LAIN goes. `orphan: 'keep'` carries on, `'stop'` ends the command.
 */

const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const BEAT_MS = 3000;
const LOG_MAX = 50 * 1024 * 1024;
/** LAIN's own timer fires first; this one is for when LAIN is gone. */
const TIMEOUT_GRACE_MS = 5000;

function main() {
  const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const state = { pid: process.pid, done: false, state: 'RUNNING', exitCode: null, endedAt: null, beat: 0 };
  const save = () => {
    state.beat += 1;
    const tmp = `${spec.status}.${process.pid}.tmp`;
    try { fs.writeFileSync(tmp, JSON.stringify(state)); fs.renameSync(tmp, spec.status); } catch { /* the next beat tries again */ }
  };
  let logged = 0;
  const log = (d) => {
    if (logged >= LOG_MAX) return;
    try { fs.appendFileSync(spec.log, d); logged += d.length; } catch { /* LAIN still has it */ }
  };
  for (const s of [process.stdout, process.stderr]) s.on('error', () => { s._gone = true; });   // LAIN left: EPIPE
  const pass = (to) => (d) => { log(d); if (!to._gone) { try { to.write(d); } catch { to._gone = true; } } };

  save();
  const child = spawn(spec.cmd, spec.args, { cwd: spec.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const beat = setInterval(save, BEAT_MS);
  let why = null;
  const stop = (as) => { if (why || state.done) return; why = as; require('./jobs').killTree(child); };
  const limit = setTimeout(() => { log(Buffer.from(`\n[timed out after ${Math.round(spec.timeoutMs / 1000)}s]\n`)); stop('TIMED_OUT'); }, spec.timeoutMs + TIMEOUT_GRACE_MS);
  const end = (code, signal) => {
    if (state.done) return;
    clearInterval(beat); clearTimeout(limit);
    const exit = code == null ? 128 + ((signal && os.constants.signals[signal]) || 0) : code;
    Object.assign(state, { done: true, state: why || (exit === 0 ? 'SUCCEEDED' : 'FAILED'), exitCode: exit, endedAt: Date.now() });
    save();
    process.exitCode = exit;
    process.stdin.destroy();       // nothing else holds the loop: the last output drains, then this ends
  };
  child.stdout.on('data', pass(process.stdout));
  child.stderr.on('data', pass(process.stderr));
  child.on('error', (e) => { pass(process.stderr)(Buffer.from(`could not start: ${e.message}\n`)); end(127, null); });
  child.on('close', end);

  process.stdin.on('error', () => {});
  process.stdin.on('close', () => { if (spec.orphan !== 'keep') stop('CANCELLED'); });
  process.stdin.resume();
}

if (require.main === module) main();

module.exports = { BEAT_MS };
