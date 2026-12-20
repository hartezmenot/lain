'use strict';

/** BACKGROUND SHELLS AND QUITTING: asked about, kept or killed, and taken back by the next LAIN under the same id. */

const assert = require('assert');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { test, tmpdir } = require('../helpers');
const inflight = require('../../src/inflight');

const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
const out = () => ({ write() {}, on() {}, columns: 100, rows: 30, isTTY: false });

/** A LAIN that starts `command` in the background and leaves, in its own process. Returns the saved session's id. */
function lainThatLeaves(command, jobs, { interactive = true, die = false } = {}) {
  const code = `
    const { App } = require(${JSON.stringify(require.resolve('../../src/app'))});
    const app = new App({ out: { write() {}, on() {}, columns: 100, rows: 30, isTTY: false }, interactive: ${interactive}, cwd: ${JSON.stringify(tmpdir('leave-'))} });
    (async () => {
      await require(${JSON.stringify(require.resolve('../../src/tools'))}).execute('shell', { command: ${JSON.stringify(command)}, background: true, description: 'the long one' }, { app, session: app.session, cwd: app.session.cwd });
      await new Promise((r) => setTimeout(r, 700));
      process.stdout.write('@@' + app.session.id + '@@');
      if (${die}) process.kill(process.pid, 'SIGKILL');
      await require(${JSON.stringify(require.resolve('../../src/teardown'))}).shutdown(app, { jobs: ${JSON.stringify(jobs)} });
      process.exit(0);
    })();`;
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 40000, env: process.env });
  const m = /@@(.+?)@@/.exec(r.stdout);
  assert.ok(m, r.stderr);
  return m[1];
}

function resume(id) {
  const { App } = require('../../src/app');
  const app = new App({ out: out(), interactive: true, resume: id });
  return { app, jobs: require('../../src/jobreattach').attach(app, app.session) };
}

module.exports = async function () {
  const hold = setInterval(() => {}, 1000);   // following a job never keeps a process alive; a test has to
  try { await all(); } finally { clearInterval(hold); }
};

