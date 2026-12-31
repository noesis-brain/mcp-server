/**
 * Mark tools (TCK-2185): get_note_marks, add_note_marks and remove_note_marks let Claude Code mark a
 * note as a reader does: highlight, underline, circle, box and comment on quoted words, and marks on
 * the headings of the contents list.
 *
 * A mark on text is anchored in the text of the drawn page, so add_note_marks reads the note from the
 * server, finds each quote in it (noteAnchor.ts) and sends ready anchors. The server checks that the
 * note did not change in between.
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AddNoteMarksResult, NoesisClient, NoteMarksResult, RemoveNoteMarksResult, ToolTextMark } from '../api/NoesisClient.js';
import { findAnchor, noteSegments, paragraphHashes } from './noteAnchor.js';

const TYPES = ['highlight', 'underline', 'circle', 'rectangle', 'text_note'] as const;
const HEADING_TYPES = ['highlight', 'underline', 'circle', 'rectangle'] as const;

const GET_DESCRIPTION =
  "List the marks on a note's text and the markers on the headings of its contents list, each with its id. " +
  'It says which ones add_note_marks made, and whether the user has changed them. Read it before add_note_marks, ' +
  'which takes the heading ids.';

const ADD_DESCRIPTION =
  'Mark a note as a good reader does: highlight, underline, circle or box words of the note, add a short comment ' +
  'on them (text_note), or mark headings of its contents list. Each mark names the words as they read on the page ' +
  '(copy them without Markdown), and they must be in one paragraph, list item, heading or table cell. When the ' +
  'same words are there more than once, quote more of them, or give "before" or "after": words next to them in ' +
  'the same paragraph. ' +
  'Words in code blocks, formulas and pictures cannot be marked. A refused quote is reported with the reason, ' +
  'and nothing is saved for it. A mark that is there already is not added again. Use dry_run first. ' +
  'The user sees the marks in the web app and can change or remove each one; a page that is open needs a reload.';

const REMOVE_DESCRIPTION =
  'Remove the marks that add_note_marks made on a note: all of them, or the ids that you name. A mark that the ' +
  'user made is never removed, and neither is one of these marks that the user changed.';

const REASONS: Record<string, string> = {
  empty: 'the quote is empty',
  not_found: 'these words are not in one paragraph, list item, heading or table cell of the page',
  ambiguous: 'these words are on the page more than once: quote more words, or give "before" or "after"',
  already_marked: 'there is such a mark there already',
  unknown_heading: 'the note has no heading with this id',
};

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
const short = (text: string): string => (text.length > 70 ? `${text.slice(0, 69)}…` : text).replace(/\s+/g, ' ');
const who = (m: { source: string; edited?: boolean }): string => {
  if (m.source === 'claude') return m.edited ? 'by the tool, changed by the user' : 'by the tool';
  return m.source === 'ai_skim' ? 'suggested by Skim-Read' : 'by the user';
};

export interface MarkRequest {
  quote: string;
  type: (typeof TYPES)[number];
  before?: string;
  after?: string;
  comment?: string;
  color?: string;
}

export function formatNoteMarks(result: NoteMarksResult): string {
  const lines = [`Note ${result.note.id} "${result.note.title ?? ''}".`, '', `${count(result.marks.length, 'mark')} on the text:`];
  for (const m of result.marks) lines.push(`- id ${m.id} | ${m.type} | "${short(m.anchor_text)}"${m.comment ? ` | ${short(m.comment)}` : ''} | ${who(m)}`);
  lines.push('', 'Headings (heading | id | markers):');
  for (const h of result.headings) {
    const markers = h.markers.map((m) => `${m.kind} (id ${m.id}, ${who(m)})`).join('; ');
    lines.push(`${'#'.repeat(h.level)} ${h.text} | ${h.id || '(no id: it cannot have a marker)'}${markers ? ` | ${markers}` : ''}`);
  }
  return lines.join('\n');
}

export interface Refused {
  quote: string;
  reason: string;
  matches?: Array<{ before: string; after: string }>;
}

export function formatAddedMarks(noteId: number, sent: MarkRequest[], refused: Refused[], result: AddNoteMarksResult | null, dryRun = false): string {
  const added = result?.added ?? [];
  const headingsAdded = result?.headings_added ?? [];
  const verb = (result?.dry_run ?? dryRun) ? 'Would add' : 'Added';
  const lines = [`${verb} ${count(added.length, 'mark')} and ${count(headingsAdded.length, 'heading marker')} on note ${noteId}.`];
  for (const a of added) lines.push(`- ${a.type}: "${short(sent[a.index].quote)}"`);
  for (const h of headingsAdded) lines.push(`- ${h.type} on the heading ${h.id}`);
  const skipped = [
    ...refused.map((r) => {
      const places = r.matches?.map((m) => `…${m.before}[ ]${m.after}…`).join(' or ');
      return `- "${short(r.quote)}": ${REASONS[r.reason] ?? r.reason}${places ? ` (${places})` : ''}`;
    }),
    ...(result?.skipped ?? []).map((s) => `- "${short(sent[s.index].quote)}": ${REASONS[s.reason] ?? s.reason}`),
    ...(result?.headings_skipped ?? []).map((h) => `- heading ${h.id} (${h.type}): ${REASONS[h.reason] ?? h.reason}`),
  ];
  if (skipped.length > 0) lines.push('', `Not added, ${skipped.length}:`, ...skipped);
  if (result && !result.dry_run && added.length + headingsAdded.length > 0) lines.push('', "Reload the note's page to see the marks.");
  return lines.join('\n');
}

export function formatRemovedMarks(result: RemoveNoteMarksResult): string {
  const { removed, kept_edited: kept } = result;
  const lines = [`Removed ${count(removed.marks, 'mark')} and ${count(removed.headings, 'heading marker')} from note ${result.note_id}.`];
  if (kept.marks.length + kept.headings.length > 0) {
    lines.push(`Kept, because the user changed them: marks ${kept.marks.join(', ') || 'none'}; heading markers ${kept.headings.join(', ') || 'none'}.`);
  }
  return lines.join('\n');
}

/** Reads the note, anchors each quote and sends the anchors. A note that changed in between is read once more. */
export async function addMarks(
  client: NoesisClient,
  noteId: number,
  marks: MarkRequest[],
  headings: Array<{ id: string; type: (typeof HEADING_TYPES)[number]; color?: string }>,
  dryRun: boolean,
): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const read = await client.getNoteMarks(noteId);
    const segments = noteSegments(read.note.content);
    const refused: Refused[] = [];
    const ready: ToolTextMark[] = [];
    const sent: MarkRequest[] = [];
    for (const mark of marks) {
      if ((mark.type === 'text_note') !== !!mark.comment?.trim()) {
        refused.push({ quote: mark.quote, reason: 'a text_note needs a comment, and no other type takes one' });
        continue;
      }
      const found = findAnchor(read.note.content, mark, segments);
      if (!found.ok) {
        refused.push({ quote: mark.quote, reason: found.reason, matches: found.matches });
        continue;
      }
      sent.push(mark);
      ready.push({ type: mark.type, ...found.anchor, ...(mark.comment ? { comment: mark.comment } : {}), ...(mark.color ? { color: mark.color } : {}) });
    }
    if (ready.length === 0 && headings.length === 0) return formatAddedMarks(noteId, sent, refused, null, dryRun);
    try {
      const result = await client.addNoteMarks(noteId, {
        note_hash: read.note.hash,
        dry_run: dryRun,
        ...(ready.length > 0 ? { marks: ready, paragraphs: paragraphHashes(segments) } : {}),
        ...(headings.length > 0 ? { headings } : {}),
      });
      return formatAddedMarks(noteId, sent, refused, result);
    } catch (error) {
      if (attempt > 0 || (error as { code?: string }).code !== 'NOTE_CHANGED') throw error;
    }
  }
}

