'use strict';

/**
 * GIT STATE IN THE PROMPT — gitsnapshot.js, the section GAP-MATRIX row 24
 * exists to close.
 *
 * ------------------------------------------------------------------------
 * THE THREE INVARIANTS THIS FILE HOLDS, which are the ones the change was
 * designed around rather than properties that happened to be true:
 *
 *   1. THE SECTION RIDES THE VOLATILE TAIL, never the stable prefix.
 *      Working-tree state is the definition of volatile: one write to disk
 *      changes it. If it ever reached the stable half, a session that touched
 *      any file would re-price its entire conversation on the next request —
 *      exactly the defect the stable/live split exists to prevent, recreated by
 *      the feature meant to add information. The assertion is on the seam where
 *      the split actually happens (simpleprompt.of), not on the renderer alone:
 *      the git section joins `live` in simpleprompt.of, after the stable half is
 *      cached, and turn.js sends that live tail as a user message.
 *
 *   2. SILENCE IS THE CORRECT ANSWER FOR MORE CASES THAN NOISE IS.
 *      A clean tree, a project with no .git, a review that failed, a
 *      measurement that has not landed yet, and a review with no files all
 *      render an empty string. None of those teaches the model anything, and a
 *      wrong one would — so say() is pinned to '' for each.
 *
 *   3. THE COUNTS, NOT THE DIFF. gitsense.review's own contract: reading diff
 *      content into context is the expensive thing a per-file number avoids.
 *      The section renders files and +added/-removed rows plus a bounded set
 *      of shape observations; anything that would require diff content is
 *      deliberately absent.
 *
 * ------------------------------------------------------------------------
 * HOW THESE TESTS AVOID DEPENDING ON A REAL GIT. The say()/reset() tests are
 * pure: they pass hand-shaped review results, the same shape
 * gitsense.review returns, so no repository, no config, no subprocess. The
 * prefetch()/touched() tests need a directory but no .git — the interesting
 * behaviours there are storage, silence-on-failure and the ledger read, all
 * of which happen before or instead of a successful git call.
 *
 * THE SEAM TESTS check WHERE a non-empty section lands. The first measures one
 * real, tiny temporary repository end to end; the submit test stubs the
 * measurement and the provider, because the subject there is ordering — one
 * measurement per turn, completed before the first request — not git itself.
 *
 * semantic.test.js already covers gitsense.review against real repositories;
 * that is not duplicated here.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');

const gitsnapshot = require('../../src/gitsnapshot');

/**
 * A gitsense.review-shaped result. review() adds `added`/`removed`/`rewrite`/
 * `generated`/`untracked`/`deleted` on top of status(); the section reads only
 * those, so a literal here is the whole contract.
 */
function review(files, extra = {}) {
  return {
    ok: true,
    files,
    totalLines: files.reduce((n, f) => n + (f.added || 0) + (f.removed || 0), 0),
    huge: false,
    // `unexpected` defaults false here and is planted per-file where a test is
    // about it; gitsense.review sets it from the normalized expected list.
    ...extra,
  };
}

/** One modified file row, minimally. */
function mod(file, added = 3, removed = 1, more = {}) {
  return { file, added, removed, untracked: false, deleted: false, ...more };
}

/** An app-shaped object — the only fields gitsnapshot touches. */
function appLike(extra = {}) {
  return {
    session: { cwd: process.cwd() },
    _gitSnapshot: null,
    ...extra,
  };
}

