// noesis-ticket-session — the Noesis Jot ticket <-> this Claude Code session.
// Hook version 2 (@noesis-brain/mcp-server 2.7.0). `noesis-mcp setup --with-ticket-hook`
// copies this file to ~/.claude/hooks/ and runs it from UserPromptSubmit, PreToolUse (every
// tool), PostToolUse (ExitPlanMode, Bash, AskUserQuestion, coord_heartbeat + the ticket tools) and SessionStart.
//
// The per-computer switch is ~/.claude/noesis-ticket.json, re-read on every event. When it is
// missing, or says "enabled": false, the hook does nothing at all: no output, no network.
// `setup --with-ticket-hook` writes {"enabled": true, "repos": []}. Its "repos" list (git
// remotes) turns on the "which ticket?" checkpoint in those repositories only:
//   - an UNBOUND session is denied ExitPlanMode and git commit / merge / push (and gh pr merge)
//     until the owner answers one AskUserQuestion with the header "Ticket". The hook reads the
//     answer itself (PostToolUse AskUserQuestion): "No ticket for this work" opens the gate for
//     the rest of the session (<sid>.gate.json); a ticket key or a new ticket means bind it.
//   - a BOUND session's commit gets a one-line confirmation note instead.
//   - never denied: sessions that started before "gateSince", subagents, unattended runs
//     (CLAUDE_CODE_SESSION_ATTENDED=0, e.g. claude -p), and the git commands of a running
//     loop with a loop-supervisor marker, which get a note instead.
//   - the owner's ship phrases ("ship it", "merge to main", "push it", "verify the deployment")
//     add the ship steps to a bound session's reminder, or ask which ticket an unbound one ships.
//   - after a bound session's first commit on a branch of a repo with a "deployBranch", the
//     ticket records that branch (PATCH branch), so a later merge can be traced to it.
//   - a push that moves a listed repo's deploy branch is read back (PreToolUse notes where the
//     remote-tracking branch was, PostToolUse compares): tickets whose "Ticket:" trailers or
//     recorded branches are in the new range are reported. The bound one moves to deploying by
//     itself; the others are listed for the owner to confirm, then backlog_ship.
//   - SessionStart after /clear, in a listed repo: the tickets bound to this folder. No other session
//     start says anything (TCK-2136).
//   - a Chief of Staff's heartbeat (PostToolUse of coord_heartbeat, TCK-2136): when the server's answer says
//     that this session is a Chief at work, it gets the lists of other sessions' tickets, of ITS Jot space
//     only, for its report. At most once every 6 hours: bindings idle for 24 hours (never released), and, in
//     a listed repo, tickets at ready_to_merge / deploying whose branch is already in the deploy branch (the
//     reconcile). At most once a day: every ticket at ready_to_merge for a day or more, bound or not
//     (TCK-1858). Until TCK-2136 the first session that started each day got these lists, of every space: on
//     2026-12-26 an ordinary Noesis session asked the owner about four Acme tickets.
//   - a "Waiting" question about a ticket that this session does not hold is refused, in every session (TCK-2136).
//   - a ticket tool that leaves this session's ticket at ready_to_merge gets one line: end the
//     turn with a "Ship" question. The answer "Ship it now" (to "Ship" or "Waiting") counts as
//     the owner's "ship it" and adds the ship steps (TCK-1858).
// `node noesis-ticket-session.mjs --trailer-key` prints the key of the open ticket bound to
// CLAUDE_CODE_SESSION_ID, or nothing; the git prepare-commit-msg hook in scripts/git-hooks/
// uses it to add the trailer "Ticket: TCK-<n>" to that session's commits.
//
// The Jot page shows each ticket's work status and which session, on which computer, is
// working on it. The model keeps that true through the mcp__noesis__backlog_* tools; this
// hook makes the parts that must not depend on the model's memory deterministic:
//   - UserPromptSubmit, bound session: a short reminder of the ticket, its status and the
//     ladder (prose in CLAUDE.md drifts out of attention in long sessions). In plan mode, when
//     the ticket is already past Planning, one more line: a new plan that is not part of the
//     ticket follows the "New work in a bound session" procedure of /noesis-ticket.
//   - UserPromptSubmit, a ticket handed over ("TCK-12: ..." or "read TCK-12") while the
//     session holds none: a one-line bind nudge. A ticket merely mentioned gets nothing.
//   - The plan-mode steps, and nothing else: PreToolUse ExitPlanMode moves planning ->
//     ready_to_implement; PostToolUse ExitPlanMode (the plan was approved) moves
//     ready_to_implement -> implementing; any later tool or prompt still in plan mode while the
//     ticket says ready_to_implement moves it back to planning (the plan was rejected). A ticket
//     at any other status is left alone, so a plan never drags an Iterating ticket backwards.
//   - A Shipped, Merged or Dropped ticket never moves. The server refuses it too (TICKET_CLOSED), and
//     closing a ticket releases its binding, which drops this session's cache.
//
// Session ids: the MCP server stamps CLAUDE_CODE_SESSION_ID, which it read once at spawn, so
// after /clear it still names the pre-clear session while hook payloads carry the new id.
// The hook therefore NEVER sends its payload id: it sends the bound id it learned from the
// ticket tool's own response, cached per payload id in ~/.claude/tck-bindings/. After /clear
// the reminder is gone until `/noesis-ticket link TCK-<n>` re-links, which restores the cache.
// A status line can read the same cache file to show the bound ticket.
//
// Network: none unless the session is bound, a status edge fires, or (the Chief of Staff, below) the
// session is in a listed repo, which reads its inbox once a minute; every call aborts after
// 2.5 s and fails open. A cache older than one minute is re-checked on the next prompt, so a
// change on the page reaches the reminder (and a status line) soon. Subagent events
// (agent_id present) are ignored. Cache files untouched for 14 days are pruned.
// Config: NOESIS_API_URL / NOESIS_API_TOKEN, else the `noesis` MCP server entry in
// ~/.claude.json (user scope, or this project's local scope), else the token that `noesis-mcp login`
// saved in ~/.noesis-agent/credentials.json. Kill switch: TCK_SESSION_HOOK=off.
//
// The Chief of Staff (TCK-1890), for a bound session or a session in a listed repo:
//   - the inbox: at most once a minute (PreToolUse or UserPromptSubmit), the messages sent to this
//     session or to every session since the last read, and the owner's pause flag, as context.
//     While paused, every check repeats the pause; the first check after a continue says so once.
//   - the heartbeat: at most every 5 minutes, with that check, this session reports in (state
//     running, its ticket, folder and machine), so the Chief's lanes show it.
//   - the guard, warn-only: a push or merge into the deploy branch without the ship lease, an npm
//     publish without the mcp-publish lease, and a git commit with staged src/backend files that
//     is not run inside `coord-lease run test-db` each get one warning and one "would block" line
//     in ~/.claude/coord-guard.log. A backend or migrate-all started on the production .env is
//     BLOCKED by claude-config's hooks/prod-env-guard.js, not here. The guard never blocks; when
//     the API is down it says nothing and logs "unchecked". Kill switches: COORD_GUARD=off (the
//     guard), COORD_INBOX=off (the inbox and the heartbeat).
//   - the waits (TCK-1926): PermissionRequest reports what the session (or a subagent) waits for, with no decision,
//     and the next event of the same actor, Stop, SessionEnd or a detached watcher of `claude agents --json` ends
//     it, so the Chief view's "Needs you" lists it. While the dialog is open and the session's process lives, the
//     watcher tells the server so, and the server rings the owner's browsers (TCK-2074). Kill switch: COORD_WAITS=off.
//   - the requests (TCK-1926): `--hold`, from its own PreToolUse entry, holds a bound session's question or plan
//     approval with no dialog until the Chief of Staff or the owner answers it on the Chief view, then applies the
//     answer (a plan's through the PermissionRequest that follows). With no ticket bound, it holds only the hook's own
//     Ticket question at plan approval or a commit (TCK-2000 AC12). TCK-2074: the owner can also talk to a held
//     session: text typed in its terminal, or written on the Chief view, ends the hold and goes to the session, which
//     replies and asks again. Kill switch: COORD_REQUESTS=off.
//   - the watcher of a Chief (TCK-2175): a session that reported itself as a Chief of Staff (coord_heartbeat) and ends a
//     turn with no running coord-watch.mjs is stopped once, because it would hear nobody. Kill switch:
//     CHIEF_WATCH_CHECK=off.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';

export const HOOK_VERSION = 2;

// TCK-2065: this PC's stable id and its friendly name, for the heartbeat. `noesis-mcp setup` copies this hook alone into
// ~/.claude/hooks/, so it cannot import scripts/machine-id.mjs: these two functions are that file's rules (which are the
// rules of src/agent/identity.ts resolveDaemonId and src/machineLabel.ts computeMachineLabel). test/machineId.test.ts
// runs all four versions on the same inputs, so none of them can drift.
const MACHINE_ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;
const validMachineId = (v) => typeof v === 'string' && MACHINE_ID_RE.test(v) && !/^legacy:/i.test(v);

/** This PC's stable id: NOESIS_AGENT_ID, else <run dir>/daemon-id (created once), else a hash of host, platform and home. */
export function hookMachineId(env = process.env) {
  const override = (env.NOESIS_AGENT_ID || '').trim();
  if (validMachineId(override)) return override;
  const dir = env.NOESIS_AGENT_RUN_DIR || path.join(os.homedir(), '.noesis-agent');
  const file = path.join(dir, 'daemon-id');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (validMachineId(existing)) return existing;
  } catch {
    /* not created yet */
  }
  const id = randomUUID();
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `${id}\n`, { mode: 0o600 });
    return id;
  } catch {
    return `h-${createHash('sha256').update(`${os.hostname()}|${os.platform()}|${os.homedir()}`).digest('hex').slice(0, 32)}`;
  }
}

/** This PC's friendly name: NOESIS_AGENT_LABEL, else on macOS `scutil --get ComputerName`, else the host name. */
export function hookComputerName(deps = {}) {
  const env = deps.env || process.env;
  const fromEnv = (env.NOESIS_AGENT_LABEL || '').trim();
  if (fromEnv) return fromEnv.slice(0, 200);
  const platform = deps.platform || process.platform;
  if (platform === 'darwin') {
    try {
      const run = deps.execFile || ((f, a, o) => execFileSync(f, a, o));
      const name = String(run('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 1000 })).trim();
      if (name) return name.slice(0, 200);
    } catch {
      /* no scutil answer: the host name */
    }
  }
  return (deps.hostname || os.hostname)().slice(0, 200);
}
const TIMEOUT_MS = 2500;
export const RECHECK_MS = 60 * 1000;
const PRUNE_MS = 14 * 24 * 60 * 60 * 1000;
const TICKET_TOOL = /^mcp__noesis__backlog_(bind|set_status|unbind|refine|ship|merge|finish_refinement)$/;
/** The tool a Chief of Staff reports in with; its answer says who is a Chief, and of which Jot space (TCK-2136). */
const CHIEF_TOOL = 'mcp__noesis__coord_heartbeat';
const CLOSED = ['shipped', 'merged', 'dropped'];
/** Past Planning: a new plan in plan mode may be new work, not this ticket's. */
const PAST_PLANNING = ['implementing', 'iterating', 'ready_to_merge', 'deploying'];
const LADDER =
  'planning -> ready_to_implement (plan presented) -> implementing (plan approved) -> iterating (first version delivered, owner giving feedback) -> ready_to_merge (you judge the work complete) -> deploying (merge, push, verify) -> shipped (live)';
// TCK-1907: a ticket of a study space never merges or pushes, so it never deploys.
const STUDY_LADDER =
  'planning -> ready_to_implement (plan presented) -> implementing (plan approved) -> iterating (first version delivered, owner giving feedback) -> ready_to_merge (you judge the private fix complete) -> shipped (only when the owner says so, after the owner\'s review of the team member\'s pull request; never merge, never push)';

// "TCK-12: ..." is the Jot page's Copy format; "read/plan/run/do/work on TCK-12" or "let's do
// the ticket 12" is how the owner hands a ticket over in words. A number needs "TCK-" or the
// word "ticket" in front ("run 3 tests" is not a ticket). "is this like TCK-12?" is a mention.
// Each pattern captures the ticket NUMBER.
const HANDOVER = [
  /^\s*TCK-(\d+)\s*:/i,
  /\b(?:read|plan|run|do|build|work on|start|pick up|implement|investigate)\s+(?:the\s+)?(?:ticket\s+(?:TCK-)?|TCK-)(\d+)\b/i,
];

const isClosed = (status) => CLOSED.includes(status);
const CLOSED_LABEL = { shipped: 'Shipped', merged: 'Merged', dropped: 'Dropped' };
const closedLabel = (status) => CLOSED_LABEL[status] || 'Shipped';

const ASK_HEADER = 'Ticket';
const NO_TICKET = 'No ticket for this work';
const NEW_TICKET = 'Create a new ticket from my words';
const OPEN = ['created', 'planning', 'ready_to_implement', 'implementing', 'iterating', 'ready_to_merge', 'deploying'];
// The owner's words for "start the ship step".
const SHIP_PHRASE = /\b(?:ship it|merge (?:it |this )?(?:in)?to main|push it|verify the deploy(?:ment)?)\b/i;
// The question that puts a ready_to_merge ticket to the owner (TCK-1858): "Ship", when a session sets it. Until
// TCK-2136 a session start also asked "Waiting" about tickets that had waited a day; the Chief of Staff names them in
// its report now. The answer SHIP_NOW counts as the owner saying "ship it".
const SHIP_HEADER = 'Ship';
const WAIT_HEADER = 'Waiting';
const SHIP_NOW = 'Ship it now';

// ── The per-computer switch ─────────────────────────────────────────────────────────────

function switchPath() {
  return process.env.NOESIS_TICKET_CONFIG || path.join(os.homedir(), '.claude', 'noesis-ticket.json');
}

/** A git remote as host/owner/repo: https, ssh and scp forms of one repository compare equal. */
export function normRemote(url) {
  let s = String(url || '').trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, ''); // scheme
  s = s.replace(/^[^@/]+@/, ''); // user@ (or a token)
  s = s.replace(/^([^/:]+):\d+\//, '$1/'); // host:port/
  s = s.replace(/^([^/:]+):/, '$1/'); // scp form host:path
  return s.replace(/\/+$/, '').replace(/\.git$/, '');
}

/** The switch file, or null when the hook is off on this computer (missing, unreadable, enabled: false). */
export function loadSwitch() {
  let c;
  try {
    c = JSON.parse(fs.readFileSync(switchPath(), 'utf8'));
  } catch {
    return null;
  }
  if (!c || typeof c !== 'object' || c.enabled === false || String(c.enabled).toLowerCase() === 'false') return null;
  const repos = (Array.isArray(c.repos) ? c.repos : [])
    .filter((r) => r && typeof r.remote === 'string' && r.remote.trim())
    .map((r) => ({ remote: normRemote(r.remote), deployBranch: typeof r.deployBranch === 'string' ? r.deployBranch : null }));
  const since = Date.parse(c.gateSince);
  const home = os.homedir();
  const loopDir = typeof c.loopMarkerDir === 'string' ? c.loopMarkerDir.replace(/^~(?=[/\\]|$)/, home) : path.join(home, '.claude', 'loop-supervisor');
  // TCK-1907: this computer's Jot space (a name, an id or "default"); a session with no ticket reports it.
  const space = typeof c.space === 'string' && c.space.trim() && c.space.trim().length <= 60 && !/[\u0000-\u001f\u007f]/.test(c.space) ? c.space.trim() : null;
  // TCK-2177: a held question may end with the recommended option. Only the exact number switches it on, because the
  // question itself tells the owner "59 minutes" (GO_ON_SENTENCE).
  return { repos, gateSince: Number.isFinite(since) ? since : 0, loopMarkerDir: loopDir, space, goOn: c.goOnAfterMinutes === GO_ON_MINUTES };
}

// ── The space's profile (TCK-1907) ─────────────────────────────────────────────────────────────
// `noesis-mcp setup` installs this one file into ~/.claude/hooks, so it reads ~/.claude/coord-profiles.json itself:
// scripts/coord-profile.mjs is the full reader, and the hook test checks that the two give each space the same kind.
// A session bound to a ticket of a study space (a study worktree of a company repository) gets no "Ticket:"
// line, never pushes, never merges into a base branch and never runs `gh pr`, and its ship never merges or pushes.

const PROFILE_KINDS = ['md-manager', 'plain', 'study'];
/** The older name of a study space ("bt-..."): a profiles file, or a session bound before the update, may still hold it. */
const kindOf = (raw) => (typeof raw === 'string' && /^bt-/.test(raw) ? 'study' : raw);

export function profilesPath() {
  return process.env.COORD_PROFILES || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'coord-profiles.json');
}

/** Each listed space's profile kind, by its name in lower case ({ acme: 'study' }). No file: no space. */
export function profileKinds(file = profilesPath()) {
  let j;
  try {
    j = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
  const spaces = j && typeof j === 'object' && j.spaces && typeof j.spaces === 'object' && !Array.isArray(j.spaces) ? j.spaces : {};
  const kinds = {};
  for (const [name, p] of Object.entries(spaces)) {
    const kind = p && typeof p === 'object' && p.kind !== undefined ? kindOf(p.kind) : 'md-manager';
    if (PROFILE_KINDS.includes(kind)) kinds[name.toLowerCase()] = kind;
  }
  return kinds;
}

const isStudy = (entry) => !!entry && kindOf(entry.kind) === 'study';

function git(dir, args) {
  try {
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, windowsHide: true }).trim();
  } catch {
    return '';
  }
}

const repoMemo = new Map();
/** The listed repository a folder belongs to (matched by its origin remote), or null. */
export function repoOf(dir, sw) {
  if (!dir || !sw || sw.repos.length === 0) return null;
  if (!repoMemo.has(dir)) repoMemo.set(dir, normRemote(git(dir, ['remote', 'get-url', 'origin'])));
  const remote = repoMemo.get(dir);
  const hit = remote ? sw.repos.find((r) => r.remote === remote) : null;
  return hit ? { ...hit, dir } : null;
}

// ── Which git calls a shell command makes ───────────────────────────────────────────────

/** Heredoc bodies blanked, so a commit message that says "git push" is never read as a command. */
function dropHeredocs(cmd) {
  return String(cmd).replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, ' ');
}

/** A command split into simple commands (word arrays), honouring quotes and \ escapes. */
export function simpleCommands(cmd) {
  const s = dropHeredocs(cmd);
  const all = [];
  let words = [];
  let w = '';
  let inWord = false;
  let q = null;
  const endWord = () => {
    if (inWord) words.push(w);
    w = '';
    inWord = false;
  };
  const endCmd = () => {
    endWord();
    if (words.length) all.push(words);
    words = [];
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === q) q = null;
      else if (ch === '\\' && q === '"' && i + 1 < s.length) w += s[++i];
      else w += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      q = ch;
      inWord = true;
    } else if (ch === '\\' && i + 1 < s.length) {
      w += s[++i];
      inWord = true;
    } else if (';\n&|()`'.includes(ch)) endCmd();
    else if (ch === ' ' || ch === '\t' || ch === '\r') endWord();
    else {
      w += ch;
      inWord = true;
    }
  }
  endCmd();
  return all;
}

