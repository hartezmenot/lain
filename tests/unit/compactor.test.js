'use strict';

/** COMPACTION — the deterministic checkpoint keeps what matters, with no model call. */

const assert = require('assert');
const { test } = require('../helpers');

module.exports = async function () {
  const compactor = require('../../src/compactor');
  const { Session } = require('../../src/session');

  await test('COMPACTOR: buildCheckpoint extracts structured bullet notes and strips noise', () => {
    const s = new Session({ id: 'test-ckpt' });
    s.todos = [
      { content: 'Inspect compactor', status: 'completed' },
      { content: 'Implement deterministic checkpoint', status: 'in_progress' },
      { content: 'Run unit tests', status: 'pending' },
    ];
    // Arguments are JSON STRINGS, as turn.js stores them.
    const head = [
      { role: 'user', content: '<lain-context>noise</lain-context>Build deterministic auto-compaction with external memory cache' },
      {
        role: 'assistant',
        content: 'I will replace the LLM summariser with a deterministic checkpoint builder.',
        tool_calls: [
          { id: 'tc1', name: 'edit_file', arguments: JSON.stringify({ path: 'src/compactor.js', old: 'a', new: 'b' }) },
          { id: 'tc2', name: 'shell', arguments: JSON.stringify({ command: 'node --test tests/unit/s8memory.test.js' }) },
          { id: 'tc3', name: 'move_file', arguments: JSON.stringify({ from: 'src/a.js', to: 'src/b.js' }) },
        ],
      },
      { role: 'tool', tool_call_id: 'tc1', content: 'patched src/compactor.js' },
      { role: 'tool', tool_call_id: 'tc2', content: 'pass 1 fail 0 exit code: 0' },
      { role: 'tool', tool_call_id: 'tc3', content: 'moved' },
    ];

    const ckpt = compactor.buildCheckpoint(s, head);
    assert.match(ckpt, /## Goal\n- Build deterministic auto-compaction with external memory cache/);
    assert.doesNotMatch(ckpt, /<lain-context>/);
    assert.match(ckpt, /## Decisions\n- I will replace the LLM summariser/);
    assert.match(ckpt, /## Files changed[\s\S]*- src\/compactor\.js/);
    assert.match(ckpt, /- src\/a\.js\n- src\/b\.js/);
    assert.match(ckpt, /check: node --test tests\/unit\/s8memory\.test\.js \(exit 0\)/);
    assert.match(ckpt, /## Open items[\s\S]*- \[>\] Implement deterministic checkpoint/);
    assert.match(ckpt, /- \[ \] Run unit tests/);
    assert.match(ckpt, /## Next step\n- Implement deterministic checkpoint/);
    assert.match(ckpt, /## External memory[\s\S]*retrieve_result\(id\)/);
  });

  await test('COMPACTOR: maybe compacts with zero LLM calls and caches dropped tool outputs', async () => {
    const s = new Session();
    const bigOutput = 'X'.repeat(4000);
    s.messages = [
      { role: 'user', content: 'Fix bug in src/app.js' },
      { role: 'assistant', content: 'Reading src/app.js', tool_calls: [{ id: 't1', name: 'read_file', arguments: '{"path":"src/app.js"}' }] },
      { role: 'tool', tool_call_id: 't1', content: bigOutput },
      { role: 'user', content: 'Now check src/cli.js' },
      { role: 'assistant', content: 'Reading src/cli.js', tool_calls: [{ id: 't2', name: 'read_file', arguments: '{"path":"src/cli.js"}' }] },
      { role: 'tool', tool_call_id: 't2', content: bigOutput },
      { role: 'user', content: 'Keep this recent turn' },
      { role: 'assistant', content: 'Keeping recent turn.' },
    ];

    const before = s.contextChars();
    const res = await compactor.maybe(s, { provider: 'openai', model: 'gpt-4o' }, { force: true });
    assert.ok(res, 'compaction should return result');
    assert.strictEqual(res.model, 'deterministic-checkpoint');
    assert.ok(res.after < before, `expected after (${res.after}) < before (${before})`);
    assert.ok(s.retainedResults.length >= 1, 'dropped tool outputs should be cached in retainedResults');
    assert.match(s.messages[0].content, /<summary of the earlier conversation>/);
    assert.match(s.messages[0].content, /## Goal/);
    require('../../src/sessionstore').forget(s.id);   // `maybe` saves: the test home is shared by the run
  });

  await test('COMPACTOR: multi-round compaction preserves prior goal and files', async () => {
    const s = new Session();
    s.messages = [
      { role: 'user', content: '<summary of the earlier conversation>\n## Goal\n- Initial goal\n## Decisions\n- Kept decision\n## Files changed\n- src/old.js\n## Open items\n- [ ] Pending item\n</summary>\n\nNext user turn' },
      { role: 'assistant', content: 'Editing new file', tool_calls: [{ id: 't3', name: 'apply_patch', arguments: '{"path":"src/new.js"}' }] },
      { role: 'tool', tool_call_id: 't3', content: 'ok' },
      { role: 'user', content: 'Recent turn 1' },
      { role: 'assistant', content: 'Recent reply 1' },
      { role: 'user', content: 'Recent turn 2' },
      { role: 'assistant', content: 'Recent reply 2' },
    ];

    const res = await compactor.maybe(s, { provider: 'openai', model: 'gpt-4o' }, { force: true });
    assert.ok(res);
    const summary = s.messages[0].content;
    assert.match(summary, /Initial goal/);
    assert.match(summary, /Kept decision/);
    assert.match(summary, /src\/old\.js/);
    assert.match(summary, /src\/new\.js/);
    assert.match(summary, /Pending item/);
    require('../../src/sessionstore').forget(s.id);
  });

  await test('COMPACTOR: a summary in the middle of the head is carried, not dropped', () => {
    const s = new Session({ id: 'test-middle' });
    const ckpt = compactor.buildCheckpoint(s, [
      { role: 'user', content: 'First goal' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', elided: 'folded', content: '<summary of the earlier conversation>\n## Goal\n- Middle goal\n## Files changed\n- src/mid.js\n- check: npm test (exit 0)\n</summary>' },
      { role: 'user', content: 'Later goal' },
    ]);
    assert.match(ckpt, /## Goal\n- First goal\n- Middle goal\n- Later goal/);
    assert.match(ckpt, /- src\/mid\.js\n- check: npm test \(exit 0\)/);
  });
};
