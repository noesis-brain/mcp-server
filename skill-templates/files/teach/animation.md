# Mode: animation

A web page that plays one picture step by step. Each step changes the picture a little and says
one plain sentence. The reader sets the pace with Next and Back, or presses Play. An optional
voice reads each sentence aloud.

## Steps

1. **Plan before you draw.**
   - Write the one sentence that the reader should leave with.
   - Pick the picture: the boxes (actors, parts, states) and the arrows between them.
   - Write 3 to 10 steps. Each step shows or highlights one or two boxes or arrows, and has one
     sentence of 20 words or fewer.
2. **Fill in the template below.** Change only the `DATA` block. Do not change the player code.
   - Lay the boxes out on a 960 x 540 grid. Leave at least 40 units between boxes, so that the
     arrow labels fit.
   - Give each box and arrow a short `id`.
   - In each step, `show` lists the ids that appear in that step. They stay on screen in later
     steps. `focus` lists the ids to highlight in that step.
   - Mark a box or an arrow on a failure path with `kind: "bad"`.
3. **Save and open the page.**
   - Write it as `teach-<topic>-<yyyymmdd-hhmm>.html` to the system temp folder, so that nothing is
     added to the repository: `$env:TEMP` in PowerShell on Windows, `$TMPDIR` or `/tmp` elsewhere.
   - Open it: `Start-Process "<path>"` in PowerShell on Windows, `open "<path>"` on macOS,
     `xdg-open "<path>"` on Linux. Then give the reader the full path.
   - If you cannot write files, print the whole page in one fenced `html` block. Tell the reader
     to save it as a `.html` file and open it in a browser.

## Picture rules

- Build every step on the same picture. Do not cut to an unrelated picture.
- A color means the same thing on every step. The template has two: the highlight, and red for
  a failure path.
- Do not caption what the picture already shows. Do not say a fact twice.
- Draw only what the target says. Never invent a box, an arrow or a number.
- Use real names in boxes: the class, the method, the file, the service.
- Keep each box label to two short lines.

