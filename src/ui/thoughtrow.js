'use strict';

/** THINKING, FOLDED (Simplify S5.1): one dim line per thinking phase — `▸ Thought for 2m 23s · 8.2k tokens` — that Ctrl+O opens to show
 *  its main points: the model's own sentences, picked here (no extra model call), without the self-talk and dropped guesses. */

const EXPANDED_ROWS = 14;
const POINTS = 4;            // main points of one phase
const PHASE_POINTS = 6;      // several phases: one point each, the latest ones
const POINT_CHARS = 180;

// Said and then taken back, or thinking aloud: never a point.
const TAKEN_BACK = /^(?:but\s+)?(?:wait|hmm+|hold on|actually|no,|scratch that|oh)\b/i;
const GUESS = /^(?:(?:but|or|and|so)\s+)?(?:maybe|perhaps|probably|possibly|what if|could|might)\b|\b(?:maybe|perhaps|might have|may have|could have|not sure|i wonder)\b/i;
const NEXT = /^(?:(?:so|now|then|next|first|ok(?:ay)?),?\s+)*(?:let me|let's|i'll|i will|i need to|i should|we need to|we should|i'm going to)\b/i;
const FINDING = /\b(?:means|because|since|therefore|so the|root cause|the (?:cause|problem|bug|issue|fix|reason)|turns out|found|confirmed|failed|fails|rejects?|rejected|missing|never|instead of|only|must|works|passes|passed)\b/i;

/** Reasoning text as sentences: code blocks out, list items apart, wrapped lines joined. */
function sentences(text, cut) {
  const blocks = String(text || '').replace(/```[\s\S]*?(?:```|$)/g, '\n\n').replace(/\r/g, '')
    .split(/\n\s*\n|\n(?=\s*(?:[-*•]|\d+[.)])\s)/);
  const all = [];
  for (const b of blocks) {
    const flat = b.replace(/^\s*(?:[-*•]|\d+[.)]|#+)\s+/, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
    if (flat) all.push(...flat.split(/(?<=[.!?])\s+(?=[A-Z"'`(])/));
  }
  if (cut && all.length > 1) all.shift();   // only the tail is kept (thinkphase.js KEEP), so the first one starts mid-sentence
  return all.filter((x) => /[\p{L}\p{N}]/u.test(x));
}

function clip(s) {
  if (s.length <= POINT_CHARS) return s;
  return `${s.slice(0, POINT_CHARS).replace(/\s+\S*$/, '')}…`;
}

/** The main points of one phase, in the order they were thought; the last plan comes last, as `Next:`. */
function points(text, max = POINTS) {
  const all = sentences(text, String(text || '').length >= require('../thinkphase').KEEP);
  if (all.length <= Math.min(2, max)) return all.map(clip);
  const facts = [];
  let next = null;
  all.forEach((s, i) => {
    if (NEXT.test(s)) { next = { s, i }; return; }
    if (/[?:]$/.test(s) || TAKEN_BACK.test(s) || GUESS.test(s) || TAKEN_BACK.test(all[i + 1] || '')) return;
    // A finding first; then what names something real; later beats earlier on a tie.
    facts.push({ s, i, score: (FINDING.test(s) ? 2 : 0) + (/[`\/_\d]|\w\.\w/.test(s) ? 1 : 0) + i / all.length });
  });
  const room = next && max > 1 ? max - 1 : max;
  const kept = facts.sort((a, b) => b.score - a.score).slice(0, room).sort((a, b) => a.i - b.i).map((f) => clip(f.s));
  if (next && kept.length < max) kept.push(clip(`Next: ${next.s}`));
  return kept.length ? kept : [clip(all[all.length - 1])];
}

function dur(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (s < 60) return `${s}s`;
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

function tokens(t) {
  if (t.tokens != null) return `${require('./activityline').tok(t.tokens)} tokens`;
  if (t.chars) return `~${require('./activityline').tok(Math.ceil(t.chars / 4))} tokens`;
  return '';
}

/** The one-line summary of a phase (or of several, summed). */
function label(t, open = false) {
  const mark = open ? '▾' : '▸';
  const tk = tokens(t);
  const head = t.interrupted ? 'Thinking (interrupted)' : `Thought for ${dur(t.ms)}`;
  return `${mark} ${head}${tk ? ` · ${tk}` : ''}`;
}

/** Several phases of one finished turn as one line. */
function sum(list) {
  const xs = (list || []).filter(Boolean);
  if (!xs.length) return null;
  const known = xs.every((t) => t.tokens != null);
  return {
    ms: xs.reduce((a, t) => a + (t.ms || 0), 0),
    chars: xs.reduce((a, t) => a + (t.chars || 0), 0),
    tokens: known ? xs.reduce((a, t) => a + (t.tokens || 0), 0) : null,
    interrupted: xs[xs.length - 1].interrupted,
    hidden: xs.every((t) => t.hidden),
    text: xs.map((t) => t.text || '').filter(Boolean).join('\n\n'),
    parts: xs.map((t) => t.text || '').filter((x) => x.trim()),
  };
}

/** Push the folded line (and, opened, its main points) as feed entries. */
function push(out, t, open = false) {
  if (!t) return;
  out.push({ kind: 'thought', text: label(t, open && !t.hidden && Boolean(t.text)) });
  if (!open || t.hidden || !t.text) return;
  const parts = t.parts && t.parts.length > 1 ? t.parts : null;
  const said = parts ? [...new Set(parts.slice(-PHASE_POINTS).flatMap((x) => points(x, 1)))] : points(t.text);
  for (const l of said) out.push({ kind: 'thought', text: `  • ${l}` });
}

/** A turn that ended with reasoning and no answer: said so, in the thinking style (never as the model's message). */
function reasoningOnly(out, text) {
  out.push({ kind: 'thought', text: 'The model returned only its reasoning:' });
  for (const l of String(text || '').split(/\r?\n/).slice(-EXPANDED_ROWS)) out.push({ kind: 'thought', text: `  ${l}` });
  out.push({ kind: 'note', level: 'info', text: 'no answer text came back — the route sent reasoning only; ask again or switch model' });
}

module.exports = { label, points, sum, push, reasoningOnly, dur };
