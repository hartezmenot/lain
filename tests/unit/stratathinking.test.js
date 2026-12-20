'use strict';

/** AN ON/OFF THINKER (Strata): Low and Medium answer directly until they repeat themselves, as the server declared. */

const assert = require('assert');
const { test } = require('../helpers');

module.exports = async function () {
  const strata = require('../../src/local/strata');
  const serve = (meta) => async (url) => (String(url).endsWith('/models') && !String(url).includes('/api/')
    ? { ok: true, json: async () => ({ data: [{ id: 'orn', meta }] }) } : { ok: false, status: 404 });
  const app = { cfg: { local: { strata: { endpoint: 'http://127.0.0.1:1/v1' } } } };

  await test('STRATA THINKING: off at Low and Medium, on when stuck and from High up', async () => {
    await strata.refresh(app, { fetchFn: serve({ reasoning_effort: ['none', 'high'] }) });
    assert.deepStrictEqual(['low', 'medium', 'high', 'max'].map((e) => strata.thinkingFor('orn', e)), ['none', 'none', 'high', 'high']);
    assert.strictEqual(strata.thinkingFor('orn', 'low', true), 'high');
    assert.strictEqual(strata.thinkingFor('orn', null), null, 'no LAIN effort, nothing sent');
  });

  await test('STRATA THINKING: the switch is remembered while the model is unloaded; none is invented', async () => {
    await strata.refresh(app, { fetchFn: serve({}) });
    assert.strictEqual(strata.thinkingFor('orn', 'low'), 'none');
    assert.strictEqual(strata.thinkingFor('other', 'low'), null);
  });
};
