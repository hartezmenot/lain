'use strict';

/** THE THREE WAYS TO REACH AN MCP SERVER — a program (stdio), Streamable HTTP, and the older HTTP+SSE pair.
 *  Each carries whole JSON-RPC messages both ways and knows nothing of tools; mcpclient.js holds the conversation.
 *  hooks: { message(m), down(why), stderr(text) } — auth: null | { header(), renew(rejectedToken) } (mcpauth.js). */

const path = require('path');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');

/** What a local server inherits: where programs, homes, locale and the display are. Never a key — those it is given. */
const BASE_ENV = ['PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'SYSTEMDRIVE', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'HOMEDRIVE', 'HOMEPATH', 'USERPROFILE', 'USERNAME',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMDATA', 'COMSPEC', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'LANG', 'LC_ALL', 'TZ',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY'];
const MAX_MESSAGE = 32 * 1024 * 1024;

/** The server wants a sign-in LAIN does not have (or no longer has). `challenge` is its WWW-Authenticate header. */
class NeedsAuth extends Error {
  constructor(why, challenge = '') { super(why); this.code = 'NEEDS_AUTH'; this.challenge = challenge; }
}
function httpError(status, text = '') {
  let detail = '';
  try { const j = JSON.parse(text); const e = j.error; detail = (e && (e.message || (typeof e === 'string' ? e : ''))) || j.message || ''; } catch { detail = ''; }
  const err = new Error(`HTTP ${status}${detail ? ` — ${String(detail).slice(0, 160)}` : ''}`);
  err.status = status;
  return err;
}

// ---- a local program ------------------------------------------------------------------------------------------------
/** The program to spawn: on Windows `npx` and friends are .cmd shims, which cannot be spawned without a shell. */
function program(cmd) {
  const fs = require('fs');
  const cliexec = require('./drivers/cliexec');
  if (process.platform !== 'win32') return { command: cmd, prefix: [] };
  const bin = /[\\/]/.test(cmd) || /\.(exe|cmd)$/i.test(cmd) ? cmd : (require('./pathlookup').find(cmd, ['.exe', '.cmd', '']) || cmd);
  const r = cliexec.resolveShim(bin);
  const m = r.shim && /(npx|npm)\.cmd$/i.exec(bin);
  if (m) {
    const js = path.join(path.dirname(bin), 'node_modules', 'npm', 'bin', `${m[1].toLowerCase()}-cli.js`);
    if (fs.existsSync(js)) return { command: process.execPath, prefix: [js] };
  }
  return r;
}

class StdioTransport {
  constructor(spec, hooks, value) { this.spec = spec; this.hooks = hooks; this.value = value; this.child = null; this.buf = ''; }

  async open() {
    const cmd = (this.spec.command || []).map(String);
    if (!cmd.length) throw new Error('a stdio MCP server needs a command');
    const env = {};
    for (const k of BASE_ENV) if (process.env[k] != null) env[k] = process.env[k];
    for (const [k, v] of Object.entries(this.spec.env || {})) env[k] = this.value(v);
    const p = program(cmd[0]);
    const child = spawn(p.command, [...p.prefix, ...cmd.slice(1)], { cwd: this.spec.cwd || undefined, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    try { require('./runtimeregistry').register(child, { purpose: 'mcp', label: `MCP ${this.spec.id}`, command: cmd[0], policy: { onOwnerExit: 'stop' } }); } catch { /* bookkeeping */ }
    const utf8 = new StringDecoder('utf8');   // a character split across two chunks stays one character
    child.stdout.on('data', (d) => this.data(utf8.write(d)));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => this.hooks.stderr(d));
    child.stdin.on('error', () => { /* the exit says it */ });
    child.on('error', (e) => { if (this.child === child) this.hooks.down(e.code === 'ENOENT' ? `"${cmd[0]}" was not found — is it installed and on PATH?` : e.message); });
    child.on('exit', (code, sig) => { if (this.child === child) { this.child = null; this.hooks.down(`the server exited (${sig || code})`); } });
  }

  data(text) {
    this.buf += text;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }   // a server that prints to stdout
      for (const x of Array.isArray(m) ? m : [m]) this.hooks.message(x);
    }
    if (this.buf.length > MAX_MESSAGE) { this.hooks.down('the server sent an oversized message'); this.close(); }
  }

  async send(msg) {
    if (!this.child || !this.child.stdin.writable) throw new Error('the server is not running');
    this.child.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  close() {
    const c = this.child; this.child = null;
    if (!c) return;
    try { c.stdin.end(); } catch { /* gone */ }
    try { c.kill(); } catch { /* gone */ }
  }
}

// ---- over HTTP ------------------------------------------------------------------------------------------------------
/** Read an event stream as it arrives: a server may keep it open long after the answer was sent. */
async function readEvents(body, onEvent) {
  const dec = new TextDecoder();
  let buf = '';
  const flush = (block) => {
    let event = 'message'; const data = [];
    for (const l of block.split('\n')) {
      if (l.startsWith('event:')) event = l.slice(6).trim();
      else if (l.startsWith('data:')) data.push(l.slice(5).replace(/^ /, ''));
    }
    return data.length ? onEvent(event, data.join('\n')) : false;
  };
  for await (const chunk of body) {
    // A lone \r at the end of a chunk may be half of \r\n: it waits for the next one.
    buf = (buf + dec.decode(chunk, { stream: true })).replace(/\r\n/g, '\n').replace(/\r(?=[^\n])/g, '\n');
    if (buf.length > MAX_MESSAGE) throw new Error('the server sent an oversized message');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) { const b = buf.slice(0, i); buf = buf.slice(i + 2); if (flush(b)) return; }
  }
  if (buf.trim()) flush(buf.replace(/\r/g, ''));
}

