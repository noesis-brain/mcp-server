// One part of a video, written as "10:00-25:00". video-frames.mjs and video-slides-note.mjs use this file.
// youtube-transcript.js runs in a web page and cannot import it, so it holds the same rules (a test compares the two).
// It runs nothing when it is imported.

/** "1:05:00", "65:00" or "01:05,5" in seconds. */
export const seconds = (s) => s.replace(',', '.').split(':').reduce((a, p) => a * 60 + Number(p), 0);

/** Seconds as "m:ss", from one hour on as "h:mm:ss". */
export const clock = (t) => {
  const s = Math.floor(t), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};

const RANGE = /^(\d+:[0-5]\d|\d+:[0-5]\d:[0-5]\d)\s*[-\u2013\u2014]\s*(\d+:[0-5]\d|\d+:[0-5]\d:[0-5]\d)?$/;

/**
 * { from, to } in seconds. "40:00-" goes to the end, and "all" is the whole video. An end after `length`, the end of the
 * video, becomes the end. Throws an Error that says what is wrong.
 */
export function parseRange(range, length = Infinity) {
  const text = String(range).trim();
  if (text === 'all') return { from: 0, to: length };
  const m = text.match(RANGE);
  if (!m) throw new Error(`cannot read the range "${text}": write it as 10:00-25:00, 1:05:00-1:20:00 or 40:00-`);
  const from = seconds(m[1]), to = m[2] ? seconds(m[2]) : length;
  if (m[2] && to <= from) throw new Error(`the range "${text}" must end after its start`);
  if (from >= length) throw new Error(`the video is only ${clock(length)} long, so a part cannot start at ${clock(from)}`);
  return { from, to: Math.min(to, length) };
}
