'use strict';

/** THE LIVE BLOCK, KEPT WHERE IT WAS SENT — for Strata, which continues only from the exact end of the last request.
 *
 * Elsewhere LAIN's live block is replaced at the end of every request. Strata then finds no common end and reads the whole
 * conversation again each step. Here each block stays behind the message it followed, and a later step adds only the
 * paragraphs that changed. After a tool result it goes inside that result: a new user message would make the chat template
 * rewrite the replies before it. */

const { frame } = require('./contextprovenance');

const kept = new WeakMap();   // session -> { key, list: [{ m, full, text }] }

const applies = (pc) => Boolean(pc && (pc.connectionId === 'local:strata' || pc.provider === 'strata'));
const paragraphs = (s) => String(s || '').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

/** The history with every block in its place. Building the same request twice gives the same array. */
function place(session, pc, history, live) {
  const key = `${pc.model || ''}|${pc.connectionId || pc.provider || ''}`;
  const last = history[history.length - 1];
  let k = kept.get(session);
  // Another model, or a message that left the history took its block along: start again with the whole block.
  if (!k || k.key !== key || k.list.some((r) => !history.includes(r.m))) { k = { key, list: [] }; kept.set(session, k); }
  if (!last) return live ? [{ role: 'user', content: frame(live), _live: true }] : [];
  if (k.list.length && k.list[k.list.length - 1].m === last) k.list.pop();   // the same step, built again
  const before = new Set(paragraphs(k.list.length ? k.list[k.list.length - 1].full : ''));
  const text = paragraphs(live).filter((p) => !before.has(p)).join('\n\n');
  k.list.push({ m: last, full: live, text });
  const at = new Map(k.list.map((r) => [r.m, r.text]));
  return history.flatMap((m) => {
    const t = at.get(m);
    if (!t) return [m];
    if (m.role === 'tool') return [{ ...m, content: `${String(m.content || '')}\n\n${frame(t)}` }];
    return [m, { role: 'user', content: frame(t), _ctx: 'kept' }];
  });
}

module.exports = { applies, place };
