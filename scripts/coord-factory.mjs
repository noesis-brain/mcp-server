#!/usr/bin/env node
// coord-factory.mjs — the factory of the Jot space "refine-note" (TCK-2125): it starts one Claude Code session for each
// ticket of that space, one after the other, and closes each session when its ticket is done. It has no model, so an
// empty space costs no tokens. The rules for the Chief are in skill-templates/noesis-chief.md, "The factory".
//
//   node coord-factory.mjs run  --chief-pid <pid> [--max <n>] [--name <chief name>] [--start-folder <dir>] [--once]
//   node coord-factory.mjs stop
//   node coord-factory.mjs list [--json]
//
// `run` is a background task of the Chief. Every TICK_MS it does one pass:
//   1. The heartbeat: every 5 minutes it reports the Chief (role chief, this space), so the page knows that a Chief runs.
//   2. The queue: GET /api/mcp/backlog/refine-queue, the open tickets of the space, oldest first.
//   3. Its own sessions. Each one has a record in started/. The ticket is closed: the session is closed. The session
//      asked a question on the ticket: the session is closed and the ticket is released, so the question holds no slot.
//      The session ended or stopped before the end: it is closed, and the ticket is started once more. After the second
//      failure the factory asks on the ticket. A session that stopped at Claude's usage limit is started again after a
//      pause that grows, and after LIMIT_TRIES of them the factory asks too: no ticket is started without an end.
//   4. New sessions, while fewer than --max run (1 by default) and the owner has not paused the sessions. The pause is read
//      again before each start. The folder comes from coord-note-folder.mjs. Two sessions never work on one note at the
//      same time, also when the other one is not the factory's own.
// `run` ends only with a line for the Chief: GONE (the Chief ended), STOP (the stop command), CHAT (a message for the
// Chief) or NEEDS YOU (something that needs judgment). Then the Chief starts it again. What it knows is on disk, so a
// restart loses nothing.
//
// Its files are in ~/.claude/coord/spaces/refine-note/, never beside the files of another Chief: started/ (the running
// sessions), done/ (their finished records), state.json, factory.lock (one factory per computer) and stop. factory.json
// is optional: {"claudeArgs": ["..."], "envFile": "<path>"}. An envFile sets the server of the sessions for a test, and
// only a localhost server is accepted in it.
//
// It ends only a process that it started, and macOS gives the number of an ended process and the name of a closed
// terminal to the next one. So it checks, just before the signal:
//   - a session that it found: the process began while the factory waited for this session, and its session file still has
//     the record's session id;
//   - a start whose session was never found: the record's tab still has the record's terminal, and the claude in it was
//     started with this ticket's name and command.
// It never ends a session that it found while that one is busy. When a fact cannot be read, it ends nothing and looks again on the next pass. The signal is
// SIGTERM, and the tab is closed when only a shell is left in it. On Windows it ends nothing (TCK-1907: a Chief stops no
// process there): the finished tab stays open for the owner.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { actDeps, readJson, sessionOfPid, transcriptFile } from './coord-close.mjs';
import { isWindows } from './coord-platform.mjs';
import { folderFor, liveChiefs, realIo } from './coord-note-folder.mjs';
import { START_WAIT_MS, loadStartConfig, realDeps as startDeps, startNote } from './coord-start.mjs';
import { HEARTBEAT_MS, alive, chatKey, chatReader, checkChat, dropLock, heartbeatBody, takeLock, touchLock, watchReads } from './coord-watch.mjs';
import { computerName, machineId } from './machine-id.mjs';

export const SPACE = 'refine-note';
export const TICK_MS = 20_000;
/** An idle session whose ticket is still open, with no question on it, has stopped before the end after this long. */
export const IDLE_MS = 5 * 60_000;
/** A session that works longer than this needs a look by the Chief. It is told once per session. */
export const LONG_MS = 2 * 60 * 60_000;
/** After this long, a session that cannot be closed no longer holds a slot, and after CLOSE_TELL_MS the Chief is told. */
export const CLOSE_SLOT_MS = 2 * 60_000;
export const CLOSE_TELL_MS = 15 * 60_000;
/** A session that stopped at Claude's usage limit is no failure: nothing starts for this long. Each further one in a row doubles it, up to the maximum. */
export const LIMIT_PAUSE_MS = 30 * 60_000;
export const LIMIT_PAUSE_MAX_MS = 4 * 60 * 60_000;
/** So many of them for one ticket before the factory asks on the ticket: 7.5 hours of pauses, longer than a limit of 5 hours lasts. */
export const LIMIT_TRIES = 5;
export const LIMIT_RE = /(hit your \w+ limit|usage limit reached|usage limit has reset|limit .{0,12}resets)/i;
/** So many attempts per ticket before the factory asks on the ticket. */
export const TRIES = 2;
/** So many failures in a row, over all tickets, mean that the fault is not in a ticket: the Chief must look. */
export const ROW_TELL = 4;

const configDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
export const spaceDir = () => path.join(configDir(), 'coord', 'spaces', SPACE);
const file = (...p) => path.join(spaceDir(), ...p);
const TICKET_RE = /^TCK-[1-9]\d{0,8}$/;
/** `ps` counts whole seconds, and the record is written just before the tab opens. */
const START_SLACK_MS = 5000;

// ── What is on disk ──────────────────────────────────────────────────────────────────────────

function writeJson(at, data) {
  fs.mkdirSync(path.dirname(at), { recursive: true });
  const tmp = `${at}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, at);
}

/** The records of the running sessions, oldest first. */
export function records() {
  let names = [];
  try { names = fs.readdirSync(file('started')).filter((n) => /^TCK-\d+\.json$/.test(n)); } catch { return []; }
  return names.map((n) => readJson(file('started', n))).filter((r) => r && TICKET_RE.test(r.ticket || '') && typeof r.startedAt === 'string').sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}
const saveRecord = (rec) => writeJson(file('started', `${rec.ticket}.json`), rec);
/** Moves a record to done/, with how its session ended. */
function archive(rec, outcome, now) {
  writeJson(file('done', `${rec.ticket}-${rec.startedAt.replace(/[:.]/g, '-')}.json`), { ...rec, outcome, endedAt: new Date(now).toISOString() });
  fs.rmSync(file('started', `${rec.ticket}.json`), { force: true });
}

/** The state that outlives a restart: the failures and the usage limits per ticket and in a row, the usage-limit pause, what the Chief was told. */
export function loadState() {
  const s = readJson(file('state.json'));
  const ok = s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  return { failures: ok.failures || {}, row: Number(ok.row) || 0, limits: ok.limits || {}, limitRow: Number(ok.limitRow) || 0, limitUntil: Number(ok.limitUntil) || 0, told: ok.told || {}, chat: ok.chat || {}, chatWoke: ok.chatWoke || {} };
}
const saveState = (s) => writeJson(file('state.json'), { failures: s.failures, row: s.row, limits: s.limits, limitRow: s.limitRow, limitUntil: s.limitUntil, told: s.told, chat: s.chat, chatWoke: s.chatWoke });

/** The launch arguments and the env file: {claudeArgs, envFile} or {error}. */
export function loadFactoryConfig() {
  const base = loadStartConfig();
  // A session that refines a note needs no browser. The other arguments are the owner's choice for every ticket session.
  const args = base.error ? null : base.config.claudeArgs.filter((a) => a !== '--chrome');
  const at = file('factory.json');
  if (!fs.existsSync(at)) return base.error ? { error: base.error } : { claudeArgs: args, envFile: null };
  const j = readJson(at);
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { error: `${at} must hold one JSON object` };
  for (const k of Object.keys(j)) if (k !== 'claudeArgs' && k !== 'envFile') return { error: `${at}: unknown field ${k}` };
  if (j.claudeArgs !== undefined && !(Array.isArray(j.claudeArgs) && j.claudeArgs.length <= 20 && j.claudeArgs.every((a) => typeof a === 'string' && a.length >= 1 && a.length <= 300 && !/[\u0000-\u001f\u007f]/.test(a)))) {
    return { error: `${at}: claudeArgs must be at most 20 strings` };
  }
  if (j.claudeArgs === undefined && base.error) return { error: base.error };
  if (j.envFile !== undefined) {
    const why = envFileProblem(j.envFile);
    if (why) return { error: `${at}: ${why}` };
  }
  return { claudeArgs: j.claudeArgs ?? args, envFile: j.envFile ?? null };
}

/** An env file is for tests only: it must name a Noesis server on this computer. */
export function envFileProblem(at) {
  let text;
  try { text = fs.readFileSync(at, 'utf8'); } catch { return `the env file ${at} cannot be read`; }
  const urls = [...text.matchAll(/^\s*(?:export\s+)?NOESIS_API_URL\s*=\s*["']?([^"'\s]+)/gm)].map((m) => m[1]);
  if (urls.length !== 1) return 'the env file must set NOESIS_API_URL once';
  let host;
  try { host = new URL(urls[0]).hostname; } catch { return 'NOESIS_API_URL is not a URL'; }
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost') ? null : `the env file names the server ${host}: only a localhost server is allowed`;
}

// ── One pass ─────────────────────────────────────────────────────────────────────────────────

/** The line that a new session gets. It names the code that the note's work used and that is not on this computer. */
export function promptOf(ticket, unseen, platform = process.platform) {
  const base = `/noesis-refine-ticket ${ticket.key}`;
  // The words go through a shell on macOS and through cmd.exe on Windows: only plain path characters are kept. The start on
  // Windows refuses every letter that is not ASCII, and one such folder name would then stop the whole queue.
  const plain = (p) => { const t = String(p).replace(/[^\p{L}\p{N} _.:/@+-]/gu, ''); return isWindows(platform) ? t.replace(/[^ -~]+/g, '_') : t; };
  const places = (unseen || []).map((p) => plain(p).trim()).filter(Boolean);
  if (places.length === 0) return base;
  const line = `${base} - the code of this note is not on this computer: ${places.join(', ')}`;
  return Array.from(line).slice(0, 290).join('').trimEnd();
}

const openRecord = (r) => !r.ending;
/** A record holds a slot while its session runs, and for a short time while it is being closed. */
export const holdsSlot = (r, now) => openRecord(r) || now - Date.parse(r.ending.since) < CLOSE_SLOT_MS;

/** What keeps a ticket from starting now, or null. `running` holds the note ids that a session works on. */
export function notYet(t, { recs, running, holderGone }) {
  if (t.waits_for_answer) return 'it waits for the owner\'s answer';
  if (recs.some((r) => r.ticket === t.key)) return 'its session runs or is being closed';
  if ((t.notes || []).some((n) => running.has(n.id))) return 'a session works on the same note for another ticket';
  if (t.bound_session_id && !holderGone(t.bound_session_id)) return 'another session holds it';
  return null;
}

/**
 * One pass over the queue. Returns {log: [...], tell: [...]}: `log` is what it did, `tell` is what needs the Chief.
 * Every fact comes from `deps`, so a test drives it without a terminal, a server or a clock.
 */
export async function pass(state, opts, deps) {
  deps.newTick?.();
  const log = [];
  const tell = [];
  const tellOnce = (id, text) => { if (!state.told[id]) { state.told[id] = new Date(deps.now()).toISOString(); tell.push(text); } };
  const now = deps.now();

  const queue = await deps.queue();
  if (queue === null) return { log: ['the queue could not be read: nothing was changed'], tell };
  const byKey = new Map(queue.map((t) => [t.key, t]));
  // What belongs to a ticket that left the queue is forgotten: a reopened ticket starts fresh.
  for (const m of [state.failures, state.limits]) for (const k of Object.keys(m)) if (!byKey.has(k)) delete m[k];

  // ── the sessions that run
  for (const rec of records()) {
    const t = byKey.get(rec.ticket) || null;
    if (!rec.ending) {
      const verdict = await judge(rec, t, state, deps, now);
      if (verdict === null) {
        if (now - Date.parse(rec.startedAt) >= LONG_MS) tellOnce(`long:${rec.ticket}:${rec.startedAt}`, `${rec.ticket} runs for more than ${LONG_MS / 3_600_000} hours in ${rec.path} (tab tck-${rec.ticket.slice(4)}): look whether it still works`);
        continue;
      }
      rec.ending = { outcome: verdict.outcome, why: verdict.why, since: new Date(now).toISOString() };
      saveRecord(rec);
      log.push(`${rec.ticket}: ${verdict.why}`);
      if (verdict.outcome === 'done') { state.row = 0; delete state.failures[rec.ticket]; }
      if (verdict.outcome === 'limit') {
        // With --max above 1, one limit stops several sessions: it is one step of the pause.
        if (now >= state.limitUntil) {
          state.limitUntil = now + Math.min(LIMIT_PAUSE_MS * 2 ** state.limitRow, LIMIT_PAUSE_MAX_MS);
          state.limitRow += 1;
        }
        state.limits[rec.ticket] = (state.limits[rec.ticket] || 0) + 1;
      } else state.limitRow = 0;
      if (verdict.outcome === 'failed') {
        state.row += 1;
        state.failures[rec.ticket] = (state.failures[rec.ticket] || 0) + 1;
      }
    }
    await finish(rec, t, state, deps, { log, tellOnce, now });
  }
  if (state.row >= ROW_TELL) {
    tell.push(`${state.row} sessions in a row stopped before the end, so the fault is probably not in one ticket: read done/ in ${spaceDir()} and the tabs before you start the factory again`);
    state.row = 0;
    return { log, tell };
  }

  // ── new sessions
  const paused = await deps.paused();
  if (paused !== false) {
    log.push(paused === null ? 'the owner\'s pause could not be read: nothing was started' : 'the owner paused the sessions: nothing was started');
    return { log, tell };
  }
  if (now < state.limitUntil) {
    log.push(`Claude's usage limit was reached: nothing starts before ${new Date(state.limitUntil).toISOString()}`);
    return { log, tell };
  }
  const chiefs = await deps.chiefs();
  if (chiefs === null) {
    log.push('the Chiefs of the space could not be read: nothing was started');
    return { log, tell };
  }
  // A note is taken too when its ticket is held by a session that is not the factory's own, such as the owner's.
  const held = queue.filter((t) => t.bound_session_id && !deps.holderGone(t.bound_session_id)).flatMap((t) => (t.notes || []).map((n) => n.id));
  // A ticket whose sessions stopped at the usage limit goes behind the others: its text can hold such words by itself.
  const order = [...queue].sort((a, b) => (state.limits[a.key] || 0) - (state.limits[b.key] || 0));
  let starts = 0;
  for (const t of order) {
    const recs = records();
    if (recs.filter((r) => holdsSlot(r, now)).length >= opts.max) break;
    const running = new Set([...held, ...recs.flatMap((r) => r.notes || [])]);
    const why = notYet(t, { recs, running, holderGone: deps.holderGone });
    if (why) continue;
    const place = folderFor(t, { chiefs, self: deps.self(), startFolder: opts.startFolder, io: deps.folderIo, platform: deps.platform });
    if (place.untrusted) {
      log.push(`${t.key}: ${place.why}`);
      tellOnce(`trust:${place.untrusted}`, `${t.key} waits: ${place.why}, and only the owner can change that. Ask the owner to run claude in that folder once, or start the factory in another folder`);
      continue;
    }
    if (!place.folder) { log.push(`${t.key}: left to another Chief (${place.case}): ${place.why}`); continue; }
    // A start takes up to 90 seconds, so the owner can have paused the sessions since the last one.
    if (starts > 0 && (await deps.paused()) !== false) { log.push('the owner paused the sessions: nothing more was started'); break; }
    starts += 1;
    // A ticket whose session is gone still names it, and the new session's bind would be refused.
    if (t.bound_session_id && !(await deps.unbind(t.key))) { log.push(`${t.key}: its binding to a gone session could not be released`); continue; }
    const r = await deps.start({ ticket: t.key, folder: place.folder, prompt: promptOf(t, place.unseen, deps.platform), extra: { notes: (t.notes || []).map((n) => n.id), case: place.case } });
    if (r.started) { log.push(`${t.key}: started in ${place.folder} (${place.case}), session ${String(r.sessionId).slice(0, 8)}`); continue; }
    if (r.busy) { log.push(`${t.key}: ${r.why}`); break; }
    log.push(`${t.key}: the start failed: ${r.why}`);
    if (r.trust) tellOnce(`trust:${place.folder}`, `${t.key}: ${r.why}`);
    // A start that left a record is judged on the next pass, as every session is. One that left none opened no tab at all,
    // and that fault is the same for every ticket.
    if (!r.record) { tell.push(`no session could be started for ${t.key}: ${r.why}`); break; }
  }
  return { log, tell };
}

