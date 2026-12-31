// Find the screens of a video that plays in a Chrome tab, look at them, and read the subtitles that are drawn
// in the picture. Used by /noesis-video-slides-note and /noesis-video-drama-novel.
// Run this whole file once with javascript_tool on the video's page. It defines window.__vs. It downloads
// and saves nothing. Then run `await __vs.info()` for the video's facts.
//
//   await __vs.info()                wait for the video; duration (null while an advertisement plays), size, ad, tab visibility
//   __vs.scenes(from, to, opts)      start looking for new screens (does not wait)
//   await __vs.wait(35)              wait up to 35 s, then report progress
//   __vs.times()                     the seconds at which a new screen is complete
//   await __vs.grid([t1, t2, ...])   show whole frames at these seconds (then take a screenshot to read them)
//   __vs.subtitles(from, to, opts)   start collecting the drawn subtitles as strips (does not wait)
//   __vs.sheet(start)                show strips from number `start` on (screenshot it, then go on at `next`)
//   __vs.clear()                     remove the overlay
//
// No sound: see youtube-transcript.js for the line that mutes YouTube in this tab before the video opens.
// scenes opts: step = seconds between two looks; min = mean difference (0-255) that counts as a new screen.
// subtitles opts: x, y, w, h = the subtitle area as parts of the frame (0-1); color = 'white' or 'yellow'; step.
// YouTube refuses innerHTML (TrustedHTML), so this file uses createElement only.
(() => {
  const video = () => document.querySelector('video.html5-main-video') || document.querySelector('video');
  const adShowing = () => !!document.querySelector('.ad-showing');
  const state = { times: [], strips: [], done: true, err: null, t: 0, to: 0 };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const seek = (t) => new Promise((resolve) => {
    const v = video();
    const ok = () => {
      clearTimeout(timer);
      v.removeEventListener('seeked', ok);
      resolve();
    };
    const timer = setTimeout(ok, 5000);
    v.addEventListener('seeked', ok);
    v.currentTime = t;
  });

  const silent = () => {
    const v = video();
    v.pause();
    v.muted = true;
    return v;
  };

  // A page that has just opened has no video size yet: wait up to 20 s for it.
  const info = async () => {
    for (let i = 0; i < 40 && !(video() && video().videoWidth && video().duration); i++) await sleep(500);
    if (!video() || !video().videoWidth) throw new Error('the video did not load');
    const v = silent();
    return JSON.stringify({
      // While an advertisement plays, the player knows only the advertisement's length.
      duration: adShowing() ? null : Math.round(v.duration), width: v.videoWidth, height: v.videoHeight,
      ad: adShowing(), visibility: document.visibilityState, title: document.title,
    });
  };

  // A new screen differs from the last kept one. Its time is the first look at which the picture stands
  // still again, so an animation is recorded when it is complete.
  const scenes = (from, to, opts = {}) => {
    const { step = 1, min = 12 } = opts;
    const v = silent();
    Object.assign(state, { times: [], done: false, err: null, t: from, to });
    const W = 64, H = 36;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true });
    const differ = (a, b) => {
      let sum = 0;
      for (let i = 0; i < a.length; i += 4) sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      return sum / (W * H * 3);
    };
    (async () => {
      let kept = null, last = null;
      for (let t = from; t < to; t += step) {
        // First the advertisement: while it plays, v.duration is its own length, and a later part would look finished.
        if (adShowing()) throw new Error('an advertisement is playing');
        if (t >= v.duration) break;
        await seek(t);
        if (adShowing()) throw new Error('an advertisement is playing'); // it can start with the jump
        g.drawImage(v, 0, 0, W, H);
        const now = g.getImageData(0, 0, W, H).data;
        const still = !last || differ(now, last) < min / 2;
        if (!kept || (still && differ(now, kept) >= min)) {
          kept = now;
          state.times.push(Math.round(t * 10) / 10);
        }
        last = now;
        state.t = t;
      }
      state.done = true;
    })().catch((e) => { state.err = String(e); });
    return 'started';
  };

  const wait = async (seconds = 35) => {
    for (let i = 0; i < seconds && !state.done && !state.err; i++) await sleep(1000);
    return JSON.stringify({ done: state.done, err: state.err, t: Math.round(state.t), to: state.to, screens: state.times.length, strips: state.strips.length });
  };

  const times = () => JSON.stringify(state.times);

  // An empty layer above the page, with a canvas of the window's size to draw on.
  const overlay = () => {
    let o = document.getElementById('__vs');
    if (!o) {
      o = document.createElement('div');
      o.id = '__vs';
      o.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#111;';
      document.documentElement.appendChild(o);
    }
    const c = document.createElement('canvas');
    const dpr = window.devicePixelRatio || 1;
    c.width = innerWidth * dpr;
    c.height = innerHeight * dpr;
    c.style.cssText = `width:${innerWidth}px;height:${innerHeight}px;display:block`;
    o.replaceChildren(c);
    const g = c.getContext('2d');
    g.scale(dpr, dpr);
    return g;
  };

  const grid = async (list, cols = 4) => {
    const v = silent();
    const g = overlay();
    const cw = innerWidth / cols, ch = cw * v.videoHeight / v.videoWidth;
    for (let i = 0; i < list.length; i++) {
      await seek(list[i]);
      await sleep(120);
      const x = (i % cols) * cw, y = Math.floor(i / cols) * ch;
      g.drawImage(v, x, y, cw - 2, ch - 2);
      g.fillStyle = '#ff0';
      g.font = '14px monospace';
      g.fillText(String(list[i]), x + 4, y + 16);
    }
    return 'shown ' + list.length;
  };

  const isText = {
    white: (r, g, b) => Math.min(r, g, b) > 232,
    yellow: (r, g, b) => r > 200 && g > 180 && b < 110,
  };

  // A strip is the subtitle area of one look. It is kept only when the text-coloured pixels changed, so each line
  // is kept about once. Every 4th pixel of each 4th row is enough to see that.
  const subtitles = (from, to, opts = {}) => {
    const { x = 0.14, y = 0.80, w = 0.72, h = 0.14, color = 'white', step = 0.7 } = opts;
    if (!isText[color]) throw new Error("color is 'white' or 'yellow'");
    const v = silent();
    Object.assign(state, { strips: [], done: false, err: null, t: from, to });
    const sx = Math.round(v.videoWidth * x), sw = Math.round(v.videoWidth * w);
    const sy = Math.round(v.videoHeight * y), sh = Math.round(v.videoHeight * h);
    const mw = sw >> 2, mh = sh >> 2;
    (async () => {
      let prev = null;
      for (let t = from; t < to; t += step) {
        // As in scenes(): first the advertisement, and again after the jump.
        if (adShowing()) throw new Error('an advertisement is playing');
        if (t >= v.duration) break;
        await seek(t);
        if (adShowing()) throw new Error('an advertisement is playing');
        const c = document.createElement('canvas');
        c.width = sw;
        c.height = sh;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(v, sx, sy, sw, sh, 0, 0, sw, sh);
        const d = g.getImageData(0, 0, sw, sh).data;
        const mask = new Uint8Array(mw * mh);
        let n = 0;
        for (let my = 0, k = 0; my < mh; my++) {
          for (let mx = 0; mx < mw; mx++, k++) {
            const i = (my * 4 * sw + mx * 4) * 4;
            mask[k] = isText[color](d[i], d[i + 1], d[i + 2]) ? 1 : 0;
            n += mask[k];
          }
        }
        let diff = 0;
        if (prev) for (let i = 0; i < mask.length; i++) if (mask[i] !== prev.mask[i]) diff++;
        if (!prev || diff > Math.max(12, 0.28 * Math.max(n, prev.n))) state.strips.push({ t: Math.round(t * 10) / 10, c });
        prev = { mask, n };
        state.t = t;
      }
      state.done = true;
    })().catch((e) => { state.err = String(e); });
    return 'started';
  };

  // The strips in columns, each with its second. The sides of a strip are not cut, so no word is lost.
  const sheet = (start, cols = 4, rows = 18) => {
    const g = overlay();
    const cw = innerWidth / cols, ch = innerHeight / rows;
    for (let k = 0; k < cols * rows && start + k < state.strips.length; k++) {
      const s = state.strips[start + k];
      const x = Math.floor(k / rows) * cw, y = (k % rows) * ch;
      const scale = Math.min((cw - 46) / s.c.width, (ch - 2) / s.c.height);
      g.drawImage(s.c, x + 44, y, s.c.width * scale, s.c.height * scale);
      g.fillStyle = '#ff0';
      g.font = '11px monospace';
      g.fillText(String(s.t), x + 2, y + ch / 2 + 4);
    }
    return JSON.stringify({ start, next: Math.min(start + cols * rows, state.strips.length), total: state.strips.length });
  };

  const clear = () => { document.getElementById('__vs')?.remove(); return 'cleared'; };

  window.__vs = { info, scenes, wait, times, grid, subtitles, sheet, clear };
  return 'ready: now run  await __vs.info()';
})();
