'use strict';

/** A CODEX ACCOUNT INSIDE LAIN'S OWN TURN — one HTTPS request per step, no nested harness and no MCP.
 *
 * `codex exec` is a whole agent: its own prompt, its own tools, its own rules. This asks only the MODEL, so LAIN's
 * prompt, AGENTS.md, tools, permissions and checkpoints are the ones in force, as on any API route.
 *
 * THE SIGN-IN STAYS CODEX'S. The access token is read from the account's own CODEX_HOME for the request and never
 * stored or logged; LAIN does not refresh it — an expired one is renewed by that account's own Codex app-server.
 * LAIN calls as itself (`originator: lain`), not as the Codex CLI. */

const fs = require('fs');
const path = require('path');

const base = () => String(process.env.LAIN_CODEX_BASE || 'https://chatgpt.com/backend-api/codex').replace(/\/+$/, '');
const EXPIRY_SLACK_MS = 5 * 60 * 1000;

/** {token, accountId, expiresAt} from a Codex home, or null when it holds no ChatGPT sign-in. */
function tokenIn(home) {
  let t;
  try { t = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8')).tokens; } catch { return null; }
  if (!t || !t.access_token) return null;
  let expiresAt = 0;
  try { expiresAt = Number(JSON.parse(Buffer.from(String(t.access_token).split('.')[1], 'base64url').toString('utf8')).exp) * 1000 || 0; } catch { expiresAt = 0; }
  return { token: String(t.access_token), accountId: t.account_id ? String(t.account_id) : null, expiresAt };
}

const stale = (s) => Boolean(s.expiresAt && s.expiresAt - Date.now() < EXPIRY_SLACK_MS);

/** The account's home and sign-in, or null when this route must use `codex exec` instead. */
function signIn(app, id) {
  const h = require('../accountinstances').handle(app, id);
  const home = h && h.layout && h.layout.home;
  const s = home ? tokenIn(home) : null;
  return s ? { ...s, home } : null;
}

/** THE PROVIDER'S REFUSAL in words errors.classify reads: a usage limit carries its own reset. */
function refusal(e) {
  const body = /\{[\s\S]*\}/.exec(String((e && e.message) || ''));
  let j = null;
  try { j = body && JSON.parse(body[0]); } catch { j = null; }
  const x = (j && j.error) || null;
  if (!x || !/usage_limit|rate_limit/i.test(`${x.type || ''} ${x.code || ''}`)) return e;
  const secs = Number(x.resets_in_seconds) || (Number(x.resets_at) ? Number(x.resets_at) - Date.now() / 1000 : 0);
  const out = new Error(`Codex: ${x.message || 'the usage limit has been reached'}${secs > 0 ? ` Try again in ${Math.ceil(secs)} seconds.` : ''}`);
  out.status = 429;
  if (secs > 0) out.retryAfter = Math.ceil(secs);
  return out;
}

async function* chat(pc, messages, opts = {}, first = null) {
  const app = opts.app || null;
  const id = require('./codexexec').instanceOf(pc);
  const ai = require('../accountinstances');
  const renew = async (old) => { await ai.refresh(app, id); const s = signIn(app, id); return s && s.token !== old.token ? s : null; };
  let s = first || signIn(app, id);
  if (s && stale(s)) s = (await renew(s)) || s;
  if (!s) { const e = new Error('this Codex account is not signed in — /login codex'); e.status = 401; throw e; }
  const work = require('../accountwork').begin('codex', id, { kind: 'chat' });
  let began = false;
  const once = async function* once(x) {
    const route = {
      ...pc, baseUrl: base(), apiKey: x.token, promptCacheKey: opts.sessionId || null,
      headers: { ...(x.accountId ? { 'chatgpt-account-id': x.accountId } : {}), originator: 'lain', 'user-agent': `lain/${require('../../package.json').version}` },
    };
    for await (const ev of require('../responsesapi').responsesChat(route, messages, opts)) { began = true; yield ev; }
  };
  try {
    try { yield* once(s); } catch (e) {
      // REFUSED BEFORE ANYTHING ARRIVED: that account's own Codex renews the sign-in once, then the same request.
      const next = e && e.status === 401 && !began ? await renew(s) : null;
      if (!next) throw e;
      yield* once(next);
    }
  } catch (e) { throw refusal(e); } finally { require('../accountwork').end(work); }
}

module.exports = { chat, signIn, tokenIn, refusal, base };
