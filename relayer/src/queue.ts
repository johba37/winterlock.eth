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
import { type SafeState, checkOne, explain, localSafeTxHash, nodeFailed, pinned, queueable, readSafe, revertReason } from './chain.ts'
import type { Limits } from './config.ts'
import { Refused } from './errors.ts'
import * as p from './parse.ts'
import { type Chain, type Relayer, chainOf } from './relayer.ts'
import type { QueueSig, QueueTx, Record, SignatureType } from './store.ts'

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

/** Answers of `served` per chain, Safe and block: one read of a Safe per block, whatever comes in. */
const servedAt = new WeakMap<Chain, Map<string, Promise<SafeState>>>()

/** The Safe the queue serves, at `block`: one of Safe's own code with a Winterlock owner, of v1.3.0
 * to v1.5.0. */
export function served(chain: Chain, client: Chain['client'], safe: Address, block: bigint): Promise<SafeState> {
  let m = servedAt.get(chain)
  if (!m) servedAt.set(chain, (m = new Map()))
  const key = `${getAddress(safe)}:${block}`
  const hit = m.get(key)
  if (hit) return hit
  if (m.size >= 1_000) m.clear()
  const read = (async () => {
    const s = await readSafe(client, safe, chain.config.safes)
    if (!s) throw new Refused(`${safe} is not a Safe on ${chain.config.name}`, 404)
    if (!s.owners.some((o) => o.ours)) throw new Refused('none of the Safe’s owners is a Winterlock owner: this queue serves only Safes with one', 422)
    if (!queueable(s.version)) throw new Refused(`this queue serves Safe v1.3.0 to v1.5.0, not v${s.version}`, 422)
    return s
  })()
  m.set(key, read)
  // a refusal stays for the block; a failure of the node is asked again
  read.catch((e) => {
    if (!(e instanceof Refused)) m.delete(key)
  })
  return read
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
  if (!s.owners.some((o) => o.address === c.owner)) throw new Refused(`${c.owner} is not an owner of the Safe`, 422)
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

/** Refuses what would take the Safe's pending transactions past `queueBytesPerSafe`: 409. */
function safeRoom(r: Relayer, chain: Chain, s: SafeState, adding: number) {
  const L = r.config.limits
  const held = r.store.queueBytesFrom(chain.config.id, s.address, s.nonce)
  if (held + adding > L.queueBytesPerSafe) throw new Refused(`the queue holds ${held} bytes of this Safe’s pending transactions; it keeps at most ${L.queueBytesPerSafe}`, 409)
}

/** Whether the queue holds this signature of `hash` already. */
function kept(r: Relayer, hash: Hex, signature: Hex): boolean {
  return r.store.queueSigs(hash).some((s) => s.signature === signature.toLowerCase())
}

/** Refuses a new signature of `owner` past `queueSigsPerOwner` for one transaction: 409, since
 * asking again doesn't help (429 is the rate limit's, with Retry-After). */
function ownerRoom(r: Relayer, hash: Hex, owner: Address) {
  const n = r.store.queueSigs(hash).filter((s) => s.owner === owner).length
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

/** POST /v2/safes/{safe}/multisig-transactions/: a proposal with its sender's signature. */
export async function propose(r: Relayer, chainId: number, safeParam: string, body: unknown): Promise<QueueTx> {
  const chain = chainOf(r, chainId)
  const L = r.config.limits
  const b = p.obj(body)
  const safe = p.address(safeParam, 'safe')
  const tx = proposalTx(b, L)
  const given = p.hex(b.contractTransactionHash, 'contractTransactionHash')
  const sender = p.address(b.sender, 'sender')
  const signature = p.hex(b.signature, 'signature')
  // the same proposal again, with a signature kept: taken without asking the chain
  const known = r.store.queueTx(given)
  if (known && known.chain === chain.config.id && known.safe === safe && sameTx(known.tx, tx) && kept(r, given, signature)) return known

  // the hash first, here: a wrong one costs no read of the chain
  const hash = localSafeTxHash(chain.config.id, safe, tx).toLowerCase() as Hex
  if (hash !== given.toLowerCase()) throw new Refused('contractTransactionHash is not the Safe’s hash of these fields', 422)
  const { view: client, block } = await pinned(chain.client)
  const s = await served(chain, client, safe, block)
  inWindow(L, s, tx.nonce)
  const c = await ownersSignature(r, s, hash, signature)
  if (c.owner !== sender) throw new Refused(`the signature is ${c.owner}’s, not the sender’s`, 422)
  if (!kept(r, hash, c.signature)) {
    const isNew = !r.store.queueTx(hash)
    if (isNew && r.store.queueAtNonce(chain.config.id, safe, tx.nonce) >= L.queuePerNonce) {
      throw new Refused(`the queue holds ${L.queuePerNonce} transactions of this Safe at nonce ${tx.nonce}, as many as it keeps`, 409)
    }
    ownerRoom(r, hash, c.owner)
    safeRoom(r, chain, s, bytesOf(c.signature) + (isNew ? bytesOf(tx.data) : 0))
  }
  await verified(r, client, s, tx, hash, c)
  r.store.queuePut({ hash, chain: chain.config.id, safe, tx, proposer: sender, threshold: s.threshold }, [c])
  return r.store.queueTx(hash)!
}

/** POST /v1/multisig-transactions/{safeTxHash}/confirmations/: a confirmation of a queued transaction. */
export async function confirm(r: Relayer, chainId: number, hashParam: string, body: unknown): Promise<{ signature: Hex }> {
  const chain = chainOf(r, chainId)
  const hash = p.hex(hashParam, 'safeTxHash')
  const q = r.store.queueTx(hash)
  if (!q || q.chain !== chain.config.id) throw new Refused('no such transaction in this queue: propose it first', 404)
  const signature = p.hex(p.obj(body).signature, 'signature')
  if (kept(r, q.hash, signature)) return { signature }

  const { view: client, block } = await pinned(chain.client)
  const s = await served(chain, client, q.safe, block)
  inWindow(r.config.limits, s, q.tx.nonce)
  const c = await ownersSignature(r, s, q.hash, signature)
  ownerRoom(r, q.hash, c.owner)
  safeRoom(r, chain, s, bytesOf(c.signature))
  await verified(r, client, s, q.tx, q.hash, c)
  r.store.queuePut(q, [c])
  return { signature: c.signature }
}

/**
 * A hand-in's signatures into the queue (handin.ts), before anything else can refuse the hand-in:
 * each one that counts, standalone, whatever becomes of the hand-in. The blob is split into at most
 * as many parts as the Safe has owners. One of an owner past `queueSigsPerOwner`, or past the Safe's
 * room, is left out; the limit of transactions at a nonce doesn't apply, since a hand-in has limits
 * of its own. Returns how many were kept.
 */
export async function keepHandIn(r: Relayer, client: Chain['client'], chain: Chain, s: SafeState, tx: SafeTx, hash: Hex, blob: Hex): Promise<number> {
  const L = r.config.limits
  const sigs: Standalone[] = []
  const have = r.store.queueSigs(hash)
  let adding = r.store.queueTx(hash) ? 0 : bytesOf(tx.data)
  const room = L.queueBytesPerSafe - r.store.queueBytesFrom(chain.config.id, s.address, s.nonce)
  for (const part of splitBlob(blob, s.owners.length)) {
    if (have.some((x) => x.signature === part.toLowerCase())) continue
    try {
      const c = await ownersSignature(r, s, hash, part)
      const n = have.filter((x) => x.owner === c.owner).length + sigs.filter((x) => x.owner === c.owner).length
      if (n >= L.queueSigsPerOwner || adding + bytesOf(c.signature) > room) continue
      await verified(r, client, s, tx, hash, c)
      sigs.push(c)
      adding += bytesOf(c.signature)
    } catch (e) {
      if (!(e instanceof Refused)) throw e
    }
  }
  if (sigs.length) r.store.queuePut({ hash, chain: chain.config.id, safe: s.address, tx, threshold: s.threshold }, sigs)
  return sigs.length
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
    if (r.store.queueTx(rec.id)) continue
    const chain = r.chains.get(rec.chain)
    if (!chain) continue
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
    r.store.queuePut({ hash: rec.id, chain: rec.chain, safe: rec.safe, tx: rec.tx, threshold: thresholds.get(key)! }, sigs, rec.createdAt)
    added++
  }
  if (added) log(`queue: ${added} hand-ins from before the queue added to it`)
  return added
}

const iso = (ms: number) => new Date(ms).toISOString()

/** A queued transaction as Safe's service shows one (app/src/lib/service.ts, ServiceTx). It is
 * executed once this relayer saw it included, sent by itself or by someone else. */
export function queueView(r: Relayer, q: QueueTx, sent: Record | undefined = r.store.get(q.hash), sigs: QueueSig[] = r.store.queueSigs(q.hash)) {
  const executed = sent?.status === 'included'
  return {
    safe: q.safe,
    to: q.tx.to,
    value: q.tx.value.toString(),
    data: q.tx.data === '0x' ? null : q.tx.data,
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
  const q = r.store.queueTx(p.hex(hashParam, 'safeTxHash'))
  if (!q || q.chain !== chain.config.id) throw new Refused('no such transaction in this queue', 404)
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
  })
  const sigs = r.store.queueSigsOf(rows.map((x) => x.tx.hash))
  const results = []
  let bytes = 0
  for (const x of rows) {
    const list = sigs.get(x.tx.hash) ?? []
    bytes += bytesOf(x.tx.tx.data) + list.reduce((n, s) => n + bytesOf(s.signature), 0) + (x.sent && !x.sent.elsewhere ? bytesOf(x.sent.signatures) : 0)
    if (results.length && bytes > PAGE_BYTES) break
    results.push(queueView(r, x.tx, x.sent, list))
  }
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
