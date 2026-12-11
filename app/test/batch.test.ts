// A Safe's batch of dapp calls (lib/batch.ts) and the quieting of sites that flood the member
// (lib/quiet.ts), in Node: the batch kept per Safe and chain in the settings store, its SafeTx,
// its limits, what the waiting sites are told, EIP-5792's three methods, and the panel's requests
// (lib/dapp-ext.ts) going through them.

import { type Address, encodeFunctionData, pad, parseAbi, toHex } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_BATCH_BYTES,
  MAX_BATCH_CALLS,
  type BatchItem,
  type SentBatch,
  type StatusSource,
  addToBatch,
  answerItems,
  batchCall,
  callsOf,
  callsStatusOf,
  capabilities,
  closeSigned,
  discardBatch,
  forgetTab,
  noRoom,
  openBatch,
  openBatches,
  otherSites,
  removeFromBatch,
  sendCallsWant,
  statusOf,
  waiting,
} from '../src/lib/batch'
import { CODE, EXECUTION_FAILURE, EXECUTION_SUCCESS, RpcFail } from '../src/lib/dapp'
import { answer, answerSite, asks, connectSite, reject, rpcError, setAside } from '../src/lib/dapp-ext'
import { type AdminDeviceRecord, type Hex, setting } from '../src/lib/db'
import type { Env } from '../src/lib/flows'
import { LIMIT_EXCEEDED, QUIET, allowAgain, noteRejected, quietRefusal, quietSites } from '../src/lib/quiet'
import { type Call, MULTISEND, batchCalls, safeTx } from '../src/lib/safe'
import { freshDb } from './helpers'

const CHAIN = 11155111
const SAFE = '0x7e3ad4Cd7d0f546c22aA19635066cfA859fD12c1' as Address
const OTHER = '0x1FD721fE2C564fFcf6Ef60ac7514fca1FeA056A2' as Address
const TOKEN = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' as Address
const SITE = 'https://app.example'
const SITE2 = 'https://other.example'
const DEV = { owner: '0x4896d2dA92365388A0f9FA553c23dD50361d986a' } as unknown as AdminDeviceRecord
const ERC20 = parseAbi(['function transfer(address,uint256) returns (bool)', 'function approve(address,uint256) returns (bool)'])
const HASH = `0x${'ab'.repeat(32)}` as Hex
const TX = `0x${'cd'.repeat(32)}` as Hex

const eth = (value: bigint): Call => ({ to: OTHER, value, data: '0x' })
const approve = (amount: bigint): Call => ({ to: TOKEN, value: 0n, data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [OTHER, amount] }) })
const item = (origin: string, calls: Call[], more: Partial<BatchItem> = {}): Omit<BatchItem, 'id' | 'at'> => ({
  origin,
  method: calls.length > 1 ? 'wallet_sendCalls' : 'eth_sendTransaction',
  calls: calls.map((c) => ({ to: c.to, value: c.value.toString(), data: c.data })),
  ...more,
})

/** A waiting site: what it was told. */
function site(tabId: number | null = null) {
  const told: { result?: unknown; error?: RpcFail } = {}
  return { told, waiter: { tabId, done: (r: unknown) => (told.result = r), fail: (e: RpcFail) => (told.error = e) } }
}

async function env(): Promise<Env> {
  return { db: (await freshDb()).db } as unknown as Env
}

async function failure(p: Promise<unknown> | (() => unknown)) {
  try {
    await (typeof p === 'function' ? p() : p)
  } catch (e) {
    return rpcError(e)
  }
  throw new Error('it was answered')
}

afterEach(() => {
  for (const a of [...asks()]) a.fail(new RpcFail(4900, 'test over'))
  for (const q of quietSites()) allowAgain(q.origin)
  vi.useRealTimers()
})

