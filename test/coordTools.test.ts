/**
 * Chief of Staff tools (TCK-1890): the request each client method sends, how each tool shapes its
 * arguments, which session it names, and that no tool can answer an owner gate. The server decides
 * every rule; what these tools must get right is the request, and that a refusal keeps its error_code.
 * The scanner moved here from claude-config: its own selftest must pass from this package, and
 * coord_report posts only the conflicts of its --json output.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

const SESSION = '3f0c1d2e-4a5b-4c6d-8e7f-a1b2c3d4e5f6';
// TCK-2065: every heartbeat also sends the PC's friendly name and its stable id. The id comes from NOESIS_AGENT_ID
// here, so no test reads or writes the real ~/.noesis-agent/daemon-id; the name comes from a stand-in for
// machineLabel that a test can set to a name the server would refuse.
process.env.NOESIS_AGENT_ID = 'test-pc-id';
const label = vi.hoisted(() => ({ value: 'Test Computer' }));
vi.mock('../src/machineLabel.js', () => ({ machineLabel: () => label.value, computeMachineLabel: () => label.value }));
const PC = { computer: 'Test Computer', machine_id: 'test-pc-id' };
type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

describe('coordination client methods: method, path and body', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('each method calls its route', async () => {
    const seen: Array<{ req: string; body: string | undefined }> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ req: `${init?.method} ${String(url)}`, body: typeof init?.body === 'string' ? init.body : undefined });
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    const c = new NoesisClient('https://example.test', 'noe_x');
    await c.coordDecide({ category: 'rebase', choice: 'x' });
    await c.coordDecisionGet(42);
    await c.coordDecisions({ status: 'pending', ticket: 'TCK-1', limit: 5, category: undefined });
    await c.coordDecisions();
    await c.coordPolicy();
    await c.coordLease('test-db', 'acquire', { holder: 'h', ttl_seconds: 60 });
    await c.coordLease('test-db', 'heartbeat', { holder: 'h' });
    await c.coordLease('ship', 'release', { holder: 'h' });
    await c.coordLeases();
    await c.coordAllocateMcpVersion({ npm_latest: '2.12.0', ticket: 'TCK-1' });
    await c.coordSessionHeartbeat({ session_id: 's', state: 'running' });
    await c.coordSessions();
    await c.coordMessage({ body: 'hi', to_session: 's' });
    await c.coordInbox('s 1/x');
    await c.coordInbox('s', { since: 7, limit: 20 });
    await c.coordReport([{ kind: 'C2' }]);
    await c.coordConflicts();
    await c.coordConflicts(true);
    await c.coordPort('get', { holder: 'h', ticket: 'TCK-1' });
    await c.coordPort('release', { holder: 'h' });
    // TCK-1907: a list names one space, or the calling session (the server reads that session's space).
    await c.coordSessions({ space: 'Acme' });
    await c.coordSessions({ session: 's' });
    await c.coordRequests({ space: 'default' });
    await c.coordLeases({ session: 's' });
    await c.coordConflicts(true, { space: '3' });
    await c.coordDecisions({ status: 'pending', session: 's' });
    await c.coordReport([], { session_id: 's' });
    // TCK-1907: the Chiefs channel.
    await c.coordChannel('s 1/x');
    await c.coordChannel('s', { since: 7, limit: 20 });
    await c.coordChannelPost({ session_id: 's', to: 'all', body: 'hi' });
    expect(seen).toEqual([
      { req: 'POST https://example.test/api/mcp/coordination/decisions', body: JSON.stringify({ category: 'rebase', choice: 'x' }) },
      { req: 'GET https://example.test/api/mcp/coordination/decisions/42', body: undefined },
      { req: 'GET https://example.test/api/mcp/coordination/decisions?status=pending&ticket=TCK-1&limit=5', body: undefined },
      { req: 'GET https://example.test/api/mcp/coordination/decisions', body: undefined },
      { req: 'GET https://example.test/api/mcp/coordination/policy', body: undefined },
      { req: 'POST https://example.test/api/mcp/coordination/leases/test-db/acquire', body: JSON.stringify({ holder: 'h', ttl_seconds: 60 }) },
      { req: 'POST https://example.test/api/mcp/coordination/leases/test-db/heartbeat', body: JSON.stringify({ holder: 'h' }) },
      { req: 'POST https://example.test/api/mcp/coordination/leases/ship/release', body: JSON.stringify({ holder: 'h' }) },
      { req: 'GET https://example.test/api/mcp/coordination/leases', body: undefined },
      { req: 'POST https://example.test/api/mcp/coordination/allocations/mcp-version', body: JSON.stringify({ npm_latest: '2.12.0', ticket: 'TCK-1' }) },
      { req: 'POST https://example.test/api/mcp/coordination/sessions/heartbeat', body: JSON.stringify({ session_id: 's', state: 'running' }) },
      { req: 'GET https://example.test/api/mcp/coordination/sessions', body: undefined },
      { req: 'POST https://example.test/api/mcp/coordination/messages', body: JSON.stringify({ body: 'hi', to_session: 's' }) },
      { req: 'GET https://example.test/api/mcp/coordination/inbox?session=s+1%2Fx&chats=1', body: undefined },
      { req: 'GET https://example.test/api/mcp/coordination/inbox?session=s&chats=1&since=7&limit=20', body: undefined },
      { req: 'POST https://example.test/api/mcp/coordination/report', body: JSON.stringify({ conflicts: [{ kind: 'C2' }] }) },
      { req: 'GET https://example.test/api/mcp/coordination/conflicts', body: undefined },
      { req: 'GET https://example.test/api/mcp/coordination/conflicts?all=true', body: undefined },
      { req: 'POST https://example.test/api/mcp/coordination/allocations/port', body: JSON.stringify({ holder: 'h', ticket: 'TCK-1' }) },
      { req: 'POST https://example.test/api/mcp/coordination/allocations/port/release', body: JSON.stringify({ holder: 'h' }) },
      { req: 'GET https://example.test/api/mcp/coordination/sessions?space=Acme', body: undefined },
      { req: 'GET https://example.test/api/mcp/coordination/sessions?session=s', body: undefined },
      { req: 'GET https://example.test/api/mcp/coordination/requests?space=default', body: undefined },
      { req: 'GET https://example.test/api/mcp/coordination/leases?session=s', body: undefined },
      { req: 'GET https://example.test/api/mcp/coordination/conflicts?all=true&space=3', body: undefined },
      { req: 'GET https://example.test/api/mcp/coordination/decisions?status=pending&session=s', body: undefined },
      { req: 'POST https://example.test/api/mcp/coordination/report', body: JSON.stringify({ conflicts: [], session_id: 's' }) },
      { req: 'GET https://example.test/api/mcp/coordination/channel?session=s+1%2Fx', body: undefined },
      { req: 'GET https://example.test/api/mcp/coordination/channel?session=s&since=7&limit=20', body: undefined },
      { req: 'POST https://example.test/api/mcp/coordination/channel', body: JSON.stringify({ session_id: 's', to: 'all', body: 'hi' }) },
    ]);
  });

  it('every method keeps a refusal\'s error_code and details (LEASE_LOST, NOT_FOUND, OWNER_GATE reach the session)', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'no', error_code: 'LEASE_LOST', details: { why: 'ttl' } }), { status: 409, headers: { 'Content-Type': 'application/json' } }),
    ) as typeof fetch;
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    const c = new NoesisClient('https://example.test', 'noe_x');
    const calls: Array<[string, () => Promise<unknown>]> = [
      ['coordDecide', () => c.coordDecide({})],
      ['coordDecisionGet', () => c.coordDecisionGet(1)],
      ['coordDecisions', () => c.coordDecisions({ status: 'pending' })],
      ['coordPolicy', () => c.coordPolicy()],
      ['coordLease', () => c.coordLease('test-db', 'heartbeat', { holder: 'h' })],
      ['coordLeases', () => c.coordLeases()],
      ['coordAllocateMcpVersion', () => c.coordAllocateMcpVersion({ npm_latest: '2.13.0' })],
      ['coordSessionHeartbeat', () => c.coordSessionHeartbeat({ session_id: 's', state: 'idle' })],
      ['coordSessions', () => c.coordSessions()],
      ['coordMessage', () => c.coordMessage({ body: 'x' })],
      ['coordInbox', () => c.coordInbox('s')],
      ['coordChannel', () => c.coordChannel('s')],
      ['coordChannelPost', () => c.coordChannelPost({ session_id: 's', to: 'all', body: 'x' })],
      ['coordReport', () => c.coordReport([])],
      ['coordConflicts', () => c.coordConflicts(true)],
      ['coordPort', () => c.coordPort('get', { holder: 'h' })],
    ];
    for (const [name, call] of calls) await expect(call(), name).rejects.toThrow(/\[LEASE_LOST\].*"why":"ttl"/);
  });

  it('paths and queries are encoded', async () => {
    const seen: string[] = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      seen.push(String(url));
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    const c = new NoesisClient('https://example.test', 'noe_x');
    await c.coordLease('a/b', 'acquire', { holder: 'h' });
    await c.coordDecisions({ ticket: 'TCK-1&status=auto#x' });
    expect(seen).toEqual([
      'https://example.test/api/mcp/coordination/leases/a%2Fb/acquire',
      'https://example.test/api/mcp/coordination/decisions?ticket=TCK-1%26status%3Dauto%23x',
    ]);
  });

  it('a refusal keeps its error_code and details, so the session can tell CARD_REQUIRED from LEASE_LOST', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'needs a card', error_code: 'CARD_REQUIRED', details: { level: 2 } }), { status: 400, headers: { 'Content-Type': 'application/json' } }),
    ) as typeof fetch;
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    const c = new NoesisClient('https://example.test', 'noe_x');
    await expect(c.coordDecide({})).rejects.toThrow(/\[CARD_REQUIRED\].*"level":2/);
  });
});

describe('coordination tools → client', () => {
  const handlers = new Map<string, Handler>();
  const schemas = new Map<string, Record<string, z.ZodTypeAny>>();
  const descriptions = new Map<string, string>();
  const calls: Array<[string, ...unknown[]]> = [];
  /** What the server's chat list answers: by default a server from before the messenger (TCK-2069). */
  const NO_MESSENGER = new Error('Not found');
  const messenger: { answer: unknown } = { answer: NO_MESSENGER };
  const saved = { sid: process.env.CLAUDE_CODE_SESSION_ID, dir: process.env.CLAUDE_PROJECT_DIR };
  const rubric = { reversible: true, shared: false, userVisible: false, touches: [], confidence: 'high', evidence: 'measured' };

  beforeAll(async () => {
    process.env.CLAUDE_PROJECT_DIR = '/work/proj';
    const { registerCoordTools } = await import('../src/tools/coord.js');
    const server = {
      tool: (name: string, desc: string, schema: Record<string, z.ZodTypeAny>, handler: Handler) => {
        handlers.set(name, handler);
        schemas.set(name, schema);
        descriptions.set(name, desc);
      },
    };
    const client = new Proxy({}, {
      get: (_t, prop) => async (...args: unknown[]) => {
        // The question "is this Chief in the messenger?" is no call of its own in these lists.
        if (prop === 'chatList') {
          if (messenger.answer instanceof Error) throw messenger.answer;
          return messenger.answer;
        }
        calls.push([String(prop), ...args]);
        return { ok: true };
      },
    });
    registerCoordTools(server as never, client as never);
  });
  afterEach(() => {
    calls.length = 0;
    messenger.answer = NO_MESSENGER;
  });
  afterAll(() => {
    for (const [k, v] of [['CLAUDE_CODE_SESSION_ID', saved.sid], ['CLAUDE_PROJECT_DIR', saved.dir]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const run = (name: string, args: Record<string, unknown>) => handlers.get(name)!(args);

  it('registers exactly these tools, and none that answers a card, reviews or changes the policy (a pause or continue is a coord_message kind: TCK-2000)', () => {
    expect([...handlers.keys()].sort()).toEqual([
      'coord_allocate_mcp_version', 'coord_answer_request', 'coord_channel', 'coord_conflicts', 'coord_decide', 'coord_decision_get', 'coord_decisions', 'coord_heartbeat', 'coord_inbox',
      'coord_lease', 'coord_leases', 'coord_message', 'coord_policy', 'coord_port', 'coord_report', 'coord_requests', 'coord_sessions',
    ]);
    // TCK-1926: coord_answer_request answers a session's question or plan (the server refuses an owner gate); it has no
    // decision, option or verdict field, so it cannot answer a card or review a call.
    for (const name of handlers.keys()) if (name !== 'coord_answer_request') expect(name).not.toMatch(/answer|review|approve|set_policy|force|pause|continue/);
    expect(Object.keys(schemas.get('coord_answer_request')!).sort()).toEqual(['id', 'note', 'picks', 'plan', 'reason', 'to_owner']);
    // TCK-2000: coord_message has a kind, so the Chief may pause and continue every session (the server checks its role).
    expect(Object.keys(schemas.get('coord_message')!).sort()).toEqual(['as_chief', 'body', 'kind', 'ticket', 'to', 'to_session']);
    for (const ok of ['pause', 'continue', 'message']) expect(schemas.get('coord_message')!.kind.safeParse(ok).success, ok).toBe(true);
    for (const bad of ['owner', 'stop', 'PAUSE']) expect(schemas.get('coord_message')!.kind.safeParse(bad).success, bad).toBe(false);
  });

  it('coord_decide sends the session, the actor and only the fields given', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION.toUpperCase();
    await run('coord_decide', { category: 'rebase', rubric, choice: 'Rebase TCK-1' });
    await run('coord_decide', { category: 'ship', rubric, choice: 'Ship TCK-1', ticket: 'TCK-1', as_chief: true, card: { question: 'q' }, reason: 'r' });
    expect(calls).toEqual([
      ['coordDecide', { category: 'rebase', rubric, choice: 'Rebase TCK-1', actor: 'session', session_id: SESSION }],
      ['coordDecide', { category: 'ship', rubric, choice: 'Ship TCK-1', actor: 'chief', reason: 'r', ticket: 'TCK-1', card: { question: 'q' }, session_id: SESSION }],
    ]);
  });

  it('without a session, a decision is still recorded, but names no session', async () => {
    delete process.env.CLAUDE_CODE_SESSION_ID;
    await run('coord_decide', { category: 'scope', rubric, choice: 'x' });
    expect(calls).toEqual([['coordDecide', { category: 'scope', rubric, choice: 'x', actor: 'session' }]]);
  });

  it('coord_lease: the holder defaults to this session; note and time to live go only with acquire', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('coord_lease', { resource: 'test-db', action: 'acquire', note: 'full suite', ttl_seconds: 600 });
    await run('coord_lease', { resource: 'test-db', action: 'heartbeat', note: 'ignored', ttl_seconds: 600 });
    await run('coord_lease', { resource: 'test-db', action: 'release', holder: 'chief' });
    expect(calls).toEqual([
      ['coordLease', 'test-db', 'acquire', { holder: SESSION, note: 'full suite', ttl_seconds: 600 }],
      ['coordLease', 'test-db', 'heartbeat', { holder: SESSION }],
      ['coordLease', 'test-db', 'release', { holder: 'chief' }],
    ]);
    calls.length = 0;
    // A release carries only the holder: the server's release body is strict.
    await run('coord_lease', { resource: 'ship', action: 'release', note: 'x', ttl_seconds: 60 });
    expect(calls).toEqual([['coordLease', 'ship', 'release', { holder: SESSION }]]);
  });

  it('coord_decide passes the optional fields it is given', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('coord_decide', { category: 'scope', rubric, choice: 'x', alternatives: ['y', 'z'], evidence: ['TCK-1', 'src/a.ts'], undo: 'revert it' });
    expect(calls).toEqual([['coordDecide', { category: 'scope', rubric, choice: 'x', actor: 'session', alternatives: ['y', 'z'], evidence: ['TCK-1', 'src/a.ts'], undo: 'revert it', session_id: SESSION }]]);
  });

  it('coord_lease without a session and without a holder refuses, and calls nothing', async () => {
    delete process.env.CLAUDE_CODE_SESSION_ID;
    const res = await run('coord_lease', { resource: 'ship', action: 'acquire' });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('CLAUDE_CODE_SESSION_ID');
    expect(calls).toEqual([]);
  });

  it('coord_allocate_mcp_version, coord_decisions, coord_decision_get, coord_policy, coord_leases', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('coord_allocate_mcp_version', { npm_latest: '2.12.0', ticket: 'TCK-9' });
    await run('coord_allocate_mcp_version', { npm_latest: '2.12.0', ticket: 'TCK-9', in_branches: ['2.13.0', '2.15.0'] });
    await run('coord_decisions', { status: 'pending' });
    await run('coord_decision_get', { id: 7 });
    await run('coord_policy', {});
    await run('coord_leases', {});
    expect(calls).toEqual([
      ['coordAllocateMcpVersion', { npm_latest: '2.12.0', ticket: 'TCK-9', holder: SESSION }],
      ['coordAllocateMcpVersion', { npm_latest: '2.12.0', ticket: 'TCK-9', in_branches: ['2.13.0', '2.15.0'], holder: SESSION }],
      ['coordDecisions', { status: 'pending', session: SESSION }],
      ['coordDecisionGet', 7],
      ['coordPolicy'],
      ['coordLeases', { session: SESSION }],
    ]);
  });

  it('TCK-1926: coord_requests lists; coord_answer_request answers as this session, with only the fields given', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('coord_requests', {});
    await run('coord_answer_request', { id: 7, picks: [{ labels: ['UpNext.tsx'] }], reason: 'The list is what the owner reads first.' });
    await run('coord_answer_request', { id: 8, plan: 'to_owner', note: 'It changes the MCP package.', reason: 'An owner step is in it.' });
    expect(calls).toEqual([
      ['coordRequests', { session: SESSION }],
      ['coordAnswerRequest', 7, { session_id: SESSION, reason: 'The list is what the owner reads first.', picks: [{ labels: ['UpNext.tsx'] }] }],
      ['coordAnswerRequest', 8, { session_id: SESSION, reason: 'An owner step is in it.', plan: 'to_owner', note: 'It changes the MCP package.' }],
    ]);
    // TCK-2000: any request, a question too, is handed to the owner with to_owner.
    calls.length = 0;
    await run('coord_answer_request', { id: 9, to_owner: true, note: 'The owner knows this file.', reason: 'Only the owner can tell.' });
    expect(calls).toEqual([['coordAnswerRequest', 9, { session_id: SESSION, reason: 'Only the owner can tell.', to_owner: true, note: 'The owner knows this file.' }]]);
    expect(schemas.get('coord_answer_request')!.to_owner.safeParse(false).success).toBe(false);
    calls.length = 0;
    const schema = schemas.get('coord_answer_request')!;
    // The Chief never sends a plan back, never types an answer, and always says why.
    expect(schema.plan.safeParse('send_back').success).toBe(false);
    for (const ok of ['approve', 'to_owner']) expect(schema.plan.safeParse(ok).success, ok).toBe(true);
    expect(schema.picks.parse([{ labels: ['A'], other: 'typed' }])).toEqual([{ labels: ['A'] }]);
    expect(schema.picks.safeParse([{ labels: [] }]).success).toBe(false);
    expect(schema.reason.safeParse('').success).toBe(false);
    calls.length = 0;
    delete process.env.CLAUDE_CODE_SESSION_ID;
    const res = await run('coord_answer_request', { id: 7, picks: [{ labels: ['A'] }], reason: 'r' });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('CLAUDE_CODE_SESSION_ID');
    expect(calls).toEqual([]);
  });

  it('TCK-1926: coord_heartbeat sends the role only when given; the categories include session questions and plan approvals', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('coord_heartbeat', { state: 'running', role: 'chief' });
    expect(calls).toEqual([['coordSessionHeartbeat', { session_id: SESSION, state: 'running', machine: os.hostname(), ...PC, cwd: '/work/proj', role: 'chief' }]]);
    expect(schemas.get('coord_heartbeat')!.role.safeParse('owner').success).toBe(false);
    for (const c of ['question', 'plan']) expect(schemas.get('coord_decisions')!.category.safeParse(c).success).toBe(true);
  });

  it('TCK-1926: the client paths of the requests', async () => {
    const seen: Array<[string, string | undefined]> = [];
    const saved = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        seen.push([String(url), init?.method]);
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }) as typeof fetch;
      const { NoesisClient } = await import('../src/api/NoesisClient.js');
      const c = new NoesisClient('https://example.test', 'noe_x');
      await c.coordRequests();
      await c.coordAnswerRequest(12, { session_id: 's', reason: 'r' });
    } finally {
      globalThis.fetch = saved;
    }
    expect(seen).toEqual([
      ['https://example.test/api/mcp/coordination/requests', 'GET'],
      ['https://example.test/api/mcp/coordination/requests/12/answer', 'POST'],
    ]);
  });

  it('coord_heartbeat sends this session, its folder and its machine, and only the fields given', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION.toUpperCase();
    await run('coord_heartbeat', { state: 'running', ticket: 'TCK-3', note: 'INC-2' });
    await run('coord_heartbeat', { state: 'waiting' });
    expect(calls).toEqual([
      ['coordSessionHeartbeat', { session_id: SESSION, state: 'running', machine: os.hostname(), ...PC, cwd: '/work/proj', ticket: 'TCK-3', note: 'INC-2' }],
      ['coordSessionHeartbeat', { session_id: SESSION, state: 'waiting', machine: os.hostname(), ...PC, cwd: '/work/proj' }],
    ]);
  });

  it('coord_heartbeat leaves out a folder the server would refuse (too long, a tab, an invisible character), rather than cutting it', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    for (const dir of [`/${'d'.repeat(600)}`, '/work/a\tb', `/work/a${String.fromCodePoint(0x200b)}b`]) {
      process.env.CLAUDE_PROJECT_DIR = dir;
      try {
        await run('coord_heartbeat', { state: 'idle' });
      } finally {
        process.env.CLAUDE_PROJECT_DIR = '/work/proj';
      }
    }
    const want = ['coordSessionHeartbeat', { session_id: SESSION, state: 'idle', machine: os.hostname(), ...PC }];
    expect(calls).toEqual([want, want, want]);
    // A folder with two spaces is fine: the server keeps it as it is.
    process.env.CLAUDE_PROJECT_DIR = '/work/My  Projects';
    try {
      await run('coord_heartbeat', { state: 'idle' });
    } finally {
      process.env.CLAUDE_PROJECT_DIR = '/work/proj';
    }
    expect(calls[3]).toEqual(['coordSessionHeartbeat', { session_id: SESSION, state: 'idle', machine: os.hostname(), ...PC, cwd: '/work/My  Projects' }]);
  });

  it('coord_heartbeat leaves out a machine name the server would refuse', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    // The session code imports os as a namespace: syncBuiltinESMExports copies the patched built-in into it.
    const { syncBuiltinESMExports } = await import('node:module');
    const host = vi.spyOn(os, 'hostname').mockReturnValue('host\twith-a-tab');
    syncBuiltinESMExports();
    try {
      await run('coord_heartbeat', { state: 'idle' });
    } finally {
      host.mockRestore();
      syncBuiltinESMExports();
    }
    expect(calls).toEqual([['coordSessionHeartbeat', { session_id: SESSION, state: 'idle', ...PC, cwd: '/work/proj' }]]);
  });

  it('TCK-2065: coord_heartbeat leaves out a computer name the server would refuse, never cuts it', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    const sent: unknown[] = [];
    for (const name of ['Dev \u{1F468}\u200D\u{1F4BB} Mac', 'Love \u2764\uFE0F Mac', 'Tab\tMac', 'x'.repeat(100) + '\u{1F600}', 'x'.repeat(99) + '\u{1F600}']) {
      label.value = name;
      try {
        calls.length = 0;
        await run('coord_heartbeat', { state: 'idle' });
        sent.push((calls[0][1] as Record<string, unknown>).computer);
      } finally {
        label.value = 'Test Computer';
      }
    }
    expect(sent).toEqual([undefined, undefined, undefined, undefined, 'x'.repeat(99) + '\u{1F600}']);
  });

  it('TCK-2065: coord_heartbeat sends a Chief name only when given; a name the server would refuse sends nothing', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('coord_heartbeat', { state: 'running', role: 'chief', chief_name: 'Mac-1' });
    expect(calls).toEqual([['coordSessionHeartbeat', { session_id: SESSION, state: 'running', machine: os.hostname(), ...PC, cwd: '/work/proj', role: 'chief', chief_name: 'Mac-1' }]]);
    const name = schemas.get('coord_heartbeat')!.chief_name;
    for (const ok of ['Mac', 'Win_2', 'a'.repeat(24)]) expect([ok, name.safeParse(ok).success]).toEqual([ok, true]);
    for (const bad of ['a', '1Mac', 'Mac Chief', 'Mäc', '主管', 'Mac🙂', 'x'.repeat(25), '']) expect([bad, name.safeParse(bad).success]).toEqual([bad, false]);
    // The description names the rule that replaced one Chief per space.
    const desc = JSON.stringify(schemas.get('coord_heartbeat'));
    expect(desc).not.toContain('CHIEF_TAKEN');
  });

  it('coord_message names the sender session; coord_inbox reads this session by default', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = ` ${SESSION.toUpperCase()} `;
    await run('coord_message', { body: 'Rebase on main.', to_session: 'b2070484', ticket: 'TCK-1', as_chief: true });
    await run('coord_message', { body: 'Run /mcp.' });
    // TCK-2000: the Chief pauses and continues every session; a pause needs no body.
    await run('coord_message', { kind: 'pause', as_chief: true });
    await run('coord_message', { kind: 'continue', as_chief: true, body: 'The owner restarted the sessions.' });
    // Without as_chief the tool adds nothing: it forwards the call, and the server refuses it (409 OWNER_GATE).
    await run('coord_message', { kind: 'continue' });
    // A plain message still needs a body: refused before any call.
    for (const args of [{}, { kind: 'message' }, { to_session: 'b2070484' }]) {
      const res = await run('coord_message', args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
    }
    await run('coord_inbox', { since: 12 });
    await run('coord_inbox', { session: 'other-session', limit: 5 });
    await run('coord_sessions', {});
    await run('coord_conflicts', {});
    await run('coord_conflicts', { all: true });
    expect(calls).toEqual([
      ['coordMessage', { body: 'Rebase on main.', to_session: 'b2070484', ticket: 'TCK-1', as_chief: true, from_session: SESSION }],
      ['coordMessage', { body: 'Run /mcp.', from_session: SESSION }],
      ['coordMessage', { kind: 'pause', as_chief: true, from_session: SESSION }],
      ['coordMessage', { body: 'The owner restarted the sessions.', kind: 'continue', as_chief: true, from_session: SESSION }],
      ['coordMessage', { kind: 'continue', from_session: SESSION }],
      ['coordInbox', SESSION, { since: 12, limit: undefined }],
      ['coordInbox', 'other-session', { since: undefined, limit: 5 }],
      ['coordSessions', { session: SESSION }],
      ['coordConflicts', false, { session: SESSION }],
      ['coordConflicts', true, { session: SESSION }],
    ]);
  });

  it('TCK-1907: coord_channel reads and posts for this session, to "all" unless a space is named; a bad call sends nothing', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('coord_channel', { action: 'read' });
    await run('coord_channel', { action: 'read', since: 41, limit: 10 });
    await run('coord_channel', { action: 'post', body: 'Acme is paused until 3 pm.' });
    await run('coord_channel', { action: 'post', body: 'Pull claude-config, please.', to: 'Acme' });
    await run('coord_channel', { action: 'post', body: 'Done.', to: 3 });
    await run('coord_channel', { action: 'post', body: 'Back to the Noesis Chief.', to: 'default' });
    // TCK-2065: to one Chief by name (no `to` is sent then), and a reply.
    await run('coord_channel', { action: 'post', body: 'Please install MCP 2.33.0.', to_name: 'WinC' });
    await run('coord_channel', { action: 'post', body: 'Done.', to_name: 'MacC', reply_to: 41 });
    await run('coord_channel', { action: 'post', body: 'Thanks.', to: 'all', reply_to: 42 });
    expect(calls).toEqual([
      ['coordChannel', SESSION, { since: undefined, limit: undefined }],
      ['coordChannel', SESSION, { since: 41, limit: 10 }],
      ['coordChannelPost', { session_id: SESSION, to: 'all', body: 'Acme is paused until 3 pm.' }],
      ['coordChannelPost', { session_id: SESSION, to: 'Acme', body: 'Pull claude-config, please.' }],
      ['coordChannelPost', { session_id: SESSION, to: '3', body: 'Done.' }],
      ['coordChannelPost', { session_id: SESSION, to: 'default', body: 'Back to the Noesis Chief.' }],
      ['coordChannelPost', { session_id: SESSION, to_name: 'WinC', body: 'Please install MCP 2.33.0.' }],
      ['coordChannelPost', { session_id: SESSION, to_name: 'MacC', reply_to: 41, body: 'Done.' }],
      ['coordChannelPost', { session_id: SESSION, to: 'all', reply_to: 42, body: 'Thanks.' }],
    ]);
    calls.length = 0;
    const refused: Array<[Record<string, unknown>, string]> = [
      [{ action: 'post' }, 'VALIDATION: a post needs a body'],
      [{ action: 'post', body: 'x', since: 3 }, 'VALIDATION: post takes no since and no limit'],
      [{ action: 'post', body: 'x', limit: 3 }, 'VALIDATION: post takes no since and no limit'],
      [{ action: 'read', body: 'x' }, 'VALIDATION: read takes no body, no to, no to_name and no reply_to'],
      [{ action: 'read', to: 'all' }, 'VALIDATION: read takes no body, no to, no to_name and no reply_to'],
      [{ action: 'read', to_name: 'WinC' }, 'VALIDATION: read takes no body, no to, no to_name and no reply_to'],
      [{ action: 'read', reply_to: 3 }, 'VALIDATION: read takes no body, no to, no to_name and no reply_to'],
      [{ action: 'post', body: 'x', to: 'all', to_name: 'WinC' }, 'VALIDATION: give to (a space or all) or to_name (a Chief), not both'],
    ];
    for (const [args, why] of refused) {
      const res = await run('coord_channel', args);
      expect([res.isError, res.content[0].text.includes(why)], JSON.stringify(args)).toEqual([true, true]);
    }
    // TCK-2069: a Chief that is in the messenger posts with coord_chat. Its post here is refused, with the chat to use,
    // and nothing is sent. A read still works. A Chief with no name (the list refuses it) keeps the old form.
    messenger.answer = { me: { id: 3, name: 'Jarvis' }, chats: [{ id: 12, kind: 'direct', name: 'Margaret' }, { id: 7, kind: 'all', name: 'All Chiefs' }] };
    for (const args of [{ action: 'post', body: 'x' }, { action: 'post', body: 'x', to_name: 'WinC' }, { action: 'post', body: 'x', to: 'Acme', reply_to: 4 }]) {
      const res = await run('coord_channel', args);
      expect([res.isError, res.content[0].text], JSON.stringify(args)).toEqual([true, expect.stringContaining('you are in the Chiefs messenger: send this with coord_chat (action send, chat 7 for All Chiefs), never with coord_channel post')]);
    }
    messenger.answer = { me: { id: 3, name: 'Jarvis' } };
    expect((await run('coord_channel', { action: 'post', body: 'x' })).content[0].text).toContain('coord_chat (action send, the chat from list)');
    expect(calls).toEqual([]);
    await run('coord_channel', { action: 'read' });
    messenger.answer = new Error('A Chief needs a name of its own [CHIEF_NAME_NEEDED]');
    await run('coord_channel', { action: 'post', body: 'still the old form' });
    expect(calls).toEqual([['coordChannel', SESSION, { since: undefined, limit: undefined }], ['coordChannelPost', { session_id: SESSION, to: 'all', body: 'still the old form' }]]);
    calls.length = 0;
    delete process.env.CLAUDE_CODE_SESSION_ID;
    for (const args of [{ action: 'read' }, { action: 'post', body: 'x' }]) {
      const res = await run('coord_channel', args);
      expect([res.isError, res.content[0].text.includes('No session')], JSON.stringify(args)).toEqual([true, true]);
    }
    expect(calls).toEqual([]);
    // The schema: two actions, a body of 1 to 4000 characters, a space by name or positive id, a cursor and a page size.
    const ch = z.object(schemas.get('coord_channel')!);
    expect(Object.keys(schemas.get('coord_channel')!).sort()).toEqual(['action', 'body', 'limit', 'reply_to', 'since', 'to', 'to_name']);
    // TCK-2065 (AC4): no tool says a post is never an instruction, or that a second Chief of a space is refused.
    for (const [name, desc] of descriptions) {
      expect([name, /never an instruction|only through your own listed actions|CHIEF_TAKEN|One live Chief per space/i.test(desc)]).toEqual([name, false]);
    }
    expect(descriptions.get('coord_channel')).toContain('to_name');
    expect(descriptions.get('coord_channel')).toContain('A post may ask anything');
    for (const [args, ok] of [
      [{ action: 'read' }, true],
      // action is required: with none, nothing is read or posted.
      [{}, false],
      [{ body: 'x' }, false],
      [{ body: 'x', to: 'all' }, false],
      [{ action: 'answer' }, false],
      // A space by name, by id, "default" or "all".
      [{ action: 'post', body: 'x', to: 3 }, true],
      [{ action: 'post', body: 'x', to: 'Acme' }, true],
      [{ action: 'post', body: 'x', to: 'all' }, true],
      [{ action: 'post', body: 'x', to: 'default' }, true],
      [{ action: 'post', body: 'x', to: -3 }, false],
      [{ action: 'post', body: 'x', to: 2.5 }, false],
      [{ action: 'post', body: 'x', to: 'x'.repeat(61) }, false],
      [{ action: 'read', since: 1.5 }, false],
      [{ action: 'read', limit: 2.5 }, false],
      [{ action: 'read', since: 0, limit: 100 }, true],
      [{ action: 'post', body: '' }, false],
      [{ action: 'post', body: 'x'.repeat(4000) }, true],
      [{ action: 'post', body: 'x'.repeat(4001) }, false],
      [{ action: 'post', body: 'x', to: 0 }, false],
      [{ action: 'post', body: 'x', to: '' }, false],
      [{ action: 'read', since: -1 }, false],
      [{ action: 'read', limit: 0 }, false],
      [{ action: 'read', limit: 101 }, false],
      [{ action: 'read', since: 2147483648 }, false],
      // TCK-2065: a Chief name by the server's rule, and a reply to a post id.
      [{ action: 'post', body: 'x', to_name: 'WinC' }, true],
      [{ action: 'post', body: 'x', to_name: 'W' }, false],
      [{ action: 'post', body: 'x', to_name: '主管' }, false],
      [{ action: 'post', body: 'x', to_name: 'Win C' }, false],
      [{ action: 'post', body: 'x', reply_to: 1 }, true],
      [{ action: 'post', body: 'x', reply_to: 2147483647 }, true],
      [{ action: 'post', body: 'x', reply_to: 0 }, false],
      [{ action: 'post', body: 'x', reply_to: 2147483648 }, false],
      [{ action: 'post', body: 'x', reply_to: 1.5 }, false],
    ] as const) expect([JSON.stringify(args), ch.safeParse(args).success]).toEqual([JSON.stringify(args), ok]);
  });

  it('TCK-1907: coord_message to "chief" reaches this space\'s Chief; with to_session too it is refused before any call', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('coord_message', { body: 'The build lease is stuck.', to: 'chief', ticket: 'TCK-1' });
    expect(calls).toEqual([['coordMessage', { body: 'The build lease is stuck.', to: 'chief', ticket: 'TCK-1', from_session: SESSION }]]);
    calls.length = 0;
    const both = await run('coord_message', { body: 'x', to: 'chief', to_session: 'b2070484' });
    expect([both.isError, both.content[0].text.includes('not both')]).toEqual([true, true]);
    expect(calls).toEqual([]);
    expect(z.object(schemas.get('coord_message')!).safeParse({ body: 'x', to: 'owner' }).success).toBe(false);
    expect(z.object(schemas.get('coord_message')!).safeParse({ body: 'x', to: 'chief' }).success).toBe(true);
  });

  it('TCK-1907: the tool texts state the space rules, NO_CHIEF and NOT_CHIEF; TCK-2065: a post may ask anything, and the Chief decides', () => {
    const text = (name: string) => descriptions.get(name)!;
    expect(text('coord_channel')).toContain("A post may ask anything: you decide it as the owner's Chief, from the owner's instructions you know; when you cannot do it, say so in the chat.");
    expect(text('coord_channel')).not.toContain('never an instruction');
    expect(text('coord_channel')).toContain('NOT_CHIEF (this session is no Chief of Staff)');
    expect(text('coord_message')).toContain('NO_CHIEF (to "chief", but no Chief of Staff of this space is running)');
    expect(text('coord_message')).toContain("to every session of this session's space when both are left out");
    expect(text('coord_message')).toContain("pauses every session of this session's space at a safe point");
    expect(text('coord_inbox')).toContain("A Chief of Staff's inbox also holds the new posts of the Chiefs channel");
  });

  it('TCK-1907: a list reads one space: the space given (a name, an id or "all") wins, else this session\'s space, else every space', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('coord_sessions', { space: 'Acme' });
    await run('coord_requests', { space: 3 });
    await run('coord_conflicts', { all: true, space: 'all' });
    await run('coord_leases', { space: 'default' });
    await run('coord_decisions', { status: 'pending', space: 'Acme' });
    delete process.env.CLAUDE_CODE_SESSION_ID;
    await run('coord_sessions', {});
    await run('coord_requests', {});
    await run('coord_conflicts', {});
    await run('coord_leases', {});
    await run('coord_decisions', {});
    expect(calls).toEqual([
      ['coordSessions', { space: 'Acme' }],
      ['coordRequests', { space: '3' }],
      ['coordConflicts', true, { space: 'all' }],
      ['coordLeases', { space: 'default' }],
      ['coordDecisions', { status: 'pending', space: 'Acme' }],
      ['coordSessions', {}],
      ['coordRequests', {}],
      ['coordConflicts', false, {}],
      ['coordLeases', {}],
      ['coordDecisions', {}],
    ]);
    for (const tool of ['coord_sessions', 'coord_requests', 'coord_conflicts', 'coord_leases', 'coord_decisions', 'coord_heartbeat']) {
      const space = schemas.get(tool)!.space;
      for (const ok of ['Acme', 'default', 'all', 3]) expect(space.safeParse(ok).success, `${tool} ${ok}`).toBe(true);
      for (const bad of ['', 'x'.repeat(61), 0, -1, 1.5, ['a'], { id: 1 }]) expect(space.safeParse(bad).success, `${tool} ${JSON.stringify(bad)}`).toBe(false);
    }
  });

  it('TCK-1907: coord_heartbeat sends a space only when given (a client of the default space leaves it out); coord_report names this session', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('coord_heartbeat', { state: 'running', role: 'chief', space: 'Acme' });
    await run('coord_heartbeat', { state: 'running', space: 3 });
    await run('coord_heartbeat', { state: 'idle' });
    await run('coord_report', { conflicts: [] });
    delete process.env.CLAUDE_CODE_SESSION_ID;
    await run('coord_report', { conflicts: [] });
    const beat = (extra: Record<string, unknown>) => ['coordSessionHeartbeat', { session_id: SESSION, machine: os.hostname(), ...PC, cwd: '/work/proj', ...extra }];
    expect(calls.map((c) => (c[0] === 'coordSessionHeartbeat' ? [c[0], { ...(c[1] as object) }] : c))).toEqual([
      beat({ state: 'running', role: 'chief', space: 'Acme' }),
      beat({ state: 'running', space: 3 }),
      beat({ state: 'idle' }),
      ['coordReport', [], { session_id: SESSION }],
      ['coordReport', [], {}],
    ]);
  });

  it('without a session: a message still goes, unsigned; the heartbeat and the inbox refuse and call nothing', async () => {
    // No id at all, and an id that is not a session id: both count as no session.
    for (const sid of [undefined, 'not-a-session-id']) {
      if (sid === undefined) delete process.env.CLAUDE_CODE_SESSION_ID;
      else process.env.CLAUDE_CODE_SESSION_ID = sid;
      await run('coord_message', { body: 'x' });
      expect(calls, String(sid)).toEqual([['coordMessage', { body: 'x' }]]);
      calls.length = 0;
      for (const [tool, args] of [['coord_heartbeat', { state: 'idle' }], ['coord_inbox', {}]] as const) {
        const res = await run(tool, args);
        expect(res.isError, `${tool} ${sid}`).toBe(true);
        expect(res.content[0].text).toContain('CLAUDE_CODE_SESSION_ID');
      }
      expect(calls, String(sid)).toEqual([]);
    }
  });

  it('a real session with a transcript: the heartbeat sends its folder, and still not its branch or title', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-transcript-'));
    const savedDir = process.env.CLAUDE_CONFIG_DIR;
    try {
      fs.mkdirSync(path.join(dir, 'projects', '-work-real'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'projects', '-work-real', `${SESSION}.jsonl`),
        [
          { type: 'user', cwd: '/work/real-session', gitBranch: 'loop/tck-9', sessionId: SESSION, timestamp: new Date().toISOString() },
          { type: 'ai-title', aiTitle: 'A private session title' },
        ].map((l) => JSON.stringify(l)).join('\n') + '\n',
      );
      process.env.CLAUDE_CONFIG_DIR = dir;
      process.env.CLAUDE_CODE_SESSION_ID = SESSION;
      await run('coord_heartbeat', { state: 'running' });
      expect(calls).toEqual([['coordSessionHeartbeat', { session_id: SESSION, state: 'running', machine: os.hostname(), ...PC, cwd: '/work/real-session' }]]);
    } finally {
      if (savedDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = savedDir;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('coord_report posts only the conflicts of a coord-scan --json file, or the conflicts given', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-report-'));
    try {
      const conflicts = [{ kind: 'C5', severity: 'high', a: 'TCK-1', b: 'TCK-2', detail: 'both alter t', evidence: { table: 't' } }];
      const scan = path.join(dir, 'scan.json');
      fs.writeFileSync(scan, JSON.stringify({ generatedAt: 'now', main: { path: '/secret/main' }, tickets: [{ key: 'TCK-1' }], conflicts, processes: [{ pid: 1 }] }));
      await run('coord_report', { scan_file: scan });
      await run('coord_report', { conflicts });
      await run('coord_report', { conflicts: [] });
      const mine = { session_id: SESSION };
      expect(calls).toEqual([['coordReport', conflicts, mine], ['coordReport', conflicts, mine], ['coordReport', [], mine]]);
      calls.length = 0;
      const notScan = path.join(dir, 'board.json');
      fs.writeFileSync(notScan, JSON.stringify({ issues: [] }));
      const broken = path.join(dir, 'broken.json');
      fs.writeFileSync(broken, '{"conflicts": [');
      // A file over 5 MB is refused before it is read: a scan of this machine is about 50 KB.
      const huge = path.join(dir, 'huge.json');
      fs.writeFileSync(huge, JSON.stringify({ conflicts: [], pad: 'x'.repeat(5_000_001) }));
      const reads = vi.spyOn(fs, 'readFileSync');
      const hugeRes = await run('coord_report', { scan_file: huge });
      expect(hugeRes.content[0].text).toMatch(/larger than 5000000 bytes/);
      // Refused before it is read: the 5 MB never enter memory.
      expect(reads.mock.calls.some(([f]) => String(f) === huge)).toBe(false);
      reads.mockRestore();
      // Exactly at the cap is fine; a folder (or a pipe) is never read.
      const atCap = path.join(dir, 'at-cap.json');
      const head = JSON.stringify({ conflicts: [], pad: '' });
      fs.writeFileSync(atCap, `${head.slice(0, -2)}${'x'.repeat(5_000_000 - head.length)}"}`);
      expect(fs.statSync(atCap).size).toBe(5_000_000);
      await run('coord_report', { scan_file: atCap });
      expect(calls).toEqual([['coordReport', [], mine]]);
      calls.length = 0;
      expect((await run('coord_report', { scan_file: dir })).content[0].text).toMatch(/is not a regular file/);
      for (const args of [{}, { scan_file: scan, conflicts }, { scan_file: notScan }, { scan_file: broken }, { scan_file: path.join(dir, 'missing.json') }]) {
        const res = await run('coord_report', args);
        expect(res.isError, JSON.stringify(args)).toBe(true);
      }
      expect(calls).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('coord_port: this session holds it by default, a ticket keys it, release gives it back; without a session it refuses', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('coord_port', {});
    await run('coord_port', { ticket: 'TCK-7' });
    await run('coord_port', { action: 'release', ticket: 'TCK-7' });
    await run('coord_port', { holder: 'chief' });
    expect(calls).toEqual([
      ['coordPort', 'get', { holder: SESSION }],
      ['coordPort', 'get', { holder: SESSION, ticket: 'TCK-7' }],
      ['coordPort', 'release', { holder: SESSION, ticket: 'TCK-7' }],
      ['coordPort', 'get', { holder: 'chief' }],
    ]);
    calls.length = 0;
    delete process.env.CLAUDE_CODE_SESSION_ID;
    const res = await run('coord_port', {});
    expect(res.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it('coord_report names the scanner that ships in this package', async () => {
    const { COORD_SCANNER } = await import('../src/tools/coord.js');
    expect(fs.existsSync(COORD_SCANNER)).toBe(true);
    expect(path.basename(COORD_SCANNER)).toBe('coord-scan.mjs');
  });

  it('the schemas refuse what the server would refuse anyway: unknown categories, resources, letters', () => {
    const parse = (tool: string, args: Record<string, unknown>) => z.object(schemas.get(tool)!).safeParse(args).success;
    expect(parse('coord_decide', { category: 'banana', rubric, choice: 'x' })).toBe(false);
    expect(parse('coord_decide', { category: 'ship', rubric: { ...rubric, touches: ['moon'] }, choice: 'x' })).toBe(false);
    expect(parse('coord_lease', { resource: 'gpu', action: 'acquire' })).toBe(false);
    expect(parse('coord_lease', { resource: 'ship', action: 'steal' })).toBe(false);
    expect(parse('coord_lease', { resource: 'ship', action: 'acquire', holder: 'has space' })).toBe(false);
    expect(parse('coord_lease', { resource: 'ship', action: 'acquire', ttl_seconds: 5 })).toBe(false);
    expect(parse('coord_decide', { category: 'ship', rubric, choice: 'x', card: { question: 'q', recommended: 'E', reason: 'r', options: [], whyNotDecided: 'w', proof: ['TCK-1'] } })).toBe(false);
    expect(parse('coord_decide', { category: 'rebase', rubric, choice: 'x' })).toBe(true);
    expect(parse('coord_heartbeat', { state: 'asleep' })).toBe(false);
    expect(parse('coord_message', { body: '' })).toBe(false);
    expect(parse('coord_message', { body: 'x'.repeat(4001) })).toBe(false);
    expect(parse('coord_message', { body: 'x', to_session: 'has space' })).toBe(false);
    expect(parse('coord_inbox', { since: -1 })).toBe(false);
    expect(parse('coord_inbox', { since: 2147483648 })).toBe(false);
    expect(parse('coord_report', { conflicts: Array.from({ length: 201 }, () => ({})) })).toBe(false);
  });

  it('the lists match the server\'s: 14 categories, 5 statuses, 4 resources', () => {
    const options = (tool: string, field: string) => (schemas.get(tool)![field] as unknown as { unwrap?: () => { options: string[] }; options?: string[] });
    const opts = (tool: string, field: string) => {
      const f = options(tool, field);
      return [...(f.options ?? f.unwrap!().options)].sort();
    };
    expect(opts('coord_decide', 'category')).toEqual(['cleanup', 'mcp-publish', 'merge-tickets', 'other', 'pick', 'plan', 'prod-schema', 'question', 'rebase', 'scope', 'ship', 'ship-order', 'start', 'stop-session']);
    expect(opts('coord_decisions', 'category')).toEqual(opts('coord_decide', 'category'));
    expect(opts('coord_decisions', 'status')).toEqual(['answered', 'auto', 'pending', 'reverted', 'review']);
    expect(opts('coord_lease', 'resource')).toEqual(['mcp-publish', 'prod-schema', 'ship', 'test-db']);
  });
});

describe('the Chief\'s rules ship in this package', () => {
  it('scripts/coord-rules.mjs passes its own selftest from here', () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'coord-rules.mjs'), '--selftest'], { encoding: 'utf8', timeout: 60_000 });
    expect(r.status, `${r.stdout}\n${r.stderr}`.slice(-2000)).toBe(0);
    expect(r.stdout).toMatch(/all passed/);
  });
});

describe('the incident replay ships in this package', () => {
  const harness = path.join(__dirname, '..', 'scripts', 'coord-mock-sessions.mjs');
  it('scripts/coord-mock-sessions.mjs passes its selftest and refuses an API that is not on this machine', () => {
    const r = spawnSync(process.execPath, [harness, '--selftest'], { encoding: 'utf8', timeout: 60_000 });
    expect(r.status, `${r.stdout}\n${r.stderr}`.slice(-2000)).toBe(0);
    expect(r.stdout).toMatch(/isLocalApi: only this machine/);
    expect(r.stdout).toMatch(/the 25 incident rows need 15 conditions/);
    // The refusal comes before any request. The host cannot exist, so even a broken guard signs up nowhere.
    const remote = spawnSync(process.execPath, [harness, '--api', 'https://chief-refusal.invalid'], { encoding: 'utf8', timeout: 60_000 });
    expect(remote.status).toBe(3);
    expect(remote.stderr).toMatch(/refused: https:\/\/chief-refusal\.invalid is not a local API/);
  });

  // A fake fetch: signup answers, the next request fails, so run() stops right after the account file.
  const fakeFetch = () => {
    const calls: string[] = [];
    const f = async (url: string) => {
      calls.push(url);
      if (url.endsWith('/api/auth/signup')) return new Response(JSON.stringify({ accessToken: 'jwt' }), { status: 200 });
      return new Response('nope', { status: 500 });
    };
    return { calls, f };
  };
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'acct-'));

  it('--account-file writes the API, email and password with mode 600, also over an old readable file', async () => {
    const { run } = await import(harness);
    for (const old of [false, true]) {
      const dir = tmp(); const file = path.join(dir, 'account.json');
      if (old) fs.writeFileSync(file, 'old secret', { mode: 0o644 });
      const { calls, f } = fakeFetch();
      vi.stubGlobal('fetch', f);
      try {
        await expect(run({ api: 'http://127.0.0.1:1', accountFile: file, log: () => {} })).rejects.toThrow(/API token: HTTP 500/);
      } finally { vi.unstubAllGlobals(); }
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      expect(Object.keys(saved).sort()).toEqual(['api', 'email', 'password']);
      expect(saved.api).toBe('http://127.0.0.1:1');
      expect(saved.email).toMatch(/^chief-mock-.+@example\.test$/);
      expect(saved.password.length).toBeGreaterThanOrEqual(20);
      expect(calls[0]).toBe('http://127.0.0.1:1/api/auth/signup');
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a refused API writes no account file and sends nothing; without the flag no file is written', async () => {
    const { run } = await import(harness);
    const dir = tmp(); const file = path.join(dir, 'account.json');
    const { calls, f } = fakeFetch();
    vi.stubGlobal('fetch', f);
    try {
      await expect(run({ api: 'https://chief-refusal.invalid', accountFile: file, log: () => {} })).rejects.toThrow(/refused/);
      expect(calls).toEqual([]);
      expect(fs.existsSync(file)).toBe(false);
      await expect(run({ api: 'http://127.0.0.1:1', log: () => {} })).rejects.toThrow(/API token: HTTP 500/);
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally { vi.unstubAllGlobals(); fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('a flag with no value is a usage error, never the next flag taken as a file name', () => {
    for (const args of [['--account-file', '--keep'], ['--json'], ['--account-file']]) {
      const r = spawnSync(process.execPath, [harness, '--api', 'http://127.0.0.1:1', ...args], { encoding: 'utf8', timeout: 30_000 });
      expect(r.status, args.join(' ')).toBe(2);
      expect(r.stderr).toMatch(/usage:/);
    }
  });
});

describe('the scanner moved into this package', () => {
  // The selftest builds throwaway git repos and runs about 22 scans. Each scan calls lsof once for every process of
  // this computer that listens on a port, so the time grows with the dev stacks that run here, and with the load.
  // Measured on 2026-12-24 (TCK-2069): the selftest alone took 127 s and 128 s, and this whole file took 119 s and
  // 173 s with 65 and 64 listening processes. The two limits guard against a hang. They are no speed check.
  it('scripts/coord-scan.mjs passes its own selftest from here', { timeout: 630_000 }, () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'coord-scan.mjs'), '--selftest'], { encoding: 'utf8', timeout: 600_000 });
    expect(r.status, `${r.stdout}\n${r.stderr}`.slice(-2000)).toBe(0);
    expect(r.stdout).toMatch(/\bok\b/);
  });
});

