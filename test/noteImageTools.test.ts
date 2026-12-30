/**
 * upload_note_image (TCK-1936): each file is checked on this computer before any byte is sent, and
 * each uploaded picture comes back as one Markdown line.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { z } from 'zod';
import { MAX_UPLOAD_PICTURE_BYTES, pictureAlt, pictureTypeOf } from '../src/tools/noteImages.js';

type Result = { content: Array<{ type: string; text: string }>; isError?: boolean };
type Handler = (args: Record<string, unknown>) => Promise<Result>;

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');
const GIF87 = Buffer.from('GIF87a\x01\x00\x01\x00', 'latin1');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([26, 0, 0, 0]), Buffer.from('WEBPVP8L')]);

const realFetch = globalThis.fetch;
let dir: string;
const file = (name: string, bytes: Buffer | string) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, bytes);
  return p;
};
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noesis-pictures-')); });
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });
afterEach(() => { globalThis.fetch = realFetch; vi.unstubAllEnvs(); });

type Seen = { url: string; method?: string; headers: Record<string, string>; filename: unknown; type: string; bytes: Buffer };

/** A server that answers each upload with the next reply, and keeps what it received. */
function fakeServer(replies: Array<{ status: number; body: unknown }>) {
  const seen: Seen[] = [];
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const form = init?.body as FormData;
    const blob = form.get('file') as Blob;
    seen.push({
      url: String(url), method: init?.method, headers: init?.headers as Record<string, string>,
      filename: form.get('filename'), type: blob.type, bytes: Buffer.from(await blob.arrayBuffer()),
    });
    const r = replies[seen.length - 1] ?? replies[replies.length - 1];
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
  return seen;
}
const stored = (token: string) => ({ status: 201, body: { url: `/api/note-images/${token}`, token, reused: false } });

let schema: z.ZodObject<z.ZodRawShape>;
let description = '';
let handler: Handler;
beforeAll(async () => {
  const { NoesisClient } = await import('../src/api/NoesisClient.js');
  const { registerNoteImageTools } = await import('../src/tools/noteImages.js');
  const server = {
    tool: (name: string, text: string, shape: z.ZodRawShape, run: Handler) => {
      expect(name).toBe('upload_note_image');
      description = text;
      schema = z.object(shape);
      handler = run;
    },
  };
  registerNoteImageTools(server as never, new NoesisClient('https://example.test/', 'noe_x'));
});
const run = (...paths: string[]) => handler({ paths });
const textOf = (r: Result) => r.content[0].text;

describe('pictureTypeOf', () => {
  it('reads the four types from the first bytes', () => {
    expect([PNG, JPEG, GIF, GIF87, WEBP].map(pictureTypeOf))
      .toEqual(['image/png', 'image/jpeg', 'image/gif', 'image/gif', 'image/webp']);
  });
  it('answers null for anything else', () => {
    const others = ['', 'NOESIS_API_TOKEN=noe_x', '<svg xmlns="http://www.w3.org/2000/svg"/>', '%PDF-1.7', 'GIF88a', 'RIFFxxxxWAVE', 'BM'];
    for (const text of others) expect(pictureTypeOf(Buffer.from(text, 'latin1')), text).toBeNull();
    expect(pictureTypeOf(PNG.subarray(0, 7))).toBeNull();
    // Each signature is whole: no byte of it may be missing or different.
    for (const whole of [PNG.subarray(0, 8), JPEG.subarray(0, 3), GIF.subarray(0, 6), WEBP.subarray(0, 12)]) {
      expect(pictureTypeOf(whole)).not.toBeNull();
      for (const at of whole.keys()) {
        if (whole.length === 12 && at >= 4 && at < 8) continue; // RIFF's length field
        const changed = Buffer.from(whole);
        changed[at] ^= 0x40;
        expect(pictureTypeOf(changed), `${whole.toString('latin1')} at ${at}`).toBeNull();
      }
    }
  });
  it('answers null when a signature stands after the first byte', () => {
    for (const picture of [PNG, JPEG, GIF, WEBP]) {
      for (const before of ['%PDF-1.7\n', 'x', 'NOESIS_API_TOKEN=noe_x\n']) {
        expect(pictureTypeOf(Buffer.concat([Buffer.from(before), picture]))).toBeNull();
      }
    }
  });
});