describe('the open batch', () => {
  it('one per Safe and chain, in the settings store under batch:, kept when the panel closes', async () => {
    const { db } = await env()
    const a = site()
    const i1 = await addToBatch(db, CHAIN, SAFE, item(SITE, [eth(1n)]), a.waiter)
    await addToBatch(db, CHAIN, SAFE, item(SITE, [approve(5n)]))
    await addToBatch(db, 1, SAFE, item(SITE, [eth(2n)]))
    const b = await openBatch(db, CHAIN, SAFE)
    expect(b.items.map((i) => i.calls.length)).toEqual([1, 1])
    expect(callsOf(b.items)).toEqual([eth(1n), approve(5n)])
    expect(await setting(db, `batch:${CHAIN}:${SAFE.toLowerCase()}`)).toEqual(b)
    expect((await openBatches(db)).map((x) => x.chain).sort()).toEqual([1, CHAIN])
    expect(waiting(i1.id)).toBe(true)
    // a new panel: the calls are there, the sites no longer wait
    vi.resetModules()
    const fresh = await import('../src/lib/batch')
    expect((await fresh.openBatch(db, CHAIN, SAFE)).items.map((i) => i.id)).toEqual(b.items.map((i) => i.id))
    expect(fresh.waiting(i1.id)).toBe(false)
  })

  it('one call is an ordinary call; more are a delegatecall to MultiSendCallOnly v1.4.1, nothing added', () => {
    expect(batchCall([approve(5n)])).toEqual({ ...approve(5n), operation: 0 })
    const c = batchCall([approve(5n), eth(3n)])
    expect(c).toMatchObject({ to: MULTISEND.address, value: 0n, operation: 1 })
    expect(batchCalls(safeTx({ ...c, nonce: 7n }))).toEqual([approve(5n), eth(3n)])
  })

  it('takes at most ten calls and 32 KiB of data', async () => {
    const { db } = await env()
    expect(MAX_BATCH_CALLS).toBe(10)
    expect(MAX_BATCH_BYTES).toBe(32_768)
    for (let i = 0; i < 9; i++) await addToBatch(db, CHAIN, SAFE, item(SITE, [eth(BigInt(i))]))
    expect(noRoom((await openBatch(db, CHAIN, SAFE)).items, [eth(9n)])).toBeNull()
    expect(noRoom((await openBatch(db, CHAIN, SAFE)).items, [eth(9n), eth(10n)])).toBe('A batch takes at most 10 calls; with these calls it would hold 11.')
    await addToBatch(db, CHAIN, SAFE, item(SITE, [eth(9n)]))
    await expect(addToBatch(db, CHAIN, SAFE, item(SITE, [eth(10n)]))).rejects.toThrow('A batch takes at most 10 calls; with this call it would hold 11.')
    expect((await openBatch(db, CHAIN, SAFE)).items).toHaveLength(10)
    const big: Call = { to: OTHER, value: 0n, data: `0x${'00'.repeat(33_000)}` }
    expect(noRoom([], [big])).toMatch(/^A batch takes at most 32,768 bytes of data; with this call it would take 33,0\d\d\.$/)
  })

  it('one site’s calls; another site’s are named', async () => {
    const { db } = await env()
    await addToBatch(db, CHAIN, SAFE, item(SITE, [eth(1n)]))
    expect(otherSites(await openBatch(db, CHAIN, SAFE), SITE)).toEqual([])
    await addToBatch(db, CHAIN, SAFE, item('https://dapp.example', [eth(2n)], { via: 'A dapp' }))
    expect(otherSites(await openBatch(db, CHAIN, SAFE), SITE)).toEqual(['A dapp (through WalletConnect)'])
    expect(otherSites(await openBatch(db, CHAIN, SAFE), 'https://dapp.example')).toEqual([SITE])
  })
})

