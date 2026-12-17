'use strict';

/** REWIND — go back to the chat before one of the prompts you sent. */
// Inspired by Claude Code's /rewind: pick a prompt, then restore or summarize.
// Files on disk are never touched here; only the conversation and its turns are.

const MAX_UNDO = 5;

/** The same message, whitespace aside. */
function norm(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

function samePrompt(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  return x === y || x.startsWith(y) || y.startsWith(x);
}

/** A turn record keeps at least this much of its prompt (turnclose MAX_KEPT_INPUT); only a longer one is cut. */
const KEPT_INPUT = 400;

/** Is `content` the message the turn recorded as `want`? Exact, unless the record was cut short. */
function isPromptOf(content, want) {
  const x = norm(content);
  const y = norm(want);
  return x === y || (String(want).length >= KEPT_INPUT && x.startsWith(y));
}

/** Compaction puts its summary in front of the first kept prompt: take the two apart. */
function splitSummary(content) {
  const raw = String(content == null ? '' : content);
  const m = raw.match(/^<summary of the earlier conversation>\n([\s\S]*?)\n<\/summary>\n\n/);
  return m ? { summary: m[1], text: raw.slice(m[0].length) } : { summary: null, text: raw };
}

function preview(text) {
  return require('./ui/anchors').preview(text, 56);
}

function when(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const sec = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

/** WHAT EACH TURN SAID, AND WHERE THAT PROMPT STARTS IN `session.messages`. */
function promptsFor(session) {
  const turns = (session && Array.isArray(session.turns) && session.turns) || [];
  const msgs = (session && Array.isArray(session.messages) && session.messages) || [];
  const out = [];
  // NEWEST FIRST: compaction removes the oldest messages, never the newest, so only the
  // tail of both lists is sure to line up. A prompt with no message of its own was
  // compacted — it is reported as such (start -1), never guessed from its position.
  let cursor = msgs.length - 1;
  for (let ti = turns.length - 1; ti >= 0; ti--) {
    const t = turns[ti] || {};
    const want = String(t.userInput || '');
    if (!norm(want)) continue;
    let at = -1;
    for (let i = cursor; i >= 0; i--) {
      const m = msgs[i];
      if (!m || m.role !== 'user' || m._steer || m.elided) continue;
      if (isPromptOf(splitSummary(m.content).text, want)) { at = i; break; }
    }
    if (at >= 0) cursor = at - 1;
    const text = at >= 0 ? splitSummary(msgs[at].content).text : want;
    out.unshift({
      index: ti,
      turnId: t.turnId || null,
      startedAt: t.startedAt || null,
      text,
      preview: preview(text),
      when: when(t.startedAt),
      start: at,
    });
  }
  return out;
}

/** THE LIST THE PICKER SHOWS — every prompt the person sent, oldest first. */
function promptList(app) {
  const session = app && app.session;
  if (!session) return [];
  return promptsFor(session).map((p) => ({
    index: p.index,
    turnId: p.turnId,
    startedAt: p.startedAt,
    text: p.text,
    preview: p.preview,
    when: p.when,
  }));
}

function rememberUndo(app, label) {
  const s = app.session;
  if (!app._rewindUndo) app._rewindUndo = [];
  app._rewindUndo.push({
    sessionId: s.id,
    label,
    at: Date.now(),
    // COPIES: a later turn pushes onto the live arrays, and must not reach into the snapshot.
    messages: s.messages.slice(),
    turns: s.turns.slice(),
    actors: (s.actors || []).slice(),
    plan: s.plan,
    planHistory: s.planHistory,
    task: s.task,
    lifecycle: s.lifecycle,
    transcript: app.render && Array.isArray(app.render.transcript) ? app.render.transcript.slice() : null,
    input: app.input ? String(app.input.line || '') : '',
  });
  if (app._rewindUndo.length > MAX_UNDO) app._rewindUndo.splice(0, app._rewindUndo.length - MAX_UNDO);
}

function canUndo(app) {
  const stack = app && app._rewindUndo;
  if (!Array.isArray(stack) || !stack.length) return false;
  const top = stack[stack.length - 1];
  return Boolean(top && app.session && top.sessionId === app.session.id);
}

function undoLabel(app) {
  if (!canUndo(app)) return null;
  return app._rewindUndo[app._rewindUndo.length - 1].label || 'rewind';
}

function clearTaskIfNeeded(session, prompt) {
  const obj = session.task && String(session.task.objective || '');
  const empty = !session.turns || session.turns.length === 0;
  if (empty || (obj && samePrompt(obj, prompt))) {
    session.task = null;
    session.lifecycle = null;
    session.plan = null;
  }
}

function checkIdle(app) {
  if (app.abort) return 'a turn is running — stop it, or wait for it to end';
  return null;
}

function rowFor(app, index) {
  const list = promptsFor(app.session);
  const row = list.find((p) => p.index === index);
  if (!row) return { ok: false, why: 'that prompt is no longer in the conversation' };
  if (row.start == null || row.start < 0) {
    return { ok: false, why: 'that prompt was compacted, so its place in the context is a summary' };
  }
  return { ok: true, row };
}

function summaryMessage(summary) {
  return {
    role: 'user',
    content: `<summary of the earlier conversation>\n${summary}\n</summary>`,
    elided: 'folded',
    // A later fold (msgfold.foldSummary) keeps only `said` of a folded message.
    said: [norm(summary).slice(0, 1200)],
  };
}

/** The dropped tool results stay retrievable, and their reads stop counting as "in context". */
function forget(session, dropped) {
  require('./compactor').syncDropped(session, dropped);
}

function save(app) {
  try { app.session.save(); } catch { /* in memory */ }
}

function querySave(app) {
  try { if (app.session && app.session.contextAuthority) app.session.contextAuthority.touch({ reason: 'rewind' }); } catch { /* best effort */ }
}

/** RESTORE CONVERSATION — remove this prompt and every later turn; code stays as it is. */
function restoreConversation(app, index) {
  const busy = checkIdle(app);
  if (busy) return { ok: false, why: busy };
  const found = rowFor(app, index);
  if (!found.ok) return found;
  const { row } = found;
  const s = app.session;
  rememberUndo(app, `restore conversation before “${row.preview}”`);
  const removed = Math.max(0, s.turns.length - index);
  forget(s, s.messages.slice(row.start));
  // The summary in front of this prompt is about the turns BEFORE it, which stay.
  const { summary } = splitSummary(s.messages[row.start].content);
  s.messages = [...s.messages.slice(0, row.start), ...(summary ? [summaryMessage(summary)] : [])];
  s.turns = s.turns.slice(0, index);
  s.actors = (s.actors || []).filter((a) => !(Number.isFinite(a && a.afterTurns) && a.afterTurns > index));
  clearTaskIfNeeded(s, row.text);
  querySave(app);
  save(app);
  return { ok: true, kind: 'restore', prompt: row.text, index, removedTurns: removed };
}

/** SUMMARIZE FROM HERE — compress this prompt and every later message into one summary. */
function summarizeFrom(app, index) {
  const busy = checkIdle(app);
  if (busy) return { ok: false, why: busy };
  const found = rowFor(app, index);
  if (!found.ok) return found;
  const { row } = found;
  const s = app.session;
  const head = s.messages.slice(row.start);
  if (!head.length) return { ok: false, why: 'nothing from this prompt to summarize' };
  const before = s.contextChars();
  const summary = require('./compactor').buildCheckpoint(s, head);
  if (!summary) return { ok: false, why: 'could not build a summary' };
  rememberUndo(app, `summarize from “${row.preview}”`);
  const after = s.turns.length - index;
  forget(s, head);
  s.messages = [...s.messages.slice(0, row.start), summaryMessage(summary)];
  s.turns = s.turns.slice(0, index);
  s.actors = (s.actors || []).filter((a) => !(Number.isFinite(a && a.afterTurns) && a.afterTurns > index));
  clearTaskIfNeeded(s, row.text);
  querySave(app);
  save(app);
  return { ok: true, kind: 'summarize-from', prompt: row.text, index, removedTurns: after, before, after: s.contextChars() };
}

/** SUMMARIZE UP TO HERE — compress everything before this prompt; keep it and later messages intact. */
function summarizeUpTo(app, index) {
  const busy = checkIdle(app);
  if (busy) return { ok: false, why: busy };
  const found = rowFor(app, index);
  if (!found.ok) return found;
  const { row } = found;
  const s = app.session;
  const head = s.messages.slice(0, row.start);
  if (!head.length) return { ok: false, why: 'nothing before this prompt to summarize' };
  const before = s.contextChars();
  const summary = require('./compactor').buildCheckpoint(s, head);
  if (!summary) return { ok: false, why: 'could not build a summary' };
  rememberUndo(app, `summarize up to “${row.preview}”`);
  forget(s, head);
  const headMsg = s.messages[row.start];
  const merged = { ...headMsg, content: `<summary of the earlier conversation>\n${summary}\n</summary>\n\n${String(headMsg.content || '')}` };
  s.messages = [merged, ...s.messages.slice(row.start + 1)];
  querySave(app);
  save(app);
  return { ok: true, kind: 'summarize-up', index, before, after: s.contextChars() };
}

/** UNDO LAST REWIND — put the conversation, its turns and the input back. */
function undo(app) {
  if (!canUndo(app)) return { ok: false, why: 'nothing to undo' };
  const snap = app._rewindUndo.pop();
  const s = app.session;
  s.messages = snap.messages;
  s.turns = snap.turns;
  s.actors = snap.actors;
  s.plan = snap.plan;
  s.planHistory = snap.planHistory;
  s.task = snap.task;
  s.lifecycle = snap.lifecycle;
  if (snap.transcript && app.render) app.render.transcript = snap.transcript;
  save(app);
  return { ok: true, label: snap.label || 'rewind', input: snap.input == null ? '' : snap.input };
}

module.exports = {
  promptList, restoreConversation, summarizeFrom, summarizeUpTo, undo, undoLabel, canUndo,
  promptsFor, samePrompt, MAX_UNDO,
};
