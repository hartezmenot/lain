'use strict';

/**
 * EXIT MUST NOT WAIT FOR A REFRESH (reported live: `/model refresh` in flight,
 * LAIN would not exit until every provider had been re-read).
 *
 * The chain: the REPL parks in `await app.handle(...)` for a command, so
 * wantExit alone never reaches it. The fix, three layers:
 *   1. repl.js gives each command an AbortController (app._cmdAbort); the exit
 *      and Ctrl+C-cancel actions abort it.
 *   2. Cooperative long sweeps check the signal BETWEEN steps — modelcatalog
 *      refresh (families, accounts), connections.discoverAll (connections) —
 *      so aborting bounds the wait to the step already running.
 *   3. teardown.shutdown caps every step (STEP_TIMEOUT_MS): one hung cleanup
 *      step can no longer hold the whole exit open.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test } = require('../helpers');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', '..', 'src', ...p), 'utf8');

module.exports = async function () {
  await test('EXIT ABORT: modelcatalog.refresh stops between families when aborted', async () => {
    const mc = require('../../src/modelcatalog');
    const ctl = new AbortController();
    ctl.abort();
    const t0 = Date.now();
    const r = await mc.refresh({}, { signal: ctl.signal });
    assert.strictEqual(r.cancelled, true);
    assert.ok(Date.now() - t0 < 2000, 'returns promptly instead of sweeping every provider');
    // And without a signal the shape is unchanged (the IDE route passes none).
    assert.strictEqual(typeof mc.refresh, 'function');
  });

  await test('EXIT ABORT: discoverAll breaks between connections when aborted', async () => {
    const conns = require('../../src/connections');
    const ctl = new AbortController();
    ctl.abort();
    const results = await conns.discoverAll(
      [{ id: 'dead-1', baseUrl: 'http://127.0.0.1:1/v1' }, { id: 'dead-2', baseUrl: 'http://127.0.0.1:1/v1' }],
      { force: true, signal: ctl.signal },
    );
    assert.deepStrictEqual(results, [], 'no connection is even asked once aborted');
  });

  await test('EXIT ABORT: the REPL wires a per-command abort into exit and interrupt', () => {
    const repl = read('repl.js');
    assert.match(repl, /app\._cmdAbort = new AbortController\(\)/, 'each command gets a controller');
    assert.ok((repl.match(/_cmdAbort\.abort\(\)/g) || []).length >= 2, 'both exit and Ctrl+C-cancel abort it');
    const cat = read('appcatalog.js');
    assert.match(cat, /app\._cmdAbort/, 'ensureCatalog prefers the command signal over the stale turn abort');
    const mc = read('modelcatalog.js');
    assert.match(mc, /signal\.aborted/, 'refresh checks the signal between steps');
  });

  await test('EXIT ABORT: a cancelled verification stores nothing, and partial counts as unverified', async () => {
    // The live trap: Ctrl+C during the Agent test (now correctly cancellable) saved
    // a 'partial' record; partial both failed the verified check AND suppressed the
    // retest on the next pick — the model wedged unpickable on the old selection.
    const la = require('../../src/localagent');
    const src = read('localagent.js');
    assert.match(src, /signal\.aborted\) return \{ ok: false, cancelled: true/, 'a cancelled run returns before storing');
    const mc = require('../../src/modelcommand');
    const rc = require('../../src/runtimeconnections');
    const realCurrent = la.current; const realRowFor = rc.rowFor;
    try {
      rc.rowFor = () => ({ locality: 'local' });
      la.current = () => ({ result: 'partial' });
      assert.strictEqual(mc.localUnverified({}, 'strata/x'), true, 'partial re-runs the test on pick instead of refusing forever');
      la.current = () => ({ result: 'verified' });
      assert.strictEqual(mc.localUnverified({}, 'strata/x'), false, 'verified picks straight through');
      la.current = () => null;
      assert.strictEqual(mc.localUnverified({}, 'strata/x'), true, 'never-tested is unverified');
      rc.rowFor = () => ({ locality: 'runtime' });
      assert.strictEqual(mc.localUnverified({}, 'opencode/x'), false, 'non-local rows are not gated here');
    } finally { la.current = realCurrent; rc.rowFor = realRowFor; }
  });

  await test('PROFILE PER SESSION: compactAtOverride wins over the table, validates, and rides turnCfg', async () => {
    const prof = require('../../src/profile');
    assert.strictEqual(prof.validOverride(0.6), 0.6);
    assert.strictEqual(prof.validOverride(2), null, 'out of range is no override');
    assert.strictEqual(prof.validOverride('x'), null);
    assert.strictEqual(prof.compactAt('ECO', null, 0.6), 0.6, 'override beats the ECO table value');
    assert.strictEqual(prof.compactAt('ECO', null), 0.92, 'table value without an override');
    assert.ok(Math.abs(prof.compactAt('NORMAL', 'low', 0.6) - 0.55) < 1e-9, 'effort shift still applies on top of an override (new Low = old Medium, −0.05)');
    // due() honours the per-turn cfg override (the race-free A/B seam).
    const compactor = require('../../src/compactor');
    const session = { contextChars: () => 300000 };
    const pc = { ctx: 128000, maxTokens: 4096 };
    assert.strictEqual(compactor.due(session, pc, { executionProfile: 'ECO' }), false, '300k chars (83k tok) is under ECO-new 92% of 120k usable');
    assert.strictEqual(compactor.due(session, pc, { executionProfile: 'ECO', compactAtOverride: 0.6 }), true, 'the same session compacts under a 0.6 override');
    // turnCfg carries the session's override onto the cloned cfg, never the shared app.cfg.
    const sv = require('../../src/sessionviews');
    const fakeApp = { cfg: {}, session: { profile: 'ECO', compactAtOverride: 0.6, cwd: '/tmp' } };
    const cfg = sv.turnCfg(fakeApp, fakeApp.session);
    assert.strictEqual(cfg.compactAtOverride, 0.6);
    assert.strictEqual(fakeApp.cfg.compactAtOverride, undefined, 'the shared cfg is not mutated');
  });

  await test('EXIT ABORT: teardown steps are time-capped so exit always proceeds', async () => {
    const td = require('../../src/teardown');
    assert.strictEqual(typeof td.STEP_TIMEOUT_MS, 'number');
    assert.ok(td.STEP_TIMEOUT_MS >= 1000 && td.STEP_TIMEOUT_MS <= 10000, 'a sane bound');
    // A fake app whose steps mostly no-op; the point is shutdown RETURNS promptly.
    const fakeApp = {
      _sibling: null,
      _botService: null,
      _jobs: null,
      _desktop: null,
      jobs: { cancelAll() {} },
      pool: () => ({ ids: () => [], live: () => null }),
      session: { save() {} },
      apprc: null,
    };
    const t0 = Date.now();
    const r = await td.shutdown(fakeApp, { why: 'test', closeWindow: false });
    assert.ok(Date.now() - t0 < 30000, 'shutdown completes (steps that cannot run here are recorded, not fatal)');
    assert.ok(r && typeof r.ok === 'boolean' && Array.isArray(r.problems));
  });
};
