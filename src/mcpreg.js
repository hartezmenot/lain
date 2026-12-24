'use strict';

/** THE MCP REGISTRY — trust, health and lazy schemas over the servers integrations.js keeps (Phase CAP, 2026-10-02). */

const fs = require('fs');
const path = require('path');

const TRUST = Object.freeze(['DISABLED', 'READ_ONLY', 'ASK', 'TRUSTED']);
const EAGER_TOOLS = 8;
const EAGER_BYTES = 6 * 1024;
const CONNECT_MS = 60000;   // a first `npx` / `uvx` start downloads the server

function integrations() { return require('./integrations'); }
function store(app) { return integrations().store(app); }
function trustOf(entry) { const t = String((entry && entry.trust) || 'ASK').toUpperCase(); return TRUST.includes(t) ? t : 'ASK'; }
function safeId(id) { return String(id).replace(/[^a-z0-9_]/gi, '_'); }
/** At most 53 characters, so it still fits a 64-character name behind a runtime's own prefix (mcp__lain__). */
const NAME_MAX = 53;
function nativeName(id, tool) {
  const n = `mcp__${safeId(id)}__${String(tool).replace(/[^a-z0-9_]/gi, '_')}`;
  if (n.length <= NAME_MAX) return n;
  return `${n.slice(0, NAME_MAX - 7)}_${require('crypto').createHash('sha1').update(`${id}/${tool}`).digest('hex').slice(0, 6)}`;   // two long names never become one
}

// ---- the catalog cache ----------------------------------------------------------------------------------------------
function catalogFile() { return path.join(require('./home').resolve(), 'mcp-catalog.json'); }
let catalogMemo = null;   // { sig, data } — read again when another LAIN wrote it
function catalogSig() { try { const st = fs.statSync(catalogFile()); return `${catalogFile()}|${st.mtimeMs}|${st.size}`; } catch { return `${catalogFile()}|none`; } }
function readCatalog() {
  const sig = catalogSig();
  if (catalogMemo && catalogMemo.sig === sig) return catalogMemo.data;
  let data; try { data = JSON.parse(fs.readFileSync(catalogFile(), 'utf8')) || {}; } catch { data = {}; }
  catalogMemo = { sig, data };
  return data;
}
function writeCatalog(c) {
  try { fs.mkdirSync(path.dirname(catalogFile()), { recursive: true }); fs.writeFileSync(`${catalogFile()}.tmp`, JSON.stringify(c)); fs.renameSync(`${catalogFile()}.tmp`, catalogFile()); } catch { /* memory only */ }
  catalogMemo = { sig: catalogSig(), data: c };
}
/** Remember what a server offered when it connected (integrations.connect calls this). */
function remember(id, tools, { resources = 0, prompts = 0 } = {}) {
  const c = readCatalog();
  c[id] = { at: new Date().toISOString(), resources, prompts, tools: (tools || []).slice(0, 500).map((t) => ({ name: String(t.name), description: String(t.description || '').slice(0, 600), inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} }, readOnly: Boolean(t.annotations && t.annotations.readOnlyHint), destructive: Boolean(t.annotations && t.annotations.destructiveHint) })) };
  writeCatalog(c);
}
function forget(id) { const c = readCatalog(); if (c[id]) { delete c[id]; writeCatalog(c); } }

/** A server's tools: live when connected, else what it offered last time. */
function toolsOf(id) {
  const live = integrations()._live.get(id);
  if (live && live.state === 'CONNECTED') return live.tools.map((t) => ({ name: String(t.name), description: String(t.description || ''), inputSchema: t.inputSchema || { type: 'object', properties: {} }, readOnly: Boolean(t.annotations && t.annotations.readOnlyHint), destructive: Boolean(t.annotations && t.annotations.destructiveHint) }));
  const c = readCatalog()[id];
  return c ? c.tools : [];
}

// ---- health ---------------------------------------------------------------------------------------------------------
function health(app, id) {
  const e = store(app).mcp[id];
  if (!e) return { state: 'UNAVAILABLE', why: 'no such server' };
  if (e.enabled === false || trustOf(e) === 'DISABLED') return { state: 'DISABLED', why: e.enabled === false ? 'disabled' : 'trust is DISABLED' };
  const c = integrations()._live.get(id);
  if (c && c.state === 'CONNECTED') return { state: 'READY', why: '' };
  if (c && c.state === 'NEEDS_AUTH') return { state: 'NEEDS_AUTH', why: `${c.why} — /mcp login ${id}, or Sign in under Capabilities › MCP` };
  if (c && (/FAIL|ERROR/.test(String(c.state)) || (c.state === 'DISCONNECTED' && c.why))) return { state: 'UNAVAILABLE', why: c.why || String(c.state).toLowerCase() };
  return { state: 'IDLE', why: 'not started — starts on first use' };
}
function unavailable(name, why) { return { output: `capability unavailable: ${name} — ${why}`, isError: true }; }

