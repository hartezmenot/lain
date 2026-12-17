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

/** LAIN'S COMPACTED HISTORY, for a runtime that does not share LAIN's session store.
 *  Read from session.messages, so a compaction summary written by LAIN stays at the top. */
function historyBlock(session, currentText) {
  const msgs = (session && Array.isArray(session.messages)) ? session.messages : [];
  const cur = String(currentText || '').trim();
  const items = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || m.tool_call_id) continue;
    const txt = String(m.content || '').trim();
    if (!txt) continue;
    if (i === msgs.length - 1 && m.role === 'user' && txt === cur) continue;
    items.push(`${m.role === 'user' ? 'User' : 'Assistant'}: ${txt}`);
  }
  const isSummary = (s) => s.startsWith('User: <summary of the earlier conversation>');
  const head = items.filter(isSummary).join('\n').slice(0, 6000);
  const rest = items.filter((s) => !isSummary(s));
  let body = rest.join('\n');
  const budget = head ? 4000 : 8000;
  if (body.length > budget) body = body.slice(-budget);
  return [head, body].filter(Boolean).join('\n');
}

async function* run(app, text, verdict, { from = null, typed = false, signal = null } = {}) {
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
  const mr = require('./modelrequest');
  const opened = mr.open({
    turn: record.turnId, step: 1, reason: 'step', transport: mr.TRANSPORT.RUNTIME, model: t.modelId, connection: t.connectionId, provider: t.runtime,
    project: session.cwd, role: 'agent', sessionId: session.id, taskId: session.task ? session.task.id : null, signal, app,
  });
  if (!opened.ok) { record.stopReason = 'aborted'; turnclose.close(session, session.lifecycle || null, record); yield { type: 'done', record }; return; }
  if (opened.env.rec) { opened.env.rec.protocol = 'runtime'; opened.env.rec.runtime = t.runtime; opened.env.rec.family = t.family; opened.env.rec.logicalModel = t.modelId; opened.env.rec.effort = t.effort; opened.env.rec.lainEffort = t.lainEffort || null; }
  yield { type: 'notice', level: 'info', message: `${adapter.label} is working on this in ${session.cwd}.` };
  let out = ''; let receipt = null; let tools = 0;
  const pending = new Map();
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
  let bridge = null;
  try { bridge = await require('./lainmcp').start({ app, session, turnId: record.turnId, signal }); } catch { bridge = null; }
  const history = historyBlock(session, text);
  // LAIN'S OWN RULES — the same prompt an API route gets (identity, discipline, AGENTS.md), not a summary of them.
  let own = '';
  try { const p = require('./simpleprompt').of(app, { session }); own = [p.stable, p.live].filter(Boolean).join('\n\n'); } catch { own = ''; }
  const system = [
    own,
    bridge ? 'The tools named above are offered here with the prefix mcp__lain__ (read_file is mcp__lain__read_file). They are LAIN\'s own tools.' : '',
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
      if (ev.type === 'text') { out += ev.chunk; yield { type: 'text', chunk: ev.chunk }; continue; }
      // THE RUNTIME'S TOOLS ARE LAIN ACTIONS: journalled, shown as the same
      // Read / Write / shell rows every harness shows, and kept on the turn.
      if (ev.type === 'runtime_tool') {
        const name = lainName(ev.name);
        const input = lainInput(name, ev.input);
        const target = String(input.query || input.url || input.file_path || input.path || input.pattern || input.command || '').split('\n')[0].slice(0, 160);
        tools++;
        if (ev.id != null) pending.set(ev.id, { name, input, at: Date.now() });
        try { require('./sessionjournal').note(app, { type: 'tool.start', id: ev.id || null, name, target, runtime: t.runtime }); } catch { /* a record */ }
        yield { type: 'tool_start', name, input, id: ev.id || null };
        continue;
      }
      if (ev.type === 'runtime_tool_result') {
        try { require('./sessionjournal').note(app, { type: 'tool.end', id: ev.id || null, name: '', ok: !ev.isError, runtime: t.runtime }); } catch { /* a record */ }
        const p = ev.id != null ? pending.get(ev.id) : null;
        if (ev.id != null) pending.delete(ev.id);
        if (p) {
          const ms = Date.now() - p.at;
          record.actions.push(require('./describe').actionRecord({ name: p.name, input: p.input }, { output: '', isError: Boolean(ev.isError) }, { step: 1, ms }));
          record.toolCalls = (record.toolCalls || 0) + 1;
          record.toolNames.push(p.name);
          yield { type: 'tool_result', name: p.name, input: p.input, output: '', isError: Boolean(ev.isError), id: ev.id };
        }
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
    if (out.trim()) record.narration.push({ step: 1, text: out.trim(), at: Date.now() });
    record.stopReason = 'end';
    session.messages.push({ role: 'assistant', content: out, ts: new Date().toISOString(), provenance: { runtime: t.runtime, model: t.modelId } });
  } catch (e) {
    mr.close(opened.env, { ok: false, status: e.status || 0, failure: e.message, usage: receipt });
    if (e.cancelled || (signal && signal.aborted)) {
      record.stopReason = 'aborted';
      yield { type: 'notice', level: 'info', message: `${adapter.label} was stopped.` };
    } else {
      record.stopReason = 'provider';
      record.errors.push({ kind: 'RUNTIME', message: e.message });
      record.providerFailure = { provider: t.runtime, connectionId: t.connectionId, kind: 'RUNTIME', message: e.message };
      yield { type: 'provider_failure', provider: adapter.label, connectionId: t.connectionId, kind: 'RUNTIME', message: e.message, skipped: false, hint: '' };
    }
  } finally {
    if (bridge) bridge.close();
  }
  turnclose.close(session, session.lifecycle || null, record);
  yield { type: 'done', record };
}

module.exports = { routes, run, target, AGENT_RUNTIMES };
