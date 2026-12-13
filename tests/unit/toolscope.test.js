'use strict';

/**
 * LANE-SCOPED TOOL SETS — the Chat view is described with a core subset, the Coding lane with the full set it had
 * before, and anything whose lane is not positively Chat (no session, a terminal turn, a bot turn, a subagent child)
 * with the full set. Selection is a pure function of the lane: registry order preserved, identical bytes across calls
 * and across execution profiles. Only the ADVERTISEMENT changes; dispatch (`execute`) and its Chat-view refusal of
 * mutating tools are untouched, and a kept tool's schema JSON is byte-identical to the coding lane's.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');

// The previous full set, in registry order (tools/core.js CORE — the same list simpletools.test.js pins).
const CORE = ['read_file', 'grep', 'glob', 'list_dir', 'edit_file', 'write_file', 'apply_patch', 'shell', 'job_status', 'job_stop', 'web_fetch', 'ask_user', 'todo_write', 'exit_plan', 'memory', 'Agent', 'Skill', 'tool_search', 'call_tool'];
// Coding-only doors a Chat turn could never run (execute refuses mutating tools in the Chat view), in registry order.
const DROPPED_IN_CHAT = ['edit_file', 'write_file', 'apply_patch', 'job_stop', 'Agent'];

module.exports = async function () {
  const tools = require('../../src/tools');
  const { App } = require('../../src/app');
  const out = { write() {}, on() {}, columns: 100, rows: 30, isTTY: false };
  const mk = () => new App({ out, interactive: false, cwd: tmpdir('scope-') });
  const namesOf = (app, session) => tools.schemas(app, { turn: true, session }).map((s) => s.name);
  const estTokens = (list) => Math.round(list.reduce((a, t) => a + JSON.stringify(t).length, 0) / 4);

  await test('CHAT ⊊ FULL: the Chat view drops exactly the coding-only mutators, and keeps the reading/searching/web core', () => {
    const app = mk();
    app.session.thread = 'coding';
    const coding = namesOf(app, app.session);
    app.session.thread = 'chat';
    const chat = namesOf(app, app.session);
    assert.ok(chat.length < coding.length, `chat (${chat.length}) is a proper subset of coding (${coding.length})`);
    for (const n of chat) assert.ok(coding.includes(n), `${n} advertised in chat is in the full set`);
    assert.deepStrictEqual(coding.filter((n) => !chat.includes(n)), DROPPED_IN_CHAT, 'what chat drops, in registry order');
    for (const kept of ['read_file', 'grep', 'glob', 'list_dir', 'shell', 'job_status', 'web_fetch', 'ask_user', 'tool_search', 'call_tool']) {
      assert.ok(chat.includes(kept), `chat keeps ${kept}`);
    }
    // Registry order preserved: chat is a subsequence of coding, never a re-sort.
    let at = -1;
    for (const n of chat) { const next = coding.indexOf(n, at + 1); assert.ok(next > at, `${n} stays in registry order`); at = next; }
    // The saving is real, measured the way docs/BENCHMARK.md estimates it.
    app.session.thread = 'coding';
    const codingTokens = estTokens(tools.schemas(app, { turn: true, session: app.session }));
    app.session.thread = 'chat';
    const chatTokens = estTokens(tools.schemas(app, { turn: true, session: app.session }));
    assert.ok(chatTokens < codingTokens, `chat schema tokens (${chatTokens}) < coding (${codingTokens})`);
  });

  await test('CODING == PREVIOUS FULL SET: names, and every kept schema byte-identical to the coding lane\'s', () => {
    const app = mk();
    app.session.thread = 'coding';
    const codingSchemas = tools.schemas(app, { turn: true, session: app.session });
    assert.deepStrictEqual(codingSchemas.map((s) => s.name), CORE);
    app.session.thread = 'chat';
    const byName = new Map(codingSchemas.map((s) => [s.name, JSON.stringify(s)]));
    for (const s of tools.schemas(app, { turn: true, session: app.session })) {
      assert.strictEqual(JSON.stringify(s), byName.get(s.name), `${s.name}: same schema JSON in both lanes`);
    }
  });

  await test('MACHINERY/DEFAULT == FULL: no session, no thread, Coding thread and a bot turn all keep the whole set', () => {
    const app = mk();
    assert.deepStrictEqual(tools.schemas(null).map((s) => s.name).sort(), tools.names(null).slice().sort(), 'no session: described == dispatchable');
    app.session.thread = null;
    assert.deepStrictEqual(namesOf(app, app.session), CORE, 'a terminal turn (no lane) is the full set');
    app.session._botTurn = true;   // botroute.js: the IDE bot runs with thread "coding" — not positively Chat.
    assert.deepStrictEqual(namesOf(app, app.session), CORE, 'a bot turn keeps the full set');
    app.session._botTurn = false;
    assert.strictEqual(tools.inChatLane(null), false);
    assert.strictEqual(tools.inChatLane({}), false);
    assert.strictEqual(tools.inChatLane({ thread: 'coding' }), false);
    assert.strictEqual(tools.inChatLane({ thread: 'chat' }), true);
  });

  await test('SUBAGENTS UNCHANGED: a child session (no thread) keeps its type\'s set, never the chat diet', async () => {
    const app = mk();
    const { Session } = require('../../src/session');
    const explore = new Session({ cwd: app.session.cwd }); explore._agentType = 'explore';
    const shown = namesOf(app, explore);
    assert.ok(shown.includes('read_file') && !shown.includes('write_file') && !shown.includes('shell') && !shown.includes('Agent'), shown.join(','));
    const general = new Session({ cwd: app.session.cwd }); general._agentType = 'general';
    assert.deepStrictEqual(namesOf(app, general), CORE.filter((n) => n !== 'Agent'), 'general: the full set minus Agent, as before');
  });

  await test('DETERMINISTIC: same bytes across calls, interleaved lanes and every execution profile', () => {
    const app = mk();
    const profile = require('../../src/profile');
    const snap = () => JSON.stringify(tools.schemas(app, { turn: true, session: app.session }));
    app.session.thread = 'chat';
    const chatBase = snap();
    assert.strictEqual(snap(), chatBase, 'chat: identical on a second call');
    app.session.thread = 'coding';
    const codingBase = snap();
    app.session.thread = 'chat';
    assert.strictEqual(snap(), chatBase, 'chat again after a coding call: unchanged (no sticky mutation)');
    for (const p of ['FAST', 'NORMAL', 'ECO']) {
      profile.set(app.session, p);
      assert.strictEqual(snap(), chatBase, `chat under ${p}: same bytes`);
      app.session.thread = 'coding';
      assert.strictEqual(snap(), codingBase, `coding under ${p}: same bytes`);
      app.session.thread = 'chat';
    }
  });

  await test('DIALECT: the diet composes with the model\'s own tool names (turn.js renders after schemas())', () => {
    const dialect = require('../../src/discipline/dialect');
    const app = mk();
    const rendered = (model) => dialect.forTurn(app.session, tools.schemas(app, { turn: true, session: app.session }), model, {}).map((s) => s.name);
    app.session.thread = 'chat';
    const glm = rendered('glm-5.3');
    assert.ok(glm.includes('bash') && !glm.includes('shell') && !glm.includes('str_replace'), `glm chat: ${glm.join(',')}`);
    const claude = rendered('claude-x');
    assert.ok(claude.includes('Read') && claude.includes('Bash') && !claude.includes('Edit') && !claude.includes('Write'), `claude chat: ${claude.join(',')}`);
    app.session.thread = 'coding';
    assert.ok(rendered('glm-5.3').includes('str_replace'), 'coding glm still gets its edit alias');
  });

  await test('EXECUTION UNCHANGED: chat still reads and discovers; a dropped mutator is still refused, not silently run', async () => {
    const app = mk();
    const dir = app.session.cwd;
    fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n');
    app.session.thread = 'chat';
    const ctx = { app, cwd: dir, session: app.session };
    const read = await tools.execute('read_file', { path: 'a.txt' }, ctx);
    assert.ok(!read.isError && /hello/.test(read.output), read.output);
    const found = await tools.execute('tool_search', { query: 'file size line count' }, ctx);
    assert.match(found.output, /file_info/, 'tool_search discovery still works in chat');
    const write = await tools.execute('write_file', { path: 'b.txt', content: 'nope' }, ctx);
    assert.ok(write.isError && /CHAT_VIEW_READ_ONLY/.test(write.output), write.output);
    assert.strictEqual(fs.existsSync(path.join(dir, 'b.txt')), false, 'nothing was written');
    assert.deepStrictEqual(tools.names(app), CORE, 'the dispatchable set is the full set in every lane');
  });
};
