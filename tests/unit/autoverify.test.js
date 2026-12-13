'use strict';

/**
 * AUTO-VERIFY (src/modelcommand.js): picking an unverified LOCAL model for the Coding lane
 * runs its Agent test once, in the terminal — instead of refusing the pick and sending the
 * person to the dashboard. Chat picks and non-local models never trigger it.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');

module.exports = async function () {
  const mc = require('../../src/modelcommand');
  const la = require('../../src/localagent');
  const saved = process.env.LAIN_CONFIG_DIR;
  const home = tmpdir('autoverify-');
  process.env.LAIN_CONFIG_DIR = home;
  try {
    fs.mkdirSync(path.join(home, 'local'), { recursive: true });
    const MODEL = 'strata/qwen4-35b-a3b-ud-iq2_xs';
    fs.writeFileSync(path.join(home, 'local', 'strata.json'), JSON.stringify({
      at: Date.now(), endpoint: 'http://127.0.0.1:8080/v1', running: true,
      models: [{ id: MODEL, name: 'qwen4-35b-a3b-ud-iq2_xs', contextLength: 32768, tools: true, vision: false, embedding: false, efforts: null }],
    }));
    const app = { cfg: { local: {} }, render: { write() {} } };

    await test('AUTOVERIFY: an unverified local coding pick runs the test once and says so', async () => {
      assert.strictEqual(mc.localUnverified(app, MODEL), true);
      const lines = [];
      let calls = 0;
      const r = await mc.autoVerifyLocal(app, MODEL, 'coding', {
        run: async () => { calls++; return { result: 'verified' }; },
        write: (s) => lines.push(s),
      });
      assert.strictEqual(calls, 1);
      assert.strictEqual(r.result, 'verified');
      assert.match(lines.join(''), /Verifying .* for the Coding Agent/);
      assert.match(lines.join(''), /verified/);
    });

    await test('AUTOVERIFY: an already-verified local model is not re-tested', async () => {
      const key = la.keyFor(app, MODEL);
      assert.ok(key, 'the verify key is computable from the cached model');
      fs.writeFileSync(path.join(home, 'local', 'agentverify.json'), JSON.stringify({
        [MODEL]: { key, result: 'verified', probes: [], at: Date.now() },
      }));
      assert.strictEqual(mc.localUnverified(app, MODEL), false);
      let calls = 0;
      const r = await mc.autoVerifyLocal(app, MODEL, 'coding', {
        run: async () => { calls++; return { result: 'verified' }; },
        write: () => {},
      });
      assert.strictEqual(r, null);
      assert.strictEqual(calls, 0);
    });

    await test('AUTOVERIFY: the chat lane and non-local models never trigger the test', async () => {
      const mustNotRun = async () => { throw new Error('must not run'); };
      assert.strictEqual(await mc.autoVerifyLocal(app, MODEL, 'chat', { run: mustNotRun, write: () => {} }), null);
      assert.strictEqual(await mc.autoVerifyLocal(app, 'gpt-5', 'coding', { run: mustNotRun, write: () => {} }), null);
      assert.strictEqual(mc.localUnverified(app, 'gpt-5'), false);
    });
  } finally {
    if (saved === undefined) delete process.env.LAIN_CONFIG_DIR; else process.env.LAIN_CONFIG_DIR = saved;
  }
};
