import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { chmodSync, closeSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { credentialsPath, isApiToken, originOf, ownTokens, readSavedToken, saveToken, serverConfig, tokenSource } from '../src/credentials.js';
import { NoesisClient } from '../src/api/NoesisClient.js';
// @ts-expect-error a plain .mjs script with no type declarations
import { credentialsPath as scriptPath, olderConfig, resolveConfig, savedToken } from '../scripts/noesis-credentials.mjs';
// @ts-expect-error a plain .mjs script with no type declarations
import { hookSavedToken, loadConfig } from '../scripts/noesis-ticket-session.mjs';

/**
 * TCK-2154 (AC3): the token that `noesis-mcp login` saves, and every program that reads it: the MCP
 * server (src/credentials.ts), the capture watcher and the sync script (scripts/noesis-credentials.mjs)
 * and the ticket hook (its own copy). Every test uses a temporary home folder, never the user's own.
 */
const PKG = resolve(__dirname, '..');
const tok = (c: string) => `noe_${c.repeat(40)}`;
const A = tok('a'), B = tok('b'), C = tok('c');
const PROD = 'https://noesisbrain.com';

let home: string;
let env: Record<string, string>;
const saved = { ...process.env };
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'noesis-credentials-'));
  env = { HOME: home, USERPROFILE: home, NOESIS_AGENT_RUN_DIR: join(home, 'agent') };
  for (const k of ['NOESIS_API_TOKEN', 'NOESIS_API_URL', 'CLAUDE_CONFIG_DIR']) delete process.env[k];
  Object.assign(process.env, env);
});
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  rmSync(home, { recursive: true, force: true });
});
const file = () => join(home, 'agent', 'credentials.json');
const put = (content: unknown) => {
  mkdirSync(dirname(file()), { recursive: true });
  writeFileSync(file(), typeof content === 'string' ? content : JSON.stringify(content));
};
const claudeJson = (e: Record<string, string> | null, at = '.claude.json') => {
  mkdirSync(dirname(join(home, at)), { recursive: true });
  writeFileSync(join(home, at), JSON.stringify({ mcpServers: { noesis: e ? { command: 'npx', env: e } : { command: 'npx' } } }));
};

describe('saving the token', () => {
  it('writes one entry per address, readable only by the user, and leaves no other file behind', () => {
    expect(saveToken(`${PROD}/`, { token: A, name: 'Claude Code on Mac', expiresAt: '2027-03-28T00:00:00.000Z' }, env)).toBe(file());
    saveToken('http://127.0.0.1:5701/some/path', { token: B }, env);
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({
      version: 1,
      tokens: { [PROD]: { token: A, name: 'Claude Code on Mac', expiresAt: '2027-03-28T00:00:00.000Z' }, 'http://127.0.0.1:5701': { token: B } },
    });
    if (process.platform !== 'win32') {
      expect((statSync(file()).mode & 0o777).toString(8)).toBe('600');
      expect((statSync(join(home, 'agent')).mode & 0o777).toString(8)).toBe('700');
    }
    expect(readdirSync(join(home, 'agent'))).toEqual(['credentials.json']);
  });

  it('a new token replaces the old one of that address only, also when others could read the old file', () => {
    saveToken(PROD, { token: A }, env);
    saveToken('http://localhost:3701', { token: B }, env);
    chmodSync(file(), 0o644);
    saveToken(PROD, { token: C }, env);
    expect([readSavedToken(PROD, env)?.token, readSavedToken('http://localhost:3701', env)?.token]).toEqual([C, B]);
    if (process.platform !== 'win32') expect((statSync(file()).mode & 0o777).toString(8)).toBe('600');
  });

  it('the new file takes the place of the old one: a reader that has the old file open still sees all of it', () => {
    saveToken(PROD, { token: A }, env);
    const old = openSync(file(), 'r');
    const before = { text: readFileSync(file(), 'utf8'), inode: fstatSync(old).ino };
    try {
      saveToken(PROD, { token: B }, env);
      expect(readFileSync(old, 'utf8')).toBe(before.text);
      expect(statSync(file()).ino).not.toBe(before.inode);
    } finally {
      closeSync(old);
    }
    expect(readSavedToken(PROD, env)?.token).toBe(B);
  });

  it('refuses what is no token or no web address, and a failed save keeps the old file', () => {
    saveToken(PROD, { token: A }, env);
    const before = readFileSync(file(), 'utf8');
    for (const bad of ['', 'noe_', 'noem_' + 'a'.repeat(40), `${A}a`, A.toUpperCase(), `${A}\n`]) {
      expect(() => saveToken(PROD, { token: bad }, env)).toThrow('no valid API token');
      expect(isApiToken(bad)).toBe(false);
    }
    for (const bad of ['', 'noesisbrain.com', 'file:///etc/passwd']) expect(() => saveToken(bad, { token: B }, env)).toThrow('not a web address');
    expect(readFileSync(file(), 'utf8')).toBe(before);
  });
});

