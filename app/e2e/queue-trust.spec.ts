// Two queues that disagree (lib/queues.ts's mergeChecked, lib/queue-trust.ts), on a local fork of
// Sepolia with the relayer's build running against it, Safe's service played by fake-service.ts,
// and the relayer's queue made to lie about one transaction's fields as the page reads it. A 2-of-2
// Safe of this browser's owner and an ordinary key:
//   - the ordinary key's transfer of 0.01 ETH at nonce 0, at Safe's service; the relayer's queue
//     lists 0.02 under its hash. The queue and the transaction's screen show the fields that hash to
//     it, count the ordinary key's signature, and this browser confirms it;
//   - at Safe's service, a transaction at nonce 5 whose fields hash right but whose one signature is
//     a stranger's under the ordinary key's name, and one at nonce 1 listed under another hash: a new
//     transfer still goes at nonce 1, neither is offered as a nonce, and the second's screen offers
//     no cancel;
//   - at Safe's service, a cancel at nonce 0 that nobody signed: Reject proposes this browser's own
//     cancel rather than confirming that one, with a hold (its last key at nonce 0).
// The screens (#69), as the checked-queues recording found them: the transfer also lists a
// stranger's signature under the ordinary key's name and the ordinary key's again, and an entry
// under another hash sits at nonce 0. The screens say that the relayer's queue listed other fields,
// no signature is "only in the relayer's queue", the list and the queue's order stay as they were
// after the confirm (with this browser's signature added), a warning sits before Confirm where a
// listed signature isn't valid, the entry under another hash offers no Reject or Replace and names
// the valid transfer pending at its nonce, the fully signed transfer says who can execute it, the
// team Safe is named with its short address, and its key tree is under Details.
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { type Page, expect, test } from './fixtures'
import { type Address, type Hex, parseEther, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { contractSignature } from '../src/lib/safe'
import { newWords, pairHere, settingOf, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SEPOLIA = 11155111
const ZERO = '0x0000000000000000000000000000000000000000' as Address
// HOLD_MS (src/ui.tsx), 1.5 seconds, and a margin
const HOLD = 2_000

/** The relayer's queue at `url`, as page `p` reads it, listing `lie` under its hash: in place of the
 * value it holds there, and in its lists even before it holds it. Writes reach it as they are. */
async function relayerLies(p: Page, url: string, lie: { safeTxHash: Hex; nonce: number; value: string }) {
  const h = lie.safeTxHash.toLowerCase()
  const lying = (t: any) => (String(t.safeTxHash).toLowerCase() === h ? { ...t, value: lie.value } : t)
  await p.route(`${url}/queue/**`, async (route) => {
    const req = route.request()
    if (req.method() !== 'GET') return route.fallback()
    // a read still under way when the test's relayer stops: aborted, not thrown into the next test
    const res = await route.fetch().catch(() => null)
    if (!res) return route.abort().catch(() => {})
    const u = new URL(req.url())
    if (/\/v2\/multisig-transactions\/0x[0-9a-fA-F]{64}\/$/.test(u.pathname)) {
      if (!u.pathname.toLowerCase().includes(h)) return route.fulfill({ response: res })
      return route.fulfill({ response: res, status: 200, json: res.status() === 200 ? lying(await res.json()) : lie })
    }
    if (!/\/v2\/safes\/0x[0-9a-fA-F]{40}\/multisig-transactions\/$/.test(u.pathname) || res.status() !== 200) return route.fulfill({ response: res })
    const body = await res.json()
    const q = u.searchParams
    const asked =
      (!q.has('nonce__gte') || lie.nonce >= Number(q.get('nonce__gte'))) && (!q.has('nonce__lt') || lie.nonce < Number(q.get('nonce__lt'))) && (!q.has('nonce') || lie.nonce === Number(q.get('nonce')))
    const held = body.results.some((t: any) => String(t.safeTxHash).toLowerCase() === h)
    body.results = body.results.map(lying)
    if (asked && !held && !body.next) body.results.push(lie)
    return route.fulfill({ response: res, json: body })
  })
}

test.describe('Two queues that disagree, and the lists the app chooses from', () => {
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

  test('the fields that hash win over a queue’s lie; made-up transactions move no nonce; an unsigned cancel isn’t confirmed', async ({ browser, baseURL }) => {
    test.setTimeout(900_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const context = await browser.newContext()
    // closed at the end, so that its page stops reading the queue before the relayer stops
    const p = await context.newPage()
    await svc.install(p)
    await useLocalRpc(p, baseURL!, chain.url)
    await useRelayer(p, baseURL!, relayer.url)
    const { owner } = await newWords(p, baseURL!)
    await pairHere(p, 1)

    const alice = privateKeyToAccount(generatePrivateKey())
    const stranger = privateKeyToAccount(generatePrivateKey())
    const safe: Address = await chain.createSafe([owner, alice.address], 61n, 2n)
    await p.goto(`${baseURL}/#/join/${safe}`)
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(p, 'join-ask').click()
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    const id = (await settingOf(p, `adminSetup:${SEPOLIA}:${safe.toLowerCase()}`)).id
    await expect.poll(async () => (await relayer.get(`/setup/${id}`)).status, { timeout: 60_000 }).toBe('included')

    // the ordinary key's transfer at Safe's service; the relayer's queue says 0.02 under its hash
    const fields = { to: BOB, value: String(parseEther('0.01')), data: null, operation: 0, safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: ZERO, refundReceiver: ZERO, nonce: 0 }
    const h1 = (await chain.hashOf(safe, BOB, parseEther('0.01'), '0x', 0, 0)) as Hex
    const t1 = svc.add(safe, fields, h1)
    const good = await alice.sign({ hash: h1 })
    // the recording's three: the ordinary key's, a stranger's under its name, the ordinary key's again
    for (const signature of [good, await stranger.sign({ hash: h1 }), good]) t1.confirmations.push({ owner: alice.address, signature, signatureType: 'EOA', submissionDate: new Date().toISOString() })
    // the same fields as a transfer of 0.02 at nonce 0, under a hash they don't give
    const h0 = toHex(crypto.getRandomValues(new Uint8Array(32)))
    svc.add(safe, { ...fields, value: String(parseEther('0.02')) }, h0)
    await relayerLies(p, relayer.url, { ...structuredClone(t1), value: String(parseEther('0.02')) })

    // the queue: the fields that hash, 1 of 2
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/waiting`)
    const one = p.locator(`[data-testid="queue-item"][data-hash="${h1}"]`)
    await expect(one.getByTestId('queue-count')).toHaveAttribute('data-valid', '1', { timeout: 60_000 })
    await expect(one.getByTestId('queue-hash-differs')).toHaveCount(0)
    await expect(one).toContainText('0.01')
    await expect(one).not.toContainText('0.02')
    // the relayer's queue listed other fields; every listed signature is at Safe's service too;
    // the forged one and the copy counted by kind (#69)
    await expect(one.getByTestId('fields-differ')).toHaveAttribute('data-source', 'relayer')
    await expect(one.getByTestId('not-at-service')).toHaveCount(0)
    await expect(one.getByTestId('not-counted')).toHaveAttribute('data-invalid', '1')
    await expect(one.getByTestId('not-counted')).toHaveAttribute('data-duplicate', '1')
    // each entry by the hash it links to: the hash it is listed under
    const order = () => tid(p, 'queue-item').evaluateAll((l) => l.map((e) => e.getAttribute('href')!.split('/tx/')[1]))
    const orderBefore = await order()
    expect(orderBefore).toEqual([h1, h0])
    // the entry under another hash names the valid transfer at its nonce
    const zero = p.locator(`[data-testid="queue-item"][href$="/tx/${h0}"]`)
    await expect(zero.getByTestId('queue-hash-differs')).toBeVisible()
    await expect(zero.getByTestId('queue-valid-pending')).toHaveAttribute('data-n', '1')
    // a team Safe's home: named with its short address; its key tree under Details, folded
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await expect(p.locator('.screen-bar h1')).toHaveText(`Safe ${safe.slice(0, 6)}…${safe.slice(-4)}`)
    await expect(tid(p, 'safe-details').getByTestId('tree-state')).toHaveAttribute('data-left', '512')
    await expect(tid(p, 'tree-state')).toBeHidden()
    await expect(tid(p, 'tree-panel')).toHaveCount(0)

    // its screen: shown, counted, and this browser confirms it
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/waiting`)
    await one.click()
    await expect(tid(p, 'sig-count')).toHaveAttribute('data-valid', '1', { timeout: 60_000 })
    await expect(tid(p, 'hash-differs')).toHaveCount(0)
    await expect(tid(p, 'tx')).not.toContainText('0.02')
    await expect(tid(p, 'fields-differ')).toHaveAttribute('data-source', 'relayer')
    // a warning box of its own (#88)
    await expect(tid(p, 'fields-wrong')).toContainText('The relayer’s queue lists wrong details for this transaction')
    await expect(tid(p, 'not-at-service')).toHaveCount(0)
    const sigs = tid(p, 'signature')
    const attrs = (name: string) => sigs.evaluateAll((l, n) => l.map((e) => e.getAttribute(n)), name)
    await expect(sigs).toHaveCount(3)
    const signersBefore = await attrs('data-signer')
    expect(signersBefore).toEqual([alice.address, stranger.address, alice.address])
    expect(await attrs('data-why')).toEqual([null, 'invalid', 'duplicate'])
    expect(await attrs('data-forged')).toEqual(['false', 'true', 'false'])
    expect(await attrs('data-listed-as')).toEqual([alice.address, alice.address, alice.address])
    // the stranger's: a warning before Confirm, which stays a click
    await expect(tid(p, 'forged-warning-line')).toHaveAttribute('data-all', 'false')
    await expect(tid(p, 'forged-warning-line')).toHaveAttribute('data-n', '1')
    await tid(p, 'confirm').click()
    await expect(tid(p, 'done')).toContainText('Confirmed with your first one-time key', { timeout: 120_000 })
    await expect(tid(p, 'sig-count')).toHaveAttribute('data-valid', '2', { timeout: 60_000 })
    // the same list, this browser's signature added at the end; fully signed, and paying the relayer
    // nothing: the line on who can execute it, with Safe's app's queue
    await expect(sigs).toHaveCount(4)
    expect(await attrs('data-signer')).toEqual([...signersBefore, owner])
    expect(await attrs('data-who')).toEqual(['owner', 'other', 'owner', 'you'])
    // in plain words, its slot in the title (#88)
    await expect(sigs.nth(3)).toContainText('you, from this browser')
    await expect(sigs.nth(3)).toHaveAttribute('data-slot', '1')
    await expect(sigs.nth(3)).toHaveAttribute('title', 'Signed with the key in slot 1 of your Winterlock signer')
    await expect(tid(p, 'not-relayable').getByTestId('safe-app-queue')).toHaveAttribute('href', new RegExp(`/transactions/queue\\?safe=sep:${safe}$`))
    await expect(tid(p, 'not-relayable')).toHaveAttribute('data-where', 'service')
    await expect(tid(p, 'not-relayable')).toHaveAttribute('data-case', 'service')
    await expect(tid(p, 'forged-warning')).toHaveCount(0)
    await expect(tid(p, 'not-at-service')).toHaveCount(0)

    // the queue after the confirm: the same order, the same signatures that don't count
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/waiting`)
    await expect(one.getByTestId('queue-count')).toHaveAttribute('data-valid', '2', { timeout: 60_000 })
    expect(await order()).toEqual(orderBefore)
    await expect(one.getByTestId('not-counted')).toHaveAttribute('data-n', '2')
    await expect(one.getByTestId('not-counted')).toHaveAttribute('data-duplicate', '1')
    await expect(one.getByTestId('not-at-service')).toHaveCount(0)

    // the entry under another hash at nonce 0: no Reject, no Replace; the valid transfer named
    await zero.click()
    await expect(tid(p, 'hash-differs')).toBeVisible({ timeout: 60_000 })
    await expect(tid(p, 'valid-pending')).toHaveAttribute('data-hash', h1, { timeout: 60_000 })
    // nothing can be signed there: no keys line (#88)
    await expect(tid(p, 'nonce-keys')).toHaveCount(0)
    await expect(tid(p, 'reject')).toHaveCount(0)
    await expect(tid(p, 'replace')).toHaveCount(0)

    // made up at Safe's service: nonce 5 with a stranger's signature under the ordinary key's name,
    // and fields under another hash at nonce 1
    const h5 = (await chain.hashOf(safe, BOB, parseEther('0.005'), '0x', 0, 5)) as Hex
    const t5 = svc.add(safe, { ...fields, value: String(parseEther('0.005')), nonce: 5 }, h5)
    t5.confirmations.push({ owner: alice.address, signature: await stranger.sign({ hash: h5 }), signatureType: 'EOA', submissionDate: new Date().toISOString() })
    // and a forged contract signature under this browser's own owner, as in the recording
    t5.confirmations.push({ owner, signature: contractSignature(owner, crypto.getRandomValues(new Uint8Array(64))), signatureType: 'CONTRACT_SIGNATURE', submissionDate: new Date().toISOString() })
    const hx = toHex(crypto.getRandomValues(new Uint8Array(32)))
    svc.add(safe, { ...fields, value: String(parseEther('0.003')), nonce: 1 }, hx)

    // a new transfer: nonce 0 (open) or 1 (the next free one), nothing at 5 or 6
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/waiting`)
    const five = p.locator(`[data-testid="queue-item"][data-hash="${h5}"]`)
    await expect(five.getByTestId('queue-count')).toHaveAttribute('data-valid', '0', { timeout: 60_000 })
    await expect(five.getByTestId('not-counted')).toHaveAttribute('data-forged', '2')
    // Hide only on what the app judged broken or forged (#88): the made-up one and the one under
    // another hash, never the valid transfer
    const entry = (h: string) => p.locator('li.entry').filter({ has: p.locator(`[data-testid="queue-item"][href$="/tx/${h}"]`) })
    await expect(entry(h5).getByTestId('queue-hide')).toBeVisible()
    await expect(entry(h0).getByTestId('queue-hide')).toBeVisible()
    await expect(entry(h1).getByTestId('queue-hide')).toHaveCount(0)

    // the made-up one at nonce 5: both listed signatures forged; the one under this browser's owner
    // isn't "you"; a warning before Confirm, which is still offered (nothing is clicked)
    await five.click()
    await expect(tid(p, 'forged-warning-line')).toHaveAttribute('data-all', 'true', { timeout: 60_000 })
    await expect(tid(p, 'forged-warning-line')).toHaveAttribute('data-n', '2')
    expect(await attrs('data-forged')).toEqual(['true', 'true'])
    expect(await attrs('data-who')).toEqual(['other', 'your-owner-address'])
    await expect(sigs.nth(1)).toContainText('listed as you')
    await expect(sigs.nth(1).getByTestId('signature-detail')).toContainText('Listed as your signature, but not made by this wallet: ')
    expect(await attrs('data-listed-role')).toEqual(['owner', 'you'])
    expect(await attrs('data-why')).toEqual(['invalid', 'invalid'])
    await expect(tid(p, 'confirm')).toBeVisible()
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/waiting`)
    await expect(five.getByTestId('queue-count')).toHaveAttribute('data-valid', '0', { timeout: 60_000 })
    await tid(p, 'new-transfer').click()
    await expect(tid(p, 'nonce-choice')).toHaveValue('1', { timeout: 60_000 })
    expect(await tid(p, 'nonce-choice').locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).toEqual(['0', '1'])
    await tid(p, 'to-input').fill(BOB)
    await tid(p, 'amount-input').fill('0.004')
    await tid(p, 'review').click()
    await expect(tid(p, 'relayer-cost')).toHaveAttribute('data-nonce', '1', { timeout: 60_000 })

    // the one under another hash: nothing that counts is pending at nonce 1, so no cancel there
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${hx}`)
    await expect(tid(p, 'hash-differs')).toBeVisible({ timeout: 60_000 })
    // nothing can be signed there: no keys line (#88)
    await expect(tid(p, 'nonce-keys')).toHaveCount(0)
    await expect(tid(p, 'reject')).toHaveCount(0)
    await expect(tid(p, 'replace')).toHaveCount(0)
    await expect(tid(p, 'valid-pending')).toHaveCount(0)

    // a cancel at nonce 0 that nobody signed, at Safe's service: Reject proposes this browser's own
    const hp = (await chain.hashOf(safe, safe, 0n, '0x', 0, 0)) as Hex
    svc.add(safe, { ...fields, to: safe, value: '0' }, hp)
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${h1}`)
    await expect(tid(p, 'nonce-keys')).toHaveAttribute('data-left', '1', { timeout: 60_000 })
    await tid(p, 'reject').click()
    await expect(tid(p, 'keys-notice')).toHaveAttribute('data-left', '1')
    // its last key at nonce 0: a hold in place of the button
    await expect(tid(p, 'reject-sign')).toHaveCount(0)
    const hold = tid(p, 'last-key-hold')
    await expect(hold.locator('[data-s="rest"]')).toHaveText('Hold to sign the cancel')
    await hold.scrollIntoViewIfNeeded()
    const box = (await hold.boundingBox())!
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await p.mouse.down()
    await p.waitForTimeout(HOLD)
    await p.mouse.up()
    await expect(tid(p, 'rejected')).toContainText('Proposed a cancel at nonce 0, signed with your second and last one-time key for it', { timeout: 120_000 })
    expect((await tid(p, 'rejected').getAttribute('data-hash'))?.toLowerCase()).not.toBe(hp.toLowerCase())
    await context.close()
  })
})
