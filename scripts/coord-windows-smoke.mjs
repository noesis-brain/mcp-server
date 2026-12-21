#!/usr/bin/env node
// coord-windows-smoke.mjs — the Windows check of the Chief of Staff's scripts (TCK-1907).
//
//   node coord-windows-smoke.mjs [--json]
//   node coord-windows-smoke.mjs --selftest
//
// It checks, on a real Windows PC, each part the Chief needs there: the tools (AC3.1), the session's own process
// (AC3.2), the processes and ports read through PowerShell (AC3.3), the Windows Terminal arguments and the close and
// tabs refusals (AC3.4), and this PC's space, its profile and repository, the ticket hook and the leases (AC4.x).
//
// Every check is a dry run: no session is opened, no tab is opened or closed, no process is stopped, nothing is sent to
// a server, and nothing is written outside one temporary folder, which it removes at the end. It runs on a Mac too:
// the Windows-only checks are then SKIP, each with the reason.
//
// A check is PASS, FAIL, WARN (worth a look, the PC still works) or SKIP. The exit code is 1 when any check FAILs.
// Run it on the Windows PC after `noesis-mcp setup --with-ticket-hook`, with coord-profiles.json and noesis-ticket.json
// in place; no Chief runs there until it passes.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { claudePidFromEnv, isOrphan, loadWinPorts, loadWinProcesses, runTool, sessionPid } from './coord-platform.mjs';
import { loadProfiles, profileFor, profilesFile, spaceForHost } from './coord-profile.mjs';
import { wtArgs } from './coord-start.mjs';
import { normRemote } from './noesis-ticket-session.mjs';
import { computerName, fitsLine, isMachineId } from './machine-id.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The facts of the real machine. The self-test replaces them. */
export function realFacts() {
  const home = os.homedir();
  return {
    platform: process.platform,
    env: process.env,
    host: os.hostname(),
    home,
    pid: process.pid,
    ppid: process.ppid,
    scripts: HERE,
    // TCK-2065: this PC's friendly name, as the heartbeats send it.
    computer: () => computerName(),
    run: (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 120_000, windowsHide: true, ...opts }),
    exists: (p) => fs.existsSync(p),
    read: (p) => fs.readFileSync(p, 'utf8'),
    profiles: () => loadProfiles(),
    profilesFile: () => profilesFile(),
    winProcesses: () => loadWinProcesses(),
    winPorts: () => loadWinPorts(),
    tmp: () => fs.mkdtempSync(path.join(os.tmpdir(), 'coord-smoke-')),
  };
}

const ok = (detail) => ({ result: 'pass', detail });
const fail = (detail) => ({ result: 'fail', detail });
const warn = (detail) => ({ result: 'warn', detail });

