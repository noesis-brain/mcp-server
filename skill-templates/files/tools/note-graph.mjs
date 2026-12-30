#!/usr/bin/env node
// note-graph.mjs — draws the three kinds of diagram that a Noesis note uses, from a small JSON description.
// The rules are in ../note-rules.md, "Diagrams". Never type a diagram by hand: this tool keeps every wall and arrow in
// its column, and it refuses a diagram that would be hard to read.
//
//   node note-graph.mjs <spec.json>                       prints the fenced block, ready to paste into a note
//   node note-graph.mjs -                                 the same, with the description on standard input
//   node note-graph.mjs --example graph|sequence|layout   prints a complete description to start from
//
// graph: boxes and labelled arrows
//   { "type": "graph", "boxes": { "<id>": { "x": 1, "y": 0, "lines": ["name", "[kind]"], "w": 20 } },
//     "arrows": [ { "from": "<id>", "to": "<id>", "label": "what travels", "at": 3, "side": "below" } ],
//     "texts":  [ { "x": 1, "y": 0, "text": "A heading over one side" } ] }
//   x and y are the left column and the top row of a box, counted from 0. w is its width (default: the text).
//   An arrow between two boxes side by side runs on row `at`; one between two boxes above each other runs in column
//   `at`. Without `at` it takes the middle of the part that both boxes share. `side` puts the label "above" (default)
//   or "below" a horizontal arrow, and "right" (default) or "left" of a vertical one. A label may be a list of lines.
//   Boxes that share no row and no column need `via`: the corners of the line, from the border of the first box to the
//   border of the second, as [[x, y], ...], and `labelAt`: [x, y].
//
// sequence: at most three lifelines
//   { "type": "sequence", "actors": ["Browser", "Server"], "columns": [10, 50],
//     "steps": [ { "from": "Browser", "to": "Server", "label": "1. POST /login", "body": ["name and password"] },
//                { "at": "Server", "notes": ["a. checks the password"] } ] }
//
// layout: the parts of one thing in their order
//   { "type": "layout", "blocks": [ { "title": "A key", "rows": [["shop", "id"], ["cart", "42"]], "widths": [8, 6] },
//                                   { "under": 1, "title": "The id", "rows": [["year", "number"], ["26", "0042"]] } ] }
//   The first row names the parts. `under` is the number of the part above (from 0) that this block opens up.
//
// Exit codes: 0 drawn; 1 the diagram breaks a rule (the reason is on standard error); 2 wrong use.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WIDTH = 80;
const MAX_ROWS = 200;

export class DrawError extends Error {}
const refuse = (why) => { throw new DrawError(why); };

/** The columns that a text takes: a Chinese, Japanese or Korean character and an emoji take two. */
export function columns(text) {
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (/\p{M}/u.test(ch)) continue;
    n += /\p{Emoji_Presentation}/u.test(ch) || (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff)
      || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x20000 && c <= 0x3fffd) ? 2 : 1;
  }
  return n;
}

const isInt = (v) => Number.isInteger(v) && v >= 0;
const asLines = (v, what) => {
  const list = Array.isArray(v) ? v : [v];
  if (!list.length || list.some((l) => typeof l !== 'string' || !l.trim())) refuse(`${what} is missing or empty`);
  for (const l of list) {
    if (/[\n\r\t]/.test(l)) refuse(`${what} holds a line break or a tab: use a list of lines`);
    if (/[\u2190-\u21ff\u2794-\u27bf]/.test(l)) refuse(`${what} holds a Unicode arrow ("${l}"): write -> or <-, because many fonts draw the other one two columns wide`);
  }
  return list;
};

/** A sheet of cells. A wide character fills its cell and leaves the next one empty (null). */
class Sheet {
  constructor() { this.rows = []; this.boxes = []; }

  at(x, y) { return this.rows[y]?.[x] ?? ' '; }

  /** The box that a cell is in, its walls included. */
  boxAt(x, y) { return this.boxes.find((b) => x >= b.l && x <= b.r && y >= b.t && y <= b.b); }

  /** The right and the lower edge. Each place comes from whole numbers from 0, which are checked where they are read. */
  guard(x, y) {
    if (x >= WIDTH) refuse(`a part of the drawing passes column ${WIDTH}: move the boxes closer, or shorten a text`);
    if (y >= MAX_ROWS) refuse(`the drawing has more than ${MAX_ROWS} rows`);
  }

