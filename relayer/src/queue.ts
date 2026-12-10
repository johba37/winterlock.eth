// The queue: Safe transactions proposed and confirmed here as at Safe's Transaction Service, so that
// the app's client (app/src/lib/service.ts, `Service` and `ServiceWriter`) can point at either. Under
// /queue/{chainId}/api (server.ts), the part of Safe's API that the client uses:
//
//   POST /v2/safes/{safe}/multisig-transactions/                a proposal, signed by its sender
//   POST /v1/multisig-transactions/{safeTxHash}/confirmations/  a confirmation
//   GET  /v2/multisig-transactions/{safeTxHash}/                one transaction
//   GET  /v2/safes/{safe}/multisig-transactions/                the Safe's list: executed, nonce,
//                                                               nonce__gte, nonce__lt, ordering, limit, offset
//
// Transactions handed in for sending (handin.ts) are in the list too, with their signatures.
//
// The app's stale-log check (app/src/lib/stale.ts) relies on this list holding every signature of a
// key tree that isn't executed (issue #47). So:
// - A signature is taken only when it counts. The hash is computed here from the fields as the Safe
//   computes it (chain.ts, localSafeTxHash), and only for a Safe of Safe's own code (readSafe). An
//   ordinary key is recovered here (the eth_sign form too) and must be an owner now, as the Safe
//   checks it; an owner contract's signature and an approved hash go to the Safe's own
//   checkNSignatures (chain.ts, checkOne), with a gas limit.
// - A write is answered only once it is on disk (store.ts, queuePut).
// - The same signature again is taken without an error, and nothing kept is ever dropped. An owner
//   may have several signatures of one transaction: each device of a Winterlock owner signs with
//   keys of its own, and all of them are kept and listed. Safe's service keeps an owner's first.
// - Every read is from the database: nothing is cached. The Safe's state is read once per block.
// - Limits come before work: an owner's room and the Safe's room are checked before a signature is
//   asked of the chain; a hand-in's signatures are split no further than the Safe has owners.
// The list holds public data only, readable by anyone, as at Safe's service.

import { type Address, type Hex, getAddress, hashMessage, hexToBytes, recoverAddress, toHex, zeroAddress } from 'viem'
import { type SafeTx, contractSignature } from '../../app/src/lib/safe.ts'
import { type SafeState, checkOne, explain, localSafeTxHash, nodeFailed, pinned, queueable, readSafe, revertReason, safeAt, safeNonce } from './chain.ts'
import type { Limits } from './config.ts'
import { Refused } from './errors.ts'
import * as p from './parse.ts'
import { type Chain, type Relayer, chainOf } from './relayer.ts'
import { QUEUE_SIG_ROW, QUEUE_TX_ROW, type QueueSig, type QueueTx, type Record, type SignatureType } from './store.ts'

const bytesOf = (h: Hex) => (h.length - 2) / 2

/** A signature in the standalone form Safe's service takes, and its signer. */
export interface Standalone {
  owner: Address
  signature: Hex
  type: SignatureType
}

/** A 32-byte word that holds an address, or undefined. */
function addressWord(w: Uint8Array): Address | undefined {
  return w.slice(0, 12).every((x) => x === 0) ? getAddress(toHex(w.slice(12, 32))) : undefined
}

/**
 * A standalone signature of `hash` and its signer: 65 bytes (r, s, v), or an owner contract's
 * (r = the owner, s = 65, v = 0, then the data's length and the data). The signer is r for a
 * contract signature or an approved hash (v = 1), else recovered: v 27 or 28 from the hash, v 31
 * or 32 from the hash in the eth_sign form. Throws Refused for any other form.
 */
