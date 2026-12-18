#!/usr/bin/env node
// coord-platform.mjs — what the Chief of Staff's scripts ask of the operating system, on macOS and on Windows (TCK-1907).
//
//   node coord-platform.mjs --selftest
//
// The Chief ran only on macOS. On the Windows PC, which runs the Loftware space, these differ:
// - `claude`, `npm` and `npx` are .cmd shims, which Node can start only through cmd.exe. runTool starts them through the
//   shell with their fixed arguments, and refuses an argument that holds a character cmd.exe would act on, so no text
//   ever reaches the shell as a command. git, PowerShell and wt.exe start directly, never through a shell (AC3.1).
// - In Git Bash, `$PPID` of a Bash tool command is 1, not the Claude Code process. Claude Code sets CLAUDE_PID, so the
//   session's own process is CLAUDE_PID when it is set, else the parent pid (AC3.2).
// - There is no ps or lsof. Processes and listening ports come from PowerShell (Win32_Process, Get-NetTCPConnection),
//   as JSON. Windows keeps no process groups and no parent PID 1: an orphan is a process whose parent no longer exists,
//   or whose parent pid now belongs to a process that started after it (Windows reuses pids). Another process's working
//   folder cannot be read, so a process belongs to a Claude folder when its command line names that folder (AC3.3).
// Every function takes the platform and the runner, so the selftest checks the Windows paths on a Mac.

import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const isWindows = (platform = process.platform) => platform === 'win32';

/** The commands that are .cmd shims on Windows (npm installs them that way). */
export const SHIM_COMMANDS = new Set(['claude', 'npm', 'npx']);
/** An argument to a shim: only characters cmd.exe never acts on (no space, quote, & | < > ^ ( ) % ! or line break). */
const SHIM_ARG_RE = /^[A-Za-z0-9_\-.:/\\@=,+]+$/;

/**
 * Runs a command like spawnSync and returns its result. On Windows a shim runs through cmd.exe (shell: true); an
 * argument outside SHIM_ARG_RE is refused, with a result whose `error` says why, and nothing runs. Everything else, and
 * every command on macOS and Linux, starts directly.
 */
export function runTool(cmd, args, opts = {}, { platform = process.platform, run = spawnSync } = {}) {
  if (!isWindows(platform)) return run(cmd, args, opts);
  if (SHIM_COMMANDS.has(cmd)) {
    const bad = args.find((a) => !SHIM_ARG_RE.test(String(a)));
    if (bad !== undefined) {
      return { status: null, stdout: '', stderr: '', error: new Error(`refused: the ${cmd} argument ${JSON.stringify(String(bad))} holds a character cmd.exe would act on`) };
    }
    return run(cmd, args, { ...opts, shell: true, windowsHide: true });
  }
  return run(cmd, args, { ...opts, shell: false, windowsHide: true });
}

/** The Claude Code process a script runs for: CLAUDE_PID when it is a pid, else the parent pid (AC3.2). */
export function sessionPid(env = process.env, ppid = process.ppid) {
  const raw = String(env.CLAUDE_PID ?? '');
  return /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : ppid;
}

/** CLAUDE_PID when it is set to a pid, else null. */
export function claudePidFromEnv(env = process.env) {
  const raw = String(env.CLAUDE_PID ?? '');
  return /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : null;
}

/** A shell word for the session's own process in a line another session runs: CLAUDE_PID when set, else $PPID. */
export const SELF_PID_WORD = '${CLAUDE_PID:-$PPID}';

// ── PowerShell ───────────────────────────────────────────────────────────────────────────────────────────────────

/** One PowerShell script, run directly (no shell), with no profile; its stdout, or null when it failed. */
export function powershell(script, { run = spawnSync, timeout = 20_000 } = {}) {
  const r = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true, shell: false,
  });
  return r && r.status === 0 && !r.error ? String(r.stdout || '') : null;
}

