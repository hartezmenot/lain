'use strict';

/**
 * THE RETRIEVAL GROUP (src/contextretrieve.js) — dictionary + addressable evidence + project
 * memory matched to the current question, deduped against recent history, stale evidence
 * excluded. The injection point itself (contextfit live tail) is covered by the fit suites;
 * here the recall() contract is pinned directly.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');

module.exports = async function () {
  const cr = require('../../src/contextretrieve');
  const dictionary = require('../../src/dictionary');
  const memory = require('../../src/memory');

  const root = tmpdir('retrieve-proj-');
  fs.writeFileSync(path.join(root, 'cart.js'), "'use strict';\nfunction applyDiscount(total, rate) { const r = Math.min(1, Math.max(0, rate)); return total * (1 - r); }\nmodule.exports = { applyDiscount };\n");
  const dict = dictionary.load(root);
  const def = dictionary.define(dict, { term: 'discount clamp', purpose: 'Clamps the rate between 0 and 1. SENTINEL-ZEBRA-42.', location: 'cart.js::applyDiscount', invariant: 'never returns a negative total' });
  assert.ok(def.ok, def.error);
  assert.ok(dictionary.save(root, dict));

  const sess = (messages, extra = {}) => ({ cwd: root, messages, ...extra });

  await test('RETRIEVE: a dictionary term the question touches is injected with its location pointer', () => {
    const s = sess([{ role: 'user', content: 'Where is the discount clamp defined, and what does it guarantee?' }]);
    const out = cr.recall(s);
    assert.match(out, /SENTINEL-ZEBRA-42/, out);
    assert.match(out, /cart\.js::applyDiscount/, out);
    assert.match(out, /never returns a negative total/, out);
  });

  await test('RETRIEVE: a term already in recent history is not injected twice (compaction summary wins)', () => {
    const entry = dictionary.get(dictionary.load(root), 'discount clamp');
    const s = sess([
      { role: 'user', content: 'Where is the discount clamp defined?' },
      { role: 'assistant', content: dictionary.render(entry) },
      { role: 'user', content: 'And where is the discount clamp defined?' },
    ]);
    const out = cr.recall(s);
    assert.ok(!out.includes('SENTINEL-ZEBRA-42'), `already in context, must not repeat: ${out}`);
  });

  await test('RETRIEVE: evidence hits inject fresh entries and never stale ones', () => {
    const s = sess([{ role: 'user', content: 'What did the clamp check show?' }], {
      evidenceRefs: { seq: 2, stats: {}, list: [
        { id: 'e1', kind: 'result', key: 'clamp-check', source: 'test', summary: 'clamp verified', content: 'EVIDENCE-FRESH-777 clamp holds at both ends', chars: 42, generation: 0, deps: [], words: ['clamp'], data: null, at: Date.now(), stale: null, carriedFrom: null },
        { id: 'e2', kind: 'result', key: 'clamp-old', source: 'test', summary: 'clamp outdated', content: 'EVIDENCE-STALE-666 should never appear', chars: 36, generation: 5, deps: [], words: ['clamp'], data: null, at: Date.now(), stale: 'cart.js changed', carriedFrom: null },
      ] },
    });
    const out = cr.recall(s);
    assert.match(out, /EVIDENCE-FRESH-777/, out);
    assert.ok(!out.includes('EVIDENCE-STALE-666'), `stale evidence must not be injected: ${out}`);
  });

  await test('RETRIEVE: memory items beyond the digest’s first five inject on a word match; digest-covered ones do not repeat', () => {
    memory.add(root, 'queue baseline note number one');
    for (let i = 2; i <= 5; i++) memory.add(root, `unrelated filler concern number ${i}`);
    memory.add(root, 'zebra migration must use the new queue');
    const s = sess([{ role: 'user', content: 'How do we handle the queue migration?' }]);
    const out = cr.recall(s);
    assert.match(out, /zebra migration must use the new queue/, out);
    assert.ok(!out.includes('queue baseline note'), `digest-covered items stay out: ${out}`);
  });

  await test('RETRIEVE: no match, no session, or a tool-only tail injects nothing', () => {
    assert.strictEqual(cr.recall(sess([{ role: 'user', content: 'What is the weather on Mars today?' }])), '');
    assert.strictEqual(cr.recall({ cwd: root, messages: [] }), '');
    assert.strictEqual(cr.recall(sess([{ role: 'tool', tool_call_id: 'c1', content: 'discount clamp SENTINEL-ZEBRA-42' }])), '');
    assert.strictEqual(cr.lastUserText(sess([
      { role: 'user', content: 'first question' },
      { role: 'tool', tool_call_id: 'c1', content: 'tool noise' },
      { role: 'user', content: 'second question' },
    ])), 'second question');
  });
};
