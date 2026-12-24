'use strict';

/**
 * LAIN ON YOUR PHONE — `lain phone`: a page that shows what every session is doing, and sends it messages.
 *
 * READING HAS NO PASSWORD (the person's choice); it is protected by reach: it listens on this computer's ZeroTier
 * address alone, never on every interface, and answers only requests addressed to that exact host (a web page open
 * on the phone cannot rebind its own name onto it). SENDING runs work on this computer, so it also needs a key
 * (phoneaccess.js): from the QR code, after the # of the link, which a browser never puts in a request line — or
 * from the 8-digit code or the person's password, entered on the page.
 * It reads the stores the sessions already write — index, lease, journal. A message goes through phoneinbox.js, an
 * answer through decisions.js; the session's own process does the rest.
 */

const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const os = require('os');
const path = require('path');

const PORT = 20791;
const MAX_ITEMS = 300;
const LOG_TAIL = 8 * 1024;
const MAX_BODY = 64 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;
const BACKGROUND = /^# Background results/;

const ms = (t) => { const n = typeof t === 'number' ? t : Date.parse(t || ''); return Number.isFinite(n) ? n : null; };
function stamp(file) { try { const s = fs.statSync(file); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } }

/** One value per key, recomputed only when the files behind it change. */
function cached(limit = 80) {
  const memo = new Map();
  return (key, version, make) => {
    const hit = memo.get(key);
    if (hit && hit.version === version) return hit.value;
    const value = make();
    memo.delete(key); memo.set(key, { version, value });
    if (memo.size > limit) memo.delete(memo.keys().next().value);
    return value;
  };
}
const states = cached(); const journals = cached(4); const files = cached(4);

function journalStamp(id) { const f = require('./sessionjournal').fileOf(id); return `${stamp(f)}|${stamp(`${f}.1`)}`; }

/** RUNNING / LOST / the last outcome, from the lease (is its process alive?) and the journal. */
function liveState(id) {
  const lease = require('./sessionlease');
  const j = states(id, journalStamp(id), () => {
    const journal = require('./sessionjournal');
    const events = journal.read(id, { limit: Infinity });
    const begin = events.filter((e) => e.type === 'turn.begin').pop();
    return { ...journal.state(id), since: begin ? begin.at : null, plan: events.filter((e) => e.type === 'plan').pop() || null };
  });
  const r = lease.read(id);
  const live = Boolean(r && r.owner && lease.ownerAlive(r));
  const state = j.running ? (live ? 'running' : 'lost') : (live ? 'open' : 'idle');
  return { state, surface: live ? r.owner.surface : null, since: j.running ? j.since : null, tool: state === 'running' ? j.tool : null, livePlan: j.plan };
}

function sessionList({ limit = 30 } = {}) {
  const index = require('./sessionindex');
  const rows = index.summaries({ limit, scope: 'all', empty: true }).filter((s) => !s.unreadable).map((s) => {
    const { livePlan, ...live } = liveState(s.id);
    const steps = livePlan && livePlan.at > s.lastActivity ? livePlan.steps || [] : null;
    const plan = steps ? { done: steps.filter((p) => p.status === 'done').length, total: steps.length } : { done: s.planDone, total: s.planTotal };
    return { id: s.id, title: index.headline(s).slice(0, 160), project: s.project, turns: s.turns, plan: plan.total ? plan : null, at: s.lastActivity, ...live };
  });
  // WORKING SESSIONS FIRST: the session file is written when a turn ends, so a long turn would otherwise sink.
  // One that was opened and closed without a word has nothing to show.
  return rows.filter((s) => s.turns || s.state !== 'idle').sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || b.at - a.at);
}

function decisions(sessionId = null) {
  return require('./decisions').pending(sessionId).map((d) => ({ id: d.id, session: d.sessionId, title: d.title, question: d.question, options: d.options, project: d.project, at: d.createdAt }));
}

function overview() {
  return { host: os.hostname(), sessions: sessionList(), needs: decisions() };
}

