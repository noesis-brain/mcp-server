#!/usr/bin/env node
// session-notes.mjs — which notes did Claude Code write or save to Noesis in a session?
//
//   node session-notes.mjs --today            the sessions with work since midnight, this computer's time
//   node session-notes.mjs --last             the last session before this one
//   node session-notes.mjs --session <id>     one session; the first 8 characters of its id are enough
//   add --files to list the other files that the tools changed, such as code
//   add --json for JSON
//
// It reads the records that Claude Code keeps of its sessions (~/.claude/projects/<folder>/<session>.jsonl), and
// changes nothing. It prints one path per line, the last change first: Markdown files that the tools Write and Edit
// changed, and files that mcp__noesis__sync_notes saved. Files that do not exist any more, and the files of Claude Code
// itself, are left out. Exit codes: 0 done, also with no note; 1 the session was not found; 2 wrong use.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

/** Every session record: {id, files, changed}. The records of its subagents are in a folder of the session. */
function sessions(projects = path.join(CLAUDE_DIR, 'projects')) {
  const out = [];
  let folders = [];
  try { folders = fs.readdirSync(projects); } catch { return out; }
  const seen = new Set();
  for (const d of folders) {
    let dir = path.join(projects, d);
    // A folder can be a link to another one: its sessions count once.
    try { dir = fs.realpathSync(dir); } catch { continue; }
    if (seen.has(dir)) continue;
    seen.add(dir);
    let names = [];
    // Not a folder, or not readable: it holds no session.
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const f of names) {
      if (!f.endsWith('.jsonl')) continue;
      const file = path.join(dir, f);
      const id = f.slice(0, -6);
      const files = [file];
      const sub = path.join(dir, id, 'subagents');
      try { files.push(...fs.readdirSync(sub).filter((x) => x.endsWith('.jsonl')).map((x) => path.join(sub, x))); } catch { /* no subagent */ }
      // A record that cannot be read, such as a dead link, is left out.
      const readable = files.filter((x) => { try { fs.accessSync(x, fs.constants.R_OK); return fs.statSync(x).isFile(); } catch { return false; } });
      if (!readable.length) continue;
      // A subagent can work on after the last line of its session.
      out.push({ id, files: readable, changed: Math.max(...readable.map((x) => fs.statSync(x).mtimeMs)) });
    }
  }
  return out.sort((a, b) => b.changed - a.changed);
}

const WRITES = new Set(['Write', 'Edit', 'MultiEdit']);

/** The files that one line of a record changed. */
function changesOfLine(line) {
  if (!line.includes('"tool_use"')) return [];
  let j;
  try { j = JSON.parse(line); } catch { return []; }
  const content = j?.message?.content;
  if (!Array.isArray(content)) return [];
  const at = Date.parse(j.timestamp) || 0;
  const out = [];
  for (const c of content) {
    if (c?.type !== 'tool_use') continue;
    const paths = WRITES.has(c.name) ? [c.input?.file_path] : /^mcp__.*__sync_notes$/.test(c.name) && c.input?.dryRun !== true ? c.input?.files ?? [] : [];
    for (const p of Array.isArray(paths) ? paths : []) if (typeof p === 'string' && p) out.push({ path: p, at, cwd: j.cwd });
  }
  return out;
}

const inside = (p, dir) => `${p}${path.sep}`.startsWith(`${path.resolve(dir)}${path.sep}`);

async function changesOf(list, since, wanted) {
  const last = new Map();
  for (const s of list) {
    for (const file of s.files) {
      if (since && fs.statSync(file).mtimeMs < since) continue;
      const lines = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
      for await (const line of lines) {
        for (const n of changesOfLine(line)) {
          if ((since && n.at < since) || !wanted(n.path)) continue;
          const p = path.resolve(n.cwd || '/', n.path.replace(/^~(?=[\\/])/, os.homedir()));
          if (inside(p, CLAUDE_DIR)) continue;
          if (n.at >= (last.get(p)?.at ?? -1)) last.set(p, { path: p, at: n.at, session: s.id });
        }
      }
    }
  }
  return [...last.values()].filter((n) => fs.existsSync(n.path)).sort((a, b) => b.at - a.at);
}

const isNote = (p) => /\.md$/i.test(p);

async function main(argv) {
  const json = argv.includes('--json');
  const code = argv.includes('--files');
  const args = argv.filter((a) => a !== '--json' && a !== '--files');
  const usage = () => { console.error('usage: node session-notes.mjs --today | --last | --session <id>  [--files] [--json]'); return 2; };
  const all = sessions();
  let list; let since = 0;
  if (args.length === 1 && args[0] === '--today') {
    since = new Date().setHours(0, 0, 0, 0);
    list = all.filter((s) => s.changed >= since);
  } else if (args.length === 1 && args[0] === '--last') {
    list = all.filter((s) => s.id !== process.env.CLAUDE_CODE_SESSION_ID).slice(0, 1);
  } else if (args.length === 2 && args[0] === '--session' && /^[\w-]{8,}$/.test(args[1])) {
    list = all.filter((s) => s.id.startsWith(args[1]));
    if (!list.length) { console.error(`no session on this computer has the id ${args[1]}`); return 1; }
    if (list.length > 1) { console.error(`${list.length} sessions start with ${args[1]}: give more of the id`); return 1; }
  } else return usage();
  const found = await changesOf(list, since, code ? (p) => !isNote(p) : isNote);
  if (json) console.log(JSON.stringify(found.map((n) => ({ ...n, at: new Date(n.at).toISOString() })), null, 2));
  else for (const n of found) console.log(n.path);
  if (!json && !found.length) console.error(code ? 'no other file was changed' : 'no note was changed');
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
