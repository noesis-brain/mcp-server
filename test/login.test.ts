import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { EXIT, noesisOrigin, openInBrowser, parseLoginArgs, runLogin, type LoginDeps, type LoginOptions } from '../src/cli/login.js';
import { checkSetup } from '../src/cli/loginCheck.js';
import { readSavedToken, saveToken } from '../src/credentials.js';

/**
 * TCK-2154 (AC4): `noesis-mcp login` and `noesis-mcp login --check`, against a small Noesis server that
 * follows the real rules (PKCE, one use of a code, the redirect of the registration). Every test uses a
 * temporary home folder.
 */
const tok = (c: string) => `noe_${c.repeat(40)}`;
const OLD = tok('a'), NEW = tok('b');
const PKG = resolve(__dirname, '..');

interface Fake {
  calls: string[];
  /** What the next steps answer. */
  registerStatus: number;
  authorizeError: string | null;
  /** Another page than the consent page. */
  authorizePage: string | null;
  tokenAnswer: { status: number; body: unknown } | null;
  tokens: Record<string, 'ok' | 'expired' | 'revoked'>;
  setupStatus: { status: number; body: unknown };
  client: { id: string; name: string; redirect: string } | null;
  request: Record<string, string>;
  verifier: string;
  /** A server that accepts this address and never answers it. */
  silent: string | null;
  /** The token address answers after this time. */
  tokenDelay: number;
  /** Every bearer token that arrived. */
  bearers: string[];
}
let fake: Fake;
let server: http.Server;
let base: string;
let home: string;
let env: Record<string, string>;
let lines: string[];

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', base);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString();
    fake.calls.push(`${req.method} ${u.pathname}`);
    if (fake.silent === u.pathname) return;
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
    if (u.pathname === '/api/oauth/register') {
      if (fake.registerStatus !== 201) return send(fake.registerStatus, { error: 'not_found' });
      const b = JSON.parse(text);
      fake.client = { id: 'client-1', name: b.client_name, redirect: b.redirect_uris[0] };
      return send(201, { client_id: 'client-1' });
    }
    if (u.pathname === '/api/oauth/authorize') {
      fake.request = Object.fromEntries(u.searchParams);
      if (fake.authorizeError) return send(302, {}, { Location: `${fake.request.redirect_uri}?error=${fake.authorizeError}&state=${fake.request.state}` });
      return send(302, {}, { Location: fake.authorizePage ?? `${base}/mcp-consent?txn=txn-1` });
    }
    if (u.pathname === '/api/oauth/token') {
      if (fake.tokenAnswer) return send(fake.tokenAnswer.status, fake.tokenAnswer.body);
      const f = Object.fromEntries(new URLSearchParams(text));
      fake.verifier = f.code_verifier;
      await new Promise((go) => setTimeout(go, fake.tokenDelay));
      const good = f.code === 'code-1' && f.client_id === fake.client?.id && f.redirect_uri === fake.client?.redirect
        && createHash('sha256').update(f.code_verifier).digest('base64url') === fake.request.code_challenge;
      if (!good) return send(400, { error: 'invalid_grant' });
      fake.tokens[NEW] = 'ok';
      return send(200, { access_token: NEW, token_type: 'Bearer', scope: 'mcp:local', token_name: fake.client!.name });
    }
    const bearer = (req.headers.authorization ?? '').replace('Bearer ', '');
    if (bearer) fake.bearers.push(bearer);
    const state = fake.tokens[bearer];
    if (state !== 'ok') {
      const code = state === 'expired' ? 'API_TOKEN_EXPIRED' : state === 'revoked' ? 'API_TOKEN_REVOKED' : 'API_TOKEN_INVALID';
      return send(401, { error: 'refused', error_code: code });
    }
    if (u.pathname === '/api/agent/token') return send(200, { name: bearer === NEW ? fake.client?.name ?? 'new' : 'old token', expiresAt: '2027-03-28T00:00:00.000Z', daysLeft: 89 });
    if (u.pathname === '/api/mcp/setup-status') return send(fake.setupStatus.status, fake.setupStatus.body);
    return send(404, { error: 'not found' });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((done) => server.close(done)));

const saved = { ...process.env };
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'noesis-login-'));
  env = { HOME: home, USERPROFILE: home, NOESIS_AGENT_RUN_DIR: join(home, 'agent'), CLAUDE_CONFIG_DIR: join(home, 'config') };
  mkdirSync(env.CLAUDE_CONFIG_DIR);
  for (const k of ['NOESIS_API_TOKEN', 'NOESIS_API_URL']) delete process.env[k];
  Object.assign(process.env, env);
  lines = [];
  fake = { calls: [], registerStatus: 201, authorizeError: null, authorizePage: null, tokenAnswer: null, tokens: {}, setupStatus: { status: 200, body: { firstLoop: { note: false } } }, client: null, request: {}, verifier: '', silent: null, tokenDelay: 0, bearers: [] };
});
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  rmSync(home, { recursive: true, force: true });
});

