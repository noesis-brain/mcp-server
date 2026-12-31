/**
 * TCK-2152: the video tools of the note skills (skill-templates/files/tools/).
 * video-slides-note.mjs fills the places of a slide note; youtube-transcript.js and video-screens.js run in a Chrome tab;
 * video-frames.mjs saves the pictures of a video file. The words of a YouTube video never go into a note.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// @ts-expect-error a plain script without types
import { clock, fill, paragraphs, parseCues, players, readTranscript, seconds, slides, stats, timeInName, transcriptLines } from '../skill-templates/files/tools/video-slides-note.mjs';
// @ts-expect-error a plain script without types
import { parseRange } from '../skill-templates/files/tools/video-range.mjs';

const TOOLS = path.join(__dirname, '..', 'skill-templates', 'files', 'tools');
const LABEL = "*The author's words:*";
const eq = (name: string, got: unknown, want: unknown) => it(name, () => expect(got).toEqual(want));
const throws = (name: string, fn: () => unknown, part: string) => it(name, () => expect(fn).toThrow(part));

describe('video-slides-note.mjs', () => {
  const want = [{ t: 0, text: 'one two' }, { t: 65, text: 'three' }];
  eq('parse: YouTube panel, time on its own line', parseCues('0:00\none two\n1:05\nthree\n'), want);
  eq('parse: YouTube panel with spoken times', parseCues('0:00\n0 seconds\none two\n1:05\n1 minute, 5 seconds\nthree\n'), want);
  eq('parse: bracket lines', parseCues('[00:00] one two\n[01:05] three\n'), want);
  eq('parse: srt', parseCues('1\n00:00:00,000 --> 00:00:02,000\none two\n\n2\n00:01:05,000 --> 00:01:06,000\nthree\n'), want);
  eq('parse: vtt with a tag', parseCues('WEBVTT\n\n00:00.000 --> 00:02.000\n<c>one two</c>\n\n01:05.000 --> 01:06.000\nthree\n'), want);
  eq('parse: Windows line ends', parseCues('0:00\r\none two\r\n1:05\r\nthree\r\n'), want);
  eq('parse: a number inside an srt text stays', parseCues('1\n00:00:01,000 --> 00:00:02,000\n10:30 is late\n'), [{ t: 1, text: '10:30 is late' }]);
  eq('parse: an srt caption that is only a time in words stays', parseCues('1\n00:00:01,000 --> 00:00:02,000\nyou have only\n10 seconds\nto answer\n'), [{ t: 1, text: 'you have only 10 seconds to answer' }]);
  eq('parse: an srt with entities, a sign and a tag', parseCues('1\n00:00:01,000 --> 00:00:02,000\n<i>Tom &amp; Jerry</i>: a < b and c > d\n&gt;&gt; x &lt;y&nbsp;z\n'), [{ t: 1, text: 'Tom & Jerry: a < b and c > d >> x <y z' }]);
  // The form of YouTube's automatic captions in a .vtt file. The words are made up.
  const rolling = ['WEBVTT', 'Kind: captions', '', '00:00:00.160 --> 00:00:02.310 align:start position:0%', ' ', 'my<00:00:00.480><c> cat</c><00:00:00.900><c> sleeps</c>', '',
    '00:00:02.310 --> 00:00:02.320 align:start position:0%', 'my cat sleeps', ' ', '', '00:00:02.320 --> 00:00:04.470 align:start position:0%', 'my cat sleeps', 'on<00:00:02.900><c> the</c><00:00:03.100><c> roof</c>', '',
    '00:00:04.470 --> 00:00:04.480 align:start position:0%', 'on the roof', ' ', '', '00:00:04.480 --> 00:00:06.000 align:start position:0%', 'on the roof', 'yes', '',
    '00:00:06.000 --> 00:00:06.010 align:start position:0%', 'yes', ' ', '', '00:00:06.010 --> 00:00:07.000 align:start position:0%', 'yes', 'yes', ''].join('\n');
  eq('parse: rolling captions give each word once', parseCues(rolling), [{ t: 0.16, text: 'my cat sleeps' }, { t: 2.32, text: 'on the roof' }, { t: 4.48, text: 'yes' }, { t: 6.01, text: 'yes' }]);
  eq('parse: a line that the author says twice stays in captions that do not roll', parseCues('1\n00:00:01,000 --> 00:00:02,000\nno\n\n2\n00:00:02,000 --> 00:00:03,000\nno\n\n3\n00:00:03,000 --> 00:00:04,000\nnever\n').map((c) => c.text), ['no', 'no', 'never']);
  eq('parse: an srt with no empty lines, a position mark and more entities', parseCues('1\n00:00:01,000 --> 00:00:02,000\n{\\an8}it&#39;s &quot;so&quot; &amp;lt;\n2\n00:00:02,000 --> 00:00:03,000\n1984\n12\n'), [{ t: 1, text: 'it\'s "so" &lt;' }, { t: 2, text: '1984 12' }]);
  eq('parse: notes and names between the captions of a .vtt file are not words', parseCues('WEBVTT\n\npart-one\n00:01.000 --> 00:02.000\nhello\n\nNOTE Confidence: 0.91\n\npart-two\n00:03.000 --> 00:04.000\nall\n\nNOTE the end\n').map((c) => c.text), ['hello', 'all']);
  eq('parse: captions in the wrong order are sorted', parseCues('[00:09] b\n[00:05] a\n').map((c) => c.text), ['a', 'b']);
  const titled = (n) => Array.from({ length: 10 }, (_, i) => `0:${10 + i}\nw${i}\n${i < n ? `T${i}\n` : ''}`).join('');
  eq('parse: at most a fifth of the captions may have a title after them', [2, 3].map((n) => readTranscript(titled(n)).titles.length), [2, 0]);
  const chapters = '0:00\nhello and today\n0:03\nwe look at one thing that\nWhat the next model removed\n0:06\nmany people\n0:09\nforget\n0:12\nat 10:30 or so\n0:15\nin the morning\n';
  eq('parse: a chapter title of the panel is not the author\'s words', [parseCues(chapters).map((c) => c.text).join(' '), readTranscript(chapters).titles], ['hello and today we look at one thing that many people forget at 10:30 or so in the morning', ['What the next model removed']]);
  eq('parse: many second lines are reported, not dropped', [readTranscript('0:00\na\nb\n0:03\nc\nd\n').twoLines, readTranscript(chapters).twoLines], [2, 0]);
  eq('parse: captions of two lines in the panel keep both', parseCues('0:00\na\n10:30 b\n0:03\nc\nd\n0:06\ne\n').map((c) => c.text), ['a 10:30 b', 'c d', 'e']);
  eq('parse: a panel caption that begins with a time, or is one', parseCues('0:00\nwe met at\n0:03\n10:30 is late\n0:06\n10:45\n0:09\nis too late\n'), [{ t: 0, text: 'we met at' }, { t: 3, text: '10:30 is late' }, { t: 6, text: '10:45' }, { t: 9, text: 'is too late' }]);
  eq('parse: an empty caption of the panel takes nothing from the next one', parseCues('0:03\n0:06\nfoo bar\n0:09\n9 seconds\n0:12\n12 seconds\nbaz\n'), [{ t: 6, text: 'foo bar' }, { t: 12, text: 'baz' }]);
  eq('parse: an empty caption in the same second as the next one', ['0:03\n0:03\nfoo bar\n', '0:03\n0:06\nfoo\n0:06\nbar\n'].map((p) => parseCues(p).map((c) => c.text)), [['foo bar'], ['foo', 'bar']]);
  eq('parse: two captions in the same second', parseCues('0:03\nfoo\n0:03\nbar\n'), [{ t: 3, text: 'foo' }, { t: 3, text: 'bar' }]);
  eq('parse: a caption that is a time before its own', parseCues('45:00\n10:45\n45:03\nis too late\n').map((c) => c.text), ['10:45', 'is too late']);
  eq('parse: a caption that is a time, with a chapter title after it', readTranscript('0:03\na\n0:06\n10:45\nThe second chapter\n0:09\nb\n0:12\nc\n0:15\nd\n'), { cues: [{ t: 3, text: 'a' }, { t: 6, text: '10:45' }, { t: 9, text: 'b' }, { t: 12, text: 'c' }, { t: 15, text: 'd' }], titles: ['The second chapter'], twoLines: 0 });
  eq('parse: a caption that begins with its own time in words', parseCues('0:05\n5 seconds is enough\n0:09\nx\n').map((c) => c.text), ['5 seconds is enough', 'x']);
  eq('parse: an empty caption at the end of the panel', parseCues('0:03\nfoo\n0:06\n'), [{ t: 3, text: 'foo' }]);
  eq('parse: a time as the last words of the panel', parseCues('0:03\nit was\n0:06\n10:45\n').map((c) => c.text), ['it was', '10:45']);
  eq('parse: the spoken times of other page languages', ['1:05\n1 分鐘 5 秒\nx\n', '1:05\n1 分钟 5 秒\nx\n', '1:05\n1 分 5 秒\nx\n', '1:05\n1분 5초\nx\n', '1:01:05\n1 小時 1 分鐘 5 秒\nx\n'].map((p) => parseCues(p).map((c) => c.text).join()), ['x', 'x', 'x', 'x', 'x']);
  eq('parse: a panel caption that sounds like a time stays', parseCues('0:05\n5 seconds\n10 seconds\n1:05\n1 minute, 5 seconds\nthree\n').map((c) => c.text), ['10 seconds', 'three']);
  eq('parse: a bracket line whose text begins with a time', parseCues('[00:05] we met\n10:30 is late\n[00:09] so\n'), [{ t: 5, text: 'we met 10:30 is late' }, { t: 9, text: 'so' }]);
  eq('parse: hours', parseCues('1:02:03\n1 hour, 2 minutes, 3 seconds\nlate\n'), [{ t: 3723, text: 'late' }]);
  eq('clock', [clock(9), clock(75), clock(3661)], ['0:09', '1:15', '1:01:01']);
  eq('paragraphs: a new speaker starts one', paragraphs([{ t: 1, text: 'a b' }, { t: 3, text: '>> c [music] d' }]), [{ t: 1, text: 'a b' }, { t: 3, text: 'c d' }]);
  eq('paragraphs: a new speaker with no space after the sign', paragraphs([{ t: 1, text: 'a >>b' }]).map((p) => p.text), ['a', 'b']);
  const long = Array.from({ length: 70 }, (_, i) => ([9, 64].includes(i) ? 'end.' : 'w')).join(' ');
  eq('paragraphs: a long one ends at the first sentence end after 60 words', paragraphs([{ t: 0, text: long }]).map((p) => p.text.split(' ').length), [65, 5]);

  const note = '---\ntitle: x\n---\n<!-- slides video=https://example.com/v -->\n## Part\nmy own words here\n<!-- words 0:00-1:00 -->\n<!-- /words -->\n<!-- words 1:00-2:00 -->\nold\n<!-- /words -->\n## Sources\nnot counted\n';
  const src = '0:00\nquad *is* here\n1:05\nthree\n2:30\nlate\n';
  const r = fill(note, src, [['quad', 'Claude']]);
  eq('fill: words go to their own part, with a time link', r.text.includes(`<!-- words 0:00-1:00 -->\n${LABEL}\n\n> **[0:00](https://example.com/v?t=0)** Claude \\*is\\* here\n\n<!-- /words -->`), true);
  eq('fill: every sign of the author stays visible, and each fix is made everywhere', fill(note, '0:00\nquad a<T> & [b] quad `c` d_e\n', [['quad', 'Claude']]).text.split('\n').find((l) => l.startsWith('> ')).slice('> **[0:00](https://example.com/v?t=0)** '.length), 'Claude a&lt;T> &amp; \\[b\\] Claude \\`c\\` d\\_e');
  eq('fill: the old text of a slot is replaced', [r.text.includes('old'), r.text.includes('> **[1:05](https://example.com/v?t=65)** three')], [false, true]);
  eq('fill: a line outside every part is reported', r.unused, [{ t: 150, text: 'late' }]);
  eq('fill: a second run changes nothing', fill(r.text, src, [['quad', 'Claude']]).text, r.text);
  eq('fill: a part with no line becomes empty', fill(note, '0:01\nx\n').text.includes('<!-- words 1:00-2:00 -->\n<!-- /words -->'), true);
  eq('fill: a user\'s own file that begins with a title is accepted', fill(note, 'Title:  my notes\n0:01\nx\n').parts.map((p) => p.cues), [1, 0]);
  eq('fill: a line at the border of two parts goes to the second one only', fill(note, '1:00\nborder\n').parts.map((p) => p.cues), [0, 1]);
  throws('fill: a file with no times is refused', () => fill(note, 'only text\n'), 'no line with a time');
  throws('fill: a note with no slot is refused', () => fill('# x\n', '0:00\nx\n'), 'no <!-- words');
  eq('slides: the time in a file name', ['1-49.png', '01.49 frame.png', '1_02_03.png', 'slide.png', 'f01_00m20.0s.png', 'f04_02m50.5s.png', 'f12_75m09.0s.png', 'f150_104m05.0s.png', '20261227.png', '1234-56.png', 'Screenshot 2026-12-27 at 3.25.10 PM.png'].map(timeInName), [109, 109, 3723, null, 20, 170.5, 4509, 6245, null, null, null]);
  const deck = '<!-- slide 0:50 -->\n<!-- /slide -->\n<!-- slide 1:49 -->\n<!-- /slide -->\n';
  const sl = slides(deck, '![1-52.png](/i/b)\n![0-45.png](/i/a)\n![x.png](/i/c)\n');
  eq('slides: each picture goes to the nearest slot', sl.text, '<!-- slide 0:50 -->\n![The slide at 0:45](/i/a)\n\n<!-- /slide -->\n<!-- slide 1:49 -->\n![The slide at 1:52](/i/b)\n\n<!-- /slide -->\n');
  eq('slides: the picture replaces the link', slides('<!-- slide 0:50 -->\n*[Open](u)*\n<!-- /slide -->\n', '![0-50.png](/i/a)').text, '<!-- slide 0:50 -->\n![The slide at 0:50](/i/a)\n\n<!-- /slide -->\n');
  const frames = slides('<!-- slide 0:20 -->\n<!-- /slide -->\n<!-- slide 0:50 -->\n<!-- /slide -->\n<!-- slide 2:50 -->\n<!-- /slide -->\n', '![f01_00m20.0s.png](/i/1)\n![f04_02m50.5s.png](/i/4)\n![f03_00m52.0s.png](/i/3)\n![f02_00m50.0s.png](/i/2)\n');
  eq('slides: the frames of video-frames.mjs, two in one slide in time order', [...frames.text.matchAll(/slide (\d:\d\d) -->|\((\/i\/\d)\)/g)].map((m) => m[1] || m[2]), ['0:20', '/i/1', '0:50', '/i/2', '/i/3', '2:50', '/i/4']);
  eq('slides: a picture with no time is reported', sl.noTime, ['x.png']);
  const half = slides(deck.replace('0:50 -->\n', '0:50 -->\nthe player\n'), '![1-52.png](/i/b)');
  eq('slides: a slot with no picture keeps what it shows, and is reported', [half.empty, half.text.startsWith('<!-- slide 0:50 -->\nthe player\n<!-- /slide -->')], [['0:50'], true]);
  eq('slides: a second run changes nothing', slides(sl.text, '![1-52.png](/i/b)\n![0-45.png](/i/a)').text, sl.text);
  const vid = '<!-- slides video=https://youtu.be/pQM5rFY3-uk -->\n### Slide 3: A [b] (1:13-1:51)\n<!-- slide 1:49 -->\n*[Open](u)*\n<!-- /slide -->\n### Slide 4: C (1:51-2:12)\n<!-- slide 2:07 -->\n<!-- /slide -->\n';
  const pl = players(vid);
  eq('players: the line shows the slide and plays the part of its heading', pl.text.split('\n').filter((l) => l.startsWith('!')), ['![Slide 3: A \\[b\\]](https://youtu.be/pQM5rFY3-uk?t=109&start=73&end=111)', '![Slide 4: C](https://youtu.be/pQM5rFY3-uk?t=127&start=111&end=132)']);
  eq('players: the link of the slot is gone', pl.text.includes('[Open]'), false);
  eq('players: a second run changes nothing', players(pl.text).text, pl.text);
  eq('players: the older first comment works too', players(vid.replace('slides video', 'watch-along video')).done, ['1:49', '2:07']);
  eq('players: the user\'s own picture stays', players(vid.replace('*[Open](u)*', '![x](/api/note-images/a)')).done, ['2:07']);
  eq('slides: a picture replaces the player', slides(pl.text, '![1-49.png](/api/note-images/a)').text.includes('t=109'), false);
  throws('players: a note with no video line is refused', () => players('<!-- slide 1:49 -->\n<!-- /slide -->\n'), 'no <!-- slides video=');
  throws('players: an id that is too long is refused', () => players(vid.replace('pQM5rFY3-uk', 'pQM5rFY3-ukx')), 'no <!-- slides video=');
  eq('players: the range may have a long dash, and the video a watch address', players(vid.replace('1:13-1:51', '1:13\u20131:51').replace('https://youtu.be/pQM5rFY3-uk', 'https://www.youtube.com/watch?v=pQM5rFY3-uk')).text.includes('t=109&start=73&end=111'), true);
  throws('players: a heading with no range does not take the part of the slide before it', () => players(vid.replace('### Slide 4: C (1:51-2:12)', '### Slide 4: C')), 'no heading with a time range');
  throws('players: a range that ends before it starts is refused', () => players(vid.replace('1:51-2:12', '2:12-1:51')), 'ends before it starts');
  throws('players: a range of no length is refused', () => players(vid.replace('1:51-2:12', '1:51-1:51')), 'ends before it starts');
  eq('players: hours, and brackets in the title', players('<!-- slides video=https://youtu.be/pQM5rFY3-uk -->\n### Slide 9: The [new] rule (old) (1:02:03-1:05:00)\n<!-- slide 1:03:00 -->\n<!-- /slide -->\n').text.split('\n')[3], '![Slide 9: The \\[new\\] rule (old)](https://youtu.be/pQM5rFY3-uk?t=3780&start=3723&end=3900)');
  throws('players: a note with no slot is refused', () => players('<!-- slides video=https://youtu.be/pQM5rFY3-uk -->\n### A (0:01-0:02)\n'), 'no <!-- slide');
  throws('players: a slot with no range above it is refused', () => players('<!-- slides video=https://youtu.be/pQM5rFY3-uk -->\n<!-- slide 1:49 -->\n<!-- /slide -->\n'), 'no heading with a time range');
  throws('slides: a note with no slide slot is refused', () => slides('# x\n', '![1-52.png](/i/b)'), 'no <!-- slide');
  eq('stats: an empty slot counts no words', stats(note.replace('\nold\n', '\n')), { slots: 2, filled: 0, words: 0, explanation: 4, share: 0 });
  const s = stats(r.text);
  eq('stats: both sides are counted', [s.filled, s.explanation, s.words > 0, s.share > 0], [2, 4, true, true]);

  it('refuses to copy the words of a YouTube video, whatever its address looks like', () => {
    for (const url of ['https://youtu.be/pQM5rFY3-uk', 'https://www.youtube.com/watch?v=pQM5rFY3-uk', 'https://m.youtube.com/watch?v=x', 'https://www.youtube-nocookie.com/embed/x', 'HTTPS://YOUTU.BE/x', 'youtu.be/x']) {
      expect(() => fill(note.replace('https://example.com/v', url), src), url).toThrow('Its words stay in the player');
    }
    expect(() => fill(note.replace('https://example.com/v', 'https://example.com/myyoutube.com-copy'), src)).not.toThrow();
    expect(() => fill(note.replace('<!-- slides video=https://example.com/v -->\n', ''), src)).not.toThrow();
  });

  it('as a command: writes the note, keeps Windows line ends, and reports', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noesis slides '));
    const run = (...args: string[]) => spawnSync(process.execPath, [path.join(TOOLS, 'video-slides-note.mjs'), ...args], { encoding: 'utf8' });
    try {
      const file = path.join(dir, 'n.md');
      fs.writeFileSync(file, vid.replace(/\n/g, '\r\n'));
      const r = run('players', file);
      expect([r.status, r.stdout.split('\n')[0]]).toEqual([0, 'players written: 2']);
      expect(fs.readFileSync(file, 'utf8')).toBe(pl.text.replace(/\n/g, '\r\n'));
      fs.writeFileSync(path.join(dir, 's.srt'), '1\n00:00:01,000 --> 00:00:02,000\nhello\n');
      const refused = run('fill', file, '--transcript', path.join(dir, 's.srt'));
      expect([refused.status, refused.stderr]).toEqual([1, 'ERROR: this note is about a YouTube video. Its words stay in the player: do not copy them into the note.\n']);
      expect(fs.readFileSync(file, 'utf8')).toBe(pl.text.replace(/\n/g, '\r\n'));
      expect([run().status, run('fill', file).status, run('nothing', file).status]).toEqual([2, 1, 2]);
      // A file of the user: --dry-run only reports, and a real run keeps the line ends.
      const own = '# x\r\n\r\n### Slide 1: A (0:00-0:05)\r\n\r\n<!-- words 0:00-0:05 -->\r\n<!-- /words -->\r\n';
      fs.writeFileSync(file, own);
      expect(run('fill', file, '--transcript', path.join(dir, 's.srt'), '--dry-run').stdout).toContain('0:00-0:05: 1 caption lines');
      expect(fs.readFileSync(file, 'utf8')).toBe(own);
      expect(run('fill', file, '--transcript', path.join(dir, 's.srt')).status).toBe(0);
      const filled = fs.readFileSync(file, 'utf8');
      expect([filled.includes('hello'), /[^\r]\n/.test(filled)]).toEqual([true, false]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('one part of a video file (TCK-2164)', () => {
  const srt = ['00:09:58,000', '00:10:00,000', '00:24:59,900', '00:25:00,000', '01:04:05,500'].map((t, i) => `${i + 1}\n${t} --> 09:00:00,000\nline ${i + 1}\n`).join('\n');

  it('lines: prints the words of the part, with the times of the whole video', () => {
    expect(transcriptLines(srt)).toEqual(['[9:58] line 1', '[10:00] line 2', '[24:59] line 3', '[25:00] line 4', '[1:04:05] line 5']);
    expect(transcriptLines(srt, 'all')).toEqual(transcriptLines(srt));
    expect(transcriptLines(srt, '10:00-25:00')).toEqual(['[10:00] line 2', '[24:59] line 3']);
    expect(transcriptLines(srt, '25:00-')).toEqual(['[25:00] line 4', '[1:04:05] line 5']);
    expect(transcriptLines(srt, '30:00-40:00')).toEqual([]);
    // The last line starts half a second after 1:04:05.
    expect(transcriptLines(srt, '1:04:05-')).toEqual(['[1:04:05] line 5']);
    // A part that starts exactly with the last line has this line.
    expect(transcriptLines('[0:01] a\n[10:00] b\n', '10:00-12:00')).toEqual(['[10:00] b']);
    expect(() => transcriptLines(srt, '1:04:06-')).toThrow('the last words are at 1:04:05, so no words come after 1:04:06');
    expect(() => transcriptLines(srt, '25:00-10:00')).toThrow('the range "25:00-10:00" must end after its start');
    expect(() => transcriptLines('no times here')).toThrow('no line with a time was found in the file');
  });

  it('lines, as a command: changes no file, and `fill` reads its output', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-part-'));
    try {
      const file = path.join(dir, 'subs.srt');
      fs.writeFileSync(file, srt);
      const run = (...args: string[]) => { const r = spawnSync(process.execPath, [path.join(TOOLS, 'video-slides-note.mjs'), 'lines', file, ...args], { encoding: 'utf8' }); return [r.status, r.stdout + r.stderr]; };
      expect(run('--range', '10:00-25:00')).toEqual([0, '[10:00] line 2\n[24:59] line 3\n']);
      expect(run()[1]).toContain('[9:58] line 1\n');
      expect(run('--range', '30:00-40:00')).toEqual([0, '(no words in this part)\n']);
      expect(run('--range', '10-25')).toEqual([1, 'ERROR: cannot read the range "10-25": write it as 10:00-25:00, 1:05:00-1:20:00 or 40:00-\n']);
      expect(run('--range=10:00-25:00')).toEqual(run('--range', '10:00-25:00'));
      // A range that got lost must not print the whole video.
      for (const args of [['--range'], ['10:00-25:00'], ['--Range', '10:00-25:00'], ['--range', '10:00-25:00', '25:00-30:00'], ['--fix', 'a=>b']]) expect([args, run(...args)]).toEqual([args, [1, 'ERROR: lines takes only --range <from>-<to>, for example --range 10:00-25:00\n']]);
      for (const args of [['--range='], ['--range', '']]) expect([args, run(...args)]).toEqual([args, [1, 'ERROR: cannot read the range "": write it as 10:00-25:00, 1:05:00-1:20:00 or 40:00-\n']]);
      expect(run('--range=25:00-10:00')).toEqual([1, 'ERROR: the range "25:00-10:00" must end after its start\n']);
      expect(fs.readFileSync(file, 'utf8')).toBe(srt);
      const part = transcriptLines(srt, '10:00-25:00').join('\n');
      const filled = fill('<!-- words 10:00-25:00 -->\n<!-- /words -->\n', part);
      expect([filled.parts, filled.unused]).toEqual([[{ from: '10:00', to: '25:00', cues: 2 }], []]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('seconds and clock are still there for the scripts that import them', () => {
    expect([seconds('1:02:03'), seconds('01:05,5'), clock(3723), clock(65)]).toEqual([3723, 65.5, '1:02:03', '1:05']);
  });

  it('the tool in the web page and the tools for files read each range in the same way', async () => {
    vi.useFakeTimers();
    try {
      const p = page([older('0:00', 'a'), older('1:04:05', 'b')], { length: 3850 });
      await p.opened();
      const ranges = ['all', '10:00-25:00', '0:00-0:01', '40:00-', ' 40:00 - ', '1:04:00-9:00:00', '64:00-', '10:00\u201325:00', '10:00\u201425:00', '100:00-', '1:04:10-', '1:04:09-', '25:00-10:00', '10:00-10:00',
        '10-25', '10:00', '-15:00', '', '-', '10:0-25:00', '10:60-25:00', '10:00-25:60', '1:60:00-2:00:00', '1:00:60-', '10:00-1:60:00', '10:00-1:00:60', '10:00-25:00-30:00', 'x10:00-25:00', '10:00-25:00x', '10:00.5-25:00', 'ALL', undefined, null, 600];
      const answers = ranges.map((r) => { try { return parseRange(r, 3850); } catch (e) { return { error: (e as Error).message }; } });
      expect(ranges.map((r) => p.yt.part(r)).map((r: any) => (r.error ? { error: r.error } : { from: r.from, to: r.to }))).toEqual(answers);
      expect([answers.filter((r) => 'error' in r).length, answers.length]).toEqual([24, 34]);
    } finally { vi.useRealTimers(); }
  });

  it('parseRange: without a length, a part to the end has no end', () => {
    expect([parseRange('40:00-'), parseRange('all'), parseRange('9:00:00-10:00:00')]).toEqual([{ from: 2400, to: Infinity }, { from: 0, to: Infinity }, { from: 32400, to: 36000 }]);
  });
});

/** A small stand-in for the parts of a page that youtube-transcript.js reads. */
class El {
  nodeType = 1; attrs: Record<string, string> = {}; onclick: () => void = () => {};
  constructor(public tagName: string, public childNodes: any[] = []) {}
  get textContent(): string { return this.childNodes.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join(''); }
  matches(sel: string) { return sel.split(',').some((s) => s.trim() === this.tagName); }
  getAttribute(n: string) { return this.attrs[n] ?? null; }
  click() { this.onclick(); }
}
const text = (nodeValue: string) => ({ nodeType: 3, nodeValue });
const el = (tag: string, ...kids: any[]) => new El(tag, kids.map((k) => (typeof k === 'string' ? text(k) : k)));

