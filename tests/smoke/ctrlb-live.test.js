'use strict';

/** CTRL+B IN THE REAL TUI: it moves the running command to the background, under an open menu too, and is never silent. */

const assert = require('assert');
const { test, runCli, tmpdir } = require('../helpers');

const ETX = String.fromCharCode(3);
const CTRL_B = String.fromCharCode(2);
const plain = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const run = (steps, script) => runCli([], {
  cwd: tmpdir('ctrlb-'), configDir: tmpdir('ctrlb-home-'), env: { LAIN_FORCE_TUI: '1', COLUMNS: '110', LINES: '30' },
  stdinSteps: steps, stepDelayMs: 900, timeoutMs: 40000, script,
}).then((r) => plain(r.out));
const slow = [{ tool_calls: [{ name: 'shell', input: { command: 'sleep 7; echo SLOW-OUT' } }] }, { text: 'WENT-ON' }, { text: 'RESULT-SEEN' }];

module.exports = async function () {
  for (const [what, typed] of [['an empty box', ''], ['the command menu open', '/st']]) {
    await test(`CTRL+B LIVE: with ${what}, the command moves and its result comes back`, async () => {
      const out = await run(['', '', 'go\r', '', typed, CTRL_B, '', '', '', '', '', '', '', ETX, ETX, ETX], slow);
      assert.match(out, /Background #\d+ · sleep 7/, out.slice(-900));
      assert.match(out, /WENT-ON/, out.slice(-900));
      assert.match(out, /RESULT-SEEN/, out.slice(-900));
    });
  }

  await test('CTRL+B: nothing to move is said during a turn; otherwise it stays the caret key', () => {
    const op = require('../../src/ui/operation'); const saved = op.say; const said = [];
    const press = (abort, line) => require('../../src/ui/keys').handleKey({ enabled: true, screen: { geometry: () => ({}) }, refresh() {}, app: { abort, input: { line } } }, 'ctrl-b');
    op.say = (app, text) => said.push(text);
    try {
      assert.strictEqual(press(new AbortController(), ''), true);
      assert.deepStrictEqual(said, ['No running command to move to the background']);
      assert.strictEqual(press(new AbortController(), 'a draft'), false);
      assert.strictEqual(press(null, ''), false);
      assert.strictEqual(said.length, 1);
    } finally { op.say = saved; }
  });
};
