'use strict';

/** THE CHEAP HALF. Everything here runs locally, costs nothing, and settles the questions that would otherwise be settled by an expensive model guessing. */

const tech = require('./tech');

// ----------------------------------------------------------------- signals --

/** The directional phrase. Without one there is no target and no migration. */
const TO_RE = /\b(?:in)?to\s+(?:an?\s+|the\s+|use\s+|using\s+)?([A-Za-z][A-Za-z0-9_+#.-]*(?:\s+[A-Za-z][A-Za-z0-9_+#.-]*)?)/i;
const FROM_RE = /\bfrom\s+(?:an?\s+|the\s+|using\s+)?([A-Za-z][A-Za-z0-9_+#.-]*)/i;
const WITH_RE = /\breplac\w*\s+(?:the\s+)?(.+?)\s+with\s+(?:an?\s+|the\s+)?(.+?)(?:\s*[.,;]|$)/i;
const ARROW_RE = /([A-Za-z][A-Za-z0-9_+#.-]*)\s*(?:->|→|=>)\s*([A-Za-z][A-Za-z0-9_+#.-]*)/;

const MERGE_RE = /\b(?:merge|combine|consolidat\w*|unif\w*|fold)\b/i;
const SPLIT_RE = /\b(?:split|separat\w*|break\s+(?:up|apart|out)|divid\w*)\b/i;
const EXTRACT_RE = /\bextract\w*\b/i;

/** The user has already said what happens to the old implementation. */
const REPLACE_HINT_RE = /\b(?:replac\w*|instead of|in place of|get rid of|drop the|remove the|delete the|no longer|stop using|swap out)\b/i;
const KEEP_HINT_RE = /\b(?:keep|retain|preserve|alongside|as well as|in addition|both|fallback|fall back|side by side|coexist|leave .{0,20}(?:alone|as is|untouched))\b/i;
const ARCHIVE_HINT_RE = /\b(?:archiv\w*|back ?up|stash|park|move .{0,20}(?:aside|out of the way))\b/i;

/** The user has already said what happens to shared data and configuration. */
const DATA_NOUN = '(?:json|ya?ml|toml|config\\w*|settings|data|asset\\w*|resource\\w*|schema)';
const DATA_KEEP_RE = new RegExp(`\\b(?:keep|leave|preserve|don'?t (?:touch|change|migrate))\\b[^!?]{0,30}\\b${DATA_NOUN}\\b`, 'i');
const DATA_MOVE_RE = new RegExp(`\\b(?:migrat\\w*|convert|port|translat\\w*|update)\\b[^!?]{0,30}\\b${DATA_NOUN}\\b`, 'i');

/** TECHNOLOGY NAMES THAT ARE ALSO ORDINARY ENGLISH. */
const AMBIGUOUS = new Set(['go', 'make', 'c', 'solid', 'react', 'parcel', 'bun', 'angular', 'swift', 'rust']);

/** A word that names a scope explicitly: "the scanner subsystem", "Agent B". */
const SCOPE_RE = /\b(?:only|just|scoped? to)\b/i;
const WHOLE_RE = /\b(?:whole|entire|all of|everything|across the (?:repo|repository|project|codebase)|project[- ]wide)\b/i;

/** Anything that reads as a path. Deliberately narrow. */
const PATH_RE = /(?:^|[\s"'`(])((?:\.{0,2}\/)?[\w.-]+(?:\/[\w.-]+)+|[\w-]+\.[A-Za-z0-9]{1,5})(?=$|[\s"'`),.;])/g;

/** Words that are never a technology, however they are positioned. */
const STOPWORDS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'it', 'them', 'one', 'ones',
  'use', 'using', 'be', 'being', 'make', 'made', 'work', 'run', 'new', 'old',
  'something', 'anything', 'everything', 'code', 'implementation', 'version',
]);

// -------------------------------------------------------------- the parse ---

/** Trim a captured phrase down to the noun that names a technology. */
function cleanName(s) {
  const t = String(s || '').trim()
    .replace(/^(?:an?|the|use|using)\s+/i, '')
    .replace(/[.,;:!?]+$/, '')
    .trim();
  if (!t) return '';
  // "Vue while the other two remain React" — keep the first word or two only.
  const words = t.split(/\s+/).slice(0, 2);
  if (words.length === 2 && !tech.resolve(words.join(' ')).known) {
    // Two words that are not a known compound: the first is the name.
    return STOPWORDS.has(words[0].toLowerCase()) ? '' : words[0];
  }
  const first = words[0];
  return STOPWORDS.has(String(first).toLowerCase()) ? '' : words.join(' ');
}

/** The first technology named anywhere in the sentence that is not the target. */
function inferTech(text, exceptName) {
  const except = exceptName ? tech.resolve(exceptName) : null;
  for (const m of String(text || '').matchAll(/[A-Za-z][A-Za-z0-9_+#.-]*/g)) {
    const word = m[0];
    if (/\.[A-Za-z0-9]{1,5}$/.test(word)) continue;              // a filename
    const t = tech.resolve(word);
    if (!t.known) continue;
    if (except && except.known && t.id === except.id) continue;
    if (AMBIGUOUS.has(t.id) && !/^[A-Z]/.test(word)) continue;
    return word;
  }
  return '';
}

/** Read the request into the parts a contract is made of. */
function parse(text) {
  const raw = String(text || '');
  const s = raw.replace(/\s+/g, ' ').trim();
  const out = {
    text: s,
    sourceName: '',
    targetName: '',
    operation: null,
    dispositionHint: '',
    dataHint: '',
    paths: [],
    projectWide: WHOLE_RE.test(s),
    scoped: SCOPE_RE.test(s),
  };

  const arrow = ARROW_RE.exec(s);
  if (arrow) { out.sourceName = cleanName(arrow[1]); out.targetName = cleanName(arrow[2]); }

  const withM = WITH_RE.exec(s);
  if (withM && !out.targetName) {
    out.sourceName = cleanName(withM[1]);
    out.targetName = cleanName(withM[2]);
    out.operation = 'REPLACE';
  }

  if (!out.targetName) {
    const to = TO_RE.exec(s);
    if (to) out.targetName = cleanName(to[1]);
  }
  if (!out.sourceName) {
    const from = FROM_RE.exec(s);
    if (from) out.sourceName = cleanName(from[1]);
  }

  // ---- THE SHAPE OF THE OPERATION ---------------------------------------
  if (!out.operation) {
    if (MERGE_RE.test(s)) out.operation = /\bimplementations?\b|\bdupli/i.test(s) ? 'CONSOLIDATE' : 'MERGE';
    else if (SPLIT_RE.test(s)) out.operation = 'SPLIT';
    else if (EXTRACT_RE.test(s)) out.operation = 'EXTRACT';
    else out.operation = 'REPLACE';
  }

  // THE SOURCE THE SENTENCE NAMED WITHOUT SAYING "FROM"
  if (!out.sourceName) out.sourceName = inferTech(s, out.targetName);

  // "KEEP" ABOUT THE DATA IS NOT "KEEP" ABOUT THE IMPLEMENTATION
  const dataKeep = DATA_KEEP_RE.exec(s);
  const dataMove = dataKeep ? null : DATA_MOVE_RE.exec(s);
  if (dataKeep) out.dataHint = 'PRESERVE';
  else if (dataMove) out.dataHint = 'TRANSLATE';
  const inDataClause = (m) => {
    if (!m) return false;
    for (const dm of [dataKeep, dataMove]) {
      if (dm && m.index >= dm.index && m.index < dm.index + dm[0].length) return true;
    }
    return false;
  };
  const arch = ARCHIVE_HINT_RE.exec(s);
  const keep = KEEP_HINT_RE.exec(s);
  const repl = REPLACE_HINT_RE.exec(s);
  if (arch && !inDataClause(arch)) out.dispositionHint = 'ARCHIVE';
  else if (keep && !inDataClause(keep)) out.dispositionHint = 'KEEP';
  else if (repl && !inDataClause(repl)) out.dispositionHint = 'REPLACE';

  for (const m of s.matchAll(PATH_RE)) {
    const p = m[1];
    // A technology name with a dot in it is not a path.
    if (tech.resolve(p).known) continue;
    out.paths.push(p);
  }
  out.paths = [...new Set(out.paths)];

  return out;
}

// ----------------------------------------------------------- the questions --

/** WHAT THE WORDS DID NOT SAY. */
function questions(draft, { candidates = [], dataResources = [], sourcePresent = 0, scopeResolved = false } = {}) {
  const out = [];
  const d = draft || {};

  // 1. WHICH PART OF THE PROJECT
  if (!scopeResolved && !d.projectWide && !d.paths.length && candidates.length > 1) {
    const options = candidates.slice(0, 8).map((c) => c.label);
    out.push({
      id: 'scope',
      question: `Which ${candidates[0].noun || 'part'} should be migrated?`,
      options: [...options, 'All of them'],
      values: [...candidates.slice(0, 8).map((c) => ({ kind: 'component', name: c.name, paths: c.paths })), { kind: 'project' }],
      input: 'choice',
      why: 'a scoped migration read as a project-wide one rewrites code nobody asked about',
    });
  }

  // 2. WHAT HAPPENS TO WHAT IS ALREADY THERE
  if (!d.dispositionHint && sourcePresent > 0) {
    const what = d.sourceName || 'the existing implementation';
    out.push({
      id: 'old',
      question: `What should happen to ${what}?`,
      options: [
        'Replace it — archive the old one once the new one is verified',
        'Keep it as a fallback, not active',
        'Run both together',
        'Archive it now, without waiting',
      ],
      values: [
        { fate: 'REPLACE' }, { fate: 'FALLBACK' }, { fate: 'COEXIST' }, { fate: 'ARCHIVE' },
      ],
      input: 'choice',
      why: 'adding the target while leaving the source active is the default failure this contract exists to prevent',
    });
  }

  // ---- 3. THE DATA THAT IS NOT IMPLEMENTATION ---------------------------
  if (!d.dataHint && dataResources.length) {
    const shown = dataResources.slice(0, 3).join(', ');
    out.push({
      id: 'data',
      question: `What should happen to the shared data and configuration (${shown}${dataResources.length > 3 ? `, +${dataResources.length - 3} more` : ''})?`,
      options: [
        'Keep compatible resources unchanged',
        'Migrate them too',
        'Decide each one individually',
      ],
      values: [{ data: 'PRESERVE' }, { data: 'TRANSLATE' }, { data: 'ASK' }],
      input: 'choice',
      why: 'translating a JSON file that both implementations already read is work that breaks something',
    });
  }

  return out;
}

module.exports = {
  parse, questions, cleanName, AMBIGUOUS,
  TO_RE, FROM_RE, WITH_RE, ARROW_RE, MERGE_RE, SPLIT_RE, WHOLE_RE, STOPWORDS,
};
