// The board's firmware page. It reads release.json, fetches the image for the chosen buttons, checks
// its SHA-256, and writes it at 0x0 with esptool-js (Espressif's flasher, served from this folder)
// over Web Serial. The image ends below the signer partition at 0x110000, so the board's words, PIN
// and records stay. After writing, esptool-js compares the flash's MD5 with the image's.
import { ESPLoader, Transport } from "./esptool.js";

const SIGNER_START = 0x110000;
const BAUD = 460800;
const $ = id => document.getElementById(id);
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

// MD5 (RFC 1321): esptool-js asks for the image's, and compares it with what the board reads back.
export function md5(data) {
  const K = [], R = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
  const len = data.length, padded = new Uint8Array(((len + 72) >>> 6) << 6);
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, (len * 8) >>> 0, true);
  view.setUint32(padded.length - 4, Math.floor(len / 0x20000000), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const M = new Uint32Array(16);
  for (let off = 0; off < padded.length; off += 64) {
    for (let j = 0; j < 16; j++) M[j] = view.getUint32(off + 4 * j, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const r = R[(i >> 4) * 4 + (i & 3)];
      const t = (a + f + K[i] + M[g]) | 0;
      a = d; d = c; c = b;
      b = (b + ((t << r) | (t >>> (32 - r)))) | 0;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  const out = new Uint8Array(16), ov = new DataView(out.buffer);
  [a0, b0, c0, d0].forEach((v, i) => ov.setUint32(4 * i, v >>> 0, true));
  return hex(out);
}

let ui;

// The flasher's words; done ("ok") and failed ("bad") show as a state mark, its glyph and the words.
function say(text, kind = "") {
  const mark = { ok: ["protected", "state-yes"], bad: ["danger", "state-no"] }[kind];
  ui.state.className = mark ? "state state-mark state-mark--" + mark[0] : "state";
  ui.glyph.toggleAttribute("hidden", !mark);
  if (mark) ui.glyph.querySelector("use").setAttribute("href", "../design/icons.svg#" + mark[1]);
  ui.stateText.textContent = text;
}

// Progress as the signer bands: ten bands, each one tenth of the bytes, signed once its tenth is
// written, and the share in words, a whole percent rounded down.
export function progress(written, total) {
  const part = (n) => (total > 0 ? Math.max(0, Math.min(n, Math.floor((written * n) / total))) : 0);
  const percent = part(100);
  return { bands: part(10), percent, text: `${percent}\u00a0% written` };
}

function showProgress(written, total) {
  const p = progress(written, total);
  ui.bands.forEach((band, i) => band.setAttribute("data-state", i < p.bands ? "signed" : "pending"));
  ui.bar.setAttribute("aria-valuenow", String(p.percent));
  ui.bar.setAttribute("aria-valuetext", p.text);
  ui.barText.textContent = p.text;
}

function logLine(text) {
  ui.log.textContent += text + "\n";
  ui.log.scrollTop = ui.log.scrollHeight;
}

const terminal = {
  clean() { ui.log.textContent = ""; },
  writeLine(data) { logLine(String(data)); },
  write(data) { ui.log.textContent += String(data); }
};

function chosen(release) {
  const buttons = document.querySelector('input[name="buttons"]:checked').value;
  return release.images.find(i => i.buttons === buttons);
}

async function fetchImage(image) {
  const res = await fetch(image.file, { cache: "no-cache" });
  if (!res.ok) throw new Error(`the image ${image.file} didn't load (${res.status})`);
  const data = new Uint8Array(await res.arrayBuffer());
  const sha = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
  if (data.length !== image.size || sha !== image.sha256) {
    throw new Error(`the image ${image.file} isn't the one this page names: its SHA-256 is ${sha}. Nothing was written.`);
  }
  if (data.length > SIGNER_START) throw new Error("the image would reach the board's storage. Nothing was written.");
  return data;
}

// The port couldn't be opened: another program holds it. Chrome says "Failed to execute 'open' on
// 'SerialPort': Failed to open serial port." (or "The port is already open."). esptool-js opens the
// port inside main(), so this shows at the connect stage, not when the port is chosen (#31).
export function portInUse(e) {
  const msg = (e && e.message) || String(e);
  return /Failed to execute 'open'|Failed to open serial port|port is already open/i.test(msg);
}

// What the browser or the loader said, in words for this page
export function explain(e, stage) {
  const msg = (e && e.message) || String(e);
  if (e && e.name === "NotFoundError") return "No port was chosen. Nothing was written.";
  if ((stage === "open" || stage === "connect") && portInUse(e)) {
    return "The port is in use: close the Winterlock extension's side panel, which keeps the board's port while it's open, and any serial monitor. Then try again. Nothing was written.";
  }
  if (stage === "connect") {
    return "The board didn't answer its loader. Check that the cable carries data and nothing else uses the port. If it still doesn't answer: hold BOOT, press and release EN (or RST), release BOOT, and try again. Nothing was written.";
  }
  if (stage === "write") {
    return `Writing stopped: ${msg}. The board's storage wasn't touched, but the board may not start until the firmware is written again: try again.`;
  }
  return msg.charAt(0).toUpperCase() + msg.slice(1);
}

async function write(release) {
  const image = chosen(release);
  let transport = null, stage = "image";
  ui.go.disabled = true;
  ui.bar.hidden = true;
  ui.barBands.classList.remove("bands--failed");
  showProgress(0, 1);
  terminal.clean();
  try {
    say("Checking the image…");
    const data = await fetchImage(image);
    logLine(`${image.file}: ${data.length} bytes, SHA-256 ${image.sha256} (as release.json names it)`);

    stage = "open";
    say("Choose the board's port in the browser's list.");
    const port = await navigator.serial.requestPort();
    transport = new Transport(port, false);
    const loader = new ESPLoader({ transport, baudrate: BAUD, terminal, debugLogging: false });

    stage = "connect";
    say("Connecting: the board restarts into its loader…");
    await loader.main("default_reset");
    stage = "check";
    if (loader.chip.CHIP_NAME !== "ESP32") {
      throw new Error(`this is an ${loader.chip.CHIP_NAME}, and the firmware is for the ESP32. Nothing was written.`);
    }
    const size = await loader.detectFlashSize();
    const mb = size ? parseInt(size, 10) : 0;
    if (!size || !/^\d+MB$/.test(size) || mb < 4) {
      throw new Error(`its flash is ${size || "of unknown size"}, and the firmware needs 4 MB. Nothing was written.`);
    }

    stage = "write";
    say(`Writing ${release.version} for ${image.buttons === "touch" ? "touch modules" : "push buttons"}…`);
    ui.bar.hidden = false;
    await loader.writeFlash({
      fileArray: [{ data, address: 0x0 }],
      flashMode: "keep", flashFreq: "keep", flashSize: "keep",
      eraseAll: false,
      compress: true,
      reportProgress: (_, written, total) => {
        showProgress(written, total);
        if (written >= total) say("Checking what was written…");
      },
      calculateMD5Hash: md5
    });
    stage = "reset";
    await loader.after("hard_reset");
    await transport.disconnect();
    transport = null;
    say(`Written and checked: the board restarts with ${release.version}. What it stores is as it was.`, "ok");
  } catch (e) {
    say(explain(e, stage), "bad");
    ui.barBands.classList.add("bands--failed");
    logLine(`stopped (${stage}): ${(e && e.message) || e}`);
  } finally {
    if (transport) { try { await transport.disconnect(); } catch (_) { /* already closed */ } }
    ui.go.disabled = false;
  }
}

function showFacts(release) {
  const el = (tag, text, attrs = {}) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const rows = [
    ["Version", release.version],
    ["Released", new Date(release.date + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })],
    ["Source", el("a", release.commit.slice(0, 12), { href: `https://github.com/winterlock-eth/winterlock/tree/${release.commit}` })],
    ["On GitHub", el("a", `Release ${release.tag}`, { href: release.release })]
  ];
  for (const image of release.images) {
    const what = image.buttons === "touch" ? "Touch modules" : "Push buttons";
    const v = el("span");
    v.append(el("a", image.file, { href: image.file, download: "" }), ` ${image.size.toLocaleString("en")} bytes`, el("br"), el("code", image.sha256));
    rows.push([`${what}, SHA-256`, v]);
  }
  ui.facts.replaceChildren(...rows.map(([k, v]) => {
    const row = el("div", undefined, { class: "kv__row" }), d = el("dd");
    d.append(v);
    row.append(el("dt", k), d);
    return row;
  }));
  ui.facts.hidden = false;
}

async function start() {
  ui = {
    go: $("go"), state: $("state"), glyph: $("state-glyph"), stateText: $("state-text"), bar: $("bar"), log: $("log"), facts: $("facts"),
    barBands: $("bar-bands"), bands: Array.from(document.querySelectorAll("#bar-bands .band")), barText: $("bar-text"),
    noserial: $("noserial"), loadfail: $("loadfail")
  };
  // A Copy button shows the button's done state (B-1) for 1.6 s; its live region says what happened.
  for (const b of document.querySelectorAll(".copy")) {
    let done = 0;
    b.addEventListener("click", async () => {
      const id = b.dataset.c, msg = $("m-" + id);
      clearTimeout(done);
      try {
        await navigator.clipboard.writeText($(id).textContent);
        b.classList.add("is-done");
        msg.textContent = "Copied";
        done = setTimeout(() => { b.classList.remove("is-done"); msg.textContent = ""; }, 1600);
      } catch (e) {
        b.classList.remove("is-done");
        msg.textContent = "Copy did not work here; select the text instead";
      }
    });
  }
  let release;
  try {
    const res = await fetch("release.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(String(res.status));
    release = await res.json();
  } catch (e) {
    ui.loadfail.hidden = false;
    return;
  }
  showFacts(release);
  if (!("serial" in navigator)) {
    ui.noserial.hidden = false;
    return;
  }
  ui.go.disabled = false;
  ui.go.addEventListener("click", () => write(release));
}

if (typeof document !== "undefined") start();
