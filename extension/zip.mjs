// For build-site.sh: checks the extension's zip that release.json names where the page links to it,
// on its GitHub release (eth.limo serves no .zip, so the site doesn't carry it): its size and
// SHA-256, that its manifest names release.json's version and commit, and that it names the
// relayer. It also checks that the page links to that file and names the same SHA-256, commit,
// tag, ID and relayer, so the page and release.json can't drift apart. Until the release has the
// zip, the site doesn't build.
// usage: node extension/zip.mjs <release.json> <page> [--render] (render only on the output copy)
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [releasePath, pagePath] = process.argv.slice(2);
const release = JSON.parse(readFileSync(releasePath, "utf8"));
const fail = (why) => {
  console.error(`extension: ${why}`);
  process.exit(1);
};

const source = release.download + release.file;
const res = await fetch(source);
if (!res.ok) {
  fail(`${source} answered ${res.status}: the release ${release.tag} needs ${release.file} (and SHA256SUMS) as assets.\n` +
    `Build it: git checkout ${release.tag}; cd app; RELAYER_URL=${release.relayer ?? ""} npm run extension:zip`);
}
const data = Buffer.from(await res.arrayBuffer());
const sha = createHash("sha256").update(data).digest("hex");
if (data.length !== release.size || sha !== release.sha256) {
  fail(`${release.file} from ${source}: ${data.length} bytes, SHA-256 ${sha}; release.json names ${release.size} bytes, ${release.sha256}`);
}

// the zip's files, stored without compression (app/scripts/pack-extension.mjs)
const files = new Map();
for (let at = 0; data.readUInt32LE(at) === 0x04034b50; ) {
  const method = data.readUInt16LE(at + 8);
  const size = data.readUInt32LE(at + 18);
  const nameLength = data.readUInt16LE(at + 26);
  const extra = data.readUInt16LE(at + 28);
  const name = data.subarray(at + 30, at + 30 + nameLength).toString("utf8");
  const start = at + 30 + nameLength + extra;
  if (method !== 0) fail(`${name} in the zip is compressed; pack-extension.mjs stores every file`);
  files.set(name, data.subarray(start, start + size));
  at = start + size;
}
const top = `winterlock-extension-${release.version}/`;
const manifest = files.get(`${top}manifest.json`);
if (!manifest) fail(`the zip has no ${top}manifest.json`);
const { version, version_name } = JSON.parse(manifest.toString("utf8"));
if (version !== release.version || version_name !== `${release.version} (${release.commit.slice(0, 12)})`) {
  fail(`the zip's manifest says ${version}, "${version_name}"; release.json names ${release.version} at ${release.commit}`);
}
if (release.relayer && ![...files.values()].some((f) => f.includes(release.relayer))) {
  fail(`the zip doesn't name the relayer release.json names, ${release.relayer}`);
}

const networks = JSON.parse(files.get(`${top}networks.json`)?.toString("utf8") ?? "{}");
if (![networks.mainnets, networks.ids].every((ids) => Array.isArray(ids) && ids.includes(1))) {
  fail("The launch page requires an Ethereum mainnet build. Use --launch-preview for local review.");
}

let page = readFileSync(pagePath, "utf8");
const render = process.argv[4] === "--render";
if (render) {
  // Only release metadata, never arbitrary markup, belongs in these fields.
  const esc = (s) => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const row = (label, value) => `<div class="kv__row"><dt>${label}</dt><dd>${value}</dd></div>`;
  const details = [
    row("File", `<code>${esc(release.file)}</code>, ${release.size.toLocaleString("en-US")} bytes`),
    row("SHA-256", `<code>${esc(release.sha256)}</code>`),
    row("Built from", `<a href="https://github.com/winterlock-eth/winterlock/commit/${esc(release.commit)}"><code>${esc(release.commit.slice(0, 12))}</code></a>, tag <a href="${esc(release.release)}">${esc(release.tag)}</a>`),
    row("Extension ID", `<code>${esc(release.id)}</code>`),
    ...(release.relayer ? [row("Relayer", `<code>${esc(release.relayer)}</code>`)] : []),
  ];
  page = page.replace(/<button [^>]*data-release-download>.*?<\/button>/,
    () => `<a class="btn btn--primary" href="${esc(source)}" rel="noopener noreferrer">Download Winterlock ${esc(release.version)}</a>`)
    .replace("<!-- release-details -->", () => `<dl class="kv">${details.join("")}</dl>`)
    .replaceAll("winterlock-extension-*.zip", () => esc(release.file));
}
const named = [source, release.file, release.sha256, release.commit, release.commit.slice(0, 12), release.tag, release.id,
  release.size.toLocaleString("en-US"), ...(release.relayer ? [release.relayer] : [])];
const missing = named.filter((s) => !page.includes(s));
if (missing.length) fail(`${pagePath} doesn't name ${missing.join(", ")} from release.json`);

if (render) writeFileSync(pagePath, page);
console.log(`extension: ${release.file} checked (${source})`);