export async function standalone(sig: Hex, hash: Hex): Promise<Standalone> {
  const b = hexToBytes(sig)
  if (b.length < 65) throw new Refused('a signature has at least 65 bytes', 422)
  const v = b[64]
  if (v === 0 || v === 1) {
    const owner = addressWord(b.slice(0, 32))
    if (!owner) throw new Refused('the signer in the signature is not an address', 422)
    if (v === 1) {
      if (b.length !== 65) throw new Refused('an approved hash’s signature has 65 bytes', 422)
      return { owner, signature: toHex(b), type: 'APPROVED_HASH' }
    }
    if (b.length < 97 || BigInt(toHex(b.slice(32, 64))) !== 65n) throw new Refused('a contract signature, standalone, has its data at offset 65', 422)
    const n = BigInt(toHex(b.slice(65, 97)))
    if (n !== BigInt(b.length - 97)) throw new Refused('the contract signature’s length doesn’t match its data', 422)
    return { owner, signature: toHex(b), type: 'CONTRACT_SIGNATURE' }
  }
  if (b.length !== 65) throw new Refused('an ordinary key’s signature has 65 bytes', 422)
  if (v === 27 || v === 28) return { owner: await recover(hash, b, v), signature: toHex(b), type: 'EOA' }
  if (v === 31 || v === 32) return { owner: await recover(hashMessage({ raw: hash }), b, v - 4), signature: toHex(b), type: 'ETH_SIGN' }
  throw new Refused(`a signature’s v is 0, 1, 27, 28, 31 or 32, not ${v}`, 422)
}

async function recover(hash: Hex, b: Uint8Array, v: number): Promise<Address> {
  const sig = new Uint8Array(65)
  sig.set(b.slice(0, 64), 0)
  sig[64] = v
  try {
    return getAddress(await recoverAddress({ hash, signature: toHex(sig) }))
  } catch {
    throw new Refused('the signature recovers no signer', 422)
  }
}

/** The signatures in a blob as execTransaction takes it, each standalone: the 65-byte parts in
 * front, a contract signature's data where its offset points; at most `max` parts. Parts that point
 * outside are left out. */
export function splitBlob(blob: Hex, max = Number.MAX_SAFE_INTEGER): Hex[] {
  const b = hexToBytes(blob)
  const out: Hex[] = []
  let end = b.length
  for (let i = 0; i < max && 65 * (i + 1) <= end; i++) {
    const head = b.slice(65 * i, 65 * i + 65)
    if (head[64] !== 0) {
      out.push(toHex(head))
      continue
    }
    const owner = addressWord(head.slice(0, 32))
    const off = BigInt(toHex(head.slice(32, 64)))
    if (!owner || off < 65n * BigInt(i + 1) || off + 32n > BigInt(b.length)) continue
    const o = Number(off)
    const n = BigInt(toHex(b.slice(o, o + 32)))
    if (BigInt(o) + 32n + n > BigInt(b.length)) continue
    out.push(contractSignature(owner, b.slice(o + 32, o + 32 + Number(n))))
    end = Math.min(end, o)
  }
  return out
}

/** The Safe the queue serves, at `block`: one of Safe's own code with a Winterlock owner, of v1.3.0
 * to v1.5.0. Read once per block (chain.ts, safeAt). */
export async function served(chain: Chain, client: Chain['client'], safe: Address, block: bigint): Promise<SafeState> {
  const s = await safeAt(chain.config.id, client, safe, block, chain.config.safes)
  if (!s) throw new Refused(`${safe} is not a Safe on ${chain.config.name}`, 404)
  if (!s.owners.some((o) => o.ours)) throw new Refused('none of the Safe’s owners is a Winterlock owner: this queue serves only Safes with one', 422)
  if (!queueable(s.version)) throw new Refused(`this queue serves Safe v1.3.0 to v1.5.0, not v${s.version}`, 422)
  return s
}

/** A nonce the queue takes for the Safe: not used, and at most `queueAhead` past the Safe's. */
export function inWindow(L: Limits, s: SafeState, nonce: bigint) {
  if (nonce < s.nonce) throw new Refused(`nonce ${nonce} is used: the Safe is at ${s.nonce}`, 422)
  if (nonce > s.nonce + BigInt(L.queueAhead)) throw new Refused(`nonce ${nonce} is more than ${L.queueAhead} past the Safe’s (${s.nonce})`, 422)
}

/** A signature of `hash`, standalone, whose signer is an owner of `s`: its size, its form and an
 * ordinary key's recovery, all here. Whether an owner contract's or an approved hash counts is
 * `verified`'s. */
