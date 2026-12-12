// V-42: the # mark turning, drawn in characters (A1, Turn, from explorations/hero-4k/). The mark is
// extruded 4.4 units deep and turns as donut.c turns its torus: once round its upright axis every
// 12 s, tilting back and forth by up to 0.42 radians as it goes. Points on every face, with their
// normals (bevelled at the edges and corners), are seen through a camera 60 units off, into a
// z-buffer, so each character cell shows the nearest face. A low light from the left at the slant
// (--slant, 18.3°), a little in front, picks each cell's character on the ramp " .:-=+*%#", from ":"
// in shade to "#" in full light. The bars and strokes are in the heading ink, violet
// (--state-violet) where they turn from the light; the cell of light is amber (--state-amber),
// --state-amber-text in shade. Colours, the font and the slant are read from tokens.css at run time,
// in the context of the stratum the box sits on.
// It mounts at once, as it opens the page, and draws at most 20 frames a second. Off screen and in a
// hidden tab it pauses, and picks up where it left off. With reduced motion it is one still frame,
// drawn again only when the box changes size. The mark fills about three quarters of its box; the
// characters are DM Mono at a 48th of the box's width, 8 to 12 px, times SIZE, so a phone's smaller
// box draws the mark in fewer, smaller characters. A box may set its characters' size in px with
// data-turn-char, for a tiny mark: the shot stack's bar takes 2.2 (components.css, 33), where the
// mark is a picture of the # turning more than characters to read. Decoration only: kit.js sets
// aria-hidden.
// A plain script: load kit.js first. Mount: <div class="hero-mark" data-v="V-42"></div>, or
// <div class="visual visual--square" data-v="V-42"></div>: a square box whose width the layout gives.
(function () {
  "use strict";
  const WLV = window.WLV;
  if (!WLV || !WLV.register) return;

  // The knobs. SIZE: the characters' size, a share of the exploration's (0.875: an eighth smaller).
  // LOOP: seconds a full turn takes. TILT: how far it tilts each way, in radians. FPS: the frame
  // cap. START: seconds into the turn of the first frame, and of the still frame. SCALE: the mark's
  // size, against the box's shorter side. CAMERA: the camera's distance, in the mark's units. STEP:
  // how far apart the points on a face lie, in the mark's units.
  const SIZE = 0.875, LOOP = 12, TILT = 0.42, FPS = 20, START = 0.9, SCALE = 1.55, CAMERA = 60, STEP = 0.45;
  const ADVANCE = 0.6, LINE = 1.18; // DM Mono's advance, and the grid's row, in em
  const RAMP = " .:-=+*%#";

  // The mark, 32 units across, centred, y up, as boxes [x, y, half width, half height, lean, lit]:
  // the two bars, then the six strokes, which lean as the brand mark's do (0.331 across for each
  // unit up: the slant). The middle stroke on the right is the cell of light. Every box is
  // 2 × HALF_DEPTH deep, with LAYERS layers of points on each side of its middle.
  const HALF_DEPTH = 2.2, LAYERS = 5;
  const BOXES = [[0, 5.5, 15, 2, 0, false], [0, -5.5, 15, 2, 0, false]];
  for (const x of [-6.71, 2.69]) {
    for (const [y, h] of [[11.4, 2.6], [0, 2.2], [-11.4, 2.6]]) BOXES.push([x, y, 2.1, h, 0.331, x > 0 && y === 0]);
  }

  // The points on each box's surface, with their normals: [x, y, z, nx, ny, nz, lit]. A point on an
  // edge or a corner takes the sum of its faces' normals, so the edges catch the light as bevels.
  const POINTS = [];
  const face = (i, n) => (Math.abs(i) === n ? Math.sign(i) : 0);
  for (const [bx, by, hx, hy, lean, lit] of BOXES) {
    const a = Math.ceil(hx / STEP), b = Math.ceil(hy / STEP);
    for (let i = -a; i <= a; i++) {
      for (let j = -b; j <= b; j++) {
        for (let k = -LAYERS; k <= LAYERS; k++) {
          const u = face(i, a), v = face(j, b) - lean * u, w = face(k, LAYERS), l = Math.hypot(u, v, w);
          if (!l) continue; // inside the box
          const y = by + (hy * j) / b;
          POINTS.push([bx + (hx * i) / a + lean * y, y, (HALF_DEPTH * k) / LAYERS, u / l, v / l, w / l, lit]);
        }
      }
    }
  }

  WLV.register("V-42", (el) => {
    const fam = WLV.css("--font-mono", el) || "monospace";
    const box = WLV.canvas(el);
    let L = null;

    // The grid for a box w × h, its buffers, the inks and the light.
    const layout = (w, h) => {
      const fs = parseFloat(el.dataset.turnChar) || SIZE * Math.max(8, Math.min(12, w / 48));
      const cw = fs * ADVANCE, ch = fs * LINE;
      const cols = Math.floor(w / cw), rows = Math.floor(h / ch), n = cols * rows;
      const pal = WLV.palette(el), sl = (WLV.slantDeg() * Math.PI) / 180;
      // From the left, up at the slant, and a little in front: toward the camera is -z.
      const lx = -Math.cos(sl), ly = Math.sin(sl), lz = -0.8, ll = Math.hypot(lx, ly, lz);
      return {
        w, h, fs, cw, ch, cols, rows,
        ox: (w - cols * cw) / 2, oy: (h - rows * ch) / 2,
        scale: SCALE * Math.min(cols * cw, rows * ch),
        light: [lx / ll, ly / ll, lz / ll],
        // Ink 1 and 2: the mark, lit and in shade; 3 and 4: the cell of light, lit and in shade.
        inks: [pal.heading, pal.violet, pal.amber, pal.amberText],
        glyph: new Array(n), ink: new Uint8Array(n), near: new Float32Array(n)
      };
    };

    const draw = (t) => {
      const B = box.resize();
      if (!L || L.w !== B.w || L.h !== B.h) L = layout(B.w, B.h);
      const { cols, rows, cw, ch, scale, light, glyph, ink, near } = L;
      glyph.fill(" ");
      ink.fill(0);
      near.fill(0);
      // The turn, a, and the tilt, b, at time t.
      const a = (2 * Math.PI * ((START + t) % LOOP)) / LOOP, b = TILT * Math.sin(a);
      const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
      for (const [x, y, z, u, v, w, lit] of POINTS) {
        // Turned round the upright axis, then tilted round the across axis; q is 1 over the
        // distance from the camera, so the nearest point has the largest q.
        const x1 = x * ca + z * sa, z1 = z * ca - x * sa;
        const y2 = y * cb - z1 * sb, z2 = y * sb + z1 * cb, q = 1 / (z2 + CAMERA);
        const c = Math.floor(cols / 2 + (x1 * scale * q) / cw), r = Math.floor(rows / 2 - (y2 * scale * q) / ch);
        if (c < 0 || c >= cols || r < 0 || r >= rows) continue;
        const i = r * cols + c;
        if (q <= near[i]) continue; // a nearer point holds the cell
        // The normal, turned the same way, and how much of the light falls on it, 0 to 1.
        const nx = u * ca + w * sa, w1 = w * ca - u * sa, ny = v * cb - w1 * sb, nz = v * sb + w1 * cb;
        const e = Math.max(0, light[0] * nx + light[1] * ny + light[2] * nz);
        near[i] = q;
        glyph[i] = RAMP[2 + Math.round(e * 6)];
        ink[i] = (lit ? 3 : 1) + (e < 0.12 ? 1 : 0);
      }
      // Each row is drawn once per ink, as one string: blanks where the other inks' characters stand.
      const g = B.ctx;
      g.clearRect(0, 0, B.w, B.h);
      g.font = `${L.fs}px ${fam}`;
      g.textAlign = "left";
      g.textBaseline = "middle";
      L.inks.forEach((fill, k) => {
        g.fillStyle = fill;
        for (let r = 0; r < rows; r++) {
          let s = "", any = false;
          for (let i = r * cols; i < (r + 1) * cols; i++) {
            if (ink[i] === k + 1) { s += glyph[i]; any = true; } else s += " ";
          }
          if (any) g.fillText(s, L.ox, L.oy + (r + 0.5) * ch);
        }
      });
      return true;
    };

    // Eager: the first frame is drawn now, before the box is known to be on screen.
    const loop = WLV.loop(el, draw, { fps: FPS, eager: true });
    // Only the glyphs change when DM Mono arrives: draw the frame again.
    if (document.fonts && document.fonts.load) document.fonts.load(`16px ${fam}`).then(() => loop.redraw(), () => {});
  }, { eager: true });
})();
