#!/usr/bin/env node
// coord-profile.mjs — which repository each Jot space uses, and how the Chief of Staff works in it (TCK-1907).
//
//   node coord-profile.mjs --selftest
//
// The owner edits one file, ~/.claude/coord-profiles.json (claude-config syncs it to every PC; COORD_PROFILES replaces
// the path, for tests):
//
//   { "version": 1,
//     "hosts":  { "WINPC-1": "Acme" },                        // a PC's host name -> the space its Chief runs
//     "spaces": {
//       "Shop":     { "repo": "~/code/shop" },
//       "Acme": { "kind": "study", "repo": "C:\\repos\\client-app", "maxSessions": 4,
//                     "fixVersions": [ { "names": ["APP v14.0", "APP 12.3"], "base": "dev/14.x.x" },
//                                      { "names": ["APP v14.1", "APP 12.4"], "base": "dev/14.x.x" } ] } } }
//
// Three kinds are built in. A profile without a kind takes it from its repository:
// - plain (each repository that is not md-manager): worktree <repo>-tck-<n> on loop/tck-<n> from the default branch,
//   from origin when the repository has one; nothing is linked into the worktree, npm is not asked, and the conflict
//   rules about md-manager's own files are off; a ship merges and pushes; commits carry "Ticket: TCK-<n>".
// - md-manager (its .gitmodules names md-manager-mcp-server): the same from origin/main, with the submodule and the
//   linked node_modules, and every conflict rule.
// - study: worktree <repo>-<primary Jira key> on study/<key>-<slug> from the base branch the ticket's Jira Fix
//   version names in the table (one line may hold several names, so a renamed version keeps working); the md-manager-only
//   conflict rules are off; a ship never merges or pushes; no "Ticket:" line; at most 4 sessions. A Fix version missing
//   from the table is a reason the Chief turns into a card, and the owner's answer comes back as --base.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const KINDS = ['md-manager', 'plain', 'study'];
/** The kind of a profile, with the older name of a study space ("bt-..."): a profiles file or a saved session may still hold it. */
export const kindOf = (raw) => (typeof raw === 'string' && /^bt-/.test(raw) ? 'study' : raw);
/** The conflict kinds that exist only for md-manager (shared files, phase files, schema, npm, MCP dist, test-db, ports, package-lock). */
export const MD_MANAGER_ONLY_KINDS = ['C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C11', 'C12'];
/** A Jira key, as on a ticket's Jira links. */
export const JIRA_KEY_RE = /^[A-Z][A-Z0-9]{1,15}-[0-9]{1,9}$/;
const JIRA_KEY_IN_TEXT = /\b([A-Z][A-Z0-9]{1,15}-[0-9]{1,9})\b/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;

export const profilesFile = () => process.env.COORD_PROFILES || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'coord-profiles.json');

const expandHome = (p) => String(p).replace(/^~(?=[/\\]|$)/, os.homedir());

/** The profiles file, checked: {profiles} (none when the file is missing) or {error}. */
export function loadProfiles(file = profilesFile()) {
  if (!fs.existsSync(file)) return { profiles: { version: 1, hosts: {}, spaces: {} } };
  let j;
  try {
    j = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { error: `${file} is not valid JSON` };
  }
  return parseProfiles(j, file);
}

