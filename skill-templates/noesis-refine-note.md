---
description: "Improve one Noesis note or a set of notes: metadata, structure, tables, diagrams, links, relations and catalogs, with your yes before any text changes. Use when the user says 'refine this note', 'improve my notes', 'refine today's notes', 'refine my favorite notes', 'refine the Work catalog', 'new note', or '/noesis-refine-note'."
argument-hint: "<note> | new <title> | today | session [id] | catalog <name> | commits [since] | favorites | pinned | points <n> | similar <note>  [--limit <n>] [--metadata-only] [--dry-run]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-refine-note.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-refine-note — improve one note, or a set of notes

## Arguments

$ARGUMENTS

| Argument | What it refines |
|---|---|
| a path, a file name, or the number of a note | this note |
| other words | search the notes, show the 10 best, and let the user choose |
| `new <title>` | starts a new note, and refines it |
| `today` | the notes that Claude Code changed today |
| `session [id]` | the notes of one session; without an id, of the last one before this session |
| `catalog <name>` | the notes of this catalog |
| `commits [since]` | the notes about code that changed, for example `commits 2 weeks` (default: 1 week) |
| `favorites`, `pinned`, `points <n>` | the notes with this sign; `points 100` means 100 or more |
| `important [catalog]` | all three together: favorites, pinned notes and notes with points |
| `similar <note>`, also `cascade <note>` | this note and the notes nearest to it |

- `--limit <n>`: at most this many notes (default 15).
- `--metadata-only`: change only title, description, keywords, other names, catalogs, relations and scores.
- `--dry-run`: show what would change, and change nothing, neither in the file nor in Noesis.

Without an argument, ask once which of these the user wants.

## Rules

1. **The text belongs to the user.** Change a sentence, a section or a diagram only after the user has seen the change and said yes. Metadata that is empty may be filled without a question. For a set, the user can give this yes once for all notes (step 1).
2. **Lose nothing.** Splitting a table or moving a section keeps every value. Never replace a good title or description that the user wrote. Never remove a keyword of the user.
3. **Keep the headings** when you can: links and marks of the user depend on them. Marks are bound to the text around them too, so change no more text than you must.
4. **One note after the other,** never two at the same time.
5. Read `~/.claude/noesis/note-rules.md` first. It holds the rules that a note is compared with.

## Step 1: Find the notes

- **One note:** `mcp__noesis__sync_notes(files: ["<path>"])` brings the newest text to this computer. With `--dry-run`, add `dryRun: true`: then nothing moves, and the answer says which side is newer. For a number, `mcp__noesis__get_note(id)` gives the path. For a file name or for words, use `mcp__noesis__search_notes`.
- **`today`, `session`:** `node ~/.claude/noesis/tools/session-notes.mjs --today`, or `--session <id>`, or `--last`. It prints the notes that Claude Code wrote or saved in these sessions, the newest first. Run it again with `--files`: it prints the other files that changed, such as code. Search for notes about them as for `commits`, and add these to the list. When both lists are empty, say so and stop.
- **`catalog`:** `mcp__noesis__list_notes(catalog: "<name>", limit: 100)`. When the name does not exist, show the names of `mcp__noesis__list_catalogs`.
- **`commits`:** run `git log --since="<since>" --name-only --format="%s"` in the current repository. Take the names of changed files, folders and features, without words that every project has. Search for them with `mcp__noesis__search_by_related_code` for the repository, `mcp__noesis__search_semantic` and `mcp__noesis__search_notes`.
- **`favorites`, `points`:** `mcp__noesis__list_notes(limit: 100)` marks a favorite with ⭐ and shows the points as `[<n> pts]`. Take the ones with the sign. When 100 notes came back, say that there can be more.
- **`pinned`:** each line of the same list ends with the number of the note, `(ID: <n>)`. Give these numbers to `mcp__noesis__get_reading_signals(note_ids: [...])`, 50 in one call. Its answer says `pinned` at each pinned note.
- **`important`:** the same two calls, and every note with one of the three signs. With a catalog, take only the notes that are in both lists.
- **`similar`:** `mcp__noesis__find_similar_notes(note_id, limit: 10)`. When it says that the similarity search is not available (it needs a Gemini key), `mcp__noesis__update_relations(note_id)` without `relations` gives the nearest notes, the best first. The named note comes first.

Leave out mirrors of sessions: notes in a folder `captures/`, or with `source: claude` in their head.

