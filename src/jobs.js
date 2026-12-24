'use strict';

/** WORK THAT OUTLIVES A TOOL CALL — so a long command cannot mute the model. */

const { spawn, spawnSync } = require('child_process');

const STATE = Object.freeze({
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  SUCCEEDED: 'SUCCEEDED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  TIMED_OUT: 'TIMED_OUT',
});

/** States in which a job is over and its result will not change. */
const FINAL = new Set([STATE.SUCCEEDED, STATE.FAILED, STATE.CANCELLED, STATE.TIMED_OUT]);

/** How much of a job's output is kept. Enough to diagnose; never unbounded. */
const MAX_OUTPUT = 200_000;
const LOG_MAX = 50 * 1024 * 1024;   // a job's log file stops growing here
/** Jobs kept after they finish, so a result can still be read. */
const MAX_KEPT = 20;
/** Nothing runs forever unattended. */
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
/** With no limit named by the caller, DEFAULT_TIMEOUT_MS is a check-in (`onOverdue`) and this is the end. */
const OVERDUE_CAP_MS = 2 * 60 * 60 * 1000;

/** End a job AND what it started: `a && b` runs under a shell whose death leaves `b` going. */
function killTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 15000 }); return; }
    const r = spawnSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8', timeout: 5000 });
    const pairs = String(r.stdout || '').trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
    const tree = [child.pid];
    for (let i = 0; i < tree.length; i++) for (const [pid, ppid] of pairs) if (ppid === tree[i] && !tree.includes(pid)) tree.push(pid);
    for (const pid of tree.slice(1)) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  } catch { /* the shell itself is still stopped below */ }
  try { child.kill(); } catch { /* already gone */ }
}

/** Python holds its prints back when no terminal is there; a job is watched while it runs, so it must not. */
function liveEnv() { return { PYTHONUNBUFFERED: '1', ...process.env }; }

let seq = 0;
/** Ids a resumed session already used. */
function reserve(ids) { for (const id of ids || []) { const n = /^j(\d+)$/.exec(String(id)); if (n) seq = Math.max(seq, Number(n[1])); } }

class Job {
  constructor({ command, shell, cwd, timeoutMs, logDir = null, onOverdue = null, checkInMs = DEFAULT_TIMEOUT_MS, orphan = null, id = null }) {
    if (!id) seq += 1;
    this.id = id || `j${seq}`;
    // THE WHOLE OUTPUT, streamed to a file under the session folder (S7); memory keeps a bounded copy.
    this.logFile = logDir ? require('path').join(logDir, `${this.id}.log`) : null;
    this.logBytes = 0;
    /** Run under jobkeeper.js, which writes the log: 'keep' may outlive LAIN, 'stop' ends with it. Null: a plain child. */
    this.orphan = this.logFile ? orphan : null;
    this.statusFile = this.orphan ? this.logFile.replace(/\.log$/, '.status.json') : null;
    this.released = false;
    this.command = String(command);
    this.shell = shell;
    this.cwd = cwd;
    this.state = STATE.QUEUED;
    this.exitCode = null;
    this.output = '';
    this.truncated = false;
    this.startedAt = null;
    this.endedAt = null;
    this.onOverdue = timeoutMs ? null : onOverdue;
    this.checkInMs = checkInMs;
    this._checkIn = null;
    this.timeoutMs = timeoutMs || (onOverdue ? OVERDUE_CAP_MS : DEFAULT_TIMEOUT_MS);
    this.child = null;
    this._waiters = [];
    this._timer = null;
    /** PER-JOB OUTPUT SUBSCRIBERS. */
    this._subs = [];
  }

  /** Subscribe to this job's output. */
  on(event, fn) {
    if (event !== 'output' || typeof fn !== 'function') return () => {};
    this._subs.push(fn);
    return () => { this._subs = this._subs.filter((s) => s !== fn); };
  }

  get elapsedMs() {
    if (!this.startedAt) return 0;
    return (this.endedAt || Date.now()) - this.startedAt;
  }

  get done() { return FINAL.has(this.state); }

