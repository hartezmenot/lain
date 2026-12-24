'use strict';

/** `/<server>` — ONE COMMAND PER MCP SERVER (`/runpod`): a menu of what can be done with it and the skills that come with
 *  it, before and after it is added to LAIN. `/mcp` alone opens the same menus through a list of servers. */

const { C } = require('./render');

const MEMO_MS = 3000;
const memo = new WeakMap();   // app -> { at, sig, list } — the `/` menu asks on every key
const SUBS = new Set(['connect', 'disconnect', 'login', 'logout', 'tools', 'enable', 'disable', 'pin', 'unpin', 'remove']);
const TRUST_WORDS = { READ_ONLY: 'only tools marked read-only', ASK: 'asks before a tool that may change something', TRUSTED: 'runs without asking, except destructive tools', DISABLED: 'nothing runs' };

function ig() { return require('./integrations'); }
function slug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, ''); }
function one(s, n) { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; }

/** Every name that gets a command: [{ name, id, found, skills }]. `found` is one set up in another program, not added yet. */
function entries(app) {
  const servers = ig().store(app).mcp;
  const sig = Object.keys(servers).join('|');
  const hit = memo.get(app);
  if (hit && hit.sig === sig && Date.now() - hit.at < MEMO_MS) return hit.list;
  const by = new Map();
  for (const id of Object.keys(servers)) by.set(id, { name: id, id, found: null, skills: [] });
  for (const f of ig().foundMcp(app, app.session && app.session.cwd)) {
    const name = slug(f.name);
    if (name && !by.has(name)) by.set(name, { name, id: null, found: f, skills: [] });
  }
  let skills = [];
  try { skills = require('./skills').forApp(app).skills; } catch { skills = []; }
  for (const k of skills) {
    const name = slug(k.plugin);
    if (!name) continue;
    if (!by.has(name)) by.set(name, { name, id: null, found: null, skills: [] });
    by.get(name).skills.push(k);
  }
  const list = [...by.values()];
  memo.set(app, { at: Date.now(), sig, list });
  return list;
}

function describe(app, e) {
  const n = e.skills.length ? ` · ${e.skills.length} skills` : '';
  if (e.id) { const h = require('./mcpreg').health(app, e.id); return `MCP server · ${stateWord(h.state)}${n}`; }
  return e.found ? `MCP server in ${e.found.from} · not connected to LAIN${n}` : `plugin${n}`;
}
function stateWord(s) { return { READY: 'connected', NEEDS_AUTH: 'needs sign-in', UNAVAILABLE: 'failed', DISABLED: 'disabled', IDLE: 'starts on first use' }[s] || String(s).toLowerCase(); }