/** Runs the page script on a page with these lines; `button` false means: the video has no captions. */
function page(items: El[], { button = true, address = 'https://www.youtube.com/watch?v=aircAruvnKk', late = 0, length = 825.4, ad = false, named = {} as Record<string, string> } = {}) {
  const shown: El[] = [];
  const video = { duration: length, muted: false, paused: false, pause() { this.paused = true; } };
  const show = el('button', 'Show transcript');
  show.onclick = () => { shown.push(...items.slice(0, items.length - late)); if (late) setTimeout(() => shown.push(...items.slice(items.length - late)), 1500); };
  const one: Record<string, unknown> = {
    'video.html5-main-video': video, 'ytd-watch-metadata h1': el('h1', '\n  A  talk '), 'ytd-watch-metadata ytd-channel-name a': el('a', 'Somebody'),
    'ytd-video-description-transcript-section-renderer button': button ? show : null,
    '.ad-showing': ad ? {} : null,
  };
  for (const [name, content] of Object.entries(named)) one[`meta[itemprop="${name}"]`] = { content };
  const url = new URL(address);
  const win: any = {};
  const document = { title: '(3) A talk - YouTube', querySelector: (s: string) => one[s] ?? null, querySelectorAll: (s: string) => (s.startsWith('ytd-engagement') ? [] : shown.filter((e) => e.matches(s))) };
  const source = fs.readFileSync(path.join(TOOLS, 'youtube-transcript.js'), 'utf8');
  const result = new Function('window', 'document', 'location', `return eval(${JSON.stringify(source)})`)(win, document, url);
  // The clock of the test runs ahead, so the waits of the script take no time.
  const opened = async () => { const p = win.__yt.open(); await vi.advanceTimersByTimeAsync(120_000); return p; };
  return { yt: win.__yt, opened, video, result, adEnds: () => { one['.ad-showing'] = null; } };
}
const modern = (time: string, spoken: string, ...words: string[]) => el('transcript-segment-view-model', el('div', el('div', time), el('div', spoken)), el('span', ...words));
const older = (time: string, words: string) => el('ytd-transcript-segment-renderer', el('div', `\n  ${time}\n `), el('yt-formatted-string', words));