describe('upload_note_image', () => {
  it('sends the bytes, the name and the type with the API token, and returns one Markdown line per picture', async () => {
    const seen = fakeServer([stored('t1'), stored('t2')]);
    const a = file('screen shot 螢幕.png', PNG);
    const b = file('photo.jpg', JPEG);
    const r = await run(a, b);
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toBe(
      'Uploaded 2 of 2 pictures.\n\nPut each line in the note where its picture belongs:\n\n' +
      '![screen shot 螢幕.png](/api/note-images/t1)\n![photo.jpg](/api/note-images/t2)');
    expect(seen.map((s) => [s.method, s.url, s.filename, s.type])).toEqual([
      ['POST', 'https://example.test/api/mcp/note-images', 'screen shot 螢幕.png', 'image/png'],
      ['POST', 'https://example.test/api/mcp/note-images', 'photo.jpg', 'image/jpeg'],
    ]);
    expect(seen[0].bytes.equals(PNG)).toBe(true);
    expect(seen[0].headers.Authorization).toBe('Bearer noe_x');
    expect(Object.keys(seen[0].headers).map((h) => h.toLowerCase())).not.toContain('content-type');
  });

  it('takes the type from the bytes, not from the file name', async () => {
    const seen = fakeServer([stored('t1')]);
    await run(file('really-a-gif.png', GIF));
    expect(seen[0].type).toBe('image/gif');
  });

  it('refuses each bad file before any byte is sent', async () => {
    const seen = fakeServer([stored('t1')]);
    const secret = file('secret.png', 'NOESIS_API_TOKEN=noe_secret');
    const svg = file('drawing.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const empty = file('empty.png', '');
    const big = file('big.png', Buffer.concat([PNG, Buffer.alloc(MAX_UPLOAD_PICTURE_BYTES + 1 - PNG.length)]));
    const missing = path.join(dir, 'missing.png');
    const r = await run('shots/a.png', './a.png', missing, dir, secret, svg, empty, big);
    expect(seen).toHaveLength(0);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe([
      'Uploaded 0 of 8 pictures.', '', 'Not uploaded:',
      '- shots/a.png: not an absolute path on this computer',
      '- ./a.png: not an absolute path on this computer',
      `- ${missing}: no such file`,
      `- ${dir}: not a file`,
      `- ${secret}: not a PNG, JPEG, GIF or WebP picture`,
      `- ${svg}: not a PNG, JPEG, GIF or WebP picture`,
      `- ${empty}: not a PNG, JPEG, GIF or WebP picture`,
      `- ${big}: 4.5 MB is over the 4.4 MB limit; save a smaller copy first`,
    ].join('\n'));
  });

  it('sends a picture of exactly the limit', async () => {
    const seen = fakeServer([stored('t1')]);
    const r = await run(file('limit.png', Buffer.concat([PNG, Buffer.alloc(MAX_UPLOAD_PICTURE_BYTES - PNG.length)])));
    expect(r.isError).toBeUndefined();
    expect(seen[0].bytes.length).toBe(4_400_000);
  });

  it('keeps going after a picture that failed, and is no error while one was uploaded', async () => {
    fakeServer([{ status: 400, body: { error: 'This file is not a picture', error_code: 'NOT_A_PICTURE' } }, stored('t2')]);
    const a = file('a.png', PNG);
    const b = file('b.png', PNG);
    const r = await run(a, path.join(dir, 'missing.png'), b);
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toBe([
      'Uploaded 1 of 3 pictures.', '', 'Put each line in the note where its picture belongs:', '',
      '![b.png](/api/note-images/t2)', '', 'Not uploaded:',
      `- ${a}: This file is not a picture [NOT_A_PICTURE]`,
      `- ${path.join(dir, 'missing.png')}: no such file`,
    ].join('\n'));
  });

  it('gives an unreadable file its own reason, and still uploads the others', async () => {
    const seen = fakeServer([stored('t1')]);
    const good = file('good.png', PNG);
    const below = path.join(good, 'below-a-file.png');
    const pdf = file('scan.png', Buffer.concat([Buffer.from('%PDF-1.7\n'), JPEG]));
    const readFile = vi.spyOn(fs.promises, 'readFile').mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    const locked = file('locked.png', PNG);
    const r = await run(locked, below, pdf, good);
    readFile.mockRestore();
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toBe([
      'Uploaded 1 of 4 pictures.', '', 'Put each line in the note where its picture belongs:', '',
      '![good.png](/api/note-images/t1)', '', 'Not uploaded:',
      `- ${locked}: cannot be read (EACCES)`,
      `- ${below}: cannot be read (ENOTDIR)`,
      `- ${pdf}: not a PNG, JPEG, GIF or WebP picture`,
    ].join('\n'));
    expect(seen).toHaveLength(1);
  });

  it('says how to renew an expired API token', async () => {
    fakeServer([{ status: 401, body: { error: 'API token has expired', error_code: 'API_TOKEN_EXPIRED' } }]);
    const a = file('a.png', PNG);
    const r = await run(a);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain(`- ${a}: API token has expired — extend it in Noesis Settings → API Tokens [API_TOKEN_EXPIRED]`);
  });

  it('names the HTTP status when the answer is not JSON', async () => {
    fakeServer([{ status: 413, body: 'Request Entity Too Large' }]);
    const a = file('a.png', PNG);
    const r = await run(a);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain(`- ${a}: HTTP 413`);
  });

  it('expands ~ to the home folder', async () => {
    const seen = fakeServer([stored('t1')]);
    file('home.png', PNG);
    const homedir = vi.spyOn(os, 'homedir').mockReturnValue(dir);
    try {
      expect(textOf(await run('~/home.png'))).toContain('![home.png](/api/note-images/t1)');
    } finally {
      homedir.mockRestore();
    }
    expect(seen).toHaveLength(1);
  });

  it('escapes the characters of a file name that would end the alt text', () => {
    expect(pictureAlt('shot [1] a\\b\n(2).png')).toBe('shot \\[1\\] a\\\\b (2).png');
  });

  it('takes 1 to 20 paths', () => {
    const paths = (n: number) => schema.safeParse({ paths: Array.from({ length: n }, (_, i) => `/p/${i}.png`) }).success;
    expect([0, 1, 20, 21].map(paths)).toEqual([false, true, true, false]);
    for (const bad of [{}, { paths: '/p/a.png' }, { paths: [''] }, { paths: [1] }]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('says what the link is for, and that whoever has it can open the picture', () => {
    expect(description).toMatch(/shows them on every computer/);
    expect(description).toMatch(/then run sync_notes/);
    expect(description).toMatch(/Anyone who has the link can open the picture without signing in/);
  });

  it('is registered with the other tools, and the README names it', async () => {
    const { registerTools } = await import('../src/tools/index.js');
    const names: string[] = [];
    registerTools({ tool: (name: string) => { names.push(name); } } as never, { client: {} as never });
    expect(names.filter((n) => n === 'upload_note_image')).toHaveLength(1);
    expect(fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8')).toMatch(/^- `upload_note_image` — /m);
  });
});
