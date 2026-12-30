#!/usr/bin/env node
// coord-scan.mjs — the Chief of Staff's conflict scanner for parallel ticket sessions (TCK-1890).
// The conditions and their rules are in references/chief-conflict-catalogue.md.
//
//   node coord-scan.mjs --board <tickets.json> [--repo <main checkout>] [--base <ref>] [--agents <agents.json>]
//                       [--npm-latest <version>] [--plans <plans.json>] [--close-check <file>]
//                       [--decisions <answered.json>] [--requests <requests.json>] [--json]
//   node coord-scan.mjs --selftest
//
// --board is the Jot board as `backlog_get` returns it ({"issues": [...]} or a plain array). The
// Chief writes it with its MCP tools, so this script holds no API token. --repo defaults to the
// main checkout of the git repository the current folder is in. --base is the ref every ticket is
// measured against (default: origin/<the main checkout's branch>, see baseRef). --agents replaces
// `claude agents --json`, and --npm-latest replaces `npm view`, for tests. --plans maps ticket keys
// to plan files ({"TCK-7": "/path/plan.md"}); without it, a planning ticket's plan is the newest
// ~/.claude/plans/*.md its bound session's transcript names (C15).
//
// C20 (can a session close?) comes from the close check the Chief saved with
// `coord-close.mjs check --all --save` (--close-check, default ~/.claude/coord/close-check.json): one
// low row per session (a = its session id) and one for the loop tabs no session owns
// (a = chrome-tabs), posted on every check: an empty list when every loop tab has an owner, and
// `unreadable` when the check could not read Chrome's tabs. Only that local file is read, so the Chief's pass and the watcher's scan post
// the same rows. A check older than CLOSE_CHECK_MAX_MIN gives no rows. Only loop tabs are listed;
// every other tab is a count, so no other tab's title or URL leaves this computer.
//
// --decisions names the answered decisions the Chief saved from `coord_decisions` (TCK-1983). A C17
// row whose loop has stopped (its session idle) becomes high, with `answered`, when the owner answered
// a card of that session or ticket after the session's ticket hook last read its inbox (`inboxAt` in
// ~/.claude/coord-inbox/<session>.json, or $COORD_STATE_DIR): an idle session runs no hook, so only
// the Chief's SendMessage brings it the answer. Without --decisions the rows are as before.
//
// C21 (TCK-1984): an orphaned process (parent PID 1) that keeps 50% or more of a CPU for 15 minutes in a
// ticket worktree or under the Claude scratch root, with no listening port: one high row per process
// (a = pid-<pid>), from coord-hot.mjs. It runs with the process list (C10), so the Chief's pass and the
// watcher's scan post the same rows. It saves this run's CPU samples to ~/.claude/coord/cpu-samples.json,
// the one file the scanner writes: the 15-minute window needs a sample from an earlier run.
//
// Dead sessions (TCK-2000): a session row the server lists (from --requests) that is not gone, belongs
// to this computer (its machine is this host, or its transcript is under ~/.claude/projects), that
// `claude agents --json` did not list in this scan and in the scan before, and that has not reported
// for DEAD_AFTER_S (10 minutes). They are the result's `dead` list, not conflict rows: the server
// takes conflict kinds C1 to C21 only, and the watcher posts `conflicts` as they are. The Chief marks
// each one gone with `coord-close.mjs gone --session <id>`, which reads every fact again. "Two scans in
// a row" needs the scan before, so the sessions this scan missed are saved to
// ~/.claude/coord/absent-sessions.json (COORD_ABSENT_FILE for tests; '' saves nothing): the second
// file the scanner writes. When `claude agents` cannot be read, no session is counted as missing and
// the list is emptied; without --requests the file is left as it is.
//
// It only reads: git status, diff, rev-list and worktree list, the files of each worktree, the
// loop registry (~/.claude/loop-supervisor/<session>.json), the tail of a planning ticket's session
// transcript and its plan file, `claude agents --json`, `lsof` and
// `npm view`. `git merge-tree --write-tree` must write tree objects to compute a merge, so it runs
// with GIT_OBJECT_DIRECTORY set to a temporary folder (the repository's own objects are only read,
// as alternates). Every git call runs with GIT_OPTIONAL_LOCKS=0: a plain `git status` refreshes
// the index and writes it back under index.lock, which changes another ticket's worktree and can
// make that session's own `git commit` fail on the lock. No worktree, index, ref or object of the
// repository changes.

import fs from 'node:fs';
import os from 'node:os';
import { MD_MANAGER_ONLY_KINDS, baseFor, defaultBranch, fixVersionsOf, inSpace, jiraKeysOf, kindIn, loadProfiles, parseProfiles, primaryJiraKey, profileFor, resolveSpace, spacesOfBoard, worktreeJiraKey } from './coord-profile.mjs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { look as hotLook } from './coord-hot.mjs';
import { isWindows, loadWinPorts, loadWinProcesses, runTool } from './coord-platform.mjs';
import { DEAD_AFTER_S, transcriptFile } from './coord-close.mjs';
import { machineId } from './machine-id.mjs';

const ACTIVE = ['planning', 'ready_to_implement', 'implementing', 'iterating', 'ready_to_merge', 'deploying'];
const MCP_DIR = 'md-manager-mcp-server';
const MCP_PACKAGE = '@noesis-brain/mcp-server';
// Files that nearly every ticket touches. An overlap here is re-merged at rebase (C3), not a conflict.
const LOW_RISK = [
  /^src\/frontend\/src\/i18n\/locales\/[^/]+\.json$/,
  /^src\/frontend\/src\/App\.tsx$/,
  /^src\/backend\/server\.ts$/,
  /^src\/backend\/database\/db\.ts$/,
  /^src\/backend\/services\/resourceAccess\.ts$/,
  /^src\/backend\/test\/unitProject\.ts$/,
];
// Working memory of loops and agents: never product files.
const IGNORED = [/(^|\/)[^/]*LOOP-STATE[^/]*\.md$/, /^loop-stack\//, /^\.loop\//, /^\.claude\/worktrees\//, /^\.claude-notes\//];
const PHASE_RE = /^scripts\/phase(\d+(?:\.\d+)?)-[^/]*\.sql$/;
const SEVERITY = { high: 0, medium: 1, low: 2 };
/** Tickets whose plan, not their diff, says what they will touch: C15 reads their plan file. */
const PLANNING = ['planning', 'ready_to_implement'];
const TRANSCRIPT_TAIL_BYTES = 4 * 1024 * 1024;
/** A saved close check older than this gives no C20 rows: a session's state changes quickly. */
export const CLOSE_CHECK_MAX_MIN = 120;

/** A pair of two tickets is always named in ticket-number order (as numbers: TCK-9 before TCK-10), so a change
 *  in the board order never turns one pair into "another" (the server keys a conflict by kind, a and b). Pairs
 *  with main, npm, all or a session keep their order: those sides never swap. */
export function orderPair(a, b) {
  const na = /^TCK-(\d+)$/.exec(a);
  const nb = /^TCK-(\d+)$/.exec(b);
  return na && nb && Number(nb[1]) < Number(na[1]) ? [b, a] : [a, b];
}

function git(cwd, args, env) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', ...(env || {}) }, maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, code: r.status, out: (r.stdout || '').trim(), raw: r.stdout || '', err: (r.stderr || '').trim() };
}
const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const keep = (f) => !IGNORED.some((re) => re.test(f));
const lowRisk = (f) => LOW_RISK.some((re) => re.test(f));

function mainCheckout(repo) {
  const common = git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common.ok) return null;
  return path.basename(common.out) === '.git' ? path.dirname(common.out) : repo;
}

// The commit every ticket is measured against (TCK-2000). The main checkout can lag behind its remote
// (a modified file blocks its pull: 18 commits on 2026-12-06), and every ticket cut from origin/main
// then showed main's newer files as its own. So the base is the remote copy of the main checkout's
// branch, or origin/HEAD when the main checkout is detached. The scan never fetches: the watcher does
// that before it scans. --base names the ref; without an origin ref the local one is used, and the
// result says so. The ref is resolved to a commit in the main checkout, because a branch name read in
// a ticket's worktree is that worktree's own (HEAD most of all).
export function baseRef(main, given = null, plain = false) {
  const sha = (r) => { const x = git(main, ['rev-parse', '--verify', '--quiet', `${r}^{commit}`]); return x.ok ? x.out : null; };
  if (given) {
    const s = sha(given);
    if (!s) throw new Error(`--base ${given} is not a commit in ${main}`);
    return { ref: given, sha: s, fallback: null };
  }
  if (plain) {
    // Another user's main checkout can be on any branch: measure against the default branch.
    const d = defaultBranch(main);
    const ref = d.remote ? `origin/${d.branch}` : d.branch;
    return { ref, sha: sha(ref), fallback: d.remote ? null : `the repository has no remote: measured against the local ${d.branch}` };
  }
  const branch = git(main, ['symbolic-ref', '--quiet', '--short', 'HEAD']).out;
  const tries = branch ? [`origin/${branch}`, 'origin/HEAD'] : ['origin/HEAD', 'origin/main'];
  for (const r of tries) { const s = sha(`refs/remotes/${r}`); if (s) return { ref: r, sha: s, fallback: null }; }
  const local = branch || 'HEAD';
  return { ref: local, sha: sha(local), fallback: `no origin ref for ${branch || 'the detached main checkout'}: measured against the local ${local}` };
}

function worktrees(main) {
  const out = [];
  let cur = null;
  for (const line of git(main, ['worktree', 'list', '--porcelain']).out.split('\n')) {
    if (line.startsWith('worktree ')) { cur = { path: line.slice(9), head: null, branch: null }; out.push(cur); } else if (cur && line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (cur && line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
  }
  return out;
}

/** Statuses after which a ticket's ship worktree no longer belongs to a live ship. */
const CLOSED = ['shipped', 'merged', 'dropped'];

/**
 * The ticket number of a ship worktree, or null (TCK-2000). A ticket ships from `<main folder>-tck-<n>-ship`
 * beside the main checkout or from `<main>/.claude/worktrees/tck-<n>-ship`, and its pre-push suites start test
 * servers there. The folder-name test below (`-tck-<n>$`) never matched them, so C10 called them stale.
 */
export function shipTicketOf(wtPath, main) {
  const w = path.resolve(wtPath);
  const m = path.resolve(main);
  const besideMain = /^(.*)-tck-(\d+)-ship$/i.exec(path.basename(w));
  if (besideMain && besideMain[1] === path.basename(m) && path.dirname(w) === path.dirname(m)) return Number(besideMain[2]);
  const inside = /^tck-(\d+)-ship$/i.exec(path.basename(w));
  if (inside && path.dirname(w) === path.join(m, '.claude', 'worktrees')) return Number(inside[1]);
  return null;
}

function ticketNumberOf(wt) {
  const m = /(?:^|[/-])tck-(\d+)(?:$|[^\d])/i.exec(wt.branch || '') || /-tck-(\d+)$/i.exec(path.basename(wt.path));
  return m ? Number(m[1]) : null;
}

/** The `claude agents --json` list, or null when it cannot be read: a dead session is never inferred from a failed read. */
export function loadAgents(file, run = runTool) {
  if (file) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const r = run('claude', ['agents', '--json'], { encoding: 'utf8', timeout: 20_000 });
  if (r.status !== 0 || r.error) return null;
  try { const v = JSON.parse(r.stdout); return Array.isArray(v) ? v : null; } catch { return null; }
}

function sidecar(sid) {
  try { return JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'loop-supervisor', `${sid}.json`), 'utf8')); } catch { return null; }
}

// The worktree that holds a path, or null. The longest matching worktree path wins.
function worktreeOf(dir, wts) {
  if (!dir) return null;
  const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
  const d = real(dir);
  return wts.filter((w) => d === real(w.path) || d.startsWith(real(w.path) + path.sep)).sort((a, b) => b.path.length - a.path.length)[0] || null;
}

// Ticket -> worktree, in order: the bound session (agents cwd, then the loop registry's cwd), the
// worktree naming (branch tck-<n>, folder -tck-<n>), then the ticket's own worktree field. A session
// started in the main checkout says nothing about where the work is, so the main checkout is used
// only when nothing else matches.
function mapTicket(t, wts, main, agentsBySid, kind = 'md-manager') {
  const n = Number(String(t.key).replace(/^TCK-/i, ''));
  const tries = [];
  const sid = t.bound_session_id;
  const agent = sid ? agentsBySid.get(sid) : null;
  if (agent) tries.push(['session', worktreeOf(agent.cwd, wts)]);
  if (sid) { const sc = sidecar(sid); if (sc) tries.push(['loop-registry', worktreeOf(sc.cwd, wts)]); }
  if (kind === 'study') {
    // TCK-1907: a study worktree is named for the ticket's Jira key (branch study/<KEY>-<slug>, folder <main>-<KEY>).
    const named = (k) => (k ? wts.find((w) => worktreeJiraKey(w, main) === k) || null : null);
    tries.push(['jira', named(primaryJiraKey(t)) || jiraKeysOf(t).map(named).find(Boolean) || null]);
  } else tries.push(['name', wts.find((w) => ticketNumberOf(w) === n) || null]);
  if (t.worktree) tries.push(['ticket-field', worktreeOf(t.worktree, wts)]);
  const isMain = (w) => w && path.resolve(w.path) === path.resolve(main);
  const hit = tries.find(([, w]) => w && !isMain(w)) || tries.find(([, w]) => w);
  return { worktree: hit ? hit[1] : null, mapBy: hit ? hit[0] : null, session: agent || null, sessionId: sid || null };
}

// Whether a worktree's submodule changed only by untracked content that is all node_modules (TCK-2000).
// coord-start.mjs links md-manager-mcp-server/node_modules in every worktree, and the package's
// .gitignore said `node_modules/`, which matches a folder but not a link: so every ticket looked like
// an MCP change (false C2 and C7 rows). A commit, a tracked edit or any other untracked file still counts.
function onlyNodeModulesLink(wtPath, sub) {
  const line = git(wtPath, ['status', '--porcelain=v2', '--', sub]).out.split('\n').find((l) => l.startsWith('1 ') && l.endsWith(` ${sub}`));
  if (!line) return false;
  const [, xy, field] = line.split(' ');
  if (xy !== '.M' || field !== 'S..U') return false;
  const others = lines(git(path.join(wtPath, sub), ['ls-files', '--others', '--exclude-standard']).out);
  return others.length > 0 && others.every((f) => f === 'node_modules' || f.startsWith('node_modules/'));
}

function changedFiles(wt, base) {
  const committed = base ? lines(git(wt.path, ['diff', '--name-only', `${base}`, 'HEAD']).out) : [];
  // The raw output: "XY path" starts with a space when only the worktree changed, and a trim
  // would cut it off the first line.
  const raw = git(wt.path, ['status', '--porcelain=v1', '-uall']).raw.split('\n').filter(Boolean)
    .filter((l) => !(l.slice(3) === MCP_DIR && onlyNodeModulesLink(wt.path, MCP_DIR)));
  const uncommitted = raw.map((l) => l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop());
  return { committed: committed.filter(keep), uncommitted: uncommitted.filter(keep), statusLines: raw };
}

function tablesIn(file) {
  try {
    const sql = fs.readFileSync(file, 'utf8');
    const out = new Set();
    for (const m of sql.matchAll(/\b(?:CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?|ALTER\s+TABLE(?:\s+IF\s+EXISTS)?(?:\s+ONLY)?)\s+(?:public\.)?"?([a-z_][a-z0-9_]*)"?/gi)) out.add(m[1].toLowerCase());
    return [...out];
  } catch { return []; }
}

function mcpVersion(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, MCP_DIR, 'package.json'), 'utf8')).version || null; } catch { return null; }
}

const verCmp = (a, b) => {
  const pa = String(a).split('.').map(Number); const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
};

function npmLatest(given) {
  if (given) return given;
  // TCK-1907: npm is a .cmd shim on Windows: runTool starts it through the shell, with these fixed arguments.
  const r = runTool('npm', ['view', MCP_PACKAGE, 'version'], { encoding: 'utf8', timeout: 20_000 });
  return r.status === 0 ? r.stdout.trim() : null;
}

function newestMtime(dir) {
  let newest = 0;
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else { try { newest = Math.max(newest, fs.statSync(p).mtimeMs); } catch { /* gone */ } }
    }
  };
  walk(dir);
  return newest;
}

