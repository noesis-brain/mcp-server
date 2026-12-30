# One Part of a Video

The skills that write a note from a video follow these rules.

A video can be hours long. A note about all of it is then long too, and it uses much of the user's AI quota. So the user can ask for one part of the video. When the user names no part, the skill asks before it reads a long video.

Each skill names its **limit**. This is the length above which it asks.

## 1. The part that the user names

| The user writes | The part |
|---|---|
| `--range 10:00-25:00`, `--range 1:05:00-1:20:00` | from the first time to the second one |
| `--range 40:00-` | from 40:00 to the end |
| `--range all` | the whole video, without a question |
| "the first 15 minutes", "from minute 10 to 25" | the same range in numbers: 0:00-15:00, 10:00-25:00 |
| "the chapter about the team" | the range of this chapter, from the list of chapters |

- A range without a colon, such as `10-25`, means minutes: 10:00-25:00.
- The tools read a range only as `m:ss` or `h:mm:ss`. They refuse a wrong one and say why. Tell the user the reason and the length of the video, and ask for another range.
- When no chapter fits the user's words, show the list of chapters and ask.

## 2. The question before a long video

Find the length first: each skill says how. Do this **before** you read the words, look at the pictures or write anything.

- **The user named a part, or `all`:** ask nothing, whatever the length is.
- **The video is not longer than the limit:** ask nothing, and take the whole video.
- **The video is longer than the limit, and the user named no part:** ask one question, and wait for the answer. No other option of the skill takes the place of a range.

Ask with the question tool (AskUserQuestion), with the header `Part`:

```text
This video is 1:04:10 long. A note about all of it would be about 4 times as
long as a note about 15 minutes, and use at least 4 times the AI quota.
Which part do you want?
```

The number is the length divided by 15 minutes, for example 1.5, 2 or 4. The options, in this order:

1. `The first 15 minutes (Recommended)`
2. At most two chapters of the video, each with its title and its range. Take chapters that are not longer than the limit: the ones that fit the user's words, or else the two longest. Leave this out when the video has no chapters.
3. `The whole video`

The user can also type a range of their own. After the answer, do not ask again.

### When you cannot ask

- **There is no question tool, but a person reads your replies:** write the same question and its options in your reply, and end your turn.
- **Nobody can answer,** as in a subagent, in a scheduled run or with `claude -p`: take the part from 0:00 to the limit. The first line of your report then says so: "This video is 1:04:10 long, and nobody could choose a part, so the note is only about 0:00-20:00."

## 3. Read only the part

- Give the range to the tools. Read no line and look at no screen outside it, also not to know the context. The title, the description and the list of chapters are context enough.
- Every time in the note is a time of the whole video. So each link and each player starts at the right place.
- A part can start in the middle of a sentence. Never guess the words before it.

## 4. The note says which part it is about

For the whole video, leave this section out.

| Place | Example |
|---|---|
| the title, also in the head of the note | `# How Teams Work (10:00-25:00)` |
| the end of the file name | `how-teams-work-10m00-25m00.md`, `how-teams-work-1h05m00-1h20m00.md`, and to the end of the video `how-teams-work-40m00-end.md` |
| the facts about the video | `Part of the video`: `10:00-25:00 of 1:04:10` |

- So a note about another part never writes over this one. A path that the user gives with `--path` stays as it is.
- The Takeaway speaks only about the part: "In this part, ...". Never write what the video leaves out: you did not read the rest.

## 5. The next part

When the video goes on after the part, the report ends with the command for the next one, which is as long as this one:

```text
/noesis-video-slides-note https://youtu.be/VIDEOID --range 25:00-40:00
```

When less than 5 minutes would be left after it, let it go to the end: `--range 25:00-`. Keep the user's other options, but not `--path`.