/** The checks, in order. `win`: Windows only (SKIP elsewhere). Each `run(f, ctx)` returns { result, detail }. */
export const CHECKS = [
  { id: 'git', ac: 'AC3.1', title: 'git runs directly, without a shell', run: (f) => {
    const r = f.run('git', ['--version'], { shell: false });
    return r.status === 0 ? ok(String(r.stdout).trim()) : fail(`git --version exit ${r.status}: ${String(r.stderr || r.error || '').trim()}`);
  } },
  { id: 'shims', ac: 'AC3.1', win: true, title: 'npm and claude (.cmd shims) run through cmd.exe', run: (f) => {
    const bad = [];
    for (const cmd of ['npm', 'claude']) {
      const r = runTool(cmd, ['--version'], { encoding: 'utf8', timeout: 60_000 }, { platform: f.platform, run: f.run });
      if (r.status !== 0) bad.push(`${cmd} exit ${r.status}`);
    }
    return bad.length ? fail(bad.join('; ')) : ok('npm --version and claude --version ran');
  } },
  { id: 'wt', ac: 'AC3.4', win: true, title: 'Windows Terminal (wt.exe) is on PATH', run: (f) => {
    const r = f.run('where.exe', ['wt.exe'], { shell: false });
    return r.status === 0 ? ok(String(r.stdout).split(/\r?\n/)[0].trim()) : fail('wt.exe is not on PATH: coord-start cannot open a tab');
  } },
  { id: 'powershell', ac: 'AC3.3', win: true, title: 'PowerShell runs', run: (f) => {
    const r = f.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], { shell: false });
    return r.status === 0 && /^\d+/.test(String(r.stdout).trim()) ? ok(`PowerShell ${String(r.stdout).trim()}`) : fail(`powershell.exe exit ${r.status}`);
  } },
  { id: 'self-pid', ac: 'AC3.2', title: "the session's own process", run: (f) => {
    const pid = sessionPid(f.env, f.ppid);
    const from = claudePidFromEnv(f.env) ? 'CLAUDE_PID' : 'the parent process';
    if (!Number.isInteger(pid) || pid <= 0) return fail(`no session process (from ${from})`);
    return f.platform === 'win32' && from !== 'CLAUDE_PID'
      ? warn(`pid ${pid} from the parent process: run this inside Claude Code, which sets CLAUDE_PID, to check that path`)
      : ok(`pid ${pid} from ${from}`);
  } },
  { id: 'processes', ac: 'AC3.3', win: true, title: 'processes and their parents through PowerShell', run: (f) => {
    const ps = f.winProcesses();
    if (!ps || !ps.size) return fail('no process list from PowerShell (Get-CimInstance Win32_Process)');
    const me = ps.get(f.pid);
    if (!me) return fail(`this process (pid ${f.pid}) is not in the list`);
    const orphans = [...ps.values()].filter((p) => isOrphan(p, ps, f.platform)).length;
    return ok(`${ps.size} processes; this one is "${String(me.command).slice(0, 60)}"; ${orphans} without a living parent`);
  } },
  { id: 'ports', ac: 'AC3.3', win: true, title: 'listening ports through PowerShell', run: (f) => {
    const ports = f.winPorts();
    return ports ? ok(`${ports.size} processes listen`) : fail('no port list from PowerShell (Get-NetTCPConnection)');
  } },
  { id: 'wt-args', ac: 'AC3.4', title: 'a hostile summary never reaches the tab command', run: () => {
    // wt.exe splits its own command line at ";": a folder's ";" is escaped, and a prompt with ";", a quote or "&" is refused.
    const plain = wtArgs('C:\\w\\a;b', 'TCK-1', ['--chrome'], '/cc-loop TCK-1');
    if (plain.error || !plain.argv.includes('C:\\w\\a\\;b')) return fail('wt.exe arguments do not escape ";" in the folder');
    const refused = ['x" & calc & "', 'go; del *.*', '%PATH%'].filter((p) => wtArgs('C:\\w\\r', 'TCK-1', ['--chrome'], p).error);
    if (refused.length !== 3) return fail('a prompt with ", &, ; or % was not refused');
    return ok('";" in the folder is escaped, and a prompt with ", &, ; or % is refused before any tab');
  } },
  { id: 'close', ac: 'AC3.4', win: true, title: 'coord-close never closes a session on Windows', run: (f, c) => {
    const r = f.run(process.execPath, [path.join(f.scripts, 'coord-close.mjs'), 'close', '--session', '00000000-0000-4000-8000-000000000000', '--json'], { env: { ...f.env, CLAUDE_CONFIG_DIR: c.tmp } });
    return /never types into a tab/.test(String(r.stdout) + String(r.stderr)) ? ok('it refuses and asks by message only') : fail(`unexpected answer (exit ${r.status})`);
  } },
  { id: 'tabs', ac: 'AC3.4', win: true, title: 'coord-tabs says it is not supported on Windows', run: (f, c) => {
    const r = f.run(process.execPath, [path.join(f.scripts, 'coord-tabs.mjs'), 'list', '--json'], { env: { ...f.env, CLAUDE_CONFIG_DIR: c.tmp } });
    return r.status === 0 && /not supported on Windows/.test(String(r.stdout)) ? ok('not supported; no tab read or closed') : fail(`unexpected answer (exit ${r.status})`);
  } },
  { id: 'profiles', ac: 'AC4.1', title: 'coord-profiles.json is valid', run: (f, c) => {
    const loaded = f.profiles();
    c.profiles = loaded.profiles || null;
    if (loaded.error) return fail(loaded.error);
    const n = Object.keys(loaded.profiles.spaces).length;
    return n ? ok(`${n} space(s)`) : fail('no coord-profiles.json, or no space in it');
  } },
  { id: 'host-space', ac: 'AC4.1', title: "this PC's space", run: (f, c) => {
    if (!c.profiles) return fail('no profiles');
    c.space = spaceForHost(c.profiles, f.host);
    return c.space ? ok(`${f.host} runs ${c.space}`) : fail(`${f.host} is not in the hosts of coord-profiles.json: the Chief needs --space`);
  } },
  { id: 'repo', ac: 'AC4.1', title: "the space's profile and repository", run: (f, c) => {
    if (!c.space) return fail('no space for this PC');
    c.profile = profileFor(c.profiles, c.space);
    if (!c.profile.repo) return c.profile.kind === 'md-manager' ? warn(`${c.space} is md-manager with no repo: the default checkout is used`) : fail(`${c.space} names no repo`);
    const r = f.run('git', ['-C', c.profile.repo, 'rev-parse', '--show-toplevel'], { shell: false });
    return r.status === 0 ? ok(`${c.profile.kind}, ${c.profile.repo}`) : fail(`${c.profile.repo} is not a git checkout`);
  } },
  { id: 'fix-versions', ac: 'AC4.2', title: 'the Fix-version table', run: (f, c) => {
    if (!c.profile) return fail('no profile');
    if (c.profile.kind !== 'bt-bartender') return ok('not a bt-bartender space');
    const n = c.profile.fixVersions.length;
    return n ? ok(`${n} line(s)`) : warn('the table is empty: every ticket\'s Fix version becomes a card, answered with --base');
  } },
  { id: 'scan', ac: 'AC4.4', title: 'a dry scan of the space (an empty board, a temporary Claude folder)', run: (f, c) => {
    if (!c.space || !c.profile) return fail('no space for this PC');
    if (!c.profile.repo) return c.profile.kind === 'md-manager' ? warn(`${c.space} names no repo: the scan would use the folder it runs in`) : fail(`${c.space} names no repo`);
    const board = path.join(c.tmp, 'board.json');
    fs.writeFileSync(board, JSON.stringify({ issues: [] }));
    const agents = path.join(c.tmp, 'agents.json');
    fs.writeFileSync(agents, '[]');
    // --profiles names the real profiles file (CLAUDE_CONFIG_DIR is the temporary folder, so the scan would not find it
    // there), and --agents and --npm-latest keep the scan from starting claude or asking npm.
    // TCK-2065: a fixed PC id, so the scan never makes ~/.noesis-agent/daemon-id on a PC that has none yet.
    const r = f.run(process.execPath, [path.join(f.scripts, 'coord-scan.mjs'), '--board', board, '--space', c.space, '--profiles', f.profilesFile(), '--agents', agents, '--npm-latest', '0.0.0', '--json'], { env: { ...f.env, CLAUDE_CONFIG_DIR: c.tmp, COORD_HOT_SAMPLES: '', COORD_ABSENT_FILE: '', NOESIS_AGENT_ID: 'smoke-pc' }, maxBuffer: 64 * 1024 * 1024 });
    let j = null;
    try { j = JSON.parse(r.stdout); } catch { /* reported below */ }
    if (r.status !== 0 || !j) return fail(`coord-scan exit ${r.status}: ${String(r.stderr).trim().slice(0, 200)}`);
    if (path.resolve(j.main.path) !== path.resolve(c.profile.repo)) return fail(`scanned ${j.main.path}, not the profile's ${c.profile.repo}`);
    return j.kind === c.profile.kind ? ok(`scanned ${j.main.path} as ${j.kind}`) : fail(`scanned as ${j.kind}, not the profile's ${c.profile.kind}`);
  } },
  // TCK-2065: the Chiefs chat. This PC's id and name, read only (the first heartbeat makes the id file), and the watcher's
  // own self-test, whose chat cases check that a post wakes the Chief.
  { id: 'pc-id', ac: 'TCK-2065', title: "this PC's stable id and friendly name, for the Chiefs chat (read only)", run: (f) => {
    const file = path.join((f.env && f.env.NOESIS_AGENT_RUN_DIR) || path.join(f.home, '.noesis-agent'), 'daemon-id');
    const name = String(f.computer()).trim();
    if (!fitsLine(name, 100)) return warn(`the computer name ${JSON.stringify(name)} breaks the server's text rule: heartbeats leave it out`);
    const override = String((f.env && f.env.NOESIS_AGENT_ID) || '').trim();
    if (override) return isMachineId(override) ? ok(`${name}, id ${override.slice(0, 8)}… (NOESIS_AGENT_ID)`) : fail('NOESIS_AGENT_ID holds no valid machine id');
    if (!f.exists(file)) return warn(`no ${file} yet: the first heartbeat makes it`);
    const id = f.read(file).trim();
    return isMachineId(id) ? ok(`${name}, id ${id.slice(0, 8)}…`) : fail(`${file} holds no valid machine id`);
  } },
  { id: 'chat-watch', ac: 'TCK-2065', title: "the watcher's self-test, with its Chiefs chat cases", run: (f, c) => {
    const r = f.run(process.execPath, [path.join(f.scripts, 'coord-watch.mjs'), '--selftest'], { env: { ...f.env, NOESIS_AGENT_ID: 'smoke-pc', CLAUDE_CONFIG_DIR: c.tmp, COORD_WATCH_STATE: '' }, maxBuffer: 64 * 1024 * 1024 });
    const out = String(r.stdout || '');
    const m = out.match(/(\d+)\/(\d+) passed/);
    // The chat cases decide: a failure elsewhere in the watcher's self-test (a case written for macOS) is only a WARN here.
    const chatOk = (out.match(/^ok +chat: /gm) || []).length;
    const chatFail = out.match(/^FAIL +chat: .*$/m);
    if (chatFail) return fail(`a Chiefs chat case fails: ${chatFail[0].replace(/^FAIL +/, '')}`);
    if (!/^ok +chat: an unread post wakes the Chief/m.test(out)) return fail(`its self-test has no Chiefs chat cases (exit ${r.status}): this package is older than TCK-2065`);
    if (r.status !== 0 || !m || m[1] !== m[2]) return warn(`the ${chatOk} chat cases pass, but the self-test has other failures${m ? ` (${m[0]})` : ''}: ${(out.match(/^FAIL +.*$/m) || ['?'])[0]}`);
    return ok(`${m[0]}, ${chatOk} chat cases`);
  } },
  { id: 'hook', ac: 'AC4.5', title: 'the installed ticket hook is the package\'s', run: (f) => {
    const installed = path.join(f.home, '.claude', 'hooks', 'noesis-ticket-session.mjs');
    if (!f.exists(installed)) return fail('no ticket hook installed: run `noesis-mcp setup --with-ticket-hook`');
    return f.read(installed) === f.read(path.join(f.scripts, 'noesis-ticket-session.mjs')) ? ok('the same file') : fail('the installed hook differs from this package\'s: run `noesis-mcp setup --with-ticket-hook`');
  } },
  { id: 'switch', ac: 'AC4.5', title: 'noesis-ticket.json names this space and does not list the bt-bartender repository', run: (f, c) => {
    const file = path.join(f.home, '.claude', 'noesis-ticket.json');
    if (!f.exists(file)) return fail('no ~/.claude/noesis-ticket.json');
    let sw;
    try { sw = JSON.parse(f.read(file)); } catch { return fail('noesis-ticket.json is not valid JSON'); }
    if (c.space && String(sw.space || '').toLowerCase() !== c.space.toLowerCase()) return fail(`its "space" is ${JSON.stringify(sw.space ?? null)}, not ${c.space}`);
    if (c.profile && c.profile.kind === 'bt-bartender' && c.profile.repo) {
      // The hook's own comparison: the https, ssh and scp forms of one remote, any case, are the same repository.
      const remote = normRemote(String(f.run('git', ['-C', c.profile.repo, 'remote', 'get-url', 'origin'], { shell: false }).stdout || ''));
      const listed = (Array.isArray(sw.repos) ? sw.repos : []).some((r) => r && normRemote(r.remote) === remote);
      if (remote && listed) return fail(`its repos list ${remote}: a bt-bartender repository is never listed`);
    }
    return ok(`space ${sw.space ?? '(none)'}`);
  } },
  { id: 'lease', ac: 'AC4.6', title: 'coord-lease runs a build under the build lease (a temporary lease folder)', run: (f, c) => {
    const tool = path.join(f.home, '.claude', 'tools', 'coord-lease.mjs');
    if (!f.exists(tool)) return fail('no ~/.claude/tools/coord-lease.mjs: sync claude-config');
    const env = { ...f.env, COORD_LEASE_DIR: path.join(c.tmp, 'locks') };
    const plain = f.run(process.execPath, [tool, 'run', 'build', '--wait', '1', '--', process.execPath, '-e', '0'], { env });
    if (plain.status !== 0) return fail(`run build exit ${plain.status}`);
    if (f.platform === 'win32') {
      const shim = f.run(process.execPath, [tool, 'run', 'build', '--wait', '1', '--', 'npm', '--version'], { env });
      if (shim.status !== 0) return fail(`a .cmd command under the lease exit ${shim.status}`);
    }
    return ok(f.platform === 'win32' ? 'a node command and a .cmd command ran under the lease' : 'a node command ran under the lease');
  } },
];

