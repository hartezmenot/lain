'use strict';

/** THE GUIDE'S CLIENT — counts what a turn has done; the Rust supervisor (guide.rs) decides the phase and the next step.
 *  No supervisor means no guidance: the turn runs on the prompt alone and is never held up for it. */

const REPLY_MS = 300;
/** How long the first step may wait for a supervisor that is still starting. */
const START_MS = 500;

const EDIT = /^(?:edit_file|write_file|apply_patch|append_file|insert_at|delete_range|move_file|delete_file|replace_symbol|insert_near_symbol|remove_symbol|rename_symbol|str_replace|Edit|Write|MultiEdit)$/;
const SHELL = /^(?:shell|bash|Bash|run_bash|run_powershell|run_cmd|run_tests)$/;
const SHELL_WRITES = /\b(?:sed\s+-i|perl\s+-\w*i|tee|git\s+apply)\b|(?:^|[^0-9&>])>{1,2}\s*(?!&|\/dev\/null|\$null)[\w./~"'$]/i;
const CHECKS = /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|lint|check|build|typecheck)\b|node\s+(?:--test|--check|-c)\b|node\s+\S*tests?\b\S*|pytest|unittest|jest|vitest|mocha|tsc|eslint|ruff|mypy|ctest|phpunit|rspec|(?:cargo|go|dotnet|mvn|gradle|make|deno)\s+(?:test|check|build|vet|clippy)\b)/i;

function callOf(c) {
  const fn = (c && c.function) || c || {};
  let name = String(fn.name || '');
  let args = fn.arguments;
  if (typeof args === 'string') { try { args = JSON.parse(args || '{}'); } catch { args = { raw: args }; } }
  args = args && typeof args === 'object' ? args : {};
  if (name === 'call_tool' && args.name) { name = String(args.name); args = args.arguments || {}; }
  return { id: (c && c.id) || '', name, args };
}

/** A result without its timings, so the same outcome compares equal. */
function steady(content) {
  return (typeof content === 'string' ? content : JSON.stringify(content) || '').replace(/\d+(\.\d+)?\s?(ms|s)\b/g, '');
}

/** What this turn has done, counted from its own messages. */
function facts(session, { effort = null } = {}) {
  const messages = Array.isArray(session.messages) ? session.messages : [];
  let from = messages.length - 1;
  while (from >= 0 && !(messages[from] && messages[from].role === 'user')) from--;
  const turn = messages.slice(from + 1).filter(Boolean);
  const failed = new Map(turn.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, Boolean(m.isError)]));
  const f = { calls: 0, edits: 0, check: 'none', repeats: 0 };
  let lastFailure = '';
  // A CALL THAT SUCCEEDS CAN LOOP TOO: the same call with the same result, and nothing edited in between.
  const results = new Map(turn.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, steady(m.content)]));
  const seen = new Map();
  for (const m of turn) {
    if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const raw of m.tool_calls) {
      const c = callOf(raw);
      if (c.name === 'todo_write') continue;   // bookkeeping is not progress
      f.calls += 1;
      const bad = failed.get(c.id) === true;
      const sig = `${c.name} ${JSON.stringify(c.args)}`;
      f.repeats = !bad ? 0 : sig === lastFailure ? f.repeats + 1 : 1;
      lastFailure = bad ? sig : '';
      if (!bad && results.has(c.id)) {
        const same = `${sig}\n${results.get(c.id)}`;
        if (!seen.has(same) && (EDIT.test(c.name) || SHELL_WRITES.test(String(c.args.command || '')))) seen.clear();
        seen.set(same, (seen.get(same) || 0) + 1);
        if (seen.get(same) >= 2) f.repeats = seen.get(same);
      }
      const command = SHELL.test(c.name) ? String(Array.isArray(c.args.command) ? c.args.command.join(' ') : c.args.command || '') : '';
      if (c.name === 'run_tests' || CHECKS.test(command)) f.check = (c.args.background || !failed.has(c.id)) ? 'none' : bad ? 'fail' : 'pass';
      else if (!bad && (EDIT.test(c.name) || SHELL_WRITES.test(command))) { f.edits += 1; f.check = 'none'; }
    }
  }
  const todos = session.plan && Array.isArray(session.plan.steps) ? session.plan.steps : [];
  const open = todos.filter((s) => s && ['active', 'todo', 'failed'].includes(s.status)).length;
  return {
    ...f, kind: require('./simpleprompt').taskKind(session), effort: effort || '',
    todos: open ? todos.length : 0, open,   // a finished list belongs to the last task
    plan_mode: planMode(session), read_only: session._agentType === 'explore' || session.thread === 'chat',
  };
}

function planMode(session) {
  try { return require('./execmode').of(session) === 'PLAN'; } catch { return false; }
}

function within(promise, ms) {
  let t;
  return Promise.race([promise, new Promise((r) => { t = setTimeout(() => r(null), ms); })]).finally(() => clearTimeout(t));
}

/** The supervisor's decision for the next request: { phase, say }, or null when there is none to ask. */
async function next(session, { effort = null, signal = null } = {}) {
  if (process.env.LAIN_SUPERVISOR_GUIDE === 'off' || (signal && signal.aborted)) return null;
  try {
    const sv = require('./supervisor');
    if (!sv.endpoint()) {
      if (!sv.binary()) return null;
      const started = sv.ensure();
      started.catch(() => {});
      await within(started, START_MS);
    }
    const r = await sv.callIfRunning({ op: 'guide', ...facts(session, { effort }) }, { timeoutMs: REPLY_MS });
    return r && r.ok && r.phase ? { phase: r.phase, say: String(r.say || '') } : null;
  } catch { return null; }
}

/** The line the model reads. Nothing when the supervisor has nothing to add. */
function section(g) { return g && g.say ? `# Supervisor\n${g.phase}: ${g.say}` : ''; }

module.exports = { next, facts, section };
