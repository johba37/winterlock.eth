// B-V-23: signature sizes drawn to one scale. Each bar's length is its signature's size in bytes,
// against the 5,000-byte limit of Safe's Transaction Service (SIGNATURE_LENGTH in
// safe_transaction_service/utils/constants.py): the service's limit, not one of Safe's contracts.
// Winterlock's own signatures are amber; the others are outlined. The hex inside a bar is texture,
// not real bytes. A still drawing: nothing moves, so there is nothing to pause. A picture: the text
// beside it says the same, and kit.js marks it aria-hidden. It sets its own height.
// A plain script: load design/visuals/kit.js first. Mount: <div class="visual" data-v="B-V-23"></div>.
(function () {
  "use strict";
  const WLV = window.WLV;

  const LIMIT = 5000;
  const ROWS = [
    { label: "ECDSA", bytes: 65, ours: false },
    { label: "Winterlock transaction", bytes: 1832, ours: true },
    { label: "Winterlock admin and device keys", bytes: 4660, ours: true },
    { label: "Ethereum Foundation’s leanSPHINCS", bytes: 5646, ours: false }
  ];
  const MAX = Math.max(LIMIT, ...ROWS.map((row) => row.bytes));
  const bytes = (n) => n.toLocaleString("en-US") + " B";

  const HEX = "0123456789abcdef";

  WLV.register("B-V-23", (el) => {
    const { resize } = WLV.canvas(el);
    const r = WLV.rng(2323);
    const texture = Array.from({ length: 3 }, () => Array.from({ length: 240 }, () => HEX[Math.floor(r() * 16)]).join(""));

    const css = (name) => WLV.css(name, el);
    const rootPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const len = (name) => {
      const v = css(name);
      return /rem$/.test(v) ? parseFloat(v) * rootPx() : parseFloat(v);
    };

    const text = (ctx, s, x, y, maxW, size, weight, family, colour, align) => {
      ctx.font = weight + " " + size + "px " + family;
      const m = ctx.measureText(s).width;
      if (m > maxW) ctx.font = weight + " " + Math.max(9, (size * maxW) / m) + "px " + family;
      ctx.fillStyle = colour;
      ctx.textAlign = align || "left";
      ctx.fillText(s, x, y);
    };

    const draw = () => {
      const w0 = el.clientWidth;
      if (!w0) return;
      const k = {
        sans: css("--font-sans"), mono: css("--font-mono"), label: len("--text-label"), small: len("--text-small"),
        s1: len("--space-1"), s2: len("--space-2"), s4: len("--space-4"), s7: len("--space-7"),
        rule: len("--rule-w"), strong: len("--rule-w-strong"), semibold: css("--weight-semibold"),
        cText: css("--text-main"), cMuted: css("--text-muted"), cSurface: css("--surface"),
        amber: css("--state-amber"), amberInk: css("--state-amber-ink")
      };
      const line = Math.round(k.label * 1.45);
      const barH = k.s7;
      const rowH = line + k.s1 + barH + k.s4;
      const height = Math.ceil(line + k.s2 + ROWS.length * rowH);
      if (Math.abs(el.getBoundingClientRect().height - height) > 1) el.style.height = height + "px";

      const { w, h, ctx } = resize();
      ctx.clearRect(0, 0, w, h);
      ctx.textBaseline = "top";
      const x = (b) => (b / MAX) * w;
      const limitX = Math.round(x(LIMIT));

      text(ctx, "Safe Transaction Service limit: " + bytes(LIMIT), limitX - k.s2, 0, limitX - k.s2, k.small, k.semibold, k.sans, k.cText, "right");

      const top = line + k.s2;
      ROWS.forEach((row, i) => {
        const y = top + i * rowH;
        const value = bytes(row.bytes);
        ctx.font = "500 " + k.label + "px " + k.mono;
        const vw = ctx.measureText(value).width;
        text(ctx, row.label, 0, y, w - vw - k.s4, k.label, row.ours ? k.semibold : 400, k.sans, k.cText);
        text(ctx, value, w, y, vw, k.label, 500, k.mono, k.cText, "right");

        // The bar, to scale, at least 2 px so the smallest still shows.
        const by = y + line + k.s1;
        const bw = Math.max(2, x(row.bytes));
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, by, bw, barH);
        ctx.clip();
        ctx.fillStyle = row.ours ? k.amber : k.cSurface;
        ctx.fillRect(0, by, bw, barH);
        const size = Math.max(8, Math.floor(barH / 2.6));
        ctx.font = "400 " + size + "px " + k.mono;
        ctx.fillStyle = row.ours ? k.amberInk : k.cMuted;
        ctx.globalAlpha = 0.4;
        ctx.textAlign = "left";
        for (let j = 0; j * size * 1.15 < barH; j++) ctx.fillText(texture[(i + j) % texture.length], k.s1, by + k.s1 / 2 + j * size * 1.15);
        ctx.globalAlpha = 1;
        ctx.restore();
        if (!row.ours) {
          ctx.strokeStyle = k.cMuted;
          ctx.lineWidth = k.rule;
          ctx.strokeRect(k.rule / 2, by + k.rule / 2, Math.max(k.rule, bw - k.rule), barH - k.rule);
        }
      });

      // The limit: a line through every bar, broken where the labels are.
      ctx.fillStyle = k.cText;
      ctx.fillRect(limitX - k.strong / 2, line, k.strong, k.s2);
      ROWS.forEach((row, i) => {
        const by = top + i * rowH + line + k.s1;
        ctx.fillRect(limitX - k.strong / 2, by - k.s1, k.strong, barH + 2 * k.s1);
      });
    };

    new ResizeObserver(() => draw()).observe(el);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(draw);
  });
})();
