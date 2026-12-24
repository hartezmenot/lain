'use strict';

/** THE SNIPPET RUN (src/snippetrun.js): code pasted in a message is run in a sandbox and the model gets the real output. */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('../helpers');
const S = require('../../src/snippetrun');

const block = (lang, code) => `what does this print?\n\n\`\`\`${lang}\n${code}\n\`\`\`\n`;

module.exports = async function () {
  await test('SNIPPET RUN: on for local models only, and LAIN_SNIPPET overrides', () => {
    const had = process.env.LAIN_SNIPPET; delete process.env.LAIN_SNIPPET;
    try {
      assert.strictEqual(S.on({ locality: 'local' }), true);
      assert.strictEqual(S.on({ locality: 'cloud' }), false);
      process.env.LAIN_SNIPPET = 'off'; assert.strictEqual(S.on({ locality: 'local' }), false);
    } finally { if (had === undefined) delete process.env.LAIN_SNIPPET; else process.env.LAIN_SNIPPET = had; }
  });

  await test('SNIPPET RUN: only JavaScript and Python that print are picked up', () => {
    assert.strictEqual(S.blocks(block('js', 'console.log(1)')).length, 1);
    assert.strictEqual(S.blocks(block('python', 'x = 1')).length, 0);
    assert.strictEqual(S.blocks(block('bash', 'echo hi; rm -rf x')).length, 0);
    assert.strictEqual(S.blocks('print("not in a block")').length, 0);
  });

  if (!S.sandbox('js', '1') || !(await S.run({ lang: 'js', code: 'console.log(1)' }))) return;   // no usable sandbox here: nothing is ever run

  await test('SNIPPET RUN: the real output, an error and an endless loop are all told', async () => {
    assert.match(await S.note(block('js', 'let n = 0; for (const x of [1, 2, 3]) n += x; console.log(n);')), /prints:\n6\n/);
    assert.match(await S.note(block('js', 'console.log("a"); null.x;')), /prints:\na\nthen it stopped with: TypeError/);
    const r = await S.run({ lang: 'js', code: 'for(;;){}' }, { ms: 400 });
    assert.ok(r && r.slow);
  });

  await test('SNIPPET RUN: pasted code sees no home, no environment and no network, and writes nothing', async () => {
    const mark = path.join(os.tmpdir(), `lain-snippet-${process.pid}`);
    process.env.LAIN_SNIPPET_SECRET = 'seen';
    try {
      const code = `const fs = require('fs'); let w = 'no'; try { fs.writeFileSync(${JSON.stringify(mark)}, 'x'); w = 'yes'; } catch {}\n`
        + `console.log(fs.existsSync(${JSON.stringify(os.homedir())}), process.env.LAIN_SNIPPET_SECRET || 'none', w, Object.values(require('os').networkInterfaces()).flat().filter((i) => !i.internal).length);`;
      const r = await S.run({ lang: 'js', code });
      assert.strictEqual(r.output, 'false none no 0');
      assert.strictEqual(fs.existsSync(mark), false);
    } finally { delete process.env.LAIN_SNIPPET_SECRET; fs.rmSync(mark, { force: true }); }
  });
};
