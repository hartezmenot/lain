'use strict';

/** THE RETRIEVAL GROUP — dictionary terms + addressable evidence + project memory, matched to the
 *  current question and injected into the live tail by contextfit, so a low-context model can read
 *  long material through pointers instead of carrying it all in the window.
 *
 *  WHY THESE THREE, AND WHY THEY DO NOT CLASH: each pointer store already existed and never
 *  conflicted only because nothing injected them together. The boundaries kept here:
 *  - DICTIONARY is project vocabulary (term -> location/purpose/invariant, freshness-proved);
 *    EVIDENCE is computed results (key -> content, generation-stamped, stale when its deps move);
 *    MEMORY is durable concerns (open items only; the first few already ride the system prompt
 *    via memory.digest, so matched items beyond those are the ones injected here).
 *  - DEDUPE against recent history: a term or content already present in the last messages
 *    (including a compaction summary that retained it verbatim) is not injected again.
 *  - STALE evidence is never injected (evidencerefs.standing), so a moved-on result cannot
 *    contradict the current tree; dictionary hits carry their LOCATION pointer, so the model
 *    can re-read the exact slice instead of trusting a possibly-aged purpose line.
 *  - FRAMING + CACHE: recall() returns plain section text; contextfit appends it to the live
 *    tail, which buildWire frames as generated context (<lain-context>, never the user's voice)
 *    AFTER history — the system/tools/history prefix that prompt caching rests on never moves.
 *  - CAPS: at most 4 dictionary terms, 3 evidence entries, 3 memory items, 8000 chars total.
 *    cachebudget may still reduce the live tail when over budget — retrieval loses to fit, by design.
 */

const MAX_CHARS = 8000;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
  return content == null ? '' : String(content);
}

/** Index of the person's current question: the last plain user message (never a tool result). */
function lastUserIndex(session) {
  const ms = (session && session.messages) || [];
  for (let i = ms.length - 1; i >= 0; i--) {
    const m = ms[i];
    if (m && m.role === 'user' && !m.tool_call_id) return i;
  }
  return -1;
}

function lastUserText(session) {
  const i = lastUserIndex(session);
  return i >= 0 ? textOf(session.messages[i].content) : '';
}

/** The tail of what is already in context BEFORE the current question — the dedupe window.
 *  The question itself is excluded: a term it names must be injectable, not deduped away. */
function recentText(session, chars = 12000) {
  const ms = (session && session.messages) || [];
  const end = Math.max(0, lastUserIndex(session));
  let out = '';
  for (let i = end - 1; i >= 0 && out.length < chars; i--) out = textOf(ms[i] && ms[i].content) + '\n' + out;
  return out.slice(-chars);
}

const STOPWORDS = new Set(('the what is are was were does did do how why where which who when can could should would will shall may might must and or but if then than that this these those there their they them from with without within into onto over under between about for to of in on at by an a as it its be been being have has had not no yes how what').split(' '));

function wordsOf(text) {
  return [...new Set(String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOPWORDS.has(w)))];
}

/** Dictionary terms the question touches (word-level: the store's own search, per word).
 *  Freshness gate (parity with evidenceHits): an entry whose location changed since
 *  its proof stamp was taken is marked stale and rendered pointer-only by recall(),
 *  so an aged purpose line never rides the prompt as current truth. */
function dictHits(session, query, recent) {
  const root = (session && session.cwd) || process.cwd();
  let dict;
  try { dict = require('./dictionary').load(root); } catch { return []; }
  const dictionary = require('./dictionary');
  const seen = new Set();
  const hits = [];
  for (const w of wordsOf(query)) {
    for (const e of dictionary.search(dict, w, { max: 2 })) {
      if (seen.has(e.term)) continue;
      seen.add(e.term);
      if (recent.toLowerCase().includes(String(e.term).toLowerCase())) continue;   // already in context (or in the summary)
      let stale = false;
      if (e.proof && e.proof.length) {
        try { stale = require('./freshness').ofEvidence(root, e.proof).state === 'STALE'; } catch { stale = false; }
      }
      hits.push(stale ? { ...e, _stale: true } : e);
      if (hits.length >= 4) return hits;
    }
  }
  return hits;
}

