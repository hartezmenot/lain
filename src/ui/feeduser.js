'use strict';

/** HOW A USER MESSAGE IS DRAWN — one concern, taken out of ui/feed.js. */

const T = require('./text');

/** Rows a message gets before the rest waits for a click. */
const CLOSED_ROWS = 3;

function userAnchor(out, text, width, P, { steer = false, open = false } = {}) {
  const anchors = require('./anchors');
  const { wrap, wrapIndented } = require('./doc');
  const w = Math.max(8, width);
  const head = `${anchors.label(text, { steer })} · `;
  const source = String(text == null ? '' : text);
  const body = anchors.preview(source, Infinity);
  const inner = Math.max(6, w - 3);
  // As one sentence while closed; with the person's own line breaks when open.
  const closed = T.width(head + body) < w ? [head + body] : wrap(head + body, inner).map((r, i) => (i ? `  ${r}` : r));
  const full = () => T.strip(source).trim().split(/\r?\n/).flatMap((l, i) => wrapIndented((i ? '' : head) + l, inner, '').map((r, j) => (i || j ? `  ${r}` : r)));
  const marked = require('./pasted').isPaste(source);
  const cut = marked || closed.length > CLOSED_ROWS;
  let rows = closed;
  if (open) { rows = full(); if (cut) rows.push('  ▴ show less'); }
  else if (cut) {
    rows = closed.slice(0, CLOSED_ROWS);
    const more = ' … ▸ show all';
    const last = rows.length - 1;
    rows[last] = T.clip(rows[last], Math.max(1, w - 1 - T.width(more))).replace(/…$/, '') + more;
  }
  // ONE ANCHOR PER MESSAGE (its first row); every row answers a click.
  out.userAt[out.length] = text;
  const hit = { text, expands: cut || source.trim().includes('\n') };
  // ONE PAINT, NOT NESTED: an inner reset would cancel the gray ground mid-row.
  for (const r of rows) { out.userRowAt[out.length] = hit; out.push(P.surface(T.pad(r, w))); }
}

/** A click on a message opens it in full, and closes it again. The view stays where it is. */
function toggle(screen, hit) {
  if (!hit || !hit.expands) return false;
  const open = screen.openPrompts || (screen.openPrompts = new Set());
  if (!open.delete(hit.text)) open.add(hit.text);
  open.gen = (open.gen || 0) + 1;
  screen.stickToBottom = false;
  screen.scrollWorkspace(0);   // follows live again when this is still the end
  return true;
}

module.exports = { userAnchor, toggle, CLOSED_ROWS };
