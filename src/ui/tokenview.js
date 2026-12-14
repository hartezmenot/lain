'use strict';

/** THE TOKEN PANE — what this conversation has actually cost. */

const { doc } = require('./doc');
const { P } = require('./paint');
const cacheledger = require('../cacheledger');

/** How many of the ledger's most recent requests the pane shows one by one. */
const LEDGER_ROWS = 8;

/** Where a number came from. Printed, never inferred by the reader. */
const SOURCE = Object.freeze({
  MEASURED: 'measured',
  ESTIMATED: 'estimated',
  PENDING: 'pending',
  UNKNOWN: 'unknown',
});

function n(v) {
  const x = Math.max(0, Math.floor(Number(v) || 0));
  return x.toLocaleString('en-US');
}

/** Compact, for ratios and averages where the exact digit does not help. */
function k(v) {
  const x = Math.max(0, Number(v) || 0);
  if (x < 1000) return String(Math.round(x));
  if (x < 1_000_000) return `${(x / 1000).toFixed(1)}K`;
  return `${(x / 1_000_000).toFixed(2)}M`;
}

/** A figure with its provenance, or the reason there is no figure. */
function figure(d, label, value, { has = true, source = SOURCE.MEASURED, note = null } = {}) {
  if (!has) {
    d.field(label, source === SOURCE.PENDING ? 'pending' : 'unknown', { tone: P.dim, note });
    return;
  }
  d.field(label, n(value), { note: note || (source === SOURCE.ESTIMATED ? 'estimated' : null) });
}

/** A share, or null when there is no denominator. Never a plausible zero. */
function pctOf(v) { return v == null ? null : `${(v * 100).toFixed(1)}%`; }

/**
 * THE CACHE ACCOUNT, per request and for the session (cacheledger.js).
 *
 * A usage block is a sum; it cannot say which request reported caching and
 * which stayed silent. The ledger can, because every request is settled with
 * its own receipt. This section therefore derives everything from recorded
 * receipts: reported vs not reported, read, written, hit/miss and uncached
 * input. A reported zero is printed as 0; silence is printed as unknown.
 */
function cacheSection(d, rows) {
  const acc = cacheledger.accounting(rows);
  d.section('cache', acc.requests ? `${acc.requests} request(s) on the ledger` : null);
  if (!acc.requests) {
    d.text('No per-request cache receipts have been recorded in this session.');
    d.note('The session totals above are provider usage sums; on their own they cannot say whether a route '
      + 'reported a cache or stayed silent. Nothing is inferred.');
    return acc;
  }
  d.field('cache reported', `${acc.reported} of ${acc.requests} request(s)`, {
    note: acc.unreported ? `${acc.unreported} did not report cache — unknown, not zero` : null,
  });
  if (acc.reported === 0) {
    d.field('cache read', 'unknown', { tone: P.dim, note: 'no request in this session reported cache' });
    d.field('cache written', 'unknown', { tone: P.dim, note: 'the provider said nothing about a cache write' });
    d.field('uncached input', 'unknown', { tone: P.dim, note: 'input was billed; how much of it was cached is unstated' });
    d.field('hit / miss', 'unknown', { tone: P.dim, note: 'no reported request to classify' });
  } else {
    d.field('reported input', n(acc.total), { note: `over the ${acc.reported} request(s) that reported` });
    d.field('cache read', n(acc.read));
    d.field('cache written', acc.write == null ? 'unknown' : n(acc.write), {
      tone: acc.write == null ? P.dim : null,
      note: acc.write == null ? 'no reported request stated a cache write'
        : acc.writeReported < acc.reported ? `stated on ${acc.writeReported} of ${acc.reported} reported request(s)` : null,
    });
    d.field('uncached input', n(acc.uncached), { note: 'input + cache write, in the protocol\'s own accounting' });
    d.field('hit / miss', `${acc.hits} / ${acc.misses}`, { note: 'reported requests only' });
    d.field('hit rate', pctOf(acc.hitRate) || 'unknown', {
      tone: acc.hitRate == null ? P.dim : null,
      note: acc.hitRate == null ? 'no reported input to divide' : 'of reported input served from cache',
    });
  }

  const shown = acc.rows.slice(-LEDGER_ROWS);
  const first = acc.rows.length - shown.length + 1;
  d.subsection(`last ${shown.length} request(s)`);
  shown.forEach((r, i) => {
    const label = `#${first + i}${r.warmth ? ` ${r.warmth}` : ''}`;
    if (!r.reported) {
      const input = r.total == null ? 'input unknown' : `input ${n(r.total)}`;
      d.field(label, `cache not reported · ${input}`, { tone: P.dim, note: 'unknown, not zero' });
      return;
    }
    const parts = [`read ${n(r.read)}`, `written ${r.write == null ? 'unknown' : n(r.write)}`, `uncached ${n(r.uncached)}`, r.hit ? 'hit' : 'miss'];
    const notes = [];
    if (r.total > 0) notes.push(`${pctOf(r.read / r.total)} of input`);
    if (r.model) notes.push(r.model);
    d.field(label, parts.join(' · '), { note: notes.length ? notes.join(' · ') : null });
  });
  d.blank();
  d.note('Read, written and uncached are the provider\'s receipt for that request. "Not reported" stays apart '
    + 'from a reported zero; nothing here is estimated.');
  return acc;
}

