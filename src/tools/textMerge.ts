/**
 * Text-level three-way merge for notes (TCK-1996).
 *
 * node-diff3 merges by lines, and a markdown paragraph is one line, so two edits in different
 * sentences of one paragraph conflict. This module refines such a conflict by sentences: only
 * edits to the same sentence, overlapping edits and two different insertions at one point stay a
 * conflict.
 *
 * Two byte-identical copies exist, because the MCP server is a standalone package:
 *   md-manager-mcp-server/src/tools/textMerge.ts   (sync_notes)
 *   src/frontend/src/lib/quick-note/textMerge.ts    (the Quick Note editor's merge)
 * A frontend test fails when they differ. Keep this file free of other imports and of features
 * newer than ES2020, so that it compiles in both packages.
 */
import { diffIndices } from 'node-diff3';

const SENTENCE_ENDS = new Set(['.', '!', '?']);
const CJK_SENTENCE_ENDS = new Set(['。', '！', '？']);
/** Closing quotes, brackets and emphasis markers that belong to the sentence they follow. */
const CLOSERS = new Set([')', ']', '"', "'", '”', '’', '»', '」', '』', '）', '】', '*', '_']);
/** A full stop after one of these words (compared in lower case) does not end a sentence. */
const ABBREVIATIONS = new Set(['e.g', 'i.e', 'etc', 'vs', 'mr', 'dr']);

/**
 * Inline code, link syntax and URLs: a sentence never ends inside them. Link syntax is a bracketed
 * text (one nesting level) with an optional `(destination)`; the `[reference]` of a reference link
 * is bracketed text itself. An autolink is
 * protected up to its closing `>`. A bare URL ends before trailing sentence marks and closing
 * marks, as in GitHub's autolinks, so "see https://x.com/a. Then" still ends a sentence after
 * "a". (A URL holds no space, so only a CJK mark inside it could split it.)
 */
const PROTECTED_PATTERNS = [
  /(`+)[^\n]*?\1/g,
  /!?\[(?:[^[\]\n]|\[[^[\]\n]*\])*\](?:\([^)\n]*\))?/g,
  /<https?:\/\/[^>\s]*>/g,
  /\bhttps?:\/\/[^\s<>]*[^\s<>.!?)\]"'”’»」』）】*_。！？]/g,
];

function protectedRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const pattern of PROTECTED_PATTERNS) {
    pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(text)) !== null) {
      ranges.push([m.index, m.index + m[0].length]);
    }
  }
  return ranges;
}

function isProtected(ranges: Array<[number, number]>, index: number): boolean {
  return ranges.some(([start, end]) => start <= index && index < end);
}

/**
 * True when the full stop at `index` is not a sentence end: a list marker such as "12." at the
 * start of its line (also after blockquote and bullet markers, as in "> 1." or "- 1."), or the end
 * of an abbreviation such as "e.g.".
 */
function isFalseStop(text: string, lineStart: number, index: number): boolean {
  const before = text.slice(lineStart, index);
  if (/^(?:\s*[>*+-])*\s*\d+$/.test(before)) return true;
  const word = /[A-Za-z.]+$/.exec(before);
  return word !== null && ABBREVIATIONS.has(word[0].toLowerCase());
}

/**
 * Splits text into sentence tokens. The tokens joined give the text back exactly. A token ends
 * after a line break, after `.` `!` `?` (with any closing quotes or brackets) and the spaces that
 * follow them, or after `。` `！` `？`. A sentence end inside inline code, link syntax or a URL, a
 * list marker, a decimal or version number, or an abbreviation does not split.
 */
export function splitSentences(text: string): string[] {
  const tokens: string[] = [];
  const ranges = protectedRanges(text);
  let start = 0;
  let lineStart = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\n') {
      tokens.push(text.slice(start, i + 1));
      start = i + 1;
      lineStart = i + 1;
      i++;
      continue;
    }
    const western = SENTENCE_ENDS.has(ch);
    const cjk = CJK_SENTENCE_ENDS.has(ch);
    if ((western || cjk) && !isProtected(ranges, i)) {
      // One mark at a time: in "?!" or "..." only the last mark is followed by a space, and in
      // "!。" the CJK mark still ends the sentence.
      let j = i + 1;
      while (j < text.length && CLOSERS.has(text[j])) j++;
      const spaced = text[j] === ' ' || text[j] === '\t';
      const splits = cjk
        ? j < text.length && text[j] !== '\n' && text[j] !== '\r'
        : spaced && !(ch === '.' && isFalseStop(text, lineStart, i));
      if (splits) {
        while (text[j] === ' ' || text[j] === '\t') j++;
        tokens.push(text.slice(start, j));
        start = j;
      }
      i = j;
      continue;
    }
    i++;
  }
  if (start < text.length) tokens.push(text.slice(start));
  return tokens;
}

/** One side's change to the base tokens: `length` base tokens from `start` become `tokens`. */
interface Edit {
  start: number;
  length: number;
  tokens: string[];
}

function editsOf(base: string[], side: string[]): Edit[] {
  return diffIndices(base, side).map((h) => ({ start: h.buffer1[0], length: h.buffer1[1], tokens: h.buffer2Content }));
}

function sameEdit(a: Edit, b: Edit): boolean {
  return a.start === b.start && a.length === b.length && a.tokens.length === b.tokens.length && a.tokens.every((t, i) => t === b.tokens[i]);
}

/**
 * True when an edit of one side and an edit of the other cannot both apply: their base ranges
 * overlap, two insertions sit at the same point, or an insertion sits inside the other's range.
 * Ranges that only touch, and an insertion at the start or end of the other's range, can.
 */
function clash(a: Edit, b: Edit): boolean {
  const aEnd = a.start + a.length;
  const bEnd = b.start + b.length;
  if (a.length === 0 && b.length === 0) return a.start === b.start;
  if (a.length === 0) return b.start < a.start && a.start < bEnd;
  if (b.length === 0) return a.start < b.start && b.start < aEnd;
  return a.start < bEnd && b.start < aEnd;
}

export type TokenMerge = { ok: true; tokens: string[] } | { ok: false };

/**
 * Three-way merge of token lists. Both sides' edits apply when no pair clashes; an edit made
 * identically on both sides applies once. An insertion at the start of the other side's range goes
 * before it, and one at its end goes after it.
 */
export function mergeTokens(local: string[], base: string[], cloud: string[]): TokenMerge {
  const ours = editsOf(base, local);
  const kept: Edit[] = [...ours];
  for (const theirs of editsOf(base, cloud)) {
    if (ours.some((o) => sameEdit(o, theirs))) continue;
    if (ours.some((o) => clash(o, theirs))) return { ok: false };
    kept.push(theirs);
  }
  // An insertion (length 0) sorts before a range that starts at the same point.
  kept.sort((x, y) => x.start - y.start || x.length - y.length);
  const tokens: string[] = [];
  let at = 0;
  for (const edit of kept) {
    for (; at < edit.start; at++) tokens.push(base[at]);
    tokens.push(...edit.tokens);
    at = edit.start + edit.length;
  }
  for (; at < base.length; at++) tokens.push(base[at]);
  return { ok: true, tokens };
}