describe('every reader follows the same rules', () => {
  const read = (url: string) => [readSavedToken(url, env)?.token ?? null, savedToken(url, env), hookSavedToken(url, env)];
  const all = (v: string | null) => [v, v, v];

  it('the file is at the same place', () => {
    expect(scriptPath(env)).toBe(credentialsPath(env));
    expect(credentialsPath({})).toBe(join(home, '.noesis-agent', 'credentials.json'));
    expect(scriptPath({})).toBe(credentialsPath({}));
  });

  it('the address decides, by scheme, host and port', () => {
    put({ version: 1, tokens: { [PROD]: { token: A }, 'http://tck-1.localhost:3701': { token: B } } });
    const cases: Array<[string, string | null]> = [
      [PROD, A], [`${PROD}/`, A], [`${PROD}:443/api`, A], ['https://NOESISBRAIN.com', A],
      ['http://noesisbrain.com', null], ['https://www.noesisbrain.com', null], [`${PROD}:8443`, null],
      ['http://tck-1.localhost:3701', B], ['http://tck-1.localhost:3702', null], ['', null], ['noesisbrain.com', null], ['ftp://noesisbrain.com', null],
    ];
    for (const [url, want] of cases) expect([url, ...read(url)]).toEqual([url, ...all(want)]);
    expect([originOf(`${PROD}/x`), originOf('ftp://a'), originOf('x')]).toEqual([PROD, null, null]);
  });

  it('a missing or damaged file is no token, and never an error', () => {
    expect(read(PROD)).toEqual(all(null));
    const damaged: unknown[] = [
      '', '{', 'null', '[]', '5', {}, { tokens: null }, { tokens: [] }, { tokens: { [PROD]: null } }, { tokens: { [PROD]: A } }, { tokens: { [PROD]: { token: 5 } } },
      { tokens: { [PROD]: { token: 'noe_short' } } }, { tokens: { [PROD]: { token: `${A} ` } } },
    ];
    for (const content of damaged) {
      put(content);
      expect([JSON.stringify(content), ...read(PROD)]).toEqual([JSON.stringify(content), ...all(null)]);
    }
    put('{');
    saveToken(PROD, { token: A }, env);
    expect(read(PROD)).toEqual(all(A));
  });
});

