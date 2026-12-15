'use strict';

/** BATCH SMOKE — the supervisor's half of the Batch strategy (runstrategy BATCH).
 *
 *  The rhythm: the Agent reads only what the change needs, records the write set
 *  (plan steps: what to write / remove / edit — the checkpoint the supervisor
 *  keeps), applies the whole set, then STOPS. This module is the stop's other
 *  half: LAIN itself smoke-runs the project's whole suite once (the run_tests
 *  tool, classified like any other run and recorded as verification evidence).
 *  Pass → the turn closes. Fail → submitclose flips the strategy back to NORMAL
 *  and hands the Agent the failure for small-step fixing (small read, small fix,
 *  targeted test) — the batch was one big step, the repair is deliberately not.
 */

const OUT_CAP = 12_000;

/** Run the smoke pass for a finished batch turn. Never throws. */
async function run(app, record) {
  const session = app && app.session;
  const changed = [...new Set(((record && record.mutations) || []).map((m) => m && (m.path || m.file)).filter(Boolean))];
  if (!session || !changed.length) return { ran: false, why: 'no mutations in this turn' };
  let r;
  try {
    // Through toolstep.js — the ONE sanctioned caller of the tool door
    // (compactionrule GUARD). The smoke is a tool call like any other: gate,
    // ledger and evidence.observe all apply; there is no second way in.
    const stepped = await require('./toolstep').run(
      { name: 'run_tests', input: { which: 'project', force: true } },
      { session, evidence: session.evidence || null, toolCtx: { app, session, cwd: session.cwd } },
    );
    r = stepped && stepped.result;
  } catch (e) {
    return { ran: true, ok: false, state: 'BLOCKED', changed, output: `the smoke run could not start: ${(e && e.message) || e}` };
  }
  const state = (r && r.meta && r.meta.testState) || '';
  const ok = state === require('./testing').STATE.TESTS_PASSED;
  return { ran: true, ok, state: state || 'UNKNOWN', changed, command: (r && r.meta && r.meta.command) || '', output: String((r && r.output) || '') };
}

/** The small-step instruction handed back when the smoke fails. */
function fixPrompt(smoke) {
  const files = (smoke.changed || []).slice(0, 12).join(', ');
  const out = String(smoke.output || '').slice(0, OUT_CAP);
  return [
    `The smoke run ${smoke.command ? `(${smoke.command}) ` : ''}FAILED (${smoke.state}) after the write phase. Files changed: ${files}.`,
    'Final fix pass in SMALL steps now (strategy is back to Normal): small read of the failing area, small fix, then run the specific failing tests. Do not redo the whole write phase.',
    '',
    '--- smoke output ---',
    out,
  ].join('\n');
}

module.exports = { run, fixPrompt, OUT_CAP };
