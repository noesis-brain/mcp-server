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
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runTool } from './coord-platform.mjs';
import { computerName, fitsLine, machineId } from './machine-id.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ACTIVE_STATUSES = ['planning', 'ready_to_implement', 'implementing', 'iterating', 'ready_to_merge', 'deploying'];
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
export async function checkChat(deps, state, key = '-') {
  if (!deps.chat) return null;
  let r;
  try {
    r = await deps.chat();
  } catch {
    return null;
  }
  if (!r || !Number.isInteger(r.count) || !Number.isInteger(r.newest_id) || r.count <= 0) return null;
  const woken = state.chat && Number.isInteger(state.chat[key]) ? state.chat[key] : 0;
  if (r.newest_id <= woken) return null;
  state.chat = { ...(state.chat || {}), [key]: r.newest_id };
  return { count: r.count, newest: r.newest_id };
}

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

/** What a tick found that wakes the Chief, one phrase each; empty when nothing changed. */
export function changesOf(out) {
  const c = [];
  if (out.chat) c.push(`${out.chat.count} new Chiefs chat post(s) for you`);
  if (out.scan && out.scan.changed) c.push(`the scan changed (+${out.scan.added.length} -${out.scan.gone.length})`);
  if (out.requests) c.push(`${out.requests.fresh.length} new question(s) or plan(s) on the Chief's route`);
  if (out.answered) c.push(`${out.answered.fresh.length} card(s) answered by the owner`);
  if (out.pause) c.push(out.pause.paused ? `the sessions were paused (by ${out.pause.by || 'the owner'})` : `the pause ended (by ${out.pause.by || 'the owner'})`);
  if (out.runningWhilePaused) c.push(`${out.runningWhilePaused.length} session(s) run although the pause stands: ${out.runningWhilePaused.join(', ')}`);
  if (out.waits) c.push(`${out.waits.length} session(s) started waiting: ${out.waits.join(', ')}`);
  if (out.statuses) c.push(`a ticket's status changed: ${out.statuses.join(', ')}`);
  if (out.main) c.push(`origin/main moved to ${out.main.slice(0, 8)}`);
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
 */
export async function checkPause(deps, state) {
  if (!deps.pause || !deps.sessions) return null;
  const [pr, sr] = await Promise.allSettled([deps.pause(), deps.sessions()]);
  const pause = pr.status === 'fulfilled' ? pr.value : null;
  const sessions = sr.status === 'fulfilled' ? sr.value : null;
  const out = {};
  if (pause && typeof pause === 'object') {
    const id = Number.isInteger(pause.message_id) ? pause.message_id : 0;
    const known = state.pauseId;
    state.pauseId = id;
    state.paused = pause.paused === true;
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
  return changed.length ? changed.map((k) => `${k} ${known[k] || 'new'} -> ${statuses[k] || 'not active'}`) : null;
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

/** One 10-second tick: a scan on every `every`-th tick (after a fetch), then the other reads. `changes` lists what wakes the Chief. */
export async function tick(deps, state, every) {
  const out = {};
  // TCK-2065: the chat first, before the scan, which can take up to 300 s: a post to the Chief wakes it within one tick.
  const chat = await checkChat(deps, state, deps.chatKey || '-');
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
  if (statuses) out.statuses = statuses;
  const main = await checkMain(deps, state);
  if (main) out.main = main;
  state.ticks++;
  const asked = await checkRequests(deps, state);
  if (asked) out.requests = asked;
  const answered = await checkAnswered(deps, state);
  if (answered) out.answered = answered;
  const paused = await checkPause(deps, state);
  if (paused) Object.assign(out, paused);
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
    statuses: state.statuses ?? null, main: state.main ?? null, chat: state.chat ?? null,
  }));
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

/** origin/main's commit, read with `git ls-remote` (no fetch, no ref moved), or null. */
export function remoteMain(repo, run = spawnSync) {
  const r = run('git', ['-C', repo, 'ls-remote', 'origin', 'refs/heads/main'], gitOptions());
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

async function realDeps(args, cfg, io = { fetch: (...a) => fetch(...a), agents: () => agentsList() }) {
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
    if (!res.ok) throw new Error(`${method} ${p} -> HTTP ${res.status}`);
    return res.json();
  };
  const dir = path.join(os.homedir(), '.claude', 'coord');
  fs.mkdirSync(dir, { recursive: true });
  const boardFile = path.join(dir, `watch-board-${args.chiefPid}.json`); // one file per Chief
  const chiefSession = chiefSessionOf(args.chiefPid, io.agents);
  const requestsFile = path.join(dir, `watch-requests-${args.chiefPid}.json`);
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
    // TCK-1926: the open questions and plans; the watcher keeps only those on the Chief's route.
    openRequests: requestsReader(call),
    // TCK-1983: the answered cards; a new one wakes the Chief, whose pass wakes the stopped loop it concerns.
    answeredDecisions: decisionsReader(call),
    // TCK-2000 (AC16): the pause the Chief's inbox reports, the sessions, origin/main, and a fetch before each scan.
    pause: pauseReader(call, chiefSession),
    sessions: sessionsReader(call),
    // TCK-2065: the unread posts for this Chief (no time window), and its key in the saved chat state.
    chat: async () => call('GET', `/api/mcp/coordination/channel/unread?session=${encodeURIComponent(chiefSession())}`),
    chatKey: chatKey(args.name),
    remoteHead: async () => remoteMain(args.repo),
    fetch: async () => fetchOrigin(args.repo, () => call('GET', '/api/mcp/coordination/leases')),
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
  const out = { repo: path.join(os.homedir(), 'temp_cGit', 'md-manager'), interval: 300, once: false, dryRun: false, chiefPid: 0, wake: false, space: undefined };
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

/**
 * `--wake`: watch until something changes, then print one line that names it and exit 0. The lines that are not the
 * answer (the start, a failed scan) go to stderr, so the Chief reads the change as the last line of the output.
 */
export async function watch(args, deps, io = { alive, now: () => Date.now(), sleep, save: saveState, read: readSaved, log: (l) => console.error(l), out: (l) => console.log(l) }) {
  const state = startState(io.read());
  const every = ticksPerScan(args.interval);
  io.log(`${stamp()} watching Chief pid ${args.chiefPid}, a scan every ${every * (TICK_MS / 1000)} s${state.last ? ' (from the saved state)' : ''}`);
  let beatAt = null;
  for (;;) {
    if (!io.alive(args.chiefPid)) {
      io.out(`GONE: the Chief (pid ${args.chiefPid}) has ended`);
      return 0;
    }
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
    } catch (e) {
      io.log(`${stamp()} could not save what it saw: ${(e && e.message) || e}`);
    }
    if (r.scan && r.scan.error) io.log(`${stamp()} scan failed, kept the old baseline: ${r.scan.error}`);
    if (r.changes) {
      io.out(`CHANGE: ${r.changes.join('; ')}`);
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
  const cfg = await apiConfig();
  if (!cfg) throw new Error('no Noesis API token (set NOESIS_API_TOKEN or configure the noesis MCP server)');
  return watch(args, await realDeps(args, cfg));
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
  eq('requests: the real watcher uses this reader', me.includes(['    openRequests', ': requestsReader(call),'].join('')), true);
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
  eq('scan input (TCK-1907): the watcher\'s --space goes to the scan', scanArgv('/h', '/b.json', '/repo', '/r.json', 'Loftware').slice(1), ['--board', '/b.json', '--repo', '/repo', '--requests', '/r.json', '--space', 'Loftware', '--json']);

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
  eq('answered: the real watcher uses this reader', me.includes(['    answeredDecisions', ': decisionsReader(call),'].join('')), true);

  // TCK-2000: what a watcher saw is saved, and the next watcher starts from it.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-watch-test-'));
  try {
    const file = path.join(root, 'coord', 'watch-state.json');
    eq('saved state: none yet is null; the start state then waits for its first reads', [readSaved(file), startState(readSaved(file))], [null, { last: null, ticks: 0 }]);
    const seen = { last: ['TCK-1|implementing'], requests: [5], answered: [194], ticks: 7 };
    const none = { pauseId: null, paused: null, running: null, waits: null, statuses: null, main: null, chat: null };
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
  const agents = [{ pid: 7, sessionId: 'other' }, { pid: 42, sessionId: 'chief-sid-1', cwd: '/Users/me/temp_cGit/md-manager' }];
  eq('heartbeat: the Chief\'s session, running, role chief, this machine and its folder; no note', heartbeatBody(agents, 42, 'mac'), { session_id: 'chief-sid-1', state: 'running', role: 'chief', machine: 'mac', cwd: '/Users/me/temp_cGit/md-manager' });
  eq('heartbeat: a Chief that is not listed, an odd id or no list gives none', [heartbeatBody(agents, 9, 'mac'), heartbeatBody([{ pid: 42, sessionId: 'has space' }], 42, 'mac'), heartbeatBody(null, 42, 'mac'), heartbeatBody([{ pid: 42 }], 42, 'mac')], [null, null, null, null]);
  eq('heartbeat: the real watcher reports the Chief found by its pid in claude agents, to the heartbeat route', [
    code.includes('const body = heartbeatBody(io.agents(), args.chiefPid, os.hostname(), paused, args.space, { computer: computerName(), machineId: machineId(), chiefName: args.name });'),
    code.includes("return call('POST', '/api/mcp/coordination/sessions/heartbeat', body);"),
  ], [true, true]);
  eq('heartbeat: while the pause stands it says paused; only true counts', [heartbeatBody(agents, 42, 'mac', true).state, heartbeatBody(agents, 42, 'mac', 'yes').state, heartbeatBody(agents, 42, 'mac').state], ['paused', 'running', 'running']);
  eq('heartbeat: the real watcher passes the stored pause', [code.includes('heartbeat: async (paused) => {'), code.includes('await deps.heartbeat(state.paused === true);')], [true, true]);
  eq('heartbeat: a long machine name is cut to 100 characters, and no folder is sent when there is none', heartbeatBody([{ pid: 42, sessionId: 's1' }], 42, 'm'.repeat(140)), { session_id: 's1', state: 'running', role: 'chief', machine: 'm'.repeat(100) });
  // TCK-1907: one space per Chief.
  eq('space: the heartbeat names the Chief\'s space only when --space gave one', [heartbeatBody(agents, 42, 'win', false, 'Loftware').space, 'space' in heartbeatBody(agents, 42, 'mac')], ['Loftware', false]);
  // TCK-2065: the PC's friendly name and its stable id ride along; a bad id or an empty name is left out.
  eq('pc: the heartbeat carries the computer name and the machine id', heartbeatBody(agents, 42, 'Mac.hitronhub.home', false, undefined, { computer: "Chandler's MacBook Pro", machineId: 'id-mac' }),
    { session_id: 'chief-sid-1', state: 'running', role: 'chief', machine: 'Mac.hitronhub.home', computer: "Chandler's MacBook Pro", machine_id: 'id-mac', cwd: '/Users/me/temp_cGit/md-manager' });
  eq('pc: a bad machine id, a legacy: id or an empty computer name is left out', [heartbeatBody(agents, 42, 'm', false, undefined, { computer: '  ', machineId: 'a b' }), heartbeatBody(agents, 42, 'm', false, undefined, { machineId: 'legacy:1' })].map((b) => ['computer' in b, 'machine_id' in b]), [[false, false], [false, false]]);
  // The server refuses the whole heartbeat for these names, so they are left out, never cut.
  const pcName = (computer) => heartbeatBody(agents, 42, 'm', false, undefined, { computer }).computer;
  eq('pc: a computer name the server would refuse is left out', [
    pcName('Dev \u{1F468}\u200D\u{1F4BB} Mac'), pcName('Love \u2764\uFE0F Mac'), pcName('Tab\tMac'), pcName('x'.repeat(100) + '\u{1F600}'), pcName('x'.repeat(101)),
  ], [undefined, undefined, undefined, undefined, undefined]);
  eq('pc: a name of 100 code points, an emoji included, and a name with spaces around it are sent', [pcName('x'.repeat(99) + '\u{1F600}'), pcName("  Chandler\u2019s MacBook Pro  ")], ['x'.repeat(99) + '\u{1F600}', 'Chandler\u2019s MacBook Pro']);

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
    eq('chat: an unread post wakes the Chief with one line, before the scan, which does not run in that tick', [woke.changes, woke.chat, scans.length, st.chat], [['2 new Chiefs chat post(s) for you'], { count: 2, newest: 41 }, 1, { mac: 41 }]);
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
    eq('chat: a failed read, or no chat reader, wakes nothing and keeps the mark', [await checkChat({ chat: async () => { throw new Error('HTTP 404'); } }, st, 'mac'), await checkChat({}, st, 'mac'), st.chat.mac], [null, null, 42]);
    eq('chat: the saved mark survives a new watcher; odd values are dropped', [startState({ chat: { mac: 42, win: 'x', '-': 5 } }).chat, 'chat' in startState({ chat: [1] }), 'chat' in startState({ chat: { a: 'x' } })], [{ mac: 42, '-': 5 }, false, false]);
    eq('chat: the key is the Chief name in lower case, else one key for a Chief with no name', [chatKey('Mac'), chatKey('WIN_2'), chatKey(undefined), chatKey('主管'), chatKey('a')], ['mac', 'win_2', '-', '-', '-']);
    void chatReads;
  }
  eq('pc: the heartbeat sends the Chief name of --name; a bad one is left out', [
    heartbeatBody(agents, 42, 'm', false, undefined, { chiefName: 'Mac' }).chief_name, 'chief_name' in heartbeatBody(agents, 42, 'm', false, undefined, { chiefName: 'M' }), 'chief_name' in heartbeatBody(agents, 42, 'm'),
    heartbeatBody(agents, 42, 'm', false, undefined, { chiefName: 'a'.repeat(24) }).chief_name, 'chief_name' in heartbeatBody(agents, 42, 'm', false, undefined, { chiefName: 'a'.repeat(25) }),
    'chief_name' in heartbeatBody(agents, 42, 'm', false, undefined, { chiefName: '_Mac' }),
  ], ['Mac', false, false, 'a'.repeat(24), false, false]);
  eq('space: a list read gets the space; a keyed read, the inbox and a write do not', [
    scopePath('/api/mcp/coordination/requests', 'Loftware'),
    scopePath('/api/mcp/coordination/sessions', 'default'),
    scopePath('/api/mcp/coordination/decisions?status=answered&limit=50', 'Loftware'),
    scopePath('/api/mcp/coordination/leases', '3'),
    scopePath('/api/mcp/backlog/issues?status=planning', 'Lof ware&x=1'),
    scopePath('/api/mcp/backlog/issues/TCK-1', 'Loftware'),
    scopePath('/api/mcp/coordination/inbox?session=s&limit=1', 'Loftware'),
  ], [
    '/api/mcp/coordination/requests?space=Loftware',
    '/api/mcp/coordination/sessions?space=default',
    '/api/mcp/coordination/decisions?status=answered&limit=50&space=Loftware',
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
    for (const [sid, space] of [['chief-sid-1', 'Loftware'], ['chief-pid-42', 'Loftware'], ['chief-pid-42', undefined], ['chief-pid-42', 'DEFAULT'], [null, '3']]) {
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
    eq('readers: the real watcher uses these readers', [code.includes('const chiefSession = chiefSessionOf(args.chiefPid, io.agents);') && code.includes('pause: pauseReader(call, chiefSession),'), code.includes('sessions: sessionsReader(call),')], [true, true]);
  }
  // TCK-1907 (INC-5 round 2): the real calls, with fetch and the agents list injected. Every list GET names the Chief's
  // space ("default" when none was named), the inbox and the writes do not, and the report names the Chief's session.
  {
    const seen = [];
    const fakeFetch = async (url, init) => {
      seen.push(`${init.method} ${url}${init.body ? ` ${init.body}` : ''}`);
      return { ok: true, json: async () => ({ issues: [], requests: [], sessions: [], decisions: [], leases: [], pause: null }) };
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
    const lists = (space) => [
      `GET https://x.test/api/mcp/backlog/issues?status=planning&space=${space}`,
      `GET https://x.test/api/mcp/coordination/requests?space=${space}`,
      `GET https://x.test/api/mcp/coordination/sessions?space=${space}`,
      `GET https://x.test/api/mcp/coordination/decisions?status=answered&limit=50&space=${space}`,
    ];
    eq('real calls: --space Loftware scopes every list, reads its own inbox, reports with its session, beats with its space',
      await drive(['--space', 'Loftware'], listed),
      { calls: [...lists('Loftware'), 'GET https://x.test/api/mcp/coordination/inbox?session=chief-sid-1&limit=1', 'POST https://x.test/api/mcp/coordination/report {"conflicts":[{"kind":"C5"}],"session_id":"chief-sid-1"}'], refused: false, beats: ['Loftware'] });
    eq('real calls: without --space the lists read the default space, and the heartbeat names no space',
      await drive([], listed),
      { calls: [...lists('default'), 'GET https://x.test/api/mcp/coordination/inbox?session=chief-sid-1&limit=1', 'POST https://x.test/api/mcp/coordination/report {"conflicts":[{"kind":"C5"}],"session_id":"chief-sid-1"}'], refused: false, beats: [null] });
    eq('real calls: a Loftware Chief not yet listed posts no report and no heartbeat',
      await drive(['--space', 'Loftware'], () => []),
      { calls: [...lists('Loftware'), 'GET https://x.test/api/mcp/coordination/inbox?session=chief-pid-42&limit=1'], refused: true, beats: [] });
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
      eq('real calls (TCK-2065): the chat reads this Chief\'s unread count; --name and this PC\'s id go into the heartbeat',
        [seen[0], d.chatKey, body.chief_name, body.machine_id], ['GET https://x.test/api/mcp/coordination/channel/unread?session=chief-sid-1', 'mac', 'Mac', 'selftest-pc']);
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
    eq('the real watcher fetches and reads origin/main through these', [code.includes(['remoteHead: async () => ', 'remoteMain(args.repo)'].join('')), code.includes(['fetch: async () => ', "fetchOrigin(args.repo, () => call('GET', '/api/mcp/coordination/leases'))"].join(''))], [true, true]);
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
  eq('args: --space (TCK-1907) takes a name, an id or default; none by default', [parseArgs([]).space, parseArgs(['--space', 'Loftware']).space, parseArgs(['--space', ' 3 ']).space, parseArgs(['--space', 'default']).space], [undefined, 'Loftware', '3', 'default']);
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
