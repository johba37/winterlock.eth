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
//
// When a chain's logs can't settle the number (the endpoint keeps no logs that old: Sepolia's
// publicnode.com answers only some 10,000 to 20,000 blocks back; the scan reaches block 0 with no
// log; or it runs out of requests), the number and the reset come from a signed update instead,
// as safe as one a chain applied:
//   - the candidates: answered updates to K (its verifier and key) in this browser's list
//     (`ops`) and the relayer's (`relayerOps`);
//   - both signatures hold, as AdminOwner checks them (its `update` case): K's, as the new key, over
//     the update's digest (so the device's answer is the same bytes again: its signatures are
//     deterministic, and it signs nothing new), and the current key's, which the walk gives below
//     the number from the owner's first admin key over the two lists (`basisBelow`). Each is asked
//     of the key's verifier on that chain with an eth_call of AdminOwner's own calldata;
//   - the chain's state at one block has K as the admin key, with a counter no lower than the
//     number;
//   - candidates that hold under different numbers or resets stop the step, as chains that
//     disagree do.
// No candidate that holds: the chain stays as its logs left it.

import { type Address, concat, decodeFunctionData, encodeAbiParameters, getAddress, isAddressEqual, keccak256, parseAbi, size, slice, toBytes, toHex } from 'viem'
import { ownerOf } from './admin'
import { basisBelow, opOfCall, readOwner, sameKey, withRelayerOps } from './admin-chain'
import { type Ctx, ctxFor, short, stripUrls } from './chain'
import { type ChainConfig, enabledChains } from './chains'
import { type Hex, type KeyRef, type OpRecord, getAdminDevice, ops } from './db'
import type { Core } from './keylog'
import { relayerOps, relayerUrl } from './relayer'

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

/** Where a signed update was kept. */
export type Keeper = 'browser' | 'relayer'

/** A signed update to the device's key whose two signatures hold: its number and reset, and who
 * keeps it. */
export interface SignedUpdate {
  number: number
  reset: boolean
  from: Keeper[]
}

/** Where one chain stands. */
export type ChainLook =
  /** the owner isn't there, or its admin key there isn't the device's key */
  | { chain: string; kind: 'other' }
  /** the chain applied the update to the device's key under `number`, with `reset` (its log at
   * block `at`), and its state at `block` holds that key */
  | { chain: string; kind: 'found'; block: bigint; number: number; reset: boolean; at: bigint }
  /** the chain's logs don't reach back to the update, its state at `block` holds the device's key
   * with a counter no lower than `number`, and a signed update to that key under `number`, with
   * `reset`, kept by `from`, has both its signatures holding */
  | { chain: string; kind: 'signed'; block: bigint; number: number; reset: boolean; from: Keeper[] }
  /** the chain's logs don't reach back to the update, and signed updates to the device's key whose
   * signatures hold name different numbers or resets */
  | { chain: string; kind: 'disagree'; updates: SignedUpdate[] }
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

/** What the fallback reads the signed updates from: this browser's records of the owner, the
 * relayer's operations, and the owner's first admin key, checked (its address follows from it),
 * where the walk below a number starts. `unread`: why the relayer's list couldn't be read. */
export interface Records {
  firstAdmin: KeyRef | null
  mine: OpRecord[]
  relayer: { number: number; call: Hex }[]
  unread?: string
}

/** AdminOwner's UPDATE_DOMAIN, the first word of what an update's keys sign. */
export const UPDATE_DOMAIN = keccak256(toBytes('Winterlock.owner.update.v1'))

/** What both keys of an update sign (AdminOwner.sol, its `update` case): keccak256 over the ABI
 * words UPDATE_DOMAIN, owner, number, verifier, key, reset. */
export function updateDigest(owner: Address, number: number, key: KeyRef, reset: boolean): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }, { type: 'address' }, { type: 'bytes32' }, { type: 'bool' }],
      [UPDATE_DOMAIN, owner, BigInt(number), key.verifier, key.key, reset],
    ),
  ) as Hex
}

export const UPDATE_ABI = parseAbi(['function update(address verifier, bytes32 key, bool reset, bytes signature, bytes newSignature)'])

/** Whether `key`'s verifier on the chain accepts `signature` of `digest`, asked as AdminOwner asks
 * it: key | digest | signature, raw, answered by the word 1, at block `block`. A revert is a no. */