async function ownersSignature(r: Relayer, s: SafeState, hash: Hex, signature: Hex): Promise<Standalone> {
  if (bytesOf(signature) > r.config.limits.queueSignatureBytes) throw new Refused(`a signature has at most ${r.config.limits.queueSignatureBytes} bytes here`, 413)
  const c = await standalone(signature, hash)
  const owner = s.owners.find((o) => o.address === c.owner)
  if (!owner) throw new Refused(`${c.owner} is not an owner of the Safe`, 422)
  // a Winterlock owner reads only the low 20 bytes of its signature's third word (the Safe): the
  // 12 above must be zero, so that nobody makes copies of a signature that count as others
  if (owner.ours && c.type === 'CONTRACT_SIGNATURE') {
    const data = hexToBytes(c.signature).slice(97)
    if (data.length >= 96 && data.slice(64, 76).some((x) => x !== 0)) throw new NotOneForm('the Winterlock owner’s signature has bytes above the Safe’s address in its third word: not in its one form', 422)
  }
  return c
}

/**
 * Throws unless `c` counts for `hash` now. An ordinary key's does once recovered as an owner (Safe
 * checks it so: ecrecover, then its owner list); an owner contract's and an approved hash are asked
 * of the Safe (chain.ts, checkOne). A node that fails is the relayer's trouble, not the signature's.
 */
async function verified(r: Relayer, client: Chain['client'], s: SafeState, tx: SafeTx, hash: Hex, c: Standalone): Promise<void> {
  if (c.type === 'EOA' || c.type === 'ETH_SIGN') return
  try {
    await checkOne(client, s, tx, hash, c.signature, r.sender.address)
  } catch (e) {
    if (nodeFailed(e)) throw e
    throw new Refused(`the signature doesn’t count: ${explain(revertReason(e))}`, 422)
  }
}

/** Whether the relayer hasn't served the Safe yet (no setup or transaction of it included): what
 * it stores has less room. */
const unserved = (r: Relayer, chain: Chain, s: SafeState) => !r.store.knowsSafe(chain.config.id, s.address)

/**
 * Refuses what would take the Safe's pending transactions past its room (409): `queueBytesPerSafe`,
 * or `queueBytesPerNewSafe` for a Safe the relayer hasn't served; and what would take the bytes
 * stored for such Safes past their share of the chain's queue file (507).
 */
function safeRoom(r: Relayer, chain: Chain, s: SafeState, adding: number) {
  const L = r.config.limits
  const isNew = unserved(r, chain, s)
  const room = isNew ? L.queueBytesPerNewSafe : L.queueBytesPerSafe
  const held = r.store.queueBytesFrom(chain.config.id, s.address, s.nonce)
  if (held + adding > room) throw new Refused(`the queue holds ${held} bytes of this Safe’s pending transactions; it keeps at most ${room}`, 409)
  // history too: a Safe that moves its nonce and fills its room again has a budget a day
  const today = r.store.queueBytesToday(chain.config.id, s.address)
  if (today + adding > L.queueBytesPerSafePerDay) throw new Refused(`the queue stored ${today} bytes for this Safe today (UTC); it stores at most ${L.queueBytesPerSafePerDay} a day`, 409)
  if (isNew) {
    const u = r.store.queueUsage(chain.config.id)
    if (u.unserved + adding > (u.max * L.queueNewSafesPercent) / 100) throw new Refused('the queue’s room for Safes this relayer hasn’t served yet is full: a setup through the relayer gives the Safe its own', 507)
  }
}

/** Whether the queue holds this signature of `hash` already. */
function kept(r: Relayer, chain: Chain, hash: Hex, signature: Hex): boolean {
  return r.store.queueSigs(chain.config.id, hash).some((s) => s.signature === signature.toLowerCase())
}

/** Whether the queue holds `c` already, or one like it: an ordinary key has one signature of each
 * form per transaction (anyone can turn one into another that recovers the same: s → n − s), and
 * an approved hash one (its second word is free), so a second counts as a repeat. */
