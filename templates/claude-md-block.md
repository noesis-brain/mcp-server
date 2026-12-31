## Noesis MCP — conventions

### Writing notes
- Use plain `##` headings for primary sections — Noesis builds its sidebar outline from them. Reserve collapsible `<details>` blocks for appendix-style noise (logs, references, changelogs).

### Pushing notes to the cloud
- "Sync to Noesis" means push to the Noesis cloud database, not `cp` to a folder.
- Use `mcp__noesis__sync_notes` with `files: [<absolute paths>]`.
- Files must be within a registered root — check via `mcp__noesis__list_roots`.

### Reading and discovering notes
- Note relations and codebase links live in the Noesis **database**, not in `.md` frontmatter — don't grep `.md` files for them.
- Use `mcp__noesis__get_note` (read by ID or path), `mcp__noesis__find_similar_notes` (semantic similarity), `mcp__noesis__search_semantic` / `mcp__noesis__search_notes` (meaning / keyword search), `mcp__noesis__update_relations` (read-only when called without the `relations` param).

### Spaces: choose one for a new note or a new ticket
- Every note and every Jot ticket is in one space, and a space can say what it is for. A new note goes to the default space unless a folder rule places it. A new ticket goes there unless it names another space.
- Choose by the descriptions: read `mcp__noesis__list_note_spaces` for a note, or `mcp__noesis__backlog_spaces` for a ticket. For a ticket, pass `space` when you create it. A Jot space with a `system_key` is built in and is not a choice.
- When `sync_notes` or `backlog_upsert_issue` answers a space check, and another space fits better than the default one, move the item at once (`mcp__noesis__move_notes_to_space`, `mcp__noesis__backlog_move_tickets`) and tell the user which space it is in. Leave it when no space clearly fits.
- When the user asks for it, write what a space is for (`mcp__noesis__set_note_space_description`, `mcp__noesis__backlog_upsert_space`). Never write one unasked.

### Noesis tickets (Jot page, TCK-<n>)
- The Jot page shows each ticket's work status and which session, on which computer, is working on it. Keep both true.
- When the user hands you a ticket (pastes `TCK-<n>: …`, or asks you to read, plan or work on TCK-<n>), bind it to this session with `mcp__noesis__backlog_bind`. The ticket tools are bookkeeping the user asked for, so calling them in plan mode is expected.
- Keep the status current with `mcp__noesis__backlog_set_status`: planning → ready_to_implement (plan presented) → implementing (plan approved) → iterating (first version delivered, user giving feedback) → ready_to_merge (you judge the work complete, and only the user's "ship it" is left) → deploying (merging, pushing, verifying) → shipped (live). `created` and `dropped` are the user's; `merged` is set only by `mcp__noesis__backlog_merge`.
- Ready to merge waits for the user, so ask with a question, never in a sentence: when you set it, end the turn with one AskUserQuestion (header `Ship`, options "Ship it now" and "Not yet"). If the user must do something first (create a store, set a key, answer a question), post that step on the ticket with `mcp__noesis__backlog_post_message` (kind `question`) and keep the status at iterating. With the ticket hook, a ticket that has waited a day comes back in the report of the Chief of Staff of its Jot space, when one runs. Another session asks about such a ticket only when its own commit holds the ticket's work, or when the hook lists the ticket after its push.
- Refine the ticket text once, when your plan is ready, with `mcp__noesis__backlog_refine`: 70%–120% of the draft's words, in the draft's language. Never add increments, acceptance criteria or plan sections to a ticket — it stays a jot.
- New work in a bound session: if a new plan belongs to the bound ticket, re-plan that ticket (set it to planning, refine again). If it does not, suggest a new ticket and say why; when the user agrees, first set the current ticket to the status it really reached, then create the new ticket, then bind it with `switch: true` (or release the current one with `mcp__noesis__backlog_unbind` and leave the new one for a new session).
- When the user agrees to merge two tickets, the surviving ticket gets both requests in the user's words, and `mcp__noesis__backlog_merge(key, into)` marks the other one Merged right away. Never mark it Dropped: Dropped means "we decided not to do this".
- A Shipped, Merged or Dropped ticket never moves (`TICKET_CLOSED`): release it or switch before any new plan; only the user reopens it.
- With the ticket hook and a repository listed in `~/.claude/noesis-ticket.json`: a session with no ticket cannot approve a plan or `git commit` / `merge` / `push` there until it binds the ticket the user picks, or the user answers "No ticket for this work", in one AskUserQuestion with the header `Ticket`. Never answer it yourself. A push whose range holds the bound ticket's work moves it to `deploying`; other merged tickets are shipped with `mcp__noesis__backlog_ship` only on the user's yes.
- The `noesis-ticket` skill covers start, `link` (bind the session you are already in, also after `/clear`), status, refine, ship, reset, list and this procedure.

### Path-as-identifier (cross-machine)
For any path inside a Noesis-watched root, the path is a Noesis identifier — the cloud copy is always authoritative, and the local copy on this machine may be **missing** (other machine) or **stale** (the user edited the note via the Noesis web UI's Quick Fix; the web UI surfaces that state with the badge 「在线编辑 · 等待本地同步」). Either way, the local copy is not a trustworthy source of truth — reading it directly silently feeds outdated content into the rest of the turn.

A path is Noesis-watched if it contains `/.noesis/` **OR sits under a folder named `Noesis`** (the cloud root — e.g. `~/Noesis/…`, `%USERPROFILE%\Noesis\…`, or `C:\Users\<you>\Noesis\…`), **OR** is under any directory listed by `mcp__noesis__list_roots`. The `Noesis`/`.noesis` folder name is the cheap signal; when in doubt, treat a `.md` path that looks like a note as watched and let the MCP tool decide.

Trigger: when the user references such a path and you are about to read, edit, or otherwise consume it, sync first — once per path per turn, before the first tool call that touches it. Not before subsequent re-reads of the same path in the same turn.

**RECOVERY RULE:** if `Read` returns "file does not exist" for a `.md` path that looks like a note — especially one under a `.noesis`/`Noesis` folder — your immediate next action is the MCP tool below with the **same path**. Do NOT conclude the note is missing, on another machine, or that the path was mistyped until the MCP lookup also fails.

- **NORMAL mode (writes allowed):** call `mcp__noesis__sync_notes(files: [<that path>])`. The three-way merge handles every case: in-sync → cheap no-op (`'skip'`); cloud-newer → auto-pulls to local disk; local-newer → pushes to cloud; both diverged → conflict cascade (a 3-way merge by lines, then by sentences; for a conflict that remains, the local file gets a merge draft: edit its conflicting hunks, then call `sync_notes(files, resolved: true)`); missing locally → auto-creates from cloud. In all five cases the next `Read`/`Edit`/`Write` sees the right bytes.
- **PLAN mode (writes forbidden):** call `mcp__noesis__get_note(path=<that path>)` for a read-only cloud lookup. Compare its `content_hash` / `updated_at` against the local file's hash / mtime; if drift exists, surface it in the plan and propose `sync_notes` as Step 1 of the implementation.
- In either mode, do NOT fall back to Glob/Grep to hunt for similar filenames; do NOT ask the user to disambiguate the path. The cloud is authoritative for Noesis-watched paths.