/** ConvertTo-Json gives one object, not a list, when there is one item, and nothing when there is none. */
export function jsonList(stdout) {
  const text = String(stdout ?? '').trim();
  if (!text) return [];
  const v = JSON.parse(text);
  return Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : [];
}

export const PROCESS_SCRIPT = [
  'Get-CimInstance Win32_Process | ForEach-Object {',
  "  [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; name = $_.Name; command = $_.CommandLine;",
  "    start = $(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { $null });",
  '    cpuS = [double]($_.KernelModeTime + $_.UserModeTime) / 10000000 }',
  '} | ConvertTo-Json -Compress',
].join(' ');

export const PORT_SCRIPT = 'Get-NetTCPConnection -State Listen | ForEach-Object { [pscustomobject]@{ pid = $_.OwningProcess; port = $_.LocalPort } } | ConvertTo-Json -Compress';

const posInt = (v) => (Number.isSafeInteger(Number(v)) && Number(v) >= 0 ? Number(v) : null);

/**
 * PowerShell's process list -> pid -> {pid, ppid, pgid, command, startMs, cpuS, ageS, pcpu, started}, or null when
 * nothing parses. Windows has no process group: pgid is the pid. pcpu is the share of one CPU over the process's life
 * (Windows keeps no recent-CPU figure); the hot-process check measures the last window from its own samples of cpuS.
 */
export function parseWinProcesses(stdout, now = Date.now()) {
  let rows;
  try {
    rows = jsonList(stdout);
  } catch {
    return null;
  }
  const out = new Map();
  for (const r of rows) {
    const pid = posInt(r && r.pid);
    const ppid = posInt(r && r.ppid);
    if (pid === null || ppid === null) continue;
    const startMs = typeof r.start === 'string' ? Date.parse(r.start) : NaN;
    const cpuS = Number.isFinite(Number(r.cpuS)) ? Number(r.cpuS) : 0;
    const ageS = Number.isFinite(startMs) ? Math.max(0, (now - startMs) / 1000) : null;
    const command = String((r.command || r.name || '')).trim();
    out.set(pid, {
      pid, ppid, pgid: pid, command,
      startMs: Number.isFinite(startMs) ? startMs : null,
      started: Number.isFinite(startMs) ? new Date(startMs).toISOString() : null,
      cpuS, ageS, pcpu: ageS ? Math.round((cpuS / ageS) * 1000) / 10 : 0,
    });
  }
  return out.size ? out : null;
}

/** PowerShell's listening ports -> pid -> [ports] (each port once), or null when the output does not parse. */
export function parseWinPorts(stdout) {
  let rows;
  try {
    rows = jsonList(stdout);
  } catch {
    return null;
  }
  const out = new Map();
  for (const r of rows) {
    const pid = posInt(r && r.pid);
    const port = posInt(r && r.port);
    if (pid === null || port === null || pid === 0) continue;
    if (!out.has(pid)) out.set(pid, []);
    if (!out.get(pid).includes(port)) out.get(pid).push(port);
  }
  return out;
}

export const loadWinProcesses = (run = spawnSync, now = Date.now()) => {
  const out = powershell(PROCESS_SCRIPT, { run, timeout: 30_000 });
  return out === null ? null : parseWinProcesses(out, now);
};
export const loadWinPorts = (run = spawnSync) => {
  const out = powershell(PORT_SCRIPT, { run });
  return out === null ? null : parseWinPorts(out);
};

/**
 * Whether a process is an orphan. POSIX: its parent is PID 1 (launchd or init adopted it). Windows: its parent is gone,
 * or the parent pid now belongs to a process that started after it.
 */
export function isOrphan(p, ps, platform = process.platform) {
  if (!isWindows(platform)) return p.ppid === 1;
  if (!p.ppid) return false; // the System Idle Process and System have no parent
  const parent = ps.get(p.ppid);
  if (!parent) return true;
  return parent.startMs !== null && p.startMs !== null && parent.startMs !== undefined && p.startMs !== undefined && parent.startMs > p.startMs;
}

