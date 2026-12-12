import { chromium, test } from '@playwright/test'
import { companionJourney } from './companion'

test('Chromium companion holds no wallet keys and submits the offline phone’s transfer', async () => {
  const dir = process.env.EXTENSION_DIR
  test.skip(!dir || process.env.COMPANION_PHONE !== '1', 'needs a companion extension build')
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
  })
  try {
    await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (r) => r.abort())
    const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
    const tab = await ctx.newPage()
    // The extension has no HTTP server to resolve / to its index document.
    const goto = tab.goto.bind(tab)
    tab.goto = (url, opts) => goto(url.replace('/#/', '/index.html#/'), opts)
    await companionJourney(tab, `chrome-extension://${new URL(sw.url()).host}`)
  } finally {
    await ctx.close()
  }
})
