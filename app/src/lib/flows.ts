// The Safe flows every owner shares: Safe's Transaction Service, a Safe's queue, the checks before a
// key signs, and the signatures that count. The AdminOwner's own flows (admin-flows.ts) build on
// these; screens report progress through `step`.

import { type Address, getAddress, hexToBytes, isAddress, keccak256, size, toHex } from 'viem'
import { chainById } from './chains'
import { type Ctx, ctxFor, isOwnerContract, isValidSignature, safeState } from './chain'
import { type CheckedConfirmation, checkConfirmations } from './confirmations'
import { type HeldRecord, type Hex, get, writeStrict } from './db'
import { type Core, Refused } from './keylog'
import { type Away, type FieldsHash, pending, queuesFor, transaction } from './queues'
import { cancelToConfirm, nextFree } from './queue-trust'
import { type SignatureView, signatureView } from './queue-view'
import { type Decoded, ERC20_ABI, MULTISEND, type SafeTx, cancelTx, decode, encodeForCore, fromService, parseSignature, stripMetadata } from './safe'
import { SAFE_SERVICE, Service, type ServiceTx, type Source } from './service'
import { tokenSupply } from './balance-changes'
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

/** Safe's Transaction Service on a chain, alone: the flows read both queues (queues.ts). Throws on
 * a chain it doesn't serve, where the relayer's queue is the only one. */
export function service(chainId: number): Service {
  const url = chainById(chainId).service
  if (!url) throw new Error(`Safe’s Transaction Service doesn’t serve ${chainById(chainId).name}.`)
  return new Service(url)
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
  /** what its fields do: shown only when `hashOk` */
  decoding: ReturnType<typeof decode>
  /** the owners whose signature counts, checked here against the chain (confirmations.ts) */
  confirmations: number
  /** the listed confirmations that don't count: not an owner's, invalid, or a duplicate */
  notCounted: number
  mine: boolean
  /** the queues that hold it */
  held: Source[]
  /** each listed confirmation as the screens show it (queue-view.ts), in the order listed */
  signatures: SignatureView[]
}

export interface Queued {
  items: QueueItem[]
  /** the queues that didn't answer */
  away: Away[]
}

export async function safeTxHash(core: Core, chainId: number, safe: Address, tx: SafeTx): Promise<Hex> {
  return hex(await core.call<Uint8Array>('safeTxHash', { chain: chainId, safe: hexToBytes(safe), tx: encodeForCore(tx) }))
}

/** The core's SafeTx hash of a queue's listing, or null where its fields don't make a SafeTx: for
 * queues.ts to keep, of the queues' listings under one hash, fields that hash to it. */
export function listingHash(core: Core, chainId: number, safe: Address): FieldsHash {
  return async (t) => {
    try {
      return await safeTxHash(core, chainId, safe, fromService(t))
    } catch {
      return null
    }
  }
}

/** The Safe's pending transactions from both queues, each decoded and its hash checked here, and
 * each one's confirmations checked against the chain (confirmations.ts). `dev`: whose confirmation
 * makes one `mine` (null: no one's). */
export async function queue(env: Env, dev: { owner: Hex } | null, chainId: number, safe: Address, fromNonce: number): Promise<Queued> {
  const { value: items, away } = await pending(await queuesFor(env.db, chainId), safe, fromNonce, listingHash(env.core, chainId, safe))
  const ctx = await ctxFor(env.db, chainId)
  const block = await ctx.client.getBlockNumber({ cacheTime: 0 })
  const st = await safeState(ctx, safe, block)
  const out = await Promise.all(
    items.map(async (s): Promise<QueueItem | null> => {
      let tx: SafeTx
      let hash: Hex
      try {
        tx = fromService(s)
        hash = await safeTxHash(env.core, chainId, safe, tx)
      } catch {
        // fields that don't make a SafeTx
        return null
      }
      const c = await checkConfirmations(ctx, safe, tx, s.safeTxHash, hash, st, s.confirmations ?? [], block)
      return {
        tx,
        hash,
        hashOk: c.hashOk,
        service: s,
        decoding: decode(tx, safe),
        // the Safe counts an owner once
        confirmations: c.sigs.length,
        notCounted: c.list.filter((x) => !x.counts).length,
        mine: !!dev && c.sigs.some((x) => x.owner.toLowerCase() === dev.owner.toLowerCase()),
        held: s.held ?? [],
        signatures: c.list.map((x) => signatureView(x, st.owners, dev?.owner ?? '')),
      }
    }),
  )
  return { items: out.filter((x): x is QueueItem => !!x), away }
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
    const whose = mine ? 'your Winterlock signer contract' : 'another member’s Winterlock signer contract'
    throw new Refused(
      p.what === 'eth'
        ? `This sends ETH to ${p.to}, ${whose}. It can’t receive ETH, so the transaction could never execute. To send ETH to yourself, use an ordinary account of yours, not your Winterlock signer’s address.`
        : `This sends tokens to ${p.to}, ${whose}. It can’t move them, so they would stay there for good. To send tokens to yourself, use an ordinary account of yours, not your Winterlock signer’s address.`,
    )
  }
}

/** The next free nonce: after the Safe's, the queues' transactions as queue-trust.ts counts them
 * (fields that hash to their hash; one without a confirmation that counts holds only the next
 * nonce), and any in `also` (proposals made here that a queue may not list yet). Either queue's
 * answer is enough. */
