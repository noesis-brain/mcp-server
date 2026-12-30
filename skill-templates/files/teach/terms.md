# Mode: terms

The reader learns every term before they read the answer again.

## Steps

1. **Pick the terms that block understanding.** Think of a reader who knows the subject a little
   and may read English as a second language. Skip words that everybody in this field knows (for a
   developer: email, commit, folder). Pick at most 10, in this order:
   - ordinary words used in a special sense. Examples: "ticket" used as a verb, "regenerate",
     "staged", "the writer". These cause the most confusion, because the reader thinks they know
     the word;
   - code names the conclusion depends on: classes, methods, files, settings, flags, error codes;
   - product and domain terms, tool names and abbreviations.

   If more than 10 terms qualify, end the list with one line that names the others.
2. **Explain each term in three parts, in four lines or fewer:**
   - **What it is**, in general words, in one plain sentence.
   - **Where it is here.** For a code term, search the code now and show 2 to 5 real lines with
     their real line numbers. Head the snippet with the file and the class and method. If you
     cannot find it, write "not found in the code; the meaning comes from the answer only".
   - **What it means in this answer**, in one sentence.
3. **Never explain a term with another unexplained term.** If an explanation needs a new term,
   add that term to the list, before the term that uses it.
4. **Re-state the key sentence of the target** with the terms now known, in one to three plain
   sentences.

## Shape

A numbered list. Each item starts with the term in bold, as it is written in the target. Then the
three parts. The re-stated key sentence comes last, under "So the answer says".

## Example

1. **regenerate `Resources.Designer.cs`**
   - `Resources.Designer.cs` is a C# file that Visual Studio writes from `Resources.resx`.
     People normally never type in it.
   - "Regenerate" means: open `Resources.resx` in Visual Studio and save it, so that Visual
     Studio writes the file again.
   - In this answer: two entries were typed into the file by hand, and Visual Studio should
     rewrite them.
2. **ticket** (used as a verb)
   - It means: create a ticket in the list of open work.
   - In this answer: create a ticket for the part of the problem that this change does not fix.
