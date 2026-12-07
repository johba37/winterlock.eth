// The built page under its Content Security Policy: it loads with nothing from other servers and
// no console errors, and (EXPOSURE_LIVE=1) looks up live Sepolia Safes, talking only to the RPC
// endpoint and Safe's Transaction Service.

import { type Page, expect, test } from '@playwright/test'

const LIVE = process.env.EXPOSURE_LIVE === '1'

function watch(page: Page) {
  const errors: string[] = []
  const origins = new Set<string>()
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`)
  })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('request', (r) => origins.add(new URL(r.url()).origin))
  return { errors, origins }
}

test('loads under its CSP with nothing from other servers', async ({ page, baseURL }) => {
  const w = watch(page)
  await page.goto('/')
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
  expect(csp).toContain("script-src 'self'")
  expect(csp).toContain("default-src 'none'")
  await expect(page.locator('h1')).toHaveText('Who could sign for your wallet if elliptic curves broke?')
  await expect(page.locator('#background')).toContainText('doesn’t say whether such an attacker exists; it says which keys would be open to one')
  await expect(page.locator('#peers')).toContainText('https://ethereum-rpc.publicnode.com')
  await expect(page.locator('#peers')).toContainText('https://api.safe.global')
  await expect(page.locator('#rotation-kinds dt')).toHaveText(['Rotates its keys', 'Keys replaced, not rotated', 'Reuses its keys'])
  // the legend: each state with its signal
  await expect(page.locator('#classes dt')).toHaveText(['Exposed', 'Private key known', 'Not known to be exposed', 'Can’t tell', 'Hash-based'])
  expect(await page.locator('#classes dt svg.sig').evaluateAll((s) => s.map((e) => e.getAttribute('class')))).toEqual(['sig sig-known', 'sig sig-private', 'sig sig-caution', 'sig sig-caution', 'sig sig-clear'])
  await expect(page.locator('[data-signal], [data-glyph], [data-blockie]')).toHaveCount(0)
  await expect(page.locator('.examples a.ex')).toHaveCount(6)
  // the fonts are the page's own
  await page.evaluate(() => document.fonts.ready)
  expect(await page.evaluate(() => document.fonts.check('16px "Atkinson Next"'))).toBe(true)
  // a bad address is refused before anything is sent
  await page.fill('#safe', '0x1234')
  await page.click('#go')
  await expect(page.locator('#form-error')).toContainText('0x followed by 40 hexadecimal digits')
  expect([...w.origins]).toEqual([baseURL])
  expect(w.errors).toEqual([])
})

test('a finding page under its CSP: opened on its own, and with the way back to a result', async ({ page, baseURL }) => {
  const w = watch(page)
  await page.goto('/findings/written-in.html')
  expect(await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')).toContain("style-src 'self'")
  await expect(page.locator('h1')).toHaveText('Written in at setup')
  await expect(page.locator('#back')).toBeHidden()
  await expect(page.locator('.case')).toHaveCount(3)
  await page.goto('/findings/written-in.html#/sep:0xfAE87C85C189593f18bd71ffda9b8C19fA3ceEA6')
  await expect(page.locator('#back')).toHaveText('Back to the result for 0xfAE8…eEA6')
  await expect(page.locator('#back')).toHaveAttribute('href', '../#/sep:0xfAE87C85C189593f18bd71ffda9b8C19fA3ceEA6')
  await expect(page.locator('.others a').first()).toHaveAttribute('href', 'signed-on-chain.html#/sep:0xfAE87C85C189593f18bd71ffda9b8C19fA3ceEA6')
  // anything else after the # is ignored
  await page.goto('/findings/written-in.html#/sep:0x1234')
  await expect(page.locator('#back')).toBeHidden()
  expect([...w.origins]).toEqual([baseURL])
  expect(w.errors).toEqual([])
})

test('on a phone-sized screen, pressing Check brings the result into view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  // no network: the RPC endpoint refuses, and the result shows that
  await page.route('https://**', (r) => r.abort())
  await page.goto('/')
  await expect(page.locator('#result')).not.toBeInViewport()
  await page.fill('#safe', 'eth:0x8db6B632D743aef641146DC943acb64957155388')
  await page.click('#go')
  await expect(page.locator('#result .error')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('#result')).toBeInViewport()
})

test.describe('live lookups on Sepolia', () => {
  test.skip(!LIVE, 'EXPOSURE_LIVE=1 runs these')

  test('a 2-of-2 Safe of Winterlock owners, from the hash route: protected', async ({ page, baseURL }) => {
    const w = watch(page)
    await page.goto('/#/sep:0xA5dA2Ab05Cb7EE8D3FBbB486Dee542dcCb5197E6')
    await expect(page.locator('#verdict')).toHaveText('Protected by hash-based owners', { timeout: 60_000 })
    await expect(page.locator('.c-signer .sstate')).toHaveText(['Hash-based', 'Hash-based'])
    await expect(page.locator('.c-key .klabel')).toHaveText(['Hash-based keys', 'Hash-based keys'])
    await expect(page.locator('#sentence')).toHaveText('This Safe needs all 2 of its owners, and every set of owners that reaches the threshold includes a hash-based owner.')
    await expect(page.locator('.finds')).toHaveCount(0)
    await expect(page.locator('#result')).toContainText('No module is enabled.')
    // a signer opens in place, from the report already read
    let requests = 0
    page.on('request', () => requests++)
    await page.locator('.c-signer a.who').first().click()
    await expect(page).toHaveURL(/#\/sep:0xA5dA2Ab05Cb7EE8D3FBbB486Dee542dcCb5197E6\/0x[0-9a-fA-F]{40}$/)
    await expect(page.locator('.path li')).toHaveCount(2)
    await expect(page.locator('#verdict')).toHaveText('Hash-based')
    await expect(page.locator('#sentence')).toHaveText('A Winterlock owner: a Safe owner that signs with hash-based keys only.')
    await page.locator('.path a.step').click()
    await expect(page.locator('#verdict')).toHaveText('Protected by hash-based owners')
    expect(requests).toBe(0)
    expect(new Set(w.origins)).toEqual(new Set([baseURL, 'https://ethereum-sepolia-rpc.publicnode.com']))
    expect(w.errors).toEqual([])
  })

  test('a Safe that replaced its signers in each of its latest transactions: rotates its keys', async ({ page, baseURL }) => {
    const w = watch(page)
    await page.goto('/#/sep:0x6e2B7cB71259E3Fc7CF87636E75bf85D9ba6B2c9')
    await expect(page.locator('#verdict')).toHaveText('Exposed as owners sign', { timeout: 90_000 })
    await expect(page.locator('#rotation-title')).toHaveText('Rotates its keys.')
    await expect(page.locator('.rotation')).toContainText('The latest 3 transactions with key signatures each removed the owners that signed them.')
    expect(new Set(w.origins)).toEqual(new Set([baseURL, 'https://ethereum-sepolia-rpc.publicnode.com', 'https://api.safe.global']))
    expect(w.errors).toEqual([])
  })

  test("the landing page's 2-of-2 Safe of Winterlock owners v1: protected", async ({ page, baseURL }) => {
    const w = watch(page)
    await page.goto('/#/sep:0x68f64486FC720D1dB14507bC7Fa64896bE6Bef07')
    await expect(page.locator('#verdict')).toHaveText('Protected by hash-based owners', { timeout: 60_000 })
    await expect(page.locator('.owners td.evidence')).toHaveText([/Winterlock owner v1/, /Winterlock owner v1/])
    expect(new Set(w.origins)).toEqual(new Set([baseURL, 'https://ethereum-sepolia-rpc.publicnode.com']))
    expect(w.errors).toEqual([])
  })

  test('typed into the form: a Safe with an exposed ECDSA owner at threshold 1: exposed', async ({ page, baseURL }) => {
    const w = watch(page)
    await page.goto('/')
    await page.selectOption('#chain', 'sep')
    await page.fill('#safe', 'https://app.safe.global/home?safe=sep:0xb0ad7064b7fa1FFF27611DC800CF85D70C861075')
    await page.click('#go')
    await expect(page).toHaveURL(/#\/sep:0xb0ad7064b7fa1FFF27611DC800CF85D70C861075$/)
    await expect(page.locator('#verdict')).toHaveText('Exposed', { timeout: 60_000 })
    await expect(page.locator('.c-signer .snote', { hasText: /^Sent \d+ transactions? on Sepolia$/ })).toHaveCount(1)
    await expect(page.locator('.finds li[data-finding="signed-on-chain"]')).toBeVisible()
    expect(new Set(w.origins)).toEqual(new Set([baseURL, 'https://ethereum-sepolia-rpc.publicnode.com']))
    expect(w.errors).toEqual([])
  })

  test('a plain key that has sent transactions: exposed, with the Safe it is an owner of', async ({ page, baseURL }) => {
    const w = watch(page)
    await page.goto('/#/sep:0x8db6B632D743aef641146DC943acb64957155388')
    await expect(page.locator('#verdict')).toHaveText('Exposed', { timeout: 60_000 })
    await expect(page.locator('#sentence')).toHaveText('One elliptic-curve key signs for this account, and its public key is known.')
    await expect(page.locator('.finds li[data-finding="signed-on-chain"] .fline')).toContainText('transactions sent on Sepolia; its public key can be computed from any of them.')
    await expect(page.locator('.c-key .klabel')).toHaveText('Elliptic-curve key')
    await expect(page.locator('#result')).toContainText('This address is a key (ECDSA)')
    await expect(page.locator('#result')).toContainText('holding the funds at an address whose key has never signed.')
    // Signs for: the Safe the service lists, which opens as a result of its own
    await expect(page.locator('.finds li[data-finding="same-key"] .fline')).toHaveText('It is also an owner of 1 Safe on Sepolia, by Safe’s Transaction Service. Whatever is known of its public key is known there too.')
    await expect(page.locator('.sf-list li')).toHaveCount(1)
    // the user's test Safe gains owners as boards are added
    await expect(page.locator('.sf-list li')).toContainText(/A Safe that needs 1 of its \d+ owners/)
    await page.locator('.sf-list a').click()
    await expect(page).toHaveURL(/#\/sep:0xb0ad7064b7fa1FFF27611DC800CF85D70C861075$/)
    await expect(page.locator('#verdict')).toHaveText('Exposed', { timeout: 60_000 })
    // its key owner, opened on the way down, links to a lookup of its own
    await page.locator('.c-signer a.who', { hasText: '0x8db6' }).click()
    await expect(page.locator('.signs-for a')).toHaveAttribute('href', '#/sep:0x8db6B632D743aef641146DC943acb64957155388')
    expect(new Set(w.origins)).toEqual(new Set([baseURL, 'https://ethereum-sepolia-rpc.publicnode.com', 'https://api.safe.global']))
    expect(w.errors).toEqual([])
  })

  test('a Safe with a passkey owner: its findings link to their pages, and back', async ({ page }) => {
    await page.goto('/#/sep:0xfAE87C85C189593f18bd71ffda9b8C19fA3ceEA6')
    await expect(page.locator('#verdict')).toHaveText('Exposed', { timeout: 60_000 })
    expect(await page.locator('.finds li').evaluateAll((ls) => ls.map((l) => l.getAttribute('data-finding')))).toEqual(['signed-on-chain', 'written-in'])
    await page.locator('.finds li[data-finding="written-in"] a.ftitle').click()
    await expect(page.locator('h1')).toHaveText('Written in at setup')
    await page.locator('#back').click()
    await expect(page.locator('#verdict')).toHaveText('Exposed', { timeout: 60_000 })
  })

  test('published private keys: red signals, and the finding first', async ({ page }) => {
    await page.goto('/#/sep:0x89A697b609d18FDD9F4EAAD7A037E83a74dF5687')
    await expect(page.locator('#verdict')).toHaveText('Exposed', { timeout: 90_000 })
    await expect(page.locator('.c-signer svg.sig-private')).toHaveCount(3)
    await expect(page.locator('.finds li').first()).toHaveAttribute('data-finding', 'private-key-known')
    await expect(page.locator('.finds li').first().locator('.fline')).toHaveText('3 owners’ private keys are published, as one of the keys that are the numbers 1 to 10: anyone can sign for them.')
    await page.goto('/#/sep:0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266')
    await expect(page.locator('#verdict')).toHaveText('Private key known', { timeout: 60_000 })
    await expect(page.locator('.answer .title .sig-private')).toHaveCount(1)
    // anyone can change this account (it has carried an EIP-7702 delegation): only the part that stays
    await expect(page.locator('#sentence')).toContainText('its private key is published: anyone can sign for it.')
    await expect(page.locator('.finds li').first().locator('.fline')).toHaveText('Its private key is published, as one of Hardhat’s and Anvil’s default accounts: anyone can sign for it.')
  })

  test('a Safe with a standard owner: protected', async ({ page }) => {
    await page.goto('/#/sep:0x4C242C29c0052717266bd647836472221819c714')
    await expect(page.locator('#verdict')).toHaveText('Protected by hash-based owners', { timeout: 90_000 })
    await expect(page.locator('.owners td.evidence').nth(1)).toContainText('a leanSphincs-f verifier')
  })

  test("a Safe whose ECDSA owner only signed at Safe's service: protected, and the service was asked", async ({ page, baseURL }) => {
    const w = watch(page)
    await page.goto('/#/sep:0xA8B1581F7DDF0DE335828Ba68aEBb4C0D53A1Cc5')
    await expect(page.locator('#verdict')).toHaveText('Protected by hash-based owners', { timeout: 90_000 })
    await expect(page.locator('#result')).toContainText('Safe’s Transaction Service holds')
    await expect(page.locator('.finds li[data-finding="signed-in-public"]')).toBeVisible()
    await expect(page.locator('.c-band .sigchip')).toHaveCount(1)
    expect(new Set(w.origins)).toEqual(new Set([baseURL, 'https://ethereum-sepolia-rpc.publicnode.com', 'https://api.safe.global']))
    expect(w.errors).toEqual([])
  })
})