class HttpBase {
  constructor(spec, hooks, value, auth) { this.spec = spec; this.hooks = hooks; this.value = value; this.auth = auth; this.protocol = null; this.closing = new AbortController(); }

  ownAuthorization() { return Object.keys(this.spec.headers || {}).some((k) => k.toLowerCase() === 'authorization'); }

  /** One HTTP exchange with the server's headers and sign-in; a refused token is renewed once. */
  async fetch(url, init, signal) {
    const oauth = this.auth && !this.ownAuthorization() ? this.auth : null;
    for (let attempt = 0; ; attempt++) {
      const headers = { ...init.headers };
      for (const [k, v] of Object.entries(this.spec.headers || {})) headers[k.toLowerCase()] = this.value(v);
      if (this.protocol) headers['mcp-protocol-version'] = this.protocol;
      const token = oauth ? await oauth.header() : null;   // eslint-disable-line no-await-in-loop
      if (token) headers.authorization = `Bearer ${token}`;
      const signals = [this.closing.signal, signal].filter(Boolean);
      // eslint-disable-next-line no-await-in-loop
      const r = await fetch(url, { ...init, headers, signal: AbortSignal.any(signals) });
      const challenge = r.headers.get('www-authenticate') || '';
      const scope = r.status === 403 && /insufficient_scope/i.test(challenge);
      if (r.status !== 401 && !scope) return r;
      await r.text().catch(() => '');   // eslint-disable-line no-await-in-loop
      if (this.ownAuthorization()) throw new Error(`HTTP ${r.status} — the server refused the Authorization header you gave it`);
      // eslint-disable-next-line no-await-in-loop
      if (r.status === 401 && token && attempt === 0 && await oauth.renew(token)) continue;
      throw new NeedsAuth(scope ? 'it needs more access than you gave it — sign in again' : token ? 'the sign-in expired — sign in again' : 'it needs you to sign in', challenge);
    }
  }

  checkUrl() {
    if (!/^https?:\/\//i.test(String(this.spec.url || ''))) throw new Error('an HTTP MCP server needs an http(s) URL');
  }
}

/** STREAMABLE HTTP (2025-03-26 and later): every message is a POST; the answer is JSON or a short event stream. */
class StreamableHttpTransport extends HttpBase {
  constructor(...a) { super(...a); this.sessionId = null; }