/** How a running session ended, or null while it works. */
async function judge(rec, t, state, deps, now) {
  if (!t) return { outcome: 'done', why: 'its ticket is closed, or it left the space' };
  if (t.waits_for_answer) return { outcome: 'question', why: 'its session asked a question on the ticket' };
  const s = deps.session(rec);
  if (s === 'unknown') return null;
  if (s === null) return { outcome: 'failed', why: rec.found ? 'its session ended before the ticket was done' : 'no session appeared in its tab' };
  if (t.bound_session_id && t.bound_session_id !== rec.sessionId && !deps.holderGone(t.bound_session_id)) return { outcome: 'taken', why: 'another session holds its ticket' };
  if (s.status !== 'busy' && now - s.since >= IDLE_MS) {
    if (LIMIT_RE.test(deps.pane(rec))) return { outcome: 'limit', why: 'its session stopped at Claude\'s usage limit' };
    return { outcome: 'failed', why: s.status === 'waiting' ? 'its session waits at a dialog in the terminal' : 'its session stopped before the end' };
  }
  return null;
}

/** Closes the session of a record that is ending, then does what its outcome asks for. Repeated on every pass until it works. */
async function finish(rec, t, state, deps, { log, tellOnce, now }) {
  const closed = await deps.close(rec);
  if (!closed.ok) {
    if (now - Date.parse(rec.ending.since) >= CLOSE_TELL_MS) tellOnce(`close:${rec.ticket}:${rec.startedAt}`, `the session of ${rec.ticket} (pid ${rec.pid}, tab tck-${rec.ticket.slice(4)}) cannot be closed: ${closed.why}`);
    return;
  }
  // A ticket that goes on is free for its next session.
  if (t && t.bound_session_id && t.bound_session_id === rec.sessionId && !(await deps.unbind(rec.ticket))) {
    log.push(`${rec.ticket}: its session is closed, and its binding could not be released yet`);
    return;
  }
  const tries = rec.ending.outcome === 'failed' && (state.failures[rec.ticket] || 0) >= TRIES ? TRIES : rec.ending.outcome === 'limit' && (state.limits[rec.ticket] || 0) >= LIMIT_TRIES ? LIMIT_TRIES : 0;
  if (t && tries) {
    const asked = await deps.ask(rec.ticket, `${tries} Claude Code sessions stopped before this request was done. The last reason: ${rec.ending.why}.\n\nAnswer this question to let me try again. You can also add details to your answer, or drop the ticket.`);
    if (!asked) {
      log.push(`${rec.ticket}: the question could not be posted yet`);
      if (now - Date.parse(rec.ending.since) >= CLOSE_TELL_MS) tellOnce(`ask:${rec.ticket}:${rec.startedAt}`, `${rec.ticket} stopped ${tries} times (${rec.ending.why}), and the question about it cannot be posted on the ticket: tell the owner`);
      return;
    }
    delete state.failures[rec.ticket];
    delete state.limits[rec.ticket];
    log.push(`${rec.ticket}: asked the owner on the ticket after ${tries} sessions`);
  }
  archive(rec, rec.ending.outcome, now);
  log.push(`${rec.ticket}: ${closed.what}`);
}

