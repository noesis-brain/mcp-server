/** The skills that improve a note: what they must never lose when somebody edits them. */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const read = (name: string) => fs.readFileSync(path.join(__dirname, '..', 'skill-templates', name), 'utf8');
const REFINE = read('noesis-refine-note.md');
const DIAGRAMS = read('noesis-note-diagrams.md');

describe('/noesis-refine-note', () => {
  it.each(['today', 'session', 'catalog', 'commits', 'favorites', 'pinned', 'points', 'similar'])('says how to find the set `%s`, and offers it in the arguments', (set) => {
    const find = REFINE.slice(REFINE.indexOf('## Step 1'), REFINE.indexOf('## Step 2'));
    expect(find).toMatch(new RegExp(`^- \\*\\*(?:\`\\w+\`, )*\`${set}\``, 'm'));
    expect(REFINE.split('\n').find((l) => l.startsWith('argument-hint:'))).toContain(set);
  });

  it('changes text only after a yes, and shows the old and the new words', () => {
    expect(REFINE).toContain('Change a sentence, a section or a diagram only after the user has seen the change and said yes.');
    expect(REFINE).toContain('For a change of text, show the old and the new words.');
  });

  it('sends nothing to Noesis before the user has seen the list, so --dry-run and "Leave this note" change nothing', () => {
    const shown = REFINE.indexOf('### 3e. Show and ask');
    expect(REFINE.slice(shown, REFINE.indexOf('### 3f.'))).toContain('With `--dry-run`, stop here.');
    for (const write of ['apply_suggestions: {', '`mcp__noesis__set_note_catalogs`', '`mcp__noesis__set_note_title`', '`mcp__noesis__rate_quality`']) expect(REFINE.indexOf(write), write).toBeGreaterThan(shown);
    expect(REFINE.slice(REFINE.indexOf('### 3b.'), shown)).toContain('send nothing yet');
    expect(REFINE).toContain('With `--dry-run`, add `dryRun: true`');
  });

  it('takes all important notes together, and can refine a set after one yes', () => {
    expect(REFINE).toContain('| `important [catalog]` | all three together: favorites, pinned notes and notes with points |');
    expect(REFINE).toContain('"Metadata only", "Everything, ask me at each note", or "Everything, ask no more"');
    expect(REFINE).toContain('show the changes of each note in the report, with the old and the new words of a text');
  });

  it('finds pinned notes by the numbers of the list, and near notes also without a Gemini key', () => {
    expect(REFINE).toContain('`mcp__noesis__get_reading_signals(note_ids: [...])`');
    expect(REFINE).toMatch(/not available \(it needs a Gemini key\), `mcp__noesis__update_relations\(note_id\)`/);
  });

  it('has each part of the work: metadata, structure, tables, diagrams, links, relations, scores, saving', () => {
    for (const text of ['mcp__noesis__enhance_note_metadata', 'mcp__noesis__set_note_catalogs', 'note-check.mjs', 'Wide tables are split', '`/noesis-note-diagrams`', 'links that lead to a heading', '**Relations:**', 'mcp__noesis__rate_quality', 'mcp__noesis__rate_importance', 'mcp__noesis__sync_notes']) expect(REFINE, text).toContain(text);
  });

  it('leaves the mirrors of sessions out of a set', () => {
    expect(REFINE).toContain('Leave out mirrors of sessions: notes in a folder `captures/`, or with `source: claude` in their head.');
  });
});

describe('/noesis-note-diagrams', () => {
  it('reviews by default and changes the note only with apply', () => {
    expect(DIAGRAMS).toContain('- `review` (default): write a report with the new drawings, and change nothing.');
    expect(DIAGRAMS).toContain('- `apply`: make the changes that the user accepted.');
  });

  it('draws with the tool, looks a vague name up, and keeps each fact', () => {
    expect(DIAGRAMS).toContain('Never type or repair a drawing by hand.');
    expect(DIAGRAMS).toContain('**Look up before you draw.**');
    expect(DIAGRAMS).toContain('**Lose no fact.**');
  });

  it('is the source of the steps that /noesis-refine-note names', () => {
    expect(REFINE).toContain('Do steps 1 to 4 of `/noesis-note-diagrams`');
    for (const h of ['### 1. Get the note', '### 2. Judge each drawing', '### 3. Judge the tables of names', '### 4. Find what is missing', '### 5. Report']) expect(DIAGRAMS).toContain(h);
  });
});
