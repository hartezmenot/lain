'use strict';

/**
 * LAIN × OPENCODE MCP SERVER — OpenCode's free models as MCP tools, no API key.
 *
 *   node tools/opencode-mcp/server.js        (stdio MCP, protocol 2025-03-26)
 *
 * Bridges LAIN (an MCP client: src/mcpclient.js) to the `opencode` binary the
 * person is ALREADY signed into on this machine. No key is read, stored, or
 * needed: OpenCode's own sign-in carries the entitlement, and the `*-free`
 * models (plus big-pickle) are runtime-bound free inside OpenCode. Quota and
 * rate limits surface as honest tool errors — the server invents nothing.
 *
 * Tools:
 *   opencode_models  list free models `opencode models` offers (plus totals)
 *   opencode_ask     one prompt through a read-only plan agent (no edits)
 *   opencode_code    one prompt through the build agent in a chosen folder
 *                    (edits files — destructiveHint; LAIN's trust policy asks first)
 *
 * Register in LAIN (config.json → integrations.mcp, or the integrations UI):
 *   { "command": ["node", "<lain>/tools/opencode-mcp/server.js"], "trust": "ASK" }
 * Env: OPENCODE_BIN (binary path/name), OPENCODE_FREE_MODEL (default model for
 * ask/code; default "opencode-go/muse-ember-1.1-free").
 *
 * WHICH FREE FAMILY (measured 2026-12-16): on a workspace with Go active, the
 * Zen free models (opencode/*-free, big-pickle) refuse with
 * FreeLimitGoActiveError — "switch to an OpenCode Go model" — while the Go free
 * models (opencode-go/*-free: muse-ember, subq-savant) answer on their own
 * allowance even when the paid Go monthly allowance is exhausted. So the
 * default is a Go free model; a no-Go workspace can set OPENCODE_FREE_MODEL to
 * a Zen free id instead.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');

const PROTOCOL_VERSION = '2025-03-26';
const SERVER_INFO = { name: 'lain-opencode', version: '0.1.0' };
const DEFAULT_MODEL = () => process.env.OPENCODE_FREE_MODEL || 'opencode-go/muse-ember-1.1-free';
const RUN_TIMEOUT_MS = 110_000;      // LAIN's MCP client gives a call 120 s; stay inside it
const OUT_CAP = 60_000;
const ERR_CAP = 4_000;

function binary() { return process.env.OPENCODE_BIN || 'opencode'; }

function run(bin, args, { cwd, timeoutMs = RUN_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    let child;
    try { child = spawn(bin, args, { cwd: cwd || undefined, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return done({ ok: false, error: `could not start ${bin}: ${e.message}` }); }
    let out = ''; let err = '';
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } done({ ok: false, error: `opencode timed out after ${Math.round(timeoutMs / 1000)}s`, stdout: out, stderr: err }); }, timeoutMs);
    if (timer.unref) timer.unref();
    child.stdout.on('data', (d) => { out += d.toString('utf8'); if (out.length > 2_000_000) out = out.slice(-2_000_000); });
    child.stderr.on('data', (d) => { err = (err + d.toString('utf8')).slice(-ERR_CAP); });
    child.on('error', (e) => done({ ok: false, error: `could not start ${bin}: ${e.code || e.message}`, stdout: out, stderr: err }));
    child.on('close', (code) => done({ ok: code === 0, code, stdout: out, stderr: err }));
  });
}

const stripAnsi = (s) => String(s).replace(/\[[0-9;?]*[a-zA-Z]/g, '');

/** Parse `opencode run --format json` NDJSON into answer text + typed errors. */
function parseRun(stdout) {
  const texts = []; const errors = []; const tools = [];
  for (const line of String(stdout || '').split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let ev; try { ev = JSON.parse(t); } catch { continue; }
    const part = ev && ev.part;
    if (ev && ev.type === 'error' && ev.error) errors.push(`${ev.error.type || 'error'}: ${ev.error.message || ''}`.trim());
    else if (part && part.type === 'text' && part.text) texts.push(String(part.text));
    else if (part && part.type === 'tool' && part.tool) tools.push(String(part.tool));
  }
  return { text: texts.join('').trim(), errors, tools };
}

let askDir = null;
function scratchDir() {
  if (!askDir) {
    askDir = path.join(os.tmpdir(), 'lain-opencode-mcp-ask');
    try { fs.mkdirSync(askDir, { recursive: true }); } catch { /* reported by the run */ }
  }
  return askDir;
}

