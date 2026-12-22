/**
 * Chief of Staff MCP tools (TCK-1890) — a Claude Code session's view of /api/mcp/coordination.
 * Thin wrappers, like the backlog tools: every rule (the level, the outcome, the owner gates,
 * the lease queue, the version allocation) is decided by the server. These tools shape the
 * request and return compact JSON text a session can parse.
 *
 * Owner gates have NO tool to answer them: answering a Decision Card, reviewing a judgment call
 * and changing the policy are the owner's, on the Jot page or in the owner's own session. The
 * server answers 409 OWNER_GATE to the API token anyway; leaving the tools out keeps a session
 * from even trying. Pausing and continuing sessions is the owner's too, so coord_message sends
 * only plain messages.
 *
 * Sessions report in (coord_heartbeat) and read their inbox (coord_inbox); the Chief reads the
 * sessions, sends messages, and posts the scanner's findings (coord_report).
 *
 * TCK-1926: a ticket session's question or plan approval waits for the Chief or the owner (the ticket hook holds it).
 * The Chief lists them (coord_requests) and answers the ones on its route (coord_answer_request); the server refuses
 * an owner gate, the Chief's own ticket and a session that did not report with role chief.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { NoesisClient } from '../api/NoesisClient.js';
import { currentSessionRef } from './claudeSessions.js';
import { machineLabel } from '../machineLabel.js';
import { resolveDaemonId } from '../agent/identity.js';

const CATEGORY_ENUM = z.enum([
  'ship-order', 'rebase', 'scope', 'cleanup', 'pick', 'start', 'other', 'question', 'plan',
  'ship', 'prod-schema', 'mcp-publish', 'merge-tickets', 'stop-session',
]);
const STATUS_ENUM = z.enum(['auto', 'review', 'pending', 'answered', 'reverted']);
const RESOURCE_ENUM = z.enum(['ship', 'test-db', 'mcp-publish', 'prod-schema']);
const SESSION_STATE_ENUM = z.enum(['running', 'idle', 'waiting', 'paused', 'gone']);
const SESSION_ID = z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/);
/**
 * TCK-1907: a Jot space, by its name, its id or "default" ("all" in a list: every space). Each Chief runs one space,
 * so a list reads that space; with none given, the server reads this session's space.
 */
const SPACE = z.union([z.string().min(1).max(60), z.number().int().positive()]);
/** TCK-2065: a Chief's own name, as the server checks it: 2 to 24 ASCII letters, digits, - or _, starting with a letter. */
const CHIEF_NAME = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{1,23}$/);
const SPACE_DESC = 'A Jot space: its name, its id, "default", or "all" for every space. Left out, the space this session reported (coord_heartbeat), which is the default space for a session that never reported; with no session at all, every space';

/** The scanner ships in this package: dist/tools/coord.js and src/tools/coord.ts both sit two levels below the root. */
export const COORD_SCANNER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'coord-scan.mjs');
const SCAN_FILE_MAX_BYTES = 5_000_000;

const RUBRIC = z.object({
  reversible: z.boolean().describe('true when the undo step restores the state before the decision (a two-way door)'),
  shared: z.boolean().describe('true when it touches shared files, main or another ticket, not only this ticket\'s worktree'),
  userVisible: z.boolean().describe('true when users see it, or it is costly to undo'),
  touches: z.array(z.enum(['production', 'npm', 'money', 'security'])).describe('what a one-way door touches; [] when none'),
  confidence: z.enum(['high', 'low']),
  evidence: z.enum(['measured', 'unmeasured']),
});

const CARD = z.object({
  question: z.string().describe('One question, at most 25 words'),
  recommended: z.enum(['A', 'B', 'C', 'D']),
  reason: z.string().describe('Why the recommended option, 3 to 25 words'),
  options: z.array(z.object({ label: z.string(), ifChosen: z.string(), undo: z.string() })).min(2).max(4),
  blocks: z.array(z.object({ key: z.string(), waitingMin: z.number().int().nullable().optional() })).optional(),
  whyNotDecided: z.string().describe('The rule that makes this the owner\'s decision'),
  words: z.array(z.object({ term: z.string(), meaning: z.string() })).optional(),
  proof: z.array(z.string()).min(1).max(10).describe('URLs, ticket keys, commits or file paths'),
});