const keptLike = (have: QueueSig[], c: Standalone) =>
  have.some((x) => x.signature === c.signature.toLowerCase() || ((c.type === 'EOA' || c.type === 'ETH_SIGN' || c.type === 'APPROVED_HASH') && x.owner === c.owner && x.type === c.type))

/** A Winterlock owner's signature not in its one form: the Safe would take it, so a hand-in with
 * it is refused rather than sent with a signature the list doesn't hold. */
class NotOneForm extends Refused {}

/** Refuses a new signature of `owner` past `queueSigsPerOwner` for one transaction: 409, since
 * asking again doesn't help (429 is the rate limit's, with Retry-After). */
function ownerRoom(r: Relayer, chain: Chain, hash: Hex, owner: Address) {
  const n = r.store.queueSigs(chain.config.id, hash).filter((s) => s.owner === owner).length
  if (n >= r.config.limits.queueSigsPerOwner) throw new Refused(`the queue holds ${n} signatures of ${owner} for this transaction, as many as it keeps`, 409)
}

/** A proposal's fields, as the client sends them (app/src/lib/safe.ts, toService). */
function proposalTx(b: { [k: string]: unknown }, L: Limits): SafeTx {
  const data = b.data === null || b.data === undefined ? '0x' : p.hex(b.data, 'data')
  if (bytesOf(data) > L.queueDataBytes) throw new Refused(`a transaction’s data has at most ${L.queueDataBytes} bytes here`, 413)
  return {
    to: p.address(b.to, 'to'),
    value: p.uint(b.value, 'value', 0n),
    data,
    operation: p.operation(b.operation),
    safeTxGas: p.uint(b.safeTxGas, 'safeTxGas', 0n),
    baseGas: p.uint(b.baseGas, 'baseGas', 0n),
    gasPrice: p.uint(b.gasPrice, 'gasPrice', 0n),
    gasToken: b.gasToken === null || b.gasToken === undefined ? zeroAddress : p.address(b.gasToken, 'gasToken'),
    refundReceiver: b.refundReceiver === null || b.refundReceiver === undefined ? zeroAddress : p.address(b.refundReceiver, 'refundReceiver'),
    nonce: p.uint(b.nonce, 'nonce'),
  }
}

const sameTx = (a: SafeTx, b: SafeTx) => JSON.stringify(p.safeTxJson(a)) === JSON.stringify(p.safeTxJson(b))

/** A cancel: to the Safe itself, nothing sent, no data, a call. It only uses up the nonce. */
export const isCancel = (safe: Address, t: SafeTx) => getAddress(t.to) === getAddress(safe) && t.value === 0n && t.data === '0x' && t.operation === 0

/**
 * Room at the nonce for a new proposal of `owner`: at most `queuePerNonce` transactions, of them
 * at most `queuePerOwnerPerNonce` of one owner; cancels apart, at most
 * `queueCancelsPerOwnerPerNonce` of one owner. Each refusal (409) names its limit.
 */
function nonceRoom(r: Relayer, chain: Chain, safe: Address, tx: SafeTx, owner: Address) {
  const L = r.config.limits
  const at = r.store.queueAtNonce(chain.config.id, safe, tx.nonce)
  const cancels = at.filter((x) => isCancel(safe, x.tx))
  if (isCancel(safe, tx)) {
    const mine = cancels.filter((x) => x.proposer === owner).length
    if (mine >= L.queueCancelsPerOwnerPerNonce) throw new Refused(`the queue holds ${mine} cancel${mine > 1 ? 's' : ''} of ${owner} at nonce ${tx.nonce}, as many as it keeps of one owner (queueCancelsPerOwnerPerNonce): confirm that one`, 409)
    return
  }
  const others = at.filter((x) => !isCancel(safe, x.tx))
  if (others.length >= L.queuePerNonce) throw new Refused(`the queue holds ${others.length} transactions of this Safe at nonce ${tx.nonce}, as many as it keeps (queuePerNonce); a cancel still has room`, 409)
  const mine = others.filter((x) => x.proposer === owner).length
  if (mine >= L.queuePerOwnerPerNonce) throw new Refused(`the queue holds ${mine} proposals of ${owner} at nonce ${tx.nonce}, as many as it keeps of one owner (queuePerOwnerPerNonce); a cancel still has room`, 409)
}

