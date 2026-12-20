'use strict';

/** REWIND — pick a prompt, restore or summarize the chat, and undo it. */

const assert = require('assert');
const { test, tmpdir } = require('../helpers');

function quiet(app) {
  app.render.write = () => {};
  app.render.notice = () => {};
  app.render.turnSummary = () => {};
  app.render.nl = () => {};
  return app;
}

function fixture() {
  const { App } = require('../../src/app');
  const app = quiet(new App({ interactive: false, cwd: tmpdir('rewind-') }));
  app.session.turns = [
    { turnId: 't1', userInput: 'first prompt', startedAt: new Date().toISOString(), text: 'one' },
    { turnId: 't2', userInput: 'second prompt', startedAt: new Date().toISOString(), text: 'two' },
    { turnId: 't3', userInput: 'third prompt', startedAt: new Date().toISOString(), text: 'three' },
  ];
  app.session.messages = [
    { role: 'user', content: 'first prompt' },
    { role: 'assistant', content: 'answer one' },
    { role: 'user', content: 'second prompt' },
    { role: 'assistant', content: 'answer two' },
    { role: 'user', content: 'third prompt' },
    { role: 'assistant', content: 'answer three' },
  ];
  app.session.actors = [{ kind: 'external', text: 'older note', afterTurns: 1 }, { kind: 'external', text: 'later note', afterTurns: 2 }];
  return app;
}

