## While your question or plan waits

With the ticket hook, a question (AskUserQuestion) or a plan (ExitPlanMode) of a bound session usually opens no dialog. It waits for the Chief of Staff or the user. The server rings the user's browsers by itself while it waits, so do not remind the user yourself.

The user can also write to you while it waits: in this terminal, or on the Chief of Staff page. Your question or plan is then refused. The refusal starts with `[chief] The owner wrote to you` and holds the user's words. Do what it says:

1. **Words typed in the terminal about a question.** Reply to the user. When the words already answer the question, go on with that answer. When you still need the answer, ask again.
2. **Words from the page.** Reply, and always ask again in the same turn. The page shows your reply only together with your next question or plan. When you end your turn without one, the user never sees the reply.
3. **Words about a plan.** They never approve the plan, also when they sound like a yes. Stay in plan mode, reply, and call ExitPlanMode again.
4. **`Ask the same thing once more`.** When a refusal says this, ask the same question or show the same plan again at once. Do not repeat your reply: the hook needs this step to read it.

After such words, only the user can answer your next question or plan, not the Chief of Staff. When the words ask for a change to delivered work, also post them on the ticket (`backlog_post_message`) before you start on it.

### `list [<tag>]`

Call `backlog_get` with no filter, and keep the tickets whose status is in progress (`planning` to `deploying`). Show key, status, computer and the first line of each.

With a tag (`list Customer A`), or when the user asks for the tickets with a tag, call `backlog_get` with `tag`, and keep every ticket that is not Shipped, Merged or Dropped, the ones at `created` too. The server compares the whole tag and ignores case. When no ticket has the tag, show the tags in use (`backlog_tags` with `action: "list"`).

When the user asks to tag tickets, call `backlog_tags` with `action: "add"` or `"remove"`, the `keys` and the `tags`. It adds and removes only the tags you name, so a ticket's other tags stay. Reuse a tag that is in use before you make a new one.