export async function nextNonce(env: Env, chainId: number, safe: Address, safeNonce: number, also: number[] = []): Promise<number> {
  const { items } = await queue(env, null, chainId, safe, safeNonce)
  return nextFree(safeNonce, items, also)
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
 * rather than proposing another. Only a cancel whose fields hash to its hash and a confirmation of
 * which counts (queue-trust.ts), and, given `signable`, one it accepts (admin-flows.ts's
 * cancelSignable: a refund Winterlock would sign). */
export async function queuedCancel(env: Env, chainId: number, safe: Address, nonce: number, signable?: (tx: SafeTx) => Promise<boolean>): Promise<Hex | null> {
  const plain = await safeTxHash(env.core, chainId, safe, cancelTx(safe, BigInt(nonce)))
  const { items } = await queue(env, null, chainId, safe, nonce)
  const cancels = items.filter((i) => isCancel(i.tx, safe))
  const ok = signable ? (await Promise.all(cancels.map(async (c) => ((await signable(c.tx)) ? [c] : [])))).flat() : cancels
  return cancelToConfirm(ok, nonce, plain)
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
      if (p.contract && (await isValidSignature(ctx, dev.owner, hash, p.data))) return `${SAFE_SERVICE} holds another confirmation of your Winterlock signer that counts.`
      const rec2: HeldRecord = { safeTxHash: hash.toLowerCase() as Hex, chain: chainId, safe, signature: sig, at: Date.now() }
      await writeStrict(env.db, 'held', [rec2])
      return `${SAFE_SERVICE} kept your Winterlock signer’s earlier confirmation, which no longer counts: co-signers who use Safe’s app see that one. The relayer’s queue holds your new signature, and this device keeps it too.`
    }
    await new Promise((r) => setTimeout(r, 1500))
  }
  return `${SAFE_SERVICE} doesn’t show your confirmation yet. The relayer’s queue holds it.`
}

export interface Collected {
  sigs: { owner: Address; data: Uint8Array; contract: boolean }[]
  refused: Address[]
  /** Each signature's data (hex, lower case) and whether it counts now: per signature, since an
   * owner may have one that counts and an older one that doesn't. A duplicate of an owner's that
   * counts is valid, so true here too. */
  verdicts: Map<string, boolean>
  /** This owner's signature that the service didn't keep, held on this device. */
  held?: Hex
  threshold: number
  nonce: number
  /** whether the fields hash to the SafeTx hash they were fetched under */
  hashOk: boolean
  /** each confirmation as checked, the one held on this device first (confirmations.ts) */
  checked: CheckedConfirmation[]
  /** the Safe's owners, as the checks read them */
  owners: Address[]
}

/** The signatures that count for a proposal, from both queues: each owner once, each signature
 * checked by its type against the chain (confirmations.ts), none if the fields don't hash to
 * `hash`. */
export async function collect(env: Env, chainId: number, safe: Address, hash: Hex, rec?: ServiceTx): Promise<Collected> {
  const ctx = await ctxFor(env.db, chainId)
  const block = await ctx.client.getBlockNumber({ cacheTime: 0 })
  const st = await safeState(ctx, safe, block)
  rec ??= (await transaction(await queuesFor(env.db, chainId), hash, listingHash(env.core, chainId, safe))).value
  const held = await get<HeldRecord>(env.db, 'held', hash.toLowerCase())
  const listed = [...(held ? [{ signature: held.signature, here: true }] : []), ...(rec.confirmations ?? [])]
  const tx = fromService(rec)
  const c = await checkConfirmations(ctx, safe, tx, hash, await safeTxHash(env.core, chainId, safe, tx), st, listed, block)
  const verdicts = new Map<string, boolean>()
  const refused: Address[] = []
  for (const x of c.list) {
    if (!x.data || x.why === 'wrong-hash' || x.why === 'unreadable') continue
    verdicts.set(toHex(x.data).toLowerCase(), x.counts || x.why === 'duplicate')
    if (!x.counts && x.why !== 'duplicate' && x.signer) refused.push(x.signer)
  }
  return { sigs: c.sigs, refused, verdicts, held: held?.signature, threshold: st.threshold, nonce: st.nonce, hashOk: c.hashOk, checked: c.list, owners: st.owners }
}

/** Whether `owner` is among a Safe's `owners`. */
export function isOwnerOf(owners: readonly string[], owner: string): boolean {
  return owners.some((o) => o.toLowerCase() === owner.toLowerCase())
}

/** A token's symbol and decimals, for showing amounts; its totalSupply() where it answers one, for
 * an allowance unlimited in practice (#89, lib/approvals.ts unlimitedBy). */
export async function tokenInfo(ctx: Ctx, token: Address): Promise<{ symbol: string; decimals: number; supply?: bigint }> {
  const [symbol, decimals, supply] = await Promise.all([
    ctx.client.readContract({ address: token, abi: ERC20_ABI, functionName: 'symbol' }).catch(() => 'tokens'),
    ctx.client.readContract({ address: token, abi: ERC20_ABI, functionName: 'decimals' }),
    tokenSupply(ctx, token),
  ])
  return { symbol, decimals: Number(decimals), ...(supply !== undefined ? { supply } : {}) }
}
