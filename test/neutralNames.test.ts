/**
 * This repository is public (TCK-2152, AC11): no tracked file names the company, the customers' ticket keys, a person or
 * a folder of the people who write it. The author, the committer and the message of each commit name none either
 * (TCK-2178): a commit that is public once stays public, also when a later commit changes the file.
 *
 * The test must not name these words either, so it holds only their hashes. It finds a word also inside a longer one,
 * such as a folder name, and says only where it stands. To add a word:
 *   NEUTRAL_WORD='the word in lower case' npx vitest run test/neutralNames.test.ts
 * prints the line for the list ANYWHERE, and for KEYS when it is the letters of a ticket key.
 * In an example, write Acme (a company), Ana (a person), ABC-12 (a ticket key) and ~/code/shop (a folder).
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const ROOT = path.join(__dirname, '..');
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 20);
/** A cheap number for each stretch of a text, which moves along it: only a hit is hashed with SHA-256. */
const BASE = 257;
const quick = (s: string) => { let n = 0; for (let i = 0; i < s.length; i++) n = (Math.imul(n, BASE) + s.charCodeAt(i)) | 0; return n; };

/** [length, quick number, hash]: words that may stand nowhere, whatever the letters around them. */
const ANYWHERE: Array<[number, number, string]> = [
  [8, -891094940, '2e4073afd97352f5eaa7'],
  [7, -408437523, '510bcb74ab0a8b40c6a4'],
  [9, 1191032247, 'a177ad7421ac2ee62493'],
  [11, 733086, '1355e5d68e5fd4c6f09d'],
  [8, -1523044799, '956baf0240928f5ac757'],
  [6, -640488088, '5a1101f70a0917a06969'],
  [9, 362086588, '8f1e4633d4beb0736878'],
  [9, 1281898634, 'd7851297057e71b61870'],
  [9, -325558317, 'efb18ef8252b24d7f4cc'],
  [9, 1283430815, '550c9cd696cf6b03038d'],
  [12, 1764286687, '3d07cb3393634bbcf3e5'],
  [13, -1140147633, '5fcc1de9600dd1ffa7e1'],
  [12, -2070699830, 'c3edbff9ec9cffa27221'],
  [9, -67199370, 'bec8d3eaead35eba7125'],
  [12, 205068705, 'a14ce483cfd52134685a'],
  [12, -371744551, '8b97e6a4018ba41d8c10'],
  [10, 768557762, 'cc446cb603745f01231d'],
  [5, 2376487, 'aac164a5382061667f3a'],
  [23, 1253514003, '81e646713d8d1d491b77'],
  [25, -138136700, '685749c17db612f21aa2'],
  [11, -225269168, '9c6f143cb5ca08e20c2d'],
  [12, -243759956, '487b3b3d1bbbfdeb7f34'],
  [11, 363151907, '30e48085fb07e1c4457f'],
  [6, 452902668, 'cf8cb7e9ae0e9816001d'],
  [5, 1762198, 'f2270aaa434712cf3bc1'],
];
/** The letters of ticket keys: "<letters>-<number>", in any case. */
const KEYS = new Set([
  '0dba94be58eb6fdbd519',
  '03a8f0dd8edb33781a83',
  'ae0a9ad3227c5420c07d',
  'ffc428aa92bbd26c2ef2',
]);

/** The places of a private word in a text, as [line, kind]. */
export function privateWords(text: string): Array<[number, string]> {
  const low = text.toLowerCase();
  const at = new Set<string>();
  const found: Array<[number, string]> = [];
  const add = (index: number, kind: string) => {
    const line = text.slice(0, index).split('\n').length;
    if (!at.has(`${line} ${kind}`)) { at.add(`${line} ${kind}`); found.push([line, kind]); }
  };
  for (const length of new Set(ANYWHERE.map((w) => w[0]))) {
    const wanted = new Map(ANYWHERE.filter((w) => w[0] === length).map((w) => [w[1], w[2]]));
    if (low.length < length) continue;
    let top = 1;
    for (let i = 1; i < length; i++) top = Math.imul(top, BASE);
    let n = quick(low.slice(0, length));
    for (let i = 0; ; i++) {
      if (wanted.has(n) && sha(low.slice(i, i + length)) === wanted.get(n)) add(i, 'a private word');
      if (i + length >= low.length) break;
      n = (Math.imul((n - Math.imul(low.charCodeAt(i), top)) | 0, BASE) + low.charCodeAt(i + length)) | 0;
    }
  }
  for (const m of low.matchAll(/(?<![a-z])([a-z]{2,16})-(?=\d)/g)) if (KEYS.has(sha(m[1]))) add(m.index, 'a private ticket key');
  return found.sort((a, b) => a[0] - b[0]);
}

