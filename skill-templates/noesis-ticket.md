---
description: Work a Noesis Jot ticket (TCK-<n>) from this Claude Code session — bind it, link the running session to it, keep its status current, refine its text within the word limit, ship it, reset the binding, or list your tickets.
argument-hint: TCK-<n> | link TCK-<n> [status] [--force] | status [<status>] | refine | ship | reset | list [<tag>]
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-ticket.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

The Noesis Jot page is the user's quick-note board. Each ticket (TCK-<n>) shows a work status and which Claude Code session, on which computer, is working on it. This skill keeps that page true while you work.

The ticket tools (`mcp__noesis__backlog_bind`, `backlog_set_status`, `backlog_ship`, `backlog_merge`, `backlog_unbind`, `backlog_refine`, `backlog_tags`, `backlog_get`) are bookkeeping on the user's own ticket, which the user asked for. Calling them in plan mode is expected.

## Arguments

$ARGUMENTS

## The status ladder

| Status | Set it when |
|---|---|
| `planning` | you start reading the ticket and the code, and writing a plan (plan mode) |
| `ready_to_implement` | your plan is presented and waits for the user's approval |
| `implementing` | the user approved the plan and you are building it |
| `iterating` | the first version is delivered; the user is testing it and asking for changes |
| `ready_to_merge` | you judge the work complete: every piece of feedback is done, or the state file of a `/noesis-loop` says `Loop-state: COMPLETE`. Only the user's "ship it" is left: ask for it with a question (see "Waiting for ship it" below). If the user must do something first (create a store, set a key, answer a question), post that step on the ticket as a question and keep the status at `iterating` |
| `deploying` | you are merging, pushing and verifying the deployment |
| `shipped` | the change is live in production |
| `merged` | the ticket's request is built as part of another ticket; set it with `backlog_merge(key, into)` (see "Merging two tickets" below) |

`created` and `dropped` are the user's to set, on the page. Never skip a step you actually went through, and never claim a status you have not reached.

## Sub-commands

### `TCK-<n>` — start a ticket

1. `backlog_get(key)` and read the ticket: the refined text if there is one, otherwise the draft. Its pictures (screenshots the user pasted or attached) follow the JSON as images. Look at each one: they are part of the request.
2. `backlog_bind(key)`. It sets `planning`.
3. Work on it. Move the status up the ladder as you go.

### `link TCK-<n> [status] [--force]` — link the session you are already in

Use it when this session is already working and the ticket was never handed over, or after `/clear`: you then no longer remember the ticket, and `link` tells you again which ticket it is and what status it has. (The binding keeps the session id the MCP server started with, which does not change on `/clear`.)

1. With a status, bind with that status. Without one, pick the status that matches where this session really is:
   - in plan mode → `planning`;
   - a plan presented and waiting → `ready_to_implement`;
   - an approved plan, and code being changed → `implementing`;
   - a first version delivered, and the user giving feedback → `iterating`;
   - a `/noesis-loop` whose state file says COMPLETE → `ready_to_merge`;
   - a `/noesis-loop` that is COMPLETE-PARTIAL, or work that waits on a step of the user's → `iterating`, with the open step posted on the ticket (`backlog_post_message`, kind `question`).
2. `backlog_bind(key, status)`. Pass `force` only when the user wrote `--force`.
3. If the session has already made a plan, refine the ticket once (see `refine`).

If the ticket is bound to another session (`BOUND_ELSEWHERE`), tell the user which computer holds it and change nothing unless they wrote `--force`.

### `status [<status>]`

"This session's ticket" is the one you bound earlier in this conversation, or the one the `tck-session` reminder names. If you are not sure which it is, ask.

Without a status, show the bound ticket's key, status, computer and session. With one, `backlog_set_status(key, status)`.

### `refine`

Rewrite the ticket's text so it matches the agreed plan, and store it with `backlog_refine`. It must stay a jot:

- 70%–120% of the draft's word count (5 words of slack for short drafts; each Chinese, Japanese or Korean character counts as one word);
- the same language as the draft;
- plain sentences or a short list — no headings, no code fences, no increments, acceptance criteria or plan sections.

Refine once when your plan is ready, just before `ExitPlanMode`. Refine again only if the plan changes or the user asks. On `REFINE_LENGTH`, read `draft_words`, `min` and `max` from the error and rewrite to fit. The user's draft is never changed. When the ticket has no title yet, pass `headline`: a short title of about 8 words, in the draft's language.

### The team lead gut

Write it with `backlog_set_gut` when you refine: `kind: "plan"`, at most 40 words on how the ticket can be built. Add a `difficulty`: S (Easy), M (Moderate), L (Hard) or XL (Very hard). When the work is complete, rewrite it with `kind: "built"`, on how it was built.