describe('the MCP server takes the variable first, then the file', () => {
  it('the variable wins over a saved token', () => {
    put({ tokens: { [PROD]: { token: A } } });
    const own = tokenSource(PROD, { ...env, NOESIS_API_TOKEN: B });
    expect([own?.kind, own?.current()]).toEqual(['env', B]);
    const fromFile = tokenSource(PROD, { ...env, NOESIS_API_TOKEN: '' });
    expect([fromFile?.kind, fromFile?.current()]).toEqual(['file', A]);
    expect(tokenSource('http://localhost:1', env)).toBeNull();
  });

  it('the address of the server: the variable, else noesisbrain.com; a token in the variable needs its address', () => {
    const at = (extra: Record<string, string>) => {
      const c = serverConfig({ ...env, ...extra });
      return 'missing' in c ? c : [c.apiBaseUrl, c.token.kind, c.token.current()];
    };
    expect(at({})).toEqual({ missing: 'token' });
    put({ tokens: { [PROD]: { token: A }, 'http://localhost:3701': { token: B } } });
    expect(at({})).toEqual([PROD, 'file', A]);
    expect(at({ NOESIS_API_URL: 'http://localhost:3701/' })).toEqual(['http://localhost:3701/', 'file', B]);
    expect(at({ NOESIS_API_URL: 'http://localhost:9999' })).toEqual({ missing: 'token' });
    expect(at({ NOESIS_API_TOKEN: C })).toEqual({ missing: 'address' });
    expect(at({ NOESIS_API_TOKEN: C, NOESIS_API_URL: PROD })).toEqual([PROD, 'env', C]);
  });

  it('the list of own tokens holds the variable and every saved token', () => {
    expect(ownTokens(env)).toEqual([]);
    put({ tokens: { [PROD]: { token: A }, 'http://localhost:1': { token: B }, x: null, y: { token: 'short' } } });
    expect(ownTokens(env)).toEqual([A, B]);
    expect(ownTokens({ ...env, NOESIS_API_TOKEN: C })).toEqual([C, A, B]);
    expect(ownTokens({ ...env, NOESIS_API_TOKEN: A })).toEqual([A, B]);
  });

  it('a running client sends a new token at its next call, and says what to do when the file is gone', async () => {
    saveToken(PROD, { token: A }, env);
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string> }) => {
      sent.push(init.headers.Authorization);
      return new Response(JSON.stringify({ catalogs: [] }), { status: 200 });
    });
    try {
      const client = new NoesisClient(PROD, tokenSource(PROD, env)!.current);
      await client.listCatalogs();
      saveToken(PROD, { token: B }, env);
      await client.listCatalogs();
      saveToken(PROD, { token: C }, env);
      await client.listCatalogs();
      expect(sent).toEqual([`Bearer ${A}`, `Bearer ${B}`, `Bearer ${C}`]);
      rmSync(file());
      await expect(client.listCatalogs()).rejects.toThrow('Type /noesis-init to sign in again');
      expect(sent).toHaveLength(3);
      const fixed = new NoesisClient(PROD, A);
      await fixed.listCatalogs();
      expect(sent[3]).toBe(`Bearer ${A}`);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the scripts: the variables, then the settings of Claude Code, then the file', () => {
  const both = () => {
    const strip = (c: { token: string; baseUrl: string } | null) => (c ? [c.token, c.baseUrl] : null);
    return [strip(resolveConfig()), strip(loadConfig(process.cwd()))];
  };
  const twice = (v: unknown) => [v, v];

  it('no token anywhere is null', () => {
    expect(both()).toEqual(twice(null));
    claudeJson({ NOESIS_API_URL: PROD });
    expect(both()).toEqual(twice(null));
  });

  it('the saved token is used for the address of the entry, or for noesisbrain.com', () => {
    put({ tokens: { [PROD]: { token: A }, 'http://localhost:3701': { token: B } } });
    expect(both()).toEqual(twice([A, PROD]));
    claudeJson({ NOESIS_API_URL: 'http://localhost:3701/' });
    expect(both()).toEqual(twice([B, 'http://localhost:3701']));
    process.env.NOESIS_API_URL = `${PROD}/`;
    expect(both()).toEqual(twice([A, PROD]));
    process.env.NOESIS_API_URL = 'http://localhost:9999';
    expect(both()).toEqual(twice(null));
  });

  it('a token in the settings wins over the file, and the variable wins over both', () => {
    put({ tokens: { [PROD]: { token: A } } });
    claudeJson({ NOESIS_API_TOKEN: B, NOESIS_API_URL: PROD });
    expect(both()).toEqual(twice([B, PROD]));
    process.env.NOESIS_API_TOKEN = C;
    expect(both()).toEqual(twice([C, PROD]));
  });

  it('the older ~/.claude/.mcp.json is no source of its own, and only a complete pair counts', () => {
    claudeJson({ NOESIS_API_TOKEN: A, NOESIS_API_URL: 'http://localhost:1/' }, '.claude/.mcp.json');
    expect([both(), olderConfig()]).toEqual([twice(null), { token: A, baseUrl: 'http://localhost:1' }]);
    for (const half of [{ NOESIS_API_TOKEN: A }, { NOESIS_API_URL: PROD }]) {
      claudeJson(half as Record<string, string>, '.claude/.mcp.json');
      expect(olderConfig()).toBeNull();
    }
  });
});

