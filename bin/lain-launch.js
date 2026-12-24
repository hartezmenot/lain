#!/usr/bin/env node
'use strict';

/**
 * THE LAUNCHER LOOP — what the installed `lain`/`lain-cli` shims actually run.
 *
 * A staged update activates by restarting into the new version: the running process
 * exits 75 (update/updater.js RESTART_CODE) after writing restart.json ({args, cwd})
 * at the install root, and the launcher relaunches it there. On Windows the native
 * launcher exe does this; here is the same loop in plain node, so a Linux install
 * restarts into its staged update exactly like a Windows one — and a checkout run
 * through the shims gets the same behaviour. Usage: lain-launch.js <entrypoint> [args…]
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const RESTART_CODE = 75;
const MAX_RESTARTS = 5;

const target = process.argv[2];
if (!target) {
  process.stderr.write('lain-launch: no entrypoint given\n');
  process.exit(2);
}
let args = process.argv.slice(3);
let cwd = process.cwd();
let restarts = 0;

/** The install root when the target is an installed-layout entrypoint (<root>/versions/<v>/app/bin/lain*.js). */
function rootFor(t) {
  const m = String(t).replace(/\\/g, '/').match(/^(.*)\/versions\/[^/]+\/app\/bin\/[^/]+$/);
  if (m) return m[1];
  return process.env.LAIN_INSTALL_ROOT || null;
}
const root = rootFor(target);

/** The entrypoint to actually run: the install root's CURRENT version when it names one
 *  (versions/<v>/app/bin/<name>), with that version's bundled node when it carries one.
 *  Re-read on every restart, so a flipped `current` pointer takes effect on relaunch. */
function resolveTarget() {
  try {
    if (!root) return { file: target, node: process.execPath };
    const cur = fs.readFileSync(path.join(root, 'current'), 'utf8').trim();
    if (!cur) return { file: target, node: process.execPath };
    const entry = path.join(root, 'versions', cur, 'app', 'bin', path.basename(target));
    if (!fs.existsSync(entry)) return { file: target, node: process.execPath };
    const bundled = path.join(root, 'versions', cur, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
    return { file: entry, node: fs.existsSync(bundled) ? bundled : process.execPath };
  } catch { return { file: target, node: process.execPath }; }
}

function relaunch() {
  const { file, node } = resolveTarget();
  // READ AHEAD of the program, all files at once: a cold hard drive otherwise takes seconds (src/warmstart.js).
  if (!/^(-v|--version)$/.test(args[0] || '')) {
    try {
      const app = path.dirname(path.dirname(fs.realpathSync(file)));
      require(path.join(app, 'src', 'warmstart.js')).readAhead(app).catch(() => {});
    } catch { /* a version without it starts as before */ }
  }
  const child = spawn(node, [file, ...args], { stdio: 'inherit', cwd, env: process.env });
  child.on('error', () => process.exit(1));
  child.on('exit', (code, signal) => {
    if (signal) {
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
      return;
    }
    if (code !== RESTART_CODE || restarts >= MAX_RESTARTS) {
      process.exit(code === null ? 1 : code);
    }
    restarts++;
    // The staged restart: restart.json carries the session to resume, as {args, cwd}.
    try {
      const rp = root && path.join(root, 'restart.json');
      if (rp && fs.existsSync(rp)) {
        const r = JSON.parse(fs.readFileSync(rp, 'utf8'));
        if (Array.isArray(r.args)) args = r.args.map(String);
        if (r.cwd) cwd = String(r.cwd);
        try { fs.unlinkSync(rp); } catch { /* already gone */ }
      }
    } catch { /* relaunch unchanged */ }
    relaunch();
  });
}

relaunch();
