'use strict';

/** `/rewind` — the prompt picker, or `/rewind undo` to take the last rewind back. */

function register({ define, DURING_TURN, C }) {
  define('/rewind', {
    surface: true,
    duringTurn: DURING_TURN.BLOCKED,
    args: '[undo]',
    desc: 'Rewind the chat to an earlier prompt, or undo the last rewind',
    run(app, { args }) {
      const sub = String(args && args[0] || '').toLowerCase();
      const core = require('./rewind');
      if (sub === 'undo') {
        const r = core.undo(app);
        if (!r.ok) {
          require('./ui/operation').say(app, r.why || 'Nothing to undo', 'warn');
          return;
        }
        if (app.ui && app.ui.enabled) {
          const value = String(r.input == null ? '' : r.input);
          if (app.input && typeof app.input.setLine === 'function') app.input.setLine(value);
          else app.ui.setInput(value, value.length);
          if (app.ui.story && typeof app.ui.story.endTurn === 'function') app.ui.story.endTurn();
          if (app.ui.screen) app.ui.screen.stickToBottom = true;
          app.ui.refresh();
        } else {
          app.render.write(C.green('  Rewind undone.') + C.dim('  The conversation is back.\n'));
        }
        return;
      }
      if (app.ui && app.ui.enabled) {
        const opened = require('./ui/rewind').open(app.ui);
        if (!opened) {
          app.render.notice('info', 'No prompts to rewind to yet.');
        }
        return;
      }
      const prompts = core.promptList(app);
      if (!prompts.length) {
        app.render.write(C.dim('  No prompts to rewind to yet.\n'));
        return;
      }
      app.render.write('\n' + C.bold('REWIND') + '\n');
      for (const p of prompts) {
        app.render.write(`  ${String(p.index + 1).padStart(2)}  ${p.preview}${C.dim('  ' + p.when)}\n`);
      }
      app.render.write(C.dim('\n  In the TUI: Esc Esc. Undo a rewind with /rewind undo.\n'));
    },
  });
}

module.exports = { register };