const back = (query: Record<string, string>) => fetch(`${fake.client!.redirect}?${new URLSearchParams(query)}`);
/** The user in the browser: opens the page and presses Allow. */
const allow = async () => back({ code: 'code-1', state: fake.request.state });
const login = (options: Partial<LoginOptions> = {}, deps: LoginDeps = {}) =>
  runLogin({ url: base, force: false, open: true, ...options }, { env, print: (l) => lines.push(l), label: () => 'Test Mac', openBrowser: () => void allow(), waitMs: 5000, ...deps });
const credentials = () => join(home, 'agent', 'credentials.json');
/** No secret in what the user (and Claude Code) can read: the output, and the pages that the browser shows. */
const noSecret = (text = lines.join('\n')) => {
  for (const s of ['noe_', 'code-1', fake.request.state, fake.request.code_challenge, fake.verifier].filter(Boolean)) expect([s, text.includes(s)]).toEqual([s, false]);
};
/** Sends a request line that no browser and no fetch would send. */
const raw = (path: string) => new Promise<string>((done, fail) => {
  const s = net.connect(Number(new URL(fake.client!.redirect).port), '127.0.0.1', () => s.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
  let text = '';
  s.on('data', (d) => { text += d; }).on('close', () => done(text.split('\r\n')[0])).on('error', fail);
});

describe('noesis-mcp login', () => {
  it('prints the address of the page, saves the token after Allow, and never shows it', async () => {
    let shown: string[] = [];
    let page = '';
    let browser!: Promise<Response>;
    const code = await login({}, { openBrowser: (url) => { shown = [...lines]; page = url; browser = allow(); } });
    const answer = await browser;
    expect(code).toBe(EXIT.ok);
    expect(page).toBe(`${base}/mcp-consent?txn=txn-1`);
    expect(shown.join('\n')).toContain(page);
    expect(fake.client).toEqual({ id: 'client-1', name: 'Claude Code on Test Mac', redirect: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/callback$/) });
    expect(fake.request).toMatchObject({ response_type: 'code', scope: 'mcp:local', code_challenge_method: 'S256', redirect_uri: fake.client!.redirect });
    expect(fake.request.state.length).toBeGreaterThanOrEqual(43);
    expect(readSavedToken(base, env)).toEqual({ token: NEW, name: 'Claude Code on Test Mac', expiresAt: '2027-03-28T00:00:00.000Z', savedAt: expect.any(String) });
    expect(lines.at(-1)).toBe(`Signed in. The token "Claude Code on Test Mac" is saved in ${credentials()} and is valid for 89 days.`);
    noSecret();
    expect([answer.status, answer.headers.get('cache-control'), answer.headers.get('referrer-policy')]).toEqual([200, 'no-store', 'no-referrer']);
    const html = await answer.text();
    expect(html).toContain('Noesis is connected');
    noSecret(html);
    expect(fake.verifier.length).toBeGreaterThanOrEqual(43);
    // Nothing of Claude Code was touched, and the small web server is gone.
    expect([readdirSync(env.CLAUDE_CONFIG_DIR), readdirSync(home).sort()]).toEqual([[], ['agent', 'config']]);
    await expect(back({ code: 'x', state: 'y' })).rejects.toThrow();
  });

  it('--no-open opens nothing and still waits for the user', async () => {
    let opened = 0;
    const running = login({ open: false }, { openBrowser: () => { opened++; } });
    await expect.poll(() => lines.length, { timeout: 4000 }).toBeGreaterThanOrEqual(3);
    await allow();
    expect([await running, opened]).toEqual([EXIT.ok, 0]);
  });

  it('a valid saved token: nothing is asked and nothing changes; --force signs in again', async () => {
    fake.tokens[OLD] = 'ok';
    saveToken(base, { token: OLD, name: 'old token' }, env);
    const before = readFileSync(credentials(), 'utf8');
    expect(await login()).toBe(EXIT.ok);
    expect(lines).toEqual(['Already signed in: the token "old token" is valid for 89 more days. Nothing was changed.']);
    expect(fake.calls).toEqual(['GET /api/agent/token']);
    expect(readFileSync(credentials(), 'utf8')).toBe(before);
    expect(await login({ force: true })).toBe(EXIT.ok);
    expect(readSavedToken(base, env)?.token).toBe(NEW);
    noSecret();
  });

  it('an expired or revoked saved token is replaced', async () => {
    for (const state of ['expired', 'revoked'] as const) {
      fake.tokens = { [OLD]: state };
      saveToken(base, { token: OLD }, env);
      expect([state, await login()]).toEqual([state, EXIT.ok]);
      expect(readSavedToken(base, env)?.token).toBe(NEW);
    }
  });

  it('listens only on 127.0.0.1', async () => {
    const outside = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
    let reached: unknown = 'not tried';
    await login({}, {
      openBrowser: async () => {
        if (outside) reached = await fetch(fake.client!.redirect.replace('127.0.0.1', outside), { signal: AbortSignal.timeout(1500) }).then((r) => r.status, () => 'refused');
        await allow();
      },
    });
    expect(outside ? reached : 'refused').toBe('refused');
  });
});

