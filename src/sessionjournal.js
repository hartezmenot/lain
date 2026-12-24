'use strict';

/** WHAT A SESSION IS DOING, AS EVENTS — one stream, written by the process that holds the session (2026-10-02). */

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 2 * 1024 * 1024;
const TEXT_FLUSH_MS = 400;
const SUMMARY_MAX = 200;

const seqs = new Map();      // session → last seq written by this process
const pending = new Map();   // session → [line, …] awaiting one append
const textBuf = new Map();   // session → { turn, text, at, timer } (visible text is coalesced in the file only)

// A HIDDEN SUBFOLDER, beside the session files and never mistaken for one.
function dir() { return path.join(require('./config').sessionsDir(), '.journal'); }
function fileOf(id) { return path.join(dir(), `${id}.jsonl`); }

function nextSeq(id) {
  let n = seqs.get(id);
  if (n == null) {
    n = 0;
    try {
      const st = fs.statSync(fileOf(id));
      if (st.size) {
        const fd = fs.openSync(fileOf(id), 'r');
        const len = Math.min(st.size, 4096);
        const b = Buffer.alloc(len);
        fs.readSync(fd, b, 0, len, st.size - len);
        fs.closeSync(fd);
        const lines = b.toString('utf8').trim().split('\n');
        try { n = Number(JSON.parse(lines[lines.length - 1]).seq) || 0; } catch { n = 0; }
      }
    } catch { n = 0; }
  }
  n += 1;
  seqs.set(id, n);
  return n;
}

function flushFile(id) {
  const lines = pending.get(id);
  if (!lines || !lines.length) return;
  pending.delete(id);
  const f = fileOf(id);
  try {
    fs.mkdirSync(dir(), { recursive: true });
    try { if (fs.statSync(f).size > MAX_BYTES) fs.renameSync(f, `${f}.1`); } catch { /* new file */ }
    fs.appendFileSync(f, lines.join(''));
  } catch { /* a journal that could not be written is not a turn failure */ }
}

function write(id, ev) {
  let lines = pending.get(id);
  if (!lines) { lines = []; pending.set(id, lines); setImmediate(() => flushFile(id)); }
  lines.push(`${JSON.stringify(ev)}\n`);
}

const said = new Map();      // session → the message being written, whole: a picture's name can be cut by a flush
const ENDS_TEXT = new Set(['tool.start', 'tool.end', 'turn.begin', 'turn.end', 'queued', 'verified', 'notice']);   // what phone.js puts after a message

/** The pictures a finished message names, copied now: { type: 'shown' } in the journal, right after its text. */
function showNamed(id, cwd, turn) {
  const text = said.get(id); said.delete(id);
  if (!text) return;
  try {
    const p = require('./phonepictures'); const pics = p.keep(id, p.named(text, [cwd || process.cwd()]).map((x) => x.file));
    if (pics.length) write(id, { seq: nextSeq(id), at: Date.now(), turn, type: 'shown', pics });
  } catch { /* a copy that could not be made is not a turn failure */ }
}

function flushText(id) {
  const t = textBuf.get(id);
  if (!t) return;
  textBuf.delete(id);
  if (t.timer) clearTimeout(t.timer);
  if (t.text) write(id, { seq: nextSeq(id), at: t.at, turn: t.turn, type: 'text', text: t.text });
}

