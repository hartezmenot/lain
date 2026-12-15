'use strict';

/**
 * OPENCODE OAUTH — an OpenCode account is a first-class LAIN account, like Claude and Codex:
 * one private profile, the provider's own device sign-in, the runtime's own identity and
 * model list, and a route (`runtime:opencode:<id>`) that only that account serves.
 */

const assert = require('assert');
const path = require('path');
const { test, tmpdir } = require('../helpers');

const out = { write() {}, on() {}, columns: 100, rows: 30, isTTY: false };

module.exports = async function () {
  const { shim, FIX } = require('../fixtures/runtimes/shim');
  const { App } = require('../../src/app');
  const ai = require('../../src/accountinstances');
  const auth = require('../../src/authsession');
  const oa = require('../../src/drivers/opencodeaccount');

  const app = new App({ out, interactive: false, cwd: tmpdir('oco-') });
  const bin = shim(tmpdir('ocobin-'), 'opencode', path.join(FIX, 'fakeopencodeaccount.js'));
  app.cfg.runtimes = { opencode: { binary: bin } };
  auth._reset();

  await test('OPENCODE OAUTH: the device sign-in creates a LAIN-owned profile and reads identity + models', async () => {
    const started = await auth.start(app, 'opencode', { name: 'Work' });
    assert.ok(started.ok, started.why);
    assert.strictEqual(started.session.family, 'opencode');
    assert.match(started.session.id, /^auth-/);
    const settled = await auth.settled(started.session.id, 10_000);
    assert.strictEqual(settled.state, 'CONNECTED', JSON.stringify(settled));
    const id = settled.targetAccountId;
    assert.ok(id && /^opencode-/.test(id), id);
    const inst = ai.get(app, id);
    assert.ok(inst, 'the account instance exists');
    assert.strictEqual(inst.authentication_state, 'AUTHENTICATED');
    assert.strictEqual(inst.identity.email, 'person@example.com');
    assert.ok(inst.models.some((m) => m.id === 'opencode-go/deepseek-v4-pro'), JSON.stringify(inst.models));
    const rec = ai.record(id);
    assert.strictEqual(rec.driver_id, 'opencode');
    assert.strictEqual(rec.config.ownership, 'lain');
    assert.ok(rec.config.home.includes(path.join('.lain', 'accounts', 'opencode')) || /accounts[\\/]opencode/.test(rec.config.home), rec.config.home);
    // THE PROVIDER'S OWN CREDENTIAL FILE IS IN THIS PROFILE, NOT THE MACHINE-WIDE ONE.
    assert.ok(require('fs').existsSync(rec.config.home), 'the private profile exists');
    // The account's route is its own — not the machine-wide runtime route.
    const conns = require('../../src/runtimeconnections').connections(app);
    assert.ok(conns.some((c) => c.id === `runtime:opencode:${id}`), conns.map((c) => c.id).join(' '));
    const acct = require('../../src/accountcatalog').list(app).accounts.find((a) => a.id === id);
    assert.ok(acct, 'the account appears in the Accounts plane');
    assert.strictEqual(acct.family, 'opencode');
    assert.strictEqual(acct.state, 'READY');
    assert.ok(acct.routes.includes(`runtime:opencode:${id}`), acct.routes.join(' '));
    assert.strictEqual(require('../../src/accountcatalog').list(app).accounts.filter((a) => a.instanceId === id).length, 1, 'one account row, not a route duplicate');
  });

  await test('OPENCODE OAUTH: the driver parses only safe metadata from auth export, and models keep their provider/model id', () => {
    const exp = oa.parseExport(['[{"integrationID":"opencode","active":true,"value":{"type":"oauth","methodID":"device","metadata":{"email":"p@example.com","accountID":"acc_1","orgName":"Org"}}}]']);
    assert.strictEqual(exp.ok, true);
    assert.deepStrictEqual(exp.identity, { email: 'p@example.com', planType: 'Org', method: 'oauth', providerAccountId: 'acc_1' });
    assert.ok(!JSON.stringify(exp).includes('access'), 'no access token in the parsed result');
    const models = oa.parseModels(['opencode-go/deepseek-v4-pro', 'opencode/big-pickle', 'not a model']);
    assert.deepStrictEqual(models.map((m) => m.id), ['opencode-go/deepseek-v4-pro', 'opencode/big-pickle']);
  });

  await test('OPENCODE OAUTH: each account gets its own serve process — stopping one leaves the other', async () => {
    const oc = require('../../src/drivers/opencodeserver');
    const serveBin = shim(tmpdir('ocserve-'), 'opencode', path.join(FIX, 'fakeopencode.js'));
    const a = await oc.ensure(serveBin, { key: 'account:a', env: { XDG_DATA_HOME: path.join(tmpdir('ocdata-a-'), 'data') } });
    const b = await oc.ensure(serveBin, { key: 'account:b', env: { XDG_DATA_HOME: path.join(tmpdir('ocdata-b-'), 'data') } });
    try {
      assert.notStrictEqual(a.child.pid, b.child.pid, 'two profiles, two servers');
      oc.stop('account:a');
      assert.strictEqual(oc.status('account:a').running, false);
      assert.strictEqual(oc.status('account:b').running, true);
    } finally { oc.stop(); }
  });

  await test('OPENCODE OAUTH: a duplicate identity is refused instead of silently becoming a second route', async () => {
    const again = await auth.start(app, 'opencode', { name: 'Duplicate' });
    assert.ok(again.ok, again.why);
    const settled = await auth.settled(again.session.id, 10_000);
    assert.strictEqual(settled.state, 'FAILED');
    assert.match(settled.why, /already connected/i);
    const recs = ai.records().filter((r) => r.driver_id === 'opencode');
    assert.strictEqual(recs.length, 1, 'the duplicate profile was removed');
    auth._reset();
  });
};
