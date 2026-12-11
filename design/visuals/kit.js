// Shared helpers for the Alpenglow visuals. Every visual uses them, so frame pacing, pausing off
// screen, reduced motion and colours behave the same everywhere. A plain script, no modules: load it
// before the visuals. Colours and the slant are read from tokens.css at runtime, never written here.
(function () {
  "use strict";
  const WLV = (window.WLV = window.WLV || {});
  const registry = (WLV.registry = WLV.registry || {});

  // A visual registers a mount function under its ID: WLV.register("V-15", (el, ctx) => {...}).
  // { eager: true } mounts it as soon as WLV.mountAll runs, not when it nears the screen: for a
  // visual that opens the page and has to move from the first frame.
  WLV.register = (id, mount, opts) => { registry[id] = mount; mount.eager = !!(opts && opts.eager); };

  const motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
  const desktopQuery = matchMedia("(min-width: 60.01em)");
  WLV.reduced = () => motionQuery.matches;

  // A CSS custom property, resolved. Canvas needs real colours, not var().
  WLV.css = (name, el) => getComputedStyle(el || document.documentElement).getPropertyValue(name).trim();

  // The palette, from tokens.css. surface, text and heading are the context of the stratum `el`
  // sits on, so a visual drawn on sky gets sky's inks.
  WLV.palette = (el) => {
    const c = (n) => WLV.css(n, el);
    return {
      snow: c("--stratum-snow"), snowAlt: c("--stratum-snow-alt"), dusk: c("--stratum-dusk"),
      sky: c("--stratum-sky"), conifer: c("--stratum-conifer"),
      ink: c("--ink"), inkMuted: c("--ink-muted"), headline: c("--ink-headline"), onDark: c("--ink-on-dark"),
      ruleSnow: c("--rule-snow"), ruleSky: c("--rule-sky"),
      amber: c("--state-amber"), amberText: c("--state-amber-text"), amberTextDark: c("--state-amber-text-dark"),
      violet: c("--state-violet"), violetText: c("--state-violet-text"), violetTextDark: c("--state-violet-text-dark"),
      danger: c("--state-danger"),
      surface: c("--surface"), text: c("--text-main"), heading: c("--heading-color")
    };
  };

  // A tint between two colours, as color-mix(in srgb, a, b t) makes it. Takes hex or computed rgb values.
  const channels = (s) => {
    const h = /^#([0-9a-f]{6})$/i.exec(String(s).trim());
    if (h) { const n = parseInt(h[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
    const f = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(String(s));
    return f ? [+f[1], +f[2], +f[3]] : null;
  };
  WLV.mix = (a, b, t) => {
    const A = channels(a), B = channels(b);
    if (!A || !B) return a;
    return "#" + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, "0")).join("");
  };

  // The slant, from --slant: 18.3 degrees. Light and progress only.
  WLV.slantDeg = () => Math.abs(parseFloat(WLV.css("--slant"))) || 0;
  WLV.slantSlope = () => Math.tan((WLV.slantDeg() * Math.PI) / 180);
  Object.defineProperty(WLV, "SLANT_DEG", { get: WLV.slantDeg, configurable: true });
  Object.defineProperty(WLV, "SLANT_SLOPE", { get: WLV.slantSlope, configurable: true });

  // The # mark (viewBox 0 0 32 32): two bars and the slanted strokes, and the cell of light at the
  // centre crossing. The same paths as the brand mark. Absolute M, H, V, L and Z only.
  const MARK_INK = "M1 8.5H31V12.5H1ZM1 19.5H31V23.5H1ZM11.82 2H16.02L14.3 7.2H10.1ZM7.93 13.8H12.13L10.67 18.2H6.47ZM4.3 24.8H8.5L6.78 30H2.58ZM21.22 2H25.42L23.7 7.2H19.5ZM13.7 24.8H17.9L16.18 30H11.98Z";
  const MARK_LIGHT = "M17.33 13.8H21.53L20.07 18.2H15.87Z";
  const parsePath = (d) => {
    const polys = [], tok = d.match(/[MHVLZ]|-?\d*\.?\d+/g);
    let cur = null, x = 0, y = 0;
    for (let i = 0; i < tok.length; i++) {
      const c = tok[i];
      if (c === "M") { x = +tok[++i]; y = +tok[++i]; cur = [[x, y]]; polys.push(cur); }
      else if (c === "H") { x = +tok[++i]; cur.push([x, y]); }
      else if (c === "V") { y = +tok[++i]; cur.push([x, y]); }
      else if (c === "L") { x = +tok[++i]; y = +tok[++i]; cur.push([x, y]); }
    }
    return polys;
  };
  const inConvex = (poly, px, py) => {
    let sign = 0;
    for (let i = 0; i < poly.length; i++) {
      const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length];
      const c = Math.sign((bx - ax) * (py - ay) - (by - ay) * (px - ax));
      if (c) { if (sign && c !== sign) return false; sign = c; }
    }
    return true;
  };
  const MARK_INK_POLYS = parsePath(MARK_INK), MARK_LIGHT_POLYS = parsePath(MARK_LIGHT);

  // The cells of a character grid the mark covers, for the visuals drawn in characters (V-15,
  // V-40): coverage from 3 × 3 samples a cell, and whether most of that coverage is the cell of
  // light. g = { cw, ch, ox, oy, size } in pixels: the cell's size, and the mark's box on the grid.
  WLV.markCells = (g) => {
    const cells = [];
    const r0 = Math.max(0, Math.floor(g.oy / g.ch)), r1 = Math.ceil((g.oy + g.size) / g.ch);
    const c0 = Math.max(0, Math.floor(g.ox / g.cw)), c1 = Math.ceil((g.ox + g.size) / g.cw);
    for (let r = r0; r < r1; r++) {
      for (let c = c0; c < c1; c++) {
        let hit = 0, lit = 0;
        for (let sy = 0; sy < 3; sy++) {
          for (let sx = 0; sx < 3; sx++) {
            const u = (((c + (sx + 0.5) / 3) * g.cw - g.ox) / g.size) * 32, v = (((r + (sy + 0.5) / 3) * g.ch - g.oy) / g.size) * 32;
            if (MARK_LIGHT_POLYS.some((p) => inConvex(p, u, v))) { hit++; lit++; }
            else if (MARK_INK_POLYS.some((p) => inConvex(p, u, v))) hit++;
          }
        }
        if (hit) cells.push({ c, r, cover: hit / 9, amber: lit * 2 > hit });
      }
    }
    return cells;
  };

  // Seeded random, so a drawing is the same on every load.
  WLV.rng = (seed) => {
    let s = (seed >>> 0) % 2147483647 || 1;
    return () => (s = (s * 16807) % 2147483647) / 2147483647;
  };

  // A page-unique id prefix, for ids inside inline SVG.
  let uids = 0;
  WLV.uid = (prefix) => prefix + "-" + ++uids;

  // Runs draw(t, dt) at most `fps` times a second, in seconds of time the element was on screen.
  // Off screen it pauses, and picks up where it left off. With reduced motion it draws one still
  // frame at `stillT`, and again on resize. A draw that returns false rests the loop: no frames,
  // and no time passes, until wake(), a resize, or the element coming back on screen. A draw that
  // returns a number of seconds asks for its next frame that much later: the loop sleeps on a timer
  // meanwhile, requesting no frames, and wake() ends the sleep early.
  // { eager: true } takes the element to be on screen from the start: the first frame is drawn and
  // the next one requested during this call, without waiting for the IntersectionObserver.
  // Returns { stop, redraw, wake }.
  WLV.loop = (el, draw, opts) => {
    const fps = (opts && opts.fps) || 30;
    const stillT = (opts && opts.stillT) || 0;
    let visible = !!(opts && opts.eager), raf = 0, last = 0, t = 0, stopped = false, timer = 0, nap = 0;
    const frame = (now) => {
      raf = 0;
      if (stopped || !visible || WLV.reduced()) return;
      if (!last) last = now;
      const dt = (now - last) / 1000;
      let sleep = 0;
      if (dt >= 1 / fps - 0.002) {
        t += Math.min(dt, 0.1 + nap);
        last = now;
        const next = draw(t, dt);
        if (next === false) return;
        sleep = nap = typeof next === "number" ? next : 0;
      }
      if (sleep > 0) timer = setTimeout(() => { timer = 0; raf = requestAnimationFrame(frame); }, sleep * 1000);
      else raf = requestAnimationFrame(frame);
    };
    const start = () => {
      if (stopped) return;
      if (WLV.reduced()) { draw(stillT, 0); return; }
      if (timer) { clearTimeout(timer); timer = 0; raf = requestAnimationFrame(frame); return; } // asleep: keep the clock
      if (!raf) { last = 0; raf = requestAnimationFrame(frame); }
    };
    const io = new IntersectionObserver((entries) => {
      visible = entries.some((e) => e.isIntersecting);
      if (visible) start();
    });
    io.observe(el);
    const onMotion = () => { if (visible) start(); };
    motionQuery.addEventListener("change", onMotion);
    const ro = new ResizeObserver(() => { if (WLV.reduced() || !visible) draw(WLV.reduced() ? stillT : t, 0); else start(); });
    ro.observe(el);
    if (visible) { if (!WLV.reduced()) draw(0, 0); start(); }
    return {
      stop() { stopped = true; io.disconnect(); ro.disconnect(); motionQuery.removeEventListener("change", onMotion); if (raf) cancelAnimationFrame(raf); clearTimeout(timer); },
      redraw() { draw(WLV.reduced() ? stillT : t, 0); },
      wake() { if (visible) start(); }
    };
  };

  // A canvas that fills its box at the device's pixel ratio. resize() returns { w, h, ctx } in CSS pixels.
  WLV.canvas = (el) => {
    const cv = document.createElement("canvas");
    cv.setAttribute("aria-hidden", "true");
    el.appendChild(cv);
    const ctx = cv.getContext("2d");
    const resize = () => {
      const r = el.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(r.width)), h = Math.max(1, Math.floor(r.height));
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
        cv.style.width = w + "px"; cv.style.height = h + "px";
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h, ctx };
    };
    return { cv, ctx, resize };
  };

  // SVG writers for drawn scenes. A shape names a scene class (s-trunk and so on, in components.css),
  // never a colour; a shape with no class inherits its fill, so one <use> can paint a group.
  const n1 = (v) => Math.round(v * 10) / 10;
  const pts = (a) => a.map((p) => n1(p[0]) + "," + n1(p[1])).join(" ");
  const cls = (c) => (c ? ` class="s-${c}"` : "");
  WLV.draw = {
    n1,
    box: (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]],
    poly: (a, c, attr) => `<polygon points="${pts(a)}"${cls(c)}${attr || ""}/>`,
    rect: (x, y, w, h, c, attr) => `<rect x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}"${cls(c)}${attr || ""}/>`,
    use: (id, c) => `<use href="#${id}"${cls(c)}/>`,
    svg: (w, h, body, par) =>
      `<svg class="visual__art" viewBox="0 0 ${w} ${h}" preserveAspectRatio="${par || "xMidYMax slice"}" aria-hidden="true" focusable="false">${body}</svg>`,
    // A gouache edge: each side of the polygon split into steps of about `step` units, each inner
    // point nudged across the side by up to `amp`. The corners stay where they are.
    wobble: (pl, amp, step, r) => {
      const out = [];
      for (let i = 0; i < pl.length; i++) {
        const a = pl[i], b = pl[(i + 1) % pl.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const k = Math.max(1, Math.round(len / step));
        const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
        out.push(a);
        for (let j = 1; j < k; j++) {
          const t = j / k, d = (r() * 2 - 1) * amp;
          out.push([a[0] + (b[0] - a[0]) * t + nx * d, a[1] + (b[1] - a[1]) * t + ny * d]);
        }
      }
      return out;
    }
  };

  // Adds .is-paused to `target` while `watch` is off screen, so a CSS loop (.bands--loading) rests.
  WLV.pauseOffscreen = (watch, target) => {
    const t = target || watch;
    const io = new IntersectionObserver((entries) => t.classList.toggle("is-paused", !entries.some((e) => e.isIntersecting)));
    io.observe(watch);
    return () => io.disconnect();
  };

  // Mobile site header menu (.site-header in components.css): adds .has-menu and a scrim backdrop,
  // toggles .is-open and ARIA state without setting inline styles, and closes on backdrop tap,
  // Escape, link click, or widening past 60em. Safe to call again: dataset.menuReady guards it.
  const initMenus = (scope) => {
    scope.querySelectorAll(".site-header").forEach((header) => {
      if (header.dataset.menuReady) return;
      const toggle = header.querySelector(".site-header__toggle");
      const menu = header.querySelector(".site-header__menu");
      if (!toggle || !menu) return;
      header.dataset.menuReady = "true";
      header.classList.add("has-menu");

      const inner = header.querySelector(".site-header__inner");
      let backdrop = header.querySelector(".site-header__backdrop");
      if (!backdrop) {
        backdrop = document.createElement("div");
        backdrop.className = "site-header__backdrop";
        backdrop.setAttribute("aria-hidden", "true");
        header.insertBefore(backdrop, inner || header.firstChild);
      }

      const setOpen = (open, returnFocus) => {
        header.classList.toggle("is-open", open);
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
        toggle.setAttribute("aria-label", open ? "Close menu" : "Menu");
        if (!open && returnFocus) toggle.focus();
      };

      toggle.addEventListener("click", () => {
        setOpen(!header.classList.contains("is-open"), false);
      });
      backdrop.addEventListener("click", () => setOpen(false, false));
      menu.addEventListener("click", (e) => {
        if (e.target && e.target.closest && e.target.closest("a")) setOpen(false, false);
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && header.classList.contains("is-open")) setOpen(false, true);
      });
      desktopQuery.addEventListener("change", (e) => {
        if (e.matches && header.classList.contains("is-open")) setOpen(false, false);
      });
    });
  };

  // Docs navigation (.docs in components.css): adds .has-docs, opens the disclosure on desktop
  // (> 60em) and keeps it collapsed on mobile (<= 60em), syncing across breakpoint changes and
  // closing on link click on mobile. Skips static previews marked [data-docs-static]. Safe to call
  // again: dataset.docsReady guards it.
  const initDocs = (scope) => {
    scope.querySelectorAll(".docs").forEach((docs) => {
      if (docs.dataset.docsReady || docs.closest("[data-docs-static]")) return;
      const drawer = docs.querySelector(".docs__drawer");
      if (!drawer) return;
      docs.dataset.docsReady = "true";
      docs.classList.add("has-docs");
      drawer.open = desktopQuery.matches;

      const nav = drawer.querySelector(".docs__nav");
      if (nav) {
        nav.addEventListener("click", (e) => {
          if (!desktopQuery.matches && e.target && e.target.closest && e.target.closest("a")) {
            drawer.open = false;
          }
        });
      }
      desktopQuery.addEventListener("change", (e) => {
        drawer.open = e.matches;
      });
    });
  };

  // Mounts each [data-v] visual under root once, when it comes within 300px of the screen (an
  // eager one at once), and marks it aria-hidden: these visuals are decoration. An ID with no
  // registered visual gets data-missing, so a missing script never blanks the page. Also pauses
  // loading bands off screen and wires mobile site header menus and docs drawers. Safe to call
  // again after new content arrives: nothing mounts twice.
  WLV.mountAll = (root) => {
    const scope = root || document;
    initMenus(scope);
    initDocs(scope);
    const mountOne = (el) => {
      const id = el.dataset.v, mount = registry[id];
      if (!mount) { el.dataset.missing = "true"; return; }
      el.dataset.mounted = "true";
      try { mount(el, { variant: el.dataset.variant || "", palette: WLV.palette(el) }); }
      catch (err) { el.dataset.failed = "true"; console.error(id, err); }
    };
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        mountOne(e.target);
      }
    }, { rootMargin: "300px 0px" });
    scope.querySelectorAll("[data-v]").forEach((el) => {
      if (el.dataset.mounting) return;
      el.dataset.mounting = "true";
      el.setAttribute("aria-hidden", "true");
      const mount = registry[el.dataset.v];
      if (mount && mount.eager) mountOne(el); else io.observe(el);
    });
    scope.querySelectorAll(".bands--loading").forEach((el) => {
      if (el.dataset.paused) return;
      el.dataset.paused = "watched";
      WLV.pauseOffscreen(el);
    });
  };

  // Terms (.term in components.css): CSS shows a term's tip on hover and focus. This fixes the tip
  // to the viewport beside its label (.term--placed): below it, or above it when it doesn't fit
  // below and there is more room above, and moved left or right to stay whole, so a box that
  // scrolls or clips, such as a .table-wrap, never cuts it. The tip follows its label while
  // anything scrolls, and hides when a box scrolls the label out of sight. It hides on Escape until
  // the pointer or focus comes back; a tap focuses the label (Safari doesn't) and a tap elsewhere
  // hides the tip. Listens on the document, so terms rendered later work too.
  const termOf = (n) => (n && n.closest ? n.closest(".term") : null);
  const resetTip = (term) => {
    const tip = term && term.querySelector(".term__tip");
    if (tip) tip.style.left = tip.style.top = "";
    if (term) term.classList.remove("term--above", "term--placed");
  };
  const placeTip = (term) => {
    const tip = term.querySelector(".term__tip"), label = term.querySelector(".term__label");
    if (!tip || !label) return;
    resetTip(term);
    term.classList.add("term--placed");
    const r = tip.getBoundingClientRect();
    if (!r.width) { term.classList.remove("term--placed"); return; }
    const edge = parseFloat(WLV.css("--space-4")) || 16, gap = parseFloat(WLV.css("--space-2")) || 8;
    const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    const l = label.getBoundingClientRect();
    const roomBelow = vh - edge - l.bottom - gap, roomAbove = l.top - gap - edge;
    const above = r.height > roomBelow && roomAbove > roomBelow;
    if (above) term.classList.add("term--above");
    // r is the tip at top 0, left 0: the viewport's corner, or the corner of an ancestor that holds
    // fixed boxes (a container query's box does), so both offsets are taken from there.
    tip.style.top = (above ? l.top - gap - r.height : l.bottom + gap) - r.top + "px";
    tip.style.left = Math.max(edge, Math.min(l.left, vw - edge - r.width)) - r.left + "px";
  };
  const follow = (e) => {
    const box = e && e.target && e.target.nodeType === 1 ? e.target : null;
    document.querySelectorAll(".term--placed").forEach((term) => {
      if (box && box.contains(term)) {
        const b = box.getBoundingClientRect(), l = term.querySelector(".term__label").getBoundingClientRect();
        if (l.right <= b.left || l.left >= b.right || l.bottom <= b.top || l.top >= b.bottom) {
          term.classList.add("is-dismissed");
          resetTip(term);
          return;
        }
      }
      placeTip(term);
    });
  };
  document.addEventListener("scroll", follow, { capture: true, passive: true });
  window.addEventListener("resize", () => follow(), { passive: true });
  const openTerm = (term) => {
    term.classList.remove("is-dismissed");
    const tip = term.querySelector(".term__tip");
    if (!tip) return;
    if (tip.getBoundingClientRect().width === 0) requestAnimationFrame(() => placeTip(term));
    else placeTip(term);
  };
  document.addEventListener("pointerover", (e) => {
    const term = termOf(e.target);
    if (term && !term.contains(e.relatedTarget)) openTerm(term);
  });
  document.addEventListener("pointerout", (e) => {
    const term = termOf(e.target);
    if (term && !term.contains(e.relatedTarget) && !term.matches(":focus-within")) resetTip(term);
  });
  document.addEventListener("focusin", (e) => { const term = termOf(e.target); if (term) openTerm(term); });
  document.addEventListener("focusout", (e) => {
    const term = termOf(e.target);
    if (term && !term.contains(e.relatedTarget) && !term.matches(":hover")) resetTip(term);
  });
  document.addEventListener("click", (e) => {
    const label = e.target.closest && e.target.closest(".term__label");
    if (label && document.activeElement !== label) label.focus({ focusVisible: false });
  });
  document.addEventListener("pointerdown", (e) => {
    // Focus on the label or on a link in the tip: a tap outside the term hides the tip.
    const a = document.activeElement, term = termOf(a);
    if (term && !term.contains(e.target)) a.blur();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    document.querySelectorAll(".term").forEach((term) => {
      if (term.matches(":hover, :focus-within")) {
        term.classList.add("is-dismissed");
        resetTip(term);
      }
    });
  });

  // A page whose scripts load while it is parsed (at the end of <body>, or with defer) mounts by
  // itself; an app that renders later calls WLV.mountAll(itsRoot).
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => WLV.mountAll());
})();
