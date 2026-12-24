'use strict';

/**
 * CLAUDE CODE ACCOUNTS TAKE TURNS: the Coding Agent runs on Claude Code, its account reaches a limit, and the same task
 * carries on through the next Claude account by itself — the person's own profile included. Fakes only (fakeclaude.js).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');

module.exports = async function () {
  const { App } = require('../../src/app');
  const fx = require('../harness/fabricfixtures');
  const ai = require('../../src/accountinstances');
  const ca = require('../../src/drivers/claudeaccount');
  const si = require('../../src/sessionintel');
  const store = require('../../src/fabric/store');
  const out = { write() {}, on() {}, columns: 100, rows: 30, isTTY: false };
  const REAL = "You've hit your session limit · resets 11:59pm (Asia/Kuala_Lumpur)";
  const OWN = 'runtime:claude-code';
  const savedProvider = process.env.LAIN_PROVIDER; const savedHome = process.env.FAKE_CLAUDE_HOME;
  delete process.env.LAIN_PROVIDER;
  let n = 0;

  /** The person's own profile and the accounts LAIN added, the Coding Agent on `start`. */
  async function setup({ accounts, start, models = {} }) {
    await fx.reset(); try { fs.unlinkSync(store.file()); } catch { /* fresh */ } store.reset();
    const dir = tmpdir('carousel-');
    process.env.FAKE_CLAUDE_HOME = path.join(dir, 'own'); fs.mkdirSync(process.env.FAKE_CLAUDE_HOME, { recursive: true });
    if (models.own) fs.writeFileSync(path.join(process.env.FAKE_CLAUDE_HOME, 'fake-models.json'), JSON.stringify(models.own));
    const app = new App({ out, interactive: false, cwd: dir });
    app.cfg.model = undefined; app.cfg.connection = undefined;
    await fx.claudeRuntime(app, dir);
    const id = { own: OWN }; const home = { own: process.env.FAKE_CLAUDE_HOME };
    for (const name of accounts) {
      id[name] = `claude-${name}${++n}`; home[name] = ca.homeFor(id[name]);
      const r = ai.add(app, { driver_id: ca.ID, id: id[name], display_name: name, config: { home: home[name], ownership: 'lain' } });
      assert.ok(r.ok, r.why);
      fs.mkdirSync(home[name], { recursive: true });
      fs.writeFileSync(path.join(home[name], '.credentials.json'), JSON.stringify({ email: `${name}@example.com`, subscriptionType: 'max' }));
      fs.writeFileSync(path.join(home[name], 'fake-limits.json'), JSON.stringify({ fiveHour: 0, sevenDay: 0.02 }));
      if (models[name]) fs.writeFileSync(path.join(home[name], 'fake-models.json'), JSON.stringify(models[name]));
      await ai.refresh(app, id[name]);   // eslint-disable-line no-await-in-loop
    }
    require('../../src/appcatalog').invalidate(); app._acctMemo = null; app._catMemo = null; app._fabricMemo = null;
    const r = await si.choose(app, app.session, { lane: 'coding', family: 'claude', account: id[start], model: 'claude-code/opus' });
    assert.ok(r.ok, r.why);
    app.session.thread = 'coding';
    const limit = (name, l = { text: REAL }) => fs.writeFileSync(path.join(home[name], 'limited.json'), JSON.stringify(l));
    const runs = (name) => { try { return fs.readFileSync(path.join(home[name], 'runs.jsonl'), 'utf8').trim().split('\n').length; } catch { return 0; } };
    const account = () => si.lane(app, app.session, 'coding').account;
    return { app, id, home, limit, runs, account };
  }

  try {
    await test('CLAUDE CAROUSEL: an account stops on its limit part-way through an answer → the same task carries on through the next one', async () => {
      const c = await setup({ accounts: ['one', 'two'], start: 'one' });
      store.setEnabled(OWN, false);
      c.limit('one', { text: REAL, said: 'I changed the first file. ' });
      await c.app.submit('Say ok.');
      assert.strictEqual(c.runs('one'), 1, 'tried once'); assert.strictEqual(c.runs('two'), 1, 'and carried on');
      assert.strictEqual(c.account(), c.id.two);
    });

    await test('CLAUDE CAROUSEL: the person\'s own profile and an added account take turns, both ways', async () => {
      const a = await setup({ accounts: ['one'], start: 'own' });
      a.limit('own');
      await a.app.submit('Say ok.');
      assert.strictEqual(a.account(), a.id.one, 'own → added');
      const b = await setup({ accounts: ['one'], start: 'one' });
      b.limit('one');
      await b.app.submit('Say ok.');
      assert.strictEqual(b.account(), OWN, 'added → own');
    });

    await test('CLAUDE CAROUSEL: an account LAIN remembers as limited, whose provider now reports room, is used', async () => {
      const c = await setup({ accounts: ['one', 'two'], start: 'one' });
      store.setEnabled(OWN, false);
      store.recordQuota(c.id.two, { limited: { until: Date.now() + 48 * 3600_000, reason: 'rate limited' } });
      await new Promise((r) => { setTimeout(r, 5); });
      c.limit('one');
      await c.app.submit('Say ok.');
      assert.strictEqual(c.account(), c.id.two); assert.strictEqual(c.runs('two'), 1);
    });

    await test('CLAUDE CAROUSEL: every account full → each is tried once, then the task waits for the first reset', async () => {
      const c = await setup({ accounts: ['one', 'two'], start: 'one' });
      store.setEnabled(OWN, false);
      for (const x of ['one', 'two']) { c.limit(x); fs.writeFileSync(path.join(c.home[x], 'fake-limits.json'), JSON.stringify({ fiveHour: 1, sevenDay: 0.5 })); }
      await c.app.submit('Say ok.');
      assert.deepStrictEqual([c.runs('one'), c.runs('two')], [1, 1]);
      assert.strictEqual(c.app.session.workbench.quota.state, 'QUOTA_PAUSED');
    });

    await test('CLAUDE CAROUSEL: two accounts that refuse while their windows still report room do not hand the task back and forth', async () => {
      const c = await setup({ accounts: ['one', 'two'], start: 'one' });
      store.setEnabled(OWN, false);
      c.limit('one'); c.limit('two');
      await c.app.submit('Say ok.');
      assert.deepStrictEqual([c.runs('one'), c.runs('two')], [1, 1]);
      assert.strictEqual(c.app.session.workbench.quota.state, 'QUOTA_PAUSED');
    });
  } finally {
    if (savedProvider === undefined) delete process.env.LAIN_PROVIDER; else process.env.LAIN_PROVIDER = savedProvider;
    if (savedHome === undefined) delete process.env.FAKE_CLAUDE_HOME; else process.env.FAKE_CLAUDE_HOME = savedHome;
    // The fake sign-in's telemetry is not the next test file's.
    for (const f of ['claude-code.json', 'claude-code.discovery.json']) fs.rmSync(path.join(require('../../src/config').configDir(), 'runtimes', f), { force: true });
    try { fs.unlinkSync(store.file()); } catch { /* none */ }
    store.reset(); await fx.reset();
  }
};
