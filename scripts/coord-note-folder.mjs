#!/usr/bin/env node
// coord-note-folder.mjs — in which folder does the factory start the Claude Code session that refines a note? (TCK-2125)
//
//   node coord-note-folder.mjs --queue <refine-queue.json> [--start-folder <dir>]     what this computer would do alone
//
// The first case that matches decides:
//   F1  the note's newest session ran on this computer, and its folder or its main checkout exists: that main checkout.
//       A linked worktree becomes its main checkout, because a worktree goes away and its branch belongs to another ticket.
//   F2  the newest session ran on another computer, and a Chief of the space "refine-note" is alive there: no folder,
//       that Chief takes the ticket, also when the folder is gone on its computer.
//   F3  an older session of the note, or a codebase that the note is linked to, has a folder here: that folder.
//   F4  nothing matches, or the ticket names no note: the folder in which the owner started the Chief.
// A folder counts only when the owner trusts it in Claude Code already (~/.claude.json). In any other folder a session
// stops at the question "Trust this folder?", and only the owner may answer that. So such a folder is passed over.
// In F3 and F4 the session is told which code it cannot see. When several Chiefs of the space are alive, one of them
// takes an F3 or F4 ticket: the Chief on the computer of the newest session, or else the one that reported first. Every
// Chief finds the same one from the same facts, so a ticket is never left by all of them.
//
// "This computer" means that the session's transcript is in ~/.claude/projects here. The host name decides only between
// other computers, because a Mac's host name changes with the network. The code folder is only for reading.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainCheckout, transcriptFile } from './coord-close.mjs';

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/** The parts of the machine that the rule asks about; a test replaces them. */
export const realIo = () => ({
  home: os.homedir(),
  isDir,
  /** The names of the folders in `dir`. */
  siblings: (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } },
  /** The main checkout of the git repository that holds `dir`, or null outside of a repository. */
  mainOf: (dir) => mainCheckout(dir),
  ranHere: (sessionId) => transcriptFile(sessionId) !== null,
  trusted: (dir) => trustedBy(readTrust(), dir, mainCheckout(dir)),
});

/** Claude Code's own record of the folders that the owner trusts, or null when it cannot be read. */
function readTrust() {
  const at = process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(os.homedir(), '.claude.json');
  try { return JSON.parse(fs.readFileSync(at, 'utf8')).projects || {}; } catch { return null; }
}

/** Whether `dir`, a folder above it or its main checkout is in that record as trusted. Unreadable means no. */
export function trustedBy(projects, dir, main = null) {
  if (!projects) return false;
  const yes = (p) => projects[p] && projects[p].hasTrustDialogAccepted === true;
  if (main && yes(main)) return true;
  for (let d = dir; ; d = path.dirname(d)) {
    if (yes(d) || yes(d.replace(/\\/g, '/'))) return true;
    if (path.dirname(d) === d) return false;
  }
}

/** A path of a note's record as this computer writes it, or null when it is a path of the other system. */
export function localPath(raw, home, platform = process.platform) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const p = raw.trim().replace(/\\/g, '/').replace(/(.)\/+$/, '$1');
  if (p === '~' || p.startsWith('~/')) return path.join(home, p.slice(1));
  const windowsPath = /^[A-Za-z]:\//.test(p);
  if (platform === 'win32') return windowsPath ? path.win32.normalize(p) : null;
  return p.startsWith('/') ? p : null;
}

/**
 * The folder to start in for a session that ran in `cwd`, or null when nothing of it is on this computer. A folder of a
 * git repository gives the main checkout. A folder that is gone is looked for in two ways: a parent that is still a
 * git checkout (a deleted subfolder, or a worktree inside the repository), then the main checkout beside it whose name
 * begins the missing name: a removed `md-manager-tck-2018` gives `md-manager`.
 */
export function folderOfCwd(cwd, io, platform = process.platform) {
  const at = localPath(cwd, io.home, platform);
  if (at === null) return null;
  if (io.isDir(at)) return io.mainOf(at) ?? at;
  const lib = platform === 'win32' ? path.win32 : path;
  // Git prints forward slashes on Windows too, and a drive letter in either case.
  const samePath = (a, b) => (platform === 'win32' ? lib.normalize(a).toLowerCase() === lib.normalize(b).toLowerCase() : a === b);
  let parent = lib.dirname(at);
  let missing = lib.basename(at);
  while (!io.isDir(parent)) {
    const up = lib.dirname(parent);
    if (up === parent) return null;
    missing = lib.basename(parent);
    parent = up;
  }
  const main = io.mainOf(parent);
  if (main) return main;
  const named = io.siblings(parent)
    .filter((n) => missing.startsWith(`${n}-`))
    .sort((a, b) => b.length - a.length)
    .map((n) => lib.join(parent, n))
    .find((d) => { const m = io.mainOf(d); return m && samePath(m, d); });
  return named ?? null;
}

