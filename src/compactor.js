'use strict';

/** COMPACTION (Simplify S8): when the conversation reaches the profile's share of the model's window (80%, earlier for ECO — profile.compactAt), a cheap… */

const KEEP_EXCHANGES = 2;
const RESULT_CAP = 1500;
const TRANSCRIPT_CAP = 240000;

const PROMPT = [
  'You compress a coding session so it can continue in a fresh context. Write ONLY this structure, in plain markdown:',
  '## Goal', 'What the person wants, in their terms.',
  '## Decisions', 'Choices made and why, constraints the person stated.',
  '## Files changed', 'Each file touched and what changed in it.',
  '## Open items', 'What is unfinished, failing or unverified.',
  '## Next step', 'The single next thing to do.',
  'Be concrete (paths, names, commands, numbers). Never invent anything not in the transcript.',
].join('\n');

/** Characters → an estimate of tokens. */
const tokensOf = (chars) => Math.ceil(chars / 4);

/** Where the kept tail starts: the user message that opens the last KEEP_EXCHANGES exchanges (never a tool result). */
function cutIndex(messages) {
  let seen = 0;
  for (let i = messages.length - 1; i > 0; i--) {
    const m = messages[i];
    if (m && m.role === 'user' && !m.tool_call_id) { seen += 1; if (seen >= KEEP_EXCHANGES) return i; }
  }
  return 0;
}

function render(messages) {
  const out = [];
  for (const m of messages) {
    if (!m) continue;
    if (m.role === 'tool') { out.push(`[tool result] ${String(m.content || '').slice(0, RESULT_CAP)}`); continue; }
    const calls = Array.isArray(m.tool_calls) && m.tool_calls.length ? ` [calls: ${m.tool_calls.map((c) => `${c.name}(${JSON.stringify(c.arguments || {}).slice(0, 200)})`).join(', ')}]` : '';
    out.push(`[${m.role}] ${String(m.content || '')}${calls}`);
  }
  const text = out.join('\n\n');
  return text.length > TRANSCRIPT_CAP ? `…\n${text.slice(-TRANSCRIPT_CAP)}` : text;
}

/** Should this request compact first? The trigger share applies to the USABLE window
 *  (ctx minus output and system reserves, as session.budgetChars measures it) at the
 *  session estimator (CHARS_PER_TOKEN), so summarising fires before elision and inside
 *  the model's real context — for a 32k local model the old chars/4-vs-full-window math
 *  overshot the window entirely (autocompact calibration). */
function due(session, pc, cfg) {
  const ctx = Number(pc && pc.ctx) || 128000;
  const out = Number(pc && pc.maxTokens) || 4096;
  const usable = Math.max(4000, ctx - out - 4000);
  const at = require('./profile').compactAt(cfg && cfg.executionProfile, pc && pc.lainEffort, cfg && cfg.compactAtOverride);   // per-session override wins; LAIN effort Low compacts earlier, Max later
  const perToken = Number(require('./session').CHARS_PER_TOKEN) || 3.6;
  return (session.contextChars() / perToken) >= usable * at;
}

/** The usable window in tokens for a route, as `due` measures it. */
function usableTokens(pc) {
  const ctx = Number(pc && pc.ctx) || 128000;
  const out = Number(pc && pc.maxTokens) || 4096;
  return Math.max(4000, ctx - out - 4000);
}

/** Run the summariser over `head` messages; resolves to the summary text or null. Never throws. */
async function summarise(cfg, head, { signal = null } = {}) {
  const provider = require('./provider');
  const cheap = { ...cfg, model: (cfg && cfg.compactModel) || cfg.model, effort: cfg && cfg.compactModel ? cfg.effort : 'low' };
  const cpc = provider.resolve(cheap);
  if (!cpc.protocol) return null;
  // The summariser's own window bounds the transcript: render()'s fixed 240k-char cap can
  // exceed a local model's context outright, so cap by the compacting route's usable window
  // (keeping the newest chars, as render's own tail-slice does) in addition to that ceiling.
  const perToken = Number(require('./session').CHARS_PER_TOKEN) || 3.6;
  const capChars = Math.max(8000, Math.floor(((Number(cpc.ctx) || 128000) - 6000) * perToken));
  const transcript = render(head);
  const capped = transcript.length > capChars ? transcript.slice(-capChars) : transcript;
  let summary = '';
  try {
    for await (const ev of provider.chat(cpc, [{ role: 'system', content: PROMPT }, { role: 'user', content: capped }], { tools: [], signal, trace: { turn: null, step: null, reason: 'compaction' } })) {
      if (ev && ev.type === 'text') summary += ev.chunk || '';
    }
  } catch { return null; }
  summary = summary.trim();
  return summary || null;
}

