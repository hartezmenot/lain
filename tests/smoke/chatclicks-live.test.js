'use strict';

/** THE CHAT IN THE REAL TUI: open a long request, reuse it, jump to the end, and go back to a prompt with Esc Esc. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, runCli, tmpdir } = require('../helpers');

const ESC = String.fromCharCode(27);
const plain = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const env = { LAIN_FORCE_TUI: '1', COLUMNS: '100', LINES: '30' };
const mouse = (b, x, y) => `${ESC}[<${b};${x};${y}M${ESC}[<${b};${x};${y}m`;
/** The rows of each frame, by the row number each was written at. */
const frames = (out) => String(out).split(ESC + '[?25l').slice(1).map((f) => {
  const rows = []; const parts = f.split(/\x1b\[(\d+);\d+H/);
  for (let i = 1; i < parts.length; i += 2) rows[Number(parts[i])] = plain(parts[i + 1]).trimEnd();
  return Array.from(rows, (r) => r || '').join('\n');
});

module.exports = async function () {
  await test('CHAT LIVE: a long request opens on a click and goes back on the input with a right click', async () => {
    const said = Array.from({ length: 70 }, (_, i) => `word${i}`).join(' ');
    const r = await runCli([], { cwd: tmpdir('chat-'), env, script: [{ text: 'ANSWERED' }], stepDelayMs: 1000, timeoutMs: 40000,
      stdinSteps: ['', said + '\r', '', '', mouse(0, 20, 4), '', mouse(2, 20, 4), '', ''] });
    const all = frames(r.out);
    const closed = all.findIndex((f) => /ANSWERED/.test(f) && /show all/.test(f));
    assert.ok(closed >= 0, all[all.length - 1]);
    assert.ok(!/word69/.test(all[closed]), 'closed: the end waits for a click');
    const open = all.findIndex((f, i) => i > closed && /show less/.test(f) && /word69/.test(f));
    assert.ok(open > closed, all[all.length - 1]);
    assert.ok(all.slice(open).some((f) => (f.match(/word5\b/g) || []).length === 2), 'on the input as well:\n' + all[all.length - 1]);
  });

  await test('CHAT LIVE: Esc Esc, a prompt, Enter: the file and the chat are back where they were', async () => {
    const cwd = tmpdir('chat-'); fs.writeFileSync(path.join(cwd, 'a.txt'), 'before\n');
    const long = Array.from({ length: 60 }, (_, i) => `- line ${i}`).join('\n');
    const r = await runCli([], { cwd, env, stepDelayMs: 1000, timeoutMs: 60000,
      script: [{ tool_calls: [{ name: 'edit_file', input: { path: 'a.txt', old: 'before', new: 'after' } }] }, { text: long }, { text: long }, { text: long }],
      stdinSteps: ['', 'change the word in a.txt\r', '', '', '', `${ESC}[<64;20;10M`.repeat(6), '', mouse(0, 50, 25), '', ESC, '', '', ESC + ESC, '', '\r', '', '\r', '', ''] });
    const all = frames(r.out);
    const up = all.findIndex((f) => /Jump to latest/.test(f));
    assert.ok(up >= 0, 'scrolled up, the way down is offered:\n' + all[all.length - 1]);
    assert.ok(all.slice(up).some((f) => /Rewind {3}1 prompt/.test(f)), all[all.length - 1]);
    assert.ok(all.slice(up).some((f) => /Restore code and conversation — 1 file/.test(f)), all[all.length - 1]);
    assert.match(all.slice(up).join('\n'), /1 file put back/);
    assert.strictEqual(fs.readFileSync(path.join(cwd, 'a.txt'), 'utf8'), 'before\n');
    const row = all[up].split('\n').findIndex((l) => /Jump to latest/.test(l));
    assert.strictEqual(row, 25, 'the row this test clicks');
    assert.ok(all.slice(up + 1).some((f) => /line 59/.test(f) && !/Jump to latest/.test(f)), 'the click went to the end');
  });
};
