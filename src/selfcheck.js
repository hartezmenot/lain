'use strict';

/** SELF-CHECK AND THE DONE CHECK — proof added to results the model already gets, never a new tool (a tool behind tool_search
 *  is never found). Both save the step where the model decides how to verify, and the extra checks it runs when unsure.
 *  1. After an edit: does the changed file still parse (JS, JSON, Python), and its nearest test file, run when the runner is clear.
 *  2. After a passing test run that came after every edit: one line saying the work is proved and can be reported,
 *     or which planned files are still untouched.
 *  On for local models, like peek.js. LAIN_SELFCHECK=on|off overrides (the benchmarks compare both). */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const TEST_FILE = /(?:^|\/)(?:tests?|specs?|__tests__)\/|[._-](?:test|spec)\.\w+$|(?:^|\/)test_[^/]+$/i;
const TEST_RUN = /\b(?:test|tests|jest|pytest|vitest|mocha|rspec|phpunit|unittest)\b/i;
const JS = /\.(?:js|cjs|mjs)$/i;
const PY = /\.py$/i;
const SYNTAX_MS = 5000;
const TEST_MS = 30_000;
const MAX_FILES = 4000;

function on(pc) {
  const v = String(process.env.LAIN_SELFCHECK || '').toLowerCase();
  if (v === 'on' || v === 'off') return v === 'on';
  return Boolean(pc) && pc.locality === 'local';
}

/** Fresh per turn: what was edited, and whether a test passed since. */
function begin(session, pc) {
  if (!session) return;
  session._selfCheck = on(pc) ? { step: 0, lastEdit: -1, lastPass: -1, said: -1, edited: new Map(), broken: new Map() } : null;
}

const slash = (p) => String(p).replace(/\\/g, '/');

function run(cmd, args, { cwd, ms }) {
  // Present at all (even empty), NODE_TEST_CONTEXT makes `node --test` think it is nested and run nothing.
  const env = { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' }; delete env.NODE_TEST_CONTEXT;
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: ms, maxBuffer: 4 * 1024 * 1024, env }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, killed: Boolean(err && err.killed), missing: Boolean(err && err.code === 'ENOENT'), out: `${stdout || ''}${stderr || ''}` });
    });
  });
}