/** The journal as a conversation: what was asked, what LAIN said, what it ran, how it ended. */
function transcript(events, turns = []) {
  const items = []; const tools = new Map(); let begin = null;
  const asked = turns.map((t) => ({ at: ms(t.startedAt), text: String(t.userInput || '') })).filter((t) => t.at && t.text);
  const starts = events.filter((e) => e.type === 'turn.begin').map((e) => e.at);
  for (const e of events) {
    const last = items[items.length - 1];
    if (e.type === 'turn.begin') {
      begin = e.at;
      // WHAT WAITED BEHIND THE LAST TURN is this turn's own prompt: shown once.
      for (let i = items.length - 1; i >= 0; i--) { if (!items[i].queued) continue; if (String(e.asked || '').includes(items[i].text)) items.splice(i, 1); else delete items[i].queued; }
      const next = starts.find((t) => t > e.at) || Infinity;
      // THE JOURNAL KEEPS THE START OF A LONG PROMPT; its pictures are named at the end, so the saved turn is used once there is one.
      const whole = e.asked && e.asked.length >= 4000 && asked.find((t) => t.text.length > e.asked.length && t.text.startsWith(e.asked));
      const q = whole || (e.asked ? { text: e.asked } : asked.find((t) => t.at >= e.at - 2000 && t.at < next - 2000));
      if (q) items.push(BACKGROUND.test(q.text) ? { kind: 'note', text: 'A background job finished and LAIN picked up its result', at: e.at } : { kind: 'user', text: q.text, at: e.at });
    } else if (e.type === 'queued') {
      items.push({ kind: 'user', text: e.text || '', queued: true, at: e.at });
    } else if (e.type === 'text') {
      if (last && last.kind === 'text') last.text += e.text || ''; else items.push({ kind: 'text', text: e.text || '', at: e.at });
    } else if (e.type === 'tool.start') {
      // ONE CALL CAN BE JOURNALLED TWICE (the runtime and the turn loop both note it): the id joins them.
      const had = e.id && tools.get(e.id);
      if (had) { if (e.word) had.word = e.word; continue; }
      const t = { kind: 'tool', name: e.name || 'tool', word: e.word || '', target: e.target || '', ok: null, ms: null, at: e.at };
      items.push(t); if (e.id) tools.set(e.id, t);
    } else if (e.type === 'tool.end') {
      const t = e.id && tools.get(e.id);
      if (t) { t.ok = e.ok !== false; t.ms = e.ms != null ? e.ms : t.ms != null ? t.ms : e.at - t.at; if (e.summary) t.summary = e.summary; if (e.made) t.made = [...new Set([...(t.made || []), ...e.made])]; if (e.shown) t.shown = [...(t.shown || []), ...e.shown]; }
    } else if (e.type === 'shown') {
      if (last && last.kind === 'text') last.shown = [...(last.shown || []), ...(e.pics || [])];
    } else if (e.type === 'verified') {
      items.push({ kind: 'check', passed: e.passed || 0, failed: e.failed || 0, text: e.label || '', at: e.at });
    } else if (e.type === 'notice') {
      items.push({ kind: 'note', level: e.level || 'info', text: e.text || '', at: e.at });
    } else if (e.type === 'turn.end') {
      const bad = e.outcome && e.outcome !== 'completed';
      items.push({ kind: 'end', ok: !bad, text: bad ? e.reason || e.outcome : '', ms: begin ? e.at - begin : null, at: e.at });
      begin = null;
    }
  }
  // A CALL THE TURN LEFT BEHIND is not still running once that turn ended.
  let ended = false;
  for (let i = items.length - 1; i >= 0; i--) { if (items[i].kind === 'end') ended = true; else if (ended && items[i].kind === 'tool' && items[i].ok === null) items[i].ok = false; }
  return items;
}

