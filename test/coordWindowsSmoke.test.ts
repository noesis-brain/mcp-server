/**
 * scripts/coord-windows-smoke.mjs (TCK-1907): the Windows check of the Chief's scripts. Its self-test runs every check
 * against a fake Windows PC (a temporary home, programs that answer as the facts say) and against the same facts on a
 * Mac, where the Windows-only checks are skipped with the reason.
 */
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';

describe('coord-windows-smoke.mjs (TCK-1907)', () => {
  it('its self-test passes', () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'coord-windows-smoke.mjs'), '--selftest'], { encoding: 'utf8', timeout: 120_000 });
    expect(r.stdout).toMatch(/^(\d+)\/\1 passed$/m);
    expect(r.status).toBe(0);
  });
});
