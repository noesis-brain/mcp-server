/**
 * A note path from the server never makes the MCP client write, read or remove a file outside
 * its notes folder (TCK-2073, AC19; finding AGENT-2).
 *
 * The fault before the fix, in steps:
 *   1. The server stores a note's path below its root. Before TCK-2073 it stored any text.
 *   2. The client joined its notes folder with that text (`path.join`, or a template) and wrote
 *      the note there. It did the same with the keys of its sync state file.
 * So a holder of the user's API token could plant a file outside the notes folder.
 *
 * The rule itself is tested in `safeNotePath.test.ts`. This file tests each place that joins.
 *
 * SAFETY OF THESE TESTS: on code without the fix, a hostile path is written for real. So every
 * folder here is below one temp folder, and the notes folder is three levels below it
 * (`<tmp>/w/x/Noesis`). A hostile path walks up two levels at most. No path leaves the temp folder.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { registerTools, syncSpecificFiles } from '../src/tools/index.js';
import { NoesisClient } from '../src/api/NoesisClient.js';
import { SyncStateManager } from '../src/tools/SyncStateManager.js';

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };
type Handler = (args: Record<string, unknown>) => Promise<ToolResult>;

const SEGMENT = 'the path holds a .. segment';
const SLASH = 'the path starts with a slash';
const DRIVE = 'the path starts with a drive letter';
const TILDE = 'the path starts with ~';
const NUL = 'the path holds a NUL byte';
const NOT_MD = 'the path does not end in .md';
const OUTSIDE = 'the path is not below a notes folder of this computer';
const NO_FOLDER = 'the notes folder has no absolute path on this computer';
const NOT_ABSOLUTE = 'the path is not an absolute path';

const PLANTED = 'PLANTED-BY-THE-SERVER';
const OK_TEXT = '# ok\n\nA note with a normal path.';
const WHEN = '2026-12-01T00:00:00.000Z';
const hash = (s: string) => NoesisClient.computeHash(s);

/** Paths that must never be joined with a folder, and the reason the client gives. */
const HOSTILE: Array<[string, string]> = [
  ['../outside.md', SEGMENT],
  ['../../outside.md', SEGMENT],
  ['sub/../../outside.md', SEGMENT],
  ['..\\outside.md', SEGMENT],
  ['/abs/outside.md', SLASH],
  ['~/outside.md', TILDE],
  ['C:/outside.md', DRIVE],
  ['in\0side.md', NUL],
];
/** The same, plus files that are no Markdown file. */
const HOSTILE_AND_NOT_MD: Array<[string, string]> = [
  ...HOSTILE,
  ['notes/run-me.sh', NOT_MD],
  ['.claude/settings.json', NOT_MD],
];