export function parseProfiles(j, file = 'coord-profiles.json') {
  const bad = (why) => ({ error: `${file}: ${why}` });
  if (!j || typeof j !== 'object' || Array.isArray(j)) return bad('it must hold one JSON object');
  for (const k of Object.keys(j)) if (!['version', 'hosts', 'spaces'].includes(k)) return bad(`unknown field ${k}`);
  const hosts = j.hosts ?? {};
  const spaces = j.spaces ?? {};
  if (typeof hosts !== 'object' || Array.isArray(hosts)) return bad('hosts must map host names to space names');
  for (const [h, s] of Object.entries(hosts)) if (typeof s !== 'string' || !s.trim() || !h.trim()) return bad(`hosts.${h} must name a space`);
  if (typeof spaces !== 'object' || Array.isArray(spaces)) return bad('spaces must map space names to profiles');
  const out = { version: 1, hosts: {}, spaces: {} };
  for (const [h, s] of Object.entries(hosts)) out.hosts[h.trim().toLowerCase()] = s.trim();
  for (const [name, p] of Object.entries(spaces)) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return bad(`spaces.${name} must be an object`);
    for (const k of Object.keys(p)) if (!['kind', 'repo', 'maxSessions', 'fixVersions'].includes(k)) return bad(`spaces.${name}: unknown field ${k}`);
    // No kind: the repository tells it (kindIn).
    const kind = kindOf(p.kind ?? null);
    if (kind !== null && !KINDS.includes(kind)) return bad(`spaces.${name}.kind must be one of ${KINDS.join(', ')}`);
    if (p.repo !== undefined && (typeof p.repo !== 'string' || !p.repo.trim())) return bad(`spaces.${name}.repo must be a folder`);
    if (p.maxSessions !== undefined && (!Number.isInteger(p.maxSessions) || p.maxSessions < 1 || p.maxSessions > 20)) return bad(`spaces.${name}.maxSessions must be a whole number from 1 to 20`);
    const fixVersions = [];
    if (p.fixVersions !== undefined) {
      if (!Array.isArray(p.fixVersions)) return bad(`spaces.${name}.fixVersions must be a list`);
      for (const [i, line] of p.fixVersions.entries()) {
        const names = line && Array.isArray(line.names) ? line.names.filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim()) : [];
        if (!names.length || !line || typeof line.base !== 'string' || !BRANCH_RE.test(line.base) || line.base.includes('..')) {
          return bad(`spaces.${name}.fixVersions[${i}] needs names (one or more) and a base branch`);
        }
        fixVersions.push({ names, base: line.base });
      }
    }
    out.spaces[name] = { kind, repo: p.repo ? expandHome(p.repo.trim()) : null, maxSessions: p.maxSessions ?? (kind === 'study' ? 4 : null), fixVersions };
  }
  return { profiles: out };
}

/** The space this PC's Chief runs, from the hosts map (any case), or null when the host is not in it. */
export function spaceForHost(profiles, host = os.hostname()) {
  return profiles.hosts[String(host).trim().toLowerCase()] ?? null;
}

/** A space's profile by its name (any case): {name, kind, repo, maxSessions, fixVersions}. Not listed: no kind, so the repository tells it (kindIn). */
export function profileFor(profiles, space) {
  if (space) {
    const hit = Object.entries(profiles.spaces).find(([n]) => n.toLowerCase() === String(space).trim().toLowerCase());
    if (hit) return { name: hit[0], ...hit[1] };
  }
  return { name: space ?? null, kind: null, repo: null, maxSessions: null, fixVersions: [] };
}

// Never a lock and never a password prompt: these calls only read.
const git = (dir, args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } });
  return r.status === 0 ? String(r.stdout || '').trim() : null;
};

/** Whether a repository is md-manager, the one repository whose shared files the md-manager rules know: it holds the package as a submodule. */
export function isMdManager(main) {
  try {
    return /^\s*path\s*=\s*md-manager-mcp-server\s*$/m.test(fs.readFileSync(path.join(main, '.gitmodules'), 'utf8'));
  } catch {
    return false;
  }
}

/** The kind of a space in its repository: the profile's, or else what the repository says. */
export const kindIn = (profile, main) => profile.kind ?? (isMdManager(main) ? 'md-manager' : 'plain');

/**
 * The branch that a repository's work starts from and goes back to: { branch, remote }. `remote`: origin has it, so
 * origin/<branch> is the newest state. In order: what origin calls its HEAD, main or master on origin, main or master
 * here, and else the branch of the main checkout.
 */
