// The test tool's page: requests out as QR codes, the phone's setup code and animated answer in,
// through the camera (frames read by the wasm's QR reader) or pasted text. Everything stays in
// this page.
import init, { Answer, checkCode, makeRequest, qrModules, readAdminKey, scan, verifierF } from "./pkg/tool.js";

await init();

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const F = verifierF().toLowerCase();

/** An address with its first and last 8 characters set apart, as the phone shows it. */
const addr = (a) => {
  const h = a.slice(2);
  return `0x<b>${h.slice(0, 8)}</b> <span class="mid">${h.slice(8, 32)}</span> <b>${h.slice(32)}</b>`;
};
const short = (k) => `${k.slice(0, 10)}…${k.slice(-8)}`;
const verifierName = (v) => (v.toLowerCase() === F ? "LeanSphincsFVerifier (leanSphincs-f)" : esc(v));

/** Rows of [label, html, class]: the html is built here from hex, numbers and fixed words only. */
function show(dl, rows) {
  dl.innerHTML = "";
  for (const [label, html, cls] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.innerHTML = html;
    if (cls) dd.className = cls;
    dl.append(dt, dd);
  }
  dl.hidden = false;
}

// --- 1. the admin key ---

let adminKey = null;

function takeKey(text) {
  try {
    const k = JSON.parse(readAdminKey(text));
    adminKey = k;
    show($("key-out"), [
      ["Admin key", esc(k.key)],
      ["Verifier", verifierName(k.verifier)],
      ["Owner", addr(k.owner)],
      ["Owner check", k.ownerMatches ? "the address this key gives" : "NOT the address this key gives", k.ownerMatches ? "good" : "bad"],
    ]);
    $("owner").value = k.owner;
    return true;
  } catch (e) {
    if (!text.trim().toUpperCase().startsWith("UR:WINTERLOCK-ADMIN-KEY/")) return false;
    show($("key-out"), [["Not read", esc(e.message), "bad"]]);
    return false;
  }
}

// --- 2. a request ---

let lastRequest = null;

$("verifier").value = F;

function kindFields() {
  const kind = $("kind").value;
  for (const el of document.querySelectorAll("[data-for]")) el.hidden = !el.dataset.for.split(" ").includes(kind);
}
$("kind").onchange = kindFields;
kindFields();

$("random").onclick = () => {
  const b = crypto.getRandomValues(new Uint8Array(32));
  $("keyhex").value = "0x" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
};

function requestError(message) {
  $("request-error").textContent = message;
  $("request-error").hidden = false;
  $("request-out").hidden = true;
}

$("make").onclick = () => {
  let kind = $("kind").value;
  let verifier = $("verifier").value;
  let key = $("keyhex").value;
  let reset = $("reset").checked;
  if (kind === "reset") {
    if (!adminKey) return requestError("Read the phone's admin key first (step 1): this request names it.");
    [kind, verifier, key, reset] = ["update", adminKey.verifier, adminKey.key, true];
  }
  const owner = $("owner").value.trim();
  const slot = Number($("slot").value);
  try {
    const text = makeRequest(owner, $("number").value, kind, slot, verifier, key, reset);
    draw($("request-qr"), text);
    $("request-text").textContent = text;
    const code = $("request-code");
    code.hidden = kind !== "set";
    if (kind === "set") code.textContent = `Check code: ${checkCode(owner, slot, key)}`;
    $("request-out").hidden = false;
    $("request-error").hidden = true;
    lastRequest = { owner: owner.toLowerCase(), number: $("number").value.trim(), kind, slot, key: key.toLowerCase(), reset };
  } catch (e) {
    requestError(e.message);
  }
};

function draw(canvas, text) {
  const m = qrModules(text);
  const w = m[0];
  const quiet = 4;
  const scale = 8;
  canvas.width = canvas.height = (w + 2 * quiet) * scale;
  const g = canvas.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = "#000";
  for (let y = 0; y < w; y++)
    for (let x = 0; x < w; x++) if (m[1 + y * w + x]) g.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
}

// --- 3. the answer ---

let answer = new Answer();

function progress(p) {
  $("progress").hidden = false;
  const of = p.of || 1;
  $("progress").querySelector("i").style.width = `${Math.round((100 * p.have) / of)}%`;
  $("progress").querySelector("span").textContent = p.done ? `all ${p.of} parts, from ${p.codes} codes` : `${p.have} of ${p.of} parts`;
}

function takePart(text) {
  try {
    const p = JSON.parse(answer.take(text));
    progress(p);
    if (p.done) {
      showAnswer(JSON.parse(answer.result()));
      return true;
    }
  } catch (e) {
    cameraNote(e.message);
  }
  return false;
}

