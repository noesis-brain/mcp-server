---
description: "Run one prompt or slash command N times, one after the other, each time with a fresh agent, and write one report. Use when the user says 'run this 5 times', 'repeat this N times', 'test and fix this 3 times', or '/noesis-run-n <n> <task>'."
argument-hint: "<n> [task]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-run-n.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-run-n — Repeat a Task N Times

You are executing the `/noesis-run-n` slash command. This runs any task N times sequentially, where each iteration can build on fixes from previous iterations. After all iterations complete, produce a consolidated report.

Follow these steps precisely.

---

## Step 1: Parse Arguments

The raw arguments string is: `$ARGUMENTS`

Parse it for **N** — a positive integer specifying how many iterations to run. Text after the number is the task.

- If N is provided and valid (integer >= 1), proceed to Step 2.
- If N is missing or invalid, ask the user: "How many times should I run the task?"
- Wait for the answer before proceeding.

---

## Step 2: Get the Task

When the arguments already name the task, use it. Otherwise ask the user: **"What task should I repeat N times?"**

Explain they can provide:
- A slash command (e.g., `/code-review`)
- Any freeform instruction (e.g., "check for TypeScript errors in src/mobile and fix any found")

Wait for the user's response before proceeding.

---

## Step 3: Confirm Before Starting

Present a confirmation to the user:

> **Run-N Plan:**
> - **Task:** [the task they described]
> - **Iterations:** [N]
> - **Mode:** Sequential (each iteration builds on previous fixes)
>
> Ready to start?

Wait for confirmation before proceeding.

---

## Step 4: Execute N Iterations

Each iteration runs as an **independent Agent** with a fresh context window. This prevents memory/anchoring bias — each iteration discovers issues on its own without being influenced by what previous iterations found.

For each iteration i = 1 to N:

### 4a. Announce the iteration
Print a clear header:
```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  Iteration [i] of [N]
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
```

### 4b. Spawn an independent agent for this iteration

Use the **Agent tool** to spawn a fresh agent. The agent MUST have its own isolated context — do NOT pass results from previous iterations.

**If the task references a slash command** (starts with `/`), use this agent prompt:
```
You are running iteration [i] of [N] of a repeated task.

Execute the following slash command by invoking it with the Skill tool:
  Skill: "[command-name]"  (e.g., "code-review")
  Args: "[any arguments]"

Never commit and never push, unless the task above says so.

After the skill completes, summarize your findings in this exact format:

ITERATION_RESULT:
- FOUND: [list of issues, errors, or observations discovered]
- FIXED: [list of issues resolved or changes made]
- REMAINING: [list of unresolved issues, if any]
```

**If the task is freeform**, use this agent prompt:
```
You are running iteration [i] of [N] of a repeated task.

Execute this task:
[the freeform task description]

Never commit and never push, unless the task above says so.

After completing the task, summarize your findings in this exact format:

ITERATION_RESULT:
- FOUND: [list of issues, errors, or observations discovered]
- FIXED: [list of issues resolved or changes made]
- REMAINING: [list of unresolved issues, if any]
```

**Important agent settings:**
- Set `run_in_background: false`: without it, the agent works in the background and gives no result yet. Each agent must complete before the next starts, because later iterations depend on file system changes from earlier ones. When an agent runs in the background all the same, wait for the message with its result.
- Do NOT include any results, findings, or context from previous iterations in the agent prompt. Each agent must evaluate independently.

### 4c. Record and print results

After the agent completes, parse its response and record the findings. Print a brief summary:
```
Iteration [i] summary:
- Found: [what was discovered]
- Fixed: [what was resolved]
- Remaining: [what's still open]
```

Then proceed to the next iteration.

### CRITICAL RULES for iteration execution:
- **NEVER stop early.** Always complete all N iterations, even if an iteration finds nothing or the task appears "done."
- **Sequential only.** Do not parallelize iterations. Each agent must complete before the next spawns, because later iterations depend on fixes made in earlier ones.
- **Independent agents.** Each iteration MUST run as a separate Agent tool call with a fresh context. NEVER execute the task inline or pass previous results to the agent. This ensures each iteration evaluates the full scope without anchoring bias.
- **Fresh evaluation each time.** Because each agent has no memory of previous iterations, it naturally re-evaluates the full scope of the task.

---

## Step 5: Consolidated Report

After ALL N iterations are complete, print a final consolidated report:

```
╔══════════════════════════════════════════╗
  Run-N Complete: [N] iterations finished
╚══════════════════════════════════════════╝
```

The report should include:

### Per-Iteration Breakdown
A table or list showing each iteration's key findings and actions.

### Overall Summary
- **Total issues found** across all iterations
- **Total issues fixed** across all iterations
- **Recurring issues** (appeared in multiple iterations)
- **Trend** (improving, stable, or degrading across iterations)
- **Remaining issues** (if any) after the final iteration

### Tailor the report to the task type:
- **Testing tasks**: Focus on pass/fail, errors found/fixed, test coverage
- **Review tasks**: Focus on categories of issues, severity levels
- **Build tasks**: Focus on build success/failure, warnings eliminated
- **General tasks**: Focus on changes made, outcomes observed

---

## Reminders
- The user may have rules of their own in CLAUDE.md. They hold for each iteration too.
- Never commit or push in an iteration, unless the user asked for it.
- If the repeated task involves code changes, the user should test after the full run completes
