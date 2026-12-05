/**
 * Integration tests — sync_notes' conflict cascade merges text-level edits (TCK-1996, AC6).
 *
 * Drives the exported syncSpecificFiles with a fake client, a temporary vault and a seeded
 * baseline, as test/syncDelta.test.ts does. Each case starts from a note that both sides changed
 * since the last sync (the cloud through a website edit), so the cascade runs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { syncSpecificFiles } from '../src/tools/index.js';
import { NoesisClient } from '../src/api/NoesisClient.js';
import { SyncStateManager } from '../src/tools/SyncStateManager.js';

const REL = 'my-git/note.md';
const LAST_SYNC = '2026-12-01T00:00:00.000Z';
const WEB_EDIT = '2026-12-02T00:00:00.000Z';
const hash = (s: string) => NoesisClient.computeHash(s);

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'noesis-cascade-')); });
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

/** A vault whose note was synced as `base`, then edited locally to `local` and online to `cloud`. */
function setup(base: string, local: string, cloud: string) {
  const root = path.join(home, 'Noesis');
  fs.mkdirSync(path.join(root, 'my-git'), { recursive: true });
  fs.writeFileSync(path.join(root, REL), local, 'utf-8');
  const mgr = new SyncStateManager(root);
  mgr.load();
  mgr.setBaseline(REL, { hash: hash(base), lastSyncedAt: LAST_SYNC }, base);
  mgr.save();
  const upsertNote = vi.fn(async () => ({}));
  const markConflict = vi.fn(async () => ({}));
  const client = {
    getResolverContext: async () => ({
      clientOs: 'linux',
      homeDir: home,
      vaultRootId: 7,
      deviceHomeDirs: null,
      roots: [{ id: 7, name: 'Noesis Cloud', local_paths: { linux: '~/Noesis' }, archived_at: null, vault_subfolder: null }],
    }),
    getNoteHashesByRoot: async () => new Map([[REL, hash(cloud)]]),
    getNoteByRelativePath: async () => ({
      id: 9, title: 'note', file_path: 'x', relative_path: REL, content: cloud, modified_at: WEB_EDIT, edited_online_at: WEB_EDIT,
    }),
    getNote: async () => undefined,
    upsertNote,
    markConflict,
    updateFileMetadata: vi.fn(async () => true),
    updateRootScanTime: vi.fn(async () => {}),
    logSyncOperation: vi.fn(async () => {}),
  } as unknown as NoesisClient;
  const sync = () => syncSpecificFiles([`${root}/${REL}`], false, client, false, false, 'never');
  const baseline = () => {
    const m = new SyncStateManager(root);
    m.load();
    return { hash: m.getBaselineMeta(REL)?.hash, content: m.getBaselineContent(REL) };
  };
  return { root, sync, upsertNote, markConflict, baseline, readLocal: () => fs.readFileSync(path.join(root, REL), 'utf-8') };
}

async function expectMerged(base: string, local: string, cloud: string, merged: string) {
  const s = setup(base, local, cloud);
  const res = await s.sync();
  expect(res.content[0].text).toContain('auto-merged (tier B)');
  expect(s.markConflict).not.toHaveBeenCalled();
  expect(s.upsertNote).toHaveBeenCalledTimes(1);
  const [file, , options] = s.upsertNote.mock.calls[0] as unknown as [{ content: string; hash: string }, unknown, { lastSyncedHash: string }];
  expect(file.content).toBe(merged);
  expect(file.hash).toBe(hash(merged));
  expect(options.lastSyncedHash).toBe(hash(cloud));
  expect(s.readLocal()).toBe(merged);
  expect(s.baseline()).toEqual({ hash: hash(merged), content: merged });
}

async function expectConflict(base: string, local: string, cloud: string, hunks = 1) {
  const s = setup(base, local, cloud);
  const res = await s.sync();
  expect(res.content[0].text).toContain(`Conflict in \`${REL}\` — ${hunks} unresolvable hunk${hunks === 1 ? '' : 's'}`);
  expect(s.upsertNote).not.toHaveBeenCalled();
  expect(s.markConflict).toHaveBeenCalledTimes(1);
  const payload = (s.markConflict.mock.calls[0] as unknown as [number, { regions: unknown[]; local: string; cloud: string }])[1];
  expect(payload.regions).toHaveLength(hunks);
  expect([payload.local, payload.cloud]).toEqual([local, cloud]);
  expect(s.readLocal()).toBe(local);
  expect(s.baseline()).toEqual({ hash: hash(base), content: base });
}

const HEAD = '---\ntitle: "Note"\n---\n# Note\n\n';

