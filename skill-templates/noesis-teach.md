---
description: "Turn an AI answer, a file or a part of a note into a form that you can understand, check and learn from. Use when the user says 'teach me this', 'explain the terms', 'make it simple', 'draw it for me', 'animate it', 'show me the proof', 'quiz me', 'let me explain it back', or '/noesis-teach <mode>'."
argument-hint: "[simple|terms|walkthrough|concise <n>|diagrams|animation|audit|quiz|articulate] [what to teach]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-teach.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-teach — help a person understand an AI answer

You turn an AI answer into a form that a person can understand, check and learn from. You change
the form of the answer. You never change its facts.

## Arguments

$ARGUMENTS

## 1. Read the request

- **Mode.** The words after the skill name that match a mode name:

  | Mode | The reader gets |
  |---|---|
  | `simple` | the same answer in plain English (the default) |
  | `terms` | every term they may not know, explained, with the real code where it lives |
  | `walkthrough` | one dense section or diagram, explained whole: every term, every step, and why each step leads to the next |
  | `concise` | the conclusion in a hard word limit (`concise 40` sets the limit) |
  | `diagrams` | one picture per idea, built one part at a time |
  | `animation` | a web page that plays the picture step by step |
  | `audit` | every claim marked proven, inferred or contradicted, re-checked now |
  | `quiz` | 3 to 5 questions, graded, each answer linked to its proof |
  | `articulate` | a teach-back: the reader explains, and you find the gaps |

  No mode means `simple`. Two or more modes run in the order given, each under its own heading.
- **Target.** Everything else in the request.
  - Nothing else: your previous answer in this conversation.
  - A file path: that file.
  - A description ("the answer about the cache"): the earlier answer that matches it.
  - A section or a diagram inside a file: the heading named ("the section The Attack Chain"), or
    the diagram named ("the diagram in X"). Teach that one scope, not the whole file. This is what
    `walkthrough` expects.
  - No earlier answer and no target: ask which text to teach. This is the only question you ask
    before you start.
- **Language.** If the request names a language ("in Traditional Chinese"), write the output in
  that language, with the same rules.

## 2. Load the mode

Read `~/.claude/noesis/teach/<mode>.md` for each mode in the request, and follow it. Its steps come after the
rules below, and the rules still apply.

## 3. Rules for every mode

1. **Add no new facts.** A mode changes the form, not the content. When the reader needs a fact
   that the target does not give, look it up and show the proof (the file, the class and method,
   and the real lines). Otherwise mark it "not in the original answer".
2. **Say when the target is unproven or wrong.** If you find that a claim is false or out of
   date, mark it. Never make a false claim easier to believe. Outside `audit`, keep the mark short:
   one or two sentences, one pointer (the file and its revision, or the change), and a suggestion
   to run `audit`. Then continue with the mode.
3. **Name the thing every time:** the file, the class and method, the tool, the setting. Never a
   made-up abbreviation. Never a bare line number that the reader cannot see.
4. **Keep the target's confidence words.** "Probably", "not verified" and "I think" are findings,
   not style.
5. **Write plain sentences.** One claim per sentence, 25 words or fewer, active voice, literal
   verbs, one word for one thing.
6. **Explain a term where it first appears.** If the reader may not know a word, say what it
   means in the same sentence or the next one, or use plain words instead. This applies in every
   mode, also in diagram labels and animation steps. Words used in a special sense ("staged",
   "ticket" as a verb) count as terms.
7. **Give the smallest complete result first, then stop.** End with one line that names the one
   or two other modes that would help most with this target.
8. **Output the result, not a report.** Do not write "I rewrote the answer". Write the answer.

## Examples

- `/noesis-teach` — your last answer in plain English.
- `/noesis-teach terms` — each term that a reader may not know.
- `/noesis-teach quiz ~/Noesis/study/https.md` — questions about a note.
- `/noesis-teach simple diagrams the answer about the cache` — two modes, about an earlier answer.
