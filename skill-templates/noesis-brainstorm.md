---
description: "Let several agents plan a solution without seeing each other's work, judge the plans against criteria that were written first, and offer the two best. Use when the user says 'brainstorm this', 'give me several solutions', 'let us compare approaches', or '/noesis-brainstorm'."
argument-hint: "[number of agents, 2 to 5]"
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-brainstorm.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

# /noesis-brainstorm — Multi-Agent Plan Brainstorming

You are executing the `/noesis-brainstorm` slash command. This spawns several independent agents to plan solutions in parallel. They never see or discuss each other's work. Then **you, the lead**, judge the plans against a rubric written up front, with one read-only cross-judge for a second view. You pick a base, graft at most one or two ideas from the others by hand, and verify the result.

**Why the agents never discuss:** when agents read and merge each other's plans until all agree, they drift toward consensus over correctness. Agents flip from right to wrong answers to agree (*Talk Isn't Always Cheap*, arXiv 2509.05396), and debate alone does not improve expected correctness (*Debate or Vote*, arXiv 2508.17536). Merging every idea also bloats the plan.

Follow these steps precisely.

---

## Step 1: Parse Arguments & Locate the Problem

### 1a. Parse raw arguments

The raw arguments string is: `$ARGUMENTS`

Parse it for:
- **num-agents** (positional, optional): An integer 2–5 specifying how many independent Claudes to spawn.

Note which values were explicitly provided and which are missing — you will ask about missing values in Step 1c after understanding the problem.

### 1b. Locate & extract the problem

1. Use Glob to find all `.md` files in `~/.claude/plans/` (pattern: `~/.claude/plans/*.md`).
2. In plan mode, the plan file of this session is the one. Otherwise read the most recently modified one. This folder holds the plans of all projects, so the newest one can belong to other work: step 6 asks.
3. Extract only the **Context** section (or "Problem" section) as raw material. Strip away any existing solution, implementation steps, or plan content.
4. **Sanitize into a neutral problem statement**: Rewrite the extracted Context to remove ALL solution-directional language:
   - Strip technology/API names proposed as solutions (e.g., "The fix: add a Redis cache", "use the export API v3")
   - Strip architecture/pattern suggestions (e.g., "strategy pattern", "discovery engine", "multi-source")
   - Strip approach hints that steer toward a specific implementation
   - Keep ONLY: what is broken, why it matters, what the desired end-user outcome is, and hard constraints
   - **Why**: The original Claude already embedded its preferred solution into the Context. If agents receive it verbatim, they anchor toward that approach and the brainstorm just rubber-stamps the original idea. Sanitization forces genuine independent exploration.
5. If no plan file is found, or the file has no identifiable Context/Problem section, ask the user: "No active plan found. What problem would you like to brainstorm?" and use their response as the problem statement. Then skip step 6: the problem comes from the user, and no plan file belongs to it.
6. **Present the sanitized problem to the user and ask them to confirm it's correct before proceeding.** Use AskUserQuestion:
   - question: "I found this problem in the plan [file name]:\n\n[problem text]\n\nIs this the right problem to brainstorm?"
   - options: "Yes, brainstorm this" / "No, let me describe the problem"
   - If the user says no, ask them to describe the problem, and forget the file: it belongs to other work, and nothing may be written into it.

Store the confirmed problem as `PROBLEM_STATEMENT`.
Store the path of the plan file as `PLAN_FILE_PATH` only when the user said that this is the problem.

If `PLAN_FILE_PATH` is not set, create a new file now:
1. Generate a short slug from the PROBLEM_STATEMENT (3-5 lowercase keywords joined by hyphens, e.g., "chat-draw-zoom-displacement").
2. Write a new plan file to `~/.claude/plans/[slug].md` (when this file is there already, add `-2`) with:
   ```
   # Fix: [1-line summary of PROBLEM_STATEMENT]

   ## Context

   [PROBLEM_STATEMENT]
   ```
3. Set `PLAN_FILE_PATH` to the new file path.
4. Tell the user: "Created plan file: [PLAN_FILE_PATH]"

### 1c. Classify problem type & assess complexity

**First, classify the problem type.** This determines which thinking framework agents receive.

Classify as one of:

- **BUG/BEHAVIOR**: Something is broken or behaving incorrectly. There is a specific symptom that can be reproduced. The solution is a code change that fixes the behavior. Signals: "doesn't work", "wrong result", "crashes when", "broken", "error when"

- **ARCHITECTURE/DESIGN**: A decision about how systems, services, or components should interact. There may be no bug — the question is what the right design is. Multiple valid solutions exist with different trade-offs. Signals: "how should X work", "design for", "architecture", "integrate", "pipeline", "workflow", "which approach", "service boundary", feature requests spanning multiple services/repos

- **HYBRID**: A bug that reveals a fundamental design flaw, where the fix requires rethinking the architecture. Classify as ARCHITECTURE/DESIGN — the design framework subsumes the bug framework.

