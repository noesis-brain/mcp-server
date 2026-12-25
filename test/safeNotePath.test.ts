/**
 * The one place where the MCP client joins a folder with a note path (TCK-2073, AC19).
 *
 * A note's relative path comes from the server, and a sync-state key comes from a file on disk.
 * `safeNotePath` refuses a path that would leave its folder, so the client writes, reads and
 * removes files only below the notes folder.
 */
import { describe, it, expect } from 'vitest';
import * as path from 'path';
import {
  relativeNotePathProblem, isBelowFolder, safeNotePath, notePathProblemBelow, unsafeNotePathReason, UnsafeNotePathError,
} from '../src/tools/safeNotePath.js';

const SEGMENT = 'the path holds a .. segment';
const SLASH = 'the path starts with a slash';
const DRIVE = 'the path starts with a drive letter';
const TILDE = 'the path starts with ~';
const NUL = 'the path holds a NUL byte';
const EMPTY = 'the path is empty';
const NOT_MD = 'the path does not end in .md';
const NOT_TEXT = 'the path is not a text';
const NO_FOLDER = 'the notes folder has no absolute path on this computer';
const NOT_ABSOLUTE = 'the path is not an absolute path';
const OUTSIDE = 'the path is not below a notes folder of this computer';

const ROOT = path.join(path.sep, 'home', 'someone', 'Noesis');

const ALLOWED = [
  'note.md',
  'folder/note.md',
  'a/b/c/d/e/note.md',
  'folder\\note.md',
  'captures/2026-12-23 session.md',
  'NOTE.MD',
  'folder/Note.Md',
  '筆記/測試筆記.md',
  'ノート/メモ 📝.md',
  '.noesis/hidden-folder-note.md',
  '.md',
  'a..b/note.md',
  '..a/note.md',
  'a../note.md',
  '.../note.md',
  'folder/..note.md',
  'a/b..md',
  'notes/c:drive-in-the-middle.md',
  'notes/~tilde-in-the-middle.md',
  'a~/note.md',
  'ab:/note.md',
  '1:/note.md',
  './note.md',
  'folder/./note.md',
  `${'deep/'.repeat(200)}note.md`,
  `${'x'.repeat(5000)}.md`,
];

const REFUSED: Array<[unknown, string]> = [
  ['../note.md', SEGMENT],
  ['../../etc/note.md', SEGMENT],
  ['folder/../note.md', SEGMENT],
  ['folder/../../note.md', SEGMENT],
  ['a/b/../../../note.md', SEGMENT],
  ['..\\note.md', SEGMENT],
  ['folder\\..\\note.md', SEGMENT],
  ['folder/..\\note.md', SEGMENT],
  ['folder\\../note.md', SEGMENT],
  ['folder/sub/..', SEGMENT],
  ['..', SEGMENT],
  ['./../note.md', SEGMENT],
  [`${'deep/'.repeat(200)}../note.md`, SEGMENT],
  ['../../.ssh/authorized_keys', SEGMENT],
  ['/etc/note.md', SLASH],
  ['/note.md', SLASH],
  ['//server/share/note.md', SLASH],
  ['\\note.md', SLASH],
  ['\\\\server\\share\\note.md', SLASH],
  ['/', SLASH],
  ['C:/Users/someone/note.md', DRIVE],
  ['c:/users/someone/note.md', DRIVE],
  ['C:\\Users\\someone\\note.md', DRIVE],
  ['C:note.md', DRIVE],
  ['z:note.md', DRIVE],
  ['C:', DRIVE],
  ['~/note.md', TILDE],
  ['~/.ssh/note.md', TILDE],
  ['~someone/note.md', TILDE],
  ['~\\note.md', TILDE],
  ['~', TILDE],
  ['note\0.md', NUL],
  ['\0', NUL],
  ['folder/no\0te.md', NUL],
  ['note.md\0', NUL],
  ['note.md\0.png', NUL],
  ['', EMPTY],
  ['note.txt', NOT_MD],
  ['note', NOT_MD],
  ['note.md.exe', NOT_MD],
  ['note.markdown', NOT_MD],
  ['note.mdx', NOT_MD],
  ['notemd', NOT_MD],
  ['folder/', NOT_MD],
  ['folder/note.md/', NOT_MD],
  ['note.md ', NOT_MD],
  ['note.md.', NOT_MD],
  ['   ', NOT_MD],
  ['.bashrc', NOT_MD],
  ['.claude/settings.json', NOT_MD],
  ['.sync-state.json', NOT_MD],
  [undefined, NOT_TEXT],
  [null, NOT_TEXT],
  [0, NOT_TEXT],
  [42, NOT_TEXT],
  [true, NOT_TEXT],
  [['note.md'], NOT_TEXT],
  [{ toString: () => 'note.md' }, NOT_TEXT],
];

describe('relativeNotePathProblem', () => {
  it.each(ALLOWED)('%j may be joined with a folder', (rel) => {
    expect(relativeNotePathProblem(rel)).toBeNull();
  });

  it.each(REFUSED)('%j is refused: %s', (rel, reason) => {
    expect(relativeNotePathProblem(rel)).toBe(reason);
  });
});