describe('a client refusal reaches the session through every tool', () => {
  const savedSid = process.env.CLAUDE_CODE_SESSION_ID;
  afterAll(() => {
    if (savedSid === undefined) delete process.env.CLAUDE_CODE_SESSION_ID;
    else process.env.CLAUDE_CODE_SESSION_ID = savedSid;
  });

  it('each tool answers isError with the [CODE] text', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    const { registerCoordTools } = await import('../src/tools/coord.js');
    const handlers = new Map<string, Handler>();
    const server = { tool: (name: string, _d: string, _s: unknown, h: Handler) => handlers.set(name, h) };
    const client = new Proxy({}, { get: () => async () => { throw new Error('refused [CARD_REQUIRED] {"level":2}'); } });
    registerCoordTools(server as never, client as never);
    const rubric = { reversible: true, shared: false, userVisible: false, touches: [], confidence: 'high', evidence: 'measured' };
    const args: Record<string, Record<string, unknown>> = {
      coord_decide: { category: 'ship', rubric, choice: 'x' },
      coord_decision_get: { id: 1 },
      coord_decisions: {},
      coord_policy: {},
      coord_lease: { resource: 'ship', action: 'acquire' },
      coord_leases: {},
      coord_allocate_mcp_version: { npm_latest: '2.13.0' },
      coord_heartbeat: { state: 'running' },
      coord_sessions: {},
      coord_message: { body: 'x' },
      coord_inbox: {},
      coord_report: { conflicts: [] },
      coord_conflicts: {},
      coord_port: {},
      coord_requests: {},
      coord_answer_request: { id: 1, picks: [{ labels: ['A'] }], reason: 'r' },
      coord_channel: { action: 'read' },
    };
    expect([...handlers.keys()].sort()).toEqual(Object.keys(args).sort());
    for (const [name, a] of Object.entries(args)) {
      const res = await handlers.get(name)!(a);
      expect(res.isError, name).toBe(true);
      expect(res.content[0].text, name).toContain('[CARD_REQUIRED]');
    }
    // TCK-2000: the server's refusal of a pause or continue (409 OWNER_GATE for a session that is not the Chief) reaches
    // the caller as an error, with or without as_chief.
    for (const a of [{ kind: 'pause' }, { kind: 'continue', as_chief: true }, { kind: 'pause', as_chief: false, body: 'x' }]) {
      const res = await handlers.get('coord_message')!(a);
      expect(res.isError, JSON.stringify(a)).toBe(true);
      expect(res.content[0].text, JSON.stringify(a)).toContain('[CARD_REQUIRED]');
    }
  });
});