### `ship` — the ship step

It starts when the user says "ship it", "merge to main", "push it" or "verify the deployment".

1. Set the ticket to `deploying` (`backlog_set_status`).
2. Merge and push. With the ticket hook, the push is read back: a bound ticket whose work is in the pushed range moves to `deploying` by itself, and every other open ticket in the range is listed.
3. Verify the live deployment.
4. With the user's yes, set the ticket to `shipped`. For each other ticket the hook listed, ask the user, then call `backlog_ship(key, commit)` with the commit the hook names. It ships a ticket at `ready_to_merge` or `deploying` whose work is merged, even when another (often ended) session holds it.
5. When you commit or push work that belongs to another open ticket (for example, changes its session left uncommitted), name that ticket to the user. With the user's yes, ship it with `backlog_ship(key, commit)` once the commit is where it runs.

### Waiting for ship it

`ready_to_merge` waits for the user, and the session that set it often ends before the user answers. So the user is asked with a question, never in a sentence at the end of a reply:

- When you set `ready_to_merge` (or bind a ticket at it), end the turn with one AskUserQuestion: header `Ship`, question "Ship TCK-<n> now?", options "Ship it now" and "Not yet". "Ship it now" counts as "ship it": go on with the ship step.
- Only the Chief of Staff brings back a ticket that has waited at `ready_to_merge` for a day or more (TCK-2136). With the ticket hook, the Chief of the ticket's Jot space gets the list at most once a day and names each ticket in its report (`/noesis-chief`). Do not ask the user about a waiting ticket that this session does not hold: the hook refuses a question with the header `Waiting` that names one. The exception is a ticket whose work your own commit holds, or that the hook lists after your push: ask about it as steps 4 and 5 of the ship step say.

### `reset`

`backlog_unbind(key)` for this session's ticket. The status stays as it is.

### `list [<tag>]`

Call `backlog_get` with no filter, and keep the tickets whose status is in progress (`planning` to `deploying`). Show key, status, computer and the first line of each.

With a tag (`list Customer A`), or when the user asks for the tickets with a tag, call `backlog_get` with `tag`, and keep every ticket that is not Shipped, Merged or Dropped, the ones at `created` too. The server compares the whole tag and ignores case. When no ticket has the tag, show the tags in use (`backlog_tags` with `action: "list"`).

When the user asks to tag tickets, call `backlog_tags` with `action: "add"` or `"remove"`, the `keys` and the `tags`. It adds and removes only the tags you name, so a ticket's other tags stay. Reuse a tag that is in use before you make a new one.

## The space of a new ticket

Every ticket is in one Jot space, and a space can say what it is for. Before you create a ticket, read `backlog_spaces` and pass as `space` the one whose description fits the request. A space with a `system_key` is built in and is not a choice. When no description fits, leave `space` out. When the answer of `backlog_upsert_issue` holds a space check and another space fits better, move the ticket with `backlog_move_tickets`. In both cases, tell the user which space the ticket is in.

## New work in a bound session

This is the standard procedure, not a special case. When this session holds a ticket and a new plan starts, decide first whether the plan belongs to that ticket.

