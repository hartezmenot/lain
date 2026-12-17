'use strict';

/**
 * STDIO MCP BRIDGE TO LAIN'S TOOLS.
 *
 * Claude Code spawns this script (via --mcp-config) for one LAIN runtime turn.
 * It forwards each MCP JSON-RPC message to the LAIN process that started the
 * turn (LAIN_MCP_URL + LAIN_MCP_TOKEN) and writes the reply to stdout.
 * It holds no state and runs no tool itself.
 */

const http = require('http');
const readline = require('readline');

const URL_ = process.env.LAIN_MCP_URL || '';
const TOKEN = process.env.LAIN_MCP_TOKEN || '';

function post(msg) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL('/mcp', URL_); } catch { return resolve(null); }
    const body = JSON.stringify(msg);
    const req = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        'x-lain-token': TOKEN,
      },
    }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => {
        if (res.statusCode === 204 || !data) return resolve(null);
        try { resolve(JSON.parse(data)); } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.end(body);
  });
}

if (require.main === module) {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line) => {
    const t = line.trim();
    if (!t) return;
    let msg;
    try { msg = JSON.parse(t); } catch { return; }
    post(msg).then((out) => { if (out) process.stdout.write(`${JSON.stringify(out)}\n`); });
  });
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));
}

module.exports = { post };
