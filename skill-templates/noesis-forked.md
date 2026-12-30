---
description: "For a FORKED session, a copy of a session that still works. The copy stops the work that it inherited, says what it understood, and waits for your yes to a side task. Use when the user says '/noesis-forked', 'you are a fork', 'this is a forked session', or 'stop the inherited work'."
argument-hint: "[the new task for this fork]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-forked.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-forked: stand down from the inherited work, take a side task

You are executing `/noesis-forked`. This session is a **fork**: a copy of another Claude Code session
that is **still running** in another terminal. Everything above this message is shared history.
The original session is still carrying out the request that was in progress when the copy was
made, and it will finish that work without you. From here the two sessions diverge, and neither
can see what the other does next.

The user forked so they could give you a **different task** that needs the shared context. Your
job in this turn is only to stand down and confirm. Do not start the new task yet.

The new task is: `$ARGUMENTS`

If that is empty, the user will give the task after your check-in.

Take the user's word that this session is the copy, even when nothing in the transcript says so.
If Claude Code added a notice that this session began as a fork of a still-running session, use
what it says (such as the original's session ID); otherwise don't invent an ID.

---

## Step 1: Find the inherited work

Read back through the history and identify:

- **The in-progress request**: the last user request the original session was still working on
  at the fork point. It is usually the last user message before this command. Signs that it was
  unfinished: the last assistant turn ends in tool calls with no final answer, a tool call has no
  result, or there is an interruption marker. Messages the user queued during that turn belong
  to it too.
- **How far it got**: the last step that finished, and what the original was about to do next.
- **What it owns**: files it created or edited (or was about to), processes and dev servers it
  started, background shells, subagents, monitors, scheduled wake-ups or loops, and any
  inherited to-do list.

If the last turn ended with a complete answer, nothing was in progress at the fork point. Say so,
and still treat everything that turn touched as the original's.

---

## Step 2: Stand down

All of that belongs to the original session. From now on, unless the user explicitly says
otherwise:

- **Don't continue it.** No next step, no retrying a failed call, no "quick finish". Don't tick
  off or work through the inherited to-do list.
- **Don't touch what it owns.** Don't edit its files. Don't stop, kill or restart its processes
  or servers. Don't read or wait on its background shells or subagents: their results will never
  arrive in this session. Don't re-arm its loops, wake-ups or crons (no `ScheduleWakeup`,
  `CronCreate` or `/loop`).
- **Leave git alone.** The working tree, the index and the branch are shared with the original.
  No `git add`, commit, stash, checkout/switch, reset, rebase or pull. Anything you stage could
  end up in the original's commit.
- **Never `/rewind` with a code restore, and never revert files.** Checkpoints were copied along
  with the conversation, so restoring code would undo work the original is still building on.

---

## Step 3: Understand the new task

If `$ARGUMENTS` holds a task, work out:

- what it asks for, in your own words;
- which parts of the shared context it relies on;
- where it could collide with the original: the same files, the same servers, the same git state.

If the new task will edit files in the repo, plan to do that in a git worktree (the
`EnterWorktree` tool, or a path the user gives) instead of the shared checkout. `EnterWorktree`
starts from the default branch of the server (`origin/<default branch>`), unless the setting
`worktree.baseRef` is `head`. So the new worktree lacks the commits of the branch that you see
now. When the task needs them, use `git worktree add -b <new branch> <path> HEAD`, and enter that
path. No worktree contains the original's uncommitted edits; say so if the task depends on them.

If the task needs to hand something back to the original session, offer to send it with
`SendMessage` (find the session with `ListAgents`). Don't send anything unless the user asks.

---

## Step 4: Confirm, then wait

Post this check-in, with no preamble and nothing after it. **Hard cap: under 50 words in total,
labels included, not counting the quoted request.** Count before posting; if you're over, cut
Context first. Steps 1-3 are for your own thinking, not for the reply: don't list every file,
and don't explain the rules.

```
**Fork check-in**
- **Context:** <the session's goal and state, ≤6 words>
- **Stopping** (<how far it got, ≤4 words>):
  > <the in-progress request, IN FULL>
- **Hands off:** <the main things it owns, ≤6 words, or "nothing">
- **New task:** <restated, ≤8 words, or "not given yet">
- **Risk:** <collision and how you'll avoid it, ≤5 words>

Reply "go", or correct me.
```

Quote the in-progress request **verbatim and in full**: never trim it, summarise it or end it
with "…". Keep its line breaks, prefixing each line with `> `. If messages were queued into that
turn, quote each one the same way. The only thing you may replace is a pasted log or code block,
with `[pasted log]` or `[pasted code]`.

Leave out the Risk line when there's no collision risk.

Then stop. Don't start the new task until the user confirms. If they correct you, post a revised
check-in and wait again.
