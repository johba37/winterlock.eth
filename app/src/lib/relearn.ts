// The relearn step: a phone or a board set up again from words that had become another owner's
// admin key. An admin device serves one owner (device/src/admin.rs): the one its key makes, until it
// adopts another by signing, as the new key, the update of that owner's admin key to its own key
// (Ask::AsNewKey), only while its log is empty, once. A phone whose data was cleared, or a board
// erased and recovered from the same 12 words, has an empty log again: it serves the words' own
// owner and refuses every operation for the owner it had adopted (Refusal::OtherOwner).
//
// It learns that owner again as it learned it first: it signs again the same update, under the same
// number and with the same reset (`asNewKeyRequest`), and records the adoption again. It takes it
// only while its log has adopted nothing and signed nothing for its own owner; else it refuses
// (SignedForOwn, AdoptedOnce).
//
// The device can't read a chain, so the number and the reset come from a live chain here, never
// from this browser's records or the relayer's list: the number under which a chain applied "the
// admin key becomes K", K being the device's key. Asked to adopt the owner under a number no chain
// applied, the device would sign an update nobody has signed before; the update a chain applied
// already carries this signature, so signing it again gives nothing new. On each enabled chain:
//   - the owner's state at one block (`readOwner`): its admin key there must be K;
//   - the owner's latest Updated(number, verifier, key, reset) log up to that block, scanned back in
//     ranges the endpoint takes (halved while it refuses one), at most BUDGET requests at a time:
//     it must name K, under a number no greater than the counter at that block;
//   - the number and the reset are that log's.
// A scan that runs out of requests says how far it got and can go on further back; it never
// guesses. Chains that hold the owner with admin key K under different numbers (or resets) stop the
// step: the device can adopt the owner under one number only, and this browser doesn't pick one.

import { type Address, getAddress, isAddressEqual, keccak256, size, slice, toBytes, toHex } from 'viem'
import { readOwner, sameKey } from './admin-chain'
import { type Ctx, ctxFor, short, stripUrls } from './chain'
import { type ChainConfig, enabledChains } from './chains'
import type { Hex, KeyRef } from './db'
import type { Core } from './keylog'

/** AdminOwner's Updated(uint256 indexed number, address verifier, bytes32 key, bool reset): the
 * topic its update emits (contracts/src/safe/AdminOwner.sol), which the tests compare. */
export const UPDATED = keccak256(toBytes('Updated(uint256,address,bytes32,bool)'))

/** Blocks per eth_getLogs at first, halved down to MIN_SPAN while the endpoint refuses a range. */
const SPAN = 50_000n
const MIN_SPAN = 500n
/** At most this many requests for one scan on one chain; "look further back" gives as many again. */
export const BUDGET = 40

/** An Updated log, read. */
export interface UpdatedLog {
  number: number
  key: KeyRef
  reset: boolean
  block: bigint
}

/** Where one chain stands. */
export type ChainLook =
  /** the owner isn't there, or its admin key there isn't the device's key */
  | { chain: string; kind: 'other' }
  /** the chain applied the update to the device's key under `number`, with `reset` (its log at
   * block `at`), and its state at `block` holds that key */
  | { chain: string; kind: 'found'; block: bigint; number: number; reset: boolean; at: bigint }
  /** the scan ran out of requests: blocks `from` to `block` hold no Updated log of the owner; it
   * goes on from `from - 1` */
  | { chain: string; kind: 'more'; block: bigint; counter: number; from: bigint }
  /** the chain can't say: it wasn't read, the endpoint refused the ranges, or what it says doesn't
   * hold together */
  | { chain: string; kind: 'unsure'; why: string }

export type Finding =
  | { kind: 'found'; number: number; reset: boolean; chains: ChainLook[] }
  /** on no chain is the device's key the owner's admin key */
  | { kind: 'not-admin'; chains: ChainLook[] }
  /** a chain's scan ran out of requests: look further back */
  | { kind: 'more'; chains: ChainLook[] }
  /** chains name different updates */
  | { kind: 'disagree'; chains: ChainLook[] }
  | { kind: 'unsure'; chains: ChainLook[] }

/** A chain to read: its name, and a client for it. */
export interface Source {
  name: string
  ctx: Ctx
}

interface RawLog {
  address?: Address
  topics?: Hex[]
  data?: Hex
  blockNumber?: Hex | null
  logIndex?: Hex | null
  removed?: boolean
}

/** The endpoint's own words for a refusal (viem keeps them in `details`), without URL paths. */
function refusal(e: unknown): string {
  const d = (e as { details?: unknown } | null)?.details
  return typeof d === 'string' && d ? stripUrls(d.split('\n')[0]).slice(0, 300) : short(e)
}

