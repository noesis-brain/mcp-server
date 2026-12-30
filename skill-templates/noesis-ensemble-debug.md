---
description: "Solve a hard bug with five independent agents and one that compares their answers, after a first fix did not work. Use when the user says 'the fix did not work', 'debug this with several agents', 'I tried everything', or '/noesis-ensemble-debug'."
argument-hint: "[the bug]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-ensemble-debug.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-ensemble-debug — several independent agents for a hard bug

Solve difficult bugs using multi-agent consensus analysis, leveraging your own failed attempts as a "failed pioneer" to guide deeper investigation.

## Prerequisites

This skill works best when you have already tried a fix that didn't work. Your failed attempt provides valuable context.

## Your Task

### Phase 0: Auto-Detect Issue
First, summarize the current situation from the conversation context:

1. **What is the unfixed issue?** (e.g., "Context menu appears at wrong position when scrolled")
2. **What fix did you already try?** (e.g., "Changed CSS position: absolute to fixed")
3. **What went wrong?** (e.g., "Menu appeared near top toolbar instead of near clicked item")

If you can detect the issue from context, present a brief summary to the user:
> "I understand the issue: [summary]. I tried [fix] but it [result]. Starting multi-agent analysis..."

If you cannot detect the issue from context, ask:
> "What issue are you trying to fix? Have you already tried a fix that didn't work?"

### Phase 1: Multi-Agent Analysis
Launch **5 parallel Plan agents** to independently analyze the issue (all in a single message, each with `run_in_background: false`):
- Each agent explores the codebase and proposes a fix
- No agent should see another's work
- Each should return its findings (diagnosis, proposed fix, unique insights): a Plan agent writes no file

### Phase 2: Compiler Agent
After all 5 agents complete, launch an independent **Compiler agent** (`run_in_background: false`). Give it the 5 answers in full, and let it:
- Read all 5 answers
- Create a consensus comparison table:
  | Agent | Diagnosis | Proposed Fix | Unique Insights |
- Identify patterns (all agree / most agree / no consensus)
- Compile the final recommended plan

### Phase 3: Failed Pioneer Review
**You (the current session)** review the compiled plan:

**IF the plan is DIFFERENT from what you tried:**
- The plan is worthy of trying
- Take back your own earlier changes, and nothing that the user or another tool changed
- Proceed to implement the new plan

**IF the plan is THE SAME as what you tried:**
- Provide your "failed pioneer" context to the user:
  > "The agents converged on the same solution I already tried. However, when I
  > implemented it, [describe what went wrong]. There could be a deeper issue
  > with [your hypothesis]. Let me launch a deeper analysis..."
- Proceed to Phase 4b

### Phase 4a: Implement Different Plan
If the consensus plan differs from your failed attempt:
1. Take back your own earlier changes, and nothing else
2. Apply the new plan
3. Test and verify

### Phase 4b: Deeper Analysis (Same Plan Failed)
If the consensus matches your failed attempt:
1. Launch another independent **Deep Analysis agent** (`run_in_background: false`) with your failed pioneer insights:
   - What you tried
   - What went wrong
   - Your hypothesis about deeper issues (e.g., "inline styles may be overriding CSS")
2. This agent should investigate:
   - CSS specificity (inline styles, !important)
   - JavaScript style interference (.css(), .style)
   - Framework conflicts (Bootstrap, jQuery)
   - Build artifacts affecting styles
3. Produce a **brand new plan** that avoids the known failure

### Phase 5: Present Solution
Present the final solution with:
1. Root cause explanation
2. Why the "obvious" fix didn't work (if applicable)
3. The correct fix location and code
4. Verification steps

## Arguments

$ARGUMENTS

## Start

Begin with Phase 0: Auto-Detect Issue. Then proceed through all phases automatically.