describe('youtube-transcript.js', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const items = [el('timeline-chapter-view-model', el('h3', 'Chapter 1: Start')), modern('0:00', '0 seconds', 'Hello  and'), modern('0:08', '8 seconds', 'welcome to', ' the talk.'), modern('1:05', '1 分鐘 5 秒', "It’s 10:30 now"), modern('1:02:03', '1 hour, 2 minutes, 3 seconds', '45 people')];

  it('opens the panel, mutes and stops the video, and returns the lines without the spoken times', async () => {
    const p = page(items, { length: 3730.4 });
    expect(p.result).toBe('ready: now run  await __yt.open()');
    expect(await p.opened()).toEqual({ title: 'A talk', channel: 'Somebody', duration: 3730, length: '1:02:10', chapters: ['0:00-1:02:10 Chapter 1: Start'], lines: 5, ad: false });
    expect([p.video.muted, p.video.paused]).toEqual([true, true]);
    expect(p.yt.lines()).toEqual(['## Chapter 1: Start', '[0:00] Hello and', '[0:08] welcome to the talk.', '[1:05] It’s 10:30 now', '[1:02:03] 45 people']);
    expect(p.yt.lines(1, 2)).toEqual(['[0:00] Hello and', '[0:08] welcome to the talk.']);
  });

  it('reads the older panel, and a line whose words look like a time', async () => {
    const p = page([older('0:05', '5 people came'), modern('4:00', '4 minutes', '4'), modern('0:09', '9', 'lives')]);
    await p.opened();
    expect(p.yt.lines()).toEqual(['[0:05] 5 people came', '[4:00] 4', '[0:09] lives']);
  });

  it('waits until the list has stopped growing', async () => {
    const p = page(items, { late: 2 });
    expect((await p.opened()).lines).toBe(5);
  });

  it('makes the link for a phrase, also across two lines, 2 seconds early and never below 0', async () => {
    const p = page(items);
    await p.opened();
    expect(p.yt.links(['welcome', 'and welcome', "IT'S 10:30", 'not said', ' '])).toEqual([
      'welcome: [0:06](https://youtu.be/aircAruvnKk?t=6)', 'and welcome: [0:00](https://youtu.be/aircAruvnKk?t=0)',
      "IT'S 10:30: [1:03](https://youtu.be/aircAruvnKk?t=63)", 'NOT FOUND: not said', 'NOT FOUND:  ',
    ]);
  });

  it('says why there are no words', async () => {
    expect((await page(items, { button: false }).opened()).error).toContain('no captions');
    expect((await page([]).opened()).error).toContain('stayed empty');
    expect((await page(items, { address: 'https://www.youtube.com/feed/library' }).opened()).error).toContain('no YouTube video');
    expect((await page(items, { address: 'https://www.youtube.com/shorts/aircAruvnKk' }).opened()).lines).toBe(5);
  });

  // TCK-2164: one part of a long video.
  const chapter = (title: string) => el('timeline-chapter-view-model', el('h3', title));
  const talk = [
    chapter('Start'), older('0:00', 'hello all'), older('9:58', 'the end of the start'), chapter('The team'), older('10:00', 'we work together'),
    older('24:59', 'and that was the team'), chapter('No words here'), chapter('Questions'), older('25:00', 'we work with questions'), older('1:04:05', 'thank you'), chapter('Nothing follows'),
  ];

  it('part: lines and links know only the part, and the times stay the ones of the video', async () => {
    const p = page(talk, { length: 3850 });
    expect(await p.opened()).toMatchObject({ length: '1:04:10', chapters: ['0:00-10:00 Start', '10:00-25:00 The team', '25:00-1:04:10 Questions'], lines: 11 });
    expect(p.yt.part('10:00-25:00')).toEqual({ part: '10:00-25:00', from: 600, to: 1500, lines: 3 });
    expect(p.yt.lines()).toEqual(['## The team', '[10:00] we work together', '[24:59] and that was the team']);
    // "we work" is also said after the part, and "hello" before it. No link leads out of the part.
    expect(p.yt.links(['we work', 'that was the team', 'hello', 'questions'])).toEqual([
      'we work: [10:00](https://youtu.be/aircAruvnKk?t=600)', 'that was the team: [24:57](https://youtu.be/aircAruvnKk?t=1497)', 'NOT FOUND: hello', 'NOT FOUND: questions',
    ]);
    // The next part replaces the one before, shares no line with it, and loses none.
    expect(p.yt.part('25:00-')).toEqual({ part: '25:00-1:04:10', from: 1500, to: 3850, lines: 5 });
    expect(p.yt.lines()).toEqual(['## No words here', '## Questions', '[25:00] we work with questions', '[1:04:05] thank you', '## Nothing follows']);
    expect(p.yt.links(['we work'])).toEqual(['we work: [25:00](https://youtu.be/aircAruvnKk?t=1500)']);
    expect(p.yt.part('all')).toEqual({ part: '0:00-1:04:10', from: 0, to: 3850, lines: 11 });
    expect(p.yt.links(['we work'])).toEqual(['we work: [9:58](https://youtu.be/aircAruvnKk?t=598)']);
    // Opening the panel again ends the part too.
    p.yt.part('25:00-');
    expect((await p.opened()).lines).toBe(11);
    expect(p.yt.links(['hello'])).toEqual(['hello: [0:00](https://youtu.be/aircAruvnKk?t=0)']);
  });

  it('part: takes hours, other dashes, spaces, and an end after the end of the video', async () => {
    const p = page(talk, { length: 3850 });
    await p.opened();
    for (const [range, from, to] of [['1:04:00-1:04:10', 3840, 3850], ['64:00-64:10', 3840, 3850], [' 0:30 \u2013 0:45 ', 30, 45], ['0:30\u20140:45', 30, 45], ['1:00:00-9:00:00', 3600, 3850], ['25:00-1:04:10', 1500, 3850], ['25:00-1:04:09', 1500, 3849]] as const) expect([range, p.yt.part(range)]).toEqual([range, expect.objectContaining({ from, to })]);
    expect(p.yt.part('1:00:00-9:00:00').part).toBe('1:00:00-1:04:10');
    expect(p.yt.part('30:00-31:00')).toEqual({ part: '30:00-31:00', from: 1800, to: 1860, lines: 0 });
    expect(p.yt.lines()).toEqual([]);
  });

  it('part: refuses a wrong range with a reason, and keeps the part of before', async () => {
    const p = page(talk, { length: 3850 });
    expect(p.yt.part('10:00-25:00').error).toBe('the length is not known yet: run  await __yt.open()  first');
    await p.opened();
    p.yt.part('10:00-25:00');
    const unreadable = ['10-25', '600-1500', '10:00', '-15:00', '-', '', '10:0-25:00', '10:60-25:00', '10:00-25:60', '1:60:00-2:00:00', '1:00:60-', '10:00-1:60:00', '10:00-1:00:60', '10:00-25:00-30:00', 'x10:00-25:00', '10:00-25:00x', '10:00.5-25:00', 'ALL', undefined, null, 600, {}];
    for (const range of unreadable) expect([range, p.yt.part(range).error]).toEqual([range, `cannot read the range "${String(range)}": write it as 10:00-25:00, 1:05:00-1:20:00 or 40:00-`]);
    for (const range of ['25:00-10:00', '10:00-10:00', '1:05:00-1:04:00']) expect(p.yt.part(range).error).toBe(`the range "${range}" must end after its start`);
    for (const [range, start] of [['1:04:10-', '1:04:10'], ['2:00:00-3:00:00', '2:00:00']]) expect(p.yt.part(range).error).toBe(`the video is only 1:04:10 long, so a part cannot start at ${start}`);
    expect(p.yt.part('100:00-').error).toBe('the video is only 1:04:10 long, so a part cannot start at 1:40:00');
    // The part of before is still there, for the lines and for the links.
    expect(p.yt.lines()[0]).toBe('## The team');
    expect(p.yt.links(['we work'])).toEqual(['we work: [10:00](https://youtu.be/aircAruvnKk?t=600)']);
  });

  it('without captions, the error names the length, and a part still gives its two ends for the screens', async () => {
    for (const [p, reason] of [[page(talk, { length: 3850, button: false }), 'no captions'], [page([], { length: 3850 }), 'stayed empty'],
      [page(talk, { length: 15, button: false, ad: true, named: { identifier: 'aircAruvnKk', duration: 'PT64M10S' } }), 'no captions']] as const) {
      const answer = await p.opened();
      expect([answer.error, answer.length]).toEqual([expect.stringContaining(reason), '1:04:10']);
      expect(p.yt.part('10:00-25:00')).toEqual({ part: '10:00-25:00', from: 600, to: 1500, lines: 0 });
      expect(p.yt.part('40:00-')).toEqual({ part: '40:00-1:04:10', from: 2400, to: 3850, lines: 0 });
      expect(p.yt.part('2:00:00-').error).toBe('the video is only 1:04:10 long, so a part cannot start at 2:00:00');
    }
  });

  it('while an advertisement plays, the length is the one that the page names for this video', async () => {
    const id = 'aircAruvnKk';
    // A short advertisement before a long video, and a long one before a short video.
    for (const player of [30, 9000]) {
      const p = page(talk, { ad: true, length: player, named: { identifier: id, duration: 'PT64M10S' } });
      expect(await p.opened()).toMatchObject({ ad: true, duration: 3850, length: '1:04:10', chapters: ['0:00-10:00 Start', '10:00-25:00 The team', '25:00-1:04:10 Questions'] });
      // Each new part is compared with the whole video, not with the part of before.
      expect(p.yt.part('10:00-25:00')).toMatchObject({ lines: 3 });
      expect(p.yt.part('25:00-')).toEqual({ part: '25:00-1:04:10', from: 1500, to: 3850, lines: 5 });
      expect(p.yt.part('1:05:00-').error).toBe('the video is only 1:04:10 long, so a part cannot start at 1:05:00');
      p.video.duration = 3849;
      p.adEnds();
      expect(p.yt.part('25:00-')).toMatchObject({ to: 3849 });
    }
    for (const [duration, want] of [['PT1H4M10S', 3850], ['PT2H', 7200], ['PT90M', 5400], ['PT3900S', 3900]]) expect([duration, (await page(talk, { ad: true, length: 30, named: { identifier: id, duration: String(duration) } }).opened()).duration]).toEqual([duration, want]);
  });

  it('without a length, the last line counts, and it is never left out', async () => {
    // The page names another video, or nothing that can be read: then the lines are all that is known.
    for (const named of [{}, { identifier: 'otherVideo1', duration: 'PT2H' }, { identifier: 'aircAruvnKk', duration: 'P1D' }] as Record<string, string>[]) {
      const p = page(talk, { ad: true, length: 30, named });
      expect(await p.opened()).toMatchObject({ duration: 3846 });
      p.yt.part('10:00-25:00');
      expect(p.yt.part('1:04:05-')).toEqual({ part: '1:04:05-1:04:06', from: 3845, to: 3846, lines: 2 });
      expect(p.yt.lines()[0]).toBe('[1:04:05] thank you');
    }
    // The last chapter has one line only.
    expect(await page([chapter('One'), older('0:00', 'a'), chapter('Two'), older('30:00', 'b')], { ad: true, length: 30 }).opened()).toMatchObject({ chapters: ['0:00-30:00 One', '30:00-30:01 Two'] });
    // A stream that still runs has no end.
    expect(await page(talk, { length: Infinity }).opened()).toMatchObject({ duration: 3846 });
    expect(await page([older('0:04', 'no chapter')], { length: 60 }).opened()).toMatchObject({ length: '1:00', chapters: [] });
  });
});

