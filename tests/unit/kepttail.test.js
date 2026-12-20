'use strict';

/** THE LIVE BLOCK ON STRATA (src/kepttail.js): every request must begin with the whole of the one before it. */

const assert = require('assert');
const { test } = require('../helpers');
const { buildWire } = require('../../src/contextfit');
const { Session } = require('../../src/session');

const STRATA = { model: 'strata/q', connectionId: 'local:strata' };
const call = (id) => ({ role: 'assistant', content: '', tool_calls: [{ id, name: 'read_file', arguments: '{}' }] });
const result = (id) => ({ role: 'tool', tool_call_id: id, content: `BODY ${id}` });
const text = (wire) => wire.map((m) => m.content).join('\n');
function started() { const s = new Session({ cwd: process.cwd() }); s.messages.push({ role: 'user', content: 'fix it' }); return s; }

module.exports = async function () {
  await test('KEPT TAIL: on Strata each request extends the last one exactly, and only changed paragraphs are added', () => {
    const s = started();
    const lives = ['Route: small fix\n\n# Todo\nnone', 'Route: small fix\n\n# Todo\nnone', 'Route: small fix\n\n# Todo\n1. test'];
    let prev = null;
    lives.forEach((live, i) => {
      if (i) s.messages.push(call(`c${i}`), result(`c${i}`));
      const wire = buildWire(s, 'SYS', live, STRATA);
      if (prev) assert.deepStrictEqual(wire.slice(0, prev.length), prev);
      prev = wire;
    });
    assert.strictEqual(text(prev).split('Route: small fix').length - 1, 1, 'an unchanged paragraph is sent once');
    assert.ok(prev[prev.length - 1].role === 'tool' && /^BODY c2\n\n<lain-context>\n# Todo\n1\. test/.test(prev[prev.length - 1].content));
    assert.strictEqual(prev.filter((m) => m.role === 'user').length, 2, 'no user message is added between tool steps');
    assert.strictEqual(s.messages[s.messages.length - 1].content, 'BODY c2', 'the saved conversation is untouched');
  });

  await test('KEPT TAIL: building the same step again changes nothing; a message that left takes its block, so it is sent again', () => {
    const s = started(); buildWire(s, 'SYS', 'RULES', STRATA);
    s.messages.push(call('a'), result('a'));
    assert.deepStrictEqual(buildWire(s, 'SYS', 'RULES\n\nNEW', STRATA), buildWire(s, 'SYS', 'RULES\n\nNEW', STRATA));
    s.messages.shift(); s.messages.unshift({ role: 'user', content: 'summary' });
    assert.strictEqual(text(buildWire(s, 'SYS', 'RULES\n\nNEW', STRATA)).split('RULES').length - 1, 1);
  });

  await test('KEPT TAIL: every other route still replaces the block at the end', () => {
    const s = started();
    for (const pc of [null, { model: 'gpt', connectionId: 'codex' }]) {
      const wire = buildWire(s, 'SYS', 'LIVE', pc);
      assert.strictEqual(wire[wire.length - 1]._live, true);
    }
  });
};
