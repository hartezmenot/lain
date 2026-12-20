'use strict';

/** SCRATCH — a turn's working notes, and the one door into durable facts (scratch.js). */

const path = require('path');

const scratch = require('../scratch');

const tools = {};

tools.scratch = {
  mutates: false,
  schema: {
    name: 'scratch',
    description:
      'Working notes for the CURRENT turn, and the door into durable memory. A note is a short named '
      + 'finding — "the socket listens on 127.0.0.1 only" — recorded as you find it, worth nothing next '
      + 'week. Notes survive interruption, crash and model switch (a replacement model reads them instead '
      + 'of starting from nothing) and are deleted when the turn completes. PROMOTE a finding to a durable '
      + 'fact only when you can name the evidence that established it — a command, a test, a file you read; '
      + 'promotion without evidence is refused.',
    parameters: {
      type: 'object',
      properties: {
        op: {
          type: 'string',
          enum: ['note', 'findings', 'promote', 'facts'],
          description: 'note: record a finding for this turn. findings: what this session has noted. '
            + 'promote: make a finding durable — requires the evidence that established it. '
            + 'facts: what this project remembers, newest last.',
        },
        text: { type: 'string', description: 'the finding or fact — one line, self-contained' },
        kind: { type: 'string', description: 'finding | lead | risk | measurement' },
        evidence: { type: 'string', description: 'for promote: what ESTABLISHED it — a command that ran, a test that passed, a file that was read' },
      },
      required: ['op'],
    },
  },
  async run(input, ctx) {
    const root = path.resolve(ctx.cwd || process.cwd());
    const session = (ctx && ctx.session && ctx.session.id) || 'unknown';
    const op = String(input.op || '');

    if (op === 'note') {
      const r = scratch.note(root, session, { text: input.text, by: 'model', kind: input.kind });
      if (!r.ok) return { output: r.error || 'the note could not be recorded', isError: true };
      return { output: `Noted (${r.count} this session).` };
    }

    if (op === 'findings') {
      const notes = scratch.notes(root, session);
      if (!notes.length) return { output: 'Nothing noted this session yet.' };
      return { output: notes.map((n) => `- ${n.text}  [${n.by || n.kind}]`).join('\n') };
    }

    if (op === 'promote') {
      const r = scratch.promote(root, session, { text: input.text, evidence: input.evidence, by: 'model' });
      if (!r.ok) return { output: r.error, isError: true };
      return { output: 'Promoted to a durable fact — it now survives compaction, clears and restarts.' };
    }

    if (op === 'facts') {
      const facts = scratch.remembered(root);
      if (!facts.length) return { output: 'Nothing has been promoted to memory for this project yet.' };
      return { output: facts.map((f) => `- ${f.text}  [${f.evidence}]`).join('\n') };
    }

    return { output: `unknown op "${op}" — note, findings, promote or facts`, isError: true };
  },
};

module.exports = { tools };