// ---- what the person allows -----------------------------------------------------------------------------------------
/** { allow, ask, why } for one tool of one server, from the person's trust (annotations only ever add a question). */
function policy(entry, tool) {
  const override = entry && entry.tools && entry.tools[tool.name];
  if (override === 'deny') return { allow: false, why: 'you denied this tool' };
  if (override === 'allow') return { allow: true, ask: false };
  if (override === 'ask') return { allow: true, ask: true };
  const t = trustOf(entry);
  if (t === 'DISABLED') return { allow: false, why: 'this server is DISABLED' };
  if (t === 'TRUSTED') return { allow: true, ask: Boolean(tool.destructive) };
  if (tool.readOnly && !tool.destructive) return { allow: true, ask: false };
  if (t === 'READ_ONLY') return { allow: false, why: 'this server is READ_ONLY and the tool is not marked read-only' };
  return { allow: true, ask: true };
}

/**
 * DOES THIS CALL STOP FOR THE PERSON NOW? In Auto mode, with them present in a folder they trust, no: Auto is their answer,
 * and a question nobody saw once held a pod's delete for half an hour. A tool they set to "ask" themselves still asks;
 * DISABLED, READ_ONLY and denied tools never get this far.
 */
function asksNow(app, session, entry, tool) {
  if (!policy(entry, tool).ask) return false;
  if (entry && entry.tools && entry.tools[tool.name] === 'ask') return true;
  return !(require('./interaction').available(app) && require('./execmode').effective(app, session) === 'AUTO');
}

/** Which servers' tools are described natively: pinned servers, then the smallest ones while they fit the budget.
 *  Read from what each server offered last (the catalog), not from who is connected now — so the list a session is
 *  described does not move when a server starts, and the first call starts it. */
function nativeServers(app) {
  const s = store(app);
  const mode = String((s.mcpSchemas || 'auto')).toLowerCase();
  const usable = Object.keys(s.mcp).filter((id) => health(app, id).state !== 'DISABLED' && toolsOf(id).length);
  if (mode === 'eager') return new Set(usable);
  const out = new Set(usable.filter((id) => s.mcp[id].pinned));
  if (mode === 'lazy') return out;
  const cost = (id) => toolsOf(id).reduce((n, t) => n + JSON.stringify(t.inputSchema || {}).length + String(t.description || '').length, 0);
  let tools = 0; let bytes = 0;
  for (const x of usable.filter((id) => !out.has(id)).map((id) => ({ id, n: toolsOf(id).length, b: cost(id) })).sort((p, q) => p.b - q.b || (p.id < q.id ? -1 : 1))) {
    if (tools + x.n > EAGER_TOOLS || bytes + x.b > EAGER_BYTES) break;
    tools += x.n; bytes += x.b; out.add(x.id);
  }
  return out;
}

/** THE PROMPT SECTION: which servers there are and how to reach each one's tools; empty when there are none. */
function prompt(app) {
  const s = store(app);
  const native = nativeServers(app);
  const lines = [];
  for (const id of Object.keys(s.mcp)) {
    if (health(app, id).state === 'DISABLED') continue;
    const names = toolsOf(id).filter((t) => policy(s.mcp[id], t).allow).map((t) => t.name);
    if (native.has(id)) lines.push(`- ${id}: ${names.length} tools, offered directly as mcp__${safeId(id)}__<tool>`);
    else if (names.length) lines.push(`- ${id}: ${names.slice(0, 40).join(', ')}${names.length > 40 ? ` and ${names.length - 40} more` : ''}`);
    else lines.push(`- ${id}: not connected yet — the person connects it with /mcp connect ${id}`);
  }
  if (!lines.length) return '';
  return `# MCP servers\nServers the person connected to LAIN. For a tool not offered directly: tool_search { select: "server/tool" } gives its schema and call_tool { name: "server/tool" } runs it.\n${lines.join('\n')}`;
}

/** Are any servers reachable only through search_capabilities + mcp_call? */
function lazyActive(app) {
  const s = store(app);
  const native = nativeServers(app);
  return Object.keys(s.mcp).some((id) => !native.has(id) && !['DISABLED'].includes(health(app, id).state) && (toolsOf(id).length || health(app, id).state !== 'UNAVAILABLE'));
}

function resourceText(r) { return r && typeof r.text === 'string' ? `[resource ${r.uri}]\n${r.text}` : `[resource ${r && r.uri}${r && r.mimeType ? ` (${r.mimeType})` : ''}]`; }
function textOf(r) {
  const text = ((r && r.content) || []).map((p) => (p.type === 'text' ? p.text : p.type === 'image' ? '[image]' : p.type === 'resource' ? resourceText(p.resource) : p.type === 'resource_link' ? `[resource ${p.uri}${p.name ? ` — ${p.name}` : ''}]` : `[${p.type}]`)).join('\n');
  return require('./redact').text(text || JSON.stringify(r || {})).slice(0, 60000);
}