module.exports = async function () {
  // ---- WHAT THE SECTION SAYS ----------------------------------------------

  await test('GIT-PROMPT: a dirty tree renders its files with per-file counts', () => {
    const text = gitsnapshot.say(review([mod('src/app.js', 12, 4), mod('src/gate.js', 1, 0)]));
    assert.match(text, /src\/app\.js  \+12 -4/, 'each file with its own counts');
    assert.match(text, /src\/gate\.js  \+1 -0/);
    // NUMBERS, NOT CONTENT: nothing that would require reading the diff.
    assert.ok(!text.includes('++'), 'no diff hunk content may ride this section');
  });

  await test('GIT-PROMPT: untracked and deleted files are named by group', () => {
    const text = gitsnapshot.say(review([
      mod('tracked.js', 1, 1),
      { file: 'notes.md', added: 0, removed: 0, untracked: true, deleted: false },
      { file: 'gone.js', added: 0, removed: 0, untracked: false, deleted: true },
    ]));
    assert.match(text, /untracked: notes\.md/);
    assert.match(text, /deleted: gone\.js/);
    // A 0/0 untracked row is real information, not noise: a file on disk that
    // the last commit never saw is exactly what the model should know about.
    assert.ok(!/gone\.js  \+0 -0/.test(text), 'deleted files are grouped, not rowed as diffs');
  });

  await test('GIT-PROMPT: the shape observations attach reasoning, never a verdict', () => {
    const text = gitsnapshot.say(review([mod('a.js', 2000, 1990)], { huge: true, totalLines: 3990 }));
    assert.match(text, /Worth knowing:/);
    assert.match(text, /the change set is 3990 lines/, 'a huge set says its size');
    assert.match(text, /most of this was not asked for/, 'as a conditional observation');
    assert.ok(!/error/i.test(text.split('Worth knowing:')[1]), 'no observation is phrased as an error');
  });

  await test('GIT-PROMPT: files this session never wrote are called out — with the innocent reading', () => {
    // The `unexpected` flag is GITSENSE's judgement, made under the one
    // normalization rule that compares ledger paths to git names. say() renders
    // it; it does not re-derive it — an earlier version re-derived from a
    // second copy of the expected list and, comparing absolute against
    // relative, flagged EVERY modified file. The renderer-level contract is
    // that flag placement, so the flag is planted directly.
    const text = gitsnapshot.say(review([
      mod('mine.js', 2, 0),
      mod('theirs.js', 5, 0, { unexpected: true }),
    ]));
    assert.match(text, /theirs\.js/, 'the unexpected file is named');
    assert.match(text, /never wrote/, 'the observation is about provenance');
    assert.match(text, /dirty before/, 'and carries the explanation that keeps it from being an accusation');
    // mine.js still renders as an ordinary row — every modified file does — but
    // it must not appear as a FINDING. The notes section is where findings live,
    // so that is the scope of the assertion; checking the whole text would fail
    // on the row and prove nothing.
    const notes = text.split('Worth knowing:')[1] || '';
    assert.ok(!notes.includes('mine.js'), 'the file the session did write is not a finding');
    assert.match(text, /mine\.js  \+2 -0/, 'it is present as an ordinary row');
  });

  await test('GIT-PROMPT: a huge change set and whole-file rewrites both get their note', () => {
    // They advise DIFFERENT responses — scope (was the task small?) and edit
    // method (was a file written back whole?) — so one must not suppress the
    // other. An earlier version dropped the rewrite note whenever the huge
    // note fired.
    const text = gitsnapshot.say(review([
      mod('r1.js', 300, 300, { rewrite: true }),
    ], { huge: true, totalLines: 600 }));
    assert.match(text, /the change set is 600 lines/);
    assert.match(text, /whole-file rewrites: r1\.js/);
  });

  await test('GIT-PROMPT: the listing is a briefing — 12 rows, then a count', () => {
    const many = Array.from({ length: 20 }, (_, i) => mod(`f${i}.js`, 1, 1));
    const text = gitsnapshot.say(review(many));
    assert.strictEqual(gitsnapshot.MAX_FILES, 12, 'the cap the test is written against');
    const rows = text.split('\n').filter((l) => /^  f\d+\.js/.test(l));
    assert.strictEqual(rows.length, gitsnapshot.MAX_FILES, 'the listed rows are capped');
    assert.match(text, /\(\+8 more\)/, 'and the rest are counted, not hidden');
  });

  // ---- WHAT THE SECTION STAYS SILENT ABOUT --------------------------------

  await test('GIT-PROMPT: silence for a clean tree, no review, or a failed one', () => {
    assert.strictEqual(gitsnapshot.say(null), '', 'no measurement yet');
    assert.strictEqual(gitsnapshot.say(undefined), '', 'never measured');
    assert.strictEqual(gitsnapshot.say({ ok: false, error: 'not a git repository' }), '', 'a failed review');
    assert.strictEqual(gitsnapshot.say(review([])), '', 'a clean tree');
    assert.strictEqual(
      gitsnapshot.say({ ok: true, files: null }),
      '',
      'a malformed review is silence, not a crash',
    );
  });

  // ---- THE BACKGROUND REFRESH ---------------------------------------------

  await test('GIT-PROMPT: prefetch stores the review for the synchronous reader, or nothing', async () => {
    const dir = tmpdir('gitsnap-');
    const a = appLike({ session: { cwd: dir } });
    // No .git here — the real gitsense.review path, exercising silence-on-failure
    // end to end rather than by stubbing the module.
    const before = a._gitSnapshot;
    const p = gitsnapshot.prefetch(a, []);
    assert.ok(p instanceof Promise, 'the caller gets a promise it may ignore');
    await p;
    // Either a failed review ({ok:false}) or null — never a throw, and never a
    // stale value presented as fresh. The next say() from it must be silence.
    assert.ok(a._gitSnapshot === null || a._gitSnapshot.ok === false,
      `expected silence-shaped storage, got ${JSON.stringify(a._gitSnapshot).slice(0, 120)}`);
    assert.strictEqual(gitsnapshot.say(a._gitSnapshot), '');
    assert.strictEqual(before, null, 'and the field started empty');
  });

  await test('GIT-PROMPT: a new prefetch withdraws the previous turn\'s snapshot before the request is assembled', () => {
    // Live, 2026-09-18: the follow-up turn's context read "untracked: …manifest"
    // — turn 1's snapshot — while src/pricing.js and src/regions.js were
    // modified. The tail is built before the new measurement resolves.
    const a = appLike({ session: { cwd: tmpdir('gitsnap-stale-') } });
    a._gitSnapshot = { ok: true, files: [{ file: 'OLD.txt', untracked: true, added: 0, removed: 0 }] };
    gitsnapshot.prefetch(a, []);
    assert.strictEqual(a._gitSnapshot, null, 'synchronously, before any await');
    assert.strictEqual(gitsnapshot.say(a._gitSnapshot), '', 'so a request built now says nothing rather than something stale');
  });

  await test('GIT-PROMPT: prefetch with no app or no cwd resolves null and touches nothing', async () => {
    const nothing = await gitsnapshot.prefetch(null, []);
    assert.strictEqual(nothing, null);
    const a = { session: null, _gitSnapshot: 'STALE' };
    const r = await gitsnapshot.prefetch(a, []);
    assert.strictEqual(r, null);
    assert.strictEqual(a._gitSnapshot, 'STALE', 'a session-less app keeps whatever it had');
  });

  await test('GIT-PROMPT: reset forgets the measurement — adopt calls it for a new tree', () => {
    const a = appLike({ _gitSnapshot: review([mod('x.js')]) });
    gitsnapshot.reset(a);
    assert.strictEqual(a._gitSnapshot, null);
    assert.strictEqual(gitsnapshot.say(a._gitSnapshot), '', 'and the section is gone with it');
    gitsnapshot.reset(null); // never throws
  });

  // ---- THE EXPECTED LIST, FROM THE CHECKPOINT LEDGER -----------------------

  await test('GIT-PROMPT: touched reads the checkpoint ledger, the one source /changes knows', () => {
    const dir = tmpdir('gitsnap-');
    const real = require('../../src/ui/panes').changedFiles;
    let asked = null;
    // ONE SOURCE, NOT A SECOND IDEA: the assertion is on the arguments, which
    // is where a second idea of "what LAIN wrote" would have to diverge.
    require('../../src/ui/panes').changedFiles = (o) => {
      asked = o;
      return [{ path: path.join(dir, 'written.js') }];
    };
    let paths;
    try {
      paths = gitsnapshot.touched({ checkpoints: 'LEDGER', session: { cwd: dir } });
    } finally {
      require('../../src/ui/panes').changedFiles = real;
    }
    assert.deepStrictEqual(paths, [path.join(dir, 'written.js')]);
    assert.strictEqual(asked.checkpoints, 'LEDGER', 'the ledger itself is what is asked');
    assert.strictEqual(asked.cwd, dir);
  });

  await test('GIT-PROMPT: the ledger list reaches GITSENSE, which owns the path normalization', async () => {
    // The absolute-vs-relative comparison that decides "did this session write
    // this file" lives in ONE place — gitsense.review's expected handling. What
    // must hold at THIS seam is only that prefetch hands the ledger's paths to
    // it untransformed: any filtering or re-mapping here would be the second
    // idea, and the bug this file exists to prevent came from exactly that.
    //
    // THE PATCH IS HELD ACROSS THE AWAIT, deliberately. prefetch calls review
    // inside a `.then` — a microtask that runs after prefetch returns. A patch
    // restored in a synchronous `finally` would be gone before the call it
    // exists to observe, and the assertion would read null on a correct
    // implementation.
    const dir = tmpdir('gitsnap-');
    const realReview = require('../../src/gitsense').review;
    let sawExpected = null;
    require('../../src/gitsense').review = (cwd, o) => {
      sawExpected = { cwd, expected: (o && o.expected) || [] };
      return Promise.resolve({ ok: false, error: 'stubbed: this test observes the arguments, not the tree' });
    };
    const a = appLike({ session: { cwd: dir } });
    try {
      await gitsnapshot.prefetch(a, [path.join(dir, 'led.js')]);
    } finally {
      require('../../src/gitsense').review = realReview;
    }
    assert.deepStrictEqual(sawExpected.expected, [path.join(dir, 'led.js')],
      'the ledger paths pass through untouched — gitsense normalizes, nothing else');
    assert.strictEqual(sawExpected.cwd, dir);
  });

  await test('GIT-PROMPT: a ledger that cannot be read is an empty list, not a crash', () => {
    const paths = gitsnapshot.touched(null);
    assert.deepStrictEqual(paths, []);
    const thrown = gitsnapshot.touched({ checkpoints: { smell: undefined } });
    assert.deepStrictEqual(thrown, []);
  });

  // ---- THE SEAM: WHERE THE SECTION LANDS ON THE WIRE -----------------------

  await test('GIT-PROMPT: the prompt wires the section into the live tail and the stable half does not move', async () => {
    const { App } = require('../../src/app');
    const sp = require('../../src/simpleprompt');
    const dir = tmpdir('gitsnap-wire-');
    const git = (...args) => require('child_process').spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    if (!git('init', '-q').ok) return;   // no git on this machine; the renderer tests above still ran
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'LAIN Test');
    fs.writeFileSync(path.join(dir, 'base.js'), 'const a = 1;\n');
    git('add', '-A');
    if (git('commit', '-qm', 'base').status !== 0) return;

    const app = new App({ out: { write() {}, on() {}, columns: 100, rows: 30, isTTY: false }, interactive: false, cwd: dir });
    const before = sp.of(app, { session: app.session });
    fs.writeFileSync(path.join(dir, 'base.js'), 'const a = 2;\n');
    await gitsnapshot.prefetch(app, []);
    const after = sp.of(app, { session: app.session });

    assert.strictEqual(after.stable, before.stable, 'the cached prefix is byte-identical');
    assert.ok(!after.stable.includes('Working tree'), 'the heading never reaches the stable half');
    assert.match(after.live, /^# Working tree \(git\)$/m, 'the section has a heading the budgeter can name');
    assert.match(after.live, /base\.js  \+1 -1/, 'and carries this tree\'s measurement');
  });

  await test('GIT-PROMPT: a clean tree or a non-repository adds no section at all', async () => {
    const { App } = require('../../src/app');
    const sp = require('../../src/simpleprompt');
    const clean = tmpdir('gitsnap-clean-');
    const git = (...args) => require('child_process').spawnSync('git', args, { cwd: clean, encoding: 'utf8' });
    if (git('init', '-q').ok) {
      git('config', 'user.email', 'test@example.invalid');
      git('config', 'user.name', 'LAIN Test');
      fs.writeFileSync(path.join(clean, 'a.js'), 'const a = 1;\n');
      git('add', '-A');
      if (git('commit', '-qm', 'base').status === 0) {
        const app = new App({ out: { write() {}, on() {}, columns: 100, rows: 30, isTTY: false }, interactive: false, cwd: clean });
        await gitsnapshot.prefetch(app, []);
        assert.strictEqual(sp.of(app, { session: app.session }).live, '', 'a clean tree says nothing');
      }
    }
    const plain = tmpdir('gitsnap-plain-');
    const app = new App({ out: { write() {}, on() {}, columns: 100, rows: 30, isTTY: false }, interactive: false, cwd: plain });
    await gitsnapshot.prefetch(app, []);
    assert.strictEqual(sp.of(app, { session: app.session }).live, '', 'a non-repository says nothing');
  });

  await test('GIT-PROMPT: submit measures once per turn and the first request sees that turn\'s tree', async () => {
    const { App } = require('../../src/app');
    const provider = require('../../src/provider');
    const sp = require('../../src/simpleprompt');
    const real = { prefetch: gitsnapshot.prefetch, resolve: provider.resolve, hint: provider.credentialHint, chat: provider.chat };
    const dir = tmpdir('gitsnap-submit-');
    let measured = 0;
    let calls = 0;
    const wires = [];
    // A STUBBED MEASURE: the ordering is the subject here, not git itself. The
    // delay makes the await visible — a prompt built before it would carry the
    // previous turn's file (or none).
    gitsnapshot.prefetch = async (app) => {
      calls += 1;
      const n = calls;
      await new Promise((r) => setTimeout(r, 10));
      app._gitSnapshot = review([mod(`turn-${n}.js`, n, 0)]);
      measured += 1;
      return app._gitSnapshot;
    };
    provider.resolve = () => ({ protocol: 'chat', provider: 'test', connectionId: 'test', model: 'm', lainEffort: null });
    provider.credentialHint = () => null;
    provider.chat = async function* (pc, wire) { wires.push(wire); yield { type: 'text', chunk: 'ok' }; };
    try {
      const app = new App({ out: { write() {}, on() {}, columns: 100, rows: 30, isTTY: false }, interactive: false, cwd: dir });
      await app.submit('first');
      await app.submit('second');
      assert.strictEqual(calls, 2, 'one measurement per turn');
      assert.strictEqual(measured, 2, 'both measurements completed before the request');
      const liveOf = (wire) => String((wire.find((m) => m._live) || {}).content || '');
      assert.match(liveOf(wires[0]), /turn-1\.js/, 'turn one sees turn one');
      assert.match(liveOf(wires[1]), /turn-2\.js/, 'turn two sees the current measurement');
      assert.ok(!/turn-1\.js/.test(liveOf(wires[1])), 'and not the previous turn\'s');
      const sys = (wire) => String((wire.find((m) => m.role === 'system') || {}).content || '');
      assert.strictEqual(sys(wires[1]), sys(wires[0]), 'the stable prefix is byte-identical across turns');
      assert.ok(!/Working tree|turn-[12]\.js/.test(sys(wires[1])), 'the git text never enters the system prompt');
      assert.strictEqual(sp.of(app, { session: app.session }).stable, sys(wires[1]), 'simpleprompt agrees with the wire');
    } finally {
      Object.assign(gitsnapshot, { prefetch: real.prefetch });
      Object.assign(provider, { resolve: real.resolve, credentialHint: real.hint, chat: real.chat });
    }
  });
};