/** An Updated log of `owner`, read; null for anything else. */
export function readUpdated(l: RawLog, owner: Address): (UpdatedLog & { index: number }) | null {
  if (l.removed || !l.address || !isAddressEqual(l.address, owner) || l.topics?.[0]?.toLowerCase() !== UPDATED || !l.topics[1] || !l.data || !l.blockNumber) return null
  if (size(l.data) !== 96) return null
  const n = BigInt(l.topics[1])
  if (n < 1n || n > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return {
    number: Number(n),
    key: { verifier: getAddress(slice(l.data, 12, 32)), key: slice(l.data, 32, 64).toLowerCase() as Hex },
    reset: BigInt(slice(l.data, 64, 96)) !== 0n,
    block: BigInt(l.blockNumber),
    index: l.logIndex ? Number(BigInt(l.logIndex)) : 0,
  }
}

/** The owner's latest Updated log at or before block `to`, back in ranges the endpoint takes, with
 * at most `budget` requests. `lowest`: the first block of the ranges read (to + 1 if none);
 * `refused`: the endpoint's answer where it took no smaller range. */
export async function latestUpdated(ctx: Ctx, owner: Address, to: bigint, budget = BUDGET): Promise<{ log?: UpdatedLog; lowest: bigint; refused?: string }> {
  let span = SPAN
  let end = to
  let lowest = to + 1n
  for (let n = 0; n < budget; n++) {
    const start = end - span + 1n > 0n ? end - span + 1n : 0n
    let got: RawLog[]
    try {
      got = (await ctx.client.request({ method: 'eth_getLogs', params: [{ address: owner, topics: [UPDATED], fromBlock: toHex(start), toBlock: toHex(end) }] } as never)) as RawLog[]
    } catch (e) {
      if (span <= MIN_SPAN) return { lowest, refused: refusal(e) }
      span = span / 2n < MIN_SPAN ? MIN_SPAN : span / 2n
      continue
    }
    lowest = start
    const logs = (Array.isArray(got) ? got : []).map((l) => readUpdated(l, owner)).filter((l) => !!l && l.block >= start && l.block <= end) as (UpdatedLog & { index: number })[]
    if (logs.length) {
      const last = logs.reduce((a, b) => (b.block > a.block || (b.block === a.block && b.index > a.index) ? b : a))
      const { index: _, ...log } = last
      return { log, lowest }
    }
    if (start === 0n) return { lowest }
    end = start - 1n
  }
  return { lowest }
}

/** One chain: its state at one block, then its latest Updated log up to that block; or, from an
 * earlier look that ran out of requests, the scan on from where it stopped. */
export async function lookOn(src: Source, core: Core, owner: Address, key: KeyRef, earlier?: ChainLook, budget = BUDGET): Promise<ChainLook> {
  const chain = src.name
  try {
    let block: bigint
    let counter: number
    let to: bigint
    if (earlier?.kind === 'more') {
      ;({ block, counter } = earlier)
      to = earlier.from - 1n
    } else {
      block = await src.ctx.client.getBlockNumber({ cacheTime: 0 })
      const st = await readOwner(src.ctx, core, owner, block)
      if (!st.exists || !sameKey(st.admin, key)) return { chain, kind: 'other' }
      counter = st.counter
      to = block
    }
    const scan = await latestUpdated(src.ctx, owner, to, budget)
    if (scan.refused) return { chain, kind: 'unsure', why: `The endpoint refused to search blocks before ${scan.lowest}: ${scan.refused}` }
    const l = scan.log
    if (!l) {
      if (scan.lowest === 0n)
        return { chain, kind: 'unsure', why: `The endpoint shows no update of your owner’s admin key up to block ${block}: it may not keep logs that old.` }
      return { chain, kind: 'more', block, counter, from: scan.lowest }
    }
    if (!sameKey(l.key, key)) return { chain, kind: 'unsure', why: `The latest update of your owner’s admin key up to block ${block} (operation ${l.number}) names another key than its admin key there.` }
    if (l.number > counter) return { chain, kind: 'unsure', why: `The update of your owner’s admin key at block ${l.block} has number ${l.number}, past the ${counter} operations the chain counts at block ${block}.` }
    return { chain, kind: 'found', block, number: l.number, reset: l.reset, at: l.block }
  } catch (e) {
    return { chain, kind: 'unsure', why: short(e) }
  }
}

/** What the chains say together. */
export function sum(chains: ChainLook[]): Finding {
  const found = chains.filter((c) => c.kind === 'found') as Extract<ChainLook, { kind: 'found' }>[]
  if (found.some((f) => f.number !== found[0].number || f.reset !== found[0].reset)) return { kind: 'disagree', chains }
  if (chains.some((c) => c.kind === 'unsure')) return { kind: 'unsure', chains }
  if (chains.some((c) => c.kind === 'more')) return { kind: 'more', chains }
  if (found.length) return { kind: 'found', number: found[0].number, reset: found[0].reset, chains }
  return { kind: 'not-admin', chains }
}

/** The chains read for `owner` and the device's key `key`; with `earlier`, the chains whose scan
 * ran out of requests go on further back, and the others stay as they were. */
export async function lookChains(sources: Source[], core: Core, owner: Address, key: KeyRef, earlier?: Finding, budget = BUDGET): Promise<Finding> {
  const chains = await Promise.all(
    sources.map((s) => {
      const was = earlier?.chains.find((c) => c.chain === s.name)
      if (was && was.kind !== 'more') return was
      return lookOn(s, core, owner, key, was, budget)
    }),
  )
  return sum(chains)
}

/** The enabled chains, as `lookChains` reads them; a chain whose endpoint can't be reached is
 * unsure. */
export async function findAdoption(env: { db: IDBDatabase; core: Core }, owner: Address, key: KeyRef, earlier?: Finding): Promise<Finding> {
  const chains = await Promise.all(
    enabledChains().map(async (c: ChainConfig): Promise<ChainLook> => {
      const was = earlier?.chains.find((x) => x.chain === c.name)
      if (was && was.kind !== 'more') return was
      let ctx: Ctx
      try {
        ctx = await ctxFor(env.db, c.id)
      } catch (e) {
        return { chain: c.name, kind: 'unsure', why: short(e) }
      }
      return lookOn({ name: c.name, ctx }, env.core, owner, key, was)
    }),
  )
  return sum(chains)
}
