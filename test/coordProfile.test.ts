/**
 * Which repository each Jot space uses, and how the Chief of Staff works in it (TCK-1907): scripts/coord-profile.mjs
 * reads ~/.claude/coord-profiles.json (a host's space; per space its kind, repository, session limit and Fix-version
 * table). A bt-bartender ticket's worktree is <repo>-<primary Jira key> on study/<key>-<slug> from the base branch its
 * Fix version names; one table line may hold the old and the new version name. Its selftest checks the table, the slug
 * of a hostile summary, and the plans of both kinds.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const SCRIPT = path.join(__dirname, '..', 'scripts', 'coord-profile.mjs');

describe('coord-profile.mjs', () => {
  it('passes its own selftest', () => {
    const r = spawnSync(process.execPath, [SCRIPT, '--selftest'], { encoding: 'utf8', timeout: 60_000 });
    expect(r.status, `${r.stdout}\n${r.stderr}`.slice(-3000)).toBe(0);
    expect(r.stdout).toMatch(/^(\d+)\/\1 passed$/m);
    expect(r.stdout).not.toMatch(/^FAIL/m);
  });

  it('prints its usage for anything else', () => {
    const r = spawnSync(process.execPath, [SCRIPT, 'nope'], { encoding: 'utf8', timeout: 30_000 });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/usage:/);
  });
});
