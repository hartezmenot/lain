'use strict';

/** A FINISHED BACKGROUND JOB STARTS THE NEXT TURN, and the limits that stop it from running on. */

const assert = require('assert');
const { test } = require('../helpers');

const bgwake = require('../../src/bgwake');
const bg = require('../../src/bgdetach');
const jobsMod = require('../../src/jobs');
const { shellPrefix, tools: shells } = require('../../src/tools/shell');

const WIN = process.platform === 'win32';
const SHELL = WIN ? 'cmd' : 'bash';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(25); }
  return false;
}

function idleApp(over = {}) {
  const started = [];
  const session = { id: 's1', turns: [], _bgResults: [] };
  const app = {
    interactive: true, wantExit: false, abort: null, dispatching: 0, session, started,
    ui: { enabled: true, panel: { visible: false }, refresh() {}, noteOutput() {}, noteSystem() {} },
    render: { notice() {} },
    jobs: { made: [], primary: () => null, changed() {},
      create(o) { const j = { id: String(this.made.length + 1), ...o, _finish(state) { if (this.state !== 'CANCELLED') this.state = state; } }; this.made.push(j); return j; } },
    startPrimary(text, opts) { started.push({ text, opts }); return { wait: async () => null }; },
    ...over,
  };
  return app;
}
const result = (over = {}) => ({ jobId: 'j1', kind: 'process', label: 'npm test', ok: true, summary: 'exit 0', tail: 'ALL GOOD', delivered: false, ...over });

