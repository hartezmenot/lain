'use strict';

/** THE LOCAL MODEL STARTS AFTER LAIN (src/localservice.js). */

const assert = require('assert');
const { test } = require('../helpers');
const L = require('../../src/localservice');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const down = async () => { throw new Error('ECONNREFUSED'); };
const app = (service = 'm.service') => ({ cfg: { local: { strata: { service } } }, ui: { panel: { visible: false } } });
const opts = (ran, over = {}) => ({ settleMs: 5, platform: 'linux', fetchFn: down, run: (n) => ran.push(n), ...over });

module.exports = async function () {
  await test('LOCAL SERVICE: started once, after an open panel is closed', async () => {
    const ran = []; const a = app(); a.ui.panel.visible = true;
    assert.strictEqual(L.startAfter(a, opts(ran)), true);
    assert.strictEqual(L.startAfter(a, opts(ran)), false);
    await wait(40); assert.deepStrictEqual(ran, [], 'the picker is still open');
    a.ui.panel.visible = false;
    await wait(60); assert.deepStrictEqual(ran, ['m.service']);
  });

  await test('LOCAL SERVICE: not started when a server already answers, or when LAIN is closing', async () => {
    const ran = []; L.startAfter(app(), opts(ran, { fetchFn: async () => ({ status: 503 }) }));
    const b = app(); b.wantExit = true; L.startAfter(b, opts(ran));
    await wait(60); assert.deepStrictEqual(ran, []);
  });

  await test('LOCAL SERVICE: nothing configured, a name that is not a service, or another OS does nothing', () => {
    for (const s of [undefined, '', '--now.service', 'a b.service', 'x']) assert.strictEqual(L.startAfter(app(s === undefined ? '' : s), opts([])), false, String(s));
    assert.strictEqual(L.startAfter({ cfg: {} }, opts([])), false);
    assert.strictEqual(L.startAfter(app(), opts([], { platform: 'win32' })), false);
  });
};
