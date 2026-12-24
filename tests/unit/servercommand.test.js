'use strict';

/** `/<server>`: a command per MCP server and Claude Code plugin — its menu, its skills, and connecting in one step. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');

module.exports = async function () {
  const { App } = require('../../src/app');
  const ig = require('../../src/integrations');
  const commands = require('../../src/commands');
  const sc = require('../../src/servercommand');
  const skills = require('../../src/skills');
  const creds = require('../../src/credentials');
  const http = require('../fixtures/mcp/fakehttp');
  const FAKE = path.join(__dirname, '..', 'fixtures', 'mcp', 'fakemcp.js');
  const put = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };

  const home = tmpdir('sc-claude-'); const plug = path.join(home, 'plug');
  put(path.join(home, 'settings.json'), { enabledPlugins: { 'pods@x': true, 'off@x': false } });
  put(path.join(home, 'plugins', 'installed_plugins.json'), { plugins: { 'pods@x': [{ installPath: plug }], 'off@x': [{ installPath: path.join(home, 'off') }] } });
  put(path.join(plug, 'skills', 'pods', 'SKILL.md'), '---\nname: pods\ndescription: >-\n  Start here when\n  unsure: it picks.\nmetadata:\n  author: x\n---\nRun ${CLAUDE_PLUGIN_ROOT}/go.');
  put(path.join(plug, 'skills', 'pods-cost', 'SKILL.md'), '---\nname: pods-cost\ndescription: Find idle\n  spend.\n---\nLook.');
  put(path.join(home, 'off', 'skills', 'hidden-one', 'SKILL.md'), '---\nname: hidden-one\ndescription: no\n---\nx');
  const saved = process.env.CLAUDE_CONFIG_DIR; const realFound = ig.foundMcp;
  process.env.CLAUDE_CONFIG_DIR = home;
  creds.useBackend(creds.memoryBackend());

  /** An App whose panel answers with the row whose label starts with each given text, in turn. */
  const mk = (picks = null) => {
    const app = new App({ out: { write() {}, on() {}, columns: 100, rows: 30, isTTY: false }, interactive: false, cwd: tmpdir('sc-') });
    const seen = { text: '', panels: [], line: null };
    app.render = { write: (t) => { seen.text += t; }, openSurface() {}, doneSurface() {}, notice(l, t) { seen.text += t; } };
    app.input = { setLine(t) { seen.line = t; } };
    if (picks) app.ui = { enabled: true, noteSystem(t) { seen.text += t; }, setInput() {}, async ask(p) { seen.panels.push(p); const want = picks.shift(); if (want == null) return null; const it = p.items.find((i) => i.selectable !== false && i.label.startsWith(want)); assert.ok(it, `${want} in ${p.items.map((i) => i.label).join(' | ')}`); return it.value; } };
    return { app, seen };
  };
  const drop = (app) => { for (const id of Object.keys(ig.store(app).mcp)) ig.removeMcp(app, id); };

  try {
    await test('/<server>: a plugin\'s skills are listed with their whole description, for the person and not the model', async () => {
      const { app } = mk();
      const idx = skills.forApp(app);
      assert.strictEqual(idx.byName.get('pods').description, 'Start here when unsure: it picks.');
      assert.strictEqual(idx.byName.get('pods-cost').description, 'Find idle spend.');
      assert.ok(!idx.byName.has('hidden-one'), 'a plugin switched off is not read');
      assert.ok(!/pods/.test(skills.prompt(app)), 'nothing is added to each request');
      const x = skills.expand(app, 'pods', 'list them');
      assert.ok(x.text.includes(`Run ${plug}/go.`) && /Request: list them/.test(x.text), x.text);
      const names = sc.offered(app, (n) => commands.REGISTRY.has(n)).map((c) => c.name);
      assert.strictEqual(names.filter((n) => n === '/pods').length, 1); assert.ok(names.includes('/pods-cost'));
      assert.ok(commands.looksLikeCommand('/pods', app)); assert.ok(!commands.looksLikeCommand('/pods'));
      assert.ok(!commands.looksLikeCommand('/usr/bin/pods', app)); assert.strictEqual(sc.command(app, '/nope'), null);
    });

    await test('/<server> menu: a skill lands on the prompt line unsent; as text where there is no panel; words after it go to its skill', async () => {
      const a = mk(['/pods-cost']);
      await commands.run(a.app, '/pods');
      assert.strictEqual(a.seen.line, '/pods-cost ');
      const b = mk();
      await commands.run(b.app, '/pods');
      assert.match(b.seen.text, /\/pods-cost\s+.*Find idle spend/);
      let sent = null; b.app.handle = async (t, o) => { sent = [t, o]; };
      await commands.run(b.app, '/pods what is running');
      assert.match(sent[0], /Request: what is running$/); assert.strictEqual(sent[1].asText, true);
    });

    await test('/<server> Connect: adds a server found in another program and signs in, in one step', async () => {
      const s = await http.start({ auth: true }); const imp = require('../../src/mcpimport');
      const { app, seen } = mk(['Connect']); const realAdd = imp.add; const realLogin = ig.login; let signin = null;
      ig.foundMcp = (a) => (Object.keys(ig.store(a).mcp).length ? [] : [{ key: 'k', name: 'pods', from: 'Claude Code plugin pods', transport: 'http' }]);
      imp.add = (a, key) => { assert.strictEqual(key, 'k'); return ig.addMcp(a, { name: 'pods', transport: 'http', url: s.url }); };
      ig.login = async (a, id) => { signin = id; return { ok: true, url: 'https://sign.in/', done: Promise.resolve({ ok: true, server: { capabilities: { tools: [1, 2] } } }) }; };
      try {
        assert.strictEqual(sc.entries(app).filter((e) => e.name === 'pods').length, 1, 'the server and its plugin are one entry');
        await commands.run(app, '/pods');
        await new Promise((r) => setImmediate(r));
        assert.strictEqual(signin, 'pods'); assert.match(seen.text, /sign\.in[\s\S]*Signed in to pods · 2 tools/);
        assert.ok(sc.actions(app, sc.entries(app).find((e) => e.name === 'pods')).some((x) => x.label === 'Sign in'));
      } finally { imp.add = realAdd; ig.login = realLogin; ig.foundMcp = realFound; drop(app); await s.close(); }
    });

    await test('/mcp alone: pick a server, then its menu; permissions, disable and enable, and remove only after a yes', async () => {
      const { app, seen } = mk(['godot', 'Permissions', 'TRUSTED']);
      try {
        assert.ok(ig.addMcp(app, { name: 'godot', transport: 'stdio', command: [process.execPath, FAKE] }).ok);
        await commands.run(app, '/mcp');
        assert.strictEqual(ig.store(app).mcp.godot.trust, 'TRUSTED'); assert.strictEqual(seen.panels.length, 3);
        const again = async (...p) => { app.ui.ask = mk(p).app.ui.ask; await commands.run(app, '/godot'); };
        await again('Connect'); assert.match(seen.text, /connected godot/);
        await again('Disable'); assert.strictEqual(ig.store(app).mcp.godot.enabled, false);
        await again('Enable'); assert.strictEqual(ig.store(app).mcp.godot.enabled, true);
        await again('Permissions', 'DISABLED'); await again('Enable'); assert.strictEqual(ig.store(app).mcp.godot.trust, 'ASK');
        await again('Remove', 'Keep'); assert.ok(ig.store(app).mcp.godot);
        await again('Remove', 'Remove'); assert.ok(!ig.store(app).mcp.godot);
        app.ui.ask = mk(['Add a server']).app.ui.ask; await commands.run(app, '/mcp'); assert.strictEqual(seen.line, '/mcp add ');
      } finally { drop(app); }
    });
  } finally { ig.foundMcp = realFound; creds.useBackend(null); if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved; }
};
