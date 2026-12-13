'use strict';

/**
 * THE LINUX SECRET STORE'S BACKEND PREFERENCE (src/secretstore.js) — `secret-tool`
 * (libsecret / the OS Secret Service) first when it actually answers, the AES-256-GCM
 * file backend otherwise, and reads falling back to the file so a secret stored before
 * the preference existed stays readable. The tool is faked with the exit codes measured
 * on a machine where it works (search 0 = reachable, lookup 1 silent = not found), and
 * the cached per-process probe is reset between cases through the test seam.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test } = require('../helpers');
const store = require('../../src/secretstore');

if (process.platform === 'linux') {
  /** A fake `secret-tool` backed by a Map, speaking the measured protocol. */
  function fakeSecretTool({ serviceUp = true } = {}) {
    const map = new Map();
    const calls = [];
    const accountOf = (args) => args[args.indexOf('account') + 1];
    const spawn = (cmd, args, opts = {}) => {
      calls.push({ cmd, args: [...args], input: opts.input });
      assert.strictEqual(cmd, 'secret-tool');
      const [op] = args;
      if (op === 'search') {
        return serviceUp
          ? { status: 0, stdout: '', stderr: '' }
          : { status: 1, stdout: '', stderr: 'The name org.freedesktop.secrets was not provided by any .service files' };
      }
      if (op === 'store') { map.set(accountOf(args), String(opts.input == null ? '' : opts.input)); return { status: 0, stdout: '', stderr: '' }; }
      if (op === 'lookup') {
        const v = map.get(accountOf(args));
        return v === undefined ? { status: 1, stdout: '', stderr: '' } : { status: 0, stdout: v, stderr: '' };
      }
      if (op === 'clear') return map.delete(accountOf(args)) ? { status: 0, stdout: '', stderr: '' } : { status: 1, stdout: '', stderr: '' };
      return { status: 2, stdout: '', stderr: 'usage' };
    };
    return { spawn, map, calls };
  }

  const blobOf = (name) => path.join(store.dir(), `${name}.dpapi`);

  module.exports = async function () {
    await test('SECRETSTORE (linux): when the Secret Service answers, secrets go there — not to a file', async () => {
      const fake = fakeSecretTool();
      store._useSpawnForTest(fake.spawn);
      try {
        assert.deepStrictEqual(store.available(), { ok: true, kind: 'libsecret' });
        assert.strictEqual(store.put('termkey-pref-1', 'service-secret-1').ok, true);
        assert.strictEqual(fake.map.get(store.libsecretAccount('termkey-pref-1')), 'service-secret-1');
        assert.ok(!fs.existsSync(blobOf('termkey-pref-1')), 'no file blob while the service holds it');
        assert.strictEqual(store.get('termkey-pref-1'), 'service-secret-1');
        assert.strictEqual(store.has('termkey-pref-1'), true);
        assert.deepStrictEqual(store.getMany(['termkey-pref-1', 'termkey-missing']), { 'termkey-pref-1': 'service-secret-1', 'termkey-missing': null });
        assert.deepStrictEqual(await store.getManyAsync(['termkey-pref-1']), { 'termkey-pref-1': 'service-secret-1' });
        // secret-tool REFUSES a store without --label (measured: exit 2), so it must be there.
        const storeCall = fake.calls.find((c) => c.args[0] === 'store');
        assert.ok(storeCall.args.includes('--label'), `store carries its label: ${storeCall.args.join(' ')}`);
        assert.strictEqual(store.remove('termkey-pref-1'), true);
        assert.strictEqual(fake.map.has(store.libsecretAccount('termkey-pref-1')), false, 'remove clears the service copy');
        assert.strictEqual(store.has('termkey-pref-1'), false);
      } finally { store._useSpawnForTest(null); store.remove('termkey-pref-1'); }
    });

    await test('SECRETSTORE (linux): a lookup miss falls back to the file backend — older secrets stay readable', async () => {
      // Phase 1: service down, so the write lands in the file backend (the pre-preference world).
      store._useSpawnForTest(fakeSecretTool({ serviceUp: false }).spawn);
      try {
        assert.deepStrictEqual(store.available(), { ok: true, kind: 'linux-file' });
        assert.strictEqual(store.put('termkey-pref-2', 'file-secret-2').ok, true);
        assert.ok(fs.existsSync(blobOf('termkey-pref-2')), 'the file backend holds it');
      } finally { store._useSpawnForTest(null); }
      // Phase 2: service up but holding nothing under this name — the file must still answer.
      const fake = fakeSecretTool();
      store._useSpawnForTest(fake.spawn);
      try {
        assert.strictEqual(store.available().kind, 'libsecret');
        assert.strictEqual(store.get('termkey-pref-2'), 'file-secret-2', 'read falls back to the file');
        assert.strictEqual(store.has('termkey-pref-2'), true, 'presence sees the file copy');
        assert.deepStrictEqual(store.getMany(['termkey-pref-2']), { 'termkey-pref-2': 'file-secret-2' });
      } finally { store._useSpawnForTest(null); store.remove('termkey-pref-2'); }
      assert.ok(!fs.existsSync(blobOf('termkey-pref-2')), 'remove clears the file copy too');
    });

    await test('SECRETSTORE (linux): no secret-tool binary at all is a file-backend answer, not an error', async () => {
      const enoent = Object.assign(new Error('spawn secret-tool ENOENT'), { code: 'ENOENT' });
      store._useSpawnForTest(() => ({ error: enoent, status: null, stdout: '', stderr: '' }));
      try {
        assert.deepStrictEqual(store.available(), { ok: true, kind: 'linux-file' });
        assert.strictEqual(store.put('termkey-pref-3', 'file-secret-3').ok, true);
        assert.strictEqual(store.get('termkey-pref-3'), 'file-secret-3');
      } finally { store._useSpawnForTest(null); store.remove('termkey-pref-3'); }
    });

    await test('SECRETSTORE (linux): the availability probe is asked once per process, not per call', async () => {
      const fake = fakeSecretTool();
      store._useSpawnForTest(fake.spawn);
      try {
        store.available(); store.available(); store.get('termkey-pref-none');
        const searches = fake.calls.filter((c) => c.args[0] === 'search');
        assert.strictEqual(searches.length, 1, `one probe, got ${searches.length}`);
      } finally { store._useSpawnForTest(null); }
    });
  };
} else {
  // The libsecret preference is Linux-only by construction (DPAPI elsewhere is untouched);
  // on this platform there is nothing to assert beyond the store answering at all.
  module.exports = async function () {
    await test('SECRETSTORE (non-linux): the libsecret preference does not apply here', () => {
      assert.ok(store.available().ok || process.platform !== 'win32');
    });
  };
}
