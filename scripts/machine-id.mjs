// TCK-2065: this PC's stable id and its friendly name, for the scripts (a .mjs script cannot import src/).
//
// - machineId(): the id the agent daemon already keeps in <run dir>/daemon-id (~/.noesis-agent/daemon-id, or
//   NOESIS_AGENT_RUN_DIR). NOESIS_AGENT_ID overrides it. When the file can be neither read nor written, a hash of host
//   name, platform and home folder keeps the answer the same between runs. The Chiefs ledger compares these ids for
//   "the same PC", because the host name changes with the network (a MacBook reported "chandlers-MacBook-Pro.local"
//   and later "Mac.hitronhub.home").
// - computerName(): NOESIS_AGENT_LABEL, else on macOS `scutil --get ComputerName` ("Chandler's MacBook Pro"), else the
//   host name (the computer name on Windows).
//
// These are the rules of src/agent/identity.ts (resolveDaemonId) and src/machineLabel.ts (computeMachineLabel).
// test/machineId.test.ts runs both versions on the same inputs and fails when they differ.
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/;

/**
 * The server's rule for a one-line field (the heartbeat's `computer` is `line(100)`): no control, format, surrogate,
 * line or paragraph separator, or default-ignorable character, and at most `max` code points. A heartbeat with a value
 * that breaks it is refused whole (400), so every sender leaves such a value out instead (TCK-2065). The same rule is
 * `fits` in src/tools/coord.ts and in scripts/noesis-ticket-session.mjs.
 */
export const UNSAFE_TEXT_RE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
export const fitsLine = (v, max) => typeof v === 'string' && v.length > 0 && Array.from(v).length <= max && !UNSAFE_TEXT_RE.test(v);

const validId = (v) => typeof v === 'string' && ID_PATTERN.test(v) && !/^legacy:/i.test(v);
/** TCK-2065: whether a value is a machine id the server takes (the rule of resolveDaemonId). */
export const isMachineId = validId;

/** Where the agent keeps its state, the same folder as src/agent/identity.ts agentRunDir. */
export function agentRunDir(env = process.env) {
  return env.NOESIS_AGENT_RUN_DIR || path.join(os.homedir(), '.noesis-agent');
}

/** This PC's stable id (see the header). */
export function machineId(env = process.env) {
  const override = (env.NOESIS_AGENT_ID || '').trim();
  if (validId(override)) return override;
  const dir = agentRunDir(env);
  const file = path.join(dir, 'daemon-id');
  try {
    const existing = readFileSync(file, 'utf8').trim();
    if (validId(existing)) return existing;
  } catch {
    /* not created yet */
  }
  const id = randomUUID();
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, `${id}\n`, { mode: 0o600 });
    return id;
  } catch {
    return `h-${createHash('sha256').update(`${os.hostname()}|${os.platform()}|${os.homedir()}`).digest('hex').slice(0, 32)}`;
  }
}

/** This PC's friendly name (see the header). `deps` replaces the environment, the platform, the host name or scutil in tests. */
export function computerName(deps = {}) {
  const env = deps.env || process.env;
  const fromEnv = (env.NOESIS_AGENT_LABEL || '').trim();
  if (fromEnv) return fromEnv.slice(0, 200);
  const platform = deps.platform || process.platform;
  if (platform === 'darwin') {
    try {
      const run = deps.execFile || ((f, a, o) => execFileSync(f, a, o));
      const name = String(run('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 1000 })).trim();
      if (name) return name.slice(0, 200);
    } catch {
      /* no scutil answer: the host name */
    }
  }
  return (deps.hostname || os.hostname)().slice(0, 200);
}
