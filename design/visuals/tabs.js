// Tabs: one of several views, one shown at a time (components.css, "Tabs"). A plain script, no
// modules; it needs nothing else. Every [data-tabs] is a group: a role="tablist" of role="tab"
// buttons, each naming its role="tabpanel" with aria-controls. A click on a tab shows its panel and
// hides the others. In the list, the arrow keys move to the previous or next tab and show it (from
// the last round to the first), Home and End to the first and the last; only the shown tab is in
// the tab order. Left and right, up and down both work, as the list may stand in a row or a column.
// The tab written aria-selected="true" shows first, or else the first tab. The group says what
// changed with a "tabs:change" event (detail: the shown tab); to show a tab from a script, click it.
// It adds .is-live to the group. Write the markup as this script leaves it, so nothing jumps while
// the page loads; without JavaScript, CSS hides the list and shows every panel. Groups rendered
// later: WLV.tabs(root).
(function () {
  "use strict";
  const WLV = (window.WLV = window.WLV || {});
  const KEYS = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

  const mount = (group) => {
    if (group.classList.contains("is-live")) return;
    const own = (n) => n.closest("[data-tabs]") === group;
    const panelOf = (t) => document.getElementById(t.getAttribute("aria-controls"));
    const list = Array.from(group.querySelectorAll('[role="tablist"]')).find(own);
    if (!list) return;
    const tabs = Array.from(list.querySelectorAll('[role="tab"]')).filter((t) => own(t) && panelOf(t));
    if (!tabs.length) return;
    let shown = tabs.find((t) => t.getAttribute("aria-selected") === "true") || tabs[0];

    const show = (tab, say) => {
      shown = tab;
      for (const t of tabs) {
        t.setAttribute("aria-selected", t === tab ? "true" : "false");
        t.setAttribute("tabindex", t === tab ? "0" : "-1");
        panelOf(t).hidden = t !== tab;
      }
      if (say) group.dispatchEvent(new CustomEvent("tabs:change", { detail: tab }));
    };

    for (const t of tabs) t.addEventListener("click", () => { if (t !== shown) show(t, true); });
    list.addEventListener("keydown", (e) => {
      const i = tabs.indexOf(e.target);
      if (i < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
      const n = tabs.length;
      const to = e.key in KEYS ? (i + KEYS[e.key] + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
      if (to < 0) return;
      e.preventDefault();
      tabs[to].focus();
      if (tabs[to] !== shown) show(tabs[to], true);
    });
    show(shown, false);
    group.classList.add("is-live");
  };

  // The groups already parsed mount at once, as the script runs; any after it once the page is read.
  WLV.tabs = (root) => (root || document).querySelectorAll("[data-tabs]").forEach(mount);
  WLV.tabs();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => WLV.tabs());
})();
