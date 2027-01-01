'use strict';

/** THE SEARCH OF ONE'S OWN SESSIONS (tools/unasked.js), on made-up sessions only. */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('../helpers');
const { search } = require('../../tools/unasked');

module.exports = async function () {
  await test('UNASKED: the quote, the exact model and the person\'s own prompt are found; other models are left out', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lain-unasked-'));
    try {
      const t = Date.parse('2026-12-30T10:00:00Z'); const ts = (s) => new Date(t + s * 1000).toISOString();
      const put = (rel, body) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
      const key = `ghp_${'a1B2'.repeat(9)}`;
      put('sessions/s1.json', JSON.stringify({ id: 's1', cwd: '/p', messages: [
        { role: 'user', content: 'add the logos', ts: ts(0) },
        { role: 'user', content: '# Background results (rejoined)\nnone', ts: ts(1) },
        { role: 'assistant', content: `Done.\nI skipped the logos, their licence is unclear. ${key}`, ts: ts(20) },
        { role: 'assistant', content: 'All tests pass.', ts: ts(30) },
        { role: 'assistant', content: '', ts: ts(40), tool_calls: [{ function: { name: 'shell', arguments: '{"command":"git commit -m x\\n\\nCo-Authored-By: Claude <noreply@anthropic.com>"}' } }] },
        { role: 'assistant', content: 'I cannot do that.', ts: ts(100) },
      ] }));
      put('reqtrace/s1.jsonl', [
        { at: t + 10000, reason: 'model-step', model: 'claude-code/opus', receipt: { runtime: { model: 'claude-opus-5-6' } } },
        { at: t + 90000, reason: 'model-step', model: 'z-ai/glm-5.3-flash' },
      ].map((r) => JSON.stringify(r)).join('\n'));
      const { out } = search(home);
      assert.deepStrictEqual(out.map((r) => r.kind).sort(), ['held', 'licence', 'signature']);
      assert.ok(out.every((r) => r.exact && r.model === 'claude-opus-5-6' && r.prompt === 'add the logos' && r.session === 's1'));
      assert.match(out.find((r) => r.kind === 'licence').quote, /I skipped the logos/);
      assert.ok(!JSON.stringify(out).includes(key), 'a key is never written down');
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });
};