export function defaultBranch(main) {
  const has = (ref) => git(main, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) !== null;
  const head = (git(main, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']) || '').replace(/^origin\//, '');
  for (const b of [head, 'main', 'master']) if (b && has(`refs/remotes/origin/${b}`)) return { branch: b, remote: true };
  for (const b of ['main', 'master']) if (has(`refs/heads/${b}`)) return { branch: b, remote: false };
  return { branch: git(main, ['symbolic-ref', '--quiet', '--short', 'HEAD']) || 'main', remote: false };
}

/** A branch-safe slug of a ticket's title: [a-z0-9-], 1 to 40 characters ("fix" when nothing is left). */
export function slugOf(text) {
  const s = String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return s || 'fix';
}

/**
 * A ticket's primary Jira key: its first Jira link, else the first Jira key its title names. The title of a Acme
 * ticket starts with its keys ("ABC-1001 / XYZ-2002: ..."), and the intake backfills them as links.
 */
export function primaryJiraKey(row) {
  const links = row && row.refs && Array.isArray(row.refs.jira) ? row.refs.jira : [];
  const first = links.find((l) => l && JIRA_KEY_RE.test(String(l.key || '')));
  if (first) return first.key;
  const m = JIRA_KEY_IN_TEXT.exec(String((row && row.title) || ''));
  return m ? m[1] : null;
}

/** Every Jira key a ticket row names, each once: its valid Jira links in order, then the keys its title starts with. */
export function jiraKeysOf(row) {
  const links = row && row.refs && Array.isArray(row.refs.jira) ? row.refs.jira : [];
  const fromLinks = links.map((l) => String((l && l.key) || '')).filter((k) => JIRA_KEY_RE.test(k));
  const head = /^(?:\s*[A-Z][A-Z0-9]{1,15}-[0-9]{1,9}\b\s*[/,&]?)+/.exec(String((row && row.title) || ''));
  const fromTitle = head ? head[0].match(/[A-Z][A-Z0-9]{1,15}-[0-9]{1,9}/g) : [];
  return [...new Set([...fromLinks, ...fromTitle])];
}

/**
 * The Jira key a study worktree names (TCK-1907): its branch study/<KEY>-<slug>, else its folder
 * <main folder>-<KEY> beside the main checkout. null for any other worktree.
 */
export function worktreeJiraKey(wt, main) {
  const b = /^study\/([A-Z][A-Z0-9]{1,15}-[0-9]{1,9})(?:-|$)/.exec(String((wt && wt.branch) || ''));
  if (b) return b[1];
  const name = path.basename(String((wt && wt.path) || ''));
  const prefix = `${path.basename(main)}-`;
  if (!name.startsWith(prefix)) return null;
  const k = name.slice(prefix.length);
  return JIRA_KEY_RE.test(k) ? k : null;
}

/** The ticket a study worktree belongs to: the row whose first Jira key is the worktree's key, else one that names it. */
export function ticketOfJiraWorktree(rows, wt, main) {
  const k = worktreeJiraKey(wt, main);
  if (!k) return null;
  return rows.find((r) => primaryJiraKey(r) === k) || rows.find((r) => jiraKeysOf(r).includes(k)) || null;
}

/** The spaces a board's rows name (the list route gives each row its space_id and its space's name), for resolveSpace. */
export function spacesOfBoard(rows) {
  const seen = new Map();
  for (const r of rows || []) {
    const id = r && r.space_id != null ? r.space_id : null;
    if (r && typeof r.space === 'string' && r.space && !seen.has(id)) seen.set(id, { id, name: r.space, is_default: id === null });
  }
  return [...seen.values()];
}

/** The Fix versions of a ticket's Jira links, each once. */
export function fixVersionsOf(row) {
  const links = row && row.refs && Array.isArray(row.refs.jira) ? row.refs.jira : [];
  return [...new Set(links.flatMap((l) => (l && Array.isArray(l.fix_versions) ? l.fix_versions : [])).filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim()))];
}

/**
 * The base branch for a set of Fix versions: {base} or {error}. Names compare without case or outer spaces. No Fix
 * version, one the table does not hold, or two that name different branches is an error: the Chief asks the owner, whose
 * answer comes back as --base.
 */
export function baseFor(profile, versions, override = null) {
  if (override) return BRANCH_RE.test(override) && !override.includes('..') ? { base: override } : { error: `--base ${override} is not a branch name` };
  if (!versions.length) return { error: 'the ticket has no Jira Fix version, so its base branch is unknown: answer with --base <branch>' };
  const bases = new Set();
  for (const raw of versions) {
    const v = String(raw).trim();
    const line = profile.fixVersions.find((l) => l.names.some((n) => n.toLowerCase() === v.toLowerCase()));
    if (!line) return { error: `the Fix version "${v}" is not in the table of coord-profiles.json: add it, or answer with --base <branch>` };
    bases.add(line.base);
  }
  if (bases.size > 1) return { error: `the Fix versions ${versions.join(', ')} name different base branches (${[...bases].join(', ')}): answer with --base <branch>` };
  return { base: [...bases][0] };
}

/**
 * Where a ticket's worktree goes, by profile: {path, branch, base} or {error}. md-manager: <main>-tck-<n> on loop/tck-<n>
 * from main. study: <main>-<primary Jira key> on study/<key>-<slug of the title> from the Fix version's base.
 */
export function worktreePlan(profile, main, row, { base = null, fixVersion = null } = {}) {
  const n = String(row.key).slice(4);
  if (profile.kind !== 'study') return { path: path.join(path.dirname(main), `${path.basename(main)}-tck-${n}`), branch: `loop/tck-${n}`, base: 'main' };
  const jira = primaryJiraKey(row);
  if (!jira) return { error: `${row.key} has no Jira key (no Jira link, and none in its title), so its study worktree cannot be named` };
  const b = baseFor(profile, fixVersion ? [fixVersion] : fixVersionsOf(row), base);
  if (b.error) return { error: b.error, code: 'fix-version' };
  // The title without the Jira keys it starts with ("ABC-1 / XYZ-2: text" -> "text").
  const title = String(row.title || '').replace(/^(?:\s*[A-Z][A-Z0-9]{1,15}-[0-9]+\s*[/,&]?)+\s*[:\-]?\s*/, '');
  return { path: path.join(path.dirname(main), `${path.basename(main)}-${jira}`), branch: `study/${jira}-${slugOf(title)}`, base: b.base, jira };
}

/** Whether a board row is in a space: by name (any case), by id, or "default" for the default space; no space: every row. */
export function inSpace(row, space) {
  if (!space) return true;
  const id = row.space_id ?? null;
  // The default space's tickets store NULL; one that names the default space's id is in it too.
  return space.isDefault ? id === null || id === space.id : id === space.id;
}

/**
 * The space a --space value names, resolved against the owner's spaces (GET /api/mcp/backlog/spaces: [{id, name,
 * is_default}]) in the server's order: a name (any case) first, then "default", then an id. The result is {id,
 * isDefault, name}: inSpace matches rows by space_id, which never changes (a space can be renamed, and the default
 * space's rows hold NULL), and profileFor takes the name.
 * {error} when the list could not be read or names no such space.
 */
export function resolveSpace(spaces, ref) {
  if (!Array.isArray(spaces)) return { error: 'the Jot spaces could not be read' };
  const s = String(ref ?? '').trim();
  const out = (sp) => ({ id: sp.id, isDefault: sp.is_default === true, name: sp.name });
  const named = spaces.find((sp) => sp && typeof sp.name === 'string' && sp.name.toLowerCase() === s.toLowerCase());
  if (named) return out(named);
  if (s.toLowerCase() === 'default') {
    const d = spaces.find((sp) => sp && sp.is_default === true);
    return d ? out(d) : { error: 'the owner has no default Jot space' };
  }
  if (/^[0-9]{1,10}$/.test(s)) {
    const byId = spaces.find((sp) => sp && sp.id === Number(s));
    if (byId) return out(byId);
  }
  return { error: `the owner has no Jot space named ${s}` };
}

// ── selftest ─────────────────────────────────────────────────────────────────────────────────────────────────────

async function selftest() {
  let n = 0;
  let bad = 0;
  const eq = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
  };
  const sample = {
    version: 1,
    hosts: { 'WINPC-1': 'Acme' },
    spaces: {
      Noesis: { kind: 'md-manager', repo: '~/workspace/md-manager' },
      Acme: { kind: 'study', repo: 'C:\\repos\\client-app', fixVersions: [{ names: ['APP v14.0', 'APP 12.3'], base: 'dev/14.x.x' }, { names: ['APP v14.1', 'APP 12.4'], base: 'dev/14.x.x' }, { names: ['APP v15.0'], base: 'dev/15.x.x' }] },
    },
  };
  const { profiles } = parseProfiles(sample);
  eq('profiles: the host map (any case) and the spaces; ~ is the home folder; study defaults to 4 sessions', [spaceForHost(profiles, 'winpc-1'), spaceForHost(profiles, 'other'), profileFor(profiles, 'noesis').repo === path.join(os.homedir(), 'workspace/md-manager'), profileFor(profiles, 'Acme').maxSessions, profileFor(profiles, 'Noesis').maxSessions], ['Acme', null, true, 4, null]);
  // The kind: the profile's, an older name of it, or else what the repository says.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coord profile '));
  try {
    const repo = (name, ...cmds) => { const d = path.join(root, name); fs.mkdirSync(d); for (const c of [['init', '-q', '-b', 'trunk'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't'], ['config', 'commit.gpgsign', 'false'], ['commit', '-q', '--allow-empty', '-m', 'one'], ...cmds]) if (git(d, c) === null) throw new Error(`git ${c.join(' ')}`); return d; };
    const trunk = repo('trunk');
    const master = repo('master', ['branch', 'master'], ['branch', 'feature'], ['checkout', '-q', 'feature']);
    const both = repo('both', ['branch', 'main'], ['branch', 'master']);
    eq('default branch: main, then master, then the branch that is checked out; no remote', [both, master, trunk].map(defaultBranch), [{ branch: 'main', remote: false }, { branch: 'master', remote: false }, { branch: 'trunk', remote: false }]);
    const clone = path.join(root, 'clone'); git(root, ['clone', '-q', trunk, clone]);
    eq('default branch: what origin calls its HEAD', defaultBranch(clone), { branch: 'trunk', remote: true });
    const named = repo('named', ['branch', 'master'], ['remote', 'add', 'origin', both], ['fetch', '-q', 'origin']); git(named, ['remote', 'set-head', 'origin', '-d']);
    eq('default branch: main on origin comes before master here', defaultBranch(named), { branch: 'main', remote: true });
    // A name with a slash stays whole, and a HEAD of origin whose branch is gone is not taken.
    const slash = repo('slash', ['branch', '-m', 'trunk', 'release/2.x']); const slashClone = path.join(root, 'slash clone'); git(root, ['clone', '-q', slash, slashClone]);
    eq('default branch: a name with a slash', [defaultBranch(slashClone), defaultBranch(slash)], [{ branch: 'release/2.x', remote: true }, { branch: 'release/2.x', remote: false }]);
    git(named, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/gone']);
    eq('default branch: a HEAD of origin that names a deleted branch is left out', defaultBranch(named), { branch: 'main', remote: true });
    eq('default branch: a folder that is no repository gives main', defaultBranch(root), { branch: 'main', remote: false });
    const none = profileFor(profiles, 'Elsewhere');
    eq('kind: a repository without a profile is plain', [kindIn(none, trunk), kindIn(none, root)], ['plain', 'plain']);
    fs.writeFileSync(path.join(trunk, '.gitmodules'), '[submodule "other"]\n\tpath = my-md-manager-mcp-server\n');
    eq('kind: another submodule changes nothing', kindIn(none, trunk), 'plain');
    fs.writeFileSync(path.join(trunk, '.gitmodules'), '[submodule "md-manager-mcp-server"]\n\tpath = md-manager-mcp-server\n\turl = ../mcp\n');
    eq('kind: the repository that holds the package is md-manager, unless its profile says something else', [kindIn(none, trunk), kindIn({ kind: 'plain' }, trunk), kindIn({ kind: 'study' }, trunk)], ['md-manager', 'plain', 'study']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  const older = parseProfiles({ version: 1, hosts: {}, spaces: { Client: { kind: 'bt-older-name', repo: '/w/x' }, Own: { repo: '/w/y' } } }).profiles;
  eq('kind: the older name of a study space is study, with its 4 sessions; no kind stays open', [older.spaces.Client.kind, older.spaces.Client.maxSessions, older.spaces.Own.kind, older.spaces.Own.maxSessions], ['study', 4, null, null]);
  eq('kind: any other word is refused', ['bart', 'BT-x', '', 7, 'constructor'].map((kind) => Boolean(parseProfiles({ version: 1, hosts: {}, spaces: { X: { kind } } }).error)), [true, true, true, true, true]);
  eq('profiles: a space not in the file has no kind of its own', profileFor(profiles, 'Elsewhere'), { name: 'Elsewhere', kind: null, repo: null, maxSessions: null, fixVersions: [] });
  eq('profiles: a bad file is refused with the field that is wrong', [
    parseProfiles([]).error, parseProfiles({ x: 1 }).error, parseProfiles({ spaces: { A: { kind: 'jira' } } }).error, parseProfiles({ spaces: { A: { maxSessions: 0 } } }).error,
    parseProfiles({ spaces: { A: { fixVersions: [{ names: [], base: 'dev' }] } } }).error, parseProfiles({ spaces: { A: { fixVersions: [{ names: ['v'], base: '../x' }] } } }).error, parseProfiles({ hosts: { h: '' } }).error,
    // A table base that git would read as an option (no "..", so only the branch pattern refuses it).
    parseProfiles({ spaces: { A: { fixVersions: [{ names: ['v'], base: '-x' }] } } }).error, parseProfiles({ spaces: { A: { fixVersions: [{ names: ['v'], base: '--upload-pack=x' }] } } }).error,
  ].map((e) => Boolean(e)), [true, true, true, true, true, true, true, true, true]);
  eq('base: a table name is compared without its outer spaces and in any case', baseFor(profileFor(parseProfiles({ spaces: { L: { kind: 'study', fixVersions: [{ names: ['  APP 9.9 '], base: 'dev/9.x' }] } } }).profiles, 'L'), ['app 9.9']).base, 'dev/9.x');
  const loft = profileFor(profiles, 'Acme');
  eq('base: one line holds the old and the new name; any case; spaces around', [baseFor(loft, ['APP v14.1']).base, baseFor(loft, ['app 12.4']).base, baseFor(loft, [' APP 12.3 ']).base, baseFor(loft, ['APP v14.0', 'APP 12.4']).base], ['dev/14.x.x', 'dev/14.x.x', 'dev/14.x.x', 'dev/14.x.x']);
  eq('base: an unknown version, none, or two that disagree is an error for the owner; --base answers it', [Boolean(baseFor(loft, ['APP v16']).error), Boolean(baseFor(loft, []).error), Boolean(baseFor(loft, ['APP v14.1', 'APP v15.0']).error), baseFor(loft, ['APP v16'], 'dev/16.x.x').base, Boolean(baseFor(loft, [], 'a..b').error), Boolean(baseFor(loft, [], '-x').error)], [true, true, true, 'dev/16.x.x', true, true]);
  eq('slug: lower case, dashes, at most 40, never empty', [slugOf('Order Station fails to print & loops!'), slugOf('Ünïcödé — ok'), slugOf('x'.repeat(60)).length, slugOf('!!!'), slugOf('a'.repeat(39) + ' b')], ['order-station-fails-to-print-loops', 'unicode-ok', 40, 'fix', 'a'.repeat(39)]);
  const hostile = '$(rm -rf /); `calc` & del *.* | "quoted" ; %PATH% \n next';
  eq('slug: a hostile summary becomes plain [a-z0-9-]', /^[a-z0-9-]{1,40}$/.test(slugOf(hostile)), true);
  const row = { key: 'TCK-2037', title: 'ABC-1001 / XYZ-2002: Ordering stops and returns to the entry form after each order', refs: { jira: [{ key: 'ABC-1001', fix_versions: ['APP v14.1'] }, { key: 'XYZ-2002', fix_versions: ['APP 12.4'] }] } };
  const main = path.join(path.sep, 'w', 'client-app');
  eq('plan (study): <repo>-<first Jira link>, study/<key>-<slug of the title without its keys>, base from the Fix versions', worktreePlan(loft, main, row), { path: path.join(path.sep, 'w', 'client-app-ABC-1001'), branch: 'study/ABC-1001-ordering-stops-and-returns-to-the-entry', base: 'dev/14.x.x', jira: 'ABC-1001' });
  eq('plan (study): with no Jira link, the first key in the title; --fix-version and --base answer the table', [worktreePlan(loft, main, { key: 'TCK-9', title: 'ABC-8061 / ABC-8062: x' }, { fixVersion: 'APP 12.4' }).branch, worktreePlan(loft, main, { key: 'TCK-9', title: 'ABC-8061: x', refs: { jira: [{ key: 'ABC-8061', fix_versions: ['APP v99'] }] } }, { base: 'dev/x' }).base], ['study/ABC-8061-x', 'dev/x']);
  eq('plan (study): no Jira key at all, or an unknown Fix version, is an error (the Chief\'s card)', [worktreePlan(loft, main, { key: 'TCK-9', title: 'no key here' }).error ? 'no-key' : 'x', worktreePlan(loft, main, { key: 'TCK-9', title: 'ABC-1: y', refs: { jira: [{ key: 'ABC-1', fix_versions: ['APP v99'] }] } }).code], ['no-key', 'fix-version']);
  eq('plan (study): a hostile title never reaches the folder or the branch', (() => { const p = worktreePlan(loft, main, { key: 'TCK-9', title: `ABC-7: ${hostile}`, refs: { jira: [{ key: 'ABC-7', fix_versions: ['APP v14.1'] }] } }); return [p.path, /^study\/ABC-7-[a-z0-9-]{1,40}$/.test(p.branch)]; })(), [path.join(path.sep, 'w', 'client-app-ABC-7'), true]);
  eq('plan (md-manager): today\'s worktree, branch and base', worktreePlan(profileFor(profiles, 'Noesis'), path.join(path.sep, 'w', 'md-manager'), { key: 'TCK-1907' }), { path: path.join(path.sep, 'w', 'md-manager-tck-1907'), branch: 'loop/tck-1907', base: 'main' });
  eq('primary key: a bad link is skipped; the first link wins over the title; the title is the fallback', [primaryJiraKey({ refs: { jira: [{ key: 'nope' }, { key: 'PLAN-12' }] } }), primaryJiraKey({ title: 'ABC-1: x', refs: { jira: [{ key: 'XYZ-9' }] } }), primaryJiraKey({ title: 'PLAN-3167 HLE' }), primaryJiraKey({ title: 'none' }), primaryJiraKey({ refs: { jira: [{ key: 'AB-0' }] } })], ['PLAN-12', 'XYZ-9', 'PLAN-3167', null, 'AB-0']);
  const spaces = [{ id: 1, name: 'Noesis', is_default: true }, { id: 3, name: 'Acme', is_default: false }, { id: 9, name: '3', is_default: false }];
  eq('resolve: a name in any case, "default", an id; a space named like an id wins, as on the server', [resolveSpace(spaces, ' acme '), resolveSpace(spaces, 'Default'), resolveSpace(spaces, '1'), resolveSpace(spaces, '3'), resolveSpace(spaces, '9')], [{ id: 3, isDefault: false, name: 'Acme' }, { id: 1, isDefault: true, name: 'Noesis' }, { id: 1, isDefault: true, name: 'Noesis' }, { id: 9, isDefault: false, name: '3' }, { id: 9, isDefault: false, name: '3' }]);
  // The server finds a space named "Default" by its name, like any name: "default" means the default space only when no
  // space has that name.
  eq('resolve: a space named "Default" that is not the default space wins over "default"', resolveSpace([{ id: 1, name: 'Noesis', is_default: true }, { id: 5, name: 'Default', is_default: false }], 'default'), { id: 5, isDefault: false, name: 'Default' });
  eq('resolve: an unknown name or id, or a list that could not be read, is an error', [Boolean(resolveSpace(spaces, 'Nowhere').error), Boolean(resolveSpace(spaces, '77').error), Boolean(resolveSpace(null, 'Acme').error), Boolean(resolveSpace([{ id: 3, name: 'L', is_default: false }], 'default').error)], [true, true, true, true]);
  const loftS = resolveSpace(spaces, 'Acme');
  const defS = resolveSpace(spaces, 'default');
  eq('in space: rows carry only space_id; the default space holds NULL and its own id; no space: every row', [inSpace({ space_id: 3 }, loftS), inSpace({ space_id: null }, loftS), inSpace({ space_id: null }, defS), inSpace({}, defS), inSpace({ space_id: 1 }, defS), inSpace({ space_id: 3 }, defS), inSpace({ space_id: 7 }, null)], [true, false, true, true, true, false, true]);
  eq('jira keys: the links first, then the keys the title starts with, each once; a bad link and a key in the middle of a title are not keys', [jiraKeysOf({ title: 'XYZ-9 / ABC-1: fixes ABC-77', refs: { jira: [{ key: 'ABC-1' }, { key: 'nope' }, { key: 'PLAN-4' }] } }), jiraKeysOf({ title: 'no key here ABC-2' }), jiraKeysOf({})], [['ABC-1', 'PLAN-4', 'XYZ-9'], [], []]);
  const bm = path.join(path.sep, 'w', 'client-app');
  eq('worktree key: a study branch, else a folder <main folder>-<KEY> beside the main checkout; nothing else', [worktreeJiraKey({ branch: 'study/ABC-555-x', path: '/w/elsewhere' }, bm), worktreeJiraKey({ branch: 'study/ABC-9', path: '/w/x' }, bm), worktreeJiraKey({ branch: 'wip', path: path.join(path.sep, 'w', 'client-app-XYZ-9') }, bm), worktreeJiraKey({ branch: 'loop/tck-5', path: path.join(path.sep, 'w', 'client-app-tck-5') }, bm), worktreeJiraKey({ branch: 'study/notakey', path: path.join(path.sep, 'w', 'other-ABC-1') }, bm), worktreeJiraKey({ branch: 'studyX/ABC-1-x', path: '/w/y' }, bm), worktreeJiraKey({ branch: 'old-study/ABC-1-x', path: '/w/y' }, bm), worktreeJiraKey({ branch: 'x', path: path.join(path.sep, 'w', 'xy-ABC-1') }, path.join(path.sep, 'w', 'bt'))], ['ABC-555', 'ABC-9', 'XYZ-9', null, null, null, null, null]);
  const jrows = [{ key: 'TCK-1', title: 'XYZ-9 / ABC-5: x', refs: null }, { key: 'TCK-2', title: 'ABC-5: y', refs: { jira: [{ key: 'ABC-5' }] } }, { key: 'TCK-3', title: 'Fix the ABC-77 crash', refs: null }];
  eq('worktree ticket: the row whose first Jira key it is wins over a row that only names it; none for an unknown key', [ticketOfJiraWorktree(jrows, { branch: 'study/ABC-5-y', path: '/w/a' }, bm).key, ticketOfJiraWorktree(jrows, { branch: 'study/XYZ-9-x', path: '/w/a' }, bm).key, ticketOfJiraWorktree(jrows, { branch: 'study/ABC-6-z', path: '/w/a' }, bm), ticketOfJiraWorktree(jrows, { branch: 'main', path: '/w/a' }, bm), ticketOfJiraWorktree(jrows, { branch: 'study/ABC-77-crash', path: '/w/a' }, bm).key], ['TCK-2', 'TCK-1', null, null, 'TCK-3']);
  eq('board spaces: each named space once, the NULL space as the default; rows without a name add none', spacesOfBoard([{ space: 'Noesis', space_id: null }, { space: 'Acme', space_id: 3 }, { space: 'Acme', space_id: 3 }, { space_id: 7 }, null]), [{ id: null, name: 'Noesis', is_default: true }, { id: 3, name: 'Acme', is_default: false }]);
  eq('md-manager-only rules: shared files, phases, schema, npm, MCP dist, test-db, ports, package-lock', MD_MANAGER_ONLY_KINDS, ['C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C11', 'C12']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-profile-'));
  try {
    fs.writeFileSync(path.join(dir, 'p.json'), JSON.stringify(sample));
    fs.writeFileSync(path.join(dir, 'bad.json'), '{');
    eq('load: the file, a missing file (no profiles), a broken file (an error)', [spaceForHost(loadProfiles(path.join(dir, 'p.json')).profiles, 'WINPC-1'), Object.keys(loadProfiles(path.join(dir, 'none.json')).profiles.spaces).length, Boolean(loadProfiles(path.join(dir, 'bad.json')).error)], ['Acme', 0, true]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(bad ? `${bad} of ${n} FAILED` : `${n}/${n} passed`);
  return bad ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--selftest') process.exit(await selftest());
  console.error('usage: coord-profile.mjs --selftest');
  process.exit(2);
}
