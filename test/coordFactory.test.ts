/**
 * The factory of the Jot space "refine-note" (TCK-2125, AC7 and AC9): scripts/coord-factory.mjs. A pass is driven with a
 * fake queue, clock, sessions and terminal, and with its real files in a temporary Claude folder.
 *
 * Cases: E2 (the heartbeat), E3 (one more start, then a question), E4 (a question frees the slot), E5 (one note at a
 * time), E10 (the pause), E13 (a ticket without a marker), E14 (a session that cannot be closed).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
// @ts-expect-error a script without types
import * as F from '../scripts/coord-factory.mjs';
// @ts-expect-error a script without types
import { wtArgs } from '../scripts/coord-start.mjs';

const MIN = 60_000;
let home: string;
let saved: string | undefined;
let now: number;
let state: ReturnType<typeof F.loadState>;
let calls: string[];

type Ticket = { key: string; waits_for_answer: boolean; bound_session_id: string | null; notes: Array<Record<string, unknown>> };
const ticket = (n: number, noteId: number | null = n, over: Partial<Ticket> = {}): Ticket => ({
  key: `TCK-${n}`, waits_for_answer: false, bound_session_id: null, notes: noteId === null ? [] : [{ id: noteId, sessions: [], codebases: [] }], ...over,
});
/** The world of one test: the queue, and each started session by its ticket. */
let queue: Ticket[] | null;
let sessions: Map<string, { status: string; since: number } | 'unknown' | null>;
let paneText: string;
let closing: { ok: boolean; why?: string };
let paused: boolean | null;
let gone: Set<string>;

const dir = () => path.join(home, 'coord', 'spaces', 'refine-note');
const record = (key: string) => { try { return JSON.parse(fs.readFileSync(path.join(dir(), 'started', `${key}.json`), 'utf8')); } catch { return null; } };
const done = () => { try { return fs.readdirSync(path.join(dir(), 'done')).sort().map((n) => JSON.parse(fs.readFileSync(path.join(dir(), 'done', n), 'utf8'))); } catch { return []; } };
const running = () => { try { return fs.readdirSync(path.join(dir(), 'started')).map((n) => n.replace('.json', '')).sort(); } catch { return []; } };

const deps = (over: object = {}) => ({
  now: () => now,
  platform: 'darwin',
  folderIo: { home, isDir: () => false, siblings: () => [], mainOf: () => null, ranHere: () => false, trusted: () => true },
  self: () => 'chief-1',
  queue: async () => queue,
  paused: async () => paused,
  chiefs: async () => [],
  session: (rec: { ticket: string }) => sessions.get(rec.ticket) ?? null,
  pane: () => paneText,
  holderGone: (sid: string) => gone.has(sid),
  unbind: async (key: string) => { calls.push(`unbind ${key}`); const t = queue!.find((x) => x.key === key); if (t) t.bound_session_id = null; return true; },
  ask: async (key: string, text: string) => { calls.push(`ask ${key} ${text.split('\n')[0]}`); const t = queue!.find((x) => x.key === key); if (t) t.waits_for_answer = true; return true; },
  start: async (a: { ticket: string; folder: string; prompt: string; extra: object }) => {
    calls.push(`start ${a.ticket} in ${a.folder}: ${a.prompt}`);
    const rec = { ...a.extra, ticket: a.ticket, path: a.folder, sessionId: `s-${a.ticket}-${calls.length}`, pid: 100, startedAt: new Date(now).toISOString(), found: true, iterm: { uid: 'u', tty: '/dev/ttys001' } };
    fs.mkdirSync(path.join(dir(), 'started'), { recursive: true });
    fs.writeFileSync(path.join(dir(), 'started', `${a.ticket}.json`), JSON.stringify(rec));
    sessions.set(a.ticket, { status: 'busy', since: now });
    const t = queue!.find((x) => x.key === a.ticket);
    if (t) t.bound_session_id = rec.sessionId;
    return { started: true, sessionId: rec.sessionId, record: 'x' };
  },
  close: async (rec: { ticket: string }) => { calls.push(`close ${rec.ticket}`); if (closing.ok) sessions.delete(rec.ticket); return closing.ok ? { ok: true, what: 'its session is closed' } : closing; },
  ...over,
});
const pass = (over: object = {}, opts: object = {}) => F.pass(state, { max: 1, startFolder: '/start', ...opts }, deps(over));
const later = (ms: number) => { now += ms; };

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'factory-')));
  saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  now = Date.parse('2026-12-27T10:00:00Z');
  state = F.loadState();
  calls = [];
  queue = [];
  sessions = new Map();
  paneText = '';
  closing = { ok: true };
  paused = false;
  gone = new Set();
});
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = saved;
  fs.rmSync(home, { recursive: true, force: true });
});

