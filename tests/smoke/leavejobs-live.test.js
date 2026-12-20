'use strict';

/** QUITTING THE REAL TUI WITH A SHELL RUNNING: it asks, the shell stays, and the next LAIN takes it back. */

const assert = require('assert');
const { test, runCli, tmpdir } = require('../helpers');

const ETX = String.fromCharCode(3);
const plain = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const env = { LAIN_FORCE_TUI: '1', COLUMNS: '110', LINES: '30' };
const script = (command) => [
  { tool_calls: [{ name: 'shell', input: { command, background: true, description: 'the slow job' } }] },
  { text: 'STARTED-IT' }, { text: 'SAW-THE-RESULT' }, { text: 'AND-AGAIN' },
];

module.exports = async function () {
  await test('LEAVE LIVE: Ctrl+C twice asks; "run in background" leaves it going and --resume reattaches it', async () => {
    const cwd = tmpdir('leave-'); const home = tmpdir('leave-home-');
    const first = await runCli([], { cwd, configDir: home, env, script: script('sleep 14; echo SLOW-JOB-OUTPUT'), stepDelayMs: 900, timeoutMs: 40000,
      stdinSteps: ['', '', 'start it\r', '', '', '', ETX, ETX, '', '\r', '', ''] });
    const a = plain(first.out);
    assert.match(a, /Run in background/, a.slice(-1500));
    assert.match(a, /Still running in the background: the slow job/, a.slice(-900));
    assert.doesNotMatch(a, /result rejoins when finished/, 'the line that piled up above the input');
    const id = /lain --resume (\S+)/.exec(a)[1];
    const second = await runCli(['--resume', id], { cwd, configDir: home, env, script: [{ text: 'SAW-THE-RESULT' }], stepDelayMs: 1200, timeoutMs: 60000,
      stdinSteps: [...new Array(14).fill(''), ETX, ETX, ''] });
    const b = plain(second.out);
    assert.match(b, /Reattached 1 background shell/, b.slice(-1500));
    assert.match(b, /SAW-THE-RESULT/, 'its result starts the next turn, as it does when LAIN stays open');
  });

  await test('LEAVE LIVE: /exit asks too, and "kill" ends it', async () => {
    const cwd = tmpdir('leave-'); const home = tmpdir('leave-home-'); const mark = `${cwd}/ran`;
    const r = await runCli([], { cwd, configDir: home, env, script: script(`sleep 12; touch ${mark}`), stepDelayMs: 900, timeoutMs: 40000,
      stdinSteps: ['', '', 'start it\r', '', '', '', '/exit', '\r', '', '\x1b[B', '', '\r', '', ''] });
    const out = plain(r.out);
    assert.match(out, /Kill and quit/, out.slice(-1500));
    assert.match(out, /Session saved/);
    assert.doesNotMatch(out, /Still running in the background/);
    await new Promise((x) => setTimeout(x, 6000));
    assert.ok(!require('fs').existsSync(mark));
  });
};
