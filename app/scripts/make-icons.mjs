// Renders the app's PNG icons from the brand mark (docs/brand/mark.svg) with Playwright's
// Chromium: the icons for the manifest and the iOS home screen, and the browser extension's
// (extension/icons/, outside the web app's files). Run after changing the mark;
// `node scripts/make-icons.mjs extension` renders only the extension's.
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'

const mark = readFileSync(new URL('../../docs/brand/mark.svg', import.meta.url), 'utf8')
  // fixed light colours: an icon doesn't follow the viewer's theme
  .replace(/@media \(prefers-color-scheme:dark\)\{.*?\}\}/, '')
const web = 'public/icons/'
const ext = 'extension/icons/'

const all = [
  { dir: web, file: 'icon-192.png', size: 192, pad: 0.12 },
  { dir: web, file: 'icon-512.png', size: 512, pad: 0.12 },
  { dir: web, file: 'maskable-512.png', size: 512, pad: 0.24 },
  { dir: web, file: 'apple-touch-icon.png', size: 180, pad: 0.14 },
  // the extension's: the toolbar, the extensions page and the store (128)
  ...[16, 32, 48, 128].map((size) => ({ dir: ext, file: `icon-${size}.png`, size, pad: size < 48 ? 0.06 : 0.12 })),
]
const sizes = process.argv[2] === 'extension' ? all.filter((s) => s.dir === ext) : all

const browser = await chromium.launch()
const page = await browser.newPage()
for (const { dir, file, size, pad } of sizes) {
  const inner = Math.round(size * (1 - 2 * pad))
  const svg = mark.replace(/width="\d+" height="\d+"/, `width="${inner}" height="${inner}"`)
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(
    `<html><body style="margin:0;width:${size}px;height:${size}px;background:#E3E5E4;display:grid;place-items:center">${svg}</body></html>`,
  )
  mkdirSync(new URL(`../${dir}`, import.meta.url), { recursive: true })
  await page.screenshot({ path: new URL(`../${dir}${file}`, import.meta.url).pathname, omitBackground: false })
  console.log(`wrote ${dir}${file}`)
}
await browser.close()
