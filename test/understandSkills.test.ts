/** /noesis-concise, -teach, -forked and -run-n (TCK-2152, AC8): what an edit must not lose. */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.join(__dirname, '..', 'skill-templates');
const read = (name: string) => fs.readFileSync(path.join(ROOT, name), 'utf8');
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

describe('/noesis-teach', () => {
  const TEACH = read('noesis-teach.md');
  const modes = [...TEACH.matchAll(/^ {2}\| `(\w+)` \|/gm)].map((m) => m[1]);

  it('has a file for each of its nine modes, and no file without a mode', () => {
    expect(modes).toHaveLength(9);
    expect(fs.readdirSync(path.join(ROOT, 'files', 'teach')).sort()).toEqual(modes.map((m) => `${m}.md`).sort());
    expect(TEACH).toContain('Read `~/.claude/noesis/teach/<mode>.md`');
  });

  it('changes the form of an answer and never its facts', () => {
    expect(TEACH).toContain('You never change its facts.');
    expect(TEACH).toContain('**Keep the target\'s confidence words.**');
    expect(TEACH).toContain('1. **Add no new facts.** A mode changes the form, not the content.');
    expect(TEACH).toContain('2. **Say when the target is unproven or wrong.**');
  });

  it('its examples use modes that exist', () => {
    const used = [...TEACH.slice(TEACH.indexOf('## Examples')).matchAll(/^- `\/noesis-teach ([a-z]+)/gm)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(1);
    for (const u of used) expect(modes).toContain(u);
  });
});

describe('/noesis-concise', () => {
  const CONCISE = read('noesis-concise.md');

  it('has a limit for one point and one for a whole ticket, and its examples keep them', () => {
    expect(CONCISE).toContain('Without it: 25. For the conclusion of a whole ticket or discussion: 60.');
    const examples = [...CONCISE.slice(CONCISE.indexOf('## Examples')).matchAll(/^`\/noesis-concise(.*)`\n\n> (.+)$/gm)];
    expect(examples).toHaveLength(3);
    for (const [, args, answer] of examples) expect(words(answer), args).toBeLessThanOrEqual(Number(/\d+/.exec(args)?.[0] ?? (args.includes('ticket') ? 60 : 25)));
  });

  it('invents no answer, and hides no doubt', () => {
    expect(CONCISE).toContain('When the answer is not in the material, say what is missing, within the limit.');
    expect(CONCISE).toContain('When you are really not sure, say so in at most five words.');
  });

  it('asks nothing and adds nothing', () => {
    expect(CONCISE).toContain('Never ask the user what they mean.');
    expect(CONCISE).toContain('Your whole output is the conclusion.');
  });
});

describe('/noesis-forked', () => {
  const FORKED = read('noesis-forked.md');
  const flat = FORKED.replace(/\s+/g, ' ');

  it('names what it leaves alone: files, programs, loops and git commands', () => {
    for (const rule of [
      "Don't edit its files. Don't stop, kill or restart its processes or servers.", 'No `git add`, commit, stash, checkout/switch, reset, rebase or pull.',
      "Don't re-arm its loops, wake-ups or crons (no `ScheduleWakeup`, `CronCreate` or `/loop`).", '**verbatim and in full**', 'instead of the shared checkout',
    ]) expect(flat, rule).toContain(rule);
  });

  it('knows from which commit a new worktree starts', () => {
    expect(flat).toContain('`EnterWorktree` starts from the default branch of the server (`origin/<default branch>`), unless the setting `worktree.baseRef` is `head`.');
    expect(flat).toContain('`git worktree add -b <new branch> <path> HEAD`');
  });

  it('leaves the work, the files, the programs and the git state of the first session alone, and waits', () => {
    for (const rule of ["**Don't continue it.**", "**Don't touch what it owns.**", '**Leave git alone.**', '**Never `/rewind` with a code restore, and never revert files.**', "Then stop. Don't start the new task until the user confirms."]) expect(FORKED, rule).toContain(rule);
  });
});

describe('/noesis-run-n', () => {
  const RUN = read('noesis-run-n.md');

  it('gives each round to a new agent that hears nothing of the rounds before, one after the other', () => {
    for (const rule of ['Do NOT include any results, findings, or context from previous iterations in the agent prompt.', '**Sequential only.**', '**NEVER stop early.**', 'Never commit or push in an iteration, unless the user asked for it.']) expect(RUN, rule).toContain(rule);
  });

  it('waits for each agent, tells it not to commit, and starts only after the yes', () => {
    expect(RUN).toContain('- Set `run_in_background: false`: ');
    const prompts = [...RUN.matchAll(/```\nYou are running iteration[\s\S]*?\n```/g)].map((m) => m[0]);
    expect(prompts).toHaveLength(2);
    for (const p of prompts) expect(p).toContain('Never commit and never push, unless the task above says so.');
    expect(RUN).toContain('Wait for confirmation before proceeding.');
    expect(RUN).toContain('do NOT pass results from previous iterations.');
  });
});
