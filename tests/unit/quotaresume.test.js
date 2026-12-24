'use strict';

/**
 * A LIMITED TASK CONTINUES BY ITSELF WHEN THE LIMIT RESETS (quotapause.js, submitclose.js). Fixtures only: fake
 * Codex accounts (tests/harness/fabricfixtures.js). The pause was once deleted with nothing failing, so the first
 * test goes through a real limited turn, not through pause() itself.
 */

const assert = require('assert');
const fs = require('fs');
const { test, tmpdir } = require('../helpers');
const fx = require('../harness/fabricfixtures');

const SOL = [{ id: 'gpt-6-sol', model: 'gpt-6-sol', displayName: 'GPT-6 Sol', hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'high', description: '' }] }];
const HOUR = 3600 * 1000;

module.exports = async function () {
  // It deletes accounts.json and fabric.json: run directly (not through tests/run.js) it would delete the person's own.
  assert.ok(process.env.LAIN_CONFIG_DIR, 'run this through tests/run.js: without LAIN_CONFIG_DIR it would delete the real accounts');
  const { App } = require('../../src/app');
  const qp = require('../../src/quotapause');
  const wb = require('../../src/workbench');
  const store = require('../../src/fabric/store');
  const out = { write() {}, on() {}, columns: 110, rows: 30, isTTY: false };
  const savedProvider = process.env.LAIN_PROVIDER;
  delete process.env.LAIN_PROVIDER;

  /** A window App whose submits are recorded; `state` is a pause already on the session. */
  function windowApp(state) {
    const app = new App({ out, interactive: false, cwd: tmpdir('qr-') });
    app._surfaceName = 'harness';
    const sent = [];
    app.submit = (text, opts) => { sent.push({ text, ...opts }); return Promise.resolve(null); };
    wb.of(app.session).quota = { state: 'QUOTA_PAUSED', lane: 'coding', auto: true, attempts: 0, at: Date.now(), ...state };
    return { app, sent };
  }

  try {
    await test('LIMITED TURN: every account limited → the task is paused with the earliest reset, and a resume is armed', async () => {
      try { fs.unlinkSync(store.file()); } catch { /* fresh */ }
      store.reset(); await fx.reset();
      const app = new App({ out, interactive: false, cwd: tmpdir('qr-') });
      app._surfaceName = 'harness';
      const [A, B] = await fx.codexAccounts(app, [{ name: 'Personal', email: 'a@example.com', models: SOL }, { name: 'Work', email: 'b@example.com', models: SOL }]);
      app.cfg.model = undefined; app.cfg.connection = undefined;
      store.setPolicy('codex', 'auto', null);
      const r = await require('../../src/sessionintel').choose(app, app.session, { lane: 'chat', family: 'codex', model: 'gpt-6-sol', effort: 'high' });
      assert.ok(r.ok, r.why);
      const soon = Date.now() + HOUR;
      fx.limit(app, A.id); fx.limit(app, B.id);
      const sv = require('../../src/sessionviews');   // Chat is the lane these fake accounts can answer on
      app.session.thread = 'chat'; app.session._botTurn = true; app.session._botOwnModel = true; sv.views(app.session).active = 'chat';
      await app.submit('Say ok.');
      const q = wb.of(app.session).quota;
      assert.ok(q && q.state === 'QUOTA_PAUSED' && q.lane === 'chat', `paused: ${JSON.stringify(q)}`);
      assert.ok(q.predictedReset > Date.now() + 50 * 60000 && qp.willResume(q), `the provider said 60 minutes: ${JSON.stringify(q)}`);
      store.recordQuota(A.id, { limited: { until: soon + 5 * HOUR, reason: 'rate limited' } });
      store.recordQuota(B.id, { limited: { until: soon, reason: 'rate limited' } });
      const lane = require('../../src/sessionintel').lane(app, app.session, 'chat').account;
      const own = lane === A.id ? soon + 5 * HOUR : soon;
      assert.strictEqual(qp.resetAt(app, { resumeAt: own }, 'chat'), soon, 'the first account to come back, not the last one tried');
      assert.strictEqual(qp.schedule(app), true, 'armed');
      qp.hold(app);
    });

    await test('SEVERAL WINDOWS: a refusal is stored on the account that ran, not on the one the lane now points at', async () => {
      store.reset(); await fx.reset();
      const app = new App({ out, interactive: false, cwd: tmpdir('qr-') });
      const [A, B] = await fx.codexAccounts(app, [{ name: 'Personal', email: 'a@example.com', models: SOL }, { name: 'Work', email: 'b@example.com', models: SOL }]);
      app.cfg.model = undefined; app.cfg.connection = undefined;
      store.setPolicy('codex', 'auto', null);
      const si = require('../../src/sessionintel');
      const r = await si.choose(app, app.session, { lane: 'chat', family: 'codex', model: 'gpt-6-sol', effort: 'high' });
      assert.ok(r.ok, r.why);
      const ran = si.lane(app, app.session, 'chat');
      assert.strictEqual(ran.account, A.id);
      const soon = Date.now() + HOUR;
      store.recordQuota(A.id, { limited: { until: soon, reason: 'rate limited' } });   // another window met A's limit first
      assert.strictEqual(si.lane(app, app.session, 'chat').account, B.id, 'the lane already resolves past A');
      const fb = require('../../src/fabric/fallback');
      const record = { lane: 'chat', providerFailure: { kind: 'RATE_LIMITED', connectionId: ran.route, resumeAt: soon } };
      const d = fb.onTurnLimited(app, record);
      assert.strictEqual(store.limitedNow(B.id), null, 'B was never asked, so B holds no limit');
      assert.ok(store.limitedNow(A.id));
      assert.deepStrictEqual([d && d.action, d && d.to.id], ['switched', B.id], 'and the task carries on with B');
      // BOTH FULL: the failure's own time belongs to A, so the earlier reset of B is still seen.
      store.recordQuota(B.id, { limited: { until: soon - HOUR / 2, reason: 'rate limited' } });
      assert.strictEqual(qp.resetAt(app, record.providerFailure, 'chat'), soon - HOUR / 2);
    });

    await test('RESET REACHED: the same task carries on once, as an automatic resume', async () => {
      const { app, sent } = windowApp({ predictedReset: Date.now() - 1000 });
      app.session.intel = { ...(app.session.intel || {}), pending: { lane: 'coding', kind: 'incompatible' } };
      qp.wake(app, app.session);
      assert.strictEqual(sent.length, 1);
      assert.deepStrictEqual([sent[0].sameTask, sent[0].from], [true, 'rate-limit-resume']);
      assert.strictEqual(app.session.intel.pending, null, 'the account question no longer blocks the lane');
      qp.wake(app, app.session);
      assert.strictEqual(sent.length, 1, 'never twice');
    });

    await test('NOT YET, HELD, REFUSED THREE TIMES, OR NO KNOWN RESET: nothing is sent', async () => {
      for (const st of [{ predictedReset: Date.now() + HOUR }, { predictedReset: Date.now() - 1, auto: false }, { predictedReset: Date.now() - 1, attempts: qp.MAX_ATTEMPTS }, { predictedReset: null }]) {
        const { app, sent } = windowApp(st);
        qp.wake(app, app.session);
        assert.strictEqual(sent.length, 0, JSON.stringify(st));
        qp.hold(app);
      }
    });

    await test('SURFACES: a one-off App (-p, a benchmark) is never resumed by itself', async () => {
      const { app } = windowApp({ predictedReset: Date.now() + HOUR });
      app._surfaceName = 'browser';
      assert.strictEqual(qp.schedule(app), false);
    });

    await test('RESTART: opening the session again arms the wait from disk; a turn that worked ends the pause', async () => {
      const { app } = windowApp({ predictedReset: Date.now() + HOUR });
      await new Promise((r) => setImmediate(r));   // the constructor's own adopt
      const real = qp.schedule; let armed = 0;
      qp.schedule = (a) => { armed += 1; return real(a); };
      try { app.adopt(app.session, { resumedFrom: app.session.id }); await new Promise((r) => setImmediate(() => setImmediate(r))); } finally { qp.schedule = real; }
      assert.strictEqual(armed, 1);
      qp.settle(app, { stopReason: 'end' });
      assert.strictEqual(wb.of(app.session).quota, null);
    });

    await test('A MONTHLY LIMIT: a 27-day countdown does not end at once (setTimeout overflow)', async () => {
      const ui = { enabled: true, app: { abort: new AbortController() }, _syncTicker() {}, refresh() {} };
      let ended = false;
      const p = require('../../src/ui/waiting').waitForReset(ui, Date.now() + 27 * 24 * HOUR).then((ok) => { ended = true; return ok; });
      await new Promise((r) => setTimeout(r, 40));
      assert.strictEqual(ended, false);
      ui.app.abort.abort();
      assert.strictEqual(await p, false, 'Esc still ends it');
    });
  } finally {
    await fx.reset();   // a fake account server left running holds the runner open
    if (savedProvider !== undefined) process.env.LAIN_PROVIDER = savedProvider;
  }
};
