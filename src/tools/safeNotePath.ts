/**
 * The one place where the MCP client joins a folder with a note path (TCK-2073, finding AGENT-2).
 *
 * A note's relative path comes from the server, and a sync-state key comes from a file on disk.
 * Neither is trusted: a path that leaves its folder would make the client write, read or remove
 * a file anywhere on the user's disk. So every such join goes through `safeNotePath`.
 *
 * The rule has two parts:
 *   1. The forms that the Noesis server refuses too: an empty path, a NUL byte, a leading `/` or
 *      `\`, a drive prefix such as `C:`, a leading `~`, a `..` segment (with `/` or `\` as the
 *      separator), and a path that does not end in `.md` (compared without case). The server
 *      has its own copy of this list, because this npm package cannot import the server's code.
 *   2. The joined path must resolve below the folder.
 *   3. The folder must be an absolute path. A root with no path on this computer has the
 *      folder `''`, and Node reads `''` or a relative folder as the working folder of the
 *      process. A file path that `move_note` checks must be absolute for the same reason.
 *
 * Not covered: a symbolic link inside the folder that points outside it.
 */
import * as path from 'path';

/** The reason why a note path is refused, or null when the path may be joined with a folder. */
export function relativeNotePathProblem(value: unknown): string | null {
  if (typeof value !== 'string') return 'the path is not a text';
  if (value.length === 0) return 'the path is empty';
  if (value.includes('\0')) return 'the path holds a NUL byte';
  if (value[0] === '/' || value[0] === '\\') return 'the path starts with a slash';
  if (/^[A-Za-z]:/.test(value)) return 'the path starts with a drive letter';
  if (value[0] === '~') return 'the path starts with ~';
  if (value.split(/[\\/]/).includes('..')) return 'the path holds a .. segment';
  if (!value.toLowerCase().endsWith('.md')) return 'the path does not end in .md';
  return null;
}

/** True when `folder` is a text that is an absolute path: a place on this computer that can hold notes. */
export function isAbsoluteFolder(folder: unknown): folder is string {
  return typeof folder === 'string' && path.isAbsolute(folder);
}

/**
 * True when `candidate` resolves to a place below `folder` (the folder itself does not count).
 * A folder that is no absolute path has nothing below it.
 */
export function isBelowFolder(folder: string, candidate: string): boolean {
  if (!isAbsoluteFolder(folder)) return false;
  const rest = path.relative(path.resolve(folder), path.resolve(folder, candidate));
  return rest !== '' && rest !== '..' && !rest.startsWith(`..${path.sep}`) && !path.isAbsolute(rest);
}

/** A note path that the client refuses to join with a folder. `reason` says why. */
export class UnsafeNotePathError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`unsafe note path: ${reason}`);
    this.name = 'UnsafeNotePathError';
    this.reason = reason;
  }
}

/**
 * `folder` joined with `relativePath`, as `path.join` gives it.
 * Throws `UnsafeNotePathError` for a path that the rule refuses.
 */
export function safeNotePath(folder: string, relativePath: unknown): string {
  const problem = relativeNotePathProblem(relativePath);
  if (problem) throw new UnsafeNotePathError(problem);
  const text = relativePath as string;
  if (!isAbsoluteFolder(folder)) throw new UnsafeNotePathError('the notes folder has no absolute path on this computer');
  if (!isBelowFolder(folder, text)) throw new UnsafeNotePathError('the path resolves outside its folder');
  return path.join(folder, text);
}

/**
 * The reason why an absolute file path is no note file below one of the folders, or null.
 * `move_note` asks it about the file that it moves and about the place of the moved file.
 */
export function notePathProblemBelow(folders: string[], filePath: string): string | null {
  // The file calls of the caller read a path that is not absolute against the working folder.
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return 'the path is not an absolute path';
  let problem = 'the path is not below a notes folder of this computer';
  for (const folder of folders) {
    if (!isBelowFolder(folder, filePath)) continue;
    const found = relativeNotePathProblem(path.relative(path.resolve(folder), path.resolve(folder, filePath)));
    if (found === null) return null;
    problem = found;
  }
  return problem;
}

/** The reason of a refusal, for a result line. Undefined for any other error. */
export function unsafeNotePathReason(err: unknown): string | undefined {
  return err instanceof UnsafeNotePathError ? err.reason : undefined;
}
