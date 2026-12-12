// The shot stack (components.css, 33): up to three screens of the extension standing one behind
// the other. A plain script, no modules; it needs nothing else. Every [data-shot-stack] is a stack
// of .shot-stack__item, each holding one .side-shot that takes keyboard focus.
//
// Which screen stands in front: hovering a screen with a mouse or pen brings it forward while the
// pointer is over the stack; a click, a tap or keyboard focus brings it forward to stay. Each
// item's data-depth is 0 for the screen in front and 1, 2 for the others, in their written order,
// so a screen behind keeps its place when one in front of it comes forward; CSS stands each back
// that far. Each keeps its place across, so a screen never moves out from under the pointer. The item
// written data-depth="0" stands in front first. In the row (a phone, a narrow column, reduced
// motion) CSS ignores the depths.
//
// A screen's light, played when the screen comes forward while it is on screen, and in the row
// when it scrolls into view; never again by itself, and not at all with reduced motion:
//   data-shot-play="count"  a figure counts up from 0 in STEPS steps a BEAT apart, once a page;
//   data-shot-play="draw"   a .wallet-trend (an <svg>) draws in from the left over --duration-trend
//                           (as long as a count), once a page: .is-undrawn, then .is-drawing;
//   data-shot-play="light"  an .addr-blocks lights its blocks (.is-lit) one after another, STAGGER
//                           apart, each for a BEAT;
//   data-shot-play="hold"   a .btn--hold fills as a hold does (.is-holding, --duration-hold), then
//                           shows its done label (.is-done) for DONE seconds.
// A play doesn't start again while it runs. In the stack it starts once the screen has come
// forward (--duration-stack). No character changes more than 3 times a second: a step or a light
// lasts a BEAT (0.34 s), and a hold's label changes twice in 3.1 s; a line drawing in changes no
// character.
// It adds .is-live to the stack. Stacks rendered later: WLV.shots(root).
(function () {
  "use strict";
  const WLV = (window.WLV = window.WLV || {});
  const motion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  const reduced = () => !!(motion && motion.matches);

  const BEAT = 0.34, STEPS = 4, STAGGER = 0.2, DONE = 1.6;
  const SEEN = 0.6; // the share of a screen on screen before its light plays

  // A duration token in seconds ("700ms", "1.5s"), or `d` if it isn't set.
  const seconds = (el, name, d) => {
    const v = getComputedStyle(el).getPropertyValue(name).trim(), n = parseFloat(v);
    return isNaN(n) ? d : /ms$/.test(v) ? n / 1000 : n;
  };
  const later = (s, f) => setTimeout(f, s * 1000);

  // A count's text at step k of STEPS: its figure times k / STEPS, with as many decimals and the
  // words around it kept ("$3,613.99" at step 2: "$1,807.00"); at the last step the text itself.
  const countAt = (text, k) => {
    const m = /(\d[\d,]*)(?:\.(\d+))?/.exec(text);
    if (!m || k >= STEPS) return text;
    const value = parseFloat(m[0].replace(/,/g, "")), dec = m[2] ? m[2].length : 0;
    const shown = (value * k / STEPS).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
    return text.slice(0, m.index) + shown + text.slice(m.index + m[0].length);
  };

  // The plays. Each calls done() when it has finished.
  const PLAYS = {
    count(el, done) {
      const text = el.dataset.shotFinal || (el.dataset.shotFinal = el.textContent);
      for (let k = 0; k <= STEPS; k++) later(k * BEAT, () => { el.textContent = countAt(text, k); if (k === STEPS) done(); });
    },
    light(el, done) {
      const blocks = el.querySelectorAll(".addr-blocks__group");
      blocks.forEach((b, i) => {
        later(i * STAGGER, () => b.classList.add("is-lit"));
        later(i * STAGGER + BEAT, () => b.classList.remove("is-lit"));
      });
      later(Math.max(0, blocks.length - 1) * STAGGER + BEAT, done);
    },
    draw(el, done) {
      el.classList.remove("is-drawing");
      el.classList.add("is-undrawn");
      void el.getBoundingClientRect(); // the start is laid out before the transition runs
      el.classList.add("is-drawing");
      el.classList.remove("is-undrawn");
      later(seconds(el, "--duration-trend", STEPS * BEAT), () => { el.classList.remove("is-drawing"); done(); });
    },
    hold(el, done) {
      const hold = seconds(el, "--duration-hold", 1.5);
      el.classList.add("is-holding");
      later(hold, () => {
        el.classList.remove("is-holding");
        el.classList.add("is-done");
        later(DONE, () => { el.classList.remove("is-done"); done(); });
      });
    },
  };

  const mount = (stack) => {
    if (stack.classList.contains("is-live")) return;
    const stage = stack.querySelector(".shot-stack__stage") || stack;
    const items = Array.from(stack.querySelectorAll(".shot-stack__item"));
    if (!items.length) return;
    const shotOf = (item) => item.querySelector(".side-shot") || item;
    // The row: CSS lays the stage out as a scrolling flex row there, the stack as a block.
    const row = () => getComputedStyle(stage).display === "flex";
    let pinned = Math.max(0, items.findIndex((it) => it.dataset.depth === "0"));
    let front = -1;
    const seen = items.map(() => false);
    const running = new Set(), counted = new Set();
    const ONCE = new Set(["count", "draw"]); // the plays that run once a page

    const play = (i) => {
      if (reduced() || !seen[i]) return;
      items[i].querySelectorAll("[data-shot-play]").forEach((el) => {
        const kind = el.dataset.shotPlay, run = PLAYS[kind];
        if (!run || running.has(el) || (ONCE.has(kind) && counted.has(el))) return;
        if (ONCE.has(kind)) counted.add(el);
        running.add(el);
        run(el, () => running.delete(el));
      });
    };
    // In the stack, once the screen has come forward, if it still stands in front.
    const playSoon = (i) => {
      if (row()) { play(i); return; }
      later(seconds(stack, "--duration-stack", 0.7), () => { if (front === i) play(i); });
    };

    const show = (i) => {
      if (i === front) return;
      front = i;
      let d = 0;
      items.forEach((it, j) => { it.dataset.depth = String(j === i ? 0 : Math.min(2, ++d)); });
      playSoon(i);
    };

    items.forEach((item, i) => {
      const shot = shotOf(item);
      item.addEventListener("pointerenter", (e) => { if (e.pointerType !== "touch" && !row()) show(i); });
      shot.addEventListener("click", () => { pinned = i; if (front === i) playSoon(i); else show(i); });
      shot.addEventListener("focus", () => { pinned = i; show(i); });
    });
    stage.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") show(pinned); });

    // A count starts at 0, and a line undrawn, if its screen is in view already, so neither shows
    // its end first.
    if (!reduced() && "IntersectionObserver" in window) {
      const r = items[pinned].getBoundingClientRect();
      const inView = r.height > 0 && Math.min(r.bottom, innerHeight) - Math.max(r.top, 0) >= SEEN * r.height;
      if (inView) items[pinned].querySelectorAll('[data-shot-play="count"]').forEach((el) => {
        el.dataset.shotFinal = el.textContent;
        el.textContent = countAt(el.textContent, 0);
      });
      if (inView) items[pinned].querySelectorAll('[data-shot-play="draw"]').forEach((el) => el.classList.add("is-undrawn"));
    }

    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((entries) => {
        for (const e of entries) {
          const i = items.indexOf(e.target);
          const now = e.isIntersecting && e.intersectionRatio >= SEEN - 0.01;
          if (now === seen[i]) continue;
          seen[i] = now;
          if (now && (row() || i === front)) play(i);
        }
      }, { threshold: [0, SEEN] });
      items.forEach((it) => io.observe(it));
    }
    front = pinned;
    items.forEach((it, j) => { it.dataset.depth = String(Math.min(2, Math.abs(j - pinned))); });
    stack.classList.add("is-live");
  };

  // The stacks already parsed mount at once, as the script runs; any after it once the page is read.
  WLV.shots = (root) => (root || document).querySelectorAll("[data-shot-stack]").forEach(mount);
  WLV.shots();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => WLV.shots());
})();
