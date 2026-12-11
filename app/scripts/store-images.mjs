// Frames the side panel's pictures for the Chrome Web Store (extension/store/): each picture as a
// 1280x800 screenshot, the panel at the right as Chrome shows it and a caption at the left, and the
// 440x280 promotional tile. The pictures come from e2e/store-shots.spec.ts (STORE_SHOTS=<dir>).
// Renders with Playwright's Chromium, like scripts/make-icons.mjs.
//
//   node scripts/store-images.mjs <the pictures' folder>     writes extension/store/images/
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

const from = process.argv[2]
if (!from) throw new Error('usage: node scripts/store-images.mjs <the folder e2e/store-shots.spec.ts wrote>')
const out = new URL('../extension/store/images/', import.meta.url).pathname
mkdirSync(out, { recursive: true })

const b64 = (path) => readFileSync(path).toString('base64')
const root = new URL('../../', import.meta.url).pathname
const fonts = `
@font-face { font-family: "Atkinson Next"; src: url(data:font/woff2;base64,${b64(join(root, 'fonts/atkinson-next.woff2'))}) format("woff2"); font-weight: 200 800; }
@font-face { font-family: "Atkinson Mono"; src: url(data:font/woff2;base64,${b64(join(root, 'fonts/atkinson-mono.woff2'))}) format("woff2"); font-weight: 200 800; }`
const lockup = (theme) => readFileSync(join(root, `docs/brand/lockup-${theme}.svg`), 'utf8').replace(/width="[\d.]+" height="[\d.]+"/, 'width="208" height="40" style="flex:none;align-self:flex-start"')
const icon = `data:image/png;base64,${b64(new URL('../extension/icons/icon-32.png', import.meta.url).pathname)}`

/** The screenshots, in the listing's order: the picture's file and its caption. */
const SHOTS = [
  {
    file: 'home',
    title: 'Your Safe, in the side panel',
    text: 'Balances, transfers and the sites you connect, next to the page you’re on.',
  },
  {
    file: 'quote',
    title: 'Check before you sign',
    text: 'The relayer quotes its fee first. This browser signs with a one-time key, and the relayer sends the transaction.',
  },
  {
    file: 'switcher',
    title: 'Your Safes, one owner',
    text: 'Make a Safe of your own or join a team’s. Switch between them at the top.',
  },
  {
    file: 'owner',
    title: 'Your owner and its keys',
    text: 'Each browser has a key in your owner, managed by an admin key from 12 words. The admin key can move to an offline device later.',
  },
  {
    file: 'welcome',
    title: 'Hash-based signatures for Safe',
    text: 'Winterlock’s owner contract checks hash-based signatures, a kind designed to resist quantum computers.',
  },
]

const page = (body, w, h) => `<!doctype html><html><head><meta charset="utf-8"><style>
${fonts}
* { box-sizing: border-box; margin: 0; }
html, body { width: ${w}px; height: ${h}px; overflow: hidden; }
body { font-family: "Atkinson Next", sans-serif; color: #131517; background: #E3E5E4; }
.shot { display: grid; grid-template-columns: 1fr 420px; height: 800px; }
.text { padding: 64px 72px; display: flex; flex-direction: column; }
.kicker { margin-top: auto; font-weight: 800; font-size: 15px; letter-spacing: 0.08em; text-transform: uppercase; color: #4E5458; }
.rule { height: 14px; width: 320px; margin: 12px 0 28px;
  background: linear-gradient(#131517, #131517) 0 3px / 100% 2px no-repeat,
              linear-gradient(#131517, #131517) 0 9px / 100% 2px no-repeat,
              repeating-linear-gradient(-70deg, transparent 0 10px, #4E5458 10px 13px); }
h1 { font-weight: 300; font-size: 60px; line-height: 1.04; letter-spacing: -0.035em; max-width: 12ch; }
p.lede { margin-top: 28px; font-size: 26px; line-height: 1.45; max-width: 26ch; color: #262a2d; }
.foot { margin-top: auto; font-size: 17px; color: #4E5458; }
.panel { background: #fff; border-left: 1px solid #c9cdcc; box-shadow: -8px 0 32px rgba(19, 21, 23, 0.10); display: flex; flex-direction: column; }
.panel .bar { height: 48px; flex: none; display: flex; align-items: center; gap: 10px; padding: 0 16px; font: 600 15px "Atkinson Next", sans-serif; color: #3c4043; border-bottom: 1px solid #dadce0; }
.panel .bar img { width: 16px; height: 16px; }
.panel .bar .x { margin-left: auto; color: #5f6368; font-size: 18px; }
.panel .view { flex: 1; overflow: hidden; display: flex; justify-content: center; background: #E3E5E4; }
.panel .view img { width: 400px; height: auto; display: block; }
</style></head><body>${body}</body></html>`

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })
const p = await ctx.newPage()
for (const [i, s] of SHOTS.entries()) {
  const shot = `data:image/png;base64,${b64(join(from, `${s.file}.png`))}`
  await p.setContent(
    page(
      `<div class="shot">
        <div class="text">
          ${lockup('light')}
          <p class="kicker">Browser extension</p>
          <div class="rule"></div>
          <h1>${s.title}</h1>
          <p class="lede">${s.text}</p>
          <p class="foot">On the Sepolia test network for now.</p>
        </div>
        <div class="panel">
          <div class="bar"><img src="${icon}" alt=""><span>Winterlock</span><span class="x">✕</span></div>
          <div class="view"><img src="${shot}" alt=""></div>
        </div>
      </div>`,
      1280,
      800,
    ),
  )
  await p.evaluate(() => document.fonts.ready)
  const name = `screenshot-${i + 1}-${s.file}.png`
  await p.screenshot({ path: join(out, name) })
  console.log(`wrote extension/store/images/${name}`)
}

// the small promotional tile: the lockup on the dark nameplate colour, and one line
await p.setViewportSize({ width: 440, height: 280 })
await p.setContent(
  page(
    `<div style="width:440px;height:280px;background:#111315;color:#EFEAE0;padding:44px 40px;display:flex;flex-direction:column">
      ${lockup('dark')}
      <p style="margin-top:auto;font-size:27px;line-height:1.25;font-weight:400;letter-spacing:-0.01em">A wallet for Safe, signed with hash-based keys</p>
    </div>`,
    440,
    280,
  ),
)
await p.evaluate(() => document.fonts.ready)
await p.screenshot({ path: join(out, 'promo-small-440x280.png') })
console.log('wrote extension/store/images/promo-small-440x280.png')
await browser.close()
