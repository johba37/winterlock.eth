// For build-site.sh: puts the images that release.json names next to the board page, each checked
// against its size and SHA-256. It takes them from a folder (build-release.sh's output) or, when one
// isn't there, from the GitHub release.
// usage: node board/images.mjs <release.json> <images folder> <out folder>
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [releasePath, from, out] = process.argv.slice(2);
const release = JSON.parse(readFileSync(releasePath, "utf8"));
for (const image of release.images) {
  const local = join(from, image.file);
  let data, source;
  if (existsSync(local)) {
    data = readFileSync(local);
    source = local;
  } else {
    source = release.download + image.file;
    const res = await fetch(source);
    if (!res.ok) {
      console.error(`${image.file}: not in ${from}, and ${source} answered ${res.status}.\n` +
        `Build it: hardware/board-signer/firmware/build-release.sh ${release.commit} <folder>, then BOARD_IMAGES=<folder> ./build-site.sh`);
      process.exit(1);
    }
    data = Buffer.from(await res.arrayBuffer());
  }
  const sha = createHash("sha256").update(data).digest("hex");
  if (data.length !== image.size || sha !== image.sha256) {
    console.error(`${image.file} from ${source}: ${data.length} bytes, SHA-256 ${sha}; release.json names ${image.size} bytes, ${image.sha256}`);
    process.exit(1);
  }
  writeFileSync(join(out, image.file), data);
  console.log(`board: ${image.file} checked (${source})`);
}
