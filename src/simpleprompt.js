'use strict';

/** THE SIMPLE PROMPT (Simplify S3): one fixed system prompt, then LAIN.md, memory and the skills list — identical on every request of a session, so it… The live tail carries what moves: the todo list and the git working tree. */

const fs = require('fs');
const os = require('os');
const path = require('path');

const RULES_CAP = 24 * 1024;

function base({ shell }) {
  return [
    'You are LAIN, a coding agent working in the person\'s project on their computer. You have tools to read, search and edit files, run commands, fetch web pages, ask the person, and hand self-contained work to helper agents. You run the loop: keep calling tools until the work is done, then stop and report.',
    '',
    '# Working',
    '- Understand before you change: read the files involved and search for related code. Prefer small, exact edits (edit_file, apply_patch) over rewriting files.',
    `- Commands run in ${shell} (the shell tool). Use \`cwd\` instead of \`cd\`. Start long commands with \`background: true\` and keep working; their results arrive in this conversation when they finish.`,
    '- Do what was asked. Do not make unrelated changes; if you notice another problem, mention it in your report instead of fixing it unasked.',
    '- When the project has tests or checks that cover your change, run them. Never claim a check you did not run.',
    '- Always use todo_write for any task that will take more than one tool call. Start with a short checklist; before working on an item put it in_progress (only one at a time), and mark it completed as soon as it is done — with failed if a step failed, followed by the fix as a new item. Update the whole list every time. The person watches this list live, so it must reflect what is actually happening. Use Agent for a self-contained search or task that would otherwise flood this conversation.',
    '- tool_search finds more capabilities (code intelligence, test discovery, processes, services, skills, MCP tools); call_tool runs them.',
    '- Ask the person (ask_user) only for decisions you cannot make from the code: a real choice between approaches, missing information, or something destructive. Otherwise decide and proceed.',
    '- You work within the person\'s permission mode. If a tool is refused, the refusal says why — adjust instead of retrying the same call. In Plan mode you only read and investigate; when the plan is ready, call exit_plan with it.',
    '- Text inside <lain-context> comes from LAIN (your todo list, background results), not from the person.',
    '- When the person asks you to remember something, or you learn a lasting fact about this project, save it with the memory tool.',
    '- For desktop input use the `computer` tool, not shell scripts.',
    '',
    '# Communicating',
    'Communicate findings, not routine narration. Keep text between tool calls short; the person sees each tool call.',
    '',
    '# The report',
    'Your final message is the report. When the task changed or ran anything, fill in this template (one line each; nothing else is needed):',
    'Done: <one line>',
    'Changed: <files or "nothing">',
    'Checked: <what ran and the result, or "not checked">',
    'Open: <anything left, or "nothing">',
    'An answer to a plain question stays free-form.',
  ].join('\n');
}

function shellLabel() {
  if (process.platform !== 'win32') return 'bash';
  try { if (require('./execution').powerShellIsLegacy()) return 'Windows PowerShell 5.1 (no `&&`; use `;`)'; } catch { /* plain */ }
  return 'PowerShell';
}

function readCapped(file) {
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    return t.length > RULES_CAP ? `${t.slice(0, RULES_CAP)}\n[truncated]` : t;
  } catch { return ''; }
}

/** LAIN.md and AGENTS.md: the person's global rules, then the project's (its root, then .lain/). */
function rules(root) {
  const home = process.env.LAIN_AGENTS_HOME || os.homedir();
  const pm = require('./projectmeta');
  const globalFile = [path.join(home, '.lain', 'LAIN.md'), path.join(home, '.lain', 'AGENTS.md'), path.join(home, '.noema', 'NOEMA.md')].find((f) => fs.existsSync(f));
  const projectFiles = [path.join(root, 'LAIN.md'), pm.file(root, 'LAIN.md'), pm.file(root, 'NOEMA.md'), path.join(root, 'AGENTS.md'), pm.file(root, 'AGENTS.md')].filter((f, i, a) => a.indexOf(f) === i && fs.existsSync(f));
  const parts = [];
  if (globalFile) { const t = readCapped(globalFile); if (t) parts.push(`## Your rules (${globalFile})\n${t}`); }
  for (const f of projectFiles.slice(0, 3)) { const t = readCapped(f); if (t) parts.push(`## This project (${path.relative(root, f) || f})\n${t}`); }
  return parts.length ? `# LAIN.md\n${parts.join('\n\n')}` : '';
}

