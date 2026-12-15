'use strict';

/** CONTROLS OVER CANONICAL SESSION STATE — the same verbs from the Harness composer, Telegram and any other remote surface. */

const LIST = Object.freeze([
  ['/model', 'Coding Agent provider › model — /model <id>'], ['/account', 'account policy — /account auto · ask · pin <n>'],
  ['/effort', 'reasoning effort — a level the model offers'], ['/fast', 'Fast profile (toggle)'], ['/eco', 'Eco profile (toggle)'],
  ['/normal', 'Normal profile'], ['/mode', 'AUTO · MANUAL · PLAN'],
  ['/strategy', 'Normal · Phased · Long Context Phasing'], ['/status', 'this session'], ['/usage', 'provider windows and LAIN-observed usage'],
  ['/project', 'the project this session works on'], ['/focus', 'open the IDE on this task'], ['/compact', 'shrink the conversation (no model call)'], ['/help', 'these commands'],
]);

function parse(text) {
  const m = /^\/([a-z-]+)(?:\s+([\s\S]*))?$/i.exec(String(text || '').trim());
  return m ? { name: `/${m[1].toLowerCase()}`, arg: (m[2] || '').trim() } : null;
}

function known(text) { const p = parse(text); return Boolean(p && (LIST.some(([n]) => n === p.name) || p.name === '/target')); }