  set(x, y, ch) {
    this.guard(x, y);
    while (this.rows.length <= y) this.rows.push([]);
    const row = this.rows[y];
    while (row.length <= x) row.push(' ');
    row[x] = ch;
  }

  /** Writes a text over empty cells only. */
  text(x, y, s, what) {
    if (x + columns(s) > WIDTH) refuse(`${what} ("${s}") passes column ${WIDTH}`);
    let c = x;
    for (const ch of s) {
      const w = columns(ch);
      for (let i = 0; i < w; i++) if (this.at(c + i, y) !== ' ' || this.rows[y]?.[c + i] === null) refuse(`${what} ("${s}") runs over another part of the drawing at column ${c + i}, row ${y}: move it, or make more room`);
      // A mark goes onto the character before it. At the start of a text there is none.
      if (w === 0) { if (c > x) this.rows[y][c - 1] = `${this.rows[y][c - 1] ?? ''}${ch}`; continue; }
      this.set(c, y, ch);
      if (w === 2) this.set(c + 1, y, null);
      c += w;
    }
  }

  /** Writes a text between the boxes. One that begins outside of a box cannot get in: it would run over the wall. */
  label(x, y, s, what) {
    const box = this.boxAt(x, y);
    if (box) refuse(`${what} ("${s}") is inside the box "${box.id}": move it, or make more room`);
    this.text(x, y, s, what);
  }

  render() {
    const lines = this.rows.map((r) => r.map((c) => (c === null ? '' : c ?? ' ')).join('').trimEnd());
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    while (lines.length && !lines[0]) lines.shift();
    return lines;
  }
}

const center = (text, w) => { const free = w - columns(text); const left = Math.floor(free / 2); return ' '.repeat(left) + text + ' '.repeat(free - left); };

function drawBox(sheet, id, spec) {
  if (!spec || typeof spec !== 'object') refuse(`box "${id}" is not described`);
  const lines = asLines(spec.lines, `the text of box "${id}"`);
  if (lines.length > 2) refuse(`box "${id}" has ${lines.length} lines: a box holds the name and the kind, and the facts go into the table under the diagram`);
  if (!isInt(spec.x) || !isInt(spec.y)) refuse(`box "${id}" needs x and y, whole numbers from 0`);
  const w = spec.w ?? Math.max(...lines.map(columns)) + 4;
  if (!isInt(w)) refuse(`the width of box "${id}" is not a whole number`);
  for (const l of lines) if (columns(l) > w - 4) refuse(`the text "${l}" is wider than its box "${id}" (w ${w}): it needs ${columns(l) + 4}`);
  const b = { id, l: spec.x, r: spec.x + w - 1, t: spec.y, b: spec.y + lines.length + 1 };
  if (b.r >= WIDTH) refuse(`box "${id}" passes column ${WIDTH}: it ends at column ${b.r + 1}`);
  return { ...b, lines, w };
}

function inkBox(sheet, b) {
  const wall = `+${'-'.repeat(b.w - 2)}+`;
  sheet.text(b.l, b.t, wall, `box "${b.id}"`);
  b.lines.forEach((l, i) => sheet.text(b.l, b.t + 1 + i, `| ${center(l, b.w - 4)} |`, `box "${b.id}"`));
  sheet.text(b.l, b.b, wall, `box "${b.id}"`);
}

/** A label says what travels: a step number alone, such as "[1]" or "[4]-[8]", says nothing. "2. 200" is an answer. */
const mustSay = (label, name) => {
  const text = label.join(' ');
  if (!/[\p{L}\p{N}]/u.test(text) || /^\d+(?:\s*-\s*\d+)?$/.test(text.replace(/[[\]().,:]/g, ' ').trim())) refuse(`${name}: the label "${text}" is only a number. Say what travels along the arrow.`);
};

/** The middle of the range that two ranges share, or null. */
const shared = (a1, a2, b1, b2) => { const lo = Math.max(a1, b1); const hi = Math.min(a2, b2); return lo > hi ? null : [lo, hi, Math.floor((lo + hi) / 2)]; };

