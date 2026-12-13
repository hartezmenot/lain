'use strict';

/**
 * THE BROWSER SURFACE (src/browsersurface.js): the real Harness page over loopback HTTP —
 * static assets plus POST /bridge into harnessapp/routes.dispatch, the same bridge shape
 * the Windows named pipe carries. And CLI-only refuses it like every other window path.
 */

const assert = require('assert');
const http = require('http');
const { test, tmpdir } = require('../helpers');

function req(port, { method = 'GET', path: p = '/', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json' } }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => resolve({ code: res.statusCode, text: Buffer.concat(parts).toString('utf8') }));
    });
    r.on('error', reject);
    if (body != null) r.end(body); else r.end();
  });
}

module.exports = async function () {
  const bs = require('../../src/browsersurface');
  const { App } = require('../../src/app');
  const saved = { cfg: process.env.LAIN_CONFIG_DIR, noOpen: process.env.LAIN_BROWSER_NO_OPEN, noDesk: process.env.LAIN_NO_DESKTOP };
  process.env.LAIN_CONFIG_DIR = tmpdir('browser-home-');
  process.env.LAIN_BROWSER_NO_OPEN = '1';
  delete process.env.LAIN_NO_DESKTOP;
  try {
    await test('BROWSER: serves the Harness page with the shim first, and /bridge answers in the ipc shape', async () => {
      const app = new App({ out: { write() {}, on() {}, columns: 100, rows: 30, isTTY: false }, interactive: false, cwd: tmpdir('browser-cwd-') });
      await app.prepare();
      const s = await bs.start(app, { openBrowser: false });
      assert.strictEqual(s.ok, true, s.why);
      try {
        const page = await req(s.port, { path: '/' });
        assert.strictEqual(page.code, 200);
        assert.match(page.text, /lain-browser-shim/, 'the desk shim is injected');
        const firstScript = page.text.indexOf('<script');
        assert.match(page.text.slice(firstScript, firstScript + 80), /lain-browser-shim/, 'the shim is the first script, before the page boot');
        const st = await req(s.port, { method: 'POST', path: '/bridge', body: JSON.stringify({ id: 7, method: 'GET', path: '/api/state', body: {} }) });
        assert.strictEqual(st.code, 200);
        const m = JSON.parse(st.text);
        assert.strictEqual(m.id, 7, 'the bridge echoes the page message id');
        assert.ok(m.body && typeof m.body === 'object', 'and carries the route body, like the pipe reply');
        const nf = await req(s.port, { path: '/nope.js' });
        assert.strictEqual(nf.code, 404);
      } finally { await s.close(); }
    });

    await test('BROWSER: CLI-only refuses main() — the split holds for the browser surface too', async () => {
      process.env.LAIN_NO_DESKTOP = '1';
      const oldWrite = process.stderr.write;
      let said = '';
      process.stderr.write = (s) => { said += String(s); return true; };
      try {
        assert.strictEqual(await bs.main({ quiet: true }), 2);
        assert.match(said, /CLI-only/);
      } finally { process.stderr.write = oldWrite; }
    });
  } finally {
    if (saved.cfg === undefined) delete process.env.LAIN_CONFIG_DIR; else process.env.LAIN_CONFIG_DIR = saved.cfg;
    if (saved.noOpen === undefined) delete process.env.LAIN_BROWSER_NO_OPEN; else process.env.LAIN_BROWSER_NO_OPEN = saved.noOpen;
    if (saved.noDesk === undefined) delete process.env.LAIN_NO_DESKTOP; else process.env.LAIN_NO_DESKTOP = saved.noDesk;
  }
};
