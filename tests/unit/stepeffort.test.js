'use strict';

/** THINK WHERE IT COUNTS — which step of a Luna turn gets which effort, and which route text goes with it. */

const assert = require('assert');
const { test } = require('../helpers');

module.exports = async function () {
  const se = require('../../src/stepeffort');
  const sp = require('../../src/simpleprompt');
  const f = (o = {}) => ({ calls: 3, edits: 0, check: 'none', repeats: 0, kind: 'bugfix', ...o });

  await test('STEP EFFORT: only Luna at High and above, and never with a LAIN effort', () => {
    const on = (model, reasoningEffort, lainEffort = null) => se.on({ model, reasoningEffort, lainEffort });
    assert.deepStrictEqual(['low', 'medium', 'high', 'xhigh', 'max'].map((e) => on('gpt-6-luna', e)), [false, false, true, true, true]);
    assert.strictEqual(on('claude-opus-5-5', 'max'), false);
    assert.strictEqual(on('gpt-6-luna', 'max', 'high'), false);
    assert.strictEqual(se.on(null), false);
  });

  await test('STEP EFFORT: deciding gets the thinking, routine steps run at low, Max decides at XHigh', () => {
    const e = (effort, o, reviewed) => se.choose(effort, f(o), reviewed).effort;
    assert.strictEqual(e('max', { calls: 0 }), 'low', 'the first step only opens files');
    assert.strictEqual(e('max', { calls: 0, kind: 'project' }), 'xhigh', 'a new project has none to open');
    assert.deepStrictEqual(['high', 'xhigh', 'max'].map((x) => e(x)), ['high', 'xhigh', 'xhigh']);
    assert.deepStrictEqual(['high', 'xhigh', 'max'].map((x) => e(x, { edits: 1, check: 'fail' })), ['high', 'xhigh', 'max']);
    assert.strictEqual(e('max', { edits: 1 }), 'low');
  });

  await test('STEP EFFORT: one review after the check passes, at XHigh and Max only', () => {
    const c = (effort, reviewed) => se.choose(effort, f({ edits: 1, check: 'pass' }), reviewed);
    assert.deepStrictEqual(c('max'), { effort: 'xhigh', review: true }, 'Max reviews at XHigh');
    assert.deepStrictEqual(c('xhigh'), { effort: 'xhigh', review: true });
    assert.deepStrictEqual(c('max', true), { effort: 'low', review: false });
    assert.deepStrictEqual(c('high'), { effort: 'low', review: false });
  });

  await test('STEP EFFORT: an ordinary request at XHigh and Max decides at High, skips the review, keeps full effort for a failure', () => {
    const c = (effort, o) => se.choose(effort, f(o), false, false);
    assert.deepStrictEqual(['high', 'xhigh', 'max'].map((x) => c(x).effort), ['high', 'high', 'high']);
    assert.deepStrictEqual(c('max', { edits: 1, check: 'pass' }), { effort: 'low', review: false });
    assert.deepStrictEqual(['xhigh', 'max'].map((x) => c(x, { edits: 1, check: 'fail' }).effort), ['xhigh', 'max']);
    assert.strictEqual(c('max', { calls: 0, kind: 'project' }).effort, 'high');
    assert.deepStrictEqual([se.routeEffort('max', false), se.routeEffort('xhigh', false), se.routeEffort('max', true), se.routeEffort('medium', false)], ['high', 'high', 'max', 'medium']);
    assert.ok(!/review once/.test(sp.routeLine('bugfix', se.routeEffort('max', false), true)));
  });

  await test('STEP EFFORT: Low and Medium decide deeper only when the request lists three or more rules', () => {
    const ask = (content) => ({ messages: [{ role: 'user', content }] });
    const rules = ask('Add refunds:\n- whole cents\n- never more than was paid\n- oldest line first'); const plain = ask('Fix the clock bug.\n- it shows 60 seconds');
    const on = (model, reasoningEffort, s) => se.on({ model, reasoningEffort }, s);
    assert.deepStrictEqual([on('gpt-6-luna', 'low', rules), on('gpt-6-luna', 'medium', rules), on('gpt-6-luna', 'low', plain), on('claude-opus-5-5', 'low', rules)], [true, true, false, false]);
    const e = (effort, o) => se.choose(effort, f(o));
    assert.deepStrictEqual([e('low').effort, e('medium').effort], ['high', 'xhigh']);
    assert.strictEqual(e('low', { calls: 0 }).effort, 'low', 'the first step only opens files');
    assert.strictEqual(e('medium', { edits: 1, check: 'fail' }).effort, 'xhigh');
    assert.deepStrictEqual(e('medium', { edits: 1, check: 'pass' }), { effort: 'low', review: false });
  });

  await test('STEP EFFORT: an on/off thinker at LAIN High and above thinks only on the steps that decide', () => {
    const r = (lainEffort, o) => se.routineOff({ model: 'strata/x', lainEffort }, f(o));
    assert.deepStrictEqual(['high', 'xhigh', 'max'].map((e) => r(e, { calls: 0 })), [true, true, true], 'the first step only opens files');
    assert.deepStrictEqual(['high', 'xhigh', 'max'].map((e) => r(e, { calls: 2 })), [false, false, false], 'choosing the change thinks');
    assert.strictEqual(r('high', { edits: 1, check: 'pass' }), true);
    assert.strictEqual(r('high', { edits: 1, check: 'fail' }), false, 'a failure thinks');
    assert.deepStrictEqual([r('low', { calls: 0 }), r('medium', { calls: 0 }), se.routineOff({ model: 'gpt-6-luna', reasoningEffort: 'high' }, f({ calls: 0 }))], [false, false, false]);
  });

  await test('STEP EFFORT: the route text follows it; other models keep the full route at High', () => {
    assert.ok(/Depth:/.test(sp.routeLine('bugfix', 'high', true)) && !/review once/.test(sp.routeLine('bugfix', 'high', true)));
    assert.ok(/review once/.test(sp.routeLine('bugfix', 'max', true)));
    assert.ok(sp.routeLine('bugfix', 'high').startsWith(sp.ROUTE.bugfix));
  });
};