describe('what the waiting sites are told', () => {
  it('a removed call’s site and a discarded batch’s sites: rejected', async () => {
    const { db } = await env()
    const a = site()
    const b = site()
    const i1 = await addToBatch(db, CHAIN, SAFE, item(SITE, [eth(1n)]), a.waiter)
    await addToBatch(db, CHAIN, SAFE, item(SITE, [eth(2n)]), b.waiter)
    await removeFromBatch(db, CHAIN, SAFE, i1.id)
    expect(a.told.error).toMatchObject({ code: CODE.rejected, message: 'the member took the call out of the batch' })
    expect(b.told).toEqual({})
    expect(callsOf((await openBatch(db, CHAIN, SAFE)).items)).toEqual([eth(2n)])
    await discardBatch(db, CHAIN, SAFE)
    expect(b.told.error).toMatchObject({ code: CODE.rejected, message: 'the member discarded the batch' })
    expect(await openBatches(db)).toEqual([])
    expect(await setting(db, `batch:${CHAIN}:${SAFE.toLowerCase()}`)).toBeUndefined()
  })

  it('a page left: its site no longer waits, and its call stays until the member removes it', async () => {
    const { db } = await env()
    const a = site(7)
    const i1 = await addToBatch(db, CHAIN, SAFE, item(SITE, [eth(1n)]), a.waiter)
    forgetTab(8)
    expect(waiting(i1.id)).toBe(true)
    forgetTab(7)
    expect(waiting(i1.id)).toBe(false)
    expect(a.told.error).toMatchObject({ code: 4900 })
    expect((await openBatch(db, CHAIN, SAFE)).items).toHaveLength(1)
  })

  it('once signed: each site its own answer, the signed calls out of the batch, calls added meanwhile kept', async () => {
    const { db } = await env()
    const a = site()
    const b = site()
    const c = site()
    const i1 = await addToBatch(db, CHAIN, SAFE, item(SITE, [eth(1n)]), a.waiter)
    const i2 = await addToBatch(db, CHAIN, SAFE, item(SITE, [eth(2n), approve(3n)], { appId: 'its-own-id' }), b.waiter)
    const i3 = await addToBatch(db, CHAIN, SAFE, item(SITE, [eth(4n), eth(5n)]), c.waiter)
    const signed = [i1, i2]
    const late = await addToBatch(db, CHAIN, SAFE, item(SITE, [eth(6n)]))
    await closeSigned(db, CHAIN, SAFE, [...signed, i3], { hash: `0x${HASH.slice(2).toUpperCase()}` as Hex, nonce: 4, direct: true })
    answerItems([...signed, i3], TX, HASH)
    expect(a.told.result).toBe(TX)
    expect(b.told.result).toEqual({ id: 'its-own-id' })
    expect(c.told.result).toEqual({ id: HASH })
    expect((await openBatch(db, CHAIN, SAFE)).items.map((i) => i.id)).toEqual([late.id])
    const rec = await setting<SentBatch>(db, `batch:sent:${HASH}`)
    expect(rec).toMatchObject({ safeTxHash: HASH, chain: CHAIN, safe: SAFE, nonce: 4, calls: 5, direct: true, sites: [{ origin: SITE }, { origin: SITE, appId: 'its-own-id' }, { origin: SITE }] })
  })
})

