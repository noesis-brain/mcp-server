/**
 * The tool setup_status (TCK-2154): what the user has set up in Noesis, and what is still missing. The
 * skill /noesis-init reads it to find its next step. The answer never holds a token, a key or a text of
 * a note.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { NoesisApiError, type NoesisClient, type SetupStatus } from '../api/NoesisClient.js';
import { isOlder, newestVersion, packageVersion } from '../version.js';

const DESCRIPTION =
  'Show what this user has set up in Noesis and what is still missing: the API token (name and days left), ' +
  'the Claude and Gemini API keys (ready, problem, missing or unknown; never the keys), and the first round of ' +
  'learning with a note (first note, first mark, first update by Claude Code). It also says whether a newer version ' +
  'of this MCP package is on npm. The skill /noesis-init uses it to ' +
  'find its next step. Read only.';

const KEY_WORDS: Record<string, string> = {
  ready: 'ready',
  problem: 'problem (a key is saved, but it cannot answer: no credit, no quota, or not valid any more)',
  missing: 'missing',
  unknown: 'unknown (the server could not read the keys)',
};
const day = (iso: string) => (Number.isNaN(Date.parse(iso)) ? iso : new Date(iso).toISOString().slice(0, 10));
const done = (v: boolean) => (v ? 'done' : 'not yet');

export function formatSetupStatus(s: SetupStatus): string {
  return [
    `Token: "${s.token.name}", created ${day(s.token.createdAt)}, ends ${day(s.token.expiresAt)} (${s.token.daysLeft} days left)`,
    `Claude API key: ${KEY_WORDS[s.aiKeys.claude] ?? s.aiKeys.claude}`,
    `Gemini API key: ${KEY_WORDS[s.aiKeys.gemini] ?? s.aiKeys.gemini}`,
    `First note: ${done(s.firstLoop.note)}`,
    `First mark: ${done(s.firstLoop.mark)}`,
    `First update by Claude Code: ${done(s.firstLoop.update)}`,
  ].join('\n');
}

/** What runs here and what npm has. The skill /noesis-init reads the words "update available". */
export function formatPackage(running: string | null, newest: string | null): string {
  const name = `MCP package: ${running ?? 'an unknown version'} is running`;
  if (!running || !newest) return `${name}; the newest version is unknown`;
  return isOlder(running, newest) ? `${name}; update available: ${newest}` : `${name}; it is the newest one`;
}

const REFUSED: Record<string, string> = { API_TOKEN_EXPIRED: 'it has expired', API_TOKEN_REVOKED: 'it was revoked', API_TOKEN_INVALID: 'Noesis does not know it' };

export function registerSetupStatusTool(server: McpServer, client: NoesisClient): void {
  server.tool('setup_status', DESCRIPTION, {}, async () => {
    try {
      const [status, newest] = await Promise.all([client.getSetupStatus(), newestVersion()]);
      return { content: [{ type: 'text' as const, text: `${formatSetupStatus(status)}\n${formatPackage(packageVersion(), newest)}` }] };
    } catch (err) {
      const status = err instanceof NoesisApiError ? err.status : null;
      const text =
        status === 401 ? `The Noesis API token was refused: ${REFUSED[(err as NoesisApiError).code ?? ''] ?? 'Noesis does not accept it'}. Type /noesis-init to connect again.`
        : status === 404 ? 'This Noesis server does not have the setup status yet.'
        : `The setup status could not be read: ${err instanceof Error ? err.message : String(err)}`;
      return { content: [{ type: 'text' as const, text }], isError: true };
    }
  });
}
