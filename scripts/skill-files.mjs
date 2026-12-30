// skill-files.mjs — what `noesis-mcp setup` installs beside the skills, and how a skill template is filled (TCK-2152).
//
// Used by src/cli/setup.ts (the installer) and by coord-close.mjs (is an installed skill older than the package?).
// It has no dependencies and runs nothing when it is imported.
//
// A skill is one file, skill-templates/<name>.md, installed as ~/.claude/commands/<name>.md. The rule files and tools
// that the skills share are in skill-templates/files/, and they are installed with the same names in ~/.claude/noesis/.
// A skill names them there, for example `~/.claude/noesis/note-rules.md`.
//
// ~/.claude/noesis/local/ belongs to the user: `local/<skill>.md` holds the user's own rules for one skill, and the
// skill reads it first. Nothing here writes, changes or removes anything in that folder.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** The folder of the installed rule files and tools, below ~/.claude. */
export const FILES_DIR = 'noesis';
/** The user's own folder in it. */
export const LOCAL_DIR = 'local';
/** The list of the files that the last setup installed, so that the next one removes only its own old files. */
export const MANIFEST = '.installed.json';

/** Each placeholder of a template, and the path in the package that replaces it. */
export const PLACEHOLDERS = {
  NOESIS_MCP_SCRIPT_PATH: 'scripts/noesis-sync.mjs',
  NOESIS_CAPTURE_WATCHER_PATH: 'scripts/noesis-capture-watcher.mjs',
  NOESIS_SCRIPTS_DIR: 'scripts',
};
const PLACEHOLDER_RE = /\{\{([A-Z_]+)\}\}/g;

const slashes = (p) => p.replace(/\\/g, '/');

/** The text that setup installs: each known placeholder becomes an absolute path in this package. */
export function fillTemplate(text, packageRoot) {
  return text.replace(PLACEHOLDER_RE, (all, name) => (Object.hasOwn(PLACEHOLDERS, name) ? slashes(path.join(packageRoot, PLACEHOLDERS[name])) : all));
}

/**
 * Whether `installed` is this template, filled by a package in any folder. The package that ran setup can be another
 * copy (the npx cache, a clone), so the paths may differ, but each one must end like the path of its placeholder.
 */
export function isInstalledFrom(installed, template) {
  let at = 0; // in `installed`
  let from = 0; // in `template`
  for (const m of template.matchAll(PLACEHOLDER_RE)) {
    if (!Object.hasOwn(PLACEHOLDERS, m[1])) continue;
    const before = template.slice(from, m.index);
    if (!installed.startsWith(before, at)) return false;
    at += before.length;
    from = m.index + m[0].length;
    // The path ends where the template's next text starts: the rest of its line, up to the next placeholder.
    const rest = template.slice(from).split('\n', 1)[0].split('{{', 1)[0];
    const line = installed.slice(at).split('\n', 1)[0];
    // The path itself can hold that text too, for example a space: the right end is the one after the known name.
    let end = rest ? line.indexOf(rest) : line.length;
    while (end >= 0 && !line.slice(0, end).endsWith(`/${PLACEHOLDERS[m[1]]}`)) end = rest ? line.indexOf(rest, end + 1) : -1;
    if (end < 0) return false;
    at += end;
  }
  return installed.slice(at) === template.slice(from);
}

/** The files below `dir` as relative paths with forward slashes, sorted. Hidden files (.DS_Store) are left out. */
export function listFiles(dir) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(p);
    }
  };
  if (fs.existsSync(dir)) walk('');
  return out.sort();
}

/** A relative path that setup may write or remove: inside the folder, and never in the user's own folder. */
export function isOurPath(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\\') || rel.includes('\0') || /^[a-z]:/i.test(rel)) return false;
  const parts = rel.split('/'); // an absolute path starts with an empty part
  // macOS and Windows ignore case, so LOCAL/ is the user's folder too.
  return parts.every((p) => p && p !== '.' && p !== '..') && parts[0].toLowerCase() !== LOCAL_DIR && rel !== MANIFEST;
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/** The files of the last setup, {path: sha256}. A missing or broken list means: nothing is known to be ours. */
function readManifest(file) {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')).files).filter(([rel, h]) => isOurPath(rel) && typeof h === 'string'));
  } catch {
    return {};
  }
}

const lstat = (p) => { try { return fs.lstatSync(p); } catch { return null; } };

