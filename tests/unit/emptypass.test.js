'use strict';

/** THE EMPTY PASS (src/emptypass.js): exit 0 with nothing proved gets a note, and a real pass gets none. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');
const E = require('../../src/emptypass');

const reply = (body) => ({ ok: true, json: async () => body });
/** A local server that gives one verdict and counts how often it was asked. */
function server(content) {
  const f = async (url) => { if (/\/models$/.test(url)) return reply({ data: [{ id: 'q' }] }); f.asked += 1; return reply({ choices: [{ message: { content } }] }); };
  f.asked = 0; return f;
}
async function configured(fn) {
  const had = process.env.LAIN_STRATA_ENDPOINT; process.env.LAIN_STRATA_ENDPOINT = 'http://127.0.0.1:9/v1';
  try { return await fn(); } finally { if (had === undefined) delete process.env.LAIN_STRATA_ENDPOINT; else process.env.LAIN_STRATA_ENDPOINT = had; }
}

module.exports = async function () {
  await test('EMPTY PASS: output that says nothing ran is recognised, across runners', () => {
    for (const s of ['running 0 tests\ntest result: ok. 0 passed; 0 failed; 212 filtered out', 'ℹ tests 0\nℹ pass 0', 'Ran 0 tests in 0.000s\n\nOK',
      '?   \tx/y\t[no test files]', 'ok  \tx/y\t0.01s [no tests to run]', 'No tests found, exiting with code 0', '0 passed, 5 skipped', '\x1b[32m0 passing\x1b[0m (1ms)']) assert.strictEqual(E.ranNothing(s), true, s);
  });

  await test('EMPTY PASS: a run where anything ran is left alone, and so is output with no counts', () => {
    for (const s of ['running 0 tests\nrunning 12 tests\ntest result: ok. 12 passed; 0 failed', '3499 passed, 0 failed', 'ℹ tests 4\nℹ pass 4\nℹ skipped 0',
      'ok  \tx/y\t0.01s\n?   \tx/z\t[no test files]', 'linted 184 files\n0 errors', 'all good', '']) assert.strictEqual(E.ranNothing(s), false, s);
  });

  await test('EMPTY PASS: only a passing test command gets the note', async () => {
    const result = { output: 'ℹ tests 0', exitCode: 0 };
    const ask = (over) => E.note({ session: {}, name: 'shell', command: 'node --test x', result, cwd: '/', ...over });
    assert.match(await ask({}), /^EMPTY PASS/);
    assert.strictEqual(await ask({ command: 'cat notes' }), '');
    assert.strictEqual(await ask({ result: { ...result, isError: true, exitCode: 1 } }), '');
    assert.strictEqual(await ask({ result: { output: 'job started, 0 passed' } }), '', 'a background start is not a pass');
    assert.strictEqual(await ask({ app: { cfg: { emptyPass: 'off' } } }), '');
  });

  await test('EMPTY PASS: a test file written here is judged once per version, and only an EMPTY verdict speaks', () => configured(async () => {
    const cwd = tmpdir('lain-empty-'); fs.mkdirSync(path.join(cwd, 'tests'));
    const file = path.join(cwd, 'tests/a.test.js'); fs.writeFileSync(file, 'assert.ok(true)');
    const session = { cwd }; E.noteEdit(session, ['tests/a.test.js', 'src/a.js', 'tests/data.json'], cwd);
    assert.deepStrictEqual([...session._testsWritten.values()], ['tests/a.test.js']);
    const bad = server('{"verdict":"EMPTY","why":"always true"}');
    const run = (fetchFn, over = {}) => E.note({ session, name: 'shell', command: 'npm test', result: { output: '1 passed', exitCode: 0 }, cwd, fetchFn, ...over });
    assert.match(await run(bad), /^POSSIBLE EMPTY PASS in tests\/a\.test\.js: always true/);
    assert.strictEqual(await run(bad), ''); assert.strictEqual(bad.asked, 1);
    fs.writeFileSync(file, 'assert.equal(f(1), 2)');
    const good = server('{"verdict":"REAL","why":"checks f"}');
    assert.strictEqual(await run(good), ''); assert.strictEqual(good.asked, 1);
  }));

  await test('EMPTY PASS: no server, a broken answer or a local working model means silence', () => configured(async () => {
    const cwd = tmpdir('lain-empty-'); fs.writeFileSync(path.join(cwd, 'a.test.js'), 'x()');
    const run = (fetchFn, over = {}) => { const session = { cwd, ...over }; E.noteEdit(session, ['a.test.js'], cwd); return E.note({ session, name: 'run_tests', command: '', result: { output: '1 passed', exitCode: 0 }, cwd, fetchFn }); };
    assert.strictEqual(await run(async () => { throw new Error('ECONNREFUSED'); }), '');
    assert.strictEqual(await run(server('I think it is fine')), '');
    const busy = server('{"verdict":"EMPTY","why":"x"}');
    assert.strictEqual(await run(busy, { _localModel: true }), ''); assert.strictEqual(busy.asked, 0);
  }));

  await test('EMPTY PASS: a real tool call carries the note in its result', async () => {
    const { Session } = require('../../src/session'); const cwd = tmpdir('lain-empty-');
    const input = { command: 'echo "running 0 tests" # cargo test' };
    // The names the model really calls: shell, and a hidden tool through call_tool.
    for (const call of [{ id: 'a', name: 'shell', input }, { id: 'b', name: 'call_tool', input: { name: 'run_tests', arguments: input } }]) {
      const { result } = await require('../../src/toolstep').run(call, { session: new Session({ cwd }), toolCtx: { cwd } });
      assert.match(result.output, /^EMPTY PASS/, call.name); assert.ok(!result.isError);
    }
  });
};
