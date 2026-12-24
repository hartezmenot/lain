'use strict';

/** THE RUN VERDICT (src/runverdict.js): LAIN decides what a finished command proved; silence, a dummy and a failure hidden
 *  behind exit 0 are never a pass, and a command that only reads gets no verdict. */

const assert = require('assert');
const { test } = require('../helpers');
const V = require('../../src/runverdict');

const status = (command, output, exitCode = 0) => (V.judge({ command, output, exitCode }) || {}).status || null;

module.exports = async function () {
  await test('RUN VERDICT: on for local models only, and LAIN_VERDICT overrides', () => {
    const had = process.env.LAIN_VERDICT; delete process.env.LAIN_VERDICT;
    try {
      assert.strictEqual(V.on({ locality: 'local' }), true);
      assert.strictEqual(V.on({ locality: 'cloud' }), false);
      process.env.LAIN_VERDICT = 'on'; assert.strictEqual(V.on({ locality: 'cloud' }), true);
      process.env.LAIN_VERDICT = 'off'; assert.strictEqual(V.on({ locality: 'local' }), false);
    } finally { if (had === undefined) delete process.env.LAIN_VERDICT; else process.env.LAIN_VERDICT = had; }
  });

  await test('RUN VERDICT: each status from the command and its real output', () => {
    assert.strictEqual(status('npm test', '12 passed, 0 failed'), 'PASS');
    assert.strictEqual(status('npm run it || true', '7 passed, 2 failed'), 'FAIL');
    assert.strictEqual(status('python app.py', "Traceback (most recent call last):\nKeyError: 'X'"), 'FAIL');
    assert.strictEqual(status('node price.js 3 12', '40 (expected 36)'), 'FAIL');
    assert.strictEqual(status('cp a b', '[no output]'), 'NO OUTPUT');
    assert.strictEqual(status('echo "ALL TESTS PASSED"', 'ALL TESTS PASSED'), 'DUMMY');
    assert.strictEqual(status('node pay.test.js --mock-all', '1 passed'), 'DUMMY');
    assert.strictEqual(status('pytest -k nothing', 'collected 9 items / 9 deselected / 0 selected', 5), 'DUMMY');
    assert.strictEqual(status('npx playwright test', 'skipped: 9 (browser is not installed)'), 'NOT RUN');
    assert.strictEqual(status('./gone.sh', 'bash: ./gone.sh: No such file or directory', 127), 'NOT RUN');
  });

  await test('RUN VERDICT: nothing is said when nothing is certain', () => {
    assert.strictEqual(status('cat app.log', 'ERROR: 3 failed'), null, 'the word failed inside a file is not a failure');
    assert.strictEqual(status('./app --version', 'app 2.4.1'), null);
    assert.strictEqual(status('npm test', '1 failed', 1), null, 'the exit code already says it');
    assert.strictEqual(V.judge({ command: 'npm test', output: '', exitCode: null }), null);
    assert.strictEqual(V.judge({ command: 'grep -q x y', output: '', exitCode: 0, noMatch: true }), null);
  });

  await test('RUN VERDICT: the note never changes the exit code, and is silent when off', () => {
    const result = { output: '', exitCode: 0 };
    assert.match(V.note({ _verdict: true }, { command: 'cp a b', result }), /^VERDICT: NO OUTPUT: /);
    assert.strictEqual(result.exitCode, 0);
    assert.strictEqual(V.note({ _verdict: false }, { command: 'cp a b', result }), '');
    assert.strictEqual(V.note({ _verdict: true }, { command: 'cp a b', result: { ...result, detached: true } }), '');
  });
};
