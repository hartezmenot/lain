'use strict';

/**
 * OPENCODE MCP (tools/opencode-mcp/server.js) — free OpenCode models as MCP
 * tools through the signed-in `opencode` binary, no API key.
 *
 * Pinned against a fake `opencode` shim:
 *   - models: only *-free / big-pickle count as free (entitlement pattern);
 *   - ask: NDJSON text parts become the answer, read-only plan agent flags;
 *   - code: build agent + --auto in the caller's cwd;
 *   - a quota error event becomes an isError RESULT (not an RPC error), because
 *     opencode exits 0 on quota — the event stream is the truth.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');

function fakeOpencode() {
  const dir = tmpdir('ocmcp-fake-');
  const shim = path.join(dir, 'opencode-fake');
  fs.writeFileSync(shim, [
    '#!/usr/bin/env node',
    "const args = process.argv.slice(2);",
    "if (args[0] === 'models') {",
    "  ['opencode/big-pickle', 'opencode/deepseek-v4.1-flash-free', 'opencode-go/deepseek-v4-pro', 'heretic/qwen4-heretic-q4', 'opencode-free/thing'].forEach((m) => console.log(m));",
    "  process.exit(0);",
    '}',
    "if (args[0] === 'run') {",
    "  if (process.env.OPENCODE_FAKE_LOG) require('fs').writeFileSync(process.env.OPENCODE_FAKE_LOG, JSON.stringify(args));",
    "  const prompt = args[args.length - 1] || '';",
    "  const ev = (o) => console.log(JSON.stringify(o));",
    "  ev({ type: 'step_start', part: { type: 'step-start' } });",
    "  if (prompt.includes('FAILQUOTA')) { ev({ type: 'error', error: { type: 'provider.quota', message: 'Free usage limit reached' } }); process.exit(0); }",
    "  if (args.includes('--auto')) ev({ type: 'text', part: { type: 'tool', tool: 'edit_file' } });",
    "  ev({ type: 'text', part: { type: 'text', text: 'hello from shim' } });",
    "  if (args.includes('--auto')) ev({ type: 'text', part: { type: 'text', text: ' edited.' } });",
    '  process.exit(0);',
    '}',
    "console.error('fake opencode: unknown args ' + args.join(' ')); process.exit(3);",
    '',
  ].join('\n'));
  fs.chmodSync(shim, 0o755);
  return shim;
}

module.exports = async function () {
  if (process.platform === 'win32') return;   // the shim is a POSIX executable
  const server = require('../../tools/opencode-mcp/server');
  const prevBin = process.env.OPENCODE_BIN;
  process.env.OPENCODE_BIN = fakeOpencode();
  try {
    await test('OCMCP MODELS: free = *-free / big-pickle / opencode-free provider only', async () => {
      const r = await server.callTool('opencode_models', {});
      assert.strictEqual(r.isError, undefined);
      const text = r.content[0].text;
      assert.match(text, /opencode\/big-pickle/);
      assert.match(text, /deepseek-v4\.1-flash-free/);
      assert.match(text, /opencode-free\/thing/);
      assert.ok(!/deepseek-v4-pro/.test(text), 'a Go (paid) model is not listed as free');
      assert.ok(!/heretic/.test(text), 'foreign providers are not listed as free');
      assert.match(text, /3 of 5/);
    });

    await test('OCMCP ASK: text parts become the answer; quota events become isError results', async () => {
      const ok = await server.callTool('opencode_ask', { prompt: 'hi' });
      assert.strictEqual(ok.isError, undefined);
      assert.strictEqual(ok.content[0].text, 'hello from shim');
      const quota = await server.callTool('opencode_ask', { prompt: 'FAILQUOTA please' });
      assert.strictEqual(quota.isError, true, 'opencode exits 0 on quota — the error EVENT is the failure');
      assert.match(quota.content[0].text, /Free usage limit reached/);
      const missing = await server.callTool('opencode_ask', {});
      assert.strictEqual(missing.isError, true);
    });

    await test('OCMCP CODE: build agent run carries a tools-used note', async () => {
      const r = await server.callTool('opencode_code', { prompt: 'edit it', cwd: os_tmp(), smoke: false });
      assert.strictEqual(r.isError, undefined);
      assert.match(r.content[0].text, /hello from shim edited\./);
      assert.match(r.content[0].text, /tools used: edit_file/);
    });

    await test('OCMCP BATCH RULE: preamble imposes read→write-all→stop; the SERVER smoke-runs after', async () => {
      const dir = tmpdir('ocmcp-batch-');
      const log = path.join(dir, 'args.json');
      process.env.OPENCODE_FAKE_LOG = log;
      try {
        const pass = await server.callTool('opencode_code', { prompt: 'rename the thing', cwd: dir, smokeCommand: 'true' });
        assert.strictEqual(pass.isError, undefined);
        assert.match(pass.content[0].text, /SMOKE \(true\): PASSED/);
        const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
        const sent = seen.join(' ');
        assert.match(sent, /Batch discipline \(supervisor-held plan\)/, 'the batch preamble reaches the build agent');
        assert.match(sent, /READ only what this change needs/);
        assert.match(sent, /WRITE ALL/);
        assert.match(sent, /STOP\. Do NOT run tests/, 'the build agent is told not to test — the server smokes');
        assert.ok(seen.includes('--auto'), 'build agent runs auto-approved');

        const fail = await server.callTool('opencode_code', { prompt: 'rename the thing', cwd: dir, smokeCommand: 'false' });
        assert.strictEqual(fail.isError, true, 'a failed smoke is an error result for small-step fixing');
        assert.match(fail.content[0].text, /SMOKE \(false\): FAILED/);
        assert.match(fail.content[0].text, /small steps/);
      } finally { delete process.env.OPENCODE_FAKE_LOG; }
    });

    await test('OCMCP PARSE: step/tool/error events classify correctly', async () => {
      const nd = [
        { type: 'step_start', part: { type: 'step-start' } },
        { type: 'text', part: { type: 'text', text: 'A' } },
        { type: 'text', part: { type: 'tool', tool: 'bash' } },
        { type: 'text', part: { type: 'text', text: 'B' } },
      ].map((o) => JSON.stringify(o)).join('\n');
      const p = server.parseRun(nd);
      assert.strictEqual(p.text, 'AB');
      assert.deepStrictEqual(p.tools, ['bash']);
      assert.deepStrictEqual(p.errors, []);
      assert.strictEqual(server.parseRun('not json\n').text, '');
    });

    function os_tmp() { return tmpdir('ocmcp-cwd-'); }
  } finally {
    if (prevBin == null) delete process.env.OPENCODE_BIN; else process.env.OPENCODE_BIN = prevBin;
  }
};
