'use strict';

/** A MESSAGE FROM THE PHONE IN THE REAL TUI: idle, it starts a turn; during a turn, it waits and then runs. */

const assert = require('assert');
const { test, runCli, tmpdir } = require('../helpers');

const ETX = String.fromCharCode(3);
const plain = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

module.exports = async function () {
  await test('PHONE LIVE: a message starts a turn in an idle terminal, and one sent during a turn runs after it', async () => {
    const cwd = tmpdir('phone-'); const home = tmpdir('phone-home-');
    // The phone's half, in its own process on the same LAIN home.
    const sender = require('child_process').spawn(process.execPath, ['-e', `
      const fs = require('fs'); const inbox = require(${JSON.stringify(require.resolve('../../src/phoneinbox'))});
      const said = ['/exit is only text here', 'second from phone']; const t0 = Date.now();
      const timer = setInterval(() => {
        if (Date.now() - t0 > 30000) process.exit(1);
        let here = []; try { here = fs.readdirSync(inbox.dir()).filter((n) => n.endsWith('.here')); } catch { return; }
        if (!here.length || Date.now() - t0 < (said.length === 2 ? 0 : 2500)) return;
        if (inbox.leave(here[0].slice(0, -5), said[0]).ok) { said.shift(); if (!said.length) { clearInterval(timer); } }
      }, 200);`], { env: { ...process.env, LAIN_CONFIG_DIR: home }, stdio: 'ignore' });
    try {
      const r = await runCli([], {
        cwd, configDir: home, env: { LAIN_FORCE_TUI: '1', COLUMNS: '100', LINES: '28' },
        stdinSteps: ['', '', '', '', '', '', '', '', '', ETX, ETX], stepDelayMs: 1200,
        script: [
          { text: 'Working.', tool_calls: [{ name: 'shell', input: { command: 'sleep 4; echo finished' } }] },
          { text: 'FIRST-ANSWERED' },
          { text: 'SECOND-ANSWERED' },
        ],
        timeoutMs: 45000,
      });
      const out = plain(r.out);
      assert.match(out, /FIRST-ANSWERED/, out.slice(-900));
      assert.match(out, /second from phone/, out.slice(-900));
      assert.match(out, /SECOND-ANSWERED/, out.slice(-900));
    } finally { sender.kill(); }
  });

  // The phone's half as steps: each waits for the terminal, then for its delay.
  const phoneSide = (home, body) => require('child_process').spawn(process.execPath, ['-e', `
    const fs = require('fs'); const inbox = require(${JSON.stringify(require.resolve('../../src/phoneinbox'))});
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (f) => { for (let i = 0; i < 200; i++) { const v = f(); if (v) return v; await sleep(100); } process.exit(1); };
    (async () => {
      const id = await until(() => { try { return (fs.readdirSync(inbox.dir()).find((n) => n.endsWith('.here')) || '').slice(0, -5); } catch { return ''; } });
      ${body}
    })();`], { env: { ...process.env, LAIN_CONFIG_DIR: home }, stdio: 'ignore' });

  await test('PHONE LIVE: a provider failure left on screen does not hold the next message from the phone', async () => {
    const cwd = tmpdir('phone-'); const home = tmpdir('phone-home-');
    const sender = phoneSide(home, "inbox.leave(id, 'first from phone'); await sleep(4000); inbox.leave(id, 'second from phone');");
    try {
      const r = await runCli([], {
        cwd, configDir: home, env: { LAIN_FORCE_TUI: '1', COLUMNS: '100', LINES: '28' },
        stdinSteps: ['', '', '', '', '', '', '', '', ETX, ETX], stepDelayMs: 1200,
        script: [{ error: { status: 400, message: 'the provider said no' } }, { text: 'SECOND-ANSWERED' }],
        timeoutMs: 45000,
      });
      const out = plain(r.out);
      assert.match(out, /Your session is intact/, out.slice(-900));
      assert.match(out, /SECOND-ANSWERED/, out.slice(-900));
    } finally { sender.kill(); }
  });

  await test('PHONE LIVE: at a limit the phone message queues behind the wait, and Stop sends it now', async () => {
    const cwd = tmpdir('phone-'); const home = tmpdir('phone-home-');
    const sender = phoneSide(home, "inbox.leave(id, 'go'); await sleep(3000); inbox.leave(id, 'sent at the limit'); await until(() => inbox.waitingUntil(id)); await until(() => !inbox.waiting(id).length); await sleep(500); inbox.askStop(id);");
    try {
      const r = await runCli([], {
        cwd, configDir: home, env: { LAIN_FORCE_TUI: '1', COLUMNS: '100', LINES: '28' },
        stdinSteps: ['', '', '', '', '', '', '', '', '', '', ETX, ETX], stepDelayMs: 1200,
        script: [{ error: { status: 429, message: 'Rate limit reached. Resets in 2h' } }, { text: 'QUEUED-ANSWERED' }],
        timeoutMs: 45000,
      });
      const out = plain(r.out);
      assert.match(out, /rate limited/i, out.slice(-900));
      const fs = require('fs'); const dir = require('path').join(home, 'sessions');
      const turns = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).flatMap((n) => JSON.parse(fs.readFileSync(`${dir}/${n}`, 'utf8')).turns || []);
      assert.ok(turns.some((t) => String(t.userInput).includes('sent at the limit')), `it became a turn: ${JSON.stringify(turns.map((t) => t.userInput))}`);
    } finally { sender.kill(); }
  });

  await test('PHONE LIVE: Stop ends the running turn, and the terminal takes the next message', async () => {
    const cwd = tmpdir('phone-'); const home = tmpdir('phone-home-');
    const sender = phoneSide(home, "inbox.leave(id, 'go'); await until(() => inbox.stoppable(id)); await sleep(1500); inbox.askStop(id); await until(() => !inbox.stoppable(id)); inbox.leave(id, 'after the stop');");
    try {
      const r = await runCli([], {
        cwd, configDir: home, env: { LAIN_FORCE_TUI: '1', COLUMNS: '100', LINES: '28' },
        stdinSteps: ['', '', '', '', '', '', '', '', '', ETX, ETX], stepDelayMs: 1200,
        script: [
          { text: 'Working.', tool_calls: [{ name: 'shell', input: { command: 'sleep 40; echo finished' } }] },
          { text: 'NEXT-ANSWERED' },
        ],
        timeoutMs: 45000,
      });
      const out = plain(r.out);
      assert.match(out, /Interrupted/, out.slice(-900));
      assert.match(out, /NEXT-ANSWERED/, out.slice(-900));
    } finally { sender.kill(); }
  });
};
