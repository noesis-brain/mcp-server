/**
 * The version of this package, and the newest one on npm (TCK-2161). A running MCP server can be older than npm: Claude Code
 * starts it once, and it stays until the restart. The server says its version to Noesis at its start, and `setup_status`
 * compares it with npm.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const NPM_URL = 'https://registry.npmjs.org/@noesis-brain%2fmcp-server/latest';

/** Read from package.json rather than hard-coded, so a release cannot forget it. Null when the file cannot be read. */
export function packageVersion(): string | null {
  try {
    return JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).version ?? null;
  } catch {
    return null;
  }
}

/** The newest version on npm, or null when npm does not say it within 3 seconds. Never throws. */
export async function newestVersion(): Promise<string | null> {
  try {
    const response = await fetch(NPM_URL, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(3_000) });
    const { version } = (await response.json()) as { version?: unknown };
    return response.ok && typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

/** Whether version `a` comes before version `b`, by the three numbers. */
export function isOlder(a: string, b: string): boolean {
  const [one, two] = [a, b].map((v) => v.split('-')[0].split('.').map(Number));
  for (let i = 0; i < 3; i += 1) if (one[i] !== two[i]) return one[i] < two[i];
  return false;
}
