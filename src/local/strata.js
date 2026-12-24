'use strict';

/** STRATA (the PolyStrata server) — a local OpenAI-compatible runtime reached through its documented HTTP API.
 *
 * LAIN never owns it (unlike llama.cpp): the person runs the Strata server themselves, and LAIN never
 * starts it; picking its model while it is off shows how to (localservice.js)
 * (`lain --serve` is LAIN's own server; Strata is a separate local server, by default
 * http://127.0.0.1:8080/v1). Discovery only reads GET /models; chat goes to POST /chat/completions
 * through provider.js's OpenAI dialect, exactly as llama.cpp's owned server is driven. No account and
 * no key — authentication is 'none — a local service', like Ollama. Override the endpoint with
 * `local.strata.endpoint` in config.json or LAIN_STRATA_ENDPOINT.
 */

const fs = require('fs');
const path = require('path');

const ADAPTER_VERSION = 'strata-adapter/1';
const UNIT = /^[A-Za-z0-9][\w.@-]*\.service$/;

function root(app) { return (app && app._sibling) || app; }
function settings(app) { const c = (root(app) && root(app).cfg) || {}; return (c.local && c.local.strata) || {}; }

/** Configured local engines: model name (without `strata/`) -> systemd user service. */
function engines(app) {
  const map = settings(app).engines;
  const out = {};
  if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
  for (const key of Object.keys(map)) {
    const name = String(key || '').replace(/^strata\//, '').trim();
    const unit = String(map[key] || '');
    if (name && UNIT.test(unit)) out[name] = unit;
  }
  return out;
}

/** One offline model row per configured engine, so it stays pickable while its server is stopped. */
function engineModels(app) {
  return Object.keys(engines(app)).map((name) => ({ ...mapModel({ id: name, meta: {} }), offline: true }));
}

/** An offline engine row keeps what its model declared when it was last loaded (context window, thinking,
 *  efforts), so its Agent-verification key does not change while its engine is stopped. */
function mergeOffline(configured, cached) {
  const prev = cached.get(configured.name);
  if (!prev) return configured;
  return {
    ...prev, ...configured, offline: true,
    contextLength: configured.contextLength || prev.contextLength || null,
    efforts: configured.efforts || prev.efforts || null,
    thinking: configured.thinking || prev.thinking || null,
    thinkingWire: configured.thinkingWire || prev.thinkingWire,
  };
}

function endpoint(app) {
  const s = settings(app);
  let e = s.endpoint || process.env.LAIN_STRATA_ENDPOINT || 'http://127.0.0.1:8080/v1';
  if (!/^https?:\/\//i.test(e)) e = `http://${e}`;
  return { url: e.replace(/\/+$/, ''), configured: Boolean(s.endpoint || process.env.LAIN_STRATA_ENDPOINT) };
}

/** There is no binary to find: this adapter is HTTP-only, and the server is the person's to run. */
function binary() { return null; }

async function get(app, p, { timeoutMs = 4000, fetchFn = fetch } = {}) {
  // AN ISOLATED TEST RUN never reaches a real Strata: only a configured (mock) endpoint.
  if (process.env.LAIN_ISOLATED === '1' && !endpoint(app).configured) return { ok: false, status: 0, why: 'no endpoint configured in an isolated run' };
  try {
    const r = await fetchFn(`${endpoint(app).url}${p}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return { ok: false, status: r.status, why: `HTTP ${r.status}` };
    return { ok: true, body: await r.json() };
  } catch (e) { return { ok: false, status: 0, why: (e && e.cause && e.cause.code) || e.message }; }
}

function cacheFile() { return path.join(require('../config').configDir(), 'local', 'strata.json'); }
function readCache() { try { return JSON.parse(fs.readFileSync(cacheFile(), 'utf8')); } catch { return null; } }
function writeCache(v) {
  try { fs.mkdirSync(path.dirname(cacheFile()), { recursive: true }); fs.writeFileSync(cacheFile(), JSON.stringify(v, null, 2)); } catch { /* a cache */ }
  try { require('../appcatalog').invalidate(); } catch { /* not loaded */ }   // what Strata serves changed (runtimeconnections.js)
}

/** The model list as the server states it (GET /models): id, context length, declared reasoning efforts. */
function mapModel(m) {
  const meta = (m && m.meta) || {};
  return {
    id: `strata/${m.id}`, name: m.id, family: null, families: null,
    parameterSize: null, quantization: null, format: null,
    sizeBytes: null, modifiedAt: null, digest: null,
    contextLength: m.max_model_len || m.context_length || meta.n_ctx
      || Number((/context\s+(\d+)\s+tokens/i.exec(m.description || '') || [])[1]) || null,   // Janas states it only in its description
    architecture: null,
    capabilities: null,
    vision: false,
    tools: true,                 // the server answers OpenAI tool calls (verified through its /v1/chat/completions)
    embedding: false,
    efforts: Array.isArray(m.supported_reasoning_efforts) ? m.supported_reasoning_efforts : null,
    // an on/off switch: ["none", "high"]; only stated while loaded. llama.cpp states none, but its chat template takes
    // `enable_thinking` (Qwen 3.5, Nemotron Cascade 3; verified on both): without it every step thought, at Low too.
    thinking: Array.isArray(meta.reasoning_effort) ? meta.reasoning_effort : m.owned_by === 'llamacpp' ? ['none', 'high'] : null,
    ...(m.owned_by === 'llamacpp' && !Array.isArray(meta.reasoning_effort) ? { thinkingWire: 'kwargs' } : {}),
  };
}

/** REFRESH: is the server answering, and what does it serve? Never starts anything. */
async function refresh(app, { fetchFn = fetch } = {}) {
  const ep = endpoint(app);
  const models = await get(app, '/models', { fetchFn });
  const configured = engineModels(app);
  const out = { at: Date.now(), endpoint: ep.url, endpointConfigured: ep.configured, binary: null, running: models.ok, version: null, why: models.ok ? null : models.why, models: [], loaded: [] };
  const prev = readCache();
  const cachedModels = ((prev && prev.models) || []);
  const cachedByName = new Map(cachedModels.map((m) => [m.name, m]));
  if (!models.ok) {
    const have = new Set(cachedModels.map((m) => m.name));
    out.models = [...cachedModels, ...configured.filter((m) => !have.has(m.name)).map((m) => mergeOffline(m, cachedByName))];
    writeCache(out);
    return { ...out, stale: Boolean(cachedModels.length) };
  }
  const list = models.body && Array.isArray(models.body.data) ? models.body.data : [];
  // AN UNLOADED MODEL STATES NO SWITCH: keep what it declared when it was last loaded.
  const before = new Map(cachedModels.map((m) => [m.name, m.thinking]));
  const live = list.slice(0, 200).map(mapModel).map((m) => (m.thinking ? m : { ...m, thinking: before.get(m.name) || null }));
  const liveNames = new Set(live.map((m) => m.name));
  out.models = [...live, ...configured.filter((m) => !liveNames.has(m.name)).map((m) => mergeOffline(m, cachedByName))];
  out.loaded = live.map((m) => ({ name: m.name, modelId: m.id }));
  // CALIBRATION STATE (local/calibrate.js): RustingStrata's native API on the same
  // origin reports whether the loaded model is calibrated on this machine. Other
  // Strata servers 404 it — calibrated stays null (unknown), never guessed.
  out.calibrated = null;
  out.calibrationModel = null;
  try {
    const origin = ep.url.replace(/\/v1\/?$/, '');
    const r = await fetchFn(`${origin}/api/models`, { signal: AbortSignal.timeout(2500) });
    if (r.ok) {
      const body = await r.json();
      if (body && body.options && typeof body.options.calibrated === 'boolean') {
        out.calibrated = body.options.calibrated;
        const loaded = ((body.models) || []).find((m) => m && m.loaded);
        out.calibrationModel = (loaded && loaded.id) || null;
      }
    }
  } catch { /* unknown state */ }
  writeCache(out);
  return out;
}

function cached() { return readCache(); }

// --------------------------------------------------------------- chat ------

/** LAIN EFFORT ON A MODEL THAT CAN ONLY THINK OR NOT: Low and Medium answer directly (and think once they
 *  repeat themselves), High and above think. Only as the server declares; otherwise null. */
function thinkingFor(name, lainEffort, stuck = false, routine = false) {
  const m = ((readCache() || {}).models || []).find((x) => x.name === name);
  if (!lainEffort || !m || !Array.isArray(m.thinking) || !m.thinking.includes('none')) return null;
  return (['low', 'medium'].includes(lainEffort) || routine) && !stuck ? 'none' : (m.thinking.includes('high') ? 'high' : null);
}

const learned = new Set();   // models asked for their switch once after loading, this process

/** ONE REQUEST (provider.js event vocabulary): LAIN's OpenAI dialect against the Strata server.
 *  Reuses provider.openaiChat (streaming, tool-call accumulation, reasoning fields, usage) exactly as
 *  llama.cpp's owned server is driven; the only Strata-specific facts are the base URL, the model id
 *  without its `strata/` prefix, and a dummy local key. */
async function* chat(pc, messages, opts = {}) {
  const provider = require('../provider');
  const name = String(pc.model || '').replace(/^strata\//, '');
  const ep = endpoint(opts.app || null);
  const effort = opts.effort || pc.effort || thinkingFor(name, pc.lainEffort, pc.stuck, pc.routine);
  const row = ((readCache() || {}).models || []).find((x) => x.name === name);
  const kwargs = Boolean(effort && row && row.thinkingWire === 'kwargs');   // llama.cpp: the chat template's own switch
  const inner = provider.openaiChat({
    ...pc, protocol: 'chat', baseUrl: ep.url, model: name, apiKey: 'local', headers: {},
    ...(kwargs ? { templateThinking: effort !== 'none' } : effort ? { effortWire: 'reasoning_effort', effort: String(effort) } : {}),
  }, messages, opts);
  for await (const ev of inner) {
    if (ev && ev.type === 'usage') {
      yield { ...ev, local: { runtime: 'Strata (PolyStrata)', server: { endpoint: ep.url } } };
      continue;
    }
    yield ev;
  }
  // The request loaded the model, so a switch nobody has seen yet is readable now; the next step uses it.
  if (pc.lainEffort && !learned.has(name)) {
    const known = ((readCache() || {}).models || []).find((x) => x.name === name);
    if (!known || !known.thinking) { learned.add(name); await refresh(opts.app || null); }
  }
}

function adapterKey(info) { return `${ADAPTER_VERSION}|${(info && info.endpoint) || 'default'}`; }

module.exports = { endpoint, binary, refresh, cached, chat, mapModel, thinkingFor, adapterKey, engines, ADAPTER_VERSION };