let tmp: string; // everything of a test is below this folder
let home: string; // <tmp>/w/x
let vault: string; // <tmp>/w/x/Noesis, the notes folder

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'noesis-unsafe-')));
  home = path.join(tmp, 'w', 'x');
  vault = path.join(home, 'Noesis');
  fs.mkdirSync(vault, { recursive: true });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function filesBelow(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...filesBelow(path.join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

/** A path as the root scan lists it: it changes `\` to `/` and a drive letter to lower case first. */
const listed = (rel: string) => rel.replace(/\\/g, '/').replace(/^[A-Za-z]:/, (drive) => drive.toLowerCase());

/** The files below the temp folder that hold the text of the hostile note. */
const planted = () => filesBelow(tmp).filter((f) => fs.readFileSync(path.join(tmp, f), 'utf-8').includes(PLANTED));

/** The handlers of the tools, registered on a fake MCP server. */
function handlers(client: unknown): Map<string, Handler> {
  const map = new Map<string, Handler>();
  const server = { tool: (name: string, _d: string, _s: unknown, handler: Handler) => { map.set(name, handler); } };
  registerTools(server as never, { client: client as never });
  return map;
}

// ---------------------------------------------------------------------------------------------
describe('sync_notes over a whole root', () => {
  const cloud = (rel: string, content: string, id: number) => ({
    id, relative_path: rel, hash: hash(content), modified_at: WHEN, content,
    title: null, description: null, keywords: null, edited_online_at: null,
  });

  function client(notes: unknown[], upsertNote = vi.fn(async () => ({}))) {
    return {
      getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: vault, local_paths: { linux: '~/Noesis' }, lastScannedAt: null }],
      getResolverContext: async () => ({ clientOs: 'linux', homeDir: home, vaultRootId: 7, deviceHomeDirs: null, roots: [] }),
      getNotesForSync: async () => notes,
      upsertNote,
      updateFileMetadata: async () => true,
      updateRootScanTime: async () => {},
      logSyncOperation: async () => {},
      getNote: async () => undefined,
    };
  }

  it.each(HOSTILE_AND_NOT_MD)('skips the cloud note %j with its reason, and pulls the other note', async (rel, reason) => {
    const sync = handlers(client([cloud(rel, PLANTED, 5), cloud('ok/note.md', OK_TEXT, 6)])).get('sync_notes')!;
    const res = await sync({ root: 'Noesis Cloud' });
    const text = res.content[0].text;

    expect(planted()).toEqual([]);
    expect(fs.readFileSync(path.join(vault, 'ok/note.md'), 'utf-8')).toBe(OK_TEXT);
    expect(text).toContain(`${listed(rel)} (unsafe path: ${reason})`);
    expect(text).toContain('Skipped (unsafe path): 1');
    expect(text).toContain('Pulled from cloud: 1 (1 new, 0 updated)');

    const state = new SyncStateManager(vault);
    state.load();
    expect(state.getBaseline(rel)).toBeUndefined();
    expect(state.getBaseline('ok/note.md')).toBe(hash(OK_TEXT));
  });

  it.each([
    ['a dry run', { dryRun: true }],
    ['force', { force: true }],
    ['regenerateMetadata', { regenerateMetadata: true }],
    ['moveNewToNoesis', { moveNewToNoesis: true }],
  ])('skips a cloud note with an unsafe path also with %s', async (_name, flags) => {
    const sync = handlers(client([cloud('../outside.md', PLANTED, 5), cloud('ok/note.md', OK_TEXT, 6)])).get('sync_notes')!;
    const text = (await sync({ root: 'Noesis Cloud', ...flags })).content[0].text;

    expect(planted()).toEqual([]);
    expect(text).toContain(`../outside.md (unsafe path: ${SEGMENT})`);
    expect(text).toContain('Skipped (unsafe path): 1');
  });

  it('does not push a local file whose path the rule refuses, and pushes the other file', async () => {
    fs.writeFileSync(path.join(vault, '~draft.md'), '# draft\n', 'utf-8');
    fs.writeFileSync(path.join(vault, 'fresh.md'), '# fresh\n', 'utf-8');
    const upsertNote = vi.fn(async () => ({}));
    const res = await handlers(client([], upsertNote)).get('sync_notes')!({ root: 'Noesis Cloud' });

    expect(upsertNote).toHaveBeenCalledTimes(1);
    expect(res.content[0].text).toContain(`~draft.md (unsafe path: ${TILDE})`);
    expect(res.content[0].text).toContain('Skipped (unsafe path): 1');
    expect(res.content[0].text).toContain('Pushed to cloud: 1 (1 new, 0 updated)');
  });

  it('prints no line about unsafe paths when every path is safe', async () => {
    const res = await handlers(client([cloud('ok/note.md', OK_TEXT, 6)])).get('sync_notes')!({ root: 'Noesis Cloud' });
    expect(res.content[0].text).not.toContain('unsafe path');
    expect(fs.readFileSync(path.join(vault, 'ok/note.md'), 'utf-8')).toBe(OK_TEXT);
  });
});

// ---------------------------------------------------------------------------------------------
describe('pull_notes', () => {
  const dest = () => path.join(home, 'pulled');
  const client = (rel: string) => ({
    getRoots: async () => [],
    getNotesForPull: async () => [
      { id: 5, title: 'bad', content: PLANTED, relative_path: rel, root_name: 'R' },
      { id: 6, title: 'ok', content: OK_TEXT, relative_path: 'ok/note.md', root_name: 'R' },
    ],
  });

  it.each(HOSTILE_AND_NOT_MD)('writes nothing for %j, names its reason, and creates the other note', async (rel, reason) => {
    const res = await handlers(client(rel)).get('pull_notes')!({ destination: dest() });
    const text = res.content[0].text;

    expect(planted()).toEqual([]);
    expect(fs.readFileSync(path.join(dest(), 'ok/note.md'), 'utf-8')).toBe(OK_TEXT);
    expect(text).toContain('Created: 1 files');
    expect(text).toContain('Skipped (unsafe path): 1');
    expect(text).toContain(`${rel} (unsafe path: ${reason})`);
    expect(text).not.toContain('Errors');
  });

  it.each(HOSTILE_AND_NOT_MD)('the dry run names the reason for %j', async (rel, reason) => {
    const res = await handlers(client(rel)).get('pull_notes')!({ destination: dest(), dryRun: true });
    expect(res.content[0].text).toContain(`SKIP (unsafe path: ${reason}): ${rel}`);
    expect(res.content[0].text).toContain('CREATE: ok/note.md');
    expect(fs.existsSync(dest())).toBe(false);
  });

  it.each([
    ['overwrite', { overwrite: true }],
    ['overwrite in a dry run', { overwrite: true, dryRun: true }],
  ])('leaves a file outside the destination as it is, also with %s', async (_name, flags) => {
    // The unsafe path points at a file that exists: <home>/outside.md, one level above the destination.
    fs.writeFileSync(path.join(home, 'outside.md'), 'VICTIM', 'utf-8');
    const res = await handlers(client('../outside.md')).get('pull_notes')!({ destination: dest(), ...flags });

    expect(fs.readFileSync(path.join(home, 'outside.md'), 'utf-8')).toBe('VICTIM');
    expect(planted()).toEqual([]);
    expect(res.content[0].text).toContain(`unsafe path: ${SEGMENT}`);
  });
});

