'use strict';

/** A RUNNING SHELL SPEAKS IN THE REAL TUI: the person's line and the model's turn both come before the job ends. */

const assert = require('assert');
const { test, runCli, tmpdir } = require('../helpers');

const ETX = String.fromCharCode(3);
const plain = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

module.exports = async function () {
  await test('WATCH LIVE: BROM is announced while the flash still runs, and its end is reported after', async () => {
    const r = await runCli([], {
      cwd: tmpdir('watch-'), env: { LAIN_FORCE_TUI: '1', COLUMNS: '100', LINES: '28' },
      stdinSteps: ['flash the phone\n', '', '', '', '', '', '', '', '', ETX, ETX], stepDelayMs: 1200,
      script: [
        { text: 'Starting it.', tool_calls: [{ name: 'shell', input: { command: 'sleep 2; echo BROM connected; sleep 5; echo flashed', description: 'flash', watch: [{ when: 'brom', say: 'BROM is in, do not unplug.' }] } }] },
        { text: 'It is running.' },
        { text: 'WOKE-WHILE-RUNNING' },
        { text: 'WOKE-AT-THE-END' },
      ],
      timeoutMs: 45000,
    });
    const out = plain(r.out);
    const at = (s) => out.indexOf(s);
    assert.ok(at('BROM is in, do not unplug.') > 0, out.slice(-1500));
    assert.ok(at('WOKE-WHILE-RUNNING') > 0, out.slice(-1500));
    assert.ok(at('WOKE-AT-THE-END') > at('WOKE-WHILE-RUNNING'), out.slice(-1500));
  });

  if (process.platform === 'linux') await test('USB LIVE: a phone command makes LAIN say what USB shows, with nothing from the model', async () => {
    const r = await runCli([], {
      cwd: tmpdir('usb-'), env: { LAIN_FORCE_TUI: '1', COLUMNS: '100', LINES: '28' },
      stdinSteps: ['is it in brom\n', '', '', '', ETX, ETX], stepDelayMs: 1200,
      script: [
        { text: 'Looking.', tool_calls: [{ name: 'shell', input: { command: 'echo 0e8d:0003; sleep 1' } }] },
        { text: 'Looked.' },
      ],
      timeoutMs: 45000,
    });
    assert.match(plain(r.out), /Waiting for the phone\. Nothing on USB yet|Phone is (?:in|on|switched) /, plain(r.out).slice(-1500));
  });

  await test('MONITOR LIVE: an ordinary foreground command shows its lines while it runs, with nothing from the model', async () => {
    const r = await runCli([], {
      cwd: tmpdir('mon-'), env: { LAIN_FORCE_TUI: '1', COLUMNS: '100', LINES: '28' },
      stdinSteps: ['deploy it\n', '', '', '', '', '', '', '', '', '', ETX, ETX], stepDelayMs: 1200,
      script: [
        { text: 'Deploying.', tool_calls: [{ name: 'shell', input: { command: 'printf "upload %s\\n" done; sleep 8', description: 'deploy' } }] },
        { text: 'AFTER-THE-COMMAND' },
      ],
      timeoutMs: 45000,
    });
    const out = plain(r.out);
    assert.ok(out.indexOf('upload done') > 0, out.slice(-1500));
    assert.ok(out.indexOf('AFTER-THE-COMMAND') > out.indexOf('upload done'), out.slice(-1500));
    assert.match(out, /(?:deploy|printf[^\n]*): upload done/, out.slice(-1500));
  });
};
