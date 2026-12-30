/**
 * `noesis-mcp login` — sign in with the browser, and save the API token on this computer (TCK-2154).
 *
 * The steps:
 *  1. It starts a small web server on 127.0.0.1, which only this computer can reach.
 *  2. It asks Noesis for a sign-in page (OAuth with PKCE, scope `mcp:local`), prints its address and opens it.
 *  3. The user presses Allow. The browser then calls the small web server with a code.
 *  4. It exchanges the code for a new API token, tries the token once, and saves it (src/credentials.ts).
 *
 * The token never goes into the output. This command changes no file of Claude Code: the skill
 * /noesis-init registers the MCP server with a command that the user can read.
 *
 * Exit codes: 0 signed in (or already signed in), 1 failed, 2 the user pressed Deny, 3 no answer in time.
 */
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { checkToken } from '../agent/tokenState.js';
import { credentialsPath, DEFAULT_API_URL, isApiToken, readSavedToken, saveToken } from '../credentials.js';
import { machineLabel } from '../machineLabel.js';

type Env = Record<string, string | undefined>;

export const LOGIN_WAIT_MS = 5 * 60_000;
const REQUEST_MS = 20_000;
const SCOPE = 'mcp:local';
/** The error names of OAuth 2.0 that can come back. Any other text of the caller is never repeated. */
const KNOWN_ERRORS: ReadonlySet<string> = new Set([
  'invalid_request', 'unauthorized_client', 'unsupported_response_type', 'invalid_scope', 'server_error', 'temporarily_unavailable',
]);

export const EXIT = { ok: 0, failed: 1, denied: 2, timedOut: 3 } as const;

export interface LoginOptions {
  url: string;
  force: boolean;
  open: boolean;
}

export interface LoginDeps {
  env?: Env;
  print?: (line: string) => void;
  openBrowser?: (url: string) => void;
  waitMs?: number;
  label?: () => string;
}

/** A failure that is told to the user in one line. */
class LoginError extends Error {
  constructor(message: string, readonly exitCode: number = EXIT.failed) {
    super(message);
  }
}

/**
 * The Noesis address without a path. The token travels to this address, so it must be https, or http on
 * this computer (a test server). Throws with one line for anything else. The line never repeats the
 * address: a token can be in it by mistake.
 */
export function noesisOrigin(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new LoginError('The Noesis address is not a web address.');
  }
  const here = ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname) || u.hostname.endsWith('.localhost');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && here)) {
    throw new LoginError('The Noesis address is refused: it must start with https, or be on this computer.');
  }
  return u.origin;
}

/** Opens a page in the user's browser. A computer without one is no error: the address is printed too. */
export function openInBrowser(url: string, platform: NodeJS.Platform = process.platform, run: typeof spawn = spawn): void {
  const [command, args] =
    platform === 'darwin' ? ['open', [url]]
    : platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : ['xdg-open', [url]];
  const child = run(command as string, args as string[], { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}

const base64url = (b: Buffer) => b.toString('base64url');

/** The address, or null for a text that is none. (URL.canParse is missing before Node 18.17.) */
function parseUrl(text: string, base: string): URL | null {
  try {
    return new URL(text, base);
  } catch {
    return null;
  }
}

/** fetch for the check of a token: a server that never answers must not hold the command. */
const timedFetch: typeof fetch = (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(REQUEST_MS) });

async function call(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_MS) });
  } catch {
    throw new LoginError(`${new URL(url).origin} does not answer. Check your network connection, then run this command again.`);
  }
}
const json = async (res: Response): Promise<Record<string, unknown>> => {
  const body: unknown = await res.json().catch(() => null);
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
};
const TOO_OLD = 'This Noesis server does not know this sign-in yet. Try again in a few minutes. If it fails again, create a token in Settings, API Tokens.';