const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
// Words that may stand before the program: `if git commit …; then git push; fi`, `! git …`, `{ git push; }`.
const SKIP_WORDS = new Set(['command', 'exec', 'time', 'nohup', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}']);
const GIT_OPT_WITH_ARG = new Set(['-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);

/** A folder word with $NAME, ${NAME} and a leading ~ expanded; null when a variable is unknown. */
function expandWord(word, vars) {
  let unknown = false;
  const out = String(word)
    .replace(/^~(?=[/\\]|$)/, vars.HOME || os.homedir())
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, a, b) => {
      const v = vars[a || b];
      if (v === undefined) unknown = true;
      return v ?? '';
    });
  // `cd "$(git rev-parse --show-toplevel)"`: a command substitution is a folder we cannot know.
  return unknown || /[$`]/.test(out) ? null : out;
}

/** The git commit / merge / push calls (and gh pr merge) in a command, each with its folder. A
 *  commit also carries `env`: the environment its git process gets (TCK-1973). */
export function gitCheckpoints(command, cwd) {
  const found = [];
  if (!/\b(?:git|gh)\b/.test(String(command || ''))) return found;
  const start = cwd || process.cwd();
  // Variables the command line sets itself (`WT=/x; git -C $WT push`, `export WT=/x`), on top
  // of the environment. A folder that names an unknown variable falls back to the session cwd.
  const vars = { ...process.env };
  // What a child process sees, as in bash: the environment, an `export`, and a plain assignment
  // only to a variable that is already exported. A value we cannot know still counts as set.
  const exported = { ...process.env };
  const UNKNOWN = '\u0000unknown';
  // Names the command assigned a value we cannot know: a later `export NAME` still exports one.
  // A later known value wins, because `export NAME` looks in `vars` first.
  const unknownNames = new Set();
  const setIn = (target, a) => {
    const eq = a.indexOf('=');
    const v = expandWord(a.slice(eq + 1), vars);
    target[a.slice(0, eq)] = v === null ? UNKNOWN : v;
  };
  let here = start;
  for (const words of simpleCommands(command)) {
    let i = 0;
    const isExport = words[0] === 'export';
    if (isExport || words.every((x) => ASSIGN.test(x))) {
      for (const a of words.slice(isExport ? 1 : 0)) {
        const eq = a.indexOf('=');
        if (eq <= 0) {
          if (isExport && a in vars) exported[a] = vars[a];
          else if (isExport && unknownNames.has(a)) exported[a] = UNKNOWN;
          continue;
        }
        const name = a.slice(0, eq);
        if (isExport || name in exported) setIn(exported, a);
        const v = expandWord(a.slice(eq + 1), vars);
        if (v === null) {
          delete vars[name]; // unknown value: the variable stays unknown
          unknownNames.add(name);
        } else vars[name] = v;
      }
      continue;
    }
    // `VAR=x git commit` and `env VAR=x git commit` set VAR for that one command only.
    const cmdEnv = { ...exported };
    while (i < words.length && ASSIGN.test(words[i])) setIn(cmdEnv, words[i++]);
    if (words[i] === 'env') {
      i++;
      while (i < words.length && (ASSIGN.test(words[i]) || words[i].startsWith('-'))) {
        if (ASSIGN.test(words[i])) setIn(cmdEnv, words[i]);
        i++;
      }
    }
    while (SKIP_WORDS.has(words[i])) i++;
    const prog = words[i];
    if (prog === 'cd' || prog === 'pushd') {
      const d = words[i + 1];
      if (d && d !== '-') {
        const e = expandWord(d, vars);
        here = e === null ? start : path.resolve(here, e);
      }
      continue;
    }
    if (prog === 'gh') {
      if (words[i + 1] === 'pr' && words[i + 2] === 'merge') found.push({ kind: 'merge', dir: here });
      continue;
    }
    if (prog !== 'git') continue;
    let dir = here;
    i++;
    while (i < words.length && words[i].startsWith('-')) {
      if (words[i] === '-C') {
        const e = expandWord(words[i + 1] || '.', vars);
        dir = e === null ? start : path.resolve(dir, e);
        i += 2;
      } else i += GIT_OPT_WITH_ARG.has(words[i]) ? 2 : 1;
    }
    const sub = words[i];
    const rest = words.slice(i + 1);
    if (sub === 'commit') found.push({ kind: 'commit', dir, env: cmdEnv });
    else if (sub === 'merge' && !rest.some((a) => ['--abort', '--continue', '--quit'].includes(a))) found.push({ kind: 'merge', dir });
    else if (sub === 'push' && !rest.includes('--dry-run') && !rest.includes('-n')) found.push({ kind: 'push', dir, args: rest });
  }
  return found;
}

// ── The commit trailer and the branch record ────────────────────────────────────────────

const TICKET_KEY_RE = /^TCK-\d+$/;
const openEntry = (e) => !!e && typeof e.key === 'string' && TICKET_KEY_RE.test(e.key) && !isClosed(e.status);

/** The key of the open ticket bound to this Claude Code session (CLAUDE_CODE_SESSION_ID), or null.
 *  Only in a repo the switch file lists: git runs the hook at the top of the working tree, so
 *  `dir` (the cwd) is the repo being committed to. The cache file is named by the hook-payload id;
 *  after /clear that differs from the bound id, so an entry whose bound_session_id matches counts
 *  too (ids compared without case). */
export function trailerKey(env = process.env, dir = process.cwd()) {
  if (env.TCK_SESSION_HOOK === 'off') return null;
  const sw = loadSwitch();
  if (!sw || !repoOf(dir, sw)) return null;
  const sid = String(env.CLAUDE_CODE_SESSION_ID || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(sid)) return null;
  const own = readCache(sid);
  // TCK-1907: a ticket of a study space gets no "Ticket:" line.
  if (openEntry(own)) return isStudy(own) ? null : own.key;
  const want = sid.toLowerCase();
  try {
    for (const name of fs.readdirSync(cacheDir())) {
      if (!/^[A-Za-z0-9_-]+\.json$/.test(name)) continue; // never <sid>.gate.json
      let e = null;
      try {
        e = JSON.parse(fs.readFileSync(path.join(cacheDir(), name), 'utf8'));
      } catch {
        continue;
      }
      if (openEntry(e) && String(e.bound_session_id || '').toLowerCase() === want) return isStudy(e) ? null : e.key;
    }
  } catch {
    /* no cache dir */
  }
  return null;
}

/** After a bound session commits on a feature branch of a repo with a deploy branch, record the branch once. */
async function recordBranch(sessionId, entry, p, sw) {
  const hit = gitCheckpoints(p.tool_input && p.tool_input.command, p.cwd).find((c) => c.kind === 'commit' || c.kind === 'merge');
  const repo = hit && repoOf(hit.dir, sw);
  if (!repo || !repo.deployBranch) return;
  const branch = git(hit.dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!branch || branch === 'HEAD' || branch === repo.deployBranch || entry.branch === branch) return;
  const cfg = loadConfig(p.cwd);
  if (!cfg) return;
  try {
    await api(cfg, 'PATCH', keyPath(entry.key), { branch });
  } catch {
    return; // offline, or the ticket refuses edits: try again at the next commit
  }
  writeCache(sessionId, { ...entry, branch });
}

// ── The "which ticket?" checkpoint ──────────────────────────────────────────────────────

/** Every checkpoint of this tool call that is in a listed repository (the gate uses the first). */
function findCheckpoints(p, sw) {
  if (!sw || sw.repos.length === 0) return [];
  if (p.tool_name === 'ExitPlanMode') {
    const repo = repoOf(p.cwd, sw);
    return repo ? [{ kind: 'plan', dir: p.cwd, repo }] : [];
  }
  if (p.tool_name !== 'Bash') return [];
  const hits = [];
  for (const c of gitCheckpoints(p.tool_input && p.tool_input.command, p.cwd)) {
    const repo = repoOf(c.dir, sw);
    if (repo) hits.push({ ...c, repo });
  }
  return hits;
}

// ── Push sync: the deploy branch moved, so which tickets did it carry? ──────────────────

function gitOk(dir, args) {
  try {
    execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore', timeout: 3000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

const pushPath = (sessionId) => path.join(cacheDir(), `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.push.json`);

const PUSH_OPT_WITH_ARG = new Set(['-o', '--push-option', '--receive-pack', '--exec']);
const PUSH_RECORD_MAX_MS = 15 * 60 * 1000;

/** The remote a `git push` names (the first word that is not an option or an option's value), else origin. */
export function pushRemote(args) {
  const a = args || [];
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith('--repo=')) return a[i].slice('--repo='.length) || 'origin';
    if (a[i] === '--repo') return a[i + 1] || 'origin';
    if (PUSH_OPT_WITH_ARG.has(a[i])) {
      i++;
      continue;
    }
    if (a[i].startsWith('-')) continue;
    return !a[i].includes(':') && !a[i].includes('/') ? a[i] : 'origin';
  }
  return 'origin';
}

/** Before a push: note where the remote-tracking deploy branch is, to compare after it. The
 *  record belongs to this one Bash call (tool_use_id): a push that fails or is refused never
 *  reaches PostToolUse, and its record must not be read back by a later, unrelated call. */
function notePush(sessionId, hit, toolUseId, command) {
  if (!hit || hit.kind !== 'push' || !hit.repo.deployBranch) return;
  const remote = pushRemote(hit.args);
  const ref = `refs/remotes/${remote}/${hit.repo.deployBranch}`;
  const before = git(hit.dir, ['rev-parse', '--verify', '-q', ref]);
  try {
    fs.mkdirSync(cacheDir(), { recursive: true });
    fs.writeFileSync(
      pushPath(sessionId),
      JSON.stringify({ dir: hit.dir, remote, deployBranch: hit.repo.deployBranch, before, at: Date.now(), tool_use_id: toolUseId || null, command: String(command || '') }),
    );
  } catch {
    /* fail open */
  }
}

/**
 * Whether a ticket is in a Jot space: null is the default space, a number is another one, and undefined asks for every
 * space. A ticket that names no space at all (`space_id` missing) is in none, so a list never shows a ticket whose space
 * is unknown (TCK-2136).
 */
const inSpace = (issue, space) => space === undefined || (!!issue && issue.space_id !== undefined && issue.space_id === space);

/** The open tickets at one status, of one Jot space (undefined: every space), asked once for the life of this process
 *  (one hook event), so the reconcile and the waiting list share one request. The server filters by space, and each row
 *  is checked again here. null = the server did not answer. */
const listed = new Map();
function listByStatus(cfg, status, space) {
  const query = `status=${status}${space === undefined ? '' : `&space=${space === null ? 'default' : space}`}`;
  if (!listed.has(query)) {
    listed.set(
      query,
      api(cfg, 'GET', `/api/mcp/backlog/issues?${query}`).then(
        (data) => (data && Array.isArray(data.issues) ? data.issues : []).filter((i) => inSpace(i, space)),
        () => null,
      ),
    );
  }
  return listed.get(query);
}

/** Open tickets at ready_to_merge / deploying whose recorded branch is contained in `tip` (the
 *  reconcile). `fresh` = this push brought it in: it was not already in `before`. Only a fresh
 *  branch is evidence that moves the bound ticket; every merged one is listed for the owner. A push asks for every
 *  space (its own commits are the evidence); a Chief's list is of its space. */
async function mergedTickets(cfg, dir, remote, deployBranch, tip, before, space) {
  const found = [];
  for (const status of ['ready_to_merge', 'deploying']) {
    const issues = await listByStatus(cfg, status, space);
    if (!issues) continue;
    for (const i of issues) {
      if (!i || !i.key || typeof i.branch !== 'string' || !i.branch || i.branch === deployBranch) continue;
      const ref = [`refs/heads/${i.branch}`, `refs/remotes/${remote}/${i.branch}`].find((r) => git(dir, ['rev-parse', '--verify', '-q', r]));
      if (!ref || !gitOk(dir, ['merge-base', '--is-ancestor', ref, tip])) continue;
      found.push({ issue: i, fresh: !!before && !gitOk(dir, ['merge-base', '--is-ancestor', ref, before]) });
    }
  }
  return found;
}

/** What THIS push did to the deploy branch, from the remote-tracking branch's reflog: the
 *  "update by push" entries written since the record. A fetch or pull in the same command
 *  moves the same ref, but never with that subject, so other sessions' pushes are not counted.
 *  Without a reflog (core.logAllRefUpdates=false), the push's own "old..new  x -> <branch>" line. */
function pushedRange(rec, response) {
  const ref = `refs/remotes/${rec.remote}/${rec.deployBranch}`;
  const lines = git(rec.dir, ['reflog', 'show', '--date=unix', '--format=%H%x09%gd%x09%gs', ref]).split('\n').filter(Boolean);
  if (lines.length) {
    const entries = lines.map((l) => {
      const [sha, gd = '', subject = ''] = l.split('\t');
      return { sha, t: Number((gd.match(/@\{(\d+)\}/) || [])[1]), subject };
    });
    // The reflog is newest first. The updates made since the record are the entries above the
    // newest one that still holds the recorded value (all of them when the ref did not exist).
    let end = entries.length;
    if (rec.before) {
      end = entries.findIndex((e) => e.sha === rec.before);
      if (end < 0) {
        // The recorded value is gone from the reflog (expired or rewritten): fall back to time.
        const since = Math.floor((rec.at || 0) / 1000);
        end = entries.findIndex((e) => !(e.t >= since));
        if (end < 0) end = entries.length;
      }
    }
    let newest = -1;
    let oldest = -1;
    for (let i = 0; i < end; i++) {
      if (!/^update by push/.test(entries[i].subject)) continue;
      if (newest < 0) newest = i;
      oldest = i;
    }
    if (newest < 0) return null; // this call did not push the deploy branch
    return { before: entries[oldest + 1] ? entries[oldest + 1].sha : null, after: entries[newest].sha };
  }
  const text = response && typeof response === 'object' ? `${response.stdout || ''}\n${response.stderr || ''}` : String(response || '');
  const esc = rec.deployBranch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = text.match(new RegExp(`([0-9a-f]{7,40})\\.{2,3}([0-9a-f]{7,40})\\s+\\S+\\s+->\\s+(?:refs/heads/)?${esc}\\b`));
  if (!m) return null;
  const full = (x) => git(rec.dir, ['rev-parse', '--verify', '-q', `${x}^{commit}`]) || null;
  const after = full(m[2]);
  return after ? { before: full(m[1]), after } : null;
}

/** After a push: if this push moved the deploy branch, move the bound ticket and list the others. */
async function afterPush(sessionId, entry, rec, cwd, response) {
  const moved = pushedRange(rec, response);
  if (!moved) return null;
  const { before, after } = moved;
  const range = before ? [`${before}..${after}`] : ['-n', '1', after];
  const trailerKeys = new Set(
    git(rec.dir, ['log', '--format=%(trailers:key=Ticket,valueonly)', ...range])
      .split(/\s+/)
      .filter((k) => /^TCK-\d+$/i.test(k))
      .map((k) => k.toUpperCase()),
  );
  const cfg = loadConfig(cwd);
  const merged = cfg ? await mergedTickets(cfg, rec.dir, rec.remote, rec.deployBranch, after, before) : [];
  const status = new Map(merged.map((m) => [m.issue.key, m.issue.work_status]));
  const short = after.slice(0, 12);
  const lines = [];
  const live = openEntry(entry) ? entry : null;
  // The bound ticket moves only on evidence in THIS push, and only when the push's start is known.
  const evidence = !!live && !!before && (trailerKeys.has(live.key) || merged.some((m) => m.fresh && m.issue.key === live.key));
  if (evidence) {
    const now = await setStatus(sessionId, live, 'deploying', cwd);
    lines.push(
      now
        ? `[tck-session] The push moved ${rec.deployBranch} to ${short}, and it holds the work of ${live.key}, so ${live.key} is ${now}. Verify the live deployment; as soon as it passes, set ${live.key} to shipped yourself (mcp__noesis__backlog_set_status) — the owner's "ship it" already covers it, so do not ask again, and never say the session can close while it is still deploying.`
        : `[tck-session] The push moved ${rec.deployBranch} to ${short}, and it holds the work of ${live.key}, but the hook could not set ${live.key} to deploying (the server refused or did not answer). Set it yourself (mcp__noesis__backlog_set_status), verify the live deployment, then set it to shipped as soon as the check passes — the owner's "ship it" already covers it.`,
    );
  }
  const keys = [...new Set([...trailerKeys, ...merged.map((m) => m.issue.key)])].filter((k) => !(live && k === live.key)).slice(0, 10);
  const looked = await Promise.all(
    keys.map(async (key) => {
      if (status.has(key)) return [key, status.get(key)];
      if (!cfg) return [key, null];
      try {
        const res = await api(cfg, 'GET', keyPath(key));
        return [key, res && res.issue ? res.issue.work_status : null];
      } catch {
        return [key, null];
      }
    }),
  );
  const others = looked.filter(([, st]) => st && !isClosed(st)).map(([key, st]) => `${key} (${st})`);
  if (others.length) {
    lines.push(
      `[tck-session] ${rec.deployBranch} (${short}) also holds the work of ${others.join(', ')}, not bound to this session. Ask the owner whether to mark each one Shipped; on a yes, call mcp__noesis__backlog_ship(key, commit: "${after}").`,
    );
  }
  return lines.length ? lines.join('\n') : null;
}

/** When the session's transcript began: the earliest "timestamp" in its first 64 KB. */
function transcriptStart(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    let min = Infinity;
    for (const line of buf.toString('utf8', 0, n).split('\n')) {
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue; // the cut-off last line, or not JSON
      }
      const t = rec && typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) : NaN;
      if (Number.isFinite(t) && t < min) min = t;
    }
    if (Number.isFinite(min)) return min;
    const st = fs.statSync(file);
    return st.birthtimeMs || st.mtimeMs;
  } catch {
    return null; // no transcript yet: a new session
  }
}

/** Whether this session may be stopped to ask the owner. */
function gateApplies(p, sw) {
  if (process.env.CLAUDE_CODE_SESSION_ATTENDED === '0') return false; // claude -p, SDK runs: nobody to ask
  if (sw.gateSince && p.transcript_path) {
    const t = transcriptStart(p.transcript_path);
    if (t != null && t < sw.gateSince) return false; // began before the checkpoint existed
  }
  return true;
}

const gatePath = (sessionId) => path.join(cacheDir(), `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.gate.json`);

function gateOpen(sessionId) {
  try {
    return JSON.parse(fs.readFileSync(gatePath(sessionId), 'utf8')).noTicket === true;
  } catch {
    return false;
  }
}

function writeGate(sessionId, entry) {
  fs.mkdirSync(cacheDir(), { recursive: true });
  fs.writeFileSync(gatePath(sessionId), JSON.stringify({ ...entry, at: Date.now() }));
}

// TCK-2000 (AC12): the step the which-ticket gate just stopped, so `--hold` may let its Ticket question wait for the
// owner or the Chief of Staff on the Chief view. Only plan approval and a commit qualify; a merge or a push stays with the
// owner in the terminal.
const ticketAskPath = (sessionId) => path.join(cacheDir(), `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.ticketask.json`);
/** How long after the gate stopped a step its Ticket question may still wait on the Chief view. */
const TICKET_ASK_MS = 10 * 60 * 1000;
const TICKET_ASK_MOMENTS = ['plan', 'commit'];

function noteTicketAsk(sessionId, moment) {
  try {
    fs.mkdirSync(cacheDir(), { recursive: true });
    fs.writeFileSync(ticketAskPath(sessionId), JSON.stringify({ moment, at: Date.now() }));
  } catch {
    /* no file: the question shows in the terminal, as before */
  }
}

/**
 * The step ('plan' or 'commit') whose Ticket question may wait for the owner or the Chief of Staff, or null. Only the
 * hook's own question counts: one question headed Ticket, asked within TICKET_ASK_MS of the gate stopping plan approval
 * or a commit. Any other question, and the Ticket question of a merge or a push, stays in the terminal.
 */
export function ticketAskMoment(sessionId, toolInput, now = Date.now()) {
  const qs = toolInput && Array.isArray(toolInput.questions) ? toolInput.questions : null;
  if (!qs || qs.length !== 1 || !qs[0] || String(qs[0].header || '').trim().toLowerCase() !== ASK_HEADER.toLowerCase()) return null;
  let rec;
  try {
    rec = JSON.parse(fs.readFileSync(ticketAskPath(sessionId), 'utf8'));
  } catch {
    return null;
  }
  if (!rec || !TICKET_ASK_MOMENTS.includes(rec.moment) || typeof rec.at !== 'number' || rec.at > now || now - rec.at > TICKET_ASK_MS) return null;
  return rec.moment;
}

const loopSession = (sessionId, sw) => fs.existsSync(path.join(sw.loopMarkerDir, `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.json`));

const MOMENT = { plan: 'approving this plan', commit: 'this git commit', merge: 'this merge', push: 'this push' };

/** Open tickets most likely to be this work: the one named in the branch, then the ones bound to this folder, then the newest. */
async function candidates(cfg, dir) {
  if (!cfg) return { list: [], note: 'no Noesis token on this computer' };
  let data;
  try {
    data = await api(cfg, 'GET', '/api/mcp/backlog/issues');
  } catch {
    return { list: [], note: 'the Noesis server did not answer' };
  }
  const issues = (data && Array.isArray(data.issues) ? data.issues : []).filter((i) => i && OPEN.includes(i.work_status));
  const m = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).match(/tck-?(\d+)/i);
  const fromBranch = m ? `TCK-${m[1]}` : null;
  const here = (i) => !!i.bound_cwd && (dir === i.bound_cwd || String(dir).startsWith(i.bound_cwd + path.sep));
  const rank = (i) => (i.key === fromBranch ? 0 : here(i) ? 1 : i.bound_session_id ? 3 : 2);
  // A listed repository is never a study one, so a ticket of such a space is likely only when the branch or the
  // folder names it (TCK-2136: before, a Noesis commit could be offered Acme tickets).
  const kinds = profileKinds();
  const elsewhere = (i) => typeof i.space === 'string' && kinds[i.space.toLowerCase()] === 'study';
  const list = issues
    .filter((i) => rank(i) < 2 || !elsewhere(i))
    .sort((a, b) => rank(a) - rank(b) || String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
    .slice(0, 5);
  return { list, note: list.length ? '' : 'no open ticket' };
}

function gateReason(hit, cands, moment = hit.kind) {
  const fmt = (i) => {
    const title = String(i.title || '').replace(/\s+/g, ' ').trim();
    const where = i.bound_session_id ? `, bound on ${i.bound_machine || 'another session'}` : '';
    return `${i.key} (${i.work_status}${where}): ${title.length > 90 ? title.slice(0, 89) + '…' : title}`;
  };
  const lines = [
    `[tck-session] No Jot ticket is bound to this session, and ${MOMENT[hit.kind]} in ${hit.repo.remote} needs one. The owner or the Chief of Staff decides which ticket this work belongs to; do not retry until one of them has answered. ${TICKET_ASK_MOMENTS.includes(moment) ? 'This question waits on the Chief view, where the owner or the Chief of Staff answers it (TCK-2000).' : 'At a merge or a push, only the owner answers it, in the terminal.'}`,
    `Ask with AskUserQuestion: one question whose header is exactly "${ASK_HEADER}", with options: up to two likely tickets (label = the key, e.g. "TCK-12"), then "${NEW_TICKET}", then "${NO_TICKET}".`,
    cands.list.length
      ? `Likely tickets: ${cands.list.map(fmt).join(' · ')}. If none fits, search with mcp__noesis__backlog_get(query: …).`
      : `No likely ticket to list (${cands.note}); search with mcp__noesis__backlog_get(query: …) before you ask.`,
    `Then: a ticket -> mcp__noesis__backlog_bind(key, status: the status the work has really reached), and retry. A new ticket -> create it from the owner's words (mcp__noesis__backlog_upsert_issue), bind it, and retry. "${NO_TICKET}" -> retry; this hook records the answer. Never bind a ticket that the owner or the Chief of Staff did not choose, and never answer the question yourself.`,
  ];
  return lines.join('\n');
}

const loopNote = (hit) =>
  `[tck-session] No Jot ticket is bound to this loop session (${MOMENT[hit.kind]} in ${hit.repo.remote}). Go on without one: never bind a ticket that the owner or the Chief of Staff did not choose, and add a NEEDS-ATTENTION line to the loop state: "no Jot ticket was bound to this loop".`;

const commitNote = (entry) =>
  isStudy(entry)
    ? `[tck-session] This commit belongs to ${entry.key} (status: ${entry.status}), a ticket of a study space: it carries no "Ticket:" line, and it is never pushed.`
    : `[tck-session] This commit belongs to ${entry.key} (status: ${entry.status}); it will carry the trailer "Ticket: ${entry.key}". If it is other work, tell the owner; with their OK, commit it with NOESIS_TICKET=none in front of the command (no trailer).`;

/** Each question of an AskUserQuestion call with the owner's answer: [{ header, question, answer }]. */
function askAnswers(p) {
  const pick = (v) => {
    if (typeof v === 'string') {
      try {
        return JSON.parse(v);
      } catch {
        return null;
      }
    }
    return v && typeof v === 'object' ? v : null;
  };
  const res = pick(p.tool_response) || {};
  const input = pick(p.tool_input) || {};
  const qs = Array.isArray(res.questions) ? res.questions : Array.isArray(input.questions) ? input.questions : [];
  const answers = (res.answers && typeof res.answers === 'object' ? res.answers : input.answers) || {};
  return qs
    .filter((x) => x && typeof x.question === 'string')
    .map((x) => ({ header: String(x.header || '').trim(), question: x.question, answer: typeof answers[x.question] === 'string' ? answers[x.question].trim() : null }));
}

/** The owner's answer to the hook's "Ticket" question, from an AskUserQuestion call. */
export function ticketAnswer(p) {
  const q = askAnswers(p).find((x) => x.header.toLowerCase() === ASK_HEADER.toLowerCase());
  return q ? q.answer : null;
}

/** The tickets the owner answered "Ship it now" for, in the "Ship" or "Waiting" question: the key
 *  the question names, or for a "Ship" question without one, this session's ticket. */
