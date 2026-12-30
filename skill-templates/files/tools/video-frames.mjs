#!/usr/bin/env node
/**
 * video-frames.mjs — turn a video (a screen recording, a talk, a demo) into still pictures that Claude Code can read, each with its time.
 *
 * Claude Code reads images, not videos. This script asks ffmpeg for every moment
 * where the picture changes (a click, a dialog, a new page), saves one frame just
 * after each change, and prints a table of times and files. Reading the frames in
 * order shows what the user did and what the screen answered.
 *
 * Zero dependencies (Node 18+). Needs ffmpeg and ffprobe:
 *   Windows: winget install Gyan.FFmpeg      macOS: brew install ffmpeg
 *
 * Usage:
 *   node video-frames.mjs <video> [--out <dir>] [--threshold 0.015] [--gap 0.6]
 *                         [--settle 0.5] [--max 60] [--every <seconds>]
 *                         [--range <from>-<to>]
 *   node video-frames.mjs <video> --sheet <from>-<to> [--out <dir>]
 *   node video-frames.mjs --selftest
 *
 * Default mode (scene changes): ffmpeg's scene filter scores how much each frame
 *   differs from the one before. Every frame scoring above --threshold is a
 *   moment of change. Moments closer than --gap seconds form one group (a fade or
 *   a spinner makes many), and the frame is taken --settle seconds after the end
 *   of the group, when the screen is still. The first and last frames are always
 *   taken. A frame shows what was on the screen at its time, also in a recording
 *   that stores a picture only when the screen changes. Above --max frames the list is thinned evenly, and the output says so.
 * --every <s>: one frame every <s> seconds instead (for a video that changes
 *   slowly, or when the scene filter finds too little).
 * --range <from>-<to>: only the pictures of one part of the video, for example
 *   --range 10:00-25:00, --range 1:05:00-1:20:00 or --range 40:00- (to the end).
 *   The times in the table and in the file names stay the ones of the whole video.
 * --sheet <from>-<to>: one "contact sheet", 8 small frames from the stretch in a
 *   4 x 2 grid, to see a short stretch (a click, a spinner) in detail. Times are
 *   seconds, m:ss or h:mm:ss, for example --sheet 0:51-0:55.
 * --out <dir>: where the pictures go. Default: "<video name>-frames" next to the
 *   video, never the current folder. Old frames of this script in that folder are
 *   deleted first, so the folder always matches the printed table.
 *
 * Exit codes: 0 done, 1 usage, 3 ffmpeg or ffprobe not found, 4 ffmpeg failed or
 * the video cannot be read.
 *
 * Frames carry no sound. When the video has an audio track, the output says so:
 * narration needs a transcript as well.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, dirname, basename, extname, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { parseRange } from './video-range.mjs';

const IS_WIN = process.platform === 'win32';
const FRAME_FILE = /^f\d+_\d+m\d+(\.\d+)?s\.png$/;
const SHEET_FILE = /^sheet_.*\.png$/;
const COPY_FOLDER = `video-copy-${process.pid}-`;

/** Find ffmpeg or ffprobe: env, PATH, the WinGet Gyan.FFmpeg folder, Homebrew. */
function findTool(name) {
  const exe = IS_WIN ? `${name}.exe` : name;
  const fromEnv = process.env[name.toUpperCase()];
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  if (name === 'ffprobe' && process.env.FFMPEG) {
    const sibling = join(dirname(process.env.FFMPEG), exe);
    if (existsSync(sibling)) return sibling;
  }
  for (const d of (process.env.PATH || '').split(IS_WIN ? ';' : ':')) {
    if (!d) continue;
    const p = join(d.replace(/^"|"$/g, ''), exe);
    if (existsSync(p)) return p;
  }
  if (IS_WIN) {
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    const links = join(local, 'Microsoft', 'WinGet', 'Links', exe);
    if (existsSync(links)) return links;
    const pkgs = join(local, 'Microsoft', 'WinGet', 'Packages');
    try {
      for (const pkg of readdirSync(pkgs).filter((n) => /^Gyan\.FFmpeg/i.test(n))) {
        for (const sub of readdirSync(join(pkgs, pkg))) {
          const p = join(pkgs, pkg, sub, 'bin', exe);
          if (existsSync(p)) return p;
        }
      }
    } catch { /* no WinGet packages folder */ }
  } else {
    for (const d of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
      const p = join(d, exe);
      if (existsSync(p)) return p;
    }
  }
  return null;
}

