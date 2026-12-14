'use strict';

/** CACHE LEDGER — what every flagship request cost in UNCACHED input, measured honestly (2026-09-24). */

const MAX_ROWS = 400;
const TARGET = 0.05;
const CEILING = 0.08;

/** One receipt → { total, cached, uncached, output, cacheWrite, reported }. */
function normalize(receipt, protocol) {
  if (!receipt) return { total: null, cached: null, uncached: null, output: null, cacheWrite: null, reported: false };
  const input = Number(receipt.inputTokens) || 0;
  const read = Number(receipt.cacheReadTokens) || 0;
  const write = Number(receipt.cacheCreationTokens) || 0;
  const reported = receipt.cacheReported !== false && (receipt.cacheReported === true || receipt.cacheReadTokens != null);
  const output = Number(receipt.outputTokens) || 0;
  if (protocol === 'anthropic') {
    const total = input + read + write;
    return reported ? { total, cached: read, uncached: input + write, output, cacheWrite: write, reported: true } : { total, cached: null, uncached: null, output, cacheWrite: null, reported: false };
  }
  return reported ? { total: input, cached: read, uncached: Math.max(0, input - read), output, cacheWrite: write || null, reported: true } : { total: input, cached: null, uncached: null, output, cacheWrite: null, reported: false };
}

function ratio(n) { return n && n.reported && n.total ? n.uncached / n.total : null; }

function band(r) { return r == null ? 'UNREPORTED' : r <= TARGET ? 'TARGET' : r <= CEILING ? 'PRESSURE' : 'OVER'; }

function ledgerOf(session) {
  if (!session) return null;
  if (!session._cacheLedger) session._cacheLedger = { rows: [], epochs: 0 };
  return session._cacheLedger;
}

/** SETTLE ONE REQUEST: the plan Core made before sending (cachebudget.plan — expected cached/uncached, warmth, epoch, owners) joined with what the… */
function settle(session, plan, receipt, pc = {}) {
  const l = ledgerOf(session);
  if (!l || !plan) return null;
  const actual = normalize(receipt, pc.protocol);
  const r = ratio(actual);
  const row = {
    at: Date.now(), model: pc.model || '', route: pc.connectionId || pc.provider || '', protocol: pc.protocol || '',
    epoch: plan.epoch, warmth: plan.warmth, epochReason: plan.epochReason || null, contextGeneration: plan.contextGeneration || null,
    expected: { chars: plan.chars, cachedChars: plan.cachedChars, uncachedChars: plan.uncachedChars, ratio: plan.ratio },
    actual: { ...actual, ratio: r },
    band: plan.warmth === 'WARM' ? band(r) : plan.warmth,
    owners: plan.owners ? plan.owners.slice(0, 6) : [],
    reductions: plan.reductions || [],
    exception: plan.exception || null,
    sincePrevMs: plan.sincePrevMs == null ? null : plan.sincePrevMs,
  };
  l.rows.push(row);
  if (l.rows.length > MAX_ROWS) l.rows.splice(0, l.rows.length - MAX_ROWS);
  return row;
}

/**
 * ONE ROW → the cache facts it actually states, or that it states none.
 *
 * `reported` is the whole distinction: a receipt that carries no cache fields
 * says nothing about caching, which is not the same as a provider reporting a
 * cache read of zero. Hit/miss exists only for a request that reported.
 */
function requestCache(row) {
  const a = (row && row.actual) || null;
  const reported = Boolean(a && a.reported);
  const read = reported ? Number(a.cached) || 0 : null;
  const write = reported && a.cacheWrite != null ? Number(a.cacheWrite) : null;
  return {
    at: row && row.at != null ? row.at : null,
    model: (row && row.model) || '',
    route: (row && row.route) || '',
    warmth: (row && row.warmth) || null,
    epoch: row && row.epoch != null ? row.epoch : null,
    band: (row && row.band) || null,
    reported,
    hit: reported ? read > 0 : null,
    read,
    write,
    uncached: reported ? Number(a.uncached) || 0 : null,
    total: a && a.total != null ? Number(a.total) : null,
    ratio: reported && a.ratio != null ? Number(a.ratio) : null,
    output: a && a.output != null ? Number(a.output) : null,
  };
}

/**
 * THE CACHE ACCOUNT, over every request on the ledger.
 *
 * Totals are summed ONLY over requests that reported cache. The unreported
 * count stays beside them, because a session where half the routes were silent
 * cannot be described by a sum that quietly treats silence as zero. `write` is
 * null when no reported request stated one, and `writeReported` says how many
 * did — a route that reports cache reads but has no cache-write concept must
 * not appear to have written zero.
 */
function accounting(rows) {
  const all = Array.isArray(rows) ? rows : [];
  const requests = all.map(requestCache);
  const reported = requests.filter((r) => r.reported);
  const total = reported.length ? reported.reduce((a, r) => a + (r.total || 0), 0) : null;
  const read = reported.length ? reported.reduce((a, r) => a + (r.read || 0), 0) : null;
  const uncached = reported.length ? reported.reduce((a, r) => a + (r.uncached || 0), 0) : null;
  const writes = reported.filter((r) => r.write != null);
  return {
    requests: requests.length,
    reported: reported.length,
    unreported: requests.length - reported.length,
    total,
    read,
    uncached,
    write: writes.length ? writes.reduce((a, r) => a + r.write, 0) : null,
    writeReported: writes.length,
    hits: reported.length ? reported.filter((r) => r.hit).length : null,
    misses: reported.length ? reported.filter((r) => !r.hit).length : null,
    hitRate: reported.length && total > 0 ? read / total : null,
    rows: requests,
  };
}

function pct(sorted, p) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[i];
}

/** THE DISTRIBUTION of WARM, REPORTED requests — median, p90 (only with ≥ 10 requests), worst normal (a request not carrying a justified exception), the… */
function summary(rows) {
  const all = Array.isArray(rows) ? rows : [];
  const warm = all.filter((x) => x.warmth === 'WARM' && x.actual && x.actual.reported);
  const ratios = warm.map((x) => x.actual.ratio).sort((a, b) => a - b);
  const normal = warm.filter((x) => !x.exception).map((x) => x.actual.ratio);
  const sum = (k) => warm.reduce((n, x) => n + (x.actual[k] || 0), 0);
  return {
    requests: all.length,
    warm: warm.length,
    cold: all.filter((x) => x.warmth === 'COLD').length,
    epochResets: all.filter((x) => x.warmth === 'EPOCH_RESET').length,
    unreported: all.filter((x) => x.actual && !x.actual.reported).length,
    median: pct(ratios, 0.5),
    p90: ratios.length >= 10 ? pct(ratios, 0.9) : null,
    worstNormal: normal.length ? Math.max(...normal) : null,
    overCeiling: warm.filter((x) => x.actual.ratio > CEILING).length,
    exceptions: warm.filter((x) => x.exception).map((x) => ({ ratio: x.actual.ratio, reason: x.exception.reason, owners: x.exception.owners })),
    totals: { input: sum('total'), cached: sum('cached'), uncached: sum('uncached'), output: sum('output') },
    meanPrompt: warm.length ? Math.round(sum('total') / warm.length) : null,
    target: TARGET, ceiling: CEILING,
  };
}

function rows(session) { const l = session && session._cacheLedger; return l ? l.rows.slice() : []; }

module.exports = { normalize, ratio, band, settle, summary, accounting, requestCache, rows, ledgerOf, TARGET, CEILING };
