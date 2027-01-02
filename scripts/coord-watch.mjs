#!/usr/bin/env node
// coord-watch.mjs — the Chief of Staff's watcher (TCK-1890, TCK-2000). It has no model, so it costs no tokens. The
// Chief starts it as a background task after a pass (`node coord-watch.mjs --wake --chief-pid ${CLAUDE_PID:-$PPID}`); it exits with
// one line that names the change, and the notification of that exit wakes the Chief. It types nothing into any
// terminal: the old watcher typed `/noesis-chief watch` into the Chief's terminal tab, once onto the owner's half-typed
// line (TCK-2000, message 452), and missed every change made while it was restarting (message 453).
//
//   node coord-watch.mjs --wake --chief-pid <pid> [--space <name|id|default>] [--repo <main checkout>] [--interval 300] [--once] [--dry-run]
//   node coord-watch.mjs --selftest
//
// What it watches, once a tick (10 s):
// - the scan (coord-scan.mjs), every --interval seconds: a changed result is posted as the whole picture of the
//   conflicts (the same call as the coord_report tool), and wakes the Chief;
// - TCK-1926: the questions and plan approvals that wait on the Chief's route: a new one wakes the Chief;
// - TCK-1983: the cards the owner answered: a new one wakes the Chief, whose pass wakes the stopped loop it concerns;
// - TCK-2000: a pause or a continue, a session that starts running while a pause stands, a session that starts waiting
//   (also one with no ticket), a ticket's status (read every 30 s while a ticket is at Deploying), origin/main
//   (`git ls-remote` every minute), and the scan's dead sessions. Before each scan it fetches origin (20 s, no password
//   prompt), except while a ship holds its lease.
// What it saw is saved after every tick in ~/.claude/coord/watch-state.json (COORD_WATCH_STATE for tests; '' saves
// nothing). A new start reads that file, so a change made while no watcher ran wakes the Chief at once. Without the
// file, the first read of each list only sets the baseline, because the Chief has just made its own pass.
// Every HEARTBEAT_MS it reports the Chief's heartbeat (role chief; paused while the pause stands, otherwise running) with the Chief's session id and folder from
// `claude agents --json`, so the Chief view does not show a Chief that waits on its watcher as stale. It exits when the
// Chief's process ends. The Chief is named by the pid of its Claude Code process (`${CLAUDE_PID:-$PPID}` in its Bash tool;
// TCK-1907: in Git Bash on Windows $PPID is 1, and Claude Code sets CLAUDE_PID).
// TCK-1907: each Chief runs one Jot space. --space names it (the MacBook's Chief runs the default space and may leave it
// out): the heartbeat reports it, every list the watcher reads (the board, the requests, the sessions, the decisions, the
// leases) is of that space, and the report names the Chief's session, so it resolves only that space's rows.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runTool } from './coord-platform.mjs';
import { defaultBranch, kindIn, loadProfiles, profileFor } from './coord-profile.mjs';
import { computerName, fitsLine, machineId } from './machine-id.mjs';
import { CLOSED_STATUSES, finishedState } from './coord-close.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ACTIVE_STATUSES = ['planning', 'ready_to_implement', 'implementing', 'iterating', 'ready_to_merge', 'deploying'];
/** What checkBoard says of a ticket that has left these statuses: it was closed. */
const NOT_ACTIVE = 'not active';
export const TICK_MS = 10_000;
/** How often the watcher reports the Chief's heartbeat: the server shows a Chief as stale after 10 minutes. */
export const HEARTBEAT_MS = 5 * 60 * 1000;
const BOARD_FIELDS = ['key', 'work_status', 'work_status_at', 'bound_session_id', 'branch', 'worktree', 'pinned_at', 'priority', 'open_question_count'];

/** What a wake depends on: each open conflict (kind, pair, severity) and each active ticket's status. */
export function fingerprint(scan) {
  const conflicts = (scan.conflicts || []).map((c) => `${c.kind}|${c.a}|${c.b || ''}|${c.severity}`);
  const tickets = (scan.tickets || []).map((t) => `${t.key}|${t.status || t.work_status || ''}`);
  // TCK-2000: a dead session of this computer (the scan's own list, never a conflict row) wakes the Chief to mark it gone.
  const dead = (Array.isArray(scan.dead) ? scan.dead : []).filter((d) => d && typeof d.sessionId === 'string').map((d) => `dead|${d.sessionId}`);
  return [...new Set([...conflicts, ...tickets, ...dead])].sort();
}

/** The lines that appeared and the lines that went away between two fingerprints. */
export function diffScans(prev, next) {
  const a = new Set(prev);
  const b = new Set(next);
  const added = next.filter((x) => !a.has(x));
  const gone = prev.filter((x) => !b.has(x));
  return { changed: added.length > 0 || gone.length > 0, added, gone };
}

/** The board the scanner reads: only the fields it needs, for the active statuses. */
export function boardOf(lists) {
  return { issues: lists.flat().map((i) => Object.fromEntries(BOARD_FIELDS.map((f) => [f, i[f] ?? null]))) };
}

/** How many 10-second ticks make one scan interval. */
export function ticksPerScan(intervalSeconds) {
  return Math.max(1, Math.round((intervalSeconds * 1000) / TICK_MS));
}

/**
 * One scan. `state.last` is the previous fingerprint (null before the first run). A change posts the scan. It never
 * throws: a failed board read or scan reports `error` and keeps the old baseline.
 */
export async function step(deps, state) {
  let scan;
  state.lists = null; // TCK-2000: the board this scan read; checkBoard reuses it instead of listing again
  try {
    const lists = await Promise.all(ACTIVE_STATUSES.map((s) => deps.listIssues(s)));
    state.lists = lists;
    scan = await deps.scan(boardOf(lists));
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
  const next = fingerprint(scan);
  if (state.last === null) {
    state.last = next;
    return { baseline: true, size: next.length };
  }
  const d = diffScans(state.last, next);
  if (!d.changed) return { changed: false };
  state.last = next;
  let posted = false;
  try {
    await deps.postReport(scan.conflicts || []);
    posted = true;
  } catch {
    /* the Chief posts again on its pass */
  }
  return { changed: true, added: d.added, gone: d.gone, posted };
}

/** TCK-2065: the key of this Chief in the saved chat state (its name, case ignored; else one key for a Chief with no name). */
export const chatKey = (name) => (typeof name === 'string' && CHIEF_NAME_RE.test(name) ? name.toLowerCase() : '-');

/**
 * TCK-2065: the Chiefs chat. `deps.chat()` reads the server's unread count for this Chief: the posts by someone else
 * after the Chief's read cursor (kept per Chief name) that are to all, to its space or to its name, with no time window,
 * as `{ count, newest_id }`. A newest id above the one this Chief was last woken for (`state.chat[key]`) wakes it. So a
 * post wakes the Chief once, not on every tick while it stays unread. Unlike the other triggers, the first read is no
 * baseline: posts that waited while no watcher ran (the PC slept) wake the Chief at once. A failed read changes nothing.
 */
export async function checkChat(deps, state, key = '-', now = Date.now()) {
  if (!deps.chat) return null;
  let r;
  try {
    r = await deps.chat();
  } catch {
    return null;
  }
  if (!r || !Number.isInteger(r.count) || !Number.isInteger(r.newest_id) || r.count <= 0) return null;
  const woken = state.chat && Number.isInteger(state.chat[key]) ? state.chat[key] : 0;
  const chats = Array.isArray(r.chats) ? r.chats.map((c) => c && c.id).filter(Number.isInteger) : [];
  const named = chats.length ? { chats } : {};
  if (r.newest_id <= woken) {
    // TCK-2069: the Chief was woken for these messages and they are still unread (its turn ended before the read, or the
    // wake was lost). It is woken again after CHAT_AGAIN_MS, at most CHAT_AGAIN_TIMES times, never on every tick.
    const mark = state.chatWoke && state.chatWoke[key];
    if (!mark || mark.id !== woken || mark.times >= CHAT_AGAIN_TIMES || now - mark.at < CHAT_AGAIN_MS) return null;
    state.chatWoke = { ...state.chatWoke, [key]: { id: woken, at: now, times: mark.times + 1 } };
    return { count: r.count, newest: r.newest_id, again: mark.times + 1, ...named };
  }
  state.chat = { ...(state.chat || {}), [key]: r.newest_id };
  state.chatWoke = { ...(state.chatWoke || {}), [key]: { id: r.newest_id, at: now, times: 0 } };
  return { count: r.count, newest: r.newest_id, ...named };
}

/** TCK-2069: a Chief that was woken for a message and did not read it is woken again after this long, this often at most. */
export const CHAT_AGAIN_MS = 15 * 60_000;
export const CHAT_AGAIN_TIMES = 3;
/** TCK-2069: how long the watcher asks only the Chiefs channel after the messenger's route refused it. */
export const CHAT_FALLBACK_MS = 5 * 60_000;

/**
 * TCK-2069: the messages that wake this Chief in all its chats, `{ count, newest_id, chats: [{ id, count }] }`. A Chief
 * with no name is in no chat (409), and an older server has no such route (404): then the count of the Chiefs channel is
 * asked, which has no `chats`, and for the next CHAT_FALLBACK_MS only that count.
 */
export const chatReader = (call, session, now = () => Date.now()) => {
  let channelUntil = 0;
  return async () => {
    const query = `session=${encodeURIComponent(session())}`;
    if (now() >= channelUntil) {
      try {
        return await call('GET', `/api/mcp/coordination/chats/wake?${query}`);
      } catch (e) {
        // Only a server with no messenger (404) and a Chief with no name (409) have the channel's count. Any other
        // failure (the network, a 500) is a failed read: the channel's count knows no direct chat and no group, so it
        // would say "nothing new" for a message that waits there.
        if (!/HTTP (404|409)\b/.test(String(e && e.message))) throw e;
        // Remembered only when the channel answers: a session the server does not know as a Chief yet is refused by
        // both, and it asks the messenger again at the next tick.
        const r = await call('GET', `/api/mcp/coordination/channel/unread?${query}`);
        channelUntil = now() + CHAT_FALLBACK_MS;
        return r;
      }
    }
    return call('GET', `/api/mcp/coordination/channel/unread?${query}`);
  };
};

/**
 * The questions and plans that wait for the Chief (TCK-1926): `state.requests` holds the open ids on its route. A new
 * id wakes the Chief. A failed read changes nothing; the first read only sets the baseline.
 */
export async function checkRequests(deps, state) {
  if (!deps.openRequests) return null;
  let list;
  try {
    list = await deps.openRequests();
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const ids = list.filter((r) => r && r.route === 'chief' && r.status === 'open' && Number.isInteger(r.id)).map((r) => r.id);
  const known = state.requests;
  state.requests = ids;
  if (!Array.isArray(known)) return null;
  const fresh = ids.filter((id) => !known.includes(id));
  if (!fresh.length) return null;
  return { fresh };
}

/** The open requests as the server lists them; anything but a list (a reply without `requests`) changes nothing. */
export const REQUESTS_PATH = '/api/mcp/coordination/requests';
export const SESSIONS_PATH = '/api/mcp/coordination/sessions';

/** TCK-1907: the list reads that name a space; every other path (the inbox, a keyed read, a write) is sent as it is. */
const SPACE_SCOPED = [REQUESTS_PATH, SESSIONS_PATH, '/api/mcp/coordination/decisions', '/api/mcp/coordination/leases', '/api/mcp/coordination/conflicts', '/api/mcp/backlog/issues'];
/** A GET path of one of those lists, with `space=` added for the Chief's space. */
export function scopePath(p, space) {
  if (!SPACE_SCOPED.includes(String(p).split('?')[0])) return p;
  return `${p}${p.includes('?') ? '&' : '?'}space=${encodeURIComponent(space)}`;
}

/**
 * What the scan reads as --requests (TCK-2000): the open requests and the sessions, so a publish that the ticket's
 * own Ship question already asks for gets a note, not a second card. A failed read gives an empty list: the scan
 * then makes the card as before, the safe direction.
 */
export function requestsInput(reqs, sessions) {
  const ok = (r, key) => (r && r.status === 'fulfilled' && r.value && Array.isArray(r.value[key]) ? r.value[key] : []);
  return { requests: ok(reqs, 'requests'), sessions: ok(sessions, 'sessions') };
}

/** Both lists the scan reads as --requests, each read on its own: one that fails gives an empty list, never a failed scan. */
export async function readScanInputs(call) {
  const [reqs, sessions] = await Promise.allSettled([call('GET', REQUESTS_PATH), call('GET', SESSIONS_PATH)]);
  return requestsInput(reqs, sessions);
}

/** The scan's command line: the board, the main checkout and the saved requests. C20 reads the Chief's saved check from its default file. */
export const scanArgv = (here, boardFile, repo, requestsFile, space = null) => [path.join(here, 'coord-scan.mjs'), '--board', boardFile, '--repo', repo, '--requests', requestsFile, ...(space ? ['--space', space] : []), '--json'];
/** The command line of "can this session close?" for every session of the Chief's space, into the watcher's own file (TCK-2193). */
export const closeArgv = (here, args, file) => [path.join(here, 'coord-close.mjs'), 'check', '--all', '--json', '--save-to', file, '--self-pid', String(args.chiefPid), '--repo', args.repo, ...(args.space ? ['--space', args.space] : [])];

/** Starts a process that outlives this one; its output goes nowhere. */
function startDetached(argv, program = process.execPath) {
  const child = spawn(program, argv, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => null);
  child.unref();
}

/** The pause the Chief's inbox reports (TCK-2000): one message of the Chief's own inbox, which reading never changes. */
export const pauseReader = (call, sessionOf) => async () => {
  const r = await call('GET', `/api/mcp/coordination/inbox?session=${encodeURIComponent(sessionOf())}&limit=1`);
  return r && r.pause && typeof r.pause === 'object' ? r.pause : null;
};
/** The sessions as the server lists them (TCK-2000); anything but a reply with `sessions` gives undefined. */
export const sessionsReader = (call) => async () => {
  const r = await call('GET', SESSIONS_PATH);
  return r ? r.sessions : undefined;
};
/**
 * The Chief's session id, from `claude agents --json` by its pid (TCK-2000). It is looked up until found and then kept,
 * so the watcher does not run `claude agents` every tick. Until then it is `chief-pid-<pid>`, whose inbox still gets the
 * pause sent to every session.
 */
export function chiefSessionOf(pid, list = agentsList) {
  let found = null;
  return () => {
    if (!found) found = sessionIdIn(list(), pid);
    return found || `chief-pid-${pid}`;
  };
}
export const requestsReader = (call) => async () => {
  const r = await call('GET', REQUESTS_PATH);
  return r ? r.requests : undefined;
};

/**
 * The cards the owner answered (TCK-1983): `state.answered` holds the answered ids of the last read. A new id wakes the
 * Chief. A failed read changes nothing; the first read only sets the baseline.
 */
export async function checkAnswered(deps, state) {
  if (!deps.answeredDecisions) return null;
  let list;
  try {
    list = await deps.answeredDecisions();
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const ids = list.filter((d) => d && d.status === 'answered' && Number.isInteger(d.id)).map((d) => d.id);
  const known = state.answered;
  state.answered = ids;
  if (!Array.isArray(known)) return null;
  const fresh = ids.filter((id) => !known.includes(id));
  if (!fresh.length) return null;
  return { fresh };
}

/** The 50 newest-created answered decisions, as the server lists them; anything but a list (a reply without `decisions`) changes nothing. */
export const ANSWERED_PATH = '/api/mcp/coordination/decisions?status=answered&limit=50';
export const decisionsReader = (call) => async () => {
  const r = await call('GET', ANSWERED_PATH);
  return r ? r.decisions : undefined;
};

export const WATCH_PATH = '/api/mcp/coordination/watch';

/** Which part of the watch read answers this GET, or null for a path that has a route of its own. */
export function watchPart(p) {
  const path = String(p);
  if (path === REQUESTS_PATH) return 'requests';
  if (path === ANSWERED_PATH) return 'decisions';
  if (/^\/api\/mcp\/coordination\/sessions(\?space=[^&]*)?$/.test(path)) return 'sessions';
  if (/^\/api\/mcp\/coordination\/inbox\?session=[^&]+&limit=1$/.test(path)) return 'inbox';
  return path.startsWith('/api/mcp/coordination/chats/wake?') ? 'chat' : null;
}

/**
 * One read a tick (TCK-2200): the server bills each request, and a tick asked five routes. `call` answers the five
 * GET paths above from one read of /coordination/watch, which `newTick` throws away. Every other call goes on as it is.
 * A part the server could not read is a failed read, as its own route's failure was. A server without the route (404)
 * is asked on the old routes, and is tried again after CHAT_FALLBACK_MS. With no session yet, the old routes are asked.
 */
export function watchReads(call, sessionOf, space, now = () => Date.now()) {
  let read = null;
  let oldUntil = 0;
  // The Chief's session is looked up once a tick: a lookup runs `claude agents` until the session is listed.
  let session = null;
  // Whose inbox answered last (TCK-2193): the session of this tick's one read, which can be older than a lookup made now.
  let inboxOf = null;
  const watched = async (method, p, body) => {
    const part = method === 'GET' ? watchPart(p) : null;
    if (part) session ??= sessionOf();
    const direct = () => {
      if (part === 'inbox') inboxOf = decodeURIComponent(/[?&]session=([^&]+)/.exec(String(p))[1]);
      return call(method, p, body);
    };
    if (!part || !session || now() < oldUntil) return direct();
    read ??= call('GET', `${WATCH_PATH}?session=${encodeURIComponent(session)}&space=${encodeURIComponent(space)}`);
    let all;
    try {
      all = await read;
    } catch (e) {
      if (!/HTTP 404\b/.test(String(e && e.message))) throw e;
      oldUntil = now() + CHAT_FALLBACK_MS;
      return direct();
    }
    if (!all || all[part] === null || all[part] === undefined) throw new Error(`the watch read has no ${part}`);
    if (part === 'inbox') inboxOf = session;
    return all[part];
  };
  return {
    call: watched,
    inboxOf: () => inboxOf,
    newTick: () => {
      read = null;
      session = null;
    },
  };
}

/** What a tick found that wakes the Chief, one phrase each; empty when nothing changed. */
export function changesOf(out) {
  const c = [];
  if (out.chat) {
    const where = out.chat.chats ? ` (chat ${out.chat.chats.join(', ')})` : '';
    c.push(out.chat.again
      ? `${out.chat.count} message(s) for you in the Chiefs messenger are still unread${where}: reminder ${out.chat.again} of ${CHAT_AGAIN_TIMES}`
      : `${out.chat.count} new message(s) for you in the Chiefs messenger${where}`);
  }
  if (out.scan && out.scan.changed) c.push(`the scan changed (+${out.scan.added.length} -${out.scan.gone.length})`);
  if (out.requests) c.push(`${out.requests.fresh.length} new question(s) or plan(s) on the Chief's route`);
  if (out.answered) c.push(`${out.answered.fresh.length} card(s) answered by the owner`);
  if (out.pause) c.push(out.pause.paused ? `the sessions were paused (by ${out.pause.by || 'the owner'})` : `the pause ended (by ${out.pause.by || 'the owner'})`);
  if (out.runningWhilePaused) c.push(`${out.runningWhilePaused.length} session(s) run although the pause stands: ${out.runningWhilePaused.join(', ')}`);
  if (out.stopped) c.push(out.stopped.minutes === null ? `every session with a ticket has stopped for the pause (${pauseWake(out.stopped.rows)})` : `sessions still work ${out.stopped.minutes} minutes after the pause (${pauseWake(out.stopped.rows)})`);
  if (out.finished) c.push(finishedLine(out.finished));
  if (out.waits) c.push(`${out.waits.length} session(s) started waiting: ${out.waits.join(', ')}`);
  if (out.statuses) c.push(`a ticket's status changed: ${out.statuses.join(', ')}`);
  if (out.main) c.push(`${out.mainRef || 'origin/main'} moved to ${out.main.slice(0, 8)}`);
  return c;
}

/** How often the slower reads run, in 10-second ticks: the board while a ticket is at Deploying (30 s), origin/main (60 s). */
export const DEPLOY_BOARD_TICKS = 3;
export const REMOTE_TICKS = 6;

/**
 * The pause (TCK-2000): `state.pauseId` is the newest pause or continue the Chief's inbox reports. A new one wakes the
 * Chief. While the pause stands, a session that reports `running` and was not running at the last read wakes it too (the
 * owner restarted it by hand, or it ignores the pause). Each list is read on its own: a failed read of one changes
 * nothing, and never hides the other. The first read sets the baseline.
 * TCK-2193: while the Chief's session is not known, the server answers with the pause of the default space. For a Chief of
 * another space that is a failed read (`ownPause`, which speaks of the read just made).
 */
export async function checkPause(deps, state) {
  if (!deps.pause || !deps.sessions) return null;
  const [pr, sr] = await Promise.allSettled([deps.pause(), deps.sessions()]);
  const pause = pr.status === 'fulfilled' && (!deps.ownPause || deps.ownPause()) ? pr.value : null;
  const sessions = sr.status === 'fulfilled' ? sr.value : null;
  state.pauseRead = Boolean(pause) && typeof pause === 'object'; // of this tick, never saved
  const out = {};
  if (pause && typeof pause === 'object') {
    const id = Number.isInteger(pause.message_id) ? pause.message_id : 0;
    const known = state.pauseId;
    state.pauseId = id;
    state.paused = pause.paused === true;
    state.pauseSince = state.paused && Number.isFinite(Date.parse(pause.since)) ? Date.parse(pause.since) : null;
    if (Number.isInteger(known) && id !== known && id > 0) out.pause = { paused: pause.paused === true, by: pause.by === 'chief' ? 'the Chief of Staff' : 'the owner' };
  }
  if (Array.isArray(sessions)) {
    const running = sessions.filter((s) => s && s.state === 'running' && typeof s.session_id === 'string' && s.role !== 'chief').map((s) => s.session_id).sort();
    const knownRunning = state.running;
    state.running = running;
    if (state.paused && Array.isArray(knownRunning)) {
      const fresh = running.filter((sid) => !knownRunning.includes(sid));
      if (fresh.length) out.runningWhilePaused = fresh;
    }
    // A session that started waiting, with or without a ticket: its wait's start is new.
    const waits = sessions.filter((s) => s && s.waiting && typeof s.waiting.since === 'string' && s.state !== 'gone').map((s) => `${s.session_id}|${s.waiting.since}`).sort();
    const knownWaits = state.waits;
    state.waits = waits;
    if (Array.isArray(knownWaits)) {
      const fresh = waits.filter((w) => !knownWaits.includes(w)).map((w) => w.split('|')[0]);
      if (fresh.length) out.waits = fresh;
    }
  }
  return Object.keys(out).length ? out : null;
}

// ---- How far a pause is (TCK-2193) ----
// "Pause all" reaches a session at its next prompt or tool call. Before TCK-2193 nothing told the owner when the last one
// had stopped: the Chief runs only when something wakes it, and no wake said so. So the watcher follows the pause to its
// end, tells the owner itself, and then wakes the Chief.

/** When the owner hears which sessions still work, in minutes after the pause. */
export const PAUSE_NEWS_MIN = [5, 60];
/** A session of another computer that has not reported for this long is left out: its computer is off, or it has crashed. */
const REMOTE_OLD_S = 6 * 60 * 60;

/**
 * Where each live session of the space stands while a pause is in force:
 *  - stopped: its turn has ended, or it waits at a question, a plan or a prompt (also one that waits on the Chief view);
 *  - background: its turn has ended, and a background task or a wakeup of it is still alive;
 *  - finishing: it has read the pause, and finishes its step;
 *  - unread: it has not read the pause yet (it is in a long step);
 *  - unknown: a session of another computer that works, or says that it paused (it says so in the middle of its step too).
 * On this computer `claude agents` and the hook's own note decide, never the server's state alone. A session of this
 * computer that `claude agents` does not list is no live session. `notes(sid)` is the hook's file of that session.
 */
export function pauseGroups(sessions, agents, notes, pcId, hasTicket = () => false) {
  const live = new Map((Array.isArray(agents) ? agents : []).filter((a) => a && typeof a.sessionId === 'string').map((a) => [a.sessionId, a]));
  const rows = [];
  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!s || typeof s.session_id !== 'string' || s.role === 'chief' || s.state === 'gone') continue;
    const agent = live.get(s.session_id) ?? null;
    const row = { sid: s.session_id, name: s.name || s.ticket || s.session_id.slice(0, 8), waits: Boolean(s.held || s.waiting), tasks: [] };
    const here = agent !== null || (Boolean(pcId) && s.machine_id === pcId);
    if (!here) {
      if (row.waits || s.state === 'idle' || s.state === 'waiting') rows.push({ ...row, group: 'stopped' });
      else if (!(s.age_seconds > REMOTE_OLD_S)) rows.push({ ...row, group: 'unknown', computer: s.computer || s.machine || 'another computer' });
      continue;
    }
    if (!agent) continue;
    const note = notes(s.session_id) ?? {};
    const turn = note.turn && typeof note.turn === 'object' ? note.turn : null;
    const tasks = turn && Array.isArray(turn.tasks) ? turn.tasks.filter((t) => typeof t === 'string') : [];
    const waits = row.waits || agent.status === 'waiting';
    const group = waits ? 'stopped'
      : tasks.length || (turn && turn.crons > 0) ? 'background'
        : agent.status !== 'busy' ? 'stopped'
          : note.paused === true ? 'finishing' : 'unread';
    rows.push({ ...row, waits, tasks: group === 'background' ? tasks : [], group });
  }
  // A session with no ticket reports nothing and gets no pause. One that works here is only named, so "stopped" claims no more
  // than it knows. A session with a ticket that the list does not have belongs to another space.
  const listed = new Set((Array.isArray(sessions) ? sessions : []).map((s) => s && s.session_id));
  for (const a of live.values()) {
    if (a.kind === 'background' || a.status !== 'busy' || listed.has(a.sessionId) || hasTicket(a.sessionId)) continue;
    rows.push({ sid: a.sessionId, name: a.name || a.sessionId.slice(0, 8), waits: false, tasks: [], group: 'outside' });
  }
  return rows;
}

const named = (rows) => rows.map((r) => r.name).join(', ');
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the owner reads, in the Chief's chat and in the notification. `minutes` null: every session has stopped. */
export function pauseNews(rows, minutes) {
  const of = (g) => rows.filter((r) => r.group === g);
  const [stopped, background, finishing, unread, unknown, outside] = ['stopped', 'background', 'finishing', 'unread', 'unknown', 'outside'].map(of);
  const lines = [];
  if (minutes === null) {
    const here = stopped.length + background.length;
    lines.push(here ? `Pause: every session with a ticket has stopped (${count(here, 'session')}).` : 'Pause: no session with a ticket works.');
  } else lines.push(`Pause: after ${minutes} minutes, ${count(finishing.length + unread.length, 'session still works', 'sessions still work')}.`);
  if (finishing.length) lines.push(`Finishing its step: ${named(finishing)}.`);
  if (unread.length) lines.push(`In a long step, the pause is not read yet: ${named(unread)}.`);
  if (background.length) lines.push(`Its turn has ended, but something of it still runs: ${background.map((r) => `${r.name} (${r.tasks.join('; ') || 'a wakeup'})`).join(', ')}.`);
  const waits = stopped.filter((r) => r.waits);
  if (waits.length) lines.push(`Waiting for an answer: ${named(waits)}.`);
  if (unknown.length) lines.push(`I cannot tell: ${unknown.map((r) => `${r.name} (on ${r.computer})`).join(', ')}.`);
  if (outside.length) lines.push(`Not reached by the pause, because it has no ticket: ${named(outside)}.`);
  return lines.join('\n').slice(0, 1900);
}

/** The same for the Chief's wake line, with every session by its group. */
export const pauseWake = (rows) => ['unread', 'finishing', 'background', 'unknown', 'outside', 'stopped']
  .map((g) => [g, rows.filter((r) => r.group === g)]).filter(([, r]) => r.length).map(([g, r]) => `${g}: ${named(r)}`).join('; ') || 'no session';

/**
 * Follows a pause to its end. `state.pauseTold` = { id, at, all }: the pause that it is about, the last of PAUSE_NEWS_MIN
 * that was told, and whether "every session has stopped" was told. Saved between watchers, so nothing is told twice.
 *  - Every session has stopped, seen on two ticks in a row (a turn that has just ended may go on): told once. When a session
 *    works again after that, also on two ticks, the next end is told again.
 *  - After 5 and after 60 minutes, when sessions still work: told once each; only the later one when both are due.
 * A read that failed concludes nothing: no session list, no list of this computer's sessions (an empty one too: the Chief
 * itself is in it), no pause. Without the pause of this tick, `state.paused` may be old, or of another Chief's space, because
 * watch-state.json is one file for all of them: then the marks stay as they are.
 */
export async function checkStopped(deps, state, now = Date.now()) {
  if (!deps.sessions || !deps.agents) return null;
  if (state.pauseRead === false) {
    state.pauseSeen = null;
    return null;
  }
  if (state.paused !== true) {
    delete state.pauseTold;
    state.pauseSeen = null;
    return null;
  }
  let sessions = null;
  let agents = null;
  try {
    [sessions, agents] = [await deps.sessions(), await deps.agents()];
  } catch { /* concluded below */ }
  if (!Array.isArray(sessions) || !Array.isArray(agents) || !agents.length) {
    state.pauseSeen = null;
    return null;
  }
  if (!state.pauseTold || state.pauseTold.id !== state.pauseId) state.pauseTold = { id: state.pauseId, at: 0, all: false };
  const told = state.pauseTold;
  const rows = pauseGroups(sessions, agents, deps.notes ?? (() => null), deps.pcId ?? null, deps.hasTicket);
  const works = rows.some((r) => r.group === 'finishing' || r.group === 'unread');
  const again = state.pauseSeen === works; // the same on two ticks in a row
  state.pauseSeen = works;
  if (!works) {
    if (!again || told.all) return null;
    told.all = true;
    return { rows, minutes: null };
  }
  if (!again && told.all) return null; // one tick of work after "stopped" is no news
  told.all = false;
  const minutes = Number.isFinite(state.pauseSince) ? (now - state.pauseSince) / 60_000 : 0;
  const due = PAUSE_NEWS_MIN.filter((m) => minutes >= m).at(-1) ?? 0;
  if (due <= told.at) return null;
  told.at = due;
  return { rows, minutes: due };
}

// ---- Finished sessions (TCK-2193) ----
// Only a whole pass of the Chief ran "can this session close?". So the finished session of TCK-2175 stayed open for 10
// hours, and nobody saw that the one of TCK-2190 waited for an answer. Now the watcher runs that check: after a ticket is
// closed, and at least every CLOSE_EVERY_MS. The check is a process of its own, because it takes some seconds and a tick
// must not wait, and because the closed ticket ends this watcher: the next one reads the result.

export const CLOSE_EVERY_MS = 15 * 60_000;
/** A session that can close, or that must answer, is named again after this long, this often at most. */
export const CLOSE_AGAIN_MS = 30 * 60_000;
export const CLOSE_AGAIN_TIMES = 3;
/** An older result says nothing about now (no watcher ran). */
const CLOSE_RESULT_MAX_MS = 20 * 60_000;

/**
 * What a new result has to say: `{ fresh, closeTold }`. A session is named when what the Chief has to do about it is new
 * (finishedState), and a "close" or an "ask" again after CLOSE_AGAIN_MS while it stands. A session that the check could not
 * read, or that works just now, keeps its mark, so the same answer later is not new. A closed session loses it, and so does
 * one that works on another ticket: a session can finish a second ticket, and that is news of its own.
 */
const WORDS_COUNT = ['asks-owner', 'answer-no']; // what the session says itself: other words are another reason
export function finishedNews(saved, told, now) {
  const fresh = [];
  const closeTold = {};
  for (const s of saved.sessions) {
    if (!s || typeof s.sessionId !== 'string' || !Array.isArray(s.reasons)) continue;
    const prev = told[s.sessionId];
    const f = finishedState(s, s.self === true ? s.pid : null);
    const status = s.ticket ? s.ticket.status : null;
    if (!f) {
      if (prev && !(status && status !== 'not-on-board' && !CLOSED_STATUSES.includes(status))) closeTold[s.sessionId] = prev;
      continue;
    }
    const why = f.code && !WORDS_COUNT.includes(f.code) ? f.code : f.why;
    const key = [s.ticket.key, f.kind, ...(why ? [why] : [])].join('|');
    const same = prev && prev.key === key;
    const again = same && f.kind !== 'look' && prev.times < CLOSE_AGAIN_TIMES && now - prev.at >= CLOSE_AGAIN_MS;
    closeTold[s.sessionId] = same && !again ? prev : { key, at: now, times: same ? prev.times + 1 : 0 };
    if (!same || again) fresh.push({ ...f, name: s.name || s.sessionId.slice(0, 8), ticket: s.ticket.status === 'shipped' ? s.ticket.key : `${s.ticket.key}, ${s.ticket.status}`, again: again ? prev.times + 1 : 0 });
  }
  return { fresh, closeTold };
}

/** The same as a phrase for the Chief's wake line. */
export function finishedLine(fresh) {
  // One line: the Chief reads the last line of the watcher's output.
  const said = (why) => { const t = why.replace(/\s+/g, ' ').trim(); return t.length > 400 ? `${t.slice(0, 399)}…` : t; };
  const one = (f) => `${f.name} (${f.ticket}${f.why ? `: ${said(f.why)}` : ''}${f.again ? `; reminder ${f.again} of ${CLOSE_AGAIN_TIMES}` : ''})`;
  const of = (kind) => fresh.filter((f) => f.kind === kind).map(one).join(', ');
  return [['close', 'finished, can close'], ['ask', 'finished, must say whether it can close'], ['look', 'finished, but stays open']]
    .map(([kind, text]) => [text, of(kind)]).filter(([, list]) => list).map(([text, list]) => `${text}: ${list}`).join('; ');
}

const noClose = () => ({ due: false, at: 0, seen: null, told: {} });

/**
 * Starts the check when it is due, and reads its result. `state.close` = { due, at, seen, told }: a ticket was closed, when
 * the last check was started, which result was read, and what was told; saved between watchers. During a pause nothing is
 * started and nothing is read: no session is closed then. The same in a tick that could not read the pause (checkStopped).
 */
export async function checkFinished(deps, state, now = Date.now()) {
  if (!deps.startClose || !deps.closeResult || state.paused === true || state.pauseRead === false) return null;
  const c = (state.close ??= noClose());
  if (c.due || now - c.at >= CLOSE_EVERY_MS || now < c.at) {
    c.due = false;
    c.at = now;
    try {
      await deps.startClose();
    } catch { /* the next one is due in CLOSE_EVERY_MS */ }
  }
  let saved = null;
  try {
    saved = await deps.closeResult();
  } catch { /* none yet */ }
  const at = saved && Array.isArray(saved.sessions) ? Date.parse(saved.checkedAt) : NaN;
  // Two checks can overlap, and the slower one writes last: an older result than the one read says nothing new.
  if (!Number.isFinite(at) || at <= (Date.parse(c.seen ?? '') || 0) || now - at > CLOSE_RESULT_MAX_MS) return null;
  c.seen = saved.checkedAt;
  const { fresh, closeTold } = finishedNews(saved, c.told, now);
  c.told = closeTold;
  return fresh.length ? fresh : null;
}

/**
 * The tickets' statuses (TCK-2000): on every scan tick (from the board the scan read), and every DEPLOY_BOARD_TICKS while
 * a ticket is at Deploying, so the Chief verifies a deploy within half a minute. A changed status wakes the Chief. The
 * first read sets the baseline; a failed read changes nothing.
 */
export async function checkBoard(deps, state, scanTick) {
  const deploying = state.statuses && Object.values(state.statuses).includes('deploying');
  let lists;
  if (scanTick) {
    lists = state.lists;
    state.lists = null;
    if (!lists) return null;
  } else {
    if (!(deploying && state.ticks % DEPLOY_BOARD_TICKS === 0)) return null;
    try {
      lists = await Promise.all(ACTIVE_STATUSES.map((s) => deps.listIssues(s)));
    } catch {
      return null;
    }
  }
  const statuses = {};
  for (const i of lists.flat()) if (i && typeof i.key === 'string') statuses[i.key] = i.work_status;
  const known = state.statuses;
  state.statuses = statuses;
  if (!known || typeof known !== 'object') return null;
  const changed = [...new Set([...Object.keys(known), ...Object.keys(statuses)])].filter((k) => known[k] !== statuses[k]).sort();
  return changed.length ? changed.map((k) => `${k} ${known[k] || 'new'} -> ${statuses[k] || NOT_ACTIVE}`) : null;
}

/** origin/main (TCK-2000): `git ls-remote` every REMOTE_TICKS; a new commit wakes the Chief. A failed read changes nothing. */
export async function checkMain(deps, state) {
  if (!deps.remoteHead || state.ticks % REMOTE_TICKS !== 0) return null;
  let sha;
  try {
    sha = await deps.remoteHead();
  } catch {
    return null;
  }
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) return null;
  const known = state.main;
  state.main = sha;
  return typeof known === 'string' && known !== sha ? sha : null;
}

