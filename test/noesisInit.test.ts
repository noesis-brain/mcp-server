import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EXIT, LOGIN_WAIT_MS, parseLoginArgs } from '../src/cli/login.js';
import { parseReportArgs, REPORT_EXIT } from '../src/cli/report.js';
import { NoesisClient } from '../src/api/NoesisClient.js';
import { formatPackage, formatSetupStatus, registerSetupStatusTool } from '../src/tools/setupStatus.js';

/**
 * TCK-2154: the way from an empty computer to the skill /noesis-init. AC1: `noesis-mcp setup` asks a new
 * user nothing. AC5: the tool setup_status. AC6: the skill and the commands and JSON that it relies on.
 */
const PKG = path.resolve(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(PKG, p), 'utf8');

const asked = vi.hoisted(() => ({ questions: [] as string[], answer: '' }));
vi.mock('node:readline/promises', () => ({
  createInterface: () => ({ question: async (q: string) => { asked.questions.push(q); return asked.answer; }, close: () => {} }),
}));

describe('noesis-mcp setup on a computer without Noesis (AC1)', () => {
  let home: string;
  let logs: string[];
  const VARIABLES = ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'NOESIS_AGENT_RUN_DIR'];
  const saved = { env: VARIABLES.map((k) => [k, process.env[k]] as const), isTTY: process.stdin.isTTY, cwd: process.cwd() };
  const claude = (...p: string[]) => path.join(home, '.claude', ...p);

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'noesis-first-run-'));
    Object.assign(process.env, { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), NOESIS_AGENT_RUN_DIR: path.join(home, 'agent') });
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true }); // a person at a terminal
    asked.questions = [];
    asked.answer = '';
  });
  afterEach(() => {
    process.chdir(saved.cwd);
    for (const [k, v] of saved.env) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    Object.defineProperty(process.stdin, 'isTTY', { value: saved.isTTY, configurable: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
  const setup = async (...args: string[]) => {
    vi.resetModules();
    logs = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.join(' ')); });
    try {
      const { runSetup } = await import('../src/cli/setup.js');
      await runSetup(args);
    } finally {
      log.mockRestore();
    }
    return logs.join('\n');
  };
  const hasNoExtras = () => {
    expect(fs.existsSync(claude('settings.json'))).toBe(false);
    expect(fs.existsSync(claude('hooks'))).toBe(false);
    expect(fs.readFileSync(claude('CLAUDE.md'), 'utf8')).not.toContain('restructure-on-sync');
  };

  it('asks nothing, installs the skills without the three extras, names their flags in one line, and ends with /noesis-init', async () => {
    const out = await setup();
    expect(asked.questions).toEqual([]);
    expect(fs.readFileSync(claude('commands', 'noesis-init.md'), 'utf8')).toBe(read('skill-templates/noesis-init.md'));
    hasNoExtras();
    const flags = logs.filter((l) => l.includes('--with-'));
    expect(flags).toHaveLength(1);
    for (const f of ['--with-restructure-rule', '--with-capture', '--with-ticket-hook', '--all']) expect(flags[0]).toContain(f);
    expect(out.slice(out.indexOf('Next:'))).toContain('Next: open Claude Code and type /noesis-init');
    for (const old of ['claude mcp add', 'NOESIS_API_TOKEN', 'noe_', 'Final step']) expect([old, out.includes(old)]).toEqual([old, false]);
  });

  it('a CLAUDE.md of the user without our block is a first run too, and its text stays', async () => {
    fs.mkdirSync(claude(), { recursive: true });
    fs.writeFileSync(claude('CLAUDE.md'), '# My rules\n');
    await setup();
    expect(asked.questions).toEqual([]);
    expect(fs.readFileSync(claude('CLAUDE.md'), 'utf8').startsWith('# My rules\n')).toBe(true);
  });

  it('the flags work on the first run', async () => {
    await setup('--all');
    expect(asked.questions).toEqual([]);
    const settings = fs.readFileSync(claude('settings.json'), 'utf8');
    expect([settings.includes('noesis-capture-session-end'), settings.includes('noesis-ticket-session')]).toEqual([true, true]);
    expect(fs.readFileSync(claude('CLAUDE.md'), 'utf8')).toContain('restructure-on-sync:start');
  });

  it('the second run asks its three questions as before, and an Enter keeps what is there', async () => {
    await setup();
    const out = await setup();
    expect(asked.questions).toEqual([
      'Install this optional rule? [y/N] ', 'Install this optional hook? [y/N] ', 'Install this optional hook? [y/N] ',
    ]);
    hasNoExtras();
    expect(out).toContain('type /noesis-init');
    expect(logs.filter((l) => l.includes('Optional extras'))).toEqual([]);
    asked.questions = [];
    asked.answer = 'y';
    await setup();
    expect(asked.questions).toHaveLength(3);
    expect(fs.readFileSync(claude('settings.json'), 'utf8')).toContain('noesis-ticket-session');
  });

  it('a preview and a run without the skills never name a skill that is not there', async () => {
    const preview = await setup('--dry-run');
    expect([fs.existsSync(claude()), preview.includes('Next:'), asked.questions]).toEqual([false, false, []]);
    const out = await setup('--claude-md-only');
    expect(fs.existsSync(claude('commands', 'noesis-init.md'))).toBe(false);
    expect(out).toContain('run this command again without --claude-md-only');
  });

  it('--client=copilot is as before: its question and its registration', async () => {
    process.chdir(home);
    const out = await setup('--client=copilot');
    expect(asked.questions).toEqual(['Install this optional rule? [y/N] ']);
    expect(out).toContain('Final step: register the Noesis MCP server with Copilot.');
  });
});

