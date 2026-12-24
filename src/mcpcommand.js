'use strict';

/** `/mcp` — THE PERSON'S MCP SERVERS IN THE TERMINAL: see them and their tools, add one, take one over from another
 *  program, sign in, and decide what each may do. The desktop bridge keeps its own words (commands.js). */

const SUBS = new Set(['servers', 'list', 'tools', 'add', 'import', 'connect', 'disconnect', 'login', 'logout', 'enable', 'disable', 'pin', 'unpin', 'remove', 'trust', 'help']);

const USAGE = [
  '/mcp                                   your servers and their state',
  '/<server>                              its menu: connect, sign in, tools, permissions, skills',
  '/mcp tools <id>                        what a server offers',
  '/mcp import [name]                     servers set up in Claude Code, Codex, Cursor…',
  '/mcp add <name> <https://…>            a remote server',
  '/mcp add <name> <command> [args…]      a local program',
  '     --sse                             the older HTTP+SSE transport',
  '     --env KEY=value                   for a local program',
  '     --secret-env KEY                  taken from LAIN\'s environment, kept in the secret store',
  '     --bearer-env KEY                  a remote server\'s token, the same way',
  '     --client-id ID [--callback-port N]  a sign-in that hands out client ids itself',
  '/mcp connect|disconnect <id> · login|logout <id> · enable|disable <id> · pin|unpin <id> · remove <id>',
  '/mcp trust <id> DISABLED|READ_ONLY|ASK|TRUSTED',
  '/mcp desktop · /mcp computer           the desktop bridge and Computer Control',
];

/** `add` arguments: LAIN's options come before the command; everything after the program's name is the program's. */
function parseAdd(args) {
  const o = { env: {}, secretEnv: [], headers: {}, secretHeaders: [] };
  const rest = [];
  const fromEnv = (k) => { if (!k || !process.env[k]) throw new Error(`${k || 'the variable'} is not set in LAIN's environment`); return process.env[k]; };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    // The name and the program (or address) are read; from the program on, only a remote server still takes options.
    const mine = rest.length < 2 || /^https?:\/\//i.test(rest[1]);
    if (!mine || !a.startsWith('--')) { rest.push(a); continue; }
    if (a === '--sse') o.transport = 'sse';
    else if (a === '--env') { const m = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(args[++i] || ''); if (!m) throw new Error('--env takes KEY=value'); o.env[m[1]] = m[2]; }
    else if (a === '--secret-env') { const k = args[++i]; o.env[k] = fromEnv(k); o.secretEnv.push(k); }
    else if (a === '--bearer-env') { o.headers.Authorization = `Bearer ${fromEnv(args[++i])}`; o.secretHeaders.push('Authorization'); }
    else if (a === '--client-id') o.clientId = args[++i];
    else if (a === '--callback-port') o.callbackPort = args[++i];
    else if (a !== '--') throw new Error(`unknown option ${a}`);
  }
  const [name, ...cmd] = rest;
  if (!name || !cmd.length) throw new Error('give a name, and an address or a command');
  if (/^https?:\/\//i.test(cmd[0])) return { ...o, name, transport: o.transport || 'http', url: cmd[0] };
  return { ...o, name, transport: 'stdio', command: cmd };
}

const LOOK = { READY: ['green', '✓ connected'], NEEDS_AUTH: ['yellow', '⚠ sign in'], UNAVAILABLE: ['red', '✕ failed'], DISABLED: ['dim', '○ disabled'], IDLE: ['dim', '○ starts on first use'] };

function list(app, { C, w }) {
  const rows = require('./mcpreg').rows(app);
  const store = require('./integrations').store(app).mcp;
  w('\n' + C.bold('MCP servers') + '\n');
  if (!rows.length) w(C.dim('  none yet — /mcp add <name> <url or command>\n'));
  for (const r of rows) {
    const [paint, word] = LOOK[r.health.state] || ['dim', r.health.state];
    const e = store[r.id];
    w(`  ${r.id.padEnd(18)} ${C[paint](word.padEnd(22))}${String(r.tools).padStart(3)} tools ${C.dim(`· ${r.trust} · ${r.schemas === 'native' ? 'offered directly' : 'found by search'}`)}\n`);
    w(C.dim(`    ${require('./redact').text(e.url || e.command.join(' ')).slice(0, 90)}`) + '\n');
    if (r.health.state === 'NEEDS_AUTH' || r.health.state === 'UNAVAILABLE') w(C[paint](`    ${r.health.why}`) + '\n');
  }
  let found = [];
  try { found = require('./integrations').foundMcp(app, app.session && app.session.cwd); } catch { found = []; }
  if (found.length) w(C.dim(`\n  In your other programs: ${found.map((f) => `${f.name} (${f.from})`).join(', ')} — /mcp import\n`));
  w(C.dim('  /mcp tools <id> · add · import · login <id> · trust <id> <level> · help\n'));
}

function tools(app, id, { C, w }) {
  const reg = require('./mcpreg');
  const e = require('./integrations').store(app).mcp[id];
  const native = reg.nativeServers(app).has(id);
  const all = reg.toolsOf(id);
  w('\n' + C.bold(`${e.name} · ${all.length} tools`) + '\n');
  if (!all.length) w(C.dim(`  nothing read yet — /mcp connect ${id}\n`));
  for (const t of all) {
    const p = reg.policy(e, t);
    w(`  ${(native ? reg.nativeName(id, t.name) : `${id}/${t.name}`).padEnd(40)} ${!p.allow ? C.red('off') : reg.asksNow(app, app.session, e, t) ? C.yellow('asks') : C.green('runs')}  ${C.dim(String(t.description || '').replace(/\s+/g, ' ').slice(0, 80))}\n`);
  }
  const c = require('./integrations').describeMcp(app, id).capabilities;
  if (c && c.resources.length) w(C.dim(`  resources: ${c.resources.map((r) => r.name).slice(0, 12).join(', ')}\n`));
  if (c && c.prompts.length) w(C.dim(`  prompts: ${c.prompts.map((r) => r.name).slice(0, 12).join(', ')}\n`));
}

