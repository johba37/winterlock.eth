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
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { type Page, expect, test } from '@playwright/test'
import { type Address, type Hex, parseEther, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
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
    t1.confirmations.push({ owner: alice.address, signature: await alice.sign({ hash: h1 }), signatureType: 'EOA', submissionDate: new Date().toISOString() })
    await relayerLies(p, relayer.url, { ...structuredClone(t1), value: String(parseEther('0.02')) })

    // the queue: the fields that hash, 1 of 2
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    const one = p.locator(`[data-testid="queue-item"][data-hash="${h1}"]`)
    await expect(one.getByTestId('queue-count')).toHaveAttribute('data-valid', '1', { timeout: 60_000 })
    await expect(one.getByTestId('queue-hash-differs')).toHaveCount(0)
    await expect(one).toContainText('0.01')
    await expect(one).not.toContainText('0.02')

    // its screen: shown, counted, and this browser confirms it
    await one.click()
    await expect(tid(p, 'sig-count')).toHaveAttribute('data-valid', '1', { timeout: 60_000 })
    await expect(tid(p, 'hash-differs')).toHaveCount(0)
    await expect(tid(p, 'tx')).not.toContainText('0.02')
    await tid(p, 'confirm').click()
    await expect(tid(p, 'done')).toHaveAttribute('data-state', 'confirmed', { timeout: 120_000 })
    await expect(tid(p, 'done')).toHaveAttribute('data-key', 'first')
    await expect(tid(p, 'sig-count')).toHaveAttribute('data-valid', '2', { timeout: 60_000 })

    // made up at Safe's service: nonce 5 with a stranger's signature under the ordinary key's name,
    // and fields under another hash at nonce 1
    const h5 = (await chain.hashOf(safe, BOB, parseEther('0.005'), '0x', 0, 5)) as Hex
    const t5 = svc.add(safe, { ...fields, value: String(parseEther('0.005')), nonce: 5 }, h5)
    t5.confirmations.push({ owner: alice.address, signature: await stranger.sign({ hash: h5 }), signatureType: 'EOA', submissionDate: new Date().toISOString() })
    const hx = toHex(crypto.getRandomValues(new Uint8Array(32)))
    svc.add(safe, { ...fields, value: String(parseEther('0.003')), nonce: 1 }, hx)

    // a new transfer: nonce 0 (open) or 1 (the next free one), nothing at 5 or 6
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await expect(p.locator(`[data-testid="queue-item"][data-hash="${h5}"]`).getByTestId('queue-count')).toHaveAttribute('data-valid', '0', { timeout: 60_000 })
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
    await expect(tid(p, 'nonce-keys')).toHaveAttribute('data-left', '2', { timeout: 60_000 })
    await expect(tid(p, 'reject')).toHaveCount(0)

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
    await expect(hold).toHaveText('Hold to sign the cancel')
    await hold.scrollIntoViewIfNeeded()
    const box = (await hold.boundingBox())!
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await p.mouse.down()
    await p.waitForTimeout(HOLD)
    await p.mouse.up()
    await expect(tid(p, 'rejected')).toHaveAttribute('data-state', 'proposed', { timeout: 120_000 })
    await expect(tid(p, 'rejected')).toHaveAttribute('data-nonce', '0')
    await expect(tid(p, 'rejected')).toHaveAttribute('data-key', 'second')
    expect((await tid(p, 'rejected').getAttribute('data-hash'))?.toLowerCase()).not.toBe(hp.toLowerCase())
    await context.close()
  })
})
