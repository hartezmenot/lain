'use strict';

/** QUOTA PAUSE, A CONTINUE THAT RE-CHECKS NOW, AND THE RESUME LAIN MAKES BY ITSELF WHEN THE LIMIT RESETS. */

const wb = require('./workbench');

const GRACE_MS = 5000;                     // after the stated reset, so the provider's clock has passed it too
const BUSY_MS = 2000;                      // a turn or a panel is in the way: look again
const HOP_MS = 6 * 3600 * 1000;            // long waits go in hops: setTimeout overflows past 24.8 days and drifts over a sleep
const MAX_ATTEMPTS = 3;                    // automatic resumes refused in a row, then it waits for the person
const LATE_MS = 12 * 3600 * 1000;          // reopened later than this after the reset: the person presses Continue
const timers = new Map();                  // session id -> timer, one per session however many Apps hold it

/** When a limit on this lane ends: the failure's own time, or the first account to come back when LAIN may switch by itself. */
function resetAt(app, f, lane) {
  const own = Number(f.resumeAt) > Date.now() ? Number(f.resumeAt) : Number(f.retryAfterMs) > 0 ? Date.now() + Number(f.retryAfterMs) : null;
  try {
    const l = require('./sessionintel').lane(app, app.session, lane);
    const idx = require('./fabric/index');
    const store = require('./fabric/store');
    const fam = idx.family(app, l.family);
    const who = require('./fabric/fallback').refusedBy(app, l, f);   // the failure's own time is this account's, no other's
    const until = (a) => {
      const lim = store.limitedNow(a.id);
      if (lim && lim.until) return lim.until;
      const full = (a.quota || []).filter((w) => w.usedPercent >= 100 && w.resetsAt > Date.now()).map((w) => w.resetsAt);
      return full.length ? Math.max(...full) : null;
    };
    const rows = idx.eligible(app, l.family, l.model, l.effort).filter((x) => x.account.id === who || (fam.policy === store.POLICY.AUTO && x.limited));
    const times = rows.map((x) => (x.account.id === who && own) || until(x.account)).filter(Boolean);
    if (times.length) return Math.min(...times);
  } catch { /* the failure's own time stands */ }
  return own;
}

function pause(app, record) {
  const s = app.session;
  const f = (record && record.providerFailure) || {};
  const lane = require('./fabric/fallback').laneOfTurn(app, record);
  const q = {
    state: 'QUOTA_PAUSED', at: Date.now(),
    provider: f.provider || null, connectionId: f.connectionId || null, model: f.model || (app.cfg && app.cfg.model) || null,
    lane, predictedReset: resetAt(app, f, lane), auto: true,
    why: String(f.message || f.kind || 'rate limited').slice(0, 300), attempts: ((wb.of(s).quota && wb.of(s).quota.attempts) || 0),
  };
  wb.of(s).quota = q;
  try { s.save(); } catch { /* in memory */ }
  schedule(app);
  return q;
}

/** Surfaces that stay open: the interactive terminal and the window. `-p`, the bot and one-off Apps never resume by themselves. */
function canResume(app) {
  if (!app || !app.session || app.session.cowork || app.wantExit) return false;
  return Boolean(app.interactive && app.ui && app.ui.enabled) || require('./surfacehandoff').surfaceOf(app) === 'harness';
}

function paused(session) { const q = session && session.workbench && session.workbench.quota; return q && q.state === 'QUOTA_PAUSED' ? q : null; }

/** Will LAIN resume this pause by itself? */
function willResume(q) { return Boolean(q && q.state === 'QUOTA_PAUSED' && q.auto && q.predictedReset && (q.attempts || 0) < MAX_ATTEMPTS); }

function disarm(id) { const t = timers.get(id); if (t) { clearTimeout(t); timers.delete(id); } }

/** ARM THE RESUME — after a pause, and again when a session is opened (App.adopt): the wait is on disk, not only in this process. */
function schedule(app, delay = null) {
  if (!canResume(app)) return false;
  const s = app.session;
  const q = paused(s);
  disarm(s.id);
  if (!willResume(q) || Date.now() - q.predictedReset > LATE_MS) return false;
  const left = delay == null ? q.predictedReset + GRACE_MS - Date.now() : delay;
  const t = setTimeout(() => { timers.delete(s.id); wake(app, s); }, Math.min(HOP_MS, Math.max(0, left)));
  if (t.unref) t.unref();
  timers.set(s.id, t);
  return true;
}