// ── The loop ─────────────────────────────────────────────────────────────────────────────────

export async function run(opts, deps, io) {
  const state = loadState();
  let beatAt = null;
  let last = '';
  for (;;) {
    if (!io.alive(opts.chiefPid)) { io.out(`GONE: the Chief (pid ${opts.chiefPid}) has ended`); return 0; }
    if (io.stopAsked()) { io.out('STOP: the factory was stopped; its running sessions go on'); return 0; }
    io.touch();
    const now = deps.now();
    if (beatAt === null || now - beatAt >= HEARTBEAT_MS) {
      beatAt = now;
      await deps.heartbeat().catch((e) => io.log(`the heartbeat failed: ${(e && e.message) || e}`));
    }
    let r;
    try {
      r = await pass(state, opts, deps);
    } catch (e) {
      r = { log: [`the pass failed, and the next one tries again: ${(e && e.message) || e}`], tell: [] };
    }
    // The same line is not repeated on every pass of a long wait.
    const text = r.log.join('\n');
    if (text && text !== last) for (const l of r.log) io.log(l);
    last = text;
    const chat = await checkChat({ chat: deps.chat }, state, chatKey(opts.name), now);
    saveState(state);
    if (r.tell.length) { io.out(`NEEDS YOU: ${r.tell.join(' | ')}`); return 0; }
    if (chat) { io.out(`CHAT: ${chat.count} unread message(s) for you${chat.chats ? ` in chat ${chat.chats.join(', ')}` : ''}`); return 0; }
    if (opts.once) return 0;
    await io.sleep(TICK_MS);
  }
}

