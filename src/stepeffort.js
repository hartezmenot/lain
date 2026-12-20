'use strict';

/** THINK WHERE IT COUNTS — at High and above, the chosen effort is spent on the steps that decide something:
 *  choosing the change, recovering from a failure, and (XHigh, Max) one review. Routine steps run at low.
 *  Low and Medium do the same, two levels deeper, when the request lists three or more rules. */

const DEEP = new Set(['high', 'xhigh', 'max']);
const REVIEWS = new Set(['xhigh', 'max']);
/** Max decides at XHigh (same checks, 30% less output) and keeps its full effort for a failure and the review. */
const DECIDE = { max: 'xhigh' };
/** Low and Medium decide deeper when the request lists many rules (simpleprompt.manyRules). */
const RAISE = { low: 'high', medium: 'xhigh' };
/** Measured on Luna only (2026-12, 4 ordinary and 3 hard tasks); every other model keeps one effort for the whole turn. */
function on(pc, session = null) {
  const e = String((pc && pc.reasoningEffort) || '').toLowerCase();
  return Boolean(pc) && !pc.lainEffort && (DEEP.has(e) || Boolean(RAISE[e] && session && require('./simpleprompt').manyRules(session))) && /gpt-6-luna/i.test(String(pc.model || ''));
}
const REVIEW_SAY = 'The check passes. Review once now: compare the change with every stated requirement and the inputs the tests miss. If nothing is wrong, report. Fix only a real fault.';

/** { effort, review } for the next request, from what the turn has done so far (guide.facts). */
function choose(effort, f, reviewed = false) {
  const full = String(effort || '').toLowerCase();
  if (RAISE[full]) {
    const decide = f.repeats >= 1 || f.check === 'fail' || (!f.edits && (f.calls || f.kind === 'project'));
    return { effort: decide ? RAISE[full] : 'low', review: false };
  }
  if (!DEEP.has(full)) return { effort, review: false };
  if (f.repeats >= 1 || f.check === 'fail') return { effort, review: false };
  if (!f.edits) return { effort: f.calls || f.kind === 'project' ? (DECIDE[full] || effort) : 'low', review: false };   // the first step only opens files, unless there are none
  const review = f.check === 'pass' && REVIEWS.has(full) && !reviewed;
  return { effort: review ? effort : 'low', review };
}

module.exports = { on, choose, REVIEW_SAY };
