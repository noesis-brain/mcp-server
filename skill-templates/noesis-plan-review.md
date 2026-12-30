---
description: "Let several independent reviewers read an implementation plan and report risks, gaps and simpler ways, sorted by how many of them agree. Use when the user says 'review the plan', 'check my plan', 'review it before we build', or '/noesis-plan-review'."
argument-hint: "[path of the plan]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-plan-review.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-plan-review — several reviewers for a plan

**CRITICAL: You MUST use AskUserQuestion to ask how many reviewers BEFORE spawning any agents.**

## Step 1: Locate the Plan

Identify what plan to review:
- If user specifies a plan file path, read that file
- If in plan mode, read the current plan file
- If user pastes plan content directly, use that
- If unclear, ask the user to specify or paste the plan

## Step 2: Ask User How Many Reviewers (MANDATORY)

**YOU MUST USE THE AskUserQuestion TOOL HERE. DO NOT PROCEED WITHOUT USER RESPONSE.**

Use AskUserQuestion with:
- **question**: "How many reviewers would you like to use?"
- **header**: "Reviewers"
- **options**:
  1. label: "1", description: "Single review pass"
  2. label: "3 (Recommended)", description: "Good balance of coverage and speed"
  3. label: "5", description: "Maximum coverage, more thorough consensus"

(User can type "Other" for 2 or 4)

**STOP AND WAIT for user response before Step 3.**

## Step 3: Spawn Reviewer Agent(s)

Spawn N identical reviewer agents in parallel using `subagent_type: "general-purpose"` and `run_in_background: false`: they still work at the same time, and their answers come back together.

**ALL reviewers MUST be spawned in a SINGLE message (parallel execution).**

### Reviewer Prompt (same for all reviewers)
```
You are a plan reviewer. Analyze the implementation plan for potential issues:

- Direction: wrong problem being solved, simpler alternatives overlooked, misaligned with user intent
- Mechanism coverage: does the plan identify the SPECIFIC technical mechanism causing the symptom? If the problem description uses a term that could refer to multiple distinct mechanisms (e.g., "zoom" could mean CSS zoom, browser zoom, or transform scale), does the plan address all of them or only one? If only one, does it justify why the others don't apply? Flag any ambiguous mechanism terms that the plan resolves without evidence. Also flag if the plan handles only one mechanism when multiple could produce the same symptom (e.g., fixing CSS zoom but not browser zoom).
- Reuse: reinventing functionality that already exists in the codebase
- Style: long comments that say what the code says already, or names that do not fit the rest of the codebase
- Regression risks: changes to shared code, API modifications, schema changes
- Architecture concerns: pattern inconsistencies, coupling, separation of concerns
- Edge cases: error scenarios, boundary conditions, race conditions, partial failures

For each finding, provide:
- **Issue**: What the concern is
- **Severity**: High / Medium / Low
- **Reasoning**: Why this matters
- **Recommendation**: How to address it

If no significant issues found, state that clearly.
Be concise and focus on actionable findings only.
```

Append to the prompt: `"\n\n---\n\n# Plan to Review\n\n" + [plan content]`

## Step 4: Deduplicate and Consolidate Findings

After all reviewers return:
- Group similar/identical findings across reviewers
- Findings identified by multiple reviewers get **higher confidence** (note how many reviewers flagged it)
- Remove true duplicates, keeping the best-articulated version
- Sort by confidence (multi-reviewer findings first), then by severity

## Step 5: Present Results

Format:
```
## Plan Review Results

**Reviewers used**: N | **Total raw findings**: X | **After dedup**: Y

### High Confidence (flagged by multiple reviewers)
- Finding 1: [Title] (N/N reviewers) — Severity: High
  - Issue: ...
  - Recommendation: ...

### Other Findings
- Finding 2: [Title] (1/N reviewers) — Severity: Medium
  - Issue: ...
  - Recommendation: ...

### Summary
- High confidence findings: X
- Other findings: Y
- No issues found by: Z reviewers (if any)
```

**After presenting results, YOU MUST USE AskUserQuestion to ask the user whether to revise the plan. DO NOT end your turn without this.**

Use AskUserQuestion with:
- **question**: "Would you like me to revise the plan to address these findings?"
- **header**: "Revise plan?"
- **options**:
  1. label: "Yes, revise the plan", description: "Update the plan to address the review findings"
  2. label: "No, keep as-is", description: "Proceed without changes"

**STOP AND WAIT for user response before Step 6.**

## Step 6: Revise Plan (If Requested)

Update the plan to address accepted findings.

## Arguments

$ARGUMENTS

## Start

Begin with Step 1: Locate the Plan.