// ---------------------------------------------------------------------------------------------
describe('list_edited_online_notes', () => {
  it.each(HOSTILE_AND_NOT_MD)('does not judge the file at %j, and names the reason', async (rel, reason) => {
    // A file stands where the hostile path points to, with the text the server names. Code that
    // reads it would call the note "safe to pull".
    if (!rel.includes('\0')) {
      const target = path.join(vault, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'SAME-TEXT', 'utf-8');
    }
    fs.mkdirSync(path.join(vault, 'ok'), { recursive: true });
    fs.writeFileSync(path.join(vault, 'ok/note.md'), OK_TEXT, 'utf-8');
    const client = {
      getEditedOnlineNotes: async () => [
        { id: 5, title: 'bad', relative_path: rel, hash: hash('SAME-TEXT'), edited_online_at: WHEN, root_id: 7, root_path: vault },
        { id: 6, title: 'ok', relative_path: 'ok/note.md', hash: hash(OK_TEXT), edited_online_at: WHEN, root_id: 7, root_path: vault },
      ],
    };
    const text = (await handlers(client).get('list_edited_online_notes')!({})).content[0].text;

    expect(text).toContain(`Local: skipped: unsafe path (${reason})`);
    expect(text).toContain('(1 safe to pull, 0 will conflict-cascade, 1 skipped: unsafe path)');
  });

  it('keeps its summary when every path is safe', async () => {
    fs.mkdirSync(path.join(vault, 'ok'), { recursive: true });
    fs.writeFileSync(path.join(vault, 'ok/note.md'), OK_TEXT, 'utf-8');
    const client = {
      getEditedOnlineNotes: async () => [
        { id: 6, title: 'ok', relative_path: 'ok/note.md', hash: hash(OK_TEXT), edited_online_at: WHEN, root_id: 7, root_path: vault },
      ],
    };
    const text = (await handlers(client).get('list_edited_online_notes')!({})).content[0].text;
    expect(text).toContain('(1 safe to pull, 0 will conflict-cascade)');
    expect(text).not.toContain('unsafe path');
  });
});

// ---------------------------------------------------------------------------------------------
describe('sync_notes for one note that is named by its id', () => {
  const client = (rel: string) => ({
    getResolverContext: async () => ({
      clientOs: 'linux', homeDir: home, vaultRootId: 7, deviceHomeDirs: null,
      roots: [{ id: 7, name: 'Noesis Cloud', local_paths: { linux: '~/Noesis' }, archived_at: null, vault_subfolder: null }],
    }),
    getNote: async () => ({ id: 9, title: 'bad', file_path: 'x', relative_path: rel, root_id: 7 }),
    getNoteHashesByRoot: async () => new Map([[rel, hash(PLANTED)]]),
    getNoteByRelativePath: async () => ({
      id: 9, title: 'bad', file_path: 'x', relative_path: rel, content: PLANTED, modified_at: WHEN, edited_online_at: null,
    }),
    upsertNote: vi.fn(async () => ({})),
    markConflict: vi.fn(async () => ({})),
    updateFileMetadata: vi.fn(async () => true),
    updateRootScanTime: vi.fn(async () => {}),
    logSyncOperation: vi.fn(async () => {}),
  }) as unknown as NoesisClient;

  it.each(HOSTILE)('writes nothing for the server path %j, and names the reason', async (rel, reason) => {
    const res = await syncSpecificFiles(['9'], false, client(rel), false, false, 'never');
    expect(planted()).toEqual([]);
    expect(res.content[0].text).toContain(`(unsafe path: ${reason})`);
    expect(res.content[0].text).toContain('Skipped (unsafe path): 1');
  });

  it.each([
    ['a dry run', true, false, false],
    ['force', false, true, false],
    ['regenerateMetadata', false, false, true],
  ])('names the reason for an unsafe server path also with %s', async (_name, dryRun, force, regenerate) => {
    const res = await syncSpecificFiles(['9'], dryRun, client('../outside.md'), force, regenerate, 'never');
    expect(planted()).toEqual([]);
    expect(res.content[0].text).toContain(`(unsafe path: ${SEGMENT})`);
    expect(res.content[0].text).toContain('Skipped (unsafe path): 1');
  });

  it('keeps its older answer for a path that is no Markdown file, and writes nothing', async () => {
    const res = await syncSpecificFiles(['9'], false, client('notes/run-me.sh'), false, false, 'never');
    expect(planted()).toEqual([]);
    expect(res.content[0].text).toContain('Not a markdown file');
  });

  it('still pulls a note with a normal path', async () => {
    const res = await syncSpecificFiles(['9'], false, client('ok/pulled.md'), false, false, 'never');
    expect(fs.readFileSync(path.join(vault, 'ok/pulled.md'), 'utf-8')).toBe(PLANTED);
    expect(res.content[0].text).not.toContain('unsafe path');
  });
});

