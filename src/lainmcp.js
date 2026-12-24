'use strict';

/** LAIN'S OWN TOOLS AS AN MCP SERVER FOR ONE RUNTIME TURN.
 *
 * Claude Code (and any runtime that accepts --mcp-config) can call LAIN's
 * tools instead of its own. The bridge lives in the LAIN process, where the
 * app, session, permissions and checkpoints are; a small stdio script
 * (tools/lain-mcp/server.js) forwards the runtime's MCP messages to it over
 * loopback HTTP with a per-turn token.
 */

const http = require('http');
const crypto = require('crypto');

const PROTOCOL_VERSION = '2025-03-26';
const SERVER_INFO = { name: 'lain', version: '0.1.0' };

/** Tools that would recurse into LAIN or wait on a person who is not at this prompt. */
const SKIP = new Set(['Agent', 'hand_to_coding_agent', 'ask_user']);

function toolDefs(app, session) {
  const tools = require('./tools');
  const list = tools.schemas(app, { session });   // the person's MCP servers come with them, through LAIN's trust and gates
  return list
    .filter((t) => t && t.name && !SKIP.has(t.name))
    .map((t) => ({
      name: t.name,
      description: String(t.description || t.name).slice(0, 2000),
      inputSchema: t.parameters && typeof t.parameters === 'object' ? t.parameters : { type: 'object', properties: {} },
    }));
}

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text: String(text == null ? '' : text) }], ...(isError ? { isError: true } : {}) };
}

async function callTool(app, session, turnId, signal, name, args, steer = null) {
  const tools = require('./tools');
  if (!tools.has(name, app)) return textResult(`unknown LAIN tool "${name}"`, true);
  const ctx = {
    cwd: session.cwd, signal: signal || null, session, ask: null, app,
    checkpoints: app.checkpoints || null, turnId, workOrder: null, via: 'runtime',
  };
  const r = await tools.execute(name, args || {}, ctx);
  // A BACKGROUND RESULT THAT ARRIVED MEANWHILE rides on this one: the runtime runs its own steps, so nothing else carries it in.
  const fresh = signal && signal.aborted ? '' : require('./bgdetach').takeContext(session);
  const output = r && r.output != null ? r.output : '';
  // AND SO DOES WHAT THE PERSON SENT WITH A SECOND ENTER (runtimedispatch.js wraps it).
  const said = steer && !(signal && signal.aborted) ? steer() : '';
  return textResult([output, fresh ? `<lain-context>\n${fresh}\n</lain-context>` : '', said].filter((s, i) => !i || s).join('\n\n'), Boolean(r && r.isError));
}

async function handle(app, session, turnId, signal, msg, steer = null) {
  const { id, method, params } = msg || {};
  const isNotification = id == null;
  try {
    let result;
    switch (method) {
      case 'initialize':
        result = {
          protocolVersion: (params && params.protocolVersion) || PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
        };
        break;
      case 'ping': result = {}; break;
      case 'tools/list': result = { tools: toolDefs(app, session) }; break;
      case 'tools/call': {
        const name = params && params.name;
        const args = (params && params.arguments) || {};
        try { result = await callTool(app, session, turnId, signal, name, args, steer); }
        catch (e) { result = textResult(String((e && e.message) || e), true); }
        break;
      }
      case 'notifications/initialized':
      case 'notifications/cancelled': return null;
      default:
        if (!isNotification) return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } };
        return null;
    }
    return isNotification ? null : { jsonrpc: '2.0', id, result };
  } catch (e) {
    return isNotification ? null : { jsonrpc: '2.0', id, error: { code: -32000, message: String((e && e.message) || e).slice(0, 1000) } };
  }
}

/** Start the bridge for ONE runtime turn. Resolves to { url, token, close }. */
function start({ app, session, turnId, signal = null, steer = null }) {
  const token = crypto.randomBytes(24).toString('hex');
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.headers['x-lain-token'] !== token) {
      res.statusCode = 403;
      return res.end('forbidden');
    }
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 4 * 1024 * 1024) req.destroy(); });
    req.on('end', async () => {
      let msg;
      try { msg = JSON.parse(body); } catch { res.statusCode = 400; return res.end('bad json'); }
      const out = await handle(app, session, turnId, signal, msg, steer);
      if (!out) { res.statusCode = 204; return res.end(); }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(out));
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        token,
        close: () => { try { server.close(); } catch { /* gone */ } },
      });
    });
  });
}

module.exports = { start, handle, toolDefs, callTool, PROTOCOL_VERSION, SERVER_INFO, SKIP };
