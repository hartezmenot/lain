'use strict';

/** A MODEL CONTEXT PROTOCOL CLIENT — JSON-RPC 2.0 over any transport of mcptransport.js: the handshake, what the server
 *  offers, and calls with a deadline, a cancel and one quiet reconnect when the server forgot the session. */

const T = require('./mcptransport');

const PROTOCOL_VERSION = '2025-06-18';
const SPOKEN = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
const TIMEOUT_MS = 20000;
/** The first answer may wait for `npx` / `uvx` to download the server. */
const START_MS = 60000;
const CALL_MS = 120000;
const MAX_PAGES = 50;

class McpClient {
  constructor(spec, { resolve = null, auth = null } = {}) {
    this.spec = spec;
    this.resolve = resolve || ((ref) => require('./credentials').resolve(ref));
    this.auth = auth;
    this.transport = null;
    this.seq = 0;
    this.pending = new Map();
    this.server = null;
    this.instructions = '';
    this.capabilities = {};
    this.tools = []; this.resources = []; this.prompts = [];
    this.state = 'DISCONNECTED';
    this.why = '';
    this.challenge = '';
    this.stderr = '';
    /** Called when the server says its tools changed (integrations.js refreshes the catalog). */
    this.onChange = null;
  }

  value(v) { return v && typeof v === 'object' && v.ref ? (this.resolve(v.ref) || '') : String(v == null ? '' : v); }

  open(Kind) {
    const mine = {};
    const hooks = {
      message: (m) => { if (this.transport === mine.t) this.onMessage(m); },
      stderr: (s) => { this.stderr = (this.stderr + s).slice(-2000); },
      down: (why) => {
        if (this.transport !== mine.t) return;
        this.failAll(why);
        if (this.state === 'CONNECTED') { this.state = 'DISCONNECTED'; this.why = why; }
      },
    };
    mine.t = new Kind(this.spec, hooks, (v) => this.value(v), this.auth);
    this.transport = mine.t;
    return mine.t;
  }

  async handshake(Kind) {
    const t = this.open(Kind);
    await t.open();
    const init = await this.request('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'LAIN', version: '1' } }, { timeoutMs: START_MS, retry: false });
    const spoken = String((init && init.protocolVersion) || '');
    if (!SPOKEN.has(spoken)) throw new Error(`it speaks MCP ${spoken || '(unknown)'}, which LAIN does not`);
    t.protocol = spoken;
    this.server = init.serverInfo || null;
    this.instructions = String(init.instructions || '').slice(0, 2000);
    this.capabilities = init.capabilities || {};
    await this.notify('notifications/initialized');
  }

  async connect() {
    this.state = 'CONNECTING'; this.why = ''; this.challenge = '';
    try {
      const kind = this.spec.transport;
      if (kind === 'sse') await this.handshake(T.SseTransport);
      else if (kind === 'http') {
        try { await this.handshake(T.StreamableHttpTransport); } catch (e) {
          // AN OLDER SERVER refuses the POST outright: the same address is tried as HTTP+SSE, as the protocol says.
          if (![400, 404, 405].includes(e.status)) throw e;
          this.shut();
          try { await this.handshake(T.SseTransport); } catch (e2) { throw e2.code === 'NEEDS_AUTH' ? e2 : e; }
        }
      } else await this.handshake(T.StdioTransport);
      await this.refresh();
      this.state = 'CONNECTED';
      return { ok: true };
    } catch (e) {
      const auth = e.code === 'NEEDS_AUTH';
      this.shut();
      this.state = auth ? 'NEEDS_AUTH' : 'FAILED';
      this.challenge = e.challenge || '';
      const cause = e.cause && (e.cause.code || e.cause.message) ? ` (${e.cause.code || e.cause.message})` : '';
      const tail = !auth && this.stderr ? ` — ${this.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 200)}` : '';
      this.why = require('./redact').text(String(e.message || e).slice(0, 300) + cause + tail);
      return { ok: false, why: this.why, needsAuth: auth };
    }
  }

  /** What it offers, every page of it. */
  async refresh() {
    this.tools = this.capabilities.tools ? await this.list('tools/list', 'tools') : [];
    this.resources = this.capabilities.resources ? await this.list('resources/list', 'resources').catch(() => []) : [];
    this.prompts = this.capabilities.prompts ? await this.list('prompts/list', 'prompts').catch(() => []) : [];
  }

  async list(method, key) {
    const out = []; const seen = new Set();
    let cursor = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      // eslint-disable-next-line no-await-in-loop -- a page names the next one
      const r = (await this.request(method, cursor ? { cursor } : {})) || {};
      if (Array.isArray(r[key])) out.push(...r[key]);
      cursor = r.nextCursor;
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
    }
    return out;
  }

