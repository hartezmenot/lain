'use strict';

/** OPENCODE ACCOUNTS — one OpenCode sign-in in its own XDG profile, exactly like Claude and Codex.
 *
 * OpenCode v2 keeps its credentials in `$XDG_DATA_HOME/opencode/opencode.db`. An
 * account therefore gets its own XDG directories and LAIN never reads the
 * tokens: `opencode auth export --standalone` is parsed for the identity only
 * and the result is dropped. `opencode auth login … --method device` is the
 * provider's own sign-in; LAIN starts it, prints its URL/code and waits for the
 * runtime to confirm the new profile.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ID = 'opencode';

function accountsRoot() { return path.join(require('../config').configDir(), 'accounts', 'opencode'); }
function homeFor(instanceId) { return path.join(accountsRoot(), String(instanceId).replace(/[^a-zA-Z0-9._-]/g, '_')); }
function defaultHome() { return path.join(os.homedir(), '.local', 'share', 'opencode'); }

const norm = (p) => { const r = path.resolve(String(p || '')); return process.platform === 'win32' ? r.toLowerCase() : r; };
function inside(child, parent) { const c = norm(child); const p = norm(parent); return c === p || c.startsWith(p + path.sep); }

function binaryOf(cfg) {
  const s = ((cfg && cfg.runtimes) || {})[ID] || {};
  if (s.binary) return fs.existsSync(s.binary) ? { command: s.binary, args: [] } : null;
  if (process.env.LAIN_ISOLATED === '1') return null;
  const p = require('../pathlookup').find('opencode', process.platform === 'win32' ? ['.exe', '.cmd', ''] : ['']);
  return p ? { command: p, args: [] } : null;
}

/** The environment of one account: its own data, config, state and cache. Nothing is shared. */
function envFor(home) {
  const base = path.resolve(String(home || ''));
  return {
    XDG_DATA_HOME: path.join(base, 'data'),
    XDG_CONFIG_HOME: path.join(base, 'config'),
    XDG_STATE_HOME: path.join(base, 'state'),
    XDG_CACHE_HOME: path.join(base, 'cache'),
  };
}

