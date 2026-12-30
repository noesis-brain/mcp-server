/**
 * TCK-2152: every skill of this package works on a computer that has only Claude Code, Node and this package.
 * So a skill may name only what the package installs: its rule files and tools (skill-templates/files/, installed in
 * ~/.claude/noesis/), and the other /noesis- skills.
 *
 * KNOWN holds the faults that are still there. It may only get shorter: a new fault fails, and so does a fault that is
 * gone but still listed.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';
// @ts-expect-error a plain script without types
import { PLACEHOLDERS, listFiles } from '../scripts/skill-files.mjs';

const ROOT = path.join(__dirname, '..', 'skill-templates');
const FILES: string[] = listFiles(path.join(ROOT, 'files'));
const SKILLS = fs.readdirSync(ROOT).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
/** The skills of version 2.44.0. A description is in the context of every session, so a newer one stays short. */
const BEFORE_2_45 = [
  'capture', 'chief', 'create-study-note', 'find-related', 'init', 'investigate', 'manage-news', 'refine-note',
  'refine-relations', 'refine-ticket', 'skim-read', 'sync', 'ticket',
].map((n) => `noesis-${n}`);
const MAX_DESCRIPTION = 400;

/** Files of ~/.claude that Claude Code or the setup makes on every computer. */
const EVERYWHERE = [
  '.claude/noesis/', '.claude/noesis.', '.claude/plans', '.claude/projects', '.claude/sessions', '.claude/settings.json',
  '.claude/noesis-ticket.json', '.claude/noesis-capture-state', '.claude/coord', '.claude/skills', '.claude/commands', '.claude/CLAUDE.md', '.claude.json',
];

