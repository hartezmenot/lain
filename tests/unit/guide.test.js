'use strict';

/** THE GUIDE — the client counts what a turn did; the real Rust supervisor decides; without one, nothing is said. */

const assert = require('assert');
const { test, tmpdir } = require('../helpers');

module.exports = async function () {
  const guide = require('../../src/guide');
  const supervisor = require('../../src/supervisor');
  let id = 0;
  const call = (name, args, isError = false) => { id += 1; return [{ role: 'assistant', tool_calls: [{ id: `c${id}`, name, arguments: JSON.stringify(args) }] }, { role: 'tool', tool_call_id: `c${id}`, content: 'x', isError }]; };
  const ses = (text, ...calls) => ({ id: 's', messages: [{ role: 'user', content: text }, ...calls.flat()] });

  await test('GUIDE FACTS: edits, the check after the last edit, repeats; the checklist itself is not progress', () => {
    const edit = () => call('edit_file', { path: 'a.js', old: 'a', new: 'b' });
    const run = (bad) => call('shell', { command: 'node --test tests/a.test.js' }, bad);
    const f = (...c) => guide.facts(ses('fix the crash', ...c));
    assert.deepStrictEqual([f().kind, f().calls, f().check], ['bugfix', 0, 'none']);
    assert.strictEqual(f(call('todo_write', { done: [1] })).calls, 0);
    assert.strictEqual(f(run(true), edit()).check, 'none', 'a check from before the edit says nothing about it');
    assert.strictEqual(f(edit(), run(true)).check, 'fail');
    assert.strictEqual(f(edit(), run(false)).check, 'pass');
    assert.strictEqual(f(edit(), call('shell', { command: 'npm test', background: true })).check, 'none', 'started is not passed');
    assert.strictEqual(f(call('edit_file', { path: 'a' }, true)).edits, 0, 'a refused edit changed nothing');
    assert.strictEqual(f(call('grep', { pattern: 'x' }, true), call('grep', { pattern: 'x' }, true)).repeats, 2);
    assert.strictEqual(f(run(true), edit(), run(true)).repeats, 1, 'the same check after an edit is not a repeat');
    const look = (content, command = 'node -e 1') => { const c = call('shell', { command }); c[1].content = content; return c; };
    assert.strictEqual(f(look('gear: 0 (0.86ms)'), look('gear: 0 (0.91ms)')).repeats, 2, 'a call that succeeds can loop too; timings do not count');
    assert.strictEqual(f(look('a'), look('b')).repeats, 0, 'a new result is progress');
    assert.strictEqual(f(look('a'), look('z', 'ls'), look('a')).repeats, 2, 'a detour does not hide it');
    assert.strictEqual(f(look('a'), edit(), look('a')).repeats, 0, 'looking again after an edit is fine');
    assert.strictEqual(f(look('a', 'x > out.txt'), look('a', 'x > out.txt')).repeats, 2, 'nor does writing the same file again');
    for (const [command, edits] of [['cat src/a.test.js', 0], ['npm test 2>&1', 0], ['grep x a > /dev/null', 0], ['echo hi > out.txt', 1], ["sed -i 's/a/b/' x.js", 1]]) {
      const got = f(call('bash', { command }));
      assert.strictEqual(got.edits, edits, command);
      assert.strictEqual(got.check === 'pass', command.startsWith('npm'), command);
    }
    const planning = ses('fix it'); require('../../src/execmode').set(planning, 'PLAN');
    assert.strictEqual(guide.facts(planning).plan_mode, true);
  });

  await test('GUIDE: off, or without a supervisor binary, there is no guidance and no error', async () => {
    const was = [process.env.LAIN_SUPERVISOR_GUIDE, process.env.LAIN_SUPERVISOR_BIN, process.env.LAIN_HOME];
    try {
      process.env.LAIN_SUPERVISOR_GUIDE = 'off';
      assert.strictEqual(await guide.next(ses('fix it')), null);
      process.env.LAIN_SUPERVISOR_GUIDE = 'on';
      process.env.LAIN_SUPERVISOR_BIN = '/nowhere/lain-supervisor'; process.env.LAIN_HOME = tmpdir('guide-none-');
      supervisor.invalidate();
      assert.strictEqual(await guide.next(ses('fix it')), null);
      assert.strictEqual(guide.section(null), '');
    } finally { restore(was); }
  });

  function restore([g, b, h]) {
    for (const [k, v] of [['LAIN_SUPERVISOR_GUIDE', g], ['LAIN_SUPERVISOR_BIN', b], ['LAIN_HOME', h]]) { if (v == null) delete process.env[k]; else process.env[k] = v; }
    supervisor.invalidate();
  }

  if (!supervisor.binary()) return;
  await test('GUIDE LIVE: the running supervisor takes a fix from reading to report, and its line reaches the prompt tail', async () => {
    const was = [process.env.LAIN_SUPERVISOR_GUIDE, process.env.LAIN_SUPERVISOR_BIN, process.env.LAIN_HOME];
    const home = tmpdir('guide-live-');
    try {
      process.env.LAIN_SUPERVISOR_GUIDE = 'on'; process.env.LAIN_HOME = home; supervisor.invalidate();
      const up = await supervisor.ensure();
      assert.ok(up.running, up.why);
      assert.strictEqual(up.endpoint.version, supervisor.PROTOCOL_VERSION, 'client and binary speak one version');
      const edit = call('edit_file', { path: 'a.js', old: 'a', new: 'b' });
      const bad = call('shell', { command: 'npm test' }, true); const good = call('shell', { command: 'npm test' });
      const seen = [];
      for (const s of [ses('fix the crash'), ses('fix the crash', edit), ses('fix the crash', edit, bad), ses('fix the crash', edit, bad, edit, good)]) seen.push((await guide.next(s)).phase);
      assert.deepStrictEqual(seen, ['READ', 'WRITE', 'FIX', 'REPORT']);
      const s = ses('rename foo everywhere', call('grep', { pattern: 'foo' }));
      const g = await guide.next(s);
      assert.match(require('../../src/simpleprompt').live(s, null, g), /^# Supervisor\nPLAN: .*todo_write/);
    } finally { try { await supervisor.shutdownIn(home); } finally { restore(was); } }
  });
};
