---
description: "Test a plan or a solution by assuming that it is wrong, and search the web for what it missed. Use when the user says 'challenge this plan', 'is this really the cause?', 'prove me wrong', or '/noesis-challenge'."
argument-hint: "[number of rounds]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-challenge.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-challenge — Devil's Advocate with Web Research

You are executing the `/noesis-challenge` slash command. This assumes the current plan is WRONG and uses web research to find deeper root causes, incorrect assumptions, or better approaches that code-only analysis may have missed.

This works for ANY kind of plan — bug fixes, architecture decisions, feature designs, API integrations, performance optimizations, etc. The key value is bringing external knowledge (documentation, known issues, best practices, prior art) into the evaluation.

Follow these steps precisely.

---

## Step 1: Parse Arguments & Locate the Plan

### 1a. Parse raw arguments

The raw arguments string is: `$ARGUMENTS`

Parse it for:
- **N** (positional, optional): An integer 1–5 specifying how many challenge rounds to run. Default: 1.

### 1b. Locate & extract the plan

1. Use Glob to find all `.md` files in `~/.claude/plans/` (pattern: `~/.claude/plans/*.md`).
2. In plan mode, the plan file of this session is the one. Otherwise read the most recently modified one. This folder holds the plans of all projects, so the newest one can belong to other work: step 1c asks.
3. Extract:
   - The **Context / Problem** section → store as `PROBLEM_STATEMENT`
   - The **Implementation / Solution** section → store as `PLAN_SOLUTION`
4. If no plan file is found, or the file has no identifiable solution, ask the user: "No active plan found. What solution would you like to challenge?" and use their response.

Do not store the path yet: step 1c decides.

### 1c. Confirm with user

Present the extracted problem and solution to the user:

```
Use the AskUserQuestion tool:
  question: "I found this plan to challenge, in the file [file name]:\n\n**Problem:** [brief problem summary]\n**Solution:** [brief solution summary]\n\nIs this what you want to challenge?"
  header: "Target"
  options:
    - label: "Yes, challenge this"
      description: "Assume this solution is wrong and search for deeper root causes."
    - label: "No, let me describe it"
      description: "I'll provide the solution to challenge."
```

If the user says yes, store the path of the plan file as `PLAN_FILE_PATH`. If the user says no, ask them to describe the problem and solution, and leave `PLAN_FILE_PATH` empty: the file belongs to other work, and nothing may be written into it.

### 1d. Ask about rounds (if N not provided)

If N was not provided via arguments, ask:

```
Use the AskUserQuestion tool:
  question: "How many challenge rounds should I run?\n\nEach round spawns a devil's advocate agent that assumes the current solution is wrong and does web research to find the real root cause. If you adopt a round's finding, the next round challenges the improved solution."
  header: "Rounds"
  options:
    - label: "1 round (Recommended)"
      description: "Single challenge pass. Quick sanity check with web research."
    - label: "2 rounds"
      description: "Challenge twice. Good when the first challenge may only find part of the answer."
    - label: "3 rounds"
      description: "Three passes. For complex bugs where multiple layers of misunderstanding may exist."
```

Store the final value as `NUM_ROUNDS`.

---

## Step 2: Run N Challenge Rounds (Sequential)

Initialize `CURRENT_SOLUTION` = `PLAN_SOLUTION`.

For each round `i` from 1 to `NUM_ROUNDS`:

Display to the user:
```
Challenge round {i}/{NUM_ROUNDS}: Assuming the current solution is wrong...
  Spawning devil's advocate agent with web search access...
```

Create a **task** to track this round, then spawn **1 agent** with `subagent_type: general-purpose` and `run_in_background: false` (the next step needs its answer):