/** A computer's name without the parts that differ between its own records: "Mac’s Pro" and "Macs-Pro.local". */
export const sameName = (a, b) => {
  const plain = (s) => String(s ?? '').toLowerCase().replace(/\.(local|lan|home|localdomain)$/, '').replace(/[^\p{L}\p{N}]/gu, '');
  return plain(a) !== '' && plain(a) === plain(b);
};

/** The Chiefs of the space that are alive: a chief's row of GET /coordination/sessions, seen in the last 10 minutes. */
export const CHIEF_ALIVE_S = 600;
export function liveChiefs(sessions, spaceId) {
  return (Array.isArray(sessions) ? sessions : [])
    .filter((s) => s && s.role === 'chief' && s.state !== 'gone' && (s.space_id ?? null) === spaceId && Number(s.age_seconds) < CHIEF_ALIVE_S)
    .sort((a, b) => String(a.first_seen_at).localeCompare(String(b.first_seen_at)) || String(a.session_id).localeCompare(String(b.session_id)));
}

/**
 * The folder for one ticket of the refine queue. `chiefs` is liveChiefs(...), `self` this Chief's own session id, and
 * `startFolder` where the owner started the Chief. Returns {case, folder, note, unseen} or {case, folder: null, why}.
 * `unseen` names the code that the note's work used and that this computer does not have.
 */
export function folderFor(ticket, { chiefs = [], self = null, startFolder, io = realIo(), platform = process.platform }) {
  const note = (ticket.notes || [])[0] || null;
  const sessions = note ? note.sessions || [] : [];
  const newest = sessions[0] || null;
  const usable = (dir) => (dir && io.trusted(dir) ? dir : null);
  const here = (s) => (io.ranHere(s.id) ? usable(folderOfCwd(s.cwd, io, platform)) : null);

  if (newest) {
    const folder = here(newest);
    if (folder) return { case: 'F1', folder, note: note.id, unseen: [] };
  }
  // From here on every Chief must name the same one. So this asks only what they all know: the list of the Chiefs and
  // the note's record, never what is on this computer.
  const nameOf = (c) => c.chief_name || String(c.session_id).slice(0, 8);
  const there = newest ? chiefs.find((c) => sameName(c.machine, newest.machine_name) || sameName(c.computer, newest.machine_name)) : null;
  if (there && there.session_id !== self) {
    return { case: 'F2', folder: null, note: note.id, why: `the note's newest session ran on ${newest.machine_name}, and the Chief ${nameOf(there)} works there` };
  }
  if (!there && chiefs.length > 0 && chiefs[0].session_id !== self) {
    return { case: newest ? 'F3' : 'F4', folder: null, note: note && note.id, why: `the Chief ${nameOf(chiefs[0])} reported first, and takes the tickets that fit every computer` };
  }
  const gone = newest ? [placeOf(newest)] : [];
  for (const s of sessions.slice(1)) {
    const folder = here(s);
    if (folder) return { case: 'F3', folder, note: note.id, unseen: gone };
  }
  const codebases = note ? note.codebases || [] : [];
  for (const c of codebases) {
    const at = localPath(c.path, io.home, platform);
    const folder = at && io.isDir(at) ? usable(io.mainOf(at) ?? at) : null;
    if (folder) return { case: 'F3', folder, note: note.id, unseen: gone };
  }
  if (!io.trusted(startFolder)) return { case: 'F4', folder: null, note: note && note.id, untrusted: startFolder, why: `Claude Code does not trust ${startFolder} yet` };
  return { case: 'F4', folder: startFolder, note: note && note.id, unseen: [...new Set([...gone, ...codebases.map((c) => c.path)])] };
}

/** "C:/work/app on DESKTOP-1": where a session of the note ran. */
const placeOf = (s) => `${s.cwd}${s.machine_name ? ` on ${s.machine_name}` : ''}`;

async function main(argv) {
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const queue = opt('--queue');
  if (!queue) throw new Error('--queue <file> holds the answer of GET /api/mcp/backlog/refine-queue');
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const t of read(queue).tickets) console.log(t.key, JSON.stringify(folderFor(t, { startFolder: opt('--start-folder') || process.cwd() })));
}

const isMain = (() => { try { return process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) main(process.argv.slice(2)).catch((e) => { console.error(String((e && e.message) || e)); process.exit(1); });
