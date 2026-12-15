'use strict';

/**
 * THE EDIT SCRIPT — where the changes ARE, which is the question the diff
 * window is built on and the one `ui/panes.js unified()` cannot answer.
 *
 * `unified()` takes the common prefix and the common suffix and calls
 * everything between them one block. That is right for a pane, which is READ.
 * It is useless for a window, which is WATCHED: with one block there is nothing
 * to stop at, so the presentation can only scroll the file past at a constant
 * speed — the exact failure this exists to remove.
 */

const assert = require('assert');
const { test } = require('../helpers');

const script = require('../../src/ui/diffscript');

const file = (n) => Array.from({ length: n }, (_, i) => `line ${i}`);
const edit = (arr, at, to) => { const b = arr.slice(); b[at] = to; return b; };

module.exports = async function () {
  await test('SCRIPT: two changes far apart are TWO hunks', () => {
    // This is the whole point. Prefix/suffix says one.
    const a = file(60);
    let b = edit(a, 5, 'CHANGED FIVE');
    b = edit(b, 45, 'CHANGED FORTYFIVE');
    const s = script.build(a.join('\n'), b.join('\n'));
    assert.strictEqual(s.hunks.length, 2, 'two places to stop');
    assert.strictEqual(s.added, 2);
    assert.strictEqual(s.removed, 2);
  });

  await test('SCRIPT: changes close together are ONE hunk', () => {
    // Two edits a line apart are one place a person would stop.
    const a = file(40);
    let b = edit(a, 10, 'A');
    b = edit(b, 11, 'B');
    const s = script.build(a.join('\n'), b.join('\n'));
    assert.strictEqual(s.hunks.length, 1);
    assert.strictEqual(s.added, 2);
  });

  await test('SCRIPT: unchanged runs are ELIDED, so the window does not scroll through them', () => {
    const a = file(400);
    let b = edit(a, 3, 'FIRST');
    b = edit(b, 380, 'LAST');
    const s = script.build(a.join('\n'), b.join('\n'));
    assert.ok(s.rows.length < 40, `not four hundred rows: ${s.rows.length}`);
    assert.ok(s.rows.some((r) => r.kind === 'gap'), 'and it says how many it skipped');
  });

  await test('SCRIPT: every hunk points at its own FIRST changed row', () => {
    // Where the window stops: on the edit, not near it.
    const a = file(60);
    let b = edit(a, 8, 'X');
    b = edit(b, 48, 'Y');
    const s = script.build(a.join('\n'), b.join('\n'));
    for (const h of s.hunks) {
      assert.ok(s.rows[h.at], `hunk ${h.index} points at a row`);
      assert.notStrictEqual(s.rows[h.at].kind, 'context', 'and that row is a change');
      assert.strictEqual(s.rows[h.at].hunk, h.index);
    }
  });

  await test('SCRIPT: a pure insertion has removals of zero, and vice versa', () => {
    const a = file(20);
    const b = a.slice(0, 10).concat(['NEW ONE', 'NEW TWO'], a.slice(10));
    const ins = script.build(a.join('\n'), b.join('\n'));
    assert.strictEqual(ins.added, 2);
    assert.strictEqual(ins.removed, 0);
    const del = script.build(b.join('\n'), a.join('\n'));
    assert.strictEqual(del.added, 0);
    assert.strictEqual(del.removed, 2);
  });

  await test('SCRIPT: a new file is all additions; a deleted one is all removals', () => {
    const made = script.build(null, 'a\nb\nc');
    assert.strictEqual(made.added, 3);
    assert.strictEqual(made.removed, 0);
    const gone = script.build('a\nb\nc', null);
    assert.strictEqual(gone.removed, 3);
    assert.strictEqual(gone.added, 0);
  });

  await test('SCRIPT: an unchanged file has NO hunks', () => {
    // Which is what stops the window opening to perform nothing — a tool that
    // reported success while changing nothing must not animate as an edit.
    const s = script.build('same\ntext', 'same\ntext');
    assert.strictEqual(s.hunks.length, 0);
    assert.strictEqual(s.added, 0);
    assert.strictEqual(s.removed, 0);
  });

  await test('SCRIPT: the counts match a plain line count of the difference', () => {
    const a = file(30);
    let b = edit(a, 2, 'P');
    b = edit(b, 14, 'Q');
    b = edit(b, 27, 'R');
    const s = script.build(a.join('\n'), b.join('\n'));
    assert.strictEqual(s.added, 3);
    assert.strictEqual(s.removed, 3);
    assert.strictEqual(s.rows.filter((r) => r.kind === 'added').length, 3);
    assert.strictEqual(s.rows.filter((r) => r.kind === 'removed').length, 3);
  });

  await test('SCRIPT: a change too large to diff properly degrades to ONE hunk, not to nothing', () => {
    // Past the cost guard the shape is what prefix/suffix would have said. The
    // COUNTS are still real — it is a presentation detail degrading, not a
    // fact being lost.
    const a = Array.from({ length: 900 }, (_, i) => `old ${i}`).join('\n');
    const b = Array.from({ length: 900 }, (_, i) => `new ${i}`).join('\n');
    const t0 = Date.now();
    const s = script.build(a, b);
    assert.ok(Date.now() - t0 < 500, 'and it is fast about it');
    assert.strictEqual(s.hunks.length, 1);
    assert.ok(s.added > 0 && s.removed > 0);
  });

  await test('SCRIPT: it is bounded — a vast change cannot produce a vast document', () => {
    const a = Array.from({ length: 3000 }, (_, i) => `line ${i}`);
    const b = a.map((l, i) => (i % 2 ? l : `changed ${i}`));
    const s = script.build(a.join('\n'), b.join('\n'));
    assert.ok(s.rows.length <= script.MAX_ROWS, `bounded rows: ${s.rows.length}`);
    assert.ok(s.truncated, 'and it says it was cut');
  });

  await test('SCRIPT: CRLF is not a change', () => {
    const s = script.build('a\r\nb\r\nc', 'a\nb\nc');
    assert.strictEqual(s.hunks.length, 0, 'the same text with different line endings is the same text');
  });

  await test('REWRITE: the same line with a small change is ONE rewrite, not an unrelated delete and add', () => {
    const s = script.build('const value = 1;\nkeep me\n', 'const value = 2;\nkeep me\n');
    const changed = s.rows.filter((r) => r.kind === 'removed' || r.kind === 'added');
    assert.strictEqual(changed.length, 2, 'the pair is still both lines');
    assert.ok(changed.every((r) => r.rewrite), 'and both halves know they are the same line rewritten');
    assert.strictEqual(s.added, 1, 'the counts are unchanged — a rewrite is still a removal and an addition');
    assert.strictEqual(s.removed, 1);
  });

  await test('REWRITE: unrelated text is NOT paired, however the run is shaped', () => {
    const s = script.build('alpha bravo charlie delta\nkeep\n', 'zulu yankee xray whisky\nkeep\n');
    const changed = s.rows.filter((r) => r.kind === 'removed' || r.kind === 'added');
    assert.strictEqual(changed.length, 2);
    assert.ok(changed.every((r) => !r.rewrite), 'different text stays a red row and a green row');

    // A pure insertion has nothing to rewrite.
    const ins = script.build('a\nb\n', 'a\nnew line\nb\n');
    assert.ok(ins.rows.filter((r) => r.kind !== 'context' && r.kind !== 'gap').every((r) => !r.rewrite));
  });

  await test('REWRITE: an uneven run pairs each removal with its best unused addition', () => {
    const ops = [
      { op: 'del', text: 'the quick brown fox jumps' },
      { op: 'del', text: 'over the lazy dog today' },
      { op: 'add', text: 'the quick brown cat jumps' },
    ];
    script.pairRewrites(ops);
    assert.strictEqual(ops[0].rewrite, true, 'the best match wins');
    assert.strictEqual(ops[0].pair, 2);
    assert.strictEqual(ops[2].rewrite, true);
    assert.strictEqual(ops[1].rewrite, false, 'the unrelated removal is left alone');
  });

  await test('REWRITE: similarity is a shape, and a very short line must agree almost exactly', () => {
    assert.strictEqual(script.similarity('const x = 1;', 'const x = 1;'), 1);
    assert.ok(script.similarity('return foo(a, b);', 'return bar(a, b);') > 0.6);
    assert.ok(script.similarity('alpha bravo charlie', 'zulu yankee xray') < 0.1, 'unrelated text shares almost nothing');
    assert.ok(script.similarity('alpha bravo charlie', 'zulu yankee xray') < 0.6, 'and never clears the rewrite bar');
    assert.strictEqual(script.similarity('', 'anything'), 0, 'nothing is not a rewrite of something');

    const s = script.build('- a\n- b\n- c\n', '- a\n- x\n- c\n');
    const changed = s.rows.filter((r) => r.kind === 'removed' || r.kind === 'added');
    assert.ok(changed.every((r) => !r.rewrite), 'two characters are not enough evidence');
  });
};