module.exports = async function () {
  const core = require('../../src/rewind');

  await test('REWIND: lists every prompt in order with the full text', () => {
    const app = fixture();
    const list = core.promptList(app);
    assert.deepStrictEqual(list.map((p) => p.text), ['first prompt', 'second prompt', 'third prompt']);
    assert.deepStrictEqual(list.map((p) => p.index), [0, 1, 2]);
  });

  await test('REWIND: restore conversation removes the chosen prompt and later turns, and undo puts them back', () => {
    const app = fixture();
    const r = core.restoreConversation(app, 1);
    assert.strictEqual(r.ok, true, r.why);
    assert.strictEqual(r.prompt, 'second prompt', 'the chosen prompt is handed back for the input');
    assert.deepStrictEqual(app.session.messages.map((m) => m.content), ['first prompt', 'answer one']);
    assert.deepStrictEqual(app.session.turns.map((t) => t.turnId), ['t1']);
    assert.deepStrictEqual(app.session.actors.map((a) => a.text), ['older note']);
    assert.strictEqual(core.undoLabel(app) != null, true, 'the rewind can be undone');
    const u = core.undo(app);
    assert.strictEqual(u.ok, true, u.why);
    assert.strictEqual(app.session.messages.length, 6);
    assert.strictEqual(app.session.turns.length, 3);
    assert.strictEqual(app.session.actors.length, 2);
  });

  await test('REWIND: summarize up to here compacts only what came before the prompt', () => {
    const app = fixture();
    const before = app.session.messages.length;
    const r = core.summarizeUpTo(app, 1);
    assert.strictEqual(r.ok, true, r.why);
    assert.strictEqual(app.session.turns.length, 3, 'the visible turns stay');
    assert.ok(app.session.messages.length < before, 'the context got smaller');
    assert.match(app.session.messages[0].content, /<summary of the earlier conversation>/);
    assert.match(app.session.messages[0].content, /second prompt/, 'the selected prompt and later stay intact');
    assert.strictEqual(app.session.messages[1].content, 'answer two', 'the later messages are unchanged');
    assert.strictEqual(core.undo(app).ok, true);
    assert.strictEqual(app.session.messages.length, before, 'undo restores the context');
  });

  await test('REWIND: summarize from here compacts from the prompt onward and returns the prompt', () => {
    const app = fixture();
    const r = core.summarizeFrom(app, 1);
    assert.strictEqual(r.ok, true, r.why);
    assert.strictEqual(r.prompt, 'second prompt');
    assert.deepStrictEqual(app.session.turns.map((t) => t.turnId), ['t1']);
    assert.strictEqual(app.session.messages[0].content, 'first prompt');
    assert.strictEqual(app.session.messages[1].content, 'answer one');
    assert.match(app.session.messages[app.session.messages.length - 1].content, /<summary of the earlier conversation>/);
    assert.strictEqual(core.undo(app).ok, true);
    assert.strictEqual(app.session.turns.length, 3, 'undo restores the removed turns');
  });

  await test('REWIND: after a compaction, prompts map to their own messages and the summary survives a restore', () => {
    const app = fixture();
    app.session.messages = [
      { role: 'user', content: '<summary of the earlier conversation>\n## Goal\n- first prompt\n</summary>\n\nsecond prompt' },
      { role: 'assistant', content: 'answer two' },
      { role: 'user', content: 'third prompt' },
      { role: 'assistant', content: 'answer three' },
    ];
    assert.deepStrictEqual(core.promptsFor(app.session).map((p) => p.start), [-1, 0, 2]);
    assert.strictEqual(core.summarizeFrom(app, 0).ok, false, 'there is nothing left of a compacted prompt to summarize');
    const gone = core.restoreConversation(app, 0);
    assert.deepStrictEqual([gone.ok, app.session.messages.length, app.session.turns.length], [true, 0, 0], 'before the first prompt there was nothing');
    assert.strictEqual(core.undo(app).ok, true);
    const r = core.restoreConversation(app, 1);
    assert.strictEqual(r.ok, true, r.why);
    assert.strictEqual(r.prompt, 'second prompt', 'the summary is not put on the input');
    assert.strictEqual(app.session.messages.length, 1);
    assert.match(app.session.messages[0].content, /- first prompt/, 'the earlier turns are still summarized');
  });

  await test('REWIND: a short prompt is not mistaken for a longer one that starts the same', () => {
    const app = fixture();
    app.session.turns = [{ turnId: 'a', userInput: 'fix' }, { turnId: 'b', userInput: 'fix the tests' }];
    app.session.messages = [{ role: 'user', content: 'fix the tests' }, { role: 'assistant', content: 'done' }];
    assert.deepStrictEqual(core.promptsFor(app.session).map((p) => p.start), [-1, 0]);
  });

  await test('REWIND: a tool result dropped by a rewind can still be retrieved', () => {
    const app = fixture();
    app.session.messages.splice(3, 0,
      { role: 'assistant', content: '', tool_calls: [{ id: 'r1', name: 'read_file', arguments: '{"path":"a.js"}' }] },
      { role: 'tool', tool_call_id: 'r1', content: 'BODY' });
    assert.strictEqual(core.summarizeFrom(app, 1).ok, true);
    assert.strictEqual(app.session.retainedResults.find((e) => e.id === 'r1').content, 'BODY');
  });

  await test('REWIND: Esc Esc opens the prompt picker when idle with an empty input', () => {
    const { Screen } = require('../../src/ui/layout');
    const { InteractionPanel } = require('../../src/ui/panel');
    const keys = require('../../src/ui/keys');
    const app = fixture();
    const out = { columns: 90, rows: 30, isTTY: true, write() {}, on() {}, removeListener() {} };
    const panel = new InteractionPanel();
    const screen = new Screen({ out, panel });
    screen.enter();
    try {
      const state = { session: app.session, transcript: [], liveActions: [], liveNarration: [] };
      screen.state = state;
      screen.draw();
      const ui = {
        enabled: true, panel, screen, app,
        refresh() { screen.state = state; screen.draw(); },
        setInput() {},
        dismissCompletion() {},
        story: { endTurn() {} },
      };
      assert.strictEqual(keys.handleKey(ui, 'escape'), false, 'one Esc is not rewind');
      assert.strictEqual(keys.handleKey(ui, 'escape'), true, 'the second Esc opens it');
      assert.strictEqual(panel.visible, true, 'the prompt picker is open');
      assert.match(panel.frame.title, /Rewind/);
      assert.ok(panel.items.some((it) => it.prompt && it.prompt.text === 'third prompt'));
      assert.ok(screen.lastFeedLines.userTurnAt && Object.keys(screen.lastFeedLines.userTurnAt).length >= 3,
        'the feed records which row each turn prompt landed on');
    } finally { screen.leave(); }
  });

  await test('REWIND: picking a prompt and Restore conversation closes the picker and puts the prompt on the input', () => {
    const { Screen } = require('../../src/ui/layout');
    const { InteractionPanel } = require('../../src/ui/panel');
    const keys = require('../../src/ui/keys');
    const app = fixture();
    let line = '';
    app.input = { line: '', setLine(v) { line = String(v); this.line = line; } };
    const out = { columns: 90, rows: 30, isTTY: true, write() {}, on() {}, removeListener() {} };
    const panel = new InteractionPanel();
    const screen = new Screen({ out, panel });
    screen.enter();
    try {
      const state = { session: app.session, transcript: [], liveActions: [], liveNarration: [] };
      screen.state = state;
      screen.draw();
      const ui = {
        enabled: true, panel, screen, app,
        refresh() { screen.state = state; screen.draw(); },
        setInput(text, cursor) { screen.inputText = String(text || ''); screen.inputCursorAt = cursor == null ? screen.inputText.length : cursor; },
        submitTypedAnswer() { return false; },
        dismissCompletion() {}, story: { endTurn() {} },
      };
      keys.handleKey(ui, 'escape');
      keys.handleKey(ui, 'escape');
      assert.strictEqual(panel.visible, true);
      assert.strictEqual(keys.handleKey(ui, 'enter'), true, 'Enter opens the action menu');
      assert.match(panel.frame.title, /Rewind to prompt 3/);
      assert.strictEqual(keys.handleKey(ui, 'enter'), true, 'Enter chooses Restore conversation');
      assert.strictEqual(panel.visible, false, 'the picker closes');
      assert.strictEqual(line, 'third prompt', 'the chosen prompt is copied to the input');
      assert.strictEqual(app.session.turns.length, 2, 'the prompt and its answer are gone from the chat');
      assert.strictEqual(core.undo(app).ok, true, 'and the user can undo the rewind');
      assert.strictEqual(app.session.turns.length, 3);
    } finally { screen.leave(); }
  });

  await test('REWIND: a prompt compacted out of the context still restores, from the saved turns', () => {
    const app = fixture();
    app.session.messages = [{ role: 'user', content: 'first prompt' }, { role: 'user', content: '[4 earlier messages folded]', elided: 'folded' }];
    const r = core.restoreConversation(app, 2);
    assert.strictEqual(r.ok, true, r.why);
    assert.strictEqual(r.compacted, true);
    assert.deepStrictEqual(app.session.turns.map((t) => t.turnId), ['t1', 't2']);
    assert.deepStrictEqual(app.session.messages.map((m) => m.content), ['first prompt', 'one', 'second prompt', 'two']);
    assert.strictEqual(core.undo(app).ok, true);
    assert.strictEqual(app.session.messages.length, 2);
  });

  await test('REWIND: a message stored without its pasted picture bytes is still found between its neighbours', () => {
    const app = fixture();
    app.session.turns[1].userInput = 'second \u0001PNG prompt';
    assert.deepStrictEqual(core.promptsFor(app.session).map((p) => p.start), [0, 2, 4]);
  });

  await test('REWIND: a turn LAIN started itself is not offered as a prompt', () => {
    const app = fixture();
    app.session.turns[1].from = 'bg-complete';
    assert.deepStrictEqual(core.promptList(app).map((p) => p.index), [0, 2]);
  });

  /** Two turns that edited files: t2 changes a.txt and creates b.txt, t3 changes a.txt again. */
  function edited() {
    const fs = require('fs'); const path = require('path');
    const app = fixture(); const at = (n) => path.join(app.session.cwd, n);
    fs.writeFileSync(at('a.txt'), 'one');
    const edit = (turn, n, text) => { const e = app.checkpoints.capture(turn, [at(n)]); fs.writeFileSync(at(n), text); app.checkpoints.settle(e); };
    edit('t2', 'a.txt', 'two'); edit('t2', 'b.txt', 'new'); edit('t3', 'a.txt', 'three');
    const read = (n) => { try { return fs.readFileSync(at(n), 'utf8'); } catch { return null; } };
    return { app, read, write: (n, t) => fs.writeFileSync(at(n), t) };
  }

  await test('REWIND: code and conversation go back together, and undo brings both again', () => {
    const { app, read } = edited();
    const r = core.restoreConversation(app, 1, { code: true });
    assert.strictEqual(r.ok, true, r.why);
    assert.strictEqual(r.files.length, 2);
    assert.deepStrictEqual([read('a.txt'), read('b.txt'), app.session.turns.length], ['one', null, 1]);
    assert.strictEqual(core.undo(app).ok, true);
    assert.deepStrictEqual([read('a.txt'), read('b.txt'), app.session.turns.length, app.checkpoints.entries.length], ['three', 'new', 3, 3]);
    assert.strictEqual(core.restoreConversation(app, 2, { code: true }).ok, true, 'and the checkpoints still work');
    assert.strictEqual(read('a.txt'), 'two');
  });

  await test('REWIND: a file changed outside LAIN stops the whole rewind, before anything is written', () => {
    const { app, read, write } = edited();
    write('b.txt', 'mine');
    const r = core.restoreConversation(app, 1, { code: true });
    assert.strictEqual(r.ok, false);
    assert.match(r.why, /b\.txt changed outside/);
    assert.deepStrictEqual([read('a.txt'), read('b.txt'), app.session.turns.length], ['three', 'mine', 3]);
    assert.strictEqual(core.restoreConversation(app, 1).ok, true, 'the conversation alone can still go back');
    assert.strictEqual(read('a.txt'), 'three');
  });

  await test('REWIND: Esc Esc is NOT rewind while a turn is running — Esc stays interrupt', () => {
    const { Screen } = require('../../src/ui/layout');
    const { InteractionPanel } = require('../../src/ui/panel');
    const keys = require('../../src/ui/keys');
    const app = fixture();
    app.abort = new AbortController();
    const out = { columns: 90, rows: 30, isTTY: true, write() {}, on() {}, removeListener() {} };
    const panel = new InteractionPanel();
    const screen = new Screen({ out, panel });
    screen.enter();
    try {
      const state = { session: app.session, transcript: [], liveActions: [], liveNarration: [] };
      screen.state = state;
      screen.draw();
      const ui = {
        enabled: true, panel, screen, app,
        refresh() { screen.state = state; screen.draw(); },
        setInput() {}, dismissCompletion() {}, story: { endTurn() {} },
      };
      assert.strictEqual(keys.handleKey(ui, 'escape'), false);
      assert.strictEqual(keys.handleKey(ui, 'escape'), false);
      assert.strictEqual(panel.visible, false, 'the running turn keeps Esc as interrupt');
    } finally { screen.leave(); }
  });

  await test('STATUS: a running background shell waits instead of saying DONE', () => {
    const status = require('../../src/ui/status');
    const lastTurn = { stopReason: 'end', toolCalls: 2, filesChanged: 1 };
    const running = status.liveState({ lastTurn, background: { shell: 1, monitor: 0, agent: 0, preview: 0, check: 0 } }, Date.now());
    assert.strictEqual(running.word, 'WAITING');
    assert.match(running.detail, /1 shell still running/);
    const idle = status.liveState({ lastTurn, background: { shell: 0, monitor: 0, agent: 0, preview: 0, check: 0 } }, Date.now());
    assert.strictEqual(idle.word, 'DONE');
  });

  await test('REWIND: clicking the scroll hint returns to the newest output', () => {
    const { Screen } = require('../../src/ui/layout');
    const mouse = require('../../src/ui/mouse');
    const app = fixture();
    // Make the feed long enough to scroll.
    const turns = [];
    for (let i = 0; i < 30; i++) {
      turns.push({
        userInput: 'prompt ' + i, text: 'answer', narration: [{ step: 0, text: 'line ' + i }],
        actions: [{ name: 'edit_file', target: 'f' + i + '.js', ok: true }],
      });
    }
    app.session.turns = turns;
    const out = { columns: 90, rows: 24, isTTY: true, write() {}, on() {}, removeEventListener() {} };
    const s = new Screen({ out });
    s.enter();
    try {
      s.state = { session: app.session, transcript: [], liveActions: [], liveNarration: [] };
      s.draw();
      s.scrollWorkspace(-20);
      assert.strictEqual(s.stickToBottom, false, 'scrolled up');
      assert.ok(s.rowMap.hintRow > 0 && s.rowMap.hintCol > 0, 'the hint has a click target');
      const ui = { enabled: true, screen: s, panel: { visible: false }, app: { input: null }, refresh() {} };
      assert.strictEqual(mouse.handleMouse(ui, { kind: 'press', x: s.rowMap.hintCol + 2, y: s.rowMap.hintRow }), true);
      assert.strictEqual(s.stickToBottom, true, 'clicking the hint follows live again');
      assert.strictEqual(s.rowMap.jumpRow, 0, 'nothing to jump to at the end');
      s.scrollWorkspace(-20);
      assert.strictEqual(s.rowMap.jumpRow, s.rowMap.feedStart + s.rowMap.feedRows - 1, 'the last feed row offers the way down');
      assert.strictEqual(mouse.handleMouse(ui, { kind: 'press', button: 0, x: 40, y: s.rowMap.jumpRow }), true);
      assert.strictEqual(s.stickToBottom, true, 'and a click on it goes there');
    } finally { s.leave(); }
  });
};
