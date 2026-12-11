// The reveal: tap a thing to read a short explanation (components.css, "Reveal"). A plain script, no
// modules; it needs nothing else. Every [data-reveal] is a group. Each button in it with aria-controls
// opens the panel it names and closes the group's open one; the button again, a [data-reveal-close]
// button in the group or Escape closes it, and Close and Escape return focus to the button. A term's
// tip inside takes the first Escape (kit.js hides it); the next one closes the panel.
// It adds .is-live to the group, shows its [data-reveal-hint], and says what changed with a
// "reveal:change" event on the group (detail: the open button, or null). A panel outside its button
// is hidden while closed; several buttons may share one panel. A panel inside its button (the reason
// tiles, R-5) is left to CSS, which shows it from aria-expanded, so a row of tiles keeps its height.
// Without this script every panel shows. Groups rendered later: WLV.reveal(root).
(function () {
  "use strict";
  const WLV = (window.WLV = window.WLV || {});
  const reduced = () => !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  const mount = (group) => {
    if (group.classList.contains("is-live")) return;
    const own = (n) => n.closest("[data-reveal]") === group;
    const panelOf = (b) => document.getElementById(b.getAttribute("aria-controls"));
    const triggers = Array.from(group.querySelectorAll("button[aria-controls]"))
      .filter((b) => own(b) && !b.hasAttribute("data-reveal-close") && panelOf(b));
    const inside = (b) => b.contains(panelOf(b));
    let open = null;

    const choose = (b, say) => {
      open = b;
      for (const t of triggers) t.setAttribute("aria-expanded", t === b ? "true" : "false");
      for (const t of triggers) if (!inside(t)) panelOf(t).hidden = !(b && panelOf(b) === panelOf(t));
      if (say) group.dispatchEvent(new CustomEvent("reveal:change", { detail: b }));
    };
    const close = () => {
      const b = open;
      if (!b) return;
      choose(null, true);
      b.focus();
    };

    for (const b of triggers) {
      b.addEventListener("click", () => {
        if (open === b) { choose(null, true); return; }
        choose(b, true);
        if (inside(b)) return;
        // The panel opens below: bring it into view if it isn't.
        const p = panelOf(b), r = p.getBoundingClientRect();
        if (r.bottom > window.innerHeight || r.top < 0) p.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
      });
    }
    group.querySelectorAll("[data-reveal-close]").forEach((c) => {
      if (!own(c)) return;
      c.hidden = false;
      c.addEventListener("click", close);
    });
    group.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !open) return;
      const term = e.target.closest && e.target.closest(".term");
      if (term && !term.classList.contains("is-dismissed")) return;
      e.preventDefault();
      close();
    });
    group.querySelectorAll("[data-reveal-hint]").forEach((h) => { if (own(h)) h.hidden = false; });
    choose(null, false);
    group.classList.add("is-live");
  };

  // The groups already parsed mount at once, as the script runs; any after it once the page is read.
  WLV.reveal = (root) => (root || document).querySelectorAll("[data-reveal]").forEach(mount);
  WLV.reveal();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => WLV.reveal());
})();