describe('the tool setup_status (AC5)', () => {
  const STATUS = {
    token: { name: 'Claude Code on Mac', createdAt: '2026-12-28T13:00:00.000Z', expiresAt: '2027-03-28T13:00:00.000Z', daysLeft: 89 },
    aiKeys: { claude: 'missing', gemini: 'ready' },
    firstLoop: { note: true, mark: false, update: false },
  };
  type Handler = (args: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
  const RUNNING = JSON.parse(read('package.json')).version as string;
  const says = (version: unknown) => async () => new Response(JSON.stringify({ version }));
  const call = async (answer: () => Promise<Response>, npm: (init: RequestInit) => Promise<Response> = says(RUNNING)) => {
    const tools: Record<string, Handler> = {};
    const server = { tool: (name: string, _d: string, _s: unknown, handler: Handler) => { tools[name] = handler; } };
    const seen: Array<[string, string]> = [];
    vi.stubGlobal('fetch', async (url: string, init: { headers: Record<string, string> }) => {
      // The question to npm holds no token.
      if (url === 'https://registry.npmjs.org/@noesis-brain%2fmcp-server/latest') { expect(JSON.stringify(init.headers)).not.toMatch(/noe_|Authorization/i); return npm(init as RequestInit); }
      seen.push([url, init.headers.Authorization]);
      return answer();
    });
    try {
      registerSetupStatusTool(server as never, new NoesisClient('https://noesisbrain.com', 'noe_test'));
      expect(Object.keys(tools)).toEqual(['setup_status']);
      const r = await tools.setup_status({});
      return { text: r.content[0].text, isError: r.isError === true, seen };
    } finally {
      vi.unstubAllGlobals();
    }
  };
  const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

  it('asks the status address with the token, and says each fact in words', async () => {
    const r = await call(json(200, STATUS));
    expect(r.seen).toEqual([['https://noesisbrain.com/api/mcp/setup-status', 'Bearer noe_test']]);
    expect([r.isError, r.text]).toEqual([false, [
      'Token: "Claude Code on Mac", created 2026-12-28, ends 2027-03-28 (89 days left)',
      'Claude API key: missing',
      'Gemini API key: ready',
      'First note: done',
      'First mark: not yet',
      'First update by Claude Code: not yet',
      `MCP package: ${RUNNING} is running; it is the newest one`,
    ].join('\n')]);
    const other = formatSetupStatus({ ...STATUS, aiKeys: { claude: 'problem', gemini: 'unknown' }, firstLoop: { note: true, mark: true, update: true } });
    expect(other).toContain('Claude API key: problem (a key is saved, but it cannot answer');
    expect(other).toContain('Gemini API key: unknown (the server could not read the keys)');
    expect(other).not.toContain('not yet');
    const marked = formatSetupStatus({ ...STATUS, firstLoop: { note: true, mark: true, update: false } });
    expect(marked.split('\n').slice(-3)).toEqual(['First note: done', 'First mark: done', 'First update by Claude Code: not yet']);
  });

  it('says when npm has a newer package, and never that a package is old when npm does not answer', async () => {
    const last = async (npm: () => Promise<Response>) => (await call(json(200, STATUS), npm)).text.split('\n').at(-1);
    expect(await last(says('99.0.0'))).toBe(`MCP package: ${RUNNING} is running; update available: 99.0.0`);
    expect(await last(says('0.1.0'))).toBe(`MCP package: ${RUNNING} is running; it is the newest one`);
    const unknown = `MCP package: ${RUNNING} is running; the newest version is unknown`;
    for (const npm of [async () => { throw new TypeError('fetch failed'); }, says(undefined), says('<b>9</b>'), says('99'), says('99.0.0-beta.1'), says('v99.0.0'), async () => new Response('x', { status: 503 }), async () => new Response('{"version":"99.0.0"}', { status: 500 }), async () => new Response('null')]) {
      expect(await last(npm)).toBe(unknown);
    }
    // Each of the three numbers counts, and it is compared as a number.
    const old = ([a, b]: [string, string]) => formatPackage(a, b).includes('update available');
    expect(([['2.48.0', '2.48.1'], ['2.47.9', '2.48.0'], ['1.99.9', '2.0.0'], ['2.48.0-beta.1', '2.48.1']] as Array<[string, string]>).map((v) => [old(v), old([v[1], v[0]])])).toEqual([[true, false], [true, false], [true, false], [true, false]]);
    expect([formatPackage(null, '2.48.0'), formatPackage('2.9.0', '2.10.0'), formatPackage('2.10.0', '2.9.0')]).toEqual([
      'MCP package: an unknown version is running; the newest version is unknown',
      'MCP package: 2.9.0 is running; update available: 2.10.0',
      'MCP package: 2.10.0 is running; it is the newest one',
    ]);
  });

  it('waits at most 3 seconds for npm, so a silent npm does not hold up the status', async () => {
    const limits: number[] = [];
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      limits.push(ms);
      const stop = new AbortController();
      setTimeout(() => stop.abort(), 10);
      return stop.signal;
    });
    try {
      const silent = (init: RequestInit) => new Promise<Response>((_, reject) => { init.signal?.addEventListener('abort', () => reject(new Error('timeout'))); });
      const r = await call(json(200, STATUS), silent);
      expect([r.isError, r.text.split('\n')[1], r.text.split('\n').at(-1), limits]).toEqual([false, 'Claude API key: missing', `MCP package: ${RUNNING} is running; the newest version is unknown`, [3_000]]);
    } finally {
      timeout.mockRestore();
    }
  }, 2_000);

  it('a refused token: why, and the way to /noesis-init', async () => {
    for (const [code, why] of [['API_TOKEN_EXPIRED', 'it has expired'], ['API_TOKEN_REVOKED', 'it was revoked'], ['API_TOKEN_INVALID', 'Noesis does not know it'], ['OTHER', 'Noesis does not accept it']]) {
      const r = await call(json(401, { error: 'refused', error_code: code }));
      expect([r.isError, r.text]).toEqual([true, `The Noesis API token was refused: ${why}. Type /noesis-init to connect again.`]);
    }
  });

  it('an older server and a server that does not answer', async () => {
    expect(await call(json(404, { error: 'Not found' }))).toMatchObject({ isError: true, text: 'This Noesis server does not have the setup status yet.' });
    expect(await call(async () => { throw new Error('fetch failed'); })).toMatchObject({ isError: true, text: 'The setup status could not be read: fetch failed' });
    expect((await call(json(500, { error: 'broken' }))).text).toBe('The setup status could not be read: broken');
  });

  it('the server registers it once, and the README names it', () => {
    const index = read('src/tools/index.ts');
    expect(index.match(/registerSetupStatusTool\(server, client\)/g)).toHaveLength(1);
    expect(read('README.md')).toMatch(/^- `setup_status` — /m);
  });
});

