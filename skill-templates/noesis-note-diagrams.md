---
description: "Check the diagrams and name tables of a Noesis note, and redraw them as clear pictures: boxes with labelled arrows, sequences, and rows of cells. Use when the user says 'review the diagrams', 'redraw the diagrams of this note', 'draw this note', 'make this note easier to understand', or '/noesis-note-diagrams <note>'."
argument-hint: "<note path or id> [review|apply]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-note-diagrams.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-note-diagrams — clear pictures for a note

## Arguments

$ARGUMENTS

- The note: its path or its number.
- `review` (default): write a report with the new drawings, and change nothing.
- `apply`: make the changes that the user accepted.

## Rules

1. Read `~/.claude/noesis/note-rules.md`, parts 8 to 10, each time.
2. Draw with `node ~/.claude/noesis/tools/note-graph.mjs`. Never type or repair a drawing by hand.
3. **Look up before you draw.** For a box whose name is vague ("the backend", "the script"), find the real file, program or service: in the note, in the code, or by asking the user. When you cannot find it, tag the box `[not known]` and say in the text what is missing.
4. **Lose no fact.** What stood in a box goes into the table under the new diagram.
5. Keep the headings and the names of the note.

## Steps

### 1. Get the note

`mcp__noesis__sync_notes(files: ["<path>"])` brings the newest text. For a number, `mcp__noesis__get_note(id)` gives the path first. Run `node ~/.claude/noesis/tools/note-check.mjs <note>`.

### 2. Judge each drawing

Look at each block without a code language, and give it one of these results:

| Result | How it looks | What to do |
|---|---|---|
| good | small boxes, a label on each arrow, one idea | keep it |
| text in boxes | boxes that hold lists of facts | draw a graph, and put the facts into a table |
| list of steps | lines such as `Step 3. A -> B: call`, one below the other | draw a sequence or a graph |
| vague boxes | a box without its kind, or a file that "calls" something | look up the name and the kind, and draw again |
| too much | more than 3 lifelines, or two ideas in one picture | split it |
| broken | walls that do not line up, arrows without a label | draw it again from a description |
| row of parts as text | the parts of a message, a file name or an address in aligned lines | draw a layout |
| real output | a log, a listing, the result of a command | keep it: it is no drawing |

Pictures in Mermaid that show well may stay. Change one only when the user wants it.

### 3. Judge the tables of names

A table that explains names or terms has two columns, and each explanation teaches (note rules, part 9). A table that compares things stays as it is.

### 4. Find what is missing

Look for a section that explains with long text how parts work together, who controls a step, or what happens in a case. It gets a diagram. A note about a system gets one graph of the whole system near its start.

### 5. Report

Give one line for each drawing and table: its heading, the result, and the reason. Below it, show each new drawing completely, so that the user can decide. Name the facts that move from a box into a table. In the mode `review`, end here and ask: "Apply all, choose, or leave the note as it is?"

### 6. Apply

1. Replace each drawing in its place. Put its table of facts or names under it, each with a heading of its own.
2. Run `note-check.mjs` again: no error may come from a drawing or a table.
3. **Ask a cold reader.** Start one read-only agent (Agent tool, type Explore, `run_in_background: false`). Give it only the path of the note and this task: "Look at each diagram of this file, and at the tables below it. For each box, say what kind of thing it is and who makes it. For each arrow, say which program acts and what travels. List each name that you cannot explain, and each place where a file or a folder acts. Change nothing." Correct each point by looking it up, and never by guessing.
4. Save the note: `mcp__noesis__sync_notes(files: ["<path>"])`.
5. Report the link of the note, and how many drawings you kept, drew again and added.
