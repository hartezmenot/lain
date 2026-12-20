'use strict';

/** THE BROWSER SURFACE — the Harness page in the person's own browser, on any OS.
 *
 * The desktop window is a Windows WebView2 host over a named pipe; this is the same
 * page and the same routes served over loopback HTTP instead: static assets from
 * desktop.writeAssets, and POST /bridge carrying the page's desk.postMessage calls
 * into harnessapp/routes.dispatch — the transport the named pipe uses, unchanged.
 * A tiny shim (injected into the served page) provides window.chrome.webview, so
 * the page cannot tell which surface it is on. Host verbs (show/hide/exit/pickers)
 * are answered locally by the shim; everything else is Core's.
 *
 * On Linux/non-Windows `lain --desktop` routes here too (desktoprun.js): a
 * native GTK/WebKit window (linuxapp.py) shows the page when it is available,
 * else a Chromium-family binary opens it with --app=<url>, else xdg-open, else
 * the printed URL. Failure to launch a window is never fatal; the URL is the fallback.
 *
 * CLI-ONLY still wins: under LAIN_NO_DESKTOP / cliOnly this refuses like --desktop.
 * This is an explicit launch (`lain --browser` / `lain --desktop`), never a side
 * effect of a CLI command.
 */

const fs = require('fs');
const http = require('http');
const path = require('path');

const MAX_BODY = 8 * 1024 * 1024;   // the IPC channel's line bound (ipc.js MAX_LINE)

const SHIM = `<script>
/* lain-browser-shim — the WebView2 desk bridge, over loopback HTTP (src/browsersurface.js). */
(function () {
  var listeners = [];
  function dispatch(m) {
    listeners.slice().forEach(function (f) { try { f({ data: m }); } catch (e) { /* a listener is not ours to fail */ } });
    try { window.dispatchEvent(new MessageEvent('message', { data: m })); } catch (e) { /* older engines */ }
  }
  var webview = {
    addEventListener: function (t, fn) { if (t === 'message' && typeof fn === 'function') listeners.push(fn); },
    removeEventListener: function (t, fn) { listeners = listeners.filter(function (f) { return f !== fn; }); },
    postMessage: function (msg) {
      if (!msg || typeof msg !== 'object') return;
      var id = msg.id;
      if (msg.host) {
        var verb = String(msg.host);
        var body = { host: verb, ok: true };
        if (/folder|pick|dialog/i.test(verb)) body = { host: verb, ok: false, why: 'no folder picker in the browser surface' };
        if (verb === 'exit') setTimeout(function () { try { window.close(); } catch (e) { /* the tab stays ours to close */ } }, 50);
        if (verb === 'openExternal') {
          // THE SHIM HAS NO NATIVE HOST, so the surface server opens the OS browser on its behalf.
          fetch('/open-external', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: String(msg.url || '') }) })
            .then(function (r) { return r.json(); })
            .then(function (b) { dispatch({ id: id, body: { host: verb, ok: Boolean(b && b.ok), why: b && b.why } }); })
            .catch(function (e) { dispatch({ id: id, body: { host: verb, ok: false, why: String((e && e.message) || e) } }); });
          return;
        }
        dispatch({ id: id, body: body });
        return;
      }
      fetch('/bridge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(msg) })
        .then(function (r) { return r.json(); })
        .then(function (m) { dispatch(m); })
        .catch(function (e) { dispatch({ id: id, error: String((e && e.message) || e) }); });
    },
  };
  window.chrome = window.chrome || {};
  window.chrome.webview = webview;
})();
</script>`;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.ico': 'image/x-icon',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.map': 'application/json',
};

function cliOnlyRefused() {
  if (process.env.LAIN_NO_DESKTOP === '1') return true;
  try { return require('./config').load().cliOnly === true; } catch { return false; }
}

/** A Chromium-family binary on PATH, for a standalone-looking app window on Linux. */
const LINUX_APP_BROWSERS = ['google-chrome', 'chromium', 'chromium-browser', 'brave-browser', 'brave', 'microsoft-edge'];

