'use strict';

/**
 * LAIN COMPUTER MCP — the Linux bridge (counterpart of bridge.cs).
 *
 * One JSON object per line on stdin, one per line on stdout: the protocol in
 * src/mcp.js ({id, op, params} -> {id, ok, result|error}). It performs what a
 * Linux desktop session actually allows a client to perform:
 *
 *   capture    grim (Wayland) / scrot / maim / import — whole display. Per-window
 *              capture is NOT offered: Wayland compositors do not let clients
 *              capture occluded windows, and pretending otherwise would lie.
 *   input      ydotool (needs ydotoold) for mouse/keyboard; wtype for typing
 *              on Wayland. Every input op requires control.arm first and is
 *              refused while control.kill is engaged — same contract as the
 *              Windows bridge, enforced here as session state.
 *   windows    wmctrl/xdotool when present (X11 only); honest errors elsewhere.
 *   uia.*      not offered at all (no UI Automation equivalent for Wayland
 *              clients) — absent from capabilities, so the client refuses
 *              these operations itself with a clear message.
 *
 * Authorization lives in LAIN (src/permissions.js + the session grant), never
 * here: this program executes what it is sent, like bridge.cs.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const state = { armed: false, killed: false, target: null };

function which(bin) {
  try { execFileSync('which', [bin], { stdio: 'pipe', timeout: 5000 }); return true; } catch { return false; }
}
function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { stdio: 'pipe', timeout: opts.timeout || 20000, input: opts.input });
}
function fail(message) { const e = new Error(message); e.bridgeFail = true; throw e; }
function toolError(cmd, e) {
  const said = String((e && e.stderr) || (e && e.message) || '').trim().replace(/\.[^ ]*$/, '');
  return `${cmd} failed${said ? `: ${said.slice(0, 160)}` : ''}`;
}

/** PNG width/height from the IHDR chunk — no external dependency. */
function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.length < 24 || b.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}
function captureTools() {
  const tools = [];
  if (process.env.WAYLAND_DISPLAY) tools.push({ how: 'grim', argv: (f) => ['grim', f] });
  tools.push({ how: 'scrot', argv: (f) => ['scrot', f] });
  tools.push({ how: 'maim', argv: (f) => ['maim', f] });
  tools.push({ how: 'import', argv: (f) => ['import', '-window', 'root', f] });
  return tools.filter((t) => which(t.argv(f0())[0]));
}
function f0() { return 'x'; }
function captureTo(file) {
  const tools = captureTools();
  if (!tools.length) fail('no screenshot tool found (install grim, scrot or maim)');
  const t = tools[0];
  const argv = t.argv(file);
  try { run(argv[0], argv.slice(1), { timeout: 30000 }); }
  catch (e) { fail(toolError(t.how, e)); }
  if (!fs.existsSync(file) || fs.statSync(file).size === 0) fail(`${t.how} produced no file`);
  return t.how;
}

function requireArmed() {
  if (state.killed) fail('control.kill engaged — control.resume to re-enable input');
  if (!state.armed) fail('not armed — control.arm first');
}
function ydotool(args) {
  if (!which('ydotool')) fail('ydotool not found — install ydotool and start ydotoold for input on Linux');
  try { return run('ydotool', args); }
  catch (e) { fail(toolError('ydotool', e)); }
}
const BTN_CLICK = { left: '0xC0', right: '0xC1', middle: '0xC2' };
const BTN_DOWN = { left: '0x00', right: '0x01', middle: '0x02' };
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const str = (v, d = '') => (v == null ? d : String(v));

function cursorPos() {
  if (process.env.DISPLAY && which('xdotool')) {
    try {
      const out = run('xdotool', ['getmouselocation', '--shell']).toString();
      const x = /X=(-?\d+)/.exec(out), y = /Y=(-?\d+)/.exec(out);
      if (x && y) return { x: Number(x[1]), y: Number(y[1]) };
    } catch { /* fall through */ }
  }
  return null;
}
const KEY_ALIASES = { return: 'Return', enter: 'Return', esc: 'Escape', escape: 'Escape', space: 'space', tab: 'Tab', backspace: 'BackSpace', delete: 'Delete', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'Page_Up', pagedown: 'Page_Down', ctrl: 'ctrl', control: 'ctrl', alt: 'alt', shift: 'shift', super: 'meta', meta: 'meta' };
const keyName = (k) => KEY_ALIASES[String(k).toLowerCase()] || String(k);

