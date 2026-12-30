/**
 * Resolving a conflict (TCK-1996, AC9): a Tier C conflict records the cloud text it was reported on,
 * and `sync_notes(files, resolved: true)` merges the resolved file against that text instead of the
 * old base, pushes or clears, and the conflict is not reported again.
 *
 * The fake cloud keeps state across syncs: a web edit sets edited_online_at, an upsert stores the
 * content and clears edited_online_at and the marker, and an upsert whose lastSyncedHash is stale
 * while edited_online_at is set fails, like the server's 409.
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
const hash = (s: string) => NoesisClient.computeHash(s);
const HEAD = '---\ntitle: "Note"\n---\n# Note\n\n';
const BASE = `${HEAD}Intro.\n\nA1. B1. C1.\n\nOther paragraph.\n`;
const LOCAL = BASE.replace('B1.', 'B-local.');
const CLOUD = BASE.replace('B1.', 'B-cloud.');
const RESOLVED = BASE.replace('B1.', 'B-local and B-cloud.');

let home: string;
let clock = Date.parse('2026-12-01T00:00:00.000Z');
const tick = () => new Date((clock += 60_000)).toISOString();
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'noesis-resolved-')); });
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

const root = () => path.join(home, 'Noesis');
const filePath = () => path.join(root(), REL);
const readLocal = () => fs.readFileSync(filePath(), 'utf-8');
const writeLocal = (s: string) => fs.writeFileSync(filePath(), s, 'utf-8');
function state() {
  const m = new SyncStateManager(root());
  m.load();
  return { baseline: { hash: m.getBaselineMeta(REL)?.hash, content: m.getBaselineContent(REL) }, record: m.getConflictCloud(REL) };
}

/** A vault synced as BASE, edited locally to LOCAL, and a cloud edited online to CLOUD. */
function setup() {
  fs.mkdirSync(path.join(root(), 'my-git'), { recursive: true });
  writeLocal(LOCAL);
  const m = new SyncStateManager(root());
  m.load();
  m.setBaseline(REL, { hash: hash(BASE), lastSyncedAt: tick() }, BASE);
  m.save();
  const cloud = { content: CLOUD, hash: hash(CLOUD), modified_at: tick(), edited_online_at: null as string | null, marker: null as unknown, failNextUpsert: false };
  cloud.edited_online_at = cloud.modified_at;
  const webEdit = (content: string) => {
    cloud.content = content;
    cloud.hash = hash(content);
    cloud.modified_at = tick();
    cloud.edited_online_at = cloud.modified_at;
  };
  const upsertNote = vi.fn(async (file: { content: string; hash: string }, _meta: unknown, options: { lastSyncedHash?: string }) => {
    if (cloud.failNextUpsert) { cloud.failNextUpsert = false; throw new Error('409 Conflict: the note changed since lastSyncedHash'); }
    if (options?.lastSyncedHash && cloud.edited_online_at && options.lastSyncedHash !== cloud.hash) throw new Error('409 Conflict');
    cloud.content = file.content;
    cloud.hash = file.hash;
    cloud.modified_at = tick();
    cloud.edited_online_at = null;
    cloud.marker = null;
    return {};
  });
  const markConflict = vi.fn(async (_id: number, payload: unknown) => { cloud.marker = payload; });
  const clearConflict = vi.fn(async () => { cloud.marker = null; });
  const client = {
    getResolverContext: async () => ({
      clientOs: 'linux',
      homeDir: home,
      vaultRootId: 7,
      deviceHomeDirs: null,
      roots: [{ id: 7, name: 'Noesis Cloud', local_paths: { linux: '~/Noesis' }, archived_at: null, vault_subfolder: null }],
    }),
    getNoteHashesByRoot: async () => new Map([[REL, cloud.hash]]),
    getNoteByRelativePath: async () => ({ id: 9, title: 'Note', file_path: 'x', relative_path: REL, content: cloud.content, modified_at: cloud.modified_at, edited_online_at: cloud.edited_online_at }),
    getNote: async () => undefined,
    getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: root(), local_paths: { linux: '~/Noesis' }, lastScannedAt: null }],
    upsertNote,
    markConflict,
    clearConflict,
    updateFileMetadata: vi.fn(async () => true),
    updateRootScanTime: vi.fn(async () => {}),
    logSyncOperation: vi.fn(async () => {}),
  } as unknown as NoesisClient;
  const sync = (resolved = false, dryRun = false) => syncSpecificFiles([filePath()], dryRun, client, false, false, 'never', undefined, resolved);
  const goneFromCloud = () => { (client as unknown as { getNoteHashesByRoot: () => Promise<Map<string, string>> }).getNoteHashesByRoot = async () => new Map(); };
  return { cloud, webEdit, sync, upsertNote, markConflict, clearConflict, client, goneFromCloud };
}

