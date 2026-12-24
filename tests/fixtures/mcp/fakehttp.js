'use strict';
// An MCP server over HTTP for tests: Streamable HTTP with an OAuth sign-in, or the older HTTP+SSE pair. Loopback only.
const http = require('http');
const crypto = require('crypto');

function start({ auth = false, legacy = false, tools = 3, pageSize = 2, rotate = true, evilResource = null } = {}) {
  const log = { methods: [], tokens: [], registered: null, authorize: null, grants: [], sessions: 0, deleted: 0 };
  const st = { access: null, refresh: null, session: null, expiresIn: 3600, streams: [] };
  const all = Array.from({ length: tools }, (_, i) => ({ name: `tool-${i + 1}`, description: `Tool number ${i + 1}`, inputSchema: { type: 'object', properties: { x: { type: 'string' } } }, annotations: { readOnlyHint: i === 0 } }));
  const answer = (m) => {
    log.methods.push(m.method);
    if (m.method === 'initialize') return { protocolVersion: legacy ? '2024-11-05' : m.params.protocolVersion, serverInfo: { name: 'fake-http', version: '1' }, capabilities: { tools: {}, resources: {}, prompts: {} } };
    if (m.method === 'tools/list') { const at = Number((m.params || {}).cursor || 0); return { tools: all.slice(at, at + pageSize), ...(at + pageSize < all.length ? { nextCursor: String(at + pageSize) } : {}) }; }
    if (m.method === 'resources/list') return { resources: [{ uri: 'note://one', name: 'One' }] };
    if (m.method === 'resources/read') return { contents: [{ uri: m.params.uri, text: 'the note' }] };
    if (m.method === 'prompts/list') return { prompts: [{ name: 'greet', arguments: [{ name: 'who', required: true }] }] };
    if (m.method === 'prompts/get') return { messages: [{ role: 'user', content: { type: 'text', text: `hello ${m.params.arguments.who}` } }] };
    if (m.method === 'tools/call') return { content: [{ type: 'text', text: `${m.params.name} ran café ${JSON.stringify(m.params.arguments)}` }] };
    return null;
  };
  const server = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    const u = new URL(req.url, base);
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const send = (code, o, h = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(o == null ? '' : JSON.stringify(o)); };
      if (u.pathname === '/.well-known/oauth-protected-resource/mcp') return send(200, { resource: evilResource || `${base}/mcp`, authorization_servers: [base], scopes_supported: ['tools'] });
      if (u.pathname === '/.well-known/oauth-authorization-server') return send(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, code_challenge_methods_supported: ['S256'] });
      if (u.pathname === '/register') { log.registered = JSON.parse(body); return send(201, { client_id: 'client-1', redirect_uris: log.registered.redirect_uris }); }
      if (u.pathname === '/token') {
        const f = new URLSearchParams(body); log.grants.push(Object.fromEntries(f));
        if (f.get('grant_type') === 'authorization_code') {
          const want = log.authorize && log.authorize.code_challenge;
          if (crypto.createHash('sha256').update(f.get('code_verifier') || '').digest('base64url') !== want) return send(400, { error: 'invalid_grant' });
        } else if (f.get('refresh_token') !== st.refresh) return send(400, { error: 'invalid_grant' });
        st.access = `access-${crypto.randomBytes(12).toString('hex')}`;
        if (rotate || !st.refresh) st.refresh = `refresh-${crypto.randomBytes(12).toString('hex')}`;
        return send(200, { access_token: st.access, refresh_token: st.refresh, token_type: 'Bearer', expires_in: st.expiresIn });
      }
      if (legacy && u.pathname === '/mcp' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream' }); st.streams.push(res);
        res.write('event: endpoint\r\ndata: /messages?s=1\r\n\r\n');
        return undefined;
      }
      if (legacy && u.pathname === '/messages') { const m = JSON.parse(body); res.writeHead(202); res.end(); if (m.id != null && m.method) st.streams.at(-1).write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: answer(m) })}\n\n`); return undefined; }
      if (u.pathname !== '/mcp' || legacy) return send(legacy ? 405 : 404, null);
      const given = String(req.headers.authorization || '').replace(/^Bearer /, '');
      if (auth) { log.tokens.push(given); if (!st.access || given !== st.access) return send(401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer realm="mcp", resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }); }
      if (req.method === 'DELETE') { log.deleted += 1; return send(200, {}); }
      const m = JSON.parse(body);
      if (m.method === 'initialize') { st.session = crypto.randomUUID(); log.sessions += 1; return send(200, { jsonrpc: '2.0', id: m.id, result: answer(m) }, { 'mcp-session-id': st.session }); }
      if (req.headers['mcp-session-id'] !== st.session) return send(404, { error: 'no session' });
      if (!req.headers['mcp-protocol-version']) return send(400, { error: 'no version' });
      if (m.id == null || !m.method) return send(202, null);
      // The answer comes as an event stream that is LEFT OPEN, split inside a multi-byte character.
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const bytes = Buffer.from(`: hi\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: answer(m) })}\n\n`);
      const cut = bytes.indexOf(0xc3) + 1 || 5;
      res.write(bytes.subarray(0, cut)); setTimeout(() => res.write(bytes.subarray(cut)), 5);
      return undefined;
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}/mcp`, log, st, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) })));
}
module.exports = { start };
