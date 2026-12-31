/**
 * Note space tools (TCK-2190): list_note_spaces, set_note_space_description, move_notes_to_space and
 * list_space_notes call the /api/mcp/note-spaces routes. A number names a space by its id; in a URL it becomes the
 * space's exact name, because the server reads text as a name first. The server's error code stays in the reply.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { z } from 'zod';
import { registerNoteSpaceTools } from '../src/tools/noteSpaces.js';
import { NoesisClient } from '../src/api/NoesisClient.js';

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

const realFetch = globalThis.fetch;
const seen: Array<{ req: string; auth: string | undefined; body: unknown }> = [];
let answers: Array<{ status: number; body: unknown }> = [];
const handlers = new Map<string, Handler>();
const schemas = new Map<string, z.ZodObject<Record<string, z.ZodTypeAny>>>();
const descriptions = new Map<string, string>();

beforeAll(() => {
  const server = {
    tool: (name: string, description: string, schema: Record<string, z.ZodTypeAny>, handler: Handler) => {
      handlers.set(name, handler);
      schemas.set(name, z.object(schema));
      descriptions.set(name, description);
    },
  };
  // The real client, so the tests see the request that leaves this package.
  registerNoteSpaceTools(server as never, new NoesisClient('https://example.test', 'noe_x'));
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({
      req: `${init?.method} ${String(url)}`,
      auth: (init?.headers as Record<string, string>).Authorization,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const answer = answers.shift() ?? { status: 200, body: {} };
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = realFetch;
  };
});
afterEach(() => {
  seen.length = 0;
  answers = [];
});

/** The MCP server checks the arguments with the tool's schema and hands on what the schema keeps. */
const call = async (name: string, args: Record<string, unknown>, ...replies: Array<{ status?: number; body: unknown }>) => {
  answers = replies.map((r) => ({ status: r.status ?? 200, body: r.body }));
  const res = await handlers.get(name)!(schemas.get(name)!.parse(args));
  return { text: res.content[0].text, isError: res.isError };
};
const parses = (name: string, args: Record<string, unknown>) => schemas.get(name)!.safeParse(args).success;

const SPACES = {
  spaces: [
    { id: 1, name: 'Main', description: null, is_default: true, folder_rule: null, note_count: 3 },
    { id: 7, name: 'Reading', description: 'Books', is_default: false, folder_rule: null, note_count: 0 },
    { id: 8, name: '..', description: null, is_default: false, folder_rule: null, note_count: 0 },
  ],
};

describe('list_note_spaces', () => {
  it('asks the list with the token and answers it', async () => {
    const res = await call('list_note_spaces', {}, { body: SPACES });
    expect(seen).toEqual([{ req: 'GET https://example.test/api/mcp/note-spaces', auth: 'Bearer noe_x', body: undefined }]);
    expect(JSON.parse(res.text)).toEqual(SPACES);
    expect(res.isError).toBeUndefined();
    expect(descriptions.get('list_note_spaces')).toContain('description (what it is for)');
  });
});

