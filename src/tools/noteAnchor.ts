/**
 * Find quoted words in a note and build the anchor that the Noesis web app stores for a mark on them
 * (TCK-2185).
 *
 * The web app anchors a mark in the text of the drawn page, not in the Markdown: `anchor_text`, the text
 * just before and after it, and the number and hash of its block in the Markdown. So this module reads
 * the words and their place from the page that notePage.ts builds.
 *
 * A "segment" is a run of page text that a mark may cover: a paragraph, a heading or one table cell, cut
 * at everything whose drawn form is not its source (math, an image, a footnote number, a hard line break).
 * A quote must be inside one segment. Code blocks, math blocks and raw HTML blocks give no segment.
 *
 * The web app's own resolver checks these anchors in
 * src/frontend/src/lib/__tests__/toolNoteAnchors.test.ts of the Noesis repository.
 */
import { createHash } from 'node:crypto';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { mathFromMarkdown } from 'mdast-util-math';
import { gfm } from 'micromark-extension-gfm';
import { math } from 'micromark-extension-math';
import { pageOf, type MdNode } from './notePage.js';
import { ICON, rewrittenBody } from './noteRewrite.js';

export interface NoteAnchor {
  anchor_text: string;
  anchor_prefix: string;
  anchor_suffix: string;
  block_index: number;
  block_hash: string;
  /**
   * The hash of the text of the paragraph or cell, and where in it the words start. The server keeps it
   * with the mark, so the same place sent twice gives one mark, also after the app re-anchored it.
   */
  place: string;
}

export interface QuoteRequest {
  quote: string;
  /** Words just before the quote, in the same paragraph or cell: they name one of several copies. */
  before?: string;
  /** Words just after the quote. */
  after?: string;
}

export interface QuoteMatch {
  before: string;
  after: string;
}

export type AnchorResult =
  | { ok: true; anchor: NoteAnchor }
  | { ok: false; reason: 'empty' | 'not_found' | 'ambiguous'; matches?: QuoteMatch[] };

/** How much text before and after the quote the anchor keeps, as the web app does. */
const CONTEXT = 120;
/** Two characters that no note uses. They go around the quoted words, to find them again on the page. */
const START = '\uE000';
const END = '\uE001';

export interface Segment {
  /** The text of the segment. A soft line break is a space, as on the page. */
  text: string;
  /** For each character of `text`, where its paragraph's piece begins in the note. */
  offsets: number[];
  /** For each character of `text`, the node of the tree that holds it, and where in the node's value. */
  from: Array<[MdNode, number]>;
  /** The tree that the nodes are in, and the Markdown that it was read from. */
  root: MdNode;
  source: string;
}

// --- The block numbers of the web app (src/frontend/src/lib/markBlockAnchor.ts), copied as they are. ---

export function hashBlock(text: string): string {
  const normalized = text.trim().replace(/\s+/g, ' ');
  return `${normalized.length}_${normalized.slice(0, 8)}_${normalized.slice(-8)}`;
}

export function extractBlocks(content: string): string[] {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return normalized.split(/\n\n+/).filter((block) => block.trim().length > 0);
}

// A quote of a common word has many places, and each one asks for its block: split a note once.
let cache: { content: string; blocks: string[]; starts: number[] } | null = null;

function blockTable(content: string): { blocks: string[]; starts: number[] } {
  if (cache?.content === content) return cache;
  const blocks = extractBlocks(content);
  const starts: number[] = [];
  let currentIndex = 0;
  for (let i = 0; i < blocks.length; i++) {
    starts.push(currentIndex);
    currentIndex += blocks[i].length;
    if (i < blocks.length - 1) {
      const nextBlockStart = content.indexOf(blocks[i + 1], currentIndex);
      currentIndex = nextBlockStart > currentIndex ? nextBlockStart : currentIndex + 2;
    }
  }
  cache = { content, blocks, starts };
  return cache;
}

/** The block of a place in the note: the last block for a place between or after the blocks, as the web app answers. */
export function findBlockIndex(content: string, charIndex: number): number {
  const { blocks, starts } = blockTable(content);
  let lo = 0;
  let hi = starts.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= charIndex) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (found !== -1 && charIndex < starts[found] + blocks[found].length) return found;
  return blocks.length - 1;
}

