'use strict';

/**
 * A FAILED STEP IS AN OUTCOME (2026-12-15).
 *
 * The person's progress shape has three endings, not two: done, failed, and
 * still to do. A failure is evidence — it stays in the list with its own time,
 * it is never selected as the next step to continue, and it is never quietly
 * rewritten by a later plan revision. These pin the plan, the tool contract and
 * the continue path together.
 */

const assert = require('assert');
const { test, tmpdir } = require('../helpers');
const { Plan, STATUS, stepDone } = require('../../src/plan');
const { Session } = require('../../src/session');
const tools = require('../../src/tools');
const cont = require('../../src/continueactions');

const iso = () => new Date().toISOString();

module.exports = async function () {
  await test('PLAN: failed is terminal evidence with its own stamp, and never the step to continue', () => {
    const p = new Plan('finish the panel');
    p.addSteps(['build the panel', 'smoke test', 'fix what the smoke found']);
    p.steps[0].status = STATUS.DONE;
    p.steps[0].startedAt = iso();
    p.steps[0].completedAt = iso();
    p.steps[1].status = STATUS.FAILED;
    p.steps[1].failedAt = iso();

    assert.strictEqual(p.current().text, 'fix what the smoke found', 'the open step is the one after the failure');
    assert.ok(!p.remaining.some((s) => s.status === STATUS.FAILED), 'a failure is not remaining work');
    assert.ok(stepDone(p.steps[1]), 'but it IS finished, and stays as evidence');
    assert.match(p.digest(), /\(1\/3 done\)/, 'the count is real work completed, not failures');
    assert.match(p.digest(), /✗ 2\. smoke test/, 'the model sees the failure too');
    const prog = require('../../src/ui/progress').progressOf(p);
    assert.strictEqual(prog.current, 3, 'progress points at the fix, not at the failure');
    assert.strictEqual(prog.completed, 1, 'a failure is not counted as completed work');

    // A later revision that re-states the failed step must not reopen it.
    const r = p.revise(['build the panel', 'smoke test', 'fix what the smoke found']);
    assert.strictEqual(r.unchanged, true, 'the same list changes nothing');
    assert.strictEqual(p.steps.find((s) => s.text === 'smoke test').status, STATUS.FAILED, 'evidence is not rewritten');
  });

  await test('TODO_WRITE: a failed item keeps the time it started and the time it failed; the next item becomes active', async () => {
    const session = new Session({ cwd: tmpdir('planfail-') });
    await tools.execute('todo_write', { todos: [{ content: 'build the panel', status: 'in_progress' }] }, { session });
    const startedAt = session.plan.steps[0].startedAt;
    assert.ok(startedAt, 'the step in hand has a start time');

    const r = await tools.execute('todo_write', {
      todos: [
        { content: 'build the panel', status: 'failed' },
        { content: 'fix the build', status: 'in_progress' },
      ],
    }, { session });
    assert.ok(!r.isError, r.output);

    const [failed, active] = session.plan.steps;
    assert.strictEqual(failed.status, STATUS.FAILED);
    assert.strictEqual(failed.startedAt, startedAt, 'the start time is preserved, so the failure can be timed');
    assert.ok(failed.failedAt, 'and the moment it failed is kept');
    assert.ok(!failed.completedAt, 'a failure is not a completion');
    assert.strictEqual(active.status, STATUS.ACTIVE);
    assert.ok(active.startedAt, 'the fix starts when it becomes the step in hand');
    assert.strictEqual(session.todos[0].status, 'failed', 'the prompt tail sees the same ending');
    assert.strictEqual(session.todos[0].failedAt, failed.failedAt);
  });

  await test('TODO_WRITE: one step in hand — the first pending is promoted, several in_progress keep only the first', async () => {
    const session = new Session({ cwd: tmpdir('planfail-') });
    await tools.execute('todo_write', {
      todos: [{ content: 'read the panel', status: 'pending' }, { content: 'write the panel', status: 'pending' }],
    }, { session });
    assert.strictEqual(session.plan.steps[0].status, STATUS.ACTIVE, 'a list with no current step still has one in hand');
    assert.ok(session.plan.steps[0].startedAt);
    assert.strictEqual(session.plan.steps[1].status, STATUS.TODO);
    assert.deepStrictEqual(session.todos.map((t) => t.status), ['in_progress', 'pending'], 'the prompt tail speaks the same words');

    await tools.execute('todo_write', {
      todos: [{ content: 'read the panel', status: 'in_progress' }, { content: 'write the panel', status: 'in_progress' }],
    }, { session });
    assert.strictEqual(session.plan.steps.filter((s) => s.status === STATUS.ACTIVE).length, 1, 'exactly one current step');
    assert.strictEqual(session.plan.steps[1].status, STATUS.TODO);

    await tools.execute('todo_write', {
      todos: [{ content: 'read the panel', status: 'done' }, { content: 'write the panel', status: 'completed' }],
    }, { session });
    assert.deepStrictEqual(session.todos.map((t) => t.status), ['completed', 'completed'], 'aliases are normalised for the tail');
    assert.ok(session.todos.every((t) => t.completedAt));
  });

  await test('CONTINUE: resumes at the step after a failure, and never hands the failure back as work', async () => {
    const session = new Session({ cwd: tmpdir('planfail-') });
    session.plan = new Plan('finish the panel');
    session.plan.addSteps(['build the panel', 'smoke test', 'fix what the smoke found']);
    session.plan.steps[0].status = STATUS.FAILED;
    session.plan.steps[0].failedAt = iso();
    session.plan.steps[1].status = STATUS.FAILED;
    session.plan.steps[1].failedAt = iso();
    // No active step: the failure left the plan between steps.
    const submitted = [];
    const app = { session, abort: null, submitted, submit(text, opts) { submitted.push({ text, opts }); return 'submitted'; } };

    const r = await cont.planContinue(app);
    assert.strictEqual(r.outcome, cont.OUTCOME.STARTED);
    assert.strictEqual(r.step, 3, 'the fix, not the failure');
    assert.match(r.text, /Resume at plan step 3 of 3: fix what the smoke found/);

    session.plan.steps[2].status = STATUS.DONE;
    const none = await cont.planContinue(app);
    assert.strictEqual(none.outcome, cont.OUTCOME.NOTHING_TO_DO, 'a plan of failures and a done step has no open work');
    assert.strictEqual(submitted.length, 1, 'and nothing was started');
  });
};
