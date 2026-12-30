/**
 * `noesis-mcp report <file> [--send]` — an error report to the maker of Noesis (TCK-2179).
 *
 * The skill /noesis-init uses it after a step failed. Without `--send` it only prints the text as it would be sent, so
 * the user reads exactly that text before they say yes. It takes tokens and keys out before it prints or sends.
 */
import { readFileSync } from 'node:fs';
import { DEFAULT_API_URL, originOf, readSavedToken } from '../credentials.js';
import { noesisOrigin } from './login.js';

type Env = Record<string, string | undefined>;

/** The server refuses a longer message. */
export const REPORT_MAX_CHARS = 8000;

export const REPORT_EXIT = { ok: 0, failed: 1, noSignIn: 2, noMaker: 3 } as const;

// The same list as the server's (src/backend/services/makerReport.ts). This package is published on its own and cannot
// import from the web app, and the text must not leave the computer with a secret in it.
const SECRETS: Array<[RegExp, string]> = [
  [/(?:\bnoem?_[A-Za-z0-9_-]{6,}|noem?_[0-9a-f]{32,}|rt_[0-9a-f]{32,})/g, '[removed]'],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, '[removed]'],
  [/\b(?:AIza[A-Za-z0-9_-]{10,}|AQ\.[A-Za-z0-9_-]{20,})/g, '[removed]'],
  [/\b(?:gh[a-z]_|github_pat_|npm_|xox[a-z]-)[A-Za-z0-9_-]{8,}/g, '[removed]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/g, '[removed]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [removed]'],
  [/(\w+:\/\/[^\s:/@]*:)[^\s@]+@/g, '$1[removed]@'],
  [/\b([A-Za-z0-9_-]*(?:token|secret|password|passwd|api[_-]?key)[A-Za-z0-9_]*)((?:\\?["'])?\s*[:=]\s*(?:\\?["'])?)(?!\[removed\])[^\s"',;\\]+/gi, '$1$2[removed]'],
];

/** The text as it is sent. The end of an error output says the most, so a text that is too long keeps its end. */
export function reportText(raw: string): string {
  const clean = SECRETS.reduce((t, [pattern, by]) => t.replace(pattern, by), raw.replace(/\u0000/g, '')).trim();
  return clean.slice(-REPORT_MAX_CHARS);
}

export const REPORT_USAGE = `usage: noesis-mcp report <text file> [--send] [--url <Noesis address>]

  (no option)   print the text as it would be sent, without tokens and keys; sends nothing
  --send        send it to the maker of Noesis, into your conversation with "Noesis" in the Messenger
  --url         another Noesis address (default: NOESIS_API_URL, else ${DEFAULT_API_URL})`;

export interface ReportCommand {
  file: string;
  send: boolean;
  url?: string;
}

/** Reads the options. Throws with the usage text on anything unknown. */
export function parseReportArgs(argv: string[]): ReportCommand {
  let file: string | undefined;
  let url: string | undefined;
  let send = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--send') send = true;
    else if (a === '--url' && argv[i + 1]) url = argv[++i];
    else if (a.startsWith('--url=') && a.length > 6) url = a.slice(6);
    else if (!a.startsWith('--') && file === undefined) file = a;
    else throw new Error(`unknown option\n${REPORT_USAGE}`); // not repeated: it can be a token
  }
  if (file === undefined) throw new Error(`no text file\n${REPORT_USAGE}`);
  return { file, send, url };
}

export interface ReportDeps {
  env?: Env;
  /** The report itself, on stdout. */
  print?: (text: string) => void;
  /** What the command has to say about it, on stderr. */
  note?: (line: string) => void;
  fetch?: typeof fetch;
}

/** Prints the report, or sends it. Returns the exit code. */
export async function runReport(command: ReportCommand, deps: ReportDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const print = deps.print ?? ((text: string) => console.log(text));
  const note = deps.note ?? ((line: string) => console.error(line));
  const text = reportText(readFileSync(command.file, 'utf8'));
  if (!text) {
    note('The file holds no text.');
    return REPORT_EXIT.failed;
  }
  const origin = noesisOrigin(command.url ?? env.NOESIS_API_URL ?? DEFAULT_API_URL);
  // A token in the variable goes only to the address that stands beside it.
  const own = env.NOESIS_API_TOKEN && env.NOESIS_API_URL && originOf(env.NOESIS_API_URL) === origin ? env.NOESIS_API_TOKEN : undefined;
  const token = own ?? readSavedToken(origin, env)?.token;

  if (!command.send) print(text);
  if (!token) {
    note(`There is no saved sign-in for ${origin} on this computer. Nothing was sent.`);
    return REPORT_EXIT.noSignIn;
  }
  if (!command.send) {
    note('Nothing was sent. Run the command again with --send to send this text.');
    return REPORT_EXIT.ok;
  }

  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(`${origin}/api/mcp/maker/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
  } catch {
    note(`${origin} does not answer. Nothing was sent.`);
    return REPORT_EXIT.failed;
  }
  if (res.ok) {
    note('Sent. The answer comes to your Messenger, in the conversation with "Noesis".');
    return REPORT_EXIT.ok;
  }
  if (res.status === 401) {
    note(`${origin} refused the saved sign-in. Nothing was sent.`);
    return REPORT_EXIT.noSignIn;
  }
  if (res.status === 404) {
    note(`${origin} has no conversation with its maker. Nothing was sent.`);
    return REPORT_EXIT.noMaker;
  }
  note(`${origin} answered ${res.status}. Nothing was sent.`);
  return REPORT_EXIT.failed;
}
