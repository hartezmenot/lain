'use strict';

/**
 * PRIOR-RESULT ADDRESSABILITY — after compaction elides or truncates a tool result,
 * the model can still retrieve the original body by its tool-call id.
 */

const assert = require('assert');
const { test } = require('../helpers');

const tools = require('../../src/tools');
const {
  Session, RETAINED_RESULTS_MAX, RETAINED_RESULT_CHARS,
} = require('../../src/session');

const ctxFor = (s) => ({ session: s, cwd: s.cwd });

function elidedSession() {
  const s = new Session({ cwd: process.cwd() });
  const original = [
    'FIRST LINE MATTERS',
    ...Array.from({ length: 400 }, (_, i) => `ORIGINAL-LINE-${i} ${'x'.repeat(30)}`),
  ].join('\n');
  s.messages.push({ role: 'user', content: 'inspect the log' });
  s.messages.push({ role: 'assistant', content: 'reading', tool_calls: [{ id: 'call_alpha', name: 'read_file', arguments: JSON.stringify({ path: 'big.js' }) }] });
  s.messages.push({ role: 'tool', tool_call_id: 'call_alpha', content: original });
  for (let i = 0; i < 25; i++) {
    s.messages.push({ role: 'assistant', content: `step ${i}` });
    s.messages.push({ role: 'user', content: `note ${i}` });
  }
  s.compact({ force: true });
  return { s, original };
}

module.exports = async function () {
  await test('RESULT: original tool result is preserved and retrievable after elision', async () => {
    const { s, original } = elidedSession();
    const msg = s.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_alpha');
    assert.strictEqual(msg.elided, 'stub', 'the live transcript result really was elided');
    assert.ok(!msg.content.includes('ORIGINAL-LINE-300'), 'the body is gone from the live message');
    assert.match(msg.content, /retrieve_result/, 'the stub names the retrieval tool');
    assert.ok(msg.content.includes('call_alpha'), 'and the actual tool-call id');

    const got = await tools.execute('retrieve_result', { id: 'call_alpha' }, ctxFor(s));
    assert.ok(!got.isError, got.output);
    assert.ok(got.output.includes(original), 'the full original body comes back');
    assert.strictEqual(got.meta.id, 'call_alpha');
    assert.strictEqual(got.meta.source, 'retained');

    // The tool:<id> and call:<id> spellings address the same retained result.
    const prefixed = await tools.execute('retrieve_result', { id: 'tool:call_alpha' }, ctxFor(s));
    assert.ok(!prefixed.isError && prefixed.output.includes(original), 'tool: prefix accepted');
    const called = await tools.execute('retrieve_result', { id: 'call:call_alpha' }, ctxFor(s));
    assert.ok(!called.isError && called.output.includes(original), 'call: prefix accepted');
  });

  await test('RESULT: offset/limit slices a huge result after truncation', async () => {
    const s = new Session({ cwd: process.cwd() });
    const original = 'HEADER-LINE\n' + 'a'.repeat(30000) + 'MIDDLE-MARKER-12345' + 'b'.repeat(90000) + 'TAIL-MARKER-98765';
    s.messages.push({ role: 'user', content: 'read the huge log' });
    s.messages.push({ role: 'assistant', content: 'reading', tool_calls: [{ id: 'call_huge', name: 'shell', arguments: JSON.stringify({ command: 'cat huge.log' }) }] });
    s.messages.push({ role: 'tool', tool_call_id: 'call_huge', content: original });
    const compacted = s.compact({ budgetChars: 40000 });
    assert.ok(compacted.compacted);
    const msg = s.messages[2];
    assert.strictEqual(msg.elided, 'truncated', 'the live message is truncated, not left whole');
    assert.ok(!msg.content.includes('TAIL-MARKER-98765'), 'the tail left the live transcript');
    assert.match(msg.content, /retrieve_result/);
    assert.ok(msg.content.includes('call_huge'));

    const offset = original.indexOf('MIDDLE-MARKER-12345');
    const limit = 'MIDDLE-MARKER-12345'.length + 6;
    const part = await tools.execute('retrieve_result', { id: 'call_huge', offset, limit }, ctxFor(s));
    assert.ok(!part.isError, part.output);
    assert.ok(part.output.includes(original.slice(offset, offset + limit)), 'the requested slice is returned');
    assert.ok(!part.output.includes('TAIL-MARKER-98765'), 'nothing outside the slice leaks in');
    assert.strictEqual(part.meta.offset, offset);
    assert.strictEqual(part.meta.limit, limit);
    assert.strictEqual(part.meta.chars, original.length);
    assert.strictEqual(part.meta.hasMore, true);
    assert.strictEqual(part.meta.nextOffset, offset + limit);

    const tailOffset = original.indexOf('TAIL-MARKER-98765') - 4;
    const tail = await tools.execute('retrieve_result', { id: 'tool:call_huge', offset: tailOffset, limit: 30 }, ctxFor(s));
    assert.ok(!tail.isError, tail.output);
    assert.ok(tail.output.includes('TAIL-MARKER-98765'), 'the truncated tail is still retrievable by slice');
  });

  await test('RESULT: unknown or missing id is a structured answer naming available ids', async () => {
    const { s } = elidedSession();
    const miss = await tools.execute('retrieve_result', { id: 'call_nope' }, ctxFor(s));
    assert.ok(miss.isError);
    assert.match(miss.output, /RESULT_NOT_FOUND/);
    assert.match(miss.output, /call_nope/);
    assert.match(miss.output, /tool:call_alpha/, 'available ids are named so the model can retry');
    assert.strictEqual(miss.meta.code, 'RESULT_NOT_FOUND');
    assert.ok(miss.meta.available.some((x) => x.id === 'call_alpha'));

    const missing = await tools.execute('retrieve_result', {}, ctxFor(s));
    assert.ok(missing.isError);
    assert.match(missing.output, /RESULT_ID_REQUIRED/);
    assert.match(missing.output, /tool:call_alpha/);
    assert.strictEqual(missing.meta.code, 'RESULT_ID_REQUIRED');
  });

  await test('RESULT: retained store is bounded by count and total chars', async () => {
    const s = new Session({ cwd: process.cwd() });
    s.messages.push({ role: 'user', content: 'objective' });
    for (let i = 0; i < 45; i++) {
      s.messages.push({ role: 'assistant', content: '', tool_calls: [{ id: `call_${i}`, name: 'shell', arguments: '{}' }] });
      s.messages.push({ role: 'tool', tool_call_id: `call_${i}`, content: `BODY-${i}-` + 'z'.repeat(3000) });
    }
    for (let i = 0; i < 20; i++) {
      s.messages.push({ role: 'assistant', content: `recent ${i}` });
      s.messages.push({ role: 'user', content: `recent note ${i}` });
    }
    s.compact({ force: true });
    assert.ok(s.retainedResults.length <= RETAINED_RESULTS_MAX, `kept ${s.retainedResults.length} entries`);
    const held = s.retainedResults.reduce((n, e) => n + e.content.length, 0);
    assert.ok(held <= RETAINED_RESULT_CHARS, `held ${held} chars`);
    assert.ok(s.retainedResults.some((e) => e.id === 'call_44'), 'the newest result is kept');
    assert.ok(!s.retainedResults.some((e) => e.id === 'call_0'), 'the oldest was evicted');
  });
};
