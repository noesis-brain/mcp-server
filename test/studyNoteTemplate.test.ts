/**
 * TCK-2032: the /noesis-create-study-note template holds the user's three study-note rules.
 *
 * `noesis-mcp setup` overwrites ~/.claude/commands/<skill>.md when one byte differs from the
 * template. The template of 2026-06-20 lacked the three rules, so a setup removed them from the
 * live skill. The rules are pinned word for word in fixtures/study-note-rules.md, one per line:
 * the end-to-end chain, code cited by name, and the `->` markers inside a fence.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const NAME = 'noesis-create-study-note';
const template = fs.readFileSync(path.join(__dirname, '..', 'skill-templates', `${NAME}.md`), 'utf8');
const [CHAIN, CITE, MARKERS] = fs.readFileSync(path.join(__dirname, 'fixtures', 'study-note-rules.md'), 'utf8').split('\n');

/** The markers text of 2026-06-20, which the third rule replaced. */
const OLD_MARKERS = 'plain-ASCII markers `> < v ^` for arrows';
/** The template without the three rules: the text that an older package installed. */
const OLD_TEXT = template.replace(`${CHAIN}\n${CITE}\n`, '').replace(MARKERS, OLD_MARKERS);
/**
 * The sha256 of the template of 2026-06-20 (dcf8631). It pins every byte outside the three rules, because
 * setup compares bytes. After an intended edit of the template, give claude-config's
 * commands/noesis-create-study-note.md the same bytes, then put the new sha256 of OLD_TEXT here.
 */
const OLD_SHA256 = '76235feecb2375c7dd1f9881f89f0b4d3b80c907b5cede3a56fd5b4295de5a7f';

const section = (from: string, to: string) => {
  const s = template.indexOf(`${from}\n`);
  const e = template.indexOf(`\n${to}`, s);
  expect(s, from).toBeGreaterThan(-1);
  expect(e, to).toBeGreaterThan(s);
  return template.slice(s, e);
};

describe('the three study-note rules in the template', () => {
  it('Step 3 ends with the chain rule and the citing rule, word for word', () => {
    expect(section('### Step 3 — Plan', '### Step 4').trimEnd().split('\n').slice(-2)).toEqual([CHAIN, CITE]);
  });

  it('the diagram rules name the `->` markers, and a bare > or < is nowhere a marker', () => {
    const bullet = section('## Diagram rules (inlined)', '## Diagram grid generator')
      .split('\n')
      .find((l) => l.startsWith('- **ASCII-only inside fences**'));
    expect(bullet).toContain(` and ${MARKERS}. **Never** use Unicode arrows`);
    expect(template).not.toContain('`> <');
  });

  it('changes nothing else: without the rules, it is the text of 2026-06-20 to the byte', () => {
    expect(OLD_TEXT).not.toBe(template);
    expect(createHash('sha256').update(OLD_TEXT, 'utf8').digest('hex')).toBe(OLD_SHA256);
  });

  it('is self-contained: no private reference file, no private tag, no retired chain form', () => {
    expect(template).toContain(CHAIN);
    expect(template).toContain(CITE);
    for (const text of ['end-to-end-trace-notes', 'note-style-guide', 'component-graph-diagrams', 'ascii-diagram-rules', 'FV:2939', 'IX:', 'SDS.cpp', 'banded by tier']) {
      expect(template, text).not.toContain(text);
    }
    // The only ~/.claude path is the constraint that forbids such paths.
    expect(template.split('\n').filter((l) => l.includes('~/.claude'))).toEqual([
      expect.stringMatching(/^- \*\*Self-contained\.\*\* Do not reference machine-specific files/),
    ]);
  });
});

describe('noesis-mcp setup and the live skill', () => {
  let home: string;
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, isTTY: process.stdin.isTTY };
  const live = () => path.join(home, '.claude', 'commands', `${NAME}.md`);

  /** The real runSetup with HOME at a temporary folder; setup.ts reads HOME when it is imported. */
  async function setupOver(text: string): Promise<string | undefined> {
    fs.mkdirSync(path.dirname(live()), { recursive: true });
    fs.writeFileSync(live(), text);
    vi.resetModules();
    const logs: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
    try {
      const { runSetup } = await import('../src/cli/setup.js');
      await runSetup(['--skills-only']);
    } finally {
      log.mockRestore();
    }
    return logs.find((l) => l.includes(`/${NAME}:`))?.trim();
  }

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'noesis-study-note-'));
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
  });
  afterEach(() => {
    process.env.HOME = saved.HOME;
    process.env.USERPROFILE = saved.USERPROFILE;
    Object.defineProperty(process.stdin, 'isTTY', { value: saved.isTTY, configurable: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('leaves a live skill with the same text alone, so the three rules stay', async () => {
    expect(await setupOver(template)).toBe(`Skill /${NAME}: unchanged`);
    const after = fs.readFileSync(live(), 'utf8');
    expect(after).toBe(template);
    for (const rule of [CHAIN, CITE, MARKERS]) expect(after).toContain(rule);
  });

  it('gives an older live skill the three rules', async () => {
    for (const rule of [CHAIN, CITE, MARKERS]) expect(OLD_TEXT).not.toContain(rule);
    expect(await setupOver(OLD_TEXT)).toBe(`Skill /${NAME}: updated`);
    const after = fs.readFileSync(live(), 'utf8');
    expect(after).toBe(template);
    for (const rule of [CHAIN, CITE, MARKERS]) expect(after).toContain(rule);
  });
});