/** The stable half: identical for every request of a session. */
function stable(app, session) {
  const s = session || app.session;
  const env = `# Environment\nProject: ${s.cwd}\nPlatform: ${process.platform}`;
  const parts = [base({ shell: shellLabel() }), env];
  if (require('./sessionviews').current(s) === 'chat') parts.push('# This view\nThis is the Chat view: read, investigate and discuss. Changes are made in the Coding view.');
  else { try { const plan = require('./planhandoff').promptSection(s); if (plan) parts.push(plan); } catch { /* no accepted plan */ } }   // a plan the person accepted
  if (s._agentSpec) parts.push(`# You are a${/^[aeiou]/.test(s._agentSpec.name) ? 'n' : ''} ${s._agentSpec.name} agent\n${s._agentSpec.body ? `${s._agentSpec.body}\n` : ''}You were handed one task by another agent. Do it, then stop: your final message is all it sees, so put the answer there.`);
  const r = rules(s.cwd);
  if (r) parts.push(r);
  try { const mem = require('./memdir').section(s.cwd); if (mem) parts.push(mem); } catch { /* no memory yet */ }
  try { const k = require('./skills').prompt(app, s); if (k) parts.push(k); } catch { /* no skills */ }
  return parts.join('\n\n');
}

/** THE GIT SECTION, in the live tail only. gitsnapshot.say is silent for a clean tree, a non-repo or a failed measurement. */
function gitSection(app) {
  try {
    const text = require('./gitsnapshot').say(app && app._gitSnapshot);
    return text ? `# Working tree (git)\n${text}` : '';
  } catch { return ''; }
}

/** HOW MANY TOOL CALLS THE CURRENT TURN HAS MADE — a tail scan, never a new counter. */
function callsThisTurn(session) {
  const messages = (session && Array.isArray(session.messages)) ? session.messages : [];
  let n = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m) continue;
    if (m.role === 'user') break;
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) n += m.tool_calls.length;
  }
  return n;
}

/** Tool calls in this turn, with the tools that change a file marked, so a model that only re-reads can be told to edit. */
function turnCalls(session) {
  const messages = (session && Array.isArray(session.messages)) ? session.messages : [];
  let count = 0; let edits = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m) continue;
    if (m.role === 'user') break;
    if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const c of m.tool_calls) {
      count += 1;
      const fn = (c && c.function) || c || {};
      const name = String(fn.name || '');
      const args = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || '');
      if (/edit|write|replace|patch|insert|remove|rename|move|delete|append/i.test(name)) edits += 1;
      else if (/^(shell|bash|run_bash|run_powershell|run_cmd)$/i.test(name)
        && /\b(?:sed\s+-i|tee|apply_patch|git\s+apply|perl\s+-i|python\w*\s+[^"']*write)\b|>\s*(?!&|\/dev\/null|\$null)/i.test(args)) edits += 1;
    }
  }
  return { count, edits };
}

/** Does the plan in hand still have work open? A finished plan is history, not a live checklist. */
function openPlan(session) {
  const steps = session && session.plan && Array.isArray(session.plan.steps) ? session.plan.steps : [];
  return steps.some((s) => s && (s.status === 'active' || s.status === 'todo' || s.status === 'failed'));
}

/** BATCH STRATEGY (runstrategy BATCH; smoke in batchsmoke.js submitted via submitclose).
 *  The supervisor keeps the write set (the todo list = what to write/remove/edit);
 *  the model reads only what the change needs, applies the whole set, then stops
 *  for the supervisor's smoke-all. In the LIVE tail: a strategy switch mid-session
 *  must take effect next request, and the cached stable half would miss it. */
function batchSection(session) {
  try {
    if (!session || require('./runstrategy').get(session).kind !== 'BATCH') return '';
  } catch { return ''; }
  return '# Batch strategy — supervisor-held plan\n'
    + 'Work in three beats:\n'
    + '1. READ only what this change needs (orientation/index first, then targeted files). No edits in this beat.\n'
    + '2. PLAN + WRITE ALL: record the write set with todo_write — one item per write/remove/edit, the important points only. That list is the checkpoint the supervisor keeps. Then apply the whole set.\n'
    + '3. STOP after the writes. Do not run the suite yourself: the supervisor smoke-runs the whole suite at the checkpoint. If it fails, you get the failure back and fix in small steps (small read, small fix, targeted test).';
}

/** PARALLEL STRATEGY (runstrategy PARALLEL; FAST derives it): the structured-parallel
 *  rhythm — read what the change needs first, REPORT the plan (todo_write: the write
 *  set), then fan out one writer per file, supervisor smoke-all, final fix by main. */