describe('the conflict record (AC9 a)', () => {
  it('is written on Tier C with the cloud text and hash, and the report names resolved: true', async () => {
    const s = setup();
    const res = await s.sync();
    expect(res.content[0].text).toContain('Conflict in');
    // In the conflict's own block, and in the footer.
    expect(res.content[0].text).toContain('The local file now holds every change that merged from both sides; in each hunk above it keeps your LOCAL text. To resolve: edit those hunks in the local file (keep LOCAL, take CLOUD, or merge them), then run sync_notes(files: [<this file>], resolved: true). It merges the file against the whole cloud text, pushes it and clears the conflict.');
    expect(res.content[0].text).toContain('_Resolve: the local file holds every change that merged; edit its conflicting hunks (with no saved base text, write the whole merged note), then run `mcp__noesis__sync_notes` with `files` and `resolved: true`. Or run `/noesis-sync`._');
    expect(state().record).toEqual({ hash: hash(CLOUD), content: CLOUD });
    expect(s.cloud.marker).not.toBeNull();
  });

  it('is written for an old entry with no base text too, which can then be resolved', async () => {
    const s = setup();
    const m = new SyncStateManager(root());
    m.load();
    m.removeBaseline(REL);
    m.setBaseline(REL, { hash: hash(BASE), lastSyncedAt: tick() });
    m.save();
    const res = await s.sync();
    expect(res.content[0].text).toContain('baseline content missing');
    expect(res.content[0].text).toContain('resolved: true');
    expect(state().record).toEqual({ hash: hash(CLOUD), content: CLOUD });
    writeLocal(RESOLVED);
    await s.sync(true);
    expect(s.cloud.content).toBe(RESOLVED);
    expect(state().record).toBeUndefined();
  });

  it('is replaced by a newer conflict', async () => {
    const s = setup();
    await s.sync();
    const newer = BASE.replace('B1.', 'B-cloud-two.');
    s.webEdit(newer);
    await s.sync();
    expect(state().record).toEqual({ hash: hash(newer), content: newer });
  });

  it('goes with its baseline: removed, pruned, or replaced by a new baseline', () => {
    fs.mkdirSync(root(), { recursive: true });
    const m = new SyncStateManager(root());
    m.load();
    m.setBaseline(REL, { hash: hash(BASE), lastSyncedAt: undefined }, BASE);
    m.setConflictCloud(REL, hash(CLOUD), CLOUD);
    expect(m.getConflictCloud(REL)).toEqual({ hash: hash(CLOUD), content: CLOUD });
    m.removeBaseline(REL);
    expect(m.getConflictCloud(REL)).toBeUndefined();
    expect(fs.existsSync(path.join(root(), '.noesis', 'conflict', REL))).toBe(false);

    m.setConflictCloud(REL, hash(CLOUD), CLOUD);
    m.pruneStale(new Set(['other.md']));
    expect(m.getConflictCloud(REL)).toBeUndefined();

    m.setConflictCloud(REL, hash(CLOUD), CLOUD);
    m.setConflictCloud('keep.md', hash(CLOUD), CLOUD);
    m.setBaseline(REL, { hash: hash(RESOLVED), lastSyncedAt: undefined }, RESOLVED);
    expect(m.getConflictCloud(REL)).toBeUndefined();
    expect(m.getConflictCloud('keep.md')).toEqual({ hash: hash(CLOUD), content: CLOUD });
    // It survives a save and a reload.
    m.save();
    const again = new SyncStateManager(root());
    again.load();
    expect(again.getConflictCloud('keep.md')).toEqual({ hash: hash(CLOUD), content: CLOUD });
    expect(again.getConflictCloud(REL)).toBeUndefined();
  });

  it('is absent when its text file is gone', () => {
    fs.mkdirSync(root(), { recursive: true });
    const m = new SyncStateManager(root());
    m.load();
    m.setConflictCloud(REL, hash(CLOUD), CLOUD);
    fs.unlinkSync(path.join(root(), '.noesis', 'conflict', REL));
    expect(m.getConflictCloud(REL)).toBeUndefined();
  });
});

