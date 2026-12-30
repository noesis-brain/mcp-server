/**
 * TCK-2152: the rule file and the two tools that the note skills share (skill-templates/files/).
 * note-graph.mjs draws a diagram from a description; note-check.mjs finds the breaks of note-rules.md.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// @ts-expect-error a plain script without types
import { EXAMPLES, columns, draw } from '../skill-templates/files/tools/note-graph.mjs';
// @ts-expect-error a plain script without types
import { KINDS, boxes, check, countWords, read, sentences, slugs } from '../skill-templates/files/tools/note-check.mjs';

const FILES = path.join(__dirname, '..', 'skill-templates', 'files');
const RULES = fs.readFileSync(path.join(FILES, 'note-rules.md'), 'utf8');
const tool = (name: string, args: string[], input = '') => spawnSync(process.execPath, [path.join(FILES, 'tools', name), ...args], { input, encoding: 'utf8' });
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

describe('note-graph.mjs, a graph', () => {
  const two = (over: object = {}) => ({
    type: 'graph',
    boxes: { a: { x: 0, y: 1, lines: ['Chrome', '[process]'], w: 16 }, b: { x: 40, y: 1, lines: ['api', '[service]'], w: 16 } },
    arrows: [{ from: 'a', to: 'b', label: 'GET /orders' }],
    ...over,
  });

  it('draws boxes, a labelled arrow and its head just outside the target', () => {
    expect(draw(two())).toBe([
      '```',
      '+--------------+      GET /orders       +--------------+',
      '|    Chrome    +----------------------->+     api      |',
      '|  [process]   |                        |  [service]   |',
      '+--------------+                        +--------------+',
      '```',
    ].join('\n'));
  });

  it('draws each direction with its own head', () => {
    const at = (from: string, to: string, boxesOf: object) => draw(two({ boxes: boxesOf, arrows: [{ from, to, label: 'x y' }] }));
    const side = two().boxes;
    const tall = { a: { x: 0, y: 0, lines: ['a'], w: 9 }, b: { x: 0, y: 8, lines: ['b'], w: 9 } };
    expect(at('a', 'b', side)).toMatch(/->\+/);
    expect(at('b', 'a', side)).toMatch(/\+<-/);
    expect(at('a', 'b', tall)).toMatch(/\n {4}v\n\+---\+---\+/);
    expect(at('b', 'a', tall)).toMatch(/\+---\+---\+\n {4}\^\n/);
  });

  it('puts the label on the side that the description names', () => {
    const lines = (side: string) => draw(two({ arrows: [{ from: 'a', to: 'b', label: 'GET', side, at: 2 }] })).split('\n');
    expect(lines('above').findIndex((l: string) => l.includes('GET'))).toBe(1);
    expect(lines('below').findIndex((l: string) => l.includes('GET'))).toBe(3);
    const tall = { a: { x: 10, y: 0, lines: ['a'], w: 9 }, b: { x: 10, y: 8, lines: ['b'], w: 9 } };
    const col = (side?: string) => draw({ type: 'graph', boxes: tall, arrows: [{ from: 'a', to: 'b', label: 'GET', side }] }).split('\n').find((l: string) => l.includes('GET'))!.indexOf('GET');
    expect([col(), col('left')]).toEqual([16, 10]);
  });

  it('draws a line with corners, and lets two lines cross only at a right angle', () => {
    const spec = {
      type: 'graph',
      boxes: { a: { x: 0, y: 0, lines: ['a'], w: 9 }, b: { x: 30, y: 8, lines: ['b'], w: 9 } },
      arrows: [{ from: 'a', to: 'b', label: 'rows', via: [[8, 1], [34, 1], [34, 8]], labelAt: [15, 0] }],
    };
    expect(draw(spec).split('\n').slice(1, 11)).toEqual([
      '+-------+      rows', '|   a   +-------------------------+', '+-------+                         |', '                                  |',
      '                                  |', '                                  |', '                                  |', '                                  v',
      '                              +---+---+', '                              |   b   |',
    ]);
    const cross = clone(spec) as any;
    cross.boxes.c = { x: 20, y: 4, lines: ['c'], w: 7 };
    cross.boxes.d = { x: 50, y: 4, lines: ['d'], w: 7 };
    cross.arrows.push({ from: 'c', to: 'd', label: 'x y', side: 'below', at: 5 });
    expect(() => draw(cross)).not.toThrow();
    expect(draw(cross).split('\n')[6]).toBe('                    |  c  +-------+-------------->+  d  |');
    cross.arrows[1] = { from: 'c', to: 'd', label: 'x', via: [[26, 5], [34, 5], [34, 7], [53, 7], [53, 6]], labelAt: [40, 3] };
    expect(() => draw(cross)).toThrow('runs over another part of the drawing');
  });

  it.each([
    ['three lines in a box', (s: any) => { s.boxes.a.lines = ['a', 'b', 'c']; }, 'the facts go into the table'],
    ['a text wider than its box', (s: any) => { s.boxes.a.lines = ['a very long name indeed']; }, 'is wider than its box "a" (w 16): it needs 27'],
    ['a text that touches the wall', (s: any) => { s.boxes.a.lines = ['x'.repeat(13)]; }, 'it needs 17'],
    ['two arrows on one line', (s: any) => { s.arrows.push({ from: 'b', to: 'a', label: 'orders', side: 'below' }); }, 'runs over another part of the drawing'],
    ['a via that ends in the air', (s: any) => { s.arrows[0].via = [[15, 2], [38, 2]]; s.arrows[0].labelAt = [20, 0]; }, 'must be on the border of box "b"'],
    ['a via that starts at a corner', (s: any) => { s.arrows[0].via = [[15, 1], [40, 1]]; s.arrows[0].labelAt = [20, 0]; }, 'not at a corner'],
    ['a box past column 80', (s: any) => { s.boxes.b.x = 65; }, 'passes column 80: it ends at column 81'],
    ['two boxes that overlap', (s: any) => { s.boxes.b.x = 15; }, 'touch or overlap'],
    ['an arrow without a label', (s: any) => { delete s.arrows[0].label; }, 'the label of arrow 1 (a -> b) is missing'],
    ...['[1]', '1.', '[4]-[8]', '4 - 8', '...'].map((label) => [`the label ${label}`, (s: any) => { s.arrows[0].label = label; }, `the label "${label}" is only a number`] as const),
    ['a label that does not fit', (s: any) => { s.arrows[0].label = 'a label that is much too long'; }, 'needs 29 columns, and there are 24'],
    ['a label over a box', (s: any) => { s.boxes.a.y = 5; s.boxes.b.y = 5; s.boxes.c = { x: 18, y: 3, lines: ['c'], w: 20 }; s.arrows[0].at = 6; }, 'the label of arrow 1 (a -> b) ("GET /orders") is inside the box "c"'],
    ['a line through another box', (s: any) => { s.boxes.b.x = 60; s.boxes.c = { x: 24, y: 1, lines: ['cache', '[service]'], w: 20 }; }, 'arrow 1 (a -> b) runs through the box "c"'],
    ['a line along the wall of another box', (s: any) => { s.boxes.b.x = 60; s.boxes.c = { x: 24, y: 2, lines: ['cache'], w: 20 }; s.arrows[0].at = 2; }, 'runs through the box "c"'],
    ['a via line back through its own box', (s: any) => { s.boxes.a.y = 5; s.boxes.b.y = 11; s.arrows[0].via = [[15, 6], [20, 6], [20, 1], [3, 1], [3, 12], [40, 12]]; s.arrows[0].labelAt = [22, 3]; }, 'runs through the box "a"'],
    ['a via line past column 80', (s: any) => { s.boxes.b.y = 9; s.arrows[0].via = [[15, 2], [85, 2], [85, 10], [55, 10]]; s.arrows[0].labelAt = [20, 0]; }, 'passes column 80'],
    ['a via line that would fill the memory', (s: any) => { s.arrows[0].via = [[15, 2], [1e15, 2], [1e15, 3], [55, 3]]; s.arrows[0].labelAt = [20, 0]; }, 'passes column 80'],
    ['a via line far below', (s: any) => { s.arrows[0].via = [[4, 4], [4, 1e15], [44, 1e15], [44, 4]]; s.arrows[0].labelAt = [20, 0]; }, 'more than 200 rows'],
    ['a text in the empty part of a box', (s: any) => { s.boxes.a.w = 30; s.boxes.b.x = 60; s.texts = [{ x: 3, y: 2, text: 'fact' }]; }, 'text 1 ("fact") is inside the box "a"'],
    ['a text over half of a wide character', (s: any) => { s.texts = [{ x: 0, y: 6, text: '訂單' }, { x: 3, y: 6, text: 'a' }]; }, 'text 2 ("a") runs over another part of the drawing at column 3'],
    ['two boxes side by side that touch', (s: any) => { s.boxes.b.x = 16; }, 'the boxes "a" and "b" touch or overlap'],
    ['a text that ends one column too far', (s: any) => { s.texts = [{ x: 75, y: 6, text: 'abcdef' }]; }, 'text 1 ("abcdef") passes column 80'],
    ['a label with a line break', (s: any) => { s.arrows[0].label = 'a\nb'; }, 'holds a line break or a tab'],
    ['more lines than free rows', (s: any) => { s.boxes.b = { x: 0, y: 8, lines: ['b'], w: 16 }; s.arrows[0].label = ['a', 'b', 'c', 'd']; }, 'the label has 4 lines, and there are 3 free rows'],
    ['a wrong side of a line down', (s: any) => { s.boxes.b = { x: 0, y: 12, lines: ['b'], w: 16 }; s.arrows[0].side = 'below'; }, 'side is "right" or "left"'],
    ['a label that begins left of the page', (s: any) => { s.boxes.b = { x: 0, y: 12, lines: ['b'], w: 16 }; Object.assign(s.arrows[0], { at: 3, side: 'left', label: 'orders' }); }, '("orders") has no room: it would start at column -4'],
    ['a box that is not described', (s: any) => { s.boxes.a = 'web'; }, 'box "a" is not described'],
    ['a width that is not whole', (s: any) => { s.boxes.a.w = 16.5; }, 'the width of box "a" is not a whole number'],
    ['a via that is no list of points', (s: any) => { s.arrows[0].via = [[15, 2], 40]; }, 'via needs at least two points'],
    ['a text without a place', (s: any) => { s.texts = [{ text: 'a' }]; }, 'text 1 needs x and y'],
    ['texts that are no list', (s: any) => { s.texts = { x: 1 }; }, 'texts needs a list'],
    ['a box name that every object has', (s: any) => { s.arrows[0].to = 'constructor'; }, 'there is no box "constructor"'],
    ['an unknown box', (s: any) => { s.arrows[0].to = 'z'; }, 'there is no box "z"'],
    ['an arrow to itself', (s: any) => { s.arrows[0].to = 'a'; }, 'starts and ends at the same box'],
    ['no shared row or column', (s: any) => { s.boxes.b.y = 9; }, 'share no row and no column'],
    ['a row outside the boxes', (s: any) => { s.arrows[0].at = 9; }, '`at` must be a row from 2 to 3'],
    ['boxes too close for a head', (s: any) => { s.boxes.b.x = 17; s.arrows[0].label = 'x'; }, 'has no room'],
    ['no arrow at all', (s: any) => { s.arrows = []; }, 'needs at least one arrow'],
    ['one box', (s: any) => { delete s.boxes.b; }, 'at least two boxes'],
    ['a Unicode arrow', (s: any) => { s.arrows[0].label = 'a → b'; }, 'Unicode arrow'],
    ['a wrong side', (s: any) => { s.arrows[0].side = 'left'; }, 'side is "above" or "below"'],
    ['a via that starts in the air', (s: any) => { s.arrows[0].via = [[20, 2], [40, 2]]; s.arrows[0].labelAt = [20, 0]; }, 'must be on the border of box "a"'],
    ['a via that is not straight', (s: any) => { s.arrows[0].via = [[15, 2], [40, 3]]; s.arrows[0].labelAt = [20, 0]; }, 'is not one straight line'],
    ['a via without labelAt', (s: any) => { s.arrows[0].via = [[15, 2], [40, 2]]; }, 'needs labelAt'],
    ['a negative place', (s: any) => { s.boxes.a.x = -1; }, 'needs x and y, whole numbers from 0'],
  ])('refuses %s', (_, change, message) => {
    const spec = two();
    change(spec);
    expect(() => draw(spec)).toThrow(message);
  });
});

describe('note-graph.mjs, the head of an arrow', () => {
  // web -> db passes just left of the box "low", so the head of low's own arrow would cut the line.
  const boxesOf = { web: { x: 0, y: 0, lines: ['web'], w: 9 }, db: { x: 0, y: 12, lines: ['db'], w: 9 }, low: { x: 12, y: 6, lines: ['low'], w: 9 }, far: { x: 40, y: 6, lines: ['far'], w: 9 } };
  const line = { from: 'web', to: 'db', label: 'rows', via: [[8, 1], [11, 1], [11, 13], [8, 13]], labelAt: [13, 3] };
  const cut = { from: 'far', to: 'low', label: 'job', via: [[44, 6], [44, 4], [10, 4], [10, 7], [12, 7]], labelAt: [25, 3] };
  it.each([['the line first', [line, cut]], ['the arrow first', [cut, line]]])('never cuts another line, %s', (_, arrows) => {
    expect(() => draw({ type: 'graph', boxes: boxesOf, arrows })).toThrow('runs over another part of the drawing at column 11, row 7');
  });

  it('a via point in the middle of a straight line draws no corner', () => {
    const spec = { type: 'graph', boxes: { a: { x: 0, y: 0, lines: ['a'], w: 9 }, b: { x: 30, y: 0, lines: ['b'], w: 9 } }, arrows: [{ from: 'a', to: 'b', label: 'x', via: [[8, 1], [20, 1], [30, 1]], labelAt: [15, 0] }] };
    expect(draw(spec).split('\n')[2]).toBe('|   a   +-------------------->+   b   |');
  });
});

describe('note-graph.mjs, a sequence and a layout', () => {
  it('draws calls, replies and notes between the lifelines', () => {
    const out = draw({ type: 'sequence', actors: ['Web', 'API'], columns: [5, 40], steps: [
      { from: 'Web', to: 'API', label: '1. POST /login', body: ['name'] }, { at: 'API', notes: ['a. finds the user'] }, { from: 'API', to: 'Web', label: '2. 200' },
    ] }).split('\n');
    expect(out).toEqual([
      '```', '    Web                                API', '    ===                                ===', '     |                                  |',
      '     | 1. POST /login                   |', '     +--------------------------------->|', '     | name                             |', '     |                                  |',
      '     |                                  | a. finds the user', '     |                                  |', '     | 2. 200                           |',
      '     |<---------------------------------+', '     |                                  |', '```',
    ]);
  });

  it('wraps a long text inside its room and keeps each lifeline', () => {
    const out = draw({ type: 'sequence', actors: ['A', 'B', 'C'], steps: [
      { from: 'A', to: 'B', label: '1. a label that is longer than the room between two lifelines', body: ['x'] },
      { at: 'B', notes: ['a note at the middle lifeline that must not cross the third one'] },
    ] }).split('\n').slice(4, -1);
    for (const l of out) { expect(columns(l)).toBeLessThanOrEqual(80); expect([l[40], l[68]].every((c) => c === '|')).toBe(true); }
  });

  it.each([
    ['four lifelines', { actors: ['a', 'b', 'c', 'd'], steps: [{ from: 'a', to: 'b', label: 'x' }] }, 'two or three lifelines, not 4'],
    ['a call across a lifeline', { actors: ['a', 'b', 'c'], steps: [{ from: 'a', to: 'c', label: 'x' }] }, 'crosses the lifeline "b"'],
    ['a call to itself', { actors: ['a', 'b'], steps: [{ from: 'a', to: 'a', label: 'x' }] }, 'to itself'],
    ['notes at an unknown actor', { actors: ['a', 'b'], steps: [{ at: 'z', notes: ['x'] }] }, 'step 1: there is no actor "z"'],
    ['an unknown actor', { actors: ['a', 'b'], steps: [{ from: 'a', to: 'z', label: 'x' }] }, 'no actor "z"'],
    ['no label', { actors: ['a', 'b'], steps: [{ from: 'a', to: 'b' }] }, 'is missing or empty'],
    ['a label that is only a number', { actors: ['a', 'b'], steps: [{ from: 'a', to: 'b', label: '1.' }] }, 'step 1: the label "1." is only a number'],
    ['a word that does not fit', { actors: ['a', 'b'], columns: [5, 20], steps: [{ from: 'a', to: 'b', label: 'averyveryverylongword' }] }, 'does not fit into'],
    ['two equal names', { actors: ['a', 'a'], steps: [{ from: 'a', to: 'a', label: 'x' }] }, 'the same name'],
    ['names that touch', { actors: ['a very long name', 'another long name'], columns: [10, 24], steps: [{ at: 'a very long name', notes: ['x'] }] }, 'touch'],
    ['no steps', { actors: ['a', 'b'], steps: [] }, 'needs steps'],
    ['lifelines that are too close', { actors: ['a', 'b'], columns: [10, 21], steps: [{ at: 'a', notes: ['x'] }] }, 'at least 12 apart'],
    ['a name that begins left of the page', { actors: ['a long name', 'b'], columns: [3, 40], steps: [{ at: 'b', notes: ['x'] }] }, 'the name "a long name" does not fit left of column 3'],
  ])('a sequence refuses %s', (_, spec, message) => {
    expect(() => draw({ type: 'sequence', ...spec })).toThrow(message);
  });

  it('a layout opens up the part that `under` names', () => {
    expect(draw({ type: 'layout', blocks: [{ rows: [['aa', 'bb'], ['1', '2']], widths: [4, 6] }, { under: 1, title: 'bb', rows: [['c'], ['3']], caption: 'one digit' }] })).toBe([
      '```layout', ' ┌────┬──────┐', ' │ aa │  bb  │', ' ├────┼──────┤', ' │ 1  │  2   │', ' └────┴───┬──┘', '          │', '          v', '        bb', '        ┌───┐', '        │ c │', '        ├───┤', '        │ 3 │', '        └───┘', '        one digit', '```',
    ].join('\n'));
  });

  it('an opened block stands under its arrow, and never passes column 80', () => {
    const wide = (under: number, widths: number[]) => draw({ type: 'layout', blocks: [{ rows: [['a', 'b', 'c'], ['1', '2', '3']], widths: [30, 30, 15] }, { under, rows: [widths.map(() => 'x'), widths.map(() => 'y')], widths }] }).split('\n');
    for (const under of [0, 1, 2]) {
      for (const widths of [[3], [20], [30, 30], [77]]) {
        const out = wide(under, widths);
        const arrow = out.findIndex((l: string) => /^ *v$/.test(l));
        const wall = out[arrow + 1];
        expect(wall.indexOf('┌'), `${under} ${widths}`).toBeGreaterThanOrEqual(1);
        expect(wall.indexOf('┌')).toBeLessThanOrEqual(out[arrow].indexOf('v'));
        expect(wall.length).toBeGreaterThan(out[arrow].indexOf('v'));
        expect(Math.max(...out.map(columns))).toBeLessThanOrEqual(80);
      }
    }
  });

  it('a long title of a moved block begins further left', () => {
    const out = draw({ type: 'layout', blocks: [{ rows: [['a', 'b'], ['1', '2']], widths: [60, 15] }, { under: 1, title: 'The counter of the day', rows: [['c'], ['3']] }] }).split('\n');
    expect(out[8]).toBe(`${' '.repeat(58)}The counter of the day`);
    expect(columns(out[8])).toBe(80);
  });

  it('a mark at the start of a text is left out, any other one stays on its letter', () => {
    const text = (t: string) => draw({ type: 'graph', boxes: { a: { x: 0, y: 2, lines: ['a'], w: 9 }, b: { x: 30, y: 2, lines: ['b'], w: 9 } }, arrows: [{ from: 'a', to: 'b', label: 'x' }], texts: [{ x: 0, y: 0, text: t }] }).split('\n')[1];
    expect(draw({ type: 'layout', blocks: [{ rows: [['e\u0301'], ['1']] }] })).toContain('│ e\u0301 │');
    expect(draw({ type: 'graph', boxes: { a: { x: 0, y: 0, lines: ['a'], w: 9 }, b: { x: 30, y: 0, lines: ['b'], w: 9 } }, arrows: [{ from: 'a', to: 'b', label: 'x' }].map((x) => ({ ...x, side: 'below' })), texts: [{ x: 5, y: 9, text: '\u0301x' }] }).split('\n').at(-2)).toBe('     x');
    expect([text('\u0301x'), text('e\u0301x'), text('字\u0301x')]).toEqual(['x', 'e\u0301x', '字\u0301x']);
  });

  it('opens up a part of a block that was moved itself', () => {
    const out = draw({ type: 'layout', blocks: [{ rows: [['a', 'b'], ['1', '2']], widths: [30, 10] }, { under: 1, rows: [['c', 'd'], ['3', '4']], widths: [3, 3] }, { under: 1, rows: [['e'], ['5']], widths: [3] }] }).split('\n');
    const at = out.map((l: string) => l.search(/v$/)).filter((c: number) => c > 0);
    expect(at).toEqual([38, 40]);
  });

  it('keeps the walls in line around Chinese text', () => {
    const out = draw({ type: 'layout', blocks: [{ rows: [['名稱', 'id'], ['訂單', '42']] }] }).split('\n').slice(1, -1);
    expect(new Set(out.map(columns)).size).toBe(1);
  });

  it.each([
    ['one row only', [{ rows: [['a']] }], 'at least two rows'],
    ['rows of another length', [{ rows: [['a', 'b'], ['1']] }], 'each row needs 2 texts'],
    ['a part without a name', [{ rows: [['a', ' '], ['1', '2']] }], 'part 2 has no name'],
    ['a value wider than its cell', [{ rows: [['a'], ['12345']], widths: [3] }], 'is wider than its cell (3 columns)'],
    ['under without a block above', [{ under: 0, rows: [['a'], ['1']] }], 'the first block cannot open up a part'],
    ['under a part that is not there', [{ rows: [['a'], ['1']] }, { under: 1, rows: [['b'], ['2']] }], 'under must be the number of a part'],
    ['a line past column 80', [{ rows: [['a', 'b'], ['1', '2']], widths: [40, 37] }], 'block 1 is 81 columns wide, and 80 is the limit'],
    ['a width that would fill the memory', [{ rows: [['a'], ['1']], widths: [1e10] }], '80 is the limit'],
    ['rows that are no lists', [{ rows: [null, null] }], 'at least two rows'],
    ['a row that is no list', [{ rows: [['a'], null] }], 'each row needs 1 texts'],
    ['a block that is nothing', [null], 'at least two rows'],
    ['no block', [], 'a layout needs blocks'],
    ['too few widths', [{ rows: [['a', 'b'], ['1', '2']], widths: [4] }], 'widths needs one whole number per part'],
    ['a title past column 80', [{ title: 'x'.repeat(80), rows: [['a'], ['1']] }], '80 is the limit'],
    ['a caption between a part and its inside', [{ rows: [['a'], ['1']], caption: 'x' }, { under: 0, rows: [['b'], ['2']] }], 'has a title, not a caption'],
  ])('a layout refuses %s', (_, blocks, message) => {
    expect(() => draw({ type: 'layout', blocks })).toThrow(message);
  });

  it('a layout may fill all 80 columns', () => {
    expect(draw({ type: 'layout', blocks: [{ rows: [['a', 'b'], ['1', '2']], widths: [40, 36] }] }).split('\n').map(columns)).toContain(80);
  });

  it('refuses another type', () => {
    for (const spec of [{ type: 'pie' }, { type: 'toString' }, null, 7]) expect(() => draw(spec)).toThrow('type must be one of: graph, sequence, layout');
  });
});

describe('note-graph.mjs as a command', () => {
  it('prints each example, draws it, and the drawing passes the check', () => {
    for (const kind of Object.keys(EXAMPLES)) {
      const example = tool('note-graph.mjs', ['--example', kind]);
      expect([kind, example.status]).toEqual([kind, 0]);
      const drawn = tool('note-graph.mjs', ['-'], example.stdout);
      expect([kind, drawn.status, drawn.stderr]).toEqual([kind, 0, '']);
      expect(drawn.stdout.trimEnd()).toBe(draw(EXAMPLES[kind]));
      expect(findings(`---\ntitle: T\ndescription: D\nkeywords: [a]\ndate: 2027-01-01\n---\n\n# T\n\n## A\n\n${drawn.stdout}`)).toEqual([]);
    }
  });

  it('exit 1 names the broken rule, exit 2 is a wrong use', () => {
    const bad = tool('note-graph.mjs', ['-'], JSON.stringify({ type: 'graph', boxes: {} }));
    expect([bad.status, bad.stdout, bad.stderr.trim()]).toEqual([1, '', 'not drawn: a graph needs at least two boxes']);
    for (const args of [[], ['--example', 'x'], ['a', 'b'], ['--help'], [path.join(os.tmpdir(), 'no-such-file.json')]]) expect([args, tool('note-graph.mjs', args).status]).toEqual([args, 2]);
    expect(tool('note-graph.mjs', ['-'], '{').stderr).toContain('cannot read the description');
  });
});

const HEAD = '---\ntitle: "T"\ndescription: "D"\nkeywords: [a]\ndate: 2027-01-01\n---\n\n# T\n';
/** Nearly every small note here has no Takeaway: a test of its own checks that warning. */
const findings = (text: string) => check(text).filter((f: any) => f.rule !== 'no takeaway');
const found = (text: string) => findings(text).map((f: any) => `${f.level[0]}${f.line} ${f.rule}`);
const body = (text: string) => findings(`${HEAD}\n${text}`).map((f: any) => `${f.level[0]}${f.line - 9} ${f.rule}`);