let modelsCache = null;
async function listModels() {
  if (modelsCache && Date.now() - modelsCache.at < 60_000) return modelsCache;
  const r = await run(binary(), ['models'], { timeoutMs: 30_000 });
  if (!r.ok) throw new Error(`opencode models failed: ${r.error || (r.stderr || '').slice(0, 300) || `exit ${r.code}`}`);
  const all = stripAnsi(r.stdout).split('\n').map((s) => s.trim()).filter((l) => /^[\w.-]+\/[\w./:#@-]+$/.test(l));
  const isFree = (m) => {
    const [prov, ...rest] = m.split('/');
    const name = rest.join('/');
    return prov === 'opencode-free' || /-free$/i.test(name) || name === 'big-pickle';
  };
  modelsCache = { at: Date.now(), all, free: all.filter(isFree) };
  return modelsCache;
}

const TOOLS = [
  {
    name: 'opencode_models',
    description: 'List the FREE OpenCode models available through the signed-in opencode binary (no API key), plus the total model count. Call this before asking/coding to pick a model that costs nothing.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'opencode_ask',
    description: 'Ask a free OpenCode model one question through a READ-ONLY plan agent (it cannot edit files). Uses the signed-in opencode binary — no API key. Returns the model\u2019s text answer; quota/rate errors come back as errors, verbatim.',
    inputSchema: {
      type: 'object',
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', description: 'The question or instruction.' },
        model: { type: 'string', description: 'provider/model id, e.g. opencode-go/muse-ember-1.1-free (default — the Go free family that works on Go-active workspaces) or opencode/big-pickle. See opencode_models.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'opencode_code',
    description: 'Hand one coding prompt to a free OpenCode model\u2019s BUILD agent in a folder, under BATCH discipline: it reads only what the change needs, writes the whole change set, then STOPS — this server then smoke-runs the whole suite itself and reports pass/fail (failure comes back as an error for small-step fixing). It may READ AND EDIT files (permissions auto-approved inside OpenCode). Destructive — LAIN asks before running unless the server is TRUSTED.',
    inputSchema: {
      type: 'object',
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', description: 'The coding instruction.' },
        model: { type: 'string', description: 'provider/model id (default opencode-go/muse-ember-1.1-free).' },
        cwd: { type: 'string', description: 'Folder to work in (default: the server\u2019s working directory).' },
        smoke: { type: 'boolean', description: 'Run the smoke suite after the writes (default true). Set false to skip.' },
        smokeCommand: { type: 'string', description: 'Exact smoke command (default: discovered — package.json scripts.test via npm test).' },
      },
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
];

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text: String(text).slice(0, OUT_CAP) }], ...(isError ? { isError: true } : {}) };
}

/** THE BATCH RULE, imposed on opencode_code (mirrors LAIN's BATCH strategy):
 *  read only what the change needs → write ALL of it → stop. No interleaved
 *  test runs by the build agent: the SERVER smoke-runs the suite afterwards,
 *  so pass/fail is the supervisor's verdict, not the model's narration. */
const BATCH_PREAMBLE = [
  'Batch discipline (supervisor-held plan) — follow exactly:',
  '1. READ only what this change needs. No edits yet.',
  '2. WRITE ALL of it: apply the complete change set (every write/remove/edit this task needs).',
  '3. STOP. Do NOT run tests or the suite — the supervisor smoke-runs everything after you finish; if it fails you will get the failure back for small fixes.',
  '',
].join('\n');

/** Discover the smoke command for a folder: package.json scripts.test → `npm test`. */
function discoverSmoke(cwd) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    if (pkg && pkg.scripts && pkg.scripts.test) return 'npm test';
  } catch { /* no package.json — no discovered smoke */ }
  return null;
}

/** Run the smoke suite in `cwd` (shell command), bounded by the call deadline. */
async function runSmoke(cwd, command, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    let child;
    try { child = spawn(command, { cwd, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return done({ ok: false, output: `could not start smoke: ${e.message}` }); }
    let out = '';
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } done({ ok: false, output: `${out.slice(-3000)}\n[smoke timed out]` }); }, timeoutMs);
    if (timer.unref) timer.unref();
    child.stdout.on('data', (d) => { out = (out + d.toString('utf8')).slice(-200_000); });
    child.stderr.on('data', (d) => { out = (out + d.toString('utf8')).slice(-200_000); });
    child.on('error', (e) => done({ ok: false, output: `${out.slice(-3000)}\n[smoke start failed: ${e.code || e.message}]` }));
    child.on('close', (code) => done({ ok: code === 0, code, output: out.slice(-3000) }));
  });
}

