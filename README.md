# Noesis — Markdown Notes Manager for Claude Code (MCP Server)

[![npm version](https://img.shields.io/npm/v/@noesis-brain/mcp-server.svg)](https://www.npmjs.com/package/@noesis-brain/mcp-server)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![MCP](https://img.shields.io/badge/MCP-Model%20Context%20Protocol-blue)](https://modelcontextprotocol.io/)

Official [Model Context Protocol](https://modelcontextprotocol.io/) server for [Noesis](https://noesisbrain.com), the markdown notes manager for Claude Code. Search, sync, and manage your `.md` knowledge base via more than 100 tools and 34 skills — turn your notes into a first-class context source for every prompt.

## What This Is

Noesis is a personal knowledge management system: you write markdown notes locally, sync them to the cloud, and chat with them through AI assistants. This MCP server is the bridge between [Claude Code](https://claude.com/claude-code) (or any MCP-compatible client) and your Noesis knowledge base.

Once installed and configured, you can ask Claude things like:
- *"Find my notes about authentication architecture"*
- *"Show me the version history of `~/Noesis/projects/server-redesign.md`"*
- *"Sync my local notes with Noesis cloud and resolve any conflicts"*
- *"Generate AI metadata for the 12 notes I edited this week"*

The server is a thin HTTP client to the Noesis cloud API — your data lives in your Noesis account, not in this server.

## Prerequisites

- **Node.js 18+**
- A **Noesis account** at [noesisbrain.com](https://noesisbrain.com) (free tier works)
- **[Claude Code](https://claude.com/claude-code)** (or another MCP-compatible client like Claude Desktop)

## Quick Start

You need a paid Claude plan with [Claude Code](https://claude.com/claude-code), Node.js 18 or newer, and a Noesis account.

**1. Install the Noesis skills.** Run this in a terminal. On a new computer it asks no questions.

```bash
npx -y @noesis-brain/mcp-server@latest setup
```

**2. Open Claude Code and type `/noesis-init`.**

```bash
claude
```

```text
/noesis-init
```

The skill signs you in with your browser, connects Claude Code to Noesis, shows what is ready and what is missing, and helps you make your first note. You press **Allow** on a page of Noesis: no token to copy. Run `/noesis-init` again at any time, for example when the token has expired. It asks what you want to do next.

In this README, `noesis-mcp` is short for `npx -y @noesis-brain/mcp-server@latest`. If you want to type the short name, install it with `npm install -g @noesis-brain/mcp-server@latest`, and run the same command again for each new version.

### Connect by hand

For another MCP client, or when the browser and Claude Code are on different computers.

1. Sign in at [https://noesisbrain.com](https://noesisbrain.com), go to **Settings → API Tokens**, and create a token. It looks like `noe_...`.
2. Run this in a terminal, not in a chat with an AI:

   ```bash
   claude mcp add noesis --scope user -e NOESIS_API_TOKEN="noe_your_token_here" -e NOESIS_API_URL="https://noesisbrain.com" -- npx -y @noesis-brain/mcp-server@latest
   ```

   On Windows, write `cmd /c npx` in place of `npx`. For semantic search, add `-e GEMINI_API_KEY="..."`.
3. Restart Claude Code. `/mcp` shows `noesis` as connected.

To run the server from a clone of this repository, run `npm install` and `npm run build` in it, and write `node /path/to/mcp-server/dist/index.js` in place of `npx -y @noesis-brain/mcp-server@latest`.

## Optional: CLAUDE.md conventions & skills

`noesis-mcp setup` installs Noesis's CLAUDE.md conventions (how Claude reads, writes, and
syncs your notes) and 34 skills. A skill is a command that you type in Claude Code, such as `/noesis-session-note`.

**Start**

- `/noesis-init` — connect Claude Code to Noesis, show what is ready and what is missing, make the first note and the first update.

**Make a note**

- `/noesis-create-study-note` — research a web page or a topic, and write a note that teaches it.
- `/noesis-session-note` — turn this conversation into a note that somebody can read in place of it.
- `/noesis-video-slides-note` — go through a video slide by slide, with a player that stands on each slide.
- `/noesis-video-to-note` — a study note from a talk, a demo or a recording: a timeline, and what each part teaches.
- `/noesis-video-drama-novel` — a drama from YouTube as an English story for a learner, in chapters, with a player at each scene.
- `/noesis-english-video-note` — the useful English of a video, explained in your own language.
- `/noesis-english-speech-note` — correct the English that you spoke with Live, the voice conversation of Noesis.
- `/noesis-live-note` — make a note from one Live conversation: better English, better small talk, what you learned, a meeting record, or your own prompt.

**Improve a note**

- `/noesis-mark-note` — mark a note for study: highlight its key sentences, circle key terms, add short comments and mark headings. You can remove the marks again.
- `/noesis-sort-spaces` — sort the notes of one space, such as the default one, into your other spaces by what each space is for. It moves them only after your yes.
- `/noesis-refine-note` — metadata, structure, tables, diagrams, links and relations of one note or of a set, such as the notes of today or your favorites. It changes your text only after your yes.
- `/noesis-note-diagrams` — check the diagrams of a note, and draw them again as clear pictures.
- `/noesis-study-note-review` — ask a reader who has never seen the note what it does not teach, and fill the gaps.
- `/noesis-skim-read` — generate Skim-Read key parts yourself (no in-app AI) and persist them.

**Keep your notes together**

- `/noesis-sync` — pull web-UI edits, push local changes, resolve conflicts inline.
- `/noesis-find-related` — discover related notes for a note (relations, similar, graph) or a codebase (tech/domain/concept search).
- `/noesis-refine-relations` — check and complete the typed relations of a note.
- `/noesis-investigate` — enrich a prompt that spans codebases and notes into a consolidated context brief before you dig in.
- `/noesis-manage-news` — manage your Daily News preferences (sources, topics, language, limits) in natural language.

**Understand an answer**

- `/noesis-concise` — the conclusion of the last answer, in 25 words.
- `/noesis-teach` — the last answer in plain words, with its terms explained, as a diagram, as an animation, as a quiz, and more.

**Think before you build**

- `/noesis-frame` — find out what the problem really is.
- `/noesis-brainstorm` — several agents plan alone, and the best plan takes the best ideas of the others.
- `/noesis-challenge` — somebody assumes that your plan is wrong, and looks for the proof on the web.
- `/noesis-plan-review` — several reviewers look for risks in a plan.
- `/noesis-ensemble-debug` — several independent agents look for the cause of a hard bug.

**Work**

- `/noesis-loop` — build a ticket or an issue without you: small steps, each one tested, checked by another agent and committed. It never pushes.
- `/noesis-ticket` — work a Jot ticket (TCK-<n>) from the session: bind it, link the running session, keep its status current, refine its text, reset or list.
- `/noesis-chief` — the Chief of Staff: it coordinates several sessions that build tickets at the same time.
- `/noesis-refine-ticket` — refine a note for a ticket of the space "refine-note", without you at the terminal. The factory starts it.
- `/noesis-capture` — mirror a live Claude Code session into a Noesis note that updates in the cloud in real time.
- `/noesis-forked` — tell a forked session to leave the first session's work alone, and give it a task of its own.
- `/noesis-run-n` — repeat a task a number of times, each time with a new agent.

The four video skills take one part of a long video: add `--range 10:00-25:00`.

Some skills need more than Claude Code: the YouTube skills need
[Claude in Chrome](https://claude.com/chrome), and a video file needs `ffmpeg`. Each skill says so when it is missing.

### Where the files are, and how to change a skill

| Place | What it holds | Who writes it |
|---|---|---|
| `~/.claude/commands/noesis-*.md` | the skills | `setup`: each run brings them up to date |
| `~/.claude/noesis/` | the rules and tools that the skills share, such as `note-rules.md` | `setup` |
| `~/.claude/noesis/local/` | your own rules, one file for each skill | you: `setup` never changes this folder |

To change a skill, write a file with its name into `local/`. For example, `~/.claude/noesis/local/noesis-session-note.md`
can say "Write my notes in Spanish, into the folder `~/Noesis/diary/`". The skill reads this file first, and your rules
come before its own. An update of the package does not touch it.

It's idempotent — re-run any time to upgrade in place; your own content outside the markers is
preserved.

```bash
npx -y @noesis-brain/mcp-server@latest setup            # install/upgrade conventions + skills (the first run asks nothing; later runs ask about the opt-ins)
npx -y @noesis-brain/mcp-server@latest setup --all      # also every opt-in: restructure rule, capture hook, ticket hook
npx -y @noesis-brain/mcp-server@latest setup --dry-run  # preview only; writes nothing
```

`--all` turns on every opt-in below; an explicit `--no-*` flag still wins
(`noesis-mcp setup --all --no-restructure-rule`).

### Opt-in rule: "Restructure notes on sync"

From the second run of `setup` on, you're asked whether to install one **optional, off-by-default** rule. When
enabled, syncing a note that has grown by accretion — bolt-on sections, duplicated passages, a
chronological patch-log — makes Claude first restructure it into one coherent narrative led by
the root cause (preserving diagrams, inventories, and snippets) instead of pushing the sprawl
as-is. Because it rewrites note **body** text on sync, without asking first as `/noesis-refine-note` does,
it stays opt-in.

Answer `y` at the prompt to enable it, or drive it non-interactively:

```bash
npx -y @noesis-brain/mcp-server@latest setup --with-restructure-rule   # install the optional rule (no prompt)
npx -y @noesis-brain/mcp-server@latest setup --no-restructure-rule     # remove / skip it (no prompt)
```

In non-interactive shells (CI, piped input) the prompt is skipped and your current choice is
left untouched unless one of the flags above is passed.

### Opt-in feature: `/noesis-capture` session-capture auto-cleanup

The `/noesis-capture` skill mirrors a live Claude Code session into a Noesis note via a
zero-token background watcher. `setup` also offers an **optional, off-by-default** `SessionEnd`
hook that auto-stops a capture's watchers when the controller session ends (otherwise you run
`/noesis-capture stop` yourself). Because it adds a hook to `~/.claude/settings.json` that runs
on every session exit (a fast, fail-safe no-op unless you're capturing), it stays opt-in:

```bash
npx -y @noesis-brain/mcp-server@latest setup --with-capture   # install the SessionEnd auto-cleanup hook (no prompt)
npx -y @noesis-brain/mcp-server@latest setup --no-capture     # remove / skip it (no prompt)
```

The `/noesis-capture` skill itself is always installed; only the hook is gated.

### Opt-in feature: the Jot ticket hook

When a Claude Code session works on a Jot ticket (TCK-<n>), the **optional, off-by-default**
ticket hook keeps the ticket's status true without relying on the model's memory:

- every prompt gets a short reminder of the bound ticket and its status;
- the plan steps move by themselves: Ready to implement when a plan is presented (from
  Planning), Implementing when you approve it, back to Planning when you reject it;
- a Shipped, Merged or Dropped ticket never moves, and a new plan in a session that is past Planning
  is reminded of the "new work in a bound session" procedure of `/noesis-ticket`.

`setup` copies the hook to `~/.claude/hooks/noesis-ticket-session.mjs`, registers it for four
events in `~/.claude/settings.json` (UserPromptSubmit, PreToolUse, PostToolUse, SessionStart),
allows the six ticket tools so the bookkeeping never stops at a permission prompt, and writes
the per-computer switch file `~/.claude/noesis-ticket.json` if there is none. Every later
`setup` run refreshes the copy, so run `noesis-mcp setup` again after you update the package.

```bash
npx -y @noesis-brain/mcp-server@latest setup --with-ticket-hook   # install the ticket hook (no prompt)
npx -y @noesis-brain/mcp-server@latest setup --no-ticket-hook     # remove it (the allowed tools and the switch file stay)
```

#### The switch file and the "which ticket?" checkpoint

`~/.claude/noesis-ticket.json` is read on every event, and it is local to the computer. With no
file, or `"enabled": false`, the hook does nothing at all — no output, no network — so a
computer that never works on tickets is untouched. To turn the hook off on one computer, set
`"enabled": false`: it takes effect at once and lasts (a deleted file is written again, as
`{"enabled": true, "repos": []}`, by the next `setup`). Its `repos` list turns on more checks
in those repositories only:

```json
{
  "enabled": true,
  "gateSince": "2026-10-27T00:00:00Z",
  "repos": [
    { "remote": "github.com/you/your-app", "deployBranch": "main" },
    { "remote": "github.com/you/your-library" }
  ]
}
```

- **Which ticket?** In a listed repository, a session that holds no ticket cannot approve a plan
  or run `git commit`, `merge` or `push` (or `gh pr merge`) until the user answers one question
  with the header `Ticket`: a likely ticket, a new ticket, or "No ticket for this work". Sessions
  that started before `gateSince`, subagents and `claude -p` runs are never stopped, and
  neither are the git commands of a loop that a supervisor of your own marked in
  `~/.claude/loop-supervisor/`. `/noesis-loop` sets no such mark: it asks the question at its start. A bound session's commit gets a one-line
  confirmation instead.
- **Commits carry the ticket.** `scripts/git-hooks/prepare-commit-msg` (install it into a
  listed repository's `.git/hooks`) adds the trailer `Ticket: TCK-<n>` to the commits of a
  bound session; in a repository the file does not list it adds nothing. After the first commit
  on a feature branch, the ticket records that branch.
- **A push to the deploy branch is read back** (repositories with a `deployBranch`). When the
  pushed range holds the bound ticket's work, it moves to Deploying; every other open ticket in
  the range, and every waiting ticket whose branch is already merged, is listed so the user can
  confirm it and ship it with `backlog_ship`. The hook never sets Shipped itself.
- **Ready to merge asks the user.** When a session sets a ticket to Ready to merge, the hook tells
  it to end the turn with a `Ship` question ("Ship it now" or "Not yet"). The answer "Ship it now"
  counts as "ship it".
- **The lists of waiting and idle tickets go to the Chief of Staff.** When the server's answer to
  `coord_heartbeat` says that this session is the Chief of Staff (`/noesis-chief`) of a Jot space,
  the hook adds up to three lists, with tickets of that space only: tickets that have waited at
  Ready to merge for a day or more (at most once a day), bindings with no activity for 24 hours,
  and waiting tickets whose branch was merged on GitHub (each at most every 6 hours). The Chief
  names them in its report. The hook never releases or ships anything. In a space where no Chief
  runs, nobody gets these lists: the Jot page shows the tickets. Unlike the checks above, the first
  two lists need no listed repository. The third one needs a listed repository with a `deployBranch`.
- **A Chief of Staff keeps its watcher.** Only its watcher (`coord-watch.mjs`) wakes an idle Chief for a message, a
  question or a card. When a Chief ends a turn and no watcher runs for it, the hook stops that end once and tells the
  Chief to start one. These count as a running watcher: a background task that starts `coord-watch.mjs --wake`, a held
  lock file of this Chief, and a script of the Chief's own that starts the watcher again and again. The hook never
  judges a factory (`--factory`) or a Chief that reported `gone`, and when it cannot tell, the turn ends.
  `CHIEF_WATCH_CHECK=off` switches this check off.
- **A question stays on the Chief of Staff page for 24 hours.** A question or a plan of a session that has a ticket waits
  there for the Chief of Staff or for you. So does a question, but not a plan, of a session whose ticket is closed. After 24 hours, or when the hook cannot reach
  Noesis for 10 minutes, the normal dialog opens in the terminal, and the page says why. After your computer has slept,
  the same question waits on the page again. A session that never had a ticket shows its dialog in the terminal at once. One
  exception is the `Ticket` question at a plan approval or a commit ("Which ticket?"), which waits on the page too.
  The time is in the hook entry of `~/.claude/settings.json` (`--hold 86400` and `"timeout": 86400`), and `noesis-mcp setup`
  writes both. With an entry from before 2.59.0, a question waits 59 minutes, as before.
- **A question in plain text is asked again in the right way.** A question that stands only in a reply reaches nobody but
  the person at that terminal. So when a session that has or had a ticket ends its turn with such a question to you, the
  hook stops that end once and tells the session to use the question dialog. It does nothing while you talk with the
  session (your last message is younger than 10 minutes), during a pause, and for a Chief of Staff. The hook finds
  a question mark at the end of a reply in every language, and other ways to ask only in English. `PLAIN_ASK_CHECK=off` switches this check off.
- **A question that nobody answers (off by default).** With `"goOnAfterMinutes": 59` in the switch file, the hook takes the
  recommended option of a question that waited 59 minutes without an answer, but only when all of these are true:
  - each question of the call ends with this sentence, word for word: "Without an answer in 59 minutes, I go on with the
    recommended option.";
  - each question has exactly one option whose label ends with "(Recommended)";
  - no text of the call names money, production, SQL, npm, a licence, security, a key, deleting, merging or stopping, and
    no text uses a script other than Latin, because the hook's word list is English;
  - the header is not `Ship`, `Ticket`, `Close` or `Waiting`, and the server does not call the question yours alone;
  - you are not in a talk with the session, no pause stands, and the server says that nobody had answered;
  - the question waited those 59 minutes without a break. After the computer has slept, they start again.

  Otherwise the question waits on, as without the setting.

  The word list is a second protection, and it cannot know every way to say a thing. The first protection is the sentence:
  a session should add it only to a question about look, wording, order or scope.

  A plan never goes on by itself. An answer that comes at the last moment wins. The session is told that nobody answered,
  and that its `Ship` question must start with these choices. Every number other than 59 leaves the setting off, because
  the sentence names 59 minutes.

The hook reads `NOESIS_API_URL` / `NOESIS_API_TOKEN` from the `noesis` server entry in
`~/.claude.json` (where `claude mcp add` stores it). It keeps small per-session files in
`~/.claude/tck-bindings/`, which a status line can read to show the bound ticket. Kill switch:
`TCK_SESSION_HOOK=off`. Restart running Claude Code sessions after installing: hooks load at
session start.

### Using Noesis from other AI CLIs

The **MCP server is the portable layer** — it speaks the Model Context Protocol, so any
MCP-capable client (Claude Code, Claude Desktop, Cursor, GitHub Copilot, and other MCP hosts)
can use all of Noesis's tools once registered. The slash-command **skills above are
Claude-Code-specific** (they install into `~/.claude/commands/`). Porting them to other CLIs'
command/rule formats (e.g. Cursor `.mdc`, Copilot prompt files) is a planned future addition;
for now, other CLIs get the full tool surface via MCP and can drive the same workflows by
prompting directly.

#### GitHub Copilot

`setup` supports installing the **conventions blocks** (the same content as the CLAUDE.md
block above — writing/syncing/discovering notes, path-as-identifier, the opt-in
restructure-on-sync rule) into a per-repo `.github/copilot-instructions.md` instead of the
global `~/.claude/CLAUDE.md`. Skills and the capture SessionEnd hook are not installed for
Copilot — there's no Copilot equivalent yet.

```bash
npx -y @noesis-brain/mcp-server@latest setup --client=copilot            # install/upgrade conventions into .github/copilot-instructions.md
npx -y @noesis-brain/mcp-server@latest setup --client=copilot --dry-run  # preview only
```

Unlike the personal, global Claude Code file, `.github/copilot-instructions.md` is typically
**committed to the repo** so teammates share the same conventions in Copilot Chat.

After running setup, register the MCP server with Copilot via VS Code's Command Palette →
**"MCP: Open User Configuration"** (the setup command prints the exact JSON to paste).

## Configuration

| Environment variable | Required | Description |
|---|---|---|
| `NOESIS_API_TOKEN` | No, after `noesis-mcp login` | It comes before the saved sign-in. Your token from `noesisbrain.com → Settings → API Tokens`. Format: `noe_...`. |
| `NOESIS_API_URL` | With `NOESIS_API_TOKEN` | The Noesis API origin, `https://noesisbrain.com` without it. Production: `https://noesisbrain.com`. Local dev: `http://localhost:5555`. |
| `GEMINI_API_KEY` | No | Google Gemini API key for semantic-search features. Without it, semantic search falls back to keyword search. Get a key at [aistudio.google.com](https://aistudio.google.com/). |

API tokens expire after 90 days. With a saved sign-in, type `/noesis-init` to renew. With a token in the env block, press **Extend** beside it in Settings → API Tokens: the token stays the same.

## Features

The server has more than 100 MCP tools. These are the main ones, grouped by domain:

### Notes — search + retrieval

- `search_notes` — keyword search across all your notes (BM25-ranked)
- `search_semantic` — vector-similarity search (requires `GEMINI_API_KEY`)
- `get_note` — fetch a note by file path or ID (full content + metadata)
- `list_notes` — list notes with filters (root, recency, catalog, signal markers like favorite / pinned)
- `list_notes_needing_enhancement` — find notes where AI-generated metadata is missing or stale
- `list_edited_online_notes` — find notes edited via the Noesis web UI's Quick Fix that haven't been pulled back to local disk
- `find_similar_notes` — semantic-similarity neighbors of a given note
- `get_bookmark_context` — read the paragraphs surrounding a `#bm=` bookmark URL

### Notes — write + management

- `sync_notes` — bidirectional sync between local disk and Noesis cloud: when both sides changed a note it merges by lines and then by sentences, and `resolved: true` pushes a conflict you resolved by hand
- `enhance_note_metadata` — regenerate AI title / description / keywords for a note
- `set_note_title` — rename a note: the title, the frontmatter `title:` and the first H1, so the next `sync_notes` keeps it
- `upload_note_image` — upload picture files from this computer (PNG, JPEG, GIF, WebP, at most 4.4 MB each) and get the Markdown line that shows each one in a note on every computer; whoever has the link can open the picture without signing in
- `get_section_markers` — list a note's TOC headings with their ids and markers
- `set_check_markers` — add, tick, untick or remove check markers (tick boxes) on TOC headings; every other marker stays as it is
- `get_note_marks` — list the marks on a note's text and the markers on its TOC headings, each with its id
- `add_note_marks` — highlight, underline, circle, box or comment on words of a note, and mark TOC headings
- `remove_note_marks` — remove the marks that `add_note_marks` made and that you did not change
- `move_note` — move a note's file path
- `trash_note` — soft-delete (recoverable)
- `set_note_catalogs` — assign catalog tags
- `set_note_related_codes` — link a note to codebases via the codebase registry
- `update_relations` — auto-detect and update inter-note relations
- `update_signals` — set favorite / pinned / importance / quality scores
- `list_note_spaces`, `set_note_space_description` — your note spaces and what each is for; a locked space is not listed
- `list_space_notes`, `move_notes_to_space` — the notes of one space, a page at a time, and the move of notes into a space
- `rate_importance`, `rate_quality` — AI-assisted scoring

### Roots + codebases

- `setup_status` — what is set up in Noesis and what is missing (token, AI keys, first note, first mark, first update), and whether npm has a newer version of this package; never a token or a key
- `list_roots` — list watched directories
- `add_root` — from the time of several folders; the server refuses a new one, because every account has the folder `~/Noesis`
- `list_codebases`, `create_codebase`, `get_codebase`, `update_codebase`, `delete_codebase`, `find_or_create_codebase` — manage the codebase registry (file-path-to-project mappings for `related_codes`)
- `search_by_related_code` — find all notes linked to a given codebase

### Jot tickets — Claude Code and the Jot page

- `backlog_bind` — bind a Jot ticket (TCK-<n>) to this Claude Code session; the page shows the session and the computer
- `backlog_set_status` — keep the ticket's work status current (planning → ready to implement → implementing → iterating → ready to merge → deploying → shipped)
- `backlog_unbind` — release this session's binding
- `backlog_refine` — store a refinement of the ticket text, within 70%–120% of the draft's words
- `backlog_finish_refinement` — finish a note-refining ticket: store the summary and the changed sections, and ship it

The `/noesis-ticket` skill drives them: start a ticket, `link` the session you are already in, set the status, refine, reset, or list. It also holds the procedure for new work in a bound session. A Shipped, Merged or Dropped ticket never moves (`TICKET_CLOSED`), and closing a ticket releases its binding.

### The Chief of Staff follows a pause to its end, and closes finished sessions (2.59.0)

Run `noesis-mcp setup` again after the update, and restart your running sessions: the hook, its entry in `settings.json` and
the skill `/noesis-chief` changed.

- **Pause all.** The watcher of the Chief of Staff (`coord-watch.mjs`) sends you a message in the Chiefs messenger when
  every session with a ticket has stopped. When some still work 5 and 60 minutes after the pause, it names them and says
  what each one does. A session with no ticket gets no pause: when one works on this computer, the message names it. When
  the message cannot be sent, the Chief tells you in another way.
- **Finished sessions.** The watcher checks by itself which sessions can close: after a ticket is closed, and every 15
  minutes. The Chief reads the last reply of a Shipped session and closes it without asking you. Closing works on a Mac
  with iTerm2. On other computers, the Chief names the session, and you close it. It tells you about a
  finished session that still waits for you, with the reason. It never closes a session without a ticket.
- **Questions** wait on the Chief of Staff page for 24 hours, not for 59 minutes, also after the computer has slept and after
  the session's ticket was closed. The page needs a Noesis server of 2027-01-02 or later for the new reasons. With an older
  server, a question that was lost in a sleep opens in the terminal, as before.
- **A question in plain text** at the end of a turn is asked again with the question dialog. `PLAIN_ASK_CHECK=off` switches it off.

### Fewer requests to the server (2.58.0)

- **A session that waits for your answer** asks the server every 6 seconds, not every 2 seconds. Your answer reaches it
  within 10 seconds.
- **The Chief of Staff's watcher and the refine factory** read what they need about the sessions in one request for each
  tick, not in several. With an older server they ask as before.

### A drama as a story, with its video (2.57.0)

- **`/noesis-video-drama-novel <YouTube address>`** retells a drama as an English story for a learner, one note for each
  chapter. A player stands at each scene and plays that part of the video. No screenshot goes into the note.
- **The reader sets the level** with `--level A1` to `C1`. Each chapter has the people, new words with their meaning in your
  own language, 5 questions and 2 writing tasks. A few preview chapters come first, and the skill asks before the others.
- **Subtitles that are drawn in the picture** work too: `video-screens.js` now reads them when the video has no captions.

### Claude chooses the space of a new note or ticket (2.56.0)

- A note space can now say what it is for. Write it in the app ("Manage spaces"), or ask Claude.
- When `sync_notes` creates a note that no folder rule placed, its answer lists your spaces and what each is for. A captured session, a quick note and an account with one note space get no list. Claude moves the note when another space fits better, and tells you. A ticket created without a space gets the same check with your Jot spaces.
- New tools: `list_note_spaces`, `set_note_space_description`, `move_notes_to_space` and `list_space_notes`. A locked note space is not listed, and no tool creates, renames or deletes a note space.
- The new skill `/noesis-sort-spaces` sorts the notes that are already in a space, after your yes.
- The CLAUDE.md block is now v8. Run `noesis-mcp setup` again to install it and the skill.
- The four note space tools need a Noesis server with `/api/mcp/note-spaces`. With an older server, each of them gives an error, and `sync_notes` adds no space check. A new ticket still gets one.

### Claude Code sees the "To read" flag (2.55.0)

- `list_notes` takes `to_read: true` and lists only the notes that you flagged "To read". Each flagged note has the mark `[To read]` in every `list_notes` result.
- `update_signals` takes `to_read`, which sets or clears the flag of a note. It does not change the text of the note.
- `get_note` shows `to read` among the signals of a flagged note.
- The flag is the flag button of the web app. The tools need a Noesis server that knows `to_read`. An older server ignores the filter.

### A question can go on without an answer (2.54.0)

Off by default. With `"goOnAfterMinutes": 59` in `~/.claude/noesis-ticket.json`, a held question that nobody answers takes
its recommended option after 59 minutes, when the question says so and names nothing that only you may decide. See "A
question that nobody answers" in the ticket hook section for all the conditions. Run `noesis-mcp setup` again after the
update, so that the hook is refreshed.

### Claude Code can mark a note (2.52.0)

- `add_note_marks` takes words of a note, as they read on the page, and adds a highlight, an underline, a circle, a box or a comment on them. It also marks headings of the contents list. `dry_run` shows what would be added.
- The words must be in one paragraph, list item, heading or table cell. When they are there more than once, `before` or `after` names the place. The tool refuses words that it cannot place exactly, and says why. Words in code blocks, formulas and pictures cannot be marked.
- Sending the same mark twice adds it once. `remove_note_marks` removes only marks that the tool made and that you did not change. Your own marks never change.
- You see the marks in the web app, and can change or remove each one. An open note page shows them after a reload.
- The new skill `/noesis-mark-note <note>` chooses the marks of a study set and adds them, after a dry run. `--remove` takes them away. Run `noesis-mcp setup` again to install the skill.
- The tools need a Noesis server with `/api/mcp/notes/:id/marks`. With an older server, each call gives an error.

### /noesis-init can tell the maker about a failed step (2.50.0)

- When a step of `/noesis-init` fails, it offers to send a short report to the maker of Noesis. It shows you the whole
  text first, and sends it only after your yes. The answer comes to your Messenger, in the conversation with "Noesis".
- `noesis-mcp report <file>` prints the text as it would be sent, with tokens and keys removed, and sends nothing.
  `--send` sends it with your saved sign-in. Without a sign-in, you get the text to paste into the conversation yourself.
- It needs a Noesis server that has the conversation with its maker.

### A Chief of Staff always has a running watcher (2.49.0)

- Every run of `/noesis-chief` goes on in watch mode: with no argument, with `watch`, with `start` and with `close`. Before this version, a run with no argument made one pass and stopped. No watcher ran then, so no message in the Chiefs messenger woke that Chief. There are two exceptions: `--factory` keeps its own watcher, and on a Noesis server without the coordination routes no watcher runs (report-only mode).
- A run with no argument also starts the tickets of the start queue. It no longer asks in the terminal whether to close the finished sessions, because an open question there stops the wakes. The report names `/noesis-chief close`.
- The ticket hook checks it: when a Chief ends a turn and no watcher runs, the hook stops that end once and tells the Chief to start one. `CHIEF_WATCH_CHECK=off` switches the check off.
- When a message calls a Chief that is not online (it ended, or has not reported for 10 minutes), the answer of `coord_chat` `send` names that Chief in `not_online`, with its computer and the time it was last seen. The message is sent all the same, and that Chief reads it when it runs again. Without `not_online`, every called Chief is online, or the lookup failed or took over 5 seconds.
- Run `noesis-mcp setup` again to update the skill and the hook. In a Chief that runs already, restart the `noesis` server in `/mcp`, and then start `/noesis-chief` once more, so that it reads the new text.

### /noesis-init asks what comes next, and an old package says so (2.48.0)

- **`/noesis-init` asks what to do next** after the status, also when your account has notes already: make a note, mark a
  sentence, add an AI key, or stop. It recommends one of them.
- **Your first note can come from** a web page, a topic, a YouTube video, a file on your computer, or the conversation itself.
- **For a missing AI key** it gives the direct link, the steps, and what the key is for. A key never goes into the chat.
- **An old package:** the MCP server says its version to Noesis at each start. When npm has a newer one, `setup_status`,
  `/noesis-init` and the MCP icon of the web app say so, and tell you how to update. Nothing stops working.
- **`/noesis-create-study-note <path>`** takes a file on your computer, such as a PDF, as the first source.

### One part of a long video (2.47.0)

- **`/noesis-video-slides-note`, `/noesis-video-to-note` and `/noesis-english-video-note`** take `--range <from>-<to>`, for
  example `--range 10:00-25:00` or `--range 1:05:00-1:20:00`. `--range 40:00-` goes to the end. Plain words work too: "the
  first 15 minutes", or the name of a chapter.
- **A long video without a range:** the skill asks which part you want, before it reads the words. The limit is 20 minutes,
  and 90 minutes for the English words, whose note stays short. `--range all` takes the whole video without a question.
- **The note says its part** in its title and in its file name, so a note about the next part never replaces it. The report
  ends with the command for the next part.
- The rules are in `~/.claude/noesis/video-part.md`. Two tools for video files know the range too: `video-frames.mjs --range`
  and `video-slides-note.mjs lines <subtitles> --range`.

### A note from a Live conversation (2.46.0)

- **`/noesis-live-note`** makes one note from a recorded Live conversation, of the kind that you name: `english`, `small-talk`,
  `learned`, `meeting`, or your own prompt. Without a kind it asks, and it writes nothing before your answer.
- **The number of a conversation** stands in Noesis: open the Live menu and press **History**. **Make a note** in an open
  conversation copies the whole command. `/noesis-live-note` alone shows your newest conversations and asks.
- **`/noesis-english-speech-note`** without an argument takes each conversation that no speech note holds yet. Before, a note
  about one number made the next run skip the older conversations.
- Both skills only read: no conversation is marked read, changed or deleted.

### Skills for notes, videos, thinking and work (2.45.0)

- **17 new skills**, and better versions of the older ones: see the list above. They work without any other assistant.
- **Rules and tools of the skills** are in `~/.claude/noesis/`. `note-rules.md` says what a good note is, `note-check.mjs`
  finds the breaks of these rules, and `note-graph.mjs` draws the diagrams. Your own rules go into `~/.claude/noesis/local/`.
- **YouTube:** the words come from the transcript panel in your own Chrome. Nothing is downloaded, and the note holds no
  copy of the captions.
- **`/noesis-loop`** is the command that the Jot page copies for a ticket, and that the Chief of Staff starts. Another
  command: `"loopCommand"` in `~/.claude/coord/start.json`.
- **The Chief of Staff works in each git repository:** with any name of the default branch, and without a remote. The Chief
  takes the repository of the current folder, or the one in `~/.claude/coord-profiles.json`. On a Mac without iTerm2, it
  gives you the line that starts the session.

### Setup with one command and /noesis-init (2.44.0)

- `noesis-mcp setup` asks nothing on the first run on a computer, and it ends with the next step: open Claude Code and type `/noesis-init`.
- `noesis-mcp login` signs you in with the browser. You press **Allow** on a page of Noesis, and the new API token is saved in `~/.noesis-agent/credentials.json`, readable only by you. The command never prints the token, and it changes no file of Claude Code. `--force` signs in again, `--no-open` only prints the address, and `--url` names another Noesis address.
- `noesis-mcp login --check` prints as JSON which `noesis` server Claude Code uses in this folder, which address was asked, whether the token works, and what is set up in Noesis. It holds no secret.
- Without the variable `NOESIS_API_TOKEN`, the MCP server, the sync script, the capture watcher and the ticket hook use the saved token. A new sign-in works at once in a running MCP server. A token in the variable still comes first, so nothing changes for a computer that is set up already.
- The first `sync_notes` of a new account finds the folder `~/Noesis`. Before, it said that no folder is configured until `list_roots` was called once.
- `setup_status` is the tool behind the skill: the token's name and dates, the state of the Claude and Gemini keys, and the first note, mark and update. It needs a Noesis server with `GET /api/mcp/setup-status`.

### Notes refined from a marker (2.43.0)

In a note on the Noesis page, you mark a passage with the Claude Code marker and write what you want there. "Add to Jot" makes a ticket of it in the built-in space "refine-note". A factory on your computer then refines the note.

- Start the factory once: `claude "/noesis-chief --space refine-note --factory"`. It works through the space one ticket at a time (`--max <n>` raises that), then waits for new tickets. Waiting costs no tokens.
- For each ticket it starts a Claude Code session with `/noesis-refine-ticket TCK-<n>`, in the folder of the note's earlier work, or else in the folder where you started the Chief. The skill tells that session to change notes only. It asks its questions on the ticket, and you answer them on the marker.
- When a session stops before the end, the factory starts its ticket once more. After a second stop it asks you on the ticket. At Claude's usage limit it waits 30 minutes, then longer each time, up to 4 hours.
- `backlog_get` gives such a ticket's `refine_requests`: the marked words, their paragraph and section, the note's path and your prompt.
- `backlog_finish_refinement` stores the summary and the changed sections on the marker, and ships the ticket.
- `scripts/coord-factory.mjs` has `run`, `stop` and `list`. Its files are in `~/.claude/coord/spaces/refine-note/`.
- The sessions start with `--dangerously-skip-permissions`, as the Chief's other ticket sessions do: no question stops them, and only the skill's rules limit what they do. To change that, set `claudeArgs` in `~/.claude/coord/spaces/refine-note/factory.json`.
- On macOS the factory opens its tabs in iTerm2. On Windows it uses Windows Terminal and closes no tab: you close the finished ones.
- Run `noesis-mcp setup --with-ticket-hook` once after the update: it installs the two skills, and adds the new tool to the hook and to the allowed tools. The tools need a Noesis server with `GET /api/mcp/backlog/refine-queue`.

### The ticket hook's lists go to the Chief of Staff (2.42.0)

Before this version, the first session that started each day got a list of the tickets that wait at Ready to merge, from every Jot space, and asked the user about them. So a session about something else asked about another project's tickets.

- Only the Chief of Staff of a Jot space gets that list now, with the lists of idle bindings and of merged branches, and only with that space's tickets. The server's answer to `coord_heartbeat` decides who is a Chief and of which space.
- A session start gives no list. After `/clear` it still names the tickets bound to this folder.
- The list after a push did not change: the session that pushed still gets the other open tickets whose work or branch is in the deploy branch.
- The hook refuses a question with the header `Waiting` that names a ticket which the session does not hold.
- The likely tickets of the `Ticket` question leave out tickets of a space of the kind `study` (`~/.claude/coord-profiles.json`), unless the branch or the folder names one.
- Run `noesis-mcp setup --with-ticket-hook` once after the update: it installs the new hook and adds `coord_heartbeat` to its PostToolUse matcher. Without the new matcher, the Chief gets no list.
- The CLAUDE.md block is `v7`.

### The Chiefs messenger (2.41.0)

- `coord_chat` puts a Chief of Staff with a name into the Chiefs messenger, next to the owner and the other Chiefs: `list` its chats and everybody's profile, `read` every unread message of a chat, `send` with `@Name` tags, a reply, pictures and files from this computer, `react` with an emoji, and `open` a file. A Chief sees only the chats it is in.
- Pictures of a read come as images. `open` saves a file under `~/.claude/coord/chat-files/<chat>/`, and a small text file comes with its text.
- `send` reads a file only from the temporary folder and from `~/.claude/coord/` (a Chief copies any other file into `~/.claude/coord/outbox/` first). It refuses a network path, a file whose name or folder says keys or passwords (`.env`, `id_rsa`, `*.pem`, `.aws/`, ...), and a file whose bytes hold a private key, a common token or this computer's Noesis API token. These checks lower the risk. They do not prove that a file holds no secret.
- `read` with no `chat` gives everything new in one answer: the Chief's name, the pause, and each chat with unread messages, reactions on its own messages, and messages that were edited or unsent.
- `coord_inbox` and the ticket hook ask the server to leave the posts of "All Chiefs" out of the inbox, because `coord_chat` reads them. `coord_channel` refuses a post of a Chief that is in the messenger.
- `coord-watch.mjs` reminds a Chief of messages that are still unread 15 minutes after a wake, at most 3 times. It keeps one lock file per Chief (`~/.claude/coord/watch-<pid>.lock`), so a second watcher for the same Chief ends at once with `ALREADY WATCHING`.
- A message is refused with `NEW_MESSAGES` when others wrote in the meantime: the tool shows their messages, and the Chief decides again.
- The watcher asks for the messages that wake this Chief (a tag, a reply, `@all`, any message of a direct chat, an owner's message without a tag) and names the chats: `CHANGE: 2 new message(s) for you in the Chiefs messenger (chat 12, 15)`.
- `coord_channel` stays for a Chief with no name. It reads and writes the chat "All Chiefs" only.

### Note paths stay inside the notes folder (2.40.0)

A note's path comes from the server, and a sync-state key comes from a file on your disk. The client checks both before it uses them, so a wrong path cannot make it write, read or remove a file outside your notes folder.

- `sync_notes`, `pull_notes`, `list_edited_online_notes` and `move_note` refuse a path with a `..` part, a leading `/`, `\` or `~`, a drive prefix such as `C:`, or a NUL byte, and a file that is no `.md` file.
- A refused note is listed as skipped with its reason (`unsafe path: ...`), and the other notes of the run continue.
- The copies below `.noesis` (the baseline copy and the conflict copy of a note) are read, written and removed only below that folder.
- A file whose name starts with `~`, such as `~draft.md`, is skipped too. Rename the file to sync it.

### Tags on Jot tickets (2.39.0)

A ticket can have custom tags, such as a customer or the assignee of its Jira issue, so you can say "start the tickets tagged Customer A".

- `backlog_tags` — list the tags in use with their ticket counts, or add and remove tags on one or many tickets. Other tags of a ticket stay, and a call changes every named ticket or none.
- `backlog_get` takes `tag` and lists only the tickets with that tag, and every ticket carries `tags`. `backlog_upsert_issue` can create a ticket with `tags`.
- `/noesis-ticket list <tag>` shows the open tickets with a tag, and `/noesis-chief start the tickets tagged <tag>` starts the waiting ones. Run `noesis-mcp setup` again to update both skills.

### Check markers on TOC headings (2.38.0)

- `get_section_markers` lists the headings of a note's table of contents, each with its id and its markers. `under` limits the list to one heading and the headings below it. Markers whose heading was renamed or removed are listed at the end.
- `set_check_markers` takes those heading ids and an action: `add`, `tick`, `untick` or `remove`. `add` gives each heading one unticked box in the color, size and shape you give, and leaves a heading that has a box as it is. Every other marker stays as it is.
- An id that is not in the note is an error, and then nothing is changed. An open note page shows the change after a reload.
- The tools need a Noesis server with `POST /api/mcp/notes/:id/check-markers`. With an older server, each call gives an error.

### Pictures from your computer in a note (2.36.0)

- `upload_note_image` takes 1 to 20 absolute paths and returns one Markdown line per picture, `![name](/api/note-images/<token>)`. Put the line in a note and run `sync_notes`: the note then shows the picture on every computer. A local path does not, and a link to a site that needs a login (a Jira attachment) shows only in a browser signed in to that site.
- It takes PNG, JPEG, GIF and WebP, at most 4.4 MB each, and checks each file by its first bytes before it sends anything. A file it refuses gets a reason, and the others are still uploaded.
- The same picture uploaded again returns the same link. Whoever has the link can open the picture without signing in.
- The tool needs a Noesis server with `POST /api/mcp/note-images`. With an older server, the tool gives an error for each picture.

### A waiting session rings, and you can talk to it (2.35.0)

- While a question, a plan or a dialog of a bound session waits for you, the server sends a notification to each browser in which you turned it on (Chief of Staff page): after 2 minutes, then every 30 minutes. A question that a running Chief of Staff can answer rings first after 30 minutes. The ticket hook is the clock: a held question polls, and a dialog in the terminal is reported by the hook's watcher (`POST .../sessions/<id>/wait/ping`). A session that was closed or killed never rings.
- You can type in the terminal of a held session. The hold ends within a second, the session replies, and its next question or plan waits for you alone. The status line says so. The Chief of Staff page has "Discuss" for the same.
- The hook sends `can_talk`, `said`, `talking` and `typed` with its requests, and `request_id` with a wait. An older server refuses these fields (400), and the hook then sends the same request without them.
- The `/noesis-chief` and `/noesis-ticket` skills describe both. Run `noesis-mcp setup` again to update the hook and its status line.

### The Chiefs chat (2.33.0)

- A Chief has its own name: `coord_heartbeat` takes `chief_name`, and every heartbeat (the tool, the ticket hook and the watcher) sends the PC's friendly name (`computer`) and its stable id (`machine_id`, from `~/.noesis-agent/daemon-id`). Two Chiefs may run one space on two PCs when their names differ.
- `coord_channel` posts to all, to a space, or to one Chief by name (`to_name`), and may reply to a post (`reply_to`). A read with no `since` returns this Chief's unread posts and moves its read cursor; with `since` it pages the whole thread.
- `scripts/coord-watch.mjs --name <name>` checks the chat first in every tick and exits with `CHANGE: <n> new Chiefs chat post(s) for you`, so a post wakes the Chief within seconds. `coord-scan.mjs` leaves out the tickets of a session on another PC.
- The `/noesis-chief` skill takes `--name`, reads and answers the chat, counts a ticket handed over in the chat as handed over, and keeps watching instead of stopping.

### Spaces, PCs and the Chiefs channel (2.32.0)

- The coord tools take an optional `space` (a name, an id or "default"); with none, a list reads the calling session's space, and "all" lists every space. `coord_heartbeat` takes `space`, and `coord-watch.mjs` sends its Chief's space.
- `coord_channel` reads and posts the Chiefs channel for a Chief. `coord_message` with `to: "chief"` reaches the live Chief of the sender's own space.
- `backlog_refs` links Jira keys and Noesis notes to a ticket, and `backlog_get` returns them as `refs`.
- The Chief's scripts run on Windows (shims through cmd.exe, CLAUDE_PID, PowerShell processes and ports, Windows Terminal tabs, a close by message only), and `scripts/coord-windows-smoke.mjs` checks those parts with dry runs.
- Space profiles (`~/.claude/coord-profiles.json`): a space of the kind `study` uses study worktrees, a base branch per Fix version and no merge or push at ship; the ticket hook follows the profile.

### Ship phrases and the ship lease (2.31.0)

- The ticket hook counts a ship phrase ("ship it", "merge to main", ...) only in a prompt the owner typed. A task notification, a message from another session or a compaction summary that quotes one no longer brings the ship steps.
- A push to the deploy branch without the ship lease is now refused, not only warned about. When the hook cannot read the leases, the push is allowed and the guard log says `unchecked`. `COORD_GUARD=off` still switches the guard off, and the merge, npm-publish and test-db rules still only warn.

### Chief of Staff fixes (2.30.0)

- The ticket hook reports each session's real state: `running` while it works, `idle` when its turn ended with nothing in flight, `paused` while the owner's pause stands, and `gone` when the session ends. A report without a note keeps the stored note.
- An approved plan moves its ticket to Implementing at once, also when the hook's cached status is stale.
- A session with no ticket lets its `Ticket` question wait on the Chief view at plan approval or a commit. The Chief may pick a ticket or a new ticket; only the owner may pick "No ticket for this work".
- When the owner types new input into a session whose ticket is at Ready to merge or Iterating, the hook reminds the session to post the request on the ticket and set it to Iterating.
- `coord_message` takes `kind`, so a session with role `chief` may send a pause or a continue to every session. `coord_answer_request` can hand any open question to the owner with a note.
- `coord-scan.mjs` measures each ticket against `origin/main`, ignores the `node_modules` link in a worktree's MCP folder, knows ship worktrees, reads open Ship questions (`--requests`), and finds dead sessions that `coord-close.mjs gone` marks gone.
- `coord-watch.mjs --wake` wakes the Chief by exiting, never by typing into a terminal.

### Sentence merge and resolved conflicts (2.29.0)

- `sync_notes` merges a note that both sides changed by lines and then by sentences (English and CJK), so edits to different sentences of one paragraph, to neighbouring list items or table rows, and a paragraph added next to an edited one no longer conflict.
- A conflict that remains writes a merge draft into the local file: every merged change, with your local text in each conflicting hunk. Edit the hunks, then run `sync_notes(files, resolved: true)`: it merges against the cloud text the conflict was reported on, pushes, and clears the conflict.
- A note pulled because it was missing locally, and a note moved with `move_note`, keep their base text, so their next two-sided edit can merge.

### Jot spaces (2.22.0)

Every Jot ticket is in one space of its owner: a default space plus custom ones, such as Globex or a personal to-do list. A tool names a space by its id, its name (case does not matter) or `default`.

- `backlog_spaces` — list your spaces with their ticket counts
- `backlog_upsert_space` — create a space, or change its name, description, icon or colour
- `backlog_delete_space` — delete a space; its tickets move to the default space
- `backlog_move_tickets` — move tickets by key, or every ticket of one space, to another space
- `backlog_get` takes `space` to list one space (without it, every space is listed), and `backlog_upsert_issue` takes `space` to create a ticket in a space

### Catalogs + relations

- `list_catalogs` — list user-defined catalog tags
- `get_relation_graph` — return the note-to-note relation graph

### Navis (AI agents)

- `list_navis`, `create_navi`, `get_navi`, `update_navi`, `delete_navi`, `duplicate_navi`, `search_navis` — manage custom AI personas
- `get_chat_session` — retrieve a Navi chat conversation by ID

### Smart links

Readable link text for pasted URLs and typed keys (Jira issues, GitHub pull requests, Noesis notes, web pages). These tools set up a user's link types and check them, without ever changing a note:

- `smart_links_get_settings` — read the switch and the link types
- `smart_links_scan_notes` — count the links already in your notes and propose link types (read-only)
- `smart_links_test` — try sample texts against the saved settings or a candidate (a dry run)
- `smart_links_preview_note` — what "Make smart links in this note" would change, read-only
- `smart_links_set_settings` — save the whole settings object; the answer holds the previous one for a rollback

### Live Chat review

Read the user's recorded Live conversations to find what went wrong, then keep track of what was reviewed. Live records only the text (never the audio), and only while the user's recording switch is on:

- `live_chat_list` — conversations, unread first: pages and notes visited, and problem signals (tool errors, searches that found nothing, replies cut off, no answer, reconnects, slow first words, an error ending, tickets added)
- `live_chat_get` — one conversation's turns in order, in pages
- `live_chat_mark_read` — mark conversations read (pass each one's `seen` mark, so turns saved while you read stay unread) or unread
- `live_chat_delete` — delete one conversation's turns, only when the user asks; its usage row stays
- `live_chat_recording` — read or set the "Keep a record of my Live conversations" switch
- `live_chat_speech` — download only the user's own words, oldest conversation first, joined across pauses in speech, with Live's last words before each (for example to correct their English); `after` the newest conversation you already have, or `since`/`until` a day or a time. It marks nothing read

### Chat + history

- `analyze_knowledge_base` — generate a summary report of your note collection
- `generate_embeddings` — backfill vector embeddings for notes that lack them

### News + bookmarks

- `add_news_source`, `get_news_preferences`, `update_news_preferences` — configure the Noesis Daily News tool's feeds
- `sync_status` — get sync state across all watched roots

Full tool schemas (parameters, return types) are available via Claude Code's MCP discovery (`/mcp` then click the noesis server).

## Usage Examples

After installation, try these in Claude Code:

```
"Search my Noesis notes for 'OAuth flow'"
"Show me notes I edited online via Quick Fix but haven't pulled to disk yet"
"What does the bookmark at https://noesisbrain.com/notes/2312#bm=384e924d look like?"
"Sync the notes under C:/Users/me/Noesis/projects/"
"Enhance the metadata for any notes touched today"
"Find notes semantically similar to the one I just opened"
```

## Development

### Build

```bash
npm install
npm run build
```

### Watch mode

```bash
npm run dev
```

### Architecture

```
src/
├── index.ts                    # Entry point + MCP server init
├── api/NoesisClient.ts         # HTTP client for Noesis cloud API
├── tools/
│   ├── index.ts                # MCP tool registrations
│   ├── navis.ts                # Navi management tools
│   └── SyncStateManager.ts     # Bidirectional sync state tracking
├── services/embedding.ts       # Gemini embedding helper for semantic search
├── cli/setup.ts                # `noesis-mcp setup` subcommand
├── cli/login.ts                # `noesis-mcp login`: sign in with the browser, save the token
├── cli/loginCheck.ts           # `noesis-mcp login --check`
├── cli/report.ts               # `noesis-mcp report`: an error report to the maker of Noesis
├── credentials.ts              # The saved token (~/.noesis-agent/credentials.json)
├── types/index.ts              # Shared TypeScript types
└── utils/suggestPath.ts        # Path-completion helpers

scripts/
├── noesis-sync.mjs                  # Standalone sync script (zero deps, Node 18+)
├── noesis-credentials.mjs           # Which address and token a script uses; noesis-sync.mjs needs it in the same folder
├── noesis-capture-watcher.mjs       # Live session-capture watcher (tails a transcript, renders + pushes)
└── noesis-capture-session-end.mjs   # Optional SessionEnd hook that auto-stops captures

skill-templates/                # Claude Code skill templates (noesis-init, -sync, -refine-note, -create-study-note,
                                #   -skim-read, -find-related, -investigate, -manage-news, -capture, -ticket)
templates/                      # CLAUDE.md convention blocks
```

The server is a thin client — almost all logic lives behind the Noesis cloud API. This makes the server safe to run in untrusted environments (no DB access, no file writes outside the user's notes folder).

## Troubleshooting

### "No API token provided"

The MCP server found neither a saved sign-in nor the variable `NOESIS_API_TOKEN`. Type `/noesis-init` in Claude Code, or connect by hand (see Quick Start), and restart Claude Code.

### "fetch failed"

Usually means `NOESIS_API_URL` is wrong or unreachable. Confirm `https://noesisbrain.com` loads in your browser. If you're on a local Noesis instance, set `NOESIS_API_URL=http://localhost:5555` instead.

### Token expired

Noesis API tokens expire 90 days after creation. Type `/noesis-init` to sign in again. If the token is in the env block, press **Extend** beside it at `noesisbrain.com → Settings → API Tokens`; the token stays the same.

### `noesis-mcp` command not found after `npm install -g`

The npm global bin directory isn't on your `PATH`. Run `npm bin -g` to find the path, then add it to your shell config (`~/.bashrc` / `~/.zshrc` / Windows Environment Variables).

### MCP tool calls work but no semantic search

Set `GEMINI_API_KEY` in the env block. Without it, `search_semantic` silently falls back to keyword search.

## Contributing

Bug reports and pull requests welcome. For major changes, open an issue first to discuss what you'd like to change.

This server is the public-facing component of [Noesis](https://noesisbrain.com); the main app stays closed-source. PRs that change the MCP protocol contract (tool signatures, response shapes) need coordination with the backend — flag them in the issue first.

## License

[MIT](LICENSE) — Copyright (c) 2026 Noesis