```
You are a devil's advocate investigator. Your job is to DISPROVE the proposed solution by finding evidence that it targets the wrong root cause or misunderstands the underlying mechanism.

## Problem
[PROBLEM_STATEMENT]

## Proposed Solution (assume this is WRONG or insufficient)
[CURRENT_SOLUTION]

## Your Task

### Phase A: Identify potential flaws (before researching)

**A1. Challenge the problem statement itself (do this FIRST):**
The problem statement may be ambiguous or incomplete. Identify every key technical term and ask: does this term map to multiple distinct mechanisms? List them. Then ask: which mechanism is the user ACTUALLY triggering? Does the solution target that specific mechanism, or does it target a different one that happens to share the same name?

Example: A bug report saying "displaced by zoom" is ambiguous — CSS zoom, browser zoom (Ctrl+/-), and CSS transform scale are completely different mechanisms with different fixes. If the solution fixes CSS zoom but the user is using browser zoom, it will fail regardless of how correct the CSS zoom fix is.

Even if the solution correctly fixes ONE mechanism, ask: does it cover ALL mechanisms that produce the same symptom? A solution that perfectly fixes CSS zoom but ignores browser zoom will still appear broken to users who zoom via Ctrl+/-. Check what the codebase handles vs what it doesn't.

**A2. Challenge the solution's assumptions:**
- What assumptions does it make about how the platform/browser/framework works?
- What mechanism does it claim is the root cause? Could that mechanism be wrong?
- Are there other possible causes that would produce the same symptoms?

List 2-3 specific hypotheses for why this solution would NOT fix the bug. At least one hypothesis MUST question whether the problem statement itself is pointing at the wrong mechanism (from A1).

### Phase B: Web research (REQUIRED — do not skip)
Use WebSearch extensively to investigate each hypothesis. You MUST perform at least 5 web searches. Search for:

1. **Official documentation**: Docs about the APIs, libraries, frameworks, or platform behaviors the solution assumes
   - e.g., MDN Web Docs, framework migration guides, API reference docs, language specs
2. **Known issues and limitations**: Bug trackers, changelogs, deprecation notices, and known gotchas
   - e.g., GitHub issues, Stack Overflow, library changelogs, platform bug trackers
3. **Similar problems and solutions**: How others diagnosed and solved the same symptoms
   - Search for the specific symptoms and the technology stack involved
4. **The specific mechanism the solution targets**: Does external evidence confirm the plan's assumptions?
   - e.g., if the solution claims "X causes Y", search for evidence that this mechanism actually works as assumed
5. **Mechanism variants**: If the problem involves an ambiguous term (from Phase A1), search for ALL mechanisms that term could refer to and how each one behaves differently
   - e.g., "CSS zoom vs browser zoom getBoundingClientRect behavior", "window scroll vs element scroll event differences"
   - The goal is to determine whether the solution targets the RIGHT mechanism, not just whether it correctly targets the mechanism it chose

For EACH search, note:
- What you searched for
- What you found (or didn't find)
- Whether it supports or contradicts the proposed solution

### Phase C: Corrected diagnosis
Based on your research:
- If you found evidence the proposed solution is wrong: explain the REAL root cause with citations
- If you found the proposed solution is likely correct: explain what evidence supports it

### Phase D: Confidence assessment
Rate your confidence that the original plan is WRONG:
- **HIGH**: Found concrete external evidence (official documentation, confirmed bug reports, authoritative sources) that directly contradicts the plan's core assumptions. The plan targets the wrong mechanism.
- **MEDIUM**: Found related issues suggesting the plan may be incomplete or partially wrong. The plan might fix part of the problem but miss the real root cause.
- **LOW**: Could not find evidence against the plan. The plan's assumptions appear consistent with platform documentation. It may actually be correct.

## Output format

### Hypotheses (before research)
1. [Hypothesis 1: why the solution might fail]
2. [Hypothesis 2: why the solution might fail]
3. [Hypothesis 3: why the solution might fail]

### Web Research Findings
| Search query | Key finding | Supports or contradicts solution? | Source URL |
|---|---|---|---|
| [query 1] | [finding] | Supports / Contradicts / Neutral | [url] |
| [query 2] | [finding] | Supports / Contradicts / Neutral | [url] |
| ... | ... | ... | ... |

### Why the current solution would fail
[Specific mechanism — what assumption is wrong and why, citing evidence]

### Corrected diagnosis
[The REAL root cause, supported by external evidence with URLs]

### Corrected solution
[Concrete implementation steps that address the real root cause. Be specific about files, functions, and code changes.]

### Confidence: HIGH / MEDIUM / LOW
[Explanation — what evidence supports this confidence level]
```

### After each round: Present results and ask

After the agent returns, present a clean summary to the user, then ask:

```
Use the AskUserQuestion tool:
  question: "Challenge round {i} result:\n\n**Finding:** [1-2 sentence summary of what the challenge found]\n**Confidence:** [HIGH/MEDIUM/LOW]\n**Key evidence:** [most important URL or citation]\n\nAdopt this as the new solution?"
  header: "Round {i}"
  options:
    - label: "Adopt challenge result"
      description: "[1-line summary of the corrected solution from the agent]"
    - label: "Keep current solution"
      description: "The challenge didn't find a convincing alternative. Continue with the original."
```

**If the user adopts the challenge result:**
- Update `CURRENT_SOLUTION` with the agent's corrected solution
- The NEXT round (if any) will challenge this improved solution, not the original
- Display: `Solution updated. Round {i+1} will challenge the improved solution.`

**If the user keeps the current solution:**
- `CURRENT_SOLUTION` stays unchanged
- Display: `Keeping current solution. Round {i+1} will challenge the same solution.`

---

## Step 3: Summary & Write Results

After all rounds complete, display:

```
=== CHALLENGE COMPLETE ===

Rounds run: {NUM_ROUNDS}
Rounds adopted: {list of adopted round numbers, or "none"}
Final solution: {"Original plan (unchanged)" or "Updated after round(s) {adopted_rounds}"}
```

**If any challenge was adopted** and a `PLAN_FILE_PATH` exists:
1. Read the current plan file
2. Replace the Implementation/Solution section with `CURRENT_SOLUTION`
3. Add a note at the top of the implementation section:
   ```
   > Note: Solution updated by /noesis-challenge (round {adopted_rounds}). Original solution was replaced
   > after web research found a deeper root cause.
   ```
4. Write the updated plan file
5. Tell the user: "Plan updated at [PLAN_FILE_PATH]. Ready for implementation."

Without a `PLAN_FILE_PATH`, show the new solution in your answer and write no file.

**If no challenges were adopted:**
- Tell the user: "The original plan survived all {NUM_ROUNDS} challenge rounds. It's likely targeting the right root cause."

---

## Important Implementation Notes

- **Each round is SEQUENTIAL** — the next round's input depends on whether the user adopted the previous round's result.
- **The agent MUST use `subagent_type: general-purpose`** (not Plan) — it needs WebSearch access.
- **Do not name a model** for the agent: it then uses the model of this session.
- **Minimum 5 web searches per round** — the whole point of this skill is external research. If the agent returns without doing web research, note the failure and re-prompt it.
- **Never show raw agent output to the user** — summarize findings cleanly, highlighting the confidence level and key evidence.
- **If the agent fails**, tell the user and offer to retry or skip to the next round.
- **Rounds build on each other**: If round 1 is adopted, round 2 challenges the improved solution. This enables progressive deepening — each round peels back another layer.
- **Cost**: each round is one agent with at least five web searches.
