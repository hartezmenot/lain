'use strict';

/** PEEK AND THE LOCKED PLAN: a small-window model sees the matching function, not the file, and plans before it edits. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { test, tmpdir } = require('../helpers');
const peek = require('../../src/peek');
const planlock = require('../../src/planlock');
const tools = require('../../src/tools');

function project() {
  const root = tmpdir('lain-peek-');
  const write = (rel, body) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); };
  write('src/draw.rs', ['pub struct Lane {', '    waves: Vec<f32>,', '}', '', 'impl Lane {', '    pub fn draw_waveform(', '        &self,', '        gain: f32,', '    ) -> usize {',
    '        self.waves.iter().map(|w| w * gain).count()', '    }', '', '    fn other(&self) {}', '}'].join('\n'));
  write('src/calc.py', ['def scientific(x):', '    y = x ** 2', '', '    return y', '', 'def simple(a, b):', '    return a + b', ''].join('\n'));
  write('src/app.js', ["const { draw } = require('./draw');", 'function start() {', '  return simple(1, 2);', '}', ''].join('\n'));
  write('src/big.js', ['function first() {', ...Array.from({ length: 300 }, (_, i) => `  const v${i} = ${i};`), '  return needle();', '}', 'function last() { return 1; }'].join('\n'));
  write('data.txt', Array.from({ length: 400 }, (_, i) => `row ${i}`).join('\n'));
  return root;
}

const session = (root, messages = []) => ({ cwd: root, _peek: true, messages });
const said = (content, tool_calls) => ({ role: 'assistant', content, ...(tool_calls ? { tool_calls } : {}) });

module.exports = async function () {
  await test('PEEK: a name gives its whole block, in Rust, Python and JS, and one line per other user', () => {
    const root = project();
    const rs = peek.peek(root, 'draw_waveform').text;
    assert.match(rs, /src\/draw\.rs:6-11 {2}draw_waveform/);
    assert.ok(!/fn other/.test(rs), 'only the matching function');
    const py = peek.peek(root, 'simple').text;
    assert.match(py, /src\/calc\.py:6-7 {2}simple/);
    assert.ok(!/scientific/.test(py));
    assert.match(py, /src\/app\.js:2-4 {2}start/, 'and who calls it');
  });

  await test('PEEK: a word the code does not use finds the one it does', () => {
    const root = project();
    const r = peek.peek(root, 'soundwave').text;
    assert.match(r, /"soundwave" is not in \d+ file/);
    assert.match(r, /soundwave -> waveform/);
    assert.match(r, /fn draw_waveform/);
    assert.match(peek.peek(root, 'scientifc').text, /scientifc -> scientific/, 'a misspelling too');
    assert.match(peek.peek(root, 'zzqqxx').text, /Nothing close/);
  });

  await test('PEEK: several words find the function whose comment says them, not the biggest file', () => {
    const root = project();
    fs.writeFileSync(path.join(root, 'src/time.js'), ['/** 00:23 - a countdown a person can watch. */', 'function mmss(ms) {', '  return ms;', '}'].join('\n'));
    fs.writeFileSync(path.join(root, 'src/huge.js'), ['function everything() {', ...Array.from({ length: 400 }, (_, i) => `  row(${i}); wait(${i}); live();`), '}'].join('\n'));
    assert.match(peek.peek(root, 'live row countdown wait').text, /\n\nsrc\/time\.js:1-4 {2}mmss/, 'first');
  });

  await test('PEEK: a long function is cut to its first line and the match', () => {
    const r = peek.peek(project(), 'needle').text;
    assert.match(r, /function first\(\)/);
    assert.match(r, /lines \d+-\d+ hidden/);
    assert.match(r, /return needle\(\)/);
    assert.ok(r.length < 2000, `${r.length} chars`);
  });

  await test('PEEK: a file path gives its outline', () => {
    assert.match(peek.peek(project(), 'x', { path: 'nowhere' }).text, /no such path: nowhere/);
    assert.match(peek.peek(project(), 'src/calc.py').text, /1-4\s+scientific[\s\S]*6-7\s+simple/);
  });

  await test('PEEK: a whole read of a large file is its outline, small and ranged reads are untouched', () => {
    const root = project(); const s = session(root);
    const read = (input) => peek.narrow(s, { name: 'read_file', input }, { cwd: root });
    assert.match(read({ path: 'src/big.js' }).output, /too many to read whole[\s\S]*first/);
    assert.strictEqual(read({ path: 'src/calc.py' }), null);
    assert.strictEqual(read({ path: 'src/big.js', offset: 10, limit: 40 }), null);
    assert.match(read({ path: 'data.txt' }).output, /row 0[\s\S]*continue with offset 251/);
    assert.strictEqual(peek.narrow({ cwd: root }, { name: 'read_file', input: { path: 'src/big.js' } }, { cwd: root }), null, 'off: nothing changes');
  });

  await test('PEEK: offered to a local model only, unless LAIN_PEEK says otherwise', () => {
    const was = process.env.LAIN_PEEK; delete process.env.LAIN_PEEK;
    try {
      assert.strictEqual(peek.on({ locality: 'local' }), true);
      assert.strictEqual(peek.on({ locality: 'runtime' }), false);
      process.env.LAIN_PEEK = 'on'; assert.strictEqual(peek.on({}), true);
      process.env.LAIN_PEEK = 'off'; assert.strictEqual(peek.on({ locality: 'local' }), false);
    } finally { if (was === undefined) delete process.env.LAIN_PEEK; else process.env.LAIN_PEEK = was; }
    const root = project(); process.env.LAIN_PEEK = 'on';
    try {
      assert.strictEqual(peek.small(root), true);
      assert.strictEqual(peek.decide({ cwd: root }, {}), false, 'a project that fits is read, not peeked');
      fs.writeFileSync(path.join(root, 'huge.js'), 'x();\n'.repeat(4000));
      assert.strictEqual(peek.decide({ cwd: root }, {}), true);
    } finally { if (was === undefined) delete process.env.LAIN_PEEK; else process.env.LAIN_PEEK = was; }
    const names = (s) => tools.schemas(null, { session: s }).map((x) => x.name);
    assert.ok(names(session('/tmp')).includes('peek'));
    assert.ok(!names({ cwd: '/tmp', messages: [] }).includes('peek'));
  });

  await test('PLAN LOCK: files and check are read from the model\'s own plan', () => {
    const p = planlock.parse('Found it.\n\n**Plan:**\n- `src/a.js:10-20` - call b.js instead\n- web/new.css - add it\nCheck: `npm test`\n');
    assert.deepStrictEqual(p, { files: ['src/a.js', 'web/new.css'], check: 'npm test' });
    assert.strictEqual(planlock.parse('I plan to look at src/a.js'), null);
    assert.deepStrictEqual(planlock.parse('Plan:\n- web/panels/ - reorganize').files, ['web/panels/'], 'a folder is a place too');
    assert.strictEqual(planlock.parse('Plan: look around and/or fix it'), null, 'a plan names a place');
  });

  await test('PLAN LOCK: edits are locked while reading; the written plan unlocks every file', async () => {
    const root = project(); const s = session(root, [{ role: 'user', content: 'fix' }, said('Reading.')]);
    const edit = { path: 'src/app.js', old: 'simple(1, 2)', new: 'simple(2, 2)' }; const ctx = { cwd: root, session: s };
    const r = await tools.execute('edit_file', edit, ctx);
    assert.ok(r.isError && /^NO PLAN YET/.test(r.output), r.output);
    assert.match(fs.readFileSync(path.join(root, 'src/app.js'), 'utf8'), /simple\(1, 2\)/);
    assert.strictEqual(planlock.refuse(s, 'read_file'), '', 'reading is never locked');
    s.messages.push(said('Plan:\n- src/calc.py:1-4 - cube\nCheck: none'));
    assert.ok(!/NO PLAN YET/.test((await tools.execute('edit_file', edit, ctx)).output), 'also a file the plan does not name');
    s.messages.push({ role: 'user', content: 'ok' }); assert.strictEqual(planlock.refuse(s, 'edit_file'), '', 'the next turn may carry it out');
    s.messages.push({ role: 'user', content: 'something else' }); assert.match(planlock.refuse(s, 'edit_file'), /NO PLAN YET/, 'a later request needs its own');
    assert.strictEqual(planlock.refuse({ ...s, _peek: false }, 'edit_file'), '', 'off: nothing changes');
  });

  await test('PLAN LOCK: it stops once at most, and work that has started is never locked', () => {
    const call = (id, name) => said('', [{ id, name, arguments: '{}' }]);
    const result = (id, content, isError) => ({ role: 'tool', tool_call_id: id, content, isError });
    const ask = (...m) => planlock.refuse(session('/tmp', [{ role: 'user', content: 'fix' }, ...m]), 'edit_file');
    const stop = ask(); assert.match(stop, /NO PLAN YET/);
    assert.match(ask(call('p', 'peek'), result('p', 'code')), /NO PLAN YET/, 'still reading');
    assert.match(ask(call('x', 'edit_file'), result('x', stop, true)), /NO PLAN YET/, 'a second edit in the same step');
    assert.strictEqual(ask(call('x', 'edit_file'), result('x', stop, true), call('y', 'edit_file')), '', 'sent again without a plan');
    assert.strictEqual(ask(call('e', 'edit_file'), result('e', 'ok')), '', 'an edit landed');
    assert.strictEqual(ask(call('c', 'shell'), result('c', 'failed', true)), '', 'a test failed');
  });

  await test('PLAN LOCK: stopping without the planned check, or with a cause that names no code, is sent back', () => {
    const root = project(); const user = { role: 'user', content: 'fix' };
    const edit = said('Plan:\n- src/calc.py:2 - cube\nCheck: npm test', [{ id: 'e', name: 'edit_file', arguments: '{}' }]);
    const done = { role: 'tool', tool_call_id: 'e', content: 'ok' };
    assert.match(planlock.unfinished(session(root, [user, edit, done]), 'Done', root), /planned check has not run.*npm test/s);
    const ran = [said('', [{ id: 'c', name: 'shell', arguments: '{}' }]), { role: 'tool', tool_call_id: 'c', content: 'ok' }];
    assert.strictEqual(planlock.unfinished(session(root, [user, edit, done, ...ran]), 'Done', root), '');
    const bare = session(root, [user]);
    assert.match(planlock.unfinished(bare, 'Issue: x\nWrong: likely a missing state check\nFix: audit it', root), /names no real code/);
    assert.match(planlock.unfinished(bare, 'Wrong: src/calc.py:999 is wrong', root), /names no real code/, 'a line that does not exist');
    assert.strictEqual(planlock.unfinished(bare, 'Wrong: squares, see src/calc.py:2\nFix: cube it', root), '');
    assert.match(planlock.unfinished(bare, 'Wrong: not found yet', root), /keep looking/, 'nothing was searched');
    assert.match(planlock.unfinished(bare, 'Wrong: Not confirmed yet, I haven’t read enough. src/calc.py:2 draws it', root), /keep looking/, 'a citation does not cover a dodge');
    const looked = session(root, [user, said('', Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, name: 'peek', arguments: '{}' })))]);
    assert.strictEqual(planlock.unfinished(looked, 'Wrong: not found yet, looked in src', root), '');
    assert.match(planlock.unfinished(bare, 'Done: Not fixed yet; the formatter is the likely cause.\nChanged: nothing', root), /Continue now/);
    assert.strictEqual(planlock.unfinished(bare, 'Done: fixed the countdown, it no longer shows 02:135.', root), '');
    assert.strictEqual(planlock.unfinished(bare, 'Nothing is wrong here.', root), '');
  });
};
