'use strict';

/**
 * EXTERNAL SESSION IMPORT — Pi and Claude Code join Codex/OpenCode as runtimes
 * whose sessions LAIN can list and continue from (read-only import into a new
 * LAIN session; the original stays untouched in its own runtime).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');

const ext = require('../../src/externalsessions');

function piFile(dir, name, lines) {
  fs.mkdirSync(path.join(dir, 'proj'), { recursive: true });
  const p = path.join(dir, 'proj', name);
  fs.writeFileSync(p, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return p;
}

module.exports = async function () {
  await test('IMPORT PI: transcript keeps USER/PI text, thinking and system drop out, tool results note', () => {
    const text = [
      { type: 'session', id: 'abc', cwd: '/work/proj' },
      { type: 'message', message: { role: 'system', content: 'sysprompt' } },
      { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'fix the bug' }] } },
      { type: 'message', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Found it.' }] } },
      { type: 'message', message: { role: 'toolResult', content: [{ type: 'text', text: 'test output ok' }] } },
    ].map((l) => JSON.stringify(l)).join('\n');
    const p = ext.parsePiTranscript(text);
    assert.strictEqual(p.cwd, '/work/proj');
    assert.strictEqual(p.turns, 1);
    assert.deepStrictEqual(p.lines, ['USER: fix the bug', 'PI: Found it.', 'NOTE: tool result: test output ok']);
  });

  await test('IMPORT CLAUDE: user/assistant text kept, meta skipped, tools as notes', () => {
    const text = [
      { type: 'user', message: { role: 'user', content: 'hello there' }, cwd: '/work/x', isMeta: false },
      { type: 'user', message: { role: 'user', content: '<local-command-caveat>noise</local-command-caveat>' }, isMeta: true },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Hi!' }, { type: 'tool_use', name: 'Bash', input: {} }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: [{ type: 'text', text: 'ran fine' }] }] } },
    ].map((l) => JSON.stringify(l)).join('\n');
    const p = ext.parseClaudeTranscript(text);
    assert.strictEqual(p.cwd, '/work/x');
    assert.strictEqual(p.turns, 2);
    assert.match(p.lines[0], /^USER: hello there$/);
    assert.match(p.lines[1], /^CLAUDE: Hi!/);
    assert.match(p.lines[1], /tool call: Bash/);
    assert.match(p.lines[2], /tool result/);
    assert.ok(!p.lines.some((l) => l.includes('caveat')), 'meta/command noise is not imported as conversation');
  });

  await test('IMPORT PI END-TO-END: list shape + continueInLain seeds a LAIN session with origin', async () => {
    const dir = tmpdir('pi-sessions-');
    const name = '2026-12-02T07-19-04-383Z_01a2359f-07be-736b-a632-0d7b5f01551f.jsonl';
    const stem = name.replace(/\.jsonl$/, '');
    piFile(dir, name, [
      { type: 'session', id: '01a2359f-07be-736b-a632-0d7b5f01551f', cwd: '/work/pi-proj' },
      { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'set this up on polystrata' }] } },
      { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'Done — here is how.' }] } },
    ]);
    const prev = process.env.PI_CODING_AGENT_SESSION_DIR;
    process.env.PI_CODING_AGENT_SESSION_DIR = dir;
    try {
      const found = ext.piFiles();
      assert.strictEqual(found.length, 1);
      assert.strictEqual(found[0].stem, stem);
      assert.strictEqual(ext.findPiFile(stem).stem, stem);

      const { App } = require('../../src/app');
      const app = new App({ out: { write() {}, on() {}, columns: 100, rows: 30, isTTY: false }, interactive: false, cwd: tmpdir('pi-import-') });
      const r = await ext.continueInLain(app, { origin: `external:pi:${stem}` });
      assert.ok(r.ok, JSON.stringify(r));
      assert.strictEqual(r.origin, `external:pi:${stem}`);
      const { Session } = require('../../src/session');
      const s = Session.resume(r.session);
      assert.ok(s, 'the seeded session loads');
      assert.strictEqual(s.origin.runtime, 'pi');
      assert.match(String(s.messages[0].content), /Continued from a Pi session/);
      assert.match(String(s.messages[0].content), /set this up on polystrata/);
      assert.match(String(s.messages[0].content), /Done — here is how\./);
      // Resume-original names pi itself with the file path.
      const ro = ext.resumeOriginal(app, { origin: `external:pi:${stem}` });
      assert.ok(ro.ok && ro.command.startsWith('pi --session '), JSON.stringify(ro));
      assert.strictEqual(ro.cwd, '/work/pi-proj');
    } finally {
      if (prev === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR; else process.env.PI_CODING_AGENT_SESSION_DIR = prev;
    }
  });

  await test('IMPORT CLAUDE FILE RESOLVER: finds the session across project dirs', () => {
    const home = tmpdir('claude-home-');
    const proj = path.join(home, 'projects', '-work-x');
    fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(proj, 'sess-1.jsonl'), '{}\n');
    assert.strictEqual(ext.findClaudeFile([home], 'sess-1'), path.join(proj, 'sess-1.jsonl'));
    assert.strictEqual(ext.findClaudeFile([home], 'nope'), null);
    assert.strictEqual(ext.findClaudeFile([], 'sess-1'), null);
  });
};
