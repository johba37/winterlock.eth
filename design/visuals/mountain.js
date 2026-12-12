// V-17: the mountain that closes every page, just above the footer (M-2, chosen on
// 10 Dec). A range in three layers drawn in characters, far to near, the far one palest. The sun is
// low on the left at the slant: sunlit snow glows amber at the summits that face it, then warm, then
// pink down the slopes; shadow is violet and blue. A still band of dusk lies in the sky above the far
// ridge, and a fringe of conifer tips runs into the footer. At rest the mountain is still and asks
// for no frames. A moving pointer stirs the characters near it, as on the # mark (V-15): they turn to
// hex and light up in amber, then settle back to their own characters and colours in about a second.
// A tap stirs them once; with reduced motion nothing stirs. Cheap: the scene is printed once per size
// into an offscreen canvas; while it is stirred, only the cells whose character or colour changes are
// drawn, and a cell that settles is copied back from the print. Seeded, so it is the same drawing on
// every load. Decoration only: aria-hidden.
// A plain script: load kit.js first. Mount: <div class="page-end" data-v="V-17"></div>.
(function () {
  "use strict";
  const WLV = window.WLV;

  /* ---------------------------------------------------------------------------- noise */

  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const smooth = (a, b, v) => { v = clamp01((v - a) / (b - a)); return v * v * (3 - 2 * v); };

  // Seeded 2D gradient noise, about -1 to 1.
  const makeNoise = (seed) => {
    const r = WLV.rng(seed), perm = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
    const p = new Uint8Array(512), gx = new Float32Array(256), gy = new Float32Array(256);
    for (let i = 0; i < 512; i++) p[i] = perm[i & 255];
    for (let i = 0; i < 256; i++) { const a = r() * Math.PI * 2; gx[i] = Math.cos(a); gy[i] = Math.sin(a); }
    const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
    return (x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, X = xi & 255, Y = yi & 255;
      const g = (i, j, dx, dy) => { const h = p[p[X + i] + Y + j]; return gx[h] * dx + gy[h] * dy; };
      const u = fade(xf), v = fade(yf);
      const a = g(0, 0, xf, yf), b = g(1, 0, xf - 1, yf), c = g(0, 1, xf, yf - 1), d = g(1, 1, xf - 1, yf - 1);
      return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 1.41;
    };
  };
  // Ridged multifractal noise, 0 to 1: sharp crests where the base noise crosses zero.
  const ridged = (n, x, y, oct) => {
    let sum = 0, amp = 0.5, norm = 0, f = 1, w = 1;
    for (let o = 0; o < oct; o++) {
      let s = 1 - Math.abs(n(x * f, y * f));
      s = s * s * w;
      w = clamp01(s * 2);
      sum += s * amp; norm += amp; amp *= 0.5; f *= 2.03;
    }
    return sum / norm;
  };

  /* ------------------------------------------------------------------------ the range */

  // Three layers of terrain, far to near, in band heights: x across, y into the picture, z up. A layer
  // is built the way a painter builds a mountain: a crest line roughened by midpoint displacement, and
  // arêtes running down from its summits toward the viewer. A point's height is that of the nearest
  // ridge less a concave fall-off, so faces form between the arêtes and couloirs where two faces meet.
  //   crest: key points [x, z], left to right; edge: the height range of the crest generated beyond
  //   them; fall: steepness of faces that look left, right, out of the picture and back into it;
  //   gamma below 1 makes faces steep at the ridge and easing toward the foot; fade: how far the
  //   layer's colours pale toward the snow; glow: the heights over which its alpenglow grows.
  const FAR = {
    fade: 0.5, lift: 0.1, crestY: 0.5, y: [-1, 1.4],
    crest: [[-2.8, 0.42], [-2.3, 0.5], [-1.95, 0.4], [-1.6, 0.55], [-1.15, 0.43], [-0.7, 0.56], [-0.35, 0.44],
      [0.2, 0.47], [0.75, 0.36], [1.15, 0.6], [1.5, 0.44], [1.95, 0.52], [2.4, 0.41], [2.8, 0.49]],
    edge: [0.38, 0.52], rough: 0.55, fall: [1.3, 1.3, 1.3, 1.3], gamma: 0.85,
    spurs: { min: 0.44, len: 0.9, lean: 0.4 },
    ribs: 0.02, texture: 0.06, freq: [3, 1.5], bands: null,
    snowSlope: 2.2, snowLine: 0.05,
    glow: [0.22, 0.56]
  };
  // The middle layer carries the dominant peak.
  const MID = {
    fade: 0.08, lift: 0, crestY: 0.4, y: [-1.2, 1.4],
    crest: [[-2.9, 0.3], [-2.2, 0.38], [-1.7, 0.3], [-1.2, 0.42], [-0.8, 0.58], [-0.45, 0.72], [-0.1, 0.88],
      [0.22, 1.0], [0.34, 0.86], [0.46, 0.84], [0.6, 0.56], [0.8, 0.42], [1.35, 0.42], [1.75, 0.34], [2.2, 0.38]],
    edge: [0.2, 0.34], rough: 0.3, fall: [1.35, 1.0, 1.1, 1.5], gamma: 0.82,
    spurs: { min: 0.4, len: 1.25, lean: 0.5 },
    ribs: 0.03, texture: 0.08, freq: [2.4, 1.2],
    bands: { step: 0.16, width: 0.18, gap: 0.2 },
    snowSlope: 1.6, snowLine: 0.14,
    glow: [0.3, 0.95]
  };
  const NEAR = {
    fade: 0, lift: -0.02, crestY: 0.2, y: [-1.2, 1],
    crest: [[-2.8, 0.3], [-2.2, 0.34], [-1.6, 0.25], [-1.0, 0.29], [-0.4, 0.2], [0.2, 0.24], [0.8, 0.31], [1.4, 0.26],
      [2.0, 0.35], [2.6, 0.28]],
    edge: [0.24, 0.34], rough: 0.25, fall: [0.9, 0.9, 0.8, 1.2], gamma: 0.9,
    spurs: { min: 0.27, len: 1.2, lean: 0.5 },
    ribs: 0.02, texture: 0.08, freq: [2.6, 1.4], bands: null,
    snowSlope: 1.3, snowLine: 0.16,
    glow: [0.15, 0.34]
  };
  // The band: centre of the view, its bottom and top in band heights, how far the far layers rise
  // (tilt), the narrowest aspect before the range is squeezed, the valley out of the sun, the height
  // of the conifer fringe in rows, and where the dusk band starts.
  const S = { seed: 2202, centre: 0.15, bottom: -0.02, top: 1.1, tilt: 0.1, minAspect: 2.6, valley: 0.22, foot: 3.2,
    sky: 0.76, layers: [FAR, MID, NEAR] };

  // The light: a low sun on the left at the slant, 18.3° above the horizon, turned a little toward the
  // viewer so faces looking out of the picture catch some of it.
  const SUN_ELEV = (18.3 * Math.PI) / 180, SUN_TURN = (30 * Math.PI) / 180;
  const SUN = [-Math.cos(SUN_ELEV) * Math.cos(SUN_TURN), -Math.cos(SUN_ELEV) * Math.sin(SUN_TURN), Math.sin(SUN_ELEV)];

  // Midpoint displacement: each round puts a point between every pair, moved by an amount that shrinks
  // with the segment, so the roughness looks the same at every scale.
  const refine = (pts, r, rough, rounds) => {
    let p = pts;
    for (let k = 0; k < rounds; k++) {
      const out = [p[0]];
      for (let i = 1; i < p.length; i++) {
        const a = p[i - 1], b = p[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        out.push([(a[0] + b[0]) / 2 + (r() - 0.5) * len * 0.12, (a[1] + b[1]) / 2 + (r() - 0.5) * len * 0.3,
          Math.max(0.02, (a[2] + b[2]) / 2 + (r() - 0.5) * len * rough)], b);
      }
      p = out;
    }
    return p;
  };

  // A layer's ridges: the crest, with generated peaks and cols beyond the key points out to ±12, and an
  // arête from every summit that stands out. The same seed gives the same ridges at any width.
  const ridges = (L, seed) => {
    const r = WLV.rng(seed), [e0, e1] = L.edge, key = L.crest.map(([x, z]) => [x, L.crestY, z]);
    const gen = (x, i) => [x, L.crestY + (r() - 0.5) * 0.3, i % 2 ? e0 + r() * (e1 - e0) * 0.3 : e0 + (e1 - e0) * (0.5 + r() * 0.5)];
    const left = [], right = [];
    for (let x = key[0][0], i = 0; x > -12; i++) { x -= 0.28 + r() * 0.32; left.unshift(gen(x, i)); }
    for (let x = key[key.length - 1][0], i = 0; x < 12; i++) { x += 0.28 + r() * 0.32; right.push(gen(x, i)); }
    const crest = refine([...left, ...key, ...right], r, L.rough, 4);
    const lines = [crest];
    const W = 6;
    for (let i = W; i < crest.length - W; i++) {
      const [x, y, z] = crest[i];
      if (z < L.spurs.min) continue;
      let top = true;
      for (let j = i - W; j <= i + W && top; j++) if (crest[j][2] > z) top = false;
      if (!top) continue;
      const s = WLV.rng(seed * 31 + i), len = L.spurs.len * z, lean = (s() - 0.5) * 2 * L.spurs.lean;
      const pts = [0, 0.3, 0.6, 1].map((t) => [x + lean * len * t, y - len * t, z * Math.pow(1 - t * 0.92, 1.5)]);
      lines.push(refine(pts, s, L.rough * 0.8, 3));
    }
    return lines;
  };

  // One layer's height field. sample(x, y) returns [height, distance to the ridge that set it].
  const layerField = (L, seed, x0, x1) => {
    const nA = makeNoise(seed), nB = makeNoise(seed + 1), nC = makeNoise(seed + 2);
    const [fl, fr, ff, fb] = L.fall, g = L.gamma, minFall = Math.min(fl, fr, ff, fb);
    const segs = [];
    for (const line of ridges(L, seed)) {
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i], dx = b[0] - a[0], dy = b[1] - a[1];
        const reach = Math.pow(Math.max(a[2], b[2]) / minFall, 1 / g);
        const s = { ax: a[0], ay: a[1], az: a[2], dz: b[2] - a[2], dx, dy, l2: dx * dx + dy * dy || 1e-9,
          x0: Math.min(a[0], b[0]) - reach, x1: Math.max(a[0], b[0]) + reach, y0: Math.min(a[1], b[1]) - reach, y1: Math.max(a[1], b[1]) + reach };
        if (s.x1 >= x0 && s.x0 <= x1) segs.push(s);
      }
    }
    // Buckets along x, so a point only looks at the ridges that can reach it.
    const BW = 0.25, bx0 = x0, buckets = [];
    for (const s of segs) {
      for (let b = Math.max(0, Math.floor((s.x0 - bx0) / BW)); b <= Math.floor((Math.min(s.x1, x1) - bx0) / BW); b++) (buckets[b] = buckets[b] || []).push(s);
    }
    const sample = (x, y) => {
      let best = 0, bestD = 9;
      for (const s of buckets[Math.floor((x - bx0) / BW)] || []) {
        if (y < s.y0 || y > s.y1 || x < s.x0 || x > s.x1) continue;
        const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (y - s.ay) * s.dy) / s.l2));
        const px = x - s.ax - t * s.dx, py = y - s.ay - t * s.dy, d = Math.hypot(px, py);
        const hz = s.az + t * s.dz;
        if (hz <= best) continue;
        // The fall-off depends on which way the face looks: left, right, out of or into the picture.
        const ax = Math.abs(px), ay = Math.abs(py), fall = d > 0 ? ((px < 0 ? fl : fr) * ax + (py < 0 ? ff : fb) * ay) / (ax + ay) : fl;
        const v = hz - fall * Math.pow(d, g);
        if (v > best) { best = v; bestD = d; }
      }
      if (best <= 0) return [0, 9];
      const z = best * (1 + L.texture * (ridged(nA, x * L.freq[0], y * L.freq[1], 4) - 0.45) * 1.6);
      return [Math.max(0, z), bestD];
    };
    return {
      sample,
      // Rock bands: thin level stripes of cliff, each broken in its own places.
      band: (x, y, z) => {
        const B = L.bands;
        if (!B) return false;
        const q = (z + 0.03 * nC(x * 3.1, y * 2.3)) / B.step, f = Math.floor(q);
        return q - f < B.width && nB(x * 3.3, f * 5.1 + 0.5) > B.gap;
      },
      noise: nC
    };
  };

  // The density ramp, light to dense, as in V-15. It ends in "#". A stirred character shows hex.
  const RAMP = " .:-=+*%#";
  const HEX = "0123456789abcdef";

  // The range on a grid of cols × rows character cells of cw × ch pixels, bottom-aligned. Returns the
  // cells drawn, each { c, r, g: character, t: tone, stir: whether the pointer stirs it (the terrain
  // and the trees, not the dusk band), f: how far it pales toward the snow }.
  const range = (cols, rows, cw, ch) => {
    const aspect = (cols * cw) / (rows * ch), span = S.top - S.bottom;
    const squeeze = Math.pow(Math.max(1, S.minAspect / aspect), 0.85);
    const unitY = (rows * ch) / span, unitX = unitY / squeeze;
    const xLeft = S.centre - (cols * cw) / 2 / unitX, dxCol = cw / unitX;
    const grid = new Array(cols * rows).fill(null);
    const top = new Float32Array(cols), gaps = new Set();
    const dither = makeNoise(S.seed + 99);
    const hx = SUN[0] / Math.hypot(SUN[0], SUN[1]), hy = SUN[1] / Math.hypot(SUN[0], SUN[1]), rise = Math.tan(SUN_ELEV);

    S.layers.forEach((L, k) => {
      // The height field, sampled once on a grid wider than the view (light comes from the left).
      const gx0 = xLeft - 1.4, gx1 = xLeft + cols * dxCol + 0.3, nx = Math.ceil((gx1 - gx0) / dxCol) + 1;
      const F = layerField(L, S.seed + k * 17, gx0, gx1);
      const gy0 = L.y[0], gy1 = L.y[1], ny = 110, sx = (gx1 - gx0) / (nx - 1), sy = (gy1 - gy0) / (ny - 1);
      const H = new Float32Array(nx * ny), D = new Float32Array(nx * ny);
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) { const v = F.sample(gx0 + i * sx, gy0 + j * sy); H[j * nx + i] = v[0]; D[j * nx + i] = v[1]; }
      }
      const look = (A, x, y) => {
        const fx = Math.max(0, Math.min(nx - 1.001, (x - gx0) / sx)), fy = Math.max(0, Math.min(ny - 1.001, (y - gy0) / sy));
        const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, o = j * nx + i;
        return (A[o] * (1 - u) + A[o + 1] * u) * (1 - v) + (A[o + nx] * (1 - u) + A[o + nx + 1] * u) * v;
      };
      const at = (x, y) => look(H, x, y);
      // March each column from near to far; a sample that rises above what is drawn fills the cells.
      top.fill(0);
      for (let c = 0; c < cols; c++) {
        const x = xLeft + (c + 0.5) * dxCol;
        for (let y = gy0; y <= gy1; y += sy * 0.5) {
          const z = at(x, y);
          if (z < 0.015) continue;
          const up = ((z + y * S.tilt + L.lift - S.bottom) / span) * rows;
          if (up <= top[c]) continue;
          for (let q = Math.max(0, Math.ceil(top[c] - 0.5)); q + 0.5 < up && q < rows; q++) grid[(rows - 1 - q) * cols + c] = { x, y, z, k };
          top[c] = up;
        }
        // A nearer layer keeps one cell of ground above its crest where it stands in front of a farther
        // one, so each layer's edge stays crisp against the paler one behind.
        const q = Math.max(0, Math.ceil(top[c] - 0.5)), above = (rows - 1 - q) * cols + c;
        if (k > 0 && top[c] > 0 && q < rows && grid[above] && grid[above].k < k) { grid[above] = null; gaps.add(above); }
      }
      // Shade every cell this layer drew.
      for (let n = 0; n < grid.length; n++) {
        const s = grid[n];
        if (!s || s.k !== k || s.t) continue;
        // Slope and creases come from the near form; light from the broad form, so whole faces turn to
        // the sun together, as flat planes of gouache.
        const e = 0.03, zx1 = at(s.x + e, s.y), zx0 = at(s.x - e, s.y), zy1 = at(s.x, s.y + e), zy0 = at(s.x, s.y - e);
        const slope = Math.hypot((zx1 - zx0) / (2 * e), (zy1 - zy0) / (2 * e));
        const crease = (zx1 + zx0 + zy1 + zy0 - 4 * s.z) / (e * e);
        const E = 0.07, dzx = (at(s.x + E, s.y) - at(s.x - E, s.y)) / (2 * E), dzy = (at(s.x, s.y + E) - at(s.x, s.y - E)) / (2 * E);
        let light = (-dzx * SUN[0] - dzy * SUN[1] + SUN[2]) / Math.hypot(dzx, dzy, 1);
        // Cast shadow: walk toward the sun until the ray clears the tallest terrain.
        let shadowed = false;
        for (let t = 0.02; t < 2.2 && !shadowed; t += 0.02) {
          const zr = s.z + t * rise;
          if (zr > 1.2) break;
          if (at(s.x + hx * t, s.y + hy * t) > zr + 0.004) shadowed = true;
        }
        // The valley is already out of the sun: alpenglow lights only the upper slopes.
        if (s.z < S.valley + 0.05 * F.noise(s.x * 2.1, 0.5)) shadowed = true;
        if (shadowed) light = Math.min(light, 0);
        // Rock shows on steep ground, along the arêtes and in the bands; couloirs (creases between two
        // faces) keep their snow. High up, snow holds on steeper ground, so the summits stay white.
        const wob = 0.18 * F.noise(s.x * 5.3, s.y * 4.1), high = smooth(0.7, 0.98, s.z);
        const gully = crease > 6 && slope < 3.2;
        const rib = look(D, s.x, s.y) < L.ribs * (1 + wob * 3) && slope > 0.5 && high < 0.5;
        const snow = gully || (slope < (L.snowSlope + wob) * (1 + 0.5 * high) && !rib &&
          !(slope > 0.35 && F.band(s.x, s.y, s.z)) && s.z > L.snowLine + 0.05 * F.noise(s.x * 3.7, 1.3));
        let tone, v;
        // Alpenglow: sunlit snow glows most at the summits facing the sun and fades down the slopes,
        // amber where it is strongest, then warm, then pink.
        const glow = Math.max(0, light) * smooth(L.glow[0], L.glow[1], s.z);
        if (snow && glow > 0.16) {
          if (glow > 0.56) { tone = "glow"; v = 0.8; }
          else if (glow > 0.34) { tone = "warm"; v = 0.76; }
          else { tone = "pink"; v = 0.7; }
        } else if (snow) {
          if (light > 0.12) { tone = "half"; v = 0.5; }
          else if (slope > 1.8 && !gully) { tone = "deep"; v = 0.75; }
          else { tone = "shade"; v = 0.52 + 0.12 * smooth(0.4, 1.4, slope); }
        } else if (light > 0.3) { tone = "rockLit"; v = 0.875; }
        else { tone = "rock"; v = 1; }
        // One main character a tone, so each reads as a flat plane, with a little grain at the edges.
        v += 0.09 * dither(s.x * 9.7, s.y * 7.3 + s.z * 5) - L.fade * 0.3;
        s.t = tone; s.stir = true;
        s.g = RAMP[Math.max(1, Math.min(8, Math.round(v * 8)))];
      }
    });

    // The dusk band, still, in the sky just above the far ridge: broken level strokes of pink, paling
    // upward, only where the sky is empty.
    const sn = makeNoise(S.seed + 55), q0 = Math.round(((S.sky - S.bottom) / span) * rows);
    const GLYPH = ["-", "-", "."], FADE = [0.05, 0.3, 0.5], FILL = [0.56, 0.44, 0.32];
    for (let i = 0; i < GLYPH.length; i++) {
      const r = rows - 1 - (q0 + i);
      if (r < 0 || r >= rows) continue;
      for (let c = 0; c < cols; c++) {
        const n = r * cols + c;
        if (grid[n] || gaps.has(n) || (sn((xLeft + c * dxCol) * 7.1, i * 3.7) + 1) / 2 > FILL[i]) continue;
        grid[n] = { g: GLYPH[i], t: "pink", stir: false, f: FADE[i], k: 98 };
      }
    }

    const cells = [];
    for (let n = 0; n < grid.length; n++) {
      const s = grid[n];
      if (!s) continue;
      const f = s.f != null ? s.f : S.layers[s.k].fade;
      cells.push({ c: n % cols, r: Math.floor(n / cols), g: s.g, t: s.t, stir: !!s.stir, f });
    }
    // The foot: a fringe of conifer tips that runs into the footer below the band.
    const fn = makeNoise(S.seed + 7), foot = new Map();
    for (let c = 0; c < cols; c++) {
      const hgt = Math.max(1, Math.round(S.foot * (0.75 + 0.45 * fn(c * 0.21, 0.5)) + (fn(c * 1.7, 2.5) > 0.25 ? 1 : 0)));
      for (let q = 0; q < hgt && q < rows; q++) foot.set((rows - 1 - q) * cols + c, q === hgt - 1 ? "^" : (q === 0 ? "#" : "%"));
    }
    const out = cells.filter((k) => !foot.has(k.r * cols + k.c));
    foot.forEach((g, n) => out.push({ c: n % cols, r: Math.floor(n / cols), g, t: "tree", stir: true, f: 0 }));
    return { cells: out };
  };

  // Each tone's colour, from the tokens (WLV.palette). Lit snow is alpenglow pink, with amber only
  // where the light is strongest; shadow is violet and blue; rock is the dark inks.
  const toneColours = (pal) => ({
    glow: pal.amber, warm: WLV.mix(pal.dusk, pal.amber, 0.5), pink: pal.dusk,
    half: WLV.mix(pal.dusk, pal.violet, 0.45), shade: pal.violet, deep: pal.sky,
    rockLit: WLV.mix(pal.dusk, pal.ink, 0.55), rock: WLV.mix(pal.sky, pal.ink, 0.45),
    tree: pal.conifer
  });
  // A cell's two colours: [its own, the amber it lights up in when stirred]. Far layers stay pale in
  // both.
  const painter = (pal) => {
    const tones = toneColours(pal), ground = pal.snow;
    return (k) => [WLV.mix(tones[k.t], ground, k.f), WLV.mix(pal.amber, ground, k.f)];
  };

  /* ----------------------------------------------------------------------- on a canvas */

  const SETTLE = 200; // ms after the last resize before the scene is printed again
  const LEVELS = 8; // colour steps from amber back to a cell's own colour as it settles

  WLV.register("V-17", (el) => {
    const pal = WLV.palette(el), paint = painter(pal), fam = WLV.css("--font-mono", el) || "monospace";
    const cv = WLV.canvas(el), g = cv.ctx;
    // L: the print at the current size, and the cells the pointer can stir: heat, what each shows on
    // screen (-1: the print) and the ones still stirred (active).
    let L = null, settling = 0, pointer = null, raf = 0, last = 0;
    const steps = new Map(); // a colour step between a cell's own colour and its amber, mixed once

    const print = (W, H, sx, sy, w, h, fs) => {
      const c = document.createElement("canvas");
      c.width = W; c.height = H;
      const p = c.getContext("2d");
      p.setTransform(sx, 0, 0, sy, 0, 0);
      p.fillStyle = pal.snow;
      p.fillRect(0, 0, w, h);
      p.font = `${fs}px ${fam}`;
      p.textAlign = "center";
      p.textBaseline = "middle";
      return { c, p };
    };

    // Prints the scene once at the element's size, in its own colours.
    const build = () => {
      const { w, h } = cv.resize(), W = cv.cv.width, H = cv.cv.height, sx = W / w, sy = H / h;
      const fs = w < 600 ? 10 : 11, ch = Math.round(fs * 1.25);
      const base = print(W, H, sx, sy, w, h, fs);
      const cw = base.p.measureText("#").width || fs * 0.6;
      const cols = Math.ceil(w / cw), rows = Math.max(4, Math.floor(h / ch)), yo = h - rows * ch;
      const stir = [], at = new Int32Array(cols * rows).fill(-1);
      for (const k of range(cols, rows, cw, ch).cells) {
        const [own, lit] = paint(k);
        base.p.fillStyle = own;
        base.p.fillText(k.g, (k.c + 0.5) * cw, yo + (k.r + 0.5) * ch);
        if (k.stir) { at[k.r * cols + k.c] = stir.length; stir.push({ c: k.c, r: k.r, g: k.g, own, lit }); }
      }
      return { w, h, sx, sy, fs, cw, ch, cols, rows, yo, base: base.c, stir, at,
        heat: new Float32Array(stir.length), shown: new Int16Array(stir.length).fill(-1), active: new Set() };
    };

    // Prints the scene and shows it whole.
    const show = () => {
      if (settling) return; // the stretched print stays until the size settles
      L = build();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(L.base, 0, 0);
    };

    // A cell's box on the screen, in device pixels: [x, y, w, h].
    const box = (k) => {
      const x0 = Math.round(k.c * L.cw * L.sx), x1 = Math.round((k.c + 1) * L.cw * L.sx);
      const y0 = Math.round((L.yo + k.r * L.ch) * L.sy), y1 = Math.round((L.yo + (k.r + 1) * L.ch) * L.sy);
      return [x0, y0, x1 - x0, y1 - y0];
    };
    const step = (k, lv) => {
      const id = k.own + k.lit + lv;
      if (!steps.has(id)) steps.set(id, WLV.mix(k.own, k.lit, lv / LEVELS));
      return steps.get(id);
    };

    // One frame of the stir, as on the # mark: cells near the pointer heat up, show hex and light up
    // in amber; the heat fades in about a second. Only cells whose character or colour step changed
    // are drawn; a cell that settles is copied back from the print. With nothing stirred, no frame
    // is requested.
    const frame = (now) => {
      raf = 0;
      if (settling || !L) { last = 0; return; }
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
      last = now;
      const { stir, at, heat, shown, active, cw, ch, yo } = L;
      if (pointer) {
        const R = Math.max(40, ch * 4), { x, y } = pointer;
        const c0 = Math.max(0, Math.floor((x - R) / cw)), c1 = Math.min(L.cols - 1, Math.floor((x + R) / cw));
        const r0 = Math.max(0, Math.floor((y - R - yo) / ch)), r1 = Math.min(L.rows - 1, Math.floor((y + R - yo) / ch));
        for (let r = r0; r <= r1; r++) {
          for (let c = c0; c <= c1; c++) {
            const i = at[r * L.cols + c], d = Math.hypot((c + 0.5) * cw - x, yo + (r + 0.5) * ch - y);
            if (i >= 0 && d < R) { heat[i] = Math.max(heat[i], 1 - d / R / 2); active.add(i); }
          }
        }
        pointer = null;
      }
      // A hot cell's hex changes every 0.34 s (under 3 times a second), each cell at its own moment
      // in that interval, so the changes spread over the frames.
      const cool = WLV.reduced() ? 1 : dt * 0.9, slot = now / 340;
      const back = [], lit = [];
      for (const i of active) {
        const h = (heat[i] = Math.max(0, heat[i] - cool)), k = stir[i];
        const lv = Math.round(Math.min(1, h * 1.6) * LEVELS);
        const gi = h > 0.2 ? (Math.floor(slot + ((k.c * 5 + k.r * 3) % 8) / 8) + k.c * 7 + k.r * 3) % 16 : 16;
        const key = h > 0 && (lv || gi < 16) ? lv * 17 + gi : -1;
        if (key !== shown[i]) { shown[i] = key; (key < 0 ? back : lit).push(i); }
        if (h <= 0) active.delete(i);
      }
      g.setTransform(1, 0, 0, 1, 0, 0);
      for (const i of back) { const [x, y, w, h] = box(stir[i]); g.drawImage(L.base, x, y, w, h, x, y, w, h); }
      if (lit.length) {
        // Snow over each changed cell, then its character, clipped to those cells so nothing stays
        // behind once they settle.
        g.save();
        g.beginPath();
        for (const i of lit) g.rect(...box(stir[i]));
        g.fillStyle = pal.snow;
        g.fill();
        g.clip();
        g.setTransform(L.sx, 0, 0, L.sy, 0, 0);
        g.font = `${L.fs}px ${fam}`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        for (const i of lit) {
          const k = stir[i], gi = shown[i] % 17;
          g.fillStyle = step(k, Math.floor(shown[i] / 17));
          g.fillText(gi < 16 ? HEX[gi] : k.g, (k.c + 0.5) * cw, yo + (k.r + 0.5) * ch);
        }
        g.restore();
      }
      if (active.size) raf = requestAnimationFrame(frame);
      else last = 0;
    };

    // A mouse or pen stirs the characters as it moves; a tap stirs them once.
    const stirAt = (e) => {
      if (WLV.reduced() || settling || !L) return;
      const r = el.getBoundingClientRect();
      pointer = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (!raf) raf = requestAnimationFrame(frame);
    };
    el.addEventListener("pointermove", (e) => { if (e.pointerType !== "touch") stirAt(e); });
    el.addEventListener("pointerdown", (e) => { if (e.pointerType === "touch") stirAt(e); });

    show();

    // While the element is resized, stretch the last print; print the scene again once the size has
    // held for SETTLE ms.
    new ResizeObserver(() => {
      if (!L) return;
      const r = el.getBoundingClientRect();
      if (Math.round(r.width) === L.w && Math.round(r.height) === L.h && !settling) return;
      cv.resize();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(L.base, 0, 0, cv.cv.width, cv.cv.height);
      clearTimeout(settling);
      settling = setTimeout(() => { settling = 0; show(); }, SETTLE);
    }).observe(el);

    // The characters are DM Mono: print again once it has loaded, if it had not when first printed.
    if (document.fonts && document.fonts.load) {
      const font = `11px ${fam}`, ready = document.fonts.check(font);
      document.fonts.load(font).then(() => { if (!ready) show(); }, () => {});
    }
  });
})();
