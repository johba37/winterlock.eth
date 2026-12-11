// The checks on a transfer's recipient (lib/recipients.ts, screens/recipients.tsx), on a local fork
// of Sepolia with the relayer's build running against it (free setups) and Safe's service played
// by fake-service.ts:
//   - a first transfer to an account: a notice, which adds it to the address book; sent as usual
//   - a look-alike of it: a warning naming the address book's entry, and "hold to send anyway" in
//     place of the button; a short press sends nothing, a hold sends
//   - a contract: a warning; a token to its own contract: refused before the review
//   - the address book in Settings and as the recipient field's suggestions
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { type Page, expect, test } from '@playwright/test'
import { type Address, getAddress, parseEther } from 'viem'
import { SAFE_141 } from '../src/lib/solo'
import { newWords, pairHere, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const USDC = getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238')
// HOLD_MS (src/ui.tsx), 1.5 seconds, and a margin
const HOLD = 2_000

/** `a` with its hex digits from 4 to 35 changed: the same first 4 and last 4. */
function alike(a: Address): Address {
  const d = a.slice(2).toLowerCase().split('')
  for (let i = 4; i < 36; i++) d[i] = d[i] === '0' ? '1' : '0'
  return getAddress(`0x${d.join('')}`)
}

/** Presses the hold button `id` for `ms` milliseconds. */
async function press(p: Page, id: string, ms: number) {
  const b = tid(p, id)
  await b.scrollIntoViewIfNeeded()
  const box = (await b.boundingBox())!
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await p.mouse.down()
  await p.waitForTimeout(ms)
  await p.mouse.up()
}

test.describe('recipient checks before a transfer', () => {
  const chain = new LocalChain()
  const relayer = new TestRelayer()

  test.beforeAll(async () => {
    test.skip(!FORK || !haveRelayerBuild(), 'needs E2E_FORK_URL and the relayer’s build')
    await chain.fork(FORK!)
    await relayer.start(chain, { RELAYER_FREE_SETUPS_11155111: '1' })
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  /** A new transfer's review: by way of the Safe's screen, so that the Send screen starts afresh. */
  async function review(p: Page, safe: Address, to: string, amount: string, token?: Address) {
    await p.goto(`/#/safe/11155111/${safe}`)
    await expect(tid(p, 'safe')).toBeVisible()
    await p.goto(`/#/safe/11155111/${safe}/send`)
    if (token) {
      await tid(p, 'asset').selectOption('token')
      await tid(p, 'token-input').fill(token)
    }
    await tid(p, 'to-input').fill(to)
    await tid(p, 'amount-input').fill(amount)
    await tid(p, 'review').click()
  }

  test('a first recipient, its look-alike, a contract, a token to itself; the address book', async ({ page, baseURL }) => {
    test.setTimeout(600_000)
    await page.setViewportSize({ width: 430, height: 690 })
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    await svc.install(page)
    await useLocalRpc(page, baseURL!, chain.url)
    await useRelayer(page, baseURL!, relayer.url)
    await newWords(page, baseURL!)
    await pairHere(page, 1)

    // the member's own Safe, created at once, then funded
    await page.goto(`${baseURL}/#/`)
    await tid(page, 'make-own').click()
    await expect(tid(page, 'to-create')).toBeVisible({ timeout: 30_000 })
    const safe = getAddress((await tid(page, 'safe-address').getAttribute('data-value'))!)
    await tid(page, 'create-now').click()
    await expect(tid(page, 'to-create')).toHaveCount(0, { timeout: 300_000 })
    await chain.setBalance(safe, parseEther('0.05'))

    // a first transfer to an account: a notice, nothing to hold; added to the address book
    await review(page, safe, BOB, '0.001')
    await expect(tid(page, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
    await expect(tid(page, 'first-time')).toContainText('A first transfer to this address')
    await expect(tid(page, 'look-alike')).toHaveCount(0)
    await expect(tid(page, 'recipient-contract')).toHaveCount(0)
    await expect(tid(page, 'hold-send')).toHaveCount(0)
    await tid(page, 'book-name').fill('Bob')
    await tid(page, 'book-add').click()
    await expect(tid(page, 'book-added')).toHaveText('Added to your address book as “Bob”.')
    await tid(page, 'sign-send').click()
    await expect(tid(page, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })

    // Bob again: known, no notice
    await review(page, safe, BOB, '0.001')
    await expect(tid(page, 'recipient-known')).toHaveText('It is “Bob” in your address book.', { timeout: 60_000 })
    await expect(tid(page, 'first-time')).toHaveCount(0)
    await expect(tid(page, 'sign-send')).toBeVisible()
    // the recipient field suggests the address book's entries
    await page.goto(`/#/safe/11155111/${safe}`)
    await page.goto(`/#/safe/11155111/${safe}/send`)
    await expect(page.locator(`datalist#address-book option[value="${BOB}"]`)).toHaveAttribute('label', 'Bob')

    // a look-alike: a warning, and a hold in place of the button
    const fake = alike(BOB)
    await review(page, safe, fake, '0.001')
    await expect(tid(page, 'look-alike')).toHaveAttribute('data-address', BOB, { timeout: 60_000 })
    await expect(tid(page, 'look-alike')).toContainText('only looks like “Bob” in your address book')
    await expect(tid(page, 'look-alike')).toContainText('the first 4 characters after 0x and the last 4 are the same')
    await expect(tid(page, 'first-time')).toBeVisible()
    await expect(tid(page, 'sign-send')).toHaveCount(0)
    await expect(tid(page, 'hold-send')).toHaveText('Hold to send anyway')
    // let go early: nothing happens
    await press(page, 'hold-send', 300)
    await page.waitForTimeout(500)
    await expect(tid(page, 'progress')).toHaveCount(0)
    await expect(tid(page, 'done')).toHaveCount(0)
    expect(await chain.client().getBalance({ address: fake })).toBe(0n)
    // held: sent
    await press(page, 'hold-send', HOLD)
    await expect(tid(page, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })
    expect(await chain.client().getBalance({ address: fake })).toBe(parseEther('0.001'))

    // a contract (Safe's singleton takes ETH): a warning, nothing to hold
    await review(page, safe, SAFE_141.singletonL2, '0.001')
    await expect(tid(page, 'recipient-contract')).toContainText('The recipient is a contract', { timeout: 60_000 })
    await expect(tid(page, 'sign-send')).toBeVisible()

    // a token to its own contract: refused before the review
    await review(page, safe, USDC, '1', USDC)
    await expect(tid(page, 'error')).toContainText('That is the token’s own contract', { timeout: 60_000 })
    await expect(tid(page, 'review-summary')).toHaveCount(0)

    // the address book in Settings: Bob, removed
    await page.goto(`/#/settings`)
    await expect(tid(page, 'book-entry')).toHaveAttribute('data-address', BOB)
    await tid(page, 'book-address-input').fill(fake)
    await tid(page, 'book-name-input').fill('Not Bob')
    await tid(page, 'book-save').click()
    await expect(tid(page, 'book-entry')).toHaveCount(2)
    await tid(page, 'book-entry').filter({ hasText: 'Not Bob' }).getByTestId('book-remove').click()
    await expect(tid(page, 'book-entry')).toHaveCount(1)
    expect(svc.txs.size).toBe(0)
  })
})
