'use strict';

/** THE RUN STRATEGY — how far the Coding Agent goes before a person looks. */

const wb = require('./workbench');

const KINDS = Object.freeze(['NORMAL', 'PHASED', 'LONG_CONTEXT', 'BATCH', 'PARALLEL']);
const REVIEW = Object.freeze(['AUTOMATIC', 'EVERY_PHASE', 'EVERY_3', 'ONLY_PROBLEMS']);
const LABEL = Object.freeze({ NORMAL: 'Normal', PHASED: 'Phased', LONG_CONTEXT: 'Long Context Phasing', BATCH: 'Batch', PARALLEL: 'Parallel agents' });

function norm(k) {
  const v = String(k || '').toUpperCase().replace(/[\s-]+/g, '_');
  if (v === 'LONG' || v === 'LCP' || v === 'LONG_CONTEXT_PHASING') return 'LONG_CONTEXT';
  if (v === 'AGENTS' || v === 'FANOUT' || v === 'FAN_OUT') return 'PARALLEL';
  return KINDS.includes(v) ? v : null;
}

/** EACH PROFILE WEARS ITS DESIGNATED METHOD (measured on Luna Codex + stock IQ2):
 *  NORMAL = plain interleaved loop; ECO = Batch (read only what is needed → plan the
 *  write set → write all → supervisor smoke-all) on cache-keeper knobs (92% late
 *  compaction so the batch pass doesn't reset the prefix cache early, halved outputs);
 *  FAST = Parallel (read → report → fan out one writer per file → smoke-all → final fix).
 *  An EXPLICIT /strategy choice always wins over this derivation. */
function strategyForProfile(profile) {
  const p = String(profile || '').toUpperCase();
  if (p === 'ECO') return 'BATCH';
  if (p === 'FAST') return 'PARALLEL';
  return 'NORMAL';
}

/** Apply the profile-derived rhythm unless the person chose a strategy explicitly. */
function ensureDerived(session, profile) {
  const s = get(session);
  if (s.explicit) return s.kind;
  const k = strategyForProfile(profile);
  if (s.kind !== k) { s.kind = k; s.since = Date.now(); s.phasesRun = 0; s.pausedForReview = null; }
  return s.kind;
}

function get(session) { return wb.of(session).strategy; }

/** Remaining phases of the plan the Agent is carrying, and the completed ones. */
function planShape(session) {
  const p = session && session.plan;
  const ST = require('./plan').STATUS;
  const steps = p && Array.isArray(p.steps) ? p.steps.filter((s) => s.status !== ST.DROPPED) : [];
  return { total: steps.length, done: steps.filter((s) => s.status === ST.DONE).length, remaining: steps.filter((s) => s.status !== ST.DONE && s.status !== ST.FAILED) };
}

/** THE USAGE ESTIMATE, or an honest "high" when LAIN cannot compute one. */
function estimate(app, session) {
  const w = wb.of(session);
  const withUsage = w.phases.filter((p) => p.usage && (p.usage.input + p.usage.output) > 0);
  const remaining = Math.max(1, planShape(session).remaining.length);
  let win = null;
  try { win = require('./resetwindows').currentForRoute(app); } catch { win = null; }
  if (withUsage.length >= 2 && win && win.usedPercent != null && win.observed && win.observed.tokens > 0 && win.usedPercent > 0) {
    const perToken = win.usedPercent / win.observed.tokens;             // % of the window per LAIN-observed token, in this window
    const tokens = withUsage.map((p) => p.usage.input + p.usage.output);
    const lo = Math.min(...tokens) * remaining * perToken;
    const hi = Math.max(...tokens) * remaining * perToken;
    const r = (x) => Math.max(1, Math.round(x));
    return { known: true, low: r(lo), high: r(Math.max(hi, lo)), window: win.label, basis: `${withUsage.length} observed phase(s) × ${remaining} remaining, against ${win.label} (${Math.round(win.usedPercent)}% used)`,
      text: `Estimated additional usage: ~${r(lo)}–${r(Math.max(hi, lo))}% of the current ${win.label} window` };
  }
  return { known: false, text: 'High usage expected.', basis: withUsage.length < 2 ? 'not enough phases observed yet to estimate' : 'the provider has not reported a usage window LAIN can compare with' };
}

/** ASK FOR A STRATEGY. Long Context Phasing needs the warning answered first (confirm()); the others apply at once. */
function request(app, kind, { review = null } = {}) {
  const session = app.session;
  const k = norm(kind);
  if (!k) return { ok: false, why: `strategy is one of ${KINDS.map((x) => LABEL[x]).join(', ')}` };
  if (review && !REVIEW.includes(String(review).toUpperCase())) return { ok: false, why: `review is one of ${REVIEW.join(', ')}` };
  if (k === 'LONG_CONTEXT' && get(session).kind !== 'LONG_CONTEXT') {
    const est = estimate(app, session);
    const o = wb.offer(session, 'LONG_CONTEXT_WARNING', { review: review ? String(review).toUpperCase() : 'AUTOMATIC', estimate: est,
      text: 'Long Context Phasing may consume a substantial portion of your provider allowance.', choices: ['continue', 'eco', 'cancel'] });
    return { ok: true, needsConfirm: true, offer: o };
  }
  set(session, k, review);
  return { ok: true, strategy: get(session) };
}

