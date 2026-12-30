/**
 * The first sync of a new account (TCK-2154, AC9). The server makes the folder `~/Noesis` when the normal
 * list of folders is read, and never for `?forSync=true`. So the first call of sync_notes got an empty list.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoesisClient } from '../src/api/NoesisClient.js';
import { registerTools } from '../src/tools/index.js';

const VAULT = { id: 7, name: 'Noesis Cloud', local_paths: { win32: '~/Noesis', darwin: '~/Noesis', linux: '~/Noesis' }, is_visible: true };

/** A server like ours: `made` says whether the folder exists; the normal list makes it. */
function server(start: { made: boolean; visible?: boolean }) {
  const calls: string[] = [];
  let made = start.made;
  const visible = start.visible ?? true;
  vi.stubGlobal('fetch', async (url: string) => {
    const path = String(url).replace('https://noesisbrain.com', '');
    calls.push(path);
    if (path === '/api/mcp/roots') made = true;
    const listed = made && (visible || !path.includes('forSync'));
    return new Response(JSON.stringify({ roots: listed ? [{ ...VAULT, is_visible: visible }] : [] }), { status: 200 });
  });
  return calls;
}
const client = () => new NoesisClient('https://noesisbrain.com', 'noe_test');

afterEach(() => vi.unstubAllGlobals());

describe('the folders for a sync', () => {
  it('a new account: the normal list is read once, and the new folder is used', async () => {
    const calls = server({ made: false });
    const roots = await client().getRootsForSync();
    expect(roots.map((r) => [r.id, r.name, r.local_paths])).toEqual([[7, 'Noesis Cloud', VAULT.local_paths]]);
    expect(calls).toEqual(['/api/mcp/roots?forSync=true', '/api/mcp/roots']);
  });

  it('an account with a folder: one call, as before', async () => {
    const calls = server({ made: true });
    expect((await client().getRootsForSync()).map((r) => r.id)).toEqual([7]);
    expect(calls).toEqual(['/api/mcp/roots?forSync=true']);
  });

  it('a folder that the user has hidden stays out of the sync, and the tool says where to show it', async () => {
    server({ made: true, visible: false });
    expect(await client().getRootsForSync()).toEqual([]);
    const tools: Record<string, (args: unknown) => Promise<{ content: Array<{ text: string }> }>> = {};
    const fake = { tool: (name: string, ...rest: unknown[]) => { tools[name] = rest.at(-1) as never; } };
    registerTools(fake as never, { client: client() } as never);
    const cwd = process.cwd();
    process.chdir('/'); // no git folder here, so nothing can be guessed
    try {
      const text = (await tools.sync_notes({ files: ['~/Noesis/first.md'] })).content[0].text;
      expect(text).toContain('Every account has the folder ~/Noesis. If it is hidden, show it again under Root Folders');
      expect(text).not.toMatch(/[Aa]dd (a )?(new )?(root|folder)/);
    } finally {
      process.chdir(cwd);
    }
  });
});