Store as `PROBLEM_TYPE`.

**For ARCHITECTURE/DESIGN problems**: Check whether the PROBLEM_STATEMENT contains structured `/noesis-frame` output (look for sections like "Hard Constraints", "Actors and Use Cases", "Key Findings from Investigation", "Open Design Questions"). If these sections are NOT present — meaning the problem statement is raw/unframed — display a recommendation:

```
This looks like an architecture/design problem. The problem statement
appears unframed — no actor enumeration, constraint validation, or
assumption testing visible.

For best results, consider running `/noesis-frame` first to investigate the
landscape, challenge assumptions, and sharpen the problem statement.

Proceed with brainstorm anyway?
```

Use AskUserQuestion with options: "Proceed anyway" / "Run /noesis-frame first". If the user chooses to run `/noesis-frame` first, tell them: "Run `/noesis-frame` now. When it finishes, run `/noesis-brainstorm` again." and stop.

**Now assess complexity** to recommend the number of agents:

- **Simple** (single-file fix, clear solution, low ambiguity): recommend 2 agents
- **Medium** (multi-file change, some design choices): recommend 3 agents
- **Complex** (architectural decision, many unknowns, cross-cutting concerns): recommend 4–5 agents
- **Highly contentious** (multiple valid architectures, major trade-offs, no obvious winner): recommend 5 agents

**For ARCHITECTURE/DESIGN problems**: The minimum recommendation is 4 agents, regardless of apparent simplicity. Architecture problems need diversity: premature convergence is the primary failure mode.

Mark the recommended option with "(Recommended)" in the question below. If num-agents is already provided via arguments, skip the question.

If **num-agents** is missing or not a valid integer in 2–5, ask the user:

```
Use the AskUserQuestion tool:
  question: "How many independent Claudes should brainstorm?\n\nEach agent explores the codebase independently and produces its own plan. All agents get the same neutral prompt — diversity comes from natural reasoning variance. More agents = more diverse ideas but higher cost.\n\nBased on this problem's complexity, I recommend N agents."
  header: "Agents"
  options:
    - label: "2"
      description: "Quick comparison — fastest and cheapest. Good for simple, focused problems."
    - label: "3"
      description: "Good balance of diversity and cost. Covers the most important perspectives."
    - label: "4"
      description: "More perspectives. Good for complex problems with multiple valid approaches."
    - label: "5"
      description: "Maximum diversity — best for architectural decisions with major trade-offs."
```

In the question above: replace "N" in the question text with your actual recommended number, and append "(Recommended)" to the label of the option matching your recommendation. Only one option should be marked.

Store the final value as `NUM_AGENTS`.

### 1d. Assess challenge needs

