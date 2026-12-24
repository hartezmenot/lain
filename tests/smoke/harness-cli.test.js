'use strict';

/**
 * THE HARNESS AT THE REAL PROMPT. Every case spawns bin/lain.js as a child.
 *
 * This file may not require() a single application module — a green run here
 * proves the commands are reachable, registered, and survive a real turn, which
 * is exactly what an in-process test cannot show.
 *
 * ------------------------------------------------------------------------
 * WHAT IT IS ACTUALLY GUARDING.
 *
 * Two of this project's most expensive bugs were of a shape only this tier can
 * catch: a helper extracted from app.js that read a name nothing gave it, and
 * an event whose producer and consumer spelled it differently. Both loaded,
 * exported and read perfectly; both died on the real path. The harness added a
 * new module required lazily from inside a method, a new command family and
 * four new tools — every one of them the same shape.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir, runCli, assertIncludes, assertNotIncludes } = require('../helpers');

/** A turn must never die because the harness is in the loop. */
function assertNoCrash(r) {
  assertNotIncludes(r.out, 'TypeError');
  assertNotIncludes(r.out, 'ReferenceError');
  assertNotIncludes(r.out, 'is not a function');
  assertNotIncludes(r.out, 'Cannot read');
}

module.exports = async function () {
  await test('HARNESS-CLI: /harness answers before anything has been asked', async () => {
    const r = await runCli([], { stdin: '/harness\n/exit\n' });
    assert.strictEqual(r.code, 0);
    assertNoCrash(r);
    assertIncludes(r.out, 'No harness task yet');
  });

  await test('HARNESS-CLI: /env and /harness doctor report what is really here', async () => {
    const r = await runCli([], { stdin: '/env\n/harness doctor\n/exit\n', timeoutMs: 60000 });
    assert.strictEqual(r.code, 0);
    assertNoCrash(r);
    assertIncludes(r.out, 'Processes');
    assertIncludes(r.out, 'Browser');
    // The doctor is grouped into CORE and OPTIONAL, and both halves must show.
    assertIncludes(r.out, 'Core');
    assertIncludes(r.out, 'runtime');
    assertIncludes(r.out, 'task storage');
    assertIncludes(r.out, 'Verification');
    assertIncludes(r.out, 'Optional');
    // AN UNAVAILABLE CAPABILITY SAYS WHY. A row with no reason is the failure
    // this whole design is against.
    assertIncludes(r.out, 'event integration');
  });

  await test('HARNESS-CLI: lain --doctor is the same report, without a session', async () => {
    // The post-install verification command. It must work with no provider
    // configured — which is the state of every machine at the moment it is
    // checked — and it must not create a session doing it.
    const r = await runCli(['--doctor'], { timeoutMs: 60000 });
    assert.strictEqual(r.code, 0, r.out);
    assertNoCrash(r);
    assertIncludes(r.out, 'LAIN Harness');
    assertIncludes(r.out, 'Core');
    assertIncludes(r.out, 'Core is available.');
    assertNotIncludes(r.out, 'Session saved');
    assertNotIncludes(r.out, 'resume with');
  });

  await test('HARNESS-CLI: /harness capabilities names what each side effect can reach', async () => {
    const r = await runCli([], { stdin: '/harness capabilities\n/exit\n', timeoutMs: 60000 });
    assert.strictEqual(r.code, 0);
    assertNoCrash(r);
    assertIncludes(r.out, 'Capabilities');
    assert.match(r.out, /READ\s+automatic\s+[^\n]*read_file/);
    assert.match(r.out, /WRITE\s+automatic\s+[^\n]*edit_file/);
  });

  await test('HARNESS-CLI: the model can start a managed service and check it', async () => {
    const cwd = tmpdir('lain-harness-');
    // A PORT THE OS PICKED, so the health check has something to probe and two
    // runs can never collide. A service with no port is legitimately UNKNOWN —
    // nothing looked — and asserting on that would be asserting on the absence
    // of a check rather than on a check. A hard-coded port was the first
    // version and it is exactly how a suite starts failing for a reason that
    // has nothing to do with the code.
    const net = require('net');
    const probe = net.createServer();
    await new Promise((r) => probe.listen(0, '127.0.0.1', r));
    const port = probe.address().port;
    await new Promise((r) => probe.close(r));
    fs.writeFileSync(path.join(cwd, 'srv.js'),
      `const http=require("http");http.createServer((q,s)=>s.end("ok")).listen(${port},"127.0.0.1",()=>console.log("listening"));\n`);
    const r = await runCli(['-p', 'start the server'], {
      cwd,
      script: [
        {
          text: 'Starting it.',
          tool_calls: [{
            name: 'service_start',
            input: { name: 'api', command: 'node srv.js', port, wait_ms: 12000 },
          }],
        },
        { text: 'Checking it.', tool_calls: [{ name: 'service_check', input: { name: 'api' } }] },
        { text: 'It is up.' },
      ],
      timeoutMs: 90000,
    });
    assert.strictEqual(r.code, 0);
    assertNoCrash(r);
    assertIncludes(r.out, 'api', 'the service is named in the result');
    assertIncludes(r.out, 'HEALTHY', 'a port that accepts connections reads HEALTHY');
    assertIncludes(r.out, 'accepts connections', 'and the reason is stated, not implied');
    const stillListening = await new Promise((resolve) => {
      const socket = require('net').connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => resolve(false));
      socket.setTimeout(1000, () => { socket.destroy(); resolve(false); });
    });
    assert.strictEqual(stillListening, false, 'one-shot exit must release the service port');
  });

  await test('HARNESS-CLI: the observe tool routes to a source and names it', async () => {
    const cwd = tmpdir('lain-harness-');
    fs.writeFileSync(path.join(cwd, 'thing.txt'), 'the contents of the thing');
    const r = await runCli(['-p', 'what is in thing.txt'], {
      cwd,
      script: [
        { text: 'Looking.', tool_calls: [{ name: 'observe', input: { goal: 'file', path: 'thing.txt' } }] },
        { text: 'That is what is in it.' },
      ],
      timeoutMs: 60000,
    });
    assert.strictEqual(r.code, 0);
    assertNoCrash(r);
    assertIncludes(r.out, '[filesystem]', 'the answer must say which source produced it');
    assertIncludes(r.out, 'the contents of the thing');
  });

  await test('HARNESS-CLI: /steer still works with the harness in the loop', async () => {
    // The mission names this one explicitly. It is the established control and
    // must not have been disturbed.
    const r = await runCli([], { stdin: '/steer stop editing files and read the logs first\n/exit\n', timeoutMs: 60000 });
    assert.strictEqual(r.code, 0);
    assertNoCrash(r);
    assertNotIncludes(r.out, 'Usage: /steer', 'a real instruction must not fall through to usage');
  });
};