/** THE LIMIT HAS RESET: the same task carries on. */
function wake(app, session, { now = Date.now() } = {}) {
  // ANOTHER SESSION IS IN FRONT: opening this one again arms it again.
  if (app.session !== session || !canResume(app) || !willResume(paused(session))) return null;
  const q = paused(session);
  if (now < q.predictedReset) { schedule(app); return null; }
  const panel = app.ui && app.ui.panel;
  // NOBODY ANSWERED "wait or change model?" before the reset: waiting is what happened.
  if (panel && panel.visible && panel.frame && panel.frame.limitWait) { panel.close(panel.frame.limitWait); schedule(app, BUSY_MS); return null; }
  if (app.abort || app.dispatching > 0 || app.pendingAsk || (app.jobs && app.jobs.primary()) || (panel && panel.visible)) { schedule(app, BUSY_MS); return null; }
  if (session.intel) session.intel.pending = null;   // "switch or wait?" is answered by the reset
  wb.of(session).quota = { ...q, state: 'RESUMING', attempts: (q.attempts || 0) + 1 };
  const text = require('./ratelimit').RESUME_PROMPT;
  const from = 'rate-limit-resume';
  const back = () => { const c = wb.of(session).quota; if (c && c.state === 'RESUMING') { wb.of(session).quota = { ...c, state: 'QUOTA_PAUSED', auto: false }; } };
  try {
    if (app.ui && app.ui.enabled) { app.ui.noteActor('note', 'the rate limit reset — carrying on'); const job = app.startPrimary(text, { sameTask: true, from }); if (!job) back(); return job; }
    if (q.lane === 'chat') return require('./harnessapp/botroute').start(app, text, { role: 'bot', via: 'ide', reason: from });
    require('./sessionviews').views(session).active = 'coding';
    session.thread = 'coding';
    return Promise.resolve(app.submit(text, { sameTask: true, from })).catch(back);
  } catch { back(); return null; }
}

/** The person took over (Esc on the countdown, another model): nothing resumes by itself. */
function hold(app) { const q = paused(app.session); if (q) q.auto = false; disarm(app.session.id); }

/** A TURN ENDED WITHOUT A LIMIT on the paused lane: the pause is over. */
function settle(app, record) {
  const q = app.session && app.session.workbench && app.session.workbench.quota;
  if (!q || (q.lane && q.lane !== require('./fabric/fallback').laneOfTurn(app, record))) return;
  app.session.workbench.quota = null;
  disarm(app.session.id);
  try { app.session.save(); } catch { /* in memory */ }
}

function status(app) { return wb.of(app.session).quota || { state: 'RUNNING' }; }

/** Refresh what LAIN can read about the route's account, without a model call. */
async function recheck(app, q) {
  const notes = [];
  try { if (q.connectionId) { app.availability.retry(q.connectionId); notes.push(`cleared LAIN's hold on ${q.connectionId}`); } } catch { /* no availability */ }
  // ▶ CONTINUE IS THE PERSON ASKING: the stored account limits go too, so the resume is a real request (limitprobe.js).
  for (const what of require('./limitprobe').forget(app, app.session)) notes.push(`cleared LAIN's hold on ${what}`);
  const model = String(q.model || '');
  try {
    if (/^claude-code\//.test(model)) { await require('./runtimeadapters').report(app, 'claude-code', { refresh: true }); notes.push('refreshed Claude Code'); }
    const ai = require('./accountinstances');
    const acct = ai.list(app).find((v) => q.connectionId && (q.connectionId === v.id || String(q.connectionId).startsWith(`${v.id}:`)));
    if (acct) { await ai.refresh(app, acct.id); notes.push(`refreshed ${acct.display_name}`); }
  } catch (e) { notes.push(`refresh: ${e.message}`); }
  return notes;
}

/** ▶ CONTINUE. Re-check now, then resume the same task on the Coding thread. `submitFn` is for tests; the default submits through the one door. */
async function resume(app, { submitFn = null } = {}) {
  const s = app.session;
  const w = wb.of(s);
  const q = w.quota;
  if (!q || q.state !== 'QUOTA_PAUSED') return { ok: false, why: 'the task is not paused on a provider limit' };
  if (app.abort && !app.abort.signal.aborted) return { ok: false, why: 'a turn is already running' };
  disarm(s.id);
  const notes = await recheck(app, q);
  q.attempts = (q.attempts || 0) + 1;
  q.lastCheck = { at: Date.now(), notes };
  w.quota = { ...q, state: 'RESUMING' };
  const sv = require('./sessionviews');
  sv.views(s).active = 'coding';
  s.thread = 'coding';
  const text = require('./ratelimit').RESUME_PROMPT;
  const run = submitFn || ((t) => app.submit(t, { sameTask: true, from: 'rate-limit-resume' }));
  Promise.resolve(run(text)).then(() => {
    // STILL REFUSED: submitclose paused it again with the provider's new answer.
    if (wb.of(s).quota && wb.of(s).quota.state === 'RESUMING') wb.of(s).quota = null;
  }).catch(() => { if (wb.of(s).quota && wb.of(s).quota.state === 'RESUMING') wb.of(s).quota = { ...q, state: 'QUOTA_PAUSED' }; });
  return { ok: true, resumed: true, notes, predictedReset: q.predictedReset, ignoredPrediction: Boolean(q.predictedReset && q.predictedReset > Date.now()) };
}

module.exports = { pause, status, resume, recheck, schedule, wake, hold, settle, willResume, resetAt, HOP_MS, MAX_ATTEMPTS };
