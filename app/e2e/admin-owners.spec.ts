// A Safe's owners and threshold (#40), on a local fork of Sepolia with the relayer's build running
// against it and Safe's service played by fake-service.ts. Two members, each with their own words:
//   - a 1-of-1 Safe of the first member's owner becomes 2-of-2 with the second member's owner,
//     added on the first member's Owners screen (the new owner has no code yet: it is created when
//     its member joins) and sent at once through the relayer
//   - the second member joins; the first proposes a transfer, the second confirms it, the relayer
//     sends it
//   - the first proposes the threshold back to 1: the second sees the change in plain words, with
//     its checks, before confirming it, and the relayer sends it
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { type Browser, type Page, expect, test } from '@playwright/test'
import { type Address, type Hex, getAddress, parseAbi, parseEther } from 'viem'
import { newWords, pairHere, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, shot, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SEPOLIA = 11155111
const snap = async (p: Page, name: string) => {
  if (process.env.E2E_DIR) await shot(p, `${process.env.E2E_DIR}/shots`, `owners-${name}`)
}
const SAFE_ABI = parseAbi(['function getOwners() view returns (address[])', 'function getThreshold() view returns (uint256)'])

test.describe('AdminOwner: a Safe’s owners and threshold', () => {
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

  /** A member: their own browser and words, the fork's RPC, this run's relayer and Safe's service. */
  async function member(browser: Browser, baseURL: string, svc: FakeService): Promise<{ p: Page; owner: Address }> {
    const p = await (await browser.newContext()).newPage()
    await svc.install(p)
    await useLocalRpc(p, baseURL, chain.url)
    await useRelayer(p, baseURL, relayer.url)
    const { owner } = await newWords(p, baseURL)
    await pairHere(p, 1)
    return { p, owner }
  }

  /** Joins `safe`, and waits until the relayer counts the setup as included: a quote before that
   * is refused (it would leave the setup's debt out). */
  async function join(p: Page, baseURL: string, safe: Address) {
    await p.goto(`${baseURL}/#/join/${safe}`)
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(p, 'join-ask').click()
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    const id = await p.evaluate(
      (k) =>
        new Promise<string>((res) => {
          const r = indexedDB.open('winterlock')
          r.onsuccess = () => {
            const g = r.result.transaction('settings', 'readonly').objectStore('settings').get(k)
            g.onsuccess = () => res(g.result.value.id)
          }
        }),
      `adminSetup:${SEPOLIA}:${safe.toLowerCase()}`,
    )
    await expect.poll(async () => (await relayer.get(`/setup/${id}`)).status, { timeout: 60_000 }).toBe('included')
  }

  const owners = async (safe: Address) => (await chain.client().readContract({ address: safe, abi: SAFE_ABI, functionName: 'getOwners' })).map((o) => getAddress(o))
  const threshold = async (safe: Address) => Number(await chain.client().readContract({ address: safe, abi: SAFE_ABI, functionName: 'getThreshold' }))

  /** The other member confirms a proposal and hands it to the relayer. */
  async function confirmAndSend(p: Page, baseURL: string, safe: Address, hash: Hex) {
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${hash}`)
    await tid(p, 'confirm').click()
    await expect(tid(p, 'sig-count')).toHaveAttribute('data-valid', '2', { timeout: 120_000 })
    await tid(p, 'execute').click()
    await expect(tid(p, 'done')).toHaveAttribute('data-state', 'executed', { timeout: 300_000 })
  }

  test('a 1-of-1 Safe becomes 2-of-2 with a second Winterlock owner; both sign; the threshold goes back to 1', async ({ browser, baseURL }) => {
    test.setTimeout(900_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const a = await member(browser, baseURL!, svc)
    const b = await member(browser, baseURL!, svc)
    const safe = await chain.createSafe([a.owner], 40n)
    await join(a.p, baseURL!, safe)

    // the first member adds the second's owner, which has no code here yet, with threshold 2
    await a.p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await tid(a.p, 'go-owners').click()
    await expect(tid(a.p, 'owners-list')).toHaveAttribute('data-threshold', '1', { timeout: 60_000 })
    await expect(tid(a.p, 'owners-list')).toHaveAttribute('data-owners', '1')
    await expect(tid(a.p, 'owner-0')).toHaveAttribute('data-kind', 'you')
    await tid(a.p, 'add-owner').click()
    await tid(a.p, 'owner-input').fill(b.owner)
    await expect(tid(a.p, 'new-owner-address')).toHaveAttribute('data-value', b.owner)
    await expect(tid(a.p, 'owner-review')).toBeDisabled()
    await tid(a.p, 'owner-compared').check()
    await tid(a.p, 'threshold-input').selectOption('2')
    await tid(a.p, 'owner-review').click()
    await expect(tid(a.p, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
    await expect(tid(a.p, 'tx-summary')).toHaveAttribute('data-change', 'add')
    await expect(tid(a.p, 'owner-change-after')).toHaveAttribute('data-threshold', '2')
    await expect(a.p.locator('[data-testid="after-owner"][data-kind="no-code"]')).toHaveCount(1)
    // exact words: warnings before signing an owner change
    await expect(tid(a.p, 'owner-change-warnings')).toContainText('has no code on Sepolia')
    await expect(tid(a.p, 'owner-change-warnings')).toContainText('Every owner must sign from now on (2 of 2)')
    await snap(a.p, '1-add-review')
    await tid(a.p, 'sign-send').click()
    await expect(tid(a.p, 'done')).toHaveAttribute('data-state', 'executed', { timeout: 300_000 })
    expect(await owners(safe)).toEqual([b.owner, a.owner])
    expect(await threshold(safe)).toBe(2)

    // the second member joins (the relayer creates their owner); a transfer needs both
    await join(b.p, baseURL!, safe)
    const before = await chain.client().getBalance({ address: BOB })
    await a.p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await expect(tid(a.p, 'safe-state')).toHaveAttribute('data-threshold', '2', { timeout: 60_000 })
    await expect(tid(a.p, 'safe-state')).toHaveAttribute('data-owners', '2')
    await tid(a.p, 'new-transfer').click()
    await tid(a.p, 'to-input').fill(BOB)
    await tid(a.p, 'amount-input').fill('0.01')
    await tid(a.p, 'review').click()
    await tid(a.p, 'sign-propose').click()
    await expect(tid(a.p, 'done')).toBeVisible({ timeout: 120_000 })
    await confirmAndSend(b.p, baseURL!, safe, (await tid(a.p, 'done').getAttribute('data-hash')) as Hex)
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.01'))

    // the first proposes the threshold back to 1; the second sees it in plain words, with its checks
    await a.p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/owners`)
    await expect(tid(a.p, 'owners-list')).toHaveAttribute('data-threshold', '2', { timeout: 60_000 })
    await expect(tid(a.p, 'owners-list')).toHaveAttribute('data-owners', '2')
    await tid(a.p, 'change-threshold').click()
    await tid(a.p, 'threshold-input').selectOption('1')
    await tid(a.p, 'owner-review').click()
    await expect(tid(a.p, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
    await tid(a.p, 'sign-propose').click()
    await expect(tid(a.p, 'done')).toBeVisible({ timeout: 120_000 })
    const h = (await tid(a.p, 'done').getAttribute('data-hash')) as Hex
    await b.p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${h}`)
    await expect(tid(b.p, 'tx-summary')).toHaveAttribute('data-change', 'threshold', { timeout: 60_000 })
    await expect(tid(b.p, 'owner-change-after')).toHaveAttribute('data-threshold', '1', { timeout: 60_000 })
    await expect(b.p.locator('[data-testid="after-owner"][data-kind="winterlock"]')).toHaveCount(1)
    // exact words: the warning before signing a threshold of 1
    await expect(tid(b.p, 'owner-change-warnings')).toContainText('Any one owner alone can move everything')
    await snap(b.p, '2-threshold-proposal')
    await confirmAndSend(b.p, baseURL!, safe, h)
    await b.p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/owners`)
    await expect(tid(b.p, 'owners-list')).toHaveAttribute('data-threshold', '1', { timeout: 60_000 })
    await expect(tid(b.p, 'owners-list')).toHaveAttribute('data-owners', '2')
    await snap(b.p, '3-owners')
    expect(await threshold(safe)).toBe(1)
  })
})
