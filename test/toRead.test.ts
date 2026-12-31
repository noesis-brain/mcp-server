/** The "To read" flag in list_notes, update_signals and get_note (TCK-2191). The server's column is is_flagged. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { registerTools } from '../src/tools/index.js';
import { NoesisClient } from '../src/api/NoesisClient.js';

type Result = { content: Array<{ text: string }>; isError?: boolean };
type Handler = (args: Record<string, unknown>) => Promise<Result>;
type Shape = Record<string, { safeParse: (v: unknown) => { success: boolean } }>;

function toolsOf(client: Record<string, unknown>) {
  const handlers = new Map<string, Handler>();
  const shapes = new Map<string, Shape>();
  const server = { tool: (name: string, _d: string, shape: Shape, handler: Handler) => { shapes.set(name, shape); handlers.set(name, handler); } };
  registerTools(server as never, { client: client as never });
  return { call: (name: string, args: Record<string, unknown>) => handlers.get(name)!(args), shapes };
}

const flagged = { id: 41, title: 'HTTPS', points: 0, is_favorite: true, is_flagged: true, file_path: '~/a.md' };
const plain = { id: 7, title: 'DNS', points: 0, is_favorite: false, is_flagged: false, file_path: '~/b.md' };

describe('list_notes with to_read', () => {
  it('asks for the flagged notes and marks each one', async () => {
    const listNotes = vi.fn(async () => [flagged]);
    const { call } = toolsOf({ listNotes, getRecentNotes: vi.fn() });
    const out = await call('list_notes', { to_read: true });
    expect(listNotes).toHaveBeenCalledWith({ limit: 20, root: undefined, catalog: undefined, to_read: true });
    expect(out.content[0].text).toBe('Notes to read (1):\n\n1. [To read] ⭐ **HTTPS** (ID: 41)\n   ~/a.md');
  });

  it('keeps the filter for the recent notes', async () => {
    const getRecentNotes = vi.fn(async () => [flagged]);
    const { call } = toolsOf({ listNotes: vi.fn(), getRecentNotes });
    const out = await call('list_notes', { recent: 3, to_read: true, limit: 5 });
    expect(getRecentNotes).toHaveBeenCalledWith(3, 5, true);
    expect(out.content[0].text.split('\n')[0]).toBe('Notes to read modified in the last 3 days (1):');
  });

  it('marks only the flagged note in a list without the filter', async () => {
    const { call } = toolsOf({ listNotes: async () => [flagged, plain] });
    const text = (await call('list_notes', {})).content[0].text;
    expect(text).toContain('Notes (2):');
    expect(text).toContain('1. [To read] ⭐ **HTTPS**');
    expect(text).toContain('2. **DNS**');
  });
});

describe('update_signals with to_read', () => {
  it('sends the flag as is_flagged, true or false, and says what it did', async () => {
    const updateNoteSignals = vi.fn(async () => true);
    const { call } = toolsOf({ updateNoteSignals });
    expect((await call('update_signals', { note_id: 7, to_read: true })).content[0].text).toBe('Updated note 7: to read: Yes');
    expect(updateNoteSignals).toHaveBeenLastCalledWith(7, { is_favorite: undefined, points: undefined, is_flagged: true });
    expect((await call('update_signals', { note_id: 7, to_read: false })).content[0].text).toBe('Updated note 7: to read: No');
    expect(updateNoteSignals).toHaveBeenLastCalledWith(7, { is_favorite: undefined, points: undefined, is_flagged: false });
  });

  it('leaves the flag out when only another signal changes, so the server keeps it', async () => {
    const updateNoteSignals = vi.fn<(id: number, signals: Record<string, unknown>) => Promise<boolean>>(async () => true);
    const { call } = toolsOf({ updateNoteSignals });
    for (const args of [{ is_favorite: true }, { is_favorite: false }, { points: 0 }]) {
      const out = await call('update_signals', { note_id: 7, ...args });
      expect(out.content[0].text, JSON.stringify(args)).not.toContain('to read');
      expect(updateNoteSignals.mock.lastCall![1].is_flagged, JSON.stringify(args)).toBeUndefined();
    }
  });

  it('asks for at least one signal, and says when the server refuses', async () => {
    const updateNoteSignals = vi.fn(async () => false);
    const { call } = toolsOf({ updateNoteSignals });
    const none = await call('update_signals', { note_id: 7 });
    expect([none.isError, none.content[0].text]).toEqual([true, 'At least one of is_favorite, points or to_read is required.']);
    expect(updateNoteSignals).not.toHaveBeenCalled();
    expect((await call('update_signals', { note_id: 7, to_read: true })).isError).toBe(true);
  });

  it('takes only true or false', () => {
    const { shapes } = toolsOf({});
    for (const name of ['update_signals', 'list_notes']) {
      const rule = shapes.get(name)!.to_read;
      expect([rule.safeParse(true).success, rule.safeParse('true').success, rule.safeParse(undefined).success]).toEqual([true, false, true]);
    }
  });
});

describe('get_note shows the flag', () => {
  const read = async (note: Record<string, unknown>) =>
    (await toolsOf({ getNote: async () => ({ id: 41, title: 'HTTPS', content: 'body', ...note }) }).call('get_note', { id: 41 })).content[0].text;

  it('among the signals of a flagged note, and not for another note', async () => {
    expect(await read({ is_flagged: true })).toContain('**Signals:** to read');
    expect(await read({ is_flagged: false })).not.toContain('to read');
  });
});

describe('the client sends the filter', () => {
  afterEach(() => vi.restoreAllMocks());

  it('as to_read=true, and only when it is asked for', async () => {
    const client = new NoesisClient('https://example.invalid', 'noe_test');
    const request = vi.spyOn(client as unknown as { request: (m: string, p: string) => Promise<unknown> }, 'request').mockResolvedValue({ notes: [] });
    await client.listNotes({ limit: 3, to_read: true });
    await client.listNotes({ limit: 3, to_read: false });
    await client.getRecentNotes(2, 4, true);
    await client.getRecentNotes(2, 4);
    expect(request.mock.calls.map((c) => c[1])).toEqual([
      '/api/mcp/notes?limit=3&to_read=true',
      '/api/mcp/notes?limit=3',
      '/api/mcp/notes?recent=2&limit=4&to_read=true',
      '/api/mcp/notes?recent=2&limit=4',
    ]);
  });
});