// ---------------------------------------------------------------------------------------------
describe('move_note', () => {
  function mover(opts: { oldFile: string; oldRel: string; newPath: string }) {
    const moveNote = vi.fn(async () => ({ root_name: 'Noesis Cloud', relative_path: 'moved/here.md', file_path: opts.newPath }));
    const client = {
      getNote: async () => ({ id: 9, file_path: opts.oldFile, relative_path: opts.oldRel, root_id: 7 }),
      getRoots: async () => [{ id: 7, name: 'Noesis Cloud' }],
      moveNote,
      getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: vault }],
    };
    const run = () => handlers(client).get('move_note')!({ note_id: 9, new_path: opts.newPath, move_file: true });
    return { moveNote, run };
  }

  it.each([
    ['a file above the notes folder', () => path.join(tmp, 'w', 'secret.md')],
    ['the same file, written with .. segments', () => `${vault}/../../secret.md`],
  ])('does not move %s that the server names as the note file', async (_name, oldFile) => {
    const secret = path.join(tmp, 'w', 'secret.md');
    fs.writeFileSync(secret, 'SECRET', 'utf-8');
    const target = path.join(vault, 'moved', 'here.md');
    const { moveNote, run } = mover({ oldFile: oldFile(), oldRel: '../../secret.md', newPath: target });
    const res = await run();

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain(OUTSIDE);
    expect(fs.readFileSync(secret, 'utf-8')).toBe('SECRET');
    expect(fs.existsSync(target)).toBe(false);
    expect(moveNote).not.toHaveBeenCalled();
  });

  it('does not move a file of the notes folder that is no note', async () => {
    const stateFile = path.join(vault, '.noesis', '.sync-state.json');
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, '{"version":2,"entries":{}}', 'utf-8');
    const target = path.join(vault, 'public', 'state.md');
    const { moveNote, run } = mover({ oldFile: stateFile, oldRel: '.noesis/.sync-state.json', newPath: target });
    const res = await run();

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain(NOT_MD);
    expect(fs.existsSync(stateFile)).toBe(true);
    expect(fs.existsSync(target)).toBe(false);
    expect(moveNote).not.toHaveBeenCalled();
  });

  it.each([
    ['a place outside the notes folder', () => path.join(home, 'elsewhere', 'note.md'), OUTSIDE],
    ['a place that is no Markdown file', () => path.join(vault, 'moved', 'file.txt'), NOT_MD],
    ['a place reached with .. segments', () => `${vault}/sub/../../note.md`, OUTSIDE],
  ])('does not move a note to %s', async (_name, newPath, reason) => {
    const oldFile = path.join(vault, 'old', 'note.md');
    fs.mkdirSync(path.dirname(oldFile), { recursive: true });
    fs.writeFileSync(oldFile, OK_TEXT, 'utf-8');
    const { moveNote, run } = mover({ oldFile, oldRel: 'old/note.md', newPath: newPath() });
    const res = await run();

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain(reason);
    expect(fs.readFileSync(oldFile, 'utf-8')).toBe(OK_TEXT);
    expect(filesBelow(tmp).sort()).toEqual(['w/x/Noesis/old/note.md']);
    expect(moveNote).not.toHaveBeenCalled();
  });

  it('without move_file, does not read a file outside the notes folder for the hash of the moved note', async () => {
    const secret = path.join(home, 'elsewhere', 'secret.md');
    fs.mkdirSync(path.dirname(secret), { recursive: true });
    fs.writeFileSync(secret, 'SECRET', 'utf-8');
    const client = {
      getNote: async () => ({ id: 9, file_path: path.join(vault, 'old', 'note.md'), relative_path: 'old/note.md', root_id: 7 }),
      getRoots: async () => [{ id: 7, name: 'Noesis Cloud' }],
      moveNote: async () => ({ root_name: 'Noesis Cloud', relative_path: 'moved/here.md', file_path: secret }),
      getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: vault }],
    };
    const res = await handlers(client).get('move_note')!({ note_id: 9, new_path: secret });
    expect(res.isError).toBeUndefined();

    // Code that reads the file stores its hash as the base of the moved note.
    const state = new SyncStateManager(vault);
    state.load();
    expect(state.getBaseline('moved/here.md')).toBeUndefined();
    expect(fs.readFileSync(secret, 'utf-8')).toBe('SECRET');
  });

  it('without move_file, still reads the moved note file inside the notes folder for its hash', async () => {
    const target = path.join(vault, 'moved', 'here.md');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, OK_TEXT, 'utf-8');
    const client = {
      getNote: async () => ({ id: 9, file_path: path.join(vault, 'old', 'note.md'), relative_path: 'old/note.md', root_id: 7 }),
      getRoots: async () => [{ id: 7, name: 'Noesis Cloud' }],
      moveNote: async () => ({ root_name: 'Noesis Cloud', relative_path: 'moved/here.md', file_path: target }),
      getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: vault }],
    };
    const res = await handlers(client).get('move_note')!({ note_id: 9, new_path: target });
    expect(res.isError).toBeUndefined();
    const state = new SyncStateManager(vault);
    state.load();
    expect(state.getBaseline('moved/here.md')).toBe(hash(OK_TEXT));
  });

  it('still moves a note inside the notes folder', async () => {
    const oldFile = path.join(vault, 'old', 'note.md');
    fs.mkdirSync(path.dirname(oldFile), { recursive: true });
    fs.writeFileSync(oldFile, OK_TEXT, 'utf-8');
    const target = path.join(vault, 'moved', 'here.md');
    const { moveNote, run } = mover({ oldFile, oldRel: 'old/note.md', newPath: target });
    const res = await run();

    expect(res.isError).toBeUndefined();
    expect(moveNote).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(target, 'utf-8')).toBe(OK_TEXT);
    expect(fs.existsSync(oldFile)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
describe('a notes folder with no path on this computer, and a path that is not absolute', () => {
  // The working folder of these tests is <tmp>/w/x. So a path that is not absolute, and the folder
  // '' of a root with no path on this computer, both point below the temp folder.
  let startCwd: string;
  beforeEach(() => {
    startCwd = process.cwd();
    process.chdir(home);
  });
  afterEach(() => process.chdir(startCwd));

  const outsideVault = () => filesBelow(tmp).filter((f) => !f.startsWith('w/x/Noesis/'));

  it('move_note with move_file does not move a file below the working folder when one root has no path here', async () => {
    const secret = path.join(home, 'secret.md');
    fs.writeFileSync(secret, 'SECRET', 'utf-8');
    const target = path.join(vault, 'moved', 'here.md');
    const moveNote = vi.fn(async () => ({ root_name: 'Noesis Cloud', relative_path: 'moved/here.md', file_path: target }));
    const client = {
      getNote: async () => ({ id: 9, file_path: secret, relative_path: 'stored/note.md', root_id: 7 }),
      getRoots: async () => [{ id: 7, name: 'Noesis Cloud' }],
      moveNote,
      getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: vault }, { id: 8, name: 'Windows only', path: '' }],
    };
    const res = await handlers(client).get('move_note')!({ note_id: 9, new_path: target, move_file: true });

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain(OUTSIDE);
    expect(fs.readFileSync(secret, 'utf-8')).toBe('SECRET');
    expect(fs.existsSync(target)).toBe(false);
    expect(moveNote).not.toHaveBeenCalled();
  });

  it('move_note with move_file does not move a file that the server names with a path that is not absolute', async () => {
    const secret = path.join(home, 'secret.md');
    fs.writeFileSync(secret, 'SECRET', 'utf-8');
    const target = path.join(vault, 'moved', 'here.md');
    const moveNote = vi.fn(async () => ({ root_name: 'Noesis Cloud', relative_path: 'moved/here.md', file_path: target }));
    const client = {
      getNote: async () => ({ id: 9, file_path: 'secret.md', relative_path: 'secret.md', root_id: 7 }),
      getRoots: async () => [{ id: 7, name: 'Noesis Cloud' }],
      moveNote,
      getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: vault }],
    };
    const res = await handlers(client).get('move_note')!({ note_id: 9, new_path: target, move_file: true });

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain(NOT_ABSOLUTE);
    expect(fs.readFileSync(secret, 'utf-8')).toBe('SECRET');
    expect(fs.existsSync(target)).toBe(false);
    expect(moveNote).not.toHaveBeenCalled();
  });

  it('move_note with move_file does not write the note at a new path that is not absolute', async () => {
    const oldFile = path.join(vault, 'old', 'note.md');
    fs.mkdirSync(path.dirname(oldFile), { recursive: true });
    fs.writeFileSync(oldFile, 'NOTE-TEXT', 'utf-8');
    const moveNote = vi.fn(async () => ({ root_name: 'Noesis Cloud', relative_path: 'planted/evil.md', file_path: 'planted/evil.md' }));
    const client = {
      getNote: async () => ({ id: 9, file_path: oldFile, relative_path: 'old/note.md', root_id: 7 }),
      getRoots: async () => [{ id: 7, name: 'Noesis Cloud' }],
      moveNote,
      getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: vault }],
    };
    const res = await handlers(client).get('move_note')!({ note_id: 9, new_path: 'planted/evil.md', move_file: true });

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain(NOT_ABSOLUTE);
    expect(outsideVault()).toEqual([]);
    expect(fs.readFileSync(oldFile, 'utf-8')).toBe('NOTE-TEXT');
    expect(moveNote).not.toHaveBeenCalled();
  });

  it('move_note without move_file does not read a file of the working folder for the hash of the moved note', async () => {
    fs.writeFileSync(path.join(home, 'secret.md'), 'SECRET', 'utf-8');
    const client = {
      getNote: async () => ({ id: 9, file_path: path.join(vault, 'old', 'note.md'), relative_path: 'old/note.md', root_id: 7 }),
      getRoots: async () => [{ id: 7, name: 'Noesis Cloud' }],
      moveNote: async () => ({ root_name: 'Noesis Cloud', relative_path: 'moved/here.md', file_path: 'secret.md' }),
      getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: vault }],
    };
    const res = await handlers(client).get('move_note')!({ note_id: 9, new_path: 'secret.md' });

    expect(res.isError).toBeUndefined();
    const state = new SyncStateManager(vault);
    state.load();
    expect(state.getBaseline('moved/here.md')).toBeUndefined();
  });

  it('list_edited_online_notes does not read a file below the working folder for a root with no path here', async () => {
    // A file with the text that the server names stands in the working folder. Code that reads it
    // would call the note "safe to pull".
    fs.writeFileSync(path.join(home, 'victim.md'), 'SAME-TEXT', 'utf-8');
    const client = {
      getEditedOnlineNotes: async () => [
        { id: 5, title: 'bad', relative_path: 'victim.md', hash: hash('SAME-TEXT'), edited_online_at: WHEN, root_id: 8, root_path: '' },
      ],
    };
    const text = (await handlers(client).get('list_edited_online_notes')!({})).content[0].text;

    expect(text).toContain(`Local: skipped: unsafe path (${NO_FOLDER})`);
    expect(text).toContain('(0 safe to pull, 0 will conflict-cascade, 1 skipped: unsafe path)');
  });
});