describe('sync_notes(files, resolved: true) (AC9 b, c)', () => {
  it('without resolved, a hand-merged file conflicts again: that is why resolved exists', async () => {
    const s = setup();
    await s.sync();
    writeLocal(RESOLVED);
    const res = await s.sync();
    expect(res.content[0].text).toContain('Conflict in');
    expect(s.upsertNote).not.toHaveBeenCalled();
  });

  it('pushes the resolution when the cloud is unchanged, with the recorded cloud hash, and then skips', async () => {
    const s = setup();
    await s.sync();
    writeLocal(RESOLVED);
    const res = await s.sync(true);
    expect(res.content[0].text).toContain('resolved (tier');
    expect(s.upsertNote).toHaveBeenCalledTimes(1);
    const [file, , options] = s.upsertNote.mock.calls[0] as unknown as [{ content: string }, unknown, { lastSyncedHash: string }];
    expect(file.content).toBe(RESOLVED);
    expect(options.lastSyncedHash).toBe(hash(CLOUD));
    expect(s.cloud.content).toBe(RESOLVED);
    expect(s.cloud.marker).toBeNull();
    expect(readLocal()).toBe(RESOLVED);
    expect(state()).toEqual({ baseline: { hash: hash(RESOLVED), content: RESOLVED }, record: undefined });
    const second = await s.sync();
    expect(s.upsertNote).toHaveBeenCalledTimes(1);
    expect(second.content[0].text).toMatch(/Skipped: 1/);
  });

  it('merges a cloud change made after the conflict into the resolution, never overwriting it', async () => {
    const s = setup();
    await s.sync();
    const newerCloud = CLOUD.replace('Other paragraph.', 'Other paragraph, edited on the web later.');
    s.webEdit(newerCloud);
    writeLocal(RESOLVED);
    await s.sync(true);
    const expected = RESOLVED.replace('Other paragraph.', 'Other paragraph, edited on the web later.');
    expect(s.cloud.content).toBe(expected);
    expect(readLocal()).toBe(expected);
    const options = (s.upsertNote.mock.calls[0] as unknown as [unknown, unknown, { lastSyncedHash: string }])[2];
    expect(options.lastSyncedHash).toBe(hash(newerCloud));
    expect(state().record).toBeUndefined();
  });

  it('reports a newer overlapping cloud change as a conflict again, and records it', async () => {
    const s = setup();
    await s.sync();
    const newerCloud = BASE.replace('B1.', 'B-cloud-again.');
    s.webEdit(newerCloud);
    writeLocal(RESOLVED);
    const res = await s.sync(true);
    expect(res.content[0].text).toContain('Conflict in');
    expect(s.upsertNote).not.toHaveBeenCalled();
    expect(readLocal()).toBe(RESOLVED);
    expect(s.cloud.content).toBe(newerCloud);
    expect(state().record).toEqual({ hash: hash(newerCloud), content: newerCloud });
  });

  it('only clears the conflict when the resolved file equals the cloud, and then skips', async () => {
    const s = setup();
    await s.sync();
    writeLocal(CLOUD);
    const res = await s.sync(true);
    expect(res.content[0].text).toContain('conflict was cleared');
    expect(s.upsertNote).not.toHaveBeenCalled();
    expect(s.clearConflict).toHaveBeenCalledWith(9);
    expect(s.cloud.marker).toBeNull();
    expect(state()).toEqual({ baseline: { hash: hash(CLOUD), content: CLOUD }, record: undefined });
    const second = await s.sync();
    expect(second.content[0].text).toMatch(/Skipped: 1/);
    expect(s.upsertNote).not.toHaveBeenCalled();
  });

  it('keeps the record and the old baseline when clearing the conflict fails', async () => {
    const s = setup();
    await s.sync();
    writeLocal(CLOUD);
    s.clearConflict.mockImplementationOnce(async () => { throw new Error('clear-conflict failed: 500'); });
    const res = await s.sync(true);
    expect(res.content[0].text).toContain('clear-conflict failed: 500');
    expect(state()).toEqual({ baseline: { hash: hash(BASE), content: BASE }, record: { hash: hash(CLOUD), content: CLOUD } });
  });

  it('changes nothing on a dry run', async () => {
    const s = setup();
    await s.sync();
    writeLocal(CLOUD);
    const same = await s.sync(true, true);
    expect(same.content[0].text).toContain('would clear the conflict');
    expect(s.clearConflict).not.toHaveBeenCalled();
    writeLocal(RESOLVED);
    const merge = await s.sync(true, true);
    expect(merge.content[0].text).toContain('would be resolved (tier');
    expect(s.upsertNote).not.toHaveBeenCalled();
    expect(readLocal()).toBe(RESOLVED);
    expect(state()).toEqual({ baseline: { hash: hash(BASE), content: BASE }, record: { hash: hash(CLOUD), content: CLOUD } });
  });

  it('keeps the record when the push fails', async () => {
    const s = setup();
    await s.sync();
    writeLocal(RESOLVED);
    s.cloud.failNextUpsert = true;
    const res = await s.sync(true);
    expect(res.content[0].text).toContain('409 Conflict');
    expect(state()).toEqual({ baseline: { hash: hash(BASE), content: BASE }, record: { hash: hash(CLOUD), content: CLOUD } });
  });
});