describe('the skill /noesis-init (AC6)', () => {
  const SKILL = read('skill-templates/noesis-init.md');
  const flat = SKILL.replace(/\s+/g, ' ');
  const commands = [...SKILL.matchAll(/^ *```bash\n([\s\S]*?)^ *```$/gm)].map((m) => m[1].trim());

  it('has the seven parts, in order', () => {
    expect([...SKILL.matchAll(/^## (Part \d) — (.+)$/gm)].map((m) => m[1] + ' ' + m[2])).toEqual([
      'Part 1 Check', 'Part 2 Connect', 'Part 3 Restart', 'Part 4 Status', 'Part 5 The first note', 'Part 6 The first update', 'Part 7 AI keys (optional)',
    ]);
    expect(flat).toContain('In Parts 1 to 3, start at the first part that is not done, and never repeat a finished one. From Part 4 on, the user says what comes next.');
    expect(flat).toContain("Speak the user's language");
  });

  it('its commands are the whole list, and each one is real and holds no secret', () => {
    expect(commands).toEqual([
      'npx -y @noesis-brain/mcp-server@latest login --check',
      'npx -y @noesis-brain/mcp-server@latest login',
      'claude mcp add noesis --scope user -e NOESIS_API_URL=https://noesisbrain.com -- npx -y @noesis-brain/mcp-server@latest',
      'claude mcp add noesis --scope user -e NOESIS_API_URL=https://noesisbrain.com -- cmd /c npx -y @noesis-brain/mcp-server@latest',
      'claude mcp remove noesis --scope <scope>',
      'npx -y @noesis-brain/mcp-server@latest report <file>',
      'npx -y @noesis-brain/mcp-server@latest report <file> --send',
    ]);
    expect(parseReportArgs(['file.txt', '--send'])).toMatchObject({ send: true });
    expect(parseLoginArgs(['--check'])).toMatchObject({ check: true });
    // An npx command without @latest can start an old version from the cache, which does not know `login`.
    for (const m of SKILL.matchAll(/npx[^\n`]*@noesis-brain\/mcp-server(\S*)/g)) expect([m[0], m[1].startsWith('@latest')]).toEqual([m[0], true]);
  });

  it('after a failed step shows the report first, and sends it only after a yes (TCK-2179)', () => {
    const part = SKILL.slice(SKILL.indexOf('## When a step fails'), SKILL.indexOf('## The end')).replace(/\s+/g, ' ');
    const order = ['report <file> ```', 'Show the user the whole printed text.', 'Ask whether you may send it.', 'Only after a yes', 'report <file> --send'];
    expect(order.map((s) => part.indexOf(s))).toEqual(order.map((s) => part.indexOf(s)).sort((a, b) => a - b));
    expect(order.every((s) => part.includes(s))).toBe(true);
    expect(part).toContain('Write no token, no key and no text of a note.');
    expect(part).toContain('this computer has no saved sign-in. Do not run step 4: give the user the printed text');
    expect([...part.matchAll(/ends with code (\d)/g)].map((m) => Number(m[1]))).toEqual([REPORT_EXIT.ok, REPORT_EXIT.noSignIn]);
  });

  it('keeps secrets out of the chat', () => {
    for (const rule of [
      'Never ask the user for a token or an API key, and never print one.',
      'Never read `~/.noesis-agent/credentials.json` or `~/.claude.json`, and never run `claude mcp get noesis`',
      'If the user pastes a token or a key into the chat, do not use it.',
      'The token must not go into this chat.',
      'The user types a key only on the web page',
    ]) expect(flat).toContain(rule);
    expect(commands.join('\n')).not.toMatch(/TOKEN|noe_|credentials/);
  });

  it('runs the sign-in in the background, shows the address at once, and knows every exit code', () => {
    expect(flat).toContain('Tell the user this **before** you start the command: a page of Noesis opens in the browser.');
    expect(flat).toContain('Start this command **in the background**');
    expect(flat).toContain('Read its output at once, and show the user the address that it prints.');
    expect(flat).toContain(`for up to ${LOGIN_WAIT_MS / 60_000} minutes`);
    expect([...SKILL.matchAll(/^ +- Exit code (\d):/gm)].map((m) => Number(m[1])).sort()).toEqual(Object.values(EXIT).sort());
  });

  /** The text between a heading and the next one, on one line. */
  const section = (heading: string) => {
    const from = SKILL.indexOf(`${heading}`);
    expect([heading, from > 0]).toEqual([heading, true]);
    return SKILL.slice(from + heading.length).split(/\n##/)[0].replace(/\s+/g, ' ').trim();
  };

  it('knows a next step for every answer of `login --check`', () => {
    const type = read('src/cli/loginCheck.ts');
    const words = (re: RegExp) => [...type.match(re)![1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
    const states = words(/state: ('[^;]+);/), sources = [...words(/from: ('[^;]+);/), null];
    expect([states.length, sources]).toEqual([6, ['entry', 'environment', 'saved', null]]);

    const rows = [...SKILL.matchAll(/^\| (.+) \| (.+) \| (.+) \| (.+) \|$/gm)].map((m) => m.slice(1, 5)).filter(([state]) => state !== '`token.state`');
    expect(rows).toHaveLength(8);
    const fits = (cell: string, value: string) => cell === 'any' || cell === 'anything else' || cell.split(' or ').includes(value);
    const next = (state: string, from: string | null, entry: string) => rows.find((r) => fits(r[0], `\`${state}\``) && fits(r[1], `\`${from}\``) && fits(r[2], entry))?.[3];
    const NONE = '`null`', SOME = 'there is one';
    const signInAgain = 'Part 2, step A. When the Noesis tools are in this session, no restart is needed: go back to Part 1. Otherwise Part 3.';
    for (const state of states) {
      for (const from of sources) {
        for (const entry of [NONE, SOME]) {
          if ((state === 'missing') !== (from === null) || (from === 'entry' && entry === NONE)) continue; // the check never answers this
          const own = from === 'entry' || from === 'environment';
          const want = state === 'unreachable' ? /^Stop\. The Noesis at `address` does not answer/
            : state === 'ok' ? (entry === SOME ? /^Part 3\. The server is registered/ : /^Part 2, step B$/)
            : own && state === 'expired' ? /^Part 2, step D$/
            : from === 'environment' ? /^Part 2, step E$/
            : from === 'entry' ? /^Part 2, step A, then step C$/
            : entry === NONE ? /^Part 2, step A, then step B$/ : signInAgain;
          expect([state, from, entry, next(state, from, entry)]).toEqual([state, from, entry, typeof want === 'string' ? want : expect.stringMatching(want)]);
        }
      }
    }
  });

  it('every step says where the user continues, so no way ends or goes in a circle', () => {
    expect(section('### Step B: register the server')).toMatch(/Then Part 3\.$/);
    expect(section('### Step C: remove the old entry')).toMatch(/Then go back to Part 1, step 2\. There can be a second entry, and the check names it\.$/);
    expect(section('### Step C: remove the old entry')).toContain('Ask before you remove the entry.');
    expect(section('### Step D: extend an expired token')).toMatch(/The token stays the same, so no restart is needed\. When they say that it is done, go back to Part 1\.$/);
    const e = section('### Step E: old variables of the shell');
    expect(e).toContain('1. Do step A. 2. If `claudeCode.entry` is `null`, also do step B, but do not ask for a restart yet. 3. Ask the user to remove `NOESIS_API_TOKEN` and `NOESIS_API_URL`');
    expect(e).toMatch(/4\. Then Part 3\. The user must open a \*\*new\*\* terminal window for it, because the old window still has the variables\.$/);
    expect(section('## Part 3 — Restart')).toContain('1. Type `/exit`. 2. Run `claude --continue` in the same folder. This conversation comes back. 3. Type `/noesis-init`.');
    const check = section('## Part 1 — Check');
    expect(check).toContain('It answers: Noesis is connected. Go to Part 4.');
    expect(check).toContain('It says that the token was refused: continue with step 2.');
    expect(check).toContain('It gives any other answer, for example that the status could not be read: tell the user this answer. Ask them to try again later, and stop.');
    expect(check).toContain('There is no such tool: continue with step 2.');
  });

  it('stays with one Noesis address: the sign-in, the registration and the restart use the one that the check asked', () => {
    expect(flat).toContain('It is the `--url` of the user. Without one, it is the field `address` of `login --check` (Part 1). When `address` is `null` too, it is https://noesisbrain.com.');
    for (const rule of ['Add `--url <address>` to every `login` command.', 'Write it in place of https://noesisbrain.com in every command and link below.', 'Name it when you ask for a restart: `/noesis-init --url <address>`.']) expect(flat).toContain(rule);
    const check = section('## Part 1 — Check');
    expect(check).toContain('The user gave `--url`, and `address` is another address. The entry `noesis` of Claude Code belongs to another Noesis. Say so, and ask the user what to do. They keep it: use `address` as the address of this run, and continue with step 4. They replace it: Part 2, step C. When `claudeCode.entry` is `null`, the other address is in the variable `NOESIS_API_URL`: Part 2, step E.');
    expect(section('## Part 3 — Restart')).toContain('Name the address too when it is not https://noesisbrain.com: `/noesis-init --url <address>`.');
  });

  it('leaves an address where nobody can sign in, such as our old one', () => {
    expect(section('## Part 1 — Check')).toContain('`address` is `https://noesis-notes.vercel.app`, the old address of Noesis. Nobody can sign in there any more. The address of this run is then https://noesisbrain.com, and the old address must go: Part 2, step A, then step C. When `claudeCode.entry` is `null`, the old address is in the variable `NOESIS_API_URL`: Part 2, step E.');
    expect(section('### Step A: sign in')).toContain('Exit code 1: tell the user the last line of the output. At https://noesisbrain.com, ask them to check the network and to try again later. At another address that the user did not name with `--url`, that Noesis may not exist any more: when the second try fails too, offer to use https://noesisbrain.com. Do step A with it, and then step C.');
    expect(SKILL).not.toContain('Live Chat'); // the web app calls it Live
  });

  it('an older running server: the status of the JSON, and no restart that changes nothing', () => {
    expect(section('## Part 1 — Check')).toContain('4. When other `mcp__noesis__` tools are in this session but `setup_status` is not, an older version of our server is running. If `token.state` is `ok` and `claudeCode.entry` is not `null`, go to Part 4 and use `status` of the JSON there. Tell the user that a restart of Claude Code brings the new version. If they installed our package with `npm install -g`, they must first run `npm install -g @noesis-brain/mcp-server@latest`. 5. Read `token`');
  });

  /** The rows of the table below a heading, without its two head lines. */
  const rows = (heading: string) => SKILL.slice(SKILL.indexOf(heading)).split('\n').filter((l, i, all) => l.startsWith('| ') && !all.slice(0, i).some((x, k) => k > 0 && /^#/.test(x))).slice(1).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));

  it('after the status it asks what comes next, also when nothing is missing, and recommends one', () => {
    const next = section('### What next?');
    expect(next).toContain('Now ask the user what to do next. Ask it every time, also when nothing is missing and when the account has notes already.');
    for (const rule of ['Show the option that you recommend first, and add "(Recommended)" to it.', 'Offer "Mark a sentence" only when there is a note, and "Add an AI key" only when a key is `missing` or a `problem`.', 'A key that is `unknown` counts as ready here.']) expect(next).toContain(rule);
    expect(rows('### What next?').map(([option, part]) => [option.split(' (')[0], part])).toEqual([
      ['Make a note', 'Part 5'], ['Mark a sentence and ask about it', 'Part 6'], ['Add an AI key', 'Part 7'], ['Stop here', 'The end'],
    ]);
    // Each state of an account fits exactly one recommendation.
    expect(rows('### What next?').map((r) => r[2])).toEqual([
      'there is no first note', 'there is a note, but no first mark or no first update',
      'the first round is done, and a key is `missing` or a `problem`', 'the first round is done, and no key is `missing` or a `problem`',
    ]);
    expect(next).toMatch(/After Part 5, Part 6 or Part 7, come back to this question\.$/);
    expect(section('## Part 6 — The first update')).toContain('If the user does not want to mark anything now, go back to the question in Part 4.');
    expect(section('## The end').length).toBeGreaterThan(100);
  });

  it('offers five sources for a note, each with a public skill that takes it', () => {
    const table = rows('## Part 5 — The first note');
    expect(table.map(([option]) => option)).toEqual(['A web page or a topic', 'A YouTube video', 'A file on this computer', 'This conversation']);
    const skills = table.map((r) => [...r[2].matchAll(/`\/(noesis-[a-z-]+)/g)].map((m) => m[1]));
    expect(skills).toEqual([['noesis-create-study-note'], ['noesis-video-slides-note', 'noesis-video-to-note'], ['noesis-create-study-note', 'noesis-video-to-note'], ['noesis-session-note']]);
    for (const name of new Set(skills.flat())) expect(fs.existsSync(path.join(PKG, 'skill-templates', `${name}.md`)), name).toBe(true);
    const part = section('## Part 5 — The first note');
    expect(part).toContain('Before you read a file with private content, tell the user two things: Claude Code sends its text to Anthropic, and the note is saved in Noesis.');
    expect(read('skill-templates/noesis-create-study-note.md')).toContain('- `<path of a file>`: a document on this computer, such as a PDF or a text file.');
  });

  it('for a missing key: the direct link, the steps and the use, and never the key itself', () => {
    const part = section('## Part 7 — AI keys (optional)');
    expect(rows('## Part 7 — AI keys (optional)').map((r) => [r[0], r[2]])).toEqual([['Claude', 'https://noesisbrain.com/setup/ai#claude'], ['Gemini', 'https://noesisbrain.com/setup/ai#gemini']]);
    for (const words of ['https://platform.claude.com/keys/api-keys', '**Create key**', '**Somewhere else**', 'when the key expires', '**Linked account**', '**Scope**, **Default workspace**', 'shows it only once', 'https://aistudio.google.com/api-keys']) expect([words, part.includes(words)]).toEqual([words, true]);
    expect(part).toContain('The user types a key only on the web page, never in this chat.');
    // Each sentence that says where a key goes names the web page.
    const places = SKILL.split(/(?<=[.:])\s+/).filter((s) => /\bpaste\b/.test(s) && /\bkey\b|paste it/.test(s));
    expect(places.map((s) => s.trim())).toEqual([
      'Then paste it on the Noesis page.',
      '**A Gemini key:** open https://aistudio.google.com/api-keys, create a key, copy it, and paste it on the Noesis page.',
    ]);
    expect(flat).toContain('Ask them to revoke it (a Noesis token in Settings, API Tokens; an AI key on the page where they created it) and to make a new one.');
    expect(part).toContain('A key that is a `problem` is repaired in the settings instead: https://noesisbrain.com/settings#apiKeys says what is wrong');
  });

  it('an old package: how to see it, and a way to update that ends', () => {
    const old = section('### An old package');
    // The words that the tool setup_status really says.
    expect(formatPackage('2.48.0', '2.50.0')).toContain('update available');
    expect(old).toContain('The package is old when this line says `update available`. It is also old when there is no such line: then it is older than 2.48.0.');
    expect(old).toContain('The field `package` of `login --check` says nothing about it, because it names the package that ran the check.');
    // After step C the entry is gone. Part 1 must then lead to step B, also while the tools of the old server are still in the session.
    expect(section('### Step C: remove the old entry')).toMatch(/Then go back to Part 1, step 2\./);
    expect(section('## Part 1 — Check')).toContain('and `claudeCode.entry` is not `null`, go to Part 4');
    expect(SKILL).toMatch(/^\| `ok` \| any \| `null` \| Part 2, step B \|$/m);
    expect(old).toContain('Say that the update can wait, and ask the question of the next section in the same message.');
    // Step C needs the entry that `login --check` names, and the way ends when nothing is left to try.
    const steps = ['`npx -y @noesis-brain/mcp-server@latest setup`', 'The user restarts Claude Code (Part 3).', 'run `login --check` (Part 1, step 2)', '`npm install -g @noesis-brain/mcp-server@latest` and restart Claude Code.', 'Remove the entry with Part 2, step C. The check after it leads to step B, which makes an entry with `@latest`.', 'Both are done: tell the user that the old version works too, and go on with the question.'];
    expect(steps.map((step) => old.indexOf(step))).toEqual(steps.map((step) => old.indexOf(step)).sort((x, y) => x - y));
    for (const step of steps) expect([step, old.includes(step)]).toEqual([step, true]);
  });

  it('a connection by hand names the one right command of the page', () => {
    expect(flat).toContain('they open the section **Where do I paste this?**. It shows one command that starts with `claude mcp add` and holds the token. They copy this command, and no other one of the page.');
    expect(flat).toContain('When the command says that `noesis` already exists, the old entry must go first: step C, and then this command again. Then Part 3.');
  });

  it('names the fields of the JSON that it reads', () => {
    for (const f of ['`token.state`', '`token.from`', '`address`', '`claudeCode.entry`', '`claudeCode.entry.variables`', '`claudeCode.entry.scope`', '`claudeCode.hidden`', '`node.ok`']) expect([f, SKILL.includes(f)]).toEqual([f, true]);
  });

  it('says what it registers before it does, and asks for a restart only after that', () => {
    expect(flat).toContain('Tell the user what you add: a server with the name `noesis`. Claude Code starts it with `npx -y @noesis-brain/mcp-server@latest`, and it talks to https://noesisbrain.com.');
    expect(flat).toContain('presses **Extend** beside it.');
  });

  it('accepts a refusal, and gives the user the same command for their own terminal', () => {
    expect(flat).toContain('If the user or a rule refuses a command, do not try another way around it. Give the user the same command for a second terminal window on this computer, and wait until they say that it is done.');
    expect(SKILL).not.toMatch(/CLAUDECODE|CLAUDE_CODE_|env -u|unset /);
  });

  it('prepares the user for what the web app shows: the setup page, the changes and the unanchored mark', () => {
    expect(flat).toContain('A new account can see the setup page of Noesis in place of the note. Then the user presses **Skip for now** at the end of that page, and opens the link again.');
    expect(flat).toContain('They press **Reload**, and then the arrows beside the number of changes at the bottom of the page');
    expect(flat).toContain('The mark can now be in a list of unanchored markers at the top, because its sentence was rewritten. That is normal, and the user can delete it there.');
  });

  it('makes the first note with the public skill, and offers no subscription mode', () => {
    expect(SKILL).toContain('`/noesis-create-study-note <address or topic>`');
    expect(fs.existsSync(path.join(PKG, 'skill-templates', 'noesis-create-study-note.md'))).toBe(true);
    expect(SKILL).not.toMatch(/subscription mode|local agent|\/cc-/i);
    expect(SKILL).not.toMatch(/add_root|root folder/i);
  });
});

describe('the README of the package (AC8)', () => {
  const README = read('README.md');
  const blocks = [...README.matchAll(/^ *```\w*\n([\s\S]*?)^ *```$/gm)].map((m) => m[1]);

  it('starts with the one command and the skill', () => {
    const start = README.slice(README.indexOf('## Quick Start'), README.indexOf('### Connect by hand'));
    expect([...start.matchAll(/^```\w*\n([\s\S]*?)^```$/gm)].map((m) => m[1].trim())).toEqual(['npx -y @noesis-brain/mcp-server@latest setup', 'claude', '/noesis-init']);
    expect(start).toContain('**2. Open Claude Code and type `/noesis-init`.**');
  });

  it('every command of a code block runs without an installation, and brings the newest version', () => {
    const lines = blocks.join('\n').split('\n');
    expect(lines.filter((l) => /^\s*noesis-mcp\b/.test(l))).toEqual([]);
    const npx = lines.filter((l) => l.includes('npx -y @noesis-brain/mcp-server'));
    expect(npx.length).toBeGreaterThan(11);
    expect(npx.filter((l) => !l.includes('@noesis-brain/mcp-server@latest'))).toEqual([]);
  });

  it('the way by hand has the token and its address, and the short name is explained', () => {
    const hand = README.slice(README.indexOf('### Connect by hand'), README.indexOf('## Optional: CLAUDE.md'));
    expect(hand).toContain('   claude mcp add noesis --scope user -e NOESIS_API_TOKEN="noe_your_token_here" -e NOESIS_API_URL="https://noesisbrain.com" -- npx -y @noesis-brain/mcp-server@latest\n');
    expect(README).toContain('In this README, `noesis-mcp` is short for `npx -y @noesis-brain/mcp-server@latest`.');
  });

  it('tells nobody to add a folder or to write lines of a config file', () => {
    expect(README).not.toMatch(/two lines of config|[Aa]dd (a|your) (root )?folder/);
  });
});
