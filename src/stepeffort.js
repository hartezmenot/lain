'use strict';

/** THINK WHERE IT COUNTS — at High and above, the chosen effort is spent on the steps that decide something:
 *  choosing the change, recovering from a failure, and (XHigh, Max) one review. Routine steps run at low.
 *  Low and Medium do the same, two levels deeper, when the request lists three or more rules. */

const DEEP = new Set(['high', 'xhigh', 'max']);
const REVIEWS = new Set(['xhigh', 'max']);
/** Max decides and reviews at XHigh (round 14: Max gained nothing over XHigh, 6/6 each) and keeps its full effort for a failure. */
const DECIDE = { max: 'xhigh' };
/** AN ORDINARY REQUEST (fewer than three rule lines) at XHigh or Max decides at High and skips the review: in round 14 High
 *  passed all 8 ordinary runs without one, at 4.81 q/1k against XHigh's 1.68. A failure still gets the full effort. */
const PLAIN = { xhigh: 'high', max: 'high' };
/** The effort whose route text applies: an ordinary request at XHigh or Max reads High's (no review line). */
function routeEffort(effort, rules) { const e = String(effort || '').toLowerCase(); return (!rules && PLAIN[e]) || effort; }
/** Low and Medium decide deeper when the request lists many rules (simpleprompt.manyRules). */
const RAISE = { low: 'high', medium: 'xhigh' };
/** Measured on Luna only (2026-12, 4 ordinary and 3 hard tasks); every other model keeps one effort for the whole turn. */
function on(pc, session = null) {
  const e = String((pc && pc.reasoningEffort) || '').toLowerCase();
  return Boolean(pc) && !pc.lainEffort && (DEEP.has(e) || Boolean(RAISE[e] && session && require('./simpleprompt').manyRules(session))) && /gpt-6-luna/i.test(String(pc.model || ''));
}
/** LAIN'S OWN HIGH AND ABOVE ON A MODEL THAT CAN ONLY THINK OR NOT (local Strata, a declared thinking switch): thinking was on
 *  for every step, and on Qwen 3.5 9B High passed 1/4 ordinary tasks against 4/4 at Low. True when this step is routine
 *  (the same steps choose() runs at low), so the switch goes off for it; a failure or a repeat keeps thinking on. */
function routineOff(pc, f) {
  const e = String((pc && pc.lainEffort) || '').toLowerCase();
  return Boolean(pc) && DEEP.has(e) && choose(e, f, true, true).effort === 'low';
}
const REVIEW_SAY = 'The check passes. Review once now: compare the change with every stated requirement and the inputs the tests miss. If nothing is wrong, report. Fix only a real fault.';

/** { effort, review } for the next request, from what the turn has done so far (guide.facts). `rules`: the request lists three or more (simpleprompt.manyRules). */
function choose(effort, f, reviewed = false, rules = true) {
  const full = String(effort || '').toLowerCase();
  if (RAISE[full]) {
    const decide = f.repeats >= 1 || f.check === 'fail' || (!f.edits && (f.calls || f.kind === 'project'));
    return { effort: decide ? RAISE[full] : 'low', review: false };
  }
  if (!DEEP.has(full)) return { effort, review: false };
  if (f.repeats >= 1 || f.check === 'fail') return { effort, review: false };
  const plain = !rules && PLAIN[full];
  if (!f.edits) return { effort: f.calls || f.kind === 'project' ? (plain || DECIDE[full] || effort) : 'low', review: false };   // the first step only opens files, unless there are none
  const review = !plain && f.check === 'pass' && REVIEWS.has(full) && !reviewed;
  return { effort: review ? (DECIDE[full] || effort) : 'low', review };
}

module.exports = { on, choose, routeEffort, routineOff, REVIEW_SAY };