describe('a call that is not the answer of this sign-in', () => {
  it('another state, another path and another method change nothing, and the real answer still works', async () => {
    const seen: number[] = [];
    const code = await login({}, {
      openBrowser: async () => {
        seen.push((await back({ code: 'code-1', state: 'other' })).status, (await back({ code: 'code-1' })).status, (await back({ error: 'access_denied', state: 'x' })).status);
        seen.push((await fetch(fake.client!.redirect.replace('/callback', '/')).then((r) => r.status)));
        seen.push((await fetch(`${fake.client!.redirect}?state=${fake.request.state}&code=code-1`, { method: 'POST' })).status);
        expect(fake.calls).not.toContain('POST /api/oauth/token');
        await allow();
      },
    });
    expect([code, seen]).toEqual([EXIT.ok, [400, 400, 400, 404, 404]]);
    expect(fake.calls.filter((c) => c === 'POST /api/oauth/token')).toHaveLength(1);
  });

  it('an address that cannot be read is answered with 404, and the real answer still works', async () => {
    const seen: string[] = [];
    const code = await login({}, { openBrowser: async () => { for (const p of ['//', '//[', 'http://[', '/callback?%']) seen.push(await raw(p)); await allow(); } });
    expect([code, seen]).toEqual([EXIT.ok, ['HTTP/1.1 404 Not Found', 'HTTP/1.1 404 Not Found', 'HTTP/1.1 404 Not Found', 'HTTP/1.1 400 Bad Request']]);
  });

  it('the second use of the answer is refused', async () => {
    let browser!: Promise<Response[]>;
    expect(await login({}, { openBrowser: () => { browser = Promise.all([allow(), allow()]); } })).toBe(EXIT.ok);
    expect((await browser).map((r) => r.status).sort()).toEqual([200, 409]);
    expect(fake.calls.filter((c) => c === 'POST /api/oauth/token')).toHaveLength(1);
  });
});

describe('when the sign-in does not finish: one clear line, an exit code, and the old token stays', () => {
  const fails = async (want: { code: number; line: RegExp }, options: Partial<LoginOptions> = {}, deps: LoginDeps = {}) => {
    fake.tokens[OLD] = 'expired';
    saveToken(base, { token: OLD }, env);
    const code = await login(options, deps);
    expect([code, lines.at(-1)]).toEqual([want.code, expect.stringMatching(want.line)]);
    expect(lines.at(-1)).not.toContain('\n');
    expect(readSavedToken(base, env)?.token).toBe(OLD);
    noSecret();
  };

  it('the user presses Deny', () =>
    fails({ code: EXIT.denied, line: /^You pressed Deny\. Nothing was changed\.$/ }, {}, { openBrowser: () => void back({ error: 'access_denied', state: fake.request.state }) }));
  it('nobody answers in time', () => fails({ code: EXIT.timedOut, line: /^Nobody pressed Allow in time/ }, {}, { openBrowser: () => {}, waitMs: 60 }));
  it('Allow just before the end of the time: the sign-in is finished, and the command says so', async () => {
    fake.tokenDelay = 300;
    let browser!: Promise<Response>;
    expect(await login({}, { openBrowser: () => { browser = allow(); }, waitMs: 150 })).toBe(EXIT.ok);
    expect([(await browser).status, readSavedToken(base, env)?.token, lines.at(-1)]).toEqual([200, NEW, expect.stringMatching(/^Signed in\./)]);
  });
  it('a server that accepts a request and never answers: the command ends by itself', async () => {
    const limited = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => { const c = new AbortController(); setTimeout(() => c.abort(), 80); return c.signal; });
    try {
      fake.tokens[OLD] = 'ok';
      saveToken(base, { token: OLD }, env);
      fake.silent = '/api/agent/token';
      expect([await login(), lines.at(-1)]).toEqual([EXIT.failed, expect.stringMatching(/does not answer, so the saved token could not be checked/)]);
      expect([await login({ force: true }), lines.at(-1)]).toEqual([EXIT.failed, expect.stringMatching(/^Noesis gave a token/)]);
      for (const path of ['/api/oauth/register', '/api/oauth/authorize', '/api/oauth/token']) {
        fake.silent = path;
        expect([path, await login({ force: true }), lines.at(-1)]).toEqual([path, EXIT.failed, expect.stringMatching(/does not answer/)]);
      }
      expect(limited).toHaveBeenCalledWith(20_000);
      expect(readSavedToken(base, env)?.token).toBe(OLD);
    } finally {
      limited.mockRestore();
    }
  }, 8000);
  it('a server without the sign-in (404)', async () => {
    fake.registerStatus = 404;
    await fails({ code: EXIT.failed, line: /does not know this sign-in yet/ });
  });
  it('a server that does not know the scope: told before any browser opens', async () => {
    fake.authorizeError = 'invalid_scope';
    let opened = 0;
    await fails({ code: EXIT.failed, line: /does not know this sign-in yet/ }, {}, { openBrowser: () => { opened++; } });
    expect(opened).toBe(0);
  });
  it('a server that names a page without https: the browser never opens it', async () => {
    const opened: string[] = [];
    for (const page of ['http://example.com/mcp-consent?txn=1', 'file:///Applications/Calculator.app', 'javascript:alert(1)']) {
      fake.authorizePage = page;
      await fails({ code: EXIT.failed, line: /^The Noesis address is refused: it must start with https/ }, {}, { openBrowser: (u) => { opened.push(u); } });
      expect(lines.join('\n')).not.toContain('Open this page');
    }
    expect(opened).toEqual([]);
  });
  it('a server that refuses to register', async () => {
    fake.registerStatus = 429;
    await fails({ code: EXIT.failed, line: /refused to start the sign-in \(HTTP 429\)/ });
  });
  it('another error in the browser: a known name is told, any other text is not, and the page repeats none', async () => {
    let browser!: Promise<Response>;
    const failsWith = (error: string, line: RegExp) => fails({ code: EXIT.failed, line }, {}, { openBrowser: () => { browser = back({ error, state: fake.request.state }); } });
    await failsWith('server_error', /^The sign-in failed \(server_error\)\. Run this command again\.$/);
    for (const text of [`x ${NEW}`, NEW, 'abc', '<b>bold</b>']) {
      await failsWith(text, /^The sign-in failed\. Run this command again\.$/);
      const html = await (await browser).text();
      expect(html).toContain('Nothing was changed');
      expect([text, html.includes(text), html.includes('<b>')]).toEqual([text, false, false]);
    }
  });
  it('an answer without a valid token, and a token that does not work', async () => {
    fake.tokenAnswer = { status: 400, body: { error: `bad ${NEW}` } };
    await fails({ code: EXIT.failed, line: /^Noesis gave no token \(HTTP 400\)/ });
    fake.tokenAnswer = { status: 200, body: { access_token: `noem_${'c'.repeat(64)}` } };
    await fails({ code: EXIT.failed, line: /^Noesis gave no token \(HTTP 200\)/ });
    fake.tokenAnswer = { status: 200, body: { access_token: tok('c') } };
    await fails({ code: EXIT.failed, line: /^Noesis gave a token that does not work/ });
  });
  it('a server that cannot be reached: with a saved token, and without one', async () => {
    const dead = 'http://127.0.0.1:9';
    saveToken(dead, { token: OLD }, env);
    expect(await login({ url: dead })).toBe(EXIT.failed);
    expect(lines).toEqual([`${dead} does not answer, so the saved token could not be checked. Nothing was changed.`]);
    lines = [];
    expect(await login({ url: dead, force: true })).toBe(EXIT.failed);
    expect(lines).toEqual([`${dead} does not answer. Check your network connection, then run this command again.`]);
  });
  it('a file that cannot be written: the kind of the error is told', async () => {
    writeFileSync(join(home, 'blocked'), '');
    expect(await login({}, { env: { ...env, NOESIS_AGENT_RUN_DIR: join(home, 'blocked') } })).toBe(EXIT.failed);
    expect(lines.at(-1)).toMatch(/^The sign-in failed \((EEXIST|ENOTDIR)\)\.$/);
    noSecret();
  });
});

