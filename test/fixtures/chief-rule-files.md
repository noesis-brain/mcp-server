# The conflict catalogue of the Chief of Staff

These are the conditions that come up when several Claude Code sessions build tickets at the same time. The Chief of Staff (`/noesis-chief`) reads this list on each pass. For each condition it says how the Chief finds it, what the Chief does alone, and what waits for the owner.

## Words of this list

- A **rule** is applied and written down once. A **judgment call** is decided by the Chief, and the owner can review it. An **owner gate** always waits for the owner, as a card (`decision-card.md`).
- "Scanner" means `coord-scan.mjs`, which only reads.
- The rows C3 to C9, C11 and C12 are about files that only the repository of Noesis has. The scanner looks for them only there. In your own repository they are off.

## The conditions of every repository

| Row | Condition | What the Chief does | What waits for the owner |
|---|---|---|---|
| C1 | Two tickets are ready to ship, or two sessions want to ship one ticket | One ship at a time, until the result of the last one is checked. The order is a judgment call: first a ticket that others depend on, then the one with fewer conflicts, then the one that waits longest. After a ship, tell the next session to rebase and to test again. | A ship when the owner switched ships off, or when it includes an owner gate. Two sessions with one ticket: the card `stop-session`. |
| C2 | Two tickets change the same files, or their branches conflict | Judgment call: which ticket rebases | Nothing, unless both orders are risky |
| C10 | A test server of a shipped ticket or a dead session still runs | Put it on the list. Never stop a process of a live session. | The review of the list |
| C13 | Two active tickets work in one worktree | Warn both sessions. Neither may stage files of the other. | Merging the tickets, or splitting the worktree |
| C14 | Two open tickets change the same feature | Judgment call: the order | Merging the tickets |
| C15 | A shipped ticket changed files that another ticket uses, also one that is still planned | Tell that session what changed, and to read these files again | Nothing |
| C16 | A branch is behind the default branch, or merging it would conflict | Tell the session to rebase | Nothing |
| C17 | A session waits, is idle, is paused, stopped at a usage limit, or is gone | Show its state. Mark a dead session of this computer as gone (`coord-close.mjs gone`), and order the queue around it. | Stopping a session |
| C18 | The shared settings of Claude Code changed: a hook, a skill, `noesis-mcp setup` | Tell the sessions | Nothing |
| C19 | A question to the owner blocks sessions | Show what each card blocks and for how long. The card that blocks the most goes first. | The card |
| C20 | A finished session is still open, or its Chrome tabs are | Ask it "Can I close the session?". Read its last reply, and close it when its ticket is Shipped and the check says yes. Close only tabs that surely belong to nobody. | The answer, when a session asks something. The yes in `/noesis-chief close`, for a ticket that was Merged or Dropped. A session without a ticket: you close it |
| C21 | A process without a parent has used half a CPU or more for 15 minutes, in a ticket's worktree or in a scratch folder of Claude Code, and serves no port | Stop it with `coord-hot.mjs stop`, which reads each fact again. Then record it. | Nothing |

## The conditions of the repository of Noesis

| Row | Condition | What the Chief does | What waits for the owner |
|---|---|---|---|
| C3 | Two tickets change files that nearly every ticket changes, such as the language files | The later ticket merges these files again when it rebases | Nothing |
| C4 | Two migration files have the same number | The later ticket takes the next free number | Nothing |
| C5 | Two tickets change the same database table | Judgment call: the order | Only when both change the same columns |
| C6 | A change of the production database | One at a time, with the lease `prod-schema` | Every such change |
| C7 | Two tickets change the MCP package, or its version is not above the one on npm | Give out the next version, and order the publishes | Every publish |
| C8 | The main checkout is behind, or its built MCP package is older than its source | After a ship: pull, build, and tell the sessions to run `/mcp` | Nothing, unless the server answers `CARD_REQUIRED` |
| C9 | Two full test suites run on one test database | One suite at a time | Nothing |
| C11 | Two sessions want the same port or the same local host name | Each session gets its own (`coord_port`) | Nothing |
| C12 | A shipped ticket changed the installed packages | Tell the other sessions to install them again | Nothing |

## Which ticket works in which worktree

The fields `branch` and `worktree` of a ticket are often empty. The scanner goes through these signs in this order:

1. the folder of the bound session (`claude agents --json`);
2. the folder in the register of a loop supervisor, when there is one;
3. the name of a worktree: a branch with `tck-<n>`, or a folder that ends with `-tck-<n>`;
4. the field `worktree` of the ticket.

A ticket whose only match is the main checkout has no worktree of its own. The scanner compares it with no other ticket.

## Closing sessions and tabs (C20)

`coord-close.mjs check --all` gives each session on this computer an answer: yes, no or maybe.

### What the answers mean

- **No** has reasons, and each reason names who repairs it: the Chief, the session or the owner. Examples are an open ticket, uncommitted work, a running process, a port, a lease, a question to the owner in the last reply, and a missing answer.
- **Maybe** is a session without a ticket. Only the session itself can say more.
- **After you close** lists what this session did not cause. It blocks nothing.
- A fact that the check could not read is a reason too. So a failure never looks like a yes.

### What happens with the tabs

`coord-tabs.mjs list` names each tab that belongs to a ticket: left for the owner's check, in use, done, its server stopped, or its session ended. The Chief closes a tab only when its address names a ticket, the ticket is closed or its server and session are gone, and it is not the front tab of its window. It only counts every other tab.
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
