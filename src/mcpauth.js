'use strict';

/** SIGNING IN TO AN MCP SERVER — OAuth 2.1 as the MCP authorization spec has it: the server says who signs people in,
 *  LAIN registers itself there, the person approves in their own browser, and the answer comes back to a loopback
 *  address with a PKCE proof. The tokens live in LAIN's secret store under one reference per server; they are sent to
 *  that server's address only, and never shown. */

const crypto = require('crypto');
const http = require('http');

const LOGIN_MS = 5 * 60 * 1000;
const FETCH_MS = 15000;
/** Renewed this long before it would expire, so a call does not start with a dying token. */
const EARLY_MS = 60000;

const b64 = (buf) => buf.toString('base64url');
function creds() { return require('./credentials'); }
function refOf(id) { return creds().ref(`mcp-${id}-oauth`, 'token'); }
function loopback(u) { return /^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname); }
/** An address a secret may be sent to: https, or this computer. */
function safe(url, what) {
  let u; try { u = new URL(String(url)); } catch { throw new Error(`the server named no usable ${what}`); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback(u))) throw new Error(`the ${what} is not https; refused`);
  return u.href;
}

// ---- what is kept ---------------------------------------------------------------------------------------------------
function load(id, { fresh = false } = {}) {
  try {
    if (fresh) creds().forget(refOf(id));
    const s = JSON.parse(require('./credentials').resolve(refOf(id)) || 'null');
    if (!s || !s.access_token) return null;
    hide(s);
    return s;
  } catch { return null; }
}
function hide(s) { const r = require('./redact'); r.register(s.access_token); r.register(s.refresh_token); r.register(s.client && s.client.client_secret); }
function keep(id, s) {
  hide(s);
  const r = creds().store(refOf(id), JSON.stringify(s), { kind: 'token' });
  if (!r.ok) throw new Error(r.why || 'the secret store refused');
}
/** Kept for this server? The index answers at once; a keyring may not (secretstore.has). */
function signedIn(id) { const r = refOf(id); return Boolean(creds().describe(r).storedAt) || creds().present(r); }
function logout(id) { cancel(id); return creds().remove(refOf(id)); }

// ---- who signs people in --------------------------------------------------------------------------------------------
async function json(url) {
  const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_MS) });
  if (!r.ok) { if (r.body) await r.body.cancel().catch(() => {}); return null; }
  return r.json().catch(() => null);
}
function param(challenge, name) { const m = new RegExp(`${name}=(?:"([^"]*)"|([^\\s,]+))`, 'i').exec(String(challenge || '')); return m ? (m[1] || m[2] || '') : ''; }

async function firstOf(urls) {
  let err = null;
  for (const u of urls) {
    // eslint-disable-next-line no-await-in-loop -- in the order the spec gives
    try { const j = await json(u); if (j) return j; } catch (e) { err = e; }
  }
  if (err) throw new Error(`could not reach ${new URL(urls[0]).host}: ${(err.cause && err.cause.code) || err.message}`);
  return null;
}

