---
description: Sync local Noesis notes with the cloud — pulls web-UI edits, pushes local changes, resolves conflicts inline.
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-sync.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

The one-stop sync command for Noesis notes. Discovers notes edited via the Noesis web UI (Quick Fix), pulls them locally first, pushes your local changes, and resolves any conflicts inline with your input.

## Arguments

$ARGUMENTS

Accepted forms:
- (no args) — auto-scope: sync files edited in this conversation, else the current project root.
- `--files <absolute-paths>` — push these specific files (still pulls web-UI edits first for the matching root).
- `<root-name>` — bulk sync the named root (full scan).
- `--dry-run` — preview all actions without writing anything.
- `--skip-online-edits` — skip the web-UI-edit pull step (advanced; rarely needed).

## Workflow

CRITICAL: never start backend servers, write temporary scripts, or improvise HTTP calls. The cloud API of Noesis is always available through the MCP tool or the bundled script.

### Step 1 — Discover web-UI edits (unless `--skip-online-edits`)

Call `mcp__noesis__list_edited_online_notes` (filter by `root_id` if `$ARGUMENTS` names a root). For each returned note inspect the `localStatus`:

- `unchanged` — local file matches the last sync baseline; pull is safe and silent.
- `not_on_disk` — file does not exist locally; pull creates it (auto-pull, no conflict possible).
- `also_modified` — local file has diverged from the baseline. Tell the user the conflict cascade will run for those entries and ask `AskUserQuestion` to confirm before proceeding. If they decline, skip Step 2 for the `also_modified` entries and continue to Step 3 for the rest.

If `list_edited_online_notes` returns an empty list, skip to Step 3.

### Step 2 — Pull web-UI edits

For each pending note from Step 1 (excluding any the user declined), call:

```
mcp__noesis__sync_notes(files: ["<absolute path = root_path + '/' + relative_path>"])
```

Process one file at a time so per-file conflicts surface immediately. Track each result for the Step 5 summary.

### Step 3 — Push local changes

Apply scoping:

1. **Specific files just edited in this conversation** → pass `files: [<paths>]` (do NOT sync everything else).
2. **User passed `--files <paths>`** → use those paths.
3. **User passed a root name** → pass `root: "<name>"` (slow full scan).
4. **No context, no args** → pass `root` matching the current project directory if it maps to a registered root; otherwise fall back to `files` of the files edited in this conversation.

Choose the tier:

- **Tier 1 (preferred):** call `mcp__noesis__sync_notes` with the resolved scope (and `dryRun: true` if `--dry-run`).
- **Tier 2 (MCP unavailable):** run `node "{{NOESIS_MCP_SCRIPT_PATH}}" [args]` — the bundled script finds the token itself (the variable `NOESIS_API_TOKEN`, then `~/.claude.json`, then the sign-in that `/noesis-init` saved) and talks to the cloud API directly. Pass the same CLI args (`--files`, `--root`, `--dry-run`).
- **Neither works:** stop, and send the user to `/noesis-init`. Never read the token yourself and never call the API by hand: the token would then stand in this conversation.

### Step 4 — Resolve conflicts inline (if any)

`sync_notes` already merges two-sided edits on its own: by lines (edits to neighbouring lines, list items and table rows merge), and then by sentences (edits to different sentences of one paragraph merge, in English and in CJK text). So a conflict that reaches you is mostly narrow: both sides changed the **same sentence** differently or their changed ranges **overlap**, one side **deleted** text the other side edited, or both sides **inserted different text at the same point**. A note with no saved base text gets one whole-file conflict with no hunks.

The report shows each conflict as a BASE / LOCAL / CLOUD hunk. `sync_notes` records the CLOUD text it was reported on. It also writes a merge draft into the local file: every change that merged from both sides, with your LOCAL text in each conflicting hunk.

If Step 2 or Step 3 reported `conflicts.length > 0`, do this PER conflicting file rather than reporting "run another skill":

1. **Read the three sides from the report:** BASE, LOCAL (your text) and CLOUD (edited online). Read the local file with `Read`: it holds the merge draft, so the cloud's merged changes are already in it. After a `resolved: true` run reported the conflict, a hunk's BASE is the cloud text of the earlier report.

2. **Classify each hunk:**
   - **Trivial** (one side adds a sentence the other side did not touch, or one side is a strict superset of the other) → merge it yourself with the inclusive result.
   - **Mixed** → resolve the trivial parts yourself; STOP and ask only about the parts that oppose each other.
   - **Semantic** (opposing edits of the same sentence, contradictory rewrites) → present the hunk and ask with `AskUserQuestion`: `keep-local` / `keep-cloud` / paste merged text. NEVER silently overwrite.

3. **Apply the merge:**
   - Edit only the conflicting hunks in the local file. For `keep-local`, leave the hunk as it is. For `keep-cloud`, replace the hunk's text with its CLOUD text. Otherwise, write the merged text there. Do not rewrite the rest of the file: a cloud change that is missing from the file is pushed as a deletion.
   - A whole-file conflict (no saved base text) has no draft: write the whole merged note, starting from the full CLOUD text (`mcp__noesis__get_note`) with your local changes applied.
   - Call `mcp__noesis__sync_notes(files: ["<absolute path>"], resolved: true)`. It merges your file against the whole CLOUD text the conflict was reported on, not the old base: a cloud edit made since the report is merged in, never overwritten. Then it pushes and clears the conflict. When your file equals the cloud, it pushes nothing and only clears the conflict.
   - If that run reports a conflict again (a new cloud change overlaps your resolution), the local file holds a new draft: repeat Step 4 for that file. If it returns an error (for example "merge push failed" after a concurrent change), the record is kept: run it with `resolved: true` again.
   - Always use `resolved: true` for a resolved file. A plain `sync_notes` merges against the old base instead, so a hand-merged hunk usually reports the same conflict again. Do not `curl` the clear-conflict endpoint either: `resolved: true` clears it.

Process one file at a time. Do NOT batch a chosen-text response across multiple files.

### Step 5 — Report

Print one line per file processed:

- `pulled (web-UI edit applied locally)` — Step 2 succeeded with no conflict.
- `pushed (local change applied to cloud)` — Step 3 succeeded with no conflict.
- `merged auto for <path>` — Step 4 resolved trivial overlap without user input.
- `merged by user for <path>` — Step 4 resolved with explicit user choice.
- `skipped <path> (<reason>)` — user declined, baseline missing, or other.

End with a final tally: `Pulled: N. Pushed: M. Merged: K (auto X / by-user Y). Skipped: Z. Errors: E.`

## Constraints

- Never silently overwrite opposing edits — always present the diff and ask.
- Never modify cloud-side content directly via `PUT /api/notes/:id` — go through `sync_notes` so the optimistic-concurrency 409 catches concurrent changes.
- Never strip frontmatter or H1 from either side during merge — preserve verbatim from whichever side wrote them.
- One file at a time for conflict resolution.
- A skill file of Claude Code (a `.md` file in a folder `.claude/commands/` or `.claude/skills/`) is no note. Leave it out, unless the user names it: a sync adds a head to the file and can change it.

## Examples

- `/noesis-sync` — auto-scope to recent conversation edits or current project root.
- `/noesis-sync --dry-run` — preview the full flow without writing.
- `/noesis-sync --files <absolute-path>` — push a specific file (still pulls web-UI edits first).
- `/noesis-sync <root-name>` — bulk sync a named root.
- `/noesis-sync --skip-online-edits` — push only, skip the web-UI pull step.
