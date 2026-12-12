// V-15: the # mark assembled from characters. The characters start in a large circle around the
// mark's box, clipped to the section the mark stands in (the nearest [data-v-area]), and drift into
// the mark from the first frame in 3.4 s, the amber cell landing last. Over the second half of its
// flight each character fades from the pale flying ink into its own colour, the heading ink or,
// for the cell of light, amber, so the mark fades in as it lands and the cell of light warms up.
// Characters near a moving pointer are stirred: they turn to hex and light up in amber
// (--state-amber, as on the mountain), then settle back. The finished mark fills its box. In
// flight they are drawn on a canvas laid over the whole area, behind its text; once the mark is
// whole that canvas is removed and the mark stays on its own canvas in the box. Then its cell of
// light stays alive: a few of its characters at a time show hex, and 2.7 s later, then every 6 to
// 12 s, a drop lands on it and sends one to three waves, each a thin ring about 2 characters thick
// that runs out from the cell's centre past the mark's outermost characters. The characters inside
// the ring are stirred as the pointer stirs them and settle back behind it; the ring is amber near
// the cell, turns a brighter yellow (--state-amber-text-dark) as it spreads and fades toward the
// surface at the mark's edges. No character changes more than 3 times a second.
// Only the characters that change are drawn again; between waves it wakes 10 times a second. With
// reduced motion the finished mark is still. It mounts at once, not when it nears the screen. Its
// grid uses DM Mono's advance, so it starts before the font has loaded and doesn't move when it
// arrives. Drawn in the inks of the stratum it sits on. Decoration only: aria-hidden.
// A plain script: load kit.js first. Mount: <div class="hero-mark" data-v="V-15"></div> inside a
// section with data-v-area, or <div class="visual visual--square" data-v="V-15"></div>, whose
// characters start inside the box.
(function () {
  "use strict";
  const WLV = window.WLV;

  // The density ramp, light to dense, ending in "#"; and the characters the pointer stirs up.
  const RAMP = " .:-=+*%#";
  const HEX = "0123456789abcdef";

  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  WLV.register("V-15", (el) => {
    // Every character sets off on the first frame and drifts into place in FLY to FLY + SPREAD
    // seconds; the amber cell takes longest and lands last, at ARRIVE. Over the last FADE share of
    // its flight (the cell of light: its last 1.7 s) each character fades from the flying ink into
    // its own colour, the heading ink or amber, in FADE_STEPS steps on a soft ease.
    const FLY = 2.0, SPREAD = 1.0, ARRIVE = 3.4, FADE = 0.5, FADE_STEPS = 16;
    // Once whole, a drop lands on the amber cell FIRST seconds later, then APART[0] to APART[1]
    // seconds apart (the first drop is a chosen exception to the 6 s loop rule: see README). A drop
    // sends one to three waves, GAP[0] to GAP[1] seconds apart: at least GAP[0], so the next wave can stir a
    // character again within its 3 changes a second, and the rings never run together. A wave's
    // front reaches the mark's farthest character in CROSS seconds and runs on past it; the
    // characters within BAND cells behind the front are stirred the way the pointer stirs them:
    // hex, lit toward amber in LEVELS steps as on the mountain (V-17), here all the way. The farther
    // a character is from the cell, the further its colour goes along the ring's fade, in LEVELS
    // steps that grow with the square of the distance: from amber toward the brighter yellow
    // (--state-amber-text-dark), and with the square of that toward the surface, up to END at the
    // farthest one, so the ring stays amber through the middle and ends a pale, bright yellow. Between
    // waves, a SHARE of the amber cell's characters show hex, each keeping a glyph at least GLIMPSE
    // seconds, redrawn TICK seconds apart. No character changes more than 3 times a second.
    const FIRST = 2.7, APART = [6, 12], GAP = [1.1, 1.5], CROSS = 1.45, BAND = 2;
    const LEVELS = 8, END = 0.35, NC = 2 * LEVELS + 1, SHARE = 0.15, GLIMPSE = 0.4, TICK = 0.1;
    const REACH = 1.6; // characters start within this many box sides of the box's centre
    const TRIES = 6; // candidate starts a character draws; it takes the first inside the circle
    const ADVANCE = 0.6; // DM Mono's advance in em (600 of 1000 units): the grid's cell width
    const fam = WLV.css("--font-mono", el) || "monospace";
    const area = el.closest("[data-v-area]");
    const box = WLV.canvas(el);
    let over = null; // the canvas over the area, while characters fly
    if (area && !WLV.reduced()) {
      over = WLV.canvas(area);
      // Inline, so no page rule can pull it into the flow or above the text.
      over.cv.style.position = "absolute";
      over.cv.style.inset = "0";
      over.cv.style.zIndex = "-1";
      over.cv.style.pointerEvents = "none";
      over.cv.style.display = "block";
    }
    let L = null, pointer = null, pal = null, whole = false;
    // The waves: each { t0, p: how far its front had come at the last frame, as a share of the
    // farthest character's distance }. Not seeded: when the drops land and how many waves each
    // sends differ on every load.
    let waves = [], nextDrop = null;
    const drops = Math.random;
    const drop = (t) => {
      let t0 = t;
      for (let n = 1 + Math.floor(drops() * 3), i = 0; i < n; i++) {
        if (i) t0 += GAP[0] + drops() * (GAP[1] - GAP[0]);
        waves.push({ t0, p: -1 });
      }
      // The next drop lands APART seconds after this one, never sooner than GAP[0] after this
      // drop's last wave.
      const lo = Math.max(APART[0], t0 - t + GAP[0]);
      nextDrop = t + lo + drops() * (APART[1] - lo);
    };
    // The hex a stirred character shows at time t: it changes every 0.34 s (under 3 times a second),
    // each character at its own moment in that interval, as on the mountain.
    const hexOf = (c, t) => (Math.floor(t / 0.34 + ((c.c * 5 + c.r * 3) % 8) / 8) + c.phase + c.c * 7 + c.r * 3) % 16;
    // A number from 0 to 1 for two integers, the same every time.
    const hash = (a, b) => {
      let x = Math.imul(a, 374761393) ^ Math.imul(b, 668265263);
      x = Math.imul(x ^ (x >>> 13), 1274126177);
      return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
    };

    // b: the box; a: where characters can start (the area, or the box), with the box's offset in it.
    const layout = (b, a) => {
      pal = WLV.palette(el);
      const size = Math.min(b.w, b.h), ch = Math.max(7, size / 28), fs = ch / 1.18, cw = fs * ADVANCE, rand = WLV.rng(15);
      // A start: a point in the circle of radius REACH × size around the box's centre, inside the
      // area. Candidates come from the circle's bounds clipped to the area; each character draws
      // TRIES of them, so where one starts never shifts where the next does.
      const cx = b.w / 2, cy = b.h / 2, R = REACH * size;
      const x0 = Math.max(cx - R, -a.x), x1 = Math.min(cx + R, a.w - a.x);
      const y0 = Math.max(cy - R, -a.y), y1 = Math.min(cy + R, a.h - a.y);
      const start = () => {
        let s = null, f = null;
        for (let i = 0; i < TRIES; i++) {
          const x = x0 + rand() * (x1 - x0), y = y0 + rand() * (y1 - y0);
          if (!f) f = [x, y];
          if (!s && Math.hypot(x - cx, y - cy) <= R) s = [x, y];
        }
        if (s) return s;
        // None inside (very rare): the first, pulled in toward the centre onto the circle.
        const d = Math.hypot(f[0] - cx, f[1] - cy);
        return [cx + ((f[0] - cx) * R) / d, cy + ((f[1] - cy) * R) / d];
      };
      // The waves start at the centre of the cell of light (viewBox 18.7, 16). d: a character's
      // distance from there; k: cells per pixel on the line from there to it (1 / cw across, 1 / ch
      // up and down), so a band BAND / k pixels deep is BAND characters thick in every direction.
      const lx = (b.w - size) / 2 + (18.7 / 32) * size, ly = (b.h - size) / 2 + (16 / 32) * size;
      const cells = WLV.markCells({ cw, ch, size, ox: (b.w - size) / 2, oy: (b.h - size) / 2 }).map((c, i) => {
        const [sx, sy] = start(), tx = (c.c + 0.5) * cw, ty = (c.r + 0.5) * ch, phase = Math.floor(rand() * 16);
        const d = Math.hypot(tx - lx, ty - ly);
        return Object.assign(c, {
          glyph: RAMP[Math.max(1, Math.round(c.cover * 8))], sx, sy, tx, ty, x: tx, y: ty,
          fly: c.amber ? ARRIVE : FLY + rand() * SPREAD,
          heat: 0, ring: false, phase, i, off: (phase / 16) * GLIMPSE, d,
          k: d ? Math.hypot((tx - lx) / cw, (ty - ly) / ch) / d : 1 / cw, shown: -1, changed: []
        });
      });
      // far: the farthest character; end: where a front has left every character behind.
      const far = Math.max(...cells.map((c) => c.d)), end = Math.max(...cells.map((c) => c.d + BAND / c.k));
      // steps: the colours a stirred character passes through, from the heading ink to amber
      // (--state-amber), as the mountain's stirred characters do; then the ring's fade, u from 0 to
      // 1: amber toward the brighter yellow by u, and that toward the surface by END · u².
      // fade: the step a character takes in a wave's ring.
      const steps = Array.from({ length: NC }, (_, k) => {
        if (k <= LEVELS) return WLV.mix(pal.heading, pal.amber, k / LEVELS);
        const u = (k - LEVELS) / LEVELS;
        return WLV.mix(WLV.mix(pal.amber, pal.amberTextDark, u), pal.surface, END * u * u);
      });
      for (const c of cells) c.fade = LEVELS + Math.round(LEVELS * (c.d / far) ** 2);
      // In flight: the steps from the flying ink (the heading ink, paled toward the surface) to a
      // character's own colour, ink for the mark and warm for the cell of light.
      const flying = WLV.mix(pal.heading, pal.surface, 0.55);
      const ink = Array.from({ length: FADE_STEPS + 1 }, (_, k) => WLV.mix(flying, pal.heading, k / FADE_STEPS));
      const warm = Array.from({ length: FADE_STEPS + 1 }, (_, k) => WLV.mix(flying, pal.amber, k / FADE_STEPS));
      return { key: [b.w, b.h, box.cv.width, a.w, a.h, a.x, a.y].join(), fs, cw, ch, cells, far, end, steps,
        lights: cells.filter((c) => c.amber), full: true, stirred: false, ink, warm };
    };

    // Eager: the first frame is drawn now and the next one requested, before the area is known
    // to be on screen.
    const loop = WLV.loop(area || el, draw, { stillT: 60, eager: true });
    el.addEventListener("pointermove", (e) => {
      const r = el.getBoundingClientRect();
      pointer = { x: e.clientX - r.left, y: e.clientY - r.top };
      loop.wake();
    });
    // The box can move or change size without the area doing so (the right column on a wide
    // screen, the top on a narrow one).
    new ResizeObserver(() => loop.wake()).observe(el);
    addEventListener("resize", () => loop.wake());
    // Only the glyphs change when DM Mono arrives: paint the whole mark again.
    if (document.fonts && document.fonts.load) document.fonts.load(`16px ${fam}`).then(() => { if (L) L.full = true; loop.redraw(); }, () => {});

    function draw(t, dt) {
      if (!whole && (WLV.reduced() || t >= ARRIVE)) {
        whole = true;
        L = null;
        if (over) { over.cv.width = over.cv.height = 0; over.cv.remove(); over = null; }
      }
      const B = box.resize(), g = B.ctx;
      let A = { w: B.w, h: B.h, x: 0, y: 0 }, O = null;
      if (over) {
        O = over.resize();
        const br = el.getBoundingClientRect(), orr = over.cv.getBoundingClientRect();
        A = { w: O.w, h: O.h, x: Math.round(br.left - orr.left), y: Math.round(br.top - orr.top) };
      }
      const key = [B.w, B.h, box.cv.width, A.w, A.h, A.x, A.y].join();
      if (!L || L.key !== key) L = layout(B, A);
      const { cells, cw, ch } = L, calm = WLV.reduced();
      // Characters near a moving pointer heat up and show hex; the heat fades in about a second.
      if (pointer && !calm) {
        const R = Math.max(40, ch * 4);
        for (const c of cells) {
          const d = Math.hypot(c.x - pointer.x, c.y - pointer.y);
          if (d < R) c.heat = Math.max(c.heat, 1 - d / R / 2);
        }
        pointer = null;
      }
      // Once whole, drops land on the cell of light. A character is in a wave's ring while the
      // front has reached it and is less than BAND cells past it, or if the front crossed it
      // whole since the last frame; in the ring it is stirred all the way, as the pointer stirs.
      for (const c of cells) c.ring = false;
      let running = false; // a wave's front is out
      if (calm) { waves = []; nextDrop = null; }
      else if (whole) {
        if (nextDrop === null) nextDrop = Math.max(ARRIVE, t) + FIRST;
        if (t >= nextDrop) drop(nextDrop);
        for (const w of waves) {
          if (t < w.t0) continue;
          const p = (t - w.t0) / CROSS, r = p * L.far, was = w.p * L.far;
          for (const c of cells) if (c.d <= r && (c.d > was || (r - c.d) * c.k < BAND)) c.ring = true;
          w.p = p;
          running = true;
        }
        waves = waves.filter((w) => w.p * L.far < L.end);
      }
      let hot = false;
      for (const c of cells) if (c.heat > 0) { hot = true; c.heat = calm ? 0 : Math.max(0, c.heat - (dt || 0) * 0.9); }
      for (const k of O ? [g, O.ctx] : [g]) {
        k.font = `${L.fs}px ${fam}`;
        k.textAlign = "center";
        k.textBaseline = "middle";
      }

      if (!whole) {
        // In flight every character is drawn on the area's canvas, and the box stays clear.
        const f = O ? O.ctx : g, dx = O ? A.x : 0, dy = O ? A.y : 0;
        g.clearRect(0, 0, B.w, B.h);
        if (O) O.ctx.clearRect(0, 0, O.w, O.h);
        for (const c of cells) {
          // A soft ease out: moving from the first frame, slowing as it lands.
          const p = clamp01(t / c.fly), e = Math.sin((Math.PI / 2) * p);
          c.x = c.sx + (c.tx - c.sx) * e; c.y = c.sy + (c.ty - c.sy) * e;
          // Over the last FADE of its flight, from the flying ink into its own colour.
          const u = clamp01((p - 1 + FADE) / FADE);
          f.fillStyle = (c.amber ? L.warm : L.ink)[Math.round(u * u * (3 - 2 * u) * FADE_STEPS)];
          f.fillText(c.heat > 0.2 ? HEX[hexOf(c, t)] : c.glyph, c.x + dx, c.y + dy);
        }
        return true;
      }

      // The finished mark: only the characters whose glyph or colour changes are drawn again.
      const live = running || hot || L.stirred, dirty = [], rest = 16 * NC;
      L.stirred = false;
      for (const c of L.full || live ? cells : L.lights) {
        // The stir, from the pointer or a wave's ring: hex while hot, lit toward amber as it is
        // hot, as on the mountain. 16 is the character's own glyph; lv its colour step: toward amber
        // as it is hot, or, in a ring, its fade.
        const heat = c.ring ? 1 : c.heat;
        let gi = heat > 0.2 ? hexOf(c, t) : 16;
        const lv = c.amber ? 0 : c.ring ? c.fade : Math.round(Math.min(1, heat * 1.6) * LEVELS);
        // Between stirs, the cell of light shows glimpses of hex.
        if (gi === 16 && c.amber && !calm) {
          const s = Math.floor((t + c.off) / GLIMPSE);
          if (hash(c.i, s) < SHARE) gi = Math.floor(hash(s, c.i + 4096) * 16);
        }
        // No character changes its glyph more than 3 times in any second: a 4th change waits until
        // a little over a second has passed since the 1st.
        const was = c.shown < 0 ? gi : Math.floor(c.shown / NC);
        if (gi !== was) {
          if (c.changed.length === 3 && t - c.changed[0] < 1.05) gi = was;
          else { c.changed.push(t); if (c.changed.length > 3) c.changed.shift(); }
        }
        const k = gi * NC + lv;
        if (L.full || k !== c.shown) { c.shown = k; dirty.push(c); }
        if (!c.amber && k !== rest) L.stirred = true;
      }
      if (dirty.length) {
        const part = !L.full;
        if (part) {
          // Clear just those cells, on whole device pixels, and keep each character inside its cell.
          const dpr = box.cv.width / B.w, px = (v) => Math.round(v * dpr) / dpr;
          g.save();
          g.beginPath();
          for (const c of dirty) g.rect(px(c.c * cw), px(c.r * ch), px((c.c + 1) * cw) - px(c.c * cw), px((c.r + 1) * ch) - px(c.r * ch));
          g.clip();
        }
        g.clearRect(0, 0, B.w, B.h);
        for (const c of dirty) {
          const gi = Math.floor(c.shown / NC);
          g.fillStyle = c.amber ? pal.amber : L.steps[c.shown % NC];
          g.fillText(gi < 16 ? HEX[gi] : c.glyph, c.tx, c.ty);
        }
        if (part) g.restore();
        L.full = false;
      }
      if (calm) return false;
      // Between waves, wake TICK seconds apart, or in time for the next drop or the next wave.
      const next = Math.min(nextDrop, ...waves.map((w) => w.t0));
      return live || L.stirred ? true : Math.min(TICK, Math.max(0.02, next - t));
    }
  }, { eager: true });
})();
