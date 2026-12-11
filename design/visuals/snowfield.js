// V-31: a snowfield in alpenglow duotone, the code-drawn stand-in for a full-bleed photograph.
// Two inks, dusk pink for lit snow and sky blue for shadow, and their overprint: a range with its
// sunward faces lit, and a snowfield with lee shadows behind each drift, wider toward the viewer.
// A still drawing, seeded, the same on every load. While the page scrolls past it, the glimpse
// (kit.js) shows the hashes behind it. Decoration only: aria-hidden.
// A plain script: load kit.js first. Mount: <div class="breaker" data-v="V-31"></div>.
(function () {
  "use strict";
  const WLV = window.WLV;
  const { poly, rect, svg } = WLV.draw;

  const W = 1600, H = 900, HORIZON = 392, SUN_X = 260;

  // A mountain range across 0..w over `base`: alternating valleys and peaks (point[2] is -1 for a
  // valley, 1 for a peak), with two rocky shoulders between each pair (point[2] = 0). `lift(x)`
  // scales a peak's height (1 = full).
  const ridge = (r, w, base, hMin, hMax, stepMin, stepMax, lift) => {
    const keys = [[-60, base - hMin * 0.3, -1]];
    let x = -60, up = true;
    while (x < w + 60) {
      x += stepMin + r() * (stepMax - stepMin);
      const f = lift ? lift(x) : 1;
      const h = up ? (hMin + r() ** 1.4 * (hMax - hMin)) * f : r() * hMin * 0.5 * f;
      keys.push([x, base - h, up ? 1 : -1]);
      up = !up;
    }
    const out = [keys[0]];
    for (let i = 1; i < keys.length; i++) {
      const a = keys[i - 1], b = keys[i], dx = b[0] - a[0];
      for (const t of [0.34, 0.68]) out.push([a[0] + dx * t, a[1] + (b[1] - a[1]) * t + (r() - 0.5) * 0.2 * dx, 0]);
      out.push(b);
    }
    return out;
  };

  // The face of each peak that looks toward the sun at x = sunX: the outline from the peak down to
  // the next valley on the sun's side, closed by a foot below the peak.
  const litFaces = (pts, base, sunX) => {
    const out = [];
    const keyAt = (i, step) => { for (let j = i + step; j >= 0 && j < pts.length; j += step) if (pts[j][2]) return j; return -1; };
    pts.forEach((p, i) => {
      if (p[2] !== 1) return;
      const toward = p[0] < sunX ? 1 : -1, j = keyAt(i, toward);
      if (j < 0) return;
      const run = pts.slice(Math.min(i, j), Math.max(i, j) + 1).map((q) => [q[0], q[1]]);
      out.push(run.concat([[p[0] + (pts[j][0] - p[0]) * 0.3, base]]));
    });
    return out;
  };

  // A wind-carved snow edge: three seeded sines around y, sampled every `step` units.
  const waveLine = (r, w, y, amp, step) => {
    const k = [0, 1, 2].map((i) => ({ f: ((0.7 + r() * 1.4) * (i + 1) * 2 * Math.PI) / w, p: r() * 2 * Math.PI, a: amp / (i + 1.3) }));
    const out = [];
    for (let x = -20; x <= w + 20; x += step) out.push([x, y + k.reduce((s, q) => s + q.a * Math.sin(q.f * x + q.p), 0)]);
    return out;
  };

  // The parts of a band under `line` that are deeper than `min`: one polygon per run, so a shadow
  // that thins to nothing leaves no hairline behind.
  const runs = (line, depth, min) => {
    const out = [];
    let run = [];
    const close = () => { if (run.length > 1) out.push(run.map((p) => [p[0], p[1]]).concat(run.slice().reverse().map((p) => [p[0], p[1] + p[2]]))); run = []; };
    for (const [x, y] of line) {
      const d = depth(x);
      if (d > min) run.push([x, y, d]);
      else close();
    }
    close();
    return out;
  };

  const drawSnowfield = () => {
    const r = WLV.rng(3131);
    let b = rect(0, 0, W, HORIZON + 40, "duo-shadow");
    const range = ridge(r, W, HORIZON + 6, 90, 250, 120, 300, (x) => 0.55 + 0.45 * Math.abs(Math.sin(x / 520)));
    b += poly(range.concat([[W + 60, HORIZON + 40], [-60, HORIZON + 40]]), "duo-mid");
    for (const f of litFaces(range, HORIZON + 6, SUN_X)) b += poly(f, "duo-lit");
    b += rect(0, HORIZON, W, H - HORIZON, "duo-lit");
    const n = 15;
    for (let i = 0; i < n; i++) {
      const f = i / (n - 1), y = HORIZON + 6 + (H - HORIZON) * f ** 1.45, h = 5 + 74 * f * f;
      const line = waveLine(r, W, y, 1.5 + 9 * f, 16);
      const fq = (2 * Math.PI) / (300 + r() * 500), ph = r() * 2 * Math.PI, fq2 = (2 * Math.PI) / (110 + r() * 160), ph2 = r() * 2 * Math.PI;
      const depth = (x) => h * Math.max(0, 0.15 + 0.75 * Math.sin(fq * x + ph) + 0.3 * Math.sin(fq2 * x + ph2));
      for (const pl of runs(line, (x) => depth(x) * 1.28, 0.6)) b += poly(pl, "duo-mid");
      for (const pl of runs(line, depth, 0.5)) b += poly(pl, "duo-shadow");
    }
    return svg(W, H, b);
  };

  // The drawing is still. The glimpse behind it (kit.js) pauses off screen and is off with reduced
  // motion by itself.
  WLV.register("V-31", (el) => {
    el.innerHTML = drawSnowfield();
    WLV.glimpse(el);
  });
})();
