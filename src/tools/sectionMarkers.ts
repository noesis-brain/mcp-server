/**
 * TOC marker tools (TCK-1913): get_section_markers lists a note's headings with their ids and
 * markers, and set_check_markers adds, ticks, unticks or removes check markers (tick boxes) on them.
 *
 * Section markers live in the database under the heading's id, not in the note's text, so a local
 * edit of the file cannot make one. The server computes the ids (GET /api/mcp/notes/:id/section-markers)
 * and changes only check markers (POST /api/mcp/notes/:id/check-markers): the icons, highlights and
 * other markers that the user put on a heading stay as they are.
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CheckMarkerAction, CheckMarkersResult, MarkedSection, NoesisClient, SectionMarker, SectionMarkersResult } from '../api/NoesisClient.js';

const GET_SECTION_MARKERS_DESCRIPTION =
  "List the headings of a note's table of contents (TOC), each with its id and its markers. A check " +
  'marker (a tick box on the TOC item and on the heading) shows its color, size, shape and whether it ' +
  'is ticked; any other marker shows only its kind and color. Markers whose heading is gone are listed ' +
  'at the end. Read this before set_check_markers, which takes the heading ids.';

const SET_CHECK_MARKERS_DESCRIPTION =
  "Add, tick, untick or remove check markers (tick boxes) on the headings of a note's table of contents " +
  '(TOC). They are stored in the Noesis database, not in the note text, so no sync is needed. "add" gives ' +
  'each named heading one unticked box, and leaves a heading that has one as it is. "tick", "untick" and ' +
  '"remove" change only the boxes of the named headings; "remove" also removes a box that the user added ' +
  'by hand, so use it only when the user asks for it. All other markers stay as they are. To match the ' +
  "user's own boxes, copy the color, size and shape that get_section_markers shows. An id that is not in " +
  'the note is an error, and then nothing is changed. A note page that is open shows the change after a reload.';

const ACTION_WORDS: Record<CheckMarkerAction, string> = {
  add: 'Added a check marker to',
  tick: 'Ticked the check marker of',
  untick: 'Unticked the check marker of',
  remove: 'Removed the check marker of',
};

const REASON_WORDS: Record<string, string> = {
  has_check_marker: 'has a check marker already',
  no_check_marker: 'has no check marker',
  already_ticked: 'is ticked already',
  already_unticked: 'is not ticked',
};

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

function markerText(m: SectionMarker): string {
  if (m.kind !== 'checkbox') return `${m.kind} ${m.color}`;
  return `check marker, ${m.checked ? 'ticked' : 'not ticked'}, ${m.color} ${m.size} ${m.shape}`;
}

const markersText = (markers: SectionMarker[]): string => (markers.length === 0 ? '' : ` | ${markers.map(markerText).join('; ')}`);

/** The heading `under` and the headings below it, or null when no heading has that id. */
export function sectionsUnder(sections: MarkedSection[], under: string): MarkedSection[] | null {
  const start = sections.findIndex((s) => s.id === under);
  if (start === -1) return null;
  const next = sections.findIndex((s, i) => i > start && s.level <= sections[start].level);
  return sections.slice(start, next === -1 ? undefined : next);
}

export function formatSectionMarkers(result: SectionMarkersResult, sections: MarkedSection[], under?: string): string {
  const scope = under === undefined
    ? count(sections.length, 'heading')
    : `${count(sections.length, 'heading')} of ${result.sections.length}, from the id ${under}`;
  const lines = [`Note ${result.note.id} "${result.note.title ?? ''}": ${scope}. Each line: heading | id | markers.`, ''];
  // A heading of only emoji or punctuation has the id "": the page cannot hold a marker on it either.
  for (const s of sections) lines.push(`${'#'.repeat(s.level)} ${s.text} | ${s.id || '(no id: it cannot have a marker)'}${markersText(s.markers)}`);
  if (under === undefined && result.orphans.length > 0) {
    lines.push('', 'Markers whose heading is gone (renamed or removed). The page does not show them:');
    for (const o of result.orphans) lines.push(`- ${o.id}${markersText(o.markers)}`);
  }
  return lines.join('\n');
}

export function formatCheckMarkers(result: CheckMarkersResult): string {
  // With its id, because two headings of a note may have the same text.
  const name = (s: { id: string; text: string | null }): string => `${s.text ?? '(its heading is gone)'} | ${s.id}`;
  const lines: string[] = [];
  if (result.changed.length > 0) {
    lines.push(`${ACTION_WORDS[result.action]} ${count(result.changed.length, 'heading')} of note ${result.note_id}:`);
    for (const s of result.changed) lines.push(`- ${name(s)}`);
  } else {
    lines.push(`Nothing was changed in note ${result.note_id}.`);
  }
  if (result.unchanged.length > 0) {
    lines.push('', `Not changed, ${count(result.unchanged.length, 'heading')}:`);
    for (const s of result.unchanged) lines.push(`- ${name(s)} | ${REASON_WORDS[s.reason] ?? s.reason}`);
  }
  if (result.changed.length > 0) lines.push('', "Reload the note's page to see the change.");
  return lines.join('\n');
}

export function registerSectionMarkerTools(server: McpServer, client: NoesisClient): void {
  server.tool(
    'get_section_markers',
    GET_SECTION_MARKERS_DESCRIPTION,
    {
      note_id: z.number().int().positive().describe('The ID of the note'),
      under: z.string().min(1).optional().describe('A heading id: list only this heading and the headings below it. Leave it out for the whole note.'),
    },
    async ({ note_id, under }) => {
      try {
        const result = await client.getSectionMarkers(note_id);
        const sections = under === undefined ? result.sections : sectionsUnder(result.sections, under);
        if (!sections) {
          return { content: [{ type: 'text' as const, text: `Note ${note_id} has no heading with the id ${under}. Call get_section_markers without "under" to see every id.` }], isError: true };
        }
        return { content: [{ type: 'text' as const, text: formatSectionMarkers(result, sections, under) }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { content: [{ type: 'text' as const, text: `Could not read the section markers of note ${note_id}: ${message}` }], isError: true };
      }
    },
  );

  server.tool(
    'set_check_markers',
    SET_CHECK_MARKERS_DESCRIPTION,
    {
      note_id: z.number().int().positive().describe('The ID of the note'),
      action: z.enum(['add', 'tick', 'untick', 'remove']).describe('What to do with the check marker of each named heading'),
      sections: z.array(z.string().min(1)).min(1).max(200).describe('Heading ids, as get_section_markers lists them (not heading texts)'),
      color: z.string().optional().describe('With add: the color, # and 6 hex digits, like #ec4899. Default #2563eb (blue)'),
      size: z.enum(['small', 'normal', 'large']).optional().describe('With add: the size of the box. Default normal'),
      shape: z.enum(['square', 'circle']).optional().describe('With add: the shape of the box. Default square'),
    },
    async ({ note_id, ...change }) => {
      try {
        const result = await client.setCheckMarkers(note_id, change);
        return { content: [{ type: 'text' as const, text: formatCheckMarkers(result) }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { content: [{ type: 'text' as const, text: `Could not change the check markers of note ${note_id}: ${message}` }], isError: true };
      }
    },
  );
}
