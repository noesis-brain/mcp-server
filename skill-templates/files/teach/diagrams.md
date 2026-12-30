# Mode: diagrams

The relations in the target, seen at once. A picture shows who connects to whom, and in what
order. Text makes the reader build that picture in their head.

## Steps

1. **Find the ideas that have relations**, and pick the diagram type for each:

   | The target says | Diagram type |
   |---|---|
   | who calls whom, in what order | sequence: one vertical line per actor, numbered arrows |
   | which parts connect | component: boxes and labelled arrows |
   | what states something passes through | state: states and the events between them |
   | steps with decisions | workflow: boxes, with both branches of each decision labelled |
   | how two versions or options differ | comparison: side by side |
   | what contains what | tree |

   Draw at most three diagrams. An idea with fewer than three parts gets a sentence, not a
   diagram.
2. **Build the most important picture one part at a time.** If it is a flow with three or more
   parts, draw a short series of two or three diagrams. Each one redraws the one before and adds
   one part. The last one is complete. Draw every other picture once, complete, so that the
   answer stays short.
3. **Write a reading guide under each diagram**, in three sentences: where to start, what the
   arrows mean, and the one thing to notice.

## Drawing rules

- Use a fenced text block.
- Draw boxes and lines with box-drawing characters: `┌ ─ ┐ │ └ ┘ ├ ┤ ┬ ┴ ┼`.
- Use only ASCII arrows: `->`, `<-`, `v`, `^`. Never a Unicode arrow. Never a bare `>` or `<`.
- Keep every line at 80 characters or fewer.
- Label every arrow with what moves along it: a call, a message, a file, a value.
- When the target describes a failure, draw the failure path too, and mark it.
- Put real names in the boxes: the class, the method, the file. Never an abbreviation.
- Every box and arrow must come from the target. A diagram adds no new facts.