module.exports = async function () {
  await test('BGWAKE: an idle session gets one turn carrying the result, and the result is delivered once', async () => {
    const app = idleApp();
    bg.rejoin(app, app.session, result());
    bg.rejoin(app, app.session, result({ jobId: 'j2', label: 'npm run lint' }));
    assert.ok(await until(() => app.started.length), 'a turn started by itself');
    assert.strictEqual(app.started.length, 1, 'two results that land together are one turn');
    assert.match(app.started[0].text, /npm test · OK[\s\S]*ALL GOOD[\s\S]*npm run lint/);
    assert.deepStrictEqual(app.started[0].opts, { sameTask: true, from: bgwake.FROM });
    assert.strictEqual(bg.takeContext(app.session), '', 'nothing is left to deliver twice');
  });

  await test('BGWAKE: never while busy, never in another session, never for a job the person cancelled', () => {
    const queued = (over) => { const a = idleApp(over); a.session._bgResults = [result()]; return a; };
    for (const over of [{ abort: {} }, { dispatching: 1 }, { pendingAsk: {} }]) {
      const app = queued(over);
      assert.strictEqual(bgwake.wake(app, app.session), null);
      clearTimeout(app._bgWakeTimer);
      assert.strictEqual(app.session._bgResults[0].delivered, false, 'still queued');
    }
    assert.strictEqual(bgwake.wake(queued(), { id: 'other', _bgResults: [result()] }), null, 'another session is in front');
    const cancelled = idleApp();
    cancelled.session._bgResults = [result({ cancelled: true })];
    assert.strictEqual(bgwake.schedule(cancelled, cancelled.session), false);
    const print = queued({ interactive: false });
    assert.strictEqual(bgwake.schedule(print, print.session), false, '-p waits for its own jobs');
  });

  await test('BGWAKE: an interrupted turn, a provider failure and a long unattended chain all wait for the person', () => {
    assert.match(bgwake.heldBy({ turns: [{ stopReason: 'aborted' }] }), /interrupted/);
    assert.match(bgwake.heldBy({ turns: [{ providerFailure: { kind: 'QUOTA' } }] }), /provider/);
    const chain = Array.from({ length: bgwake.MAX_CHAIN }, () => ({ from: bgwake.FROM }));
    assert.match(bgwake.heldBy({ turns: chain }), /in a row/);
    assert.strictEqual(bgwake.heldBy({ turns: [...chain, { from: null }] }), null, 'a typed message resets it');
  });

  await test('BGWAKE: a refused start gives the result back', () => {
    const app = idleApp({ startPrimary: () => null });
    app.session._bgResults = [result()];
    assert.strictEqual(bgwake.wake(app, app.session), null);
    assert.strictEqual(app.session._bgResults[0].delivered, false);
  });

  await test('BG: at LAIN\'s own foreground limit the command moves to the background and its result still arrives', async () => {
    const app = idleApp();
    const run = require('../../src/tools/shell').run;
    const cmd = WIN ? 'ping -n 3 127.0.0.1 >nul & echo LATE' : 'sleep 1.5; echo LATE';
    const r = await run(cmd, { shell: SHELL, cwd: process.cwd(), timeoutMs: 300, detach: { app, label: cmd, onTimeout: true } });
    assert.strictEqual(r.detached, true, r.output);
    assert.strictEqual(app.jobs.made[0].state, 'RUNNING');
    assert.ok(await until(() => app.started.length), 'its end started a turn');
    assert.match(app.started[0].text, /· OK ·[\s\S]*LATE/);
    assert.strictEqual(app.jobs.made[0].state, 'SUCCEEDED');
  });

  await test('BG: a command holding the calls sent beside it moves to the background; a short one, or another turn\'s, stays', async () => {
    const app = idleApp();
    const cmd = WIN ? 'ping -n 3 127.0.0.1 >nul & echo LATE' : 'sleep 1.5; echo LATE';
    const p = require('../../src/tools/shell').run(cmd, { shell: SHELL, cwd: process.cwd(), timeoutMs: 20000, detach: { app, label: cmd, turnId: 't1' } });
    assert.ok(await until(() => bg.running(app).length));
    assert.strictEqual(bg.releaseHeld(app, app.session, 't1'), null, 'not held long enough');
    assert.strictEqual(bg.releaseHeld(app, app.session, 't2', 0), null, 'another turn');
    assert.ok(bg.releaseHeld(app, app.session, 't1', 0));
    assert.strictEqual((await p).detached, true);
    assert.ok(await until(() => app.started.length), 'its result still arrives');
    assert.match(app.started[0].text, /LATE/);
  });

  await test('BG: a runtime turn gets a finished background result with its next tool result, once', async () => {
    const app = idleApp({ interactive: false });
    app.session.cwd = process.cwd();
    app.session._bgResults = [result()];
    const call = () => require('../../src/lainmcp').callTool(app, app.session, 't1', null, 'list_dir', { path: '.' });
    assert.match((await call()).content[0].text, /package\.json[\s\S]*<lain-context>[\s\S]*ALL GOOD/);
    assert.ok(!/ALL GOOD/.test((await call()).content[0].text), 'delivered once');
  });

  await test('BG: a limit the caller named still stops the command', async () => {
    const app = idleApp();
    const cmd = WIN ? 'ping -n 20 127.0.0.1' : 'sleep 19';
    const r = await shells[WIN ? 'run_cmd' : 'run_bash'].run({ command: cmd, timeout_ms: 400 }, { app, session: app.session, cwd: process.cwd() });
    assert.ok(!r.detached && r.isError, r.output);
    assert.strictEqual(app.jobs.made.length, 0);
  });

  await test('JOB: past its check-in a job reports STILL RUNNING and goes on to finish', async () => {
    const app = idleApp();
    const job = new jobsMod.Jobs({}).start({ command: WIN ? 'ping -n 3 127.0.0.1 >nul' : 'sleep 1.2', shell: shellPrefix(SHELL), cwd: process.cwd(), checkInMs: 200,
      onOverdue: (j) => bg.stillRunning(app, app.session, { jobId: j.id, label: 'long', elapsedMs: j.elapsedMs, tail: '' }) });
    assert.ok(await until(() => app.started.length), 'the model is told');
    assert.match(app.started[0].text, /STILL RUNNING/);
    assert.strictEqual((await job.wait()).state, jobsMod.STATE.SUCCEEDED, 'and the job was left alone');
  });

  if (!WIN) {
    await test('JOB: cancelling ends what the shell started, not just the shell', async () => {
      const job = new jobsMod.Jobs({}).start({ command: 'sleep 31.7 & echo pid=$!; wait; echo after', shell: shellPrefix(SHELL), cwd: process.cwd() });
      assert.ok(await until(() => /pid=\d+/.test(job.output)), job.output);
      const pid = Number(/pid=(\d+)/.exec(job.output)[1]);
      job.cancel('stopped');
      const gone = () => { try { process.kill(pid, 0); return false; } catch { return true; } };
      assert.ok(await until(gone, 3000), `child ${pid} outlived its cancelled job`);
    });
  }
};