const OPS = {
  'screen.capture': (p) => {
    const file = str(p.path) || path.join(os.tmpdir(), `lain-computer-${Date.now()}.png`);
    const how = captureTo(file);
    const size = pngSize(file);
    const region = p.region && typeof p.region === 'object'
      ? { x: 0, y: 0, width: size ? size.width : 0, height: size ? size.height : 0 }
      : (size ? { x: 0, y: 0, width: size.width, height: size.height } : null);
    return { path: file, ...(region ? { region } : {}), method: `Linux screen capture (${how})` };
  },
  'window.capture': (p) => {
    const file = str(p.path) || path.join(os.tmpdir(), `lain-window-${Date.now()}.png`);
    const how = captureTo(file);
    const size = pngSize(file);
    return { path: file, ...(size ? { region: { x: 0, y: 0, width: size.width, height: size.height } } : {}), method: `Linux screen capture (${how}) — whole display; per-window capture is not available to clients on this platform` };
  },
  displays: () => {
    const file = path.join(os.tmpdir(), `lain-displays-${Date.now()}.png`);
    try {
      captureTo(file);
      const size = pngSize(file);
      return { displays: [{ name: 'display', primary: true, bounds: { x: 0, y: 0, width: size ? size.width : 0, height: size ? size.height : 0 } }] };
    } finally { try { fs.unlinkSync(file); } catch { /* gone */ } }
  },
  'cursor.get': () => {
    const pos = cursorPos();
    if (!pos) fail('cursor position unavailable (needs X11 with xdotool; Wayland does not expose it to clients)');
    return pos;
  },
  'window.list': () => {
    if (!which('wmctrl')) fail('window.list unavailable (install wmctrl on X11; Wayland does not expose window lists to clients)');
    const out = run('wmctrl', ['-l']).toString();
    const windows = out.split('\n').filter(Boolean).map((l) => {
      const m = /^(\S+)\s+\S+\s+(.*)$/.exec(l);
      return m ? { handle: m[1], title: m[2] } : { handle: l, title: '' };
    });
    return { windows, foreground: null };
  },
  'window.active': () => {
    if (!which('xdotool')) fail('window.active unavailable (needs X11 with xdotool)');
    const id = run('xdotool', ['getactivewindow']).toString().trim();
    let title = '';
    try { title = run('xdotool', ['getwindowname', id]).toString().trim(); } catch { /* unnamed */ }
    return { handle: id, title, found: Boolean(id) };
  },
  'window.focus': (p) => {
    if (!which('wmctrl')) fail('window.focus unavailable (install wmctrl on X11)');
    if (p.handle != null) run('wmctrl', ['-i', '-a', String(p.handle)]);
    else run('wmctrl', ['-a', str(p.window || p.title)]);
    return { focused: true };
  },
  'window.close': (p) => {
    if (!which('wmctrl')) fail('window.close unavailable (install wmctrl on X11)');
    if (p.handle != null) run('wmctrl', ['-i', '-c', String(p.handle)]);
    else run('wmctrl', ['-c', str(p.window || p.title)]);
    return { closed: true };
  },
  'mouse.move': (p) => { requireArmed(); ydotool(['mousemove', String(Math.round(num(p.x))), String(Math.round(num(p.y)))]); return { x: num(p.x), y: num(p.y) }; },
  'mouse.click': (p) => {
    requireArmed();
    const button = str(p.button, 'left');
    if (p.x != null && p.y != null) ydotool(['mousemove', String(Math.round(num(p.x))), String(Math.round(num(p.y)))]);
    const code = BTN_CLICK[button] || BTN_CLICK.left;
    const count = Math.max(1, num(p.count, 1));
    for (let i = 0; i < count; i++) ydotool(['click', code]);
    return { at: p.x != null && p.y != null ? { x: num(p.x), y: num(p.y) } : cursorPos(), button, count };
  },
  'mouse.button': (p) => {
    requireArmed();
    const button = str(p.button, 'left');
    const down = Boolean(p.down);
    ydotool([down ? 'mousedown' : 'mouseup', BTN_DOWN[button] || BTN_DOWN.left]);
    return { button, down, at: cursorPos() };
  },
  'mouse.moveRel': (p) => {
    requireArmed();
    const pos = cursorPos();
    if (!pos) fail('relative mouse move unavailable (needs a cursor position: X11 with xdotool)');
    ydotool(['mousemove', String(Math.round(pos.x + num(p.dx))), String(Math.round(pos.y + num(p.dy)))]);
    return { dx: num(p.dx), dy: num(p.dy), at: cursorPos() };
  },
  'mouse.drag': (p) => {
    requireArmed();
    const button = str(p.button, 'left');
    const fx = Math.round(num(p.fromX)), fy = Math.round(num(p.fromY)), tx = Math.round(num(p.toX)), ty = Math.round(num(p.toY));
    ydotool(['mousemove', String(fx), String(fy)]);
    ydotool(['mousedown', BTN_DOWN[button] || BTN_DOWN.left]);
    try {
      for (let i = 1; i <= 12; i++) ydotool(['mousemove', String(Math.round(fx + (tx - fx) * i / 12)), String(Math.round(fy + (ty - fy) * i / 12))]);
    } finally { ydotool(['mouseup', BTN_DOWN[button] || BTN_DOWN.left]); }
    return { x: tx, y: ty };
  },
  'mouse.scroll': (p) => {
    requireArmed();
    if (p.x != null && p.y != null) ydotool(['mousemove', String(Math.round(num(p.x))), String(Math.round(num(p.y)))]);
    const clicks = num(p.clicks, -3);
    const code = clicks >= 0 ? '0xC4' : '0xC5';
    for (let i = 0; i < Math.abs(clicks); i++) ydotool(['click', code]);
    return { clicks };
  },
  'keyboard.type': (p) => {
    requireArmed();
    const text = str(p.text);
    if (process.env.WAYLAND_DISPLAY && which('wtype')) {
      try { run('wtype', ['--', text]); return { typed: text.length, via: 'wtype' }; } catch (e) { fail(toolError('wtype', e)); }
    }
    ydotool(['type', '--', text]);
    return { typed: text.length, via: 'ydotool' };
  },
  'keyboard.key': (p) => {
    requireArmed();
    const keys = Array.isArray(p.keys) ? p.keys.map(String) : [str(p.key)];
    ydotool(['key', keys.map(keyName).join('+')]);
    return { keys };
  },
  'keyboard.down': (p) => { requireArmed(); ydotool(['keydown', keyName(str(p.key))]); return { key: str(p.key), down: true }; },
  'keyboard.up': (p) => { requireArmed(); ydotool(['keyup', keyName(str(p.key))]); return { key: str(p.key), down: false }; },
  'keyboard.hold': (p) => {
    requireArmed();
    const ms = Math.max(10, Math.min(5000, num(p.ms, 200)));
    ydotool(['keydown', keyName(str(p.key))]);
    let cut = false;
    try {
      const until = Date.now() + ms;
      while (Date.now() < until) { if (state.killed) { cut = true; break; } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); }
    } finally { ydotool(['keyup', keyName(str(p.key))]); }
    return { key: str(p.key), ms, cut };
  },
  'clipboard.read': () => {
    if (process.env.WAYLAND_DISPLAY && which('wl-paste')) { try { return { text: run('wl-paste', ['-n']).toString() }; } catch (e) { fail(toolError('wl-paste', e)); } }
    if (which('xclip')) { try { return { text: run('xclip', ['-selection', 'clipboard', '-o']).toString() }; } catch (e) { fail(toolError('xclip', e)); } }
    fail('clipboard.read unavailable (install wl-clipboard on Wayland or xclip on X11)');
  },
  'clipboard.write': (p) => {
    const text = str(p.text);
    if (process.env.WAYLAND_DISPLAY && which('wl-copy')) { try { run('wl-copy', [], { input: text }); return { written: text.length }; } catch (e) { fail(toolError('wl-copy', e)); } }
    if (which('xclip')) { try { run('xclip', ['-selection', 'clipboard', '-i'], { input: text }); return { written: text.length }; } catch (e) { fail(toolError('xclip', e)); } }
    fail('clipboard.write unavailable (install wl-clipboard on Wayland or xclip on X11)');
  },
  'control.arm': (p) => {
    state.armed = true;
    state.target = p || null;
    return { armed: true, killed: state.killed, target: state.target, note: 'target focus cannot be verified on Linux; LAIN session authorization already gates every call' };
  },
  'control.disarm': () => { state.armed = false; state.target = null; return { armed: false, killed: state.killed, target: null }; },
  'control.kill': () => { state.killed = true; return { armed: state.armed, killed: true, target: state.target, note: 'software kill switch only on Linux (no global hotkey hook)' }; },
  'control.resume': () => { state.killed = false; return { armed: state.armed, killed: false, target: state.target }; },
  'control.state': () => ({ armed: state.armed, killed: state.killed, target: state.target }),
};

function handle(msg) {
  const id = msg && msg.id;
  const op = msg && msg.op;
  try {
    if (op === 'hello') return { id, ok: true, name: 'LAIN Computer MCP (Linux)', version: '1', capabilities: Object.keys(OPS) };
    const fn = OPS[op];
    if (!fn) return { id, ok: false, error: `unknown operation "${op}"` };
    return { id, ok: true, result: fn(msg.params || {}) };
  } catch (e) {
    return { id, ok: false, error: String((e && e.message) || e) };
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    process.stdout.write(JSON.stringify(handle(msg)) + '\n');
  }
});
process.stdin.on('end', () => process.exit(0));