/** Draws the straight parts of a line. It may cross another line at a right angle, and nothing else. */
function inkLine(sheet, points, name) {
  points.forEach(([x, y]) => sheet.guard(x, y));
  const cells = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const [[x1, y1], [x2, y2]] = [points[i], points[i + 1]];
    if ((x1 === x2) === (y1 === y2)) refuse(`${name}: from (${x1}, ${y1}) to (${x2}, ${y2}) is not one straight line`);
    const dx = Math.sign(x2 - x1); const dy = Math.sign(y2 - y1);
    for (let x = x1, y = y1; ; x += dx, y += dy) {
      if (!(i > 0 && x === x1 && y === y1)) cells.push({ x, y, ch: dx ? '-' : '|', corner: x === x2 && y === y2 && i + 2 < points.length && (points[i + 2][0] === x2) !== (x1 === x2) });
      if (x === x2 && y === y2) break;
    }
  }
  if (cells.length < 4) refuse(`${name} has no room: leave at least 2 free cells between the boxes`);
  cells.forEach((c, i) => {
    if (i === 0 || i === cells.length - 1) return sheet.set(c.x, c.y, '+');
    const box = sheet.boxAt(c.x, c.y);
    if (box) refuse(`${name} runs through the box "${box.id}": give it another \`at\`, or lead it around the box with \`via\``);
    const old = sheet.at(c.x, c.y);
    if (old === ' ') return sheet.set(c.x, c.y, c.corner ? '+' : c.ch);
    // The cell before the target gets the head of the arrow, so no other line may be there.
    const crosses = i !== cells.length - 2 && ((old === '-' && c.ch === '|') || (old === '|' && c.ch === '-'));
    if (!crosses) refuse(`${name} runs over another part of the drawing at column ${c.x}, row ${c.y}: give it another \`at\` or \`via\``);
    return sheet.set(c.x, c.y, '+');
  });
  const [p, q] = cells.slice(-2);
  sheet.set(p.x, p.y, q.x > p.x ? '>' : q.x < p.x ? '<' : q.y > p.y ? 'v' : '^');
}

const onBorder = (b, [x, y]) => ((x === b.l || x === b.r) && y > b.t && y < b.b) || ((y === b.t || y === b.b) && x > b.l && x < b.r);

