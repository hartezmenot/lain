'use strict';

/**
 * S12a — LAIN EFFORT WORKS LIKE PROVIDER EFFORT. A model with no native effort offers Low / High / XHigh / Max, labelled
 * LAIN effort; the choice is stored and honoured; every surface says "LAIN effort · High"; and what it changes is
 * outside the cached prefix — the system prompt and the tools array are BYTE-IDENTICAL at every level and profile,
 * proven on the wire against a local OpenAI-compatible endpoint that records each request.
 */

const assert = require('assert');
const http = require('http');
const { test, tmpdir } = require('../helpers');

/** A local OpenAI-compatible endpoint: records every request body, answers "ok". */
function fakeEndpoint() {
  const bodies = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { bodies.push(JSON.parse(raw)); } catch { bodies.push(null); }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, bodies, url: `http://127.0.0.1:${server.address().port}/v1` })));
}

module.exports = async function () {
  const { App } = require('../../src/app');
  const si = require('../../src/sessionintel');
  const sv = require('../../src/sessionviews');
  const provider = require('../../src/provider');
  const out = { write() {}, on() {}, columns: 110, rows: 30, isTTY: false };
  const savedProvider = process.env.LAIN_PROVIDER;
  delete process.env.LAIN_PROVIDER;
  const savedSave = require('../../src/config').save;
  require('../../src/config').save = () => {};

  /** model-c has no native effort; model-b has Low/Medium/High (fused upstream ids). */
  function appWith(baseUrl, extra = {}) {
    const app = new App({ out, interactive: false, cwd: tmpdir('s12e-') });
    app.cfg.connections = { 'lain:fx': { baseUrl, provider: 'openai', apiKey: 'sk-x', models: ['model-b', 'model-b-low', 'model-b-medium', 'model-b-high', 'model-c'], ...extra } };
    return app;
  }
  const pcOf = (app) => provider.resolve(sv.turnCfg(app, app.session));

  try {
    await test('S12a PICKER: a model with no native effort offers Low / High / XHigh / Max as LAIN effort, with one dim line; a native one offers its own levels', async () => {
      const app = appWith('http://127.0.0.1:9/v1');
      const r = await si.choose(app, app.session, { lane: 'coding', family: 'api:lain:fx', model: 'model-c' });
      assert.ok(r.ok, r.why);
      assert.deepStrictEqual([r.lane.efforts, r.lane.effortSource, r.lane.effortKind], [['low', 'medium', 'high', 'xhigh', 'max'], 'lain', 'LAIN effort']);
      const { effortAdapter } = require('../../src/ui/panel');
      const p = effortAdapter({ available: r.lane.efforts, current: r.lane.effective, source: r.lane.effortSource });
      assert.strictEqual(p.title, 'Effort · LAIN effort');
      assert.deepStrictEqual(p.items.filter((i) => i.selectable !== false).map((i) => i.value), ['low', 'medium', 'high', 'xhigh', 'max']);
      assert.strictEqual(p.items.filter((i) => i.selectable === false).length, 1, 'one explaining line');
      assert.strictEqual(p.items[0].tone, 'meta', 'dim');
      const b = await si.choose(app, app.session, { lane: 'coding', model: 'model-b' });
      const pb = effortAdapter({ available: b.lane.efforts, current: b.lane.effort, source: b.lane.effortSource });
      assert.strictEqual(pb.title, 'Effort · Provider effort');
      assert.deepStrictEqual(pb.items.map((i) => i.value), ['low', 'medium', 'high']);
    });

    await test('S12a STORE AND HONOUR: the choice is kept (never nulled, never refused), reaches the turn as LAIN effort, and every surface says "LAIN effort · …"', async () => {
      const app = appWith('http://127.0.0.1:9/v1');
      await si.choose(app, app.session, { lane: 'coding', family: 'api:lain:fx', model: 'model-c' });
      require('../../src/profile').set(app.session, 'NORMAL');
      let l = si.lane(app, app.session, 'coding');
      assert.deepStrictEqual([l.effort, l.effective, l.effortExplicit], [null, 'low', false], 'NORMAL: Low by default (the old Medium after the ladder shift)');
      assert.strictEqual(pcOf(app).lainEffort, 'low');
      const r = await si.choose(app, app.session, { lane: 'coding', effort: 'max' });
      assert.ok(r.ok, r.why);
      l = si.lane(app, app.session, 'coding');
      assert.deepStrictEqual([l.effort, l.effective, l.effortExplicit], ['max', 'max', true]);
      assert.strictEqual(pcOf(app).lainEffort, 'max');
      assert.ok(!pcOf(app).reasoningEffort && !pcOf(app).effortWire, 'never a provider field');
      assert.strictEqual(si.effortText(l), 'LAIN effort · Max');
      assert.match(l.display.text, /· LAIN effort · Max$/, 'the route line');
      const facts = require('../../src/sessionfacts').facts(app).coding;
      assert.strictEqual(facts.effort, 'LAIN effort · Max', 'the status rows (CLI, window, Telegram) read the same fact');
      const tg = await require('../../src/remotecontrols').run(app, '/effort', { surface: 'telegram' });
      assert.match(tg.text, /^Effort: LAIN effort · Max/);
      const bad = await si.choose(app, app.session, { lane: 'coding', effort: 'minimal' });
      assert.strictEqual(bad.ok, false, 'a level LAIN effort does not have is refused with the five it has');
      assert.match(bad.why, /Low, Medium, High, XHigh, Max|offers Low, Medium, High, XHigh, Max/);
      const rx = await si.choose(app, app.session, { lane: 'coding', effort: 'xhigh' });
      assert.ok(rx.ok, rx.why);
      assert.strictEqual(pcOf(app).lainEffort, 'xhigh', 'XHigh is a real LAIN level and reaches the request');
    });

    await test('S12a FAST/ECO: Low (the old Medium) is the default LAIN effort in every profile since the ladder shift; an explicit choice wins and is shown as chosen', async () => {
      const app = appWith('http://127.0.0.1:9/v1');
      await si.choose(app, app.session, { lane: 'coding', family: 'api:lain:fx', model: 'model-c' });
      for (const [p, why] of [['FAST', 'Default'], ['ECO', 'Default'], ['NORMAL', 'Default']]) {
        require('../../src/profile').set(app.session, p);
        const l = si.lane(app, app.session, 'coding');
        assert.deepStrictEqual([l.effective, l.effortDefaultWhy], ['low', why], p);
        assert.strictEqual(si.effortText(l), `LAIN effort · Low · ${why}`);
        assert.strictEqual(pcOf(app).lainEffort, 'low', `${p} sends Low`);
        assert.strictEqual(require('../../src/sessionviews').turnCfg(app, app.session).effortDefault, p === 'NORMAL' ? undefined : 'low', `${p}: efficiency profiles default the runtime variant to low (quality-per-1k)`);
      }
      await si.choose(app, app.session, { lane: 'coding', effort: 'high' });
      const l = si.lane(app, app.session, 'coding');
      assert.deepStrictEqual([l.effective, l.effortExplicit, l.effortDefaultWhy], ['high', true, ''], 'explicit High wins in Eco');
      assert.strictEqual(si.effortText(l), 'LAIN effort · High');
      assert.strictEqual(pcOf(app).lainEffort, 'high');
    });

    await test('LAIN DEFAULT: Low for every model, Q2 included, in every profile; an explicit choice wins', () => {
      const ec = require('../../src/fabric/effortcaps');
      const plan = (cfg) => ec.planFor({ conn: { runtime: 'strata', models: [{ id: 'strata/qwen4-q2', efforts: [] }] }, route: { model: 'strata/qwen4-q2', upstreamId: 'strata/qwen4-q2' }, cfg });
      for (const executionProfile of ['NORMAL', 'FAST', 'ECO']) assert.deepStrictEqual([plan({ executionProfile }).lainEffort, plan({ executionProfile }).explicit], ['low', false], executionProfile);
      assert.deepStrictEqual([plan({ effort: 'medium' }).lainEffort, plan({ effort: 'medium' }).explicit], ['medium', true]);
    });

    await test('S12a RESUME: the chosen LAIN effort survives a session save and resume', async () => {
      const app = appWith('http://127.0.0.1:9/v1');
      await si.choose(app, app.session, { lane: 'coding', family: 'api:lain:fx', model: 'model-c' });
      await si.choose(app, app.session, { lane: 'coding', effort: 'low' });
      app.session.save();
      const { Session } = require('../../src/session');
      const back = Session.resume(app.session.id);
      const app2 = appWith('http://127.0.0.1:9/v1');
      app2.session = back;
      const l = si.lane(app2, back, 'coding');
      assert.deepStrictEqual([l.model, l.effort, l.effortSource], ['model-c', 'low', 'lain']);
      assert.strictEqual(pcOf(app2).lainEffort, 'low');
    });

    await test('S12a KNOBS (shifted ladder): Low the standard resting rung; Medium the profile unchanged; High 3-wide · wider · later; XHigh 4 · widest-but-one; Max 6 · double output · latest compaction, most aggressive', () => {
      const pr = require('../../src/profile');
      assert.deepStrictEqual(['low', 'medium', 'high', 'xhigh', 'max'].map((e) => pr.concurrency('NORMAL', e)), [2, 2, 3, 4, 6]);
      assert.deepStrictEqual(['low', 'medium', 'high', 'xhigh', 'max'].map((e) => pr.concurrency('FAST', e)), [4, 4, 3, 4, 6], 'Low/Medium follow the profile concurrency; new Max exceeds the old Max (4)');
      const out = ['low', 'medium', 'high', 'xhigh', 'max'].map((e) => pr.outputScale('NORMAL', e));
      assert.ok(out[0] < out[1] && out[1] < out[2] && out[2] < out[3] && out[3] < out[4], JSON.stringify(out));
      const at = ['low', 'medium', 'high', 'xhigh', 'max'].map((e) => pr.compactAt('NORMAL', e));
      assert.ok(at[0] < at[1] && at[1] < at[2] && at[2] < at[3] && at[3] < at[4], JSON.stringify(at));
      assert.strictEqual(pr.compactAt('NORMAL', null), pr.compactAt('NORMAL'), 'no LAIN effort: the profile alone');
      const tb = require('../../src/toolbudget');
      const huge = { output: 'x'.repeat(200000) };
      const len = (e) => tb.bound('read_file', {}, huge, { cfg: { lainEffort: e } }).length;
      assert.ok(len('low') < len('medium') && len('medium') < len('high') && len('high') < len('xhigh') && len('xhigh') < len('max'), `${len('low')} < ${len('medium')} < ${len('high')} < ${len('xhigh')} < ${len('max')}`);
      const sp = require('../../src/simpleprompt');
      const line = (e, k) => sp.effortLine(e, k);
      assert.match(line('low'), /^Effort: low\..*requirement/, 'Low: requirements first');
      assert.match(line('medium'), /^Effort: medium\..*whole module/, 'Medium: module sweep');
      assert.match(line('high'), /^Effort: high\..*every caller.*guardrail.*Never drop a stated requirement/s, 'High: callers + guardrail');
      assert.match(line('xhigh'), /^Effort: xhigh\..*adversarial review/, 'XHigh: second adversarial review');
      assert.match(line('max'), /^Effort: max\..*adversarially verified/, 'Max: complete, polished, adversarially verified');
      for (const e of ['low', 'medium', 'high', 'xhigh', 'max']) {
        for (const k of Object.keys(sp.ROUTE)) assert.ok(line(e).includes(sp.ROUTE[k]), `${e}: unknown kind sends the whole table (${k})`);
        assert.match(line(e), /run_background/, `${e}: longer checks launch in the background`);
        assert.match(line(e), /collect/, `${e}: collected before claimed`);
        assert.match(line(e), /STOP when "Done when" is true/, `${e}: stop rule`);
      }
      // SHORT ROUTES up to XHigh (Q2 rounds 3 and 4: same checks, fewer tokens); Max keeps depth + the full route.
      for (const k of ['bugfix', 'implement', 'project', 'sweep']) {
        assert.strictEqual(line('low', k), sp.shortRoute(k, 'low'), `${k}: Low is the short route alone`);
        assert.ok(line('medium', k).startsWith(sp.shortRoute(k, 'medium')) && /compare the change once with every stated requirement/.test(line('medium', k)), `${k}: Medium adds one check against the request`);
        for (const e of ['high', 'xhigh']) assert.ok(line(e, k).startsWith(sp.shortRoute(k, 'medium')) && /follow every caller and data path/.test(line(e, k)), `${e} ${k}: the short route with a deeper decision`);
        assert.match(line('high', k), /compare the change once/, `${k}: High checks against the request`);
        assert.match(line('xhigh', k), /review once/, `${k}: XHigh reviews once`);
        assert.ok(line('max', k).startsWith('Effort: max.') && line('max', k).includes(sp.ROUTE[k]), `max ${k}: full route`);
      }
      assert.match(line('low', 'bugfix'), /proves the fix itself/);
      assert.match(line('low', 'implement'), /\*\.test\.js file/);
    });

    await test('RULES TABLE: only the matching route row is sent; the kind is read from the request, and "continue" inherits it', () => {
      const sp = require('../../src/simpleprompt');
      const cases = {
        'fix the timer that keeps moving after done': 'bugfix',
        'the settings button does not open the page': 'bugfix',
        'implement a calculator module': 'implement',
        'add a /rewind command': 'implement',
        'refactor the compactor': 'refactor',
        'strip the rewind feature': 'strip',
        'remove the old login panel': 'strip',
        'rename foo everywhere': 'sweep',
        'create a new cli from scratch': 'project',
        'hello there': '',
      };
      for (const [t, k] of Object.entries(cases)) assert.strictEqual(sp.taskKind(t), k, t);
      const one = sp.effortLine('max', 'bugfix');
      assert.ok(one.includes(sp.ROUTE.bugfix));
      for (const k of Object.keys(sp.ROUTE).filter((x) => x !== 'bugfix')) assert.ok(!one.includes(sp.ROUTE[k]), `no ${k} row`);
      assert.ok(one.length < sp.effortLine('max').length * 0.6, 'one row is much shorter than the table');
      const session = { messages: [{ role: 'user', content: 'strip the rewind feature' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: [{ type: 'tool_result', content: 'x' }] }, { role: 'user', content: 'continue' }] };
      assert.strictEqual(sp.taskKind(session), 'strip', 'continue inherits the last named kind; tool results are skipped');
      assert.strictEqual(sp.effortLine('turbo', 'bugfix'), '', 'unknown effort: nothing');
      assert.ok(sp.routeLine('strip').startsWith(sp.ROUTE.strip) && !/Effort:/.test(sp.routeLine('strip')), 'no LAIN effort: the route alone, no effort prose');
      assert.strictEqual(sp.routeLine(''), '', 'no kind and no effort: nothing added');
      for (const k of ['implement', 'project', 'sweep']) assert.strictEqual(sp.routeLine(k, 'low'), sp.routeLine(k, 'medium'), `${k}: a provider's Low works the way its Medium does`);
      assert.ok(sp.routeLine('bugfix', 'low').length < sp.routeLine('bugfix', 'medium').length, 'a bug fix at Low has its own shorter route');
      assert.ok(sp.routeLine('implement', 'high').startsWith(sp.ROUTE.implement), 'High keeps the full route');
    });

    await test('S12a MAXTOKENS: a discovered local window earns ctx/4 completion budget, not flat 4096; no window keeps 4096', () => {
      const provider = require('../../src/provider');
      const resolveWith = (ctx) => provider.resolve({ connections: { x: { provider: 'openai', baseUrl: 'http://127.0.0.1:9/v1', models: [{ id: 'm', ctx }] } }, model: 'm', connection: 'x' });
      assert.strictEqual(resolveWith(32768).maxTokens, 8192);
      assert.strictEqual(resolveWith(128000).maxTokens, 16384);
      assert.strictEqual(resolveWith(8000).maxTokens, 4096);
      const noCtx = provider.resolve({ connections: { x: { provider: 'openai', baseUrl: 'http://127.0.0.1:9/v1', models: ['m'] } }, model: 'm', connection: 'x' });
      assert.strictEqual(noCtx.maxTokens, 4096, 'no discovered window keeps the old default');
    });

    await test('S12a LEAN ROLLOUT: High and XHigh advertise the lean core loadout; Low/Medium/Max advertise all; dispatch unchanged', () => {
      const app = appWith('http://127.0.0.1:9/v1');
      const reg = require('../../src/tools');
      const names = (e) => reg.schemas(app, { turn: true, session: app.session, lainEffort: e }).map((s) => s.name);
      const full = names('low');
      for (const e of ['high', 'xhigh']) {
        const lean = names(e);
        assert.ok(lean.length < full.length, `${e} ${lean.length} < full ${full.length}`);
        for (const n of lean) assert.ok(full.includes(n), `${n} is a subset of the full set`);
        for (const n of ['read_file', 'grep', 'edit_file', 'write_file', 'shell', 'todo_write', 'call_tool']) assert.ok(lean.includes(n), `${n} kept at ${e}`);
        for (const n of ['Agent', 'web_fetch', 'memory']) assert.ok(!lean.includes(n), `${n} hidden at ${e}`);
      }
      assert.deepStrictEqual(names('medium'), full);
      assert.deepStrictEqual(names('max'), full);
      assert.ok(reg.has('Agent', app), 'hidden tools remain dispatchable — advertisement only');
    });

    await test('S12a WIRE: tools + system are byte-identical across Low/Medium/High/XHigh/Max and every profile; the tail line is at the end; lainEffort is traced', async () => {
      const ep = await fakeEndpoint();
      const reqtrace = require('../../src/reqtrace');
      try {
        const app = appWith(ep.url);
        await si.choose(app, app.session, { lane: 'coding', family: 'api:lain:fx', model: 'model-c' });
        const seen = [];
        for (const prof of ['NORMAL', 'FAST', 'ECO']) {
          for (const e of ['low', 'medium', 'high', 'xhigh', 'max']) {
            require('../../src/profile').set(app.session, prof);
            await si.choose(app, app.session, { lane: 'coding', effort: e });
            const n = ep.bodies.length;
            const { runTurn } = require('../../src/turn');
            const opts = require('../../src/jobrunner').turnOptions(app, { session: app.session });
            for await (const ev of runTurn(app.session, `say ok (${prof} ${e})`, opts)) { if (ev && ev.type === 'done') break; }
            const body = ep.bodies[n];
            assert.ok(body, `a request went out for ${prof}/${e}`);
            const sys = body.messages.find((m) => m.role === 'system');
            seen.push({ prof, e, tools: JSON.stringify(body.tools), system: JSON.stringify(sys), tail: JSON.stringify(body.messages.slice(-2)), body });
            const tr = reqtrace.last();
            assert.strictEqual(tr && tr.lainEffort, e, `reqtrace records lainEffort ${e}`);
            seen[seen.length - 1].trace = { systemChars: tr.systemChars, toolSchemaChars: tr.toolSchemaChars, toolCount: tr.toolCount };
          }
        }
        for (const s of seen) {
          const base = seen.find((x) => x.e === s.e);
          assert.strictEqual(s.tools, base.tools, `tools differ at ${s.prof}/${s.e} (identical across profiles within an effort)`);
          assert.strictEqual(s.system, seen[0].system, `system differs at ${s.prof}/${s.e}`);
          assert.ok(!('reasoning_effort' in s.body) && !('enable_thinking' in s.body) && !('thinking' in s.body), 'nothing undeclared on the wire');
        }
        const toolsOf = (e) => seen.find((s) => s.prof === 'NORMAL' && s.e === e).tools;
        assert.ok(JSON.parse(toolsOf('xhigh')).length < JSON.parse(toolsOf('low')).length, 'Phase 1 rollout: XHigh advertises the lean core loadout');
        assert.ok(JSON.parse(toolsOf('high')).length < JSON.parse(toolsOf('low')).length, 'Phase 1 rollout: High advertises the lean core loadout (rolled down after XHigh improved)');
        assert.ok(toolsOf('xhigh').length < toolsOf('low').length, `XHigh lean wire ${toolsOf('xhigh').length}B < full ${toolsOf('low').length}B`);
        assert.ok(toolsOf('high').length < toolsOf('low').length, `High lean wire ${toolsOf('high').length}B < full ${toolsOf('low').length}B`);
        const tailOf = (e) => seen.find((s) => s.prof === 'NORMAL' && s.e === e).tail;
        const sp = require('../../src/simpleprompt');
        for (const e of ['low', 'medium', 'high', 'xhigh', 'max']) assert.ok(tailOf(e).includes(JSON.stringify(sp.effortLine(e)).slice(1, -1)), `${e}: the tail carries the effort contract ("say ok" has no kind, so the whole table)`);
        assert.doesNotMatch(seen[0].system, /Effort: (low|max)/, 'never in the cached prefix');
        process.stdout.write(`      tools ${seen[0].tools.length} B · system ${seen[0].system.length} B — identical across 9 (profile × LAIN effort) requests; reqtrace systemChars ${seen[0].trace.systemChars} · toolSchemaChars ${seen[0].trace.toolSchemaChars} · ${seen[0].trace.toolCount} tools\n`);
        assert.ok(seen.every((x) => { const b = seen.find((y) => y.e === x.e); return x.trace.systemChars === seen[0].trace.systemChars && x.trace.toolSchemaChars === b.trace.toolSchemaChars; }), 'the trace agrees (systemChars identical; toolSchemaChars per effort — lean at XHigh)');
      } finally { ep.server.close(); }
    });

    await test('S12a THINKING SWITCH: only where declared — on at every current rung (the old Low off-rung was removed); nothing without a declaration', async () => {
      const caps = require('../../src/fabric/effortcaps');
      assert.strictEqual(caps.thinkingSwitch({ conn: { baseUrl: 'https://api.z.ai/api/paas/v4', provider: 'zai' }, upstreamId: 'glm-4.7' }), 'thinking.type');
      assert.strictEqual(caps.thinkingSwitch({ conn: { baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' }, upstreamId: 'qwen3-32b' }), 'enable_thinking');
      assert.strictEqual(caps.thinkingSwitch({ conn: { baseUrl: 'https://api.example.test/v1' }, upstreamId: 'qwen3-32b' }), null, 'not guessed from a name alone');
      assert.strictEqual(caps.thinkingSwitch({ conn: { thinkingSwitch: 'none', baseUrl: 'https://api.z.ai/api/paas/v4' }, upstreamId: 'glm-4.7' }), null, 'a connection can say it has none');
      const ep = await fakeEndpoint();
      try {
        for (const [sw, e, want] of [['enable_thinking', 'low', { enable_thinking: true }], ['enable_thinking', 'max', { enable_thinking: true }], ['thinking.type', 'low', { thinking: { type: 'enabled' } }], ['thinking.type', 'high', { thinking: { type: 'enabled' } }]]) {
          const app = appWith(ep.url, { thinkingSwitch: sw });
          await si.choose(app, app.session, { lane: 'coding', family: 'api:lain:fx', model: 'model-c', effort: e });
          const pc = pcOf(app);
          assert.strictEqual(pc.thinkingSwitch, sw);
          const n = ep.bodies.length;
          for await (const ev of provider.chat(pc, [{ role: 'user', content: 'hi' }], {})) { if (!ev) break; }
          const body = ep.bodies[n];
          for (const [k, v] of Object.entries(want)) assert.deepStrictEqual(body[k], v, `${sw} at ${e}`);
        }
      } finally { ep.server.close(); }
    });

    await test('S12a HARNESS DATA: the window\'s lane carries the source, the levels and the level in force', async () => {
      const app = appWith('http://127.0.0.1:9/v1');
      await si.choose(app, app.session, { lane: 'coding', family: 'api:lain:fx', model: 'model-c' });
      require('../../src/profile').set(app.session, 'FAST');
      const st = await require('../../src/harnessapp/state').read(app);
      const c = st.models.coding;
      assert.deepStrictEqual([c.efforts, c.effortSource, c.effective, c.effectiveLabel, c.effortDefaultWhy], [['low', 'medium', 'high', 'xhigh', 'max'], 'lain', 'low', 'Low', 'Default']);
      const r = await require('../../src/harnessapp/routes').ROUTES['POST /api/intel/effort'](app, { lane: 'coding', effort: 'max' });
      assert.strictEqual(r.code, 200, JSON.stringify(r.body));
      const c2 = (await require('../../src/harnessapp/state').read(app)).models.coding;
      assert.deepStrictEqual([c2.effective, c2.effortExplicit, c2.effortDefaultWhy], ['max', true, '']);
    });
  } finally {
    require('../../src/config').save = savedSave;
    if (savedProvider !== undefined) process.env.LAIN_PROVIDER = savedProvider;
  }
};
