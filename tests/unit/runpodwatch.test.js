'use strict';

/** THE RUNPOD WATCH: an idle pod is said to the person, and to the model whose conversation it belongs to. Fakes only. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');

const FAKE = path.join(__dirname, '..', 'fixtures', 'mcp', 'fakerunpod.js');
const MIN = 60000;

module.exports = async function () {
  const rw = require('../../src/drivers/runpodwatch');
  // The shape Runpod's API documents, with the values the vlw5 pod reported while it sat idle.
  const pod = (gpu, cpu, o = {}) => ({ id: 'o8sr7cnlh8s7vc', name: 'vlw5-train', status: 'RUNNING', cost: 0.59, gpu: { id: 'NVIDIA A40', count: 1 }, mounts: { persistent: { path: '/workspace', size: 80 } }, runtime: { uptime: 15197, cpu_util: cpu, gpu_util: gpu, memory_util: 32 }, env: { API_TOKEN: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789' }, ...o });

  await test('RUNPOD WATCH: said after 10 idle minutes with its price, again after 30 more, and forgotten when it works again', () => {
    const t = rw.tracker(); const said = [];
    for (let m = 0; m <= 45; m += 2) for (const o of t.step([pod(0, 0)], m * MIN)) said.push([m, o.wake, o.say]);
    assert.deepStrictEqual(said.map((x) => x.slice(0, 2)), [[10, true], [40, false]]);
    assert.match(said[0][2], /"vlw5-train" has been idle for 10 min and is still billing \$0\.59 an hour/);
    assert.deepStrictEqual(t.step([pod(97, 40)], 46 * MIN), []);
    assert.deepStrictEqual(t.step([pod(0, 0)], 47 * MIN), [], 'the idle clock starts again');
    assert.strictEqual(t.step([pod(0, 0)], 57 * MIN)[0].wake, true);
  });

  await test('RUNPOD WATCH: a busy CPU, unreported use and a starting pod are not idle; a CPU pod is judged by its CPU; a stopped pod\'s disk is said once', () => {
    assert.strictEqual(rw.idle(pod(0, 80)), false); assert.strictEqual(rw.idle(pod(0, 0, { runtime: null })), null);
    assert.strictEqual(rw.idle(pod(undefined, 1, { gpu: undefined })), true);
    const t = rw.tracker();
    for (let m = 0; m < 60; m += 5) assert.deepStrictEqual(t.step([pod(0, 0, { runtime: null }), pod(0, 0, { id: 'other', status: 'STARTING' })], m * MIN), []);
    const off = pod(0, 0, { status: 'EXITED', runtime: null });
    assert.match(t.step([off], 61 * MIN)[0].say, /stopped but not deleted\. Its 80 GB disk still costs money/);
    assert.deepStrictEqual(t.step([off], 62 * MIN), []);
  });

  await test('RUNPOD WATCH: reads through the MCP server only, tells the conversation the pod belongs to, says once that it went blind, and stops', async () => {
    const { App } = require('../../src/app'); const ig = require('../../src/integrations');
    const dir = tmpdir('rpw-'); const file = path.join(dir, 'pods.json'); const log = path.join(dir, 'log');
    const put = (v) => { fs.writeFileSync(`${file}.t`, JSON.stringify(v)); fs.renameSync(`${file}.t`, file); }; put([pod(0, 0)]);
    const app = new App({ out: { write() {}, on() {}, columns: 100, rows: 30, isTTY: false }, interactive: false, cwd: dir });
    const notes = []; const real = Date.now; let skew = 0;
    const until = async (f) => { const end = real() + 8000; while (!f() && real() < end) await new Promise((r) => { setTimeout(r, 20); }); assert.ok(f(), String(f)); };   // eslint-disable-line no-await-in-loop
    const reads = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').length; } catch { return 0; } };
    const r = ig.addMcp(app, { name: 'runpod', transport: 'stdio', command: [process.execPath, FAKE], env: { FAKE_PODS: file, FAKE_PODS_LOG: log } });
    try {
      assert.ok(r.ok, r.why); const c = await ig.connect(app, r.id); assert.ok(c.ok, c.why);
      assert.strictEqual(rw.start(app), false, 'not without a terminal');
      app.interactive = true; app.ui = { enabled: true, noteSystem: (s) => notes.push(s), refresh() {}, panel: { visible: true } };
      app.session.messages.push({ role: 'assistant', content: 'Pod `o8sr7cnlh8s7vc` is training.' });
      assert.strictEqual(rw.start(app, { firstMs: 1, busyMs: 20, quietMs: 20 }), true);
      await until(() => reads() >= 4); assert.deepStrictEqual(notes, []);
      skew = 11 * MIN; Date.now = () => real() + skew;
      await until(() => notes.length === 1); assert.match(notes[0], /idle/);
      const news = (app.session._bgResults || []).filter((x) => x.jobId === 'runpod');
      assert.strictEqual(news.length, 1); assert.match(news[0].tail, /pod o8sr7cnlh8s7vc: GPU 0%, CPU 0%/);
      assert.strictEqual(rw.concerns({ messages: [{ content: 'something else' }], turns: [] }, pod(0, 0)), false);
      put('down'); await until(() => notes.length === 2); assert.match(notes[1], /cannot read Runpod/);
      await new Promise((x) => { setTimeout(x, 150); }); assert.strictEqual(notes.length, 2, 'once');
      assert.ok(!/delete/.test(fs.readFileSync(log, 'utf8')));
    } finally { Date.now = real; rw.stop(app); clearTimeout(app._bgWakeTimer); ig.removeMcp(app, r.id); }
    const n = reads(); await new Promise((x) => { setTimeout(x, 120); }); assert.ok(reads() <= n + 2, 'stopped');
  });
};
