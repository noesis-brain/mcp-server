#!/usr/bin/env node
// note-check.mjs — finds the breaks of ../note-rules.md that a script can find in a note.
//
//   node note-check.mjs <note.md>...      one line per finding, with its line number; the last line counts them
//   node note-check.mjs --json <note.md>  the same as JSON
//
// ERROR: fix it before the note is saved to Noesis. WARNING: look at it, and fix it or keep it for a reason.
// Exit codes: 0 no error; 1 at least one error; 2 wrong use, or a file that cannot be read.
//
// It reads Markdown as notes use it: # headings, lists, fenced blocks (also inside lists), tables, links, HTML tables and
// comments. It does not know a list whose first mark is indented, headings underlined with === or ---, code that is only
// indented, and what stands inside a quote (>). Such text gives no finding, or one that you can leave.
//
// The script reads form only. Whether the note is true, complete and easy to understand needs a reader:
// note-rules.md, "Checks before you save".

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { columns } from './note-graph.mjs';

const MAX_COLUMNS = 80;
const MAX_TABLE = 6;
const MAX_WORDS = 30;
const TAKEAWAY_ITEMS = 7;
const TAKEAWAY_WORDS = 120;

const ANY_KIND = ['Wrong belief', 'In fact', 'Not settled yet', 'No fix needed', 'Out of scope'];
/** Each kind of Takeaway with its labels, in their order. */
export const KINDS = {
  Bug: ['Problem', 'Cause', 'Fix', 'Not done', 'Still open'],
  Question: ['Question', 'Finding', 'Still open'],
  'How-to': ['Use it for', 'Do not', 'Still open'],
  Study: ['Main point', 'Why it matters', 'Still open'],
  Meeting: ['Decided', 'Turned down', 'Owes', 'Still open'],
  Estimate: ['Ask', 'Approach', 'Not chosen', 'Still open'],
  Review: ['Verdict', 'Problem', 'Requested', 'Not requested', 'Still open'],
};