const failed = (what: string, noteId: number, error: unknown) => ({
  content: [{ type: 'text' as const, text: `Could not ${what} note ${noteId}: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true,
});

export function registerNoteMarkTools(server: McpServer, client: NoesisClient): void {
  const noteId = z.number().int().positive().describe('The ID of the note');
  const color = z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('# and 6 hex digits; leave it out for the usual color of the type');

  server.tool('get_note_marks', GET_DESCRIPTION, { note_id: noteId }, async ({ note_id }) => {
    try {
      return { content: [{ type: 'text' as const, text: formatNoteMarks(await client.getNoteMarks(note_id)) }] };
    } catch (error) {
      return failed('read the marks of', note_id, error);
    }
  });

  server.tool(
    'add_note_marks',
    ADD_DESCRIPTION,
    {
      note_id: noteId,
      marks: z
        .array(
          z.object({
            quote: z.string().min(1).max(2000).describe('The words to mark, as they read on the page'),
            type: z.enum(TYPES),
            before: z.string().max(500).optional().describe('Words just before the quote, to name one of several places'),
            after: z.string().max(500).optional().describe('Words just after the quote'),
            comment: z.string().max(1000).optional().describe('For text_note only: the comment, short'),
            color,
          }),
        )
        .max(100)
        .optional(),
      headings: z
        .array(z.object({ id: z.string().min(1).describe('A heading id from get_note_marks'), type: z.enum(HEADING_TYPES), color }))
        .max(50)
        .optional(),
      dry_run: z.boolean().optional().describe('true: say what would be added and what is refused, and write nothing'),
    },
    async ({ note_id, marks, headings, dry_run }) => {
      try {
        if (!marks?.length && !headings?.length) return failed('mark', note_id, 'name at least one mark or heading');
        return { content: [{ type: 'text' as const, text: await addMarks(client, note_id, marks ?? [], headings ?? [], dry_run === true) }] };
      } catch (error) {
        return failed('mark', note_id, error);
      }
    },
  );

  server.tool(
    'remove_note_marks',
    REMOVE_DESCRIPTION,
    {
      note_id: noteId,
      mark_ids: z.array(z.number().int().positive()).max(1000).optional().describe('Ids of marks on the text; leave both lists out to remove all'),
      heading_mark_ids: z.array(z.number().int().positive()).max(1000).optional().describe('Ids of heading markers'),
    },
    async ({ note_id, ...named }) => {
      try {
        return { content: [{ type: 'text' as const, text: formatRemovedMarks(await client.removeNoteMarks(note_id, named)) }] };
      } catch (error) {
        return failed('remove the marks of', note_id, error);
      }
    },
  );
}
