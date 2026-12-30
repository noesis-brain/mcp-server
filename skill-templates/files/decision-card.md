# Decision Cards: how an agent asks the owner to decide

A Decision Card is the form in which the Chief of Staff (`/noesis-chief`) or a loop (`/noesis-loop`) asks the owner to decide something. The owner is the slowest step when several sessions run at the same time: a question can wait for hours. So a card is complete, short and checked.

The aim is not few words. The aim is that the owner can decide from the card alone, without opening the session. A short card that leaves out a fact that the owner needs is a bad card.

## 1. What needs a card

Not every choice is a question. There are three kinds:

| Kind | Examples | What happens |
|---|---|---|
| **Rule** | one ship at a time; the next free version; "rename your migration file"; "rebase after that ship" | The agent applies it and writes it down once. No card and no question. |
| **Judgment call** | the ship order of two tickets; which ticket rebases; an assumption about the scope; the next ticket | The agent decides. The call goes to the owner's review list, or it is only written down. When the owner switched the category off, it waits as a card. |
| **Owner gate** | a change of the production database; publishing a package; merging two tickets; stopping a session | Always a card. Only the owner answers it. |

The owner sets the mode of each category on the Chief view of the Jot page (Thresholds).

## 2. The card

```text
Decide: <one question, at most 25 words>
Recommended: <letter> - <why, in a full sentence>
  A. <option> - if chosen: <what happens>. Undo: <how, or "none">
  B. <option> - if chosen: <what happens>. Undo: <how>
Blocks: <tickets and sessions that wait, and since when>, or "nothing"
Why I did not decide: <the rule that gives this decision to the owner>
Words:
- <term>: <what it means, in one line>
Proof: <a link or a path that the owner can open>
```

### The rules for each line

- **Decide** asks one question, and names what it is about: "TCK-12 or TCK-15", never "the first or the second".
- **Recommended** starts with the letter of an option, and then says why. The owner can approve it as it is.
- **The options** have the letters A to D, two to four of them. Each one says what happens and how to undo it. Say so when nothing undoes it.
- **Blocks** shows what the waiting costs. Give measured times only.
- **Why I did not decide** names the rule. When no rule applies, decide yourself and send no card.
- **Words** explains each term that a person outside of the session cannot know.
- **Proof** is one place where the owner can check the facts.
- Write plain sentences: `~/.claude/noesis/note-rules.md`, part 6.

## 3. The risk of a choice

Answer the questions of the rubric. The level comes from the answers, not from your opinion.

| Level | When |
|---|---|
| L0 | It can be undone, and it touches only the worktree of this ticket. |
| L1 | It can be undone, and it touches shared files, the main branch or something that several sessions use. |
| L2 | Users see it, or undoing it is expensive. |
| L3 | It cannot be undone: production, its data, a published package, money, security. |

Low confidence, or a fact that nobody measured, raises the level by one.

## 4. How to write a card

1. **Write the questions first.** Before anybody reads the card, write 4 to 6 questions with fixed answers: YES, NO, the letter of an option, ticket keys, or NONE. Ask about the facts that the decision needs: the recommendation, how to undo each option, who waits, and what each option causes. Never change an answer so that a card passes.

   ```text
   - Which option is recommended? A
   - Can the chosen option be undone later? NO
   - Which tickets wait for this decision? TCK-12, TCK-15
   - If you choose A, must TCK-15 run its tests again? YES
   ```

2. **Write the card.**
3. **Ask three cold readers.** Start three read-only agents at the same time (Agent tool, type Explore). Each one gets only this:

   ```text
   You see this card for the first time, and you know nothing about the
   work behind it. Read no file. Answer each question with YES, NO, a
   letter, the keys, NONE, or CANNOT TELL, and quote the line that told
   you. Then list the terms that you cannot explain, and one fact that you
   would need before you choose.

   <the card>

   <the questions, without their answers>
   ```

4. **Compare.** The card fails when an answer is wrong (CANNOT TELL is wrong too), when two readers do not know the same term, or when two readers miss a fact.
5. **Repair and ask new readers,** at most twice: rewrite the line that was misread, explain the term under Words, add the fact. A card that still fails is sent with the line "cold readers: <n> mismatch".
6. **Send one card at a time.** The one that blocks the most work goes first.

The writer never judges the answers by feeling. The session that asks knows the facts, so it does not see which ones it left out. Only a reader without the session finds that.

## 5. An example

### A card that fails

```text
Decide: Should 12 go before 15 in the lane?
Recommended: A - fewer C3 overlaps, so the second rebase is cheaper.
  A. 12 first - if chosen: 15 rebases and does a rerun. Undo: none.
  B. 15 first - if chosen: 12 rebases and does a rerun. Undo: none.
Blocks: TCK-12, TCK-15
Why I did not decide: ship is a gate.
Proof: the scan log
```

The readers do not know "lane", "C3 overlaps", "rerun" and "gate", and they cannot tell what runs again.

### The same card, repaired

```text
Decide: Which ticket should go to production first, TCK-12 or TCK-15?
Recommended: A - TCK-12 changes fewer of the files that TCK-15 also
  changes, so the second ticket has fewer conflicts to repair.
  A. Ship TCK-12 first - if chosen: TCK-15 moves onto the new main
     branch, repairs the conflicts, and runs all tests again (about 20
     minutes). Undo: none.
  B. Ship TCK-15 first - if chosen: TCK-12 does the same. Undo: none.
Blocks: TCK-12 (waits 3 h), TCK-15 (waits 1 h)
Why I did not decide: you switched "ship" off on Thresholds, so the
  order waits for you.
Words:
- main branch: the branch that goes to production.
- conflicts: places where both tickets changed the same lines.
Proof: https://noesisbrain.com/backlog/TCK-12
```

The repaired card is longer, and that is right: it says the facts that the decision needs.

## 6. A card in the terminal

When a card must be answered in the session, ask it with one AskUserQuestion. The question is the Decide line. Each option has a label of at most five words, the recommended one first with "(Recommended)", and its "if chosen" and "Undo" text as the description. Write the lines Blocks, Why I did not decide, Words and Proof into the reply just before the question. An agent never answers an owner gate.
