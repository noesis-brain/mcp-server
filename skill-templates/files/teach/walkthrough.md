# Mode: walkthrough

The reader points at one dense scope — a single section, or a single diagram — and understands
almost nothing in it. They should not have to list their questions. You explain the whole scope
from the basics: every term, every step, and why each step leads to the next.

This is the mode for "I can hardly understand anything here. Explain the whole thing from very
basic." It differs from `terms` (which explains at most 10 terms and no steps) and from `diagrams`
(which draws the picture but assumes the reader can read it).

## Steps

1. **Bound the scope to one section or one diagram.** Exhaustive inside it. If the target is
   larger, such as a whole note, name its sections and do the first, then offer the next. Never
   walk a whole document in one run: the output must stay finite.
2. **Orient the reader**, in two or three plain sentences: what this scope is, and what it is for.
   Why before what. No term you have not explained yet.
3. **Explain every term that blocks understanding, in prerequisite order.** This is the one mode
   with no cap: the reader understands nothing, so explain each term in the scope, not the top ten.
   - Order the terms so that no explanation uses a later one. If term B is needed to explain term
     A, explain B first.
   - Each term, in three parts: **what it is**, in one plain sentence; **where it is**, with the
     real file, class, method and 2 to 5 real lines searched now (or "not in the code; from the
     target only"); **what it means here**, in one sentence.
   - A word used in a special sense is a term, even when the reader knows the plain word. Skip only
     words every developer knows in their ordinary sense.
4. **Walk every step.** Take each box and each arrow of the diagram, or each sentence of the
   section, in the order they come. For each step give two things:
   - **what happens**, in plain words, naming the real code;
   - **why it leads to the next step** — the link between this step and the one after it. This is
     the part the reader cannot infer alone, so never skip it. If a step only works because an
     earlier check passed or failed, say so.
   When the scope describes a failure or an attack, walk that path too and mark it.
5. **Restate the whole scope** in a few plain sentences, now that the parts are known, under
   "So the whole thing says".

## Rules

- **Stay inside the chosen scope.** Explain what the section or diagram contains, and the
  background a step needs. Do not teach the rest of the note.
- **Fill a missing fact with proof, never a guess.** When a step needs a fact the target does not
  give, search the code and show the file, the class and method, and the real lines. If you cannot
  find it, say "not in the code; from the target only". Do not invent the link between two steps.
- **Every term before it is used, every step linked to the next.** These two are what the mode is
  for. A term left unexplained, or a step with no link to the next, is a failed walkthrough.
- The shared rules still apply: plain sentences, the target's confidence words kept, the result
  itself and not a report.

## Shape

The four blocks above, in order: Orientation, Terms, Step by step, So the whole thing says. The
terms are a numbered list, each term in bold as the target writes it. The steps are a numbered
list in the diagram's own order, each with its "what happens" and "why next".

## Example

A two-step chain `Client -> Login -> permission check -> granted`, where the reader does not know
what "Login" stores or why the check passes.

1. **Login** (the method a caller calls first)
   - What it is: the first call a client makes to the service, which keeps what the caller sent.
   - Where it is: `ManagementService.Login(ClientInfo)` in `ManagementService.cs`, lines 134-143.
   - What it means here: the caller sends who it claims to be, and the service stores that claim.

Step by step:

1. **The client calls Login with its claimed identity.** What happens: the service saves the
   claim. Why next: the saved claim is the only thing the permission check will read, so whatever
   the client put there decides the next step.
2. **The service checks the claim against its allow-list.** What happens: it compares the claimed
   identity with the list of allowed ones. Why next: the claim already contains an allowed value,
   so the check passes and the caller is granted access.

So the whole thing says: the service trusts the identity the caller sent, so a caller that sends
an allowed value passes the check without ever proving who it is.
