'use strict';

/** A PROJECT FOLDER THAT MOVED (src/foldermoved.js): its sessions, memory and undo open in the new folder. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');
const moved = require('../../src/foldermoved');
const config = require('../../src/config');
const memdir = require('../../src/memdir');
const { Session } = require('../../src/session');
const { Checkpoints } = require('../../src/checkpoint');
const sessionIndex = require('../../src/sessionindex');

const mapFile = () => path.join(config.configDir(), 'moved.json');

const from = path.join(tmpdir('moved-old-'), 'app');
const to = path.join(tmpdir('moved-new-'), 'app');
fs.mkdirSync(from); fs.mkdirSync(to);

test('MOVED: a session of the old folder resumes and is listed in the new one, and its file is not touched', () => {
  const s = new Session({ cwd: from });
  s.messages.push({ role: 'user', content: 'hello from the old folder' });
  s.turns.push({ userInput: 'hello from the old folder', text: 'hi' });
  s.save();
  const f = path.join(config.sessionsDir(), `${s.id}.json`);
  const before = fs.readFileSync(f, 'utf8');
  assert.ok(sessionIndex.summaries({ cwd: from }).some((r) => r.id === s.id));
  assert.ok(!sessionIndex.summaries({ cwd: to }).some((r) => r.id === s.id), 'not there before the move is recorded');

  assert.strictEqual(moved.record(from, to).ok, true);
  const row = sessionIndex.summaries({ cwd: to }).find((r) => r.id === s.id);
  assert.ok(row && row.here, 'listed in the new folder, also from the remembered card');
  assert.strictEqual(row.cwd, to);
  assert.strictEqual(Session.resume(s.id).cwd, to);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), before);
});

test('MOVED: only the folder and what is inside it, not a folder whose name starts the same', () => {
  assert.strictEqual(moved.current(path.join(from, 'src', 'a.js')), path.join(to, 'src', 'a.js'));
  assert.strictEqual(moved.current(`${from}-base`), `${from}-base`);
  assert.strictEqual(moved.current(to), to);
  assert.strictEqual(moved.current(undefined), undefined);
});

test('MOVED: undo of an edit made in the old folder restores the file in the new one', () => {
  const c = new Checkpoints('moved-undo', from);
  const d = path.join(c.dir(), 'c1'); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, '0.blob'), 'before');
  fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ id: 'c1', files: [{ path: path.join(from, 'a.txt'), existed: true, blob: '0.blob' }] }));
  c.load();
  assert.strictEqual(c.entries[0].files[0].path, path.join(to, 'a.txt'));
});

test('MOVED: memory is shared, and starting in the old folder goes to the new one', () => {
  const a = path.join(tmpdir('moved-mem-'), 'one'); const b = path.join(tmpdir('moved-mem-'), 'two');
  fs.mkdirSync(a); fs.mkdirSync(b);
  fs.mkdirSync(memdir.dir(a), { recursive: true });
  fs.writeFileSync(path.join(memdir.dir(a), 'fact.md'), 'one fact');
  assert.strictEqual(moved.record(a, b).memory, 'shared');
  assert.strictEqual(memdir.list(b).length, 1);
  const was = process.cwd();
  try { process.chdir(a); moved.enter(); assert.strictEqual(fs.realpathSync(process.cwd()), fs.realpathSync(b)); } finally { process.chdir(was); }
});

test('MOVED: refused when the new folder is missing, inside the old one, or the way back', () => {
  assert.strictEqual(moved.record(from, path.join(to, 'missing')).ok, false);
  const inner = path.join(from, 'inner'); fs.mkdirSync(inner);
  assert.strictEqual(moved.record(from, inner).ok, false);
  assert.strictEqual(moved.record(to, from).ok, false);
});
test('MOVED: (the record is removed for the next file)', () => { fs.rmSync(mapFile(), { force: true }); assert.strictEqual(moved.current(from), from); });
