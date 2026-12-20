'use strict';

/** PICTURES: pasted as a file, named in the message, and sent as each provider's own image part — never as bytes in text. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');

module.exports = async function () {
  const images = require('../../src/images');
  const dir = tmpdir('lain-img-');
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const file = path.join(dir, 'shot.png');
  fs.writeFileSync(file, png);
  const msg = `what is wrong here? [Image #1: ${file}]`;
  const b64 = png.toString('base64');

  await test('IMAGES: raw bytes pasted as text become a note; the words around them are kept', () => {
    const bad = `see this \ufffdPNG\n\u001a\n\u0000\u0000\u0000\nIHDR\u0000\u0002\ufffd IEND\ufffdB\`\ufffd and fix it`;
    const out = images.clean(bad);
    assert.ok(!out.includes('\u0000') && !out.includes('IHDR'), out);
    assert.match(out, /^see this \[a picture was pasted here as raw bytes; it could not be kept — paste it again\] .*and fix it$/);
    assert.strictEqual(images.clean('plain text'), 'plain text');
  });

  await test('IMAGES: a paste keeps the file, the box shows [Image #N], and sending names the file', () => {
    const app = { session: { id: 'sess-img-1' } };
    const r = images.keep(app, png, 'image/png');
    assert.ok(r.ok && r.token === '[Image #1]' && fs.existsSync(r.file), JSON.stringify(r));
    assert.strictEqual(images.expand('look [Image #1] and [Image #9]', app._pastedImages), `look [Image #1: ${r.file}] and [Image #9]`);
    assert.ok(!images.keep(app, png, 'application/pdf').ok, 'only pictures');
    assert.ok(!images.keep(app, Buffer.alloc(images.MAX_BYTES + 1), 'image/png').ok, 'size limit');
  });

  await test('IMAGES: OpenAI chat, Anthropic, Responses and Gemini each get their own image part', () => {
    const msgs = [{ role: 'system', content: 'sys' }, { role: 'user', content: msg }];
    const a = require('../../src/provider').toAnthropic(msgs).messages[0];
    assert.deepStrictEqual(a.content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64 } });
    assert.strictEqual(a.content[1].text, msg);
    const g = require('../../src/drivers/antigravityapi').envelope({ project: 'p', model: 'gemini-3-flash' }, msgs, []);
    const parts = JSON.stringify(g);
    assert.ok(parts.includes(`"inlineData":{"mimeType":"image/png","data":"${b64}"}`), parts.slice(0, 300));
    const plain = require('../../src/provider').toAnthropic([{ role: 'user', content: 'no picture' }]).messages[0];
    assert.strictEqual(plain.content, 'no picture', 'a message without a picture is unchanged');
  });

  await test('IMAGES: the wire bodies — OpenAI chat image_url and Responses input_image', async () => {
    const http = require('http');
    const seen = [];
    const srv = http.createServer((req, res) => {
      let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
        seen.push(JSON.parse(b));
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        if (req.url.includes('responses')) res.end('data: {"type":"response.output_text.delta","delta":"ok"}\n\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n');
        else res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}/v1`;
    try {
      const msgs = [{ role: 'user', content: msg }];
      for await (const _ of require('../../src/provider').openaiChat({ baseUrl: base, model: 'm', apiKey: 'k', protocol: 'chat' }, msgs, {})) { /* drain */ }
      for await (const _ of require('../../src/responsesapi').responsesChat({ baseUrl: base, model: 'm', apiKey: 'k', protocol: 'responses' }, msgs, {})) { /* drain */ }
    } finally { srv.close(); }
    const chat = seen[0].messages.find((m) => m.role === 'user');
    assert.deepStrictEqual(chat.content[1], { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } });
    const resp = seen[1].input.find((m) => m.role === 'user');
    assert.deepStrictEqual(resp.content[1], { type: 'input_image', image_url: `data:image/png;base64,${b64}` });
  });

  await test('IMAGES: a resumed session with bytes pasted as text loads clean', () => {
    const { Session } = require('../../src/session');
    const s = new Session({ cwd: dir });
    s.messages.push({ role: 'user', content: 'look \ufffdPNG\u0000\u0000IHDR\u0000 here' });
    s.save();
    const back = Session.resume(s.id);
    assert.ok(!back.messages[0].content.includes('\u0000'), back.messages[0].content);
    assert.match(back.messages[0].content, /^look \[a picture was pasted/);
  });

  await test('IMAGES: a terminal paste of raw bytes never reaches the box as text', () => {
    const { EventEmitter } = require('events');
    const { Input, PASTE_START, PASTE_END } = require('../../src/input');
    const stdin = new EventEmitter();
    stdin.isTTY = true;
    stdin.setRawMode = () => {}; stdin.resume = () => {}; stdin.pause = () => {}; stdin.setEncoding = () => {};
    const r = new Input({ stdin, stdout: { write() {} } });
    r.echo = false;
    r.start();
    const ev = []; r.on('clipboard', (e) => ev.push(e));
    assert.strictEqual(r.insertText('\u0089PNG\u0000\u0000', { pasted: true }), false);
    stdin.emit('data', `${PASTE_START}\u0089PNG\u0000\u0000IHDR${PASTE_END}`);
    stdin.emit('data', `${PASTE_START}${PASTE_END}`);
    assert.strictEqual(r.line, '');
    assert.deepStrictEqual(ev.map((e) => [e.action, Boolean(e.binary)]), [['paste', true], ['paste', true], ['paste', false]]);
    r.stop && r.stop();
  });
};