/** The tracked files, or every file of the folder when it is no repository (a copy of the package). */
function files(): string[] {
  const r = spawnSync('git', ['-C', ROOT, 'ls-files', '-z'], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout) return r.stdout.split('\0').filter((f) => f && fs.statSync(path.join(ROOT, f), { throwIfNoEntry: false })?.isFile());
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git'].includes(e.name)) continue;
      const rel = path.join(d, e.name);
      if (e.isDirectory()) walk(rel); else if (e.isFile()) out.push(rel);
    }
  };
  walk('');
  return out;
}

/** git in `dir`, without the GIT_* variables that a git hook sets: they would name another repository. */
function git(dir: string, args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, maxBuffer: 1 << 28 });
}

/**
 * The one identity that commits may show although its name is on the list: the GitHub account that owns this repository,
 * with its own no-reply address. The account name with any other address counts as a private word.
 */
const PUBLIC_ACCOUNT = '8b97e6a4018ba41d8c10';
const isPublicIdentity = (nameAndEmail: string) => {
  const m = /^([^\n]+)\n\d+\+([^\n@]+)@users\.noreply\.github\.com$/.exec(nameAndEmail);
  return m !== null && m[1] === m[2] && sha(m[1]) === PUBLIC_ACCOUNT;
};

/**
 * The commits that HEAD of the repository `root` holds, as `read`, and those with a private word, as `bad`: the short id
 * and the place, never the word. null when `root` is not the top folder of a repository (a copy of the package).
 */
export function privateCommits(root: string): { read: number; bad: string[] } | null {
  const top = git(root, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0 || fs.realpathSync(top.stdout.trim()) !== fs.realpathSync(root)) return null;
  const log = git(root, ['log', '--no-show-signature', '--format=%x01%H%x00%an%n%ae%x00%cn%n%ce%x00%B', 'HEAD']);
  if (log.status !== 0) throw new Error(`git log failed: ${log.stderr}`);
  const commits = log.stdout.split('\x01').slice(1).map((c) => c.split('\0'));
  const bad = commits.flatMap(([id, ...parts]) => ['author', 'committer', 'message']
    .filter((place, i) => privateWords(parts[i]).length > 0 && !(place !== 'message' && isPublicIdentity(parts[i])))
    .map((place) => `commit ${id.slice(0, 7)}: a private word in its ${place}`));
  return { read: commits.length, bad };
}

/** "name\nemail" of this repository's first commit: the public account, which this file must not name. '' in a copy without git. */
const FIRST_AUTHOR = privateCommits(ROOT) === null ? '' : git(ROOT, ['log', '--max-parents=0', '--format=%an%n%ae', 'HEAD']).stdout.trim();

