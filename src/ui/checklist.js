'use strict';

/** THE CHECKLIST — the plan's steps, live, with the work under the active one. */

const T = require('./text');
const { P } = require('./paint');
const { MARK } = require('./phrasing');

/** How many steps stay on screen; the active one is kept in the window. */
const MAX_STEPS = 6;
/** The most recently edited files shown under the active step. */
const MAX_FILES = 2;

const isShell = (name) => /^(shell|run_(bash|powershell|cmd))$/.test(String(name || ''));

function relOf(file, cwd) {
  const p = String(file || '').replace(/\\/g, '/');
  const root = String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return root && p.startsWith(root + '/') ? p.slice(root.length + 1) : p;
}

/** WHEN LAIN WAS WORKING: every turn's start and end, the open one up to now. Null when nothing is known. */
function spans(session, now = Date.now()) {
  if (!session) return null;
  const out = [];
  for (const t of session.turns || []) {
    const a = Date.parse((t && t.startedAt) || ''); const b = Date.parse((t && t.endedAt) || '');
    if (b > a) out.push([a, b]);
  }
  const open = Date.parse((session.inflight && session.inflight.startedAt) || '');
  if (Number.isFinite(open) && now > open) out.push([open, now]);
  return out.length ? out : null;
}

/**
 * A LIST NOTHING HAS TOUCHED SINCE THE LAST TURN ENDED is left over from it.
 * Measured from that END, not from this turn's start: while a turn is still
 * `starting…` it has no start yet, and a plan the person accepted or wrote
 * between turns is the work in hand, not a leftover.
 */
function carried(plan, clock) {
  if (!plan || !clock) return false;
  const ends = (clock.turns || []).map((t) => Date.parse((t && t.endedAt) || '')).filter(Number.isFinite);
  const from = ends.length ? Math.max(...ends) : Date.parse((clock.inflight && clock.inflight.startedAt) || '');
  if (!Number.isFinite(from)) return false;
  if (Number(plan.acceptedAt) >= from) return false;
  const stamps = [plan.createdAt, ...(plan.decisions || []).map((d) => d && d.at)];
  for (const s of plan.steps || []) stamps.push(s.startedAt, s.completedAt, s.failedAt);
  return !stamps.some((x) => Date.parse(x || '') >= from);
}

/** How long a step was WORKED ON. The hours between turns, or with LAIN closed, are nobody's work. */
function elapsed(step, now = Date.now(), worked = null) {
  const start = Date.parse(step && step.startedAt ? step.startedAt : '');
  if (!Number.isFinite(start)) return '';
  // THE END STAMP BELONGS TO THE STATUS. A reopened step may still carry the
  // failedAt it had before; an active step must keep counting, never freeze.
  const endRaw = step.status === 'done' ? step.completedAt : step.status === 'failed' ? step.failedAt : null;
  const end = endRaw ? Date.parse(endRaw) : Number(now) || Date.now();
  if (!Number.isFinite(end) || end < start) return '';
  const ms = worked ? worked.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, end) - Math.max(a, start)), 0) : end - start;
  if (ms < 1000) return '<1s';
  return require('./thoughtrow').dur(ms);
}

/** The status after the step, in the person's shape: `Done (12s)`, `failed`, `● 34s`, `○`. */
function statusOf(step, now = Date.now(), { live = true, worked = null } = {}) {
  if (!step) return P.meta(MARK.todo);
  if (step.status === 'done') {
    // AN OLD STEP MAY HAVE NO END STAMP; a growing "Done" would be a lie.
    const d = step.completedAt ? elapsed(step, now, worked) : '';
    return P.ok(`${MARK.done} Done${d ? ` (${d})` : ''}`);
  }
  if (step.status === 'failed') return P.bad(`${MARK.failed} failed`);
  if (step.status === 'active') {
    // A TRANSCRIPT IS NOT A CLOCK: the settled feed shows the state without a
    // timer that would freeze between rebuilds. The live checklist shows both.
    const d = live ? elapsed(step, now, worked) : '';
    return P.info(`${MARK.active}${d ? ` ${d}` : ''}`);
  }
  return P.meta(MARK.todo);
}

