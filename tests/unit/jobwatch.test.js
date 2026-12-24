'use strict';

/** A RUNNING SHELL SPEAKS: `watch` tells the person and the model while the job is still going (jobwatch.js). */

const assert = require('assert');
const { test, tmpdir } = require('../helpers');
const jobwatch = require('../../src/jobwatch');
const bg = require('../../src/bgdetach');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(20); } return false; }   // eslint-disable-line no-await-in-loop
const js = (code) => `"${process.execPath}" -e "${code}"`;

function idleApp() {
  const { App } = require('../../src/app');
  const app = new App({ out: { write() {}, on() {}, columns: 100, rows: 30, isTTY: false }, interactive: false, cwd: tmpdir('watch-') });
  const seen = { notes: [], turns: [] };
  // The job is started with nobody to ask for permission; then a person is at the terminal, idle.
  const sit = () => { app.interactive = true; app.ui = { enabled: true, panel: { visible: false }, refresh() {}, noteOutput() {}, noteSystem(t) { seen.notes.push(t); } }; };
  app.startPrimary = (text) => { seen.turns.push(text); return { wait: async () => null }; };
  return { app, seen, sit, ctx: { app, session: app.session, cwd: app.session.cwd } };
}

/** A job whose output the test types itself. */
function fakeJob() {
  let fn = () => {}; let end = null; const ended = new Promise((r) => { end = r; });
  return { id: 'j1', label: 'flash', command: 'x', on: (_e, f) => { fn = f; return () => { fn = () => {}; }; }, wait: () => ended, print: (s) => fn(s), end };
}
const quietApp = () => ({ session: { id: 's' }, ui: { enabled: true, refresh() {}, noteSystem() {} } });

