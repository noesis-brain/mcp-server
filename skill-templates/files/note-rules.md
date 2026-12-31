# Rules for a Noesis Note

The `/noesis-` skills that write or improve a note follow these rules. Read the whole file once before you write.

The reader of a note was not in your session. The reader may read the language of the note as a second language, and stops at a sentence that is not clear. So a good note names each thing, shows the real thing, and explains with a picture before it explains with text.

The user's own words come first. When the user, the file CLAUDE.md or a file in `~/.claude/noesis/local/` asks for something else, do that.

**Two tools check and draw for you:**

- `node ~/.claude/noesis/tools/note-check.mjs <note>` finds the breaks of these rules that a script can find.
- `node ~/.claude/noesis/tools/note-graph.mjs <spec.json>` draws a diagram from a short description.

## 1. Where a note goes, and its language

- **Folder:** a path that the user gives. Without one, call `mcp__noesis__list_roots` and take the root `~/Noesis`, or else the first root that the user can write to. A skill names a folder below it, such as `sessions/`.
- **File name:** `<short-title-in-lowercase-with-hyphens>.md`. If the file exists and holds another subject, add the date. Never write over a note that you did not make in this run.
- **Language:** the language that the user writes in. Keep code, commands, paths and product names as they are. The heading `## Takeaway: <Kind>` stays in English, because the check reads it. The labels below it may be in the language of the note.

## 2. The head of a note

```markdown
---
title: "Docker Port 5432 Conflict on macOS"
description: "Why the Postgres container stops at once, and the port to use."
keywords: [docker, postgres, port 5432, homebrew]
date: 2027-01-15
updated: 2027-01-15
status: completed
---

# Docker Port 5432 Conflict on macOS
```

- `title` is the same text as the one `# ` heading. It names the subject and the result, in words that a person would search for.
- `description` has one or two sentences. `keywords` has 3 to 10 terms.
- `status` is `active`, `draft`, `in-progress`, `completed` or `archived`.
- Never write a section "Related Notes". Noesis keeps the relations of a note itself (part 12).

## 3. The order of a note

1. `# <Title>`
2. `## Takeaway: <Kind>`: the most important statements (part 4)
3. `## Table of Contents`, when the note has four or more sections
4. `## Start Here: <subject> in N Answers`, for a long note about something with several parts (part 5)
5. The sections, one `## ` for each topic, in the order in which the reader needs them
6. `## Q&A`, when the user asked questions that the sections do not answer
7. `<details><summary>Sources</summary>`: the addresses that you used

### Headings and sections

- Use plain headings for the sections: the outline of the page shows headings only. Use `<details>` only for long logs, raw data and sources.
- Never skip a heading level, and put no emoji in a heading.
- Write no Summary, Overview, Key Points or Conclusion beside the Takeaway. They would say the same thing twice.
- A question is a heading that ends with `?`, and the answer is plain text below it. Never write `**Q:**` and `A:`.

## 4. The Takeaway

A reader who reads only this part must not go away with a wrong idea. Write it last, from the text of the note.

### The kinds and their labels

The heading says what the note is about, never its result. "Solution" is no kind.

| Kind | The note is about | Labels, in this order |
|---|---|---|
| Study | a subject that it explains | Main point, Why it matters, Still open |
| Question | a question, or something that looked wrong and is right | Question, Finding, Still open |
| Bug | something that works wrong | Problem, Cause, Fix, Not done, Still open |
| How-to | a tool, a command or a setting | Use it for, Do not, Still open |
| Meeting | a talk that ended in decisions | Decided, Turned down, Owes, Still open |
| Estimate | something to build | Ask, Approach, Not chosen, Still open |
| Review | a change that somebody proposes | Verdict, Problem, Requested, Not requested, Still open |

Every kind may also use Wrong belief, In fact, Not settled yet, No fix needed and Out of scope.

### How to write each line

Each label asks a question. Answer that question, and do not summarise the note.

| Label | The question |
|---|---|
| Main point | What is the one thing to remember? |
| Why it matters | What does it change for the reader? |
| Problem | What goes wrong, for whom, and since when? |
| Cause | Why does it happen? |
| Fix | What changes, where, and is it done, tested or only proposed? |
| Not done, Not chosen, Turned down | What did we decide against, and what would break if somebody did it? |
| Use it for, Do not | When is it right, and what must nobody do with it? |
| Decided, Owes | What was decided? Which role does what, and by when? |
| Still open | What is not solved, and what would close it? |
| Wrong belief, In fact | What did somebody believe that is wrong? Why did it look right, and what is true? |

### The limits of a Takeaway