// Conflicting paths of a two-branch merge, computed in a throwaway object directory.
function mergeConflicts(main, a, b) {
  const objects = git(main, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']).out;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-scan-objects-'));
  try {
    const r = git(main, ['merge-tree', '--write-tree', '--name-only', '--no-messages', a, b], { GIT_OBJECT_DIRECTORY: tmp, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects });
    if (r.code === 0) return [];
    if (r.code === 1) return lines(r.out).slice(1).filter(keep);
    return null;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/**
 * The node, tsx and vite processes that listen on a port, with their folder. TCK-1907: on Windows the ports and
 * the command lines come from PowerShell, and the folder is unknown (null): another process's folder cannot be read.
 */
export function listeners(run = spawnSync, platform = process.platform) {
  if (isWindows(platform)) {
    const ports = loadWinPorts(run);
    const procs = loadWinProcesses(run);
    if (!ports || !procs) return [];
    return [...ports.entries()]
      .map(([pid, list]) => ({ pid, command: (procs.get(pid) || {}).command || '', ports: list, cwd: null }))
      .filter((l) => /node|tsx|vite/i.test(l.command));
  }
  const r = run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn'], { encoding: 'utf8', timeout: 10_000 });
  const out = [];
  let cur = null;
  for (const line of (r.stdout || '').split('\n')) {
    if (line.startsWith('p')) { cur = { pid: Number(line.slice(1)), command: '', ports: [] }; out.push(cur); } else if (cur && line.startsWith('c')) cur.command = line.slice(1);
    else if (cur && line.startsWith('n')) { const m = /:(\d+)$/.exec(line); if (m && !cur.ports.includes(Number(m[1]))) cur.ports.push(Number(m[1])); }
  }
  for (const l of out) {
    const c = run('lsof', ['-a', '-p', String(l.pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 5_000 });
    l.cwd = ((c.stdout || '').split('\n').find((x) => x.startsWith('n')) || '').slice(1) || null;
  }
  return out.filter((l) => /node|tsx|vite/i.test(l.command));
}

/** The newest plan file a session's transcript names (Claude Code writes plans to ~/.claude/plans/<name>.md), or null. */
function planFromTranscript(sid) {
  if (!sid || !/^[A-Za-z0-9-]{8,64}$/.test(sid)) return null;
  const cfg = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const root = path.join(cfg, 'projects');
  // A plan path as Claude Code writes it: under the config folder, absolute, or as ~/.claude/plans/.
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const homeForm = path.resolve(cfg) === path.join(os.homedir(), '.claude') ? '|~\\/\\.claude' : '';
  const planRe = new RegExp(`(?:${esc(path.resolve(cfg))}${homeForm})\\/plans\\/[A-Za-z0-9._-]+\\.md`, 'g');
  let file = null;
  try {
    for (const d of fs.readdirSync(root)) {
      const f = path.join(root, d, `${sid}.jsonl`);
      if (fs.existsSync(f)) { file = f; break; }
    }
  } catch { return null; }
  if (!file) return null;
  try {
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r');
    const len = Math.min(size, TRANSCRIPT_TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    const hits = buf.toString('utf8').match(planRe);
    if (!hits) return null;
    const last = hits[hits.length - 1].replace(/^~/, os.homedir());
    return fs.existsSync(last) ? last : null;
  } catch { return null; }
}

/**
 * The repository files a plan names: the backticked paths under its "Critical files" heading, or,
 * when it has no such heading, every backticked path in it. A path here has a folder and a file
 * name (`src/x.ts`, `scripts/phase77.sql`); a trailing slash names a folder.
 */
export function planFiles(markdown) {
  const text = String(markdown || '');
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^#{1,6}\s.*critical files/i.test(l));
  let section = text;
  if (start >= 0) {
    const level = lines[start].match(/^#+/)[0].length;
    const end = lines.findIndex((l, i) => i > start && /^#{1,6}\s/.test(l) && l.match(/^#+/)[0].length <= level);
    section = lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
  }
  const out = new Set();
  for (const m of section.matchAll(/`([^`\s]+)`/g)) {
    const t = m[1].replace(/^\.\//, '').replace(/[:#].*$/, '');
    // A relative path with a folder: the first segment cannot be empty (an absolute path) or start with ~.
    if (/^[A-Za-z0-9._@-]+(\/[A-Za-z0-9._@-]+)*\/?$/.test(t) && t.includes('/')) out.add(t);
  }
  return [...out];
}

/** Whether a changed file is one a plan names: the same path, or inside a folder the plan names. */
const namedBy = (planned, file) => planned.some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p));

// ── C17: a stopped loop whose card the owner answered (TCK-1983) ────────────

// ── C7: a publish the ticket's own Ship question already asks for (TCK-2000) ────────

/** The open requests and the sessions the Chief or the watcher saved (`{"requests": [...], "sessions": [...]}`, as
 *  coord_requests and coord_sessions answer); null when no file is named or it does not parse. */
export function readRequests(file) {
  if (typeof file !== 'string') return null;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? { requests: Array.isArray(j.requests) ? j.requests : [], sessions: Array.isArray(j.sessions) ? j.sessions : [] } : null;
  } catch { return null; }
}

/**
 * Whether a ticket's session holds an open Ship question: an open request of the ticket with a question headed Ship,
 * or a live session of the ticket waiting at a dialog whose first question is headed Ship (its wait reads "Ship: …").
 * That question already asks the owner for the publish, so a second card for it only repeats it (decision 335).
 */
export function shipQuestionOpen(key, input) {
  if (!input) return false;
  const isShip = (h) => typeof h === 'string' && h.trim().toLowerCase() === 'ship';
  const asked = (input.requests || []).some((r) => r && r.status === 'open' && r.kind === 'question' && r.ticket === key
    && Array.isArray(r.questions) && r.questions.some((q) => q && isShip(q.header)));
  return asked || (input.sessions || []).some((s) => s && s.ticket === key && s.state !== 'gone' && s.waiting
    && s.waiting.kind === 'question' && /^ship:/i.test(String(s.waiting.detail || '').trim()));
}

/** The answered decisions the Chief saved (`{"decisions": [...]}` or a list); null when no file is named or it does not parse. */
export function readDecisions(file) {
  if (typeof file !== 'string') return null;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(j) ? j : j && Array.isArray(j.decisions) ? j.decisions : null;
  } catch { return null; }
}

/** When a session's ticket hook last read its inbox, in ms: `inboxAt` in the hook's own file (coordFile in noesis-ticket-session.mjs); 0 when it never did. */
export function inboxReadAt(sid, dir = process.env.COORD_STATE_DIR || path.join(os.homedir(), '.claude', 'coord-inbox')) {
  try {
    const st = JSON.parse(fs.readFileSync(path.join(dir, `${String(sid).replace(/[^A-Za-z0-9_-]/g, '')}.json`), 'utf8'));
    return st && Number.isFinite(st.inboxAt) ? st.inboxAt : 0;
  } catch { return 0; }
}

const ANSWER_RE = /^[A-D]$/;

/**
 * The newest answered card of a stopped session that it has not read: recorded by that session or for its ticket,
 * and answered after its ticket hook last read its inbox. A decision in the file counts when it has an answer
 * letter and a time, and no status other than answered. null when there is none.
 */
export function unreadAnswer(t, decisions, readAt) {
  let best = null;
  for (const d of Array.isArray(decisions) ? decisions : []) {
    if (!d || typeof d !== 'object' || !Number.isSafeInteger(d.id) || d.id < 1) continue;
    if (d.status !== undefined && d.status !== 'answered') continue;
    if (d.session_id !== t.sessionId && d.ticket !== t.key) continue;
    const at = Date.parse(d.answered_at);
    if (typeof d.answer !== 'string' || !ANSWER_RE.test(d.answer) || !Number.isFinite(at) || at <= readAt) continue;
    if (!best || at > best.at) best = { d, at };
  }
  if (!best) return null;
  const { d, at } = best;
  const card = d.card && typeof d.card === 'object' ? d.card : {};
  const option = Array.isArray(card.options) ? card.options['ABCD'.indexOf(d.answer)] : null;
  return {
    id: d.id,
    answer: d.answer,
    label: clean(d.label ?? (option && option.label) ?? '', 120) || null,
    question: clean(d.question ?? card.question ?? '', 160) || null,
    answered_at: new Date(at).toISOString(),
  };
}

// ── Dead sessions (TCK-2000) ─────────────────────────────────────────────────

const SID_RE = /^[A-Za-z0-9-]{8,64}$/;
/** Where the sessions the last scan missed are saved: '' (COORD_ABSENT_FILE) saves nothing. */
export const absentFile = () => (process.env.COORD_ABSENT_FILE !== undefined ? process.env.COORD_ABSENT_FILE : path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'coord', 'absent-sessions.json'));

/** The sessions the last scan missed: {<session id>: {since, scans}}; an unreadable file is none. */
export function readAbsent(file = absentFile()) {
  if (!file) return {};
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && v.sessions && typeof v.sessions === 'object' && !Array.isArray(v.sessions) ? v.sessions : {};
  } catch { return {}; }
}

/** Saves the sessions this scan missed (a whole-file write through a temporary file, so a reader never sees half of it). */
export function saveAbsent(sessions, file = absentFile(), now = Date.now()) {
  if (!file || !sessions) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ savedAt: new Date(now).toISOString(), sessions }));
  fs.renameSync(tmp, file);
  return true;
}

/**
 * The server's session rows that are dead on this computer (see the header). Returns them (`rows`) and the list of
 * missing sessions to save, which is null (save nothing) when the session list was not read, and empty when
 * `claude agents` could not be read, so a failed read never counts toward "two scans in a row".
 */
export function deadSessions({ sessions, agents, prev = {}, now = Date.now(), host = os.hostname(), hasTranscript = (sid) => Boolean(transcriptFile(sid)) }) {
  if (!Array.isArray(sessions)) return { rows: [], absent: null };
  if (!Array.isArray(agents)) return { rows: [], absent: {} };
  const listed = new Set(agents.map((a) => a && a.sessionId).filter(Boolean));
  const here = String(host).slice(0, 100);
  const rows = [];
  const absent = {};
  for (const s of sessions) {
    const sid = s && s.session_id;
    if (typeof sid !== 'string' || !SID_RE.test(sid) || s.state === 'gone' || listed.has(sid)) continue;
    const mine = (typeof s.machine === 'string' && s.machine !== '' && s.machine === here) || hasTranscript(sid);
    if (!mine) continue;
    const before = prev && prev[sid] && typeof prev[sid] === 'object' ? prev[sid] : null;
    const scans = before && Number.isSafeInteger(before.scans) && before.scans > 0 ? before.scans + 1 : 1;
    const since = before && typeof before.since === 'string' && !Number.isNaN(Date.parse(before.since)) ? before.since : new Date(now).toISOString();
    absent[sid] = { since, scans };
    const age = typeof s.age_seconds === 'number' ? s.age_seconds : Number.NaN;
    if (scans < 2 || !Number.isFinite(age) || age < DEAD_AFTER_S) continue;
    const ticket = cleanKey(s.ticket);
    const name = clean(s.name || sid.slice(0, 8), 60);
    rows.push({
      sessionId: sid, name, ticket, state: clean(s.state, 20), machine: clean(s.machine || '', 100) || null, ageSeconds: Math.floor(age), missingSince: since, scans,
      detail: clean(`${name}${ticket ? ` · ${ticket}` : ''}: no Claude Code process runs it on this computer (missing since ${since}), and its last report is ${Math.floor(age / 60)} min old: mark it gone`, 400),
    });
  }
  return { rows, absent };
}

// ── C20: can a session close? ────────────────────────────────────────────────

// The server refuses a whole report when one string holds a control or invisible character
// (UNSAFE_TEXT_RE in src/shared/coordination/card.ts), and checks the evidence's size
// (EVIDENCE_LIMITS in src/shared/coordination/inbox.ts). These are copies of both.
const UNSAFE_ALL_RE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
export const EVIDENCE_LIMITS = { depth: 6, nodes: 500, chars: 8000 };
const CONFLICT_KEY_RE = /^[A-Za-z0-9._:/@-]{1,100}$/;
const TICKET_KEY_RE = /^TCK-\d{1,9}$/;
const TABS_MAX = 30;

/** A string the server takes: line breaks become spaces, invisible characters go, at most n characters (cut by code point, never inside a pair). */
export function clean(value, n) {
  const chars = Array.from(String(value ?? '').replace(/[\r\n\t\u2028\u2029]+/g, ' ').replace(UNSAFE_ALL_RE, '').trim());
  return chars.length > n ? `${chars.slice(0, n - 1).join('')}…` : chars.join('');
}
const cleanKey = (k) => (typeof k === 'string' && TICKET_KEY_RE.test(k) ? k : null);

/** The size of a value as the server counts it: its depth and its number of values. */
export function evidenceSize(value) {
  let nodes = 0;
  let depth = 0;
  const walk = (v, d) => {
    nodes++;
    depth = Math.max(depth, d);
    if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x, d + 1);
  };
  walk(value, 1);
  return { nodes, depth, chars: JSON.stringify(value).length };
}

/** A tab's address without its query: host, port and the start of its path. */
function tabPlace(url) {
  try { const u = new URL(url); return clean(`${u.host}${u.pathname === '/' ? '' : u.pathname}`, 60); } catch { return ''; }
}

/**
 * The C20 rows of a saved close check: one per session and one for the loop tabs no session owns.
 * Pure: the same saved check and time give the same rows.
 */
export function closeRows(saved, now = Date.now()) {
  if (!saved || typeof saved !== 'object' || !Array.isArray(saved.sessions)) return [];
  const at = Date.parse(saved.checkedAt);
  if (!Number.isFinite(at) || now - at > CLOSE_CHECK_MAX_MIN * 60_000 || at - now > 5 * 60_000) return [];
  const checkedAt = new Date(at).toISOString();
  const afterClose = (Array.isArray(saved.followUps) ? saved.followUps : []).slice(0, 5).map((f) => clean(f && f.text, 160)).filter(Boolean);
  const rows = [];
  const sessions = saved.sessions.filter((x) => x && typeof x.sessionId === 'string' && CONFLICT_KEY_RE.test(x.sessionId))
    .sort((x, y) => String(x.name || x.sessionId).localeCompare(String(y.name || y.sessionId)) || x.sessionId.localeCompare(y.sessionId));
  for (const x of sessions.slice(0, 60)) {
    const verdict = ['yes', 'no', 'maybe'].includes(x.verdict) ? x.verdict : 'no';
    const key = x.ticket ? cleanKey(x.ticket.key) : null;
    const status = x.ticket && typeof x.ticket.status === 'string' ? clean(x.ticket.status, 30) : null;
    const reasons = (Array.isArray(x.reasons) ? x.reasons : []).map((r) => ({ code: clean(r && r.code, 30), fixer: ['chief', 'session', 'owner'].includes(r && r.fixer) ? r.fixer : 'owner', text: clean(r && r.text, 160) }));
    const notes = (Array.isArray(x.followUps) ? x.followUps : []).slice(0, 3).map((f) => clean(f && f.text, 160)).filter(Boolean);
    const name = x.name ? clean(x.name, 60) : null;
    const who = `${name || x.sessionId.slice(0, 8)} · ${key ? `${key} ${status || 'unknown'}` : 'no ticket'}`;
    const first = reasons[0];
    rows.push({
      kind: 'C20', severity: 'low', a: x.sessionId, b: '',
      detail: clean(`${who}: can close: ${verdict}${first ? ` (${reasons.length} reason${reasons.length === 1 ? '' : 's'}; ${first.text})` : ''}`, 400),
      evidence: {
        verdict, name, folder: x.folder ? clean(x.folder, 80) : null, ticket: key, status, state: x.state ? clean(x.state, 20) : null,
        reasons: reasons.slice(0, 8), more: Math.max(0, reasons.length - 8), notes, afterClose,
        answer: x.answer && ['yes', 'no'].includes(x.answer.verdict) ? { verdict: x.answer.verdict, at: clean(x.answer.at, 40), stale: Boolean(x.answer.stale) } : null,
        askedAt: x.askedAt ? clean(x.askedAt, 40) : null,
        askable: x.askable === true, self: x.self === true, checkedAt,
      },
    });
  }
  // The loop tabs no checked session owns (a session's own tabs are a reason in its row). The row is posted on
  // every check, so the Chief view can tell "no check yet" from "no tab left" and from "could not read the tabs".
  const tabs = saved.tabs && Array.isArray(saved.tabs.loop) ? saved.tabs : null;
  if (!tabs) {
    rows.push({ kind: 'C20', severity: 'low', a: 'chrome-tabs', b: '', detail: 'the close check could not read the Chrome tabs: none is listed, and none is closed', evidence: { unreadable: true, tabs: [], more: 0, sureOrphans: [], otherLocal: 0, nonLocal: 0, checkedAt } });
  } else {
    const unowned = new Set(Array.isArray(tabs.unowned) ? tabs.unowned : []);
    const list = tabs.loop.filter((t) => t && Number.isSafeInteger(t.id) && unowned.has(t.id)).sort((x, y) => x.id - y.id);
    const orphans = list.filter((t) => t.sureOrphan === true && t.active !== true).map((t) => t.id);
    const shown = list.slice(0, TABS_MAX).map((t) => ({ id: t.id, ticket: cleanKey(t.ticket), status: t.status ? clean(t.status, 30) : null, label: clean(t.label, 30), sureOrphan: t.sureOrphan === true && t.active !== true, place: tabPlace(t.url), title: clean(t.title, 40) }));
    const evidence = { tabs: shown, more: list.length - shown.length, sureOrphans: orphans.slice(0, 100), otherLocal: Number.isSafeInteger(tabs.otherLocal) ? tabs.otherLocal : 0, nonLocal: Number.isSafeInteger(tabs.nonLocal) ? tabs.nonLocal : 0, checkedAt };
    // Stay inside the server's limits: drop listed tabs from the end (they are still counted in more).
    while (evidence.tabs.length && (JSON.stringify(evidence).length > EVIDENCE_LIMITS.chars - 200 || evidenceSize(evidence).nodes > EVIDENCE_LIMITS.nodes - 20)) { evidence.tabs.pop(); evidence.more++; }
    const what = list.length ? `${list.length} loop tab${list.length === 1 ? '' : 's'} in Chrome that no session owns, ${orphans.length} of them sure orphans` : 'no loop tab in Chrome is left without a session';
    rows.push({ kind: 'C20', severity: 'low', a: 'chrome-tabs', b: '', detail: clean(`${what}; other tabs: ${evidence.otherLocal} local, ${evidence.nonLocal} not local (not listed)`, 400), evidence });
  }
  return rows;
}

export function scan({ repo, board, agents, npm: npmOf, plans = {}, withProcesses = true, listen = listeners, hot = (main) => hotLook({ repo: main }), closeCheck = null, decisions = null, inboxRead = inboxReadAt, now = Date.now(), base: baseGiven = null, requests = null, absent = {}, host = os.hostname(), hasTranscript, space = null, profiles = null, pcId = null }) {
  const main = mainCheckout(repo);
  if (!main) throw new Error(`not a git repository: ${repo}`);
  const wts = worktrees(main);
  const agentsBySid = new Map((Array.isArray(agents) ? agents : []).filter((a) => a.sessionId).map((a) => [a.sessionId, a]));
  const allRows = Array.isArray(board) ? board : board.issues || [];
  // TCK-1907: --space scans one space's tickets, resolved against the spaces the board's rows name (the list route
  // gives each row its space_id and its space's name), in the server's order: a name, then "default", then an id. A
  // space no row names has no tickets here. The space's profile decides how tickets map and what they are measured
  // against; without --space, everything is as before.
  const spaceInfo = space === null || space === undefined ? null : resolveSpace(spacesOfBoard(allRows), space);
  const profile = profileFor(profiles || { hosts: {}, spaces: {} }, spaceInfo && !spaceInfo.error ? spaceInfo.name : space ?? undefined);
  const kind = kindIn(spaceInfo ? profile : { kind: null }, main);
  // npm holds md-manager's package: no other repository asks for it.
  const npm = typeof npmOf === 'function' ? (kind === 'md-manager' ? npmOf() : null) : npmOf;
  const baseInfo = baseRef(main, baseGiven, kind === 'plain');
  const mainRef = baseInfo.ref;
  const mainSha = baseInfo.sha || 'HEAD';
  // TCK-2065: a space may have a Chief on each PC. A ticket whose bound session runs on another PC (the server lists that
  // session with a machine id that is not this PC's, `pcId`, and this PC does not run it) is that PC's Chief's, so this
  // scan leaves it out: its C17 row would call the other PC's loop stopped. With no machine id on either side, it stays.
  const otherPc = new Set((requests && Array.isArray(requests.sessions) ? requests.sessions : [])
    .filter((x) => x && typeof x.session_id === 'string' && typeof x.machine_id === 'string' && x.machine_id && typeof pcId === 'string' && pcId && x.machine_id !== pcId)
    .map((x) => x.session_id));
  const issues = allRows.filter((t) => ACTIVE.includes(t.work_status)).filter((t) => !spaceInfo || (!spaceInfo.error && inSpace(t, spaceInfo)))
    .filter((t) => !(typeof t.bound_session_id === 'string' && otherPc.has(t.bound_session_id) && !agentsBySid.has(t.bound_session_id)));
  // A study ticket is measured against the base branch its Jira Fix version names (origin/<base>); one whose
  // base is unknown or not fetched is measured against the main ref, and its row says so.
  const baseOf = (t) => {
    if (kind !== 'study') return { ref: mainRef, sha: mainSha, note: null };
    const b = baseFor(profile, fixVersionsOf(t));
    if (b.error) return { ref: mainRef, sha: mainSha, note: `${b.error} (measured against ${mainRef})` };
    const s = git(main, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b.base}^{commit}`]);
    return s.ok && s.out ? { ref: `origin/${b.base}`, sha: s.out, note: null } : { ref: mainRef, sha: mainSha, note: `origin/${b.base} is not fetched (measured against ${mainRef})` };
  };
  // The phase files main holds: the base commit's, which the main checkout's disk may lag behind, and the disk's own.
  const basePhases = baseInfo.sha ? git(main, ['ls-tree', '--name-only', baseInfo.sha, 'scripts/']) : null;
  // A phase file that is only on the main checkout's disk (untracked, or not pushed yet) still takes its number.
  const diskPhases = fs.existsSync(path.join(main, 'scripts')) ? fs.readdirSync(path.join(main, 'scripts')).map((f) => `scripts/${f}`).filter((f) => PHASE_RE.test(f)) : [];
  const mainPhases = [...new Set([...(basePhases && basePhases.ok ? lines(basePhases.out).filter((f) => PHASE_RE.test(f)) : []), ...diskPhases])];
  const mainVersion = mcpVersion(main);
  const distFile = path.join(main, MCP_DIR, 'dist', 'index.js');
  const dist = fs.existsSync(distFile) ? { builtAt: fs.statSync(distFile).mtimeMs, newestSource: newestMtime(path.join(main, MCP_DIR, 'src')) } : null;

  const tickets = issues.map((t) => {
    const m = mapTicket(t, wts, main, agentsBySid, kind);
    const tb = baseOf(t);
    const atMain = Boolean(m.worktree) && path.resolve(m.worktree.path) === path.resolve(main);
    const own = m.worktree && !atMain ? m.worktree : null;
    const row = { key: t.key, status: t.work_status, sessionId: m.sessionId, sessionState: m.session ? (m.session.status || m.session.state || null) : (m.sessionId ? 'not running' : null), waitingFor: m.session ? m.session.waitingFor || null : null, worktree: own ? own.path : null, branch: own ? own.branch : null, mapBy: own ? m.mapBy : null, note: atMain ? 'its session runs in the main checkout; no worktree of its own was found' : own ? null : 'no worktree found', baseRef: tb.ref, baseSha: tb.sha, baseNote: tb.note };
    if (!own) return { ...row, files: [], committed: [], uncommitted: [], phases: [], tables: [], mcp: null, mcpCheckout: null, behind: null, mainMovedOn: [], mainConflicts: [] };
    m.worktree = own;
    const base = git(m.worktree.path, ['merge-base', 'HEAD', tb.sha]).out || null;
    const f = changedFiles(m.worktree, base);
    const files = [...new Set([...f.committed, ...f.uncommitted])];
    const phases = files.filter((x) => PHASE_RE.test(x) && !mainPhases.includes(x));
    const tables = [...new Set(phases.flatMap((p) => tablesIn(path.join(m.worktree.path, p))))];
    const mcpTouched = files.some((x) => x === MCP_DIR || x.startsWith(`${MCP_DIR}/`)) || f.statusLines.some((l) => l.slice(3) === MCP_DIR);
    const behind = Number(git(m.worktree.path, ['rev-list', '--count', `HEAD..${tb.sha}`]).out) || 0;
    const mainMovedOn = base ? lines(git(main, ['diff', '--name-only', base, tb.sha]).out).filter((x) => files.includes(x)) : [];
    // The merge this ticket faces when it ships: its committed branch into main as it is now.
    const mainConflicts = behind && m.worktree.branch ? (mergeConflicts(main, tb.sha, m.worktree.branch) || []) : [];
    const checkout = mcpVersion(m.worktree.path);
    return { ...row, base, files, committed: f.committed, uncommitted: f.uncommitted, phases, tables, mcp: mcpTouched ? { version: checkout } : null, mcpCheckout: checkout, behind, mainMovedOn, mainConflicts, lockfile: files.includes('package-lock.json') };
  });

  const conflicts = [];
  const add = (kind, severity, a, b, detail, evidence) => {
    [a, b] = orderPair(a, b);
    conflicts.push({ kind, severity, a, b, detail, evidence });
  };
  const same = (x, y) => x.worktree && y.worktree && path.resolve(x.worktree) === path.resolve(y.worktree);
  // When tickets share a worktree, one ticket stands for it in the pairwise checks: the one whose
  // live session works there, else the first on the board. C13 reports the sharing itself.
  const RANK = { session: 0, 'loop-registry': 1, name: 2, jira: 2, 'ticket-field': 3 };
  const primary = new Set();
  for (const t of [...tickets].sort((x, y) => (RANK[x.mapBy] ?? 9) - (RANK[y.mapBy] ?? 9))) {
    if (t.worktree && !tickets.some((o) => primary.has(o.key) && same(o, t))) primary.add(t.key);
  }
  const lead = tickets.filter((t) => primary.has(t.key));

  // C13: two active tickets in one worktree.
  for (let i = 0; i < tickets.length; i++) for (let j = i + 1; j < tickets.length; j++) {
    if (same(tickets[i], tickets[j])) add('C13', 'high', tickets[i].key, tickets[j].key, `both tickets work in ${tickets[i].worktree}`, { mapBy: [tickets[i].mapBy, tickets[j].mapBy] });
  }
  // C4: one phase number, two files.
  const byNumber = new Map();
  for (const p of mainPhases) { const k = PHASE_RE.exec(p)[1]; (byNumber.get(k) || byNumber.set(k, []).get(k)).push({ owner: 'main', file: p }); }
  for (const t of lead) {
    for (const p of t.phases) { const k = PHASE_RE.exec(p)[1]; (byNumber.get(k) || byNumber.set(k, []).get(k)).push({ owner: t.key, file: p, state: t.committed.includes(p) ? 'committed' : 'uncommitted' }); }
  }
  const used = [...byNumber.keys()].map(Number).filter((x) => Number.isInteger(x));
  const mainMax = Math.max(0, ...used);
  for (const [k, owners] of byNumber) {
    const ticketOwners = owners.filter((o) => o.owner !== 'main');
    if (owners.length < 2 || !ticketOwners.length) continue;
    for (let i = 0; i < owners.length; i++) for (let j = i + 1; j < owners.length; j++) {
      if (owners[i].owner === 'main' && owners[j].owner === 'main') continue;
      const where = (o) => `${o.file}${o.owner === 'main' ? ' on main' : ` (${o.owner}, ${o.state})`}`;
      add('C4', 'medium', owners[i].owner, owners[j].owner, `phase${k} is used by ${where(owners[i])} and ${where(owners[j])}; the next free number is phase${mainMax + 1}`, { files: [owners[i], owners[j]] });
    }
  }
  // C5: one table, two tickets.
  const byTable = new Map();
  for (const t of lead) for (const tb of t.tables) (byTable.get(tb) || byTable.set(tb, []).get(tb)).push(t);
  for (const [tb, ts] of byTable) for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) {
    if (!same(ts[i], ts[j])) add('C5', 'high', ts[i].key, ts[j].key, `both tickets create or alter table ${tb}`, { table: tb });
  }
  // C2 and C3: files that two tickets both change; committed conflicts from merge-tree.
  for (let i = 0; i < lead.length; i++) for (let j = i + 1; j < lead.length; j++) {
    const a = lead[i]; const b = lead[j];
    const both = a.files.filter((x) => b.files.includes(x));
    const risky = both.filter((x) => !lowRisk(x));
    const shared = both.filter(lowRisk);
    // A line-level merge of two branches is only meaningful when both start from the same main
    // commit. Otherwise it also reports main's own changes; those show as C16 per ticket.
    const textual = a.branch && b.branch && a.base && a.base === b.base ? mergeConflicts(main, a.branch, b.branch) : null;
    if (risky.length || (textual && textual.some((x) => !lowRisk(x)))) add('C2', 'high', a.key, b.key, `both change ${risky.length} file(s) outside the shared list${textual && textual.length ? `; a merge of the committed branches conflicts in ${textual.length} file(s)` : ''}`, { files: risky.slice(0, 20), mergeConflicts: textual });
    const locales = shared.filter((x) => /\/i18n\/locales\//.test(x)).length;
    if (shared.length) add('C3', 'low', a.key, b.key, `both change ${shared.length} shared file(s) (${locales} locale file(s)${shared.length > locales ? ' and registries' : ''}); the later ticket re-merges them at rebase`, { files: shared });
  }
  // C7: MCP changes and versions.
  const mcpTickets = lead.filter((t) => t.mcp);
  // Tickets that share one MCP version: the first keeps it, and each later one gets its own next
  // version, above npm, main and every ticket's version (number order, not text order).
  const taken = [npm, mainVersion, ...mcpTickets.map((t) => t.mcp.version)].filter(Boolean);
  const bump = () => {
    const top = [...taken].sort(verCmp).pop();
    const [ma, mi] = String(top).split('.').map(Number);
    const v = `${ma}.${(mi || 0) + 1}.0`;
    taken.push(v);
    return v;
  };
  const reassign = new Map();
  const byVersion = new Map();
  // Group by the same comparison the pair check uses (verCmp reads three numbers), so "2.13" and
  // "2.13.0", or two prereleases of 2.13.0, are one group and both get a decision.
  const vkey = (v) => { const parts = String(v).split(/[.-]/); return [0, 1, 2].map((i) => Number(parts[i]) || 0).join('.'); };
  for (const t of mcpTickets) if (t.mcp.version) { const k = vkey(t.mcp.version); (byVersion.get(k) || byVersion.set(k, []).get(k)).push(t); }
  for (const group of byVersion.values()) for (const t of group.slice(1)) reassign.set(t.key, bump());
  for (let i = 0; i < mcpTickets.length; i++) for (let j = i + 1; j < mcpTickets.length; j++) {
    const a = mcpTickets[i]; const b = mcpTickets[j];
    const va = a.mcp.version; const vb = b.mcp.version;
    if (va && vb && verCmp(va, vb) === 0) {
      const later = reassign.has(b.key) ? b : a;
      add('C7', 'high', a.key, b.key, `both change ${MCP_DIR} at the same version ${va}; only one can publish it, so ${later.key} takes ${reassign.get(later.key)}`, { versions: [va, vb], later: later.key, next: reassign.get(later.key) });
    } else add('C7', 'medium', a.key, b.key, `both change ${MCP_DIR} (${va || '?'} and ${vb || '?'}); their publishes must be ordered`, { versions: [va, vb] });
  }
  for (const t of lead) {
    if (!t.mcp && npm && t.mcpCheckout && verCmp(t.mcpCheckout, npm) < 0) add('C7', 'low', t.key, 'npm', `its ${MCP_DIR} checkout is at ${t.mcpCheckout}, below npm latest ${npm}; an MCP change made here starts from an old version`, { version: t.mcpCheckout, npm });
  }
  for (const t of mcpTickets) {
    if (npm && t.mcp.version && verCmp(t.mcp.version, npm) <= 0) add('C7', 'medium', t.key, 'npm', `its ${MCP_DIR} is at ${t.mcp.version}, which is not above npm latest ${npm}; it needs a new version before a publish`, { version: t.mcp.version, npm });
    else if (npm && t.mcp.version) add('C7', 'low', t.key, 'npm', `it changes ${MCP_DIR} at ${t.mcp.version} (npm latest ${npm}); its publish is an owner gate`, { version: t.mcp.version, npm });
  }
  // C16: base behind main, and the files main changed that the ticket also changes.
  for (const t of lead) {
    if (!t.behind) continue;
    const hard = t.mainConflicts.filter((x) => !lowRisk(x));
    const sev = hard.length ? 'high' : t.mainMovedOn.length ? 'medium' : 'low';
    add('C16', sev, t.key, 'main', `${t.behind} commit(s) behind ${t.baseRef || mainRef}${t.mainMovedOn.length ? `; main changed ${t.mainMovedOn.length} file(s) this ticket also changes` : ''}${t.mainConflicts.length ? `; merging it into main now conflicts in ${t.mainConflicts.length} file(s)` : ''}`, { behind: t.behind, files: t.mainMovedOn.slice(0, 20), mainConflicts: t.mainConflicts });
  }
  // C15: a ticket still being planned, whose plan names a file main changed after the plan was written
  // (the incident: "pull first, TCK-1881 is shipping and may affect you"). Its diff says nothing yet.
  for (const t of tickets) {
    if (!PLANNING.includes(t.status)) continue;
    const plan = plans[t.key] || planFromTranscript(t.sessionId);
    if (!plan || !fs.existsSync(plan)) continue;
    const planned = planFiles(fs.readFileSync(plan, 'utf8'));
    if (!planned.length) continue;
    const since = new Date(fs.statSync(plan).mtimeMs).toISOString();
    // Ships arrive as merges: walk main's first-parent line and diff each merge against main as it
    // was, so a merged branch counts by the date it reached main, not by its own commit dates.
    const shipped = [...new Set(lines(git(main, ['log', '--first-parent', '--diff-merges=first-parent', `--since=${since}`, '--name-only', '--format=', t.baseSha || mainSha]).out))];
    const hit = shipped.filter((f) => namedBy(planned, f));
    if (hit.length) add('C15', 'medium', t.key, 'main', `main changed ${hit.length} file(s) its plan names since the plan was written; re-read them before building`, { plan: path.basename(plan), since, files: hit.slice(0, 20) });
  }
  // C12: a lockfile change.
  for (const t of lead) if (t.lockfile) add('C12', 'low', t.key, 'all', 'it changes package-lock.json; after it ships, every other worktree needs npm install', {});
  // C8: the main checkout's MCP build is older than its source.
  if (dist && dist.newestSource > dist.builtAt) add('C8', 'medium', 'main', 'all', `${MCP_DIR}/dist is older than its src; sessions run old MCP tools until it is rebuilt and /mcp is run`, { builtAt: new Date(dist.builtAt).toISOString(), newestSource: new Date(dist.newestSource).toISOString() });
  // C17: a bound session that is waiting or gone.
  // A session that is idle or gone while its ticket is being built: its loop has stopped and waits
  // for "continue" (the stall the owner had to ping 7 times in one loop, 2026-11-05 to 07).
  const BUILDING = ['implementing', 'iterating'];
  for (const t of tickets) {
    if (!t.sessionId || !t.sessionState || t.sessionState === 'busy') continue;
    const stopped = BUILDING.includes(t.status) && (t.sessionState === 'idle' || t.sessionState === 'not running');
    // TCK-1983: the owner answered this stopped loop's card, and it has not read its inbox since. Only an idle
    // session that `claude agents` lists can be woken; one that is not running keeps the plain row.
    const answered = decisions && stopped && t.sessionState === 'idle' ? unreadAnswer(t, decisions, inboxRead(t.sessionId)) : null;
    if (answered) {
      const agent = agentsBySid.get(t.sessionId);
      add('C17', 'high', t.key, t.sessionId.slice(0, 8), `its session is idle while the ticket is ${t.status}, and the owner answered its card #${answered.id} (${answered.answer}) after it last read its inbox: wake it`, { state: t.sessionState, stopped, answered, name: agent && agent.name ? clean(agent.name, 60) : null });
      continue;
    }
    const detail = stopped ? `its session is ${t.sessionState} while the ticket is ${t.status}: its loop has stopped and needs "continue"` : `its session is ${t.sessionState}${t.waitingFor ? ` (${t.waitingFor})` : ''}`;
    add('C17', stopped || t.sessionState === 'not running' ? 'medium' : 'low', t.key, t.sessionId.slice(0, 8), detail, { state: t.sessionState, stopped });
  }

  // C1: one ship at a time. Every two tickets that wait to ship (one may already be deploying) share
  // the ship lane, and their order is the owner's. So is a ticket that two live sessions work on: both
  // could merge and push it (TCK-1886, 2026-11-06).
  const SHIPPING = ['ready_to_merge', 'deploying'];
  const ships = tickets.filter((t) => SHIPPING.includes(t.status));
  for (let i = 0; i < ships.length; i++) for (let j = i + 1; j < ships.length; j++) {
    const [x, y] = [ships[i], ships[j]];
    add('C1', 'high', x.key, y.key, `both wait to ship (${x.key} ${x.status}, ${y.key} ${y.status}); one ship at a time, each verified on production before the next`, { status: { [x.key]: x.status, [y.key]: y.status } });
  }
  const live = (Array.isArray(agents) ? agents : []).filter((a) => a.sessionId && a.cwd);
  for (const t of ships) {
    if (!t.worktree) continue;
    const here = [...new Set(live.filter((a) => { const w = worktreeOf(a.cwd, wts); return w && path.resolve(w.path) === path.resolve(t.worktree); }).map((a) => a.sessionId))].sort();
    if (here.length > 1) add('C1', 'high', t.key, 'sessions', `${here.length} live sessions work in its worktree, and only one may ship it`, { sessions: here, bound: t.sessionId });
  }
  // C6 and C7: what a ship carries that only the owner can do: a production schema apply (its new
  // migration files) and an npm publish (its MCP change).
  for (const t of tickets) {
    if (t.status !== 'ready_to_merge') continue;
    if (t.phases.length) add('C6', 'high', t.key, 'prod-schema', `it ships ${t.phases.map((p) => path.basename(p)).join(', ')}; production needs that schema first, and the apply is the owner's`, { phases: t.phases, tables: t.tables });
    if (t.mcp) add('C7', 'medium', t.key, 'npm-publish', `it changes the MCP package${t.mcp.version ? ` at version ${t.mcp.version}` : ''}; the npm publish is the owner's (npm login and 2FA)`, { publish: true, version: t.mcp.version || null, npmLatest: npm || null, ...(shipQuestionOpen(t.key, requests) ? { shipQuestion: true } : {}) });
  }

  // C10: local servers by worktree (observe only: a cleanup is never decided here).
  let processes = [];
  if (withProcesses) {
    // A ship worktree belongs to its ticket while that ticket is on the board and not closed (TCK-2000).
    const statusOf = new Map((Array.isArray(board) ? board : board.issues || []).map((t) => [String(t.key).toUpperCase(), t.work_status]));
    processes = listen().map((l) => {
      const wt = worktreeOf(l.cwd, wts);
      const owner = wt ? lead.find((t) => path.resolve(t.worktree) === path.resolve(wt.path)) : null;
      const shipN = wt && !owner ? shipTicketOf(wt.path, main) : null;
      const shipStatus = shipN ? statusOf.get(`TCK-${shipN}`) : undefined;
      const shipOwner = shipStatus && !CLOSED.includes(shipStatus) ? `TCK-${shipN}` : null;
      return { pid: l.pid, command: l.command, ports: l.ports, cwd: l.cwd, worktree: wt ? wt.path : null, ticket: owner ? owner.key : shipOwner, ship: Boolean(shipOwner), orphan: Boolean(wt) && !owner && !shipOwner && path.resolve(wt.path) !== path.resolve(main) };
    });
  }
  // C10: a server in a worktree no active ticket works in (a shipped or dead loop's backend). Listed for
  // the owner's cleanup review; a process of a live loop is never in this list.
  for (const p of processes) {
    if (p.orphan) add('C10', 'low', `pid-${p.pid}`, '', `${p.command} (pid ${p.pid}) listens on ${p.ports.join(', ')} in ${path.basename(p.worktree)}, where no active ticket works`, { pid: p.pid, ports: p.ports, worktree: p.worktree });
  }
  // C21 (TCK-1984): an orphaned process that keeps a CPU busy in a ticket worktree or a scratch folder. The rule
  // stops it (coord-hot.mjs stop reads every fact again first). A look that could not read a fact gives no row.
  let hotLookResult = null;
  if (withProcesses) {
    try { hotLookResult = hot(main); } catch (e) { hotLookResult = { error: `the look failed: ${clean(e && e.message, 200)}`, hot: [] }; }
    for (const h of (hotLookResult && Array.isArray(hotLookResult.hot) ? hotLookResult.hot : [])) {
      add('C21', 'high', `pid-${h.pid}`, '', clean(`${h.command} (pid ${h.pid}) uses ${h.pcpu}% CPU now and ${h.avg}% over its ${h.how}, parent PID 1, in ${h.kind === 'scratch' ? 'a Claude scratch folder' : `the ${h.ticket} worktree`}`, 400), { pid: h.pid, started: clean(h.started, 40), pcpu: h.pcpu, avg: h.avg, how: clean(h.how, 40), ageMin: h.ageMin, folder: clean(h.folder, 300), kind: h.kind, ticket: h.ticket || null, command: clean(h.command, 160) });
    }
  }
  // C20: one row per session from the saved close check, and one for the loop tabs no session owns.
  const c20 = closeRows(closeCheck, now);
  conflicts.push(...c20);
  // The dead sessions of this computer (TCK-2000): a list of their own, never a conflict row.
  const dead = deadSessions({ sessions: requests ? requests.sessions : null, agents, prev: absent, now, host, ...(hasTranscript ? { hasTranscript } : {}) });
  conflicts.sort((x, y) => SEVERITY[x.severity] - SEVERITY[y.severity] || x.kind.localeCompare(y.kind));
  const close = closeCheck ? { checkedAt: closeCheck.checkedAt || null, rows: c20.length } : null;
  const hotSummary = hotLookResult ? { checkedAt: hotLookResult.checkedAt || null, repo: hotLookResult.repo || null, error: hotLookResult.error || null, rows: (hotLookResult.hot || []).length } : null;
  // TCK-1907: a study or a plain space has none of md-manager's shared files, phases, schema, npm, MCP build, test database,
  // ports or lockfile, so those rules are off there.
  const kept = kind !== 'md-manager' ? conflicts.filter((c) => !MD_MANAGER_ONLY_KINDS.includes(c.kind)) : conflicts;
  return { generatedAt: new Date().toISOString(), space: spaceInfo && !spaceInfo.error ? spaceInfo.name : null, spaceNote: spaceInfo && spaceInfo.error ? `--space ${space}: no ticket of the board is in that space (${spaceInfo.error})` : null, kind, close, hot: hotSummary, dead: dead.rows, absent: dead.absent, main: { path: main, ref: mainRef, base: baseInfo.sha, baseNote: baseInfo.fallback, phases: mainPhases.length, nextPhase: mainMax + 1, mcpVersion: mainVersion, npmLatest: npm, distStale: Boolean(dist && dist.newestSource > dist.builtAt) }, tickets, conflicts: kept, processes };
}

function report(r) {
  const out = [];
  out.push(`coord-scan ${r.generatedAt} · main ${r.main.path} (measured against ${r.main.ref}${r.main.baseNote ? `: ${r.main.baseNote}` : ''}) · next free phase ${r.main.nextPhase} · MCP main ${r.main.mcpVersion || '?'}, npm ${r.main.npmLatest || '?'}${r.main.distStale ? ' · dist STALE' : ''}`);
  const held = r.tickets.filter((t) => t.phases.length).map((t) => `${t.phases.map((p) => /phase(\d+(?:\.\d+)?)/.exec(p)[1]).join('+')} ${t.key}`);
  if (held.length) out.push(`phase numbers held by active tickets: ${held.join(', ')}`);
  if (r.spaceNote) out.push(`NOTE: ${r.spaceNote}`);
  out.push('', 'Tickets:');
  for (const t of r.tickets) {
    out.push(`  ${t.key} ${t.status} · session ${t.sessionId ? `${t.sessionId.slice(0, 8)} ${t.sessionState || '?'}` : 'none'} · ${t.worktree ? `${path.basename(t.worktree)} (${t.branch || 'detached'}, by ${t.mapBy})` : t.note}${t.behind ? ` · ${t.behind} behind` : ''}`);
    if (t.worktree) out.push(`      ${t.committed.length} committed + ${t.uncommitted.length} uncommitted file(s)${t.phases.length ? ` · phases ${t.phases.map((p) => path.basename(p)).join(', ')}` : ''}${t.mcp ? ` · MCP changed, ${t.mcp.version || '?'}` : t.mcpCheckout ? ` · MCP checkout ${t.mcpCheckout}` : ''}`);
  }
  if (r.close) out.push(`close check ${r.close.checkedAt || '?'}: ${r.close.rows} C20 row(s)${r.close.rows ? '' : ` (none: older than ${CLOSE_CHECK_MAX_MIN} min, or no sessions)`}`);
  out.push('', r.conflicts.length ? 'Conflicts:' : 'Conflicts: none');
  for (const c of r.conflicts) out.push(`  [${c.severity}] ${c.kind} ${c.a} <-> ${c.b}: ${c.detail}`);
  if (r.hot) out.push('', r.hot.error ? `Hot orphans (C21): the check failed (${r.hot.error}), so none is listed` : `Hot orphans (C21): ${r.hot.rows}`);
  if (r.dead && r.dead.length) out.push('', `Dead sessions (mark them gone with coord-close.mjs gone --session <id>): ${r.dead.length}`, ...r.dead.map((d) => `  ${d.sessionId} ${d.detail}`));
  const orphans = r.processes.filter((p) => p.orphan);
  if (r.processes.length) out.push('', `Local servers: ${r.processes.length} (${orphans.length} in a worktree with no active ticket)`);
  for (const p of r.processes) out.push(`  pid ${p.pid} ${p.command} :${p.ports.join(',')} ${p.worktree ? path.basename(p.worktree) : p.cwd || '?'}${p.ticket ? ` (${p.ticket}${p.ship ? ', its ship worktree' : ''})` : p.orphan ? ' (no active ticket)' : ''}`);
  return out.join('\n');
}

// ── selftest ─────────────────────────────────────────────────────────────────

function selftest() {
  // TCK-2065: the CLI runs below ask this PC's id; a fixed one, so the self-test never reads or makes ~/.noesis-agent.
  if (!process.env.NOESIS_AGENT_ID) process.env.NOESIS_AGENT_ID = 'scan-selftest-pc';
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
  };
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coord-scan-test-')));
  const repo = path.join(root, 'repo');
  const sh = (cwd, ...args) => { const r = git(cwd, args); if (!r.ok) throw new Error(`git ${args.join(' ')}: ${r.err}`); return r.out; };
  const write = (dir, file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
  try {
    fs.mkdirSync(repo);
    sh(repo, 'init', '-q', '-b', 'main');
    write(repo, '.gitmodules', '[submodule "md-manager-mcp-server"]\n\tpath = md-manager-mcp-server\n\turl = ../mcp\n');
    sh(repo, 'config', 'user.email', 't@t'); sh(repo, 'config', 'user.name', 't'); sh(repo, 'config', 'commit.gpgsign', 'false');
    write(repo, 'scripts/phase75-main.sql', 'CREATE TABLE a (id int);\n');
    write(repo, 'src/frontend/src/i18n/locales/en.json', '{\n  "a": "A",\n  "z": "Z"\n}\n');
    write(repo, `${MCP_DIR}/package.json`, '{ "version": "2.12.0" }\n');
    write(repo, `${MCP_DIR}/src/a.ts`, 'export const a = 1;\n');
    write(repo, 'src/x.ts', 'export const x = 1;\n');
    sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'base');
    const wt = (n) => { const p = path.join(root, `repo-tck-${n}`); sh(repo, 'worktree', 'add', '-q', '-b', `loop/tck-${n}`, p, 'main'); return p; };
    const w1 = wt(1); const w2 = wt(2); const w3 = wt(3);
    // TCK-1: a committed phase75 (taken on main), a locale key, an MCP change at an old version.
    write(w1, 'scripts/phase75-one.sql', 'CREATE TABLE one (id int);\n');
    write(w1, 'src/frontend/src/i18n/locales/en.json', '{\n  "a": "A",\n  "one": "1",\n  "z": "Z"\n}\n');
    write(w1, `${MCP_DIR}/package.json`, '{ "version": "2.11.1" }\n');
    sh(w1, 'add', '-A'); sh(w1, 'commit', '-q', '-m', 'one');
    // TCK-2: a staged phase76 that creates table foo, an uncommitted locale change, a committed src/x.ts change, an MCP change.
    write(w2, 'src/x.ts', 'export const x = 2;\n'); write(w2, `${MCP_DIR}/src/a.ts`, 'export const a = 2;\n');
    sh(w2, 'add', '-A'); sh(w2, 'commit', '-q', '-m', 'two');
    write(w2, 'scripts/phase76-two.sql', 'CREATE TABLE IF NOT EXISTS foo (id int);\n'); sh(w2, 'add', 'scripts/phase76-two.sql');
    write(w2, 'src/frontend/src/i18n/locales/en.json', '{\n  "a": "A",\n  "two": "2",\n  "z": "Z"\n}\n');
    // TCK-3: an untracked phase76 that alters foo, a committed src/x.ts change that conflicts with TCK-2, and loop working memory.
    write(w3, 'src/x.ts', 'export const x = 3;\n'); sh(w3, 'add', '-A'); sh(w3, 'commit', '-q', '-m', 'three');
    write(w3, 'scripts/phase76-three.sql', 'ALTER TABLE foo ADD COLUMN b int;\n');
    write(w3, 'TCK-3-LOOP-STATE.md', 'state'); write(w3, 'loop-stack/x.log', 'log');
    // An unstaged change to a tracked file: its status line starts with a space.
    write(w3, 'src/frontend/src/i18n/locales/en.json', '{\n  "a": "A",\n  "three": "3",\n  "z": "Z"\n}\n');
    // Main moves on after the worktrees were cut: TCK-3 is behind, and main changed src/x.ts.
    write(repo, 'src/x.ts', 'export const x = 0;\n'); sh(repo, 'commit', '-q', '-am', 'main moves');
    // TCK-7 is cut after main moved and never touches src/x.ts. A merge of its branch with TCK-2's
    // would still conflict there, through main's own change: that is not a TCK-2/TCK-7 conflict.
    const w7 = wt(7); write(w7, 'src/seven.ts', 'export const s = 7;\n'); sh(w7, 'add', '-A'); sh(w7, 'commit', '-q', '-m', 'seven');
    const before = [w1, w2, w3, w7, repo].map((d) => git(d, ['status', '--porcelain=v1', '-uall']).out);
    // A tracked file whose date changed but whose content did not: a plain `git status` would now
    // rewrite that worktree's index. Hash every index before the scan.
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(w7, 'src', 'seven.ts'), later, later);
    fs.utimesSync(path.join(w1, 'scripts', 'phase75-one.sql'), later, later);
    const indexFile = (d) => git(d, ['rev-parse', '--path-format=absolute', '--git-path', 'index']).out;
    const hashOf = (f) => { try { return createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return null; } };
    const indexBefore = [w1, w2, w3, w7, repo].map((d) => hashOf(indexFile(d)));
    const objectsBefore = git(repo, ['count-objects', '-v']).out;
    const refsOf = () => git(repo, ['for-each-ref', '--format=%(refname) %(objectname)']).out;
    const refsBefore = refsOf();
    const board = { issues: [
      { key: 'TCK-1', work_status: 'implementing' }, { key: 'TCK-2', work_status: 'implementing' },
      { key: 'TCK-3', work_status: 'iterating' }, { key: 'TCK-4', work_status: 'implementing', bound_session_id: 'sid-4' },
      { key: 'TCK-5', work_status: 'shipped' }, { key: 'TCK-6', work_status: 'implementing', bound_session_id: 'sid-6' },
      { key: 'TCK-7', work_status: 'implementing' },
    ] };
    const agents = [{ sessionId: 'sid-4', cwd: path.join(w1, 'src'), status: 'waiting', waitingFor: 'input needed' }, { sessionId: 'sid-6', cwd: repo, status: 'busy' }];
    const r = scan({ repo: w2, board, agents, npm: '2.12.0', withProcesses: false });
    const kinds = (k) => r.conflicts.filter((c) => c.kind === k).map((c) => [c.a, c.b]);
    eq('main checkout is found from a worktree', r.main.path, repo);
    eq('only active tickets are scanned', r.tickets.map((t) => t.key), ['TCK-1', 'TCK-2', 'TCK-3', 'TCK-4', 'TCK-6', 'TCK-7']);
    eq('mapping: naming for TCK-1..3, the session for TCK-4, none for a session in the main checkout', r.tickets.map((t) => t.mapBy), ['name', 'name', 'name', 'session', null, 'name']);
    eq('branches from different main commits are not merged with each other', r.conflicts.some((c) => c.kind === 'C2' && (c.a === 'TCK-7' || c.b === 'TCK-7')), false);
    eq('a ticket cut from the newest main is not behind', r.tickets[5].behind, 0);
    eq('a session in the main checkout gets no worktree and a note', [r.tickets[4].worktree, /main checkout/.test(r.tickets[4].note)], [null, true]);
    eq('a ticket in the main checkout is in no pair', r.conflicts.some((c) => c.a === 'TCK-6' || c.b === 'TCK-6'), false);
    eq('a status line that starts with a space keeps its whole path', r.tickets[2].uncommitted.includes('src/frontend/src/i18n/locales/en.json'), true);
    eq('C13: TCK-4 works in TCK-1\'s worktree', kinds('C13'), [['TCK-1', 'TCK-4']]);
    eq('a shared worktree is scanned once, for the ticket whose session works there', r.tickets.filter((t) => t.worktree === w1).map((t) => t.key), ['TCK-1', 'TCK-4']);
    eq('C4: phase75 against main, phase76 staged against untracked', kinds('C4'), [['main', 'TCK-4'], ['TCK-2', 'TCK-3']]);
    eq('C4: the next free number counts every ticket, not only main', r.conflicts.find((c) => c.kind === 'C4').detail.includes('the next free number is phase77'), true);
    eq('C4: a staged file is named as uncommitted', r.conflicts.some((c) => c.kind === 'C4' && c.detail.includes('(TCK-2, uncommitted)')), true);
    eq('C5: table foo in TCK-2 and TCK-3', kinds('C5'), [['TCK-2', 'TCK-3']]);
    eq('C2: TCK-2 and TCK-3 both change src/x.ts and their merge conflicts', r.conflicts.filter((c) => c.kind === 'C2').map((c) => [c.a, c.b, c.evidence.files, c.evidence.mergeConflicts]), [['TCK-2', 'TCK-3', ['src/x.ts'], ['src/x.ts']]]);
    eq('C3: the locale file is shared, not a C2 conflict', kinds('C3'), [['TCK-2', 'TCK-3'], ['TCK-2', 'TCK-4'], ['TCK-3', 'TCK-4']]);
    eq('C3: the locale files are counted', r.conflicts.find((c) => c.kind === 'C3').detail.includes('1 locale file(s)'), true);
    eq('the report lists the phase numbers each ticket holds', /phase numbers held by active tickets: .*76 TCK-2/.test(report(r)), true);
    eq('C7: two MCP changes, and neither is above npm', kinds('C7'), [['TCK-2', 'TCK-4'], ['TCK-2', 'npm'], ['TCK-4', 'npm']]);
    eq('C7: the old version is named', r.conflicts.some((c) => c.kind === 'C7' && c.detail.includes('2.11.1')), true);
    eq('C7: different versions are medium', r.conflicts.filter((c) => c.kind === 'C7' && c.b !== 'npm').map((c) => c.severity), ['medium']);
    // TCK-2000 INC-6: loadAgents is null when `claude agents` fails; every user of the list treats null (or an odd value) as empty.
    for (const bad of [null, {}, 'oops']) {
      let rb = null;
      let threw = null;
      try { rb = scan({ repo: w2, board, agents: bad, npm: '2.12.0', withProcesses: false }); } catch (e) { threw = e.message; }
      const c17 = rb && rb.conflicts.find((c) => c.kind === 'C17' && c.a === 'TCK-4');
      eq(`agents ${JSON.stringify(bad)}: the scan runs, TCK-4's session reads as not running (C17 medium), and no C1 live-session row`,
        [threw, rb && rb.tickets.find((t) => t.key === 'TCK-4').sessionState, c17 && c17.severity, c17 && c17.evidence.state, rb && rb.conflicts.some((c) => c.kind === 'C1' && c.b === 'sessions')],
        [null, 'not running', 'medium', 'not running', false]);
    }
    eq('C17: a waiting session on an implementing ticket is low; an idle one is a stopped loop (medium)', [r.conflicts.find((c) => c.kind === 'C17').severity, (() => { const r2 = scan({ repo: w2, board, agents: [{ ...agents[0], status: 'idle', waitingFor: undefined }, agents[1]], npm: '2.12.0', withProcesses: false }); const c = r2.conflicts.find((x) => x.kind === 'C17'); return [c.severity, /loop has stopped/.test(c.detail)]; })()], ['low', ['medium', true]]);
    eq('C16: TCK-2 and TCK-3 conflict with main in src/x.ts (high); TCK-4 is only behind', r.conflicts.filter((c) => c.kind === 'C16').map((c) => [c.a, c.severity, c.evidence.mainConflicts]), [['TCK-2', 'high', ['src/x.ts']], ['TCK-3', 'high', ['src/x.ts']], ['TCK-4', 'low', []]]);
    eq('C17: a waiting session is reported', r.conflicts.filter((c) => c.kind === 'C17').map((c) => c.detail), ['its session is waiting (input needed)']);
    // C17 with --decisions (TCK-1983): the owner answered a stopped loop's card after it last read its inbox.
    {
      const idle = [{ sessionId: 'sid-4', cwd: path.join(w1, 'src'), status: 'idle', name: 'tck-4' }, agents[1]];
      const at = '2026-11-23T17:02:44.856Z';
      const readBefore = Date.parse('2026-11-23T13:17:00Z');
      const dec = (over = {}) => ({ id: 194, ticket: 'TCK-4', session_id: 'sid-4', answer: 'A', answered_at: at, question: 'How should the loop continue?', label: 'Resume with INC-4c', ...over });
      // The reader answers only for the session's own id: a scan that asks for another id (the ticket key, the short id)
      // sees "never read" and would wake a session that has already read its answer.
      const run = (decisions, readAt = readBefore, ag = idle, b = board) => scan({ repo: w2, board: b, agents: ag, npm: '2.12.0', withProcesses: false, decisions, inboxRead: (sid) => (sid === 'sid-4' ? readAt : 0) });
      const row = (res) => res.conflicts.find((x) => x.kind === 'C17' && x.a === 'TCK-4') || null;
      const c17 = (...a) => { const c = row(run(...a)); return c ? [c.severity, c.evidence.answered ? c.evidence.answered.id : null] : null; };
      const hit = row(run([dec()]));
      eq('C17 answered: high, with the card, the answer, the option, the time and the session name', [hit.severity, hit.b, hit.evidence, /answered its card #194 \(A\).*wake it/.test(hit.detail)],
        ['high', 'sid-4', { state: 'idle', stopped: true, answered: { id: 194, answer: 'A', label: 'Resume with INC-4c', question: 'How should the loop continue?', answered_at: at }, name: 'tck-4' }, true]);
      eq('C17 answered: read after the answer, or at the same millisecond, is no unread answer', [c17([dec()], Date.parse(at) + 1), c17([dec()], Date.parse(at))], [['medium', null], ['medium', null]]);
      eq('C17 answered: a decision of another session and another ticket does not count, also when one of the two is missing; either one matching does',
        [c17([dec({ session_id: 'sid-9', ticket: 'TCK-9' })]), c17([dec({ session_id: 'sid-9', ticket: null })]), c17([dec({ session_id: null, ticket: 'TCK-9' })]), c17([dec({ session_id: null, ticket: null })]), c17([dec({ session_id: null })]), c17([dec({ ticket: 'TCK-99' })])],
        [['medium', null], ['medium', null], ['medium', null], ['medium', null], ['high', 194], ['high', 194]]);
      eq('C17 answered: a status other than answered, no letter, a bad letter or a bad time does not count',
        [dec({ status: 'pending' }), dec({ status: 'reverted' }), dec({ answer: null }), dec({ answer: 'E' }), dec({ answered_at: 'yesterday' }), dec({ answered_at: null }), dec({ id: 0 }), dec({ id: '194' })].map((d) => c17([d])), Array(8).fill(['medium', null]));
      eq('C17 answered: a busy session has no row; a waiting one, one not running, or one on a planning ticket gets none',
        [c17([dec()], readBefore, [{ ...idle[0], status: 'busy' }, agents[1]]), c17([dec()], readBefore, [{ ...idle[0], status: 'waiting' }, agents[1]]), c17([dec()], readBefore, [agents[1]]),
          c17([dec()], readBefore, idle, { issues: board.issues.map((t) => (t.key === 'TCK-4' ? { ...t, work_status: 'planning' } : t)) })], [null, ['low', null], ['medium', null], ['low', null]]);
      eq('C17 answered: the newest answer wins; the label and question come from the card when the file has none',
        [c17([dec(), dec({ id: 195, answered_at: '2026-11-23T18:00:00Z' })]), row(run([{ id: 7, ticket: 'TCK-4', status: 'answered', answer: 'B', answered_at: at, card: { question: 'Q?', options: [{ label: 'one' }, { label: 'two' }] } }])).evidence.answered],
        [['high', 195], { id: 7, answer: 'B', label: 'two', question: 'Q?', answered_at: at }]);
      const answeredAt = (when) => (row(run([dec({ answered_at: when })])).evidence.answered || {}).answered_at;
      eq('C17 answered: the answer time is given back in one ISO form', answeredAt('2026-11-23T17:02:44Z'), '2026-11-23T17:02:44.000Z');
      // The form the server really sends (Postgres text, measured on the TCK-1983 FIN chain): it counts, and comes back as ISO.
      eq('C17 answered: the server\'s Postgres time form counts and comes back as ISO', [c17([dec({ answered_at: '2026-11-23 17:02:44.856181+00' })]), answeredAt('2026-11-23 17:02:44.856181+00')],
        [['high', 194], '2026-11-23T17:02:44.856Z']);
      const plainRow = JSON.stringify(row(run(null)));
      eq('C17 answered: without --decisions, or with none that match, the row is as before', [plainRow === JSON.stringify(row(scan({ repo: w2, board, agents: idle, npm: '2.12.0', withProcesses: false }))), JSON.stringify(row(run([]))) === plainRow, JSON.stringify(row(run([dec({ session_id: 'x', ticket: 'TCK-9' })]))) === plainRow, row(run(null)).severity], [true, true, true, 'medium']);
      const inboxDir = fs.mkdtempSync(path.join(root, 'inbox-'));
      fs.writeFileSync(path.join(inboxDir, 'sid-4.json'), JSON.stringify({ inboxAt: 1234, cursors: {} }));
      fs.writeFileSync(path.join(inboxDir, 'bad.json'), '{not json');
      fs.writeFileSync(path.join(inboxDir, 'abc.json'), JSON.stringify({ inboxAt: 99 }));
      eq("inboxReadAt: the hook's inboxAt; 0 when missing, unreadable or not a number; the id is cut as the hook cuts it",
        [inboxReadAt('sid-4', inboxDir), inboxReadAt('sid-5', inboxDir), inboxReadAt('bad', inboxDir), inboxReadAt('a/b.c', inboxDir), (() => { fs.writeFileSync(path.join(inboxDir, 'nan.json'), JSON.stringify({ inboxAt: 'soon' })); return inboxReadAt('nan', inboxDir); })()], [1234, 0, 0, 99, 0]);
      const saved = process.env.COORD_STATE_DIR;
      process.env.COORD_STATE_DIR = inboxDir;
      try { eq('inboxReadAt: COORD_STATE_DIR is the folder, as for the hook', inboxReadAt('sid-4'), 1234); } finally { if (saved === undefined) delete process.env.COORD_STATE_DIR; else process.env.COORD_STATE_DIR = saved; }
      // scan() itself reads the session's own state file: an inbox read after the answer means no wake; before it, a wake.
      // A session id longer than the 8 characters a row shows, as real ids are: the files of the short id and of the
      // ticket key say "never read", so reading either one would wake a session that has read its answer.
      const ownDir = fs.mkdtempSync(path.join(root, 'own-inbox-'));
      const longSid = 'sid-4-0000-1111';
      const longBoard = { issues: board.issues.map((t) => (t.key === 'TCK-4' ? { ...t, bound_session_id: longSid } : t)) };
      const longAgents = [{ ...idle[0], sessionId: longSid }, agents[1]];
      const scanWith = (readAt) => {
        fs.writeFileSync(path.join(ownDir, `${longSid}.json`), JSON.stringify({ inboxAt: readAt }));
        fs.writeFileSync(path.join(ownDir, `${longSid.slice(0, 8)}.json`), JSON.stringify({ inboxAt: 0 }));
        fs.writeFileSync(path.join(ownDir, 'TCK-4.json'), JSON.stringify({ inboxAt: 0 }));
        const before = process.env.COORD_STATE_DIR;
        process.env.COORD_STATE_DIR = ownDir;
        try {
          const c = row(scan({ repo: w2, board: longBoard, agents: longAgents, npm: '2.12.0', withProcesses: false, decisions: [dec({ session_id: longSid })] }));
          return [c.severity, c.evidence.answered ? c.evidence.answered.id : null];
        } finally { if (before === undefined) delete process.env.COORD_STATE_DIR; else process.env.COORD_STATE_DIR = before; }
      };
      eq("scan: the default reader reads the session's own file: read after the answer is no wake, read before it is a wake",
        [scanWith(Date.parse(at) + 60_000), scanWith(Date.parse(at) - 60_000)], [['medium', null], ['high', 194]]);
      // Without COORD_STATE_DIR the folder is the hook's default, ~/.claude/coord-inbox (os.homedir() follows HOME).
      const savedHome = process.env.HOME;
      const home = fs.mkdtempSync(path.join(root, 'home-'));
      fs.mkdirSync(path.join(home, '.claude', 'coord-inbox'), { recursive: true });
      fs.writeFileSync(path.join(home, '.claude', 'coord-inbox', 'sid-4.json'), JSON.stringify({ inboxAt: 4321 }));
      delete process.env.COORD_STATE_DIR;
      process.env.HOME = home;
      try { eq('inboxReadAt: the default folder is ~/.claude/coord-inbox, as for the hook', [inboxReadAt('sid-4'), os.homedir() === home], [4321, true]); } finally {
        process.env.HOME = savedHome;
        if (saved !== undefined) process.env.COORD_STATE_DIR = saved;
      }
      const decFile = path.join(root, 'decisions.json');
      fs.writeFileSync(decFile, JSON.stringify({ decisions: [dec()] }));
      const listFile = path.join(root, 'decisions-list.json');
      fs.writeFileSync(listFile, JSON.stringify([dec()]));
      eq('readDecisions: {decisions} or a list; null with no file name, a missing file or bad JSON',
        [readDecisions(decFile).length, readDecisions(listFile).length, readDecisions(undefined), readDecisions(true), readDecisions(path.join(root, 'none.json')), readDecisions(path.join(inboxDir, 'bad.json'))], [1, 1, null, null, null, null]);
    }
    eq('loop working memory is not a product file', r.tickets[2].files.includes('TCK-3-LOOP-STATE.md') || r.tickets[2].files.some((f) => f.startsWith('loop-stack/')), false);
    eq('staged and untracked phase files are seen', [r.tickets[1].phases, r.tickets[2].phases], [['scripts/phase76-two.sql'], ['scripts/phase76-three.sql']]);
    eq('read-only: no worktree changed', [w1, w2, w3, w7, repo].map((d) => git(d, ['status', '--porcelain=v1', '-uall']).out), before);
    eq('read-only: the repository gained no objects', git(repo, ['count-objects', '-v']).out, objectsBefore);
    eq('read-only: no index was rewritten, even for files with a new date', [w1, w2, w3, w7, repo].map((d) => hashOf(indexFile(d))), indexBefore);
    eq('read-only: no ref changed', refsOf(), refsBefore);
    // The state of every worktree, index, object and ref, for the read-only checks of the later scans.
    const snapAll = () => JSON.stringify([[w1, w2, w3, w7, repo].map((d) => [git(d, ['status', '--porcelain=v1', '-uall']).out, hashOf(indexFile(d))]), git(repo, ['count-objects', '-v']).out, refsOf()]);
    // C1, C6, C7: the ship lane and what a ship carries. TCK-1 (a new phase75, an MCP change) and
    // TCK-7 (neither) wait to merge, TCK-2 (a staged phase76, an MCP change) is already deploying,
    // TCK-3 is still being built. Two live sessions work in TCK-7's worktree, and two in TCK-3's.
    // TCK-48: ready to merge, with an MCP change whose package.json has no version.
    const w48 = wt(48); write(w48, `${MCP_DIR}/package.json`, '{ "name": "mcp" }\n'); write(w48, `${MCP_DIR}/src/a.ts`, 'export const a = 48;\n');
    sh(w48, 'add', '-A'); sh(w48, 'commit', '-q', '-m', 'forty-eight');
    const snapShip = snapAll();
    const shipBoard = { issues: [
      { key: 'TCK-1', work_status: 'ready_to_merge' }, { key: 'TCK-2', work_status: 'deploying' },
      { key: 'TCK-3', work_status: 'iterating' }, { key: 'TCK-7', work_status: 'ready_to_merge', bound_session_id: 'sid-7a' },
    ] };
    const shipAgents = [
      { sessionId: 'sid-7a', cwd: w7, status: 'busy' }, { sessionId: 'sid-7b', cwd: path.join(w7, 'src'), status: 'idle' },
      { sessionId: 'sid-3a', cwd: w3, status: 'busy' }, { sessionId: 'sid-3b', cwd: w3, status: 'busy' }, { sessionId: 'sid-m', cwd: repo, status: 'busy' },
    ];
    const rs = scan({ repo: w2, board: shipBoard, agents: shipAgents, npm: '2.12.0', withProcesses: false });
    const shipKinds = (k) => rs.conflicts.filter((c) => c.kind === k).map((c) => [c.a, c.b]);
    eq('C1: every two tickets waiting to ship or deploying share the lane; a ticket still being built does not', shipKinds('C1').filter(([, b]) => b !== 'sessions'), [['TCK-1', 'TCK-2'], ['TCK-1', 'TCK-7'], ['TCK-2', 'TCK-7']]);
    eq('C1: the pair says each status', rs.conflicts.find((c) => c.kind === 'C1' && c.a === 'TCK-1' && c.b === 'TCK-2').evidence.status, { 'TCK-1': 'ready_to_merge', 'TCK-2': 'deploying' });
    eq('C1: two live sessions in a shipping ticket\'s worktree (a folder inside it counts); not in a ticket still being built', rs.conflicts.filter((c) => c.kind === 'C1' && c.b === 'sessions').map((c) => [c.a, c.evidence.sessions, c.evidence.bound]), [['TCK-7', ['sid-7a', 'sid-7b'], 'sid-7a']]);
    eq('C6: a ticket ready to merge with a new migration file; not one already deploying, nor one still being built', rs.conflicts.filter((c) => c.kind === 'C6').map((c) => [c.a, c.b, c.evidence.phases]), [['TCK-1', 'prod-schema', ['scripts/phase75-one.sql']]]);
    eq('C7: a ticket ready to merge with an MCP change gets a publish gate; not one already deploying', rs.conflicts.filter((c) => c.kind === 'C7' && c.b === 'npm-publish').map((c) => [c.a, c.evidence.publish, c.evidence.version]), [['TCK-1', true, '2.11.1']]);
    // TCK-2065: a ticket bound to a session on another PC is that PC's Chief's: no row, no C17.
    {
      const pcBoard = { issues: [{ key: 'TCK-77', work_status: 'implementing', bound_session_id: 'sid-77' }] };
      const pcReq = (machine_id) => ({ requests: [], sessions: [{ session_id: 'sid-77', state: 'running', ticket: 'TCK-77', machine_id }] });
      const run77 = (requests, pcId, agents = []) => scan({ repo: w2, board: pcBoard, agents, npm: '2.12.0', withProcesses: false, requests, pcId });
      const seen77 = (r) => [r.tickets.map((t) => t.key), r.conflicts.filter((c) => c.a === 'TCK-77' || c.b === 'TCK-77').map((c) => c.kind)];
      const other = run77(pcReq('id-win'), 'id-mac');
      const here = run77(pcReq('id-mac'), 'id-mac');
      eq('pc (TCK-2065): a ticket whose session is on another machine id is left out, its C17 too; one on this PC stays',
        [seen77(other), seen77(here)[0], seen77(here)[1].includes('C17')], [[[], []], ['TCK-77'], true]);
      eq('pc (TCK-2065): with no machine id on either side, or a session this PC runs, the ticket stays',
        [seen77(run77(pcReq(null), 'id-mac'))[0], seen77(run77(pcReq('id-win'), null))[0], seen77(run77(pcReq('id-win'), 'id-mac', [{ sessionId: 'sid-77', pid: 1, cwd: '/x', status: 'busy' }]))[0], seen77(run77(null, 'id-mac'))[0]],
        [['TCK-77'], ['TCK-77'], ['TCK-77'], ['TCK-77']]);
    }
    // TCK-2000: the ticket's own Ship question already asks for the publish; the row says so, and the rules write no card.
    const pubOf = (requests) => scan({ repo: w2, board: shipBoard, agents: shipAgents, npm: '2.12.0', withProcesses: false, requests }).conflicts.filter((c) => c.kind === 'C7' && c.b === 'npm-publish').map((c) => [c.a, c.evidence.shipQuestion === true]);
    const shipQ = (o) => ({ id: 1, status: 'open', kind: 'question', ticket: 'TCK-1', questions: [{ header: 'Ship', question: 'Ship TCK-1 now?', options: [] }], ...o });
    const waitS = (o) => ({ session_id: 's1', ticket: 'TCK-1', state: 'waiting', waiting: { kind: 'question', detail: 'Ship: Ship TCK-1 now? It publishes 2.11.1 to npm.' }, ...o });
    eq('C7: an open Ship request of the ticket, or its session waiting at a Ship dialog, marks the publish row',
      [pubOf(null), pubOf({ requests: [shipQ({})], sessions: [] }), pubOf({ requests: [], sessions: [waitS({})] }), pubOf({ requests: [shipQ({ questions: [{ header: ' ship ', question: 'x', options: [] }] })], sessions: [] })],
      [[['TCK-1', false]], [['TCK-1', true]], [['TCK-1', true]], [['TCK-1', true]]]);
    eq('C7: not marked by an answered request, a plan, another header, another ticket, a gone session or another wait',
      [shipQ({ status: 'answered' }), shipQ({ kind: 'plan' }), shipQ({ questions: [{ header: 'Scope', question: 'Ship the fix too?', options: [] }] }), shipQ({ ticket: 'TCK-2' })].map((r) => pubOf({ requests: [r], sessions: [] })[0][1])
        .concat([waitS({ state: 'gone' }), waitS({ ticket: 'TCK-2' }), waitS({ waiting: { kind: 'plan', detail: 'Ship: x' } }), waitS({ waiting: { kind: 'question', detail: 'Scope: ship it too?' } })].map((w) => pubOf({ requests: [], sessions: [w] })[0][1])),
      [false, false, false, false, false, false, false, false]);
    // Look-alike headers (verifier round 1): only the header Ship counts, never one that starts with it or names it later.
    eq('C7: not marked by a header that only looks like Ship, or a session that waits for nothing',
      [shipQ({ questions: [{ header: 'Shipping', question: 'Which lane?', options: [] }] })].map((r) => pubOf({ requests: [r], sessions: [] })[0][1])
        .concat([waitS({ waiting: { kind: 'question', detail: 'Shipping: which lane?' } }), waitS({ waiting: { kind: 'question', detail: 'Scope: Ready to ship: now?' } }), waitS({ state: 'running', waiting: null })].map((w) => pubOf({ requests: [], sessions: [w] })[0][1])),
      [false, false, false, false]);
    { const reqFile = path.join(root, 'requests.json'); fs.writeFileSync(reqFile, JSON.stringify({ requests: [shipQ({})], sessions: [] }));
      const waitFile = path.join(root, 'waits.json'); fs.writeFileSync(waitFile, JSON.stringify({ requests: [], sessions: [waitS({})] }));
      eq('C7: readRequests reads the saved file (requests and session waits); a missing or bad one is null', [Boolean(shipQuestionOpen('TCK-1', readRequests(reqFile))), Boolean(shipQuestionOpen('TCK-1', readRequests(waitFile))), readRequests(path.join(root, 'none.json')), readRequests(undefined)], [true, true, null, null]);
      const sb = path.join(root, 'ship-board.json'); fs.writeFileSync(sb, JSON.stringify(shipBoard));
      const sa = path.join(root, 'ship-agents.json'); fs.writeFileSync(sa, JSON.stringify(shipAgents));
      const cliReq = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--board', sb, '--repo', w2, '--agents', sa, '--npm-latest', '2.12.0', '--requests', reqFile, '--json'], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(root, 'cfg-req'), COORD_HOT_SAMPLES: '' }, timeout: 120_000 });
      let jr = null; try { jr = JSON.parse(cliReq.stdout); } catch { /* reported below */ }
      eq('C7 CLI: --requests marks the publish row', jr && jr.conflicts.filter((c) => c.kind === 'C7' && c.b === 'npm-publish').map((c) => [c.a, c.evidence.shipQuestion === true]), [['TCK-1', true]]);
      // TCK-2065: the CLI passes this PC's id (NOESIS_AGENT_ID here), so a ticket bound on another PC is left out.
      const pcB = path.join(root, 'pc-board.json'); fs.writeFileSync(pcB, JSON.stringify({ issues: [{ key: 'TCK-77', work_status: 'implementing', bound_session_id: 'sid-77' }] }));
      const pcR = path.join(root, 'pc-requests.json'); fs.writeFileSync(pcR, JSON.stringify({ requests: [], sessions: [{ session_id: 'sid-77', state: 'running', ticket: 'TCK-77', machine_id: 'id-win' }] }));
      const pcAgents = path.join(root, 'pc-agents.json'); fs.writeFileSync(pcAgents, '[]');
      const cliPc = (id) => {
        const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--board', pcB, '--repo', w2, '--agents', pcAgents, '--npm-latest', '2.12.0', '--requests', pcR, '--json'], { encoding: 'utf8', env: { ...process.env, NOESIS_AGENT_ID: id, CLAUDE_CONFIG_DIR: path.join(root, 'cfg-pc'), COORD_HOT_SAMPLES: '', COORD_ABSENT_FILE: '' }, timeout: 120_000 });
        try { return JSON.parse(r.stdout).tickets.map((t) => t.key); } catch { return `exit ${r.status}: ${String(r.stderr).slice(0, 120)}`; }
      };
      eq('pc CLI (TCK-2065): this PC is id-mac, so the id-win session\'s ticket is left out; on id-win it is scanned', [cliPc('id-mac'), cliPc('id-win')], [[], ['TCK-77']]);
      // The id from the PC's daemon-id file, with no NOESIS_AGENT_ID (machineId() reads <run dir>/daemon-id).
      const runDir = path.join(root, 'pc-run-dir'); fs.mkdirSync(runDir, { recursive: true }); fs.writeFileSync(path.join(runDir, 'daemon-id'), 'id-mac\n');
      const fileEnv = { ...process.env, NOESIS_AGENT_RUN_DIR: runDir, CLAUDE_CONFIG_DIR: path.join(root, 'cfg-pc'), COORD_HOT_SAMPLES: '', COORD_ABSENT_FILE: '' };
      delete fileEnv.NOESIS_AGENT_ID;
      const rf = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--board', pcB, '--repo', w2, '--agents', pcAgents, '--npm-latest', '2.12.0', '--requests', pcR, '--json'], { encoding: 'utf8', env: fileEnv, timeout: 120_000 });
      let fromFile = null; try { fromFile = JSON.parse(rf.stdout).tickets.map((t) => t.key); } catch { fromFile = `exit ${rf.status}`; }
      eq('pc CLI (TCK-2065): with no NOESIS_AGENT_ID the id comes from the daemon-id file', fromFile, []); }
    // The edges: a shipping ticket with ONE session (listed twice), a deploying ticket with two, a
    // shipping ticket with no worktree, one whose sessions are both in the main checkout, one that
    // shares TCK-1's worktree, and an MCP change with no version.
    const edgeBoard = { issues: [
      { key: 'TCK-1', work_status: 'ready_to_merge', bound_session_id: 'sid-1' }, { key: 'TCK-2', work_status: 'deploying' },
      { key: 'TCK-40', work_status: 'ready_to_merge' }, { key: 'TCK-41', work_status: 'ready_to_merge', bound_session_id: 'sid-m' },
      { key: 'TCK-42', work_status: 'ready_to_merge', worktree: w1 }, { key: 'TCK-48', work_status: 'ready_to_merge' },
    ] };
    const edgeAgents = [
      { sessionId: 'sid-1', cwd: w1, status: 'busy' }, { sessionId: 'sid-1', cwd: path.join(w1, 'src'), status: 'busy' },
      { sessionId: 'sid-2a', cwd: w2, status: 'busy' }, { sessionId: 'sid-2b', cwd: path.join(w2, 'src'), status: 'busy' },
      { sessionId: 'sid-m', cwd: repo, status: 'busy' }, { sessionId: 'sid-m2', cwd: repo, status: 'busy' },
    ];
    const re = scan({ repo: w2, board: edgeBoard, agents: edgeAgents, npm: '2.12.0', withProcesses: false });
    const edgePairs = re.conflicts.filter((c) => c.kind === 'C1' && c.b !== 'sessions').map((c) => `${c.a} ${c.b}`);
    eq('C1 edges: every two shipping tickets pair, with or without a worktree of their own (6 tickets, 15 pairs)', [edgePairs.length, ['TCK-2 TCK-40', 'TCK-40 TCK-41', 'TCK-41 TCK-48', 'TCK-1 TCK-42'].every((p) => edgePairs.includes(p))], [15, true]);
    eq('C1 edges: two sessions only for the deploying TCK-2; one session listed twice, a ticket with no worktree, or sessions in the main checkout are not two', re.conflicts.filter((c) => c.kind === 'C1' && c.b === 'sessions').map((c) => [c.a, c.evidence.sessions]), [['TCK-2', ['sid-2a', 'sid-2b']]]);
    eq('C6 edges: both tickets in TCK-1\'s worktree ship its migration', re.conflicts.filter((c) => c.kind === 'C6').map((c) => c.a), ['TCK-1', 'TCK-42']);
    eq('C7 edges: an MCP change with no version still gets a publish gate', re.conflicts.filter((c) => c.kind === 'C7' && c.b === 'npm-publish').map((c) => [c.a, c.evidence.version]), [['TCK-1', '2.11.1'], ['TCK-42', '2.11.1'], ['TCK-48', null]]);
    eq('C1, C6, C7: none while nothing waits to ship', [scan({ repo: w2, board, agents, npm: '2.12.0', withProcesses: false }).conflicts.filter((c) => c.kind === 'C1' || c.kind === 'C6' || (c.kind === 'C7' && c.b === 'npm-publish')).length], [0]);
    // C10: TCK-3 is not on this board, so a server in its worktree is an orphan; one in TCK-1's worktree
    // (active) or in the main checkout is not.
    const fakeListeners = () => [
      { pid: 4242, command: 'node', ports: [5701, 5702], cwd: path.join(w3, 'src') },
      { pid: 4343, command: 'node', ports: [5703], cwd: w1 },
      { pid: 4444, command: 'vite', ports: [3500], cwd: repo },
    ];
    const noHot = () => ({ checkedAt: 'x', hot: [] });
    const rc = scan({ repo: w2, board: { issues: [{ key: 'TCK-1', work_status: 'implementing' }] }, agents: [], npm: '2.12.0', listen: fakeListeners, hot: noHot });
    eq('C10: a server in a worktree with no active ticket; not one in an active ticket\'s worktree or in the main checkout', rc.conflicts.filter((c) => c.kind === 'C10').map((c) => [c.a, c.b, c.evidence.ports, path.basename(c.evidence.worktree)]), [['pid-4242', '', [5701, 5702], path.basename(w3)]]);
    eq('C10: no process list, no C10', scan({ repo: w2, board: { issues: [] }, agents: [], npm: '2.12.0', withProcesses: false, listen: fakeListeners }).conflicts.filter((c) => c.kind === 'C10').length, 0);
    // C21 (TCK-1984): one high row per hot orphan, from coord-hot.mjs's look on the main checkout.
    const hotRow = (pid, o) => ({ pid, started: 'Wed Nov 25 21:53:29 2026', pcpu: 104.4, avg: 100, how: 'lifetime of 746 min', ageMin: 746, folder: `/private/tmp/claude-501/-p/s${pid}`, kind: 'scratch', ticket: null, command: `node vitest/dist/workers/forks.js ${pid}`, ...o });
    let lookedAt = null;
    const twoHot = (m) => { lookedAt = m; return { checkedAt: '2026-11-26T02:00:00.000Z', hot: [hotRow(28669), hotRow(58923, { kind: 'worktree', ticket: 'TCK-1', folder: w1 })] }; };
    const rh = scan({ repo: w2, board: { issues: [] }, agents: [], npm: '2.12.0', listen: () => [], hot: twoHot });
    const c21 = rh.conflicts.filter((c) => c.kind === 'C21');
    eq('C21: one high row per hot orphan, a = pid-<pid>, looked up on the main checkout', [c21.map((c) => [c.severity, c.a, c.b]), lookedAt === repo, rh.hot], [[['high', 'pid-28669', ''], ['high', 'pid-58923', '']], true, { checkedAt: '2026-11-26T02:00:00.000Z', repo: null, error: null, rows: 2 }]);
    eq('C21: a look that throws keeps every other row and says why', (() => { const r = scan({ repo: w2, board: { issues: [] }, agents: [], npm: '2.12.0', listen: fakeListeners, hot: () => { throw new Error('disk full'); } }); return [r.hot.error, r.conflicts.some((c) => c.kind === 'C10')]; })(), ['the look failed: disk full', true]);
    eq('C21: the detail and the evidence name the pid, the start time, the CPU and the folder', [c21[0].detail, c21[1].detail.endsWith('in the TCK-1 worktree'), c21[0].evidence], ['node vitest/dist/workers/forks.js 28669 (pid 28669) uses 104.4% CPU now and 100% over its lifetime of 746 min, parent PID 1, in a Claude scratch folder', true, { pid: 28669, started: 'Wed Nov 25 21:53:29 2026', pcpu: 104.4, avg: 100, how: 'lifetime of 746 min', ageMin: 746, folder: '/private/tmp/claude-501/-p/s28669', kind: 'scratch', ticket: null, command: 'node vitest/dist/workers/forks.js 28669' }]);
    eq('C21: high rows sort first', rh.conflicts[0].kind, 'C21');
    eq('C21: a look that failed gives no row, and the scan says so', (() => { const r = scan({ repo: w2, board: { issues: [] }, agents: [], npm: '2.12.0', listen: () => [], hot: () => ({ error: 'ps failed', hot: [] }) }); return [r.conflicts.filter((c) => c.kind === 'C21').length, r.hot.error, report(r).includes('Hot orphans (C21): the check failed (ps failed)')]; })(), [0, 'ps failed', true]);
    eq('C21: without the process list there is no look and no row', (() => { let called = false; const r = scan({ repo: w2, board: { issues: [] }, agents: [], npm: '2.12.0', withProcesses: false, hot: () => { called = true; return { hot: [hotRow(1)] }; } }); return [called, r.hot, r.conflicts.some((c) => c.kind === 'C21')]; })(), [false, null, false]);
    eq('C21: every row stays inside the server limits (a long command and folder are cut)', (() => { const r = scan({ repo: w2, board: { issues: [] }, agents: [], npm: '2.12.0', listen: () => [], hot: () => ({ hot: [hotRow(7, { command: 'x'.repeat(5000), folder: '/'.repeat(5000) })] }) }); const c = r.conflicts.find((x) => x.kind === 'C21'); return [c.detail.length <= 400, c.evidence.command.length <= 160, c.evidence.folder.length <= 300]; })(), [true, true, true]);
    eq('read-only: the ship scans write nothing', snapAll(), snapShip);
    // C15: a ticket still being planned, whose plan names a file main changed after the plan was written.
    const snapC15 = snapAll();
    const planOld = path.join(root, 'plan-old.md');
    fs.writeFileSync(planOld, '# Plan\n\n## Critical files\n- `src/x.ts`\n- `scripts/nothing.sql`\n\n## Other\n- `src/elsewhere.ts`\n');
    const past = new Date(Date.now() - 3600_000);
    fs.utimesSync(planOld, past, past);
    const planNew = path.join(root, 'plan-new.md');
    fs.writeFileSync(planNew, '## Critical files\n- `src/x.ts`\n');
    const future = new Date(Date.now() + 3600_000);
    fs.utimesSync(planNew, future, future);
    const planPrefix = path.join(root, 'plan-prefix.md');
    fs.writeFileSync(planPrefix, '## Critical files\n- `src/x.t`\n- `script/`\n');
    fs.utimesSync(planPrefix, past, past);
    const planBoard = { issues: [{ key: 'TCK-11', work_status: 'planning' }, { key: 'TCK-12', work_status: 'ready_to_implement' }, { key: 'TCK-13', work_status: 'implementing' }, { key: 'TCK-14', work_status: 'planning' }, { key: 'TCK-17', work_status: 'ready_to_implement' }, { key: 'TCK-18', work_status: 'planning' }] };
    const rp = scan({ repo: w2, board: planBoard, agents: [], npm: '2.12.0', plans: { 'TCK-11': planOld, 'TCK-12': planNew, 'TCK-13': planOld, 'TCK-14': path.join(root, 'missing.md'), 'TCK-17': planOld, 'TCK-18': planPrefix }, withProcesses: false });
    const planFolder = path.join(root, 'plan-folder.md');
    fs.writeFileSync(planFolder, '## Critical files\n- `scripts/`\n- `scripts-other/x.sql`\n');
    fs.utimesSync(planFolder, past, past);
    const rf = scan({ repo: w2, board: { issues: [{ key: 'TCK-16', work_status: 'planning' }] }, agents: [], npm: '2.12.0', plans: { 'TCK-16': planFolder }, withProcesses: false });
    eq('C15: a folder the plan names covers the files main changed inside it', rf.conflicts.filter((c) => c.kind === 'C15').map((c) => c.evidence.files), [['scripts/phase75-main.sql']]);
    eq('C15: planning and ready tickets whose plan names a file main changed since get it; a newer plan, a building ticket, a missing plan or a mere name prefix does not', rp.conflicts.filter((c) => c.kind === 'C15').map((c) => [c.a, c.b, c.severity, c.evidence.files, c.evidence.plan]), [['TCK-11', 'main', 'medium', ['src/x.ts'], 'plan-old.md'], ['TCK-17', 'main', 'medium', ['src/x.ts'], 'plan-old.md']]);
    // Without --plans: the plan is the newest ~/.claude/plans/*.md the bound session's transcript names.
    const cfg = path.join(root, 'claude-config');
    const plansDir = path.join(cfg, 'plans');
    fs.mkdirSync(plansDir, { recursive: true });
    fs.mkdirSync(path.join(cfg, 'projects', '-work-x'), { recursive: true });
    const viaTranscript = path.join(plansDir, 'tck-15-plan.md');
    fs.copyFileSync(planOld, viaTranscript);
    fs.utimesSync(viaTranscript, past, past);
    const older = path.join(plansDir, 'older.md');
    fs.writeFileSync(older, '## Critical files\n- `src/never.ts`\n');
    const sid15 = 'aaaabbbb-1111-2222-3333-444455556666';
    fs.writeFileSync(path.join(cfg, 'projects', '-work-x', `${sid15}.jsonl`), [
      JSON.stringify({ type: 'user', message: `see ${older}` }),
      JSON.stringify({ type: 'assistant', message: `plan written to ${viaTranscript}` }),
    ].join('\n') + '\n');
    const savedCfg = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = cfg;
    let r15;
    try {
      r15 = scan({ repo: w2, board: { issues: [{ key: 'TCK-15', work_status: 'planning', bound_session_id: sid15 }] }, agents: [], npm: '2.12.0', withProcesses: false });
    } finally {
      if (savedCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = savedCfg;
    }
    eq('C15: the plan comes from the session transcript (the newest one it names)', r15.conflicts.filter((c) => c.kind === 'C15').map((c) => [c.a, c.evidence.plan]), [['TCK-15', 'tck-15-plan.md']]);
    // A long transcript: only its last 4 MB is read, where the newest plan is; the default config folder's ~/.claude form.
    const home = path.join(root, 'home');
    const homePlans = path.join(home, '.claude', 'plans');
    fs.mkdirSync(homePlans, { recursive: true });
    fs.mkdirSync(path.join(home, '.claude', 'projects', '-w'), { recursive: true });
    fs.copyFileSync(planOld, path.join(homePlans, 'newest.md'));
    fs.utimesSync(path.join(homePlans, 'newest.md'), past, past);
    fs.writeFileSync(path.join(homePlans, 'first.md'), '## Critical files\n- `src/never.ts`\n');
    const sid19 = 'ccccdddd-1111-2222-3333-444455556666';
    fs.writeFileSync(path.join(home, '.claude', 'projects', '-w', `${sid19}.jsonl`), [
      JSON.stringify({ type: 'user', message: 'the plan is ~/.claude/plans/first.md' }),
      JSON.stringify({ type: 'assistant', message: 'x'.repeat(4.5 * 1024 * 1024) }),
      JSON.stringify({ type: 'assistant', message: 'now ~/.claude/plans/newest.md' }),
    ].join('\n') + '\n');
    const savedHome = process.env.HOME;
    const savedCfg2 = process.env.CLAUDE_CONFIG_DIR;
    process.env.HOME = home;
    delete process.env.CLAUDE_CONFIG_DIR;
    let r19;
    try {
      r19 = scan({ repo: w2, board: { issues: [{ key: 'TCK-19', work_status: 'planning', bound_session_id: sid19 }] }, agents: [], npm: '2.12.0', withProcesses: false });
    } finally {
      process.env.HOME = savedHome;
      if (savedCfg2 === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = savedCfg2;
    }
    eq('C15: a long transcript is read from its end; the ~/.claude/plans form resolves', r19.conflicts.filter((c) => c.kind === 'C15').map((c) => [c.a, c.evidence.plan]), [['TCK-19', 'newest.md']]);
    eq('planFiles: only the Critical files section; folders kept; bare words, absolute and home paths skipped', planFiles('## Critical files\n- `src/a.ts` and `src/b/`\n- `npm test` `/abs/x.ts` `~/x/y.ts` `noslash.ts`\n### A sub-heading inside\n- `src/sub.ts`\n## Next\n- `src/c.ts`'), ['src/a.ts', 'src/b/', 'src/sub.ts']);
    eq('planFiles: without the heading, every backticked path, without a line number or anchor', planFiles('Touch `src/a.ts` then `scripts/x.sql:12` and `docs/a.md#top`.'), ['src/a.ts', 'scripts/x.sql', 'docs/a.md']);
    eq('read-only: the C15 scans write nothing', snapAll(), snapC15);
    const pairs = (res) => res.conflicts.map((c) => `${c.kind} ${c.a} ${c.b}`).sort();
    const reversed = scan({ repo: w2, board: { issues: [...board.issues].reverse() }, agents, npm: '2.12.0', withProcesses: false });
    eq('pair order: the same pairs, named the same way, whatever the board order', pairs(reversed), pairs(r));
    eq('pair order: ticket numbers compare as numbers, not as text', [orderPair('TCK-10', 'TCK-9'), orderPair('TCK-9', 'TCK-10'), orderPair('TCK-1890', 'TCK-26'), orderPair('TCK-26', 'TCK-1890')], [['TCK-9', 'TCK-10'], ['TCK-9', 'TCK-10'], ['TCK-26', 'TCK-1890'], ['TCK-26', 'TCK-1890']]);
    eq('pair order: main, npm, all and a session keep their side', [orderPair('main', 'TCK-1'), orderPair('TCK-9', 'npm'), orderPair('TCK-9', 'all'), orderPair('TCK-9', 'b2070484'), orderPair('TCK-9', 'TCK-9')], [['main', 'TCK-1'], ['TCK-9', 'npm'], ['TCK-9', 'all'], ['TCK-9', 'b2070484'], ['TCK-9', 'TCK-9']]);
    eq('pair order: two tickets are named in ticket-number order', r.conflicts.filter((c) => /^TCK-\d+$/.test(c.a) && /^TCK-\d+$/.test(c.b)).every((c) => Number(c.a.slice(4)) < Number(c.b.slice(4))), true);
    eq('severity order: high first', r.conflicts.map((c) => SEVERITY[c.severity]).every((v, i, a) => i === 0 || a[i - 1] <= v), true);
    eq('the report names every conflict kind', ['C2', 'C3', 'C4', 'C5', 'C7', 'C13', 'C16', 'C17'].every((k) => report(r).includes(` ${k} `)), true);
    eq('tables: CREATE and ALTER are read', tablesIn(path.join(w3, 'scripts/phase76-three.sql')), ['foo']);
    // Two tickets change the MCP package at one version (the TCK-1894 / TCK-1866 clash of
    // 2026-11-07 22:45): high, with the next version nobody holds.
    write(w3, `${MCP_DIR}/src/b.ts`, 'export const b = 3;\n');
    let snap = snapAll();
    const r3 = scan({ repo: w2, board, agents, npm: '2.12.0', withProcesses: false });
    eq('read-only: the same-version scan writes nothing', snapAll(), snap);
    const clash = r3.conflicts.find((c) => c.kind === 'C7' && c.severity === 'high');
    eq('C7: one MCP version in two tickets is high and names the next free version', clash ? [clash.a, clash.b, /same version 2\.12\.0/.test(clash.detail), clash.evidence.next] : null, ['TCK-2', 'TCK-3', true, '2.13.0']);
    // The real case of 2026-11-07: tickets above npm (npm 2.12.0, tickets at 2.13.0 → 2.14.0); npm
    // as the highest (2.15.0 → 2.16.0); number order, not text order (npm 2.9.0 is below 2.13.0).
    write(w2, `${MCP_DIR}/package.json`, '{ "version": "2.13.0" }\n');
    write(w3, `${MCP_DIR}/package.json`, '{ "version": "2.13.0" }\n');
    snap = snapAll();
    const nextFor = (npmV) => { const c = scan({ repo: w2, board, agents, npm: npmV, withProcesses: false }).conflicts.find((x) => x.kind === 'C7' && x.severity === 'high'); return c ? c.evidence.next : null; };
    eq('C7: the next version is above the tickets, npm and main, in number order', [nextFor('2.12.0'), nextFor('2.15.0'), nextFor('2.9.0')], ['2.14.0', '2.16.0', '2.14.0']);
    eq('read-only: the next-version scans write nothing', snapAll(), snap);
    // Main's own version counts: with main at 2.20.0 the new version is 2.21.0.
    write(repo, `${MCP_DIR}/package.json`, '{ "version": "2.20.0" }\n');
    snap = snapAll();
    eq('C7: main\'s version is counted', nextFor('2.12.0'), '2.21.0');
    eq('read-only: the main-version scan writes nothing', snapAll(), snap);
    write(repo, `${MCP_DIR}/package.json`, '{ "version": "2.12.0" }\n');
    // "2.13" and "2.13.0" are one version for the comparison, so they get a decision, not "undefined".
    write(w3, `${MCP_DIR}/package.json`, '{ "version": "2.13" }\n');
    eq('C7: 2.13 and 2.13.0 are one version and get a real new version', nextFor('2.12.0'), '2.14.0');
    write(w3, `${MCP_DIR}/package.json`, '{ "version": "2.13.0" }\n');
    // Three tickets at one version: each later one gets its own new version.
    write(w1, `${MCP_DIR}/package.json`, '{ "version": "2.13.0" }\n');
    snap = snapAll();
    const r4 = scan({ repo: w2, board, agents, npm: '2.12.0', withProcesses: false });
    eq('C7: three tickets at one version get two different new versions', [...new Map(r4.conflicts.filter((x) => x.kind === 'C7' && x.severity === 'high').map((x) => [x.evidence.later, x.evidence.next]))].sort(), [['TCK-3', '2.14.0'], ['TCK-4', '2.15.0']]);
    // Two different versions, the lower one first in the board's order: medium, never high.
    write(w1, `${MCP_DIR}/package.json`, '{ "version": "2.14.5" }\n');
    const r4b = scan({ repo: w2, board, agents, npm: '2.12.0', withProcesses: false });
    eq('C7: a lower version first and a higher one second is medium', (r4b.conflicts.find((x) => x.kind === 'C7' && x.a === 'TCK-2' && x.b === 'TCK-4') || {}).severity, 'medium');
    // A ticket whose MCP package.json has no version: medium, never high.
    write(w1, `${MCP_DIR}/package.json`, '{ "name": "x" }\n');
    const r4c = scan({ repo: w2, board, agents, npm: '2.12.0', withProcesses: false });
    eq('C7: a missing version is medium', (r4c.conflicts.find((x) => x.kind === 'C7' && x.a === 'TCK-2' && x.b === 'TCK-4') || {}).severity, 'medium');
    eq('read-only: the version-order scans write nothing', snapAll(), (write(w1, `${MCP_DIR}/package.json`, '{ "name": "x" }\n'), snapAll()));
    // C17 in its other states: idle on an iterating ticket and a gone session on an implementing one
    // are stopped loops; idle on a planning ticket stays low.
    const board5 = { issues: [...board.issues, { key: 'TCK-8', work_status: 'iterating', bound_session_id: 'sid-8' }, { key: 'TCK-9', work_status: 'planning', bound_session_id: 'sid-9' }, { key: 'TCK-10', work_status: 'implementing', bound_session_id: 'sid-10' }] };
    const agents5 = [...agents, { sessionId: 'sid-8', cwd: w7, status: 'idle' }, { sessionId: 'sid-9', cwd: w7, status: 'idle' }];
    const r5 = scan({ repo: w2, board: board5, agents: agents5, npm: '2.12.0', withProcesses: false });
    const c17 = (k) => { const c = r5.conflicts.find((x) => x.kind === 'C17' && x.a === k); return c ? [c.severity, c.evidence.stopped] : null; };
    eq('C17: idle while iterating and gone while implementing are stopped loops; idle while planning is low', [c17('TCK-8'), c17('TCK-10'), c17('TCK-9')], [['medium', true], ['medium', true], ['low', false]]);
    eq('read-only: the later scans write nothing', snapAll(), snap);
    eq('versions compare numerically', [verCmp('2.13.0', '2.12.0') > 0, verCmp('2.11.1', '2.12.0') < 0, verCmp('2.10.0', '2.9.0') > 0], [true, true, true]);
    // C15 through a merge, the way this repository ships: the branch's commit is older than the plan,
    // the merge into main is newer. Main also changed a file before the plan, and the branch synced
    // that in after the plan: main's first-parent line must not count it again. (Last: it moves main.)
    const old3h = new Date(Date.now() - 3 * 3600_000).toISOString();
    const old1h = new Date(Date.now() - 1 * 3600_000).toISOString();
    const dated = (args, when) => {
      const r = git(repo, args, { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when });
      if (!r.ok) throw new Error(`git ${args[0]}: ${r.err}`);
    };
    sh(repo, 'checkout', '-q', '-b', 'ship-x', 'main');
    write(repo, 'src/merged.ts', 'export const m = 1;\n');
    sh(repo, 'add', 'src/merged.ts');
    dated(['commit', '-q', '-m', 'old work'], old3h);
    sh(repo, 'checkout', '-q', 'main');
    write(repo, 'src/early.ts', 'export const e = 1;\n');
    sh(repo, 'add', 'src/early.ts');
    dated(['commit', '-q', '-m', 'main work before the plan'], old3h);
    sh(repo, 'checkout', '-q', 'ship-x');
    dated(['merge', '-q', '--no-ff', '-m', 'sync main in', 'main'], old1h);
    sh(repo, 'checkout', '-q', 'main');
    sh(repo, 'merge', '-q', '--no-ff', '-m', 'ship x', 'ship-x');
    const planMerge = path.join(root, 'plan-merge.md');
    fs.writeFileSync(planMerge, '## Critical files\n- `src/merged.ts`\n- `src/early.ts`\n');
    const old2h = new Date(Date.now() - 2 * 3600_000);
    fs.utimesSync(planMerge, old2h, old2h);
    const rm = scan({ repo, board: { issues: [{ key: 'TCK-20', work_status: 'planning' }] }, agents: [], npm: '2.12.0', plans: { 'TCK-20': planMerge }, withProcesses: false });
    eq('C15: a ship by merge counts, by the date it reached main; a sync merge on the branch does not', rm.conflicts.filter((c) => c.kind === 'C15').map((c) => c.evidence.files), [['src/merged.ts']]);

    // C20: the rows of a saved close check (coord-close.mjs check --all --save).
    const NOW20 = Date.parse('2026-11-15T01:00:00Z');
    const sidN = (n) => `11111111-aaaa-4bbb-8ccc-00000000000${n}`;
    const saved = {
      version: 1, checkedAt: new Date(NOW20 - 10 * 60_000).toISOString(), main: repo,
      followUps: [{ code: 'npm', text: 'MCP 2.18.0 on main is not on npm yet (npm has 2.16.0)' }],
      sessions: [
        { sessionId: sidN(2), name: 'zeta', pid: 2, folder: 'repo-tck-2', state: 'idle', ticket: { key: 'TCK-2', status: 'shipped' }, verdict: 'yes', reasons: [], followUps: [], answer: { verdict: 'yes', at: '2026-11-15T00:40:00.000Z', left: [], stale: false }, askedAt: '2026-11-15T00:39:00.000Z', askable: false, self: false },
        { sessionId: sidN(1), name: 'alpha', pid: 1, folder: 'repo-tck-1', state: 'idle', ticket: { key: 'TCK-1', status: 'shipped' }, verdict: 'no', reasons: [{ code: 'answer-missing', fixer: 'chief', text: 'it has not answered "Can I close the session?" yet' }, { code: 'tabs', fixer: 'chief', text: 'it has 1 Chrome tab open: tab 7 (done)', tabIds: [7] }], followUps: [], answer: null, askedAt: null, askable: true, self: false },
        { sessionId: sidN(3), name: null, pid: 3, folder: 'md-manager', state: 'busy', ticket: null, verdict: 'maybe', reasons: [], followUps: [{ code: 'no-ticket', text: 'it has no ticket, so only the session itself can confirm' }], answer: null, askedAt: null, askable: false, self: true },
        { sessionId: sidN(4), name: 'odd', state: 'idle', ticket: { key: 'not-a-key', status: 'shipped' }, verdict: 'perhaps', reasons: [{ code: 'x', fixer: 'nobody', text: 't' }], followUps: [], askable: 'yes' },
        { sessionId: 'not a session id', verdict: 'yes', reasons: [] },
      ],
      tabs: {
        loop: [
          { id: 7, ticket: 'TCK-1', status: 'shipped', label: 'done', sureOrphan: true, active: false, url: 'http://tck-1.localhost:3701/notes/5?x=secret1', title: 'One', openedBy: null },
          { id: 9, ticket: 'TCK-9', status: 'shipped', label: 'done', sureOrphan: true, active: false, url: 'http://tck-9.localhost:3709/?q=secret9', title: 'Nine', openedBy: null },
          { id: 8, ticket: 'TCK-8', status: 'shipped', label: 'done', sureOrphan: true, active: true, url: 'http://tck-8.localhost:3708/', title: 'Eight', openedBy: null },
        ],
        unowned: [9, 8], otherLocal: 2, nonLocal: 5,
      },
    };
    const rows20 = closeRows(saved, NOW20);
    const row = (a) => rows20.find((r) => r.a === a);
    eq('C20: one low row per session (a = its session id, b empty), sorted by name, and one for the loop tabs no session owns; a bad session id gives none', rows20.map((r) => [r.kind, r.severity, r.a, r.b]), [['C20', 'low', sidN(3), ''], ['C20', 'low', sidN(1), ''], ['C20', 'low', sidN(4), ''], ['C20', 'low', sidN(2), ''], ['C20', 'low', 'chrome-tabs', '']]);
    eq('C20: a session row names it, its ticket and the verdict; the reasons keep who fixes each; the machine items are "after you close"', [row(sidN(1)).detail, row(sidN(1)).evidence.reasons.map((x) => [x.code, x.fixer]), row(sidN(1)).evidence.afterClose, row(sidN(1)).evidence.askable, row(sidN(1)).evidence.checkedAt], ['alpha · TCK-1 shipped: can close: no (2 reasons; it has not answered "Can I close the session?" yet)', [['answer-missing', 'chief'], ['tabs', 'chief']], ['MCP 2.18.0 on main is not on npm yet (npm has 2.16.0)'], true, '2026-11-15T00:50:00.000Z']);
    eq('C20: a session with no ticket is "maybe" with its note; the Chief\'s own session says self', [row(sidN(3)).detail, row(sidN(3)).evidence.ticket, row(sidN(3)).evidence.notes, row(sidN(3)).evidence.self, row(sidN(3)).evidence.askable], ['11111111 · no ticket: can close: maybe', null, ['it has no ticket, so only the session itself can confirm'], true, false]);
    eq('C20: an unknown verdict reads as no, an unknown fixer as the owner, a bad ticket key as none, and only askable: true asks', [row(sidN(4)).evidence.verdict, row(sidN(4)).evidence.reasons[0].fixer, row(sidN(4)).evidence.ticket, row(sidN(4)).evidence.askable], ['no', 'owner', null, false]);
    eq('C20: the answer and askedAt travel with the row', [row(sidN(2)).evidence.answer, row(sidN(2)).evidence.askedAt], [{ verdict: 'yes', at: '2026-11-15T00:40:00.000Z', stale: false }, '2026-11-15T00:39:00.000Z']);
    const tabRow = row('chrome-tabs');
    eq('C20: the tabs row lists only the loop tabs no session owns (tab 7 is alpha\'s), a sure orphan only when not active, and counts the other tabs', [tabRow.evidence.tabs.map((t) => [t.id, t.label, t.sureOrphan, t.place]), tabRow.evidence.sureOrphans, tabRow.evidence.otherLocal, tabRow.evidence.nonLocal, tabRow.evidence.more], [[[8, 'done', false, 'tck-8.localhost:3708'], [9, 'done', true, 'tck-9.localhost:3709']], [9], 2, 5, 0]);
    eq('C20: no tab query and no owned tab\'s address leave this computer', /secret|notes\/5/.test(JSON.stringify(rows20)), false);
    {
      const none = closeRows({ ...saved, tabs: { ...saved.tabs, unowned: [] } }, NOW20).find((r) => r.a === 'chrome-tabs');
      const unread = closeRows({ ...saved, tabs: null }, NOW20).find((r) => r.a === 'chrome-tabs');
      eq('C20: the tabs row is posted on every check: an empty list when every loop tab has an owner, and unreadable when the tabs could not be read', [none?.evidence.tabs, none?.evidence.sureOrphans, none?.evidence.unreadable, none?.evidence.otherLocal, none?.detail, unread?.evidence.unreadable, unread?.evidence.tabs, unread?.evidence.sureOrphans, unread?.evidence.checkedAt, unread?.severity], [[], [], undefined, 2, 'no loop tab in Chrome is left without a session; other tabs: 2 local, 5 not local (not listed)', true, [], [], saved.checkedAt, 'low']);
    }
    eq(`C20: a check older than ${CLOSE_CHECK_MAX_MIN} min, one from the future, no check or a malformed one gives no rows`, [closeRows(saved, NOW20 + (CLOSE_CHECK_MAX_MIN - 11) * 60_000).length, closeRows(saved, NOW20 + (CLOSE_CHECK_MAX_MIN - 9) * 60_000).length, closeRows(saved, NOW20 - 16 * 60_000).length, closeRows(null, NOW20).length, closeRows({ sessions: 'x', checkedAt: saved.checkedAt }, NOW20).length, closeRows({ ...saved, checkedAt: 'soon' }, NOW20).length], [5, 0, 0, 0, 0, 0]);
    eq('C20: a check is shown for exactly 120 minutes: 119 gives rows, 121 gives none', [CLOSE_CHECK_MAX_MIN, closeRows({ ...saved, checkedAt: new Date(NOW20 - 119 * 60_000).toISOString() }, NOW20).length, closeRows({ ...saved, checkedAt: new Date(NOW20 - 121 * 60_000).toISOString() }, NOW20).length], [120, 5, 0]);
    {
      const kept = { id: 31, ticket: 'TCK-31', status: 'ready_to_merge', label: 'left-for-you', sureOrphan: false, active: false, url: 'http://tck-31.localhost:3731/', title: 'Kept', openedBy: null };
      const tr = closeRows({ ...saved, tabs: { ...saved.tabs, loop: [...saved.tabs.loop, kept], unowned: [9, 8, 31] } }, NOW20).find((r) => r.a === 'chrome-tabs');
      eq('C20: an unowned tab that is not active but no sure orphan (left for your check) is listed, never a sure orphan', [tr.evidence.tabs.map((t) => [t.id, t.sureOrphan]), tr.evidence.sureOrphans], [[[8, false], [9, true], [31, false]], [9]]);
      const leak = { id: 41, ticket: 'TCK-41', status: 'shipped', label: 'done', sureOrphan: true, active: false, url: 'http://user:pw@tck-41.localhost:3741/notes/7?q=1#frag', title: 't', openedBy: null };
      const lr = closeRows({ ...saved, tabs: { ...saved.tabs, loop: [leak], unowned: [41] } }, NOW20).find((r) => r.a === 'chrome-tabs');
      eq('C20: a tab place keeps the host, the port and the path: no user name, password, query or fragment', lr.evidence.tabs[0].place, 'tck-41.localhost:3741/notes/7');
      const crowded = { ...saved.sessions[1], name: 'n'.repeat(9000), reasons: Array.from({ length: 20 }, (_, i) => ({ code: 'process', fixer: 'chief', text: `a process runs from md-manager-tck-1: pid ${1000 + i} ${'x'.repeat(300)}` })) };
      const cr = closeRows({ ...saved, sessions: [crowded], tabs: null }, NOW20)[0];
      eq('C20: 20 long reasons and a 9000-character name: 8 reasons kept (12 counted in more), the name cut to 60, inside the server limits', [cr.evidence.reasons.length, cr.evidence.more, cr.evidence.name.length, cr.evidence.reasons.every((r) => Array.from(r.text).length <= 160), JSON.stringify(cr.evidence).length <= EVIDENCE_LIMITS.chars, evidenceSize(cr.evidence).nodes <= EVIDENCE_LIMITS.nodes], [8, 12, 60, true, true, true]);
    }
    eq('C20: the same saved check gives the same rows', JSON.stringify(closeRows(saved, NOW20)) === JSON.stringify(closeRows(JSON.parse(JSON.stringify(saved)), NOW20)), true);
    const s20 = scan({ repo, board: { issues: [] }, agents: [], npm: '2.12.0', withProcesses: false, closeCheck: saved, now: NOW20 });
    eq('C20: scan posts exactly these rows, and says when the check was made', [JSON.stringify(s20.conflicts.filter((c) => c.kind === 'C20')) === JSON.stringify(rows20), s20.close], [true, { checkedAt: saved.checkedAt, rows: 5 }]);
    eq('C20: no saved check, no rows', scan({ repo, board: { issues: [] }, agents: [], npm: '2.12.0', withProcesses: false }).conflicts.filter((c) => c.kind === 'C20').length, 0);

    // C20 with hostile text: VS16, ZWJ, NUL, a right-to-left override, line breaks, emoji at the cut, 40 tabs with 2 KB addresses.
    const hostile = {
      ...saved,
      sessions: [{ ...saved.sessions[1], name: 'al‍pha️\u0000', reasons: [{ code: 'x​', fixer: 'chief', text: `line\nbreak ‮evil ${'\u{1F600}'.repeat(200)}` }] }],
      tabs: {
        loop: Array.from({ length: 40 }, (_, i) => ({ id: 100 + i, ticket: `TCK-${i + 1}`, status: 'shipped', label: 'done', sureOrphan: true, active: false, url: `http://tck-${i + 1}.localhost:${3700 + i}/${'p'.repeat(2048)}?q=${'x'.repeat(100)}`, title: `Tab \u{1F469}‍\u{1F4BB}️ ${i} ${'é'.repeat(100)}`, openedBy: null })),
        unowned: Array.from({ length: 40 }, (_, i) => 100 + i), otherLocal: 0, nonLocal: 0,
      },
    };
    const hr = closeRows(hostile, NOW20);
    const strings = [];
    const walk = (v) => { if (typeof v === 'string') strings.push(v); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { strings.push(k); walk(x); } };
    for (const r of hr) { walk(r.evidence); strings.push(r.detail, r.a); }
    eq('C20: no string holds a control or invisible character (the server\'s UNSAFE_TEXT_RE)', strings.filter((t) => /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(t)), []);
    eq('C20: every row fits the server limits (8000 characters, 500 values, depth 6, a detail of 1 to 1000 characters)', hr.map((r) => { const z = evidenceSize(r.evidence); return z.chars <= EVIDENCE_LIMITS.chars && z.nodes <= EVIDENCE_LIMITS.nodes && z.depth <= EVIDENCE_LIMITS.depth && r.detail.length >= 1 && r.detail.length <= 1000; }), [true, true]);
    const ht = hr.find((r) => r.a === 'chrome-tabs');
    eq('C20: 40 tabs with 2 KB addresses: listed plus more is 40, every sure orphan id is kept, places are short and without a query', [ht.evidence.tabs.length + ht.evidence.more, ht.evidence.sureOrphans.length, ht.evidence.tabs.every((t) => t.place.length <= 60 && !t.place.includes('?')), ht.evidence.tabs.length > 0], [40, 40, true, true]);
    // The worst text a tab can carry after the caps: emoji titles, labels and statuses (2 UTF-16 units each) and quotes (escaped in JSON).
    const worst = { ...saved, tabs: { loop: Array.from({ length: 40 }, (_, i) => ({ id: 2000 + i, ticket: `TCK-${123456789 - i}`, status: '\u{1F600}'.repeat(30), label: '"\u{1F4A5}'.repeat(15), sureOrphan: true, active: false, url: `http://tck-${i + 1}.localhost:3700/${'\u{1F600}'.repeat(80)}`, title: '"\u{1F469}'.repeat(30), openedBy: null })), unowned: Array.from({ length: 40 }, (_, i) => 2000 + i), otherLocal: 0, nonLocal: 0 } };
    const worstRow = closeRows(worst, NOW20).find((r) => r.a === 'chrome-tabs');
    eq('C20: the worst tab text still fits the server limits: tabs are dropped from the end of the list and counted in more', [JSON.stringify(worstRow.evidence).length <= EVIDENCE_LIMITS.chars, evidenceSize(worstRow.evidence).nodes <= EVIDENCE_LIMITS.nodes, worstRow.evidence.tabs.length < 30, worstRow.evidence.tabs.length + worstRow.evidence.more, worstRow.evidence.sureOrphans.length], [true, true, true, 40, 40]);
    eq('C20: a ticket key longer than 9 digits is no ticket', closeRows({ ...saved, sessions: [{ ...saved.sessions[1], ticket: { key: 'TCK-1234567890', status: 'shipped' } }] }, NOW20)[0].evidence.ticket, null);
    eq('C20: a cut never leaves half of a surrogate pair', strings.some((t) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(t)), false);
    eq('C20: clean keeps visible text and cuts by character', [clean('a‍b️c', 10), clean('\u{1F600}\u{1F600}\u{1F600}', 2), clean('x\ny', 5)], ['abc', '\u{1F600}…', 'x y']);

    // C20 through the command line: the default file under the Claude folder, or --close-check; the watcher passes neither, so it reads the same file.
    const cfg20 = path.join(root, 'cfg20');
    fs.mkdirSync(path.join(cfg20, 'coord'), { recursive: true });
    const live = { ...saved, checkedAt: new Date(Date.now() - 60_000).toISOString() };
    fs.writeFileSync(path.join(cfg20, 'coord', 'close-check.json'), JSON.stringify(live));
    const other = path.join(root, 'other-check.json');
    fs.writeFileSync(other, JSON.stringify({ ...live, sessions: [live.sessions[0]], tabs: null }));
    const boardFile = path.join(root, 'board20.json');
    fs.writeFileSync(boardFile, JSON.stringify({ issues: [] }));
    fs.writeFileSync(path.join(root, 'no-agents.json'), '[]');
    const cli = (...extra) => {
      const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--board', boardFile, '--repo', repo, '--agents', path.join(root, 'no-agents.json'), '--npm-latest', '2.12.0', '--json', ...extra], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: cfg20 }, timeout: 120_000 });
      try { return JSON.parse(r.stdout).conflicts.filter((c) => c.kind === 'C20').map((c) => c.a); } catch { return `exit ${r.status}: ${r.stderr.slice(0, 200)}`; }
    };
    eq('C20 CLI: the default ~/.claude/coord/close-check.json, or the file --close-check names', [cli(), cli('--close-check', other), cli('--close-check', path.join(root, 'missing.json'))], [[sidN(3), sidN(1), sidN(4), sidN(2), 'chrome-tabs'], [sidN(2), 'chrome-tabs'], []]);
    // C21 through the command line (the scan the Chief and the watcher run): it looks with the real facts and saves its samples under the Claude folder.
    { const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--board', boardFile, '--repo', repo, '--agents', path.join(root, 'no-agents.json'), '--npm-latest', '2.12.0', '--json'], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: cfg20, COORD_HOT_SAMPLES: '' }, timeout: 120_000 });
      let j = null; try { j = JSON.parse(r.stdout); } catch { /* reported below */ }
      eq('C21 CLI: the scan looks for hot orphans on this machine and saves its samples to <Claude folder>/coord/cpu-samples.json', [Boolean(j && j.hot && j.hot.error === null && typeof j.hot.rows === 'number'), fs.existsSync(path.join(cfg20, 'coord', 'cpu-samples.json'))], [true, true]);
      eq('C21 CLI: the default look is on the main checkout of --repo (so ticket worktrees count)', j && j.hot && j.hot.repo, repo); }
    const watchSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'coord-watch.mjs'), 'utf8');
    eq('C20: the watcher runs this scan without --close-check, so it reads the same default file as the Chief', [watchSrc.includes("[path.join(here, 'coord-scan.mjs'), '--board', boardFile, '--repo', repo, '--requests', requestsFile, ...(space ? ['--space', space] : []), '--json']"), watchSrc.includes('scanArgv(HERE, boardFile, args.repo, requestsFile, args.space)'), watchSrc.includes('close-check')], [true, true, false]);

    // Another user's repository: default branch master, the main checkout on a branch of its own, no md-manager package.
    {
      const pr = path.join(root, 'plain case'); fs.mkdirSync(pr);
      const p = path.join(pr, 'shop'); fs.mkdirSync(p); sh(p, 'init', '-q', '-b', 'master'); sh(p, 'config', 'user.email', 't@t'); sh(p, 'config', 'user.name', 't'); sh(p, 'config', 'commit.gpgsign', 'false');
      write(p, 'a.txt', 'a\n'); write(p, 'package-lock.json', '{}\n'); sh(p, 'add', '-A'); sh(p, 'commit', '-q', '-m', 'base');
      const wt = (n) => { const w = path.join(pr, `shop-tck-${n}`); sh(p, 'worktree', 'add', '-q', '-b', `loop/tck-${n}`, w, 'master'); write(w, 'package-lock.json', `{"n":${n}}\n`); write(w, 'scripts/phase75-x.sql', 'CREATE TABLE t (id int);\n'); sh(w, 'add', '-A'); sh(w, 'commit', '-q', '-m', `t${n}`); return w; };
      wt(1); wt(2);
      sh(p, 'checkout', '-q', '-b', 'my-idea'); write(p, 'idea.txt', 'x\n'); sh(p, 'add', '-A'); sh(p, 'commit', '-q', '-m', 'idea');
      const boardP = { issues: [1, 2].map((n) => ({ key: `TCK-${n}`, work_status: 'implementing' })) };
      let asked = 0;
      const rP = scan({ repo: p, board: boardP, agents: [], npm: () => { asked++; return '1.0.0'; }, withProcesses: false });
      eq('plain: without a remote, the tickets are measured against the local default branch, not the branch that is checked out', [rP.kind, rP.main.ref, rP.tickets.map((t) => [t.key, t.committed, t.behind])], ['plain', 'master', [['TCK-1', ['package-lock.json', 'scripts/phase75-x.sql'], 0], ['TCK-2', ['package-lock.json', 'scripts/phase75-x.sql'], 0]]]);
      eq('plain: shared files are found, md-manager\'s own rules are off, and npm is not asked', [rP.conflicts.some((c) => c.kind === 'C2'), rP.conflicts.filter((c) => MD_MANAGER_ONLY_KINDS.includes(c.kind)).length, asked], [true, 0, 0]);
      const origin = path.join(pr, 'origin.git'); sh(pr, 'init', '-q', '--bare', '-b', 'master', origin); sh(p, 'remote', 'add', 'origin', origin); sh(p, 'push', '-q', 'origin', 'master'); sh(p, 'fetch', '-q', 'origin');
      eq('plain: with a remote, they are measured against origin', scan({ repo: p, board: boardP, agents: [], npm: null, withProcesses: false }).main.ref, 'origin/master');
    }
    // TCK-2000: the base is origin/<branch>. The main checkout's own main lags behind it here, as on
    // 2026-12-06 (18 commits), when every ticket cut from origin/main showed main's newer files as its own.
    {
      const rr = path.join(root, 'remote-case'); fs.mkdirSync(rr);
      const cfg = (d) => { sh(d, 'config', 'user.email', 't@t'); sh(d, 'config', 'user.name', 't'); sh(d, 'config', 'commit.gpgsign', 'false'); };
      const origin = path.join(rr, 'origin.git'); sh(rr, 'init', '-q', '--bare', '-b', 'main', origin);
      const m = path.join(rr, 'md'); fs.mkdirSync(m); sh(m, 'init', '-q', '-b', 'main'); cfg(m);
      write(m, '.gitmodules', '[submodule "md-manager-mcp-server"]\n\tpath = md-manager-mcp-server\n\turl = ../mcp\n'); fs.appendFileSync(path.join(m, '.git', 'info', 'exclude'), '.gitmodules\n');
      write(m, 'a.txt', 'a\n'); sh(m, 'add', '-A'); sh(m, 'commit', '-q', '-m', 'base');
      sh(m, 'remote', 'add', 'origin', origin); sh(m, 'push', '-q', 'origin', 'main'); sh(m, 'fetch', '-q', 'origin');
      // Two ships reach origin from elsewhere. The main checkout fetches them but does not pull.
      const other = path.join(rr, 'other'); sh(rr, 'clone', '-q', origin, other); cfg(other);
      write(other, 'b.txt', 'b\n'); sh(other, 'add', '-A'); sh(other, 'commit', '-q', '-m', 'ship b');
      write(other, 'c/d.txt', 'd\n'); sh(other, 'add', '-A'); sh(other, 'commit', '-q', '-m', 'ship d'); sh(other, 'push', '-q', 'origin', 'main');
      sh(m, 'fetch', '-q', 'origin');
      // TCK-21 is cut from origin/main with no commits of its own; TCK-22 adds one file.
      const t21 = path.join(rr, 'md-tck-21'); sh(m, 'worktree', 'add', '-q', '-b', 'loop/tck-21', t21, 'origin/main');
      const t22 = path.join(rr, 'md-tck-22'); sh(m, 'worktree', 'add', '-q', '-b', 'loop/tck-22', t22, 'origin/main');
      write(t22, 'e.txt', 'e\n'); sh(t22, 'add', '-A'); sh(t22, 'commit', '-q', '-m', 'own');
      const b2 = { issues: [{ key: 'TCK-21', work_status: 'implementing' }, { key: 'TCK-22', work_status: 'implementing' }] };
      const board2File = path.join(rr, 'board.json'); fs.writeFileSync(board2File, JSON.stringify(b2)); fs.writeFileSync(path.join(rr, 'no-agents.json'), '[]');
      const cli = (...extra) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--board', board2File, '--repo', m, '--agents', path.join(rr, 'no-agents.json'), '--npm-latest', '2.12.0', ...extra], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(rr, 'cfg'), COORD_HOT_SAMPLES: '' }, timeout: 120_000 });
      const refsM = () => git(m, ['for-each-ref', '--format=%(refname) %(objectname)']).out;
      const run = (extra = {}) => scan({ repo: m, board: b2, agents: [], npm: null, withProcesses: false, ...extra });
      const tk = (res, k) => res.tickets.find((x) => x.key === k);
      const r2 = run();
      eq('base: local main is 2 commits behind origin/main (the fixture)', Number(git(m, ['rev-list', '--count', 'main..origin/main']).out), 2);
      eq('base: a ticket on origin/main with no commits of its own shows 0 committed files and 0 behind', [tk(r2, 'TCK-21').committed, tk(r2, 'TCK-21').behind, r2.main.ref, r2.main.baseNote], [[], 0, 'origin/main', null]);
      eq('base: a ticket with one commit of its own shows only its own file', [tk(r2, 'TCK-22').committed, tk(r2, 'TCK-22').behind], [['e.txt'], 0]);
      eq('base: two tickets cut from origin/main share no file, so no C2, C3 or C16 row', r2.conflicts.filter((c) => ['C2', 'C3', 'C16'].includes(c.kind)).map((c) => c.kind), []);
      eq('base: the report names the ref it measured against', report(r2).split('\n')[0].includes('(measured against origin/main)'), true);
      const rOld = run({ base: 'main' });
      eq('base: --base main measures against the local main, where main\'s newer files count as the ticket\'s (the old behavior)', [tk(rOld, 'TCK-21').committed.sort(), rOld.main.ref], [['b.txt', 'c/d.txt'], 'main']);
      let bad = null; try { run({ base: 'no-such-ref' }); } catch (e) { bad = e.message; }
      eq('base: a --base that is not a commit is refused', Boolean(bad && bad.includes('is not a commit')), true);
      {
        // TCK-1907: one space's tickets. A Acme (study) ticket maps to its study worktree by the Jira key its
        // branch or folder names, is measured against the base its Fix version names, and md-manager's own rules are off.
        sh(other, 'checkout', '-q', '-b', 'dev/14.x.x'); write(other, 'd14.txt', 'd\n'); sh(other, 'add', '-A'); sh(other, 'commit', '-q', '-m', 'dev 14');
        sh(other, 'push', '-q', 'origin', 'dev/14.x.x'); sh(other, 'checkout', '-q', 'main'); sh(m, 'fetch', '-q', 'origin');
        const s30 = path.join(rr, 'md-ABC-555'); sh(m, 'worktree', 'add', '-q', '-b', 'study/ABC-555-order-loops', s30, 'origin/dev/14.x.x');
        write(s30, 'shared.txt', 'x\n'); write(s30, 'package-lock.json', '{}\n'); sh(s30, 'add', '-A'); sh(s30, 'commit', '-q', '-m', 'fix');
        const s31 = path.join(rr, 'md-XYZ-9'); sh(m, 'worktree', 'add', '-q', '-b', 'wip-31', s31, 'origin/main');
        write(s31, 'shared.txt', 'y\n'); sh(s31, 'add', '-A'); sh(s31, 'commit', '-q', '-m', 'other');
        const t23 = path.join(rr, 'md-tck-23'); sh(m, 'worktree', 'add', '-q', '-b', 'loop/tck-23', t23, 'origin/main');
        write(t23, 'package-lock.json', '{}\n'); sh(t23, 'add', '-A'); sh(t23, 'commit', '-q', '-m', 'lock');
        // The base moves on after the study worktree was cut (main does not): the ticket is behind its base, not behind main.
        sh(other, 'checkout', '-q', 'dev/14.x.x'); write(other, 'd14b.txt', 'later\n'); write(other, 'shared.txt', 'base\n'); write(other, 'c14/later.txt', 'l\n'); sh(other, 'add', '-A'); sh(other, 'commit', '-q', '-m', 'dev 14 later');
        sh(other, 'push', '-q', 'origin', 'dev/14.x.x'); sh(other, 'checkout', '-q', 'main'); sh(m, 'fetch', '-q', 'origin');
        const profiles = parseProfiles({ version: 1, hosts: {}, spaces: { Acme: { kind: 'study', repo: m, fixVersions: [{ names: ['APP 12.4'], base: 'dev/14.x.x' }] } } }).profiles;
        const bL = { issues: [
          { key: 'TCK-30', work_status: 'implementing', space: 'Acme', space_id: 3, title: 'ABC-555: order loops', refs: { jira: [{ key: 'ABC-555', fix_versions: ['APP 12.4'] }] } },
          { key: 'TCK-31', work_status: 'implementing', space: 'Acme', space_id: 3, title: 'XYZ-9 / ABC-1: a clone', refs: null },
          { key: 'TCK-23', work_status: 'implementing', space: 'Noesis', space_id: null, title: 'a Noesis ticket' },
        ] };
        const rL = run({ board: bL, space: 'Acme', profiles });
        const t30 = tk(rL, 'TCK-30');
        const t31 = tk(rL, 'TCK-31');
        eq('space: only the space\'s tickets are scanned, and the result names the space and its kind', [rL.tickets.map((t) => t.key), rL.space, rL.kind, rL.spaceNote], [['TCK-30', 'TCK-31'], 'Acme', 'study', null]);
        eq('space: a study worktree maps by the Jira key of its branch, or of its folder', [t30.worktree, t30.mapBy, t31.worktree, t31.mapBy], [s30, 'jira', s31, 'jira']);
        eq('space: each ticket is measured against the base its Fix version names (dev 14\'s own files are not the ticket\'s, and it is behind dev 14, not main)', [t30.baseRef, t30.committed.sort(), t30.behind, rL.conflicts.filter((c) => c.kind === 'C16' && c.a === 'TCK-30').map((c) => c.detail.startsWith('1 commit(s) behind origin/dev/14.x.x'))], ['origin/dev/14.x.x', ['package-lock.json', 'shared.txt'], 1, [true]]);
        eq('space: the files the base changed and the merge into the base are measured against the base too', [t30.mainMovedOn, t30.mainConflicts], [['shared.txt'], ['shared.txt']]);
        eq('space: a ticket with no Fix version is measured against the main ref, and its row says why', [t31.baseRef, /no Jira Fix version.*measured against origin\/main/.test(t31.baseNote || ''), t31.committed], ['origin/main', true, ['shared.txt']]);
        const kindsL = [...new Set(rL.conflicts.map((c) => c.kind))];
        eq('space: md-manager\'s own rules are off in a study space (no C12), the others stay (C2)', [kindsL.includes('C2'), kindsL.filter((k) => MD_MANAGER_ONLY_KINDS.includes(k))], [true, []]);
        const rN = run({ board: bL, space: 'default', profiles });
        eq('space: "default" scans the default space with md-manager\'s rules (C12 for its lockfile)', [rN.tickets.map((t) => t.key), rN.kind, rN.conflicts.some((c) => c.kind === 'C12' && c.a === 'TCK-23')], [['TCK-23'], 'md-manager', true]);
        const r3id = run({ board: bL, space: '3', profiles });
        eq('space: an id resolves to the space\'s own profile (its kind and its Jira mapping)', [r3id.kind, tk(r3id, 'TCK-30').worktree, tk(r3id, 'TCK-30').mapBy], ['study', s30, 'jira']);
        eq('space: an id names the same space; a space no row names scans nothing and says so', [run({ board: bL, space: '3', profiles }).tickets.map((t) => t.key), run({ board: bL, space: 'Nowhere', profiles }).tickets.length, /--space Nowhere: no ticket of the board is in that space/.test(run({ board: bL, space: 'Nowhere', profiles }).spaceNote || '')], [['TCK-30', 'TCK-31'], 0, true]);
        const rAll = run({ board: bL });
        eq('space: without --space every ticket is scanned as md-manager, and a study folder maps to no ticket (as before)', [rAll.tickets.map((t) => t.key).sort(), rAll.kind, rAll.space, tk(rAll, 'TCK-30').worktree], [['TCK-23', 'TCK-30', 'TCK-31'], 'md-manager', null, null]);
        // The command line: --space with --profiles takes the space's repository when --repo is not given.
        const bLFile = path.join(rr, 'board-acme.json'); fs.writeFileSync(bLFile, JSON.stringify(bL));
        const profFile = path.join(rr, 'profiles.json'); fs.writeFileSync(profFile, JSON.stringify({ version: 1, hosts: {}, spaces: { Acme: { kind: 'study', repo: m, fixVersions: [{ names: ['APP 12.4'], base: 'dev/14.x.x' }] } } }));
        const cliL = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--board', bLFile, '--agents', path.join(rr, 'no-agents.json'), '--npm-latest', '2.12.0', '--space', 'Acme', '--profiles', profFile, '--json'], { cwd: rr, encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(rr, 'cfg'), COORD_HOT_SAMPLES: '', COORD_ABSENT_FILE: '' }, timeout: 120_000 });
        let jL = null; try { jL = JSON.parse(cliL.stdout); } catch { /* reported below */ }
        eq('space CLI: --space and --profiles scan the space in its profile\'s repository', [cliL.status, jL && jL.main.path, jL && jL.tickets.map((t) => t.key)], [0, m, ['TCK-30', 'TCK-31']]);
        const cliEnv = { ...process.env, CLAUDE_CONFIG_DIR: path.join(rr, 'cfg'), COORD_HOT_SAMPLES: '', COORD_ABSENT_FILE: '' };
        const cliId = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--board', bLFile, '--agents', path.join(rr, 'no-agents.json'), '--npm-latest', '2.12.0', '--space', '3', '--profiles', profFile, '--json'], { cwd: rr, encoding: 'utf8', env: cliEnv, timeout: 120_000 });
        let jId = null; try { jId = JSON.parse(cliId.stdout); } catch { /* reported below */ }
        eq('space CLI: an id finds the space\'s profile, and with it its repository', [cliId.status, jId && jId.main.path, jId && jId.kind], [0, m, 'study']);
        // The board may also be a plain array of rows (the header allows both forms).
        const bLArrFile = path.join(rr, 'board-acme-array.json'); fs.writeFileSync(bLArrFile, JSON.stringify(bL.issues));
        const cliArr = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--board', bLArrFile, '--agents', path.join(rr, 'no-agents.json'), '--npm-latest', '2.12.0', '--space', '3', '--profiles', profFile, '--json'], { cwd: rr, encoding: 'utf8', env: cliEnv, timeout: 120_000 });
        let jArr = null; try { jArr = JSON.parse(cliArr.stdout); } catch { /* reported below */ }
        eq('space CLI: with a plain-array board, an id resolves too, and the profile gives the repository', [cliArr.status, jArr && jArr.main.path, jArr && jArr.space, jArr && jArr.tickets.map((t) => t.key)], [0, m, 'Acme', ['TCK-30', 'TCK-31']]);
        const cliBare = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--board', bLFile, '--repo', m, '--space', '--json'], { encoding: 'utf8', env: cliEnv, timeout: 120_000 });
        eq('space CLI: --space with no value is refused (exit 2)', cliBare.status, 2);
        fs.writeFileSync(path.join(rr, 'broken-profiles.json'), '{');
        const cliBad = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--board', bLFile, '--repo', m, '--space', 'Acme', '--profiles', path.join(rr, 'broken-profiles.json'), '--json'], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(rr, 'cfg'), COORD_HOT_SAMPLES: '', COORD_ABSENT_FILE: '' }, timeout: 120_000 });
        eq('space CLI: a broken profiles file with --space stops the scan (exit 2)', [cliBad.status, /coord-scan: .*profiles/.test(cliBad.stderr)], [2, true]);
        const cliNoSpace = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--board', bLFile, '--repo', m, '--agents', path.join(rr, 'no-agents.json'), '--npm-latest', '2.12.0', '--profiles', path.join(rr, 'broken-profiles.json'), '--json'], { encoding: 'utf8', env: cliEnv, timeout: 120_000 });
        eq('space CLI: without --space the profiles file is not read, so a broken one changes nothing', cliNoSpace.status, 0);
        // More of the Jira mapping and the base, on a second board of the same space.
        const s40 = path.join(rr, 'md-ABC-77'); sh(m, 'worktree', 'add', '-q', '-b', 'study/ABC-77-crash', s40, 'origin/dev/14.x.x');
        const s41 = path.join(rr, 'md-XYZ-61'); sh(m, 'worktree', 'add', '-q', '-b', 'wip-61', s41, 'origin/main');
        const plan37 = path.join(rr, 'plan-37.md');
        fs.writeFileSync(plan37, '# Plan\n\n## Critical files\n- `c14/later.txt`\n');
        const hourAgo = new Date(Date.now() - 3600_000);
        fs.utimesSync(plan37, hourAgo, hourAgo);
        const profiles2 = parseProfiles({ version: 1, hosts: {}, spaces: { Acme: { kind: 'study', repo: m, fixVersions: [{ names: ['APP 12.4'], base: 'dev/14.x.x' }, { names: ['APP 13'], base: 'dev/13.x.x' }] } } }).profiles;
        const L = (o) => ({ work_status: 'implementing', space: 'Acme', space_id: 3, ...o });
        const bL2 = { issues: [
          bL.issues[0], bL.issues[1],
          L({ key: 'TCK-35', title: 'a ticket named by its worktree field', worktree: s30 }),
          L({ key: 'TCK-36', title: 'ABC-36: an old version', refs: { jira: [{ key: 'ABC-36', fix_versions: ['APP 13'] }] } }),
          L({ key: 'TCK-37', work_status: 'planning', title: 'ABC-37: a plan', refs: { jira: [{ key: 'ABC-37', fix_versions: ['APP 12.4'] }] } }),
          L({ key: 'TCK-40', title: 'Fix the ABC-77 crash' }),
          L({ key: 'TCK-41', title: 'ABC-60 / XYZ-61: a clone' }),
        ] };
        const r2b = run({ board: bL2, space: 'Acme', profiles: profiles2, plans: { 'TCK-37': plan37 } });
        eq('space: a ticket whose only key is in the middle of its title maps by that key, as coord-start names its worktree', [tk(r2b, 'TCK-40').worktree, tk(r2b, 'TCK-40').mapBy], [s40, 'jira']);
        eq('space: a worktree named by a key that is not the ticket\'s first still maps', [tk(r2b, 'TCK-41').worktree, tk(r2b, 'TCK-41').mapBy], [s41, 'jira']);
        const c2 = r2b.conflicts.filter((c) => c.kind === 'C2').map((c) => [c.a, c.b]);
        eq('space: a Jira-mapped ticket leads its worktree before a ticket mapped by its worktree field (C2 pairs the lead, never TCK-35)', [r2b.conflicts.some((c) => c.kind === 'C13' && [c.a, c.b].includes('TCK-35')), c2.some(([a, b]) => a === 'TCK-30' && b === 'TCK-31'), c2.some((pair) => pair.includes('TCK-35'))], [true, true, false]);
        eq('space: a base that is not fetched is measured against the main ref, and its row says so', [tk(r2b, 'TCK-36').baseRef, /origin\/dev\/13\.x\.x is not fetched \(measured against origin\/main\)/.test(tk(r2b, 'TCK-36').baseNote || '')], ['origin/main', true]);
        eq('space: C15 reads the base\'s history: the base changed a file the plan names', r2b.conflicts.filter((c) => c.kind === 'C15').map((c) => [c.a, c.evidence.files]), [['TCK-37', ['c14/later.txt']]]);
      }
      // origin moves on again and is fetched: both tickets are now behind origin/main.
      write(other, 'f.txt', 'f\n'); sh(other, 'add', '-A'); sh(other, 'commit', '-q', '-m', 'ship f'); sh(other, 'push', '-q', 'origin', 'main'); sh(m, 'fetch', '-q', 'origin');
      const refsBefore3 = refsM();
      const r3 = run();
      eq('base: after origin/main moves, C16 counts the commits behind origin/main', [tk(r3, 'TCK-21').behind, r3.conflicts.filter((c) => c.kind === 'C16' && c.a === 'TCK-21').map((c) => c.detail.startsWith('1 commit(s) behind origin/main'))], [1, [true]]);
      eq('base: the scan changed no ref', refsM(), refsBefore3);
      // origin moves again, and this time the main checkout does not fetch: a scan that fetched would see it.
      write(other, 'h.txt', 'h\n'); sh(other, 'add', '-A'); sh(other, 'commit', '-q', '-m', 'ship h'); sh(other, 'push', '-q', 'origin', 'main');
      const fetchHead = path.join(git(m, ['rev-parse', '--path-format=absolute', '--git-common-dir']).out, 'FETCH_HEAD');
      const fetchHeadBefore = fs.readFileSync(fetchHead, 'utf8');
      const originBefore = git(m, ['rev-parse', 'refs/remotes/origin/main']).out;
      const rNoFetch = run();
      eq('base: the scan fetches nothing: origin/main, FETCH_HEAD and the base stay where the last fetch left them', [git(m, ['rev-parse', 'refs/remotes/origin/main']).out, fs.readFileSync(fetchHead, 'utf8') === fetchHeadBefore, rNoFetch.main.base, tk(rNoFetch, 'TCK-21').behind], [originBefore, true, originBefore, 1]);
      let jNoFetch = null; try { jNoFetch = JSON.parse(cli('--json').stdout); } catch { /* reported below */ }
      eq('base CLI: the command line fetches nothing either', [jNoFetch && jNoFetch.main.base, git(m, ['rev-parse', 'refs/remotes/origin/main']).out, fs.readFileSync(fetchHead, 'utf8') === fetchHeadBefore], [originBefore, originBefore, true]);
      sh(m, 'fetch', '-q', 'origin');
      // origin ships a phase file and a planned file; the main checkout fetches them but its disk has neither.
      write(other, 'scripts/phase90-main.sql', 'CREATE TABLE m (id int);\n'); write(other, 'c/g.txt', 'g\n');
      sh(other, 'add', '-A'); sh(other, 'commit', '-q', '-m', 'ship phase90 and g'); sh(other, 'push', '-q', 'origin', 'main'); sh(m, 'fetch', '-q', 'origin');
      write(t22, 'scripts/phase90-mine.sql', 'CREATE TABLE mine (id int);\n'); write(t22, 'c/g.txt', 'mine\n'); sh(t22, 'add', '-A'); sh(t22, 'commit', '-q', '-m', 'mine');
      const planFile = path.join(rr, 'plan23.md'); write(rr, 'plan23.md', '## Critical files\n- `c/g.txt`\n');
      const hourAgo = new Date(Date.now() - 3600_000); fs.utimesSync(planFile, hourAgo, hourAgo);
      const b6 = { issues: [...b2.issues, { key: 'TCK-23', work_status: 'planning' }] };
      const r6 = scan({ repo: m, board: b6, agents: [], npm: null, withProcesses: false, plans: { 'TCK-23': planFile } });
      eq('base: main\'s phase files come from origin/main, so a phase number taken there is a C4 against main', [r6.conflicts.filter((c) => c.kind === 'C4').map((c) => [c.a, c.b]), r6.main.nextPhase, fs.existsSync(path.join(m, 'scripts'))], [[['main', 'TCK-22']], 91, false]);
      eq('base: C16 measures behind, the files main changed and the merge conflicts against origin/main', r6.conflicts.filter((c) => c.kind === 'C16' && c.a === 'TCK-22').map((c) => [c.severity, c.evidence.behind, c.evidence.files, c.evidence.mainConflicts]), [['high', 3, ['c/g.txt'], ['c/g.txt']]]);
      eq('base: C15 reads the ships on origin/main, which the main checkout has not pulled', r6.conflicts.filter((c) => c.kind === 'C15').map((c) => [c.a, c.evidence.files]), [['TCK-23', ['c/g.txt']]]);
      // --base HEAD is the main checkout's own HEAD (local main, behind origin), never each worktree's own HEAD.
      const rHead = run({ base: 'HEAD' });
      eq('base: --base HEAD is resolved in the main checkout, so main\'s newer files count as the ticket\'s', [rHead.main.ref, rHead.main.base === git(m, ['rev-parse', 'HEAD']).out, tk(rHead, 'TCK-21').committed.sort()], ['HEAD', true, ['b.txt', 'c/d.txt']]);
      // A detached main checkout without origin/HEAD is measured against origin/main.
      sh(m, 'remote', 'set-head', 'origin', '-d'); sh(m, 'checkout', '-q', '--detach', 'main');
      const rNoHead = run();
      eq('base: a detached main checkout without origin/HEAD is measured against origin/main', [rNoHead.main.ref, tk(rNoHead, 'TCK-22').committed], ['origin/main', ['c/g.txt', 'e.txt', 'scripts/phase90-mine.sql']]);
      // A detached main checkout is measured against origin/HEAD.
      sh(m, 'checkout', '-q', 'main'); sh(m, 'remote', 'set-head', 'origin', 'main'); sh(m, 'checkout', '-q', '--detach', 'main');
      const r4 = run();
      eq('base: a detached main checkout is measured against origin/HEAD', [r4.main.ref, tk(r4, 'TCK-22').committed], ['origin/HEAD', ['c/g.txt', 'e.txt', 'scripts/phase90-mine.sql']]);
      // With no origin ref at all, the local branch is used, and the result says so.
      sh(m, 'checkout', '-q', 'main'); sh(m, 'remote', 'remove', 'origin');
      const r5 = run();
      eq('base: with no origin ref, the local main is used and the result says so', [r5.main.ref, Boolean(r5.main.baseNote && r5.main.baseNote.startsWith('no origin ref for main')), report(r5).split('\n')[0].includes(`(measured against main: ${r5.main.baseNote})`)], ['main', true, true]);
      // A detached main checkout with no origin at all uses its own HEAD, resolved in the main checkout.
      sh(m, 'checkout', '-q', '--detach', 'main');
      const rDetLocal = run();
      eq('base: a detached main checkout with no origin uses its own HEAD and says so', [rDetLocal.main.ref, rDetLocal.main.baseNote, tk(rDetLocal, 'TCK-21').committed.sort()], ['HEAD', 'no origin ref for the detached main checkout: measured against the local HEAD', ['b.txt', 'c/d.txt']]);
      sh(m, 'checkout', '-q', 'main');
      // A phase file on the main checkout's disk only (untracked, or not pushed) still counts as main's.
      write(m, 'scripts/phase95-local.sql', 'CREATE TABLE l (id int);\n');
      write(t21, 'scripts/phase95-mine.sql', 'CREATE TABLE n (id int);\n'); sh(t21, 'add', '-A'); sh(t21, 'commit', '-q', '-m', 'p95');
      const rDisk = run();
      eq('base: a phase file only on the main checkout\'s disk still counts as main\'s (C4)', rDisk.conflicts.filter((c) => c.kind === 'C4' && c.detail.startsWith('phase95')).map((c) => [c.a, c.b]), [['main', 'TCK-21']]);
      fs.rmSync(path.join(m, 'scripts'), { recursive: true, force: true }); sh(t21, 'reset', '-q', '--hard', 'HEAD~1');
      const cliBase = cli('--base', 'loop/tck-21', '--json');
      let jb = null; try { jb = JSON.parse(cliBase.stdout); } catch { /* reported below */ }
      eq('base CLI: --base names the ref', [jb && jb.main.ref, jb && jb.tickets.find((x) => x.key === 'TCK-21').committed], ['loop/tck-21', []]);
      const cliBare = cli('--base', '--json');
      eq('base CLI: a --base with no ref is refused, not ignored', [cliBare.status, cliBare.stderr.includes('--base needs a ref')], [2, true]);
    }

    // TCK-2000: md-manager-mcp-server as a real submodule. coord-start.mjs links its node_modules in every
    // worktree; with the old `node_modules/` rule that link was untracked content, so every ticket was "MCP changed".
    {
      const sr = path.join(root, 'submodule-case'); fs.mkdirSync(sr);
      const cfg = (d) => { sh(d, 'config', 'user.email', 't@t'); sh(d, 'config', 'user.name', 't'); sh(d, 'config', 'commit.gpgsign', 'false'); };
      const pkg = path.join(sr, 'mcp-origin'); fs.mkdirSync(pkg); sh(pkg, 'init', '-q', '-b', 'main'); cfg(pkg);
      write(pkg, 'package.json', '{ "version": "2.12.0" }\n'); write(pkg, 'src/a.ts', 'export const a = 1;\n'); write(pkg, '.gitignore', 'node_modules/\n');
      sh(pkg, 'add', '-A'); sh(pkg, 'commit', '-q', '-m', 'mcp base');
      const p = path.join(sr, 'md'); fs.mkdirSync(p); sh(p, 'init', '-q', '-b', 'main'); cfg(p);
      write(p, 'README.md', 'md\n'); sh(p, 'add', '-A'); sh(p, 'commit', '-q', '-m', 'base');
      sh(p, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', pkg, MCP_DIR); sh(p, 'commit', '-q', '-m', 'add mcp');
      const nm = path.join(sr, 'shared-node-modules'); fs.mkdirSync(nm);
      const wtSub = (n) => {
        const w = path.join(sr, `md-tck-${n}`); sh(p, 'worktree', 'add', '-q', '-b', `loop/tck-${n}`, w, 'main');
        sh(w, '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init');
        fs.symlinkSync(nm, path.join(w, MCP_DIR, 'node_modules'));
        return w;
      };
      const s31 = wtSub(31); write(s31, 'README.md', 'md 31\n'); write(s31, `${MCP_DIR}.code-workspace`, '{}\n'); // the link, and changes in the parent repository (one named like the MCP folder)
      const s32 = wtSub(32); write(path.join(s32, MCP_DIR), 'src/a.ts', 'export const a = 32;\n'); // a tracked edit in the submodule
      const s33 = wtSub(33); write(path.join(s33, MCP_DIR), 'src/new.ts', 'export const n = 1;\n'); // another untracked file
      const s34 = wtSub(34); write(path.join(s34, MCP_DIR), 'src/b.ts', 'export const b = 1;\n'); sh(path.join(s34, MCP_DIR), 'add', 'src/b.ts'); sh(path.join(s34, MCP_DIR), '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'own'); // a commit in the submodule
      const s35 = wtSub(35); fs.mkdirSync(path.join(s35, MCP_DIR, 'node_modules-x')); write(path.join(s35, MCP_DIR), 'node_modules-x/y.js', 'x\n'); // a name that only starts like node_modules
      const s36 = wtSub(36); write(path.join(s36, MCP_DIR), 'src/c.ts', 'export const c = 1;\n'); sh(path.join(s36, MCP_DIR), 'add', 'src/c.ts'); sh(path.join(s36, MCP_DIR), '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'own'); sh(s36, 'add', MCP_DIR); // a new pointer, staged in the parent
      eq('submodule: the fixture link shows as untracked content in the submodule, also beside a submodule commit or a staged pointer', [s31, s34, s36].map((w) => git(w, ['status', '--porcelain=v2', '--', MCP_DIR]).out.split(' ').slice(1, 3).join(' ')), ['.M S..U', '.M SC.U', 'MM S..U']);
      const bs = { issues: [31, 32, 33, 34, 35, 36].map((n) => ({ key: `TCK-${n}`, work_status: 'implementing' })) };
      // Read-only here too: tracked files with a new date make a plain `git status` rewrite an index.
      const later2 = new Date(Date.now() + 5000);
      for (const w of [s31, s33]) { fs.utimesSync(path.join(w, 'README.md'), later2, later2); fs.utimesSync(path.join(w, MCP_DIR, 'package.json'), later2, later2); }
      const idxOf = (d) => git(d, ['rev-parse', '--path-format=absolute', '--git-path', 'index']).out;
      const indexes = [s31, s32, s33, s34, s35, s36].flatMap((w) => [idxOf(w), idxOf(path.join(w, MCP_DIR))]);
      const hashIdx = () => indexes.map((f) => { try { return createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return null; } });
      const idxBefore = hashIdx();
      const rs = scan({ repo: p, board: bs, agents: [], npm: '2.12.0', withProcesses: false });
      eq('submodule: read-only: the scan rewrote no parent or submodule index', hashIdx(), idxBefore);
      const mcpOf = (k) => Boolean(rs.tickets.find((x) => x.key === k).mcp);
      eq('submodule: the node_modules link alone is not "MCP changed"; a tracked edit, another untracked file, a submodule commit, a look-alike name and a staged pointer are', [31, 32, 33, 34, 35, 36].map((n) => mcpOf(`TCK-${n}`)), [false, true, true, true, true, true]);
      eq('submodule: no C7 row names a ticket whose only MCP change is the link', rs.conflicts.filter((c) => c.kind === 'C7' && (c.a === 'TCK-31' || c.b === 'TCK-31')).length, 0);
      eq('submodule: the link does not count among the ticket\'s files; the parent repository\'s own changes still do', rs.tickets.find((x) => x.key === 'TCK-31').uncommitted, ['README.md', `${MCP_DIR}.code-workspace`]);
      // The link plus a tracked edit is still a change (the link check never hides a real one).
      write(path.join(s31, MCP_DIR), 'src/a.ts', 'export const a = 31;\n');
      const rs2 = scan({ repo: p, board: bs, agents: [], npm: '2.12.0', withProcesses: false });
      eq('submodule: the link plus a tracked edit is "MCP changed"', Boolean(rs2.tickets.find((x) => x.key === 'TCK-31').mcp), true);
      // This package's own .gitignore ignores a node_modules link, not only a folder.
      const own = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.gitignore'), 'utf8');
      eq('submodule: this package\'s .gitignore has the rule `node_modules` with no slash', /^node_modules$/m.test(own), true);
    }

    // TCK-2000: C10 and ship worktrees. TCK-8 ships from sm-tck-8-ship (its pre-push suite runs a test server
    // there) while its loop worktree is sm-tck-8; TCK-11 ships from .claude/worktrees/tck-11-ship.
    {
      const hr = path.join(root, 'ship-case'); fs.mkdirSync(hr);
      const sm = path.join(hr, 'sm'); fs.mkdirSync(sm); sh(sm, 'init', '-q', '-b', 'main');
      sh(sm, 'config', 'user.email', 't@t'); sh(sm, 'config', 'user.name', 't'); sh(sm, 'config', 'commit.gpgsign', 'false');
      write(sm, 'a.txt', 'a\n'); sh(sm, 'add', '-A'); sh(sm, 'commit', '-q', '-m', 'base');
      const wtAt = (p, branch) => { sh(sm, 'worktree', 'add', '-q', ...(branch ? ['-b', branch] : ['--detach']), p, 'main'); return p; };
      const own8 = wtAt(path.join(hr, 'sm-tck-8'), 'loop/tck-8');
      const ship8 = wtAt(path.join(hr, 'sm-tck-8-ship'));
      const ship9 = wtAt(path.join(hr, 'sm-tck-9-ship'));
      const ship10 = wtAt(path.join(hr, 'sm-tck-10-ship'));
      fs.mkdirSync(path.join(sm, '.claude', 'worktrees'), { recursive: true });
      const ship11 = wtAt(path.join(sm, '.claude', 'worktrees', 'tck-11-ship'));
      const look8 = wtAt(path.join(hr, 'smx-tck-8-ship')); // another checkout's name, not this main's
      const nested8 = wtAt(path.join(hr, 'sub', 'sm-tck-8-ship')); // the right name in another folder
      const bShip = { issues: [{ key: 'TCK-8', work_status: 'deploying' }, { key: 'TCK-9', work_status: 'shipped' }, { key: 'TCK-11', work_status: 'ready_to_merge' }, { key: 'TCK-12', work_status: 'dropped' }] };
      const listen8 = () => [
        { pid: 801, command: 'node', ports: [51061], cwd: path.join(ship8, 'src', 'backend') },
        { pid: 802, command: 'node', ports: [5701], cwd: own8 },
        { pid: 901, command: 'node', ports: [51094], cwd: ship9 },
        { pid: 1001, command: 'node', ports: [51100], cwd: ship10 },
        { pid: 1101, command: 'node', ports: [51200], cwd: ship11 },
        { pid: 1201, command: 'node', ports: [51300], cwd: look8 },
        { pid: 1301, command: 'node', ports: [51400], cwd: nested8 },
      ];
      const rShip = scan({ repo: sm, board: bShip, agents: [], npm: null, listen: listen8, hot: () => ({ checkedAt: 'x', hot: [] }) });
      eq('C10: no row for the ship worktree of an open ticket (beside main, or under .claude/worktrees); a row for a shipped ticket\'s, one with no ticket on the board, and look-alike names',
        rShip.conflicts.filter((c) => c.kind === 'C10').map((c) => c.a).sort(), ['pid-1001', 'pid-1201', 'pid-1301', 'pid-901']);
      eq('C10: the ship worktree\'s server is listed as its ticket\'s ship', rShip.processes.filter((x) => x.ship).map((x) => [x.pid, x.ticket]), [[801, 'TCK-8'], [1101, 'TCK-11']]);
      eq('C10: the report names the ship worktree', report(rShip).includes('(TCK-8, its ship worktree)'), true);
      // A ship worktree of a dropped ticket is stale again.
      const ship12 = wtAt(path.join(hr, 'sm-tck-12-ship'));
      const rDrop = scan({ repo: sm, board: bShip, agents: [], npm: null, listen: () => [{ pid: 1202, command: 'node', ports: [51500], cwd: ship12 }], hot: () => ({ checkedAt: 'x', hot: [] }) });
      eq('C10: a dropped ticket\'s ship worktree is reported', rDrop.conflicts.filter((c) => c.kind === 'C10').map((c) => c.a), ['pid-1202']);
      // More statuses and look-alike names (verifier round 1): merged is closed; created is open; a name that only
      // starts or ends like a ship name, or names a shorter main, is not one.
      const ship13 = wtAt(path.join(hr, 'sm-tck-13-ship')); const ship14 = wtAt(path.join(hr, 'sm-tck-14-ship'));
      const looks = [path.join(hr, 'sm-tck-8-ship-old'), path.join(hr, 'sm-tck-8-ship2'), path.join(sm, '.claude', 'worktrees', 'tck-11-ship-old'), path.join(sm, '.claude', 'worktrees', 'old-tck-11-ship'), path.join(hr, 's-tck-8-ship')].map((p) => wtAt(p));
      const bMore = { issues: [...bShip.issues, { key: 'TCK-13', work_status: 'merged' }, { key: 'TCK-14', work_status: 'created' }] };
      const listenMore = () => [
        { pid: 1301, command: 'node', ports: [52001], cwd: ship13 }, { pid: 1401, command: 'node', ports: [52002], cwd: ship14 },
        ...looks.map((cwd, i) => ({ pid: 2001 + i, command: 'node', ports: [53000 + i], cwd })),
        { pid: 801, command: 'node', ports: [51061], cwd: ship8 },
      ];
      const rMore = scan({ repo: sm, board: bMore, agents: [], npm: null, listen: listenMore, hot: () => ({ checkedAt: 'x', hot: [] }) });
      eq('C10: a merged ticket\'s ship worktree and every look-alike name are reported; a created ticket\'s ship worktree is not', rMore.conflicts.filter((c) => c.kind === 'C10').map((c) => c.a).sort(), ['pid-1301', 'pid-2001', 'pid-2002', 'pid-2003', 'pid-2004', 'pid-2005']);
      eq('C10: a closed ticket\'s ship server is listed with no ticket', rMore.processes.filter((x) => x.pid === 1301).map((x) => [x.ticket, x.ship, x.orphan]), [[null, false, true]]);
      // --board also takes a plain list of tickets.
      const rArray = scan({ repo: sm, board: bMore.issues, agents: [], npm: null, listen: listenMore, hot: () => ({ checkedAt: 'x', hot: [] }) });
      eq('C10: a plain-list board maps ship worktrees the same way', rArray.conflicts.filter((c) => c.kind === 'C10').map((c) => c.a).sort(), ['pid-1301', 'pid-2001', 'pid-2002', 'pid-2003', 'pid-2004', 'pid-2005']);
      eq('shipTicketOf: only this main checkout\'s ship names', [shipTicketOf(ship8, sm), shipTicketOf(ship11, sm), shipTicketOf(look8, sm), shipTicketOf(nested8, sm), shipTicketOf(own8, sm), shipTicketOf(path.join(sm, '.claude', 'worktrees', 'tck-11'), sm), shipTicketOf(path.join(hr, 'tck-11-ship'), sm), shipTicketOf(path.join(hr, 'other', '.claude', 'worktrees', 'tck-11-ship'), sm)], [8, 11, null, null, null, null, null, null]);
    }

    // Dead sessions (TCK-2000): a session of this computer that no process runs, after two scans in a row.
    {
      const D1 = 'd1d1d1d1-0000-4000-8000-000000000001'; // this computer, its ticket TCK-7, 15 min unseen
      const D2 = 'd2d2d2d2-0000-4000-8000-000000000002'; // another computer, no transcript here
      const D3 = 'd3d3d3d3-0000-4000-8000-000000000003'; // another machine name, but its transcript is here
      const D4 = 'd4d4d4d4-0000-4000-8000-000000000004'; // this computer, seen 5 min ago
      const D5 = 'd5d5d5d5-0000-4000-8000-000000000005'; // this computer, already gone
      const D6 = 'd6d6d6d6-0000-4000-8000-000000000006'; // this computer, `claude agents` lists it
      const T0 = Date.parse('2026-12-10T06:00:00Z');
      const sess = (sid, over = {}) => ({ session_id: sid, machine: 'this-mac', cwd: '/w', ticket: null, state: 'running', note: null, age_seconds: 900, name: null, role: null, waiting: null, ...over });
      const sessions = [sess(D1, { ticket: 'TCK-7', name: 'tck-7', state: 'idle', waiting: { kind: 'question', detail: 'Ship: x', since: 't', agent: null } }), sess(D2, { machine: 'other-pc' }), sess(D3, { machine: 'old-name' }), sess(D4, { age_seconds: 300 }), sess(D5, { state: 'gone' }), sess(D6)];
      const agentsNow = [{ sessionId: D6, cwd: '/w', status: 'idle' }];
      const here = (sid) => sid === D3;
      const dead = (prev, over = {}) => deadSessions({ sessions, agents: agentsNow, prev, now: T0, host: 'this-mac', hasTranscript: here, ...over });
      const first = dead({});
      eq('dead: the first scan that misses a session lists none; it saves this computer\'s missing sessions (not gone, not listed)', [first.rows.length, Object.keys(first.absent).sort(), first.absent[D1]], [0, [D1, D3, D4].sort(), { since: '2026-12-10T06:00:00.000Z', scans: 1 }]);
      const second = dead(first.absent, { now: T0 + 60_000 });
      eq('dead: the second scan in a row lists each session unseen for 10 min; the first miss keeps its time', [second.rows.map((r) => [r.sessionId, r.ticket]), second.absent[D1], second.absent[D4]], [[[D1, 'TCK-7'], [D3, null]], { since: '2026-12-10T06:00:00.000Z', scans: 2 }, { since: '2026-12-10T06:00:00.000Z', scans: 2 }]);
      const r1 = second.rows[0];
      eq('dead: an entry names the session, its ticket, the first miss and the age, and asks to mark it gone', r1, { sessionId: D1, name: 'tck-7', ticket: 'TCK-7', state: 'idle', machine: 'this-mac', ageSeconds: 900, missingSince: '2026-12-10T06:00:00.000Z', scans: 2, detail: 'tck-7 · TCK-7: no Claude Code process runs it on this computer (missing since 2026-12-10T06:00:00.000Z), and its last report is 15 min old: mark it gone' });
      eq('dead: a session of another computer is never counted; one whose transcript is here is', [Object.keys(second.absent).includes(D2), Object.keys(second.absent).includes(D3)], [false, true]);
      eq(`dead: ${DEAD_AFTER_S} s unseen is enough, ${DEAD_AFTER_S - 1} s is not, and an unknown age is never enough`, [600, 599, null, '900'].map((age) => dead({ [D1]: { since: 'x', scans: 1 } }, { sessions: [sess(D1, { age_seconds: age })] }).rows.length), [1, 0, 0, 0]);
      eq('dead: a missing start time in the saved list restarts it now; a bad count restarts the count', [dead({ [D1]: { since: 'soon', scans: 1 } }).absent[D1], dead({ [D1]: { since: '2026-12-10T05:00:00Z', scans: 'two' } }).rows.length], [{ since: '2026-12-10T06:00:00.000Z', scans: 2 }, 0]);
      const back = dead(second.absent, { agents: [{ sessionId: D1, cwd: '/w' }, ...agentsNow] });
      eq('dead: a session that runs again leaves the list, so a later miss starts again at one scan', [back.absent[D1], dead(back.absent).rows.map((r) => r.sessionId).includes(D1)], [undefined, false]);
      eq('dead: an unreadable `claude agents` counts no session and empties the list; without the session list nothing is saved', [dead(second.absent, { agents: null }), dead(second.absent, { sessions: null })], [{ rows: [], absent: {} }, { rows: [], absent: null }]);
      eq('dead: a bad session id is skipped', dead({}, { sessions: [sess('../../x'), sess('short'), sess(null)] }), { rows: [], absent: {} });
      eq('dead: the machine name is compared as the hook sends it (cut to 100 characters)', Object.keys(dead({}, { sessions: [sess(D1, { machine: 'm'.repeat(100) })], host: 'm'.repeat(140) }).absent), [D1]);
      // The real files: two CLI scans in a row, the second lists the session and the rules make one mark-gone.
      const absentAt = path.join(root, 'c22', 'absent.json');
      // D2 is another computer's session with no transcript here; D3's machine name differs, but its transcript is in
      // the CLI's own config folder: the real transcript lookup (not a test stub) decides both.
      const c22Req = path.join(root, 'c22-requests.json'); fs.writeFileSync(c22Req, JSON.stringify({ requests: [], sessions: [sess(D1, { machine: os.hostname().slice(0, 100), ticket: 'TCK-7' }), sess(D2, { machine: 'other-pc' }), sess(D3, { machine: 'old-name' })] }));
      fs.mkdirSync(path.join(root, 'cfg-c22', 'projects', '-w'), { recursive: true });
      fs.writeFileSync(path.join(root, 'cfg-c22', 'projects', '-w', `${D3}.jsonl`), '{}\n');
      const c22Agents = path.join(root, 'c22-agents.json'); fs.writeFileSync(c22Agents, JSON.stringify(agentsNow));
      const c22Board = path.join(root, 'c22-board.json'); fs.writeFileSync(c22Board, JSON.stringify({ issues: [] }));
      const cli22 = (json = true) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--board', c22Board, '--repo', w2, '--agents', c22Agents, '--npm-latest', '2.12.0', '--requests', c22Req, ...(json ? ['--json'] : [])], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(root, 'cfg-c22'), COORD_HOT_SAMPLES: '', COORD_ABSENT_FILE: absentAt }, timeout: 120_000 });
      const run1 = JSON.parse(cli22().stdout);
      const saved1 = JSON.parse(fs.readFileSync(absentAt, 'utf8'));
      const run2 = JSON.parse(cli22().stdout);
      eq('dead CLI: the first scan saves the miss and lists none; the second reads it and lists the session', [run1.dead.length, Object.keys(saved1.sessions).sort(), saved1.sessions[D1].scans, run2.dead.map((d) => d.sessionId).sort(), JSON.parse(fs.readFileSync(absentAt, 'utf8')).sessions[D1].scans], [0, [D1, D3].sort(), 1, [D1, D3].sort(), 2]);
      eq('dead CLI: a dead session is never a conflict row (the server takes kinds C1 to C21 only), and the report text lists it', [run2.conflicts.some((c) => c.a === D1 || !/^C([1-9]|1[0-9]|2[01])$/.test(c.kind)), (() => { const text = cli22(false).stdout; return /Dead sessions \(mark them gone with coord-close\.mjs gone --session <id>\): 2\n  d1d1d1d1-0000-4000-8000-000000000001 /.test(text); })()], [false, true]);
      const rules22 = spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'coord-rules.mjs'), '--scan', (() => { const f = path.join(root, 'c22-scan.json'); fs.writeFileSync(f, JSON.stringify(run2)); return f; })(), '--json'], { encoding: 'utf8', timeout: 60_000 });
      eq('dead CLI: the rules make one mark-gone per dead session; never for another computer\'s', JSON.parse(rules22.stdout).filter((x) => x.type === 'mark-gone').map((x) => [x.session, x.ticket]).sort(), [[D1, 'TCK-7'], [D3, null]].sort());
      fs.writeFileSync(c22Req, '{not json');
      cli22();
      eq('dead CLI: a scan without a readable session list leaves the saved list as it is (the text scan made it 3)', JSON.parse(fs.readFileSync(absentAt, 'utf8')).sessions[D1].scans, 3);
      eq('dead CLI: COORD_ABSENT_FILE=\'\' saves nothing', [(() => { const was = process.env.COORD_ABSENT_FILE; process.env.COORD_ABSENT_FILE = ''; try { return [absentFile(), saveAbsent({ x: 1 }), readAbsent()]; } finally { if (was === undefined) delete process.env.COORD_ABSENT_FILE; else process.env.COORD_ABSENT_FILE = was; } })()], [['', false, {}]]);
      // loadAgents fails closed: a failed or odd `claude agents` is null, never an empty list.
      eq('dead: loadAgents is null when `claude agents` fails, prints no JSON, or prints a non-list', [loadAgents(null, () => ({ status: 1, stdout: '[]' })), loadAgents(null, () => ({ status: 0, stdout: 'oops' })), loadAgents(null, () => ({ status: 0, stdout: '{}' })), loadAgents(null, () => ({ status: null, error: new Error('ETIMEDOUT'), stdout: '' })), loadAgents(null, () => ({ status: 0, stdout: '[{"sessionId":"x"}]' }))], [null, null, null, null, [{ sessionId: 'x' }]]);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  {
    // TCK-1907: on Windows the listeners come from PowerShell, with no folder; only node, tsx and vite are kept.
    const ps1 = (cmd, args) => ({ status: cmd === 'powershell.exe' ? 0 : 1, stdout: String(args[5] || '').startsWith('Get-NetTCPConnection') ? JSON.stringify([{ pid: 41, port: 5555 }, { pid: 42, port: 445 }]) : JSON.stringify([{ pid: 41, ppid: 40, command: 'node C:\\w\\server.js', start: '2026-12-18T09:00:00Z', cpuS: 1 }, { pid: 42, ppid: 4, command: 'svchost.exe', start: '2026-12-18T09:00:00Z', cpuS: 1 }]) });
    eq('TCK-1907: Windows listeners from PowerShell: node only, ports, no folder', listeners(ps1, 'win32'), [{ pid: 41, command: 'node C:\\w\\server.js', ports: [5555], cwd: null }]);
    eq('TCK-1907: a failed PowerShell read lists no listener', listeners(() => ({ status: 1, stdout: '' }), 'win32'), []);
  }
  console.log(failed ? `${failed} FAILED` : 'all passed');
  return failed ? 1 : 0;
}

// ── main ─────────────────────────────────────────────────────────────────────

/** The saved close check (coord-close.mjs check --all --save): the given file, else the default one; null when there is none or it does not parse. */
export function readCloseCheck(file) {
  const f = typeof file === 'string' ? file : path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'coord', 'close-check.json');
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--') && ['repo', 'board', 'agents', 'npm-latest', 'plans', 'close-check', 'decisions', 'base', 'requests', 'space', 'profiles'].includes(a.slice(2))) { out[a.slice(2)] = next; i++; } else out[a.slice(2)] = true;
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (args.selftest) process.exit(selftest());
  if (!args.board || !fs.existsSync(args.board)) {
    console.error('usage: coord-scan.mjs --board <tickets.json> [--repo <main checkout>] [--space <name|id|default> [--profiles <file>]] [--base <ref>] [--agents <agents.json>] [--npm-latest <version>] [--plans <{"TCK-n": "plan.md"}>] [--close-check <file>] [--decisions <answered.json>] [--requests <requests.json>] [--json] | --selftest');
    process.exit(2);
  }
  if (args.base === true) {
    console.error('coord-scan: --base needs a ref, such as origin/main');
    process.exit(2);
  }
  if (args.space === true || args.profiles === true) {
    console.error('coord-scan: --space needs a space name, and --profiles a file');
    process.exit(2);
  }
  // TCK-1907: with --space, the profiles file names the space's repository (when --repo is not given).
  const loaded = typeof args.space === 'string' ? loadProfiles(typeof args.profiles === 'string' ? args.profiles : undefined) : null;
  if (loaded && loaded.error) {
    console.error(`coord-scan: ${loaded.error}`);
    process.exit(2);
  }
  const boardJson = JSON.parse(fs.readFileSync(args.board, 'utf8'));
  // A board without the names of the spaces would lose every ticket here, and the report would say "Conflicts: none".
  const boardRows = (Array.isArray(boardJson) ? boardJson : boardJson.issues || []).filter(Boolean);
  if (typeof args.space === 'string' && boardRows.length && !boardRows.some((r) => typeof r.space === 'string' && r.space)) {
    console.error(`coord-scan: --space ${args.space}, but no ticket of the board says its space. Write the fields "space" and "space_id" of each issue into the board.`);
    process.exit(2);
  }
  // The space is resolved as scan() resolves it (a name, "default" or an id), so the profile is the space's own.
  let profileRepo = null;
  if (loaded) {
    const sp = resolveSpace(spacesOfBoard(Array.isArray(boardJson) ? boardJson : boardJson.issues || []), args.space);
    profileRepo = profileFor(loaded.profiles, sp.error ? args.space : sp.name).repo;
  }
  const plans = args.plans ? JSON.parse(fs.readFileSync(args.plans, 'utf8')) : {};
  const result = scan({ space: typeof args.space === 'string' ? args.space : null, profiles: loaded ? loaded.profiles : null, repo: path.resolve(args.repo || profileRepo || process.cwd()), board: boardJson, agents: loadAgents(args.agents), npm: () => npmLatest(args['npm-latest']), plans, closeCheck: readCloseCheck(args['close-check']), decisions: readDecisions(args.decisions), base: typeof args.base === 'string' ? args.base : null, requests: readRequests(args.requests), absent: readAbsent(), pcId: machineId() });
  // The dead sessions count the scans in a row that missed a session: this scan's list is the next one's `absent`.
  try { saveAbsent(result.absent); } catch (e) { console.error(`coord-scan: could not save the absent sessions (${e.message})`); }
  console.log(args.json ? JSON.stringify(result, null, 2) : report(result));
}
