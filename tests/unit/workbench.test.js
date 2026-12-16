'use strict';

/**
 * PHASE 8 — CHAT SUPERVISES THE CODING AGENT (supervision.js, runstrategy.js,
 * quotapause.js, workbenchroutes.js).
 *
 *   - Coding requires a project folder; Chat does not; attach / move / remove
 *   - a broad Coding request is offered "Plan in Chat first" / "Implement directly"
 *   - Chat never races a running Agent: status, urgent steer, pending steer
 *   - checkpoints summarise phases; Phased waits; Long Context Phasing continues
 *     unless a blocking finding / proposed delta / failure / quota stops it
 *   - the Long Context warning is honest (a range only from real numbers)
 *   - a profile change mid-run applies at the next checkpoint
 *   - ▶ Continue re-checks now — never waits for the stale predicted reset
 *   - Send to Coding Agent uses the SAME session, seeds the approved plan
 *   - the state persists with the session
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir, writeScript } = require('../helpers');

module.exports = async function () {
  const { App } = require('../../src/app');
  const sup = require('../../src/supervision');
  const rs = require('../../src/runstrategy');
  const wb = require('../../src/workbench');
  const { ROUTES } = require('../../src/harnessapp/routes');
  const mk = () => new App({ out: { write() {}, on() {}, columns: 100, rows: 30, isTTY: false }, interactive: false, cwd: tmpdir('wb-') });
  const call = (app, k, body) => ROUTES[`POST ${k}`](app, body || {});
  const seedPlan = (app, steps) => require('../../src/plan').seedFromCore(app.session, { objective: 'fixture', remaining: steps });
  const done = (app, note = 'ok') => { const p = app.session.plan; p.complete(note); p.steps.filter((x) => x.status === 'DONE').forEach((x) => { x.completedAt = x.completedAt || Date.now(); }); };
  const record = (extra = {}) => ({ turnId: 't1', stopReason: 'end', usage: { inputTokens: 1200, outputTokens: 300 }, errors: [], mutations: [], ...extra });

  await test('PROJECT BINDING: Chat needs none; Coding Agent requires a folder; attach enables it; Remove makes the session Unassigned again', async () => {
    const app = mk();
    const det = await call(app, '/api/project/detach');
    assert.strictEqual(det.code, 200, det.body.why);
    assert.strictEqual(det.body.project.attached, false);
    const r = require('../../src/harnessapp/viewroutes').submit(app, { view: 'coding', text: 'rename foo to bar' });
    assert.strictEqual(r.code, 409);
    assert.strictEqual(r.body.projectRequired, true);
    assert.match(r.body.why, /Coding requires a project folder/);
    const dir = tmpdir('wb-proj-');
    const at = await call(app, '/api/project/attach', { path: dir });
    assert.strictEqual(at.code, 200, at.body.why);
    assert.strictEqual(at.body.project.attached, true);
    const other = tmpdir('wb-proj2-');
    const mv = await call(app, '/api/project/attach', { path: other });
    assert.strictEqual(mv.code, 200, `move allowed before any code change: ${mv.body.why}`);
    assert.strictEqual(require('path').resolve(app.session.cwd), require('path').resolve(other));
  });

  await test('PLAN FIRST: a broad Coding request is offered Plan in Chat first / Implement directly — no model call; a small one is not', async () => {
    const app = mk();
    assert.strictEqual(sup.isBroad('Rewrite the MODEL architecture and replace provider routing across all modules'), true);
    assert.strictEqual(sup.isBroad('rename this function'), false);
    assert.strictEqual(sup.isBroad('Run the tests.'), false);
    const r = require('../../src/harnessapp/viewroutes').submit(app, { view: 'coding', text: 'Rewrite the session ownership across all modules' });
    assert.strictEqual(r.body.accepted, false);
    assert.strictEqual(r.body.offer.kind, 'PLAN_FIRST');
    assert.deepStrictEqual(r.body.offer.choices, ['plan', 'direct']);
    assert.ok(!app.abort, 'nothing started');
  });

  await test('SUPERVISION: while the Agent runs, Chat answers status, records pending steers, and asks before an urgent steer', async () => {
    const app = mk();
    seedPlan(app, ['scaffold', 'engine', 'summary']);
    app.session.thread = 'coding';
    app.abort = new AbortController();
    const steers = [];
    app.queueSteer = (t, when) => steers.push([t, when]);
    const vr = require('../../src/harnessapp/viewroutes');
    const st = vr.submit(app, { view: 'chat', text: 'status' });
    assert.strictEqual(st.body.supervised.kind, 'status');
    assert.match(st.body.supervised.text, /Phase 1 of 3 · Implementing/);
    assert.match(st.body.supervised.text, /Waiting for the Agent's next checkpoint/);
    const p = vr.submit(app, { view: 'chat', text: 'also use a shared model cache' });
    assert.strictEqual(p.body.supervised.kind, 'pending');
    assert.strictEqual(sup.pendingSteers(app.session).length, 1);
    assert.strictEqual(steers.length, 0, 'not injected into the running work');
    const u = vr.submit(app, { view: 'chat', text: 'stop changing the loader and use the session owner instead' });
    assert.strictEqual(u.body.supervised.kind, 'urgent');
    const o = u.body.supervised.offer;
    assert.match(o.text, /may consume significantly more usage/);
    const a = await call(app, '/api/workbench/answer', { id: o.id, choice: 'now' });
    assert.strictEqual(a.code, 200, a.body.why);
    assert.deepStrictEqual(steers, [['stop changing the loader and use the session owner instead', 'NOW']], 'applied at the next safe step boundary');
    assert.ok(/do not write new implementation instructions/.test(sup.chatContext(app)), 'Chat is told not to race');
    app.abort = null;
  });

  await test('CHECKPOINT (Phased): a phase summary lands with landed / remaining; pending steers are put to the person; LAIN waits', async () => {
    const app = mk();
    seedPlan(app, ['scaffold CLI', 'test discovery', 'summary output']);
    rs.set(app.session, 'PHASED');
    sup.addSteer(app.session, 'use a shared model cache');
    done(app, 'CLI scaffolded');
    const cp = sup.checkpoint(app, record({ mutations: [{ path: 'src/cli.js' }] }));
    assert.ok(!cp.next, 'Phased never continues on its own');
    assert.ok(cp.phase.landed.some((l) => /scaffold CLI/.test(l)));
    assert.deepStrictEqual(cp.phase.remaining, ['2. test discovery', '3. summary output']);
    const kinds = wb.openOffers(app.session).map((o) => o.kind);
    assert.ok(kinds.includes('PENDING_STEERS'));
    assert.ok(kinds.includes('PHASE_REVIEW'));
    assert.ok(kinds.includes('FAST_OFFER'), 'LAIN offers Fast at a safe checkpoint (not the model)');
  });

  await test('LONG CONTEXT PHASING: warned first (honest estimate); then continues phase after phase; a blocking finding or proposed delta stops it', async () => {
    const app = mk();
    seedPlan(app, ['one', 'two', 'three', 'four']);
    const req = await call(app, '/api/workbench/strategy', { kind: 'long context phasing' });
    assert.strictEqual(req.body.needsConfirm, true);
    assert.strictEqual(req.body.offer.estimate.known, false);
    assert.strictEqual(req.body.offer.estimate.text, 'High usage expected.', 'no invented percentage without data');
    const c = await call(app, '/api/workbench/answer', { id: req.body.offer.id, choice: 'continue' });
    assert.strictEqual(c.body.strategy.kind, 'LONG_CONTEXT');
    done(app, 'one done');
    const cp1 = sup.checkpoint(app, record());
    assert.ok(cp1.next && /phase 2 — two/.test(cp1.next), cp1.next);
    assert.ok(!wb.openOffers(app.session).some((o) => o.kind === 'PHASE_REVIEW'), 'no question after a trivial phase');
    sup.reportFinding(app.session, { severity: 'major', summary: 'CLI still writes model state through the old path', blocking: true, possible_fix: 'migrate the CLI to sessionintel' });
    done(app, 'two done');
    const cp2 = sup.checkpoint(app, record());
    assert.ok(!cp2.next, 'paused on the blocking finding');
    assert.match(cp2.phase.decision.why, /blocking finding/);
    assert.ok(wb.openOffers(app.session).some((o) => o.kind === 'PHASE_REVIEW'));
    sup.openFindings(app.session).forEach((f) => { f.state = 'RESOLVED'; });
    sup.reportFinding(app.session, { summary: 'another CLI state owner must be migrated', adds_work: 'migrate the CLI state owner' });
    const cp3 = sup.checkpoint(app, record());
    assert.ok(!cp3.next);
    const delta = wb.openOffers(app.session).find((o) => o.kind === 'PLAN_DELTA');
    assert.ok(delta, 'scope expansion goes to the person');
    const stepsBefore = app.session.plan.steps.length;
    await call(app, '/api/workbench/answer', { id: delta.id, choice: 'add' });
    assert.strictEqual(app.session.plan.steps.length, stepsBefore + 1, 'added only on approval');
  });

  await test('ESTIMATE: a range only from observed phases and a provider window; review policy every 3 phases', async () => {
    const app = mk();
    seedPlan(app, ['a', 'b', 'c', 'd', 'e']);
    const w = wb.of(app.session);
    w.phases.push({ usage: { input: 800, output: 200 } }, { usage: { input: 1500, output: 500 } });
    const rw = require('../../src/resetwindows');
    const was = rw.currentForRoute;
    rw.currentForRoute = () => ({ label: '5-hour', usedPercent: 20, observed: { tokens: 10000 } });
    try {
      const e = rs.estimate(app, app.session);
      assert.strictEqual(e.known, true);
      assert.strictEqual(e.text, 'Estimated additional usage: ~10–20% of the current 5-hour window');
    } finally { rw.currentForRoute = was; }
    rs.set(app.session, 'LONG_CONTEXT', 'EVERY_3');
    const r = [1, 2, 3].map(() => rs.afterPhase(app.session, []));
    assert.deepStrictEqual(r.map((x) => x.continue), [true, true, false]);
  });

  await test('PROFILE MID-RUN: Fast is queued while the Agent works and applies at the checkpoint', async () => {
    const app = mk();
    seedPlan(app, ['x', 'y']);
    app.session.thread = 'coding';
    app.abort = new AbortController();
    const q = await call(app, '/api/workbench/profile', { profile: 'fast' });
    assert.strictEqual(q.body.queued, true);
    assert.strictEqual(require('../../src/profile').of(app.session), 'NORMAL', 'the running turn is untouched');
    app.abort = null;
    sup.checkpoint(app, record());
    assert.strictEqual(require('../../src/profile').of(app.session), 'FAST');
    assert.strictEqual(wb.of(app.session).pendingProfile, null);
  });

  await test('SEND TO CODING AGENT: needs a project; then the SAME session runs the approved plan, seeded as its phases', async () => {
    const app = mk();
    process.env.LAIN_PROVIDER = 'mock';
    process.env.LAIN_MOCK_SCRIPT = writeScript(tmpdir('wb-script-'), [{ text: 'Working on step 1.' }]);
    try {
      const plans = require('../../src/planhandoff');
      const d = plans.draft(app.session, { text: 'Implementation plan\n1. Create CLI scaffold\n2. Discover tests\n3. Produce summary', origin: { view: 'chat' } });
      assert.ok(d.ok, d.why);
      await call(app, '/api/project/detach');
      const no = await call(app, '/api/plan/send', { id: d.plan.id });
      assert.strictEqual(no.code, 409);
      assert.strictEqual(no.body.projectRequired, true);
      assert.strictEqual(plans.find(app.session, d.plan.id).state, 'DRAFT', 'nothing accepted without a project');
      await call(app, '/api/project/attach', { path: tmpdir('wb-send-') });
      const id = app.session.id;
      const r = await call(app, '/api/plan/send', { id: d.plan.id });
      assert.strictEqual(r.code, 200, r.body.why);
      assert.strictEqual(app.session.id, id, 'same session');
      assert.strictEqual(plans.find(app.session, d.plan.id).state, 'ACCEPTED');
      assert.deepStrictEqual(app.session.plan.steps.map((x) => x.text), ['Create CLI scaffold', 'Discover tests', 'Produce summary']);
      for (let i = 0; i < 100 && app.abort; i++) await new Promise((x) => setTimeout(x, 30));
    } finally { delete process.env.LAIN_PROVIDER; delete process.env.LAIN_MOCK_SCRIPT; }
  });

  await test('BATCH: kind selectable, prompt section rides the live tail only under BATCH', async () => {
    const app = mk();
    const sp = require('../../src/simpleprompt');
    assert.strictEqual(sp.batchSection(app.session), '', 'no section under Normal');
    const r = rs.request(app, 'batch');
    assert.ok(r.ok, JSON.stringify(r));
    assert.strictEqual(rs.get(app.session).kind, 'BATCH');
    assert.strictEqual(rs.LABEL.BATCH, 'Batch');
    const sec = sp.batchSection(app.session);
    assert.match(sec, /READ only what this change needs/);
    assert.match(sec, /todo_write/);
    assert.match(sec, /STOP after the writes/);
    assert.match(sec, /supervisor smoke-runs/);
    assert.ok(sp.live(app.session, app).includes('Batch strategy'), 'the section is in the live tail');
    rs.set(app.session, 'NORMAL');
    assert.strictEqual(sp.batchSection(app.session), '', 'section gone again under Normal');
  });

  await test('BATCH SMOKE: pass closes the turn; failure flips to Normal with a small-step fix prompt', async () => {
    const app = mk();
    app.session.cwd = tmpdir('wb-batch-');
    const smoke = require('../../src/batchsmoke');
    const testing = require('../../src/testing');
    const record = (extra = {}) => ({ turnId: 'tb', stopReason: 'end', mutations: [{ path: 'a.js' }, { path: 'b.js' }], usage: { inputTokens: 10, outputTokens: 5, requests: 1 }, errors: [], ...extra });
    const tools = require('../../src/tools');
    const realExecute = tools.execute;
    try {
      // No mutations → nothing ran.
      assert.strictEqual((await smoke.run(app, record({ mutations: [] }))).ran, false);
      // Passing suite.
      tools.execute = async () => ({ output: 'ok', meta: { testState: testing.STATE.TESTS_PASSED, command: 'npm test' } });
      let out = await smoke.run(app, record());
      assert.deepStrictEqual([out.ran, out.ok, out.changed.length], [true, true, 2]);
      // Failing suite → fix prompt names small steps and carries the output.
      tools.execute = async () => ({ output: 'FAIL detail here', meta: { testState: testing.STATE.TESTS_FAILED, command: 'npm test' } });
      out = await smoke.run(app, record());
      assert.strictEqual(out.ok, false);
      const fix = smoke.fixPrompt(out);
      assert.match(fix, /SMALL steps/);
      assert.match(fix, /FAIL detail here/);
      // submitclose: fail flips BATCH → NORMAL and submits the fix turn.
      rs.set(app.session, 'BATCH');
      const submitted = [];
      app.submit = async (text, opts) => { submitted.push({ text, opts }); return { fixTurn: true }; };
      app.wantExit = false;
      const rec = await require('../../src/submitclose').after(app, record(), 'do the batch');
      assert.strictEqual(rs.get(app.session).kind, 'NORMAL', 'strategy flipped back to Normal');
      assert.strictEqual(submitted.length, 1);
      assert.strictEqual(submitted[0].opts.from, 'batch-fix');
      assert.match(submitted[0].text, /SMALL steps/);
      assert.strictEqual(rec.fixTurn, true);
      // Pass path: no flip, no extra turn.
      tools.execute = async () => ({ output: 'ok', meta: { testState: testing.STATE.TESTS_PASSED, command: 'npm test' } });
      rs.set(app.session, 'BATCH');
      submitted.length = 0;
      const rec2 = await require('../../src/submitclose').after(app, record(), 'do the batch');
      assert.strictEqual(rs.get(app.session).kind, 'BATCH', 'still Batch after a passing smoke');
      assert.strictEqual(submitted.length, 0, 'no fix turn submitted');
      assert.ok(rec2 && rec2.batchSmoked, 'the record carries the smoke');
    } finally { tools.execute = realExecute; }
  });

  await test('PROFILE RHYTHM: each profile wears its designated method — NORMAL plain, ECO batch (cache-keeper knobs), FAST parallel; explicit always wins', async () => {
    const app = mk();
    const sp = require('../../src/simpleprompt');
    const prof = require('../../src/profile');
    assert.strictEqual(prof.COMPACT_AT.ECO, 0.92, 'ECO knobs stay cache-keeper: compacts as late as the window allows');
    assert.strictEqual(rs.strategyForProfile('ECO'), 'BATCH', 'ECO wears the Batch method');
    assert.strictEqual(rs.strategyForProfile('FAST'), 'PARALLEL');
    assert.strictEqual(rs.strategyForProfile('NORMAL'), 'NORMAL', 'NORMAL wears the plain method');
    assert.strictEqual(rs.ensureDerived(app.session, 'ECO'), 'BATCH');
    assert.strictEqual(rs.ensureDerived(app.session, 'FAST'), 'PARALLEL');
    assert.strictEqual(rs.ensureDerived(app.session, 'NORMAL'), 'NORMAL');
    // Explicit choice sticks against derivation.
    rs.set(app.session, 'BATCH');
    assert.strictEqual(rs.get(app.session).explicit, true);
    assert.strictEqual(rs.ensureDerived(app.session, 'FAST'), 'BATCH', 'explicit Batch survives a FAST profile');
    // The parallel section rides the live tail only under PARALLEL, and reads read→report→fan out.
    rs.set(app.session, 'PARALLEL');
    assert.match(sp.parallelSection(app.session), /READ what the change needs/);
    assert.match(sp.parallelSection(app.session), /REPORT the plan/);
    assert.match(sp.parallelSection(app.session), /FAN OUT/);
    assert.match(sp.live(app.session, app), /Parallel strategy/);
    rs.set(app.session, 'NORMAL');
    assert.strictEqual(sp.parallelSection(app.session), '');
  });

  await test('PARALLEL SMOKE: a failed fan-out smoke flips to Normal for the final fix pass', async () => {
    const app = mk();
    app.session.cwd = tmpdir('wb-parallel-');
    const testing = require('../../src/testing');
    const tools = require('../../src/tools');
    const realExecute = tools.execute;
    try {
      tools.execute = async () => ({ output: 'FAIL fanout', meta: { testState: testing.STATE.TESTS_FAILED, command: 'npm test' } });
      rs.set(app.session, 'PARALLEL');
      const submitted = [];
      app.submit = async (text, opts) => { submitted.push({ text, opts }); return { fixTurn: true }; };
      app.wantExit = false;
      const rec = { turnId: 'tp', stopReason: 'end', mutations: [{ path: 'a.js' }], usage: { inputTokens: 10, outputTokens: 5, requests: 1 }, errors: [] };
      await require('../../src/submitclose').after(app, rec, 'fan out please');
      assert.strictEqual(rs.get(app.session).kind, 'NORMAL', 'flipped back for final fixing');
      assert.strictEqual(submitted.length, 1);
      assert.strictEqual(submitted[0].opts.from, 'batch-fix');
      assert.match(submitted[0].text, /SMALL steps/);
    } finally { tools.execute = realExecute; }
  });

  await test('PERSISTENCE: strategy, steers, findings and phases survive save and resume', async () => {
    const app = mk();
    rs.set(app.session, 'PHASED', 'EVERY_3');
    sup.addSteer(app.session, 'remember me');
    sup.reportFinding(app.session, { summary: 'kept' });
    app.session.save();
    const { Session } = require('../../src/session');
    const back = Session.resume(app.session.id);
    assert.strictEqual(back.workbench.strategy.kind, 'PHASED');
    assert.strictEqual(back.workbench.steers[0].text, 'remember me');
    assert.strictEqual(back.workbench.findings[0].summary, 'kept');
  });
};
