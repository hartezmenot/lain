'use strict';

/** `/compact`: the cheap model writes the structured summary; the history becomes it plus the last exchanges (S8). */
function register({ define, DURING_TURN, C, FLASH_MS }) {
  define('/compact', {
    flashMs: FLASH_MS,   // a receipt, not an inspector - see FLASH_MS
    surface: true,
    duringTurn: DURING_TURN.BLOCKED,
    desc: 'Summarise the conversation so far and keep the last exchanges (a cheap model call)',
    async run(app) {
      const r = await require('./compactor').maybe(app.session, require('./sessionviews').turnCfg(app, app.session), { force: true });
      app.render.write((r ? `  ${require('./compactor').line(r)}` : C.dim('  Nothing to compact yet (or the summary could not be written).')) + '\n');
    },
  });
  // `/autocompact [on|off]`: earlier auto-compaction. On = ECO profile (compacts at 60% of the
  // window instead of 80%, tighter tool output); off = NORMAL (80%). No arg shows the current setting.
  // Takes effect from the next LAIN start (commands register at boot); queueProfile applies it at the
  // next checkpoint when a turn is running.
  define('/autocompact', {
    flashMs: FLASH_MS,
    surface: true,
    args: '[on|off]',
    desc: 'Auto-compaction: on = ECO (cache-keeper: compact at 92% of the window, tighter tool output); off = NORMAL (80%); no arg shows the setting',
    async run(app, { args } = {}) {
      const prof = require('./profile');
      const compactor = require('./compactor');
      const arg = String((args && args[0]) || '').toLowerCase();
      const cfg = () => require('./sessionviews').turnCfg(app, app.session);
      if (arg !== 'on' && arg !== 'off') {
        const p = prof.of(app.session, app.cfg);
        let eff = null;
        try { eff = require('./provider').resolve(require('./sessionviews').turnCfg(app, app.session)).lainEffort || null; } catch { eff = null; }
        const at = Math.round(prof.compactAt(p, eff, cfg().compactAtOverride) * 100);
        app.render.write(C.dim(`  autocompact ${p === 'ECO' ? 'on' : 'off'} · profile ${p} · compacts at ${at}% of the window · /autocompact on|off to change\n`));
        return;
      }
      const want = arg === 'on' ? 'ECO' : 'NORMAL';
      const r = require('./runstrategy').queueProfile(app, want);
      try { app.session.save(); } catch { /* still applies in memory */ }
      if (app.ui && app.ui.enabled) app.ui.refresh();
      app.render.write(C.dim(`  autocompact ${arg} · ${want}${r.queued ? ' queued — applies at the next checkpoint' : ''} · compaction runs before the next send when due; /compact forces it now\n`));
    },
  });
}

module.exports = { register };
