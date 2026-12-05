/**
 * Unit tests — text-level three-way merge, part 1 (TCK-1996, AC5): the sentence tokenizer and
 * the token merge.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { splitSentences, mergeTokens } from '../src/tools/textMerge.js';

const PKG = path.resolve(__dirname, '..');

/** Every line break is the last character of its token. */
function breaksEndTokens(tokens: string[]): boolean {
  return tokens.every((t) => {
    const nl = t.indexOf('\n');
    return nl === -1 || nl === t.length - 1;
  });
}

/** A small seeded generator, so a failing case reproduces. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const FRAGMENTS = [
  'Alpha', ' beta', '. ', '! ', '? ', '?! ', '... ', '\n', '\r\n', '\n\n', '。', '！', '？', '」', '）',
  '甲乙', ' ', '\t', '`code. x`', '``a ` b``', '`', '[link. text](https://x.y/a.b)', '](', ')', '[',
  'https://example.com/v1.2/p. q', '<https://a.b/c>', 'e.g. ', 'i.e. ', 'etc. ', 'vs. ', 'Mr. ', 'Dr. ',
  '1. ', '  12. ', '3.14', 'v2.0.1', '"', "'", '”', '**', '_', '# ', '- ', '| a | b |', '😀', '\u0000',
];

function randomText(next: () => number): string {
  const n = Math.floor(next() * 40);
  let s = '';
  for (let i = 0; i < n; i++) s += FRAGMENTS[Math.floor(next() * FRAGMENTS.length)];
  return s;
}

describe('splitSentences', () => {
  it('splits a paragraph into its sentences, each keeping the space after it', () => {
    expect(splitSentences('A1. B1. C1.')).toEqual(['A1. ', 'B1. ', 'C1.']);
    expect(splitSentences('Really?! Yes... Ok')).toEqual(['Really?! ', 'Yes... ', 'Ok']);
    expect(splitSentences('One.  Two.\tThree')).toEqual(['One.  ', 'Two.\t', 'Three']);
    expect(splitSentences('Is it? Yes. No! Ok')).toEqual(['Is it? ', 'Yes. ', 'No! ', 'Ok']);
    expect(splitSentences('The query took 30 ms. The index helped.')).toEqual(['The query took 30 ms. ', 'The index helped.']);
  });

  it('splits CJK sentences without spaces', () => {
    expect(splitSentences('甲一。乙一。丙一。')).toEqual(['甲一。', '乙一。', '丙一。']);
    expect(splitSentences('好嗎？好！走。')).toEqual(['好嗎？', '好！', '走。']);
    expect(splitSentences('他說「好。」然後')).toEqual(['他說「好。」', '然後']);
    expect(splitSentences('Hi!。Next')).toEqual(['Hi!。', 'Next']);
  });

  it('ends a token after every line break', () => {
    expect(splitSentences('line one\nline two')).toEqual(['line one\n', 'line two']);
    expect(splitSentences('A.\nB')).toEqual(['A.\n', 'B']);
    expect(splitSentences('甲。\n乙')).toEqual(['甲。\n', '乙']);
    expect(splitSentences('a\r\nb')).toEqual(['a\r\n', 'b']);
    expect(splitSentences('甲。\r\n乙')).toEqual(['甲。\r\n', '乙']);
    expect(splitSentences('\n\n')).toEqual(['\n', '\n']);
  });

  it('keeps closing quotes, brackets and emphasis with the sentence', () => {
    expect(splitSentences('He said "Hi." Then')).toEqual(['He said "Hi." ', 'Then']);
    expect(splitSentences('(See this.) Next')).toEqual(['(See this.) ', 'Next']);
    expect(splitSentences('**Bold.** Next')).toEqual(['**Bold.** ', 'Next']);
    for (const c of [')', ']', '"', "'", '”', '’', '»', '」', '』', '）', '】', '*', '_']) {
      expect(splitSentences(`Hi.${c} Next`)).toEqual([`Hi.${c} `, 'Next']);
      expect(splitSentences(`好。${c}然後`)).toEqual([`好。${c}`, '然後']);
    }
  });

  it('does not split inside inline code, link syntax or a URL', () => {
    expect(splitSentences('Run `a. b` now. Next')).toEqual(['Run `a. b` now. ', 'Next']);
    expect(splitSentences('Run ``x. `y` z`` now. Next')).toEqual(['Run ``x. `y` z`` now. ', 'Next']);
    expect(splitSentences('See [a. b](http://x.y/z.html) here. Next')).toEqual(['See [a. b](http://x.y/z.html) here. ', 'Next']);
    expect(splitSentences('See [Fig 1. Overview][fig1] here. Next')).toEqual(['See [Fig 1. Overview][fig1] here. ', 'Next']);
    expect(splitSentences('See [see [1]. more](https://x.y) here. Next')).toEqual(['See [see [1]. more](https://x.y) here. ', 'Next']);
    expect(splitSentences('[a](https://x.com "Title. More") here. Next')).toEqual(['[a](https://x.com "Title. More") here. ', 'Next']);
    expect(splitSentences('Mail <https://x.com/路。> ok. Next')).toEqual(['Mail <https://x.com/路。> ok. ', 'Next']);
    expect(splitSentences('Mail <https://x.com/路？> ok')).toEqual(['Mail <https://x.com/路？> ok']);
    expect(splitSentences('Go to https://x.com/a.b/c?d=1. e here. Next')).toEqual(['Go to https://x.com/a.b/c?d=1. ', 'e here. ', 'Next']);
    expect(splitSentences('Go to https://x.com/a. b/c now')).toEqual(['Go to https://x.com/a. ', 'b/c now']);
    expect(splitSentences('Get https://x.com/v1.2/p now. Next')).toEqual(['Get https://x.com/v1.2/p now. ', 'Next']);
    expect(splitSentences('見 https://x.com/路。徑 這裡。好')).toEqual(['見 https://x.com/路。徑 這裡。', '好']);
  });

  it('ends a sentence right after inline code, link syntax or a URL', () => {
    expect(splitSentences('Run `x`. Next')).toEqual(['Run `x`. ', 'Next']);
    expect(splitSentences('See [a](./b.md). Next')).toEqual(['See [a](./b.md). ', 'Next']);
    expect(splitSentences('See [the docs](https://x.com/a). Then run it.')).toEqual(['See [the docs](https://x.com/a). ', 'Then run it.']);
    expect(splitSentences('Docs are at https://example.com/guide. Then run it.')).toEqual(['Docs are at https://example.com/guide. ', 'Then run it.']);
    expect(splitSentences('Go to **https://x.com/a.** Next')).toEqual(['Go to **https://x.com/a.** ', 'Next']);
    expect(splitSentences('見 https://x.com/路。 好')).toEqual(['見 https://x.com/路。 ', '好']);
    // A bare URL ends before every trailing sentence mark and closing mark.
    for (const m of ['!', '?']) {
      expect(splitSentences(`Go to https://x.com/a${m} Next`)).toEqual([`Go to https://x.com/a${m} `, 'Next']);
    }
    for (const c of [')', ']', '"', "'", '”', '’', '»', '」', '』', '）', '】', '*', '_']) {
      expect(splitSentences(`Go to https://x.com/a.${c} Next`)).toEqual([`Go to https://x.com/a.${c} `, 'Next']);
      expect(splitSentences(`見 https://x.com/路。${c} 好`)).toEqual([`見 https://x.com/路。${c} `, '好']);
    }
    for (const m of ['。', '！', '？']) {
      expect(splitSentences(`見 https://x.com/路${m} 好`)).toEqual([`見 https://x.com/路${m} `, '好']);
    }
    expect(splitSentences('Is it at https://x.com/a? Yes! See <https://a.b/c>. Ok')).toEqual(['Is it at https://x.com/a? ', 'Yes! ', 'See <https://a.b/c>. ', 'Ok']);
  });

  it('does not split after a list marker, in a number, or after an abbreviation', () => {
    expect(splitSentences('1. First item. Second.')).toEqual(['1. First item. ', 'Second.']);
    expect(splitSentences('  12. Item')).toEqual(['  12. Item']);
    expect(splitSentences('> 1. First item. Second.')).toEqual(['> 1. First item. ', 'Second.']);
    expect(splitSentences('- 1. Nested. Second.')).toEqual(['- 1. Nested. ', 'Second.']);
    expect(splitSentences('* 1. Star. Second.')).toEqual(['* 1. Star. ', 'Second.']);
    expect(splitSentences('+ 1. Plus. Second.')).toEqual(['+ 1. Plus. ', 'Second.']);
    expect(splitSentences('> > 2. Deep')).toEqual(['> > 2. Deep']);
    expect(splitSentences('Intro.\n1. First item.')).toEqual(['Intro.\n', '1. First item.']);
    expect(splitSentences('Step 2. Next')).toEqual(['Step 2. ', 'Next']);
    // Only a full stop can be a list marker or end an abbreviation.
    expect(splitSentences('2! Yes')).toEqual(['2! ', 'Yes']);
    expect(splitSentences('Who, Dr? Yes.')).toEqual(['Who, Dr? ', 'Yes.']);
    expect(splitSentences('Pi is 3.14 today. Next')).toEqual(['Pi is 3.14 today. ', 'Next']);
    expect(splitSentences('Use v2.0.1 now. Next')).toEqual(['Use v2.0.1 now. ', 'Next']);
    for (const abbr of ['e.g.', 'i.e.', 'etc.', 'vs.', 'Mr.', 'Dr.', 'E.g.']) {
      expect(splitSentences(`Use ${abbr} this. Next`)).toEqual([`Use ${abbr} this. `, 'Next']);
    }
    // An ellipsis after an abbreviation still ends the sentence.
    expect(splitSentences('So on etc... Next')).toEqual(['So on etc... ', 'Next']);
  });

  it('is lossless, and every line break ends its token, on random text', () => {
    const next = rng(1996);
    for (let n = 0; n < 2000; n++) {
      const text = randomText(next);
      const tokens = splitSentences(text);
      expect(tokens.join('')).toBe(text);
      expect(tokens.every((t) => t.length > 0)).toBe(true);
      expect(breaksEndTokens(tokens)).toBe(true);
    }
  });

  it('is lossless, and every line break ends its token, on real notes', () => {
    const files = ['README.md', ...fs.readdirSync(path.join(PKG, 'skill-templates')).map((f) => `skill-templates/${f}`)];
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const text = fs.readFileSync(path.join(PKG, f), 'utf-8');
      const tokens = splitSentences(text);
      expect(tokens.join('')).toBe(text);
      expect(breaksEndTokens(tokens)).toBe(true);
    }
  });
});

describe('mergeTokens', () => {
  const B = ['A', 'B', 'C'];

  it('merges changes in different tokens, also when they touch', () => {
    expect(mergeTokens(['A2', 'B', 'C'], B, ['A', 'B', 'C2'])).toEqual({ ok: true, tokens: ['A2', 'B', 'C2'] });
    expect(mergeTokens(['A', 'B2', 'C'], B, ['A', 'B', 'C2'])).toEqual({ ok: true, tokens: ['A', 'B2', 'C2'] });
    expect(mergeTokens(['A', 'B', 'C2'], B, ['A', 'B2', 'C'])).toEqual({ ok: true, tokens: ['A', 'B2', 'C2'] });
  });

  it('applies an identical change once', () => {
    expect(mergeTokens(['A', 'B2', 'C'], B, ['A', 'B2', 'C'])).toEqual({ ok: true, tokens: ['A', 'B2', 'C'] });
    expect(mergeTokens(['A', 'B', 'N', 'C'], B, ['A', 'B', 'N', 'C'])).toEqual({ ok: true, tokens: ['A', 'B', 'N', 'C'] });
  });

  it('keeps the same text written at two different places as two edits', () => {
    expect(mergeTokens(['X', 'B', 'C'], B, ['A', 'B', 'X'])).toEqual({ ok: true, tokens: ['X', 'B', 'X'] });
    // A replacement and an insertion of the same token are different edits.
    expect(mergeTokens(['A', 'X', 'C'], B, ['A', 'X', 'B', 'C'])).toEqual({ ok: true, tokens: ['A', 'X', 'X', 'C'] });
  });

  it('refuses overlapping changes', () => {
    expect(mergeTokens(['A', 'Bx', 'C'], B, ['A', 'By', 'C'])).toEqual({ ok: false });
    expect(mergeTokens(['X', 'C'], B, ['A', 'Y'])).toEqual({ ok: false });
  });

  it('refuses a deletion against an edit of the same token, but not of a neighbour', () => {
    expect(mergeTokens(['A', 'C'], B, ['A', 'B2', 'C'])).toEqual({ ok: false });
    expect(mergeTokens(['A', 'C'], B, ['A', 'B', 'C2'])).toEqual({ ok: true, tokens: ['A', 'C2'] });
  });

  it('refuses two different insertions at the same point', () => {
    expect(mergeTokens(['A', 'B', 'C', 'X'], B, ['A', 'B', 'C', 'Y'])).toEqual({ ok: false });
    expect(mergeTokens(['N', 'A', 'B', 'C'], B, ['M', 'A', 'B', 'C'])).toEqual({ ok: false });
  });

  it('puts an insertion at the start of the other side\'s range before it, from either side', () => {
    expect(mergeTokens(['A', 'N', 'B', 'C'], B, ['A', 'B2', 'C'])).toEqual({ ok: true, tokens: ['A', 'N', 'B2', 'C'] });
    expect(mergeTokens(['A', 'B2', 'C'], B, ['A', 'N', 'B', 'C'])).toEqual({ ok: true, tokens: ['A', 'N', 'B2', 'C'] });
  });

  it('puts an insertion at the end of the other side\'s range after it, from either side', () => {
    expect(mergeTokens(['A', 'B', 'N', 'C'], B, ['A', 'B2', 'C'])).toEqual({ ok: true, tokens: ['A', 'B2', 'N', 'C'] });
    expect(mergeTokens(['A', 'B2', 'C'], B, ['A', 'B', 'N', 'C'])).toEqual({ ok: true, tokens: ['A', 'B2', 'N', 'C'] });
  });

  it('refuses an insertion inside the other side\'s range', () => {
    const base = ['A', 'B', 'C', 'D'];
    expect(mergeTokens(['A', 'B', 'N', 'C', 'D'], base, ['A', 'X', 'D'])).toEqual({ ok: false });
    expect(mergeTokens(['A', 'X', 'D'], base, ['A', 'B', 'N', 'C', 'D'])).toEqual({ ok: false });
  });

  it('handles empty sides', () => {
    expect(mergeTokens(['X'], [], [])).toEqual({ ok: true, tokens: ['X'] });
    expect(mergeTokens([], [], ['Y'])).toEqual({ ok: true, tokens: ['Y'] });
    expect(mergeTokens([], B, B)).toEqual({ ok: true, tokens: [] });
  });

  it('merges two edits in different sentences of one paragraph, through the tokenizer', () => {
    const base = splitSentences('A1. B1. C1.');
    const r = mergeTokens(splitSentences('A2. B1. C1.'), base, splitSentences('A1. B1. C2.'));
    expect(r.ok && r.tokens.join('')).toBe('A2. B1. C2.');
    const cjk = mergeTokens(splitSentences('甲二。乙一。丙一。'), splitSentences('甲一。乙一。丙一。'), splitSentences('甲一。乙一。丙二。'));
    expect(cjk.ok && cjk.tokens.join('')).toBe('甲二。乙一。丙二。');
  });
});