describe('EIP-5792', () => {
  const S = { chain: CHAIN, safe: SAFE }

  it('wallet_getCapabilities: atomic on the Safe’s chain, for the site’s Safe only', () => {
    const ours = { '0xaa36a7': { atomic: { status: 'supported' }, atomicBatch: { supported: true } } }
    expect(capabilities(S, [SAFE])).toEqual(ours)
    expect(capabilities(S, [SAFE.toLowerCase(), ['0x1', '0xaa36a7']])).toEqual(ours)
    expect(capabilities(S, [])).toEqual(ours)
    expect(capabilities(S, [SAFE, ['0x1']])).toEqual({})
    expect(() => capabilities(S, [OTHER])).toThrow(expect.objectContaining({ code: 4100 }))
  })

  it('wallet_sendCalls: its calls checked as any call, its id kept, its limits', async () => {
    const { db } = await env()
    const bundle = (more: Record<string, unknown> = {}) => [
      { version: '2.0.0', chainId: '0xaa36a7', from: SAFE, atomicRequired: true, calls: [{ to: OTHER, value: '0x1' }, { to: TOKEN, data: approve(9n).data }], ...more },
    ]
    expect(await sendCallsWant(db, SITE, S, bundle())).toEqual({ kind: 'calls', calls: [eth(1n), approve(9n)] })
    expect(await sendCallsWant(db, SITE, S, bundle({ id: 'abc' }))).toEqual({ kind: 'calls', calls: [eth(1n), approve(9n)], id: 'abc' })
    // refused at once
    expect(await failure(sendCallsWant(db, SITE, S, bundle({ chainId: '0x1' })))).toMatchObject({ code: 5710 })
    expect(await failure(sendCallsWant(db, SITE, S, bundle({ from: OTHER })))).toMatchObject({ code: CODE.params })
    expect(await failure(sendCallsWant(db, SITE, S, bundle({ calls: [] })))).toMatchObject({ code: CODE.params })
    expect(await failure(sendCallsWant(db, SITE, S, bundle({ calls: Array.from({ length: 11 }, () => ({ to: OTHER })) })))).toMatchObject({ code: 5740 })
    expect(await failure(sendCallsWant(db, SITE, S, bundle({ calls: [{ to: OTHER, data: `0x${'00'.repeat(33_000)}` }] })))).toMatchObject({ code: 5740 })
    expect(await failure(sendCallsWant(db, SITE, S, bundle({ capabilities: { paymasterService: { url: 'x' } } })))).toMatchObject({ code: CODE.capability })
    expect(await sendCallsWant(db, SITE, S, bundle({ capabilities: { paymasterService: { optional: true } } }))).toMatchObject({ kind: 'calls' })
    expect(await failure(sendCallsWant(db, SITE, S, bundle({ calls: [{ to: OTHER, capabilities: { x: { optional: false } } }] })))).toMatchObject({ code: CODE.capability })
    expect(await failure(sendCallsWant(db, SITE, S, bundle({ id: 5 })))).toMatchObject({ code: CODE.params })
    expect(await failure(sendCallsWant(db, SITE, S, bundle({ id: 'x'.repeat(8195) })))).toMatchObject({ code: CODE.params })
    // a call that changes the Safe's owners: refused to a dapp, in a batch as alone
    const addOwner = encodeFunctionData({ abi: parseAbi(['function addOwnerWithThreshold(address,uint256)']), functionName: 'addOwnerWithThreshold', args: [OTHER, 1n] })
    expect(await failure(sendCallsWant(db, SITE, S, bundle({ calls: [{ to: OTHER }, { to: SAFE, data: addOwner }] })))).toMatchObject({ code: CODE.rejected })
    // an id the site gave before, in its batch or sent: refused; another site may use it
    await addToBatch(db, CHAIN, SAFE, item(SITE, [eth(1n), eth(2n)], { appId: 'abc' }))
    expect(await failure(sendCallsWant(db, SITE, S, bundle({ id: 'abc' })))).toMatchObject({ code: 5720 })
    expect(await sendCallsWant(db, SITE2, S, bundle({ id: 'abc' }))).toMatchObject({ id: 'abc' })
  })

  it('wallet_getCallsStatus: pending in the batch; unknown to other sites; refused ids', async () => {
    const e = await env()
    await addToBatch(e.db, CHAIN, SAFE, item(SITE, [eth(1n), eth(2n)], { appId: 'abc' }))
    expect(await callsStatusOf(e, SITE, { chain: CHAIN, safe: SAFE }, ['abc'])).toEqual({ version: '2.0.0', id: 'abc', chainId: '0xaa36a7', atomic: true, status: 100 })
    expect(await failure(callsStatusOf(e, SITE2, { chain: CHAIN, safe: SAFE }, ['abc']))).toMatchObject({ code: CODE.unknownBundle })
    expect(await failure(callsStatusOf(e, SITE, { chain: CHAIN, safe: SAFE }, [HASH]))).toMatchObject({ code: CODE.unknownBundle })
    expect(await failure(callsStatusOf(e, SITE, { chain: CHAIN, safe: SAFE }, []))).toMatchObject({ code: CODE.params })
  })

  it('a sent batch’s status: through the relayer, the queues and the chain', async () => {
    const rec: SentBatch = { safeTxHash: HASH, chain: CHAIN, safe: SAFE, nonce: 4, calls: 2, sites: [{ origin: SITE }], direct: true, at: 0 }
    const log = (topic: Hex) => ({ address: SAFE, topics: [topic, HASH], data: pad('0x0', { size: 32 }) })
    const receipt = (topic: Hex) => ({ transactionHash: TX, blockHash: HASH, blockNumber: '0x10' as Hex, gasUsed: '0x5208' as Hex, logs: [log(topic)] })
    const src = (over: Partial<StatusSource>): StatusSource => ({
      relayer: async () => null,
      safeNonce: async () => 4,
      serviceTx: async () => null,
      executedAt: async () => [],
      receipt: async () => receipt(EXECUTION_SUCCESS),
      ...over,
    })
    const base = { version: '2.0.0', id: 'mine', chainId: toHex(CHAIN), atomic: true }
    expect(await statusOf(rec, 'mine', src({}))).toEqual({ ...base, status: 100 })
    // the relayer included it
    const included = { status: 'included', txHash: TX } as any
    const ok = await statusOf(rec, 'mine', src({ relayer: async () => included }))
    expect(ok).toMatchObject({ ...base, status: 200, receipts: [{ transactionHash: TX, status: '0x1' }] })
    expect(await statusOf(rec, 'mine', src({ relayer: async () => included, receipt: async () => receipt(EXECUTION_FAILURE) }))).toMatchObject({ status: 500 })
    // the receipt isn't there yet: still pending
    expect(await statusOf(rec, 'mine', src({ relayer: async () => included, receipt: async () => null }))).toMatchObject({ status: 100 })
    // refused by the relayer, or another transaction used the nonce
    expect(await statusOf(rec, 'mine', src({ relayer: async () => ({ status: 'refused' }) as any }))).toEqual({ ...base, status: 400 })
    expect(await statusOf(rec, 'mine', src({ safeNonce: async () => 5, executedAt: async () => [TX] }))).toEqual({ ...base, status: 400 })
    // proposed: executed by the owners, as a queue saw it
    expect(await statusOf(rec, HASH, src({ safeNonce: async () => 5, serviceTx: async () => ({ isExecuted: true, transactionHash: TX }) }))).toMatchObject({ id: HASH, status: 200 })
  })
})