/** One step, as a line: `* implementing the settings  ✓ Done (12s)`. */
function stepLine(step, { width = 80, now = Date.now(), live = true, worked = null } = {}) {
  if (!step) return '';
  const mark = P.meta('*');
  const text = step.status === 'active' ? P.key(step.text) : step.status === 'todo' ? P.meta(step.text) : P.plain(step.text);
  return T.clip(`${mark} ${text}  ${statusOf(step, now, { live, worked })}`, width);
}

/** What the running call is doing, in the vocabulary the feed uses. */
function callText(name, target) {
  if (isShell(name)) return target ? `shell · ${target}` : 'shell';
  return require('./phrasing').phrase(name, target);
}

/** The work under the active step: the calls, then the files they changed. */
function detailRows({ phase = null, recent = [], cwd = '', width = 80 } = {}) {
  const rows = [];
  const calls = (Array.isArray(recent) ? recent : []).filter((a) => a && a.name);
  const running = phase && phase.phase === 'RUNNING_TOOL' ? phase : null;
  const count = calls.length + (running ? 1 : 0);
  if (count) {
    const last = calls[calls.length - 1];
    const what = running ? callText(running.tool, running.target) : callText(last.name, last.target);
    rows.push(T.clip(`${P.meta('- tool calls')} ${P.meta('·')} ${P.meta(String(count))}${what ? ` ${P.meta('·')} ${P.plain(what)}` : ''}`, width));
  }
  const seen = new Set();
  const files = [];
  const isChange = require('./turnsections').isChange;
  for (let i = calls.length - 1; i >= 0 && files.length < MAX_FILES; i--) {
    const a = calls[i];
    if (!isChange(a)) continue;
    const file = a.path || a.target;
    if (!file) continue;
    const key = String(file);
    if (seen.has(key)) continue;
    seen.add(key);
    files.push(a);
  }
  for (const a of files.reverse()) {
    const file = relOf(a.path || a.target, cwd);
    const added = Number(a.added) || 0;
    const removed = Number(a.removed) || 0;
    const counts = added || removed ? ` ${P.ok(`+${added}`)} ${P.bad(`-${removed}`)}` : '';
    rows.push(T.clip(`${P.meta('-')} ${P.path(file)}${counts}`, width));
  }
  return rows;
}

/** The window of steps to show, keeping the active step in it. */
function windowOf(steps, max = MAX_STEPS) {
  if (steps.length <= max) return { shown: steps, earlier: 0, later: 0 };
  const active = steps.findIndex((s) => s.status === 'active');
  // FAILED STEPS ARE EVIDENCE, NOT THE STEP IN HAND. With no active row the
  // window follows the next open step; only a plan with none anchors the end.
  const next = steps.findIndex((s) => s.status === 'todo');
  const anchor = active >= 0 ? active : next >= 0 ? next : steps.length - 1;
  const start = Math.max(0, Math.min(steps.length - max, anchor - Math.floor(max / 2)));
  return { shown: steps.slice(start, start + max), earlier: start, later: steps.length - (start + max) };
}

/** The whole checklist, as painted rows. Empty when there is no plan. */
function rows({ plan = null, phase = null, recent = [], cwd = '', width = 80, now = Date.now(), max = MAX_STEPS, worked = null, clock = null } = {}) {
  const steps = (plan && Array.isArray(plan.steps) ? plan.steps : []).filter((s) => s && s.status !== 'dropped');
  if (!steps.length) return [];
  // LEFT OVER, SO NOT DRAWN: it flashed up while a new turn was starting, then vanished. `/plan` still shows it.
  if (carried(plan, clock)) return [];
  const { shown, earlier, later } = windowOf(steps, max);
  const out = [];
  // ONE ROW MEANS THE STEP IN HAND, with no room for the fold markers.
  if (earlier && max > 1) out.push(P.meta(`  … ${earlier} earlier step(s)`));
  for (const step of shown) {
    out.push(stepLine(step, { width, now, worked }));
    if (step.status === 'active') out.push(...detailRows({ phase, recent, cwd, width }));
  }
  if (later && max > 1) out.push(P.meta(`  … ${later} more step(s)`));
  return out;
}

module.exports = { rows, spans, carried, stepLine, statusOf, elapsed, detailRows, callText, relOf, windowOf, MAX_STEPS, MAX_FILES };