function drawGraph(spec) {
  const sheet = new Sheet();
  const ids = Object.keys(spec.boxes ?? {});
  if (ids.length < 2) refuse('a graph needs at least two boxes');
  const boxes = Object.fromEntries(ids.map((id) => [id, drawBox(sheet, id, spec.boxes[id])]));
  const all = Object.values(boxes);
  all.forEach((a, i) => all.slice(i + 1).forEach((b) => {
    if (a.l <= b.r + 1 && b.l <= a.r + 1 && a.t <= b.b && b.t <= a.b) refuse(`the boxes "${a.id}" and "${b.id}" touch or overlap`);
  }));
  all.forEach((b) => inkBox(sheet, b));
  sheet.boxes = all;
  const arrows = spec.arrows ?? [];
  if (!Array.isArray(arrows) || !arrows.length) refuse('a graph needs at least one arrow: boxes without a relation are a list');
  const labels = [];
  arrows.forEach((a, i) => {
    const name = `arrow ${i + 1} (${a?.from} -> ${a?.to})`;
    const [from, to] = [a?.from, a?.to].map((id) => (Object.hasOwn(boxes, id ?? '') ? boxes[id] : null));
    if (!from || !to) refuse(`${name}: there is no box "${from ? a?.to : a?.from}"`);
    if (from === to) refuse(`${name} starts and ends at the same box`);
    const label = asLines(a.label, `the label of ${name}`);
    mustSay(label, name);
    if (a.via !== undefined) {
      if (!Array.isArray(a.via) || a.via.length < 2 || a.via.some((p) => !Array.isArray(p) || p.length !== 2 || !p.every(isInt))) refuse(`${name}: via needs at least two points [x, y]`);
      if (!onBorder(from, a.via[0])) refuse(`${name}: the first point of via must be on the border of box "${from.id}" (columns ${from.l} to ${from.r}, rows ${from.t} to ${from.b}), not at a corner`);
      if (!onBorder(to, a.via[a.via.length - 1])) refuse(`${name}: the last point of via must be on the border of box "${to.id}" (columns ${to.l} to ${to.r}, rows ${to.t} to ${to.b}), not at a corner`);
      if (!Array.isArray(a.labelAt) || a.labelAt.length !== 2 || !a.labelAt.every(isInt)) refuse(`${name}: an arrow with via needs labelAt: [x, y]`);
      inkLine(sheet, a.via, name);
      label.forEach((l, k) => labels.push([a.labelAt[0], a.labelAt[1] + k, l, `the label of ${name}`]));
      return;
    }
    const rows = shared(from.t + 1, from.b - 1, to.t + 1, to.b - 1);
    const cols = shared(from.l + 1, from.r - 1, to.l + 1, to.r - 1);
    const range = rows ?? cols;
    if (!range) refuse(`${name}: the two boxes share no row and no column. Move one, or give the corners of the line in via.`);
    const at = a.at ?? range[2];
    if (!isInt(at) || at < range[0] || at > range[1]) refuse(`${name}: \`at\` must be ${rows ? 'a row' : 'a column'} from ${range[0]} to ${range[1]}`);
    if (rows) {
      const right = to.l > from.r;
      const [x1, x2] = right ? [from.r, to.l] : [from.l, to.r];
      inkLine(sheet, [[x1, at], [x2, at]], name);
      const [lo, hi] = [Math.min(x1, x2) + 1, Math.max(x1, x2) - 1];
      const wide = Math.max(...label.map(columns));
      if (wide > hi - lo + 1) refuse(`${name}: the label "${label.find((l) => columns(l) === wide)}" needs ${wide} columns, and there are ${hi - lo + 1} between the boxes. Move a box, or give the label as two lines.`);
      if (![undefined, 'above', 'below'].includes(a.side)) refuse(`${name}: side is "above" or "below" for this arrow`);
      label.forEach((l, k) => labels.push([lo + Math.floor((hi - lo + 1 - columns(l)) / 2), a.side === 'below' ? at + 1 + k : at - label.length + k, l, `the label of ${name}`]));
    } else {
      const down = to.t > from.b;
      const [y1, y2] = down ? [from.b, to.t] : [from.t, to.b];
      inkLine(sheet, [[at, y1], [at, y2]], name);
      const [lo, hi] = [Math.min(y1, y2) + 1, Math.max(y1, y2) - 1];
      if (label.length > hi - lo + 1) refuse(`${name}: the label has ${label.length} lines, and there are ${hi - lo + 1} free rows between the boxes`);
      if (![undefined, 'right', 'left'].includes(a.side)) refuse(`${name}: side is "right" or "left" for this arrow`);
      const top = lo + Math.floor((hi - lo + 1 - label.length) / 2);
      label.forEach((l, k) => labels.push([a.side === 'left' ? at - 1 - columns(l) : at + 2, top + k, l, `the label of ${name}`]));
    }
  });
  for (const [x, y, l, what] of labels) {
    if (!isInt(x) || !isInt(y)) refuse(`${what} ("${l}") has no room: it would start at column ${x}, row ${y}`);
    sheet.label(x, y, l, what);
  }
  const texts = spec.texts ?? [];
  if (!Array.isArray(texts)) refuse('texts needs a list of { x, y, text }');
  for (const [i, t] of texts.entries()) {
    const what = `text ${i + 1}`;
    if (!isInt(t?.x) || !isInt(t?.y)) refuse(`${what} needs x and y`);
    asLines(t.text, what).forEach((l, k) => sheet.label(t.x, t.y + k, l, what));
  }
  return { lang: '', lines: sheet.render() };
}

/** Breaks a text into lines of at most `width` columns, at spaces only. */
function wrap(text, width, indent, what) {
  const out = [];
  let line = '';
  for (const word of text.trim().split(/\s+/)) {
    const pad = out.length ? indent : '';
    const next = line ? `${line} ${word}` : pad + word;
    if (columns(next) <= width) { line = next; continue; }
    if (line) out.push(line);
    line = indent + word;
    if (columns(line) > width) refuse(`${what}: "${word}" does not fit into ${width} columns`);
  }
  out.push(line);
  return out;
}

