// The test tool's page: requests out as QR codes, the phone's setup code and animated answer in,
// through the camera, a video or photo opened here (frames read by the wasm's QR reader, the
// browser decoding the video), or pasted text. Everything stays in this page.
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
    seen.refused++;
    seen.why = e.message;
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

// --- camera, files and pasting ---

let stream = null; // the camera's
let timer = null;
let file = null; // the object URL of the video being read

function cameraNote(text) {
  $("camera").querySelector("p").textContent = text;
}

// Three ways to get a picture's pixels, tried in this order on a read that gets only blank frames
// (one shade): Firefox on Android, for one, gives a 2D canvas the page reads back nothing of the
// video it decodes in hardware. Each takes (source, width, height) and gives RGBA, top row first.
function canvasGrab(readOften) {
  const c = document.createElement("canvas");
  const g = c.getContext("2d", { willReadFrequently: readOften });
  return (source, w, h) => {
    c.width = w;
    c.height = h;
    g.drawImage(source, 0, 0, w, h);
    return g.getImageData(0, 0, w, h).data;
  };
}
function webglGrab() {
  let gl = null;
  let c = null;
  const setUp = () => {
    c = document.createElement("canvas");
    gl = c.getContext("webgl", { premultipliedAlpha: false, antialias: false });
    if (!gl) throw new Error("no WebGL");
    const shader = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };
    const prog = gl.createProgram();
    // drawn upside down, so that readPixels, which starts at the bottom row, gives the top row first
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, "attribute vec2 p; varying vec2 t; void main() { t = vec2((p.x + 1.0) / 2.0, (p.y + 1.0) / 2.0); gl_Position = vec4(p, 0.0, 1.0); }"));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, "precision mediump float; uniform sampler2D s; varying vec2 t; void main() { gl_FragColor = texture2D(s, t); }"));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  };
  return (source, w, h) => {
    if (!gl) setUp();
    c.width = w;
    c.height = h;
    gl.viewport(0, 0, w, h);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const out = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  };
}
const WAYS = ["the 2D canvas", "an accelerated 2D canvas", "WebGL"];
const grabs = [canvasGrab(true), canvasGrab(false), webglGrab()];
// ?grab=1 or 2 starts at a later way: for testing them
const firstWay = Math.min(2, Number(new URLSearchParams(location.search).get("grab")) || 0);

// What the reader has had since it started: frames, blank ones, ones with a QR code, codes that
// didn't fit, and the way it reads frames. A way that gives 8 blank frames in a row before any
// frame with a picture is followed by the next.
let seen = null;
function startSeen() {
  seen = { frames: 0, blank: 0, coded: 0, refused: 0, why: "", way: firstWay, run: 0, pictured: false, failed: "" };
}
function seenText() {
  let t = `${seen.frames} frames read, ${seen.coded} with a QR code`;
  if (seen.blank) t += `, ${seen.blank} blank`;
  if (seen.refused) t += `; ${seen.refused} codes didn't fit (${seen.why})`;
  return `${t}; through ${WAYS[seen.way]}`;
}
function grab(source, w, h) {
  for (;;) {
    try {
      return grabs[seen.way](source, w, h);
    } catch (e) {
      // a way this browser doesn't have: the next one
      seen.failed = `${WAYS[seen.way]}: ${e.message}`;
      if (seen.way === WAYS.length - 1) throw e;
      seen.way++;
    }
  }
}

// One picture (a video's current frame, or an image) through the QR reader: scaled down to at most
// `max` pixels a side, grey, then scanned. True when `onText` says it has what it needs. Every few
// frames, the panel's second picture shows what the reader got.
const shot = document.createElement("canvas");
function scanPicture(source, w, h, max, onText) {
  const s = Math.min(1, max / Math.max(w, h));
  const fw = Math.max(1, Math.round(w * s));
  const fh = Math.max(1, Math.round(h * s));
  const rgba = grab(source, fw, fh);
  const grey = new Uint8Array(fw * fh);
  let lo = 255;
  let hi = 0;
  for (let i = 0, j = 0; j < grey.length; i += 4, j++) {
    const v = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
    grey[j] = v;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  seen.frames++;
  if (hi - lo < 24) {
    seen.blank++;
    if (!seen.pictured && ++seen.run >= 8 && seen.way < WAYS.length - 1) {
      seen.way++;
      seen.run = 0;
    }
  } else {
    seen.pictured = true;
    seen.run = 0;
  }
  if (seen.frames % 3 === 1) {
    shot.width = fw;
    shot.height = fh;
    shot.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, fw * fh * 4), fw, fh), 0, 0);
    const pv = $("seen-frame");
    pv.width = 240;
    pv.height = Math.round((240 * fh) / fw);
    pv.getContext("2d").drawImage(shot, 0, 0, pv.width, pv.height);
  }
  const texts = scan(grey, fw, fh);
  if (texts.length) seen.coded++;
  for (const text of texts) if (onText(text)) return true;
  return false;
}

function panel(stopLabel) {
  $("camera").hidden = false;
  $("camera-stop").textContent = stopLabel;
  return $("camera").querySelector("video");
}

