/**
 * Unit tests — text-level three-way merge (TCK-1996): the sentence tokenizer and the token merge
 * (AC5), and the line merge that refines node-diff3 conflicts (AC6).
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { splitSentences, mergeTokens, mergeLinesFine } from '../src/tools/textMerge.js';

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
    const files = ['README.md', ...fs.readdirSync(path.join(PKG, 'skill-templates')).filter((f) => f.endsWith('.md')).map((f) => `skill-templates/${f}`)];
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

describe('mergeLinesFine', () => {
  const merge = (local: string, base: string, cloud: string) => {
    const r = mergeLinesFine(local.split('\n'), base.split('\n'), cloud.split('\n'));
    return r.ok ? { ok: true as const, text: r.lines.join('\n') } : r;
  };

  it('merges edits to different sentences of one paragraph', () => {
    const base = '# T\n\nA1. B1. C1.\n\nTail.';
    expect(merge('# T\n\nA2. B1. C1.\n\nTail.', base, '# T\n\nA1. B1. C2.\n\nTail.')).toEqual({ ok: true, text: '# T\n\nA2. B1. C2.\n\nTail.' });
    expect(merge('甲二。乙一。丙一。', '甲一。乙一。丙一。', '甲一。乙一。丙二。')).toEqual({ ok: true, text: '甲二。乙一。丙二。' });
  });

  it('merges edits to neighbouring lines', () => {
    expect(merge('- one\n- TWO\n- three', '- one\n- two\n- three', '- one\n- two\n- THREE')).toEqual({ ok: true, text: '- one\n- TWO\n- THREE' });
    expect(merge('| a | B |\n| c | d |', '| a | b |\n| c | d |', '| a | b |\n| c | D |')).toEqual({ ok: true, text: '| a | B |\n| c | D |' });
  });

  it('merges an inserted paragraph with an edit to the paragraph below or above', () => {
    const base = 'P1 one.\n\nP2 two.\n\nP3 three.';
    const inserted = 'P1 one.\n\nNEW para.\n\nP2 two.\n\nP3 three.';
    expect(merge('P1 one.\n\nP2 TWO.\n\nP3 three.', base, inserted)).toEqual({ ok: true, text: 'P1 one.\n\nNEW para.\n\nP2 TWO.\n\nP3 three.' });
    expect(merge(inserted, base, 'P1 one.\n\nP2 TWO.\n\nP3 three.')).toEqual({ ok: true, text: 'P1 one.\n\nNEW para.\n\nP2 TWO.\n\nP3 three.' });
    expect(merge('P1 ONE.\n\nP2 two.\n\nP3 three.', base, inserted)).toEqual({ ok: true, text: 'P1 ONE.\n\nNEW para.\n\nP2 two.\n\nP3 three.' });
  });

  it('keeps a conflict for the same sentence, a deletion against an edit, and two appends at one point', () => {
    const base = 'Intro.\n\nA1. B1. C1.\n\nEnd.';
    const same = merge('Intro.\n\nA1. Bx. C1.\n\nEnd.', base, 'Intro.\n\nA1. By. C1.\n\nEnd.');
    expect(same).toEqual({ ok: false, regions: [{ aLines: ['A1. Bx. C1.'], oLines: ['A1. B1. C1.'], bLines: ['A1. By. C1.'] }] });
    expect(merge('Intro.\n\nEnd.', base, 'Intro.\n\nA1. B2. C1.\n\nEnd.').ok).toBe(false);
    expect(merge('Intro.\n\nA1. B1. C1. D local.\n\nEnd.', base, 'Intro.\n\nA1. B1. C1. D cloud.\n\nEnd.').ok).toBe(false);
    expect(merge(`${base}\n\nLocal tail.`, base, `${base}\n\nCloud tail.`).ok).toBe(false);
  });

  it('applies the same change on both sides once', () => {
    expect(merge('Intro.\n\nA2. B1.', 'Intro.\n\nA1. B1.', 'Intro.\n\nA2. B1.')).toEqual({ ok: true, text: 'Intro.\n\nA2. B1.' });
  });

  it('leaves no empty line where a region resolves to no lines', () => {
    expect(merge('X\nb\nY', 'X\na\nb\nY', 'X\na\nY')).toEqual({ ok: true, text: 'X\nY' });
    // Deleting "a b" on one side overlaps deleting "b" on the other, so it stays a conflict.
    expect(merge('X\nY', 'X\na\nb\nY', 'X\na\nY')).toEqual({ ok: false, regions: [{ aLines: [], oLines: ['a', 'b'], bLines: ['a'] }] });
  });

  it('keeps every byte the two sides did not change', () => {
    const base = '---\ntitle: "T"\n---\n# T\n\n  Indented **bold.** and `code. x`. Second one.  \n\n> 1. Quote item. Next.\n';
    const local = base.replace('Indented', 'INDENTED');
    const cloud = base.replace('Second one.', 'Second TWO.');
    expect(merge(local, base, cloud)).toEqual({ ok: true, text: base.replace('Indented', 'INDENTED').replace('Second one.', 'Second TWO.') });
  });

  it('keeps a conflict for a sentence added at the start of a line that the other side deleted', () => {
    const base = 'P.\nQ. R.\nS.';
    expect(merge('P.\nS.', base, 'P.\nNew. Q. R.\nS.').ok).toBe(false);
    expect(merge('P.\nNew. Q. R.\nS.', base, 'P.\nS.').ok).toBe(false);
    // The same, with a changed line after the deleted one, from either side.
    const longer = 'P.\nQ. R.\nS. T.';
    expect(merge('P.\nNew. Q. R.\nS. T2.', longer, 'P.\nS. T.').ok).toBe(false);
    expect(merge('P.\nS. T.', longer, 'P.\nNew. Q. R.\nS. T2.').ok).toBe(false);
    // A sentence deleted inside a line keeps no line break, so an insertion before it merges.
    expect(merge('A. New. B. C.', 'A. B. C.', 'A. C.')).toEqual({ ok: true, text: 'A. New. C.' });
    expect(merge('A. C.', 'A. B. C.', 'A. New. B. C.')).toEqual({ ok: true, text: 'A. New. C.' });
    // A rewritten line (not a deletion) keeps a sentence added before it.
    expect(merge('New. Q. R.\nS.', 'Q. R.\nS.', 'Totally.\nS.')).toEqual({ ok: true, text: 'New. Totally.\nS.' });
    // An added whole line before a deleted line merges, beside two sentence edits.
    expect(merge('A2. B1. C1.\nNew line.\nOld line.\nEnd.', 'A1. B1. C1.\nOld line.\nEnd.', 'A1. B2. C1.\nEnd.')).toEqual({ ok: true, text: 'A2. B2. C1.\nNew line.\nEnd.' });
    // A sentence added at the start of the line after a deleted line stays on its line.
    expect(merge('P.\nQ.\nNew. S. T.', 'P.\nQ.\nS. T.', 'P.\nS. T2.')).toEqual({ ok: true, text: 'P.\nNew. S. T2.' });
    // Inserted text that holds a line break but does not end with one still joins the next line.
    const base3 = 'P.\nQ. R.\nS. T.';
    expect(merge('P.\nS. T.', base3, 'P.\nNew line.\nX. Q. R.\nS. T2.').ok).toBe(false);
    expect(merge('P.\nNew line.\nX. Q. R.\nS. T2.', base3, 'P.\nS. T.').ok).toBe(false);
  });

  it('keeps a conflict for a line added at the start of a block that the other side deleted', () => {
    // Deleting the block with its blank line would glue the added line onto the next block.
    const blocks: Array<[string, string]> = [
      ['- a\n- b', '- new'],
      ['> A.\n> B.', '> New.'],
      ['Wrapped one\nwrapped two.', 'New first line'],
      ['| a | b |\n| - | - |\n| c | d |', '| n | n |'],
    ];
    for (const [block, added] of blocks) {
      const base = `Intro.\n\n${block}\n\nEnd paragraph.`;
      const deleted = 'Intro.\n\nEnd paragraph.';
      const withLine = `Intro.\n\n${added}\n${block}\n\nEnd paragraph.`;
      expect(merge(deleted, base, withLine).ok).toBe(false);
      expect(merge(withLine, base, deleted).ok).toBe(false);
    }
    // A whole new paragraph, blank line included, before the deleted block merges.
    const base = 'Intro.\n\n- a\n- b\n\nEnd paragraph.';
    expect(merge('Intro.\n\nEnd paragraph.', base, 'Intro.\n\nNEW.\n\n- a\n- b\n\nEnd paragraph.')).toEqual({ ok: true, text: 'Intro.\n\nNEW.\n\nEnd paragraph.' });
  });

  it('reports every region that stays a conflict, in order', () => {
    const base = 'A1. B1.\n\nMiddle.\n\nC1. D1.';
    const r = mergeLinesFine('A1. Bx.\n\nMiddle.\n\nC1. Dx.'.split('\n'), base.split('\n'), 'A1. By.\n\nMiddle.\n\nC1. Dy.'.split('\n'));
    expect(r).toEqual({
      ok: false,
      regions: [
        { aLines: ['A1. Bx.'], oLines: ['A1. B1.'], bLines: ['A1. By.'] },
        { aLines: ['C1. Dx.'], oLines: ['C1. D1.'], bLines: ['C1. Dy.'] },
      ],
    });
  });

  it('keeps a conflict when the sentence merge would end without a line break', () => {
    // The cloud joins the second line into the first, and the local side deletes that line.
    expect(merge('Hi. Yes.', 'Hi. Yes.\nGo. Now.', 'Yes. Go. Now.').ok).toBe(false);
  });

  it('merges by whole lines before it tries sentences', () => {
    // Sentence tokens would align the repeated "B. " ambiguously and clash; whole lines merge.
    const r = mergeLinesFine(['甲。B. ', 'B. 乙。', 'A. ', 'x'], ['B. 乙。', 'A. ', 'x'], ['D! C.', 'A. ', 'x']);
    expect(r).toEqual({ ok: true, lines: ['甲。B. ', 'D! C.', 'A. ', 'x'] });
  });
});
