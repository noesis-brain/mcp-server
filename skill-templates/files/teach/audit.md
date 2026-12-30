# Mode: audit

Investigate what the AI investigated. Every claim in the target is checked again now, and marked
by its evidence. A clear answer can still be wrong, so the reader needs to see the proof.

## Steps

1. **List every factual claim in the target.** Examples: what the code does, which branch runs,
   what a test showed, a number, "X calls Y", "this is safe". List advice and plans separately,
   as "advice, not facts".
2. **Check each claim again now**, with read-only tools only:
   - search the code and read the lines;
   - open each file the target cites. Never trust the target's citation without opening it;
   - re-run a read-only command when the target quotes its output.
3. **Mark each claim:**
   - **Proven**: show the evidence. Give the file, the class and method, and 3 to 10 real lines
     with their real line numbers. Or give the command and its output.
   - **Inferred**: there is no direct evidence. Say what would prove it.
   - **Contradicted**: the evidence says otherwise. Show the evidence.
   - **Not checkable here**: it needs a running system, a person, or access that you do not
     have. Say what is needed.
4. **Write "Check these 3 yourself"**: the three claims that matter most for the conclusion. For
   each, say where to look (the file and the symbol, or a command) and what the reader should
   see. Put first the check that takes less than a minute.

## Shape

1. One line: how many claims are proven, inferred, contradicted and not checkable.
2. A table with the columns Claim, Status and Evidence. An evidence cell is a pointer that the
   reader can open (`File.cs`, `Class.Method`), never a paragraph.
3. The evidence snippets, under the table, in the same order.
4. "Check these 3 yourself".

## Rules

- Do not fix the code. Do not change the target's advice.
- Never soften a contradicted claim.
- If every claim is proven, say so plainly. That is a useful result too.
