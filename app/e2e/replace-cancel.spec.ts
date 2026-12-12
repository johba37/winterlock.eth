// Replace and cancel at a Safe nonce (lib/replace.ts, screens/replace-cancel.tsx), within the
// one-time keys' limit of two signatures per nonce and browser, on a local fork of Sepolia with the
// relayer's build running against it and Safe's service played by fake-service.ts. A Safe of two
// owners, threshold 2: the member's owner, with browsers in slots 1 and 2 (the admin key's words in
// both), and an ordinary key.
//   - browser A proposes a transfer at nonce 0 (its first key there, a click), then replaces it
//     from the transaction's screen: the form starts from that transfer, the review says it
//     competes with it and uses the last key there, and signing it (its second key) is a hold.
//     Then neither Replace nor Reject is offered at nonce 0, nor Confirm on another owner's
//     transfer there, whose screen links the two A signed; a new transfer can't take nonce 0;
//   - a copy of A from before the replacement still counts a key at nonce 0, and its cancel (a
//     hold: its last key there) is refused by the stale-log check: the relayer's queue holds the
//     replacement's signature;
//   - browser B, the same owner in slot 2, has both its keys at nonce 0. A first transfer of B's to
//     BOB says that three signed transactions pending at nonce 0 pay BOB too. The relayer's queue
//     holds the owner's two proposals there, its most for one owner, so B gets no Replace; while
//     B's Reject panel is open, Confirm is hidden; B's cancel is proposed with its first key; its
//     Confirm of the other owner's transfer is then a hold, with the warning that it competes with
//     that cancel, and after it, no Confirm is left there;
//   - with B's signatures at nonce 0 in the queue, A still has none left there, and signs at nonce
//     1; the cancel already counts the owner, so A has nothing to confirm;
//   - the ordinary key confirms the cancel: the queue marks it ready, and the other owner's transfer
//     fully signed but paying the relayer nothing; B hands the cancel to the relayer, nonce 0 is
//     used up, and A's key tree line counts from nonce 1.
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { type BrowserContext, type Page, expect, test } from './fixtures'
import { type Address, type Hex, parseEther, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { haveWords, newWords, pairHere, settingOf, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SEPOLIA = 11155111
// HOLD_MS (src/ui.tsx), 1.5 seconds, and a margin
const HOLD = 2_000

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

test.describe('AdminOwner: replace and cancel at a nonce, two keys per browser', () => {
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

  /** A page using the local chain, the relayer and Safe's service `svc`. */
  async function page(ctx: BrowserContext, baseURL: string, svc: FakeService): Promise<Page> {
    const p = await ctx.newPage()
    await svc.install(p)
    await useLocalRpc(p, baseURL, chain.url)
    await useRelayer(p, baseURL, relayer.url)
    return p
  }

  /** Joins `safe`, the relayer setting up this browser's slot and tree. It sets up one owner and Safe
   * at a time: while it hasn't seen the other browser's setup included, the member asks again. */
  async function join(p: Page, baseURL: string, safe: Address) {
    await p.goto(`${baseURL}/#/join/${safe}`)
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await expect
      .poll(
        async () => {
          if ((await tid(p, 'join-state').getAttribute('data-state')) === 'ready') await tid(p, 'join-ask').click()
          await p.waitForTimeout(3_000)
          return tid(p, 'join-state').getAttribute('data-state')
        },
        { timeout: 300_000, intervals: [0] },
      )
      .toBe('joined')
    const id = (await settingOf(p, `adminSetup:${SEPOLIA}:${safe.toLowerCase()}`)).id
    await expect.poll(async () => (await relayer.get(`/setup/${id}`)).status, { timeout: 60_000 }).toBe('included')
  }

  /** The transfer form filled with `amount` ETH to BOB, reviewed: the relayer's quote shown. */
  async function review(p: Page, amount: string) {
    await tid(p, 'to-input').fill(BOB)
    await tid(p, 'amount-input').fill(amount)
    await tid(p, 'review').click()
    await expect(tid(p, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
  }

  const txPage = (p: Page, baseURL: string, safe: Address, h: Hex) => p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${h}`)

  test('a replacement uses the last key; a copy’s cancel is refused; the same signer’s second browser cancels with its own', async ({ browser, baseURL }) => {
    test.setTimeout(900_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const ctxA = await browser.newContext()
    const a = await page(ctxA, baseURL!, svc)
    const { words, owner } = await newWords(a, baseURL!)
    await pairHere(a, 1)
    const other = privateKeyToAccount(generatePrivateKey())
    const safe = await chain.createSafe([owner, other.address], 51n, 2n)
    await join(a, baseURL!, safe)

    // A proposes a transfer at nonce 0; with nothing pending there is no choice of nonce
    await a.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await tid(a, 'new-transfer').click()
    await review(a, '0.01')
    await expect(tid(a, 'relayer-cost')).toHaveAttribute('data-nonce', '0')
    await expect(tid(a, 'keys-notice')).toHaveCount(0)
    await expect(tid(a, 'last-key-hold')).toHaveCount(0)
    await tid(a, 'sign-propose').click()
    await expect(tid(a, 'done')).toContainText('Proposed at nonce 0 and signed with your first one-time key', { timeout: 120_000 })
    const h1 = (await tid(a, 'done').getAttribute('data-hash')) as Hex
    const copyA = await ctxA.storageState({ indexedDB: true })

    // its screen: one key left at nonce 0; Replace opens a transfer at nonce 0
    await txPage(a, baseURL!, safe, h1)
    await expect(tid(a, 'nonce-keys')).toHaveAttribute('data-left', '1', { timeout: 60_000 })
    await expect(tid(a, 'nonce-keys')).toContainText('it can sign one more transaction there, and no other after that.')
    await expect(tid(a, 'reject')).toBeVisible()
    await tid(a, 'replace').click()
    await expect(tid(a, 'nonce-choice')).toHaveValue('0', { timeout: 60_000 })
    await expect(tid(a, 'nonce-replaces')).toBeVisible()
    // the form starts from the transfer it replaces, under a title that says so
    await expect(tid(a, 'send-prefilled')).toBeVisible({ timeout: 60_000 })
    await expect(tid(a, 'to-input')).toHaveValue(BOB)
    await expect(tid(a, 'amount-input')).toHaveValue('0.01')
    await expect(a.getByRole('heading', { name: 'Replace at nonce 0' })).toBeVisible()
    await review(a, '0.02')
    await expect(tid(a, 'relayer-cost')).toHaveAttribute('data-nonce', '0')
    // the fee in plain words, the nonce under Details (#93)
    await expect(tid(a, 'relayer-cost')).not.toContainText('Nonce')
    await expect(tid(a, 'tx-nonce')).toBeHidden()
    await expect(tid(a, 'tx-nonce')).toHaveText('0')
    // before signing: it competes with the transfer pending there; the last key, and a hold in
    // place of the button (the line once)
    await expect(tid(a, 'review-competes')).toHaveAttribute('data-pending', '1')
    await expect(tid(a, 'review-competes')).toContainText('and the other can’t execute any more')
    await expect(tid(a, 'keys-notice')).toHaveAttribute('data-left', '1')
    await expect(tid(a, 'keys-notice')).toContainText('last key at this nonce')
    await expect(tid(a, 'keys-notice')).toContainText('After this, this browser can sign no other transaction at nonce 0.')
    await expect(tid(a, 'last-key-hold').locator('[data-s="rest"]')).toHaveText('Hold to sign and propose')
    await expect(tid(a, 'keys-notice')).toHaveCount(1)
    await expect(tid(a, 'sign-propose')).toHaveCount(0)
    // what decides right above the hold; how it goes on from here below it (#93)
    const hold = (await tid(a, 'last-key-hold').boundingBox())!
    expect((await tid(a, 'keys-notice').boundingBox())!.y).toBeLessThan(hold.y)
    expect((await tid(a, 'review-competes').boundingBox())!.y).toBeLessThan(hold.y)
    expect((await tid(a, 'review-how').boundingBox())!.y).toBeGreaterThan(hold.y)
    // let go early: nothing is signed
    await press(a, 'last-key-hold', 300)
    await a.waitForTimeout(500)
    await expect(tid(a, 'progress')).toHaveCount(0)
    await expect(tid(a, 'done')).toHaveCount(0)
    await press(a, 'last-key-hold', HOLD)
    await expect(tid(a, 'done')).toContainText('Proposed at nonce 0 and signed with your second one-time key', { timeout: 120_000 })
    const h2 = (await tid(a, 'done').getAttribute('data-hash')) as Hex
    expect(h2).not.toBe(h1)

    // no key left at nonce 0: neither Replace nor Reject, on either transaction
    for (const h of [h1, h2]) {
      await txPage(a, baseURL!, safe, h)
      await expect(tid(a, 'nonce-keys')).toHaveAttribute('data-left', '0', { timeout: 60_000 })
      await expect(tid(a, 'nonce-keys')).toContainText('it can sign no other transaction there')
      await expect(tid(a, 'replace')).toHaveCount(0)
      await expect(tid(a, 'reject')).toHaveCount(0)
    }
    // the other owner's transfer at nonce 0, proposed in both queues, which A hasn't signed: no
    // Confirm, nor a hold, and the keys' line in their place
    const fields = { to: BOB, value: String(parseEther('0.004')), operation: 0, safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: 0 }
    const ho = (await chain.hashOf(safe, BOB, parseEther('0.004'), '0x', 0, 0)) as Hex
    const theirSig = await other.sign({ hash: ho })
    await relayer.post(`/queue/${SEPOLIA}/api/v2/safes/${safe}/multisig-transactions/`, { ...fields, data: '0x', contractTransactionHash: ho, sender: other.address, signature: theirSig, origin: null })
    svc.add(safe, { ...fields, data: null }, ho).confirmations.push({ owner: other.address, signature: theirSig, signatureType: 'EOA', submissionDate: new Date().toISOString() })
    await txPage(a, baseURL!, safe, ho)
    await expect(tid(a, 'sig-count')).toHaveAttribute('data-valid', '1', { timeout: 60_000 })
    await expect(tid(a, 'nonce-keys')).toHaveAttribute('data-left', '0', { timeout: 60_000 })
    await expect(tid(a, 'nonce-keys')).toHaveText('This browser has no one-time keys left for nonce 0: it can sign no other transaction there.')
    // what comes next: the two transactions A signed there, linked
    await expect(tid(a, 'signed-at-nonce')).toBeVisible({ timeout: 60_000 })
    expect(((await tid(a, 'signed-at-nonce').getAttribute('data-hashes')) ?? '').split(' ').sort()).toEqual([h1, h2].map((h) => h.toLowerCase()).sort())
    await expect(tid(a, 'signed-at-link')).toHaveCount(2)
    // named by what they are (#93): A's transfer and its replacement
    expect((await tid(a, 'signed-at-link').allTextContents()).sort()).toEqual(['your transfer of 0.01 ETH', 'your transfer of 0.02 ETH'])
    await expect(tid(a, 'confirm')).toHaveCount(0)
    await expect(tid(a, 'last-key-hold')).toHaveCount(0)
    await expect(tid(a, 'reject')).toHaveCount(0)
    // a new transfer: nonce 0 isn't offered, the next free one is
    await a.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await tid(a, 'new-transfer').click()
    await expect(tid(a, 'nonce-choice')).toHaveValue('1', { timeout: 60_000 })
    await expect(tid(a, 'nonce-choice').locator('option[value="0"]')).toBeDisabled()
    // asked for nonce 0 anyway, the quote is refused before anything is signed
    await a.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/send/0`)
    await expect(tid(a, 'nonce-choice-error')).toContainText('it can sign no other transaction there', { timeout: 60_000 })
    await tid(a, 'to-input').fill(BOB)
    await tid(a, 'amount-input').fill('0.03')
    await tid(a, 'review').click()
    await expect(tid(a, 'error')).toContainText('used both its one-time keys for nonce 0', { timeout: 60_000 })
    await expect(tid(a, 'relayer-cost')).toHaveCount(0)

    // a copy of A from before the replacement: its log counts a key at nonce 0, and the stale-log
    // check finds the replacement's signature in the relayer's queue
    const ca = await browser.newContext({ storageState: copyA })
    const pa = await ca.newPage()
    await svc.install(pa)
    await txPage(pa, baseURL!, safe, h1)
    await expect(tid(pa, 'nonce-keys')).toHaveAttribute('data-left', '1', { timeout: 60_000 })
    await tid(pa, 'reject').click()
    await expect(tid(pa, 'keys-notice')).toHaveAttribute('data-left', '1')
    await expect(tid(pa, 'keys-notice')).toContainText('After this, this browser can sign no other transaction at nonce 0.')
    await expect(tid(pa, 'reject-sign')).toHaveCount(0)
    await expect(tid(pa, 'last-key-hold').locator('[data-s="rest"]')).toHaveText('Hold to sign the cancel')
    await press(pa, 'last-key-hold', HOLD)
    await expect(tid(pa, 'error')).toContainText('key log is out of date', { timeout: 120_000 })
    await expect(tid(pa, 'error')).toContainText('nonce 0')
    await ca.close()

    // browser B: the same words, slot 2, its own tree for the Safe
    const ctxB = await browser.newContext()
    const b = await page(ctxB, baseURL!, svc)
    expect(await haveWords(b, baseURL!, words)).toBe(owner)
    await pairHere(b, 2)
    await join(b, baseURL!, safe)
    // a first transfer of B's to BOB: the three signed transfers pending at nonce 0 pay BOB too
    await b.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/send`)
    await review(b, '0.001')
    // the pending transfers' note says enough: no first-transfer note beside it (#93)
    await expect(tid(b, 'recipient-pending')).toBeVisible()
    await expect(tid(b, 'first-time')).toHaveCount(0)
    await expect(tid(b, 'recipient-pending')).toHaveAttribute('data-n', '3')
    await expect(tid(b, 'recipient-pending')).toHaveAttribute('data-nonces', '0')
    await expect(tid(b, 'recipient-pending')).toContainText('each signed by a signer')
    await txPage(b, baseURL!, safe, ho)
    await expect(tid(b, 'nonce-keys')).toHaveAttribute('data-left', '2', { timeout: 60_000 })
    // the relayer's queue holds the owner's two proposals at nonce 0: no third
    await expect(tid(b, 'replace-room')).toContainText('2 proposals of yours at nonce 0')
    await expect(tid(b, 'replace')).toHaveCount(0)
    // Confirm, while the Reject panel is closed: its hold and the cancel's would both spend a key
    await expect(tid(b, 'confirm')).toBeVisible({ timeout: 60_000 })
    await tid(b, 'reject').click()
    await expect(tid(b, 'reject-panel')).toBeVisible()
    // a 2-of-2: until the cancel is executed, what it cancels can still be
    await expect(tid(b, 'reject-what')).toContainText('The cancel needs the signatures of 2 signers like any transaction: until it is executed, the pending one can still be.')
    await expect(tid(b, 'confirm')).toHaveCount(0)
    await expect(tid(b, 'keys-notice')).toHaveAttribute('data-left', '2')
    await expect(tid(b, 'keys-notice')).toContainText('Signing this uses one and leaves one.')
    await tid(b, 'reject-sign').click()
    await expect(tid(b, 'rejected')).toContainText('Proposed a cancel at nonce 0, signed with your first one-time key', { timeout: 120_000 })
    const hc = (await tid(b, 'rejected').getAttribute('data-hash')) as Hex
    await expect(tid(b, 'nonce-keys')).toHaveAttribute('data-left', '1', { timeout: 60_000 })

    // B's Confirm of the other owner's transfer at nonce 0 is its last key there: a hold, with the
    // line; then no Confirm is left
    await txPage(b, baseURL!, safe, ho)
    await expect(tid(b, 'nonce-keys')).toHaveAttribute('data-left', '1', { timeout: 60_000 })
    await expect(tid(b, 'nonce-keys')).toContainText('it can sign one more transaction there, and no other after that.')
    // it competes with the cancel B signed there (#75)
    await expect(tid(b, 'competes-line')).toHaveAttribute('data-hashes', hc.toLowerCase(), { timeout: 60_000 })
    await expect(tid(b, 'signed-at-link')).toHaveText('your cancel', { timeout: 60_000 })
    await expect(tid(b, 'last-key-hold').locator('[data-s="rest"]')).toHaveText('Hold to confirm')
    await expect(tid(b, 'confirm')).toHaveCount(0)
    await press(b, 'last-key-hold', 300)
    await b.waitForTimeout(500)
    await expect(tid(b, 'done')).toHaveCount(0)
    await press(b, 'last-key-hold', HOLD)
    await expect(tid(b, 'done')).toContainText('Confirmed with your second and last one-time key for this nonce.', { timeout: 120_000 })
    await expect(tid(b, 'nonce-keys')).toHaveAttribute('data-left', '0', { timeout: 60_000 })
    await expect(tid(b, 'last-key-hold')).toHaveCount(0)
    await expect(tid(b, 'confirm')).toHaveCount(0)

    // A, with B's signatures at nonce 0 in the queue: still none of its own left there, and the
    // cancel counts the owner already
    await txPage(a, baseURL!, safe, hc)
    await expect(tid(a, 'sig-count')).toHaveAttribute('data-valid', '1', { timeout: 60_000 })
    await expect(tid(a, 'nonce-keys')).toHaveAttribute('data-left', '0')
    await expect(tid(a, 'confirm')).toHaveCount(0)
    // and its stale-log check passes: A signs at nonce 1
    await a.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await tid(a, 'new-transfer').click()
    await expect(tid(a, 'nonce-choice')).toHaveValue('1', { timeout: 60_000 })
    await review(a, '0.003')
    await expect(tid(a, 'relayer-cost')).toHaveAttribute('data-nonce', '1')
    await tid(a, 'sign-propose').click()
    await expect(tid(a, 'done')).toContainText('Proposed at nonce 1 and signed with your first one-time key', { timeout: 120_000 })

    // the ordinary key confirms the cancel; B hands it to the relayer, which uses nonce 0 up
    svc.txs.get(hc.toLowerCase())!.confirmations.push({ owner: other.address, signature: await other.sign({ hash: hc }), signatureType: 'EOA', submissionDate: new Date().toISOString() })
    // the queue marks both fully signed transactions at nonce 0: the cancel pays the relayer, the
    // other owner's transfer doesn't
    await b.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/waiting`)
    const entry = (h: Hex) => b.locator(`[data-testid="queue-item"][data-hash="${h}" i]`)
    await expect(entry(hc).getByTestId('queue-ready')).toHaveAttribute('data-state', 'send', { timeout: 60_000 })
    await expect(entry(ho).getByTestId('queue-ready')).toHaveAttribute('data-state', 'no-relayer')
    await expect(entry(h1).getByTestId('queue-count')).toHaveAttribute('data-valid', '1')
    await expect(entry(h1).getByTestId('queue-ready')).toHaveCount(0)
    await txPage(b, baseURL!, safe, hc)
    await expect(tid(b, 'sig-count')).toHaveAttribute('data-valid', '2', { timeout: 60_000 })
    await tid(b, 'execute').click()
    await expect(tid(b, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })
    expect(await chain.nonceOf(safe)).toBe(1)
    await txPage(a, baseURL!, safe, h1)
    await expect(tid(a, 'nonce-used')).toBeVisible({ timeout: 60_000 })
    await expect(tid(a, 'nonce-keys')).toHaveCount(0)
    await expect(tid(a, 'replace')).toHaveCount(0)
    // A's key tree counts from the Safe's nonce on
    await a.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await expect(tid(a, 'tree-state')).toContainText('nonces left for this browser on this Safe (nonces 1 to ', { timeout: 60_000 })
    for (const c of [ctxA, ctxB]) await c.close()
  })
})