/** `usage` session totals, as the provider reported them `live` the open request's input side, when a provider states it early `audit` the last… */
function render({ usage = null, live = null, audit = null, requests = 0, open = false,
  model = '', provider = '', width = 80, cacheRows = null } = {}) {
  const d = doc();
  d.title('token usage', model || '');
  d.subtitle('What this conversation has cost, and where it went');

  const u = usage || {};
  const input = Number(u.inputTokens) || 0;
  const output = Number(u.outputTokens) || 0;
  const cacheRead = Number(u.cacheReadTokens) || 0;
  const cacheMade = Number(u.cacheCreationTokens) || 0;
  const reqs = Math.max(0, Number(requests) || 0);
  const total = input + output;
  const cacheRowsArr = Array.isArray(cacheRows) ? cacheRows : null;
  const cacheAcc = cacheRowsArr ? cacheledger.accounting(cacheRowsArr) : null;
  const cacheReported = Boolean(cacheAcc && cacheAcc.reported > 0);

  // ---- THE REQUEST HAPPENING RIGHT NOW ----------------------------------
  d.section('current request');
  if (open) {
    // Anthropic states the input side at `message_start`; the OpenAI shape
    // states it once and late. Either way, output does not exist yet.
    const hasLive = Boolean(live && Number(live.inputTokens) > 0);
    figure(d, 'input', live && live.inputTokens, { has: hasLive, source: hasLive ? SOURCE.MEASURED : SOURCE.PENDING });
    figure(d, 'cached', live && live.cacheReadTokens, {
      has: Boolean(live && live.cacheReadTokens > 0),
      source: SOURCE.UNKNOWN,
      note: live && live.cacheReadTokens > 0 ? null : 'this route has not reported a cache read',
    });
    // NEVER A RISING NUMBER. See the header: no provider states output until
    // the request closes, so any figure drawn here would be invented.
    figure(d, 'output', 0, { has: false, source: SOURCE.PENDING, note: 'stated only when the request completes' });
    d.note('A request is open. These are the provider\'s own figures, not a projection.');
  } else if (audit) {
    // No request open: the most recent one, as LAIN measured the array it sent.
    const est = audit.estTokens || {};
    d.field('input', k(est.total), { note: 'estimated from the transmitted array' });
    d.field('  system prompt', k(est.system));
    d.field('  tool schemas', k(est.toolSchemas), {
      note: audit.chars && audit.chars.total
        ? `${Math.round((audit.chars.toolSchemas / audit.chars.total) * 100)}% of the request`
        : null,
    });
    d.field('  conversation', k((est.user || 0) + (est.assistant || 0) + (est.toolResults || 0)));
    if (est.duplicate) d.field('  repeated', k(est.duplicate), { tone: P.warn, note: 'the same body twice in one request' });
    d.field('  cacheable head', k(est.stablePrefix), { note: 'identical to the previous request, where the route caches' });
  } else {
    d.text('No request has been made yet.');
  }

  // ---- WHAT THE PROVIDER HAS ACTUALLY BILLED ----------------------------
  d.section('session', reqs ? `${reqs} request(s)` : null);
  if (!reqs && !input && !output && !(cacheRowsArr && cacheRowsArr.length)) {
    d.text('Nothing has been reported by a provider yet.');
    d.note('These figures come from usage blocks on the wire. Until a request '
      + 'completes there is nothing measured to show, and a plausible zero would '
      + 'be worse than an empty pane.');
    return d.render(width);
  }
  figure(d, 'input', input);
  // ---- ZERO AND UNKNOWN ARE DIFFERENT FACTS -----------------------------
  // With ledger rows the receipt decides: a provider that reported zero is a
  // measured 0, and a provider that said nothing is unknown. Without rows (a
  // resumed session), only a non-zero session sum proves a cache was read.
  figure(d, 'cached read', cacheReported ? cacheAcc.read : cacheRead, {
    has: cacheReported || cacheRead > 0,
    source: cacheReported ? SOURCE.MEASURED : SOURCE.UNKNOWN,
    note: cacheReported
      ? (cacheAcc.unreported ? `over the ${cacheAcc.reported} of ${cacheAcc.requests} request(s) that reported` : null)
      : 'no route in this session has reported one',
  });
  if (cacheReported) {
    const writeNote = cacheAcc.write == null ? 'no reported request stated a cache write'
      : cacheAcc.writeReported < cacheAcc.reported ? `stated on ${cacheAcc.writeReported} of ${cacheAcc.reported} request(s)` : null;
    figure(d, 'cache written', cacheAcc.write, {
      has: cacheAcc.write != null,
      source: SOURCE.UNKNOWN,
      note: writeNote,
    });
  } else if (cacheMade > 0) figure(d, 'cache written', cacheMade);
  figure(d, 'output', output);
  figure(d, 'total', total);

  // THE RATIOS THAT MAKE AN INCIDENT VISIBLE
  d.section('per request');
  if (reqs > 0) {
    d.field('average input', k(input / reqs));
    d.field('average output', k(output / reqs));
    if (output > 0) {
      const ratio = input / output;
      d.field('input : output', `${ratio.toFixed(0)} : 1`, { tone: ratio >= 100 ? P.warn : null });
    } else {
      d.field('input : output', 'no output reported yet', { tone: P.dim });
    }
    const ledgerRate = cacheAcc && cacheAcc.reported > 0 ? cacheAcc.hitRate : null;
    if (input > 0 || ledgerRate != null) {
      const rate = ledgerRate != null
        ? pctOf(ledgerRate)
        : (cacheRead > 0 && input > 0 ? `${((cacheRead / input) * 100).toFixed(1)}%` : 'unknown');
      d.field('cache hit rate', rate, {
        tone: rate === 'unknown' ? P.dim : null,
        note: ledgerRate != null ? 'of reported input served from cache'
          : rate === 'unknown' ? 'this route reports no cache figures' : 'of input served from a cache',
      });
    }
  }

  if (cacheRowsArr) cacheSection(d, cacheRowsArr);

  if (provider) {
    d.section('route');
    d.field('provider', provider);
    if (model) d.field('model', model);
    d.note('Usage is kept per session. Another session in another folder has its own.');
  }
  return d.render(width);
}

module.exports = { render, SOURCE };
