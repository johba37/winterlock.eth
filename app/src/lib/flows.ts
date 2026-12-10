// The Safe flows every owner shares: Safe's Transaction Service, a Safe's queue, the checks before a
// key signs, and the signatures that count. The AdminOwner's own flows (admin-flows.ts) build on
// these; screens report progress through `step`.

import { type Address, getAddress, hexToBytes, isAddress, keccak256, size, toHex } from 'viem'
import { chainById } from './chains'
import { type Ctx, ctxFor, isOwnerContract, isValidSignature, safeState } from './chain'
import { type HeldRecord, type Hex, get, writeStrict } from './db'
import { type Core, Refused } from './keylog'
import { type Away, holds, pending, queuesFor, transaction } from './queues'
import { type Decoded, ERC20_ABI, MULTISEND, type SafeTx, cancelTx, decode, encodeForCore, fromService, parseSignature, stripMetadata } from './safe'
import { SAFE_SERVICE, Service, type ServiceTx, type Source } from './service'
import type { Profile } from './profiles'

export interface Env {
  db: IDBDatabase
  core: Core
  /** the profile whose database `db` is (profiles.ts); missing in tests: the first */
  profile?: Profile
}

export type Step = (label: string, progress?: { done: number; total: number }) => void

export const TREE_HEIGHT = 10
const hex = (b: Uint8Array) => toHex(b)

/** Safe's Transaction Service on a chain, alone: the flows read both queues (queues.ts). */
export function service(chainId: number): Service {
  return new Service(chainById(chainId).service)
}

export function parseAddress(s: string): Address {
  const t = s.trim().replace(/^[a-z0-9]+:/i, '')
  if (!isAddress(t, { strict: false })) throw new Error('That isn’t an address: 0x and 40 hex digits.')
  const digits = t.slice(2)
  if (/[a-f]/.test(digits) && /[A-F]/.test(digits) && getAddress(t) !== t) throw new Error('The address’s checksum doesn’t match: check for a typo.')
  return getAddress(t)
}

export interface QueueItem {
  tx: SafeTx
  hash: Hex
  hashOk: boolean
  service: ServiceTx
  decoding: ReturnType<typeof decode>
  confirmations: number
  mine: boolean
  /** the queues that hold it */
  held: Source[]
  /** its confirmations that only the relayer's queue holds */
  onlyRelayer: number
}

export interface Queued {
  items: QueueItem[]
  /** the queues that didn't answer */
  away: Away[]
}

export async function safeTxHash(core: Core, chainId: number, safe: Address, tx: SafeTx): Promise<Hex> {
  return hex(await core.call<Uint8Array>('safeTxHash', { chain: chainId, safe: hexToBytes(safe), tx: encodeForCore(tx) }))
}

/** The Safe's pending transactions from both queues, each decoded and its hash checked here. */
export async function queue(env: Env, dev: { owner: Hex }, chainId: number, safe: Address, fromNonce: number): Promise<Queued> {
  const { value: items, away } = await pending(await queuesFor(env.db, chainId), safe, fromNonce)
  const out: QueueItem[] = []
  for (const s of items) {
    let tx: SafeTx
    try {
      tx = fromService(s)
    } catch {
      continue
    }
    const hash = await safeTxHash(env.core, chainId, safe, tx)
    out.push({
      tx,
      hash,
      hashOk: hash.toLowerCase() === s.safeTxHash.toLowerCase(),
      service: s,
      decoding: decode(tx, safe),
      // the Safe counts an owner once
      confirmations: new Set((s.confirmations ?? []).map((c) => c.owner?.toLowerCase())).size,
      mine: (s.confirmations ?? []).some((c) => c.owner?.toLowerCase() === dev.owner.toLowerCase()),
      held: s.held ?? [],
      onlyRelayer: (s.confirmations ?? []).filter((c) => !c.held?.includes('service')).length,
    })
  }
  return { items: out, away }
}

/** A batch delegatecalls MultiSendCallOnly: its code on this chain must be Safe v1.4.1's
 * (safelibs.py). The decoder trusts the canonical address; this checks what is there. */
export async function checkMultiSend(ctx: Ctx): Promise<void> {
  const code = await ctx.client.getCode({ address: MULTISEND.address })
  if (!code || code === '0x') throw new Refused(`There is no MultiSendCallOnly at ${MULTISEND.address} on ${ctx.chain.name}: the app won’t sign a batch here.`)
  if (keccak256(code) !== MULTISEND.codeHash && keccak256(stripMetadata(hexToBytes(code))) !== MULTISEND.codeWithoutMetadataHash) {
    throw new Refused(`The code at ${MULTISEND.address} isn’t Safe’s MultiSendCallOnly v1.4.1: the app won’t sign a delegatecall to it.`)
  }
}