/** The queue's limits, for clients to check before they sign (GET /). */
export function queueLimits(L: Limits) {
  return {
    perNonce: L.queuePerNonce,
    perOwnerPerNonce: L.queuePerOwnerPerNonce,
    cancelsApart: true,
    cancelsPerOwnerPerNonce: L.queueCancelsPerOwnerPerNonce,
    ahead: L.queueAhead,
    signatureBytes: L.queueSignatureBytes,
    sigsPerOwner: L.queueSigsPerOwner,
    dataBytes: L.queueDataBytes,
    bytesPerSafe: L.queueBytesPerSafe,
    bytesPerNewSafe: L.queueBytesPerNewSafe,
    keepDataDays: L.queueKeepDataDays,
  }
}

/** POST /v2/safes/{safe}/multisig-transactions/: a proposal with its sender's signature. `stored`:
 * whether anything new was kept (a repeat keeps nothing). */
export async function propose(r: Relayer, chainId: number, safeParam: string, body: unknown): Promise<{ tx: QueueTx; stored: boolean }> {
  const chain = chainOf(r, chainId)
  const L = r.config.limits
  const b = p.obj(body)
  const safe = p.address(safeParam, 'safe')
  const tx = proposalTx(b, L)
  const given = p.hex(b.contractTransactionHash, 'contractTransactionHash')
  const sender = p.address(b.sender, 'sender')
  const signature = p.hex(b.signature, 'signature')
  // the same proposal again, with a signature kept: taken without asking the chain
  const known = r.store.queueTx(chain.config.id, given)
  if (known && known.safe === safe && sameTx(known.tx, tx) && kept(r, chain, given, signature)) return { tx: known, stored: false }

  // the hash first, here: a wrong one costs no read of the chain
  const hash = localSafeTxHash(chain.config.id, safe, tx).toLowerCase() as Hex
  if (hash !== given.toLowerCase()) throw new Refused('contractTransactionHash is not the Safe’s hash of these fields', 422)
  const { view: client, block } = await pinned(chain.client)
  const s = await served(chain, client, safe, block)
  inWindow(L, s, tx.nonce)
  const c = await ownersSignature(r, s, hash, signature)
  if (c.owner !== sender) throw new Refused(`the signature is ${c.owner}’s, not the sender’s`, 422)
  // the rooms: before the chain is asked, and again right before the put, with nothing awaited in
  // between, since requests that came together all passed the first check while the chain answered
  const rooms = (): boolean => {
    const isNew = !r.store.queueTx(chain.config.id, hash)
    if (!isNew && keptLike(r.store.queueSigs(chain.config.id, hash), c)) return false
    if (isNew) nonceRoom(r, chain, safe, tx, sender)
    ownerRoom(r, chain, hash, c.owner)
    safeRoom(r, chain, s, bytesOf(c.signature) + QUEUE_SIG_ROW + (isNew ? bytesOf(tx.data) + QUEUE_TX_ROW : 0))
    return true
  }
  if (!rooms()) return { tx: r.store.queueTx(chain.config.id, hash)!, stored: false }
  await verified(r, client, s, tx, hash, c)
  if (!rooms()) return { tx: r.store.queueTx(chain.config.id, hash)!, stored: false }
  const stored = r.store.queuePut({ hash, chain: chain.config.id, safe, tx, proposer: sender, threshold: s.threshold }, [c], { unserved: unserved(r, chain, s) })
  return { tx: r.store.queueTx(chain.config.id, hash)!, stored: stored > 0 }
}

/** POST /v1/multisig-transactions/{safeTxHash}/confirmations/: a confirmation of a queued
 * transaction. `stored`: whether it was new. */
