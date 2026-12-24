'use strict';

/** `/harness`, `/artifacts`, `/env` — the harness at the terminal. */

const path = require('path');

/** Enough rows to see the shape of a run; never the whole flight recorder. */
const TIMELINE_ROWS = 24;
const ARTIFACT_ROWS = 20;

function harnessOf(app) { return require('./harnesslink').harnessFor(app); }

function tone(C, state) {
  if (state === 'PASSED') return C.green(state);
  if (state === 'FAILED') return C.yellow(state);
  if (state === 'INCONCLUSIVE') return C.yellow(state);
  if (state === 'RUNNING' || state === 'VERIFYING') return C.cyan(state);
  return C.dim(state);
}

function row(app, k, v) { app.render.write('  ' + String(k).padEnd(14) + v + '\n'); }

/** THE OPERATIONAL SUMMARY — what is LAIN doing, and what proves it. */
function status(app, C) {
  const h = harnessOf(app);
  const snap = h.snapshot();
  if (!snap.task) {
    app.render.write(C.dim('  No harness task yet.\n'));
    return;
  }
  const t = snap.task;
  app.render.write('\n' + C.bold(`LAIN TASK ${t.id}`) + '\n');
  app.render.write(C.dim('  ' + '─'.repeat(46)) + '\n');
  row(app, 'title', t.title);
  row(app, 'state', tone(C, t.state) + (t.reason ? C.dim(` — ${t.reason}`) : ''));
  if (t.causedBy) row(app, 'caused by', C.dim(t.causedBy));
  for (const p of snap.processes) {
    row(app, 'process', `${p.name} ${p.port ? `:${p.port} ` : ''}${p.status} ${p.health === 'HEALTHY' ? C.green(p.health) : C.dim(p.health)}`);
  }
  const v = t.verification;
  if (v) {
    row(app, 'verification', `${tone(C, v.verdict)}  ${v.passed} passed · ${v.failed} failed · ${v.inconclusive} inconclusive`);
    if (v.why) app.render.write(C.dim(`                 ${String(v.why).slice(0, 90)}\n`));
  } else {
    row(app, 'verification', C.dim('nothing has been proved yet'));
  }
  row(app, 'evidence', `${t.artifacts} artifact(s) · ${t.events} event(s) · ${t.observations} observation(s)`);
  if (t.attempts > 1) row(app, 'attempts', String(t.attempts));
  if (!snap.persisted) app.render.write(C.dim('  (persistence off — nothing is being written to disk)\n'));
}

function timeline(app, C, taskId = null) {
  const h = harnessOf(app);
  const rows = h.timeline(taskId, { limit: TIMELINE_ROWS });
  if (!rows.length) { app.render.write(C.dim('  Nothing has happened yet.\n')); return; }
  app.render.write('\n' + C.bold('Timeline') + '\n');
  for (const r of rows) app.render.write(`  ${C.dim(r.time)}  ${r.text}\n`);
}

async function doctor(app, C) {
  // ONE REPORT, TWO DOORS.
  const h = harnessOf(app);
  const rows = await h.doctor();
  const { Harness } = require('./harness');
  const text = require('./harnessreport').render(rows, Harness.summarise(rows));
  for (const line of text.split(String.fromCharCode(10))) {
    // The marks carry the meaning; colour only makes them easier to scan, and
    // its absence on a pipe costs nothing.
    if (line.includes('✓')) app.render.write(line.replace('✓', C.green('✓')) + String.fromCharCode(10));
    else if (line.includes('✗') || line.startsWith('  CORE PROBLEM')) app.render.write(C.yellow(line) + String.fromCharCode(10));
    else if (line.includes('○')) app.render.write(C.dim(line) + String.fromCharCode(10));
    else app.render.write(line + String.fromCharCode(10));
  }
}

function capabilities(app, C) {
  const h = harnessOf(app);
  const groups = h.registry.byEffect(app);
  app.render.write('\n' + C.bold('Capabilities') + C.dim('  (side effect → what can do it)') + '\n');
  for (const [effect, names] of Object.entries(groups)) {
    const approval = h.registry.POLICY[effect];
    app.render.write(`  ${String(effect).padEnd(13)}${approval === 'REQUIRED' ? C.yellow('approval required') : C.dim('automatic')}\n`);
    app.render.write(C.dim(`    ${names.join(', ')}\n`));
  }
}

function surfaces(app, C) {
  app.render.write('\n' + C.bold('Surfaces') + C.dim('  — every one reads the same task state') + '\n');
  const remote = (() => { try { return require('./remotecontrol').status(); } catch { return null; } })();
  row(app, 'remote', remote && remote.connected ? C.green(`connected as ${remote.identity || 'unknown'}`) : C.dim('not connected'));
}

