// The admin key in this browser (screens/setup.tsx, BrowserKey), on a local fork of Sepolia with the
// relayer's build running against it (relayer.ts) and Safe's service played by fake-service.ts:
//   - 12 new words, shown once and three of them checked; the owner they give; this browser
//     paired as slot 1, signed by the admin key here
//   - a 1-of-1 Safe of the owner joined through the relayer, and a transfer sent through it
//   - the words moved to a fresh browser once the first is gone: the same owner, that browser paired
//     as slot 2, and its home recommends moving the admin key to a phone or board
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { type Page, expect, test } from '@playwright/test'
import { type Address, getAddress, parseEther } from 'viem'
import { deviceRecord, haveWords, newWords, pairHere, settingOf, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, shot, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SEPOLIA = 11155111
// with E2E_DIR: screenshots of the new screens, at the side panel's size
const snap = async (p: Page, name: string) => {
  if (process.env.E2E_DIR) await shot(p, `${process.env.E2E_DIR}/shots`, `browser-admin-${name}`)
}

test.describe('AdminOwner: the admin key in this browser', () => {
  const chain = new LocalChain()
  const relayer = new TestRelayer()

  test.beforeAll(async () => {
    test.skip(!FORK || !haveRelayerBuild(), 'needs E2E_FORK_URL and the relayer’s build')
    await chain.fork(FORK!)
    await relayer.start(chain)
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  test('new words, a Safe joined and a transfer sent; the words moved to a fresh browser', async ({ page, baseURL, browser }) => {
    test.setTimeout(600_000)
    await page.setViewportSize({ width: 430, height: 690 })
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    await svc.install(page)
    await useLocalRpc(page, baseURL!, chain.url)
    // the relayer before the pairing: a browser is paired once the relayer holds its operation
    await useRelayer(page, baseURL!, relayer.url)

    const { words, owner } = await newWords(page, baseURL!, snap)
    await pairHere(page, 1, snap)
    const dev = await deviceRecord(page)
    expect(dev.adminDevice).toBe('browser')
    expect(dev.adminSeed).toMatch(/^0x[0-9a-f]{32}$/)
    expect(dev.slot).toBe(1)
    expect(getAddress(dev.owner)).toBe(owner)
    expect(dev.wordsMovedIn).toBeUndefined()
    await expect(tid(page, 'admin-one-place')).toBeVisible()
    await expect(tid(page, 'admin-moved-in')).toHaveCount(0)

    // a 1-of-1 Safe of the owner (createSafe gives it 1 ETH), joined: the relayer deploys the
    // owner, applies the pairing and enrols the tree
    const safe: Address = await chain.createSafe([owner], 11n)
    await page.goto(`${baseURL}/#/join/${safe}`)
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(page, 'join-ask').click()
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    const setupId = (await settingOf(page, `adminSetup:${SEPOLIA}:${safe.toLowerCase()}`)).id
    await expect.poll(async () => (await relayer.get(`/setup/${setupId}`)).status, { timeout: 60_000 }).toBe('included')

    // a transfer: a 1-of-1 Safe's, signed and handed to the relayer at once, no proposal
    const before = await chain.client().getBalance({ address: BOB })
    await tid(page, 'open-safe').click()
    await expect(tid(page, 'tree-state')).toHaveAttribute('data-left', '512', { timeout: 30_000 })
    await tid(page, 'new-transfer').click()
    await tid(page, 'to-input').fill(BOB)
    await tid(page, 'amount-input').fill('0.01')
    await tid(page, 'review').click()
    await expect(tid(page, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
    await tid(page, 'sign-send').click()
    await expect(tid(page, 'done')).toHaveAttribute('data-state', 'executed', { timeout: 300_000 })
    expect(svc.txs.size).toBe(0)
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.01'))

    // the words moved to a fresh browser, the first one gone (the words belong in one place): the
    // same owner; slot 1 holds the first browser's key on chain, so this one pairs as slot 2
    await page.close()
    const ctx2 = await browser.newContext()
    const p2 = await ctx2.newPage()
    await useLocalRpc(p2, baseURL!, chain.url)
    await useRelayer(p2, baseURL!, relayer.url)
    await p2.goto(`${baseURL}/#/`)
    await tid(p2, 'go-setup').click()
    await tid(p2, 'admin-browser').click()
    await tid(p2, 'browser-have').click()
    await tid(p2, 'admin-phrase-input').fill('not twelve words')
    await expect(tid(p2, 'admin-phrase-submit')).toBeDisabled()
    await tid(p2, 'admin-words-nowhere-else').check()
    await tid(p2, 'admin-phrase-submit').click()
    await expect(tid(p2, 'error')).toBeVisible()
    await expect(tid(p2, 'owner-read')).toHaveCount(0)
    expect(await haveWords(p2, baseURL!, words)).toBe(owner)
    await pairHere(p2, 2)
    const dev2 = await deviceRecord(p2)
    expect(dev2.slot).toBe(2)
    expect(dev2.adminSeed).toBe(dev.adminSeed)
    expect(dev2.publicKey).not.toBe(dev.publicKey)
    expect(dev2.wordsMovedIn).toBe(true)
    await expect(tid(p2, 'admin-moved-in')).toBeVisible()
    await ctx2.close()
  })
})
