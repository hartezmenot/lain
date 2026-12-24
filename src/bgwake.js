'use strict';

/**
 * A FINISHED BACKGROUND JOB STARTS THE NEXT TURN when the session is idle.
 *
 * bgdetach.rejoin only queues a result for the next request, and an idle session has no next request: the
 * result waited for the person to type. While a turn runs, nothing happens here — that turn's next step
 * carries the result, and submitclose.js asks again when it ends.
 */

const FROM = 'bg-complete';            // ui/phrasing.js names it on screen
const SETTLE_MS = 250;                 // jobs that end together are one turn
const RETRY_MS = 1500;                 // the session is busy or a panel is open: look again
const MAX_CHAIN = 10;                  // turns in a row with nobody typing, then it waits for the person

function fresh(session) {
  return ((session && session._bgResults) || []).filter((r) => r && !r.delivered && !r.cancelled);
}

/** Only the interactive terminal: `-p` waits for its own jobs (printwait.js), and a bot answers messages. */
function canWake(app) {
  return Boolean(app && app.interactive && app.ui && app.ui.enabled && !app.wantExit && typeof app.startPrimary === 'function');
}

function busy(app) {
  return Boolean(app.abort || app.dispatching > 0 || app.pendingAsk
    || (app.jobs && app.jobs.primary()) || (app.ui.panel && app.ui.panel.visible));
}

/** Why a wake must NOT follow the last turn, or null. The result stays queued for the person's next message. */
function heldBy(session) {
  const turns = (session && session.turns) || [];
  const last = turns[turns.length - 1];
  if (last && last.stopReason === 'aborted') return 'the person interrupted the last turn';
  if (last && last.providerFailure) return 'the provider failed the last turn';
  let chain = 0;
  for (let i = turns.length - 1; i >= 0 && turns[i] && turns[i].from === FROM; i--) chain += 1;
  return chain >= MAX_CHAIN ? `${MAX_CHAIN} background turns in a row` : null;
}

function prompt(results, running = false) {
  if (running) {
    return `${results}\n\nThis is news from background work that is STILL RUNNING; its result arrives by itself when it ends. Do not start it again, stop it or poll it. `
      + 'If the news calls for a next step, take it. Otherwise tell the person in one or two sentences what is happening and what they must or must not do now, then stop.';
  }
  return `${results}\n\nThis is background work you started. Continue the task with it; do not start a job again while it is still running. `
    + 'If nothing is left to do, report the result and stop.';
}

function schedule(app, session, delay = SETTLE_MS) {
  if (!canWake(app) || app._bgWakeTimer || !fresh(session).length) return false;
  app._bgWakeTimer = setTimeout(() => { app._bgWakeTimer = null; wake(app, session); }, delay);
  if (app._bgWakeTimer.unref) app._bgWakeTimer.unref();
  return true;
}

function wake(app, session) {
  // ANOTHER SESSION IS IN FRONT: the result stays with the one that started it.
  if (!canWake(app) || app.session !== session || !fresh(session).length) return null;
  if (busy(app)) { schedule(app, session, RETRY_MS); return null; }
  if (heldBy(session)) return null;
  const taken = session._bgResults.filter((r) => !r.delivered);
  const giveBack = () => { for (const r of taken) r.delivered = false; };
  // THE RESULT IS THE MESSAGE, so it stays in the conversation for every later step.
  const text = prompt(require('./bgdetach').takeContext(session), taken.every((r) => r.running));
  const job = app.startPrimary(text, { sameTask: true, from: FROM });
  if (!job) { giveBack(); return null; }
  // Another surface holds the session: nothing was sent.
  if (typeof job.wait === 'function') Promise.resolve(job.wait()).then(() => { if (job.result && job.result.held) giveBack(); }).catch(() => {});
  return job;
}

module.exports = { schedule, wake, heldBy, FROM, MAX_CHAIN, SETTLE_MS, RETRY_MS };