describe('sync_notes(files, resolved: true) refusals (AC9 d)', () => {
  it('returns an error and changes nothing when no conflict is recorded', async () => {
    const s = setup();
    writeLocal(RESOLVED);
    const res = await s.sync(true);
    expect(res.content[0].text).toContain('none is recorded');
    expect(s.upsertNote).not.toHaveBeenCalled();
    expect(s.markConflict).not.toHaveBeenCalled();
    expect(s.clearConflict).not.toHaveBeenCalled();
    expect(readLocal()).toBe(RESOLVED);
    expect(state()).toEqual({ baseline: { hash: hash(BASE), content: BASE }, record: undefined });
  });

  it('changes nothing with no record even when the local file equals the cloud', async () => {
    const s = setup();
    writeLocal(CLOUD);
    const res = await s.sync(true);
    expect(res.content[0].text).toContain('none is recorded');
    expect(s.clearConflict).not.toHaveBeenCalled();
    expect(s.upsertNote).not.toHaveBeenCalled();
    expect(state()).toEqual({ baseline: { hash: hash(BASE), content: BASE }, record: undefined });
  });

  it('says so, and changes nothing, when the cloud note is gone', async () => {
    const s = setup();
    await s.sync();
    writeLocal(RESOLVED);
    s.goneFromCloud();
    const res = await s.sync(true);
    expect(res.content[0].text).toContain('found no cloud note for this file any more');
    expect(s.upsertNote).not.toHaveBeenCalled();
    expect(state().record).toEqual({ hash: hash(CLOUD), content: CLOUD });
  });

  it('returns an error when the local file is missing', async () => {
    const s = setup();
    await s.sync();
    fs.unlinkSync(filePath());
    const res = await s.sync(true);
    expect(res.content[0].text).toContain('needs the resolved local file');
    expect(fs.existsSync(filePath())).toBe(false);
    expect(s.upsertNote).not.toHaveBeenCalled();
  });

  it('the tool schema tells the caller to edit the hunks of the draft', async () => {
    const schemas = new Map<string, Record<string, { description?: string }>>();
    const server = { tool: (name: string, _d: string, sc: Record<string, { description?: string }>, _h: Handler) => { schemas.set(name, sc); } };
    const { registerTools } = await import('../src/tools/index.js');
    registerTools(server as never, { client: {} as never });
    expect(schemas.get('sync_notes')!.resolved.description).toContain('After sync_notes reported a conflict for a file: the local file then holds every change that merged, with your LOCAL text in each conflicting hunk; edit those hunks, then call sync_notes again with files and resolved: true.');
  });

  it('reaches the per-file sync through the tool, with files and resolved: true', async () => {
    const s = setup();
    await s.sync();
    writeLocal(RESOLVED);
    const handlers = new Map<string, Handler>();
    const server = { tool: (name: string, _d: string, _sc: unknown, h: Handler) => { handlers.set(name, h); } };
    const { registerTools } = await import('../src/tools/index.js');
    registerTools(server as never, { client: s.client as never });
    const res = await handlers.get('sync_notes')!({ files: [filePath()], resolved: true, stampSession: 'never' });
    expect(res.content[0].text).toContain('resolved (tier');
    expect(s.cloud.content).toBe(RESOLVED);
    expect(state().record).toBeUndefined();
  });

  it('is refused by the tool without files', async () => {
    const handlers = new Map<string, Handler>();
    const server = { tool: (name: string, _d: string, _s: unknown, h: Handler) => { handlers.set(name, h); } };
    const getRootsForSync = vi.fn(async () => []);
    const { registerTools } = await import('../src/tools/index.js');
    registerTools(server as never, { client: { getRootsForSync } as never });
    const res = await handlers.get('sync_notes')!({ resolved: true, root: 'Noesis Cloud' });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('resolved: true works with files only');
    const empty = await handlers.get('sync_notes')!({ resolved: true, files: [] });
    expect(empty.isError).toBe(true);
    expect(empty.content[0].text).toContain('resolved: true works with files only');
    expect(getRootsForSync).not.toHaveBeenCalled();
  });
});