/** Registers this program and asks for a sign-in page. Returns the page's address and the client's id. */
async function requestPage(origin: string, redirect: string, label: string, state: string, verifier: string): Promise<{ page: string; clientId: string }> {
  const reg = await call(`${origin}/api/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [redirect], client_name: `Claude Code on ${label}` }),
  });
  const clientId = (await json(reg)).client_id;
  if (reg.status === 404) throw new LoginError(TOO_OLD);
  if (typeof clientId !== 'string') throw new LoginError(`Noesis refused to start the sign-in (HTTP ${reg.status}). Try again in a few minutes.`);

  const ask = new URL(`${origin}/api/oauth/authorize`);
  const query = {
    response_type: 'code', client_id: clientId, redirect_uri: redirect, scope: SCOPE, state,
    code_challenge: base64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
  };
  for (const [k, v] of Object.entries(query)) ask.searchParams.set(k, v);
  const res = await call(ask.toString());
  const to = res.headers.get('location');
  const page = to ? parseUrl(to, origin) : null;
  if (!page) throw new LoginError(`Noesis refused to start the sign-in (HTTP ${res.status}). Try again in a few minutes.`);
  // A refusal goes to our own redirect address. It is read here, before any browser opens.
  if (page.searchParams.has('error')) {
    if (page.searchParams.get('error') === 'invalid_scope') throw new LoginError(TOO_OLD);
    throw new LoginError('Noesis refused to start the sign-in. Try again in a few minutes.');
  }
  noesisOrigin(page.toString());
  return { page: page.toString(), clientId };
}

/** The code for a new API token, tried once. */
async function exchange(origin: string, form: Record<string, string>): Promise<{ token: string; name: string; expiresAt: string; daysLeft: number }> {
  const res = await call(`${origin}/api/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', ...form }) });
  const body = await json(res);
  if (!res.ok || !isApiToken(body.access_token)) throw new LoginError(`Noesis gave no token (HTTP ${res.status}). Run this command again.`);
  const check = await checkToken(origin, body.access_token, timedFetch);
  if (check.kind !== 'ok') throw new LoginError('Noesis gave a token that does not work. Run this command again.');
  return { token: body.access_token, name: check.name, expiresAt: check.expiresAt, daysLeft: check.daysLeft };
}

const page = (title: string, text: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${title}</title><style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;margin:0 1.5rem;text-align:center;color-scheme:light dark}h1{font-size:1.4rem}</style></head>
<body><h1>${title}</h1><p>${text}</p></body></html>`;

function answer(res: http.ServerResponse, status: number, title: string, text: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", Connection: 'close',
  });
  res.end(page(title, text));
}

/** Signs in, and saves the token. Returns the exit code; it prints every message itself. */
export async function runLogin(options: LoginOptions, deps: LoginDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const print = deps.print ?? ((line: string) => console.log(line));
  let server: http.Server | null = null;
  let timer: NodeJS.Timeout | undefined;
  try {
    const origin = noesisOrigin(options.url);

    const saved = options.force ? null : readSavedToken(origin, env);
    if (saved) {
      const check = await checkToken(origin, saved.token, timedFetch);
      if (check.kind === 'ok') {
        print(`Already signed in: the token "${check.name}" is valid for ${check.daysLeft} more days. Nothing was changed.`);
        return EXIT.ok;
      }
      if (check.kind === 'skip') throw new LoginError(`${origin} does not answer, so the saved token could not be checked. Nothing was changed.`);
    }

    const state = base64url(randomBytes(32));
    const verifier = base64url(randomBytes(32));
    let redirect = '';
    let clientId = '';
    let used = false;
    const finished = new Promise<{ name: string; daysLeft: number }>((resolve, reject) => {
      server = http.createServer((req, res) => {
        // Any program on this computer can call this port, also with an address that cannot be read.
        const at = parseUrl(req.url ?? '/', 'http://127.0.0.1');
        if (!at || req.method !== 'GET' || at.pathname !== '/callback') return answer(res, 404, 'Not found', 'This address belongs to a Noesis sign-in.');
        // Any page on this computer can call this address. Without the state of this sign-in the call changes nothing.
        if (at.searchParams.get('state') !== state) return answer(res, 400, 'This is not the running sign-in', 'Go back to the page that the command opened.');
        if (used) return answer(res, 409, 'This sign-in is finished', 'You can close this page.');
        // From here on the waiting time does not count any more: the user has answered.
        used = true;
        const code = at.searchParams.get('code');
        if (!code) {
          const error = at.searchParams.get('error') ?? '';
          const denied = error === 'access_denied';
          answer(res, 200, denied ? 'You pressed Deny' : 'The sign-in failed', 'Nothing was changed. You can close this page.');
          return reject(denied
            ? new LoginError('You pressed Deny. Nothing was changed.', EXIT.denied)
            : new LoginError(`The sign-in failed${KNOWN_ERRORS.has(error) ? ` (${error})` : ''}. Run this command again.`));
        }
        exchange(origin, { code, code_verifier: verifier, redirect_uri: redirect, client_id: clientId })
          .then((t) => {
            saveToken(origin, { token: t.token, name: t.name, expiresAt: t.expiresAt, savedAt: new Date().toISOString() }, env);
            answer(res, 200, 'Noesis is connected', 'You can close this page and go back to Claude Code.');
            resolve({ name: t.name, daysLeft: t.daysLeft });
          })
          .catch((err) => {
            answer(res, 500, 'The sign-in failed', 'The command in your terminal says why.');
            reject(err);
          });
      });
    });
    finished.catch(() => {}); // an answer may come before the race below starts
    const listening = server as unknown as http.Server;
    await new Promise<void>((resolve, reject) => {
      listening.once('error', () => reject(new LoginError('This computer allows no local web server on 127.0.0.1, so the browser cannot answer.')));
      listening.listen(0, '127.0.0.1', resolve);
    });
    redirect = `http://127.0.0.1:${(listening.address() as AddressInfo).port}/callback`;

    const waitMs = deps.waitMs ?? LOGIN_WAIT_MS;
    const start = await requestPage(origin, redirect, (deps.label ?? machineLabel)(), state, verifier);
    clientId = start.clientId;
    print('Open this page in your browser, sign in, and press Allow:');
    print(`  ${start.page}`);
    print(`Waiting for up to ${Math.max(1, Math.round(waitMs / 60_000))} minutes...`);
    if (options.open) (deps.openBrowser ?? openInBrowser)(start.page);

    const tooLate = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // An answer that is being exchanged now ends by itself: each of its requests has a time limit.
        if (!used) reject(new LoginError('Nobody pressed Allow in time. Run this command again.', EXIT.timedOut));
      }, waitMs);
    });
    const done = await Promise.race([finished, tooLate]);
    print(`Signed in. The token "${done.name}" is saved in ${credentialsPath(env)} and is valid for ${done.daysLeft} days.`);
    return EXIT.ok;
  } catch (err) {
    if (err instanceof LoginError) {
      print(err.message);
      return err.exitCode;
    }
    // The text of an unknown error can hold anything, so only its kind is told.
    print(`The sign-in failed (${err instanceof Error ? (err as NodeJS.ErrnoException).code ?? err.name : 'unknown error'}).`);
    return EXIT.failed;
  } finally {
    clearTimeout(timer);
    (server as http.Server | null)?.close();
    (server as http.Server | null)?.closeIdleConnections?.(); // Node 18.0 and 18.1 do not have it
  }
}

export const LOGIN_USAGE = `usage: noesis-mcp login [--url <Noesis address>] [--force] [--no-open]
       noesis-mcp login --check [--url <Noesis address>]

  (no option)   sign in with the browser, and save the API token on this computer
  --check       show what is installed and whether the token works, as JSON; changes nothing
  --url         another Noesis address (default ${DEFAULT_API_URL})
  --force       sign in again although a valid token is saved
  --no-open     print the address of the page and open no browser`;

export interface LoginCommand extends LoginOptions {
  check: boolean;
}

/** Reads the options. Throws with the usage text on anything unknown. */
export function parseLoginArgs(argv: string[]): LoginCommand {
  const command: LoginCommand = { url: DEFAULT_API_URL, force: false, open: true, check: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--force') command.force = true;
    else if (a === '--no-open') command.open = false;
    else if (a === '--check') command.check = true;
    else if (a === '--url' && argv[i + 1]) command.url = argv[++i];
    else if (a.startsWith('--url=') && a.length > 6) command.url = a.slice(6);
    else throw new Error(`unknown option\n${LOGIN_USAGE}`); // not repeated: it can be a token
  }
  return command;
}
