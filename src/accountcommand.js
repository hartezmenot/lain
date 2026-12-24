'use strict';

/** `/account` — THE PROVIDER'S BACKING ACCOUNTS AND ITS ACCOUNT POLICY (Phase 8.3). */

const { C } = require('./render');

/** The families whose sign-in LAIN can start itself (authsession.js). Everything else is an API key or
 *  a runtime that keeps its own credential. */
const SIGN_IN = Object.freeze({ claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode' });
const WAIT_MS = 3 * 60 * 1000;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** A SIGN-IN STARTED FROM THE TERMINAL, without the IDE. The provider's own flow is used; the URL/user
 *  code is printed here, and this process polls the SAME authsession the dashboard would. */
async function terminalSignIn(app, family, { name = '', w = (s) => app.render.write(s) } = {}) {
  const A = require('./authsession');
  const label = SIGN_IN[family] || family;
  const r = await A.start(app, family, { name });
  if (!r.ok) {
    w(C.yellow(`  ${r.why || `LAIN cannot start a ${label} sign-in here.`}\n`));
    if (r.apiOnly) w(C.dim('  Use /api add <provider> in the terminal (the key is entered masked).\n'));
    return r;
  }
  const first = r.session || {};
  w(`  ${label} sign-in${r.resumed ? ' already open' : ' started'}${first.id ? C.dim(` · ${first.id}`) : ''}\n`);
  let printedUrl = null;
  let last = null;
  const deadline = Date.now() + WAIT_MS;
  const stop = (app._cmdAbort && app._cmdAbort.signal) || null;   // Ctrl+C
  while (Date.now() < deadline) {
    if (stop && stop.aborted) { await A.cancel(app, first.id); w(C.dim('  Sign-in cancelled; every other account is untouched.\n')); return A.view(A.get(first.id)); }
    const cur = A.get(first.id);
    if (!cur) break;
    const v = A.view(cur);
    if (v.url && v.url !== printedUrl) {
      printedUrl = v.url;
      w(`  open this in your browser:\n    ${v.url}\n`);
      if (v.userCode) w(`  code: ${v.userCode}\n`);
      // THE TERMINAL CAN WAIT FOREVER FOR A BROWSER THAT WAS NEVER OPENED. Open it once, as the
      // window does; the URL stays printed for a machine with no desktop.
      try { require('./browsersurface').openExternalUrl(v.url); } catch { /* the URL is still there */ }
    }
    if (v.state !== last) {
      last = v.state;
      if (v.state === 'AWAITING_BROWSER') w(C.dim('  waiting for the browser sign-in to finish…\n'));
      else if (v.state === 'VERIFYING') w(C.dim('  the provider is confirming the new profile…\n'));
    }
    if (!v.active) {
      if (v.state === 'CONNECTED') {
        w(C.green(`  Signed in to ${label}${v.targetAccountId ? ` (${v.targetAccountId})` : ''}.\n`));
        if (family === 'antigravity') await testAccount(app, v.targetAccountId, { w });
        w(C.dim('  Choose a model: /model · every account: /account\n'));
        try { require('./appcatalog').invalidate(); const root = app._sibling || app; root._acctMemo = null; root._catMemo = null; } catch { /* rebuilt on the next read */ }
      } else {
        w(C.yellow(`  Sign-in ${String(v.state || 'ended').toLowerCase()}${v.why ? ` — ${v.why}` : ''}\n`));
      }
      return v;
    }
    await sleep(900);
  }
  w(C.yellow('  Still waiting for the provider.\n') + C.dim(`  The sign-in continues in this process; /login status shows it, /login cancel ${family} stops it.\n`));
  return A.view(A.get(first.id));
}

/** ONE SHORT REAL MESSAGE THROUGH AN ANTIGRAVITY ACCOUNT. Its models are offered only once the account has answered. */
async function testAccount(app, id, { w = (s) => app.render.write(s) } = {}) {
  w(C.dim('  testing the account with one short message…\n'));
  let r;
  try { r = await require('./drivers/antigravity').verify(app, id); } catch (e) { r = { ok: false, why: (e && e.message) || String(e) }; }
  w(r.ok ? C.green('  The account answered — its models are ready.\n') : C.yellow(`  The account is signed in but did not answer: ${r.why}\n`) + C.dim('  /login test tries again.\n'));
  return r;
}

/** `/login` — SIGN IN, HERE. A subscription (Claude, Codex, Antigravity, OpenCode) opens the provider's own page in the
 *  browser; an API provider asks for its key, masked. The IDE is never opened from the terminal. */
async function login(app, { args = [] } = {}) {
  const w = (s) => app.render.write(s);
  const { REGISTRY } = require('./commands');
  const api = (a) => REGISTRY.get('/api').run(app, { args: a, rest: a.join(' ') });
  let word = String(args[0] || '').toLowerCase();
  if (word === 'status') { terminalAuthStatus(app, { w }); return undefined; }
  if (word === 'cancel') { await terminalCancel(app, args[1] ? String(args[1]).toLowerCase() : null, { w }); return undefined; }
  if (word === 'routes') return authReport(app, args[1] || '');
  if (word === 'test') {
    const rows = require('./accountinstances').records().filter((r) => r.driver_id === 'antigravity' && r.signedIn !== false && (args[1] ? r.id === args[1] : !r.verified_at));
    if (!rows.length) w(C.dim('  Every signed-in account has already answered.\n'));
    for (const r of rows) { w(`  ${r.display_name || r.id}\n`); await testAccount(app, r.id, { w }); }   // eslint-disable-line no-await-in-loop
    return undefined;
  }
  if (!word && app.ui && app.ui.enabled) {
    const { KIND, MODE } = require('./ui/panel');
    const have = (id) => { try { const f = require('./fabric/index').family(app, id); return f ? f.accounts.length : 0; } catch { return 0; } };
    const picked = await app.ui.ask({
      title: 'Log in', keepCase: true, kind: KIND.PROVIDER_SELECTION, mode: MODE.EXPANDED,
      items: [...Object.entries(SIGN_IN).map(([id, label]) => ({ label: `${label}   ${have(id) ? `${have(id)} connected — add another` : 'sign in with your subscription'}`, value: id })),
        { label: 'API key   any provider', value: 'api' }],
      footer: '↑↓ select · Enter confirm · Esc cancel',
    });
    word = (typeof picked === 'string' ? picked : (picked && (picked.value || picked.id))) || '';
    if (!word) { w(C.dim('  Cancelled.\n')); return undefined; }
  }
  if (!word) { w(`  /login ${Object.keys(SIGN_IN).join(' · /login ')}\n` + C.dim('  /login <API provider> enters a key · /login status · /login cancel\n')); return undefined; }
  if (word === 'api') return api(['add', ...args.slice(1)]);
  if (!SIGN_IN[word]) return api(['add', ...args]);
  if (!require('./fabric/dashlaunch').inTerminal(app)) return REGISTRY.get('/account').run(app, { rest: 'add' });
  return terminalSignIn(app, word, { name: args.slice(1).join(' ').trim(), w });
}

/** What each configured connection authenticates with (`/login routes`, and the old `/oauth <provider>`). */
function authReport(app, only) {
  const w = (s) => app.render.write(s);
  const M = require('./connections');
  const conns = app.connections();
  const providers = only ? [only] : [...new Set(conns.map((c) => c.provider))];
  if (!providers.length) { w(C.dim('  No connections configured.\n')); return; }
  for (const p of providers) {
    w('\n' + C.bold(p) + '\n');
    const rows = M.authRoutes(p, conns);
    if (!rows.length) { w(C.dim('  no routes\n')); continue; }
    for (const r of rows) {
      w('  ' + r.label.padEnd(30) + (r.enabled ? r.status : C.yellow(r.status)) + '\n');
      if (r.detail) w(C.dim('      ' + r.detail) + '\n');
    }
    if (M.hasKeylessRoute(p, conns)) w(C.green('  ✓ a keyless route is already authenticated — no API key needed for this provider\n'));
  }
}

/** `/account add` at the terminal: pick a supported family, start ITS OWN sign-in, and say where the
 *  person completes it. No dashboard, no second copy of the account registry. */
async function terminalAdd(app, args = [], { w = (s) => app.render.write(s), laneFamily = null } = {}) {
  const F = require('./fabric/index');
  const word = String(args[0] || '').trim().toLowerCase();
  const familyOf = (x) => {
    const v = String(x || '').toLowerCase();
    if (!v) return null;
    return F.families(app).find((f) => f.id === v || String(f.label).toLowerCase() === v)
      || (SIGN_IN[v] ? { id: v, label: SIGN_IN[v], kind: 'oauth' } : null);
  };
  let fam = word ? familyOf(word) : null;
  const restName = word && fam ? args.slice(1).join(' ').trim() : args.join(' ').trim();
  if (!fam && laneFamily) fam = familyOf(laneFamily);
  if (!fam && !word) {
    // IN A TUI, ASK — a command that only prints a command is the "useless information" problem.
    const choices = Object.keys(SIGN_IN);
    let picked = null;
    if (app.ui && app.ui.enabled && typeof app.ui.askUser === 'function') {
      try { picked = await app.ui.askUser({ question: 'Add which account?', options: choices, input: 'choice' }); } catch { picked = null; }
    }
    if (picked) { fam = familyOf(picked && (picked.value || picked.id || picked)); }
    else {
      const known = F.families(app).filter((f) => f.kind !== 'api');
      if (known.length) w(C.dim(`  Choose a provider: ${known.map((f) => `/account add ${f.id}`).join(' · ')}\n`));
      w(C.dim('  A subscription sign-in needs a provider LAIN can start itself: ' + choices.join(', ') + '.\n'));
      w(C.dim('  An API source: /api add <provider> (the key is entered masked here).\n'));
      return { ok: false, why: 'name a provider' };
    }
  }
  if (!fam) { w(C.yellow(`  Unknown provider "${word}". /account add lists what LAIN can sign in.\n`)); return { ok: false, why: 'unknown provider' }; }
  if (fam.kind === 'api' || String(fam.id).startsWith('api:')) {
    w(C.dim(`  ${fam.label} is an API source — /api add ${fam.id.replace(/^api:/, '')} enters the key masked here.\n`));
    return { ok: false, why: 'api source' };
  }
  if (!SIGN_IN[fam.id]) {
    w(C.yellow(`  LAIN cannot start a ${fam.label} sign-in itself yet.\n`) + C.dim('  Use /api add for an API key, or sign in inside that provider\'s own app.\n'));
    return { ok: false, why: 'no sign-in strategy' };
  }
  return terminalSignIn(app, fam.id, { name: restName, w });
}

/** The active sign-ins, in the terminal. */
function terminalAuthStatus(app, { w = (s) => app.render.write(s) } = {}) {
  const list = require('./authsession').list();
  if (!list.length) { w(C.dim('  No sign-in is open.\n')); return list; }
  for (const s of list) w(`  ${s.family.padEnd(12)} ${s.state}${s.url ? `  ${s.url}` : ''}${s.why ? C.yellow(` — ${s.why}`) : ''}\n`);
  return list;
}

async function terminalCancel(app, family = null, { w = (s) => app.render.write(s) } = {}) {
  const A = require('./authsession');
  const active = family ? A.activeFor(family) : A.list().find((s) => s.active);
  if (!active) { w(C.dim('  Nothing to cancel.\n')); return { ok: true, cancelled: 0 }; }
  const r = await A.cancel(app, active.id);
  w(r.ok ? `  Cancelled the ${active.family} sign-in; every other account is untouched.\n` : `  ${r.why}\n`);
  return r;
}

/** The lane the terminal's next turn runs on — the session's current view. */
function laneOf(app) { try { return require('./sessionviews').current(app.session) === 'chat' ? 'chat' : 'coding'; } catch { return 'coding'; } }

/** An account by id, exact name, or the start of a name. */
function pickAccount(app, word) {
  const w = String(word || '').trim().toLowerCase();
  if (!w) return null;
  const all = require('./accountcatalog').list(app).accounts;
  return all.find((a) => a.id.toLowerCase() === w) || all.find((a) => a.name.toLowerCase() === w)
    || all.find((a) => a.name.toLowerCase().startsWith(w)) || all.find((a) => `${a.familyLabel} ${a.name}`.toLowerCase().includes(w)) || null;
}


function pickInstance(app, word) {
  const w = String(word || '').trim().toLowerCase();
  if (!w) return null;
  const rows = require('./accountinstances').list(app);
  return rows.find((r) => r.id.toLowerCase() === w) || rows.find((r) => String(r.display_name).toLowerCase() === w)
    || rows.find((r) => String(r.display_name).toLowerCase().startsWith(w)) || null;
}

function limitsLine(v) {
  if (!v.limits || !(v.limits.windows || []).length) return v.limits_error ? `limits: ${v.limits_error}` : 'limits: not reported';
  return v.limits.windows.map((w) => `${w.label} ${w.expired ? 'reset (awaiting refresh)' : `${w.usedPercent == null ? '?' : Math.round(100 - w.usedPercent)}% remaining`}`).join(' · ');
}

function register({ define }) {
  define('/login', {
    surface: true,
    args: '[claude|codex|antigravity|opencode|<API provider>|test|status|cancel|routes]',
    desc: 'Log in to a provider, here in the terminal',
    run: (app, { args = [] } = {}) => login(app, { args }),
  });
  define('/oauth', {
    surface: true, hidden: true, args: '[provider]', desc: 'Old name of /login',
    run: (app, { args = [] } = {}) => (args[0] && !SIGN_IN[String(args[0]).toLowerCase()] ? authReport(app, args[0]) : login(app, { args })),
  });
  define('/account', {
    surface: true,
    args: '[<provider>|all|automatic|ask|pin <n|name>|reorder <n,n,…>|rename <n|name> <alias>|use <name>|add|manage|refresh [name]]',
    desc: 'The provider\'s backing accounts and how LAIN uses them (policy) — /login signs in',
    async run(app, { rest = '' } = {}) {
      const w = (s) => app.render.write(s);
      const words = String(rest).trim().split(/\s+/).filter(Boolean);
      const verb = (words[0] || 'list').toLowerCase();
      const more = words.slice(1);
      const ai = require('./accountinstances');
      const F = require('./fabric/index');
      const store = require('./fabric/store');
      const si = require('./sessionintel');
      const lane = si.lane(app, app.session, laneOf(app));
      // THE FAMILY A VERB IS ABOUT: the lane's, or one named first ("/account codex pin 2").
      const famNamed = (word) => { const x = String(word || '').toLowerCase(); return x ? F.families(app).find((f) => f.id === x || f.label.toLowerCase() === x || f.label.toLowerCase().startsWith(x)) || null : null; };
      let fam = F.family(app, lane.family);
      let famExplicit = false;
      let args = more;
      const named = famNamed(verb);
      if (named && !['all', 'list', 'add', 'manage', 'use', 'refresh'].includes(verb)) { fam = named; famExplicit = true; const v2 = (more[0] || 'list').toLowerCase(); return runFor(v2, more.slice(1)); }
      return runFor(verb, args);

      // eslint-disable-next-line no-shadow -- the verb, once its family is known
      async function runFor(v, a) {
        if (v === 'list' || v === 'all') return list(v === 'all');
        // CLI-ONLY: START THE PROVIDER'S OWN SIGN-IN HERE. The dashboard is one surface over
        // authsession.js; the terminal is another. Neither keeps a second account registry.
        if (v === 'add' || v === 'manage') {
          const dl = require('./fabric/dashlaunch');
          if (dl.inTerminal(app)) { await terminalAdd(app, a, { w, laneFamily: lane.family }); return undefined; }
          // SIGN-INS AND KEYS ARE ENTERED IN THE MODEL DASHBOARD — never here, never in a conversation.
          const since = Date.now();
          const r = await dl.open(app, 'accounts');
          w(`  ${dl.said(r, 'Accounts')}${r.ok ? ' Sign in there.' : ''}\n`);
          if (r.ok) w('  Keys and sign-ins are entered in the dashboard — never in the terminal, never in a conversation.\n');
          if (r.ok) dl.watch(since, (e) => { const t = dl.describe(e); if (app.ui && app.ui.enabled) app.ui.noteActor('note', t); else w(`  ${t}\n`); });
          return undefined;
        }
        if (v === 'status' && require('./fabric/dashlaunch').inTerminal(app)) { terminalAuthStatus(app, { w }); return undefined; }
        if (v === 'cancel' && require('./fabric/dashlaunch').inTerminal(app)) { await terminalCancel(app, a[0] ? String(a[0]).toLowerCase() : null, { w }); return undefined; }
        if (v === 'use') {
          // A SPECIFIC BACKING ACCOUNT for this lane (the family follows it). Under "Use one account only" it is the pin.
          const acct = pickAccount(app, a.join(' '));
          if (!acct) { w('  No such account. /account lists them.\n'); return undefined; }
          const r = await si.choose(app, app.session, { lane: laneOf(app), account: acct.id });
          if (!r.ok) { w(`  ${r.why}\n`); return undefined; }
          save(app);
          w(`  ${r.lane.lane === 'chat' ? 'Chat' : 'Coding'}: ${r.lane.familyLabel || r.lane.accountLabel}${r.lane.modelLabel ? ` › ${r.lane.modelLabel}` : ''} — on ${r.lane.accountLabel}.\n`);
          if (r.needsModel) w('  Choose a model: /model\n');
          return undefined;
        }
        if (v === 'refresh') {
          const inst = a.length ? pickInstance(app, a.join(' ')) : null;
          if (a.length && !inst) { w('  No such account. /account lists them.\n'); return undefined; }
          if (inst) { const r = await ai.refresh(app, inst.id); w(r.ok ? `  ${inst.display_name}: ${r.instance.authentication_state} · ${limitsLine(r.instance)}\n` : `  ${r.why}\n`); }
          else { const r = await require('./harnessapp/fabricintelroutes').ROUTES['POST /api/intel/refresh'](app, { family: fam ? fam.id : null }); w(`  Refreshed: ${(r.body.refreshed || []).join(', ') || 'nothing to ask'}\n`); }
          return undefined;
        }
        if (!fam) { w('  Choose a provider first (/model), or name one: /account codex …\n'); return undefined; }
        if (v === 'automatic' || v === 'auto') return policy('auto');
        if (v === 'ask') return policy('ask');
        if (v === 'pin' || v === 'one' || v === 'pinned') {
          const b = pickBacking(fam, a.join(' ')) || (lane.family === fam.id ? fam.accounts.find((x) => x.id === lane.account) : null) || fam.accounts[0];
          if (!b) { w(`  ${fam.label} has no account to pin.\n`); return undefined; }
          return policy('pinned', b.id);
        }
        if (v === 'reorder') {
          const idx = a.join(',').split(/[,\s]+/).filter(Boolean).map((n) => Number(n) - 1);
          if (!idx.length || idx.some((n) => !Number.isInteger(n) || n < 0 || n >= fam.accounts.length)) { w(`  /account reorder <n,n,…> — numbers from /account (1-${fam.accounts.length})\n`); return undefined; }
          const order = [...new Set(idx.map((n) => fam.accounts[n].id))];
          for (const x of fam.accounts) if (!order.includes(x.id)) order.push(x.id);
          store.setOrder(fam.id, order);
          w(`  ${fam.label} fallback order: ${order.map((id) => fam.accounts.find((x) => x.id === id).name).join(' → ')}\n`);
          return undefined;
        }
        if (v === 'rename') {
          const b = pickBacking(fam, a[0]);
          if (!b || a.length < 2) { w('  /account rename <n|name> <alias>\n'); return undefined; }
          store.setAlias(b.id, a.slice(1).join(' '));
          w(`  ${b.providerName} is now shown as "${a.slice(1).join(' ')}" (its identity is unchanged).\n`);
          return undefined;
        }
        w(`  ${USAGE}\n`);
        return undefined;
      }

      function policy(p, pinned) {
        const r = store.setPolicy(fam.id, p, pinned);
        if (!r.ok) { w(`  ${r.why}\n`); return undefined; }
        if (p === 'pinned') { for (const L of ['chat', 'coding']) { const l = si.lane(app, app.session, L); if (l.family === fam.id && l.account !== pinned) si.switchBacking(app, app.session, L, pinned); } save(app); }
        try { require('./fabric/tray').changed(app); } catch { /* presentation only */ }
        const name = pinned ? (fam.accounts.find((x) => x.id === pinned) || {}).name : '';
        w(`  ${fam.label}: ${store.POLICY_LABEL[p]}${name ? ` — ${name}` : ''}\n`);
        return undefined;
      }

      function list(all) {
        // BARE `/account` IS THE WHOLE ACCOUNT PLANE, not just the lane's provider: a person managing
        // accounts expects Claude, Codex, OpenCode and the rest in one answer. A NAMED provider
        // (`/account codex`) still narrows it.
        const every = F.families(app).filter((f) => f.accounts.length || f.setup.length);
        const fams = all || !famExplicit ? every : (fam ? [fam] : every);
        if (!fams.length) { w('  No accounts yet. /account add <provider> starts a sign-in; /api add <provider> enters a key.\n'); return undefined; }
        for (const f of fams) {
          w(`\n  ${f.label}\n`);
          w(`  Policy: ${f.policyLabel}${f.pinned ? ` — ${(f.accounts.find((x) => x.id === f.pinned) || {}).name || f.pinned}` : ''}\n`);
          if (f.accounts.length) w('  Backing accounts:\n');
          f.accounts.forEach((b, i) => {
            const mark = lane.family === f.id && lane.account === b.id ? '◀' : ' ';
            const who = b.identity && b.identity.email && b.name !== b.identity.email ? `  ${b.identity.email}` : '';
            const q = require('./fabric/tray').windowsText(b.quota);
            w(`   ${mark} ${String(i + 1).padStart(2)}. ${b.name.padEnd(22)} ${b.limited ? 'Limited' : b.stateLabel}${q ? `  ·  ${q}` : ''}${who}\n`);
            if (!b.usable && b.why) w(`        ${b.why}\n`);
          });
          if (f.setup.length) w('  Finish setup (not used until signed in):\n');
          for (const p of f.setup) w(`     •  ${p.name.padEnd(22)} ${p.state === 'UNSUPPORTED' ? 'no LAIN sign-in for this provider yet' : p.lifecycle === 'IMPORTED_PENDING_AUTH' ? 'imported — sign in to finish' : p.lifecycle === 'DISCONNECTED' ? 'signed out — sign in again' : 'needs attention'}\n`);
        }
        w(`\n  ${USAGE}\n`);
        return undefined;
      }
    },
  });
}

const USAGE = '/account automatic · ask · pin <n> · reorder <n,n,…> · rename <n> <alias> · add · /login signs in';

function save(app) { try { app.session.save(); } catch { /* saved with the next turn */ } if (app.ui && app.ui.enabled) app.ui.refresh(); }

/** A backing account of a family by its number in /account, its alias, or the start of its name. */
function pickBacking(fam, word) {
  const w = String(word || '').trim().toLowerCase();
  if (!w) return null;
  const n = Number(w);
  if (Number.isInteger(n) && n >= 1 && n <= fam.accounts.length) return fam.accounts[n - 1];
  return fam.accounts.find((a) => a.id.toLowerCase() === w) || fam.accounts.find((a) => a.name.toLowerCase() === w)
    || fam.accounts.find((a) => a.name.toLowerCase().startsWith(w)) || fam.accounts.find((a) => (a.identity && a.identity.email || '').toLowerCase().startsWith(w)) || null;
}

/** THE SUBSCRIPTION ACCOUNTS WHOSE FIGURES ARE OLD OR MISSING are asked again: no model call, all at once, and never longer than 20 s. */
const STALE_MS = 5 * 60 * 1000;
async function refreshStale(app) {
  const ai = require('./accountinstances');
  const old = require('./fabric/quotaview').rows(app).filter((r) => ['codex', 'claude', 'antigravity'].includes(r.family) && r.enabled && !(r.quotaAt && Date.now() - r.quotaAt < STALE_MS));
  const ids = new Set(ai.list(app).map((x) => x.id));
  const asks = old.map((r) => r.instanceId || r.id).filter((id) => ids.has(id)).map((id) => ai.refresh(app, id));
  // THE PERSON'S OWN CLAUDE PROFILE is a runtime, not an account LAIN added: it is asked through its adapter.
  if (old.some((r) => r.id === 'runtime:claude-code')) asks.push(require('./runtimeadapters').report(app, 'claude-code', { refresh: true }));
  if (!asks.length) return;
  let t;
  await Promise.race([Promise.allSettled(asks), new Promise((r) => { t = setTimeout(r, 20000); })]);
  clearTimeout(t);
}

/** `/usage [today|7d|30d|all] [by <dim>]` — consumption from the receipts; `/usage limits` — every account's provider windows, one row per window. */
function registerUsage({ define }) {
  define('/usage', {
    surface: true,
    args: '[today|7d|30d|all] [by model|account|project|session|provider|role|day] | limits',
    desc: 'What was used, and each account’s provider limits',
    async run(app, { rest = '' } = {}) {
      const w = (s) => app.render.write(s);
      const words = String(rest).trim().split(/\s+/).filter(Boolean);
      if (words[0] === 'limits') {
        await refreshStale(app);
        const { accounts } = require('./harnessapp/usageroutes').limits(app);
        if (!accounts.length) { w('  No accounts. /account add\n'); return; }
        for (const a of accounts) {
          w(`  ${a.name}  ·  ${a.provider || a.driver}${a.identity && a.identity.planType ? ` (${a.identity.planType})` : ''}\n`);
          if (!a.windows.length) { w(`      ${a.notReported}\n`); continue; }
          for (const x of a.windows) {
            const left = x.resetsAt ? x.resetsAt - Date.now() : null;
            w(`      ${x.label.padEnd(8)} ${x.expired || (left != null && left <= 0) ? 'reset expected — not confirmed until refreshed' : `${x.usedPercent == null ? '?' : Math.round(100 - x.usedPercent)}% remaining`}${left > 0 ? `  · resets in ${require('./ratelimit').human(left)}` : ''}\n`);
          }
        }
        w('  Each window is the provider’s own figure; windows are never combined.\n');
        return;
      }
      const usage = require('./usage');
      const RANGES = { today: () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }, '7d': () => Date.now() - 7 * 864e5, '30d': () => Date.now() - 30 * 864e5, all: () => 0 };
      const range = RANGES[words[0]] ? words[0] : '7d';
      const byAt = words.indexOf('by');
      const by = byAt >= 0 && usage.DIMS.includes(words[byAt + 1]) ? words[byAt + 1] : 'model';
      const rows = usage.read({ from: RANGES[range]() });
      const t = usage.sum(rows, app.cfg);
      w(`  ${range}: ${t.requests} request(s) · in ${t.input.toLocaleString()} · out ${t.output.toLocaleString()} · cache read ${t.cacheRead.toLocaleString()}${t.reported.tokens < t.requests ? ` · ${t.requests - t.reported.tokens} without a usage report` : ''}\n`);
      for (const g of usage.aggregate(rows, by, app.cfg).slice(0, 12)) {
        w(`    ${String(g.key).slice(0, 40).padEnd(40)} ${String(g.requests).padStart(5)} req  in ${g.input.toLocaleString()}  out ${g.output.toLocaleString()}${g.cost.actualRows ? `  $${g.cost.actualUsd} (provider)` : g.cost.estimatedRows ? `  ~$${g.cost.estimatedUsd} (Estimated)` : ''}\n`);
      }
    },
  });
}

/** `/channel [status|test|restart|disconnect]` — botconnect.js, the one channel owner. */
function registerChannels({ define }) {
  define('/channel', {
    surface: true,
    args: '[status|test|restart|disconnect]',
    desc: 'Messaging channels — where a message stopped, send a test, restart, disconnect',
    async run(app, { rest = '' } = {}) {
      const w = (s) => app.render.write(s);
      const bc = require('./botconnect');
      const verb = String(rest).trim().split(/\s+/)[0] || 'status';
      if (verb === 'test') { const r = await bc.sendTest(app, {}); w(r.ok ? `  Test delivered · receipt ${r.receipt}\n` : `  ${r.why}\n`); return; }
      if (verb === 'restart') { await bc.stopService(app); const r = await bc.startService(app); w(r.ok ? '  Messaging restarted.\n' : `  ${r.why}\n`); return; }
      if (verb === 'disconnect') {
        const r = await bc.disconnectTelegram(app);
        w(r.ok ? `  Telegram disconnected: polling stopped, LAIN's credential removed, approvals cleared.\n  ${r.notRevoked}\n` : `  ${r.why}\n`);
        return;
      }
      const t = await bc.telegram(app);
      const d = t.diagnostics || {};
      w(`  Telegram: ${t.status} — ${t.summary}\n`);
      if (d.identity) w(`    bot @${d.identity.username || d.identity.name || '?'}\n`);
      const rc = (k, r) => { if (r) w(`    ${k.padEnd(16)} ${new Date(r.at).toLocaleTimeString()} ${r.ok ? 'ok' : `✗ ${r.why || ''}`} ${r.rid || ''}\n`); };
      rc('last inbound', d.lastInbound); rc('last authorize', d.lastAuthorize); rc('last dispatch', d.lastDispatch);
      rc('last model', d.lastModel); rc('last outbound', d.lastOutbound);
      if (d.lastMessage && d.lastMessage.stoppedAt) w(`    last message stopped at ${d.lastMessage.stoppedAt.stage}: ${d.lastMessage.stoppedAt.why || ''}\n`);
    },
  });
  define('/extensions', {
    surface: true,
    args: '[list|found]',
    desc: 'Extensions in LAIN, and the ones VS Code / Cursor have',
    run(app, { rest = '' } = {}) {
      const w = (s) => app.render.write(s);
      if (String(rest).trim() === 'found') {
        const rows = require('./extpackages').discover();
        if (!rows.length) { w('  No VS Code or Cursor extensions found.\n'); return; }
        for (const f of rows) w(`  ${f.productLabel.padEnd(8)} ${f.id} ${f.version} — ${f.compatibility.level}${f.reused ? ` (in LAIN ${f.reused.version})` : ''}\n`);
        w('  Use one from Settings › Extensions › On this machine. Their folders are never changed.\n');
        return;
      }
      const rows = require('./extensions').list({ project: app.session && app.session.cwd });
      if (!rows.length) { w('  No extensions installed. /extensions found lists VS Code / Cursor ones.\n'); return; }
      for (const e of rows) w(`  ${e.id} ${e.version} · ${e.scope}${e.enabled ? '' : ' · disabled'} · from ${(e.source && e.source.kind) || '?'}\n`);
    },
  });
}

module.exports = { login, register, registerUsage, registerChannels, pickInstance, limitsLine, terminalSignIn, terminalAdd, terminalAuthStatus, terminalCancel, SIGN_IN };
