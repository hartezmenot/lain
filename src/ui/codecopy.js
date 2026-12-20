'use strict';

/**
 * COPYING CODE OUT OF THE FEED — the command, never the furniture drawn around it.
 *
 * `lines.codeAt[row]` says what a drawn row is:
 *   { block, label: true }                 a language label, a frame edge or the tip — never copied with the code
 *   { block, col, tail?, cont?, lead?, glue? }
 *     col   columns of gutter before the code      tail  columns of frame after it
 *     cont  a folded continuation: `lead` columns of indent were added, and `glue` is what the fold took out
 */

/** [from, to) on a row, narrowed to the code itself. */
function bounds(plain, from, to, code) {
  const end = plain.length - (code.tail || 0);
  const a = Math.min(end, Math.max(from, code.label ? 0 : code.col));
  return [a, Math.max(a, Math.min(to, end))];
}

/** The code a selection takes from one row. `joined` — it continues the row above. */
function piece(plain, from, to, code, joined) {
  const [a, b] = bounds(plain, joined ? Math.max(from, code.col + code.lead) : from, to, code);
  const s = plain.slice(a, b);
  return code.tail ? s.trimEnd() : s;      // a framed row is padded out to its frame
}

/** The whole block drawn on screen row `y`, as it was written, or null. */
function textAt(screen, y) {
  const lines = screen.lastFeedLines;
  if (!lines || !lines.codeAt || !screen.rowMap) return null;
  const at = require('./textselect').lineForRow(screen.rowMap, screen.rowMap.feedScroll || 0, y);
  const code = at == null ? null : lines.codeAt[at];
  if (!code) return null;
  const text = code.block.lines ? code.block.lines.join('\n') : code.block.text;
  return String(text || '').replace(/^(?:[ \t]*\n)+|\s+$/g, '') || null;
}

module.exports = { bounds, piece, textAt };