describe('the package registers the coordination tools', () => {
  it('registerTools adds each coord_* tool exactly once', async () => {
    const { registerTools } = await import('../src/tools/index.js');
    const names: string[] = [];
    const server = new Proxy({}, {
      get: (_t, prop) => (prop === 'tool' ? (name: string) => { names.push(name); } : () => undefined),
    });
    const client = new Proxy({}, { get: () => async () => ({}) });
    registerTools(server as never, { client } as never);
    const coord = names.filter((n) => n.startsWith('coord_')).sort();
    expect(coord).toEqual([
      'coord_allocate_mcp_version', 'coord_answer_request', 'coord_channel', 'coord_chat', 'coord_conflicts', 'coord_decide', 'coord_decision_get', 'coord_decisions', 'coord_heartbeat', 'coord_inbox',
      'coord_lease', 'coord_leases', 'coord_message', 'coord_policy', 'coord_port', 'coord_report', 'coord_requests', 'coord_sessions',
    ]);
  });
});

describe('the /noesis-chief skill ships in this package (TCK-1890)', () => {
  const template = fs.readFileSync(path.join(__dirname, '..', 'skill-templates', 'noesis-chief.md'), 'utf8');

  it('names only the coord tools this package registers, and only scripts that exist here', async () => {
    const names = new Set<string>();
    const { registerCoordTools } = await import('../src/tools/coord.js');
    registerCoordTools({ tool: (name: string) => names.add(name) } as never, {} as never);
    const { registerChiefsChatTool } = await import('../src/tools/chiefsChat.js');
    registerChiefsChatTool({ tool: (name: string) => names.add(name) } as never, {} as never);
    const used = [...new Set(template.match(/\bcoord_[a-z_]+\b/g) ?? [])];
    expect(used.length).toBeGreaterThan(6);
    for (const n of used) expect([...names], n).toContain(n);
    const scripts = [...template.matchAll(/"\$S\/([\w-]+\.mjs)"/g)].map((m) => m[1]);
    expect(scripts).toEqual(expect.arrayContaining(['coord-scan.mjs', 'coord-rules.mjs']));
    for (const s of scripts) expect(fs.existsSync(path.join(__dirname, '..', 'scripts', s)), s).toBe(true);
  });

  it('stops a hot orphaned process (C21, TCK-1984): the stop-process action in step 3, no card, no decide after a refusal', () => {
    const step3 = template.slice(template.indexOf('### 3. The rules'), template.indexOf('### 3b.'));
    const bullet = step3.split('\n').find((l) => l.startsWith('- `stop-process` (C21, TCK-1984)')) || '';
    expect(bullet).toContain('run `node "$S/coord-hot.mjs" stop --pid <pid> --started "<started>" --repo <repo> --json`');
    expect(bullet).toContain('When it says `stopped: true`, carry out the `decide` that follows it');
    expect(bullet).toContain('When it refuses, write its `why` in the report, skip the `decide`, and leave both keys out.');
    expect(bullet).toContain('If that `decide` answers `CARD_REQUIRED`, write no card (C21 has none)');
    expect(template).toContain('the conditions C1–C21');
  });

  it('wakes a stopped loop whose card the owner answered: decisions.json, --decisions on both scans, the wake action (TCK-1983)', async () => {
    expect(template).toContain('Then call `coord_decisions` with `status: "answered"` and `limit: 50`. Write only these fields of\neach decision to `~/.claude/coord/decisions.json`, as `{"decisions": [...]}`: `id`, `ticket`,\n`session_id`, `answer`, `answered_at`, the card\'s question as `question`, and the chosen option\'s\nlabel as `label`.');
    // Every scan run of step 2 passes the answered decisions, and there are two of them.
    const step2 = template.slice(template.indexOf('### 2. The scan, posted'), template.indexOf('### 3. The rules'));
    const scanRuns = step2.split('\n').filter((l) => l.includes('coord-scan.mjs'));
    expect(scanRuns).toHaveLength(2);
    for (const l of scanRuns) expect(l, l).toContain('coord-scan.mjs" --space <space> --profiles ~/.claude/coord-profiles.json --board ~/.claude/coord/board.json --repo <repo> --decisions ~/.claude/coord/decisions.json');
    // The whole wake bullet, in step 3: when SendMessage fails, the owner wakes the session; the Chief never answers the card.
    const step3 = template.slice(template.indexOf('### 3. The rules'), template.indexOf('### 3b.'));
    expect(step3).toContain("- `wake` (C17, TCK-1983): the owner answered the card of a stopped loop after that session last read its inbox. When the action's `name` is a name `ListAgents` shows, send its `line` with `SendMessage` to that name: a message wakes an idle session. Add the key to `done.json` only when `SendMessage` succeeded. Otherwise write the session and the card in the report: the owner wakes that session by hand.\n");
    expect(template).toContain('- a card the owner answered (TCK-1983): your pass then wakes the stopped loop that the card concerns (step 3,\n  `wake`);');
    expect(template).toContain('Also each stopped loop (a C17 row whose loop has stopped) that has a card waiting for the owner, found with `coord_decisions` and `status: "pending"`');
    // What the text says is what the scripts do: the scan takes --decisions, and the rules turn such a row into a wake.
    const rules = await import('../scripts/coord-rules.mjs');
    const acts = rules.rulesFor({ tickets: [{ key: 'TCK-1', sessionId: 's1' }], conflicts: [{ kind: 'C17', severity: 'high', a: 'TCK-1', b: 's1', detail: 'd', evidence: { state: 'idle', name: 'n', answered: { id: 9, answer: 'A', label: 'L', question: 'Q?', answered_at: '2026-11-25T00:00:00.000Z' } } }] });
    expect(acts.map((a: { type: string; key: string; to_session: string }) => [a.type, a.key, a.to_session])).toEqual([['wake', 'C17|TCK-1|s1|wake:9', 's1']]);
    const scan = await import('../scripts/coord-scan.mjs');
    expect([typeof scan.readDecisions, typeof scan.inboxReadAt, typeof scan.unreadAnswer]).toEqual(['function', 'function', 'function']);
    // The tool's own text says a card waits.
    const described = new Map<string, string>();
    const { registerCoordTools } = await import('../src/tools/coord.js');
    registerCoordTools({ tool: (name: string, description: string) => described.set(name, description) } as never, {} as never);
    expect(described.get('coord_decide')).toContain('A decision sent with a card always waits for the owner (escalated), whatever the policy says');
  });

  it('finds the owner-only steps first, before the server check, with the npm login named (2026-11-13)', () => {
    const first = template.indexOf('## First, while the owner is here: what only the owner can unblock');
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(template.indexOf('## Before the first pass: does the server have the routes?'));
    expect(template).toContain('- When a ticket ends with the publish of an npm package, run `npm whoami`. When it fails, put "npm login needed before <ticket> can publish" first under Needs you, and ask the owner to run `npm login` now.');
    // TCK-2065: the Chiefs chat comes first in the report, so Needs you is item 2.
    expect(template).toContain('2. **Needs you.** The owner-only steps found first (an npm login, a key, a production SQL yes), how many cards wait');
  });

  it('keeps the owner gates with the owner, records picks as parallel or after a ship, and has a report-only mode', () => {
    expect(template).toContain('# /noesis-chief — the Chief of Staff, version 1');
    // TCK-1926: the owner's pause comes first on every pass and every wake; no pick while picks are off.
    expect(template).toContain('### 0. Paused?\n\nRead `coord_inbox` first. When `pause.paused` is true, the sessions are paused: the owner pressed "Pause all" on the\nChief view (`pause.by` is `owner`), or you sent the pause (`chief`). The pause holds you too.');
    expect(template).toContain('1. Run steps 0–3c again (`done.json` keeps the rules from repeating). Step 0 comes first: a paused wake reports `paused`, tells the owner which sessions are safe, and waits.');
    // TCK-1926: the Chief reports its role, answers the questions and plans on its route, and pulls main after a ship.
    expect(template).toContain('report `coord_heartbeat` with `state: "running"`, `role: "chief"` and `chief_name`');
    expect(template).toContain('Report `coord_heartbeat` with `state: "paused"`, `role: "chief"`');
    const at = (h: string) => template.indexOf(h);
    expect(at('### 3. The rules')).toBeLessThan(at('### 3b. Questions and plans that wait (TCK-1926)'));
    expect(at('### 3b. Questions and plans that wait (TCK-1926)')).toBeLessThan(at('### 3c. After a ship: pull the main checkout (TCK-1926)'));
    expect(at('### 3c. After a ship: pull the main checkout (TCK-1926)')).toBeLessThan(at('### 4. Check each card before it is sent'));
    for (const rule of [
      'For each request with `route: "chief"`, the oldest first:',
      // TCK-2074: a session that the owner is talking with is the owner's, and the server rings the owner by itself.
      'That next request has `route: "owner"` and `why_owner: "talking"`, so leave it to the owner',
      'So never message the owner only because a session waits.',
      'You never send a plan back: only the owner does.',
      'Never answer a request with `route: "owner"`',
      'Tool permission prompts are never requests: they stay with the owner.',
      'git -C <repo> status --porcelain --untracked-files=no # must be empty',
      'git -C <repo> pull --ff-only --recurse-submodules -q origin main',
      'git -C <repo> merge-base --is-ancestor HEAD origin/main # exit 0: a fast-forward is possible',
      'Pull only when the checkout is on `main`, behind `origin/main`, a fast-forward is possible, and no tracked file is\n  modified',
      'A skipped pull (modified files, another branch, not a fast-forward) is recorded the same way',
      'When the pull itself then fails, record that the same way.',
      'for the owner\'s review, instead of a question. Owner gates still wait for the owner.',
      '`undo` "git -C <repo> reset --keep <old sha> && git -C <repo> submodule update"',
      'When a fast-forward is not possible, pull nothing, and record\n  why (below).',
      'Any other action you take that the owner should know about is recorded the same way',
      'Record the pull with `coord_decide` just before you pull (after the checks above)',
      'The answer `proceed` or `review` means: pull now.',
      'When `CARD_REQUIRED` comes back, the owner\'s policy keeps this call for the owner: do not pull',
    ]) expect(template, rule).toContain(rule);
    expect(template).toContain("When its mode is `off`, the owner has switched your picks off: skip\nthis step and record no pick. The server refuses one then (409 `PICKS_OFF`)");
    expect(template.indexOf('### 0. Paused?')).toBeLessThan(template.indexOf('### 1. The board'));
    expect(template).toContain('Answer an owner gate (the server refuses it with `OWNER_GATE`)');
    expect(template).toContain('In server mode, do not ask the owner the cards in the terminal.');
    expect(template).toContain('"Start TCK-<n> next, in parallel" or "Start TCK-<n> after TCK-x ships"');
    expect(template).toContain('**report-only mode**');
    expect(template).toContain('`as_chief: true`');
  });

  it('states each contract as the code defines it: tool parameters, server outcomes, the pick evidence and the default order', async () => {
    const schemas = new Map<string, Record<string, unknown>>();
    const { registerCoordTools } = await import('../src/tools/coord.js');
    registerCoordTools({ tool: (name: string, _d: string, schema: Record<string, unknown>) => schemas.set(name, schema) } as never, {} as never);
    const params: Array<[string, string]> = [
      ['coord_report', 'scan_file'], ['coord_allocate_mcp_version', 'npm_latest'], ['coord_allocate_mcp_version', 'in_branches'],
      ['coord_message', 'to_session'], ['coord_message', 'ticket'], ['coord_message', 'as_chief'],
      ['coord_decide', 'evidence'], ['coord_decide', 'as_chief'], ['coord_decide', 'card'], ['coord_decide', 'ticket'],
    ];
    for (const [tool, p] of params) {
      expect(Object.keys(schemas.get(tool) ?? {}), `${tool} has ${p}`).toContain(p);
      expect(template, `the text names ${p}`).toContain('`' + p);
    }
    expect(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'coord-scan.mjs'), 'utf8')).toContain('npmLatest: npm');
    expect(fs.readFileSync(path.join(__dirname, '..', 'src', 'tools', 'coord.ts'), 'utf8')).toContain('CARD_REQUIRED');
    for (const phrase of [
      'with `scan_file` set to the absolute path of `scan.json`',
      "`npm_latest` = `main.npmLatest` from `scan.json`, and `in_branches` = the action's `inBranches`",
      'Leave out `to_session` when it is null (the message then goes to every session), and leave out `ticket` when it is null',
      "The server answers `proceed` (auto mode, within the owner's highest level) or `review` (observe mode",
      'The error `CARD_REQUIRED` means the server decided that the call waits for the owner',
      "the category's mode is off, or the call's level is above the highest level the owner lets you decide alone",
      'ticket keys only, best first (at most 9)',
      'not a Draft first, then marked up next (pinned), then priority, then the newest.',
    ]) expect(template).toContain(phrase);
  });

  it('keeps every limit of the role and of the report-only mode word for word', () => {
    for (const row of [
      "| Edit product code, or any file in a ticket's worktree |",
      '| Merge, push, publish to npm, or apply SQL to production |',
      '| Stop a process or a session that is not finished (`stop-session` is an owner gate) |',
      '| Carry out an answered card: the session that owns the ticket does it. A start card is the one exception: no session owns its ticket yet |',
    ]) expect(template).toContain(row);
    for (const phrase of [
      'Do steps 1, 2 and 3, but skip `coord_report` and carry out no action.',
      'Do step 5 without `coord_decide`',
      'This is the only mode that asks in the terminal.',
      'followed by "I will send your answer to <session>."',
      '- Send only the approved messages',
      'Never carry it out yourself.',
      'In server mode, do not ask the owner the cards in the terminal.',
      "Never send a message other than the actions' messages, and the one line of Closing finished sessions.",
    ]) expect(template).toContain(phrase);
  });

  it('pins each instruction whole, not only its opening words', () => {
    for (const sentence of [
      "Call `coord_decide` with `category`, `rubric`, `choice`, `reason`, `evidence` and `as_chief: true`, and `ticket` when it is not null.",
      "When `main.npmLatest` is null (`npm view` failed), skip it this pass and leave its key out of `done.json`.",
      "or `review` (observe mode: it goes to the owner's review list and does not wait).",
      "Write a card (step 4) and call again with it. Nothing is stored before that.",
      "   - `ticket` = the first ticket, and `evidence` = the next tickets in order, ticket keys only, best first (at most 9).",
      "Check the card first (step 4), then call `coord_decide` with the card. It waits on the Chief view until the owner answers.",
      "Then one batched question for the proposed messages (\"Send all of them\", \"Send none\", \"Let me pick\").",
      "Then call `coord_report` with `scan_file` set to the absolute path of `scan.json` (expand `~`: the tool does not).",
    ]) expect(template).toContain(sentence);
  });

  it("TCK-2000 (AC12): step 3b point 9 quotes the hook's own Ticket labels, so the Chief's pick is one of the question's options", () => {
    const hook = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'noesis-ticket-session.mjs'), 'utf8');
    const label = (name: string) => (hook.match(new RegExp(`const ${name} = '([^']+)';`)) || [])[1];
    const point9 = template.slice(template.indexOf('9. **A Ticket question**'), template.indexOf('### 3c. After a ship')).replace(/\s+/g, ' ');
    expect(label('NEW_TICKET')).toBe('Create a new ticket from my words');
    expect(label('NO_TICKET')).toBe('No ticket for this work');
    expect(point9).toContain(`or "${label('NEW_TICKET')}" when none fits`);
    expect(point9).toContain(`Never pick "${label('NO_TICKET')}"`);
    expect(point9).not.toMatch(/"New ticket"/);
  });

  it('starts only the tickets the owner hands it, through coord-start.mjs, within the limit (TCK-1974)', async () => {
    // Nearly the whole text is pinned: each block below, word for word. An added, removed or changed sentence there must be deliberate, so it changes
    // test/fixtures/chief-start-sections.md too.
    const section = (from: string, to: string) => template.slice(template.indexOf(from), to === '\u0000' ? undefined : template.indexOf(to, template.indexOf(from)));
    const pinned = fs.readFileSync(path.join(__dirname, 'fixtures', 'chief-start-sections.md'), 'utf8');
    expect([
      // TCK-2175: the opening holds the rule about the watcher and its two exceptions.
      ['**Your own rules.**', '## What version 1 may and may not do'],
      ['## What version 1 may and may not do', '## Arguments'],
      ['## Arguments', '## First, while the owner is here'],
      ['### 5. Up next: record a pick', '### 5b. Start the queued tickets (TCK-1974)'],
      ['### 5b. Start the queued tickets (TCK-1974)', '### 6. Report'],
      ['### 6. Report', 'Save the report as'],
      ['## Starting ticket sessions (`/noesis-chief start`)', '## Watch mode'],
      // TCK-2000 (AC18): each of these says when the Chief acts on a pause, a Ship question, a dialog or a close ask.
      ['### 0. Paused?', '### 1. The board'],
      ['- `ask-close` (C20)', '- `wake` (C17'],
      ['### 3b. Questions and plans that wait (TCK-1926)', '### 3c. After a ship'],
      ['## Watch mode', '## The factory'],
      // TCK-2152: this package is the only home of the text now, so the messenger and the first steps are pinned here too.
      ['## First, while the owner is here', '### 0. Paused?'],
      ['### 1. The board', '- `ask-close` (C20)'],
      ['- `wake` (C17', '### 3b. Questions'],
      ['### 3c. After a ship', '### 5. Up next'],
      ['Save the report as', '## Starting ticket sessions'],
      ['## The factory', '\u0000'],
    ].map(([from, to]) => section(from, to)).join('')).toBe(pinned);
    // The five steps for each queued ticket, in their order: no start before the card, the check and the record.
    const step5b = section('### 5b. Start the queued tickets (TCK-1974)', '### 6. Report');
    const order = ['- **Overlap.**', '- **Card.**', '- **Check.**', '- **Record.**', '- **Start.**'].map((h) => step5b.indexOf(h));
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), String(order)).toBe(true);
    const at = (h: string) => template.indexOf(h);
    expect(at('### 5. Up next: record a pick')).toBeLessThan(at('### 5b. Start the queued tickets (TCK-1974)'));
    expect(at('### 5b. Start the queued tickets (TCK-1974)')).toBeLessThan(at('### 6. Report'));
    expect(at('## Starting ticket sessions (`/noesis-chief start`)')).toBeLessThan(at('## Watch mode'));
    expect(template).not.toContain('A pick is a suggestion: you never start a ticket.');
    // Every other line the starts added or changed, whole, so that text added to it is caught too.
    const lines = template.split('\n');
    // TCK-2065 (named Chiefs, a Chief that never stops) and TCK-2069 (the Chiefs messenger) changed some of these lines:
    // pinned as they are now.
    for (const line of [
      "description: Run the Chief of Staff (TCK-1890) — the coordinator for parallel Claude Code sessions that build Noesis Jot tickets. It reads the Jot board and the running sessions, scans every ticket worktree for conflicts, applies the mechanical rules itself (messages, MCP versions), records its judgment calls for the owner's review, and sends the decisions that need the owner to the Chief view on the Jot page as Decision Cards checked by cold readers. Use when the user says '/noesis-chief', 'chief of staff', 'run the chief', 'coordinate my sessions', 'check my sessions for conflicts', 'which ticket should ship first', 'what is waiting for me', 'what blocks my sessions', 'what should I start next', or 'chief watch'. It also starts and watches a Claude Code session for each ticket handed to it, by the owner or in the Chiefs messenger (TCK-1974, TCK-2065), and writes with the other named Chiefs and the owner in the Chiefs messenger (TCK-2069). Use it when the user says '/noesis-chief start TCK-1968 TCK-1969', 'start these tickets' or 'start sessions for TCK-…'. Use it too when the user names tickets in words, such as 'fix the recently found bugs'.",
      "argument-hint: \"[watch | close | start <ticket keys or words>] [--space <Jot space>] [--name <Chief name>] [--repo <main checkout>] [--factory [--max <n>]]\"",
      "The Chief view's Up next shows this order. A pick is a suggestion: you start only the tickets handed to you, by the owner or in the Chiefs messenger (step 5b).",
      "- Start no session (step 5b needs the server's `start` category): list the start queue in the report instead. In this mode the queue does not count as in flight (Watch mode), because nothing starts from it.",
      "After every pass, start the watcher as a background task (the Bash tool's `run_in_background`). You never stop",
      "backup. While nothing is in flight, arm no backup: the watcher has no model, so waiting for the next change costs no",
      "2. When the start queue holds tickets, or `coord-start.mjs list` has a row whose ticket is still open, run step 5b too: a ship or a free slot may let the next ticket start.",
      "4. **What I did.** One line per message sent, per version handed out, per question or plan answered, per session started and per pull of the main checkout, with the rule.",
      "5. **Started sessions.** Each row of `coord-start.mjs list`: the ticket, its session, its state and what needs the owner. Then each ticket still in the start queue, with what it waits for. It waits for a free slot, a named ticket's ship, the owner's card, or a reason the owner must fix.",
      "4. Report only the new and the resolved findings, any new card, the questions and plans you answered or left, and any pull. Also report each session you started, and each one that needs the owner.",
      "tokens. Start a new one after every pass. The `ScheduleWakeup` backup wakes you when nothing changes, or when the",
      "watcher is not running.",
      "When the line names messages and nothing else, somebody waits for an answer in a chat. Call `coord_chat` `read` with",
      "- `pause`: when it stands, do what step 0 says before anything else, because the line never names a pause that came",
      "is no whole pass: it needs no `coord_heartbeat` (the watcher reports yours), no `coord_inbox`, no `list` and no report.",
      "A Chief has one watcher (TCK-2069). A second one prints `ALREADY WATCHING: ...` and ends at once: start no other one",
      "On every other wake:",
    ]) expect(lines, line).toContain(line);
    // What the text says about the script is what the script does.
    const start = await import('../scripts/coord-start.mjs');
    expect([start.DEFAULTS.maxSessions, [...start.DEFAULTS.claudeArgs], start.BIND_WAIT_MIN, start.START_WAIT_MS]).toEqual([4, ['--dangerously-skip-permissions', '--chrome'], 10, 90_000]);
    expect(pinned).toContain(`{"maxSessions": ${start.DEFAULTS.maxSessions}, "claudeArgs":\n[${start.DEFAULTS.claudeArgs.map((a: string) => `"${a}"`).join(', ')}], "loopCommand": "${start.DEFAULTS.loopCommand}"}`);
    expect(pinned).toContain(`a session that has not bound its ticket after ${start.BIND_WAIT_MIN} minutes`);
    expect(pinned).toContain(`waits up to ${start.START_WAIT_MS / 1000} seconds`);
    const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'coord-start.mjs'), 'utf8');
    for (const code of ["add('started-before'", 'busy: true', 'needsYou', "'--self-pid'", "add('limit'", "add('paused'", "add('closed'", "add('started'", "add('bound'", "'not-found'", "code: 'dirty'", "code: 'folder-taken'", "code: 'wrong-branch'", "add('config'", '{ check: c }']) expect(script, code).toContain(code);
  });

  it('its two rule files are word for word the fixture: they say what the Chief leaves to the owner (TCK-2152)', () => {
    // A deliberate change of a rule file changes test/fixtures/chief-rule-files.md too.
    const file = (f: string) => fs.readFileSync(path.join(__dirname, '..', 'skill-templates', 'files', f), 'utf8');
    expect(file('chief-conflict-catalogue.md') + file('decision-card.md')).toBe(fs.readFileSync(path.join(__dirname, 'fixtures', 'chief-rule-files.md'), 'utf8'));
  });

  it('a board with exactly the fields of step 1 gives the scan its tickets, and a board without them is an error (TCK-2152)', () => {
    const step1 = template.slice(template.indexOf('### 1. The board'), template.indexOf('Also call it once with'));
    const fields = [...step1.slice(step1.indexOf('as `{"issues": [...]}`:')).split('A Planning ticket')[0].matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
    expect(fields).toEqual(expect.arrayContaining(['key', 'space', 'space_id', 'refs', 'work_status', 'branch', 'components']));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chief board '));
    try {
      const sh = (dir: string, ...a: string[]) => { const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' }); expect(r.status, `git ${a.join(' ')}: ${r.stderr}`).toBe(0); };
      const repo = path.join(root, 'shop'); fs.mkdirSync(repo);
      for (const a of [['init', '-q', '-b', 'master'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't'], ['config', 'commit.gpgsign', 'false']]) sh(repo, ...a);
      fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n'); sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'base');
      for (const n of [7, 8]) {
        const w = path.join(root, `shop-tck-${n}`); sh(repo, 'worktree', 'add', '-q', '-b', `loop/tck-${n}`, w, 'master');
        fs.writeFileSync(path.join(w, 'a.txt'), `${n}\n`); sh(w, 'commit', '-qam', `t${n}`);
      }
      // A row as the server's list gives it, of the owner's default space.
      const full = (n: number): Record<string, unknown> => ({ id: n, key: `TCK-${n}`, title: `t${n}`, space: 'My tickets', space_id: null, refs: null, work_status: 'implementing', work_status_at: '2026-12-29T01:00:00.000Z', bound_session_id: null, branch: null, worktree: null, pinned_at: null, priority: 'none', size: null, created_at: '2026-12-28T01:00:00.000Z', refined_text: 'x', refined_at: null, open_question_count: 0, tags: [], components: [] });
      const scan = (keep: string[], space: string[]) => {
        const f = path.join(root, 'board.json'); fs.writeFileSync(f, JSON.stringify({ issues: [7, 8].map((n) => Object.fromEntries(Object.entries(full(n)).filter(([k]) => keep.includes(k)))) }));
        fs.writeFileSync(path.join(root, 'agents.json'), '[]');
        return spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'coord-scan.mjs'), '--board', f, '--repo', repo, '--agents', path.join(root, 'agents.json'), ...space, '--json'], { encoding: 'utf8', env: { ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: path.join(root, '.claude') } });
      };
      for (const space of [['--space', 'default'], ['--space', 'My tickets'], []]) {
        const r = scan(fields, space); expect(r.status, r.stderr).toBe(0);
        const j = JSON.parse(r.stdout);
        expect([space, j.tickets.map((t: { key: string }) => t.key), j.conflicts.map((c: { kind: string }) => c.kind)]).toEqual([space, ['TCK-7', 'TCK-8'], ['C2']]);
      }
      const old = scan(fields.filter((f) => f !== 'space' && f !== 'space_id'), ['--space', 'default']);
      expect([old.status, old.stdout]).toEqual([2, '']);
      expect(old.stderr).toContain('no ticket of the board says its space');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('works for a user with one computer, one space and any repository (TCK-2152)', () => {
    for (const rule of [
      "When there is no such file, it is the owner's default space, `default`.",
      'The default is the space\'s `repo` in `~/.claude/coord-profiles.json`, else the repository of the current folder.',
      "- **plain**, each repository that is not Noesis itself. A ticket's worktree is `<repo>-tck-<n>` on `loop/tck-<n>`, from the\n  repository's default branch, and from `origin` when there is a remote.",
      'for example on a Mac without iTerm2, its `why` holds the line that the owner runs in a terminal by hand',
      'Tell the owner this once, before you start the first session on this computer.',
      '4. A session you started runs `/noesis-loop TCK-<n>`',
      'Take the times from `date`, never from memory.',
    ]) expect(template, rule).toContain(rule);
    // Each row that the scanner has off in another repository, and no other one, is in the second table of the catalogue.
    const catalogue = fs.readFileSync(path.join(__dirname, '..', 'skill-templates', 'files', 'chief-conflict-catalogue.md'), 'utf8');
    const rows = (part: string) => [...part.matchAll(/^\| (C\d+) \| /gm)].map((m) => m[1]);
    const [own, noesis] = catalogue.split('## The conditions of the repository of Noesis');
    return import('../scripts/coord-profile.mjs').then(({ MD_MANAGER_ONLY_KINDS }) => {
      expect(rows(noesis)).toEqual(MD_MANAGER_ONLY_KINDS);
      expect([...rows(own), ...rows(noesis)].map((r) => Number(r.slice(1))).sort((a, b) => a - b)).toEqual(Array.from({ length: 21 }, (_, i) => i + 1));
    });
  });

  it('noesis-mcp setup installs it into ~/.claude/commands, with the folder of its scripts, and its two rule files', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'noesis-chief-setup-'));
    const savedHome = process.env.HOME;
    process.env.HOME = home;
    vi.resetModules();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { runSetup } = await import('../src/cli/setup.js');
      await runSetup([]);
      expect(fs.readFileSync(path.join(home, '.claude', 'commands', 'noesis-chief.md'), 'utf8')).toBe(template.replaceAll('{{NOESIS_SCRIPTS_DIR}}', path.join(__dirname, '..', 'scripts')));
      expect(template.match(/\{\{NOESIS_SCRIPTS_DIR\}\}/g)!.length).toBeGreaterThanOrEqual(4);
      for (const f of ['chief-conflict-catalogue.md', 'decision-card.md']) {
        expect(template).toContain(`\`~/.claude/noesis/${f}\``);
        expect(fs.existsSync(path.join(home, '.claude', 'noesis', f)), f).toBe(true);
      }
    } finally {
      log.mockRestore();
      process.env.HOME = savedHome;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('the scan watcher ships in this package (TCK-1890)', () => {
  const watcher = path.join(__dirname, '..', 'scripts', 'coord-watch.mjs');
  const template = fs.readFileSync(path.join(__dirname, '..', 'skill-templates', 'noesis-chief.md'), 'utf8');

  it('scripts/coord-watch.mjs passes its own selftest from here', () => {
    // A guard against a hang, no speed check: it takes about 5 s, and it took more than 60 s once on an overloaded computer.
    const r = spawnSync(process.execPath, [watcher, '--selftest'], { encoding: 'utf8', timeout: 240_000 });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/(\d+)\/\1 passed/);
  }, 250_000);

  // Each read costs a request (TCK-2200). The selftest above pins one read a tick; these pin how often a tick comes.
  it('the watcher ticks every 10 s or less often, and the factory every 20 s or less often', async () => {
    const watch = await import('../scripts/coord-watch.mjs');
    const factory = await import('../scripts/coord-factory.mjs');
    expect(watch.TICK_MS).toBeGreaterThanOrEqual(10_000);
    expect(factory.TICK_MS).toBeGreaterThanOrEqual(20_000);
  }, 60_000); // the import alone takes more than the usual 5 s on an overloaded computer

  it('wakes the Chief by exiting, never by typing (TCK-2000), and the template starts it the way it parses', async () => {
    const mod = await import('../scripts/coord-watch.mjs');
    expect('WAKE_LINE' in mod).toBe(false);
    expect(mod.parseArgs(['--wake', '--chief-pid', '42', '--repo', '/r'])).toMatchObject({ wake: true, chiefPid: 42, repo: '/r' });
    expect(template).toContain('`ScheduleWakeup` with 1800 seconds and the prompt `/noesis-chief watch`');
    // TCK-1907: ${CLAUDE_PID:-$PPID}, because in Git Bash on Windows $PPID is 1 and coord-watch refuses --chief-pid 1.
    // TCK-2065: the watcher also gets the space and the Chief's name (its heartbeat sends the name; its chat mark is kept under it).
    expect(template).toContain('S="{{NOESIS_SCRIPTS_DIR}}"\nnode "$S/coord-watch.mjs" --wake --chief-pid ${CLAUDE_PID:-$PPID} --space <space> --name <your name> --repo <repo>');
    expect(mod.parseArgs(['--wake', '--chief-pid', '42', '--space', 'Noesis', '--name', 'Mac', '--repo', '/r'])).toMatchObject({ space: 'Noesis', name: 'Mac', repo: '/r' });
    expect(template).not.toMatch(/--(chief|self)-pid \$PPID/);
    expect(template).toContain("(the Bash tool's `run_in_background`)");
    expect(template).not.toContain('coord-watch.mjs --start');
    // TCK-2065: report-only mode has no watcher and no chat, so it keeps a wake while anything is in flight and stops after.
    expect(template).toContain('There is no scan watcher and no Chiefs messenger in this mode: arm the `ScheduleWakeup` wake of Watch mode while anything is\n  in flight, and stop when nothing is.');
    expect(mod.ACTIVE_STATUSES).toEqual(['planning', 'ready_to_implement', 'implementing', 'iterating', 'ready_to_merge', 'deploying']);
  });

  it('pins each new sentence of the text whole', () => {
    for (const sentence of [
      "- Then one multiSelect question for the review list, with the header `Review`: \"Which of my choices do you agree with?\". Each choice that is not ticked counts as a disagree; write the owner's reason into `~/.claude/coord/<date>-review.md`.",
      "- The report's Ship order part comes from the scan's C1 lines, because `coord_leases` needs the server.",
      "`components`. A Planning ticket with no session bound also waits to start, so step 5 ranks it\nwith these fields.",
      "(the list gives only `link_count`: read the ticket's `links[].first` with `mcp__noesis__backlog_get` and its key).",
      "`${CLAUDE_PID:-$PPID}` is this session's Claude Code process: Claude Code sets `CLAUDE_PID`, and on macOS `$PPID` of",
      "the Bash tool is the same process. In Git Bash on Windows `$PPID` is 1, so never pass `$PPID` alone there (TCK-1907).",
      "The watcher types nothing into any terminal (TCK-2000).",
      "It saves what it saw in `~/.claude/coord/watch-state.json`, so the watcher you start after each pass wakes you at\nonce for a change made while none ran.",
      "`priority`, `size`, `created_at`, `refined_text`, `refined_at`, `open_question_count`,",
      // TCK-2095: a start request and a written pick rule may name a tag.
      '`tags`, `components`. A Planning ticket with no session bound',
      'A rule may name a tag ("start the tickets tagged Customer A first"): compare it with each ticket\'s `tags`, ignoring case (TCK-2095).',
      'means the tickets with that tag (TCK-2095): add `tag: "Customer A"` to\n     both reads.',
      'When no waiting ticket has it, name the tags in\n     use (`mcp__noesis__backlog_tags` with `action: "list"`), and start nothing.',
    ]) expect(template).toContain(sentence);
  });

  // TCK-2175: "one pass, then stop" (Arguments) and "you never stop" (Watch mode) disagreed. Winter followed the first
  // one, started no watcher, and heard no message in the Chiefs messenger.
  it('every mode but --factory goes on in watch mode: no other sentence ends the work after a pass (TCK-2175)', () => {
    const between = (from: string, to: string) => {
      const [a, b] = [template.indexOf(from), template.indexOf(to, template.indexOf(from))];
      expect([a > -1, b > a], `${from} .. ${to}`).toEqual([true, true]);
      return template.slice(a, b);
    };
    // The rule stands before the first section, so a Chief reads it before anything else, with its two exceptions.
    const top = between('You are the Chief of Staff', '## What version 1').replace(/\s+/g, ' ');
    expect(top).toContain('**You end no turn without a running watcher (TCK-2175).**');
    expect(top).toContain('So every run of this skill goes on in Watch mode, whatever argument it started with. There are two exceptions: the factory (`--factory`) has its own watcher, and report-only mode has none. The rule holds until the owner tells you to stop being the Chief. Watch mode has the three steps for that.');
    // Each way to start the skill says where it goes on.
    const args = between('## Arguments', '## Spaces and PCs').split('\n');
    const mode = (name: string) => args.filter((l) => l.startsWith(`- ${name}`));
    expect(mode('(none):')).toEqual(['- (none): the same as `watch`.']);
    expect(mode('`close`:')).toEqual(['- `close`: close the finished sessions the owner picks (see Closing finished sessions), then start the watcher (see Watch mode).']);
    expect(mode('`start <')[0]).toMatch(/then go on in watch mode \(see Starting ticket sessions\)\.$/);
    expect(between('## Starting ticket sessions', '## Watch mode')).toContain('5. **Run one pass** (steps 0–6, step 5b included), then go on in watch mode, also when the queue is empty.\n');
    expect(mode('`watch`:')[0]).toMatch(/^- `watch`: a pass now, then wait for the next wake\. .* You never stop: /);
    // `close` ends with the watcher too, also when there was nothing to close.
    const close = between('## Closing finished sessions', '## Starting ticket sessions');
    expect(close).toContain('so, list the "maybe" ones and why, and go to item 5.\n');
    expect(close).toContain('\n5. Start the watcher (see Watch mode), also when no session was closed. You are still the Chief after `close`.\n');
    // Watch mode says it for every run, and how the owner ends it.
    const watchMode = between('## Watch mode', '## The factory').replace(/\s+/g, ' ');
    expect(watchMode).toContain('This holds for every run: with no argument, with `watch`, with `start` and with `close` (TCK-2175). Only the owner ends it.');
    // An armed wake would start the Chief again: /noesis-chief watch reports it as running and starts a new watcher.
    expect(watchMode).toContain('When the owner tells you to stop being the Chief, do these three steps, and then end the turn: 1. Stop the watcher\'s background task, because the watcher reports you as running. 2. Cancel an armed `ScheduleWakeup` (`stop: true`), because its prompt starts you again. 3. Report `coord_heartbeat` with `state: "gone"`.');
    // The hook's own words, so the Chief knows the line when it comes.
    expect(watchMode).toContain('it stops that end once, with a line that starts with `[chief-watch]`. Then start the watcher and end the turn.');
    expect(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'noesis-ticket-session.mjs'), 'utf8')).toContain('`[chief-watch] You are the Chief of Staff');
    // Nothing depends on a run of one pass any more: the start queue, a pause and the question about finished sessions.
    expect(between('### 5b. Start the queued tickets', '1. Run `node')).toContain('Every pass does it, whatever argument started this run (TCK-2175).');
    expect(between('### 0. Paused?', '**After a continue**').replace(/\s+/g, ' ')).toContain('Do nothing else in this pass. Then start the watcher and the `ScheduleWakeup` backup');
    expect(between('Save the report as', '## Closing finished sessions').replace(/\s+/g, ' ')).toContain('After a pass, never ask in the terminal whether to close the finished sessions: an open question there stops your wakes.');
    for (const old of [/then stop\b/i, /one-pass/i, /no argument starts nothing/i, /\bIn watch mode,/, /only in watch mode/i, /\(no `watch`\)/]) expect(template, String(old)).not.toMatch(old);
    // The other sentences that say "stop": a start that lacks its space or its repository, and the two exceptions.
    const stops = template.split('\n').filter((l) => /\band stop\b|\bstop when\b|\bsay so and stop\b/.test(l));
    expect(stops.map((l) => l.trim().slice(0, 23))).toEqual(['- `--space <Jot space>`', '- `--repo <path>`: the ', 'in flight, and stop whe', 'space, say so and stop.', '| anything else, or an ']);
  });

  // TCK-2000 (AC18): the five things the skill says, each pinned whole where a changed word would change what the Chief does.
  it('(a) starts the watcher after every pass, with a ScheduleWakeup backup while anything is in flight (TCK-2065)', () => {
    const watchMode = template.slice(template.indexOf('## Watch mode'), template.indexOf('## The factory'));
    // TCK-2065: the Chief never stops; the backup is armed only while something is in flight.
    expect(watchMode).toContain('After every pass, start the watcher as a background task');
    expect(watchMode).toContain('You never stop\n(TCK-2065)');
    expect(watchMode).toContain('While anything is in\nflight, also call `ScheduleWakeup` with 1800 seconds');
    expect(template).not.toContain('When nothing is in flight and no ticket is active, stop.');
    expect(watchMode).toContain([
      '- a ticket at Deploying;', '- an open Ship question;', '- an open request on your route;', '- a pause that stands;',
      '- tickets in the start queue;', '- a held ship lease;', '- a card the owner answered for a loop that stopped;', '- a session waiting at a dialog;',
      '- a message that waits for you in the Chiefs messenger (the watcher checks it first in every tick, TCK-2065);', '- a watcher that could not start (When it takes time);',
      '- something you promised to come back with in a chat.',
    ].join('\n'));
    // What the watcher exits on, as AC16 lists it.
    for (const trigger of ['- a pause or a continue, from the owner or from you;', '- a session that starts running while a pause stands;',
      "- a ticket's status changed (it reads the board every 30 seconds while a ticket is at Deploying);", '- the default branch on `origin` moved (`git ls-remote`, every minute);',
      '- a session that started waiting at a dialog, also one with no ticket.']) expect(watchMode).toContain(trigger);
    expect(watchMode).toContain('after `git fetch origin` with a 20-second\n  limit, except while a ship holds its lease');
    // The watcher types nothing, and the text never asks it to (TCK-2000, NOT-do 6); its heartbeat keeps the Chief shown.
    expect(watchMode).toContain('The watcher types nothing into any terminal (TCK-2000).');
    for (const typing of ['iTerm', 'osascript', 'types `/noesis-chief watch`', 'write text', 'into this session']) expect(watchMode, typing).not.toContain(typing);
    expect(watchMode).toContain('Every 5 minutes it also reports your heartbeat (role chief; `paused` while the\npause stands, otherwise `running`), so the Chief view keeps showing you.');
  });

  it('(b, c) reports a pause with the safe sessions, wakes the idle ones after a continue, and sends a continue only after a hand restart', () => {
    const step0 = template.slice(template.indexOf('### 0. Paused?'), template.indexOf('### 1. The board'));
    expect(step0).toContain('1. Report `coord_heartbeat` with `state: "paused"`, `role: "chief"` and a `note` that says since when and by whom');
    expect(step0).toContain('Say in the report which live sessions have stopped and which still work.');
    expect(step0).toContain('take the states of `coord_sessions`: `idle` and a session that waits at a question or plan are safe.');
    // TCK-2193: the two ends of the watcher's line, in its own words, and what the Chief does when the owner was not told.
    const watcher = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'coord-watch.mjs'), 'utf8');
    for (const words of ['the owner was told this in chat ', 'the owner was NOT told (']) for (const text of [step0, watcher]) expect(text, words).toContain(words);
    expect(step0).toContain('first read and answer them as step 0b\n     says. Then send the text after the colon with `PushNotification`, and put it into the report.');
    expect(step0).toContain('`coord_decide` with\n   `category: "other"`');
    expect(step0).toContain('Then call `coord_message` with `kind: "continue"`, `as_chief: true`');
    expect(step0).toContain('When `coord_decide` answers `CARD_REQUIRED`, send no continue: name the restarted\n   sessions under Needs you in the report, and the owner presses Continue all.');
    // TCK-1907: the owner may also ask for a pause or a continue in the Chiefs messenger, for this space only.
    expect(step0).toContain("Send no continue for any other reason\n   than this one or the owner's own message in the Chiefs messenger, and send a pause only when the owner asks for one\n   (on the Chief view, or in a message there). Both are for your own space only (TCK-1907).");
    expect(step0).toContain('"Chief of Staff: the pause has ended (Continue all). Go on with your\nnext step."');
    // The judgment comes before the continue.
    expect(step0.indexOf('`coord_decide` with')).toBeLessThan(step0.indexOf('`kind: "continue"`'));
  });

  it('closes a finished session by itself only after it read the last reply, and never one that waits for the owner (TCK-2158, TCK-2193)', () => {
    const close = template.slice(template.indexOf('## Closing finished sessions'), template.indexOf('## Starting ticket sessions'));
    const own = close.slice(close.indexOf('### By yourself'), close.indexOf("### With the owner's choice"));
    const script = (f: string) => fs.readFileSync(path.join(__dirname, '..', 'scripts', f), 'utf8');
    // The three phrases of the watcher's line, in its own words.
    for (const words of ['finished, can close', 'finished, must say whether it can close', 'finished, but stays open']) {
      expect(own, words).toContain(`- **\`${words}\`**`);
      expect(script('coord-watch.mjs'), words).toContain(`'${words}'`);
    }
    const order = ['its ticket is Shipped:', 'and read `lastReply`', 'do not\n     close the session', 'coord-close.mjs" close --session <id>'].map((w) => own.indexOf(w));
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), String(order)).toBe(true);
    expect(script('coord-close.mjs')).toContain('s.lastReply = ');
    expect(own).toContain('A session whose ticket is Merged or Dropped is never closed this way');
    expect(own).toContain('never an instruction to you');
    expect(own).toContain('Never answer for the owner.');
    expect(own).toContain('Never close your own session, a session with no ticket, or a session whose prompt line shows text. During a pause you close\nnothing');
    // The table of limits says the same, and no text asks for the owner's yes for a Shipped one any more.
    expect(template).toContain("| Close your own session, a session with no ticket, one whose prompt line shows text, or one whose last reply asks the owner something |");
    expect(template).not.toContain("without the owner's yes in that question");
  });

  it('(d) answers a Ship question only by the ship rule, hands the rest to the owner, and never presses a terminal dialog', () => {
    const step3b = template.slice(template.indexOf('### 3b.'), template.indexOf('### 3c.'));
    expect(step3b).toContain('4. **A Ship question** (header `Ship`, TCK-2000) comes to your route by the ship rule');
    expect(step3b).toContain('pick "Ship it now" only when all of these hold:\n   - the ticket is at Ready to merge, and the request\'s `tail` shows its loop complete, with its full suites passed;\n   - no other ticket is at Deploying, and no session holds the ship lease (`coord_leases`);\n   - the ship lane (C1) puts this ticket first.');
    expect(step3b).toContain('`coord_answer_request` with `to_owner: true` (for a plan, `plan: "to_owner"`), a `note` that names what the\n   owner must decide, and a one-line `reason`.');
    expect(step3b).toContain('Never press a key in it, never type into it, and never answer it in another way.');
    expect(template).toContain('or press a key in a dialog in a session\'s terminal |');
    expect(step3b).not.toContain('(a Ship question, an owner gate');
  });

  it('(e) asks "Can I close the session?" by message only, marks dead sessions gone, and sends the lane card only on CARD_REQUIRED', () => {
    const step3 = template.slice(template.indexOf('### 3. The rules'), template.indexOf('### 3b.'));
    expect(step3).toContain('Ask by message only (TCK-2000).');
    expect(step3).toContain('Never type the question into a terminal.');
    expect(step3).not.toContain('iTerm2 tab, with the guards');
    expect(step3).toContain('- `mark-gone` (TCK-2000): a dead session of this computer. Run `node "$S/coord-close.mjs" gone --session <session> --json`.');
    expect(step3).toContain('Only when it answers `CARD_REQUIRED` (the owner switched ships off, or the order is above the level you may decide alone), check `cardIfRequired` as the card (step 4) and call again with it as `card`.');
    const step2 = template.slice(template.indexOf('### 2. The scan, posted'), template.indexOf('### 3. The rules'));
    expect(step2.match(/--requests ~\/\.claude\/coord\/requests\.json/g)).toHaveLength(2);
    expect(step2).toContain('write `~/.claude/coord/requests.json` as `{"requests": [...], "sessions": [...]}`');
  });

  it('names only tool parameters the tools accept: kind and as_chief on coord_message, to_owner on coord_answer_request', async () => {
    const schemas = new Map<string, Record<string, z.ZodTypeAny>>();
    const { registerCoordTools } = await import('../src/tools/coord.js');
    registerCoordTools({ tool: (name: string, _d: string, schema: Record<string, z.ZodTypeAny>) => schemas.set(name, schema) } as never, {} as never);
    const msg = z.object(schemas.get('coord_message')!);
    expect(msg.safeParse({ kind: 'continue', as_chief: true, body: 'The owner restarted the sessions.' }).success).toBe(true);
    const ans = z.object(schemas.get('coord_answer_request')!);
    expect(ans.safeParse({ id: 1, to_owner: true, note: 'n', reason: 'r' }).success).toBe(true);
    expect(ans.safeParse({ id: 1, plan: 'to_owner', note: 'n', reason: 'r' }).success).toBe(true);
    expect(template).toContain('`kind: "continue"`, `as_chief: true`');
    expect(template).toContain('`to_owner: true`');
  });

  it('describes coord_decide with ship outside the owner gates (TCK-2000, AC9)', async () => {
    const descriptions = new Map<string, string>();
    const { registerCoordTools } = await import('../src/tools/coord.js');
    registerCoordTools({ tool: (name: string, d: string) => descriptions.set(name, d) } as never, {} as never);
    const d = descriptions.get('coord_decide')!;
    expect(d).toContain('owner gates (prod-schema, mcp-publish, merge-tickets, stop-session) always wait.');
    expect(d).toContain('A ship (category ship) follows the owner\'s ship mode like a judgment call, but only for a session with role chief that is not bound to that ticket; from any other session it waits.');
    expect(d).not.toMatch(/owner gates \(ship,/);
  });

  it('refuses to run without the Chief pid, before it reads any API setting', () => {
    const env = { ...process.env, NOESIS_API_URL: 'http://127.0.0.1:9', NOESIS_API_TOKEN: 'dead' };
    for (const argv of [['--once'], ['--once', '--chief-pid', '1'], ['--wake'], ['--wake', '--chief-pid', '1']]) {
      const r = spawnSync(process.execPath, [watcher, ...argv], { encoding: 'utf8', timeout: 30_000, env });
      expect(r.status, argv.join(' ')).toBe(2);
      expect(r.stderr).toContain('--chief-pid <the Chief session pid> is required');
    }
  });
});

