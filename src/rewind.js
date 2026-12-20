'use strict';

/** REWIND — go back to the chat before one of the prompts you sent. */
// Inspired by Claude Code's /rewind: pick a prompt, then restore or summarize.
// Files on disk are put back only when the person picks that (rewindfiles.js).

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

/** Every saved turn record keeps at least this much of its prompt (older sessions: exactly this much); only a longer one is cut. */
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
  // A PROMPT STORED DIFFERENTLY FROM ITS RECORD (a pasted picture's bytes are cleaned out of the message) sits right after the
  // turn before it: the one person's message between two prompts that were found is this one.
  for (let i = 1; i < out.length; i++) {
    if (out[i].start >= 0 || out[i - 1].start < 0 || out[i].index !== out[i - 1].index + 1) continue;
    const next = out.slice(i + 1).find((p) => p.start >= 0);
    const end = next ? next.start : msgs.length;
    const between = [];
    for (let k = out[i - 1].start + 1; k < end; k++) if (msgs[k] && msgs[k].role === 'user' && !msgs[k]._steer && !msgs[k].elided) between.push(k);
    if (between.length !== 1 || (next && next.index !== out[i].index + 1)) continue;
    out[i].start = between[0];
    out[i].text = splitSummary(msgs[between[0]].content).text;
    out[i].preview = preview(out[i].text);
  }
  return out;
}

/** THE CONTEXT BEFORE A PROMPT WHOSE MESSAGES WERE COMPACTED AWAY, from the saved turns: the latest few as said, the rest summarized. */
const REBUILT_TURNS = 6;
function rebuiltBefore(session, index) {
  const said = session.turns.slice(0, index).map((t) => [
    ...(norm(t.userInput) ? [{ role: 'user', content: String(t.userInput) }] : []),
    ...(norm(t.text) ? [{ role: 'assistant', content: String(t.text) }] : []),
  ]);
  const older = said.slice(0, -REBUILT_TURNS).flat();
  const summary = older.length ? require('./compactor').buildCheckpoint(session, older) : null;
  return [...(summary ? [summaryMessage(summary)] : []), ...said.slice(-REBUILT_TURNS).flat()];
}

/** THE LIST THE PICKER SHOWS — every prompt the person sent, oldest first. */
function promptList(app) {
  const session = app && app.session;
  if (!session) return [];
  const { selfAskedCaption } = require('./ui/phrasing');
  // A turn LAIN started itself (a background result) is not something the person sent.
  return promptsFor(session).filter((p) => { const t = session.turns[p.index] || {}; return !selfAskedCaption(t.from, t.typed); }).map((p) => ({
    index: p.index,
    turnId: p.turnId,
    startedAt: p.startedAt,
    text: p.text,
    preview: p.preview,
    when: p.when,
  }));
}

function rememberUndo(app, label, files = null) {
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
    history: app._turnsAtAdopt,
    files,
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

/** RESTORE CONVERSATION — remove this prompt and every later turn. `code` also undoes the file edits made since. */
function restoreConversation(app, index, { code = false } = {}) {
  const busy = checkIdle(app);
  if (busy) return { ok: false, why: busy };
  const s = app.session;
  const row = promptsFor(s).find((p) => p.index === index);
  if (!row) return { ok: false, why: 'that prompt is no longer in the conversation' };
  // FILES FIRST: when they cannot all be put back, the conversation stays too.
  const files = code ? require('./rewindfiles').revert(app, index) : { ok: true, files: [], snapshot: null };
  if (!files.ok) return files;
  rememberUndo(app, `restore ${code ? 'code and ' : ''}conversation before “${row.preview}”`, files.snapshot);
  const removed = Math.max(0, s.turns.length - index);
  const compacted = row.start < 0;
  if (compacted) {
    const rebuilt = rebuiltBefore(s, index);
    forget(s, s.messages);
    s.messages = rebuilt;
  } else {
    forget(s, s.messages.slice(row.start));
    // The summary in front of this prompt is about the turns BEFORE it, which stay.
    const { summary } = splitSummary(s.messages[row.start].content);
    s.messages = [...s.messages.slice(0, row.start), ...(summary ? [summaryMessage(summary)] : [])];
  }
  s.turns = s.turns.slice(0, index);
  // What commands printed sits under the last turn: left there, the screen still shows the part that was taken back.
  if (app.render && Array.isArray(app.render.transcript)) app.render.transcript = [];
  if (Number(app._turnsAtAdopt) > index) app._turnsAtAdopt = index;
  s.actors = (s.actors || []).filter((a) => !(Number.isFinite(a && a.afterTurns) && a.afterTurns > index));
  clearTaskIfNeeded(s, row.text);
  querySave(app);
  save(app);
  return { ok: true, kind: 'restore', prompt: row.text, index, removedTurns: removed, files: files.files, compacted };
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
  const back = require('./rewindfiles').putBack(app, app._rewindUndo[app._rewindUndo.length - 1].files);
  if (!back.ok) return back;
  const snap = app._rewindUndo.pop();
  app._turnsAtAdopt = snap.history;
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
