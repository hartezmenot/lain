'use strict';

/** SENDING A PROMPT IN A PROJECT WITH HUGE UNTRACKED FILES must not read them (src/gitsense.js review). */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { test, tmpdir } = require('../helpers');
const gitsense = require('../../src/gitsense');

module.exports = async function () {
  await test('GIT: untracked and huge files are listed without being read; a small rewrite is still seen', async () => {
    const dir = tmpdir('gitbig-');
    const at = (n) => path.join(dir, n);
    const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, stdio: 'ignore' });
    const body = (w) => Array.from({ length: 40 }, (_, i) => `${w} ${i}`).join('\n') + '\n';
    git('init');
    fs.writeFileSync(at('a.txt'), body('old')); fs.writeFileSync(at('log.txt'), 'one\n');
    git('add', '.'); git('commit', '-m', 'x');
    fs.writeFileSync(at('a.txt'), body('new'));
    fs.truncateSync(at('log.txt'), 5 * 1024 * 1024);
    fs.writeFileSync(at('model.gguf'), ''); fs.truncateSync(at('model.gguf'), 5 * 1024 * 1024);
    fs.writeFileSync(at('note.txt'), 'hi\n');
    const read = []; const real = fs.readFileSync;
    fs.readFileSync = (f, ...a) => { read.push(path.basename(String(f))); return real(f, ...a); };
    let r;
    try { r = await gitsense.review(dir, {}); } finally { fs.readFileSync = real; }
    assert.deepStrictEqual(read.filter((f) => ['a.txt', 'log.txt', 'model.gguf', 'note.txt'].includes(f)), ['a.txt']);
    assert.deepStrictEqual(r.files.map((f) => f.file).sort(), ['a.txt', 'log.txt', 'model.gguf', 'note.txt']);
    assert.strictEqual(r.files.find((f) => f.file === 'a.txt').rewrite, true);
  });
};