/** EVIDENCE SYNC for the dropped head — the summarise path's missing half.
 *  Deterministic elision (session.compact) preserves each stubbed original
 *  (rememberToolResult) and retracts its claim (_forgetElided → evidence.elide +
 *  readcoverage.noteElided), so a later whole-file re-read is NARROWED instead of
 *  repeated whole. Summarising dropped the same bodies with no sync: claims stayed
 *  standing on text no longer in context, and re-reads repeated in full. Do the
 *  same two things here, for exactly the messages being dropped. */
function syncDropped(session, dropped) {
  try {
    const toolFor = new Map();
    for (const m of dropped) {
      for (const tc of (m && m.tool_calls) || []) {
        if (tc && tc.id) toolFor.set(String(tc.id), tc);
      }
    }
    const { rememberToolResult } = require('./session');
    for (const m of dropped) {
      if (!m || m.role !== 'tool') continue;
      const tc = toolFor.get(String(m.tool_call_id));
      if (!tc) continue;
      rememberToolResult(session, {
        id: m.tool_call_id || tc.id, tool: tc.name, arguments: tc.arguments,
        content: String(m.content || ''), origChars: m.origChars || String(m.content || '').length,
      });
      if (typeof session._forgetElided === 'function') session._forgetElided(tc);
    }
  } catch { /* the sync is best-effort; the splice below is the contract */ }
}

/** Replace everything before `tailHead` with [summary + tailHead, ...rest]. */
function spliceSummary(session, tailHead, summary, model) {
  const idx = session.messages.indexOf(tailHead);
  if (idx < 0) return null;
  syncDropped(session, session.messages.slice(0, idx));
  const before = session.contextChars();
  const first = { ...session.messages[idx], content: `<summary of the earlier conversation>\n${summary}\n</summary>\n\n${String(session.messages[idx].content || '')}` };
  session.messages = [first, ...session.messages.slice(idx + 1)];
  const after = session.contextChars();
  (session.compactions = session.compactions || []).push({ at: new Date().toISOString(), before, after, model: model || null });
  try { session.save(); } catch { /* the next save takes it */ }
  return { before, after, model: model || null };
}

/** Splice a finished background summary in. Safe only at a turn boundary (no send in
 *  flight): the snapshot's tail-head object must still be in the live list — appends
 *  during the turn keep it there by reference; a reload/replace drops the pending. */
function applyPending(session) {
  const p = session._pendingCompaction;
  if (!p || !p.ready || !p.summary) return null;
  session._pendingCompaction = null;
  return spliceSummary(session, p.tailHead, p.summary, p.model);
}

/** Compact now (force) or when due.
 *  OFF THE MAIN LANE: when merely due (not forced, not critical), the summariser runs
 *  in the background and its result is applied at the next turn boundary — the user's
 *  turn never waits on a summary, and on a single-request local server the summarise
 *  call never preempts a coding turn. `contextfit` elision covers the window meanwhile.
 *  Forced, or within 3% of the usable window, still compacts synchronously. */
async function maybe(session, cfg, { force = false, signal = null } = {}) {
  const provider = require('./provider');
  const pc = provider.resolve(cfg || {});
  if (!session || !Array.isArray(session.messages)) return null;

  const applied = applyPending(session);
  if (applied) return applied;

  const perToken = Number(require('./session').CHARS_PER_TOKEN) || 3.6;
  const critical = (session.contextChars() / perToken) >= usableTokens(pc) * 0.97;
  if (!force && !critical && !due(session, pc, cfg)) return null;

  // A background summarise is already running: await it only when forced/critical.
  if (session._pendingCompaction && !session._pendingCompaction.ready) {
    if (!force && !critical) return null;
    await session._pendingCompaction.promise.catch(() => null);
    const done = applyPending(session);
    if (done) return done;
    if (!force && !critical) return null;
  }

  const cut = cutIndex(session.messages);
  if (cut < 2) return null;
  const head = session.messages.slice(0, cut);
  const tailHead = session.messages[cut];

  if (!force && !critical) {
    // Background: snapshot the head, summarise off-lane, apply at the next boundary.
    const cheapModel = (cfg && cfg.compactModel) || cfg.model;
    session._pendingCompaction = {
      tailHead, ready: false, summary: null, model: cheapModel || null,
      promise: summarise(cfg, head, {}).then((s) => {
        const p = session._pendingCompaction;
        if (p) { p.summary = s; p.ready = true; }
        return s;
      }).catch(() => null),
    };
    return null;
  }

  const summary = await summarise(cfg, head, { signal });
  if (!summary) return null;
  return spliceSummary(session, tailHead, summary, ((cfg && cfg.compactModel) || cfg.model) || null);
}

/** `Compacted · 142k → 18k` */
function line(r) {
  const k = (c) => `${Math.max(1, Math.round(tokensOf(c) / 1000))}k`;
  return `Compacted · ${k(r.before)} → ${k(r.after)}`;
}

module.exports = { maybe, due, line, cutIndex, render, PROMPT };
