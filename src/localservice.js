'use strict';

/** THE LOCAL MODEL STARTS AFTER LAIN — a model is gigabytes off the same disk LAIN opens from, so the screen comes first.
 *  `local.strata.service` in config.json names the person's own systemd user service (Linux). LAIN asks for it once the
 *  screen is up and no panel (the --resume picker, a trust question) is waiting, and never when a server already answers:
 *  these services stop each other. It is never stopped by LAIN; it outlives the window and other sessions use it. */

const { spawn } = require('child_process');

const SETTLE_MS = 2000;
const UNIT = /^[A-Za-z0-9][\w.@-]*\.service$/;

function unit(app) {
  const s = ((app && app.cfg && app.cfg.local) || {}).strata || {};
  return UNIT.test(String(s.service || '')) ? s.service : null;
}

async function answering(app, fetchFn) {
  try { return (await fetchFn(`${require('./local/strata').endpoint(app).url}/models`, { signal: AbortSignal.timeout(1000) })).status > 0; } catch { return false; }
}

function systemctl(name) {
  const child = spawn('systemctl', ['--user', 'start', '--no-block', name], { stdio: 'ignore', detached: true });
  child.on('error', () => { /* no systemd: the model stays the person's to start */ });
  child.unref();
}

/** Called when the surface is up. Returns whether a start was scheduled; the work happens later and never blocks. */
function startAfter(app, { settleMs = SETTLE_MS, run = systemctl, fetchFn = fetch, platform = process.platform } = {}) {
  const name = unit(app);
  if (!name || platform !== 'linux' || app._localService) return false;
  app._localService = 'waiting';
  const later = () => { const t = setTimeout(tick, settleMs); if (t.unref) t.unref(); };
  const tick = async () => {
    if (app.wantExit) { app._localService = 'left'; return; }
    if (app.ui && app.ui.panel && app.ui.panel.visible) { later(); return; }
    if (await answering(app, fetchFn)) { app._localService = 'already'; return; }
    app._localService = 'started'; run(name);
  };
  later();
  return true;
}

module.exports = { startAfter, unit };
