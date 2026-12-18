/**
 * What the Chief of Staff's scripts ask of the operating system (TCK-1907): scripts/coord-platform.mjs starts the
 * .cmd shims (claude, npm, npx) through cmd.exe on Windows with fixed arguments and refuses any argument cmd.exe would
 * act on, takes the session's own process from CLAUDE_PID, and reads processes, listening ports and orphans from
 * PowerShell. Its selftest checks the Windows paths with PowerShell JSON fixtures, so it runs on a Mac too.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const SCRIPT = path.join(__dirname, '..', 'scripts', 'coord-platform.mjs');

describe('coord-platform.mjs', () => {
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
