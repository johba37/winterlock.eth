// A member without a team Safe (lib/solo.ts), on a local fork of Sepolia with the relayer's build
// running against it and Safe's service played by fake-service.ts:
//   - the admin key in this browser (12 new words); the home offers the member's own Safe, whose
//     address is known before it exists and matches Safe's factory
//   - the address funded; the first transfer has the relayer create the Safe, the owner, the slot
//     and the tree in one transaction, then quotes it with that debt, and it is signed and handed
//     to the relayer at once (no proposal at Safe's service); the owner's code is the one the app
//     recognizes an AdminOwner by (lib/chain.ts, isOwnerContract)
//   - a second transfer, with nothing owed
//   - the words moved to a fresh browser once the first is gone: the same Safe, joined as slot 2
// No screen of Safe's app on the way. Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { readFileSync } from 'node:fs'
import { type Page, expect, test } from './fixtures'
import { encodeAbiParameters, getAddress, keccak256, pad, parseAbi, parseEther, toHex } from 'viem'
import { adminOwnerProxy } from '../src/lib/chain'
import { SAFE_141, initializer, soloCreation } from '../src/lib/solo'
import * as core from '../src/wasm/core.js'
import { deviceRecord, haveWords, newWords, pairHere, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, shot, useLocalRpc } from './local'
import { RELAYER_SENDER, TestRelayer, haveRelayerBuild } from './relayer'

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
    await useRelayer(page, baseURL!, relayer.url)
    const { words, owner } = await newWords(page, baseURL!)
    await pairHere(page, 1)

    // the home offers the member's own Safe; its address is Safe's factory's for its parameters.
    // The switcher names it before and after it is chosen, as not created yet (#99)
    await page.goto(`${baseURL}/#/`)
    await expect(tid(page, 'switcher-uncreated')).toHaveText(/^Your wallet\s*Sepolia · not created yet/u, { timeout: 30_000 })
    await snap(page, '1-home')
    await tid(page, 'make-own').click()
    await expect(tid(page, 'to-create')).toBeVisible({ timeout: 30_000 })
    const safe = getAddress((await tid(page, 'safe-address').getAttribute('data-value'))!)
    await expect(tid(page, 'safe-switch')).toHaveAttribute('data-safe', safe)
    await expect(tid(page, 'switcher-uncreated')).toHaveText(/^Your wallet\s*Sepolia · not created yet/u)
    await expect(tid(page, 'switcher-address')).toHaveText(`${safe.slice(0, 8)}…${safe.slice(-6)}`)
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
    await expect(tid(page, 'relayer-cost')).toHaveAttribute('data-debt', 'create', { timeout: 300_000 })
    await expect(tid(page, 'relayer-cost')).toHaveAttribute('data-nonce', '0')
    // exact words: what the fee includes; its amount and the nonce under Details
    await expect(tid(page, 'relayer-cost')).toContainText('for sending it, including the creation of your wallet and the first set-up of your Winterlock signer on it.')
    await expect(tid(page, 'relayer-cost')).not.toContainText('Nonce')
    await expect(tid(page, 'tx-setup-gas')).toBeHidden()
    await expect(tid(page, 'tx-setup-gas')).toHaveText(/ ETH of gas$/)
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

    // a second transfer: nothing owed now. The switcher names the wallet as created
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await expect(tid(page, 'tree-state')).toHaveAttribute('data-left', '511', { timeout: 30_000 })
    await expect(tid(page, 'safe-switch')).toHaveText(/^Winterlock Wallet\s*Sepolia/u, { timeout: 30_000 })
    await expect(tid(page, 'switcher-uncreated')).toHaveCount(0)
    await send(page, '0.002')
    await expect(tid(page, 'relayer-cost')).toHaveAttribute('data-nonce', '1', { timeout: 60_000 })
    await expect(tid(page, 'relayer-cost')).not.toContainText('set-up')
    await expect(tid(page, 'tx-setup-gas')).toHaveCount(0)
    await tid(page, 'sign-send').click()
    await expect(tid(page, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.012'))

    // the words moved to a fresh browser, the first one gone (the words belong in one place): the
    // same owner and Safe; it joins as slot 2
    await page.close()
    const ctx2 = await browser.newContext()
    const p2 = await ctx2.newPage()
    await useLocalRpc(p2, baseURL!, chain.url)
    await useRelayer(p2, baseURL!, relayer.url)
    expect(await haveWords(p2, baseURL!, words)).toBe(owner)
    await pairHere(p2, 2)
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

// The same on a test network where the relayer's setups are free and give a first balance
// (relayer/src/grant.ts), as a new user on the trial path sees it, in a side panel's 360 px: the
// welcome, the admin key in this browser as the first choice, the 16 characters to compare folded,
// and the pairing signed at once after "I wrote them down"; the home without a Safe leads with
// making the Winterlock Wallet, which is created at once with
// nothing in it and gets a first balance in USDC from the relayer. Its screen shows the address,
// balances and Send first, the Safe's details under one click, and no empty queue. Its first
// transfer starts on USDC (no ETH in it), shows the recipient in full, sends USDC and pays the
// relayer in USDC, with nothing owed for the setup: 4 of 10 USDC is 40%, but with the relayer's fee
// at its most the warning says up to more than half. Once sent, the result leads and the checks
// before signing are gone. The balance here is 10 USDC, not Sepolia's 2: anvil's fork prices gas
// with a tip of 1 gwei, where Sepolia's is a few hundred wei, and the quote must cover twice the
// estimate.
test.describe('AdminOwner: a Safe of one’s own where setups are free', () => {
  const chain = new LocalChain()
  const relayer = new TestRelayer()
  const USDC = getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238')
  const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)'])
  const usdcOf = (a: `0x${string}`) => chain.client().readContract({ address: USDC, abi: ERC20, functionName: 'balanceOf', args: [a] })

  test.beforeAll(async () => {
    test.skip(!FORK || !haveRelayerBuild(), 'needs E2E_FORK_URL and the relayer’s build')
    await chain.fork(FORK!)
    await relayer.start(chain, { RELAYER_FREE_SETUPS_11155111: '1', RELAYER_GRANT_USDC_11155111: '10', RELAYER_GRANTS_PER_DAY_11155111: '20' })
    // the relayer's sending account (anvil's public key) as a plain account holding 20 USDC: on
    // Sepolia it holds an EIP-7702 delegation, and USDC would check its signature as a contract's
    const sender = RELAYER_SENDER
    await chain.client().request({ method: 'anvil_setCode' as any, params: [sender, '0x'] as any })
    const want = 20_000_000n
    for (let slot = 0n; slot < 20n; slot++) {
      const key = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [sender, slot]))
      const before = await chain.client().getStorageAt({ address: USDC, slot: key })
      await chain.client().request({ method: 'anvil_setStorageAt' as any, params: [USDC, key, pad(toHex(want), { size: 32 })] as any })
      if ((await usdcOf(sender)) === want) break
      await chain.client().request({ method: 'anvil_setStorageAt' as any, params: [USDC, key, before ?? pad('0x0', { size: 32 })] as any })
      if (slot === 19n) throw new Error('USDC’s balance slot was not found')
    }
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  test('created at once with nothing in it, given USDC; its first transfer pays in USDC and owes nothing', async ({ page, baseURL }) => {
    test.setTimeout(600_000)
    await page.setViewportSize({ width: 360, height: 690 })
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    await svc.install(page)
    await useLocalRpc(page, baseURL!, chain.url)
    await useRelayer(page, baseURL!, relayer.url)
    // the welcome, for someone with nothing yet; under More options, the phone, the board, then
    // this browser
    await page.goto(`${baseURL}/#/`)
    await expect(tid(page, 'welcome')).toBeVisible()
    await expect(page.locator('.screen-bar__title')).toHaveText('Winterlock')
    await snap(page, 'free-welcome')
    await newWords(page, baseURL!, async (p, name) => {
      if (name === '1-choose') {
        await expect(p.locator('[data-testid="setup-choose"] .actions button').last()).toHaveAttribute('data-testid', 'admin-browser')
        await expect(tid(p, 'admin-move-later')).toBeVisible()
        await snap(p, 'free-setup-choose')
      }
      if (name === '5-owner') await snap(p, 'free-setup-owner')
    })
    // the trial path: the 16 characters to compare wait behind a click, and this browser pairs
    // itself once "I wrote them down" is clicked
    await expect(tid(page, 'owner-what')).toBeVisible()
    await expect(tid(page, 'owner-compare')).toBeVisible()
    await expect(tid(page, 'owner-compare').locator('p')).toBeHidden()
    await tid(page, 'key-next').click()
    await expect(tid(page, 'pair-auto').or(tid(page, 'admin-home')).first()).toBeVisible({ timeout: 120_000 })
    await expect(tid(page, 'browser-sign')).toHaveCount(0)
    await expect(tid(page, 'admin-home')).toBeVisible({ timeout: 120_000 })
    expect([(await deviceRecord(page)).slot, (await deviceRecord(page)).setting]).toEqual([1, 1])

    // no Safe yet: the home leads with making one, created now for free on this chain; the switcher
    // offers the same
    await page.goto(`${baseURL}/#/`)
    const first = tid(page, 'make-own-first')
    await expect(first).toBeVisible()
    await expect(first.getByTestId('make-own')).toBeVisible()
    await expect(tid(page, 'make-own')).toHaveCount(1)
    await expect(tid(page, 'make-own-text')).toHaveAttribute('data-free', 'yes', { timeout: 30_000 })
    await expect(tid(page, 'chain-11155111-status')).toHaveAttribute('data-status', 'not-created', { timeout: 30_000 })
    await snap(page, 'free-0-home')
    await tid(page, 'safe-switch').click()
    await expect(tid(page, 'menu-wallet')).toHaveAttribute('data-made', 'no', { timeout: 30_000 })
    await tid(page, 'safe-switch').click()
    await tid(page, 'make-own').click()
    await expect(tid(page, 'to-create')).toBeVisible({ timeout: 30_000 })
    const safe = getAddress((await tid(page, 'safe-address').getAttribute('data-value'))!)
    await expect(tid(page, 'create-free')).toContainText('10 test USDC', { timeout: 30_000 })
    await expect(tid(page, 'safe-balance')).toHaveAttribute('data-usdc', '0')
    // it holds no USDC: only its ETH is named (#83)
    await expect(tid(page, 'safe-balance').getByTestId('held-eth')).toBeVisible()
    await expect(tid(page, 'safe-balance').getByTestId('held-usdc')).toHaveCount(0)
    await expect(tid(page, 'safe-balance').locator('.token-row')).toHaveCount(1)
    await expect(tid(page, 'held-eth')).toHaveText('0 ETH')
    await snap(page, 'free-1-to-create')

    // created now, with nothing in it: the relayer's setup creates it and gives it 10 USDC
    await tid(page, 'create-now').click()
    await expect(tid(page, 'to-create')).toHaveCount(0, { timeout: 300_000 })
    // the switcher sees it created on its next look, without leaving the screen
    await expect(tid(page, 'switcher-uncreated')).toHaveCount(0, { timeout: 60_000 })
    await expect(tid(page, 'safe-switch')).toHaveText(/^Winterlock Wallet\s*Sepolia/u)
    await expect(tid(page, 'safe-balance')).toHaveAttribute('data-usdc', '10000000', { timeout: 60_000 })
    await expect(tid(page, 'safe-balance')).toHaveAttribute('data-wei', '0')
    await expect(tid(page, 'safe-balance').getByTestId('held-usdc')).toHaveAttribute('data-value', '10000000')
    expect(await usdcOf(safe)).toBe(10_000_000n)
    // the wallet's screen: address, balances and Send first; version, nonce, settings and key tree
    // under Details; no empty "Waiting for signatures"
    await expect(tid(page, 'new-transfer')).toBeEnabled()
    await expect(tid(page, 'wallet-details')).toBeVisible()
    await expect(tid(page, 'safe-state')).toBeHidden()
    await expect(tid(page, 'tree-state')).toHaveAttribute('data-left', '512', { timeout: 30_000 })
    await expect(tid(page, 'tree-state')).toBeHidden()
    await expect(tid(page, 'safe-settings')).toHaveAttribute('data-state', 'default', { timeout: 30_000 })
    await expect(tid(page, 'safe-settings')).toBeHidden()
    await expect(tid(page, 'queue')).toHaveCount(0)
    await snap(page, 'free-2-created')
    await tid(page, 'wallet-details').locator('summary').click()
    await expect(tid(page, 'safe-state')).toBeVisible()
    await expect(tid(page, 'tree-state')).toBeVisible()
    await snap(page, 'free-2-created-details')

    // the first transfer: USDC out, the relayer paid in USDC, nothing owed for the setup
    const bob = await usdcOf(BOB)
    await tid(page, 'new-transfer').click()
    // no ETH in it: the form starts on its USDC
    await expect(tid(page, 'asset')).toHaveValue('usdc', { timeout: 30_000 })
    await tid(page, 'to-input').fill(BOB)
    await expect(tid(page, 'to-address')).toHaveAttribute('data-value', BOB)
    await tid(page, 'amount-input').fill('4')
    await snap(page, 'free-3-form')
    await tid(page, 'review').click()
    await expect(tid(page, 'relayer-cost')).toHaveAttribute('data-nonce', '0', { timeout: 60_000 })
    await expect(tid(page, 'relayer-cost')).toContainText('USDC')
    await expect(tid(page, 'relayer-cost')).not.toContainText('set-up')
    // a 1-of-1 wallet: the nonce under Details
    await expect(tid(page, 'tx-nonce')).toBeHidden()
    await expect(tid(page, 'tx-nonce')).toHaveText('0')
    // 4 of 10 USDC is 40%: with the relayer's fee at its most, in USDC too, up to more than half
    const panel = tid(page, 'balance-changes')
    await expect(panel).toHaveAttribute('data-state', 'ran', { timeout: 60_000 })
    const warning = panel.getByTestId('large-outflow')
    await expect(warning).toHaveAttribute('data-asset', `erc20:${USDC.toLowerCase()}`)
    const fee = BigInt((await warning.getAttribute('data-refund'))!)
    expect(fee).toBeGreaterThan(1_000_000n)
    // the share of a most is rounded up
    await expect(warning).toHaveAttribute('data-percent', String(((4_000_000n + fee) * 100n + 9_999_999n) / 10_000_000n))
    // how it was estimated: one click away
    await expect(tid(page, 'balance-changes-how')).toHaveCount(1)
    await expect(tid(page, 'balance-changes-how').getByTestId('balance-changes-listed')).toBeHidden()
    await snap(page, 'free-4-quoted')
    await tid(page, 'sign-send').click()
    await expect(tid(page, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })
    // the result leads; the checks before signing are gone
    await expect(tid(page, 'send-result')).toBeVisible()
    await expect(tid(page, 'signed-label')).toBeVisible()
    await expect(tid(page, 'balance-changes')).toHaveCount(0)
    await expect(tid(page, 'large-outflow')).toHaveCount(0)
    await expect(tid(page, 'first-time')).toHaveCount(0)
    await snap(page, 'free-5-sent')
    expect(await usdcOf(BOB)).toBe(bob + 4_000_000n)
    const left = await usdcOf(safe)
    expect(left).toBeLessThan(6_000_000n)
    expect(left).toBeGreaterThan(0n)
    expect(6_000_000n - left).toBeLessThanOrEqual(fee)
    console.log(`a given balance's first transfer: 4 USDC sent, ${Number(6_000_000n - left) / 1e6} USDC to the relayer (at most ${Number(fee) / 1e6}), ${Number(left) / 1e6} left`)
    expect(svc.txs.size).toBe(0)
    await tid(page, 'send-result').getByRole('button').click()
    await expect(tid(page, 'safe-balance')).toHaveAttribute('data-usdc', left.toString(), { timeout: 60_000 })
    await snap(page, 'free-6-after')
  })
})

