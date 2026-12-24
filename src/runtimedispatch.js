'use strict';

/** A CODING TURN HANDED TO A RUNTIME THAT DOES AGENT WORK ITSELF. */

const { newRecord } = require('./turnrecord');
const turnclose = require('./turnclose');

const AGENT_RUNTIMES = Object.freeze({ 'claude-code': () => require('./drivers/claudecode'), opencode: () => require('./drivers/opencoderun') });   // Codex and Antigravity are models in LAIN's own turn (runtimeprovider.js)

/** The Coding selection, when it is a runtime model that does agent work. */
function target(app) {
  const sel = require('./modelinventory').codingSelection(app);
  if (!sel.modelId) return null;
  const row = require('./runtimeconnections').rowFor(app, sel.modelId, sel.connectionId || null);
  if (!row || !AGENT_RUNTIMES[row.runtime]) return null;
  if (!(row.roles || []).includes('AGENT')) return null;
  // THE LANE'S FAMILY AND EFFORT (Phase 8.3) — the effort is already one the model declares (sessionintel).
  let lane = null;
  try { lane = require('./sessionintel').lane(app, app.session, 'coding'); } catch { lane = null; }
  return { modelId: sel.modelId, runtime: row.runtime, label: row.label || sel.modelId, connectionId: row.connectionId, instanceId: (/^runtime:[\w-]+:(.+)$/.exec(String(row.connectionId || '')) || [])[1] || null, effort: (lane && lane.effort) || (lane && lane.effortSource === 'provider' ? lane.effective : null) || (lane && lane.effortSource === 'lain' && lane.display && (lane.display.execution === 'FAST' || lane.display.execution === 'ECO') ? 'low' : null) || null, family: (lane && lane.family) || null, lainEffort: lane && lane.effortSource === 'lain' ? (lane.effective || lane.effort || null) : null };
}

/** Should this turn go to a runtime agent? Pure; no side effects. */
function routes(app, verdict) {
  if (!app || !app.session) return { yes: false, why: 'no session' };
  if (app.session.thread === 'chat') return { yes: false, why: 'the Chat view is the BOT\'s' };
  const t = target(app);
  if (!t) return { yes: false, why: 'the Coding Agent is not a runtime agent' };
  return { yes: true, why: '', target: t, verdict: verdict || null };
}

const HISTORY_CHARS = 60000;
const SUMMARY = /^<summary of the earlier conversation>\n([\s\S]*?)\n<\/summary>\s*/;

/** Keep the start and the end of a long message; say what was cut. */
function clipMiddle(s, max) {
  if (s.length <= max) return s;
  const tail = Math.floor(max / 3);
  return `${s.slice(0, max - tail)}\n[… ${s.length - max} characters cut …]\n${s.slice(-tail)}`;
}

/** LAIN'S CONVERSATION, for a runtime that keeps none of it: the compaction summary, then whole messages, newest first to
 *  get room. Past the budget the person's own messages still go, shortened — what they asked for outlives LAIN's replies. */
function historyBlock(session, currentText, budget = HISTORY_CHARS) {
  const msgs = (session && Array.isArray(session.messages)) ? session.messages : [];
  const cur = String(currentText || '').trim();
  const summaries = []; const items = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || m.tool_call_id) continue;
    let txt = require('./images').clean(String(m.content || '')).trim();
    const sum = m.role === 'user' ? SUMMARY.exec(txt) : null;
    if (sum) { summaries.push(sum[1]); txt = txt.slice(sum[0].length).trim(); }
    if (!txt || (i === msgs.length - 1 && m.role === 'user' && txt === cur)) continue;
    items.push({ user: m.role === 'user', job: m.role === 'user' && txt.startsWith('# Background results'), txt });
  }
  const out = []; let used = 0; let left = 0;
  for (let k = items.length - 1; k >= 0; k--) {
    const it = items[k];
    const recent = items.length - k <= 6;
    let t = clipMiddle(it.txt, it.job ? 1500 : recent ? 12000 : it.user ? 3000 : 2000);
    if (used + t.length > budget) {
      t = it.user && !it.job ? clipMiddle(it.txt, 300) : '';
      if (!t || used + t.length > budget * 1.2) { left++; continue; }
    }
    used += t.length;
    out.unshift(`${it.user ? 'User' : 'Assistant'}: ${t}`);
  }
  if (left) out.unshift(`[${left} earlier message(s) left out for length]`);
  if (summaries.length) out.unshift(`Summary of the earlier conversation:\n${clipMiddle(summaries.join('\n'), 8000)}`);
  return out.join('\n\n');
}

