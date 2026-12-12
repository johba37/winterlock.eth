// V-41: the feature pictures (F-1, "pictures in characters"). Each feature of the extension gets a
// small picture drawn in DM Mono characters, the # mark's family, with its light in amber, beside
// its point in a ruled list. Hovering the feature with a mouse or pen, giving it keyboard focus, or
// tapping it plays the picture once: a front crosses it at the slant (18.3°), quick at first and
// slowing on the system's ease (--ease), and each character it reaches shows a hex digit lit amber
// for one beat, then settles back to its own glyph and colour. Nothing moves by itself. With reduced
// motion the pictures stay still. Decoration only: kit.js sets aria-hidden on each picture, and the
// feature's words carry the meaning.
//
// A plain script, no modules: load kit.js first. It adds its own few rules to the page once (a
// <style id="wlv-features">, values from tokens.css only), so a page needs no CSS of its own for it.
// Without JavaScript each picture shows as plain DM Mono text (base.css's <pre>) above its words.
//
// The markup: a .ruled-list (components.css) of features. A feature takes keyboard focus, so focus
// plays it as hover does; its name and sentence label and describe it. A picture is at most 14
// characters wide and 6 rows tall; .g-a marks its light (amber), .g-m a muted part. Its text starts
// on the line after <pre ...>, at the line's start, as a <pre> keeps every space. "Next version",
// for a feature not released yet, is a pending state mark in .feature__when.
//
//   <ul class="ruled-list">
//     <li class="feature" tabindex="0" aria-labelledby="f-n1" aria-describedby="f-s1">
//   <pre class="feature__pic" data-v="V-41" aria-hidden="true">
//   .---------.
//   |<span class="g-a">#</span>  ===== |
//   '---------'
//   </pre>
//       <span class="feature__text">
//         <b id="f-n1">The feature’s name</b>
//         <span id="f-s1">One sentence on what it does.</span>
//       </span>
//     </li>
//   </ul>
//
// The knobs, below: CROSS, the seconds the front takes to cross a picture; BEAT, the seconds a
// stirred character shows its hex; LIMIT and WINDOW, at most LIMIT changes of one character within
// WINDOW seconds, so no character changes more than 3 times a second. A play lasts CROSS + BEAT,
// 0.84 s (the exploration's took 1.58 s: a linear 0.9 s front and two beats of hex). Only the
// characters that change are touched.
(function () {
  "use strict";
  const WLV = window.WLV;
  if (!WLV || !WLV.register) return;

  const CROSS = 0.5, BEAT = 0.34, LIMIT = 3, WINDOW = 1.05;
  const ADVANCE = 0.6; // DM Mono's advance, in em
  const HEX = "0123456789abcdef";

  // A feature: its picture beside its words, one under the other on a narrow phone. The picture's
  // box is 14 characters by 6 rows whatever it holds, so the words line up.
  const CSS = `
.feature {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: start;
  gap: var(--space-4);
}
.feature__pic {
  width: 14ch;
  height: calc(var(--text-mono) * var(--leading-tight) * 6);
  overflow: hidden;
  font-weight: var(--weight-medium);
  line-height: var(--leading-tight);
  color: var(--heading-color);
}
.feature__pic :is(.g-a, .g-s) { color: var(--state-amber); }
.feature__pic .g-m { color: var(--text-muted); }
.feature__text {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}
.feature__when {
  display: block;
  margin-top: var(--space-1);
}
@media (max-width: 26em) {
  .feature {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-2);
  }
}`;
  if (!document.getElementById("wlv-features")) {
    const style = document.createElement("style");
    style.id = "wlv-features";
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  // The picture's rows, each a list of { ch, cls }: a character of the <pre>'s text and the class of
  // the span around it ("" outside one).
  const read = (pre) => {
    const rows = [[]];
    const walk = (node, cls) => node.childNodes.forEach((n) => {
      if (n.nodeType === 3) {
        for (const ch of n.nodeValue) {
          if (ch === "\n") rows.push([]);
          else rows[rows.length - 1].push({ ch, cls });
        }
      } else if (n.nodeType === 1) walk(n, n.getAttribute("class") || cls);
    });
    walk(pre, "");
    while (rows.length && !rows[rows.length - 1].length) rows.pop();
    return rows;
  };

  // When the front reaches the share y of its way, as a share of CROSS: the inverse of --ease, the
  // system's one soft ease (a cubic-bezier in tokens.css). Linear if --ease isn't a cubic-bezier.
  const easeInverse = (el) => {
    const m = /cubic-bezier\(([^)]*)\)/.exec(WLV.css("--ease", el));
    const p = m ? m[1].split(",").map(Number) : [];
    if (p.length !== 4 || p.some(isNaN)) return (y) => y;
    const [x1, y1, x2, y2] = p;
    const at = (a, b, s) => 3 * a * s * (1 - s) * (1 - s) + 3 * b * s * s * (1 - s) + s * s * s;
    return (y) => {
      let lo = 0, hi = 1;
      for (let i = 0; i < 24; i++) {
        const s = (lo + hi) / 2;
        if (at(y1, y2, s) < y) lo = s; else hi = s;
      }
      return at(x1, x2, (lo + hi) / 2);
    };
  };

  WLV.register("V-41", (pre) => {
    const item = pre.closest(".feature") || pre.parentElement;
    const rows = read(pre);

    // A span for each character that isn't a space; the spaces stay text.
    const frag = document.createDocumentFragment(), cells = [];
    rows.forEach((row, r) => {
      if (r) frag.appendChild(document.createTextNode("\n"));
      let gap = "";
      row.forEach((still, c) => {
        if (still.ch === " ") { gap += " "; return; }
        if (gap) { frag.appendChild(document.createTextNode(gap)); gap = ""; }
        const el = document.createElement("span");
        el.textContent = still.ch;
        if (still.cls) el.className = still.cls;
        frag.appendChild(el);
        cells.push({ r, c, el, still, ch: still.ch, cls: still.cls, changed: [] });
      });
    });
    pre.textContent = "";
    pre.appendChild(frag);
    if (!cells.length) return;

    // Where the front reaches each character: a line at the slant, leaning right, crossing from left
    // to right, its pace the ease.
    const k = WLV.slantSlope(), lead = parseFloat(WLV.css("--leading-tight", pre)) || 1.2;
    const last = rows.length - 1, ease = easeInverse(pre);
    cells.forEach((cell) => { cell.u = cell.c * ADVANCE + (last - cell.r) * lead * k; });
    const lo = Math.min(...cells.map((x) => x.u)), hi = Math.max(...cells.map((x) => x.u));
    cells.forEach((cell) => { cell.at = hi > lo ? ease((cell.u - lo) / (hi - lo)) * CROSS : 0; });

    const now = () => performance.now() / 1000;
    // Shows ch in class cls, unless the character already changed LIMIT times within WINDOW seconds:
    // then it waits for a later frame. `force` puts it back at once (reduced motion switched on).
    const paint = (cell, ch, cls, t, force) => {
      if (ch === cell.ch && cls === cell.cls) return;
      const n = cell.changed.length;
      if (!force && n >= LIMIT && t - cell.changed[n - LIMIT] < WINDOW) return;
      cell.el.textContent = ch;
      cell.el.className = cls;
      cell.ch = ch;
      cell.cls = cls;
      cell.changed.push(t);
      if (cell.changed.length > LIMIT) cell.changed.shift();
    };

    let running = false, plays = 0, start = 0, nth = 0;
    const frame = () => {
      const t = now(), e = t - start, still = WLV.reduced();
      let busy = false;
      for (const cell of cells) {
        const stirred = !still && e >= cell.at && e < cell.at + BEAT;
        if (stirred) paint(cell, HEX[(cell.c * 7 + cell.r * 3 + nth * 5) % 16], "g-s", t, false);
        else paint(cell, cell.still.ch, cell.still.cls, t, still);
        // one the front hasn't reached, one still stirred, or one whose settling had to wait
        if ((!still && e < cell.at) || cell.ch !== cell.still.ch || cell.cls !== cell.still.cls) busy = true;
      }
      if (busy) requestAnimationFrame(frame);
      else running = false;
    };
    const play = () => {
      if (running || WLV.reduced()) return;
      running = true;
      start = now();
      nth = plays++;
      requestAnimationFrame(frame);
    };
    item.addEventListener("pointerenter", (e) => { if (e.pointerType !== "touch") play(); });
    item.addEventListener("focus", play);
    item.addEventListener("click", play);
    if (item.matches(":focus")) play(); // focused before it mounted
  });
})();
