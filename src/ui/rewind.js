'use strict';

/** THE REWIND PICKER — Esc Esc shows the prompts; Enter shows the actions. */

const { KIND, MODE, pad, clip } = require('./panel');
const core = require('../rewind');

/** Scroll the conversation so the chosen prompt is visible. */
function scrollToPrompt(ui, index) {
  const screen = ui && ui.screen;
  const lines = screen && screen.lastFeedLines;
  const map = lines && lines.userTurnAt;
  if (!map) return;
  let row = null;
  for (const key of Object.keys(map)) {
    if (Number(map[key]) === index) { row = Number(key); break; }
  }
  if (row == null) return;
  screen.jumpToRow(row);
}

function setInput(ui, text) {
  const app = ui.app;
  const value = String(text == null ? '' : text);
  if (app && app.input && typeof app.input.setLine === 'function') {
    app.input.setLine(value);
    if (ui.screen && ui.screen.inputText !== value && typeof ui.setInput === 'function') {
      ui.setInput(value, value.length);
    }
  } else if (typeof ui.setInput === 'function') {
    ui.setInput(value, value.length);
  }
}

function settle(ui, result) {
  const app = ui.app;
  if (result && result.prompt != null) setInput(ui, result.prompt);
  else if (result && result.input != null) setInput(ui, result.input);
  if (ui.story && typeof ui.story.endTurn === 'function') ui.story.endTurn();
  if (typeof ui.dismissCompletion === 'function') ui.dismissCompletion();
  if (ui.screen) ui.screen.stickToBottom = true;
  ui.refresh();
  let msg = null;
  if (result && result.ok) {
    if (result.kind === 'restore') {
      const n = (result.files || []).length;
      msg = `Rewound to before this prompt${n ? ` · ${n} file${n === 1 ? '' : 's'} put back` : ''} · /rewind undo`;
    }
    else if (result.kind === 'summarize-from') msg = 'Summarized from here · /rewind undo';
    else if (result.kind === 'summarize-up') msg = 'Summarized up to here · /rewind undo';
    else if (result.undone) msg = 'Rewind undone';
  }
  if (msg) require('./operation').say(app, msg, 'info');
}

function actionsAdapter(ui, prompt) {
  const n = require('../rewindfiles').filesFrom(ui.app, prompt.index).length;
  const items = [
    ...(n ? [{ label: `Restore code and conversation — ${n} file${n === 1 ? '' : 's'} LAIN edited since go back too`, value: 'both' }] : []),
    { label: 'Restore conversation — prompt goes back on the input', value: 'restore' },
    { label: 'Summarize from here — compact this prompt and later', value: 'from' },
    { label: 'Summarize up to here — compact all prompts before this one', value: 'up' },
    { label: 'Never mind — keep the conversation', value: 'never' },
  ];
  return {
    title: `Rewind to prompt ${prompt.index + 1}${n ? '' : ' — no file edits to undo'}`,
    kind: KIND.FILE_PICKER,
    mode: MODE.EXPANDED,
    items,
    cursor: 0,
    footer: '↑↓ choose · Enter confirm · Esc back',
    onSelect(item) {
      if (!item || item.value === 'never') return { back: true };
      let r;
      if (item.value === 'both') r = core.restoreConversation(ui.app, prompt.index, { code: true });
      else if (item.value === 'restore') r = core.restoreConversation(ui.app, prompt.index);
      else if (item.value === 'from') r = core.summarizeFrom(ui.app, prompt.index);
      else r = core.summarizeUpTo(ui.app, prompt.index);
      if (!r || !r.ok) {
        require('./operation').say(ui.app, (r && r.why) || 'Rewind failed', 'warn');
        return { back: true };
      }
      settle(ui, r);
      return { close: item.value };
    },
    onEscape: () => ({ back: true }),
  };
}

/** Open the prompt list. Returns false when there is nothing to show. */
function open(ui) {
  if (!ui || !ui.enabled) return false;
  const app = ui.app;
  if (app && app.abort) return false;
  const prompts = core.promptList(app);
  const undo = core.undoLabel(app);
  const entries = [];
  if (undo) entries.push({
    label: `↩ Undo last rewind — ${clip(undo, 40)}`,
    value: '__undo',
    undo: true,
  });
  if (undo && prompts.length) entries.push({ label: '', selectable: false });
  if (!prompts.length) {
    if (!undo) {
      require('./operation').say(app, 'No prompts to rewind to yet', 'info');
      return false;
    }
  } else {
    for (const p of prompts) {
      entries.push({
        label: `${pad(String(p.index + 1), 3)}${clip(p.preview, 56)}  ${p.when}`,
        value: p.index,
        prompt: p,
      });
    }
  }
  let cursor = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].prompt) { cursor = i; break; }
  }
  const adapter = {
    title: `Rewind   ${prompts.length} prompt${prompts.length === 1 ? '' : 's'}`,
    kind: KIND.FILE_PICKER,
    mode: MODE.EXPANDED,
    items: entries,
    cursor,
    footer: '↑↓ choose a prompt · Enter actions · Esc cancel',
    onSelect(item) {
      if (!item) return undefined;
      if (item.undo) {
        const r = core.undo(ui.app);
        if (!r.ok) {
          require('./operation').say(ui.app, r.why || 'Nothing to undo', 'warn');
          return { close: null };
        }
        settle(ui, { ...r, undone: true });
        return { close: '__undo' };
      }
      if (item.prompt) return { push: actionsAdapter(ui, item.prompt) };
      return undefined;
    },
    onCursor(item) {
      if (item && item.prompt) scrollToPrompt(ui, item.prompt.index);
    },
  };
  ui.panel.open(adapter);
  ui.refresh();
  const cur = entries[ui.panel.cursor];
  if (cur && cur.prompt) scrollToPrompt(ui, cur.prompt.index);
  return true;
}

module.exports = { open, actionsAdapter, scrollToPrompt };
