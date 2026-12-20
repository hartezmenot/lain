'use strict';

/** `/lain` — WHAT THE PROJECT REMEMBERS ABOUT ITSELF. */

function register({ define, C }) {
  // `/lain`, and `/noema` — its name in the Noema era — as the same command.
  const spec = {
    surface: true,
    args: '[usage]',
    desc: 'What .lain remembers: verified facts, unfinished turns, and which features get used',
    run(app, { args = [] } = {}) {
      const ledger = require('./featureledger');
      const full = args[0] === 'usage';
      const usage = () => app.render.write(C.dim(`\n${indent(ledger.say(ledger.report(app), { full }).join(full ? '\n\n' : '\n'), '  ')}\n`));
      if (full) { usage(); return; }
      const root = app.session ? app.session.cwd : process.cwd();
      const folder = `${require('./projectmeta').name(root)}/`;
      const lainstore = require('./lainstore');
      const scratch = require('./scratch');

      const survey = lainstore.survey(root);
      if (!survey.exists) {
        app.render.write(C.dim(`\n  No ${folder} in this project yet — nothing has been recorded.\n`
          + '  Facts the model proves and unfinished turns are kept here.\n'));
        usage();
        return;
      }

      // THE SURVEY ITSELF: what exists and how fresh, before any content.
      const slots = Object.entries(survey.slots)
        .filter(([, s]) => s.present)
        .map(([name, s]) => `${name} (${Math.max(1, Math.round(s.bytes / 1024))}k, `
          + `${new Date(s.updatedAt).toISOString().slice(0, 10)})`);
      app.render.write(C.green(`\n  ${folder} — ${slots.length ? slots.join(' · ') : 'empty slots'}`));

      // WHAT IS DURABLY TRUE — promoted findings, with their evidence.
      const facts = scratch.facts(root);
      app.render.write(C.dim(`\n  -- memory: ${facts.length} verified fact(s) --`));
      for (const f of facts.slice(-10)) {
        app.render.write(C.dim(`    ${f.text}`));
        app.render.write(C.dim(`      evidence: ${f.evidence}`));
      }

      // UNFINISHED TURNS — the scratches no model came back for.
      const orphans = scratch.orphans(root, { exclude: app.session ? app.session.id : '' });
      if (orphans.length) {
        app.render.write(C.yellow(`\n  ${orphans.length} unfinished turn(s) left findings behind:`));
        for (const o of orphans.slice(-5)) app.render.write(indent(scratch.say(o), '  '));
        app.render.write(C.dim('    Their scratch is kept until the work is resumed or abandoned.\n'));
      } else {
        app.render.write(C.dim('\n  No unfinished turns.\n'));
      }
      usage();
    },
  };
  define('/lain', spec);
  define('/noema', { ...spec, desc: 'Same as /lain (its Noema-era name)' });
}

function indent(text, pad) {
  return String(text || '').split('\n').map((l) => (l ? pad + l : l)).join('\n');
}

module.exports = { register };