const first = (text, re) => String(text).replace(/\x1b\[[0-9;]*m/g, '').split('\n').map((l) => l.trim()).filter((l) => re.test(l)).slice(0, 2).join(' | ').slice(0, 240);

/** '' when the file parses (or cannot be checked), else the first error. */
async function syntax(abs, cwd) {
  let text;
  try { text = fs.readFileSync(abs, 'utf8'); } catch { return ''; }
  if (/\.json$/i.test(abs)) { try { JSON.parse(text); return ''; } catch (e) { return String(e.message).slice(0, 200); } }
  if (JS.test(abs)) {
    const r = await run(process.execPath, ['--check', abs], { cwd, ms: SYNTAX_MS });
    return r.code === 0 || r.killed ? '' : first(r.out, /Error|:\d+$/) || 'does not parse';
  }
  if (PY.test(abs)) {
    const r = await run('python3', ['-c', 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1])', abs], { cwd, ms: SYNTAX_MS });
    return r.code === 0 || r.missing || r.killed ? '' : first(r.out, /Error|line \d+/) || 'does not parse';
  }
  return '';
}

/** The test file closest to a source file: itself when it is a test, else one named after it. */
function nearestTest(abs, cwd) {
  const rel = slash(path.relative(cwd, abs));
  if (rel.startsWith('../')) return null;
  if (TEST_FILE.test(rel)) return (JS.test(rel) || PY.test(rel)) ? rel : null;
  const base = path.basename(rel).replace(/\.[^.]+$/, '').toLowerCase();
  const ext = path.extname(rel).toLowerCase();
  const names = new Set([`${base}.test${ext}`, `${base}.spec${ext}`, `${base}_test${ext}`, `test_${base}${ext}`, `${base}.test.js`, `${base}.test.mjs`]);
  const found = []; let n = 0;
  try {
    for (const f of require('./tools/search').walk(cwd)) {
      if (++n > MAX_FILES) break;
      const r = slash(f.rel);
      if (/(?:^|\/)(?:node_modules|\.git)\//.test(r)) continue;
      if (names.has(path.basename(r).toLowerCase()) && TEST_FILE.test(r)) found.push(r);
    }
  } catch { return null; }
  return found.sort((a, b) => a.length - b.length)[0] || null;
}

/** How to run one test file here, or null when this project's runner is not one we can drive safely. */
function runner(rel, cwd) {
  if (PY.test(rel)) return { cmd: 'python3', args: ['-m', 'pytest', '-q', rel] };
  if (!JS.test(rel)) return null;
  let script = '';
  try { script = String((JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')).scripts || {}).test || ''); } catch { /* no package.json */ }
  if (/\b(?:jest|vitest|mocha|ava|tap|karma|playwright|cypress)\b/.test(script)) return null;
  return { cmd: process.execPath, args: ['--test', rel] };
}

/** "6/6 pass" or "FAILED 2 of 6: <first failure>", or '' when it could not run. */
async function testLine(rel, cwd) {
  const how = runner(rel, cwd);
  if (!how) return '';
  const r = await run(how.cmd, how.args, { cwd, ms: TEST_MS });
  if (r.missing || /No module named pytest/.test(r.out)) return '';
  if (r.killed) return `${rel} took over ${TEST_MS / 1000}s, not finished`;
  const s = r.out.replace(/\x1b\[[0-9;]*m/g, '');
  const num = (re) => { const m = s.match(re); return m ? Number(m[1]) : null; };
  const pass = num(/^(?:#|ℹ)\s*pass (\d+)/m) ?? num(/\b(\d+) passed\b/);
  const fail = num(/^(?:#|ℹ)\s*fail (\d+)/m) ?? num(/\b(\d+) failed\b/) ?? (r.code ? 1 : 0);
  const total = (pass || 0) + fail;
  if (!r.code) return total ? `${rel} ${pass}/${total} pass` : '';
  const why = first(s, /^(?:not ok|✖|FAILED|E\s|AssertionError|Error|\w*Error:|expected|actual)/i);
  return `${rel} FAILED ${fail}${total ? ` of ${total}` : ''}${why ? `: ${why}` : ''}`;
}

/** After an edit: the line added to its result, or ''. */
async function afterEdit(session, mutated, cwd) {
  const sc = session && session._selfCheck;
  if (!sc || !Array.isArray(mutated) || !mutated.length) return '';
  sc.step += 1; sc.lastEdit = sc.step;
  const parts = []; const tests = new Set();
  for (const m of mutated) {
    const abs = path.resolve(cwd, String(m));
    sc.edited.set(abs, slash(path.relative(cwd, abs)));
    if (!fs.existsSync(abs)) { sc.broken.delete(abs); continue; }
    const bad = await syntax(abs, cwd);
    if (bad) { sc.broken.set(abs, bad); parts.push(`${sc.edited.get(abs)} does not parse: ${bad}`); continue; }
    sc.broken.delete(abs);
    const t = nearestTest(abs, cwd);
    if (t) tests.add(t);
  }
  if (!parts.length) {
    const ran = [];
    for (const t of tests) { const line = await testLine(t, cwd); if (line) ran.push(line); }
    parts.push(['syntax ok', ...ran].join(' · '));   // only the nearest test: the done check waits for a test command
  }
  require('./featureledger').note({ name: 'edit_self_check', via: 'auto', cwd });
  return `SELF-CHECK: ${parts.join('; ')}`;
}

/** After a test command: the done line, once per version of the work, or ''. */
function afterTest(session, { command, result, cwd, name }) {
  const sc = session && session._selfCheck;
  if (!sc || !result || result.denied || result.detached) return '';
  if (name !== 'run_tests' && !TEST_RUN.test(String(command || ''))) return '';
  sc.step += 1;
  if (result.isError || result.exitCode !== 0 || sc.lastEdit < 0) return '';
  if (require('./emptypass').ranNothing(result.output)) return '';
  sc.lastPass = sc.step;
  if (sc.said >= sc.lastEdit) return '';
  sc.said = sc.step;
  if (sc.broken.size) return `NOT DONE YET: ${[...sc.broken.keys()].map((a) => sc.edited.get(a)).join(', ')} does not parse.`;
  let plan = null;
  try { plan = require('./planlock').current(session); } catch { plan = null; }
  const touched = new Set([...sc.edited.keys()].map(slash));
  const left = plan ? plan.files.filter((f) => !/\/$/.test(f) && fs.existsSync(path.resolve(cwd, f)) && !touched.has(slash(path.resolve(cwd, f)))) : [];
  if (left.length) return `NOT DONE YET: tests pass, but your plan also names ${left.join(', ')}, which you have not changed. Change it, or say why it needs no change.`;
  require('./featureledger').note({ name: 'done_check', via: 'auto', cwd });
  return 'DONE CHECK: this passed after your last edit and every changed file parses. The work is proved: report now. Another check would prove nothing new.';
}

module.exports = { on, begin, afterEdit, afterTest, syntax, nearestTest, runner, testLine };
