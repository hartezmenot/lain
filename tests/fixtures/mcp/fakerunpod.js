#!/usr/bin/env node
'use strict';
// Runpod's list-pods and get-pod over stdio, answered from the JSON file in FAKE_PODS (read on every call), for tests only.
// As the real one: list-pods has no live use (runtime null), get-pod has. "down" in the file refuses every call.
const fs = require('fs');
let buf = '';
const out = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const tool = (name, annotations) => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, annotations });
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.id == null) continue;
    if (m.method === 'initialize') out({ id: m.id, result: { protocolVersion: m.params.protocolVersion, serverInfo: { name: 'runpod', version: '1' }, capabilities: { tools: {} } } });
    else if (m.method === 'tools/list') out({ id: m.id, result: { tools: [tool('list-pods', { readOnlyHint: true }), tool('get-pod', { readOnlyHint: true }), tool('delete-pod', { destructiveHint: true })] } });
    else if (m.method === 'tools/call') {
      const pods = JSON.parse(fs.readFileSync(process.env.FAKE_PODS, 'utf8'));
      if (process.env.FAKE_PODS_LOG) fs.appendFileSync(process.env.FAKE_PODS_LOG, `${m.params.name}\n`);
      if (pods === 'down') { out({ id: m.id, error: { code: -32000, message: 'unavailable' } }); continue; }
      const v = m.params.name === 'get-pod' ? pods.find((p) => p.id === m.params.arguments.id) : { pods: pods.map((p) => ({ ...p, runtime: null })), pagination: { hasNextPage: false, nextCursor: null } };
      out({ id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(v) }] } });
    } else out({ id: m.id, error: { code: -32601, message: 'no such method' } });
  }
});