- One list item for each label, each starting with `- **<Label>:**`. At most 7 items and 120 words. No table and no code block.
- Leave out a label that has nothing to say.
- Every line must be shown in the note below. A wrong Takeaway is worse than none, because the reader stops there and trusts it.
- Write a Wrong belief only when somebody really believed or tried it.
- After the list, one line: `Proof: <tested | read, not tested>. [<section>](#<its link>).`

### An example

```markdown
## Takeaway: Question

- **Question:** Why does the Postgres container stop at once with
  "port is already allocated"?
- **Finding:** A Postgres server from Homebrew already uses port 5432
  on the Mac, so Docker cannot use the same port.
- **Still open:** Nobody has decided which of the two servers to keep.

Proof: tested. [The fix that worked](#the-fix-that-worked).
```

## 5. Start Here

A long note about something with several parts gets `## Start Here: <subject> in N Answers`. It holds 4 to 7 questions that a new reader asks first. Each question is a `### ` heading. Each answer has at most 40 words, starts with the result, and ends with a link to the section that proves it. A small diagram or a small table may stand under an answer.

## 6. Plain sentences

1. **One statement in a sentence.** Aim for 20 words. Never write more than 30. Join no two statements with a semicolon or a dash.
2. **The subject is the real actor:** the program, the file, the person. Write "the server refuses the request", not "the request gets refused" and not "a check refuses it".
3. **Name the thing each time.** Write "the file `docker-compose.yml`", not "it", when a reader could ask which thing. Say what a name is when it appears for the first time.
4. **Say the whole phrase.** Ask of each verb: who does it, and to what?
5. **Use literal verbs.** A change "is merged", it does not "land". A file "is in" a folder, it does not "live" there. Use no idiom and no picture of speech.
6. **Invent no labels.** Write "the middle of the file", not "mid-file".
7. **Explain a mechanism as steps in order:** the steps, then the condition, then the effect, then the fix. Leave out no step that the reader needs.
8. **Name both sides of a comparison.** "Still", "already" and "instead" need the other side in the text.
9. **Say why before how.** State the fact first, and then how you know it.
10. **Keep honest words** such as "probably" and "I think" where you are not sure.

### Three sentences, before and after

| Do not write | Write |
|---|---|
| The port gets grabbed by the brew service. | A Postgres server from Homebrew already uses port 5432, so Docker cannot use it. |
| The fix landed after a quick tweak to the compose file. | The fix worked after one line in `docker-compose.yml` was changed. |
| Removing an item first freed its stock and only then checked the orders. | The shop removes an item in two steps. First it frees the stock. Then it checks the open orders. When an order exists, the shop refuses the removal, but the stock is already free. |

## 7. Lists

- Two or more facts that can stand alone become list items, not one long sentence. Facts joined by "because" or "so" stay together.
- Steps that the reader repeats are a numbered list. Each step is one action.
- Put the evidence directly under the statement that it proves: the error message, the output, the quote.

## 8. Every diagram, table and list has its own heading

The outline of the page shows headings only. So each diagram, table and list of two or more items is the first block under a heading of its own. The heading says what the block shows: `#### Names in the diagram`, not `#### Table`. The Table of Contents, the Takeaway and what `<details>` folds away need no extra heading. Code and logs do not count.

## 9. Tables

- At most 6 columns, with short cells. Noesis fits a table to the page, so a wide table breaks words apart.
- One record with many fields becomes `Field | Value`.
- A column with the same value in each row becomes one sentence below the table.
- Never put JSON or XML into a cell. Show one full value in a block below the table.
- Write `\|` for a bar inside a cell, also inside backticks. Any other bar begins a new cell.

### A table that explains names

A table of names, terms or abbreviations has two columns: Name and Explanation. An explanation teaches: what the thing is, a fact that a reader would not guess, a real example, and what it means in this note. Write it as an HTML table, because Noesis gives the columns of a Markdown table equal widths:

```html
<table>
<thead><tr><th style="width: 24%">Name</th><th>Explanation</th></tr></thead>
<tbody>
<tr><td>Port</td><td><ul><li>A number that says which program gets a network message.</li><li>Two programs cannot use one port at the same time.</li></ul></td></tr>
</tbody>
</table>
```

Keep each `<tr>` on one line. Write `&lt;`, `&gt;` and `&amp;` for `<`, `>` and `&` in the text.

## 10. Diagrams

A section that explains how something works, who controls a step, or what happens in a case starts with its diagram. The text below says only what the diagram cannot.

### Which diagram for what

| What you explain | Draw | With |
|---|---|---|
| parts, and what travels between them | boxes and labelled arrows | `note-graph.mjs`, type `graph` |
| one case, step by step | a sequence with at most 3 lifelines | `note-graph.mjs`, type `sequence` |
| the parts of one thing in order: a file name, a message, a record, an address | a row of cells | `note-graph.mjs`, type `layout` |
| folders and files | a tree with `├──` and `└──` | by hand |
| two or more things side by side | a table | Markdown |

