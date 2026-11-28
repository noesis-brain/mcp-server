/**
 * Note title tools (TCK-1987): set_note_title renames a note through PUT /api/mcp/notes/:id/title,
 * and enhance_note_metadata tells the truth: the server's own error, never "Note may not exist",
 * and a word when a suggested title was skipped because the title comes from the frontmatter.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { z } from 'zod';

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A fetch that records each request and answers with one status and body. */
function fakeFetch(status: number, body: unknown) {
  const seen: Array<{ req: string; body: string | undefined }> = [];
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ req: `${init?.method} ${String(url)}`, body: typeof init?.body === 'string' ? init.body : undefined });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return seen;
}

/** A fake MCP server that keeps each tool's schema and handler. */
function fakeServer() {
  const handlers = new Map<string, Handler>();
  const schemas = new Map<string, Record<string, z.ZodTypeAny>>();
  const descriptions = new Map<string, string>();
  const server = {
    tool: (name: string, description: string, schema: Record<string, z.ZodTypeAny>, handler: Handler) => {
      handlers.set(name, handler);
      schemas.set(name, schema);
      descriptions.set(name, description);
    },
  };
  return { server, handlers, schemas, descriptions };
}

/** A client whose every method records its call and answers `reply`, or throws `fail`. */
function fakeClient(state: { reply: unknown; fail: Error | null; calls: Array<[string, ...unknown[]]> }) {
  return new Proxy({}, {
    get: (_t, prop) => async (...args: unknown[]) => {
      state.calls.push([String(prop), ...args]);
      if (state.fail) throw state.fail;
      return state.reply;
    },
  });
}

describe('NoesisClient: setNoteTitle and updateNoteMetadata', () => {
  it('setNoteTitle sends PUT /api/mcp/notes/:id/title with the title', async () => {
    const seen = fakeFetch(200, { note: { id: 7, old_title: 'Old', title: 'New', h1_changed: true, frontmatter_changed: true, unchanged: false } });
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    const answer = await new NoesisClient('https://example.test/', 'noe_x').setNoteTitle(7, 'New');
    expect(seen).toEqual([{ req: 'PUT https://example.test/api/mcp/notes/7/title', body: JSON.stringify({ title: 'New' }) }]);
    expect(answer.note).toMatchObject({ id: 7, title: 'New', unchanged: false });
  });

  it('setNoteTitle throws with the server message and its error_code', async () => {
    fakeFetch(409, { error: 'The note changed while it was being renamed. Read it again, then retry.', error_code: 'NOTE_CHANGED' });
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    await expect(new NoesisClient('https://example.test', 'noe_x').setNoteTitle(7, 'New'))
      .rejects.toThrow('The note changed while it was being renamed. Read it again, then retry. [NOTE_CHANGED]');
  });

  it('updateNoteMetadata returns the server error and code instead of a bare false', async () => {
    const seen = fakeFetch(409, { error: "This note's title comes from its frontmatter, so enhance_note_metadata does not change it. Use set_note_title to rename the note.", error_code: 'TITLE_FROM_FRONTMATTER' });
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    const result = await new NoesisClient('https://example.test', 'noe_x').updateNoteMetadata(4908, { title: 'New' });
    expect(seen).toEqual([{ req: 'PUT https://example.test/api/mcp/notes/4908/metadata', body: JSON.stringify({ title: 'New' }) }]);
    expect(result).toEqual({ ok: false, error: "This note's title comes from its frontmatter, so enhance_note_metadata does not change it. Use set_note_title to rename the note. [TITLE_FROM_FRONTMATTER]" });
  });

  it('updateNoteMetadata reports a skipped title, and none when the server skipped nothing', async () => {
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    fakeFetch(200, { success: true, title_skipped: 'frontmatter' });
    expect(await new NoesisClient('https://example.test', 'noe_x').updateNoteMetadata(1, { title: 'T', description: 'D' }))
      .toEqual({ ok: true, titleSkipped: 'frontmatter' });
    fakeFetch(200, { success: true });
    expect(await new NoesisClient('https://example.test', 'noe_x').updateNoteMetadata(1, { title: 'T' }))
      .toEqual({ ok: true, titleSkipped: null });
  });
});