describe('set_note_space_description', () => {
  it('sends a name in the path, encoded, and only the description', async () => {
    await call('set_note_space_description', { space: 'Read/Later?', description: 'Books' }, { body: { space: {} } });
    expect(seen).toEqual([
      { req: 'PATCH https://example.test/api/mcp/note-spaces/Read%2FLater%3F', auth: 'Bearer noe_x', body: { description: 'Books' } },
    ]);
  });

  it('turns a number into that space\'s name, so a name of digits cannot take its place', async () => {
    await call('set_note_space_description', { space: 7, description: null }, { body: SPACES }, { body: { space: {} } });
    expect(seen.map((s) => [s.req, s.body])).toEqual([
      ['GET https://example.test/api/mcp/note-spaces', undefined],
      ['PATCH https://example.test/api/mcp/note-spaces/Reading', { description: null }],
    ]);
  });

  it('names a space of only dots by its id, because a path would drop the dots', async () => {
    await call('set_note_space_description', { space: '..', description: 'x' }, { body: SPACES }, { body: { space: {} } });
    expect(seen[1].req).toBe('PATCH https://example.test/api/mcp/note-spaces/8');
    seen.length = 0;
    await call('set_note_space_description', { space: 8, description: 'x' }, { body: SPACES }, { body: { space: {} } });
    expect(seen[1].req).toBe('PATCH https://example.test/api/mcp/note-spaces/8');
  });

  it('names a space called "." by its id too, and reads a dot name with blanks around it', async () => {
    const spaces = { spaces: [...SPACES.spaces, { id: 9, name: '.', description: null, is_default: false, folder_rule: null, note_count: 0 }] };
    for (const space of ['.', 9, '  .  ']) {
      seen.length = 0;
      await call('set_note_space_description', { space, description: 'x' }, { body: spaces }, { body: { space: {} } });
      expect(seen[1].req, JSON.stringify(space)).toBe('PATCH https://example.test/api/mcp/note-spaces/9');
    }
    seen.length = 0;
    await call('set_note_space_description', { space: ' .. ', description: 'x' }, { body: spaces }, { body: { space: {} } });
    expect(seen[1].req).toBe('PATCH https://example.test/api/mcp/note-spaces/8');
  });

  it('passes a name that only starts or ends with a dot as it is, with no list request', async () => {
    for (const [space, path] of [['.notes', '.notes'], ['Misc.', 'Misc.'], ['..and more', '..and%20more']]) {
      seen.length = 0;
      await call('set_note_space_description', { space, description: 'x' }, { body: { space: {} } });
      expect(seen.map((s) => s.req)).toEqual([`PATCH https://example.test/api/mcp/note-spaces/${path}`]);
    }
  });

  it('refuses, and writes nothing, when another space is named with the id of a dot space', async () => {
    const spaces = { spaces: [...SPACES.spaces, { id: 9, name: '8', description: null, is_default: false, folder_rule: null, note_count: 0 }] };
    for (const [tool, args] of [
      ['set_note_space_description', { space: 8, description: 'x' }],
      ['set_note_space_description', { space: '..', description: 'x' }],
      ['list_space_notes', { space: 8 }],
    ] as const) {
      seen.length = 0;
      const res = await call(tool, args, { body: spaces });
      expect(res.isError).toBe(true);
      expect(res.text).toContain('[SPACE_AMBIGUOUS]');
      expect(seen.map((s) => s.req)).toEqual(['GET https://example.test/api/mcp/note-spaces']);
    }
    // The space that is named "8" is still named by its own number.
    seen.length = 0;
    await call('set_note_space_description', { space: 9, description: 'x' }, { body: spaces }, { body: { space: {} } });
    expect(seen[1].req).toBe('PATCH https://example.test/api/mcp/note-spaces/8');
  });

  it('answers an unknown number with SPACE_NOT_FOUND and writes nothing', async () => {
    const res = await call('set_note_space_description', { space: 99, description: 'x' }, { body: SPACES });
    expect(res).toEqual({ text: 'Error: No note space with id 99 [SPACE_NOT_FOUND]', isError: true });
    expect(seen).toHaveLength(1);
  });

  it('takes at most 2000 characters, counted after the trim, an emoji as one', () => {
    expect(parses('set_note_space_description', { space: 'a', description: '😀'.repeat(2000) })).toBe(true);
    expect(parses('set_note_space_description', { space: 'a', description: `  ${'a'.repeat(2000)}  ` })).toBe(true);
    expect(parses('set_note_space_description', { space: 'a', description: 'a'.repeat(2001) })).toBe(false);
    expect(parses('set_note_space_description', { space: 'a', description: null })).toBe(true);
    expect(parses('set_note_space_description', { space: 'a' })).toBe(false);
  });
});

