'use strict';

/**
 * FRESH-TASK PLAN RESET (simple.freshTaskReset) — reported live: a new prompt
 * still showed (and was prompted with) the previous task's checklist; it only
 * changed once the model started the new plan and rewrote todo_write.
 *
 * Rotation: finished plan always rotates at the next human prompt; an
 * evidently-new instruction (long, no continuation cue) rotates; short/cued
 * follow-ups ("continue", "fix it", "now run tests") keep the plan. The old
 * plan is archived to planHistory, never destroyed.
 */

const assert = require('assert');
const { test } = require('../helpers');
const { freshTaskReset } = require('../../src/simple');

const session = (steps) => ({
  task: { objective: 'Map audio system and implement routing' },
  plan: steps ? { steps } : null,
  todos: steps ? steps.map((s) => ({ content: s.text, status: s.status })) : [],
  planHistory: [],
});

module.exports = async function () {
  await test('PLAN RESET: a finished plan rotates at the next prompt (even a short one)', () => {
    const s = session([
      { text: 'step one', status: 'done' },
      { text: 'step two', status: 'done' },
    ]);
    const r = freshTaskReset(s, 'thanks');
    assert.ok(r && r.reason === 'complete' && r.archived === 2, JSON.stringify(r));
    assert.strictEqual(s.plan, null);
    assert.deepStrictEqual(s.todos, []);
    assert.strictEqual(s.planHistory.length, 1, 'archived, not destroyed');
  });

  await test('PLAN RESET: an evidently-new instruction rotates an unfinished plan', () => {
    const s = session([
      { text: 'Map audio system', status: 'active' },
      { text: 'Implement direct routing', status: 'todo' },
    ]);
    const r = freshTaskReset(s, 'Now build the video timeline editor with drag and drop clips please');
    assert.ok(r && r.reason === 'new-task', JSON.stringify(r));
    assert.strictEqual(s.plan, null);
    assert.strictEqual(s.planHistory[0].steps.length, 2);
  });

  await test('PLAN RESET: continuations and short follow-ups keep the plan', () => {
    for (const text of ['continue', 'fix it', 'now run the tests', 'step 2 please', 'and also update the readme file']) {
      const s = session([{ text: 'work in progress', status: 'active' }]);
      assert.strictEqual(freshTaskReset(s, text), null, `kept for: ${text}`);
      assert.ok(s.plan, `plan intact after: ${text}`);
    }
  });

  await test('PLAN RESET: nothing to rotate is a no-op', () => {
    assert.strictEqual(freshTaskReset(session(null), 'a brand new long instruction for a fresh session here'), null);
    assert.strictEqual(freshTaskReset({}, 'x'), null);
    assert.strictEqual(freshTaskReset(null, 'x'), null);
  });
};