// --- Page text ---

/** Where the body that the page draws begins: after the frontmatter and after the first `# ` title. */
export function bodyOffset(content: string): number {
  let start = 0;
  const openLength = content.startsWith('---\r\n') ? 5 : content.startsWith('---\n') ? 4 : 0;
  if (openLength > 0 && !/^\r?\n/.test(content.slice(openLength))) {
    for (let i = content.indexOf('\n---', openLength); i !== -1; i = content.indexOf('\n---', i + 1)) {
      const rest = content.slice(i + 4);
      if (rest !== '' && !/^\r?\n/.test(rest)) continue;
      start = i + 4;
      if (content.startsWith('\r\n', start)) start += 2;
      else if (content.startsWith('\n', start)) start += 1;
      break;
    }
  }
  const title = content.slice(start).match(/^# .+\r?\n+/);
  return start + (title ? title[0].length : 0);
}

function segmentsOfBlock(block: MdNode, base: number, piece: Pick<Segment, 'root' | 'source'>, out: Segment[]): void {
  let text = '';
  let offsets: number[] = [];
  let from: Array<[MdNode, number]> = [];
  /** The run of text ends here. */
  const cut = () => {
    if (!text) return;
    out.push({ text, offsets, from, ...piece });
    text = '';
    offsets = [];
    from = [];
  };
  const push = (node: MdNode) => {
    const value = node.value ?? '';
    const offset = base + (node.position?.start.offset ?? 0);
    for (let i = 0; i < value.length; i++) {
      // A line end is one space, however it is written.
      if (value[i] === '\r' && value[i + 1] === '\n') continue;
      text += value[i] === '\r' || value[i] === '\n' ? ' ' : value[i];
      offsets.push(offset);
      from.push([node, i]);
    }
  };
  const walk = (node: MdNode) => {
    switch (node.type) {
      case 'text':
      case 'inlineCode':
        push(node);
        return;
      case 'emphasis':
      case 'strong':
      case 'delete':
      case 'link':
      case 'linkReference':
        node.children?.forEach(walk);
        return;
      case 'html':
        // A tag shows nothing of its own. What it hides or adds, the page tells (see `drawn`).
        return;
      default:
        cut();
    }
  };
  block.children?.forEach(walk);
  cut();
}

/** The segments of the note's body, in page order. */
export function noteSegments(content: string): Segment[] {
  return noteSegmentsOf(content, bodyOffset(content));
}

/** The Markdown tree of a text, read with the extensions that the page reads with. */
function parse(markdown: string): MdNode {
  return fromMarkdown(markdown, {
    extensions: [gfm(), math({ singleDollarTextMath: false })],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  }) as unknown as MdNode;
}

function noteSegmentsOf(content: string, base: number): Segment[] {
  const source = content.slice(base);
  const root = parse(source);
  const out: Segment[] = [];
  const walk = (node: MdNode) => {
    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'tableCell') {
      segmentsOfBlock(node, base, { root, source }, out);
      return;
    }
    // A footnote's text is drawn at the end of the page, away from its place in the note.
    if (node.type === 'footnoteDefinition') return;
    node.children?.forEach(walk);
  };
  walk(root);
  return out;
}

// A note is rewritten and drawn once for all its quotes.
let rewrittenCache: { source: string; page: string | null } | null = null;

/** The page of the Markdown that the web app really draws, when it differs from the note's body. Else null. */
function rewrittenPage(source: string): string | null {
  if (rewrittenCache?.source === source) return rewrittenCache.page;
  const rewritten = rewrittenBody(source);
  let page = rewritten === source.replace(/\r\n?/g, '\n') ? null : pageOf(parse(rewritten), rewritten, '').text;
  // Broken HTML can make the page show the added markup as text. What else it shows is then not known, so
  // nothing of the note counts as drawn.
  if (page?.includes(ICON)) page = '';
  rewrittenCache = { source, page };
  return rewrittenCache.page;
}