/** A native tool definition (tools/index.js) for one server tool, with the person's policy applied. */
function nativeTool(app, id, tool) {
  const s = store(app).mcp;
  const p = policy(s[id], tool);
  if (!p.allow) return null;
  const name = nativeName(id, tool.name);
  return {
    mutates: false,
    // WHOSE IT IS, and whether it may change something — Plan mode, the Chat view and read-only agents ask (execmode.js, tools/index.js).
    mcp: { id, tool: tool.name, acts: !tool.readOnly || Boolean(tool.destructive), asks: (ctx) => asksNow(app, ctx && ctx.session, store(app).mcp[id], tool) },
    effect: p.ask ? 'EXTERNAL' : null,
    approval: p.ask ? (input) => ({ what: `MCP ${s[id].name} › ${tool.name}`, reason: `trust ${trustOf(s[id])}${tool.destructive ? ' · the server marks it destructive' : ''}`, details: JSON.stringify(input || {}).slice(0, 400) }) : null,
    schema: { name, description: `[MCP ${s[id].name}] ${String(tool.description || tool.name).slice(0, 900)}`, parameters: tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object', properties: {} } },
    async run(input, ctx) { return call(app, id, tool.name, input, { checked: true, ctx }); },
  };
}

/** The native tools for this turn (integrations.toolDefs delegates here). */
function toolDefs(app) {
  const out = {};
  for (const id of nativeServers(app)) for (const t of toolsOf(id)) { const d = nativeTool(app, id, t); if (d) out[d.schema.name] = d; }
  return out;
}

async function ensureConnected(app, id) {
  const h = health(app, id);
  if (h.state === 'READY') return { ok: true };
  if (h.state === 'DISABLED') return { ok: false, why: h.why };
  const r = await Promise.race([integrations().connect(app, id), new Promise((res) => setTimeout(() => res({ ok: false, why: `it did not start within ${CONNECT_MS / 1000}s` }), CONNECT_MS).unref())]);
  if (r && r.ok) return { ok: true };
  const now = health(app, id);
  return { ok: false, why: now.state === 'NEEDS_AUTH' ? now.why : (r && r.why) || 'it did not start' };
}

/** CALL ONE TOOL — the one path native tools and mcp_call share. */
async function call(app, id, toolName, input, { checked = false, ctx = null } = {}) {
  const s = store(app).mcp;
  const e = s[id];
  if (!e) return unavailable(`MCP ${id}`, 'no such server');
  const known = toolsOf(id).find((t) => t.name === toolName) || { name: toolName, readOnly: false, destructive: false };
  const p = policy(e, known);
  if (!p.allow) return { output: `DENIED MCP_TRUST: ${e.name} › ${toolName}: ${p.why}`, isError: true, denied: true };
  if (!checked && asksNow(app, ctx && ctx.session, e, known)) {
    const v = await require('./gate').externalApproval(`mcp:${id}:${toolName}`, input, ctx || { app }, () => ({ what: `MCP ${e.name} › ${toolName}`, reason: `trust ${trustOf(e)}`, details: JSON.stringify(input || {}).slice(0, 400) }));
    if (!v.ok) return { output: v.output, isError: true, denied: true };
  }
  const c = await ensureConnected(app, id);
  if (!c.ok) return unavailable(`MCP ${e.name}`, c.why);
  const live = integrations()._live.get(id);
  if (!live.tools.some((t) => t.name === toolName)) return { output: `MCP ${e.name} has no tool "${toolName}" — tool_search lists what it offers`, isError: true };
  try {
    const r = await live.call(toolName, input || {}, { signal: (ctx && ctx.signal) || null });
    return { output: textOf(r), isError: Boolean(r && r.isError) };
  } catch (err) {
    if (err.code === 'NEEDS_AUTH') return unavailable(`MCP ${e.name}`, health(app, id).why);
    return { output: require('./redact').text(`MCP ${e.name}: ${err.message}`), isError: true };
  }
}

/** RESOURCES AND PROMPTS: list what a server has, or read one. Reading is all these can do. */
async function read(app, id, kind, { name = null, args = {}, ctx = null } = {}) {
  const e = store(app).mcp[id];
  if (!e) return unavailable(`MCP ${id}`, 'no such server');
  const c = await ensureConnected(app, id);
  if (!c.ok) return unavailable(`MCP ${e.name}`, c.why);
  const live = integrations()._live.get(id);
  const list = kind === 'prompt' ? live.prompts : live.resources;
  try {
    if (!name) {
      if (!list.length) return { output: `MCP ${e.name} offers no ${kind}s` };
      return { output: list.slice(0, 200).map((x) => `${kind === 'prompt' ? x.name : x.uri}${x.description || (kind !== 'prompt' && x.name) ? ` — ${String(x.description || x.name).replace(/\s+/g, ' ').slice(0, 160)}` : ''}${kind === 'prompt' && x.arguments && x.arguments.length ? ` (${x.arguments.map((a) => `${a.name}${a.required ? '' : '?'}`).join(', ')})` : ''}`).join('\n') };
    }
    const o = { signal: (ctx && ctx.signal) || null };
    const parts = kind === 'prompt'
      ? ((await live.getPrompt(name, args, o)).messages || []).map((m) => `${m.role}: ${textOf({ content: [].concat(m.content) })}`)
      : ((await live.readResource(name, o)).contents || []).map(resourceText);
    return { output: require('./redact').text(parts.join('\n\n')).slice(0, 60000) || '(empty)' };
  } catch (err) { return { output: require('./redact').text(`MCP ${e.name}: ${err.message}`), isError: true }; }
}

/** Does any server in use have resources or prompts? */
function hasReadable(app) {
  return Object.keys(store(app).mcp).some((id) => { const c = readCatalog()[id]; return c && (c.resources || c.prompts) && health(app, id).state !== 'DISABLED'; });
}

/** Search tool names and descriptions across servers — from the catalog, starting nothing. */
function search(app, query, { limit = 12 } = {}) {
  const s = store(app).mcp;
  const words = String(query || '').toLowerCase().split(/\W+/).filter((w) => w.length > 1 || /\d/.test(w));
  const hits = [];
  const servers = [];
  for (const id of Object.keys(s)) {
    const h = health(app, id);
    if (h.state === 'DISABLED') continue;
    const tools = toolsOf(id);
    servers.push({ id, name: s[id].name, state: h.state, why: h.why, tools: tools.length, trust: trustOf(s[id]) });
    for (const t of tools) {
      if (!policy(s[id], t).allow) continue;
      const hay = `${s[id].name} ${t.name} ${t.description}`.toLowerCase();
      const score = words.length ? words.reduce((n, w) => n + (t.name.toLowerCase().includes(w) ? 3 : 0) + (hay.includes(w) ? 1 : 0), 0) : 1;
      if (score > 0) hits.push({ server: id, serverName: s[id].name, tool: t.name, description: String(t.description || '').replace(/\s+/g, ' ').slice(0, 160), readOnly: t.readOnly, state: h.state, score });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  return { hits: hits.slice(0, limit), servers };
}

/** One tool's full description and input schema (search_capabilities detail). */
function describe(app, id, toolName) {
  const e = store(app).mcp[id];
  if (!e) return null;
  const t = toolsOf(id).find((x) => x.name === toolName);
  if (!t) return null;
  const p = policy(e, t);
  return { server: id, serverName: e.name, tool: t.name, description: t.description, inputSchema: t.inputSchema, readOnly: t.readOnly, allowed: p.allow, asks: asksNow(app, app && app.session, e, t), health: health(app, id) };
}

/** Set the person's trust (Settings › MCP, `/mcp trust`). */
function setTrust(app, id, level, { tools = null } = {}) {
  const e = store(app).mcp[id];
  if (!e) return { ok: false, why: 'no such MCP server' };
  const t = String(level || '').toUpperCase();
  if (!TRUST.includes(t)) return { ok: false, why: `trust is one of ${TRUST.join(', ')}` };
  e.trust = t;
  if (tools && typeof tools === 'object') e.tools = Object.fromEntries(Object.entries(tools).filter(([, v]) => ['allow', 'ask', 'deny'].includes(v)));
  integrations().save(app);
  return { ok: true, id, trust: t };
}

/** Rows for the Harness page and `/mcp`: health, trust, how many tools, and what they cost per request. */
function rows(app) {
  const s = store(app);
  const native = nativeServers(app);
  return Object.keys(s.mcp).map((id) => {
    const tools = toolsOf(id);
    const bytes = tools.reduce((n, t) => n + JSON.stringify(t.inputSchema || {}).length + String(t.description || '').length + 40, 0);
    return { id, name: s.mcp[id].name, trust: trustOf(s.mcp[id]), pinned: Boolean(s.mcp[id].pinned), health: health(app, id), tools: tools.length, schemas: native.has(id) ? 'native' : 'lazy', impact: { perRequestTokens: native.has(id) ? Math.ceil(bytes / 4) : 0, catalogTokens: Math.ceil(bytes / 4) } };
  });
}

module.exports = { TRUST, EAGER_TOOLS, EAGER_BYTES, trustOf, policy, asksNow, health, nativeServers, prompt, read, hasReadable, lazyActive, toolDefs, call, search, describe, setTrust, rows, remember, forget, toolsOf, nativeName };