/** TCK-2069: the lock of the one watcher of a Chief. A second watcher would wake the Chief twice for each change. */
export const lockFile = (chiefPid, dir = path.join(os.homedir(), '.claude', 'coord')) => path.join(dir, `watch-${chiefPid}.lock`);
/** A lock that its watcher has not touched for this long holds nothing: the pid in it may be another program's by now. */
export const LOCK_STALE_MS = 10 * 60_000;

/**
 * Takes the lock for this watcher. Returns null when it is taken, or the pid of the watcher that holds it. A watcher holds
 * the lock while it lives and touched the file in the last LOCK_STALE_MS (it touches it on every tick). When the file
 * cannot be written at all, the answer is null too: a watcher too many is better than no watcher.
 */
export function takeLock(file, io = {}) {
  const pid = io.pid ?? process.pid;
  const live = io.alive ?? alive;
  const now = io.now ?? (() => Date.now());
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch {
    return null;
  }
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(file, String(pid), { flag: 'wx' });
      return null;
    } catch (e) {
      if (!e || e.code !== 'EEXIST') return null;
    }
    let held = NaN;
    let age = Infinity;
    try {
      held = Number(fs.readFileSync(file, 'utf8').trim());
      age = now() - fs.statSync(file).mtimeMs;
    } catch { /* gone in the meantime: the next round takes it */ }
    if (Number.isInteger(held) && held > 1 && held !== pid && age < LOCK_STALE_MS && live(held)) return held;
    try {
      fs.unlinkSync(file);
    } catch { /* another watcher removed it */ }
  }
  return null;
}

/** Marks the lock as held now. */
export function touchLock(file, now = Date.now()) {
  try {
    const t = new Date(now);
    fs.utimesSync(file, t, t);
  } catch { /* the next tick tries again */ }
}

/** Gives the lock back, when it is this watcher's. */
export function dropLock(file, pid = process.pid) {
  try {
    if (Number(fs.readFileSync(file, 'utf8').trim()) === pid) fs.unlinkSync(file);
  } catch { /* no lock */ }
}

/** One 10-second tick: a scan on every `every`-th tick (after a fetch), then the other reads. `changes` lists what wakes the Chief. */
export async function tick(deps, state, every) {
  deps.newTick?.();
  const out = {};
  // TCK-2065: the chat first, before the scan, which can take up to 300 s: a post to the Chief wakes it within one tick.
  const chat = await checkChat(deps, state, deps.chatKey || '-', deps.now ? deps.now() : Date.now());
  if (chat) {
    out.chat = chat;
    out.changes = changesOf(out);
    return out;
  }
  const scanTick = state.ticks % every === 0;
  if (scanTick) {
    // TCK-2000: the scan measures against origin/main, so fetch it first; never while a ship holds its lease.
    if (deps.fetch) await deps.fetch().catch(() => null);
    out.scan = await step(deps, state);
  }
  const statuses = await checkBoard(deps, state, scanTick);
  if (statuses) {
    out.statuses = statuses;
    if (statuses.some((s) => s.endsWith(`-> ${NOT_ACTIVE}`))) (state.close ??= noClose()).due = true; // its session may be finished
  }
  const main = await checkMain(deps, state);
  if (main) { out.main = main; out.mainRef = deps.mainRef; }
  state.ticks++;
  const asked = await checkRequests(deps, state);
  if (asked) out.requests = asked;
  const answered = await checkAnswered(deps, state);
  if (answered) out.answered = answered;
  const paused = await checkPause(deps, state);
  if (paused) Object.assign(out, paused);
  const stopped = await checkStopped(deps, state, deps.now ? deps.now() : Date.now());
  if (stopped) out.stopped = stopped;
  const finished = await checkFinished(deps, state, deps.now ? deps.now() : Date.now());
  if (finished) out.finished = finished;
  const changes = changesOf(out);
  if (changes.length) out.changes = changes;
  return out;
}

// ---- What the watcher saw, kept between watchers (TCK-2000) ----

/** The file a watcher saves what it saw in: '' (COORD_WATCH_STATE) saves nothing. */
export const stateFile = () => (process.env.COORD_WATCH_STATE !== undefined ? process.env.COORD_WATCH_STATE : path.join(os.homedir(), '.claude', 'coord', 'watch-state.json'));

const idList = (v) => (Array.isArray(v) && v.every((x) => Number.isInteger(x)) ? v : undefined);

/** The state a watcher starts from: what the last watcher saw, so a change since then wakes the Chief at once. */
const textList = (v) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : undefined);

export function startState(saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const last = Array.isArray(s.last) && s.last.every((x) => typeof x === 'string') ? s.last : null;
  const out = { last, requests: idList(s.requests), answered: idList(s.answered), ticks: 0 };
  // TCK-2000 (AC16): what the other triggers saw.
  if (Number.isInteger(s.pauseId)) out.pauseId = s.pauseId;
  if (typeof s.paused === 'boolean') out.paused = s.paused;
  if (textList(s.running)) out.running = s.running;
  if (textList(s.waits)) out.waits = s.waits;
  if (s.statuses && typeof s.statuses === 'object' && !Array.isArray(s.statuses) && Object.values(s.statuses).every((v) => typeof v === 'string')) out.statuses = s.statuses;
  if (typeof s.main === 'string' && /^[0-9a-f]{40}$/.test(s.main)) out.main = s.main;
  // TCK-2065: the newest chat post each Chief (by name) was woken for.
  if (s.chat && typeof s.chat === 'object' && !Array.isArray(s.chat)) {
    const chat = Object.fromEntries(Object.entries(s.chat).filter(([, v]) => Number.isInteger(v)));
    if (Object.keys(chat).length) out.chat = chat;
  }
  // TCK-2069: when each Chief was last woken for its newest message, and how often it was reminded since.
  if (s.chatWoke && typeof s.chatWoke === 'object' && !Array.isArray(s.chatWoke)) {
    const ok = (v) => v && typeof v === 'object' && Number.isInteger(v.id) && Number.isFinite(v.at) && Number.isInteger(v.times) && v.times >= 0;
    const woke = Object.fromEntries(Object.entries(s.chatWoke).filter(([, v]) => ok(v)).map(([k, v]) => [k, { id: v.id, at: v.at, times: v.times }]));
    if (Object.keys(woke).length) out.chatWoke = woke;
  }
  return out;
}

/** The saved state, or null when there is none or it cannot be read. */
export function readSaved(file = stateFile()) {
  if (!file) return null;
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** Saves what the watcher saw (a whole-file write through a temporary file). */
export function saveState(state, file = stateFile(), now = Date.now()) {
  if (!file) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({
    savedAt: new Date(now).toISOString(), last: state.last, requests: state.requests ?? null, answered: state.answered ?? null,
    pauseId: state.pauseId ?? null, paused: state.paused ?? null, running: state.running ?? null, waits: state.waits ?? null,
    statuses: state.statuses ?? null, main: state.main ?? null, chat: state.chat ?? null, chatWoke: state.chatWoke ?? null,
  }));
  fs.renameSync(tmp, file);
  return true;
}

/**
 * What the Chief or the owner was told (TCK-2193), kept between watchers in a file per Jot space: a second Chief on this
 * computer runs another space, and its watcher writes watch-state.json too. '' (COORD_WATCH_MARKS) keeps nothing.
 */
export const marksFile = (space) => (process.env.COORD_WATCH_MARKS !== undefined
  ? process.env.COORD_WATCH_MARKS
  : path.join(os.homedir(), '.claude', 'coord', `watch-marks-${encodeURIComponent(isDefaultSpace(space) ? 'default' : String(space).trim().toLowerCase()).replace(/[^\w%.-]/g, '_')}.json`));

/** The marks a watcher starts from; a part that is not as it was written is left out. */
export function startMarks(saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const out = {};
  const told = s.pauseTold;
  if (told && Number.isInteger(told.id) && Number.isFinite(told.at) && typeof told.all === 'boolean') out.pauseTold = { id: told.id, at: told.at, all: told.all };
  const c = s.close;
  if (c && typeof c === 'object' && typeof c.due === 'boolean' && Number.isFinite(c.at) && c.told && typeof c.told === 'object' && !Array.isArray(c.told)) {
    const ok = (v) => v && typeof v.key === 'string' && Number.isFinite(v.at) && Number.isInteger(v.times);
    out.close = { due: c.due, at: c.at, seen: typeof c.seen === 'string' ? c.seen : null, told: Object.fromEntries(Object.entries(c.told).filter(([, v]) => ok(v))) };
  }
  return out;
}

export function saveMarks(state, file) {
  if (!file) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ pauseTold: state.pauseTold ?? null, close: state.close ?? null }));
  fs.renameSync(tmp, file);
  return true;
}

/**
 * Whether a ship holds its lease (TCK-2000): then the watcher does not fetch, so it never moves origin refs under a ship.
 * An expired lease holds nothing. An unreadable list counts as held (the safe direction: no fetch).
 */
export function shipLeaseHeld(leases) {
  const list = leases && Array.isArray(leases.leases) ? leases.leases : null;
  if (!list) return true;
  return list.some((l) => l && l.resource === 'ship' && l.expired !== true);
}

