// Security page: the eight parts as bands that each open one sentence, and the check's output
// printed once, a line at a time. Load after visuals/kit.js: motion runs through WLV.loop, so it
// pauses off screen and shows its end state with reduced motion. Without this script the page shows
// the list of parts and the whole output.
(function () {
  "use strict";
  const WLV = window.WLV;

  // A duration token in seconds ("600ms" or "6s").
  const seconds = (name) => {
    const v = WLV ? WLV.css(name) : "";
    const n = parseFloat(v);
    return /ms$/.test(v) ? n / 1000 : n;
  };

  // Shows `count` things one at a time, `step` seconds apart, once, from when `el` comes on screen:
  // show(n) with n from 0 up to count. With reduced motion, or without kit.js, show(count) at once.
  // Returns a function that shows them all now.
  const oneByOne = (el, count, step, show) => {
    if (!WLV || WLV.reduced() || !(step > 0)) {
      show(count);
      return () => {};
    }
    let shown = 0;
    let loop = null;
    const finish = () => {
      if (loop) { loop.stop(); loop = null; }
      if (shown < count) { shown = count; show(count); }
    };
    show(0);
    loop = WLV.loop(el, (t) => {
      // The first comes one step in. A frame that lands a hair early, by rounding, still counts.
      const n = Math.min(count, Math.floor(t / step + 1e-6));
      if (n > shown) { shown = n; show(n); }
      if (shown >= count) { finish(); return false; }
      return (shown + 1) * step - t;
    }, { stillT: count * step });
    return finish;
  };

  /* ---- The eight parts ------------------------------------------------------------------------ */

  const pieces = document.getElementById("sec-pieces");
  const list = document.querySelector(".sec-parts");
  if (pieces && list) {
    const panel = document.getElementById("sec-panel");
    const panelState = document.getElementById("sec-panel-state");
    const panelStateText = document.getElementById("sec-panel-state-text");
    const panelTitle = document.getElementById("sec-panel-title");
    const panelText = document.getElementById("sec-panel-text");
    const closeButton = document.getElementById("sec-panel-close");
    const say = document.getElementById("sec-say");
    const tiles = Array.from(pieces.querySelectorAll(".sec-tile"));

    // The list is the one source of the words: a tile's part is read from its list item.
    const part = (tile) => {
      const li = document.getElementById(tile.dataset.part);
      const mark = li.querySelector(".state-mark");
      const sentence = li.querySelector("p:not(.state-mark)").cloneNode(true);
      const title = sentence.querySelector("strong");
      const name = title.textContent.trim().replace(/\.$/, "");
      title.remove();
      return { mark, name, text: sentence.textContent.trim() };
    };

    list.hidden = true;
    pieces.hidden = false;

    // The proved bands fill with amber one by one, once, when the board comes on screen.
    const bands = tiles
      .filter((t) => part(t).mark.classList.contains("state-mark--protected"))
      .map((t) => t.querySelector(".sec-band"));
    const fillAll = oneByOne(pieces.querySelector(".sec-board"), bands.length, seconds("--duration-fill"), (n) => {
      bands.forEach((band, i) => { band.dataset.state = i < n ? "proved" : "pending"; });
    });

    let current = null;
    const open = (tile) => {
      const p = part(tile);
      fillAll();
      current = tile;
      tiles.forEach((t) => t.setAttribute("aria-expanded", String(t === tile)));
      panelState.className = p.mark.className;
      panelStateText.textContent = p.mark.textContent.trim();
      panelTitle.textContent = p.name;
      panelText.textContent = p.text;
      panel.hidden = false;
      say.textContent = p.name + ". " + panelStateText.textContent + ". " + p.text;
    };
    const close = (returnFocus) => {
      if (!current) return;
      const tile = current;
      current = null;
      tiles.forEach((t) => t.setAttribute("aria-expanded", "false"));
      panel.hidden = true;
      say.textContent = "";
      if (returnFocus) tile.focus();
    };

    tiles.forEach((t) => t.addEventListener("click", () => {
      if (current === t) close(false);
      else open(t);
    }));
    closeButton.addEventListener("click", () => close(true));
    pieces.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && current) {
        e.preventDefault();
        close(true);
      }
    });
  }

  /* ---- The check's output --------------------------------------------------------------------- */

  // Printed again once, a line every 0.6 s, when it comes on screen. A tap on it shows every line.
  const out = document.getElementById("sec-run-out");
  if (out) {
    const rows = Array.from(out.children);
    const showAll = oneByOne(out, rows.length, seconds("--duration-fill"), (n) => {
      rows.forEach((row, i) => row.classList.toggle("is-waiting", i >= n));
    });
    out.addEventListener("pointerdown", showAll);
  }
})();