  _append(chunk) {
    if (this.logFile && !this.orphan && this.logBytes < LOG_MAX) {
      const s = String(chunk);
      try { require('fs').appendFileSync(this.logFile, s); this.logBytes += Buffer.byteLength(s); } catch { /* memory still has it */ }
    }
    if (this.output.length >= MAX_OUTPUT) { this.truncated = true; return; }
    this.output += String(chunk);
    if (this.output.length > MAX_OUTPUT) {
      this.output = this.output.slice(0, MAX_OUTPUT);
      this.truncated = true;
    }
  }

  /** LAIN's own words about a job: in its output, and in its log whoever writes that. */
  _note(text) {
    this._append(text);
    if (this.orphan) { try { require('fs').appendFileSync(this.logFile, text); } catch { /* memory still has it */ } }
  }

  /** Output arrived, from our child or from the log of a job taken back (jobreattach.js). */
  take(d, onEvent) {
    this._append(d);
    // The OUTPUT pane is fed as the bytes arrive, so a running suite is
    // watchable rather than a blank pane until it ends.
    if (onEvent) onEvent(this);
    // AND ANYONE WATCHING THIS PARTICULAR JOB.
    for (const s of this._subs) {
      try { s(d, this); } catch { /* an observer's bug is not the job's */ }
    }
  }

  /** May this one go on without LAIN? A monitor is LAIN watching, so it may not. */
  get keepable() { return this.orphan === 'keep' && this.kind !== 'monitor' && !this.done; }

  /** LET GO: LAIN is leaving and the command stays. */
  release() {
    if (!this.keepable) return false;
    this.released = true;
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (this._checkIn) { clearTimeout(this._checkIn); this._checkIn = null; }
    this._subs = [];
    const c = this.child;
    if (c && c.unref) { for (const s of [c.stdin, c.stdout, c.stderr]) { try { s.destroy(); } catch { /* closed */ } } c.unref(); }
    return true;
  }

  /** Settle once, and wake everything waiting. */
  _finish(state, code = null) {
    if (this.done) return;
    this.state = state;
    this.exitCode = code;
    this.endedAt = Date.now();
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (this._checkIn) { clearTimeout(this._checkIn); this._checkIn = null; }
    const waiters = this._waiters;
    this._waiters = [];
    for (const w of waiters) w(this.summary());
  }

  start(onEvent) {
    const [cmd, args] = this.shell;
    try {
      if (this.orphan) {
        const fs = require('fs');
        const spec = this.logFile.replace(/\.log$/, '.spec.json');
        fs.writeFileSync(this.logFile, '');
        fs.rmSync(this.statusFile, { force: true });
        fs.writeFileSync(spec, JSON.stringify({ cmd, args: [...args, this.command], cwd: this.cwd, log: this.logFile, status: this.statusFile, orphan: this.orphan, timeoutMs: this.timeoutMs }), { mode: 0o600 });
        this.child = spawn(process.execPath, [require.resolve('./jobkeeper'), spec], {
          cwd: this.cwd, env: liveEnv(), windowsHide: true, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
        });
        this.child.stdin.on('error', () => {});
      } else {
        this.child = spawn(cmd, [...args, this.command], {
          cwd: this.cwd, env: liveEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        });
      }
    } catch (e) {
      this._append(`could not start: ${e.message}\n`);
      this._finish(STATE.FAILED, null);
      return this;
    }
    this.state = STATE.RUNNING;
    this.startedAt = Date.now();
    const take = (d) => this.take(d, onEvent);
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', take);
    this.child.stderr.on('data', take);
    this.child.on('error', (e) => { this._append(`\n${e.message}\n`); this._finish(STATE.FAILED, null); if (onEvent) onEvent(this); });
    this.child.on('close', (code) => {
      if (this.done || this.released) return;      // cancelled, timed out, or left running
      this._finish(code === 0 ? STATE.SUCCEEDED : STATE.FAILED, code);
      if (onEvent) onEvent(this);
    });
    this._timer = setTimeout(() => {
      if (this.done) return;
      killTree(this.child);
      this._note(`\n[timed out after ${Math.round(this.timeoutMs / 1000)}s]\n`);
      this._finish(STATE.TIMED_OUT, null);
      if (onEvent) onEvent(this);
    }, this.timeoutMs);
    if (this._timer.unref) this._timer.unref();
    if (this.onOverdue) {
      this._checkIn = setTimeout(() => { if (!this.done) { try { this.onOverdue(this); } catch { /* the job goes on */ } } }, this.checkInMs);
      if (this._checkIn.unref) this._checkIn.unref();
    }
    return this;
  }

