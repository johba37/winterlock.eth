// B-V-20: what a signature reveals. An ordinary account beside a Winterlock owner, one transaction
// at a time. The account's first signature puts its public key on the chain, where it stays,
// smeared, for every later transaction signs with the same key. The owner signs each transaction
// with a fresh one-time key from a tree certified in advance, then retires it; the keys still to
// come are never shown. The address, the root and the key are samples.
// A picture: the text beside it says the same, and kit.js marks it aria-hidden. It pauses off
// screen and, with reduced motion, shows the frame after three transactions. It sets its own
// height: side by side when wide, one above the other when narrow.
// A plain script: load design/visuals/kit.js first. Mount: <div class="visual" data-v="B-V-20"></div>.
(function () {
  "use strict";
  const WLV = window.WLV;

  const FIRST = 2.4; // seconds before the first transaction
  const STEP = 2.4; // seconds a transaction
  const LIT = 0.6; // the share of a step the signing key stays lit
  const STILL_TX = 3; // the still frame: after three transactions
  const NONCES = 512; // a tree of height 10: 1,024 one-time keys, two per nonce
  const PAIRS = 8; // nonces in a row of keys
  const KEY_ROWS = 4;
  const HEX_ROWS = 4; // a public key, uncompressed: four rows of 32 hex characters
  const HEX_ROW = 32;
  const CELLS = HEX_ROW + HEX_ROW / 4 - 1; // characters a row, with a space every four

  const HEX = "0123456789abcdef";
  const sample = (r, n) => Array.from({ length: n }, () => HEX[Math.floor(r() * 16)]).join("");
  const grouped = (s) => s.replace(/(.{4})(?=.)/g, "$1 ");

  WLV.register("B-V-20", (el) => {
    const { resize } = WLV.canvas(el);
    const r = WLV.rng(2020);
    const keyRows = Array.from({ length: HEX_ROWS }, () => grouped(sample(r, HEX_ROW)));
    const hiddenRow = grouped("·".repeat(HEX_ROW));
    const drift = keyRows.map(() => ({ a: 6 + r() * 5, b: 9 + r() * 7, p: r() * 6.283, q: r() * 6.283, dir: r() < 0.5 ? -1 : 1 }));
    const address = "0x7A3F…4E0B";
    const root = "0x" + sample(r, 4) + "…" + sample(r, 4);

    const css = (name) => WLV.css(name, el);
    const rootPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const len = (name) => {
      const v = css(name);
      return /rem$/.test(v) ? parseFloat(v) * rootPx() : parseFloat(v);
    };

    // Sizes and colours, from tokens.css and the stratum the visual sits on.
    const read = () => ({
      display: css("--font-display"), sans: css("--font-sans"), mono: css("--font-mono"),
      h3: len("--text-h3"), small: len("--text-small"), label: len("--text-label"), monoMax: len("--text-mono"),
      s2: len("--space-2"), s3: len("--space-3"), s7: len("--space-7"), s8: len("--space-8"),
      rule: len("--rule-w"), semibold: css("--weight-semibold"), bold: css("--weight-bold"),
      cText: css("--text-main"), cMuted: css("--text-muted"), cHead: css("--heading-color"), cRule: css("--rule"),
      cAmber: css("--text-amber"), cViolet: css("--text-violet"), cDanger: css("--text-danger"), cStreak: css("--state-danger")
    });

    // The layout for a width: side by side from 34rem, and the height that needs.
    const layout = (ctx, w, k) => {
      const wide = w >= 34 * rootPx();
      const gap = wide ? k.s8 : k.s7;
      const pw = wide ? (w - gap) / 2 : w;
      ctx.font = "100px " + k.mono;
      const adv = ctx.measureText("0").width / 100 || 0.6;
      const mono = Math.max(8, Math.min(k.monoMax, pw / (CELLS * adv)));
      const line = (px) => Math.round(px * 1.45);
      const ml = Math.round(mono * 1.5);
      const paneH = line(k.h3) + k.s2 + line(k.small) + ml + k.s3 + line(k.small) + HEX_ROWS * ml + k.s3 + 2 * line(k.label);
      return { wide, gap, pw, mono, adv, ml, line, paneH, height: Math.ceil(wide ? paneH : 2 * paneH + gap) };
    };

    // Text that shrinks to fit its width, down to 9 px.
    const text = (ctx, s, x, y, maxW, size, weight, family, colour) => {
      ctx.font = weight + " " + size + "px " + family;
      const m = ctx.measureText(s).width;
      if (m > maxW) ctx.font = weight + " " + Math.max(9, (size * maxW) / m) + "px " + family;
      ctx.fillStyle = colour;
      ctx.fillText(s, x, y);
    };

    // One pane's top: its heading, a label and the one value the chain holds before any signature.
    const head = (ctx, k, L, x, y, title, label, value) => {
      text(ctx, title, x, y, L.pw, k.h3, k.semibold, k.display, k.cHead);
      y += L.line(k.h3) + k.s2;
      text(ctx, label, x, y, L.pw, k.small, 400, k.sans, k.cMuted);
      y += L.line(k.small);
      text(ctx, value, x, y, L.pw, L.mono, 500, k.mono, k.cText);
      return y + L.ml + k.s3;
    };

    const account = (ctx, k, L, x, y, n, t) => {
      y = head(ctx, k, L, x, y, "Ordinary account", "Its address, a hash of its public key", address);
      text(ctx, "Its public key", x, y, L.pw, k.small, 400, k.sans, k.cMuted);
      y += L.line(k.small);
      const cw = L.mono * L.adv;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, L.pw, HEX_ROWS * L.ml);
      ctx.clip();
      ctx.font = "500 " + L.mono + "px " + k.mono;
      const shown = n > 0 ? Math.min(1, (t - FIRST) / 0.6) : 0;
      keyRows.forEach((row, i) => {
        const ry = y + i * L.ml;
        if (!shown) {
          ctx.globalAlpha = 0.7;
          ctx.fillStyle = k.cMuted;
          ctx.fillText(hiddenRow, x, ry);
          ctx.globalAlpha = 1;
          return;
        }
        // The smear: each row drifts slowly from side to side, trailing echoes and a streak.
        const d = drift[i];
        const off = cw * (Math.sin((6.283 * t) / d.a + d.p) + 0.6 * Math.sin((6.283 * t) / d.b + d.q));
        const reach = 0.55 + 0.3 * (0.5 + 0.5 * Math.sin((6.283 * t) / d.b + d.p));
        ctx.globalAlpha = 0.35 * shown;
        ctx.fillStyle = k.cStreak;
        ctx.fillRect(x + off - cw, ry + L.ml * 0.1, CELLS * cw * reach, L.ml * 0.7);
        ctx.fillStyle = k.cDanger;
        [0.4, 0.22, 0.1].forEach((a, j) => {
          ctx.globalAlpha = a * shown;
          ctx.fillText(row, x + off + d.dir * (j + 1) * 1.2 * cw, ry);
        });
        ctx.globalAlpha = shown;
        ctx.fillText(row, x + off, ry);
        ctx.globalAlpha = 1;
      });
      ctx.restore();
      y += HEX_ROWS * L.ml + k.s3;
      if (!n) {
        text(ctx, "No signature yet: only the address is on the chain", x, y, L.pw, k.label, 400, k.sans, k.cMuted);
        return;
      }
      text(ctx, n + (n === 1 ? " transaction" : " transactions") + ", all signed with this one key", x, y, L.pw, k.label, 400, k.sans, k.cText);
      text(ctx, "Its public key is on the chain", x, y + L.line(k.label), L.pw, k.label, k.semibold, k.sans, k.cDanger);
    };

    const owner = (ctx, k, L, x, y, n, lit) => {
      y = head(ctx, k, L, x, y, "Winterlock signer", "Its key tree’s root, certified in advance", root);
      text(ctx, "One-time keys, two per nonce", x, y, L.pw, k.small, 400, k.sans, k.cMuted);
      y += L.line(k.small);
      const cw = L.mono * L.adv;
      const now = n - 1; // the nonce of the latest transaction; -1 before the first
      const first = Math.max(0, Math.floor(Math.max(now, 0) / PAIRS) - (KEY_ROWS - 2)) * PAIRS;
      for (let i = 0; i < KEY_ROWS * PAIRS; i++) {
        const nonce = first + i;
        if (nonce >= NONCES) break;
        const gx = x + (i % PAIRS) * 3 * cw;
        const gy = y + Math.floor(i / PAIRS) * L.ml;
        const pair = nonce < now || (nonce === now && !lit) ? "xx" : nonce === now ? "#·" : "··";
        for (let j = 0; j < 2; j++) {
          const g = pair[j];
          const signing = g === "#";
          ctx.font = (signing ? k.bold : 500) + " " + L.mono + "px " + k.mono;
          ctx.fillStyle = signing ? k.cAmber : g === "x" ? k.cMuted : k.cViolet;
          ctx.globalAlpha = g === "x" ? 0.6 : 1;
          ctx.fillText(g, gx + j * cw, gy);
        }
        ctx.globalAlpha = 1;
      }
      y += KEY_ROWS * L.ml + k.s3;
      if (!n) text(ctx, "No signature yet: only the root is on the chain", x, y, L.pw, k.label, 400, k.sans, k.cMuted);
      else text(ctx, "Transaction " + n + ": a fresh one-time key signs", x, y, L.pw, k.label, k.semibold, k.sans, k.cAmber);
      text(ctx, "Used keys retire; keys still to come are never revealed", x, y + L.line(k.label), L.pw, k.label, 400, k.sans, k.cMuted);
    };

    let k = read();
    let lastW = 0;
    const draw = (t) => {
      const w0 = el.clientWidth;
      if (!w0) return;
      if (w0 !== lastW) { k = read(); lastW = w0; }
      const probe = resize().ctx;
      const L = layout(probe, w0, k);
      if (Math.abs(el.getBoundingClientRect().height - L.height) > 1) el.style.height = L.height + "px";
      const { w, h, ctx } = resize();
      ctx.clearRect(0, 0, w, h);
      ctx.textBaseline = "top";
      ctx.textAlign = "left";

      const done = t >= FIRST + NONCES * STEP;
      const n = t < FIRST ? 0 : Math.min(NONCES, 1 + Math.floor((t - FIRST) / STEP));
      const lit = n > 0 && !done && ((t - FIRST) % STEP) / STEP < LIT;

      const x2 = L.wide ? L.pw + L.gap : 0;
      const y2 = L.wide ? 0 : L.paneH + L.gap;
      ctx.fillStyle = k.cRule;
      if (L.wide) ctx.fillRect(L.pw + L.gap / 2 - k.rule / 2, 0, k.rule, L.paneH);
      else ctx.fillRect(0, L.paneH + L.gap / 2 - k.rule / 2, w, k.rule);

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, L.pw, L.paneH);
      ctx.clip();
      account(ctx, k, L, 0, 0, n, t);
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.rect(x2, y2, L.pw, L.paneH);
      ctx.clip();
      owner(ctx, k, L, x2, y2, n, lit);
      ctx.restore();
    };

    const loop = WLV.loop(el, draw, { stillT: FIRST + (STILL_TX - 0.5) * STEP });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => loop.redraw());
  });
})();