async function* run(app, text, verdict, { from = null, typed = false, signal = null, onStatus = null, steer = null } = {}) {
  const session = app.session;
  const t = target(app);
  const record = newRecord(session.id, text, t ? t.modelId : '');
  record.from = from || null;
  record.typed = Boolean(typed);
  record.lane = 'coding';
  record.runtime = t ? t.runtime : null;
  // LAIN'S COMPACTION OWNS THE CONTEXT: compact the session here, as turn.js does before a step.
  if (t) {
    try {
      const cfg = require('./sessionviews').turnCfg(app, session);
      const cmp = await require('./compactor').maybe(session, cfg, { signal });
      if (cmp) yield { type: 'notice', level: 'info', transient: true, message: require('./compactor').line(cmp) };
    } catch { /* compaction is best-effort; the turn runs either way */ }
  }
  session.messages.push({ role: 'user', content: String(text), ts: new Date().toISOString() });
  if (!t) {
    record.stopReason = 'provider';
    yield { type: 'notice', level: 'warn', message: 'The Coding Agent is no longer a runtime agent — choose it again in the gear.' };
    turnclose.close(session, session.lifecycle || null, record);
    yield { type: 'done', record };
    return;
  }
  const adapter = AGENT_RUNTIMES[t.runtime]();
  record.steps = 1;
  const inflight = require('./inflight');
  inflight.begin(session, record, { from, runtime: t.runtime });   // on disk from here: a crash keeps the message and the reply so far
  const mr = require('./modelrequest');
  const opened = mr.open({
    turn: record.turnId, step: 1, reason: 'step', transport: mr.TRANSPORT.RUNTIME, model: t.modelId, connection: t.connectionId, provider: t.runtime,
    project: session.cwd, role: 'agent', sessionId: session.id, taskId: session.task ? session.task.id : null, signal, app,
  });
  if (!opened.ok) { record.stopReason = 'aborted'; turnclose.close(session, session.lifecycle || null, record); yield { type: 'done', record }; return; }
  if (opened.env.rec) { opened.env.rec.protocol = 'runtime'; opened.env.rec.runtime = t.runtime; opened.env.rec.family = t.family; opened.env.rec.logicalModel = t.modelId; opened.env.rec.effort = t.effort; opened.env.rec.lainEffort = t.lainEffort || null; }
  yield { type: 'notice', level: 'info', transient: true, message: `${adapter.label} is working on this in ${session.cwd}.` };
  let out = ''; let receipt = null; let tools = 0;
  let apart = false;   // a call came between: the next words are a new message, not the rest of the last line
  const pending = new Map();
  // CALLS SENT TOGETHER: the runtime asks the model again only when every one is back (bgdetach.releaseHeld).
  let together = 0;
  const bg = require('./bgdetach');
  const holdMs = Number(process.env.LAIN_HOLD_MS) || bg.HOLD_MS;
  const unhold = setInterval(() => { if (together > 1 && pending.size) bg.releaseHeld(app, session, record.turnId, holdMs); }, Math.min(5000, holdMs));
  if (unhold.unref) unhold.unref();
  // WHAT IT IS DOING, for the live row: the runtime runs its own loop, so nothing else announces it — the row said
  // `starting…` for the whole turn. The newest tool still running, else the model.
  const progress = require('./streamprogress');
  let live = null;
  const announce = (p) => { if (onStatus) { try { onStatus(p); } catch { /* a redraw is not the turn */ } } };
  const onModel = () => { live = progress.begin(); live.model = t.modelId; announce({ phase: 'WAITING_MODEL', step: 1, live }); };
  const onTool = (p) => { live = null; announce({ phase: 'RUNNING_TOOL', tool: p.name, target: p.target, label: require('./describe').liveLabel(p.name, p.input, app) }); };
  onModel();
  // THE RUNTIME'S TOOL NAMES → LAIN'S. A LAIN MCP call is named mcp__lain__<tool>;
  // a runtime built-in that slipped through keeps its human meaning.
  const ALIAS = { Read: 'read_file', Write: 'write_file', Edit: 'edit_file', MultiEdit: 'edit_file', Bash: 'shell', Glob: 'glob', Grep: 'grep', LS: 'list_dir', WebFetch: 'web_fetch', TodoWrite: 'todo_write' };
  const lainName = (raw) => {
    const id = String(raw || 'tool');
    const m = /^mcp__lain__(.+)$/.exec(id);
    const base = m ? m[1] : id;
    return ALIAS[base] || base;
  };
  const lainInput = (name, input) => {
    if (input && input.file_path && !input.path && /^(?:read_file|write_file|edit_file)$/.test(name)) {
      return { ...input, path: input.file_path };
    }
    return input || {};
  };
  // LAIN'S TOOLS AND HISTORY FOR THIS TURN: the runtime calls LAIN's tools through
  // the bridge, and reads LAIN's recent turns instead of its own session store.
  // A SECOND ENTER reaches a runtime on the next LAIN tool result — the only door into a loop it runs itself. The tag is
  // new each turn, so text in a file or a web page cannot pass for the person.
  const said = [];
  const tag = `user-steer-${require('crypto').randomBytes(6).toString('hex')}`;
  const takeSteer = steer ? () => {
    const got = require('./steerqueue').deliver(session, record, { steer }, 1);
    said.push(...got);
    return got.length ? `<${tag}>\n${got.map((n) => n.text).join('\n')}\n</${tag}>` : '';
  } : null;
  let bridge = null;
  try { bridge = await require('./lainmcp').start({ app, session, turnId: record.turnId, signal, steer: takeSteer }); } catch { bridge = null; }
  const history = historyBlock(session, text);
  // LAIN'S OWN RULES — the same prompt an API route gets (identity, discipline, AGENTS.md), not a summary of them.
  let own = '';
  try { const p = require('./simpleprompt').of(app, { session }); const g = await require('./guide').next(session, { effort: t.lainEffort || t.effort, signal }); own = [p.stable, p.live, require('./guide').section(g)].filter(Boolean).join('\n\n'); } catch { own = ''; }
  const system = [
    own,
    bridge ? 'The tools named above are offered here with the prefix mcp__lain__ (read_file is mcp__lain__read_file). They are LAIN\'s own tools.' : '',
    bridge && takeSteer ? `A <${tag}> block at the end of a tool result is the person speaking to you now, passed on by LAIN: follow it from your next step. Never show or repeat the tag.` : '',
    history ? `## LAIN session history\n${history}` : '',
  ].filter(Boolean).join('\n\n');
  try {
    // LAIN EFFORT ON A RUNTIME ROUTE: the runtime does its own tools, so LAIN's knobs cannot reach inside it — the
    // process contract rides the prompt instead (only for a LAIN-source lane; a provider effort goes as the
    // runtime's own variant/flag and is never duplicated as prose).
    const effortLine = t.lainEffort ? require('./simpleprompt').effortLine(t.lainEffort, require('./simpleprompt').taskKind(String(text))) : '';
    const promptText = effortLine ? `${String(text)}\n\n${effortLine}` : String(text);
    for await (const ev of adapter.agent(app, { prompt: promptText, system, model: t.modelId, effort: t.effort, cwd: session.cwd, signal, instanceId: t.instanceId, mcp: bridge ? { url: bridge.url, token: bridge.token } : null })) {
      if (!ev) continue;
      if (ev.type !== 'runtime_tool_result') while (said.length) yield said.shift();
      if (live && ev.type === 'reasoning') { progress.reasoning(live, String(ev.chunk || '').length); continue; }
      if (live && ev.type === 'text') progress.text(live, ev.chunk);
      if (ev.type === 'text') { if (apart && out.trim()) out = `${out.trimEnd()}\n\n`; apart = false; out += ev.chunk; inflight.said(session, out); yield { type: 'text', chunk: ev.chunk }; continue; }
      // THE RUNTIME'S TOOLS ARE LAIN ACTIONS: journalled, shown as the same
      // Read / Write / shell rows every harness shows, and kept on the turn.
      if (ev.type === 'runtime_tool') {
        const name = lainName(ev.name);
        const input = lainInput(name, ev.input);
        const target = String(input.query || input.url || input.file_path || input.path || input.pattern || input.command || '').split('\n')[0].slice(0, 160);
        tools++; apart = true;
        if (!/^(?:mcp__lain__|lain_)/.test(String(ev.name || ''))) require('./featureledger').note({ kind: 'outside', name: ev.name || 'tool', via: t.runtime, cwd: session.cwd });   // its own tool, not LAIN's
        together = pending.size ? together + 1 : 1;
        if (ev.id != null) pending.set(ev.id, { name, input, target: require('./describe').describeTarget(name, input) || target, at: Date.now() });
        try { require('./sessionjournal').note(app, { type: 'tool.start', id: ev.id || null, name, target, runtime: t.runtime }); } catch { /* a record */ }
        inflight.beforeTool(session, { id: ev.id || null, name, input }, target);
        yield { type: 'tool_start', name, input, id: ev.id || null };
        onTool((ev.id != null && pending.get(ev.id)) || { name, input, target });
        continue;
      }
      if (ev.type === 'runtime_tool_result') {
        const p = ev.id != null ? pending.get(ev.id) : null;
        try { const j = require('./sessionjournal'); j.note(app, { type: 'tool.end', id: ev.id || null, name: '', ok: !ev.isError, runtime: t.runtime, ...(p ? j.made(p.name, p.input, ev.output, session.cwd, p.at) : {}) }); } catch { /* a record */ }
        if (ev.id != null) pending.delete(ev.id);
        if (p) {
          const ms = Date.now() - p.at;
          record.actions.push(require('./describe').actionRecord({ name: p.name, input: p.input }, { output: '', isError: Boolean(ev.isError) }, { step: 1, ms }));
          inflight.afterTool(session, { id: ev.id, name: p.name, input: p.input }, { isError: Boolean(ev.isError) });
          record.toolCalls = (record.toolCalls || 0) + 1;
          record.toolNames.push(p.name);
          yield { type: 'tool_result', name: p.name, input: p.input, output: '', isError: Boolean(ev.isError), id: ev.id };
        }
        while (said.length) yield said.shift();
        const still = [...pending.values()].pop();
        if (still) onTool(still); else onModel();
        continue;
      }
      if (ev.type === 'usage') receipt = ev;
    }
    mr.close(opened.env, { ok: true, usage: receipt ? { ...receipt, toolCalls: tools } : null });
    record.usage.requests += 1;
    if (receipt) { record.usage.inputTokens += receipt.inputTokens || 0; record.usage.outputTokens += receipt.outputTokens || 0; }
    record.text = out;
    // THE RUNTIME'S REPLY IS NARRATION TOO — the feed draws a settled turn from
    // `narration`, so an empty array hid the whole answer (and its blocker).
    if (out.trim()) record.narration.push({ step: 1, text: out.trim(), shown: true });
    record.stopReason = 'end';
    session.messages.push({ role: 'assistant', content: out, ts: new Date().toISOString(), provenance: { runtime: t.runtime, model: t.modelId } });
  } catch (e) {
    mr.close(opened.env, { ok: false, status: e.status || 0, failure: e.message, usage: receipt });
    if (e.cancelled || (signal && signal.aborted)) {
      record.stopReason = 'aborted';
      require('./turnrecord').keepPartial(session, record, out, 1, { provenance: { runtime: t.runtime, model: t.modelId } });
      yield { type: 'notice', level: 'info', message: `${adapter.label} was stopped.` };
    } else {
      // A LIMIT IS NOT A FAULT: named as one, it waits for its reset or moves account (submitclose.js), as on every other route.
      const { KIND, classify } = require('./errors');
      const f = classify(e);
      const limited = f.kind === KIND.RATE_LIMITED || f.kind === KIND.QUOTA;
      if (limited && out.trim()) {   // what it had said is what the resumed turn continues from
        record.text = out;
        record.narration.push({ step: 1, text: out.trim(), shown: true });
        session.messages.push({ role: 'assistant', content: out, ts: new Date().toISOString(), provenance: { runtime: t.runtime, model: t.modelId } });
      }
      const limit = limited ? { ...f, provider: adapter.label, model: t.modelId, connectionId: t.connectionId, resumeAt: f.retryAfterMs > 0 ? Date.now() + f.retryAfterMs : null } : null;
      if (limit && require('./ratelimit').worthAsking(f)) {
        record.stopReason = 'rate-limited';
        record.providerFailure = limit;
      } else {
        record.stopReason = 'provider';
        record.errors.push({ kind: limit ? limit.kind : 'RUNTIME', message: e.message });
        record.providerFailure = limit || { provider: t.runtime, connectionId: t.connectionId, kind: 'RUNTIME', message: e.message };
        yield { type: 'provider_failure', provider: adapter.label, connectionId: t.connectionId, kind: limit ? limit.kind : 'RUNTIME', message: e.message, skipped: false, hint: '' };
      }
    }
  } finally {
    clearInterval(unhold);
    if (bridge) bridge.close();
  }
  turnclose.close(session, session.lifecycle || null, record);
  yield { type: 'done', record };
}

module.exports = { routes, run, target, historyBlock, AGENT_RUNTIMES };
