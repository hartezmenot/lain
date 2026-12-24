'use strict';

/** LAIN WATCHES THE PHONE ITSELF (usbwatch.js), and a quiet job says it is still there (jobwatch.monitor). */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');
const usb = require('../../src/usbwatch');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(10); } return false; }   // eslint-disable-line no-await-in-loop

function plug(root, port, id, { product = '', iface = 'ff0000', cls = '00' } = {}) {
  const [v, p] = id.split(':'); const d = path.join(root, port); const i = path.join(root, `${port}:1.0`);
  fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(i, { recursive: true });
  for (const [f, t] of [['idVendor', v], ['idProduct', p], ['product', product], ['bDeviceClass', cls]]) fs.writeFileSync(path.join(d, f), `${t}\n`);
  for (const [n, f] of ['bInterfaceClass', 'bInterfaceSubClass', 'bInterfaceProtocol'].entries()) fs.writeFileSync(path.join(i, f), `${iface.slice(n * 2, n * 2 + 2)}\n`);
}
const unplug = (root, port) => { for (const n of [port, `${port}:1.0`]) fs.rmSync(path.join(root, n), { recursive: true, force: true }); };

module.exports = async function () {
  await test('USB: only commands that work on a phone start the watch', () => {
    for (const c of ['spd_dump --wait 300 fdl fdl1.bin 0x5000', 'sudo ./tools/spd_dump exec', 'cd x && python3 mtk.py e userdata', 'timeout 60 fastboot devices', 'adb -s abc reboot bootloader', 'until lsusb | grep -q 1782:4d00; do sleep 1; done']) assert.ok(usb.phoneCommand(c), c);
    for (const c of ['npm test', 'grep -rn fastboot src', 'cat mtk.md', 'adb logcat', 'ls spd_dump', 'echo needle; ls']) assert.ok(!usb.phoneCommand(c), c);
  });

  await test('USB: each mode is named from its id, and a normal start is known by its port', () => {
    const root = tmpdir('usb-'); const ports = new Set();
    plug(root, '1-2', '258a:0049', { product: 'Keyboard', iface: '030101' });
    assert.strictEqual(usb.scan(root, ports), null, 'a keyboard is not a phone');
    plug(root, '5-1', '1782:4d00'); assert.match(usb.scan(root, ports).mode, /Unisoc download mode \(BROM, or the loader/);
    plug(root, '5-1', '1d6b:0104', { product: 'TerminalPhone' }); assert.match(usb.scan(root, ports).mode, /"TerminalPhone", not in a flashing mode/);
    plug(root, '5-1', '0e8d:0003'); assert.match(usb.scan(root, ports).mode, /in BROM/);
    plug(root, '5-1', '18d1:4ee0', { iface: 'ff4203' }); assert.match(usb.scan(root, ports).mode, /fastboot/);
    unplug(root, '5-1'); assert.strictEqual(usb.scan(root, ports), null);
  });

  await test('USB: waiting is said again and again, a short drop is not "gone", and the watch ends', () => {
    const t = usb.tracker(0); const say = (p, at) => t.step(p, at).out.map((o) => o.say).join('|');
    const brom = { port: '5-1', id: '0e8d:0003', mode: 'in BROM (MediaTek)' };
    assert.match(say(null, 0), /Nothing on USB yet/);
    assert.strictEqual(say(null, 10000), '');
    assert.match(say(null, 30000), /for 30s/); assert.strictEqual(say(null, 30500), '');
    assert.match(say(null, 60000), /for 1 min/);
    const seen = t.step(brom, 61000).out; assert.match(seen[0].say, /in BROM/); assert.ok(seen[0].wake);
    assert.strictEqual(say(null, 62000), ''); assert.strictEqual(say(brom, 63000), '', 'it came straight back');
    assert.strictEqual(say(null, 70000), ''); assert.match(say(null, 70000 + usb.GONE_MS), /left USB/);
    assert.ok(!t.step(null, 80000).over); assert.ok(t.step(null, 80000 + usb.STOP_MS).over);
  });

  await test('USB: the person sees every change, and the model is woken when the phone appears', async () => {
    const root = tmpdir('usb-'); const notes = []; const turns = [];
    const app = { interactive: true, session: { id: 's', turns: [] }, ui: { enabled: true, refresh() {}, noteSystem: (s) => notes.push(s) }, startPrimary: (text) => { turns.push(text); return {}; } };
    try {
      assert.strictEqual(usb.noticed(app, app.session, 'npm test', { root }), false);
      assert.strictEqual(usb.noticed(app, app.session, 'spd_dump --wait 300', { root, pollMs: 10 }), true);
      assert.deepStrictEqual(notes, ['Waiting for the phone. Nothing on USB yet.']);
      plug(root, '5-1', '1782:4d00');
      assert.ok(await until(() => turns.length), 'the model is woken');
      assert.match(notes[1], /download mode/); assert.match(turns[0], /phone on USB · STILL RUNNING[\s\S]*USB 1782:4d00 on port 5-1/);
      app.session = { id: 'other' }; assert.ok(await until(() => !app._usbWatch), 'another session ends it');
    } finally { usb.stop(app); clearTimeout(app._bgWakeTimer); }
  });

  await test('HEARTBEAT: a quiet job says so with its last line, and stops when it ends', async () => {
    const { monitor } = require('../../src/jobwatch');
    let print; let end; const ended = new Promise((r) => { end = r; }); const notes = [];
    const app = { session: { id: 's' }, ui: { enabled: true, noteSystem: (s) => notes.push(s) } };
    monitor(app, app.session, { label: 'flash', command: 'x', on: (_e, f) => { print = f; return () => {}; }, wait: () => ended }, { beats: [60, 400] });
    assert.ok(await until(() => notes.length === 1)); assert.match(notes[0], /^flash: still running, nothing new for .* printed nothing yet/);
    print('\x1b[32merase userdata\x1b[0m\n'); assert.ok(await until(() => notes.length === 2)); assert.match(notes[1], /Last line: erase userdata$/);
    end(); await sleep(200); assert.strictEqual(notes.length, 2);
    assert.strictEqual((app.session._bgResults || []).length, 0, 'the model is not woken');
  });
};