function stripAnsi(s) {
  return String(s || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
}

/** `opencode auth export --standalone` → the active OpenCode credential's safe metadata. Never the tokens. */
function parseExport(lines) {
  let data = null;
  try { data = JSON.parse(String((lines || []).join('\n')).trim()); } catch { data = null; }
  if (!Array.isArray(data)) return { ok: false, entries: [], identity: null, why: 'OpenCode gave no exportable credentials' };
  const mine = data.filter((x) => x && typeof x === 'object' && (/^opencode(-go|-free)?$/i.test(String(x.integrationID || '')) || /^opencode$/i.test(String(x.label || ''))));
  const active = mine.filter((x) => x.active === true);
  const chosen = active[active.length - 1] || mine[mine.length - 1] || null;
  if (!chosen) return { ok: false, entries: mine, identity: null, why: 'no OpenCode credential is stored in this profile' };
  const value = chosen.value && typeof chosen.value === 'object' ? chosen.value : {};
  const md = value.metadata && typeof value.metadata === 'object' ? value.metadata : {};
  const identity = {
    email: md.email ? String(md.email) : null,
    planType: md.orgName ? String(md.orgName) : (value.methodID ? `OpenCode ${value.methodID}` : 'OpenCode'),
    method: value.type || value.methodID || 'oauth',
    providerAccountId: md.accountID ? String(md.accountID) : null,
  };
  return { ok: Boolean(identity.email || identity.providerAccountId), entries: mine, identity, why: null };
}

function parseModels(lines) {
  const seen = new Set();
  const out = [];
  for (const raw of lines || []) {
    const line = stripAnsi(raw).trim();
    if (!/^[\w.-]+\/[\w./:@#-]+$/.test(line)) continue;
    if (/^lain\//i.test(line)) continue;   // LAIN's own loopback provider seen from inside OpenCode
    if (seen.has(line)) continue;
    seen.add(line);
    let label = line;
    try { label = require('../catalog').displayName(line); } catch { label = line; }
    out.push({ id: line, label: `${label} · OpenCode`, efforts: [] });
  }
  return out.slice(0, 600);
}

async function collect(bin, args, env, timeoutMs, label) {
  return require('./cliexec').collect(bin.command, [...(bin.args || []), ...args], {
    timeoutMs, env, purpose: 'runtime-probe', label,
  }).catch((e) => ({ ok: false, lines: [], stderr: String((e && e.message) || e), cancelled: false }));
}

const driver = Object.freeze({
  id: ID, displayName: 'OpenCode', provider: 'opencode', sourceType: 'runtime',
  supportsMultipleInstances: true, capabilities: Object.freeze(['EXTERNAL AGENT', 'RUNTIME ONLY']),
  connection: 'OpenCode Go / Zen, signed in through OpenCode in its own private profile',
  install: { docs: 'https://opencode.ai/docs', how: 'npm install -g opencode-ai' },
  homeEnv: null, defaultHome,
  defaultConfig: () => ({ ownership: 'lain' }),
  validate(config = {}) {
    if (config.ownership && !['lain', 'external_native'].includes(config.ownership)) return 'ownership is lain or external_native';
    if (!config.home || typeof config.home !== 'string') return 'an OpenCode account needs its own profile directory';
    if ((config.ownership || 'lain') === 'lain') {
      if (!inside(config.home, accountsRoot()) || norm(config.home) === norm(accountsRoot())) return 'a LAIN-owned OpenCode account lives in its own directory under LAIN\'s accounts folder';
      if (norm(config.home) === norm(defaultHome())) return 'a new account is never signed in against the default OpenCode profile';
    }
    return null;
  },
  binary: binaryOf,
  locate() { const b = binaryOf({}); return b ? b.command : null; },

  create(instance, { binary } = {}) {
    const cfg = instance.config || {};
    const home = cfg.home || defaultHome();
    const lainOwned = (cfg.ownership || 'lain') === 'lain';
    // AN ADOPTED PROFILE IS THE PERSON'S OWN: use the environment it already lives in, never a
    // made-up XDG tree beside it. A LAIN-owned profile gets its own four directories.
    const env = lainOwned ? envFor(home) : {};
    const telemetryId = `${ID}--${instance.id}`;
    const s = { runtime_state: binary ? 'INSTALLED' : 'NOT_INSTALLED', authentication_state: 'UNKNOWN', identity: null, models: [], signedInProviders: null, version: null, refreshedAt: null, error: null };

    async function refresh() {
      if (!binary) { s.runtime_state = 'NOT_INSTALLED'; return current(); }
      const v = await collect(binary, ['--version'], env, 20000, 'opencode --version');
      s.version = v.ok ? (v.lines[0] || '').trim().slice(0, 80) : null;
      s.runtime_state = v.ok ? 'INSTALLED' : 'ERROR';
      s.error = v.ok ? null : (v.stderr || '').trim().split(/\r?\n/).pop() || 'opencode --version failed';
      // THE PROVIDER'S OWN ANSWER — identity metadata only. Tokens stay in this profile's DB and are dropped here.
      const ex = await collect(binary, ['auth', 'export', '--standalone'], env, 20000, 'opencode auth export');
      const parsed = ex.ok ? parseExport(ex.lines) : { ok: false, identity: null, why: (ex.stderr || '').trim().split(/\r?\n/).pop() || 'opencode auth export failed' };
      s.authentication_state = parsed.ok ? 'AUTHENTICATED' : 'LOGIN_REQUIRED';
      s.identity = parsed.ok ? parsed.identity : null;
      s.signedInProviders = parsed.entries && parsed.entries.length ? [...new Set(parsed.entries.map((e) => e.integrationID || e.label).filter(Boolean))] : null;
      if (parsed.ok) {
        const m = await collect(binary, ['models', '--standalone'], env, 30000, 'opencode models');
        s.models = m.ok ? parseModels(m.lines) : [];
        try {
          const ra = require('../runtimeadapters');
          const prev = ra.cachedTelemetry(telemetryId) || {};
          if (s.models.length) ra.saveTelemetry(telemetryId, { ...prev, models: s.models, modelsAt: Date.now() });
        } catch { /* the account view below still has them */ }
      } else {
        s.models = [];
      }
      s.refreshedAt = Date.now();
      return current();
    }

    function current() {
      return {
        runtime_state: s.runtime_state, authentication_state: s.authentication_state, identity: s.identity,
        limits: null, limitsError: 'OpenCode does not report usage limits to other programs',
        refreshedAt: s.refreshedAt, error: s.error, login: null, threads: [], pid: null,
        version: s.version, models: s.models || [], signedInProviders: s.signedInProviders,
        expectedResets: [],
        layout: { mode: 'direct', home, shared: null, storeKey: `${ID}:home:${norm(home)}`, unshared: [], lainOwned },
      };
    }

    return {
      driver: ID, layout: { mode: 'direct', home, lainOwned }, storeKey: `${ID}:home:${norm(home)}`, telemetryId,
      env: () => env, refresh, current,
      stop: async () => {},
      // SIGN OUT in THIS profile only, through OpenCode's own command; a failed picker is not a global logout.
      async logout() {
        if (!lainOwned) throw new Error('this is your own OpenCode profile — sign out inside OpenCode');
        if (!binary) throw new Error('OpenCode is not installed');
        const r = await collect(binary, ['auth', 'logout', 'opencode', '--standalone'], env, 20000, 'opencode auth logout');
        if (!r.ok) throw new Error((r.stderr || 'OpenCode refused the sign-out').trim().split(/\r?\n/).pop());
      },
      removeOwned() {
        if (!lainOwned) return { removed: false, why: 'LAIN did not create this profile' };
        if (!inside(home, accountsRoot()) || norm(home) === norm(accountsRoot())) return { removed: false, why: 'not one of LAIN\'s OpenCode directories' };
        const r = require('../safedelete').removeTree(home, { within: accountsRoot() });
        return r.ok ? { removed: true } : { removed: false, why: r.why };
      },
    };
  },
});

module.exports = { driver, ID, accountsRoot, homeFor, defaultHome, envFor, binaryOf, parseExport, parseModels, stripAnsi, inside, norm };
