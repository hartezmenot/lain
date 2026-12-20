'use strict';

/** THE FEATURE LEDGER: real names, counted once, at the place every call passes. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { test, tmpdir } = require('../helpers');
const ledger = require('../../src/featureledger');
const tools = require('../../src/tools');

/** Each test counts in a home of its own. */
async function fresh(fn) {
  const was = process.env.LAIN_CONFIG_DIR;
  process.env.LAIN_CONFIG_DIR = tmpdir('lain-ledger-');
  try { await fn(); } finally { process.env.LAIN_CONFIG_DIR = was; }
}
const uses = (m) => Object.fromEntries([...m].map(([n, c]) => [n, c.uses]));

module.exports = async function () {
  await test('FEATURE LEDGER: every call counts, a tool behind call_tool by its own name, an unknown name not at all', () => fresh(async () => {
    const cwd = tmpdir('lain-ledger-p-');
    fs.writeFileSync(path.join(cwd, 'secret-name.txt'), 'hello\n');
    const ctx = { cwd, session: { cwd, messages: [] } };
    assert.strictEqual(ledger.read().calls, 0);
    await tools.execute('read_file', { path: 'secret-name.txt' }, ctx);
    await tools.execute('read_file', { path: 'missing.txt' }, ctx);
    await tools.execute('call_tool', { name: 'file_info', arguments: { path: 'secret-name.txt' } }, ctx);
    await tools.execute('no_such_tool_at_all', {}, ctx);
    const l = ledger.read();
    assert.deepStrictEqual(uses(l.tools), { read_file: 2, file_info: 1, call_tool: 1 });
    assert.strictEqual(l.tools.get('read_file').failed, 1);
    const dir = path.join(process.env.LAIN_CONFIG_DIR, 'usage');
    const raw = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
    assert.ok(!raw.includes('secret-name'), 'names of features only, never arguments');
    assert.ok(raw.includes('"via":'), 'how it was reached is kept');
  }));

  await test('FEATURE LEDGER: a call another harness sends through LAIN is LAIN\'s; that harness\'s own tool is counted apart', () => fresh(async () => {
    const cwd = tmpdir('lain-ledger-m-');
    const session = { cwd, messages: [] };
    await require('../../src/lainmcp').callTool({ session, cfg: {} }, session, 't1', null, 'list_dir', { path: '.' });
    ledger.note({ kind: 'outside', name: 'Bash', via: 'claude-code' });
    const l = ledger.read();
    assert.deepStrictEqual(uses(l.tools), { list_dir: 1 });
    assert.deepStrictEqual(uses(l.outside), { Bash: 1 });
  }));

  await test('FEATURE LEDGER: a runtime turn counts only the tools that runtime brought itself; LAIN\'s arrive through the bridge', () => fresh(async () => {
    const rd = require('../../src/runtimedispatch'); const mi = require('../../src/modelinventory'); const rc = require('../../src/runtimeconnections');
    const cc = require('../../src/drivers/claudecode');
    const { App } = require('../../src/app');
    const app = new App({ out: { write() { return true; }, columns: 80, rows: 24, isTTY: false, on() {} }, interactive: false, cwd: tmpdir('lain-ledger-r-') });
    const was = [mi.codingSelection, rc.rowFor, cc.agent];
    try {
      mi.codingSelection = () => ({ modelId: 'claude-code/opus', connectionId: null });
      rc.rowFor = () => ({ runtime: 'claude-code', roles: ['AGENT'], label: 'Opus' });
      cc.agent = async function* agent() {
        for (const [id, name] of [['1', 'mcp__lain__read_file'], ['2', 'lain_grep'], ['3', 'Bash']]) { yield { type: 'runtime_tool', id, name, input: {} }; yield { type: 'runtime_tool_result', id }; }
        yield { type: 'text', chunk: 'Done.' };
      };
      let last = null;
      for await (const ev of rd.run(app, 'go', null, {})) last = ev;
      assert.strictEqual(last.record.stopReason, 'end', JSON.stringify(last.record.errors));
    } finally { [mi.codingSelection, rc.rowFor, cc.agent] = was; }
    assert.deepStrictEqual(uses(ledger.read().outside), { Bash: 1 });
  }));

  await test('FEATURE LEDGER: nothing is called unused before there is enough history', () => fresh(async () => {
    assert.match(ledger.say(ledger.report())[0], /nothing counted yet/);
    const now = Date.now();
    ledger.note({ name: 'grep', at: now - 8 * 86_400_000 });
    let r = ledger.report(null, now);
    assert.ok(!r.idleShown.includes('grep') && r.idleShown.includes('shell'));
    assert.ok(r.idleHidden.includes('file_info'));
    assert.strictEqual(r.enough, false);
    assert.match(ledger.say(r, { full: true }).join('\n'), /Too early/);
    for (let i = 0; i < ledger.ENOUGH_CALLS; i += 1) ledger.note({ name: 'grep', at: now });
    r = ledger.report(null, now);
    assert.strictEqual(r.enough, true);
    assert.match(ledger.say(r, { full: true }).join('\n'), /not proof/);
  }));

  await test('FEATURE LEDGER: a command is counted, and /lain shows the ledger even in a project with no .lain', () => fresh(async () => {
    const cwd = tmpdir('lain-ledger-c-');
    let out = '';
    const app = { session: { id: 's', cwd, messages: [] }, cfg: {}, render: { write: (s) => { out += s; }, notice() {}, openSurface() {}, doneSurface() {} } };
    const commands = require('../../src/commands');
    await commands.run(app, '/lain');
    assert.strictEqual(uses(ledger.read().commands)['/lain'], 1);
    assert.match(out, /Feature use since/);
    out = '';
    await commands.run(app, '/lain usage');
    assert.match(out, /Not used yet, behind tool_search: .*file_info/);
  }));
};