/** The bytes of a regular file that is really in the folder, or null. Below the folder, a link is never followed. */
function readOwn(root, rel) {
  const parts = rel.split('/');
  for (let i = 1; i < parts.length; i++) if (!lstat(path.join(root, ...parts.slice(0, i)))?.isDirectory()) return null;
  const file = path.join(root, rel);
  return lstat(file)?.isFile() ? fs.readFileSync(file) : null;
}

/** What stands where a file or its folder must go, and is no link: setup cannot put the file there. */
function obstacle(root, rel) {
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const p = path.join(root, ...parts.slice(0, i));
    const st = lstat(p);
    if (!st || st.isSymbolicLink()) return null;
    if (i < parts.length ? !st.isDirectory() : !st.isFile()) return p;
  }
  return null;
}

/**
 * Writes a file of ours. A link in its place, or in the place of one of its folders, is replaced and never followed: it
 * could lead into the user's own folder. The new text gets its name last, so an interrupted setup leaves no half file.
 */
function writeOwn(root, rel, content) {
  const parts = rel.split('/');
  for (let i = 1; i < parts.length; i++) {
    const dir = path.join(root, ...parts.slice(0, i));
    if (lstat(dir)?.isSymbolicLink()) fs.unlinkSync(dir);
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, rel);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, content);
  fs.renameSync(temporary, file);
}

/** Removes the empty folders above a removed file, up to the root and never the root itself. */
function pruneEmpty(root, rel) {
  for (let dir = path.posix.dirname(rel); dir !== '.'; dir = path.posix.dirname(dir)) {
    try { fs.rmdirSync(path.join(root, dir)); } catch { return; }
  }
}

/**
 * Copies skill-templates/files/ of the package to <claudeDir>/noesis/. The result has one row per file:
 * created, updated, unchanged, removed (an earlier setup installed it, and this package has it no more), or kept (the
 * same, but its text is no longer the one that setup wrote, so somebody changed it).
 */
export function installFiles({ packageRoot, claudeDir, dryRun = false }) {
  const source = path.join(packageRoot, 'skill-templates', 'files');
  const root = path.join(claudeDir, FILES_DIR);
  const before = readManifest(path.join(root, MANIFEST));
  const files = listFiles(source);
  const gone = Object.keys(before).filter((rel) => !files.includes(rel)).sort();
  // Everything that can refuse comes before the first change.
  for (const rel of files) if (!isOurPath(rel)) throw new Error(`skill-templates/files/${rel} cannot be installed: ${LOCAL_DIR}/ belongs to the user.`);
  // An old file of ours is in nobody's way: it is removed first.
  const blocked = files.map((rel) => obstacle(root, rel)).filter((p) => p && !gone.some((rel) => `${path.join(root, rel)}${path.sep}`.startsWith(`${p}${path.sep}`)));
  const refuse = (p) => { throw new Error(`Setup needs this place for its own file: ${p}. Move what is there, and run setup again.`); };
  if (blocked.length) refuse(blocked[0]);

  const rows = [];
  // The old files first. macOS and Windows ignore the case of a name, so after README.md became Readme.md in the
  // package, the old name is the new file. Removed after the copy, it would take the new file with it.
  const names = new Set(files.map((rel) => rel.toLowerCase()));
  const removed = new Set();
  for (const rel of gone) {
    const target = path.join(root, rel);
    const current = readOwn(root, rel);
    if (current === null) continue;
    if (sha(current) !== before[rel] && !names.has(rel.toLowerCase())) { rows.push({ name: rel, action: 'kept', path: target }); continue; }
    if (!dryRun) { fs.unlinkSync(target); pruneEmpty(root, rel); }
    removed.add(rel.toLowerCase());
    rows.push({ name: rel, action: 'removed', path: target });
  }

  const after = {};
  for (const rel of files) {
    const content = fs.readFileSync(path.join(source, rel));
    const current = removed.has(rel.toLowerCase()) ? null : readOwn(root, rel);
    const action = current === null ? 'created' : current.equals(content) ? 'unchanged' : 'updated';
    if (action !== 'unchanged' && !dryRun) {
      const p = obstacle(root, rel); // an old folder of ours that also holds a file of the user
      if (p) refuse(p);
      writeOwn(root, rel, content);
    }
    after[rel] = sha(content);
    rows.push({ name: rel, action, path: path.join(root, rel) });
  }

  if (!dryRun && files.length + gone.length > 0) {
    const text = JSON.stringify({ files: after }, null, 2) + '\n';
    if (readOwn(root, MANIFEST)?.toString('utf8') !== text) writeOwn(root, MANIFEST, text);
  }
  return rows;
}