### How to draw

1. List the names first: each program, file, service or person of the diagram, and what it is. Look up what you do not know. A box with a vague name hides a gap.
2. Write the description and run `node ~/.claude/noesis/tools/note-graph.mjs <spec.json>`. `--example graph`, `--example sequence` and `--example layout` print a description to start from. Keep these files out of the note folder.
3. Paste the block that the tool prints. When the tool refuses, change the description. Never repair a drawing by hand.

### Rules for every diagram

- A box holds one thing: its real name, and below it its kind in square brackets, such as `[service]`, `[file]`, `[process]`, `[database]`, `[person]`. It never holds a list of facts.
- Each arrow has a label that says what travels. Only a program or a person does something: a file does not call and does not start.
- Facts go into a table under the diagram. A name that the text does not explain goes into a table of names (part 9).
- Draw one diagram for one idea, and never the same thing twice.
- Use `->`, `<-`, `v` and `^` for arrows in a block, never `→`. No line is wider than 80 columns.

### A way through several programs

When one request passes through three or more programs, draw one graph of the whole way, with the step numbers on the arrows (`[1] POST /orders`). Put a table of the steps under it: Step, Program, What happens, and the file and function in the code. Never split this way into several diagrams that do not join.

- **A way back** is an arrow of its own, with a label. One sentence names the step that it returns to, and what stays the same in the next round.
- **A second case** shows only its difference: the steps that are the same, the steps that are different, and the step where both meet again.
- **`## Start Here` uses the same step numbers.** When its small diagram leaves steps out, one line names them: `[5]-[9] check and save the order`. So the reader never asks where a step went.

## 11. Code, commands and output

- Copy code, commands and output exactly. Never invent a path, a number, a version or a quote.
- Name the source above a snippet: the file and the function, or the command. A line number helps only when the reader sees that line in the note.
- Never invent a short name for a file or a class.
- Show 3 to 15 lines, and mark what you left out with `...`.
- Name the language of a block (`bash`, `json`, `python`), and write `console` for output that you copied. Break lines that are wider than 80 columns, and say so above the block.

## 12. After the note is written

1. **Check** (part 13).
2. **Save to Noesis:** `mcp__noesis__sync_notes(files: ["<absolute path>"])`. When it reports a conflict, use `/noesis-sync`. When it says "Not in configured root" for a file in the note folder, write the path as `mcp__noesis__list_roots` does, for example `~/Noesis/study/https.md`.
3. **Relations, for a new note.** Relations are stored in Noesis, not in the file.
   1. `mcp__noesis__update_relations(note_id)` without `relations` returns candidates with their evidence. `mcp__noesis__get_note(path)` gives the `note_id`.
   2. Take a candidate when the note links to it, or when two independent signs agree, for example a shared project name and the same topic. A general word that many notes share is no sign.
   3. Take 2 to 5 notes. When nothing fits, take none.
   4. Write the whole set in one call: `mcp__noesis__update_relations(note_id, relations: [...])`. The call replaces the old set, so include the relations that are already there. The types are `related`, `references`, `implements`, `extends` and `supersedes`.
4. **Links to other notes** use the number of the note: `https://noesisbrain.com/notes/<id>`. A link to a file name does not open in Noesis.
5. **Space, for a new note.** A new note is in the default space unless a folder rule places it. When `sync_notes` answers a space check, or `mcp__noesis__list_note_spaces` shows a space whose description fits the note better, move it with `mcp__noesis__move_notes_to_space` and tell the user which space it is in. When no space clearly fits, leave it.

Never write a token, a password or an API key into a note. When a source holds one, write `<removed>`.

## 13. Checks before you save

1. Run `node ~/.claude/noesis/tools/note-check.mjs <note>`. Fix each ERROR by saying the thing better, not only by passing the pattern. Read each WARNING, and fix it or keep it for a reason.
2. **Ask a cold reader** for a long note, and for each note that somebody else will read. Start one read-only agent with the Agent tool (type Explore, `run_in_background: false`). Give it only the path of the note and this task:

   ```text
   You see this note for the first time. Read only the file <path>. Answer:
   1. From the Takeaway alone: what is the note about, and what should a
      reader do or remember?
   2. Which statements of the Takeaway does the rest of the note not show?
   3. Which words or names are used before they are explained?
   4. Which box or arrow of a diagram could you not explain to somebody?
   5. Which question does a new reader still have?
   Quote the text for each point. Change nothing.
   ```

   Compare answer 1 with the note, and rewrite the line that was misread. Then fix points 2 to 5, or say in one line why a point does not apply.
3. In your reply, give the link of the note (`https://noesisbrain.com/notes/<id>`), its Takeaway, and each check that you did not run.