function drawSequence(spec) {
  const actors = asLines(spec.actors, 'the list of actors');
  if (actors.length < 2 || actors.length > 3) refuse(`a sequence has two or three lifelines, not ${actors.length}: split it into (a) and (b), or write a store as a note beside the lifeline that uses it`);
  if (new Set(actors).size !== actors.length) refuse('two lifelines have the same name');
  const cols = spec.columns ?? (actors.length === 2 ? [10, 50] : [10, 40, 68]);
  if (!Array.isArray(cols) || cols.length !== actors.length || !cols.every(isInt) || cols.some((c, i) => i && c - cols[i - 1] < 12)) refuse('columns needs one whole number per actor, from left to right, at least 12 apart');
  const sheet = new Sheet();
  let y = 0;
  actors.forEach((a, i) => {
    const x = cols[i] - Math.floor(columns(a) / 2);
    if (x < 0) refuse(`the name "${a}" does not fit left of column ${cols[i]}`);
    if (i && x <= cols[i - 1] + Math.ceil(columns(actors[i - 1]) / 2)) refuse(`the names "${actors[i - 1]}" and "${a}" touch: move the columns apart`);
    sheet.text(x, 0, a, `the name "${a}"`);
    sheet.text(x, 1, '='.repeat(columns(a)), `the name "${a}"`);
  });
  y = 2;
  const row = () => { cols.forEach((c) => sheet.set(c, y, '|')); return y++; };
  const steps = spec.steps ?? [];
  if (!Array.isArray(steps) || !steps.length) refuse('a sequence needs steps');
  row();
  steps.forEach((s, i) => {
    const what = `step ${i + 1}`;
    if (i) row();
    if (s?.at !== undefined) {
      const k = actors.indexOf(s.at);
      if (k < 0) refuse(`${what}: there is no actor "${s.at}"`);
      const room = (k + 1 < cols.length ? cols[k + 1] : WIDTH) - cols[k] - 3;
      for (const n of asLines(s.notes, `the notes of ${what}`)) for (const l of wrap(n, room, '   ', what)) sheet.text(cols[k] + 2, row(), l, what);
      return;
    }
    const a = actors.indexOf(s?.from); const b = actors.indexOf(s?.to);
    if (a < 0 || b < 0) refuse(`${what}: there is no actor "${a < 0 ? s?.from : s?.to}"`);
    if (a === b) refuse(`${what} goes from "${s.from}" to itself: write it as notes at "${s.from}"`);
    if (Math.abs(a - b) > 1) refuse(`${what} crosses the lifeline "${actors[1]}": change the order of the actors, or draw two sequences`);
    const lo = Math.min(cols[a], cols[b]); const hi = Math.max(cols[a], cols[b]);
    const label = asLines(s.label, `the label of ${what}`);
    mustSay(label, what);
    for (const l of wrap(label.join(' '), hi - lo - 3, '   ', what)) sheet.text(lo + 2, row(), l, what);
    const line = row();
    for (let x = lo; x <= hi; x++) sheet.set(x, line, '-');
    sheet.set(cols[a], line, '+');
    sheet.set(b > a ? hi - 1 : lo + 1, line, b > a ? '>' : '<');
    sheet.set(cols[b], line, '|');
    for (const t of s.body === undefined ? [] : asLines(s.body, `the body of ${what}`)) for (const l of wrap(t, hi - lo - 3, '  ', what)) sheet.text(lo + 2, row(), l, what);
  });
  row();
  return { lang: '', lines: sheet.render() };
}

function drawLayout(spec) {
  const blocks = spec.blocks ?? [];
  if (!Array.isArray(blocks) || !blocks.length) refuse('a layout needs blocks');
  const lines = [];
  let above = null; // the cell centres of the block above
  blocks.forEach((b, n) => {
    const what = `block ${n + 1}`;
    const rows = b?.rows;
    if (!Array.isArray(rows) || rows.length < 2 || !Array.isArray(rows[0])) refuse(`${what} needs at least two rows: the names of the parts, and their real values`);
    const count = rows[0].length;
    if (!count || rows.some((r) => !Array.isArray(r) || r.length !== count || r.some((c) => typeof c !== 'string'))) refuse(`${what}: each row needs ${count} texts`);
    rows.flat().filter((c) => c.trim()).forEach((c) => asLines(c, `a cell of ${what}`));
    rows[0].forEach((c, k) => { if (!c.trim()) refuse(`${what}: part ${k + 1} has no name`); });
    const widths = b.widths ?? rows[0].map((_, k) => Math.max(...rows.map((r) => columns(r[k]))) + 2);
    if (!Array.isArray(widths) || widths.length !== count || !widths.every(isInt)) refuse(`${what}: widths needs one whole number per part`);
    const full = widths.reduce((n, w) => n + w + 1, 1); // the block with its walls
    if (full >= WIDTH) refuse(`${what} is ${full + 1} columns wide, and ${WIDTH} is the limit: shorten a text, or open up a part in a block of its own`);
    rows.forEach((r) => r.forEach((c, k) => { if (columns(c) > widths[k]) refuse(`${what}: "${c}" is wider than its cell (${widths[k]} columns)`); }));
    let left = 1; // the column of the left wall
    if (b.under !== undefined) {
      if (!above) refuse(`${what}: the first block cannot open up a part`);
      if (!isInt(b.under) || b.under >= above.length) refuse(`${what}: under must be the number of a part of the block above, 0 to ${above.length - 1}`);
      const c = above[b.under];
      // The arrow must point at the block: move a small block below the part that it opens up.
      if (c >= left + full) left = Math.min(c - Math.floor(full / 2), WIDTH - full);
      const last = lines.pop();
      lines.push(`${last.slice(0, c)}┬${last.slice(c + 1)}`, `${' '.repeat(c)}│`, `${' '.repeat(c)}v`);
    } else if (n) lines.push('');
    const pad = ' '.repeat(left);
    // A text that is wider than its block begins further left.
    const beside = (t) => ' '.repeat(Math.max(1, Math.min(left, WIDTH - columns(t)))) + t;
    if (b.title !== undefined) lines.push(...asLines(b.title, `the title of ${what}`).map(beside));
    const rule = (l, m, r) => `${pad}${l}${widths.map((w) => '─'.repeat(w)).join(m)}${r}`;
    const cells = (r) => `${pad}│${r.map((c, k) => center(c, widths[k])).join('│')}│`;
    lines.push(rule('┌', '┬', '┐'), cells(rows[0]), rule('├', '┼', '┤'), ...rows.slice(1).map(cells), rule('└', '┴', '┘'));
    if (b.caption !== undefined) {
      if (blocks[n + 1]?.under !== undefined) refuse(`${what}: a block that the next one opens up has a title, not a caption`);
      lines.push(...asLines(b.caption, `the caption of ${what}`).map(beside));
    }
    let x = left + 1;
    above = widths.map((w) => { const c = x + Math.floor(w / 2); x += w + 1; return c; });
  });
  for (const l of lines) if (columns(l) > WIDTH) refuse(`a line has ${columns(l)} columns, and ${WIDTH} is the limit: "${l.trim().slice(0, 50)}..."`);
  return { lang: 'layout', lines };
}

