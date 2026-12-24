'use strict';

/** THE PHONE PAGE (phone.js, phonepage.js, qr.js) — `lain phone`: over ZeroTier; reading has no password, sending needs the QR code, the 8-digit code or the person's password. */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { test } = require('../helpers');

const ZT = { zt4abc: [{ address: '192.168.196.154', family: 'IPv4', internal: false }], enp7s0: [{ address: '192.168.100.4', family: 'IPv4', internal: false }] };

function get(url, { method = 'GET', headers = {}, body: data = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => { let body = ''; res.on('data', (c) => { body += c; }); res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body })); });
    req.on('error', reject); req.end(data);
  });
}

module.exports = async function () {
  const phone = require('../../src/phone');
  const config = require('../../src/config');
  const journal = require('../../src/sessionjournal');

  await test('PHONE: it listens on the ZeroTier address by itself, and says so plainly when there is none', () => {
    assert.deepStrictEqual(phone.pickHost(null, ZT), { ok: true, host: '192.168.196.154' });
    const none = phone.pickHost(null, { enp7s0: ZT.enp7s0 });
    assert.strictEqual(none.ok, false);
    assert.match(none.why, /no ZeroTier address/);
  });

  await test('PHONE: with no password, every-interface and public addresses are refused even when asked for', () => {
    for (const h of ['0.0.0.0', '::', '8.8.8.8', 'example.com']) assert.strictEqual(phone.pickHost(h, ZT).ok, false, h);
    for (const h of ['127.0.0.1', '192.168.100.4', '10.1.2.3']) assert.strictEqual(phone.pickHost(h, ZT).ok, true, h);
  });

  await test('PHONE: the firewall hint names the ZeroTier interface and port, only when ufw is on', () => {
    const conf = path.join(config.configDir(), 'ufw-test.conf');
    fs.mkdirSync(config.configDir(), { recursive: true });
    fs.writeFileSync(conf, 'ENABLED=yes\n');
    assert.match(phone.firewallHint({ host: '192.168.196.154', port: 20791, interfaces: ZT, conf }), /sudo ufw allow in on zt4abc to any port 20791 proto tcp/);
    fs.writeFileSync(conf, 'ENABLED=no\n');
    assert.strictEqual(phone.firewallHint({ host: '192.168.196.154', port: 20791, interfaces: ZT, conf }), '');
  });

  await test('PHONE: the journal reads as a conversation — one row per call, text joined, the ending named', () => {
    const items = phone.transcript([
      { type: 'turn.begin', at: 10000 },
      { type: 'phase', at: 10001 },
      { type: 'text', at: 10002, text: 'Look' }, { type: 'text', at: 10003, text: 'ing.' },
      { type: 'tool.start', at: 10004, id: 'a', name: 'shell', target: 'ls' },
      { type: 'tool.start', at: 10004, id: 'a', name: 'shell', target: 'ls', word: 'Running List files' },
      { type: 'tool.end', at: 10009, id: 'a', ok: true }, { type: 'tool.end', at: 10009, id: 'a', ok: true, ms: 5 },
      { type: 'tool.start', at: 10010, id: 'b', name: 'grep', target: 'x' },
      { type: 'turn.end', at: 12000, outcome: 'provider', reason: 'limit reached' },
      { type: 'turn.begin', at: 20000, asked: 'and now?' },
      { type: 'tool.start', at: 20001, id: 'c', name: 'shell', target: 'sleep' },
    ], [{ startedAt: new Date(10500).toISOString(), userInput: 'fix it' }]);
    assert.deepStrictEqual(items.map((i) => i.kind), ['user', 'text', 'tool', 'tool', 'end', 'user', 'tool']);
    assert.strictEqual(items[0].text, 'fix it');
    assert.strictEqual(items[1].text, 'Looking.');
    assert.deepStrictEqual([items[2].word, items[2].ms, items[2].ok], ['Running List files', 5, true]);
    assert.strictEqual(items[3].ok, false, 'a call left behind by a finished turn is not still running');
    assert.deepStrictEqual([items[4].ok, items[4].text, items[4].ms], [false, 'limit reached', 2000]);
    assert.strictEqual(items[5].text, 'and now?', 'the prompt of a turn still running comes from the journal');
    assert.strictEqual(items[6].ok, null, 'the current call is running');
  });

  const id = '20260101-000000-phon';
  const dir = config.sessionsDir();
  const write = (over = {}) => { fs.mkdirSync(path.join(dir, '.journal'), { recursive: true }); fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, cwd: '/tmp/shop', title: 'Fix the cart', turns: [{ userInput: 'hi' }], messages: [], plan: { steps: [{ text: 'saved step', status: 'active' }] }, ...over })); };

  await test('PHONE: the server shows sessions, answers 304 when nothing changed, and its reading routes take no writes', async () => {
    write();
    fs.writeFileSync(journal.fileOf(id), [
      { type: 'turn.begin', at: Date.now(), seq: 1, asked: 'my api_key=abcdefghijklmnop1234567890' },
      { type: 'plan', at: Date.now() + 5000, seq: 2, steps: [{ text: 'live step', status: 'done' }] },
    ].map((e) => `${JSON.stringify(e)}\n`).join(''));
    const s = await phone.start({ host: '127.0.0.1', port: 0 });
    try {
      assert.ok(s.ok, s.why);
      const page = await get(s.url);
      assert.strictEqual(page.code, 200);
      assert.match(page.headers['content-security-policy'], /default-src 'none'/);
      const state = await get(`${s.url}api/state`);
      const row = JSON.parse(state.body).sessions.find((x) => x.id === id);
      assert.strictEqual(row.title, 'Fix the cart');
      assert.deepStrictEqual(row.plan, { done: 1, total: 1 }, 'the list counts the live plan too');
      const one = await get(`${s.url}api/session?id=${id}`);
      const d = JSON.parse(one.body);
      assert.strictEqual(d.project, 'shop');
      assert.strictEqual(d.state, 'lost', 'a turn whose process is gone is not shown as working');
      assert.deepStrictEqual(d.plan, [{ text: 'live step', status: 'done' }], 'the newer plan wins');
      assert.ok(!one.body.includes('abcdefghijklmnop1234567890'), 'a credential never reaches the phone');
      assert.strictEqual((await get(`${s.url}api/session?id=${id}`, { headers: { 'if-none-match': one.headers.etag } })).code, 304);
      for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) assert.strictEqual((await get(`${s.url}api/state`, { method })).code, 405, method);
    } finally { await s.close(); }
  });

  await test('PHONE: another host name (DNS rebinding) and a path as an id are refused; no page elsewhere may read it', async () => {
    const s = await phone.start({ host: '127.0.0.1', port: 0 });
    try {
      assert.strictEqual((await get(`${s.url}api/state`, { headers: { host: 'evil.example' } })).code, 421);
      for (const bad of ['../config', '..%2F..%2Fcredentials', '.lease/x', '']) assert.strictEqual((await get(`${s.url}api/session?id=${bad}`)).code, 404, bad);
      assert.strictEqual((await get(`${s.url}api/state`)).headers['access-control-allow-origin'], undefined);
    } finally { await s.close(); }
  });

  await test('PHONE: sending needs the key, reaches only a listening terminal, and a retry is not a second message', async () => {
    const inbox = require('../../src/phoneinbox');
    const s = await phone.start({ host: '127.0.0.1', port: 0 });
    const app = { session: { id } }; const got = []; let free = false; let stop = () => {};
    const post = (p, body, key = s.key) => get(`${s.url}api/${p}`, { method: 'POST', headers: { 'x-lain-key': key }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    try {
      assert.match(s.key, /^[A-Za-z0-9_-]{22}$/);
      assert.ok(!phone.invitation(s.url, { color: false }).includes(s.key), 'the key is in the QR code, never in the text');
      if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(config.configDir(), 'phone.key')).mode & 0o77, 0, 'the key is private');
      assert.ok(!(await get(`${s.url}api/session?id=${id}`)).body.includes(s.key) && !(await get(s.url)).body.includes(s.key), 'reading never reveals it');
      assert.strictEqual((await post('send', { session: id, text: 'hi' })).code, 409, 'nobody is listening');
      stop = inbox.listen(app, { ready: () => free, take: (t) => got.push(t) });
      for (const bad of ['', 'x', 'A'.repeat(22)]) assert.strictEqual((await post('send', { session: id, text: 'hi' }, bad)).code, 403);
      assert.strictEqual((await post('send', 'not json')).code, 400);
      assert.strictEqual((await post('send', { session: '../x', text: 'hi' })).code, 409);
      assert.strictEqual((await post('send', { session: id, text: '  ' })).code, 409);
      assert.strictEqual((await post('send', { session: id, text: 'go on', once: 'a' })).code, 200);
      assert.strictEqual((await post('send', { session: id, text: 'go on', once: 'a' })).code, 200);
      const d = JSON.parse((await get(`${s.url}api/session?id=${id}`)).body);
      assert.strictEqual(d.canSend, true);
      assert.deepStrictEqual(d.waiting.map((m) => m.text), ['go on']);
      await new Promise((r) => setTimeout(r, 900));
      assert.deepStrictEqual(got, [], 'it waits while the terminal is not ready');
      free = true; await new Promise((r) => setTimeout(r, 900));
      assert.deepStrictEqual(got, ['go on']);
      assert.deepStrictEqual(inbox.waiting(id), []);
      stop();
      assert.strictEqual(inbox.listening(id), false, 'a closed terminal stops being offered');
    } finally { stop(); await s.close(); }
  });

  await test('PHONE: Stop needs the key and running work, reaches the terminal once, and a stale press is ignored', async () => {
    const inbox = require('../../src/phoneinbox');
    const s = await phone.start({ host: '127.0.0.1', port: 0 });
    const press = (session = id, key = s.key) => get(`${s.url}api/interrupt`, { method: 'POST', headers: { 'x-lain-key': key }, body: JSON.stringify({ session }) });
    const canStop = async () => JSON.parse((await get(`${s.url}api/session?id=${id}`)).body).canStop;
    const wait = () => new Promise((r) => setTimeout(r, 900));
    let busy = false; let stops = 0; let stop = () => {};
    try {
      assert.strictEqual((await press()).code, 409, 'nobody is listening');
      stop = inbox.listen({ session: { id } }, { ready: () => true, take() {}, busy: () => busy, stop: () => { stops++; busy = false; } });
      assert.strictEqual(await canStop(), false);
      assert.strictEqual((await press()).code, 409, 'nothing is running');
      busy = true; await wait();
      assert.strictEqual(await canStop(), true);
      assert.strictEqual((await press(id, 'no')).code, 403);
      assert.strictEqual((await press('../x')).code, 409);
      assert.strictEqual((await press()).code, 200);
      await wait();
      assert.strictEqual(stops, 1);
      assert.strictEqual(await canStop(), false);
      busy = true;
      fs.writeFileSync(path.join(inbox.dir(), `${id}.stop`), JSON.stringify({ at: Date.now() - 60000 }));
      await wait();
      assert.strictEqual(stops, 1, 'an old press does not stop new work');
    } finally { stop(); await s.close(); }
  });

  await test('PHONE: a browser without the QR code unlocks with the code or the password; guessing is slowed; reset shuts every device out', async () => {
    const access = require('../../src/phoneaccess');
    const s = await phone.start({ host: '127.0.0.1', port: 0 });
    const post = (p, password, headers = {}) => get(`${s.url}api/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ password }) });
    try {
      const code = access.code();
      assert.match(code, /^\d{8}$/);
      const told = phone.invitation(s.url, { color: false });
      assert.ok(told.includes(`${code.slice(0, 4)} ${code.slice(4)}`), 'the terminal shows it');
      assert.ok(!(await get(s.url)).body.includes(code) && !(await get(`${s.url}api/state`)).body.includes(code), 'the page does not');
      assert.strictEqual((await post('unlock', code, { 'content-type': 'text/plain' })).code, 415, 'a page elsewhere cannot guess');
      const first = await post('unlock', `${code.slice(0, 4)} ${code.slice(4)}`);
      assert.deepStrictEqual(JSON.parse(first.body), { key: s.key, password: false });
      assert.strictEqual((await post('password', 'my own words')).code, 403, 'a password is set only from an unlocked device');
      assert.strictEqual((await post('password', 'short', { 'x-lain-key': s.key })).code, 409);
      assert.strictEqual((await post('password', 'my own words', { 'x-lain-key': s.key })).code, 200);
      const file = path.join(config.configDir(), 'phone.access');
      assert.ok(!fs.readFileSync(file, 'utf8').includes('my own words'), 'only a hash is kept');
      if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o77, 0);
      assert.strictEqual(JSON.parse((await post('unlock', 'my own words')).body).key, s.key);
      assert.strictEqual((await post('unlock', code)).code, 200, 'the code still works');
      access.reset();
      assert.strictEqual((await post('password', 'my own words', { 'x-lain-key': s.key })).code, 403, 'a remembered device is out, with the page still running');
      for (let i = 0; i < 5; i++) assert.strictEqual((await post('unlock', 'my own words')).code, 403);
      assert.strictEqual((await post('unlock', access.code())).code, 429, 'even the right code waits');
      assert.strictEqual(access.unlock(access.code(), Date.now() + 61_000).ok, true);
    } finally { await s.close(); }
  });

  await test('PHONE: /phone shows the address and code, reset changes the code, and an older page is named', async () => {
    const access = require('../../src/phoneaccess'); const { REGISTRY } = require('../../src/commands');
    const real = phone.open; let out = '';
    const type = async (...args) => { out = ''; await REGISTRY.get('/phone').run({ render: { write: (s) => { out += s; } } }, { args }); return out.replace(/\x1b\[[0-9;]*m/g, ''); };
    const shown = () => access.code().replace(/^(\d{4})/, '$1 ');
    try {
      phone.open = async () => ({ ok: true, url: 'http://192.168.196.154:20791/', already: true, hint: '' });
      const before = await type();
      assert.ok(before.includes(shown()) && before.includes('http://192.168.196.154:20791/'), before);
      const old = shown(); const after = await type('reset');
      assert.ok(shown() !== old && after.includes(shown()) && !after.includes(old));
      phone.open = async () => ({ ok: false, why: 'from an older LAIN' });
      assert.match(await type(), /older LAIN/);
    } finally { phone.open = real; }
  });

  await test('PHONE: the page runs as its own process: opening returns, a second open finds it, only the key stops it', async () => {
    const at = { host: '127.0.0.1', port: await new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); }) };
    try {
      const r = await phone.open(at);
      assert.ok(r.ok && !r.already, r.why);
      assert.match(phone.stays(r), /close this terminal/);
      const again = await phone.open(at);
      assert.deepStrictEqual([again.ok, again.already, again.held], [true, true, false]);
      assert.strictEqual((await get(`${r.url}api/stop`, { method: 'POST', headers: { 'x-lain-key': 'x' }, body: '{}' })).code, 403);
      assert.strictEqual((await phone.stop(at)).ok, true);
      assert.match((await phone.stop(at)).why, /not running/);
    } finally { await phone.stop(at); }
    const held = await phone.start(at);
    try {
      assert.strictEqual((await phone.open(at)).held, true, 'a page a terminal holds is said to be one');
      assert.match((await phone.stop(at)).why, /another terminal/);
    } finally { await held.close(); }
  });

  await test('PHONE: a page left by another LAIN home (a test run) is never reused, and goes when that home is deleted', async () => {
    const os = require('os'); const { spawn } = require('child_process');
    const port = await new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
    const at = { host: '127.0.0.1', port }; const url = `http://127.0.0.1:${port}/`;
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'lain-phone-stray-'));
    const stray = spawn(process.execPath, [require.resolve('../../src/phoneserver'), String(port), '127.0.0.1'], { env: { ...process.env, LAIN_CONFIG_DIR: other, LAIN_HOME: other }, stdio: 'ignore' });
    try {
      let ping = null;
      for (let i = 0; i < 60 && !ping; i++) { try { ping = JSON.parse((await get(`${url}api/ping`, { headers: { host: `127.0.0.1:${port}` } })).body); } catch { await new Promise((r) => setTimeout(r, 100)); } }
      assert.ok(ping && ping.home && ping.home !== phone.homeTag(), 'the stray page names its own home');
      const refused = await phone.open({ ...at, waitTries: 3 });
      assert.strictEqual(refused.ok, false); assert.match(refused.why, /another LAIN home/);
      fs.rmSync(other, { recursive: true, force: true });
      const r = await phone.open(at);
      assert.ok(r.ok && !r.already, r.why);
      assert.strictEqual(JSON.parse((await get(`${url}api/ping`, { headers: { host: `127.0.0.1:${port}` } })).body).home, phone.homeTag(), 'this home\'s page took the port');
    } finally { stray.kill(); fs.rmSync(other, { recursive: true, force: true }); await phone.stop(at); }
  });

  await test('PHONE: a test run never starts a page, and LAIN starts it by itself only where the phone was set up', async () => {
    const alive = setInterval(() => {}, 1000);   // autoStart's timer is unref'd (it must never hold LAIN open), so the test holds the loop
    try { await autoStartChecks(); } finally { clearInterval(alive); }
  });

  async function autoStartChecks() {
    process.env.LAIN_NO_PHONE = '1';
    try { assert.match((await phone.open({ host: '127.0.0.1', port: 1 })).why, /off in this run/); } finally { delete process.env.LAIN_NO_PHONE; }
    require('../../src/phoneaccess').key();
    let opened = 0; const openFn = async () => { opened++; return { ok: true }; };
    assert.deepStrictEqual(await phone.autoStart({ delayMs: 0, openFn }), { ok: true }); assert.strictEqual(opened, 1);
    const os = require('os'); const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'lain-phone-none-'));
    const was = process.env.LAIN_CONFIG_DIR; process.env.LAIN_CONFIG_DIR = empty;
    try { assert.strictEqual(await phone.autoStart({ delayMs: 0, openFn }), null); assert.strictEqual(opened, 1, 'no phone set up: nothing starts'); } finally { if (was === undefined) delete process.env.LAIN_CONFIG_DIR; else process.env.LAIN_CONFIG_DIR = was; fs.rmSync(empty, { recursive: true, force: true }); }
    assert.strictEqual(await phone.autoStart({ delayMs: 0, openFn: async () => { throw new Error('no ZeroTier'); } }), null, 'a failure stays quiet');
  }

  await test('PHONE: messages sent in the same millisecond keep their order', () => {
    const inbox = require('../../src/phoneinbox');
    const stop = inbox.listen({ session: { id } }, { ready: () => false, take() {} });
    try {
      const said = Array.from({ length: 12 }, (_, i) => `m${i}`);
      for (const t of said) assert.ok(inbox.leave(id, t).ok);
      const left = inbox.waiting(id);
      assert.deepStrictEqual(left.map((m) => m.text), said);
      for (const m of left) fs.unlinkSync(m.file);
    } finally { stop(); }
  });

  await test('PHONE: an image and a file are kept for the session and named in the message; paths and lies are not', async () => {
    const inbox = require('../../src/phoneinbox'); const images = require('../../src/images');
    const s = await phone.start({ host: '127.0.0.1', port: 0 });
    const got = []; let stop = () => {};
    const call = (p, body, key = s.key) => get(`${s.url}api/${p}`, { method: 'POST', headers: { 'x-lain-key': key }, body });
    const up = (name, body, key) => call(`attach?session=${id}&name=${encodeURIComponent(name)}`, body, key);
    const say = (files, text = '') => call('send', JSON.stringify({ session: id, text, files }));
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]);
    try {
      assert.strictEqual((await up('a.png', png)).code, 409, 'nobody is listening');
      stop = inbox.listen({ session: { id } }, { ready: () => true, take: (t) => got.push(t) });
      assert.strictEqual((await up('a.png', png, 'no')).code, 403);
      assert.strictEqual((await up('a.txt', '')).code, 409, 'an empty file');
      assert.strictEqual((await up('big.bin', Buffer.alloc(inbox.MAX_FILE + 1))).code, 413);
      const name = async (n, b) => JSON.parse((await up(n, b)).body).name;
      const pic = await name('photo.jpg', png);
      assert.match(pic, /^image-\d+\.png$/, 'the bytes decide the type, not the name');
      const doc = await name('../../evil]\n.txt', 'hello');
      assert.strictEqual(doc, 'evil__.txt');
      assert.strictEqual(await name('../../evil]\n.txt', 'again'), 'evil__-2.txt', 'nothing is overwritten');
      const fake = await name('fake.png', 'not a picture');
      for (const bad of ['../../config.json', 'missing.txt', '..', '']) assert.strictEqual((await say([bad], 'x')).code, 409, bad);
      assert.strictEqual((await say([pic, doc], 'see these')).code, 200);
      assert.strictEqual((await say([pic, fake])).code, 200, 'no words are needed');
      await new Promise((r) => setTimeout(r, 900));
      const at = (n) => path.join(images.dir(id), n);
      assert.deepStrictEqual(got, [`see these\n[Image #1: ${at(pic)}]\n[File: ${at(doc)}]`, `[Image #1: ${at(pic)}]\n[File: ${at(fake)}]`], 'a file only called .png is not sent as a picture');
      assert.deepStrictEqual(images.refs(got[0]).map((r) => r.mime), ['image/png'], 'the model receives the picture');
      assert.strictEqual(fs.readFileSync(at(doc), 'utf8'), 'hello');
    } finally { stop(); await s.close(); fs.rmSync(images.dir(id), { recursive: true, force: true }); }
  });

  await test('PHONE: a picture opens from its own attachments folder; other files, links and paths do not', async () => {
    const images = require('../../src/images');
    const s = await phone.start({ host: '127.0.0.1', port: 0 });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]);
    const look = (name, session = id) => get(`${s.url}api/picture?session=${encodeURIComponent(session)}&name=${encodeURIComponent(name)}`);
    try {
      const file = images.save(png, 'image/png', id); const d = path.dirname(file);
      const r = await look(path.basename(file));
      assert.deepStrictEqual([r.code, r.headers['content-type'], r.headers['cross-origin-resource-policy']], [200, 'image/png', 'same-origin']);
      fs.writeFileSync(path.join(d, 'secret.png'), 'not a picture');
      fs.writeFileSync(path.join(d, '..', 'outside.png'), png);
      const bad = ['secret.png', 'gone.png', '../outside.png', '..\\outside.png', '..', '.', ''];
      if (process.platform !== 'win32') { fs.symlinkSync(path.join(d, '..', 'outside.png'), path.join(d, 'link.png')); bad.push('link.png'); }
      for (const n of bad) assert.strictEqual((await look(n)).code, 404, n);
      for (const sid of ['..', '../x', '']) assert.strictEqual((await look('outside.png', sid)).code, 404, sid);
      assert.match((await get(s.url)).headers['content-security-policy'], /img-src 'self' data:;/);
    } finally { await s.close(); fs.rmSync(images.dir(id), { recursive: true, force: true }); fs.rmSync(path.join(images.dir(id), '..', 'outside.png'), { force: true }); }
  });

  await test('PHONE: pictures LAIN makes, opens or names are shown; ones only listed, fakes and unshown files are not', async () => {
    const { tmpdir } = require('../helpers'); const j = journal; const pid = `${id}p`;
    const cwd = tmpdir('phone-pics-'); const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]);
    const put = (n, b = png, old = false) => { const f = path.join(cwd, n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); if (old) fs.utimesSync(f, 1000, 1000); return f; };
    put('old.png', png, true); put('named one.png', png, true); put('private.png', png, true); put('out/new.png'); const abs = put('out/abs.png'); put('fake.png', 'words');
    const ctx = { startedAt: { a: Date.now(), b: Date.now() } };
    const end = (e) => j.fromTurnEvent({ type: 'tool_result', isError: false, ...e }, ctx, cwd);
    const shell = end({ id: 'a', name: 'shell', input: { command: 'cd out && draw new.png' }, output: `old.png\nfake.png\nsaved ${abs}` });
    assert.deepStrictEqual(shell.made.sort(), [abs, path.join(cwd, 'out', 'new.png')].sort(), 'made by it, not listed by it');
    const read = end({ id: 'b', name: 'read_file', input: { path: 'old.png' }, output: '' });
    assert.deepStrictEqual(read.made, [path.join(cwd, 'old.png')], 'opened, whatever its age');
    fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ id: pid, cwd, title: 'x', turns: [{ userInput: 'hi' }], messages: [] }));
    fs.writeFileSync(j.fileOf(pid), [{ type: 'turn.begin' }, { type: 'tool.start', id: 'a', name: 'shell', target: 'draw' }, shell, { type: 'text', text: 'See `named one.png`, fake.png and https://x.example/old.png.' }].map((e, i) => `${JSON.stringify({ at: 1000 + i, seq: i + 1, ...e })}\n`).join(''));
    const s = await phone.start({ host: '127.0.0.1', port: 0 });
    try {
      const d = JSON.parse((await get(`${s.url}api/session?id=${pid}`)).body);
      const pics = (kind) => d.items.find((x) => x.kind === kind).pics;
      assert.deepStrictEqual(pics('tool').map((p) => p.name).sort(), ['abs.png', 'new.png']);
      assert.deepStrictEqual(pics('text').map((p) => p.name), ['named one.png']);
      const open = (key, sid = pid) => get(`${s.url}api/picture?session=${sid}&key=${encodeURIComponent(key)}`);
      const ok = await open(pics('text')[0].key);
      assert.deepStrictEqual([ok.code, ok.headers['content-type']], [200, 'image/png']);
      for (const bad of ['0'.repeat(24), path.join(cwd, 'private.png'), 'private.png']) assert.strictEqual((await open(bad)).code, 404, bad);
      assert.strictEqual((await open(pics('text')[0].key, 'other')).code, 404, 'only through the session that shows it');
      fs.writeFileSync(path.join(cwd, 'named one.png'), 'now a secret');
      assert.strictEqual((await open(pics('text')[0].key)).code, 200, 'the copy, whatever became of the file');
      fs.unlinkSync(abs);
      const again = JSON.parse((await get(`${s.url}api/session?id=${pid}`)).body);
      assert.deepStrictEqual(again.items.map((x) => x.pics), d.items.map((x) => x.pics), 'a message keeps its pictures');
    } finally { await s.close(); fs.unlinkSync(path.join(dir, `${pid}.json`)); j.forget(pid); fs.rmSync(cwd, { recursive: true, force: true }); }
  });

  await test('PHONE: a picture is copied when it is shown, so the next one over the same file does not replace it', async () => {
    const { tmpdir } = require('../helpers'); const pictures = require('../../src/phonepictures');
    const cwd = tmpdir('phone-kept-'); const file = path.join(cwd, 'draw.png'); const kid = 'phone-kept';
    const put = (s) => fs.writeFileSync(file, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(s)]));
    const app = { session: { id: kid, cwd } }; const say = (type, more) => journal.note(app, { type, ...more });
    try {
      put('first'); say('turn.begin', { asked: 'draw' }); say('tool.end', { id: 'x', made: [file] }); say('text', { text: 'Here: `dr' }); journal.flushAll(); say('text', { text: 'aw.png`' }); say('turn.end', { outcome: 'completed' });
      put('second'); say('turn.begin', { asked: 'again' }); say('text', { text: 'Now `draw.png`' }); say('turn.end', { outcome: 'completed' });
      fs.unlinkSync(file); journal.flushAll();
      const items = phone.transcript(journal.read(kid, { limit: Infinity })); pictures.attach(items, cwd, kid);
      const texts = items.filter((x) => x.kind === 'text');
      assert.deepStrictEqual(texts.map((x) => x.pics.map((p) => fs.readFileSync(pictures.kept(kid, p.key)).subarray(8).toString())), [['first'], ['second']]);
      const key = texts[0].pics[0].key; assert.strictEqual(pictures.kept(kid, `../shown/${key}`), null);
      journal.forget(kid); assert.strictEqual(pictures.kept(kid, key), null, 'a deleted session takes them with it');
    } finally { journal.forget(kid); fs.rmSync(cwd, { recursive: true, force: true }); }
  });

  await test('PHONE: a picture a command makes in a Claude Code turn is kept with that step', async () => {
    const { tmpdir } = require('../helpers'); const rd = require('../../src/runtimedispatch');
    const inv = require('../../src/modelinventory'); const rc = require('../../src/runtimeconnections'); const cc = require('../../src/drivers/claudecode');
    const keep = [inv.codingSelection, rc.rowFor, cc.agent]; const cwd = tmpdir('phone-cc-'); const file = path.join(cwd, 'shot-42.png');
    const a = new (require('../../src/app').App)({ interactive: false, cwd });
    inv.codingSelection = () => ({ modelId: 'm', connectionId: 'runtime:claude-code:x' });
    rc.rowFor = () => ({ runtime: 'claude-code', roles: ['AGENT'], label: 'm', connectionId: 'runtime:claude-code:x' });
    cc.agent = async function* () {
      yield { type: 'runtime_tool', id: 'c1', name: 'mcp__lain__shell', input: { command: 'node draw.js' } };
      fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]));
      yield { type: 'runtime_tool_result', id: 'c1', isError: false, output: `saved ${file}` };
    };
    try {
      for await (const ev of rd.run(a, 'draw it', null)) void ev;
      journal.flushAll();
      assert.deepStrictEqual(journal.read(a.session.id).find((e) => e.type === 'tool.end').made, [file]);
    } finally { [inv.codingSelection, rc.rowFor, cc.agent] = keep; try { require('../../src/sessionstore').forget(a.session.id); } catch { /* best effort */ } fs.rmSync(cwd, { recursive: true, force: true }); }
  });

  await test('PHONE: a prompt too long for the journal still shows the pictures named at its end', () => {
    const text = `${'a'.repeat(4500)}\n[Image #1: /x/attachments/s/image-1.png]`;
    const items = phone.transcript([{ type: 'turn.begin', at: 10000, asked: text.slice(0, 4000) }], [{ startedAt: new Date(10000).toISOString(), userInput: text }]);
    assert.strictEqual(items[0].text, text);
  });

  await test('PHONE: a question is answered from the phone with one of its options, only for its own session', async () => {
    const decisions = require('../../src/decisions');
    const s = await phone.start({ host: '127.0.0.1', port: 0 });
    const post = (body, key = s.key) => get(`${s.url}api/answer`, { method: 'POST', headers: { 'x-lain-key': key }, body: JSON.stringify(body) });
    const d = decisions.create({ sessionId: id, question: 'Which?', options: ['red', 'blue'] });
    try {
      assert.strictEqual(JSON.parse((await get(`${s.url}api/session?id=${id}`)).body).needs[0].id, d.id);
      assert.strictEqual((await post({ id: d.id, session: id, text: 'red' }, 'no')).code, 403);
      assert.strictEqual((await post({ id: d.id, session: 'other', text: 'red' })).code, 409);
      assert.strictEqual((await post({ id: d.id, session: id, text: 'green' })).code, 409);
      assert.strictEqual((await post({ id: d.id, session: id, text: 'blue' })).code, 200);
      assert.strictEqual(decisions.get(d.id).answer, 'blue');
      assert.strictEqual((await post({ id: d.id, session: id, text: 'red' })).code, 409, 'the first answer stands');
    } finally { decisions.cancel(d.id); await s.close(); }
  });

  await test('PHONE: a message that waited behind a turn is shown once when its own turn starts', () => {
    const ev = [{ type: 'turn.begin', at: 1, asked: 'one' }, { type: 'queued', at: 2, text: 'two' }, { type: 'turn.end', at: 3 }];
    assert.strictEqual(phone.transcript(ev)[1].queued, true);
    const after = phone.transcript([...ev, { type: 'turn.begin', at: 4, asked: 'two' }]).filter((i) => i.kind === 'user');
    assert.deepStrictEqual(after.map((i) => [i.text, i.queued]), [['one', undefined], ['two', undefined]]);
  });

  await test('PHONE: a job log left by an earlier job with the same id is not shown as this one\'s output', () => {
    const jobs = path.join(dir, id, 'jobs');
    fs.mkdirSync(jobs, { recursive: true });
    fs.writeFileSync(path.join(jobs, 'j1.log'), 'old output\n');
    const job = (startedAt) => ({ id: 'j1', pid: 0, command: 'x', state: 'RUNNING', startedAt });
    write({ bgJobs: [job(new Date(Date.now() + 60000).toISOString())] });
    const later = phone.sessionDetail(id).jobs[0];
    assert.strictEqual(later.log, '');
    assert.strictEqual(later.state, 'ENDED', 'a job whose process is gone is not running');
    write({ bgJobs: [job(new Date(Date.now() - 60000).toISOString())], title: 'again' });
    assert.strictEqual(phone.sessionDetail(id).jobs[0].log, 'old output\n');
    fs.rmSync(path.join(dir, id), { recursive: true, force: true });
    fs.unlinkSync(path.join(dir, `${id}.json`));
    journal.forget(id);
  });

  await test('PHONE: todo_write and a starting turn put the plan and the prompt in the journal', async () => {
    const app = { session: { id: `${id}2`, turns: [], plan: null }, cfg: {} };
    journal.note(app, { type: 'turn.begin' });
    await require('../../src/tools/core').tools.todo_write.run({ todos: [{ content: 'one', status: 'completed' }, { content: 'two', status: 'in_progress' }] }, { app, session: app.session });
    journal.flushAll();
    const plan = journal.read(app.session.id).find((e) => e.type === 'plan');
    assert.deepStrictEqual(plan.steps, [{ text: 'one', status: 'done' }, { text: 'two', status: 'active' }]);
    journal.forget(app.session.id);
  });

  await test('PHONE: a long turn still reads as running, hundreds of events after it began', () => {
    const long = `${id}3`;
    const rows = [{ type: 'turn.begin', at: 1, seq: 1 }];
    for (let i = 2; i < 700; i++) rows.push({ type: 'phase', at: i, seq: i, phase: 'WORKING' });
    fs.writeFileSync(journal.fileOf(long), rows.map((e) => `${JSON.stringify(e)}\n`).join(''));
    assert.strictEqual(journal.state(long).running, true);
    journal.forget(long);
  });

  await test('PHONE: the page script parses, and takes nothing as HTML', () => {
    const { JS, html } = require('../../src/phonepage');
    new (require('vm').Script)(JS);   // throws on a syntax error
    assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(JS));
    assert.ok(!/(src|href)="https?:/.test(html('n')), 'nothing is loaded from outside');
  });

  await test('QR IN A PANEL: every row keeps its exact spaces, and the code is above it', () => {
    const { outputAdapter, InteractionPanel } = require('../../src/ui/panel');
    const said = phone.invitation('http://192.168.196.154:20791/', { color: false, wordsFirst: true });
    const rows = said.split('\n').filter((l) => l.trim());
    const panel = new InteractionPanel(); panel.open(outputAdapter({ title: '/phone', lines: rows }));
    const drawn = panel.render(90, 40).map((l) => l.replace(/\x1b\[[0-9;]*m/g, ''));
    const qr = rows.filter((l) => l.startsWith('████'));
    assert.ok(qr.length >= 19);
    for (const l of qr) assert.ok(drawn.some((d) => d.includes(l)), l);
    assert.ok(drawn.findIndex((d) => /Code: \d{4} \d{4}/.test(d)) < drawn.findIndex((d) => d.includes(qr[0])));
  });

  await test('QR: size follows the link, the finder and format cells are right, and a link too long is refused', () => {
    const qr = require('../../src/qr');
    const m = qr.matrix('http://192.168.196.154:20791/');
    assert.strictEqual(m.length, 25);
    assert.deepStrictEqual(m[0].slice(0, 8), [1, 1, 1, 1, 1, 1, 1, 0]);
    const first = [0, 1, 2, 3, 4, 5, 7, 8].map((c) => m[8][c]).join('') + [7, 5, 4, 3, 2, 1, 0].map((r) => m[r][8]).join('');
    const L = ['111011111000100', '111001011110011', '111110110101010', '111100010011101', '110011000101111', '110001100011000', '110110001000001', '110100101110110'];
    assert.ok(L.includes(first), `the format bits are one of the standard's eight for level L: ${first}`);
    assert.strictEqual(qr.matrix('z'.repeat(106)).length, 37);
    assert.throws(() => qr.matrix('z'.repeat(107)), /holds up to/);
    assert.strictEqual(qr.terminal('x', { color: false }).split('\n').length, 15);
  });
};