/** The command for a typed `/name`, or null. */
function command(app, name) {
  if (!app || !app.cfg) return null;
  const key = String(name || '').replace(/^\//, '').toLowerCase();
  let e = null;
  try { e = entries(app).find((x) => x.name === key); } catch { return null; }
  return e ? { name: `/${e.name}`, args: '', desc: describe(app, e), duringTurn: 'safe', surface: true, flashMs: 0, run: (a, ctx) => run(a, e, ctx) } : null;
}

/** What the `/` menu offers besides LAIN's own commands: a row per server, then the skills. */
function offered(app, taken) {
  if (!app || !app.cfg) return [];
  try {
    const out = entries(app).map((e) => ({ name: `/${e.name}`, desc: describe(app, e) }));
    for (const k of require('./skills').forApp(app).skills) out.push({ name: `/${k.name}`, desc: one(k.description, 90) });
    const seen = new Set();
    return out.filter((c) => !taken(c.name) && !seen.has(c.name) && seen.add(c.name));
  } catch { return []; }
}

/** The rows of one server's menu. Each has a `do`: words for `/mcp`, or one of this file's own steps. */
function actions(app, e) {
  const out = [];
  const row = (label, desc, what) => out.push({ label, desc, ...what });
  if (e.found) row('Connect', `add it from ${e.found.from}${e.found.transport === 'stdio' ? '; it runs on this computer' : ', and sign in if it asks'}`, { step: 'connect' });
  if (e.id) {
    const h = require('./mcpreg').health(app, e.id);
    const d = ig().describeMcp(app, e.id);
    const n = require('./mcpreg').toolsOf(e.id).length;
    if (h.state === 'DISABLED') row('Enable', h.why, { step: 'enable' });
    else {
      if (h.state === 'READY') row('Disconnect', 'it starts again when a tool is used', { mcp: ['disconnect'] });
      else row('Connect', h.state === 'NEEDS_AUTH' ? 'sign in in your browser' : h.state === 'UNAVAILABLE' ? one(`try again: ${h.why}`, 60) : 'start it now', { step: 'connect' });
      if (d.transport !== 'stdio') row(d.signedIn ? 'Sign out' : 'Sign in', d.signedIn ? 'delete LAIN\'s copy of the sign-in' : 'opens your browser', { mcp: [d.signedIn ? 'logout' : 'login'] });
    }
    row('Tools', n ? `${n}, and which ones ask first` : 'none read yet — connect first', { mcp: ['tools'] });
    row('Permissions', `now ${require('./mcpreg').trustOf(ig().store(app).mcp[e.id])}`, { step: 'trust' });
    if (h.state !== 'DISABLED') row('Disable', 'keep it, but do not use it', { mcp: ['disable'] });
    row('Remove', 'take it out of LAIN', { step: 'remove' });
  }
  return out;
}

function rowOf(label, desc, value) { return { label: `${label.padEnd(26)}${label.length > 24 ? '  ' : ''}${desc || ''}`, value }; }
function heading(text) { return { label: text, selectable: false }; }
function panel(title, items, footer = '↑↓ select · Enter open · Esc close') {
  const p = require('./ui/panel');
  return { title, kind: p.KIND.CONFIRM, mode: p.MODE.EXPANDED, items, footer };
}

async function menu(app, e) {
  const items = [heading(describe(app, e)), ...actions(app, e).map((a) => rowOf(a.label, a.desc, a))];
  if (e.skills.length) {
    items.push(heading(''), heading('Skills — Enter puts one on your prompt line'));
    for (const k of e.skills) items.push(rowOf(k.name === e.name ? `/${k.name} <request>` : `/${k.name}`, one(k.description, 90), { skill: k.name }));   // bare, that one is this menu
  }
  const picked = await app.ui.ask(panel(e.name, items));
  if (picked) await act(app, e, picked);
}

async function act(app, e, a) {
  if (a.skill) { put(app, `/${a.skill} `); return; }
  if (a.mcp) { await mcp(app, [a.mcp[0], e.id]); return; }
  if (a.step === 'connect') { await connect(app, e); return; }
  if (a.step === 'enable') {
    // DISABLED either by the switch or by its trust: Enable undoes whichever it was.
    if (require('./mcpreg').trustOf(ig().store(app).mcp[e.id]) === 'DISABLED') await mcp(app, ['trust', e.id, 'ASK']);
    await mcp(app, ['enable', e.id]);
    return;
  }
  if (a.step === 'trust') {
    const t = await app.ui.ask(panel(`${e.name} permissions`, Object.entries(TRUST_WORDS).map(([k, v]) => rowOf(k, v, k))));
    if (t) await mcp(app, ['trust', e.id, t]);
    return;
  }
  if (a.step === 'remove') {
    const yes = await app.ui.ask(require('./ui/panel').confirmAdapter({ question: `Remove ${e.name} from LAIN, with its sign-in?`, yes: 'Remove', no: 'Keep' }));
    if (yes === true) await mcp(app, ['remove', e.id]);
  }
}

/** Leave text on the prompt line for the person to finish and send. */
function put(app, text) {
  app.input.setLine(text);
  if (app.ui && app.ui.setInput) app.ui.setInput(text);
}

async function mcp(app, args) { memo.delete(app); await require('./mcpcommand').run(app, args, { C }); memo.delete(app); }

/** ADD IT IF IT IS NEW, CONNECT, AND SIGN IN WHEN IT ASKS — one step for the person. */
async function connect(app, e) {
  let id = e.id;
  if (!id) {
    const r = require('./mcpimport').add(app, e.found.key, { cwd: app.session && app.session.cwd });
    memo.delete(app);
    if (!r.ok) { app.render.write(C.yellow(`  ${r.why}\n`)); return; }
    id = r.id;
  }
  const r = await require('./mcpcommand').connect(app, id, { C, w: (s) => app.render.write(s) });
  if (r.needsAuth) await mcp(app, ['login', id]);
}

/** The same menu as text: a pipe, the window's composer, a dumb terminal. */
function print(app, e) {
  const w = (s) => app.render.write(s);
  w('\n' + C.bold(e.name) + C.dim(`  ${describe(app, e)}`) + '\n');
  if (e.found) w(`  ${`/${e.name} connect`.padEnd(28)} ${C.dim(`add it from ${e.found.from}, and sign in if it asks`)}\n`);
  if (e.id) {
    for (const [s, d] of [['connect', 'start it, and sign in if it asks'], ['tools', 'what it offers'], ['login', 'sign in in your browser'], ['logout', 'sign out'], ['trust <level>', Object.keys(TRUST_WORDS).join(', ')], ['disable', 'keep it, but do not use it'], ['remove', 'take it out of LAIN']]) w(`  ${`/${e.name} ${s}`.padEnd(28)} ${C.dim(d)}\n`);
  }
  if (e.skills.length) w('\n' + C.bold('  Skills') + '\n');
  for (const k of e.skills) w(`  ${`/${k.name}`.padEnd(28)} ${C.dim(one(k.description, 90))}\n`);
}

async function run(app, e, { args = [], rest = '' } = {}) {
  const sub = String(args[0] || '').toLowerCase();
  if (!sub || (sub === 'help' && args.length === 1)) {
    if (app.ui && app.ui.enabled) return menu(app, e);
    return print(app, e);
  }
  const control = (SUBS.has(sub) && args.length === 1) || (sub === 'trust' && args.length <= 2);
  if (control) {
    if ((e.found || e.id) && (sub === 'connect' || (sub === 'login' && !e.id))) return connect(app, e);
    if (e.id) return mcp(app, [sub, e.id, ...args.slice(1)]);
    app.render.write(C.yellow(`  ${e.name} is not in LAIN yet`) + C.dim(e.found ? ` — /${e.name} connect\n` : '\n'));
    return undefined;
  }
  // ANYTHING ELSE IS A REQUEST, for the skill of the same name.
  if (e.skills.some((k) => k.name === e.name)) return require('./commands').REGISTRY.get('/skill').run(app, { args: [e.name, ...args], rest: `${e.name} ${rest}` });
  app.render.write(C.dim(`  /${e.name} opens its menu. To use its tools, just ask in your own words.\n`));
  return undefined;
}

/** `/mcp` with nothing after it, in a terminal: pick a server, then what to do with it. False when there is none to pick. */
async function pick(app) {
  memo.delete(app);
  const list = entries(app).filter((e) => e.id || e.found);
  const items = list.map((e) => rowOf(e.name, describe(app, e), { e }));
  items.push(heading(''), rowOf('Add a server', 'an address or a command', { line: '/mcp add ' }), rowOf('Desktop bridge', '', { cmd: 'desktop' }), rowOf('Computer Control', '', { cmd: 'computer' }));
  const p = await app.ui.ask(panel('MCP servers', items));
  if (!p) return null;
  if (p.e) await menu(app, p.e);
  else if (p.line) put(app, p.line);
  return p.cmd || null;
}

module.exports = { entries, command, offered, actions, pick, run };
