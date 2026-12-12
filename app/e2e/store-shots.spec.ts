// Pictures of the side panel for the Chrome Web Store's listing (extension/store/), on a local fork
// of Sepolia with the relayer's build running against it and Safe's service played by
// fake-service.ts. The screens are the app's own, at a side panel's size: the welcome, a transfer's
// quote before signing, the home with the chosen Safe, the Safe switcher with two Safes, and the
// owner's screen. scripts/store-images.mjs frames them for the store. Spends nothing: nothing is
// sent to Sepolia itself.
//
// Runs only with STORE_SHOTS=<dir>, E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com),
// anvil and the relayer's build.

import { mkdirSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { type Page, expect, test } from '@playwright/test'
import { type Address, getAddress, parseEther } from 'viem'
import { newWords, pairHere, settingOf, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SHOTS = process.env.STORE_SHOTS
const SEPOLIA = 11155111

test.describe('pictures for the store', () => {
  const chain = new LocalChain()
  const relayer = new TestRelayer()

  test.beforeAll(async () => {
    test.skip(!SHOTS || !FORK || !haveRelayerBuild(), 'needs STORE_SHOTS, E2E_FORK_URL and the relayer’s build')
    await chain.fork(FORK!)
    await relayer.start(chain)
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  const shot = async (p: Page, name: string) => {
    mkdirSync(SHOTS!, { recursive: true })
    // no caret or hover state in a picture
    await p.mouse.move(0, 0)
    await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await p.screenshot({ path: joinPath(SHOTS!, `${name}.png`) })
  }

  test('the welcome, a quote, the home, the switcher and the signer', async ({ browser, baseURL }) => {
    test.setTimeout(900_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    // a side panel's size, at twice the pixels, so the store's pictures stay sharp
    const ctx = await browser.newContext({ viewport: { width: 400, height: 740 }, deviceScaleFactor: 2, colorScheme: 'light' })
    const p = await ctx.newPage()
    await svc.install(p)
    await useLocalRpc(p, baseURL!, chain.url)

    await p.goto(`${baseURL}/#/`)
    await expect(tid(p, 'welcome')).toBeVisible()
    await shot(p, 'welcome')

    await useRelayer(p, baseURL!, relayer.url)
    const { owner } = await newWords(p, baseURL!)
    await pairHere(p, 1)

    // the member's own Safe, funded at its address before it exists
    await p.goto(`${baseURL}/#/`)
    await tid(p, 'make-own').click()
    await expect(tid(p, 'to-create')).toBeVisible({ timeout: 30_000 })
    const own = getAddress((await tid(p, 'safe-address').getAttribute('data-value'))!)
    await chain.setBalance(own, parseEther('0.25'))
    await p.reload()
    await expect(tid(p, 'safe-balance')).toHaveAttribute('data-wei', parseEther('0.25').toString(), { timeout: 30_000 })

    // a transfer: the relayer creates the Safe, then quotes the transfer; the quote is the picture
    await tid(p, 'new-transfer').click()
    await tid(p, 'to-input').fill(BOB)
    await tid(p, 'amount-input').fill('0.05')
    await tid(p, 'review').click()
    await expect(tid(p, 'create-first')).toBeVisible({ timeout: 60_000 })
    await tid(p, 'create-safe').click()
    await expect(tid(p, 'relayer-cost')).toBeVisible({ timeout: 300_000 })
    await expect(tid(p, 'sign-send')).toBeEnabled()
    await shot(p, 'quote')
    await tid(p, 'sign-send').click()
    await expect(tid(p, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })

    // a team's Safe with a second owner, joined
    const team: Address = await chain.createSafe([owner, BOB], 42n, 2n)
    await p.goto(`${baseURL}/#/join/${team}`)
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(p, 'join-ask').click()
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    const id = (await settingOf(p, `adminSetup:${SEPOLIA}:${team.toLowerCase()}`)).id
    await expect.poll(async () => (await relayer.get(`/setup/${id}`)).status, { timeout: 60_000 }).toBe('included')

    // the home: the member's own Safe, chosen, with a round balance for the picture (the transfer
    // and the relayer's fee left an odd one)
    await chain.setBalance(own, parseEther('0.2'))
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${own}`)
    await expect(tid(p, 'safe-switch')).toHaveAttribute('data-safe', own)
    await p.goto(`${baseURL}/#/`)
    await p.reload()
    await expect(tid(p, 'safe-address')).toHaveAttribute('data-value', own)
    await expect(tid(p, 'safe-balance')).toHaveAttribute('data-wei', parseEther('0.2').toString(), { timeout: 30_000 })
    await shot(p, 'home')

    // the switcher, open: both Safes
    await tid(p, 'safe-switch').click()
    await expect(tid(p, 'safe-option')).toHaveCount(2)
    await shot(p, 'switcher')

    // the owner's screen
    await tid(p, 'menu-owner').click()
    await expect(tid(p, 'admin-home')).toBeVisible()
    await expect(tid(p, 'joined-safe')).toHaveCount(2)
    await shot(p, 'owner')
    await ctx.close()
  })
})
