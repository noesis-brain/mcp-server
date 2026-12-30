/**
 * `noesis-mcp login --check` — what is installed, and whether the token works (TCK-2154).
 *
 * The skill /noesis-init reads this JSON when Claude Code has no Noesis tools yet. It says which
 * `noesis` entry Claude Code uses, and only the NAMES of the entry's variables. It never holds a token,
 * and the command changes nothing.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { checkToken } from '../agent/tokenState.js';
import { originOf, readSavedToken } from '../credentials.js';
import { noesisOrigin } from './login.js';
import { packageVersion } from '../version.js';

type Env = Record<string, string | undefined>;
type Scope = 'local' | 'project' | 'user';

export interface LoginCheck {
  node: { version: string; ok: boolean };
  package: string;
  claudeCode: {
    /** The entry that Claude Code uses for the server `noesis`; null when there is none. `url` is null when its address cannot be read. */
    entry: { scope: Scope; ownToken: boolean; url: string | null; variables: string[] } | null;
    /** Other entries with the same name, which Claude Code does not use. */
    hidden: Scope[];
  };
  /** The Noesis address that was asked; null when there is none for this token, and then nothing was asked. */
  address: string | null;
  token: {
    from: 'entry' | 'environment' | 'saved' | null;
    state: 'ok' | 'expired' | 'revoked' | 'invalid' | 'missing' | 'unreachable';
    name?: string;
    daysLeft?: number;
  };
  /** The answer of GET /api/mcp/setup-status; null when there is no valid token or the server does not know it. */
  status: unknown;
}

const MIN_NODE = 18;

function readJson(file: string): Record<string, any> {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8'));
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/**
 * Claude Code replaces ${NAME} and ${NAME:-default} in an entry's variables. For a name that is not set
 * it starts the server with the text ${NAME} itself, so that text is the value here too.
 */
const expand = (value: unknown, env: Env): string =>
  typeof value === 'string' ? value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (all, name, fallback) => env[name] ?? fallback ?? all) : '';

/** This folder and every folder above it, the nearest first. */
function foldersUp(from: string): string[] {
  const out = [resolve(from)];
  while (dirname(out[out.length - 1]) !== out[out.length - 1]) out.push(dirname(out[out.length - 1]));
  return out;
}

/**
 * The project of a folder. `main` is its name in the settings of Claude Code: the root of its git
 * repository, for a linked worktree the root of the MAIN repository, and without git the folder itself.
 * `checkout` is the root of the files here: for a linked worktree the worktree itself.
 */
