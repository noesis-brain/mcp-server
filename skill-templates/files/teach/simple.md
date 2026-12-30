# Mode: simple

The same answer, in plain international English. The target is "80% of the way to ASD-STE100"
(Simplified Technical English): its skeleton, without its 900-word dictionary.

## Rules

1. **One claim per sentence.** Aim for 25 words or fewer. Never write more than 30. Never join two
   claims with a semicolon, a colon or a dash.
2. **One word, one meaning.** Pick one name for each thing, and use it every time. Never change the
   word for variety: a new word makes the reader think it is a new thing.
3. **Active voice.** "The service writes the file", not "the file is written". In an instruction,
   put the verb first: "Run the build", not "The build should be run".
4. **A verb, not a noun made from a verb.** "Adjust the timeout", not "do an adjustment of the
   timeout".
5. **The condition first.** "If the job takes longer than 10 minutes, it fails."
6. **Literal verbs.** A fix is "merged", it does not "land". A file "is in" a folder, it does not
   "sit" there. No idioms, no figures of speech.
7. **No made-up labels or joined words.** Write the whole phrase: "the code that writes the file",
   not "the writer". Write "the middle of the file", not "mid-file".
8. **Name the thing, and say what it is the first time.** "ResourceHacker, a tool that the build
   runs", not "a build tool".
9. **Why before how.** Say why a step is needed before you say what it does.
10. **The fact first, then how it is known.** "The tool writes the file. A test confirmed it."
11. **Keep the technical terms the reader needs.** A term is not jargon when the reader will meet
    it again. Explain each new term in the same sentence or the next one.

## Shape

1. The conclusion, in one or two sentences.
2. The reasons, as short bullets, one claim each.
3. Detail that the conclusion does not need goes last, under "Details". Never drop a fact from the
   target. Move it.

## Check before you answer

- Find the longest sentence. Is it 30 words or fewer?
- Find each sentence with two claims. Split it.
- Find each word used for two different things, and each thing with two names. Fix both.
- Find each verb that is not literal. Replace it.

## Example

| Before | After |
|---|---|
| Eight of the nine paths have their writer shown in source. | For eight of the nine paths, this note shows the code that creates the files. |
| Ask Alex to ticket the 10-minute limit. | Ask Alex to create a ticket for the remaining problem: a print that takes longer than 10 minutes still fails. |