/** Answer the warning: continue | eco (switch to Eco and continue) | cancel. */
function confirm(app, offerId, choice) {
  const session = app.session;
  const o = wb.of(session).offers.find((x) => x.id === offerId && x.kind === 'LONG_CONTEXT_WARNING' && x.state === 'OPEN');
  if (!o) return { ok: false, why: 'that question is no longer open' };
  const c = String(choice || '').toLowerCase();
  if (c === 'cancel') { wb.settleOffer(session, o.id, 'ANSWERED', 'cancel'); return { ok: true, strategy: get(session), cancelled: true }; }
  if (c === 'eco') queueProfile(app, 'ECO');
  set(session, 'LONG_CONTEXT', o.review);
  get(session).acknowledged = { at: Date.now(), estimate: o.estimate, choice: c };
  wb.settleOffer(session, o.id, 'ANSWERED', c);
  return { ok: true, strategy: get(session), profile: require('./profile').of(session, app.cfg), pendingProfile: wb.of(session).pendingProfile };
}

function set(session, kind, review = null) {
  const s = get(session);
  const k = norm(kind) || 'NORMAL';
  if (s.kind !== k) { s.kind = k; s.since = Date.now(); s.phasesRun = 0; s.pausedForReview = null; }
  if (review) s.review = String(review).toUpperCase();
  s.explicit = true;   // a chosen strategy sticks until the person chooses again (or a smoke flip re-chooses NORMAL)
  return s;
}

/** Is the Agent running right now in this session? */
function running(app) { return Boolean(app && app.abort && !app.abort.signal.aborted); }

/** AN EXECUTION-PROFILE CHANGE while the Agent works waits for the next safe boundary (a checkpoint) — it never changes a turn already in flight. */
function queueProfile(app, p) {
  const prof = require('./profile');
  const v = prof.normalize(p);
  if (!v) return { ok: false, why: 'profile is Normal, Fast or Eco' };
  if (running(app)) { wb.of(app.session).pendingProfile = v; return { ok: true, queued: true, pending: v }; }
  prof.set(app.session, v);
  wb.of(app.session).pendingProfile = null;
  return { ok: true, queued: false, profile: v };
}
function applyPendingProfile(app) {
  const w = wb.of(app.session);
  if (!w.pendingProfile) return null;
  const v = require('./profile').set(app.session, w.pendingProfile);
  w.pendingProfile = null;
  return v;
}

/** AFTER A CODING TURN (a checkpoint): does the TASK carry on by itself, or stop for a person? */
function afterPhase(session, problems = [], ctx = {}) {
  const s = get(session);
  const shape = planShape(session);
  const T = require('./turnoutcome');
  const record = ctx.record || { stopReason: 'end', from: 'phase-continue', toolCalls: 1 };
  const cls = ctx.cls || T.classify(record, { session });
  const d = require('./autocontinue').decide(session, record, cls, { problems, strategy: s.kind, planDoneBefore: ctx.planDoneBefore == null ? null : ctx.planDoneBefore });
  if (!d.continue) {
    return { continue: false, why: d.why, complete: Boolean(d.complete), needsUser: Boolean(d.needsUser), outcome: cls.outcome, ...(problems.length ? { problems } : {}) };
  }
  if (s.kind === 'LONG_CONTEXT' && d.cause === 'phase-continue') {
    s.phasesRun += 1;
    if (s.review === 'EVERY_PHASE') return { continue: false, why: 'review policy: every phase', outcome: cls.outcome };
    if (s.review === 'EVERY_3' && s.phasesRun % 3 === 0) return { continue: false, why: 'review policy: every 3 phases', outcome: cls.outcome };
  }
  return { continue: true, next: shape.remaining[0] || null, prompt: d.prompt, cause: d.cause, delayMs: d.delayMs || 0, outcome: cls.outcome,
    compact: s.kind === 'LONG_CONTEXT' && d.cause === 'phase-continue', why: d.why };
}

/** THE NEXT PHASE'S INSTRUCTION — composed from observed state, short, and only ever for a plan the person approved. */
function nextPhasePrompt(session) {
  const shape = planShape(session);
  const next = shape.remaining[0];
  if (!next) return null;
  const w = wb.of(session);
  const last = w.phases[w.phases.length - 1];
  // ADVISORY, NOT CHOREOGRAPHY (2026-10-01): the plan is memory and orientation. The model owns tactics; evidence may
  // reorder, merge, replace or drop steps (plan_write) — LAIN owns continuity, truth and completion honesty.
  const bits = [`Continue the task. Next in your plan: phase ${next.n} — ${next.text} (orientation: change the plan if the evidence says so).`];
  if (last && last.landed && last.landed.length) bits.push(`Landed so far: ${last.landed.slice(0, 6).join('; ')}.`);
  const later = shape.remaining.slice(1, 4).map((s) => `${s.n}. ${s.text}`);
  if (later.length) bits.push(`After this: ${later.join(' · ')}.`);
  bits.push('Mark steps done when they are (plan_step_done), with the evidence that shows it. A finding that changes the goal itself goes to the person (report_finding); a better route to the same goal is yours to take.');
  return bits.join(' ');
}

module.exports = { KINDS, REVIEW, LABEL, norm, get, set, request, confirm, estimate, afterPhase, nextPhasePrompt, queueProfile, applyPendingProfile, planShape, running, strategyForProfile, ensureDerived };
