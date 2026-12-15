'use strict';

/** PIPECLIENT — the one newline-JSON transport both supervision daemons speak
 *  (supervisor over TCP loopback, worker host over a unix socket). Pins the
 *  framing: one reply per request, batch replies in order, failures resolve
 *  (never throw, never hang) with the daemon's label in the error string. */

const assert = require('assert');
const net = require('net');
const path = require('path');
const { test, tmpdir } = require('../helpers');

const pipeclient = require('../../src/pipeclient');

function echoServer(onLine) {
  return new Promise((resolve) => {
    const server = net.createServer((sock) => {
      let buf = '';
      sock.on('data', (d) => {
        buf += d.toString('utf8');
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          sock.write(JSON.stringify(onLine(JSON.parse(line))) + '\n');
        }
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

module.exports = async function () {
  await test('PIPECLIENT: one request one reply over TCP; batch replies keep order', async () => {
    const { server, port } = await echoServer((q) => ({ ok: true, echo: q.n }));
    try {
      const one = await pipeclient.send({ port, host: '127.0.0.1' }, { n: 7 }, { label: 'supervisor' });
      assert.deepStrictEqual(one, { ok: true, echo: 7 });
      const many = await pipeclient.sendMany({ port, host: '127.0.0.1' }, [{ n: 1 }, { n: 2 }, { n: 3 }], { label: 'supervisor' });
      assert.deepStrictEqual(many.map((r) => r.echo), [1, 2, 3]);
    } finally { server.close(); }
  });

  await test('PIPECLIENT: the same framing over a unix socket (worker host shape)', async () => {
    const sockPath = path.join(tmpdir('pipeclient-'), 'host.sock');
    const server = net.createServer((s) => {
      let buf = '';
      s.on('data', (d) => {
        buf += d.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl < 0) return;
        const q = JSON.parse(buf.slice(0, nl));
        s.write(JSON.stringify({ ok: true, client: q.client }) + '\n');
      });
    });
    await new Promise((r) => server.listen(sockPath, r));
    try {
      const v = await pipeclient.send({ socket: sockPath }, { client: process.pid, op: 'ping' }, { label: 'worker host' });
      assert.strictEqual(v.ok, true);
      assert.strictEqual(v.client, process.pid);
    } finally { server.close(); }
  });

  await test('PIPECLIENT: unreachable and silent peers resolve as labelled errors, never hang', async () => {
    // Nothing listening on this port (bind then release to get a certainly-dead one).
    const dead = await echoServer((q) => q);
    const deadPort = dead.port;
    await new Promise((r) => dead.server.close(r));
    const refused = await pipeclient.send({ port: deadPort, host: '127.0.0.1' }, { op: 'ping' }, { label: 'supervisor', timeoutMs: 2000 });
    assert.strictEqual(refused.ok, false);
    assert.match(refused.error, /^supervisor unreachable:/);

    const silent = net.createServer(() => { /* accepts, never answers */ });
    await new Promise((r) => silent.listen(0, '127.0.0.1', r));
    try {
      const slow = await pipeclient.send({ port: silent.address().port, host: '127.0.0.1' }, { op: 'ping' }, { label: 'worker host', timeoutMs: 150 });
      assert.deepStrictEqual(slow, { ok: false, error: 'worker host timed out' });
      const padded = await pipeclient.sendMany({ port: silent.address().port, host: '127.0.0.1' }, [{ op: 'a' }, { op: 'b' }], { label: 'worker host', timeoutMs: 150 });
      assert.strictEqual(padded.length, 2, 'batch failures pad to full length');
      assert.match(padded[0].error, /timed out/);
    } finally { silent.close(); }
  });
};
