// Two browsers with the same 12 words (#28), on a local fork of Sepolia with the relayer's build
// running against it. The admin key signs at most one operation per number, and the admin key in a
// browser keeps no list of its own: each browser hands its answer to the relayer at once, and reads
// the relayer's list before it picks a number.
// - A second browser paired after the first, before the first has joined a Safe, asks for
//   operation 2 (slot 2), and joins a Safe with the first one's operation 1 from the relayer.
// - Two browsers at the same moment both ask for operation 1; the second to hand its answer in is
//   told so, pairs again as operation 2, and both join one Safe.
// - One browser takes the other's key out of its slot (#39): the relayer sends the operation at
//   once, the emptied browser shows it is removed, and its Safe screen signs nothing.
// - An emptying whose hand-in failed: "Send them now" hands it in, then the relayer sends it; a
//   later operation's hand-in carries an earlier one the relayer lacks.
// - A pairing the relayer hasn't taken writes no device record and waits; another browser's
//   operation under its number, and it pairs under the next.
// - All three slots full: a fourth browser replaces the key in slot 2, sent at once the same way.
// - One browser's key in two slots (#67), as a compromised browser's request puts it there: each
//   browser's list shows the keys and marks the two slots; emptying one says the key is still in the
//   other, and offers its emptying.
// - The phone keeps a log: a second browser's request under a number it signed another operation
//   for is refused; the phone shows that answer again, the second browser shows what it does to the
//   owner as it is now, hands it in once confirmed, and pairs under the next number.
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com) and the relayer's
// build.

