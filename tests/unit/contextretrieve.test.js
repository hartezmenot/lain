'use strict';

/**
 * THE RETRIEVAL GROUP (src/contextretrieve.js) — addressable evidence + project
 * memory matched to the current question, deduped against recent history, stale evidence
 * excluded. The injection point itself (contextfit live tail) is covered by the fit suites;
 * here the recall() contract is pinned directly.
 */

const assert = require('assert');
const { test, tmpdir } = require('../helpers');

module.exports = async function () {
  const cr = require('../../src/contextretrieve');
  const memory = require('../../src/memory');

  const root = tmpdir('retrieve-proj-');
  const sess = (messages, extra = {}) => ({ cwd: root, messages, ...extra });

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
    assert.strictEqual(cr.recall(sess([{ role: 'tool', tool_call_id: 'c1', content: 'the queue migration' }])), '');
    assert.strictEqual(cr.lastUserText(sess([
      { role: 'user', content: 'first question' },
      { role: 'tool', tool_call_id: 'c1', content: 'tool noise' },
      { role: 'user', content: 'second question' },
    ])), 'second question');
  });
};
