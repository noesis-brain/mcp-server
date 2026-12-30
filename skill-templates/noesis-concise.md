---
description: "Give the one conclusion of the last answer, or of a stretch of the conversation, in at most 25 words. Use when the user says 'shorter', 'too long', 'just tell me', 'in 20 words', 'yes or no?', 'what did we conclude?', or '/noesis-concise'."
argument-hint: "[--words <n>] [a question, or a part of the conversation]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-concise.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-concise — the conclusion, in a hard limit

The user is telling you that the answer was buried, or was never said. Say it now, in one try.

## Arguments

$ARGUMENTS

- `--words <n>`, or a number alone: the most words that you may use. Without it: 25. For the conclusion of a whole ticket or discussion: 60.
- Other text: a question to answer, or a part of the conversation ("the last hour", "the fix that we chose").

Never ask the user what they mean. Every combination can be answered.

## Step 1: Find the answer

- **No text:** read your own last answer again. Say the one conclusion that the user needed most and could most easily miss.
- **A question:** answer this question, and nothing else.
- **A part of the conversation:** read it again, up to the whole session. The pieces of the conclusion are often in several answers, each with its explanation. Say the one thing that nobody has said plainly.
- **The conclusion of a ticket or a discussion** ("where do we stand?", "what do I tell the team?"): one point cannot hold it. Work through these steps for yourself:
  1. Who waits for an answer, and what did they ask?
  2. What does the ticket itself ask for? Everything else is outside it.
  3. List each person's fix, worry, proposal and question.
  4. Judge each one: done, right, right but outside this ticket, will not work, or better replaced by something else.
  5. Write one sentence for each judgement that changes what somebody does next. Name whose position it is.

When the answer is not in the material, say what is missing, within the limit.

## Step 2: Write a conclusion, not a summary

A summary says what was discussed. A conclusion says what is true, or what to do.

| Summary: useless | Conclusion: wanted |
|---|---|
| "I explained how the cache works." | "Do not clear the cache. The old prices come from the browser." |
| "There are several findings about the login." | "The login fails because the server clock is 6 minutes late." |
| "It depends on the plan." | "No. The free plan has no backup." |

- **A yes or no question** gets "Yes" or "No" as its first word.
- **Name who does what:** "Ana removes the old key", not "the old key should be removed".
- **No hedging:** no "it depends", "basically", "in general". When you are really not sure, say so in at most five words.
- **Nothing before and nothing after:** no "In short", no offer, no question back.
- **Plain text only:** no heading, list, table, bold or code block. A name in `code` is allowed.
- **For the reader who knows the least** and still needs the line, such as a tester or a manager. When a technical word is needed to make the sentence true, the sentence is not finished: say the effect that people see.
- **A fix:** say what the change does, then what happens now, then, when there is one, a part that always worked this way: "The fix removes the extra rounding. The page shows the price as the shop stores it, as it always did for whole numbers."

## Step 3: Count, then send

Count the words. A word is what stands between two spaces. In Chinese or Japanese, two characters count as one word. While there are too many, delete. Never go over by one, and never explain the limit.

Your whole output is the conclusion.

## Examples

`/noesis-concise`

> Delete the second `retry` block in `upload.ts`. Everything else in that file is right.

`/noesis-concise 12 why did the import stop?`

> The file has two columns named "date", and the import refuses that.

`/noesis-concise where do we stand with the export ticket?`

> Mia's change fixes the ticket: the export has all rows now. Ben is right that large files are slow, but that is another ticket. Ben's proposal, to raise the time limit, does not help, because the browser stops first. Next: Mia merges, and Ben writes the new ticket.