/** Addressable-evidence entries the question matches, still true (never stale), not already quoted. */
function evidenceHits(session, query, recent) {
  const st = session && session.evidenceRefs;
  if (!st || !Array.isArray(st.list) || !st.list.length) return [];
  const refs = require('./evidencerefs');
  const qwords = new Set(wordsOf(query));
  const scored = [];
  for (const e of st.list) {
    let s = 0;
    const keys = [
      ...String(e.key || '').toLowerCase().split(/[^a-z0-9]+/),
      ...(e.words || []).map((w) => String(w).toLowerCase()),
    ];
    for (const k of keys) if (k && qwords.has(k)) s += 2;
    if (e.summary && String(e.summary).toLowerCase().split(/[^a-z0-9]+/).some((w) => qwords.has(w))) s += 1;
    if (!s) continue;
    let standing;
    try { standing = refs.standing(session, e); } catch { continue; }
    if (standing.state === 'stale') continue;
    const excerpt = String(e.content || '').slice(0, 1200);
    if (excerpt && recent.includes(excerpt.slice(0, 120))) continue;   // already in context verbatim
    scored.push({ s, e, excerpt });
  }
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, 3);
}

/** Open project concerns the question touches — beyond the few memory.digest already puts in the system prompt. */
function memoryHits(session, query, recent) {
  let items = [];
  let digest = '';
  try {
    const memory = require('./memory');
    const root = (session && session.cwd) || process.cwd();
    items = memory.open(root);
    digest = memory.digest(root, 5);
  } catch { return []; }
  const qwords = new Set(wordsOf(query));
  const hits = [];
  for (const it of items) {
    const text = String(it.text || '');
    if (!text || digest.includes(text.slice(0, 60))) continue;          // already riding the system prompt
    if (recent.includes(text.slice(0, 120))) continue;                  // already in context
    const words = new Set(text.toLowerCase().split(/[^a-z0-9]+/));
    let hit = false;
    for (const w of qwords) if (words.has(w)) { hit = true; break; }
    if (!hit) continue;
    hits.push(it);
    if (hits.length >= 3) break;
  }
  return hits;
}

/** The section to append to the live tail, or '' when nothing matches. Never throws.
 *  On a LOCAL route (this PC's own model server) the tail budget is tighter: every
 *  injected char is re-prefilled against a small local window at local speeds, so
 *  the lean cap keeps retrieval pointers useful without crowding out the work. */
function recall(session, pc) {
  try {
    const query = lastUserText(session);
    if (!query) return '';
    const recent = recentText(session);
    const parts = [];
    const dict = dictHits(session, query, recent);
    if (dict.length) {
      const dictionary = require('./dictionary');
      parts.push('Project dictionary (what these words mean, and where they live):\n' + dict.map((e) => (e._stale
        ? `TERM: ${e.term} (${e.kind})\nLOCATION: ${e.location}\nNOTE: changed since this entry was defined — re-read the location instead of trusting a purpose line.`
        : dictionary.render(e))).join('\n\n'));
    }
    const ev = evidenceHits(session, query, recent);
    if (ev.length) {
      parts.push('Evidence already computed this session (reused as-is, not re-read):\n'
        + ev.map((x) => `[${x.e.id}] ${x.e.summary || x.e.key || ''}\n${x.excerpt}`).join('\n\n'));
    }
    const mem = memoryHits(session, query, recent);
    if (mem.length) parts.push('Project memory (durable concerns):\n' + mem.map((it) => `- ${it.text}`).join('\n'));
    const text = parts.join('\n\n');
    const local = !!(pc && (pc.connectionId === 'local:strata' || pc.provider === 'strata' || pc.locality === 'local'));
    const cap = local ? Math.min(MAX_CHARS, 3000) : MAX_CHARS;
    return text.length > cap ? text.slice(0, cap) + '\n[…]' : text;
  } catch { return ''; }
}

module.exports = { recall, lastUserText, dictHits, evidenceHits, memoryHits, MAX_CHARS };