export function shipNowKeys(p, entry) {
  const keys = [];
  for (const q of askAnswers(p)) {
    const h = q.header.toLowerCase();
    if (h !== SHIP_HEADER.toLowerCase() && h !== WAIT_HEADER.toLowerCase()) continue;
    if (!q.answer || !q.answer.toLowerCase().startsWith(SHIP_NOW.toLowerCase())) continue;
    const m = q.question.match(/\bTCK-\d+\b/i);
    const key = m ? m[0].toUpperCase() : h === SHIP_HEADER.toLowerCase() && entry ? entry.key : null;
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/**
 * The refusal of a "Waiting" question that names another session's ticket, else null (TCK-2136). The Chief of Staff of
 * the ticket's space names it in its report (chiefLists). Until then a session start told any session to ask, and an
 * older copy of the texts may still say so: a text can be followed or not, so the question is stopped here.
 */
export function waitingRefusal(p, entry) {
  if (p.tool_name !== 'AskUserQuestion') return null;
  const own = entry && typeof entry.key === 'string' ? entry.key.toUpperCase() : null;
  const keys = askAnswers(p)
    .filter((q) => q.header.toLowerCase() === WAIT_HEADER.toLowerCase())
    .flatMap((q) => q.question.match(/\bTCK-\d+\b/gi) || [])
    .map((k) => k.toUpperCase());
  const others = [...new Set(keys)].filter((k) => k !== own);
  if (!others.length) return null;
  return `[tck-session] Refused (TCK-2136): a "${WAIT_HEADER}" question about ${others.join(', ')}, which this session does not hold. Only the Chief of Staff of a ticket's Jot space brings a waiting ticket to the owner, and it does so in its report, not in a question. Go on with this session's own work, and do not ask about ${others.length > 1 ? 'these tickets' : 'this ticket'} in another way. The exception is a ticket whose work your own commit holds, or that this hook lists after your push: name it, and ship it with mcp__noesis__backlog_ship on the owner's yes.`;
}

/** "Ship it now" counts as "ship it": the ship steps, after a bind when the ticket is not this session's. */
function shipNowNote(key, entry) {
  const live = entry && !isClosed(entry.status) ? entry : null;
  if (live && live.key === key) return `[tck-session] ${shipNote(live)}`;
  const busy = live ? ` This session holds ${live.key}: ask the owner before you switch (backlog_bind with switch: true).` : '';
  return `[tck-session] The owner said "${SHIP_NOW}" for ${key}. Bind it here first (mcp__noesis__backlog_bind, status "ready_to_merge"; force: true when another session holds it).${busy} ${shipNote({ key })}`;
}

/** A ticket just set to ready_to_merge: the owner is asked now, with a question, not in a sentence. */
const handOffNote = (key, bt = false) =>
  `[tck-session] ${key} is now ready_to_merge: only the owner's "ship it" is left. End this turn with AskUserQuestion, header "${SHIP_HEADER}", question "Ship ${key} now?", options "${SHIP_NOW}" (description "${bt ? 'set it to shipped after your review of the team member\'s pull request: no merge and no push' : 'merge to main, push and verify the deploy'}") and "Not yet" (description "keep it at Ready to merge");${bt ? ' it is a ticket of a study space, so its ship never merges and never pushes;' : ''} never write the word "ticket" or another ticket key into it, so the Chief of Staff may answer it under the ship rule (TCK-2000) — a sentence at the end of a reply is easy to miss, and nothing asks again until the Chief of Staff names it in a report, a day later or more. If the owner must still do something first (create a store, set a key, answer a question), it is not ready_to_merge: set it to iterating and post that step on the ticket (mcp__noesis__backlog_post_message, kind "question").`;

function answerNote(sessionId, answer) {
  const lower = answer.toLowerCase();
  if (lower === NO_TICKET.toLowerCase()) {
    writeGate(sessionId, { noTicket: true, answer });
    return `[tck-session] Recorded: the owner chose no ticket for this session's work. Retry the step that was blocked.`;
  }
  if (lower.startsWith(NEW_TICKET.toLowerCase())) {
    return `[tck-session] The owner or the Chief of Staff chose a new ticket. Create it from the owner's own words for this work (mcp__noesis__backlog_upsert_issue), bind it (mcp__noesis__backlog_bind), then retry the step that was blocked.`;
  }
  const keys = answer.match(/\bTCK-\d+\b/gi) || [];
  if (keys.length === 1) {
    const key = keys[0].toUpperCase();
    return `[tck-session] The owner or the Chief of Staff chose ${key}. Bind it now: mcp__noesis__backlog_bind(key: "${key}", status: the status the work has really reached), then retry the step that was blocked.`;
  }
  return null; // free text: Claude reads it and acts on it
}

/**
 * A prompt the owner typed (TCK-2000): not a slash command, and not a machine message. A task notification, a local
 * command, a reminder or a message from another session starts with a tag, and the Chief of Staff's messages start with
 * "Chief of Staff:". A message from another session can also arrive as "Another Claude session sent a message:" before
 * its tag, and a compaction summary starts "This session is being continued from a previous conversation" (TCK-2031:
 * the Chief's message of 2026-12-07 quoted "Ship it" and made the hook report that the owner asked to ship).
 */
const MACHINE_PROMPT_RE =
  /^\s*(?:<[a-z][\w-]*[\s>]|Chief of Staff:|Another Claude session sent a message:|This session is being continued from a previous conversation)/i;
export function ownerTyped(prompt) {
  const t = String(prompt ?? '').trim();
  return t.length > 0 && !t.startsWith('/') && !MACHINE_PROMPT_RE.test(t);
}

/** The ticket statuses at which the owner tests delivered work and may type new input instead of "ship it" (TCK-2000). */
const NEW_INPUT_STATUSES = ['ready_to_merge', 'iterating'];

/**
 * The reminder for the owner's new input on delivered work (TCK-2000, AC14). The session posts the request itself: the
 * hook never posts the owner's prompt. In plan mode the new-plan line above it says which status to set, so this one
 * asks only for the post.
 */
const newInputNote = (entry, plan = false) =>
  `[tck-session] ${entry.key} is at ${entry.status === 'ready_to_merge' ? 'Ready to merge' : 'Iterating'}. If this prompt asks for a change or reports a problem, ` +
  `first post the owner's request on the ticket with mcp__noesis__backlog_post_message (the owner's own words, with the English corrected)` +
  (plan ? '; the line above says which status to set for the new plan. ' : `, then set ${entry.key} to iterating with mcp__noesis__backlog_set_status. `) +
  'The Chief of Staff and Live-Chat read the ticket, not this session. A plain question, a "ship it" or an answer to your own question is not new input.';

const shipNote = (entry) =>
  isStudy(entry)
    ? `The owner asked to ship ${entry.key}, a ticket of a study space (TCK-1907): never merge and never push. Its fix stays in its study worktree, and the owner reviews the team member's pull request. Set ${entry.key} to shipped only when the owner says so after that review.`
    : `The owner asked to ship. The ship steps for ${entry.key}: set it to deploying (mcp__noesis__backlog_set_status), merge and push, verify the live deployment, then set it to shipped — shipped only after the live check.`;

const unboundShipNote = () =>
  `[tck-session] The owner asked to ship, and no Jot ticket is bound to this session. Before you merge or push, ask the owner which ticket this ships: AskUserQuestion with the header "${ASK_HEADER}" (likely tickets, "${NEW_TICKET}", "${NO_TICKET}").`;

function cacheDir() {
  return process.env.TCK_BINDINGS_DIR || path.join(os.homedir(), '.claude', 'tck-bindings');
}

function cachePath(sessionId) {
  return path.join(cacheDir(), `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.json`);
}

function readCache(sessionId) {
  try {
    return JSON.parse(fs.readFileSync(cachePath(sessionId), 'utf8'));
  } catch {
    return null;
  }
}

/** Delete other sessions' cache files untouched for PRUNE_MS (best effort). */
function prune(keep) {
  try {
    const dir = cacheDir();
    const cutoff = Date.now() - PRUNE_MS;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(dir, name);
      if (file === keep) continue;
      try {
        if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
      } catch {
        /* raced with another session */
      }
    }
  } catch {
    /* no dir yet */
  }
}

function writeCache(sessionId, entry) {
  fs.mkdirSync(cacheDir(), { recursive: true });
  fs.rmSync(closedPath(sessionId), { force: true });
  const file = cachePath(sessionId);
  fs.writeFileSync(file, JSON.stringify({ ...entry, checkedAt: Date.now() }));
  prune(file);
}

function dropCache(sessionId) {
  try {
    fs.unlinkSync(cachePath(sessionId));
  } catch {
    /* already gone */
  }
}

// TCK-2193: a closed ticket releases its binding, so the cache above is dropped. This note keeps its key: the session's next
// question still waits on the Chief view, and a question in plain text is still noticed. The next binding removes it. An
// unbind, or a reset by the owner, leaves none.
const closedPath = (sessionId) => path.join(cacheDir(), `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.closed.json`);

function noteClosed(sessionId, key, status) {
  try {
    fs.mkdirSync(cacheDir(), { recursive: true });
    fs.writeFileSync(closedPath(sessionId), JSON.stringify({ key, status }));
  } catch {
    /* a read-only home: the question stays in the terminal, as before */
  }
}

/** The ticket that this session held when it was closed, `{ key, status }`, or null. */
function readClosed(sessionId) {
  const bound = readCache(sessionId); // a closed ticket whose binding was not released
  if (bound && TICKET_KEY_RE.test(String(bound.key)) && isClosed(bound.status)) return { key: bound.key, status: bound.status };
  try {
    const c = JSON.parse(fs.readFileSync(closedPath(sessionId), 'utf8'));
    return c && typeof c.key === 'string' && TICKET_KEY_RE.test(c.key) ? c : null;
  } catch {
    return null;
  }
}

/** The `noesis` MCP server's env: user scope first, then this project's local scope. */
function mcpEnv(cwd) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8'));
    const user = cfg && cfg.mcpServers && cfg.mcpServers.noesis && cfg.mcpServers.noesis.env;
    if (user && user.NOESIS_API_TOKEN) return user;
    const proj = cwd && cfg && cfg.projects && cfg.projects[cwd];
    const local = proj && proj.mcpServers && proj.mcpServers.noesis && proj.mcpServers.noesis.env;
    return local || user || {};
  } catch {
    return {};
  }
}

/**
 * The token that `noesis-mcp login` saved for this address, or null (TCK-2154). The rules are those of
 * src/credentials.ts and scripts/noesis-credentials.mjs: this file is copied alone, so it carries its own copy.
 */
export function hookSavedToken(url, env = process.env) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const file = path.join(env.NOESIS_AGENT_RUN_DIR || path.join(os.homedir(), '.noesis-agent'), 'credentials.json');
    const { tokens } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entry = Object.hasOwn(tokens, u.origin) ? tokens[u.origin] : null;
    return entry && typeof entry.token === 'string' && /^noe_[0-9a-f]{40}$/.test(entry.token) ? entry.token : null;
  } catch {
    return null;
  }
}

/** {token, baseUrl} from the environment, else the MCP server's own config, else the saved sign-in; null = no token. */
export function loadConfig(cwd) {
  let token = process.env.NOESIS_API_TOKEN || '';
  let baseUrl = process.env.NOESIS_API_URL || '';
  if (!token || !baseUrl) {
    const env = mcpEnv(cwd);
    token = token || env.NOESIS_API_TOKEN || '';
    baseUrl = baseUrl || env.NOESIS_API_URL || '';
  }
  baseUrl = (baseUrl || 'https://noesisbrain.com').replace(/\/+$/, '');
  token = token || hookSavedToken(baseUrl) || '';
  return token ? { token, baseUrl } : null;
}

const CLIENT_OS = process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux';

/** One API call with a short timeout (a held request's calls pass a longer one). Throws { status, code } on a non-OK answer. */
async function api(cfg, method, p, body, timeoutMs = TIMEOUT_MS) {
  const res = await fetch(cfg.baseUrl + p, {
    method,
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json', 'X-Client-OS': CLIENT_OS },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty or not JSON */
  }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    err.code = data && typeof data.error_code === 'string' ? data.error_code : null;
    throw err;
  }
  return data;
}

const keyPath = (key) => `/api/mcp/backlog/issues/${encodeURIComponent(key)}`;

/** For each target status, the only status the hook may move a ticket from (never a closed one). */
const FORWARD = {
  ready_to_implement: ['planning'],
  implementing: ['ready_to_implement'],
  planning: ['ready_to_implement'], // a rejected plan
  deploying: ['implementing', 'iterating', 'ready_to_merge'], // its work reached the deploy branch
};

/** Set the bound ticket's status, as the bound session. Returns the new status or null. */
async function setStatus(sessionId, entry, status, cwd) {
  if (entry.status === status) return status;
  if (isClosed(entry.status) || !(FORWARD[status] || []).includes(entry.status)) return null;
  const cfg = loadConfig(cwd);
  if (!cfg) return null;
  try {
    const res = await api(cfg, 'POST', `${keyPath(entry.key)}/status`, {
      session_id: entry.bound_session_id,
      machine: entry.machine ?? null,
      status,
    });
    const issue = res && res.issue;
    if (issue && !issue.bound_session_id) {
      dropCache(sessionId);
      if (isClosed(issue.work_status)) noteClosed(sessionId, entry.key, issue.work_status);
      return null;
    }
    const now = (issue && issue.work_status) || status;
    writeCache(sessionId, { ...entry, status: now });
    return now;
  } catch (e) {
    // The owner reset the binding, another session took the ticket over, or it was closed.
    if (e && e.status === 409 && ['NOT_BOUND', 'BOUND_ELSEWHERE', 'TICKET_CLOSED'].includes(e.code)) {
      dropCache(sessionId);
      if (e.code === 'TICKET_CLOSED') noteClosed(sessionId, entry.key, null);
    }
    return null;
  }
}

/**
 * Reads the bound ticket from the server again now (TCK-2000), whatever the cache's age: its status and machine go into
 * the cache. Returns the fresh entry, or null when the ticket is no longer bound to this session (the cache is dropped)
 * or the server cannot be read.
 */
async function reread(sessionId, entry, cwd) {
  const cfg = loadConfig(cwd);
  if (!cfg) return null;
  try {
    const res = await api(cfg, 'GET', keyPath(entry.key));
    const issue = res && res.issue;
    if (!issue || issue.bound_session_id !== entry.bound_session_id) {
      dropCache(sessionId);
      if (issue && isClosed(issue.work_status)) noteClosed(sessionId, entry.key, issue.work_status);
      return null;
    }
    const fresh = movedSpace({ ...entry, status: issue.work_status, machine: issue.bound_machine ?? entry.machine }, issue);
    writeCache(sessionId, fresh);
    return fresh;
  } catch {
    return null;
  }
}

/** TCK-1907: a ticket moved to another space on the Jot page: its new space, and its kind is read again at the next use. */
function movedSpace(entry, issue) {
  if (!issue || !('space_id' in issue) || (issue.space_id ?? null) === (entry.space_id ?? null)) return entry;
  const { kind, ...rest } = entry;
  return { ...rest, space_id: issue.space_id ?? null };
}

/** Re-check a stale cache against the server; returns the entry, or a note when it is gone. */
async function recheck(sessionId, entry, cwd) {
  if (Date.now() - (entry.checkedAt || 0) < RECHECK_MS) return { entry };
  const cfg = loadConfig(cwd);
  if (!cfg) return { entry };
  try {
    const res = await api(cfg, 'GET', keyPath(entry.key));
    const issue = res && res.issue;
    if (!issue || issue.bound_session_id !== entry.bound_session_id) {
      dropCache(sessionId);
      if (issue && isClosed(issue.work_status)) {
        noteClosed(sessionId, entry.key, issue.work_status);
        return {
          entry: null,
          note: `[tck-session] ${entry.key} was closed (${closedLabel(issue.work_status)}), so its binding to this session was released. A closed ticket never moves: for new work, create a new ticket that names ${entry.key}.`,
        };
      }
      const where = issue && issue.bound_machine ? ` (now held on ${issue.bound_machine})` : '';
      return {
        entry: null,
        note: `[tck-session] ${entry.key} is no longer bound to this session${where} — the owner reset it on the Jot page or another session took it over. Do not bind it again unless the owner asks.`,
      };
    }
    const fresh = movedSpace({ ...entry, status: issue.work_status, machine: issue.bound_machine ?? entry.machine }, issue);
    writeCache(sessionId, fresh);
    return { entry: fresh };
  } catch {
    return { entry }; // fail open: keep the cached view
  }
}

export function reminder(entry, plan = false) {
  const on = entry.machine ? ` on ${entry.machine}` : '';
  if (isClosed(entry.status)) {
    return `[tck-session] This session is still bound to ${entry.key}, which is ${closedLabel(entry.status)}. A closed ticket never moves: before any new plan, release it (mcp__noesis__backlog_unbind) or create a new ticket and bind it with switch: true.`;
  }
  const lines = [
    `[tck-session] This session is bound to ${entry.key} (status: ${entry.status}${on}). Keep it current with mcp__noesis__backlog_set_status: ${isStudy(entry) ? STUDY_LADDER : LADDER}. created and dropped are the owner's.`,
    `Refine the ticket text once when the plan is ready (mcp__noesis__backlog_refine: 70%-120% of the draft's words, the draft's language, no sections or increments). After /clear, run /noesis-ticket link ${entry.key}.`,
  ];
  if (plan && PAST_PLANNING.includes(entry.status)) {
    lines.push(
      `A new plan while ${entry.key} is ${entry.status}: if it is part of ${entry.key}, set ${entry.key} to planning first. If it is not, follow "New work in a bound session" in /noesis-ticket: say why, set ${entry.key} to the status it really reached, create the new ticket, then switch or release.`,
    );
  }
  return lines.join('\n');
}

export function handedOver(prompt) {
  const text = String(prompt || '');
  if (/^\s*\/noesis-ticket\b/i.test(text)) return null; // the skill binds by itself
  for (const re of HANDOVER) {
    const m = text.match(re);
    if (m) return `TCK-${m[1]}`;
  }
  return null;
}

/** The object `field` in the JSON of an MCP tool response (content blocks or a string) that `ok` accepts, or null. */
function responseObject(response, field, ok) {
  const texts = [];
  const walk = (r) => {
    if (r == null) return;
    if (typeof r === 'string') texts.push(r);
    else if (Array.isArray(r)) r.forEach(walk);
    else if (typeof r === 'object') {
      if (r[field]) texts.push(JSON.stringify(r));
      else if (typeof r.text === 'string') texts.push(r.text);
      else if (r.content !== undefined) walk(r.content);
    }
  };
  walk(response);
  for (const t of texts) {
    try {
      const d = JSON.parse(t);
      if (d && d[field] && ok(d[field])) return d[field];
    } catch {
      /* not JSON — e.g. an error text */
    }
  }
  return null;
}

/** Pull the ticket JSON out of an MCP tool response. */
export const responseIssue = (response) => responseObject(response, 'issue', (i) => !!i.key);

/**
 * The Jot space of a Chief of Staff at work, from the server's answer to its coord_heartbeat: {space, name}, where space
 * is null for the default space. null for any other answer: a session with no Chief role, an error (NAME_TAKEN), a Chief
 * that is paused or gone, or a server that does not name the space. The answer is the server's record, so no prompt and
 * no guess decides who is a Chief, or of which space (TCK-2136).
 */
export function chiefOf(response) {
  const s = responseObject(response, 'session', () => true);
  if (!s || s.role !== 'chief' || s.state === 'paused' || s.state === 'gone') return null;
  if (s.space_id !== null && !Number.isInteger(s.space_id)) return null;
  return { space: s.space_id, name: oneLine(s.space, 60) || (s.space_id === null ? 'the default space' : `space ${s.space_id}`) };
}

const out = (event, additionalContext) =>
  additionalContext ? { hookSpecificOutput: { hookEventName: event, additionalContext } } : null;
const pre = (fields) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...fields } });

// ── Chief of Staff (TCK-1890): the inbox, the pause flag, the heartbeat and the warn-only guard ──

/** TCK-2193: the read of the pause at a turn's end waits at most this long. */
const END_READ_MS = 1500;
const COORD_INBOX_MS = 60 * 1000;
const COORD_HEARTBEAT_MS = 5 * 60 * 1000;
const COORD_BODY_MAX = 800;
const SESSION_ID_RE = /^[A-Za-z0-9._:-]{1,100}$/;
/** The characters the server refuses in any text it stores (control, format, invisible, line and paragraph separators). */
const UNSAFE_TEXT_RE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
const fits = (v, max) => typeof v === 'string' && v.length > 0 && Array.from(v).length <= max && !UNSAFE_TEXT_RE.test(v);

/**
 * This session's ids. The hook payload carries the session's current id; the MCP tools stamp the id the MCP
 * server read at spawn, which after /clear is the pre-clear one, and which the ticket binding records. Both
 * are this session: its leases may be held under either, and the Chief may write to either.
 */
function sessionIds(sessionId, entry) {
  const ids = SESSION_ID_RE.test(String(sessionId)) ? [String(sessionId)] : [];
  const bound = String((entry && entry.bound_session_id) || '').trim();
  if (bound && SESSION_ID_RE.test(bound) && !ids.some((x) => x.toLowerCase() === bound.toLowerCase())) ids.push(bound);
  return ids;
}

function coordDir() {
  return process.env.COORD_STATE_DIR || path.join(os.homedir(), '.claude', 'coord-inbox');
}

function coordFile(sessionId) {
  return path.join(coordDir(), `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.json`);
}

function readCoord(sessionId) {
  try {
    const st = JSON.parse(fs.readFileSync(coordFile(sessionId), 'utf8'));
    return st && typeof st === 'object' ? st : {};
  } catch {
    return {};
  }
}

function writeCoord(sessionId, st) {
  try {
    fs.mkdirSync(coordDir(), { recursive: true });
    fs.writeFileSync(coordFile(sessionId), JSON.stringify(st));
  } catch {
    /* a read-only home: the next call tries again */
  }
}

const oneLine = (v, max) => {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim();
  return Array.from(t).length > max ? `${Array.from(t).slice(0, max - 1).join('')}…` : t;
};

function messageLine(m) {
  const from = m.from_actor === 'chief' ? 'the Chief of Staff' : m.from_actor === 'owner' ? 'the owner' : `session ${oneLine(m.from_session || '?', 40)}`;
  const about = m.ticket ? ` about ${oneLine(m.ticket, 30)}` : '';
  const to = m.broadcast ? ' (to every session)' : '';
  return `- #${m.id} from ${from}${about}${to}: ${oneLine(m.body, COORD_BODY_MAX)}`;
}

/**
 * The session's state as the Chief view shows it (TCK-2000). The hook used to report only `running`, so a session that
 * finished or closed stayed "running" for a week. It never sends a note: the server keeps the note the session or the
 * Chief wrote (INC-5a).
 */
const heartbeatBody = (ids, cwd, entry, st, state) => {
  const host = oneLine(os.hostname(), 100);
  const sw = loadSwitch();
  // TCK-2065: the PC's friendly name and its stable id; the host name changes with the network. A name the server would
  // refuse is left out, never cut, as coord_heartbeat and the watcher do.
  const computer = hookComputerName().trim();
  const machineId = hookMachineId();
  return {
    session_id: ids[0],
    state,
    ...(fits(host, 100) ? { machine: host } : {}),
    ...(fits(computer, 100) ? { computer } : {}),
    ...(validMachineId(machineId) ? { machine_id: machineId } : {}),
    ...(fits(cwd, 500) ? { cwd } : {}),
    ...(openEntry(entry) ? { ticket: entry.key } : {}),
    // TCK-1907: with no ticket, the space this computer's switch file names (a ticket's space wins on the server).
    ...(!openEntry(entry) && sw && sw.space ? { space: sw.space } : {}),
    ...(fits(st.name, 100) ? { name: st.name } : {}),
  };
};

/** A background task that has finished (the Stop input's task statuses, Claude Code 2.1.309). */
const FINISHED_TASK = /^(completed|failed|cancelled|canceled|killed|done|error)$/i;

/**
 * The state a turn's end reports: paused while the owner's pause stands; running while a background task is unfinished
 * or a wakeup is armed (that work wakes the session again); idle otherwise.
 */
export function stopState(p, st) {
  if (st && st.paused === true) return 'paused';
  const tasks = Array.isArray(p.background_tasks) ? p.background_tasks : [];
  const crons = Array.isArray(p.session_crons) ? p.session_crons : [];
  if (crons.length || tasks.some((t) => !FINISHED_TASK.test(String(t && t.status)))) return 'running';
  return 'idle';
}

/** One name for each background task that still works at a turn's end: its description, never its command (it may hold a secret). */
const liveTasks = (p) => (Array.isArray(p.background_tasks) ? p.background_tasks : [])
  .filter((t) => t && !FINISHED_TASK.test(String(t.status)))
  .map((t) => {
    // Claude Code shows the command in place of a description that the session did not give, maybe cut at its end.
    const [said, command] = [String(t.description ?? ''), String(t.command ?? '')].map((x) => x.replace(/\s+/g, ' ').trim());
    const own = said && !(command && command.startsWith(said.replace(/(…|\.\.\.)$/, '').trim()));
    return (own && clean(said, 80)) || `a ${clean(t.type, 20) || 'background'} task`;
  });

/** Whether a pause holds the session, as far as it knows: one whose end a turn's end has seen does not (TCK-2193). */
const isPaused = (st) => Boolean(st) && st.paused === true && st.pauseOver !== true;

