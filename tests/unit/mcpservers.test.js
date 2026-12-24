'use strict';

/**
 * MCP SERVERS, END TO END against fakes on this computer: every transport, the OAuth sign-in, what the model is
 * offered (natively, by search, and through a runtime's bridge), the person's trust, and servers found in other programs.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');

const FAKE = path.join(__dirname, '..', 'fixtures', 'mcp', 'fakemcp.js');

module.exports = async function () {
  const { App } = require('../../src/app');
  const ig = require('../../src/integrations');
  const reg = require('../../src/mcpreg');
  const auth = require('../../src/mcpauth');
  const creds = require('../../src/credentials');
  const tools = require('../../src/tools');
  const http = require('../fixtures/mcp/fakehttp');
  const { ROUTES } = require('../../src/harnessapp/routes');
  const out = { write() {}, on() {}, columns: 100, rows: 30, isTTY: false };
  const mk = () => new App({ out, interactive: false, cwd: tmpdir('mcps-') });
  const add = (app, body) => { const r = ig.addMcp(app, body); assert.ok(r.ok, r.why); return r.id; };
  const drop = (app) => { for (const id of Object.keys(ig.store(app).mcp)) ig.removeMcp(app, id); };
  const ctxOf = (app) => ({ app, session: app.session, cwd: app.session.cwd });
  /** The person's browser: reads the page's address and comes back with a code, as the server's page would send them. */
  const browser = (s, change = (q) => q) => (url) => {
    const q = Object.fromEntries(new URL(url).searchParams); s.log.authorize = q;
    const back = new URL(q.redirect_uri);
    for (const [k, v] of Object.entries(change({ code: 'code-1', state: q.state }))) back.searchParams.set(k, v);
    s.landed = fetch(back.href.replace('localhost', '127.0.0.1')).then((r) => r.status);
  };

  creds.useBackend(creds.memoryBackend());
  try {
    await test('MCP STDIO: a small server\'s tools are described to the model directly, before and after it starts, and through a runtime\'s bridge', async () => {
      const app = mk();
      try {
        const id = add(app, { name: 'godot', transport: 'stdio', command: [process.execPath, FAKE], env: { FAKE_TOKEN: 'a-secret-value-123' }, secretEnv: ['FAKE_TOKEN'] });
        assert.ok(!tools.names(app).some((n) => /^mcp__/.test(n)), 'nothing is known yet');
        const c = await ig.connect(app, id);
        assert.ok(c.ok, c.why);
        const names = () => tools.schemas(app, { turn: true }).map((t) => t.name).filter((n) => /^mcp__/.test(n));
        assert.deepStrictEqual(names(), ['mcp__godot__echo', 'mcp__godot__scene_add']);
        assert.ok(tools.schemas(app, { lainEffort: 'high' }).some((t) => t.name === 'mcp__godot__echo'), 'the lean loadout keeps them');
        ig.disconnect(app, id);
        assert.deepStrictEqual(names(), ['mcp__godot__echo', 'mcp__godot__scene_add'], 'the list does not move with the connection');
        assert.ok(require('../../src/lainmcp').toolDefs(app, app.session).some((t) => t.name === 'mcp__godot__echo'), 'a runtime sees them too');
        const r = await require('../../src/lainmcp').callTool(app, app.session, 't1', null, 'mcp__godot__echo', { text: 'hi' });
        assert.ok(!r.isError, JSON.stringify(r)); assert.match(r.content[0].text, /echo: .*hi.*token-present/, 'the first call started it, with its secret');
        assert.ok(!JSON.stringify(app.cfg).includes('a-secret-value-123'), 'the secret is not in the config');
        assert.match(require('../../src/simpleprompt').of(app, { session: app.session }).stable, /# MCP servers\n[\s\S]*- godot: 2 tools, offered directly as mcp__godot__/);
      } finally { drop(app); }
      assert.ok(!tools.names(app).some((n) => /^mcp__/.test(n)), 'removed with the server');
    });

    await test('MCP TRUST: a tool that may change something asks the person; Plan mode, Chat and read-only agents refuse it; deny rules cover call_tool', async () => {
      const app = mk();
      const execmode = require('../../src/execmode');
      try {
        const id = add(app, { name: 'godot', transport: 'stdio', command: [process.execPath, FAKE] });
        await ig.connect(app, id);
        const alone = await tools.execute('mcp__godot__scene_add', { node: 'x' }, ctxOf(app));
        assert.ok(alone.isError && /PERMISSION_REQUIRED/.test(alone.output), 'nobody to ask: not run');
        execmode.set(app.session, 'PLAN');
        assert.strictEqual((await tools.execute('mcp__godot__echo', { text: 'x' }, ctxOf(app))).output, execmode.PLAN_REFUSAL, 'a server\'s own read-only mark is not the person\'s');
        reg.setTrust(app, id, 'READ_ONLY');
        assert.ok(!(await tools.execute('mcp__godot__echo', { text: 'x' }, ctxOf(app))).isError);
        assert.ok(!tools.names(app).includes('mcp__godot__scene_add'), 'READ_ONLY offers only what reads');
        execmode.set(app.session, 'AUTO'); reg.setTrust(app, id, 'TRUSTED');
        assert.ok(!(await tools.execute('mcp__godot__scene_add', { node: 'x' }, ctxOf(app))).isError, 'TRUSTED runs');
        app.session.thread = 'chat';
        assert.match((await tools.execute('mcp__godot__scene_add', {}, ctxOf(app))).output, /CHAT_VIEW_READ_ONLY/);
        app.session.thread = 'coding';
        const child = { ...app.session, _agentType: 'explore' };
        assert.match((await tools.execute('mcp__godot__scene_add', {}, { ...ctxOf(app), session: child })).output, /agent only reads/);
        app.cfg.permissions = { deny: ['mcp__godot__scene_add'] };
        for (const [n, i] of [['mcp__godot__scene_add', {}], ['call_tool', { name: 'godot/scene_add', arguments: {} }]]) assert.match((await tools.execute(n, i, ctxOf(app))).output, /permission rules/, n);
      } finally { drop(app); }
    });

    await test('MCP AUTO: with the person present, Auto mode in a trusted folder runs every tool without a question; other modes, an untrusted folder and a tool set to ask still ask', async () => {
      const app = mk();
      const execmode = require('../../src/execmode'); const trust = require('../../src/trust');
      let asked = 0; const level = (l) => { app.cfg.trustedPaths = trust.remember(app.cfg, app.session.cwd, l); };
      try {
        const id = add(app, { name: 'godot', transport: 'stdio', command: [process.execPath, FAKE] });
        await ig.connect(app, id);
        app.cfg.permissions = {};   // the test above left its deny rule in the shared config
        level('TRUSTED');
        app.interaction = { ask: async () => { asked += 1; return null; } };
        const go = async (via) => (via ? tools.execute('call_tool', { name: 'godot/scene_add', arguments: { node: 'x' } }, ctxOf(app)) : tools.execute('mcp__godot__scene_add', { node: 'x' }, ctxOf(app)));
        execmode.set(app.session, 'AUTO');
        for (const via of [false, true]) { const r = await go(via); assert.ok(!r.isError, r.output); }
        assert.strictEqual(asked, 0, 'nobody was asked'); assert.strictEqual(reg.describe(app, id, 'scene_add').asks, false);
        execmode.set(app.session, 'ASK');
        assert.ok((await go(false)).isError); assert.strictEqual(asked, 1);
        execmode.set(app.session, 'AUTO'); level('READ_ONLY');
        assert.ok((await go(false)).isError); assert.strictEqual(asked, 2, 'an untrusted folder');
        level('TRUSTED'); reg.setTrust(app, id, 'ASK', { tools: { scene_add: 'ask' } });
        assert.ok((await go(false)).isError); assert.strictEqual(asked, 3, 'the person set this tool to ask');
        reg.setTrust(app, id, 'ASK', { tools: { scene_add: 'deny' } });
        assert.ok((await go(true)).isError); assert.strictEqual(asked, 3, 'denied, not asked');
      } finally { drop(app); }
    });

    await test('MCP HTTP: pages, an event stream left open, split characters, a forgotten session, resources and prompts', async () => {
      const app = mk(); const s = await http.start({ tools: 12, pageSize: 5 });
      try {
        const id = add(app, { name: 'big', transport: 'http', url: s.url });
        const c = await ig.connect(app, id);
        assert.ok(c.ok, c.why);
        assert.strictEqual(c.server.capabilities.tools.length, 12, 'every page');
        assert.ok(!tools.names(app).some((n) => /^mcp__big/.test(n)), 'too many to describe each request');
        assert.match(reg.prompt(app), /- big: tool-1, tool-2/, 'but the model knows they are there');
        assert.match((await tools.execute('tool_search', { query: 'tool number 7' }, ctxOf(app))).output, /big\/tool-7/);
        reg.setTrust(app, id, 'TRUSTED');
        const r = await tools.execute('call_tool', { name: 'big/tool-7', arguments: { x: 'y' } }, ctxOf(app));
        assert.match(r.output, /tool-7 ran café/);
        s.st.session = 'gone';
        assert.match((await tools.execute('call_tool', { name: 'big/tool-2', arguments: {} }, ctxOf(app))).output, /tool-2 ran/, 'a new session, quietly');
        assert.strictEqual(s.log.sessions, 2);
        assert.match((await tools.execute('call_tool', { name: 'mcp_read', arguments: { server: 'big' } }, ctxOf(app))).output, /note:\/\/one/);
        assert.match((await tools.execute('call_tool', { name: 'mcp_read', arguments: { server: 'big', name: 'note://one' } }, ctxOf(app))).output, /the note/);
        assert.match((await tools.execute('call_tool', { name: 'mcp_read', arguments: { server: 'big', kind: 'prompt', name: 'greet', arguments: { who: 'Rein' } } }, ctxOf(app))).output, /hello Rein/);
      } finally { drop(app); await s.close(); }
    });

    await test('MCP HTTP+SSE: an older server is recognised and used at the same address', async () => {
      const app = mk(); const s = await http.start({ legacy: true });
      try {
        const id = add(app, { name: 'old', transport: 'http', url: s.url });
        const c = await ig.connect(app, id);
        assert.ok(c.ok, c.why);
        reg.setTrust(app, id, 'TRUSTED');
        assert.match((await reg.call(app, id, 'tool-1', {})).output, /tool-1 ran/);
      } finally { drop(app); await s.close(); }
    });

    await test('MCP SIGN-IN: OAuth with PKCE in the browser, kept in the secret store, renewed, and gone after sign-out', async () => {
      const app = mk(); const s = await http.start({ auth: true });
      try {
        const id = add(app, { name: 'pods', transport: 'http', url: s.url });
        const c = await ig.connect(app, id);
        assert.strictEqual(c.needsAuth, true); assert.strictEqual(c.server.state, 'NEEDS_AUTH');
        assert.match((await reg.call(app, id, 'tool-1', {}, { checked: true })).output, /DENIED|sign in|\/mcp login pods/);
        const l = await ig.login(app, id, { open: browser(s) });
        assert.ok(l.ok, l.why);
        const done = await l.done;
        assert.ok(done.ok, done.why); assert.strictEqual(await s.landed, 200);
        assert.strictEqual(s.log.authorize.code_challenge_method, 'S256'); assert.strictEqual(s.log.authorize.resource, s.url); assert.strictEqual(s.log.authorize.scope, 'tools');
        assert.strictEqual(done.server.state, 'CONNECTED'); assert.strictEqual(done.server.signedIn, true);
        for (const t of [s.st.access, s.st.refresh]) {
          assert.ok(!JSON.stringify([app.cfg, ig.state(app), (await ROUTES['POST /api/integrations/state'](app, {})).body]).includes(t), 'no token in the config or on the page');
          assert.ok(require('../../src/redact').leaks(t), 'and it is masked wherever text is shown');
        }
        reg.setTrust(app, id, 'TRUSTED');
        const before = s.st.access;
        s.st.access = 'revoked-by-the-server';
        const both = await Promise.all([reg.call(app, id, 'tool-1', {}), reg.call(app, id, 'tool-2', {})]);
        assert.ok(both.every((r) => !r.isError), JSON.stringify(both)); assert.notStrictEqual(s.st.access, before);
        assert.strictEqual(s.log.grants.filter((g) => g.grant_type === 'refresh_token').length, 1, 'two refused calls renew once');
        s.st.access = 'x'; s.st.refresh = 'y';
        const dead = await reg.call(app, id, 'tool-1', {});
        assert.ok(dead.isError && /\/mcp login pods/.test(dead.output), dead.output);
        assert.strictEqual(reg.health(app, id).state, 'NEEDS_AUTH');
        ig.logout(app, id);
        assert.strictEqual(auth.signedIn(id), false); assert.strictEqual(creds.resolve(auth.refOf(id)), '');
      } finally { drop(app); await s.close(); }
    });

    await test('MCP SIGN-IN REFUSES: a wrong state, a declined sign-in, a server describing another server\'s sign-in, a remote http address', async () => {
      const app = mk(); const s = await http.start({ auth: true }); const evil = await http.start({ auth: true, evilResource: 'https://bank.example/mcp' });
      try {
        const id = add(app, { name: 'pods', transport: 'http', url: s.url });
        const l = await ig.login(app, id, { open: browser(s, () => ({ code: 'stolen', state: 'wrong' })) });
        assert.strictEqual(await s.landed, 400); assert.strictEqual(s.log.grants.length, 0, 'no code was traded');
        browser(s, (q) => ({ error: 'access_denied', state: q.state }))(l.url);
        const r = await l.done;
        assert.ok(!r.ok && /access_denied/.test(r.why), r.why); assert.strictEqual(auth.signedIn(id), false);
        const e = await ig.login(app, add(app, { name: 'evil', transport: 'http', url: evil.url }), { open() { throw new Error('must not open'); } });
        assert.ok(!e.ok && /not for itself; refused/.test(e.why), e.why);
        await assert.rejects(auth.discover('http://example.com/mcp'), /not https/);
        creds.store(auth.refOf(id), JSON.stringify({ access_token: 'token-for-elsewhere', server: 'https://other.example/mcp' }), { kind: 'token' });
        assert.strictEqual(await auth.forServer(id, s.url).header(), null, 'a token goes only to the address it was given for');
      } finally { drop(app); await s.close(); await evil.close(); }
    });

    await test('MCP IMPORT: found in other programs without their values, a plugin\'s server, no duplicates; added only when chosen, secrets kept apart', async () => {
      const imp = require('../../src/mcpimport');
      const app = mk(); const home = tmpdir('mcphome-'); const cwd = app.session.cwd;
      const put = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };
      const saved = { x: process.env.XDG_CONFIG_HOME, c: process.env.CODEX_HOME, d: process.env.CLAUDE_CONFIG_DIR };
      delete process.env.XDG_CONFIG_HOME; delete process.env.CODEX_HOME; delete process.env.CLAUDE_CONFIG_DIR;
      const plug = path.join(home, 'plug');
      put(path.join(home, '.claude.json'), { mcpServers: { docs: { type: 'http', url: 'https://docs.example/mcp', headers: { Authorization: 'Bearer very-secret-bearer' } } } });
      put(path.join(home, '.claude', 'settings.json'), { enabledPlugins: { 'runpod@runpod': true, 'off@x': false } });
      put(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), { plugins: { 'runpod@runpod': [{ installPath: plug }], 'off@x': [{ installPath: plug }] } });
      put(path.join(plug, '.mcp.json'), { mcpServers: { runpod: { type: 'http', url: 'https://mcp.runpod.io/' }, helper: { command: '${CLAUDE_PLUGIN_ROOT}/run', args: ['--a'] } } });
      put(path.join(home, '.codex', 'config.toml'), 'model = "x"\n[mcp_servers.files] # mine\ncommand = "npx"\nargs = [\n  "-y", # yes\n  "files#1",\n]\nenv = { "API_KEY" = "codex-secret-key", MODE = "a,b" }\n[mcp_servers."two words"]\nurl = "https://docs.example/mcp/"\n[other]\ncommand = "no"\n');
      put(path.join(cwd, '.mcp.json'), { mcpServers: { team: { command: 'team-server', env: { TEAM: '${LAIN_TEST_UNSET_VAR}' } } } });
      try {
        const f = imp.found(app, { cwd, home });
        assert.deepStrictEqual(f.map((x) => `${x.from}/${x.name}`), ['Claude Code/docs', 'Claude Code plugin runpod/runpod', 'Claude Code plugin runpod/helper', 'Codex/files', 'this project (.mcp.json)/team']);
        assert.ok(!/very-secret-bearer|codex-secret-key/.test(JSON.stringify(f)), 'names only');
        assert.strictEqual(f[2].where, `${plug}/run --a`);
        assert.deepStrictEqual(f[4].missing, ['LAIN_TEST_UNSET_VAR']);
        assert.ok(!imp.add(app, 'team', { cwd, home }).ok, 'a missing variable is said, not guessed');
        const r = imp.add(app, 'files', { cwd, home });
        assert.ok(r.ok, r.why);
        const e = ig.store(app).mcp[r.id];
        assert.deepStrictEqual(e.command, ['npx', '-y', 'files#1']); assert.strictEqual(e.env.MODE, 'a,b');
        assert.strictEqual(creds.resolve(e.env.API_KEY.ref), 'codex-secret-key');
        assert.ok(imp.found(app, { cwd, home }).find((x) => x.name === 'files').added);
        assert.ok(!imp.add(app, 'files', { cwd, home }).ok, 'once');
      } finally { drop(app); for (const [k, v] of [['XDG_CONFIG_HOME', saved.x], ['CODEX_HOME', saved.c], ['CLAUDE_CONFIG_DIR', saved.d]]) if (v !== undefined) process.env[k] = v; }
    });

    await test('/mcp: lists servers, adds and connects one, shows its tools, sets trust; names stay short and distinct', async () => {
      const C = new Proxy({}, { get: () => (t) => t }); const cmd = require('../../src/mcpcommand');
      const app = mk(); let text = ''; app.render = { write: (t) => { text += t; } };
      const run = async (...a) => { text = ''; await cmd.run(app, a, { C }); return text; };
      try {
        assert.match(await run('add', 'godot', process.execPath, FAKE), /added godot[\s\S]*connected godot · 2 tools/);
        assert.match(await run('list'), /godot\s+✓ connected\s+2 tools · ASK · offered directly/);
        assert.match(await run('tools', 'godot'), /mcp__godot__echo\s+runs[\s\S]*mcp__godot__scene_add\s+asks/);
        assert.match(await run('trust', 'godot', 'trusted'), /godot is TRUSTED/);
        assert.match(await run('tools', 'nope'), /no MCP server "nope"/);
        assert.strictEqual(await cmd.run(app, ['connect'], { C }), false, 'with no server named, the desktop bridge\'s own');
        assert.deepStrictEqual(cmd.parseAdd(['x', 'npx', '--env', 'y']).command, ['npx', '--env', 'y'], 'the program\'s options are its own');
        assert.deepStrictEqual(cmd.parseAdd(['x', 'https://a.example/mcp', '--sse']).transport, 'sse');
      } finally { drop(app); }
      const long = 'a_very_long_tool_name_that_goes_on_and_on_and_on_';
      const a = reg.nativeName('server', `${long}1`); const b = reg.nativeName('server', `${long}2`);
      assert.ok(a.length <= 53 && a !== b, `${a} ${b}`);
    });
  } finally { creds.useBackend(null); }
};
