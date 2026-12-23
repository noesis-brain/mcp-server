/**
 * TOC marker tools (TCK-1913): get_section_markers and set_check_markers call the two note routes,
 * and their replies name every heading that changed, every one that did not and why, and the
 * server's own error.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { z } from 'zod';
import { registerSectionMarkerTools, sectionsUnder } from '../src/tools/sectionMarkers.js';
import { NoesisClient } from '../src/api/NoesisClient.js';

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

const realFetch = globalThis.fetch;
const seen: Array<{ req: string; auth: string | undefined; body: unknown }> = [];
let answer: { status: number; body: unknown } = { status: 200, body: {} };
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
  registerSectionMarkerTools(server as never, new NoesisClient('https://example.test', 'noe_x'));
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({
      req: `${init?.method} ${String(url)}`,
      auth: (init?.headers as Record<string, string>).Authorization,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = realFetch;
  };
});
afterEach(() => {
  seen.length = 0;
});

const call = async (name: string, args: Record<string, unknown>, body: unknown, status = 200) => {
  answer = { status, body };
  // The MCP server checks the arguments with the tool's schema and hands on what the schema keeps.
  const res = await handlers.get(name)!(schemas.get(name)!.parse(args));
  return { text: res.content[0].text, isError: res.isError };
};

const box = { id: 33, kind: 'checkbox', color: '#ec4899', size: 'small', shape: 'square', checked: true };
const NOTE = {
  note: { id: 7, title: 'Plan' },
  sections: [
    { id: 'intro', level: 2, text: 'Intro', markers: [] },
    { id: 'stories', level: 2, text: 'Stories', markers: [{ id: 1, kind: 'icon_marker', color: '#ef4444' }] },
    { id: 'epic-a', level: 3, text: 'Epic A', markers: [] },
    { id: 'story-1', level: 4, text: 'Story 1', markers: [{ id: 2, kind: 'icon_marker', color: '#ef4444' }, box] },
    { id: 'epic-b', level: 3, text: 'Epic B', markers: [{ ...box, id: 34, checked: false }] },
    { id: 'estimate', level: 2, text: 'Estimate', markers: [] },
  ],
  orphans: [
    { id: 'old-story', markers: [{ ...box, id: 5, color: '#92400e', checked: false }] },
    { id: 'older-story', markers: [{ id: 6, kind: 'highlight', color: '#f59e0b' }] },
  ],
};

describe('get_section_markers', () => {
  it('reads the route of the note, and lists each heading with its id and its markers', async () => {
    const { text, isError } = await call('get_section_markers', { note_id: 7 }, NOTE);
    expect(seen).toEqual([{ req: 'GET https://example.test/api/mcp/notes/7/section-markers', auth: 'Bearer noe_x', body: undefined }]);
    expect(isError).toBeUndefined();
    expect(text).toBe([
      'Note 7 "Plan": 6 headings. Each line: heading | id | markers.',
      '',
      '## Intro | intro',
      '## Stories | stories | icon_marker #ef4444',
      '### Epic A | epic-a',
      '#### Story 1 | story-1 | icon_marker #ef4444; check marker, ticked, #ec4899 small square',
      '### Epic B | epic-b | check marker, not ticked, #ec4899 small square',
      '## Estimate | estimate',
      '',
      'Markers whose heading is gone (renamed or removed). The page does not show them:',
      '- old-story | check marker, not ticked, #92400e small square',
      '- older-story | highlight #f59e0b',
    ].join('\n'));
  });

  it('takes a positive integer note id, and "under" as an optional id that is not empty', () => {
    const schema = schemas.get('get_section_markers')!;
    for (const good of [{ note_id: 7 }, { note_id: 7, under: 'stories' }]) expect(schema.parse(good)).toEqual(good);
    for (const bad of [{}, { note_id: 0 }, { note_id: -7 }, { note_id: 1.5 }, { note_id: '7' }, { note_id: 7, under: '' }, { note_id: 7, under: 3 }]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('"under" lists one heading and the headings below it, and no leftovers', async () => {
    const { text } = await call('get_section_markers', { note_id: 7, under: 'stories' }, NOTE);
    expect(text.split('\n')[0]).toBe('Note 7 "Plan": 4 headings of 6, from the id stories. Each line: heading | id | markers.');
    expect(text.split('\n').slice(2).map((l) => l.split(' | ')[1])).toEqual(['stories', 'epic-a', 'story-1', 'epic-b']);
  });

  it('says that a heading without an id cannot have a marker', async () => {
    const { text } = await call('get_section_markers', { note_id: 7 }, { note: { id: 7, title: null }, sections: [{ id: '', level: 2, text: '🎉', markers: [] }], orphans: [] });
    expect(text).toBe('Note 7 "": 1 heading. Each line: heading | id | markers.\n\n## 🎉 | (no id: it cannot have a marker)');
  });

  it('sectionsUnder stops at the next heading of the same or a higher level, and runs to the end for the last one', () => {
    const ids = (under: string) => sectionsUnder(NOTE.sections, under)?.map((s) => s.id);
    expect(ids('epic-a')).toEqual(['epic-a', 'story-1']);
    expect(ids('story-1')).toEqual(['story-1']);
    expect(ids('epic-b')).toEqual(['epic-b']);
    expect(ids('estimate')).toEqual(['estimate']);
    expect(ids('Stories')).toBeUndefined();
  });

  it('an unknown "under" is an error that names the id', async () => {
    expect(await call('get_section_markers', { note_id: 7, under: 'nope' }, NOTE)).toEqual({
      text: 'Note 7 has no heading with the id nope. Call get_section_markers without "under" to see every id.', isError: true,
    });
  });

  it("shows the server's error", async () => {
    expect(await call('get_section_markers', { note_id: 9 }, { error: 'Note not found' }, 404))
      .toEqual({ text: 'Could not read the section markers of note 9: Note not found', isError: true });
  });
});

describe('set_check_markers', () => {
  it('posts the action, the ids and the look, and names what changed and what did not', async () => {
    const { text, isError } = await call(
      'set_check_markers',
      { note_id: 7, action: 'add', sections: ['epic-a', 'epic-b', 'story-1'], color: '#ec4899', size: 'small', shape: 'square' },
      {
        note_id: 7, action: 'add',
        changed: [{ id: 'epic-a', text: 'Epic A' }, { id: 'epic-b', text: 'Epic B' }],
        unchanged: [{ id: 'story-1', text: 'Story 1', reason: 'has_check_marker' }],
      },
    );
    expect(seen).toEqual([{
      req: 'POST https://example.test/api/mcp/notes/7/check-markers', auth: 'Bearer noe_x',
      body: { action: 'add', sections: ['epic-a', 'epic-b', 'story-1'], color: '#ec4899', size: 'small', shape: 'square' },
    }]);
    expect(isError).toBeUndefined();
    expect(text).toBe([
      'Added a check marker to 2 headings of note 7:', '- Epic A | epic-a', '- Epic B | epic-b', '',
      'Not changed, 1 heading:', '- Story 1 | story-1 | has a check marker already', '',
      "Reload the note's page to see the change.",
    ].join('\n'));
  });

  it.each([
    ['tick', 'Ticked the check marker of 1 heading of note 7:'],
    ['untick', 'Unticked the check marker of 1 heading of note 7:'],
    ['remove', 'Removed the check marker of 1 heading of note 7:'],
  ])('%s: sends no look, says what it did, and names a heading that is gone by its id', async (action, first) => {
    const { text } = await call('set_check_markers', { note_id: 7, action, sections: ['old-story'] },
      { note_id: 7, action, changed: [{ id: 'old-story', text: null }], unchanged: [] });
    expect(seen[0].body).toEqual({ action, sections: ['old-story'] });
    expect(text).toBe([first, '- (its heading is gone) | old-story', '', "Reload the note's page to see the change."].join('\n'));
  });

  it('says that nothing was changed, with each reason, and asks for no reload', async () => {
    const reasons = ['has_check_marker', 'no_check_marker', 'already_ticked', 'already_unticked', 'something_new'];
    const { text } = await call('set_check_markers', { note_id: 7, action: 'tick', sections: ['a'] },
      { note_id: 7, action: 'tick', changed: [], unchanged: reasons.map((reason, i) => ({ id: `s${i}`, text: `S${i}`, reason })) });
    expect(text).toBe([
      'Nothing was changed in note 7.', '', 'Not changed, 5 headings:',
      '- S0 | s0 | has a check marker already', '- S1 | s1 | has no check marker', '- S2 | s2 | is ticked already', '- S3 | s3 | is not ticked', '- S4 | s4 | something_new',
    ].join('\n'));
  });

  it('tells two headings with the same text apart by their ids', async () => {
    const { text } = await call('set_check_markers', { note_id: 7, action: 'add', sections: ['summary', 'summary-1'] }, {
      note_id: 7, action: 'add', changed: [{ id: 'summary-1', text: 'Summary' }], unchanged: [{ id: 'summary', text: 'Summary', reason: 'has_check_marker' }],
    });
    expect(text.split('\n').filter((l) => l.startsWith('- '))).toEqual(['- Summary | summary-1', '- Summary | summary | has a check marker already']);
  });

  it("shows the server's error and its code", async () => {
    const { text, isError } = await call('set_check_markers', { note_id: 7, action: 'add', sections: ['nope'] }, {
      error: 'The note has no heading with this id: nope. Nothing was changed.', error_code: 'UNKNOWN_SECTIONS', details: { unknown: ['nope'] },
    }, 400);
    expect(isError).toBe(true);
    expect(text).toBe('Could not change the check markers of note 7: The note has no heading with this id: nope. Nothing was changed. [UNKNOWN_SECTIONS] {"unknown":["nope"]}');
  });

  it('takes the four actions, 1 to 200 ids and the known looks only', () => {
    const schema = schemas.get('set_check_markers')!;
    const ok = { note_id: 7, action: 'add', sections: ['a'], color: '#ec4899', size: 'small', shape: 'circle' };
    for (const good of [
      ok, { note_id: 7, action: 'tick', sections: ['a'] }, { ...ok, action: 'untick' }, { ...ok, action: 'remove' }, { ...ok, sections: Array(200).fill('a') },
      { ...ok, size: 'normal' }, { ...ok, size: 'large' }, { ...ok, shape: 'square' },
    ]) {
      // Equal, so no field is dropped on its way to the server.
      expect(schema.parse(good)).toEqual(good);
    }
    for (const bad of [
      { ...ok, note_id: 0 }, { ...ok, note_id: 1.5 }, { ...ok, action: 'toggle' }, { ...ok, sections: [] }, { ...ok, sections: Array(201).fill('a') },
      { ...ok, sections: 'a' }, { ...ok, sections: [''] }, { ...ok, color: 7 }, { ...ok, size: 'tiny' }, { ...ok, shape: 'star' }, { note_id: 7, sections: ['a'] },
    ]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad).slice(0, 90)).toBe(false);
    }
  });
});

describe('what Claude Code reads before it calls the tools', () => {
  it('the write tool says what add leaves alone, when to remove, and that an open page needs a reload', () => {
    const text = descriptions.get('set_check_markers')!;
    expect(text).toMatch(/leaves a heading that has one as it is/);
    expect(text).toMatch(/use it only when the user asks for it/);
    expect(text).toMatch(/All other markers stay as they are/);
    expect(text).toMatch(/shows the change after a reload/);
    expect(text).toMatch(/copy the color, size and shape that get_section_markers shows/);
  });

  it('the server registers both tools', async () => {
    const names: string[] = [];
    const { registerTools } = await import('../src/tools/index.js');
    registerTools({ tool: (name: string) => names.push(name) } as never, { client: {} as never });
    expect(names.filter((n) => n.endsWith('_markers'))).toEqual(['get_section_markers', 'set_check_markers']);
  });
});
