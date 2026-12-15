'use strict';

/**
 * CLI-ONLY (the IDE/CLI split, every platform) — with LAIN_NO_DESKTOP=1 or `cliOnly` in config, NO path
 * from the terminal opens the Harness: not /model manage, /api add, /account add (sign-in), the dashboard
 * words (`lain model`, `lain api`, …), --desktop, another LAIN's corelock verbs, the standalone browser
 * page, or the model's Preview tool. `lain-cli` is the entrypoint that sets this for its run.
 */

const assert = require('assert');
const { test } = require('../helpers');

module.exports = async function () {
  const savedEnv = process.env.LAIN_NO_DESKTOP;
  const withEnv = async (fn) => {
    process.env.LAIN_NO_DESKTOP = '1';
    try { return await fn(); } finally {
      if (savedEnv === undefined) delete process.env.LAIN_NO_DESKTOP; else process.env.LAIN_NO_DESKTOP = savedEnv;
    }
  };
  const withoutEnv = async (fn) => {
    delete process.env.LAIN_NO_DESKTOP;
    try { return await fn(); } finally {
      if (savedEnv === undefined) delete process.env.LAIN_NO_DESKTOP; else process.env.LAIN_NO_DESKTOP = savedEnv;
    }
  };
  const fakeApp = (cfg = {}) => ({ cfg });

  await test('CLI-ONLY: dashlaunch refuses before navigating, asking another LAIN, spawning a window or a browser page', async () => withEnv(async () => {
    const dl = require('../../src/fabric/dashlaunch');
    for (const sec of ['accounts', 'api', 'models', 'local']) {
      const r = await dl.open(fakeApp(), sec);
      assert.strictEqual(r.ok, false, sec);
      assert.match(r.why, /CLI-only/);
    }
    const byCfg = await withoutEnv(() => dl.open(fakeApp({ cliOnly: true }), 'api'));
    assert.strictEqual(byCfg.ok, false, 'cliOnly config alone also refuses');
    assert.match(byCfg.why, /CLI-only/);
  }));

  await test('CLI-ONLY: desktopwindow and the standalone page refuse at their own doors', async () => withEnv(async () => {
    const dw = await require('../../src/desktopwindow').open(fakeApp());
    assert.strictEqual(dw.ok, false);
    assert.match(dw.why, /CLI-only/);
    const sa = await require('../../src/fabric/standalone').open(fakeApp(), { section: 'api' });
    assert.strictEqual(sa.ok, false);
    assert.match(sa.why, /CLI-only/);
  }));

  await test('CLI-ONLY: corelock refuses show/dashboard/preview/open verbs in a CLI-only owner (status still answers)', async () => withEnv(async () => {
    const lock = require('../../src/corelock');
    for (const verb of ['show', 'show:minimized', 'preview', 'dashboard:api', 'dashboard:accts']) {
      const r = await lock.handle(fakeApp(), verb, { surface: 'test' });
      assert.strictEqual(r.ok, false, verb);
      assert.match(r.why, /CLI-only/, verb);
    }
    const st = await lock.handle(fakeApp(), 'status', { surface: 'test' });
    assert.strictEqual(st.ok, true, 'status is not a window verb');
  }));

  await test('CLI-ONLY: the model Preview tool surface refuses instead of opening the IDE', async () => withEnv(async () => {
    const r = await require('../../src/workshop/previewsurface').ensure(fakeApp(), { reason: 'test' });
    assert.strictEqual(r.ok, false);
    assert.match(r.why, /CLI-only/);
  }));

  await test('CLI-ONLY: desktoprun refuses --desktop and the dashboard words (exit 2, nothing opens)', async () => {
    const oldWrite = process.stderr.write;
    let said = '';
    process.stderr.write = (s) => { said += String(s); return true; };
    try {
      const code = await withEnv(() => require('../../src/desktoprun').main({ quiet: true }));
      assert.strictEqual(code, 2);
      assert.match(said, /CLI-only/);
      const byCfg = await withoutEnv(async () => {
        // cliOnly in config is read through config.load() — point it at a temp home carrying the flag.
        const fs = require('fs'); const path = require('path'); const os = require('os');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lain-clionly-'));
        fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ cliOnly: true }));
        const prev = process.env.LAIN_CONFIG_DIR;
        process.env.LAIN_CONFIG_DIR = dir;
        try { return await require('../../src/desktoprun').main({ quiet: true }); }
        finally { if (prev === undefined) delete process.env.LAIN_CONFIG_DIR; else process.env.LAIN_CONFIG_DIR = prev; }
      });
      assert.strictEqual(byCfg, 2, 'cliOnly config also refuses');
    } finally { process.stderr.write = oldWrite; }
  });

  await test('CLI-ONLY: both installers ship a lain-cli launcher beside lain (unix and Windows shims)', () => {
    const unix = require('../../distribution/platform/unix');
    const us = unix.shims('/x/bin/lain.js', 'node');
    assert.deepStrictEqual(Object.keys(us).sort(), ['lain', 'lain-cli', 'lain-ide']);
    assert.match(us['lain-cli'], /lain-cli\.js/);
    assert.match(us['lain-ide'], /lain-ide\.js/);
    assert.deepStrictEqual(unix.executable, ['lain', 'lain-cli', 'lain-ide']);
    const win = require('../../distribution/platform/windows');
    const ws = win.shims('C:\\lain\\bin\\lain.js', 'node');
    for (const k of ['lain-cli.cmd', 'lain-cli.ps1', 'lain-cli', 'lain-ide.cmd', 'lain-ide.ps1', 'lain-ide']) assert.ok(ws[k], k);
    assert.match(ws['lain-cli.cmd'], /lain-cli\.js/);
    assert.match(ws['lain-cli.ps1'], /lain-cli\.js/);
    assert.match(ws['lain-ide.cmd'], /lain-ide\.js/);
    assert.deepStrictEqual(win.executable, ['lain', 'lain-cli', 'lain-ide']);
  });
};