/** What a text names that a user's computer does not have. */
export function faults(text: string, files: string[] = FILES, skills: string[] = SKILLS): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/~\/\.claude[\w./-]*/g)) {
    const p = m[0].replace(/[./-]+$/, '');
    const inFolder = p.match(/^~\/\.claude\/noesis\/(.+)$/);
    if (inFolder) {
      const rel = inFolder[1];
      const known = rel === 'local' || rel.startsWith('local/') || files.includes(rel) || files.some((f) => f.startsWith(`${rel}/`));
      if (!known) out.push(`no such file: ${p}`);
    } else if (!EVERYWHERE.some((e) => `${p}/`.startsWith(`~/${e}`) || p.startsWith(`~/${e}`)) && p !== '~/.claude') out.push(`private file: ${p}`);
  }
  // `/noesis-x` is a skill, but not in a path or an address (…/noesis-capture-state, https://noesis-notes.vercel.app).
  for (const m of text.matchAll(/(?<![\w./~}>-])\/(noesis-[a-z0-9-]*[a-z0-9])(?![\w/-]|\.\w)/g)) if (!skills.includes(m[1])) out.push(`no such skill: /${m[1]}`);
  for (const m of text.matchAll(/(?<![\w-])cc-[a-z][a-z0-9-]*/g)) out.push(`private skill: ${m[0]}`);
  for (const m of text.matchAll(/\{\{(\w+)\}\}/g)) if (!Object.hasOwn(PLACEHOLDERS, m[1])) out.push(`unknown placeholder: ${m[1]}`);
  for (const m of text.matchAll(/\bnotes? #?\d{3,}\b|noesisbrain\.com\/notes\/\d+|\bmy-git\b|claude-config|md-manager|C:\\+temp|D:\\+|\/Users\/[a-z]+/gi)) out.push(`private place: ${m[0]}`);
  return [...new Set(out)].sort();
}

/** The faults of version 2.44.0 that a later part of TCK-2152 removes. */
const KNOWN: Record<string, string[]> = {
};

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const TEXTS = [...SKILLS.map((s) => `${s}.md`), ...FILES.map((f) => `files/${f}`)];

describe('what a skill names is on the user\'s computer (AC2)', () => {
  it.each(TEXTS)('%s', (rel) => {
    expect(faults(read(rel))).toEqual([...(KNOWN[rel] ?? [])].sort());
  });

  it('the list of known faults names only files that exist', () => {
    expect(Object.keys(KNOWN).filter((k) => !TEXTS.includes(k))).toEqual([]);
  });

  it('finds each kind of fault, and passes the good forms', () => {
    const f = (text: string) => faults(text, ['note-rules.md', 'tools/note-check.mjs'], ['noesis-sync']);
    expect(f('Read `~/.claude/noesis/note-rules.md`. Run `node ~/.claude/noesis/tools/note-check.mjs lint`.')).toEqual([]);
    expect(f('`~/.claude/noesis/local/noesis-sync.md`, the folder ~/.claude/noesis/, ~/.claude/noesis/tools/ and ~/.claude/plans/*.md')).toEqual([]);
    expect(f('/noesis-sync, `/noesis-sync today`, https://noesis-notes.vercel.app, ~/.claude/noesis-capture-state/x, {{NOESIS_SCRIPTS_DIR}}')).toEqual([]);
    expect(f('~/.claude/noesis/other.md')).toEqual(['no such file: ~/.claude/noesis/other.md']);
    expect(f('~/.claude/references/note-style-guide.md and ~/.claude/tools/x.mjs')).toEqual(['private file: ~/.claude/references/note-style-guide.md', 'private file: ~/.claude/tools/x.mjs']);
    expect(f('run /noesis-other now')).toEqual(['no such skill: /noesis-other']);
    expect(f('`/cc-loop TCK-1`')).toEqual(['private skill: cc-loop']);
    expect(f('{{NOESIS_X}}')).toEqual(['unknown placeholder: NOESIS_X']);
    expect(f('see note 4859, https://noesisbrain.com/notes/5118, ~/Noesis/my-git/x.md, C:\\temp_x, D:\\Work, /Users/ann')).toEqual([
      'private place: /Users/ann', 'private place: C:\\temp', 'private place: D:\\', 'private place: my-git', 'private place: noesisbrain.com/notes/5118', 'private place: note 4859',
    ]);
  });
});

describe('the README (AC12)', () => {
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');

  it('lists each skill once, with its number, and no other one', () => {
    const list = readme.slice(readme.indexOf('## Optional: CLAUDE.md conventions & skills'), readme.indexOf('### Where the files are'));
    const named = [...list.matchAll(/^- `\/(noesis-[a-z-]+)` — /gm)].map((m) => m[1]);
    expect([...named].sort()).toEqual([...SKILLS].sort());
    expect(readme.match(/\b(\d+) skills\b/g)).toEqual([`${SKILLS.length} skills`, `${SKILLS.length} skills`]);
  });

  it('says where the files are, and which folder belongs to the user', () => {
    expect(readme).toContain('| `~/.claude/commands/noesis-*.md` | the skills | `setup`: each run brings them up to date |');
    expect(readme).toContain('| `~/.claude/noesis/` | the rules and tools that the skills share, such as `note-rules.md` | `setup` |');
    expect(readme).toContain('| `~/.claude/noesis/local/` | your own rules, one file for each skill | you: `setup` never changes this folder |');
  });
});

describe('the head of each skill (AC2)', () => {
  it.each(SKILLS)('%s has a description, and reads the user\'s own rules first', (name) => {
    const text = read(`${name}.md`);
    const m = text.match(/^---\n([\s\S]*?)\n---\n\n([^\n]*)\n\n/);
    expect(m, 'frontmatter, an empty line, one paragraph').not.toBeNull();
    const head = yaml.load(m![1]) as { description?: unknown };
    expect(typeof head.description).toBe('string');
    if (!BEFORE_2_45.includes(name)) expect((head.description as string).length).toBeLessThanOrEqual(MAX_DESCRIPTION);
    expect(m![2]).toBe(`**Your own rules.** When the file \`~/.claude/noesis/local/${name}.md\` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.`);
    expect(text.includes('\r')).toBe(false);
  });
});

describe('/noesis-init (AC12)', () => {
  it('names a skill for each moment of the first days', () => {
    const init = fs.readFileSync(path.join(__dirname, '..', 'skill-templates', 'noesis-init.md'), 'utf8');
    for (const line of ['`/noesis-create-study-note <address>`', 'the end of a conversation that found something out: `/noesis-session-note`', 'a video that explains with slides: `/noesis-video-slides-note <address>`', 'an answer that was too long or not clear: `/noesis-concise` or `/noesis-teach`', 'an edit in the browser: `/noesis-sync`']) expect(init, line).toContain(line);
  });
});