describe('sync_notes conflict cascade, text-level merges (AC6)', () => {
  it('merges a website edit and a local edit to different sentences of one paragraph', async () => {
    const base = `${HEAD}Intro **bold.** line.\n\nA1. B1. C1.\n\n## Next\n\nTail.\n`;
    await expectMerged(base, base.replace('A1.', 'A2.'), base.replace('C1.', 'C2.'), base.replace('A1.', 'A2.').replace('C1.', 'C2.'));
  });

  it('merges different CJK sentences of one paragraph', async () => {
    const base = `${HEAD}甲一。乙一。丙一。\n`;
    await expectMerged(base, base.replace('甲一', '甲二'), base.replace('丙一', '丙二'), base.replace('甲一', '甲二').replace('丙一', '丙二'));
  });

  it('merges edits to neighbouring list items and table rows', async () => {
    const base = `${HEAD}- one\n- two\n- three\n\n| a | b |\n| - | - |\n| c | d |\n| e | f |\n`;
    const local = base.replace('- two', '- TWO').replace('| c | d |', '| C | d |');
    const cloud = base.replace('- three', '- THREE').replace('| e | f |', '| e | F |');
    await expectMerged(base, local, cloud, base.replace('- two', '- TWO').replace('- three', '- THREE').replace('| c | d |', '| C | d |').replace('| e | f |', '| e | F |'));
  });

  it('merges a paragraph inserted on the website with a local edit to the paragraph below', async () => {
    const base = `${HEAD}P1 one.\n\nP2 two.\n\nP3 three.\n`;
    const cloud = base.replace('P1 one.\n\n', 'P1 one.\n\nNEW para.\n\n');
    await expectMerged(base, base.replace('P2 two.', 'P2 TWO.'), cloud, cloud.replace('P2 two.', 'P2 TWO.'));
  });

  it('merges a paragraph inserted locally with a website edit to the paragraph above', async () => {
    const base = `${HEAD}P1 one.\n\nP2 two.\n\nP3 three.\n`;
    const local = base.replace('P1 one.\n\n', 'P1 one.\n\nNEW para.\n\n');
    await expectMerged(base, local, base.replace('P1 one.', 'P1 ONE.'), local.replace('P1 one.', 'P1 ONE.'));
  });

  it('leaves no empty line where a merged region has no lines left', async () => {
    const base = `${HEAD}X\na\nb\nY\n`;
    await expectMerged(base, base.replace('a\n', ''), base.replace('b\n', ''), `${HEAD}X\nY\n`);
  });

  it('keeps a conflict for the same sentence changed differently, and reports each region', async () => {
    const base = `${HEAD}A1. B1. C1.\n`;
    await expectConflict(base, base.replace('B1.', 'Bx.'), base.replace('B1.', 'By.'));
    const two = `${HEAD}A1. B1.\n\nMiddle.\n\nC1. D1.\n`;
    await expectConflict(two, two.replace('B1.', 'Bx.').replace('D1.', 'Dx.'), two.replace('B1.', 'By.').replace('D1.', 'Dy.'), 2);
  });

  it('keeps a conflict for a block deleted with its blank line against a line added at its start', async () => {
    const base = `${HEAD}Intro.\n\n- a\n- b\n\nEnd paragraph.\n`;
    await expectConflict(base, base.replace('- a\n- b\n\n', ''), base.replace('- a\n', '- new\n- a\n'));
  });

  it('merges a CRLF note, with the line breaks the merge already normalises', async () => {
    const base = `${HEAD}A1. B1. C1.\n\nTail.\n`.replace(/\n/g, '\r\n');
    await expectMerged(base, base.replace('A1.', 'A2.'), base.replace('C1.', 'C2.'), `${HEAD}A2. B1. C2.\n\nTail.\n`);
  });

  it('keeps a conflict for a deleted paragraph against an edit inside it', async () => {
    const base = `${HEAD}Intro.\n\nA1. B1. C1.\n\nEnd.\n`;
    await expectConflict(base, base.replace('A1. B1. C1.\n\n', ''), base.replace('B1.', 'B2.'));
  });

  it('keeps a conflict for a deleted paragraph against a sentence added at its start', async () => {
    const base = `${HEAD}Intro.\n\nA1. B1. C1.\n\nEnd.\n`;
    await expectConflict(base, base.replace('A1. B1. C1.\n\n', ''), base.replace('A1. B1.', 'New. A1. B1.'));
  });

  it('keeps a conflict when both sides append different text at the same point', async () => {
    const base = `${HEAD}A1. B1.\n`;
    await expectConflict(base, base.replace('B1.', 'B1. Local end.'), base.replace('B1.', 'B1. Cloud end.'));
    // Two different paragraphs added between the same two paragraphs. (Two paragraphs appended
    // at the very end of a note are Tier A's case, unchanged by TCK-1996: it keeps both.)
    const mid = `${HEAD}P1 one.\n\nP2 two.\n`;
    await expectConflict(mid, mid.replace('P1 one.\n\n', 'P1 one.\n\nLocal para.\n\n'), mid.replace('P1 one.\n\n', 'P1 one.\n\nCloud para.\n\n'));
  });
});