/** Blocks in these languages hold code, a command or data that must stay as it is, so a long line is a warning. */
const CODE = /^(?!(?:text|txt|ascii|layout|markdown|md|console|log|plain|plaintext)$)[a-z0-9+#._-]+$/;
const UNICODE_ARROW = /[\u2190-\u21ff\u2794-\u27bf]/u;

/** The text with each code span replaced by what `f` makes of its content. A span ends with as many backticks as it began. */
function mapCode(s, f) {
  const runs = [...s.matchAll(/`+/g)];
  const next = [];
  const seen = new Map();
  for (let i = runs.length - 1; i >= 0; i--) { next[i] = seen.get(runs[i][0].length) ?? -1; seen.set(runs[i][0].length, i); }
  let out = '';
  let at = 0;
  for (let i = 0; i < runs.length; i++) {
    if (next[i] < 0) continue;
    const end = runs[next[i]];
    out += s.slice(at, runs[i].index) + f(s.slice(runs[i].index + runs[i][0].length, end.index));
    at = end.index + end[0].length;
    i = next[i];
  }
  return out + s.slice(at);
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const entity = (_, dec, hex, name) => {
  if (name) return NAMED[name.toLowerCase()] ?? '';
  const n = dec ? Number(dec) : parseInt(hex, 16);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
};

/** A line as a reader sees it: its Markdown marks and HTML tags are gone, and the text of code stays, through `code`. */
function plain(s, code = (c) => c) {
  const kept = [];
  return mapCode(s, (c) => { kept.push(code(c.trim())); return `\uE000${kept.length - 1}\uE001`; })
    .replace(/!?\[([^\]]{0,300})\]\([^)]{0,1000}\)/g, '$1').replace(/<https?:[^>]{0,1000}>/g, ' ').replace(/<\/?[a-z][^>]{0,300}>/gi, '')
    .replace(/(\*\*|\*|~~)(?=\S)(.{0,500}?\S)\1/g, '$2').replace(/(?<![\p{L}\p{N}_])(__?)(?=[^\s_])(.{0,500}?[^\s_])\1(?![\p{L}\p{N}_])/gu, '$2')
    .replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]{1,31}));/gi, entity)
    .replace(/\uE000(\d+)\uE001/g, (_, n) => kept[n] ?? '').trim();
}

/** Words as a reader counts them. Two Chinese or Japanese characters count as one word. */
export function countWords(text) {
  const han = (text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []).length;
  const rest = text.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  return rest + Math.ceil(han / 2);
}

/** Does a part that ends with an abbreviation go on in the next part? */
const goesOn = (part, next) => /(?:^|[^\p{L}])(?:e\.g|i\.e|vs|mr|mrs|ms|dr)\.$/iu.test(part)
  || (/(?:^|[^\p{L}])(?:no|nr|fig|approx|p)\.$/iu.test(part) && /^\d/.test(next)) || (/(?:^|[^\p{L}])etc\.$/iu.test(part) && /^\p{Ll}/u.test(next));
/** The sentences of one paragraph or list item. */
export function sentences(text) {
  const parts = text.split(/(?<=[.!?][)"'”’]?)\s+|(?<=[。！？][」』）]?)/u).filter((x) => x.trim());
  const out = [];
  let cur = [];
  parts.forEach((part, i) => {
    cur.push(part);
    if (i + 1 < parts.length && goesOn(part, parts[i + 1])) return;
    out.push(cur.join(' ').trim());
    cur = [];
  });
  return out;
}

/** The link of a heading, as the Noesis page makes it (github-slugger). */
export function slugs(headings) {
  const seen = new Map();
  return headings.map((h) => {
    const base = plain(h).toLowerCase().replace(/[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\- ]/gu, '').replace(/ /g, '-');
    let slug = base;
    while (seen.has(slug)) { seen.set(base, seen.get(base) + 1); slug = `${base}-${seen.get(base)}`; }
    seen.set(slug, 0);
    return slug;
  });
}

const ITEM = /^(?:([-*+])|(\d{1,9})([.)]))[ \t]+(?=\S)/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
/** A line that begins another kind of block, so it cannot go on with the text above. */
const BLOCK = /^ {0,3}(?:#{1,6}[ \t]|`{3}|~{3}|\||>|<[a-z!/])/i;
/** The column of a place in a line. A tab goes to the next multiple of 4. */
const columnAt = (l, end) => { let n = 0; for (const c of l.slice(0, end)) n += c === '\t' ? 4 - (n % 4) : 1; return n; };
const indentOf = (l) => columnAt(l, l.match(/^[ \t]*/)[0].length);
const isText = (l) => l.trim() !== '' && !ITEM.test(l) && !BLOCK.test(l) && !RULE.test(l);

/** The cells of a table row. As on the page, a bar divides cells also inside backticks, unless it is written as \|. */
const cellsOf = (row) => row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
const isDivider = (l) => l.includes('|') && cellsOf(l).every((c) => /^:?-+:?$/.test(c));

/** The title of a heading line, without the # marks at its end. */
function headingOf(line) {
  const m = line.match(/^ {0,3}(#{1,6})[ \t]+(\S.*)$/);
  if (!m) return null;
  let text = m[2].trimEnd();
  let end = text.length;
  while (end && text[end - 1] === '#') end--;
  if (end < text.length && end && /\s/.test(text[end - 1])) text = text.slice(0, end).trimEnd();
  return { level: m[1].length, text };
}

/** The parts of the note: headings, fenced blocks, tables, lists and the other lines. `hidden` holds the lines that are code or a comment. */
export function read(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const note = { lines, front: null, headings: [], fences: [], tables: [], lists: [], prose: [], unclosed: null, htmlTables: [], hidden: new Set() };
  let i = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, k) => k > 0 && l.trim() === '---');
    if (end > 0) { note.front = lines.slice(1, end); i = end + 1; }
  }
  const section = () => note.headings.length - 1;
  const hide = (from, to) => { for (let k = from; k <= to; k++) note.hidden.add(k + 1); };

  /**
   * The fenced block that begins at line `at`: the number of its last line, or -1 when no block begins there.
   * `inside`: the column where the text of its list item begins, 0 outside of a list. The closing line may stand at most
   * 3 columns to the right of it: a line of backticks further right is part of the code. A line further left ends the item
   * and the block with it. When that line was meant to close the block, it opens a new one.
   */
  const fence = (at, inside = 0) => {
    const m = lines[at].match(/^([ \t]*)(`{3,}|~{3,})(.*)$/);
    if (!m || indentOf(m[1]) > inside + 3 || (m[2][0] === '`' && m[3].includes('`'))) return -1;
    let j = at + 1;
    let last = -1;
    for (; j < lines.length && last < 0; j++) {
      const t = lines[j].trim();
      if (t && indentOf(lines[j]) < inside) last = j - 1;
      else if (indentOf(lines[j]) <= inside + 3 && t.startsWith(m[2]) && t === m[2][0].repeat(t.length)) last = j;
    }
    if (last < 0) { note.unclosed = at + 1; hide(at, j - 1); return j; }
    const indent = new RegExp(`^[ \\t]{0,${m[1].length}}`);
    note.fences.push({ line: at + 1, lang: m[3].trim().split(/\s/)[0].toLowerCase(), body: lines.slice(at + 1, j - 1).map((l) => l.replace(indent, '')), section: section() });
    hide(at, last);
    return last;
  };

  for (; i < lines.length; i++) {
    const line = lines[i];
    const block = fence(i);
    if (block >= 0) { i = block; continue; }
    if (/^ {0,3}<!--/.test(line)) {
      const start = i;
      while (i + 1 < lines.length && !lines[i].includes('-->')) i++;
      hide(start, i);
      continue;
    }
    const h = headingOf(line);
    if (h) { note.headings.push({ line: i + 1, ...h }); continue; }
    if (line.includes('|') && !ITEM.test(line) && isDivider(lines[i + 1] ?? '') && (/^ {0,3}\|/.test(line) || cellsOf(line).length === cellsOf(lines[i + 1]).length)) {
      const start = i;
      i++;
      while (i + 1 < lines.length && (/^\s*\|/.test(lines[i + 1]) || isText(lines[i + 1]))) i++;
      note.tables.push({ line: start + 1, rows: lines.slice(start, i + 1), section: section() });
      continue;
    }
    if (/^\s*<table[\s>]/i.test(line)) {
      note.htmlTables.push({ line: i + 1, section: section() });
      while (i < lines.length && !/<\/table>/i.test(lines[i])) i++;
      continue;
    }
    const item = !RULE.test(line) && line.match(ITEM);
    if (item) {
      const start = i;
      const items = [];
      let blank = false;
      let texts = []; // where the text begins, for the item and the items inside it
      for (; i < lines.length; i++) {
        const l = lines[i];
        const m = l.match(ITEM);
        if (!l.trim()) {
          let k = i;
          while (k < lines.length && !lines[k].trim()) k++;
          if (k === lines.length || !(ITEM.test(lines[k]) || /^[ \t]/.test(lines[k]))) break;
          i = k - 1;
          blank = true;
        } else if (m && !RULE.test(l)) {
          // Another mark begins another list.
          if ((m[1] ?? m[3]) !== (item[1] ?? item[3])) break;
          items.push({ line: i + 1, text: l.slice(m[0].length) });
          texts = [columnAt(l, m[0].length)];
          blank = false;
        } else if (/^[ \t]/.test(l)) {
          // Not as far right as the text of the item: after an empty line, or as a block, it stands beside the list.
          if (indentOf(l) < texts[0] && (blank || /^[ \t]*(?:`{3}|~{3})/.test(l))) break;
          // A block that is indented like the text of the item belongs to the item, and the list goes on after it.
          const inner = l.trimStart().match(ITEM);
          // After an empty line, text further left than an inner item ends that item.
          if (inner || blank) while (texts.length > 1 && texts[texts.length - 1] > indentOf(l)) texts.pop();
          if (inner) texts.push(columnAt(l, l.length - l.trimStart().length + inner[0].length));
          const end = indentOf(l) >= 2 ? fence(i, texts.findLast((n) => n <= indentOf(l))) : -1;
          // After a block, as after an empty line, a line at the left does not belong to the item any more.
          blank = end >= 0;
          if (blank) i = end;
          else items[items.length - 1].text += `\n${l.trim()}`;
        } else if (!blank && isText(l)) items[items.length - 1].text += `\n${l.trim()}`;
        else break;
      }
      i--;
      note.lists.push({ line: start + 1, items, first: item[2] === undefined ? null : Number(item[2]), section: section() });
      continue;
    }
    if (line.trim()) note.prose.push({ line: i + 1, text: line, section: section() });
  }
  return note;
}

