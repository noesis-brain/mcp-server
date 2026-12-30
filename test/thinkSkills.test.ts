/** The five skills that help to think (TCK-2152, AC8): frame, brainstorm, challenge, plan-review, ensemble-debug. */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const read = (name: string) => fs.readFileSync(path.join(__dirname, '..', 'skill-templates', `noesis-${name}.md`), 'utf8');
const ALL = ['frame', 'brainstorm', 'challenge', 'plan-review', 'ensemble-debug'];

describe.each(ALL)('/noesis-%s', (name) => {
  const text = read(name);

  it('needs no other assistant and names no model, so it works with each plan of Claude Code', () => {
    expect(text).not.toMatch(/copilot|codex|gemini|chatgpt|\b(?:opus|sonnet|haiku|fable)\b/i);
  });

  it('waits for the agents whose answer the next step needs', () => {
    // Without this parameter, Claude Code starts an agent in the background, and the next step has nothing to read.
    expect(text).toContain('`run_in_background: false`');
    expect(text).not.toMatch(/[Dd]o not set `run_in_background`/);
  });

  it('numbers its steps from 1 without a gap', () => {
    const steps = [...text.matchAll(/^## Step (\d+): /gm)].map((m) => Number(m[1]));
    expect(steps).toEqual(steps.map((_, i) => i + 1));
    // A step that the text names is there.
    const last = steps.length;
    if (last) for (const m of text.matchAll(/\bStep (\d+)\b/g)) expect(Number(m[1]), m[0]).toBeLessThanOrEqual(last);
  });

  it('closes each block that it opens', () => {
    expect(text.split('\n').filter((l) => /^\s*`{3,}/.test(l)).length % 2).toBe(0);
  });
});

describe('what each of them must not lose', () => {
  it.each(['frame', 'brainstorm', 'challenge'])('%s writes only into a plan that the user confirmed: the folder holds the plans of all projects', (name) => {
    const text = read(name);
    expect(text).toContain('This folder holds the plans of all projects');
    expect(text).not.toMatch(/`PLAN_FILE_PATH` \(if (?:one was )?found\)/);
    expect(text).toMatch(/Only after a yes, store its path as `PLAN_FILE_PATH`|as `PLAN_FILE_PATH` only when the user said that this is the problem|If the user says yes, store the path of the plan file as `PLAN_FILE_PATH`/);
    expect(text).toMatch(/Never write into another plan|nothing may be written into it/);
    // The user can judge a plan only when the question names it.
    expect(text).toMatch(/with the title of the plan|in the plan \[file name\]|in the file \[file name\]/);
  });

  it('brainstorm gives no plan file to a problem that the user typed', () => {
    expect(read('brainstorm')).toContain('Then skip step 6: the problem comes from the user, and no plan file belongs to it.');
  });

  it('frame writes only into the plan that the user confirmed', () => {
    expect(read('frame')).toContain('If the user confirmed a plan file in Step 1b (`PLAN_FILE_PATH`), read it');
  });

  it('frame asks before it plans, and hands its result to brainstorm', () => {
    const text = read('frame');
    expect(text).toContain('## Step 3: First Iteration');
    expect(text).toContain('## Out of Scope');
    expect(text).toContain('`/noesis-brainstorm`');
  });

  it('brainstorm lets the agents plan alone, scores blind, and warns when all plans are the same', () => {
    const text = read('brainstorm');
    for (const part of ['### 1e. Frame: write the rubric before anyone plans', '## Step 2: Phase 1 — Independent Planning (Parallel)', '### Mechanism Monoculture Detection (HARD PAUSE)', '### 3b. Score every plan yourself, blind to the judge', '### 3f. Verify before presenting']) expect(text, part).toContain(part);
  });

  it('challenge assumes that the plan is wrong and looks it up on the web', () => {
    const text = read('challenge');
    expect(text).toContain('(assume this is WRONG or insufficient)');
    expect(text).toContain('### Phase B: Web research (REQUIRED — do not skip)');
    expect(text).toContain('**If any challenge was adopted** and a `PLAN_FILE_PATH` exists:');
  });

  it('plan-review gives each reviewer the same task, and never changes the plan without a yes', () => {
    const text = read('plan-review');
    expect(text).toContain('### Reviewer Prompt (same for all reviewers)');
    expect(text).toContain('## Step 6: Revise Plan (If Requested)');
    expect(text).toContain('**STOP AND WAIT for user response before Step 6.**');
  });

  it('ensemble-debug starts independent agents, and goes another way after a failed fix', () => {
    const text = read('ensemble-debug');
    for (const part of ['### Phase 1: Multi-Agent Analysis', '### Phase 3: Failed Pioneer Review', '### Phase 4b: Deeper Analysis (Same Plan Failed)']) expect(text, part).toContain(part);
  });
});
