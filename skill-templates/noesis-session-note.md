---
description: "Turn this conversation into a Noesis note that somebody can read in place of the conversation. Use when the user says 'session note', 'make a note of this session', 'write this conversation down', 'save what we found as a note', or '/noesis-session-note'."
argument-hint: "[what to focus on] [--path <note.md>]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-session-note.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-session-note — a note from this conversation

Write one note that a person can read in place of this conversation. That person was not here.

## Arguments

$ARGUMENTS

- Free text: an extra focus for this note, for example "focus on the fix". Follow it as long as it does not break the rules below.
- `--path <note.md>`: where to write the note.

## Rules

1. **Use only what the conversation holds.** Never invent a fact, a number, a file name, a version or a quote. When something was not settled, say so in the note. A wrong note is worse than a short one, because the reader trusts it.
2. **Leave secrets out.** A token, a password or a key in the conversation does not go into the note: write `<removed>`.
3. **Follow the note rules.** Read `~/.claude/noesis/note-rules.md` now. It decides the order, the Takeaway, the sentences, the tables, the diagrams and the checks.
4. **What was tried and failed stays in the note,** in a short section "What did not work". A reader would try it again otherwise.

## Steps

### 1. Collect

Go through the conversation from its start, and list for yourself:

- what the user asked for, and what they wanted to reach;
- what was found, with its evidence: the error message, the command and its output, the lines of code;
- what was decided, and what was decided against;
- what was changed, with the files, and whether it was tested;
- what is still open;
- the questions that the user asked on the way. They show what a reader does not know yet.

When Claude Code has shortened the start of a long conversation, say in the note which part you could not read.

### 2. Choose the kind

Take the kind of the Takeaway from part 4 of the note rules. A conversation about a fault is `Bug`. One that ended with "it works as designed" is `Question`. One that taught a tool is `How-to`, and one that planned something is `Estimate`.

### 3. Write

- The path is `--path`, or `sessions/<date>-<short-title>.md` below the folder of the note rules, part 1. The date is `YYYY-MM-DD`.
- One `## ` section for each subject, in the order in which a reader needs them: what was wrong or asked, what was found, what was done, what is left.
- Put each piece of evidence directly under the statement that it proves.
- Draw a diagram when the conversation explained how parts work together, or a case with several steps.
- Add `## Q&A` only for questions that the sections do not answer.
- Write the Takeaway last.

### 4. Check, save and link

Do part 13 and then part 12 of the note rules: `note-check.mjs`, a cold reader when somebody else will read the note, `mcp__noesis__sync_notes`, and the relations.

### 5. Report

Give the link of the note and its Takeaway, word for word. Name each check that you did not run, and each fact of the conversation that you left out on purpose.

## Examples

- `/noesis-session-note` — the whole conversation.
- `/noesis-session-note focus on why the first fix failed` — the same, with a focus.
- `/noesis-session-note --path ~/Noesis/work/deploy-fault.md` — with a path.