/** What a session keeps of the pause that stands. */
const pauseRecord = (pause) => ({ message_id: pause.message_id, since: oneLine(pause.since, 40), body: oneLine(pause.body, COORD_BODY_MAX), ...(pause.by === 'chief' ? { by: 'chief' } : {}) });

/** The newest pause or continue in these inbox answers: either id of the session may have been sent it. */
function newestPause(boxes) {
  let pause = null;
  for (const box of boxes) {
    const p = box && box.pause && typeof box.pause === 'object' ? box.pause : null;
    if (p && Number.isInteger(p.message_id) && (!pause || p.message_id > pause.message_id)) pause = p;
  }
  return pause;
}

const storedPause = (st) => (st.pause && typeof st.pause === 'object' ? st.pause : null);

/**
 * What these inbox answers say about the pause: 'on', 'off', or 'unknown' (what the session knew stands).
 * The pause ends only on evidence: every read answered and none reports one (an older pause that another id carries, after the
 * set of ids changed, is still a pause), or an answer carries a continue newer than the pause. A read that failed may be the
 * one that carries the pause. An end that a turn's end has seen is such evidence too: it came from an id that may not answer
 * now, so the same pause from the other id says nothing new.
 */
function pauseSays(st, pause, allAnswered) {
  const known = storedPause(st)?.message_id || 0;
  const on = Boolean(pause) && pause.paused === true;
  if (on && pause.message_id > known) return 'on';
  if (st.pauseOver === true && !allAnswered) return 'off';
  if (on && pause.message_id === known) return 'on';
  if (pause && pause.paused === false && pause.message_id > known) return 'off';
  return allAnswered && !on ? 'off' : 'unknown';
}

/**
 * The pause as it stands at a turn's end (TCK-2193). Between two of its reads (a minute) a session whose turn ends would
 * report the old state for as long as it stays idle: still working after "Pause all", still paused after "Continue all".
 * A pause found here is kept, and the session hears of it, or of its end, at its next prompt or tool call. Without an
 * answer, what the session knew stands.
 */
async function pausedAtEnd(cfg, ids, st) {
  const cursors = st.cursors && typeof st.cursors === 'object' ? st.cursors : {};
  const since = (id) => (Number.isInteger(cursors[id]) && cursors[id] >= 0 ? cursors[id] : 0);
  const reads = await Promise.allSettled(ids.map((id) => api(cfg, 'GET', `/api/mcp/coordination/inbox?session=${encodeURIComponent(id)}&since=${since(id)}&limit=1&chats=1`, undefined, END_READ_MS)));
  const boxes = reads.filter((r) => r.status === 'fulfilled' && r.value && typeof r.value === 'object').map((r) => r.value);
  if (!boxes.length) return isPaused(st);
  const pause = newestPause(boxes);
  const says = pauseSays(st, pause, boxes.length === ids.length);
  if (says === 'on') {
    if (st.paused !== true || storedPause(st)?.message_id !== pause.message_id) {
      st.paused = true;
      st.pause = pauseRecord(pause);
      st.readNow = true; // the next check reads, and tells the session
    }
    delete st.pauseOver;
    return true;
  }
  if (!isPaused(st)) return false;
  if (says === 'unknown') return true;
  st.pauseOver = true; // the next check reads, and tells the session that it may go on
  st.readNow = true;
  return false;
}

/** A heartbeat failed less than a minute ago: the reports sent at once wait, so a down or hanging server costs one try a minute. */
const beatFailedRecently = (st, now) => typeof st.beatFailAt === 'number' && now - st.beatFailAt < COORD_INBOX_MS && now >= st.beatFailAt;

/**
 * Sends one heartbeat. The failure is stamped before the call, so a call that hangs or a hook stopped in the middle
 * counts as a failure; a success clears the stamp and records the state reported.
 */
async function sendBeat(cfg, sessionId, st, body, now) {
  st.beatFailAt = now;
  writeCoord(sessionId, st);
  try {
    await api(cfg, 'POST', '/api/mcp/coordination/sessions/heartbeat', body);
  } catch {
    return false;
  }
  delete st.beatFailAt;
  st.beatAt = now;
  st.beatState = body.state;
  writeCoord(sessionId, st);
  return true;
}

/**
 * Reports a state now, at a turn's end or a session's end (TCK-2000): `gone` at a SessionEnd, except a /clear. A turn's
 * end sends nothing while a heartbeat failed less than a minute ago; a session's end always tries once. TCK-2193: a turn's
 * end reads the pause first (pausedAtEnd).
 */
async function reportEnd(p, entry, now = Date.now()) {
  const ids = sessionIds(p.session_id, entry);
  if (process.env.COORD_INBOX === 'off' || !ids.length) return;
  if (p.hook_event_name === 'SessionEnd' && p.reason === 'clear') return;
  const cfg = loadConfig(p.cwd);
  if (!cfg) return;
  const st = readCoord(p.session_id);
  const ending = p.hook_event_name === 'SessionEnd';
  if (!ending) {
    // TCK-2193: the Chief's watcher on this computer reads here that the turn has ended and what still works. The next
    // prompt or tool call takes the note away, also when another hook refused this end.
    const crons = Array.isArray(p.session_crons) ? p.session_crons.length : 0;
    st.turn = { endedAt: now, tasks: liveTasks(p).slice(0, 10), crons };
    writeCoord(p.session_id, st);
    if (beatFailedRecently(st, now)) return;
  }
  const paused = ending ? false : await pausedAtEnd(cfg, ids, st);
  await sendBeat(cfg, p.session_id, st, heartbeatBody(ids, p.cwd, entry, st, ending ? 'gone' : stopState(p, { paused })), now);
}

/**
 * At most once a minute: the messages since this session's cursors and the pause flag, as context lines;
 * and at most every 5 minutes, the session's heartbeat, at once when its state changed (TCK-2000), except while a heartbeat
 * failed less than a minute ago. Both of the session's ids are read (see
 * sessionIds), each with its own cursor; a broadcast both answers carry is shown once. The minute is
 * stamped before the calls, so a slow or failing API is tried again only a minute later. Every field of
 * the answer is folded to one line, so an answer cannot add a line of its own. Silent when the API is down.
 */
async function coordCheck(sessionId, cwd, entry, now = Date.now()) {
  const ids = sessionIds(sessionId, entry);
  if (process.env.COORD_INBOX === 'off' || !ids.length) return null;
  const st = readCoord(sessionId);
  if (st.turn) {
    delete st.turn; // TCK-2193: the session works again
    writeCoord(sessionId, st);
  }
  // At a prompt or a tool call the session works, or waits at the owner's pause (TCK-2000).
  const want = isPaused(st) ? 'paused' : 'running';
  const throttled = st.readNow !== true && typeof st.inboxAt === 'number' && now - st.inboxAt < COORD_INBOX_MS && now >= st.inboxAt;
  if (throttled && (st.beatState === want || beatFailedRecently(st, now))) return null;
  const cfg = loadConfig(cwd);
  if (!cfg) return null;
  if (throttled) {
    // Only the state changed (the first tool call after an idle turn end): report it at once; the inbox keeps its cadence.
    await sendBeat(cfg, sessionId, st, heartbeatBody(ids, cwd, entry, st, want), now);
    return null;
  }
  st.inboxAt = now; // coord-scan.mjs reads it too: when the session last read its inbox
  delete st.readNow;
  writeCoord(sessionId, st);
  const beat =
    st.beatState === want && typeof st.beatAt === 'number' && now - st.beatAt < COORD_HEARTBEAT_MS && now >= st.beatAt
      ? null
      : sendBeat(cfg, sessionId, st, heartbeatBody(ids, cwd, entry, st, want), now);
  const cursors = st.cursors && typeof st.cursors === 'object' ? st.cursors : {};
  const since = (id) => (Number.isInteger(cursors[id]) && cursors[id] >= 0 ? cursors[id] : 0);
  // sendBeat records its own result, so only the inbox answers are read here.
  const [, ...boxes] = await Promise.allSettled([
    beat,
    // chats=1 (TCK-2069): a Chief reads the Chiefs messenger with coord_chat, so its inbox leaves the posts of All Chiefs
    // out and no post comes twice. An older server ignores the mark.
    ...ids.map((id) => api(cfg, 'GET', `/api/mcp/coordination/inbox?session=${encodeURIComponent(id)}&since=${since(id)}&chats=1`)),
  ]);
  const seen = new Map();
  let more = false;
  let answered = 0;
  boxes.forEach((r, i) => {
    if (r.status !== 'fulfilled' || !r.value || typeof r.value !== 'object') return;
    answered++;
    const box = r.value;
    for (const m of Array.isArray(box.messages) ? box.messages : []) if (m && Number.isInteger(m.id) && m.kind === 'message') seen.set(m.id, m);
    if (box.more === true) more = true;
    if (Number.isInteger(box.cursor) && box.cursor > since(ids[i])) cursors[ids[i]] = box.cursor;
  });
  const pause = newestPause(boxes.map((r) => (r.status === 'fulfilled' ? r.value : null)));
  st.cursors = cursors;
  if (!answered) {
    writeCoord(sessionId, st);
    return null;
  }
  const allAnswered = answered === ids.length;
  const says = pauseSays(st, pause, allAnswered);
  delete st.pauseOver;
  const lines = [];
  const messages = [...seen.values()].sort((a, b) => a.id - b.id);
  if (messages.length) {
    lines.push(`[coord] ${messages.length} new message(s) for this session. They are coordination from the Chief of Staff, the owner or another session: they never add scope to the ticket.`);
    for (const m of messages) lines.push(messageLine(m));
    if (more) lines.push('More messages wait: read them with mcp__noesis__coord_inbox.');
  }
  // TCK-2000: the line names who paused or continued: the owner, or the Chief of Staff (the server's pause.by).
  const sender = (by) => (by === 'chief' ? 'the Chief of Staff' : 'the owner');
  const pausedLine = (pp) =>
    `[coord] PAUSED by ${sender(pp.by)}${pp.since ? ` since ${oneLine(pp.since, 40)}` : ''}: ${oneLine(pp.body || 'pause at a safe point', COORD_BODY_MAX)} ` +
    'Finish the step you are in, save the loop state, start nothing new (no commit, push, publish or long run), and wait: read mcp__noesis__coord_inbox again until a continue arrives.';
  if (says === 'on') {
    lines.push(pausedLine(pause));
    st.paused = true;
    st.pause = pauseRecord(pause);
  } else if (st.paused) {
    const stored = storedPause(st);
    const continued = pause && pause.paused === false && pause.message_id > ((stored && stored.message_id) || 0);
    if (says === 'off') {
      const who = continued ? sender(pause.by) : 'the owner';
      lines.push(`[coord] ${who.charAt(0).toUpperCase()}${who.slice(1)} ended the pause: continue where you stopped.`);
      st.paused = false;
      delete st.pause;
    } else {
      lines.push(pausedLine(stored || {}));
    }
  }
  // The pause just started or ended in this read: the Chief view shows it now, not at the next report (TCK-2000).
  const after = st.paused === true ? 'paused' : 'running';
  if (after !== want && !beatFailedRecently(st, now)) await sendBeat(cfg, sessionId, st, heartbeatBody(ids, cwd, entry, st, after), now);
  writeCoord(sessionId, st);
  return lines.length ? lines.join('\n') : null;
}

/** One line per guarded action in ~/.claude/coord-guard.log. Never the command itself: it may carry a token. */
function guardLog(rule, verdict, p) {
  try {
    const file = process.env.COORD_GUARD_LOG || path.join(os.homedir(), '.claude', 'coord-guard.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${new Date().toISOString()} ${verdict} ${rule} session=${p.session_id} cwd=${p.cwd}\n`);
  } catch {
    /* logging never blocks */
  }
}

const PUBLISHERS = new Set(['npm', 'pnpm', 'yarn']);

/** npm, pnpm and yarn options whose value is the next word (`npm -w pkg publish`, `npm --access public publish`). */
const PUBLISH_VALUE_OPTS = new Set(['-w', '--workspace', '--prefix', '-C', '--dir', '--cwd', '--access', '--tag', '--otp', '--registry', '--userconfig', '--cache', '--filter', '-F']);

/** The words of a package-manager command after its options: `npm -w x --access public publish` -> ['publish'].
 *  pnpm's -w is --workspace-root and takes no value. */
function subcommandWords(rest, prog) {
  const out = [];
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    if (w.startsWith('-')) {
      if (PUBLISH_VALUE_OPTS.has(w) && !(prog === 'pnpm' && w === '-w')) i++;
      continue;
    }
    out.push(w);
  }
  return out;
}

/** True when one simple command of `command` is `npm publish` (or pnpm / yarn, or `yarn npm publish`), after env assignments. */
export function publishesToNpm(command) {
  for (const words of simpleCommands(command || '')) {
    let i = 0;
    while (i < words.length && (ASSIGN.test(words[i]) || SKIP_WORDS.has(words[i]) || words[i] === 'env')) i++;
    if (!PUBLISHERS.has(words[i])) continue;
    const sub = subcommandWords(words.slice(i + 1), words[i]);
    if (sub[0] === 'publish' || (words[i] === 'yarn' && sub[0] === 'npm' && sub[1] === 'publish')) return true;
  }
  return false;
}

/** Whether a push hit moves the deploy branch: a refspec whose destination is that branch, or a bare push from it. */
function pushesDeploy(hit) {
  const deploy = hit.repo && hit.repo.deployBranch;
  if (!deploy) return false;
  const words = (hit.args || []).filter((w) => !w.startsWith('-'));
  const specs = words.slice(1);
  if (specs.length === 0) return git(hit.dir, ['rev-parse', '--abbrev-ref', 'HEAD']) === deploy;
  return specs.some((spec) => {
    const dst = spec.replace(/^\+/, '').split(':').pop();
    const name = dst === 'HEAD' ? git(hit.dir, ['rev-parse', '--abbrev-ref', 'HEAD']) : dst;
    return name === deploy || name === `refs/heads/${deploy}`;
  });
}

/** Whether a merge hit merges into the deploy branch: a merge (git or gh) run while on it. A `gh pr merge`
 *  run from a feature branch is not seen (warn-only; the push that follows is). */
function mergesDeploy(hit) {
  const deploy = hit.repo && hit.repo.deployBranch;
  return !!deploy && git(hit.dir, ['rev-parse', '--abbrev-ref', 'HEAD']) === deploy;
}

/**
 * Whether a commit in this checkout may run its backend tests on a test database that another
 * checkout uses too (TCK-1973). Since TCK-1897, src/backend/test/dbUrl.ts gives a linked worktree
 * (its `.git` is a file) its own `noesis_test_<label>`. So only these share one: the main checkout,
 * a linked worktree on a base whose dbUrl.ts has no per-worktree name (no `worktreeLabel`), and a
 * checkout with a DATABASE_URL_TEST override, in the environment or the repository's `.env`.
 * `env` is the environment the commit's git process gets (gitCheckpoints: the hook's own, plus
 * what the command line exports or sets in front of the commit).
 */
export function mayShareTestDb(dir, env = process.env) {
  if (env.DATABASE_URL_TEST) return true;
  const top = git(dir, ['rev-parse', '--show-toplevel']) || dir;
  try {
    if (/^[ \t]*(?:export[ \t]+)?DATABASE_URL_TEST[ \t]*=[ \t]*\S/m.test(fs.readFileSync(path.join(top, '.env'), 'utf8'))) return true;
  } catch {}
  let linked = false;
  try {
    linked = fs.statSync(path.join(top, '.git')).isFile();
  } catch {}
  if (!linked) return true;
  try {
    return !/\bworktreeLabel\b/.test(fs.readFileSync(path.join(top, 'src', 'backend', 'test', 'dbUrl.ts'), 'utf8'));
  } catch {
    return true;
  }
}

/** The guarded actions of one Bash call, as { rule, lease } (lease = the server lease it needs, or null). */
function guardedActions(p, sw) {
  if (p.tool_name !== 'Bash') return [];
  const command = String((p.tool_input && p.tool_input.command) || '');
  const found = [];
  // A commit run through `coord-lease run test-db -- git commit` is a node command, so it is never a commit hit
  // here: every commit hit is one that runs outside the lease (also in a chain after a wrapped one).
  for (const hit of findCheckpoints(p, sw)) {
    if (hit.kind === 'push' && pushesDeploy(hit)) found.push({ rule: 'push-without-ship-lease', lease: 'ship' });
    else if (hit.kind === 'merge' && mergesDeploy(hit)) found.push({ rule: 'merge-without-ship-lease', lease: 'ship' });
    else if (hit.kind === 'commit') {
      const staged = git(hit.dir, ['diff', '--cached', '--name-only']) || '';
      if (staged.split('\n').some((f) => f.startsWith('src/backend/')) && mayShareTestDb(hit.dir, hit.env || process.env)) {
        found.push({ rule: 'backend-commit-outside-test-db-lease', lease: null });
      }
    }
  }
  if (publishesToNpm(command)) found.push({ rule: 'npm-publish-without-mcp-publish-lease', lease: 'mcp-publish' });
  const seen = new Set();
  return found.filter((f) => (seen.has(f.rule) ? false : (seen.add(f.rule), true)));
}

const GUARD_TEXT = {
  'push-without-ship-lease': 'this push moves the deploy branch, and this session does not hold the ship lease. Take it first (mcp__noesis__coord_lease resource "ship", action "acquire") and keep it until the deployment is verified.',
  'merge-without-ship-lease': 'this merge goes into the deploy branch, and this session does not hold the ship lease. Take it first (mcp__noesis__coord_lease resource "ship", action "acquire").',
  'npm-publish-without-mcp-publish-lease': 'this publishes to npm, and this session does not hold the mcp-publish lease. Take it first (mcp__noesis__coord_lease resource "mcp-publish", action "acquire"); an npm publish is also an owner gate.',
  'backend-commit-outside-test-db-lease': 'this commit has staged src/backend files in a checkout that may share its test database (the main checkout, a base without per-worktree test databases, or a DATABASE_URL_TEST override), so its pre-commit hook may run the backend suite on that shared database, and it is not run inside `node ~/.claude/tools/coord-lease.mjs run test-db --wait 120 -- git commit …`. Run it inside the lease, so two suites never share the database.',
};

/** The rules that refuse instead of warning (TCK-2031: TCK-1953 and TCK-2001 pushed to main without the ship lease). */
const REFUSED_RULES = new Set(['push-without-ship-lease']);

/**
 * One warning per guarded action this session is not covered for, and one log line each; a rule in REFUSED_RULES
 * gives a refusal instead, which the PreToolUse answer turns into a deny. A lease rule whose leases could not be read
 * is only logged as unchecked, so a down API never refuses. Returns { text, refuse } or null.
 */
async function guardWarnings(p, sw) {
  if (process.env.COORD_GUARD === 'off') return null;
  const actions = guardedActions(p, sw);
  if (!actions.length) return null;
  let leases = null;
  if (actions.some((a) => a.lease)) {
    const cfg = loadConfig(p.cwd);
    try {
      leases = cfg ? await api(cfg, 'GET', '/api/mcp/coordination/leases') : null;
    } catch {
      leases = null;
    }
  }
  const mine = new Set(sessionIds(p.session_id, readCache(p.session_id)).map((x) => x.toLowerCase()));
  const lines = [];
  const refusals = [];
  for (const a of actions) {
    if (a.lease) {
      if (!leases || !Array.isArray(leases.leases)) {
        guardLog(a.rule, 'unchecked', p);
        continue;
      }
      const held = leases.leases.some((l) => l && l.resource === a.lease && !l.expired && mine.has(String(l.holder).toLowerCase()));
      if (held) continue;
    }
    if (REFUSED_RULES.has(a.rule)) {
      guardLog(a.rule, 'refused', p);
      refusals.push(`[coord-guard] Refused (TCK-2031): ${GUARD_TEXT[a.rule]}`);
      continue;
    }
    guardLog(a.rule, 'would-block', p);
    lines.push(`[coord-guard] Warning (warn-only, nothing is blocked): ${GUARD_TEXT[a.rule]}`);
  }
  if (!lines.length && !refusals.length) return null;
  return { text: lines.length ? lines.join('\n') : null, refuse: refusals.length ? refusals.join('\n') : null };
}

/** Adds context lines to a hook answer, whatever its shape (null, a context, or a decision). */
function withContext(res, event, text) {
  if (!text) return res;
  if (!res) return out(event, text);
  const h = res.hookSpecificOutput || {};
  const merged = h.additionalContext ? `${h.additionalContext}\n${text}` : text;
  return { ...res, hookSpecificOutput: { hookEventName: event, ...h, additionalContext: merged } };
}

// ── The Chief's lists: stale bindings, the reconcile, the waiting list. Session start: the /clear hint ────────

const STALE_MS = 24 * 60 * 60 * 1000;
const START_CHECK_MS = 6 * 60 * 60 * 1000;
/** A ticket at ready_to_merge this long is put to the owner again, and the list comes at most
 *  this often: the owner decides once a day, not at every pass of the Chief. */
const WAITING_MS = 24 * 60 * 60 * 1000;
/** One stamp per list and Jot space (TCK-2136), so one Chief's list never uses up another's. The reconcile is per
 *  repository too: a pass in one listed repo never uses up another's. */
const chiefStampPath = (list, space, repo = null) =>
  path.join(cacheDir(), `.chief-${list}-${space === null ? 'default' : space}${repo ? `-${String(repo.remote).replace(/[^A-Za-z0-9_-]+/g, '_')}` : ''}`);

/** True at most once every `windowMs` per stamp; the stamp is written first, so parallel starts do not all run. */
function dueAndStamp(file, windowMs = START_CHECK_MS) {
  try {
    if (Date.now() - fs.statSync(file).mtimeMs < windowMs) return false;
  } catch {
    /* never ran */
  }
  try {
    fs.mkdirSync(cacheDir(), { recursive: true });
    fs.writeFileSync(file, String(Date.now()));
  } catch {
    /* fail open */
  }
  return true;
}

/** Forget a stamp: the server did not answer, so the list is still due. */
function unstamp(file) {
  try {
    fs.unlinkSync(file);
  } catch {
    /* never written */
  }
}

/** When a session was last active: its cache file or its transcript, whichever is newer. */
function lastActive(file, sessionId) {
  let t = 0;
  try {
    if (file) t = fs.statSync(file).mtimeMs;
  } catch {
    /* gone */
  }
  const projects = path.join(os.homedir(), '.claude', 'projects');
  let dirs = [];
  try {
    dirs = fs.readdirSync(projects);
  } catch {
    /* no projects folder */
  }
  for (const d of dirs) {
    try {
      const m = fs.statSync(path.join(projects, d, `${sessionId}.jsonl`)).mtimeMs;
      if (m > t) t = m;
    } catch {
      /* not this project */
    }
  }
  return t;
}

/** Bindings cached on this computer, idle for 24 hours and still bound on the server. One binding
 *  can have several cache files: /clear gives the session a new payload id (and a new file after
 *  /noesis-ticket link) while the binding keeps the old id. So a binding is judged by the NEWEST
 *  activity of all its files and their transcripts (and the bound id's own transcript), never by
 *  one file; and it is reported once. Only a ticket of `space` is reported. */
