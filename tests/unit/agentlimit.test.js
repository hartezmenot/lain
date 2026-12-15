'use strict';

/**
 * SUBAGENT POLICY — `/agent off | auto | max | <n>`.
 *
 * The value is one config setting shared by the terminal and the window; the
 * number is a limit on agents running AT ONCE, and the Agent tool refuses past
 * it (or when off) with a reason the model can act on.
 */

const assert = require('assert');
const { test, tmpdir } = require('../helpers');
const agentpolicy = require('../../src/agentpolicy');
const { AgentJobs } = require('../../src/agentjob');

const out = { write() {}, on() {}, columns: 100, rows: 30, isTTY: false };

module.exports = async function () {
  const { App } = require('../../src/app');
  const app = new App({ out, interactive: false, cwd: tmpdir('agentlimit-') });
  app.cfg = { ...app.cfg, agents: undefined };

  await test('AGENT LIMIT: default auto is 3; off 0; max 16; numbers are exact; bad values are refused', () => {
    assert.deepStrictEqual(agentpolicy.of(app), { policy: 'auto', limit: 3 });
    for (const [value, policy, limit] of [['off', 'off', 0], ['auto', 'auto', 3], ['max', 'max', 16], ['2', 2, 2], ['0', 'off', 0], ['16', 16, 16]]) {
      const r = agentpolicy.set(app, value);
      assert.ok(r.ok, `${value}: ${r.why}`);
      assert.strictEqual(r.policy, policy);
      assert.strictEqual(r.limit, limit);
    }
    const before = agentpolicy.of(app);
    for (const bad of ['nope', '17', '-1', '1.5']) {
      const r = agentpolicy.set(app, bad);
      assert.strictEqual(r.ok, false, bad);
    }
    assert.deepStrictEqual(agentpolicy.of(app), before, 'a bad value changes nothing');
    agentpolicy.set(app, 'auto');
  });

  await test('AGENT LIMIT: running subagents count against the cap; other jobs do not', () => {
    const jobs = new AgentJobs();
    const fake = { cfg: app.cfg, jobs };
    for (let i = 0; i < 3; i++) {
      const j = jobs.create({ request: `a${i}`, kind: 'subagent' }); j.state = 'RUNNING';
    }
    const other = jobs.create({ request: 'bg', kind: 'process' }); other.state = 'RUNNING';
    agentpolicy.set(fake, 'auto');
    const refused = agentpolicy.gate(fake);
    assert.strictEqual(refused.ok, false);
    assert.strictEqual(refused.code, 'SUBAGENT_LIMIT');
    assert.match(refused.output, /limit is 3/);
    agentpolicy.set(fake, 'max');
    assert.strictEqual(agentpolicy.gate(fake).ok, true);
  });

  await test('AGENT LIMIT: /agent sets the policy and prints it; /agent off makes the Agent tool refuse before any work', async () => {
    const commands = require('../../src/commands');
    const writes = [];
    app.render.write = (s) => { writes.push(String(s)); return true; };
    await commands.run(app, '/agent 2');
    const text = writes.join('');
    assert.match(text, /Subagents: 2 · up to 2 at once/);
    assert.deepStrictEqual(agentpolicy.of(app), { policy: 2, limit: 2 });
    await commands.run(app, '/agent off');
    assert.strictEqual(agentpolicy.of(app).limit, 0);
    const r = await require('../../src/agentrun').run({ description: 'x', prompt: 'do it' }, { app, session: app.session });
    assert.strictEqual(r.isError, true);
    assert.match(r.output, /SUBAGENT_OFF/);
    assert.strictEqual(r.denied, true);
    agentpolicy.set(app, 'auto');
  });
};
