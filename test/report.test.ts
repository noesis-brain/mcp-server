/**
 * TCK-2179 AC9: `noesis-mcp report` shows the text before it sends it, sends it only with --send and a saved sign-in,
 * and never sends a token or a key.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseReportArgs, REPORT_EXIT, REPORT_MAX_CHARS, reportText, runReport } from '../src/cli/report.js';
import { saveToken } from '../src/credentials.js';

const TOKEN = `noe_${'a1'.repeat(20)}`;
const HEX = '0123456789abcdef'.repeat(4);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'noesis-report-'));
// The sign-in is found by NOESIS_AGENT_RUN_DIR or the real home folder, never by the HOME of this object.
const env = { NOESIS_AGENT_RUN_DIR: path.join(home, '.noesis-agent') };
const file = path.join(home, 'report.txt');
const printed: string[] = [];
const said: string[] = [];
const fetchMock = vi.fn<typeof fetch>();
const run = (args: string[], more: Record<string, string> = {}) =>
  runReport(parseReportArgs([file, ...args]), { env: { ...env, ...more }, print: (t) => printed.push(t), note: (l) => said.push(l), fetch: fetchMock });

beforeEach(() => {
  printed.length = said.length = 0;
  fetchMock.mockReset().mockResolvedValue(new Response('{}', { status: 201 }));
  fs.rmSync(path.join(home, '.noesis-agent'), { recursive: true, force: true });
  fs.writeFileSync(file, `login failed\nAuthorization: Bearer ${TOKEN}\n`);
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));
const signIn = (url = 'https://noesisbrain.com') => saveToken(url, { token: TOKEN } as never, env);

describe('reportText', () => {
  it.each([
    ['a Noesis token', `refused ${TOKEN}`, TOKEN],
    ['an OAuth token', `refused noem_${HEX}`, HEX],
    ['a sign-in token', `rt_${HEX.slice(0, 40)}`, HEX.slice(0, 40)],
    ['a Claude key', 'sk-ant-api03-AbCd_12-xyz', 'sk-ant-api03'],
    ['a Google key', 'AIzaSyA1234567890abcdefghij', 'AIzaSyA1234567890'],
    ['a bearer value of another server', 'Authorization: Bearer Zm9vYmFyYmF6cXV4', 'Zm9vYmFy'],
    ['a newer Google key', 'AQ.Ab8RN6Jabcdefghijklmnop', 'Ab8RN6J'],
    ['a GitHub token', 'ghp_16C7e42F292c6912E7', 'ghp_16C7'],
    ['a JWT', 'eyJhbGciOi.eyJzdWIiOiIx.sflKxwRJSM', 'eyJzdWIi'],
    ['a database password', ['postgres://me', ':pa55word@db.example/x'].join(''), 'pa55word'],
    ['an AWS secret', 'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENG', 'wJalrXUtn'],
    ['an escaped JSON field', '{\\"token\\":\\"qwertz12\\"}', 'qwertz12'],
  ])('removes %s', (_what, text, secret) => {
    expect(reportText(text)).not.toContain(secret);
    expect(reportText(text)).toContain('[removed]');
  });

  it('takes secrets out before it cuts a long text, so no part of a token is left at the cut', () => {
    expect(reportText(`${TOKEN} ${'x'.repeat(REPORT_MAX_CHARS - 20)}`)).not.toContain(TOKEN.slice(-10));
  });

  it('keeps an ordinary error text, and the end of a text that is too long', () => {
    const text = 'Error: connect ECONNREFUSED 127.0.0.1:443\nExit code 1';
    expect(reportText(`  ${text}\n`)).toBe(text);
    const long = reportText(`start ${'x'.repeat(REPORT_MAX_CHARS)} end`);
    expect([long.length, long.endsWith(' end'), long.includes('start')]).toEqual([REPORT_MAX_CHARS, true, false]);
  });
});

describe('noesis-mcp report', () => {
  it('without --send prints the text that would be sent, and sends nothing', async () => {
    signIn();
    expect(await run([])).toBe(REPORT_EXIT.ok);
    expect(printed).toEqual(['login failed\nAuthorization: Bearer [removed]']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('with --send sends exactly that text with the saved sign-in', async () => {
    signIn();
    expect(await run(['--send'])).toBe(REPORT_EXIT.ok);
    expect(fetchMock.mock.calls).toEqual([['https://noesisbrain.com/api/mcp/maker/messages', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'login failed\nAuthorization: Bearer [removed]' }),
    }]]);
    expect(printed).toEqual([]);
  });

  it('without a saved sign-in prints the text to copy, and sends nothing', async () => {
    expect(await run([])).toBe(REPORT_EXIT.noSignIn);
    expect(await run(['--send'])).toBe(REPORT_EXIT.noSignIn);
    expect(printed).toEqual(['login failed\nAuthorization: Bearer [removed]']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends no token over plain http to another computer', async () => {
    const more = { NOESIS_API_TOKEN: TOKEN, NOESIS_API_URL: 'http://example.com' };
    await expect(run(['--send'], more)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the sign-in of the address that it sends to', async () => {
    signIn('http://localhost:5555');
    expect(await run(['--send'])).toBe(REPORT_EXIT.noSignIn);
    expect(await run(['--send', '--url', 'http://localhost:5555'])).toBe(REPORT_EXIT.ok);
    expect(fetchMock.mock.calls[0]![0]).toBe('http://localhost:5555/api/mcp/maker/messages');
  });

  it('sends the token of the variable only to the address beside it', async () => {
    const more = { NOESIS_API_TOKEN: TOKEN, NOESIS_API_URL: 'http://localhost:5555' };
    expect(await run(['--send'], more)).toBe(REPORT_EXIT.ok);
    expect(await run(['--send', '--url', 'https://noesisbrain.com'], more)).toBe(REPORT_EXIT.noSignIn);
    expect(await run(['--send'], { NOESIS_API_TOKEN: TOKEN })).toBe(REPORT_EXIT.noSignIn);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, REPORT_EXIT.noSignIn],
    [404, REPORT_EXIT.noMaker],
    [500, REPORT_EXIT.failed],
  ])('says that nothing was sent when the server answers %i', async (status, exit) => {
    signIn();
    fetchMock.mockResolvedValue(new Response('{}', { status }));
    expect(await run(['--send'])).toBe(exit);
    expect(said.join(' ')).toContain('Nothing was sent.');
  });

  it('also when the server does not answer, or the file is empty', async () => {
    signIn();
    fetchMock.mockRejectedValue(new Error('offline'));
    expect(await run(['--send'])).toBe(REPORT_EXIT.failed);
    fs.writeFileSync(file, '  \n');
    fetchMock.mockClear();
    expect(await run(['--send'])).toBe(REPORT_EXIT.failed);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads its options and repeats no unknown one', () => {
    expect(parseReportArgs(['a.txt', '--send', '--url=http://localhost:1'])).toEqual({ file: 'a.txt', send: true, url: 'http://localhost:1' });
    expect(() => parseReportArgs([])).toThrow('no text file');
    expect(() => parseReportArgs(['a.txt', TOKEN])).toThrow('unknown option');
    expect(() => parseReportArgs(['a.txt', TOKEN])).not.toThrow(TOKEN);
  });
});