async function all() {
  await test('LEAVE: a kept shell runs on, comes back as the same job with all its output, and delivers its real exit code once', async () => {
    const id = lainThatLeaves('echo first; sleep 3; echo second; exit 3', 'keep');
    const { app, jobs } = resume(id);
    assert.strictEqual(jobs.length, 1);
    const [job] = jobs;
    assert.strictEqual(job.done, false, 'still running');
    assert.strictEqual(job.label, 'the long one');
    const st = await require('../../src/tools').execute('job_status', { id: job.id }, { app, session: app.session, cwd: app.session.cwd });
    assert.match(st.output, /first/, 'what it printed before LAIN left');
    const s = await job.wait(10000);
    assert.strictEqual(s.state, 'FAILED'); assert.strictEqual(s.exitCode, 3);
    assert.match(job.output, /first[\s\S]*second/);
    assert.strictEqual(job.output.match(/first/g).length, 1);
    assert.ok(await until(() => (app.session._bgResults || []).length === 1), 'the result rejoins');
    assert.strictEqual(require('../../src/jobreattach').attach(app, app.session).length, 0, 'taken back once');
  });

  await test('LEAVE: one that finished while LAIN was closed brings its result back', async () => {
    const id = lainThatLeaves('sleep 1; echo finished alone', 'keep');
    await new Promise((r) => setTimeout(r, 1500));
    const { jobs } = resume(id);
    assert.strictEqual(jobs[0].state, 'SUCCEEDED');
    assert.match(jobs[0].output, /finished alone/);
  });

  await test('LEAVE: killed means killed, and nothing is left to take back', async () => {
    const mark = `${tmpdir('leave-kill-')}/ran`;
    const id = lainThatLeaves(`sleep 2; touch ${mark}`, 'stop');
    await new Promise((r) => setTimeout(r, 2500));
    assert.ok(!fs.existsSync(mark), 'the command did not go on');
    assert.strictEqual(resume(id).jobs.length, 0);
  });

  await test('LEAVE: with no person at a terminal, a shell ends with its LAIN even when that LAIN is killed; a terminal\'s is kept', async () => {
    const dead = `${tmpdir('leave-head-')}/ran`;
    lainThatLeaves(`sleep 2; touch ${dead}`, 'stop', { interactive: false, die: true });
    const id = lainThatLeaves('sleep 4; echo survived', 'stop', { die: true });
    const { jobs } = resume(id);
    assert.strictEqual(jobs.length, 1);
    assert.strictEqual((await jobs[0].wait(10000)).state, 'SUCCEEDED');
    assert.ok(!fs.existsSync(dead));
  });

  await test('LEAVE: a shell taken back can be stopped, and a new job never takes its id', async () => {
    const id = lainThatLeaves('sleep 30', 'keep');
    const { app, jobs } = resume(id);
    const pid = app.session.bgJobs[0].pid;
    const fresh = require('../../src/tools/jobs').startFor(app, { session: app.session, cwd: app.session.cwd }, { command: 'exit 0' }).job;
    assert.notStrictEqual(fresh.id, jobs[0].id);
    await fresh.wait();
    const r = await require('../../src/tools').execute('job_stop', { id: jobs[0].id }, { app, session: app.session, cwd: app.session.cwd });
    assert.match(r.output, /stopped/);
    assert.ok(await until(() => !inflight.pidAlive(pid)), 'the process is gone');
  });

  await test('LEAVE: the question — keep, kill, stay; insisting keeps; nothing running asks nothing', async () => {
    const leave = require('../../src/leave');
    let asked = null; let answer = null;
    const job = { keepable: true, label: 'the suite' };
    const app = { _jobs: { running: () => [job] }, jobs: { running: () => [] }, input: { isTTY: true }, ui: { enabled: true, ask: async (f) => { asked = f; return answer; } } };
    answer = leave.KEEP; assert.strictEqual(await leave.ask(app), 'keep');
    assert.match(JSON.stringify(asked.items), /the suite/);
    answer = leave.KILL; assert.strictEqual(await leave.ask(app), 'stop');
    answer = null; assert.strictEqual(await leave.ask(app), null, 'Esc stays');
    asked = null; assert.strictEqual(await leave.ask(app), 'keep', 'Ctrl+C on the question and again leaves'); assert.strictEqual(asked, null);
    app._leaveDismissedAt = 0; job.keepable = false;
    answer = leave.KILL; assert.strictEqual(await leave.ask(app), 'stop');
    assert.ok(!asked.options.includes(leave.KEEP), 'keeping is not offered for work that cannot be kept');
    app._jobs.running = () => []; asked = null;
    assert.strictEqual(await leave.ask(app), 'stop'); assert.strictEqual(asked, null);
  });

  await test('LIVE ROW: a runtime turn says the tool it is running, then the model — never `starting…`', async () => {
    const rd = require('../../src/runtimedispatch');
    const { liveState } = require('../../src/ui/status');
    const { App } = require('../../src/app');
    const app = new App({ out: out(), interactive: false, cwd: tmpdir('liverow-') });
    const mi = require('../../src/modelinventory'); const rc = require('../../src/runtimeconnections');
    const was = [mi.codingSelection, rc.rowFor, rd.AGENT_RUNTIMES['claude-code']];
    const said = [];
    const row = () => said[said.length - 1];
    const driver = { label: 'Claude Code', async* agent() {
      yield { type: 'runtime_tool', id: '1', name: 'mcp__lain__read_file', input: { path: 'src/a.js' } };
      assert.strictEqual(row(), 'Reading');
      yield { type: 'runtime_tool', id: '2', name: 'mcp__lain__shell', input: { command: 'npm test', description: 'run the tests' } };
      assert.strictEqual(row(), 'Running run the tests');
      yield { type: 'runtime_tool_result', id: '2' };
      assert.strictEqual(row(), 'Reading', 'the other one is still going');
      yield { type: 'runtime_tool_result', id: '1' };
      assert.match(row(), /^Waiting for /);
      yield { type: 'text', chunk: 'Done.' };
    } };
    // AGENT_RUNTIMES is frozen, so the driver module itself answers for this test.
    const cc = require('../../src/drivers/claudecode'); const realAgent = cc.agent;
    try {
      mi.codingSelection = () => ({ modelId: 'claude-code/opus', connectionId: null });
      rc.rowFor = () => ({ runtime: 'claude-code', roles: ['AGENT'], label: 'Opus' });
      cc.agent = driver.agent;
      let last = null;
      for await (const ev of rd.run(app, 'go', null, { onStatus: (p) => said.push(liveState({ busy: true, phase: p }).word) })) last = ev;
      assert.strictEqual(last.record.stopReason, 'end', JSON.stringify(last.record.errors));
      assert.match(said[0], /^Waiting for /);
    } finally { [mi.codingSelection, rc.rowFor] = was; cc.agent = realAgent; }
  });
}