/** The text of the note's page, as this package reads it. */
export function notePageText(content: string): string {
  const source = content.slice(bodyOffset(content));
  return rewrittenPage(source) ?? pageOf(parse(source), source, '').text;
}

// --- Finding the quote ---

const textHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** The hash of every paragraph and cell of the note: the server tells an edited paragraph by it. */
export function paragraphHashes(segments: Segment[]): string[] {
  return [...new Set(segments.map((segment) => textHash(segment.text)))];
}

/** `text` with each run of white space as one space, and where each character of the result was. */
function squash(text: string): { out: string; at: number[] } {
  let out = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const space = /\s/.test(text[i]);
    if (space && out.endsWith(' ')) continue;
    out += space ? ' ' : text[i];
    at.push(i);
  }
  return { out, at };
}

const tidy = (text: string): string => squash(text).out.trim();

/**
 * A quote copied from the Markdown, as the page shows it: read with the parser that reads the note, with the
 * note's link definitions, so `_id` in a code span stays `_id`, and `&amp;` or `[words](address)` do not.
 */
function asOnPage(quote: string, definitions: string): string {
  if (!quote.trim()) return '';
  const read = noteSegmentsOf(`${quote}\n\n${definitions}`, 0);
  return tidy(read.map((segment) => segment.text).join(' '));
}

interface Hit {
  segment: Segment;
  start: number;
  end: number;
}

function hitsOf(segments: Segment[], quote: string, before: string, after: string): Hit[] {
  const hits: Hit[] = [];
  for (const segment of segments) {
    const { out, at } = squash(segment.text);
    for (let i = out.indexOf(quote); i !== -1; i = out.indexOf(quote, i + 1)) {
      if (before && !out.slice(0, i).trimEnd().endsWith(before)) continue;
      if (after && !out.slice(i + quote.length).trimStart().startsWith(after)) continue;
      hits.push({ segment, start: at[i], end: at[i + quote.length - 1] + 1 });
    }
  }
  return hits;
}

/** A quote that the page draws: the page without the two marks, and the words with the text around them. */
interface Drawn {
  hit: Hit;
  page: string;
  /** The page after the web app's own rewrite of the Markdown, when that changes the page. */
  rewritten: string | null;
  text: string;
  prefix: string;
  suffix: string;
}

/**
 * The text next to the words, in their own paragraph or table. At the edge of it, the one space that the
 * page has there stands in. A side stays empty at the very first and last words of the page.
 */
function contextOf(page: string, block: number[], start: number, end: number): { prefix: string; suffix: string } {
  let from = start;
  while (from > 0 && start - from < CONTEXT && block[from - 1] === block[start]) from--;
  let to = end;
  while (to < page.length && to - end < CONTEXT && block[to] === block[end - 1]) to++;
  if (from === start && /\s/.test(page[start - 1] ?? '')) from--;
  if (to === end && /\s/.test(page[end] ?? '')) to++;
  let prefix = page.slice(from, start);
  let suffix = page.slice(end, to);
  // Never cut a character that is stored as two halves (an emoji).
  if (/^[\udc00-\udfff]/.test(prefix)) prefix = prefix.slice(1);
  if (/[\ud800-\udbff]$/.test(suffix)) suffix = suffix.slice(0, -1);
  return { prefix, suffix };
}