/** RUN one control. Returns { ok, text, navigate? }. */
async function run(app, text, { surface = 'harness' } = {}) {
  const p = parse(text);
  if (!p) return { ok: false, text: 'not a command' };
  const s = app.session;
  const intel = require('./sessionintel');
  const profile = require('./profile');
  const rs = require('./runstrategy');
  const save = () => { try { s.save(); } catch { /* in memory */ } };
  // THE SAME FACTS THE TERMINAL'S /status AND THE WINDOW READ — account first (sessionfacts.js).
  const status = () => {
    const sf = require('./sessionfacts');
    return sf.rows(sf.facts(app)).map(([k, v]) => `${k.replace(/^\w/, (c) => c.toUpperCase())}: ${v}`).join('\n');
  };
  switch (p.name) {
    case '/help': return { ok: true, text: LIST.map(([n, d]) => `${n} — ${d}`).join('\n') };
    case '/status': return { ok: true, text: status() };
    // PHASE 8.3: provider family › model › effort, and the family's account policy — the fabric every surface shares.
    case '/model': {
      const l0 = intel.lane(app, s, 'coding');
      if (!p.arg) return { ok: true, text: `Coding Agent: ${l0.familyLabel || 'no provider'} › ${l0.modelLabel || 'no model'}${intel.effortText(l0) ? ` · ${intel.effortText(l0)}` : ''}` };
      if (/^refresh\b/i.test(p.arg)) {
        const mc = require('./modelcatalog');
        const r = await mc.refresh(app);
        const lines = (r.diffs || []).map((d) => mc.summarize(d)).filter(Boolean);
        const fams = require('./fabric/index').families(app).filter((f) => f.models.length);
        if (!lines.length) lines.push('Up to date — no provider reported a new or removed model.');
        if (fams.length) lines.push(`Available now: ${fams.map((f) => `${f.label} ${f.models.length}`).join(' · ')}`);
        return { ok: true, text: lines.join('\n') };
      }
      if (/^all$/i.test(p.arg)) {
        const fams = require('./fabric/index').families(app).filter((f) => f.models.length);
        return { ok: true, text: fams.map((f) => `${f.label}: ${f.models.map((m) => m.label || m.id).slice(0, 12).join(', ')}${f.models.length > 12 ? ` (+${f.models.length - 12} more)` : ''}`).join('\n') };
      }
      if (/^manage$/i.test(p.arg)) return { ok: true, text: 'Open MODEL › Models to manage the catalog.', navigate: { tab: 'model', section: 'mdl' } };
      const r = await intel.set(app, s, { lane: 'coding', field: 'model', value: p.arg, scope: 'session' });
      save();
      if (!r.ok) return { ok: false, text: r.why };
      const l = intel.lane(app, s, 'coding');
      return { ok: true, text: `Coding Agent: ${l.familyLabel} › ${l.modelLabel}${intel.effortText(l) ? ` · ${intel.effortText(l)}` : ''}` };
    }
    case '/account': {
      const l0 = intel.lane(app, s, 'coding');
      const F = require('./fabric/index');
      const fam = F.family(app, l0.family);
      const word = String(p.arg || '').trim().toLowerCase();
      if (!word) {
        // BARE `/account` IS THE WHOLE ACCOUNT PLANE — all providers, not only the lane's.
        const fams = F.families(app).filter((f) => f.accounts.length || f.setup.length);
        if (!fams.length) return { ok: true, text: 'No accounts yet. Add one in MODEL › Accounts.' };
        return { ok: true, text: fams.map((f) => `${f.label} · ${f.policyLabel}\n${f.accounts.length ? f.accounts.map((a, i) => `  ${i + 1}. ${a.name}${a.id === l0.account ? ' (current)' : ''}${a.limited ? ' — limited' : ''}`).join('\n') : '  no connected account'}`).join('\n') };
      }
      const verb = word.split(/\s+/)[0];
      if (verb === 'add' || verb === 'manage') return { ok: true, text: 'Open MODEL › Accounts to add an account; the sign-in starts there.', navigate: { tab: 'model', section: 'accts' } };
      if (verb === 'status' || verb === 'cancel') {
        const A = require('./authsession');
        if (word === 'status') {
          const list = A.list();
          return { ok: true, text: list.length ? list.map((x) => `${x.family}: ${x.state}${x.url ? ` · ${x.url}` : ''}`).join('\n') : 'No sign-in is open.' };
        }
        const active = A.list().find((x) => x.active);
        if (!active) return { ok: true, text: 'Nothing to cancel.' };
        const r = await A.cancel(app, active.id, { why: 'cancelled from the window' });
        return { ok: r.ok, text: r.ok ? `Cancelled the ${active.family} sign-in.` : r.why };
      }
      if (!fam) return { ok: false, text: 'Choose a provider first.' };
      const st = require('./fabric/store');
      if (word === 'auto' || word === 'automatic') { st.setPolicy(fam.id, 'auto'); return { ok: true, text: `${fam.label}: Automatic fallback` }; }
      if (word === 'ask') { st.setPolicy(fam.id, 'ask'); return { ok: true, text: `${fam.label}: Ask before switching` }; }
      const pinWord = word.replace(/^pin\s+/, '');
      const n = Number(pinWord);
      const b = Number.isInteger(n) && n >= 1 && n <= fam.accounts.length ? fam.accounts[n - 1] : fam.accounts.find((a) => a.name.toLowerCase().startsWith(pinWord));
      if (!b) return { ok: false, text: 'No such account — /account lists them.' };
      st.setPolicy(fam.id, 'pinned', b.id);
      if (l0.account !== b.id) intel.switchBacking(app, s, 'coding', b.id);
      save(); return { ok: true, text: `${fam.label}: Use one account only — ${b.name}` };
    }
    case '/effort': {
      const lane = intel.currentLane(s);
      const l0 = intel.lane(app, s, lane);
      if (!p.arg) return { ok: true, text: `Effort: ${intel.effortText(l0) || 'not configurable'}${l0.effortLabels && l0.effortLabels.length ? ` (${l0.modelLabel} offers ${l0.effortLabels.join(', ')})` : ''}` };
      const r = await intel.choose(app, s, { lane, effort: p.arg.toLowerCase() });
      save(); return r.ok ? { ok: true, text: `Effort: ${intel.effortText(r.lane) || 'default'}` } : { ok: false, text: r.why };
    }
    case '/fast': case '/eco': case '/normal': {
      const target = p.name.slice(1).toUpperCase();
      const want = profile.toggle(profile.of(s, app.cfg), target, p.arg);
      const r = rs.queueProfile(app, want);
      save(); return r.ok ? { ok: true, text: r.queued ? `${want} queued — it applies at the Agent's next checkpoint` : `Profile: ${profile.of(s, app.cfg)}` } : { ok: false, text: r.why };
    }
    case '/mode': {
      const em = require('./execmode');
      if (!p.arg) return { ok: true, text: `Mode: ${em.WORD[em.of(s)]} (ask, accept-edits, plan, auto)` };
      const want = require('./permrules').modeName(p.arg);
      const m = em.set(s, p.arg);
      save(); return { ok: Boolean(want) && m === want, text: `Mode: ${em.WORD[m]}` };
    }
    case '/strategy': {
      if (!p.arg) return { ok: true, text: `Strategy: ${rs.LABEL[rs.get(s).kind]}` };
      const r = rs.request(app, p.arg);
      save();
      if (!r.ok) return { ok: false, text: r.why };
      if (r.needsConfirm) return { ok: true, text: `${r.offer.text}\n${r.offer.estimate.text}`, offer: r.offer };
      return { ok: true, text: `Strategy: ${rs.LABEL[rs.get(s).kind]}` };
    }
    case '/usage': {
      const ws = require('./resetwindows').windows(app).filter((w) => w.category !== 'CREDITS');
      if (!ws.length) return { ok: true, text: 'No provider has reported a usage window yet.' };
      const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
      return { ok: true, text: ws.map((w) => `${w.sourceLabel} · ${w.label}: ${w.usedPercent != null ? `${Math.round(100 - w.usedPercent)}% remaining (provider)` : 'provider % not reported'}${w.observed ? ` · LAIN observed ${k(w.observed.input)} in / ${k(w.observed.output)} out / ${w.observed.requests} requests` : ''}`).join('\n') };
    }
    case '/project': {
      const proj = require('./sessionviews').project(s);
      return { ok: true, text: proj.attached ? `Project: ${proj.name} — ${proj.root}` : 'Unassigned. Coding requires a project folder — add one in Chat (Add project).' };
    }
    case '/focus': return { ok: true, text: 'Opening the IDE on this task.', navigate: { tab: 'ide' } };
    case '/compact': {
      if (app.abort && !app.abort.signal.aborted) return { ok: false, text: 'a turn is running — compact after it' };
      const pc = require('./provider').resolve(app.cfg);
      const d = s.contextAuthority.compact(pc, app.cfg, { reason: 'manual-compaction' });
      save();
      const r = d.result;
      return { ok: true, text: r && r.compacted ? `Compacted: ${r.beforeMessages} → ${r.afterMessages} messages (no model call).` : 'Nothing to compact.' };
    }
    case '/target': {
      if (surface !== 'telegram') return { ok: false, text: '/target chooses the session a messaging chat drives' };
      return { ok: true, target: p.arg || null, text: null };
    }
    default: return { ok: false, text: `${p.name} is not a LAIN control here — /help lists them` };
  }
}

module.exports = { LIST, parse, known, run };
