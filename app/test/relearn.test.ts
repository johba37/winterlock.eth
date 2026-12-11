// The relearn step's chain reading (src/lib/relearn.ts): the number and the reset under which a
// chain applied the update of the owner's admin key to the device's key, from the owner's state at
// one block and its latest Updated log up to that block, scanned back in ranges the endpoint takes,
// within a budget; never a guess. The chains are stand-in clients; the core parses the owner's
// words. No network.

import { type Address, concat, encodeFunctionData, keccak256, pad, size, slice, toHex } from 'viem'
import { describe, expect, it } from 'vitest'
import { BoardError, CODE, adoptRefused } from '../src/board/client'
import type { Ctx } from '../src/lib/chain'
import type { Hex, KeyRef, OpRecord } from '../src/lib/db'
import { BUDGET, type Finding, type Records, type Source, UPDATED, UPDATE_ABI, UPDATE_DOMAIN, latestUpdated, lookChains, lookOn, moveSource, sum, updateDigest } from '../src/lib/relearn'
import { directCore, randAddress } from './helpers'

const core = directCore()
const OWNER = randAddress()
const VERIFIER = randAddress()
const key = (b: number): KeyRef => ({ verifier: VERIFIER, key: toHex(new Uint8Array(32).fill(b)) as Hex })
const K = key(0xb0)
const OLD = key(0xa0)

interface Log {
  number: number
  key: KeyRef
  reset: boolean
  block: bigint
  index?: number
  address?: Address
}

interface Chain {
  head: bigint
  /** the owner's admin key and counter at the head; none: no code */
  admin?: KeyRef
  counter?: number
  logs: Log[]
  /** the widest range eth_getLogs takes */
  maxRange?: bigint
  /** refuses every range below this block */
  oldest?: bigint
  asked: { from: bigint; to: bigint }[]
  /** the verifier calls asked */
  calls?: number
}

const chain = (c: Partial<Chain>): Chain => ({ head: 120_000n, admin: K, counter: 2, logs: [], asked: [], ...c })

/** A stand-in client: the owner's code and words at the head, and its Updated logs. */
function standIn(c: Chain): Ctx {
  const word0 = c.admin ? concat([c.admin.verifier, pad(toHex(c.counter ?? 0), { size: 12 })]) : pad('0x00')
  const word1 = c.admin ? c.admin.key : pad('0x00')
  const client = {
    getBlockNumber: async () => c.head,
    getCode: async ({ blockNumber }: { blockNumber: bigint }) => {
      expect(blockNumber).toBe(c.head)
      return c.admin ? '0x6000' : '0x'
    },
    getStorageAt: async ({ slot, blockNumber }: { slot: Hex; blockNumber: bigint }) => {
      expect(blockNumber).toBe(c.head)
      return BigInt(slot) === 0n ? word0 : BigInt(slot) === 1n ? word1 : pad('0x00')
    },
    request: async ({ method, params }: { method: string; params: any[] }) => {
      if (method === 'eth_call') {
        // a stand-in verifier: key | digest | signature, the signature being sign(key, digest)
        expect(params[1]).toBe(toHex(c.head))
        c.calls = (c.calls ?? 0) + 1
        const d = params[0].data as Hex
        const ok = size(d) === 96 && slice(d, 64, 96) === keccak256(slice(d, 0, 64))
        return pad(ok ? '0x01' : '0x00')
      }
      if (method !== 'eth_getLogs') throw new Error(`unexpected ${method}`)
      const f = params[0]
      const from = BigInt(f.fromBlock)
      const to = BigInt(f.toBlock)
      expect(f.topics).toEqual([UPDATED])
      if (c.maxRange !== undefined && to - from + 1n > c.maxRange) throw Object.assign(new Error('refused'), { details: `exceed maximum block range: ${c.maxRange}` })
      if (c.oldest !== undefined && from < c.oldest) throw Object.assign(new Error('refused'), { details: 'pruned history unavailable' })
      c.asked.push({ from, to })
      return c.logs
        .filter((l) => l.block >= from && l.block <= to && (l.address ?? OWNER).toLowerCase() === f.address.toLowerCase())
        .map((l) => ({
          address: (l.address ?? OWNER).toLowerCase(),
          topics: [UPDATED, pad(toHex(l.number))],
          data: concat([pad(l.key.verifier), l.key.key, pad(toHex(l.reset ? 1 : 0))]),
          blockNumber: toHex(l.block),
          logIndex: toHex(l.index ?? 0),
        }))
    },
  }
  return { chain: {} as never, rpcUrl: '', client: client as never }
}