/** git with a 20-second limit, and never a password prompt (TCK-2000). */
export const gitOptions = () => ({ encoding: 'utf8', timeout: 20_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

/** The commit of the default branch on origin, read with `git ls-remote` (no fetch, no ref moved), or null. */
export function remoteMain(repo, run = spawnSync, branch = 'main') {
  const r = run('git', ['-C', repo, 'ls-remote', 'origin', `refs/heads/${branch}`], gitOptions());
  return r && r.status === 0 ? String(r.stdout || '').split(/\s/)[0] || null : null;
}

/** `git fetch origin` before a scan, so the scan measures against today's origin/main; skipped while a ship holds its lease. */
export async function fetchOrigin(repo, readLeases, run = spawnSync) {
  const leases = await Promise.resolve().then(readLeases).catch(() => null);
  if (shipLeaseHeld(leases)) return false;
  const r = run('git', ['-C', repo, 'fetch', '-q', 'origin'], gitOptions());
  return !!r && r.status === 0;
}

// ---- The Chief's heartbeat (TCK-2000) ----

const SESSION_ID_RE = /^[A-Za-z0-9._:-]{1,100}$/;
/** TCK-2065: a Chief's own name, the server's rule. */
const CHIEF_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{1,23}$/;

/**
 * The heartbeat the watcher sends for the Chief: its session id and folder from `claude agents --json`, role chief,
 * this machine, and state `paused` while the pause stands (TCK-2000), otherwise `running`. No note: the server keeps the
 * one the Chief wrote. Null when the Chief is not listed. TCK-2065: `pc` adds this PC's friendly name (`computer`) and its
 * stable id (`machineId`, scripts/machine-id.mjs), and the Chief's own name (`chiefName`, the watcher's --name).
 */
export function heartbeatBody(agents, pid, host, paused = false, space = undefined, pc = {}) {
  const row = (Array.isArray(agents) ? agents : []).find((a) => a && a.pid === pid);
  if (!row || typeof row.sessionId !== 'string' || !SESSION_ID_RE.test(row.sessionId)) return null;
  return {
    session_id: row.sessionId,
    // TCK-2000: while the pause stands, the Chief is paused too; a `running` beat would hide that on the Chief view.
    state: paused === true ? 'paused' : 'running',
    role: 'chief',
    machine: String(host).slice(0, 100),
    // A name the server would refuse (an emoji with a joiner, a tab, over 100 code points) is left out, never cut: the
    // server refuses the whole heartbeat for it, and the other two senders leave it out too.
    ...(typeof pc.computer === 'string' && fitsLine(pc.computer.trim(), 100) ? { computer: pc.computer.trim() } : {}),
    ...(typeof pc.machineId === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(pc.machineId) && !/^legacy:/i.test(pc.machineId) ? { machine_id: pc.machineId } : {}),
    // TCK-2065: the Chief's own name (--name), so a Chief whose session id changed (a /clear) keeps its name on the server.
    ...(typeof pc.chiefName === 'string' && CHIEF_NAME_RE.test(pc.chiefName) ? { chief_name: pc.chiefName } : {}),
    ...(typeof row.cwd === 'string' && row.cwd ? { cwd: row.cwd.slice(0, 500) } : {}),
    // TCK-1907: the Chief's space, only when --space named one (a client of the default space leaves it out).
    ...(space !== undefined ? { space } : {}),
  };
}

/** True while a process with this pid exists (EPERM: it exists but belongs to another user). */
export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/** The session id `claude agents --json` reports for this pid, or null. */
export function sessionIdIn(agents, pid) {
  const row = (Array.isArray(agents) ? agents : []).find((a) => a && a.pid === pid);
  return row && typeof row.sessionId === 'string' && row.sessionId ? row.sessionId : null;
}

/** One `claude agents --json` run, or null when it failed, timed out or printed no list. */
function agentsList() {
  // TCK-1907: claude is a .cmd shim on Windows: runTool starts it through the shell, with these fixed arguments.
  const run = runTool('claude', ['agents', '--json'], { encoding: 'utf8', timeout: 20_000 });
  if (!run || run.status !== 0 || run.error) return null;
  try {
    const v = JSON.parse(run.stdout || '');
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

async function apiConfig() {
  const { loadConfig } = await import('./noesis-ticket-session.mjs');
  return loadConfig(process.cwd());
}

/**
 * The branch whose moves wake the Chief. A plain repository: its default branch. Noesis itself and a study space: main on
 * origin, as before, so a merge of a colleague into the default branch of a study repository wakes nobody.
 */
export function watchedBranch(repo, space, loaded = loadProfiles()) {
  const kind = kindIn(space && loaded.profiles ? profileFor(loaded.profiles, space) : { kind: null }, repo);
  return kind === 'plain' ? defaultBranch(repo) : { branch: 'main', remote: true };
}

/** A refused call, with the code and the details of the server's answer (TCK-2193: what a refused message must not hide). */
async function httpError(text, res) {
  const e = new Error(text);
  try {
    const body = await res.json();
    if (body && typeof body.error_code === 'string') e.code = body.error_code;
    if (body && body.details && typeof body.details === 'object') e.details = body.details;
  } catch { /* no JSON: the status says enough */ }
  return e;
}

/**
 * Sends the owner a message in the Chief's own chat with the owner (TCK-2193), which also gives the notification of the
 * messenger: `{ sent: true, chat }`, or `{ sent: false, why }`. It looks first: a refused send would mark the owner's unread
 * messages as read, and the Chief would never see them. When messages wait there, nothing is sent. A message that arrives
 * between the look and the send is refused with its text (NEW_MESSAGES), so the text goes into `why`.
 */
export const ownerTeller = (call, sessionOf) => async (text) => {
  // Only a code of the server is a word: a time-out of fetch has the number 23.
  const reason = (e) => (e && typeof e.code === 'string' && e.code ? e.code : String((e && e.message) || e).slice(0, 200));
  const failed = (e) => ({ sent: false, why: reason(e) });
  let chat;
  const session = sessionOf();
  try {
    const { chats } = await call('GET', `/api/mcp/coordination/chats?session=${encodeURIComponent(session)}`);
    chat = (Array.isArray(chats) ? chats : []).find((c) => c && c.kind === 'direct' && Number.isInteger(c.id));
  } catch (e) {
    return failed(e);
  }
  if (!chat) return { sent: false, why: 'the Chief has no chat with the owner' };
  if (chat.unread > 0) return { sent: false, why: `${count(chat.unread, 'message')} of the owner wait${chat.unread === 1 ? 's' : ''} unread in chat ${chat.id}` };
  try {
    await call('POST', `/api/mcp/coordination/chats/${chat.id}/messages`, { session_id: session, body: text });
    return { sent: true, chat: chat.id };
  } catch (e) {
    const news = e && e.code === 'NEW_MESSAGES' && e.details && Array.isArray(e.details.messages) ? e.details.messages : [];
    // With no answer at all, the server may have stored it. It is never sent again from here.
    if (!news.length) return /HTTP \d/.test(String(e && e.message)) ? failed(e) : { sent: false, why: `no answer to the message: ${reason(e)}. It may have arrived: look in chat ${chat.id} first` };
    // Whole, because the server counts them as read now: nobody is woken for them again.
    const lines = news.map((m) => `#${m && m.id} from ${m && m.from}${m && m.reply && m.reply.body ? ` (a reply to "${String(m.reply.body).replace(/\s+/g, ' ')}")` : ''}: "${String((m && m.body) || '').replace(/\s+/g, ' ')}"${m && Array.isArray(m.files) && m.files.length ? ` (with ${count(m.files.length, 'file')}: read chat ${chat.id})` : ''}`);
    return { sent: false, why: `new messages came in chat ${chat.id}, and they count as read now, so read them here: ${lines.join(' ')}${e.details.more === true ? ' (more wait in that chat)' : ''}` };
  }
};

/** What the watcher reaches outside itself. A test gives its own, and without `start` nothing is started. */
const REAL_IO = { fetch: (...a) => fetch(...a), agents: () => agentsList(), start: (argv) => startDetached(argv) };
async function realDeps(args, cfg, io = REAL_IO) {
  const base = watchedBranch(args.repo, args.space);
  // TCK-1907: every list the watcher reads is of the Chief's space ("default" for a Chief that names none). `io` lets
  // the self-test record the real calls.
  const call = async (method, p0, body) => {
    const p = method === 'GET' ? scopePath(p0, args.space ?? 'default') : p0;
    const res = await io.fetch(cfg.baseUrl + p, {
      method,
      headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw await httpError(`${method} ${p} -> HTTP ${res.status}`, res);
    return res.json();
  };
  const dir = path.join(os.homedir(), '.claude', 'coord');
  fs.mkdirSync(dir, { recursive: true });
  const boardFile = path.join(dir, `watch-board-${args.chiefPid}.json`); // one file per Chief
  const chiefSession = chiefSessionOf(args.chiefPid, io.agents);
  const requestsFile = path.join(dir, `watch-requests-${args.chiefPid}.json`);
  const closeFile = path.join(dir, `watch-finished-${args.chiefPid}.json`);
  const reads = watchReads(call, chiefSession, args.space ?? 'default');
  return {
    listIssues: async (status) => (await call('GET', `/api/mcp/backlog/issues?status=${status}`)).issues || [],
    scan: async (board) => {
      fs.writeFileSync(boardFile, JSON.stringify(board));
      fs.writeFileSync(requestsFile, JSON.stringify(await readScanInputs(call)));
      const r = spawnSync(process.execPath, scanArgv(HERE, boardFile, args.repo, requestsFile, args.space), { encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024 });
      if (r.status !== 0) throw new Error(`coord-scan exit ${r.status}: ${(r.stderr || '').slice(0, 200)}`);
      return JSON.parse(r.stdout);
    },
    // TCK-1907: the report names the Chief's session, so the server resolves only the rows of the Chief's space. A Chief
    // of another space whose session is not listed yet posts nothing (reportFor throws): the tick counts it as a post that
    // failed, and the Chief's own pass posts it with its session.
    postReport: async (conflicts) => {
      const body = reportFor(conflicts, chiefSession(), args.space);
      return args.dryRun ? console.error(`[dry-run] would post ${conflicts.length} conflict(s)`) : call('POST', '/api/mcp/coordination/report', body);
    },
    // TCK-2200: the five reads below are one request a tick.
    newTick: reads.newTick,
    // TCK-1926: the open questions and plans; the watcher keeps only those on the Chief's route.
    openRequests: requestsReader(reads.call),
    // TCK-1983: the answered cards; a new one wakes the Chief, whose pass wakes the stopped loop it concerns.
    answeredDecisions: decisionsReader(reads.call),
    // TCK-2000 (AC16): the pause the Chief's inbox reports, the sessions, origin/main, and a fetch before each scan.
    pause: pauseReader(reads.call, chiefSession),
    ownPause: () => isDefaultSpace(args.space) || !String(reads.inboxOf() ?? 'chief-pid-').startsWith('chief-pid-'),
    sessions: sessionsReader(reads.call),
    // TCK-2193: what runs on this computer, asked only while a pause stands, and the ticket hook's own note of a session.
    agents: async () => io.agents(),
    // The ticket hook's own files: the ticket of a session, and the mark of a Chief of Staff.
    hasTicket: (sid) => ['.json', '.chief.json'].some((end) => fs.existsSync(path.join(process.env.TCK_BINDINGS_DIR || path.join(os.homedir(), '.claude', 'tck-bindings'), `${String(sid).replace(/[^A-Za-z0-9_-]/g, '')}${end}`))),
    notes: (sid) => readSaved(path.join(process.env.COORD_STATE_DIR || path.join(os.homedir(), '.claude', 'coord-inbox'), `${sid.replace(/[^A-Za-z0-9_-]/g, '')}.json`)),
    pcId: machineId(),
    startClose: async () => io.start?.(closeArgv(HERE, args, closeFile)),
    closeResult: async () => readSaved(closeFile),
    tellOwner: args.dryRun ? async (text) => (console.error(`[dry-run] would tell the owner: ${text}`), { sent: false, why: 'dry run' }) : ownerTeller(call, chiefSession),
    // TCK-2065: the unread messages that wake this Chief (no time window), and its key in the saved chat state.
    chat: chatReader(reads.call, chiefSession),
    chatKey: chatKey(args.name),
    // A repository without a remote has only its own default branch, and nothing to fetch.
    mainRef: base.remote ? `origin/${base.branch}` : base.branch,
    remoteHead: async () => (base.remote ? remoteMain(args.repo, spawnSync, base.branch) : String(spawnSync('git', ['-C', args.repo, 'rev-parse', base.branch], gitOptions()).stdout || '').trim()),
    ...(base.remote ? { fetch: async () => fetchOrigin(args.repo, () => call('GET', '/api/mcp/coordination/leases')) } : {}),
    // TCK-2000: the Chief's heartbeat, so a Chief that waits on its watcher is not shown as stale.
    heartbeat: async (paused) => {
      const body = heartbeatBody(io.agents(), args.chiefPid, os.hostname(), paused, args.space, { computer: computerName(), machineId: machineId(), chiefName: args.name });
      if (!body) return null;
      if (args.dryRun) return console.error(`[dry-run] would report the Chief ${body.session_id} ${body.state}`);
      return call('POST', '/api/mcp/coordination/sessions/heartbeat', body);
    },
  };
}

/** TCK-1907: the report body: the conflicts, and the Chief's session when it is a real session id (not the pid fallback). */
export function reportBody(conflicts, sessionId) {
  return typeof sessionId === 'string' && SESSION_ID_RE.test(sessionId) && !sessionId.startsWith('chief-pid-') ? { conflicts, session_id: sessionId } : { conflicts };
}

/** Whether a --space value is the default space ("default" in any case, or none). */
export const isDefaultSpace = (space) => space === undefined || String(space).trim().toLowerCase() === 'default';

/**
 * TCK-1907: the report to post. A Chief of a space other than the default one must name its session: a report with no
 * session counts as the default space, and would resolve the default space's rows. So without one it throws.
 */
export function reportFor(conflicts, sessionId, space) {
  const body = reportBody(conflicts, sessionId);
  if (!body.session_id && !isDefaultSpace(space)) {
    throw new Error(`the Chief's session is not listed yet: a report of space ${space} is not posted, because without a session it would count as the default space`);
  }
  return body;
}

/** A --space value: a space's name, its id or "default"; at most 60 characters, no control or invisible characters. */
const SPACE_ARG_RE = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,60}$/u;

export function parseArgs(argv) {
  const out = { repo: process.cwd(), interval: 300, once: false, dryRun: false, chiefPid: 0, wake: false, space: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--wake') out.wake = true;
    else if (a === '--once') out.once = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--repo') out.repo = path.resolve(argv[++i] || '');
    else if (a === '--interval') out.interval = Math.max(60, Number(argv[++i]) || 300);
    else if (a === '--chief-pid') out.chiefPid = Number(argv[++i]) || 0;
    else if (a === '--name') {
      // TCK-2065: the Chief's own name: its heartbeat sends it, and its chat state is kept under it.
      const v = String(argv[++i] ?? '').trim();
      if (!CHIEF_NAME_RE.test(v)) throw new Error('--name needs a Chief name: 2 to 24 letters, digits, - or _, starting with a letter');
      out.name = v;
    }
    else if (a === '--space') {
      const v = String(argv[++i] ?? '').trim();
      if (!SPACE_ARG_RE.test(v)) throw new Error('--space needs a space name, id or "default" (at most 60 characters)');
      // A Chief runs one space: "all" would read every space and report them as one.
      if (v.toLowerCase() === 'all') throw new Error('--space all is refused: a Chief runs one space');
      out.space = v;
    } else throw new Error(`unknown argument ${a}`);
  }
  return out;
}

const stamp = () => new Date().toISOString().slice(11, 19) + 'Z';
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

/** Tells the owner, and says for the Chief whether it arrived. Never throws. */
export async function tellNews(deps, text) {
  let r;
  try {
    r = deps.tellOwner ? await deps.tellOwner(text) : { sent: false, why: 'this watcher cannot send messages' };
  } catch (e) {
    r = { sent: false, why: String((e && e.message) || e) };
  }
  if (r && r.sent) return `the owner was told this in chat ${r.chat}`;
  return `the owner was NOT told (${(r && r.why) || 'unknown'}): tell the owner now with PushNotification and in your report: ${text.replace(/\s*\n\s*/g, ' ')}`;
}

/**
 * `--wake`: watch until something changes, then print one line that names it and exit 0. The lines that are not the
 * answer (the start, a failed scan) go to stderr, so the Chief reads the change as the last line of the output.
 */
export async function watch(args, deps, io = { alive, now: () => Date.now(), sleep, save: saveState, read: readSaved, log: (l) => console.error(l), out: (l) => console.log(l), marks: marksFile(args.space) }) {
  const state = { ...startState(io.read()), ...startMarks(io.marks ? readSaved(io.marks) : null) };
  const every = ticksPerScan(args.interval);
  io.log(`${stamp()} watching Chief pid ${args.chiefPid}, a scan every ${every * (TICK_MS / 1000)} s${state.last ? ' (from the saved state)' : ''}`);
  let beatAt = null;
  for (;;) {
    if (!io.alive(args.chiefPid)) {
      io.out(`GONE: the Chief (pid ${args.chiefPid}) has ended`);
      return 0;
    }
    if (args.lock) touchLock(args.lock, io.now());
    if (beatAt === null || io.now() - beatAt >= HEARTBEAT_MS) {
      beatAt = io.now();
      try {
        await deps.heartbeat(state.paused === true);
      } catch (e) {
        io.log(`${stamp()} heartbeat failed: ${(e && e.message) || e}`);
      }
    }
    let r;
    try {
      r = await tick(deps, state, every);
    } catch (e) {
      // Nothing in a tick may end the watcher: the next tick reads everything again.
      io.log(`${stamp()} tick failed, still watching: ${(e && e.message) || e}`);
      await io.sleep(TICK_MS);
      continue;
    }
    try {
      io.save(state);
      saveMarks(state, io.marks);
    } catch (e) {
      io.log(`${stamp()} could not save what it saw: ${(e && e.message) || e}`);
    }
    if (r.scan && r.scan.error) io.log(`${stamp()} scan failed, kept the old baseline: ${r.scan.error}`);
    if (r.changes) {
      // TCK-2193: the owner hears it from here, before the Chief is woken: a Chief's turn can fail or take long. What was
      // told is saved above, so a watcher that ends in this moment never tells it twice.
      const told = r.stopped ? await tellNews(deps, pauseNews(r.stopped.rows, r.stopped.minutes)) : null;
      io.out(`CHANGE: ${[...r.changes, ...(told ? [told] : [])].join('; ')}`);
      return 0;
    }
    if (args.once && r.scan) return 0;
    await io.sleep(TICK_MS);
  }
}

async function main(argv) {
  const args = parseArgs(argv);
  if (!(args.chiefPid > 1)) throw new Error('--chief-pid <the Chief session pid> is required');
  if (!args.wake) throw new Error('run it with --wake as a background task: it exits on a change and types nothing (TCK-2000)');
  if (spawnSync('git', ['-C', args.repo, 'rev-parse', '--git-dir'], gitOptions()).status !== 0) throw new Error(`${args.repo} is not in a git repository: start the watcher in your repository, or name it with --repo`);
  const cfg = await apiConfig();
  if (!cfg) throw new Error('no Noesis API token (set NOESIS_API_TOKEN or configure the noesis MCP server)');
  return watchLocked(args, () => realDeps(args, cfg));
}

/**
 * TCK-2069: watches under the Chief's lock. A second watcher for the same Chief says which one watches already and ends
 * at once. A dry run and a single scan (`--once`) wait for nothing, so they take no lock.
 */
export async function watchLocked(args, makeDeps, io = {}) {
  const lock = io.lock ?? lockFile(args.chiefPid);
  const free = Boolean(args.dryRun || args.once);
  const held = free ? null : takeLock(lock, io);
  if (held) {
    (io.out ?? ((l) => console.log(l)))(`ALREADY WATCHING: the watcher with pid ${held} watches this Chief (pid ${args.chiefPid}). Start no second one: its end wakes you.`);
    return 0;
  }
  try {
    return await (io.watch ?? watch)(free ? args : { ...args, lock }, await makeDeps());
  } finally {
    if (!free) dropLock(lock, io.pid ?? process.pid);
  }
}

async function selftest() {
  let n = 0;
  let bad = 0;
  const eq = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
  };
  const me = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const c = (kind, a, b, severity = 'medium') => ({ kind, a, b, severity, detail: 'd' });
  const t = (key, status) => ({ key, status });
  eq('fingerprint: conflicts and ticket statuses, sorted, once each', fingerprint({ conflicts: [c('C4', 'TCK-2', 'TCK-1'), c('C4', 'TCK-2', 'TCK-1')], tickets: [t('TCK-1', 'implementing')] }), ['C4|TCK-2|TCK-1|medium', 'TCK-1|implementing']);
  eq('fingerprint: a severity change is a change', diffScans(fingerprint({ conflicts: [c('C2', 'TCK-1', 'TCK-2', 'low')] }), fingerprint({ conflicts: [c('C2', 'TCK-1', 'TCK-2', 'high')] })).changed, true);
  eq('diff: added and gone', diffScans(['a', 'b'], ['b', 'c']), { changed: true, added: ['c'], gone: ['a'] });
  eq('fingerprint: a dead session of this computer is a change (the Chief marks it gone); a row with no id is not', diffScans(fingerprint({ tickets: [t('TCK-1', 'implementing')] }), fingerprint({ tickets: [t('TCK-1', 'implementing')], dead: [{ sessionId: 'sess-9' }, { pid: 3 }, null] })), { changed: true, added: ['dead|sess-9'], gone: [] });
  eq('diff: same lines in another order is no change', diffScans(['a', 'b'], ['b', 'a']).changed, false);
  eq('board: only the scanner fields, nulls for missing ones', boardOf([[{ key: 'TCK-1', work_status: 'planning', title: 'x' }], []]).issues[0], { key: 'TCK-1', work_status: 'planning', work_status_at: null, bound_session_id: null, branch: null, worktree: null, pinned_at: null, priority: null, open_question_count: null });
  eq('ticks: a scan every interval, in 10-second ticks, at least one', [ticksPerScan(300), ticksPerScan(60), ticksPerScan(1)], [30, 6, 1]);

  // TCK-2000: nothing types into a terminal any more. Only the code above the selftest is read, and the needles are built
  // from parts, so the selftest's own text never matches them.
  const code = me.slice(0, me.indexOf(['async function ', 'selftest'].join('')));
  eq('no typing: the code part is the code above the selftest', code.length > 1000 && !code.includes(['eq(', "'no typing"].join('')), true);
  for (const needle of [['WAKE', '_LINE'], ['osa', 'script'], ['write s ', 'text'], ['write ', 'text "'], ['iTer', 'm2'], ['--', 'start'], ['type', 'Script']]) {
    eq(`no typing: the watcher has no ${needle.join('')}`, code.includes(needle.join('')), false);
  }

  // The scan, with fakes.
  const calls = [];
  let scanResult = { conflicts: [c('C4', 'TCK-2', 'TCK-1')], tickets: [t('TCK-1', 'implementing')] };
  const deps = {
    listIssues: async (s) => (calls.push(`list ${s}`), s === 'implementing' ? [{ key: 'TCK-1', work_status: 'implementing' }] : []),
    scan: async (board) => (calls.push(`scan ${board.issues.length}`), scanResult),
    postReport: async (conflicts) => calls.push(`post ${conflicts.length}`),
  };
  const state = { last: null, ticks: 0 };
  const only = (pre) => calls.splice(0).filter((x) => x.startsWith(pre));
  eq('first scan: a baseline, nothing posted, no change', await tick(deps, state, 3), { scan: { baseline: true, size: 2 } });
  eq('first scan: every active status is listed, then one scan', calls.splice(0), [...ACTIVE_STATUSES.map((s) => `list ${s}`), 'scan 1']);
  eq('the ticks between scans do not scan', [await tick(deps, state, 3), await tick(deps, state, 3)], [{}, {}]);
  eq('no change: nothing posted', [await tick(deps, state, 3), only('post')], [{ scan: { changed: false } }, []]);
  scanResult = { conflicts: [c('C4', 'TCK-2', 'TCK-1'), c('C1', 'TCK-1', 'TCK-3', 'high')], tickets: [t('TCK-1', 'ready_to_merge')] };
  state.ticks = 6;
  const r1 = await tick(deps, state, 3);
  eq('a change: posted once, and named as the change', [r1.scan.changed, r1.scan.posted, r1.changes, only('post')], [true, true, ['the scan changed (+2 -1)'], ['post 2']]);
  state.ticks = 9;
  eq('the same scan again: no change', await tick(deps, state, 3), { scan: { changed: false } });
  const failing = { ...deps, scan: async () => { throw new Error('git exited 128'); } };
  const kept = state.last.slice();
  state.ticks = 12;
  eq('a failed scan keeps the old baseline and wakes no one', [await tick(failing, state, 3), state.last], [{ scan: { error: 'git exited 128' } }, kept]);
  const noPost = { ...deps, postReport: async () => { throw new Error('HTTP 503'); } };
  scanResult = { conflicts: [], tickets: [] };
  state.ticks = 15;
  eq('a post that fails still wakes the Chief, whose pass posts again', (await tick(noPost, state, 3)).changes, ['the scan changed (+0 -3)']);

  // The questions and plans that wait for the Chief (TCK-1926): a new one wakes it, as a changed scan does.
  // 1000 ticks per scan: these ticks read the requests only.
  let open = [{ id: 5, route: 'chief', status: 'open' }, { id: 6, route: 'owner', status: 'open' }];
  const asking = { ...deps, openRequests: async () => open };
  const rs = { last: [], ticks: 1 };
  eq('requests: the first read is the baseline, no change', [await tick(asking, rs, 1000), rs.requests], [{}, [5]]);
  open = [{ id: 5, route: 'chief', status: 'open' }, { id: 7, route: 'chief', status: 'open' }, { id: 6, route: 'owner', status: 'open' }, { id: 8, route: 'chief', status: 'answered' }, { id: 'x', route: 'chief', status: 'open' }];
  eq("requests: a new one on the Chief's route is a change; the owner's, an answered one and a bad id are not", await tick(asking, rs, 1000), { requests: { fresh: [7] }, changes: ["1 new question(s) or plan(s) on the Chief's route"] });
  eq('requests: the same ones again: no change', await tick(asking, rs, 1000), {});
  open = [{ id: 7, route: 'chief', status: 'open' }, { id: 9, route: 'owner', status: 'open' }];
  eq('requests: one answered, one for the owner alone: nothing new', [await tick(asking, rs, 1000), rs.requests], [{}, [7]]);
  eq('requests: a failed read or a list that is not a list changes nothing',
    [await tick({ ...asking, openRequests: async () => { throw new Error('HTTP 503'); } }, rs, 1000), await tick({ ...asking, openRequests: async () => ({}) }, rs, 1000), rs.requests],
    [{}, {}, [7]]);
  const swap = { last: [], ticks: 1, requests: [7] };
  open = [{ id: 12, route: 'chief', status: 'open' }];
  eq('requests: one answered and one new between two reads: the new one is a change', [(await tick(asking, swap, 1000)).requests, swap.requests], [{ fresh: [12] }, [12]]);
  const late = { last: [], ticks: 1 };
  eq('requests: a failed first read, then a good one: the good one is the baseline',
    [await tick({ ...asking, openRequests: async () => { throw new Error('HTTP 503'); } }, late, 1000), late.requests, await tick({ ...asking, openRequests: async () => [{ id: 20, route: 'chief', status: 'open' }] }, late, 1000), late.requests],
    [{}, undefined, {}, [20]]);
  const asked2 = [];
  const reader = requestsReader(async (method, p) => (asked2.push(`${method} ${p}`), { requests: [{ id: 3 }] }));
  eq("requests: the reader asks the Chief's MCP route and returns its list", [await reader(), asked2], [[{ id: 3 }], ['GET /api/mcp/coordination/requests']]);
  eq('requests: a reply without the list is no list (it changes nothing)', await requestsReader(async () => ({}))(), undefined);
  eq('requests: the real watcher uses this reader', me.includes(['    openRequests', ': requestsReader(reads.call),'].join('')), true);
  eq('requests: no reader: no requests key', await tick({ ...deps, openRequests: undefined }, { last: [], ticks: 1 }, 1000), {});

  // TCK-2000: the scan reads the open requests and the sessions, so a publish the Ship question already asks for gets no card.
  const ok = (value) => ({ status: 'fulfilled', value });
  eq('scan input: the requests and the sessions as the server lists them', requestsInput(ok({ requests: [{ id: 1 }] }), ok({ sessions: [{ session_id: 's' }] })), { requests: [{ id: 1 }], sessions: [{ session_id: 's' }] });
  eq('scan input: a failed or odd read is an empty list (the card is made as before)', requestsInput({ status: 'rejected', reason: new Error('503') }, ok({ sessions: 'x' })), { requests: [], sessions: [] });
  const inputCalls = [];
  eq("scan input: both lists are read from the Chief's MCP routes", [await readScanInputs(async (m, p) => (inputCalls.push(`${m} ${p}`), p.endsWith('/requests') ? { requests: [{ id: 2 }] } : { sessions: [{ session_id: 'x' }] })), inputCalls.sort()],
    [{ requests: [{ id: 2 }], sessions: [{ session_id: 'x' }] }, ['GET /api/mcp/coordination/requests', 'GET /api/mcp/coordination/sessions']]);
  eq('scan input: one list that fails to read is empty, and the other is kept', await readScanInputs(async (m, p) => { if (p.endsWith('/sessions')) throw new Error('HTTP 503'); return { requests: [{ id: 3 }] }; }), { requests: [{ id: 3 }], sessions: [] });
  // INC-4's pin found its own text; the needle is built from parts now, so only realDeps' line can match it.
  eq('scan input: the watcher saves both lists before each scan', me.includes(['fs.writeFileSync(requestsFile, ', 'JSON.stringify(await readScanInputs(call)));'].join('')), true);
  eq('scan input: the scan gets the saved requests and no other input', scanArgv('/h', '/b.json', '/repo', '/r.json').slice(1), ['--board', '/b.json', '--repo', '/repo', '--requests', '/r.json', '--json']);
  eq('scan input (TCK-1907): the watcher\'s --space goes to the scan', scanArgv('/h', '/b.json', '/repo', '/r.json', 'Acme').slice(1), ['--board', '/b.json', '--repo', '/repo', '--requests', '/r.json', '--space', 'Acme', '--json']);

  // The cards the owner answered (TCK-1983): a new one wakes the Chief, whose pass wakes the stopped loop it concerns.
  let answeredList = [{ id: 194, status: 'answered' }];
  const hearing = { ...deps, openRequests: async () => [], answeredDecisions: async () => answeredList };
  const as = { last: [], ticks: 1 };
  eq('answered: the first read is the baseline, no change', [await tick(hearing, as, 1000), as.answered], [{ }, [194]]);
  answeredList = [{ id: 201, status: 'answered' }, { id: 194, status: 'answered' }, { id: 202, status: 'pending' }, { id: 'x', status: 'answered' }, null];
  eq('answered: a new answered id is a change; a pending one, a bad id or a hole does not count', [await tick(hearing, as, 1000), as.answered], [{ answered: { fresh: [201] }, changes: ['1 card(s) answered by the owner'] }, [201, 194]]);
  eq('answered: the same ids again: no change', await tick(hearing, as, 1000), {});
  answeredList = [{ id: 201, status: 'answered' }, { id: 194, status: 'answered' }, { id: 190, status: 'answered' }];
  eq('answered: an older card answered later (a lower id, last in the list) is a change', (await tick(hearing, as, 1000)).answered, { fresh: [190] });
  const both = { last: [], ticks: 1, requests: [], answered: [5] };
  answeredList = [{ id: 6, status: 'answered' }, { id: 5, status: 'answered' }];
  eq('answered: a new request and a new answer in one tick: both named, one exit', await tick({ ...hearing, openRequests: async () => [{ id: 31, route: 'chief', status: 'open' }] }, both, 1000),
    { requests: { fresh: [31] }, answered: { fresh: [6] }, changes: ["1 new question(s) or plan(s) on the Chief's route", '1 card(s) answered by the owner'] });
  eq('answered: a failed read or a reply that is not a list changes nothing',
    [await tick({ ...hearing, answeredDecisions: async () => { throw new Error('HTTP 503'); } }, as, 1000), await tick({ ...hearing, answeredDecisions: async () => ({}) }, as, 1000), as.answered],
    [{}, {}, [201, 194, 190]]);
  const asked3 = [];
  const dreader = decisionsReader(async (method, p) => (asked3.push(`${method} ${p}`), { decisions: [{ id: 3, status: 'answered' }] }));
  eq('answered: the reader asks the MCP route for the answered decisions', [await dreader(), asked3], [[{ id: 3, status: 'answered' }], ['GET /api/mcp/coordination/decisions?status=answered&limit=50']]);
  eq('answered: a reply without the list is no list', await decisionsReader(async () => ({}))(), undefined);
  eq('answered: the real watcher uses this reader', me.includes(['    answeredDecisions', ': decisionsReader(reads.call),'].join('')), true);

  // TCK-2000: what a watcher saw is saved, and the next watcher starts from it.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-watch-test-'));
  try {
    const file = path.join(root, 'coord', 'watch-state.json');
    eq('saved state: none yet is null; the start state then waits for its first reads', [readSaved(file), startState(readSaved(file))], [null, { last: null, ticks: 0 }]);
    const seen = { last: ['TCK-1|implementing'], requests: [5], answered: [194], ticks: 7 };
    const none = { pauseId: null, paused: null, running: null, waits: null, statuses: null, main: null, chat: null, chatWoke: null };
    eq('saved state: written whole', [saveState(seen, file, Date.parse('2026-12-10T08:00:00Z')), JSON.parse(fs.readFileSync(file, 'utf8'))], [true, { savedAt: '2026-12-10T08:00:00.000Z', last: ['TCK-1|implementing'], requests: [5], answered: [194], ...none }]);
    eq('saved state: a new watcher starts from it, its ticks at 0', startState(readSaved(file)), { last: ['TCK-1|implementing'], requests: [5], answered: [194], ticks: 0 });
    eq('saved state: odd values are not trusted (they read as no baseline)', [startState({ last: 'x', requests: ['5'], answered: [1.5] }), startState(null), startState([])], [{ last: null, ticks: 0 }, { last: null, ticks: 0 }, { last: null, ticks: 0 }]);
    fs.writeFileSync(file, '{not json');
    eq('saved state: a broken file is none', readSaved(file), null);
    eq("saved state: '' saves nothing and reads nothing", [saveState(seen, ''), readSaved('')], [false, null]);
    // A save writes a temporary file and then renames it: a save that fails halfway leaves the last whole file.
    saveState(seen, file, 0);
    const before = readSaved(file);
    const tmpDir = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(tmpDir);
    let threw = false;
    try {
      saveState({ ...seen, last: ['TCK-9|deploying'] }, file, 1);
    } catch {
      threw = true;
    }
    fs.rmdirSync(tmpDir);
    eq('saved state: a save that fails halfway throws and leaves the last whole file', [threw, readSaved(file)], [true, before]);
    // A change made while no watcher ran: the saved request list does not hold 9, so the first tick names it.
    const restart = startState({ last: fingerprint(scanResult), requests: [5], answered: [] });
    eq('saved state: a request made while no watcher ran wakes the Chief on the first tick', (await tick({ ...deps, openRequests: async () => [{ id: 5, route: 'chief', status: 'open' }, { id: 9, route: 'chief', status: 'open' }], answeredDecisions: async () => [] }, restart, 1000)).changes, ["1 new question(s) or plan(s) on the Chief's route"]);
    const restartScan = startState({ last: ['TCK-1|implementing'] });
    eq('saved state: a scan that changed while no watcher ran wakes the Chief on the first tick (no baseline pass)', (await tick(deps, restartScan, 3)).scan.changed, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  // TCK-2000: the Chief's heartbeat, from claude agents.
  const agents = [{ pid: 7, sessionId: 'other' }, { pid: 42, sessionId: 'chief-sid-1', cwd: '/Users/me/workspace/md-manager' }];
  eq('heartbeat: the Chief\'s session, running, role chief, this machine and its folder; no note', heartbeatBody(agents, 42, 'mac'), { session_id: 'chief-sid-1', state: 'running', role: 'chief', machine: 'mac', cwd: '/Users/me/workspace/md-manager' });
  eq('heartbeat: a Chief that is not listed, an odd id or no list gives none', [heartbeatBody(agents, 9, 'mac'), heartbeatBody([{ pid: 42, sessionId: 'has space' }], 42, 'mac'), heartbeatBody(null, 42, 'mac'), heartbeatBody([{ pid: 42 }], 42, 'mac')], [null, null, null, null]);
  eq('heartbeat: the real watcher reports the Chief found by its pid in claude agents, to the heartbeat route', [
    code.includes('const body = heartbeatBody(io.agents(), args.chiefPid, os.hostname(), paused, args.space, { computer: computerName(), machineId: machineId(), chiefName: args.name });'),
    code.includes("return call('POST', '/api/mcp/coordination/sessions/heartbeat', body);"),
  ], [true, true]);
  eq('heartbeat: while the pause stands it says paused; only true counts', [heartbeatBody(agents, 42, 'mac', true).state, heartbeatBody(agents, 42, 'mac', 'yes').state, heartbeatBody(agents, 42, 'mac').state], ['paused', 'running', 'running']);
  eq('heartbeat: the real watcher passes the stored pause', [code.includes('heartbeat: async (paused) => {'), code.includes('await deps.heartbeat(state.paused === true);')], [true, true]);
  eq('heartbeat: a long machine name is cut to 100 characters, and no folder is sent when there is none', heartbeatBody([{ pid: 42, sessionId: 's1' }], 42, 'm'.repeat(140)), { session_id: 's1', state: 'running', role: 'chief', machine: 'm'.repeat(100) });
  // TCK-1907: one space per Chief.
  eq('space: the heartbeat names the Chief\'s space only when --space gave one', [heartbeatBody(agents, 42, 'win', false, 'Acme').space, 'space' in heartbeatBody(agents, 42, 'mac')], ['Acme', false]);
  // TCK-2065: the PC's friendly name and its stable id ride along; a bad id or an empty name is left out.
  eq('pc: the heartbeat carries the computer name and the machine id', heartbeatBody(agents, 42, 'Mac.myrouter.home', false, undefined, { computer: "Margaret's MacBook Pro", machineId: 'id-mac' }),
    { session_id: 'chief-sid-1', state: 'running', role: 'chief', machine: 'Mac.myrouter.home', computer: "Margaret's MacBook Pro", machine_id: 'id-mac', cwd: '/Users/me/workspace/md-manager' });
  eq('pc: a bad machine id, a legacy: id or an empty computer name is left out', [heartbeatBody(agents, 42, 'm', false, undefined, { computer: '  ', machineId: 'a b' }), heartbeatBody(agents, 42, 'm', false, undefined, { machineId: 'legacy:1' })].map((b) => ['computer' in b, 'machine_id' in b]), [[false, false], [false, false]]);
  // The server refuses the whole heartbeat for these names, so they are left out, never cut.
  const pcName = (computer) => heartbeatBody(agents, 42, 'm', false, undefined, { computer }).computer;
  eq('pc: a computer name the server would refuse is left out', [
    pcName('Dev \u{1F468}\u200D\u{1F4BB} Mac'), pcName('Love \u2764\uFE0F Mac'), pcName('Tab\tMac'), pcName('x'.repeat(100) + '\u{1F600}'), pcName('x'.repeat(101)),
  ], [undefined, undefined, undefined, undefined, undefined]);
  eq('pc: a name of 100 code points, an emoji included, and a name with spaces around it are sent', [pcName('x'.repeat(99) + '\u{1F600}'), pcName("  Margaret\u2019s MacBook Pro  ")], ['x'.repeat(99) + '\u{1F600}', 'Margaret\u2019s MacBook Pro']);

  // TCK-2065: the Chiefs chat. The server answers { count, newest_id } for the posts after the Chief's read cursor.
  {
    let unread = { count: 0, newest_id: 0 };
    let chatReads = 0;
    const scans = [];
    const chatDeps = {
      chat: async () => (chatReads++, unread),
      chatKey: 'mac',
      listIssues: async () => [],
      scan: async () => (scans.push('scan'), { conflicts: [], tickets: [] }),
      postReport: async () => null,
    };
    const st = { last: null, ticks: 0 };
    eq('chat: nothing unread wakes nothing, and the scan still runs', [(await tick(chatDeps, st, 1)).changes, scans.length], [undefined, 1]);
    unread = { count: 2, newest_id: 41 };
    const woke = await tick(chatDeps, st, 1);
    eq('chat: an unread post wakes the Chief with one line, before the scan, which does not run in that tick', [woke.changes, woke.chat, scans.length, st.chat], [['2 new message(s) for you in the Chiefs messenger'], { count: 2, newest: 41 }, 1, { mac: 41 }]);
    eq('chat: the same unread posts do not wake it again', [(await tick(chatDeps, st, 1)).chat, scans.length], [undefined, 2]);
    unread = { count: 3, newest_id: 42 };
    eq('chat: a newer post wakes it again', (await tick(chatDeps, st, 1)).chat, { count: 3, newest: 42 });
    // Another Chief's key on this PC keeps its own mark.
    eq('chat: another Chief on this PC is woken for the same posts under its own key', [await checkChat(chatDeps, st, 'win'), st.chat], [{ count: 3, newest: 42 }, { mac: 42, win: 42 }]);
    // A watcher that starts with no saved state, while posts wait (the PC slept): the first read wakes it.
    eq('chat: posts that waited while no watcher ran wake a new watcher at once', await checkChat({ chat: async () => ({ count: 1, newest_id: 7 }) }, { ticks: 0 }, 'mac'), { count: 1, newest: 7 });
    const bad = [null, {}, { count: 1 }, { newest_id: 3 }, { count: '1', newest_id: 3 }, { count: 0, newest_id: 99 }, { count: -1, newest_id: 99 }];
    const results = [];
    for (const v of bad) results.push(await checkChat({ chat: async () => v }, { ticks: 0 }, 'mac'));
    eq('chat: an odd answer, or nothing unread, wakes nothing', results, bad.map(() => null));
    // TCK-2069: the messenger's wake route names the chats; without it, the count of the Chiefs channel.
    const named = await tick({ ...chatDeps, chat: async () => ({ count: 3, newest_id: 50, chats: [{ id: 12, count: 1 }, null, { id: 'x' }, { id: 15, count: 2 }] }) }, { ticks: 0 }, 1);
    eq('chat (TCK-2069): the line names the chats to read', [named.changes, named.chat], [['3 new message(s) for you in the Chiefs messenger (chat 12, 15)'], { count: 3, newest: 50, chats: [12, 15] }]);
    const asks = [];
    const wakeAnswer = chatReader(async (m, p) => (asks.push(`${m} ${p}`), { count: 1, newest_id: 2 }), () => 's 1');
    eq('chat (TCK-2069): the messenger is asked, and nothing else when it answers', [await wakeAnswer(), asks], [{ count: 1, newest_id: 2 }, ['GET /api/mcp/coordination/chats/wake?session=s%201']]);
    const old = [];
    const older = chatReader(async (m, p) => { old.push(p); if (p.includes('/chats/')) throw new Error('HTTP 409'); return { count: 1, newest_id: 3 }; }, () => 's');
    eq('chat (TCK-2069): a refusal (no name, an older server) asks the Chiefs channel', [await older(), old], [{ count: 1, newest_id: 3 }, ['/api/mcp/coordination/chats/wake?session=s', '/api/mcp/coordination/channel/unread?session=s']]);
    eq('chat: a failed read, or no chat reader, wakes nothing and keeps the mark', [await checkChat({ chat: async () => { throw new Error('HTTP 404'); } }, st, 'mac'), await checkChat({}, st, 'mac'), st.chat.mac], [null, null, 42]);
    eq('chat: the saved mark survives a new watcher; odd values are dropped', [startState({ chat: { mac: 42, win: 'x', '-': 5 } }).chat, 'chat' in startState({ chat: [1] }), 'chat' in startState({ chat: { a: 'x' } })], [{ mac: 42, '-': 5 }, false, false]);
    eq('chat: the key is the Chief name in lower case, else one key for a Chief with no name', [chatKey('Mac'), chatKey('WIN_2'), chatKey(undefined), chatKey('主管'), chatKey('a')], ['mac', 'win_2', '-', '-', '-']);
    // TCK-2069: messages that stay unread after a wake.
    const at = 1_000_000;
    const still = { count: 2, newest_id: 60 };
    const again = { ticks: 0, last: null };
    const ask = (t) => checkChat({ chat: async () => still }, again, 'mac', t);
    eq('chat again: the first wake keeps its time', [await ask(at), again.chatWoke], [{ count: 2, newest: 60 }, { mac: { id: 60, at, times: 0 } }]);
    eq('chat again: nothing before 15 minutes', [await ask(at + CHAT_AGAIN_MS - 1), again.chatWoke.mac.times], [null, 0]);
    eq('chat again: at 15 minutes the Chief is reminded once', [await ask(at + CHAT_AGAIN_MS), await ask(at + CHAT_AGAIN_MS + 1), again.chatWoke.mac], [{ count: 2, newest: 60, again: 1 }, null, { id: 60, at: at + CHAT_AGAIN_MS, times: 1 }]);
    eq('chat again: three reminders, 15 minutes apart, then silence', [await ask(at + 2 * CHAT_AGAIN_MS), await ask(at + 3 * CHAT_AGAIN_MS), await ask(at + 4 * CHAT_AGAIN_MS), await ask(at + 99 * CHAT_AGAIN_MS)].map((x) => x && x.again), [2, 3, null, null]);
    eq('chat again: the reminder has its own line, with the chats', changesOf({ chat: { count: 2, newest: 60, again: 2, chats: [12] } }), [`2 message(s) for you in the Chiefs messenger are still unread (chat 12): reminder 2 of ${CHAT_AGAIN_TIMES}`]);
    // The reminder names the chats that the messenger names then, as the first wake does.
    const twice = { ticks: 0, chat: { mac: 60 }, chatWoke: { mac: { id: 60, at, times: 0 } } };
    const reminded = await checkChat({ chat: async () => ({ count: 2, newest_id: 60, chats: [{ id: 12, count: 1 }, { id: 15, count: 1 }] }) }, twice, 'mac', at + CHAT_AGAIN_MS);
    eq('chat again: the reminder carries the chats to read, and its line names them', [reminded, changesOf({ chat: reminded })], [{ count: 2, newest: 60, again: 1, chats: [12, 15] }, [`2 message(s) for you in the Chiefs messenger are still unread (chat 12, 15): reminder 1 of ${CHAT_AGAIN_TIMES}`]]);
    still.newest_id = 61;
    eq('chat again: a newer message is a new wake and starts the count again', [await ask(at + 100 * CHAT_AGAIN_MS), again.chatWoke.mac], [{ count: 2, newest: 61 }, { id: 61, at: at + 100 * CHAT_AGAIN_MS, times: 0 }]);
    eq('chat again: read messages (count 0) remind nobody', await checkChat({ chat: async () => ({ count: 0, newest_id: 61 }) }, again, 'mac', at + 200 * CHAT_AGAIN_MS), null);
    eq('chat again: a state from an older watcher has no time, so no reminder', await checkChat({ chat: async () => still }, { ticks: 0, chat: { mac: 61 } }, 'mac', at), null);
    eq('chat again: a time that belongs to another message reminds nobody', await checkChat({ chat: async () => still }, { ticks: 0, chat: { mac: 61 }, chatWoke: { mac: { id: 50, at: 0, times: 0 } } }, 'mac', at + 500 * CHAT_AGAIN_MS), null);
    eq('chat again: another Chief on this PC has its own reminders', [await checkChat({ chat: async () => still }, again, 'win', at), again.chatWoke.win.times, again.chatWoke.mac.times], [{ count: 2, newest: 61 }, 0, 0]);
    // The tick's clock is its deps' clock: one millisecond after the wake is no time for a reminder, 15 minutes are.
    const tickAt = async (now) => (await tick({ chat: async () => still, now: () => now, listIssues: async () => [], scan: async () => ({ conflicts: [], tickets: [] }), postReport: async () => null, chatKey: 'mac' }, again, 1)).chat;
    eq('chat again: the tick takes the time from its deps', [await tickAt(at + 100 * CHAT_AGAIN_MS + 1), await tickAt(at + 101 * CHAT_AGAIN_MS)], [undefined, { count: 2, newest: 61, again: 1 }]);
    eq('chat again: the times survive a new watcher; odd values are dropped', [startState({ chatWoke: { mac: { id: 61, at: 5, times: 2, x: 1 }, win: { id: 'x', at: 5, times: 0 }, a: 3, b: { id: 1, at: 1, times: -1 } } }).chatWoke, 'chatWoke' in startState({ chatWoke: [1] })], [{ mac: { id: 61, at: 5, times: 2 } }, false]);
    // TCK-2069: only "no messenger" (404) and "no name" (409) ask the Chiefs channel, and for 5 minutes only it.
    let clock = 0;
    const seen = [];
    let fail = 'HTTP 500';
    const reader = chatReader(async (m, p) => { seen.push(p.includes('/chats/') ? 'wake' : 'channel'); if (p.includes('/chats/') && fail) throw new Error(`GET ${p} -> ${fail}`); return { count: 1, newest_id: 9 }; }, () => 's', () => clock);
    const fails = async () => reader().then(() => 'answered', (e) => String(e.message).slice(-8));
    eq('chat reader: a server error or a lost connection is a failed read, never the channel', [await fails(), (fail = 'fetch failed', await fails()), (fail = 'HTTP 4040', await fails()), seen.splice(0)], ['HTTP 500', 'h failed', 'TTP 4040', ['wake', 'wake', 'wake']]);
    fail = 'HTTP 404';
    eq('chat reader: an older server (404) asks the channel, and then only the channel for 5 minutes', [await fails(), (clock = CHAT_FALLBACK_MS - 1, await fails()), seen.splice(0)], ['answered', 'answered', ['wake', 'channel', 'channel']]);
    clock = CHAT_FALLBACK_MS;
    fail = null;
    eq('chat reader: after 5 minutes the messenger is asked again', [await fails(), await fails(), seen.splice(0)], ['answered', 'answered', ['wake', 'wake']]);
    let both = 0;
    const unknown = chatReader(async () => { both++; throw new Error('GET x -> HTTP 409'); }, () => 's', () => 0);
    eq('chat reader: when the channel refuses too (no Chief yet), nothing is remembered and the messenger is asked again', [await unknown().catch(() => 'failed'), await unknown().catch(() => 'failed'), both], ['failed', 'failed', 4]);
    // TCK-2069: one watcher per Chief.
    const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-watch-lock-'));
    try {
      const lock = lockFile(4242, lockDir);
      let t0 = Date.now();
      const io = (pid, live = () => true) => ({ pid, alive: live, now: () => t0 });
      eq('lock: a file per Chief pid', path.basename(lock), 'watch-4242.lock');
      eq('lock: the first watcher takes it', [takeLock(lock, io(111)), fs.readFileSync(lock, 'utf8')], [null, '111']);
      eq('lock: a second watcher is told who holds it, and the lock stays', [takeLock(lock, io(222)), fs.readFileSync(lock, 'utf8')], [111, '111']);
      eq('lock: the same watcher takes its own lock again', takeLock(lock, io(111)), null);
      eq('lock: a watcher that ended holds nothing', [takeLock(lock, io(222, () => false)), fs.readFileSync(lock, 'utf8')], [null, '222']);
      // The file's own time is the real clock's, a few milliseconds after t0.
      t0 += LOCK_STALE_MS + 60_000;
      eq('lock: a lock that was not touched for 10 minutes holds nothing, whoever has that pid now', [takeLock(lock, io(333)), fs.readFileSync(lock, 'utf8')], [null, '333']);
      t0 += LOCK_STALE_MS - 1;
      touchLock(lock, t0);
      t0 += LOCK_STALE_MS - 1;
      eq('lock: a touched lock is held', takeLock(lock, io(444)), 333);
      dropLock(lock, 444);
      eq('lock: only its own watcher gives it back', [fs.existsSync(lock), (dropLock(lock, 333), fs.existsSync(lock))], [true, false]);
      fs.writeFileSync(lock, 'not a pid');
      eq('lock: an unreadable lock is taken', [takeLock(lock, io(555)), fs.readFileSync(lock, 'utf8')], [null, '555']);
      eq('lock: a folder that cannot be made takes nothing and blocks nothing', takeLock(path.join(lock, 'x', 'y.lock'), io(666)), null);
      const ticked = [];
      await watch({ chiefPid: 1, interval: 300, lock }, { heartbeat: async () => null, chat: async () => ({ count: 1, newest_id: 1 }) }, { alive: () => true, now: () => t0 + 5000, sleep: async () => null, save: () => null, read: () => null, log: () => null, out: (l) => ticked.push(l) });
      eq('lock: the watcher touches its lock on every tick', [Math.round(fs.statSync(lock).mtimeMs), ticked.length], [t0 + 5000, 1]);
      // The watch under the lock.
      fs.rmSync(lock, { force: true });
      const runs = [];
      const fake = async (a) => { runs.push([a.lock === lock, fs.existsSync(lock) && fs.readFileSync(lock, 'utf8')]); return 7; };
      const lines = [];
      const wio = (pid, more = {}) => ({ lock, pid, alive: () => true, now: () => Date.now(), out: (l) => lines.push(l), watch: fake, ...more });
      eq('watch lock: the watcher runs with the lock, and gives it back at its end', [await watchLocked({ chiefPid: 4242 }, async () => ({}), wio(701)), runs.splice(0), fs.existsSync(lock)], [7, [[true, '701']], false]);
      takeLock(lock, { pid: 801, alive: () => true });
      eq('watch lock: a second watcher says who watches, and does not watch', [await watchLocked({ chiefPid: 4242 }, async () => { throw new Error('no deps wanted'); }, wio(702)), runs.length, lines.splice(0), fs.readFileSync(lock, 'utf8')], [0, 0, ['ALREADY WATCHING: the watcher with pid 801 watches this Chief (pid 4242). Start no second one: its end wakes you.'], '801']);
      // The real start of the watcher (`--wake --chief-pid`) goes through the lock: with a held lock in its home folder it
      // says who watches and ends, before it asks the server anything.
      const home = path.join(lockDir, 'home');
      fs.mkdirSync(path.join(home, '.claude', 'coord'), { recursive: true });
      fs.writeFileSync(lockFile(4243, path.join(home, '.claude', 'coord')), String(process.pid));
      const second = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--wake', '--chief-pid', '4243'], {
        encoding: 'utf8', timeout: 20_000,
        env: { ...process.env, HOME: home, USERPROFILE: home, NOESIS_API_TOKEN: 'noe_selftest', NOESIS_API_URL: 'http://127.0.0.1:9' },
      });
      eq('watch lock: the real watcher, started while another one holds the lock, says so and ends', [second.status, second.stdout.trim()], [0, `ALREADY WATCHING: the watcher with pid ${process.pid} watches this Chief (pid 4243). Start no second one: its end wakes you.`]);
      eq('watch lock: a dry run and a single scan take no lock and leave the other one', [await watchLocked({ chiefPid: 4242, once: true }, async () => ({}), wio(703)), await watchLocked({ chiefPid: 4242, dryRun: true }, async () => ({}), wio(704)), runs.splice(0), fs.readFileSync(lock, 'utf8')], [7, 7, [[false, '801'], [false, '801']], '801']);
      fs.rmSync(lock, { force: true });
      const failed = await watchLocked({ chiefPid: 4242 }, async () => ({}), wio(705, { watch: async () => { throw new Error('watch broke'); } })).catch((e) => e.message);
      eq('watch lock: a watcher that fails gives the lock back too', [failed, fs.existsSync(lock)], ['watch broke', false]);
    } finally {
      fs.rmSync(lockDir, { recursive: true, force: true });
    }
    void chatReads;
  }
  eq('pc: the heartbeat sends the Chief name of --name; a bad one is left out', [
    heartbeatBody(agents, 42, 'm', false, undefined, { chiefName: 'Mac' }).chief_name, 'chief_name' in heartbeatBody(agents, 42, 'm', false, undefined, { chiefName: 'M' }), 'chief_name' in heartbeatBody(agents, 42, 'm'),
    heartbeatBody(agents, 42, 'm', false, undefined, { chiefName: 'a'.repeat(24) }).chief_name, 'chief_name' in heartbeatBody(agents, 42, 'm', false, undefined, { chiefName: 'a'.repeat(25) }),
    'chief_name' in heartbeatBody(agents, 42, 'm', false, undefined, { chiefName: '_Mac' }),
  ], ['Mac', false, false, 'a'.repeat(24), false, false]);
  eq('space: a list read gets the space; a keyed read, the inbox and a write do not', [
    scopePath('/api/mcp/coordination/requests', 'Acme'),
    scopePath('/api/mcp/coordination/sessions', 'default'),
    scopePath('/api/mcp/coordination/decisions?status=answered&limit=50', 'Acme'),
    scopePath('/api/mcp/coordination/leases', '3'),
    scopePath('/api/mcp/backlog/issues?status=planning', 'Lof ware&x=1'),
    scopePath('/api/mcp/backlog/issues/TCK-1', 'Acme'),
    scopePath('/api/mcp/coordination/inbox?session=s&limit=1', 'Acme'),
  ], [
    '/api/mcp/coordination/requests?space=Acme',
    '/api/mcp/coordination/sessions?space=default',
    '/api/mcp/coordination/decisions?status=answered&limit=50&space=Acme',
    '/api/mcp/coordination/leases?space=3',
    '/api/mcp/backlog/issues?status=planning&space=Lof%20ware%26x%3D1',
    '/api/mcp/backlog/issues/TCK-1',
    '/api/mcp/coordination/inbox?session=s&limit=1',
  ]);
  eq('space: the real watcher scopes every GET with the Chief\'s space, "default" when none was named', [
    code.includes("const p = method === 'GET' ? scopePath(p0, args.space ?? 'default') : p0;"),
    code.includes("const body = reportFor(conflicts, chiefSession(), args.space);"),
  ], [true, true]);
  eq('space: a Chief of another space with no listed session posts no report; the default space\'s Chief still does', (() => {
    const out = [];
    for (const [sid, space] of [['chief-sid-1', 'Acme'], ['chief-pid-42', 'Acme'], ['chief-pid-42', undefined], ['chief-pid-42', 'DEFAULT'], [null, '3']]) {
      try {
        out.push(JSON.stringify(reportFor([], sid, space)));
      } catch {
        out.push('refused');
      }
    }
    return out;
  })(), ['{"conflicts":[],"session_id":"chief-sid-1"}', 'refused', '{"conflicts":[]}', '{"conflicts":[]}', 'refused']);
  eq('space: the report names the Chief\'s session, never the pid fallback or an odd id', [reportBody([], 'chief-sid-1'), reportBody([], 'chief-pid-42'), reportBody([], 'has space'), reportBody([], null)], [{ conflicts: [], session_id: 'chief-sid-1' }, { conflicts: [] }, { conflicts: [] }, { conflicts: [] }]);

  // TCK-2000: --wake watches until a change, prints one line and exits; a heartbeat every HEARTBEAT_MS.
  const run = async ({ ticks = [], alive: aliveSeq = [], beats = [] } = {}) => {
    const out = [];
    const saved = [];
    let clock = 0;
    let k = 0;
    const fakeDeps = {
      ...deps,
      heartbeat: async () => { beats.push(clock); },
    };
    let i = 0;
    const io = {
      alive: () => (aliveSeq.length ? aliveSeq[Math.min(i, aliveSeq.length - 1)] : true),
      now: () => clock,
      sleep: async (ms) => { clock += ms; i++; },
      save: (st) => saved.push(JSON.stringify({ last: st.last, requests: st.requests })),
      read: () => ({ last: fingerprint(scanResult), requests: [], answered: [] }),
      log: () => {},
      out: (l) => out.push(l),
    };
    fakeDeps.openRequests = async () => (k++ >= ticks.length ? [] : ticks[k - 1]);
    fakeDeps.answeredDecisions = async () => [];
    const code = await watch({ chiefPid: 42, interval: 300, once: false }, fakeDeps, io);
    return { code, out, saved: saved.length, beats, clock };
  };
  const quiet = Array.from({ length: 40 }, () => []);
  const w1 = await run({ ticks: [...quiet, [{ id: 77, route: 'chief', status: 'open' }]] });
  eq('watch: quiet ticks, then a new request: one CHANGE line, exit 0, saved every tick', [w1.code, w1.out, w1.saved], [0, ["CHANGE: 1 new question(s) or plan(s) on the Chief's route"], 41]);
  eq('watch: a heartbeat at the start and every 5 minutes while it watches', w1.beats, [0, 300_000]);
  const w2 = await run({ alive: [true, true, false] });
  eq('watch: the Chief ends: one GONE line, exit 0', [w2.code, w2.out], [0, ['GONE: the Chief (pid 42) has ended']]);
  const pausedBeats = [];
  await watch({ chiefPid: 42, interval: 300 }, { ...deps, heartbeat: async (p) => { pausedBeats.push(p); }, openRequests: async () => [{ id: 1, route: 'chief', status: 'open' }], answeredDecisions: async () => [] },
    { alive: () => true, now: () => 0, sleep: async () => {}, save: () => {}, read: () => ({ last: fingerprint(scanResult), requests: [], answered: [], pauseId: 3, paused: true }), log: () => {}, out: () => {} });
  eq('watch: with the pause saved as standing, the heartbeat says paused', pausedBeats, [true]);
  const w3 = await (async () => {
    const out = [];
    const code = await watch({ chiefPid: 42, interval: 300 }, { ...deps, heartbeat: async () => { throw new Error('HTTP 503'); }, openRequests: async () => [{ id: 1, route: 'chief', status: 'open' }], answeredDecisions: async () => [] },
      { alive: () => true, now: () => 0, sleep: async () => {}, save: () => { throw new Error('EACCES: the state file'); }, read: () => ({ last: fingerprint(scanResult), requests: [], answered: [] }), log: () => {}, out: (l) => out.push(l) });
    return [code, out];
  })();
  eq('watch: a failed heartbeat or save never ends it; a change found on the first tick exits at once', w3, [0, ["CHANGE: 1 new question(s) or plan(s) on the Chief's route"]]);
  // TCK-2200: each read costs a request, so the watcher waits a full tick after every one, also after a failed tick.
  {
    const slept = [];
    let n = 0;
    await watch({ chiefPid: 42, interval: 300 }, { ...deps, newTick: () => { if (n++ === 0) throw new Error('boom'); }, openRequests: async () => [], answeredDecisions: async () => [] },
      { alive: () => slept.length < 3, now: () => 0, sleep: async (ms) => { slept.push(ms); }, save: () => {}, read: () => ({ last: fingerprint(scanResult), requests: [], answered: [] }), log: () => {}, out: () => {} });
    eq('watch: a full tick between two reads, after a failed tick too', [n, slept], [3, [TICK_MS, TICK_MS, TICK_MS]]);
  }

  // TCK-2000 (AC16): the other triggers. The first read sets each baseline; a failed read changes nothing.
  const sess = (id, st, extra = {}) => ({ session_id: id, state: st, ...extra });
  {
    let pause = { paused: false, message_id: null, by: null };
    let sessions = [sess('s1', 'running'), sess('s2', 'idle')];
    let fail = false;
    const pd = { pause: async () => { if (fail) throw new Error('HTTP 503'); return pause; }, sessions: async () => { if (fail) throw new Error('HTTP 503'); return sessions; } };
    const st = {};
    eq('pause: the first read is a baseline', await checkPause(pd, st), null);
    pause = { paused: true, message_id: 12, by: 'owner' };
    eq('pause: a new pause wakes the Chief, named by its sender', await checkPause(pd, st), { pause: { paused: true, by: 'the owner' } });
    eq('pause: the same pause again is no change', await checkPause(pd, st), null);
    sessions = [sess('s1', 'running'), sess('s2', 'running'), sess('chief-1', 'running', { role: 'chief' })];
    eq('pause: a session that starts running while the pause stands wakes the Chief (the Chief itself does not count)', await checkPause(pd, st), { runningWhilePaused: ['s2'] });
    eq('pause: one that was already running is no change', await checkPause(pd, st), null);
    fail = true;
    eq('pause: a failed read changes nothing', [await checkPause(pd, st), st.pauseId, st.paused, st.running], [null, 12, true, ['s1', 's2']]);
    fail = false;
    pause = { paused: false, message_id: 13, by: 'chief' };
    eq('pause: a continue from the Chief wakes it too, named', await checkPause(pd, st), { pause: { paused: false, by: 'the Chief of Staff' } });
    sessions = [sess('s1', 'running'), sess('s2', 'running'), sess('s3', 'running')];
    eq('pause: with no pause standing, a session that starts running is no change', await checkPause(pd, st), null);
    sessions = [sess('s1', 'running'), sess('s9', 'waiting', { ticket: null, waiting: { kind: 'question', since: '2026-12-10T08:00:00Z' } })];
    eq('waits: a session that starts waiting wakes the Chief, also one with no ticket', await checkPause(pd, st), { waits: ['s9'] });
    eq('waits: the same wait again is no change', await checkPause(pd, st), null);
    sessions = [sess('s1', 'running'), sess('s9', 'waiting', { waiting: { kind: 'plan', since: '2026-12-10T08:05:00Z' } })];
    eq('waits: a later wait of the same session wakes it again', await checkPause(pd, st), { waits: ['s9'] });
    sessions = [sess('s9', 'gone', { waiting: { kind: 'plan', since: '2026-12-10T08:09:00Z' } })];
    eq("waits: a gone session's wait is no change", await checkPause(pd, st), null);
    eq('pause: an old deps without the readers reads nothing', await checkPause({}, {}), null);
    const split = { pauseId: 20, paused: false, running: [], waits: [] };
    eq('pause: a failed sessions read never hides a pause', [await checkPause({ pause: async () => ({ paused: true, message_id: 21, by: 'owner' }), sessions: async () => { throw new Error('HTTP 503'); } }, split), split.running], [{ pause: { paused: true, by: 'the owner' } }, []]);
    eq('pause: a failed pause read never hides a new wait', [await checkPause({ pause: async () => { throw new Error('HTTP 503'); }, sessions: async () => [sess('s8', 'waiting', { waiting: { kind: 'plan', since: 't8' } })] }, split), split.pauseId], [{ waits: ['s8'] }, 21]);
    const cold = {};
    eq('waits: on the first read, a session already waiting is the baseline, not a change', [await checkPause({ pause: async () => ({ paused: false, message_id: null }), sessions: async () => [sess('s7', 'waiting', { waiting: { kind: 'question', since: 't0' } })] }, cold), cold.waits], [null, ['s7|t0']]);
    const both = { pauseId: 4, paused: false, running: ['s1'], waits: [] };
    eq('pause: a pause and a session that starts running in the same read: both are named', await checkPause({ pause: async () => ({ paused: true, message_id: 5, by: 'owner' }), sessions: async () => [sess('s1', 'running'), sess('s4', 'running')] }, both), { pause: { paused: true, by: 'the owner' }, runningWhilePaused: ['s4'] });
  }
  // TCK-2193: the watcher runs "can this session close?" itself, and names the finished sessions.
  {
    const MIN = 60_000;
    const T0 = Date.parse('2027-01-02T04:00:00Z');
    const R = (code, fixer = 'session', text = `text of ${code}`) => ({ code, text, fixer });
    const F = (id, reasons = [], over = {}) => ({ sessionId: id, name: id, pid: 7, state: 'idle', self: false, ticket: { key: 'TCK-1', status: 'shipped' }, verdict: reasons.length ? 'no' : 'yes', reasons, answer: null, askedAt: null, ...over });
    const news = (sessions, told = {}, now = T0) => finishedNews({ sessions }, told, now);
    const first = news([F('a'), F('b', [R('answer-missing', 'chief')]), F('c', [R('answer-no')]), F('open', [], { ticket: { key: 'TCK-2', status: 'iterating' } }), F('me', [], { self: true }), F('busy', [R('busy')], { state: 'busy' }), { sessionId: 'odd' }, null]);
    eq('finished: what the Chief has to do about each: close, ask, look; nothing for an open ticket, the Chief or a working session', [first.fresh.map((f) => `${f.name} ${f.kind} ${f.why}`), first.closeTold], [
      ['a close ', 'b ask ', 'c look text of answer-no'],
      { a: { key: 'TCK-1|close', at: T0, times: 0 }, b: { key: 'TCK-1|ask', at: T0, times: 0 }, c: { key: 'TCK-1|look|text of answer-no', at: T0, times: 0 } },
    ]);
    eq('finished: the line names each with its ticket and its reason', finishedLine(first.fresh), 'finished, can close: a (TCK-1); finished, must say whether it can close: b (TCK-1); finished, but stays open: c (TCK-1: text of answer-no)');
    eq('finished: a session with no name is named by its id', finishedLine(news([F('abcdefghijkl', [], { name: null })]).fresh), 'finished, can close: abcdefgh (TCK-1)');
    eq('finished: a ticket that was merged or dropped is named so: the Chief closes only a Shipped one by itself', finishedLine(news([F('a', [], { ticket: { key: 'TCK-1', status: 'merged' } })]).fresh), 'finished, can close: a (TCK-1, merged)');
    const at = (told, sessions, min) => news(sessions, told, T0 + min * MIN);
    eq('finished: the same answer is not new; a new reason is', [at(first.closeTold, [F('a'), F('c', [R('answer-no')])], 15).fresh, at(first.closeTold, [F('c', [R('answer-no', 'session', 'another reason')])], 15).fresh.map((f) => f.why)], [[], ['another reason']]);
    {
      // One session, two tickets: TCK-1 was told as often as it may be; then the session works on TCK-2, which is closed too.
      const T = (key, status) => ({ ticket: { key, status } });
      const kinds = [['close', []], ['ask', [R('answer-missing', 'chief')]], ['look', [R('answer-no')]]];
      const second = kinds.map(([kind, reasons]) => {
        const worn = { s: { key: ['TCK-1', kind, ...(kind === 'look' ? ['text of answer-no'] : [])].join('|'), at: T0, times: 3 } };
        const open = at(worn, [F('s', [R('ticket-open')], T('TCK-2', 'iterating'))], 100);
        return [open.closeTold, at(worn, [F('s', reasons, T('TCK-2', 'shipped'))], 100).fresh.map((f) => [f.kind, f.ticket, f.again]), at(worn, [F('s', reasons)], 100).fresh.length];
      });
      eq('finished: RED: a session that finished a second ticket is named for it, as new', second, kinds.map(([kind]) => [{}, [[kind, 'TCK-2', 0]], 0]));
      // A ticket whose status could not be read, or that is not on the board, is no other ticket.
      eq('finished: a ticket that cannot be read keeps the mark', [null, 'not-on-board'].map((st) => Object.keys(at(first.closeTold, [F('a', [R('ticket-unknown', 'chief')], T('TCK-1', st))], 5).closeTold)), [['a'], ['a']]);
      // The words of a reason can change by themselves.
      const w1 = news([F('w', [R('wakeup', 'session', 'a wakeup is armed for 04:10 UTC')])]);
      eq('finished: RED: another time in the same reason is no news; another reason is', [w1.fresh.length, at(w1.closeTold, [F('w', [R('wakeup', 'session', 'a wakeup is armed for 04:25 UTC')])], 15).fresh.length, at(w1.closeTold, [F('w', [R('uncommitted')])], 15).fresh.length], [1, 0, 1]);
      eq('finished: the line stays one line, and a long reason is cut', [finishedLine([{ kind: 'look', name: 'n', ticket: 'TCK-1', why: 'one\n two', again: 0 }]), finishedLine([{ kind: 'ask', name: 'n', ticket: 'TCK-1', why: 'x'.repeat(900), again: 0 }]).length < 500], ['finished, but stays open: n (TCK-1: one two)', true]);
    }
    // Reminders: after 30 minutes, three times, for "close" and "ask"; never for "look".
    let told = first.closeTold;
    const seen = [];
    for (const min of [29, 30, 45, 60, 90, 120, 180]) {
      const r = at(told, [F('a'), F('b', [R('answer-missing', 'chief')]), F('c', [R('answer-no')])], min);
      told = r.closeTold;
      seen.push([min, r.fresh.map((f) => `${f.name}${f.again}`).join(' ')]);
    }
    eq('finished: reminded after 30 minutes, three times', seen, [[29, ''], [30, 'a1 b1'], [45, ''], [60, 'a2 b2'], [90, 'a3 b3'], [120, ''], [180, '']]);
    eq('finished: the reminder is in the line', finishedLine(at(first.closeTold, [F('a')], 30).fresh), 'finished, can close: a (TCK-1; reminder 1 of 3)');
    eq('finished: a check that could not read a fact, or a moment of work, is no new "can close" afterwards', (() => {
      const unread = at(first.closeTold, [F('a', [R('facts-failed', 'chief')])], 5);
      const busy = at(unread.closeTold, [F('a', [R('busy')], { state: 'busy' })], 10);
      return [unread.fresh, busy.fresh, at(busy.closeTold, [F('a')], 15).fresh];
    })(), [[], [], []]);
    eq('finished: a closed session loses its mark, so the same id later is new', (() => { const gone = at(first.closeTold, [], 5); return [gone.closeTold, at(gone.closeTold, [F('a')], 10).fresh.length]; })(), [{}, 1]);

    // When it runs, and which result counts.
    let result = null;
    let starts = [];
    let broken = false;
    const fd = { startClose: async () => { starts.push((clock - T0) / MIN); if (broken) throw new Error('spawn'); }, closeResult: async () => { if (broken) throw new Error('read'); return result; } };
    let clock = T0;
    const go = async (st, min) => { clock = T0 + min * MIN; const r = await checkFinished(fd, st, clock); return r && r.map((f) => f.name); };
    const iso = (min) => new Date(T0 + min * MIN).toISOString();
    const st = {};
    eq('finished: the first tick starts a check, then every 15 minutes', [await go(st, 0), await go(st, 1), await go(st, 14.9), await go(st, 15), await go(st, 16), starts], [null, null, null, null, null, [0, 15]]);
    result = { checkedAt: iso(15.1), sessions: [F('a')] };
    eq('finished: a result is read once', [await go(st, 16.2), await go(st, 16.4), st.close.seen], [['a'], null, iso(15.1)]);
    result = { checkedAt: iso(16.5), sessions: [F('a')] };
    eq('finished: a second check with the same answer wakes nobody', [await go(st, 16.6), st.close.seen, st.close.told.a.times], [null, iso(16.5), 0]);
    st.close.due = true;
    starts = [];
    eq('finished: after a ticket was closed it starts at once, and only once', [await go(st, 17), await go(st, 17.2), starts], [null, null, [17]]);
    eq('finished: an old result, or one that is no check, says nothing', [
      await go({ close: { due: false, at: T0 + 60 * MIN, seen: null, told: {} } }, 60), (result = { checkedAt: 'soon', sessions: [F('a')] }, await go({}, 60)), (result = { checkedAt: iso(60) }, await go({}, 60)), (result = { checkedAt: iso(41), sessions: [F('a')] }, await go({}, 60)),
    ], [null, null, null, ['a']]);
    starts = [];
    result = { checkedAt: iso(61), sessions: [F('a')] };
    const resting = { paused: true, close: { due: true, at: T0, seen: null, told: {} } };
    eq('finished: nothing during a pause; after it, what was due starts', [await go(resting, 61), starts.length, resting.close.due, (resting.paused = false, await go(resting, 62)), starts], [null, 0, true, ['a'], [62]]);
    broken = true;
    starts = [];
    const bad1 = {};
    eq('finished: a check that cannot start is tried again 15 minutes later, and never ends the watcher', [await go(bad1, 0), await go(bad1, 1), await go(bad1, 15), starts], [null, null, null, [0, 15]]);
    broken = false;
    {
      // The pause could not be read in this tick: an old "no pause" may be wrong.
      starts = [];
      result = { checkedAt: iso(60), sessions: [F('a')] };
      const blind = { paused: false, pauseRead: false, close: { due: true, at: T0, seen: null, told: {} } };
      const got = [await go(blind, 61), starts.length, blind.close.due];
      blind.pauseRead = true;
      eq('finished: RED: nothing in a tick that could not read the pause; the next one goes on', [got, await go(blind, 61.2), starts.length], [[null, 0, true], ['a'], 1]);
      // Two checks overlapped: the slower one wrote last.
      result = { checkedAt: iso(59), sessions: [F('b')] };
      eq('finished: an older result than the one that was read says nothing; one of 21 minutes ago neither', [await go(blind, 61.4), (result = { checkedAt: iso(70), sessions: [F('b')] }, await go(blind, 91.1)), await go(blind, 89.9)], [null, null, ['b']]);
    }
    eq('finished: a clock that went back does not stop it', (starts = [], await go({ close: { due: false, at: T0 + 999 * MIN, seen: null, told: {} } }, 1), starts), [1]);
    eq('finished: an old deps without the readers does nothing', await checkFinished({}, {}), null);

    // In the tick: a closed ticket makes it due, in the next watcher too.
    const board = (key, status) => async (s) => (s === status ? [{ key, work_status: status }] : []);
    const quiet = { scan: async () => ({ conflicts: [], tickets: [] }), postReport: async () => null, newTick: () => null };
    const closing = async (statuses, now) => { const ts = { ticks: 0, last: [], statuses }; await tick({ ...quiet, listIssues: board('TCK-9', now) }, ts, 1000); return ts.close ? ts.close.due : null; };
    eq('finished: a ticket that leaves the active ones makes a check due; another change does not', [await closing({ 'TCK-1': 'deploying', 'TCK-9': 'planning' }, 'planning'), await closing({ 'TCK-9': 'planning' }, 'implementing'), await closing({ 'TCK-9': 'planning' }, 'planning')], [true, null, null]);
    result = { checkedAt: iso(1), sessions: [F('a')] };
    eq('finished: the tick wakes the Chief with the line', (await tick({ ...quiet, ...fd, now: () => T0 + MIN }, { ticks: 1, last: [] }, 1000)).changes, ['finished, can close: a (TCK-1)']);
    const froot = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-watch-finished-'));
    try {
      const file = path.join(froot, 'm.json');
      const close = { due: true, at: T0, seen: iso(1), told: { a: { key: 'close', at: T0, times: 2 } } };
      saveMarks({ close }, file);
      eq('finished: due, the last start, the result that was read and what was told are kept for the next watcher', startMarks(readSaved(file)), { close });
      eq('finished: marks that are not as they were written are left out', [startMarks({ close: { due: 1, at: 2, told: {} } }), startMarks({ close: { due: true, at: 2, told: [] } }), startMarks({ close: { due: true, at: 2, seen: 5, told: { a: { key: 'x' }, b: 7 } } })], [{}, {}, { close: { due: true, at: 2, seen: null, told: {} } }]);
      // The real command: the whole check, into a file of its own, for this Chief and its space.
      eq('finished: the command line', [closeArgv('/h', { chiefPid: 42, repo: '/r' }, '/f.json'), closeArgv('/h', { chiefPid: 42, repo: '/r', space: 'Shop' }, '/f.json').slice(-2)], [[path.join('/h', 'coord-close.mjs'), 'check', '--all', '--json', '--save-to', '/f.json', '--self-pid', '42', '--repo', '/r'], ['--space', 'Shop']]);
      const keepHome = process.env.HOME;
      const keepUser = process.env.USERPROFILE;
      process.env.HOME = froot;
      process.env.USERPROFILE = froot;
      try {
        const d = await realDeps(parseArgs(['--chief-pid', '42', '--repo', froot]), { baseUrl: 'http://x', token: 't' }, { fetch: async () => { throw new Error('no network'); }, agents: () => [] });
        fs.writeFileSync(path.join(froot, '.claude', 'coord', 'watch-finished-42.json'), JSON.stringify({ checkedAt: 'x', sessions: [] }));
        eq('finished: the real watcher reads its own file, one per Chief, never the one that the scan posts', await d.closeResult(), { checkedAt: 'x', sessions: [] });
        const started = [];
        const d3 = await realDeps(parseArgs(['--chief-pid', '42', '--repo', froot, '--space', 'Shop']), { baseUrl: 'http://x', token: 't' }, { fetch: null, agents: () => [], start: (argv) => started.push(argv) });
        await d3.startClose();
        eq('finished: the real watcher starts the check of its space into that file', started, [closeArgv(HERE, { chiefPid: 42, repo: froot, space: 'Shop' }, path.join(froot, '.claude', 'coord', 'watch-finished-42.json'))]);
        eq('finished: only the program itself starts it: a test without `start` starts nothing', [fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').includes('startClose: async () => io.start?.(' + 'closeArgv('), typeof REAL_IO.start], [true, 'function']);
      } finally {
        process.env.HOME = keepHome;
        if (keepUser === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = keepUser;
      }
      // The check as a process of its own: it outlives its starter and writes the file whole.
      // The child waits for a file that this process writes only after the start: a start that blocks would wait in vain.
      const [out, goFile] = [path.join(froot, 'child.json'), path.join(froot, 'go')];
      const childCode = `const fs = require('fs'); let n = 0; const t = setInterval(() => { const free = fs.existsSync(${JSON.stringify(goFile)}); if (!free && n++ < 200) return; clearInterval(t);
        const group = process.platform === 'win32' ? process.pid : Number(require('child_process').execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)]));
        fs.writeFileSync(${JSON.stringify(`${out}.tmp`)}, JSON.stringify({ free, ownGroup: group === process.pid, quiet: process.platform === 'win32' || fs.fstatSync(1).isCharacterDevice() })); fs.renameSync(${JSON.stringify(`${out}.tmp`)}, ${JSON.stringify(out)}); }, 20);`;
      startDetached(['-e', childCode]);
      fs.writeFileSync(goFile, '');
      for (let i = 0; i < 400 && !fs.existsSync(out); i++) await sleep(50);
      eq('finished: the check runs as a process of its own: the tick goes on at once, nothing ends it with the watcher, and it prints nothing here', readSaved(out), { free: true, ownGroup: true, quiet: true });
      startDetached([], path.join(froot, 'no-such-program'));
      await sleep(300);
      eq('finished: a check that cannot start does not end the watcher', true, true);
    } finally {
      fs.rmSync(froot, { recursive: true, force: true });
    }
  }
  // TCK-2193: the watcher follows a pause to its end.
  {
    const S = (id, state, extra = {}) => ({ session_id: id, state, name: id, role: null, machine_id: 'pc-1', age_seconds: 5, held: null, waiting: null, ...extra });
    const A = (id, status) => ({ sessionId: id, pid: 1, status });
    const note = { ended: { paused: true, turn: { endedAt: 1, tasks: [], crons: 0 } }, tests: { paused: true, turn: { endedAt: 1, tasks: ['Run the tests', 'Build'], crons: 0 } }, wake: { paused: true, turn: { endedAt: 1, tasks: [], crons: 2 } }, read: { paused: true }, old: { paused: false } };
    const groups = (sessions, agents, notes = {}) => pauseGroups(sessions, agents, (id) => notes[id] ?? null, 'pc-1').map((r) => `${r.sid} ${r.group}`);
    eq('pause groups: on this computer `claude agents` and the hook\'s note decide, never the server\'s state alone', groups(
      ['idle', 'says-paused', 'says-running', 'unread', 'tests', 'wake', 'just-ended', 'at-a-dialog', 'held', 'held-with-task', 'waits'].map((id) => S(id, id === 'says-paused' ? 'paused' : 'running', id === 'held' || id === 'held-with-task' ? { held: 'question' } : id === 'waits' ? { waiting: { kind: 'plan', since: 't' } } : {})),
      [A('idle', 'idle'), A('says-paused', 'busy'), A('says-running', 'idle'), A('unread', 'busy'), A('tests', 'busy'), A('wake', 'idle'), A('just-ended', 'busy'), A('at-a-dialog', 'waiting'), A('held', 'busy'), A('held-with-task', 'busy'), A('waits', 'busy')],
      { 'says-paused': note.read, unread: note.old, tests: note.tests, wake: note.wake, 'just-ended': note.ended, 'held-with-task': note.tests },
    ), ['idle stopped', 'says-paused finishing', 'says-running stopped', 'unread unread', 'tests background', 'wake background', 'just-ended finishing', 'at-a-dialog stopped', 'held stopped', 'held-with-task stopped', 'waits stopped']);
    eq('pause groups: the Chief, a gone session, and one of this computer that no process runs are left out', groups([S('chief', 'running', { role: 'chief' }), S('gone', 'gone'), S('crashed', 'running'), { state: 'running' }, null], [A('chief', 'busy'), A('gone', 'busy')]), []);
    eq('pause groups: a session of another computer: idle, waiting or held has stopped; else the watcher cannot tell; silent for 6 hours is left out', groups([
      S('r-idle', 'idle', { machine_id: 'pc-2' }), S('r-wait', 'waiting', { machine_id: 'pc-2' }), S('r-held', 'running', { machine_id: 'pc-2', held: 'plan' }), S('r-paused', 'paused', { machine_id: 'pc-2' }), S('r-run', 'running', { machine_id: null }),
      S('r-long', 'running', { machine_id: 'pc-2', age_seconds: 5 * 3600 }), S('r-off', 'running', { machine_id: 'pc-2', age_seconds: 7 * 3600 }),
    ], []), ['r-idle stopped', 'r-wait stopped', 'r-held stopped', 'r-paused unknown', 'r-run unknown', 'r-long unknown']);
    eq('pause groups: with no id of this computer, a session that `claude agents` lists is still here', pauseGroups([S('a', 'running', { machine_id: null })], [A('a', 'busy')], () => null, null).map((r) => r.group), ['unread']);
    eq('pause groups: a name, else the ticket, else the start of the id; the computer of the others', pauseGroups([S('x', 'idle', { name: null, ticket: 'TCK-5' }), S('abcdefghijk', 'idle', { name: null }), S('y', 'paused', { machine_id: 'pc-2', computer: 'WORKPC', machine: 'w.local' })], [A('x', 'idle'), A('abcdefghijk', 'idle')], () => null, 'pc-1').map((r) => [r.name, r.computer ?? null]), [['TCK-5', null], ['abcdefgh', null], ['y', 'WORKPC']]);

    const row = (name, group, extra = {}) => ({ sid: name, name, group, waits: false, tasks: [], ...extra });
    eq('pause news: every session has stopped, with what still runs, what waits and what it cannot tell', pauseNews([row('a', 'stopped'), row('b', 'stopped', { waits: true }), row('c', 'background', { tasks: ['Run the tests', 'Build'] }), row('d', 'background'), row('e', 'unknown', { computer: 'WORKPC' })], null),
      'Pause: every session with a ticket has stopped (4 sessions).\nIts turn has ended, but something of it still runs: c (Run the tests; Build), d (a wakeup).\nWaiting for an answer: b.\nI cannot tell: e (on WORKPC).');
    eq('pause news: one session, and none', [pauseNews([row('a', 'stopped')], null), pauseNews([], null), pauseNews([row('e', 'unknown', { computer: 'WORKPC' })], null)], ['Pause: every session with a ticket has stopped (1 session).', 'Pause: no session with a ticket works.', 'Pause: no session with a ticket works.\nI cannot tell: e (on WORKPC).']);
    eq('pause news: who still works', [pauseNews([row('a', 'finishing'), row('b', 'unread'), row('c', 'unread'), row('d', 'stopped')], 5), pauseNews([row('a', 'finishing')], 60)],
      ['Pause: after 5 minutes, 3 sessions still work.\nFinishing its step: a.\nIn a long step, the pause is not read yet: b, c.', 'Pause: after 60 minutes, 1 session still works.\nFinishing its step: a.']);
    eq('pause groups: a working session with no ticket is named, and never delays the end; an idle one, a background agent, a listed one and the Chief are not', [
      pauseGroups([S('a', 'idle'), S('boss', 'paused', { role: 'chief' }), S('off', 'gone')], [A('a', 'idle'), A('boss', 'busy'), A('off', 'busy'), { ...A('loose', 'busy'), name: 'loose-1' }, A('abcdefghijk', 'busy'), A('calm', 'idle'), A('other-space', 'busy'), { ...A('bg', 'busy'), kind: 'background' }], () => null, 'pc-1', (id) => id === 'other-space').map((r) => `${r.name} ${r.group}`),
      pauseNews([row('a', 'stopped'), row('loose-1', 'outside')], null), pauseNews([row('loose-1', 'outside')], null), pauseWake([row('a', 'stopped'), row('loose-1', 'outside')]),
    ], [['a stopped', 'loose-1 outside', 'abcdefgh outside'], 'Pause: every session with a ticket has stopped (1 session).\nNot reached by the pause, because it has no ticket: loose-1.', 'Pause: no session with a ticket works.\nNot reached by the pause, because it has no ticket: loose-1.', 'outside: loose-1; stopped: a']);
    eq('pause wake: every session by its group', [pauseWake([row('a', 'stopped'), row('b', 'unread'), row('c', 'background'), row('d', 'stopped')]), pauseWake([])], ['unread: b; background: c; stopped: a, d', 'no session']);

    // The whole course of a pause, one tick after the other.
    const MIN = 60_000;
    const SINCE = Date.parse('2027-01-02T04:00:00Z');
    let now = SINCE;
    let list = [S('a', 'running'), S('b', 'running')];
    let agents = [A('a', 'busy'), A('b', 'busy')];
    let notes = {};
    let fail = null;
    let standing = { paused: true, message_id: 9, since: '2027-01-02T04:00:00Z', by: 'owner' };
    let asked = 0;
    const read = (name, v) => async () => { if (fail === name) throw new Error('HTTP 503'); return v(); };
    const pd = { pause: read('pause', () => standing), sessions: read('sessions', () => list), agents: async () => { asked++; if (fail === 'agents') return null; return agents; }, notes: (id) => notes[id] ?? null, pcId: 'pc-1' };
    const step1 = async (st, minutes) => { now = SINCE + minutes * MIN; await checkPause(pd, st); const r = await checkStopped(pd, st, now); return r ? [r.minutes, r.rows.map((x) => `${x.sid} ${x.group}`).join(', ')] : null; };
    const st = {};
    eq('pause end: nothing while they work, before 5 minutes', [await step1(st, 0), await step1(st, 4.9)], [null, null]);
    eq('pause end: after 5 minutes, who still works; once', [await step1(st, 5), await step1(st, 6)], [[5, 'a unread, b unread'], null]);
    notes = { a: note.read };
    agents = [A('a', 'busy'), A('b', 'idle')];
    eq('pause end: one still works: nothing new until 60 minutes', [await step1(st, 7), await step1(st, 59.9), await step1(st, 60), await step1(st, 61)], [null, null, [60, 'a finishing, b stopped'], null]);
    agents = [A('a', 'idle'), A('b', 'idle')];
    eq('pause end: every session has stopped, on the second tick that sees it; once', [await step1(st, 62), await step1(st, 62.2), await step1(st, 62.4)], [null, [null, 'a stopped, b stopped'], null]);
    agents = [A('a', 'busy'), A('b', 'idle')];
    eq('pause end: a session that works again for one tick is no news', [await step1(st, 63), (agents = [A('a', 'idle'), A('b', 'idle')], await step1(st, 63.2)), await step1(st, 63.4)], [null, null, null]);
    agents = [A('a', 'busy'), A('b', 'idle')];
    eq('pause end: one that really works again, and stops again, is told once more', [await step1(st, 64), await step1(st, 64.2), (agents = [A('a', 'idle'), A('b', 'idle')], await step1(st, 65)), await step1(st, 65.2), await step1(st, 65.4)], [null, null, null, [null, 'a stopped, b stopped'], null]);
    // A new watcher starts from the marks.
    const keep = startMarks(JSON.parse(JSON.stringify({ pauseTold: st.pauseTold })));
    eq('pause end: the next watcher tells nothing twice', [JSON.stringify(keep), await step1(keep, 66), await step1(keep, 66.2)], [JSON.stringify({ pauseTold: { id: 9, at: 60, all: true } }), null, null]);
    eq('pause end: marks that are not as they were written are left out', [startMarks(null), startMarks({ pauseTold: { id: 'x', at: 5, all: true } }), startMarks({ pauseTold: { id: 1, at: 5 } }), startMarks({ pauseTold: 7 })], [{}, {}, {}, {}]);
    // Background work never delays the end.
    agents = [A('a', 'busy'), A('b', 'idle')];
    notes = { a: note.tests };
    const bg = {};
    eq('pause end: a session with only a background task has stopped', [await step1(bg, 1), await step1(bg, 1.2)], [null, [null, 'a background, b stopped']]);
    // No watcher ran for 70 minutes: only the later message is due.
    agents = [A('a', 'busy'), A('b', 'idle')];
    notes = {};
    const lateSt = {};
    eq('pause end: both times are over: one message', [await step1(lateSt, 70), await step1(lateSt, 70.2)], [[60, 'a unread, b stopped'], null]);
    // A failed read concludes nothing, and starts the two ticks again.
    agents = [A('a', 'idle'), A('b', 'idle')];
    for (const what of ['sessions', 'agents']) {
      const f = {};
      const seen = [await step1(f, 1)];
      fail = what;
      seen.push(await step1(f, 1.2));
      fail = null;
      seen.push(await step1(f, 1.4), await step1(f, 1.6));
      eq(`pause end: a failed read of the ${what} never counts as stopped`, seen, [null, null, null, [null, 'a stopped, b stopped']]);
    }
    {
      const f = {};
      const seen = [await step1(f, 1)];
      const kept2 = list;
      list = undefined; // a reply without `sessions`
      seen.push(await step1(f, 1.2), await step1(f, 1.4));
      list = kept2;
      seen.push(await step1(f, 1.6), (await step1(f, 1.8)) !== null);
      eq('pause end: a reply without the list of sessions never counts as stopped', seen, [null, null, null, null, true]);
    }
    {
      const f = {};
      list = [...list, S('far', 'running', { machine_id: 'pc-2' })];
      const seen = [await step1(f, 1), await step1(f, 1.2)];
      list = list.slice(0, -1);
      eq('pause end: a session of another computer that it cannot tell never delays the end, and is named', seen, [null, [null, 'a stopped, b stopped, far unknown']]);
    }
    const noPauseRead = {};
    fail = 'pause';
    {
      // A pause that stands, told before; the next watcher starts with an old or a foreign state, and its first reads fail.
      const keepFail = fail;
      const marks = { pauseTold: { id: 9, at: 60, all: true } };
      const r = [];
      for (const paused of [false, undefined, true]) {
        const s2 = { pauseId: 9, paused, ...startMarks(marks) };
        if (paused === undefined) { delete s2.paused; delete s2.pauseId; }
        fail = 'pause';
        const seen = [await step1(s2, 70), await step1(s2, 70.2)];
        fail = '';
        seen.push(await step1(s2, 70.4), await step1(s2, 70.6), s2.pauseTold);
        r.push(seen);
      }
      eq('pause end: RED: a failed read of the pause tells nothing and keeps the marks, whatever an older state says', r, Array(3).fill([null, null, null, null, { id: 9, at: 60, all: true }]));
      const s3 = { pauseId: 9, paused: true };
      fail = 'pause';
      eq('pause end: RED: never "all stopped" from an old pause', [await step1(s3, 1), await step1(s3, 1.2), await step1(s3, 1.4)], [null, null, null]);
      fail = '';
      eq('pause end: and the first two good reads tell it', [await step1(s3, 1.6), (await step1(s3, 1.8)) !== null], [null, true]);
      const s7 = { pauseId: 9, paused: true };
      const broken = [await step1(s7, 2)];
      fail = 'pause';
      broken.push(await step1(s7, 2.2));
      fail = '';
      broken.push(await step1(s7, 2.4), (await step1(s7, 2.6)) !== null);
      eq('pause end: a failed read between two good ones starts the count again', broken, [null, null, null, true]);
      // The Chief's own session is not known yet: the answer is the default space's.
      // Through the real readers: the session is unknown at the tick's one read (the chat asks first) and known after the
      // scan. The answer of that read is the default space's, so the next watcher must still know what was told.
      const P = { paused: true, message_id: 9, since: '2027-01-02T04:00:00Z', by: 'owner' };
      const wroot = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-watch-own-'));
      const keepEnv = [process.env.HOME, process.env.USERPROFILE];
      process.env.HOME = wroot;
      process.env.USERPROFILE = wroot;
      try {
        const world = async ({ space, late, oldServer }) => {
          const marksAt = path.join(wroot, `m-${space}-${late}-${oldServer}.json`);
          fs.writeFileSync(marksAt, JSON.stringify({ pauseTold: { id: 9, at: 5, all: true } }));
          let scanned = !late;
          const io = {
            agents: () => (scanned ? [{ pid: 42, sessionId: 'chief-sid', status: 'busy' }, { pid: 43, sessionId: 'a', status: 'idle' }] : null),
            fetch: async (u) => {
              const url = new URL(u);
              const own = url.searchParams.get('session') === 'chief-sid';
              const inbox = { pause: own || space === 'default' ? P : { paused: false, since: null, message_id: null } };
              const part = { sessions: { sessions: [S('a', 'idle')] }, inbox, requests: { requests: [] }, decisions: { decisions: [] }, chat: { count: 0, newest_id: 0 } };
              const last = url.pathname.split('/').pop();
              if (last === 'watch') return oldServer ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, status: 200, json: async () => part };
              return { ok: true, status: 200, json: async () => part[last] ?? part[last === 'wake' ? 'chat' : last] ?? { issues: [], leases: [] } };
            },
          };
          const d = { ...(await realDeps(parseArgs(['--chief-pid', '42', '--space', space, '--repo', wroot]), { baseUrl: 'http://x', token: 't' }, io)), heartbeat: async () => null, fetch: async () => null, remoteHead: async () => null, now: () => SINCE + 7 * MIN, scan: async () => { scanned = true; return { conflicts: [], tickets: [] }; } };
          const saved = { last: [], requests: [], answered: [], running: [], waits: [], pauseId: 9, paused: true };
          const said2 = [];
          for (let w = 0; w < 2; w++) {
            let n = 0;
            await watch({ chiefPid: 42, interval: 300, space }, d, { alive: () => n++ < 4, now: () => 0, sleep: async () => null, save: () => null, read: () => saved, log: () => null, out: (l) => said2.push(l), marks: marksAt });
          }
          return [said2.filter((l) => l.startsWith('CHANGE')), JSON.parse(fs.readFileSync(marksAt, 'utf8')).pauseTold];
        };
        const unknown = async (space) => {
          const d = await realDeps(parseArgs(['--chief-pid', '42', '--space', space]), { baseUrl: 'http://x', token: 't' }, { agents: () => null, fetch: async () => ({ ok: true, status: 200, json: async () => ({ inbox: { pause: P } }) }) });
          await d.pause();
          return d.ownPause();
        };
        eq('pause end: with no session yet, the inbox speaks for the default space, and for no other', [await unknown('default'), await unknown('Shop')], [true, false]);
        const told2 = [[], { id: 9, at: 5, all: true }];
        eq('pause end: RED: a Chief of another space whose session is found in the middle of a tick tells nothing twice, with an old server too', [
          await world({ space: 'Shop', late: false }), await world({ space: 'Shop', late: true }), await world({ space: 'Shop', late: true, oldServer: true }), await world({ space: 'default', late: true }),
        ], Array(4).fill(told2));
      } finally {
        process.env.HOME = keepEnv[0];
        if (keepEnv[1] === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = keepEnv[1];
      }
      const s4 = { pauseId: 9, paused: true, ...startMarks(marks) };
      let knows = false;
      const mine = standing;
      standing = { paused: false, message_id: 3, since: null };
      const wake4 = await checkPause({ ...pd, ownPause: () => knows }, s4);
      const first4 = [await checkStopped(pd, s4, now), s4.pauseTold, wake4, s4.pauseId, s4.paused];
      standing = mine;
      knows = true;
      const back4 = await checkPause({ ...pd, ownPause: () => knows }, s4);
      eq('pause end: RED: the pause of the default space changes nothing for a Chief of another one', [first4, back4, s4.pauseRead, s4.pauseTold], [[null, { id: 9, at: 60, all: true }, null, 9, true], null, true, { id: 9, at: 60, all: true }]);
      const keepAgents = agents;
      agents = [];
      const s5 = {};
      eq('pause end: an empty list of this computer is a failed one: the Chief itself is always in it', [await step1(s5, 1), await step1(s5, 1.2), await step1(s5, 1.4)], [null, null, null]);
      agents = [A('a', 'busy')];
      const s6 = { ...startMarks({ pauseTold: { id: 9, at: 5, all: true } }) };
      eq('pause end: after "stopped", one tick of work is no news, also after 60 minutes; two are', [await step1(s6, 61), (await step1(s6, 61.2))?.[0]], [null, 60]);
      agents = keepAgents;
      fail = keepFail;
    }
    eq('pause end: without the pause itself, nothing is told', [await step1(noPauseRead, 9), await step1(noPauseRead, 9.2)], [null, null]);
    fail = null;
    const odd = { ...standing };
    standing = { ...standing, since: 'soon' };
    agents = [A('a', 'busy'), A('b', 'idle')];
    const noStart = {};
    eq('pause end: a start that cannot be read gives no "after 5 minutes"', [await step1(noStart, 90), await step1(noStart, 90.2)], [null, null]);
    standing = odd;
    // The pause ends, and the next one is a new story.
    agents = [A('a', 'idle'), A('b', 'idle')];
    const two = {};
    await step1(two, 1);
    const first = await step1(two, 1.2);
    standing = { paused: false, message_id: 10, since: 'x', by: 'owner' };
    asked = 0;
    const none = await step1(two, 2);
    eq('pause end: when the pause is over, this computer is not asked any more, and the marks go', [first && first[0], none, asked, two.pauseTold === undefined], [null, null, 0, true]);
    standing = { paused: true, message_id: 11, since: '2027-01-02T04:00:00Z', by: 'owner' };
    eq('pause end: a new pause is told again', [await step1(two, 3), (await step1(two, 3.2)) !== null], [null, true]);
    standing = { ...standing, message_id: 12 }; // pressed again while no watcher ran: no tick saw the time between
    eq('pause end: the marks of an older pause do not count for a newer one', [(await step1(two, 4)) !== null, two.pauseTold.id], [true, 12]);
    standing = { ...standing, message_id: 11 };
    eq('pause end: an old deps without the readers tells nothing', await checkStopped({ sessions: async () => [] }, { paused: true }), null);

    // In a tick, and in the wake line.
    agents = [A('a', 'idle'), A('b', 'busy')];
    notes = { b: note.tests };
    const tk = { ticks: 1, last: [], pauseId: 11, paused: true, pauseSeen: false };
    const whoIs = async (hasTicket) => {
      const s2 = { paused: true, pauseId: 5, pauseSince: null };
      const d2 = { sessions: async () => [S('a', 'idle')], agents: async () => [A('a', 'idle'), A('far', 'busy')], pcId: 'pc-1', hasTicket };
      await checkStopped(d2, s2, 1);
      return (await checkStopped(d2, s2, 2)).rows.map((r) => r.name);
    };
    eq('pause end: the tickets of this computer say which working session has none', [await whoIs(undefined), await whoIs((id) => id === 'far')], [['a', 'far'], ['a']]);
    eq('pause end: the tick wakes the Chief with every session by its group', (await tick({ ...pd, now: () => SINCE + MIN }, tk, 1000)).changes, ['every session with a ticket has stopped for the pause (background: b; stopped: a)']);
    notes = {};
    const tk5 = { ticks: 1, last: [], pauseId: 11, paused: true };
    eq('pause end: and after 5 minutes', (await tick({ ...pd, now: () => SINCE + 5 * MIN }, tk5, 1000)).changes, ['sessions still work 5 minutes after the pause (unread: b; stopped: a)']);

    // The message to the owner (TCK-2193): it looks first, and it never hides what the owner wrote.
    const route = [];
    const teller = (answers) => ownerTeller(async (method, p, body) => { route.push([method, p, body]); const a = answers[method]; if (a instanceof Error) throw a; return a; }, () => 'chief 1');
    const refusal = (code, details) => Object.assign(new Error('POST x -> HTTP 409'), code ? { code, details } : {});
    const chats = (direct) => ({ me: {}, people: [], chats: [{ id: 1, kind: 'group', unread: 3 }, direct, { id: 9, kind: 'direct', unread: 0 }] });
    eq('owner: sent into the direct chat, with the Chief\'s session', [await teller({ GET: chats({ id: 7, kind: 'direct', unread: 0 }), POST: { message: { id: 1 } } })('Hello.'), route.splice(0)],
      [{ sent: true, chat: 7 }, [['GET', '/api/mcp/coordination/chats?session=chief%201', undefined], ['POST', '/api/mcp/coordination/chats/7/messages', { session_id: 'chief 1', body: 'Hello.' }]]]);
    eq('owner: unread messages of the owner: nothing is sent, so they stay unread', [await teller({ GET: chats({ id: 7, kind: 'direct', unread: 1 }), POST: {} })('x'), await teller({ GET: chats({ id: 7, kind: 'direct', unread: 2 }), POST: {} })('x'), route.splice(0).map((r) => r[0])],
      [{ sent: false, why: '1 message of the owner waits unread in chat 7' }, { sent: false, why: '2 messages of the owner wait unread in chat 7' }, ['GET', 'GET']]);
    const long = `${'x'.repeat(3900)} the end`;
    const late = await teller({ GET: chats({ id: 7, kind: 'direct', unread: 0 }), POST: refusal('NEW_MESSAGES', { messages: [{ id: 31, from: 'Alex', body: 'Stop\n the tests,  please', reply: { id: 30, body: 'Shall I\n stop b?' } }, { id: 32, from: 'Alex', body: long, files: [{ id: 1 }] }], more: true }) })('x');
    eq('owner: a message that came in between is read now, so its whole text is in the answer, with its files and whether more wait', [late.sent, late.why],
      [false, `new messages came in chat 7, and they count as read now, so read them here: #31 from Alex (a reply to "Shall I stop b?"): "Stop the tests, please" #32 from Alex: "${long}" (with 1 file: read chat 7) (more wait in that chat)`]);
    {
      // A real time-out of fetch: its code is a number, not a word of the server.
      const awake = setTimeout(() => null, 30_000); // the timer of AbortSignal alone does not keep the process
      const timeOut = await new Promise((done) => { const sig = AbortSignal.timeout(1); sig.addEventListener('abort', () => done(sig.reason)); });
      clearTimeout(awake);
      const cases = [
        [{ GET: refusal('CHIEF_NAME_NEEDED') }, 'CHIEF_NAME_NEEDED', 0], [{ GET: new Error('fetch failed') }, 'fetch failed', 0], [{ GET: timeOut }, timeOut.message, 0],
        [{ GET: { chats: [] } }, 'the Chief has no chat with the owner', 0], [{ GET: {} }, 'the Chief has no chat with the owner', 0],
        [{ GET: chats(null), POST: refusal('CHANNEL_BUSY') }, 'CHANNEL_BUSY', 1], [{ GET: chats(null), POST: new Error('POST x -> HTTP 500') }, 'POST x -> HTTP 500', 1],
        [{ GET: chats(null), POST: refusal('NEW_MESSAGES', { messages: [] }) }, 'NEW_MESSAGES', 1],
        [{ GET: chats(null), POST: timeOut }, `no answer to the message: ${timeOut.message}. It may have arrived: look in chat 9 first`, 1],
      ];
      route.splice(0);
      const got = [];
      for (const [answers] of cases) {
        const r = await teller(answers)('x');
        got.push([r.sent, r.why, route.splice(0).filter(([m]) => m === 'POST').length]);
      }
      eq('owner: every other failure says why, and the message goes out at most once', [timeOut.code, got], [23, cases.map(([, why, posts]) => [false, why, posts])]);
    }
    eq('owner: what the Chief reads when the message did not arrive: why, what to do, and the whole text', [
      await tellNews({ tellOwner: async () => ({ sent: false, why: 'CHANNEL_BUSY' }) }, 'Pause: a.\nb.'), await tellNews({ tellOwner: async () => { throw new Error('boom'); } }, 't'), await tellNews({}, 't'), await tellNews({ tellOwner: async () => null }, 't'), await tellNews({ tellOwner: async () => ({ sent: true, chat: 3 }) }, 't'),
    ], ['the owner was NOT told (CHANNEL_BUSY): tell the owner now with PushNotification and in your report: Pause: a. b.', 'the owner was NOT told (boom): tell the owner now with PushNotification and in your report: t', 'the owner was NOT told (this watcher cannot send messages): tell the owner now with PushNotification and in your report: t', 'the owner was NOT told (unknown): tell the owner now with PushNotification and in your report: t', 'the owner was told this in chat 3']);
    {
      // Through the real watcher's own calls: the server's refusal keeps its code and its details.
      const answers = [[200, { chats: [{ id: 4, kind: 'direct', unread: 0 }] }], [409, { error: 'no', error_code: 'NEW_MESSAGES', details: { messages: [{ id: 5, from: 'Alex', body: 'wait' }] } }], [502, null]];
      const sent = [];
      const fakeFetch = async (url, init) => { const [status, body] = answers.shift(); sent.push([init.method, new URL(url).pathname]); return { ok: status < 400, status, json: async () => { if (body === null) throw new Error('no JSON'); return body; } }; };
      const io = { fetch: fakeFetch, agents: () => [{ pid: 42, sessionId: 'c' }] };
      const d = await realDeps(parseArgs(['--chief-pid', '42']), { baseUrl: 'http://x', token: 't' }, io);
      eq('owner: the real watcher sends it, and keeps the code and the details of a refusal', [(await d.tellOwner('x')).why, (await d.tellOwner('x')).why, sent], ['new messages came in chat 4, and they count as read now, so read them here: #5 from Alex: "wait"', 'GET /api/mcp/coordination/chats?session=c -> HTTP 502', [['GET', '/api/mcp/coordination/chats'], ['POST', '/api/mcp/coordination/chats/4/messages'], ['GET', '/api/mcp/coordination/chats']]]);
      const keepErr = console.error;
      console.error = () => null;
      try {
        answers.push([200, { chats: [{ id: 4, kind: 'direct', unread: 0 }] }], [200, {}]);
        const dry = await realDeps(parseArgs(['--chief-pid', '42', '--dry-run']), { baseUrl: 'http://x', token: 't' }, io);
        eq('owner: a dry run sends nothing', [(await dry.tellOwner('x')).sent, sent.length], [false, 3]);
      } finally {
        console.error = keepErr;
      }
    }

    eq('marks: a file per space; the default space has one name', [marksFile(undefined), marksFile(' Default '), marksFile('Shop'), marksFile('my space/x*')].map((f) => path.basename(f)), ['watch-marks-default.json', 'watch-marks-default.json', 'watch-marks-shop.json', 'watch-marks-my%20space%2Fx_.json']);
    const mroot = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-watch-marks-'));
    try {
      const file = path.join(mroot, 'coord', 'm.json');
      eq('marks: written whole and read back; no file name, no file', [saveMarks({ pauseTold: { id: 3, at: 5, all: false } }, file), startMarks(readSaved(file)), saveMarks({}, ''), fs.readdirSync(path.join(mroot, 'coord'))], [true, { pauseTold: { id: 3, at: 5, all: false } }, false, ['m.json']]);
      // The watcher itself: it starts from the marks, saves them on each tick, and ends with the line.
      const said = [];
      fs.writeFileSync(file, JSON.stringify({ pauseTold: { id: 11, at: 5, all: false } }));
      let n = 0;
      await watch({ chiefPid: 42, interval: 300 }, { ...deps, ...pd, heartbeat: async () => null, openRequests: async () => [], answeredDecisions: async () => [], now: () => SINCE + 7 * MIN },
        { alive: () => n++ < 5, now: () => 0, sleep: async () => null, save: () => null, read: () => ({ last: fingerprint(scanResult), requests: [], answered: [], pauseId: 11, paused: true, running: ['a', 'b'], waits: [] }), log: () => null, out: (l) => said.push(l), marks: file });
      eq('marks: a new watcher does not say "5 minutes" again, and the marks are saved', [said, JSON.parse(fs.readFileSync(file, 'utf8')).pauseTold], [['GONE: the Chief (pid 42) has ended'], { id: 11, at: 5, all: false }]);
      fs.rmSync(file);
      said.length = 0;
      const order = [];
      const tellOwner = async (text) => { order.push(['told', text, fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).pauseTold.at]); return { sent: true, chat: 12 }; };
      await watch({ chiefPid: 42, interval: 300 }, { ...deps, ...pd, tellOwner, heartbeat: async () => null, openRequests: async () => [], answeredDecisions: async () => [], now: () => SINCE + 7 * MIN },
        { alive: () => true, now: () => 0, sleep: async () => null, save: () => null, read: () => ({ last: fingerprint(scanResult), requests: [], answered: [], pauseId: 11, paused: true, running: ['a', 'b'], waits: [] }), log: () => null, out: (l) => said.push(l), marks: file });
      eq('marks: what the Chief is woken for is saved before the watcher ends', [said, JSON.parse(fs.readFileSync(file, 'utf8')).pauseTold], [['CHANGE: sessions still work 5 minutes after the pause (unread: b; stopped: a); the owner was told this in chat 12'], { id: 11, at: 5, all: false }]);
      eq('owner: the message goes out once, after the marks are saved, with the names', order, [['told', 'Pause: after 5 minutes, 1 session still works.\nIn a long step, the pause is not read yet: b.', 5]]);
      // No other change sends the owner a message.
      order.length = 0;
      await watch({ chiefPid: 42, interval: 300 }, { ...deps, tellOwner, heartbeat: async () => null, openRequests: async () => [{ id: 77, route: 'chief', status: 'open' }], answeredDecisions: async () => [] },
        { alive: () => true, now: () => 0, sleep: async () => null, save: () => null, read: () => ({ last: fingerprint(scanResult), requests: [], answered: [] }), log: () => null, out: () => null, marks: '' });
      eq('owner: another change tells the owner nothing', order, []);
      // The real watcher's readers: this computer's sessions, and the ticket hook's note of one.
      const stateDir = path.join(mroot, 'inbox');
      fs.mkdirSync(stateDir);
      fs.writeFileSync(path.join(stateDir, 'sess-1.json'), JSON.stringify({ paused: true }));
      const keepDir = process.env.COORD_STATE_DIR;
      process.env.COORD_STATE_DIR = stateDir;
      const keepTickets = process.env.TCK_BINDINGS_DIR;
      process.env.TCK_BINDINGS_DIR = stateDir;
      fs.writeFileSync(path.join(stateDir, 'boss.chief.json'), '{}');
      try {
        const d = await realDeps(parseArgs(['--chief-pid', '42']), { baseUrl: 'http://x', token: 't' }, { fetch: async () => { throw new Error('no network'); }, agents: () => [{ pid: 42, sessionId: 'c' }] });
        eq('marks: the real watcher reads this computer\'s sessions, the hook\'s note and this computer\'s id', [await d.agents(), d.notes('sess-1'), d.notes('../sess-1'), d.notes('none'), typeof d.pcId], [[{ pid: 42, sessionId: 'c' }], { paused: true }, { paused: true }, null, 'string']);
        eq('marks: the real watcher knows a session with a ticket, and a Chief, by the hook\'s files', ['sess-1', 'boss', 'none'].map(d.hasTicket), [true, true, false]);
      } finally {
        if (keepDir === undefined) delete process.env.COORD_STATE_DIR; else process.env.COORD_STATE_DIR = keepDir;
        if (keepTickets === undefined) delete process.env.TCK_BINDINGS_DIR; else process.env.TCK_BINDINGS_DIR = keepTickets;
      }
    } finally {
      fs.rmSync(mroot, { recursive: true, force: true });
    }
  }
  {
    let board = { implementing: [{ key: 'TCK-1', work_status: 'implementing' }] };
    let reads = 0;
    const bd = { listIssues: async (s) => { reads++; return board[s] || []; } };
    const listsOf = () => Promise.all(ACTIVE_STATUSES.map((s) => bd.listIssues(s)));
    const st = { ticks: 0, lists: await listsOf() };
    reads = 0;
    eq('board: a scan tick uses the board its scan read (no second read); the first is a baseline', [await checkBoard(bd, st, true), reads, st.statuses, st.lists], [null, 0, { 'TCK-1': 'implementing' }, null]);
    st.ticks = 3;
    eq('board: between scans, with no ticket at Deploying, nothing is read', [await checkBoard(bd, st, false), reads], [null, 0]);
    board = { deploying: [{ key: 'TCK-1', work_status: 'deploying' }], planning: [{ key: 'TCK-7', work_status: 'planning' }] };
    st.lists = await listsOf();
    reads = 0;
    eq('board: a changed status and a new ticket wake the Chief', await checkBoard(bd, st, true), ['TCK-1 implementing -> deploying', 'TCK-7 new -> planning']);
    st.ticks = 3;
    eq('board: at Deploying, tick 3 (30 s) reads the board', [await checkBoard(bd, st, false), reads], [null, ACTIVE_STATUSES.length]);
    reads = 0;
    st.ticks = 4;
    eq('board: at Deploying, a tick that is not a multiple of 3 reads nothing', [await checkBoard(bd, st, false), reads], [null, 0]);
    st.ticks = 6;
    board = { planning: [{ key: 'TCK-7', work_status: 'planning' }] };
    eq('board: at Deploying, every 3 ticks (30 s) the board is read; a shipped ticket leaves the active list', [await checkBoard(bd, st, false), reads], [['TCK-1 deploying -> not active'], ACTIVE_STATUSES.length]);
    const failed = { ticks: 0, statuses: { 'TCK-1': 'deploying' }, lists: null };
    eq('board: a scan whose board read failed changes nothing', [await checkBoard(bd, failed, true), failed.statuses], [null, { 'TCK-1': 'deploying' }]);
    const st2 = { ticks: 3, statuses: { 'TCK-2': 'deploying' } };
    eq('board: a failed read at Deploying changes nothing', [await checkBoard({ listIssues: async () => { throw new Error('HTTP 503'); } }, st2, false), st2.statuses], [null, { 'TCK-2': 'deploying' }]);
  }
  {
    let sha = 'a'.repeat(40);
    let reads = 0;
    const md = { remoteHead: async () => { reads++; if (sha === 'throw') throw new Error('x'); return sha; } };
    const st = { ticks: 0 };
    eq('main: the first read is a baseline', [await checkMain(md, st), st.main], [null, 'a'.repeat(40)]);
    sha = 'b'.repeat(40);
    st.ticks = 5;
    eq('main: it is read only every 6 ticks (60 s)', [await checkMain(md, st), reads], [null, 1]);
    st.ticks = 6;
    eq('main: origin/main moved wakes the Chief', await checkMain(md, st), 'b'.repeat(40));
    st.ticks = 12;
    eq('main: the same commit is no change', await checkMain(md, st), null);
    for (const odd of [null, '', 'not-a-sha', 'throw']) {
      sha = odd;
      st.ticks = 18;
      eq(`main: an odd answer (${odd}) changes nothing`, [await checkMain(md, st), st.main], [null, 'b'.repeat(40)]);
    }
    eq('main: an old deps without the reader reads nothing', await checkMain({}, { ticks: 0 }), null);
  }
  {
    const calls = [];
    const fakeCall = async (m, p) => (calls.push([m, p]), p.startsWith('/api/mcp/coordination/inbox') ? { messages: [], cursor: 0, pause: { paused: true, message_id: 5, by: 'owner' } } : { sessions: [{ session_id: 's1' }] });
    let listed = 0;
    const sessionOf = chiefSessionOf(42, () => (++listed < 2 ? [] : [{ pid: 7, sessionId: 'other' }, { pid: 42, sessionId: 'chief-sid-1' }]));
    eq("readers: the pause comes from one message of the Chief's inbox, by its pid until claude agents lists it", [await pauseReader(fakeCall, sessionOf)(), calls.splice(0)], [{ paused: true, message_id: 5, by: 'owner' }, [['GET', '/api/mcp/coordination/inbox?session=chief-pid-42&limit=1']]]);
    await pauseReader(fakeCall, sessionOf)();
    await pauseReader(fakeCall, sessionOf)();
    eq("readers: then by the Chief's session id, looked up once and kept", [calls.splice(0).map((c) => c[1]), listed], [['/api/mcp/coordination/inbox?session=chief-sid-1&limit=1', '/api/mcp/coordination/inbox?session=chief-sid-1&limit=1'], 2]);
    eq('readers: a reply with no pause is no pause', [await pauseReader(async () => ({ messages: [] }), () => 's')(), await pauseReader(async () => ({ pause: 'x' }), () => 's')()], [null, null]);
    eq('readers: the sessions list', [await sessionsReader(fakeCall)(), calls.splice(0)], [[{ session_id: 's1' }], [['GET', SESSIONS_PATH]]]);
    {
      // Whose inbox answered: the session of the tick's one read, not of a lookup made later; on the old routes, the one in the path.
      const seen = [];
      let sid = 'chief-pid-42';
      let gone = false;
      const r = watchReads(async (m, p) => { if (gone && p.includes('/watch?')) throw new Error('GET x -> HTTP 404'); return { inbox: { pause: {} }, requests: {} }; }, () => sid, 'Shop');
      seen.push(r.inboxOf());
      await r.call('GET', REQUESTS_PATH);
      sid = 'chief-sid';
      await r.call('GET', '/api/mcp/coordination/inbox?session=chief-sid&limit=1');
      seen.push(r.inboxOf());
      r.newTick();
      await r.call('GET', '/api/mcp/coordination/inbox?session=chief-sid&limit=1');
      seen.push(r.inboxOf());
      gone = true;
      r.newTick();
      await r.call('GET', '/api/mcp/coordination/inbox?session=old%20route&limit=1');
      seen.push(r.inboxOf());
      eq('readers: whose inbox answered', seen, [null, 'chief-pid-42', 'chief-sid', 'old route']);
    }
    eq('readers: the real watcher uses these readers', [code.includes('const chiefSession = chiefSessionOf(args.chiefPid, io.agents);') && code.includes('pause: pauseReader(reads.call, chiefSession),'), code.includes('sessions: sessionsReader(reads.call),')], [true, true]);
  }
  // TCK-1907 (INC-5 round 2): the real calls, with fetch and the agents list injected. Every list GET names the Chief's
  // space ("default" when none was named), the inbox and the writes do not, and the report names the Chief's session.
  {
    const seen = [];
    const fakeFetch = async (url, init) => {
      seen.push(`${init.method} ${url}${init.body ? ` ${init.body}` : ''}`);
      const empty = { issues: [], requests: [], sessions: [], decisions: [], leases: [], pause: null };
      const answer = url.includes('/coordination/watch?') ? { requests: { requests: [] }, decisions: { decisions: [] }, sessions: { sessions: [] }, inbox: { pause: null }, chat: { count: 0, newest_id: 0 } } : empty;
      return { ok: true, json: async () => answer };
    };
    const cfg = { baseUrl: 'https://x.test', token: 't' };
    const listed = () => [{ pid: 42, sessionId: 'chief-sid-1', cwd: '/w' }];
    // TCK-2065: the heartbeat asks this PC's id; a fixed one here, so the self-test never reads or writes ~/.noesis-agent.
    const savedAgentId = process.env.NOESIS_AGENT_ID;
    process.env.NOESIS_AGENT_ID = 'selftest-pc';
    const drive = async (argv, agents) => {
      seen.length = 0;
      const d = await realDeps(parseArgs(['--chief-pid', '42', ...argv]), cfg, { fetch: fakeFetch, agents });
      await d.listIssues('planning');
      await d.openRequests();
      await d.sessions();
      await d.answeredDecisions();
      await d.pause();
      let refused = false;
      try {
        await d.postReport([{ kind: 'C5' }]);
      } catch {
        refused = true;
      }
      await d.heartbeat(false);
      const beats = seen.filter((x) => x.includes('/sessions/heartbeat'));
      return { calls: seen.filter((x) => !x.includes('/sessions/heartbeat')), refused, beats: beats.map((b) => JSON.parse(b.slice(b.indexOf('{'))).space ?? null) };
    };
    // A plain repository: its default branch, from origin when it has one. Without a remote, nothing is fetched.
    {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coord watch '));
      try {
        const sh = (dir, ...a) => { const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
        const own = path.join(root, 'own'); fs.mkdirSync(own);
        for (const a of [['init', '-q', '-b', 'master'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't'], ['config', 'commit.gpgsign', 'false'], ['commit', '-q', '--allow-empty', '-m', 'one'], ['checkout', '-q', '-b', 'feature'], ['commit', '-q', '--allow-empty', '-m', 'two']]) sh(own, ...a);
        sh(own, 'checkout', '-q', 'master'); const clone = path.join(root, 'clone'); sh(root, 'clone', '-q', own, clone); sh(own, 'checkout', '-q', 'feature');
        const real = (repo) => realDeps(parseArgs(['--chief-pid', '42', '--repo', repo]), cfg, { fetch: fakeFetch, agents: listed });
        const [a, b] = [await real(own), await real(clone)];
        eq('plain repository without a remote: its own default branch, and no fetch', [a.mainRef, await a.remoteHead(), a.fetch === undefined], ['master', sh(own, 'rev-parse', 'master'), true]);
        sh(own, 'checkout', '-q', 'master'); sh(own, 'commit', '-q', '--allow-empty', '-m', 'three');
        eq('plain repository with a remote: the default branch on origin, before any fetch', [b.mainRef, await b.remoteHead(), sh(clone, 'rev-parse', 'origin/master') === sh(own, 'rev-parse', 'master')], ['origin/master', sh(own, 'rev-parse', 'master'), false]);
        const state = { ...startState(null), ticks: 0, main: 'a'.repeat(40) };
        eq('the wake line names the branch that moved', changesOf({ main: await b.remoteHead(), mainRef: b.mainRef }), [`origin/master moved to ${sh(own, 'rev-parse', 'master').slice(0, 8)}`]);
        eq('a tick reports the moved branch with its name', (await tick({ listIssues: async () => [], remoteHead: b.remoteHead, mainRef: b.mainRef }, { ...state, ticks: REMOTE_TICKS }, 1000)).mainRef, 'origin/master');
        const spaces = { profiles: { hosts: {}, spaces: { Client: { kind: 'study' }, Shop: { kind: null } } } };
        eq('the branch that is watched: main on origin for a study space and for Noesis itself, the default branch for any other', [
          watchedBranch(clone, 'client', spaces), watchedBranch(clone, 'Shop', spaces), watchedBranch(clone, 'Elsewhere', spaces), watchedBranch(clone, undefined, spaces), watchedBranch(clone, 'Client', { error: 'broken' }),
          (() => { fs.writeFileSync(path.join(clone, '.gitmodules'), '[submodule "m"]\n\tpath = md-manager-mcp-server\n'); return watchedBranch(clone, undefined, spaces); })(),
        ], [{ branch: 'main', remote: true }, ...Array(4).fill({ branch: 'master', remote: true }), { branch: 'main', remote: true }]);
        const file = path.join(root, 'profiles.json'); fs.writeFileSync(file, JSON.stringify({ version: 1, hosts: {}, spaces: { Client: { kind: 'study', repo: own } } }));
        const saved = process.env.COORD_PROFILES; process.env.COORD_PROFILES = file;
        try {
          const study = await realDeps(parseArgs(['--chief-pid', '42', '--repo', own, '--space', 'Client']), cfg, { fetch: fakeFetch, agents: listed });
          eq('the watcher of a study space asks for main on origin, and keeps its fetch', [study.mainRef, typeof study.fetch], ['origin/main', 'function']);
        } finally {
          if (saved === undefined) delete process.env.COORD_PROFILES; else process.env.COORD_PROFILES = saved;
        }
        const outside = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--wake', '--chief-pid', '42'], { cwd: root, encoding: 'utf8', timeout: 20_000 });
        eq('outside of a repository the watcher says what to do, and does not start', [outside.status !== 0, /is not in a git repository: start the watcher in your repository, or name it with --repo/.test(outside.stderr)], [true, true]);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
    // TCK-2200: the requests, sessions, answered cards and pause of one tick are one read.
    const lists = (space, session) => [
      `GET https://x.test/api/mcp/backlog/issues?status=planning&space=${space}`,
      `GET https://x.test/api/mcp/coordination/watch?session=${session}&space=${space}`,
    ];
    eq('real calls: --space Acme scopes every list, reads its own inbox, reports with its session, beats with its space',
      await drive(['--space', 'Acme'], listed),
      { calls: [...lists('Acme', 'chief-sid-1'), 'POST https://x.test/api/mcp/coordination/report {"conflicts":[{"kind":"C5"}],"session_id":"chief-sid-1"}'], refused: false, beats: ['Acme'] });
    eq('real calls: without --space the lists read the default space, and the heartbeat names no space',
      await drive([], listed),
      { calls: [...lists('default', 'chief-sid-1'), 'POST https://x.test/api/mcp/coordination/report {"conflicts":[{"kind":"C5"}],"session_id":"chief-sid-1"}'], refused: false, beats: [null] });
    eq('real calls: a Acme Chief not yet listed posts no report and no heartbeat',
      await drive(['--space', 'Acme'], () => []),
      { calls: lists('Acme', 'chief-pid-42'), refused: true, beats: [] });
    eq('real calls: the default space\'s Chief not yet listed still posts its report (no session: the default space)',
      (await drive([], () => [])).calls.filter((x) => x.startsWith('POST')),
      ['POST https://x.test/api/mcp/coordination/report {"conflicts":[{"kind":"C5"}]}']);
    {
      seen.length = 0;
      const d = await realDeps(parseArgs(['--chief-pid', '42', '--name', 'Mac']), cfg, { fetch: fakeFetch, agents: listed });
      await d.chat();
      await d.heartbeat(false);
      const beat = seen.find((x) => x.includes('/sessions/heartbeat'));
      const body = JSON.parse(beat.slice(beat.indexOf('{')));
      eq('real calls (TCK-2065): the chat reads the messages that wake this Chief; --name and this PC\'s id go into the heartbeat',
        [seen[0], d.chatKey, body.chief_name, body.machine_id], ['GET https://x.test/api/mcp/coordination/watch?session=chief-sid-1&space=default', 'mac', 'Mac', 'selftest-pc']);
    }
    {
      // TCK-2200: one read a tick, against a server with the route, without it, and with a part it cannot read.
      const asked = [];
      let server = 'new';
      const answers = { requests: { requests: [] }, decisions: { decisions: [] }, sessions: { sessions: [] }, inbox: { pause: { paused: false, message_id: 7 } }, chat: { count: 0, newest_id: 0 } };
      const fetchAt = async (url, init) => {
        const where = url.replace('https://x.test/api/mcp/', '');
        asked.push(where);
        if (where.startsWith('coordination/watch?')) {
          if (server === 'old') return { ok: false, status: 404, json: async () => ({}) };
          return { ok: true, json: async () => (server === 'part' ? { ...answers, requests: null } : answers) };
        }
        return { ok: true, json: async () => ({ issues: [], requests: [{ id: 5 }], sessions: [], decisions: [], leases: [], pause: null, count: 0, newest_id: 0 }) };
      };
      const d = await realDeps(parseArgs(['--chief-pid', '42']), cfg, { fetch: fetchAt, agents: listed });
      const quietTick = { ...d, remoteHead: async () => null, scan: async () => null };
      const state = { ...startState(null), ticks: 1 };
      await tick(quietTick, state, 1000);
      eq('one read a tick: the chat, requests, answered cards, pause and sessions are one request', asked.splice(0), ['coordination/watch?session=chief-sid-1&space=default']);
      await tick(quietTick, state, 1000);
      eq('one read a tick: the next tick reads again', asked.splice(0).length, 1);
      server = 'part';
      d.newTick();
      const requests = await d.openRequests().then(() => 'read', (e) => e.message);
      eq('one read a tick: a part the server could not read is a failed read, and the others are read', [requests, await d.sessions(), asked.splice(0).length], ['the watch read has no requests', [], 1]);
      server = 'old';
      d.newTick();
      await tick(quietTick, state, 1000);
      const old = asked.splice(0);
      eq('one read a tick: a server without the route is asked on the old routes', [old[0].split('?')[0], old.slice(1).map((x) => x.split('?')[0]).sort()], ['coordination/watch', ['coordination/chats/wake', 'coordination/decisions', 'coordination/inbox', 'coordination/requests', 'coordination/sessions']]);
      await tick(quietTick, state, 1000);
      eq('one read a tick: for five minutes the old server is not asked for the route again', asked.splice(0).map((x) => x.split('?')[0]).includes('coordination/watch'), false);
    }
    {
      // TCK-2200: each part reaches its own reader, and only a server without the route is asked the old way.
      const asked = [];
      let status = 200;
      const full = {
        requests: { requests: [{ id: 5, route: 'chief', status: 'open' }] }, decisions: { decisions: [{ id: 9 }] }, sessions: { sessions: [{ session_id: 's2', state: 'running' }] },
        inbox: { pause: { paused: true, message_id: 3 } }, chat: { count: 2, newest_id: 4 },
      };
      const fetchAt = async (url) => {
        asked.push(url.replace('https://x.test/api/mcp/', '').split('?')[0]);
        return { ok: status === 200, status, json: async () => full };
      };
      const d = await realDeps(parseArgs(['--chief-pid', '42']), cfg, { fetch: fetchAt, agents: listed });
      eq('one read a tick: each part reaches the reader that asks for it',
        [await d.openRequests(), await d.answeredDecisions(), await d.sessions(), await d.pause(), await d.chat(), asked.splice(0)],
        [full.requests.requests, full.decisions.decisions, full.sessions.sessions, full.inbox.pause, full.chat, ['coordination/watch']]);
      status = 500;
      d.newTick();
      const said = await d.openRequests().then(() => 'read', (e) => e.message.replace(/^.* -> /, ''));
      await d.sessions().catch(() => null);
      eq('one read a tick: a server error is a failed read, and the old routes are not asked', [said, asked.splice(0)], ['HTTP 500', ['coordination/watch']]);
      let looked = 0;
      const once = watchReads(async () => full, () => (looked++, 's'), 'default');
      for (const p of [REQUESTS_PATH, SESSIONS_PATH, ANSWERED_PATH]) await once.call('GET', p);
      once.newTick();
      await once.call('GET', REQUESTS_PATH);
      eq('one read a tick: the session is looked up once a tick', looked, 2);
    }
    {
      let at = 0;
      let old = true;
      const calls = [];
      const reads = watchReads(async (m, p) => {
        calls.push(p.split('?')[0]);
        if (old && p.startsWith(WATCH_PATH)) throw new Error(`GET ${p} -> HTTP 404`);
        if (p.startsWith(WATCH_PATH)) return { requests: { requests: [1] } };
        return { requests: [] };
      }, () => 's', 'default', () => at);
      await reads.call('GET', REQUESTS_PATH);
      old = false;
      at = CHAT_FALLBACK_MS;
      reads.newTick();
      eq('one read a tick: after five minutes the route is asked again', [await reads.call('GET', REQUESTS_PATH), calls.slice(-1)], [{ requests: [1] }, [WATCH_PATH]]);
      const other = await reads.call('GET', '/api/mcp/coordination/inbox?session=s&since=0&limit=1');
      const post = await reads.call('POST', REQUESTS_PATH);
      eq('one read a tick: another inbox read and a write go to their own routes', [calls.slice(-2), other, post], [['/api/mcp/coordination/inbox', '/api/mcp/coordination/requests'], { requests: [] }, { requests: [] }]);
      const noSession = watchReads(async (m, p) => (calls.push(p.split('?')[0]), {}), () => null, 'default');
      await noSession.call('GET', REQUESTS_PATH);
      eq('one read a tick: with no session yet, the old route is asked', calls.slice(-1), [REQUESTS_PATH]);
    }
    if (savedAgentId === undefined) delete process.env.NOESIS_AGENT_ID;
    else process.env.NOESIS_AGENT_ID = savedAgentId;
  }
  eq('lease: a ship lease stops the fetch; an expired one or another resource does not; an unreadable list counts as held',
    [shipLeaseHeld({ leases: [{ resource: 'ship', expired: false }] }), shipLeaseHeld({ leases: [{ resource: 'ship', expired: true }] }), shipLeaseHeld({ leases: [{ resource: 'test-db', expired: false }] }), shipLeaseHeld({ leases: [] }), shipLeaseHeld(null), shipLeaseHeld({})],
    [true, false, false, false, true, true]);
  {
    const runs = [];
    const fake = (status, stdout = '') => (cmd, argv, opts) => (runs.push([cmd, argv, opts.timeout, opts.env.GIT_TERMINAL_PROMPT]), { status, stdout });
    eq('fetch: git fetch -q origin in the repo, 20 s, no password prompt', [await fetchOrigin('/r', async () => ({ leases: [] }), fake(0)), runs.splice(0)], [true, [['git', ['-C', '/r', 'fetch', '-q', 'origin'], 20_000, '0']]]);
    eq('fetch: a held ship lease skips it', [await fetchOrigin('/r', async () => ({ leases: [{ resource: 'ship' }] }), fake(0)), runs.splice(0)], [false, []]);
    eq('fetch: an unreadable lease list skips it', [await fetchOrigin('/r', async () => { throw new Error('HTTP 503'); }, fake(0)), runs.splice(0)], [false, []]);
    eq('fetch: a failed fetch says so', await fetchOrigin('/r', async () => ({ leases: [] }), fake(128)), false);
    runs.splice(0);
    eq('main: git ls-remote origin refs/heads/main, 20 s, no password prompt', [remoteMain('/r', fake(0, `${'c'.repeat(40)}\trefs/heads/main\n`)), runs.splice(0)], ['c'.repeat(40), [['git', ['-C', '/r', 'ls-remote', 'origin', 'refs/heads/main'], 20_000, '0']]]);
    eq('main: a failed or empty ls-remote is null', [remoteMain('/r', fake(2, 'x')), remoteMain('/r', fake(0, ''))], [null, null]);
    eq('the real watcher fetches and reads origin/main through these', [code.includes(['base.remote ? ', 'remoteMain(args.repo, spawnSync, base.branch)'].join('')), code.includes(['fetch: async () => ', "fetchOrigin(args.repo, () => call('GET', '/api/mcp/coordination/leases'))"].join(''))], [true, true]);
  }
  {
    const order = [];
    const td = { ...deps, listIssues: async () => (order.push('list'), []), scan: async () => (order.push('scan'), scanResult), fetch: async () => { order.push('fetch'); throw new Error('offline'); } };
    const st = { last: fingerprint(scanResult), ticks: 0 };
    await tick(td, st, 3);
    eq('tick: the fetch comes before the scan, and a failed fetch does not stop it', [order[0], order[order.length - 1]], ['fetch', 'scan']);
    order.length = 0;
    await tick(td, st, 3);
    eq('tick: no fetch between scans', order, []);
    const all = {
      ...deps,
      listIssues: async (s) => (s === 'deploying' ? [{ key: 'TCK-1', work_status: 'deploying' }] : []),
      remoteHead: async () => 'b'.repeat(40),
      pause: async () => ({ paused: true, message_id: 4, by: 'chief' }),
      sessions: async () => [sess('s5', 'waiting', { waiting: { kind: 'question', since: 't1' } })],
    };
    const seen = startState({ last: fingerprint(scanResult), pauseId: 3, paused: false, running: [], waits: [], statuses: { 'TCK-1': 'implementing' }, main: 'a'.repeat(40) });
    eq('tick: each trigger is named in the change list (a saved state is the baseline)', (await tick(all, seen, 6)).changes, ['the sessions were paused (by the Chief of Staff)', '1 session(s) started waiting: s5', "a ticket's status changed: TCK-1 implementing -> deploying", `origin/main moved to ${'b'.repeat(8)}`]);
    eq('saved state: the triggers are saved and read back', startState(JSON.parse(JSON.stringify({ last: [], pauseId: seen.pauseId, paused: seen.paused, running: seen.running, waits: seen.waits, statuses: seen.statuses, main: seen.main }))), { last: [], ticks: 0, pauseId: 4, paused: true, running: [], waits: ['s5|t1'], statuses: { 'TCK-1': 'deploying' }, main: 'b'.repeat(40) });
    const file2 = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'coord-watch-test-')), 'w.json');
    try {
      saveState({ ...seen, last: [] }, file2, 0);
      eq('saved state: the triggers are written to the file and a new watcher starts from them', startState(readSaved(file2)), { last: [], requests: undefined, answered: undefined, ticks: 0, pauseId: 4, paused: true, running: [], waits: ['s5|t1'], statuses: { 'TCK-1': 'deploying' }, main: 'b'.repeat(40) });
    } finally {
      fs.rmSync(path.dirname(file2), { recursive: true, force: true });
    }
    eq('changes: each trigger has its line', changesOf({ pause: { paused: false, by: 'the owner' }, runningWhilePaused: ['s2', 's3'], answered: { fresh: [1] } }), ['1 card(s) answered by the owner', 'the pause ended (by the owner)', '2 session(s) run although the pause stands: s2, s3']);
    eq('saved state: odd trigger values are not trusted', startState({ pauseId: '4', paused: 'yes', running: [1], waits: 'x', statuses: { a: 1 }, main: 'zz' }), { last: null, ticks: 0 });
    const out = [];
    let p = { paused: false, message_id: 7, by: 'owner' };
    let k = 0;
    const code2 = await watch({ chiefPid: 42, interval: 300 }, { ...deps, openRequests: async () => [], answeredDecisions: async () => [], sessions: async () => [], pause: async () => (k++ === 2 ? (p = { paused: true, message_id: 8, by: 'owner' }) : p) },
      { alive: () => true, now: () => 0, sleep: async () => {}, save: () => {}, read: () => ({ last: fingerprint(scanResult), requests: [], answered: [] }), log: () => {}, out: (l) => out.push(l) });
    eq('watch: a pause pressed while it watches: one CHANGE line, exit 0', [code2, out], [0, ['CHANGE: the sessions were paused (by the owner)']]);
  }

  eq('alive: this process yes, an ended one no, pid 1 (another user: EPERM) yes', [alive(process.pid), alive(spawnSync(process.execPath, ['-e', '0']).pid), alive(1)], [true, false, true]);
  eq('session id: the row with this pid, else null', [sessionIdIn([{ pid: 7, sessionId: 'a' }, { pid: 42, sessionId: 'b' }], 42), sessionIdIn([{ pid: 42 }], 42), sessionIdIn(null, 42)], ['b', null, null]);
  eq('args: defaults, the interval floor of 60 s, the Chief pid, --wake', [parseArgs([]).interval, parseArgs(['--interval', '5']).interval, parseArgs(['--interval', '600']).interval, parseArgs(['--chief-pid', '42']).chiefPid, parseArgs([]).wake, parseArgs(['--wake']).wake], [300, 60, 600, 42, false, true]);
  eq('args: --name (TCK-2065) takes a Chief name; none by default', [parseArgs([]).name, parseArgs(['--name', ' Mac ']).name], [undefined, 'Mac']);
  {
    const refused = [];
    for (const v of ['', 'M', '1Mac', 'Mac Chief', '主管', 'a'.repeat(25), '_Mac', '-Mac', 'Mac.1']) {
      try { parseArgs(['--name', v]); refused.push(false); } catch { refused.push(true); }
    }
    eq('args: --name refuses a name the server would refuse (25 letters, a first _ or -, a dot included)', refused, [true, true, true, true, true, true, true, true, true]);
    eq('args: --name takes a name of 24 letters, and - or _ after the first letter', [parseArgs(['--name', 'a'.repeat(24)]).name, parseArgs(['--name', 'M-_1']).name], ['a'.repeat(24), 'M-_1']);
  }
  eq('args: --space (TCK-1907) takes a name, an id or default; none by default', [parseArgs([]).space, parseArgs(['--space', 'Acme']).space, parseArgs(['--space', ' 3 ']).space, parseArgs(['--space', 'default']).space], [undefined, 'Acme', '3', 'default']);
  for (const badSpace of [[], [''], ['x'.repeat(61)], ['a\u0000b'], ['a\u200bb'], ['a\u2028b'], ['a\u2029b'], ['all'], ['ALL'], [' All ']]) {
    let threw = false;
    try {
      parseArgs(['--space', ...badSpace]);
    } catch {
      threw = true;
    }
    eq(`args: --space ${JSON.stringify(badSpace)} is refused`, threw, true);
  }
  for (const old of [['--chief-tty', '/dev/ttys1'], ['--start'], ['--config-file', '/c.json']]) {
    let threw = false;
    try {
      parseArgs(old);
    } catch {
      threw = true;
    }
    eq(`args: the old ${old[0]} is refused`, threw, true);
  }
  const noWake = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--chief-pid', '42'], { encoding: 'utf8', timeout: 30_000 });
  eq('cli: without --wake it refuses to run (exit 2) and says why', [noWake.status, /--wake/.test(noWake.stderr)], [2, true]);
  console.log(`\n${n - bad}/${n} passed`);
  return bad ? 1 : 0;
}

const isMain = (() => {
  try {
    return process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  if (process.argv.includes('--selftest')) {
    selftest().then((code) => process.exit(code));
  } else {
    main(process.argv.slice(2)).then(
      (code) => process.exit(code ?? 0),
      (e) => {
        console.error(`coord-watch: ${e.message}`);
        process.exit(2);
      },
    );
  }
}
