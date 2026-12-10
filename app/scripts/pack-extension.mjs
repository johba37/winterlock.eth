// Packs the extension built in dist-extension/ (npm run extension) into a zip that is the same
// bytes for the same build, on any machine: the files in byte order of their paths, under one
// folder, stored without compression (a compressor's output can differ between zlib versions),
// with one fixed date and the same permissions. Source maps stay out. Writes the zip and
// SHA256SUMS into the folder given.
//
// From the same build it also writes the stores' uploads, with the files at the zip's root as the
// stores want them and each its own manifest (scripts/manifests.mjs):
//   winterlock-extension-<version>-store.zip     the Chrome Web Store's: no `key`
//   winterlock-extension-<version>-firefox.zip   addons.mozilla.org's: the sidebar, Firefox's settings
//
//   npm run extension:zip     npm run extension, then this step into release-extension/
//   node scripts/pack-extension.mjs <built folder> <out folder>
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { crc32 } from 'node:zlib'
import { firefoxManifest, manifestBytes, storeManifest } from './manifests.mjs'

const [from = 'dist-extension', out = 'release-extension'] = process.argv.slice(2)
const manifest = JSON.parse(readFileSync(join(from, 'manifest.json'), 'utf8'))
if (manifest.version_name?.includes('+changes')) {
  throw new Error(`${from} was built with uncommitted changes (${manifest.version_name}): commit them, or build from a clean checkout`)
}
const top = `winterlock-extension-${manifest.version}`
const name = `${top}.zip`
const storeName = `${top}-store.zip`
const firefoxName = `${top}-firefox.zip`

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.isFile() && !e.name.endsWith('.map') ? [join(dir, e.name)] : [],
  )
}
const built = files(from).map((p) => ({ path: relative(from, p).split(sep).join('/'), data: readFileSync(p) }))

// MS-DOS date 1980-01-01 00:00, the earliest a zip can hold; a regular file, rw-r--r--
const TIME = 0
const DATE = (0 << 9) | (1 << 5) | 1
const MODE = (0o100644 << 16) >>> 0

/** The files as a zip: in byte order of their paths, stored, with the fixed date and permissions. */
function zipOf(entries) {
  const sorted = [...entries].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
  const locals = []
  const central = []
  let offset = 0
  for (const { path, data } of sorted) {
    const pathBytes = Buffer.from(path, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(10, 4) // version needed: 1.0, stored
    local.writeUInt16LE(0, 6) // flags
    local.writeUInt16LE(0, 8) // method: stored
    local.writeUInt16LE(TIME, 10)
    local.writeUInt16LE(DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(pathBytes.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, pathBytes, data)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE((3 << 8) | 10, 4) // made by: Unix, 1.0 (so the permissions below count)
    entry.writeUInt16LE(10, 6)
    entry.writeUInt16LE(0, 8)
    entry.writeUInt16LE(0, 10)
    entry.writeUInt16LE(TIME, 12)
    entry.writeUInt16LE(DATE, 14)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(pathBytes.length, 28)
    entry.writeUInt16LE(0, 30) // extra
    entry.writeUInt16LE(0, 32) // comment
    entry.writeUInt16LE(0, 34) // disk
    entry.writeUInt16LE(0, 36) // internal attributes
    entry.writeUInt32LE(MODE, 38)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, pathBytes)
    offset += 30 + pathBytes.length + data.length
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(sorted.length, 8)
  end.writeUInt16LE(sorted.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  const zip = Buffer.concat([...locals, ...central, end])
  if (zip.length >= 2 ** 32 || sorted.length >= 2 ** 16) throw new Error('too big for a zip without Zip64')
  return zip
}

// the download: one folder inside, to unpack and load
const zip = zipOf(built.map((f) => ({ path: `${top}/${f.path}`, data: f.data })))
// the stores' uploads: the files at the root, each with its manifest
const withManifest = (m) => built.map((f) => (f.path === 'manifest.json' ? { path: f.path, data: manifestBytes(m) } : f))
const store = zipOf(withManifest(storeManifest(manifest)))
const firefox = zipOf(withManifest(firefoxManifest(manifest)))

mkdirSync(out, { recursive: true })
const sums = []
for (const [file, bytes, what] of [
  [name, zip, 'to download'],
  [storeName, store, 'for the Chrome Web Store'],
  [firefoxName, firefox, 'for addons.mozilla.org'],
]) {
  writeFileSync(join(out, file), bytes)
  const sha = createHash('sha256').update(bytes).digest('hex')
  sums.push(`${sha}  ${file}\n`)
  console.log(`${out}/${file} (${what}): ${manifest.version_name}, ${built.length} files, ${bytes.length} bytes, SHA-256 ${sha}`)
}
writeFileSync(join(out, 'SHA256SUMS'), sums.join(''))
