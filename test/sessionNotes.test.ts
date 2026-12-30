/**
 * session-notes.mjs finds the notes that Claude Code changed in a session, for /noesis-refine-note today and session.
 * It reads the session records of Claude Code, so each test writes records of its own into a temporary folder.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const TOOL = path.join(__dirname, '..', 'skill-templates', 'files', 'tools', 'session-notes.mjs');
const A = '11111111-aaaa-4aaa-8aaa-000000000001';
const B = '22222222-bbbb-4bbb-8bbb-000000000002';

let home: string;
let work: string;
const DAY = 24 * 3600_000;

/** One line of a session record: a tool call at a time. */
const call = (name: string, input: unknown, at = Date.now(), cwd = work) =>
  JSON.stringify({ type: 'assistant', cwd, timestamp: new Date(at).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'x' }, { type: 'tool_use', name, input }] } });

function record(id: string, lines: string[], { at = Date.now(), folder = '-work', sub = '' } = {}) {
  const dir = path.join(home, '.claude', 'projects', folder, ...(sub ? [id, 'subagents'] : []));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sub || id}.jsonl`);
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  fs.utimesSync(file, new Date(at), new Date(at));
}

function file(rel: string) {
  const p = path.join(work, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, 'x\n');
  return p;
}

function run(args: string[], env: Record<string, string> = {}) {
  const e: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home, ...env };
  for (const k of ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_SESSION_ID']) if (!(k in env)) delete e[k];
  const r = spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', env: e as NodeJS.ProcessEnv, timeout: 20_000 });
  return { code: r.status, out: r.stdout.split('\n').filter(Boolean), err: r.stderr.trim() };
}

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'session notes ')));
  work = path.join(home, 'work');
  fs.mkdirSync(work);
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe('session-notes.mjs', () => {
  it('prints the notes that Write, Edit, MultiEdit and sync_notes touched, the last change first, each once', () => {
    const [a, b, c, d] = ['a.md', 'b c.md', 'c.MD', 'd.md'].map(file);
    const t = Date.now();
    record(A, [
      call('Write', { file_path: a, content: '' }, t - 5000),
      call('Edit', { file_path: b }, t - 4000),
      call('MultiEdit', { file_path: c }, t - 3000),
      call('mcp__noesis__sync_notes', { files: [d] }, t - 2000),
      call('Edit', { file_path: a }, t - 1000),
      call('Read', { file_path: file('read.md') }, t),
      call('Bash', { command: `cat ${file('cat.md')}` }, t),
    ], { at: t });
    expect(run(['--last'])).toEqual({ code: 0, out: [a, d, c, b], err: '' });
  });

  it('takes a path from the folder of the session, and ~ from the home folder', () => {
    const rel = file('sub/rel.md');
    const tilde = path.join(home, 'Noesis', 'tilde.md');
    fs.mkdirSync(path.dirname(tilde));
    fs.writeFileSync(tilde, 'x');
    record(A, [call('Edit', { file_path: 'sub/rel.md' }, 2000), call('mcp__claude_ai_Noesis__sync_notes', { files: ['~/Noesis/tilde.md'] }, 1000)]);
    expect(run(['--last']).out).toEqual([rel, tilde]);
  });

  it('leaves out files that are gone, a sync that only tried, and the files of Claude Code', () => {
    const kept = file('kept.md');
    const gone = file('gone.md');
    fs.rmSync(gone);
    const own = path.join(home, '.claude', 'plans', 'plan.md');
    fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.writeFileSync(own, 'x');
    record(A, [
      call('Write', { file_path: gone }),
      call('Write', { file_path: own }),
      call('mcp__noesis__sync_notes', { files: [file('tried.md')], dryRun: true }),
      call('Write', { file_path: kept }),
    ]);
    expect(run(['--last']).out).toEqual([kept]);
  });

  it('keeps a folder whose name only starts like the folder of Claude Code', () => {
    const p = path.join(home, '.claude-notes', 'n.md');
    fs.mkdirSync(path.dirname(p));
    fs.writeFileSync(p, 'x');
    record(A, [call('Write', { file_path: p })]);
    expect(run(['--last']).out).toEqual([p]);
  });

  it('reads the records of all subagents of a session', () => {
    const [own, sub, sub2] = [file('own.md'), file('sub.md'), file('sub2.md')];
    record(A, [call('Write', { file_path: own }, 1000)]);
    record(A, [call('Write', { file_path: sub }, 2000)], { sub: 'agent-1' });
    record(A, [call('Write', { file_path: sub2 }, 3000)], { sub: 'agent-2' });
    expect(run(['--session', A]).out).toEqual([sub2, sub, own]);
  });

  it('takes each file of one sync, and each tool call of one line', () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(file);
    record(A, [call('mcp__noesis__sync_notes', { files: [a, b] }, 1000), JSON.stringify({ cwd: work, timestamp: new Date(2000).toISOString(), message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: a } }, { type: 'tool_use', name: 'Edit', input: { file_path: c } }] } })]);
    expect(run(['--last']).out.sort()).toEqual([a, b, c]);
  });

  it('leaves out what is no record: another file in the folder, a dead link, a folder that cannot be read', () => {
    const a = file('a.md');
    record(A, [call('Write', { file_path: a })]);
    const projects = path.join(home, '.claude', 'projects');
    fs.writeFileSync(path.join(projects, '.DS_Store'), 'x');
    fs.writeFileSync(path.join(projects, '-work', 'notes.txt'), call('Write', { file_path: file('txt.md') }));
    fs.symlinkSync(path.join(home, 'gone'), path.join(projects, '-work', `${B}.jsonl`));
    fs.mkdirSync(path.join(projects, '-work', 'folder.jsonl'));
    fs.mkdirSync(path.join(projects, '-work', A, 'subagents'), { recursive: true });
    fs.symlinkSync(path.join(home, 'gone'), path.join(projects, '-work', A, 'subagents', 'agent-9.jsonl'));
    // A project folder that is gone, and the same folder under a second name.
    fs.symlinkSync(path.join(home, 'gone'), path.join(projects, '-gone'));
    fs.symlinkSync(path.join(projects, '-work'), path.join(projects, '-work-link'));
    const locked = path.join(projects, '-locked');
    fs.mkdirSync(locked);
    fs.chmodSync(locked, 0o000);
    try {
      expect(run(['--today'])).toEqual({ code: 0, out: [a], err: '' });
      expect(run(['--last'])).toEqual({ code: 0, out: [a], err: '' });
      expect(run(['--session', A])).toEqual({ code: 0, out: [a], err: '' });
      expect(run(['--session', B]).code).toBe(1);
    } finally {
      fs.chmodSync(locked, 0o700);
    }
  });

  it('a line without a time counts for its session, and never for today', () => {
    const a = file('a.md');
    record(A, [call('Write', { file_path: a }).replace(/"timestamp":"[^"]*",/, '')]);
    expect([run(['--last']).out, run(['--today']).out]).toEqual([[a], []]);
  });

  it('knows the sync tool by its whole name', () => {
    record(A, [call('mcp__noesis__sync_notes_later', { files: [file('a.md')] }), call('my__sync_notes', { files: [file('b.md')] })]);
    expect(run(['--last']).out).toEqual([]);
  });

  it('goes on after a broken line, a line of another shape and a wrong path', () => {
    const ok = file('ok.md');
    record(A, [
      '{"tool_use" broken', '"tool_use"', '{"message":{"content":"\\"tool_use\\""}}',
      call('Write', { file_path: 7 }), call('Write', {}), call('mcp__noesis__sync_notes', { files: 'no-list.md' }), call('mcp__noesis__sync_notes', { files: [null, 3] }),
      call('Write', { file_path: ok }),
    ]);
    expect(run(['--last'])).toEqual({ code: 0, out: [ok], err: '' });
  });

  describe('--today', () => {
    it('takes changes since midnight only, also from a session that began before', () => {
      const midnight = new Date().setHours(0, 0, 0, 0);
      const [old, now, other] = [file('old.md'), file('now.md'), file('other.md')];
      record(A, [call('Write', { file_path: old }, midnight - 1000), call('Write', { file_path: now }, midnight)]);
      record(B, [call('Write', { file_path: other }, midnight - DAY)], { at: midnight - DAY });
      expect(run(['--today']).out).toEqual([now]);
      const second = file('second.md');
      record('33333333-cccc-4ccc-8ccc-000000000003', [call('Write', { file_path: second }, midnight + 5)]);
      expect(run(['--today']).out).toEqual([second, now]);
    });

    it('finds the work of a subagent after the last line of its session', () => {
      const midnight = new Date().setHours(0, 0, 0, 0);
      const sub = file('sub.md');
      record(A, [call('Write', { file_path: file('old.md') }, midnight - DAY)], { at: midnight - DAY });
      record(A, [call('Write', { file_path: sub }, midnight + 1)], { sub: 'agent-1' });
      expect(run(['--today']).out).toEqual([sub]);
    });

    it('says so when there is nothing, also with no record at all', () => {
      expect(run(['--today'])).toEqual({ code: 0, out: [], err: 'no note was changed' });
    });
  });

  describe('which session', () => {
    it('--last is the newest session, but never the one that asks', () => {
      const [a, b] = [file('a.md'), file('b.md')];
      record(A, [call('Write', { file_path: a })], { at: Date.now() - 60_000, folder: '-one' });
      record(B, [call('Write', { file_path: b })], { folder: '-two' });
      expect(run(['--last']).out).toEqual([b]);
      expect(run(['--last'], { CLAUDE_CODE_SESSION_ID: B }).out).toEqual([a]);
    });

    it('--session takes the start of an id, and refuses one that fits two sessions or none', () => {
      const a = file('a.md');
      record(A, [call('Write', { file_path: a })]);
      expect(run(['--session', A.slice(0, 8)]).out).toEqual([a]);
      expect(run(['--session', A.slice(4, 14)]).code).toBe(1);
      expect(run(['--session', 'ffffffff'])).toEqual({ code: 1, out: [], err: 'no session on this computer has the id ffffffff' });
      record(A.replace(/1$/, '9'), []);
      expect(run(['--session', A.slice(0, 8)])).toEqual({ code: 1, out: [], err: `2 sessions start with ${A.slice(0, 8)}: give more of the id` });
      expect(run(['--session', A]).out).toEqual([a]);
    });

    it('uses the folder that CLAUDE_CONFIG_DIR names', () => {
      record(A, [call('Write', { file_path: file('a.md') })]);
      expect(run(['--last'], { CLAUDE_CONFIG_DIR: path.join(home, 'empty') }).out).toEqual([]);
    });
  });

  it('--files prints the other files, and no note', () => {
    const [note, code] = [file('a.md'), file('src/app.ts')];
    record(A, [call('Write', { file_path: note }), call('Edit', { file_path: code })]);
    expect(run(['--last', '--files'])).toEqual({ code: 0, out: [code], err: '' });
    expect(run(['--files', '--last', '--json']).out.join('')).toContain('app.ts');
    fs.rmSync(code);
    expect(run(['--last', '--files']).err).toBe('no other file was changed');
  });

  it('--json gives the path, the time and the session', () => {
    const a = file('a.md');
    record(A, [call('Write', { file_path: a }, Date.UTC(2027, 0, 2, 3, 4, 5))]);
    expect(JSON.parse(run(['--last', '--json']).out.join('\n'))).toEqual([{ path: a, at: '2027-01-02T03:04:05.000Z', session: A }]);
    const [b, c] = [file('b.md'), file('c.md')];
    record(B, [call('Write', { file_path: b })]);
    record('33333333-cccc-4ccc-8ccc-000000000003', [call('Write', { file_path: c })]);
    const today = new Map(JSON.parse(run(['--today', '--json']).out.join('\n')).map((n: { path: string; session: string }) => [n.path, n.session]));
    expect([today.get(b), today.get(c)]).toEqual([B, '33333333-cccc-4ccc-8ccc-000000000003']);
    expect(JSON.parse(run(['--today', '--json'], { CLAUDE_CONFIG_DIR: path.join(home, 'empty') }).out.join('\n'))).toEqual([]);
  });

  it.each([[[]], [['--session']], [['--session', 'short']], [['--session', '../../etc/x']], [['--today', '--last']], [['today']]])('refuses %j and says how to use it', (args) => {
    const r = run(args as string[]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^usage: node session-notes\.mjs --today \| --last \| --session <id>/);
  });
});
