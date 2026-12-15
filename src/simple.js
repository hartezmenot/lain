'use strict';

/** THE TURN PATH (Simplify S1, the only one since S10): the model runs the loop; the lifecycle only describes it. */

/** The input is the person's message: no classification. One task record per session, for the surfaces that show it. */
function identify(app, text) {
  const s = app.session;
  const first = !s.task;
  if (first) {
    const { Task } = require('./task');
    s.task = new Task(text);
  }
  if (!s.lifecycle) {
    const { Lifecycle } = require('./lifecycle');
    s.lifecycle = new Lifecycle(s.task.objective);
  }
  s.lifecycle.state = 'ACTIVE';
  s.lifecycle.reason = '';
  return { kind: first ? 'new' : 'continue', sameTask: !first, mode: null, modeReason: '', reason: 'simple', taskClass: null, aside: false };
}

/**
 * FRESH-TASK PLAN RESET (reported live: a new prompt still showed — and was
 * prompted with — the previous task's checklist until the model started the
 * new plan and rewrote it).
 *
 * One task per session is the S1 shape, but a new instruction is a new task in
 * the person's mind whether or not the session rotates. The old plan is
 * ARCHIVED to planHistory (plancompose's pattern: superseded is not completed),
 * never destroyed, and todos clear with it. Called only for human-originated
 * submits (submit's sameTask unasserted); LAIN's own continuations keep the plan.
 * Rotation when: the plan is finished (every step terminal — a completed
 * checklist is never the next prompt's context), or task.classify (the ONE
 * task-identity classifier, task.js) judges the prompt a NEW task — an explicit
 * cancellation, or a long unrelated instruction superseding the active one.
 * Short steers and restatements keep the plan, by the classifier's own doctrine.
 */
function freshTaskReset(session, text) {
  if (!session) return null;
  const plan = session.plan;
  const steps = plan && Array.isArray(plan.steps) ? plan.steps : [];
  const todos = Array.isArray(session.todos) ? session.todos : [];
  if (!steps.length && !todos.length) return null;
  const terminal = steps.length > 0 && steps.every((s) => ['done', 'failed', 'dropped'].includes(s.status));
  let verdict = null;
  try { verdict = require('./task').classify(text, { activeTask: session.task || null }); } catch { verdict = null; }
  const superseded = Boolean(verdict && verdict.kind === require('./task').KIND.NEW);
  if (!terminal && !superseded) return null;
  if (plan) session.planHistory = (session.planHistory || []).concat(plan).slice(-5);
  session.plan = null;
  session.todos = [];
  return { archived: steps.length || todos.length, reason: terminal ? 'complete' : 'new-task' };
}

/** The turn is over: the lifecycle only describes it, and the fact footer goes on the turn. */
function settle(app, record = null) {
  const life = app.session && app.session.lifecycle;
  if (life) { life.state = 'IDLE'; life.reason = ''; }
  if (record) { try { require('./factfooter').attach(app, record); } catch { /* the footer is only shown */ } }
}

/** THE TOOL SET IS FIXED FOR A SESSION; enabling Computer Control or the Preview mid-session grows it once, at a turn boundary. */
function toolSetNote(session, schemas) {
  if (!session) return null;
  const names = schemas.map((s) => s.name);
  const prev = session._toolNames;
  session._toolNames = names;
  if (!prev) return null;
  const added = names.filter((n) => !prev.includes(n));
  const gone = prev.filter((n) => !names.includes(n));
  if (!added.length && !gone.length) return null;
  const line = `tools changed for this session: ${[...added.map((n) => `+${n}`), ...gone.map((n) => `-${n}`)].slice(0, 8).join(' ')} — the cached prefix restarts once`;
  (session.toolSetLog = session.toolSetLog || []).push({ at: Date.now(), added, gone });
  return line;
}

/** THE SELECTION (S8): `{file, range, text}` from the IDE, attached to the person's message when they have one. */
function withSelection(app, text) {
  const s = app && app.session;
  const c = s && s._ide;
  const sel = c && c.selection;
  if (!s || !s._ideTurn || !sel || !sel.text || (s._ideExclude && s._ideExclude.selection)) return text;
  if (Date.now() - c.at > require('./idecontext').FRESH_MS) return text;
  const range = sel.startLine ? ` lines="${sel.startLine}-${sel.endLine || sel.startLine}"` : '';
  return `${text}\n\n<selection file="${c.file || ''}"${range}>\n${sel.text}\n</selection>`;
}

module.exports = { identify, settle, toolSetNote, withSelection, freshTaskReset };
