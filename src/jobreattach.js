'use strict';

/** A BACKGROUND SHELL LEFT RUNNING WHEN LAIN QUIT comes back as the same job (same id) when its session is resumed. */

const fs = require('fs');
const { StringDecoder } = require('string_decoder');

const POLL_MS = 500;
/** This many looks with no heartbeat (jobkeeper.js) and the pid belongs to something else. Looks, not time: a laptop may have slept. */
const SILENT_LOOKS = 40;
const HEAD_BYTES = 200_000;

function readStatus(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }

/** Follow a job that is not our child: its log for output, its status file for the end. */
function follow(job, rec, onEvent) {
  const decoder = new StringDecoder('utf8');
  let at = 0;
  try { const size = fs.statSync(rec.log).size; if (size > HEAD_BYTES) { at = size - HEAD_BYTES; job.truncated = true; } } catch { /* no output yet */ }
  const pull = () => {
    let fd = null;
    try {
      fd = fs.openSync(rec.log, 'r');
      for (;;) {
        const b = Buffer.alloc(64 * 1024);
        const n = fs.readSync(fd, b, 0, b.length, at);
        if (!n) break;
        at += n;
        job.take(decoder.write(b.subarray(0, n)), onEvent);
      }
    } catch { /* the next look tries again */ } finally { if (fd !== null) fs.closeSync(fd); }
  };
  let beat = null; let silent = 0; let gone = 0; let timer = null;
  const settle = (state, code, endedAt) => { if (timer) clearInterval(timer); pull(); job._finish(state, code); if (endedAt) job.endedAt = endedAt; if (onEvent) onEvent(job); };
  const look = () => {
    if (job.done || job.released) { if (timer) clearInterval(timer); return; }
    pull();
    const st = readStatus(rec.status);
    if (st && st.done) { settle(st.state, st.exitCode, st.endedAt); return; }
    silent = st && st.beat !== beat ? 0 : silent + 1;
    beat = st ? st.beat : beat;
    gone = require('./inflight').pidAlive(rec.pid) ? 0 : gone + 1;
    if (gone < 2 && silent < SILENT_LOOKS) return;
    job.child = null;                      // not ours to signal any more
    job.take('\n[it ended without reporting an exit code]\n', null);
    settle('FAILED', null, null);
  };
  look();
  if (!job.done) { timer = setInterval(look, POLL_MS); if (timer.unref) timer.unref(); }
}

/** Take back every shell this session left behind. Returns the jobs, finished ones included. */
function attach(app, session) {
  const list = session && Array.isArray(session.bgJobs) ? session.bgJobs : [];
  if (!app || !list.length) return [];
  const jobsMod = require('./jobs');
  const inflight = require('./inflight');
  jobsMod.reserve(list.map((r) => r.id));   // a new job never takes the id (or the log) of an old one
  const mine = list.filter((r) => r && r.status && r.log && r.owner !== process.pid
    && (r.state === 'ORPHANED' || r.state === 'LOST' || (r.state === 'RUNNING' && !inflight.pidAlive(r.owner))));
  const out = [];
  for (const rec of mine) {
    rec.owner = process.pid; rec.state = 'RUNNING';
    const { jobsOf, track } = require('./tools/jobs');
    const jobs = jobsOf(app);
    const job = jobs.adopt(rec);
    require('./jobwatch').arm(app, session, job, rec.watch);   // before track(): what it said comes before how it ended
    require('./jobwatch').monitor(app, session, job);
    track(app, session, job, rec.command);
    follow(job, rec, jobs.onEvent);
    out.push(job);
  }
  if (out.length) { try { session.save(); } catch { /* the next save has it */ } }
  return out;
}

/** The same, said once on the live row. */
function attachAndSay(app, session) {
  const jobs = attach(app, session);
  const running = jobs.filter((j) => !j.done);
  if (running.length) require('./ui/operation').say(app, `Reattached ${running.length} background shell${running.length === 1 ? '' : 's'} · ${running.map((j) => j.label || j.command).join(' · ')}`);
  return jobs;
}

module.exports = { attach, attachAndSay, POLL_MS };
