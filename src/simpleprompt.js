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

/** LAIN.md: the person's global rules, then the project's (its root, then .lain/). */
function rules(root) {
  const home = process.env.LAIN_AGENTS_HOME || os.homedir();
  const pm = require('./projectmeta');
  const globalFile = [path.join(home, '.lain', 'LAIN.md'), path.join(home, '.noema', 'NOEMA.md')].find((f) => fs.existsSync(f));
  const projectFiles = [path.join(root, 'LAIN.md'), pm.file(root, 'LAIN.md'), pm.file(root, 'NOEMA.md')].filter((f, i, a) => a.indexOf(f) === i && fs.existsSync(f));
  const parts = [];
  if (globalFile) { const t = readCapped(globalFile); if (t) parts.push(`## Your rules (${globalFile})\n${t}`); }
  for (const f of projectFiles.slice(0, 2)) { const t = readCapped(f); if (t) parts.push(`## This project (${path.relative(root, f) || f})\n${t}`); }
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
  if (todos.length) {
    const mark = { completed: '[x]', in_progress: '[>]', failed: '[!]', pending: '[ ]' };
    parts.push(`# Todo\n${todos.map((t) => `${mark[t.status] || '[ ]'} ${t.content}`).join('\n')}`);
  } else if (session && !(session.plan && Array.isArray(session.plan.steps) && session.plan.steps.length) && callsThisTurn(session) >= 2) {
    // A MODEL THAT KEEPS CALLING TOOLS WITH NO CHECKLIST IS TOLD ONCE, EVERY
    // REQUEST, UNTIL IT WRITES ONE. The instruction is in the stable prompt; this
    // is the live half that makes it apply to a turn already in flight.
    parts.push('# Todo\nNo checklist yet. Call todo_write now with the remaining steps, then keep it current as you work.');
  }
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
  low: 'Effort: low. Standard route: restate what "done" means from the assignment (the exact outcome and its constraints), reproduce or trap it first, fix where the evidence points, then verify every stated requirement, including the smoke check. Launch longer checks with run_background while you work and collect them before claiming they passed. Stop when the stated requirements are verified; take extra steps only where the evidence fits.',
  medium: 'Effort: medium. Standard route plus fitting depth: where the evidence suggests it, check sibling code for the same pattern, encode the assignment\'s acceptance criteria as a regression check for the found case, and broaden verification to the blast radius. Launch long checks with run_background and collect them before claiming results.',
  high: 'Effort: high. Standard route plus root-cause depth where evidence points systemic: find why the problem formed (habitat, invariant, shared pathway), fix at that source rather than the symptom, and weigh alternatives before editing — then verify the assignment\'s outcome at the source, not just at the symptom. Long checks run with run_background; collect them before claiming results.',
  xhigh: 'Effort: xhigh. Standard route plus prevention where it fits: remove the habitat, sweep for the same pattern, and add a guardrail (test, lint, type or documented rule) so this class of bug cannot quietly return — and confirm every assignment constraint held (files and scopes the assignment forbade stay untouched). Long checks run with run_background; collect them before claiming results.',
  max: 'Effort: max. Take the deepest route: trap it against the assignment\'s own criteria, find its habitat and root cause, remove the habitat, sweep the whole repo for the same pattern, add a guardrail so it cannot return, and adversarially verify each stated requirement and constraint — try to make the assignment outcome fail before you claim it passes. Skip any step that cannot change correctness against the assignment, and say so. Launch long checks with run_background and collect them before claiming results.',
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

module.exports = { of, base, rules, live, stable, effortLine, EFFORT_LINE, callsThisTurn, batchSection, parallelSection };