import { type Browser, type Page, expect, test } from './fixtures'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as joinPath } from 'node:path'
import { type Address, getAddress } from 'viem'
import { deviceRecord, havePhone, haveWords, newAdminSeed, newWords, paste, phone, phoneWithLog, tid, useRelayer } from './admin'
import { LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SEPOLIA = 11155111

test.describe('AdminOwner: two browsers, one admin key', () => {
  // Each test creates its own wallets. Playwright starts a separate chain and relayer per worker.
  if (process.env.WINTERLOCK_REGRESSION) test.describe.configure({ mode: 'parallel' })

  const chain = new LocalChain()
  const relayer = new TestRelayer()

  test.beforeAll(async () => {
    test.skip(!FORK || !haveRelayerBuild(), 'needs E2E_FORK_URL and the relayer’s build')
    await chain.fork(FORK!)
    // the file's runs together pay for more setups than the relayer's 20 a day
    await relayer.start(chain, { RELAYER_SETUPS_PER_DAY: '100' })
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  /** A browser with the fork's RPC and this run's relayer, before any setup. */
  async function fresh(browser: Browser, baseURL: string): Promise<Page> {
    const p = await (await browser.newContext()).newPage()
    await useLocalRpc(p, baseURL, chain.url)
    await useRelayer(p, baseURL, relayer.url)
    return p
  }

  /** On to the pairing: the operation it asks for. */
  async function toPairing(p: Page, number: number, slot: number) {
    await tid(p, 'key-next').click()
    await expect(tid(p, 'browser-sign-panel')).toBeVisible({ timeout: 120_000 })
    await expect(tid(p, 'browser-sign-panel')).toContainText(`Operation ${number}: slot ${slot} holds this browser’s key`)
    await expect(tid(p, 'pair-one-at-a-time')).toBeVisible()
    await expect(tid(p, 'relayer-unread')).toHaveCount(0)
  }

  async function signHere(p: Page) {
    await tid(p, 'browser-sign').click()
    await expect(tid(p, 'admin-home')).toBeVisible({ timeout: 120_000 })
  }

  /** The trial path, 12 words made in this browser: the pairing is signed at once, the first time,
   * with one line saying so and no button; then the home. */
  async function pairedAtOnce(p: Page, number: number, slot: number) {
    await tid(p, 'key-next').click()
    await expect(tid(p, 'pair-auto').or(tid(p, 'admin-home')).first()).toBeVisible({ timeout: 120_000 })
    await expect(tid(p, 'admin-home')).toBeVisible({ timeout: 120_000 })
    const d = await deviceRecord(p)
    expect([d.slot, d.setting]).toEqual([slot, number])
  }

  /** Joins `safe`. The relayer sets up one owner and Safe at a time: while the other browser's
   * setup isn't yet included as far as it has seen (it looks every few seconds), the member asks again. */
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
  }

  /** An operation `number` that sets `key` into `slot` (empty), signed by the admin key in this
   * browser, planned on the owner as it is now, kept answered in its list and handed to the relayer,
   * not sent: what a compromised browser's request gets signed (#67). It goes on with the next
   * operation sent (the relayer sends an owner's operations three times a day). The app's own
   * modules, as the development server serves them. */
  async function signedSet(p: Page, owner: Address, number: number, slot: number, key: { verifier: string; key: string }) {
    const { adminSeed, firstAdmin } = await deviceRecord(p)
    await p.evaluate(
      async (a) => {
        const { requestText, requestCbor, readAnswer } = await import('/src/lib/admin.ts' as string)
        const { core, memberSession } = await import('/src/core/client.ts' as string)
        const { putOp } = await import('/src/lib/db.ts' as string)
        const { handInUnsent, ownerBelow } = await import('/src/lib/admin-apply.ts' as string)
        const { chainById } = await import('/src/lib/chains.ts' as string)
        const db = await new Promise<IDBDatabase>((res) => {
          const r = indexedDB.open('winterlock')
          r.onsuccess = () => res(r.result)
        })
        // the owner below the number, which the record keeps: the hand-in sends it only on that owner
        const basis = await ownerBelow({ db, core: core() }, a.checksummed, a.firstAdmin, a.number)
        if (!basis) throw new Error(`the owner below ${a.number} isn't read`)
        const op = { kind: 'set', slot: a.slot, was: null, key: a.key }
        const request = await requestText(a.owner, a.number, op)
        const s = memberSession()
        let cbor: Uint8Array
        try {
          await s.call('fromAdminSeed', { seed: new Uint8Array((a.seed.slice(2).match(/../g) ?? []).map((x: string) => parseInt(x, 16))) })
          cbor = await s.call('adminSign', { request: await requestCbor(request) })
        } finally {
          s.end()
        }
        const call = (await readAnswer(cbor)).call()
        await putOp(db, { owner: a.owner, number: a.number, op, request, basis, signer: call.signer, call: call.call, at: Date.now() })
        await handInUnsent({ db, core: core() }, a.checksummed, a.firstAdmin, chainById(a.chain))
        db.close()
      },
      { owner: owner.toLowerCase(), checksummed: owner, number, slot, key, seed: adminSeed as string, firstAdmin, chain: SEPOLIA },
    )
  }

  /** The key a browser's pairing put into its slot, as its list keeps the operation. */
  function pairedKey(p: Page, owner: Address, number: number): Promise<{ verifier: string; key: string }> {
    return p.evaluate(
      async (a) => {
        const db = await new Promise<IDBDatabase>((res) => {
          const r = indexedDB.open('winterlock')
          r.onsuccess = () => res(r.result)
        })
        const rec = await new Promise<any>((res) => {
          const g = db.transaction('ops', 'readonly').objectStore('ops').get([a.owner, a.number])
          g.onsuccess = () => res(g.result)
        })
        db.close()
        return rec.op.key
      },
      { owner: owner.toLowerCase(), number },
    )
  }

  /** The owner's list at the relayer: numbers. */
  const listed = async (owner: Address) => ((await relayer.get(`/admin-operations/${owner}`)).operations as { number: number }[]).map((o) => o.number)

  test('a second browser before the first has joined a Safe: operation 2, and it joins', async ({ browser, baseURL }) => {
    const p1 = await fresh(browser, baseURL!)
    const { words, owner } = await newWords(p1, baseURL!)
    await pairedAtOnce(p1, 1, 1)
    expect(await listed(owner)).toEqual([1])

    const p2 = await fresh(browser, baseURL!)
    expect(await haveWords(p2, baseURL!, words)).toBe(owner)
    await toPairing(p2, 2, 2)
    await signHere(p2)
    expect(await listed(owner)).toEqual([1, 2])
    const d2 = await deviceRecord(p2)
    expect([d2.slot, d2.setting]).toEqual([2, 2])

    // the second joins first: operation 1 comes from the relayer's list
    const safe = await chain.createSafe([owner], 28n)
    await join(p2, baseURL!, safe)
    await join(p1, baseURL!, safe)
  })

  test('two browsers at the same moment: the second is told, pairs again as 2, and both join', async ({ browser, baseURL }) => {
    const p1 = await fresh(browser, baseURL!)
    const { words, owner } = await newWords(p1, baseURL!)
    const p2 = await fresh(browser, baseURL!)
    expect(await haveWords(p2, baseURL!, words)).toBe(owner)
    // both read an empty list: both ask for operation 1. The second's words were moved there, so it
    // waits for its button; the first, with its words made there, signs at once
    await toPairing(p2, 1, 1)
    await pairedAtOnce(p1, 1, 1)
    await tid(p2, 'browser-sign').click()
    await expect(tid(p2, 'pair-clash')).toContainText('Operation 1 of your owner is another operation at the relayer.')
    await expect(tid(p2, 'pair-clash')).toContainText('This browser’s operation 1 is never used.')
    expect(await listed(owner)).toEqual([1])
    await tid(p2, 'pair-again').click()
    await expect(tid(p2, 'browser-sign-panel')).toContainText('Operation 2: slot 2 holds this browser’s key', { timeout: 120_000 })
    await signHere(p2)
    expect(await listed(owner)).toEqual([1, 2])
    const [d1, d2] = [await deviceRecord(p1), await deviceRecord(p2)]
    expect([d1.slot, d1.setting, d2.slot, d2.setting]).toEqual([1, 1, 2, 2])
    expect(getAddress(d2.owner)).toBe(owner)

    const safe = await chain.createSafe([owner], 29n)
    await join(p2, baseURL!, safe)
    await join(p1, baseURL!, safe)
  })

  test('one browser takes the other’s key out: sent at once, and the other signs nothing (#39)', async ({ browser, baseURL }) => {
    test.setTimeout(600_000)
    const p1 = await fresh(browser, baseURL!)
    const { words, owner } = await newWords(p1, baseURL!)
    await pairedAtOnce(p1, 1, 1)
    const p2 = await fresh(browser, baseURL!)
    expect(await haveWords(p2, baseURL!, words)).toBe(owner)
    await toPairing(p2, 2, 2)
    await signHere(p2)
    const safe = await chain.createSafe([owner], 30n)
    await join(p1, baseURL!, safe)
    await join(p2, baseURL!, safe)

    // the first browser's home: its slot, the other's, and an empty one
    await p1.goto(`${baseURL}/#/owner`)
    await expect(tid(p1, 'slot-1')).toHaveAttribute('data-holds', 'this', { timeout: 60_000 })
    await expect(tid(p1, 'slot-2')).toHaveAttribute('data-holds', 'other')
    await expect(tid(p1, 'slot-3')).toHaveAttribute('data-holds', 'empty')
    await expect(tid(p1, 'empty-slot-1')).toHaveCount(0)
    await tid(p1, 'empty-slot-2').click()
    await expect(tid(p1, 'empty-warning')).toContainText('stops signing for every Safe your owner is in, on every chain', { timeout: 60_000 })
    await expect(tid(p1, 'empty-admin-key')).toBeVisible()
    await expect(tid(p1, 'browser-sign-panel')).toContainText('Operation 3: slot 2 is emptied')
    await tid(p1, 'browser-sign').click()
    // handed in, and sent by the relayer at once
    await expect(tid(p1, `apply-${SEPOLIA}`)).toHaveAttribute('data-status', 'applied', { timeout: 300_000 })
    await expect(tid(p1, 'empty-done')).toBeVisible()
    expect(await listed(owner)).toEqual([1, 2, 3])
    await p1.goto(`${baseURL}/#/owner`)
    await expect(tid(p1, 'slot-2')).toHaveAttribute('data-holds', 'empty', { timeout: 60_000 })
    await expect(tid(p1, 'slot-2')).toHaveAttribute('data-applied', 'yes')
    await expect(tid(p1, `chain-${SEPOLIA}-status`)).toHaveAttribute('data-status', 'active')

    // the emptied browser: removed on the chain, and its Safe screen signs nothing
    await p2.goto(`${baseURL}/#/owner`)
    await expect(tid(p2, `chain-${SEPOLIA}-status`)).toHaveAttribute('data-status', 'removed', { timeout: 60_000 })
    await expect(tid(p2, 'slot-2')).toHaveAttribute('data-holds', 'empty')
    await p2.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await expect(tid(p2, 'chain-problem')).toContainText('no longer holds this browser’s key', { timeout: 60_000 })
    await expect(tid(p2, 'new-transfer')).toBeDisabled()
  })

  test('a hand-in that failed: “Send them now” hands it in and sends it; a later operation carries what lies below it', async ({ browser, baseURL }) => {
    test.setTimeout(600_000)
    const handIn = `${relayer.url}/admin-operations`
    const p1 = await fresh(browser, baseURL!)
    const { words, owner } = await newWords(p1, baseURL!)
    await pairedAtOnce(p1, 1, 1)
    const others = []
    for (const n of [2, 3]) {
      const p = await fresh(browser, baseURL!)
      expect(await haveWords(p, baseURL!, words)).toBe(owner)
      await toPairing(p, n, n)
      await signHere(p)
      others.push(p)
    }
    const safe = await chain.createSafe([owner], 31n)
    await join(p1, baseURL!, safe)
    expect(await listed(owner)).toEqual([1, 2, 3])

    // the first browser takes slot 3's key out while its hand-in doesn't reach the relayer: the
    // answer is kept in its list only, and its home shows it signed, not sent
    await p1.route(handIn, (r) => r.abort())
    await p1.goto(`${baseURL}/#/slot/3`)
    await expect(tid(p1, 'browser-sign-panel')).toContainText('Operation 4: slot 3 is emptied', { timeout: 60_000 })
    await tid(p1, 'browser-sign').click()
    await expect(tid(p1, 'empty-retry')).toBeVisible({ timeout: 120_000 })
    await p1.unroute(handIn)
    expect(await listed(owner)).toEqual([1, 2, 3])
    await p1.goto(`${baseURL}/#/owner`)
    await expect(tid(p1, `chain-${SEPOLIA}-counter`)).toContainText('1 more signed, not sent here yet', { timeout: 60_000 })
    // “Send them now”: what the relayer lacks is handed in first, then sent
    await tid(p1, `apply-now-${SEPOLIA}`).click()
    await expect(tid(p1, `chain-${SEPOLIA}-counter`)).toContainText('4 admin operations applied', { timeout: 300_000 })
    await expect(tid(p1, `apply-now-${SEPOLIA}`)).toHaveCount(0)
    expect(await listed(owner)).toEqual([1, 2, 3, 4])
    await expect(tid(p1, 'slot-3')).toHaveAttribute('data-holds', 'empty', { timeout: 60_000 })

    // a fourth browser pairs into slot 3 (5); the first takes slot 2's key out unsent (6), then
    // slot 3's (7): that hand-in carries 6, and the relayer sends both
    const p4 = await fresh(browser, baseURL!)
    expect(await haveWords(p4, baseURL!, words)).toBe(owner)
    await toPairing(p4, 5, 3)
    await signHere(p4)
    await p1.route(handIn, (r) => r.abort())
    await p1.goto(`${baseURL}/#/slot/2`)
    await expect(tid(p1, 'browser-sign-panel')).toContainText('Operation 6: slot 2 is emptied', { timeout: 60_000 })
    await tid(p1, 'browser-sign').click()
    await expect(tid(p1, 'empty-retry')).toBeVisible({ timeout: 120_000 })
    await p1.unroute(handIn)
    expect(await listed(owner)).toEqual([1, 2, 3, 4, 5])
    await p1.goto(`${baseURL}/#/slot/3`)
    await expect(tid(p1, 'browser-sign-panel')).toContainText('Operation 7: slot 3 is emptied', { timeout: 60_000 })
    await tid(p1, 'browser-sign').click()
    await expect(tid(p1, 'empty-done')).toBeVisible({ timeout: 300_000 })
    expect(await listed(owner)).toEqual([1, 2, 3, 4, 5, 6, 7])
    await p1.goto(`${baseURL}/#/owner`)
    await expect(tid(p1, 'slot-2')).toHaveAttribute('data-holds', 'empty', { timeout: 60_000 })
    await expect(tid(p1, 'slot-3')).toHaveAttribute('data-holds', 'empty')
    await expect(tid(p1, `chain-${SEPOLIA}-counter`)).toContainText('7 admin operations applied')
  })

  test('a pairing the relayer hasn’t taken: no device record until it holds it; another browser’s operation under the number, and it pairs under the next', async ({ browser, baseURL }) => {
    test.setTimeout(600_000)
    const handIn = `${relayer.url}/admin-operations`
    const p1 = await fresh(browser, baseURL!)
    const { words, owner } = await newWords(p1, baseURL!)
    await pairedAtOnce(p1, 1, 1)
    // two browsers plan operation 2
    const [a, b] = [await fresh(browser, baseURL!), await fresh(browser, baseURL!)]
    for (const p of [a, b]) {
      expect(await haveWords(p, baseURL!, words)).toBe(owner)
      await toPairing(p, 2, 2)
    }
    // the first's answer doesn't reach the relayer: it waits, with no device record
    await a.route(handIn, (r) => r.abort())
    await tid(a, 'browser-sign').click()
    await expect(tid(a, 'pair-waiting')).toContainText('Operation 2: signed, and waiting for the relayer', { timeout: 120_000 })
    expect(await deviceRecord(a)).toBeUndefined()
    // a reload comes back to the hand-in, and still no record
    await a.reload()
    await expect(tid(a, 'pair-waiting')).toBeVisible({ timeout: 120_000 })
    expect(await deviceRecord(a)).toBeUndefined()
    expect(await listed(owner)).toEqual([1])
    // the second's reaches it, and its pairing applies with a join
    await signHere(b)
    expect(await listed(owner)).toEqual([1, 2])
    const safe = await chain.createSafe([owner], 34n)
    await join(b, baseURL!, safe)
    await b.goto(`${baseURL}/#/owner`)
    await expect(tid(b, `chain-${SEPOLIA}-status`)).toHaveAttribute('data-status', 'active', { timeout: 60_000 })
    // the first asks again: operation 2 is the other browser's, so it pairs under 3
    await a.unroute(handIn)
    await tid(a, 'pair-ask-again').click()
    await expect(tid(a, 'pair-clash')).toContainText('is never used', { timeout: 120_000 })
    expect(await deviceRecord(a)).toBeUndefined()
    await tid(a, 'pair-again').click()
    await expect(tid(a, 'browser-sign-panel')).toContainText('Operation 3: slot 3 holds this browser’s key', { timeout: 120_000 })
    await signHere(a)
    const d = await deviceRecord(a)
    expect([d.slot, d.setting]).toEqual([3, 3])
    expect(await listed(owner)).toEqual([1, 2, 3])
  })

  test('an operation planned on one of this browser’s that lost its number: never used, and signed again on the owner as it is', async ({ browser, baseURL }) => {
    test.setTimeout(600_000)
    const handIn = `${relayer.url}/admin-operations`
    const p1 = await fresh(browser, baseURL!)
    const { words, owner } = await newWords(p1, baseURL!)
    await pairedAtOnce(p1, 1, 1)
    const [b, c] = [await fresh(browser, baseURL!), await fresh(browser, baseURL!)]
    for (const [p, n] of [[b, 2], [c, 3]] as const) {
      expect(await haveWords(p, baseURL!, words)).toBe(owner)
      await toPairing(p, n, n)
      await signHere(p)
    }
    const safe = await chain.createSafe([owner], 35n)
    await join(p1, baseURL!, safe)
    expect(await listed(owner)).toEqual([1, 2, 3])

    // B takes slot 3's key out, and its hand-in doesn't reach the relayer: 4 is in B's list only
    await b.route(handIn, (r) => r.abort())
    await b.goto(`${baseURL}/#/slot/3`)
    await expect(tid(b, 'browser-sign-panel')).toContainText('Operation 4: slot 3 is emptied', { timeout: 60_000 })
    await tid(b, 'browser-sign').click()
    await expect(tid(b, 'empty-retry')).toBeVisible({ timeout: 120_000 })
    await b.unroute(handIn)
    // B plans slot 1's emptying as 5, on its own 4
    await b.goto(`${baseURL}/#/slot/1`)
    await expect(tid(b, 'browser-sign-panel')).toContainText('Operation 5: slot 1 is emptied', { timeout: 60_000 })
    // meanwhile the first browser's 4 (slot 2's key out) is handed in and applied
    await p1.goto(`${baseURL}/#/slot/2`)
    await expect(tid(p1, 'browser-sign-panel')).toContainText('Operation 4: slot 2 is emptied', { timeout: 60_000 })
    await tid(p1, 'browser-sign').click()
    await expect(tid(p1, 'empty-done')).toBeVisible({ timeout: 300_000 })
    expect(await listed(owner)).toEqual([1, 2, 3, 4])

    // B's 5 was planned on an owner without slot 3's key and with slot 2's: never used
    await tid(b, 'browser-sign').click()
    await expect(tid(b, 'empty-clash')).toContainText('changed after this browser planned it', { timeout: 120_000 })
    await expect(tid(b, 'empty-clash')).toContainText('Sign it again')
    expect(await listed(owner)).toEqual([1, 2, 3, 4])
    // signed again, on the owner as it is: 5 goes, on top of the first browser's 4
    await tid(b, 'empty-again').click()
    await expect(tid(b, 'browser-sign-panel')).toContainText('Operation 5: slot 1 is emptied', { timeout: 60_000 })
    await tid(b, 'browser-sign').click()
    await expect(tid(b, 'empty-done')).toBeVisible({ timeout: 300_000 })
    expect(await listed(owner)).toEqual([1, 2, 3, 4, 5])
    // slot 3 keeps its key: B's 4 never went
    await c.goto(`${baseURL}/#/owner`)
    await expect(tid(c, `chain-${SEPOLIA}-status`)).toHaveAttribute('data-status', 'active', { timeout: 60_000 })
    await expect(tid(c, 'slot-1')).toHaveAttribute('data-holds', 'empty')
    await expect(tid(c, 'slot-2')).toHaveAttribute('data-holds', 'empty')
  })

  test('another operation applied under the number between a pairing’s plan and its hand-in: never used, with the relayer’s list or without', async ({ browser, baseURL }) => {
    test.setTimeout(600_000)
    const p1 = await fresh(browser, baseURL!)
    const { words, owner } = await newWords(p1, baseURL!)
    await pairedAtOnce(p1, 1, 1)
    const safe = await chain.createSafe([owner], 32n)
    await join(p1, baseURL!, safe)
    // three browsers plan operation 2 for their own keys, into slot 2
    const [p2, p3, p4] = [await fresh(browser, baseURL!), await fresh(browser, baseURL!), await fresh(browser, baseURL!)]
    for (const p of [p2, p3, p4]) {
      expect(await haveWords(p, baseURL!, words)).toBe(owner)
      await toPairing(p, 2, 2)
    }
    // the third's is answered, handed in and applied
    await signHere(p3)
    await p3.goto(`${baseURL}/#/owner`)
    await tid(p3, `apply-now-${SEPOLIA}`).click()
    await expect(tid(p3, `chain-${SEPOLIA}-status`)).toHaveAttribute('data-status', 'active', { timeout: 300_000 })
    // the relayer's list read: its operation 2 is another one
    await tid(p2, 'browser-sign').click()
    await expect(tid(p2, 'pair-clash')).toContainText('is never used', { timeout: 120_000 })
    await expect(tid(p2, 'admin-home')).toHaveCount(0)
    // the relayer's list not read: the chain has passed 2, and slot 2 holds another key under it
    // (the chain alone can't tell another operation from one that changed nothing: it says neither)
    await p4.route('**/admin-operations/0x*', (r) => r.abort())
    await tid(p4, 'browser-sign').click()
    await expect(tid(p4, 'pair-clash')).toContainText('Number 2 of your owner is used up on Sepolia, and operation 2 didn’t do this there.', { timeout: 120_000 })
    await expect(tid(p4, 'admin-home')).toHaveCount(0)
    expect(await listed(owner)).toEqual([1, 2])
  })

  test('another operation applied under the number between an emptying’s plan and its hand-in: never used, with the relayer’s list or without', async ({ browser, baseURL }) => {
    test.setTimeout(600_000)
    const p1 = await fresh(browser, baseURL!)
    const { words, owner } = await newWords(p1, baseURL!)
    await pairedAtOnce(p1, 1, 1)
    const p2 = await fresh(browser, baseURL!)
    expect(await haveWords(p2, baseURL!, words)).toBe(owner)
    await toPairing(p2, 2, 2)
    await signHere(p2)
    const p3 = await fresh(browser, baseURL!)
    expect(await haveWords(p3, baseURL!, words)).toBe(owner)
    await toPairing(p3, 3, 3)
    await signHere(p3)
    const safe = await chain.createSafe([owner], 33n)
    await join(p1, baseURL!, safe)
    // the first and the third plan operation 4 to empty slot 2; the second, to empty slot 1
    for (const p of [p1, p3]) {
      await p.goto(`${baseURL}/#/slot/2`)
      await expect(tid(p, 'browser-sign-panel')).toContainText('Operation 4: slot 2 is emptied', { timeout: 60_000 })
    }
    await p2.goto(`${baseURL}/#/slot/1`)
    await expect(tid(p2, 'browser-sign-panel')).toContainText('Operation 4: slot 1 is emptied', { timeout: 60_000 })
    // the second's is answered, handed in and applied
    await tid(p2, 'browser-sign').click()
    await expect(tid(p2, 'empty-done')).toBeVisible({ timeout: 300_000 })
    // the relayer's list read: its operation 4 is another one, and slot 2 keeps its key
    await tid(p3, 'browser-sign').click()
    await expect(tid(p3, 'empty-clash')).toContainText('is never used', { timeout: 120_000 })
    await expect(tid(p3, 'empty-done')).toHaveCount(0)
    // the relayer's list not read: the chain has passed 4, and slot 2 still holds its key
    await p1.route('**/admin-operations/0x*', (r) => r.abort())
    await tid(p1, 'browser-sign').click()
    await expect(tid(p1, 'empty-clash')).toContainText('Number 4 of your owner is used up on Sepolia, and operation 4 didn’t do this there.', { timeout: 120_000 })
    await expect(tid(p1, 'empty-done')).toHaveCount(0)
    await p1.unroute('**/admin-operations/0x*')
    await p1.goto(`${baseURL}/#/owner`)
    await expect(tid(p1, 'slot-2')).toHaveAttribute('data-holds', 'other', { timeout: 60_000 })
  })

  test('the phone keeps a log: refused under a number it signed, it shows that answer again, and a browser that never asked for it hands it in once confirmed', async ({ browser, baseURL }) => {
    test.skip(!havePhone(), 'needs the phone stand-in (cargo build --release -p winterlock-admin-tool --example phone)')
    const seed = newAdminSeed()
    const log = joinPath(mkdtempSync(joinPath(tmpdir(), 'phone-log-')), 'log')
    /** The phone's admin key read, on to the pairing's request: its text. */
    async function toPhonePairing(p: Page, number: number, slot: number): Promise<string> {
      await p.goto(`${baseURL}/#/`)
      await tid(p, 'go-setup').click()
      await tid(p, 'admin-phone').click()
      await paste(p, 'key-reader', phone(seed, 'setup')[0])
      await expect(tid(p, 'owner-read')).toBeVisible()
      await tid(p, 'key-next').click()
      await expect(tid(p, 'request-qr')).toBeVisible({ timeout: 120_000 })
      await expect(p.locator('h2', { hasText: `Operation ${number}: slot ${slot} holds this browser’s key` })).toBeVisible()
      return (await tid(p, 'request-qr').getAttribute('data-value'))!
    }
    const signed = (r: ReturnType<typeof phoneWithLog>) => {
      if (!('parts' in r)) throw new Error(`the phone refused: ${r.refused}`)
      return r.parts.join('\n')
    }

    // both browsers read an empty list: both ask for operation 1, slot 1
    const p1 = await fresh(browser, baseURL!)
    const p2 = await fresh(browser, baseURL!)
    const r1 = await toPhonePairing(p1, 1, 1)
    const r2 = await toPhonePairing(p2, 1, 1)
    const a1 = signed(phoneWithLog(seed, log, ['sign'], r1))
    // the phone signed operation 1 for the first: it refuses the second's, and says what it signed
    const no = phoneWithLog(seed, log, ['sign'], r2)
    expect('refused' in no && no.refused).toContain('under number 1 this phone signed another operation')
    // the same request again: the same operation again
    expect(signed(phoneWithLog(seed, log, ['sign'], r1)).length).toBeGreaterThan(0)

    await tid(p2, 'phone-refused').click()
    await expect(tid(p2, 'phone-earlier-why')).toContainText('This browser didn’t ask for it')
    // the phone shows that answer again; the second browser shows what it does, and keeps nothing yet
    await paste(p2, 'answer-reader', signed(phoneWithLog(seed, log, ['again', '1'])))
    await expect(tid(p2, 'phone-other-what')).toContainText('into slot 1, which is empty', { timeout: 60_000 })
    await tid(p2, 'phone-other-keep').click()
    // handed in; its own pairing goes on under 2, slot 2
    await expect(p2.locator('h2', { hasText: 'Operation 2: slot 2 holds this browser’s key' })).toBeVisible({ timeout: 120_000 })
    const r2b = (await tid(p2, 'request-qr').getAttribute('data-value'))!
    await paste(p2, 'answer-reader', signed(phoneWithLog(seed, log, ['sign'], r2b)))
    await expect(tid(p2, 'admin-home')).toBeVisible({ timeout: 120_000 })
    const d2 = await deviceRecord(p2)
    expect([d2.slot, d2.setting]).toEqual([2, 2])
    expect(await listed(getAddress(d2.owner))).toEqual([1, 2])

    // the first browser reads its own answer: operation 1 is its own at the relayer
    await paste(p1, 'answer-reader', a1)
    await expect(tid(p1, 'admin-home')).toBeVisible({ timeout: 120_000 })
    const d1 = await deviceRecord(p1)
    expect([d1.slot, d1.setting]).toEqual([1, 1])
    // the phone's log: what it signed
    const lines = signed(phoneWithLog(seed, log, ['signed'])).split('\n')
    expect(lines.map((l) => l.split(' ').slice(1, 2)[0])).toEqual(['1', '2'])
    // one byte of its log changed: the phone signs nothing, not even what it signed before
    const bytes = readFileSync(log)
    bytes[100] ^= 2
    writeFileSync(log, bytes)
    expect(() => phoneWithLog(seed, log, ['sign'], r1)).toThrow(/damaged/)
  })

  test('all three slots full: a fourth browser replaces the key in slot 2 (#39)', async ({ browser, baseURL }) => {
    test.setTimeout(600_000)
    const p1 = await fresh(browser, baseURL!)
    const { words, owner } = await newWords(p1, baseURL!)
    await pairedAtOnce(p1, 1, 1)
    const [p2, p3] = [await fresh(browser, baseURL!), await fresh(browser, baseURL!)]
    for (const [i, p] of [p2, p3].entries()) {
      expect(await haveWords(p, baseURL!, words)).toBe(owner)
      await toPairing(p, i + 2, i + 2)
      await signHere(p)
    }
    // the relayer sets the owner up in a Safe, with operations 1 to 3
    const safe = await chain.createSafe([owner], 31n)
    await join(p1, baseURL!, safe)

    const p4 = await fresh(browser, baseURL!)
    expect(await haveWords(p4, baseURL!, words)).toBe(owner)
    await tid(p4, 'key-next').click()
    await expect(tid(p4, 'slots-full')).toBeVisible({ timeout: 120_000 })
    await expect(tid(p4, 'slots-full')).toContainText('stops signing for every Safe your owner is in')
    await tid(p4, 'replace-slot-2').click()
    await expect(tid(p4, 'browser-sign-panel')).toContainText('Operation 4: slot 2 holds this browser’s key', { timeout: 120_000 })
    await expect(tid(p4, 'pair-replaces')).toBeVisible()
    await signHere(p4)
    expect(await listed(owner)).toEqual([1, 2, 3, 4])
    expect([(await deviceRecord(p4)).slot, (await deviceRecord(p4)).setting]).toEqual([2, 4])

    // sent at once: the chain applies it without a join, and the replaced browser is removed
    const status = (p: typeof p4) => async () => {
      // the home reads the chain when it opens: a page already there is loaded again
      await p.goto(`${baseURL}/#/owner`)
      await p.reload()
      await p.waitForTimeout(3_000)
      return tid(p, `chain-${SEPOLIA}-status`).getAttribute('data-status')
    }
    await expect.poll(status(p4), { timeout: 300_000, intervals: [2_000] }).toBe('active')
    await expect.poll(status(p2), { timeout: 300_000, intervals: [2_000] }).toBe('removed')
    await expect(tid(p4, 'slot-2')).toHaveAttribute('data-holds', 'this')
  })

  test('one browser’s key in two slots: both lists mark it, and emptying one says it is still in the other (#67)', async ({ browser, baseURL }) => {
    // the second slot's operation is signed in the page by the app's own modules
    test.skip(!!process.env.E2E_PREVIEW, 'needs the development build')
    test.setTimeout(900_000)
    const p1 = await fresh(browser, baseURL!)
    const { words, owner } = await newWords(p1, baseURL!)
    await pairedAtOnce(p1, 1, 1)
    const p2 = await fresh(browser, baseURL!)
    expect(await haveWords(p2, baseURL!, words)).toBe(owner)
    await toPairing(p2, 2, 2)
    await signHere(p2)
    const safe = await chain.createSafe([owner], 34n)
    await join(p1, baseURL!, safe)
    const k1 = await pairedKey(p1, owner, 1)
    expect(k1.key.toLowerCase()).toBe((await deviceRecord(p1)).publicKey.toLowerCase())
    const k1Is = new RegExp(`^${k1.key}$`, 'i')
    const k1Short = new RegExp(`^${k1.key.slice(0, 10)}…${k1.key.slice(-4)}$`, 'i')
    /** A browser's home, read afresh. */
    const home = async (p: Page) => {
      await p.goto(`${baseURL}/#/owner`)
      await p.reload()
    }
    // operation 3 puts the first browser's key into slot 3 too, signed by the admin key in the
    // second browser as a compromised browser's request would get it signed; the relayer holds it,
    // and the chain applies it with the next operation sent
    await signedSet(p2, owner, 3, 3, k1)
    expect(await listed(owner)).toEqual([1, 2, 3])

    // another browser's list: both slots show the key, and each names the other
    await home(p2)
    await expect(tid(p2, 'slot-1')).toHaveAttribute('data-holds', 'other', { timeout: 60_000 })
    await expect(tid(p2, 'slot-3')).toHaveAttribute('data-holds', 'other')
    for (const [slot, also] of [
      [1, '3'],
      [3, '1'],
    ] as const) {
      await expect(tid(p2, `slot-${slot}`)).toHaveAttribute('data-key', k1Is)
      await expect(tid(p2, `slot-${slot}`)).toHaveAttribute('data-applied', slot === 1 ? 'yes' : 'no')
      await expect(tid(p2, `slot-key-${slot}`)).toHaveText(k1Short)
      await expect(tid(p2, `slot-twice-${slot}`)).toHaveAttribute('data-also', also)
      await expect(tid(p2, `slot-twice-${slot}`)).toContainText(`This key is also in slot ${also}. Whoever holds it can sign through either slot: to take it out, empty both.`)
    }
    await expect(tid(p2, 'slot-2')).toHaveAttribute('data-holds', 'this')
    await expect(tid(p2, 'slot-twice-2')).toHaveCount(0)

    // the first browser's own list: its pairing's slot, and the same key in slot 3, which it may empty
    await home(p1)
    await expect(tid(p1, 'slot-1')).toHaveAttribute('data-holds', 'this', { timeout: 60_000 })
    await expect(tid(p1, 'slot-3')).toHaveAttribute('data-holds', 'same')
    await expect(tid(p1, 'slot-3')).toContainText('this browser’s key')
    await expect(tid(p1, 'slot-3')).toContainText(', also in slot 1, by operation 3')
    for (const slot of [1, 3])
      await expect(tid(p1, `slot-twice-${slot}`)).toContainText('This browser’s key is in slots 1 and 3. It can sign through each of them, but this browser was paired into slot 1 only: take its key out of slot 3.')
    await expect(tid(p1, 'empty-slot-1')).toHaveCount(0)

    // the first browser takes it out of slot 3 (4, sent with 3): its own slot keeps it
    await tid(p1, 'empty-slot-3').click()
    await expect(tid(p1, 'browser-sign-panel')).toContainText('Operation 4: slot 3 is emptied', { timeout: 60_000 })
    await expect(tid(p1, 'empty-also')).toHaveAttribute('data-also', '1')
    await expect(tid(p1, 'empty-also')).toContainText('It is this browser’s key, which stays in slot 1, where this browser was paired')
    await tid(p1, 'browser-sign').click()
    await expect(tid(p1, `apply-${SEPOLIA}`)).toHaveAttribute('data-status', 'applied', { timeout: 300_000 })
    await expect(tid(p1, 'empty-done')).toContainText('Slot 3 is empty on every chain where your owner is. This browser’s key stays in slot 1, where this browser was paired.')
    await expect(tid(p1, 'empty-done')).not.toContainText('signs nothing more')
    await expect(p1.locator('[data-testid^="empty-next-"]')).toHaveCount(0)
    await home(p1)
    await expect(tid(p1, 'slot-3')).toHaveAttribute('data-holds', 'empty', { timeout: 60_000 })
    await expect(tid(p1, 'slot-twice-1')).toHaveCount(0)
    await expect(tid(p1, `chain-${SEPOLIA}-status`)).toHaveAttribute('data-status', 'active')

    // into slot 3 once more (5); the second browser empties slot 1 (6, sent with 5): the key is still
    // in slot 3
    await signedSet(p2, owner, 5, 3, k1)
    expect(await listed(owner)).toEqual([1, 2, 3, 4, 5])
    await home(p2)
    await expect(tid(p2, 'slot-twice-1')).toHaveAttribute('data-also', '3', { timeout: 60_000 })
    await tid(p2, 'empty-slot-1').click()
    await expect(tid(p2, 'browser-sign-panel')).toContainText('Operation 6: slot 1 is emptied', { timeout: 60_000 })
    await expect(tid(p2, 'empty-also')).toHaveAttribute('data-also', '3')
    await expect(tid(p2, 'empty-also')).toContainText('Its key is also in slot 3: it can still sign through that slot until you empty it too.')
    await tid(p2, 'browser-sign').click()
    await expect(tid(p2, `apply-${SEPOLIA}`)).toHaveAttribute('data-status', 'applied', { timeout: 300_000 })
    await expect(tid(p2, 'empty-done')).toContainText('Slot 1 is empty on every chain where your owner is. Its key is still in slot 3: empty that one too.')
    await expect(tid(p2, 'empty-done')).not.toContainText('signs nothing more')
    // nothing more is planned until the member opens the next one
    expect(await listed(owner)).toEqual([1, 2, 3, 4, 5, 6])
    await tid(p2, 'empty-next-3').click()
    await expect(tid(p2, 'browser-sign-panel')).toContainText('Operation 7: slot 3 is emptied', { timeout: 60_000 })
    await expect(tid(p2, 'empty-held')).toContainText(new RegExp(`${k1.key.slice(0, 10)}…${k1.key.slice(-4)}`, 'i'))
    await expect(tid(p2, 'empty-also')).toHaveCount(0)
    await tid(p2, 'browser-sign').click()
    await expect(tid(p2, `apply-${SEPOLIA}`)).toHaveAttribute('data-status', 'applied', { timeout: 300_000 })
    await expect(tid(p2, 'empty-done')).toContainText('Slot 3 is empty on every chain where your owner is: its key signs nothing more.')
    expect(await listed(owner)).toEqual([1, 2, 3, 4, 5, 6, 7])

    // no slot holds the first browser's key: it is removed, and no list marks a key twice
    await home(p2)
    await expect(tid(p2, 'slot-1')).toHaveAttribute('data-holds', 'empty', { timeout: 60_000 })
    await expect(tid(p2, 'slot-3')).toHaveAttribute('data-holds', 'empty')
    await expect(p2.locator('[data-testid^="slot-twice-"]')).toHaveCount(0)
    await home(p1)
    await expect(tid(p1, `chain-${SEPOLIA}-status`)).toHaveAttribute('data-status', 'removed', { timeout: 60_000 })
  })
})
