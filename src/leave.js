'use strict';

/** QUITTING WITH WORK IN THE BACKGROUND — keep it running, kill it, or stay. Asked for Ctrl+C twice, /exit and /quit alike. */

/** Ctrl+C on the question itself and once more: leave now. The shells are kept, because nothing is lost that way. */
const INSIST_MS = 2000;

const KEEP = 'Run in background (reattaches when you resume this session)';   // no dash: askframes.js reads one as a hidden explanation

const KILL = 'Kill and quit';
const STAY = 'Stay in LAIN';

const named = (j) => String(j.label || j.request || j.command || '').replace(/\s+/g, ' ').trim().slice(0, 60);
const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

/** What is running, split by whether it can go on without LAIN. */
function work(app) {
  const shells = app._jobs && typeof app._jobs.running === 'function' ? app._jobs.running() : [];
  const others = app.jobs && typeof app.jobs.running === 'function' ? app.jobs.running().filter((j) => !j.primary) : [];
  return { keep: shells.filter((j) => j.keepable), lose: [...shells.filter((j) => !j.keepable), ...others] };
}

/** Resolves to 'keep', 'stop', or null to stay. */
async function ask(app) {
  const { keep, lose } = work(app);
  if (!keep.length && !lose.length) return 'stop';
  // NOBODY CAN ANSWER. A closed terminal keeps what can be kept; a pipe ends its jobs, as it always has.
  if (!app.ui || !app.ui.enabled || app.inputClosed) return app.input && app.input.isTTY ? 'keep' : 'stop';
  if (app._leaveDismissedAt && Date.now() - app._leaveDismissedAt < INSIST_MS) return 'keep';
  const lines = [`${count(keep.length + lose.length, 'background task')} still running: ${[...keep, ...lose].map(named).join(' · ')}`];
  if (keep.length && lose.length) lines.push(`These cannot run without LAIN and stop either way: ${lose.map(named).join(' · ')}`);
  else if (lose.length) lines.push('This work cannot run without LAIN, so quitting stops it.');
  const options = keep.length ? [KEEP, KILL, STAY] : [KILL, STAY];
  const picked = await app.ui.ask(require('./ui/panel').askAdapter({ question: lines.join('\n'), options, title: 'QUIT LAIN' }));
  if (picked === KEEP) return 'keep';
  if (picked === KILL) return 'stop';
  app._leaveDismissedAt = Date.now();
  return null;
}

module.exports = { ask, work, KEEP, KILL, STAY, INSIST_MS };