function matches(a) {
  const r = lastRequest;
  if (!r) return null;
  const op = a.op;
  if (r.owner !== a.owner.toLowerCase() || r.number !== a.number) return false;
  switch (r.kind) {
    case "set": return op.kind === "set" && op.slot === r.slot && op.key === r.key;
    case "empty": return op.kind === "empty" && op.slot === r.slot;
    case "update": return op.kind === "update" && op.key === r.key && op.reset === r.reset;
    case "new-words": return op.kind === "update" && op.reset === r.reset;
  }
  return false;
}

function showAnswer(a) {
  const op = a.op;
  const what = {
    set: () => `slot ${op.slot} gets ${short(op.key)}`,
    empty: () => `slot ${op.slot} becomes empty`,
    update: () => `the admin key becomes ${short(op.key)}${op.reset ? ", every slot emptied" : ", the devices stay"}`,
  }[op.kind]();
  const sig = a.signature;
  const nk = a.newKeySignature;
  const rows = [
    ["Operation", esc(what)],
    ["Owner", addr(a.owner)],
    ["Number", esc(a.number)],
    ["Signed by", `${short(a.signer.key)} ${a.signer.isFirstAdminKey ? "(the owner's first admin key)" : "(not the owner's first admin key)"}`],
    ["Signature", sig.valid ? `valid (${sig.bytes} bytes)` : "INVALID", sig.valid ? "good" : "bad"],
  ];
  if (nk === "missing") rows.push(["New key's signature", "missing: the new key must sign where it lives", "bad"]);
  else if (nk) rows.push(["New key's signature", nk.valid ? `valid (${nk.bytes} bytes)` : "INVALID", nk.valid ? "good" : "bad"]);
  const m = matches(a);
  if (m !== null) rows.push(["Request above", m ? "this answers it" : "NOT the request shown above", m ? "good" : "bad"]);
  rows.push(["Digest", esc(a.digest)], ["Answer", `${a.bytes} bytes`]);
  show($("answer-out"), rows);
}

// --- camera and pasting ---

let stream = null;
let timer = null;

function cameraNote(text) {
  $("camera").querySelector("p").textContent = text;
}

async function startCamera(onText) {
  stopCamera();
  $("camera").hidden = false;
  cameraNote("Starting the camera…");
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 } }, audio: false });
  } catch (e) {
    cameraNote(`No camera: ${e.message}. Paste the text instead.`);
    return;
  }
  const video = $("camera").querySelector("video");
  video.srcObject = stream;
  await video.play();
  cameraNote("Looking for a QR code…");
  const c = document.createElement("canvas");
  const g = c.getContext("2d", { willReadFrequently: true });
  const tick = () => {
    if (!stream) return;
    const [vw, vh] = [video.videoWidth, video.videoHeight];
    if (vw) {
      const s = Math.min(1, 800 / Math.max(vw, vh));
      c.width = Math.round(vw * s);
      c.height = Math.round(vh * s);
      g.drawImage(video, 0, 0, c.width, c.height);
      const rgba = g.getImageData(0, 0, c.width, c.height).data;
      const grey = new Uint8Array(c.width * c.height);
      for (let i = 0, j = 0; j < grey.length; i += 4, j++) grey[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
      for (const text of scan(grey, c.width, c.height)) {
        if (onText(text)) return stopCamera();
      }
    }
    timer = setTimeout(tick, 50);
  };
  tick();
}

function stopCamera() {
  clearTimeout(timer);
  if (stream) for (const t of stream.getTracks()) t.stop();
  stream = null;
  $("camera").hidden = true;
}
$("camera-stop").onclick = stopCamera;

const readers = {
  key: (text) => takeKey(text),
  answer: (text) => takePart(text),
};

for (const b of document.querySelectorAll("[data-scan]")) {
  b.onclick = () => {
    if (b.dataset.scan === "answer") {
      answer = new Answer();
      $("answer-out").hidden = true;
    }
    startCamera(readers[b.dataset.scan]);
  };
}

for (const b of document.querySelectorAll("[data-paste]")) {
  const area = $(`${b.dataset.paste}-text`);
  b.onclick = () => {
    area.hidden = !area.hidden;
    if (!area.hidden) area.focus();
  };
  area.oninput = () => {
    if (b.dataset.paste === "answer") answer = new Answer();
    for (const line of area.value.split(/\s+/)) if (line && readers[b.dataset.paste](line)) break;
  };
}