describe('the whole-root sync report (AC9 e)', () => {
  it('names resolved: true in its footer when a file conflicts', async () => {
    const vault = root();
    fs.mkdirSync(path.join(vault, 'my-git'), { recursive: true });
    writeLocal(LOCAL);
    const m = new SyncStateManager(vault);
    m.load();
    m.setBaseline(REL, { hash: hash(BASE), lastSyncedAt: tick() }, BASE);
    m.save();
    const editedAt = tick();
    const clearConflict = vi.fn(async () => ({}));
    const client = {
      getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: vault, local_paths: { linux: '~/Noesis' }, lastScannedAt: null }],
      getResolverContext: async () => ({ clientOs: 'linux', homeDir: home, vaultRootId: 7, deviceHomeDirs: null, roots: [] }),
      getNotesForSync: async () => [{ id: 9, title: 'Note', file_path: filePath(), relative_path: REL, content: CLOUD, hash: hash(CLOUD), modified_at: editedAt, edited_online_at: editedAt }],
      upsertNote: vi.fn(async () => ({})),
      markConflict: vi.fn(async () => ({})),
      clearConflict,
      updateFileMetadata: async () => true,
      updateRootScanTime: async () => {},
      logSyncOperation: async () => {},
      getNote: async () => undefined,
    } as unknown as NoesisClient;
    const handlers = new Map<string, Handler>();
    const server = { tool: (name: string, _d: string, _sc: unknown, h: Handler) => { handlers.set(name, h); } };
    const { registerTools } = await import('../src/tools/index.js');
    registerTools(server as never, { client: client as never });
    const res = await handlers.get('sync_notes')!({ root: 'Noesis Cloud', stampSession: 'never' });
    expect(res.content[0].text).toContain('Conflict in');
    expect(res.content[0].text).toContain('_Resolve: the local file holds every change that merged; edit its conflicting hunks (with no saved base text, write the whole merged note), then run `mcp__noesis__sync_notes` with `files` and `resolved: true`. Or run `/noesis-sync`._');
    expect(res.content[0].text).not.toContain('re-run `mcp__noesis__sync_notes`');
    expect(state().record).toEqual({ hash: hash(CLOUD), content: CLOUD });
    writeLocal(CLOUD);
    // A dry run of the equal file clears nothing and keeps the record.
    await handlers.get('sync_notes')!({ root: 'Noesis Cloud', stampSession: 'never', dryRun: true });
    expect(clearConflict).not.toHaveBeenCalled();
    expect(state().record).toEqual({ hash: hash(CLOUD), content: CLOUD });
    // A failed clear reports the file and keeps the record and the old baseline.
    clearConflict.mockImplementationOnce(async () => { throw new Error('clear-conflict failed: 503'); });
    const failed = await handlers.get('sync_notes')!({ root: 'Noesis Cloud', stampSession: 'never' });
    expect(failed.content[0].text).toContain('clear-conflict failed: 503');
    expect(state()).toEqual({ baseline: { hash: hash(BASE), content: BASE }, record: { hash: hash(CLOUD), content: CLOUD } });
    // The file made equal to the cloud: the next whole-root sync clears the marker and the record.
    clearConflict.mockClear();
    await handlers.get('sync_notes')!({ root: 'Noesis Cloud', stampSession: 'never' });
    expect(clearConflict).toHaveBeenCalledWith(9);
    expect(state().record).toBeUndefined();
    // With no recorded conflict, an equal file clears nothing.
    clearConflict.mockClear();
    await handlers.get('sync_notes')!({ root: 'Noesis Cloud', stampSession: 'never' });
    expect(clearConflict).not.toHaveBeenCalled();
  });
});

