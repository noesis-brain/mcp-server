---
description: "Check whether a study note really teaches its subject, with a reader who sees it for the first time, and fill each gap with real material. Use when the user says 'review this study note', 'is this note complete', 'does this note teach', 'what is the note missing', or '/noesis-study-note-review <note>'."
argument-hint: "<note path or id> [more notes...] [--report-only]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-study-note-review.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-study-note-review — does the note teach its subject?

A note can have good sentences and good diagrams, and still not teach. A note about a file format can list the names of all parts and never show one real file. This skill finds such gaps and fills them.

## Arguments

$ARGUMENTS

- One or more notes, as a path or as the number of the note.
- `--report-only`: write the report and change nothing.

## What a study note owes its reader

A study note explains a thing: a tool, a file format, a message, a service, an idea. After reading, the reader can answer these eight questions. A note uses its own headings for them, and leaves out a question that does not fit its subject.

| Nr. | The reader can answer | The note needs |
|---|---|---|
| S1 | What is it, and why does it exist? | One plain paragraph, and why the older or simpler way was not enough |
| S2 | What does a real one look like? | One real example, opened: each part with its real content, its purpose, who writes it and who reads it |
| S3 | What can it do, and what not? | Abilities and limits, each with its source |
| S4 | How does it live? | Who makes it, when, where it is kept, and who uses it, with one worked example |
| S5 | How do I make one, or look into one? | The commands or clicks |
| S6 | How do examples differ? | Two real ones from different times or makers, compared part by part |
| S7 | What do the words mean? | Each term explained where it appears for the first time |
| S8 | What is not known yet? | A section with the open questions |

## Steps

### 1. Read the rules and the note

1. Read `~/.claude/noesis/note-rules.md`.
2. Get the newest text: `mcp__noesis__sync_notes(files: ["<path>"])`. For a number, `mcp__noesis__get_note(id)` gives the path first.
3. Write down the subject in a few words, for example "the export file of our shop".

### 2. Ask a reader who has never seen it

Start one read-only agent for each note (Agent tool, type Explore, `run_in_background: false`), several in one message. Give it nothing from this conversation: no finding, no plan, no summary. This is its whole task:

```text
You are a first-time reader who has never seen <subject>. Read only the
file <path>. Judge whether it TEACHES its subject.
1. Rate each question as covered with real content, thin, or missing, and
   quote the heading: What is it and why does it exist? What does a real
   one look like inside? What can it do, and what not? Who makes, keeps and
   uses it? How do I make or open one? How do examples differ? What do the
   words mean? What is not known yet? Say when a question does not fit.
2. List sentences that contradict each other, with both quotes.
3. List the words that are used before they are explained.
4. List the 10 most basic questions that you still have, the most basic
   one first.
Refute, do not confirm. Under 700 words. Change no file.
```

### 3. Report

Show the user a table with one row per gap: the question (S1 to S8, a contradiction, a word), what is missing, and what you will add. With `--report-only`, stop here.

### 4. Get the real material first

Never fill a gap with a paraphrase. Collect the thing itself:

- **S2:** open a real one. Unzip the file, read the message, look at the page. Print each part, shortened, and find how the parts refer to each other.
- **S4:** follow one real example from its start to its end, with its real names and values.
- **S5:** run the commands yourself, and copy what they print.
- **S6:** compare two real ones part by part.
- **A contradiction:** look at the source again. Never choose the sentence that is easier to keep.

When you cannot get the real thing, say so in the note under the open questions. Never make up an example that looks real.

### 5. Change the note

- Add or extend the sections that are owed. For S2, start with a diagram of the parts, and then give one small section for each part.
- Explain each term where it appears first, or in a table of names (note rules, part 9).
- Correct a contradiction in each place where it stands: search the whole note.
- Do not rewrite text that the reader did not complain about.

### 6. Ask again, check and save

1. Run step 2 again with a new agent. Stop when each question is covered, or when you can say in one line why a gap stays.
2. Check and save the note: note rules, part 13 and then part 12. An older note that has no relations gets them now too.
3. Report one line for each note: `<title>: <n> gaps found, <m> closed, <k> left because ...`, with the link of the note.
