'use strict';

/**
 * A MODEL CHOSEN MID-TURN SERVES THE NEXT STEP, CONTINUING FROM THE SAME STATE.
 *
 * Live, 2026-09-18: /model kr/claude-haiku-4.5 while sonnet was working. The
 * header switched at once; the rest of that turn (seven more requests) still
 * went to sonnet, because runTurn resolved its provider once, before step 1.
 */

const assert = require('assert');
const { test, tmpdir, writeScript } = require('../helpers');
const { runTurn } = require('../../src/turn');
const { Session } = require('../../src/session');
const turnswitch = require('../../src/turnswitch');

module.exports = async function () {
  await test('SWITCH: the step after a mid-turn /model uses the new model, with the full wire history', async () => {
    process.env.LAIN_PROVIDER = 'mock';
    process.env.LAIN_MOCK_SCRIPT = writeScript(tmpdir('switch-'), [
      { text: 'reading', tool_calls: [{ name: 'list_dir', input: { path: '.' } }] },
      { text: 'reading more', tool_calls: [{ name: 'list_dir', input: { path: '.' } }] },
      { text: 'done' },
    ]);
    const mockprovider = require('../../src/mockprovider');
    mockprovider._reset();
    const realChat = mockprovider.chat;
    const seen = [];
    mockprovider.chat = function patched(pc, messages, opts) { seen.push({ model: pc.model, n: messages.length }); return realChat.call(this, pc, messages, opts); };
    try {
      const session = new Session({ cwd: tmpdir('switch-cwd-') });
      let current = { model: 'model-A' };
      const notices = [];
      const opts = {
        cfg: { model: 'model-A' },
        cfgNow: () => current,
        steer: () => [],
        evidence: session.evidence,
        lifecycle: session.lifecycle,
      };
      let steps = 0;
      for await (const ev of runTurn(session, 'look around', opts)) {
        if (ev.type === 'notice') notices.push(ev.message);
        if (ev.type === 'tool_result' && ++steps === 1) current = { model: 'model-B' };   // the person switches during step 1
      }
      assert.deepStrictEqual(seen.map((s) => s.model), ['model-A', 'model-B', 'model-B'], JSON.stringify(seen));
      assert.ok(seen[1].n > seen[0].n, 'B receives the conversation so far, not a fresh start');
      assert.ok(notices.some((m) => /Model switched · model-A → model-B/.test(m)), notices.join(' | '));
    } finally {
      delete process.env.LAIN_PROVIDER;
      delete process.env.LAIN_MOCK_SCRIPT;
      mockprovider.chat = realChat;
      mockprovider._reset();
    }
  });

  await test('ABORT: Ctrl+C during a request is the person stopping it — no provider_failure, no availability strike', async () => {
    // Live, 2026-09-18: Ctrl+C while waiting for the model drew "ERROR — aborted",
    // "PROVIDER REFUSED — the provider stopped answering" and a "Provider
    // localhost is not answering: aborted" panel, and counted against the route.
    const mockprovider = require('../../src/mockprovider');
    const realChat = mockprovider.chat;
    const ac = new AbortController();
    mockprovider.chat = async function* hung() {
      ac.abort();
      const e = new Error('aborted'); throw e;   // what the transport surfaces once the socket is torn down
    };
    process.env.LAIN_PROVIDER = 'mock';
    try {
      const { Availability } = require('../../src/availability');
      const availability = new Availability();
      const session = new Session({ cwd: tmpdir('abort-cwd-') });
      const events = [];
      let record = null;
      for await (const ev of runTurn(session, 'fix it', { cfg: { model: 'm' }, signal: ac.signal, availability, steer: () => [], evidence: session.evidence, lifecycle: session.lifecycle })) {
        events.push(ev.type);
        if (ev.type === 'done') record = ev.record;
      }
      assert.ok(!events.includes('provider_failure'), events.join(','));
      assert.strictEqual(record.stopReason, 'aborted');
      assert.strictEqual(availability.getFor('mock', 'm').consecutiveFailures, 0, 'the route was not blamed');
    } finally {
      delete process.env.LAIN_PROVIDER;
      mockprovider.chat = realChat;
    }
  });

  await test('ABORT: what the model had already said stays on the screen and in the conversation', async () => {
    // Live, 2026-12-23: Esc while the answer streamed; the feed fell back to the prompt and the answer was gone.
    const mockprovider = require('../../src/mockprovider');
    const realChat = mockprovider.chat;
    const ac = new AbortController();
    mockprovider.chat = async function* cut() {
      yield { type: 'text', chunk: 'The loader reads ' };
      yield { type: 'text', chunk: 'HALFWAY_WORD' };
      ac.abort();
      throw new Error('aborted');
    };
    process.env.LAIN_PROVIDER = 'mock';
    try {
      const session = new Session({ cwd: tmpdir('abort-cwd-') });
      let record = null;
      for await (const ev of runTurn(session, 'explain it', { cfg: { model: 'm' }, signal: ac.signal, steer: () => [], evidence: session.evidence, lifecycle: session.lifecycle })) if (ev.type === 'done') record = ev.record;
      assert.strictEqual(record.stopReason, 'aborted');
      const feed = require('../../src/ui/conversation').activity({ session, width: 80 }).join('\n');
      assert.match(feed, /HALFWAY_WORD/, 'the settled feed still shows it');
      const last = session.messages[session.messages.length - 1];
      assert.deepStrictEqual([last.role, last.content], ['assistant', 'The loader reads HALFWAY_WORD'], 'and the next turn can continue from it');
    } finally {
      delete process.env.LAIN_PROVIDER;
      mockprovider.chat = realChat;
    }
  });

  await test('ABORT: a runtime agent (Claude Code, OpenCode) stopped mid-answer keeps what it said too', async () => {
    const rd = require('../../src/runtimedispatch'); const mi = require('../../src/modelinventory'); const rc = require('../../src/runtimeconnections');
    const cc = require('../../src/drivers/claudecode');
    const { App } = require('../../src/app');
    const app = new App({ out: { write() { return true; }, columns: 80, rows: 24, isTTY: false, on() {} }, interactive: false, cwd: tmpdir('abort-rt-') });
    const was = [mi.codingSelection, rc.rowFor, cc.agent];
    try {
      mi.codingSelection = () => ({ modelId: 'claude-code/opus', connectionId: null });
      rc.rowFor = () => ({ runtime: 'claude-code', roles: ['AGENT'], label: 'Opus' });
      cc.agent = async function* agent() {
        yield { type: 'text', chunk: 'So far: HALFWAY_WORD' };
        const e = new Error('cancelled'); e.cancelled = true; throw e;
      };
      let last = null;
      for await (const ev of rd.run(app, 'go', null, {})) last = ev;
      assert.strictEqual(last.record.stopReason, 'aborted');
      assert.match(require('../../src/ui/conversation').activity({ session: app.session, width: 80 }).join('\n'), /HALFWAY_WORD/);
      assert.strictEqual(app.session.messages[app.session.messages.length - 1].content, 'So far: HALFWAY_WORD');
    } finally { [mi.codingSelection, rc.rowFor, cc.agent] = was; }
  });

  await test('ABORT: Escape leaves every message on screen — apart, unfolded, and at once', async () => {
    const rd = require('../../src/runtimedispatch'); const mi = require('../../src/modelinventory'); const rc = require('../../src/runtimeconnections');
    const cc = require('../../src/drivers/claudecode'); const { App } = require('../../src/app');
    const { activity } = require('../../src/ui/conversation'); const { resolve } = require('../../src/ui/reveal');
    const draw = (session) => activity({ session, width: 90, reveal: (x, at) => resolve(x, at, Date.now()) }).join('\n').replace(/\x1b\[[0-9;]*m/g, '');
    const was = [mi.codingSelection, rc.rowFor, cc.agent];
    const N = 40;
    try {
      mi.codingSelection = () => ({ modelId: 'claude-code/opus', connectionId: null });
      rc.rowFor = () => ({ runtime: 'claude-code', roles: ['AGENT'], label: 'Opus' });
      for (const stop of [true, false]) {
        const app = new App({ out: { write() { return true; }, columns: 90, rows: 24, isTTY: false, on() {} }, interactive: false, cwd: tmpdir('abort-long-') });
        cc.agent = async function* agent() {
          for (let i = 0; i < N; i++) {
            yield { type: 'text', chunk: i % 5 === 2 ? `Now I'll check MSG${i}_.` : i % 5 === 3 ? `See MSG${i}_:\n\n\`\`\`js\nlet a = ${i};\n\`\`\`` : `MSG${i}_ keeps a value ` };
            if (i % 5 === 4) yield { type: 'text', chunk: 'that nothing clears.' };
            yield { type: 'runtime_tool', id: `c${i}`, name: 'mcp__lain__read_file', input: { path: `f${i}.js` } };
            yield { type: 'runtime_tool_result', id: `c${i}`, isError: false };
          }
          if (stop) { const e = new Error('cancelled'); e.cancelled = true; throw e; }
        };
        for await (const ev of rd.run(app, 'go', null, {})) void ev;
        const rows = draw(app.session).split('\n');
        for (let i = 0; i < N; i++) assert.ok(rows.some((r) => r.includes(`MSG${i}_`)), `message ${i} is drawn straight away (stopped: ${stop})`);
        assert.ok(!rows.some((r) => (r.match(/MSG\d+_/g) || []).length > 1), 'each message is its own paragraph');
        assert.ok(rows.some((r) => /MSG4_ keeps a value that nothing clears/.test(r)), 'pieces of one message stay one line');
      }
      // LAIN's own turn (Codex, API): what it said in earlier steps is not folded away by the stop either.
      const long = `The first reader is fine. ${'It reads the old value again and again. '.repeat(12)}TAIL_WORD ends it.`;
      const session = { turns: [{ userInput: 'go', stopReason: 'aborted', text: long, actions: [], narration: [{ step: 1, text: long }, { step: 2, text: 'Then this.' }] }] };
      assert.match(draw(session), /TAIL_WORD/);
    } finally { [mi.codingSelection, rc.rowFor, cc.agent] = was; }
  });

  await test('SWITCH: an unchanged selection is not a switch', () => {
    assert.strictEqual(turnswitch.next({ cfgNow: () => ({ model: 'a', effort: null }) }, { model: 'a' }, { model: 'a' }), null);
    assert.strictEqual(turnswitch.next({}, { model: 'a' }, { model: 'a' }), null, 'no reader, no switch');
  });
};