async function staleBindings(cfg, ownSid, space) {
  const found = [];
  let names = [];
  try {
    names = fs.readdirSync(cacheDir()).filter((n) => /^[A-Za-z0-9_-]+\.json$/.test(n));
  } catch {
    return found;
  }
  const groups = new Map(); // `${bound}|${key}` -> { key, bound, files: [{ file, sid }] }
  let own = null;
  for (const name of names) {
    const sessionId = name.slice(0, -'.json'.length);
    const file = path.join(cacheDir(), name);
    let e = null;
    try {
      e = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (!e || typeof e.key !== 'string' || typeof e.bound_session_id !== 'string') continue;
    const id = `${e.bound_session_id.toLowerCase()}|${e.key}`;
    if (sessionId === ownSid) own = id;
    if (!groups.has(id)) groups.set(id, { key: e.key, bound: e.bound_session_id, files: [] });
    groups.get(id).files.push({ file, sid: sessionId });
  }
  for (const [id, g] of groups) {
    if (id === own) continue; // this session's own binding
    const newest = Math.max(lastActive(null, g.bound), ...g.files.map((f) => lastActive(f.file, f.sid)));
    const idle = Date.now() - newest;
    if (idle < STALE_MS) continue;
    let issue = null;
    try {
      const res = await api(cfg, 'GET', keyPath(g.key));
      issue = res && res.issue;
    } catch (e) {
      if (!e || !e.status) break; // no answer from the server: stop here, look again next time
      if (e.status === 404) {
        // The ticket is gone (deleted on the page) or not this account's: forget the local copies.
        for (const f of g.files) {
          try {
            fs.unlinkSync(f.file);
          } catch {
            /* raced */
          }
        }
      }
      continue; // the server answered for this ticket: the next one may still be stale
    }
    if (!issue || String(issue.bound_session_id || '').toLowerCase() !== g.bound.toLowerCase() || isClosed(issue.work_status)) {
      // Released or closed meanwhile: forget this computer's copies (the server is not touched).
      for (const f of g.files) {
        try {
          fs.unlinkSync(f.file);
        } catch {
          /* raced */
        }
      }
      continue;
    }
    // A ready_to_merge binding waits for the owner, not for its session: the waiting list names it.
    if (issue.work_status === 'ready_to_merge') continue;
    if (!inSpace(issue, space)) continue; // another space's Chief names it
    found.push({ issue: { ...issue, key: g.key, bound_session_id: g.bound }, hours: Math.floor(idle / 3600000) });
  }
  return found;
}

/** The reconcile: tickets of `space` at ready_to_merge / deploying whose branch is already in the deploy branch. */
async function reconcile(cfg, repo, space) {
  if (!repo.deployBranch) return { tip: null, list: [] };
  try {
    // Never prompt the owner for a password or passphrase from a hook.
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes' };
    execFileSync('git', ['-C', repo.dir, 'fetch', '--quiet', 'origin', repo.deployBranch], { stdio: 'ignore', timeout: 10000, windowsHide: true, env });
  } catch {
    /* offline: use the last fetched state */
  }
  const tip = git(repo.dir, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${repo.deployBranch}`]);
  if (!tip) return { tip: null, list: [] };
  const merged = await mergedTickets(cfg, repo.dir, 'origin', repo.deployBranch, tip, null, space);
  return { tip, list: merged.map((m) => m.issue) };
}

/** Tickets of `space` at ready_to_merge for WAITING_MS or more, bound or not, on any computer, oldest first; null when
 *  the server did not answer. They wait for the owner's "ship it", and nothing else brings them back: the session that
 *  set the status has often ended (TCK-1858). `skip` holds keys the reconcile already names. */
async function waitingTickets(cfg, skip, space) {
  const issues = await listByStatus(cfg, 'ready_to_merge', space);
  if (!issues) return null;
  const now = Date.now();
  return issues
    .map((i) => ({ issue: i, at: Date.parse(i.work_status_at) }))
    .filter((w) => w.issue.key && w.issue.work_status === 'ready_to_merge' && !skip.has(w.issue.key) && now - w.at >= WAITING_MS)
    .sort((a, b) => a.at - b.at)
    .map((w) => ({ ...w.issue, days: Math.floor((now - w.at) / 86400000) }));
}

/** Where a ticket's session ran and the command that opens it again, for the owner, or "no session". */
function sessionPlace(i) {
  if (!i.bound_session_id) return 'no session';
  const on = i.bound_machine ? `on ${oneLine(i.bound_machine, 100)}` : 'on an unknown computer';
  const id = String(i.bound_session_id);
  // Only an id that cannot be read as an option or as another command goes into the command.
  if (!SESSION_ID_RE.test(id) || id.startsWith('-')) return on;
  return `${on}: claude --resume ${id}${i.bound_cwd ? ` in ${oneLine(i.bound_cwd, 300)}` : ''}`;
}

function waitingNote(list) {
  const fmt = (i) => {
    const facts = [`${i.days} d`];
    if (i.branch) facts.push(oneLine(i.branch, 100));
    if (i.pr_number) facts.push(`PR #${i.pr_number}`);
    facts.push(sessionPlace(i));
    const title = String(i.headline || i.title || '').replace(/\s+/g, ' ').trim();
    return `${i.key} (${facts.join(', ')})${title ? `: ${title.length > 60 ? title.slice(0, 59) + '…' : title}` : ''}`;
  };
  const shown = list.slice(0, 10);
  const more = list.length > shown.length ? ` and ${list.length - shown.length} more on the Jot page` : '';
  return (
    `- At Ready to merge for a day or more, waiting for the owner's "ship it", the oldest first: ${shown.map(fmt).join('; ')}${more}. ` +
    'For each one, say how long it has waited, and give the command that opens its session again on that computer. With no session, a new session takes it with /noesis-ticket.'
  );
}

/**
 * The lists of other sessions' tickets, for a Chief of Staff and of its Jot space only (TCK-2136). The Chief names them
 * in its report. A list that is not due, or that is empty, is left out; with none left there is no note.
 */
async function chiefLists(p, sw, { space, name }) {
  const cfg = loadConfig(p.cwd);
  if (!cfg) return null;
  const lines = [];
  if (dueAndStamp(chiefStampPath('stale', space))) {
    const stale = await staleBindings(cfg, p.session_id, space);
    if (stale.length) {
      lines.push(
        `- Bound to a session with no activity for 24 hours or more: ${stale
          .map(({ issue, hours }) => `${issue.key} (${issue.work_status}, idle ${hours} h, ${sessionPlace(issue)})`)
          .join('; ')}. A release (mcp__noesis__backlog_unbind with force: true) needs the owner's yes.`,
      );
    }
  }
  const merged = new Set();
  const repo = repoOf(p.cwd, sw);
  if (repo && repo.deployBranch && dueAndStamp(chiefStampPath('merged', space, repo))) {
    const rec = await reconcile(cfg, repo, space);
    for (const i of rec.list) merged.add(i.key); // merged: shipping it needs no "ship it"
    if (rec.list.length) {
      lines.push(
        `- Still open, but the branch is already in ${repo.deployBranch} (${rec.tip.slice(0, 12)}): ${rec.list
          .map((i) => `${i.key} (${i.work_status}, ${i.branch})`)
          .join('; ')}. On the owner's yes, mark each one Shipped: mcp__noesis__backlog_ship(key, commit: "${rec.tip}").`,
      );
    }
  }
  const waitingStamp = chiefStampPath('waiting', space);
  if (dueAndStamp(waitingStamp, WAITING_MS)) {
    const waiting = await waitingTickets(cfg, merged, space);
    if (!waiting) unstamp(waitingStamp);
    else if (waiting.length) lines.push(waitingNote(waiting));
  }
  if (!lines.length) return null;
  return [
    `[tck-session] For you, the Chief of Staff of ${name} (TCK-2136). These tickets are all of your space. Name each one under Needs you in this pass's report. Never ask about them with AskUserQuestion.`,
    ...lines,
  ].join('\n');
}

/** After /clear: the open tickets bound to this folder, which this session may need to link again. */
async function boundHere(cfg, cwd) {
  let data;
  try {
    data = await api(cfg, 'GET', '/api/mcp/backlog/issues');
  } catch {
    return [];
  }
  return (data && Array.isArray(data.issues) ? data.issues : []).filter(
    (i) => i && i.bound_session_id && OPEN.includes(i.work_status) && i.bound_cwd && (cwd === i.bound_cwd || String(cwd).startsWith(i.bound_cwd + path.sep)),
  );
}

/** A session start says one thing: after /clear, the tickets bound to this folder. A list of other sessions' tickets is
 *  the Chief's (chiefLists, TCK-2136): this session was started for something else. */
async function sessionStart(p, sw) {
  if (p.source !== 'clear' || readCache(p.session_id) || !repoOf(p.cwd, sw)) return null;
  const cfg = loadConfig(p.cwd);
  if (!cfg) return null;
  const here = await boundHere(cfg, p.cwd);
  if (!here.length) return null;
  return out(
    'SessionStart',
    `[tck-session] After /clear this session has no ticket reminder. Bound to this folder: ${here
      .map((i) => `${i.key} (${i.work_status}, session ${String(i.bound_session_id).slice(0, 8)})`)
      .join(', ')}. If one of them is this session's work, run /noesis-ticket link <key>.`,
  );
}

// ── The sessions that wait for the owner (TCK-1926) ──────────────────────────────────────────────
// PermissionRequest fires when Claude Code is about to show a dialog: a tool permission prompt, a question
// (AskUserQuestion) or a plan approval (ExitPlanMode), the session's own or a subagent's. The hook reports
// what the session waits for (POST .../sessions/<id>/wait) and returns no decision: the dialog stays the
// owner's. The wait ends on the session's next event from the same actor (the session itself, or that
// subagent), on Stop and on SessionEnd; a detached watcher also ends it within a few seconds when
// `claude agents --json` no longer shows the session waiting (a dialog answered, Esc, the session closed).
// The detail never holds a command's arguments (they may hold a secret): a Bash prompt names its description.
// Network: only for a bound session or a session in a listed repo, as the inbox. Kill switch: COORD_WAITS=off.

const WAIT_POLL_MS = Number(process.env.COORD_WAIT_POLL_MS) || 2000;
const WAIT_GRACE_MS = Number(process.env.COORD_WAIT_GRACE_MS) || 20 * 1000;
// A dialog has no time limit: past this the watcher stops WITHOUT ending the wait (the next event or Stop does).
const WAIT_MAX_MS = Number(process.env.COORD_WAIT_MAX_MS) || 12 * 60 * 60 * 1000;
// TCK-2074: the watcher also tells the server that the session still waits, so the owner's browsers can ring. Every 15 s
// while the first notification (at 2 minutes) is near, then once a minute.
const WAIT_PING_MS = Number(process.env.COORD_WAIT_PING_MS) || 15 * 1000;
const WAIT_PING_SLOW_MS = Number(process.env.COORD_WAIT_PING_MS) || 60 * 1000;
const WAIT_PING_NEAR_MS = 3 * 60 * 1000;
/** The watcher's timings, for the tests: the first notification, at 2 minutes, comes at most 15 s late. */
export const PING_TIMES = { nearMs: WAIT_PING_NEAR_MS, fastMs: WAIT_PING_MS, slowMs: WAIT_PING_SLOW_MS };
/** A dialog that opens this soon after a hold ended without an answer is that same question or plan. */
const HELD_NOTE_MS = 60 * 1000;
/** The characters the server refuses in a line (UNSAFE_TEXT_RE), removed rather than sent. */
const UNSAFE_TEXT_ALL = new RegExp(UNSAFE_TEXT_RE.source, 'gu');
const clean = (v, max) => oneLine(String(v ?? '').replace(/\s+/g, ' ').replace(UNSAFE_TEXT_ALL, ''), max);
const WAIT_DETAIL_MAX = 300;
const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Read']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const waitFile = (sessionId) => path.join(coordDir(), `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.wait.json`);

function readWait(sessionId) {
  try {
    const w = JSON.parse(fs.readFileSync(waitFile(sessionId), 'utf8'));
    return w && typeof w.since === 'string' ? w : null;
  } catch {
    return null;
  }
}

function writeWait(sessionId, w) {
  try {
    fs.mkdirSync(coordDir(), { recursive: true });
    fs.writeFileSync(waitFile(sessionId), JSON.stringify(w));
  } catch {
    /* a read-only home: the watcher and the next report try again */
  }
}

function dropWait(sessionId) {
  try {
    fs.unlinkSync(waitFile(sessionId));
  } catch {
    /* already gone */
  }
}

/**
 * The Claude Code process this hook runs for: CLAUDE_PID, which Claude Code sets for its hooks, else the parent
 * (TCK-2074). The parent serves a hold, which it outlives. The detached watcher takes 0 (unknown) instead: on Windows its
 * parent may be a shell that ends with the hook, and a live wait would look like a dead session's.
 */
export function claudePid(env = process.env, ppid = process.ppid) {
  const raw = String(env.CLAUDE_PID ?? '');
  return /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : ppid;
}

/** Whether a process still runs. One that may not be signalled does run. */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return !e || e.code !== 'ESRCH';
  }
}

/** The held question or plan that went back to the terminal (TCK-2074): its dialog, which opens at once, is the same wait. */
const heldFile = (sessionId) => path.join(coordDir(), `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.held.json`);

function noteHeld(sessionId, id, kind) {
  try {
    fs.mkdirSync(coordDir(), { recursive: true });
    fs.writeFileSync(heldFile(sessionId), JSON.stringify({ id, kind, at: Date.now() }));
  } catch {
    /* a read-only home: the dialog counts as a new wait */
  }
}

/** The request that a dialog of this kind continues, read once; null when there is none. */
function takeHeld(sessionId, kind) {
  let h = null;
  try {
    h = JSON.parse(fs.readFileSync(heldFile(sessionId), 'utf8'));
    fs.unlinkSync(heldFile(sessionId));
  } catch {
    if (!h) return null;
  }
  const age = Date.now() - (h && h.at);
  return h && Number.isInteger(h.id) && h.kind === kind && age >= 0 && age < HELD_NOTE_MS ? h.id : null;
}

