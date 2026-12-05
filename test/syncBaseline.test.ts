/**
 * Base text for later merges (TCK-1996, AC8): a note that sync_notes pulls because it is missing
 * locally gets its base text saved, and move_note keeps the base text under the new path, so a
 * later two-sided edit merges instead of failing with "baseline content missing".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { syncSpecificFiles } from '../src/tools/index.js';
import { NoesisClient } from '../src/api/NoesisClient.js';
import { SyncStateManager } from '../src/tools/SyncStateManager.js';

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

const REL = 'my-git/note.md';
const PULLED_AT = '2026-12-01T00:00:00.000Z';
const WEB_EDIT = '2026-12-02T00:00:00.000Z';
const BASE = '# Note\n\nA1. B1. C1.\n';
const hash = (s: string) => NoesisClient.computeHash(s);

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'noesis-baseline-')); });
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

const rootOf = () => path.join(home, 'Noesis');

function baselineOf(rel: string) {
  const m = new SyncStateManager(rootOf());
  m.load();
  return { meta: m.getBaselineMeta(rel), content: m.getBaselineContent(rel) };
}

/** A fake client serving one cloud note at REL. */
function client(cloud: { content: string; modified_at: string; edited_online_at: string | null }) {
  const upsertNote = vi.fn(async () => ({}));
  const c = {
    getResolverContext: async () => ({
      clientOs: 'linux',
      homeDir: home,
      vaultRootId: 7,
      deviceHomeDirs: null,
      roots: [{ id: 7, name: 'Noesis Cloud', local_paths: { linux: '~/Noesis' }, archived_at: null, vault_subfolder: null }],
    }),
    getNoteHashesByRoot: async () => new Map([[REL, hash(cloud.content)]]),
    getNoteByRelativePath: async () => ({ id: 9, title: 'note', file_path: 'x', relative_path: REL, ...cloud }),
    getNote: async () => undefined,
    upsertNote,
    markConflict: vi.fn(async () => ({})),
    updateFileMetadata: vi.fn(async () => true),
    updateRootScanTime: vi.fn(async () => {}),
    logSyncOperation: vi.fn(async () => {}),
  } as unknown as NoesisClient;
  return { c, upsertNote };
}

const sync = (c: NoesisClient) => syncSpecificFiles([`${rootOf()}/${REL}`], false, c, false, false, 'never');

describe('a note pulled because it is missing locally (AC8)', () => {
  it('gets its base text and the time it was synced', async () => {
    const { c } = client({ content: BASE, modified_at: PULLED_AT, edited_online_at: null });
    await sync(c);
    expect(fs.readFileSync(path.join(rootOf(), REL), 'utf-8')).toBe(BASE);
    expect(baselineOf(REL)).toEqual({ meta: { hash: hash(BASE), lastSyncedAt: PULLED_AT }, content: BASE });
  });

  it('merges a later two-sided edit instead of failing with "baseline content missing"', async () => {
    await sync(client({ content: BASE, modified_at: PULLED_AT, edited_online_at: null }).c);
    fs.writeFileSync(path.join(rootOf(), REL), BASE.replace('A1.', 'A2.'), 'utf-8');
    const cloud = BASE.replace('C1.', 'C2.');
    const { c, upsertNote } = client({ content: cloud, modified_at: WEB_EDIT, edited_online_at: WEB_EDIT });
    const res = await sync(c);
    expect(res.content[0].text).not.toContain('baseline content missing');
    expect(res.content[0].text).toContain('auto-merged (tier B)');
    const merged = BASE.replace('A1.', 'A2.').replace('C1.', 'C2.');
    expect((upsertNote.mock.calls[0] as unknown as [{ content: string }])[0].content).toBe(merged);
    expect(fs.readFileSync(path.join(rootOf(), REL), 'utf-8')).toBe(merged);
  });
});

/** A fake MCP server that keeps each tool's handler. */
function fakeServer() {
  const handlers = new Map<string, Handler>();
  return { server: { tool: (name: string, _d: string, _s: unknown, handler: Handler) => { handlers.set(name, handler); } }, handlers };
}

describe('move_note keeps the base text (AC8)', () => {
  const OLD = 'old/note.md';
  const NEW = 'new/place.md';

  async function moveWith(seed: boolean | 'meta-only') {
    const root = rootOf();
    fs.mkdirSync(path.join(root, 'old'), { recursive: true });
    const local = BASE.replace('B1.', 'B-local.');
    fs.writeFileSync(path.join(root, OLD), local, 'utf-8');
    if (seed) {
      const m = new SyncStateManager(root);
      m.load();
      m.setBaseline(OLD, { hash: hash(BASE), lastSyncedAt: PULLED_AT }, seed === 'meta-only' ? undefined : BASE);
      m.save();
    }
    const fakeClient = {
      getNote: async () => ({ id: 9, file_path: path.join(root, OLD), relative_path: OLD, root_id: 7 }),
      getRoots: async () => [{ id: 7, name: 'Noesis Cloud' }],
      moveNote: async () => ({ root_name: 'Noesis Cloud', relative_path: NEW, file_path: path.join(root, NEW) }),
      getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: root }],
    };
    const fake = fakeServer();
    const { registerTools } = await import('../src/tools/index.js');
    registerTools(fake.server as never, { client: fakeClient as never });
    const res = await fake.handlers.get('move_note')!({ note_id: 9, new_path: path.join(root, NEW), move_file: true });
    expect(res.isError).toBeUndefined();
    expect(fs.readFileSync(path.join(root, NEW), 'utf-8')).toBe(local);
    return local;
  }

  it('moves the base text, its hash and its sync time to the new path', async () => {
    await moveWith(true);
    expect(baselineOf(NEW)).toEqual({ meta: { hash: hash(BASE), lastSyncedAt: PULLED_AT }, content: BASE });
    expect(baselineOf(OLD)).toEqual({ meta: undefined, content: undefined });
  });

  it('keeps an old entry\'s hash and sync time even without its text, so local edits stay local edits', async () => {
    await moveWith('meta-only');
    expect(baselineOf(NEW)).toEqual({ meta: { hash: hash(BASE), lastSyncedAt: PULLED_AT }, content: undefined });
  });

  it('still records the moved file\'s hash when there was no base text to keep', async () => {
    const local = await moveWith(false);
    expect(baselineOf(NEW)).toEqual({ meta: { hash: hash(local), lastSyncedAt: undefined }, content: undefined });
  });
});