/** { resource, scope, as } for a server address and its WWW-Authenticate challenge. */
async function discover(url, challenge = '') {
  const u = new URL(safe(url, 'server address'));
  const p = u.pathname.replace(/\/+$/, '');
  const named = param(challenge, 'resource_metadata');
  const prm = await firstOf([...new Set([named && safe(named, 'sign-in description'), p && `${u.origin}/.well-known/oauth-protected-resource${p}`, `${u.origin}/.well-known/oauth-protected-resource`].filter(Boolean))]);
  let resource = u.href;
  if (prm && prm.resource) {
    // A SIGN-IN FOR ANOTHER SERVER is refused: its token would be good somewhere the person did not choose.
    const r = new URL(prm.resource); const rp = r.pathname.replace(/\/+$/, '');
    if (r.origin !== u.origin || (rp && p !== rp && !p.startsWith(`${rp}/`))) throw new Error(`the server describes a sign-in for ${r.href}, not for itself; refused`);
    resource = String(prm.resource);
  }
  const issuer = new URL(safe((prm && Array.isArray(prm.authorization_servers) && prm.authorization_servers[0]) || u.origin, 'sign-in address'));
  const ip = issuer.pathname.replace(/\/+$/, '');
  const as = await firstOf([...new Set([`${issuer.origin}/.well-known/oauth-authorization-server${ip}`, `${issuer.origin}/.well-known/openid-configuration${ip}`, `${issuer.origin}${ip}/.well-known/openid-configuration`])])
    // A server from before the metadata existed: the default addresses of the first MCP authorization spec.
    || { issuer: issuer.origin, authorization_endpoint: `${issuer.origin}/authorize`, token_endpoint: `${issuer.origin}/token`, registration_endpoint: `${issuer.origin}/register` };
  if (Array.isArray(as.code_challenge_methods_supported) && !as.code_challenge_methods_supported.includes('S256')) throw new Error('its sign-in does not support PKCE (S256); refused');
  const scope = param(challenge, 'scope') || (prm && Array.isArray(prm.scopes_supported) ? prm.scopes_supported.join(' ') : '');
  return { resource, scope, as: { ...as, authorization_endpoint: safe(as.authorization_endpoint, 'sign-in page'), token_endpoint: safe(as.token_endpoint, 'token address') } };
}

async function register(as, redirect) {
  if (!as.registration_endpoint) throw new Error('its sign-in does not let programs register themselves — it needs a client id: add the server again with --client-id');
  const r = await fetch(safe(as.registration_endpoint, 'registration address'), {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_MS),
    body: JSON.stringify({ client_name: 'LAIN', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.client_id) throw new Error(`it refused to register LAIN (${(j && (j.error_description || j.error)) || `HTTP ${r.status}`})`);
  return { client_id: j.client_id, client_secret: j.client_secret || null, method: j.token_endpoint_auth_method || null };
}

async function tokenRequest(endpoint, client, fields) {
  const body = new URLSearchParams(fields);
  const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  if (client.client_secret && client.method !== 'client_secret_post') {
    headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret)}`).toString('base64')}`;
  } else {
    body.set('client_id', client.client_id);
    if (client.client_secret) body.set('client_secret', client.client_secret);
  }
  const r = await fetch(endpoint, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(FETCH_MS) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.access_token) {
    const e = new Error((j && (j.error_description || j.error)) || `HTTP ${r.status}`);
    e.refused = r.status >= 400 && r.status < 500 && r.status !== 429;
    throw e;
  }
  return j;
}
function tokens(j, prev = {}) {
  const s = Number(j.expires_in);
  return { ...prev, access_token: j.access_token, refresh_token: j.refresh_token || prev.refresh_token || null, expires_at: Number.isFinite(s) && s > 0 ? Date.now() + s * 1000 : null };
}

// ---- the sign-in itself ---------------------------------------------------------------------------------------------
const waiting = new Map();   // id -> { url, cancel }
function cancel(id) { const w = waiting.get(id); if (w) w.cancel(new Error('the sign-in was cancelled')); }

const PAGE = (title, text) => `<!doctype html><meta charset="utf-8"><title>LAIN</title><body style="font:16px system-ui;margin:15vh auto;max-width:28rem;text-align:center"><h1 style="font-size:1.3rem">${title}</h1><p>${text}</p>`;

/** One loopback page that receives the answer to `state`, once. */
function receiver(state, issuer, port = 0) {
  let settle; const code = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  code.catch(() => {});   // it may be cancelled before anyone waits for it
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const say = (status, a, b) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' }); res.end(PAGE(a, b)); };
    if (u.pathname !== '/callback') { say(404, 'Nothing here', ''); return; }
    // Anything that does not carry this sign-in's own state is not its answer, and does not end it.
    if (u.searchParams.get('state') !== state) { say(400, 'Not this sign-in', 'Go back to LAIN and start again.'); return; }
    const iss = u.searchParams.get('iss');
    if (iss && issuer && iss !== issuer) { say(400, 'Sign-in refused', 'The answer came from a different sign-in server.'); settle.reject(new Error('the answer came from a different sign-in server; refused')); return; }
    const c = u.searchParams.get('code');
    if (!c) { say(400, 'Not signed in', 'You can close this tab.'); settle.reject(new Error(`the sign-in was not completed (${String(u.searchParams.get('error_description') || u.searchParams.get('error') || 'no code').slice(0, 200)})`)); return; }
    say(200, 'Signed in', 'You can close this tab and go back to LAIN.');
    settle.resolve(c);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({ port: server.address().port, code, fail: settle.reject, close: () => { server.close(); server.closeAllConnections(); } }));
  });
}