describe('the address and the options', () => {
  it('https anywhere, http only on this computer', () => {
    const cases: Array<[string, string | null]> = [
      ['https://noesisbrain.com/', 'https://noesisbrain.com'], ['https://noesisbrain.com:8443/x?y', 'https://noesisbrain.com:8443'],
      ['http://127.0.0.1:5701', 'http://127.0.0.1:5701'], ['http://[::1]:5701', 'http://[::1]:5701'], ['http://localhost:3701/', 'http://localhost:3701'],
      ['http://tck-2154.localhost:3701', 'http://tck-2154.localhost:3701'],
      ['http://noesisbrain.com', null], ['http://localhost.example.com', null], ['http://127.0.0.1.example.com', null], ['http://127.0.0.1@example.com', null],
      ['http://192.168.1.5:5701', null], ['ftp://localhost', null], ['noesisbrain.com', null], ['', null],
    ];
    for (const [url, want] of cases) {
      let got: string | null = null;
      try { got = noesisOrigin(url); } catch { /* refused */ }
      expect([url, got]).toEqual([url, want]);
    }
  });

  it('a refused address asks nobody', async () => {
    expect(await login({ url: 'http://example.com' })).toBe(EXIT.failed);
    expect(await login({ url: `http://${NEW}.example.com` })).toBe(EXIT.failed);
    expect(await login({ url: NEW })).toBe(EXIT.failed);
    const refused = 'The Noesis address is refused: it must start with https, or be on this computer.';
    expect(lines).toEqual([refused, refused, 'The Noesis address is not a web address.']); // never the text itself: it can be a token
    expect(fake.calls).toEqual([]);
  });

  it('reads the options, and refuses an unknown one', () => {
    expect(parseLoginArgs([])).toEqual({ url: 'https://noesisbrain.com', force: false, open: true, check: false });
    expect(parseLoginArgs(['--url', 'http://localhost:1', '--force', '--no-open'])).toEqual({ url: 'http://localhost:1', force: true, open: false, check: false });
    expect(parseLoginArgs(['--check', '--url=http://localhost:2'])).toEqual({ url: 'http://localhost:2', force: false, open: true, check: true });
    for (const bad of [['--url'], ['--token', 'x'], ['x'], ['--url=']]) expect(() => parseLoginArgs(bad)).toThrow(/unknown option/);
    expect(() => parseLoginArgs([NEW])).toThrow(expect.objectContaining({ message: expect.not.stringContaining('noe_') }));
  });

  it('works on Node 18.0, which has no URL.canParse and no closeIdleConnections', async () => {
    const canParse = URL.canParse, create = http.createServer;
    const older = vi.spyOn(http, 'createServer').mockImplementation(((listener: http.RequestListener) => {
      const s = create(listener) as Omit<http.Server, 'closeIdleConnections'> & { closeIdleConnections?: () => void };
      const close = s.close.bind(s);
      s.closeIdleConnections = undefined;
      // The close() of a newer Node calls the function itself, so it is there only during close().
      s.close = ((done) => { delete s.closeIdleConnections; close(done); s.closeIdleConnections = undefined; return s; }) as typeof s.close;
      return s;
    }) as typeof http.createServer);
    delete (URL as { canParse?: unknown }).canParse;
    try {
      expect(await login()).toBe(EXIT.ok);
      expect(older).toHaveBeenCalledTimes(1);
    } finally {
      URL.canParse = canParse;
      older.mockRestore();
    }
  });

  it('opens the page with the program of each system, and survives a computer without one', async () => {
    const seen: unknown[] = [];
    const run = ((c: string, a: string[]) => { const child = new EventEmitter(); seen.push([c, a]); setTimeout(() => child.emit('error', new Error('ENOENT'))); return Object.assign(child, { unref: () => {} }); }) as unknown as typeof spawn;
    const url = 'https://noesisbrain.com/mcp-consent?txn=1';
    for (const p of ['darwin', 'win32', 'linux'] as const) openInBrowser(url, p, run);
    expect(seen).toEqual([['open', [url]], ['rundll32', ['url.dll,FileProtocolHandler', url]], ['xdg-open', [url]]]);
    await new Promise((done) => setTimeout(done, 20)); // the error of each child arrives now
  });
});

