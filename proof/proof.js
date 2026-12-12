(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const board = document.getElementById("board");
  const svg = document.getElementById("puzzle");
  const listEl = document.getElementById("list");
  const panel = document.getElementById("piece-panel");
  const panelState = document.getElementById("piece-panel-state");
  const panelStateText = document.getElementById("piece-panel-state-text");
  const panelGlyph = document.getElementById("piece-panel-glyph");
  const panelTitle = document.getElementById("piece-panel-title");
  const panelBody = document.getElementById("piece-panel-body");
  const panelThm = document.getElementById("piece-panel-thm");
  const panelClose = document.getElementById("piece-panel-close");
  const announce = document.getElementById("piece-announce");

  const svgEl = (tag, attrs, text) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
      el.setAttribute(key, String(value));
    }
    if (text !== undefined) el.textContent = text;
    return el;
  };


  const setHash = hash => {
    try {
      history.replaceState(null, "", hash || (location.pathname + location.search));
    } catch (e) {}
  };

  // Read the eight pieces directly from the static list so copy has a single source of truth.
  const pieces = Array.from(listEl ? listEl.querySelectorAll(':scope > li[id^="p-"]') : []).map(li => {
    const id = li.id.slice(2);
    const ok = li.classList.contains("ok");
    const t = li.dataset.t || "";
    const s = li.dataset.s || "";
    const heading = li.querySelector("h3");
    const h = heading ? heading.textContent.trim() : "";
    const body = Array.from(li.querySelectorAll("p:not(.state-mark):not(.thm)")).map(p => p.textContent.trim());
    const thmCode = li.querySelector(".thm code");
    const thm = thmCode ? thmCode.textContent.trim() : "";
    return { id, ok, t, s, h, body, thm };
  });
  const pieceById = new Map(pieces.map(p => [p.id, p]));

  if (board && svg && panel && pieces.length) {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const provedCount = pieces.filter(p => p.ok).length;
    let lit = reduce ? provedCount : 0;
    let lightTimer = null;
    let selectedId = null;
    let lastWidth = 0;

    const pathMap = new Map();
    const ringPath = svgEl("path", { class: "puzzle-ring", "aria-hidden": "true", hidden: "" });
    const focusPath = svgEl("path", { class: "puzzle-focus", "aria-hidden": "true", hidden: "" });

    const sign = (a, b) => ((a * 5 + b * 3) % 2 === 0 ? 1 : -1);

    const splitTwoLines = text => {
      const trimmed = text.trim();
      let best = null;
      let bestMax = Infinity;
      for (let i = 0; i < trimmed.length; i++) {
        if (trimmed[i] !== " ") continue;
        const left = trimmed.slice(0, i).trim();
        const right = trimmed.slice(i + 1).trim();
        if (!left || !right) continue;
        const maxLen = Math.max(left.length, right.length);
        if (maxLen < bestMax) {
          bestMax = maxLen;
          best = [left, right];
        }
      }
      return best;
    };

    // One tab or slot in the middle of an edge, sized by k (the piece's shorter side), not by the edge's length,
    // so it never reaches the labels; symmetric, so both pieces trace the same curve.
    const edge = (ax, ay, bx, by, nx, ny, k) => {
      const L = Math.hypot(bx - ax, by - ay);
      const ex = (bx - ax) / L;
      const ey = (by - ay) / L;
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const pt = (t, o) => `${(mx + ex * (t - 0.5) * k + nx * o * k).toFixed(1)} ${(my + ey * (t - 0.5) * k + ny * o * k).toFixed(1)}`;
      return `L${pt(0.37, 0)}C${pt(0.43, 0.02)} ${pt(0.33, 0.2)} ${pt(0.5, 0.21)}C${pt(0.67, 0.2)} ${pt(0.57, 0.02)} ${pt(0.63, 0)}L${bx.toFixed(1)} ${by.toFixed(1)}`;
    };

    const idFromHash = () => {
      const match = /^#p-([a-z0-9-]+)$/.exec(location.hash);
      return match && pieceById.has(match[1]) ? match[1] : null;
    };

    const syncSelectionUI = () => {
      for (const el of svg.querySelectorAll(".piece")) {
        const isSelected = el.dataset.id === selectedId;
        el.classList.toggle("is-selected", isSelected);
        el.setAttribute("aria-expanded", isSelected ? "true" : "false");
      }
      if (selectedId && pathMap.has(selectedId)) {
        const p = pieceById.get(selectedId);
        ringPath.setAttribute("d", pathMap.get(selectedId));
        ringPath.classList.toggle("puzzle-ring--proved", Boolean(p && p.ok));
        ringPath.removeAttribute("hidden");
      } else {
        ringPath.setAttribute("d", "");
        ringPath.setAttribute("hidden", "");
      }
    };

    const syncFocusRing = id => {
      if (id && pathMap.has(id)) {
        focusPath.setAttribute("d", pathMap.get(id));
        focusPath.removeAttribute("hidden");
      } else {
        focusPath.setAttribute("d", "");
        focusPath.setAttribute("hidden", "");
      }
    };

    const lightAllNow = () => {
      if (lightTimer) {
        clearTimeout(lightTimer);
        lightTimer = null;
      }
      if (lit >= provedCount) return;
      lit = provedCount;
      for (const el of svg.querySelectorAll(".piece[data-g]")) {
        if (Number(el.dataset.g) > 0) {
          el.classList.remove("todo");
          el.classList.add("lit");
        }
      }
    };

    const scrollBoardIntoView = behavior => {
      board.scrollIntoView({ block: "start", behavior });
    };

    const ensurePanelVisible = id => {
      const rect = panel.getBoundingClientRect();
      if (rect.top <= window.innerHeight - 80) return;
      const boardRect = board.getBoundingClientRect();
      const pieceEl = svg.querySelector(`.piece[data-id="${id}"]`);
      const pieceRect = pieceEl ? pieceEl.getBoundingClientRect() : boardRect;
      const targetVisible = Math.min(rect.height + 24, Math.max(180, window.innerHeight * 0.42));
      const desiredDelta = rect.top - (window.innerHeight - targetVisible);
      const maxDeltaBoard = Math.max(0, boardRect.top - 16);
      const maxDeltaPiece = Math.max(0, pieceRect.top - 16);
      const delta = Math.max(0, Math.min(desiredDelta, maxDeltaBoard, maxDeltaPiece));
      if (delta > 0) {
        window.scrollBy({ top: delta, behavior: reduce ? "auto" : "smooth" });
      }
    };

    const openPiece = (id, { focusTitle = true, updateHash = true, scrollMode = "gentle" } = {}) => {
      const p = pieceById.get(id);
      if (!p) return;

      lightAllNow();
      selectedId = p.id;
      syncSelectionUI();

      panelState.classList.toggle("state-mark--protected", p.ok);
      panelState.classList.toggle("state-mark--pending", !p.ok);
      if (panelGlyph) {
        panelGlyph.setAttribute("href", panelGlyph.getAttribute("href").replace(/#.*$/, p.ok ? "#state-yes" : "#state-part"));
      }
      panelStateText.textContent = p.ok ? "Proved" : "Not proved yet";
      panel.classList.toggle("piece-panel--proved", p.ok);
      panelTitle.textContent = p.h;

      panelBody.replaceChildren(...p.body.map(text => {
        const para = document.createElement("p");
        para.textContent = text;
        return para;
      }));

      if (p.thm) {
        const codeEl = document.createElement("code");
        codeEl.textContent = p.thm;
        panelThm.replaceChildren(document.createTextNode("In Lean: "), codeEl);
        panelThm.hidden = false;
      } else {
        panelThm.replaceChildren();
        panelThm.hidden = true;
      }

      panel.hidden = false;
      if (!reduce) {
        panel.classList.remove("is-opening");
        void panel.offsetWidth;
        panel.classList.add("is-opening");
      }

      if (announce) {
        announce.textContent = `${p.h}, ${p.ok ? "Proved" : "Not proved yet"}`;
      }

      if (updateHash && location.hash !== `#p-${p.id}`) {
        setHash(`#p-${p.id}`);
      }

      if (focusTitle) {
        panelTitle.focus({ preventScroll: true });
      }

      if (scrollMode === "board") {
        scrollBoardIntoView(reduce ? "auto" : "smooth");
      } else if (scrollMode === "board-instant") {
        scrollBoardIntoView("auto");
      } else if (scrollMode === "gentle") {
        ensurePanelVisible(p.id);
      }
    };

    const closePiece = ({ returnFocus = true, updateHash = true } = {}) => {
      const closingId = selectedId;
      if (!closingId) return;

      selectedId = null;
      syncSelectionUI();
      panel.hidden = true;
      panel.classList.remove("is-opening");

      if (announce) {
        announce.textContent = "";
      }

      if (updateHash && location.hash === `#p-${closingId}`) {
        setHash("");
      }

      if (returnFocus) {
        const pieceEl = svg.querySelector(`.piece[data-id="${closingId}"]`);
        if (pieceEl) pieceEl.focus({ preventScroll: true });
      }
    };

    // Pointer or keyboard, tracked here rather than read from :focus-visible, which browsers apply
    // unevenly to SVG elements. A click never moves focus, so it never shows a focus ring; the
    // keyboard moves focus to the panel and back, and shows one ring.
    let usingPointer = false;
    document.addEventListener("pointerdown", () => { usingPointer = true; }, true);
    document.addEventListener("keydown", () => { usingPointer = false; }, true);

    const togglePiece = id => {
      if (selectedId === id) {
        closePiece({ returnFocus: !usingPointer });
      } else {
        openPiece(id, { focusTitle: !usingPointer, updateHash: true, scrollMode: "gentle" });
      }
    };

    const draw = force => {
      const W = svg.clientWidth;
      if (!W) return;
      if (!force && W === lastWidth) return;
      lastWidth = W;

      const activePiece = document.activeElement && svg.contains(document.activeElement)
        ? document.activeElement.closest(".piece")
        : null;
      const activeId = activePiece ? activePiece.dataset.id : null;
      const activeVisible = activePiece ? !usingPointer : false;

      const cols = W < 560 ? 2 : 4;
      const rows = Math.ceil(pieces.length / cols);
      const cw = W / cols;
      const ch = cols === 4 ? 150 : 118;
      const k = Math.min(cw, ch) * (cols === 4 ? 1 : 0.62);
      const H = ch * rows;

      svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      svg.style.height = `${H}px`;

      const fs = cols === 4 ? (cw < 200 ? 14 : 16) : 13.5;
      pathMap.clear();

      let gIndex = 0;
      const layouts = [];
      const nodes = pieces.map((p, i) => {
        const r = Math.floor(i / cols);
        const c = i % cols;
        const x0 = c * cw;
        const y0 = r * ch;
        const x1 = x0 + cw;
        const y1 = y0 + ch;

        let d = `M${x0} ${y0}`;
        d += r === 0 ? `L${x1} ${y0}` : edge(x0, y0, x1, y0, 0, sign(r - 1, c), k);
        d += c === cols - 1 ? `L${x1} ${y1}` : edge(x1, y0, x1, y1, sign(r, c + 7), 0, k);
        d += r === rows - 1 ? `L${x0} ${y1}` : edge(x1, y1, x0, y1, 0, sign(r, c), k);
        d += c === 0 ? `L${x0} ${y0}` : edge(x0, y1, x0, y0, sign(r, c + 6), 0, k);
        d += "Z";
        pathMap.set(p.id, d);

        const cx = x0 + cw / 2;
        const cy = y0 + ch / 2;
        const g = p.ok ? ++gIndex : 0;
        const isLit = g > 0 && g <= lit;
        const isSelected = p.id === selectedId;

        const a = svgEl("a", {
          href: `#p-${p.id}`,
          role: "button",
          tabindex: "0",
          "data-id": p.id,
          "data-g": g,
          class: `piece ${isLit ? "lit" : "todo"}${isSelected ? " is-selected" : ""}`,
          "aria-expanded": isSelected ? "true" : "false",
          "aria-controls": "piece-panel",
          "aria-label": p.h + (p.ok ? ", proved" : ", not proved yet")
        });

        a.append(
          svgEl("path", { d }),
          svgEl("text", {
            class: "t",
            x: cx,
            y: cy - fs * 0.9,
            "text-anchor": "middle",
            "font-size": fs
          }, p.t),
          svgEl("text", {
            class: "s",
            x: cx,
            y: cy + fs * 0.35,
            "text-anchor": "middle",
            "font-size": fs - 1
          }, p.s),
          svgEl("text", {
            class: "st",
            x: cx,
            y: cy + fs * 1.7,
            "text-anchor": "middle",
            "font-size": fs - 2
          }, p.ok ? "proved" : "not yet")
        );

        layouts.push({ a, cx, cy });
        return a;
      });

      svg.replaceChildren(...nodes, ringPath, focusPath);

      const room = cols === 2 ? cw - 20 : cw - 28;
      const subRoom = cols === 2 ? cw - 30 : cw - 28;
      for (const { a, cx, cy } of layouts) {
        const subEl = a.querySelector("text.s");
        if (subEl && subEl.getComputedTextLength() > subRoom) {
          const pair = splitTwoLines(subEl.textContent || "");
          if (pair) {
            const titleEl = a.querySelector("text.t");
            const statusEl = a.querySelector("text.st");
            if (titleEl) titleEl.setAttribute("y", cy - fs * 1.35);
            subEl.textContent = "";
            subEl.removeAttribute("y");
            subEl.append(
              svgEl("tspan", { x: cx, y: cy - fs * 0.2 }, pair[0]),
              svgEl("tspan", { x: cx, y: cy + fs * 0.9 }, pair[1])
            );
            if (statusEl) statusEl.setAttribute("y", cy + fs * 2.05);
          }
        }
      }

      for (const t of svg.querySelectorAll("text")) {
        const spans = t.querySelectorAll("tspan");
        const w = spans.length
          ? Math.max(...Array.from(spans, s => s.getComputedTextLength()))
          : t.getComputedTextLength();
        const limit = t.classList.contains("s") ? subRoom : room;
        if (w > limit) {
          t.setAttribute("font-size", (parseFloat(t.getAttribute("font-size")) * limit / w).toFixed(1));
        }
      }

      syncSelectionUI();

      if (activeId) {
        const restored = svg.querySelector(`.piece[data-id="${activeId}"]`);
        if (restored) {
          restored.focus({ preventScroll: true });
          syncFocusRing(activeVisible ? activeId : null);
        }
      } else {
        syncFocusRing(null);
      }
    };

    svg.addEventListener("click", e => {
      const pieceEl = e.target.closest(".piece");
      if (!pieceEl || !svg.contains(pieceEl)) return;
      e.preventDefault();
      togglePiece(pieceEl.dataset.id);
    });

    svg.addEventListener("keydown", e => {
      const pieceEl = e.target.closest(".piece");
      if (!pieceEl || !svg.contains(pieceEl)) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        togglePiece(pieceEl.dataset.id);
      } else if (e.key === "Escape" && selectedId) {
        e.preventDefault();
        closePiece({ returnFocus: true });
      }
    });

    svg.addEventListener("focusin", e => {
      const pieceEl = e.target.closest(".piece");
      if (pieceEl && svg.contains(pieceEl) && !usingPointer) {
        syncFocusRing(pieceEl.dataset.id);
      } else {
        syncFocusRing(null);
      }
    });

    svg.addEventListener("focusout", () => {
      syncFocusRing(null);
    });

    panel.addEventListener("keydown", e => {
      if (e.key === "Escape" && selectedId) {
        e.preventDefault();
        closePiece({ returnFocus: true });
      }
    });

    panel.addEventListener("animationend", e => {
      if (e.target === panel) {
        panel.classList.remove("is-opening");
      }
    });

    if (panelClose) {
      panelClose.addEventListener("click", () => {
        closePiece({ returnFocus: true });
      });
    }

    const initialId = idFromHash();
    if (initialId) {
      lightAllNow();
    }

    draw(true);
    if (document.fonts) {
      document.fonts.ready.then(() => draw(true));
    }
    const ro = new ResizeObserver(() => draw(false));
    ro.observe(board);

    if (initialId) {
      openPiece(initialId, { focusTitle: true, updateHash: false, scrollMode: "board-instant" });
      requestAnimationFrame(() => {
        if (selectedId === initialId) {
          scrollBoardIntoView("auto");
        }
      });
    } else if (!reduce) {
      const step = () => {
        lightTimer = null;
        if (lit >= provedCount) return;
        lit += 1;
        const el = svg.querySelector(`.piece[data-g="${lit}"]`);
        if (el) {
          el.classList.remove("todo");
          el.classList.add("lit");
        }
        if (lit < provedCount) {
          lightTimer = setTimeout(step, 650);
        }
      };
      lightTimer = setTimeout(step, 500);
    }

    window.addEventListener("hashchange", () => {
      const id = idFromHash();
      if (id) {
        if (id !== selectedId) {
          openPiece(id, { focusTitle: true, updateHash: false, scrollMode: "board" });
        } else {
          scrollBoardIntoView(reduce ? "auto" : "smooth");
        }
      } else if (selectedId) {
        closePiece({ returnFocus: false, updateHash: false });
      }
    });
  }

  // A Copy button shows the button's done state (B-1) for 1.6 s; its live region says what happened.
  for (const b of document.querySelectorAll(".copy")) {
    let done = 0;
    b.addEventListener("click", async () => {
      const id = b.dataset.c;
      const msg = document.getElementById("m-" + id);
      const target = document.getElementById(id);
      if (!target || !msg) return;
      clearTimeout(done);
      try {
        await navigator.clipboard.writeText(target.textContent);
        b.classList.add("is-done");
        msg.textContent = "Copied";
        done = setTimeout(() => { b.classList.remove("is-done"); msg.textContent = ""; }, 1600);
      } catch (e) {
        b.classList.remove("is-done");
        msg.textContent = "Copy did not work here; select the text instead";
      }
    });
  }
})();
