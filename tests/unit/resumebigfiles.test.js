'use strict';

/** RESUMING A SESSION THAT WROTE HUGE FILES must not read them (src/ui/panes.js changedFiles). */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');
const panes = require('../../src/ui/panes');
const { MAX_FILE_BYTES } = require('../../src/checkpoint');

module.exports = async function () {
  await test('RESUME: a file past the snapshot limit is listed as changed without being read; small files keep their diff', () => {
    const cwd = tmpdir('bigfiles-');
    const at = (n) => path.join(cwd, n);
    fs.writeFileSync(at('model.gguf'), ''); fs.truncateSync(at('model.gguf'), MAX_FILE_BYTES + 1);
    fs.writeFileSync(at('grown.log'), ''); fs.truncateSync(at('grown.log'), MAX_FILE_BYTES + 1);
    fs.writeFileSync(at('a.js'), 'one\ntwo\n');
    const checkpoints = { entries: [{ id: 'c1', files: [
      { path: at('model.gguf'), existed: false, bytes: null },
      { path: at('grown.log'), existed: true, bytes: Buffer.from('start\n') },
      { path: at('a.js'), existed: true, bytes: Buffer.from('one\n') },
    ] }] };
    const read = []; const real = fs.readFileSync;
    fs.readFileSync = (f, ...a) => { read.push(path.basename(String(f))); return real(f, ...a); };
    let rows;
    try { rows = panes.changedFiles({ checkpoints, cwd }); } finally { fs.readFileSync = real; }
    assert.ok(!read.includes('model.gguf') && !read.includes('grown.log'), read.join(', '));
    assert.deepStrictEqual(rows.map((r) => [r.rel, r.kind, r.added, r.removed]), [['a.js', 'modified', 1, 0], ['grown.log', 'modified', 0, 0], ['model.gguf', 'added', 0, 0]]);
    assert.match(panes.diffView({ checkpoints, cwd }).join('\n'), /no line-level diff was captured/);
  });
};