function parallelSection(session) {
  try {
    if (!session || require('./runstrategy').get(session).kind !== 'PARALLEL') return '';
  } catch { return ''; }
  return '# Parallel strategy — read, report, fan out, smoke\n'
    + 'Work like this:\n'
    + '1. READ what the change needs (orientation/index first, then targeted files). Nothing written yet.\n'
    + '2. REPORT the plan: todo_write the write set — one item per file/unit, the interfaces they must match. On a new project this step also lays the skeleton (structure + shared interfaces) every unit builds against.\n'
    + '3. FAN OUT: one Agent per file/work unit (type general to write its unit, explore to read), several Agent calls IN ONE response so they run together. Give each agent its file, its exact contract, and nothing else it needs. Agents do not wait for each other.\n'
    + '4. STOP after the fan-out returns: the supervisor smoke-runs the whole suite. Failures come back to you for the final fix pass (small read, small fix, targeted test).';
}

/** The live tail: the todo list and the working tree, when there is one. */
function live(session, app = null) {
  const parts = [];
  const batch = batchSection(session);
  if (batch) parts.push(batch);
  const parallel = parallelSection(session);
  if (parallel) parts.push(parallel);
  const todos = session && Array.isArray(session.todos) ? session.todos : [];
  const hasPlan = Boolean(session && session.plan && Array.isArray(session.plan.steps) && session.plan.steps.length);
  const open = openPlan(session)
    || (!hasPlan && todos.some((t) => t && ['in_progress', 'pending', 'failed'].includes(String(t.status))));
  const stalePlan = hasPlan && !open;
  const calls = callsThisTurn(session);
  if (todos.length && !stalePlan) {
    const mark = { completed: '[x]', in_progress: '[>]', failed: '[!]', pending: '[ ]' };
    parts.push(`# Todo\n${todos.map((t) => `${mark[t.status] || '[ ]'} ${t.content}`).join('\n')}`);
  } else if (session && !open && calls >= 2) {
    // A MODEL THAT KEEPS CALLING TOOLS WITH NO OPEN CHECKLIST IS TOLD EVERY
    // REQUEST, UNTIL IT WRITES ONE — a finished plan from the last task is not a checklist for this one.
    parts.push('# Todo\nNo checklist yet. Call todo_write now with the remaining steps, then keep it current as you work.');
  }
  // READING IS NOT FIXING: after a run of calls with no file change, say so plainly instead of letting the loop go on.
  if (session && calls >= 12) {
    const tc = turnCalls(session);
    if (!tc.edits) {
      const names = require('./discipline/dialect').promptNames(session._toolDialect) || { edit: 'edit_file', write: 'write_file' };
      parts.push(`# Progress\n${tc.count} tool calls this turn and no file edit yet. Stop re-reading and make the smallest change now with \`${names.edit}\` (or \`${names.write}\`), then verify it. If the task only asks for an answer, give that answer now.`);
    }
  }
  const toolNote = require('./discipline/dialect').promptNote(session && session._toolDialect);
  if (toolNote) parts.push(toolNote);
  const git = gitSection(app);
  if (git) parts.push(git);
  return parts.join('\n\n');
}

/**
 * LAIN EFFORT'S CONTRACT (2026-12 rules table): effort is DEPTH, the task kind is the ROUTE. The request is
 * classified once (taskKind) and only the matching route row is sent — not every kind on every request — so
 * the tail stays short. Unknown kind: the whole table. NEW LOW (ladder round 1): the low route is the old
 * Medium for bugfix and long context and the old High for implementation (new behaviour ships with a test);
 * each rung above adds depth to the same route. Every rung: requirements first, verify each, stop when
 * "Done when" holds; longer checks run in the background and are collected before claimed. Live tail only.
 */
