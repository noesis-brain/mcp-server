/**
 * The Noesis API token that `noesis-mcp login` saved on this computer (TCK-2154).
 *
 * The token is in `~/.noesis-agent/credentials.json`, one entry per Noesis address, readable only by
 * the user. It is a file of its own, and not a variable in Claude Code's settings, for two reasons:
 *  - the command that registers the MCP server then holds no secret, so Claude Code can show it in
 *    its permission prompt and in the chat;
 *  - a running MCP server sees a new token at its next call, so a later sign-in needs no restart.
 *
 * Every reader uses the variable NOESIS_API_TOKEN first, and this file only when there is none.
 * Two copies of the reading rules exist for the scripts, which cannot import src/:
 * scripts/noesis-credentials.mjs, and the ticket hook, which setup copies alone into ~/.claude/hooks/.
 * test/credentials.test.ts runs all three on the same inputs.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { agentRunDir } from './agent/identity.js';

type Env = Record<string, string | undefined>;

export const DEFAULT_API_URL = 'https://noesisbrain.com';

export interface SavedToken {
  token: string;
  /** The name in Settings -> API Tokens. */
  name?: string;
  /** ISO time. */
  expiresAt?: string;
  /** ISO time. */
  savedAt?: string;
}

/** A Noesis API token, as the server makes it: utils/apiToken.ts there. */
const TOKEN_RE = /^noe_[0-9a-f]{40}$/;
export const isApiToken = (v: unknown): v is string => typeof v === 'string' && TOKEN_RE.test(v);

export function credentialsPath(env: Env = process.env): string {
  return join(agentRunDir(env), 'credentials.json');
}

/** The key of an entry: scheme, host and port of the Noesis address, so a path or a last "/" does not matter. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  } catch {
    return null;
  }
}

function readTokens(env: Env): Record<string, SavedToken> {
  try {
    const file = JSON.parse(readFileSync(credentialsPath(env), 'utf8'));
    const tokens = file && typeof file === 'object' ? file.tokens : null;
    return tokens && typeof tokens === 'object' && !Array.isArray(tokens) ? tokens : {};
  } catch {
    return {};
  }
}

/** The saved token for this Noesis address, or null. A damaged file reads as "no token". */
export function readSavedToken(url: string, env: Env = process.env): SavedToken | null {
  const origin = originOf(url);
  if (!origin) return null;
  const tokens = readTokens(env);
  const entry = Object.hasOwn(tokens, origin) ? tokens[origin] : null;
  return entry && isApiToken(entry.token) ? entry : null;
}

/** Every token this computer can send, the variable and the saved ones: what must never leave in a message or a file. */
export function ownTokens(env: Env = process.env): string[] {
  const saved = Object.values(readTokens(env)).map((e) => e?.token).filter(isApiToken);
  return [...new Set([...(env.NOESIS_API_TOKEN ? [env.NOESIS_API_TOKEN] : []), ...saved])];
}

/**
 * Saves the token for this address and keeps the entries of other addresses. The new file is
 * complete before it takes the place of the old one, so a reader never sees half a file.
 */
export function saveToken(url: string, entry: SavedToken, env: Env = process.env): string {
  const origin = originOf(url);
  if (!origin) throw new Error(`${url} is not a web address`);
  if (!isApiToken(entry.token)) throw new Error('the answer of the server holds no valid API token');
  const file = credentialsPath(env);
  mkdirSync(agentRunDir(env), { recursive: true, mode: 0o700 });
  const next = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(next, `${JSON.stringify({ version: 1, tokens: { ...readTokens(env), [origin]: entry } }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(next, file);
  } finally {
    rmSync(next, { force: true });
  }
  return file;
}

export interface TokenSource {
  kind: 'env' | 'file';
  /** The token to send now. For the file, a new token is read as soon as the file changes. */
  current: () => string | null;
}

/** Where a running program takes its token from; null when there is none at all. */
export function tokenSource(url: string, env: Env = process.env): TokenSource | null {
  const own = env.NOESIS_API_TOKEN;
  if (own) return { kind: 'env', current: () => own };
  if (!readSavedToken(url, env)) return null;
  const file = credentialsPath(env);
  let seen = '';
  let token: string | null = null;
  return {
    kind: 'file',
    current: () => {
      let stamp = '';
      try {
        // The inode changes with every save, because a save renames a new file into place. So two
        // saves within the clock's resolution are two different stamps.
        const s = statSync(file, { bigint: true });
        stamp = `${s.ino}:${s.mtimeNs}:${s.size}`;
      } catch {
        /* the file is gone: no token */
      }
      if (stamp !== seen || !stamp) {
        token = readSavedToken(url, env)?.token ?? null;
        seen = stamp;
      }
      return token;
    },
  };
}

/**
 * The Noesis address and the token of the MCP server, or what is missing. A token in the variable needs
 * its address beside it, as before: a token of a test server must not go to noesisbrain.com.
 */
export function serverConfig(env: Env = process.env): { apiBaseUrl: string; token: TokenSource } | { missing: 'address' | 'token' } {
  if (env.NOESIS_API_TOKEN && !env.NOESIS_API_URL) return { missing: 'address' };
  const apiBaseUrl = env.NOESIS_API_URL || DEFAULT_API_URL;
  const token = tokenSource(apiBaseUrl, env);
  return token ? { apiBaseUrl, token } : { missing: 'token' };
}
