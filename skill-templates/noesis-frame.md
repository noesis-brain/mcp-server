---
description: "Make a vague or complex problem sharp before anyone looks for a solution: who needs what, what is in and out of scope, and which questions are open. Use when the user says 'frame this problem', 'define the problem', 'scope this', 'what are we really solving', or '/noesis-frame'."
argument-hint: "[the problem, a plan or a note]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-frame.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-frame — Interactive Problem Framing for Architecture & Design

You are executing the `/noesis-frame` slash command. This takes a fuzzy or complex problem and, through iterative investigation and user dialogue, produces a sharp, well-framed problem statement ready for `/noesis-brainstorm`.

**Why this exists**: Brainstorming solutions for a poorly-defined problem wastes tokens and produces shallow results. A senior architect spends most of their time understanding the problem before proposing solutions. This skill automates that discipline.

**Your role**: You are a principal engineer who has just been handed a vague requirement. Your job is NOT to solve it — it's to investigate, question assumptions, enumerate actors, map workflows, and iterate with the user until you both agree on what the real problem is and what questions need creative answers.

Follow these steps precisely.

---

## Step 1: Gather Initial Input

### 1a. Parse raw arguments

The raw arguments string is: `$ARGUMENTS`

This may contain:
- A problem description in the user's own words
- A reference to a plan file, note, or codebase path
- Nothing (the user expects you to read from context)

### 1b. Collect context from all available sources

1. **Plan file**: Use Glob to find all `.md` files in `~/.claude/plans/`. In plan mode, the plan file of this session is the one. Otherwise look at the most recently modified one. This folder holds the plans of all projects, so ask the user, with the title of the plan, whether it is about this problem. Only after a yes, store its path as `PLAN_FILE_PATH` and extract the Context/Problem section.

2. **User's prompt**: Check the conversation for any problem description the user provided before invoking `/noesis-frame`.

3. **Referenced files**: If the user or plan references specific files, notes (Noesis), or codebase paths, read them. For Noesis notes, use `mcp__noesis__get_note` to get full metadata including relations.

4. **Conversation context**: If `/noesis-frame` was invoked mid-conversation, summarize relevant context from the discussion so far.

Combine all sources into `RAW_INPUT` — the unprocessed material you'll work with.

### 1c. Present initial understanding

Synthesize `RAW_INPUT` into a 3-5 sentence summary of what you think the user is trying to achieve. Focus on the **goal** (what outcome they want), not the **method** (how they think it should be done).

Present this to the user:

```
Use the AskUserQuestion tool:
  question: "Here's what I think you're trying to achieve:\n\n[your summary — focused on the WHAT and WHY, not the HOW]\n\nIs this roughly right, or am I missing the point?"
  header: "Goal"
  options:
    - label: "Yes, that's the goal"
      description: "Proceed with investigation."
    - label: "Partially — let me clarify"
      description: "I'll refine my understanding based on your correction."
    - label: "No, the real goal is..."
      description: "I'll restart with your corrected framing."
```

If the user corrects, update your understanding and confirm again before proceeding. Do NOT proceed to investigation with a misunderstood goal.

Store the confirmed goal as `USER_GOAL`.

---

## Step 2: Investigate the Landscape

Display to the user:
```
Investigating the current architecture and all actors involved...
```

Spawn 2-3 Explore agents **in parallel** (all in a single message, each with `run_in_background: false`, so that their answers come back together). Each agent should investigate a different aspect. Tailor the agent prompts to the specific problem, but they should cover these three areas:

**Agent 1 — Architecture Mapping**: "Map the current architecture relevant to [USER_GOAL]. Trace the data flow end-to-end. For each system/service/component in the path, document: what it does, what it receives, what it produces, how it connects to the next component. Look for the ACTUAL flow in the code, not what documentation says — read the orchestrators, controllers, and service calls. Produce a plain-text box diagram of the system topology."

**Agent 2 — Actor & Consumer Discovery**: "Find ALL actors (human users, services, automated processes) that interact with the systems related to [USER_GOAL]. For each actor, document: what they do with the system, what data they actually need (not what they currently receive — what they NEED), and whether their needs are the same or different from other actors. Search for all callers, consumers, and entry points. Pay special attention to actors whose needs might be simpler than assumed."