export async function confirm(r: Relayer, chainId: number, hashParam: string, body: unknown): Promise<{ signature: Hex; stored: boolean }> {
  const chain = chainOf(r, chainId)
  const hash = p.hex(hashParam, 'safeTxHash')
  const q = r.store.queueTx(chain.config.id, hash)
  if (!q) throw new Refused('no such transaction in this queue: propose it first', 404)
  const signature = p.hex(p.obj(body).signature, 'signature')
  if (kept(r, chain, q.hash, signature)) return { signature, stored: false }

  const { view: client, block } = await pinned(chain.client)
  const s = await served(chain, client, q.safe, block)
  inWindow(r.config.limits, s, q.tx.nonce)
  const c = await ownersSignature(r, s, q.hash, signature)
  // the rooms before the chain is asked and again right before the put (as in propose)
  const rooms = (): boolean => {
    if (keptLike(r.store.queueSigs(chain.config.id, q.hash), c)) return false
    ownerRoom(r, chain, q.hash, c.owner)
    safeRoom(r, chain, s, bytesOf(c.signature) + QUEUE_SIG_ROW)
    return true
  }
  if (!rooms()) return { signature: c.signature, stored: false }
  await verified(r, client, s, q.tx, q.hash, c)
  if (!rooms()) return { signature: c.signature, stored: false }
  const stored = r.store.queuePut(q, [c], { unserved: unserved(r, chain, s) })
  return { signature: c.signature, stored: stored > 0 }
}

/**
 * A hand-in's signatures into the queue (handin.ts), before anything else can refuse the hand-in:
 * each one that counts, standalone, whatever becomes of the hand-in. The blob is split into at most
 * as many parts as the Safe has owners. An owner's signature the queue can't keep (the owner's or
 * the Safe's room is full) refuses the hand-in, 409: the list must hold every signature on its way
 * to the chain. The limit of transactions at a nonce doesn't apply, since a hand-in has limits of
 * its own. Returns how many bytes were stored new.
 */
export async function keepHandIn(r: Relayer, client: Chain['client'], chain: Chain, s: SafeState, tx: SafeTx, hash: Hex, blob: Hex): Promise<number> {
  const L = r.config.limits
  const id = chain.config.id
  const sigs: Standalone[] = []
  const have = r.store.queueSigs(id, hash)
  let adding = r.store.queueTx(id, hash) ? 0 : bytesOf(tx.data) + QUEUE_TX_ROW
  for (const part of splitBlob(blob, s.owners.length)) {
    if (have.some((x) => x.signature === part.toLowerCase())) continue
    let c: Standalone
    try {
      c = await ownersSignature(r, s, hash, part)
    } catch (e) {
      if (e instanceof NotOneForm) throw e
      if (e instanceof Refused) continue // not an owner's: the Safe doesn't count it either
      throw e
    }
    if (keptLike([...have, ...sigs.map((x) => ({ ...x, hash, createdAt: 0 }))], c)) continue
    const n = have.filter((x) => x.owner === c.owner).length + sigs.filter((x) => x.owner === c.owner).length
    if (n >= L.queueSigsPerOwner) throw new Refused(`the queue holds ${n} signatures of ${c.owner} for this transaction, as many as it keeps: it can’t list this one`, 409)
    try {
      await verified(r, client, s, tx, hash, c)
    } catch (e) {
      if (e instanceof Refused) continue
      throw e
    }
    sigs.push(c)
    adding += bytesOf(c.signature) + QUEUE_SIG_ROW
  }
  if (!sigs.length) return 0
  // again right before the put, with nothing awaited in between (as in propose)
  const now = r.store.queueSigs(id, hash)
  const fresh = sigs.filter((c, i) => !keptLike([...now, ...sigs.slice(0, i).map((x) => ({ ...x, hash, createdAt: 0 }))], c))
  for (const c of fresh) {
    const n = now.filter((x) => x.owner === c.owner).length + fresh.filter((x) => x.owner === c.owner).length
    if (n > L.queueSigsPerOwner) throw new Refused(`the queue holds ${n - 1} signatures of ${c.owner} for this transaction, as many as it keeps: it can’t list this one`, 409)
  }
  if (!fresh.length) return 0
  adding = (r.store.queueTx(id, hash) ? 0 : bytesOf(tx.data) + QUEUE_TX_ROW) + fresh.reduce((n, c) => n + bytesOf(c.signature) + QUEUE_SIG_ROW, 0)
  safeRoom(r, chain, s, adding)
  sigs.splice(0, sigs.length, ...fresh)
  return r.store.queuePut({ hash, chain: id, safe: s.address, tx, threshold: s.threshold }, sigs, { unserved: unserved(r, chain, s) })
}