function jsonText(data: unknown): { content: Array<{ type: 'text'; text: string }> } {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

function errText(e: unknown): { content: Array<{ type: 'text'; text: string }>; isError: true } {
  const msg = e instanceof Error ? e.message : String(e);
  return { content: [{ type: 'text' as const, text: `Coordination tool failed: ${msg}` }], isError: true };
}

/** This session's id, when there is one: decisions and leases name the session that made or holds them. */
function sessionId(): string | null {
  return currentSessionRef()?.ref.id ?? null;
}

/** TCK-1907: a list's scope: the space given wins; else this session, whose reported space the server reads. */
function listScope(space: string | number | undefined): { space?: string; session?: string } {
  if (space !== undefined) return { space: String(space) };
  const sid = sessionId();
  return sid ? { session: sid } : {};
}

const NO_SESSION = 'No session: run inside a Claude Code session (CLAUDE_CODE_SESSION_ID).';

/** The characters the server refuses in any text it stores (control, format, invisible, line and paragraph separators). */
const UNSAFE_TEXT_RE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

/** A field the server checks is sent only when it passes: a longer or unsafe folder name is left out rather than
 *  cut, so one odd folder never costs the whole heartbeat. */
const fits = (v: string | undefined, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && Array.from(v).length <= max && !UNSAFE_TEXT_RE.test(v);

/** The `conflicts` of a `coord-scan --json` output file. */
function readScanConflicts(file: string): unknown[] {
  const full = path.resolve(file);
  const st = fs.statSync(full);
  // A pipe or a device reports size 0 and could be read without end: only a regular file is read.
  if (!st.isFile()) throw new Error(`${full} is not a regular file`);
  if (st.size > SCAN_FILE_MAX_BYTES) throw new Error(`${full} is larger than ${SCAN_FILE_MAX_BYTES} bytes`);
  const scan = JSON.parse(fs.readFileSync(full, 'utf8')) as { conflicts?: unknown };
  if (!Array.isArray(scan.conflicts)) throw new Error(`${full} has no conflicts list: is it the output of coord-scan --json?`);
  return scan.conflicts;
}

export function registerCoordTools(server: McpServer, client: NoesisClient): void {
  server.tool(
    'coord_decide',
    'Record a judgment call or an owner-gate decision with the Chief of Staff. Answer the rubric honestly; the server computes the risk level (L0-L3) and the outcome from the owner\'s policy, never from you. ' +
      'The answer\'s `result` says what to do next: proceed (decided, go on), review (go on; the owner reviews it later), or escalated (wait: the owner must answer the card; poll coord_decision_get). ' +
      'A decision that waits needs a Decision Card (card). A decision sent with a card always waits for the owner (escalated), whatever the policy says, and owner gates (prod-schema, mcp-publish, merge-tickets, stop-session) always wait. ' +
      'A ship (category ship) follows the owner\'s ship mode like a judgment call, but only for a session with role chief that is not bound to that ticket; from any other session it waits. ' +
      'Errors: CARD_REQUIRED (send again with a card; details give the level), INVALID_CARD (details list each field), INVALID_RUBRIC, VALIDATION, NOT_FOUND (the ticket is not the user\'s).',
    {
      category: CATEGORY_ENUM,
      rubric: RUBRIC,
      choice: z.string().describe('What was chosen or proposed, one line'),
      reason: z.string().optional(),
      alternatives: z.array(z.string()).max(4).optional(),
      evidence: z.array(z.string()).max(10).optional().describe('URLs, ticket keys, commits or file paths'),
      undo: z.string().optional().describe('How to undo it, one line'),
      ticket: z.string().optional().describe('The ticket the decision is about, like TCK-7'),
      as_chief: z.boolean().optional().describe('true when the Chief of Staff (not a ticket session) records it'),
      card: CARD.optional(),
    },
    async (args) => {
      try {
        const body: Record<string, unknown> = { category: args.category, rubric: args.rubric, choice: args.choice, actor: args.as_chief ? 'chief' : 'session' };
        for (const k of ['reason', 'alternatives', 'evidence', 'undo', 'ticket', 'card'] as const) if (args[k] !== undefined) body[k] = args[k];
        const sid = sessionId();
        if (sid) body.session_id = sid;
        return jsonText(await client.coordDecide(body));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_decision_get',
    'Read one decision: its status (auto, review, pending, answered, reverted), the level, the card text and, once the owner has answered, the chosen option letter. Read only: answering is the owner\'s. Errors: NOT_FOUND.',
    { id: z.number().int().positive() },
    async (args) => {
      try {
        return jsonText(await client.coordDecisionGet(args.id));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_decisions',
    'List the user\'s decisions, newest first, with the count per status. Filter by status (pending = cards waiting for the owner), category or ticket.',
    {
      status: STATUS_ENUM.optional(),
      category: CATEGORY_ENUM.optional(),
      ticket: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional(),
      space: SPACE.optional().describe(SPACE_DESC),
    },
    async (args) => {
      try {
        const { space, ...filter } = args;
        return jsonText(await client.coordDecisions({ ...filter, ...listScope(space) }));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_policy',
    'Read the owner\'s policy per category: the mode (off, observe, auto), the maximum and minimum level, the written rules the owner added, and how often the owner agreed with past calls. Read only.',
    {},
    async () => {
      try {
        return jsonText(await client.coordPolicy());
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_lease',
    'Take, keep or give back a lease on a shared resource: ship (until the deployment is verified), test-db (one full backend suite at a time on the shared noesis_test database), mcp-publish, prod-schema. ' +
      'acquire answers granted, or the current holder and your place in the queue (1 = next); ask again to keep your place and to take the lease when your turn comes. ' +
      'heartbeat keeps a lease or a place alive within its time to live (default 300 s); release gives it back. The holder name defaults to this session\'s id. ' +
      'Errors: LEASE_LOST (your lease or place expired; acquire again), VALIDATION, NOT_FOUND (an unknown resource).',
    {
      resource: RESOURCE_ENUM,
      action: z.enum(['acquire', 'heartbeat', 'release']),
      holder: z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/).optional().describe('Defaults to this session\'s id'),
      note: z.string().max(200).optional().describe('acquire only: what you hold it for'),
      ttl_seconds: z.number().int().min(30).max(86400).optional().describe('acquire only: the time to live, default 300'),
    },
    async (args) => {
      try {
        const holder = args.holder ?? sessionId();
        if (!holder) return errText(new Error('No holder: pass holder, or run inside a Claude Code session (CLAUDE_CODE_SESSION_ID).'));
        const body: Record<string, unknown> = { holder };
        if (args.action === 'acquire') {
          if (args.note !== undefined) body.note = args.note;
          if (args.ttl_seconds !== undefined) body.ttl_seconds = args.ttl_seconds;
        }
        return jsonText(await client.coordLease(args.resource, args.action, body));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_leases',
    'List every shared resource\'s holder and queue (expired entries are marked expired). The ship lease is one per space (TCK-1907).',
    { space: SPACE.optional().describe(SPACE_DESC) },
    async (args) => {
      try {
        return jsonText(await client.coordLeases(listScope(args.space)));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_allocate_mcp_version',
    'Get the MCP package version for a ticket that changes md-manager-mcp-server: the next minor above npm\'s latest and above every version already handed out, so two tickets never publish the same version. ' +
      'Pass npm_latest from `npm view <package> version`, and in_branches: the versions the branches and the main checkout already hold (the scanner sees them; the server cannot). A ticket asking again keeps its version while it is above npm. Errors: NPM_UNKNOWN (npm_latest unreadable), VALIDATION (an in_branches entry is not a version), NOT_FOUND (the ticket is not the user\'s).',
    {
      npm_latest: z.string().describe('The version npm reports now, like 2.12.0'),
      ticket: z.string().optional().describe('The ticket that changes the package, like TCK-7'),
      in_branches: z.array(z.string()).max(50).optional().describe('Versions the branches and the main checkout already hold, like ["2.14.0"]: the next version skips them'),
    },
    async (args) => {
      try {
        const body: Record<string, unknown> = { npm_latest: args.npm_latest };
        if (args.ticket !== undefined) body.ticket = args.ticket;
        if (args.in_branches !== undefined) body.in_branches = args.in_branches;
        const sid = sessionId();
        if (sid) body.holder = sid;
        return jsonText(await client.coordAllocateMcpVersion(body));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_heartbeat',
    'Report this session to the Chief of Staff: its state (running, idle, waiting, paused, gone), its ticket and a short note. The folder, the host name, the computer\'s friendly name and its stable machine id (~/.noesis-agent/daemon-id) come from this session; nothing else is sent. ' +
      'Send it when the state changes and at least every 10 minutes while working (a session not seen for 10 minutes shows as stale). Errors: VALIDATION, NOT_FOUND (the ticket is not the user\'s).',
    {
      state: SESSION_STATE_ENUM,
      ticket: z.string().optional().describe('The ticket this session works on, like TCK-7'),
      note: z.string().max(200).optional().describe('One line: what it is doing or waiting for'),
      role: z.enum(['chief']).optional().describe('chief when the Chief of Staff reports in: only a session with this role may answer the questions and plans that wait (coord_answer_request). Left out, the last role stays'),
      space: SPACE.optional().describe('TCK-1907: the Jot space this session works in when it has no ticket (a ticket\'s own space always wins); a Chief names the space it runs. Left out, the space stays as it was (a new session: the default space). A space may have a Chief on each PC (TCK-2065)'),
      chief_name: CHIEF_NAME.optional().describe('TCK-2065: a Chief of Staff\'s own name (with role chief), which the owner and the other Chiefs use in the Chiefs chat: 2 to 24 letters, digits, - or _, starting with a letter. Left out, the last name stays. A live Chief elsewhere with the same name (case ignored) is refused (NAME_TAKEN); a restart on the same PC in the same space is not'),
    },
    async (args) => {
      try {
        const current = currentSessionRef();
        if (!current) return errText(new Error(NO_SESSION));
        const body: Record<string, unknown> = { session_id: current.ref.id, state: args.state };
        if (fits(current.ref.machine_name, 100)) body.machine = current.ref.machine_name;
        // TCK-2065: the PC's friendly name and its stable id; the host name above changes with the network.
        const computer = machineLabel();
        if (fits(computer, 100)) body.computer = computer;
        const machineId = resolveDaemonId();
        if (/^[A-Za-z0-9._:-]{1,80}$/.test(machineId) && !/^legacy:/i.test(machineId)) body.machine_id = machineId;
        if (fits(current.ref.cwd, 500)) body.cwd = current.ref.cwd;
        if (args.ticket !== undefined) body.ticket = args.ticket;
        if (args.note !== undefined) body.note = args.note;
        if (args.role !== undefined) body.role = args.role;
        if (args.space !== undefined) body.space = args.space;
        if (args.chief_name !== undefined) body.chief_name = args.chief_name;
        return jsonText(await client.coordSessionHeartbeat(body));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_requests',
    'List the questions and plan approvals that ticket sessions hold for the Chief of Staff or the owner, the oldest first. Each has its session, ticket, kind (question or plan), ' +
      'route (chief: the Chief may answer it, and the owner may answer first; owner: the owner alone), the questions with their options or the plan text, and the end of the session\'s conversation (tail). ' +
      '`chief_running` says whether a Chief of that space reported in during the last 10 minutes.',
    { space: SPACE.optional().describe(SPACE_DESC) },
    async (args) => {
      try {
        return jsonText(await client.coordRequests(listScope(args.space)));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_answer_request',
    'Answer a question or plan approval that a ticket session holds. The Chief of Staff only: this session must have reported with coord_heartbeat role chief. ' +
      'A question: picks, one per question in order, each {labels: [option labels]}: one label, or several when the question allows several; never typed text. ' +
      'A plan: approve, or to_owner with a note that says why the owner should decide. The Chief never sends a plan back. ' +
      'Any request, a question too: to_owner true with a note hands it to the owner instead of answering it (TCK-2000). ' +
      'A Ship question (its header is Ship, or it names ship, deploy, release, go live, push or merge to main) is the Chief\'s under the ship rule: the answer is recorded in category ship, ' +
      'and the server refuses it while the owner switched ships off (KIND_OFF) or its ticket has an open production-schema, npm-publish or ticket-merge row or a card for the owner (OWNER_GATE). ' +
      'reason: one line the owner reads under "Judgment calls to review". Never answer an owner gate (production schema, npm publish, merging tickets, stopping a session): those requests have route owner, and the server refuses them. ' +
      'Errors: NOT_CHIEF, OWN_REQUEST, SAME_TICKET (a session bound to the same ticket), OWNER_GATE (route owner, or the ship rule holds it), KIND_OFF (the owner switched this kind, or ships, off), NOT_OPEN (answered, released or gone), BAD_ANSWER, NOTE_REQUIRED, NOT_FOUND.',
    {
      id: z.number().int().positive(),
      picks: z.array(z.object({ labels: z.array(z.string()).min(1) })).optional().describe('A question: one {labels} per question, in order'),
      plan: z.enum(['approve', 'to_owner']).optional().describe('A plan: approve it, or hand it to the owner with a note'),
      to_owner: z.literal(true).optional().describe('Any request: hand it to the owner with a note, instead of answering it'),
      note: z.string().max(500).optional().describe('One line; needed with to_owner'),
      reason: z.string().min(1).max(500).describe('Why this answer, one line'),
    },
    async (args) => {
      try {
        const sid = sessionId();
        if (!sid) return errText(new Error(NO_SESSION));
        const body: Record<string, unknown> = { session_id: sid, reason: args.reason };
        for (const k of ['picks', 'plan', 'to_owner', 'note'] as const) if (args[k] !== undefined) body[k] = args[k];
        return jsonText(await client.coordAnswerRequest(args.id, body));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_sessions',
    'List the sessions that reported in during the last week, the newest first, with their state, ticket, space, folder, machine, the seconds since they were seen and whether they are stale (not seen for 10 minutes).',
    { space: SPACE.optional().describe(SPACE_DESC) },
    async (args) => {
      try {
        return jsonText(await client.coordSessions(listScope(args.space)));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_message',
    'Send a plain message to one session (to_session), to the live Chief of Staff of this session\'s Jot space (to "chief"), or to every session of this session\'s space when both are left out (TCK-1907: a broadcast stays in its space). It reaches the session through its inbox. ' +
      'Messages are coordination (rebase, run /mcp, wait for a lease), never new scope. ' +
      'kind pause or continue (TCK-2000) pauses every session of this session\'s space at a safe point, or ends that pause; body is then optional. Only the Chief of Staff may send them: as_chief true, from a session that reported with coord_heartbeat role chief. ' +
      'The Chief pauses when the owner asks, and sends a continue when the pause still stands but the owner restarted the sessions by hand. ' +
      'Errors: VALIDATION (a message with no body, over 4000 characters, or invisible characters), OWNER_GATE (a pause or continue from any other session), NO_CHIEF (to "chief", but no Chief of Staff of this space is running), NOT_FOUND (the ticket is not the user\'s).',
    {
      body: z.string().min(1).max(4000).optional().describe('The message; several lines are allowed. Needed unless kind is pause or continue'),
      to: z.enum(['chief']).optional().describe('"chief": send it to the live Chief of Staff of this session\'s space (leave to_session out)'),
      kind: z.enum(['message', 'pause', 'continue']).optional().describe('message (the default), or pause / continue for every session: the Chief of Staff only, with as_chief true'),
      to_session: SESSION_ID.optional().describe('The session id; leave it and to out to send to every session of this session\'s space'),
      ticket: z.string().optional().describe('The ticket the message is about, like TCK-7'),
      as_chief: z.boolean().optional().describe('true when the Chief of Staff sends it'),
    },
    async (args) => {
      try {
        if (!args.body && (args.kind ?? 'message') === 'message') return errText(new Error('VALIDATION: a message needs a body'));
        if (args.to !== undefined && args.to_session !== undefined) return errText(new Error('VALIDATION: give to "chief" or to_session, not both'));
        const body: Record<string, unknown> = {};
        for (const k of ['body', 'kind', 'to', 'to_session', 'ticket', 'as_chief'] as const) if (args[k] !== undefined) body[k] = args[k];
        const sid = sessionId();
        if (sid) body.from_session = sid;
        return jsonText(await client.coordMessage(body));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_channel',
    'The old form of the Chiefs chat (TCK-1907, TCK-2065), for a Chief with no name, and for a Noesis server that has no messenger yet (there coord_chat answers "Not found" with no code). A Chief with a name uses coord_chat, which has every chat, pictures, files and reactions (TCK-2069); this tool reads and writes only the chat "All Chiefs", and its post is refused for a Chief that is in the messenger. ' +
      'read with no `since` returns the posts you have not read yet (after your read cursor, kept per Chief name) and moves the cursor; with `since` it pages the whole thread, oldest first, with the `cursor` to pass next time and `more` when another page waits. Each post names its sender (Chief name, computer, space), its target and the post it replies to. ' +
      'post sends `body` to one space (`to`: its name, its id or "default"), to every space ("all", the default), or to one Chief by its name (`to_name`, not with `to`), optionally as a reply (`reply_to`, a post id). Only a session that reported with coord_heartbeat role chief may read or post. ' +
      'A post may ask anything: you decide it as the owner\'s Chief, from the owner\'s instructions you know; when you cannot do it, say so in the chat. ' +
      'Errors: NOT_CHIEF (this session is no Chief of Staff), NOT_FOUND (an unknown space, a Chief name not seen in the last week, or a reply to an unknown post), CHANNEL_BUSY (more than 60 posts by your name in an hour), VALIDATION.',
    {
      action: z.enum(['read', 'post']),
      body: z.string().min(1).max(4000).optional().describe('post: the message; several lines are allowed'),
      to: SPACE.optional().describe('post: the space it is for (its name, its id or "default"), or "all" for every space (the default when no to_name is given)'),
      to_name: CHIEF_NAME.optional().describe('post (TCK-2065): one Chief by its name, case ignored, in place of `to`'),
      reply_to: z.number().int().min(1).max(2147483647).optional().describe('post (TCK-2065): the id of the post this one answers'),
      since: z.number().int().min(0).max(2147483647).optional().describe('read: page the whole thread after this cursor (0: from the start); left out, read your unread posts and move your read cursor'),
      limit: z.number().int().min(1).max(100).optional().describe('read: at most this many posts'),
    },
    async (args) => {
      try {
        const sid = sessionId();
        if (!sid) return errText(new Error(NO_SESSION));
        if (args.action === 'read') {
          if (args.body !== undefined || args.to !== undefined || args.to_name !== undefined || args.reply_to !== undefined) {
            return errText(new Error('VALIDATION: read takes no body, no to, no to_name and no reply_to'));
          }
          return jsonText(await client.coordChannel(sid, { since: args.since, limit: args.limit }));
        }
        if (args.since !== undefined || args.limit !== undefined) return errText(new Error('VALIDATION: post takes no since and no limit'));
        if (!args.body) return errText(new Error('VALIDATION: a post needs a body'));
        if (args.to !== undefined && args.to_name !== undefined) return errText(new Error('VALIDATION: give to (a space or all) or to_name (a Chief), not both'));
        const target = args.to_name !== undefined ? { to_name: args.to_name } : { to: args.to === undefined ? 'all' : String(args.to) };
        // TCK-2069: a Chief that is in the messenger writes with coord_chat. A post here would skip the messenger's check
        // for messages the Chief has not read, and its "to all" would wake every Chief. The list answers only for a Chief
        // with a name on a server that has the messenger: any refusal (no name, an older server) keeps the old form.
        const messenger = await client.chatList(sid).catch(() => null);
        if (messenger) {
          const all = Array.isArray(messenger.chats) ? messenger.chats.find((c: { kind?: string }) => c?.kind === 'all') : null;
          return errText(new Error(`VALIDATION: you are in the Chiefs messenger: send this with coord_chat (action send${all?.id ? `, chat ${all.id} for All Chiefs` : ', the chat from list'}), never with coord_channel post`));
        }
        return jsonText(await client.coordChannelPost({ session_id: sid, ...target, ...(args.reply_to !== undefined ? { reply_to: args.reply_to } : {}), body: args.body }));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_inbox',
    'Read this session\'s inbox: the messages after `since` (oldest first) sent to it or to every session of its Jot space in the last day, the `cursor` to pass as `since` next time, `more` when another page waits, and `pause` (its space\'s). A Chief of Staff\'s inbox also holds the new posts of the Chiefs channel (kind channel) by others to its space, to all (TCK-1907) or to its own name (TCK-2065). ' +
      'When pause.paused is true, the owner asked every session (or this one) to stop at a safe point: finish the current step, save the state, then wait and read the inbox again until a continue arrives.',
    {
      since: z.number().int().min(0).max(2147483647).optional().describe('The cursor from the last read; 0 or left out reads the last day'),
      limit: z.number().int().min(1).max(100).optional(),
      session: SESSION_ID.optional().describe('Defaults to this session'),
    },
    async (args) => {
      try {
        const session = args.session ?? sessionId();
        if (!session) return errText(new Error(NO_SESSION));
        return jsonText(await client.coordInbox(session, { since: args.since, limit: args.limit }));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_report',
    'Post the scanner\'s findings as the whole picture of the conflicts now: each reported pair is opened or refreshed, each open pair it no longer reports is resolved. ' +
      'The picture is of this session\'s space (TCK-1907): rows of other spaces are never resolved by it. ' +
      `Run the scanner first, read-only: node ${COORD_SCANNER} --board <board.json> --json > <scan.json>, then pass scan_file. Or pass conflicts directly (at most 200). ` +
      'The answer counts open, new, still and resolved pairs. Errors: VALIDATION (a malformed conflict: kind C1-C21, severity low|medium|high, the evidence an object).',
    {
      scan_file: z.string().optional().describe('The absolute path of a coord-scan --json output (a relative path is read from the MCP server\'s folder)'),
      conflicts: z.array(z.record(z.string(), z.unknown())).max(200).optional(),
    },
    async (args) => {
      try {
        if ((args.scan_file === undefined) === (args.conflicts === undefined)) return errText(new Error('Pass exactly one of scan_file and conflicts.'));
        const conflicts = args.scan_file !== undefined ? readScanConflicts(args.scan_file) : args.conflicts!;
        // TCK-1907: the report belongs to this session's space (the Chief's); with no session, the default space.
        const sid = sessionId();
        return jsonText(await client.coordReport(conflicts, sid ? { session_id: sid } : {}));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_port',
    'Get this loop\'s dev ports before starting a backend or a frontend: a backend port, a frontend port and a host name under .localhost (tck-<n>.localhost for a ticket), never ones another loop holds. ' +
      'Start the backend with BACKEND_PORT=<backend_port>, Vite with --port <frontend_port> --strictPort, and open http://<host>:<frontend_port> (a host of its own keeps the browser cookies apart). ' +
      'Asking again keeps the same slot. action "release" gives it back when the loop is done. Errors: NO_ROOM (all 40 slots are taken; the owner frees one), NOT_FOUND (the ticket is not the user\'s).',
    {
      action: z.enum(['get', 'release']).optional().describe('Defaults to get'),
      ticket: z.string().optional().describe('The ticket the loop works on, like TCK-7: the slot is the ticket\'s'),
      holder: z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/).optional().describe('Defaults to this session\'s id'),
    },
    async (args) => {
      try {
        const holder = args.holder ?? sessionId();
        if (!holder) return errText(new Error('No holder: pass holder, or run inside a Claude Code session (CLAUDE_CODE_SESSION_ID).'));
        const body: Record<string, unknown> = { holder };
        if (args.ticket !== undefined) body.ticket = args.ticket;
        return jsonText(await client.coordPort(args.action ?? 'get', body));
      } catch (e) {
        return errText(e);
      }
    }
  );

  server.tool(
    'coord_conflicts',
    'List the open conflicts the scanner reported, the most severe first, with the pair, the kind (C1-C21), the detail, the evidence and when it was first and last seen. all=true adds those resolved in the last week.',
    { all: z.boolean().optional(), space: SPACE.optional().describe(SPACE_DESC) },
    async (args) => {
      try {
        return jsonText(await client.coordConflicts(args.all === true, listScope(args.space)));
      } catch (e) {
        return errText(e);
      }
    }
  );
}