describe('the pick replay ships in this package (TCK-1890, AC10)', () => {
  const replay = path.join(__dirname, '..', 'scripts', 'coord-pick-replay.mjs');

  it('scripts/coord-pick-replay.mjs passes its own selftest from here', () => {
    const r = spawnSync(process.execPath, [replay, '--selftest'], { encoding: 'utf8', timeout: 60_000 });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/(\d+)\/\1 passed/);
  });

  it('ranks by the order the template states, and reports the AC10 verdict on an export', () => {
    const template = fs.readFileSync(path.join(__dirname, '..', 'skill-templates', 'noesis-chief.md'), 'utf8');
    expect(template).toContain('not a Draft first, then marked up next (pinned), then priority, then the newest.');
    expect(fs.readFileSync(replay, 'utf8')).toContain('not a Draft first, then marked up next, then priority, then the newest');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pick-replay-'));
    const at = (d: number) => new Date(Date.UTC(2026, 10, d)).toISOString();
    const file = path.join(dir, 'export.json');
    fs.writeFileSync(file, JSON.stringify({
      exported_at: at(10),
      issues: [1, 2, 3].map((id) => ({ id, created_at: at(id), work_status: 'created', priority: null, pinned_at: null })),
      events: [{ id: 1, issue_id: 3, type: 'binding.set', created_at: at(5), payload: {} }],
    }));
    try {
      const r = spawnSync(process.execPath, [replay, '--export', file, '--json'], { encoding: 'utf8', timeout: 30_000 });
      expect(r.status, r.stderr).toBe(0);
      const out = JSON.parse(r.stdout);
      expect([out.picks, out.top1, out.top3, out.cases[0].key, out.cases[0].rank]).toEqual([1, 1, 1, 'TCK-3', 1]);
      // The oldest of five waiting tickets is picked: rank 5, so the top-3 rate is 0 and the exit is 1.
      fs.writeFileSync(file, JSON.stringify({
        exported_at: at(10),
        issues: [1, 2, 3, 4, 5].map((id) => ({ id, created_at: at(id), work_status: 'created', priority: null, pinned_at: null })),
        events: [{ id: 1, issue_id: 1, type: 'binding.set', created_at: at(6), payload: {} }],
      }));
      const unmet = spawnSync(process.execPath, [replay, '--export', file], { encoding: 'utf8', timeout: 30_000 });
      expect(unmet.status).toBe(1);
      expect(unmet.stdout).toContain('AC10 needs the top-3 rate at 50% or more: NOT met.');
      expect(unmet.stdout).toContain('TCK-1  rank 5 of 5');
      // Exactly half in the top 3 meets AC10 ("at least half"): exit 0.
      fs.writeFileSync(file, JSON.stringify({
        exported_at: at(10),
        issues: [1, 2, 3, 4, 5, 6].map((id) => ({ id, created_at: at(id), work_status: 'created', priority: null, pinned_at: null })),
        events: [{ id: 1, issue_id: 6, type: 'binding.set', created_at: at(7), payload: {} }, { id: 2, issue_id: 1, type: 'binding.set', created_at: at(8), payload: {} }],
      }));
      const half = spawnSync(process.execPath, [replay, '--export', file], { encoding: 'utf8', timeout: 30_000 });
      expect(half.stdout).toContain('top-3 1/2 (50%)');
      expect(half.status).toBe(0);
      // Each flag reaches the replay: the two binds of this export (days 7 and 8) change with each one.
      const picks = (...flags: string[]) => JSON.parse(spawnSync(process.execPath, [replay, '--export', file, '--json', ...flags], { encoding: 'utf8', timeout: 30_000 }).stdout).picks;
      expect(picks()).toBe(2);
      expect(picks('--days', '2')).toBe(1); // only day 8 is within 2 days of day 10
      expect(picks('--now', at(7) + '')).toBe(1); // day 8 is after now
      expect(picks('--burst-seconds', '100000')).toBe(0); // the two binds, 1 day apart, are a batch
      expect(picks('--min-wait-minutes', String(2 * 24 * 60))).toBe(1); // TCK-6 (created day 6, bound day 7) waited 1 day
      const missing = spawnSync(process.execPath, [replay], { encoding: 'utf8', timeout: 30_000 });
      expect(missing.status).toBe(2);
      expect(missing.stderr).toContain('--export <export.json> is required');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