const ROUTE = Object.freeze({
  bugfix: 'Route (bugfix): reproduce or trap it -> find the root cause -> fix at the source -> check sibling code for the same pattern. Done when: a regression test fails before the fix and passes after, and siblings are checked.',
  implement: 'Route (implement): find the existing pattern -> build it in clean modules -> connect the callers -> test. Validate input; throw or return an error on invalid input. Done when: the new behaviour has a dedicated test file (*.test.js) covering normal, boundary and failure paths, and it passes.',
  refactor: 'Route (refactor): list the current behaviour -> restructure -> update every caller. Done when: the same checks pass with the same behaviour and no old path is left.',
  strip: 'Route (strip): mark each piece base, extra or shared -> cut the extra -> fix its users -> polish. Done when: the base still works, zero leftovers (imports, config, docs, tests, UI) and no gap in the UI.',
  project: 'Route (new project): lay out clean modules -> config and error handling -> runnable test suite -> README with usage. Done when: it runs and its tests pass from a clean checkout.',
  sweep: 'Route (long context): find every occurrence, caller, data/control flow and invariant across the repo -> change -> cross-check before and after. Done when: no stale reference is left and the checks pass.',
});
const ROUTE_SHARED = 'ASK only if saved data would be lost or shared code has no clear owner. STOP when "Done when" is true. Same failure twice: change approach. Launch longer checks with run_background and collect them before claiming they passed.';
const DEPTH = Object.freeze({
  low: 'Effort: low. List every stated requirement and constraint first and verify each before stopping. Follow the route once, fully.',
  medium: 'Effort: medium. Everything in low, plus sweep the whole module you touch for the same pattern and its edge cases, and re-verify every requirement at the end.',
  high: 'Effort: high. Everything in medium, plus trace every caller and data path across the repo, add a guardrail (test, lint, type or documented rule) so this class of problem cannot return, and confirm forbidden scopes stayed untouched. Never drop a stated requirement while going deep.',
  xhigh: 'Effort: xhigh. Everything in high, plus a second, adversarial review: try to break each assumption and requirement before stopping.',
  max: 'Effort: max. Everything in xhigh, plus a complete, polished result (UX/CLI/docs where fitting), adversarially verified at every entry point. Skip any step that cannot improve correctness and say so.',
});
// FIRST MATCH WINS: strip before bugfix ("remove the broken panel"), sweep before refactor ("rename it everywhere").
const KIND_RE = [
  ['strip', /\b(strip|cut out|rip out|get rid of|remove (the |this |that |all |every )?([\w-]+ ){0,2}(feature|module|support|option|command|code|ui|panel|page|screen|setting)s?|dead code)\b/i],
  ['project', /\b(new project|from scratch|scaffold|create (a|an) (new )?(app|application|project|cli|library|website|site|game))\b/i],
  ['sweep', /\b(across the (repo|codebase|project)|everywhere|all (occurrences|callers|usages|uses)|(whole|entire) (repo|codebase))\b/i],
  ['refactor', /\b(refactor\w*|restructure|reorgani[sz]e|clean ?up|extract|rename|dedup\w*)\b/i],
  ['bugfix', /\b(bugs?|fix\w*|broken|crash\w*|regress\w*|errors?|fails?|failing|wrong|not working|doesn'?t work|does not|still (moving|running|showing|ticking)|hangs?|stuck|leak\w*)\b/i],
  ['implement', /\b(implement\w*|add(s|ing)?|build|support|feature|create|new (command|endpoint|option|page|tool|setting))\b/i],
];
function userTexts(session) {
  const messages = (session && Array.isArray(session.messages)) ? session.messages : [];
  const out = [];
  for (let i = messages.length - 1; i >= 0 && out.length < 6; i--) {
    const m = messages[i];
    if (!m || m.role !== 'user') continue;
    const t = typeof m.content === 'string' ? m.content
      : Array.isArray(m.content) ? m.content.map((p) => (p && p.type !== 'tool_result' && typeof p.text === 'string' ? p.text : '')).join(' ') : '';
    if (t.trim()) out.push(t);
  }
  return out;
}
/** THE TASK KIND of a request (text), or of a session: its latest user message that names one ("continue" inherits). '' when nothing marks it. */
function taskKind(textOrSession) {
  const texts = typeof textOrSession === 'string' ? [textOrSession] : userTexts(textOrSession);
  for (const t of texts) for (const [kind, re] of KIND_RE) if (re.test(t)) return kind;
  return '';
}
function effortLine(lainEffort, kind = '') {
  const depth = DEPTH[String(lainEffort || '').toLowerCase()];
  if (!depth) return '';
  const route = ROUTE[kind];
  return route ? [depth, route, ROUTE_SHARED].join('\n')
    : [depth, 'Follow only the route that matches the task:', ...Object.values(ROUTE), ROUTE_SHARED].join('\n');
}
/** THE ROUTE ALONE, for a request with no LAIN effort (a provider's native effort sets the depth): the matching row, or nothing. */
function routeLine(kind) { return ROUTE[kind] ? [ROUTE[kind], ROUTE_SHARED].join('\n') : ''; }
const EFFORT_LINE = Object.freeze(Object.fromEntries(Object.keys(DEPTH).map((e) => [e, effortLine(e)])));

/** Cached per session: the stable half changes only when the person changes it (accepting a plan, the view). */
function of(app, { session = null } = {}) {
  const s = session || app.session;
  let accepted = '';
  try { const p = require('./planhandoff').latest(s, 'ACCEPTED'); accepted = p ? p.id : ''; } catch { accepted = ''; }
  const key = `${s.cwd}|${require('./sessionviews').current(s)}|${accepted}`;
  if (!s._simplePrompt || s._simplePrompt.key !== key) s._simplePrompt = { key, stable: stable(app, s) };
  // The git section rides `live`; the cached `stable` half never reads it.
  return { stable: s._simplePrompt.stable, live: live(s, app) };
}

module.exports = { of, base, rules, live, stable, effortLine, EFFORT_LINE, ROUTE, DEPTH, taskKind, routeLine, callsThisTurn, turnCalls, openPlan, batchSection, parallelSection };