/** Where a decoded transaction sends ETH (or makes an empty call) and tokens. */
export function payees(d: Decoded): { to: Address; what: 'eth' | 'token' }[] {
  switch (d.kind) {
    case 'eth':
      return [{ to: d.to, what: 'eth' }]
    case 'erc20':
      return [{ to: d.to, what: 'token' }]
    case 'raw':
      return d.value > 0n ? [{ to: d.to, what: 'eth' }] : []
    case 'batch':
      return d.calls.flatMap((c) => payees(c.decoding.decoded))
    case 'exec':
      return payees(d.inner.decoded)
    default:
      return []
  }
}

/**
 * Refuses a transaction that sends ETH or tokens to a Winterlock owner contract, the member's own
 * or another member's (a Safe's owners are often both). AdminOwner has no receive function and its
 * fallback isn't payable, so ETH sent to it reverts the Safe's whole transaction, which then can
 * never execute; and it can't move tokens, which would stay there for good. The first wired board signed 0.01 ETH
 * to its own owner contract (2026-11-15): a valid signature on a transaction that could never run,
 * and one of the nonce's two keys spent on it.
 */
export async function refusePaymentToOwner(env: Env, ctx: Ctx, safe: Address, tx: SafeTx, own: Address): Promise<void> {
  for (const p of payees(decode(tx, safe).decoded)) {
    const mine = p.to.toLowerCase() === own.toLowerCase()
    if (!mine && !(await isOwnerContract(ctx, env.core, p.to))) continue
    const whose = mine ? 'your owner contract' : 'another member’s Winterlock owner contract'
    throw new Refused(
      p.what === 'eth'
        ? `This sends ETH to ${p.to}, ${whose}. It can’t receive ETH, so the transaction could never execute. To send ETH to yourself, use an ordinary account of yours, not your owner address.`
        : `This sends tokens to ${p.to}, ${whose}. It can’t move them, so they would stay there for good. To send tokens to yourself, use an ordinary account of yours, not your owner address.`,
    )
  }
}

/** The next free nonce: after the Safe's, the queues', and any in `also` (proposals made here that
 * a queue may not list yet). Either queue's answer is enough. */
export async function nextNonce(db: IDBDatabase, chainId: number, safe: Address, safeNonce: number, also: number[] = []): Promise<number> {
  const { value: queued } = await pending(await queuesFor(db, chainId), safe, safeNonce)
  return Math.max(safeNonce, ...queued.map((p) => Number(p.nonce) + 1), ...also.filter((n) => n >= safeNonce).map((n) => n + 1))
}

/** What a reject did: the cancel's SafeTx hash, and whether it was proposed here or confirmed. */
export interface Rejected extends Proposed {
  confirmed: boolean
}

/** Whether a SafeTx is a cancel (cancelTx), with or without a refund in ETH. */
export function isCancel(tx: SafeTx, safe: Address): boolean {
  return tx.to.toLowerCase() === safe.toLowerCase() && tx.value === 0n && (tx.data === '0x' || size(tx.data) === 0) && tx.operation === 0 && BigInt(tx.gasToken) === 0n
}

/** The SafeTx hash of a cancel at `nonce` that a queue holds, if any: the one without refund
 * fields (as Safe's app makes it), else the first proposed. Cancels made here carry a refund to
 * the relayer, so two members' cancels may differ; the second member confirms the first one's
 * rather than proposing another. */
export async function queuedCancel(env: Env, chainId: number, safe: Address, nonce: number): Promise<Hex | null> {
  const q = await queuesFor(env.db, chainId)
  const plain = await safeTxHash(env.core, chainId, safe, cancelTx(safe, BigInt(nonce)))
  if (await holds(q, plain)) return plain
  const { value: queued } = await pending(q, safe, nonce)
  const c = queued.find((p) => Number(p.nonce) === nonce && isCancel(fromService(p), safe))
  return c ? (c.safeTxHash.toLowerCase() as Hex) : null
}

export interface Transfer {
  to: Address
  amount: bigint
  token?: Address
}

export interface Proposed {
  hash: Hex
  nonce: number
  slot: number
  /** what the kept check found, if the service didn't keep this signature as is */
  note?: string
  /** the gas refund signed into it, or why there is none (refund.ts) */
  refund?: string
}