/**
 * The Claude folder a Windows process belongs to: the longest folder path its command line names (any case, either
 * slash), since another process's working folder cannot be read there. Null when it names none.
 */
export function commandFolder(command, folders) {
  const norm = (s) => String(s || '').replace(/\//g, '\\').toLowerCase();
  const cmd = norm(command);
  if (!cmd) return null;
  const hits = (folders || []).filter((f) => {
    const p = norm(f.path).replace(/\\+$/, '');
    if (!p) return false;
    // Every place the path occurs: a longer folder name that only starts with it (bt-bartender-X) does not count.
    for (let at = cmd.indexOf(p); at >= 0; at = cmd.indexOf(p, at + 1)) {
      const next = cmd.charAt(at + p.length);
      if (next === '' || next === '\\' || next === '"' || next === ' ') return true;
    }
    return false;
  });
  return hits.sort((a, b) => b.path.length - a.path.length)[0] || null;
}

// ── selftest ─────────────────────────────────────────────────────────────────────────────────────────────────────

async function selftest() {
  let n = 0;
  let bad = 0;
  const eq = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
  };
  const calls = [];
  const fake = (result = { status: 0, stdout: 'x', stderr: '' }) => (cmd, args, opts) => (calls.push([cmd, args, opts]), result);

  // AC3.1: shims through the shell with fixed arguments; everything else directly.
  runTool('claude', ['agents', '--json'], { encoding: 'utf8' }, { platform: 'win32', run: fake() });
  runTool('npm', ['view', '@noesis-brain/mcp-server', 'version', '--logs-max=0'], {}, { platform: 'win32', run: fake() });
  runTool('git', ['-C', 'C:\\a b', 'status'], {}, { platform: 'win32', run: fake() });
  runTool('claude', ['agents', '--json'], { encoding: 'utf8' }, { platform: 'darwin', run: fake() });
  eq('windows: claude and npm run through the shell; git directly; macOS unchanged', calls.splice(0).map(([c, a, o]) => [c, a, o.shell, o.windowsHide]), [
    ['claude', ['agents', '--json'], true, true],
    ['npm', ['view', '@noesis-brain/mcp-server', 'version', '--logs-max=0'], true, true],
    ['git', ['-C', 'C:\\a b', 'status'], false, true],
    ['claude', ['agents', '--json'], undefined, undefined],
  ]);
  const badArgs = ['a b', 'a\tb', 'x&calc', 'a|b', 'a"b', '%PATH%', 'a!b', 'a^b', '(x)', 'a<b', 'a>b', 'a\nb', ''];
  const refused = badArgs.flatMap((a) => [runTool('npm', ['view', a], {}, { platform: 'win32', run: fake() }), runTool('claude', [a, '--json'], {}, { platform: 'win32', run: fake() })]);
  eq('windows: a shim argument with a space, a tab or a character cmd.exe acts on is refused, first or later, and nothing runs', [refused.length, refused.every((r) => r.status === null && /refused/.test(r.error.message)), calls.length], [badArgs.length * 2, true, 0]);
  eq('macOS: any argument passes to a direct start (no shell there)', runTool('npm', ['view', 'a b&c'], {}, { platform: 'darwin', run: fake() }).status, 0);
  calls.length = 0;

  // AC3.2: the session's own process.
  eq('session pid: CLAUDE_PID when it is a pid, else the parent pid', [
    sessionPid({ CLAUDE_PID: '4321' }, 1), sessionPid({}, 77), sessionPid({ CLAUDE_PID: '' }, 77), sessionPid({ CLAUDE_PID: 'abc' }, 77), sessionPid({ CLAUDE_PID: '0' }, 77), sessionPid({ CLAUDE_PID: '-5' }, 77),
  ], [4321, 77, 77, 77, 77, 77]);
  eq('the shell word for the own process prefers CLAUDE_PID', SELF_PID_WORD, '${CLAUDE_PID:-$PPID}');
  eq('CLAUDE_PID counts only as a whole positive pid', ['4321', '0', '-5', '1.5', '12abc', ' 42', '', undefined, '99999999999'].map((v) => claudePidFromEnv(v === undefined ? {} : { CLAUDE_PID: v })), [4321, null, null, null, null, null, null, null, null]);

  // AC3.3: PowerShell's JSON, one item or many, and the orphan rule.
  const now = Date.parse('2026-12-18T10:00:00Z');
  const procs = [
    { pid: 0, ppid: 0, name: 'System Idle Process', command: null, start: null, cpuS: 0 },
    { pid: 4, ppid: 0, name: 'System', command: null, start: '2026-12-18T01:00:00.0000000Z', cpuS: 50 },
    { pid: 900, ppid: 600, name: 'claude.exe', command: '"C:\\Users\\me\\.local\\bin\\claude.exe" --chrome', start: '2026-12-18T09:00:00.0000000Z', cpuS: 36 },
    { pid: 901, ppid: 900, name: 'node.exe', command: 'node C:\\temp_SeagullGitHub\\bt-bartender-BPLAT-25318\\node_modules\\vitest\\vitest.mjs', start: '2026-12-18T09:30:00.0000000Z', cpuS: 900 },
    { pid: 902, ppid: 333, name: 'MSBuild.exe', command: 'C:\\BuildTools\\MSBuild.exe /p:x c:/temp_seagullgithub/bt-bartender-bplat-25318/BarTender.sln', start: '2026-12-18T09:40:00.0000000Z', cpuS: 600 },
    { pid: 903, ppid: 950, name: 'node.exe', command: 'node x.js', start: '2026-12-18T09:00:00.0000000Z', cpuS: 1 },
    { pid: 950, ppid: 4, name: 'svchost.exe', command: 'svchost', start: '2026-12-18T09:50:00.0000000Z', cpuS: 1 },
  ];
  const ps = parseWinProcesses(JSON.stringify(procs), now);
  eq('processes: pid, ppid, pgid = pid, the command line (else the name), start and CPU', [ps.get(901).ppid, ps.get(901).pgid, ps.get(901).command.startsWith('node C:\\'), ps.get(4).command, ps.get(901).cpuS, ps.get(901).ageS], [900, 901, true, 'System', 900, 1800]);
  eq('processes: pcpu is the share of one CPU over the process\'s life', [ps.get(901).pcpu, ps.get(900).pcpu], [50, 1]);
  eq('processes: one item (ConvertTo-Json gives an object), none, and junk', [parseWinProcesses(JSON.stringify(procs[2]), now).size, parseWinProcesses('', now), parseWinProcesses('not json', now), parseWinProcesses('[{"pid":"x"}]', now)], [1, null, null, null]);
  eq('orphans on Windows: the parent is gone, or its pid now names a younger process; System has no parent', [isOrphan(ps.get(902), ps, 'win32'), isOrphan(ps.get(903), ps, 'win32'), isOrphan(ps.get(901), ps, 'win32'), isOrphan(ps.get(4), ps, 'win32'), isOrphan(ps.get(0), ps, 'win32')], [true, true, false, false, false]);
  eq('orphans on macOS: the parent is PID 1', [isOrphan({ pid: 5, ppid: 1 }, new Map(), 'darwin'), isOrphan({ pid: 5, ppid: 2 }, new Map(), 'darwin')], [true, false]);
  eq('ports: pid -> ports, each once; pid 0 and junk are left out', [...parseWinPorts(JSON.stringify([{ pid: 901, port: 5555 }, { pid: 901, port: 5555 }, { pid: 901, port: 3500 }, { pid: 0, port: 135 }, { pid: 'x', port: 1 }])).entries()], [[901, [5555, 3500]]]);
  eq('ports: one listener, none, and junk', [[...parseWinPorts(JSON.stringify({ pid: 7, port: 80 })).entries()], parseWinPorts('').size, parseWinPorts('{')], [[[7, [80]]], 0, null]);

  // PowerShell is started directly, without a shell or a profile.
  powershell(PROCESS_SCRIPT, { run: fake({ status: 0, stdout: '[]' }) });
  const [pwCmd, pwArgs, pwOpts] = calls.splice(0)[0];
  eq('powershell: powershell.exe, no profile, no shell, the script as one argument', [pwCmd, pwArgs.slice(0, 5), pwArgs[5] === PROCESS_SCRIPT, pwOpts.shell], ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'], true, false]);
  eq('powershell: a failed run gives null', [powershell('x', { run: fake({ status: 1, stdout: '' }) }), loadWinProcesses(fake({ status: 0, stdout: JSON.stringify(procs) }), now).size, loadWinPorts(fake({ status: 1 }))], [null, 7, null]);
  calls.length = 0;

  // A Windows process belongs to the Claude folder its command line names.
  const folders = [{ path: 'C:\\temp_SeagullGitHub\\bt-bartender-BPLAT-25318', ticket: 'TCK-2037' }, { path: 'C:\\temp_SeagullGitHub\\bt-bartender', ticket: null }];
  eq('command folder: the longest folder the command line names, any case and either slash', [commandFolder(ps.get(901).command, folders)?.ticket, commandFolder(ps.get(902).command, folders)?.ticket, commandFolder('node C:\\temp_SeagullGitHub\\bt-bartender\\x.js', folders)?.ticket], ['TCK-2037', 'TCK-2037', null]);
  const wt = [{ path: 'C:\\t\\wt', ticket: 'TCK-1' }, { path: 'C:\\t\\wt\\nested', ticket: 'TCK-2' }];
  eq('command folder: the folder ends the line, or is followed by a backslash, a quote or a space; a dot or a longer name does not count', [
    commandFolder('cd C:\\t\\wt', wt)?.ticket ?? null,
    commandFolder('node "C:\\t\\wt" x', wt)?.ticket ?? null,
    commandFolder('node C:\\t\\wt x.js', wt)?.ticket ?? null,
    commandFolder('node C:\\t\\wt\\a.js', wt)?.ticket ?? null,
    commandFolder('node C:\\t\\wt.old\\a.js', wt)?.ticket ?? null,
    commandFolder('node C:\\t\\wtx\\a.js', wt)?.ticket ?? null,
  ], ['TCK-1', 'TCK-1', 'TCK-1', 'TCK-1', null, null]);
  eq('command folder: the nested folder wins over its parent; a folder path written with a trailing backslash still matches', [
    commandFolder('node C:\\t\\wt\\nested\\x.js', wt)?.ticket ?? null,
    commandFolder('node C:\\t\\wt\\nested\\x.js', [...wt].reverse())?.ticket ?? null,
    commandFolder('node C:\\t\\wt\\a.js', [{ path: 'C:\\t\\wt\\', ticket: 'TCK-9' }])?.ticket ?? null,
  ], ['TCK-2', 'TCK-2', 'TCK-9']);
  eq('command folder: a longer name that only starts with a folder does not count; a later exact mention does; none for no command', [
    commandFolder('node C:\\temp_SeagullGitHub\\bt-bartender-BPLAT-253189\\x.js', folders),
    commandFolder('x C:\\temp_SeagullGitHub\\bt-bartender-BPLAT-253189 C:\\temp_SeagullGitHub\\bt-bartender\\y', folders)?.path ?? null,
    commandFolder(null, folders),
  ], [null, 'C:\\temp_SeagullGitHub\\bt-bartender', null]);

  console.log(bad ? `${bad} of ${n} FAILED` : `${n}/${n} passed`);
  return bad ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--selftest') process.exit(await selftest());
  console.error('usage: coord-platform.mjs --selftest');
  process.exit(2);
}
