/**
 * Mark tools (TCK-2185): get_note_marks, add_note_marks and remove_note_marks call the three mark
 * routes. These tests run the real client, so they see the requests that leave this package.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { z } from 'zod';
import { registerNoteMarkTools } from '../src/tools/noteMarks.js';
import { findAnchor, noteSegments, paragraphHashes } from '../src/tools/noteAnchor.js';
import { NoesisClient } from '../src/api/NoesisClient.js';

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

const realFetch = globalThis.fetch;
const seen: Array<{ req: string; body: Record<string, unknown> | undefined }> = [];
let answers: Array<{ status?: number; body: unknown }> = [];
const handlers = new Map<string, Handler>();
const schemas = new Map<string, z.ZodObject<Record<string, z.ZodTypeAny>>>();

beforeAll(() => {
  const server = {
    tool: (name: string, _description: string, schema: Record<string, z.ZodTypeAny>, handler: Handler) => {
      handlers.set(name, handler);
      schemas.set(name, z.object(schema));
    },
  };
  registerNoteMarkTools(server as never, new NoesisClient('https://example.test', 'noe_x'));
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ req: `${init?.method} ${String(url)}`, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    const answer = answers.shift() ?? { status: 500, body: { error: 'no answer prepared' } };
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = realFetch;
  };
});
beforeEach(() => {
  seen.length = 0;
  answers = [];
});

const call = async (name: string, args: Record<string, unknown>, ...next: Array<{ status?: number; body: unknown }>) => {
  answers = next;
  const res = await handlers.get(name)!(schemas.get(name)!.parse(args));
  return { text: res.content[0].text, isError: res.isError };
};

const CONTENT = '## Cache\n\nThe cache stores results.\n\nThe cache is small.\n';
const note = (content = CONTENT, hash = 'h1') => ({
  body: {
    note: { id: 7, title: 'Plan', hash, content },
    marks: [],
    headings: [{ id: 'cache', level: 2, text: 'Cache', markers: [] }],
  },
});
const result = (over: Record<string, unknown> = {}) => ({
  body: { note_id: 7, dry_run: false, added: [], skipped: [], headings_added: [], headings_skipped: [], ...over },
});
const URL_MARKS = 'https://example.test/api/mcp/notes/7/marks';

describe('add_note_marks', () => {
  it('reads the note, anchors each quote and sends ready anchors with the hash and the paragraphs', async () => {
    const { text, isError } = await call(
      'add_note_marks',
      { note_id: 7, marks: [{ quote: 'stores results', type: 'highlight' }, { quote: 'small', type: 'text_note', comment: 'Why?', color: '#112233' }] },
      note(),
      result({ added: [{ index: 0, type: 'highlight', id: 1 }, { index: 1, type: 'text_note', id: 2 }] }),
    );
    const segments = noteSegments(CONTENT);
    const anchor = (quote: string) => {
      const found = findAnchor(CONTENT, { quote });
      if (!found.ok) throw new Error(found.reason);
      return found.anchor;
    };
    expect(seen.map((s) => s.req)).toEqual([`GET ${URL_MARKS}`, `POST ${URL_MARKS}`]);
    expect(seen[1].body).toEqual({
      note_hash: 'h1',
      dry_run: false,
      marks: [
        { type: 'highlight', ...anchor('stores results') },
        { type: 'text_note', ...anchor('small'), comment: 'Why?', color: '#112233' },
      ],
      paragraphs: paragraphHashes(segments),
    });
    expect(isError).toBeUndefined();
    expect(text).toBe([
      'Added 2 marks and 0 heading markers on note 7.',
      '- highlight: "stores results"',
      '- text_note: "small"',
      '',
      "Reload the note's page to see the marks.",
    ].join('\n'));
  });

  it('keeps the numbers of the sent marks right when a quote is refused before the request', async () => {
    const { text } = await call(
      'add_note_marks',
      { note_id: 7, dry_run: true, marks: [{ quote: 'no such words', type: 'circle' }, { quote: 'The cache', type: 'circle' }, { quote: 'small', type: 'underline' }] },
      note(),
      result({ dry_run: true, skipped: [{ index: 0, reason: 'already_marked' }] }),
    );
    expect((seen[1].body!.marks as Array<{ anchor_text: string }>).map((m) => m.anchor_text)).toEqual(['small']);
    expect(seen[1].body!.dry_run).toBe(true);
    expect(text).toContain('Would add 0 marks');
    expect(text).toContain('Not added, 3:');
    expect(text).toContain('- "no such words": these words are not in one paragraph');
    expect(text).toContain('- "The cache": these words are on the page more than once: quote more words, or give "before" or "after" (');
    expect(text).toContain('- "small": there is such a mark there already');
    expect(text).not.toContain('Reload');
  });

  it('asks for a comment on a text_note only, and sends nothing when no mark is left', async () => {
    const { text } = await call('add_note_marks', { note_id: 7, marks: [{ quote: 'small', type: 'text_note' }, { quote: 'small', type: 'circle', comment: 'x' }] }, note());
    expect(seen).toHaveLength(1);
    expect(text.match(/a text_note needs a comment/g)).toHaveLength(2);
    expect(text.split('\n')[0]).toBe('Added 0 marks and 0 heading markers on note 7.');
  });

  it('sends heading markers without a text mark, and no list of paragraphs', async () => {
    const { text } = await call('add_note_marks', { note_id: 7, headings: [{ id: 'cache', type: 'circle' }] }, note(), result({ headings_added: [{ id: 'cache', type: 'circle', marker_id: 1 }] }));
    expect(seen[1].body).toEqual({ note_hash: 'h1', dry_run: false, headings: [{ id: 'cache', type: 'circle' }] });
    expect(text).toContain('- circle on the heading cache');
    expect(text).toContain('Reload');
  });

  it('reads the note again once when it changed in between, and anchors on the new text', async () => {
    const changed = { status: 409, body: { error: 'The note changed', error_code: 'NOTE_CHANGED' } };
    const newer = `New first paragraph.\n\n${CONTENT}`;
    const { isError } = await call('add_note_marks', { note_id: 7, marks: [{ quote: 'small', type: 'circle' }] }, note(), changed, note(newer, 'h2'), result({ added: [{ index: 0, type: 'circle' }] }));
    expect(isError).toBeUndefined();
    expect(seen[3].body!.note_hash).toBe('h2');
    expect((seen[3].body!.marks as Array<{ block_index: number }>)[0].block_index).toBeGreaterThan((seen[1].body!.marks as Array<{ block_index: number }>)[0].block_index);
  });

  it('gives up with the server\'s message when the note changed twice', async () => {
    const changed = { status: 409, body: { error: 'The note changed', error_code: 'NOTE_CHANGED' } };
    const { text, isError } = await call('add_note_marks', { note_id: 7, marks: [{ quote: 'small', type: 'circle' }] }, note(), changed, note(), changed);
    expect(seen).toHaveLength(4);
    expect(isError).toBe(true);
    expect(text).toContain('Could not mark note 7: The note changed [NOTE_CHANGED]');
  });

  it('does not try again after another error', async () => {
    const { isError } = await call('add_note_marks', { note_id: 7, marks: [{ quote: 'small', type: 'circle' }] }, note(), { status: 500, body: { error: 'Failed' } });
    expect(seen).toHaveLength(2);
    expect(isError).toBe(true);
  });

  it('sends a rectangle, a heading color and the copy that before names', async () => {
    const content = '## Cache\n\nWe see the cache first. Then the cache clears.\n';
    const { text } = await call(
      'add_note_marks',
      {
        note_id: 7,
        marks: [{ quote: 'the cache', type: 'rectangle', before: 'Then' }],
        headings: [{ id: 'cache', type: 'underline', color: '#445566' }],
      },
      note(content),
      result({ added: [{ index: 0, type: 'rectangle' }], headings_added: [{ id: 'cache', type: 'underline' }] }),
    );
    const found = findAnchor(content, { quote: 'the cache', before: 'Then' });
    if (!found.ok) throw new Error(found.reason);
    expect(seen[1].body!.marks).toEqual([{ type: 'rectangle', ...found.anchor }]);
    expect(seen[1].body!.headings).toEqual([{ id: 'cache', type: 'underline', color: '#445566' }]);
    expect(text.split('\n')[0]).toBe('Added 1 mark and 1 heading marker on note 7.');
    expect(text).toContain('Reload');
  });

  it('names the right quote when the server skips the second mark', async () => {
    const { text } = await call(
      'add_note_marks',
      { note_id: 7, marks: [{ quote: 'stores results', type: 'circle' }, { quote: 'small', type: 'circle' }] },
      note(),
      result({ added: [{ index: 0, type: 'circle' }], skipped: [{ index: 1, reason: 'already_marked' }] }),
    );
    expect(text).toContain('- "small": there is such a mark there already');
    expect(text).not.toContain('- "stores results": there is');
  });

  it('asks for the comment of a text_note that is blank, and says "Would add" on a dry run that sends nothing', async () => {
    const { text } = await call('add_note_marks', { note_id: 7, dry_run: true, marks: [{ quote: 'small', type: 'text_note', comment: '   ' }] }, note());
    expect(seen).toHaveLength(1);
    expect(text).toContain('a text_note needs a comment');
    expect(text.split('\n')[0]).toBe('Would add 0 marks and 0 heading markers on note 7.');
  });

  it('takes the copy that before or after names', async () => {
    await call('add_note_marks', { note_id: 7, marks: [{ quote: 'The cache', type: 'circle', after: 'is small' }] }, note(), result());
    const found = findAnchor(CONTENT, { quote: 'The cache', after: 'is small' });
    expect(seen[1].body!.marks).toEqual([{ type: 'circle', ...(found.ok ? found.anchor : {}) }]);
  });

  it('lists what the server did not add, on text and on headings, and asks for no reload after a dry run', async () => {
    const { text } = await call(
      'add_note_marks',
      { note_id: 7, dry_run: true, marks: [{ quote: 'small', type: 'circle' }], headings: [{ id: 'cache', type: 'circle' }, { id: 'gone', type: 'highlight' }] },
      note(),
      result({
        dry_run: true,
        added: [{ index: 0, type: 'circle' }],
        headings_skipped: [{ id: 'cache', type: 'circle', reason: 'already_marked' }, { id: 'gone', type: 'highlight', reason: 'unknown_heading' }],
      }),
    );
    expect(text).toBe([
      'Would add 1 mark and 0 heading markers on note 7.',
      '- circle: "small"',
      '',
      'Not added, 2:',
      '- heading cache (circle): there is such a mark there already',
      '- heading gone (highlight): the note has no heading with this id',
    ].join('\n'));
  });

  it('is one of the tools that the server registers, with get_note_marks and remove_note_marks', async () => {
    const names: string[] = [];
    const { registerTools } = await import('../src/tools/index.js');
    registerTools({ tool: (name: string) => names.push(name) } as never, { client: {} as never });
    expect(names.filter((n) => n.endsWith('_note_marks'))).toEqual(['get_note_marks', 'add_note_marks', 'remove_note_marks']);
  });

  it('needs a mark or a heading', async () => {
    const { isError, text } = await call('add_note_marks', { note_id: 7 });
    expect(isError).toBe(true);
    expect(text).toContain('name at least one mark or heading');
    expect(seen).toEqual([]);
  });

  it('refuses arguments that the server would refuse', () => {
    const schema = schemas.get('add_note_marks')!;
    for (const bad of [
      { note_id: 0 },
      { note_id: 7, marks: [{ quote: '', type: 'circle' }] },
      { note_id: 7, marks: [{ quote: 'a', type: 'star' }] },
      { note_id: 7, marks: [{ quote: 'a', type: 'circle', color: 'red' }] },
      { note_id: 7, headings: [{ id: 'a', type: 'text_note' }] },
    ]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('get_note_marks', () => {
  it('lists the marks with their ids and owners, and every heading with its id', async () => {
    const body = {
      note: { id: 7, title: 'Plan', hash: 'h1', content: CONTENT },
      marks: [
        { id: 1, type: 'highlight', anchor_text: 'stores results', block_index: 1, source: 'claude', edited: false },
        { id: 2, type: 'text_note', anchor_text: 'small', comment: 'Why?', block_index: 2, source: 'claude', edited: true },
        { id: 3, type: 'circle', anchor_text: 'cache', block_index: 2, source: 'manual' },
        { id: 5, type: 'highlight', anchor_text: 'results', block_index: 1, source: 'ai_skim' },
      ],
      headings: [
        { id: 'cache', level: 2, text: 'Cache', markers: [{ id: 4, kind: 'circle', source: 'manual' }] },
        { id: '', level: 3, text: '!!', markers: [] },
      ],
    };
    const { text } = await call('get_note_marks', { note_id: 7 }, { body });
    expect(seen.map((s) => s.req)).toEqual([`GET ${URL_MARKS}`]);
    expect(text).toBe([
      'Note 7 "Plan".',
      '',
      '4 marks on the text:',
      '- id 1 | highlight | "stores results" | by the tool',
      '- id 2 | text_note | "small" | Why? | by the tool, changed by the user',
      '- id 3 | circle | "cache" | by the user',
      '- id 5 | highlight | "results" | suggested by Skim-Read',
      '',
      'Headings (heading | id | markers):',
      '## Cache | cache | circle (id 4, by the user)',
      '### !! | (no id: it cannot have a marker)',
    ].join('\n'));
  });

  it('gives the server\'s error', async () => {
    const { text, isError } = await call('get_note_marks', { note_id: 9 }, { status: 404, body: { error: 'Note not found' } });
    expect(isError).toBe(true);
    expect(text).toBe('Could not read the marks of note 9: Note not found');
  });
});

describe('remove_note_marks', () => {
  const removed = (kept: { marks: number[]; headings: number[] }) => ({ body: { note_id: 7, removed: { marks: 2, headings: 1 }, kept_edited: kept } });

  it('removes all of the tool\'s marks when nothing is named', async () => {
    const { text } = await call('remove_note_marks', { note_id: 7 }, removed({ marks: [], headings: [] }));
    expect(seen).toEqual([{ req: `POST ${URL_MARKS}/remove`, body: {} }]);
    expect(text).toBe('Removed 2 marks and 1 heading marker from note 7.');
  });

  it('sends the named ids, and says which marks it kept', async () => {
    const { text } = await call('remove_note_marks', { note_id: 7, mark_ids: [1, 2], heading_mark_ids: [4] }, removed({ marks: [2], headings: [] }));
    expect(seen[0].body).toEqual({ mark_ids: [1, 2], heading_mark_ids: [4] });
    expect(text).toContain('Kept, because the user changed them: marks 2; heading markers none.');
  });

  it('counts what it removed, and names the heading markers that it kept', async () => {
    const answer = { body: { note_id: 7, removed: { marks: 1, headings: 3 }, kept_edited: { marks: [], headings: [8, 9] } } };
    const { text } = await call('remove_note_marks', { note_id: 7 }, answer);
    expect(text).toBe([
      'Removed 1 mark and 3 heading markers from note 7.',
      'Kept, because the user changed them: marks none; heading markers 8, 9.',
    ].join('\n'));
  });

  it('gives the server\'s error', async () => {
    const { text, isError } = await call('remove_note_marks', { note_id: 7 }, { status: 404, body: { error: 'Note not found' } });
    expect(isError).toBe(true);
    expect(text).toBe('Could not remove the marks of note 7: Note not found');
  });
});
