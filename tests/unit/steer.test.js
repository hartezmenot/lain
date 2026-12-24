'use strict';

/**
 * `/steer` — CORRECTING WORK THAT IS ALREADY RUNNING.
 *
 * The failure modes this must not have: starting a second task, discarding the
 * one in flight, arriving in the middle of a tool call, or quietly doing
 * nothing. A steer is queued and delivered by the turn loop between steps —
 * immediately before it builds the next request — and it must be visible in the
 * conversation the model actually receives, not merely recorded somewhere.
 */

const assert = require('assert');
const { test, tmpdir } = require('../helpers');

const { runTurn } = require('../../src/turn');
const { Session } = require('../../src/session');

/** A two-step scripted turn, so there IS a "between steps" to land in. */
function mockCfg(steps) {
  return {
    provider: 'mock',
    model: 'mock-model',
    _mockScript: steps,
  };
}

module.exports = async function () {
  await test('STEER: the instruction reaches the model between steps, as the user', async () => {
    process.env.LAIN_PROVIDER = 'mock';
    process.env.LAIN_MOCK_SCRIPT = require('../helpers').writeScript(tmpdir('steer-'), [
      { text: 'first', tool_calls: [{ name: 'list_dir', input: { path: '.' } }] },
      { text: 'second' },
    ]);
    try {
      const session = new Session({ cwd: tmpdir('steer-cwd-') });
      const queue = ['stop editing and read the logs first'];
      const notices = [];
      for await (const ev of runTurn(session, 'do the thing', {
        cfg: {}, steer: () => queue.splice(0, queue.length),
      })) {
        if (ev.type === 'notice') notices.push(ev);
      }
      const steered = session.messages.filter((m) => m._steer);
      assert.strictEqual(steered.length, 1, 'delivered exactly once, not per step');
      assert.strictEqual(steered[0].role, 'user', 'a correction is the USER speaking');
      assert.match(steered[0].content, /⚑ USER STEER: stop editing and read the logs first/);
      const n = notices.find((x) => x.steer);
      assert.ok(n && n.text === 'stop editing and read the logs first', 'the screen is handed the person\'s words, marked as a steer');
    } finally {
      delete process.env.LAIN_PROVIDER;
      delete process.env.LAIN_MOCK_SCRIPT;
    }
  });

  await test('STEER ON SCREEN: drawn as the person\'s message — USER STEER (USER DECISION for a decision word), never a NOTE — live and after the turn', async () => {
    const conv = require('../../src/ui/conversation');
    const T = require('../../src/ui/text');
    const draw = (o) => conv.activity({ width: 100, ...o }).map((l) => T.strip(String(l)));
    const live = draw({ session: { turns: [] }, liveUser: 'fix the tests', liveTyped: true, liveActions: [],
      liveNotes: [{ text: 'use the integration tier', level: 'info', steer: true, after: 0 }, { text: 'stop', level: 'info', steer: true, after: 0 }] });
    assert.ok(live.some((l) => /^\s*USER STEER · use the integration tier/.test(l)), live.join('\n'));
    assert.ok(live.some((l) => /^\s*USER DECISION · stop/.test(l)), live.join('\n'));
    assert.ok(live.some((l) => /^\s*USER · fix the tests/.test(l)), 'the message itself stays USER');
    assert.ok(!live.some((l) => /NOTE|steer:/.test(l)), live.join('\n'));
    const done = draw({ session: { turns: [{ userInput: 'fix the tests', typed: true, text: 'done', steerTexts: [{ step: 0, text: 'use the integration tier' }] }] } });
    assert.ok(done.some((l) => /^\s*USER STEER · use the integration tier/.test(l)), done.join('\n'));
  });

  await test('STEER: an empty queue costs nothing and says nothing', async () => {
    process.env.LAIN_PROVIDER = 'mock';
    process.env.LAIN_MOCK_SCRIPT = require('../helpers').writeScript(tmpdir('steer2-'), [{ text: 'done' }]);
    try {
      const session = new Session({ cwd: tmpdir('steer2-cwd-') });
      let calls = 0;
      const notices = [];
      for await (const ev of runTurn(session, 'x', { cfg: {}, steer: () => { calls += 1; return []; } })) {
        if (ev.type === 'notice') notices.push(ev.message);
      }
      assert.ok(calls >= 1, 'the loop does ask');
      assert.ok(!session.messages.some((m) => m._steer));
      assert.ok(!notices.some((n) => /STEER/.test(n)));
    } finally {
      delete process.env.LAIN_PROVIDER;
      delete process.env.LAIN_MOCK_SCRIPT;
    }
  });

  await test('STEER: queueing records it on the task, so a resumed session still has it', () => {
    const { App } = require('../../src/app');
    const app = new App({ out: { write() {}, on() {}, columns: 96, isTTY: false }, interactive: false, cwd: process.cwd() });
    app.session.task = new (require('../../src/task').Task)('build the thing');
    assert.strictEqual(app.queueSteer('  '), false, 'an empty steer is not a steer');
    assert.strictEqual(app.queueSteer('use the existing logger'), true);
    // THE QUEUE CARRIES A MODE NOW. A steer defaults to WAIT — delivered once
    // the work in flight has finished — and a second Enter promotes it to NOW,
    // which lands at the next step. What this test is about is unchanged: the
    // text reaches the queue.
    assert.deepStrictEqual(app.steerQueue, [{ text: 'use the existing logger', mode: 'WAIT' }]);
    assert.match(app.session.task.steers[app.session.task.steers.length - 1].text, /existing logger/);
  });

  const out = () => ({ write() { return true; }, on() {}, columns: 96, rows: 24, isTTY: false });

  await test('STEER NOW: a second Enter while the model is only talking ends that reply, keeps it, and is answered next', async () => {
    const { App } = require('../../src/app');
    const mock = require('../../src/mockprovider'); const real = mock.chat;
    const app = new App({ out: out(), interactive: false, cwd: tmpdir('steer-now-') });
    let calls = 0; let wire = null;
    process.env.LAIN_PROVIDER = 'mock';
    mock.chat = async function* chat(pc, messages, opts) {
      calls += 1;
      if (calls > 1) { wire = JSON.stringify(messages); yield { type: 'text', chunk: 'Right, logs.' }; return; }
      yield { type: 'text', chunk: 'A long HALFWAY_WORD' };
      app.queueSteer('read the logs'); app.promoteSteers();
      if (opts.signal.aborted) throw new Error('aborted');
      yield { type: 'text', chunk: ' NEVER_REACHED' };
    };
    try {
      let record = null;
      for await (const ev of runTurn(app.session, 'explain', { app, cfg: { model: 'm' }, steer: () => require('../../src/steerqueue').takeNow(app) })) if (ev.type === 'done') record = ev.record;
      assert.strictEqual(calls, 2);
      assert.strictEqual(record.stopReason, 'end');
      assert.match(wire, /HALFWAY_WORD[\s\S]*USER STEER: read the logs/);
      assert.ok(!/NEVER_REACHED/.test(record.text) && /HALFWAY_WORD/.test(record.text));
      assert.deepStrictEqual(app.steerQueue, []);
      assert.ok(!app._cutReply, 'nothing is left to cut once the request is over');
    } finally { delete process.env.LAIN_PROVIDER; mock.chat = real; }
  });

  await test('STEER NOW: a Claude Code turn gets it on its next tool result, once', async () => {
    const rd = require('../../src/runtimedispatch'); const mi = require('../../src/modelinventory'); const rc = require('../../src/runtimeconnections');
    const cc = require('../../src/drivers/claudecode');
    const { App } = require('../../src/app');
    const app = new App({ out: out(), interactive: false, cwd: tmpdir('steer-rt-') });
    const was = [mi.codingSelection, rc.rowFor, cc.agent];
    const got = []; let system = '';
    try {
      mi.codingSelection = () => ({ modelId: 'claude-code/opus', connectionId: null });
      rc.rowFor = () => ({ runtime: 'claude-code', roles: ['AGENT'], label: 'Opus' });
      cc.agent = async function* agent(a, o) {
        system = o.system;
        const call = async (id) => {
          const r = await fetch(o.mcp.url, { method: 'POST', headers: { 'x-lain-token': o.mcp.token }, body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'list_dir', arguments: { path: '.' } } }) });
          got.push((await r.json()).result.content[0].text);
        };
        app.queueSteer('can wait');
        for (const id of [1, 2]) {
          yield { type: 'runtime_tool', id, name: 'mcp__lain__list_dir', input: { path: '.' } };
          if (id === 1) { app.promoteSteers(); app.queueSteer('for later'); }
          await call(id);
          yield { type: 'runtime_tool_result', id };
        }
        yield { type: 'text', chunk: 'Done.' };
      };
      const evs = [];
      for await (const ev of rd.run(app, 'go', null, { steer: () => require('../../src/steerqueue').takeNow(app) })) evs.push(ev);
      const tag = /<(user-steer-\w+)>\ncan wait\n<\/\1>$/.exec(got[0]);
      assert.ok(tag, got[0]);
      assert.ok(system.includes(`<${tag[1]}>`), 'the model is told what the tag is');
      assert.ok(!/user-steer/.test(got[1]), 'once');
      assert.deepStrictEqual(app.waitingSteers(), ['for later'], 'one that was not promoted still waits');
      assert.strictEqual(evs.filter((e) => e.steer).length, 1, 'and it is drawn as the person\'s message');
      assert.ok(app.session.messages.some((m) => m._steer && /can wait/.test(m.content)));
    } finally { [mi.codingSelection, rc.rowFor, cc.agent] = was; }
  });

  await test('STEER NOW: two Enters read in one go are two Enters, not a pasted blank line', () => {
    const { Input } = require('../../src/input'); const { PassThrough } = require('stream');
    const s = new PassThrough(); s.isTTY = true;
    const input = new Input({ stdin: s, stdout: { write() {} } }); input.echo = false;
    const seen = [];
    input.on('input', (e) => seen.push(e.text)); input.on('key', (k) => seen.push(`<${k}>`));
    input._onData('hello'); input._onData('\r\r');
    assert.deepStrictEqual(seen, ['hello', '<enter>']);
  });

  await test('STEER: it is SAFE during a turn — that is the entire point of it', () => {
    const commands = require('../../src/commands');
    assert.ok(commands.REGISTRY.has('/steer'));
    assert.strictEqual(commands.blockedDuringTurn('/steer'), false,
      'a command that can only be blocked while a turn runs would never run at all');
  });
};