async function callTool(name, args = {}) {
  const model = String(args.model || DEFAULT_MODEL()).trim();
  if (name === 'opencode_models') {
    const { all, free } = await listModels();
    return textResult(free.length
      ? `Free OpenCode models (${free.length} of ${all.length} listed) — no API key needed, entitlement is the opencode sign-in:\n${free.map((m) => `- ${m}`).join('\n')}`
      : `No free models listed by opencode models (${all.length} models total). Free ones end in -free (or are big-pickle).`);
  }
  if (name === 'opencode_ask' || name === 'opencode_code') {
    const prompt = String(args.prompt || '').trim();
    if (!prompt) return textResult('a prompt is required', true);
    const isCode = name === 'opencode_code';
    const cwd = isCode ? (args.cwd ? path.resolve(String(args.cwd)) : process.cwd()) : scratchDir();
    const startedAt = Date.now();
    // Deadline discipline: LAIN's MCP client allows 120 s per call. The build run
    // gets at most 75 s when a smoke follows, so the smoke always has its share.
    const smokeCommand = isCode
      ? (args.smoke === false ? null : (String(args.smokeCommand || '').trim() || discoverSmoke(cwd)))
      : null;
    const runTimeout = smokeCommand ? Math.min(RUN_TIMEOUT_MS, 75_000) : RUN_TIMEOUT_MS;
    const effectivePrompt = isCode ? `${BATCH_PREAMBLE}\n${prompt}` : prompt;
    const runArgs = ['run', '-m', model, '--format', 'json', '--archived', ...(isCode ? ['--auto'] : ['--agent', 'plan']), effectivePrompt];
    const r = await run(binary(), runArgs, { cwd, timeoutMs: runTimeout });
    const parsed = parseRun(r.stdout);
    if (parsed.errors.length) return textResult(`OpenCode (${model}) refused: ${parsed.errors.join('; ')}`, true);
    if (!r.ok && !parsed.text) return textResult(`opencode run failed (${r.error || `exit ${r.code}`}): ${(r.stderr || '').slice(0, 800)}`, true);
    const tail = parsed.text || '(no text output)';
    const toolsUsed = parsed.tools.length ? [...new Set(parsed.tools)] : [];
    let body = tail + (toolsUsed.length ? `\n\n[tools used: ${toolsUsed.join(', ')}]` : '');
    let failed = false;
    if (isCode) {
      if (!smokeCommand) {
        body += `\n\nSMOKE: no test command discovered in ${cwd} (pass smokeCommand, or set scripts.test) — not run.`;
      } else {
        const budget = Math.max(5_000, 115_000 - (Date.now() - startedAt));
        const smoke = await runSmoke(cwd, smokeCommand, budget);
        if (smoke.ok) body += `\n\nSMOKE (${smokeCommand}): PASSED`;
        else { failed = true; body += `\n\nSMOKE (${smokeCommand}): FAILED — fix in small steps (small read, small fix, targeted test).\n${smoke.output}`; }
      }
    }
    return textResult(body, failed);
  }
  throw Object.assign(new Error(`unknown tool ${name}`), { rpcCode: -32602 });
}

function reply(obj) { process.stdout.write(`${JSON.stringify(obj)}\n`); }

async function handle(msg) {
  const { id, method, params } = msg || {};
  const isNotification = id == null;
  try {
    let result;
    switch (method) {
      case 'initialize':
        result = {
          protocolVersion: (params && params.protocolVersion) || PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
        };
        break;
      case 'ping': result = {}; break;
      case 'tools/list': result = { tools: TOOLS }; break;
      case 'tools/call':
        try { result = await callTool(params && params.name, (params && params.arguments) || {}); }
        catch (e) {
          if (e.rpcCode) throw e;   // protocol-level (unknown tool): a real RPC error
          result = textResult(String((e && e.message) || e), true);   // execution failure: isError result
        }
        break;
      case 'notifications/initialized': return;
      case 'notifications/cancelled': return;
      default:
        if (!isNotification) reply({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } });
        return;
    }
    if (!isNotification) reply({ jsonrpc: '2.0', id, result });
  } catch (e) {
    if (!isNotification) reply({ jsonrpc: '2.0', id, error: { code: e.rpcCode || -32000, message: String(e && e.message || e).slice(0, 1000) } });
  }
}

if (require.main === module) {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line) => {
    const t = line.trim();
    if (!t) return;
    let msg; try { msg = JSON.parse(t); } catch { return; }
    handle(msg).catch(() => { /* a reply was already attempted */ });
  });
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));
}

module.exports = { handle, callTool, listModels, parseRun, TOOLS, PROTOCOL_VERSION, SERVER_INFO };
