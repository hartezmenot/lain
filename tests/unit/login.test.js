'use strict';

/** `/login` — signing in happens where it was asked for: the terminal finishes it, and the IDE never opens from there. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');

module.exports = async function () {
  const { REGISTRY, offered } = require('../../src/commands');
  const dl = require('../../src/fabric/dashlaunch');
  const auth = require('../../src/authsession');
  const rig = (ask) => { const out = []; return { out: () => out.join('').replace(/\x1b\[[0-9;]*m/g, ''), app: { cfg: {}, session: null, render: { write: (s) => out.push(String(s)) }, connections: () => [], ui: { enabled: Boolean(ask), ask, askUser: async () => null } } }; };
  const saved = { env: process.env.LAIN_NO_DESKTOP, open: dl.open, start: auth.start, get: auth.get };
  let opened = 0; const started = [];
  delete process.env.LAIN_NO_DESKTOP;
  dl.open = async () => { opened += 1; return { ok: true, how: 'opened' }; };
  const s = { id: 'auth-1', family: 'codex', state: 'CONNECTED', startedAt: Date.now(), target: 'codex-1' };
  auth.start = async (_a, family) => { started.push(family); return { ok: true, session: s }; };
  auth.get = () => s;
  try {
    await test('LOGIN: /login is offered, /oauth is only its old name', () => {
      const names = offered().map((c) => c.name);
      assert.ok(names.includes('/login') && !names.includes('/oauth'));
      assert.ok(REGISTRY.has('/oauth'));
    });
    await test('LOGIN: in plain `lain` (not CLI-only) the sign-in runs in the terminal and no window opens', async () => {
      const r = rig(async () => null);
      await REGISTRY.get('/login').run(r.app, { args: ['codex'] });
      assert.deepStrictEqual(started, ['codex']); assert.strictEqual(opened, 0);
      assert.match(r.out(), /Signed in to Codex/);
    });
    await test('LOGIN: bare /login lets the person pick; /oauth does the same', async () => {
      for (const name of ['/login', '/oauth']) {
        let items = null;
        const r = rig(async (p) => { items = p.items; return 'claude'; });
        await REGISTRY.get(name).run(r.app, { args: [] });
        assert.deepStrictEqual(items.map((i) => i.value), ['claude', 'codex', 'antigravity', 'opencode', 'api']);
        assert.strictEqual(started.pop(), 'claude');
      }
      assert.strictEqual(opened, 0);
    });
    await test('LOGIN: without a terminal UI (the IDE command box) the dashboard still opens', () => {
      assert.strictEqual(dl.inTerminal({ cfg: {}, ui: { enabled: false } }), false);
      assert.strictEqual(dl.inTerminal({ cfg: {}, ui: { enabled: true } }), true);
    });
    await test('RULES: a project AGENTS.md reaches the prompt', () => {
      const d = tmpdir('agentsmd-');
      fs.writeFileSync(path.join(d, 'AGENTS.md'), 'always say please');
      assert.match(require('../../src/simpleprompt').rules(d), /This project \(AGENTS\.md\)\nalways say please/);
    });
  } finally {
    dl.open = saved.open; auth.start = saved.start; auth.get = saved.get;
    if (saved.env !== undefined) process.env.LAIN_NO_DESKTOP = saved.env;
  }
};