/** The end of a job's log. Ids are reused, so a file last written before this job began belongs to an earlier one. */
function tail(file, since) {
  let fd = null;
  try {
    if (since && fs.statSync(file).mtimeMs < since) return '';
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size; const len = Math.min(size, LOG_TAIL); const b = Buffer.alloc(len);
    fs.readSync(fd, b, 0, len, size - len);
    const text = b.toString('utf8').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
    return size > len ? text.slice(text.indexOf('\n') + 1) : text;
  } catch { return ''; } finally { if (fd !== null) fs.closeSync(fd); }
}

/** This session's background jobs, newest first. Ids restart with each LAIN process, so the newest of an id wins. */
function jobRows(id, list) {
  const alive = require('./instances').alive;
  const newest = new Map();
  for (const j of list || []) { newest.delete(j.id); newest.set(j.id, j); }
  return [...newest.values()].reverse().map((j) => {
    const over = ms(j.endedAt);
    const state = j.state === 'RUNNING' && !alive(j.pid) ? 'ENDED' : j.state;   // the file is written at checkpoints; the process is the truth
    const start = ms(j.startedAt);
    return { id: j.id, command: j.command, state, exitCode: j.exitCode == null ? null : j.exitCode, startedAt: start, ms: over && start ? over - start : null, log: ID.test(String(j.id)) ? tail(path.join(require('./config').sessionsDir(), id, 'jobs', `${j.id}.log`), start) : '' };
  });
}

/** The conversation, with the pictures it shows. */
function conversation(id, file, data) {
  return journals(id, `${journalStamp(id)}|${stamp(file)}`, () => {
    const all = transcript(require('./sessionjournal').read(id, { limit: Infinity }), data.turns); const items = all.slice(-MAX_ITEMS);
    require('./phonepictures').attach(items, require('./foldermoved').current(data.cwd) || os.homedir(), id);
    return { items, earlier: all.length - items.length };
  });
}
function savedSession(id) {
  if (!ID.test(String(id || ''))) return null;
  const file = path.join(require('./config').sessionsDir(), `${id}.json`);
  const data = files(id, stamp(file), () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } });
  return data && typeof data === 'object' ? { file, data } : null;
}
/** One picture: the person's own by its name in the session's attachments, LAIN's by the key its conversation gave it. */
function picture(id, { name, key }) {
  if (!ID.test(id)) return null;
  const inbox = require('./phoneinbox');
  if (!key) return inbox.picture(id, name || '');
  const file = require('./phonepictures').kept(id, key);   // still there when newer messages pushed its own off the page
  if (!file) return null;
  try { if (fs.statSync(file).size > inbox.MAX_FILE) return null; const buf = fs.readFileSync(file); const mime = inbox.pictureType(buf); return mime && { mime, buf }; } catch { return null; }
}

function sessionDetail(id) {
  const found = savedSession(id); if (!found) return null;
  const { file, data } = found;
  const index = require('./sessionindex');
  const s = index.describe(id, data, fs.statSync(file));
  const { items, earlier } = conversation(id, file, data);
  const { livePlan, ...live } = liveState(id);
  // THE FILE IS WRITTEN AT CHECKPOINTS, the journal at every change: whichever is newer is the plan.
  const saved = data.plan && Array.isArray(data.plan.steps) ? data.plan.steps : [];
  const steps = livePlan && livePlan.at > s.lastActivity ? livePlan.steps || [] : saved;
  const inbox = require('./phoneinbox');
  const coding = (data.views && data.views.coding) || {};
  return {
    id, title: index.headline(s).slice(0, 300), project: s.project, cwd: s.cwd, model: coding.model || null,
    ...live,
    items, earlier,
    plan: steps.map((p) => ({ text: p.text, status: p.status })),
    jobs: jobRows(id, data.bgJobs), needs: decisions(id),
    canSend: inbox.listening(id), canStop: inbox.stoppable(id), limitUntil: inbox.waitingUntil(id), waiting: inbox.waiting(id).map((m) => ({ text: m.text, at: m.at })), resume: `lain --resume ${require('./session').Session.shortId(id)}`,
  };
}

