#!/usr/bin/env node
// Fills the places of a slide-by-slide video note: the players, the slides' pictures, the author's words.
// Used by /noesis-video-slides-note.
//
//   node video-slides-note.mjs players <note.md>
//   node video-slides-note.mjs fill <note.md> --transcript <file> [--fix "wrong=>right"]... [--dry-run]
//   node video-slides-note.mjs slides <note.md> --uploaded <file>
//   node video-slides-note.mjs stats <note.md>
//   node video-slides-note.mjs lines <subtitles> [--range 10:00-25:00]
//
// The note marks each place with a slot. A command replaces only what is inside a slot, so it can run
// again after a change. An empty slot shows nothing on the page:
//
//   <!-- slides video=https://youtu.be/VIDEOID -->        (once, near the start of the note)
//   ### Slide 3: What the next model removed (1:13-1:51)  (the part of the video about this slide)
//   <!-- slide 1:49 -->                                   (the second when the slide is complete)
//   <!-- /slide -->
//   <!-- words 1:33-1:51 -->                              (the sentences that explain it)
//   <!-- /words -->
//
// `players` writes Noesis's player line into each slide slot. The player shows the slide at its
// second and plays the part of the heading above it:
//   ![Slide 3: What the next model removed](https://youtu.be/VIDEOID?t=109&start=73&end=111)
//
// `fill` puts the author's words in, only for a video that the user has as a file: from its subtitles (.srt or .vtt),
// or from lines like "[01:23] text". It refuses a note about a YouTube video: there the words stay in the player.
//
// `slides` puts the user's own pictures in, for a video they have as a file. Each file name holds the
// video's time ("1-49.png"). The --uploaded file holds the lines that mcp__noesis__upload_note_image
// returned. Each picture goes to the slide slot whose time is nearest, in place of the player.
//
// `lines` prints the words of a subtitle file as "[m:ss] text", with --range only the ones of one part. A line belongs
// to the part in which it starts. `fill --transcript` can read this output too.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clock, parseRange, seconds } from './video-range.mjs';

export { clock, seconds };

const SLOT = /<!-- words (\d[\d:]*)-(\d[\d:]*) -->\n([\s\S]*?)<!-- \/words -->/g;
const LABEL = "*The author's words:*";
const PARAGRAPH_WORDS = 60;

const RANGE = /^(\d[\d:]*[.,]?\d*)\s*-->/;
const STAMP = /^(\[?)(\d{1,2}(?::\d{2}){1,2})\]?(?:\s+|$)(.*)$/;
const CAPTION_TAG = /<\/?(?:c|i|b|u|v|lang|ruby|rt|font)\b[^>]*>|<\d[\d:.]*>|\{\\an?\d+\}/gi;

// The time that YouTube's panel also copies for screen readers: "1 minute, 5 seconds", "1 分鐘 5 秒".
// Null for other text.
const UNITS = [[3600, 'hours?|小時|小时|時間|시간'], [60, 'minutes?|分鐘|分钟|分|분'], [1, 'seconds?|秒鐘|秒钟|秒|초']];
const SPOKEN = new RegExp(`(\\d+)\\s*(?:${UNITS.map(([, names]) => `(${names})`).join('|')})(?:[,、]?\\s*|$)`, 'giy');
function spokenSeconds(s) {
  let sum = 0, at = 0;
  for (const m of s.matchAll(SPOKEN)) {
    sum += Number(m[1]) * UNITS[m.slice(2).findIndex(Boolean)][0];
    at = m.index + m[0].length;
  }
  return at > 0 && at === s.length ? sum : null;
}

const ENTITIES = { lt: '<', gt: '>', amp: '&', nbsp: ' ', quot: '"', '#39': "'" };

