/**
 * The folder rule of the note-refining sessions (TCK-2125, AC8): cases F1 to F4 of scripts/coord-note-folder.mjs, with a
 * removed worktree, a Windows path and a note without sessions. The folders and git repositories are real ones.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// @ts-expect-error a script without types
import { folderFor, folderOfCwd, liveChiefs, localPath, realIo, sameName, trustedBy } from '../scripts/coord-note-folder.mjs';

const S = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
let root: string;
let main: string;
let here: Set<string>;
let io: ReturnType<typeof realIo>;

const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
};
const ses = (n: number, cwd: string, machine_name = 'This-Mac.local') => ({ id: S(n), cwd, machine_name, last_active: '2026-12-01T00:00:00.000Z' });
const ticket = (sessions: object[], codebases: object[] = []) => ({ key: 'TCK-1', notes: [{ id: 7, sessions, codebases }] });
const chief = (id: string, over: object = {}) => ({ session_id: id, role: 'chief', state: 'running', space_id: 5, age_seconds: 10, first_seen_at: '2026-12-01T00:00:00Z', machine: 'x', ...over });
const at = (t: object, over: object = {}) => folderFor(t, { startFolder: '/start', self: 'me', chiefs: [chief('me')], io, platform: 'darwin', ...over });

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'note-folder-')));
  main = path.join(root, 'work', 'app');
  fs.mkdirSync(path.join(main, 'src', 'deep'), { recursive: true });
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'config', 'user.email', 't@t');
  git(main, 'config', 'user.name', 't');
  git(main, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(main, 'src', 'deep', 'x'), 'x');
  git(main, 'add', '-A');
  git(main, 'commit', '-q', '-m', 'x');
  git(main, 'worktree', 'add', '-q', '-b', 'loop/tck-9', path.join(root, 'work', 'app-tck-9'));
  // A repository whose name also begins the missing one, and a plain folder.
  fs.mkdirSync(path.join(root, 'work', 'ap'));
  git(path.join(root, 'work', 'ap'), 'init', '-q');
  fs.mkdirSync(path.join(root, 'work', 'app-notes'));
  fs.mkdirSync(path.join(root, 'work', 'app-ios'));
  git(path.join(root, 'work', 'app-ios'), 'init', '-q');
  fs.mkdirSync(path.join(root, 'plain'));
  here = new Set([S(1), S(2), S(3)]);
  io = { ...realIo(), home: root, ranHere: (id: string) => here.has(id), trusted: () => true };
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('F1: the newest session ran here', () => {
  it('its main checkout, from the checkout, a subfolder of it and a linked worktree', () => {
    for (const cwd of [main, path.join(main, 'src', 'deep'), path.join(root, 'work', 'app-tck-9'), path.join(root, 'work', 'app-tck-9', 'src')]) {
      expect(at(ticket([ses(1, cwd)])), cwd).toEqual({ case: 'F1', folder: main, note: 7, unseen: [] });
    }
  });

  it('a removed worktree gives the main checkout beside it, never a folder that only sounds alike', () => {
    // "app-tck-9" is a linked worktree that still exists: "app-tck-9-ship" was never a worktree of it.
    for (const gone of ['app-tck-2018', 'app-tck-9-ship', 'app-mcpfix', 'app-tck-2018/src/backend', 'app/.claude/worktrees/agent-1', 'app/src/removed']) {
      expect(folderOfCwd(path.join(root, 'work', gone), io, 'darwin'), gone).toBe(main);
    }
    // Two checkouts begin the name: the longer one is the right one.
    expect(folderOfCwd(path.join(root, 'work', 'app-ios-tck-3'), io, 'darwin')).toBe(path.join(root, 'work', 'app-ios'));
    // "app-notes" is no repository, and "other" begins like nothing here.
    expect(folderOfCwd(path.join(root, 'work', 'app-notes-old'), io, 'darwin')).toBe(main);
    expect(folderOfCwd(path.join(root, 'work', 'other-tck-1'), io, 'darwin')).toBeNull();
    expect(folderOfCwd(path.join(root, 'work', 'appx'), io, 'darwin')).toBeNull();
  });

  it('a plain folder without git stays as it is, also written with ~', () => {
    expect(at(ticket([ses(1, path.join(root, 'plain'))])).folder).toBe(path.join(root, 'plain'));
    expect(at(ticket([ses(1, '~/plain')])).folder).toBe(path.join(root, 'plain'));
  });

  it('counts by the transcript, not by the host name, which changes with the network', () => {
    expect(at(ticket([ses(1, main, 'Mac.hotel.example')])).case).toBe('F1');
    expect(at(ticket([ses(8, main, 'This-Mac.local')])).case).not.toBe('F1');
  });
});

describe('F2: the newest session ran on another computer', () => {
  const windows = ses(8, 'C:/temp/bt-app', 'DESKTOP-7');
  it('a live Chief of the space there takes the ticket, by either of its names', () => {
    for (const other of [chief('pc', { machine: 'desktop-7' }), chief('pc', { machine: 'x', computer: 'DESKTOP 7', chief_name: 'Refine-PC' })]) {
      const r = at(ticket([windows, ses(1, main)]), { chiefs: [chief('me'), other] });
      expect([r.case, r.folder]).toEqual(['F2', null]);
      expect(r.why).toContain('DESKTOP-7');
    }
  });

  it('this Chief itself is never "the Chief there", also when only the transcript is missing here', () => {
    expect(at(ticket([ses(8, main)]), { chiefs: [chief('me', { machine: 'This-Mac.local' })] })).toMatchObject({ case: 'F4', folder: '/start' });
  });

  it('without such a Chief the ticket is done here, with the code that is missing', () => {
    expect(at(ticket([windows]), { chiefs: [chief('me'), chief('other', { machine: 'Laptop', first_seen_at: '2026-12-05T00:00:00Z' })] })).toEqual({ case: 'F4', folder: '/start', note: 7, unseen: ['C:/temp/bt-app on DESKTOP-7'] });
  });
});

describe('F3: an older session or a linked codebase has a folder here', () => {
  it('the newest older session that ran here, then the first codebase that is here', () => {
    const windows = ses(8, 'C:/temp/bt-app', 'DESKTOP-7');
    expect(at(ticket([windows, ses(2, path.join(root, 'gone', 'x')), ses(3, path.join(root, 'work', 'app-tck-9')), ses(1, path.join(root, 'plain'))]))).toEqual({
      case: 'F3', folder: main, note: 7, unseen: ['C:/temp/bt-app on DESKTOP-7'],
    });
    const codebases = [{ path: 'C:/temp/bt-app', label: null }, { path: '/nowhere', label: null }, { path: path.join(main, 'src'), label: null }];
    expect(at(ticket([windows], codebases))).toEqual({ case: 'F3', folder: main, note: 7, unseen: ['C:/temp/bt-app on DESKTOP-7'] });
    expect(at(ticket([], codebases)).folder).toBe(main);
  });

  it('two live Chiefs: only the one that reported first takes the tickets of F3 and F4', () => {
    const first = chief('me');
    const second = chief('other', { first_seen_at: '2026-12-02T00:00:00Z' });
    const t = ticket([], [{ path: main, label: null }]);
    expect(at(t, { chiefs: liveChiefs([second, first], 5) }).folder).toBe(main);
    const r = at(t, { chiefs: liveChiefs([second, first], 5), self: 'other' });
    expect([r.folder, r.why]).toEqual([null, expect.stringContaining('reported first')]);
    // F1 is this computer's work, whoever reported first.
    expect(at(ticket([ses(1, main)]), { chiefs: [first, second], self: 'other' }).case).toBe('F1');
  });
});

describe('several live Chiefs: every one of them names the same Chief for a ticket', () => {
  // Two computers with one Chief each. `ran` and `there` say where the transcripts and the folders are.
  type Side = { ran: number[]; there: string[]; untrusted?: string[] };
  const sides = (order: string[], mac: Side, pc: Side, t: object) => {
    const rows = { mac: chief('mac', { machine: 'Macs-Pro.local', computer: 'Mac’s Pro' }), pc: chief('pc', { machine: 'DESKTOP-7' }) } as Record<string, object>;
    const chiefs = liveChiefs(order.map((id, i) => ({ ...rows[id], first_seen_at: `2026-12-0${i + 1}T00:00:00Z` })), 5);
    const take = (self: string, s: Side) => folderFor(t, {
      chiefs, self, startFolder: '/start', platform: 'darwin',
      io: { home: '/h', isDir: (d: string) => s.there.includes(d), siblings: () => [], mainOf: (d: string) => (s.there.includes(d) ? d : null), ranHere: (id: string) => s.ran.map(S).includes(id), trusted: (d: string) => !(s.untrusted || []).includes(d) },
    });
    return [take('mac', mac), take('pc', pc)].map((r) => (r.folder === null ? 'leaves it' : `${r.case} ${r.folder}`));
  };
  const onMac = ticket([ses(1, '/w/app', 'Macs-Pro.local')]);
  const cases: [string, Side, Side, object, string[]][] = [
    ['its folder is there', { ran: [1], there: ['/w/app'] }, { ran: [], there: [] }, onMac, ['F1 /w/app', 'leaves it']],
    ['its folder is gone', { ran: [1], there: [] }, { ran: [], there: [] }, onMac, ['F4 /start', 'leaves it']],
    ['its transcript is gone', { ran: [], there: ['/w/app'] }, { ran: [], there: [] }, onMac, ['F4 /start', 'leaves it']],
    ['its folder is not trusted', { ran: [1], there: ['/w/app'], untrusted: ['/w/app'] }, { ran: [], there: [] }, onMac, ['F4 /start', 'leaves it']],
    ['the other one has a linked codebase', { ran: [1], there: [] }, { ran: [], there: ['/w/other'] }, ticket([ses(1, '/w/app', 'Macs-Pro.local')], [{ path: '/w/other', label: null }]), ['F4 /start', 'leaves it']],
  ];
  it.each(cases)('the newest session ran on the Mac, and %s: the Mac, whoever reported first', (_what, mac, pc, t, expected) => {
    expect(sides(['mac', 'pc'], mac, pc, t)).toEqual(expected);
    expect(sides(['pc', 'mac'], mac, pc, t)).toEqual(expected);
  });

  it('a computer with no Chief, and a note without sessions: the first reporter', () => {
    const none = { ran: [], there: [] };
    for (const t of [ticket([ses(1, '/w/app', 'Laptop')]), ticket([]), { key: 'TCK-1', notes: [] }]) {
      expect(sides(['mac', 'pc'], none, none, t)).toEqual(['F4 /start', 'leaves it']);
      expect(sides(['pc', 'mac'], none, none, t)).toEqual(['leaves it', 'F4 /start']);
    }
  });

  it('a Chief whose own report is not in the list yet leaves the ticket to the one that is', () => {
    expect(at(ticket([]), { self: 'me', chiefs: [chief('other')] }).folder).toBeNull();
    expect(at(ticket([]), { self: 'me', chiefs: [] }).folder).toBe('/start');
  });
});

describe('on Windows', () => {
  // Git for Windows prints forward slashes, and coord-close.mjs passes them on.
  const dirs = ['C:\\', 'C:\\w', 'C:\\w\\app', 'C:\\w\\app\\src', 'C:\\w\\app-notes'];
  const win = { home: 'C:\\Users\\me', isDir: (d: string) => dirs.includes(d), siblings: () => ['app', 'app-notes'], mainOf: (d: string) => (/^C:\\w\\app(\\|$)/i.test(d) ? 'c:/w/app' : null), ranHere: () => true, trusted: () => true };

  it('a removed worktree gives the main checkout beside it, in Windows form', () => {
    for (const gone of ['C:/w/app-tck-9', 'C:\\w\\app-tck-9', 'C:/w/app-tck-9/src/backend', 'C:/w/app-notes-old']) expect(folderOfCwd(gone, win, 'win32'), gone).toBe('C:\\w\\app');
    expect(folderOfCwd('C:/w/other-tck-9', win, 'win32')).toBeNull();
    expect(folderOfCwd('D:/w/app-tck-9', win, 'win32')).toBeNull();
    expect(folderOfCwd('/w/app-tck-9', win, 'win32')).toBeNull();
  });

  it('the rule itself works with its paths', () => {
    const r = folderFor(ticket([ses(1, 'C:/w/app-tck-9', 'DESKTOP-7')]), { chiefs: [chief('me')], self: 'me', startFolder: 'C:\\w', io: win, platform: 'win32' });
    expect(r).toEqual({ case: 'F1', folder: 'C:\\w\\app', note: 7, unseen: [] });
  });
});

describe('F4: nothing matches', () => {
  it('a note without sessions, and a ticket without a note, start in the Chief\'s own folder', () => {
    expect(at(ticket([]))).toEqual({ case: 'F4', folder: '/start', note: 7, unseen: [] });
    expect(at({ key: 'TCK-1', notes: [] })).toEqual({ case: 'F4', folder: '/start', note: null, unseen: [] });
    expect(at(ticket([], [{ path: 'D:/x', label: null }])).unseen).toEqual(['D:/x']);
  });
});

describe('only a folder that the owner trusts in Claude Code', () => {
  const trusting = (...dirs: string[]) => ({ io: { ...io, trusted: (d: string) => dirs.includes(d) } });

  it('any other folder is passed over, and the next case decides', () => {
    const plain = path.join(root, 'plain');
    expect(at(ticket([ses(1, main), ses(2, plain)]), trusting(plain, '/start'))).toEqual({ case: 'F3', folder: plain, note: 7, unseen: [`${main} on This-Mac.local`] });
    expect(at(ticket([ses(1, main)], [{ path: main, label: null }]), trusting('/start'))).toMatchObject({ case: 'F4', folder: '/start' });
    expect(at(ticket([ses(1, main)]), trusting())).toMatchObject({ case: 'F4', folder: null, untrusted: '/start' });
  });

  it('reads the record of Claude Code: the folder, one above it, or its main checkout', () => {
    const projects = { '/a/app': { hasTrustDialogAccepted: true }, '/home': { hasTrustDialogAccepted: false }, '/x': {} };
    expect([trustedBy(projects, '/a/app'), trustedBy(projects, '/a/app/src'), trustedBy(projects, '/a/app-tck-1', '/a/app'), trustedBy(projects, '/a'), trustedBy(projects, '/a/app2'), trustedBy(projects, '/home/x'), trustedBy(projects, '/x'), trustedBy(null, '/a/app')]).toEqual([
      true, true, true, false, false, false, false, false,
    ]);
  });
});

describe('the small parts', () => {
  it('a path of the other system is no path here', () => {
    expect([localPath('C:\\work\\b\\', '/h', 'darwin'), localPath('C:\\work\\b\\', 'C:\\h', 'win32'), localPath('/work', 'C:\\h', 'win32'), localPath('', '/h', 'darwin'), localPath(null, '/h', 'darwin'), localPath('relative/x', '/h', 'darwin')]).toEqual([
      null, 'C:\\work\\b', null, null, null, null,
    ]);
  });

  it('computer names are compared without punctuation and the network\'s ending', () => {
    expect(sameName('Margaret’s MacBook Pro', 'Margarets-MacBook-Pro.local')).toBe(true);
    expect([sameName('', ''), sameName(null, undefined), sameName('Mac', 'Mac2'), sameName('電腦', '電腦')]).toEqual([false, false, false, true]);
  });

  it('a live Chief is a chief of this space, not gone, seen in the last 10 minutes; the first reporter is first', () => {
    const rows = [
      chief('late', { first_seen_at: '2026-12-09T00:00:00Z' }), chief('early'), chief('space', { space_id: null }), chief('gone', { state: 'gone' }), chief('old', { age_seconds: 601 }), { ...chief('plain'), role: null },
    ];
    expect(liveChiefs(rows, 5).map((c: { session_id: string }) => c.session_id)).toEqual(['early', 'late']);
    expect(liveChiefs(null, 5)).toEqual([]);
  });
});