function oneLine(s) {
  const line = String(s == null ? '' : s).split('\n').map((x) => x.trim()).find((x) => x && !/^\[via shell:/.test(x)) || '';
  let out = line.slice(0, SUMMARY_MAX);
  try { out = require('./redact').text(out); } catch { /* best effort */ }
  return out;
}

/** RECORD ONE EVENT for this session: to the window now, to the journal on the next tick. */
function note(app, ev) {
  const s = app && app.session;
  if (!s || !s.id || !ev || !ev.type) return null;
  const id = s.id;
  const out = { at: Date.now(), turn: app._turnId || null, ...ev };
  // TO THE WINDOW FIRST, unbuffered: a delta is only useful while it is fresh.
  try { require('./harnessapp/ipc').emit({ type: 'turn.event', session: id, ev: out }); } catch { /* no window */ }
  if (ev.type === 'text') {
    let t = textBuf.get(id);
    if (!t) { t = { turn: out.turn, text: '', at: out.at, timer: null }; textBuf.set(id, t); }
    t.text += String(ev.text || '');
    said.set(id, (said.get(id) || '') + String(ev.text || ''));
    if (!t.timer) { t.timer = setTimeout(() => flushText(id), TEXT_FLUSH_MS); if (t.timer.unref) t.timer.unref(); }
    return out;
  }
  if (ev.type === 'thinking' || ev.type === 'thought') return out;   // to the window only, never persisted (display, not a record)
  flushText(id);
  if (ENDS_TEXT.has(ev.type)) showNamed(id, s.cwd, out.turn);
  if (ev.made) { try { const shown = require('./phonepictures').keep(id, ev.made); if (shown.length) out.shown = shown; } catch { /* the paths remain */ } }
  out.seq = nextSeq(id);
  write(id, out);
  if (ev.type === 'turn.end') flushFile(id);
  return out;
}

/** Map a turn-loop event (turnevents.js) to a journal event, or null. */
function fromTurnEvent(ev, ctx = {}, cwd = process.cwd()) {
  switch (ev && ev.type) {
    case 'text': return ev.chunk ? { type: 'text', text: ev.chunk } : null;
    case 'reasoning': return { type: 'thinking', text: ev.hidden ? '' : String(ev.chunk || '').slice(0, 2000) };   // shown while it streams, then folded
    case 'thought': return ev.thought ? { type: 'thought', ms: ev.thought.ms, tokens: ev.thought.tokens, chars: ev.thought.chars, interrupted: Boolean(ev.thought.interrupted), hidden: Boolean(ev.thought.hidden), text: String(ev.thought.text || '').slice(-2000) } : null;
    case 'tool_start': {
      let target = '';
      try { target = require('./turn').describeTarget(ev.name, ev.input) || ''; } catch { target = ''; }
      let word = '';
      try { word = require('./ui/status').liveState({ phase: { phase: 'RUNNING_TOOL', tool: ev.name, target, label: (ev.input && typeof ev.input.description === 'string' && ev.input.description.trim()) || null } }).word; } catch { word = ''; }
      return { type: 'tool.start', id: ev.id || null, name: ev.name, target: target || targetOf(ev.input), word };   // the CLI's live-row words
    }
    case 'tool_result': return { type: 'tool.end', id: ev.id || null, name: ev.name, ok: !ev.isError, ms: ctx.startedAt && ev.id && ctx.startedAt[ev.id] ? Date.now() - ctx.startedAt[ev.id] : null, summary: oneLine(ev.output), ...made(ev.name, ev.input, ev.output, cwd, ctx.startedAt && ctx.startedAt[ev.id]) };
    case 'usage_live': return null;
    case 'provider_failure': return { type: 'notice', level: 'error', text: oneLine(ev.message || ev.kind || 'the provider failed') };
    default: return null;
  }
}

/** The pictures a finished step made or opened, for the phone page: { made: [path] }, or nothing. */
function made(name, input, output, cwd, startedAt) {
  try { const files = require('./phonepictures').ofTool(name, input, output, { cwd, startedAt }); return files.length ? { made: files } : {}; } catch { return {}; }
}

function targetOf(input) {
  const i = input || {};
  return String(i.path || i.file || i.url || i.query || i.pattern || i.command || i.target || '').split('\n')[0].slice(0, 160);
}

/** Events after `seq` (both the current file and the rotated one), oldest first. */
function read(id, { after = 0, limit = 500 } = {}) {
  const rows = [];
  for (const f of [`${fileOf(id)}.1`, fileOf(id)]) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line) continue;
      try { const e = JSON.parse(line); if ((e.seq || 0) > after) rows.push(e); } catch { /* a torn last line */ }
    }
  }
  rows.sort((a, b) => (a.seq || 0) - (b.seq || 0));
  return rows.slice(-limit);
}

/** The newest state of a session, from its journal: running?, the last phase, the current tool. */
function state(id) {
  const rows = read(id, { limit: Infinity });   // the whole file is parsed either way, and a long turn begins far more than 200 events back
  let running = false; let phase = null; let tool = null; let turn = null; let endedAt = null; let stopReason = null;
  for (const e of rows) {
    if (e.type === 'turn.begin') { running = true; turn = e.turn; phase = null; tool = null; endedAt = null; stopReason = null; }
    else if (e.type === 'phase') phase = e.phase;
    else if (e.type === 'tool.start') tool = { name: e.name, target: e.target, at: e.at };
    else if (e.type === 'tool.end') tool = null;
    else if (e.type === 'turn.end') { running = false; endedAt = e.at; stopReason = e.stopReason || null; tool = null; }
  }
  return { running, phase, tool, turn, endedAt, stopReason, seq: rows.length ? rows[rows.length - 1].seq : 0 };
}

/** Write everything still buffered (process exit, tests). */
function flushAll() { for (const id of [...textBuf.keys()]) flushText(id); for (const id of [...pending.keys()]) flushFile(id); }

/** A deleted session takes its journal with it. */
function forget(id) { for (const f of [fileOf(id), `${fileOf(id)}.1`]) { try { fs.unlinkSync(f); } catch { /* none */ } } try { require('./phonepictures').forget(id); } catch { /* none */ } }

function _reset() { seqs.clear(); said.clear(); pending.clear(); for (const t of textBuf.values()) if (t.timer) clearTimeout(t.timer); textBuf.clear(); }

module.exports = { note, fromTurnEvent, made, read, state, flushAll, fileOf, forget, _reset };
