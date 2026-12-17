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
 * LAIN EFFORT'S CONTRACT (S12a, revised): effort is the *approach*, not the deliverable — the same solution by a
 * route whose extra steps are taken only where they fit. LADDER SHIFT: the old compressed Low was removed; Low is
 * now the standard trap→fix→verify route (the default, at parity with a good provider default), Medium adds fitting
 * sibling depth, High root-cause depth, XHigh prevention, and Max is the deepest route of all. ACCURACY FIRST
 * (2026-12): effort buys verification against the assignment, never volume — every rung starts from what "done"
 * means in the assignment (outcome + constraints), verifies each stated requirement, obeys every constraint, and
 * stops when the assignment is verified. Tokens spent without changing correctness against the assignment are waste
 * at every rung. Every rung launches longer checks with run_background while work continues and collects them
 * before claiming they passed. In the live tail — never the cached prefix.
 */
const EFFORT_LINE = Object.freeze({
  low: 'Effort: low. Solid baseline route: list every stated requirement and constraint first, then deliver a clean, verified solution. Bugfix: reproduce or trap it, check sibling code for the same pattern, add a regression check, and verify the blast radius. Implementation: design clean modular structure, handle multi-operator/multi-input and error/edge cases (throw or return Error on invalid input or division by zero), and always create and run a dedicated test file (*.test.js) verifying normal and failure paths at the module boundary (never skip the test file). New project: structure clean modules with config/error handling, runnable tests, and clear README/usage. Long context: full-repo sweep of all occurrences, callers, and invariants with before/after cross-checks. Launch longer checks with run_background and collect them before claiming they passed.',
  medium: 'Effort: medium. Root-cause and edge-case depth: checklist every requirement and constraint first and re-verify every item at the end. Bugfix: find the habitat/invariant/shared pathway, fix at the source, check sibling code, and add a regression test. Implementation: build extensible modular code with strict input validation, explicit error handling (throw on invalid input or division by zero), and a dedicated test file (*.test.js) covering normal and edge cases. New project: deliver a well-structured multi-module project with CLI/API ergonomics, validation, automated test suite, and docs. Long context: full-repo sweep of all occurrences, callers, data/control flow, and invariants with before/after cross-checks and regression tests. Launch longer checks with run_background and collect them before claiming results.',
  high: 'Effort: high. Prevention, guardrails, and rich capability (never drop a stated requirement while going deep): checklist every requirement and constraint, and confirm forbidden scopes stayed untouched. Bugfix: remove the habitat, sweep for the same pattern, and add a guardrail (test, lint, type, or documented rule) so this class of bug cannot return. Implementation: add rich capabilities, strict input validation/guardrails (throw on invalid input or division by zero), and a comprehensive test file (*.test.js) for normal, boundary, and failure paths. New project: deliver a production-ready project layout with clean separation of concerns, CLI/UX polish, full test suite, and documentation. Long context: full-repo sweep of all occurrences, callers, and invariants, plus guardrails and cross-module regression verification. Launch longer checks with run_background and collect them before claiming results.',
  xhigh: 'Effort: xhigh. Hardened architecture and adversarial checks: checklist every requirement and constraint, and try to break each assumption before stopping. Bugfix: trap against criteria, eliminate the root habitat, sweep the repo for sibling bugs, add a permanent guardrail, and verify no regressions. Implementation: deliver hardened, extensible architecture with rich features, defensive error handling (throw on invalid input or division by zero), and a thorough test file (*.test.js) with unit + edge/adversarial tests. New project: deliver a hardened, production-ready project with strict validation, comprehensive test suite, CLI/UX polish, and complete docs. Long context: full-repo sweep and adversarial cross-check of every occurrence, caller, invariant, and constraint with permanent guardrails. Launch longer checks with run_background and collect them before claiming results.',
  max: 'Effort: max. Complete, polished, adversarially verified route: checklist every requirement and constraint, and try to make each one fail before claiming pass. Bugfix: trap against criteria, remove habitat, sweep the whole repo, add a guardrail, and adversarially verify. Implementation: deliver a complete, polished solution (clean UX/CLI/UI/docs where fitting) with explicit error handling and a comprehensive test file (*.test.js) covering edge-case and adversarial tests. New project: deliver a complete, polished, documented project with full test coverage and adversarial verification of every entry point. Long context: full-repo sweep and adversarial cross-check of every requirement, invariant, caller, and constraint, proving no stale references or regressions remain. Skip any step that cannot improve correctness or deliverable quality, and say so. Launch longer checks with run_background and collect them before claiming results.',
});
function effortLine(lainEffort) { return EFFORT_LINE[String(lainEffort || '').toLowerCase()] || ''; }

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

module.exports = { of, base, rules, live, stable, effortLine, EFFORT_LINE, callsThisTurn, turnCalls, openPlan, batchSection, parallelSection };