export async function holds(ctx: Ctx, key: KeyRef, digest: Hex, signature: Hex, block: bigint): Promise<boolean> {
  let r: unknown
  try {
    r = await ctx.client.request({ method: 'eth_call', params: [{ to: key.verifier, data: concat([key.key, digest, signature]) }, toHex(block)] } as never)
  } catch (e) {
    if (/revert/i.test(`${(e as { details?: unknown })?.details ?? ''} ${(e as Error)?.message ?? ''}`)) return false
    throw e
  }
  return typeof r === 'string' && /^0x[0-9a-f]{64}$/i.test(r) && BigInt(r) === 1n
}

const keeperText = (from: Keeper[]) => from.map((k) => (k === 'browser' ? 'this browser' : 'the relayer')).join(' and ')

/** The signed updates to `key` in `recs` whose two signatures hold on the chain, by number and
 * reset; `why`: what was wrong with those that don't. `counter`: the chain's at `block`. */
export async function signedUpdates(ctx: Ctx, owner: Address, key: KeyRef, counter: number, block: bigint, recs: Records): Promise<{ held: SignedUpdate[]; why: string[] }> {
  const merged = withRelayerOps(recs.mine, owner, recs.relayer)
  const held: SignedUpdate[] = []
  const why: string[] = []
  const all = [...recs.mine.map((r) => ({ number: r.number, call: r.call, from: 'browser' as Keeper })), ...recs.relayer.map((r) => ({ ...r, from: 'relayer' as Keeper }))]
  for (const c of all) {
    if (!c.call) continue
    const op = opOfCall(c.call)
    if (op?.kind !== 'update' || !sameKey(op.key, key)) continue
    const known = held.find((h) => h.number === c.number && h.reset === op.reset)
    if (known) {
      if (!known.from.includes(c.from)) known.from.push(c.from)
      continue
    }
    const name = `The signed update ${c.number} to this key from ${keeperText([c.from])}`
    let sigs: readonly [Hex, Hex]
    try {
      const { args } = decodeFunctionData({ abi: UPDATE_ABI, data: c.call })
      sigs = [args[3], args[4]]
    } catch {
      why.push(`${name} can’t be read.`)
      continue
    }
    if (c.number > counter) {
      why.push(`${name} has a number past the ${counter} operations the chain counts.`)
      continue
    }
    const below = recs.firstAdmin && basisBelow([], recs.firstAdmin, merged, c.number)
    if (!below) {
      why.push(`${name}: the records don’t hold every operation before it, so the admin key that had to sign it isn’t known.`)
      continue
    }
    const digest = updateDigest(owner, c.number, key, op.reset)
    if (!(await holds(ctx, key, digest, sigs[1], block))) {
      why.push(`${name}: its signature by this key isn’t valid.`)
      continue
    }
    if (!(await holds(ctx, below.admin, digest, sigs[0], block))) {
      why.push(`${name}: its signature by the admin key before it isn’t valid.`)
      continue
    }
    held.push({ number: c.number, reset: op.reset, from: [c.from] })
  }
  return { held, why }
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
 * earlier look that ran out of requests, the scan on from where it stopped. Where the logs can't
 * settle the number, the signed updates in `records` (read once, when first needed). */
export async function lookOn(src: Source, core: Core, owner: Address, key: KeyRef, earlier?: ChainLook, budget = BUDGET, records?: () => Promise<Records>): Promise<ChainLook> {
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
    // the logs can't settle it: the endpoint refused older blocks, the scan reached block 0
    // without a log, or it ran out of requests
    if (scan.refused || !scan.log) {
      const unsettled: ChainLook = scan.refused
        ? { chain, kind: 'unsure', why: `The endpoint refused to search blocks before ${scan.lowest}: ${scan.refused}` }
        : scan.lowest === 0n
          ? { chain, kind: 'unsure', why: `The endpoint shows no update of your Winterlock signer’s admin key up to block ${block}: it may not keep logs that old.` }
          : { chain, kind: 'more', block, counter, from: scan.lowest }
      if (!records) return unsettled
      const recs = await records()
      const { held, why } = await signedUpdates(src.ctx, owner, key, counter, block, recs)
      if (held.length > 1) return { chain, kind: 'disagree', updates: held }
      if (held.length === 1) return { chain, kind: 'signed', block, number: held[0].number, reset: held[0].reset, from: held[0].from }
      if (unsettled.kind !== 'unsure') return unsettled
      const none = recs.unread ? `The relayer’s list couldn’t be read (${recs.unread}), and this browser holds no signed update to this key.` : 'Neither this browser nor the relayer holds a signed update to this key.'
      return { chain, kind: 'unsure', why: [unsettled.why, ...(why.length ? why : [none])].join(' ') }
    }
    const l = scan.log
    if (!sameKey(l.key, key)) return { chain, kind: 'unsure', why: `The latest update of your Winterlock signer’s admin key up to block ${block} (operation ${l.number}) names another key than its admin key there.` }
    if (l.number > counter) return { chain, kind: 'unsure', why: `The update of your Winterlock signer’s admin key at block ${l.block} has number ${l.number}, past the ${counter} operations the chain counts at block ${block}.` }
    return { chain, kind: 'found', block, number: l.number, reset: l.reset, at: l.block }
  } catch (e) {
    return { chain, kind: 'unsure', why: short(e) }
  }
}

