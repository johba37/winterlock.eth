// The relayer's queue next to Safe's service (lib/queues.ts, #47), on a local fork of Sepolia with
// the relayer's build running against it and Safe's service played by fake-service.ts:
//   - Safe's service away: a 1-of-1 Safe quotes, signs and sends; copies of the browser restored
//     from earlier backups refuse to sign, one because the relayer's queue holds a signature its
//     log doesn't record, the other because only the scan of the Safe's logs finds one (an
//     execution sent from outside the relayer);
//   - Safe's service away: two browsers of a 2-of-2 propose, confirm and execute through the
//     relayer's queue; a copy of the first, from before its proposal, refuses (the signature is
//     pending in the relayer's queue only); then Safe's service back, but refusing confirmations
//     (HTTP 422): the relayer's queue takes the second owner's, and the screen names that signature
//     as the one Safe's app doesn't show (#69).
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { type BrowserContext, type Page, expect, test } from './fixtures'
import { type Address, type Hex, parseAbi, parseEther } from 'viem'
import { execCalldata, fromService } from '../src/lib/safe'
import { newWords, pairHere, settingOf, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SEPOLIA = 11155111
const SAFE_ABI = parseAbi(['function nonce() view returns (uint256)'])

test.describe('AdminOwner: the relayer’s queue, with Safe’s service away', () => {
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

  /** A browser with the admin key in it (12 new words), paired, using the local chain and the
   * relayer; Safe's service is `svc`. */
  async function member(ctx: BrowserContext, baseURL: string, svc: FakeService): Promise<{ p: Page; owner: Address }> {
    const p = await ctx.newPage()
    await svc.install(p)
    await useLocalRpc(p, baseURL, chain.url)
    await useRelayer(p, baseURL, relayer.url)
    const { owner } = await newWords(p, baseURL)
    await pairHere(p, 1)
    return { p, owner }
  }

  /** A page in a context made from a backup of a browser (its IndexedDB), with Safe's service `svc`. */
  async function restored(ctx: BrowserContext, svc: FakeService): Promise<Page> {
    const p = await ctx.newPage()
    await svc.install(p)
    return p
  }

  async function join(p: Page, baseURL: string, safe: Address) {
    await p.goto(`${baseURL}/#/join/${safe}`)
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(p, 'join-ask').click()
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    // a quote counts the setup once the relayer has seen it included
    const id = (await settingOf(p, `adminSetup:${SEPOLIA}:${safe.toLowerCase()}`)).id
    await expect.poll(async () => (await relayer.get(`/setup/${id}`)).status, { timeout: 60_000 }).toBe('included')
  }

  /** A transfer to BOB, quoted by the relayer. */
  async function quote(p: Page, baseURL: string, safe: Address, amount: string) {
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await tid(p, 'new-transfer').click()
    await tid(p, 'to-input').fill(BOB)
    await tid(p, 'amount-input').fill(amount)
    await tid(p, 'review').click()
    await expect(tid(p, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
  }

  const nonce = (safe: Address) => chain.client().readContract({ address: safe, abi: SAFE_ABI, functionName: 'nonce' })

  /** The signed transaction this browser keeps for a 1-of-1 Safe at `n` (admin-flows.ts, Direct). */
  function kept(p: Page, n: number): Promise<{ safe: Address; safeTx: any; signatures: Hex }> {
    return p.evaluate(
      (n) =>
        new Promise<any>((res) => {
          const r = indexedDB.open('winterlock')
          r.onsuccess = () => {
            const g = r.result.transaction('settings', 'readonly').objectStore('settings').getAll()
            g.onsuccess = () => res(g.result.find((s: any) => String(s.key).startsWith('direct:') && Number(s.value.safeTx.nonce) === n)?.value)
          }
        }),
      n,
    )
  }

  test('a 1-of-1 Safe quotes, signs and sends; restored copies refuse, from the relayer’s queue and from the chain scan', async ({ browser, baseURL }) => {
    test.setTimeout(900_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    svc.down = true
    const ctx = await browser.newContext()
    const { p, owner } = await member(ctx, baseURL!, svc)
    // Settings names both queues
    await p.goto(`${baseURL}/#/settings`)
    await expect(tid(p, 'queue-hosts')).toContainText(`${new URL(relayer.url).host}/queue/`)
    const safe = await chain.createSafe([owner], 31n)
    await join(p, baseURL!, safe)
    const before = await chain.client().getBalance({ address: BOB })

    // quoted, signed and sent while Safe's service doesn't answer
    await quote(p, baseURL!, safe, '0.01')
    await tid(p, 'sign-send').click()
    await expect(tid(p, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })
    expect(svc.posts.length).toBe(0)
    const afterOne = await ctx.storageState({ indexedDB: true })

    await quote(p, baseURL!, safe, '0.002')
    await tid(p, 'sign-send').click()
    await expect(tid(p, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })
    const afterTwo = await ctx.storageState({ indexedDB: true })
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.012'))

    // a third, signed while its hand-in is cut off: kept in this browser only, then executed on the
    // chain from an ordinary account, never through the relayer
    await p.route(`${relayer.url}/transactions`, (r) => r.abort('failed'))
    await quote(p, baseURL!, safe, '0.003')
    await tid(p, 'sign-send').click()
    await expect(tid(p, 'hand-in-problem')).toBeVisible({ timeout: 120_000 })
    await p.unroute(`${relayer.url}/transactions`)
    const third = await kept(p, 2)
    await chain.send(safe, execCalldata(fromService(third.safeTx), third.signatures))
    expect(await nonce(safe)).toBe(3n)
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.015'))

    // a copy from after the first transfer: the relayer's queue holds the second's signature
    const c1 = await browser.newContext({ storageState: afterOne })
    const p1 = await restored(c1, svc)
    await quote(p1, baseURL!, safe, '0.004')
    await tid(p1, 'sign-send').click()
    await expect(tid(p1, 'error')).toContainText('key log is out of date', { timeout: 120_000 })
    await expect(tid(p1, 'error')).toContainText('in the relayer’s queue (nonce 1)')

    // a copy from after the second: only the scan of the Safe's logs finds the third
    const c2 = await browser.newContext({ storageState: afterTwo })
    const p2 = await restored(c2, svc)
    await quote(p2, baseURL!, safe, '0.004')
    await tid(p2, 'sign-send').click()
    await expect(tid(p2, 'error')).toContainText('key log is out of date', { timeout: 120_000 })
    await expect(tid(p2, 'error')).toContainText('found by the scan of the Safe’s logs')
    expect(await nonce(safe)).toBe(3n)
    expect(svc.posts.length).toBe(0)
    for (const c of [ctx, c1, c2]) await c.close()
  })

  test('two browsers of a 2-of-2 propose, confirm and execute; a copy refuses; a confirmation Safe’s service refuses goes to the relayer', async ({ browser, baseURL }) => {
    test.setTimeout(900_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    svc.down = true
    const ctxA = await browser.newContext()
    const ctxB = await browser.newContext()
    const a = await member(ctxA, baseURL!, svc)
    const b = await member(ctxB, baseURL!, svc)
    const safe = await chain.createSafe([a.owner, b.owner], 32n, 2n)
    await join(a.p, baseURL!, safe)
    await join(b.p, baseURL!, safe)
    const copyA = await ctxA.storageState({ indexedDB: true })
    const before = await chain.client().getBalance({ address: BOB })

    // A proposes while Safe's service doesn't answer: the relayer's queue holds it
    await quote(a.p, baseURL!, safe, '0.01')
    await tid(a.p, 'sign-propose').click()
    await expect(tid(a.p, 'done')).toContainText('Safe’s Transaction Service didn’t take it', { timeout: 120_000 })
    const h1 = (await tid(a.p, 'done').getAttribute('data-hash')) as Hex
    expect(svc.txs.size).toBe(0)
    expect((await relayer.get(`/queue/${SEPOLIA}/api/v2/multisig-transactions/${h1}/`)).confirmations).toHaveLength(1)

    // a copy of A from before: the pending signature is in the relayer's queue only
    const ca = await browser.newContext({ storageState: copyA })
    const pa = await restored(ca, svc)
    await quote(pa, baseURL!, safe, '0.02')
    await tid(pa, 'sign-propose').click()
    await expect(tid(pa, 'error')).toContainText('key log is out of date', { timeout: 120_000 })
    await expect(tid(pa, 'error')).toContainText('in the relayer’s queue (nonce 0)')
    await ca.close()

    // B finds it in the relayer's queue, confirms it, and has it executed
    await b.p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/waiting`)
    const item = b.p.locator(`[data-testid="queue-item"][data-hash="${h1}"]`)
    await expect(item).toBeVisible({ timeout: 30_000 })
    await expect(item.getByTestId('not-at-service')).toContainText('Only in the relayer’s queue')
    await expect(item.getByTestId('not-at-service')).toHaveAttribute('data-what', 'transaction')
    await expect(tid(b.p, 'queue-away')).toHaveAttribute('data-source', 'service')
    await b.p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${h1}`)
    await tid(b.p, 'confirm').click()
    await expect(tid(b.p, 'done')).toContainText('didn’t take it', { timeout: 120_000 })
    await expect(tid(b.p, 'sig-count')).toHaveAttribute('data-valid', '2', { timeout: 60_000 })
    await tid(b.p, 'execute').click()
    await expect(tid(b.p, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.01'))

    // Safe's service back, refusing every confirmation: it takes A's proposal, and the relayer's
    // queue takes B's confirmation
    svc.down = false
    svc.refuseConfirmations = true
    await quote(a.p, baseURL!, safe, '0.002')
    await tid(a.p, 'sign-propose').click()
    await expect(tid(a.p, 'done')).toContainText('Proposed at nonce 1', { timeout: 120_000 })
    const h2 = (await tid(a.p, 'done').getAttribute('data-hash')) as Hex
    expect(svc.txs.has(h2.toLowerCase())).toBe(true)
    await b.p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${h2}`)
    await tid(b.p, 'confirm').click()
    await expect(tid(b.p, 'done')).toContainText('Safe’s Transaction Service didn’t take it', { timeout: 120_000 })
    await expect(tid(b.p, 'done')).toContainText('HTTP 422')
    expect(svc.txs.get(h2.toLowerCase())!.confirmations).toHaveLength(1)
    expect((await relayer.get(`/queue/${SEPOLIA}/api/v2/multisig-transactions/${h2}/`)).confirmations).toHaveLength(2)
    await expect(tid(b.p, 'sig-count')).toHaveAttribute('data-valid', '2', { timeout: 60_000 })
    // B's signature, valid and only in the relayer's queue, named as the one Safe's app doesn't show
    await expect(tid(b.p, 'not-at-service')).toHaveAttribute('data-what', 'signatures')
    await expect(tid(b.p, 'not-at-service')).toHaveAttribute('data-signers', b.owner)
    await expect(b.p.locator(`[data-testid="signature"][data-signer="${b.owner}"]`)).toHaveAttribute('data-held', 'relayer')
    await expect(b.p.locator(`[data-testid="signature"][data-signer="${a.owner}"]`)).toHaveAttribute('data-held', 'both')
    await tid(b.p, 'execute').click()
    await expect(tid(b.p, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.012'))
    for (const c of [ctxA, ctxB]) await c.close()
  })
})
