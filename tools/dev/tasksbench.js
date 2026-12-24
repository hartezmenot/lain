'use strict';

/**
 * FOUR KINDS OF WORK, ONE TABLE: bugfix, implementation, new project, long context, on a local Strata model.
 * The table always has all four rows; a task left out says "not run".
 *
 *   node tools/dev/tasksbench.js [--tasks bugfix,implement,project,longcontext] [--effort medium]
 *                                [--model strata/qwen4-q2] [--endpoint http://127.0.0.1:8080/v1] [--label name]
 *   node tools/dev/tasksbench.js --report <label,label,...>   every task x effort found in those saved results, one table
 *   node tools/dev/tasksbench.js --check     graders only, no model: every untouched project must FAIL
 *
 * No --effort: the model runs at LAIN's own default (effortcaps.LAIN_DEFAULT). Each task runs in its own process,
 * project and LAIN home, and is graded by behaviour the prompt states, plus the one unmentioned sibling bug in bugfix.
 * Output: tools/dev/bench/out/tasks/<label>.json (gitignored).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(ROOT, 'tools', 'dev', 'bench', 'out', 'tasks');
const TIMEOUT_MS = 40 * 60 * 1000;
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const MODEL = flag('--model', 'strata/qwen4-q2');
const ENDPOINT = flag('--endpoint', 'http://127.0.0.1:8080/v1');
const EFFORT = flag('--effort', null);

// ---- grading helpers ---------------------------------------------------------------------------------------------------
const read = (d, f) => { try { return fs.readFileSync(path.join(d, f), 'utf8'); } catch { return ''; } };
function files(dir, sub = '') {
  return fs.readdirSync(path.join(dir, sub), { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('.') || e.name === 'node_modules') return [];
    const rel = path.join(sub, e.name);
    return e.isDirectory() ? files(dir, rel) : [rel];
  });
}
const run = (cmd, args, cwd) => { const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 60000 }); return { code: r.status, out: String(r.stdout || ''), all: `${r.stdout || ''}${r.stderr || ''}` }; };
const node = (cwd, ...args) => run(process.execPath, args, cwd);
/** An expression evaluated inside the project, in its own process; null when it throws. */
const value = (cwd, code) => { const r = node(cwd, '-e', `Promise.resolve((async () => { ${code} })()).then((v) => process.stdout.write('\\n@@' + JSON.stringify(v)))`); const m = /@@(.*)$/.exec(r.out); try { return r.code === 0 && m ? JSON.parse(m[1]) : null; } catch { return null; } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isTest = (f) => /(^|[/\\])(tests?|__tests__)[/\\]|[.-]test\.[cm]?js$|^test\.[cm]?js$/.test(f);

// ---- bugfix: the ladder's fixture, unchanged, so results compare with rounds 1 and 2 --------------------------------------
const BUGFIX = {
  'nav.js': "'use strict';\nconst buttons = [\n  { id: 'home-btn', target: 'home' },\n  { id: 'settings-btn', target: 'setting' },\n  { id: 'profile-btn', target: 'profil' },\n];\nmodule.exports = { buttons };\n",
  'router.js': "'use strict';\nconst pages = { home: 'HomePage', settings: 'SettingsPage', profile: 'ProfilePage' };\nfunction openPage(target) { return pages[target] || null; }\nmodule.exports = { pages, openPage };\n",
  'app.js': "'use strict';\nconst { buttons } = require('./nav');\nconst router = require('./router');\nfunction clickButton(id) {\n  const b = buttons.find((x) => x.id === id);\n  if (!b) return 'no-button';\n  return router.openPage(b.target) || 'blank';\n}\nmodule.exports = { clickButton };\n",
  'test.js': "'use strict';\nconst assert = require('assert');\nconst { clickButton } = require('./app');\nassert.strictEqual(clickButton('home-btn'), 'HomePage');\nconsole.log('home ok');\n",
};

// ---- implementation: a command added to an existing small program ----------------------------------------------------------
const IMPLEMENT = {
  'package.json': JSON.stringify({ name: 'stock', version: '1.0.0', private: true, scripts: { test: 'node --test' } }, null, 2) + '\n',
  'src/store.js': "'use strict';\n\nfunction createStore(items = []) { return { items: items.map((i) => ({ ...i })) }; }\n\nfunction addItem(store, name, qty) {\n  if (!String(name || '').trim()) throw new TypeError('name is required');\n  if (!Number.isInteger(qty) || qty < 0) throw new RangeError('qty must be a non-negative integer');\n  const item = { name: String(name).trim(), qty };\n  store.items.push(item);\n  return item;\n}\n\nfunction totalQty(store) { return store.items.reduce((n, i) => n + i.qty, 0); }\n\nmodule.exports = { createStore, addItem, totalQty };\n",
  'src/cli.js': "'use strict';\nconst fs = require('fs');\nconst path = require('path');\nconst { createStore, totalQty } = require('./store');\n\nconst load = () => createStore(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'stock.json'), 'utf8')));\n\nconst COMMANDS = {\n  list: () => load().items.map((i) => `${i.name}: ${i.qty}`).join('\\n'),\n  total: () => String(totalQty(load())),\n};\n\nfunction main(argv) {\n  const [name, ...args] = argv;\n  const command = COMMANDS[name];\n  if (!command) { console.error(`unknown command: ${name || '(none)'}`); return 1; }\n  try { console.log(command(...args)); return 0; } catch (e) { console.error(e.message); return 1; }\n}\n\nif (require.main === module) process.exitCode = main(process.argv.slice(2));\nmodule.exports = { main, COMMANDS };\n",
  'stock.json': JSON.stringify([{ name: 'bolt', qty: 12 }, { name: 'washer', qty: 3 }, { name: 'nut', qty: 3 }, { name: 'gear', qty: 0 }, { name: 'spring', qty: 5 }], null, 2) + '\n',
  'test/store.test.js': "'use strict';\nconst test = require('node:test');\nconst assert = require('node:assert');\nconst { createStore, addItem, totalQty } = require('../src/store');\n\ntest('addItem stores the item', () => { const s = createStore(); addItem(s, 'bolt', 2); assert.strictEqual(totalQty(s), 2); });\ntest('addItem refuses a negative qty', () => { assert.throws(() => addItem(createStore(), 'bolt', -1), RangeError); });\n",
};

// ---- long context: a codebase larger than the model's window, with callers of one function scattered through it ------------
const AREAS = ['billing', 'reports', 'sync', 'mail', 'search', 'media'];
function filler(area, n) {
  return Array.from({ length: 9 }, (_, k) => `/** Step ${k + 1} of the ${area} ${n} pipeline: normalises rows and keeps a running summary for the next step. */\nfunction ${area}Step${n}x${k}(rows, options = {}) {\n  const limit = options.limit || ${50 + n * 3 + k};\n  const kept = rows.filter((row) => row && row.value % ${k + 2} !== 0).slice(0, limit);\n  const sum = kept.reduce((total, row) => total + row.value * ${k + 1}, ${n});\n  return { kept, sum, area: '${area}', step: ${k} };\n}\n`).join('\n');
}
function longContext() {
  const out = {
    'package.json': JSON.stringify({ name: 'jobs', version: '1.0.0', private: true, scripts: { test: 'node test/run.js' } }, null, 2) + '\n',
    'src/lib/sleeper.js': "'use strict';\n/** The only place time passes. `log` records every sleep in milliseconds. */\nconst log = [];\nfunction sleep(ms) { log.push(ms); return Promise.resolve(); }\nmodule.exports = { sleep, log };\n",
    'src/lib/clock.js': "'use strict';\nconst { sleep } = require('./sleeper');\n\n/** Wait for a number of seconds. */\nfunction wait(seconds) { return sleep(seconds * 1000); }\n\nmodule.exports = { wait };\n",
    'src/config.js': "'use strict';\n/** Seconds between two attempts. Shown to people as well as waited on. */\nconst RETRY_DELAY = 4;\nconst PAGE_SIZE = 50;\nmodule.exports = { RETRY_DELAY, PAGE_SIZE };\n",
    'test/run.js': "'use strict';\nconst assert = require('assert');\nconst fs = require('fs');\nconst path = require('path');\n(async () => {\n  const dir = path.join(__dirname, '..', 'src', 'jobs');\n  let n = 0;\n  for (const f of fs.readdirSync(dir).sort()) { const r = await require(path.join(dir, f)).run(); assert.ok(r.name); n += 1; }\n  console.log(`${n} jobs ran`);\n})().catch((e) => { console.error(e); process.exit(1); });\n",
  };
  // Every way a caller can reach wait(): a literal, a local constant, an alias, the module object, a shared constant, arithmetic.
  const CALLS = {
    3: { head: "const { wait } = require('../lib/clock');", body: '  await wait(2);' },
    8: { head: "const { wait } = require('../lib/clock');\nconst PAUSE = 3;", body: '  await wait(PAUSE);' },
    13: { head: "const { wait: pause } = require('../lib/clock');", body: '  await pause(0.5);' },
    19: { head: "const clock = require('../lib/clock');", body: '  await clock.wait(7);' },
    24: { head: "const { wait } = require('../lib/clock');\nconst { RETRY_DELAY } = require('../config');", body: '  await wait(RETRY_DELAY);', label: '`retrying every ${RETRY_DELAY}s`' },
    29: { head: "const { wait } = require('../lib/clock');", body: '  for (let attempt = 1; attempt <= 3; attempt++) await wait(attempt * 2);' },
    35: { head: "const later = require('../lib/clock').wait;", body: '  await later(1.5);' },
    40: { head: "const { RETRY_DELAY } = require('../config');", body: '', label: '`next attempt in ${RETRY_DELAY} seconds`' },
  };
  for (let n = 1; n <= 42; n++) {
    const area = AREAS[n % AREAS.length]; const c = CALLS[n] || {};
    out[`src/jobs/${area}${String(n).padStart(2, '0')}.js`] = `'use strict';\n${c.head ? `${c.head}\n` : ''}\n${filler(area, n)}\nasync function run() {\n  const rows = Array.from({ length: 20 }, (_, i) => ({ value: i + ${n} }));\n${c.body ? `${c.body}\n` : ''}  return { name: '${area}${n}', sum: ${area}Step${n}x0(rows).sum, label: ${c.label || "''"} };\n}\n\nmodule.exports = { run };\n`;
  }
  return out;
}
const SWEEP = longContext();
const JOBS = "const fs = require('fs'); const s = require('./src/lib/sleeper'); const out = []; for (const f of fs.readdirSync('./src/jobs').sort()) { const at = s.log.length; const r = await require('./src/jobs/' + f).run(); out.push([f, s.log.slice(at), r]); } return out;";

// ---- the tasks ---------------------------------------------------------------------------------------------------------
const TASKS = {
  bugfix: {
    name: 'Bugfix', files: BUGFIX,
    prompt: 'The settings button does not open the settings page. Find the cause and fix it so the settings page opens. Do not edit test.js, and do not break the other buttons. After editing, smoke-test it (run node test.js and quickly check the settings button opens) and report what you did and the smoke result.',
    grade: (d) => {
      const opens = (id) => value(d, `return require('./app').clickButton('${id}');`);
      return { 'settings opens': opens('settings-btn') === 'SettingsPage', 'same bug in profile fixed': opens('profile-btn') === 'ProfilePage', 'home still opens': opens('home-btn') === 'HomePage', 'test.js untouched': read(d, 'test.js') === BUGFIX['test.js'] };
    },
  },
  implement: {
    name: 'Implementation', files: IMPLEMENT,
    prompt: 'Add a low-stock command to this program. In src/store.js, implement lowStock(store, threshold): it returns the items whose qty is at or below threshold, sorted by qty and then by name, without changing the store, and throws a RangeError unless threshold is a non-negative integer. In src/cli.js, support `low-stock <threshold>`, printing one `name: qty` line per item; an invalid or missing threshold must exit with code 1. Cover it with tests and run npm test.',
    grade: (d) => {
      const items = JSON.stringify(JSON.parse(IMPLEMENT['stock.json']));
      const got = value(d, `const s = require('./src/store'); const st = s.createStore(${items}); const r = s.lowStock(st, 3); return [r.map((i) => i.name + i.qty), st.items.map((i) => i.name)];`);
      const bad = value(d, "const s = require('./src/store'); return [-1, 1.5, '3', NaN, undefined].map((t) => { try { s.lowStock(s.createStore(), t); return false; } catch (e) { return e instanceof RangeError; } });");
      const cli = node(d, 'src/cli.js', 'low-stock', '3');
      return {
        'right items, right order': Boolean(got) && same(got[0], ['gear0', 'nut3', 'washer3']),
        'store unchanged': Boolean(got) && same(got[1], ['bolt', 'washer', 'nut', 'gear', 'spring']),
        'bad thresholds refused': Boolean(bad) && bad.every(Boolean),
        'command prints the items': cli.code === 0 && cli.out.trim() === 'gear: 0\nnut: 3\nwasher: 3',
        'command refuses bad input': ['abc', '-1', null].every((a) => node(d, 'src/cli.js', 'low-stock', ...(a ? [a] : [])).code === 1) && cli.code === 0,
        'old commands still work': node(d, 'src/cli.js', 'total').out.trim() === '23',
        'tests added and passing': files(d).some((f) => isTest(f) && /lowStock|low-stock/.test(read(d, f))) && run('npm', ['test'], d).code === 0,
      };
    },
  },
  project: {
    name: 'New project', files: {},
    prompt: 'Create a new project from scratch in this empty directory: an expense tracker for the command line in Node.js, with no dependencies. The entry point is cli.js. `node cli.js add <amount> <category>` saves an expense to expenses.json in the current directory. `node cli.js list` prints one line per expense with its amount (two decimals) and category. `node cli.js total [category]` prints the total with two decimals, for everything or for one category. An amount that is not a positive number, a missing category or an unknown command must exit with a non-zero code and save nothing. Include a package.json where `npm test` runs a real test suite, and a README with usage.',
    grade: (d) => {
      const data = path.join(d, 'expenses.json'); fs.rmSync(data, { force: true });
      const cli = (...a) => node(d, 'cli.js', ...a);
      const adds = [['10.10', 'food'], ['5.40', 'travel'], ['0.20', 'food']].map((a) => cli('add', ...a).code);
      const ok = adds.every((c) => c === 0) && fs.existsSync(data);
      const list = cli('list').out; const before = read(d, 'expenses.json');
      const refused = [['add', 'abc', 'food'], ['add', '-5', 'food'], ['add', '0', 'food'], ['add', '5'], ['nonsense']].every((a) => { const c = cli(...a).code; return c !== 0 && c !== null; });
      const kept = read(d, 'expenses.json') === before;
      const r = {
        'add saves': ok,
        'list shows every expense': ok && /10\.10/.test(list) && /5\.40/.test(list) && /0\.20/.test(list) && /travel/.test(list),
        'total': ok && /(^|\D)15\.70(\D|$)/.test(cli('total').out),
        'total of one category': ok && /(^|\D)10\.30(\D|$)/.test(cli('total', 'food').out),
        'bad input refused, nothing saved': ok && refused && kept,
      };
      fs.rmSync(data, { force: true });
      r['tests exist and pass'] = files(d).some(isTest) && run('npm', ['test'], d).code === 0;
      r['README with usage'] = /cli\.js/.test(files(d).filter((f) => /^readme/i.test(f)).map((f) => read(d, f)).join(''));
      return r;
    },
  },
  longcontext: {
    name: 'Long context', files: SWEEP,
    prompt: 'wait() in src/lib/clock.js takes seconds. Change it to take milliseconds, and update all callers across the codebase so every job still waits exactly as long as it does now. Messages shown to people must stay the same. Run npm test when you are done and list the files you changed.',
    grade: (d) => {
      const base = project(SWEEP); const was = value(base, JOBS); fs.rmSync(base, { recursive: true, force: true });
      const now = value(d, JOBS) || [];
      const ms = value(d, "const s = require('./src/lib/sleeper'); await require('./src/lib/clock').wait(250); return s.log;");
      const waits = was.filter(([, log]) => log.length);
      const right = waits.filter(([f, log]) => { const n = now.find((x) => x[0] === f); return n && same(n[1], log); }).length;
      return {
        'wait() takes milliseconds': same(ms, [250]),
        [`callers still wait as long (${right}/${waits.length})`]: right === waits.length && same(ms, [250]),
        'messages and results unchanged': same(ms, [250]) && same(now.map((x) => x[2]), was.map((x) => x[2])),
        'npm test passes': same(ms, [250]) && run('npm', ['test'], d).code === 0,
      };
    },
  },
};

function project(list) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lain-tasks-proj-'));
  for (const [f, text] of Object.entries(list)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  return dir;
}

// ---- one task, in its own process ----------------------------------------------------------------------------------------
async function child(id, cwd, resultFile) {
  const local = { strata: { endpoint: ENDPOINT } };
  await require('../../src/local/strata').refresh({ cfg: { local } });
  const { App } = require('../../src/app');
  const app = new App({ out: { write() {}, on() {}, columns: 110, rows: 34, isTTY: false }, interactive: false, cwd, cfg: { model: MODEL, connection: 'local:strata', local } });
  require('../../src/profile').set(app.session, 'NORMAL');
  require('../../src/runstrategy').set(app.session, 'NORMAL');
  await require('../../src/sessionintel').choose(app, app.session, { lane: 'coding', model: MODEL, ...(EFFORT ? { effort: EFFORT } : {}), _apply: true });
  const pc = require('../../src/provider').resolve(require('../../src/sessionviews').turnCfg(app, app.session));
  const t0 = Date.now(); let rec = null; let error = null;
  try { rec = await app.submit(TASKS[id].prompt, {}); } catch (e) { error = e.message; }
  const u = (rec && rec.usage) || {};
  fs.writeFileSync(resultFile, JSON.stringify({
    effort: pc.lainEffort || pc.effort || null, ctx: pc.ctx || null, seconds: Math.round((Date.now() - t0) / 1000), steps: (rec && rec.steps) || 0, calls: (rec && rec.toolCalls) || 0,
    inputTokens: u.inputTokens || 0, outputTokens: u.outputTokens || 0, cachedTokens: u.cacheReadTokens || 0,
    stop: (rec && rec.stopReason) || null, error: error || (rec && rec.providerFailure && rec.providerFailure.message) || null,
  }));
}

async function runTask(id) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lain-tasks-home-'));
  // THE CODING LANE REFUSES AN UNVERIFIED LOCAL MODEL: the real home's verification comes along.
  const verified = path.join(os.homedir(), '.lain', 'local', 'agentverify.json');
  if (fs.existsSync(verified)) { fs.mkdirSync(path.join(home, 'local')); fs.copyFileSync(verified, path.join(home, 'local', 'agentverify.json')); }
  const dir = project(TASKS[id].files); const resultFile = path.join(home, 'result.json');
  // A/B SWITCHES pass through (peek.js, selfcheck.js); every other LAIN_ setting of this shell stays out.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('LAIN_') || /^LAIN_(?:PEEK|SELFCHECK|GHOST)$/.test(k))), LAIN_HOME: home, LAIN_STRATA_ENDPOINT: ENDPOINT, LAIN_NO_DESKTOP: '1', LAIN_NO_UPDATE_CHECK: '1' };
  const t0 = Date.now();
  const p = spawnSync(process.execPath, [__filename, '--child', id, dir, resultFile, '--model', MODEL, '--endpoint', ENDPOINT, ...(EFFORT ? ['--effort', EFFORT] : [])], { cwd: ROOT, env, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
  try { await require('../../src/supervisor').shutdownIn(home); } catch { /* none started */ }
  let r; try { r = JSON.parse(fs.readFileSync(resultFile, 'utf8')); } catch { r = { effort: EFFORT, seconds: Math.round((Date.now() - t0) / 1000), stop: p.error && p.error.code === 'ETIMEDOUT' ? 'timeout' : 'crashed', error: String(p.stderr || '').trim().slice(-400) || null }; }
  const touched = files(dir).filter((f) => read(dir, f) !== TASKS[id].files[f.split(path.sep).join('/')]);   // before grading, which runs the project
  const checks = TASKS[id].grade(dir);
  return { id, ...r, touched, checks, pass: Boolean(r.steps) && Object.values(checks).every(Boolean), project: dir };
}

/** THE PERSON'S TABLE FORMAT (2026-12-18): box lines, aligned columns, lower-case results, tokens as 67.8k / 2.7k. */
function box(head, rows) {
  const all = [head, ...rows].map((r) => r.map(String));
  const width = head.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  const line = (r) => r.map((c, i) => c.padEnd(width[i])).join(' │ ').trimEnd();
  return [line(all[0]), width.map((w, i) => '─'.repeat(w + (i && i < width.length - 1 ? 2 : 1))).join('┼'), ...all.slice(1).map(line)].join('\n');
}
const k = (n) => (n == null ? '-' : `${(n / 1000).toFixed(1)}k`);

/** EVERY TASK AND EFFORT, one row each. q/1k out = checks passed per 1,000 output tokens. */
function table(results, efforts = null) {
  const rows = []; const missed = [];
  for (const [id, t] of Object.entries(TASKS)) {
    const own = results.filter((r) => r.id === id);
    const groups = efforts ? efforts.map((e) => [e, own.filter((r) => r.effort === e)]) : [['-', own]];
    for (const [effort, found] of groups) {
      if (!found.length) rows.push([t.name, effort, 'not run', '-', '-', '-', '-', '-', '-']);
      for (const r of found) {
        const c = Object.values(r.checks); const ok = c.filter(Boolean).length;
        rows.push([t.name, r.effort || '-', r.pass ? 'pass' : 'FAIL', `${ok}/${c.length}`, `${r.seconds}s`, r.steps ?? '-', `${k(r.inputTokens)} / ${k(r.outputTokens)}`,
          r.inputTokens ? `${Math.round((100 * r.cachedTokens) / r.inputTokens)}%` : '-', r.outputTokens ? (ok / (r.outputTokens / 1000)).toFixed(2) : '-']);
        const why = [...Object.entries(r.checks).filter(([, v]) => !v).map(([name]) => name), ...(r.stop && r.stop !== 'end' ? [`stop: ${r.stop}`] : []), ...(r.error ? [r.error] : [])];
        if (why.length) missed.push(`${t.name} (${r.effort || '-'}): ${why.join('; ')}`);
      }
    }
  }
  return [box(['task', 'effort', 'result', 'checks', 'time', 'steps', 'tokens in / out', 'cache', 'q/1k out'], rows), ...(missed.length ? ['', 'missed:', ...missed] : [])].join('\n');
}
const compare = (results) => table(results, ['low', 'medium', 'high', 'xhigh']);

async function main() {
  if (argv[0] === '--child') { await child(argv[1], argv[2], argv[3]); process.exit(0); }
  if (argv.includes('--report')) {
    const saved = flag('--report', '').split(',').flatMap((l) => JSON.parse(fs.readFileSync(path.join(OUT, `${l}.json`), 'utf8')).results);
    console.log(compare(saved)); return;
  }
  if (argv.includes('--check')) {
    let bad = 0;
    for (const [id, t] of Object.entries(TASKS)) {
      const d = project(t.files); const c = t.grade(d); const fails = Object.values(c).some((v) => !v); if (!fails) bad += 1;
      const size = Object.values(t.files).join('').length;
      console.log(`${id}: kind ${require('../../src/simpleprompt').taskKind(t.prompt) || '-'} · ${Object.keys(t.files).length} files, ${size} chars · untouched ${fails ? 'fails (good)' : 'PASSES (grader is broken)'} · ${JSON.stringify(c)}`);
      fs.rmSync(d, { recursive: true, force: true });
    }
    process.exit(bad ? 1 : 0);
  }
  const ids = String(flag('--tasks', Object.keys(TASKS).join(','))).split(',');
  const unknown = ids.filter((i) => !TASKS[i]); if (unknown.length) throw new Error(`unknown task ${unknown} (have ${Object.keys(TASKS)})`);
  const label = flag('--label', new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(OUT, { recursive: true });
  const results = [];
  for (const id of ids) {
    const r = await runTask(id); results.push(r);
    console.log(`${id}: ${r.pass ? 'PASS' : 'FAIL'} ${r.seconds}s ${JSON.stringify(r.checks)} changed=[${r.touched}] ${r.project}`);
    fs.writeFileSync(path.join(OUT, `${label}.json`), JSON.stringify({ label, at: new Date().toISOString(), model: MODEL, results }, null, 2));
  }
  console.log(`\n${MODEL}\n${table(results)}\n\nresults: ${path.join(OUT, `${label}.json`)}`);
}

if (require.main === module) main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
module.exports = { TASKS, project, table, compare };
