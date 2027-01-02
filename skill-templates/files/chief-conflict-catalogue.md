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