describe('video-screens.js', () => {
  /** A video of 20 seconds with a new flat colour at 5 and 12 seconds. The third one is only complete at 14. */
  const vs = (over: { ad?: boolean; adAt?: number } = {}) => {
    const listeners = new Set<() => void>();
    let at = 0;
    const video = {
      muted: false, paused: false, videoWidth: 320, videoHeight: 180, pause() { this.paused = true; },
      // While an advertisement plays, the player gives the length of the advertisement.
      get duration() { return over.ad ? 3 : 20; },
      get currentTime() { return at; }, set currentTime(t: number) { at = t; if (t >= (over.adAt ?? Infinity)) over.ad = true; queueMicrotask(() => [...listeners].forEach((l) => l())); },
      addEventListener: (_: string, l: () => void) => listeners.add(l), removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    };
    const grey = () => (at < 5 ? 0 : at < 12 ? 100 : at < 14 ? 100 + (at - 11) * 30 : 220);
    const canvas = () => ({ getContext: () => ({ drawImage() {}, getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(grey()) }) }) });
    const document = { title: 'T', visibilityState: 'visible', querySelector: (q: string) => (q === '.ad-showing' ? (over.ad ? {} : null) : video), createElement: canvas };
    const window: Record<string, any> = {};
    new Function('window', 'document', fs.readFileSync(path.join(TOOLS, 'video-screens.js'), 'utf8'))(window, document);
    return { vs: window.__vs, video };
  };

  it('gives the facts without sound, and the second at which each new screen is complete', async () => {
    const p = vs();
    expect(JSON.parse(await p.vs.info())).toEqual({ duration: 20, width: 320, height: 180, ad: false, visibility: 'visible', title: 'T' });
    expect([p.video.muted, p.video.paused]).toEqual([true, true]);
    p.vs.scenes(0, 20);
    expect(JSON.parse(await p.vs.wait(5))).toMatchObject({ done: true, err: null, screens: 3 });
    // 12 is the last part of the change, and 15 is the first look at which the picture stands still again.
    expect(JSON.parse(p.vs.times())).toEqual([0, 6, 15]);
  });

  it('does not look at an advertisement', async () => {
    const p = vs({ ad: true });
    // The player gives 3 seconds, the length of the advertisement: that is no length of the video.
    expect(JSON.parse(await p.vs.info())).toMatchObject({ ad: true, duration: null });
    p.vs.scenes(0, 20);
    expect(JSON.parse(await p.vs.wait(5))).toMatchObject({ done: false, err: 'Error: an advertisement is playing' });
  });

  it('one part: only its own screens, and an advertisement never makes it look finished (TCK-2164)', async () => {
    const look = async (from: number, to: number, over = {}) => {
      const p = vs(over);
      p.vs.scenes(from, to);
      return { ...JSON.parse(await p.vs.wait(5)), times: JSON.parse(p.vs.times()) };
    };
    // Each wait takes a real second, so the cases run at the same time.
    const [whole, end, ...ads] = await Promise.all([look(10, 16), look(18, 900), look(10, 16, { ad: true }), look(10, 16, { adAt: 12 }), look(10, 16, { adAt: 15 })]);
    expect(whole).toMatchObject({ done: true, err: null, t: 15, times: [10, 15] });
    expect(end).toMatchObject({ done: true, err: null, t: 19 });
    // The part starts after the length of the advertisement: before, this was "done" with no screen. An advertisement
    // can also start with a jump, and with the last one: its picture is no screen of the video.
    for (const ad of ads) expect(ad).toMatchObject({ done: false, err: 'Error: an advertisement is playing' });
    expect(ads.map((a) => a.times)).toEqual([[], [10], [10]]);
  });
});

