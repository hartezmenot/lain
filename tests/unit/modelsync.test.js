'use strict';

/**
 * THE MODEL CATALOG IS SHARED BY THE CLI AND THE IDE (modelsync).
 *
 * `modelcatalog.refresh` writes one file; `/model refresh` in the terminal and
 * MODEL › Refresh models in the window both call it. A process that has already
 * built its catalog must notice the OTHER process's generation rather than
 * answer from its own last read. These tests pin the invalidation seam that
 * makes that true, and the terminal-native management fallback that lets the
 * CLI work when no IDE can be opened.
 */

const assert = require('assert');
const { test, tmpdir } = require('../helpers');

const out = { write() {}, on() {}, columns: 100, rows: 30, isTTY: false };

module.exports = async function () {
  await test('MODEL SYNC: a catalog generation written by another surface invalidates the App catalog', async () => {
    const { App } = require('../../src/app');
    const mc = require('../../src/modelcatalog');
    const app = new App({ out, interactive: false, cwd: tmpdir('modelsync-') });
    app.cfg = { connections: {} };
    app.connectionEvidence = {};
    mc._reset();
    app.catalog();
    const before = app._catMemo && app._catMemo.mc;
    assert.ok(before, 'the catalog memo carries the model-catalog generation');
    // THE OTHER PROCESS: a refresh in the CLI (or the IDE) writes the one catalog file.
    mc.observe('sync-fixture', [{ id: 'fixture-model', label: 'Fixture model' }]);
    mc._reset();   // the next read sees the new file, as it would after the 200 ms stat window
    app.catalog();
    const after = app._catMemo && app._catMemo.mc;
    assert.notStrictEqual(after, before, 'a fresh generation rebuilds this process\'s catalog');
  });

  await test('MODEL SYNC: /model manage prints the terminal-native management facts when no IDE can open', async () => {
    const { App } = require('../../src/app');
    const modelcommand = require('../../src/modelcommand');
    const app = new App({ out, interactive: false, cwd: tmpdir('modelsync-') });
    app.cfg = { connections: {}, cliOnly: true };
    const writes = [];
    app.render.write = (s) => writes.push(String(s));
    modelcommand.manageInTerminal(app, { bold: (s) => s, dim: (s) => s, green: (s) => s, yellow: (s) => s });
    const text = writes.join('');
    assert.match(text, /Models & accounts \(terminal\)/);
    assert.match(text, /\/model refresh/);
    assert.match(text, /\/account/);
    assert.match(text, /\/api/);
  });

  await test('MODEL SYNC: /account add starts the provider sign-in in the terminal, not the dashboard', async () => {
    const { App } = require('../../src/app');
    const acc = require('../../src/accountcommand');
    const A = require('../../src/authsession');
    const saved = { start: A.start, get: A.get, view: A.view };
    const app = new App({ out, interactive: false, cwd: tmpdir('modelsync-') });
    app.cfg = { connections: {}, cliOnly: true };
    const writes = [];
    A.start = async () => ({ ok: true, session: { id: 'auth-test', family: 'claude', state: 'CONNECTED' } });
    A.get = () => ({ id: 'auth-test' });
    A.view = () => ({ id: 'auth-test', family: 'claude', state: 'CONNECTED', active: false, targetAccountId: 'claude-test' });
    try {
      await acc.terminalAdd(app, ['claude'], { w: (s) => writes.push(String(s)) });
    } finally {
      A.start = saved.start; A.get = saved.get; A.view = saved.view;
    }
    const text = writes.join('');
    assert.match(text, /Claude sign-in started/);
    assert.match(text, /Signed in to Claude/);
    assert.ok(!/Model Dashboard did not open/.test(text), 'the terminal path never asks for a window');
  });
};