/** Runs every check: [{ id, ac, title, result, detail }]. A check that throws FAILs with its message. */
export function runChecks(f = realFacts()) {
  const tmp = f.tmp();
  const ctx = { tmp };
  const out = [];
  try {
    for (const check of CHECKS) {
      let r;
      if (check.win && f.platform !== 'win32') r = { result: 'skip', detail: `Windows only (this is ${f.platform})` };
      else {
        try {
          r = check.run(f, ctx);
        } catch (e) {
          r = fail(`threw: ${String((e && e.message) || e).split('\n')[0]}`);
        }
      }
      out.push({ id: check.id, ac: check.ac, title: check.title, ...r });
    }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  return out;
}

export function report(rows) {
  const n = (r) => rows.filter((x) => x.result === r).length;
  const lines = rows.map((x) => `${x.result.toUpperCase().padEnd(4)}  ${x.ac.padEnd(5)} ${x.title}: ${x.detail}`);
  lines.push('', `${n('pass')} passed, ${n('fail')} failed, ${n('warn')} to look at, ${n('skip')} skipped`);
  return lines.join('\n');
}

// ── selftest ─────────────────────────────────────────────────────────────────────────────────────────────────────

function selftest() {
  let n = 0;
  let bad = 0;
  const eq = (name, got, want) => {
    n++;
    const ok2 = JSON.stringify(got) === JSON.stringify(want);
    if (!ok2) bad++;
    console.log(`${ok2 ? 'ok  ' : 'FAIL'}  ${name}${ok2 ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-smoke-self-'));
  try {
    // A fake Windows PC: every program answers as the facts say, and the files are in a temporary home.
    const home = path.join(root, 'home');
    fs.mkdirSync(path.join(home, '.claude', 'hooks'), { recursive: true });
    fs.mkdirSync(path.join(home, '.claude', 'tools'), { recursive: true });
    fs.copyFileSync(path.join(HERE, 'noesis-ticket-session.mjs'), path.join(home, '.claude', 'hooks', 'noesis-ticket-session.mjs'));
    fs.writeFileSync(path.join(home, '.claude', 'tools', 'coord-lease.mjs'), '// a stand-in');
    fs.writeFileSync(path.join(home, '.claude', 'noesis-ticket.json'), JSON.stringify({ enabled: true, repos: [], space: 'Loftware' }));
    fs.mkdirSync(path.join(home, '.noesis-agent'), { recursive: true });
    fs.writeFileSync(path.join(home, '.noesis-agent', 'daemon-id'), 'smoke-id-1234\n');
    let watchOut = { status: 0, stdout: 'ok    chat: an unread post wakes the Chief with one line\n\n170/170 passed\n', stderr: '' };
    const calls = [];
    let leaseStatus = null;
    const answers = {
      git: (args) => (args[0] === '--version' ? { status: 0, stdout: 'git version 2.47.0.windows.1' } : args.includes('rev-parse') ? { status: 0, stdout: 'C:/w/bt' } : { status: 0, stdout: 'https://github.com/corp/bt.git' }),
      'where.exe': () => ({ status: 0, stdout: 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe' }),
      'powershell.exe': () => ({ status: 0, stdout: '5' }),
      // The .cmd shims answer only through a shell, as on Windows.
      npm: (args, opts) => (opts.shell === true ? { status: 0, stdout: '10.9.0' } : { status: 1, stdout: '', stderr: 'ENOENT' }),
      claude: (args, opts) => (opts.shell === true ? { status: 0, stdout: '2.1.330' } : { status: 1, stdout: '', stderr: 'ENOENT' }),
    };
    const envs = [];
    const run = (cmd, args, opts = {}) => {
      calls.push([cmd, args, opts.shell ?? null]);
      envs.push([cmd === process.execPath ? path.basename(args[0]) : cmd, opts.env || null]);
      if (cmd === process.execPath) {
        const script = path.basename(args[0]);
        if (script === 'coord-close.mjs') return { status: 1, stdout: JSON.stringify({ closed: false, why: 'on Windows the Chief never types into a tab, stops a process or closes a tab' }), stderr: '' };
        if (script === 'coord-tabs.mjs') return { status: 0, stdout: JSON.stringify({ supported: false, why: 'coord-tabs is not supported on Windows' }), stderr: '' };
        // The scan finds the profile only through --profiles, and scans the space only with --space.
        if (script === 'coord-scan.mjs') {
          const withProfile = args.includes('--profiles') && args[args.indexOf('--profiles') + 1] === 'C:/p/coord-profiles.json' && args.includes('--space');
          return { status: 0, stdout: JSON.stringify(withProfile ? { main: { path: 'C:/w/bt' }, kind: 'bt-bartender' } : { main: { path: 'C:/cwd' }, kind: 'md-manager' }), stderr: '' };
        }
        if (script === 'coord-lease.mjs' && leaseStatus) return { status: leaseStatus(args), stdout: '', stderr: '' };
        if (script === 'coord-watch.mjs') return watchOut;
        return { status: 0, stdout: '', stderr: '' };
      }
      const a = answers[cmd] || answers[path.basename(cmd)];
      return a ? a(args, opts) : { status: 1, stdout: '', stderr: `no ${cmd}` };
    };
    const profiles = { version: 1, hosts: { winpc: 'Loftware' }, spaces: { Loftware: { kind: 'bt-bartender', repo: 'C:/w/bt', maxSessions: 4, fixVersions: [] } } };
    const winFacts = {
      platform: 'win32', env: { CLAUDE_PID: '4242', PATH: '' }, host: 'WINPC', home, pid: 77, ppid: 76, scripts: HERE, run,
      exists: (p) => fs.existsSync(p), read: (p) => fs.readFileSync(p, 'utf8'),
      profiles: () => ({ profiles }),
      profilesFile: () => 'C:/p/coord-profiles.json',
      winProcesses: () => new Map([[77, { pid: 77, ppid: 76, command: 'node coord-windows-smoke.mjs' }], [76, { pid: 76, ppid: 1, command: 'claude' }]]),
      winPorts: () => new Map(),
      tmp: () => fs.mkdtempSync(path.join(root, 'tmp-')),
      computer: () => 'WINPC Laptop',
    };
    const rows = runChecks(winFacts);
    const by = (id) => rows.find((r) => r.id === id);
    eq('windows: every check runs (none skipped)', rows.filter((r) => r.result === 'skip').map((r) => r.id), []);
    eq('windows: the passing checks', rows.filter((r) => r.result === 'pass').map((r) => r.id), ['git', 'shims', 'wt', 'powershell', 'self-pid', 'processes', 'ports', 'wt-args', 'close', 'tabs', 'profiles', 'host-space', 'repo', 'scan', 'pc-id', 'chat-watch', 'hook', 'switch', 'lease']);
    eq('windows: an empty Fix-version table is a WARN, not a failure', [by('fix-versions').result, /every ticket's Fix version becomes a card/.test(by('fix-versions').detail)], ['warn', true]);
    eq('windows: CLAUDE_PID is the session\'s process', by('self-pid').detail, 'pid 4242 from CLAUDE_PID');
    eq('windows: git runs without a shell; the .cmd shims run through the shell (cmd.exe)', [calls.find((c) => c[0] === 'git' && c[1][0] === '--version')[2], calls.filter((c) => ['npm', 'claude'].includes(c[0]) && c[1][0] === '--version').map((c) => [c[0], c[2]])], [false, [['npm', true], ['claude', true]]]);
    eq('windows: the lease also runs a .cmd command', calls.filter((c) => c[0] === process.execPath && /coord-lease\.mjs$/.test(c[1][0])).map((c) => c[1].slice(-2)), [['-e', '0'], ['npm', '--version']]);
    eq('windows: the scan runs once, with the profiles file, no claude and no npm', calls.filter((c) => c[0] === process.execPath && /coord-scan\.mjs$/.test(c[1][0])).map((c) => [c[1].includes('--agents'), c[1][c[1].indexOf('--npm-latest') + 1]]), [[true, '0.0.0']]);
    const inTmp = (d) => typeof d === 'string' && path.resolve(d).startsWith(path.join(root, 'tmp-'));
    const tmpOf = (name, key) => envs.filter((e) => e[0] === name).map((e) => inTmp(e[1] && e[1][key]));
    eq('windows: the scan, the lease, close and tabs write only into the temporary folder', [tmpOf('coord-scan.mjs', 'CLAUDE_CONFIG_DIR'), tmpOf('coord-lease.mjs', 'COORD_LEASE_DIR'), tmpOf('coord-close.mjs', 'CLAUDE_CONFIG_DIR'), tmpOf('coord-tabs.mjs', 'CLAUDE_CONFIG_DIR')], [[true], [true, true], [true], [true]]);
    eq('windows: PowerShell and where.exe start without a shell', calls.filter((c) => ['powershell.exe', 'where.exe'].includes(c[0])).map((c) => [c[0], c[2]]), [['where.exe', false], ['powershell.exe', false]]);
    // TCK-2065: the PC's id and name, and the watcher's chat cases.
    eq('windows: the PC id check names the PC and the start of its id', by('pc-id').detail, 'WINPC Laptop, id smoke-id…');
    eq('windows: the watcher runs its self-test with a fixed PC id and the temporary Claude folder', envs.filter((e) => e[0] === 'coord-watch.mjs').slice(0, 1).map((e) => [e[1].NOESIS_AGENT_ID, path.resolve(e[1].CLAUDE_CONFIG_DIR).startsWith(path.join(root, 'tmp-')), e[1].COORD_WATCH_STATE]), [['smoke-pc', true, '']]);
    watchOut = { status: 0, stdout: 'ok    something else\n\n150/150 passed\n', stderr: '' };
    eq('windows: a watcher with no chat cases (an older package) fails the chat check', runChecks(winFacts).find((r) => r.id === 'chat-watch').result, 'fail');
    watchOut = { status: 1, stdout: 'ok    chat: an unread post wakes the Chief with one line\nFAIL  chat: a newer post wakes it again\n\n169/170 passed\n', stderr: '' };
    eq('windows: a failing chat case fails the chat check, and names it', runChecks(winFacts).find((r) => r.id === 'chat-watch').detail, 'a Chiefs chat case fails: chat: a newer post wakes it again');
    watchOut = { status: 1, stdout: 'ok    chat: an unread post wakes the Chief with one line\nFAIL  alive: pid 1 exists\n\n169/170 passed\n', stderr: '' };
    eq('windows: a failure outside the chat cases is a WARN that names it', [runChecks(winFacts).find((r) => r.id === 'chat-watch').result, runChecks(winFacts).find((r) => r.id === 'chat-watch').detail], ['warn', 'the 1 chat cases pass, but the self-test has other failures (169/170 passed): FAIL  alive: pid 1 exists']);
    watchOut = { status: 0, stdout: 'ok    chat: an unread post wakes the Chief with one line\n\n170/170 passed\n', stderr: '' };
    eq('windows: a computer name the server would refuse, or no id file yet, is a WARN', [
      runChecks({ ...winFacts, computer: () => 'Dev \u{1F468}\u200D\u{1F4BB} PC' }).find((r) => r.id === 'pc-id').result,
      runChecks({ ...winFacts, env: { ...winFacts.env, NOESIS_AGENT_RUN_DIR: path.join(root, 'no-agent-dir') } }).find((r) => r.id === 'pc-id').result,
      runChecks({ ...winFacts, computer: () => 'x'.repeat(101) }).find((r) => r.id === 'pc-id').result,
    ], ['warn', 'warn', 'warn']);
    // An id file with a bad id fails; NOESIS_AGENT_ID wins over the file, and a bad one fails too.
    const badIdDir = path.join(root, 'bad-agent-dir');
    fs.mkdirSync(badIdDir, { recursive: true });
    const pcIdWith = (content, extraEnv = {}) => {
      fs.writeFileSync(path.join(badIdDir, 'daemon-id'), content);
      const r = runChecks({ ...winFacts, env: { ...winFacts.env, NOESIS_AGENT_RUN_DIR: badIdDir, ...extraEnv } }).find((x) => x.id === 'pc-id');
      return [r.result, r.detail];
    };
    eq('windows: a daemon-id with a bad id fails; NOESIS_AGENT_ID is used when set',
      [pcIdWith('legacy:x\n')[0], pcIdWith('has space\n')[0], pcIdWith('legacy:x\n', { NOESIS_AGENT_ID: 'env-id-77' }), pcIdWith('ok-id\n', { NOESIS_AGENT_ID: 'a b' })[0]],
      ['fail', 'fail', ['pass', 'WINPC Laptop, id env-id-7… (NOESIS_AGENT_ID)'], 'fail']);
    eq('windows: the scan runs with a fixed PC id, so it never makes the real id file', envs.filter((e) => e[0] === 'coord-scan.mjs').slice(0, 1).map((e) => e[1].NOESIS_AGENT_ID), ['smoke-pc']);
    leaseStatus = (args) => (args.includes('npm') ? 1 : 0);
    eq('windows: a .cmd command that fails under the lease fails the check', runChecks(winFacts).find((r) => r.id === 'lease').result, 'fail');
    leaseStatus = () => 1;
    eq('windows: a build that fails under the lease fails the check', runChecks(winFacts).find((r) => r.id === 'lease').detail, 'run build exit 1');
    leaseStatus = null;
    const wrongClose = (cmd, args, opts) => (cmd === process.execPath && /coord-close\.mjs$/.test(args[0]) ? { status: 0, stdout: JSON.stringify({ closed: true }), stderr: '' } : run(cmd, args, opts));
    eq('windows: a close that does not refuse fails', runChecks({ ...winFacts, run: wrongClose }).find((r) => r.id === 'close').result, 'fail');
    eq('windows: an empty process list fails, and says so', runChecks({ ...winFacts, winProcesses: () => new Map() }).find((r) => r.id === 'processes').detail, 'no process list from PowerShell (Get-CimInstance Win32_Process)');
    const mdNoRepo = { ...profiles, spaces: { Loftware: { kind: 'md-manager' } } };
    eq('windows: an md-manager space with no repo is a WARN in the repo and the scan checks', ['repo', 'scan'].map((id) => runChecks({ ...winFacts, profiles: () => ({ profiles: mdNoRepo }) }).find((r) => r.id === id).result), ['warn', 'warn']);
    // What fails: the host not in the file, the bt-bartender repo listed in the switch file, the hook not installed.
    // The listed remote in any form the hook treats as the same repository (the origin is https://github.com/corp/bt.git).
    for (const form of ['https://github.com/corp/bt', 'git@github.com:Corp/BT.git', 'ssh://git@github.com/corp/bt.git', 'https://github.com/CORP/bt/']) {
      fs.writeFileSync(path.join(home, '.claude', 'noesis-ticket.json'), JSON.stringify({ enabled: true, repos: [{ remote: form }], space: 'Loftware' }));
      eq(`windows: a listed bt-bartender repository (${form}) fails the switch check`, runChecks(winFacts).find((r) => r.id === 'switch').result, 'fail');
    }
    fs.writeFileSync(path.join(home, '.claude', 'noesis-ticket.json'), JSON.stringify({ enabled: true, repos: [{ remote: 'git@github.com:corp/md-manager.git' }], space: 'Loftware' }));
    eq('windows: another listed repository is fine', runChecks(winFacts).find((r) => r.id === 'switch').result, 'pass');
    eq('windows: a host not in the file fails, and so do the checks that need its space', ['host-space', 'repo', 'scan'].map((id) => runChecks({ ...winFacts, host: 'OTHER' }).find((r) => r.id === id).result), ['fail', 'fail', 'fail']);
    fs.writeFileSync(path.join(home, '.claude', 'noesis-ticket.json'), JSON.stringify({ enabled: true, repos: [], space: 'Noesis' }));
    eq('windows: a switch file that names another space fails', runChecks(winFacts).find((r) => r.id === 'switch').result, 'fail');
    eq('windows: a process list without this process fails', runChecks({ ...winFacts, winProcesses: () => new Map([[5, { pid: 5, ppid: 1, command: 'x' }]]) }).find((r) => r.id === 'processes').result, 'fail');
    const scanAnswer = (answer) => (cmd, args, opts) => (cmd === process.execPath && /coord-scan\.mjs$/.test(args[0]) ? { status: 0, stdout: JSON.stringify(answer), stderr: '' } : run(cmd, args, opts));
    eq('windows: a scan of another repository than the profile\'s fails', runChecks({ ...winFacts, run: scanAnswer({ main: { path: 'C:/w/other' }, kind: 'bt-bartender' }) }).find((r) => r.id === 'scan').detail, "scanned C:/w/other, not the profile's C:/w/bt");
    eq('windows: a scan of the right repository as another kind fails', runChecks({ ...winFacts, run: scanAnswer({ main: { path: 'C:/w/bt' }, kind: 'md-manager' }) }).find((r) => r.id === 'scan').detail, "scanned as md-manager, not the profile's bt-bartender");
    fs.writeFileSync(path.join(home, '.claude', 'hooks', 'noesis-ticket-session.mjs'), '// an older hook');
    eq('windows: an installed hook that differs from the package\'s fails', runChecks(winFacts).find((r) => r.id === 'hook').result, 'fail');
    fs.rmSync(path.join(home, '.claude', 'hooks', 'noesis-ticket-session.mjs'));
    const noHook = runChecks(winFacts).find((r) => r.id === 'hook');
    eq('windows: no installed hook fails with what to run', [noHook.result, /noesis-mcp setup --with-ticket-hook/.test(noHook.detail)], ['fail', true]);
    eq('windows: no CLAUDE_PID is a WARN that says how to check that path', runChecks({ ...winFacts, env: {} }).find((r) => r.id === 'self-pid').result, 'warn');
    eq('windows: a check that throws FAILs with its message', runChecks({ ...winFacts, winPorts: () => { throw new Error('boom'); } }).find((r) => r.id === 'ports').detail, 'threw: boom');
    // On a Mac the Windows-only checks are skipped, each with the reason.
    const macRows = runChecks({ ...winFacts, platform: 'darwin' });
    eq('mac: the Windows-only checks are SKIP with the reason', macRows.filter((r) => r.result === 'skip').map((r) => [r.id, r.detail]), ['shims', 'wt', 'powershell', 'processes', 'ports', 'close', 'tabs'].map((id) => [id, 'Windows only (this is darwin)']));
    eq('report: one line per check and a summary', report([{ id: 'git', ac: 'AC3.1', title: 't', result: 'pass', detail: 'd' }, { id: 'wt', ac: 'AC3.4', title: 'u', result: 'skip', detail: 'e' }]).split('\n'), ['PASS  AC3.1 t: d', 'SKIP  AC3.4 u: e', '', '1 passed, 0 failed, 0 to look at, 1 skipped']);
    eq('the temporary folders are removed', fs.readdirSync(root).filter((x) => x.startsWith('tmp-')), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(bad ? `${bad} of ${n} FAILED` : `${n}/${n} passed`);
  return bad ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--selftest')) process.exit(selftest());
  const rows = runChecks();
  console.log(process.argv.includes('--json') ? JSON.stringify({ checks: rows }, null, 2) : report(rows));
  process.exit(rows.some((r) => r.result === 'fail') ? 1 : 0);
}
