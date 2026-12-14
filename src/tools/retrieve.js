'use strict';

/** `retrieve_result` — a prior tool result by its tool-call id, even after compaction elided or truncated it. */

const { normalizeResultId, retainedResult, recentRetainedResults } = require('../session');

const MAX_AVAILABLE = 8;

function transcriptCall(session, want) {
  let call = null;
  const msgs = Array.isArray(session && session.messages) ? session.messages : [];
  for (const m of msgs) {
    for (const tc of (m && m.tool_calls) || []) if (tc && String(tc.id) === want) call = tc;
  }
  let result = null;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m && m.role === 'tool' && String(m.tool_call_id) === want) { result = m; break; }
  }
  return { call, result };
}

/** Available ids, newest first, from retained bodies then the live transcript. */
function availableIds(session, limit = MAX_AVAILABLE) {
  const out = [];
  const seen = new Set();
  const add = (id, tool, chars) => {
    const key = normalizeResultId(id);
    if (!key || seen.has(key) || out.length >= limit) return;
    seen.add(key);
    out.push({ id: key, tool: String(tool || ''), chars: Number(chars) || 0 });
  };
  const msgs = Array.isArray(session && session.messages) ? session.messages : [];
  const names = new Map();
  for (const m of msgs) for (const tc of (m && m.tool_calls) || []) if (tc) names.set(String(tc.id), tc.name);
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m && m.role === 'tool' && m.tool_call_id) {
      const id = String(m.tool_call_id);
      add(id, m.name || names.get(id) || 'tool', m.origChars || String(m.content || '').length);
    }
  }
  for (const e of recentRetainedResults(session, 32)) add(e.id, e.tool, e.chars);
  return out;
}

function listed(rows) {
  if (!rows.length) return ' No tool results are recorded in this session yet — the id is the tool_call_id on the assistant tool call.';
  return ` Available ids (newest first): ${rows.map((x) => `tool:${x.id}${x.tool ? ` (${x.tool}, ${x.chars} chars)` : ''}`).join(' · ')}.`;
}

function schema() {
  return {
    name: 'retrieve_result',
    description:
      'Read a prior tool result by its tool-call id (the id named in an [elided] stub), even after compaction '
      + 'truncated or elided it. Optional offset/limit are character positions for reading a huge result in slices. '
      + 'Accepts "call_abc", "tool:call_abc" or "call:call_abc".',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'the tool-call id, e.g. "call_abc" or "tool:call_abc"' },
        offset: { type: 'number', description: 'character offset to start at (default 0)' },
        limit: { type: 'number', description: 'max characters to return (default: to the end)' },
      },
      required: ['id'],
    },
  };
}

const retrieve_result = {
  mutates: false,
  get schema() { return schema(); },
  async run(input = {}, ctx) {
    const session = (ctx && ctx.session) || (ctx && ctx.app && ctx.app.session) || null;
    const askedRaw = String((input && input.id) || '').trim();
    const want = normalizeResultId(askedRaw);
    const rows = availableIds(session);
    if (!want) {
      return {
        output: `RESULT_ID_REQUIRED: retrieve_result needs a tool-call id (bare id, tool:<id>, or call:<id>).${listed(rows)}`,
        isError: true,
        meta: { code: 'RESULT_ID_REQUIRED', available: rows },
      };
    }
    if (!session) {
      return {
        output: `RESULT_NOT_FOUND: no session is attached, so "${want}" cannot be retrieved.`,
        isError: true,
        meta: { code: 'RESULT_NOT_FOUND', asked: want, available: [] },
      };
    }

    let entry = retainedResult(session, want);
    let source = 'retained';
    if (!entry) {
      const { call, result } = transcriptCall(session, want);
      if (result && !result.elided) {
        const body = String(result.content || '');
        entry = {
          id: want,
          tool: (call && call.name) || result.name || 'tool',
          arguments: call ? String(call.arguments || '') : '',
          content: body,
          chars: Number(result.origChars) || body.length,
          keptChars: body.length,
        };
        source = 'transcript';
      } else if (result && result.elided) {
        return {
          output: `RESULT_UNAVAILABLE: "${want}" is only an elided ${result.elided} result in this session; its original body was not retained (older session or past the retention bound). Re-run the original call.${listed(rows)}`,
          isError: true,
          meta: { code: 'RESULT_UNAVAILABLE', asked: want, available: rows },
        };
      }
    }
    if (!entry) {
      return {
        output: `RESULT_NOT_FOUND: "${askedRaw}" is not a prior tool result in this session. Ids are tool-call ids such as "call_abc" (also accepted as "tool:call_abc" or "call:call_abc").${listed(rows)}`,
        isError: true,
        meta: { code: 'RESULT_NOT_FOUND', asked: askedRaw, available: rows },
      };
    }

    const content = String(entry.content || '');
    const originalChars = Math.max(Number(entry.chars) || 0, content.length);
    const offsetRaw = Number(input && input.offset);
    const start = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;
    const limitRaw = input && input.limit != null && input.limit !== '' ? Number(input.limit) : null;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : null;
    if (start > content.length || (start === content.length && content.length > 0)) {
      return {
        output: `RESULT_OFFSET_OUT_OF_RANGE: "${want}" has ${content.length} retained chars; offset ${start} is past the end.`,
        isError: true,
        meta: { code: 'RESULT_OFFSET_OUT_OF_RANGE', id: entry.id, chars: content.length, originalChars, offset: start },
      };
    }
    const end = limit == null ? content.length : Math.min(content.length, start + limit);
    const slice = content.slice(start, end);
    const argsPreview = String(entry.arguments || '').replace(/\s+/g, ' ').slice(0, 120);
    const header = `[retrieve_result tool:${entry.id} · ${entry.tool}${argsPreview ? ' ' + argsPreview : ''} · ${originalChars} chars`
      + `${originalChars > content.length ? ` (${content.length} retained)` : ''}]`;
    const parts = [header];
    if (start > 0 || end < content.length) {
      parts.push(slice);
      parts.push(`[showing chars ${start}–${end} of ${content.length}${end < content.length ? `; next offset=${end}` : ''}]`);
    } else {
      parts.push(slice);
    }
    return {
      output: parts.join('\n'),
      meta: {
        id: entry.id,
        tool: entry.tool,
        source,
        offset: start,
        limit: limit == null ? null : limit,
        chars: content.length,
        originalChars,
        hasMore: end < content.length,
        nextOffset: end < content.length ? end : null,
      },
    };
  },
};

const tools = { retrieve_result };

module.exports = { tools, retrieve_result };