describe('set_note_title', () => {
  const state = { reply: {} as unknown, fail: null as Error | null, calls: [] as Array<[string, ...unknown[]]> };
  const fake = fakeServer();
  beforeAll(async () => {
    const { registerNoteTitleTools } = await import('../src/tools/noteTitle.js');
    registerNoteTitleTools(fake.server as never, fakeClient(state) as never);
  });
  afterEach(() => {
    state.reply = {};
    state.fail = null;
    state.calls.length = 0;
  });
  const run = (args: Record<string, unknown>) => fake.handlers.get('set_note_title')!(args);

  it('takes a positive integer note id and a string title', () => {
    const schema = z.object(fake.schemas.get('set_note_title')!);
    expect(schema.safeParse({ note_id: 4908, title: 'New' }).success).toBe(true);
    for (const bad of [{ note_id: 0, title: 'x' }, { note_id: -1, title: 'x' }, { note_id: 1.5, title: 'x' }, { note_id: '7', title: 'x' }, { note_id: 7 }]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('says it is the way to rename, and that sync_notes brings the title to the local file', () => {
    const description = fake.descriptions.get('set_note_title')!;
    expect(description).toMatch(/Rename a note/);
    expect(description).toMatch(/frontmatter `title:`/);
    expect(description).toMatch(/first H1/);
    expect(description).toMatch(/The next sync_notes brings the new title to the local file/);
    expect(description).toMatch(/not a local edit of the file: sync_notes puts the cloud title back/);
    expect(description).toMatch(/regenerateMetadata: true/);
  });

  it('names the note, the old title, the new title and what changed', async () => {
    state.reply = { note: { id: 4908, old_title: 'BPLAT-25161: Old', title: 'BPLAT-25161: New', h1_changed: true, frontmatter_changed: true, unchanged: false } };
    const res = await run({ note_id: 4908, title: 'BPLAT-25161: New' });
    expect(state.calls).toEqual([['setNoteTitle', 4908, 'BPLAT-25161: New']]);
    expect(res.isError).toBeUndefined();
    expect(res.content[0].text).toContain('Renamed note 4908 from "BPLAT-25161: Old" to "BPLAT-25161: New"');
    expect(res.content[0].text).toContain('Changed: the title, the frontmatter title, the first H1.');
    expect(res.content[0].text).toContain('sync_notes');
  });

  it('lists only the places that changed', async () => {
    state.reply = { note: { id: 1, old_title: 'Old', title: 'New', h1_changed: false, frontmatter_changed: false, unchanged: false } };
    expect((await run({ note_id: 1, title: 'New' })).content[0].text).toContain('Changed: the title.');
  });

  it('says nothing was changed when the title already stands everywhere', async () => {
    state.reply = { note: { id: 4908, old_title: 'Same', title: 'Same', h1_changed: false, frontmatter_changed: false, unchanged: true } };
    const res = await run({ note_id: 4908, title: 'Same' });
    expect(res.content[0].text).toBe('Note 4908 already has the title "Same". Nothing was changed.');
  });

  it("returns the server's error as a tool error", async () => {
    state.fail = new Error("The note's frontmatter cannot be read or changed safely, so its title was not changed. [FRONTMATTER_UNPARSEABLE]");
    const res = await run({ note_id: 9, title: 'New' });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toBe("Could not rename note 9: The note's frontmatter cannot be read or changed safely, so its title was not changed. [FRONTMATTER_UNPARSEABLE]");
  });
});

describe('enhance_note_metadata with apply_suggestions', () => {
  const state = { reply: {} as unknown, fail: null as Error | null, calls: [] as Array<[string, ...unknown[]]> };
  const fake = fakeServer();
  beforeAll(async () => {
    const { registerTools } = await import('../src/tools/index.js');
    registerTools(fake.server as never, { client: fakeClient(state) as never });
  });
  afterEach(() => {
    state.reply = {};
    state.fail = null;
    state.calls.length = 0;
  });
  const run = (args: Record<string, unknown>) => fake.handlers.get('enhance_note_metadata')!(args);

  it('registers set_note_title next to it, and its description names set_note_title', () => {
    expect(fake.handlers.has('set_note_title')).toBe(true);
    expect(fake.descriptions.get('enhance_note_metadata')).toMatch(/to rename a note, use set_note_title/);
  });

  it("shows the server's error, never 'Note may not exist'", async () => {
    state.reply = { ok: false, error: "This note's title comes from its frontmatter, so enhance_note_metadata does not change it. Use set_note_title to rename the note. [TITLE_FROM_FRONTMATTER]" };
    const res = await run({ note_id: 4908, apply_suggestions: { title: 'New' } });
    expect(state.calls).toEqual([['updateNoteMetadata', 4908, { title: 'New' }]]);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toBe("Failed to update note 4908: This note's title comes from its frontmatter, so enhance_note_metadata does not change it. Use set_note_title to rename the note. [TITLE_FROM_FRONTMATTER]");
    expect(res.content[0].text).not.toContain('Note may not exist');
  });

  it('applies the other fields of a mixed call and says the title was not applied', async () => {
    state.reply = { ok: true, titleSkipped: 'frontmatter' };
    const res = await run({ note_id: 7, apply_suggestions: { title: 'Ignored', description: 'A new description of the note', keywords: ['a'] } });
    const text = res.content[0].text;
    expect(res.isError).toBeUndefined();
    expect(text).not.toContain('title: "Ignored"');
    expect(text).toContain('description: "A new description of the note');
    expect(text).toContain('keywords: [a]');
    expect(text).toContain("The title was not applied: this note's title comes from its frontmatter");
    expect(text).toContain('set_note_title');
  });

  it('lists the title when the server applied it', async () => {
    state.reply = { ok: true, titleSkipped: null };
    const text = (await run({ note_id: 7, apply_suggestions: { title: 'Applied' } })).content[0].text;
    expect(text).toContain('- title: "Applied"');
    expect(text).not.toContain('The title was not applied');
  });
});
