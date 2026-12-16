'use strict';

/**
 * THE CHECKLIST (2026-12-15).
 *
 * While an agent works the person asked for one progress shape:
 *
 *     * implementing the settings   ✓ Done (12s)
 *     * smoke test                  ✗ failed
 *       - tool calls · 5 · shell · npm test
 *       - src/settings.js  +18 -7
 *
 * Real runtime state, never narration: the status words and elapsed time come
 * from the plan's own stamps, the calls and files from the actions the turn
 * really ran. These pin that shape, the window that keeps the active step on
 * screen, and the box that draws the checklist while the turn is live.
 */

const assert = require('assert');
const { test } = require('../helpers');
const checklist = require('../../src/ui/checklist');
const box = require('../../src/ui/activitybox');

const plain = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');
const at = (n) => new Date(Date.UTC(2026, 11, 15, 12, 0, n)).toISOString();
const steps = (list) => list.map(([text, status, extra = {}], i) => ({ id: `s${i}`, n: i + 1, text, status, ...extra }));

module.exports = async function () {
  await test('CHECKLIST: done says Done and how long it took; failed and in-flight say their own thing', () => {
    const now = Date.parse(at(40));
    const done = { text: 'implementing the settings', status: 'done', startedAt: at(0), completedAt: at(12) };
    const failed = { text: 'smoke test', status: 'failed', startedAt: at(12), failedAt: at(19) };
    const active = { text: 'fixing the smoke', status: 'active', startedAt: at(19) };
    const todo = { text: 'write the report', status: 'todo' };

    assert.strictEqual(plain(checklist.statusOf(done, now)), '✓ Done (12s)');
    assert.strictEqual(plain(checklist.statusOf(failed, now)), '✗ failed', 'a failure is not given a completion time');
    assert.strictEqual(plain(checklist.statusOf(active, now)), '● 21s');
    assert.strictEqual(plain(checklist.statusOf(todo, now)), '○');
  });

  await test('CHECKLIST: a reopened step counts from now, never frozen at the failure it left behind', () => {
    const now = Date.parse(at(60));
    const reopened = { text: 'fixing the smoke', status: 'active', startedAt: at(12), failedAt: at(19) };
    assert.strictEqual(plain(checklist.statusOf(reopened, now)), '● 48s', 'the active timer runs; failedAt is not its end');
  });

  await test('CHECKLIST: one step is `* <what it is>  <outcome>`, the shape the person asked for', () => {
    const now = Date.parse(at(40));
    const done = { text: 'implementing the settings', status: 'done', startedAt: at(0), completedAt: at(12) };
    assert.strictEqual(plain(checklist.stepLine(done, { now, width: 120 })), '* implementing the settings  ✓ Done (12s)');
    const failed = { text: 'smoke test', status: 'failed', startedAt: at(12), failedAt: at(19) };
    assert.strictEqual(plain(checklist.stepLine(failed, { now, width: 120 })), '* smoke test  ✗ failed');
  });

  await test('CHECKLIST: under the active step, the calls it made and the files it changed, with +n -n', () => {
    const rows = checklist.detailRows({
      recent: [
        { name: 'edit_file', target: '/project/src/settings.js', path: '/project/src/settings.js', ok: true, added: 18, removed: 7 },
        { name: 'edit_file', target: '/project/src/theme.js', path: '/project/src/theme.js', ok: true, added: 3, removed: 1 },
        { name: 'edit_file', target: '/project/src/third.js', path: '/project/src/third.js', ok: true, added: 1, removed: 1 },
        // A READ IS NOT A CHANGE: it must not appear in the file rows.
        { name: 'read_file', target: '/project/src/read.js', path: '/project/src/read.js', ok: true },
      ],
      phase: { phase: 'RUNNING_TOOL', tool: 'shell', target: 'npm test' },
      cwd: '/project',
      width: 140,
    }).map(plain);
    assert.strictEqual(rows[0], '- tool calls · 5 · shell · npm test', 'the running call is the one named');
    assert.deepStrictEqual(rows.slice(1), [
      '- src/theme.js +3 -1',
      '- src/third.js +1 -1',
    ], 'the most recent files, relative to the project, never more than two');
  });

  await test('CHECKLIST: the whole list draws the active step with its work under it; dropped rows are not work', () => {
    const now = Date.parse(at(40));
    const plan = {
      steps: steps([
        ['read the settings', 'done', { startedAt: at(0), completedAt: at(6) }],
        ['rewrite the panel', 'active', { startedAt: at(6) }],
        ['smoke test', 'failed', { startedAt: at(6), failedAt: at(9) }],
        ['write the report', 'todo'],
        ['an idea that was dropped', 'dropped'],
      ]),
    };
    const rows = checklist.rows({
      plan,
      recent: [
        { name: 'read_file', target: 'src/a.js' },
        { name: 'edit_file', target: '/project/src/app.js', path: '/project/src/app.js', ok: true, added: 18, removed: 7 },
      ],
      cwd: '/project',
      width: 120,
      now,
    }).map(plain);

    assert.deepStrictEqual(rows, [
      '* read the settings  ✓ Done (6s)',
      '* rewrite the panel  ● 34s',
      '- tool calls · 2 · edited · /project/src/app.js',
      '- src/app.js +18 -7',
      '* smoke test  ✗ failed',
      '* write the report  ○',
    ]);
  });

  await test('CHECKLIST: a long plan keeps the ACTIVE step in the window', () => {
    const list = Array.from({ length: 8 }, (_, i) => [`step ${i + 1}`, i < 6 ? 'done' : i === 6 ? 'active' : 'todo']);
    const rows = checklist.rows({ plan: { steps: steps(list) }, width: 100 }).map(plain);
    assert.strictEqual(rows[0], '  … 2 earlier step(s)');
    assert.ok(rows.some((r) => r.includes('step 7') && r.includes('●')), 'the step in hand is on screen');
    assert.ok(!rows.some((r) => r.includes('step 1')), 'and the oldest are folded away');
    assert.ok(rows.length <= checklist.MAX_STEPS + 2, `bounded: ${rows.length}`);

    // After a failure the window follows the NEXT OPEN step, never the tail.
    const afterFailure = [
      ['step 1', 'done'], ['step 2', 'done'], ['step 3', 'done'],
      ['smoke test', 'failed'],
      ...Array.from({ length: 6 }, (_, i) => [`fix ${i + 1}`, 'todo']),
    ];
    const nextRows = checklist.rows({ plan: { steps: steps(afterFailure) }, width: 100 }).map(plain);
    assert.ok(nextRows.some((r) => r.includes('fix 1')), 'the first open step is on screen');
    assert.ok(!nextRows.some((r) => r.includes('step 1 ')), 'the early completed steps are folded');
  });

  await test('BOX: the checklist is the box content while the turn is live, and the box closes with the turn', () => {
    const now = Date.parse(at(40));
    const state = {
      busy: true,
      plan: { steps: steps([['implementing the settings', 'active', { startedAt: at(19) }]]) },
      recent: [],
      phase: null,
      cwd: '/project',
      phaseSince: now - 5000,
    };
    const s = box.summary(state, now, 100);
    assert.ok(s && Array.isArray(s.plan) && s.plan.length, 'the live plan is what the box says');
    assert.strictEqual(plain(s.plan[0]), '* implementing the settings  ● 21s');
    const drawn = box.draw(state, 100, 4, now).map(plain).join('\n');
    assert.match(drawn, /implementing the settings/, 'drawn even when there is no thinking or commentary to show');
    assert.strictEqual(box.summary({ ...state, busy: false }, now, 100), null, 'finished work goes to the conversation, not the box');
  });

  await test('BOX: expanded completed-call ticks sit ABOVE the thinking lines (done work precedes current reasoning)', () => {
    const progress = require('../../src/streamprogress');
    const now = Date.parse(at(40));
    const live = progress.begin(now - 10000);
    progress.reasoning(live, 2100, now - 4000);
    progress.thought(live, 'ZebraQuokka reasoning marker');
    const state = {
      busy: true,
      activityExpanded: true,
      plan: { steps: steps([['read ring keys', 'active', { startedAt: at(19) }], ['fix timeline', 'todo']]) },
      recent: [
        { name: 'grep', target: 'fn sync_rings', ok: true },
        { name: 'read_file', target: 'src/nav.js', ok: true },
        { name: 'shell', target: 'grep -n track_lanes', ok: true },
      ],
      phase: { phase: 'RECEIVING', live },
      cwd: '/project',
      phaseSince: now - 5000,
    };
    const drawn = box.draw(state, 100, 14, now).map(plain);
    const tickAt = drawn.findIndex((r) => r.includes('✓ grep'));
    const thoughtAt = drawn.findIndex((r) => r.includes('ZebraQuokka reasoning marker'));
    assert.ok(tickAt >= 0, `tick rows drawn:\n${drawn.join('\n')}`);
    assert.ok(thoughtAt >= 0, 'the thinking lines are drawn');
    assert.ok(tickAt < thoughtAt, 'completed calls sit above the LLM thought, never below it');
  });

  await test('BOX: the one-row fallback shows the step in hand, not the oldest row in the window', () => {
    const now = Date.parse(at(40));
    const state = {
      busy: true,
      plan: { steps: steps([
        ['read the settings', 'done', { startedAt: at(0), completedAt: at(4) }],
        ['write the panel', 'active', { startedAt: at(4) }],
        ['run the smoke', 'todo'],
      ]) },
      recent: [],
      phase: { phase: 'WAITING_MODEL' },
      cwd: '/project',
    };
    const one = box.draw(state, 100, 1, now).map(plain).join('');
    assert.match(one, /write the panel/, 'the active step is the one row');
    assert.doesNotMatch(one, /read the settings/, 'not the oldest completed step');
  });

  await test('BOX: without a plan the one activity line says the call; the checklist is the box\'s own work', () => {
    const now = Date.parse(at(40));
    const state = {
      busy: true,
      plan: null,
      phase: { phase: 'WAITING_MODEL', live: null },
      phaseSince: now - 5000,
      recent: [
        { name: 'read_file', target: 'src/a.js' },
        { name: 'edit_file', target: '/project/src/app.js', path: '/project/src/app.js', ok: true, added: 2, removed: 1 },
      ],
      cwd: '/project',
    };
    // ONE ACTIVITY LINE (2026-10-01): a tool acting is said once, on the line.
    // The box opens for a checklist, not to repeat the line.
    const none = box.summary(state, now, 100);
    assert.ok(!none || !none.plan, 'no checklist, no checklist block');
    assert.strictEqual(box.rows(state, 99, now), 0, 'the line owns the running call');

    // With a checklist, the calls hang under its active step.
    const withPlan = { ...state, plan: { steps: steps([['implementing the settings', 'active', { startedAt: at(19) }]]) } };
    const p = box.summary(withPlan, now, 100);
    assert.ok(p.plan.some((r) => /tool calls/.test(plain(r))), 'the checklist carries the calls under the active step');

    // A plan whose steps are all finished is context, not live progress.
    const finished = {
      steps: steps([
        ['read the settings', 'done', { startedAt: at(0), completedAt: at(4) }],
        ['write the panel', 'done', { startedAt: at(4), completedAt: at(8) }],
      ]),
    };
    const done = box.summary({ ...state, plan: finished }, now, 100);
    assert.ok(!done || !done.plan, 'a finished plan does not sit in the live box');
    assert.strictEqual(box.rows({ ...state, plan: finished }, 99, now), 0, 'and it takes no rows');

    // The last turn's calls are not presented as this turn's work.
    const stale = box.summary({ ...withPlan, turnCalls: [] }, now, 100);
    assert.ok(!stale.plan.some((r) => /tool calls/.test(plain(r))), 'no stale calls under the active step');
  });
};