function artifacts(app, C, rest) {
  const h = harnessOf(app);
  const arg = String(rest || '').trim();
  const [verb, ...more] = arg.split(/\s+/).filter(Boolean);
  // THE LATEST TASK, NOT THE ACTIVE ONE.
  const active = h.runtime.latest();
  if (verb === 'open' || verb === 'show') {
    const id = more[0];
    const taskId = more[1] || (active && active.id);
    if (!id || !taskId) { app.render.write(C.dim('  Usage: /artifacts open <artifact-id> [task-id]\n')); return; }
    const bytes = h.runtime.store.bytes(taskId, id);
    if (!bytes) { app.render.write(C.dim(`  No artifact ${id} for ${taskId}.\n`)); return; }
    // TEXT IS SHOWN; BYTES ARE NAMED. Printing a PNG into a terminal is the
    // classic way to leave a session with a broken character set.
    const rec = h.runtime.store.index(taskId).find((a) => a.id === id);
    if (rec && /screenshot|png|jpg/i.test(`${rec.kind}${rec.name}`)) {
      app.render.write(C.dim(`  ${rec.bytes} bytes of image at ${rec.path}\n`));
      return;
    }
    app.render.write('\n' + bytes.toString('utf8').slice(0, 8000) + '\n');
    return;
  }
  const taskId = verb || (active && active.id);
  if (!taskId) { app.render.write(C.dim('  No task to show artifacts for.\n')); return; }
  const list = h.runtime.store.index(taskId);
  if (!list.length) { app.render.write(C.dim(`  No artifacts kept for ${taskId} yet.\n`)); return; }
  app.render.write('\n' + C.bold(`Artifacts`) + C.dim(`  ${taskId} · ${h.runtime.store.dirFor(taskId)}`) + '\n');
  for (const a of list.slice(-ARTIFACT_ROWS)) {
    app.render.write(`  ${String(a.id).padEnd(26)}${String(a.kind).padEnd(14)}${String(a.bytes).padStart(8)}  ${path.basename(a.path)}\n`);
    if (a.note) app.render.write(C.dim(`    ${String(a.note).slice(0, 88)}\n`));
  }
  app.render.write(C.dim('  /artifacts open <id> to read one\n'));
}

async function env(app, C, rest) {
  const h = harnessOf(app);
  const what = String(rest || '').trim().toLowerCase();
  // THE EXECUTION-ENVIRONMENT SECTIONS
  const words = String(rest || '').trim().split(/\s+/).filter(Boolean);
  if (words[0] === 'chromium' || words[0] === 'vm') {
    await require('./envcommand').sections(app, C, words);
    return;
  }
  if (!what) await require('./envcommand').sections(app, C, []);
  if (!what || what === 'processes' || what === 'ports') {
    const procs = h.processes.list();
    app.render.write('\n' + C.bold('Processes') + '\n');
    if (!procs.length) app.render.write(C.dim('  none managed by this session\n'));
    for (const p of procs) {
      const j = p.toJSON();
      app.render.write(`  ${String(j.name).padEnd(14)}${String(j.status).padEnd(10)}${j.port ? `:${j.port}` : '     '}  ${j.pid ? `pid ${j.pid}` : ''}  ${C.dim(j.healthWhy || '')}\n`);
    }
  }
  if (!what || what === 'browser') {
    const b = await h.browser.availability();
    app.render.write('\n' + C.bold('Browser') + '\n');
    app.render.write(`  ${b.available ? C.green('available') : C.dim('unavailable')}  ${C.dim(b.why)}\n`);
  }
  if (!what || what === 'health') {
    await doctor(app, C);
  }
}

function register({ define, C }) {
  define('/harness', {
    // MACHINERY: about LAIN, not about the work. Goes to the command panel.
    surface: true,
    args: '[status|doctor|capabilities|surfaces|timeline]',
    desc: 'The task harness: state, capabilities and the flight recorder',
    async run(app, { rest }) {
      const what = String(rest || '').trim().toLowerCase();
      if (what === 'doctor') return doctor(app, C);
      if (what === 'capabilities' || what === 'tools') return capabilities(app, C);
      if (what === 'surfaces') return surfaces(app, C);
      if (what === 'timeline') return timeline(app, C);
      status(app, C);
      return undefined;
    },
  });

  define('/artifacts', {
    surface: true,
    args: '[<task-id>] · open <artifact-id>',
    desc: 'Durable evidence kept for a task — logs, test output, screenshots, reports',
    run(app, { rest }) { artifacts(app, C, rest); },
  });

  define('/env', {
    surface: true,
    args: '[processes|browser|health|chromium [install]|vm <id> [start|stop]]',
    desc: 'The execution environment: host or VM, the Harness browser, services and ports',
    async run(app, { rest }) { await env(app, C, rest); },
  });
}

module.exports = { register, status, timeline, doctor, capabilities, artifacts, env, TIMELINE_ROWS };