- **It belongs** (a fix, the next round, a change the user asked for): re-plan the same ticket. Set it to `planning`, refine its text again if the scope changed, and give it a short title if its title is the whole draft (`backlog_upsert_issue(key, title)`, using the user's first sentence). Ask nothing.
- **It does not belong, or it deserves its own ticket:** before `ExitPlanMode`, suggest a new ticket and say why in one sentence. The user may decline; then re-plan the same ticket as above. If they agree, do these steps in this order, because a status change needs the binding:
  1. Set the current ticket to the status it really reached (`backlog_set_status`).
  2. Create the new ticket with `backlog_upsert_issue`, in the space that fits it (see "The space of a new ticket"). Its text is the user's own words for the new request.
  3. A short session: `backlog_bind(new key, switch: true)`, which releases the old ticket. A long session: `backlog_unbind` the old ticket and leave the new one for a new session, which binds it there.
- **Not sure:** ask the user once.
- **New input on delivered work (TCK-2000).** When the user types new input into a session whose ticket is at `ready_to_merge` or `iterating`, and it asks for a change or reports a problem (often after a manual test), first post the user's request on the ticket with `backlog_post_message` (their own words, with the English corrected), and set the ticket to `iterating`. The Chief of Staff and Live-Chat read the ticket, not this session. The ticket hook reminds you. A plain question, a "ship it" or an answer to the hook's own question is not new input.
- **A closed ticket never moves.** If the bound ticket is `shipped`, `merged` or `dropped` and a new plan starts, release it or switch before you present the plan. The server refuses a status change, a bind or a refinement of a closed ticket (`TICKET_CLOSED`), and closing a ticket releases its binding.

## Merging two tickets

When the user agrees to merge two tickets into one, built in the same session and the same loop:

1. The surviving ticket gets the user's words for each request, in order, and one References line that names the merged ticket.
2. Mark the other ticket with `backlog_merge(key, into)`. It leaves the Open list at once, and its row on the page links to the surviving ticket. No binding is needed on either ticket.

Only a ticket at `created` or `planning` can be merged (`NOT_MERGEABLE`), and the target must be another open ticket. `merged` is a closed status, like `shipped` and `dropped`: only the user reopens it, on the page. Never mark a merged ticket `dropped`: Dropped means "we decided not to do this".

## When the hook asks which ticket

With the ticket hook, and a repository listed in `~/.claude/noesis-ticket.json`, a session that holds no ticket cannot approve a plan or `git commit`, `merge` or `push` there. The hook refuses the step and lists likely tickets. Then:

1. Ask the user one `AskUserQuestion` whose header is exactly `Ticket`. The options are up to two likely tickets (label: the key, such as `TCK-12`), then `Create a new ticket from my words`, then `No ticket for this work`.
2. A ticket: bind it at the status the work has really reached (`backlog_bind(key, status)`), then retry.
3. A new ticket: create it from the user's own words (`backlog_upsert_issue`, in the space that fits it), bind it, then retry.
4. `No ticket for this work`: just retry. The hook records the answer for the rest of the session.

Never answer the question yourself, and never bind a ticket the user did not choose. `/noesis-loop` asks this question at its start, before anything can be stopped. A loop that a loop supervisor registered is not stopped at its commits: it gets a note, and goes on without a ticket.

A bound session's commits carry the trailer `Ticket: TCK-<n>` when the repository has the git hook (`scripts/git-hooks/prepare-commit-msg` of this package). If a commit in a bound session is other work, tell the user; with their OK, commit it with `NOESIS_TICKET=none` in front of the command (no trailer).

## While your question or plan waits

With the ticket hook, a question (AskUserQuestion) or a plan (ExitPlanMode) of a bound session usually opens no dialog. It waits for the Chief of Staff or the user. The server rings the user's browsers by itself while it waits, so do not remind the user yourself.

The user can also write to you while it waits: in this terminal, or on the Chief of Staff page. Your question or plan is then refused. The refusal starts with `[chief] The owner wrote to you` and holds the user's words. Do what it says:

1. **Words typed in the terminal about a question.** Reply to the user. When the words already answer the question, go on with that answer. When you still need the answer, ask again.
2. **Words from the page.** Reply, and always ask again in the same turn. The page shows your reply only together with your next question or plan. When you end your turn without one, the user never sees the reply.
3. **Words about a plan.** They never approve the plan, also when they sound like a yes. Stay in plan mode, reply, and call ExitPlanMode again.
4. **`Ask the same thing once more`.** When a refusal says this, ask the same question or show the same plan again at once. Do not repeat your reply: the hook needs this step to read it.

After such words, only the user can answer your next question or plan, not the Chief of Staff. When the words ask for a change to delivered work, also post them on the ticket (`backlog_post_message`) before you start on it.

## Rules

- One ticket per session. `SESSION_BUSY` means this session holds another ticket: switch (`switch: true`) only when the user clearly hands over the new one, never because a ticket is merely mentioned.
- `RESET_BY_OWNER` means the user reset this session's binding on the page. Bind again (`force: true`) only if the user asks.
- `TICKET_CLOSED` means the ticket is Shipped, Merged or Dropped. Do not retry and do not force it: only the user reopens a ticket, on the Jot page. For new work, create a new ticket that names the closed one.
- With the optional ticket hook (`noesis-mcp setup --with-ticket-hook`), the plan steps move by themselves: Ready to implement at `ExitPlanMode` (only from `planning`), Implementing when the plan is approved, and `planning` again when a presented plan is rejected. A push that carries the bound ticket's work moves it to `deploying`. The hook changes no other status and never sets `shipped`, so set every other one yourself — including `planning` before you re-plan a ticket that is further along.
- At a session start the hook says only one thing: after `/clear`, the tickets bound to this folder. The Chief of Staff of a space gets the lists of that space's bindings idle for 24 hours and of its waiting tickets whose branch is already merged (TCK-2136). After a push to the deploy branch, the session that pushed still gets the other open tickets whose work is in the push or whose branch is merged. Release a binding (`backlog_unbind` with `force`) or ship a ticket (`backlog_ship`) only on the user's yes.
- Never put the full plan on the ticket. Nobody reads the long version; the ticket stays a jot.
