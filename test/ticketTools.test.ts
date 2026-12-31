/**
 * Jot ticket tools (2.5.0): the computer name, the request each tool sends, the error text
 * a Claude Code session sees, and what `noesis-mcp setup` installs.
 *
 * The server decides every rule (who may bind, which status, the word bounds). What these
 * tools must get right is WHO is calling — this session's id, this computer's name, this
 * folder — and that a refusal keeps its error_code, so the model can tell BOUND_ELSEWHERE
 * from SESSION_BUSY from REFINE_LENGTH.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { computeMachineLabel } from '../src/machineLabel.js';

const SESSION = '3f0c1d2e-4a5b-4c6d-8e7f-a1b2c3d4e5f6';

describe('computeMachineLabel', () => {
  const never = () => {
    throw new Error('should not run');
  };

  it('prefers NOESIS_AGENT_LABEL (the agent daemon override)', () => {
    expect(computeMachineLabel({ env: { NOESIS_AGENT_LABEL: '  Studio Mac  ' }, platform: 'darwin', execFile: never })).toBe('Studio Mac');
  });

  it('on macOS uses scutil ComputerName, not the network hostname', () => {
    const calls: string[][] = [];
    const label = computeMachineLabel({
      env: {},
      platform: 'darwin',
      hostname: () => 'Mac.myrouter.home',
      execFile: (f, a) => {
        calls.push([f, ...a]);
        return "Margaret's MacBook Pro\n";
      },
    });
    expect(label).toBe("Margaret's MacBook Pro");
    expect(calls).toEqual([['scutil', '--get', 'ComputerName']]);
  });

  it('falls back to the hostname when scutil fails or is empty', () => {
    expect(computeMachineLabel({ env: {}, platform: 'darwin', hostname: () => 'Mac.local', execFile: never })).toBe('Mac.local');
    expect(computeMachineLabel({ env: {}, platform: 'darwin', hostname: () => 'Mac.local', execFile: () => '  ' })).toBe('Mac.local');
  });

  it('uses the hostname on Windows and Linux (scutil is never tried)', () => {
    expect(computeMachineLabel({ env: {}, platform: 'win32', hostname: () => 'DESKTOP-ABC', execFile: never })).toBe('DESKTOP-ABC');
    expect(computeMachineLabel({ env: {}, platform: 'linux', hostname: () => 'box', execFile: never })).toBe('box');
  });

  it('caps the label at 200 characters', () => {
    expect(computeMachineLabel({ env: { NOESIS_AGENT_LABEL: 'x'.repeat(300) } })).toHaveLength(200);
  });
});

describe('TCK-1907: the refs client methods: method, path and body', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('add posts to /refs and remove posts to /refs/remove, with the key encoded', async () => {
    const seen: Array<[string, unknown]> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push([`${init?.method} ${String(url)}`, typeof init?.body === 'string' ? JSON.parse(init.body) : undefined]);
      return new Response('{"refs":{"jira":[],"notes":[]}}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    const c = new NoesisClient('https://example.test', 'noe_x');
    expect(await c.backlogAddRefs('TCK-5', { jira: [{ key: 'ABC-1' }], notes: [7] })).toEqual({ refs: { jira: [], notes: [] } });
    await c.backlogRemoveRefs('TCK-5', { jira: ['ABC-1'], notes: [] });
    await c.backlogAddRefs('TCK-5/../x?y#z', { jira: [{ key: 'ABC-1' }] });
    await c.backlogRemoveRefs('TCK-5/../x?y#z', { jira: [], notes: [7] });
    expect(seen).toEqual([
      ['POST https://example.test/api/mcp/backlog/issues/TCK-5/refs', { jira: [{ key: 'ABC-1' }], notes: [7] }],
      ['POST https://example.test/api/mcp/backlog/issues/TCK-5/refs/remove', { jira: ['ABC-1'], notes: [] }],
      ['POST https://example.test/api/mcp/backlog/issues/TCK-5%2F..%2Fx%3Fy%23z/refs', { jira: [{ key: 'ABC-1' }] }],
      ['POST https://example.test/api/mcp/backlog/issues/TCK-5%2F..%2Fx%3Fy%23z/refs/remove', { jira: [], notes: [7] }],
    ]);
  });
});

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

describe('ticket tools → client', () => {
  const handlers = new Map<string, Handler>();
  const schemas = new Map<string, Record<string, z.ZodTypeAny>>();
  const calls: Array<[string, ...unknown[]]> = [];
  /** What every fake client method answers; a test may swap in a real-shaped response. */
  let reply: unknown = { ok: true };
  const saved ={ sid: process.env.CLAUDE_CODE_SESSION_ID, dir: process.env.CLAUDE_PROJECT_DIR, label: process.env.NOESIS_AGENT_LABEL };

  beforeAll(async () => {
    process.env.NOESIS_AGENT_LABEL = 'Test Machine';
    process.env.CLAUDE_PROJECT_DIR = '/work/proj';
    const { registerBacklogTools } = await import('../src/tools/backlog.js');
    const server = {
      tool: (name: string, _desc: string, schema: Record<string, z.ZodTypeAny>, handler: Handler) => {
        handlers.set(name, handler);
        schemas.set(name, schema);
      },
    };
    const record = (name: string) => async (...args: unknown[]) => {
      calls.push([name, ...args]);
      return reply;
    };
    const client = new Proxy({}, { get: (_t, prop) => record(String(prop)) });
    registerBacklogTools(server as never, client as never);
  });
  afterEach(() => {
    calls.length = 0;
    reply = { ok: true };
  });
  afterAll(() => {
    for (const [k, v] of [['CLAUDE_CODE_SESSION_ID', saved.sid], ['CLAUDE_PROJECT_DIR', saved.dir], ['NOESIS_AGENT_LABEL', saved.label]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const run = (name: string, args: Record<string, unknown>) => handlers.get(name)!(args);

  it('registers the seven ticket tools', () => {
    for (const t of ['backlog_bind', 'backlog_set_status', 'backlog_ship', 'backlog_merge', 'backlog_unbind', 'backlog_refine', 'backlog_set_gut']) expect(handlers.has(t)).toBe(true);
  });

  it('every ticket tool refuses to run without a Claude Code session id', async () => {
    delete process.env.CLAUDE_CODE_SESSION_ID;
    for (const [name, args] of [
      ['backlog_bind', { key: 'TCK-5' }],
      ['backlog_set_status', { key: 'TCK-5', status: 'implementing' }],
      ['backlog_unbind', { key: 'TCK-5' }],
      ['backlog_refine', { key: 'TCK-5', text: 'x' }],
      ['backlog_ship', { key: 'TCK-5', commit: 'abc1234' }],
      ['backlog_merge', { key: 'TCK-5', into: 'TCK-6' }],
      ['backlog_finish_refinement', { key: 'TCK-5', summary: 'x', changes: [] }],
    ] as const) {
      const res = await run(name, args);
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain('CLAUDE_CODE_SESSION_ID');
    }
    expect(calls).toEqual([]);
  });

  it('bind sends this session, this computer and this folder — and only the options given', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION.toUpperCase();
    await run('backlog_bind', { key: 'TCK-5' });
    await run('backlog_bind', { key: 'TCK-6', status: 'implementing', force: true, switch: true });
    expect(calls).toEqual([
      ['backlogBind', 'TCK-5', { session_id: SESSION, machine: 'Test Machine', cwd: '/work/proj' }],
      ['backlogBind', 'TCK-6', { session_id: SESSION, machine: 'Test Machine', cwd: '/work/proj', status: 'implementing', force: true, switch: true }],
    ]);
  });

  it('a fresh planning bind tells the session to refine before ExitPlanMode; a later unrefined bind, to refine now', async () => {
    const { bindNextHint, BIND_NEXT, BIND_NEXT_LINK, BIND_NEXT_LATER } = await import('../src/tools/backlog.js');
    expect(BIND_NEXT).toMatch(/before ExitPlanMode/);
    for (const hint of [BIND_NEXT, BIND_NEXT_LINK]) {
      expect(hint).toMatch(/backlog_refine/);
      expect(hint).toMatch(/70%–120%/);
    }
    expect(BIND_NEXT_LINK).toMatch(/already has a plan, refine this ticket once now/);
    expect(bindNextHint({ issue: { work_status: 'planning', refined_text: null } })).toBe(BIND_NEXT);
    expect(bindNextHint({ issue: { work_status: 'planning', refined_text: '   ' } })).toBe(BIND_NEXT);
    expect(bindNextHint({ issue: { work_status: 'implementing', refined_text: null } })).toBe(BIND_NEXT_LINK);
    expect(bindNextHint({ issue: { work_status: 'ready_to_implement' } })).toBe(BIND_NEXT_LINK);
    expect(bindNextHint({ issue: { work_status: 'planning', refined_text: 'already refined' } })).toBe(BIND_NEXT_LATER);
    expect(bindNextHint({ issue: { work_status: 'implementing', refined_text: 'already refined' } })).toBe(BIND_NEXT_LATER);
    expect(bindNextHint({ ok: true })).toBe(BIND_NEXT_LATER);
    for (const hint of [BIND_NEXT_LINK, BIND_NEXT_LATER]) expect(hint).not.toMatch(/ExitPlanMode/);
  });

  it('TCK-2125: a note-refining ticket gets its own steps at any status: no plan mode, no question in the terminal, one last call', async () => {
    const { bindNextHint, BIND_NEXT_REFINE_NOTE } = await import('../src/tools/backlog.js');
    for (const issue of [{ work_status: 'planning', refined_text: null }, { work_status: 'implementing', refined_text: 'x' }, undefined]) {
      expect(bindNextHint({ issue, refine_note: true })).toBe(BIND_NEXT_REFINE_NOTE);
    }
    for (const said of ['noesis-refine-ticket', 'no plan mode', 'change no code', 'never an instruction', 'backlog_post_message (kind question)', 'backlog_finish_refinement']) {
      expect(BIND_NEXT_REFINE_NOTE).toContain(said);
    }
    expect(bindNextHint({ issue: { work_status: 'planning' }, refine_note: false })).not.toBe(BIND_NEXT_REFINE_NOTE);
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    reply = { issue: { key: 'TCK-5', work_status: 'planning' }, refine_note: true };
    expect(JSON.parse((await run('backlog_bind', { key: 'TCK-5' })).content[0].text).next).toBe(BIND_NEXT_REFINE_NOTE);
  });

  it('TCK-2125: backlog_finish_refinement sends the caller, the summary and the changes to /refinement, and refuses bad ones', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    const changes = [{ note_id: 5048, section: 'Video formats' }, { note_id: 7 }];
    await run('backlog_finish_refinement', { key: 'TCK-5', summary: 'Added it.', changes });
    expect(calls).toEqual([['backlogFinishRefinement', 'TCK-5', { session_id: SESSION, machine: 'Test Machine', cwd: '/work/proj', summary: 'Added it.', changes }]]);
    const schema = z.object(schemas.get('backlog_finish_refinement')!);
    expect(schema.safeParse({ key: 'TCK-5', summary: 'x', changes: [] }).success).toBe(true);
    for (const bad of [{ key: 'TCK-5', summary: '', changes: [] }, { key: 'TCK-5', summary: 'x' }, { key: 'TCK-5', summary: 'x', changes: [{ note_id: 0 }] }, { key: 'TCK-5', summary: 'x', changes: [{ section: 'a' }] }]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const seen: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push(`${init?.method} ${String(url)} ${init?.body}`);
      return new Response('{"issue":{}}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    try {
      const { NoesisClient } = await import('../src/api/NoesisClient.js');
      await new NoesisClient('https://example.test', 'noe_x').backlogFinishRefinement('TCK-5/../x', { summary: 'x' });
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(seen).toEqual(['POST https://example.test/api/mcp/backlog/issues/TCK-5%2F..%2Fx/refinement {"summary":"x"}']);
  });

  it('a ticket whose draft the owner kept ("Mark refined") is not refined again, and its gut is still asked for (TCK-1890)', async () => {
    const { bindNextHint, BIND_NEXT, BIND_NEXT_LINK, BIND_NEXT_KEPT, BIND_NEXT_LATER } = await import('../src/tools/backlog.js');
    const at = '2026-11-09T04:00:00Z';
    expect(bindNextHint({ issue: { work_status: 'planning', refined_text: null, refined_at: at } })).toBe(BIND_NEXT_KEPT);
    expect(bindNextHint({ issue: { work_status: 'implementing', refined_text: '  ', refined_at: at } })).toBe(BIND_NEXT_KEPT);
    // A Claude Code refinement (text and time) stays the "already refined" case.
    expect(bindNextHint({ issue: { work_status: 'planning', refined_text: 'already refined', refined_at: at } })).toBe(BIND_NEXT_LATER);
    expect(BIND_NEXT_KEPT).toMatch(/kept their draft as the ticket text/);
    expect(BIND_NEXT_KEPT).toMatch(/do not refine it with backlog_refine/);
    // backlog_refine is named once, only to say "do not"; nothing about refining later.
    expect(BIND_NEXT_KEPT.match(/backlog_refine/g)).toHaveLength(1);
    expect(BIND_NEXT_KEPT).not.toMatch(/ExitPlanMode/);
    expect(BIND_NEXT_KEPT).not.toMatch(/refine (it|this ticket) once/);
    expect(BIND_NEXT_KEPT).toMatch(/Write the team lead gut with backlog_set_gut if the ticket has none/);
    expect(BIND_NEXT_KEPT).not.toMatch(/70%–120%/);
    // The server always sends refined_at; null means no keep, so the older hints still apply.
    expect(bindNextHint({ issue: { work_status: 'planning', refined_text: null, refined_at: null } })).toBe(BIND_NEXT);
    expect(bindNextHint({ issue: { work_status: 'implementing', refined_text: null, refined_at: null } })).toBe(BIND_NEXT_LINK);
    // Every hint keeps its exact text: a refine request in other words must not slip into the kept hint.
    expect(BIND_NEXT_KEPT).toBe(
      'Bound. The owner kept their draft as the ticket text ("Mark refined"), so do not refine it with backlog_refine. ' +
      'Write the team lead gut with backlog_set_gut if the ticket has none (kind plan: how it can be built, at most 40 words, plus a difficulty). ' +
      'Keep the status current with backlog_set_status as you work.',
    );
    expect(BIND_NEXT).toBe(
      'Bound. When your plan is ready — before ExitPlanMode — refine this ticket once with backlog_refine ' +
      "(70%–120% of the draft's words, in the draft's language, plain sentences, no sections or increments), " +
      'and write the team lead gut with backlog_set_gut (kind plan: how it can be built, at most 40 words, plus a difficulty). ' +
      'Then keep the status current with backlog_set_status as you work.',
    );
    expect(BIND_NEXT_LINK).toBe(
      'Bound. If this session already has a plan, refine this ticket once now with backlog_refine ' +
      "(70%–120% of the draft's words, in the draft's language, plain sentences, no sections or increments), " +
      'and write the team lead gut with backlog_set_gut if the ticket has none. ' +
      'Keep the status current with backlog_set_status as you work.',
    );
    expect(BIND_NEXT_LATER).toBe('Bound. Keep the status current with backlog_set_status as you work; refine the ticket again only if the plan changes or the user asks.');
  });

  it('the bind tool reads the hint from the ticket the server returns', async () => {
    const { BIND_NEXT, BIND_NEXT_LINK, BIND_NEXT_LATER, BIND_NEXT_KEPT } = await import('../src/tools/backlog.js');
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    const bind = async (issue: Record<string, unknown> | undefined) => {
      reply = issue ? { issue, released: null } : { ok: true };
      return JSON.parse((await run('backlog_bind', { key: 'TCK-7' })).content[0].text);
    };
    const fresh = await bind({ key: 'TCK-7', work_status: 'planning', refined_text: null, refined_at: null });
    expect(fresh.issue.key).toBe('TCK-7'); // the server response passes through
    expect(fresh.next).toBe(BIND_NEXT);
    expect((await bind({ key: 'TCK-7', work_status: 'implementing', refined_text: null, refined_at: null })).next).toBe(BIND_NEXT_LINK);
    // The owner kept the draft ("Mark refined", TCK-1890): no refine step.
    expect((await bind({ key: 'TCK-7', work_status: 'planning', refined_text: null, refined_at: '2026-11-09T04:00:00Z' })).next).toBe(BIND_NEXT_KEPT);
    expect((await bind({ key: 'TCK-7', work_status: 'planning', refined_text: 'Tidy jot.' })).next).toBe(BIND_NEXT_LATER);
    expect((await bind(undefined)).next).toBe(BIND_NEXT_LATER);
  });

  it('set_status, unbind and refine carry the same caller', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('backlog_set_status', { key: 'TCK-5', status: 'iterating' });
    await run('backlog_unbind', { key: 'TCK-5' });
    await run('backlog_unbind', { key: 'TCK-5', force: true });
    await run('backlog_refine', { key: 'TCK-5', text: 'short jot' });
    const who = { session_id: SESSION, machine: 'Test Machine', cwd: '/work/proj' };
    expect(calls).toEqual([
      ['backlogSetStatus', 'TCK-5', { ...who, status: 'iterating' }],
      ['backlogUnbind', 'TCK-5', who],
      ['backlogUnbind', 'TCK-5', { ...who, force: true }],
      ['backlogRefine', 'TCK-5', { ...who, text: 'short jot' }],
    ]);
  });

  it('TCK-1845: backlog_get with a key loads the pictures; images:false returns the text only', async () => {
    reply = { issue: { key: 'TCK-5', origin_jot: 'see ![p](/api/note-images/tok-1)', title: 't' }, messages: [] };
    const plain = await run('backlog_get', { key: 'TCK-5', images: false });
    expect(calls.map((c) => c[0])).toEqual(['backlogGet']);
    expect(plain.content).toHaveLength(1);
    expect(plain.content[0].type).toBe('text');
    calls.length = 0;
    await run('backlog_get', { key: 'TCK-5' });
    expect(calls.map((c) => c[0])).toEqual(['backlogGet', 'fetchTicketPicture']);
    expect(calls[1][1]).toBe('/api/note-images/tok-1');
  });

  it('TCK-1866: backlog_set_components and backlog_link need no session and send the key and the values', async () => {
    delete process.env.CLAUDE_CODE_SESSION_ID;
    await run('backlog_set_components', { key: 'TCK-5', components: ['Live Voice', 'MCP'] });
    await run('backlog_link', { key: 'TCK-5', other: 'TCK-9' });
    await run('backlog_link', { key: 'TCK-5', other: 'TCK-9', unlink: true });
    // TCK-1890: which of the two goes first, or null to remove the order.
    await run('backlog_link', { key: 'TCK-5', other: 'TCK-9', first: 'TCK-9' });
    await run('backlog_link', { key: 'TCK-5', other: 'TCK-9', first: null });
    expect(calls).toEqual([
      ['backlogSetComponents', 'TCK-5', ['Live Voice', 'MCP']],
      ['backlogLink', 'TCK-5', 'TCK-9', undefined],
      ['backlogUnlink', 'TCK-5', 'TCK-9'],
      ['backlogLink', 'TCK-5', 'TCK-9', 'TCK-9'],
      ['backlogLink', 'TCK-5', 'TCK-9', null],
    ]);
    const linkSchema = z.object(schemas.get('backlog_link')!);
    for (const first of ['TCK-9', null, undefined]) expect(linkSchema.safeParse({ key: 'TCK-5', other: 'TCK-9', first }).success).toBe(true);
    expect(linkSchema.safeParse({ key: 'TCK-5', other: 'TCK-9', first: 9 }).success).toBe(false);
    const comps = z.object(schemas.get('backlog_set_components')!);
    expect(comps.safeParse({ key: 'TCK-5', components: Array.from({ length: 9 }, (_, i) => `P${i}`) }).success).toBe(false);
    expect(comps.safeParse({ key: 'TCK-5', components: ['x'.repeat(41)] }).success).toBe(false);
    expect(comps.safeParse({ key: 'TCK-5', components: ['x'.repeat(40)] }).success).toBe(true);
  });

  it('TCK-2095: backlog_tags lists, adds and removes, needs no session, and sends only what was asked', async () => {
    delete process.env.CLAUDE_CODE_SESSION_ID;
    reply = { tags: [{ name: 'Customer A', count: 2 }], spaces: [{ id: 3, name: 'Acme' }] };
    const listed = await run('backlog_tags', { action: 'list' });
    expect(JSON.parse(listed.content[0].text).tags).toEqual([{ name: 'Customer A', count: 2 }]);
    await run('backlog_tags', { action: 'list', space: 'Acme' });
    await run('backlog_tags', { action: 'list', space: 3 });
    await run('backlog_tags', { action: 'add', keys: ['TCK-5', 'TCK-9'], tags: ['Customer A'] });
    await run('backlog_tags', { action: 'remove', keys: ['TCK-5'], tags: ['Customer A', 'late'] });
    expect(calls).toEqual([
      ['backlogTags', undefined],
      ['backlogTags', 'Acme'],
      ['backlogSpaces'],
      ['backlogTags', 'Acme'],
      ['backlogChangeTags', { keys: ['TCK-5', 'TCK-9'], add: ['Customer A'] }],
      ['backlogChangeTags', { keys: ['TCK-5'], remove: ['Customer A', 'late'] }],
    ]);
  });

  it('TCK-2095: backlog_tags refuses a call that does not say what to do, and sends nothing', async () => {
    for (const [args, why] of [
      [{ action: 'add', keys: ['TCK-5'] }, 'add needs keys and tags'],
      [{ action: 'remove', tags: ['x'] }, 'remove needs keys and tags'],
      [{ action: 'add', keys: ['TCK-5'], tags: ['x'], space: 'Acme' }, 'space goes with list only'],
      [{ action: 'list', tags: ['x'] }, 'use backlog_get with tag'],
      [{ action: 'list', keys: ['TCK-5'] }, 'use backlog_get with tag'],
    ] as const) {
      const out = await run('backlog_tags', args);
      expect(out.isError, why).toBe(true);
      expect(out.content[0].text).toContain(why);
    }
    expect(calls).toEqual([]);
    const schema = z.object(schemas.get('backlog_tags')!);
    const ok = (tags: unknown) => schema.safeParse({ action: 'add', keys: ['TCK-5'], tags }).success;
    expect([ok(['x'.repeat(40)]), ok(['😀'.repeat(40)]), ok([` ${'語'.repeat(40)} `]), ok(Array.from({ length: 10 }, (_, i) => `t${i}`))]).toEqual([true, true, true, true]);
    expect([ok(['x'.repeat(41)]), ok(['😀'.repeat(41)]), ok([' ']), ok([]), ok(Array.from({ length: 11 }, (_, i) => `t${i}`)), ok('x')]).toEqual([false, false, false, false, false, false]);
    expect(schema.safeParse({ action: 'add', keys: Array.from({ length: 501 }, () => 'TCK-1'), tags: ['x'] }).success).toBe(false);
    expect(schema.safeParse({ action: 'set', keys: ['TCK-1'], tags: ['x'] }).success).toBe(false);
    expect(schema.safeParse({ action: 'add', keys: [], tags: ['x'] }).success).toBe(false);
  });

  it('TCK-2095: backlog_get lists one tag; backlog_upsert_issue creates with tags and refuses them on an update', async () => {
    await run('backlog_get', { tag: 'Customer A', status: 'created' });
    await run('backlog_get', {});
    await run('backlog_upsert_issue', { title: 'A ticket', tags: ['Customer A'] });
    const refused = await run('backlog_upsert_issue', { key: 'TCK-5', title: 'New title', tags: ['Customer A'] });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain('change the tags of a ticket with backlog_tags');
    expect(calls).toEqual([
      ['backlogList', { stage: undefined, status: 'created', q: undefined, space: undefined, tag: 'Customer A' }],
      ['backlogList', { stage: undefined, status: undefined, q: undefined, space: undefined, tag: undefined }],
      ['backlogCreate', { title: 'A ticket', tags: ['Customer A'] }],
      // TCK-2190: a create without a space reads the spaces, for the space check.
      ['backlogSpaces'],
    ]);
    // An empty tag is refused before a request: it must never list every ticket.
    const get = z.object(schemas.get('backlog_get')!);
    expect([get.safeParse({ tag: '' }).success, get.safeParse({ tag: '  ' }).success, get.safeParse({ tag: 'x' }).success]).toEqual([false, false, true]);
    // A create has the same limits, checked before a request: a blank tag would make the ticket and lose the tag.
    const upsert = z.object(schemas.get('backlog_upsert_issue')!);
    const creates = (tags: unknown) => upsert.safeParse({ title: 't', tags }).success;
    expect([creates(['Customer A']), creates([' ']), creates([]), creates(['x'.repeat(41)]), creates(Array.from({ length: 11 }, (_, i) => `t${i}`))]).toEqual([true, false, false, false, false]);
  });

  it('TCK-1907: backlog_refs adds and removes Jira and note links, needs no session, and sends what the server needs', async () => {
    delete process.env.CLAUDE_CODE_SESSION_ID;
    reply = { refs: { jira: [{ key: 'ABC-1', title: 'A', url: null, status: null, fix_versions: [] }], notes: [] } };
    const added = await run('backlog_refs', {
      key: 'TCK-5',
      action: 'add',
      jira: ['ABC-1', { key: 'PLAN-22', title: 'Idea', url: 'https://corp.atlassian.net/browse/PLAN-22', status: 'Open', fix_versions: ['APP v14.1', 'APP 12.4'] }],
      notes: [4950],
    });
    await run('backlog_refs', { key: 'TCK-5', action: 'add', jira: ['ABC-1'] });
    await run('backlog_refs', { key: 'TCK-5', action: 'remove', jira: ['ABC-1', { key: 'PLAN-22' }] });
    await run('backlog_refs', { key: 'TCK-5', action: 'remove', notes: [4950] });
    // Notes only: the contract's body always carries jira, here empty.
    await run('backlog_refs', { key: 'TCK-5', action: 'add', notes: [4950] });
    expect(calls).toEqual([
      ['backlogAddRefs', 'TCK-5', { jira: [{ key: 'ABC-1' }, { key: 'PLAN-22', title: 'Idea', url: 'https://corp.atlassian.net/browse/PLAN-22', status: 'Open', fix_versions: ['APP v14.1', 'APP 12.4'] }], notes: [4950] }],
      ['backlogAddRefs', 'TCK-5', { jira: [{ key: 'ABC-1' }] }],
      ['backlogRemoveRefs', 'TCK-5', { jira: ['ABC-1', 'PLAN-22'], notes: [] }],
      ['backlogRemoveRefs', 'TCK-5', { jira: [], notes: [4950] }],
      ['backlogAddRefs', 'TCK-5', { jira: [], notes: [4950] }],
    ]);
    // The server's answer comes back as it is.
    expect(JSON.parse(added.content[0].text)).toEqual(reply);
    // Nothing to add or remove: an error, and no request.
    calls.length = 0;
    for (const args of [{ key: 'TCK-5', action: 'add' }, { key: 'TCK-5', action: 'remove', jira: [], notes: [] }]) {
      const res = await run('backlog_refs', args);
      expect([res.isError, res.content[0].text]).toEqual([true, 'Backlog tool failed: Give jira, notes or both']);
    }
    expect(calls).toEqual([]);
  });

  it('TCK-1907: backlog_refs refuses a malformed Jira key, a url that is not https:, a bad note id and more than 20 of a kind', () => {
    const refs = z.object(schemas.get('backlog_refs')!);
    const ok = (extra: Record<string, unknown>) => refs.safeParse({ key: 'TCK-5', action: 'add', ...extra }).success;
    // Keys: a capital letter, then 1 to 15 capitals or digits, a hyphen, 1 to 9 digits.
    for (const k of ['ABC-1', 'A1-1', 'PLAN-123456789', `A${'B'.repeat(15)}-1`]) expect([k, ok({ jira: [k] })]).toEqual([k, true]);
    for (const k of ['abc-1', 'B-1', '1A-1', 'ABC-', 'ABC-1234567890', `A${'B'.repeat(16)}-1`, 'ABC_1', ' ABC-1', 'ABC-1 ', 'ABC-1\u0000', 'ＢＰ-1', 'ABC-1\n', 'X\nABC-1', 'ABC-1\nrm', 'ABC1', 'ABC--1', 'ABC-1-2']) expect([k, ok({ jira: [k] })]).toEqual([k, false]);
    expect(ok({ jira: [{ key: 'abc-1' }] })).toBe(false);
    // A Jira link object needs its key.
    expect(ok({ jira: [{ title: 'x' }] })).toBe(false);
    expect(ok({ jira: [{ key: 'ABC-1', title: 'x' }] })).toBe(true);
    // url: https: only.
    expect(ok({ jira: [{ key: 'ABC-1', url: 'https://corp.atlassian.net/browse/ABC-1' }] })).toBe(true);
    for (const url of ['http://corp.atlassian.net/browse/ABC-1', 'javascript:alert(1)', 'data:text/html,x', 'not a url', '//corp.atlassian.net/x', 'https://', 'https:']) expect([url, ok({ jira: [{ key: 'ABC-1', url }] })]).toEqual([url, false]);
    // A Jira link object has only the known fields.
    expect(ok({ jira: [{ key: 'ABC-1', owner: 'x' }] })).toBe(false);
    // Note ids: whole numbers from 1 to 2^31 - 1.
    expect(ok({ notes: [1, 2147483647] })).toBe(true);
    for (const n of [0, -1, 2147483648, 1.5, '7']) expect([n, ok({ notes: [n] })]).toEqual([n, false]);
    // At most 20 of each kind.
    const keys = (n: number) => Array.from({ length: n }, (_, i) => `ABC-${i + 1}`);
    const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    expect([ok({ jira: keys(20), notes: ids(20) }), ok({ jira: keys(21) }), ok({ notes: ids(21) })]).toEqual([true, false, false]);
    expect(refs.safeParse({ key: 'TCK-5', action: 'replace', jira: ['ABC-1'] }).success).toBe(false);
  });

  it('TCK-1907: backlog_get returns the refs the server sends, keyed and listed', async () => {
    const issue = { key: 'TCK-5', title: 'x', pictures: [], refs: { jira: [{ key: 'ABC-1', title: 'A', url: 'https://corp.atlassian.net/browse/ABC-1', status: 'Open', fix_versions: ['APP v14.1'] }], notes: [{ id: 4950, title: 'ABC-1 study' }] } };
    reply = issue;
    const keyed = await run('backlog_get', { key: 'TCK-5', images: false });
    expect(JSON.parse(keyed.content[0].text).refs).toEqual(issue.refs);
    reply = { issues: [issue], counts: {} };
    const listed = await run('backlog_get', {});
    expect(JSON.parse(listed.content[0].text).issues[0].refs).toEqual(issue.refs);
  });

  it('TCK-1845: backlog_set_gut sends the caller, the text, the kind and the difficulty', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('backlog_set_gut', { key: 'TCK-5', text: 'Reuse the upload route', kind: 'plan', difficulty: 'XL' });
    await run('backlog_set_gut', { key: 'TCK-5', text: 'Reused it', kind: 'built' });
    const who = { session_id: SESSION, machine: 'Test Machine', cwd: '/work/proj' };
    expect(calls).toEqual([
      ['backlogSetGut', 'TCK-5', { ...who, text: 'Reuse the upload route', kind: 'plan', difficulty: 'XL' }],
      ['backlogSetGut', 'TCK-5', { ...who, text: 'Reused it', kind: 'built' }],
    ]);
    const gut = z.object(schemas.get('backlog_set_gut')!);
    expect(gut.safeParse({ key: 'TCK-5', text: 'x', kind: 'later' }).success).toBe(false);
    expect(gut.safeParse({ key: 'TCK-5', text: 'x', kind: 'plan', difficulty: 'XXL' }).success).toBe(false);
    delete process.env.CLAUDE_CODE_SESSION_ID;
    const res = await run('backlog_set_gut', { key: 'TCK-5', text: 'x', kind: 'plan' });
    expect(res.isError).toBe(true);
  });

  it('TCK-1845: backlog_refine sends a headline only when one is given; upsert accepts size XL', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('backlog_refine', { key: 'TCK-5', text: 'short jot', headline: 'Paste pictures' });
    const who = { session_id: SESSION, machine: 'Test Machine', cwd: '/work/proj' };
    expect(calls).toEqual([['backlogRefine', 'TCK-5', { ...who, text: 'short jot', headline: 'Paste pictures' }]]);
    expect(z.object(schemas.get('backlog_upsert_issue')!).safeParse({ key: 'TCK-5', size: 'XL' }).success).toBe(true);
  });

  it('TCK-1845: the bind hints tell Claude to write the gut', async () => {
    const { BIND_NEXT, BIND_NEXT_LINK } = await import('../src/tools/backlog.js');
    expect(BIND_NEXT).toMatch(/backlog_set_gut/);
    expect(BIND_NEXT_LINK).toMatch(/backlog_set_gut/);
  });

  it('TCK-1838: backlog_ship sends the caller and the merge commit to /shipped', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('backlog_ship', { key: 'TCK-1831', commit: 'f50a6ea2' });
    expect(calls).toEqual([['backlogShip', 'TCK-1831', { session_id: SESSION, machine: 'Test Machine', cwd: '/work/proj', commit: 'f50a6ea2' }]]);
    const ship = z.object(schemas.get('backlog_ship')!);
    expect(ship.safeParse({ key: 'TCK-1' }).success).toBe(false); // the commit is required
  });

  it('TCK-1889: backlog_merge sends the caller and the surviving ticket to /merge', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    await run('backlog_merge', { key: 'TCK-1885', into: 'TCK-1886' });
    expect(calls).toEqual([['backlogMerge', 'TCK-1885', { session_id: SESSION, machine: 'Test Machine', cwd: '/work/proj', into: 'TCK-1886' }]]);
    const merge = z.object(schemas.get('backlog_merge')!);
    expect(merge.safeParse({ key: 'TCK-1' }).success).toBe(false); // the target is required
  });

  it('TCK-1889: merged is set only by backlog_merge, and backlog_get can list it', () => {
    const status = z.object(schemas.get('backlog_set_status')!);
    expect(status.safeParse({ key: 'TCK-1', status: 'merged' }).success).toBe(false);
    const bind = z.object(schemas.get('backlog_bind')!);
    expect(bind.safeParse({ key: 'TCK-1', status: 'merged' }).success).toBe(false);
    const get = z.object(schemas.get('backlog_get')!);
    expect(get.safeParse({ status: 'merged' }).success).toBe(true);
  });

  it('Claude Code cannot even ask for created or dropped', () => {
    const status = z.object(schemas.get('backlog_set_status')!);
    expect(status.safeParse({ key: 'TCK-1', status: 'dropped' }).success).toBe(false);
    expect(status.safeParse({ key: 'TCK-1', status: 'created' }).success).toBe(false);
    expect(status.safeParse({ key: 'TCK-1', status: 'ready_to_merge' }).success).toBe(true);
    const bind = z.object(schemas.get('backlog_bind')!);
    expect(bind.safeParse({ key: 'TCK-1', status: 'dropped' }).success).toBe(false);
  });

  it('backlog_get lists by work status', async () => {
    await run('backlog_get', { status: 'implementing' });
    expect(calls).toEqual([['backlogList', { stage: undefined, status: 'implementing', q: undefined }]]);
  });
});

