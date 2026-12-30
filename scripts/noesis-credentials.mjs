// TCK-2154: which Noesis address and API token a script uses. The rules for the saved token are those
// of src/credentials.ts (a .mjs script cannot import src/), and test/credentials.test.ts runs both.
//
// The order:
//   1. the variables NOESIS_API_TOKEN and NOESIS_API_URL;
//   2. the variables of the `noesis` MCP server in ~/.claude.json;
//   3. for the token only: the file that `noesis-mcp login` writes, ~/.noesis-agent/credentials.json.
// Without an address it is https://noesisbrain.com. The token is never printed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_API_URL = 'https://noesisbrain.com';
const TOKEN_RE = /^noe_[0-9a-f]{40}$/;

export function credentialsPath(env = process.env) {
  return path.join(env.NOESIS_AGENT_RUN_DIR || path.join(os.homedir(), '.noesis-agent'), 'credentials.json');
}

/** The token that `noesis-mcp login` saved for this address, or null. */
export function savedToken(url, env = process.env) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const { tokens } = JSON.parse(fs.readFileSync(credentialsPath(env), 'utf8'));
    const entry = Object.hasOwn(tokens, u.origin) ? tokens[u.origin] : null;
    return entry && typeof entry.token === 'string' && TOKEN_RE.test(entry.token) ? entry.token : null;
  } catch {
    return null;
  }
}

/** The variables of the `noesis` MCP server in one settings file of Claude Code. */
function serverEnv(file) {
  try {
    const e = JSON.parse(fs.readFileSync(file, 'utf8'))?.mcpServers?.noesis?.env;
    return e && typeof e === 'object' ? e : {};
  } catch {
    return {};
  }
}

/** { token, baseUrl }, or null when this computer has no token. */
export function resolveConfig(env = process.env) {
  const entry = serverEnv(path.join(os.homedir(), '.claude.json'));
  let token = env.NOESIS_API_TOKEN || entry.NOESIS_API_TOKEN || '';
  const baseUrl = (env.NOESIS_API_URL || entry.NOESIS_API_URL || DEFAULT_API_URL).replace(/\/+$/, '');
  token = token || savedToken(baseUrl, env) || '';
  return token ? { token, baseUrl } : null;
}

/** The older settings file ~/.claude/.mcp.json, which only the sync script ever read: a complete pair, or null. */
export function olderConfig() {
  const e = serverEnv(path.join(os.homedir(), '.claude', '.mcp.json'));
  return e.NOESIS_API_TOKEN && e.NOESIS_API_URL ? { token: e.NOESIS_API_TOKEN, baseUrl: e.NOESIS_API_URL.replace(/\/+$/, '') } : null;
}
