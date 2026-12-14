'use strict';

/** THE ROUTE COMMANDS — which model, through which connection, at what effort, and which model reviews an investigation. */

const config = require('./config');
const catalogMod = require('./catalog');
const connectionsMod = require('./connections');

/** passed in rather than imported back. */
function register({ define, REGISTRY, C, FLASH_MS }) {
  /** Re-read what the routes serve. The implementation lives in catalog.js. */
  const refreshCatalog = (app, opts) => catalogMod.refreshAndReport(app, opts, { C });

  /** CLI-ONLY /api HAS NO DASHBOARD TO OPEN, so "keys go in the dashboard" would leave no way to add one at all.
   *  The exception is narrow on purpose: a key typed AS a command is still refused below, and a key is
   *  taken only masked, at a TTY the TUI owns, through the same addKey the dashboard calls. Without a
   *  terminal there is nothing to type into safely, so the honest answer is guidance, not a prompt
   *  that reads a pipe. */
  const sayCliOnlyApi = (app, lead) => {
    if (lead) app.render.write(C.yellow(`  ${lead}\n`));
    app.render.write(C.dim('  CLI-only mode: the Model Dashboard does not open. /api add <provider> at a terminal enters a key masked there; otherwise store it through LAIN\'s credential store outside a conversation. Nothing was stored.\n'));
  };

  /** The streams a masked prompt would use, and whether they are a terminal at all. */
  const terminalStreams = (app) => {
    const owner = app && app.input && app.input.stdin ? app.input : null;
    const input = owner ? owner.stdin : (app && app.input && typeof app.input.on === 'function' ? app.input : null);
    const output = (app.render && app.render.out) || (app.input && app.input.stdout) || null;
    const isTTY = Boolean((input && input.isTTY) || (app.input && app.input.isTTY));
    return { owner, input, output, isTTY };
  };

  /** Prompt masked, with the TUI stepped aside. The screen owns the alternate screen and the
   *  reader owns stdin's data events, so both would fight the prompt: the screen leaves (the
   *  same step-aside planmode.edit takes for $EDITOR), the reader's handler comes off, and
   *  both are restored after — raw mode included, because the reader started it. */
  const promptMaskedKey = async (app, promptText) => {
    const { owner, input, output, isTTY } = terminalStreams(app);
    if (!input || !isTTY) return { ok: false, why: 'no terminal available to enter a key' };
    const ui = app.ui && app.ui.enabled ? app.ui : null;
    const screen = ui && ui.screen ? ui.screen : null;
    let detached = false;
    try {
      if (screen && typeof screen.leave === 'function') { try { screen.leave(); } catch { /* already off it */ } }
      if (owner && typeof owner._onData === 'function' && typeof input.removeListener === 'function') {
        try { input.removeListener('data', owner._onData); detached = true; } catch { /* the prompt still owns its own listener */ }
      }
      return await require('./termkey').promptSecret(promptText, { input, output: output || undefined });
    } finally {
      if (detached) { try { input.on('data', owner._onData); } catch { /* the session is ending anyway */ } }
      if (detached && typeof input.setRawMode === 'function') { try { input.setRawMode(true); } catch { /* the reader restores on start */ } }
      if (screen && typeof screen.enter === 'function') {
        try { screen.enter(); } catch { /* restored below */ }
        try { if (ui && typeof ui.refresh === 'function') ui.refresh(); } catch { /* next frame redraws */ }
      }
    }
  };

  /** What `/api <name>` would add or re-key: an existing connection first (its own endpoint
   *  and protocol), else the named provider. A bridge is refused — it holds its own sign-in.
   *  A provider whose endpoint nobody knows is refused BEFORE any prompt, because a key
   *  typed for it could only fail validation afterwards. */
  const cliApiTarget = (app, apiMod, nameArg) => {
    const conn = nameArg ? apiMod.connectionByName(app, nameArg) : null;
    if (conn && conn.via === 'bridge') return { why: 'a bridge holds its own sign-in — re-key it in the bridge, not here' };
    const prov = nameArg ? apiMod.providerNamed(app, nameArg) : null;
    if (!conn && !prov) return null;
    const providerId = conn ? conn.provider : prov.id;
    const baseUrl = (conn && conn.baseUrl) || (prov && prov.baseUrl) || '';
    let pick = null;
    try { pick = require('./harnessapp/accountops').choices(app).find((p) => p.id === providerId) || null; } catch { pick = null; }
    if (!pick) return null;
    if (pick.needsBaseUrl && !baseUrl) {
      return { why: `${pick.label} needs its endpoint first — add the connection with a baseUrl in ~/.lain/config.json, then /api ${providerId} here` };
    }
    return {
      providerId,
      label: pick.label,
      baseUrl,
      protocol: (conn && conn.protocol) || pick.protocol || (prov && prov.protocol) || 'chat',
    };
  };

  /** Bare `/api` and `/api add` name no provider, so in the TUI the person picks one first —
   *  only among providers LAIN already knows an endpoint for, since there is nowhere in this
   *  flow to type the endpoint itself. */
  const pickApiProvider = async (app) => {
    if (!app.ui || typeof app.ui.ask !== 'function') return null;
    let choices = [];
    try { choices = require('./harnessapp/accountops').choices(app).filter((p) => !p.needsBaseUrl); } catch { return null; }
    if (!choices.length) return null;
    const { KIND, MODE } = require('./ui/panel');
    const picked = await app.ui.ask({
      title: 'Add an API key · provider',
      keepCase: true,
      kind: KIND.PROVIDER_SELECTION,
      mode: MODE.EXPANDED,
      items: choices.map((p) => ({ label: p.host ? `${p.label}   ${p.host}` : p.label, value: p.id })),
      footer: '↑↓ select · Enter confirm · Esc cancel',
    });
    if (typeof picked === 'string' && picked) return picked;
    return (picked && picked.id) || null;
  };

  /** The whole CLI-only `/api add` path. Always handled (true) in CLI-only mode: the
   *  dashboard door is shut by dashlaunch itself, so falling through to it would only
   *  print "did not open" where guidance or a masked prompt is the answer. */
  const cliOnlyApi = async (app, { args, first, sub, apiMod, dl }) => {
    if (sub === 'manage') {
      // NO DASHBOARD: the same route status the dashboard's API tab is built from, then the terminal door.
      app.render.write(C.dim('\n  API sources (terminal) — the Model Dashboard is not needed\n'));
      try { await REGISTRY.get('/provider').run(app, { args: ['status'], rest: '' }); } catch { /* status is best effort */ }
      app.render.write(C.dim('  /api add <provider> enters a key masked here; /api refresh re-reads what the routes serve.\n'));
      return true;
    }
    const canPrompt = Boolean(app.ui && app.ui.enabled && terminalStreams(app).isTTY);
    if (!canPrompt) { sayCliOnlyApi(app, 'a key can only be entered masked, at a terminal'); return true; }
    let nameArg = null;
    if (sub === 'add') nameArg = args[1] || null;
    else if (first) nameArg = first;
    let target = nameArg ? cliApiTarget(app, apiMod, nameArg) : null;
    if (nameArg && !target) { sayCliOnlyApi(app, `no provider or connection named "${nameArg}" — /api add <provider> chooses one`); return true; }
    if (target && target.why) { sayCliOnlyApi(app, target.why); return true; }
    if (!target) {
      const picked = await pickApiProvider(app);
      if (!picked) { sayCliOnlyApi(app, 'cancelled — no provider chosen. /api add <provider> chooses directly'); return true; }
      target = cliApiTarget(app, apiMod, picked);
      if (!target || target.why) { sayCliOnlyApi(app, (target && target.why) || 'that provider cannot be added here'); return true; }
    }
    const entered = await promptMaskedKey(app, `  API key for ${target.label} (hidden — Enter finishes, Ctrl+C cancels): `);
    if (!entered.ok) {
      if (entered.aborted) sayCliOnlyApi(app, 'cancelled — nothing was entered');
      else sayCliOnlyApi(app, entered.why || 'no terminal available to enter a key');
      return true;
    }
    if (!entered.secret || !entered.secret.trim()) { sayCliOnlyApi(app, 'no key entered'); return true; }
    // THE DASHBOARD'S OWN FLOW (harnessapp/accountops.addKey): validate, store under a
    // credential reference, discover models, roll back on refusal, retire the replaced
    // key, refresh the catalog. Reused, not copied — so the terminal and the window
    // cannot drift into two key policies.
    const r = await require('./harnessapp/accountops').addKey(app, {
      provider: target.providerId, key: entered.secret, baseUrl: target.baseUrl || '', protocol: target.protocol || '',
    });
    if (!r || !r.ok) { app.render.write(C.yellow(`  ${(r && r.why) || 'the key was not added'}\n`)); return true; }
    // ONLY THE SAFE COMPLETION LINE — the same words the dashboard watch prints, never the key.
    app.render.write(`  ${dl.describe({ type: 'source-added', kind: 'api', id: r.connection, name: r.label, capabilities: { models: r.models } })}\n`);
    return true;
  };
  /** `/external` IS RETIRED, AND IT IS NOT COMING BACK */

  /** ONE MODEL COMMAND, AND IT IS THE SINGULAR ONE. */
  define('/model', {
    flashMs: FLASH_MS,   // a receipt, not an inspector - see FLASH_MS
    // MACHINERY: about LAIN, not about the work. Goes to the command panel.
    surface: true,
    args: '[name|refresh|manage|default]',
    desc: 'Model picker — type to filter, Enter to use; manage is terminal-native when the IDE is off',
    run(app, ctx) { return require('./modelcommand').pickCommand(app, ctx, { C, config, refreshCatalog }); },
  });

  define('/models', {
    flashMs: FLASH_MS,   // a receipt, not an inspector - see FLASH_MS
    surface: true,
    // HIDDEN: runs when typed, offered nowhere. One name is advertised.
    hidden: true,
    args: '[name|refresh]',
    desc: 'Compatibility alias for /model',
    run(app, ctx) { return REGISTRY.get('/model').run(app, ctx); },
  });

  // ONE effort command. V1 shipped /effort AND /efforts; there is no alias here.
  define('/effort', {
    flashMs: FLASH_MS,   // a receipt, not an inspector - see FLASH_MS
    // MACHINERY: about LAIN, not about the work. Goes to the command panel.
    surface: true,
    args: '[level]',
    desc: 'Show or set the reasoning effort — the levels the lane\'s model declares',
    /** EFFORT BELONGS TO THE MODEL (Phase 8.3). */
    async run(app, { args }) {
      const si = require('./sessionintel');
      const laneName = si.currentLane(app.session);
      const lane = si.lane(app, app.session, laneName);
      const levels = lane.efforts || [];
      const labels = lane.effortLabels || [];
      const current = lane.effort || null;
      const choose = async (value) => {
        const r = await si.choose(app, app.session, { lane: laneName, effort: value });
        try { app.session.save(); } catch { /* in memory */ }
        return r;
      };
      // Bare /effort on a TTY opens the ONE interaction panel with the model's own levels.
      if (!args[0] && app.ui && app.ui.enabled && levels.length) {
        const { effortAdapter } = require('./ui/panel');
        const picked = await app.ui.ask(effortAdapter({ available: levels, current, source: lane.effortSource }));
        if (picked) args = [picked];
      }
      if (!args[0]) {
        if (!lane.effortKnown) { app.render.write(`  effort: ${current || C.dim('default')}` + C.dim('  ·  choose a model first (/model)\n')); return; }
        // ONE CONTROL, TWO HONEST MEANINGS (2026-10-02): a model with native effort gets the provider's own levels;
        // one without gets LAIN's execution depth — never presented as hidden model reasoning.
        const kind = lane.effortSource === 'lain' ? 'LAIN effort' : 'Provider effort';
        const what = lane.effortSource === 'lain' ? C.dim('  ·  this model has no native effort; LAIN sets how much context, exploration and delegation it uses') : '';
        const shown = lane.effortSource === 'lain' ? `${lane.effectiveLabel}${lane.effortDefaultWhy ? C.dim(` (${lane.effortDefaultWhy})`) : lane.effortExplicit ? '' : C.dim(' (default)')}`
          : (lane.effortLabel && lane.effortLabel !== 'Default' ? lane.effortLabel : C.dim(`Default (${(require('./profile').of(app.session, app.cfg) || 'NORMAL')})`));
        app.render.write(`  ${lane.modelLabel}\n  ${kind}: ${shown}`
          + (levels.length ? C.dim(`  ·  ${labels.join(' / ')}`) : '') + what + '\n');
        return;
      }
      const want = String(args[0]).toLowerCase();
      // `auto` / `default` is the absence of a pin: the model's own default level.
      if (want === 'auto' || want === 'default' || want === 'none') {
        const r = await choose('auto');
        if (!r.ok) { app.render.write(C.yellow(`  ${r.why}`) + '\n'); return; }
        app.render.write(C.green(`  ${r.lane.effortKind || 'effort'}: ${r.lane.effortSource === 'lain' ? r.lane.effectiveLabel : (r.lane.effortLabel || 'default')}`) + C.dim(' — the default\n'));
        return;
      }
      const r = await choose(want);
      if (!r.ok) { app.render.write(C.yellow(`  ${r.why}`) + '\n'); return; }
      app.render.write(C.green(`  ${r.lane.modelLabel} · ${r.lane.effortSource === 'lain' ? 'LAIN' : 'Provider'} effort: ${r.lane.effortLabel}`) + '\n');
    },
  });

  define('/api', {
    // AN INSPECTOR, despite also performing actions: `/api status` lists what the routes serve, which is the last thing that should vanish on a timer.
    surface: true,
    args: '[add|<provider>|<connection>|refresh [id]|status]  — keys are entered in the Model Dashboard',
    desc: 'Add or replace an API source in the Model Dashboard, or re-read what the APIs serve',
    /** THE TERMINAL NEVER TAKES A KEY (Phase 8.3) — a key typed AS a command is refused below.
     *  The one exception is CLI-only mode, where the dashboard cannot open at all: there (and only
     *  on a TUI terminal) the key is entered masked via termkey.js and stored through the dashboard's
     *  own addKey. See cliOnlyApi above. */
    async run(app, { args }) {
      const apiMod = require('./apicommand');
      const first = args[0] || '';
      const sub = String(first).toLowerCase();
      if (sub === 'refresh') { await refreshCatalog(app, { only: args[1] || null }); return; }
      if (sub === 'status') return REGISTRY.get('/provider').run(app, { args: ['status'], rest: '' });
      const named = first && (['add', 'manage'].includes(sub) || apiMod.connectionByName(app, first) || apiMod.providerNamed(app, first));
      if (first && !named && apiMod.looksLikeCredential(first, app.cfg)) {
        const redact = require('./redact');
        redact.register(String(first).trim());
        redact.scrubHistory(app.input);
        // WHERE KEYS GO comes first: a narrow command surface shows the first row or two.
        if (process.env.LAIN_NO_DESKTOP === '1' || (app.cfg && app.cfg.cliOnly === true)) {
          app.render.write(C.yellow('  LAIN never takes a key in the terminal.') + ' CLI-only mode: the dashboard does not open either.\n');
          app.render.write(C.dim('  It was not stored, and it is gone from the input history. Local runtimes (Strata, Ollama) are added in ~/.lain/config.json and need no key; API keys are stored through LAIN\'s credential store, never a conversation.\n'));
        } else {
          app.render.write(C.yellow('  LAIN never takes a key in the terminal.') + ' /api add opens the Model Dashboard, where keys go.\n');
          app.render.write(C.dim('  It was not stored, and it is gone from the input history. The dashboard keeps keys in the Windows secret store.\n'));
        }
        return;
      }
      if (first && !named) return REGISTRY.get('/provider').run(app, { args: ['status'], rest: '' });
      const dl = require('./fabric/dashlaunch');
      // CLI-ONLY: no dashboard will open (dashlaunch refuses), so add/named/bare take the masked
      // terminal path — or guidance when there is no terminal to mask on. Non-CLI-only is untouched.
      if (dl.cliOnly(app)) { await cliOnlyApi(app, { args, first, sub, apiMod, dl }); return; }
      const since = Date.now();
      const r = await dl.open(app, 'api');
      if (!r.ok) { app.render.write(C.yellow(`  The Model Dashboard did not open: ${r.why}\n`)); return; }
      app.render.write(`  ${dl.said(r, 'API')} Add or replace the key there.\n`);
      app.render.write(C.dim('  The key is never shown here, and never enters a conversation.\n'));
      dl.watch(since, (e) => { const t = dl.describe(e); if (app.ui && app.ui.enabled) app.ui.noteActor('note', t); else app.render.write(`  ${t}\n`); });
    },
  });

  define('/provider', {
    // AN INSPECTOR, despite also performing actions: `/provider` defaults to a status listing, read exactly when a route is dead, which is the last thing…
    surface: true,
    args: '[status|refresh [id]|disable <id>|enable <id>|maintenance <id>|retry <id>]',
    desc: 'Connection availability and catalog. Works while a provider is dead.',
    async run(app, { args }) {
      const sub = (args[0] || 'status').toLowerCase();
      const id = args[1];
      const w = (s) => app.render.write(s);

      // The one command that DOES contact a route — and only its catalog endpoint, never a completion.
      if (sub === 'refresh') {
        const results = await app.ensureCatalog({ force: true, only: id || null, announce: false });
        if (!results.length) {
          w(C.dim(`  Nothing to refresh${id ? ` for "${id}"` : ''} — routes that declare their own models are left alone.\n`));
          return;
        }
        for (const r of results) {
          if (r.ok) w(C.green(`  ${r.id}`) + C.dim(`  ${r.count} model(s) from ${r.url}\n`));
          else w(C.yellow(`  ${r.id}`) + C.dim(`  no catalog — ${r.error}\n`));
        }
        const cat = app.catalog();
        w(C.dim(`\n  ${cat.models.length} canonical model(s). /model to browse.\n`));
        return;
      }

      if (sub !== 'status') {
        if (!id) { w(C.dim(`  Usage: /provider ${sub} <connection-id>\n`)); return; }
        // NONE of these contact the provider. That is the point: a dead provider
        // must not be able to stop you managing it.
        const r = sub === 'disable' ? app.availability.disable(id)
          : sub === 'enable' ? app.availability.enable(id)
            : sub === 'maintenance' ? app.availability.maintenance(id)
              : sub === 'retry' ? app.availability.retry(id) : null;
        if (!r) { w(C.dim('  Usage: /provider status|disable|enable|maintenance|retry <id>\n')); return; }
        w(C.green(`  ${id} → ${r.status}`) + C.dim(' (no request was sent)\n'));
        return;
      }

      const conns = app.connections();
      // The SAME interaction panel every other interactive surface uses.
      if (app.ui && app.ui.enabled) {
        const { providerAdapter } = require('./ui/panel');
        await app.ui.ask(providerAdapter({
          connections: conns,
          availabilityOf: (cid) => app.availability.get(cid).status,
        }));
        return;
      }
      w('\n' + C.bold('Connections') + '\n');
      if (!conns.length) { w(C.dim('  none configured\n')); return; }
      for (const c of conns) {
        const a = app.availability.get(c.id);
        w('  ' + c.id.padEnd(22)
          + C.dim(`${c.provider} · ${c.via} · auth=${c.auth}`) + '\n');
        w('    ' + C.dim(`readiness ${c.readiness}  ·  availability ${a.status}${a.reason ? ' — ' + a.reason : ''}`) + '\n');
        // A LIMIT IS A CLOSED DOOR WITH A CLOCK ON IT, AND IT SAYS SO
        if (a.rateLimited) {
          const left = a.resumeAt ? a.resumeAt - Date.now() : 0;
          const rl = require('./ratelimit');
          // NEVER AN INVENTED COUNTDOWN. With no stated reset the honest row is
          // that nobody said when — a number here would be planned around.
          const when = a.resumeAt > 0
            ? (left > 0 ? `clears in ${rl.human(left)} — around ${rl.at(a.resumeAt)}` : 'should have cleared')
            : 'UNKNOWN RESET — the provider did not say when';
          const from = app.availability.hydrated && app.availability.hydrated.has(c.id)
            ? ' (from an earlier session)' : '';
          w('    ' + C.dim(`rate limited · ${when}${from}`) + '\n');
        } else if (a.historicalLimit && a.historicalLimit.resumeAt > Date.now()) {
          w('    ' + C.dim(`earlier session: rate limited until ${require('./ratelimit').at(a.historicalLimit.resumeAt)} · not assumed now`) + '\n');
        }
        // WHERE the model list came from.
        const origin = c.declaredModels ? 'declared in config'
          : c.discoveredAt ? `discovered ${new Date(c.discoveredAt).toISOString().slice(0, 16).replace('T', ' ')}`
            : 'not yet discovered';
        w('    ' + C.dim(`catalog ${c.models.length} model(s) — ${origin}`) + '\n');
      }
      w(C.dim('\n  readiness is about credentials; availability is about reachability. They are separate.\n'));
      w(C.dim('  /provider refresh [id] re-reads a route\'s catalog (no completion is requested).\n'));
    },
  });

  define('/oauth', {
    flashMs: FLASH_MS,   // a receipt, not an inspector - see FLASH_MS
    // MACHINERY: about LAIN, not about the work. Goes to the command panel.
    surface: true,
    args: '[provider]',
    desc: 'Authentication routes per provider — never fakes OAuth',
    run(app, { rest }) {
      const conns = app.connections();
      const w = (s) => app.render.write(s);
      const providers = rest ? [rest] : [...new Set(conns.map((c) => c.provider))];
      if (!providers.length) { w(C.dim('  No connections configured.\n')); return; }
      for (const p of providers) {
        w('\n' + C.bold(p) + '\n');
        const rows = connectionsMod.authRoutes(p, conns);
        if (!rows.length) { w(C.dim('  no routes\n')); continue; }
        for (const r of rows) {
          const status = r.enabled ? r.status : C.yellow(r.status);
          w('  ' + r.label.padEnd(30) + status + '\n');
          if (r.detail) w(C.dim('      ' + r.detail) + '\n');
        }
        if (connectionsMod.hasKeylessRoute(p, conns)) {
          w(C.green('  ✓ a keyless route is already authenticated — no API key needed for this provider\n'));
        }
      }
    },
  });
}

module.exports = { register };