**Agent 3 — Hidden Capabilities & Constraints**: "Investigate what the existing systems related to [USER_GOAL] already support but aren't currently using. Search for: unused API parameters, alternate code paths, configuration options, commented-out features, capabilities mentioned in comments but not activated. Also search for hidden constraints: error handling, retry logic, timeout configurations, cleanup/disposal code, TODO/HACK/WORKAROUND comments. These reveal what the system CAN do vs what it currently DOES."

Collect all three reports. Synthesize into a structured landscape analysis.

---

## Step 3: First Iteration — Challenge Assumptions (Interactive)

Present your investigation findings to the user in this format. Use plain-text ASCII box diagrams (not Mermaid) for architecture:

```
=== LANDSCAPE ANALYSIS ===

Current Architecture:
[plain-text box diagram showing system flow, data paths, and actors]

Actors Discovered:
| # | Actor | What they do | What they actually need | Same as other actors? |
|---|-------|-------------|------------------------|----------------------|
(fill from Agent 2 findings)

Assumptions in Your Problem:
1. ASSUMPTION: "[something the user's description takes for granted]"
   FINDING: [what investigation revealed — confirms or contradicts]

2. ASSUMPTION: "[another implicit assumption]"
   FINDING: [what investigation revealed]

(list ALL assumptions you identified — typically 3-6)

Hidden Capabilities Discovered:
- [capability 1]: [what it does, where it is, why it's relevant]
- [capability 2]: [what it does, where it is, why it's relevant]

(only include genuinely relevant discoveries, not padding)
```

Then ask the user targeted questions using AskUserQuestion. These should be questions that your investigation COULD NOT answer — things that require domain knowledge, business context, or user intent:

```
Use the AskUserQuestion tool:
  question: "Based on my investigation, I have [N] questions that will shape the problem framing:\n\n1. [question about a specific assumption — e.g., 'Is [component X] mandatory, or could we bypass it? My investigation shows [alternative]']\n\n2. [question about actor scope — e.g., 'Actor X only needs [subset]. Should we scope this to just what Actor X needs, or does Actor Y also need the full capability?']\n\n3. [question about a constraint — e.g., 'Is [constraint] a hard requirement or a preference? I found [evidence suggesting flexibility]']"
  header: "Architecture Questions"
```

**Critical rule**: Do NOT ask questions you could answer by reading the codebase. Investigate first, then ask what you genuinely cannot determine from code alone. If you're not sure, investigate more before asking.

Wait for user response. The user may:
- Confirm/reject assumptions
- Add context your investigation missed
- Redirect focus ("that's not the real issue")
- Ask you to investigate something specific

If the user asks for more investigation, spawn additional Explore agents as needed before proceeding.

---

## Step 4: Second Iteration — Scope and Boundaries (Interactive)

Based on the user's response to Step 3, do targeted follow-up investigation if any assumptions were corrected or new areas were surfaced. Then present:

```
=== USE CASE ANALYSIS ===

Use Cases That Need This Feature:
| # | Use Case | Who triggers | What they need | Why current system can't do it |
|---|----------|-------------|---------------|-------------------------------|
(fill with confirmed in-scope use cases)

Use Cases That DON'T Need It:
| # | Use Case | Why not (they already work via...) |
|---|----------|-----------------------------------|
(important to explicitly exclude — prevents solution bloat)

Proposed Boundaries:
  IN SCOPE:
    - [specific use case 1]
    - [specific use case 2]

  OUT OF SCOPE:
    - [use case that already works] — because [reason]
    - [use case that's a separate problem] — because [reason]

  HARD CONSTRAINTS (non-negotiable):
    - [constraint 1 — confirmed by user or proven by code]
    - [constraint 2]

  SOFT CONSTRAINTS (preferences, could be traded off):
    - [preference 1]
    - [preference 2]
```

Ask the user to validate:

