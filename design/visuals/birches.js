// V-32: birch shadows. A stand of birches on snow, gouache-flat, with bands of low amber light
// crossing the trunks at the slant and drifting slowly down them (one tile every 24 s). Inline SVG,
// seeded, so it is the same drawing on every load. While the page scrolls past it, the glimpse
// (kit.js) shows the hashes behind it, drifting with the light and brightening and dimming with it.
// Decoration only: aria-hidden.
// A plain script: load kit.js first. Mount: <div class="breaker" data-v="V-32"></div>.
(function () {
  "use strict";
  const WLV = window.WLV;
  const { n1, box, poly, rect, use, svg, wobble } = WLV.draw;

  const W = 1600, H = 900, PERIOD = 540, T = 24;

  // Bands of low light rising at the slant (y = c - slope·x), as polygons over x0..x1. One tile of
  // `count` bands of varied width repeats every `period` units of c from cFrom to cTo, with one
  // period to spare on each side, so moving the group down by one period loops without a seam.
  const lightBands = (r, o) => {
    const slope = WLV.slantSlope(), gap = o.period / o.count, tile = [];
    for (let i = 0; i < o.count; i++) {
      const w = Math.min(o.wMin + r() * (o.wMax - o.wMin), gap * 0.9);
      tile.push([i * gap + r() * (gap - w), w]);
    }
    const out = [];
    for (let base = o.cFrom - o.period; base < o.cTo + o.period; base += o.period) {
      for (const [at, w] of tile) {
        const c1 = base + at, c2 = c1 + w;
        out.push([[o.x0, c1 - slope * o.x0], [o.x1, c1 - slope * o.x1], [o.x1, c2 - slope * o.x1], [o.x0, c2 - slope * o.x0]]);
      }
    }
    return out;
  };

  const drawBirches = (uid) => {
    const r = WLV.rng(3232), GY = 560;
    let defs = "<defs>", body = "", clip = "", shadows = "";
    body += rect(0, 0, W, H, "bg") + poly(wobble(box(-20, 300, W + 40, 270), 3, 60, r), "bg-far");
    for (let i = 0; i < 18; i++) {
      const x = r() * W, w = 4 + r() * 9;
      body += poly(wobble([[x, -10], [x + w, -10], [x + w * 1.06, GY + 12], [x - w * 0.06, GY + 12]], 0.7, 70, r), "trunk-far");
    }
    const ground = wobble([[-20, GY], [W + 20, GY - 8], [W + 20, H + 20], [-20, H + 20]], 3, 50, r);
    defs += poly(ground, "", ` id="${uid}-ground"`);
    body += use(`${uid}-ground`, "ground");
    clip += use(`${uid}-ground`);
    // Every shadow comes from a trunk drawn below. These are the random draws of six shadows that
    // had no tree; they draw nothing, and are kept so every trunk after them keeps its place.
    for (let i = 0; i < 6; i++) {
      const y = GY + 30 + ((H - GY - 40) * (i + r() * 0.6)) / 6, x = -40 + r() * 500, w = 400 + r() * 1100, h = 5 + r() * (6 + i * 4);
      wobble([[x, y], [x + w, y + h * 0.2], [x + w, y + h * 0.8], [x, y + h]], 1.6, 50, r);
    }

    // trunks: a mid stand, then the near ones
    const trunks = [];
    const stand = (count, wMin, wMax, bMin, bMax, tier) => {
      for (let i = 0; i < count; i++) {
        const x = ((i + 0.15 + r() * 0.7) / count) * W, w = wMin + r() * (wMax - wMin);
        const base = bMin + ((w - wMin) / (wMax - wMin || 1)) * (bMax - bMin) * 0.7 + r() * (bMax - bMin) * 0.3;
        trunks.push({ x, w, base, lean: (r() - 0.5) * (tier === "near" ? 30 : 14), tier });
      }
    };
    stand(7, 18, 34, 596, 690, "mid");
    stand(5, 46, 98, 716, 890, "near");
    trunks.sort((a, b) => a.base - b.base);

    let trunkArt = "";
    trunks.forEach((t, i) => {
      const top = -30, tw = t.w * 0.82;
      const L = (y) => { const u = (y - top) / (t.base - top); return t.x - (tw + (t.w - tw) * u) / 2 + t.lean * (1 - u); };
      const Rt = (y) => { const u = (y - top) / (t.base - top); return t.x + (tw + (t.w - tw) * u) / 2 + t.lean * (1 - u); };
      const id = `${uid}-t${i}`, near = t.tier === "near";
      const sil = wobble([[L(top), top], [Rt(top), top], [Rt(t.base), t.base], [L(t.base), t.base]], near ? 1.4 : 0.9, 60, r);
      defs += poly(sil, "", ` id="${id}"`);
      clip += use(id);
      // its shadow on the snow: a level band from its foot, away from the sun on the left
      const hs = t.w * 0.2, len = 380 + r() * 760;
      shadows += poly(wobble([[L(t.base), t.base - hs * 0.5], [t.x + len, t.base - hs * 0.15], [t.x + len, t.base + hs * 0.2], [L(t.base), t.base + hs * 0.5]], 1.2, 50, r), "snow-shade");
      let s = use(id, near ? "trunk" : "trunk-mid");
      // the side away from the light, in violet shade
      const f = 0.62;
      const sx = (y) => L(y) + (Rt(y) - L(y)) * f;
      s += poly(wobble([[sx(top), top], [Rt(top), top], [Rt(t.base), t.base], [sx(t.base), t.base]], 0.8, 60, r), near ? "trunk-shade" : "trunk-mid-shade");
      // bark: level dark marks, a few eyes, a dark foot
      const height = t.base - top, marks = Math.round((height / (near ? 32 : 56)) * (0.7 + r() * 0.5));
      for (let k = 0; k < marks; k++) {
        const y = top + 20 + r() * (height - 60), lx = L(y), w = Rt(y) - lx;
        const mw = w * (0.18 + r() * 0.5), mx = lx + w * 0.06 + r() * (w * 0.88 - mw), mh = 1.6 + r() * (t.w / 16);
        s += poly(wobble(box(mx, y, mw, mh), 0.5, 12, r), near ? "bark" : "bark-mid");
      }
      for (let k = 0; k < (near ? 2 : 1); k++) {
        // an eye: a flat dark lens where a branch was
        const y = top + 80 + r() * (height * 0.7), lx = L(y), w = Rt(y) - lx, cx = lx + w * (0.3 + r() * 0.4), ew = w * 0.3, eh = 3 + t.w / 14;
        s += poly([[cx - ew, y + eh * 0.35], [cx - ew * 0.3, y], [cx + ew * 0.3, y], [cx + ew, y + eh * 0.35], [cx + ew * 0.2, y + eh], [cx - ew * 0.2, y + eh]], near ? "bark" : "bark-mid");
      }
      if (near) {
        // the darker bark at the foot, broken
        const y0 = t.base - height * (0.025 + r() * 0.02), wl = Rt(y0) - L(y0);
        s += poly(wobble([[L(y0), y0 + 8], [L(y0) + wl * 0.45, y0], [L(y0) + wl * 0.6, y0 + 10], [Rt(t.base) - wl * 0.15, t.base - 2], [L(t.base), t.base]], 1.4, 12, r), "bark-mid");
      }
      trunkArt += s;
    });

    const bands = lightBands(r, { x0: -40, x1: W + 40, cFrom: 0, cTo: H + WLV.slantSlope() * (W + 40), period: PERIOD, count: 4, wMin: 22, wMax: 112 });
    const light = bands.map((p) => poly(wobble(p, 2.4, 70, r), "light")).join("");
    defs += `<clipPath id="${uid}-lit">${clip}</clipPath></defs>`;
    body += shadows + trunkArt;
    body += `<g clip-path="url(#${uid}-lit)"><g id="${uid}-light" class="s-light-group">${light}</g></g>`;
    return svg(W, H, defs + body);
  };

  WLV.register("V-32", (el) => {
    const uid = WLV.uid("birches");
    el.innerHTML = drawBirches(uid);
    const light = el.querySelector(`#${uid}-light`);
    // The light drifts down the trunks, one tile every T seconds; the still frame is at 9 s.
    let lit = 0;
    WLV.loop(el, (t) => {
      lit = t;
      light.setAttribute("transform", `translate(0 ${n1(PERIOD * ((t / T) % 1))})`);
    }, { fps: 24, stillT: 9 });
    // The glimpse behind the picture (kit.js) drifts down with the light, at the light's pace in
    // pixels of the drawing as it is cut to the box (xMidYMax slice), and paints the light again
    // each time it reads the picture's colours, so its characters brighten and dim with the light.
    WLV.glimpse(el, { moving: ".s-light-group", drift: (w, h) => PERIOD * (lit / T) * Math.max(w / W, h / H) });
  });
})();