describe('a refusal keeps its error_code and details', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('TCK-2125: the session that finishes a refinement reads why it was refused, with the sections to choose from', async () => {
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    const { registerBacklogTools } = await import('../src/tools/backlog.js');
    const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>>();
    registerBacklogTools({ tool: (name: string, _d: string, _s: object, handler: never) => { tools.set(name, handler); } } as never, new NoesisClient('https://example.test/', 'noe_x'));
    globalThis.fetch = vi.fn(async () => new Response(
      JSON.stringify({ error: 'Note 7 has 2 sections with the heading "Example"', error_code: 'SECTION_AMBIGUOUS', details: { sections: [{ id: 'example-1', under: 'Sound' }] } }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    )) as typeof fetch;
    const sid = process.env.CLAUDE_CODE_SESSION_ID;
    process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    try {
      const out = await tools.get('backlog_finish_refinement')!({ key: 'TCK-5', summary: 'x', changes: [{ note_id: 7, section: 'Example' }] });
      expect([out.isError, out.content[0].text]).toEqual([true, 'Backlog tool failed: Note 7 has 2 sections with the heading "Example" [SECTION_AMBIGUOUS] {"sections":[{"id":"example-1","under":"Sound"}]}']);
    } finally {
      if (sid === undefined) delete process.env.CLAUDE_CODE_SESSION_ID;
      else process.env.CLAUDE_CODE_SESSION_ID = sid;
    }
  });

  it('BOUND_ELSEWHERE names the code and the other computer; the body reaches the server', async () => {
    const seen: Array<{ url: string; method?: string; body?: string }> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), method: init?.method, body: init?.body as string });
      return new Response(
        JSON.stringify({ error: 'TCK-5 is bound to another Claude Code session on DESKTOP-ABC', error_code: 'BOUND_ELSEWHERE', details: { bound_machine: 'DESKTOP-ABC' } }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    const client = new NoesisClient('https://example.test/', 'noe_x');
    await expect(client.backlogUnbind('TCK-5', { session_id: SESSION })).rejects.toThrow(
      /bound to another Claude Code session on DESKTOP-ABC \[BOUND_ELSEWHERE\] \{"bound_machine":"DESKTOP-ABC"\}/,
    );
    expect(seen).toEqual([{ url: 'https://example.test/api/mcp/backlog/issues/TCK-5/binding', method: 'DELETE', body: JSON.stringify({ session_id: SESSION }) }]);
  });

  it.each([
    ['backlogBind', 'POST', '/binding', 'SESSION_BUSY', { held_keys: ['TCK-4'] }],
    ['backlogSetStatus', 'POST', '/status', 'NOT_BOUND', undefined],
    ['backlogFinishRefinement', 'POST', '/refinement', 'SECTION_NOT_FOUND', { sections: ['File facts'] }],
    ['backlogRefine', 'PUT', '/refined', 'REFINE_LENGTH', { draft_words: 18, min: 12, max: 23, got: 2 }],
    ['backlogUnbind', 'DELETE', '/binding', 'BOUND_ELSEWHERE', { bound_machine: 'DESKTOP-ABC' }],
    ['backlogShip', 'POST', '/shipped', 'NOT_READY', { work_status: 'implementing' }],
  ] as const)('%s (%s …%s) keeps [%s] and its details', async (method, verb, suffix, code, details) => {
    let seen = '';
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen = `${init?.method} ${String(url)}`;
      return new Response(JSON.stringify({ error: 'refused', error_code: code, ...(details ? { details } : {}) }), {
        status: code === 'REFINE_LENGTH' ? 400 : 409,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    const c = new NoesisClient('https://example.test', 'noe_x') as unknown as Record<string, (k: string, b: unknown) => Promise<unknown>>;
    const err = await c[method]('TCK-5', {}).then(() => null, (e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain(`[${code}]`);
    if (details) expect((err as Error).message).toContain(JSON.stringify(details));
    expect(seen).toBe(`${verb} https://example.test/api/mcp/backlog/issues/TCK-5${suffix}`);
  });

  it('the four routes and methods', async () => {
    const seen: string[] = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push(`${init?.method} ${String(url)}`);
      return new Response('{"issue":{}}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    const c = new NoesisClient('https://example.test', 'noe_x');
    await c.backlogBind('TCK-1', {});
    await c.backlogUnbind('TCK-1', {});
    await c.backlogSetStatus('TCK-1', {});
    await c.backlogRefine('TCK-1', {});
    await c.backlogShip('TCK-1', {});
    await c.backlogList({ status: 'shipped' });
    expect(seen).toEqual([
      'POST https://example.test/api/mcp/backlog/issues/TCK-1/binding',
      'DELETE https://example.test/api/mcp/backlog/issues/TCK-1/binding',
      'POST https://example.test/api/mcp/backlog/issues/TCK-1/status',
      'PUT https://example.test/api/mcp/backlog/issues/TCK-1/refined',
      'POST https://example.test/api/mcp/backlog/issues/TCK-1/shipped',
      'GET https://example.test/api/mcp/backlog/issues?status=shipped',
    ]);
  });

  it('TCK-2095: the tag requests — method, path and body; a tag with special characters stays one value', async () => {
    const seen: Array<{ req: string; body: string | undefined }> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ req: `${init?.method} ${String(url)}`, body: typeof init?.body === 'string' ? init.body : undefined });
      return new Response('{"tags":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    const c = new NoesisClient('https://example.test', 'noe_x');
    await c.backlogTags();
    await c.backlogTags('My space');
    await c.backlogChangeTags({ keys: ['TCK-1'], add: ['Customer A'] });
    await c.backlogList({ tag: 'R&D #1' });
    await c.backlogList({ tag: '' });
    expect(seen).toEqual([
      { req: 'GET https://example.test/api/mcp/backlog/tags', body: undefined },
      { req: 'GET https://example.test/api/mcp/backlog/tags?space=My%20space', body: undefined },
      { req: 'POST https://example.test/api/mcp/backlog/tags', body: JSON.stringify({ keys: ['TCK-1'], add: ['Customer A'] }) },
      { req: 'GET https://example.test/api/mcp/backlog/issues?tag=R%26D+%231', body: undefined },
      // The server answers 400 to an empty tag, so it is sent, never dropped.
      { req: 'GET https://example.test/api/mcp/backlog/issues?tag=', body: undefined },
    ]);
  });

  it('TCK-1866: the components and links requests — method, path and body', async () => {
    const seen: Array<{ req: string; body: string | undefined }> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ req: `${init?.method} ${String(url)}`, body: typeof init?.body === 'string' ? init.body : undefined });
      return new Response('{"links":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const { NoesisClient } = await import('../src/api/NoesisClient.js');
    const c = new NoesisClient('https://example.test', 'noe_x');
    await c.backlogSetComponents('TCK-1', ['Live Voice', 'MCP']);
    await c.backlogLink('TCK-1', 'TCK-2');
    await c.backlogUnlink('TCK-1', 'TCK-2');
    await c.backlogLink('TCK-1', 'TCK-2', 'TCK-2');
    await c.backlogLink('TCK-1', 'TCK-2', null);
    expect(seen).toEqual([
      { req: 'PUT https://example.test/api/mcp/backlog/issues/TCK-1/components', body: JSON.stringify({ components: ['Live Voice', 'MCP'] }) },
      { req: 'POST https://example.test/api/mcp/backlog/issues/TCK-1/links', body: JSON.stringify({ key: 'TCK-2' }) },
      { req: 'DELETE https://example.test/api/mcp/backlog/issues/TCK-1/links/TCK-2', body: undefined },
      { req: 'POST https://example.test/api/mcp/backlog/issues/TCK-1/links', body: JSON.stringify({ key: 'TCK-2', first: 'TCK-2' }) },
      { req: 'POST https://example.test/api/mcp/backlog/issues/TCK-1/links', body: JSON.stringify({ key: 'TCK-2', first: null }) },
    ]);
  });
});

describe('noesis-mcp setup installs the ticket skill and the v3 conventions block', () => {
  let home: string;
  const savedHome = process.env.HOME;
  beforeAll(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'noesis-setup-'));
  });
  afterAll(() => {
    process.env.HOME = savedHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("TCK-2000: the skill asks the session to post the owner's new input on delivered work, and never says the hook posts it", () => {
    const template = fs.readFileSync(path.join(__dirname, '..', 'skill-templates', 'noesis-ticket.md'), 'utf8');
    const bullet = template.split('\n').find((l) => l.startsWith('- **New input on delivered work (TCK-2000).**'));
    expect(bullet).toBeDefined();
    for (const part of ['`ready_to_merge` or `iterating`', 'post the user\'s request on the ticket with `backlog_post_message` (their own words, with the English corrected)', 'set the ticket to `iterating`', 'The ticket hook reminds you.']) {
      expect(bullet, part).toContain(part);
    }
    expect(bullet).not.toMatch(/hook posts|posts it for you|posted automatically/i);
  });

  it('writes commands/noesis-ticket.md and a v4 block with the tickets section and the bound-session procedure', async () => {
    process.env.HOME = home;
    vi.resetModules();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { runSetup } = await import('../src/cli/setup.js');
      await runSetup([]);
    } finally {
      log.mockRestore();
    }
    const skill = fs.readFileSync(path.join(home, '.claude', 'commands', 'noesis-ticket.md'), 'utf8');
    expect(skill).toContain('link TCK-<n> [status] [--force]');
    expect(skill).toContain('70%–120%');
    const md = fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8');
    expect(md).toContain('<!-- noesis-mcp-server:start v8 -->');
    expect(md).toContain('### Noesis tickets (Jot page, TCK-<n>)');
    expect(md).toContain('New work in a bound session');
    expect(md).toContain('TICKET_CLOSED');
    expect(skill).toContain('## New work in a bound session');
    expect(skill).toMatch(/1\. Set the current ticket to the status it really reached[\s\S]*2\. Create the new ticket[\s\S]*3\. A short session: `backlog_bind\(new key, switch: true\)`/);
    // TCK-1838: the checkpoint and the ship step are documented in both
    expect(skill).toContain('## When the hook asks which ticket');
    expect(skill).toMatch(/header is exactly `Ticket`/);
    expect(skill).toContain('### `ship` — the ship step');
    expect(skill).toContain('backlog_ship(key, commit)');
    // TCK-1889: merging marks the other ticket Merged, in both
    expect(skill).toContain('## Merging two tickets');
    expect(skill).toContain('backlog_merge(key, into)');
    expect(md).toContain('mcp__noesis__backlog_merge(key, into)');
    expect(md).toContain('mcp__noesis__backlog_ship');
    expect(md).toContain('~/.claude/noesis-ticket.json');
    expect(md).not.toMatch(/Claude Code/); // client-neutral: the block also feeds Copilot
  });
});