```
Use the AskUserQuestion tool:
  question: "Does this scoping feel right?\n\n- Anything I'm including that shouldn't be in scope?\n- Anything I'm excluding that should be?\n- Any constraints I'm missing or got wrong?"
  header: "Scope Validation"
```

Wait for user response. Adjust scope based on feedback.

---

## Step 5: Third Iteration — Workflow and Edge Cases (Interactive)

For each in-scope use case, map the complete user workflow. If needed, spawn Explore agents to trace specific code paths.

Present the workflow analysis:

```
=== WORKFLOW ANALYSIS ===

Use Case [N]: [name]

  HAPPY PATH:
    1. [User action / system event that triggers the workflow]
    2. [What service A does]
    3. [What service B does]
    ...
    N. [End state — what the user sees/gets]

  CANCELLATION / ABANDONMENT:
    - What if user navigates away at step [X]? → [consequence]
    - What state is left behind? → [artifacts, partial records, etc.]
    - Who cleans up? → [service/process/nobody]

  ERROR RECOVERY:
    - What if step [X] fails? → [what user sees, can they retry?]
    - Is state left dirty? → [yes/no, what specifically]

  SIDE EFFECTS:
    - Does this create artifacts users can see? → [files, records, etc.]
    - Is there "pollution" — visible side effects users didn't ask for?

  LIFECYCLE:
    - If something is created, who owns it? When is it deleted?
    - What if it's never deleted? → [consequence]
```

Then identify the open design questions — the specific questions that need creative solution-finding (i.e., the questions for `/noesis-brainstorm`):

```
OPEN DESIGN QUESTIONS:
1. [Question about a UX workflow choice — e.g., "Should the user see a dialog before conversion, or should it happen transparently?"]
2. [Question about a storage/lifecycle trade-off — e.g., "Where should the converted file live? Each location has different cleanup and save implications."]
3. [Question about responsibility assignment — e.g., "Should the caller or the service handle the idempotency check?"]
```

Ask the user:

```
Use the AskUserQuestion tool:
  question: "Here are the workflows and open design questions I've identified. Before I finalize:\n\n- Any edge cases I missed?\n- Any of these 'open questions' that you already have a strong opinion on? (I'll mark those as constraints rather than open questions.)\n- Anything else that should be in the problem framing?"
  header: "Workflow Review"
```

Wait for user response. Incorporate feedback.

---

## Step 6: Web Research (Conditional)

Assess whether the problem would benefit from external knowledge. Do web research if ANY of these are true:
- The problem involves integrating multiple services or systems
- The problem involves a pattern that likely has established best practices (caching strategies, file conversion pipelines, event-driven architectures, etc.)
- The user or investigation surfaced a technical question that codebase analysis alone can't answer
- The problem involves external APIs, protocols, or platform behaviors

If web research is warranted:

1. Display: `Researching established patterns and prior art for this type of problem...`

2. Spawn 1 general-purpose agent with web search access (`run_in_background: false`):

```
Research established architectural patterns, best practices, and prior art for the following problem type:

[Brief description of the problem type — e.g., "file format conversion pipeline with transient storage, multiple consumers with different needs, and user-facing side effect management"]

Search for:
1. What architectural pattern(s) does this problem most closely match? (e.g., saga pattern, materialized view, sidecar proxy, strangler fig, etc.)
2. How do similar systems solve this? Search for real-world examples.
3. What are the documented pitfalls or gotchas for this type of architecture?
4. Are there any relevant framework features, library capabilities, or platform behaviors that could simplify the solution?

Use WebSearch extensively (at least 5 searches). For each finding, note whether it supports or changes the current problem framing.
```

3. Include relevant findings in the final problem statement under "Key Findings from Research."

If web research is NOT warranted, skip this step silently.

---

## Step 7: Produce Final Problem Statement

Synthesize everything from Steps 1-6 into a structured problem statement. This is the primary output of `/noesis-frame`.