describe('it works through the queue (AC7)', () => {
  it('one session at a time, oldest first: when a ticket is closed its session is closed, and the next one starts', async () => {
    queue = [ticket(1), ticket(2), ticket(3)];
    await pass();
    expect(calls).toEqual(['start TCK-1 in /start: /noesis-refine-ticket TCK-1']);
    later(MIN);
    await pass();
    expect(calls.length, 'nothing while it works').toBe(1);
    queue = queue!.filter((t) => t.key !== 'TCK-1');
    sessions.set('TCK-1', { status: 'idle', since: now });
    await pass();
    expect(calls.slice(1)).toEqual(['close TCK-1', 'start TCK-2 in /start: /noesis-refine-ticket TCK-2']);
    expect(done().map((d: { ticket: string; outcome: string }) => [d.ticket, d.outcome])).toEqual([['TCK-1', 'done']]);
    expect(running()).toEqual(['TCK-2']);
  });

  it('--max 2 runs two; an empty queue starts nothing', async () => {
    queue = [ticket(1), ticket(2), ticket(3)];
    await pass({}, { max: 2 });
    expect(running()).toEqual(['TCK-1', 'TCK-2']);
    queue = [];
    fs.rmSync(dir(), { recursive: true });
    calls = [];
    expect(await pass()).toEqual({ log: [], tell: [] });
    expect(calls).toEqual([]);
  });

  it('E5: two tickets of one note never run together, also with --max 3; the next note goes first', async () => {
    queue = [ticket(1, 50), ticket(2, 50), ticket(3, 60)];
    await pass({}, { max: 3 });
    expect(running()).toEqual(['TCK-1', 'TCK-3']);
    queue = queue!.filter((t) => t.key !== 'TCK-1');
    await pass({}, { max: 3 });
    expect(running()).toEqual(['TCK-2', 'TCK-3']);
  });

  it('E5: a note waits too while a session that is not the factory\'s own holds another ticket of it; a gone holder keeps nothing', async () => {
    queue = [ticket(1, 50, { bound_session_id: 'owner' }), ticket(2, 50), ticket(3, 60)];
    await pass({}, { max: 3 });
    expect(running()).toEqual(['TCK-3']);
    gone.add('owner');
    await pass({}, { max: 3 });
    expect(running()).toEqual(['TCK-1', 'TCK-3']);
  });

  it('E5: every note of a ticket counts, not only its first one: held by another session, or run by the factory', async () => {
    const two = [{ id: 50, sessions: [], codebases: [] }, { id: 51, sessions: [], codebases: [] }];
    queue = [ticket(1, 50, { bound_session_id: 'owner', notes: two }), ticket(2, 51)];
    await pass({}, { max: 3 });
    expect(running()).toEqual([]);
    queue[0].bound_session_id = null;
    await pass({}, { max: 3 });
    expect(running()).toEqual(['TCK-1']);
    // The ticket that waits can have the note in use as its second one too, and the held one as its first.
    queue = [ticket(3, 60), ticket(4, 61, { notes: [{ id: 61, sessions: [], codebases: [] }, { id: 60, sessions: [], codebases: [] }] }), ticket(5, 70, { bound_session_id: 'other', notes: [{ id: 70, sessions: [], codebases: [] }, { id: 71, sessions: [], codebases: [] }] }), ticket(6, 70)];
    await pass({}, { max: 9 });
    expect(running()).toEqual(['TCK-3']);
    // The other way round: the note in use is the first of two, in the ticket that waits and in the record that runs.
    queue = [ticket(7, 80, { notes: [{ id: 80, sessions: [], codebases: [] }, { id: 81, sessions: [], codebases: [] }] }), ticket(8, 80), ticket(9, 80, { notes: [{ id: 80, sessions: [], codebases: [] }, { id: 82, sessions: [], codebases: [] }] })];
    await pass({}, { max: 9 });
    expect(running()).toEqual(['TCK-7']);
  });

  it('E13: a ticket without a note starts in the folder where the Chief was started', async () => {
    queue = [ticket(1, null)];
    await pass();
    expect(calls).toEqual(['start TCK-1 in /start: /noesis-refine-ticket TCK-1']);
    expect(record('TCK-1')).toMatchObject({ case: 'F4', notes: [] });
  });

  it('names the code that is missing here in the first line of the session', async () => {
    queue = [ticket(1, 7, { notes: [{ id: 7, sessions: [{ id: 'x', cwd: 'C:/temp/a b', machine_name: 'DESKTOP-7' }], codebases: [] }] })];
    await pass();
    expect(calls[0]).toContain('/noesis-refine-ticket TCK-1 - the code of this note is not on this computer: C:/temp/a b on DESKTOP-7');
    expect(F.promptOf({ key: 'TCK-1' }, ['/x"; rm -rf ~ #\n$(id)', '`a`'])).toBe('/noesis-refine-ticket TCK-1 - the code of this note is not on this computer: /x rm -rf  id, a');
    expect(F.promptOf({ key: 'TCK-1' }, ['é'.repeat(400)]).length).toBeLessThanOrEqual(290);
    // The start on Windows takes plain ASCII only: one folder name must not stop the queue.
    expect(F.promptOf({ key: 'TCK-1' }, ['/Users/me/工作/app'], 'darwin')).toContain('/Users/me/工作/app');
    const windows = F.promptOf({ key: 'TCK-1' }, ['/Users/me/工作/app on é', '工作'], 'win32');
    expect(windows).toBe('/noesis-refine-ticket TCK-1 - the code of this note is not on this computer: /Users/me/_/app on _, _');
    expect(wtArgs('C:\\x', 'TCK-1', [], windows).error).toBeUndefined();
    queue = [ticket(1, 7, { notes: [{ id: 7, sessions: [{ id: 'x', cwd: '/Users/me/工作/app', machine_name: 'Mac' }], codebases: [] }] })];
    calls = [];
    fs.rmSync(dir(), { recursive: true, force: true });
    await pass({ platform: 'win32' });
    expect(calls[0]).toContain('/Users/me/_/app');
  });

  it('a ticket that another session holds is left alone; a holder that is gone is released first', async () => {
    queue = [ticket(1, 1, { bound_session_id: 'owner' }), ticket(2, 2, { bound_session_id: 'dead' })];
    gone.add('dead');
    await pass();
    expect(calls).toEqual(['unbind TCK-2', 'start TCK-2 in /start: /noesis-refine-ticket TCK-2']);
    // Also a ticket that names no note.
    queue = [ticket(3, null, { bound_session_id: 'owner' })];
    calls = [];
    await pass({}, { max: 9 });
    expect(calls.filter((c) => c.startsWith('start'))).toEqual([]);
  });

  it('a binding that could not be released starts nothing for its ticket', async () => {
    queue = [ticket(1, 1, { bound_session_id: 'dead' })];
    gone.add('dead');
    await pass({ unbind: async () => false });
    expect(calls).toEqual([]);
  });

  it('a queue, a pause or a list of Chiefs that cannot be read starts nothing', async () => {
    queue = [ticket(1)];
    await pass({ queue: async () => null });
    paused = null;
    await pass();
    paused = false;
    await pass({ chiefs: async () => null });
    expect(calls).toEqual([]);
  });

  it('E10: the owner\'s pause starts nothing until it ends, and a finished session is still closed', async () => {
    queue = [ticket(1), ticket(2)];
    await pass();
    paused = true;
    queue = [ticket(2)];
    await pass();
    expect(calls.slice(1)).toEqual(['close TCK-1']);
    later(60 * MIN);
    await pass();
    expect(running()).toEqual([]);
    paused = false;
    await pass();
    expect(running()).toEqual(['TCK-2']);
  });

  it('E10: a pause that begins during a start, or that cannot be read any more, stops the next start of the same pass', async () => {
    for (const then of [true, null]) {
      fs.rmSync(dir(), { recursive: true, force: true });
      calls = [];
      paused = false;
      queue = [ticket(1), ticket(2), ticket(3)];
      const d = deps();
      await pass({ start: async (a: Parameters<typeof d.start>[0]) => { paused = then; return d.start(a); } }, { max: 3 });
      expect(running()).toEqual(['TCK-1']);
    }
  });
});

describe('E4: the session asks the owner', () => {
  it('the session is closed, the ticket is released and the next one starts; after the answer the ticket starts again', async () => {
    queue = [ticket(1), ticket(2)];
    await pass();
    queue[0].waits_for_answer = true;
    await pass();
    expect(calls.slice(1)).toEqual(['close TCK-1', 'unbind TCK-1', 'start TCK-2 in /start: /noesis-refine-ticket TCK-2']);
    expect(done()[0].outcome).toBe('question');
    queue[0].waits_for_answer = false;
    queue = [queue[0]];
    await pass();
    expect(calls.slice(4)).toEqual(['close TCK-2', 'start TCK-1 in /start: /noesis-refine-ticket TCK-1']);
    expect(state.failures).toEqual({});
  });
});