describe('the merge draft written on a conflict (TCK-1996, after the INC-10 review)', () => {
  // Both sides changed sentence B; the cloud also edited another paragraph and the local side added one.
  const LOCAL2 = BASE.replace('B1.', 'B-local.').replace('Other paragraph.', 'Other paragraph.\n\nLocal extra.');
  const CLOUD2 = BASE.replace('B1.', 'B-cloud.').replace('Other paragraph.', 'Other paragraph, edited online.');
  const DRAFT = BASE.replace('B1.', 'B-local.').replace('Other paragraph.', 'Other paragraph, edited online.\n\nLocal extra.');

  function setup2(local = LOCAL2, cloudText = CLOUD2) {
    const s = setup();
    writeLocal(local);
    s.webEdit(cloudText);
    return s;
  }

  it('puts every merged change into the local file and keeps the LOCAL text in the hunk', async () => {
    const s = setup2();
    const res = await s.sync();
    expect(res.content[0].text).toContain('Conflict in');
    expect(readLocal()).toBe(DRAFT);
    expect(s.upsertNote).not.toHaveBeenCalled();
    // The marker payload still carries the file as it was before the draft.
    const payload = (s.markConflict.mock.calls[0] as unknown as [number, { local: string }])[1];
    expect(payload.local).toBe(LOCAL2);
  });

  it('loses nothing when the resolver edits only the hunk: every cloud and local change is pushed', async () => {
    const s = setup2();
    await s.sync();
    writeLocal(readLocal().replace('B-local.', 'B-merged.'));
    await s.sync(true);
    const pushed = BASE.replace('B1.', 'B-merged.').replace('Other paragraph.', 'Other paragraph, edited online.\n\nLocal extra.');
    expect(s.cloud.content).toBe(pushed);
    expect(readLocal()).toBe(pushed);
    expect(state()).toEqual({ baseline: { hash: hash(pushed), content: pushed }, record: undefined });
  });

  it('keeps the local changes elsewhere when the resolver takes the CLOUD text of the hunk', async () => {
    const s = setup2();
    await s.sync();
    writeLocal(readLocal().replace('B-local.', 'B-cloud.'));
    await s.sync(true);
    expect(s.cloud.content).toBe(BASE.replace('B1.', 'B-cloud.').replace('Other paragraph.', 'Other paragraph, edited online.\n\nLocal extra.'));
  });

  it('merges by sentences in the draft too, outside the hunk that still clashes', async () => {
    // Sentence B clashes; in "X1. Y1." the local side changed X and the cloud changed Y.
    const base3 = `${HEAD}A1. B1. C1.\n\nX1. Y1.\n`;
    const s = setup();
    const m = new SyncStateManager(root());
    m.load();
    m.setBaseline(REL, { hash: hash(base3), lastSyncedAt: tick() }, base3);
    m.save();
    writeLocal(base3.replace('B1.', 'B-local.').replace('X1.', 'X-local.'));
    s.webEdit(base3.replace('B1.', 'B-cloud.').replace('Y1.', 'Y-cloud.'));
    await s.sync();
    expect(readLocal()).toBe(base3.replace('B1.', 'B-local.').replace('X1.', 'X-local.').replace('Y1.', 'Y-cloud.'));
  });

  it('writes no draft on a dry run, or for an old entry with no base text', async () => {
    const s = setup2();
    await s.sync(false, true);
    expect(readLocal()).toBe(LOCAL2);
    const m = new SyncStateManager(root());
    m.load();
    m.removeBaseline(REL);
    m.setBaseline(REL, { hash: hash(BASE), lastSyncedAt: tick() });
    m.save();
    const res = await s.sync();
    expect(res.content[0].text).toContain('baseline content missing');
    expect(readLocal()).toBe(LOCAL2);
  });

  it('leaves a file that gains nothing as it is, CRLF line breaks included', async () => {
    const crlfLocal = LOCAL.replace(/\n/g, '\r\n');
    const s = setup2(crlfLocal, CLOUD);
    const res = await s.sync();
    expect(res.content[0].text).toContain('Conflict in');
    expect(readLocal()).toBe(crlfLocal);
  });

  it('clears the marker when a plain sync finds the file of a recorded conflict equal to the cloud', async () => {
    const s = setup();
    await s.sync();
    writeLocal(CLOUD);
    const res = await s.sync();
    expect(res.content[0].text).toMatch(/Skipped: 1/);
    expect(s.clearConflict).toHaveBeenCalledWith(9);
    expect(s.cloud.marker).toBeNull();
    expect(state().record).toBeUndefined();
    expect(s.upsertNote).not.toHaveBeenCalled();
  });

  it('a dry run of an equal file with a recorded conflict clears nothing', async () => {
    const s = setup();
    await s.sync();
    writeLocal(CLOUD);
    await s.sync(false, true);
    expect(s.clearConflict).not.toHaveBeenCalled();
    expect(state().record).toEqual({ hash: hash(CLOUD), content: CLOUD });
  });

  it.each(['cloud', 'local'] as const)('clears the marker for an equal file whose metadata differs, with the %s copy newer', async (newer) => {
    const s = setup();
    const c = s.client as unknown as { getNoteByRelativePath: () => Promise<Record<string, unknown>> };
    const plain = c.getNoteByRelativePath;
    c.getNoteByRelativePath = async () => ({ ...(await plain()), description: 'Cloud description.' });
    await s.sync();
    expect(s.cloud.marker).not.toBeNull();
    writeLocal(CLOUD);
    // The cloud's description takes the metadata path (pull when the cloud is newer, push when the file is).
    const when = newer === 'cloud' ? new Date('2026-11-01T00:00:00Z') : new Date('2027-01-01T00:00:00Z');
    fs.utimesSync(filePath(), when, when);
    const res = await s.sync();
    expect(res.content[0].text).not.toMatch(/Skipped: [1-9]/);
    expect(s.clearConflict).toHaveBeenCalledWith(9);
    expect(s.cloud.marker).toBeNull();
    expect(state().record).toBeUndefined();
  });

  it('a failed clear for an equal file reports only the error and keeps the record and the old baseline', async () => {
    const s = setup();
    await s.sync();
    writeLocal(CLOUD);
    s.clearConflict.mockImplementationOnce(async () => { throw new Error('clear-conflict failed: 503'); });
    const res = await s.sync();
    expect(res.content[0].text).toContain('clear-conflict failed: 503');
    expect(res.content[0].text).not.toMatch(/Skipped: [1-9]/);
    expect(state()).toEqual({ baseline: { hash: hash(BASE), content: BASE }, record: { hash: hash(CLOUD), content: CLOUD } });
  });

  it('a CRLF local file gets the cloud change in its draft, and resolved: true keeps it', async () => {
    const s = setup2(LOCAL2.replace(/\n/g, '\r\n'));
    await s.sync();
    expect(readLocal()).toBe(DRAFT);
    writeLocal(readLocal().replace('B-local.', 'B-merged.'));
    await s.sync(true);
    expect(s.cloud.content).toBe(BASE.replace('B1.', 'B-merged.').replace('Other paragraph.', 'Other paragraph, edited online.\n\nLocal extra.'));
  });

  it('does not call clear-conflict for an equal file with no recorded conflict', async () => {
    const s = setup();
    writeLocal(CLOUD);
    await s.sync();
    expect(s.clearConflict).not.toHaveBeenCalled();
  });

  it('get_note names resolved: true for a note with a conflict marker', async () => {
    const handlers = new Map<string, Handler>();
    const server = { tool: (name: string, _d: string, _sc: unknown, h: Handler) => { handlers.set(name, h); } };
    const { registerTools } = await import('../src/tools/index.js');
    const client = {
      getNote: async () => ({ id: 9, title: 'Note', file_path: '/x/note.md', relative_path: REL, content: CLOUD, modified_at: tick(), conflict_marker: { reason: 'cloud-edited-online' } }),
      getNoteRelations: async () => [],
      getRelatedCodes: async () => [],
    };
    registerTools(server as never, { client: new Proxy(client, { get: (t, p) => (p in t ? (t as Record<string | symbol, unknown>)[p] : async () => []) }) as never });
    const res = await handlers.get('get_note')!({ id: 9 });
    expect(res.content[0].text).toContain('⚠ This note has an unresolved sync conflict — run `/noesis-sync`, or edit the conflicting hunks in the local file and run `mcp__noesis__sync_notes` with `files` and `resolved: true`.');
  });
});
