// The Wallet page: What's inside (W-2). A plain script, no modules: load design/visuals/kit.js
// first. The parts open their sentences through the reveal (design/visuals/reveal.js); this script
// runs only the light. Without it the light rests mid-link.
// A band of light crosses the last link, from the browser to the Safe: at rest a third of --loop,
// crossing half of it (the CSS transition is calc(var(--loop) / 2)), at the Safe half of it, an
// 8 s loop. WLV.loop pauses it off screen and holds the still frame with reduced motion.
(function () {
  "use strict";
  const WLV = window.WLV;
  if (!WLV || !WLV.loop) return;

  // The shortest loop anything may run, from --loop (6 s).
  const LOOP = parseFloat(WLV.css("--loop")) || 6;

  document.querySelectorAll("[data-w2]").forEach((root) => {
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