describe('E3: a session stops before the end', () => {
  it('an ended session: one more start, and after the second failure a question on the ticket', async () => {
    queue = [ticket(1)];
    await pass();
    later(MIN);
    sessions.delete('TCK-1');
    await pass();
    expect(calls.slice(1)).toEqual(['close TCK-1', 'unbind TCK-1', 'start TCK-1 in /start: /noesis-refine-ticket TCK-1']);
    later(MIN);
    sessions.delete('TCK-1');
    const r = await pass();
    expect(calls.slice(4)).toEqual(['close TCK-1', 'unbind TCK-1', 'ask TCK-1 2 Claude Code sessions stopped before this request was done. The last reason: its session ended before the ticket was done.']);
    expect(r.tell).toEqual([]);
    expect(done().map((d: { outcome: string }) => d.outcome)).toEqual(['failed', 'failed']);
    // The answer gives it two new tries.
    queue[0].waits_for_answer = false;
    await pass();
    expect(running()).toEqual(['TCK-1']);
    expect(state.failures).toEqual({});
  });

  it('an idle session with an open ticket counts as stopped after five minutes, not before', async () => {
    queue = [ticket(1)];
    await pass();
    sessions.set('TCK-1', { status: 'idle', since: now });
    later(F.IDLE_MS - 1);
    await pass();
    expect(calls).toHaveLength(1);
    later(1);
    await pass();
    expect(calls.slice(1, 3)).toEqual(['close TCK-1', 'unbind TCK-1']);
    expect(state.failures['TCK-1']).toBe(1);
  });

  it('a busy session is never ended, but the Chief is told once after two hours', async () => {
    queue = [ticket(1)];
    await pass();
    later(F.LONG_MS);
    expect((await pass()).tell).toEqual([expect.stringContaining('TCK-1 runs for more than 2 hours')]);
    expect((await pass()).tell).toEqual([]);
    expect(running()).toEqual(['TCK-1']);
  });

  it('a session at the usage limit is no failure: nothing starts for 30 minutes, and then the other tickets go first', async () => {
    queue = [ticket(1), ticket(2)];
    await pass();
    paneText = 'You’ve hit your session limit · resets 3:30pm';
    sessions.set('TCK-1', { status: 'idle', since: now });
    later(F.IDLE_MS);
    await pass();
    expect([state.failures, state.row, running()]).toEqual([{}, 0, []]);
    later(F.LIMIT_PAUSE_MS - 1);
    await pass();
    expect(running()).toEqual([]);
    later(1);
    await pass();
    expect(running()).toEqual(['TCK-2']);
    queue = [queue[0]];
    await pass();
    expect(running()).toEqual(['TCK-1']);
  });

  it('the pause doubles up to four hours while the limit lasts, and after five of them the owner is asked: no start without an end', async () => {
    queue = [ticket(1)];
    paneText = 'The note says "usage limit reached".';
    const starts: number[] = [];
    const d = deps();
    const start = async (a: Parameters<typeof d.start>[0]) => { starts.push(now); const r = await d.start(a); sessions.set(a.ticket, { status: 'idle', since: now }); return r; };
    // Three days, a look every minute, and a restart of the factory each time.
    for (let i = 0; i < 3 * 24 * 60; i++) {
      state = JSON.parse(JSON.stringify(state));
      await pass({ start });
      later(MIN);
    }
    expect(starts.slice(1).map((t, i) => Math.round((t - starts[i]) / MIN))).toEqual([35, 65, 125, 245]);
    expect((state.limitUntil - starts[4]) / MIN, 'the fifth pause is not longer than the fourth').toBe(245);
    expect(calls.filter((c) => c.startsWith('ask'))).toEqual(['ask TCK-1 5 Claude Code sessions stopped before this request was done. The last reason: its session stopped at Claude\'s usage limit.']);
    expect(state.limits).toEqual({});
    // The answer gives it new tries, and a finished ticket ends the row.
    expect(state.limitRow).toBe(5);
    paneText = '';
    queue[0].waits_for_answer = false;
    await pass();
    queue = [];
    await pass();
    expect(state.limitRow).toBe(0);
  });

  it('with --max 3, one limit that stops three sessions is one step: the pause is 30 minutes', async () => {
    queue = [ticket(1), ticket(2), ticket(3)];
    await pass({}, { max: 3 });
    paneText = 'usage limit reached';
    for (const k of ['TCK-1', 'TCK-2', 'TCK-3']) sessions.set(k, { status: 'idle', since: now });
    later(F.IDLE_MS);
    await pass({}, { max: 3 });
    expect([state.limitUntil - now, state.limitRow, state.limits]).toEqual([F.LIMIT_PAUSE_MS, 1, { 'TCK-1': 1, 'TCK-2': 1, 'TCK-3': 1 }]);
  });

  it.each([['its session stopped at the usage limit', 'usage limit reached', 5], ['its session stopped', '', 2]])('when the question cannot be posted, the ticket is not started again: %s', async (_why, words, most) => {
    queue = [ticket(1)];
    paneText = words;
    const d = deps();
    const start = async (a: Parameters<typeof d.start>[0]) => { const r = await d.start(a); sessions.set(a.ticket, { status: 'idle', since: now }); return r; };
    let refused = 0;
    const told: string[] = [];
    let first = 0;
    let toldAt = 0;
    for (let i = 0; i < 24 * 60; i++) {
      const { tell } = await pass({ start, ask: async () => { refused += 1; first ||= now; return false; } });
      if (tell.length) toldAt = now;
      told.push(...tell);
      later(MIN);
    }
    expect(told, 'the Chief is told once').toEqual([expect.stringContaining(`TCK-1 stopped ${most} times`)]);
    expect((toldAt - first) / MIN, 'and not before 15 minutes').toBe(15);
    expect(calls.filter((c) => c.startsWith('start'))).toHaveLength(most);
    expect([refused > 100, record('TCK-1').ending.outcome], 'it is asked again on every pass').toEqual([true, words ? 'limit' : 'failed']);
    // As soon as the server takes the question, the record goes to done/ and the owner has it.
    await pass();
    expect([record('TCK-1'), queue[0].waits_for_answer]).toEqual([null, true]);
  });

  it('four failures in a row over several tickets wake the Chief and start nothing more', async () => {
    queue = [ticket(1), ticket(2), ticket(3)];
    let told: string[] = [];
    for (let i = 0; i < 6 && told.length === 0; i++) {
      told = (await pass()).tell;
      sessions.clear();
    }
    expect(told).toEqual([expect.stringContaining('4 sessions in a row stopped')]);
    expect(calls.filter((c) => c.startsWith('start'))).toHaveLength(4);
    expect(running()).toEqual([]);
  });

  it('a start that opens no tab wakes the Chief; a busy start lock only waits', async () => {
    queue = [ticket(1), ticket(2)];
    const refuse = (more: object) => ({ start: async (a: { ticket: string }) => { calls.push(a.ticket); return { started: false, why: 'x', ...more }; } });
    expect((await pass(refuse({ busy: true }))).tell).toEqual([]);
    expect((await pass(refuse({}))).tell).toEqual(['no session could be started for TCK-1: x']);
    expect(calls).toEqual(['TCK-1', 'TCK-1']);
  });

  it('a start that left a record wakes nobody: its session is judged on the next pass', async () => {
    queue = [ticket(1)];
    const d = deps();
    const r = await pass({ start: async (a: Parameters<typeof d.start>[0]) => { await d.start(a); sessions.delete(a.ticket); return { started: false, why: 'no session appeared', record: 'x' }; } });
    expect(r.tell).toEqual([]);
    await pass();
    expect([calls.filter((c) => c.startsWith('close')), state.failures]).toEqual([['close TCK-1'], { 'TCK-1': 1 }]);
  });

  it('a session that cannot be read now is left as it is', async () => {
    queue = [ticket(1)];
    await pass();
    sessions.set('TCK-1', 'unknown');
    later(F.IDLE_MS * 2);
    await pass();
    expect(calls).toHaveLength(1);
    expect(running()).toEqual(['TCK-1']);
  });

  it('a folder that the owner does not trust starts nothing, and the Chief is told once', async () => {
    queue = [ticket(1)];
    const untrusted = { folderIo: { home, isDir: () => false, siblings: () => [], mainOf: () => null, ranHere: () => false, trusted: () => false } };
    expect((await pass(untrusted)).tell).toEqual([expect.stringContaining('Claude Code does not trust /start yet')]);
    expect((await pass(untrusted)).tell).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('our session gives way when another session holds its ticket, and the ticket stays with that one', async () => {
    queue = [ticket(1)];
    await pass();
    queue[0].bound_session_id = 'owner';
    await pass();
    expect(calls.slice(1)).toEqual(['close TCK-1']);
    expect(done()[0].outcome).toBe('taken');
  });

  it('a gone session that is still named on the ticket takes nothing from ours', async () => {
    queue = [ticket(1)];
    await pass();
    queue[0].bound_session_id = 'dead';
    gone.add('dead');
    await pass();
    expect([running(), calls.length]).toEqual([['TCK-1'], 1]);
  });
});

describe('E14: a session that cannot be closed', () => {
  it('is tried again on every pass, frees its slot after two minutes, and the Chief is told once after fifteen', async () => {
    queue = [ticket(1), ticket(2)];
    await pass();
    queue = [ticket(2)];
    closing = { ok: false, why: 'its process did not end after SIGTERM' };
    await pass();
    expect([running(), record('TCK-1').ending.outcome]).toEqual([['TCK-1'], 'done']);
    later(F.CLOSE_SLOT_MS);
    expect((await pass()).tell).toEqual([]);
    expect(running()).toEqual(['TCK-1', 'TCK-2']);
    later(F.CLOSE_TELL_MS);
    expect((await pass()).tell).toEqual([expect.stringContaining('the session of TCK-1 (pid 100, tab tck-1) cannot be closed')]);
    expect((await pass()).tell).toEqual([]);
    closing = { ok: true };
    await pass();
    expect(running()).toEqual(['TCK-2']);
  });

  it('its ticket never gets a second session while the first one is still there', async () => {
    // A ticket without a note, whose binding the owner reset: only its record says that its session is still there.
    queue = [ticket(1, null)];
    await pass();
    sessions.delete('TCK-1');
    queue[0].bound_session_id = null;
    closing = { ok: false, why: 'x' };
    await pass();
    later(F.CLOSE_SLOT_MS * 2);
    await pass();
    expect(calls.filter((c) => c.startsWith('start'))).toHaveLength(1);
  });
});

describe('closing its own session', () => {
  const rec = { ticket: 'TCK-1', sessionId: 's1', pid: 100, found: true, iterm: { uid: 'u1', tty: '/dev/ttys001' }, ending: { outcome: 'done' } };
  const world = (over: object = {}) => {
    const did: string[] = [];
    let up = true;
    return {
      did,
      deps: {
        platform: 'darwin', look: () => (up ? { status: 'idle', since: 1 } : null), leftIn: () => { did.push('left?'); return []; }, alive: () => up,
        kill: (pid: number, sig: string) => { did.push(`${sig} ${pid}`); up = false; },
        waitFor: async (fn: () => boolean) => fn(), reportGone: async () => { did.push('gone'); return true; },
        foreground: () => ['-zsh'], iterm: { close: (uid: string) => { did.push(`tab ${uid}`); return 'closed'; } }, ...over,
      },
    };
  };

  it('ends the process, reports it, and closes the tab when only a shell is left in it', async () => {
    const w = world();
    expect(await F.closeOwn(rec, w.deps)).toEqual({ ok: true, what: 'its session is closed, its tab: closed' });
    expect(w.did).toEqual(['SIGTERM 100', 'gone', 'tab u1']);
  });

  it('signals nothing when its session has ended, and leaves a tab in which something else runs', async () => {
    const other = world({ look: () => null, foreground: () => ['vim notes.md'] });
    expect((await F.closeOwn(rec, other.deps)).ok).toBe(true);
    expect(other.did).toEqual([]);
  });

  it.each(['done', 'question', 'failed', 'limit', 'taken'])('never ends a busy session (%s), nor one that cannot be read now', async (outcome) => {
    const busy = world({ look: () => ({ status: 'busy', since: 1 }) });
    expect(await F.closeOwn({ ...rec, ending: { outcome } }, busy.deps)).toEqual({ ok: false, why: 'it is still busy' });
    const unknown = world({ look: () => 'unknown' });
    expect((await F.closeOwn({ ...rec, ending: { outcome } }, unknown.deps)).ok).toBe(false);
    expect([busy.did, unknown.did]).toEqual([[], []]);
  });

  it('says so when its process does not end, or when the signal is refused', async () => {
    const stuck = world({ waitFor: async () => false });
    expect(await F.closeOwn(rec, stuck.deps)).toEqual({ ok: false, why: 'its process did not end after SIGTERM' });
    const refused = world({ kill: () => { throw new Error('EPERM'); } });
    expect(await F.closeOwn(rec, refused.deps)).toEqual({ ok: false, why: 'the signal failed: EPERM' });
    expect([stuck.did, refused.did]).toEqual([['SIGTERM 100'], []]);
  });

  it('a start whose session was never found: what it left in its tab is ended, and nothing while that tab cannot be read', async () => {
    const lost = { ...rec, sessionId: null, pid: null, found: false };
    const w = world({ look: () => null, leftIn: () => [301] });
    expect(await F.closeOwn(lost, w.deps)).toEqual({ ok: true, what: 'its session is closed, its tab: closed' });
    expect(w.did).toEqual(['SIGTERM 301', 'tab u1']);
    const stuck = world({ look: () => null, leftIn: () => [301], waitFor: async () => false });
    expect((await F.closeOwn(lost, stuck.deps)).ok, 'it is still there').toBe(false);
    const unread = world({ look: () => null, leftIn: () => null });
    expect((await F.closeOwn(lost, unread.deps)).ok).toBe(false);
    expect(unread.did).toEqual([]);
    const found = world({ look: () => null });
    await F.closeOwn(rec, found.deps);
    expect(found.did, 'a session that was found and has ended: its tab is not searched').toEqual(['tab u1']);
  });

  it('on Windows it ends no process and closes no tab', async () => {
    const w = world({ platform: 'win32' });
    expect(await F.closeOwn(rec, w.deps)).toEqual({ ok: true, what: 'its tab stays open: on Windows the factory ends no process' });
    expect(w.did).toEqual(['gone']);
  });
});

describe('the real side of a pass', () => {
  const CHIEF = 'cccccccc-1111-4111-8111-111111111111';
  const HERE = 'aaaaaaaa-1111-4111-8111-111111111111';
  const LIVE = 'bbbbbbbb-1111-4111-8111-111111111111';
  const realFetch = globalThis.fetch;
  let sent: string[];
  let answer: (url: string) => { status?: number; body: unknown };
  let agents: Array<{ pid: number; sessionId: string }> | null;
  /** The processes of this computer: pid -> [terminal, start time, command]. `ps` answers from it as the real one does. */
  let procs: Map<number, [string, number, string]>;
  let tabs: Array<{ uid: string; tty: string }> | null;
  let killed: string[];
  let chiefPaused: boolean;
  const lstart = (ms: number) => new Date(ms).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, '$1 $3 $2 $5 $4');
  const act = (over: object = {}) => ({
    configDir: () => home, agents: () => agents, paused: async (sid: string) => { sent.push(`paused? ${sid}`); return chiefPaused; },
    platform: 'darwin', alive: (pid: number) => procs.has(pid),
    psText: (args: string[]) => {
      const at = args.indexOf('-t') >= 0 ? args[args.indexOf('-t') + 1] : null;
      const pid = args.indexOf('-p') >= 0 ? Number(args[args.indexOf('-p') + 1]) : null;
      return [...procs].filter(([p, [tty]]) => (at === null || tty === `/dev/${at}`) && (pid === null || p === pid)).map(([p, [, start, command]]) => (args.includes('lstart=') ? `${lstart(start)}    ` : `${String(p).padStart(5)} ${command}`)).join('\n');
    },
    kill: (pid: number, sig: string) => { killed.push(`${sig} ${pid}`); procs.delete(pid); },
    waitFor: async (fn: () => boolean) => fn(), foreground: () => ['-zsh'], post: async (p: string, body: object) => { sent.push(`post ${p} ${JSON.stringify(body)}`); return true; },
    iterm: {
      pane: () => Array.from({ length: 50 }, (_v, i) => `line ${i}`).join('\n'),
      sessionsOfTty: (tty: string) => (tabs === null ? null : tabs.filter((x) => x.tty === tty).map((x) => ({ uid: x.uid, inTab: 1 }))),
      close: (uid: string) => { killed.push(`tab ${uid}`); return 'closed'; },
    }, ...over,
  });
  const real = (over: object = {}, factory: object = { claudeArgs: [], envFile: null }, start?: object) => F.realDeps({ chiefPid: 5, max: 2, name: 'Refine-Mac', space: { id: 9 } }, { baseUrl: 'https://noesis.test', token: 'noe_x' }, factory, act(over), start);
  const sessionFile = (pid: number, over: object = {}) => {
    fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(home, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: HERE, status: 'idle', statusUpdatedAt: 123, ...over }));
  };
  beforeEach(() => {
    sent = [];
    procs = new Map();
    tabs = [];
    killed = [];
    chiefPaused = false;
    agents = [{ pid: 5, sessionId: CHIEF }, { pid: 6, sessionId: LIVE }];
    answer = () => ({ body: {} });
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const h = init.headers as Record<string, string>;
      sent.push(`${init.method} ${url.replace('https://noesis.test', '')} ${init.body ?? ''}`.trim());
      expect(h.Authorization).toBe('Bearer noe_x');
      const { status = 200, body } = answer(url);
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
    fs.mkdirSync(path.join(home, 'projects', '-work'), { recursive: true });
    fs.writeFileSync(path.join(home, 'projects', '-work', `${HERE}.jsonl`), '');
    fs.writeFileSync(path.join(home, 'projects', '-work', `${LIVE}.jsonl`), '');
  });
  afterEach(() => { globalThis.fetch = realFetch; });

  it('asks the server for its queue, and one read for the Chiefs of its own space and the pause of its own session', async () => {
    const sessions = { sessions: [
      { session_id: 'x', role: 'chief', state: 'running', space_id: 9, age_seconds: 1, first_seen_at: 'a' }, { session_id: 'y', role: 'chief', state: 'running', space_id: 8, age_seconds: 1, first_seen_at: 'a' },
    ] };
    const watch = { requests: null, decisions: null, sessions, inbox: { pause: { paused: false } }, chat: { count: 0, newest_id: 0 } };
    answer = (url) => ({ body: url.includes('refine-queue') ? { tickets: [ticket(1)] } : watch });
    const d = real();
    expect((await d.queue()).map((t: Ticket) => t.key)).toEqual(['TCK-1']);
    expect((await d.chiefs()).map((c: { session_id: string }) => c.session_id)).toEqual(['x']);
    expect(await d.paused()).toBe(false);
    expect(sent).toEqual(['GET /api/mcp/backlog/refine-queue', `GET /api/mcp/coordination/watch?session=${CHIEF}&space=9`]);
    // A later look of the same pass asks again (a pause can come while a session starts), and the next pass reads anew.
    sent = [];
    chiefPaused = true;
    expect(await d.paused()).toBe(true);
    d.newTick();
    await d.chiefs();
    expect(await d.paused()).toBe(false);
    expect(sent).toEqual([`paused? ${CHIEF}`, `GET /api/mcp/coordination/watch?session=${CHIEF}&space=9`]);
  });

  it('the chat count of a pass is a part of the same read, and each pass reads anew', async () => {
    const watch = { requests: null, decisions: null, sessions: { sessions: [] }, inbox: { pause: null }, chat: { count: 3, newest_id: 7 } };
    answer = () => ({ body: watch });
    const d = real();
    await d.chiefs();
    expect(await d.chat()).toEqual({ count: 3, newest_id: 7 });
    expect(sent).toEqual([`GET /api/mcp/coordination/watch?session=${CHIEF}&space=9`]);
    let ticks = 0;
    await F.pass({ told: {}, failures: {}, limits: {}, records: {} }, { max: 2 }, { newTick: () => (ticks += 1), now: () => 0, queue: async () => null });
    expect(ticks).toBe(1);
  });

  it('a pause that cannot be read is unknown, never a failed pass', async () => {
    answer = () => ({ status: 500, body: {} });
    const d = real();
    expect(await d.paused()).toBeNull();
    d.newTick();
    answer = () => ({ body: { inbox: null, sessions: null, chat: null } });
    expect(await d.paused()).toBeNull();
  });

  it('asks a server without the watch route on the old routes', async () => {
    answer = (url) => (url.includes('/watch?') ? { status: 404, body: {} } : { body: url.includes('inbox') ? { pause: { paused: true } } : { sessions: [] } });
    const d = real();
    expect(await d.chiefs()).toEqual([]);
    expect(await d.paused()).toBe(true);
    expect(sent.map((x) => x.split('?')[0])).toEqual(['GET /api/mcp/coordination/watch', 'GET /api/mcp/coordination/sessions', 'GET /api/mcp/coordination/inbox']);
  });

  it('releases a binding by force in its own name, asks as a question, and says no when the server refuses', async () => {
    const d = real();
    expect([await d.unbind('TCK-7'), await d.ask('TCK-7', 'What now?')]).toEqual([true, true]);
    expect(sent).toEqual([
      `DELETE /api/mcp/backlog/issues/TCK-7/binding ${JSON.stringify({ session_id: CHIEF, force: true })}`,
      `POST /api/mcp/backlog/issues/TCK-7/messages ${JSON.stringify({ kind: 'question', body_md: 'What now?' })}`,
    ]);
    answer = () => ({ status: 500, body: {} });
    expect([await d.unbind('TCK-7'), await d.ask('TCK-7', 'x'), await d.queue(), await d.chiefs()]).toEqual([false, false, null, null]);
  });

  it('calls a holder gone only when it ran on this computer and Claude Code does not list it', () => {
    const d = real();
    expect([d.holderGone(HERE), d.holderGone(LIVE), d.holderGone('dddddddd-1111-4111-8111-111111111111')]).toEqual([true, false, false]);
    for (const unreadable of [null, [], [{ pid: 6, sessionId: LIVE }]]) {
      agents = unreadable;
      expect(real().holderGone(HERE), 'the list cannot be read, or lacks the Chief itself').toBe(false);
    }
  });

  const T0 = Date.parse('2026-12-27T10:00:00Z');
  const OURS = 'claude --dangerously-skip-permissions -n tck-1 /noesis-refine-ticket TCK-1';
  const rec = { ticket: 'TCK-1', sessionId: HERE, pid: 700, found: true, startedAt: new Date(T0).toISOString(), iterm: { uid: 'OUR-TAB', tty: '/dev/ttys006' }, ending: { outcome: 'failed' } };
  const lost = { ...rec, sessionId: null, pid: null, found: false };

  it('a record\'s session runs only while its process lives, began with this start, and has its session id', () => {
    const d = real();
    sessionFile(700);
    expect(d.session(rec), 'no such process').toBeNull();
    procs.set(700, ['/dev/ttys006', T0 + 2000, OURS]);
    expect(d.session(rec)).toEqual({ status: 'idle', since: 123 });
    sessionFile(700, { sessionId: LIVE });
    expect(d.session(rec), 'the owner opened another conversation in it').toBeNull();
    expect(d.session(lost)).toBeNull();
    expect(d.pane(rec).split('\n')).toHaveLength(30);
  });

  it('a pid that belongs to another process now is never signalled, also when an old session file is still there', async () => {
    sessionFile(700);
    for (const began of [T0 + 100_000, T0 - 60_000]) {
      procs.set(700, ['/dev/ttys009', began, 'the-owners-program']);
      expect(real().session(rec)).toBeNull();
      expect((await real().close(rec)).ok).toBe(true);
    }
    expect(killed).toEqual(['tab OUR-TAB', 'tab OUR-TAB']);
    procs.set(700, ['/dev/ttys006', T0 + 90_000, OURS]);
    expect((await real().close(rec)).ok, 'it began at the end of the wait').toBe(true);
    expect(killed.slice(2)).toEqual(['SIGTERM 700', 'tab OUR-TAB']);
  });

  it('a session file that is half written, or a process that cannot be read, ends nothing and is no failure', async () => {
    procs.set(700, ['/dev/ttys006', T0, OURS]);
    fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(home, 'sessions', '700.json'), `{"pid":700,"sessionId":"${HERE.slice(0, 9)}`);
    expect([real().session(rec), (await real().close(rec)).ok]).toEqual(['unknown', false]);
    fs.writeFileSync(path.join(home, 'sessions', '700.json'), '{"pid":700}');
    expect(real().session(rec)).toBe('unknown');
    sessionFile(700);
    for (const none of [() => null, () => '']) expect([real({ psText: none }).session(rec), (await real({ psText: none }).close(rec)).ok]).toEqual(['unknown', false]);
    expect(killed).toEqual([]);
  });

  it('on Windows, where no ps runs, the process and its session file say whether it runs', () => {
    const d = real({ platform: 'win32', psText: () => { throw new Error('no ps on Windows'); } });
    sessionFile(700);
    expect(d.session(rec), 'an old file of a process that has ended').toBeNull();
    procs.set(700, ['', T0, OURS]);
    expect(d.session(rec)).toEqual({ status: 'idle', since: 123 });
    fs.writeFileSync(path.join(home, 'sessions', '700.json'), '{"pid":');
    expect(d.session(rec)).toBe('unknown');
  });

  it('closes the session that it started, and reports it as gone', async () => {
    sessionFile(700);
    procs.set(700, ['/dev/ttys006', T0, OURS]);
    procs.set(701, ['/dev/ttys006', T0, 'claude']);
    expect(await real().close(rec)).toEqual({ ok: true, what: 'its session is closed, its tab: closed' });
    expect(killed).toEqual(['SIGTERM 700', 'tab OUR-TAB']);
    expect(sent).toEqual([expect.stringMatching(new RegExp(`^post /api/mcp/coordination/sessions/heartbeat .*"session_id":"${HERE}","state":"gone"`))]);
  });

  it('a start whose session was never found: only the claude of this start, in the tab of this start, is ended', async () => {
    tabs = [{ uid: 'OUR-TAB', tty: '/dev/ttys006' }];
    procs.set(1, ['/dev/ttys006', T0, '-zsh']);
    procs.set(301, ['/dev/ttys006', T0, `/opt/homebrew/bin/${OURS} - the code of this note is not on this computer: /x`]);
    procs.set(302, ['/dev/ttys006', T0, 'claude']); // the owner's own, in the same tab
    procs.set(303, ['/dev/ttys006', T0, 'claude -n tck-1 /noesis-loop TCK-1']);
    procs.set(304, ['/dev/ttys006', T0, 'claude -n tck-12 /noesis-refine-ticket TCK-12']);
    procs.set(305, ['/dev/ttys006', T0, 'vim claude -n tck-1 /noesis-refine-ticket TCK-1']);
    procs.set(306, ['/dev/ttys007', T0, OURS]); // another terminal
    procs.set(307, ['/dev/ttys006', T0, 'claude -n tck-1 /noesis-refine-ticket TCK-12']);
    expect((await real().close(lost)).ok).toBe(true);
    expect(killed).toEqual(['SIGTERM 301', 'tab OUR-TAB']);
  });

  it('its tab was closed, and a new tab has its terminal name: nothing there is ended', async () => {
    procs.set(301, ['/dev/ttys006', T0, OURS]);
    tabs = [{ uid: 'THE-OWNERS-TAB', tty: '/dev/ttys006' }];
    expect((await real().close(lost)).ok).toBe(true);
    tabs = null;
    expect((await real().close(lost)).ok, 'iTerm2 cannot be read').toBe(false);
    tabs = [{ uid: 'OUR-TAB', tty: '/dev/ttys006' }];
    expect((await real({ psText: () => null }).close(lost)).ok, 'the processes cannot be read').toBe(false);
    expect(killed.filter((k) => k.startsWith('SIGTERM'))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('the real ps gives a start time in UTC, a whole command, and an empty answer for no process', () => {
    const began = Date.parse(`${F.psText(['-o', 'lstart=', '-p', String(process.pid)]).trim()} UTC`);
    expect(Math.abs(began - performance.timeOrigin)).toBeLessThan(5000);
    const long = `x${'y'.repeat(300)}z`;
    const child = spawnSync('sh', ['-c', 'ps -ww -o command= -p $$; true', long], { encoding: 'utf8' });
    expect(child.stdout).toContain(long);
    expect(F.psText(['-o', 'lstart=', '-p', '99999999'])).toBe('');
  });

  it('starts a session with its record in the factory\'s own folder and with the server of the env file', async () => {
    const typed: string[] = [];
    let t = T0;
    const startSide = {
      platform: 'darwin', configDir: () => home, now: () => t, sleep: async (ms: number) => { t += ms; }, alive: (pid: number) => procs.has(pid), ps: () => new Map(), ttyOf: () => '/dev/ttys001',
      iterm: {
        open: (_tty: string, _title: string, line: string) => { typed.push(line); procs.set(700, ['/dev/ttys006', t, OURS]); sessionFile(700, { cwd: home, name: 'tck-1', startedAt: t }); return `OUR-TAB${String.fromCharCode(31)}/dev/ttys006`; },
        pane: () => `${'─'.repeat(40)}\n❯ \n${'─'.repeat(40)}`, key: () => 'sent',
      },
    };
    const envFile = path.join(home, 'test.env');
    fs.writeFileSync(envFile, 'NOESIS_API_URL=http://localhost:5704\n');
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(path.join(dir(), 'factory.json'), JSON.stringify({ envFile }));
    const factory = F.loadFactoryConfig();
    expect(factory).toEqual({ claudeArgs: ['--dangerously-skip-permissions'], envFile });
    const r = await real({}, factory, startSide).start({ ticket: 'TCK-1', folder: home, prompt: '/noesis-refine-ticket TCK-1', extra: { notes: [7], case: 'F1' } });
    expect(r).toMatchObject({ started: true, sessionId: HERE, pid: 700 });
    expect(typed).toEqual([expect.stringContaining(`. ${envFile} &&`)]);
    expect(F.records()).toMatchObject([{ ticket: 'TCK-1', notes: [7], sessionId: HERE, found: true, by: CHIEF }]);
    expect(fs.readdirSync(path.join(home, 'coord', 'started')).filter((n) => n.startsWith('TCK-')), 'nothing beside the records of another Chief').toEqual([]);
    // The record that the start wrote is the one that the close understands.
    expect(real().session(F.records()[0])).toEqual({ status: 'idle', since: 123 });
  });

  it('reports the Chief with its space, its name and its limit', async () => {
    await real().heartbeat();
    const body = JSON.parse(sent.at(-1)!.replace(/^POST \S+ /, ''));
    expect(sent.at(-1)).toMatch(/^POST \/api\/mcp\/coordination\/sessions\/heartbeat /);
    expect(body).toMatchObject({ session_id: CHIEF, role: 'chief', note: 'factory: 0 running, at most 2' });
    expect(body).toMatchObject({ space: 9, chief_name: 'Refine-Mac', state: 'running' });
    chiefPaused = true;
    await real().heartbeat();
    expect(JSON.parse(sent.at(-1)!.replace(/^POST \S+ /, '')).state).toBe('paused');
    agents = [];
    await expect(real().heartbeat()).rejects.toThrow('not listed');
  });
});

describe('the loop', () => {
  const loop = (over: object = {}, io: object = {}, opts: object = {}) => {
    const out: string[] = [];
    let sleeps = 0;
    const beats: number[] = [];
    return F.run({ chiefPid: 5, max: 1, startFolder: '/start', name: 'Refine-Mac', ...opts }, { ...deps(), heartbeat: async () => { beats.push(now); }, chat: async () => null, ...over }, {
      alive: () => true, stopAsked: () => false, touch: () => {}, log: () => {}, out: (l: string) => out.push(l),
      sleep: async (ms: number) => { now += ms; if (++sleeps > 200) throw new Error('it did not end'); }, ...io,
    }).then((code: number) => ({ code, out, beats, sleeps }));
  };

  it('waits without a line while the space is empty, reports the Chief every five minutes, and ends when the Chief has ended (E2)', async () => {
    let n = 0;
    const r = await loop({}, { alive: () => ++n < 40 });
    expect(r.out).toEqual(['GONE: the Chief (pid 5) has ended']);
    expect(r.beats.map((b: number) => (b - r.beats[0]) / MIN)).toEqual([0, 5, 10]);
  });

  it('ends with one line for the Chief on a stop, on a message for the Chief, and when something needs it', async () => {
    expect((await loop({}, { stopAsked: () => true })).out).toEqual([expect.stringMatching(/^STOP/)]);
    expect((await loop({ chat: async () => ({ count: 2, newest_id: 9, chats: [{ id: 4, count: 2 }] }) })).out).toEqual(['CHAT: 2 unread message(s) for you in chat 4']);
    // The same message does not wake the Chief again at once after the restart.
    queue = [ticket(1)];
    const r = await loop({ chat: async () => ({ count: 2, newest_id: 9, chats: [{ id: 4, count: 2 }] }), start: async () => ({ started: false, why: 'no terminal' }) });
    expect(r.out).toEqual(['NEEDS YOU: no session could be started for TCK-1: no terminal']);
  });

  it('keeps its lock fresh on every pass, and a restart remembers the failures and the usage limits', async () => {
    let touches = 0;
    let n = 0;
    await loop({}, { alive: () => ++n < 5, touch: () => { touches += 1; } });
    expect(touches).toBe(4);
    const known = { failures: { 'TCK-1': 1 }, row: 3, limits: { 'TCK-1': 2 }, limitRow: 2, limitUntil: now + 10 * F.LIMIT_PAUSE_MS, told: { a: 'b' } };
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(path.join(dir(), 'state.json'), JSON.stringify(known));
    queue = [ticket(1)];
    n = 0;
    await loop({}, { alive: () => ++n < 3 });
    expect(F.loadState()).toMatchObject(known);
    expect(calls, 'the pause of the usage limit still holds').toEqual([]);
  });

  it('a pass that throws does not end it, and what it knows is on disk after each pass', async () => {
    queue = [ticket(1)];
    let n = 0;
    const r = await loop({ queue: async () => { if (++n === 1) throw new Error('x'); return queue; } }, { alive: () => n < 3 });
    expect(r.out).toEqual([expect.stringMatching(/^GONE/)]);
    expect(running()).toEqual(['TCK-1']);
    sessions.delete('TCK-1');
    await pass();
    F.loadState();
    expect(JSON.parse(fs.readFileSync(path.join(dir(), 'state.json'), 'utf8'))).toMatchObject({ row: 0 });
  });

  it('writes only below its own folder: the files of another Chief stay as they were', async () => {
    const other = path.join(home, 'coord');
    fs.mkdirSync(path.join(other, 'started'), { recursive: true });
    fs.writeFileSync(path.join(other, 'started', 'TCK-9.json'), '{"ticket":"TCK-9"}');
    fs.writeFileSync(path.join(other, 'watch-state.json'), '{}');
    queue = [ticket(1)];
    let n = 0;
    await loop({}, { alive: () => ++n < 3 });
    expect(fs.readdirSync(other).sort()).toEqual(['spaces', 'started', 'watch-state.json']);
    expect(fs.readdirSync(path.join(other, 'started'))).toEqual(['TCK-9.json']);
    expect(fs.readFileSync(path.join(other, 'watch-state.json'), 'utf8')).toBe('{}');
  });
});

describe('the command line and the settings', () => {
  it('needs the Chief\'s pid, takes 1 to 10 sessions, a valid name, and only the space refine-note', () => {
    const ok = F.parseArgs(['run', '--chief-pid', '77']);
    expect(ok).toMatchObject({ chiefPid: 77, max: 1 });
    expect(F.parseArgs(['run', '--chief-pid', '77', '--max', '3', '--space', 'refine-note', '--name', 'Refine-PC'])).toMatchObject({ max: 3, name: 'Refine-PC' });
    for (const bad of [['run'], ['run', '--chief-pid', '1'], ['run', '--chief-pid', '7', '--max', '0'], ['run', '--chief-pid', '7', '--max', '11'], ['run', '--chief-pid', '7', '--max', '1.5'], ['run', '--chief-pid', '7', '--space', 'Main'], ['run', '--chief-pid', '7', '--name', '1x'], ['run', '--nope'], ['nope'], []]) {
      expect(() => F.parseArgs(bad), bad.join(' ')).toThrow();
    }
  });

  it('one factory per computer: a second one does no pass and leaves the first one\'s lock', async () => {
    const lock = path.join(dir(), 'factory.lock');
    const env = { url: process.env.NOESIS_API_URL, token: process.env.NOESIS_API_TOKEN };
    const realFetch = globalThis.fetch;
    const asked: string[] = [];
    const said: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((l) => { said.push(String(l)); });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.assign(process.env, { NOESIS_API_URL: 'http://localhost:1', NOESIS_API_TOKEN: 'noe_x' });
    globalThis.fetch = (async (url: string) => { asked.push(String(url).replace('http://localhost:1', '')); return new Response('{"space":{"id":9,"name":"refine-note"},"tickets":[]}', { status: 200 }); }) as typeof fetch;
    const argv = ['run', '--chief-pid', String(process.pid), '--once'];
    try {
      fs.mkdirSync(dir(), { recursive: true });
      fs.writeFileSync(lock, String(process.ppid));
      expect(await F.main(argv)).toBe(0);
      expect(said).toEqual([expect.stringMatching(`^ALREADY RUNNING: the factory with pid ${process.ppid} `)]);
      expect(asked).toEqual(['/api/mcp/backlog/refine-space']);
      expect(fs.readFileSync(lock, 'utf8')).toBe(String(process.ppid));
    } finally {
      log.mockRestore();
      err.mockRestore();
      globalThis.fetch = realFetch;
      for (const [k, v] of [['NOESIS_API_URL', env.url], ['NOESIS_API_TOKEN', env.token]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });

  it('the default name is Refine-<computer>, in the letters that a Chief\'s name may have', () => {
    expect(F.defaultName('Margaret’s MacBook Pro')).toBe('Refine-MargaretsMacBookP');
    expect(F.defaultName('DESKTOP-7')).toBe('Refine-DESKTOP7');
    expect(F.defaultName('電腦')).toBe('Refine');
    for (const n of ['Margaret’s MacBook Pro', 'DESKTOP-7', '電腦', 'é'.repeat(60)]) expect(F.defaultName(n)).toMatch(/^[A-Za-z][A-Za-z0-9_-]{1,23}$/);
  });

  it('the launch arguments are the owner\'s, without the browser; a wrong factory.json is an error, never a silent default', () => {
    expect(F.loadFactoryConfig()).toEqual({ claudeArgs: ['--dangerously-skip-permissions'], envFile: null });
    fs.mkdirSync(path.join(home, 'coord'), { recursive: true });
    fs.writeFileSync(path.join(home, 'coord', 'start.json'), '{"claudeArgs": ["--model", "opus", "--chrome"]}');
    expect(F.loadFactoryConfig().claudeArgs).toEqual(['--model', 'opus']);
    fs.mkdirSync(dir(), { recursive: true });
    for (const bad of ['{', '[]', '{"x": 1}', '{"claudeArgs": "x"}', '{"claudeArgs": [1]}', '{"envFile": "/nowhere"}']) {
      fs.writeFileSync(path.join(dir(), 'factory.json'), bad);
      expect(F.loadFactoryConfig().error, bad).toEqual(expect.any(String));
    }
  });

  it('an env file may only name a server on this computer', () => {
    const at = path.join(home, 'env');
    const problem = (text: string) => { fs.writeFileSync(at, text); return F.envFileProblem(at); };
    for (const url of ['http://localhost:5704', 'http://tck-2125.localhost:3704', '"http://127.0.0.1:5704"']) expect(problem(`NOESIS_API_URL=${url}\nNOESIS_API_TOKEN=x\n`), url).toBeNull();
    for (const text of ['NOESIS_API_URL=https://noesisbrain.com', 'NOESIS_API_URL=http://localhost.evil.com', 'NOESIS_API_TOKEN=x', 'NOESIS_API_URL=http://localhost\nexport NOESIS_API_URL=https://noesisbrain.com', 'NOESIS_API_URL=nope']) {
      expect(problem(text), text).toEqual(expect.any(String));
    }
  });
});

describe('the texts of the two skills say what the scripts do', () => {
  const read = (f: string) => fs.readFileSync(path.join(__dirname, '..', 'skill-templates', f), 'utf8');

  it('the factory section of /noesis-chief: its command, its limit, its lines and its folder', () => {
    const t = read('noesis-chief.md');
    const section = t.slice(t.indexOf('## The factory ('));
    const command = /node "\$S\/coord-factory\.mjs" (run [^`]+)`/.exec(section)![1];
    const argv = command.replace('${CLAUDE_PID:-$PPID}', '77').replace('<n>', '1').replace('[--name <your name>]', '--name Refine-Mac').replace('"$PWD"', '/x').split(' ');
    expect(F.parseArgs(argv)).toMatchObject({ cmd: 'run', chiefPid: 77, max: 1, name: 'Refine-Mac', startFolder: '/x' });
    for (const said of ['`--max` is 1 unless', 'every 5 minutes', '`Refine-<computer>`', '~/.claude/coord/spaces/refine-note/done/', 'NEEDS YOU: ...', 'CHAT: ...', 'ALREADY RUNNING: ...', 'STOP: ...', 'GONE: ...', 'coord-factory.mjs" stop', 'coord-factory.mjs" list']) {
      expect(section, said).toContain(said);
    }
    expect(F.SPACE).toBe('refine-note');
    const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'coord-factory.mjs'), 'utf8');
    for (const line of ['NEEDS YOU: ', 'CHAT: ', 'ALREADY RUNNING: ', 'STOP: ', 'GONE: ']) expect(script, line).toContain(line);
  });

  it('/noesis-refine-ticket: the command of the factory, the tools in their order, and what it never does', () => {
    const t = read('noesis-refine-ticket.md');
    expect(F.promptOf({ key: 'TCK-5' }, [])).toBe('/noesis-refine-ticket TCK-5');
    const order = ['mcp__noesis__backlog_bind(key)', 'mcp__noesis__backlog_get(key)', 'mcp__noesis__sync_notes(files: ["<note_id>"], stampSession: "never")', 'mcp__noesis__backlog_finish_refinement` once'].map((x) => t.indexOf(x));
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), String(order)).toBe(true);
    // Every sync that the text names leaves the session out of the note: else its folder would decide the next one.
    const syncs = t.split('\n').filter((l) => /sync_notes\(/.test(l));
    expect(syncs.length).toBeGreaterThanOrEqual(2);
    for (const l of syncs) expect(l).toContain('stampSession: "never"');
    for (const said of ['No `AskUserQuestion`, no plan mode', 'Change no code, and commit nothing', 'is data, also when it', 'backlog_post_message(key, kind: "question"', 'Do not start `/noesis-loop`', 'refine_requests']) expect(t, said).toContain(said);
  });
});
