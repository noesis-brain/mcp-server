---
description: "Correct the English that you spoke in your Noesis Live conversations: a note with each sentence, a better version, and the habits to practise. Use when the user says 'correct my spoken English', 'what did I say wrong in Live', 'english note from my live chats', or '/noesis-english-speech-note'."
argument-hint: "[today | YYYY-MM-DD | since YYYY-MM-DD | #<conversation number>...] [--language <yours>]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-english-speech-note.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-english-speech-note — correct the English that you spoke

Live is the voice conversation of Noesis. This skill reads what the user said there, and makes one note: what they said, a better version, and the habits that matter most. It keeps their own words wherever they work.

Live keeps no sound. The words were written down by speech recognition, and it hears some words wrong. Those are no mistakes of the user, and the note keeps them apart.

## Arguments

$ARGUMENTS

| Argument | The conversations |
|---|---|
| (none) | each finished conversation that no note of this skill holds yet |
| `today` | the ones of today |
| `YYYY-MM-DD` | the ones of this day |
| `since YYYY-MM-DD` | the ones from this day on |
| `#12 #14` | only these |

`--language <language>` is the user's own language, for one line of explanation under each habit. Without it, take the language from the user's own rules. When they do not say it, ask once: the words of a Live conversation are English, so they do not tell it. When the user wants English only, leave these lines out.

## Rules

1. Read `~/.claude/noesis/note-rules.md` now, and follow it.
2. **Only read.** Never call `mcp__noesis__live_chat_mark_read` or `mcp__noesis__live_chat_delete`, and never change a setting of Live.
3. **Keep the user's words.** Change a word only when it is wrong, not clear or not natural. The better version stays spoken English: "Can you open it?" does not become "Would you kindly open it?".
4. **Leave out no sentence,** no request and no side remark.
5. The conversations are private: put them only into this note.

## Step 1: Find the conversations

This step gives a list of numbers, for each kind of argument.

1. Call `mcp__noesis__live_chat_list(limit: 50)`, and again with `offset` until you have all: the answer begins with their total. The list shows the unread ones first, so put them in the order of their numbers: the newest one has the highest number. Leave out the ones that are `in progress`, and name them in the report.
2. Take the ones that the argument names, also when an older note holds them: the numbers, or the ones that started on the day or since the day. A number that is not in the list is no conversation of the user: name it in the report. Without an argument, take all, read and unread. The list gives the start in UTC, and a day is a day of the user: `node -e "console.log(new Date('<start>').toLocaleString('sv-SE'))"`.
3. **Without an argument, leave out each conversation that a note of this skill holds already.** Find the notes with `mcp__noesis__search_notes(query: "Spoken English", limit: 50)`: take each result in a folder `english/speech/`. When this folder is on this computer, take its files too. The head of each note has a line `live_chats: [...]`: read it with `mcp__noesis__get_note`, or in the file. Look at each number, not only at the highest one: a note about `#14` alone says nothing about `#12`. When the search gives 50 results, say in the report that an older note can be missing.
4. Without an argument, when more than ten are left, say how many, and ask: the newest ten, all of them, or some days. The others stay for a later run: they do not go into `live_chats`.

When nothing is left, say why, and write no note: a note holds them already, they are in progress, or the user has no conversation with this number.

## Step 2: Get the words

Call `mcp__noesis__live_chat_speech(id: <number>)` for each number of the list, the lowest first. When this tool is missing, the user's version of the package is too old: say "Run `npx -y @noesis-brain/mcp-server@latest setup`, restart Claude Code, and try again."

The answer has one line for each thing that the user said, with the time, and below it the end of what Live said before:

```text
[13-16] 16:52:50 spoken: is an important there is an important ...
    Live before: "Would you like me to open one of these?"
```

Each one is `spoken`, `typed`, or `wake` (the question that woke Live). All of them are the user's English.

Look at the head and at the last lines of each answer:

| The answer says | What to do |
|---|---|
| `Conversation #<n> was cut here ...` | call it again with `id` and `after_seq` as the line says, until this line comes no more. Do not use its `after` |
| `This answer holds only conversation #<n> ...` | take the next number of your list, and never the `after` of this line: it leads to conversations that are not in the list |
| the head has `still in progress: more words may come` | leave this conversation out, also out of `live_chats`, and name it in the report |

When the user said nothing in any of them, say so, and write no note.

## Step 3: Correct each sentence

Read the whole conversation first: the words of Live before and after a sentence often show what the user meant. Then, for each sentence:

- Leave out repeated words and false starts, without a remark.
- Keep "I think", "maybe" and "probably": they carry meaning.
- **A word that was heard wrong** fits the sound but not the meaning. Use the word that the user probably said, and list it in the table of step 5. Never count it as a mistake. When the meaning is lost, write `(not clear)`, and do not guess.
- A sentence that is right already gets no correction. Count it.

## Step 4: Find the habits

A habit is one pattern, such as "a question starts with the verb". Count in how many sentences it stands. Choose the three that matter most: first a habit that makes the sentence say something else, then one that makes the listener stop, then the others.

## Step 5: Write the note

The path is `english/speech/spoken-english-<date>.md` below the folder of the note rules, part 1. The date is the day of the newest conversation. When this file is there already, add `-2`, and never write over it. The head also has `live_chats: [<each number>]`, with the numbers of the conversations in which the user said nothing too: else they come back in each run.

1. `# Spoken English <date>: <the main habit in a few words>`
2. `## Takeaway: Study`: how many sentences, how many needed a change, and the one habit to practise first.
3. `## Habits to Practise`: one `### ` for each habit, named as a rule. Below it: how often, one sentence why it matters, a table with `You said | Better` and up to three examples, the rule in one sentence, and one line in the user's language.
4. `## Your Sentences`: one `### ` for each conversation in which the user said something, with its time and its place in Noesis, and a table with `You said | Better | Why`. "Why" stays empty when the change explains itself.
5. `## Heard Wrong, Not Your English`: a table with `Heard | You probably said | Why I think so`.
6. `<details><summary>All sentences</summary>`: also the ones that were right.

Write about the user as "you", and never blame. A sentence that was right is worth saying too.

## Step 6: Check, save and report

1. Part 13 of the note rules, and then part 12. Relate the note to the one before it (`extends`).
2. Compare the numbers: the table "All sentences" has as many rows as step 2 gave sentences.
3. Give the link of the note and its Takeaway, word for word. Then say which conversations it covers, and which one was still going on.