describe('move_notes_to_space', () => {
  it('sends the space as given, a number or a name, with the ids', async () => {
    const moved = { moved: 2, space: { id: 7, name: 'Reading' } };
    const res = await call('move_notes_to_space', { space: 'Reading', note_ids: [3, 4] }, { body: moved });
    await call('move_notes_to_space', { space: 7, note_ids: [3] }, { body: moved });
    expect(seen.map((s) => [s.req, s.body])).toEqual([
      ['POST https://example.test/api/mcp/note-spaces/move', { space: 'Reading', note_ids: [3, 4] }],
      ['POST https://example.test/api/mcp/note-spaces/move', { space: 7, note_ids: [3] }],
    ]);
    expect(JSON.parse(res.text)).toEqual(moved);
  });

  it('keeps the server\'s error code in the reply', async () => {
    const res = await call('move_notes_to_space', { space: 'x', note_ids: [3] }, {
      status: 423, body: { error: 'This space is locked. Unlock it first.', error_code: 'SPACE_LOCKED' },
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('SPACE_LOCKED');
  });

  it('takes 1 to 200 note ids, each a positive integer', () => {
    expect(parses('move_notes_to_space', { space: 'a', note_ids: Array.from({ length: 200 }, (_, i) => i + 1) })).toBe(true);
    for (const note_ids of [[], Array.from({ length: 201 }, (_, i) => i + 1), [0], [1.5], [2147483648], ['1']]) {
      expect(parses('move_notes_to_space', { space: 'a', note_ids }), JSON.stringify(note_ids).slice(0, 30)).toBe(false);
    }
    expect(parses('move_notes_to_space', { note_ids: [1] })).toBe(false);
    for (const space of ['', 'x'.repeat(61), 0, -1, 1.5]) expect(parses('move_notes_to_space', { space, note_ids: [1] })).toBe(false);
  });
});

describe('list_space_notes', () => {
  it('asks a page, with after and limit only when given', async () => {
    const page = { space: { id: 7, name: 'Reading' }, notes: [], next_after: null };
    const res = await call('list_space_notes', { space: 'default' }, { body: page });
    await call('list_space_notes', { space: 'Reading list', after: 0, limit: 100 }, { body: page });
    await call('list_space_notes', { space: 7, after: 12 }, { body: SPACES }, { body: page });
    expect(seen.map((s) => s.req)).toEqual([
      'GET https://example.test/api/mcp/note-spaces/default/notes',
      'GET https://example.test/api/mcp/note-spaces/Reading%20list/notes?after=0&limit=100',
      'GET https://example.test/api/mcp/note-spaces',
      'GET https://example.test/api/mcp/note-spaces/Reading/notes?after=12',
    ]);
    expect(JSON.parse(res.text)).toEqual(page);
  });

  it('takes a limit of 1 to 100 and a note id as after', () => {
    expect(parses('list_space_notes', { space: 'a', limit: 1 })).toBe(true);
    for (const bad of [{ limit: 0 }, { limit: 101 }, { after: -1 }, { after: 1.5 }, { after: 2147483648 }]) {
      expect(parses('list_space_notes', { space: 'a', ...bad }), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('every note space tool', () => {
  const calls: Array<[string, Record<string, unknown>]> = [
    ['list_note_spaces', {}],
    ['set_note_space_description', { space: 'a', description: 'x' }],
    ['move_notes_to_space', { space: 'a', note_ids: [1] }],
    ['list_space_notes', { space: 'a' }],
  ];

  it.each(calls)('%s answers a refusal of the server as an error with its code', async (tool, args) => {
    const res = await call(tool, args, { status: 404, body: { error: 'Space not found', error_code: 'SPACE_NOT_FOUND' } });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('Space not found');
    expect(res.text).toContain('SPACE_NOT_FOUND');
  });

  it('takes a space as an id or a name of 1 to 60 characters, and nothing else', () => {
    for (const [tool, args] of calls.slice(1)) {
      expect(parses(tool, { ...args, space: 'x'.repeat(60) }), tool).toBe(true);
      expect(parses(tool, { ...args, space: 3 }), tool).toBe(true);
      for (const space of ['', 'x'.repeat(61), 0, -1, 1.5, null, {}, undefined]) {
        expect(parses(tool, { ...args, space }), `${tool} ${JSON.stringify(space)}`).toBe(false);
      }
    }
  });
});
