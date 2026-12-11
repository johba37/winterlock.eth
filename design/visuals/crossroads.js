// V-40: the crossroads, freeze or fork. A road drawn in DM Mono characters leaves Today, splits into
// the freeze and the fork, and both branches run into the # mark, your Winterlock wallet.
// A plain script: load kit.js first. The markup is in components.css, "The crossroads".
// 1. Every .crossroads: its signs are buttons that open one road's panel at a time. A sign again, the
//    open panel's Close button or Escape closes it, and Escape returns focus to the sign. The root
//    carries data-open with the open road, so CSS and the drawing can light it. Without JavaScript
//    every panel shows.
// 2. The road (data-v="V-40"), on a canvas behind the signs: from the signs' places in the layout to
//    the mark, on one grid of characters with the mark. At rest a faint band of hex runs both roads
//    into the mark every 9 s; the chosen road turns amber and the band runs it alone. No character
//    changes more than 3 times a second, and only the characters that change are drawn again. A
//    click on the road works like its sign. Off screen it pauses (WLV.loop); with reduced motion it
//    is a still frame. Drawn in the inks of the stratum it sits on. Decoration only: aria-hidden.
(function () {
  "use strict";
  const WLV = window.WLV;
  const reduced = () => !!(WLV && WLV.reduced());

  /* ------------------------------------------------------------------------ one road at a time */

  document.querySelectorAll(".crossroads").forEach((root) => {
    if (root.classList.contains("is-live")) return;
    const signs = Array.from(root.querySelectorAll("button[data-road][aria-controls]"));
    const panelOf = (b) => document.getElementById(b.getAttribute("aria-controls"));
    const signOf = (road) => signs.find((b) => b.dataset.road === road);
    const set = (road) => {
      for (const b of signs) {
        const on = b.dataset.road === road;
        b.setAttribute("aria-expanded", on ? "true" : "false");
        panelOf(b).hidden = !on;
      }
      if (road) root.dataset.open = road;
      else delete root.dataset.open;
      root.dispatchEvent(new CustomEvent("crossroads:change", { detail: road || "" }));
    };
    const close = () => {
      const b = signOf(root.dataset.open);
      set("");
      if (b) b.focus();
    };
    set("");
    root.classList.add("is-live");

    for (const b of signs) {
      b.addEventListener("click", () => {
        const road = b.getAttribute("aria-expanded") === "true" ? "" : b.dataset.road;
        set(road);
        if (!road) return;
        // The panel opens below the map: bring it into view if it isn't.
        const p = panelOf(b), r = p.getBoundingClientRect();
        if (r.bottom > window.innerHeight || r.top < 0) p.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
      });
    }
    root.querySelectorAll(".crossroads__close").forEach((c) => {
      c.hidden = false;
      c.addEventListener("click", close);
    });
    root.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && root.dataset.open) { e.preventDefault(); close(); }
    });
  });

  if (!WLV) return;

  /* ---------------------------------------------------------------------- the road, V-40 */

  const RAMP = " .:-=+*%#";
  const HEX = "0123456789abcdef";

  // A number from 0 to 1 for two integers, the same every time.
  const hash = (a, b) => {
    let x = Math.imul(a, 374761393) ^ Math.imul(b, 668265263);
    x = Math.imul(x ^ (x >>> 13), 1274126177);
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
  };

  // A polyline with its running length, and the nearest point on it: [distance, length along it].
  const poly = (pts) => {
    const acc = [0];
    for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return { pts, acc, len: acc[acc.length - 1] || 1 };
  };
  const nearest = (pl, x, y) => {
    let best = Infinity, s = 0;
    for (let i = 1; i < pl.pts.length; i++) {
      const [ax, ay] = pl.pts[i - 1], [bx, by] = pl.pts[i], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
      const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
      if (d < best) { best = d; s = pl.acc[i - 1] + t * Math.sqrt(l2); }
    }
    return [best, s];
  };

  WLV.register("V-40", (el) => {
    // The mark is ROWS characters tall (cells at least MIN_CH px), and the road uses the same grid.
    // The band of light runs from Today to the mark in RUN seconds, once every LOOP; a character
    // stays in it for HOT seconds and changes glyph only on its own SLOT beat (under 3 times a
    // second). The mark's cell of light shows hex in a SHARE of its characters, each for at least
    // GLIMPSE seconds, as on V-15.
    const ROWS = 18, MIN_CH = 7, ADVANCE = 0.6, SLOT = 0.34, HOT = 1, RUN = 6, LOOP = 9, SHARE = 0.15, GLIMPSE = 0.4;
    const root = el.closest(".crossroads"), box = root.querySelector(".crossroads__mark");
    const sign = {};
    root.querySelectorAll("button[data-road]").forEach((b) => { sign[b.dataset.road] = b; });
    const fam = WLV.css("--font-mono", el) || "monospace";
    const cv = WLV.canvas(el);
    let L = null, open = root.dataset.open || "";

    const place = (n, o) => {
      const r = n.getBoundingClientRect(), x = r.left - o.left, y = r.top - o.top;
      return { x, y, w: r.width, h: r.height, cx: x + r.width / 2, cy: y + r.height / 2 };
    };

    // The road at the signs' places: a trunk from Today to the split, the two branches through their
    // signs to the join, and the last stretch into the mark. Each road cell keeps u, how far along
    // the journey from Today to the mark it lies (0 to 1), which times the band of light.
    const layout = (W, H, P, key) => {
      const pal = WLV.palette(el), m = P.mark;
      const ch = Math.max(MIN_CH, m.w / ROWS), fs = ch / 1.18, cw = fs * ADVANCE, hw = ch * 1.15;
      // Freeze above fork: the roads run across; side by side: they run down.
      const across = Math.abs(P.freeze.cy - P.fork.cy) > Math.abs(P.freeze.cx - P.fork.cx);
      const d = across ? [1, 0] : [0, 1];
      const at = (p) => p[0] * d[0] + p[1] * d[1];
      const pt = (a, b) => (across ? [a, b] : [b, a]);
      const side = (p) => (across ? p[1] : p[0]);
      const A = [P.today.cx, P.today.cy], F = [P.freeze.cx, P.freeze.cy], K = [P.fork.cx, P.fork.cy];
      const E = across ? [m.x, m.cy] : [m.cx, m.y];
      const aEnd = across ? P.today.x + P.today.w : P.today.y + P.today.h, mid = (at(F) + at(K)) / 2;
      const S = pt(aEnd + (mid - aEnd) * 0.3, side(A)), J = pt(at(E) - (at(E) - mid) * 0.3, side(E));
      // A soft S-curve that leaves and arrives along the roads' direction.
      const curve = (p0, p3) => {
        const k = (at(p3) - at(p0)) / 2, p1 = [p0[0] + d[0] * k, p0[1] + d[1] * k], p2 = [p3[0] - d[0] * k, p3[1] - d[1] * k], out = [];
        for (let i = 0; i <= 32; i++) {
          const t = i / 32, u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, e = t * t * t;
          out.push([a * p0[0] + b * p1[0] + c * p2[0] + e * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + e * p3[1]]);
        }
        return out;
      };
      const roads = {
        trunk: poly([A, S]),
        freeze: poly(curve(S, F).concat(curve(F, J).slice(1))),
        fork: poly(curve(S, K).concat(curve(K, J).slice(1))),
        end: poly([J, E])
      };
      const lt = roads.trunk.len, lb = (roads.freeze.len + roads.fork.len) / 2, total = lt + lb + roads.end.len;
      const a = lt / total, b = (lt + lb) / total;
      const along = {
        trunk: (s) => (a * s) / lt,
        freeze: (s) => a + ((b - a) * s) / roads.freeze.len,
        fork: (s) => a + ((b - a) * s) / roads.fork.len,
        end: (s) => b + ((1 - b) * s) / roads.end.len
      };
      const names = Object.keys(roads);
      for (const n of names) {
        const xs = roads[n].pts.map((p) => p[0]), ys = roads[n].pts.map((p) => p[1]);
        roads[n].box = [Math.min(...xs) - hw, Math.min(...ys) - hw, Math.max(...xs) + hw, Math.max(...ys) + hw];
      }
      // Every character keeps what it shows: gi, its glyph (0 to 15 for hex, 16 for its own), its
      // colour, and when its glyph last changed.
      const cell = (c, r, more) => Object.assign({ c, r, x: (c + 0.5) * cw, y: (r + 0.5) * ch, off: hash(c, r), seed: (c * 7 + r * 3) & 15, gi: -1, fill: "", changed: [] }, more);
      const inMark = (x, y) => x >= m.x && x <= m.x + m.w && y >= m.y && y <= m.y + m.h;
      const road = [];
      const cols = Math.ceil(W / cw), rows = Math.ceil(H / ch);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = (c + 0.5) * cw, y = (r + 0.5) * ch;
          if (inMark(x, y)) continue;
          let best = hw, name = "", s = 0;
          for (const n of names) {
            const q = roads[n];
            if (x < q.box[0] || x > q.box[2] || y < q.box[1] || y > q.box[3]) continue;
            const [dd, ss] = nearest(q, x, y);
            if (dd < best) { best = dd; name = n; s = ss; }
          }
          if (!name) continue;
          // Densest along the middle of the road, lighter toward its edges.
          const v = 1 - best / hw;
          road.push(cell(c, r, { road: name, u: along[name](s), ut: name === "trunk" ? s / lt : 0,
            glyph: RAMP[Math.max(2, Math.min(7, Math.round(2 + v * 5)))] }));
        }
      }
      // The mark, on the same grid. Its characters take the band as it runs on past the road's end,
      // crossing the mark in about 1.3 s at any size, so the last of it settles within the loop.
      const mark = WLV.markCells({ cw, ch, ox: m.x, oy: m.y, size: m.w }).map((k, i) => {
        const x = (k.c + 0.5) * cw, y = (k.r + 0.5) * ch;
        return cell(k.c, k.r, { i, light: k.amber, glyph: RAMP[Math.max(1, Math.round(k.cover * 8))],
          u: 1 + (0.2 * Math.hypot(x - E[0], y - E[1])) / m.w });
      });
      const col = {
        rest: WLV.mix(pal.heading, pal.surface, 0.45), faint: WLV.mix(pal.heading, pal.surface, 0.75),
        strong: pal.heading, amber: pal.amber, front: pal.amberText, glint: WLV.mix(pal.amber, pal.surface, 0.3)
      };
      return { key, fs, cw, ch, hw, box: m, road, mark, col, full: true };
    };

    // What each choice lights: each road's colour, the roads the band runs, and its colour. Today
    // shows its trunk in the heading ink, with hex running it: each signature shows a key.
    const plan = (o, C) => {
      const all = { trunk: true, freeze: true, fork: true, end: true };
      if (o === "today") return { paint: { trunk: C.strong, freeze: C.faint, fork: C.faint, end: C.faint }, lit: { trunk: true }, front: C.strong, trunkOnly: true, mark: false };
      if (o === "freeze" || o === "fork") {
        return { paint: { trunk: C.strong, freeze: o === "freeze" ? C.amber : C.faint, fork: o === "fork" ? C.amber : C.faint, end: C.amber },
          lit: { trunk: true, [o]: true, end: true }, front: C.front, mark: true };
      }
      if (o === "wallet") return { paint: { trunk: C.strong, freeze: C.amber, fork: C.amber, end: C.amber }, lit: all, front: C.front, mark: true };
      return { paint: { trunk: C.rest, freeze: C.rest, fork: C.rest, end: C.rest }, lit: all, front: C.glint, mark: true };
    };

    function draw(t) {
      const R = cv.resize(), g = R.ctx, o = el.getBoundingClientRect();
      const P = { today: place(sign.today, o), freeze: place(sign.freeze, o), fork: place(sign.fork, o), mark: place(box, o) };
      const key = [R.w, R.h, cv.cv.width].concat(...Object.keys(P).map((n) => [P[n].x, P[n].y, P[n].w, P[n].h].map(Math.round))).join();
      if (!L || L.key !== key) L = layout(R.w, R.h, P, key);
      const calm = WLV.reduced(), p = plan(open, L.col), dirty = [];
      // The hex a character shows while the band covers it, or -1. Decided on its own beat only.
      const stirred = (c, lit, u) => {
        if (calm || !lit) return -1;
        const k = Math.floor(t / SLOT + c.off), ph = ((k - c.off) * SLOT) % LOOP, tc = u * RUN;
        return ph >= tc && ph < tc + HOT ? (k + c.seed) % 16 : -1;
      };
      // A 4th change of glyph within a second waits until a second has passed since the 1st. A
      // character is drawn again only when its glyph or its colour changes.
      const show = (c, gi, rest, hot) => {
        if (c.gi >= 0 && gi !== c.gi) {
          if (c.changed.length === 3 && t - c.changed[0] < 1.05) gi = c.gi;
          else { c.changed.push(t); if (c.changed.length > 3) c.changed.shift(); }
        }
        const fill = gi < 16 ? hot : rest;
        if (L.full || gi !== c.gi || fill !== c.fill) { c.gi = gi; c.fill = fill; dirty.push(c); }
      };
      for (const c of L.road) {
        const h = stirred(c, p.lit[c.road], p.trunkOnly ? c.ut : c.u);
        show(c, h < 0 ? 16 : h, p.paint[c.road], p.front);
      }
      for (const c of L.mark) {
        let h = c.light ? -1 : stirred(c, p.mark, c.u);
        if (c.light && !calm) {
          const s = Math.floor(t / GLIMPSE + c.off);
          if (hash(c.i, s) < SHARE) h = Math.floor(hash(s, c.i + 4096) * 16);
        }
        show(c, h < 0 ? 16 : h, c.light ? L.col.amber : L.col.strong, c.light ? L.col.amber : p.front);
      }
      if (dirty.length) {
        g.save();
        if (!L.full) {
          // Clear just those cells, on whole device pixels, and keep each character inside its cell.
          const dpr = cv.cv.width / R.w, px = (v) => Math.round(v * dpr) / dpr;
          g.beginPath();
          for (const c of dirty) g.rect(px(c.c * L.cw), px(c.r * L.ch), px((c.c + 1) * L.cw) - px(c.c * L.cw), px((c.r + 1) * L.ch) - px(c.r * L.ch));
          g.clip();
        }
        g.clearRect(0, 0, R.w, R.h);
        g.font = L.fs + "px " + fam;
        g.textAlign = "center";
        g.textBaseline = "middle";
        for (const c of dirty) {
          g.fillStyle = c.fill;
          g.fillText(c.gi < 16 ? HEX[c.gi] : c.glyph, c.x, c.y);
        }
        g.restore();
        L.full = false;
      }
      if (!root.hasAttribute("data-drawn")) root.setAttribute("data-drawn", "");
      return true;
    }

    const loop = WLV.loop(el, draw, { fps: 15 });
    root.addEventListener("crossroads:change", (e) => { open = e.detail; loop.redraw(); loop.wake(); });
    // The signs can move without the map changing size (when the text's font arrives): with reduced
    // motion nothing else would draw the road again.
    const ro = new ResizeObserver(() => loop.redraw());
    for (const n of Object.values(sign).concat(box)) ro.observe(n);
    // Only the glyphs change when DM Mono arrives: draw every character again.
    if (document.fonts && document.fonts.load) document.fonts.load("12px " + fam).then(() => { if (L) L.full = true; loop.redraw(); }, () => {});

    // A click on the road works like its sign; the mark is the wallet's.
    const pick = (e) => {
      if (!L) return "";
      const o = el.getBoundingClientRect(), x = e.clientX - o.left, y = e.clientY - o.top, m = L.box;
      if (x >= m.x && x <= m.x + m.w && y >= m.y && y <= m.y + m.h) return "wallet";
      let best = L.hw * 1.6, name = "";
      for (const c of L.road) {
        const d = Math.hypot(c.x - x, c.y - y);
        if (d < best) { best = d; name = c.road; }
      }
      return name === "trunk" ? "today" : name === "end" ? "wallet" : name;
    };
    el.addEventListener("click", (e) => { const r = pick(e); if (r && sign[r]) sign[r].click(); });
    el.addEventListener("pointermove", (e) => el.classList.toggle("is-pick", !!pick(e)));
    el.addEventListener("pointerleave", () => el.classList.remove("is-pick"));
  });
})();
