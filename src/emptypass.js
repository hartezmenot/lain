'use strict';

/** THE EMPTY PASS — a check that exits 0 but proved nothing. Two steps, and neither costs the working model a token unless it speaks:
 *  1. the output itself says no test ran (a rule, always on);
 *  2. a test file written in this session is judged once per version by the local model on the Strata endpoint, when one is answering.
 *  It only adds a note to the result: a pass is never turned into a failure. Config `emptyPass: "off"`, or LAIN_EMPTYPASS=off|rule. */

const fs = require('fs');
const path = require('path');

const TEST_RUN = /\b(?:test|tests|jest|pytest|vitest|mocha|rspec|phpunit|unittest)\b/i;
const TEST_FILE = /(?:^|\/)(?:tests?|specs?|__tests__)\/|[._-](?:test|spec)\.\w+$|(?:^|\/)test_[^/]+$/i;
const NOT_CODE = /\.(?:json|md|txt|snap|lock|ya?ml|toml|csv|html|css)$/i;
/** A longer file is not judged: a cut one would look emptier than it is. */
const MAX_CODE = 12_000;
const MAX_OUTPUT = 1500;
const MAX_FILES = 2;
const TIMEOUT_MS = 20_000;

/** Every "how many ran" a common runner prints. */
const RAN = [
  /^running (\d+) tests?$/gim,                  // cargo
  /^(?:#|ℹ)\s*tests (\d+)$/gim,                 // node --test
  /^tests (\d+)$/gim,
  /\b(\d+) pass(?:ed|ing)\b/gi,                 // jest, pytest, mocha, vitest, cargo
  /^Ran (\d+) tests?\b/gim,                     // unittest
  /\bcollected (\d+) items?\b/gi,
  /\b(\d+) examples?, \d+ failures?\b/gi,       // rspec
  /^OK \((\d+) tests?\b/gim,                    // phpunit
];
const NONE = /\bno tests? (?:were )?(?:ran|run|found|collected|executed)\b|\bno test files? found\b|\bNo tests executed\b/i;

/** Does a passing run's own output say that nothing ran? */
function ranNothing(output) {
  const s = String(output || '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '');
  const counts = RAN.flatMap((re) => [...s.matchAll(re)].map((m) => Number(m[1])));
  if (counts.some((n) => n > 0) || /\b[1-9]\d* fail(?:ed|ing|ures?)\b/i.test(s)) return false;
  // go test: one line per package; a real one ends without a [no …] note.
  const go = s.match(/^(?:ok|\?)\s+\S+.*$/gm) || [];
  if (go.length) return go.every((l) => /\[no (?:test files|tests to run)\]/.test(l));
  return counts.length > 0 || NONE.test(s);
}

const mode = (cfg) => String(process.env.LAIN_EMPTYPASS || (cfg && cfg.emptyPass) || 'on').toLowerCase();
const slash = (p) => String(p).replace(/\\/g, '/');

/** Remember the test files this session wrote: those are the ones worth a second look. */
function noteEdit(session, mutated, cwd) {
  if (!session) return;
  for (const m of mutated || []) {
    const abs = path.resolve(cwd || session.cwd, String(m));
    const rel = slash(path.relative(cwd || session.cwd, abs));
    if (!TEST_FILE.test(rel) || NOT_CODE.test(rel)) continue;
    (session._testsWritten = session._testsWritten || new Map()).set(abs, rel);
  }
}

const SYS = 'You audit tests. A test can pass although nothing was proved: no test ran, no assertion ran, the assertion is always true, '
  + 'or an error was swallowed. Decide if the passing test file below is REAL proof of what its test names say, or EMPTY. '
  + 'It is REAL if its assertions would fail when the feature is broken. '
  + 'Answer with one JSON object and nothing else: {"verdict":"REAL"|"EMPTY","why":"one short sentence"}';

/** Ask the local model. null whenever there is no clear answer: no server, too slow, not JSON. */
async function ask(app, { rel, code, output, signal = null, fetchFn = fetch, timeoutMs = TIMEOUT_MS }) {
  const ep = require('./local/strata').endpoint(app);
  if (process.env.LAIN_ISOLATED === '1' && !ep.configured) return null;
  try {
    const within = (ms) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));
    const list = await fetchFn(`${ep.url}/models`, { signal: within(1000) });
    const model = list.ok && ((await list.json()).data || [])[0];
    if (!model) return null;
    const r = await fetchFn(`${ep.url}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: within(timeoutMs),
      body: JSON.stringify({
        model: model.id, temperature: 0, seed: 1, max_tokens: 120, chat_template_kwargs: { enable_thinking: false },
        messages: [{ role: 'system', content: SYS }, { role: 'user', content: `Test file ${rel}:\n${code}\n\nOutput (exit 0):\n${String(output).slice(-MAX_OUTPUT)}` }],
      }),
    });
    if (!r.ok) return null;
    const text = String((await r.json()).choices[0].message.content || '').replace(/<think>[\s\S]*?<\/think>/, '');
    const a = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    return /^(?:REAL|EMPTY)$/.test(a.verdict) ? { empty: a.verdict === 'EMPTY', why: String(a.why || '').replace(/\s+/g, ' ').slice(0, 200), model: model.id } : null;
  } catch { return null; }
}

/** The note for a passing check, or ''. When the working model is itself local, its one server is not asked mid-turn. */
async function note({ session, name, command, result, cwd, app = null, signal = null, fetchFn }) {
  const how = mode(app && app.cfg);
  if (how === 'off' || !result || result.isError || result.denied || result.detached || result.exitCode !== 0) return '';   // a job just started has no exit code yet
  if (name !== 'run_tests' && !TEST_RUN.test(String(command || ''))) return '';
  if (ranNothing(result.output)) return 'EMPTY PASS: this exited 0, but its own output says no test ran. It proves nothing. Check the test path or filter, then run it again.';
  if (how === 'rule' || !session || !session._testsWritten || session._localModel) return '';
  const judged = session._testsJudged = session._testsJudged || new Map();
  const notes = []; let asked = 0;
  for (const [abs, rel] of session._testsWritten) {
    let code = '';
    try { code = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    if (!code.trim() || code.length > MAX_CODE || judged.get(abs) === code) continue;
    if (++asked > MAX_FILES) break;
    const a = await ask(app, { rel, code, output: result.output, signal, ...(fetchFn ? { fetchFn } : {}) });
    if (!a) break;                      // nobody answered: ask again at the next pass, not for every file now
    judged.set(abs, code);
    require('./featureledger').note({ name: 'empty_pass_check', via: 'auto', cwd });
    if (a.empty) notes.push(`POSSIBLE EMPTY PASS in ${rel}: ${a.why} (second look by the local model ${a.model}; it can be wrong). Read that test: if it would still pass with the feature broken, make it fail then.`);
  }
  return notes.join('\n');
}

module.exports = { ranNothing, noteEdit, ask, note, TEST_FILE, MAX_CODE };
