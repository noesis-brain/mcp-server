/** /noesis-english-video-note and /noesis-english-speech-note (TCK-2152, AC7): what an edit must not lose. */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const read = (name: string) => fs.readFileSync(path.join(__dirname, '..', 'skill-templates', name), 'utf8');
const VIDEO = read('noesis-english-video-note.md');
const SPEECH = read('noesis-english-speech-note.md');

describe('the reader\'s own language', () => {
  it.each([['video', VIDEO], ['speech', SPEECH]])('the %s note takes it from the user, or asks once, and assumes none', (_, text) => {
    expect(text).toContain('--language <language>');
    expect(text).toMatch(/from the user's own rules/);
    expect(text).toMatch(/ask once/);
    expect(text).not.toMatch(/(?:from|or) the (?:language in which|way) they write/);
  });
});

describe('/noesis-english-video-note', () => {
  it('reads the words in the user\'s Chrome, without sound, and never writes from the title alone', () => {
    expect(VIDEO).toContain('~/.claude/noesis/tools/youtube-transcript.js');
    expect(VIDEO).toContain("sessionStorage.setItem('yt-player-volume'");
    expect(VIDEO).toContain('never write this note from the title alone');
    expect(VIDEO).toContain('https://claude.com/chrome');
  });

  it('quotes little, invents nothing, and takes each time from the page', () => {
    expect(VIDEO).toContain('**Never invent** a sentence, a time or a meaning that the video does not give.');
    expect(VIDEO).toContain('at most 15 words');
    expect(VIDEO).toContain('never write a time by hand');
    expect(VIDEO).toContain('__yt.links([');
  });

  it('has the reader\'s own language in its table, whatever it is', () => {
    expect(VIDEO).toContain("   | Word or phrase | Meaning | <the reader's language> | In the video | Time |");
    expect(VIDEO).toContain('When they do not say it and the user writes to you in another language than English, take that one.');
  });

  it('its example row has as many cells as its head', () => {
    const rows = VIDEO.split('\n').filter((l) => l.startsWith('   |')).map((l) => l.trim().split('|').length);
    expect(rows).toEqual([7, 7, 7]);
    // 2:14 is second 134.
    expect(VIDEO).toContain('[2:14](https://youtu.be/VIDEOID?t=134)');
  });
});

describe('/noesis-english-speech-note', () => {
  it('works from live_chat_speech and changes no Live conversation', () => {
    expect(SPEECH).toContain('Call `mcp__noesis__live_chat_speech(id: <number>)` for each number of the list, the lowest first.');
    expect(SPEECH).toContain('Never call `mcp__noesis__live_chat_mark_read` or `mcp__noesis__live_chat_delete`');
  });

  it('follows the lines with which live_chat_speech ends an answer', () => {
    // The openings are the ones that speechText in src/tools/liveChat.ts writes.
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'tools', 'liveChat.ts'), 'utf8');
    for (const [quoted, action] of [
      [' was cut here ', 'until this line comes no more. Do not use its `after`'],
      ['This answer holds only conversation #', 'take the next number of your list, and never the `after` of this line'],
    ]) {
      expect(source, quoted).toContain(quoted);
      expect(SPEECH.split('\n').filter((l) => l.startsWith('| `') && l.includes(quoted) && l.includes(action)), quoted).toHaveLength(1);
    }
  });

  it('takes each finished conversation that no note holds: a note about one number hides no other one (TCK-2160)', () => {
    const step = SPEECH.slice(SPEECH.indexOf('## Step 1'), SPEECH.indexOf('## Step 2'));
    expect(SPEECH).toContain('| (none) | each finished conversation that no note of this skill holds yet |');
    // What the user names is taken, whatever a note holds: a number, and also a day.
    for (const row of ['`today` | the ones of today', '`YYYY-MM-DD` | the ones of this day', '`since YYYY-MM-DD` | the ones from this day on', '`#12 #14` | only these']) expect(SPEECH).toContain(`| ${row} |`);
    expect(step).toContain('2. Take the ones that the argument names, also when an older note holds them: the numbers, or the ones that started on the day or since the day. A number that is not in the list is no conversation of the user: name it in the report. Without an argument, take all, read and unread.');
    expect(step).toContain('Call `mcp__noesis__live_chat_list(limit: 50)`, and again with `offset` until you have all: the answer begins with their total.');
    expect(step).toContain('The list shows the unread ones first, so put them in the order of their numbers: the newest one has the highest number.');
    expect(step).toContain('Leave out the ones that are `in progress`, and name them in the report.');
    expect(step).toContain('3. **Without an argument, leave out each conversation that a note of this skill holds already.** Find the notes with `mcp__noesis__search_notes(query: "Spoken English", limit: 50)`: take each result in a folder `english/speech/`. When this folder is on this computer, take its files too.');
    expect(step).toContain('Look at each number, not only at the highest one: a note about `#14` alone says nothing about `#12`. When the search gives 50 results, say in the report that an older note can be missing.');
    expect(step).toContain('4. Without an argument, when more than ten are left, say how many, and ask: the newest ten, all of them, or some days. The others stay for a later run: they do not go into `live_chats`.');
    expect(step).toContain('When nothing is left, say why, and write no note:');
    // The list gives UTC, and a day is the user's day.
    expect(step).toContain("a day is a day of the user: `node -e \"console.log(new Date('<start>').toLocaleString('sv-SE'))\"`");
    // One way to read them: by number. A range stops at a conversation in progress, and it brings back the ones that a note holds.
    expect(SPEECH).not.toMatch(/`until`|with `after`/);
  });

  it('leaves out a conversation that goes on, and writes down one without words of the user, so no run skips or repeats one', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'tools', 'liveChat.ts'), 'utf8');
    expect(source).toContain('still in progress: more words may come');
    expect(SPEECH).toContain('| the head has `still in progress: more words may come` | leave this conversation out, also out of `live_chats`, and name it in the report |');
    expect(SPEECH).toContain('When the user said nothing in any of them, say so, and write no note.');
    expect(SPEECH).toContain('one `### ` for each conversation in which the user said something');
    expect(SPEECH).toContain('`live_chats: [<each number>]`, with the numbers of the conversations in which the user said nothing too: else they come back in each run.');
  });

  it('explains each habit in the user\'s language, and never writes over an older note', () => {
    expect(SPEECH).toContain("the rule in one sentence, and one line in the user's language.");
    expect(SPEECH).toContain('When this file is there already, add `-2`, and never write over it.');
    expect(SPEECH).toContain('and never change a setting of Live.');
  });

  it('keeps words that were heard wrong apart from the user\'s mistakes', () => {
    expect(SPEECH).toContain('Never count it as a mistake.');
    expect(SPEECH).toContain('## Heard Wrong, Not Your English');
  });

  it('remembers the last conversation in the head of the note, where the next run looks for it', () => {
    expect(SPEECH.match(/`live_chats: \[/g)).toHaveLength(2);
    expect(SPEECH.match(/english\/speech\//g)!.length).toBeGreaterThanOrEqual(2);
  });
});