module.exports = async function () {
  await test('WATCH: the person and the model are told while the job still runs, then the result comes as usual', async () => {
    const { app, seen, sit, ctx } = idleApp();
    const r = await require('../../src/tools').execute('shell', { command: js("console.log('BROM connected'); setTimeout(() => console.log('ALL DONE'), 1500)"), description: 'flash the phone',
      watch: [{ when: 'brom.*connected', say: 'BROM is in and it is downloading. Do not unplug.' }] }, ctx);
    sit();
    assert.ok(!r.isError, r.output);
    const job = app._jobs.get(r.meta.job);   // no background: true was sent: watch implies it
    assert.ok(await until(() => seen.turns.length), 'the model is woken');
    assert.strictEqual(job.done, false, 'the job is still going');
    assert.deepStrictEqual(seen.notes, ['flash the phone: BROM is in and it is downloading. Do not unplug.']);
    assert.match(seen.turns[0], /STILL RUNNING[\s\S]*Do not unplug[\s\S]*it printed: BROM connected[\s\S]*Do not start it again/);
    assert.ok(await until(() => seen.turns.length === 2), 'and again when it ends');
    assert.match(seen.turns[1], /· OK ·[\s\S]*ALL DONE/);
  });

  await test('WATCH: split chunks, colours, a redrawn progress line and a line without its newline are all read; each entry speaks once', async () => {
    const app = quietApp(); const job = fakeJob();
    const { list } = jobwatch.parse([{ when: '^step 10$', say: 'training runs' }, { when: '50%', say: 'half way' }, { when: 'waiting for device', say: 'plug it in' }]);
    jobwatch.arm(app, app.session, job, list);
    const said = () => (app.session._bgResults || []).length;
    job.print('\x1b[32mstep 1'); assert.strictEqual(said(), 0, 'half a line is not a line');
    job.print('0\x1b[0m\nstep 10\n'); assert.strictEqual(said(), 1, 'once');
    job.print('49%\r50%\r'); assert.strictEqual(said(), 2);
    job.print('Waiting for device... '); assert.strictEqual(said(), 2);
    assert.ok(await until(() => said() === 3), 'a prompt that stays on its line');
    clearTimeout(app._bgWakeTimer);
  });

  await test('WATCH: a last line with no newline still speaks when the job ends', async () => {
    const app = quietApp(); const job = fakeJob();
    jobwatch.arm(app, app.session, job, jobwatch.parse([{ when: 'saved', say: 'the pod can be stopped' }]).list);
    job.print('model saved'); job.end(); await sleep(0);
    assert.match(bg.takeContext(app.session), /the pod can be stopped/);
  });

  await test('WATCH: every model family is offered it, and it reaches the one shell tool', () => {
    const dialect = require('../../src/discipline/dialect');
    const shell = require('../../src/tools/core').tools.shell.schema;
    assert.ok(shell.parameters.properties.watch);
    const watch = [{ when: 'a', say: 'b' }];
    for (const [family, name] of [['claude', 'Bash'], ['codex', 'shell'], ['glm', 'bash']]) {
      assert.ok(dialect.render([shell], family).find((s) => s.name === name).parameters.properties.watch, family);
      assert.deepStrictEqual(dialect.resolve(name, { command: 'x', watch }, family).calls[0].input.watch, watch, family);
    }
  });

  await test('WATCH: a pattern written as /BROM/i means BROM', () => {
    assert.strictEqual(jobwatch.parse([{ when: '/BROM connected/i', say: 'x' }]).list[0].when, 'BROM connected');
    assert.strictEqual(jobwatch.parse([{ when: '/work/out/final', say: 'x' }]).list[0].when, '/work/out/final', 'a path keeps its slashes');
  });

  await test('WATCH: a bad list starts nothing and says why', async () => {
    const { app, ctx } = idleApp();
    for (const [watch, why] of [[[{ when: '(', say: 'x' }], /pattern/], [[{ when: 'x' }], /both/], [[{ when: '.*', say: 'x' }], /empty line/]]) {
      const r = await require('../../src/tools').execute('shell', { command: 'echo no', background: true, watch }, ctx);   // eslint-disable-line no-await-in-loop
      assert.ok(r.isError); assert.match(r.output, why);
    }
    assert.strictEqual(app._jobs ? app._jobs.all().length : 0, 0);
  });

  await test('WATCH: what was already said is kept with the job, so a restarted LAIN says only the rest', async () => {
    const app = quietApp(); const job = fakeJob();
    const { list } = jobwatch.parse([{ when: 'connected', say: 'one' }, { when: 'written', say: 'two' }]);
    list[0].said = true;
    const rec = require('../../src/inflight').noteJob(app.session, { ...job, watch: list }, 'x');
    jobwatch.arm(app, app.session, job, JSON.parse(JSON.stringify(rec.watch)));
    job.print('connected\nwritten\n');
    const ctx = bg.takeContext(app.session);
    assert.match(ctx, /"two"/); assert.doesNotMatch(ctx, /"one"/);
  });

  await test('MONITOR: any command shows its notable lines as printed; trouble wins, noise and watched lines are left out', async () => {
    const notes = []; const app = { session: { id: 's' }, ui: { enabled: true, refresh() {}, noteSystem: (t, l) => notes.push(`${l} ${t}`) } }; const job = fakeJob();
    jobwatch.monitor(app, app.session, job, { gap: 50 });
    job.print('compiling a.c\n0 errors\n'); await sleep(120); assert.deepStrictEqual(notes, []);
    job.print('wipe done\n'); assert.ok(await until(() => notes.length === 1)); assert.strictEqual(notes[0], 'info flash: wipe done');
    job.print('disk error\nstep done\n'); assert.ok(await until(() => notes.length === 2)); assert.strictEqual(notes[1], 'warn flash: disk error');
    job._told = ['epoch 1 started']; job.print('epoch 1 started\n'); await sleep(120); assert.strictEqual(notes.length, 2);
    job.print('all done\n'); job.end(); await sleep(120); assert.strictEqual(notes.length, 2, 'the result speaks for a finished command');
  });

  await test('MONITOR: a job that prints progress all the time still reports in', async () => {
    const notes = []; const app = { session: { id: 's' }, ui: { enabled: true, noteSystem: (t) => notes.push(t) } }; const job = fakeJob();
    jobwatch.monitor(app, app.session, job, { beats: [100] });
    const t = setInterval(() => job.print('45%\r'), 10);
    try { assert.ok(await until(() => notes.length >= 2)); assert.match(notes[0], /still running, printing output\. Last line: 45%/); } finally { clearInterval(t); job.end(); }
  });

  await test('MONITOR: a FOREGROUND command speaks while the turn waits on it, even when its last line is followed by silence', async () => {
    const { app, seen, sit, ctx } = idleApp(); sit();
    const run = require('../../src/tools/shell').tools.run_bash.run({ command: js("console.log('wipe done'); setTimeout(() => {}, 7500)") }, ctx);
    let over = false; run.then(() => { over = true; });
    assert.ok(await until(() => seen.notes.some((x) => /: wipe done$/.test(x))), seen.notes.join('\n')); assert.strictEqual(over, false);
    const r = await run; assert.match(r.output, /wipe done/); assert.doesNotMatch(r.output, /LAIN-EOF/);
  });

  await test('MONITOR: the end stays on screen, and "printed nothing" is not called confirmed', () => {
    const notes = []; const app = { session: { id: 's' }, ui: { enabled: true, refresh() {}, noteSystem: (t) => notes.push(t) } };
    const r = { jobId: 'j', kind: 'process', label: 'wipe', ok: true, summary: 'exit 0' };
    bg.rejoin(app, app.session, { ...r, tail: '' }); bg.rejoin(app, app.session, { ...r, ok: false, summary: 'exit 1', tail: 'a\nno device\n' });
    clearTimeout(app._bgWakeTimer);
    assert.match(notes[0], /^wipe: finished · exit 0\. It printed nothing, so the result is not confirmed/); assert.match(notes[1], /^wipe: failed · exit 1\. Last line: no device$/);
  });
};