async function connect(app, id, { C, w }) {
  const ig = require('./integrations');
  w(C.dim(`  connecting to ${id}…\n`));
  const r = await ig.connect(app, id);
  if (r.ok) { w(`  ${C.green('✓ connected')} ${id} · ${r.server.capabilities.tools.length} tools${C.dim(` — /mcp tools ${id}`)}\n`); return r; }
  if (r.needsAuth) { w(C.yellow(`  ${id}: ${r.why}`) + C.dim(` — /mcp login ${id}\n`)); return r; }
  w(C.red(`  ✕ ${id}: ${r.why}\n`));
  return r;
}

/** Runs one subcommand. True when it was this file's; the caller goes on otherwise (the desktop bridge). */
async function run(app, args, { C }) {
  const w = (s) => app.render.write(s);
  const sub = String(args[0] || 'status').toLowerCase();
  const id = args[1];
  const say = { C, w };
  const ig = require('./integrations');
  if (sub === 'status') { if (ig.listMcp(app).length || ig.foundMcp(app, app.session && app.session.cwd).length) list(app, say); return true; }
  if (!SUBS.has(sub)) return false;
  if ((sub === 'connect' || sub === 'disconnect') && !id) return false;
  if (sub === 'servers' || sub === 'list') { list(app, say); return true; }
  if (sub === 'help') { w(`\n${USAGE.map((l) => `  ${l}`).join('\n')}\n`); return true; }
  const told = (r, good) => { w(r.ok ? `  ${C.green('✓')} ${good}\n` : C.yellow(`  ${r.why}\n`)); return true; };

  if (sub === 'add') {
    let body; try { body = parseAdd(args.slice(1)); } catch (e) { w(C.yellow(`  ${e.message}\n`) + C.dim('  /mcp help\n')); return true; }
    const r = ig.addMcp(app, body);
    told(r, `added ${r.id}`);
    if (r.ok) await connect(app, r.id, say);
    return true;
  }
  if (sub === 'import') {
    const cwd = app.session && app.session.cwd;
    if (!id) {
      const found = ig.foundMcp(app, cwd);
      if (!found.length) { w(C.dim('  Nothing new was found in your other programs.\n')); return true; }
      w('\n' + C.bold('Found in your other programs') + '\n');
      for (const f of found) w(`  ${f.name.padEnd(18)} ${C.dim(`${f.from} · ${f.where.slice(0, 80)}`)}${f.missing.length ? C.yellow(`  needs ${f.missing.join(', ')}`) : ''}\n`);
      w(C.dim('  /mcp import <name> adds one: a local program will run on this computer when it is used.\n'));
      return true;
    }
    const r = require('./mcpimport').add(app, args.slice(1).join(' '), { cwd });
    told(r, `added ${r.id}`);
    if (r.ok) await connect(app, r.id, say);
    return true;
  }

  if (!id) { w(C.dim(`  usage: /mcp ${sub} <id>${sub === 'trust' ? ` ${require('./mcpreg').TRUST.join('|')}` : ''}\n`)); return true; }
  if (!ig.store(app).mcp[id]) { w(C.yellow(`  no MCP server "${id}"`) + C.dim(` — ${Object.keys(ig.store(app).mcp).join(', ') || 'none are set up'}\n`)); return true; }
  switch (sub) {
    case 'tools': tools(app, id, say); return true;
    case 'connect': await connect(app, id, say); return true;
    case 'disconnect': return told(ig.disconnect(app, id), `${id} disconnected`);
    case 'login': {
      const r = await ig.login(app, id);
      if (!r.ok) return told(r);
      w(`  Sign in to ${id} in your browser. If it did not open:\n  ${r.url}\n`);
      // THE PROMPT COMES BACK AT ONCE; the result is said when the person finishes.
      r.done.then((d) => { const text = d.ok ? `  ${C.green('✓ signed in')} ${id} · ${d.server.capabilities.tools.length} tools\n` : C.yellow(`  ${id}: ${d.why}\n`); try { if (app.ui && app.ui.enabled) app.ui.noteSystem(d.ok ? `Signed in to ${id} · ${d.server.capabilities.tools.length} tools · /${id}` : `${id}: ${d.why}`, d.ok ? 'info' : 'warn'); else w(text); } catch { /* LAIN is closing */ } });
      return true;
    }
    case 'logout': return told(ig.logout(app, id), `signed out of ${id} — LAIN's copy of the sign-in is deleted`);
    case 'enable': case 'disable': return told(ig.setEnabled(app, id, sub === 'enable'), `${id} ${sub}d`);
    case 'pin': case 'unpin': ig.store(app).mcp[id].pinned = sub === 'pin'; ig.save(app); return told({ ok: true }, sub === 'pin' ? `${id}'s tools are always offered directly` : `${id} is offered directly only when it is small`);
    case 'remove': return told(ig.removeMcp(app, id), `removed ${id}, and the secrets LAIN kept for it`);
    default: {   // trust
      if (!args[2]) { w(C.dim(`  usage: /mcp trust ${id} ${require('./mcpreg').TRUST.join('|')}\n`)); return true; }
      const r = require('./mcpreg').setTrust(app, id, args[2]);
      return told(r, `${id} is ${r.trust}`);
    }
  }
}

module.exports = { run, connect, parseAdd, USAGE };
