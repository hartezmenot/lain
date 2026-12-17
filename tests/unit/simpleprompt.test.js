'use strict';

/** SIMPLIFY S3 — one fixed system prompt, LAIN.md, the skills list; a live tail that is only the todo list. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');

module.exports = async function () {
  const sp = require('../../src/simpleprompt');
  const { App } = require('../../src/app');
  const out = { write() {}, on() {}, columns: 100, rows: 30, isTTY: false };

  await test('BASE: at most ~1,200 tokens, carries the report template (S12c), and no mode guidance, task state or tool-order rules', () => {
    const b = sp.base({ shell: 'PowerShell' });
    assert.ok(b.length / 4 <= 1200, `${Math.round(b.length / 4)} tokens`);
    assert.match(b, /Your final message is the report/);
    assert.match(b, /^Done: <one line>\nChanged: <files or "nothing">\nChecked: <what ran and the result, or "not checked">\nOpen: <anything left, or "nothing">$/m, 'the template, verbatim');
    assert.match(b, /plain question stays free-form/);
    for (const banned of [/Task state/i, /How to run/i, /How to test/i, /request_completion/, /task_contract/, /REQUEST:/, /MODE:/, /You must call .* before/i]) assert.ok(!banned.test(b), String(banned));
  });

  await test('RULES: LAIN.md from the project root and from .lain/ are both read; the person\'s global rules first', () => {
    const proj = tmpdir('sp-');
    const home = tmpdir('sp-home-');
    fs.writeFileSync(path.join(proj, 'LAIN.md'), 'Root rule: use tabs.');
    fs.mkdirSync(path.join(proj, '.lain'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.lain', 'LAIN.md'), 'Meta rule: no semicolons.');
    fs.mkdirSync(path.join(home, '.lain'), { recursive: true });
    fs.writeFileSync(path.join(home, '.lain', 'LAIN.md'), 'Global rule: be brief.');
    const was = process.env.LAIN_AGENTS_HOME;
    process.env.LAIN_AGENTS_HOME = home;
    try {
      const r = sp.rules(proj);
      assert.ok(r.indexOf('Global rule') < r.indexOf('Root rule') && r.indexOf('Root rule') < r.indexOf('Meta rule'), r);
    } finally { if (was == null) delete process.env.LAIN_AGENTS_HOME; else process.env.LAIN_AGENTS_HOME = was; }
  });

  await test('LIVE: nothing but the todo list; the stable half does not move between requests of a session', async () => {
    const app = new App({ out, interactive: false, cwd: tmpdir('sp-app-') });
    const a = sp.of(app, {});
    assert.strictEqual(a.live, '', 'no live tail without todos');
    await require('../../src/tools').execute('todo_write', { todos: [{ content: 'one', status: 'in_progress' }] }, { app, session: app.session });
    const b = sp.of(app, {});
    assert.strictEqual(b.stable, a.stable, 'the stable half is byte-identical');
    assert.strictEqual(b.live, '# Todo\n[>] one');
  });

  await test('LIVE: a turn that keeps calling tools with no checklist is told to write one — every model, mid-turn', () => {
    const turn = (n) => ({ role: 'assistant', tool_calls: Array.from({ length: n }, () => ({ function: { name: 'read_file' } })) });
    const says = (messages, extra = {}) => sp.live({ messages, ...extra });

    assert.strictEqual(says([{ role: 'user', content: 'go' }, turn(1)]), '', 'one call is not yet a pattern');
    assert.match(says([{ role: 'user', content: 'go' }, turn(2)]), /No checklist yet\. Call todo_write now/, 'the live half, not a hope');
    assert.match(says([{ role: 'user', content: 'go' }, turn(1), turn(1)]), /todo_write/, 'the count spans the turn, not one message');

    // A new request starts a new count.
    assert.strictEqual(says([turn(3), { role: 'user', content: 'next' }, turn(1)]), '');

    // A plan, or a real todo list, satisfies it — the nudge is not repeated over a checklist.
    assert.strictEqual(says([{ role: 'user' }, turn(2)], { plan: { steps: [{ text: 'one', status: 'active' }] } }), '');
    assert.strictEqual(says([{ role: 'user' }, turn(2)], { todos: [{ content: 'one', status: 'in_progress' }] }), '# Todo\n[>] one');

    // A FINISHED plan from the last task is history, not a checklist for this one.
    assert.match(says([{ role: 'user' }, turn(2)], {
      plan: { steps: [{ text: 'old', status: 'done' }] },
      todos: [{ content: 'old', status: 'completed' }],
    }), /No checklist yet\. Call todo_write now/, 'a done-only plan does not suppress the nudge');
  });

  await test('LIVE: a long read-only turn is told to stop re-reading and edit; an edit call silences it', () => {
    const reads = Array.from({ length: 12 }, () => ({ role: 'assistant', tool_calls: [{ function: { name: 'bash', arguments: '{"command":"sed -n 1,80p src/a.js"}' } }] }));
    const say = (calls) => sp.live({ messages: [{ role: 'user', content: 'fix it' }, ...calls], plan: { steps: [{ text: 'fix', status: 'active' }] }, todos: [{ content: 'fix', status: 'in_progress' }], _toolDialect: 'glm' });
    assert.match(say(reads), /12 tool calls this turn and no file edit yet[\s\S]*str_replace/, 'names the GLM edit tool');
    assert.ok(!/no file edit yet/.test(say(reads.concat([{ role: 'assistant', tool_calls: [{ function: { name: 'str_replace', arguments: '{}' } }] }]))), 'an edit call ends the nudge');

    const note = sp.live({ messages: [{ role: 'user' }, reads[0]], _toolDialect: 'glm' });
    assert.match(note, /Tool names in this session[\s\S]*`str_replace`[\s\S]*`bash`/, 'the prompt names the tools the model actually has');
  });
};