/** Every string that leaves, with the credentials LAIN holds taken out. */
function clean(v) {
  if (typeof v === 'string') return require('./redact').text(v);
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]));
  return v;
}

async function bytesOf(req, max) {
  const parts = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) return null; parts.push(c); }
  return Buffer.concat(parts);
}
async function bodyOf(req) {
  const b = await bytesOf(req, MAX_BODY);
  try { const v = JSON.parse(b.toString('utf8')); return v && typeof v === 'object' ? v : null; } catch { return null; }
}

const sent = new Map();   // the phone's own id for a message → what came of it: a retry after a lost reply is not a second message
function sendMessage(b) {
  const id = String(b.session || ''); const once = `${id}/${String(b.once || '')}`;
  if (!ID.test(id)) return { ok: false, why: 'no such session' };
  if (b.once && sent.has(once)) return sent.get(once);
  const r = require('./phoneinbox').leave(id, b.text, Array.isArray(b.files) ? b.files : []);
  if (r.ok && b.once) { sent.set(once, r); if (sent.size > 200) sent.delete(sent.keys().next().value); }
  return r;
}
function answer(b) {
  const d = require('./decisions').get(b.id);
  if (!d || d.sessionId !== b.session) return { ok: false, why: 'that question is gone' };
  const text = String(b.text || '').trim();
  if (!text) return { ok: false, why: 'the answer is empty' };
  const r = require('./decisions').resolve(d.id, text, { surface: 'phone', sig: d.sig });
  return { ok: r.ok, ...(r.ok ? {} : { why: r.why }) };
}
function interrupt(b) {
  const id = String(b.session || '');
  return ID.test(id) ? require('./phoneinbox').askStop(id) : { ok: false, why: 'no such session' };
}
const POSTS = { '/api/send': sendMessage, '/api/interrupt': interrupt, '/api/answer': answer, '/api/password': (b) => require('./phoneaccess').setPassword(b.password) };

let known = null;
/** The keys LAIN holds, so none is ever shown. Read again when the settings change: this page can outlive many of them. */
function learnSecrets() {
  const config = require('./config'); const now = stamp(config.configFile());
  if (now === known) return;
  try { require('./redact').registerFrom(config.load()); known = now; } catch { /* the pattern pass still runs */ }
}