  async open() { this.checkUrl(); }

  async send(msg, { signal = null } = {}) {
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    const hadSession = Boolean(this.sessionId);
    const r = await this.fetch(this.spec.url, { method: 'POST', headers, body: JSON.stringify(msg) }, signal);
    const sid = r.headers.get('mcp-session-id'); if (sid) this.sessionId = sid;
    if (!r.ok) {
      const e = httpError(r.status, await r.text().catch(() => ''));
      if (r.status === 404 && hadSession) { e.code = 'SESSION_GONE'; this.sessionId = null; }
      throw e;
    }
    const wants = msg.id != null && msg.method;
    if (!wants) { if (r.body) await r.body.cancel().catch(() => {}); return; }
    let answered = false;
    const take = (m) => { for (const x of Array.isArray(m) ? m : [m]) { if (x && x.id === msg.id && !x.method) answered = true; this.hooks.message(x); } };
    if (/event-stream/i.test(r.headers.get('content-type') || '')) {
      await readEvents(r.body, (_event, data) => { try { take(JSON.parse(data)); } catch { /* a keep-alive */ } return answered; });
    } else {
      const text = await r.text();
      let m; try { m = JSON.parse(text); } catch { throw new Error('this address did not answer as an MCP server'); }
      take(m);
    }
    if (!answered) throw new Error('the server did not answer this request');
  }

  close() {
    // The server is told the session is over, on its own short clock; nothing waits for it.
    if (this.sessionId) {
      const headers = { 'mcp-session-id': this.sessionId };
      this.sessionId = null;
      const over = new HttpBase(this.spec, this.hooks, this.value, this.auth); over.protocol = this.protocol;
      over.fetch(this.spec.url, { method: 'DELETE', headers }, AbortSignal.timeout(2000)).then((r) => r.body && r.body.cancel()).catch(() => {});
    }
    this.closing.abort();
  }
}

/** HTTP+SSE (2024-11-05): one long GET carries every answer; it names the address messages are POSTed to. */
class SseTransport extends HttpBase {
  constructor(...a) { super(...a); this.endpoint = null; }

  async open({ signal = null } = {}) {
    this.checkUrl();
    const r = await this.fetch(this.spec.url, { method: 'GET', headers: { accept: 'text/event-stream' } }, signal);
    if (!r.ok) throw httpError(r.status, await r.text().catch(() => ''));
    if (!/event-stream/i.test(r.headers.get('content-type') || '')) { if (r.body) await r.body.cancel().catch(() => {}); throw new Error('this address did not answer as an MCP server'); }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the server did not say where to send messages')), 15000);
      const done = (e) => { clearTimeout(timer); if (e) reject(e); else resolve(); };
      readEvents(r.body, (event, data) => {
        if (event === 'endpoint') {
          let u; try { u = new URL(data.trim(), this.spec.url); } catch { done(new Error('the server named no usable address')); return true; }
          // Messages carry the sign-in: they go to the same server or nowhere.
          if (u.origin !== new URL(this.spec.url).origin) { done(new Error('the server sent messages to a different address; refused')); return true; }
          this.endpoint = u.href; done();
          return false;
        }
        try { this.hooks.message(JSON.parse(data)); } catch { /* a keep-alive */ }
        return false;
      }).then(() => { done(new Error('the server closed the stream')); this.hooks.down('the server closed the stream'); },
        (e) => { done(e); this.hooks.down(e.message); });
    });
  }

  async send(msg, { signal = null } = {}) {
    if (!this.endpoint) throw new Error('the server is not connected');
    const r = await this.fetch(this.endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(msg) }, signal);
    const text = await r.text().catch(() => '');
    if (!r.ok) throw httpError(r.status, text);
  }

  close() { this.closing.abort(); }
}

module.exports = { StdioTransport, StreamableHttpTransport, SseTransport, NeedsAuth, readEvents, BASE_ENV };
