/**
 * The space check (TCK-2190). A tool that creates a note or a ticket where no rule and no argument chose a space
 * adds this block to its answer: the new items, the user's spaces with what each is for, and what to do when another
 * space fits better. Claude then moves the item and tells the user. The server makes no choice of its own.
 *
 * A check never fails the tool that asks for it: the item is created already.
 */
import type { NoesisClient } from '../api/NoesisClient.js';

/** The most new notes one answer lists. */
export const CHECKED_NOTES_MAX = 20;

/** The most characters of one description in the block; list_note_spaces and backlog_spaces give the whole text. */
const DESCRIPTION_SHOWN = 300;

/** A new note that no folder rule placed, as the server flags it. */
export interface UnsortedNote {
  id: number;
  file: string;
}

/** Adds the note of an upsert answer to the list when the server asks for a space. */
export function collectUnsorted(
  list: UnsortedNote[],
  pushed: { space_unsorted?: boolean; note_id?: number } | undefined,
  file: string,
): void {
  if (pushed?.space_unsorted && typeof pushed.note_id === 'number') list.push({ id: pushed.note_id, file });
}

interface ListedSpace {
  name: string;
  description: string | null;
  is_default: boolean;
}

/** One line of text: a description may hold line breaks. */
const oneLine = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > DESCRIPTION_SHOWN ? `${chars.slice(0, DESCRIPTION_SHOWN).join('')}…` : flat;
};

const spaceLines = (spaces: ListedSpace[]) =>
  spaces
    .map((s) => `- ${oneLine(s.name)}${s.is_default ? ' (default)' : ''}: ${s.description?.trim() ? oneLine(s.description) : 'no description'}`)
    .join('\n');

/** The block for new notes, or '' when there is nothing to ask: no new note, or fewer than two open spaces. */
export async function noteSpaceCheck(client: NoesisClient, notes: UnsortedNote[]): Promise<string> {
  if (notes.length === 0) return '';
  try {
    const { spaces } = await client.noteSpaces();
    if (spaces.length < 2) return '';
    const listed = notes.slice(0, CHECKED_NOTES_MAX).map((n) => `- #${n.id} ${n.file}`);
    const more = notes.length - listed.length;
    if (more > 0) listed.push(`… and ${more} more. /noesis-sort-spaces sorts them.`);
    return (
      '\n\n🗂 **Space check:** no folder rule placed these new notes, so they are in the default space.\n' +
      `${listed.join('\n')}\n\n**Your note spaces, with what each is for:**\n${spaceLines(spaces)}\n\n` +
      'When another space fits a note better, move it there with move_notes_to_space and tell the user which space it is in. Otherwise leave it.\n'
    );
  } catch {
    return '';
  }
}

/**
 * The block for a ticket created without a space, or '' when there is nothing to ask. The built-in space for note
 * requests is no choice: Noesis itself puts tickets there.
 */
export async function ticketSpaceCheck(client: NoesisClient, ticketKey: string): Promise<string> {
  try {
    const { spaces = [] } = (await client.backlogSpaces()) as { spaces?: Array<ListedSpace & { system_key?: string | null }> };
    const open = spaces.filter((s) => !s.system_key);
    if (open.length < 2) return '';
    return (
      `🗂 **Space check:** ${ticketKey} is in the default Jot space, because no space was named.\n\n` +
      `**Your Jot spaces, with what each is for:**\n${spaceLines(open)}\n\n` +
      'When another space fits the ticket better, move it there with backlog_move_tickets and tell the user which space it is in. Otherwise leave it.'
    );
  } catch {
    return '';
  }
}
