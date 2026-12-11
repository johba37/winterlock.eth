// Reason tiles (R-5, section 17 of components.css). A plain script, no modules; it needs nothing
// else. Each tile is a button: a tap, a click, Enter or Space opens its sentence and closes the
// others, and again closes it (aria-expanded). It adds .is-live, so components.css hides a sentence
// until its tile is open or has keyboard focus. Without this script every sentence shows.
(function () {
  "use strict";
  document.querySelectorAll(".reasons").forEach((root) => {
    const tiles = Array.from(root.querySelectorAll(".reasons__tile"));
    const open = (tile, on) => tile.setAttribute("aria-expanded", on ? "true" : "false");
    tiles.forEach((tile) => {
      open(tile, false);
      tile.addEventListener("click", () => {
        const on = tile.getAttribute("aria-expanded") !== "true";
        tiles.forEach((t) => open(t, t === tile && on));
      });
    });
    root.classList.add("is-live");
  });
})();