/** The targets of the links in a line. */
function targets(line) {
  const out = [];
  let close = 0;
  for (let at = line.indexOf(']('); at >= 0; at = line.indexOf('](', at + 2)) {
    if (close < at + 2) close = line.indexOf(')', at + 2);
    if (close < 0) break;
    const text = line.slice(at + 2, Math.min(close, at + 1000)).trim();
    // An address with spaces stands between < and >.
    const to = text.startsWith('<') ? text.slice(1).split('>')[0] : text.split(/\s/)[0];
    if (to) out.push(to);
  }
  return out;
}

/** The lines of a block without the tables that a program printed, such as the answer of a database. The line numbers stay. */
function withoutTables(body) {
  const out = [...body];
  const clear = (from, to) => { for (let k = from; k < to; k++) out[k] = ''; };
  for (let i = 0; i < body.length; i++) {
    if (/^\s*-+(?:\+-+)+\s*$/.test(body[i])) out[i] = '';
    const wall = body[i].replace(/=/g, '-').trimEnd();
    let j = i + 1;
    if (/^\s*\+(?:-+\+)+$/.test(wall)) {
      const rules = [i];
      for (; j < body.length; j++) {
        if (body[j].replace(/=/g, '-').trimEnd() === wall) rules.push(j);
        else if (!/^\s*\|.*\|\s*$/.test(body[j])) break;
      }
      // One column only: a head with one line, then the values. Anything else is a stack of drawn boxes.
      if (rules.length >= 3 && (wall.trim().split('+').length > 3 || (rules.length === 3 && rules[1] === i + 2))) clear(i, j);
      i = j - 1;
    } else if (/^\s*┌─+(?:┬─+)+┐$/.test(wall)) {
      while (j < body.length && !/^\s*└─+(?:┴─+)+┘\s*$/.test(body[j])) j++;
      if (j < body.length && body.slice(i, j).some((l) => /^\s*├─+(?:┼─+)+┤\s*$/.test(l))) clear(i, j + 1);
      i = j;
    }
  }
  return out;
}

