/**
 * Note title tools (TCK-1987): set_note_title renames a note in the Noesis cloud.
 *
 * A note's title lives in three places: the title column, the frontmatter `title:` and the first
 * H1. The server (PUT /api/mcp/notes/:id/title) writes all three and changes nothing else, and it
 * records the change as an edit made online. So the next sync_notes on any computer pulls the new
 * title into the local file. A local edit of the title is not the way to rename: a sync puts the
 * cloud title back.
 *
 * enhance_note_metadata never changes a frontmatter title (an AI suggestion must not overwrite
 * one); metadataUpdateReply words its answer, so it says when and why the title was skipped.
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { NoesisClient, MetadataUpdateResult } from '../api/NoesisClient.js';

const SET_NOTE_TITLE_DESCRIPTION =
  'Rename a note: set its title in the Noesis cloud. The server writes the new title into the ' +
  "note's title, its frontmatter `title:` (when it has one) and its first H1, and changes nothing " +
  'else. The next sync_notes brings the new title to the local file on every computer. Use this ' +
  'tool to rename a note, not a local edit of the file: sync_notes puts the cloud title back over a ' +
  'local edit. A sync_notes call with regenerateMetadata: true may still replace the title with an ' +
  'AI title. The title must be one line, at most 500 characters.';

export function registerNoteTitleTools(server: McpServer, client: NoesisClient): void {
  server.tool(
    'set_note_title',
    SET_NOTE_TITLE_DESCRIPTION,
    {
      note_id: z.number().int().positive().describe('The ID of the note to rename'),
      title: z.string().describe('The new title: one line, at most 500 characters'),
    },
    async ({ note_id, title }) => {
      try {
        const { note } = await client.setNoteTitle(note_id, title);
        if (note.unchanged) {
          return { content: [{ type: 'text' as const, text: `Note ${note_id} already has the title "${note.title}". Nothing was changed.` }] };
        }
        const places = ['the title'];
        if (note.frontmatter_changed) places.push('the frontmatter title');
        if (note.h1_changed) places.push('the first H1');
        const text =
          `✅ Renamed note ${note_id} from "${note.old_title ?? ''}" to "${note.title}".\n\n` +
          `Changed: ${places.join(', ')}.\n` +
          "Run sync_notes on the note's file to bring the new title to this computer's copy.";
        return { content: [{ type: 'text' as const, text }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { content: [{ type: 'text' as const, text: `Could not rename note ${note_id}: ${message}` }], isError: true };
      }
    },
  );
}

export interface MetadataSuggestions {
  title?: string;
  description?: string;
  keywords?: string[];
  aliases?: string[];
}

/** The answer of enhance_note_metadata after it applied suggestions. */
export function metadataUpdateReply(
  noteId: number,
  applied: MetadataSuggestions,
  result: MetadataUpdateResult,
): { content: Array<{ type: 'text'; text: string }>; isError?: boolean } {
  if (!result.ok) {
    return { content: [{ type: 'text', text: `Failed to update note ${noteId}: ${result.error}` }], isError: true };
  }
  const updates: string[] = [];
  if (applied.title && !result.titleSkipped) updates.push(`title: "${applied.title}"`);
  if (applied.description) updates.push(`description: "${applied.description.substring(0, 50)}..."`);
  if (applied.keywords?.length) updates.push(`keywords: [${applied.keywords.join(', ')}]`);
  if (applied.aliases?.length) updates.push(`aliases: [${applied.aliases.join(', ')}]`);
  let text = `✅ **Metadata updated for note ${noteId}**\n\nUpdates applied:\n${updates.map(u => `- ${u}`).join('\n')}\n\n_The FTS vector will be automatically regenerated on next search._`;
  if (result.titleSkipped) {
    text += "\n\nThe title was not applied: this note's title comes from its frontmatter, and a metadata suggestion never overwrites it. To rename the note, use `set_note_title`.";
  }
  return { content: [{ type: 'text', text }] };
}