async function startCamera(onText) {
  stopReading();
  startSeen();
  const video = panel("Stop the camera");
  video.hidden = false;
  cameraNote("Starting the camera…");
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 } }, audio: false });
  } catch (e) {
    cameraNote(`No camera: ${e.message}. Open a photo or video, or paste the text instead.`);
    $("camera-stop").textContent = "Close";
    return;
  }
  video.srcObject = stream;
  await video.play();
  cameraNote("Looking for a QR code…");
  const tick = () => {
    if (!stream) return;
    if (video.videoWidth && scanPicture(video, video.videoWidth, video.videoHeight, 800, onText)) return stopReading();
    timer = setTimeout(tick, 50);
  };
  tick();
}

// A photo is read once. A video plays, and each frame shown is scanned, at a larger size than the
// camera's. The phone shows each part for a quarter of a second, several frames of a video, so the
// frames skipped while one is scanned cost nothing; if scanning is slow, the video plays slower, so
// that every part still gets about two scans.
async function readFile(f, onText) {
  stopReading();
  startSeen();
  const video = panel("Stop");
  if (f.type.startsWith("image/")) {
    video.hidden = true;
    try {
      const img = await createImageBitmap(f);
      if (scanPicture(img, img.width, img.height, 1600, onText)) return stopReading();
      cameraNote(seen.blank ? `${f.name} came out blank: this browser can't read it.` : `No code read in ${f.name}.`);
    } catch (e) {
      cameraNote(`This browser can't open ${f.name}: ${e.message}`);
    }
    $("camera-stop").textContent = "Close";
    return;
  }
  const url = URL.createObjectURL(f);
  file = url;
  video.hidden = false;
  video.src = url;
  cameraNote(`Reading ${f.name}…`);
  const ended = () => {
    if (file !== url) return;
    file = null;
    video.pause();
    URL.revokeObjectURL(url);
    cameraNote(
      seen.frames && seen.blank > 0.9 * seen.frames
        ? `This browser gave the page blank frames by every way it has: it plays the video but doesn't let the page read it (${seenText()}${seen.failed ? `; ${seen.failed}` : ""}). Try another browser, or open the video on another computer.`
        : `The video ended before every part was in: ${seenText()}. ` +
            (seen.coded ? "Film the code for longer." : "No QR code was found: film the phone's screen from closer, without glare."),
    );
    $("camera-stop").textContent = "Close";
  };
  let ms = 0; // a scan's time, averaged
  const one = () => {
    if (file !== url) return false;
    const t = performance.now();
    if (scanPicture(video, video.videoWidth, video.videoHeight, 1280, onText)) {
      stopReading();
      return false;
    }
    ms = ms ? 0.8 * ms + 0.2 * (performance.now() - t) : performance.now() - t;
    if (seen.frames % 15 === 0) cameraNote(`Reading ${f.name}: ${seenText()}`);
    const rate = Math.max(0.1, Math.min(1, 100 / ms));
    if (Math.abs(rate - video.playbackRate) > 0.1 * video.playbackRate) video.playbackRate = rate;
    return true;
  };
  const failed = (why) => {
    if (file !== url) return;
    file = null;
    URL.revokeObjectURL(url);
    cameraNote(`This browser can't play ${f.name}: ${why}`);
    $("camera-stop").textContent = "Close";
  };
  video.onended = ended;
  video.onerror = () => failed(video.error?.message || "it can't decode it");
  if ("requestVideoFrameCallback" in video) {
    const onFrame = () => {
      if (one()) video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  } else {
    // without frame callbacks: a frame every 20 ms
    const tick = () => {
      if (one()) timer = setTimeout(tick, 20);
    };
    timer = setTimeout(tick, 20);
  }
  // a stop interrupts this play() (an AbortError): only a format it can't play counts
  video.play().catch((e) => e.name === "NotSupportedError" && failed(e.message));
}

function stopReading() {
  clearTimeout(timer);
  if (stream) for (const t of stream.getTracks()) t.stop();
  stream = null;
  const video = $("camera").querySelector("video");
  if (file) {
    URL.revokeObjectURL(file);
    file = null;
  }
  video.onended = null;
  video.onerror = null;
  video.pause();
  video.removeAttribute("src");
  video.srcObject = null;
  video.load();
  $("camera").hidden = true;
}
$("camera-stop").onclick = stopReading;

const readers = {
  key: (text) => takeKey(text),
  answer: (text) => takePart(text),
};

// A new read of the answer starts from no parts
function fresh(kind) {
  if (kind !== "answer") return;
  answer = new Answer();
  $("answer-out").hidden = true;
  $("progress").hidden = true;
}

for (const b of document.querySelectorAll("[data-scan]")) {
  b.onclick = () => {
    fresh(b.dataset.scan);
    startCamera(readers[b.dataset.scan]);
  };
}

let fileFor = null;
for (const b of document.querySelectorAll("[data-file]")) {
  b.onclick = () => {
    fileFor = b.dataset.file;
    $("file").value = "";
    $("file").click();
  };
}
$("file").onchange = () => {
  const f = $("file").files[0];
  if (!f || !fileFor) return;
  fresh(fileFor);
  readFile(f, readers[fileFor]);
};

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