/**
 * Hand-ins from before the queue, into it: their signatures were checked at hand-in, so they are
 * only split here and their signers recovered. Once at start; a hand-in already in the queue is
 * left as it is. Returns how many were added.
 */
export async function backfill(r: Relayer, log: (m: string) => void = () => {}): Promise<number> {
  const thresholds = new Map<string, number>()
  let added = 0
  for (const rec of r.store.allHandedIn()) {
    const chain = r.chains.get(rec.chain)
    if (!chain) continue // a chain no longer served: no queue file for it
    if (r.store.queueTx(rec.chain, rec.id)) continue
    const key = `${rec.chain}:${rec.safe}`
    if (!thresholds.has(key)) {
      const s = await readSafe(chain.client, rec.safe, chain.config.safes).catch(() => null)
      if (!s) {
        log(`queue: ${rec.id} not added: its Safe didn’t answer; next start`)
        continue
      }
      thresholds.set(key, s.threshold)
    }
    const sigs: Standalone[] = []
    for (const part of splitBlob(rec.signatures)) {
      try {
        sigs.push(await standalone(part, rec.id))
      } catch {
        /* not a signature the queue lists */
      }
    }
    if (!sigs.length) continue
    r.store.queuePut({ hash: rec.id, chain: rec.chain, safe: rec.safe, tx: rec.tx, threshold: thresholds.get(key)! }, sigs, { now: rec.createdAt })
    added++
  }
  if (added) log(`queue: ${added} hand-ins from before the queue added to it`)
  return added
}

/**
 * Lets go of data the queue no longer needs: a transaction this relayer didn't see executed, whose
 * nonce the Safe used `queueKeepDataDays` ago, loses its data (its hash and every signature stay:
 * the app's stale-key check reads them). Marks the nonces used first, reading at most `perRun`
 * Safes' nonces a chain, the oldest first. Returns how many lost their data.
 */
export async function prune(r: Relayer, log: (m: string) => void = () => {}, now = Date.now(), perRun = 200): Promise<number> {
  let dropped = 0
  for (const chain of r.chains.values()) {
    const id = chain.config.id
    for (const safe of r.store.queueToCheck(id, perRun)) {
      try {
        r.store.queueMarkUsed(id, safe, await safeNonce(chain.client, safe), now)
      } catch (e) {
        if (nodeFailed(e)) break // the node didn't answer: next run
        // the Safe doesn't answer nonce() (its owners may have pointed it elsewhere): checked, so
        // that it waits its turn with the others
        r.store.queueMarkUsed(id, safe, 0n, now)
      }
    }
    const n = r.store.queueDropData(id, now - r.config.limits.queueKeepDataDays * 86_400_000)
    if (n) log(`queue: let go of the data of ${n} transactions on ${chain.config.name} (nonce used, not executed here)`)
    dropped += n
  }
  return dropped
}

const iso = (ms: number) => new Date(ms).toISOString()

/** A queued transaction as Safe's service shows one (app/src/lib/service.ts, ServiceTx). It is
 * executed once this relayer saw it included, sent by itself or by someone else. */