## Template

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Step by step</title>
<style>
  :root { --bg:#ffffff; --fg:#1f2328; --muted:#8c959f; --box:#f6f8fa; --line:#57606a;
          --focus:#0969da; --focusbg:#ddf4ff; --bad:#cf222e; --badbg:#ffebe9; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0d1117; --fg:#e6edf3; --muted:#6e7681; --box:#161b22; --line:#8b949e;
            --focus:#58a6ff; --focusbg:#0c2d6b; --bad:#ff7b72; --badbg:#490202; }
  }
  body { margin:0; background:var(--bg); color:var(--fg); font:16px/1.5 system-ui, sans-serif; }
  main { max-width:980px; margin:0 auto; padding:16px; }
  h1 { font-size:20px; margin:0 0 8px; }
  #stage { width:100%; height:auto; border:1px solid var(--muted); border-radius:8px; }
  .node rect { fill:var(--box); stroke:var(--line); stroke-width:1.5; }
  .node text { fill:var(--fg); font-size:15px; }
  .edge line { stroke:var(--line); stroke-width:1.5; }
  .edge text { fill:var(--fg); font-size:13px; paint-order:stroke; stroke:var(--bg); stroke-width:4px; }
  .bad rect { fill:var(--badbg); stroke:var(--bad); }
  .bad line { stroke:var(--bad); }
  .focus rect { fill:var(--focusbg); stroke:var(--focus); stroke-width:3; }
  .focus line { stroke:var(--focus); stroke-width:3; }
  .bad.focus rect { fill:var(--badbg); stroke:var(--bad); }
  .bad.focus line { stroke:var(--bad); }
  .item { transition:opacity .4s; }
  .hidden { opacity:0; }
  .dim { opacity:.45; }
  #say { min-height:3.2em; font-size:18px; margin:12px 0; }
  nav { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  button { font:inherit; padding:6px 14px; border-radius:6px; border:1px solid var(--muted);
           background:var(--box); color:var(--fg); cursor:pointer; }
  #count { color:var(--muted); margin-left:auto; }
</style>
</head>
<body>
<main>
  <h1 id="title"></h1>
  <svg id="stage" role="img" aria-labelledby="title"></svg>
  <p id="say" aria-live="polite"></p>
  <nav>
    <button id="prev">Back</button>
    <button id="next">Next</button>
    <button id="play">Play</button>
    <label><input type="checkbox" id="voice"> Voice</label>
    <span id="count"></span>
  </nav>
</main>
<script>
// ---- Change only this block. Coordinates are on a 960 x 540 grid. ----
const DATA = {
  title: "How an order reaches the warehouse",
  nodes: [
    // id, label (1-2 lines), x and y of the top-left corner, w, h, optional kind: "bad"
    { id: "web",  label: ["Web page"],                     x: 40,  y: 230, w: 170, h: 70 },
    { id: "svc",  label: ["Order service", "OrderJob.Run"], x: 395, y: 230, w: 170, h: 70 },
    { id: "wh",   label: ["Warehouse"],                     x: 750, y: 230, w: 170, h: 70 },
    { id: "err",  label: ["Timeout error"],                x: 395, y: 420, w: 170, h: 70, kind: "bad" },
  ],
  edges: [
    // id, from, to, label, optional kind: "bad"
    { id: "e1", from: "web", to: "svc", label: "order" },
    { id: "e2", from: "svc", to: "wh", label: "packing job" },
    { id: "e3", from: "svc", to: "err", label: "after 10 minutes", kind: "bad" },
  ],
  steps: [
    // say: one plain sentence; show: ids that appear now and stay; focus: ids to highlight now
    { say: "The web page sends the order to the order service.", show: ["web", "svc", "e1"], focus: ["e1"] },
    { say: "The order service sends a packing job to the warehouse.", show: ["wh", "e2"], focus: ["e2"] },
    { say: "If the job takes longer than 10 minutes, the order fails.", show: ["err", "e3"], focus: ["e3", "err"] },
  ],
};
</script>
<script>
(function () {
  "use strict";
  var NS = "http://www.w3.org/2000/svg";
  var svg = document.getElementById("stage");
  svg.setAttribute("viewBox", "0 0 960 540");
  document.getElementById("title").textContent = DATA.title;
  document.title = DATA.title;

  var defs = document.createElementNS(NS, "defs");
  defs.innerHTML =
    '<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto">' +
    '<path d="M0,0 L10,5 L0,10 z" style="fill:var(--line)"/></marker>';
  svg.appendChild(defs);

  var byId = {}, items = {};
  DATA.nodes.forEach(function (n) { byId[n.id] = n; });

  function center(n) { return { x: n.x + n.w / 2, y: n.y + n.h / 2 }; }
  function borderPoint(n, tx, ty) {
    var c = center(n), dx = tx - c.x, dy = ty - c.y;
    if (dx === 0 && dy === 0) { return c; }
    var sx = dx === 0 ? Infinity : (n.w / 2) / Math.abs(dx);
    var sy = dy === 0 ? Infinity : (n.h / 2) / Math.abs(dy);
    var s = Math.min(sx, sy);
    return { x: c.x + dx * s, y: c.y + dy * s };
  }
  function el(name, attrs) {
    var e = document.createElementNS(NS, name);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    return e;
  }

  DATA.edges.forEach(function (e) {
    var a = byId[e.from], b = byId[e.to];
    if (!a || !b) { throw new Error("Edge " + e.id + " names a missing node"); }
    var ca = center(a), cb = center(b);
    var p = borderPoint(a, cb.x, cb.y), q = borderPoint(b, ca.x, ca.y);
    var g = el("g", { "class": "item edge hidden" + (e.kind ? " " + e.kind : "") });
    g.appendChild(el("line", { x1: p.x, y1: p.y, x2: q.x, y2: q.y, "marker-end": "url(#arrow)" }));
    if (e.label) {
      var t = el("text", { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 - 8, "text-anchor": "middle" });
      t.textContent = e.label;
      g.appendChild(t);
    }
    svg.appendChild(g);
    items[e.id] = g;
  });

  DATA.nodes.forEach(function (n) {
    var g = el("g", { "class": "item node hidden" + (n.kind ? " " + n.kind : "") });
    g.appendChild(el("rect", { x: n.x, y: n.y, width: n.w, height: n.h, rx: 8 }));
    var lines = n.label || [n.id];
    lines.forEach(function (s, i) {
      var t = el("text", {
        x: n.x + n.w / 2,
        y: n.y + n.h / 2 + (i - (lines.length - 1) / 2) * 20 + 5,
        "text-anchor": "middle"
      });
      t.textContent = s;
      g.appendChild(t);
    });
    svg.appendChild(g);
    items[n.id] = g;
  });

  var say = document.getElementById("say"), count = document.getElementById("count");
  var prev = document.getElementById("prev"), next = document.getElementById("next");
  var play = document.getElementById("play"), voice = document.getElementById("voice");
  var step = 0, timer = null, last = DATA.steps.length - 1;

  function speak(text) {
    if (!voice.checked || !("speechSynthesis" in window)) { return; }
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  }
  function render() {
    var shown = {}, focus = {};
    for (var k = 0; k <= step; k++) {
      (DATA.steps[k].show || []).forEach(function (id) { shown[id] = true; });
    }
    (DATA.steps[step].focus || []).forEach(function (id) { focus[id] = true; });
    var hasFocus = Object.keys(focus).length > 0;
    // The two boxes at the ends of a highlighted arrow stay readable.
    var keep = {};
    DATA.edges.forEach(function (e) {
      if (focus[e.id]) { keep[e.from] = true; keep[e.to] = true; }
    });
    Object.keys(items).forEach(function (id) {
      var g = items[id];
      g.classList.toggle("hidden", !shown[id]);
      g.classList.toggle("focus", !!focus[id]);
      g.classList.toggle("dim", !!shown[id] && hasFocus && !focus[id] && !keep[id]);
    });
    say.textContent = DATA.steps[step].say;
    count.textContent = "Step " + (step + 1) + " of " + DATA.steps.length;
    prev.disabled = step === 0;
    next.disabled = step === last;
    speak(say.textContent);
  }
  function go(i) { step = Math.max(0, Math.min(last, i)); render(); }
  function stop() { if (timer) { clearTimeout(timer); } timer = null; play.textContent = "Play"; }
  function delayFor(i) { return Math.max(2500, DATA.steps[i].say.split(/\s+/).length * 420); }
  function tick() {
    if (step >= last) { stop(); return; }
    go(step + 1);
    timer = setTimeout(tick, delayFor(step));
  }

  prev.addEventListener("click", function () { stop(); go(step - 1); });
  next.addEventListener("click", function () { stop(); go(step + 1); });
  play.addEventListener("click", function () {
    if (timer) { stop(); return; }
    if (step >= last) { go(0); }
    play.textContent = "Pause";
    timer = setTimeout(tick, delayFor(step));
  });
  voice.addEventListener("change", function () {
    if (voice.checked) { speak(say.textContent); }
    else if ("speechSynthesis" in window) { window.speechSynthesis.cancel(); }
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "ArrowRight") { stop(); go(step + 1); }
    if (e.key === "ArrowLeft") { stop(); go(step - 1); }
  });
  go(0);
})();
</script>
</body>
</html>
```