function run(tool, args) {
  const r = spawnSync(tool, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
}

/** "51", "51.5", "0:51", "1:05.5", "1:02:03" -> seconds; NaN when unreadable. */
function parseTime(s) {
  const m = /^(?:(?:(\d+):)?(\d+):)?(\d+(?:\.\d+)?)$/.exec(String(s).trim());
  if (!m) return NaN;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3]);
}

/** Seconds -> "m:ss.s", from one hour on "h:mm:ss.s". */
function fmtTime(t) {
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = (t - h * 3600 - m * 60).toFixed(1).padStart(4, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Seconds -> the time part of a frame file name: "01m05.5s". */
function fileTime(t) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, '0')}m${s.toFixed(1).padStart(4, '0')}s`;
}

/** The video's length, picture size, frame rate and audio, from ffprobe. */
function probe(ffprobe, video) {
  const r = run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', video]);
  if (r.status !== 0) return { error: (r.stderr || String(r.error || 'ffprobe failed')).trim() };
  let j;
  try { j = JSON.parse(r.stdout); } catch { return { error: 'ffprobe printed no JSON' }; }
  const v = (j.streams || []).find((s) => s.codec_type === 'video');
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  const duration = Number(j.format?.duration || v?.duration || 0);
  if (!v || !(duration > 0)) return { error: 'no video stream with a length' };
  const [num, den] = String(v.r_frame_rate || '0/1').split('/').map(Number);
  return {
    duration,
    width: v.width,
    height: v.height,
    fps: den ? num / den : 0,
    codec: v.codec_name,
    indexed: !/^mpeg/.test(j.format?.format_name || ''),
    audio: a ? (a.codec_name || 'yes') : null,
  };
}

/**
 * The time of each picture that the video stores, from its start, in order. A screen recording often stores a picture
 * only when the screen changes, and the sound can go on after the last one.
 */
function pictureTimes(ffprobe, video) {
  const r = run(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time:format=start_time', '-of', 'json', video]);
  let j;
  try { j = JSON.parse(r.stdout); } catch { return []; }
  const start = Number(j.format?.start_time) || 0;
  const times = (j.packets || []).map((p) => Number(p.pts_time) - start).filter((t) => t >= -0.001);
  return times.sort((x, y) => x - y);
}

/**
 * Which picture is on the screen at `t`, and where to look for it: { at, seek }. ffmpeg returns the first picture at or
 * after a time, so in a still part it would return the next screen, and near the end nothing. The seek is halfway
 * between the picture and the one before it.
 */
function shownAt(pictures, t) {
  if (!pictures.length) return { at: t, seek: t };
  let i = 0;
  while (i + 1 < pictures.length && pictures[i + 1] <= t + 0.001) i += 1;
  return { at: pictures[i], seek: i ? (pictures[i - 1] + pictures[i]) / 2 : 0 };
}

/**
 * Every moment of the part where the picture changes by more than `threshold`, in seconds from the start of the part.
 * ffmpeg compares each picture with the one before it. So the search starts at the picture that is on the screen when the
 * part starts, which the video can have stored long before. Without it, the first new picture of the part would be missed.
 */
function sceneTimes(ffmpeg, video, threshold, pictures, part) {
  const seek = part ? shownAt(pictures, part.from).seek : 0;
  const r = run(ffmpeg, ['-hide_banner', '-nostats', ...(part ? ['-ss', seek.toFixed(6), '-t', (part.to - seek).toFixed(6)] : []), '-i', video,
    '-vf', `select='gt(scene,${threshold})',showinfo`, '-an', '-f', 'null', '-']);
  if (r.status !== 0) return { error: (r.stderr || '').trim().split('\n').slice(-3).join(' ') };
  const times = [];
  for (const m of r.stderr.matchAll(/pts_time:\s*([0-9.]+)/g)) times.push(Number(m[1]) + seek - (part ? part.from : 0));
  // A change exactly at the end belongs to the next part.
  return { times: times.filter((t) => !part || t < part.to - part.from - 0.001).sort((x, y) => x - y) };
}

/**
 * Group moments closer than `gap`, and take one frame `settle` seconds after the
 * end of each group (the screen is still by then). A group longer than 3 s (a
 * spinner, a scroll) also gets a frame after its start. The first and last
 * frames are always in. Frames closer than 0.3 s are merged.
 */
function chooseFrameTimes(changes, duration, { gap, settle }) {
  const last = Math.max(0, duration - 0.1);
  const picks = [Math.min(0.5, duration / 2)];
  let start = null;
  let end = null;
  const close = () => {
    if (start === null) return;
    if (end - start > 3) picks.push(Math.min(start + settle, last));
    picks.push(Math.min(end + settle, last));
  };
  for (const t of changes) {
    if (start !== null && t - end < gap) { end = t; continue; }
    close();
    start = t;
    end = t;
  }
  close();
  picks.push(last);
  const out = [];
  for (const t of picks.sort((x, y) => x - y)) {
    if (!out.length || t - out[out.length - 1] >= 0.3) out.push(Number(t.toFixed(2)));
  }
  return out;
}

/** Keep `max` of `times`, evenly spread, always keeping the first and the last. */
function thin(times, max) {
  if (times.length <= max) return times;
  if (max < 2) return times.slice(0, 1);
  const out = [];
  for (let i = 0; i < max; i++) out.push(times[Math.round(i * (times.length - 1) / (max - 1))]);
  return [...new Set(out)];
}

function prepareOut(dir) {
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) {
    if (FRAME_FILE.test(f) || SHEET_FILE.test(f)) rmSync(join(dir, f));
  }
}

function saveFrame(ffmpeg, video, seek, dest) {
  const r = run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', seek.toFixed(6), '-i', video,
    '-frames:v', '1', '-y', dest]);
  return r.status === 0 && existsSync(dest);
}

/**
 * The files of a camcorder or a TV recording (.ts, .mts, .m2ts, .mpg) hold no list of their pictures, so ffmpeg jumps to
 * a wrong one or to none. This copies the picture track into a file that has such a list. Nothing is encoded again.
 */
function copyWithIndex(ffmpeg, video, dir) {
  const copy = join(dir, 'pictures.mkv');
  const r = run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-fflags', '+genpts', '-i', video, '-map', '0:v:0', '-c', 'copy', '-y', copy]);
  return r.status === 0 && existsSync(copy) ? { copy } : { error: r.stderr.trim().split('\n').pop() || 'ffmpeg could not copy the picture track' };
}

/** 8 pictures of a stretch in one image. Each one is saved first, so that a still part shows what was on the screen. */
function saveSheet(ffmpeg, video, pictures, from, to, dest) {
  const dir = mkdtempSync(join(tmpdir(), 'video-sheet-'));
  try {
    for (let i = 0; i < 8; i++) {
      if (!saveFrame(ffmpeg, video, shownAt(pictures, from + (i * (to - from)) / 8).seek, join(dir, `${i}.png`))) return false;
    }
    const r = run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', join(dir, '%d.png'),
      '-vf', 'scale=iw/2:-1,tile=4x2', '-frames:v', '1', '-y', dest]);
    return r.status === 0 && existsSync(dest);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function factsTable(video, info, extra) {
  const sound = info.audio
    ? `yes (${info.audio}). The frames do not carry it: narration needs a transcript as well`
    : 'none';
  return [
    '| Field | Value |',
    '|---|---|',
    `| File | ${video} |`,
    `| Length | ${fmtTime(info.duration)} (${info.duration.toFixed(1)} s) |`,
    `| Picture | ${info.width} x ${info.height}, ${info.fps ? info.fps.toFixed(2).replace(/\.00$/, '') : '?'} frames per second |`,
    `| Sound | ${sound} |`,
    ...extra,
  ];
}

function parseArgs(argv) {
  const opts = { threshold: 0.015, gap: 0.6, settle: 0.5, max: 60 };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const takeValue = () => {
      if (a.includes('=')) return a.slice(a.indexOf('=') + 1);
      i += 1;
      return argv[i];
    };
    if (a === '--selftest') opts.selftest = true;
    else if (a.startsWith('--out')) opts.out = takeValue();
    else if (a.startsWith('--threshold')) opts.threshold = Number(takeValue());
    else if (a.startsWith('--gap')) opts.gap = Number(takeValue());
    else if (a.startsWith('--settle')) opts.settle = Number(takeValue());
    else if (a.startsWith('--max')) opts.max = Number(takeValue());
    else if (a.startsWith('--every')) opts.every = Number(takeValue());
    else if (a.startsWith('--sheet')) opts.sheet = takeValue();
    else if (a.startsWith('--range')) opts.range = String(takeValue());
    else if (a.startsWith('--')) opts.bad = a;
    else rest.push(a);
  }
  opts.video = rest[0];
  if (rest.length > 1) opts.bad = rest[1]; // such as a range without --range: the whole video would be read
  return opts;
}

const USAGE = 'usage: node video-frames.mjs <video> [--out <dir>] [--threshold 0.015] [--gap 0.6] [--settle 0.5] [--max 60] [--every <s>] [--range <from>-<to>] [--sheet <from>-<to>] | --selftest';

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.selftest) return selftest();
  if (opts.bad || !opts.video || (opts.range !== undefined && opts.sheet)) {
    console.error(opts.bad ? `unknown option ${opts.bad}` : !opts.video ? 'no video given' : 'use --range or --sheet, not both: --sheet names its own stretch');
    console.error(USAGE);
    return 1;
  }
  const ffmpeg = findTool('ffmpeg');
  const ffprobe = findTool('ffprobe');
  if (!ffmpeg || !ffprobe) {
    console.error('ffmpeg_not_found: install it, then run this again.');
    console.error('  Windows: winget install Gyan.FFmpeg      macOS: brew install ffmpeg');
    console.error('  Or set FFMPEG to the full path of ffmpeg (ffprobe must be next to it).');
    return 3;
  }
  const video = resolve(opts.video);
  if (!existsSync(video) || !statSync(video).isFile()) {
    console.error(`not_found: ${video}`);
    return 4;
  }
  const info = probe(ffprobe, video);
  if (info.error) {
    console.error(`cannot_read: ${info.error}`);
    return 4;
  }
  try {
    if (opts.range !== undefined) opts.part = parseRange(opts.range, info.duration);
  } catch (e) {
    console.error(`bad --range: ${e.message}`);
    return 1;
  }
  if (info.indexed) return saveAll(opts, { ffmpeg, ffprobe }, video, video, info);
  const dir = mkdtempSync(join(tmpdir(), COPY_FOLDER));
  try {
    const { copy, error } = copyWithIndex(ffmpeg, video, dir);
    if (error) {
      console.error(`ffmpeg_failed: ${error}`);
      return 4;
    }
    return saveAll(opts, { ffmpeg, ffprobe }, video, copy, info);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Saves the pictures and prints the table. `video` is the user's file, and `source` the one that the pictures come from. */
function saveAll(opts, { ffmpeg, ffprobe }, video, source, info) {
  const pictures = pictureTimes(ffprobe, source);
  const outDir = resolve(opts.out || join(dirname(video), `${basename(video, extname(video))}-frames`));

  if (opts.sheet) {
    const [a, b] = String(opts.sheet).split('-');
    const from = parseTime(a);
    const to = Math.min(parseTime(b), info.duration);
    if (!(from >= 0) || !(to > from)) {
      console.error(`bad --sheet range "${opts.sheet}": use <from>-<to>, for example 0:51-0:55`);
      return 1;
    }
    mkdirSync(outDir, { recursive: true });
    const dest = join(outDir, `sheet_${fileTime(from)}-${fileTime(to)}.png`);
    if (!saveSheet(ffmpeg, source, pictures, from, to, dest)) {
      console.error('ffmpeg_failed: the contact sheet was not written');
      return 4;
    }
    const step = (to - from) / 8;
    const tiles = Array.from({ length: 8 }, (_, i) => fmtTime(from + i * step)).join(', ');
    console.log(`# Contact sheet: ${basename(video)}, ${fmtTime(from)} to ${fmtTime(to)}\n`);
    console.log(`- File: ${dest}`);
    console.log('- 8 tiles, 4 per row, read left to right, then the second row.');
    console.log(`- Tile times: ${tiles}`);
    return 0;
  }

  // The times below count from the start of the part. `start` moves them to the clock of the whole video.
  const start = opts.part ? opts.part.from : 0;
  const span = opts.part ? opts.part.to - start : info.duration;
  let times;
  let note = '';
  let changes = [];
  if (opts.every > 0) {
    times = [];
    for (let t = Math.min(0.5, span / 2); t < span; t += opts.every) times.push(Number(t.toFixed(2)));
    note = `one frame every ${opts.every} s`;
  } else {
    const sc = sceneTimes(ffmpeg, source, opts.threshold, pictures, opts.part);
    if (sc.error) {
      console.error(`ffmpeg_failed: ${sc.error}`);
      return 4;
    }
    changes = sc.times;
    times = chooseFrameTimes(changes, span, opts);
    // A video that barely changes gets a frame every tenth of its length too.
    if (changes.length < 3 && span > 20) {
      for (let i = 1; i < 10; i++) times.push(Number((span * i / 10).toFixed(2)));
      times = [...new Set(times)].sort((x, y) => x - y);
      note = 'few changes found, so one frame per tenth of the length was added';
    }
  }
  times = times.map((t) => Number((start + t).toFixed(2)));
  // Two times in one still part show the same picture: the first one stays.
  let before = null;
  times = times.filter((t) => { const { at } = shownAt(pictures, t); const same = at === before; before = at; return !same; });
  const all = times.length;
  times = thin(times, opts.max);

  prepareOut(outDir);
  const rows = [];
  for (let i = 0; i < times.length; i++) {
    const dest = join(outDir, `f${String(i + 1).padStart(2, '0')}_${fileTime(times[i])}.png`);
    if (!saveFrame(ffmpeg, source, shownAt(pictures, times[i]).seek, dest)) {
      console.error(`ffmpeg_failed: no frame at ${fmtTime(times[i])}`);
      return 4;
    }
    rows.push(`| ${i + 1} | ${fmtTime(times[i])} | ${dest} |`);
  }

  const extra = [];
  if (opts.part) extra.push(`| Part | ${fmtTime(start)} to ${fmtTime(start + span)}: only this part was read |`);
  if (!(opts.every > 0)) extra.push(`| Changes found | ${changes.length} moments (threshold ${opts.threshold}) |`);
  extra.push(`| Frames saved | ${times.length}, in ${outDir} |`);
  console.log(`# Video: ${basename(video)}\n`);
  console.log(factsTable(video, info, extra).join('\n'));
  if (note) console.log(`\n*${note}.*`);
  if (all > times.length) {
    console.log(`\n*Stopped at --max ${opts.max}: ${all} frames were chosen, and every few were dropped evenly. ` +
      'Use --sheet <from>-<to> for any stretch that needs more detail, or raise --max.*');
  }
  console.log(`\n## Frames (${times.length})\n`);
  console.log('| # | Time | File |');
  console.log('|---|---|---|');
  console.log(rows.join('\n'));
  console.log('\n## How to read them\n');
  console.log('1. Read every frame file above with the Read tool, in order. Skip none: the frame after a click shows what the click did.');
  console.log('2. Write a timeline with three columns: Time | Action | What the screen shows. Name the button the pointer is on, the dialog that opens, and the values on screen.');
  console.log('3. Compare the timeline with what is said or written about the video, and list each difference: a step the video adds, skips or does in another order.');
  console.log(`4. To see a short stretch in detail (a click, a spinner), make a contact sheet: node video-frames.mjs "${video}" --sheet <from>-<to> --out "${outDir}"`);
  if (info.audio) console.log('5. The video has sound. Frames do not carry speech: ask what is said, or get a transcript.');
  return 0;
}