export function queueView(r: Relayer, q: QueueTx, sent: Record | undefined = r.store.get(q.hash), sigs: QueueSig[] = r.store.queueSigs(q.chain, q.hash)) {
  const executed = sent?.status === 'included'
  return {
    safe: q.safe,
    to: q.tx.to,
    value: q.tx.value.toString(),
    data: q.tx.data === '0x' ? null : q.tx.data,
    // let go a while after its nonce was used: the hash and signatures stand, the data isn't kept
    ...(q.dataDropped ? { dataDropped: true } : {}),
    operation: q.tx.operation,
    gasToken: q.tx.gasToken,
    safeTxGas: q.tx.safeTxGas.toString(),
    baseGas: q.tx.baseGas.toString(),
    gasPrice: q.tx.gasPrice.toString(),
    refundReceiver: q.tx.refundReceiver,
    nonce: q.tx.nonce.toString(),
    safeTxHash: q.hash,
    proposer: q.proposer ?? null,
    submissionDate: iso(q.createdAt),
    isExecuted: executed,
    isSuccessful: executed ? (sent.callSuccess ?? null) : null,
    transactionHash: executed ? (sent.txHash ?? null) : null,
    executionDate: executed ? iso(sent.updatedAt) : null,
    confirmationsRequired: q.threshold,
    confirmations: sigs.map((s: QueueSig) => ({ owner: s.owner, signature: s.signature, signatureType: s.type, submissionDate: iso(s.createdAt) })),
    // the signatures this relayer executed it with; another sender's are in its transaction
    signatures: executed && !sent.elsewhere ? sent.signatures : null,
  }
}

/** GET /v2/multisig-transactions/{safeTxHash}/ */
export function queueOne(r: Relayer, chainId: number, hashParam: string) {
  const chain = chainOf(r, chainId)
  const q = r.store.queueTx(chain.config.id, p.hex(hashParam, 'safeTxHash'))
  if (!q) throw new Refused('no such transaction in this queue', 404)
  return queueView(r, q)
}

const PAGE = 100
/** The most bytes of data and signatures one page of the list carries: past them the page ends
 * early, and `next` goes on from there. */
export const PAGE_BYTES = 2 * 1024 * 1024

function nonceParam(v: string | null, name: string): number | undefined {
  if (v === null) return undefined
  const n = p.uint(v, name)
  return n > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(n)
}

/** GET /v2/safes/{safe}/multisig-transactions/, with the filters the app's client sends. `self` is
 * this request's own URL, for the next and previous pages. The page is read from the database as
 * a page, not the whole list. */
export function queueList(r: Relayer, chainId: number, safeParam: string, self: URL) {
  const chain = chainOf(r, chainId)
  const safe = p.address(safeParam, 'safe')
  const q = self.searchParams
  const executed = q.get('executed')
  if (executed !== null && executed !== 'true' && executed !== 'false') throw new Refused('executed is true or false')
  const at = nonceParam(q.get('nonce'), 'nonce')
  const gte = nonceParam(q.get('nonce__gte'), 'nonce__gte')
  const lt = nonceParam(q.get('nonce__lt'), 'nonce__lt')
  const ordering = q.get('ordering') ?? '-nonce'
  if (ordering !== 'nonce' && ordering !== '-nonce') throw new Refused('ordering is nonce or -nonce')
  const limit = Math.min(nonceParam(q.get('limit'), 'limit') ?? PAGE, PAGE)
  const offset = nonceParam(q.get('offset'), 'offset') ?? 0
  if (limit < 1) throw new Refused('limit is at least 1')

  let from = gte ?? 0
  let to = lt ?? Number.MAX_SAFE_INTEGER
  if (at !== undefined) {
    from = Math.max(from, at)
    to = Math.min(to, at + 1)
  }
  const { count, rows } = r.store.queuePage(chain.config.id, safe, {
    from,
    to,
    executed: executed === null ? undefined : executed === 'true',
    desc: ordering === '-nonce',
    limit,
    offset,
    maxBytes: PAGE_BYTES,
  })
  const sigs = r.store.queueSigsOf(chain.config.id, rows.map((x) => x.tx.hash))
  const results = rows.map((x) => queueView(r, x.tx, x.sent, sigs.get(x.tx.hash) ?? []))
  const page = (o: number, l = limit) => {
    const u = new URL(self)
    u.searchParams.set('limit', String(l))
    u.searchParams.set('offset', String(o))
    return u.toString()
  }
  const end = offset + results.length
  return {
    count,
    next: end < count ? page(end) : null,
    previous: offset > 0 ? page(Math.max(0, offset - limit)) : null,
    results,
  }
}