function projectRoot(folders: string[]): { main: string; checkout: string } {
  for (const folder of folders) {
    let gitFile: string;
    try {
      gitFile = readFileSync(join(folder, '.git'), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EISDIR') return { main: folder, checkout: folder }; // a normal repository
      continue;
    }
    // The file names the git folder. The one of a linked worktree has a file `commondir`, which names the
    // git folder of the main repository. The one of a submodule has none: a submodule is its own project.
    try {
      const gitFolder = resolve(folder, gitFile.replace(/^gitdir:/, '').trim());
      const common = resolve(gitFolder, readFileSync(join(gitFolder, 'commondir'), 'utf8').trim());
      return { main: basename(common) === '.git' ? dirname(common) : common, checkout: folder }; // no `.git`: a bare repository
    } catch {
      return { main: folder, checkout: folder };
    }
  }
  return { main: folders[0], checkout: folders[0] };
}

/**
 * One folder can have several spellings: on Windows with "/" or "\\" and with other letter cases, and
 * everywhere with an accent as its own character.
 */
const sameFolder = (a: string, b: string): boolean => {
  const plain = (p: string) => (process.platform === 'win32' ? p.replace(/\\/g, '/').toLowerCase() : p).normalize('NFC');
  return plain(a) === plain(b);
};

/**
 * A server of .mcp.json starts only after the user approved it. A refusal counts from every file. An
 * approval counts from the user's own settings, and from the project's files only when the user trusts
 * the project: a cloned repository cannot approve its own servers.
 */
function projectServerApproved(userSettings: Record<string, any>, projectSettings: Array<Record<string, any>>, trusted: boolean): boolean {
  const named = (s: Record<string, any>, key: string) => Array.isArray(s[key]) && s[key].includes('noesis');
  if ([userSettings, ...projectSettings].some((s) => named(s, 'disabledMcpjsonServers'))) return false;
  return [userSettings, ...(trusted ? projectSettings : [])].some((s) => s.enableAllProjectMcpServers === true || named(s, 'enabledMcpjsonServers'));
}

/**
 * The `noesis` entries for this folder: the one that Claude Code uses, and the others. The order is
 * local, project, user, and the whole entry of the first one counts. The rules were compared with the
 * answers of `claude mcp get noesis` (Claude Code 2.1.354).
 */
function entries(cwd: string, env: Env): { used: Entry | null; hidden: Scope[] } {
  const config = env.CLAUDE_CONFIG_DIR || homedir();
  const settings = readJson(join(config, '.claude.json'));
  const folders = foldersUp(cwd);
  const { main, checkout } = projectRoot(folders);
  // Every spelling of the folder counts: Claude Code can keep the trust under one and the servers under another.
  const settingsOf = (root: string) => Object.entries<any>(settings.projects ?? {}).filter(([folder, v]) => v && sameFolder(folder, root)).map(([, v]) => v);
  const project = settingsOf(main);
  const userSettings = readJson(join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'));
  const projectFiles = [...new Set([folders[0], checkout, main])].flatMap((f) => ['settings.local.json', 'settings.json'].map((name) => readJson(join(f, '.claude', name))));
  const trusted = [main, checkout].flatMap(settingsOf).some((s) => s.hasTrustDialogAccepted === true);
  const approved = projectServerApproved(userSettings, [...project, ...projectFiles], trusted);

  const found = [
    { scope: 'local' as const, server: project.map((s) => s.mcpServers?.noesis).find(Boolean), usable: true },
    { scope: 'project' as const, server: folders.map((f) => readJson(join(f, '.mcp.json')).mcpServers?.noesis).find(Boolean), usable: approved },
    { scope: 'user' as const, server: settings.mcpServers?.noesis, usable: true },
  ].filter((e) => e.server && typeof e.server === 'object');
  const used = found.find((e) => e.usable) ?? null;
  return {
    used: used && { scope: used.scope, variables: used.server.env && typeof used.server.env === 'object' ? used.server.env : {} },
    hidden: found.filter((e) => e !== used).map((e) => e.scope),
  };
}
interface Entry {
  scope: Scope;
  variables: Record<string, unknown>;
}

export async function checkSetup(options: { url: string }, deps: { env?: Env; cwd?: string; nodeVersion?: string } = {}): Promise<LoginCheck> {
  const env = deps.env ?? process.env;
  const nodeVersion = deps.nodeVersion ?? process.versions.node;
  const { used, hidden } = entries(deps.cwd ?? process.cwd(), env);

  // What the MCP server gets: the variables of the entry over those of the environment (src/credentials.ts, serverConfig).
  const entryToken = used ? expand(used.variables.NOESIS_API_TOKEN, env) : '';
  const ownToken = entryToken || env.NOESIS_API_TOKEN || '';
  const entryUrl = used ? expand(used.variables.NOESIS_API_URL, env) : '';
  const serverUrl = entryUrl || ((used || ownToken) && env.NOESIS_API_URL) || '';
  // A token of the user's own needs its address beside it. It never goes to another address, such as noesisbrain.com.
  const address = serverUrl ? originOf(serverUrl) : ownToken ? null : noesisOrigin(options.url);

  const saved = !ownToken && address ? readSavedToken(address, env) : null;
  const token = ownToken || saved?.token || '';
  const from = entryToken ? 'entry' : ownToken ? 'environment' : saved ? 'saved' : null;
  const result: LoginCheck = {
    node: { version: nodeVersion, ok: Number(nodeVersion.split('.')[0]) >= MIN_NODE },
    package: packageVersion() ?? 'unknown',
    claudeCode: {
      entry: used ? { scope: used.scope, ownToken: !!entryToken, url: address, variables: Object.keys(used.variables).sort() } : null,
      hidden,
    },
    address,
    // The server refuses to start with a token of the user's own that has no address, so such a token is not valid.
    token: { from, state: !token ? 'missing' : address ? 'unreachable' : 'invalid' },
    status: null,
  };
  if (!token || !address) return result;

  const timed: typeof fetch = (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000) });
  const check = await checkToken(address, token, timed);
  if (check.kind === 'refused') result.token.state = check.refusal.kind;
  if (check.kind === 'ok') {
    result.token = { from, state: 'ok', name: check.name, daysLeft: check.daysLeft };
    const res = await timed(`${address}/api/mcp/setup-status`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    if (res?.ok) result.status = await res.json().catch(() => null);
  }
  return result;
}
