'use strict';

/** THE READ-AHEAD OF A COLD START (src/warmstart.js, bin/lain-launch.js). */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const W = require('../../src/warmstart');

function app() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lain-warm-')));
  fs.mkdirSync(path.join(root, 'src')); fs.mkdirSync(path.join(root, 'bin'));
  for (const f of ['a', 'b', 'c']) fs.writeFileSync(path.join(root, 'src', `${f}.js`), `// ${f}`);
  return { root, file: path.join(root, 'home', 'cache', 'start-files.json'), at: (f) => path.join(root, 'src', f) };
}

test('a start is remembered, and the next one reads those files ahead', async () => {
  const { root, file, at } = app();
  assert.equal(await W.readAhead(root, { file }), 0, 'the first start has no list');
  assert.equal(W.remember(root, { file, loaded: [at('a.js'), at('b.js'), '/somewhere/else.js'] }), true);
  assert.deepEqual(W.list(file).sort(), [path.join('src', 'a.js'), path.join('src', 'b.js')]);
  assert.equal(await W.readAhead(root, { file }), 2);
  assert.equal(process.env.UV_THREADPOOL_SIZE, undefined, 'the pool size is not handed to the program');
});

test('the list is rewritten only for something new, and forgets deleted files', () => {
  const { root, file, at } = app();
  W.remember(root, { file, loaded: [at('a.js'), at('b.js')] });
  assert.equal(W.remember(root, { file, loaded: [at('a.js')] }), false);
  fs.unlinkSync(at('b.js'));
  assert.equal(W.remember(root, { file, loaded: [at('c.js')] }), true);
  assert.deepEqual(W.list(file).sort(), [path.join('src', 'a.js'), path.join('src', 'c.js')]);
});

test('a broken list, or one that leads out of the app, reads nothing', async () => {
  const { root, file } = app();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{oops');
  assert.equal(await W.readAhead(root, { file }), 0);
  fs.writeFileSync(file, JSON.stringify(['../secret', '/etc/hostname', 7, null]));
  assert.equal(await W.readAhead(root, { file }), 0);
});

test('the launcher passes arguments and exit code through, with or without the read-ahead module', () => {
  const { root } = app();
  const target = path.join(root, 'bin', 'lain.js');
  fs.writeFileSync(target, 'process.stdout.write(process.argv[2] + (process.env.UV_THREADPOOL_SIZE || "-")); process.exit(7);');
  const env = { ...process.env, LAIN_CONFIG_DIR: path.join(root, 'home') };
  delete env.LAIN_INSTALL_ROOT; delete env.UV_THREADPOOL_SIZE;
  const run = () => spawnSync(process.execPath, [path.join(__dirname, '../../bin/lain-launch.js'), target, 'hi'], { env, encoding: 'utf8' });
  let r = run();
  assert.equal(r.stdout, 'hi-'); assert.equal(r.status, 7);
  fs.copyFileSync(path.join(__dirname, '../../src/warmstart.js'), path.join(root, 'src', 'warmstart.js'));
  W.remember(root, { file: path.join(root, 'home', 'cache', 'start-files.json'), loaded: [path.join(root, 'src', 'a.js')] });
  r = run();
  assert.equal(r.stdout, 'hi-'); assert.equal(r.status, 7);
});
