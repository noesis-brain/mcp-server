import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, chmodSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentRunDir, resolveDaemonId } from '../src/agent/identity.js';
import { computeMachineLabel } from '../src/machineLabel.js';
// @ts-expect-error a plain .mjs script with no type declarations
import { agentRunDir as scriptRunDir, machineId, computerName } from '../scripts/machine-id.mjs';
// @ts-expect-error a plain .mjs script with no type declarations
import { hookMachineId, hookComputerName } from '../scripts/noesis-ticket-session.mjs';

/**
 * TCK-2065: the scripts (the ticket hook, the Chief's watcher) report this PC's stable id and friendly name with the
 * same rules as the MCP tools (src/agent/identity.ts and src/machineLabel.ts). scripts/machine-id.mjs is a copy of
 * those rules, because a .mjs script cannot import src/, and the ticket hook carries a third copy, because `noesis-mcp
 * setup` copies the hook alone into ~/.claude/hooks/. These tests run every copy on the same inputs, so none of them
 * can drift. Every test uses a temp run dir, never the user's real ~/.noesis-agent.
 */
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'noesis-machine-id-'));
});
afterEach(() => {
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* gone */
  }
  rmSync(dir, { recursive: true, force: true });
});

describe('machineId agrees with resolveDaemonId', () => {
  it('the same run dir: both read the one id the first of them wrote, whichever writes it', () => {
    const env = { NOESIS_AGENT_RUN_DIR: join(dir, 'a') };
    const first = machineId(env);
    expect(existsSync(join(dir, 'a', 'daemon-id'))).toBe(true);
    expect(resolveDaemonId(env)).toBe(first);
    expect(machineId(env)).toBe(first);
    expect(hookMachineId(env)).toBe(first);
    const env3 = { NOESIS_AGENT_RUN_DIR: join(dir, 'c') };
    const fromHook = hookMachineId(env3);
    expect([resolveDaemonId(env3), machineId(env3)]).toEqual([fromHook, fromHook]);
    const env2 = { NOESIS_AGENT_RUN_DIR: join(dir, 'b') };
    const ts = resolveDaemonId(env2);
    expect(machineId(env2)).toBe(ts);
    expect(readFileSync(join(dir, 'b', 'daemon-id'), 'utf8').trim()).toBe(ts);
  });

  it('the override, a valid file, an invalid file and a legacy: id give the same answer in both', () => {
    const cases: Array<{ env: Record<string, string>; file?: string }> = [
      { env: { NOESIS_AGENT_ID: 'pc-1', NOESIS_AGENT_RUN_DIR: join(dir, 'o') } },
      { env: { NOESIS_AGENT_ID: '  pc-2  ', NOESIS_AGENT_RUN_DIR: join(dir, 'o2') } },
      { env: { NOESIS_AGENT_RUN_DIR: join(dir, 'f') }, file: 'abc-123\n' },
    ];
    for (const c of cases) {
      if (c.file !== undefined) {
        mkdirSync(c.env.NOESIS_AGENT_RUN_DIR, { recursive: true });
        writeFileSync(join(c.env.NOESIS_AGENT_RUN_DIR, 'daemon-id'), c.file);
      }
      expect([c.env, machineId(c.env), hookMachineId(c.env)]).toEqual([c.env, resolveDaemonId(c.env), resolveDaemonId(c.env)]);
    }
    // An invalid override and a legacy: id in the file are both ignored: each version then writes a new id.
    for (const bad of [{ NOESIS_AGENT_ID: 'legacy:x' }, { NOESIS_AGENT_ID: 'a b' }]) {
      const env = { ...bad, NOESIS_AGENT_RUN_DIR: join(dir, `bad-${bad.NOESIS_AGENT_ID.length}`) };
      const id = machineId(env);
      expect(id).not.toBe(bad.NOESIS_AGENT_ID.trim());
      expect(resolveDaemonId(env)).toBe(id);
      expect(hookMachineId(env)).toBe(id);
    }
    const legacyDir = join(dir, 'legacy');
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, 'daemon-id'), 'legacy:old\n');
    const replaced = machineId({ NOESIS_AGENT_RUN_DIR: legacyDir });
    expect(replaced).not.toBe('legacy:old');
    expect(resolveDaemonId({ NOESIS_AGENT_RUN_DIR: legacyDir })).toBe(replaced);
    expect(hookMachineId({ NOESIS_AGENT_RUN_DIR: legacyDir })).toBe(replaced);
  });

  it('a run dir that cannot be written gives the same hash fallback in both', () => {
    const locked = join(dir, 'locked');
    mkdirSync(locked, { recursive: true });
    chmodSync(locked, 0o500);
    const env = { NOESIS_AGENT_RUN_DIR: join(locked, 'inner') };
    const a = machineId(env);
    if (process.getuid && process.getuid() === 0) return; // root can write anywhere: no fallback to compare
    expect(a).toMatch(/^h-[0-9a-f]{32}$/);
    expect(resolveDaemonId(env)).toBe(a);
    expect(hookMachineId(env)).toBe(a);
  });

  it('the run dir is the same folder in both', () => {
    for (const env of [{}, { NOESIS_AGENT_RUN_DIR: '/x/y' }]) expect(scriptRunDir(env)).toBe(agentRunDir(env));
  });
});

describe('computerName agrees with computeMachineLabel', () => {
  // A stand-in for scutil that answers only `scutil --get ComputerName`: a copy that asks for another key (such as
  // LocalHostName) gets an error, falls back to the host name, and so no longer agrees with src/machineLabel.ts.
  const scutil = (answer: string | Error) => ((file: string, args: string[]) => {
    if (file !== 'scutil' || JSON.stringify(args) !== JSON.stringify(['--get', 'ComputerName'])) throw new Error(`unexpected ${file} ${args.join(' ')}`);
    if (answer instanceof Error) throw answer;
    return answer;
  }) as never;

  it('the label override, scutil on macOS, a failing or empty scutil, and other platforms', () => {
    const cases = [
      { env: { NOESIS_AGENT_LABEL: '  My Mac  ' }, platform: 'darwin', hostname: () => 'h1', execFile: scutil("Chandler's MacBook Pro\n") },
      { env: {}, platform: 'darwin', hostname: () => 'Mac.hitronhub.home', execFile: scutil("Chandler's MacBook Pro\n") },
      { env: {}, platform: 'darwin', hostname: () => 'chandlers-MacBook-Pro.local', execFile: scutil(new Error('no scutil')) },
      { env: {}, platform: 'darwin', hostname: () => 'host-b', execFile: scutil('   \n') },
      { env: {}, platform: 'win32', hostname: () => 'CCHENGLT2', execFile: scutil('never asked') },
      { env: {}, platform: 'linux', hostname: () => 'x'.repeat(300), execFile: scutil('never asked') },
      { env: { NOESIS_AGENT_LABEL: 'y'.repeat(300) }, platform: 'win32', hostname: () => 'h', execFile: scutil('n') },
    ];
    for (const c of cases) {
      const deps = { env: c.env as NodeJS.ProcessEnv, platform: c.platform as NodeJS.Platform, hostname: c.hostname, execFile: c.execFile };
      expect([c.platform, computerName(deps), hookComputerName(deps)]).toEqual([c.platform, computeMachineLabel(deps), computeMachineLabel(deps)]);
    }
    expect(computerName({ env: {}, platform: 'darwin', hostname: () => 'h', execFile: scutil("Chandler's MacBook Pro\n") })).toBe("Chandler's MacBook Pro");
    expect(computerName({ env: {}, platform: 'win32', hostname: () => 'CCHENGLT2' })).toBe('CCHENGLT2');
  });
});
