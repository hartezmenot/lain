'use strict';

/** THE LINUX APP WINDOW — a native GTK/WebKit window over the same browser surface.
 *
 * `lain --desktop` on Linux serves the Harness page on loopback and shows it in
 * `linuxapp.py`. This is a real application window (no address bar, no tabs),
 * not a browser tab. If the GTK/WebKit binding is not present, the caller falls
 * back to a Chromium `--app` window, then to the default browser.
 */

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, 'linuxapp.py');
let probed = null;

function python() {
  return process.env.LAIN_PYTHON || 'python3';
}

/** Is the native window available on this machine? Cached: the probe spawns Python once. */
function available() {
  if (process.platform !== 'linux') return false;
  if (probed !== null) return probed;
  probed = false;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  if (!fs.existsSync(SCRIPT)) return false;
  try {
    const r = spawnSync(python(), [SCRIPT, '--check'], { timeout: 2500, encoding: 'utf8', windowsHide: true });
    probed = r.status === 0;
  } catch { probed = false; }
  return probed;
}

/** Start the native window. Returns a child process (so closing the window can close LAIN), or null. */
function open(url, { title = 'LAIN' } = {}) {
  if (!available()) return null;
  try {
    const ch = spawn(python(), [SCRIPT, String(url), String(title)], { detached: false, stdio: 'ignore', windowsHide: true });
    ch.on('error', () => { /* the caller still has the URL and the browser fallback */ });
    return ch;
  } catch { return null; }
}

module.exports = { available, open, SCRIPT };