const src = (name: string, c: Chain): Source => ({ name, ctx: standIn(c) })

describe('the relearn step reads the chains', () => {
  it('AdminOwner’s Updated topic', () => {
    expect(UPDATED).toBe('0x1a8a478ecd77da4ea05157bbce807308bdcef52507bae5d7af9403d7a876619a')
  })

  it('found: the latest Updated log up to the block names the key, under a number within the counter; the scan stops there', async () => {
    const c = chain({
      counter: 3,
      logs: [
        { number: 1, key: OLD, reset: false, block: 100n },
        { number: 2, key: K, reset: true, block: 60_000n, index: 4 },
        // an older log in the same range: the latest one counts
        { number: 1, key: OLD, reset: false, block: 59_000n, index: 9 },
      ],
    })
    const f = await lookChains([src('Sepolia', c)], core, OWNER, K)
    expect(f).toMatchObject({ kind: 'found', number: 2, reset: true })
    expect(f.chains[0]).toMatchObject({ kind: 'found', block: 120_000n, at: 60_000n })
    // back from the head in ranges of 50,000; it stops at the range that held a log
    expect(c.asked).toEqual([
      { from: 70_001n, to: 120_000n },
      { from: 20_001n, to: 70_000n },
    ])
  })

  it('halves a range the endpoint refuses, and goes on', async () => {
    const c = chain({ maxRange: 10_000n, logs: [{ number: 2, key: K, reset: false, block: 100_000n }] })
    const f = await lookChains([src('Sepolia', c)], core, OWNER, K)
    expect(f).toMatchObject({ kind: 'found', number: 2, reset: false })
    expect(c.asked.every((r) => r.to - r.from + 1n <= 10_000n)).toBe(true)
  })

  it('the key differs: on a chain whose admin key isn’t the device’s, nothing to relearn', async () => {
    const c = chain({ admin: OLD, logs: [{ number: 2, key: K, reset: false, block: 100_000n }] })
    const f = await lookChains([src('Sepolia', c)], core, OWNER, K)
    expect(f.kind).toBe('not-admin')
    expect(f.chains[0].kind).toBe('other')
    // its logs aren't read
    expect(c.asked).toEqual([])
    // no owner there at all
    const none = await lookChains([src('Sepolia', chain({ admin: undefined }))], core, OWNER, K)
    expect(none.kind).toBe('not-admin')
  })

  it('the key differs: the latest Updated log names another key than the admin key at that block: unsure', async () => {
    const c = chain({ counter: 3, logs: [{ number: 2, key: K, reset: false, block: 90_000n }, { number: 3, key: OLD, reset: false, block: 110_000n }] })
    const f = await lookChains([src('Sepolia', c)], core, OWNER, K)
    expect(f.kind).toBe('unsure')
    expect(f.chains[0]).toMatchObject({ kind: 'unsure', why: expect.stringContaining('names another key') })
  })

  it('N > counter: unsure', async () => {
    const c = chain({ counter: 2, logs: [{ number: 5, key: K, reset: false, block: 110_000n }] })
    const f = await lookChains([src('Sepolia', c)], core, OWNER, K)
    expect(f.kind).toBe('unsure')
    expect(f.chains[0]).toMatchObject({ kind: 'unsure', why: expect.stringContaining('past the 2 operations') })
  })

  it('no log within the budget: says how far it got, and goes on further back when asked; never a guess', async () => {
    const c = chain({ head: 5_000_000n, logs: [{ number: 2, key: K, reset: false, block: 4_720_000n }] })
    const first = await lookChains([src('Sepolia', c)], core, OWNER, K, undefined, 3)
    expect(first.kind).toBe('more')
    expect(first.chains[0]).toMatchObject({ kind: 'more', block: 5_000_000n, counter: 2, from: 4_850_001n })
    expect(c.asked).toHaveLength(3)
    // further back: from where it stopped, against the state read before (no new read of the head)
    c.head = 6_000_000n
    const next = await lookChains([src('Sepolia', c)], core, OWNER, K, first, 3)
    expect(next).toMatchObject({ kind: 'found', number: 2 })
    expect(next.chains[0]).toMatchObject({ block: 5_000_000n })
    expect(c.asked[3]).toEqual({ from: 4_800_001n, to: 4_850_000n })
  })

  it('no log at all down to block 0: unsure, not a guess', async () => {
    const c = chain({ head: 60_000n, logs: [] })
    const f = await lookChains([src('Sepolia', c)], core, OWNER, K)
    expect(f.kind).toBe('unsure')
    expect(f.chains[0]).toMatchObject({ kind: 'unsure', why: expect.stringContaining('may not keep logs that old') })
  })

  it('an endpoint that refuses even the smallest range: unsure, with its words', async () => {
    const c = chain({ oldest: 119_000n, logs: [{ number: 2, key: K, reset: false, block: 50_000n }] })
    const f = await lookChains([src('Sepolia', c)], core, OWNER, K)
    expect(f.kind).toBe('unsure')
    expect(f.chains[0]).toMatchObject({ kind: 'unsure', why: expect.stringContaining('pruned history unavailable') })
  })

  it('a log of another address, or another event shape, is not read', async () => {
    const c = chain({ logs: [{ number: 2, key: K, reset: false, block: 110_000n, address: randAddress() }, { number: 2, key: K, reset: false, block: 100_000n }] })
    const at = await latestUpdated(standIn(c), OWNER, 120_000n)
    expect(at.log).toMatchObject({ number: 2, block: 100_000n })
  })

  it('chains disagree: different numbers, or the same number with another reset, stop the step', async () => {
    const a = chain({ counter: 2, logs: [{ number: 2, key: K, reset: false, block: 110_000n }] })
    const b = chain({ counter: 3, logs: [{ number: 3, key: K, reset: false, block: 110_000n }] })
    const f = await lookChains([src('Sepolia', a), src('Gnosis', b)], core, OWNER, K)
    expect(f.kind).toBe('disagree')
    expect(f.chains.map((c) => (c.kind === 'found' ? c.number : null))).toEqual([2, 3])
    const reset = chain({ counter: 2, logs: [{ number: 2, key: K, reset: true, block: 110_000n }] })
    expect((await lookChains([src('Sepolia', chain({ logs: [{ number: 2, key: K, reset: false, block: 110_000n }] })), src('Gnosis', reset)], core, OWNER, K)).kind).toBe('disagree')
  })

  it('chains agree, or only one holds the key: found; one that can’t say holds the step back', async () => {
    const two = await lookChains(
      [src('Sepolia', chain({ logs: [{ number: 2, key: K, reset: false, block: 110_000n }] })), src('Gnosis', chain({ head: 9_000n, logs: [{ number: 2, key: K, reset: false, block: 8_000n }] }))],
      core,
      OWNER,
      K,
    )
    expect(two).toMatchObject({ kind: 'found', number: 2, reset: false })
    const oneOther = await lookChains([src('Sepolia', chain({ logs: [{ number: 2, key: K, reset: false, block: 110_000n }] })), src('Gnosis', chain({ admin: OLD }))], core, OWNER, K)
    expect(oneOther).toMatchObject({ kind: 'found', number: 2 })
    const oneUnsure = await lookChains([src('Sepolia', chain({ logs: [{ number: 2, key: K, reset: false, block: 110_000n }] })), src('Gnosis', chain({ head: 60_000n }))], core, OWNER, K)
    expect(oneUnsure.kind).toBe('unsure')
  })

  it('a chain that can’t be read is unsure', async () => {
    const broken: Source = { name: 'Sepolia', ctx: { chain: {} as never, rpcUrl: '', client: { getBlockNumber: async () => Promise.reject(new Error('no answer')) } as never } }
    const look = await lookOn(broken, core, OWNER, K)
    expect(look).toMatchObject({ kind: 'unsure', why: 'no answer' })
  })

  it('the sum: a disagreement first, then a chain that can’t say, then one that needs more, then found', () => {
    const found = (chain: string, number: number) => ({ chain, kind: 'found' as const, block: 1n, number, reset: false, at: 1n })
    const more = { chain: 'C', kind: 'more' as const, block: 1n, counter: 1, from: 1n }
    const unsure = { chain: 'D', kind: 'unsure' as const, why: 'x' }
    const kinds = (chains: Finding['chains']) => sum(chains).kind
    expect(kinds([found('A', 2), found('B', 3), unsure, more])).toBe('disagree')
    expect(kinds([found('A', 2), unsure, more])).toBe('unsure')
    expect(kinds([found('A', 2), more])).toBe('more')
    expect(kinds([found('A', 2), { chain: 'B', kind: 'other' }])).toBe('found')
    expect(kinds([{ chain: 'B', kind: 'other' }])).toBe('not-admin')
    expect(kinds([])).toBe('not-admin')
  })
})

