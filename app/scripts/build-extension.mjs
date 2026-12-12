// Packages a production build as a Chromium extension (Manifest V3): vite's output in the folder
// given (default dist-extension/) plus extension/'s manifest, service worker and icons. The app is
// the side panel's page, unchanged; see extension/README.md.
//
//   npm run extension     the WebAssembly, the type check, vite build and this step
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const out = process.argv[2] ?? 'dist-extension'
if (!existsSync(`${out}/index.html`)) throw new Error(`${out}/index.html is missing: run vite build --outDir ${out} first`)

const manifest = JSON.parse(readFileSync('extension/manifest.json', 'utf8'))
const { ids, mainnets } = JSON.parse(readFileSync(`${out}/networks.json`, 'utf8'))
if (!Number.isSafeInteger(ids[0])) throw new Error('Missing default network in networks.json')
if (mainnets.length || ids.length > 1) manifest.description = manifest.description.replace(' Sepolia test network for now.', mainnets.length ? '' : ' Test networks only.')
// which commit the package was built from, on the extensions page (chrome://extensions): its first
// 12 hex digits, a fixed length (git's --short grows with a clone's objects, and the zip's bytes
// mustn't depend on the clone; scripts/pack-extension.mjs)
let commit = 'unknown'
try {
  commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim().slice(0, 12)
  if (execFileSync('git', ['status', '--porcelain', '--untracked-files=no', '--', '.'], { encoding: 'utf8' }).trim()) commit += '+changes'
} catch {
  /* not a checkout */
}
manifest.version_name = `${manifest.version} (${commit})`
writeFileSync(`${out}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`)
cpSync('extension/background.js', `${out}/background.js`)
// the dapps' side (src/lib/dapp-ext.ts): the provider, which announces itself with the icon, and the
// content script that carries its requests
const icon = `data:image/png;base64,${readFileSync('extension/icons/icon-128.png').toString('base64')}`
const inpage = readFileSync('extension/inpage.js', 'utf8')
if (!inpage.includes("'__WINTERLOCK_ICON__'")) throw new Error('extension/inpage.js has no icon placeholder')
writeFileSync(`${out}/inpage.js`, inpage.replace("'__WINTERLOCK_ICON__'", JSON.stringify(icon)))
const content = readFileSync('extension/content.js', 'utf8')
if (!content.includes("'__WINTERLOCK_CHAIN__'")) throw new Error('extension/content.js has no chain placeholder')
writeFileSync(`${out}/content.js`, content.replace("'__WINTERLOCK_CHAIN__'", JSON.stringify(`0x${ids[0].toString(16)}`)))
cpSync('extension/icons', `${out}/icons`, { recursive: true })
console.log(`${out}/: the extension, ${manifest.version_name}; load it unpacked from chrome://extensions`)
