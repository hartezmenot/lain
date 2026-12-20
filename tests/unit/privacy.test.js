'use strict';

/**
 * PRIVACY (2026-12-21, person: "no prompt and session send out for training or data leaked").
 * Proves, at each hand-off LAIN makes: OpenRouter gets data_collection=deny and the OpenAI API store=false (and no
 * other host gets either), a refusal under that policy says why, every Claude Code run and status probe carries the
 * telemetry / error-report / feedback off switches, and every Codex launch passes analytics and feedback off before
 * its subcommand. The Gemini free-tier opt-out is proven in antigravityhttps.test.js.
 */

const assert = require('assert');
const { test } = require('../helpers');

module.exports = async function () {
  const p = require('../../src/privacy');

  await test('PRIVACY: OpenRouter only routes to providers that neither keep nor train on the request', () => {
    const body = p.chatPayload('https://openrouter.ai/api/v1', { model: 'x', provider: { sort: 'price' } });
    assert.deepStrictEqual(body.provider, { sort: 'price', data_collection: 'deny' }, 'existing routing preferences are kept');
    assert.strictEqual(body.store, undefined);
  });

  await test('PRIVACY: the OpenAI API is told not to store the chat; other hosts get neither switch', () => {
    assert.strictEqual(p.chatPayload('https://api.openai.com/v1', { model: 'x' }).store, false);
    for (const url of ['http://127.0.0.1:8080/v1', 'https://api.z.ai/api/coding/paas/v4', 'https://evil-openrouter.ai.example/v1', 'not a url']) {
      const b = p.chatPayload(url, { model: 'x' });
      assert.deepStrictEqual(b, { model: 'x' }, `${url} is sent unchanged (an unknown field could be refused)`);
    }
  });

  await test('PRIVACY: a refusal under the policy names the cause instead of a bare 404', () => {
    assert.match(p.explainRefusal('https://openrouter.ai/api/v1', 404, '{"error":{"message":"No endpoints found matching your data policy"}}'), /store or train/);
    assert.strictEqual(p.explainRefusal('https://openrouter.ai/api/v1', 401, 'bad key'), null);
    assert.strictEqual(p.explainRefusal('https://api.openai.com/v1', 404, 'data policy'), null);
  });

  await test('PRIVACY: Claude Code runs with metrics, error reports, /feedback and the transcript survey off', () => {
    for (const k of ['DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING', 'DISABLE_FEEDBACK_COMMAND', 'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY']) assert.strictEqual(p.CLAUDE_ENV[k], '1', k);
    const acct = require('../../src/drivers/claudeaccount');
    const h = acct.driver.create({ id: 'c1', config: { home: '/tmp/lain-privacy-claude' } }, {});
    const env = h.env();
    assert.strictEqual(env.CLAUDE_CONFIG_DIR, '/tmp/lain-privacy-claude', 'the account keeps its own home');
    assert.strictEqual(env.DISABLE_TELEMETRY, '1', 'an account\'s runs and status probes carry the switches');
  });

  await test('PRIVACY: every Codex launch turns analytics and /feedback off, before the subcommand', () => {
    assert.deepStrictEqual([...p.CODEX_ARGS], ['-c', 'analytics.enabled=false', '-c', 'feedback.enabled=false']);
    const fs = require('fs');
    const src = (f) => fs.readFileSync(require.resolve(`../../src/drivers/${f}`), 'utf8');
    assert.match(src('codexrpc.js'), /\.\.\.require\('\.\.\/privacy'\)\.CODEX_ARGS, 'app-server'/);
    assert.match(src('codexexec.js'), /\.\.\.require\('\.\.\/privacy'\)\.CODEX_ARGS, \.\.\.args/);
  });

  await test('PRIVACY: the account settings no client can reach are named for the person', () => {
    const d = p.diagnose().join('\n');
    assert.match(d, /Help improve Claude/);
    assert.match(d, /Improve the model for everyone/);
  });
};