/** What `ps` prints, or null when it could not run. Status 1 is an answer: no such process. The start time of a process is in UTC and in English. */
export const psText = (args) => { const r = spawnSync('ps', args, { encoding: 'utf8', timeout: 5000, env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } }); return !r.error && (r.status === 0 || r.status === 1) ? String(r.stdout || '') : null; };

/** The real side of a pass. `act` is the machine: processes, terminal, Claude Code's own session list. `start` is what coord-start.mjs needs. */
export function realDeps(opts, cfg, factory, act = { ...actDeps({}), psText }, start = startDeps({})) {
  const call = async (method, p, body) => {
    const res = await fetch(cfg.baseUrl + p, {
      method,
      headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json', 'X-Client-OS': process.platform },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`${method} ${p} -> HTTP ${res.status}`);
    return res.json();
  };
  const quiet = async (fn, none) => { try { return await fn(); } catch { return none; } };
  const self = () => sessionOfPid(opts.chiefPid, act);
  // TCK-2200: the Chiefs, the chat count and the pause of a pass are one request, not three.
  const reads = watchReads(call, self, String(opts.space.id));
  let pauseRead = false;
  const platform = act.platform ?? process.platform;
  let agents = { at: 0, list: null };
  const listed = () => { if (Date.now() - agents.at > 5000) agents = { at: Date.now(), list: act.agents() }; return agents.list; };
  /** The record's session: {status, since}, null when it has ended, or 'unknown' when that cannot be read now. */
  const look = (rec) => {
    if (!rec.pid || !act.alive(rec.pid)) return null;
    if (!isWindows(platform)) {
      const text = act.psText(['-o', 'lstart=', '-p', String(rec.pid)]);
      const began = text === null ? NaN : Date.parse(`${text.trim()} UTC`);
      if (Number.isNaN(began)) return act.alive(rec.pid) ? 'unknown' : null;
      // The number belongs to another process now: ours began while the factory waited for this session to appear.
      const t0 = Date.parse(rec.startedAt);
      if (began < t0 - START_SLACK_MS || began > t0 + START_WAIT_MS + START_SLACK_MS) return null;
    }
    // Claude Code writes this file again and again, so one read can find half of it.
    const s = readJson(path.join(configDir(), 'sessions', `${rec.pid}.json`));
    if (!s || typeof s.sessionId !== 'string') return 'unknown';
    return s.sessionId === rec.sessionId ? { status: s.status || 'busy', since: Number(s.statusUpdatedAt) || Number(s.updatedAt) || 0 } : null;
  };
  /** The pids of the claude that a start left in its tab when its session was never found, or null when that cannot be read. */
  const leftIn = (rec) => {
    const tabs = act.iterm.sessionsOfTty(rec.iterm.tty);
    if (!Array.isArray(tabs)) return null;
    // The tab was closed. A new tab can have the same terminal name, and what runs there is not ours.
    if (!tabs.some((x) => x.uid === rec.iterm.uid)) return [];
    const text = act.psText(['-ww', '-t', rec.iterm.tty.replace('/dev/', ''), '-o', 'pid=,command=']);
    if (text === null) return null;
    const n = rec.ticket.slice(4);
    const ours = new RegExp(`^\\s*(\\d+)\\s+(?:\\S*/)?claude\\s(?:.*\\s)?-n tck-${n} /noesis-refine-ticket TCK-${n}(?:\\s|$)`);
    return text.split('\n').map((l) => ours.exec(l)).filter(Boolean).map((m) => Number(m[1]));
  };
  return {
    now: () => Date.now(),
    platform,
    folderIo: realIo(),
    self,
    queue: () => quiet(async () => (await call('GET', '/api/mcp/backlog/refine-queue')).tickets, null),
    newTick: () => {
      reads.newTick();
      pauseRead = false;
    },
    // The first look of a pass uses the pass's read. A later one is made because a pass that started a session must see a
    // pause that came in the meantime, so it asks again.
    paused: async () => {
      const sid = self();
      if (!sid || pauseRead) return act.paused(sid);
      pauseRead = true;
      // A failed read is "unknown", as act.paused says it: the pass goes on, and its messages to the Chief go out.
      const r = await quiet(() => reads.call('GET', `/api/mcp/coordination/inbox?session=${encodeURIComponent(sid)}&limit=1`), null);
      return r && r.pause ? Boolean(r.pause.paused) : null;
    },
    chiefs: () => quiet(async () => liveChiefs((await reads.call('GET', `/api/mcp/coordination/sessions?space=${opts.space.id}`)).sessions, opts.space.id), null),
    chat: chatReader(reads.call, self),
    session: look,
    pane: (rec) => (rec.iterm && !isWindows(platform) ? act.iterm.pane(rec.iterm.uid).split('\n').slice(-30).join('\n') : ''),
    /** A session of this computer that no longer runs. A session of another computer is never called gone from here, and a list without the Chief's own session is not complete. */
    holderGone: (sid) => { const l = listed(); return Array.isArray(l) && l.some((a) => a && a.pid === opts.chiefPid) && !l.some((a) => a && a.sessionId === sid) && transcriptFile(sid) !== null; },
    unbind: (key) => quiet(async () => { await call('DELETE', `/api/mcp/backlog/issues/${key}/binding`, { session_id: self(), force: true }); return true; }, false),
    ask: (key, body_md) => quiet(async () => { await call('POST', `/api/mcp/backlog/issues/${key}/messages`, { kind: 'question', body_md }); return true; }, false),
    start: (a) => startNote({ ...a, claudeArgs: factory.claudeArgs, envFile: factory.envFile, dir: file('started'), by: self(), selfPid: opts.chiefPid }, start),
    close: (rec) => closeOwn(rec, { ...act, look, leftIn, platform, reportGone: (r) => act.post('/api/mcp/coordination/sessions/heartbeat', { session_id: r.sessionId, state: 'gone', machine: os.hostname().slice(0, 100), ticket: r.ticket, note: 'closed by the refine-note factory' }) }),
    heartbeat: async () => {
      const body = heartbeatBody(act.agents(), opts.chiefPid, os.hostname(), (await act.paused(self())) === true, opts.space.id, { computer: computerName(), machineId: machineId(), chiefName: opts.name });
      if (!body) throw new Error('the Chief\'s session is not listed yet');
      const recs = records().filter(openRecord).length;
      return call('POST', '/api/mcp/coordination/sessions/heartbeat', { ...body, note: `factory: ${recs} running, at most ${opts.max}` });
    },
  };
}

/** Closes a session that the factory started (the header says how it knows that). {ok, what} or {ok: false, why}. */
export async function closeOwn(rec, deps) {
  const s = deps.look(rec);
  if (isWindows(deps.platform)) {
    if (s) await deps.reportGone(rec);
    return { ok: true, what: s ? 'its tab stays open: on Windows the factory ends no process' : 'its session has ended' };
  }
  if (s === 'unknown') return { ok: false, why: 'its process or its session file cannot be read now' };
  // A session that just closed its ticket may still write its last lines, and an idle one can be at work again.
  if (s && s.status === 'busy') return { ok: false, why: 'it is still busy' };
  // A start whose session was never found (the trust dialog, an error) can have left its claude in the tab.
  const pids = s ? [rec.pid] : !rec.found && rec.iterm && rec.iterm.tty ? deps.leftIn(rec) : [];
  if (pids === null) return { ok: false, why: 'its tab cannot be read now' };
  for (const pid of pids) { try { deps.kill(pid, 'SIGTERM'); } catch (e) { if (deps.alive(pid)) return { ok: false, why: `the signal failed: ${e.message}` }; } }
  if (pids.length && !(await deps.waitFor(() => pids.every((p) => !deps.alive(p)), 15_000))) return { ok: false, why: 'its process did not end after SIGTERM' };
  if (s) await deps.reportGone(rec);
  if (!rec.iterm || !rec.iterm.uid) return { ok: true, what: 'its session is closed' };
  const fg = rec.iterm.tty ? deps.foreground(rec.iterm.tty) : null;
  if (fg === null || fg.some((c) => !SHELL_RE.test(c))) return { ok: true, what: 'its session is closed, and its tab stays open because something else runs in it' };
  return { ok: true, what: `its session is closed, its tab: ${deps.iterm.close(rec.iterm.uid)}` };
}
const SHELL_RE = /^-?(?:\/bin\/|\/usr\/bin\/|\/opt\/homebrew\/bin\/)?(?:zsh|bash|sh|fish|login)(?:\s|$)/;

// ── The command line ─────────────────────────────────────────────────────────────────────────

/** The default name of the Chief of this space: Refine-<computer>, in the letters that a Chief's name may have. */
export const defaultName = (computer) => `Refine-${String(computer).normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '')}`.slice(0, 24).replace(/-$/, '');

export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const a = { cmd, max: 1, once: false, json: false };
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i];
    if (k === '--once') a.once = true;
    else if (k === '--json') a.json = true;
    else if (['--chief-pid', '--max', '--name', '--start-folder', '--space'].includes(k) && rest[i + 1] !== undefined) a[{ '--chief-pid': 'chiefPid', '--max': 'max', '--name': 'name', '--start-folder': 'startFolder', '--space': 'spaceName' }[k]] = rest[++i];
    else throw new Error(`unknown or incomplete argument ${k}`);
  }
  if (a.spaceName !== undefined && a.spaceName !== SPACE) throw new Error(`the factory works only on the space ${SPACE}`);
  if (!['run', 'stop', 'list'].includes(cmd)) throw new Error('usage: coord-factory.mjs run --chief-pid <pid> [--max <n>] [--name <name>] [--start-folder <dir>] [--once] | stop | list [--json]');
  if (cmd === 'run') {
    a.chiefPid = Number(a.chiefPid);
    if (!Number.isInteger(a.chiefPid) || a.chiefPid <= 1) throw new Error('--chief-pid <the pid of the Chief\'s Claude Code process> is required');
    a.max = Number(a.max);
    if (!Number.isInteger(a.max) || a.max < 1 || a.max > 10) throw new Error('--max must be a whole number from 1 to 10');
    if (a.name !== undefined && !/^[A-Za-z][A-Za-z0-9_-]{1,23}$/.test(a.name)) throw new Error('--name must be 2 to 24 letters, digits, _ or -, and start with a letter');
  }
  return a;
}

