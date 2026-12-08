// For build-site.sh: puts the extension's zip that release.json names next to the extension page,
// checked against its size and SHA-256. It takes it from a folder (npm run extension:zip's output,
// app/release-extension/) or, when it isn't there, from the GitHub release. It also checks that
// the zip's manifest names release.json's version and commit, and that the page names the same
// file, SHA-256, commit, tag, ID and relayer, so the page and release.json can't drift apart.
// usage: node extension/zip.mjs <release.json> <zip folder> <page> <out folder>
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [releasePath, from, pagePath, out] = process.argv.slice(2);
const release = JSON.parse(readFileSync(releasePath, "utf8"));
const fail = (why) => {
  console.error(`extension: ${why}`);
  process.exit(1);
};

const local = join(from, release.file);
let data, source;
if (existsSync(local)) {
  data = readFileSync(local);
  source = local;
} else {
  source = release.download + release.file;
  const res = await fetch(source);
  if (!res.ok) {
    fail(`${release.file}: not in ${from}, and ${source} answered ${res.status}.\n` +
      `Build it: git checkout ${release.tag}; cd app; RELAYER_URL=${release.relayer ?? ""} npm run extension:zip; then EXTENSION_ZIP=app/release-extension ./build-site.sh`);
  }
  data = Buffer.from(await res.arrayBuffer());
}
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

const page = readFileSync(pagePath, "utf8");
const named = [release.file, release.sha256, release.commit, release.commit.slice(0, 12), release.tag, release.id,
  release.size.toLocaleString("en-US"), ...(release.relayer ? [release.relayer] : [])];
const missing = named.filter((s) => !page.includes(s));
if (missing.length) fail(`${pagePath} doesn't name ${missing.join(", ")} from release.json`);

writeFileSync(join(out, release.file), data);
console.log(`extension: ${release.file} checked (${source})`);
