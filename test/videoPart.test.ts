/** One part of a long video, and the question before a long one (TCK-2164): what an edit of the texts must not lose. */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
// @ts-expect-error a plain script without types
import { clock, parseRange } from '../skill-templates/files/tools/video-range.mjs';

const ROOT = path.join(__dirname, '..', 'skill-templates');
const read = (name: string) => fs.readFileSync(path.join(ROOT, name), 'utf8');
const RULES = read('files/video-part.md');
const part = (n: number) => RULES.slice(RULES.indexOf(`\n## ${n}. `), RULES.includes(`\n## ${n + 1}. `) ? RULES.indexOf(`\n## ${n + 1}. `) : undefined);
const LIMITS: Record<string, number> = { 'noesis-video-slides-note': 20, 'noesis-video-to-note': 20, 'noesis-english-video-note': 90, 'noesis-video-drama-novel': 20 };
const SKILLS = Object.keys(LIMITS);

describe('the rules for one part of a video', () => {
  it('has a row for each way to name a part, and the tools read each range of the table', () => {
    for (const row of [
      '| `--range 10:00-25:00`, `--range 1:05:00-1:20:00` | from the first time to the second one |', '| `--range 40:00-` | from 40:00 to the end |',
      '| `--range all` | the whole video, without a question |', '| "the first 15 minutes", "from minute 10 to 25" | the same range in numbers: 0:00-15:00, 10:00-25:00 |',
      '| "the chapter about the team" | the range of this chapter, from the list of chapters |',
    ]) expect(part(1)).toContain(row);
    const ranges = [...RULES.matchAll(/--range (\S+?)`/g)].map((m) => m[1]);
    expect(ranges.length).toBeGreaterThanOrEqual(5);
    for (const r of ranges) expect(() => parseRange(r), r).not.toThrow();
    // Minutes without a colon: the tools refuse them, so the skill has to write them out.
    expect(part(1)).toContain('- A range without a colon, such as `10-25`, means minutes: 10:00-25:00.');
    expect(() => parseRange('10-25')).toThrow('cannot read the range');
  });

  it('asks before anything is read, and only when no part is named and the video is too long', () => {
    const ask = part(2);
    expect(ask).toContain('Do this **before** you read the words, look at the pictures or write anything.');
    expect(ask).toContain('- **The user named a part, or `all`:** ask nothing, whatever the length is.');
    expect(ask).toContain('- **The video is not longer than the limit:** ask nothing, and take the whole video.');
    expect(ask).toContain('- **The video is longer than the limit, and the user named no part:** ask one question, and wait for the answer. No other option of the skill takes the place of a range.');
  });

  it('the question names the length and the cost, and its number is right', () => {
    const q = part(2).match(/```text\n([\s\S]*?)```/)![1].replace(/\s+/g, ' ');
    const m = q.match(/This video is (\S+) long\. A note about all of it would be about (\d+) times as long as a note about 15 minutes, and use at least (\d+) times the AI quota\. Which part do you want\?/)!;
    const { to } = parseRange(`0:00-${m[1]}`);
    expect([Number(m[2]), Number(m[3])]).toEqual([Math.round(to / 900), Math.round(to / 900)]);
    expect(part(2)).toContain('The number is the length divided by 15 minutes, for example 1.5, 2 or 4.');
  });

  it('offers the first 15 minutes, at most two chapters, and the whole video, in this order', () => {
    const options = part(2).split('\n').filter((l) => /^\d\. /.test(l));
    expect(options).toHaveLength(3);
    expect(options[0]).toBe('1. `The first 15 minutes (Recommended)`');
    expect(options[1]).toMatch(/^2\. At most two chapters of the video, each with its title and its range\./);
    expect(options[1]).toContain('not longer than the limit');
    expect(options[2]).toBe('3. `The whole video`');
    expect(part(2)).toContain('After the answer, do not ask again.');
  });

  it('without a user, it takes the start up to the limit and says so first; with a reader but no question tool, it asks in its reply', () => {
    expect(part(2)).toContain('- **Nobody can answer,** as in a subagent, in a scheduled run or with `claude -p`: take the part from 0:00 to the limit. The first line of your report then says so: "This video is 1:04:10 long, and nobody could choose a part, so the note is only about 0:00-20:00."');
    expect(part(2)).toContain('**There is no question tool, but a person reads your replies:** write the same question and its options in your reply, and end your turn.');
  });

  it('nothing outside the part is read, also not for the context', () => {
    expect(part(3)).toContain('Read no line and look at no screen outside it, also not to know the context.');
  });

  it('the note names its part: title, file name and facts, with ranges that fit each other', () => {
    const names = [...part(4).matchAll(/how-teams-work-(\S+?)\.md/g)].map((m) => m[1]);
    expect(names).toEqual(['10m00-25m00', '1h05m00-1h20m00', '40m00-end']);
    // A file name holds the same times as the range, with letters in place of the colons.
    const asName = (r: string) => r.split('-').map((t) => t.replace(/^(\d+):(\d\d):(\d\d)$/, '$1h$2m$3').replace(/^(\d+):(\d\d)$/, '$1m$2') || 'end').join('-');
    expect(['10:00-25:00', '1:05:00-1:20:00', '40:00-'].map(asName)).toEqual(names);
    expect(part(4)).toContain('`# How Teams Work (10:00-25:00)`');
    expect(part(4)).toContain('`Part of the video`: `10:00-25:00 of 1:04:10`');
    expect(part(4)).toContain('The Takeaway speaks only about the part');
    expect(part(4)).toContain('never writes over this one');
  });

  it('the report ends with the command for the next part, which starts where this one ends and is as long', () => {
    const [this_, next] = [parseRange('10:00-25:00'), parseRange(part(5).match(/--range (\S+)\n/)![1])];
    expect([clock(next.from), next.to - next.from]).toEqual([clock(this_.to), this_.to - this_.from]);
    expect(part(5)).toContain('When less than 5 minutes would be left after it, let it go to the end: `--range 25:00-`.');
  });
});

describe('each video skill follows them', () => {
  it('no skill that opens a video is missing here', () => {
    const video = fs.readdirSync(ROOT).filter((f) => f.endsWith('.md') && /youtube-transcript\.js|video-frames\.mjs/.test(read(f))).map((f) => f.slice(0, -3));
    expect(video.sort()).toEqual([...SKILLS].sort());
  });

  it.each(SKILLS)('%s: takes --range, names its limit once, and chooses the part before it reads the words', (name) => {
    const text = read(`${name}.md`);
    expect(text.split('\n')[2]).toContain('[--range 10:00-25:00]');
    expect(text).toContain('- `--range <from>-<to>`: only this part of the video, for example `--range 10:00-25:00`. `--range 40:00-` goes to the end, and `--range all` takes the whole video without a question. Plain words work too, such as "the first 15 minutes".');
    expect(text.match(/The limit of this skill is \*\*(\d+) minutes\*\*/g)).toEqual([`The limit of this skill is **${LIMITS[name]} minutes**`]);
    expect(text).toContain('~/.claude/noesis/video-part.md');
    const rule: Record<string, string> = {
      'noesis-video-slides-note': '**20 minutes**: above it, ask which part the user wants, before you read the words.',
      'noesis-video-to-note': '**20 minutes**: above it, ask which part the user wants, before you read the words or save a picture.',
      'noesis-english-video-note': '**90 minutes**, because the note has at most 80 phrases, also for a long video.',
      'noesis-video-drama-novel': '**20 minutes**: above it, ask which part the user wants, before you read the words.',
    };
    expect(text).toContain(rule[name]);
    // On YouTube: open the panel, choose the part, tell the tool, and only then read lines.
    const steps = ['await __yt.open()', '**Choose the part** (`video-part.md`, parts 1 and 2). For one part, run `__yt.part(\'10:00-25:00\')`', '`__yt.lines(0, 60)`'].map((s) => text.indexOf(s));
    expect(steps.every((i) => i > 0)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    expect(text).toContain('end with the command for the next part (`video-part.md`, part 5)');
    expect(text).toContain('`video-part.md`, part 4');
  });

  it('a video file: its words and its pictures come from the part too', () => {
    for (const name of ['noesis-video-slides-note', 'noesis-video-to-note']) {
      const text = read(`${name}.md`);
      expect(text).toContain('`node ~/.claude/noesis/tools/video-slides-note.mjs lines subs.srt --range 10:00-25:00` prints the words of the part');
      expect(text).toContain('or one part, add `--range 10:00-25:00`.');
      // The length comes first: nothing is saved or read before the part is chosen.
      const file = text.slice(text.indexOf('`ffprobe'));
      expect(text).toContain('`ffprobe -v error -show_format -show_streams -show_chapters -of json "<video>"` gives the length');
      const chosen = file.indexOf('**Choose the part** now (`video-part.md`, parts 1 and 2).');
      expect(chosen).toBeGreaterThan(0);
      expect(chosen).toBeLessThan(file.indexOf('0:s:0 subs.srt'));
    }
  });

  it('the screens of a YouTube video: only between the ends of the part', () => {
    expect(read('noesis-video-slides-note.md')).toContain('// from, to, in seconds: the ends of the part; returns at once');
    expect(read('noesis-video-to-note.md')).toContain('`__vs.scenes(<from>, <to>)` with the ends of the part in seconds');
    // The question about a long video needs the length without captions too, and never the length of an advertisement.
    expect(read('noesis-video-slides-note.md')).toContain('ask first. The error names the length, and point 3 works without captions too.');
    expect(read('noesis-video-to-note.md')).toContain('For a video without captions, the error names the length, and point 3 works too.');
    expect(read('noesis-video-slides-note.md')).toContain('// the length; when ad is true, wait until it is false');
  });

  it('a video in Google Drive: the question about the part comes with the one about the download', () => {
    expect(read('noesis-video-to-note.md')).toContain('When the connector gives the length and it is above the limit, ask for the part together with this question.');
  });

  it('the English words: the question names the length, and then only the quota, because the note stays short', () => {
    const text = read('noesis-english-video-note.md');
    const m = text.match(/So the question about a longer video names its length, and then only the quota: "This video is (\S+) long\. Reading all of it uses about (\d+) times the AI quota of 15 minutes\. Which part do you want\?"/)!;
    const length = parseRange(`0:00-${m[1]}`).to;
    expect([Number(m[2]), length > LIMITS['noesis-english-video-note'] * 60]).toEqual([length / 900, true]);
    expect(text).toContain('`<short-title>-vocabulary-10m00-25m00.md`');
    expect(text).toContain('**An article:** read it with WebFetch.');
  });
});
