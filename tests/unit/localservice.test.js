'use strict';

/** THE LOCAL MODEL IS NEVER STARTED BY LAIN (src/localservice.js). */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test } = require('../helpers');
const L = require('../../src/localservice');

module.exports = async function () {
  await test('LOCAL SERVICE: opening LAIN never starts or stops a local engine', () => {
    assert.strictEqual(L.startAfter, undefined);
    for (const f of ['repl.js', 'browsersurface.js', 'app.js']) {
      assert.ok(!/localservice/.test(fs.readFileSync(path.join(__dirname, '../../src', f), 'utf8')), `${f} must not touch the local engine`);
    }
  });

  const enginesApp = () => ({
    cfg: { local: { strata: { engines: {
      'nemotron-cascade-3': 'nemotron-cascade-3.service',
      'qwen4-35b-a3b-lamq-14.7': 'qwen4-lamq.service',
    } } } },
  });
  const lists = (id) => async () => ({ status: 200, ok: true, json: async () => ({ data: [{ id }] }) });

  const off = async () => { throw new Error('ECONNREFUSED'); };

  await test('LOCAL SWITCH: picking a stopped local model starts nothing and says how to start it', async () => {
    const calls = [];
    const run = async (args) => { calls.push(args.join(' ')); return { ok: true }; };
    const r = await L.sync(enginesApp(), 'strata/nemotron-cascade-3', { run, fetchFn: off, platform: 'linux' });
    assert.strictEqual(r.action, 'needsStart');
    assert.strictEqual(r.hint, 'run: systemctl --user start nemotron-cascade-3.service');
    assert.deepStrictEqual(calls, ['stop qwen4-lamq.service']);
  });

  await test('LOCAL HINT: each setup gets its own way to start', () => {
    const hint = (id, platform, ...found) => L.startHint(enginesApp(), id, { platform, has: (n) => found.includes(n) });
    assert.match(hint('strata/other', 'linux', 'llama-server'), /^run: llama-server .*--port \d+/);
    assert.match(hint('strata/other', 'darwin', 'lms'), /^run: lms server start --port \d+/);
    assert.match(hint('strata/nemotron-cascade-3', 'win32'), /^start your model server so it answers at http/);
    assert.strictEqual(hint('ollama/x', 'linux', 'ollama'), 'run: ollama serve');
    assert.strictEqual(hint('ollama/x', 'win32'), 'open the Ollama app');
    assert.strictEqual(hint('claude/sonnet', 'linux'), null);
  });

  await test('LOCAL SWITCH: picking an online model stops every configured engine', async () => {
    const calls = [];
    const run = async (args) => { calls.push(args.join(' ')); return { ok: true }; };
    const r = await L.sync(enginesApp(), 'claude/sonnet', { run, platform: 'linux' });
    assert.strictEqual(r.action, 'stopped');
    assert.deepStrictEqual(calls.sort(), ['stop nemotron-cascade-3.service', 'stop qwen4-lamq.service']);
  });

  await test('LOCAL SWITCH: a model already answering is kept, and other engines still stop', async () => {
    const calls = [];
    const run = async (args) => { calls.push(args.join(' ')); return { ok: true }; };
    const r = await L.sync(enginesApp(), 'strata/qwen4-35b-a3b-lamq-14.7', { run, fetchFn: lists('qwen4-35b-a3b-lamq-14.7'), platform: 'linux' });
    assert.strictEqual(r.action, 'kept');
    assert.deepStrictEqual(calls, ['stop nemotron-cascade-3.service']);
  });
};