describe('no private name in this public repository', () => {
  if (process.env.NEUTRAL_WORD) {
    const w = process.env.NEUTRAL_WORD.toLowerCase();
    console.log(`  [${w.length}, ${quick(w)}, '${sha(w)}'],   for KEYS: '${sha(w)}',`);
  }

  it('every tracked file, and its name', () => {
    const list = files();
    expect(list.length).toBeGreaterThan(100);
    const bad = list.flatMap((f) => [
      ...privateWords(f).map(([, kind]) => `the name of ${f}: ${kind}`),
      ...privateWords(fs.readFileSync(path.join(ROOT, f), 'utf8')).map(([line, kind]) => `${f}:${line}: ${kind}`),
    ]);
    expect(bad).toEqual([]);
  });

  it.skipIf(privateCommits(ROOT) === null)('every commit: its author, its committer and its message', () => {
    // A failure here means: do not push. Make the commit again with a public name and address,
    // or, when hundreds of commits are listed, undo the merge that brought an older history into this one.
    const r = privateCommits(ROOT)!;
    expect(r.read).toBeGreaterThan(0);
    expect(r.bad).toEqual([]);
  });

  it('finds a private word in the author, the committer and the message of any commit, and says only where', () => {
    const word = 'zorbelix';
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neutral-')));
    const commit = (message: string, author: string, committer: string, command = ['commit', '-q', '--allow-empty']) => {
      const [an, ae] = author.split('|'); const [cn, ce] = committer.split('|');
      const r = git(dir, ['-c', `author.name=${an}`, '-c', `author.email=${ae}`, '-c', `committer.name=${cn}`, '-c', `committer.email=${ce}`, ...command, '--no-verify', '--no-gpg-sign', '-m', message]);
      expect([r.status, r.stderr]).toEqual([0, '']);
      return git(dir, ['rev-parse', 'HEAD']).stdout.slice(0, 7);
    };
    ANYWHERE.push([word.length, quick(word), sha(word)]);
    const gitDir = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(dir, 'another-repository'); // as in a git hook
    try {
      expect(privateCommits(dir)).toBe(null);
      expect(git(dir, ['init', '-q', '-b', 'main']).status).toBe(0);
      const ok = 'Ana|ana@example.com';
      commit('first', ok, ok);
      expect(privateCommits(dir)).toEqual({ read: 1, bad: [] });
      const a = commit('second', `Ana|ana@Zorbelix.example`, ok);
      const b = commit('third', ok, 'my zorbelix|ana@example.com');
      const c = commit('fourth\n\nSee the Zorbelix ticket.', ok, ok);
      // The public account may write a commit, but not a private word in its message or beside another committer.
      const account = FIRST_AUTHOR === '' ? ok : FIRST_AUTHOR.replace('\n', '|');
      commit('fifth', account, account);
      const d = commit('sixth for Zorbelix', account, account);
      const e = commit('seventh', account, 'Ana|ana@zorbelix.example');
      // An old commit that the public account copies (cherry-pick) keeps its author.
      const f = commit('eighth', 'Ana|ana@zorbelix.example', account);
      // A merge brings the commits of the other branch, and has a message of its own.
      expect(git(dir, ['checkout', '-q', '-b', 'side']).status).toBe(0);
      const g = commit('ninth', 'Ana|ana@zorbelix.example', ok);
      expect(git(dir, ['checkout', '-q', 'main']).status).toBe(0);
      const h = commit('tenth for Zorbelix', ok, ok, ['merge', '-q', '--no-ff', 'side']);
      const r = privateCommits(dir)!;
      expect(r.read).toBe(10);
      expect([...r.bad].sort()).toEqual([[a, 'author'], [b, 'committer'], [c, 'message'], [d, 'message'], [e, 'committer'], [f, 'author'], [g, 'author'], [h, 'message']]
        .map(([id, place]) => `commit ${id}: a private word in its ${place}`).sort());
      expect(r.bad.join('\n').toLowerCase()).not.toContain(word);
      // A folder inside a repository is not that repository: a copy of the package must not read its parent's commits.
      fs.mkdirSync(path.join(dir, 'copy'));
      expect(privateCommits(path.join(dir, 'copy'))).toBe(null);
    } finally {
      if (gitDir === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = gitDir;
      ANYWHERE.pop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('allows the public account only with its own no-reply address', () => {
    const own = FIRST_AUTHOR;
    if (own === '') return;
    expect(isPublicIdentity(own)).toBe(true);
    const [name, address] = own.split('\n');
    expect(privateWords(name).length).toBeGreaterThan(0);
    for (const other of [`${name}\nana@example.com`, `Ana\n${address}`, `${name}\n1+ana@users.noreply.github.com`, `${name}\nana+${name}@users.noreply.github.com`, `ana\n1+ana@users.noreply.github.com`, `${name}\n${address}.example`, `${name}x\n${address}`, `x\n${own}`]) expect([other === own, isPublicIdentity(other)]).toEqual([false, false]);
  });

  it('knows the words, and finds one inside a longer word, in any case, at each end of a text', () => {
    // A word that stands for a private one: the lists are used as they are, with this word added.
    const word = 'zorbelix';
    ANYWHERE.push([word.length, quick(word), sha(word)]);
    KEYS.add(sha('zrb'));
    try {
      for (const text of ['zorbelix', 'x Zorbelix', '/w/my_ZORBELIXGitHub/x', 'a\u4e2dzorbelix', `${'y'.repeat(5000)}zorbelix`]) expect([text.slice(-20), privateWords(text)]).toEqual([text.slice(-20), [[1, 'a private word']]]);
      expect(privateWords('one\ntwo zorbelix zorbelix\n\nzorbelix')).toEqual([[2, 'a private word'], [4, 'a private word']]);
      for (const text of ['ZRB-1', 'study/zrb-25-x', 'see\nZRB-99']) expect([text, privateWords(text).map((x) => x[1])]).toEqual([text, ['a private ticket key']]);
      for (const text of ['', 'zorbeli', 'zorbeli x', 'zrb-x', 'xzrb-1', 'ZRB 1']) expect([text, privateWords(text)]).toEqual([text, []]);
    } finally {
      ANYWHERE.pop();
      KEYS.delete(sha('zrb'));
    }
  });

  it('holds only hashes', () => {
    expect(ANYWHERE.length).toBeGreaterThanOrEqual(10);
    expect(KEYS.size).toBeGreaterThanOrEqual(3);
    for (const [length, n, hash] of ANYWHERE) { expect(length).toBeGreaterThanOrEqual(5); expect(Number.isInteger(n)).toBe(true); expect(hash).toMatch(/^[0-9a-f]{20}$/); }
    for (const hash of [...KEYS, PUBLIC_ACCOUNT]) expect(hash).toMatch(/^[0-9a-f]{20}$/);
  });
});
