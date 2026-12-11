// The confirmations a queue lists (queues.ts), checked as the Safe checks them when it executes:
// Safe v1.4.1's checkNSignatures, and v1.5.0's form of the contract-signature check. Neither queue
// is trusted for this: one that lies about a confirmation could otherwise make the screen show
// "2 of 3" when the chain would refuse, or offer to send a transaction that fails and still costs
// the relayer's fee.
//
// For each confirmation, in the order listed:
//   - the transaction's fields must hash to the SafeTx hash it is listed under (the core's hash);
//     otherwise none of its confirmations counts;
//   - its signer comes from the signature itself, never from the queue's label: a contract
//     signature (v = 0) and an approved hash (v = 1) name it in r; eth_sign (v > 30) and ECDSA
//     (v = 27 or 28) give it by ecrecover, done here;
//   - the signer must be among the Safe's owners, read on chain;
//   - a contract signature (EIP-1271): the owner must have code, and its isValidSignature, asked by
//     eth_call in the form the Safe's version asks it, must answer its magic value. An approved
//     hash: the Safe's approvedHashes(owner, hash) must be set on chain. (The Safe also takes one
//     from the owner that executes it; the relayer executes here, so that case doesn't arise.)
//   - each owner counts once: another signature of an owner whose signature counts already is a
//     duplicate, and is dropped.
// The count is the number of owners whose signature counts, out of the threshold read on chain.

import { type Address, concat, encodeAbiParameters, getAddress, hashMessage, hexToBytes, isAddressEqual, keccak256, parseAbi, parseAbiParameters, recoverAddress, toBytes, toHex } from 'viem'
import type { Ctx, SafeState } from './chain'
import type { Hex } from './db'
import { type SafeTx, parseSignature } from './safe'
import type { Source } from './service'

export type SignatureKind = 'contract' | 'approved-hash' | 'eth-sign' | 'ecdsa'

/** Why a listed confirmation doesn't count. */
export type Refusal =
  /** the transaction's fields don't hash to the SafeTx hash it is listed under */
  | 'wrong-hash'
  /** not a signature form the Safe takes */
  | 'unreadable'
  /** its signer isn't among the Safe's owners on chain */
  | 'not-owner'
  /** a contract signature whose owner has no code */
  | 'no-code'
  /** the owner contract refuses it, or ecrecover gives another signer than the owner named */
  | 'invalid'
  /** an approved hash that the owner hasn't approved on chain */
  | 'not-approved'
  /** another signature of an owner whose signature counts already */
  | 'duplicate'

/** A confirmation as a queue lists it, or as this device keeps it. */
export interface Listed {
  /** the owner the queue names: a label, never relied on */
  owner?: string | null
  signature: Hex | null
  held?: Source[]
  /** kept on this device (flows.ts's held record) rather than listed by a queue */
  here?: boolean
}

export interface CheckedConfirmation extends Listed {
  /** the owner the signature itself names or recovers to */
  signer?: Address
  kind?: SignatureKind
  counts: boolean
  why?: Refusal
  /** what Safe's signatures blob takes for it (safe.ts's pack): the contract signature's data, or
   * the 65 bytes */
  data?: Uint8Array
}

export interface Checked {
  /** whether the fields hash to the SafeTx hash they are listed under */
  hashOk: boolean
  list: CheckedConfirmation[]
  /** the signatures that count, one per owner, in the owners' order */
  sigs: { owner: Address; data: Uint8Array; contract: boolean }[]
  threshold: number
  nonce: number
  owners: Address[]
}

const DOMAIN_TYPEHASH = keccak256(toBytes('EIP712Domain(uint256 chainId,address verifyingContract)'))
const SAFE_TX_TYPEHASH = keccak256(
  toBytes('SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)'),
)

/** The 66 bytes a SafeTx hash is the keccak of (Safe v1.4.1's encodeTransactionData): what the
 * Safe passes to a contract owner's isValidSignature(bytes, bytes). */
