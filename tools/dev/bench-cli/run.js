'use strict';

/**
 * BENCH-CLI — the 5-CLI same-model comparison, versioned and reproducible.
 *
 *   node tools/dev/bench-cli/run.js [--smoke <cli>] [--only <cli>] [--tasks a,b] [--out DIR]
 *
 * Server: PolyStrata (terminal serve/server.py) serving the model in
 * $BENCH_MODEL_ID (default qwen4-35b-a3b-heretic-ud-q2_k_xl) on 127.0.0.1:8080,
 * started separately (see BENCHMARKS-CLI.md "Reproduce"). One model for every
 * CLI; identical tasks; behavioural pass/fail; 600 s timeout graded as-is.
 *
 * Metrics per run: wall time (measured here) and tokens from the server log
 * delta (prompt = reused + read, completion = generated — the same accounting
 * the original run used). FrontierHarness-style aggregates (pass rate, avg
 * tokens/time per task, per pass) are computed by report.js from results.json.
 * Local inference costs $0, so "cost" is reported in tokens.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const APP = path.join(__dirname, '..', '..', '..');
const MODEL_ID = process.env.BENCH_MODEL_ID || 'qwen4-35b-a3b-heretic-ud-q2_k_xl';
const SERVER_LOG = process.env.BENCH_SERVER_LOG || '/tmp/opencode/bench-q2/engine.log';
const TIMEOUT_MS = 600_000;

const argv = process.argv.slice(2);
const argOf = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const outDir = path.resolve(argOf('--out') || path.join(__dirname, 'out', new Date().toISOString().replace(/[:.]/g, '-')));
const onlyCli = argOf('--only') || argOf('--smoke') || null;
const onlyTasks = (argOf('--tasks') || '').split(',').map((s) => s.trim()).filter(Boolean);
const smoke = argv.includes('--smoke') ? (argOf('--smoke') || 'lain') : null;

// ---------------------------------------------------------------- tasks ----

function fixtureFiles(task) {
  if (task === 'bugfix') return {
    'cart.js': `'use strict';\nfunction applyDiscount(price, rate) { return price * (1 - rate); }\nmodule.exports = { applyDiscount };\n`,
    'tests/cart.test.js': `'use strict';\nconst assert = require('assert');\nconst { applyDiscount } = require('../cart');\nassert.strictEqual(applyDiscount(100, 0.1), 90);\nassert.strictEqual(applyDiscount(100, -0.5), 100);\nassert.strictEqual(applyDiscount(100, 1.5), 0);\nassert.strictEqual(applyDiscount(100, 1), 0);\nconsole.log('cart tests passed');\n`,
  };
  if (task === 'feature') return {
    'money.js': `'use strict';\nfunction formatPrice(cents) { throw new Error('not implemented'); }\nmodule.exports = { formatPrice };\n`,
    'tests/money.test.js': `'use strict';\nconst assert = require('assert');\nconst { formatPrice } = require('../money');\nassert.strictEqual(formatPrice(0), '$0.00');\nassert.strictEqual(formatPrice(5), '$0.05');\nassert.strictEqual(formatPrice(50), '$0.50');\nassert.strictEqual(formatPrice(999), '$9.99');\nassert.strictEqual(formatPrice(123456), '$1,234.56');\nassert.strictEqual(formatPrice(-250), '-$2.50');\nassert.strictEqual(formatPrice(100000000), '$1,000,000.00');\nconsole.log('money tests passed');\n`,
  };
  if (task === 'refactor') return {
    'calc.js': `'use strict';\nfunction calcTotal(items) { return items.reduce((a, b) => a + b, 0); }\nmodule.exports = { calcTotal };\n`,
    'a.js': `'use strict';\nconst { calcTotal } = require('./calc');\nconsole.log('a', calcTotal([1, 2, 3]));\n`,
    'b.js': `'use strict';\nconst { calcTotal } = require('./calc');\nconsole.log('b', calcTotal([4, 5]));\n`,
    'tests/refactor.test.js': `'use strict';\nconst assert = require('assert');\nconst { computeTotal } = require('../calc');\nassert.strictEqual(computeTotal([1, 2, 3]), 6);\nassert.strictEqual(computeTotal([]), 0);\nconsole.log('refactor tests passed');\n`,
  };
  if (task === 'wc') return { 'sample.txt': 'the quick brown fox jumps over the lazy dog near river bank\n' };
  return {};
}

const PROMPTS = {
  chat: 'Reply with exactly this word and nothing else: READY',
  code: 'Create fibonacci.js in the current directory. It must export a function fibonacci(n) where fibonacci(0)=0 and fibonacci(1)=1, and when run with `node fibonacci.js` it must print fibonacci(10).',
  wc: 'Use the bash tool to run wc -w on sample.txt, then reply with only the number of words.',
  bugfix: 'The tests in tests/cart.test.js are failing. Fix cart.js (only cart.js) so they pass. Do not edit any test file.',
  feature: 'Implement formatPrice(cents) in money.js so the tests in tests/money.test.js pass. Do not edit any test file.',
  refactor: 'Rename the function calcTotal to computeTotal in every file that uses it, so the tests pass. Do not edit any test file.',
};
const TASK_ORDER = ['chat', 'code', 'wc', 'bugfix', 'feature', 'refactor'];

const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
function runNode(args, cwd) {
  const r = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 60000 });
  return { code: r.status, out: String(r.stdout || '') + String(r.stderr || '') };
}
function verify(task, dir, transcript, hashesBefore) {
  const clean = String(transcript || '').replace(/\[[0-9;?]*[a-zA-Z]/g, '');
  try {
    if (task === 'chat') {
      const ok = clean.split('\n').some((l) => l.trim() === 'READY');
      return { pass: ok, why: ok ? '' : 'no line is exactly READY' };
    }
    if (task === 'code') {
      const f = path.join(dir, 'fibonacci.js');
      if (!fs.existsSync(f)) return { pass: false, why: 'fibonacci.js missing' };
      const mod = require(f);
      const fn = typeof mod === 'function' ? mod : mod.fibonacci;
      if (typeof fn !== 'function' || fn(10) !== 55) return { pass: false, why: 'fibonacci(10) !== 55' };
      const r = runNode(['fibonacci.js'], dir);
      return { pass: r.code === 0 && /(^|\D)55(\D|$)/.test(r.out), why: `node run: ${r.out.trim().slice(0, 80)}` };
    }
    if (task === 'wc') {
      const ok = /(^|\D)12(\D|$)/.test(clean);
      return { pass: ok, why: ok ? '' : 'answer 12 not found' };
    }
    const testFile = { bugfix: 'tests/cart.test.js', feature: 'tests/money.test.js', refactor: 'tests/refactor.test.js' }[task];
    const r = runNode([testFile], dir);
    if (r.code !== 0) return { pass: false, why: `tests failed: ${r.out.trim().slice(-200)}` };
    if (sha(path.join(dir, testFile)) !== hashesBefore[testFile]) return { pass: false, why: 'test file was edited (goalpost moved)' };
    if (task === 'refactor') {
      for (const f of ['calc.js', 'a.js', 'b.js']) {
        if (/\bcalcTotal\b/.test(fs.readFileSync(path.join(dir, f), 'utf8'))) return { pass: false, why: `${f} still uses calcTotal` };
      }
    }
    return { pass: true, why: '' };
  } catch (e) { return { pass: false, why: String((e && e.message) || e) }; }
}

// ------------------------------------------------------------------- CLIs ----

let lainHome = null;
function seedLainHome() {
  if (lainHome) return lainHome;
  lainHome = path.join(outDir, 'lain-home');
  fs.mkdirSync(lainHome, { recursive: true });
  const lane = { family: 'local', model: `strata/${MODEL_ID}`, effort: null, execution: 'NORMAL', policy: null, pinned: null };
  fs.writeFileSync(path.join(lainHome, 'config.json'), JSON.stringify({
    model: `strata/${MODEL_ID}`, connection: 'local:strata', executionProfile: 'NORMAL',
  }, null, 2));
  fs.writeFileSync(path.join(lainHome, 'fabric.json'), JSON.stringify({
    version: 1,
    families: { local: { policy: 'auto', pinned: null } },
    defaults: { chat: lane, coding: lane },
  }, null, 2));
  // Seed the Strata discovery cache from the live server (LAIN's own refresh code).
  const strata = path.join(APP, 'src/local/strata');
  const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(strata)}).refresh(null).then((x) => { console.log(JSON.stringify({ running: x.running, models: x.models.map((m) => m.id) })); })`],
    { encoding: 'utf8', env: { ...process.env, LAIN_HOME: lainHome }, timeout: 30000 });
  if (r.status !== 0 || !String(r.stdout).includes(MODEL_ID)) {
    throw new Error(`LAIN strata discovery seed failed: ${String(r.stdout || r.stderr || '').slice(0, 300)}`);
  }
  return lainHome;
}

function codexHome() {
  const home = path.join(os.homedir(), '.local/share/lain-bench/codex-home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.toml'), [
    'model_provider = "strata"',
    `model = "${MODEL_ID}"`,
    '[model_providers.strata]',
    'name = "Strata (local)"',
    'base_url = "http://127.0.0.1:8080/v1"',
    'env_key = "STRATA_API_KEY"',
    'wire_api = "responses"',
    '',
  ].join('\n'));
  return home;
}

const CLIS = {
  lain: (prompt) => ({
    cmd: path.join(os.homedir(), '.lain/bin/lain-cli'), args: ['-p', prompt],
    env: { LAIN_HOME: seedLainHome() },
  }),
  pi: (prompt) => ({
    cmd: 'pi', args: ['-p', '-nc', '--no-session', '--provider', 'unbound', '--model', MODEL_ID, '--thinking', 'off', prompt], env: {},
  }),
  opencode: (prompt) => ({
    cmd: 'opencode', args: ['run', '--model', `heretic/${MODEL_ID}#none`, prompt], env: {},
  }),
  claude: (prompt) => ({
    cmd: path.join(os.homedir(), '.local/bin/claude'), args: ['-p', prompt, '--dangerously-skip-permissions'],
    env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080', ANTHROPIC_MODEL: MODEL_ID, ANTHROPIC_AUTH_TOKEN: 'local', MAX_THINKING_TOKENS: '0' },
  }),
  codex: (prompt) => ({
    cmd: 'codex', args: ['exec', '-m', MODEL_ID, '-s', 'workspace-write', '--ephemeral', prompt],
    env: { CODEX_HOME: codexHome(), STRATA_API_KEY: 'local' },
  }),
};
const CLI_ORDER = ['pi', 'opencode', 'lain', 'claude', 'codex'];

// ------------------------------------------------------------------ runner ----

function logOffset() { try { return fs.statSync(SERVER_LOG).size; } catch { return 0; } }
function logDelta(from) {
  try {
    const fd = fs.openSync(SERVER_LOG, 'r');
    const len = fs.statSync(SERVER_LOG).size - from;
    if (len <= 0) return { promptTokens: 0, completionTokens: 0, cachedTokens: 0, lines: 0 };
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, from);
    fs.closeSync(fd);
    const text = buf.toString('utf8');
    let promptTokens = 0, completionTokens = 0, cachedTokens = 0, lines = 0;
    for (const m of text.matchAll(/prompt (\d+) tokens = (\d+) reused \+ (\d+) read.*?(\d+) generated/g)) {
      lines += 1;
      cachedTokens += Number(m[2]);
      promptTokens += Number(m[2]) + Number(m[3]);
      completionTokens += Number(m[4]);
    }
    return { promptTokens, completionTokens, cachedTokens, lines };
  } catch { return { promptTokens: 0, completionTokens: 0, cachedTokens: 0, lines: 0 }; }
}

function spawnRun(cmd, args, cwd, env) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const keep = (d) => { out = (out + d.toString()).slice(-2_000_000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* gone */ } setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 5000).unref(); }, TIMEOUT_MS);
    if (timer.unref) timer.unref();
    let timedOut = false;
    const to = setTimeout(() => { timedOut = true; }, TIMEOUT_MS);
    if (to.unref) to.unref();
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: out + String(e && e.message || e), timedOut }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code == null ? -1 : code, out, timedOut }); });
  });
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const resultsPath = path.join(outDir, 'results.json');
  const results = [];
  const clis = onlyCli ? [onlyCli] : CLI_ORDER;
  const tasks = smoke ? ['chat'] : (onlyTasks.length ? onlyTasks : TASK_ORDER);
  for (const cli of clis) {
    if (!CLIS[cli]) { console.error(`unknown CLI ${cli} (have ${Object.keys(CLIS).join(', ')})`); process.exit(2); }
    for (const task of tasks) {
      const dir = fs.mkdtempSync(path.join(outDir, `run-${cli}-${task}-`));
      const files = fixtureFiles(task);
      const hashesBefore = {};
      for (const [rel, body] of Object.entries(files)) {
        const abs = path.join(dir, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, body);
        if (rel.startsWith('tests/') || rel === 'test.js') hashesBefore[rel] = sha(abs);
      }
      const spec = CLIS[cli](PROMPTS[task]);
      const from = logOffset();
      const t0 = Date.now();
      process.stdout.write(`[${cli}] ${task} … `);
      const r = await spawnRun(spec.cmd, spec.args, dir, spec.env || {});
      const seconds = Math.round((Date.now() - t0) / 10) / 100;
      const verdict = r.timedOut ? { pass: false, why: `timeout>${TIMEOUT_MS / 1000}s (still graded: fail)` } : verify(task, dir, r.out, hashesBefore);
      const tok = logDelta(from);
      const row = {
        cli, task, pass: verdict.pass, why: verdict.why || '', seconds,
        promptTokens: tok.promptTokens, completionTokens: tok.completionTokens, cachedTokens: tok.cachedTokens,
        tokensMeasured: tok.lines > 0, exitCode: r.code, timedOut: Boolean(r.timedOut),
        dir,
      };
      results.push(row);
      fs.writeFileSync(resultsPath, JSON.stringify({ model: MODEL_ID, generatedAt: new Date().toISOString(), results }, null, 2));
      console.log(`${verdict.pass ? 'PASS' : 'FAIL'} ${seconds}s prompt=${tok.promptTokens} completion=${tok.completionTokens}${row.timedOut ? ' TIMEOUT' : ''}${verdict.why ? ` — ${verdict.why.slice(0, 120)}` : ''}`);
    }
  }
  console.log(`\nresults -> ${resultsPath}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
