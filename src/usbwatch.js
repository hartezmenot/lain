'use strict';

/**
 * A PHONE BEING FLASHED IS WATCHED BY LAIN ITSELF. Once a session runs a phone tool (spd_dump, mtk, fastboot…), LAIN reads
 * the USB list and tells the person each change and that it is still waiting, whatever the model is doing. The model is
 * woken when the phone appears or changes mode. It only reads /sys: nothing is ever sent to the phone. Linux only.
 */

const fs = require('fs');
const path = require('path');

const SYS = '/sys/bus/usb/devices';
const POLL_MS = 500;                 // an MTK phone may stay in BROM for only a second or two
const GONE_MS = 3000;                // a mode change drops off USB for a moment: that is not "gone"
const WAIT_MARKS = [30, 60, 120, 300, 600].map((s) => s * 1000);
const STOP_MS = 15 * 60 * 1000;      // nothing changed and no phone command for this long

const TOOL = /(?:^|[;&|(\n]|\bdo\s|\bthen\s)\s*(?:(?:sudo|exec|nohup|stdbuf\s+\S+|timeout\s+\S+|python3?(?:\s+-\w+)*|\w+=\S+)\s+)*(?:[^\s;&|]*\/)?(?:spd_dump|sprdclient|mtk(?:client)?(?:\.py)?|fastboot|heimdall|edl(?:\.py)?|odin4|adb\s+(?:-\w+\s+\S+\s+)?reboot)(?=\s|$|[;&|)])/i;
const IDS = /\b(?:1782:4d00|0e8d:(?:0003|2000|2001)|05c6:9008)\b/i;

/** Is this command about a phone in a flashing mode? */
const phoneCommand = (command) => TOOL.test(String(command || '')) || IDS.test(String(command || ''));

// Only what the USB id proves: Unisoc uses one id for the chip's BROM and for the loader that runs after it.
const MODES = {
  '0e8d:0003': 'in BROM (MediaTek)',
  '0e8d:2000': 'in preloader (MediaTek), not BROM',
  '0e8d:2001': 'in preloader (MediaTek), not BROM',
  '1782:4d00': 'in Unisoc download mode (BROM, or the loader after it)',
  '05c6:9008': 'in EDL (Qualcomm)',
  '04e8:685d': 'in download mode (Samsung)',
};

const read = (...p) => { try { return fs.readFileSync(path.join(...p), 'utf8').trim(); } catch { return ''; } };

/** The phone on USB now, or null: { port, id, mode }. `ports` remembers where a phone was, so it is known again once it starts normally. */
function scan(root = SYS, ports = new Set()) {
  let names; try { names = fs.readdirSync(root); } catch { return null; }
  const found = [];
  for (const port of names) {
    if (!/^\d+-[\d.]+$/.test(port)) continue;
    const vendor = read(root, port, 'idVendor'); if (!vendor) continue;
    const id = `${vendor}:${read(root, port, 'idProduct')}`;
    const kinds = names.filter((n) => n.startsWith(`${port}:`)).map((n) => ['bInterfaceClass', 'bInterfaceSubClass', 'bInterfaceProtocol'].map((f) => read(root, n, f)).join(''));
    let mode = MODES[id] || null; let rank = 0;
    if (!mode && kinds.includes('ff4203')) mode = 'in fastboot';
    if (!mode) {
      rank = 1;
      if (kinds.includes('ff4201')) mode = 'switched on (adb is there)';
      else if (ports.has(port) && read(root, port, 'bDeviceClass') !== '09') mode = `on USB as "${read(root, port, 'product') || id}", not in a flashing mode`;
    }
    if (mode) found.push({ port, id, mode, rank });
  }
  found.sort((a, b) => a.rank - b.rank);
  if (!found.length) return null;
  ports.add(found[0].port);
  const { port, id, mode } = found[0];
  return { port, id, mode };
}

const span = (ms) => (ms < 60000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60000)} min`);

/** The decisions, without a clock or a screen: step(phone, now) gives what to say, [{ say, wake, line }]. */
function tracker(now) {
  let mode; let since = now; let goneAt = null; let marks = 0; let touched = now;
  return {
    touch(t) { touched = t; },
    step(phone, t) {
      const out = [];
      if (phone) {
        goneAt = null;
        if (phone.mode !== mode) {
          const first = mode === undefined;
          mode = phone.mode; since = t; touched = t; marks = 0;
          out.push({ say: `Phone is ${mode}.`, wake: !first, line: `USB ${phone.id} on port ${phone.port}` });
        }
      } else if (mode === undefined) {
        mode = null; since = t;
        out.push({ say: 'Waiting for the phone. Nothing on USB yet.' });
      } else if (mode !== null) {
        if (goneAt === null) goneAt = t;
        if (t - goneAt >= GONE_MS) {
          mode = null; since = goneAt; goneAt = null; marks = 0; touched = t;
          out.push({ say: 'Phone left USB. Waiting for it to come back.' });
        }
      } else if (marks < WAIT_MARKS.length && t - since >= WAIT_MARKS[marks]) {
        while (marks < WAIT_MARKS.length && t - since >= WAIT_MARKS[marks]) marks += 1;
        out.push({ say: `Still waiting for the phone. Nothing on USB for ${span(t - since)}.` });
      }
      const over = t - touched >= STOP_MS;
      if (over) out.push({ say: `Stopped watching USB: no change for ${span(STOP_MS)}.` });
      return { out, over };
    },
  };
}

/** A shell command is about to run in this session. */
function noticed(app, session, command, { root = SYS, pollMs = POLL_MS } = {}) {
  if (!app || !session || !app.interactive || !app.ui || !app.ui.enabled || !phoneCommand(command) || !fs.existsSync(root)) return false;
  const cur = app._usbWatch;
  if (cur && cur.session === session) { cur.track.touch(Date.now()); return true; }
  if (cur) clearInterval(cur.timer);
  const w = { session, track: tracker(Date.now()), ports: new Set(), timer: null };
  const look = () => {
    if (app.wantExit || app.session !== session) { stop(app); return; }
    const { out, over } = w.track.step(scan(root, w.ports), Date.now());
    for (const o of out) speak(app, session, o);
    if (over) stop(app);
  };
  w.timer = setInterval(() => { try { look(); } catch { stop(app); } }, pollMs);
  if (w.timer.unref) w.timer.unref();
  app._usbWatch = w;
  look();
  return true;
}

function stop(app) { if (app._usbWatch) { clearInterval(app._usbWatch.timer); app._usbWatch = null; } }

function speak(app, session, { say, wake, line }) {
  app.ui.noteSystem(say, 'info');
  if (!wake) return;
  try { require('./notify').attention(app, 'BACKGROUND_UPDATE', say, { jobId: 'usb' }); } catch { /* best effort */ }
  require('./bgdetach').progress(app, session, { jobId: 'usb', label: 'phone on USB', say, line });
}

module.exports = { phoneCommand, scan, tracker, noticed, stop, span, GONE_MS, STOP_MS };
