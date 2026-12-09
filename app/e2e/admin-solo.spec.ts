// A member without a team Safe (lib/solo.ts), on a local fork of Sepolia with the relayer's build
// running against it and Safe's service played by fake-service.ts:
//   - the admin key in this browser (12 new words); the home offers the member's own Safe, whose
//     address is known before it exists and matches Safe's factory
//   - the address funded; the first transfer has the relayer create the Safe, the owner, the slot
//     and the tree in one transaction, then quotes it with that debt, and it is signed and handed
//     to the relayer at once (no proposal at Safe's service); the owner's code is the one the app
//     recognizes an AdminOwner by (lib/chain.ts, isOwnerContract)
//   - a second transfer, with nothing owed
//   - the same words in a fresh browser: the same Safe, joined as slot 2
// No screen of Safe's app on the way. Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { readFileSync } from 'node:fs'
import { type Page, expect, test } from '@playwright/test'
import { getAddress, parseAbi, parseEther, toHex } from 'viem'
import { adminOwnerProxy } from '../src/lib/chain'
import { SAFE_141, initializer, soloCreation } from '../src/lib/solo'
import * as core from '../src/wasm/core.js'
import { deviceRecord, haveWords, newWords, pairHere, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, shot, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SEPOLIA = 11155111
const snap = async (p: Page, name: string) => {
  if (process.env.E2E_DIR) await shot(p, `${process.env.E2E_DIR}/shots`, `solo-${name}`)
}
const SAFE_ABI = parseAbi(['function getOwners() view returns (address[])', 'function getThreshold() view returns (uint256)', 'function nonce() view returns (uint256)'])

test.describe('AdminOwner: a Safe of one’s own', () => {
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

  async function send(p: Page, amount: string) {
    await tid(p, 'new-transfer').click()
    await tid(p, 'to-input').fill(BOB)
    await tid(p, 'amount-input').fill(amount)
    await tid(p, 'review').click()
  }

  test('from setup to a sent transfer without Safe’s app; the same Safe from the words', async ({ page, baseURL, browser }) => {
    test.setTimeout(600_000)
    await page.setViewportSize({ width: 430, height: 690 })
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    await svc.install(page)
    await useLocalRpc(page, baseURL!, chain.url)
    const { words, owner } = await newWords(page, baseURL!)
    await pairHere(page, 1)
    await useRelayer(page, baseURL!, relayer.url)

    // the home offers the member's own Safe; its address is Safe's factory's for its parameters
    await page.goto(`${baseURL}/#/`)
    await snap(page, '1-home')
    await tid(page, 'make-own').click()
    await expect(tid(page, 'to-create')).toBeVisible({ timeout: 30_000 })
    const safe = getAddress((await tid(page, 'safe-address').getAttribute('data-value'))!)
    const c = soloCreation(owner)
    const { result } = await chain.client().simulateContract({
      address: SAFE_141.factory,
      abi: parseAbi(['function createProxyWithNonce(address, bytes, uint256) returns (address)']),
      functionName: 'createProxyWithNonce',
      args: [c.singleton, initializer(c), BigInt(c.saltNonce)],
    })
    expect(getAddress(result)).toBe(safe)
    expect(await chain.client().getCode({ address: safe })).toBeUndefined()
    await expect(tid(page, 'safe-balance')).toHaveAttribute('data-wei', '0')
    await snap(page, '2-to-create')

    // funded at its address, before it exists
    await chain.setBalance(safe, parseEther('0.05'))
    await page.reload()
    await expect(tid(page, 'safe-balance')).toHaveAttribute('data-wei', parseEther('0.05').toString(), { timeout: 30_000 })

    // the first transfer: the relayer creates the Safe with the setup, then quotes it
    const before = await chain.client().getBalance({ address: BOB })
    await send(page, '0.01')
    await expect(tid(page, 'create-first')).toBeVisible({ timeout: 60_000 })
    await snap(page, '3-create-first')
    await tid(page, 'create-safe').click()
    await expect(tid(page, 'relayer-cost')).toContainText('for creating your Winterlock Wallet and setting up your owner on it', { timeout: 300_000 })
    await expect(tid(page, 'relayer-cost')).toHaveAttribute('data-nonce', '0')
    expect(await chain.client().readContract({ address: safe, abi: SAFE_ABI, functionName: 'getOwners' })).toEqual([owner])
    expect(await chain.client().readContract({ address: safe, abi: SAFE_ABI, functionName: 'getThreshold' })).toBe(1n)
    // the owner as deployed is what the app recognizes an AdminOwner by: a payment to it is refused
    core.initSync({ module: readFileSync(new URL('../src/wasm/core_bg.wasm', import.meta.url)) })
    expect((await chain.client().getCode({ address: owner }))?.toLowerCase()).toBe(adminOwnerProxy(toHex(core.admin_contracts().slice(0, 20))))
    await snap(page, '4-quoted')
    await tid(page, 'sign-send').click()
    await expect(tid(page, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })
    await snap(page, '5-sent')
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.01'))
    expect(await chain.client().readContract({ address: safe, abi: SAFE_ABI, functionName: 'nonce' })).toBe(1n)
    // nothing went to Safe's service
    expect(svc.txs.size).toBe(0)
    expect((await relayer.get(`/transactions/${(await tid(page, 'done').getAttribute('data-hash'))!}`)).status).toBe('included')

    // a second transfer: nothing owed now
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await expect(tid(page, 'tree-state')).toHaveAttribute('data-left', '511', { timeout: 30_000 })
    await send(page, '0.002')
    await expect(tid(page, 'relayer-cost')).toHaveAttribute('data-nonce', '1', { timeout: 60_000 })
    await expect(tid(page, 'relayer-cost')).not.toContainText('setting up')
    await tid(page, 'sign-send').click()
    await expect(tid(page, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.012'))

    // the same words in a fresh browser: the same owner and Safe; it joins as slot 2
    const ctx2 = await browser.newContext()
    const p2 = await ctx2.newPage()
    await useLocalRpc(p2, baseURL!, chain.url)
    expect(await haveWords(p2, baseURL!, words)).toBe(owner)
    await pairHere(p2, 2)
    await useRelayer(p2, baseURL!, relayer.url)
    await p2.goto(`${baseURL}/#/`)
    await tid(p2, 'make-own').click()
    expect(getAddress((await tid(p2, 'safe-address').getAttribute('data-value'))!)).toBe(safe)
    // the chain hasn't applied this browser's pairing yet: joining sends it
    await expect(tid(p2, 'chain-problem')).toContainText('has applied 1 of the 2 admin operations', { timeout: 30_000 })
    await tid(p2, 'go-join-safe').click()
    await expect(tid(p2, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(p2, 'join-ask').click()
    await expect(tid(p2, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    expect((await deviceRecord(p2)).slot).toBe(2)
    await ctx2.close()
  })
})