const drawnArrow = (l) => (l.includes('-->') && !/^\s*-+>/.test(l) && !/-->\s*$/.test(l)) || (l.includes('<--') && !/^\s*<-/.test(l) && !/<--+\s*$/.test(l));
/** Does a block hold a drawing? Code, logs and printed tables are none. */
const isDrawing = (f) => f.lang === 'layout' || (['', 'text', 'txt', 'ascii', 'plain', 'plaintext'].includes(f.lang)
  && withoutTables(f.body).some((l) => /[─│┌┐└┘├┤┬┴┼═║╔╗╚╝]/.test(l) || l.includes('+--') || l.includes('--+') || drawnArrow(l)));

/** HTML that Markdown shows as text. Another tag in a cell is XML. */
const HTML = new Set('a abbr b br code del details em font i img ins kbd li mark ol p q s samp small span strike strong sub summary sup u ul var'.split(' '));
function holdsData(cell) {
  const code = cell.startsWith('`');
  const c = cell.replace(/^`+\s*/, '');
  if (/^(?:\{\s*"|\[\s*\{)/.test(c)) return true;
  const tag = c.match(/^<([A-Za-z][\w:-]*)(?:\s[^>]{0,500})?>.*<\//);
  return Boolean(tag) && (code || !HTML.has(tag[1].toLowerCase()));
}

/** The number of text lines in each drawn box: [{line, texts}]. */
export function boxes(body) {
  const grid = body.map((l) => [...l.slice(0, 400)]);
  const out = [];
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!'+┌╔'.includes(row[x])) continue;
      let r = x + 1;
      while (r < row.length && '-─═┬┴+'.includes(row[r]) && !(row[r] === '+' && (grid[y + 1]?.[r] === '|'))) r++;
      if (r - x < 3 || !'+┐╗'.includes(row[r] ?? ' ') || !'|│║+├'.includes(grid[y + 1]?.[x] ?? ' ')) continue;
      const texts = [];
      let b = y + 1;
      for (; b < grid.length; b++) {
        const left = grid[b][x]; const right = grid[b][r];
        if (left && right && '+└╚'.includes(left) && '+┘╝'.includes(right) && '-─═'.includes(grid[b][x + 1] ?? ' ')) break;
        if (!left || !right || !'|│║+├┤'.includes(left) || !'|│║+├┤'.includes(right)) { b = grid.length; break; }
        const t = grid[b].slice(x + 1, r).join('').trim();
        if (/[\p{L}\p{N}]/u.test(t)) texts.push(t);
      }
      if (b < grid.length) out.push({ line: y, texts });
      x = r - 1;
    }
  });
  return out;
}

/** Every finding of a note, in line order. */
export function check(text) {
  const note = read(text);
  const found = [];
  const add = (level, line, rule, message) => found.push({ level, line, rule, message });
  const error = (...a) => add('ERROR', ...a);
  const warn = (...a) => add('WARNING', ...a);

  if (note.unclosed) error(note.unclosed, 'fence', 'this fenced block is never closed, so the rest of the note is shown as code');

  // The head of the note.
  const field = (name) => {
    const at = note.front?.findIndex((l) => l.startsWith(`${name}:`)) ?? -1;
    if (at < 0) return undefined;
    const own = note.front[at].slice(name.length + 1).trim();
    if (own && !/^[>|][+-]?\d?$/.test(own)) return own.replace(/^"(.*)"$/, (_, v) => v.replace(/\\(["\\])/g, '$1')).replace(/^'(.*)'$/, (_, v) => v.replace(/''/g, "'")).trim();
    // The text stands on the next lines, indented.
    let end = at + 1;
    while (end < note.front.length && (/^[ \t]/.test(note.front[end]) || !note.front[end].trim())) end++;
    return note.front.slice(at + 1, end).map((l) => l.trim()).join(' ').trim();
  };
  if (!note.front) error(1, 'frontmatter', 'the note has no frontmatter: write title, description, keywords and date between two --- lines');
  else {
    for (const f of ['title', 'description']) if (!field(f)) error(1, 'frontmatter', `the frontmatter has no ${f}`);
    for (const f of ['keywords', 'date']) if (field(f) === undefined) warn(1, 'frontmatter', `the frontmatter has no ${f}`);
    if (field('date') !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(field('date'))) warn(1, 'frontmatter', 'date is written as YYYY-MM-DD');
  }

  // Headings.
  const h1 = note.headings.filter((h) => h.level === 1);
  if (!h1.length) error(1, 'headings', 'the note has no title: start it with one line "# <title>"');
  const same = (s) => plain(s).replace(/\s+/g, ' ');
  if (h1.length && field('title') && same(field('title')) !== same(h1[0].text)) warn(h1[0].line, 'headings', `the frontmatter has the title "${field('title')}", and the heading is another one: use the same text`);
  h1.slice(1).forEach((h) => error(h.line, 'headings', 'a second "# " heading: use "## " for a section'));
  note.headings.forEach((h, i) => {
    if (i && h.level > note.headings[i - 1].level + 1) error(h.line, 'headings', `"${h.text}" skips a level (from ${'#'.repeat(note.headings[i - 1].level)} to ${'#'.repeat(h.level)})`);
    if (/\p{Emoji_Presentation}|\uFE0F|\u20E3/u.test(h.text)) error(h.line, 'headings', 'a heading holds an emoji');
    if (/^related (notes?|codebases?)\b/i.test(plain(h.text))) error(h.line, 'relations', 'Noesis keeps the related notes itself: use the relations of the note, not a section');
  });

  // Links inside the note, links to other notes, and the contents list.
  const ids = new Set(slugs(note.headings.map((h) => h.text)));
  for (const m of text.matchAll(/\bid=["']([^"']+)["']/g)) ids.add(m[1]);
  note.lines.forEach((l, i) => {
    if (note.hidden.has(i + 1)) return;
    for (const to of targets(mapCode(l, () => 'x'))) {
      let id = to.slice(1);
      try { id = decodeURIComponent(id); } catch { /* the address stays as written */ }
      if (to.startsWith('#')) { if (!ids.has(id)) error(i + 1, 'links', `no heading of the note has the link ${to}`); }
      else if (!/^[a-z][a-z0-9+.-]*:/i.test(to) && /\.md(?:#|$)/i.test(to)) error(i + 1, 'links', `${to} does not open in Noesis: link to https://noesisbrain.com/notes/<id>`);
    }
  });
  const contents = note.headings.find((h) => h.level === 2 && /^(table of contents|contents)$/i.test(plain(h.text)));
  const takeaways = note.headings.filter((h) => h.level === 2 && /^takeaway\b/i.test(plain(h.text)));
  const sections = note.headings.filter((h) => h.level === 2 && h !== contents && !takeaways.includes(h));
  if (sections.length >= 4 && !contents) warn(1, 'contents', `the note has ${sections.length} sections and no "## Table of Contents"`);

  // Fenced blocks.
  for (const f of note.fences) {
    const code = CODE.test(f.lang);
    const long = f.body.map((l, k) => [columns(l.replace(/\t/g, '    ')), k]).filter(([n]) => n > MAX_COLUMNS);
    if (long.length) (code ? warn : error)(f.line + 1 + long[0][1], 'width', `${long.length} line(s) of this block are wider than ${MAX_COLUMNS} columns (${long[0][0]}), so the block gets a scrollbar`);
    if (!isDrawing(f)) continue;
    const body = withoutTables(f.body);
    const arrow = body.findIndex((l) => UNICODE_ARROW.test(l));
    if (arrow >= 0) error(f.line + 1 + arrow, 'diagram', 'a Unicode arrow in a diagram: write -> <- v ^');
    if (f.lang === 'layout') continue;
    for (const b of boxes(body)) {
      if (b.texts.length > 2) error(f.line + 1 + b.line, 'diagram', `the box "${b.texts[0]}" holds ${b.texts.length} lines of text: a box holds a name and its kind, and the facts go into a table under the diagram`);
      else if (b.texts.length && !b.texts.some((t) => /\[[^\]]+\]/.test(t))) warn(f.line + 1 + b.line, 'diagram', `the box "${b.texts.join(' ')}" does not say what kind of thing it is, for example [service] or [file]`);
    }
  }

  // Tables.
  for (const t of note.tables) {
    const head = cellsOf(t.rows[0]);
    if (head.length > MAX_TABLE) error(t.line, 'table', `the table has ${head.length} columns: ${MAX_TABLE} is the limit. Split it, or turn one record into Field and Value.`);
    t.rows.slice(2).forEach((r, k) => {
      const cells = cellsOf(r);
      if (cells.slice(head.length).some(Boolean)) error(t.line + 2 + k, 'table', `this row has ${cells.length} cells and the head has ${head.length}, so the page leaves the last ones out: write \\| for a bar inside a cell`);
      if (cells.some(holdsData)) (head.length >= 3 ? error : warn)(t.line + 2 + k, 'table', 'a cell holds JSON or XML: turn its fields into columns, or show it in a block under the table');
    });
  }

  // What <details> folds away, such as the sources, is not in the outline.
  const folded = new Set();
  let open = 0;
  note.lines.forEach((l, i) => {
    if (open) folded.add(i + 1);
    if (note.front && i <= note.front.length + 1) return;
    const tags = note.hidden.has(i + 1) ? [] : [...mapCode(l, () => 'x').matchAll(/<(\/?)details(?=[\s>])/gi)];
    for (const t of tags) open = t[1] ? Math.max(0, open - 1) : open + 1;
  });

  // Each diagram, table and list has a heading of its own, because the outline of the page shows headings only.
  const own = [
    ...note.fences.filter((f) => f.lang === 'mermaid' || isDrawing(f)).map((f) => ({ ...f, what: 'diagram' })),
    ...[...note.tables, ...note.htmlTables].map((t) => ({ ...t, what: 'table' })),
    ...note.lists.filter((l) => l.items.length > 1).map((l) => ({ ...l, what: 'list' })),
  ].filter((b) => !folded.has(b.line)).sort((a, b) => a.line - b.line);
  const first = new Map();
  for (const b of own) {
    const h = note.headings[b.section];
    if (!h || h.level === 1) { error(b.line, 'own heading', `this ${b.what} comes before the first section: give it a heading that says what it shows`); continue; }
    if (h === contents || takeaways.includes(h)) continue;
    // Steps that go on after a block: "3." does not begin a list.
    if (b.what === 'list' && note.lists.some((l) => l.section === b.section && l.line < b.line && l.first !== null && l.first < b.first)) continue;
    if (first.has(b.section)) error(b.line, 'own heading', `this ${b.what} is under "${plain(h.text)}" together with the ${first.get(b.section).what} of line ${first.get(b.section).line}: give it a heading of its own`);
    else first.set(b.section, b);
  }

  // The Takeaway.
  // Marks inside code and inside an address end no sentence and join no statements.
  const shown = (s) => plain(s.replace(/\n/g, ' ').replace(/\bhttps?:\/\/[^\s)>]*[^\s)>.,;:!?]/g, 'link'), (c) => c.replace(/[.!?;；。！？]/g, '·'));
  const sentencesOf = (line, s, where) => sentences(shown(s)).forEach((x) => {
    const n = countWords(x);
    if (n > MAX_WORDS) error(line, 'sentence', `a sentence of ${n} words in ${where}: ${MAX_WORDS} is the limit. "${x.slice(0, 60)}..."`);
    if (/[;；]\s*\S/.test(x)) error(line, 'sentence', `a semicolon joins two statements in ${where}: write two sentences. "${x.slice(0, 60)}..."`);
  });
  if (!takeaways.length && sections.length) warn(1, 'no takeaway', 'the note has no "## Takeaway: <Kind>"');
  takeaways.slice(1).forEach((h) => error(h.line, 'takeaway', 'a second Takeaway'));
  if (takeaways.length) {
    const h = takeaways[0];
    const kind = plain(h.text).match(/^takeaway:\s*(.+)$/i)?.[1];
    const labels = Object.hasOwn(KINDS, kind ?? '') ? KINDS[kind] : undefined;
    if (!labels) error(h.line, 'takeaway', `the heading is "## Takeaway: <Kind>", and the kind is one of: ${Object.keys(KINDS).join(', ')}`);
    const at = note.headings.indexOf(h);
    if (note.headings.slice(0, at).some((x) => x.level === 2 && x !== contents)) warn(h.line, 'takeaway', 'the Takeaway is the first section of a note');
    const items = note.lists.filter((l) => l.section === at).flatMap((l) => l.items);
    if (!items.length) error(h.line, 'takeaway', 'the Takeaway has no list');
    if (note.fences.some((f) => f.section === at) || note.tables.some((t) => t.section === at)) error(h.line, 'takeaway', 'the Takeaway holds no block and no table');
    if (items.length > TAKEAWAY_ITEMS) error(h.line, 'takeaway', `the Takeaway has ${items.length} lines: ${TAKEAWAY_ITEMS} is the limit`);
    const words = items.reduce((n, x) => n + countWords(plain(x.text)), 0);
    if (words > TAKEAWAY_WORDS) error(h.line, 'takeaway', `the Takeaway has ${words} words: ${TAKEAWAY_WORDS} is the limit. Move a statement into the note.`);
    let last = -1;
    for (const x of items) {
      const label = x.text.match(/^\*\*(.+?)[:：]?\*\*[:：]?\s/)?.[1];
      if (!label) { error(x.line, 'takeaway', 'this line does not start with a label such as "**Main point:**"'); continue; }
      sentencesOf(x.line, x.text.replace(/^\*\*.+?\*\*[:：]?\s*/, ''), 'the Takeaway');
      // A label in the language of the note cannot be checked against the English list.
      if (!labels || /[^\x20-\x7e]/.test(label)) continue;
      if (ANY_KIND.includes(label)) continue;
      const k = labels.indexOf(label);
      // A label of another kind is wrong. Any other word can be a label in the language of the note.
      if (k < 0) (Object.values(KINDS).flat().includes(label) ? error : warn)(x.line, 'takeaway', `"${label}" is no label of the kind ${kind}: use ${[...labels, ...ANY_KIND].join(', ')}, or one of these words in the language of the note`);
      else if (k < last) warn(x.line, 'takeaway', `"${label}" comes before "${labels[last]}" in a Takeaway of the kind ${kind}`);
      else last = k;
    }
    for (const x of sections.filter((s) => /^(summary|overview|key points|key takeaways|tl;?dr|conclusion|the answer)$/i.test(plain(s.text)))) warn(x.line, 'takeaway', `"${plain(x.text)}" says the same thing as the Takeaway: remove it, or name what it adds`);
  }

  // The short questions at the start: the reader sees them first, like the Takeaway.
  const start = note.headings.findIndex((h) => h.level === 2 && /^start here\b/i.test(plain(h.text)));
  if (start >= 0) {
    let end = note.headings.findIndex((h, i) => i > start && h.level <= 2);
    if (end < 0) end = note.headings.length;
    const texts = note.lists.flatMap((l) => l.items.map((it) => ({ ...it, section: l.section })));
    // The lines of one paragraph belong together: a sentence can go on in the next line.
    for (const x of note.prose) {
      const last = texts[texts.length - 1];
      if (last?.end === x.line - 1) { last.text += `\n${x.text}`; last.end = x.line; } else texts.push({ ...x, end: x.line });
    }
    for (const x of texts) if (x.section >= start && x.section < end) sentencesOf(x.line, x.text, 'Start Here');
  }
  // Questions as headings. "**Question:**" in the Takeaway is one of its labels, and "Q4: the revenue rises." is none.
  for (const x of [...note.prose, ...note.lists.filter((l) => !takeaways.includes(note.headings[l.section])).flatMap((l) => l.items)]) {
    const q = x.text.match(/^\*{0,2}(?:Q|Question)\s{0,3}(\d{0,4})\s{0,3}[:.]\*{0,2}\s/);
    if (q && (!q[1] || /[?？]/.test(x.text))) error(x.line, 'questions', 'a question is a heading ("### Why ...?") with the answer below it, so that the outline shows it');
  }

  return found.sort((a, b) => a.line - b.line);
}

function main(argv) {
  const json = argv.includes('--json');
  const files = argv.filter((a) => a !== '--json');
  if (!files.length || files.some((f) => f.startsWith('--'))) { console.error('usage: node note-check.mjs [--json] <note.md>...'); return 2; }
  let errors = 0;
  const out = [];
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (e) { console.error(`cannot read ${f}: ${e.message}`); return 2; }
    const found = check(text);
    const n = found.filter((x) => x.level === 'ERROR').length;
    errors += n;
    if (json) { out.push({ file: f, errors: n, warnings: found.length - n, findings: found }); continue; }
    if (files.length > 1) console.log(f);
    for (const x of found) console.log(`${x.level} line ${x.line} (${x.rule}): ${x.message}`);
    console.log(`errors=${n} warnings=${found.length - n}`);
  }
  if (json) console.log(JSON.stringify(out, null, 2));
  return errors ? 1 : 0;
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(here)) process.exitCode = main(process.argv.slice(2));