describe('video-screens.js: subtitles that are drawn in the picture (TCK-2195)', () => {
  type Line = { from: number; fromX: number; toX: number; fromY?: number; rgb?: [number, number, number] };
  const WHITE: [number, number, number] = [255, 255, 255];
  const YELLOW: [number, number, number] = [250, 220, 40];
  /** A video of 400 x 200. Each entry paints the columns fromX..toX of the subtitle area from its second on. */
  const page = (lines: Line[], over: { ad?: boolean; adAt?: number; length?: number } = {}) => {
    const listeners = new Set<() => void>();
    let at = 0;
    const video = {
      muted: false, paused: false, videoWidth: 400, videoHeight: 200, pause() { this.paused = true; },
      get duration() { return over.length ?? 12; },
      get currentTime() { return at; }, set currentTime(t: number) { at = t; if (t >= (over.adAt ?? Infinity)) over.ad = true; queueMicrotask(() => [...listeners].forEach((l) => l())); },
      addEventListener: (_: string, l: () => void) => listeners.add(l), removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    };
    const areas: number[][] = [];
    const drawn: { text?: string; second?: number; box?: number[] }[] = [];
    const element = () => ({
      style: {}, width: 0, height: 0, id: '', replaceChildren() {},
      getContext: () => {
        let second = -1;
        return {
          scale() {}, fillRect() {},
          fillText: (text: string) => drawn.push({ text }),
          drawImage: (...a: any[]) => { if (a[0] === video) { second = at; areas.push(a.slice(1)); } else drawn.push({ second: a[0].second, box: a.slice(1) }); },
          getImageData(this: any, _x: number, _y: number, w: number, h: number) {
            const line = [...lines].reverse().find((l) => second >= l.from);
            const data = new Uint8ClampedArray(w * h * 4);
            if (line) for (let y = line.fromY ?? 0; y < h; y++) for (let x = line.fromX; x < line.toX; x++) data.set([...(line.rgb ?? WHITE), 255], (y * w + x) * 4);
            return { data };
          },
        };
      },
      get second() { return at; },
    });
    // A kept canvas remembers the second of its picture, so a sheet can say which strips it drew.
    const canvas = () => { const e = element(); let second = -1; const get = e.getContext; return Object.defineProperties(e, { second: { get: () => second, configurable: true }, getContext: { value: () => { const g = get(); const draw = g.drawImage; g.drawImage = (...a: any[]) => { if (a[0] === video) second = at; draw(...a); }; return g; } } }); };
    const document = {
      title: 'T', visibilityState: 'visible', documentElement: { appendChild() {} }, getElementById: () => null,
      querySelector: (q: string) => (q === '.ad-showing' ? (over.ad ? {} : null) : video), createElement: canvas,
    };
    const window: Record<string, any> = { devicePixelRatio: 1 };
    new Function('window', 'document', fs.readFileSync(path.join(TOOLS, 'video-screens.js'), 'utf8'))(window, document);
    return { vs: window.__vs, video, areas, drawn };
  };
  const read = async (p: ReturnType<typeof page>, ...args: [number, number, object?]) => {
    expect(p.vs.subtitles(...args)).toBe('started');
    return JSON.parse(await p.vs.wait(5));
  };
  const kept = (p: ReturnType<typeof page>) => {
    p.drawn.length = 0;
    const answer = JSON.parse(p.vs.sheet(0));
    return { answer, seconds: p.drawn.filter((d) => d.text !== undefined).map((d) => d.text) };
  };
  beforeEach(() => { vi.stubGlobal('innerWidth', 1200); vi.stubGlobal('innerHeight', 720); });
  afterEach(() => { vi.unstubAllGlobals(); });

  // Seconds 0-2 show nothing, then one line, another line, and the same line in yellow.
  const film: Line[] = [{ from: 2, fromX: 0, toX: 72 }, { from: 5, fromX: 120, toX: 200 }, { from: 8, fromX: 120, toX: 200, rgb: YELLOW }];

  it('keeps one strip each time the white text changes, without sound, from the bottom of the frame', async () => {
    const p = page(film);
    expect(await read(p, 0, 12)).toMatchObject({ done: true, err: null, strips: 4 });
    expect([p.video.muted, p.video.paused]).toEqual([true, true]);
    // The part of the frame, and then the whole strip that it fills.
    expect(p.areas[0].map(Math.round)).toEqual([56, 160, 288, 28, 0, 0, 288, 28]);
    // At 8 the line turns yellow: for white text that line is gone, so this is a change too.
    expect(kept(p)).toEqual({ answer: { start: 0, next: 4, total: 4 }, seconds: ['0', '2.1', '5.6', '8.4'] });
  });

  it('reads yellow text in an area that the caller chooses', async () => {
    const p = page(film);
    expect(await read(p, 0, 12, { x: 0.25, y: 0.5, w: 0.5, h: 0.2, color: 'yellow', step: 1 })).toMatchObject({ done: true, err: null });
    expect(p.areas[0].map(Math.round)).toEqual([100, 100, 200, 40, 0, 0, 200, 40]);
    expect(kept(p).seconds).toEqual(['0', '8']);
  });

  it('a change of a few pixels is not a new line', async () => {
    const p = page([{ from: 0, fromX: 0, toX: 72 }, { from: 3, fromX: 0, toX: 80 }, { from: 6, fromX: 0, toX: 140 }]);
    await read(p, 0, 12, { step: 1 });
    expect(kept(p).seconds).toEqual(['0', '6']);
    // 7 sampled pixels more than nothing are dust on the picture, and 14 more are letters.
    const dust = page([{ from: 3, fromX: 0, toX: 4 }, { from: 6, fromX: 0, toX: 12 }]);
    await read(dust, 0, 12, { step: 1 });
    expect(kept(dust).seconds).toEqual(['0', '6']);
    // The share is of the longer line: 56 of 245 pixels gone is the same line, although 56 is much of the 189 left.
    const shorter = page([{ from: 0, fromX: 0, toX: 140 }, { from: 3, fromX: 0, toX: 108 }]);
    await read(shorter, 0, 12, { step: 1 });
    expect(kept(shorter).seconds).toEqual(['0']);
  });

  it('only white text is white, and only yellow text is yellow', async () => {
    const all = (from: number, rgb: [number, number, number]) => ({ from, fromX: 0, toX: 72, rgb });
    const grey = page([all(3, [200, 200, 200]), all(6, [232, 232, 232]), all(9, [233, 233, 233])]);
    await read(grey, 0, 12, { step: 1 });
    expect(kept(grey).seconds).toEqual(['0', '9']);
    // Green, orange and a pale yellow with much blue.
    const other = page([all(2, [60, 220, 40]), all(4, [250, 150, 40]), all(6, [250, 220, 140]), all(8, YELLOW)]);
    await read(other, 0, 12, { step: 1, color: 'yellow' });
    expect(kept(other).seconds).toEqual(['0', '8']);
  });

  it('sees a line that is only in the lower half of the area', async () => {
    const p = page([{ from: 3, fromX: 0, toX: 72, fromY: 14 }]);
    await read(p, 0, 12, { step: 1 });
    expect(kept(p).seconds).toEqual(['0', '3']);
  });

  it('compares each look with the look before it, not with the last kept strip', async () => {
    // 35, 29 and 23 columns: each step is small, and the two steps together are not.
    const p = page([{ from: 0, fromX: 0, toX: 140 }, { from: 3, fromX: 0, toX: 116 }, { from: 6, fromX: 0, toX: 92 }]);
    await read(p, 0, 12, { step: 1 });
    expect(kept(p).seconds).toEqual(['0']);
  });

  it('reads one part, and stops at the end of the video', async () => {
    const p = page(film, { length: 7 });
    expect(await read(p, 4, 900, { step: 1 })).toMatchObject({ done: true, t: 6 });
    expect(kept(p).seconds).toEqual(['4', '5']);
  });

  it('an advertisement is an error, before the look and after the jump, and its picture is no strip', async () => {
    const before = page(film, { ad: true, length: 3 });
    expect(await read(before, 10, 16)).toMatchObject({ done: false, err: 'Error: an advertisement is playing', strips: 0, t: 10 });
    const jump = page(film, { adAt: 2 });
    expect(await read(jump, 0, 12, { step: 1 })).toMatchObject({ done: false, err: 'Error: an advertisement is playing', strips: 1 });
  });

  it('a run after an advertisement starts again without the error', async () => {
    const over = { ad: true };
    const p = page(film, over);
    expect(await read(p, 0, 12, { step: 1 })).toMatchObject({ done: false, err: 'Error: an advertisement is playing' });
    over.ad = false;
    expect(await read(p, 0, 12, { step: 1 })).toMatchObject({ done: true, err: null, strips: 4 });
  });

  it('a sheet of the usual size shows 72 strips, each at its own place in the window', async () => {
    // A new line at each second of 100: the line changes its side every time.
    const many = Array.from({ length: 100 }, (_, i) => ({ from: i, fromX: i % 2 ? 0 : 144, toX: i % 2 ? 72 : 216 }));
    const p = page(many, { length: 100 });
    expect(await read(p, 0, 100, { step: 1 })).toMatchObject({ done: true, strips: 100 });
    const show = (start: number) => {
      p.drawn.length = 0;
      const answer = JSON.parse(p.vs.sheet(start));
      return { answer, pictures: p.drawn.filter((d) => d.box), seconds: p.drawn.filter((d) => d.text !== undefined).map((d) => Number(d.text)) };
    };
    const first = show(0);
    expect(first.answer).toEqual({ start: 0, next: 72, total: 100 });
    expect(first.seconds).toEqual(Array.from({ length: 72 }, (_, i) => i));
    const places = first.pictures.map((d) => d.box!);
    expect(new Set(places.map(([x, y]) => `${x},${y}`)).size).toBe(72);
    // The window is 1200 x 720. A strip of 288 x 28 keeps its shape, and no strip covers the next one.
    for (const [x, y, w, h] of places) {
      expect([x >= 0 && x + w <= 1200, y >= 0 && y + h <= 720, w > 200, h <= 720 / 18]).toEqual([true, true, true, true]);
      expect(w / h).toBeCloseTo(288 / 28);
    }
    expect([...new Set(places.map(([x]) => x))]).toHaveLength(4);
    // A tall area: then the height of the row is the limit, not the width of the column.
    await read(p, 0, 4, { step: 1, h: 0.5 });
    expect(show(0).pictures.map((d) => d.box![3] <= 720 / 18)).toEqual([true, true, true, true]);
    await read(p, 0, 100, { step: 1 });
    const second = show(72);
    expect(second.answer).toEqual({ start: 72, next: 100, total: 100 });
    expect(second.seconds).toEqual(Array.from({ length: 28 }, (_, i) => 72 + i));
  });

  it('a second run starts with no strip of the first one, and refuses another colour', async () => {
    const p = page(film);
    await read(p, 0, 12, { step: 1 });
    await read(p, 0, 2, { step: 1 });
    expect(kept(p).answer).toEqual({ start: 0, next: 1, total: 1 });
    expect(() => p.vs.subtitles(0, 12, { color: 'red' })).toThrow("color is 'white' or 'yellow'");
  });

  it('grid still shows the whole frames at the seconds that the caller names', async () => {
    const p = page(film);
    expect(await p.vs.grid([1, 9])).toBe('shown 2');
    expect(p.drawn.filter((d) => d.text !== undefined).map((d) => d.text)).toEqual(['1', '9']);
  });

  it('a sheet goes on where the one before ended', async () => {
    const p = page(film);
    await read(p, 0, 12, { step: 1 });
    expect(JSON.parse(p.vs.sheet(0, 1, 3))).toEqual({ start: 0, next: 3, total: 4 });
    p.drawn.length = 0;
    expect(JSON.parse(p.vs.sheet(3, 1, 3))).toEqual({ start: 3, next: 4, total: 4 });
    expect(p.drawn.filter((d) => d.text !== undefined).map((d) => d.text)).toEqual(['8']);
  });
});