describe('the real programs, started with an empty home folder and a saved token', { timeout: 30_000 }, () => {
  let server: http.Server;
  let url: string;
  const calls: Array<{ path: string; auth: string }> = [];
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      calls.push({ path: `${req.method} ${req.url}`, auth: req.headers.authorization ?? '' });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ roots: [], notes: [], deviceHomeDirs: {} }));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((done) => server.close(done)));

  const childEnv = (extra: Record<string, string>) => ({
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NOESIS_') && !k.startsWith('CLAUDE'))), ...env, ...extra,
  });
  const start = (args: string[], extra: Record<string, string>, until: (out: string) => boolean) =>
    new Promise<{ code: number | null; out: string }>((done) => {
      const child = spawn(process.execPath, args, { cwd: home, env: childEnv(extra), stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      const see = (d: Buffer) => { out += d; if (until(out)) child.kill('SIGTERM'); };
      child.stdout.on('data', see);
      child.stderr.on('data', see);
      const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
      child.on('close', (code) => { clearTimeout(timer); done({ code, out }); });
    });
  const TSX = join(PKG, 'node_modules', 'tsx', 'dist', 'cli.mjs');

  it('the MCP server connects with the saved token, takes a new one without a restart, and never prints either', async () => {
    calls.length = 0;
    saveToken(url, { token: A }, env);
    const child = spawn(process.execPath, [TSX, join(PKG, 'src', 'index.ts')], { cwd: home, env: childEnv({ NOESIS_API_URL: `${url}/` }), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const send = (m: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    const answered = (id: number) => expect.poll(() => out.includes(`"id":${id}`), { timeout: 20_000 }).toBe(true);
    const listCatalogs = async (id: number) => {
      send({ id, method: 'tools/call', params: { name: 'list_catalogs', arguments: {} } });
      await answered(id);
      return calls.filter((c) => c.path === 'GET /api/mcp/catalogs').at(-1)?.auth;
    };
    try {
      send({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
      await answered(1);
      send({ method: 'notifications/initialized' });
      expect(await listCatalogs(2)).toBe(`Bearer ${A}`);
      saveToken(url, { token: B }, env);
      expect(await listCatalogs(3)).toBe(`Bearer ${B}`);
      expect(calls[0]).toEqual({ path: 'PATCH /api/mcp/device-home', auth: `Bearer ${A}` });
      expect(out).toContain('saved by "noesis-mcp login"');
      expect(out).not.toContain('noe_');
    } finally {
      child.kill('SIGTERM');
    }
  });

  it('without any token the MCP server ends with the way to /noesis-init', async () => {
    const r = await start([TSX, join(PKG, 'src', 'index.ts')], { NOESIS_API_URL: url }, () => false);
    expect([r.code, r.out]).toEqual([1, expect.stringContaining('has no Noesis API token')]);
    expect(r.out).toContain('type /noesis-init');
    const half = await start([TSX, join(PKG, 'src', 'index.ts')], { NOESIS_API_TOKEN: A }, () => false);
    expect([half.code, half.out]).toEqual([1, expect.stringContaining('NOESIS_API_TOKEN is set, but NOESIS_API_URL is not')]);
    expect(half.out).not.toContain(A);
  });

  it('the sync script uses the saved token, and without one it says what to do', async () => {
    const note = join(home, 'a.md');
    writeFileSync(note, '# A\n');
    const none = await start([join(PKG, 'scripts', 'noesis-sync.mjs'), '--files', note, '--dry-run'], { NOESIS_API_URL: url }, () => false);
    expect([none.code, none.out]).toEqual([1, expect.stringContaining('Type /noesis-init in Claude Code')]);
    calls.length = 0;
    saveToken(url, { token: B }, env);
    const r = await start([join(PKG, 'scripts', 'noesis-sync.mjs'), '--files', note, '--dry-run'], { NOESIS_API_URL: url }, () => false);
    expect(calls.length).toBeGreaterThan(0);
    expect(new Set(calls.map((c) => c.auth))).toEqual(new Set([`Bearer ${B}`]));
    expect(r.out).not.toContain(B);
  });

  it('the sync script reads the older ~/.claude/.mcp.json only when nothing else has a token', async () => {
    const note = join(home, 'a.md');
    writeFileSync(note, '# A\n');
    claudeJson({ NOESIS_API_TOKEN: A, NOESIS_API_URL: url }, '.claude/.mcp.json');
    const used = async () => {
      calls.length = 0;
      await start([join(PKG, 'scripts', 'noesis-sync.mjs'), '--files', note, '--dry-run'], {}, () => false);
      return [...new Set(calls.map((c) => c.auth))];
    };
    expect(await used()).toEqual([`Bearer ${A}`]);
    claudeJson({ NOESIS_API_URL: url });
    saveToken(url, { token: B }, env);
    expect(await used()).toEqual([`Bearer ${B}`]);
  });

  it('the capture watcher uses the saved token', async () => {
    const id = '11111111-2222-4333-8444-555555555555';
    const projects = join(home, '.claude', 'projects', 'p');
    mkdirSync(projects, { recursive: true });
    writeFileSync(join(projects, `${id}.jsonl`), `${JSON.stringify({ type: 'user', sessionId: id, cwd: home, message: { role: 'user', content: 'hello' } })}\n`);
    calls.length = 0;
    saveToken(url, { token: C }, env);
    const r = await start([join(PKG, 'scripts', 'noesis-capture-watcher.mjs'), '--session', id, '--resolve-only'], { NOESIS_API_URL: url }, () => false);
    expect([r.code, new Set(calls.map((c) => c.auth))]).toEqual([0, new Set([`Bearer ${C}`])]);
    expect(r.out).not.toContain(C);
  });
});