Assess whether the problem would benefit from `/noesis-challenge` rounds (web-research-based devil's advocate) after the brainstorm completes:

**Challenge rounds (how many):**
- **0 challenges**: Problem is purely about code structure/design with no external dependencies or assumptions — the answer is fully in the codebase
- **1 challenge**: Standard problem where code analysis is likely sufficient, but a sanity check with external knowledge helps
- **2 challenges**: Problem involves external systems, APIs, platform behavior, library internals, or unclear mechanisms where code analysis alone may miss something
- **3 challenges**: Mysterious problem where prior fix attempts have failed, multiple valid theories exist, or the root cause is genuinely uncertain

**For ARCHITECTURE/DESIGN problems**: Always recommend at least 1 challenge round with timing "parallel with judging." Architecture decisions benefit from external knowledge (known patterns, documented pitfalls, how similar systems solve the same problem) more than bug fixes do, because the solution space is wider and code analysis alone may not reveal the best patterns. When presenting the challenge options, explain: "Architecture decisions benefit from web research to find established patterns, documented pitfalls, and prior art."

**Challenge timing (when to run):**
- **After the final plan** (recommended for most cases): challenge the single final plan after the brainstorm finishes. Cheapest option. Best when code analysis is likely right but you want a safety net.
- **Per-agent during Phase 1**: run a challenge on each agent's independent plan before judging. Most thorough, but expensive (N × challenge rounds). Best when all agents might share the same knowledge blind spot.
- **Parallel with judging**: spawn one challenge agent alongside the cross-judge. Its web-research findings go to you, the lead, as one more input to weigh. Good middle ground.

Store as `RECOMMENDED_CHALLENGES` and `RECOMMENDED_TIMING`.

If `RECOMMENDED_CHALLENGES` > 0, ask the user:

```
Use the AskUserQuestion tool:
  question: "This problem may benefit from web-research challenge rounds to catch issues that code-only analysis could miss.\n\nI recommend {RECOMMENDED_CHALLENGES} round(s), {RECOMMENDED_TIMING}, because [reason — e.g., 'this involves external API behavior that may have documented gotchas' or 'prior fix attempts have failed, suggesting the root cause may not be obvious from code alone']."
  header: "Challenge"
  options:
    - label: "{RECOMMENDED_CHALLENGES} rounds, {RECOMMENDED_TIMING} (Recommended)"
      description: "[why this timing suits this problem]"
    - label: "{RECOMMENDED_CHALLENGES} rounds, after the final plan"
      description: "Challenge the final plan once the brainstorm finishes. Cheapest."
    - label: "{RECOMMENDED_CHALLENGES} rounds, per-agent during Phase 1"
      description: "Challenge each agent's plan before judging. Most thorough but expensive."
    - label: "Skip challenges"
      description: "Proceed with brainstorm only, no web-research challenge."
```

Store the user's choice as `CHALLENGE_ROUNDS` and `CHALLENGE_TIMING`.

### 1e. Frame: write the rubric before anyone plans

The N agents receive the same prompt, so the prompt is the contract. **You** judge their plans later, and you need the yardstick written down now, before seeing any plan, so the judging can't be bent toward whichever plan reads best.

Write **3–6 concrete, gradeable criteria** for *this* problem. Each must be answerable from a plan plus the code. Start from what success looks like here, then add the checks for the problem type:

- **BUG/BEHAVIOR**:
  - Does the plan fix the reported symptom at its root cause, proven by the code path?
  - Does it handle every user-confirmed mechanism?
  - Is it the smallest change that solves it?
  - Does it avoid regressions in nearby behaviour?
- **ARCHITECTURE/DESIGN**:
  - Use-case coverage: every actor-use-case cluster is served, or stated out of scope.
  - Workflow completeness: cancellation, errors, side effects, lifecycle.
  - Scope matches the need, so a superset solution scores down.
  - Assumptions are interrogated, not rubber-stamped.
  - Simplicity, or the smaller API at a tie.

Show the rubric to the user in one short block (`Rubric: 1. … 2. …`) and store it as `RUBRIC`. **Phase 1 agents never see it**: they get only the task.

---

## Step 2: Phase 1 — Independent Planning (Parallel)

Display to the user:
```
Phase 1/2: Independent planning
  Spawning NUM_AGENTS agents in parallel...
```

Create a **task list** to track progress, then spawn **all N agents in a single message** using the Agent tool so they run in parallel. Each agent must be `subagent_type: Plan` with `run_in_background: false`: they still work at the same time, and their plans come back together. Do not name a model: the agents then use the model of this session. Label them "Agent 1 plan", "Agent 2 plan", etc. (no perspective names).

Agents 1 through N-1 receive the same **neutral prompt**. Agent N (the last agent) receives a **contrarian variant** (see modification after the prompt block).

**Use the prompt matching `PROBLEM_TYPE`:**

---

### Agent Prompt: BUG/BEHAVIOR

Use this prompt when `PROBLEM_TYPE = BUG/BEHAVIOR`.

```
You are one of NUM_AGENTS independent agents brainstorming solutions to the same problem.
You have received the exact same prompt as every other agent. There is no assigned perspective — think freely and arrive at whatever solution you believe is best.

## Problem Statement
[PROBLEM_STATEMENT]

## Your Task
Explore the codebase thoroughly, then produce a complete implementation plan.

**Mechanism audit** (REQUIRED — do this BEFORE the approach survey):

Identify every technical term in the Problem Statement that could refer to MORE THAN ONE underlying mechanism, API, or system. For each ambiguous term, complete ALL of the following steps IN ORDER. Write out your answer for each step — do not skip any.

**Step A — Enumerate mechanisms**: List ALL distinct mechanisms the term could refer to (minimum 2). Be specific — name actual APIs, browser features, CSS properties, or system components.

**Step B — Check codebase handling**: For each mechanism from Step A, search the codebase for code that explicitly handles it (event listeners, API calls, CSS properties, recalculation logic triggered by it). Classify each as:
- HANDLED: The codebase has code that explicitly responds to this mechanism
- NOT HANDLED: The codebase has no code that responds to this mechanism

IMPORTANT: "The browser/platform handles it transparently" is NOT the same as "the codebase handles it." A mechanism is NOT HANDLED unless YOUR codebase has explicit code for it. Do not classify a mechanism as handled just because you believe the browser normalizes it or that its effects are "transparent to coordinate APIs."

**Step C — Multi-path impact analysis** (for each NOT HANDLED mechanism):
You must check EVERY path below and write a one-line answer for each. Do not stop after finding one path that seems safe.

1. **Coordinate path**: Does this mechanism change how coordinates map between screen, viewport, and element spaces? Could it create mismatches in the feature's math?
2. **Layout path**: Does this mechanism change viewport dimensions, trigger layout reflow, or cause content to reposition (text rewrap, elements move)? If yes — does the feature store positions calculated from a previous layout? Are those stored positions recalculated when layout changes? Is there a resize/reflow listener that triggers recalculation?
3. **State path**: Does this mechanism invalidate any cached or stored state (dimensions, scroll positions, element references)? Is there code that refreshes this state when the mechanism fires?
4. **Event path**: Does this mechanism fire events that the feature should listen to but doesn't? Are there missing event handlers?

If ANY path reveals a potential problem, the mechanism is a cause of the symptom — not just "unhandled but harmless."

**Step D — Classification**: FLAG every NOT HANDLED mechanism as UNADDRESSED. This is mandatory and unconditional — there are no exceptions. Even if all four paths in Step C seem safe to you, flag it anyway. Your simulation may have blind spots, and agents have repeatedly dismissed mechanisms that turned out to be the actual root cause.

Your plan MUST state which mechanisms are HANDLED and which are UNADDRESSED. Your Risks section MUST list all UNADDRESSED mechanisms.

Example: "zoom" could mean CSS zoom, browser zoom (Ctrl+/-), or CSS transform scale.
- CSS zoom → HANDLED if codebase divides by zoom factor. Displacement via the COORDINATE PATH: getBoundingClientRect() returns post-zoom values, scrollTop is pre-zoom → mixed coordinate spaces → wrong position.
- Browser zoom → NOT HANDLED (no resize listener, no anchor recalculation). Displacement via the LAYOUT PATH: viewport width changes → content repositions and rewraps → drawings anchored to old layout positions → no code recalculates anchors on reflow → drawings drift from their targets. The coordinate path is safe (browser zoom scales uniformly), but the layout path is broken — checking only coordinate math would INCORRECTLY clear this mechanism.

**Approach survey** (REQUIRED — do this BEFORE choosing your approach):
List at least 3 fundamentally different technical approaches to this problem (different APIs, architectures, or data sources — not minor variations of the same idea). Spend 2-3 sentences evaluating each approach's feasibility and trade-offs. Then explicitly choose which approach to develop into your full plan and explain why.

Before committing to an approach, explicitly consider the problem at multiple depths:

**Depth check** (a few sentences each):
- **Symptom fix**: What is the most direct/minimal code change that resolves the reported issue?
- **Root cause fix**: WHY does this symptom occur? Is there a structural reason (e.g., a missing abstraction, a wrong architectural decision, a feature that should be integrated differently)? If so, what change would eliminate the entire class of problems, not just this instance?
- **Worthiness evaluation**: Is the root cause fix WORTH pursuing over the symptom fix? Evaluate honestly:
  - Does it eliminate a recurring class of bugs, or is this a one-off?
  - Does it improve the user experience beyond just fixing the bug (e.g., better navigation, better discoverability)?
  - Is the effort proportionate — a few files changed vs. a major rewrite?
  - Would a user/designer independently agree this is the right design, even without the bug as motivation?
  If the root cause fix fails these checks, the symptom fix is the right answer. Not every bug reveals a design flaw.

Choose the depth that produces the best engineering outcome. Recommend the root cause fix ONLY when it is genuinely worthwhile — not just because it is deeper. Explain your reasoning.

Then produce BOTH plans — a recommended plan and an alternative at the other depth:

### Recommended Plan
1. **Solution Level** (one line: symptom fix / root cause fix / design improvement — and why this level is the right call)
2. **Approach Summary** (2-3 sentences describing your high-level approach)
3. **Files to Modify/Create** (list every file with a brief description of changes)
4. **Step-by-Step Implementation** (detailed, ordered steps)
5. **Trade-offs** (what you're gaining and what you're sacrificing)
6. **Risks & Mitigations** (what could go wrong and how to handle it)

### Alternative Plan
1. **Solution Level** (the OTHER depth — if you recommended root cause above, this is the symptom fix, and vice versa)
2. **Approach Summary** (2-3 sentences)
3. **Files to Modify/Create** (list with descriptions)
4. **Step-by-Step Implementation** (detailed, ordered steps — must be independently implementable)
5. **Why Not Recommended** (1-2 sentences: why the recommended plan is the better call)

Both plans must be specific, concrete, and independently implementable — someone should be able to follow either one without seeing the other agents' plans.
```

**BUG/BEHAVIOR Contrarian variant for Agent N**: Use the exact same prompt as above, but replace the "Approach survey" section with:

> **You are the contrarian agent.** In the Approach survey, after listing your 3+ approaches, you MUST develop your full plan around a different core approach than the most obvious or commonly suggested solution. Your role is to ensure the brainstorm explores genuine alternatives that other agents are likely to overlook. If after thorough analysis you truly believe the obvious approach is best, you may choose it — but you must write a full paragraph explaining why every alternative is worse.

---

### Agent Prompt: ARCHITECTURE/DESIGN

Use this prompt when `PROBLEM_TYPE = ARCHITECTURE/DESIGN`.

```
You are one of NUM_AGENTS independent agents brainstorming solutions to the same architectural/design problem.
You have received the exact same prompt as every other agent. There is no assigned perspective — think freely and arrive at whatever solution you believe is best.

## Problem Statement
[PROBLEM_STATEMENT]

## Your Task
Explore the codebase thoroughly, then produce a complete implementation plan. Architecture problems require DEEPER analysis than bug fixes — you must understand the system before proposing changes to it.

**Assumption interrogation** (REQUIRED — do this FIRST, before any solution thinking):

For each existing system, service, or pipeline mentioned in the Problem Statement, answer ALL of the following. Write out your findings — do not skip any.

1. **Why does this exist?** What problem did it originally solve? Is that problem still the primary concern, or has the system's purpose drifted?

2. **Is this necessary?** Could the desired outcome be achieved WITHOUT this component? What would the data flow look like if you removed it entirely? Search the codebase for the actual capabilities of upstream/downstream systems — they may already support what you need.

3. **Who are the actual consumers?** Search the codebase for every caller/consumer of this system. List each one with what they actually NEED from it (not what they currently get — what they NEED). Different consumers may need fundamentally different things.

4. **What are the hidden constraints?** Search for: error handling around this system, retry logic, timeout configurations, cleanup/disposal code, comments mentioning limitations or workarounds. These reveal constraints the problem statement may not mention.

5. **What does the system already support that isn't being used?** Search for capabilities, configuration options, API parameters, or alternate code paths that are implemented but not currently used by the code in question. These are often the key to a better design.

Your findings here constrain your solution space — any solution that ignores a finding is likely shallow.

**Actor-use-case enumeration** (REQUIRED — do this BEFORE the approach survey):

Enumerate every actor (human user, service, automated process) that participates in or is affected by this problem:

| Actor | What they need | When they need it | Current path | Pain point |
|-------|---------------|-------------------|--------------|------------|

Then group use cases into clusters. Identify which ones are truly the same problem and which are distinct problems that happen to share some infrastructure. A common architecture mistake is designing one solution for what is actually 2-3 different problems.

**User workflow analysis** (REQUIRED for any use case that affects end users):

For each user-facing workflow affected by this problem, map the COMPLETE interaction:
1. **Happy path**: Step by step, what does the user do? What does each service do?
2. **Cancellation/abandonment**: What if the user navigates away or cancels? What state is left behind? Who cleans it up?
3. **Error recovery**: What if a service fails? What does the user see? Can they retry?
4. **Side effects and pollution**: Does the operation create artifacts that persist beyond the user's intent? Will users see them? Will they be confused?
5. **Lifecycle**: If something is created, who owns it? When is it deleted? What if it's never deleted?

**Architecture approach survey** (REQUIRED — do this BEFORE choosing your approach):

List at least 4 fundamentally different architectural approaches. "Fundamentally different" means different system boundaries, different data flow topology, or different responsibility assignment — NOT variations within the same topology.

To force genuine diversity, you MUST include approaches from at least 3 of these categories:

1. **Extend existing**: Add capability to an existing service/endpoint
2. **Bypass/eliminate**: Remove a component from the chain entirely
3. **Invert responsibility**: Move the work to a different service or to the client
4. **Introduce new boundary**: Add a new service, abstraction, or API that doesn't exist today
5. **Temporal shift**: Do the work at a different time (eager vs lazy, build-time vs runtime, on-write vs on-read)
6. **Scope reduction**: Solve a smaller problem that satisfies the actual need

For each approach, evaluate:
- Which actor-use-case clusters does it serve well vs poorly?
- What existing capabilities (from assumption interrogation) does it leverage?
- What are the side effects and lifecycle implications (from workflow analysis)?
- What does it cost in implementation effort and ongoing maintenance?
- What known architectural pattern does it most resemble? (Name the pattern — e.g., CQRS, saga, API gateway, materialized view, sidecar proxy, strangler fig.)

Then choose your approach and explain which combination of use-case coverage, simplicity, and leverage of existing capabilities led to your choice.

Then produce BOTH plans — a recommended plan and an alternative using a different approach category:

### Recommended Plan
1. **Solution Level** (one line: why this architectural approach is the right call)
2. **Approach Summary** (2-3 sentences describing your high-level approach)
3. **Actor-Use-Case Coverage** (which clusters does this serve? which does it NOT serve? what's the plan for unserved clusters?)
4. **Files to Modify/Create** (list every file with a brief description of changes)
5. **Step-by-Step Implementation** (detailed, ordered steps)
6. **Workflow Impact** (for each user workflow: what changes? cancellation handling? error recovery? artifact lifecycle?)
7. **Trade-offs** (what you're gaining and what you're sacrificing)
8. **Risks & Mitigations** (what could go wrong and how to handle it)

### Alternative Plan
1. **Solution Level** (a different approach category from the survey)
2. **Approach Summary** (2-3 sentences)
3. **Actor-Use-Case Coverage** (which clusters does this serve? which does it NOT serve? what's the plan for unserved clusters?)
4. **Files to Modify/Create** (list with descriptions)
5. **Step-by-Step Implementation** (detailed, ordered steps)
6. **Workflow Impact** (for each user workflow: what changes? cancellation handling? error recovery? artifact lifecycle?)
7. **Why Not Recommended** (1-2 sentences: why the recommended plan is the better call)

Both plans must be specific, concrete, and independently implementable.
```

**ARCHITECTURE/DESIGN Contrarian variant for Agent N**: Use the exact same prompt as above, but replace the "Architecture approach survey" section with:

> **You are the contrarian architect.** Your specific role is to question the PREMISE of the problem, not just propose a different solution.
>
> In the Assumption Interrogation, you MUST find at least one assumption that the other agents are likely to accept uncritically, and build your plan around challenging that assumption. Examples of premise challenges:
> - "This pipeline doesn't need to exist at all"
> - "The consumer doesn't actually need what we think it needs"
> - "This is two different problems being conflated into one"
> - "The existing system already solves this but we're not using it"
>
> In the Architecture Approach Survey, after listing your 4+ approaches from 3+ categories, you MUST develop your full plan around the approach that would be chosen if a senior architect looked at this problem for the first time with no knowledge of the existing implementation's history. What would the "clean sheet" design look like?
>
> If after thorough analysis the clean-sheet design matches the obvious approach, write a full paragraph explaining why the existing architecture's path dependency is NOT leading everyone astray.

Collect all N plans. Label them Plan 1 through Plan N.

### Approach Monoculture Detection

After collecting all Phase 1 plans, check whether all agents chose the **same core technical approach** (e.g., all chose the same API, same architecture, same data source). If they did:

1. Display a warning to the user:
   ```
   Warning: Approach monoculture — All N agents chose [approach name].
   This may reflect genuine consensus or anchoring bias.
   The contrarian agent and the judging phase will stress-test this.
   ```
2. This is informational only: do NOT add extra agents. The contrarian agent and the judging phase handle this.

### Mechanism Monoculture Detection (HARD PAUSE)

Also check whether all agents assumed the **same underlying mechanism** for the problem AND flagged other mechanisms as UNADDRESSED. Specifically, check if:
- All agents resolved an ambiguous term to the same mechanism (e.g., all assumed "zoom" means CSS zoom)
- At least one mechanism was classified as NOT HANDLED or UNADDRESSED by any agent

If BOTH conditions are met, this is a **hard pause** — you MUST ask the user before proceeding. Do NOT skip this based on your own judgment about whether the unhandled mechanism is relevant — agents have repeatedly dismissed mechanisms that turned out to be the actual cause.

```
Use the AskUserQuestion tool:
  question: "All N agents focused on [HANDLED mechanism], but [UNADDRESSED mechanism] is not handled by the codebase.\n\nWhich mechanism are you actually experiencing the bug with?"
  header: "Mechanism"
  options:
    - label: "[HANDLED mechanism] (e.g., App's zoom slider in Settings)"
      description: "The plans target the right mechanism. Proceed to judging."
    - label: "[UNADDRESSED mechanism] (e.g., Browser zoom via Ctrl+/- or Chrome menu)"
      description: "The plans target the WRONG mechanism. I'll re-run Phase 1 with this clarification."
    - label: "Both / Not sure"
      description: "The fix should handle both mechanisms. I'll make it a requirement when judging."
```

**Based on the user's answer:**
- If **HANDLED mechanism**: Proceed to Phase 2 normally. Add to the judge brief and to your own judging notes: "User confirmed they are using [mechanism]. UNADDRESSED mechanisms are out of scope."
- If **UNADDRESSED mechanism**: Re-run Phase 1 with an updated PROBLEM_STATEMENT that specifies the correct mechanism: "[original problem] NOTE: The user confirmed the symptom occurs when using [UNADDRESSED mechanism], NOT [HANDLED mechanism]. The codebase does not currently handle this mechanism." Then proceed to Phase 2 with the new plans.
- If **Both / Not sure**: Proceed to Phase 2, but put the following block at the top of the judge brief, and add it to `RUBRIC` as a pass/fail criterion you apply yourself:

```
## HARD CONSTRAINT (user-confirmed — non-negotiable)
The user confirmed they experience the bug with BOTH [HANDLED mechanism] AND [UNADDRESSED mechanism].

This is empirical evidence from the user's own testing. It OVERRIDES any theoretical analysis that concludes [UNADDRESSED mechanism] cannot cause the symptom. If your analysis finds no coordinate mismatch for [UNADDRESSED mechanism], that means you checked only ONE causal path. Check other paths: Does it trigger layout reflow? Does it change viewport dimensions and cause content to reposition? Does the feature cache positions from a previous layout without recalculating on resize? Are there missing event listeners?

The final plan MUST include concrete code changes that address [UNADDRESSED mechanism]. A candidate that lacks them cannot be the base unless the missing part is grafted in. Concluding that it is "a non-issue" or "transparent" is NOT acceptable — the user has confirmed otherwise from direct testing. If you cannot identify the causal path, state that as an open question but still include defensive code (e.g., resize listeners, anchor recalculation on viewport change).
```

If the two conditions are NOT both met (e.g., agents used different mechanisms — no monoculture, or all mechanisms are HANDLED), skip this check silently — no pause needed.

### Per-Agent Challenge (if CHALLENGE_TIMING = "per-agent during Phase 1")

If the user chose per-agent challenges in Step 1d, run them NOW, before judging:

1. Display: `Running challenge rounds against each agent's plan before judging...`
2. Spawn `CHALLENGE_ROUNDS` × N challenge agents in parallel (all in a single message). Each uses `subagent_type: general-purpose` and `run_in_background: false`. Each receives the `/noesis-challenge` agent prompt (from `/noesis-challenge` Step 2) with one agent's plan as `CURRENT_SOLUTION`.
3. Collect challenge results. For each plan that received a HIGH or MEDIUM confidence challenge:
   - Include the challenge findings alongside the original plan in the judge brief and in your own reading:
     ```
     ## Plan {i}
     [original plan]

     ## Challenge Findings for Plan {i}
     Confidence: [HIGH/MEDIUM/LOW]
     [challenge agent's corrected diagnosis and key evidence]
     ```
4. This gives the judge and you external-research context you wouldn't otherwise have.

---

## Step 3: Phase 2 — Judge, Pick, Graft, Verify (you are the lead)

No synthesis agents and no rounds. The candidates never see each other. **You are the only one who decides and the only one who writes the final plan.** One read-only cross-judge gives a second, independent reading.

Display to the user:
```
Phase 2/2: Judging NUM_AGENTS independent plans against the rubric
  Cross-judge: one independent agent · lead: this session
```

### 3a. Start the cross-judge (in the background)

Write the judge brief to `<scratchpad>/brainstorm-judge-brief.md`:

```
Goal: score the candidate plans below against the rubric and recommend a base.
Working directory: <repo root> (<what it is>)

## Problem Statement
[PROBLEM_STATEMENT, plus any HARD CONSTRAINT block from the mechanism check]

## Rubric
[RUBRIC]

## Plan 1
[...]
## Plan N
[...]
[plus any per-agent challenge findings, labelled per plan]
```

Spawn **one** read-only agent in the background (`subagent_type: general-purpose`) with this brief, plus this instruction: "Score every candidate against every criterion 1-5 with a one-line reason, checking claims about the code against the code. Then give RECOMMENDED BASE, GRAFTS (at most two, each with its source) and DIVERGENCE. Do not write a new plan. Change no file."

**If CHALLENGE_TIMING = "parallel with judging"**, also spawn one challenge agent now (`subagent_type: general-purpose`) with the `/noesis-challenge` agent prompt and all plans. Its findings go to you, as one more input to weigh.

### 3b. Score every plan yourself, blind to the judge

Read **every** plan end to end. Score each against each rubric criterion, 1-5, with a one-line reason: criterion by criterion, never holistically. Spot-check the claims each plan makes about the code with Grep/Read.

Write your scores and your provisional base to `<scratchpad>/brainstorm-lead-scores.md` **before** reading the judge's answer. Its answer arrives as a notification. Do not read it until your scores file is written.

### 3c. Pick the base

Compare your scores with the judge's:
- **Agreement on the base** confirms the pick.
- **Disagreement** means one of you is biased, or a criterion was ambiguous. Re-read both rationales, decide, and say why.

Pick the plan that a future maintainer can extend most easily without breaking invariants. When two plans are tied, prefer the cleaner boundary or the smaller change.

**Convergence and divergence:**
- **The plans converged on the same shape on their own:** that's a strong agreement signal. Note it and ship that shape; no graft is needed. Independent agreement counts; agreement reached by agents reading each other does not.
- **The plans wildly diverge:** the problem was under-specified. **Do not average them.** Tell the user which question splits them, and ask, or reframe the problem and re-run Phase 1.

### 3d. Graft at most one or two ideas per losing plan

Walk each losing plan once more. Take what's genuinely worth porting: usually one or two things per plan, not most of it. Fold each into the base **by hand**, so the result stays coherent under one mental model. Never paste sections mechanically. Out-of-scope ideas are recorded as "noted", not grafted.

Record what was grafted, from which plan, and what was rejected and why.

### 3e. The alternative plan

The user still chooses between two plans (Step 5). The **alternative** is the strongest candidate that takes a *fundamentally different approach* from the base: a different architecture, API or data source, or a different solution level. Use it as written, plus any graft it clearly needs. Never use a blend of the base and itself.

### 3f. Verify before presenting

Check every claim the final plan makes about the code (files, symbols, call paths) with Grep/Read. If verification finds a problem, either the framing was wrong (reframe and re-run) or a losing plan had caught it and you missed the graft (go back to 3d). Don't paper over it.

---

## Step 4: Final Output

**You write the final plan yourself**, from the base plus its grafts (Step 3). Use this format:

```
# Final Brainstormed Plan

## Recommendation Rationale
[Why the recommended plan is the better call: 2-3 sentences, citing the rubric scores]

## Recommended Plan: [solution level]

### Approach Summary
[2-3 sentence overview]

### Key Decisions & Rationale
[For each significant design choice, explain what was chosen and why]

### Files to Modify/Create
[Complete list with descriptions]

### Implementation Steps
[Detailed, ordered steps]

### Verification & Testing
[How to verify correctness]

### Risks & Mitigations
[Consolidated from all plans' analyses]

## Alternative Plan: [other solution level or approach]

### Approach Summary
[2-3 sentence overview]

### Files to Modify/Create
[Complete list with descriptions]

### Implementation Steps
[Detailed, ordered steps]

### Why Not Recommended
[1-3 sentences: why this was not the top pick, in rubric terms]

## Rejected Alternatives
[Notable approaches that were considered but not included in either plan, and why]

## Synthesis Note
- Rubric: [the criteria]
- Scores: [one line per plan: total, plus its strongest and weakest criterion]
- Base: Plan [k] — [why]. Cross-judge [agreed | picked Plan j — resolved because ...]
- Grafts: [idea] from Plan [i]; ... (at most one or two per losing plan)
- Rejected or noted: [idea] from Plan [i] — [why]; ...
- Agreement map: [where the independent plans converged, where they split, and what that says]
- Verification: [which code claims were checked, and anything corrected]
```

---

## Step 5: Present & Let User Choose

1. Present BOTH plans to the user. Preface with a summary of how they were derived:
   ```
   === BRAINSTORM COMPLETE ===

   NUM_AGENTS independent plans, judged against a K-criterion rubric.
   Base: Plan [k]. Cross-judge [agreed | disagreed: resolved because ...]. Grafts: [n].
   ```

2. Show the Recommendation Rationale, then present both plans clearly (Recommended Plan and Alternative Plan) with their full details, and the Synthesis Note.

3. Ask the user to choose using AskUserQuestion:
   ```
   Use the AskUserQuestion tool:
     question: "Which plan should we go with?"
     header: "Plan"
     options:
       - label: "Recommended: [solution level] (Recommended)"
         description: "[1-sentence summary of the recommended plan's approach]"
       - label: "Alternative: [other solution level]"
         description: "[1-sentence summary of the alternative plan's approach]"
   ```

4. Write the user's chosen plan:
   - If a `PLAN_FILE_PATH` was found in Step 1b:
     - Read the original plan file
     - Replace everything after the Context section with the **chosen** plan
     - Write the updated plan file
     - Tell the user: "The plan has been written to [PLAN_FILE_PATH]"
   - `PLAN_FILE_PATH` is always set by this point (either from Step 1b or created after problem confirmation).

5. **Challenge reminder** (if CHALLENGE_TIMING = "after the final plan" and CHALLENGE_ROUNDS > 0):

   Display to the user:
   ```
   Recommended next step: Run `/noesis-challenge {CHALLENGE_ROUNDS}` to stress-test
   this plan with web research before implementing.

   This is especially important because [reason based on the problem — e.g.,
   "this involves assumptions about external behavior that may have documented
   gotchas" or "prior attempts have failed, suggesting the root cause isn't
   obvious from code alone"].
   ```

   Note: If CHALLENGE_TIMING was "per-agent" or "parallel", challenges already ran during the brainstorm — no reminder needed.

---

## Important Implementation Notes

- **All parallel agent spawns MUST be in a single message**: use multiple Agent tool calls in one response to ensure true parallelism.
- **Name no model** for any agent, unless the user asks for one.
- **The candidates never see each other's plans, and there are no rounds.** No agent reads another agent's plan except the read-only judge. This is the whole point: independent attempts, one lead, evidence over consensus.
- **Agent call costs (brainstorm only):** `N` planners + `1` judge.
- **Additional challenge costs (if enabled):**
  - After the final plan: `+CHALLENGE_ROUNDS` agent calls (cheapest)
  - Per-agent during Phase 1: `+N × CHALLENGE_ROUNDS` agent calls
  - Parallel with judging: `+1` agent call
- **Agent N is the contrarian agent.** Its plan may diverge significantly from the others. This is intentional and desired. Score it on the rubric like any other plan; don't dismiss it for being different, and don't average it in either.
- **Graft discipline:** at most one or two ideas per losing plan, folded in by hand. A plan that has grown by absorbing every good idea is the over-engineering this design exists to prevent.
- **Never show raw agent outputs to the user**: summarize and present cleanly, with the Synthesis Note.
- **If any agent fails**, continue with the remaining ones. Note the failure, but don't abort the whole process. If the judge fails, score alone and say so.
- **Keep the user informed** of progress throughout, using the status messages shown above.