export function safeTxData(chainId: number, safe: Address, t: SafeTx): Hex {
  const domain = keccak256(encodeAbiParameters(parseAbiParameters('bytes32, uint256, address'), [DOMAIN_TYPEHASH, BigInt(chainId), safe]))
  const struct = keccak256(
    encodeAbiParameters(parseAbiParameters('bytes32, address, uint256, bytes32, uint8, uint256, uint256, uint256, address, address, uint256'), [
      SAFE_TX_TYPEHASH,
      t.to,
      t.value,
      keccak256(t.data),
      t.operation,
      t.safeTxGas,
      t.baseGas,
      t.gasPrice,
      t.gasToken,
      t.refundReceiver,
      t.nonce,
    ]),
  )
  return concat(['0x1901', domain, struct])
}

const OWNER_1271 = parseAbi(['function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)'])
const OWNER_1271_DATA = parseAbi(['function isValidSignature(bytes data, bytes signature) view returns (bytes4)'])
const MAGIC_HASH = '0x1626ba7e'
const MAGIC_DATA = '0x20c13b0b'
const APPROVED = parseAbi(['function approvedHashes(address owner, bytes32 hash) view returns (uint256)'])

/** Whether the Safe's version asks a contract owner isValidSignature(bytes32, bytes) (v1.5.0 on),
 * rather than isValidSignature(bytes, bytes) with the 66 bytes (up to v1.4.1, and when the version
 * can't be read). */
export function asksByHash(version: string): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version)
  return !!m && (Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 5))
}

/** A signature's form, as the Safe reads one standalone signature: its kind and signer where the
 * signature names it, or why it can't be read. */
type Form = { kind: 'contract'; signer: Address; data: Uint8Array } | { kind: 'approved-hash'; signer: Address; data: Uint8Array } | { kind: 'eth-sign' | 'ecdsa'; v: number; data: Uint8Array } | null

function formOf(signature: Hex): Form {
  let b: Uint8Array
  try {
    b = hexToBytes(signature)
  } catch {
    return null
  }
  if (b.length === 65) {
    const v = b[64]
    // the Safe takes the low 160 bits of r as the owner
    if (v === 1) return { kind: 'approved-hash', signer: getAddress(toHex(b.slice(12, 32))), data: b }
    if (v === 0) return null
    return { kind: v > 30 ? 'eth-sign' : 'ecdsa', v, data: b }
  }
  try {
    const p = parseSignature(signature)
    return p.contract && p.owner ? { kind: 'contract', signer: p.owner, data: p.data } : null
  } catch {
    return null
  }
}

/** ecrecover over `digest` with the 65 bytes and `v`, as the EVM's precompile: null where it
 * would give the zero address. */
async function ecrecover(digest: Hex, data: Uint8Array, v: number): Promise<Address | null> {
  if (v !== 27 && v !== 28) return null
  const sig = new Uint8Array(data)
  sig[64] = v
  try {
    return getAddress(await recoverAddress({ hash: digest, signature: toHex(sig) }))
  } catch {
    return null
  }
}

/**
 * The listed confirmations of a transaction with fields `tx`, listed under the SafeTx hash `hash`,
 * checked against the Safe's state `state` read on chain (at `block`, if given). `computed` is the
 * core's hash of `tx` (flows.ts's safeTxHash).
 */