describe('note-check.mjs', () => {
  it('passes a good note', () => {
    const good = `${HEAD}
## Takeaway: Question

- **Question:** Why does the container stop at once?
- **Finding:** Another program, e.g. a local server, already uses port 5432.
- **Wrong belief:** The image is broken.

Proof: tested. [The fix](#the-fix-that-worked).

## The fix that worked

1. Stop the server.
2. Start the container.

### Names in the diagram

| Name | Explanation |
|---|---|
| port | \`a \\| b\` |

### How the two servers meet

${draw(EXAMPLES.graph)}

\`\`\`bash
docker run postgres
\`\`\`

See [the other note](https://noesisbrain.com/notes/1) and [a file](https://example.com/x.md).
`;
    expect(found(good)).toEqual([]);
  });

  it('the head of a note', () => {
    expect(found('# T\n')).toEqual(['E1 frontmatter']);
    expect(found('---\ntitle: ""\n---\n\n# T\n')).toEqual(['E1 frontmatter', 'E1 frontmatter', 'W1 frontmatter', 'W1 frontmatter']);
    expect(found(HEAD.replace('2027-01-01', '1 Jan'))).toEqual(['W1 frontmatter']);
    expect(found(HEAD.replace('# T\n', 'text\n'))).toEqual(['E1 headings']);
    const about = (yaml: string) => found(HEAD.replace('description: "D"', yaml));
    for (const ok of ['description: D', "description: 'D'", 'description: >\n  D goes on\n  here', 'description:\n  D stands here', 'description: |-\n  D']) expect([ok, about(ok)]).toEqual([ok, []]);
    for (const bad of ['description:', 'description: ""', 'description: >', 'description:\nother: x']) expect([bad, about(bad)]).toEqual([bad, ['E1 frontmatter']]);
  });

  it('one title: the frontmatter and the heading say the same', () => {
    expect(found(HEAD.replace('# T\n', '# Another\n'))).toEqual(['W8 headings']);
    const title = (yaml: string, heading: string) => found(HEAD.replace('title: "T"', `title: ${yaml}`).replace('# T\n', `# ${heading}\n`));
    expect(title('"The \\"new\\" way"', 'The "new" way')).toEqual([]);
    expect(title("'It''s done'", "It's done")).toEqual([]);
    expect(title('Use npx', 'Use `npx`')).toEqual([]);
    expect(title('C#', 'C#')).toEqual([]);
    expect(title('C', 'C #')).toEqual([]);
  });

  it('warns when a note with sections has no Takeaway', () => {
    const rules = (text: string) => check(`${HEAD}\n${text}`).map((f: any) => `${f.level[0]}${f.line} ${f.rule}`);
    expect(rules('## A')).toEqual(['W1 no takeaway']);
    expect(rules('Text.')).toEqual([]);
    expect(rules('## Takeaway: Study\n\n- **Main point:** a\n\n## A')).toEqual([]);  });

  it('headings', () => {
    expect(body('# Another title')).toEqual(['E1 headings']);
    expect(body('### Too deep')).toEqual(['E1 headings']);
    expect(body('## Fine\n\n#### Too deep')).toEqual(['E3 headings']);
    expect(body('## Ready 🚀')).toEqual(['E1 headings']);
    for (const ok of ['## 3 steps, © and #1', '## Browser ↔ server ™', '## Done ✔ or not ✖']) expect([ok, body(ok)]).toEqual([ok, []]);
    for (const emoji of ['✅', '⚠️', '1️⃣', '🇹🇼', '⭐']) expect([emoji, body(`## A ${emoji}`)]).toEqual([emoji, ['E1 headings']]);
    expect(body('<!--\n# Old title\n\n[x](#nowhere)\n#### Old part\n-->\n\n## A')).toEqual([]);
    expect(body('<!-- one line -->\n# Second')).toEqual(['E2 headings']);
    expect(body('<!-- never closed\n# Second')).toEqual([]);
    expect(body('## A ##\n\n[x](#a)\n\n## C#\n\n[y](#c)')).toEqual([]);
    expect(body('## Related Codebases')).toEqual(['E1 relations']);
    expect(body('## Related Note')).toEqual(['E1 relations']);
    expect(body('## Relatedness')).toEqual([]);
    expect(body('## Related Notes')).toEqual(['E1 relations']);
    expect(body('## A\n## B\n## C\n## D')).toEqual(['W-8 contents']);
    expect(body('## Table of Contents\n\n- [A](#a)\n- [B](#b)\n\n## A\n## B\n## C\n## D')).toEqual([]);
  });

  it('links', () => {
    expect(body('## A `b` & *c*\n\n[x](#a-b--c) [y](#nothing)')).toEqual(['E3 links']);
    expect(body('## Same\n\n## Same\n\n[x](#same) [y](#same-1) [z](#same-2)')).toEqual(['E5 links']);
    expect(body('## 為什麼？\n\n[x](#為什麼) [y](#%E7%82%BA%E4%BB%80%E9%BA%BC)')).toEqual([]);
    expect(body("## The type `List<T>`\n\n### The `__init__` method\n\n### When to use `<details>`\n\n### The _fast_ __way__ of snake_case\n\n### R&amp;D &#60;1&#62;\n\n### The foo_bar_ way\n\n### The area in m²\n\n[a](#the-type-listt) [b](#the-__init__-method) [c](#when-to-use-details) [d](#the-fast-way-of-snake_case) [e](#rd-1) [f](#the-foo_bar_-way) [g](#the-area-in-m)")).toEqual([]);
    expect(body('## A\n\n[x](<other file.md>) [y](#a "title") [z]( #b )')).toEqual(['E3 links', 'E3 links']);
    expect(body('## A\n\n[x]() [y](#b')).toEqual([]);
    expect(body('[x](other-note.md) [y](folder/other.md#part)')).toEqual(['E1 links', 'E1 links']);
    expect(body('`[x](other.md)`\n\n```text\n[x](#nothing)\n```\n\n<details><summary id="logs">Logs</summary></details>\n\n[z](#logs)')).toEqual([]);
  });

  it('fenced blocks', () => {
    expect(body('## A\n\n```text\nopen')).toEqual(['E3 fence']);
    expect(body(`## A\n\n\`\`\`\n${'x'.repeat(81)}\n\`\`\``)).toEqual(['E4 width']);
    expect(body(`## A\n\n\`\`\`text\n${'字'.repeat(41)}\n\`\`\``)).toEqual(['E4 width']);
    expect(body(`## A\n\n\`\`\`text\n${'字'.repeat(40)}\n\`\`\``)).toEqual([]);
    expect(body(`## A\n\n\`\`\`bash\n${'x'.repeat(81)}\n\`\`\``)).toEqual(['W4 width']);
    expect(body('## A\n\n````markdown\n```text\n# not a heading\n```\n````')).toEqual([]);
    expect(body('## A\n\n```\n[a] --> [b] → c\n```')).toEqual(['E4 diagram']);
    expect(body('## A\n\n```bash\necho "a → b"\n```')).toEqual([]);
    expect(body(`## A\n\n\`\`\`text\n${'\t'.repeat(20)}x\n\`\`\``)).toEqual(['E4 width']);
    // A line of backticks further right than the limit is part of the code.
    const nested = (pad: string) => `## A\n\n\`\`\`python\ndef f():\n${pad}\`\`\`\n${pad}f()\n${pad}\`\`\`\n\`\`\`\n\n## Next\n\n[x](#next)`;
    for (const pad of ['    ', '\t', '       ']) expect([pad, body(nested(pad))]).toEqual([pad, []]);
    expect(body('## A\n\n```bash\n    ```\n```\n\n## Next\n\n[x](#next)')).toEqual([]);
    expect(body('## A\n\n```bash\n\t```\n```\n\n## Next\n\n[x](#next)')).toEqual([]);
    // A tab after the mark: the text of the item begins at column 4. Two spaces and a tab are 4 columns too.
    const tabbed = (item: string, open: string, close: string) => body(`## A\n\n${item}\n\n${open}\`\`\`text\n${open}x\n${close}\`\`\`\n\n## Next\n\n[x](#next)`);
    for (const [item, open, close] of [['-\ta', '\t', '\t  '], ['-\ta', '\t', '       '], ['-\ta', '\t  ', '\t'], ['1.\ta', '\t', '\t   '], ['- a', '  ', '  \t'], ['- a\n\t- b', '\t  ', '\t     '], ['- a\n  -\tb', '    ', '       '], ['- a\n\t-\tb', '\t\t', '\t\t   ']]) {
      expect([item, open, close, tabbed(item, open, close)]).toEqual([item, open, close, []]);
      expect([item, open, close, read(`${item}\n\n${open}\`\`\`\n${open}x\n${close}\`\`\``).fences.map((f: any) => f.body)]).toEqual([item, open, close, [['x']]]);
    }
    expect(read('-\ta\n\n\t```\n\tx\n\t\t```\n\t```').fences.map((f: any) => f.body)).toEqual([['x', '\t```']]);
    // Too far left: the item ends, and the line that should close the block opens a new one.
    expect(tabbed('- a', '  ', '')).toEqual(['E7 fence']);
    expect(tabbed('1. a', '   ', '  ')).toEqual(['E7 fence']);
    expect(body('## A\n\n- a\n\n  ```text\n  x\ntext\n\n## Next\n\n[x](#next)')).toEqual([]);
    expect(body('## A\n\n- a\n- b\n\n  ```text\n  x\n  ```\ntext\n\n- c\n- d')).toEqual(['E11 own heading']);
    // Text of the outer item ends the inner one.
    expect(read('- a\n  - b\n\n  text\n\n  ```\n      ```\n  ```').fences.map((f: any) => f.body)).toEqual([['    ```']]);
    expect(read('- a\n  - b\n\n  text\n\n    ```\n    x\n       ```\n    ```').fences.map((f: any) => f.body)).toEqual([['x', '   ```']]);
    expect(tabbed('- a\n  - b\n  text', '    ', '       ')).toEqual([]);
    // The text of "10." begins one column further right than the text of "9.": this block stands beside the list.
    expect(body('## A\n\n9. a\n10. b\n\n   ```text\n   x\n    ```\n   ```\n\n## Next\n\n[x](#next)')).toEqual([]);
    expect(read('9. a\n10. b\n\n   ```\n   x\n    ```\n   ```').fences.map((f: any) => f.body)).toEqual([['x', ' ```']]);
    expect(read('1. a\n\n  text beside it\n\n1. b').lists.map((l: any) => l.items.length)).toEqual([1, 1]);
    expect(read('1. a\n  text of it\n2. b').lists.map((l: any) => l.items.length)).toEqual([2]);
    expect(read('10. a\n  ```\n  x\n  ```\n11. b').lists.map((l: any) => [l.first, l.items.length])).toEqual([[10, 1], [11, 1]]);
    expect(body('## A\n\n```text\nx\n   ```\n\n## Next\n\n[x](#next)')).toEqual([]);
    expect(body('## A\n\n    ```\n    x\n\n## Next\n\n[x](#next)')).toEqual([]);
    // In a list, the limit counts from the text of the item.
    for (const [item, inner, limit] of [['1. a', 3, 6], ['- a', 2, 5], ['- a\n  - b', 4, 7], ['10. a', 4, 7]] as const) {
      const block = (close: number) => `## A\n\n${item}\n\n${' '.repeat(inner)}\`\`\`text\n${' '.repeat(inner)}x\n${' '.repeat(close)}\`\`\`\n\n## Next\n\n[x](#next)`;
      expect([item, body(block(limit)), body(block(limit + 1))]).toEqual([item, [], []]);
      expect([item, read(block(limit)).fences.map((f: any) => f.body)]).toEqual([item, [['x']]]);
      expect([item, read(block(limit + 1)).fences.map((f: any) => f.body)]).toEqual([item, [['x', `${' '.repeat(limit + 1 - inner)}\`\`\``, '']]]);
    }
    // Backticks with a word after them do not close a block.
    expect(body('## A\n\n```text\n```json\n```\n\n## B\n\n[x](#b)')).toEqual([]);
    expect(body('## A\n\n~~~text\n# no heading\n```\n~~~\n\n## B')).toEqual([]);
    expect(body('## A\n\n~~~ `x`\n# no heading\n~~~')).toEqual([]);
    expect(body('## A\n\n``` not a `fence`\n### B')).toEqual([]);
    expect(body('## A\n\n````text\n```\n## B\n````')).toEqual([]);
  });

  it('boxes', () => {
    const box = (...lines: string[]) => ['```', '+--------+', ...lines.map((l) => `| ${l.padEnd(6)} |`), '+--------+', '```'].join('\n');
    expect(body(`## A\n\n${box('api', '[svc]')}`)).toEqual([]);
    expect(body(`## A\n\n${box('api')}`)).toEqual(['W4 diagram']);
    expect(body(`## A\n\n${box('one', 'two', 'three')}`)).toEqual(['E4 diagram']);
    expect(body('## A\n\n```\n┌─────┐    ┌─────┐\n│ one │ -> │ x   │\n│ two │    │ [y] │\n│ 3rd │    └─────┘\n└─────┘\n```')).toEqual(['E4 diagram']);
    expect(body('## A\n\n```layout\n┌───┬───┐\n│ a │ b │\n├───┼───┤\n│ 1 │ 2 │\n│ 3 │ 4 │\n└───┴───┘\n```')).toEqual([]);
    expect(body(`## A\n\n${draw({ type: 'layout', blocks: [{ rows: [['name'], ['Ann'], ['Bo'], ['Cy']] }] })}`)).toEqual([]);
    expect(boxes(['+---+', '| a |', '+---+---+', '| b |', '+---+']).map((b: any) => b.texts)).toEqual([['a'], ['b']]);
  });

  it('copied output is no drawing', () => {
    const block = (lang: string, ...lines: string[]) => `## A\n\n- a\n- b\n\n\`\`\`${lang}\n${lines.join('\n')}\n\`\`\``;
    const mysql = ['+----+-------+', '| id | name  |', '+----+-------+', '|  1 | Ann   |', '|  2 | Bo    |', '|  3 | Cy    |', '+----+-------+', '3 rows in set'];
    expect(body(block('text', ...mysql))).toEqual([]);
    expect(body(block('', '+------+', '| name |', '+------+', '| Ann  |', '| Bo   |', '| Cy   |', '+------+'))).toEqual([]);
    expect(body(block('text', ' id | name', '----+------', '  1 | Ann'))).toEqual([]);
    expect(body(block('text', 'error[E0308]: mismatched types', '  --> src/main.rs:4:5'))).toEqual([]);
    expect(body(block('text', '┌────┬──────┐', '│ id │ name │', '├────┼──────┤', '│  1 │ Ann  │', '│  2 │ Bo   │', '│  3 │ Cy   │', '└────┴──────┘'))).toEqual([]);
    for (const lang of ['console', 'log', 'bash']) expect([lang, body(block(lang, '+------+', '| a    |', '| b    |', '| c    |', '+------+'))]).toEqual([lang, []]);
    // Boxes that share a wall are drawn, and so is a stack of boxes that ends like a table.
    const three = ['| one | 1st |', '| two | 2nd |', '| 3rd | 3rd |'];
    expect(body(`## A\n\n\`\`\`text\n${['+-----+-----+', ...three, '+-----+-----+'].join('\n')}\n\`\`\``)).toEqual(['E4 diagram', 'E4 diagram']);
    expect(body(`## A\n\n\`\`\`text\n${['+---+', '| a |', '| b |', '| c |', '+---+', '| d |', '+---+', '| e |', '+---+'].join('\n')}\n\`\`\``)).toEqual(['E4 diagram', 'W8 diagram', 'W10 diagram']);
    // A drawing next to the output is still seen.
    expect(body(block('text', ...mysql, '[web] --> [db]'))).toEqual(['E6 own heading']);
    expect(body(block('text', '+-----+', '| one |', '| two |', '+-----+', '| 3rd |', '+-----+'))).toEqual(['E6 own heading', 'W7 diagram', 'W10 diagram']);
    expect(body(block('mermaid', 'graph LR'))).toEqual(['E6 own heading']);
    for (const arrow of ['web --> db', 'db <---- web', '+--> db', 'src', '└── a.ts'].filter((l) => l !== 'src')) expect([arrow, body(block('', arrow))]).toEqual([arrow, ['E6 own heading']]);
  });

  it('tables', () => {
    const table = (n: number, cell = 'x') => [Array(n).fill('h'), Array(n).fill('---'), Array(n).fill(cell)].map((r) => `| ${r.join(' | ')} |`).join('\n');
    expect(body(`## A\n\n${table(6)}`)).toEqual([]);
    expect(body(`## A\n\n${table(7)}`)).toEqual(['E3 table']);
    expect(body(`## A\n\n${table(3, '{"a": 1}')}`)).toEqual(['E5 table']);
    expect(body(`## A\n\n${table(3, '`<a href="x">b</a>`')}`)).toEqual(['E5 table']);
    expect(body(`## A\n\n${table(3, '[{"a": 1}]')}`)).toEqual(['E5 table']);
    expect(body(`## A\n\n${table(3, '<item id="1">b</item>')}`)).toEqual(['E5 table']);
    for (const html of ['<kbd>Ctrl</kbd>', '<strong>x</strong> y', '<ul><li>x</li></ul>', '<a href="https://x.y">z</a>', 'a < b </c>', '`[1, 2]`']) expect([html, body(`## A\n\n${table(3, html)}`)]).toEqual([html, []]);
    expect(body(`## A\n\n${table(2, '{"a": 1}')}`)).toEqual(['W5 table']);
    expect(body('## A\n\n| `a \\| b` | b | c | d | e | f \\| g |\n|---|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 | 6 |')).toEqual([]);
    // The page divides a cell at a bar inside backticks too, and drops what is too much.
    expect(body('## A\n\n| a | b |\n|---|---|\n| `x | y` | z |')).toEqual(['E5 table']);
    expect(body('## A\n\n| a | b |\n|---|---|\n| 1 | 2 | |')).toEqual([]);
    const open = (n: number) => `${Array(n).fill('h').join(' | ')}\n${Array(n).fill('---').join('|')}\n${Array(n).fill('x').join(' | ')}`;
    expect(body(`## A\n\n${open(7)}`)).toEqual(['E3 table']);
    expect(body(`## A\n\n${open(6)}\n\n- a\n- b`)).toEqual(['E7 own heading']);
    expect(body('## A\n\n| a |\n---\n\n- a\n- b')).toEqual([]);
    expect(body('## A\n\nyes | no\n--- | --- | ---\n\n- a\n- b')).toEqual([]);
    expect(body('## A\n\nyes | no\n\n---\n\n- a\n- b')).toEqual([]);
  });

  it('a heading for each diagram, table and list', () => {
    const list = '- a\n- b';
    const table = '| a |\n|---|\n| 1 |';
    expect(body(list)).toEqual(['E1 own heading']);
    expect(body(`## A\n\nA sentence.\n\n${table}\n\n${list}`)).toEqual(['E9 own heading']);
    expect(body(`## A\n\n${table}\n\n### B\n\n${list}\n\nText.\n\n- only one item`)).toEqual([]);
    expect(body(`## A\n\n${list}\n\n<table>\n<tr><td><ul><li>x</li></ul></td></tr>\n</table>`)).toEqual(['E6 own heading']);
    expect(body(`## A\n\n${list}\n\n${draw(EXAMPLES.layout)}`)).toEqual(['E6 own heading']);
    expect(body(`## A\n\n${list}\n\n\`\`\`text\nonly a log line\n\`\`\``)).toEqual([]);
    expect(body('## A\n\n1. a\n   - inside\n   - inside\n\n2. b')).toEqual([]);
    // What <details> folds away needs no heading: the sources of a study note, and raw data.
    const sources = (items: string) => `<details><summary>Sources</summary>\n\n${items}\n\n</details>`;
    for (const items of [list, '1. a\n2. b', table, draw(EXAMPLES.graph)]) expect([items.slice(0, 9), body(`## A\n\n${table}\n\n${sources(items)}`)]).toEqual([items.slice(0, 9), []]);
    expect(body(`## A\n\n${table}\n\n${sources(list)}\n\n${list}`)).toEqual(['E14 own heading']);
    expect(body(`## A\n\n${table}\n\n<details>\n\n${sources(list)}\n\n${list}\n\n</details>`)).toEqual([]);
    for (const tag of ['<details open>', '<DETAILS>', '<details class="x">']) expect([tag, body(`## A\n\n${table}\n\n${sources(list).replace('<details>', tag)}`)]).toEqual([tag, []]);
    expect(body(`## A\n\n${table}\n\n- <details><summary>x</summary>y</details>\n- b`)).toEqual(['E7 own heading']);
    expect(found(`${HEAD.replace('"D"', 'How the tag <details> folds a part.')}\n## A\n\n${table}\n\n${list}`)).toEqual(['E16 own heading']);
    expect(found(HEAD.replace('\n\n# T', `\n${sources(list)}\n\n# T`))).toEqual([]);
    expect(body(`## A\n\n${table}\n\n</details>\n\n${list}`)).toEqual(['E9 own heading']);
    expect(body(`## A\n\n${table}\n\nThe tag \`<details>\` and <detailsx>.\n\n\`\`\`html\n<details>\n\`\`\`\n\n${list}`)).toEqual(['E13 own heading']);
    // Steps with a block between them are one list.
    const code = (pad: string) => `${pad}\`\`\`bash\n${pad}npm ci\n${pad}\`\`\``;
    for (const pad of ['', '   ', '    ', '\t']) expect([pad, body(`## A\n\n1. a\n2. b\n\n${code(pad)}\n\n3. c\n4. d`)]).toEqual([pad, []]);
    expect(body(`## A\n\n1. a\n2. b\n\n${code('')}\n\n1. c\n2. d`)).toEqual(['E10 own heading']);
    expect(body(`## A\n\n- a\n- b\n\n3. c\n4. d`)).toEqual(['E6 own heading']);
    expect(body(`## A\n\n1. a\n2. b\n\n### B\n\n3. c\n4. d\n\n${table}`)).toEqual(['E11 own heading']);
    expect(body('## A\n\n1. a\n\n   ```text\n   [web] --> [db]\n   ```\n\n2. b')).toEqual(['E5 own heading']);
    expect(body('## A\n\n1. a\n\n   ```text\n   never closed')).toEqual(['E5 fence']);
    expect(body('## A\n\n1. a\n\n   ```text\n   the next item closes it\n\n2. b')).toEqual([]);
    expect(body(`## A\n\n1. a\n\n   \`\`\`text\n   ${'x'.repeat(80)}\n   \`\`\``)).toEqual([]);
    expect(body(`## A\n\n* * *\n\n${table}\n\n- - -`)).toEqual([]);
    expect(body(`## A\n\n- a\n\n\n- b\n\n${table}`)).toEqual(['E8 own heading']);
    expect(body('## Takeaway: Study\n\n- **Main point:** a\n- **Still open:** b')).toEqual([]);
    expect(body('## Takeaway: Study\n\n- **Main point:** a\n- **Why it matters:** b\n\nProof: read.\n\n- **Still open:** c\n- **In fact:** d')).toEqual([]);
  });

  it('the Takeaway: kind, labels, order, size and place', () => {
    const t = (kind: string, ...items: string[]) => body(`## Takeaway${kind}\n\n${items.map((i) => `- ${i}`).join('\n')}`);
    for (const [kind, labels] of Object.entries(KINDS)) expect([kind, t(`: ${kind}`, ...(labels as string[]).map((l) => `**${l}:** x`))]).toEqual([kind, []]);
    expect(t(': Solution', '**Fix:** x')).toEqual(['E1 takeaway']);
    expect(t('', '**Fix:** x')).toEqual(['E1 takeaway']);
    expect(t(': Bug', 'no label')).toEqual(['E3 takeaway']);
    expect(t(': Bug', '**Main point:** x')).toEqual(['E3 takeaway']);
    for (const other of ['**Ursache:** x', '**Idea principal:** x']) expect(t(': Study', other)).toEqual(['W3 takeaway']);
    for (const name of ['constructor', 'toString', '__proto__']) expect(t(`: ${name}`, '**Fix:** x')).toEqual(['E1 takeaway']);
    expect(body('## Takeaway: Study\n\n- **Main point:** x\n\n## Takeaway: Bug\n\n- **Fix:** x')).toEqual(['E5 takeaway']);
    expect(body('## Takeaway: Study\n\n- **Main point:** x\n\n| a |\n|---|\n| 1 |')).toEqual(['E1 takeaway']);
    expect(body(`## Takeaway: Study\n\n- **Main point:** x\n${'word '.repeat(61)}.\n${'word '.repeat(61)}`).filter((x: string) => x === 'E1 takeaway')).toEqual(['E1 takeaway']);
    expect(t(': Bug', '**Fix:** x', '**Problem:** x')).toEqual(['W4 takeaway']);
    expect(t(': Bug', '**Wrong belief:** x', '**Problem:** x')).toEqual([]);
    expect(t(': Study', '**重點：** 一件事', '**Main point**: x')).toEqual([]);
    expect(t(': Study', ...Array(8).fill('**Main point:** x'))).toEqual(['E1 takeaway']);
    expect(t(': Study', ...Array(5).fill(`**Main point:** ${'word '.repeat(22)}`))).toEqual([]);
    expect(t(': Study', ...Array(5).fill(`**Main point:** ${'word '.repeat(23)}`))).toEqual(['E1 takeaway']);
    expect(body('## Takeaway: Study\n\nNo list.')).toEqual(['E1 takeaway']);
    expect(body('## A\n\n## Takeaway: Study\n\n- **Main point:** x')).toEqual(['W3 takeaway']);
    expect(body('## Takeaway: Study\n\n- **Main point:** x\n\n```text\nx\n```')).toEqual(['E1 takeaway']);
    expect(body('## Takeaway: Study\n\n- **Main point:** x\n\n## Summary\n\nx')).toEqual(['W5 takeaway']);
  });

  it('sentences in the Takeaway and in Start Here, and nowhere else', () => {
    const words = (n: number) => `${Array(n).fill('word').join(' ')}.`;
    expect(body(`## Takeaway: Study\n\n- **Main point:** ${words(30)} ${words(30)}`)).toEqual([]);
    expect(body(`## Takeaway: Study\n\n- **Main point:** ${words(31)}`)).toEqual(['E3 sentence']);
    expect(body('## Takeaway: Study\n\n- **Main point:** one; two')).toEqual(['E3 sentence']);
    expect(body('## Takeaway: Study\n\n- **Main point:** 一件事；兩件事')).toEqual(['E3 sentence']);
    for (const ok of ['run `cd app; npm install` first', 'the type `text/html; charset=utf-8`', 'R&amp;D and x &lt; y', 'see https://x.y/a;b=1 now', 'a list;']) expect([ok, body(`## Takeaway: Study\n\n- **Main point:** ${ok}`)]).toEqual([ok, []]);
    expect(body(`## Takeaway: Study\n\n- **Main point:** \`a. b; c\` ${words(28)}`)).toEqual(['E3 sentence']);
    expect(body(`## Start Here: X\n\n### Why?\n\n- ${words(31)}\n- one; two`)).toEqual(['E5 sentence', 'E6 sentence']);
    // One paragraph on several lines.
    const half = Array(16).fill('word').join(' ');
    expect(body(`## Start Here: X\n\n### Why?\n\n${half}\n${half}.`)).toEqual(['E5 sentence']);
    expect(body(`## Start Here: X\n\n### Why?\n\n${half}\n\n${half}.`)).toEqual([]);
    expect(body('## Start Here: X\n\n### Why?\n\nThe first statement;\nthe second one.')).toEqual(['E5 sentence']);
    expect(body(`## Start Here: X\n\n### Why?\n\n${half}\n### How?\n${half}.`)).toEqual([]);
    expect(body(`## Start Here: X in 4 Answers\n\n### Why?\n\n${words(31)}\n\n## Next\n\n${words(60)} a; b`)).toEqual(['E5 sentence']);
    expect(body(`## Start Here: X\n\n### Why?\n\n${'字'.repeat(61)}。`)).toEqual(['E5 sentence']);
    expect(body(`## Start Here: X\n\n### Why?\n\n${'字'.repeat(60)}。${'字'.repeat(60)}。`)).toEqual([]);
  });

  it('a question is a heading', () => {
    expect(body('## Q&A\n\n**Q:** Why?\n\n**A:** Because.')).toEqual(['E3 questions']);
    expect(body('## Q&A\n\n### Why?\n\nBecause.')).toEqual([]);
    const asked = ['Q: Why?', 'Q1. Why?', '**Question 2:** Why?', '**Q: Why?**', 'Q: Why？', '**Q: Why does it stop?** The port is taken.', '**Q:** Why does it stop? **A:** The port is taken.', '**Q:** Why does the container stop\nat once?', '**Q:** Can I use another port? I tried 5433.', '**Q:** What is "port already allocated?"', '**Q3:** Why? Because.', 'Q3: 為什麼？因為。', '**Question:** the reason'];
    for (const q of asked.flatMap((x) => [x, `- ${x}`])) expect([q, body(`## Q&A\n\n${q}\n\nBecause.`)]).toEqual([q, ['E3 questions']]);
    for (const no of ['Q4: the revenue rises.', '- Q4: the revenue rises.', 'Questions are welcome?', 'Q&A: see below?']) expect([no, body(`## A\n\n${no}`)]).toEqual([no, []]);
  });

  it('helpers', () => {
    expect(countWords('Two words, `x` and 四個中文')).toBe(6);
    expect(sentences('Use e.g. this one. Then stop! 好。再來？ End')).toEqual(['Use e.g. this one.', 'Then stop!', '好。', '再來？', 'End']);
    expect(sentences('The answer is no. It stays. See No. 5 and fig. 2. Plan B. Then etc. and so on, etc. Next')).toEqual(['The answer is no.', 'It stays.', 'See No. 5 and fig. 2.', 'Plan B.', 'Then etc. and so on, etc.', 'Next']);
    expect(slugs(['A B', 'A B', 'a-b', "What's `new`?", 'Key — Two'])).toEqual(['a-b', 'a-b-1', 'a-b-2', 'whats-new', 'key--two']);
    expect([columns('ab'), columns('字a'), columns('é'), columns('e\u0301'), columns('├─'), columns('✅a'), columns('🚀')]).toEqual([2, 3, 1, 1, 2, 3, 2]);
  });

  it('stays quick on lines that are made to be slow', () => {
    // The time of a slow pattern grows with the square of the length: 12 s or more here, against 0.4 s without a fault.
    const n = 200_000;
    const slow = [
      ' *b'.repeat(n / 3), ' _b'.repeat(n / 3), ' **b'.repeat(n / 4), ' ~~b'.repeat(n / 4), '[a]('.repeat(n / 4), '![a]('.repeat(n / 5), '['.repeat(n), '</a'.repeat(n / 3),
      `\`\`\`text\n${'+--+\n'.repeat(n / 5)}\`\`\``, `\`\`\`text\n${'┌─┬─┐\n'.repeat(n / 6)}\`\`\``, `\`\`\`text\n${'┌─┬─┐\n'.repeat(n / 6)}└─┴─┘\n\`\`\``, `- a\n${'  - b\n'.repeat(n / 6)}`,
      '](a'.repeat(n / 3), `[x](${'a'.repeat(n)}`, '!['.repeat(n / 2), '**a'.repeat(n / 3), '`a'.repeat(n / 2), '``a`'.repeat(n / 4), '<a'.repeat(n / 2), '<https:'.repeat(n / 3), 'e.g. '.repeat(n / 5), '&#1'.repeat(n / 3),
      `# a${' '.repeat(n)}b`, `# ${'#'.repeat(n)}x`, `| a |\n${'-'.repeat(n)}x`, `| ${' '.repeat(n)}x`, `Q${' '.repeat(n)}x`, `\`\`\`${' '.repeat(n)}\``, `- ${'- '.repeat(n / 2)}x`, `[x](data:image/png;base64,${'A'.repeat(n)})`,
      `\`\`\`text\n${'-'.repeat(n)}\n${'+'.repeat(n)}\n${'+--'.repeat(n / 3)}\n|\n\`\`\``, `${'\n'.repeat(n)}- a${'\n'.repeat(n)}`, `- ${'_a'.repeat(n / 2)}`,
    ];
    for (const line of slow) {
      for (const text of [`${HEAD}\n${line}`, `${HEAD}\n## Takeaway: Study\n\n- **Main point:** ${line}\n\n## Start Here: X\n\n${line}`]) {
        // Processor time, not clock time: on a busy computer the clock runs on while this process waits.
        const from = process.cpuUsage();
        check(text);
        const { user, system } = process.cpuUsage(from);
        expect((user + system) / 1000, line.slice(0, 20)).toBeLessThan(3000);
      }
    }
  }, 60_000);

  it('reads Windows line ends, and a note without anything', () => {
    expect(found(HEAD.replace(/\n/g, '\r\n'))).toEqual([]);
    expect(found('')).toEqual(['E1 frontmatter', 'E1 headings']);
  });

  it('as a command: the lines, the count, JSON and the exit codes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noesis note check '));
    try {
      const good = path.join(dir, 'good.md'); const bad = path.join(dir, 'bad.md');
      fs.writeFileSync(good, HEAD); fs.writeFileSync(bad, `${HEAD}\n## Related Notes\n`);
      expect([tool('note-check.mjs', [good]).status, tool('note-check.mjs', [good]).stdout]).toEqual([0, 'errors=0 warnings=0\n']);
      const r = tool('note-check.mjs', [good, bad]);
      expect(r.status).toBe(1);
      expect(r.stdout).toContain('ERROR line 10 (relations): Noesis keeps the related notes itself');
      // One bad note is enough, wherever it stands.
      expect(tool('note-check.mjs', [bad, good]).status).toBe(1);
      const asJson = tool('note-check.mjs', ['--json', bad, good]);
      expect(asJson.status).toBe(1);
      const j = JSON.parse(asJson.stdout);
      expect([j[0].errors, j[0].warnings, j[0].findings.map((x: any) => x.rule), j[1].errors]).toEqual([1, 1, ['no takeaway', 'relations'], 0]);
      expect(tool('note-check.mjs', ['--json', good]).status).toBe(0);
      for (const args of [[], ['--help'], [path.join(dir, 'missing.md')]]) expect([args, tool('note-check.mjs', args).status]).toEqual([args, 2]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('note-rules.md (AC3)', () => {
  it('is short enough to read at each run', () => {
    expect(Buffer.byteLength(RULES)).toBeLessThanOrEqual(35 * 1024);
  });

  it('has a part for each subject', () => {
    const parts = [...RULES.matchAll(/^## \d+\. (.+)$/gm)].map((m) => m[1]);
    expect(parts).toEqual([
      'Where a note goes, and its language', 'The head of a note', 'The order of a note', 'The Takeaway', 'Start Here', 'Plain sentences', 'Lists',
      'Every diagram, table and list has its own heading', 'Tables', 'Diagrams', 'Code, commands and output', 'After the note is written', 'Checks before you save',
    ]);
    // A part is named by its number in the text: "(part 12)".
    for (const m of RULES.matchAll(/\bpart (\d+)\b/g)) expect(Number(m[1])).toBeLessThanOrEqual(parts.length);
  });

  it('teaches the kinds and labels that the check knows', () => {
    const rows = [...RULES.matchAll(/^\| ([A-Z][\w-]+) \| [^|]+ \| ([^|]+) \|$/gm)].filter((m) => m[1] !== 'Kind');
    expect(Object.fromEntries(rows.map((m) => [m[1], m[2].split(', ')]))).toEqual(KINDS);
  });

  it('follows its own rules for sentences, headings and tables', () => {
    const own = check(RULES).filter((f: any) => !['frontmatter', 'contents', 'width'].includes(f.rule) && f.line > 20);
    expect(own).toEqual([]);
    const long = RULES.replace(/```[\s\S]*?```/g, '').split('\n').filter((l) => l && !/^[|#<]/.test(l)).flatMap((l) => sentences(l.replace(/^(?:[-*]|\d+\.)\s+/, '').replace(/`[^`]*`/g, 'x'))).filter((s) => countWords(s) > 30);
    expect(long).toEqual([]);
  });

  it('its example of a Takeaway passes the check', () => {
    const example = RULES.match(/```markdown\n(## Takeaway: Question[\s\S]*?)```/)![1];
    expect(body(`${example}\n## The fix that worked\n\nText.`)).toEqual([]);
  });
});