/**
 * After a proposal or confirmation that Safe's service took: whether it holds this signature. It
 * keeps an owner's first confirmation (get_or_create), so after a revoke or a fresh tree it may
 * keep one that no longer counts; co-owners who use Safe's app then see that one. The relayer's
 * queue keeps every signature, so the flows here find the new one there; this device keeps it too.
 */
export async function keptCheck(env: Env, dev: { owner: Hex }, chainId: number, safe: Address, hash: Hex, sig: Hex): Promise<string | undefined> {
  const ctx = await ctxFor(env.db, chainId)
  for (let i = 0; i < 3; i++) {
    const rec = await service(chainId).transaction(hash).catch(() => null)
    const held = rec?.confirmations?.find((c) => c.owner?.toLowerCase() === dev.owner.toLowerCase())?.signature
    if (held && held.toLowerCase() === sig.toLowerCase()) return undefined
    if (held) {
      const p = parseSignature(held)
      if (p.contract && (await isValidSignature(ctx, dev.owner, hash, p.data))) return `${SAFE_SERVICE} holds another confirmation of your owner that counts.`
      const rec2: HeldRecord = { safeTxHash: hash.toLowerCase() as Hex, chain: chainId, safe, signature: sig, at: Date.now() }
      await writeStrict(env.db, 'held', [rec2])
      return `${SAFE_SERVICE} kept your owner’s earlier confirmation, which no longer counts: co-owners who use Safe’s app see that one. The relayer’s queue holds your new signature, and this device keeps it too.`
    }
    await new Promise((r) => setTimeout(r, 1500))
  }
  return `${SAFE_SERVICE} doesn’t show your confirmation yet. The relayer’s queue holds it.`
}

export interface Collected {
  sigs: { owner: Address; data: Uint8Array; contract: boolean }[]
  refused: Address[]
  /** Each signature's data (hex, lower case) and whether it counts now: per signature, since an
   * owner may have one that counts and an older one that doesn't. */
  verdicts: Map<string, boolean>
  /** This owner's signature that the service didn't keep, held on this device. */
  held?: Hex
  threshold: number
  nonce: number
}

/** The signatures that count for a proposal, from both queues: each owner once, checked by its
 * owner contract. */
export async function collect(env: Env, chainId: number, safe: Address, hash: Hex, rec?: ServiceTx): Promise<Collected> {
  const ctx = await ctxFor(env.db, chainId)
  const st = await safeState(ctx, safe)
  rec ??= (await transaction(await queuesFor(env.db, chainId), hash)).value
  const owners = new Set(st.owners.map((o) => o.toLowerCase()))
  const held = await get<HeldRecord>(env.db, 'held', hash.toLowerCase())
  const found = [...(held ? [{ owner: undefined as Address | undefined, signature: held.signature }] : []), ...(rec.confirmations ?? [])]
  const sigs: Collected['sigs'] = []
  const refused: Address[] = []
  const verdicts = new Map<string, boolean>()
  const counted = new Set<string>()
  for (const c of found) {
    if (!c.signature) continue
    let p
    try {
      p = parseSignature(c.signature)
    } catch {
      continue
    }
    const o = getAddress(p.owner ?? c.owner!)
    if (!owners.has(o.toLowerCase())) continue
    const ok = !p.contract || (await isValidSignature(ctx, o, hash, p.data))
    verdicts.set(toHex(p.data).toLowerCase(), ok)
    if (!ok) {
      refused.push(o)
      continue
    }
    if (counted.has(o.toLowerCase())) continue
    counted.add(o.toLowerCase())
    sigs.push({ owner: o, data: p.data, contract: p.contract })
  }
  return { sigs, refused, verdicts, held: held?.signature, threshold: st.threshold, nonce: st.nonce }
}

/** Whether `owner` is among a Safe's `owners`. */
export function isOwnerOf(owners: readonly string[], owner: string): boolean {
  return owners.some((o) => o.toLowerCase() === owner.toLowerCase())
}

/** A token's symbol and decimals, for showing amounts. */
export async function tokenInfo(ctx: Ctx, token: Address): Promise<{ symbol: string; decimals: number }> {
  const [symbol, decimals] = await Promise.all([
    ctx.client.readContract({ address: token, abi: ERC20_ABI, functionName: 'symbol' }).catch(() => 'tokens'),
    ctx.client.readContract({ address: token, abi: ERC20_ABI, functionName: 'decimals' }),
  ])
  return { symbol, decimals: Number(decimals) }
}