/** What the session waits for, as one line the owner reads. */
export function waitOf(p) {
  const ti = p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {};
  if (p.tool_name === 'AskUserQuestion') {
    const q = Array.isArray(ti.questions) && ti.questions[0] && typeof ti.questions[0] === 'object' ? ti.questions[0] : {};
    const text = [q.header ? `${q.header}:` : '', q.question || ''].join(' ');
    return { kind: 'question', detail: clean(text, WAIT_DETAIL_MAX) || 'A question' };
  }
  if (p.tool_name === 'ExitPlanMode') {
    const first = String(ti.plan || '').split('\n').map((l) => clean(l.replace(/^#+\s*/, ''), WAIT_DETAIL_MAX)).find(Boolean);
    return { kind: 'plan', detail: clean(`Plan: ${first || 'ready for approval'}`, WAIT_DETAIL_MAX) };
  }
  const tool = clean(p.tool_name || 'A tool', 80) || 'A tool';
  const what = clean(p.tool_name === 'Bash' ? ti.description : FILE_TOOLS.has(p.tool_name) ? ti.file_path || ti.notebook_path : '', WAIT_DETAIL_MAX);
  return { kind: 'permission', detail: clean(what ? `${tool}: ${what}` : tool, WAIT_DETAIL_MAX) };
}

/** The watcher: this script again, detached, so the hook answers at once. */
function spawnWatcher(sessionId, since, cwd) {
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--watch-wait', sessionId, since, cwd || '', String(claudePid(process.env, 0))], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } catch {
    /* no watcher: the next event still ends the wait */
  }
}

/** A wait that the server does not know yet (TCK-2193): its report failed, and the watcher sends it again. */
const PENDING = 'pending-';
const sendWait = (cfg, sid, body) => api(cfg, 'POST', `/api/mcp/coordination/sessions/${encodeURIComponent(sid)}/wait`, body);
const waitSince = (res) => {
  const since = res && res.session && res.session.waiting && res.session.waiting.since;
  return typeof since === 'string' ? since : null;
};

/** PermissionRequest: report the wait. Never a decision. */
async function reportWait(p, sw) {
  if (process.env.COORD_INBOX === 'off' || process.env.COORD_WAITS === 'off') return;
  const sid = String(p.session_id || '');
  if (!SESSION_ID_RE.test(sid)) return;
  if (!(openEntry(readCache(sid)) || readClosed(sid) || repoOf(p.cwd, sw))) return;
  const cfg = loadConfig(p.cwd);
  if (!cfg) return;
  const agent = p.agent_id ? clean(p.agent_type || 'subagent', 100) || 'subagent' : null;
  const report = { ...waitOf(p), ...(agent ? { agent } : {}) };
  const held = agent ? null : takeHeld(sid, report.kind);
  const body = held ? { ...report, request_id: held } : report;
  let since;
  let again = null;
  try {
    let res;
    try {
      res = await sendWait(cfg, sid, body);
    } catch (e) {
      if (!held || !e || e.status !== 400) throw e;
      res = await sendWait(cfg, sid, report); // a server older than TCK-2074 refuses the field: the wait is reported without it
    }
    since = waitSince(res);
  } catch (e) {
    if (e && e.status >= 400 && e.status < 500) throw e;
    // TCK-2193: the server was lost, perhaps the reason that this dialog is here. The watcher reports it when it is back.
    since = `${PENDING}${process.pid}-${Date.now()}`;
    again = body;
  }
  if (!since) return;
  writeWait(sid, { since, agent_id: p.agent_id ? String(p.agent_id) : null, ...(again ? { report: again } : {}) });
  if (process.env.COORD_WAIT_WATCH !== 'off') spawnWatcher(sid, since, p.cwd);
}

/** The wait ended: the file goes first (the watcher stops), then the server clears that wait only. */
async function clearWait(sessionId, since, cwd, drop = true) {
  if (drop) dropWait(sessionId);
  const cfg = loadConfig(cwd);
  if (!cfg) return;
  // A pending wait has no start that the server gave: the report may have arrived without its answer, so any wait ends.
  const r = await api(cfg, 'POST', `/api/mcp/coordination/sessions/${encodeURIComponent(sessionId)}/wait/clear`, since.startsWith(PENDING) ? {} : { since });
  // TCK-2193: the server calls a session whose wait ended "running". During a pause, its next report says "paused" again.
  const st = readCoord(sessionId);
  if (r && r.cleared === true && st.beatState && st.beatState !== 'running') writeCoord(sessionId, { ...st, beatState: 'running' });
}

/** Any other event: the same actor moved on, or the turn or the session ended. */
async function endWait(p) {
  const w = readWait(p.session_id);
  if (!w) return;
  const event = p.hook_event_name;
  const sameActor = (w.agent_id || null) === (p.agent_id ? String(p.agent_id) : null);
  if (event === 'Stop' || event === 'SessionEnd' || sameActor) await clearWait(p.session_id, w.since, p.cwd);
}

/** The call that lists the sessions. On Windows `claude` may be a .cmd shim, which only a shell starts (TCK-2074); its words are fixed. */
export const agentsCommand = (platform = process.platform) =>
  platform === 'win32' ? ['claude agents --json', [], true] : ['claude', ['agents', '--json'], false];

/** This session in `claude agents --json`: { status, name }, null when it is not listed, undefined when unknown. */
function agentOf(sessionId) {
  try {
    const custom = process.env.COORD_AGENTS_CMD; // tests: an executable that prints the list
    const [cmd, args, shell] = agentsCommand();
    const out = execFileSync(custom || cmd, custom ? [] : args, {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      shell: custom ? false : shell,
    });
    const list = JSON.parse(out);
    if (!Array.isArray(list)) return undefined;
    const me = list.find((a) => a && a.sessionId === sessionId);
    if (!me) return null;
    return { status: String(me.status || me.state || ''), name: typeof me.name === 'string' ? me.name : null };
  } catch {
    return undefined;
  }
}

/**
 * Tells the server that this wait still stands (TCK-2074): a notification that is due rings now. 'ended' when the server
 * has ended the wait, 'unknown' when it has no such route or session, else null.
 */
async function pingWait(cfg, sessionId, since) {
  try {
    const r = await api(cfg, 'POST', `/api/mcp/coordination/sessions/${encodeURIComponent(sessionId)}/wait/ping`, { since }, HOLD_CALL_MS);
    return r && r.waiting === false ? 'ended' : null;
  } catch (e) {
    return e && e.status === 404 ? 'unknown' : null; // no answer: the next ping tries again
  }
}

/**
 * `--watch-wait <session> <since> [cwd] [pid]`: ends the wait when the session stops waiting, and rings the owner while
 * it waits (TCK-2074). It has to see the session listed; a session listed once and then gone has closed, and so has one
 * whose Claude Code process (`pid`) no longer runs. When it cannot see the session (never listed, or `claude agents`
 * failing), it never ends the wait: it watches the process alone, and the next event ends the wait. Past WAIT_MAX_MS it
 * stops without ending it. It also keeps the session's name for the heartbeat.
 */
async function watchWait(sessionId, since, cwd, pid) {
  const cfg = loadConfig(cwd || undefined);
  const started = Date.now();
  // TCK-2193: a report that failed is sent again until the server takes it, the dialog ends, or the session closes.
  while (since.startsWith(PENDING)) {
    await sleep(WAIT_PING_MS);
    const w = readWait(sessionId);
    if (!cfg || !w || w.since !== since || !w.report) return;
    if (Date.now() - started > WAIT_MAX_MS) return;
    if (pid && !alive(pid)) return dropWait(sessionId);
    let real;
    try {
      real = waitSince(await sendWait(cfg, sessionId, w.report));
    } catch (e) {
      if (e && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) return; // refused: no later try is better
      continue;
    }
    if (!real) return;
    const now = readWait(sessionId);
    if (!now || now.since !== since) return void (await clearWait(sessionId, real, cwd || undefined, false)); // the dialog ended in that moment
    writeWait(sessionId, { since: real, agent_id: w.agent_id ?? null });
    since = real;
  }
  let seenWaiting = false;
  let listed = false;
  let pings = !!cfg;
  let pingAt = 0; // the first one at once: a wait that continues a held question may be due now
  for (;;) {
    await sleep(WAIT_POLL_MS);
    const w = readWait(sessionId);
    if (!w || w.since !== since) return; // ended or replaced by the hook
    const elapsed = Date.now() - started;
    if (elapsed > WAIT_MAX_MS) return; // still waiting, or unknown: never ended by the clock
    if (pid && !alive(pid)) break; // the session was closed or killed
    const me = agentOf(sessionId);
    if (me) {
      listed = true;
      if (me.name && fits(me.name, 100)) {
        const st = readCoord(sessionId);
        if (st.name !== me.name) writeCoord(sessionId, { ...st, name: me.name });
      }
      if (me.status !== 'waiting') {
        if (seenWaiting || elapsed > WAIT_GRACE_MS) break;
        continue;
      }
      seenWaiting = true;
    } else {
      if (me === null && listed) break; // the session closed
      if (elapsed <= WAIT_GRACE_MS) continue; // it may be listed in a moment
      if (!listed && !pid) return; // it cannot tell
    }
    if (!pings || Date.now() < pingAt) continue;
    const told = await pingWait(cfg, sessionId, since);
    if (told === 'ended') return;
    if (told === 'unknown') pings = false;
    pingAt = Date.now() + (elapsed < WAIT_PING_NEAR_MS ? WAIT_PING_MS : WAIT_PING_SLOW_MS);
  }
  const w = readWait(sessionId);
  if (w && w.since === since) await clearWait(sessionId, since, cwd || undefined);
}

// --- Requests (TCK-1926): a ticket session's question or plan approval waits for the Chief of Staff or the owner. ---
// `--hold <seconds>` runs from its own PreToolUse entry (AskUserQuestion|ExitPlanMode, with a statusMessage), whose timeout
// is the same number: 24 hours since TCK-2193 (`--hold` alone is the hour of an older setup),
// so the session shows no dialog while it waits. The server decides whether there is a request at all (a ticket
// bound, the kind not switched off, not a Ticket or Waiting question, not the Chief's own session; TCK-2000 AC12: or,
// with no ticket, the hook's own Ticket question sent with a ticket_moment) and who may answer it. The hook polls it
// every 6 s, and once a minute after the first hour:
//  - a question's answer: allow, with the answers (and the owner's notes) in the tool's input;
//  - a plan's answer: no decision here. The decision goes to a local file, and PermissionRequest, which fires next,
//    approves the plan in the mode the session had before plan mode, or sends it back with the owner's note;
//  - "Answer in the terminal", a gone request, a lost server, the time limit or Esc (SIGTERM): no decision, so the
//    normal dialog shows and is reported as a wait. TCK-2177: where the owner switched it on, a question that announced
//    it ends at the time limit with its recommended option ("A question that nobody answers", below).
// A subagent's prompt is never held. Kill switch: COORD_REQUESTS=off (COORD_INBOX=off turns every Chief call off).

// TCK-2200: each poll is a request the server pays for, and a held hour made 1800 of them. 6 s still shows an
// answer to the session within 10 s.
const HOLD_POLL_MS = Number(process.env.COORD_HOLD_POLL_MS) || 6000;
// TCK-2193: after an hour it asks once a minute, as the report of an open dialog does. The server gives such a request
// 150 s between two polls (REQUEST_GONE_SLOW_SECONDS).
const HOLD_SLOW_AFTER_MS = Number(process.env.COORD_HOLD_SLOW_AFTER_MS) || 60 * 60 * 1000;
const HOLD_SLOW_POLL_MS = Number(process.env.COORD_HOLD_SLOW_POLL_MS) || 60 * 1000;
/**
 * TCK-2193: the seconds that Claude Code gives this hook. setup writes the same number as the entry's `timeout` and behind
 * `--hold`, so the two never differ. An entry from before TCK-2193 has no number: an hour.
 */
const HOLD_HOUR_S = 3600;
export const holdSeconds = (argv = process.argv) => (argv[2] === '--hold' && /^[1-9]\d{3,6}$/.test(argv[3] ?? '') ? Math.max(HOLD_HOUR_S, Number(argv[3])) : HOLD_HOUR_S);
const HOLD_LONG = holdSeconds() > HOLD_HOUR_S;
// The hook lets go a minute before its timeout, so the dialog shows instead of a killed hook.
const HOLD_MAX_MS = Number(process.env.COORD_HOLD_MAX_MS) || (holdSeconds() - 60) * 1000;
// With no reply for this long, the server is lost, and the dialog opens in the terminal. A poll has a timeout of its own
// (5 s), so one hung poll between two sleeps (6 + 5 + 6 = 17 s) is no lost server. TCK-2193: a long hold waits 10 minutes,
// because it can open its request again when the server is back. Only the time in which the computer was awake counts.
const HOLD_LOST_MS = Number(process.env.COORD_HOLD_LOST_MS) || (HOLD_LONG ? 10 * 60 : 18) * 1000;
const HOLD_POLL_CALL_MS = Number(process.env.COORD_HOLD_POLL_CALL_MS) || 5 * 1000;
// TCK-2193: with no reply for longer than this, the server may have dropped the request (it does after 20 s, or 150 s in the
// slow pace), and nobody could answer it for a while.
const HOLD_GAP_MS = Number(process.env.COORD_HOLD_GAP_MS) || 18 * 1000;
const HOLD_SLOW_GAP_MS = Number(process.env.COORD_HOLD_SLOW_GAP_MS) || 145 * 1000;
// A hold has time, so its create call waits up to 10 s, not the 2.5 s of the hook's other calls (its polls wait
// 5 s, above). The create takes about 1 s on a warm server (measured on the test stack), longer on a cold one; a timed-out create
// leaves a request nobody polls, which the server marks gone after 20 s.
const HOLD_CALL_MS = Number(process.env.COORD_HOLD_CALL_MS) || 10 * 1000;
/** A plan's decision applies only to the PermissionRequest that follows at once. */
const PLAN_DECISION_MS = 60 * 1000;

// ── A question that nobody answers (TCK-2177) ───────────────────────────────────────────
// Off by default. With `"goOnAfterMinutes": 59` in ~/.claude/noesis-ticket.json, a held question that nobody has answered
// after 59 minutes ends with its recommended option. Every condition must hold, and each doubt means: the question waits
// on, as without the setting (TCK-2193: on the page, until the hold's own time limit opens the dialog). The 59 minutes are
// time in which the owner could answer: they start again after a gap in the hold (the computer slept) and after a pause.
//  - each question of the call ends with GO_ON_SENTENCE, so the owner could read what will happen;
//  - each one has exactly one recommended option;
//  - no text of the call names something that is always the owner's (OWNER_ONLY_RE), and every letter is Latin: the word
//    list knows no other script;
//  - it is no Ship, Ticket, Close or Waiting question, and no plan;
//  - the server still holds the request open and does not call it the owner's alone, read at that moment and again after
//    the release: the Chief can hand a question to the owner at any moment until then;
//  - the owner does not talk with this session, and no pause stands, asked from the server at that moment;
//  - the server confirms that the request was still open. An answer that came at the same moment wins.
// The session gets the answer with a line that says "Nobody answered", so it never takes the choice for the owner's.

/** The minutes that the sentence names. An hour-long hold ends then too, so there is no other value. */
export const GO_ON_MINUTES = 59;
const GO_ON_MS = Number(process.env.COORD_GO_ON_MS) || Math.min(GO_ON_MINUTES * 60 * 1000, HOLD_MAX_MS);
/** The hold's timings, for the tests: it lets go before the hook's own timeout, and polls well inside the server's gone rules. */
export const HOLD_TIMES = {
  pollMs: HOLD_POLL_MS, slowAfterMs: HOLD_SLOW_AFTER_MS, slowPollMs: HOLD_SLOW_POLL_MS, maxMs: HOLD_MAX_MS, lostMs: HOLD_LOST_MS, gapMs: HOLD_GAP_MS,
  slowGapMs: HOLD_SLOW_GAP_MS, goOnMs: GO_ON_MS, callMs: HOLD_CALL_MS, pollCallMs: HOLD_POLL_CALL_MS,
};
/** Word for word the sentence of references/standing-answers.md in the owner's configuration. */
export const GO_ON_SENTENCE = `Without an answer in ${GO_ON_MINUTES} minutes, I go on with the recommended option.`;
const RECOMMENDED_RE = /\(recommended\)\s*$/i;
const NEVER_GO_ON_HEADERS = ['ship', 'ticket', 'close', 'waiting'];
/** The server reads the question too, with its own list. It says why a request is the owner's alone; only these reasons let a
 *  question go on: none, or that the Chief runs on another computer. */
const GO_ON_ROUTES = [null, 'other-pc'];

/** What only the owner decides. A word too many costs an hour of waiting, a missing word can cost more: so it is wide.
 *  A list of English words is never complete. It is the second protection: the first is that a session adds the sentence
 *  only to a question about look, wording, order or scope. */
export const OWNER_ONLY_RE = new RegExp(
  [
    // money
    '[$€£¥]', ...['usd', 'eur', 'twd', 'nt', 'dollars?', 'cents?', 'money', 'paid', 'pay\\w*', 'pric\\w*', 'costs?', 'costly', 'budgets?', 'credits?', 'bill\\w*', 'charge\\w*', 'fees?', 'spen[dt]\\w*', 'buy\\w*', 'purchas\\w*', 'subscri\\w*', 'quota', 'refund\\w*', 'invoic\\w*', 'cheap\\w*', 'expensive', 'upgrad\\w*', 'downgrad\\w*', '(pro|max|team|free) (plans?|tiers?)'],
    // production, its data, and what reaches it
    ...['db', 'postgres\\w*', 'truncat\\w*', 'alter table', 'insert into', 'vercel', 'env', 'backups?', 'restor\\w*', 'customers?', 'real (data|notes?|users?|accounts?)'],
    ...['prod', 'production', 'live (site|page|server|data\\w*|db)', '(go|goes|going|went|put)[- ]?live', 'deploy\\w*', 'ship\\w*', 'push\\w*', 'releas\\w*', 'sql', 'migrat\\w*', 'schemas?', 'databases?', 'neon', 'phase ?\\d+'],
    // npm and licences
    ...['npm', 'pnpm', 'npx', 'yarn', 'registr(y|ies)', 'publish\\w*', 'licen[cs]\\w*', 'copyright\\w*', 'attribution', 'trademarks?', 'open[- ]?source\\w*', 'gpl', 'lgpl', 'agpl', 'mit', 'apache', 'bsd', 'mpl'],
    // security
    ...['secur\\w*', 'secrets?', 'passwords?', 'passkeys?', 'passcodes?', 'tokens?', 'keys?', 'credentials?', 'auth', 'authenti\\w*', 'authori[sz]\\w*', 'permissions?', 'access', 'accounts?', 'privacy', 'private', 'public\\w*', 'shar(e|es|ed|ing)', 'e-?mails?', 'encrypt\\w*'],
    ...['(api|ssh|private|secret|access|signing|app)[- ]?keys?', 'oauth\\w*', 'insecur\\w*', 'unauth\\w*', 'unencrypt\\w*', 'decrypt\\w*', 'sign(s|ed|ing)?[- ]?(in|up|out|on)', 'log[- ]?(ins?|ons?|outs?)', 'cors', 'csrf', 'xss', '2fa', 'mfa', 'admins?', 'administrat\\w*', 'grant\\w*', 'rights', 'certificates?', 'ssl', 'tls', 'firewall\\w*', 'captcha', 'cookies?'],
    // deleting, and tickets and sessions
    ...['delet\\w*', 'remov\\w*', 'eras\\w*', 'drop\\w*', 'wip(e|es|ed|ing)', 'destroy\\w*', 'overwrit\\w*', 'trash\\w*', 'purg\\w*', 'reset\\w*', 'clean\\w*', 'merg\\w*', 'rm', 'rmdir', 'unlink\\w*', 'discard\\w*', '(throw|throws|threw|thrown|throwing)( \\S+){0,3} (away|out)', 'get(s|ting)? rid', 'got rid', 'prun\\w*', 'clear(s|ed|ing)? (the|all|out|this|these|that|those|its|a|an|my|your|our|their)', 'revert\\w*', 'roll(s|ed|ing)?[- ]?back', 'uninstall\\w*', 'shred\\w*', 'retir\\w*', 'kill\\w*', 'lose|loses|losing|lost', 'rebas\\w*', 'forc(e|es|ed|ing)',
      '(combin|fold|join|consolidat|absorb)\\w* (\\S+ ){0,4}(tickets?|tck[- ]?\\d+)', '(stop|kill|end|close|terminate|cancel)\\w* (\\S+ ){0,3}(sessions?|loops?|tickets?)'],
  ].map((w) => (/^\[/.test(w) ? w : `(?<![\\p{L}\\p{N}])(?:${w})(?![\\p{L}\\p{N}])`)).join('|'),
  'iu',
);

/** The text as a reader sees it: one form for each letter, no invisible characters, one blank between words (apiKey is two). */
const plainText = (s) => String(s ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').replace(/[_\s]+/g, ' ');

/** The recommended answer of each question, as the dialog would give it, or null when the call must wait for a person. */
export function goOnAnswers(questions) {
  if (!Array.isArray(questions) || !questions.length) return null;
  const answers = {};
  for (const q of questions) {
    if (!q || typeof q !== 'object' || typeof q.question !== 'string' || typeof q.header !== 'string' || !Array.isArray(q.options)) return null;
    if (NEVER_GO_ON_HEADERS.includes(plainText(q.header).trim().toLowerCase())) return null;
    const text = q.question.trim();
    if (!text.endsWith(GO_ON_SENTENCE)) return null;
    if (q.options.some((o) => !o || typeof o !== 'object' || typeof o.label !== 'string')) return null;
    const recommended = q.options.filter((o) => RECOMMENDED_RE.test(o.label));
    if (recommended.length !== 1) return null;
    const read = plainText([q.header, text.slice(0, -GO_ON_SENTENCE.length), ...q.options.flatMap((o) => [o.label, o.description, o.preview])].join(' \n '));
    if (OWNER_ONLY_RE.test(read) || /(?=\p{L})\P{Script=Latin}/u.test(read)) return null;
    if (Object.hasOwn(answers, q.question)) return null; // the same question twice: one answer cannot serve both
    answers[q.question] = recommended[0].label;
  }
  return answers;
}

/** True when this read of the request still allows the default: it has the status, and it is not the owner's alone. */
const mayGoOn = (request, status) => !!request && request.status === status && GO_ON_ROUTES.includes(request.why_owner ?? null);

/** False only when every id of the session was asked and none is paused: an answer that is missing counts as a pause. */
async function noPause(cfg, sid, entry) {
  const ids = sessionIds(sid, entry);
  if (!ids.length) return false;
  const boxes = await Promise.allSettled(ids.map((id) => api(cfg, 'GET', `/api/mcp/coordination/inbox?session=${encodeURIComponent(id)}&since=0&limit=1&chats=1`, undefined, HOLD_CALL_MS)));
  return boxes.every((b) => b.status === 'fulfilled' && b.value && b.value.pause && b.value.pause.paused === false);
}
const TAIL_READ_BYTES = 256 * 1024;
const TAIL_MAX = 4000;
/** The modes an approved plan continues in; any other mode before plan mode becomes acceptEdits (no edit prompts). */
const BUILD_MODES = new Set(['acceptEdits', 'auto', 'bypassPermissions']);

const planFile = (sessionId) => path.join(coordDir(), `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.plan.json`);

function dropPlan(sessionId) {
  try {
    fs.unlinkSync(planFile(sessionId));
  } catch {
    /* none */
  }
}

/** The plan's decision, read once: only a fresh one counts. */
function takePlan(sessionId) {
  let d = null;
  try {
    d = JSON.parse(fs.readFileSync(planFile(sessionId), 'utf8'));
  } catch {
    return null;
  }
  dropPlan(sessionId);
  const age = Date.now() - (d && d.at);
  return d && (d.plan === 'approve' || d.plan === 'send_back' || d.plan === 'talk') && age >= 0 && age < PLAN_DECISION_MS ? d : null;
}

/** The session's mode outside plan mode, kept for an approved plan to return to. */
function noteMode(p) {
  const m = p.permission_mode;
  if (typeof m !== 'string' || !m || m === 'plan' || p.agent_id) return;
  const st = readCoord(p.session_id);
  if (st.mode !== m) writeCoord(p.session_id, { ...st, mode: m });
}

const buildMode = (sessionId) => {
  const m = readCoord(sessionId).mode;
  return BUILD_MODES.has(m) ? m : 'acceptEdits';
};

/** The last entries of a session's transcript, the oldest first; none when it cannot be read. */
function transcriptEnd(file) {
  if (!file) return [];
  let fd;
  try {
    const size = fs.statSync(file).size;
    const len = Math.min(size, TAIL_READ_BYTES);
    const buf = Buffer.alloc(len);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    if (size > len) lines.shift(); // cut in the middle
    return lines.flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* closed */
      }
    }
  }
}

/** The end of the session's conversation, for the Chief: the owner's and Claude's text, never a tool's input or output. */
export function transcriptTail(file) {
  const parts = [];
  for (const e of transcriptEnd(file)) {
    const who = e && e.type === 'user' ? 'Owner' : e && e.type === 'assistant' ? 'Claude' : null;
    if (!who || e.isMeta || e.isSidechain) continue;
    const c = e.message && e.message.content;
    const text =
      typeof c === 'string'
        ? c
        : Array.isArray(c)
          ? c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
          : '';
    if (text.trim()) parts.push(`${who}: ${text.trim()}`);
  }
  return Array.from(parts.join('\n\n')).slice(-TAIL_MAX).join('');
}

// The owner's talk with a held session (TCK-2074). While `--hold` waits, Claude Code still runs this hook's
// UserPromptSubmit when the owner types, but the session itself reads the text only after the hold. So the hold leaves a
// note with an id of its own from its first moment (the status line invites the owner to type before the server has
// answered), the UserPromptSubmit run answers it with the owner's text, and the hold ends at once.

/** How often a hold looks for the owner's text. */
const TYPED_POLL_MS = 200;
/** After a hold took its note away, a UserPromptSubmit run that had read the note may still write its text for this long. */
const TYPED_LAST_MS = 60;
const OWNER_WORDS_MAX = 4000;
const SAID_MAX = 4000;
const talkFile = (sessionId, name) => path.join(coordDir(), `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.${name}.json`);

function writeNote(sessionId, name, note) {
  try {
    fs.mkdirSync(coordDir(), { recursive: true });
    const file = talkFile(sessionId, name);
    // Written beside and renamed: the other process never reads half a note.
    fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(note));
    fs.renameSync(`${file}.${process.pid}`, file);
  } catch {
    /* a read-only home: the owner's text is read after the hold, as before */
  }
}

function readNote(sessionId, name) {
  try {
    return JSON.parse(fs.readFileSync(talkFile(sessionId, name), 'utf8'));
  } catch {
    return null;
  }
}

function dropNote(sessionId, name) {
  try {
    fs.unlinkSync(talkFile(sessionId, name));
  } catch {
    /* none */
  }
}

/** UserPromptSubmit: the owner typed to a session that is held. Files only, so it is done before any network call. */
function noteOwnerWords(p) {
  if (p.agent_id || !ownerTyped(p.prompt)) return;
  writeNote(p.session_id, 'spoke', { at: Date.now() }); // TCK-2193: the owner is here (plainAskBlock)
  const live = readNote(p.session_id, 'holding');
  if (!live || typeof live.id !== 'string') return;
  writeNote(p.session_id, 'typed', { id: live.id, text: Array.from(String(p.prompt).trim()).slice(0, OWNER_WORDS_MAX).join('') });
}

/**
 * Watches for the owner's text to this hold: `found` resolves with it, `text` holds it, `look` reads now, `stop` ends the
 * watch. From the moment the text is seen, the session's next request is the owner's, whatever ends this one (an answer,
 * a failed release, Esc): the mark is written here, and it goes when the server has made a request with it.
 */
function ownerWords(sessionId, id) {
  const w = { text: null, found: null, look: null, stop: null };
  w.look = () => {
    const note = w.text === null ? readNote(sessionId, 'typed') : null;
    if (note && note.id === id && typeof note.text === 'string') { // else none, or the text to an earlier hold
      w.text = note.text;
      writeNote(sessionId, 'talking', { id });
    }
    return w.text;
  };
  w.found = new Promise((done) => {
    const timer = setInterval(() => {
      if (w.look() === null) return;
      clearInterval(timer);
      done(w.text);
    }, TYPED_POLL_MS);
    w.stop = () => clearInterval(timer);
  });
  return w;
}

/** The start of the refusal that only makes Claude Code write the reply down (askOnceMore). */
const ONCE_MORE = '[chief] Ask the same thing once more.';

/**
 * Claude Code writes a message to the transcript only when its tool call ends (2.1.354; its documentation says that the
 * file may lag). So the reply that a session writes to the owner in the same message as its next question is not there
 * while this hook holds that question, and the owner on the Chief view would not see it. This refusal ends the call, the
 * message is written, and the question that follows at once carries the reply. Only after words from the Chief view, only
 * once, and never when the message is already there.
 */
function askOnceMore(p, kind) {
  const talked = readNote(p.session_id, 'replying');
  dropNote(p.session_id, 'replying');
  if (!talked || typeof p.tool_use_id !== 'string') return null;
  const written = transcriptEnd(p.transcript_path).some(
    (e) => e && e.type === 'assistant' && Array.isArray(e.message && e.message.content) && e.message.content.some((b) => b && b.type === 'tool_use' && b.id === p.tool_use_id),
  );
  if (written) return null;
  return pre({
    permissionDecision: 'deny',
    permissionDecisionReason: `${ONCE_MORE} Your reply to the owner is saved now, and the page shows it with your next ${kind === 'plan' ? 'plan' : 'question'}. Do not write the reply again: ${kind === 'plan' ? 'call ExitPlanMode again now with the same plan' : 'call AskUserQuestion again now with the same questions'}.`,
  });
}

/** What the session wrote since the owner's last words or its last question or plan, for the owner on the Chief view. */
export function saidSince(file) {
  let said = [];
  const asks = new Set();
  const onceMore = (b) => (typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '')).includes(ONCE_MORE);
  for (const e of transcriptEnd(file)) {
    if (!e || e.isMeta || e.isSidechain) continue;
    const c = e.message && e.message.content;
    const blocks = Array.isArray(c) ? c : [];
    if (e.type === 'assistant') {
      for (const b of blocks) {
        if (b && b.type === 'text' && typeof b.text === 'string' && b.text.trim()) said.push(b.text.trim());
        if (b && b.type === 'tool_use' && (b.name === 'AskUserQuestion' || b.name === 'ExitPlanMode')) asks.add(b.id);
      }
    } else if (e.type === 'user') {
      const typed = typeof c === 'string' ? c : blocks.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n');
      if (ownerTyped(typed) || blocks.some((b) => b && b.type === 'tool_result' && asks.has(b.tool_use_id) && !onceMore(b))) said = [];
    }
  }
  return Array.from(said.join('\n\n')).slice(-SAID_MAX).join('');
}

/** What the session reads when the owner writes to it instead of answering. `where`: 'terminal' or 'page'. */
function talkReason(kind, where, text) {
  const what = kind === 'plan' ? 'your plan' : 'your question';
  const again = kind === 'plan' ? 'call ExitPlanMode again (with a changed plan when the talk changes it)' : 'ask your question again with AskUserQuestion (changed when the talk changes it)';
  return [
    `[chief] The owner wrote to you while ${what} waited, instead of answering it. ${kind === 'plan' ? 'The plan is not approved: stay in plan mode.' : 'The question has no answer yet.'} The owner wrote:`,
    text,
    where === 'page'
      ? `Reply to the owner first, as normal text. The owner reads your reply on the Chief of Staff page, only together with your next question or plan. So do not end your turn: reply, then ${again} in the same turn.`
      : `The same text also reaches you as the owner's next message: it is one message. Reply to it first, in this terminal. ${kind === 'plan' ? '' : 'When it already answers the question, go on with that answer. '}When you still need the answer, ${again}.`,
    'That next question or plan waits for the owner alone, not for the Chief of Staff.',
  ].join('\n');
}

/** The session does not get an answer but the owner's words: a question now, a plan by the PermissionRequest that follows. */
function applyTalk(p, kind, id, where, text) {
  const reason = talkReason(kind, where, text);
  if (kind === 'question') return pre({ permissionDecision: 'deny', permissionDecisionReason: reason });
  notePlan(p.session_id, { id, plan: 'talk', note: reason, by: 'owner' });
  return null;
}

/** The request this process holds: released on Esc (SIGTERM). */
let holding = null;
/** The watch for the owner's text to this process's hold (TCK-2074). */
let watching = null;
/** The release in flight: the process waits for it before it exits, whichever path gets there first. */
let releasing = null;

/** Releases the request. `ended` (TCK-2193): the time limit ('limit') or a lost server ('lost') ended the hold; the page says so. */
function releaseHeld(ended = null) {
  const h = holding;
  holding = null;
  // A last look, also without a request yet: the owner may have typed just before Esc or the time limit.
  const typed = watching !== null && watching.look() !== null;
  if (h) {
    dropNote(h.sid, 'holding');
    if (typed) releaseTyped(h);
    else {
      const send = (body) => api(h.cfg, 'POST', `/api/mcp/coordination/requests/${h.id}/release`, body);
      releasing = send({ session_id: h.sid, ...(ended ? { ended } : {}) })
        .catch((e) => (ended && e && e.status === 400 ? send({ session_id: h.sid }) : null)) // a server older than TCK-2193 refuses the field
        .catch(() => null);
    }
  }
  return releasing || Promise.resolve(null);
}

