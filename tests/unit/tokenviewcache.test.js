'use strict';

/**
 * CACHE ACCOUNTING — reported vs not reported, per request and for the session.
 *
 * A usage block is a sum: it cannot say which request reported a cache and
 * which stayed silent, so a session where half the routes said nothing read as
 * though everything had been measured. The ledger settles every request with
 * its own receipt. These tests pin the distinction that matters:
 *
 *   a provider that reported a cache read of zero  -> 0, a miss
 *   a provider that said nothing about caching     -> unknown, not a zero
 *
 * and that `/token` carries the per-request account, not only the session sum.
 */

const assert = require('assert');
const { test } = require('../helpers');

const cl = require('../../src/cacheledger');
const tokenview = require('../../src/ui/tokenview');
const strip = require('../../src/ui/text').strip;

const PLAN = { epoch: 1, warmth: 'WARM', chars: 10000, cachedChars: 9000, uncachedChars: 1000, ratio: 0.1, owners: [], reductions: [], exception: null, sincePrevMs: 100 };
const pc = (protocol = 'anthropic', model = 'claude-opus') => ({ protocol, model, connectionId: 'c1' });
const plain = (out) => strip(String(out).replace(/\x1b\[[0-9;]*m/g, ''));

/** Four synthetic receipts: an anthropic hit, a reported zero, silence, a responses zero. */
function mixed() {
  const session = {};
  cl.settle(session, PLAN, { inputTokens: 300, outputTokens: 50, cacheReadTokens: 9000, cacheCreationTokens: 200, cacheReported: true }, pc());
  cl.settle(session, PLAN, { inputTokens: 5000, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0, cacheReported: true }, pc());
  cl.settle(session, PLAN, { inputTokens: 1200, outputTokens: 30, cacheReported: false }, pc('responses', 'gpt-5'));
  cl.settle(session, PLAN, { inputTokens: 2000, outputTokens: 20, cacheReadTokens: 0, cacheReported: true }, pc('responses', 'gpt-5'));
  return { session, rows: cl.rows(session) };
}

module.exports = async function run() {
  await test('CACHE LEDGER: reported zero is a miss; an unreported receipt is unknown, not a miss', () => {
    const { rows } = mixed();
    const a = cl.accounting(rows);
    assert.strictEqual(a.requests, 4);
    assert.strictEqual(a.reported, 3);
    assert.strictEqual(a.unreported, 1);
    // Anthropic 9,500 + reported-zero 5,000 + responses-zero 2,000. The silent
    // request is NOT added to a cache total, and is not treated as a zero.
    assert.strictEqual(a.total, 16500);
    assert.strictEqual(a.read, 9000);
    assert.strictEqual(a.uncached, 7500);
    assert.strictEqual(a.write, 200, 'only the requests that stated a write are summed');
    assert.strictEqual(a.writeReported, 2);
    assert.strictEqual(a.hits, 1);
    assert.strictEqual(a.misses, 2, 'a reported read of zero is a miss');
    assert.strictEqual(+a.hitRate.toFixed(4), +(9000 / 16500).toFixed(4));
    assert.deepStrictEqual(
      a.rows.map((r) => [r.reported, r.read, r.hit]),
      [[true, 9000, true], [true, 0, false], [false, null, null], [true, 0, false]],
      'silence is not a miss and not a zero',
    );
    assert.strictEqual(a.rows[3].write, null, 'a route with no cache-write concept did not write zero');

    const silent = {};
    cl.settle(silent, PLAN, { inputTokens: 1200, outputTokens: 30, cacheReported: false }, pc('responses'));
    const s = cl.accounting(cl.rows(silent));
    assert.deepStrictEqual([s.reported, s.read, s.write, s.hits, s.misses, s.hitRate], [0, null, null, null, null, null]);

    const zero = {};
    cl.settle(zero, PLAN, { inputTokens: 5000, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0, cacheReported: true }, pc());
    const z = cl.accounting(cl.rows(zero));
    assert.deepStrictEqual([z.reported, z.read, z.write, z.hits, z.misses, z.hitRate], [1, 0, 0, 0, 1, 0]);
    assert.strictEqual(z.total, 5000, 'a reported zero still has a measured input total');
  });

  await test('TOKENVIEW CACHE: per-request read, written, hit/miss, uncached — and the session aggregate', () => {
    const { rows } = mixed();
    const out = plain(tokenview.render({
      usage: { inputTokens: 8500, outputTokens: 110, cacheReadTokens: 9000, cacheCreationTokens: 200, requests: 4 },
      requests: 4,
      cacheRows: rows,
      width: 100,
    }).join('\n'));

    assert.match(out, /CACHE\s+4 request\(s\) on the ledger/);
    assert.match(out, /cache reported\s+3 of 4 request\(s\)/);
    assert.match(out, /1 did not report cache — unknown, not zero/);
    assert.match(out, /reported input\s+16,500/);
    assert.match(out, /cache read\s+9,000/);
    assert.match(out, /cache written\s+200/);
    assert.match(out, /uncached input\s+7,500/);
    assert.match(out, /hit \/ miss\s+1 \/ 2/);
    assert.match(out, /hit rate\s+54\.5%/);
    // The request that said nothing is named, with its input, and called unknown.
    assert.match(out, /#3 WARM\s+cache not reported · input 1,200/);
    assert.match(out, /unknown, not zero/);
    // The reported zero is a miss with a measured read of 0.
    assert.match(out, /#2 WARM\s+read 0 · written 0 · uncached 5,000 · miss/);
  });

  await test('TOKENVIEW CACHE: a reported zero in the session line is 0, not unknown', () => {
    const { rows } = mixed();
    const zero = rows.filter((r) => r.actual.reported && r.actual.uncached === 5000);
    const out = plain(tokenview.render({
      usage: { inputTokens: 5000, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0, requests: 1 },
      requests: 1,
      cacheRows: zero,
      width: 100,
    }).join('\n'));
    assert.match(out, /cached read\s+0\b/, 'the provider explicitly reported a cache read of zero');
    assert.ok(!/cached read\s+unknown/i.test(out));
    assert.match(out, /cache written\s+0\b/);
    assert.match(out, /cache hit rate\s+0\.0%/);
  });

  await test('TOKENVIEW CACHE: a route that reported no cache data says so instead of showing zeros', () => {
    const { rows } = mixed();
    const silent = rows.filter((r) => !r.actual.reported);
    const out = plain(tokenview.render({
      usage: { inputTokens: 1200, outputTokens: 30, cacheReadTokens: 0, cacheCreationTokens: 0, requests: 1 },
      requests: 1,
      cacheRows: silent,
      width: 100,
    }).join('\n'));
    assert.match(out, /cached read\s+unknown/i);
    assert.match(out, /cache read\s+unknown/);
    assert.match(out, /cache written\s+unknown/);
    assert.match(out, /cache not reported · input 1,200/);
    assert.match(out, /cache hit rate\s+unknown/i);
    assert.ok(!/cached read\s+0\b/.test(out));
  });

  await test('TOKENVIEW CACHE: no ledger receipts says so rather than implying a cache was counted', () => {
    const out = plain(tokenview.render({
      usage: { inputTokens: 1000, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0, requests: 1 },
      requests: 1,
      cacheRows: [],
      width: 100,
    }).join('\n'));
    assert.match(out, /No per-request cache receipts have been recorded in this session/);
    assert.match(out, /cannot say whether a route\s+reported a cache or stayed silent/);
    assert.match(out, /cached read\s+unknown/i);
  });

  await test('/token CARRIES THE CACHE ACCOUNT, not only the session sum', () => {
    const { session, rows } = mixed();
    session.usage = { inputTokens: 8500, outputTokens: 110, cacheReadTokens: 9000, cacheCreationTokens: 200, requests: 4 };
    session.turns = [];
    const defs = {};
    require('../../src/tokencommand').register({ define: (name, def) => { defs[name] = def; } });
    const writes = [];
    defs['/token'].run({
      cfg: {},
      session,
      ui: {},
      render: { width: 100, write: (s) => writes.push(s) },
    });
    const out = plain(writes.join(''));
    assert.ok(rows.length, 'the fixture has ledger rows');
    assert.match(out, /CACHE\s+4 request\(s\) on the ledger/);
    assert.match(out, /hit \/ miss\s+1 \/ 2/);
    assert.match(out, /#3 WARM\s+cache not reported/);
  });
};