describe('sites that flood the member', () => {
  it('three rejections within two minutes quiet a site for five minutes; the member may allow it again', () => {
    expect(QUIET).toEqual({ waitingPerSite: 4, rejects: 3, withinMs: 120_000, forMs: 300_000 })
    const t = 1_000_000
    noteRejected(SITE, t)
    noteRejected(SITE, t + 130_000)
    noteRejected(SITE, t + 140_000)
    // the first fell out of the two minutes
    expect(quietRefusal(SITE, 0, t + 141_000)).toBeNull()
    noteRejected(SITE, t + 150_000)
    expect(quietRefusal(SITE, 0, t + 151_000)).toMatchObject({ code: CODE.rejected, message: expect.stringContaining('for 5 more minutes') })
    expect(quietRefusal(SITE2, 0, t + 151_000)).toBeNull()
    expect(quietSites(t + 151_000)).toEqual([{ origin: SITE, until: t + 450_000 }])
    expect(quietRefusal(SITE, 0, t + 450_001)).toBeNull()
    noteRejected(SITE2, t)
    noteRejected(SITE2, t)
    noteRejected(SITE2, t)
    expect(quietRefusal(SITE2, 0, t + 1)).not.toBeNull()
    allowAgain(SITE2)
    expect(quietRefusal(SITE2, 0, t + 1)).toBeNull()
  })

  it('at most four of a site’s requests wait at once', () => {
    expect(quietRefusal(SITE, 3)).toBeNull()
    expect(quietRefusal(SITE, 4)).toMatchObject({ code: LIMIT_EXCEEDED })
  })
})

