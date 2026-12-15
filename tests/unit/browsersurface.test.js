'use strict';

/**
 * THE BROWSER SURFACE (src/browsersurface.js): the real Harness page over loopback HTTP —
 * static assets plus POST /bridge into harnessapp/routes.dispatch, the same bridge shape
 * the Windows named pipe carries. And CLI-only refuses it like every other window path.
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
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
        // THE SHIM'S openExternal HOST VERB: a real browser, with the address checked first.
        const ext = await req(s.port, { method: 'POST', path: '/open-external', body: JSON.stringify({ url: 'file:///etc/passwd' }) });
        assert.strictEqual(ext.code, 200);
        assert.strictEqual(JSON.parse(ext.text).ok, false, 'only http(s) is opened');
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

    await test('DESKTOP: non-win32 --desktop delegates to the browser surface with open/mode/section', async () => {
      const desktoprun = require('../../src/desktoprun');
      const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform');
      const originalMain = bs.main;
      let got = null;
      bs.main = async (o) => { got = o; return 0; };
      delete process.env.LAIN_NO_DESKTOP;
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      try {
        const code = await desktoprun.main({ cwd: tmpdir('desktop-cwd-'), open: '/tmp/some-project', mode: 'dashboard', section: 'models', quiet: true });
        assert.strictEqual(code, 0);
        assert.ok(got, 'desktoprun.main delegated to browsersurface.main');
        assert.strictEqual(got.open, '/tmp/some-project', '--open is forwarded');
        assert.strictEqual(got.mode, 'dashboard', 'dashboard mode opens the full browser IDE');
        assert.strictEqual(got.section, 'models');
        assert.strictEqual(typeof got.cwd, 'string');
      } finally {
        Object.defineProperty(process, 'platform', platformDesc);
        bs.main = originalMain;
      }
    });

    await test('DESKTOP: CLI-only still refuses --desktop with exit 2 before delegating', async () => {
      const desktoprun = require('../../src/desktoprun');
      const originalMain = bs.main;
      let called = false;
      bs.main = async () => { called = true; return 0; };
      const savedNoDesk = process.env.LAIN_NO_DESKTOP;
      process.env.LAIN_NO_DESKTOP = '1';
      const oldWrite = process.stderr.write;
      let said = '';
      process.stderr.write = (s) => { said += String(s); return true; };
      try {
        assert.strictEqual(await desktoprun.main({ quiet: true }), 2);
        assert.match(said, /CLI-only/);
        assert.strictEqual(called, false, 'browsersurface.main is not reached in CLI-only mode');
      } finally {
        process.stderr.write = oldWrite;
        bs.main = originalMain;
        if (savedNoDesk === undefined) delete process.env.LAIN_NO_DESKTOP; else process.env.LAIN_NO_DESKTOP = savedNoDesk;
      }
    });

    await test('DESKTOP: cliOnly in config also refuses --desktop with exit 2', async () => {
      const desktoprun = require('../../src/desktoprun');
      const originalMain = bs.main;
      let called = false;
      bs.main = async () => { called = true; return 0; };
      const cfg = path.join(process.env.LAIN_CONFIG_DIR, 'config.json');
      fs.writeFileSync(cfg, JSON.stringify({ cliOnly: true }));
      const oldWrite = process.stderr.write;
      let said = '';
      process.stderr.write = (s) => { said += String(s); return true; };
      try {
        assert.strictEqual(await desktoprun.main({ quiet: true }), 2);
        assert.match(said, /CLI-only/);
        assert.strictEqual(called, false, 'browsersurface.main is not reached when cliOnly is set');
      } finally {
        process.stderr.write = oldWrite;
        bs.main = originalMain;
        try { fs.unlinkSync(cfg); } catch { /* absent */ }
      }
    });
  } finally {
    if (saved.cfg === undefined) delete process.env.LAIN_CONFIG_DIR; else process.env.LAIN_CONFIG_DIR = saved.cfg;
    if (saved.noOpen === undefined) delete process.env.LAIN_BROWSER_NO_OPEN; else process.env.LAIN_BROWSER_NO_OPEN = saved.noOpen;
    if (saved.noDesk === undefined) delete process.env.LAIN_NO_DESKTOP; else process.env.LAIN_NO_DESKTOP = saved.noDesk;
  }
};