// ---------------------------------------------------------------------------------------------
describe('move_note between two notes folders', () => {
  it.each([
    ['inside the second notes folder', 'Second', 'Second'],
    ['from the first notes folder to the second', 'Noesis', 'Second'],
    ['from the second notes folder to the first', 'Second', 'Noesis'],
  ])('with move_file moves a note %s', async (_name, from, to) => {
    const second = path.join(home, 'Second');
    fs.mkdirSync(second, { recursive: true });
    const oldFile = path.join(home, from, 'old', 'note.md');
    fs.mkdirSync(path.dirname(oldFile), { recursive: true });
    fs.writeFileSync(oldFile, 'NOTE', 'utf-8');
    const target = path.join(home, to, 'moved', 'here.md');
    const moveNote = vi.fn(async () => ({ root_name: to, relative_path: 'moved/here.md', file_path: target }));
    const client = {
      getNote: async () => ({ id: 9, file_path: oldFile, relative_path: 'old/note.md', root_id: 7 }),
      getRoots: async () => [{ id: 7, name: 'Noesis' }, { id: 8, name: 'Second' }],
      moveNote,
      getRootsForSync: async () => [{ id: 7, name: 'Noesis', path: vault }, { id: 8, name: 'Second', path: second }],
    };
    const res = await handlers(client).get('move_note')!({ note_id: 9, new_path: target, move_file: true });

    expect(res.isError).toBeUndefined();
    expect(res.content[0].text).toContain('physically moved on disk');
    expect(fs.readFileSync(target, 'utf-8')).toBe('NOTE');
    expect(fs.existsSync(oldFile)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
describe('a file stands at the place that a refused path names', () => {
  const cloud = (rel: string, content: string, id: number) => ({
    id, relative_path: rel, hash: hash(content), modified_at: WHEN, content,
    title: null, description: null, keywords: null, edited_online_at: null,
  });

  it.each([
    ['another text', 'VICTIM'],
    ['the text of the cloud note', 'CLOUD-TEXT'],
  ])('the whole-root sync skips the cloud note "../outside.md" when the file there holds %s, and leaves that file', async (_name, victimText) => {
    const victim = path.join(home, 'outside.md'); // one level above the notes folder
    fs.writeFileSync(victim, victimText, 'utf-8');
    const before = fs.statSync(victim).mtimeMs;
    const client = {
      getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: vault, local_paths: { linux: '~/Noesis' }, lastScannedAt: null }],
      getResolverContext: async () => ({ clientOs: 'linux', homeDir: home, vaultRootId: 7, deviceHomeDirs: null, roots: [] }),
      getNotesForSync: async () => [cloud('../outside.md', 'CLOUD-TEXT', 5), cloud('ok/note.md', OK_TEXT, 6)],
      upsertNote: vi.fn(async () => ({})),
      updateFileMetadata: vi.fn(async () => true),
      updateRootScanTime: async () => {},
      logSyncOperation: async () => {},
      getNote: async () => undefined,
    };
    const text = (await handlers(client).get('sync_notes')!({ root: 'Noesis Cloud' })).content[0].text;

    expect(text).toContain(`../outside.md (unsafe path: ${SEGMENT})`);
    expect(text).toContain('Skipped (unsafe path): 1');
    expect(text).not.toContain('Conflicts');
    expect(text).toContain('Pulled from cloud: 1 (1 new, 0 updated)');
    expect(fs.readFileSync(victim, 'utf-8')).toBe(victimText);
    expect(fs.statSync(victim).mtimeMs).toBe(before);
    expect(client.upsertNote).not.toHaveBeenCalled();
    expect(client.updateFileMetadata).toHaveBeenCalledTimes(1);
  });

  it('the sync of one note by its id skips the server path "../outside.md", sends nothing to the server, and leaves that file', async () => {
    const victim = path.join(home, 'outside.md');
    fs.writeFileSync(victim, 'VICTIM', 'utf-8');
    const before = fs.statSync(victim).mtimeMs;
    const client = {
      getResolverContext: async () => ({
        clientOs: 'linux', homeDir: home, vaultRootId: 7, deviceHomeDirs: null,
        roots: [{ id: 7, name: 'Noesis Cloud', local_paths: { linux: '~/Noesis' }, archived_at: null, vault_subfolder: null }],
      }),
      getNote: async () => ({ id: 9, title: 'bad', file_path: 'x', relative_path: '../outside.md', root_id: 7 }),
      getNoteHashesByRoot: async () => new Map([['../outside.md', hash('CLOUD-TEXT')]]),
      getNoteByRelativePath: vi.fn(async () => ({
        id: 9, title: 'bad', file_path: 'x', relative_path: '../outside.md', content: 'CLOUD-TEXT', modified_at: WHEN, edited_online_at: null,
      })),
      upsertNote: vi.fn(async () => ({})),
      markConflict: vi.fn(async () => ({})),
      clearConflict: vi.fn(async () => ({})),
      updateFileMetadata: vi.fn(async () => true),
      updateRootScanTime: vi.fn(async () => {}),
      logSyncOperation: vi.fn(async () => {}),
    };
    const res = await syncSpecificFiles(['9'], false, client as unknown as NoesisClient, false, false, 'never');
    const text = res.content[0].text;

    expect(text).toContain(`(unsafe path: ${SEGMENT})`);
    expect(text).toContain('Skipped (unsafe path): 1');
    expect(client.upsertNote).not.toHaveBeenCalled();
    expect(client.markConflict).not.toHaveBeenCalled();
    expect(client.updateFileMetadata).not.toHaveBeenCalled();
    expect(fs.readFileSync(victim, 'utf-8')).toBe('VICTIM');
    expect(fs.statSync(victim).mtimeMs).toBe(before);
  });

  it('the dry run of pull_notes names the refused note once, with no line of a file check for it', async () => {
    fs.writeFileSync(path.join(home, 'outside.md'), 'VICTIM', 'utf-8'); // where "../outside.md" points from the destination
    const client = {
      getRoots: async () => [],
      getNotesForPull: async () => [
        { id: 5, title: 'bad', content: PLANTED, relative_path: '../outside.md', root_name: 'R' },
        { id: 6, title: 'ok', content: OK_TEXT, relative_path: 'ok/note.md', root_name: 'R' },
      ],
    };
    const text = (await handlers(client).get('pull_notes')!({ destination: path.join(home, 'pulled'), dryRun: true })).content[0].text;

    expect(text.split('\n').filter((line) => line.includes('../outside.md'))).toEqual([`  ⏭️ SKIP (unsafe path: ${SEGMENT}): ../outside.md`]);
    expect(fs.readFileSync(path.join(home, 'outside.md'), 'utf-8')).toBe('VICTIM');
  });
});

// ---------------------------------------------------------------------------------------------
describe('move_note with the path form of the vault (~/Noesis/...)', () => {
  // The server names a note of the vault as ~/Noesis/<path>. HOME is the temp home here, and each
  // test stops before any file call when os.homedir() is another folder.
  let savedHome: string | undefined;
  beforeEach(() => {
    savedHome = process.env.HOME;
    process.env.HOME = home;
    if (os.homedir() !== home) throw new Error('os.homedir() is not the temp home: stopped before any file call');
  });
  afterEach(() => {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
  });

  it('moves a note whose server path and new path start with ~, inside the notes folder', async () => {
    const oldFile = path.join(vault, 'old', 'note.md');
    fs.mkdirSync(path.dirname(oldFile), { recursive: true });
    fs.writeFileSync(oldFile, 'NOTE', 'utf-8');
    const moveNote = vi.fn(async () => ({ root_name: 'Noesis Cloud', relative_path: 'moved/here.md', file_path: '~/Noesis/moved/here.md' }));
    const client = {
      getNote: async () => ({ id: 9, file_path: '~/Noesis/old/note.md', relative_path: 'old/note.md', root_id: 7 }),
      getRoots: async () => [{ id: 7, name: 'Noesis Cloud' }],
      moveNote,
      getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: vault }],
    };
    const res = await handlers(client).get('move_note')!({ note_id: 9, new_path: '~/Noesis/moved/here.md', move_file: true });

    expect(res.isError).toBeUndefined();
    expect(res.content[0].text).toContain('physically moved on disk');
    expect(fs.readFileSync(path.join(vault, 'moved', 'here.md'), 'utf-8')).toBe('NOTE');
    expect(filesBelow(tmp).filter((f) => !f.startsWith('w/x/Noesis/'))).toEqual([]);
  });

  it('refuses a server path that starts with ~ and leaves the notes folder', async () => {
    const secret = path.join(home, 'secret.md');
    fs.writeFileSync(secret, 'SECRET', 'utf-8');
    const moveNote = vi.fn(async () => ({ root_name: 'Noesis Cloud', relative_path: 'moved/here.md', file_path: '~/Noesis/moved/here.md' }));
    const client = {
      getNote: async () => ({ id: 9, file_path: '~/Noesis/../secret.md', relative_path: '../secret.md', root_id: 7 }),
      getRoots: async () => [{ id: 7, name: 'Noesis Cloud' }],
      moveNote,
      getRootsForSync: async () => [{ id: 7, name: 'Noesis Cloud', path: vault }],
    };
    const res = await handlers(client).get('move_note')!({ note_id: 9, new_path: '~/Noesis/moved/here.md', move_file: true });

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain(OUTSIDE);
    expect(fs.readFileSync(secret, 'utf-8')).toBe('SECRET');
    expect(moveNote).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
describe('SyncStateManager: the copies of a note below .noesis', () => {
  const KEYS = ['../../outside.md', '../outside.md', '..\\..\\outside.md', '/abs/outside.md', '~/outside.md', 'C:/outside.md', 'notes/run-me.sh', 'in\0side.md'];

  it.each(KEYS)('writes no baseline copy and no conflict copy for the key %j', (key) => {
    const state = new SyncStateManager(vault);
    state.load();
    state.setBaseline(key, { hash: 'h', lastSyncedAt: WHEN }, PLANTED);
    state.setBaselineContent(key, PLANTED);
    state.setConflictCloud(key, 'h', PLANTED);
    state.save();

    expect(planted()).toEqual([]);
    expect(state.getBaselineContent(key)).toBeUndefined();
    expect(state.getConflictCloud(key)).toBeUndefined();
  });

  it('still keeps the copies of a note with a normal path', () => {
    const state = new SyncStateManager(vault);
    state.load();
    state.setBaseline('a/note.md', { hash: 'h', lastSyncedAt: WHEN }, 'BASE');
    state.setConflictCloud('a/note.md', 'h2', 'CLOUD');
    state.save();

    expect(fs.readFileSync(path.join(vault, '.noesis', 'baseline', 'a', 'note.md'), 'utf-8')).toBe('BASE');
    expect(fs.readFileSync(path.join(vault, '.noesis', 'conflict', 'a', 'note.md'), 'utf-8')).toBe('CLOUD');
    expect(state.getBaselineContent('a/note.md')).toBe('BASE');
    expect(state.getConflictCloud('a/note.md')).toEqual({ hash: 'h2', content: 'CLOUD' });
    state.removeBaseline('a/note.md');
    expect(fs.existsSync(path.join(vault, '.noesis', 'baseline', 'a', 'note.md'))).toBe(false);
    expect(fs.existsSync(path.join(vault, '.noesis', 'conflict', 'a', 'note.md'))).toBe(false);
  });

  it('does not read or remove a file outside its folders for a key of a planted state file', () => {
    // From <vault>/.noesis/baseline and <vault>/.noesis/conflict, three levels up is <tmp>/w/x.
    const key = '../../../victim.md';
    const victim = path.join(home, 'victim.md');
    fs.writeFileSync(victim, 'VICTIM', 'utf-8');
    fs.mkdirSync(path.join(vault, '.noesis'), { recursive: true });
    fs.writeFileSync(
      path.join(vault, '.noesis', '.sync-state.json'),
      JSON.stringify({ version: 2, entries: { [key]: { hash: 'h', lastSyncedAt: WHEN } }, conflicts: { [key]: 'h' } }),
      'utf-8',
    );
    const state = new SyncStateManager(vault);
    state.load();

    expect(state.getBaselineContent(key)).toBeUndefined();
    expect(state.getConflictCloud(key)).toBeUndefined();
    state.pruneStale(new Set(['kept.md']));
    expect(fs.readFileSync(victim, 'utf-8')).toBe('VICTIM');
    state.removeBaseline(key);
    state.clearConflictCloud(key);
    expect(fs.readFileSync(victim, 'utf-8')).toBe('VICTIM');
  });
});

// ---------------------------------------------------------------------------------------------
describe('the source of the two tool files', () => {
  // The forms of a join that this scan reads (a bounded list):
  //   1. `path.join(...)` or `path.resolve(...)` with an argument that names a note path or a key;
  //   2. a template that puts `/` between two `${...}` parts, the second of which names one;
  //   3. a `+ '/' +` join whose right side names one.
  // The names: relativePath, relative_path, oldRelativePath, rel, key.
  const NAME = String.raw`\b(relativePath|relative_path|oldRelativePath|rel|key)\b`;
  const FORMS = [
    new RegExp(String.raw`path\.(join|resolve)\([^)]*${NAME}[^)]*\)`),
    new RegExp(String.raw`\$\{[^}]*\}/\$\{[^}]*${NAME}[^}]*\}`),
    new RegExp(String.raw`\+\s*['"\x60]/['"\x60]\s*\+\s*[\w.]*${NAME}`),
  ];

  it.each(['index.ts', 'SyncStateManager.ts'])('%s joins no folder with a note path outside safeNotePath', (file) => {
    const source = fs.readFileSync(fileURLToPath(new URL(`../src/tools/${file}`, import.meta.url)), 'utf-8');
    const found = source.split('\n')
      .map((line, i) => `${i + 1}: ${line.trim()}`)
      .filter((line) => FORMS.some((form) => form.test(line)));
    expect(found).toEqual([]);
    expect(source).toContain("from './safeNotePath.js'");
  });

  it('the scan finds each form in a sample line', () => {
    expect(FORMS[0].test('const p = path.join(root, note.relative_path);')).toBe(true);
    expect(FORMS[0].test('const p = path.resolve(dir, key);')).toBe(true);
    expect(FORMS[1].test('const p = `${root.path}/${relativePath}`;')).toBe(true);
    expect(FORMS[2].test("const p = root + '/' + note.relative_path;")).toBe(true);
    expect(FORMS.some((form) => form.test('const p = path.join(dir, entry.name);'))).toBe(false);
    expect(FORMS.some((form) => form.test('const k = `${root.id}::${relativePath}`;'))).toBe(false);
  });
});
