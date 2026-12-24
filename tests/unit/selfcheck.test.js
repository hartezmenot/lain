'use strict';

/** SELF-CHECK AND THE DONE CHECK (src/selfcheck.js): an edit carries its syntax and nearest-test result; a passing test
 *  after every edit says "report now", once; a missing planned file or a broken file says not done. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');
const S = require('../../src/selfcheck');

function project(pkg = { scripts: { test: 'node --test' } }) {
  const root = tmpdir('lain-selfcheck-');
  const write = (rel, body) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); };
  write('package.json', JSON.stringify(pkg));
  write('src/cart.js', 'exports.total = (xs) => xs.reduce((a, b) => a + b, 0);\n');
  write('test/cart.test.js', "const test = require('node:test'); const assert = require('assert'); const { total } = require('../src/cart');\n"
    + "test('sums', () => assert.strictEqual(total([1, 2]), 3));\ntest('empty', () => assert.strictEqual(total([]), 0));\n");
  write('src/other.js', 'exports.x = 1;\n');
  return { root, write };
}
const fresh = (cwd, messages = []) => { const s = { cwd, messages }; S.begin(s, { locality: 'local' }); return s; };
const pass = { output: 'ℹ tests 2\nℹ pass 2\nℹ fail 0', exitCode: 0 };

module.exports = async function () {
  await test('SELF-CHECK: on for local models only, and LAIN_SELFCHECK overrides', () => {
    const had = process.env.LAIN_SELFCHECK; delete process.env.LAIN_SELFCHECK;
    try {
      assert.strictEqual(S.on({ locality: 'local' }), true);
      assert.strictEqual(S.on({ locality: 'cloud' }), false);
      process.env.LAIN_SELFCHECK = 'on'; assert.strictEqual(S.on({ locality: 'cloud' }), true);
      process.env.LAIN_SELFCHECK = 'off'; assert.strictEqual(S.on({ locality: 'local' }), false);
      const s = {}; S.begin(s, { locality: 'local' }); assert.strictEqual(s._selfCheck, null, 'off means nothing is tracked');
    } finally { if (had === undefined) delete process.env.LAIN_SELFCHECK; else process.env.LAIN_SELFCHECK = had; }
  });

  await test('SELF-CHECK: an edit gets its syntax and its nearest test, passing or failing', async () => {
    const had = process.env.LAIN_SELFCHECK; delete process.env.LAIN_SELFCHECK;
    try {
      const { root, write } = project();
      const s = fresh(root);
      assert.strictEqual(await S.afterEdit(s, ['src/cart.js'], root), 'SELF-CHECK: syntax ok · test/cart.test.js 2/2 pass');
      write('src/cart.js', 'exports.total = (xs) => xs.reduce((a, b) => a + b, 1);\n');
      assert.match(await S.afterEdit(s, ['src/cart.js'], root), /^SELF-CHECK: syntax ok · test\/cart\.test\.js FAILED 2 of 2/);
      write('src/cart.js', 'exports.total = (xs) => { xs.reduce(\n');
      assert.match(await S.afterEdit(s, [path.join(root, 'src/cart.js')], root), /^SELF-CHECK: src\/cart\.js does not parse: /);
      assert.strictEqual(await S.afterEdit(s, ['src/other.js'], root), 'SELF-CHECK: syntax ok', 'no test named after it: syntax only');
      write('bad.json', '{ "a": ');
      assert.match(await S.afterEdit(s, ['bad.json'], root), /bad\.json does not parse/);
    } finally { if (had !== undefined) process.env.LAIN_SELFCHECK = had; }
  });

  await test('SELF-CHECK: a runner LAIN cannot drive safely is not run, only named by syntax', async () => {
    const { root } = project({ scripts: { test: 'jest' } });
    assert.strictEqual(S.runner('test/cart.test.js', root), null);
    assert.strictEqual(await S.afterEdit(fresh(root), ['src/cart.js'], root), 'SELF-CHECK: syntax ok');
    assert.strictEqual(S.nearestTest(path.join(root, 'test/cart.test.js'), root), 'test/cart.test.js', 'a test file is its own nearest test');
  });

  await test('DONE CHECK: a passing test after the last edit says report now, once per version of the work', async () => {
    const { root } = project();
    const s = fresh(root);
    const after = (over = {}) => S.afterTest(s, { name: 'shell', command: 'npm test', result: pass, cwd: root, ...over });
    assert.strictEqual(after(), '', 'no edit yet: nothing to prove');
    await S.afterEdit(s, ['src/cart.js'], root);
    assert.strictEqual(after({ command: 'ls src' }), '', 'not a test');
    assert.strictEqual(after({ result: { output: 'ℹ fail 1', exitCode: 1, isError: true } }), '', 'a failure is not done');
    assert.strictEqual(after({ result: { output: 'ℹ tests 0\nℹ pass 0', exitCode: 0 } }), '', 'an empty pass is not done');
    assert.match(after(), /^DONE CHECK: /);
    assert.strictEqual(after(), '', 'said once; another pass proves nothing new');
    await S.afterEdit(s, ['src/other.js'], root);
    assert.match(after(), /^DONE CHECK: /, 'a new edit, a new proof');
  });

  await test('DONE CHECK: an untouched planned file or a file that does not parse is NOT DONE YET', async () => {
    const { root, write } = project();
    const plan = { role: 'assistant', content: 'Plan:\n- src/cart.js:1 - sum\n- src/other.js:1 - export\nCheck: npm test' };
    const s = fresh(root, [{ role: 'user', content: 'fix it' }, plan]);
    await S.afterEdit(s, ['src/cart.js'], root);
    assert.match(S.afterTest(s, { name: 'shell', command: 'npm test', result: pass, cwd: root }), /^NOT DONE YET: .*src\/other\.js/);
    write('src/other.js', 'exports.x = (;\n');
    await S.afterEdit(s, ['src/other.js'], root);
    assert.match(S.afterTest(s, { name: 'shell', command: 'npm test', result: pass, cwd: root }), /^NOT DONE YET: src\/other\.js does not parse/);
  });

  await test('SELF-CHECK: real tool calls carry the lines; a cloud model gets none', async () => {
    const { Session } = require('../../src/session'); const toolstep = require('../../src/toolstep');
    const had = process.env.LAIN_SELFCHECK; delete process.env.LAIN_SELFCHECK;
    try {
      for (const locality of ['local', 'cloud']) {
        const { root } = project();
        const session = new Session({ cwd: root }); S.begin(session, { locality });
        const run = (id, name, input) => toolstep.run({ id, name, input }, { session, toolCtx: { cwd: root } }).then((r) => r.result);
        const w = await run('w', 'write_file', { path: 'src/sum.js', content: 'exports.sum = (a, b) => a + b;\n' });
        const t = await run('t', 'shell', { command: 'node --test test/cart.test.js' });
        assert.ok(!w.isError && !t.isError, `${w.output}\n${t.output}`);
        if (locality === 'local') { assert.match(w.output, /\nSELF-CHECK: syntax ok$/); assert.match(t.output, /^DONE CHECK: /); }
        else { assert.ok(!/SELF-CHECK/.test(w.output) && !/DONE CHECK/.test(t.output), 'cloud: unchanged'); }
      }
    } finally { if (had !== undefined) process.env.LAIN_SELFCHECK = had; }
  });
};
