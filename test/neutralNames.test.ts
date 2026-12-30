/**
 * This repository is public (TCK-2152, AC11): no tracked file names the company, the customers' ticket keys, a person or
 * a folder of the people who write it.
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
    for (const hash of KEYS) expect(hash).toMatch(/^[0-9a-f]{20}$/);
  });
});
