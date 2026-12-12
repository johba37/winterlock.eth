// The checks on a transfer's recipient (lib/recipients.ts, screens/recipients.tsx), on a local fork
// of Sepolia with the relayer's build running against it (free setups) and Safe's service played
// by fake-service.ts:
//   - the recipient under the address field: in groups of 4, the first 8 and the last 8 in bold
//   - a first transfer to an account: a notice, which adds it to the address book; sent as usual
//   - a look-alike of it: a warning naming the address book's entry and counting the characters it
//     shares at each end, both addresses in lower case with the differences marked, and "hold to
//     send anyway" in place of the button; no first-transfer notice and no offer to add it; a short
//     press sends nothing, a hold sends
//   - a contract, judged by whether it handles what is sent: ETH to a contract that takes it but
//     isn't recognised as a wallet (Safe's singleton), a warning, a hold, and the address-book offer
//     in a fold; ETH it doesn't take, refused before the review, a token's contract named as one,
//     never the node's words, and a button that switches the form to the token (the amount kept,
//     "To" emptied); tokens or ETH to another Safe, no warning; tokens to a contract that isn't
//     recognised as a wallet (Safe's singleton), a warning and a hold
//   - a token to its own contract: refused before the review
//   - the address book in Settings and as the recipient field's suggestions: "Remove" beside the
//     address, a look-alike's warning above its hold; Settings leads the warning lists with one
//     sentence and folds what is checked, that the bundled list names no addresses; this browser's
//     storage, and asking the browser to keep it
// and the warning lists (lib/warning-lists.ts, screens/warning-lists.tsx), with a test list where an
// update would keep it, beside the bundled list (PhishDestroy's, src/data/phishdestroy.txt):
//   - a listed recipient: the warning first, naming the list and its date, what such lists are for,
//     and links to report a false listing to the list and in an issue to Winterlock; no offer to add
//     it to the address book; hold to send; allowed here (behind a fold, which says where to undo
//     it), then warned about again from Settings
//   - Settings names both lists, the bundled one first, and says what is checked against them
//   - a listed site asking to connect: the warning first, held through to the request, or rejected;
//     a site under a gateway the list names whole isn't warned about
//   - a site on the bundled list: the same warning, naming PhishDestroy and its appeals page
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { type Page, expect, test } from './fixtures'
import { readFileSync } from 'node:fs'
import { type Address, type Hex, encodeFunctionData, getAddress, keccak256, parseAbi, parseEther, toHex } from 'viem'
import { SAFE_141 } from '../src/lib/solo'
import { newWords, pairHere, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'
import { TEST_TOKEN_CODE } from './test-token'

const FORK = process.env.E2E_FORK_URL
const USDC = getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238')
// anvil's first account, unlocked on the fork
const FUNDER = getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266')
const ERC20 = parseAbi(['function transfer(address to, uint256 amount) returns (bool)'])
// HOLD_MS (src/ui.tsx), 1.5 seconds, and a margin
const HOLD = 2_000
/** The bundled list's copy (scripts/update-warnlist.mjs), and a site of two labels it names. */
const PHISHDESTROY = JSON.parse(readFileSync(new URL('../src/data/phishdestroy.json', import.meta.url), 'utf8'))
const BUNDLED_SITE = readFileSync(new URL('../src/data/phishdestroy.txt', import.meta.url), 'utf8')
  .split('\n', 10_000)
  .find((h) => h.split('.').length === 2)!

/** An address as the look-alike warning compares it: in lower case, in groups of 4. */
const compared = (a: string) => `0x${a.slice(2).toLowerCase().match(/.{4}/g)!.join(' ')}`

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

/** Keeps a setting in the app's database (IndexedDB, store 'settings'). */
function putSettingIn(p: Page, key: string, value: unknown) {
  return p.evaluate(
    ([k, v]) =>
      new Promise<void>((res, rej) => {
        const r = indexedDB.open('winterlock')
        r.onsuccess = () => {
          const t = r.result.transaction('settings', 'readwrite')
          t.objectStore('settings').put({ key: k, value: v })
          t.oncomplete = () => res()
          t.onerror = () => rej(t.error)
        }
      }),
    [key, value] as const,
  )
}

/** A site at `origin` asks to connect (lib/dapp-ext.ts), as a tab's page would through the
 * extension: the app's own module, loaded from the dev server. Asked while the panel shows the home,
 * as a side panel opened for a site does: the queue takes it to the request (an ask that lands while
 * the requests' screen is mounting may not show until something else changes the queue). */
async function ask(p: Page, origin: string) {
  await p.goto('/#/')
  await p.evaluate(async (o) => {
    const path = '/src/lib/dapp-ext.ts'
    const m = await import(/* @vite-ignore */ path)
    m.enqueue({ origin: o, tabId: null }, null, { kind: 'connect' }).catch(() => {})
  }, origin)
  await expect(tid(p, 'dapp-origin')).toHaveText(origin)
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

  /** A transaction from anvil's unlocked account, waited for. */
  async function fund(tx: { to?: Address; data: Hex }) {
    const c = chain.client()
    const hash = (await c.request({ method: 'eth_sendTransaction', params: [{ from: FUNDER, ...tx }] } as never)) as Hex
    return c.waitForTransactionReceipt({ hash })
  }

  /** Setup with new words, this browser paired; the member's own Safe, created at once and funded. */
  async function ownSafe(p: Page, baseURL: string): Promise<Address> {
    await useLocalRpc(p, baseURL, chain.url)
    await useRelayer(p, baseURL, relayer.url)
    await newWords(p, baseURL)
    await pairHere(p, 1)
    await p.goto(`${baseURL}/#/`)
    await tid(p, 'make-own').click()
    await expect(tid(p, 'to-create')).toBeVisible({ timeout: 30_000 })
    const safe = getAddress((await tid(p, 'safe-address').getAttribute('data-value'))!)
    await tid(p, 'create-now').click()
    await expect(tid(p, 'to-create')).toHaveCount(0, { timeout: 300_000 })
    await chain.setBalance(safe, parseEther('0.05'))
    return safe
  }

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

    // the recipient under the field: in groups of 4, its first 8 and last 8 in bold
    await page.goto(`/#/safe/11155111/${safe}/send`)
    await tid(page, 'to-input').fill(BOB.toLowerCase())
    await expect(tid(page, 'to-address')).toHaveAttribute('data-value', BOB)
    await expect(tid(page, 'to-address').locator('.group')).toHaveCount(10)
    await expect(tid(page, 'to-address').locator('strong')).toHaveText([BOB.slice(2, 6), BOB.slice(6, 10), BOB.slice(34, 38), BOB.slice(38)])

    // a first transfer to an account: a notice, nothing to hold; added to the address book
    await review(page, safe, BOB, '0.001')
    await expect(tid(page, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
    await expect(tid(page, 'first-time')).toBeVisible()
    // the address-book offer, folded (#93)
    await expect(tid(page, 'book-offer-fold')).toHaveAttribute('data-what', 'address')
    await expect(tid(page, 'book-offer')).toBeHidden()
    await tid(page, 'book-offer-fold').locator('summary').click()
    await expect(tid(page, 'book-offer')).toBeVisible()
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
    await expect(tid(page, 'recipient-known')).toHaveText('This address is “Bob” in your address book.', { timeout: 60_000 })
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
    await expect(tid(page, 'look-alike')).toHaveAttribute('data-lead', '4')
    await expect(tid(page, 'look-alike')).toHaveAttribute('data-trail', '4')
    // exact words: the warning before sending to a look-alike, in the bold characters' terms
    await expect(tid(page, 'look-alike')).toContainText('only looks like “Bob” in your address book: it starts with the same 4 characters after 0x and ends with the same 4, but it is another address: the marked characters differ.')
    // the same groups as under the field, the differences marked; in lower case, as the check
    // compares them (the checksum's capitals differ between the two: "C1ea" and "c1eA")
    const compare = tid(page, 'look-alike').getByTestId('look-alike-compare')
    await expect(compare.locator('.group')).toHaveCount(20)
    await expect(compare.locator('code')).toHaveText([compared(fake), compared(BOB)])
    await expect(compare.locator('code').first()).toHaveAttribute('data-case', 'lower')
    // exact words: why the two are in lower case, said where the case changes, above them (#98)
    await expect(compare.getByTestId('case-note')).toHaveText('Shown in lower case: upper and lower case don’t change an address.')
    expect((await compare.getByTestId('case-note').boundingBox())!.y).toBeLessThan((await compare.locator('code').first().boundingBox())!.y)
    await expect(compare.locator('code').first().locator('mark').first()).toBeVisible()
    expect(await compare.locator('code').nth(1).locator('.group').last().locator('mark').count()).toBe(0)
    // the red warning says enough: no first-transfer notice, no offer to add it
    await expect(tid(page, 'first-time')).toHaveCount(0)
    await expect(tid(page, 'book-offer')).toHaveCount(0)
    await expect(tid(page, 'sign-send')).toHaveCount(0)
    await expect(tid(page, 'hold-send').locator('[data-s="rest"]')).toHaveText('Hold to sign and send anyway')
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

    // ETH to a contract that takes it but answers neither as a Safe nor as an ERC-4337 account
    // (Safe's singleton): the warning, the kinds it knows in a fold, and a hold
    await review(page, safe, SAFE_141.singletonL2, '0.001')
    await expect(tid(page, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
    await expect(tid(page, 'recipient-checks')).toBeVisible()
    await expect(tid(page, 'call-fails')).toHaveCount(0)
    await expect(tid(page, 'recipient-contract')).toHaveAttribute('data-what', 'ETH')
    await expect(tid(page, 'recipient-contract')).toHaveAttribute('data-case', 'eth-taken')
    // exact words: the warning before sending ETH to a contract that may keep it for good
    await expect(tid(page, 'recipient-contract').locator('p').first()).toHaveText(
      'The recipient is a contract that Winterlock doesn’t recognise as a wallet. It took the ETH in a test run, but if it can’t send ETH on, the ETH stays there forever.',
    )
    await expect(tid(page, 'recipient-contract-kinds').locator('p')).toBeHidden()
    await tid(page, 'recipient-contract-kinds').locator('summary').click()
    await expect(tid(page, 'recipient-contract-kinds').locator('p')).toContainText('ERC-4337')
    await expect(tid(page, 'recipient-token')).toHaveCount(0)
    await expect(tid(page, 'first-time')).toHaveCount(0)
    // a contract that isn't a token's may still be saved in the address book: in a fold, which says
    // that the name doesn't make it a wallet
    await expect(tid(page, 'book-offer')).toBeHidden()
    await expect(tid(page, 'book-offer-fold')).toHaveAttribute('data-what', 'contract')
    await tid(page, 'book-offer-fold').locator('summary').click()
    await expect(tid(page, 'book-offer-fold')).toContainText('A name in your address book doesn’t make it a wallet: Winterlock still warns that it is a contract.')
    await expect(tid(page, 'book-offer')).toBeVisible()
    await expect(tid(page, 'sign-send')).toHaveCount(0)
    await expect(tid(page, 'hold-send').locator('[data-s="rest"]')).toHaveText('Hold to sign and send anyway')

    // ETH to a contract that doesn't take it (a test token without a payable function), whose token
    // the wallet holds: refused before the review, naming it as a token that calls itself TST (the
    // app doesn't know its address), without the node's words; a button sends the token instead
    const token = getAddress((await fund({ data: TEST_TOKEN_CODE })).contractAddress!)
    await fund({ to: token, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [safe, 10_000_000n] }) })
    await review(page, safe, token, '0.001')
    // exact words: the refusal of ETH to a token's contract
    await expect(tid(page, 'error')).toHaveText(
      'That address is the contract of a token that calls itself TST, not a wallet, and it doesn’t take ETH. The button below puts that token under “What”. The amount stays as typed, now in that token: check it. Then put the recipient’s address under “To”.',
      { timeout: 60_000 },
    )
    await expect(tid(page, 'error')).not.toContainText('reverted')
    await expect(tid(page, 'review-summary')).toHaveCount(0)
    // the button: the form on the token, the amount kept, "To" empty for the recipient
    await expect(tid(page, 'send-token-instead')).toHaveText('Send that token instead')
    await expect(tid(page, 'send-token-instead')).toHaveAttribute('data-token', token)
    await expect(tid(page, 'send-token-instead')).toHaveAttribute('data-app-knows', 'false')
    await tid(page, 'send-token-instead').click()
    await expect(tid(page, 'token-input')).toHaveValue(token)
    await expect(tid(page, 'to-input')).toHaveValue('')
    await expect(tid(page, 'amount-input')).toHaveValue('0.001')
    await expect(tid(page, 'error')).toHaveCount(0)
    await expect(tid(page, 'send-token-instead')).toHaveCount(0)
    await expect(page.getByText('Amount in TST')).toBeVisible()
    // the token is now one this wallet dealt with: on the balance line at once, with what it holds,
    // and in "What" by its symbol (#98)
    await expect(tid(page, 'send-holds').getByTestId('held-token')).toHaveAttribute('data-token', token)
    await expect(tid(page, 'send-holds').getByTestId('held-token')).toHaveText('10 TST')
    await expect(tid(page, 'asset')).toHaveValue(`held:${token}`)
    await tid(page, 'to-input').fill(BOB)
    await tid(page, 'review').click()
    await expect(tid(page, 'review-summary')).toContainText('0.001 TST', { timeout: 60_000 })
    await expect(tid(page, 'recipient-known')).toHaveAttribute('data-kind', 'book')

    // tokens to another Safe: no warning; to Safe's singleton, a contract that answers neither as a
    // Safe nor as an ERC-4337 account: the warning and a hold
    const other = await chain.createSafe([BOB], 1n)
    await review(page, safe, other, '1', token)
    await expect(tid(page, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
    await expect(tid(page, 'recipient-checks')).toBeVisible()
    await expect(tid(page, 'recipient-contract')).toHaveCount(0)
    await expect(tid(page, 'sign-send')).toBeVisible()
    // ETH to it: no warning either
    await review(page, safe, other, '0.001')
    await expect(tid(page, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
    await expect(tid(page, 'recipient-checks')).toBeVisible()
    await expect(tid(page, 'recipient-contract')).toHaveCount(0)
    await expect(tid(page, 'sign-send')).toBeVisible()
    await review(page, safe, SAFE_141.singletonL2, '1', token)
    await expect(tid(page, 'recipient-contract')).toHaveAttribute('data-what', 'tokens', { timeout: 60_000 })
    await expect(tid(page, 'recipient-contract')).toHaveAttribute('data-case', 'tokens')
    await expect(tid(page, 'sign-send')).toHaveCount(0)
    await expect(tid(page, 'hold-send').locator('[data-s="rest"]')).toHaveText('Hold to sign and send anyway')
    // tokens to another token's contract (USDC's, which the wallet doesn't hold but the app knows):
    // the warning, the contract named as a token's, and no offer to add it to the address book
    await review(page, safe, USDC, '1', token)
    await expect(tid(page, 'recipient-token')).toHaveAttribute('data-symbol', 'USDC', { timeout: 60_000 })
    await expect(tid(page, 'recipient-contract')).toHaveAttribute('data-case', 'tokens')
    await expect(tid(page, 'book-offer')).toHaveCount(0)
    await expect(tid(page, 'hold-send')).toBeVisible()

    // a token to its own contract: refused before the review
    await review(page, safe, USDC, '1', USDC)
    await expect(tid(page, 'error')).toContainText('That is the token’s own contract', { timeout: 60_000 })
    await expect(tid(page, 'review-summary')).toHaveCount(0)

    // the address book in Settings: Bob, "Remove" beside the address, not inside it
    await page.goto(`/#/settings`)
    await expect(tid(page, 'book-entry')).toHaveAttribute('data-address', BOB)
    const code = (await tid(page, 'book-entry').locator('code').boundingBox())!
    const remove = (await tid(page, 'book-entry').getByTestId('book-remove').boundingBox())!
    expect(code.x + code.width).toBeLessThanOrEqual(remove.x)
    await tid(page, 'book-address-input').fill(fake)
    await tid(page, 'book-name-input').fill('Not Bob')
    await tid(page, 'book-save').click()
    // a look-alike of an entry: a warning with both addresses, and a hold in place of the button,
    // below the warning
    await expect(tid(page, 'book-look-alike')).toHaveAttribute('data-address', BOB)
    // exact words: what saving it means for the look-alike check
    await expect(tid(page, 'book-look-alike')).toContainText('once it is in your address book, Winterlock no longer warns that it looks like another address')
    const warned = (await tid(page, 'book-look-alike').boundingBox())!
    expect(warned.y + warned.height).toBeLessThanOrEqual((await tid(page, 'book-save-anyway').boundingBox())!.y)
    await expect(tid(page, 'book-look-alike').getByTestId('look-alike-compare').locator('mark').first()).toBeVisible()
    await expect(tid(page, 'book-look-alike').getByTestId('case-note')).toBeVisible()
    await expect(tid(page, 'book-entry')).toHaveCount(1)
    await press(page, 'book-save-anyway', HOLD)
    await expect(tid(page, 'book-entry')).toHaveCount(2)
    await tid(page, 'book-entry').filter({ hasText: 'Not Bob' }).getByTestId('book-remove').click()
    await expect(tid(page, 'book-entry')).toHaveCount(1)

    // Settings says what is checked: one lead sentence, the rest in a fold; the bundled list names
    // no addresses, so recipients are compared with the address book
    await expect(tid(page, 'warning-lists-coverage')).toHaveAttribute('data-addresses', 'false')
    await expect(tid(page, 'warning-lists-coverage')).toHaveAttribute('data-sites', 'true')
    await expect(tid(page, 'warning-lists-lead')).toHaveText('Warning lists name sites and addresses that people have reported for phishing, scams or stolen funds.')
    await expect(tid(page, 'warning-lists-more').locator('p').first()).toBeHidden()
    await tid(page, 'warning-lists-more').locator('summary').click()
    // exact words: no recipient is checked against the bundled list
    await expect(tid(page, 'warning-lists-more').locator('p').first()).toContainText('The list below names no addresses, so the address you send to isn’t checked against it.')
    // this browser's storage: the browser asked to keep it, its answer shown
    await expect(tid(page, 'storage-state')).toHaveAttribute('data-state', /^(kept|not-kept)$/)
    const state = await tid(page, 'storage-state').getAttribute('data-state')
    if (state === 'kept') await expect(tid(page, 'storage-ask')).toHaveCount(0)
    else {
      await tid(page, 'storage-ask').click()
      await expect(tid(page, 'storage-answer')).toHaveAttribute('data-answer', /^(yes|no|cannot)$/)
    }
    expect(svc.txs.size).toBe(0)
  })

  test('warning lists: a listed recipient, a listed site’s request, the allowlist; Settings', async ({ page, baseURL }) => {
    test.setTimeout(600_000)
    await page.setViewportSize({ width: 430, height: 690 })
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    await svc.install(page)
    const safe = await ownSafe(page, baseURL!)
    // a test list, where an update would keep it (nothing downloads one yet)
    const listed = getAddress(keccak256(toHex('recipient checks: listed')).slice(0, 42))
    await putSettingIn(page, 'warnlist:updated', [
      { name: 'Test list', date: '2026-12-01', dispute: 'https://lists.example/dispute', domains: ['listed.example', 'eth.limo'], addresses: [listed] },
    ])

    // a listed recipient: the warning first, naming the list and its date; hold to send
    await review(page, safe, listed, '0.001')
    await expect(tid(page, 'listed')).toHaveAttribute('data-value', listed, { timeout: 60_000 })
    expect((await tid(page, 'listed').boundingBox())!.y).toBeLessThan((await tid(page, 'recipient-checks').boundingBox())!.y)
    // what such a list is for, in a tip under the warning; not offered for the address book
    await expect(tid(page, 'listed-why')).toContainText('phishing, scams or stolen funds')
    await expect(tid(page, 'book-offer')).toHaveCount(0)
    await expect(tid(page, 'first-time')).toHaveCount(0)
    // the listing on screen; the list's date and who checked it in the tip of its name
    await expect(tid(page, 'listed')).toContainText(`${listed} is on the Test list warning list`)
    await expect(tid(page, 'listed').locator('.term__tip').first()).toHaveText('This copy of the list is from 2026-12-01. Winterlock hasn’t checked this listing itself.')
    await expect(tid(page, 'sign-send')).toHaveCount(0)
    await expect(tid(page, 'hold-send').locator('[data-s="rest"]')).toHaveText('Hold to sign and send anyway')
    // "Listed by mistake?", folded: where to report it, and the hold that stops the warnings here,
    // with where to undo it
    await expect(tid(page, 'listed-report')).toBeHidden()
    await expect(tid(page, 'listed-allow')).toBeHidden()
    await tid(page, 'listed-silence').locator('summary').click()
    expect((await tid(page, 'listed-why').boundingBox())!.y).toBeLessThan((await tid(page, 'listed-report').boundingBox())!.y)
    await expect(tid(page, 'listed-report').getByRole('link', { name: 'Test list' })).toHaveAttribute('href', 'https://lists.example/dispute')
    await expect(tid(page, 'listed-report').getByRole('link', { name: 'open an issue for Winterlock' })).toHaveAttribute('href', 'https://github.com/winterlock-eth/winterlock/issues/new?template=false-listing.yml')
    await expect(tid(page, 'listed-report')).toHaveText('Only the list’s publisher can take it off: report it to Test list. Winterlock can leave the entry out of the copy it carries: open an issue for Winterlock.')
    await expect(tid(page, 'listed-silence')).toContainText('Settings → Warning lists → “Warn again”')
    await press(page, 'listed-allow', HOLD)
    await expect(tid(page, 'listed')).toHaveCount(0)
    await expect(tid(page, 'sign-send')).toBeVisible()
    await review(page, safe, listed, '0.001')
    await expect(tid(page, 'first-time')).toBeVisible({ timeout: 60_000 })
    await expect(tid(page, 'listed')).toHaveCount(0)

    // Settings: the list, and the address not warned about; warned about again
    await page.goto('/#/settings')
    await expect(tid(page, 'warning-list').first()).toHaveText(
      `PhishDestroy, this copy from ${PHISHDESTROY.date}: ${PHISHDESTROY.hosts.toLocaleString('en-US')} sites and 0 addresses, MIT (source). It comes with this version of Winterlock: nothing is downloaded for it.`,
    )
    await expect(tid(page, 'warning-list').first().getByRole('link', { name: 'source' })).toHaveAttribute('href', 'https://github.com/phishdestroy/destroylist')
    await expect(tid(page, 'warning-list').nth(1)).toHaveText('Test list, this copy from 2026-12-01: 1 site and 1 address.')
    // what is checked: the test list names an address, the bundled one doesn't
    await expect(tid(page, 'warning-lists-coverage')).toHaveAttribute('data-addresses', 'true')
    await tid(page, 'warning-lists-more').locator('summary').click()
    await expect(tid(page, 'warning-lists-more').locator('p').first()).toContainText('checked against the lists below that name addresses: Test list.')
    await expect(tid(page, 'allowed')).toHaveAttribute('data-value', listed)
    await tid(page, 'unallow').click()
    await expect(tid(page, 'allowed')).toHaveCount(0)

    // a listed site asks to connect: the warning, then hold to see the request; a site under a
    // gateway that the list names whole isn't warned about
    await ask(page, 'https://app.listed.example')
    await expect(tid(page, 'listed')).toContainText('app.listed.example is on the Test list warning list')
    await expect(tid(page, 'listed')).toContainText(', under listed.example.')
    await expect(tid(page, 'dapp-connect')).toHaveCount(0)
    await press(page, 'listed-continue', 300)
    await expect(tid(page, 'dapp-connect')).toHaveCount(0)
    await press(page, 'listed-continue', HOLD)
    await expect(tid(page, 'dapp-connect')).toBeVisible()
    await tid(page, 'dapp-reject').click()
    await ask(page, 'https://winterlock.eth.limo')
    await expect(tid(page, 'dapp-connect')).toBeVisible()
    await expect(tid(page, 'listed')).toHaveCount(0)
    await tid(page, 'dapp-reject').click()
    // rejected from the warning itself
    await ask(page, 'https://listed.example')
    await expect(tid(page, 'listed-panel')).toBeVisible()
    await tid(page, 'dapp-reject').click()
    await expect(tid(page, 'listed-panel')).toHaveCount(0)

    // a site on the bundled list: the warning names PhishDestroy, and their appeals page
    await ask(page, `https://${BUNDLED_SITE}`)
    await expect(tid(page, 'listed')).toContainText(`${BUNDLED_SITE} is on the PhishDestroy warning list`)
    await expect(tid(page, 'listed').locator('.term__tip').first()).toContainText(`This copy of the list is from ${PHISHDESTROY.date}.`)
    await tid(page, 'listed-silence').locator('summary').click()
    await expect(tid(page, 'listed-report').getByRole('link', { name: 'PhishDestroy' })).toHaveAttribute('href', 'https://phishdestroy.io/appeals/')
    await expect(tid(page, 'dapp-connect')).toHaveCount(0)
    await tid(page, 'dapp-reject').click()
    await expect(tid(page, 'listed-panel')).toHaveCount(0)
    expect(svc.txs.size).toBe(0)
  })
})