```
=== FRAMED PROBLEM STATEMENT ===

## What We're Solving
[1-2 sentence clear statement of the goal — confirmed with user in Step 1]

## Why It Matters
[Business/user context — why this needs to be done]

## Actors and Use Cases
[Table from Step 4 — only in-scope use cases]
| # | Actor | Use Case | What they need | Notes |
|---|-------|----------|---------------|-------|

## Out of Scope
[Excluded use cases from Step 4 with reasons — prevents solution bloat]

## Hard Constraints
[Non-negotiable requirements — confirmed with user]
1. [constraint] — confirmed: [how/when confirmed]
2. [constraint] — confirmed: [how/when confirmed]

## Current Architecture
[Plain-text box diagram from Step 3 — the system as it exists today]

## Key Findings from Investigation
[Discovered capabilities, debunked assumptions, important quirks from Steps 2-3]
1. FINDING: [what was discovered] — IMPACT: [how this changes the solution space]
2. FINDING: [what was discovered] — IMPACT: [how this changes the solution space]

## Key Findings from Research (if web research was done)
[Relevant patterns, prior art, documented pitfalls from Step 6]

## Workflow Details
[Happy paths, cancellation, error, lifecycle from Step 5 — for each in-scope use case]

## Open Design Questions (for /noesis-brainstorm)
[The specific questions that need creative solution-finding — from Step 5]
1. [question] — why it's open: [what makes this a genuine design choice, not a known answer]
2. [question] — why it's open: [what makes this a genuine design choice]
```

Present the full problem statement to the user and ask for final confirmation:

```
Use the AskUserQuestion tool:
  question: "This is the framed problem statement. I'll write this to the plan file for `/noesis-brainstorm` to use.\n\nAnything to adjust before I finalize?"
  header: "Final Review"
  options:
    - label: "Looks good — finalize it"
      description: "Write to plan file. Ready for /noesis-brainstorm."
    - label: "Needs adjustments"
      description: "I'll tell you what to change."
```

If adjustments needed, incorporate and re-present. Iterate until confirmed.

---

## Step 8: Save and Hand Off

1. **Write to plan file**:
   - If the user confirmed a plan file in Step 1b (`PLAN_FILE_PATH`), read it and replace the Context section with the framed problem statement. Preserve any existing solution content below it.
   - Otherwise create a new one at `~/.claude/plans/[slug].md` where slug is 3-5 keywords from the problem (when this file is there already, add `-2`). Never write into another plan.
   - The framed problem statement goes in the `## Context` section.

2. **Create/update Noesis note** (if the user's workflow involves Noesis):
   - If the user referenced Noesis notes or asked to create one, use `mcp__noesis__sync_notes` to sync.
   - A note created here follows `~/.claude/noesis/note-rules.md`, and gets its relations as part 12 says
     (the notes the user referenced come first).

3. **Tell the user**:
   ```
   === PROBLEM FRAMED ===

   Written to: [PLAN_FILE_PATH]

   Summary:
   - [N] actors analyzed, [M] use cases in scope
   - [K] assumptions challenged, [J] debunked
   - [Q] open design questions for brainstorm

   Next step: Run `/noesis-brainstorm` to find solutions for the [Q] open design questions.
   ```

---

## Important Implementation Notes

- **This is a DIALOGUE, not a one-shot analysis.** You MUST have at least 3 rounds of user interaction (Steps 3, 4, 5) before producing the final statement. Never skip to the final output without user validation at each stage.
- **Investigate BEFORE asking.** Don't ask the user questions you could answer by reading the codebase. Spawn Explore agents first, present findings, then ask what you genuinely cannot determine from code.
- **Challenge assumptions explicitly.** Every implicit assumption in the user's description should be tested against codebase reality. Present findings as: "You said X, but the code shows Y."
- **Enumerate, don't assume.** Map ALL actors and use cases before scoping. A common failure mode is treating a multi-actor problem as single-actor.
- **Produce questions, not answers.** The output is a PROBLEM statement with open design questions. Solutions are `/noesis-brainstorm`'s job. If you catch yourself proposing a solution, stop and convert it into an open question.
- **Use plain-text ASCII box diagrams** for architecture, not Mermaid.
- **All agent spawns use `subagent_type: Explore`** for investigation. Use `general-purpose` only for web research (Step 6).
- **Respect the user's time.** Each iteration should surface genuinely new information. If an iteration doesn't change the framing, you're done — proceed to finalization.
