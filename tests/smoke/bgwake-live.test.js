'use strict';

/** BACKGROUND WORK IN THE REAL TUI: the result starts the next turn with nobody typing. */

const assert = require('assert');
const { test, runCli, tmpdir } = require('../helpers');

const ETX = String.fromCharCode(3);
const tui = { LAIN_FORCE_TUI: '1', COLUMNS: '100', LINES: '28' };
const plain = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

module.exports = async function () {
  await test('BG LIVE: a run_background job that ends after the turn starts the next turn by itself', async () => {
    const r = await runCli([], {
      cwd: tmpdir('bgwake-'), env: tui,
      stdinSteps: ['start the slow check\n', '', '', '', '', '', ETX, ETX], stepDelayMs: 1200,
      script: [
        { text: 'Starting it.', tool_calls: [{ name: 'shell', input: { command: 'sleep 3; echo finished', background: true } }] },
        { text: 'It is running.' },
        { text: 'WOKE-BY-RESULT' },
      ],
      timeoutMs: 45000,
    });
    assert.match(plain(r.out), /WOKE-BY-RESULT/, plain(r.out).slice(-900));
  });

  await test('BG LIVE: /bg detaches a blocking command, and its end starts the next turn', async () => {
    const r = await runCli([], {
      cwd: tmpdir('bgwake-'), env: tui,
      stdinSteps: ['run the slow check\n', '/bg\n', '', '', '', '', '', '', ETX, ETX], stepDelayMs: 1200,
      script: [
        { text: 'Running it.', tool_calls: [{ name: 'shell', input: { command: 'sleep 5; echo finished' } }] },
        { text: 'CARRIED-ON' },
        { text: 'WOKE-BY-DETACHED' },
      ],
      timeoutMs: 45000,
    });
    const out = plain(r.out);
    assert.match(out, /CARRIED-ON/, out.slice(-900));
    assert.match(out, /WOKE-BY-DETACHED/, out.slice(-900));
  });
};
