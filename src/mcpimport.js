'use strict';

/** MCP SERVERS SET UP IN OTHER PROGRAMS — Claude Code (and its plugins), Claude Desktop, Codex, OpenCode, Cursor, Gemini,
 *  VS Code and a project's own .mcp.json. Found by reading their files; nothing is added, started or copied until the
 *  person picks one. A listing never carries a value of an environment variable or a header. */

const fs = require('fs');
const os = require('os');
const path = require('path');

const SECRETISH = /token|key|secret|pass|auth|credential|cookie/i;

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } }
function obj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }

/** The [mcp_servers.*] tables of a Codex config.toml: strings, numbers, booleans, string arrays and inline tables. */
function codexServers(text) {
  const out = {};
  let at = null;
  const keyRe = /^\s*(?:"([^"]+)"|([\w-]+))\s*=\s*([\s\S]+)$/;
  const parts = (s) => { const r = []; const re = /"([^"]*)"|'([^']*)'|([\w-]+)/g; let m; while ((m = re.exec(s))) r.push(m[1] ?? m[2] ?? m[3]); return r; };
  const uncomment = (s) => { let q = ''; for (let i = 0; i < s.length; i++) { const c = s[i]; if (q) { if (c === '\\' && q === '"') i += 1; else if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '#') return s.slice(0, i); } return s; };
  const split = (s) => { const r = []; let q = ''; let d = 0; let cur = ''; for (let i = 0; i < s.length; i++) { const c = s[i]; if (q) { cur += c; if (c === '\\' && q === '"') { cur += s[i + 1] || ''; i += 1; } else if (c === q) q = ''; continue; } if (c === '"' || c === "'") q = c; if (c === '[' || c === '{') d += 1; if (c === ']' || c === '}') d -= 1; if (c === ',' && !d) { r.push(cur); cur = ''; } else cur += c; } if (cur.trim()) r.push(cur); return r; };
  const value = (raw) => {
    const v = raw.trim();
    if (v.startsWith('"')) { try { return JSON.parse(v); } catch { return v.slice(1, -1); } }
    if (v.startsWith("'")) return v.slice(1, -1);
    if (v.startsWith('[')) return split(v.slice(1, v.lastIndexOf(']'))).map(value);
    if (v.startsWith('{')) { const o = {}; for (const kv of split(v.slice(1, v.lastIndexOf('}')))) { const m = keyRe.exec(kv); if (m) o[m[1] || m[2]] = value(m[3]); } return o; }
    return v === 'true' ? true : v === 'false' ? false : v;
  };
  const lines = String(text).split(/\r?\n/).map(uncomment);
  for (let i = 0; i < lines.length; i++) {
    const h = /^\s*\[([^[\]]+)\]\s*$/.exec(lines[i]);
    if (h) {
      const p = parts(h[1]);
      at = null;
      if (p[0] === 'mcp_servers' && p[1]) { at = out[p[1]] = out[p[1]] || {}; for (const k of p.slice(2)) at = at[k] = obj(at[k]); }
      continue;
    }
    if (!at) continue;
    let line = lines[i];
    const open = (s) => (s.match(/[[{]/g) || []).length > (s.match(/[\]}]/g) || []).length;
    while (/=\s*[[{]/.test(line) && open(line) && i + 1 < lines.length) line += ` ${lines[++i]}`;
    const m = keyRe.exec(line);
    if (m) at[m[1] || m[2]] = value(m[3]);
  }
  return out;
}

/** One program's entry in LAIN's terms, or null for something LAIN cannot run. */
function normal(raw) {
  const e = obj(raw);
  const url = e.url || e.httpUrl || e.serverUrl || '';
  const headers = { ...obj(e.headers), ...obj(e.http_headers) };
  for (const [h, v] of Object.entries(obj(e.env_http_headers))) headers[h] = `\${${v}}`;
  if (e.bearer_token_env_var) headers.Authorization = `Bearer \${${e.bearer_token_env_var}}`;
  if (url) return { transport: e.type === 'sse' ? 'sse' : 'http', url: String(url), headers, env: {}, clientId: obj(e.oauth).clientId || null, callbackPort: obj(e.oauth).callbackPort || null };
  const command = (Array.isArray(e.command) ? e.command : [e.command, ...(Array.isArray(e.args) ? e.args : [])]).filter((x) => x != null && x !== '').map(String);
  if (!command.length) return null;
  return { transport: 'stdio', command, cwd: e.cwd ? String(e.cwd) : null, env: { ...obj(e.env), ...obj(e.environment) }, headers: {} };
}

/** Claude Code's installed plugins that are switched on: [{ name, root }]. */
function claudePlugins(home = os.homedir()) {
  const base = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const on = obj(obj(readJson(path.join(base, 'settings.json'))).enabledPlugins);
  const out = [];
  for (const [key, installs] of Object.entries(obj(obj(readJson(path.join(base, 'plugins', 'installed_plugins.json'))).plugins))) {
    const inst = (Array.isArray(installs) ? installs : [installs]).filter((x) => x && x.installPath).pop();
    if (!inst || on[key] === false) continue;
    out.push({ name: key.split('@')[0], root: inst.installPath });
  }
  return out;
}

function pluginServers(home) {
  const out = [];
  for (const { name, root } of claudePlugins(home)) {
    const sources = [readJson(path.join(root, '.mcp.json'))];
    const declared = obj(readJson(path.join(root, '.claude-plugin', 'plugin.json'))).mcpServers;
    for (const d of Array.isArray(declared) ? declared : [declared]) {
      if (typeof d === 'string') { const f = path.resolve(root, d); if (f.startsWith(root + path.sep)) sources.push(readJson(f)); } else if (d) sources.push(d);
    }
    const map = Object.assign({}, ...sources.map((s) => obj(obj(s).mcpServers || s)));
    // The version folder changes when the plugin updates; the key does not name it.
    out.push({ from: `Claude Code plugin ${name}`, file: root, servers: map, vars: { CLAUDE_PLUGIN_ROOT: root } });
  }
  return out;
}

function sources(cwd, home) {
  const appdata = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  const desktop = process.platform === 'win32' ? path.join(appdata, 'Claude') : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Claude') : path.join(xdg, 'Claude');
  const claude = path.join(home, '.claude.json');
  const cj = obj(readJson(claude));
  const out = [{ from: 'Claude Code', file: claude, servers: cj.mcpServers }, ...pluginServers(home)];
  const add = (from, file, pick) => { const j = readJson(file); if (j) out.push({ from, file, servers: pick(j) }); };
  const std = (j) => j.mcpServers;
  add('Claude Desktop', path.join(desktop, 'claude_desktop_config.json'), std);
  try { const f = path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'); out.push({ from: 'Codex', file: f, servers: codexServers(fs.readFileSync(f, 'utf8')) }); } catch { /* no Codex */ }
  add('OpenCode', path.join(xdg, 'opencode', 'opencode.json'), (j) => j.mcp);
  add('Cursor', path.join(home, '.cursor', 'mcp.json'), std);
  add('Gemini', path.join(home, '.gemini', 'settings.json'), (j) => Object.fromEntries(Object.entries(obj(j.mcpServers)).map(([k, v]) => [k, v && v.url && !v.httpUrl ? { ...v, type: v.type || 'sse' } : v])));
  if (cwd) {
    const mine = obj(obj(cj.projects)[cwd]).mcpServers;
    if (mine) out.push({ from: 'Claude Code (this project)', file: claude, servers: mine });
    add('this project (.mcp.json)', path.join(cwd, '.mcp.json'), std);
    add('this project (Cursor)', path.join(cwd, '.cursor', 'mcp.json'), std);
    add('this project (VS Code)', path.join(cwd, '.vscode', 'mcp.json'), (j) => j.servers);
  }
  return out;
}

/** ${VAR}, ${VAR:-default}, ${env:VAR} and OpenCode's {env:VAR}, from this process's environment. */
function expand(text, vars, missing) {
  let used = false;
  const out = String(text).replace(/\$\{(?:env:)?([A-Za-z_]\w*)(?::-([^}]*))?\}|\{env:([A-Za-z_]\w*)\}/g, (all, a, dflt, b) => {
    const k = a || b;
    if (vars[k] != null) return vars[k];
    used = true;
    if (process.env[k] != null && process.env[k] !== '') return process.env[k];
    if (dflt != null) return dflt;
    missing.add(k);
    return '';
  });
  return { text: out, used };
}

function same(entry, spec) {
  return spec.transport === 'stdio' ? JSON.stringify(entry.command) === JSON.stringify(spec.command) : Boolean(entry.url) && entry.url.replace(/\/+$/, '') === spec.url.replace(/\/+$/, '');
}

/** Everything found, resolved but not shown: [{ key, name, from, file, spec, secretEnv, secretHeaders, missing }]. */
function scan({ cwd = null, home = os.homedir() } = {}) {
  const out = []; const seen = [];
  for (const s of sources(cwd, home)) {
    for (const [name, raw] of Object.entries(obj(s.servers))) {
      const spec = normal(raw);
      // LAIN'S OWN BRIDGE in another program would be LAIN calling itself.
      if (!spec || (spec.command && spec.command.some((c) => /[\\/](lain|opencode)-mcp[\\/]server\.js$/.test(c)))) continue;
      const missing = new Set(); const vars = s.vars || {};
      const hidden = { env: [], headers: [] };
      if (spec.url) spec.url = expand(spec.url, vars, missing).text;
      if (spec.command) spec.command = spec.command.map((c) => expand(c, vars, missing).text);
      if (spec.cwd) spec.cwd = expand(spec.cwd, vars, missing).text;
      for (const kind of ['env', 'headers']) {
        for (const [k, v] of Object.entries(spec[kind])) { const x = expand(v, vars, missing); spec[kind][k] = x.text; if (x.used || SECRETISH.test(k)) hidden[kind].push(k); }
      }
      if (seen.some((x) => same(x, spec))) continue;   // one server set up in two programs is one server
      seen.push(spec);
      out.push({ key: `${s.from}/${name}`, name, from: s.from, file: s.file, spec, secretEnv: hidden.env, secretHeaders: hidden.headers, missing: [...missing] });
    }
  }
  return out;
}

/** What may be shown: which program, which server, how it runs — names of variables, never their values. */
function found(app, opts = {}) {
  const have = Object.values(require('./integrations').store(app).mcp);
  return scan(opts).map((f) => ({
    key: f.key, name: f.name, from: f.from, file: f.file, transport: f.spec.transport,
    where: require('./redact').text(f.spec.url || f.spec.command.join(' ')), needs: [...Object.keys(f.spec.env), ...Object.keys(f.spec.headers)], missing: f.missing, added: have.some((e) => same(e, f.spec)),
  }));
}

/** Add one of them to LAIN, by its key (or its name, when only one has it). */
function add(app, key, opts = {}) {
  const all = scan(opts);
  const hit = all.filter((f) => f.key === key);
  const pick = hit.length ? hit : all.filter((f) => f.name.toLowerCase() === String(key).toLowerCase());
  if (!pick.length) return { ok: false, why: `nothing called "${key}" was found in your other programs` };
  if (pick.length > 1) return { ok: false, why: `several have that name: ${pick.map((f) => `"${f.key}"`).join(', ')}` };
  const f = pick[0];
  if (f.missing.length) return { ok: false, why: `${f.name} needs ${f.missing.join(', ')} in LAIN's environment — set ${f.missing.length === 1 ? 'it' : 'them'} and start LAIN again` };
  const ig = require('./integrations');
  if (Object.values(ig.store(app).mcp).some((e) => same(e, f.spec))) return { ok: false, why: `${f.name} is already in LAIN` };
  return ig.addMcp(app, { ...f.spec, name: f.name, source: f.from, secretEnv: f.secretEnv, secretHeaders: f.secretHeaders });
}

module.exports = { claudePlugins, scan, found, add, codexServers, normal };