describe('noesis-mcp login --check', () => {
  const settings = (v: unknown) => writeFileSync(join(env.CLAUDE_CONFIG_DIR, '.claude.json'), JSON.stringify(v));
  const entry = (e: Record<string, string>) => ({ mcpServers: { noesis: { command: 'npx', args: ['-y', 'x'], env: e } } });
  const repo = () => join(home, 'work', 'repo');
  /** Makes `folder` a linked worktree, as `git worktree add` does. `git` is the git folder of the main repository. */
  const linkedWorktree = (folder: string, git: string, file = join(git, 'worktrees', 'wt')) => {
    mkdirSync(folder, { recursive: true });
    mkdirSync(join(git, 'worktrees', 'wt'), { recursive: true });
    writeFileSync(join(folder, '.git'), `gitdir: ${file}\n`);
    writeFileSync(join(git, 'worktrees', 'wt', 'commondir'), '../..\n');
  };
  /** A folder inside a git repository. */
  const project = () => { const p = join(repo(), 'src'); mkdirSync(p, { recursive: true }); mkdirSync(join(repo(), '.git'), { recursive: true }); return p; };
  const json = (file: string, v: unknown) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(v)); };
  const check = (extra: Record<string, string> = {}, cwd = project()) => checkSetup({ url: base }, { env: { ...env, ...extra }, cwd });

  it('an empty computer', async () => {
    expect(await check()).toEqual({
      node: { version: process.versions.node, ok: true },
      package: JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')).version,
      claudeCode: { entry: null, hidden: [] },
      address: base,
      token: { from: null, state: 'missing' },
      status: null,
    });
    expect(existsSync(credentials())).toBe(false);
    expect((await checkSetup({ url: base }, { env, cwd: home, nodeVersion: '16.20.0' })).node).toEqual({ version: '16.20.0', ok: false });
  });

  it('a saved token that works: its name, its days and the status of the server', async () => {
    fake.tokens[NEW] = 'ok';
    saveToken(base, { token: NEW }, env);
    settings(entry({ NOESIS_API_URL: `${base}/` }));
    const r = await check();
    expect(r.claudeCode).toEqual({ entry: { scope: 'user', ownToken: false, url: base, variables: ['NOESIS_API_URL'] }, hidden: [] });
    expect(r.token).toEqual({ from: 'saved', state: 'ok', name: 'new', daysLeft: 89 });
    expect(r.status).toEqual({ firstLoop: { note: false } });
    fake.setupStatus = { status: 404, body: { error: 'no route' } };
    expect(await check()).toMatchObject({ token: { state: 'ok' }, status: null });
  });

  it('every state of a token that does not work', async () => {
    settings(entry({ NOESIS_API_TOKEN: OLD, NOESIS_API_URL: base, GEMINI_API_KEY: 'AIza-secret' }));
    for (const state of ['expired', 'revoked'] as const) {
      fake.tokens = { [OLD]: state };
      expect((await check()).token).toEqual({ from: 'entry', state });
    }
    fake.tokens = {};
    const r = await check();
    expect(r.token).toEqual({ from: 'entry', state: 'invalid' });
    expect(r.claudeCode.entry).toEqual({ scope: 'user', ownToken: true, url: base, variables: ['GEMINI_API_KEY', 'NOESIS_API_TOKEN', 'NOESIS_API_URL'] });
    settings(entry({ NOESIS_API_TOKEN: OLD, NOESIS_API_URL: 'http://127.0.0.1:9' }));
    expect((await check()).token).toEqual({ from: 'entry', state: 'unreachable' });
  });

  // The next two tests pin what `claude mcp get noesis` (Claude Code 2.1.354) answered for the same folders and files.
  it('which entry Claude Code uses: local, then project, then user, and the whole entry of the first', async () => {
    const cwd = project();
    const own = entry({ NOESIS_API_TOKEN: OLD, NOESIS_API_URL: base });
    const trusted = { hasTrustDialogAccepted: true, enabledMcpjsonServers: ['noesis'] };
    settings({ ...entry({ NOESIS_API_URL: base }), projects: { [repo()]: { ...own, ...trusted } } });
    json(join(repo(), '.mcp.json'), entry({ NOESIS_API_TOKEN: '${MY_TOKEN}', NOESIS_API_URL: '${MY_URL:-' + base + '}' }));
    expect((await check({}, cwd)).claudeCode).toEqual({ entry: { scope: 'local', ownToken: true, url: base, variables: ['NOESIS_API_TOKEN', 'NOESIS_API_URL'] }, hidden: ['project', 'user'] });

    settings({ ...entry({ NOESIS_API_URL: base }), projects: { [repo()]: trusted } });
    fake.tokens[NEW] = 'ok';
    const viaProject = await check({ MY_TOKEN: NEW }, cwd);
    expect([viaProject.claudeCode.entry?.scope, viaProject.claudeCode.hidden, viaProject.token]).toEqual(['project', ['user'], { from: 'entry', state: 'ok', name: 'new', daysLeft: 89 }]);
    json(join(cwd, '.mcp.json'), entry({ NOESIS_API_URL: 'http://127.0.0.1:9' }));
    expect((await check({}, cwd)).claudeCode.entry).toMatchObject({ scope: 'project', url: 'http://127.0.0.1:9' }); // the nearest file
    expect((await check({}, home)).claudeCode).toMatchObject({ entry: { scope: 'user' }, hidden: [] });
  });

  it('a local entry belongs to one project: its repository with all worktrees, or one plain folder', async () => {
    const cwd = project();
    const submodule = join(repo(), 'lib'), plain = join(home, 'plain');
    for (const d of [join(submodule, 'src'), join(plain, 'below')]) mkdirSync(d, { recursive: true });
    writeFileSync(join(submodule, '.git'), 'gitdir: ../.git/modules/lib\n');
    const [worktree, relative, ofBare, ofNamed, ofSubmodule] = ['wt', 'wt-relative', 'wt-bare', 'wt-named', 'wt-submodule'].map((n) => join(home, 'work', n));
    linkedWorktree(worktree, join(repo(), '.git'));
    linkedWorktree(relative, join(repo(), '.git'), '../repo/.git/worktrees/wt');
    linkedWorktree(ofBare, join(home, 'work', '.bare'));
    linkedWorktree(ofNamed, join(home, 'work', 'named.git'));
    linkedWorktree(ofSubmodule, join(repo(), '.git', 'modules', 'lib'));
    const scopeIn = async (owner: string, folder: string) => {
      settings({ projects: { [owner]: entry({ NOESIS_API_URL: base }) } });
      return (await check({}, folder)).claudeCode.entry?.scope ?? null;
    };
    const cases: Array<[string, string, string, string | null]> = [
      ['the repository, from a folder in it', repo(), cwd, 'local'],
      ['the repository, from its worktree', repo(), worktree, 'local'],
      ['the repository, from a worktree with a relative address', repo(), relative, 'local'],
      ['a bare repository .bare, from its worktree', join(home, 'work', '.bare'), ofBare, 'local'],
      ['a bare repository named.git, from its worktree', join(home, 'work', 'named.git'), ofNamed, 'local'],
      ['the git folder of a submodule, from a worktree of the submodule', join(repo(), '.git', 'modules', 'lib'), ofSubmodule, 'local'],
      ['the submodule, from a folder in it', submodule, join(submodule, 'src'), 'local'],
      ['the repository, from its submodule', repo(), submodule, null],
      ['the submodule itself', submodule, submodule, 'local'],
      ['a worktree has no entry of its own', worktree, worktree, null],
      ['a folder inside the repository has none', cwd, cwd, null],
      ['a plain folder', plain, plain, 'local'],
      ['a plain folder, from the folder below', plain, join(plain, 'below'), null],
      ['the home folder, from a repository below', home, cwd, null],
    ];
    for (const [name, owner, folder, want] of cases) expect([name, await scopeIn(owner, folder)]).toEqual([name, want]);
  });

  it('one folder in several spellings is one project', async () => {
    const accent = join(home, 'work', 'cafe\u0301');
    mkdirSync(join(accent, '.git'), { recursive: true });
    settings({ projects: { [accent.normalize('NFC')]: entry({ NOESIS_API_URL: base }) } });
    expect((await check({}, accent)).claudeCode.entry?.scope).toBe('local');

    // Windows: the trust is under one spelling, and the server under another.
    const cwd = project();
    const back = repo().replace(/\//g, '\\'), other = repo().toUpperCase();
    const local = { projects: { [back]: { hasTrustDialogAccepted: true }, [other]: entry({ NOESIS_API_URL: base }) } };
    const file = { projects: { [back]: { hasTrustDialogAccepted: true }, [other]: { enabledMcpjsonServers: ['noesis'] } } };
    json(join(repo(), '.mcp.json'), entry({ NOESIS_API_URL: base }));
    const scopeOn = async (platform: string, v: unknown) => {
      settings(v);
      const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
      Object.defineProperty(process, 'platform', { ...real, value: platform });
      try {
        return (await check({}, cwd)).claudeCode.entry?.scope ?? null;
      } finally {
        Object.defineProperty(process, 'platform', real);
      }
    };
    expect([await scopeOn('win32', local), await scopeOn('win32', file)]).toEqual(['local', 'project']);
    expect([await scopeOn('linux', local), await scopeOn('linux', file)]).toEqual([null, null]);
  });

  it('a server of .mcp.json counts only after the user approved it', async () => {
    const yes = { enabledMcpjsonServers: ['noesis'] }, no = { disabledMcpjsonServers: ['noesis'] }, all = { enableAllProjectMcpServers: true };
    const trust = { hasTrustDialogAccepted: true };
    interface Case { project?: object; home?: object; user?: object; local?: object; shared?: object; below?: object }
    const cases: Array<[string, Case, 'project' | 'user']> = [
      ['no answer yet', { project: trust }, 'user'],
      ['approved in the settings of Claude Code, trusted', { project: { ...trust, ...yes } }, 'project'],
      ['the same, not trusted', { project: yes }, 'user'],
      ['approved in settings.local.json, trusted', { project: trust, local: yes }, 'project'],
      ['the same, not trusted', { local: yes }, 'user'],
      ['the same, only the home folder is trusted', { home: trust, local: yes }, 'user'],
      ['approved in settings.local.json of the folder, trusted', { project: trust, below: yes }, 'project'],
      ['approved in the shared settings.json, trusted', { project: trust, shared: all }, 'project'],
      ['the same, not trusted', { shared: all }, 'user'],
      ['another server is approved', { project: trust, local: { enabledMcpjsonServers: ['other'] } }, 'user'],
      ['approved in the settings of the user', { user: all }, 'project'],
      ['the same, refused in settings.local.json', { user: all, local: no }, 'user'],
      ['the same, refused in the shared settings.json', { user: all, shared: no }, 'user'],
      ['approved and refused', { project: { ...trust, ...yes }, local: no }, 'user'],
    ];
    const cwd = project();
    json(join(repo(), '.mcp.json'), entry({ NOESIS_API_URL: base }));
    for (const [name, c, want] of cases) {
      settings({ ...entry({ NOESIS_API_URL: base }), projects: { [repo()]: c.project ?? {}, [home]: c.home ?? {} } });
      json(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), c.user ?? {});
      json(join(repo(), '.claude', 'settings.local.json'), c.local ?? {});
      json(join(repo(), '.claude', 'settings.json'), c.shared ?? {});
      json(join(cwd, '.claude', 'settings.local.json'), c.below ?? {});
      const { entry: used, hidden } = (await check({}, cwd)).claudeCode;
      expect([name, used?.scope, hidden]).toEqual([name, want, [want === 'user' ? 'project' : 'user']]);
    }
    // A worktree: its own file counts too, and the user can trust it or its main repository.
    const worktree = join(home, 'work', 'wt');
    linkedWorktree(worktree, join(repo(), '.git'));
    json(join(worktree, '.mcp.json'), entry({ NOESIS_API_URL: base }));
    json(join(worktree, '.claude', 'settings.local.json'), yes);
    for (const f of ['settings.local.json', 'settings.json']) json(join(repo(), '.claude', f), {});
    for (const trustedFolder of [repo(), worktree]) {
      settings({ projects: { [trustedFolder]: trust } });
      expect((await check({}, worktree)).claudeCode.entry?.scope).toBe('project');
    }
  });

  it('a variable that is not set: Claude Code passes the text ${NAME} on, so that is the token', async () => {
    fake.tokens[NEW] = 'ok';
    saveToken(base, { token: NEW }, env);
    settings(entry({ NOESIS_API_TOKEN: '${NOT_SET}', NOESIS_API_URL: base }));
    expect(await check()).toMatchObject({ claudeCode: { entry: { ownToken: true } }, token: { from: 'entry', state: 'invalid' } });
    settings(entry({ NOESIS_API_TOKEN: '${NOT_SET:-}', NOESIS_API_URL: base }));
    expect(await check()).toMatchObject({ claudeCode: { entry: { ownToken: false } }, token: { from: 'saved', state: 'ok' } });
  });

  it('the token of the entry, then the variable of the user, then the saved token', async () => {
    fake.tokens = { [OLD]: 'expired', [NEW]: 'ok' };
    saveToken(base, { token: NEW }, env);
    const own = { NOESIS_API_TOKEN: OLD, NOESIS_API_URL: base };
    expect((await check(own)).token).toEqual({ from: 'environment', state: 'expired' });
    expect((await check()).token.from).toBe('saved');
    settings(entry({ NOESIS_API_TOKEN: NEW, NOESIS_API_URL: base }));
    expect((await check(own)).token).toMatchObject({ from: 'entry', state: 'ok' });
  });

  it('a token of the user goes only to the address that belongs to it', async () => {
    const elsewhere = { NOESIS_API_TOKEN: OLD, NOESIS_API_URL: 'http://127.0.0.1:9' };
    for (const [name, inEntry, inEnvironment, address] of [
      ['both variables in the environment', null, elsewhere, 'http://127.0.0.1:9'],
      ['both, and an entry without its own', {}, elsewhere, 'http://127.0.0.1:9'],
      ['a token and no address: the server would refuse to start', null, { NOESIS_API_TOKEN: OLD }, null],
      ['the same, in the entry', { NOESIS_API_TOKEN: OLD }, {}, null],
      ['an address that cannot be read', { NOESIS_API_TOKEN: OLD, NOESIS_API_URL: NEW }, {}, null],
    ] as Array<[string, Record<string, string> | null, Record<string, string>, string | null]>) {
      settings(inEntry ? entry(inEntry) : {});
      const r = await check(inEnvironment);
      expect([name, r.address, r.token.state, r.claudeCode.entry?.url ?? null]).toEqual([name, address, address ? 'unreachable' : 'invalid', inEntry ? address : null]);
      expect(JSON.stringify(r)).not.toContain('noe_');
    }
    expect(fake.bearers).toEqual([]);
  });

  it('an address in the environment counts for an entry that has none, and never without an entry', async () => {
    const there = { NOESIS_API_URL: 'http://127.0.0.1:9' };
    saveToken(there.NOESIS_API_URL, { token: OLD }, env);
    settings(entry({}));
    expect(await check(there)).toMatchObject({ address: there.NOESIS_API_URL, claudeCode: { entry: { url: there.NOESIS_API_URL } }, token: { from: 'saved', state: 'unreachable' } });
    settings({});
    expect(await check(there)).toMatchObject({ address: base, claudeCode: { entry: null }, token: { from: null, state: 'missing' } });
  });

  it('an entry with an address that `login` refuses is still reported', async () => {
    settings(entry({ NOESIS_API_URL: 'http://noesis.invalid:5555' }));
    expect(await check()).toMatchObject({ claudeCode: { entry: { scope: 'user', url: 'http://noesis.invalid:5555' } }, address: 'http://noesis.invalid:5555', token: { from: null, state: 'missing' } });
  });

  it('never holds a token or a key, and changes nothing; damaged settings read as no entry', async () => {
    fake.tokens[OLD] = 'ok';
    settings(entry({ NOESIS_API_TOKEN: OLD, NOESIS_API_URL: base, GEMINI_API_KEY: 'AIza-secret' }));
    const before = readFileSync(join(env.CLAUDE_CONFIG_DIR, '.claude.json'), 'utf8');
    const text = JSON.stringify(await check());
    for (const s of [OLD, 'noe_', 'AIza-secret']) expect([s, text.includes(s)]).toEqual([s, false]);
    expect(readFileSync(join(env.CLAUDE_CONFIG_DIR, '.claude.json'), 'utf8')).toBe(before);
    expect(readdirSync(home).sort()).toEqual(['config', 'work']);
    writeFileSync(join(env.CLAUDE_CONFIG_DIR, '.claude.json'), '{');
    expect((await check()).claudeCode).toEqual({ entry: null, hidden: [] });
  });
});