  /** Resolve when the job ends — ON THE EVENT, never on a timer. */
  wait(limitMs = null) {
    if (this.done) return Promise.resolve(this.summary());
    return new Promise((resolve) => {
      this._waiters.push(resolve);
      if (!limitMs) return;
      const t = setTimeout(() => {
        this._waiters = this._waiters.filter((w) => w !== resolve);
        resolve(this.summary());               // still RUNNING, honestly
      }, limitMs);
      if (t.unref) t.unref();
    });
  }

  cancel(why = 'cancelled') {
    if (this.done) return this.summary();
    killTree(this.child);
    this._note(`\n[${why}]\n`);
    this._finish(STATE.CANCELLED, null);
    return this.summary();
  }

  /** The last `n` lines — what a person actually wants to see. */
  tail(n = 40) {
    let text = this.output;
    if (this.truncated && this.logFile) {   // the true end is in the file
      try { const fs = require('fs'); const size = fs.statSync(this.logFile).size; const fd = fs.openSync(this.logFile, 'r'); const len = Math.min(size, 64 * 1024); const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, size - len); fs.closeSync(fd); text = b.toString('utf8'); } catch { text = this.output; }
    }
    const lines = text.split('\n');
    return lines.slice(Math.max(0, lines.length - n)).join('\n');
  }

  summary() {
    return {
      id: this.id,
      state: this.state,
      command: this.command,
      exitCode: this.exitCode,
      elapsedMs: this.elapsedMs,
      bytes: this.output.length,
      truncated: this.truncated,
      done: this.done,
    };
  }
}

/** Every job of this session. */
class Jobs {
  constructor({ onEvent = null } = {}) {
    this.list = [];
    this.onEvent = onEvent;
  }

  start({ command, shell, cwd, timeoutMs, logDir = null, onOverdue = null, checkInMs, orphan = null }) {
    const job = new Job({ command, shell, cwd, timeoutMs, logDir, onOverdue, checkInMs, orphan });
    this._hold(job);
    return job.start(this.onEvent);
  }

  /** A job an earlier LAIN left running, under the id it has always had. jobreattach.js follows it. */
  adopt(rec) {
    const job = new Job({ command: rec.command, shell: null, cwd: rec.cwd, id: rec.id });
    Object.assign(job, { logFile: rec.log, statusFile: rec.status, orphan: 'keep', label: rec.label || null, state: STATE.RUNNING, startedAt: Date.parse(rec.startedAt) || Date.now() });
    job.child = { pid: rec.pid, kill() { process.kill(rec.pid); } };
    this.list = this.list.filter((j) => j.id !== job.id);
    this._hold(job);
    return job;
  }

  _hold(job) {
    this.list.push(job);
    // Finished jobs are kept so a result can still be read, but not forever.
    while (this.list.length > MAX_KEPT) {
      const oldest = this.list.findIndex((j) => j.done);
      if (oldest < 0) break;
      this.list.splice(oldest, 1);
    }
  }

  get(id) { return this.list.find((j) => j.id === String(id)) || null; }
  running() { return this.list.filter((j) => !j.done && !j.released); }
  all() { return this.list.slice(); }

  /** Let go of every shell that can run without LAIN. Returns them. */
  releaseAll() { return this.running().filter((j) => j.release()); }

  /** Stop everything. Called when the session ends; never leaves an orphan. */
  stopAll(why = 'the session ended') {
    for (const j of this.running()) j.cancel(why);
    return true;
  }
}

module.exports = { Jobs, Job, reserve, killTree, STATE, FINAL, MAX_OUTPUT, MAX_KEPT, DEFAULT_TIMEOUT_MS, OVERDUE_CAP_MS };
