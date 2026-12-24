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
    assert.deepStrictEqual([strata.thinkingFor('orn', 'high', false, true), strata.thinkingFor('orn', 'max', true, true)], ['none', 'high'], 'a routine step at High thinks off, unless repeating');
    assert.strictEqual(strata.thinkingFor('orn', null), null, 'no LAIN effort, nothing sent');
  });

  await test('STRATA THINKING: the switch is remembered while the model is unloaded; none is invented', async () => {
    await strata.refresh(app, { fetchFn: serve({}) });
    assert.strictEqual(strata.thinkingFor('orn', 'low'), 'none');
    assert.strictEqual(strata.thinkingFor('other', 'low'), null);
  });

  await test('STRATA ENGINES: an offline engine keeps its loaded context window, so its Agent verification stays keyed', async () => {
    app.cfg.local.strata.engines = { orn: 'orn.service' };
    await strata.refresh(app, { fetchFn: serve({ n_ctx: 16384 }) });
    assert.strictEqual(strata.cached().models.find((m) => m.name === 'orn').contextLength, 16384);
    const elsewhere = async (url) => (String(url).endsWith('/models') && !String(url).includes('/api/')
      ? { ok: true, json: async () => ({ data: [{ id: 'other', meta: {} }] }) } : { ok: false, status: 404 });
    await strata.refresh(app, { fetchFn: elsewhere });
    const off = strata.cached().models.find((m) => m.name === 'orn');
    assert.strictEqual(off.offline, true);
    assert.strictEqual(off.contextLength, 16384);
  });

  await test('STRATA THINKING: llama.cpp states no switch, so its chat template\'s enable_thinking is used', async () => {
    const m = strata.mapModel({ id: 'nemo', owned_by: 'llamacpp', meta: { n_ctx: 32768 } });
    assert.deepStrictEqual([m.thinking, m.thinkingWire], [['none', 'high'], 'kwargs']);
    assert.strictEqual(strata.mapModel({ id: 'x', owned_by: 'other', meta: {} }).thinking, null, 'only llama.cpp');
    const provider = require('../../src/provider');
    let sent = null;
    const realFetch = global.fetch;
    global.fetch = async (url, init) => { sent = JSON.parse(init.body); throw new Error('stop'); };
    try { for await (const ev of provider.openaiChat({ protocol: 'chat', baseUrl: 'http://127.0.0.1:1/v1', model: 'nemo', apiKey: 'local', headers: {}, templateThinking: false }, [{ role: 'user', content: 'hi' }], {})) void ev; } catch { /* the stub stops it */ } finally { global.fetch = realFetch; }
    assert.ok(sent, 'a request was built');
    assert.deepStrictEqual(sent.chat_template_kwargs, { enable_thinking: false });
    assert.strictEqual(sent.thinking_budget_tokens, undefined);
  });
};