describe('the real program', { timeout: 40_000 }, () => {
  const run = (args: string[], extra: Record<string, string>, onLine: (out: string) => void = () => {}) =>
    new Promise<{ code: number | null; out: string; ms: number }>((done) => {
      const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NOESIS_') && !k.startsWith('CLAUDE'))) as Record<string, string>;
      const child = spawn(process.execPath, [join(PKG, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(PKG, 'src', 'index.ts'), 'login', ...args], { cwd: home, env: { ...clean, ...env, ...extra } });
      let out = '';
      let last = Date.now();
      const see = (d: Buffer) => { out += d; last = Date.now(); onLine(out); };
      child.stdout.on('data', see);
      child.stderr.on('data', see);
      child.on('close', (code) => done({ code, out, ms: Date.now() - last }));
    });

  it('signs in and ends at once; the address comes from --url and never from a variable', async () => {
    let answered = false;
    const r = await run(['--url', base, '--no-open'], { NOESIS_API_URL: 'http://127.0.0.1:9', NOESIS_AGENT_LABEL: 'Real Mac' }, (out) => {
      if (!answered && out.includes('/mcp-consent?txn=')) { answered = true; void allow(); }
    });
    expect([r.code, r.out]).toEqual([0, expect.stringContaining('Signed in. The token "Claude Code on Real Mac" is saved')]);
    expect(r.out).not.toContain('noe_');
    expect(r.ms).toBeLessThan(3000);
    expect(readSavedToken(base, env)?.token).toBe(NEW);

    const check = await run(['--check', '--url', base], {});
    expect([check.code, JSON.parse(check.out).token]).toEqual([0, { from: 'saved', state: 'ok', name: 'Claude Code on Real Mac', daysLeft: 89 }]);
    const wrong = await run(['--tokn'], {});
    expect([wrong.code, wrong.out]).toEqual([1, expect.stringContaining('usage: noesis-mcp login')]);
  });
});
