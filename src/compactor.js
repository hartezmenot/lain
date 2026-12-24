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

function stripNoise(text) {
  return String(text || '')
    .replace(/<lain-context>[\s\S]*?<\/lain-context>/g, '')
    .replace(/<summary of the earlier conversation>[\s\S]*?<\/summary>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function clip(text, max = 180) {
  const s = String(text || '').trim();
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/** A call's arguments as an object: turn.js stores them as a JSON string. */
function argsOf(tc) {
  let a = tc && tc.arguments;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = null; } }
  return a && typeof a === 'object' ? a : {};
}

/** The sections of the summary one message carries, if it carries one. */
function extractPriorSections(message) {
  const out = { goal: [], decisions: [], files: [], open: [], next: [] };
  const text = message && typeof message.content === 'string' ? message.content : '';
  const m = text.match(/<summary of the earlier conversation>\n([\s\S]*?)\n<\/summary>/);
  if (!m) return out;
  let cur = null;
  for (const raw of m[1].split('\n')) {
    const line = raw.trim();
    if (/^##\s+Goal/i.test(line)) { cur = 'goal'; continue; }
    if (/^##\s+Decisions/i.test(line)) { cur = 'decisions'; continue; }
    if (/^##\s+Files changed/i.test(line)) { cur = 'files'; continue; }
    if (/^##\s+Open items/i.test(line)) { cur = 'open'; continue; }
    if (/^##\s+Next step/i.test(line)) { cur = 'next'; continue; }
    if (/^##\s+/i.test(line)) { cur = null; continue; }
    if (cur && line && line !== '- none' && line !== 'none') {
      out[cur].push(line.replace(/^[-*]\s*/, ''));
    }
  }
  return out;
}

/** Deterministic checkpoint (zero LLM calls). What the summary is for: the next step must not repeat, undo or misreport anything.
 *  So the person's own words come first (rules, choices, refusals), a value is given as it is NOW, a check that last failed is
 *  open work with its message, and the next step is the one that was named. Narration between tool calls is noise (notes below). */
function buildCheckpoint(session, head) {
  const N = require('./checkpointfacts');
  let priorOpen = []; let priorNext = '';
  const goals = []; const rules = []; const files = new Set(); const oldChecks = [];
  const reports = []; const narration = []; const runs = new Map(); const values = new Map();
  const toolById = new Map();
  let lastSaid = ''; let closed = false;   // closed: the last word on the work was "nothing is left"
  const addRule = (r) => { if (r && !rules.includes(r)) rules.push(r); };

  for (const m of head) {
    if (!m) continue;
    if (m.role === 'user') {
      // An earlier summary may sit anywhere in the head (rewind's "summarize from here" appends one), so each is carried in its own place.
      const prior = extractPriorSections(m);
      for (const g of prior.goal) if (!goals.includes(g)) goals.push(g);
      for (const d of prior.decisions) { addRule(d); N.noteValues(values, d); }
      for (const f of prior.files) { if (f.startsWith('check: ')) oldChecks.push(f.slice(7)); else files.add(f); }
      if (prior.open.length) priorOpen = prior.open;
      if (prior.next.length) priorNext = prior.next[0];
      const said = stripNoise(m.content);
      if (!said || N.generated(said)) continue;
      if (!N.isNudge(said)) {
        closed = false;
        const clean = clip(said, 220);
        if (!goals.includes(clean)) goals.push(clean);
      }
      N.noteValues(values, said);
      for (const r of N.rulesIn(said)) addRule(r);
      addRule(N.refusal(said, lastSaid));
    } else if (m.role === 'assistant') {
      const calls = (m.tool_calls || []).filter(Boolean);
      for (const tc of calls) {
        if (tc.id) toolById.set(String(tc.id), tc);
        const args = argsOf(tc);
        if (['edit_file', 'apply_patch', 'write_file', 'delete_file', 'move_file'].includes(tc.name)) {
          for (const p of [args.path, args.from, args.to]) if (p) files.add(String(p));
        }
      }
      const clean = stripNoise(m.content);
      if (clean) lastSaid = clean;
      if (clean.length > 12) { if (calls.length) narration.push(clean); else {
        // A closing report ends what the reports before it left open.
        if (N.ends(clean)) reports.length = 0;
        if (N.nothingLeft(clean)) { closed = true; priorOpen = []; priorNext = ''; } else if (N.openIn(clean).length) closed = false;
        if (!N.passing(clean)) reports.push(clean); N.noteValues(values, clean);
      } }
    } else if (m.role === 'tool') {
      const tc = toolById.get(String(m.tool_call_id));
      if (tc && /^(?:shell$|run_)/.test(tc.name)) {
        const args = argsOf(tc);
        const cmd = clip(String(args.command || args.which || tc.name).replace(/\s+/g, ' '), 80);
        runs.delete(cmd);   // the latest run of a command is the one that counts, in its latest place
        runs.set(cmd, N.outcome(String(m.content || '')));
      }
    }
  }

  // Include session evidence modified/verified files if available.
  if (session && session.evidence && typeof session.evidence === 'object') {
    for (const f of (session.evidence.modified || [])) files.add(String(f));
  }
  // A file carried from an earlier summary may have a note behind its path; the bare path adds nothing then.
  const noted = [...files].filter((f) => /^\S+: /.test(f)).map((f) => f.slice(0, f.indexOf(': ')));
  for (const f of noted) files.delete(f);

  const now = (text) => N.current(values, text);
  const goalLines = goals.length
    ? [goals[0], ...goals.slice(-3).filter((g) => g !== goals[0])].map((g) => `- ${now(g)}`)
    : ['- Continue current task'];

  const told = reports.length ? reports : narration;
  const lastReports = told.slice(-3).map((t) => clip(now(N.gist(t)), 260)).filter(Boolean);
  const keptRules = rules.length > 14 ? [...rules.slice(0, 5), ...rules.slice(-9)] : rules;   // the first rules are usually the standing ones
  const decisionLines = [
    ...[...values].filter(([, v]) => v.old.length).slice(-8).map(([k, v]) => `- ${k} is ${v.now} (was ${v.old.join(', then ')})`),
    ...keptRules.map((r) => now(clip(r, 220))).filter((r) => !goalLines.includes(`- ${r}`)).map((r) => `- ${r}`),
    ...lastReports.map((d) => `- ${d}`),
  ].filter((l, i, all) => all.indexOf(l) === i);
  if (!decisionLines.length) decisionLines.push('- none');

  const failing = [...runs].filter(([, r]) => r.bad);
  const checks = [...oldChecks.filter((c) => !runs.has(c.replace(/ \([^)]*\)$/, ''))), ...[...runs].map(([cmd, r]) => `${cmd} (${r.status})`)];
  const fileLines = [
    ...Array.from(files).slice(-20).map((f) => `- ${f}`),
    ...checks.slice(-4).map((c) => `- check: ${c}`),
  ];
  if (!fileLines.length) fileLines.push('- none');

  const todos = Array.isArray(session && session.todos) ? session.todos : [];
  const openLines = [];
  let nextStep = null;
  for (const t of todos) {
    if (!t || !t.content) continue;
    const mark = t.status === 'completed' ? 'x' : t.status === 'in_progress' ? '>' : t.status === 'failed' ? '!' : ' ';
    if (t.status !== 'completed') openLines.push(`- [${mark}] ${clip(t.content, 140)}`);
    if (!nextStep && (t.status === 'in_progress' || t.status === 'pending')) nextStep = t.content;
  }
  for (const [cmd, r] of failing.slice(-3)) openLines.push(`- FAILING: ${cmd} (${r.status})${r.why ? `: ${r.why}` : ''}`);
  const said = told.slice(-2).flatMap((t) => N.openIn(t)).slice(-3).map((t) => `- ${clip(now(t), 220)}`);
  for (const l of said) if (!openLines.includes(l)) openLines.push(l);
  if (!todos.length) for (const o of priorOpen.slice(-5)) { const l = `- ${now(o)}`; if (!openLines.includes(l) && !N.settled(values, o) && !/^FAILING: /.test(o)) openLines.push(l); }
  if (!openLines.length) openLines.push('- none');

  if (!nextStep) {
    const named = [...told].reverse().map((t) => N.nextIn(t)).find(Boolean);
    nextStep = named || (closed && !failing.length && 'Nothing was open here. Follow the recent messages below.') || (goals.length > 1 ? now(goals[goals.length - 1]) : (priorNext && now(priorNext)) || 'Continue from the kept recent messages below.');
  }

  const retainedCount = Array.isArray(session && session.retainedResults) ? session.retainedResults.length : 0;
  const memNote = `- Dropped tool outputs are cached in external memory (${retainedCount} prior + newly dropped); use retrieve_result(id) if exact output is needed.`;

  return [
    '## Goal',
    ...goalLines,
    '## Decisions',
    ...decisionLines,
    '## Files changed',
    ...fileLines,
    '## Open items',
    ...openLines,
    '## Next step',
    `- ${clip(nextStep, 240)}`,
    '## External memory',
    memNote,
  ].join('\n');
}

/** Compact now (force) or when due.
 *  Uses deterministic checkpoint + bullet-point notes + noise removal + external memory
 *  cache (zero LLM calls, zero token waste, instant at any turn boundary). */
async function maybe(session, cfg, { force = false } = {}) {
  const provider = require('./provider');
  const pc = provider.resolve(cfg || {});
  if (!session || !Array.isArray(session.messages)) return null;

  const applied = applyPending(session);
  if (applied) return applied;

  const perToken = Number(require('./session').CHARS_PER_TOKEN) || 3.6;
  const critical = (session.contextChars() / perToken) >= usableTokens(pc) * 0.97;
  if (!force && !critical && !due(session, pc, cfg)) return null;

  const cut = cutIndex(session.messages);
  if (cut < 2) return null;
  const head = session.messages.slice(0, cut);
  const tailHead = session.messages[cut];

  const summary = buildCheckpoint(session, head);
  if (!summary) return null;
  return spliceSummary(session, tailHead, summary, 'deterministic-checkpoint');
}

/** `Compacted · 142k → 18k` */
function line(r) {
  const k = (c) => `${Math.max(1, Math.round(tokensOf(c) / 1000))}k`;
  return `Compacted · ${k(r.before)} → ${k(r.after)}`;
}

module.exports = { maybe, due, line, cutIndex, render, buildCheckpoint, syncDropped, PROMPT };