describe('safeNotePath', () => {
  it.each(ALLOWED)('joins the folder with %j as path.join does', (rel) => {
    expect(safeNotePath(ROOT, rel)).toBe(path.join(ROOT, rel));
  });

  it.each(REFUSED)('throws for %j, with the reason: %s', (rel, reason) => {
    let thrown: unknown;
    try {
      safeNotePath(ROOT, rel);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(UnsafeNotePathError);
    expect((thrown as UnsafeNotePathError).reason).toBe(reason);
    expect((thrown as UnsafeNotePathError).message).toBe(`unsafe note path: ${reason}`);
    expect(unsafeNotePathReason(thrown)).toBe(reason);
  });

  it('gives the same result for a folder with a slash at its end', () => {
    expect(safeNotePath(`${ROOT}${path.sep}`, 'a/note.md')).toBe(path.join(`${ROOT}${path.sep}`, 'a/note.md'));
  });

  // A root with no path on this computer has the folder ''. Node reads '' and a relative folder as
  // the working folder of the process, so such a folder holds no note.
  it.each(['', 'notes', '.', './notes', '~/Noesis'])('refuses the folder %j, which is no absolute path', (folder) => {
    let thrown: unknown;
    try {
      safeNotePath(folder, 'a/note.md');
    } catch (err) {
      thrown = err;
    }
    expect(unsafeNotePathReason(thrown)).toBe(NO_FOLDER);
    expect(isBelowFolder(folder, 'a/note.md')).toBe(false);
    expect(isBelowFolder(folder, path.resolve(folder, 'a/note.md'))).toBe(false);
  });

  it('unsafeNotePathReason gives nothing for another error', () => {
    expect(unsafeNotePathReason(new Error('disk full'))).toBeUndefined();
    expect(unsafeNotePathReason('text')).toBeUndefined();
    expect(unsafeNotePathReason(undefined)).toBeUndefined();
  });
});

describe('isBelowFolder: the second part of the rule', () => {
  it.each([
    'note.md',
    'a/b/note.md',
    './note.md',
    'a/../note.md',
    '..a/note.md',
    '...',
  ])('%j resolves below the folder', (candidate) => {
    expect(isBelowFolder(ROOT, candidate)).toBe(true);
  });

  it.each([
    '..',
    '../note.md',
    '../../etc/passwd',
    'a/../../note.md',
    '../Noesis-other/note.md',
    path.join(path.sep, 'etc', 'passwd'),
    '',
    '.',
    'a/..',
  ])('%j does not resolve below the folder', (candidate) => {
    expect(isBelowFolder(ROOT, candidate)).toBe(false);
  });

  it('a folder whose name starts like the root is outside the root', () => {
    expect(isBelowFolder(ROOT, path.join(`${ROOT}-backup`, 'note.md'))).toBe(false);
    expect(isBelowFolder(ROOT, path.join(ROOT, 'sub', 'note.md'))).toBe(true);
  });
});

describe('notePathProblemBelow: an absolute file path against the notes folders of this computer', () => {
  const FIRST = ROOT;
  const SECOND = path.join(path.sep, 'home', 'someone', 'Second');
  const ELSEWHERE = path.join(path.sep, 'home', 'someone', 'elsewhere', 'note.md');

  it.each<[string, string[], string, string | null]>([
    ['below the only folder', [FIRST], path.join(FIRST, 'note.md'), null],
    ['below the first of two folders', [FIRST, SECOND], path.join(FIRST, 'sub', 'note.md'), null],
    ['below the second of two folders', [FIRST, SECOND], path.join(SECOND, 'note.md'), null],
    ['below the last of three folders', [FIRST, ELSEWHERE, SECOND], path.join(SECOND, 'a', 'note.md'), null],
    ['below no folder', [FIRST, SECOND], ELSEWHERE, OUTSIDE],
    ['the folder itself', [FIRST], FIRST, OUTSIDE],
    ['below no folder when the list is empty', [], path.join(FIRST, 'note.md'), OUTSIDE],
    ['below no folder when one folder is empty', [FIRST, ''], ELSEWHERE, OUTSIDE],
    ['below no folder when one folder is relative', [FIRST, 'elsewhere'], ELSEWHERE, OUTSIDE],
    ['a file that is no Markdown file below the first folder', [FIRST, SECOND], path.join(FIRST, 'run.sh'), NOT_MD],
    ['a file that is no Markdown file below the second folder', [FIRST, SECOND], path.join(SECOND, 'run.sh'), NOT_MD],
    ['a path that is not absolute', [FIRST], 'secret.md', NOT_ABSOLUTE],
    ['a path that is not absolute, with a folder', [FIRST], 'elsewhere/secret.md', NOT_ABSOLUTE],
    ['a path that is not absolute and walks up', [FIRST], '../secret.md', NOT_ABSOLUTE],
    ['an empty path', [FIRST], '', NOT_ABSOLUTE],
  ])('%s', (_name, folders, filePath, problem) => {
    expect(notePathProblemBelow(folders, filePath)).toBe(problem);
  });

  it('a file below a notes folder that stands inside another notes folder passes, in either order', () => {
    // Below the outer folder the file's path starts with ~, which the rule refuses. Below the inner
    // folder it is a plain name. One folder that accepts the file is enough.
    const inner = path.join(FIRST, '~inner');
    const file = path.join(inner, 'note.md');
    expect(notePathProblemBelow([FIRST], file)).toBe(TILDE);
    expect(notePathProblemBelow([FIRST, inner], file)).toBeNull();
    expect(notePathProblemBelow([inner, FIRST], file)).toBeNull();
  });
});