describe('through the panel’s requests', () => {
  async function connected() {
    const e = await env()
    const c = answer(e, DEV, SITE, 1, 'eth_requestAccounts', [])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    await connectSite(e.db, asks()[0], SAFE)
    await c
    return e
  }

  it('wallet_sendCalls waits for the member with its calls; the capabilities say atomic; not through WalletConnect', async () => {
    const e = await connected()
    expect(await answer(e, DEV, SITE, 1, 'wallet_getCapabilities', [SAFE])).toEqual({ '0xaa36a7': { atomic: { status: 'supported' }, atomicBatch: { supported: true } } })
    const p = answer(e, DEV, SITE, 1, 'wallet_sendCalls', [{ version: '2.0.0', chainId: '0xaa36a7', atomicRequired: true, calls: [{ to: OTHER, value: '0x1' }, { to: OTHER, value: '0x2' }] }])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    const a = asks()[0]
    expect(a.want).toEqual({ kind: 'calls', calls: [eth(1n), eth(2n)] })
    // put in the batch: out of the queue, answered once the batch is out
    const it = await addToBatch(e.db, CHAIN, SAFE, item(SITE, [eth(1n), eth(2n)]), { tabId: 1, done: a.done, fail: a.fail })
    setAside(a)
    expect(asks()).toHaveLength(0)
    answerItems([it], TX, HASH)
    expect(await p).toEqual({ id: HASH })
    // a dapp through WalletConnect isn't offered them
    const via = { name: 'A dapp', url: 'https://dapp.example', id: 1 }
    const site = { origin: 'https://dapp.example', chain: CHAIN, safe: SAFE, at: 0 }
    for (const m of ['wallet_sendCalls', 'wallet_getCallsStatus', 'wallet_getCapabilities']) {
      expect(await failure(answerSite(e, { origin: site.origin, tabId: null, via }, site, m, [{ calls: [{ to: OTHER }] }]))).toMatchObject({ code: CODE.unsupported })
    }
  })

  it('a site whose requests the member rejected three times is refused at once, without asking', async () => {
    const e = await connected()
    for (let i = 0; i < 3; i++) {
      const p = answer(e, DEV, SITE, 1, 'eth_sendTransaction', [{ to: OTHER, value: '0x1' }])
      await vi.waitFor(() => expect(asks()).toHaveLength(1))
      reject(asks()[0])
      expect(await failure(p)).toMatchObject({ code: CODE.rejected })
    }
    expect(await failure(answer(e, DEV, SITE, 1, 'eth_sendTransaction', [{ to: OTHER, value: '0x1' }]))).toMatchObject({ code: CODE.rejected, message: expect.stringContaining('refuses its requests') })
    expect(asks()).toHaveLength(0)
    expect(quietSites().map((q) => q.origin)).toEqual([SITE])
    // reads still pass; the member lets it ask again
    allowAgain(SITE)
    const p = answer(e, DEV, SITE, 1, 'eth_sendTransaction', [{ to: OTHER, value: '0x1' }])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    asks()[0].done(TX)
    expect(await p).toBe(TX)
  })

  it('a fifth waiting request of one site is refused at once', async () => {
    const e = await connected()
    const waitingOnes = Array.from({ length: 4 }, () => answer(e, DEV, SITE, 1, 'eth_sendTransaction', [{ to: OTHER, value: '0x1' }]))
    for (const w of waitingOnes) w.catch(() => {})
    await vi.waitFor(() => expect(asks()).toHaveLength(4))
    expect(await failure(answer(e, DEV, SITE, 1, 'eth_sendTransaction', [{ to: OTHER, value: '0x1' }]))).toMatchObject({ code: LIMIT_EXCEEDED })
    expect(asks()).toHaveLength(4)
  })
})
