'use strict';

/** SUBAGENT POLICY — how many helper agents may run at once, set with `/agent`. */

const MODES = Object.freeze(['off', 'auto', 'max']);
const AUTO_LIMIT = 3;
const MAX_LIMIT = 16;
const USAGE = '/agent off | auto | max | <n>   (n = 1..16 at once)';

function root(app) { return (app && app._sibling) || app; }

/** Parse a value the person typed. Returns { ok, policy } or { ok:false, why }. */
function parse(value) {
  const raw = String(value == null ? '' : value).trim().toLowerCase();
  if (!raw) return { ok: false, why: `choose ${USAGE}` };
  if (MODES.includes(raw)) return { ok: true, policy: raw };
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    if (n === 0) return { ok: true, policy: 'off' };
    if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) return { ok: false, why: `the number must be 1–${MAX_LIMIT} (or off / auto / max)` };
    return { ok: true, policy: n };
  }
  return { ok: false, why: `"${raw}" is not off, auto, max or a number 1–${MAX_LIMIT}` };
}

function stored(app) {
  const a = root(app);
  const p = a && a.cfg && a.cfg.agents && a.cfg.agents.policy;
  if (p === 'off' || p === 'auto' || p === 'max') return p;
  if (Number.isInteger(p) && p >= 1 && p <= MAX_LIMIT) return p;
  return 'auto';
}

function limitOf(policy) {
  if (policy === 'off') return 0;
  if (policy === 'auto') return AUTO_LIMIT;
  if (policy === 'max') return MAX_LIMIT;
  return Number.isInteger(policy) ? policy : AUTO_LIMIT;
}

function of(app) {
  const policy = stored(app);
  return { policy, limit: limitOf(policy) };
}

/** Set the policy in the one config both surfaces read. */
function set(app, value) {
  const parsed = parse(value);
  if (!parsed.ok) return parsed;
  const a = root(app);
  if (!a.cfg) a.cfg = {};
  a.cfg.agents = { ...(a.cfg.agents || {}), policy: parsed.policy };
  try { require('./config').save(a.cfg); } catch { /* in memory still applies */ }
  return { ok: true, ...of(app) };
}

function running(app) {
  try {
    return (app && app.jobs && typeof app.jobs.all === 'function' ? app.jobs.all() : [])
      .filter((j) => j && j.kind === 'subagent' && !j.done).length;
  } catch { return 0; }
}

function describe(app) {
  const p = of(app);
  const n = running(app);
  const cap = p.limit === 0 ? 'none may run' : `up to ${p.limit} at once`;
  return `${p.policy} · ${cap} · ${n} running`;
}

/** The gate every subagent starts behind. */
function gate(app) {
  const p = of(app);
  const n = running(app);
  if (p.limit === 0) return { ok: false, code: 'SUBAGENT_OFF', output: 'SUBAGENT_OFF: subagents are off (/agent auto to enable). Do the work here instead.' };
  if (n >= p.limit) return {
    ok: false, code: 'SUBAGENT_LIMIT',
    output: `SUBAGENT_LIMIT: ${n} subagent(s) already running and the limit is ${p.limit} (/agent max or /agent ${Math.min(MAX_LIMIT, p.limit + 1)} raises it). Wait for one to finish or do the work here.`,
  };
  return { ok: true, limit: p.limit, running: n };
}

module.exports = { MODES, AUTO_LIMIT, MAX_LIMIT, USAGE, parse, of, set, running, describe, gate };
