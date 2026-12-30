/** list_notes prints the number of each note (TCK-2152): get_reading_signals takes only numbers, so a skill can find the pinned ones. */
import { describe, it, expect } from 'vitest';
import { registerTools } from '../src/tools/index.js';

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;

describe('list_notes', () => {
  it('gives title, signs, number and path of each note', async () => {
    const tools = new Map<string, Handler>();
    const notes = [
      { id: 41, title: 'HTTPS', points: 120, is_favorite: true, file_path: '~/Noesis/study/https.md' },
      { id: 7, title: '', points: 0, is_favorite: false, file_path: '~/Noesis/x.md' },
    ];
    const server = { tool: (name: string, _d: string, _s: unknown, handler: Handler) => tools.set(name, handler) };
    registerTools(server as never, { client: { listNotes: async () => notes, getRecentNotes: async () => notes.slice(1) } as never });
    expect((await tools.get('list_notes')!({})).content[0].text).toBe('Notes (2):\n\n1. ⭐ **HTTPS** [120 pts] (ID: 41)\n   ~/Noesis/study/https.md\n\n2. **Untitled** (ID: 7)\n   ~/Noesis/x.md');
    expect((await tools.get('list_notes')!({ recent: 3 })).content[0].text).toBe('Notes modified in the last 3 days (1):\n\n1. **Untitled** (ID: 7)\n   ~/Noesis/x.md');
  });
});