  onMessage(m) {
    if (!m || typeof m !== 'object') return;
    if (m.id != null && !m.method) {
      const p = this.pending.get(m.id);
      if (!p) return;
      if (m.error) p.reject(new Error(m.error.message || 'MCP error')); else p.resolve(m.result);
    } else if (m.id != null) {
      // A REQUEST FROM THE SERVER: a ping is answered; sampling, roots and the rest LAIN does not offer.
      const answer = m.method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'LAIN does not offer this to MCP servers' } };
      this.transport.send({ jsonrpc: '2.0', id: m.id, ...answer }).catch(() => {});
    } else if (/^notifications\/(tools|resources|prompts)\/list_changed$/.test(m.method) && this.state === 'CONNECTED') {
      this.refresh().then(() => { if (this.onChange) this.onChange(this); }).catch(() => { /* the old list stands */ });
    }
  }

  failAll(why) { for (const p of [...this.pending.values()]) p.reject(new Error(why)); }

  async request(method, params, { timeoutMs = TIMEOUT_MS, signal = null, retry = true } = {}) {
    try { return await this.once(method, params, timeoutMs, signal); } catch (e) {
      if (e.code !== 'SESSION_GONE' || !retry) throw e;
      // THE SERVER FORGOT THE SESSION (a restart, an idle limit): a new one, and the request once more — it was not run.
      await this.handshake(T.StreamableHttpTransport);
      return this.once(method, params, timeoutMs, signal);
    }
  }

  once(method, params, timeoutMs, signal) {
    const id = ++this.seq;
    const t = this.transport;
    if (!t) return Promise.reject(new Error('the server is not connected'));
    const stop = new AbortController();
    return new Promise((resolve, reject) => {
      const end = (fn, v) => { if (!this.pending.delete(id)) return; clearTimeout(timer); if (signal) signal.removeEventListener('abort', aborted); fn(v); };
      const giveUp = (why) => {
        end(reject, new Error(why));
        if (method !== 'initialize') t.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: why } }).catch(() => {});
        stop.abort();
      };
      const aborted = () => giveUp('cancelled');
      const timer = setTimeout(() => giveUp(`${method}: no answer within ${Math.round(timeoutMs / 1000)}s`), timeoutMs);
      this.pending.set(id, { resolve: (v) => end(resolve, v), reject: (e) => end(reject, e) });
      if (signal) { if (signal.aborted) { aborted(); return; } signal.addEventListener('abort', aborted, { once: true }); }
      t.send({ jsonrpc: '2.0', id, method, params: params || {} }, { signal: stop.signal }).catch((e) => end(reject, e));
    });
  }

  async notify(method, params = {}) { await this.transport.send({ jsonrpc: '2.0', method, params }).catch(() => {}); }

  async ask(method, params, { signal = null, timeoutMs = CALL_MS } = {}) {
    if (this.state !== 'CONNECTED') throw new Error(`${this.spec.id} is not connected`);
    try { return await this.request(method, params, { timeoutMs, signal }); } catch (e) {
      if (e.code === 'NEEDS_AUTH') { this.shut(); this.state = 'NEEDS_AUTH'; this.why = e.message; this.challenge = e.challenge; }
      throw e;
    }
  }

  call(name, args, opts) { return this.ask('tools/call', { name, arguments: args || {} }, opts); }
  readResource(uri, opts) { return this.ask('resources/read', { uri }, opts); }
  getPrompt(name, args, opts) { return this.ask('prompts/get', { name, arguments: args || {} }, opts); }

  shut() { this.failAll('closed'); const t = this.transport; this.transport = null; if (t) t.close(); }

  close() { this.shut(); if (this.state === 'CONNECTED' || this.state === 'CONNECTING') this.state = 'DISCONNECTED'; }
}

module.exports = { McpClient, PROTOCOL_VERSION };
