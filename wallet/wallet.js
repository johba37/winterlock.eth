// The Wallet page: What's inside (W-2). A plain script, no modules: load design/visuals/kit.js
// first. Without it every part's sentence shows and the light rests mid-link. With it, each part
// is a button that opens its sentence and closes any other; the button again, or Escape, closes it.
// A band of light crosses the last link, from the browser to the Safe: at rest a third of --loop,
// crossing half of it (the CSS transition is calc(var(--loop) / 2)), at the Safe half of it, an
// 8 s loop. WLV.loop pauses it off screen and holds the still frame with reduced motion.
(function () {
  "use strict";
  const WLV = window.WLV;
  if (!WLV) return;

  // The shortest loop anything may run, from --loop (6 s).
  const LOOP = parseFloat(WLV.css("--loop")) || 6;

  document.querySelectorAll("[data-w2]").forEach((root) => {
    const parts = Array.from(root.querySelectorAll(".w2__part"));
    const sayOf = (b) => document.getElementById(b.getAttribute("aria-controls"));
    const set = (b, open) => {
      b.setAttribute("aria-expanded", open ? "true" : "false");
      sayOf(b).hidden = !open;
    };
    parts.forEach((b) => {
      set(b, false);
      b.addEventListener("click", () => {
        const open = b.getAttribute("aria-expanded") !== "true";
        parts.forEach((o) => set(o, o === b && open));
      });
    });
    root.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      const b = parts.find((o) => o.getAttribute("aria-expanded") === "true");
      if (!b) return;
      set(b, false);
      b.focus();
    });
    const hint = root.parentElement.querySelector("[data-w2-hint]");
    if (hint) hint.hidden = false;

    // data-phase: "0" at rest, "1" crossing, "2" arrived, "still" with reduced motion.
    const PHASES = [LOOP / 3, LOOP / 2, LOOP / 2];
    const period = PHASES[0] + PHASES[1] + PHASES[2];
    let shown = "";
    const phase = (p) => { if (p !== shown) { shown = p; root.dataset.phase = p; } };
    if (!WLV.reduced()) phase("0");
    WLV.loop(root.querySelector(".w2__link--sign") || root, (t) => {
      if (WLV.reduced()) { phase("still"); return false; }
      let u = t % period, s = 0;
      while (s < 2 && u >= PHASES[s]) { u -= PHASES[s]; s++; }
      phase(String(s));
      return Math.max(0.05, PHASES[s] - u);
    });
  });
})();
