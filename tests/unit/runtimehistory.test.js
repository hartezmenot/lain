'use strict';

/** WHAT A RUNTIME TURN REMEMBERS: runtimedispatch.historyBlock and the driver's long system prompt. */

const assert = require('assert');
const fs = require('fs');
const { test } = require('../helpers');
const { historyBlock } = require('../../src/runtimedispatch');
const { systemArgs } = require('../../src/drivers/claudecode');

const u = (content) => ({ role: 'user', content });
const a = (content) => ({ role: 'assistant', content });

test('a goal stated many messages ago is still in the history, and no message starts mid-word', () => {
  const messages = [u('GOAL beat 9.95')];
  for (let i = 0; i < 30; i++) messages.push(a(`reply ${i} ${'x'.repeat(3000)}`), u(`question ${i}`));
  messages.push(u('now'));
  const h = historyBlock({ messages }, 'now');
  assert.ok(h.includes('User: GOAL beat 9.95'));
  assert.ok(h.includes('question 0') && h.includes('question 29'));
  assert.ok(!h.includes('User: now'), 'the message being answered is sent as the prompt');
  assert.ok(/^(User|Assistant|Summary|\[)/.test(h));
});

test('past the budget the person\'s messages outlive the replies, and the cut is stated', () => {
  const messages = [u('GOAL beat 9.95')];
  for (let i = 0; i < 60; i++) messages.push(a('y'.repeat(5000)), u(`question ${i}`));
  const h = historyBlock({ messages }, '');
  assert.ok(h.includes('GOAL beat 9.95'));
  assert.ok(/\[\d+ earlier message\(s\) left out for length\]/.test(h));
  assert.ok(h.length < 80000, `${h.length}`);
});

test('a long background result cannot push the conversation out', () => {
  const h = historyBlock({ messages: [u('GOAL'), u(`# Background results (rejoined)\n${'z'.repeat(90000)}END`), a('ok')] }, '');
  assert.ok(h.includes('User: GOAL') && h.includes('END') && h.length < 4000);
});

test('a compaction summary stays first and the message that carries it is kept whole', () => {
  const h = historyBlock({ messages: [u(`<summary of the earlier conversation>\n## Goal\n- ship it\n</summary>\n\nthe real question`), a('answer')] }, '');
  assert.ok(h.startsWith('Summary of the earlier conversation:') && h.includes('ship it'));
  assert.ok(h.includes('User: the real question'));
});

test('a system prompt too long for an argument goes by file', () => {
  const dirs = [];
  assert.deepStrictEqual(systemArgs('short', dirs), ['--system-prompt', 'short']);
  const long = 'é'.repeat(60000);
  const [flag, file] = systemArgs(long, dirs, 'linux');
  assert.strictEqual(flag, '--system-prompt-file');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), long);
  assert.strictEqual(systemArgs('w'.repeat(20000), dirs, 'win32')[0], '--system-prompt-file');
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});
