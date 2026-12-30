/**
 * startNote of scripts/coord-start.mjs (TCK-2125): a Claude Code session in a folder that exists already, for a ticket
 * that changes notes and no code. Other sessions can run in that folder, so the new one is found by its name too, and
 * its record goes into the caller's folder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// @ts-expect-error a script without types
import { startNote, takeStartLock } from '../scripts/coord-start.mjs';

let home: string;
let saved: string | undefined;
let now: number;
const dir = () => path.join(home, 'coord', 'spaces', 'refine-note');
/** The records in the folder that the Chiefs of every other space list. */
const besides = () => { try { return fs.readdirSync(path.join(home, 'coord', 'started')); } catch { return []; } };
const record = (key: string) => { try { return JSON.parse(fs.readFileSync(path.join(dir(), 'started', `${key}.json`), 'utf8')); } catch { return null; } };

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'start-note-')));
  saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  now = Date.parse('2026-12-27T10:00:00Z');
});
afterEach(() => {
  expect(besides(), 'no record beside another Chief\'s').toEqual([]);
  if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = saved;
  fs.rmSync(home, { recursive: true, force: true });
});

describe('startNote (coord-start.mjs)', () => {
  const start = (over: object = {}, args: object = {}) => {
    const typed: string[] = [];
    const folder = path.join(home, 'work');
    fs.mkdirSync(folder, { recursive: true });
    fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
    const pane = '────────────────────\n❯ \n────────────────────\n';
    const d = {
      configDir: () => home, now: () => now, sleep: async (ms: number) => { now += ms; }, alive: () => true, ps: () => null, ttyOf: () => '/dev/ttys009', platform: 'darwin',
      iterm: { open: (_t: string, title: string, line: string) => { typed.push(title, line); return `uid-1${String.fromCharCode(31)}/dev/ttys010`; }, pane: () => pane, key: () => 'sent' }, ...over,
    };
    return startNote({ ticket: 'TCK-12', folder, prompt: '/noesis-refine-ticket TCK-12', claudeArgs: ['--dangerously-skip-permissions'], dir: path.join(dir(), 'started'), by: 'chief-1', selfPid: 5, extra: { case: 'F1', notes: [7] }, ...args }, d).then((r: Record<string, unknown>) => ({ r, typed, folder }));
  };
  const session = (pid: number, name: string, startedAt: number, cwd = path.join(home, 'work')) => {
    fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(home, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: `sid-${pid}`, cwd, name, startedAt, status: 'busy' }));
  };

  it('opens a named tab in the folder and finds the session by its name too, because others run in the same folder', async () => {
    fs.mkdirSync(path.join(home, 'work'), { recursive: true });
    session(200, 'my own work', now + 1000);
    session(201, 'tck-12', now);
    const { r, typed, folder } = await start();
    expect(r).toMatchObject({ started: true, sessionId: 'sid-201', pid: 201 });
    expect(typed).toEqual(['tck-12', `cd ${folder} && claude --dangerously-skip-permissions -n tck-12 '/noesis-refine-ticket TCK-12'`]);
    expect(record('TCK-12')).toMatchObject({ ticket: 'TCK-12', path: folder, sessionId: 'sid-201', case: 'F1', notes: [7], by: 'chief-1', found: true });
  });

  it('reads an env file in the shell, so its values never stand in the line', async () => {
    session(201, 'tck-12', now);
    const { typed } = await start({}, { envFile: '/tmp/my env' });
    expect(typed[1]).toMatch(/^cd \S+ && set -a && \. '\/tmp\/my env' && set \+a && claude /);
  });

  it('refuses a missing folder, a bad key or prompt, and a terminal it cannot find; no session in time leaves a record', async () => {
    expect((await start({}, { folder: '/nowhere/x' })).r).toMatchObject({ started: false, why: '/nowhere/x does not exist' });
    expect((await start({}, { ticket: 'TCK-0' })).r.started).toBe(false);
    expect((await start({}, { prompt: 'a\nb' })).r.started).toBe(false);
    expect((await start({}, { dir: undefined })).r).toMatchObject({ started: false, why: expect.stringContaining('dir') });
    expect((await start({ ttyOf: () => null })).r).toMatchObject({ started: false });
    expect(record('TCK-12')).toBeNull();
    const none = await start();
    expect(none.r).toMatchObject({ started: false, record: expect.any(String) });
    expect(record('TCK-12')).toMatchObject({ found: false, iterm: { uid: 'uid-1' } });
  });

  it('waits its turn while another start runs, opens nothing then, and gives the lock back after its own start', async () => {
    session(201, 'tck-12', now);
    const other = takeStartLock({ now: () => now, alive: () => true });
    const open = vi.fn();
    expect((await start({ iterm: { open, pane: () => '', key: vi.fn() } })).r).toMatchObject({ started: false, busy: true });
    expect(open).not.toHaveBeenCalled();
    expect(record('TCK-12')).toBeNull();
    other.release();
    expect((await start()).r.started).toBe(true);
    const free = takeStartLock({ now: () => now, alive: () => true });
    expect(free.release).toBeTypeOf('function');
    free.release();
  });

  it('never answers the folder-trust dialog, in its old and its new wording: it stops and says so', async () => {
    for (const pane of ['Trust this folder?\n /x\n Files here can run code without asking. Learn more\n ❯ No, exit\n   Yes, I trust this folder\n', 'Accessing workspace:\n /x\nQuick safety check: Is this a project you created or one you trust?\n   No, exit\n ❯ Yes, I trust this folder\n']) {
      const key = vi.fn();
      const { r } = await start({ iterm: { open: () => `uid-1${String.fromCharCode(31)}/dev/ttys010`, pane: () => pane, key } });
      expect(r).toMatchObject({ started: false, trust: true, why: expect.stringContaining('only the owner may answer') });
      expect(key).not.toHaveBeenCalled();
      expect(record('TCK-12')).toMatchObject({ trust: 'asked', found: false });
    }
  });

  it('on Windows it opens a Windows Terminal tab and takes no env file', async () => {
    const argv: string[][] = [];
    session(200, 'my own work', now + 1000);
    session(201, 'tck-12', now);
    const { r, folder } = await start({ platform: 'win32', wt: { open: (a: string[]) => { argv.push(a); return true; } } });
    expect(r).toMatchObject({ started: true, sessionId: 'sid-201' });
    expect(argv[0]).toEqual(['-w', '0', 'new-tab', '--title', 'tck-12', '-d', folder, 'cmd.exe', '/k', 'claude', '--dangerously-skip-permissions', '-n', 'tck-12', '/noesis-refine-ticket TCK-12']);
    const open = vi.fn(() => true);
    expect((await start({ platform: 'win32', wt: { open } }, { envFile: '/x' })).r).toMatchObject({ started: false, why: expect.stringContaining('macOS only') });
    expect(open).not.toHaveBeenCalled();
  });

  it('on Windows, no session in time leaves a record in the caller\'s folder', async () => {
    session(200, 'my own work', now + 1000);
    const { r } = await start({ platform: 'win32', wt: { open: () => true } });
    expect(r).toMatchObject({ started: false });
    expect(record('TCK-12')).toMatchObject({ terminal: 'wt', found: false });
  });
});