// ── self-test ───────────────────────────────────────────────────────────────
let failures = 0;
function assert(name, cond) {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
  if (!cond) failures += 1;
}

function selftest() {
  // Pure functions first: they need no ffmpeg.
  assert('parseTime reads seconds', parseTime('51.5') === 51.5);
  assert('parseTime reads m:ss', parseTime('1:05.5') === 65.5);
  assert('parseTime reads h:mm:ss', parseTime('1:02:03.5') === 3723.5);
  assert('parseTime rejects text', Number.isNaN(parseTime('abc')) && Number.isNaN(parseTime('1:2:3:4')) && Number.isNaN(parseTime('')));
  assert('fmtTime pads seconds', fmtTime(65.5) === '1:05.5');
  assert('fmtTime shows hours', fmtTime(3723.5) === '1:02:03.5' && fmtTime(3599) === '59:59.0');
  assert('fileTime has no colon', fileTime(65.5) === '01m05.5s' && FRAME_FILE.test(`f01_${fileTime(65.5)}.png`));
  const burst = chooseFrameTimes([12.8, 12.9, 13.0, 30.3, 30.4], 40, { gap: 0.6, settle: 0.5 });
  assert('a burst of changes gives one frame after it', burst.includes(13.5) && !burst.includes(13.3));
  assert('first and last frames are always taken', burst[0] === 0.5 && burst[burst.length - 1] === 39.9);
  const spinner = chooseFrameTimes([5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9], 20, { gap: 0.6, settle: 0.5 });
  assert('a long group also gets a frame after its start', spinner.includes(5.5) && spinner.includes(9.5));
  assert('a still part shows its own picture, also after the last one', [0.5, 5, 11.9, 12, 99].map((t) => shownAt([0, 5, 12], t).at).join() === '0,5,5,12,12');
  assert('the seek lies between two pictures', shownAt([0, 5, 12], 11).seek === 2.5 && shownAt([0, 5, 12], 1).seek === 0);
  assert('--max 1 gives one frame', thin([1, 2, 3], 1).join() === '1');
  assert('thin keeps the first and the last', JSON.stringify(thin([1, 2, 3, 4, 5, 6, 7], 3)) === '[1,4,7]');

  const ffmpeg = findTool('ffmpeg');
  const ffprobe = findTool('ffprobe');
  if (!ffmpeg || !ffprobe) {
    console.log('skip ffmpeg checks: ffmpeg or ffprobe not found');
    console.log(failures ? `\n${failures} FAILED` : '\nall passed (without ffmpeg)');
    return failures ? 1 : 0;
  }
  // A 6-second video: red, blue, green, 2 s each. The changes are at 2 s and 4 s.
  const dir = join(tmpdir(), `video-frames-selftest-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  const video = join(dir, 'colours.mp4');
  try {
    const make = run(ffmpeg, ['-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=red:s=320x240:r=10:d=2',
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=10:d=2',
      '-f', 'lavfi', '-i', 'color=c=green:s=320x240:r=10:d=2',
      '-filter_complex', '[0][1][2]concat=n=3:v=1:a=0', '-pix_fmt', 'yuv420p', '-y', video]);
    assert('ffmpeg made the test video', make.status === 0 && existsSync(video));
    const info = probe(ffprobe, video);
    assert('ffprobe reads its length', !info.error && Math.abs(info.duration - 6) < 0.3);
    assert('ffprobe finds no sound', info.audio === null);
    const sc = sceneTimes(ffmpeg, video, 0.015);
    assert('the scene filter finds exactly two changes', !sc.error && sc.times.length === 2);
    assert('the changes are at 2 s and 4 s',
      sc.times.length === 2 && Math.abs(sc.times[0] - 2) < 0.2 && Math.abs(sc.times[1] - 4) < 0.2);
    const out = join(dir, 'frames');
    const saved = console.log;
    console.log = () => {};
    let code;
    try { code = main([video, '--out', out]); } finally { console.log = saved; }
    const frames = existsSync(out) ? readdirSync(out).filter((f) => FRAME_FILE.test(f)) : [];
    assert('the full run exits 0 and saves 4 frames (start, 2 s, 4 s, end)', code === 0 && frames.length === 4);
    console.log = () => {};
    try { code = main([video, '--out', out, '--sheet', '1-5']); } finally { console.log = saved; }
    assert('a contact sheet is written', code === 0 && readdirSync(out).some((f) => SHEET_FILE.test(f)));
    // Red until 2 s, blue until 4 s, green until 6 s. A part shows its own pictures, at the times of the whole video.
    let said = [];
    const partRunOf = (file, ...args) => {
      said = [];
      const err = console.error;
      console.log = (line) => said.push(line);
      console.error = (line) => said.push(line);
      try { code = main([file, '--out', out, ...args]); } finally { console.log = saved; console.error = err; }
      return code === 0 ? readdirSync(out).filter((f) => FRAME_FILE.test(f)).sort().map((f) => /_(.*)s\.png/.exec(f)[1]).join(' ') : `exit ${code}: ${said.join(' ')}`;
    };
    const partRun = (...args) => partRunOf(video, ...args);
    assert('--range takes only the pictures of the part', partRun('--range', '0:03-0:05') === '00m03.5 00m04.5 00m04.9');
    assert('the table names the part, and counts only its own changes', partRun('--range', '0:01-0:03') === '00m01.5 00m02.5 00m02.9' && said.join('\n').includes('| Part | 0:01.0 to 0:03.0: only this part was read |') && said.join('\n').includes('| Changes found | 1 moments'));
    assert('a change at the end of the part belongs to the next part', partRun('--range', '0:01-0:02') === '00m01.5 00m01.9' && said.join('\n').includes('| Changes found | 0 moments'));
    // 60 seconds of one colour: a part of 25 seconds gets a picture for each tenth of the part, a short part gets none.
    const long = join(dir, 'one colour.mp4');
    assert('ffmpeg made the long still video', run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x96:r=10:d=60', '-pix_fmt', 'yuv420p', '-y', long]).status === 0);
    assert('a long still part gets pictures between its own ends', partRunOf(long, '--range', '0:30-0:55') === ['30.5', '32.5', '35.0', '37.5', '40.0', '42.5', '45.0', '47.5', '50.0', '52.5', '54.9'].map((t) => `00m${t}`).join(' '));
    assert('a short part of a long video gets only its first and last picture', partRunOf(long, '--range', '0:30-0:40') === '00m30.5 00m39.9');
    assert('--range to the end, and an end after the end', partRun('--range', '0:03-') === partRun('--range', '0:03-9:00') && partRun('--range', '0:03-') === '00m03.5 00m04.5 00m05.9');
    assert('--range with --every', partRun('--range', '0:01-0:05', '--every', '1') === '00m01.5 00m02.5 00m03.5 00m04.5');
    assert('--range all is the whole video', partRun('--range', 'all') === partRun());
    assert('a wrong range is refused before a picture is saved', partRun('--range', '0:07-0:09') === 'exit 1: bad --range: the video is only 0:06 long, so a part cannot start at 0:07' && /^exit 1: bad --range: cannot read/.test(partRun('--range', '3-5')) && /^exit 1: bad --range: cannot read/.test(partRun('--range')) && /must end after its start/.test(partRun('--range', '0:05-0:03')));
    assert('--range and --sheet together are refused', /^exit 1: use --range or --sheet/.test(partRun('--range', '0:01-0:03', '--sheet', '1-3')) && /^exit 1: use --range or --sheet/.test(partRun('--range', '', '--sheet', '1-3')));
    assert('a range that got lost never reads the whole video', /^exit 1: bad --range: cannot read/.test(partRun('--range', '')) && /^exit 1: bad --range: cannot read/.test(partRun('--range=')) && /^exit 1: unknown option 0:01-0:03/.test(partRun('0:01-0:03')) && partRun('--range=0:01-0:03') === partRun('--range', '0:01-0:03'));

    // A recording with three stored pictures: red at 0 s, blue at 5 s, green at 12 s, and silent sound until 20 s.
    const still = join(dir, 'still screen.mp4');
    const made = run(ffmpeg, ['-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=red:s=320x240:r=10:d=5', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=10:d=7',
      '-f', 'lavfi', '-i', 'color=c=green:s=320x240:r=10:d=1', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=20',
      '-filter_complex', "[0][1][2]concat=n=3:v=1:a=0,select='eq(n,0)+eq(n,50)+eq(n,120)'[v]", '-map', '[v]', '-map', '3:a',
      '-fps_mode', 'vfr', '-pix_fmt', 'yuv420p', '-y', still]);
    assert('ffmpeg made the recording', made.status === 0 && existsSync(still));
    const colour = (file) => { // the colour of one pixel: r, g or b
      const p = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', 'scale=1:1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']).stdout;
      return p && p.length === 3 ? 'rgb'[[...p].indexOf(Math.max(...p))] : '?';
    };
    const shown = (...args) => {
      console.log = () => {};
      try { code = main([still, '--out', out, ...args]); } finally { console.log = saved; }
      return code === 0 ? readdirSync(out).filter((f) => FRAME_FILE.test(f)).sort().map((f) => `${colour(join(out, f))}${/_(.*)s\.png/.exec(f)[1]}`).join(' ') : `exit ${code}`;
    };
    assert('each picture has its own time, and the still end is no error', /^r00m00\.5 b00m05\.\d g00m1\d\.\d$/.test(shown()));
    // The part starts between two stored pictures: red is on the screen until blue comes at 5 s.
    assert('a part of a still recording has each picture of the part', /^r00m03\.5 b00m05\.\d g00m1\d\.\d$/.test(shown('--range', '0:03-0:15')) && /^b00m06\.5 g00m1\d\.\d$/.test(shown('--range', '0:06-0:15')) && shown('--range', '0:06-0:11') === 'b00m06.5');
    // Five stored pictures, at 0, 10, 12, 14 and 16 s. The part starts 8 s after the first one, and still gets the last ones before its end.
    const late = join(dir, 'late changes.mp4');
    assert('ffmpeg made the recording with late changes', run(ffmpeg, ['-hide_banner', '-loglevel', 'error',
      ...[['red', 10], ['blue', 2], ['yellow', 2], ['black', 2], ['white', 2]].flatMap(([c, d]) => ['-f', 'lavfi', '-i', `color=c=${c}:s=320x240:r=10:d=${d}`]),
      '-filter_complex', "[0][1][2][3][4]concat=n=5:v=1:a=0,select='eq(n,0)+eq(n,100)+eq(n,120)+eq(n,140)+eq(n,160)'[v]", '-map', '[v]',
      '-fps_mode', 'vfr', '-pix_fmt', 'yuv420p', '-y', late]).status === 0);
    assert('a part that starts long after its first picture has all changes up to its end', partRunOf(late, '--range', '0:08-0:16') === '00m08.5 00m10.5 00m12.5 00m14.5');
    assert('--every shows each picture once', shown('--every', '1') === 'r00m00.5 b00m05.5 g00m12.5');
    // Camera files: 40 seconds, a new grey every 2 seconds, and only few pictures to which ffmpeg can jump. The times of
    // the first one start at 1.4 seconds, and the second one does not store a time for every picture.
    const greyStep = (file, crop) => { // the number of the grey, from its brightness, which can be 16-235 or 0-255
      const g = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', `${crop ? `crop=${crop},` : ''}scale=1:1,format=gray`, '-frames:v', '1', '-f', 'rawvideo', '-']).stdout?.[0];
      return (n) => [(g - 16) / 10, (g * 219) / 2550].some((x) => Math.abs(x - n) < 0.45);
    };
    for (const [name, ...how] of [['camera.ts', '-g', '250', '-f', 'mpegts'], ['camera.vob', '-c:v', 'mpeg2video', '-q:v', '2', '-g', '250', '-bf', '2', '-f', 'vob']]) {
      const file = join(dir, name);
      assert(`ffmpeg made ${name}`, run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
        '-i', "nullsrc=s=160x96:r=25:d=40,format=gray,geq=lum='16+10*floor(T/2)'", '-pix_fmt', 'yuv420p', ...how, '-y', file]).status === 0);
      const printed = [];
      const quiet = (...args) => { console.log = (line) => printed.push(line); try { return main([file, '--out', out, ...args]); } finally { console.log = saved; } };
      const files = quiet('--every', '2') === 0 ? readdirSync(out).filter((f) => FRAME_FILE.test(f)).sort() : [];
      const wrong = files.filter((f) => !greyStep(join(out, f))(Math.floor(parseTime(/_(\d+)m(.*)s/.exec(f).slice(1).join(':')) / 2)));
      assert(`${name}: each picture is the one at its time`, files.length === 20 && wrong.length === 0);
      assert(`${name}: the table names the file of the user, and the hint the folder of the pictures`, printed.join('\n').includes(`| File | ${file} |`) && printed.join('\n').includes(`--out "${out}"`));
      // In this stretch, a jump in the file of the user gives a wrong picture for most tiles.
      const sheet = join(out, 'sheet_00m11.0s-00m27.0s.png');
      const made = quiet('--sheet', '11-27') === 0 && existsSync(sheet);
      assert(`${name}: each tile of a contact sheet is the one at its time`, made && [...Array(8).keys()].every((k) => greyStep(sheet, `60:30:${80 * (k % 4) + 10}:${48 * Math.floor(k / 4) + 9}`)(5 + k)));
    }
    assert('no copy is left in the temporary folder', !readdirSync(tmpdir()).some((f) => f.startsWith(COPY_FOLDER)));
    assert('the first picture is at 0, also when the times of the file start later', Math.abs(pictureTimes(ffprobe, join(dir, 'camera.ts'))[0]) < 0.01);
    shown('--sheet', '14-18');
    assert('a contact sheet of the still end is written', code === 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  return failures ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