/** Where a found update comes from, as the texts end "the move of your admin key to its key, …":
 * the chains whose logs show it applied (kind 'found' only); with none of those, the number came
 * from a signed update alone (kind 'signed'), which the chain lines below the text show. */
export function moveSource(f: Extract<Finding, { kind: 'found' }>): string {
  const applied = f.chains.filter((c) => c.kind === 'found').map((c) => c.chain)
  return applied.length ? `which ${applied.join(' and ')} applied` : 'as the signed update below shows'
}

/** What the chains say together. */
export function sum(chains: ChainLook[]): Finding {
  const found = chains.filter((c) => c.kind === 'found' || c.kind === 'signed') as Extract<ChainLook, { kind: 'found' | 'signed' }>[]
  if (chains.some((c) => c.kind === 'disagree') || found.some((f) => f.number !== found[0].number || f.reset !== found[0].reset)) return { kind: 'disagree', chains }
  if (chains.some((c) => c.kind === 'unsure')) return { kind: 'unsure', chains }
  if (chains.some((c) => c.kind === 'more')) return { kind: 'more', chains }
  if (found.length) return { kind: 'found', number: found[0].number, reset: found[0].reset, chains }
  return { kind: 'not-admin', chains }
}

/** The chains read for `owner` and the device's key `key`; with `earlier`, the chains whose scan
 * ran out of requests go on further back, and the others stay as they were. `records`: for the
 * signed updates, where the logs can't settle the number. */
export async function lookChains(sources: Source[], core: Core, owner: Address, key: KeyRef, earlier?: Finding, budget = BUDGET, records?: () => Promise<Records>): Promise<Finding> {
  const chains = await Promise.all(
    sources.map((s) => {
      const was = earlier?.chains.find((c) => c.chain === s.name)
      if (was && was.kind !== 'more') return was
      return lookOn(s, core, owner, key, was, budget, records)
    }),
  )
  return sum(chains)
}

/** This browser's records of `owner`, and the relayer's operations and the owner's first admin key
 * (checked, as `firstAdminOf` checks it; or this browser's, if it is set up for the owner). */
export async function readRecords(db: IDBDatabase, owner: Address): Promise<Records> {
  const mine = await ops(db, owner)
  const checked = async (k: { verifier: string; key: string } | undefined): Promise<KeyRef | null> => {
    if (!k) return null
    const first = { verifier: getAddress(k.verifier) as Hex, key: k.key.toLowerCase() as Hex }
    return isAddressEqual(await ownerOf(first), owner) ? first : null
  }
  const dev = await getAdminDevice(db)
  const here = dev && isAddressEqual(dev.owner, owner) ? await checked(dev.firstAdmin) : null
  try {
    const r = await relayerOps(await relayerUrl(db), owner)
    return { firstAdmin: here ?? (await checked(r.firstAdmin)), mine, relayer: r.operations.map((o) => ({ number: o.number, call: o.call })) }
  } catch (e) {
    return { firstAdmin: here, mine, relayer: [], unread: short(e) }
  }
}

/** The enabled chains, as `lookChains` reads them; a chain whose endpoint can't be reached is
 * unsure. */
export async function findAdoption(env: { db: IDBDatabase; core: Core }, owner: Address, key: KeyRef, earlier?: Finding): Promise<Finding> {
  let recs: Promise<Records> | undefined
  const records = () => (recs ??= readRecords(env.db, owner))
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
      return lookOn({ name: c.name, ctx }, env.core, owner, key, was, BUDGET, records)
    }),
  )
  return sum(chains)
}