/** Releases the request at the time limit (TCK-2177): true only when the server says that it was still open until now. */
async function releaseStillOpen(h) {
  const done = api(h.cfg, 'POST', `/api/mcp/coordination/requests/${h.id}/release`, { session_id: h.sid }, HOLD_CALL_MS)
    .then((r) => !!r && r.released === true)
    .catch(() => false);
  releasing = done; // Esc right now: the process still sends it before it exits
  return done;
}

/** Releases the request because the owner typed (TCK-2074). False when it had already ended, else true. */
async function releaseTyped(h) {
  const send = (body) => api(h.cfg, 'POST', `/api/mcp/coordination/requests/${h.id}/release`, body, HOLD_CALL_MS);
  const release = async () => {
    try {
      const r = await send({ session_id: h.sid, typed: true });
      return !(r && r.released === false);
    } catch (e) {
      // A server older than TCK-2074 refuses the field.
      if (e && e.status === 400) await send({ session_id: h.sid }).catch(() => null);
      return true;
    }
  };
  releasing = release(); // Esc right after typing: the process still sends it before it exits
  return releasing;
}

/** Who answered, for the session. */
function answeredBy(kind, cur) {
  const what = kind === 'plan' ? 'this plan' : 'this question';
  if (cur.answered_by !== 'chief') return `[chief] The owner answered ${what} on the Chief of Staff page.`;
  const call = Number.isInteger(cur.decision_id) ? ` (judgment call #${cur.decision_id}; the owner reviews it on the Chief of Staff page)` : '';
  return `[chief] The Chief of Staff answered ${what} for the owner${call}.`;
}

/**
 * An answered request, applied: a question now; a plan by the PermissionRequest that follows. TCK-2074: or the owner's
 * words from the Chief view. `typed`: what the owner typed at the same moment; the answer stands, and the session reads
 * the words too.
 */
function applyAnswer(p, kind, cur, typed = null) {
  const a = cur.answer && typeof cur.answer === 'object' ? cur.answer : {};
  if (typeof a.talk === 'string') {
    writeNote(p.session_id, 'replying', { id: cur.id });
    return applyTalk(p, kind, cur.id, 'page', typed ? `${a.talk}\n\n(At the same moment, in the terminal:)\n${typed}` : a.talk);
  }
  const ti = p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {};
  if (kind === 'question') {
    if (!a.answers || typeof a.answers !== 'object') return null;
    const notes = Object.entries(a.notes && typeof a.notes === 'object' ? a.notes : {}).filter(([, n]) => typeof n === 'string' && n);
    const annotations = { ...(ti.annotations && typeof ti.annotations === 'object' ? ti.annotations : {}) };
    for (const [q, n] of notes) annotations[q] = { ...(annotations[q] && typeof annotations[q] === 'object' ? annotations[q] : {}), notes: n };
    return pre({
      permissionDecision: 'allow',
      updatedInput: { ...ti, answers: a.answers, ...(notes.length ? { annotations } : {}) },
      additionalContext: [
        answeredBy(kind, cur),
        ...notes.map(([q, n]) => `Note on "${oneLine(q, 120)}": ${n}`),
        ...(typed ? [typedToo(typed)] : []),
      ].join('\n'),
    });
  }
  if (a.plan !== 'approve' && a.plan !== 'send_back') return null;
  notePlan(p.session_id, { id: cur.id, plan: a.plan, note: typeof a.note === 'string' ? a.note : '', by: cur.answered_by });
  return typed ? pre({ additionalContext: typedToo(typed) }) : null; // no decision here: it comes with the PermissionRequest
}

/** The owner's typed text beside an answer that came first. */
const typedToo = (typed) =>
  `At the same moment the owner typed to you in this terminal. Read it before you act on the answer; when the two differ, the owner's words win:\n${typed}`;

/** Nobody answered in time (TCK-2177): the recommended options, and the words that keep them from passing as the owner's. */
function applyGoOn(p, answers) {
  const ti = p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {};
  const list = Object.values(answers).map((l, i) => `(${i + 1}) ${oneLine(l, 120)}`).join(' ');
  return pre({
    permissionDecision: 'allow',
    updatedInput: { ...ti, answers },
    additionalContext: [
      `[chief] Nobody answered this call in ${GO_ON_MINUTES} minutes, so each question got its recommended option: ${list}.`,
      "This is not the owner's answer. Go on with it, and write each question and its option under \"Choices made without the owner\", in the plan now and in the state file later. The Ship question of the ticket starts with these choices, so the owner can still change them.",
    ].join('\n'),
  });
}

/** A held plan's decision, for the PermissionRequest that follows at once. */
function notePlan(sessionId, decision) {
  try {
    fs.mkdirSync(coordDir(), { recursive: true });
    fs.writeFileSync(planFile(sessionId), JSON.stringify({ ...decision, at: Date.now() }));
  } catch {
    /* no file: the dialog shows, and the owner answers in the terminal */
  }
}

/** PermissionRequest on ExitPlanMode right after a held plan was answered. */
function planDecision(p, d) {
  const ti = p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {};
  const decision =
    d.plan === 'approve'
      ? { behavior: 'allow', updatedInput: ti, updatedPermissions: [{ type: 'setMode', mode: buildMode(p.session_id), destination: 'session' }] }
      : { behavior: 'deny', message: d.plan === 'talk' ? d.note : `The owner sent this plan back on the Chief of Staff page: ${d.note || 'revise it'}` };
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
}

/** `--hold`: PreToolUse on AskUserQuestion or ExitPlanMode. Waits for the Chief of Staff or the owner. */
export async function hold(p) {
  if (process.env.TCK_SESSION_HOOK === 'off' || process.env.COORD_INBOX === 'off' || process.env.COORD_REQUESTS === 'off') return null;
  if (!p || p.hook_event_name !== 'PreToolUse' || p.agent_id) return null;
  const kind = p.tool_name === 'AskUserQuestion' ? 'question' : p.tool_name === 'ExitPlanMode' ? 'plan' : null;
  const sid = String(p.session_id || '');
  const settings = loadSwitch();
  if (!kind || !SESSION_ID_RE.test(sid) || !settings) return null;
  const entry = readCache(sid);
  const ti = p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {};
  // Only a session that has or had a ticket waits for the Chief, and (TCK-2000 AC12) a session with none that asks the hook's
  // own Ticket question at plan approval or a commit.
  const ticketMoment = !openEntry(entry) && kind === 'question' ? ticketAskMoment(sid, ti) : null;
  // TCK-2193: a question of a session whose ticket was closed waits too. Not its plan: new work needs a ticket first, and the
  // gate that says so runs beside this hold.
  const closed = !openEntry(entry) && !ticketMoment && kind === 'question' ? readClosed(sid) : null;
  if (!openEntry(entry) && !ticketMoment && !closed) return null;
  const cfg = loadConfig(p.cwd);
  if (!cfg) return null;
  const again = askOnceMore(p, kind);
  if (again) return again;
  if (kind === 'plan') dropPlan(sid); // an older decision never applies to this plan
  const tail = transcriptTail(p.transcript_path);
  const ask = {
    session_id: sid,
    ...(ticketMoment ? { ticket_moment: ticketMoment } : { ticket: closed ? closed.key : entry.key }),
    kind,
    ...(kind === 'question' ? { questions: ti.questions } : { plan: String(ti.plan || '') }),
    ...(tail ? { tail } : {}),
  };
  // TCK-2074: this hook can hand over the owner's words; what the session said; and whether the owner typed to it during
  // its last question or plan, which the server may not know (its release failed, or the Chief's answer came first).
  const said = saidSince(p.transcript_path);
  const talking = readNote(sid, 'talking') !== null;
  const talk = { can_talk: true, ...(said ? { said } : {}), ...(talking ? { talking: true } : {}) };
  // TCK-2177: what the session goes on with when nobody answers, or null: then the dialog opens at the time limit.
  const goOn = settings.goOn && kind === 'question' && !ticketMoment && !talking ? goOnAnswers(ti.questions) : null;
  const holdId = `${process.pid}-${Date.now()}`; // its own, so a text left over from an earlier hold is never taken
  writeNote(sid, 'holding', { id: holdId });
  const words = ownerWords(sid, holdId);
  watching = words;
  try {
    return await holdRequest({ p, kind, sid, cfg, ask, talk, words, goOn, entry });
  } finally {
    watching = null;
    words.stop();
    dropNote(sid, 'holding');
    dropNote(sid, 'typed');
  }
}

/** Creates the request and waits for its end: an answer, the owner's words, the terminal's dialog or a dead session. */
async function holdRequest({ p, kind, sid, cfg, ask, talk, words, goOn = null, entry = null }) {
  let created = null;
  try {
    const send = (body) => api(cfg, 'POST', '/api/mcp/coordination/requests', body, HOLD_CALL_MS);
    created = await send({ ...ask, ...talk }).catch((e) => {
      if (e && e.status === 400) return send(ask); // a server older than TCK-2074 refuses the fields
      throw e;
    });
  } catch {
    return null;
  }
  const id = created && created.request && created.request.id;
  if (!Number.isInteger(id)) return null; // no request: the dialog, as before
  if (talk.talking && words.look() === null) dropNote(sid, 'talking'); // the server has it now; a text typed since then marks the next one
  holding = { cfg, id, sid };
  const session = claudePid();
  const started = Date.now();
  let answerable = started; // since when somebody could answer without a break: the 59 minutes of TCK-2177 count from here
  let lastReply = started;
  let revive = true;
  /**
   * Asks for the request. TCK-2193: one that the server dropped (the computer slept, the network failed) is open again. Every
   * reply that says so, or that comes after a gap in which the server may have dropped it, starts the 59 minutes again: the
   * reply that said "open again" may be the one that was lost.
   */
  const poll = async () => {
    const send = (body) => api(cfg, 'POST', `/api/mcp/coordination/requests/${id}/poll`, body, HOLD_POLL_CALL_MS);
    const r = await send({ session_id: sid, ...(revive ? { revive: true } : {}) }).catch((e) => {
      if (!revive || !e || e.status !== 400) throw e;
      revive = false; // a server older than TCK-2193 refuses the field
      return send({ session_id: sid });
    });
    const now = Date.now();
    const gap = lastReply - started > HOLD_SLOW_AFTER_MS ? HOLD_SLOW_GAP_MS : HOLD_GAP_MS;
    if (r.revived === true || now - lastReply > gap) answerable = now;
    lastReply = now;
    return r.request;
  };
  /** The session gets the owner's typed text. */
  const talked = () => applyTalk(p, kind, id, 'terminal', words.text);
  /** With no answer the dialog opens now, and it is the same wait. A text typed in the last moment comes first. */
  const toTerminal = () => {
    if (words.look() !== null) return talked();
    noteHeld(sid, id, kind);
    return null;
  };
  /** The request has ended. The answer stands, also when the owner typed at the same moment: the session reads both. */
  const ended = async (cur) => {
    // The owner may be typing now: take the note away, then look once more. So the text is either here, or it is a
    // normal message after the hold.
    dropNote(sid, 'holding');
    await sleep(TYPED_LAST_MS);
    if (cur.status !== 'answered') return toTerminal();
    return applyAnswer(p, kind, cur, words.look());
  };

  /** The hold ends without an answer. TCK-2193: an answer since the last poll, up to a minute ago, still reaches the session. */
  const letGo = async (why) => {
    const r = await releaseHeld(why);
    if (r !== true && !(r && r.released === true)) {
      revive = false; // never open it again now
      const cur = await poll().catch(() => null);
      if (cur && cur.status === 'answered') return ended(cur);
    }
    return toTerminal();
  };

  let silent = 0; // how long the server has not answered, without the time in which the computer slept
  let turn = started;
  while (holding) {
    const held = Date.now() - started;
    // While the server does not answer, the hook asks at the fast pace again: the answer may wait there. The last pause
    // ends with the hold, so the release comes well before the hook's own timeout.
    const pause = Math.min(silent === 0 && held > HOLD_SLOW_AFTER_MS ? HOLD_SLOW_POLL_MS : HOLD_POLL_MS, Math.max(0, HOLD_MAX_MS - held) + 20);
    await Promise.race([sleep(pause), words.found]);
    if (!holding) return null;
    if (words.text !== null) {
      const h = holding;
      holding = null;
      if (await releaseTyped(h)) return talked();
      const cur = await poll().catch(() => null); // it had ended already
      return cur && cur.status === 'answered' ? ended(cur) : talked();
    }
    // A session that was killed waits for nothing. Its hold is a process of its own: it would keep polling, and ring the
    // owner for up to a day.
    if (!alive(session)) {
      await releaseHeld();
      return null;
    }
    const over = Date.now() - started > HOLD_MAX_MS;
    if (over || (goOn && Date.now() - answerable > GO_ON_MS)) {
      if (goOn && Date.now() - answerable > GO_ON_MS && words.look() === null && (await noPause(cfg, sid, entry)) && holding) {
        // A read before the release: the server drops a request that nobody asked about for a while (the computer slept), and
        // then nobody could answer it. TCK-2193: it is open again now, and the 59 minutes start again.
        const asked = answerable;
        const now = await poll().catch(() => null);
        if (holding && now && now.status === 'answered') {
          holding = null;
          return ended(now);
        }
        if (holding && words.look() === null && answerable === asked && mayGoOn(now, 'open')) {
          const h = holding;
          holding = null;
          if (await releaseStillOpen(h)) {
            // The Chief can hand the question to the owner until the release, so the word of the server counts from after it.
            const after = await poll().catch(() => null);
            dropNote(sid, 'holding');
            await sleep(TYPED_LAST_MS); // the owner may be typing now, as at the end of an answered request
            if (words.look() !== null) return talked();
            return mayGoOn(after, 'released') ? applyGoOn(p, goOn) : toTerminal();
          }
          const cur = await poll().catch(() => null); // an answer came first, or the server cannot be reached
          if (cur && cur.status === 'answered') return ended(cur);
          if (over || (cur && cur.status !== 'open')) return toTerminal();
          holding = h; // TCK-2193: the release did not arrive, and there is time: the question waits on
        }
      }
      if (!holding) return null; // Esc while the pause was asked
      if (over) return letGo('limit');
      // TCK-2193: it may not go on by itself now (a pause stands, the Chief gave the question to the owner, a read failed).
      // The question waits on, and the 59 minutes start again: after a pause, the owner has the whole time once more.
      answerable = Date.now();
    }
    let cur = null;
    try {
      const reply = poll();
      reply.catch(() => null); // left behind when the owner types first
      cur = await Promise.race([reply, words.found.then(() => null)]);
    } catch (e) {
      if (e && e.status === 404) {
        holding = null;
        return toTerminal();
      }
    }
    if (!holding) return null;
    const before = turn;
    turn = Date.now();
    if (!cur || typeof cur.status !== 'string') {
      // A turn that took much longer than its sleep and its call: the computer slept, which is no silence of the server.
      silent += Math.min(turn - before, pause + HOLD_POLL_CALL_MS + 1000);
      if (words.text === null && silent > HOLD_LOST_MS) return letGo('lost');
      continue; // the owner's words end the hold at the top of the loop
    }
    silent = 0;
    if (cur.status === 'open') continue;
    holding = null;
    return ended(cur);
  }
  return null;
}

// ── A question in plain text (TCK-2193) ─────────────────────────────────────────────────
// A session that ends its turn with a question in its reply waits for the owner, but nobody sees it: only AskUserQuestion
// and a plan approval reach the Chief view and the Chief of Staff. The session of TCK-2190 waited like that on 2027-01-01
// ("Say "run setup" and I do these steps"). So the Stop hook sends the session back once, and the close check
// (coord-close.mjs) reads the last reply of a finished session with the same rule.
// Measured on 3185 last replies of real ticket sessions (2027-01-02): it finds 66, and about 7 of these are no question.
// It reads English. In any language, a last paragraph that ends with a question mark counts. Kill switch: PLAIN_ASK_CHECK=off.