/** Where the words of a hit are on the page. Null when the page does not draw them as the segment has them. */
function drawn(hit: Hit): Drawn | null {
  const { from, root, source, text } = hit.segment;
  const [first, firstAt] = from[hit.start];
  const [last, lastAt] = from[hit.end - 1];
  const before: Array<[MdNode, string]> = [[first, first.value ?? ''], [last, last.value ?? '']];
  // The end first, so that the start's place does not move when both are in one node.
  last.value = `${last.value!.slice(0, lastAt + 1)}${END}${last.value!.slice(lastAt + 1)}`;
  first.value = `${first.value!.slice(0, firstAt)}${START}${first.value!.slice(firstAt)}`;
  let page;
  try {
    page = pageOf(root, source, START + END);
  } finally {
    for (const [node, value] of before.reverse()) node.value = value;
  }
  const start = page.text.indexOf(START);
  const end = page.text.indexOf(END) - 1;
  if (start < 0 || end < start) return null;
  const clean = page.text.replace(START, '').replace(END, '');
  const block = page.block.filter((_, i) => i !== start && i !== end + 1);
  const words = clean.slice(start, end);
  if (tidy(words) !== tidy(text.slice(hit.start, hit.end))) return null;
  // The web app rewrites some Markdown before it draws it, and text can go missing there. So the whole
  // paragraph or table of the words must be on the rewritten page as often as on the plain one.
  const rewritten = rewrittenPage(source);
  if (rewritten !== null) {
    const whole = clean.slice(block.indexOf(block[start]), block.lastIndexOf(block[start]) + 1);
    if (copiesIn(rewritten, whole) !== copiesIn(clean, whole)) return null;
  }
  return { hit, page: clean, rewritten, text: words, ...contextOf(clean, block, start, end) };
}

/** How often `words` are in `page`, as the web app counts: literally, two copies that overlap counted as two. */
function copiesIn(page: string, words: string): number {
  let copies = 0;
  // `indexOf` finds empty words everywhere and never ends the loop.
  for (let i = words ? page.indexOf(words) : -1; i !== -1; i = page.indexOf(words, i + 1)) copies++;
  return copies;
}

/**
 * The anchor of the quoted words. It is refused when the words are not in one segment, when the page does
 * not draw them, and when several places match. So a place that has the same text around it as another one,
 * such as one of two equal table cells, is never marked: no `before` or `after` can name it, and neither
 * could the web app.
 */
export function findAnchor(content: string, request: QuoteRequest, segments: Segment[] = noteSegments(content)): AnchorResult {
  let quote = tidy(request.quote);
  if (!quote) return { ok: false, reason: 'empty' };
  const before = tidy(request.before ?? '');
  const after = tidy(request.after ?? '');

  let hits = hitsOf(segments, quote, before, after);
  if (hits.length === 0) {
    // The quote may be copied from the Markdown. As it is comes first: `__init__` without backticks is text.
    const definitions = (content.match(/^ {0,3}\[[^\]\n]+\]:[ \t]*\S.*$/gm) ?? []).join('\n');
    const [shown, shownBefore, shownAfter] = [request.quote, request.before ?? '', request.after ?? ''].map((t) => asOnPage(t, definitions));
    if (shown && shown !== quote) {
      quote = shown;
      hits = hitsOf(segments, quote, shownBefore, shownAfter);
    }
  }

  // Only the places that the page draws. Five of them are enough to say that there are several.
  const places: Drawn[] = [];
  for (const hit of hits) {
    const place = drawn(hit);
    if (place) places.push(place);
    if (places.length === 5) break;
  }
  if (places.length === 0) return { ok: false, reason: 'not_found' };
  if (places.length > 1) {
    return { ok: false, reason: 'ambiguous', matches: places.map((p) => ({ before: p.prefix.slice(-40), after: p.suffix.slice(0, 40) })) };
  }

  const { hit, page, rewritten, text, prefix, suffix } = places[0];
  // The app finds a place without a guess in two cases: the words are on the page once, or the words with the
  // text around them are, with text on both sides. In every other case it chooses among several copies, by
  // the block, by the Markdown or by a score, and it can choose the wrong one. So those are refused: a longer
  // quote solves them.
  const once = (words: string) => copiesIn(page, words) === 1 && (rewritten === null || copiesIn(rewritten, words) === 1);
  if (!once(text) && !(prefix && suffix && once(prefix + text + suffix))) return { ok: false, reason: 'ambiguous' };
  const blockIndex = findBlockIndex(content, hit.segment.offsets[hit.start]);
  return {
    ok: true,
    anchor: {
      anchor_text: text,
      anchor_prefix: prefix,
      anchor_suffix: suffix,
      block_index: blockIndex,
      block_hash: hashBlock(blockTable(content).blocks[blockIndex] ?? ''),
      place: `${textHash(hit.segment.text)}:${hit.start}`,
    },
  };
}