// An .srt or .vtt file: a line with "-->" starts a caption, and an empty line ends it. A line that holds
// only a space does not: YouTube's automatic captions have one inside a caption.
function blockCues(lines) {
  const cues = [];
  let cur = null;
  lines.forEach((line, i) => {
    const s = line.trim();
    const m = s.match(RANGE);
    if (m) { cur = { t: seconds(m[1]), lines: [] }; cues.push(cur); }
    else if (!line || (/^\d+$/.test(s) && RANGE.test(lines[i + 1]?.trim() ?? ''))) cur = null; // or the next caption's number
    else if (s && cur) cur.lines.push(s.replace(CAPTION_TAG, '').replace(/&(lt|gt|amp|nbsp|quot|#39);/g, (_, name) => ENTITIES[name]).trim());
  });
  // Rolling captions (YouTube's automatic ones) show the line before again above each new line.
  const again = cues.map((c, i) => i > 0 && c.lines.length > 0 && c.lines[0] === cues[i - 1].lines.at(-1));
  if (again.filter(Boolean).length * 2 > cues.length) cues.forEach((c, i) => { if (again[i]) c.lines = c.lines.slice(1); });
  return cues;
}

// YouTube's panel: a time on its own line, then one line of text. A chapter's title stands before the
// time of its first caption, so it looks like a second line of the caption before it.
function panelCues(all, titles) {
  const lines = all.filter(Boolean);
  const alone = (s) => { const m = s?.match(STAMP); return m && !m[3] ? seconds(m[2]) : null; };
  // nextTime[i]: the next time that stands alone after line i. At the end: Infinity, or -1 after the last line.
  const nextTime = [];
  for (let i = lines.length - 1, next = null; i >= 0; i--) {
    nextTime[i] = next ?? (i + 1 < lines.length ? Infinity : -1);
    next = alone(lines[i]) ?? next;
  }
  const cues = [];
  let cur = null;
  lines.forEach((s, i) => {
    const t = alone(s);
    if (t !== null) {
      // After a time with no text yet, this time is a caption's words ("10:45") unless it stands in the
      // order of the times: then the caption before it is empty.
      // Two captions can be in the same second.
      if (!cur || cur.lines.length || (t >= cur.t && t <= nextTime[i])) {
        cur = { t, lines: [] };
        cues.push(cur);
        return;
      }
    }
    if (cur && !(!cur.lines.length && spokenSeconds(s) === cur.t)) cur.lines.push(s);
  });
  const more = cues.filter((c) => c.lines.length > 1);
  if (more.length * 5 <= cues.length) for (const c of more) titles.push(...c.lines.splice(1));
  else cues.twoLines = more.length;
  return cues;
}

// "[01:23] text" or "1:23 text": the time and the text on one line, and perhaps more lines of text.
function inlineCues(lines, bracket) {
  const cues = [];
  for (const s of lines) {
    const m = s.match(STAMP);
    if (m && (!bracket || m[1])) cues.push({ t: seconds(m[2]), lines: [m[3]] });
    else if (s && cues.length) cues.at(-1).lines.push(s);
  }
  return cues;
}

// { cues: [{ t, text }] sorted by time, titles: the chapter titles that were left out }.
export function readTranscript(raw) {
  const rawLines = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const lines = rawLines.map((l) => l.trim());
  const titles = [];
  const stamps = lines.map((l) => l.match(STAMP)).filter(Boolean);
  const most = (list) => list.length * 2 > stamps.length;
  let cues;
  if (lines.some((l) => RANGE.test(l))) cues = blockCues(rawLines);
  else if (most(stamps.filter((m) => !m[3]))) cues = panelCues(lines, titles);
  else cues = inlineCues(lines, most(stamps.filter((m) => m[1])));
  return {
    cues: cues.map((c) => ({ t: c.t, text: c.lines.join(' ').replace(/\s+/g, ' ').trim() })).filter((c) => c.text).sort((a, b) => a.t - b.t),
    titles,
    twoLines: cues.twoLines ?? 0,
  };
}
export const parseCues = (raw) => readTranscript(raw).cues;

/** The words of a subtitle file as lines "[m:ss] text", or only the ones of a part such as "10:00-25:00". */
export function transcriptLines(raw, range = 'all') {
  const cues = parseCues(raw);
  if (!cues.length) throw new Error('no line with a time was found in the file');
  const { from, to } = parseRange(range);
  const last = cues.at(-1).t;
  if (from > last) throw new Error(`the last words are at ${clock(last)}, so no words come after ${clock(from)}`);
  return cues.filter((c) => c.t >= from && c.t < to).map((c) => `[${clock(c.t)}] ${c.text}`);
}

// Joins the caption lines of one part into paragraphs. A paragraph ends where another person starts to
// speak (">>"), or at the end of a sentence after PARAGRAPH_WORDS words.
export function paragraphs(cues) {
  const out = [];
  let p = null;
  const close = () => { if (p && p.words.length) out.push({ t: p.t, text: p.words.join(' ') }); p = null; };
  for (const c of cues) {
    for (const w of c.text.replace(/(^|\s)>>\s*/g, '$1>> ').split(' ')) {
      if (!w) continue;
      if (w === '>>') { close(); continue; }
      if (/^\[(music|applause|laughter)\]$/i.test(w)) continue;
      if (!p) p = { t: c.t, words: [] };
      p.words.push(w);
      if (p.words.length >= PARAGRAPH_WORDS && /[.?!]["')\]]*$/.test(w)) close();
    }
  }
  close();
  return out;
}

const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/([*_`[\]])/g, '\\$1');

function videoLink(note) {
  const m = note.match(VIDEO);
  if (!m) return (t) => `**${clock(t)}**`;
  const join = m[1].includes('?') ? '&' : '?';
  return (t) => `**[${clock(t)}](${m[1]}${join}t=${Math.floor(t)})**`;
}

export function fill(note, transcript, fixes = []) {
  if (YOUTUBE.test(note.match(VIDEO)?.[1] ?? '')) throw new Error('this note is about a YouTube video. Its words stay in the player: do not copy them into the note.');
  const { cues, titles, twoLines } = readTranscript(transcript);
  if (!cues.length) throw new Error('no line with a time was found in the transcript file');
  const link = videoLink(note);
  const used = new Set();
  const parts = [];
  const text = note.replace(SLOT, (all, from, to) => {
    const a = seconds(from), b = seconds(to);
    const mine = cues.filter((c) => c.t >= a && c.t < b);
    mine.forEach((c) => used.add(c));
    const body = paragraphs(mine).map((p) => {
      let s = p.text;
      for (const [bad, good] of fixes) s = s.replaceAll(bad, good);
      return `> ${link(p.t)} ${escapeText(s)}`;
    });
    parts.push({ from, to, cues: mine.length });
    return `<!-- words ${from}-${to} -->\n${body.length ? `${LABEL}\n\n${body.join('\n>\n')}\n\n` : ''}<!-- /words -->`;
  });
  if (!parts.length) throw new Error('the note has no <!-- words m:ss-m:ss --> slot');
  return { text, parts, titles, twoLines, unused: cues.filter((c) => !used.has(c)) };
}

const VIDEO = /<!-- (?:slides|watch-along) video=(\S+) -->/;
const YOUTUBE = /(?:^|[/.])(?:youtube(?:-nocookie)?\.com|youtu\.be)(?:\/|$)/i;
const SLIDE = /<!-- slide (\d[\d:]*) -->\n([\s\S]*?)<!-- \/slide -->/g;

// The time in a file name: "f03_01m49.0s.png" (video-frames.mjs), "1-49.png", "01.49 frame.png",
// "1_02_03.png". Null when there is none.
export function timeInName(name) {
  const frame = name.match(/(?<!\d)(\d{1,3})m(\d{2}(?:\.\d+)?)s/);
  if (frame) return Number(frame[1]) * 60 + Number(frame[2]);
  if (/\d{4}[-_.]\d{2}[-_.]\d{2}/.test(name)) return null; // a date: "Screenshot 2026-12-27 at 3.25.10 PM.png"
  const m = name.match(/(?<!\d)(\d{1,2})[-_.:](\d{2})(?:[-_.:](\d{2}))?(?!\d)/);
  return m ? seconds(m.slice(1).filter(Boolean).join(':')) : null;
}

const HEADING = /^###\s+(.*)$/gm;
const PART = /^(.*?)\s*\((\d[\d:]*)\s*[-\u2013]\s*(\d[\d:]*)\)\s*$/;

// Writes the player line into each slide slot. A slot that holds the user's own picture stays.
export function players(note) {
  const video = note.match(VIDEO);
  const id = video && /(?:youtu\.be\/|[?&]v=)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/.exec(video[1])?.[1];
  if (!id) throw new Error('the note has no <!-- slides video=https://youtu.be/VIDEOID --> line');
  const headings = [...note.matchAll(HEADING)].map((m) => ({ at: m.index, text: m[1] }));
  const done = [];
  const text = note.replace(SLIDE, (all, at, body, index) => {
    if (body.includes('/api/note-images/')) return all;
    // The heading directly above the slot, never an earlier one: that would play another slide's part.
    const m = headings.filter((h) => h.at < index).pop()?.text.match(PART);
    if (!m) throw new Error(`the slot <!-- slide ${at} --> has no heading with a time range above it`);
    const part = { title: m[1], from: seconds(m[2]), to: seconds(m[3]) };
    if (part.to <= part.from) throw new Error(`the heading above <!-- slide ${at} --> has a time range that ends before it starts`);
    const t = seconds(at);
    done.push(at);
    return `<!-- slide ${at} -->\n![${part.title.replace(/[[\]\\]/g, '\\$&')}](https://youtu.be/${id}?t=${t}&start=${part.from}&end=${part.to})\n\n<!-- /slide -->`;
  });
  if (!done.length && !SLIDE.test(note)) throw new Error('the note has no <!-- slide m:ss --> slot');
  return { text, done };
}

export function slides(note, uploaded) {
  const slots = [...note.matchAll(SLIDE)].map((m) => ({ t: seconds(m[1]), pics: [] }));
  if (!slots.length) throw new Error('the note has no <!-- slide m:ss --> slot');
  const noTime = [];
  let placed = 0;
  for (const m of uploaded.matchAll(/!\[([^\]]*)\]\((\S+)\)/g)) {
    const t = timeInName(m[1]);
    if (t === null) { noTime.push(m[1]); continue; }
    const best = slots.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
    best.pics.push({ t, src: m[2] });
    placed++;
  }
  if (!placed) throw new Error('no picture with a time in its name was found');
  let i = 0;
  const text = note.replace(SLIDE, (all, at) => {
    const pics = slots[i++].pics.sort((a, b) => a.t - b.t);
    if (!pics.length) return all;
    return `<!-- slide ${at} -->\n${pics.map((p) => `![The slide at ${clock(p.t)}](${p.src})\n`).join('\n')}\n<!-- /slide -->`;
  });
  return { text, placed, noTime, empty: slots.filter((s) => !s.pics.length).map((s) => clock(s.t)) };
}

const count = (s) => (s.match(/[A-Za-z0-9\u00C0-\u024F][\w'’.-]*|[\u3040-\u30FF\u3400-\u9FFF]/g) || []).length;

// Words of the author against words of explanation. Frontmatter, headings, code fences, links' addresses
// and the sources count for neither.
export function stats(note) {
  let words = 0, slots = 0, filled = 0;
  let rest = note.replace(/^---\n[\s\S]*?\n---\n/, '').replace(SLOT, (all, f, t, body) => {
    slots++;
    if (body.trim()) { filled++; words += count(body.replace(LABEL, '').replace(/\]\([^)]*\)/g, ']')); }
    return '';
  });
  rest = rest.replace(/^## Sources[\s\S]*?(?=^## |(?![\s\S]))/m, '').replace(/<details>\s*<summary>Sources<\/summary>[\s\S]*?<\/details>/, '').replace(/^```[\s\S]*?^```/gm, '')
    .replace(/<!--[\s\S]*?-->/g, '').replace(/^#.*$/gm, '').replace(/\]\([^)]*\)/g, ']').replace(/<[^>]+>/g, ' ');
  const explanation = count(rest);
  const share = words + explanation ? Math.round((100 * words) / (words + explanation)) : 0;
  return { slots, filled, words, explanation, share };
}

function main(argv) {
  const [verb, file] = argv;
  if (!['players', 'fill', 'slides', 'stats', 'lines'].includes(verb) || !file) {
    console.log('usage: video-slides-note.mjs players <note.md> | fill <note.md> --transcript <file> [--fix "wrong=>right"]... [--dry-run] | slides <note.md> --uploaded <file> | stats <note.md> | lines <subtitles> [--range 10:00-25:00]');
    process.exit(2);
  }
  if (verb === 'lines') {
    // Anything else is refused: a range that got lost would print the words of the whole video.
    const rest = argv.slice(2).flatMap((a) => (a.startsWith('--range=') ? ['--range', a.slice(8)] : [a]));
    if (rest.length && (rest[0] !== '--range' || rest.length !== 2)) throw new Error('lines takes only --range <from>-<to>, for example --range 10:00-25:00');
    const lines = transcriptLines(fs.readFileSync(file, 'utf8'), rest.length ? rest[1] : 'all');
    console.log(lines.length ? lines.join('\n') : '(no words in this part)');
    return;
  }
  let note = fs.readFileSync(file, 'utf8');
  if (verb === 'fill') {
    const at = argv.indexOf('--transcript');
    if (at < 0 || !argv[at + 1]) throw new Error('--transcript <file> is missing');
    const fixes = argv.flatMap((a, i) => (argv[i - 1] === '--fix' ? [a.split('=>')] : []));
    if (fixes.some((f) => f.length !== 2 || !f[0])) throw new Error('--fix needs "wrong=>right"');
    const crlf = note.includes('\r\n');
    const r = fill(note.replace(/\r\n/g, '\n'), fs.readFileSync(argv[at + 1], 'utf8'), fixes);
    note = r.text;
    for (const p of r.parts) console.log(`${p.from}-${p.to}: ${p.cues} caption lines`);
    if (r.twoLines) console.log(`CHECK: ${r.twoLines} captions have a second line, and all of them were kept. Look for chapter titles between the author's words.`);
    if (r.titles.length) console.log(`LEFT OUT as chapter titles: ${r.titles.join(' | ')}`);
    if (r.unused.length) console.log(`NOT PLACED: ${r.unused.length} lines are outside every part, the first at ${clock(r.unused[0].t)}`);
    if (!argv.includes('--dry-run')) fs.writeFileSync(file, crlf ? note.replace(/\n/g, '\r\n') : note);
  }
  if (verb === 'players') {
    const crlf = note.includes('\r\n');
    const r = players(note.replace(/\r\n/g, '\n'));
    note = r.text;
    fs.writeFileSync(file, crlf ? note.replace(/\n/g, '\r\n') : note);
    console.log(`players written: ${r.done.length}`);
  }
  if (verb === 'slides') {
    const at = argv.indexOf('--uploaded');
    if (at < 0 || !argv[at + 1]) throw new Error('--uploaded <file> is missing');
    const crlf = note.includes('\r\n');
    const r = slides(note.replace(/\r\n/g, '\n'), fs.readFileSync(argv[at + 1], 'utf8'));
    note = r.text;
    fs.writeFileSync(file, crlf ? note.replace(/\n/g, '\r\n') : note);
    console.log(`pictures placed: ${r.placed}${r.noTime.length ? ` | no time in the name: ${r.noTime.join(', ')}` : ''}${r.empty.length ? ` | slides without a picture: ${r.empty.join(', ')}` : ''}`);
  }
  const s = stats(note.replace(/\r\n/g, '\n'));
  console.log(`parts filled: ${s.filled} of ${s.slots} | author's words: ${s.words} | explanation: ${s.explanation} | author's share: ${s.share}%`);
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(here)) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(`ERROR: ${e.message}`); process.exit(1); }
}