/** The fenced block for one description. */
export function draw(spec) {
  const kinds = { graph: drawGraph, sequence: drawSequence, layout: drawLayout };
  if (!spec || typeof spec !== 'object' || !Object.hasOwn(kinds, spec.type)) refuse(`type must be one of: ${Object.keys(kinds).join(', ')}`);
  const { lang, lines } = kinds[spec.type](spec);
  return ['```' + lang, ...lines, '```'].join('\n');
}

export const EXAMPLES = {
  graph: {
    type: 'graph',
    boxes: {
      browser: { x: 1, y: 2, lines: ['Chrome', '[process]'], w: 18 },
      api: { x: 45, y: 2, lines: ['shop-api', '[service]'], w: 18 },
      db: { x: 45, y: 9, lines: ['orders', '[database]'], w: 18 },
    },
    arrows: [
      { from: 'browser', to: 'api', label: '[1] POST /orders', at: 3 },
      { from: 'api', to: 'browser', label: '[3] order number', at: 4, side: 'below' },
      { from: 'api', to: 'db', label: '[2] INSERT the order' },
    ],
  },
  sequence: {
    type: 'sequence',
    actors: ['Browser', 'Server'],
    steps: [
      { from: 'Browser', to: 'Server', label: '1. POST /login', body: ['name and password'] },
      { at: 'Server', notes: ['a. finds the user', 'b. compares the password hash'] },
      { from: 'Server', to: 'Browser', label: '2. 200, with a session cookie' },
    ],
  },
  layout: {
    type: 'layout',
    blocks: [
      { title: 'An order number', rows: [['prefix', 'date', 'counter'], ['SO', '261229', '0042']] },
      { under: 1, title: 'The date', rows: [['year', 'month', 'day'], ['26', '12', '29']] },
    ],
  },
};

function main(argv) {
  if (argv[0] === '--example' && Object.hasOwn(EXAMPLES, argv[1] ?? '')) { console.log(JSON.stringify(EXAMPLES[argv[1]], null, 2)); return 0; }
  if (argv.length !== 1 || (argv[0].startsWith('-') && argv[0] !== '-')) { console.error('usage: node note-graph.mjs <spec.json> | - | --example graph|sequence|layout'); return 2; }
  let spec;
  try {
    spec = JSON.parse(fs.readFileSync(argv[0] === '-' ? 0 : argv[0], 'utf8'));
  } catch (e) {
    console.error(`cannot read the description: ${e.message}`);
    return 2;
  }
  try {
    console.log(draw(spec));
    return 0;
  } catch (e) {
    if (!(e instanceof DrawError)) throw e;
    console.error(`not drawn: ${e.message}`);
    return 1;
  }
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(here)) process.exitCode = main(process.argv.slice(2));