function handler(hosts, background) {
  const access = require('./phoneaccess');
  return (req, res) => {
    const send = (code, body, type = 'application/json; charset=utf-8', extra = {}) => {
      res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin', ...extra });
      res.end(req.method === 'HEAD' ? undefined : typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    try {
      if (!hosts().includes(String(req.headers.host || '').toLowerCase())) return send(421, { error: 'wrong host' });
      const url = new URL(req.url, 'http://lain');
      const upload = url.pathname === '/api/attach';
      if (req.method === 'POST' && url.pathname === '/api/unlock') {
        // JSON ONLY: another site's page cannot send that type without asking first, so it cannot guess codes.
        if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return send(415, { error: 'send JSON' }, undefined, { connection: 'close' });
        bodyOf(req).then((b) => {
          const r = access.unlock(b && b.password);
          return r.ok ? send(200, { key: r.key, password: r.password }) : send(r.code, { error: r.why });
        }).catch((e) => { if (!res.headersSent) send(500, { error: require('./redact').text(e.message) }); });
        return undefined;
      }
      if (background && req.method === 'POST' && url.pathname === '/api/stop') {
        if (!access.same(req.headers['x-lain-key'], access.key())) return send(403, { error: 'not allowed' }, undefined, { connection: 'close' });
        res.once('close', background.stop);
        return send(200, { ok: true }, undefined, { connection: 'close' });
      }
      if (req.method === 'POST' && (upload || Object.hasOwn(POSTS, url.pathname))) {
        if (!access.same(req.headers['x-lain-key'], access.key())) return send(403, { error: 'this device has to unlock again' }, undefined, { connection: 'close' });
        if (upload) {
          const inbox = require('./phoneinbox'); const id = url.searchParams.get('session') || '';
          if (!ID.test(id)) return send(409, { error: 'no such session' }, undefined, { connection: 'close' });
          bytesOf(req, inbox.MAX_FILE).then((b) => {
            if (!b) return send(413, { error: `the file is larger than ${inbox.MAX_FILE / 1048576} MB` }, undefined, { connection: 'close' });
            const r = inbox.attach(id, url.searchParams.get('name'), b);
            return r.ok ? send(200, r) : send(409, { error: r.why });
          }).catch((e) => { if (!res.headersSent) send(500, { error: require('./redact').text(e.message) }); });
          return undefined;
        }
        bodyOf(req).then((b) => {
          if (!b) return send(400, { error: 'that message could not be read' }, undefined, { connection: 'close' });
          const r = POSTS[url.pathname](b);
          return r.ok ? send(200, { ok: true }) : send(409, { error: r.why });
        }).catch((e) => { if (!res.headersSent) send(500, { error: require('./redact').text(e.message) }); });
        return undefined;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { error: 'not allowed' });
      if (url.pathname === '/') {
        const nonce = crypto.randomBytes(16).toString('base64');
        return send(200, require('./phonepage').html(nonce), 'text/html; charset=utf-8', { 'content-security-policy': `default-src 'none'; connect-src 'self'; img-src 'self' data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
      }
      if (url.pathname === '/api/ping') return send(200, { lainPhone: true, unlock: true, home: homeTag(), ...(background ? { background: true, build: background.build } : {}) });
      if (url.pathname === '/api/picture') {
        const pic = picture(url.searchParams.get('session') || '', { name: url.searchParams.get('name'), key: url.searchParams.get('key') });
        return pic ? send(200, pic.buf, pic.mime, { 'cache-control': 'private, max-age=86400, immutable' }) : send(404, { error: 'no such picture' });
      }
      const body = url.pathname === '/api/state' ? overview() : url.pathname === '/api/session' ? sessionDetail(url.searchParams.get('id')) : undefined;
      if (body === undefined) return send(404, { error: 'not found' });
      if (body === null) return send(404, { error: 'no such session' });
      learnSecrets();
      const text = JSON.stringify(clean(body));
      const etag = `"${crypto.createHash('sha1').update(text).digest('base64url')}"`;
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, { etag, 'cache-control': 'no-store' }); return res.end(); }
      return send(200, text, undefined, { etag });
    } catch (e) { return res.headersSent ? res.end() : send(500, { error: require('./redact').text(e.message) }); }
  };
}

/** Which address to listen on: the ZeroTier one, or the private/loopback address the person named. */
function pickHost(host, interfaces = os.networkInterfaces()) {
  const net = require('./connectivity');
  if (!host) {
    const zt = net.endpoints({ interfaces }).zerotier[0];
    return zt ? { ok: true, host: new URL(zt).hostname } : { ok: false, why: 'no ZeroTier address on this computer — start ZeroTier, join your network and authorise this device (`zerotier-cli listnetworks` should say OK)' };
  }
  const h = String(host);
  const zerotier = net.endpoints({ interfaces }).zerotier.some((u) => new URL(u).hostname === h);
  if (zerotier || /^127\.\d+\.\d+\.\d+$/.test(h) || (/^\d+\.\d+\.\d+\.\d+$/.test(h) && (net.isPrivate4(h) || net.isCgnat(h)))) return { ok: true, host: h };
  return { ok: false, why: `${h} is not a private address — anyone who reaches this page can read it, so it only listens on ZeroTier, a private network or 127.0.0.1` };
}

function start({ host = null, port = PORT, interfaces, background = null } = {}) {
  const at = pickHost(host, interfaces);
  if (!at.ok) return Promise.resolve(at);
  learnSecrets();
  let key;
  try { const access = require('./phoneaccess'); key = access.key(); access.code(); } catch (e) { return Promise.resolve({ ok: false, why: e.message }); }
  return new Promise((resolve) => {
    let hosts = [];
    const server = http.createServer(handler(() => hosts, background));
    server.once('error', (e) => resolve({ ok: false, code: e.code, host: at.host, why: e.code === 'EADDRINUSE' ? `port ${port} on ${at.host} is already in use — try \`lain phone --port ${Number(port) + 1}\`` : e.message }));
    server.listen(port, at.host, () => {
      const p = server.address().port;
      hosts = [`${at.host}:${p}`];
      resolve({ ok: true, host: at.host, port: p, url: `http://${at.host}:${p}/`, key, server, close: () => new Promise((r) => { server.close(() => r()); if (server.closeAllConnections) server.closeAllConnections(); }) });
    });
  });
}

/** What already holds that port, when it is this same page: { lainPhone, unlock, background, build }. A page from before the code existed has no `unlock`. */
async function ping(url) {
  try { const r = await (await fetch(`${url}api/ping`, { signal: AbortSignal.timeout(1500) })).json(); return r.lainPhone === true ? r : null; } catch { return null; }
}

/** WHICH LAIN HOME A PAGE SERVES: a test run's page holding the real port showed an empty list and took no message (2026-12-21). */
const homeTag = () => crypto.createHash('sha1').update(path.resolve(require('./config').configDir())).digest('base64url').slice(0, 12);
/** A page needs its home's key to check senders: when the home is gone (a deleted test home), so is the page. */
const homeGone = () => !fs.existsSync(path.join(require('./config').configDir(), 'phone.key'));

/** Which code a page runs: a page left running from before an update is replaced, not reused. */
const build = () => crypto.createHash('sha1').update(fs.readdirSync(__dirname).filter((f) => /^phone.*\.js$/.test(f)).sort().map((f) => stamp(path.join(__dirname, f))).join()).digest('base64url').slice(0, 12);
const until = async (look, tries = 50) => { for (let i = 0; i < tries; i++) { const v = await look(); if (v) return v; await new Promise((r) => setTimeout(r, 150)); } return null; };

/** End the page running in the background. One held by a terminal ends there, with Ctrl+C. */
async function stop({ host, port = PORT } = {}) {
  const at = pickHost(host); if (!at.ok) return at;
  const url = `http://${at.host}:${port}/`; const other = await ping(url);
  if (!other) return { ok: false, why: 'the phone page is not running' };
  if (!other.background) return { ok: false, why: 'this phone page belongs to another terminal — press Ctrl+C in the one running `lain phone`, or quit the LAIN that opened it' };
  try { await fetch(`${url}api/stop`, { method: 'POST', headers: { 'x-lain-key': require('./phoneaccess').key() }, body: '{}', signal: AbortSignal.timeout(3000) }); } catch { /* it may go before it answers */ }
  return await until(async () => !(await ping(url)), 20) ? { ok: true } : { ok: false, why: 'the phone page did not stop' };
}

/** Find the page already running, or start it as its own process (phoneserver.js): no terminal holds it, and closing LAIN leaves it up. */
async function open({ host, port = PORT, waitTries = 60 } = {}) {
  // A TEST RUN NEVER PUTS A PAGE ON THE PERSON'S NETWORK: it would outlive its throwaway home and hold the real port.
  if (process.env.LAIN_NO_PHONE === '1') return { ok: false, why: 'the phone page is off in this run (LAIN_NO_PHONE=1)' };
  const at = pickHost(host); if (!at.ok) return at;
  const url = `http://${at.host}:${port}/`; const hint = firewallHint({ host: at.host, port });
  let other = await ping(url);
  // ANOTHER LAIN HOME'S PAGE is not this one, whatever its code: it ends by itself once that home is deleted.
  if (other && other.home && other.home !== homeTag()) {
    if (other.background && await until(async () => !(await ping(url)), waitTries)) other = null;
    else return { ok: false, why: `port ${port} on ${at.host} holds a phone page for another LAIN home (a test run or a copy) — end it with \`pkill -f phoneserver.js\`, then try again` };
  }
  if (other && !other.unlock) return { ok: false, why: 'the phone page that is running is from an older LAIN — stop that `lain phone`, then try again' };
  if (other && (!other.background || other.build === build())) return { ok: true, url, already: true, held: !other.background, hint };
  if (other) { const gone = await stop({ host, port }); if (!gone.ok) return gone; }
  const probe = await start({ host, port });   // what would go wrong is said here: the process itself has nobody to tell
  if (!probe.ok) return probe;
  await probe.close();
  require('child_process').spawn(process.execPath, [require.resolve('./phoneserver'), String(port), at.host], { cwd: os.homedir(), detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
  return await until(() => ping(url)) ? { ok: true, url, hint } : { ok: false, why: 'the phone page did not start' };
}

/** STARTS WITH LAIN (person, 2026-12-21: "not auto start"), once the phone has been set up in this home; quiet either way. */
function autoStart({ delayMs = 4000, openFn = open } = {}) {
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      if (homeGone()) return resolve(null);
      Promise.resolve().then(() => openFn()).then(resolve, () => resolve(null));
    }, delayMs);
    if (t.unref) t.unref();
  });
}