describe('where the logs can’t settle it: a signed update whose two signatures hold', () => {
  /** the stand-in verifier's signature: keccak256(key | digest) */
  const sign = (k: KeyRef, digest: Hex) => keccak256(concat([k.key, digest]))
  const FIRST = key(0x90)
  const SLOT_KEY = key(0x55)
  /** operation 1, a slot's key put in by the first admin key, answered in this browser */
  const op1: OpRecord = { owner: OWNER.toLowerCase(), number: 1, op: { kind: 'set', slot: 1, was: null, key: SLOT_KEY }, request: '', call: '0x01', at: 0 }
  /** update `n` to `to`, signed by `admin` as the current key and by `by` as the new one */
  const update = (n: number, to: KeyRef, reset: boolean, admin: KeyRef, by: KeyRef = to) => {
    const d = updateDigest(OWNER, n, to, reset)
    return encodeFunctionData({ abi: UPDATE_ABI, functionName: 'update', args: [to.verifier, to.key, reset, sign(admin, d), sign(by, d)] })
  }
  const mineUpdate = (n: number, call: Hex): OpRecord => ({ owner: OWNER.toLowerCase(), number: n, op: { kind: 'update', key: K, reset: false }, request: '', call, at: 0 })
  const records = (r: Partial<Records>) => {
    const recs: Records = { firstAdmin: FIRST, mine: [op1], relayer: [], ...r }
    let read = 0
    const fn = async () => {
      read++
      return recs
    }
    return { fn, reads: () => read }
  }
  /** a chain that keeps no logs as old as the update (as Sepolia's publicnode.com) */
  const pruned = () => chain({ oldest: 110_000n, logs: [{ number: 2, key: K, reset: false, block: 5_000n }] })

  it('the digest is AdminOwner’s: UPDATE_DOMAIN, owner, number, verifier, key, reset, each a word', () => {
    expect(UPDATE_DOMAIN).toBe('0x063e6325ca3bcc3aa2243aab7d437c235d02f6987f2aaa720d0c12cc17633a00')
    const words = concat([UPDATE_DOMAIN, pad(OWNER), pad(toHex(7)), pad(K.verifier), K.key, pad(toHex(1))])
    expect(updateDigest(OWNER, 7, K, true)).toBe(keccak256(words))
  })

  it('found: the endpoint refuses old blocks, and the relayer’s update to the key holds; its number and reset, with where it came from', async () => {
    const c = pruned()
    const r = records({ relayer: [{ number: 2, call: update(2, K, false, FIRST) }] })
    const f = await lookChains([src('Sepolia', c)], core, OWNER, K, undefined, BUDGET, r.fn)
    expect(f).toMatchObject({ kind: 'found', number: 2, reset: false })
    expect(f.chains[0]).toMatchObject({ kind: 'signed', block: 120_000n, number: 2, reset: false, from: ['relayer'] })
    // both signatures asked of the verifier
    expect(c.calls).toBe(2)
  })

  it('found: kept by both this browser and the relayer; and where the scan reaches block 0, or runs out of requests', async () => {
    const call = update(2, K, false, FIRST)
    const both = records({ mine: [op1, mineUpdate(2, call)], relayer: [{ number: 2, call }] })
    const f = await lookChains([src('Sepolia', pruned())], core, OWNER, K, undefined, BUDGET, both.fn)
    expect(f.chains[0]).toMatchObject({ kind: 'signed', number: 2, from: ['browser', 'relayer'] })
    const zero = await lookChains([src('Sepolia', chain({ head: 60_000n }))], core, OWNER, K, undefined, BUDGET, both.fn)
    expect(zero.chains[0]).toMatchObject({ kind: 'signed', number: 2 })
    const budget = await lookChains([src('Sepolia', chain({ head: 5_000_000n }))], core, OWNER, K, undefined, 2, both.fn)
    expect(budget.chains[0]).toMatchObject({ kind: 'signed', number: 2 })
  })

  it('the logs settle it: the records aren’t read', async () => {
    const r = records({ relayer: [{ number: 2, call: update(2, K, false, FIRST) }] })
    const f = await lookChains([src('Sepolia', chain({ logs: [{ number: 2, key: K, reset: false, block: 110_000n }] }))], core, OWNER, K, undefined, BUDGET, r.fn)
    expect(f.chains[0].kind).toBe('found')
    expect(r.reads()).toBe(0)
  })

  it('the key’s own signature isn’t valid: unsure, and why', async () => {
    const r = records({ relayer: [{ number: 2, call: update(2, K, false, FIRST, OLD) }] })
    const f = await lookChains([src('Sepolia', pruned())], core, OWNER, K, undefined, BUDGET, r.fn)
    expect(f.kind).toBe('unsure')
    expect(f.chains[0]).toMatchObject({ kind: 'unsure', why: expect.stringContaining('its signature by this key isn’t valid') })
  })

  it('the admin key’s signature isn’t valid, or the admin key before it isn’t known: unsure, and why', async () => {
    // signed by another key than the admin key the walk gives below 2 (the first one)
    const other = records({ relayer: [{ number: 2, call: update(2, K, false, OLD) }] })
    const f = await lookChains([src('Sepolia', pruned())], core, OWNER, K, undefined, BUDGET, other.fn)
    expect(f.chains[0]).toMatchObject({ kind: 'unsure', why: expect.stringContaining('its signature by the admin key before it isn’t valid') })
    // operation 1 in neither list: the walk doesn't reach 2
    const gap = records({ mine: [], relayer: [{ number: 2, call: update(2, K, false, FIRST) }] })
    const g = await lookChains([src('Sepolia', pruned())], core, OWNER, K, undefined, BUDGET, gap.fn)
    expect(g.chains[0]).toMatchObject({ kind: 'unsure', why: expect.stringContaining('don’t hold every operation before it') })
    // no first admin key
    const none = records({ firstAdmin: null, relayer: [{ number: 2, call: update(2, K, false, FIRST) }] })
    expect((await lookChains([src('Sepolia', pruned())], core, OWNER, K, undefined, BUDGET, none.fn)).kind).toBe('unsure')
  })

  it('a number past the chain’s counter: unsure', async () => {
    const r = records({ mine: [op1, { ...op1, number: 2, op: { kind: 'set', slot: 2, was: null, key: SLOT_KEY } }], relayer: [{ number: 3, call: update(3, K, false, FIRST) }] })
    const f = await lookChains([src('Sepolia', pruned())], core, OWNER, K, undefined, BUDGET, r.fn)
    expect(f.chains[0]).toMatchObject({ kind: 'unsure', why: expect.stringContaining('past the 2 operations') })
  })

  it('candidates that hold under different numbers or resets: disagree', async () => {
    const r = records({ mine: [op1, mineUpdate(2, update(2, K, false, FIRST))], relayer: [{ number: 2, call: update(2, K, true, FIRST) }] })
    const f = await lookChains([src('Sepolia', pruned())], core, OWNER, K, undefined, BUDGET, r.fn)
    expect(f.kind).toBe('disagree')
    expect(f.chains[0]).toMatchObject({
      kind: 'disagree',
      updates: [
        { number: 2, reset: false, from: ['browser'] },
        { number: 2, reset: true, from: ['relayer'] },
      ],
    })
  })

  it('no candidate: the chain stays as its logs left it (unsure, or more)', async () => {
    const r = records({ relayer: [{ number: 2, call: update(2, OLD, false, FIRST) }] })
    const f = await lookChains([src('Sepolia', pruned())], core, OWNER, K, undefined, BUDGET, r.fn)
    expect(f.kind).toBe('unsure')
    expect(f.chains[0]).toMatchObject({ kind: 'unsure', why: expect.stringMatching(/pruned history unavailable.*Neither this browser nor the relayer holds a signed update to this key/) })
    const unread = records({ relayer: [], unread: 'The relayer didn’t answer.' })
    expect((await lookChains([src('Sepolia', pruned())], core, OWNER, K, undefined, BUDGET, unread.fn)).chains[0]).toMatchObject({ why: expect.stringContaining('The relayer’s list couldn’t be read') })
    const more = await lookChains([src('Sepolia', chain({ head: 5_000_000n }))], core, OWNER, K, undefined, 2, r.fn)
    expect(more.chains[0].kind).toBe('more')
    // without records (as before): the same
    expect((await lookChains([src('Sepolia', pruned())], core, OWNER, K)).kind).toBe('unsure')
  })

  it('where the texts say the move came from: only the chains whose logs show it applied; with none, the signed update', () => {
    const signed = { chain: 'Gnosis', kind: 'signed' as const, block: 1n, number: 2, reset: false, from: ['relayer' as const] }
    const found = (chain: string) => ({ chain, kind: 'found' as const, block: 1n, number: 2, reset: false, at: 1n })
    const f = (chains: Finding['chains']) => sum(chains) as Extract<Finding, { kind: 'found' }>
    // a chain known from a signed update alone isn't said to have applied it
    expect(moveSource(f([found('Sepolia'), signed]))).toBe('which Sepolia applied')
    expect(moveSource(f([found('Sepolia'), found('Base')]))).toBe('which Sepolia and Base applied')
    expect(moveSource(f([signed]))).toBe('as the signed update below shows')
    expect(moveSource(f([signed, { chain: 'Base', kind: 'other' }]))).toBe('as the signed update below shows')
  })

  it('the sum: a signed chain counts as found; a chain whose signed updates disagree stops the step', () => {
    const signed = { chain: 'A', kind: 'signed' as const, block: 1n, number: 2, reset: false, from: ['relayer' as const] }
    const found = { chain: 'B', kind: 'found' as const, block: 1n, number: 2, reset: false, at: 1n }
    expect(sum([signed, found])).toMatchObject({ kind: 'found', number: 2 })
    expect(sum([signed, { ...found, number: 3 }]).kind).toBe('disagree')
    expect(sum([found, { chain: 'C', kind: 'disagree', updates: [] }]).kind).toBe('disagree')
  })
})

describe('the board’s refusals to relearn', () => {
  // the core's texts (core/src/admin.rs, SIGNED_FOR_OWN and ADOPTED_ONCE), as board 0.5.0 sends them
  const refused = (text: string) => new BoardError(CODE.REFUSED, text)
  it('SignedForOwn and AdoptedOnce are told apart; anything else is not one of them', () => {
    expect(adoptRefused(refused('this device has signed for its own owner; erase it and set it up with new words to become another owner\'s admin key'))).toBe('signed-for-own')
    expect(adoptRefused(refused('this device already became another owner\'s admin key; erase it and set it up with new words for another'))).toBe('adopted-once')
    // board 0.5.1's texts of the same two refusals
    expect(adoptRefused(refused("this device has signed for its own owner, so it doesn't become another owner's admin key; the app says what to do next"))).toBe('signed-for-own')
    expect(adoptRefused(refused("this device already became another owner's admin key; the app says what to do next"))).toBe('adopted-once')
    expect(adoptRefused(refused('this request is for another owner'))).toBeNull()
    expect(adoptRefused(new BoardError(CODE.REJECTED, 'rejected'))).toBeNull()
    expect(adoptRefused(new Error('this device has signed for its own owner'))).toBeNull()
  })
})