describe('the video tools and YouTube (AC6)', () => {
  it('no tool asks a private address of YouTube, downloads a video, or gives itself another name', () => {
    const skills = path.join(TOOLS, '..', '..');
    for (const f of [...fs.readdirSync(TOOLS).map((x) => path.join(TOOLS, x)), ...fs.readdirSync(skills).filter((x) => x.endsWith('.md')).map((x) => path.join(skills, x))]) {
      const source = fs.readFileSync(f, 'utf8');
      for (const bad of [/youtubei/i, /timedtext/i, /innertube/i, /User-Agent/i, /yt-dlp/i, /\b(?:ANDROID|IOS|TVHTML5|MWEB|clientName)\b/, /\bfetch\s*\(/, /XMLHttpRequest/, /https?\.request/, /node:https?['"]|undici/]) expect([f, String(bad), bad.test(source)]).toEqual([f, String(bad), false]);
    }
  });

  it('each skill that opens a YouTube video mutes it first, in the way that works', () => {
    // The page keeps this setting per site, so it is made on youtube.com, before the video opens.
    const step = [
      '1. Open `https://www.youtube.com/robots.txt` and run this with the JavaScript tool. It mutes YouTube in this tab only:', '',
      '   ```js', "   sessionStorage.setItem('yt-player-volume', JSON.stringify({", '     data: JSON.stringify({ volume: 100, muted: true }), creation: Date.now() }))', '   ```', '',
      '2. Open the video in the same tab. Run the whole text of `~/.claude/noesis/tools/youtube-transcript.js` with the JavaScript tool',
    ].join('\n');
    const skills = path.join(TOOLS, '..', '..');
    const using = fs.readdirSync(skills).filter((f) => f.endsWith('.md') && fs.readFileSync(path.join(skills, f), 'utf8').includes('youtube-transcript.js'));
    expect(using).toEqual(expect.arrayContaining(['noesis-video-slides-note.md', 'noesis-video-to-note.md']));
    for (const f of using) expect(fs.readFileSync(path.join(skills, f), 'utf8'), f).toContain(step);
    for (const f of ['youtube-transcript.js', 'video-screens.js']) expect(fs.readFileSync(path.join(TOOLS, f), 'utf8'), f).toMatch(/\.muted = true/);
  });

  it('the skills keep the captions of a YouTube video out of the note', () => {
    const text = (f: string) => fs.readFileSync(path.join(TOOLS, '..', '..', f), 'utf8');
    const slidesNote = text('noesis-video-slides-note.md');
    expect(slidesNote).toContain('   | YouTube | the player of Noesis, which stands on the slide | none: the player speaks them |');
    expect(slidesNote).toContain('Never copy a slide or the captions of a YouTube video into the note. At most one short quote in the whole note, under 15 words.');
    expect(slidesNote).toContain('2. Search the note for six words in a row that are the same as in the captions, and write them in your own words.');
    expect(text('noesis-video-to-note.md')).toContain('1. **Never download a YouTube video,** and never copy its captions into the note.');
    expect(text('noesis-video-to-note.md')).toContain('4. **The full words stay in the work folder.** The note says things in your own words, and quotes only short phrases.');
  });

  it('the skills forbid the download, and name what to install', () => {
    for (const f of ['noesis-video-slides-note.md', 'noesis-video-to-note.md']) {
      const text = fs.readFileSync(path.join(TOOLS, '..', '..', f), 'utf8');
      for (const part of ['**Never download a YouTube video', 'https://claude.com/chrome', '`claude --chrome`', '`brew install ffmpeg` on a Mac, `winget install Gyan.FFmpeg` on Windows']) expect([f, part, text.includes(part)]).toEqual([f, part, true]);
    }
  });

  it('video-frames.mjs passes its own test, and names what to install', () => {
    const source = fs.readFileSync(path.join(TOOLS, 'video-frames.mjs'), 'utf8');
    expect(source).toContain("console.error('  Windows: winget install Gyan.FFmpeg      macOS: brew install ffmpeg');");
    const own = spawnSync(process.execPath, [path.join(TOOLS, 'video-frames.mjs'), '--selftest'], { encoding: 'utf8' });
    expect([own.status, own.stdout.includes('FAIL')]).toEqual([0, false]);
    const none = spawnSync(process.execPath, [path.join(TOOLS, 'video-frames.mjs'), __filename], { encoding: 'utf8', env: { ...process.env, PATH: '', FFMPEG: '', FFPROBE: '' } });
    if (none.status === 3) expect(none.stdout + none.stderr).toMatch(/brew install ffmpeg|winget install/);
  }, 60_000);
});