/** How long it stays up, for whoever just opened it. */
const stays = (r) => (r.held ? 'This page stops when the terminal or LAIN that opened it closes. End it there, then run this again to keep it in the background.' : 'It runs in the background: you can close this terminal. `lain phone stop` or `/phone stop` ends it.');

/** What lets a device in: the QR code carries the key, so it is as private as the code beside it. */
function invitation(base, { color = true, wordsFirst = false } = {}) {
  const access = require('./phoneaccess'); const code = access.code();
  const qr = `${require('./qr').terminal(`${base}#k=${access.key()}`, { color })}\n`;
  const words = `  Code: ${code.slice(0, 4)} ${code.slice(4)}${access.hasPassword() ? '  (your own password works too)' : ''}\n  Open ${base} with ZeroTier on and enter the code, or scan the QR code.\n  Keep both private: they let a device send messages to LAIN on this computer.\n`;
  return wordsFirst ? `${words}${qr}` : `\n${qr}\n${words}`;
}

/** The firewall is the usual reason a phone cannot connect, and only root can read its rules: say the exact fix. */
function firewallHint({ host, port, interfaces = os.networkInterfaces(), conf = '/etc/ufw/ufw.conf' }) {
  let on = false;
  try { on = /^ENABLED=yes/m.test(fs.readFileSync(conf, 'utf8')); } catch { /* no ufw */ }
  const nic = Object.keys(interfaces).find((n) => (interfaces[n] || []).some((a) => a.address === host));
  return on && nic && !host.startsWith('127.') ? `  If the phone cannot connect, the ufw firewall is blocking it. Allow it once:\n    sudo ufw allow in on ${nic} to any port ${port} proto tcp\n` : '';
}

/** `lain phone [stop] [--port N] [--host H]` — returns at once; the page stays up. Run again, it shows the code of the one running. */
async function cli({ port, host, action } = {}) {
  const want = port === undefined ? PORT : Number(port);
  if (!Number.isInteger(want) || want < 1024 || want > 65535) { process.stderr.write('lain phone: --port is 1024–65535\n'); return 2; }
  const r = action === 'stop' ? await stop({ host, port: want }) : await open({ host, port: want });
  if (!r.ok) { process.stderr.write(`lain phone: ${r.why}\n`); return 1; }
  process.stdout.write(action === 'stop' ? 'The phone page is stopped.\n' : `${invitation(r.url, { color: Boolean(process.stdout.isTTY) })}${r.hint}  ${stays(r)}\n`);
  return 0;
}

module.exports = { start, open, stop, autoStart, homeTag, homeGone, stays, build, cli, overview, sessionDetail, transcript, pickHost, invitation, firewallHint, PORT };