function findInPath(name) {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, name);
    try { if (fs.statSync(file).isFile()) return file; } catch { /* not in this directory */ }
  }
  return null;
}

function spawnDetached(cmd, args) {
  try {
    const { spawn } = require('child_process');
    const ch = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    // A missing or refused launcher must never throw onto the caller: the URL is printed anyway.
    ch.on('error', () => { /* the caller still has the URL */ });
    ch.unref();
    return true;
  } catch { return false; }
}

/** Open `url` in the platform's presentation. On Linux the order is: the native GTK/WebKit
 *  application window (linuxapp.js), a Chromium `--app` window, then the default browser.
 *  Returns the child when closing that child should close LAIN; never throws. */
function openInBrowser(url) {
  if (process.platform === 'win32') { spawnDetached('rundll32', ['url.dll,FileProtocolHandler', url]); return { ok: true, how: 'rundll32' }; }
  if (process.platform === 'darwin') { spawnDetached('open', [url]); return { ok: true, how: 'open' }; }
  // A REAL APPLICATION WINDOW FIRST: no address bar, no tabs. A browser tab is the fallback.
  try {
    const native = require('./linuxapp').open(url, { title: 'LAIN' });
    if (native) return { ok: true, how: 'webkit-app', child: native };
  } catch { /* fall through to Chromium, then the browser */ }
  for (const name of LINUX_APP_BROWSERS) {
    const bin = findInPath(name);
    if (!bin) continue;
    try {
      const { spawn } = require('child_process');
      const ch = spawn(bin, [`--app=${url}`], { detached: true, stdio: 'ignore', windowsHide: true });
      ch.on('error', () => { spawnDetached('xdg-open', [url]); });
      return { ok: true, how: `${name} --app`, child: ch };
    } catch { /* try the next launcher */ }
  }
  spawnDetached('xdg-open', [url]);
  return { ok: true, how: 'xdg-open' };
}

/** Open an http(s) address in the person's DEFAULT browser — never in the app window. */
function openExternalUrl(url) {
  let u = null;
  try { u = new URL(String(url || '')); } catch { u = null; }
  if (!u || !/^https?:$/.test(u.protocol)) return { ok: false, why: 'only http(s) addresses are opened' };
  const href = u.href;
  try {
    if (process.platform === 'win32') spawnDetached('rundll32', ['url.dll,FileProtocolHandler', href]);
    else if (process.platform === 'darwin') spawnDetached('open', [href]);
    else spawnDetached('xdg-open', [href]);
    return { ok: true };
  } catch (e) { return { ok: false, why: String((e && e.message) || e) }; }
}

/** Serve the Harness page for `app` on loopback. Returns {ok, port, url, close()} — or {ok:false, why}. */
async function start(app, { openBrowser = true, open = null, mode = null, section = null } = {}) {
  if (mode) app._surfaceMode = mode;
  if (section) app._surfaceSection = section;
  const desktop = require('./desktop');
  const dir = path.join(require('./config').configDir(), 'browser-assets');
  let assets;
  try {
    assets = desktop.writeAssets(dir);
  } catch (e) {
    return { ok: false, why: `the Harness page could not be prepared (${(e && e.message) || e})` };
  }
  let html = fs.readFileSync(assets.file, 'utf8');
  const at = html.indexOf('<script');
  html = at >= 0 ? html.slice(0, at) + SHIM + html.slice(at) : SHIM + html;

  const routes = require('./harnessapp/routes');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/bridge') {
      if (req.method !== 'POST') { res.writeHead(405, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: false, why: 'POST only' })); }
      let size = 0; const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > MAX_BODY) req.destroy(); else chunks.push(c); });
      req.on('end', async () => {
        let msg = {};
        try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* empty body: no route */ }
        const id = msg.id;
        const send = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
        try {
          const method = String(msg.method || 'POST').toUpperCase();
          const p = String(msg.path || '');
          if (!p.startsWith('/api/')) return send({ id, code: 404, body: { ok: false, why: 'no such route' } });
          const r = await routes.dispatch(app, method, p, msg.body && typeof msg.body === 'object' ? msg.body : {});
          return send({ id, code: r.code, body: r.body });
        } catch (e) {
          return send({ id, code: 500, body: { ok: false, why: (e && e.message) || String(e) } });
        }
      });
      return;
    }
    // THE SHIM'S HOST VERB `openExternal`: a real browser, from the surface that has no native host.
    if (url.pathname === '/open-external') {
      if (req.method !== 'POST') { res.writeHead(405, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: false, why: 'POST only' })); }
      let n = 0; const chunks = [];
      req.on('data', (c) => { n += c.length; if (n > 8192) req.destroy(); else chunks.push(c); });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { body = {}; }
        const r = openExternalUrl(body && body.url);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(r));
      });
      return;
    }
    // Static assets, confined to the prepared directory.
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.resolve(assets.dir, rel);
    if (file !== assets.dir && !file.startsWith(assets.dir + path.sep)) {
      res.writeHead(403); return res.end('forbidden');
    }
    if (rel === 'index.html') { res.writeHead(200, { 'content-type': MIME['.html'] }); return res.end(html); }
    fs.readFile(file, (e, data) => {
      if (e) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
      res.end(data);
    });
  });

  const port = await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
  const url = `http://127.0.0.1:${port}/`;
  let child = null;
  if (openBrowser && process.env.LAIN_BROWSER_NO_OPEN !== '1') {
    try { const o = openInBrowser(url); child = (o && o.child) || null; } catch { /* the URL still works when printed */ }
  }
  const close = () => new Promise((resolve) => server.close(() => resolve()));
  return { ok: true, port, url, close, child, open, mode, section };
}

