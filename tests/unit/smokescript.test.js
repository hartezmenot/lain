'use strict';

/** THE SMOKE SCRIPT (src/smokescript.js): a list of checks becomes the tested script; a real script is never touched; and
 *  the script itself never calls silence, a dummy, a missing tool or an unproven output a pass. */

const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('../helpers');
const S = require('../../src/smokescript');

const call = (content, p = 'smoke.sh', name = 'write_file') => ({ name, input: { path: p, content } });
const ON = { _smokeScript: true };

module.exports = async function () {
  await test('SMOKE SCRIPT: on for local models where bash is the shell, and LAIN_SMOKESCRIPT overrides', () => {
    const had = process.env.LAIN_SMOKESCRIPT; delete process.env.LAIN_SMOKESCRIPT;
    try {
      assert.strictEqual(S.on({ locality: 'local' }), process.platform !== 'win32');
      assert.strictEqual(S.on({ locality: 'cloud' }), false);
      process.env.LAIN_SMOKESCRIPT = 'off'; assert.strictEqual(S.on({ locality: 'local' }), false);
      process.env.LAIN_SMOKESCRIPT = 'on'; assert.strictEqual(S.on({ locality: 'cloud' }), true);
    } finally { if (had === undefined) delete process.env.LAIN_SMOKESCRIPT; else process.env.LAIN_SMOKESCRIPT = had; }
  });

  await test('SMOKE SCRIPT: the note comes only when a smoke script is asked for', () => {
    for (const t of ['write one bash script, smoke.sh, that runs these', 'make me a smoke test', 'create a shell smoke script']) assert.ok(S.note(t), t);
    for (const t of ['status', 'the smoke test failed, why?', 'fix the outdated smoke test', 'smoke comes out of my pc']) assert.strictEqual(S.note(t), '', t);
  });

  await test('SMOKE SCRIPT: only a list of checks is expanded', () => {
    const c = call('```\nname | command | expected | show\nsum | expr 1 + 1 | 2 |\npipe | echo a | tr a b | b |\nshort | echo hi | hi\n```');
    assert.strictEqual(S.expand(ON, c), 3);
    assert.match(c.input.content, /^#!\/bin\/bash/); assert.match(c.input.content, /^short \| echo hi \| hi \|$/m); assert.match(c.expanded, /3 checks/);
    const real = '#!/bin/bash\nif [ -f a ]; then echo ok; fi\ncat x | grep y | wc -l\n';
    for (const x of [call(real), call('sum | expr 1 | 1 |', 'notes.sh'), call('sum | expr 1 | 1 |', 'smoke.sh', 'edit_file'), call('')]) { const before = JSON.stringify(x); assert.strictEqual(S.expand(ON, x), 0); assert.strictEqual(JSON.stringify(x), before); }
    assert.strictEqual(S.expand({}, call('sum | expr 1 | 1 |')), 0);
  });

  if (process.platform !== 'linux') return;
  await test('SMOKE SCRIPT: every status is honest, the real output is shown, and it ends with a failure code', () => {
    const c = call(['good | echo "a|b" | a|b |'.replace('| a|b |', '| a |'), 'wrong | echo cat | dog |', 'silent | test -d / | | ls -ld /', 'fake | echo ok | ok | dummy', 'gone | no-such-tool-x --version | 1 |',
      'asks | read -p "ok? " a && echo got | got |', 'hidden | bash -c "echo broken-7 >&2; exit 3" | fine |', 'no text | echo something | |'].join('\n'));
    assert.strictEqual(S.expand(ON, c), 8);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lain-smoke-')); const f = path.join(dir, 'smoke.sh');
    try {
      fs.writeFileSync(f, c.input.content); const r = cp.spawnSync('bash', [f], { encoding: 'utf8', timeout: 30000 });
      const got = Object.fromEntries([...r.stdout.matchAll(/^== (.+)\nCommand: .*\nStatus: (.+)$/gm)].map((m) => [m[1], m[2]]));
      assert.deepStrictEqual(got, { good: 'PASS', wrong: 'FAIL', silent: 'NO OUTPUT', fake: 'DUMMY', gone: 'NOT RUN', asks: 'FAIL', hidden: 'FAIL', 'no text': 'FAIL' });
      assert.match(r.stdout, /broken-7/); assert.match(r.stdout, /Evidence from: ls -ld \/\n {4}d/); assert.match(r.stdout, /Not proven:.*\[wrong\]/); assert.strictEqual(r.status, 1);
      fs.writeFileSync(f, S.script(['sum | expr 1 + 1 | 2 |'])); const ok = cp.spawnSync('bash', [f], { encoding: 'utf8', timeout: 30000 });
      assert.match(ok.stdout, /Everything is proven/); assert.strictEqual(ok.status, 0);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
};
