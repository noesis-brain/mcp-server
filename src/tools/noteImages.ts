/**
 * Note picture upload (TCK-1936): upload_note_image puts local picture files into Noesis.
 *
 * A note shows a picture on every computer only when Noesis hosts it, as
 * `![name](/api/note-images/<token>)`. A local path shows on no computer, and a link to a site that
 * needs a login (a Jira attachment) shows only in a browser signed in to that site.
 *
 * The link is public to whoever has it. So each file is checked on this computer before any byte is
 * sent: it must be a regular file, small enough for the server, and a picture by its first bytes,
 * whatever its name says. The server checks the type again.
 */
import { promises as fs } from 'fs';
import path from 'path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { expandHome, type NoesisClient } from '../api/NoesisClient.js';

/** Vercel refuses a request over 4,500,000 bytes; the rest is room for the multipart framing. */
export const MAX_UPLOAD_PICTURE_BYTES = 4_400_000;
export const MAX_UPLOAD_PICTURES = 20;

const UPLOAD_NOTE_IMAGE_DESCRIPTION =
  'Upload picture files from this computer into Noesis, so that a note shows them on every computer. ' +
  'Returns one Markdown line per picture, ![name](/api/note-images/<token>): put it in the note where the ' +
  'picture belongs, then run sync_notes. Use it for a screenshot or any picture a note needs; a local path, ' +
  'a data: URI, or a link to a site that needs a login does not work in a note. PNG, JPEG, GIF and WebP, ' +
  'at most 4.4 MB each. Uploading the same picture again returns the same link. Anyone who has the link can ' +
  'open the picture without signing in.';

/** The picture type by the file's first bytes, or null when it is none of the four types. */
export function pictureTypeOf(bytes: Buffer): string | null {
  const ascii = (from: number, to: number) => bytes.toString('latin1', from, to);
  if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (ascii(0, 3) === '\xff\xd8\xff') return 'image/jpeg';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** A file name as Markdown alt text: one line, with the characters that would end it escaped. */
export function pictureAlt(fileName: string): string {
  return fileName.replace(/\s+/g, ' ').replace(/[\\[\]]/g, '\\$&').trim();
}

type LocalPicture = { ok: true; bytes: Buffer; mimeType: string; name: string } | { ok: false; reason: string };

/** Read one local picture, or say why it cannot be uploaded. Nothing is sent from here. */
export async function readLocalPicture(input: string): Promise<LocalPicture> {
  const file = expandHome(input);
  if (!path.isAbsolute(file)) return { ok: false, reason: 'not an absolute path on this computer' };
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return { ok: false, reason: 'not a file' };
    if (stat.size > MAX_UPLOAD_PICTURE_BYTES) {
      return { ok: false, reason: `${(Math.ceil(stat.size / 1e5) / 10).toFixed(1)} MB is over the 4.4 MB limit; save a smaller copy first` };
    }
    const bytes = await fs.readFile(file);
    const mimeType = pictureTypeOf(bytes);
    if (!mimeType) return { ok: false, reason: 'not a PNG, JPEG, GIF or WebP picture' };
    return { ok: true, bytes, mimeType, name: path.basename(file) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { ok: false, reason: code === 'ENOENT' ? 'no such file' : `cannot be read (${code ?? (error as Error).message})` };
  }
}

export function registerNoteImageTools(server: McpServer, client: NoesisClient): void {
  server.tool(
    'upload_note_image',
    UPLOAD_NOTE_IMAGE_DESCRIPTION,
    {
      paths: z
        .array(z.string().min(1))
        .min(1)
        .max(MAX_UPLOAD_PICTURES)
        .describe(`Absolute paths of the picture files on this computer (~ allowed), 1 to ${MAX_UPLOAD_PICTURES}`),
    },
    async ({ paths }) => {
      const lines: string[] = [];
      const failed: string[] = [];
      for (const input of paths) {
        const picture = await readLocalPicture(input);
        if (!picture.ok) {
          failed.push(`- ${input}: ${picture.reason}`);
          continue;
        }
        try {
          const { url } = await client.uploadNoteImage(picture.bytes, picture.name, picture.mimeType);
          lines.push(`![${pictureAlt(picture.name)}](${url})`);
        } catch (error) {
          failed.push(`- ${input}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const parts = [`Uploaded ${lines.length} of ${paths.length} picture${paths.length === 1 ? '' : 's'}.`];
      if (lines.length) parts.push(`Put each line in the note where its picture belongs:\n\n${lines.join('\n')}`);
      if (failed.length) parts.push(`Not uploaded:\n${failed.join('\n')}`);
      const text = parts.join('\n\n');
      return { content: [{ type: 'text' as const, text }], ...(lines.length ? {} : { isError: true }) };
    },
  );
}
