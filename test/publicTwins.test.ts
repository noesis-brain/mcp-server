/** Three older public skills got the parts that only their private twins had (TCK-2152, AC13): what an edit must not lose. */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const read = (name: string) => fs.readFileSync(path.join(__dirname, '..', 'skill-templates', name), 'utf8');

describe('the older public skills', () => {
  it('noesis-sync never puts the token into the conversation, and leaves skill files alone', () => {
    const text = read('noesis-sync.md');
    expect(text).toContain('Never read the token yourself and never call the API by hand');
    expect(text).not.toMatch(/curl -|Bearer|\$TOKEN/);
    expect(text).toContain('A skill file of Claude Code (a `.md` file in a folder `.claude/commands/` or `.claude/skills/`) is no note. Leave it out, unless the user names it');
  });

  it('noesis-investigate writes one note, only with --note', () => {
    const text = read('noesis-investigate.md');
    expect(text).toContain('## Step 7 — Write an investigation note (only with `--note`, or when the user asks for one)');
    expect(text).toContain('- **Read-only** without `--note`.');
    expect(text).toContain('In plan mode you must not write files.');
    expect(text).toContain('`mcp__noesis__get_reading_signals`');
  });

  it('noesis-refine-relations also takes the notes of a session, of today and of commits', () => {
    const text = read('noesis-refine-relations.md');
    expect(text).toMatch(/"this week", "today" \| \*\*RECENT\*\*/);
    expect(text).toContain('| "session", "session <id>" | **SESSION** |');
    expect(text).toContain('- **SESSION** — `node ~/.claude/noesis/tools/session-notes.mjs --session <id>`, or `--last` for the last session before');
    expect(text).toContain('- **COMMITS** — `git log --since="<since>" --name-only');
  });
});