**For more than one note, show the list first:** a table with number, title, why it is in the list, and its quality score, the lowest score first. Ask which ones to refine, and which of these the user wants: "Metadata only", "Everything, ask me at each note", or "Everything, ask no more". With the last one, the user says yes to the changes of all these notes before they see them: show the changes of each note in the report, with the old and the new words of a text.

## Step 2: Start a new note (only `new`)

Ask what kind of note it is, when the title does not say it: a study, a how-to, a fault, a system, a decision, a meeting. Write the file with its head and the headings of the sections that this kind needs, with one line under each that says what belongs there. Never fill a section with invented text. Then go on with step 3.

## Step 3: Refine one note

### 3a. Read and compare

1. Read the whole note, and `mcp__noesis__get_note` for its metadata, catalogs, relations and scores.
2. Run `node ~/.claude/noesis/tools/note-check.mjs <note>`.
3. Write a short list of what you would change, in the order of the parts below.

### 3b. Metadata

Choose the values here, and send nothing yet: step 3f sends them.

1. `mcp__noesis__enhance_note_metadata(note_id)` without `apply_suggestions` shows the present values and suggestions.
2. Choose the final values:
   - title and description: only when they are empty or say nothing, such as "Untitled";
   - keywords: the present ones plus new ones, without doubles, at most 15;
   - aliases: other names for the note, at most 8. For a note about a fault, add what a person would type who only sees the fault: "app does not start", not the name of the class.
3. **Catalogs:** at most two in all, and only when the fit is clear (`mcp__noesis__list_catalogs`).
4. **Relations:** choose the new ones as part 12 of the note rules says.

### 3c. Structure

Skip this part and the next one with `--metadata-only`.

- One title, no skipped heading level, no emoji in a heading, a Table of Contents from four sections on, and links that lead to a heading.
- Sections in the order in which a reader needs them. Two sections about the same thing become one. An empty section goes.
- A section in `<details>` that a reader needs becomes a normal section. Long logs go into `<details>`.
- Wide tables are split or turned round (note rules, part 9).
- Commands inside a sentence that somebody would run get a block of their own.
- A Takeaway, when the note has none and its text supports one. Write it from the text only.

### 3d. Diagrams

Do steps 1 to 4 of `/noesis-note-diagrams` in its mode `review` for this note, and add its proposals to your list. In a note about code that is on this computer, compare the names in its diagrams with the code: a diagram that names a file or a function that does not exist any more is wrong.

### 3e. Show and ask

Show the list of changes for this note: metadata, catalogs, relations, structure, tables, diagrams, text. For a change of text, show the old and the new words. With `--dry-run`, stop here. Otherwise ask once, with these answers: "Apply all", "Metadata only", "Let me choose", "Leave this note". After "Leave this note", change nothing. When the user chose "Everything, ask no more" for the set, show the list and go on.

When the list holds only metadata that was empty, do not ask: rule 1 allows it.

### 3f. Change, check, save

1. **Metadata:** send the values with `mcp__noesis__enhance_note_metadata(note_id, apply_suggestions: {...})`. A title that stands in the head of the file changes only with `mcp__noesis__set_note_title`. Set the catalogs with `mcp__noesis__set_note_catalogs` and the whole list. Then sync the file (item 6) before you edit it, because these calls can change its head. When the same key now stands twice there, keep the first one.
2. **The file:** make the other changes that the user accepted. Run `note-check.mjs` again. An error that you did not cause and that the user did not want to change may stay: name it in the report.
3. **Relations:** the ones of the list, in one call with the ones that are already there (note rules, part 12).
4. **Look:** read the changed parts of the note once more.
5. **Scores:** `mcp__noesis__rate_importance` and `mcp__noesis__rate_quality`. Rate the note as it is now.
6. **Save:** `mcp__noesis__sync_notes(files: ["<path>"])`. When it reports a conflict, use `/noesis-sync`.

## Step 4: Report

One line for each note, with its link: what changed, the quality score before and after, and what you left as it was and why. For a set, add the numbers: refined, unchanged, left out, failed.

## Examples

- `/noesis-refine-note ~/Noesis/study/https.md` — one note.
- `/noesis-refine-note today` — the notes of today.
- `/noesis-refine-note favorites --metadata-only` — fill the metadata of favorite notes.
- `/noesis-refine-note commits 2 weeks` — the notes about code that changed.
- `/noesis-refine-note new "How our backup works"` — a new note.