/** Start a sign-in. Resolves once the page to open is known: { url, done } — `done` settles when the person finishes.
 *  client: { id, secretRef, port } for a server that hands out client ids itself. */
async function login(id, serverUrl, { challenge = '', client = null, open = null, timeoutMs = LOGIN_MS } = {}) {
  cancel(id);
  const { resource, scope, as } = await discover(serverUrl, challenge);
  const state = b64(crypto.randomBytes(24)); const verifier = b64(crypto.randomBytes(48));
  const rx = await receiver(state, as.issuer, (client && client.port) || 0);
  let c; let url;
  const redirect = `http://localhost:${rx.port}/callback`;
  try {
    c = client && client.id ? { client_id: client.id, client_secret: (client.secretRef && require('./credentials').resolve(client.secretRef)) || null, method: null } : await register(as, redirect);
    const u = new URL(as.authorization_endpoint);
    const q = { response_type: 'code', client_id: c.client_id, redirect_uri: redirect, state, code_challenge: b64(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', resource, ...(scope ? { scope } : {}) };
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
    url = u.href;
  } catch (e) { rx.close(); throw e; }
  const me = { url, cancel: rx.fail };
  cancel(id);
  waiting.set(id, me);
  const timer = setTimeout(() => rx.fail(new Error('nobody finished the sign-in in time')), timeoutMs);
  const done = (async () => {
    try {
      const code = await rx.code;
      const j = await tokenRequest(as.token_endpoint, c, { grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier, resource });
      keep(id, tokens(j, { server: serverUrl, resource, token_endpoint: as.token_endpoint, client: c }));
      return { ok: true };
    } catch (e) { return { ok: false, why: require('./redact').text(e.message) }; } finally {
      clearTimeout(timer); rx.close();
      if (waiting.get(id) === me) waiting.delete(id);
    }
  })();
  (open || ((x) => require('./browsersurface').openExternalUrl(x)))(url);
  return { url, done };
}

// ---- using and renewing it ------------------------------------------------------------------------------------------
const renewing = new Map();   // id -> Promise<bool>
function renew(id, serverUrl, rejected) {
  if (!renewing.has(id)) renewing.set(id, doRenew(id, serverUrl, rejected).finally(() => renewing.delete(id)));
  return renewing.get(id);
}
async function doRenew(id, serverUrl, rejected) {
  // ANOTHER LAIN MAY HAVE RENEWED IT ALREADY (a renewal usually spends the old one): the store is read again first.
  const s = load(id, { fresh: true });
  if (!s || s.server !== serverUrl) return false;
  if (rejected && s.access_token !== rejected) return true;
  if (!s.refresh_token) return false;
  try {
    const j = await tokenRequest(safe(s.token_endpoint, 'token address'), s.client, { grant_type: 'refresh_token', refresh_token: s.refresh_token, resource: s.resource });
    keep(id, tokens(j, s));
    return true;
  } catch {
    const now = load(id, { fresh: true });
    return Boolean(now && now.access_token !== s.access_token);
  }
}

/** The sign-in as a transport uses it (mcptransport.js). */
function forServer(id, serverUrl) {
  return {
    async header() {
      let s = load(id);
      if (!s || s.server !== serverUrl) return null;   // a token is only ever sent to the address it was given for
      if (s.expires_at && s.expires_at - EARLY_MS < Date.now() && await renew(id, serverUrl, s.access_token)) s = load(id);
      return s ? s.access_token : null;
    },
    renew: (rejected) => renew(id, serverUrl, rejected),
  };
}

function pendingUrl(id) { const w = waiting.get(id); return w ? w.url : null; }

module.exports = { login, logout, cancel, signedIn, forServer, discover, pendingUrl, refOf };