export async function checkConfirmations(
  ctx: Ctx,
  safe: Address,
  tx: SafeTx,
  hash: Hex,
  computed: Hex,
  state: SafeState,
  listed: Listed[],
  block?: bigint,
): Promise<Checked> {
  const base = { threshold: state.threshold, nonce: state.nonce, owners: state.owners }
  const hashOk = computed.toLowerCase() === hash.toLowerCase()
  if (!hashOk) return { ...base, hashOk, sigs: [], list: listed.map((c) => ({ ...c, counts: false, why: 'wrong-hash' as const })) }
  const data = safeTxData(ctx.chain.id, safe, tx)
  if (keccak256(data).toLowerCase() !== computed.toLowerCase()) throw new Error('The SafeTx hash computed here and the bytes it is the hash of disagree: no signature is checked.')
  const isOwner = (a: string) => state.owners.some((o) => isAddressEqual(o, a as Address))
  const byHash = asksByHash(state.version)
  const code = new Map<string, Promise<boolean>>()
  const hasCode = (a: Address) => {
    const k = a.toLowerCase()
    if (!code.has(k)) code.set(k, ctx.client.getCode({ address: a, blockNumber: block }).then((c) => !!c && c !== '0x', () => false))
    return code.get(k)!
  }
  const contractAccepts = async (owner: Address, sig: Uint8Array): Promise<boolean> => {
    try {
      const r = byHash
        ? await ctx.client.readContract({ address: owner, abi: OWNER_1271, functionName: 'isValidSignature', args: [computed, toHex(sig)], blockNumber: block })
        : await ctx.client.readContract({ address: owner, abi: OWNER_1271_DATA, functionName: 'isValidSignature', args: [data, toHex(sig)], blockNumber: block })
      return r.toLowerCase() === (byHash ? MAGIC_HASH : MAGIC_DATA)
    } catch {
      return false
    }
  }
  const approved = async (owner: Address): Promise<boolean> => {
    try {
      return (await ctx.client.readContract({ address: safe, abi: APPROVED, functionName: 'approvedHashes', args: [owner, computed], blockNumber: block })) !== 0n
    } catch {
      return false
    }
  }

  /** One signature, alone: its verdict, the same for each listing of it. */
  async function verdict(c: Listed): Promise<Omit<CheckedConfirmation, keyof Listed>> {
    const f = c.signature ? formOf(c.signature) : null
    if (!f) return { counts: false, why: 'unreadable' }
    if (f.kind === 'contract' || f.kind === 'approved-hash') {
      const at = { signer: f.signer, kind: f.kind, data: f.data }
      if (!isOwner(f.signer)) return { ...at, counts: false, why: 'not-owner' }
      if (f.kind === 'approved-hash') return (await approved(f.signer)) ? { ...at, counts: true } : { ...at, counts: false, why: 'not-approved' }
      if (!(await hasCode(f.signer))) return { ...at, counts: false, why: 'no-code' }
      return (await contractAccepts(f.signer, f.data)) ? { ...at, counts: true } : { ...at, counts: false, why: 'invalid' }
    }
    const signer = f.kind === 'eth-sign' ? await ecrecover(hashMessage({ raw: computed }), f.data, f.v - 4) : await ecrecover(computed, f.data, f.v)
    const at = { kind: f.kind, data: f.data, ...(signer ? { signer } : {}) }
    if (signer && isOwner(signer)) return { ...at, counts: true }
    // a signature that recovers to no owner: forged or for another hash, when the queue names an owner
    return { ...at, counts: false, why: c.owner && isOwner(c.owner) ? 'invalid' : 'not-owner' }
  }

  const seen = new Map<string, Promise<Omit<CheckedConfirmation, keyof Listed>>>()
  const list: CheckedConfirmation[] = []
  for (const c of listed) {
    const k = (c.signature ?? '').toLowerCase()
    if (!seen.has(k)) seen.set(k, verdict(c))
    list.push({ ...c, ...(await seen.get(k)!) })
  }
  // each owner once: the first of its signatures that counts
  const counted = new Set<string>()
  for (const c of list) {
    if (!c.counts) continue
    const o = c.signer!.toLowerCase()
    if (counted.has(o)) Object.assign(c, { counts: false, why: 'duplicate' })
    else counted.add(o)
  }
  const sigs = list
    .filter((c) => c.counts)
    .map((c) => ({ owner: c.signer!, data: c.data!, contract: c.kind === 'contract' }))
    .sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1))
  return { ...base, hashOk, list, sigs }
}