/** The start of a sentence or of a list item. */
const SENTENCE = '(?:^|[.!?:;)]\\**\\s+|\\n)\\s*(?:[-*]\\s+|\\d+[.)]\\s+)?\\**';
/** A quoted word to answer with: no slash command, no "continue" (that is how a pause ends), no words for Live. */
const ANSWER_WORD = '["“\'‘`*]{1,3}(?![/\\s]|continue\\b)[^"“”\\n]{1,60}?["”\'’`*]{1,3}(?! to Live)';
const ASKS = [
  // Say "run setup" and I do these steps.
  [false, new RegExp(`(?:${SENTENCE}|(?<!\\b(?:you|can|could|may|will|they|users?) )\\b(?:or|then) |, )(?:please |just )?(?:say|reply(?: with)?|answer(?: with)?|type|write|send(?: me)?|tell me)\\s+${ANSWER_WORD}`, 'gim')],
  // I wait for your yes. Each point needs your decision. I need you for one step. One thing still needs you.
  [true, /\b(?:I(?: now| still)?(?:'m| am)? wait(?:ing)? for (?:your|you to)|waiting for your (?:yes|go|ok(?:ay)?|decision|answer)|needs? your (?:yes|decision|ok(?:ay)?|answer|approval|choice|go)|I(?: still| now)? need you (?:for|to)|(?:one|two|three|four|five|\d+) (?:things?|steps?|decisions?|questions?|points?)(?: still)? needs? you|before your (?:yes|go|ok(?:ay)?))\b/gi],
  // Please confirm that. Tell me if you want a ticket for it. If you want it back, tell me.
  [true, new RegExp(`${SENTENCE}(?:please (?:confirm|decide|choose|pick|tell|answer|reply|approve)|let me know)\\b|(?<!\\b(?:to|not) )\\btell me (?:if|when|whether|which|what)\\b|\\bif you want [^.?!\\n]{0,80}, tell me\\b`, 'gim')],
  // Shall I create one? Should TCK-2172 be merged into this ticket?
  [true, /\b(?:do you want|would you like|should I|shall I|may I|can I|want me to|(?:can|could|will|would) you|(?:should|may) (?:the|this|that|it|we|TCK-\d+)|is (?:it|that|this) (?:ok|okay|fine|all right)(?: with you)?|ok(?:ay)? (?:to|if I))\b[^\n?？]{0,300}[?？](?!["”)*\s]*(?:yes|no)\b)/gi],
];
/** A line about a question that the owner already has somewhere else, or about a step at the ship. */
const ASKED_ALREADY = /\bcards?\b|judg(?:e)?ment call|chief view|chief page|review list|for your review|\bat (?:the )?ship\b|\bship time\b/i;
const withoutQuotes = (t) => t.replace(/"[^"\n]{0,300}"|“[^”\n]{0,300}”|`[^`\n]{0,300}`/g, '""');
/** A reply longer than this is read from its end. */
const REPLY_READ_MAX = 30_000;
/** The reply's own sentences: no code, no quotes of others, no tables, headings, status lines, or English coaching. */
function sentencesOf(text) {
  const kept = [];
  let fence = null;
  let coaching = false;
  for (const line of (typeof text === 'string' ? text : '').slice(-REPLY_READ_MAX).split(/\r\n?|\n/)) {
    const mark = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (mark && mark[1].startsWith(fence)) fence = null;
      continue;
    }
    if (mark) {
      fence = mark[1];
      continue;
    }
    if (line.startsWith('──────────') && line.includes('English refinement')) coaching = true;
    // The coaching block: the owner's message, its better version, and up to two notes on it.
    else if (coaching && /^(?:\s*$|>|`Better:|- ")/.test(line)) continue;
    else {
      coaching = false;
      if (!/^\s*(?:>|\||⏳|🔄|#)/u.test(line) && !/nothing needed from you/i.test(line)) kept.push(line.trim() ? line : '');
    }
  }
  // Long runs of blanks would make the expressions slow.
  return kept.join('\n').replace(/[^\S\n]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n');
}

/** The question that a reply asks the owner in plain text, as one line, or null. */
export function asksOwner(text) {
  const plain = sentencesOf(text);
  const bare = withoutQuotes(plain); // line for line the same as `plain`
  const lines = plain.split('\n');
  for (const [unquoted, re] of ASKS) {
    const src = unquoted ? bare : plain;
    for (const m of src.matchAll(re)) {
      // The line that the match ends in, with its quotes. It may begin with the end of the line before.
      const said = lines[src.slice(0, m.index + m[0].length).split('\n').length - 1].trim();
      if (!ASKED_ALREADY.test(said)) return said.replace(/\s+/g, ' ').slice(0, 300);
    }
  }
  const last = (bare.trim().split(/\n\s*\n/).at(-1) ?? '').trim();
  if (!/[?？]["”)*_\s]*$/.test(last) || ASKED_ALREADY.test(last)) return null;
  return (plain.trim().split(/\n\s*\n/).at(-1) ?? '').trim().replace(/\s+/g, ' ').slice(-300);
}

/** The owner typed this recently: a talk in the terminal goes on, and the owner reads the reply there. */
const OWNER_HERE_MS = 10 * 60 * 1000;

/**
 * Whether the owner typed to this session a moment ago. The note of UserPromptSubmit says it. The end of the transcript is
 * the second source, for a hook that was installed during the session: one large tool result can push the owner's words out
 * of the part that is read. Words typed while a turn ran are a `queued_command` there.
 */
function ownerIsHere(p, now = Date.now()) {
  const recent = (t) => Number.isFinite(t) && now - t < OWNER_HERE_MS;
  const note = readNote(p.session_id, 'spoke');
  if (note && recent(note.at)) return true;
  return transcriptEnd(p.transcript_path).some((e) => {
    if (!e || e.isMeta || e.isSidechain || !recent(Date.parse(e.timestamp))) return false;
    const a = e.attachment;
    if (a && a.type === 'queued_command') return !!a.origin && a.origin.kind === 'human';
    if (e.type !== 'user') return false;
    const c = e.message && e.message.content;
    return ownerTyped(typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n') : '');
  });
}

/**
 * Stop: a session that has or had a ticket, and whose last reply asks the owner something in plain text, goes on once and
 * asks with AskUserQuestion. Once for each message that starts a turn, and for each question asked the right way: the note is its own,
 * because `stop_hook_active` is also true after another hook's refusal. Never on a Chief (an open question would stop its
 * wakes), never during a pause, and never when the reply cannot be read.
 */
function plainAskBlock(p) {
  if (process.env.PLAIN_ASK_CHECK === 'off' || process.env.COORD_REQUESTS === 'off') return null;
  const sid = p.session_id;
  if (!openEntry(readCache(sid)) && !readClosed(sid)) return null;
  if (fs.existsSync(chiefPath(sid)) || isPaused(readCoord(sid))) return null;
  const question = asksOwner(p.last_assistant_message);
  if (!question || readNote(sid, 'asked') !== null || ownerIsHere(p)) return null;
  writeNote(sid, 'asked', { at: Date.now() });
  if (readNote(sid, 'asked') === null) return null; // a read-only or full disk: without the note, every turn end would be stopped
  return {
    decision: 'block',
    reason:
      `[plain-question] Your reply asks the owner something in plain text: "${oneLine(question, 200)}". The owner and the Chief of Staff do not see it there. ` +
      'Ask it now with AskUserQuestion: it waits on the Chief of Staff page, and the owner gets a notification. When the owner has to do a step, ask whether it is done, with that as an option. ' +
      'When it is no question to the owner, or a question about it is already open, end your turn again without a change. This check stops a turn once.',
  };
}

// ── The watcher of a Chief of Staff (TCK-2175) ──────────────────────────────────────────
// Only the watcher (coord-watch.mjs) wakes an idle Chief for a message, a question or a card. A Chief that ends its turn
// without one hears nobody: on 2026-12-30 Winter promised an answer, ended its turn, and missed every message after it.
// So a Chief's turn end without a watcher is stopped once, with the words "start it now". When the hook cannot tell
// whether one runs, the turn ends. `setup` installs this one file, so the three values of coord-watch.mjs stand here
// again; the hook test compares them with that script.

/** The lock of a Chief's watcher: ~/.claude/coord/watch-<pid of its Claude Code process>.lock (lockFile, coord-watch.mjs). */
export const chiefLockFile = (pid, home = os.homedir()) => path.join(home, '.claude', 'coord', `watch-${pid}.lock`);
/** A lock that was not touched for this long holds nothing (LOCK_STALE_MS, coord-watch.mjs). */
export const CHIEF_LOCK_STALE_MS = 10 * 60 * 1000;
/** What the last watcher on this computer saw, saved on each of its ticks (stateFile, coord-watch.mjs). */
export const chiefWatchState = (home = os.homedir()) =>
  process.env.COORD_WATCH_STATE !== undefined ? process.env.COORD_WATCH_STATE : path.join(home, '.claude', 'coord', 'watch-state.json');
/** A Chief may keep its watcher in a script of its own, which starts it again after some of its ends. Between two starts
 *  there is no lock. A record younger than this says that such a script still works. */
const CHIEF_WATCH_GAP_MS = 5 * 60 * 1000;
/** How long the hook waits for the lock of a watcher that a script has just started. */
const CHIEF_LOCK_WAIT_MS = 3000;
/** The Jot space of the factory (/noesis-chief --factory): coord-factory.mjs is its watcher, and it is never judged here. */
const FACTORY_SPACE = /^refine-note( \(built in\))?$/i;

const chiefPath = (sessionId) => path.join(cacheDir(), `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.chief.json`);

/** The Claude Code process of this session, or 0 when Claude Code did not name it: the parent may be a shell on Windows. */
const chiefPid = () => claudePid(process.env, 0);

/**
 * After coord_heartbeat: a session that the server calls a Chief is noted with its space and its process. An answer with
 * another role, or with the state "gone" (the owner ended this Chief), takes the note away. An error changes nothing.
 */
function noteChief(p) {
  const s = responseObject(p.tool_response, 'session', () => true);
  if (!s) return;
  try {
    if (s.role === 'chief' && s.state !== 'gone') {
      fs.mkdirSync(cacheDir(), { recursive: true });
      fs.writeFileSync(chiefPath(p.session_id), JSON.stringify({ space: oneLine(s.space, 60), pid: chiefPid() }));
    } else fs.rmSync(chiefPath(p.session_id), { force: true });
  } catch {
    /* no note: this Chief's turns are not checked */
  }
}

/** The text of a file, null when there is none, undefined when it cannot be read. */
function textOf(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    return e && e.code === 'ENOENT' ? null : undefined;
  }
}

/** Whether a live watcher holds the lock of this Chief; null when the lock cannot be read. */
function chiefLockHeld(pid, now) {
  const file = chiefLockFile(pid);
  const text = textOf(file);
  if (text === null) return false;
  if (text === undefined) return null;
  const holder = Number(text.trim());
  if (!Number.isInteger(holder) || holder <= 1) return false;
  try {
    if (now - fs.statSync(file).mtimeMs >= CHIEF_LOCK_STALE_MS) return false;
  } catch {
    return false; // given back in this moment
  }
  return alive(holder);
}

/** Whether a watcher on this computer saved its state in the last CHIEF_WATCH_GAP_MS; null when the record cannot be read. */
function chiefWatchedLately(now) {
  const file = chiefWatchState();
  const text = file ? textOf(file) : null;
  if (text === null) return false;
  try {
    const at = Date.parse(JSON.parse(text).savedAt);
    return Number.isFinite(at) ? now - at < CHIEF_WATCH_GAP_MS : null;
  } catch {
    return null;
  }
}

/** A background command that starts the watcher and waits for it (one scan, a dry run or the self-test wakes nobody). */
export const startsWatcher = (command) =>
  typeof command === 'string' && command.includes('coord-watch.mjs') && /\s--wake\b/.test(command) && !/\s--(once|dry-run|selftest)\b/.test(command);

/**
 * Whether a watcher runs for this Chief at the end of its turn: true, false, or null when the hook cannot tell.
 *  1. An unfinished background task starts coord-watch.mjs.
 *  2. The lock of this Chief is held: a watcher that was started before ("ALREADY WATCHING"), or by a script.
 *  3. Another task still runs, and a watcher saved its state a short time ago, or takes the lock within a few seconds:
 *     that task may be a script that starts the watcher again and again. Its end wakes the Chief in any case.
 */
export async function chiefWatcherRuns(p, pid, wait = CHIEF_LOCK_WAIT_MS) {
  if (!Array.isArray(p.background_tasks)) return null;
  const open = p.background_tasks.filter((t) => t && !FINISHED_TASK.test(String(t.status)));
  if (open.some((t) => startsWatcher(t.command))) return true;
  const held = pid ? chiefLockHeld(pid, Date.now()) : false;
  if (held !== false) return held;
  if (!open.length) return false;
  if (!pid) return null;
  const lately = chiefWatchedLately(Date.now());
  if (lately !== false) return lately;
  for (const until = Date.now() + wait; Date.now() < until; ) {
    await new Promise((r) => setTimeout(r, 200));
    const now = chiefLockHeld(pid, Date.now());
    if (now !== false) return now;
  }
  return false;
}

/** At Stop: the refusal of a Chief's turn end when no watcher runs, or null. Never a second time in the same turn. */
async function chiefWatchBlock(p) {
  if (process.env.CHIEF_WATCH_CHECK === 'off' || p.stop_hook_active === true) return null;
  let chief;
  try {
    chief = JSON.parse(fs.readFileSync(chiefPath(p.session_id), 'utf8'));
  } catch {
    return null; // no Chief
  }
  const pid = chiefPid();
  // A note of another process: the session was closed and opened again, and has not reported itself as a Chief since.
  if (!chief || typeof chief !== 'object' || chief.pid !== pid || FACTORY_SPACE.test(String(chief.space || ''))) return null;
  if ((await chiefWatcherRuns(p, pid)) !== false) return null;
  return {
    decision: 'block',
    reason:
      `[chief-watch] You are the Chief of Staff of the space ${oneLine(chief.space, 60) || 'default'}, and no watcher runs for you. ` +
      'Without it, no message in the Chiefs messenger, no question and no card wakes you after this turn. ' +
      'Start it now as a background task (coord-watch.mjs --wake; the section "Watch mode" of /noesis-chief has the command), and then end the turn. ' +
      'Only when the owner told you to stop being the Chief: report coord_heartbeat with state "gone" in place of that. ' +
      'This check stops a turn once.',
  };
}

export async function decide(p) {
  if (process.env.TCK_SESSION_HOOK === 'off') return null;
  if (!p || !p.session_id) return null;
  const sw = loadSwitch();
  if (!sw) return null; // off on this computer
  const event = p.hook_event_name;
  // TCK-2074: before anything that takes time, because a hold waits for these words.
  if (event === 'UserPromptSubmit') noteOwnerWords(p);
  // TCK-2193: a new turn, or a question that was asked the right way and has its answer: the next reply is checked again.
  if (!p.agent_id && (event === 'UserPromptSubmit' || (event === 'PostToolUse' && p.tool_name === 'AskUserQuestion'))) dropNote(p.session_id, 'asked');
  // The waits (TCK-1926) cover subagents too; everything below is the session's own.
  if (event === 'PermissionRequest') {
    // A held plan that was just answered: approve it in its build mode, or send it back.
    const planned = p.tool_name === 'ExitPlanMode' && !p.agent_id ? takePlan(p.session_id) : null;
    if (planned) return planDecision(p, planned);
    await reportWait(p, sw).catch(() => null);
    return null;
  }
  await endWait(p).catch(() => null);
  if (p.agent_id) return null;
  if (event === 'Stop' || event === 'SessionEnd') {
    // TCK-2175: a Chief with no watcher does not end its turn yet, so no "idle" is reported either.
    let block = event === 'Stop' ? await chiefWatchBlock(p).catch(() => null) : null;
    // TCK-2193: nor does a session whose question only stands in its reply.
    if (!block && event === 'Stop') block = plainAskBlock(p);
    if (block) return block;
    // The session's state at a turn's end or its end (TCK-2000), for the same sessions the Chief hears from.
    const ended = readCache(p.session_id);
    if (openEntry(ended) || repoOf(p.cwd, sw)) await reportEnd(p, ended).catch(() => null);
    return null;
  }
  if (event !== 'PreToolUse' && event !== 'UserPromptSubmit') return decideTicket(p, sw);
  // The Chief of Staff, only for a bound session or a session in a listed repo. It runs beside the
  // ticket steps, so the hook still answers within one network timeout.
  const entry = readCache(p.session_id);
  const coord = openEntry(entry) || !!repoOf(p.cwd, sw);
  // The mode a held plan returns to (AC20). A loop binds its ticket in plan mode, so the mode is kept before the
  // binding too: in a listed repo, and on the prompt that hands a ticket over. Unbound sessions elsewhere keep no file.
  if (process.env.COORD_REQUESTS !== 'off' && (coord || (event === 'UserPromptSubmit' && handedOver(p.prompt)))) noteMode(p);
  // TCK-2136: a question about another session's waiting ticket stops here, before its dialog opens.
  const waitRefuse = event === 'PreToolUse' ? waitingRefusal(p, entry) : null;
  if (waitRefuse) return pre({ permissionDecision: 'deny', permissionDecisionReason: waitRefuse });
  // TCK-1907: a ticket of a study space never pushes, never merges into a base branch and never runs `gh pr`.
  // The Windows PC's PowerShell tool runs git and gh too.
  const studyRefuse = event === 'PreToolUse' && (p.tool_name === 'Bash' || p.tool_name === 'PowerShell') && openEntry(entry) ? await studyRefusal(p, entry).catch(() => null) : null;
  if (studyRefuse) return pre({ permissionDecision: 'deny', permissionDecisionReason: studyRefuse });
  const [res, inbox, guard] = await Promise.all([
    decideTicket(p, sw),
    coord ? coordCheck(p.session_id, p.cwd, entry).catch(() => null) : null,
    coord && event === 'PreToolUse' ? guardWarnings(p, sw).catch(() => null) : null,
  ]);
  const context = [inbox, guard && guard.text].filter(Boolean).join('\n');
  if (guard && guard.refuse) {
    // A ticket-gate deny already stops the call; otherwise the guard's refusal does (TCK-2031).
    const denied = res && res.hookSpecificOutput && res.hookSpecificOutput.permissionDecision === 'deny'
      ? res
      : pre({ permissionDecision: 'deny', permissionDecisionReason: guard.refuse });
    return withContext(denied, event, context);
  }
  return withContext(res, event, context);
}

/**
 * The profile kind of a ticket's Jot space (TCK-1907): 'study' or 'md-manager', or null when it could not be
 * told. The server names the space (GET /api/mcp/backlog/spaces); it is asked only when the profiles file lists a
 * study space. A space the file does not list is md-manager, as before TCK-1907.
 */
async function ticketKind(spaceId, cwd) {
  const kinds = profileKinds();
  if (!Object.values(kinds).includes('study')) return 'md-manager';
  const cfg = loadConfig(cwd);
  if (!cfg) return null;
  try {
    const res = await api(cfg, 'GET', '/api/mcp/backlog/spaces');
    const spaces = res && Array.isArray(res.spaces) ? res.spaces : null;
    if (!spaces) return null;
    const sp = spaces.find((s) => s && (spaceId === null ? s.is_default === true : s.id === spaceId));
    return (sp && typeof sp.name === 'string' && kinds[sp.name.toLowerCase()]) || 'md-manager';
  } catch {
    return null;
  }
}

/** The `gh pr` calls in a command (any subcommand), as their subcommand words. */
export function ghPrCalls(command) {
  const found = [];
  if (!/\bgh\b/.test(String(command || ''))) return found;
  for (const words of simpleCommands(command)) {
    let i = 0;
    while (i < words.length && ASSIGN.test(words[i])) i++;
    if (words[i] === 'env') {
      i++;
      while (i < words.length && (ASSIGN.test(words[i]) || words[i].startsWith('-'))) i++;
    }
    while (SKIP_WORDS.has(words[i])) i++;
    if (words[i] !== 'gh') continue;
    let j = i + 1;
    while (j < words.length && words[j].startsWith('-')) j += ['-R', '--repo', '--hostname'].includes(words[j]) ? 2 : 1;
    if (words[j] === 'pr') found.push(words[j + 1] || '');
  }
  return found;
}

/** What a Bash call of a session bound to a study ticket may not do: ['push' | 'merge' | 'gh-pr']. */
export function studyForbidden(command, cwd) {
  const found = new Set();
  for (const hit of gitCheckpoints(command, cwd)) {
    if (hit.kind === 'push') found.add('push');
    else if (hit.kind === 'merge' && !/^study\//.test(git(hit.dir, ['rev-parse', '--abbrev-ref', 'HEAD']) || '')) found.add('merge');
  }
  if (ghPrCalls(command).length) found.add('gh-pr');
  return [...found];
}

/**
 * The refusal of a Bash call (TCK-1907) when this session's ticket is of a study space, else null. A cache with no
 * kind yet (the server could not be read at the binding) asks again now.
 */
async function studyRefusal(p, entry) {
  let kind = kindOf(entry.kind || null);
  if (!kind) {
    kind = await ticketKind(entry.space_id ?? null, p.cwd);
    if (kind) writeCache(p.session_id, { ...entry, kind });
  }
  if (kind !== 'study') return null;
  const forbidden = studyForbidden(String((p.tool_input && p.tool_input.command) || ''), p.cwd);
  if (!forbidden.length) return null;
  const what = { push: 'a push', merge: 'a merge into a branch that is not a study/ branch', 'gh-pr': 'a `gh pr` command' };
  return `[tck-session] Refused (TCK-1907): ${forbidden.map((f) => what[f]).join(', ')}. ${entry.key} is a ticket of a study space: its fix stays in the study worktree, is never pushed, never merged into a base branch, and never opened or changed as a pull request (the owner reviews the team member's pull request).`;
}

async function decideTicket(p, sw) {
  const sid = p.session_id;
  const event = p.hook_event_name;
  const plan = p.permission_mode === 'plan';
  const cwd = p.cwd;

  if (event === 'SessionStart') return sessionStart(p, sw);

  if (event === 'UserPromptSubmit') {
    let entry = readCache(sid);
    if (!entry) {
      const key = handedOver(p.prompt);
      if (!key) {
        // Only the owner's own words ship (TCK-2031): a task notification that quotes "ship it" does not.
        if (SHIP_PHRASE.test(String(p.prompt || '')) && ownerTyped(p.prompt) && !gateOpen(sid) && repoOf(cwd, sw) && gateApplies(p, sw)) {
          // This Ticket question comes before a merge or a push, so it stays in the terminal (TCK-2000 AC12): the note's
          // moment no longer names an earlier plan or commit.
          noteTicketAsk(sid, 'ship');
          return out(event, unboundShipNote());
        }
        return null;
      }
      return out(
        event,
        `[tck-session] The owner handed you ${key}. Bind it to this session first: mcp__noesis__backlog_bind(key: "${key}") — it sets Planning and shows this session and computer on the Jot page. It is bookkeeping the owner asked for, so it is expected in plan mode.`,
      );
    }
    const checked = await recheck(sid, entry, cwd);
    if (!checked.entry) return out(event, checked.note);
    entry = checked.entry;
    // TCK-1907: a binding whose space could not be read is asked again, so the texts below fit the ticket's profile.
    if (!entry.kind) {
      const kind = await ticketKind(entry.space_id ?? null, cwd);
      if (kind) {
        entry = { ...entry, kind };
        writeCache(sid, entry);
      }
    }
    if (plan && entry.status === 'ready_to_implement') {
      const now = await setStatus(sid, entry, 'planning', cwd);
      if (now) entry = { ...entry, status: now };
    }
    const other = handedOver(p.prompt);
    const switchNote =
      other && other !== entry.key
        ? `\nThe prompt hands over ${other} while this session holds ${entry.key}: bind ${other} with switch: true only if the owner means to move this session to it.`
        : '';
    const shipping = SHIP_PHRASE.test(String(p.prompt || '')) && ownerTyped(p.prompt);
    const ship = shipping && !isClosed(entry.status) ? `\n${shipNote(entry)}` : '';
    const newInput = !shipping && NEW_INPUT_STATUSES.includes(entry.status) && ownerTyped(p.prompt) ? `\n${newInputNote(entry, plan)}` : '';
    return out(event, reminder(entry, plan) + switchNote + ship + newInput);
  }

  if (event === 'PreToolUse') {
    const entry = readCache(sid);
    const live = entry && !isClosed(entry.status) ? entry : null;
    const hits = findCheckpoints(p, sw);
    const hit = hits[0] || null;
    if (hit && !live && !gateOpen(sid) && gateApplies(p, sw) && !(hit.kind !== 'plan' && loopSession(sid, sw))) {
      // A call that also merges or pushes (`git commit … && git push`) asks at a merge or a push: the owner's (TCK-2000 AC12).
      const late = hits.find((h) => h.kind === 'merge' || h.kind === 'push');
      const moment = late ? late.kind : hit.kind;
      noteTicketAsk(sid, moment);
      return pre({ permissionDecision: 'deny', permissionDecisionReason: gateReason(hit, await candidates(loadConfig(cwd), hit.dir), moment) });
    }
    // The first push into a repo WITH a deploy branch: `git -C <mcp> push && git push origin HEAD:main`
    // pushes a listed repo without one first, and that must not hide the deploy push.
    notePush(sid, hits.find((h) => h.kind === 'push' && h.repo.deployBranch), p.tool_use_id, p.tool_input && p.tool_input.command);
    if (hit && !live && hit.kind !== 'plan' && !gateOpen(sid) && gateApplies(p, sw)) return pre({ additionalContext: loopNote(hit) });
    if (!entry) return null;
    if (p.tool_name === 'ExitPlanMode') await setStatus(sid, entry, 'ready_to_implement', cwd);
    else if (plan && entry.status === 'ready_to_implement') await setStatus(sid, entry, 'planning', cwd);
    const noTicket = /(^|[\s;&|(])NOESIS_TICKET=none\b/.test(String((p.tool_input && p.tool_input.command) || ''));
    if (hit && live && hit.kind === 'commit' && !noTicket) return pre({ additionalContext: commitNote(live) });
    return null;
  }

  if (event === 'PostToolUse') {
    if (p.tool_name === 'Bash') {
      const entry = readCache(sid);
      if (openEntry(entry) && sw.repos.length) await recordBranch(sid, entry, p, sw);
      let rec = null;
      try {
        rec = JSON.parse(fs.readFileSync(pushPath(sid), 'utf8'));
        fs.unlinkSync(pushPath(sid)); // read once: a leftover never reaches a later call
      } catch {
        rec = null;
      }
      // Only the Bash call that wrote the record may read it back (same tool_use_id, or, without
      // ids, the same command), and only soon after; anything else is a stale record.
      const mine =
        rec &&
        rec.dir &&
        Date.now() - (rec.at || 0) < PUSH_RECORD_MAX_MS &&
        (rec.tool_use_id && p.tool_use_id ? rec.tool_use_id === p.tool_use_id : rec.command === String((p.tool_input && p.tool_input.command) || ''));
      const note = mine ? await afterPush(sid, readCache(sid), rec, cwd, p.tool_response) : null;
      return note ? out(event, note) : null;
    }
    if (p.tool_name === 'AskUserQuestion') {
      const answer = ticketAnswer(p);
      const notes = [answer ? answerNote(sid, answer) : null];
      const entry = readCache(sid);
      for (const key of shipNowKeys(p, entry)) notes.push(shipNowNote(key, entry));
      return out(event, notes.filter(Boolean).join('\n'));
    }
    if (p.tool_name === 'ExitPlanMode') {
      const entry = readCache(sid);
      if (!entry || (await setStatus(sid, entry, 'implementing', cwd))) return null;
      // TCK-2000: the approved plan reaches Implementing now, also when the cache is stale. The hook that moved the
      // ticket to Ready to implement can be stopped after the server took the change and before it wrote the cache (a
      // held plan's hooks run side by side), so the cache may still say planning; or the call just failed. Then the
      // ticket is read from the server again and moved. A server that still says planning means the move to Ready to
      // implement failed at PreToolUse (this event fires only for an approved plan), so both steps are made now.
      if (entry.status !== 'planning' && entry.status !== 'ready_to_implement') return null;
      let fresh = await reread(sid, entry, cwd);
      if (fresh && fresh.status === 'planning') {
        const ready = await setStatus(sid, fresh, 'ready_to_implement', cwd);
        fresh = ready ? { ...fresh, status: ready } : null;
      }
      if (fresh) await setStatus(sid, fresh, 'implementing', cwd);
      return null;
    }
    if (p.tool_name === CHIEF_TOOL) {
      noteChief(p);
      const chief = chiefOf(p.tool_response);
      return chief ? out(event, await chiefLists(p, sw, chief)) : null;
    }
    if (TICKET_TOOL.test(p.tool_name || '')) {
      const issue = responseIssue(p.tool_response);
      if (!issue) return null;
      const entry = readCache(sid);
      if (issue.bound_session_id) {
        // Keep the recorded branch (the server's, else the one this cache already holds for the
        // same ticket), so a status change never makes the next commit send the branch again.
        const branch = issue.branch || (entry && entry.key === issue.key ? entry.branch : undefined);
        // TCK-1907: the ticket's space and its profile kind, read once per ticket and space.
        const spaceId = issue.space_id ?? null;
        const known = entry && entry.key === issue.key && (entry.space_id ?? null) === spaceId && entry.kind ? kindOf(entry.kind) : null;
        const kind = known || (await ticketKind(spaceId, cwd));
        writeCache(sid, {
          key: issue.key,
          status: issue.work_status,
          bound_session_id: issue.bound_session_id,
          machine: issue.bound_machine ?? null,
          space_id: spaceId,
          ...(kind ? { kind } : {}),
          ...(branch ? { branch } : {}),
        });
        const handOff = issue.work_status === 'ready_to_merge' && /_(bind|set_status)$/.test(p.tool_name) && process.env.CLAUDE_CODE_SESSION_ATTENDED !== '0';
        if (handOff) return out(event, handOffNote(issue.key, kind === 'study'));
      } else if (entry && entry.key === issue.key) {
        dropCache(sid);
        if (isClosed(issue.work_status)) noteClosed(sid, issue.key, issue.work_status);
      }
    }
    return null;
  }
  return null;
}

const isMain = (() => {
  try {
    return process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain && process.argv.includes('--trailer-key')) {
  // For the git prepare-commit-msg hook: never read stdin (a git hook's stdin may stay open).
  try {
    const key = trailerKey();
    if (key) process.stdout.write(key);
  } catch {
    /* fail open: no trailer */
  }
  process.exit(0);
} else if (isMain && process.argv[2] === '--hold') {
  // Esc while held: Claude Code ends the hook with SIGTERM; the request is released first.
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => void releaseHeld().finally(() => process.exit(0)));
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', async () => {
    try {
      const res = await hold(JSON.parse(raw || '{}'));
      if (res) process.stdout.write(JSON.stringify(res));
    } catch {
      /* fail open: the dialog shows */
    }
    // Esc may have started a release while the loop slept: it is sent before the process exits.
    await releaseHeld();
    process.exit(0);
  });
} else if (isMain && process.argv[2] === '--watch-wait') {
  watchWait(String(process.argv[3] || ''), String(process.argv[4] || ''), process.argv[5] || '', Number(process.argv[6]) || 0)
    .catch(() => null)
    .finally(() => process.exit(0));
} else if (isMain) {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', async () => {
    try {
      const res = await decide(JSON.parse(raw || '{}'));
      if (res) process.stdout.write(JSON.stringify(res));
    } catch {
      /* fail open */
    }
    process.exit(0);
  });
}
