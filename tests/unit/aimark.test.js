'use strict';

/** NO AI SIGNS THE PERSON'S WORK (src/aimark.js): a commit that credits one does not run. */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { test } = require('../helpers');
const mark = require('../../src/aimark');
const tools = require('../../src/tools');
const { Session } = require('../../src/session');
const { Checkpoints } = require('../../src/checkpoint');

const TRAILER = 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>';

module.exports = async function () {
  await test('AIMARK: the credit lines are found, in every command that writes a message', () => {
    for (const c of [
      `git commit -m "fix" -m "${TRAILER}"`,
      `git -C ../x commit -F - <<'EOF'\nfix\n\n${TRAILER}\nEOF`,
      `git -c user.name=a commit --amend -m "x\n\n${TRAILER}"`,
      'git commit -m "x" -m "Generated with [Claude Code](https://claude.com/claude-code)"',
      'gh pr create --title x --body "Generated with Claude Code"',
      'git commit -m "x\n\nClaude-Session: https://claude.ai/code/session_1"',
    ]) assert.ok(mark.inCommand(c), c);
  });

  await test('AIMARK: people, ordinary words and reading the history are left alone', () => {
    for (const c of [
      'git commit -m "Claude driver: read the limits"',
      'git commit -m "x\n\nCo-Authored-By: Claude Dupont <claude@example.fr>"',
      `git log --all --grep='${TRAILER}'`,
      `grep -rn "${TRAILER}" docs`,
      `python3 - <<'EOF'\nwrite("README.md", "no git commit with ${TRAILER}")\nEOF\necho done`,
    ]) assert.strictEqual(mark.inCommand(c), '', c);
  });

  await test('AIMARK: through the real tool, the signed commit does not run and the plain one does', async () => {
    if (process.platform === 'win32') return;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lain-aimark-'));
    try {
      const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      git('init', '-q'); git('config', 'user.name', 't'); git('config', 'user.email', 't@example.invalid');
      fs.writeFileSync(path.join(root, 'a'), 'a'); git('add', 'a');
      fs.writeFileSync(path.join(root, 'msg'), `one\n\n${TRAILER}\n`);
      const session = new Session({ cwd: root });
      const app = { session, checkpoints: new Checkpoints(session.id, root), cfg: { trustedPaths: [{ path: root, level: 'TRUSTED' }] } };
      const ctx = { app, session, cwd: root, checkpoints: app.checkpoints, turnId: 't1' };
      const sh = (command) => tools.execute('shell', { command }, ctx);
      const no = await sh('git commit -q -F msg');
      assert.ok(no.isError); assert.match(no.output, /NOT RUN: the message credits an AI/);
      assert.throws(() => git('rev-parse', '--verify', 'HEAD'), 'nothing was committed');
      const yes = await sh('git commit -q -m one');
      assert.ok(!yes.isError, yes.output); assert.strictEqual(git('log', '-1', '--format=%B').trim(), 'one');
      assert.strictEqual(mark.refuse('shell', { command: 'git commit -F msg' }, root, { aiCredit: true }), '', 'the person can allow it');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
};