const stamp = () => new Date().toISOString().slice(11, 19);

export async function main(argv) {
  const args = parseArgs(argv);
  if (args.cmd === 'stop') { writeJson(file('stop'), { at: new Date().toISOString() }); console.log('The factory stops within a minute. Its running sessions go on.'); return 0; }
  if (args.cmd === 'list') {
    const recs = records();
    console.log(args.json ? JSON.stringify({ records: recs, state: loadState() }, null, 2) : recs.length ? recs.map((r) => `${r.ticket} ${r.ending ? `is being closed (${r.ending.why})` : 'runs'} · ${r.path} (${r.case}) · since ${r.startedAt}`).join('\n') : 'No session runs.');
    return 0;
  }
  const { loadConfig } = await import('./noesis-ticket-session.mjs');
  const cfg = loadConfig(process.cwd());
  if (!cfg) throw new Error('no Noesis API token (set NOESIS_API_TOKEN or configure the noesis MCP server)');
  const factory = loadFactoryConfig();
  if (factory.error) throw new Error(factory.error);
  // The space is made at the first start, and found by its key, never by its name.
  const res = await fetch(`${cfg.baseUrl}/api/mcp/backlog/refine-space`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`the space ${SPACE} could not be read: HTTP ${res.status}`);
  const { space } = await res.json();
  const opts = { chiefPid: args.chiefPid, max: args.max, name: args.name || defaultName(computerName()), startFolder: path.resolve(args.startFolder || process.cwd()), once: args.once, space };
  const lock = file('factory.lock');
  const held = takeLock(lock);
  if (held) { console.log(`ALREADY RUNNING: the factory with pid ${held} works on this space. Start no second one.`); return 0; }
  fs.rmSync(file('stop'), { force: true });
  console.error(`${stamp()} the factory works on "${space.name}" as ${opts.name}: at most ${opts.max} session(s) at a time, start folder ${opts.startFolder}`);
  try {
    return await run(opts, realDeps(opts, cfg, factory), {
      alive,
      stopAsked: () => fs.existsSync(file('stop')),
      touch: () => touchLock(lock),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      log: (l) => console.error(`${stamp()} ${l}`),
      out: (l) => console.log(l),
    });
  } finally {
    dropLock(lock);
  }
}

const isMain = (() => { try { return process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(String((e && e.message) || e)); process.exit(2); });
