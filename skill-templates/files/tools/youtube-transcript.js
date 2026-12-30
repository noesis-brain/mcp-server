// Read the words of a YouTube video from the page's own transcript panel ("Show transcript"), in a Chrome tab.
// The /noesis- skills for videos use it. Run this whole file once with javascript_tool on the video's page. It defines
// window.__yt. It opens the panel, reads the text that the page shows, and saves nothing.
//
//   await __yt.open()                 opens the panel; {title, channel, duration, length, chapters, lines, ad}, or {error, length} with the reason
//   __yt.part('10:00-25:00')          from now on, lines() and links() know only this part; 'all' or a new open() ends that
//   __yt.lines(0, 60)                 60 lines from line 0, as "[m:ss] words"; a chapter is "## <its title>"
//   __yt.links(["a phrase", ...])     for each phrase, the link to the moment when it is said, ready for a note
//   __yt.close()                      closes the panel
//
// A range is <from>-<to>, each time as m:ss or h:mm:ss. "40:00-" goes to the end. part() returns {part, from, to, lines},
// with from and to in seconds, or {error}. It also works for a video without captions, with 0 lines. A line belongs to the part in which it starts, so two parts that follow each
// other share no line and lose none. Each chapter is "<from>-<to> <title>", so its range is ready for part().
//
// No sound: before you open the video, open https://www.youtube.com/robots.txt in the same tab and run
//   sessionStorage.setItem('yt-player-volume', JSON.stringify({ data: JSON.stringify({ volume: 100, muted: true }), creation: Date.now() }))
// This mutes YouTube in this tab only. open() also mutes and stops the video.
(() => {
  const SEGMENT = 'transcript-segment-view-model, ytd-transcript-segment-renderer';
  const CHAPTER = 'timeline-chapter-view-model, ytd-transcript-section-header-renderer';
  const TIME = /^\d{1,2}(?::\d{2}){1,2}$/;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const seconds = (t) => t.split(':').reduce((a, p) => a * 60 + Number(p), 0);
  const clock = (t) => {
    const s = Math.floor(t), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
  };

  /** The texts below an element, in their order. */
  const texts = (el) => {
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) { const s = c.nodeValue.replace(/\s+/g, ' ').trim(); if (s) out.push(s); } else if (c.nodeType === 1 && !/^(script|style)$/i.test(c.tagName)) walk(c);
      }
    };
    walk(el);
    return out;
  };

  /** The time in words that the page adds for screen readers: "1 minute, 5 seconds" after 1:05, in any language. */
  const isSpokenTime = (s, time) => {
    const parts = time.split(':').map(Number);
    const wanted = parts.some(Boolean) ? parts.filter(Boolean) : [0];
    const numbers = (s.match(/\d+/g) || []).map(Number);
    return s.length < 60 && numbers.length === wanted.length && numbers.every((n, i) => n === wanted[i]);
  };

  /** One line of the panel: {t, text}, or null. */
  const segment = (el) => {
    const all = texts(el);
    const i = all.findIndex((s) => TIME.test(s));
    if (i < 0) return null;
    const rest = all.slice(i + 1);
    if (rest.length > 1 && isSpokenTime(rest[0], all[i])) rest.shift();
    return { t: seconds(all[i]), text: rest.join(' ') };
  };

  // `list` is what lines() and links() know: all lines, or the ones of one part, which starts at second `first`.
  let whole = [], list = [], first = 0, opened = false;
  const spoken = () => whole.filter((l) => !l.chapter);
  const read = () => {
    whole = [];
    first = 0;
    for (const el of document.querySelectorAll(`${SEGMENT}, ${CHAPTER}`)) {
      if (el.matches(SEGMENT)) { const s = segment(el); if (s && s.text) whole.push(s); } else { const title = texts(el)[0]; if (title) whole.push({ chapter: title }); }
    }
    // The panel gives a chapter no time of its own: it starts with its first line.
    whole.forEach((l, i) => { if (l.chapter) l.t = (whole.slice(i).find((x) => !x.chapter) || { t: Infinity }).t; });
    list = whole;
    return spoken().length;
  };

  /** The length that the page names for this video, such as "PT74M44S", or 0. */
  const named = () => {
    const meta = (name) => (document.querySelector(`meta[itemprop="${name}"]`) || {}).content || '';
    const m = meta('identifier') === videoId() && meta('duration').match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
    return m ? Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) : 0;
  };

  /**
   * The length in seconds. While an advertisement plays, the player knows only the length of the advertisement, so the
   * page's own number counts. No line starts at the length or after it.
   */
  const length = () => {
    const player = document.querySelector('.ad-showing') ? 0 : (document.querySelector('video.html5-main-video') || document.querySelector('video') || {}).duration;
    return Math.max(Math.round(Number.isFinite(player) && player ? player : named()), ...spoken().map((l) => l.t + 1));
  };

  const chapters = () => {
    const all = whole.filter((l) => l.chapter && l.t < Infinity);
    return all.map((c, i) => ({ from: c.t, to: i + 1 < all.length ? all[i + 1].t : length(), title: c.chapter }))
      .filter((c) => c.to > c.from).map((c) => `${clock(c.from)}-${clock(c.to)} ${c.title}`);
  };

  const RANGE = /^(\d+:[0-5]\d|\d+:[0-5]\d:[0-5]\d)\s*[-\u2013\u2014]\s*(\d+:[0-5]\d|\d+:[0-5]\d:[0-5]\d)?$/;
  const part = (range) => {
    if (!opened) return { error: 'the length is not known yet: run  await __yt.open()  first' };
    const text = String(range).trim();
    const end = length();
    const m = text.match(RANGE);
    if (!m && text !== 'all') return { error: `cannot read the range "${text}": write it as 10:00-25:00, 1:05:00-1:20:00 or 40:00-` };
    const from = m ? seconds(m[1]) : 0, to = m && m[2] ? seconds(m[2]) : end;
    if (m && m[2] && to <= from) return { error: `the range "${text}" must end after its start` };
    if (from >= end) return { error: `the video is only ${clock(end)} long, so a part cannot start at ${clock(from)}` };
    first = from;
    list = whole.filter((l) => l.t >= from && (to >= end || l.t < to));
    return { part: `${clock(from)}-${clock(Math.min(to, end))}`, from, to: Math.min(to, end), lines: list.length };
  };

  const videoId = () => new URLSearchParams(location.search).get('v') || (location.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{11})/) || [])[1] || null;

  const open = async () => {
    const video = () => document.querySelector('video.html5-main-video') || document.querySelector('video');
    for (let i = 0; i < 40 && !(video() && video().duration); i++) await sleep(500);
    if (video()) { video().muted = true; video().pause(); }
    if (!videoId()) return { error: 'this page is no YouTube video' };
    opened = true;
    const without = (error) => ({ error, length: clock(length()) });
    if (!read()) {
      let button = null;
      for (let i = 0; i < 20 && !button; i++) {
        button = document.querySelector('ytd-video-description-transcript-section-renderer button');
        if (!button) await sleep(500);
      }
      if (!button) return without('the page has no "Show transcript" button, so this video has no captions');
      button.click();
      // The list is complete when it has not grown for one second.
      let before = -1;
      for (let i = 0; i < 20; i++) { await sleep(1000); const now = read(); if (now && now === before) break; before = now; }
    }
    if (!read()) return without('the transcript panel stayed empty: reload the page and try once more');
    const title = (document.querySelector('ytd-watch-metadata h1') || {}).textContent || document.title.replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, '');
    const channel = (document.querySelector('ytd-watch-metadata ytd-channel-name a') || {}).textContent || '';
    return { title: title.replace(/\s+/g, ' ').trim(), channel: channel.replace(/\s+/g, ' ').trim(), duration: length(), length: clock(length()), chapters: chapters(), lines: list.length, ad: !!document.querySelector('.ad-showing') };
  };

  const lines = (from = 0, count = 60) => list.slice(from, from + count).map((l) => (l.chapter ? `## ${l.chapter}` : `[${clock(l.t)}] ${l.text}`));

  const plain = (s) => s.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
  /** The link starts 2 seconds before the line in which the phrase begins, but never before the part. */
  const links = (phrases) => {
    let all = '';
    const starts = [];
    for (const l of list) if (!l.chapter) { starts.push([all.length, l.t]); all += `${plain(l.text)} `; }
    return phrases.map((p) => {
      const at = plain(p) ? all.indexOf(plain(p)) : -1;
      if (at < 0) return `NOT FOUND: ${p}`;
      const t = Math.max(first, starts.filter(([i]) => i <= at).pop()[1] - 2);
      return `${p}: [${clock(t)}](https://youtu.be/${videoId()}?t=${t})`;
    });
  };

  const close = () => {
    const panel = [...document.querySelectorAll('ytd-engagement-panel-section-list-renderer')].find((p) => p.querySelector(SEGMENT) && !/HIDDEN/.test(p.getAttribute('visibility') || ''));
    const button = panel && panel.querySelector('#visibility-button button');
    if (button) button.click();
    return button ? 'closed' : 'no open panel';
  };

  window.__yt = { open, part, lines, links, close };
  return 'ready: now run  await __yt.open()';
})();