/** `lain --browser` — the IDE page in the default browser, on any OS. Refused in CLI-only mode. */
async function main(opts = {}) {
  const out = (s) => { if (!opts.quiet) process.stdout.write(s); };
  if (cliOnlyRefused()) {
    process.stderr.write('lain: CLI-only mode (LAIN_NO_DESKTOP / lain-cli / cliOnly) — the IDE does not open; use the terminal commands instead\n');
    return 2;
  }
  const { App } = require('./app');
  const app = new App({ cwd: opts.cwd, interactive: false });
  app._surfaceName = 'browser';
  if (opts.mode) app._surfaceMode = opts.mode;
  try {
    const held = await require('./corelock').announce(app, { surface: 'browser' });
    if (!held.ok) out(`(LAIN could not claim the single-instance lock: ${held.why})\n`);
  } catch { /* the window comes first */ }
  await app.prepare();
  try { require('./update/cli').watch(app); } catch { /* updates are optional */ }
  const started = await start(app, { openBrowser: opts.openBrowser !== false, open: opts.open || null, mode: opts.mode || null, section: opts.section || null });
  if (!started.ok) {
    process.stderr.write(`lain: the IDE surface did not start: ${started.why}\n`);
    return 1;
  }
  out(`LAIN surface: ${started.url}\nClose the window (or this terminal, or Ctrl+C) to stop it. Exit LAIN in the page also closes it.\n`);
  // "OPEN WITH LAIN" / "OPEN FOLDER IN LAIN": after the IDE surface starts, open the requested path.
  if (opts.open) {
    const r = await require('./openpath').open(app, opts.open).catch((e) => ({ ok: false, why: e.message }));
    if (!r.ok) process.stderr.write(`lain: could not open ${opts.open}: ${r.why}\n`);
  }
  try { require('./localservice').startAfter(app); } catch { /* the model stays the person's to start */ }   // after the page is up
  await new Promise((resolve) => {
    const bye = () => resolve();
    process.once('SIGINT', bye);
    process.once('SIGTERM', bye);
    // A native/Chromium app window closing means the surface is closed. A browser tab does
    // not hand us a close event, so only a child we spawned is watched.
    if (started.child && typeof started.child.once === 'function') started.child.once('exit', bye);
  });
  try { if (started.child && started.child.exitCode === null) started.child.kill(); } catch { /* already gone */ }
  await started.close().catch(() => {});
  await require('./teardown').shutdown(app, { why: 'browser surface closed' });
  return app.exitCode || 0;
}

module.exports = { start, main, openInBrowser, openExternalUrl, SHIM };
