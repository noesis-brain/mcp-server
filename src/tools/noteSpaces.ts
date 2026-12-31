/**
 * Note spaces (TCK-2190). Every note is in one space of its owner, and each space can say what it is for. Claude
 * reads those descriptions to choose the space of a new note. A locked space does not exist for these tools, and no
 * tool creates, renames or deletes a space.
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { NoesisClient } from '../api/NoesisClient.js';

/** The longest description, counted in characters (the server says the same). */
const DESCRIPTION_MAX = 2000;

/** A note space as a tool names it: its id, its name (case does not matter) or "default". */
const NOTE_SPACE_REF = z
  .union([z.string().min(1).max(60), z.number().int().positive()])
  .describe('A note space: its id (a number), its name (case does not matter), or "default" for the default space. A space whose name is "Default" is found by that name first');

const NOTE_ID = z.number().int().min(1).max(2147483647);

/** A name of only dots. A URL drops it from a path, so it cannot be a part of one. */
const DOTS = /^\s*\.{1,2}\s*$/;

/**
 * A space for a URL path. Text goes as given. A number is an id, but the server reads text as a name first (a space
 * may be named "7"), so the id becomes that space's exact name, which is unique. A space whose name is only dots is
 * named by its id. When another space has those digits as its name, no path can name the first one, and the call is
 * refused.
 */
export async function noteSpaceRefText(client: NoesisClient, ref: string | number): Promise<string> {
  const dots = typeof ref === 'string' && DOTS.test(ref);
  if (typeof ref === 'string' && !dots) return ref;
  const { spaces = [] } = await client.noteSpaces();
  const found = spaces.find((s) => (dots ? s.name === String(ref).trim() : s.id === ref));
  if (!found) throw new Error(`No note space ${typeof ref === 'number' ? `with id ${ref}` : `named "${ref}"`} [SPACE_NOT_FOUND]`);
  if (!DOTS.test(found.name)) return found.name;
  const id = String(found.id);
  if (spaces.some((s) => s.name === id)) {
    throw new Error(`The space "${found.name}" cannot be named here, because another space is named "${id}". Rename one of the two. [SPACE_AMBIGUOUS]`);
  }
  return id;
}

const jsonText = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
const errText = (error: unknown) => ({
  content: [{ type: 'text' as const, text: `Error: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true,
});

export function registerNoteSpaceTools(server: McpServer, client: NoesisClient): void {
  server.tool(
    'list_note_spaces',
    'List your note spaces: the default space first, then the others in their display order, each with its id, name, description (what it is for), folder_rule, is_default and note_count (your own notes). Every note is in exactly one space, and a new note goes to the default space unless a folder rule places it. A locked space is not listed. Read this to choose the space of a new note.',
    {},
    async () => {
      try {
        return jsonText(await client.noteSpaces());
      } catch (error) {
        return errText(error);
      }
    },
  );

  server.tool(
    'set_note_space_description',
    'Write what a note space is for, at most 2000 characters. Claude reads it to choose the space of a new note, so say which notes belong there. null or "" clears it. Nothing else of a space can be changed here.',
    {
      space: NOTE_SPACE_REF,
      description: z
        .string()
        .refine((s) => Array.from(s.trim()).length <= DESCRIPTION_MAX, `a description has at most ${DESCRIPTION_MAX} characters`)
        .nullable()
        .describe('What the space is for; null or "" clears it'),
    },
    async (args) => {
      try {
        return jsonText(await client.describeNoteSpace(await noteSpaceRefText(client, args.space), args.description));
      } catch (error) {
        return errText(error);
      }
    },
  );

  server.tool(
    'move_notes_to_space',
    'Move your notes into a note space, at most 200 at once. All or nothing: one note that cannot move stops every move. A move changes only the space of a note. Errors: SPACE_NOT_FOUND, NOT_FOUND (a note is not yours), SPACE_LOCKED (a note is in a locked space).',
    {
      space: NOTE_SPACE_REF.describe('The target space (its id, its name, or "default")'),
      note_ids: z.array(NOTE_ID).min(1).max(200).describe('The ids of the notes to move'),
    },
    async (args) => {
      try {
        return jsonText(await client.moveNotesToSpace(args.space, args.note_ids));
      } catch (error) {
        return errText(error);
      }
    },
  );

  server.tool(
    'list_space_notes',
    'List your own notes of one note space, a page at a time: id, title, description, keywords, relative_path and source (a captured session or a quick note has one). When next_after is not null, pass it as after to get the next page. Moving the listed notes away does not shift the next page.',
    {
      space: NOTE_SPACE_REF,
      after: z.number().int().min(0).max(2147483647).optional().describe('The next_after of the page before'),
      limit: z.number().int().min(1).max(100).optional().describe('Notes per page, 50 when left out'),
    },
    async (args) => {
      try {
        const space = await noteSpaceRefText(client, args.space);
        return jsonText(await client.listSpaceNotes(space, { after: args.after, limit: args.limit }));
      } catch (error) {
        return errText(error);
      }
    },
  );
}
