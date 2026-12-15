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

/** How long a step was in hand, from the stamps the runtime already keeps. */
function elapsed(step, now = Date.now()) {
  const start = Date.parse(step && step.startedAt ? step.startedAt : '');
  if (!Number.isFinite(start)) return '';
  // THE END STAMP BELONGS TO THE STATUS. A reopened step may still carry the
  // failedAt it had before; an active step must keep counting, never freeze.
  const endRaw = step.status === 'done' ? step.completedAt : step.status === 'failed' ? step.failedAt : null;
  const end = endRaw ? Date.parse(endRaw) : Number(now) || Date.now();
  if (!Number.isFinite(end) || end < start) return '';
  const ms = end - start;
  if (ms < 1000) return '<1s';
  return require('./thoughtrow').dur(ms);
}

/** The status after the step, in the person's shape: `Done (12s)`, `failed`, `● 34s`, `○`. */
function statusOf(step, now = Date.now(), { live = true } = {}) {
  if (!step) return P.meta(MARK.todo);
  if (step.status === 'done') {
    // AN OLD STEP MAY HAVE NO END STAMP; a growing "Done" would be a lie.
    const d = step.completedAt ? elapsed(step, now) : '';
    return P.ok(`${MARK.done} Done${d ? ` (${d})` : ''}`);
  }
  if (step.status === 'failed') return P.bad(`${MARK.failed} failed`);
  if (step.status === 'active') {
    // A TRANSCRIPT IS NOT A CLOCK: the settled feed shows the state without a
    // timer that would freeze between rebuilds. The live checklist shows both.
    const d = live ? elapsed(step, now) : '';
    return P.info(`${MARK.active}${d ? ` ${d}` : ''}`);
  }
  return P.meta(MARK.todo);
}

/** One step, as a line: `* implementing the settings  ✓ Done (12s)`. */
function stepLine(step, { width = 80, now = Date.now(), live = true } = {}) {
  if (!step) return '';
  const mark = P.meta('*');
  const text = step.status === 'active' ? P.key(step.text) : step.status === 'todo' ? P.meta(step.text) : P.plain(step.text);
  return T.clip(`${mark} ${text}  ${statusOf(step, now, { live })}`, width);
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
function rows({ plan = null, phase = null, recent = [], cwd = '', width = 80, now = Date.now(), max = MAX_STEPS } = {}) {
  const steps = (plan && Array.isArray(plan.steps) ? plan.steps : []).filter((s) => s && s.status !== 'dropped');
  if (!steps.length) return [];
  const { shown, earlier, later } = windowOf(steps, max);
  const out = [];
  // ONE ROW MEANS THE STEP IN HAND, with no room for the fold markers.
  if (earlier && max > 1) out.push(P.meta(`  … ${earlier} earlier step(s)`));
  for (const step of shown) {
    out.push(stepLine(step, { width, now }));
    if (step.status === 'active') out.push(...detailRows({ phase, recent, cwd, width }));
  }
  if (later && max > 1) out.push(P.meta(`  … ${later} more step(s)`));
  return out;
}

module.exports = { rows, stepLine, statusOf, elapsed, detailRows, callText, relOf, windowOf, MAX_STEPS, MAX_FILES };
