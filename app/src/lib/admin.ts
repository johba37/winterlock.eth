// The admin key's side, in the page: requests to the admin device, its answers, and the QR codes
// between them, through the admin crate's WebAssembly (android/testtool, admin_bg.wasm), which only
// the admin screens load. The messages are the core's (winterlock_core::admin): a phone and a board
// get the same request and give the same answer, so the app checks both the same way.
//
// The admin key signs at most one operation per number (the owner's proof takes that as given), and
// a phone keeps nothing between sessions, so the app keeps the owner's list of operations (db.ts,
// ops): it plans only under the first number without an answered operation, keeps at most one
// operation per number answered, and hands on only that one. An unanswered request under that
// number is replaced by the next operation planned; the phone may have signed it, and that
// signature is never kept or handed on. A board keeps its own log: it signs one operation per
// number, and the app asks it again for the one it signed (`earlierOps`).

import { getAddress, hexToBytes } from 'viem'
import type * as AdminWasm from '../wasm/admin.js'
import type { Hex, KeyRef, OpRecord } from './db'

let loading: Promise<typeof AdminWasm> | undefined

/** The admin crate's WebAssembly, loaded once. */
export function adminWasm(): Promise<typeof AdminWasm> {
  loading ??= import('../wasm/admin.js').then(async (m) => {
    await m.default()
    return m
  })
  return loading
}

/** The requests under `rec`'s number that it replaced (db.ts, putOp), latest first: a board that
 * refuses `rec` signed one of them, and signs that one again with the same bytes. */
export function earlierOps(rec: OpRecord): OpRecord[] {
  return [...(rec.replaced ?? [])].reverse().map((r) => ({ owner: rec.owner, number: rec.number, op: r.op, request: r.request, ...(r.basis ? { basis: r.basis } : {}), at: 0 }))
}

/** What an operation does, in a few words. */
export function opWords(op: OpRecord['op']): string {
  if (op.kind === 'set') return `a key into slot ${op.slot}`
  if (op.kind === 'empty') return `slot ${op.slot} emptied`
  if (op.kind === 'new-words') return op.reset ? 'your admin key moved to new words, and every slot emptied' : 'your admin key moved to new words'
  return op.reset ? 'your admin key moved, and every slot emptied' : 'your admin key moved'
}

/** The admin device's setup code, read: the admin key, the owner it gives, and whether the owner
 * the code names is that one. */
export interface AdminKeyRead {
  verifier: Hex
  key: Hex
  owner: Hex
  ownerMatches: boolean
}

/** An answer, read and checked (the admin crate's describe). */
export interface AnswerRead {
  owner: Hex
  number: string
  /** `was`, for a slot's operation: the key it expects in the slot, zero for an empty one */
  op: { kind: 'set' | 'empty' | 'update'; slot?: number; verifier?: Hex; key?: Hex; reset?: boolean; was?: { verifier: Hex; key: Hex } }
  signer: { verifier: Hex; key: Hex; isFirstAdminKey: boolean }
  signature: { bytes: number; valid: boolean }
  newKeySignature: null | 'missing' | { bytes: number; valid: boolean }
  /** an update's half signed by its new key alone (a device's answer to `asNewKeyRequest`) */
  signerIsNewKey?: boolean
}

/** The call that applies an answer whose signatures hold. */
export interface AnswerCall {
  owner: Hex
  number: string
  signer: KeyRef
  call: Hex
}

/** An address as the member compares it: checksummed, its first and last 8 characters after 0x. */
export function addressParts(address: string): { head: string; middle: string; tail: string } {
  const h = getAddress(address).slice(2)
  return { head: h.slice(0, 8), middle: h.slice(8, 32), tail: h.slice(32) }
}

/** The request's text (a single QR code) for an operation. */
export async function requestText(owner: Hex, number: number, op: OpRecord['op']): Promise<string> {
  const a = await adminWasm()
  switch (op.kind) {
    case 'set':
      return a.makeRequest(owner, String(number), 'set', op.slot, op.key.verifier, op.key.key, false, op.was?.verifier ?? '', op.was?.key ?? '')
    case 'empty':
      return a.makeRequest(owner, String(number), 'empty', op.slot, '', '', false, op.was?.verifier ?? '', op.was?.key ?? '')
    case 'update':
      return a.makeRequest(owner, String(number), 'update', 0, op.key.verifier, op.key.key, op.reset, '', '')
    case 'new-words':
      return a.makeRequest(owner, String(number), 'new-words', 0, '', '', op.reset, '', '')
  }
}

/** The request's text for the device that becomes the owner's admin key (#14): an update to its
 * own key at `number`, which it signs as the new key (core admin::Ask::AsNewKey). */
export async function asNewKeyRequest(owner: Hex, number: number, reset: boolean): Promise<string> {
  return (await adminWasm()).makeRequest(owner, String(number), 'as-new-key', 0, '', '', reset, '', '')
}

/** The new key's half of an update, read and checked: for this owner, number and reset, an update
 * to `key`, signed by that key itself. */
export async function newKeyHalf(half: Uint8Array, owner: Hex, number: number, key: KeyRef, reset: boolean): Promise<void> {
  const read: AnswerRead = JSON.parse((await adminWasm()).describeAnswer(half))
  if (read.owner.toLowerCase() !== owner.toLowerCase()) throw new Error('The device signed an update of another signer.')
  if (read.number !== String(number)) throw new Error(`The device signed operation ${read.number}, not ${number}.`)
  const sameKey = read.op.key?.toLowerCase() === key.key.toLowerCase() && read.op.verifier?.toLowerCase() === key.verifier.toLowerCase()
  if (read.op.kind !== 'update' || !sameKey || read.op.reset !== reset) throw new Error('The device signed another operation than the move of your admin key to it.')
  if (!read.signerIsNewKey || !read.signature.valid) throw new Error('The device’s signature as the new admin key doesn’t hold.')
}

/** The update joined from its halves: the current admin key's and the new key's, each an answer's
 * bytes; checked as one answer with both signatures. */
export async function joinHalves(current: Uint8Array, half: Uint8Array): Promise<{ read: AnswerRead; call: AnswerCall }> {
  const a = await adminWasm()
  const j: { answer: Hex } = JSON.parse(a.joinUpdate(current, half))
  const bytes = hexToBytes(j.answer)
  const read: AnswerRead = JSON.parse(a.describeAnswer(bytes))
  const nk = read.newKeySignature
  if (!read.signature.valid || !nk || nk === 'missing' || !nk.valid) throw new Error('The two signatures of the update don’t both hold.')
  return { read, call: JSON.parse(a.answerCall(bytes)) }
}

/** The owner whose address follows from `first`, its first admin key. */
export async function ownerOf(first: KeyRef): Promise<Hex> {
  return getAddress((await adminWasm()).ownerOf(first.verifier, first.key)) as Hex
}

/** Whether an answer is for this operation: the same owner, number and operation. An update to new
 * words is answered by an update to any key but the signer's, with the same reset, signed by the
 * current admin key and by the new key, both over this owner's and number's update. */
export function answers(read: AnswerRead, owner: Hex, number: number, op: OpRecord['op']): string | null {
  if (read.owner.toLowerCase() !== owner.toLowerCase()) return 'This answer is for another signer.'
  if (read.number !== String(number)) return `This answer is for operation ${read.number}, not ${number}.`
  if (!read.signature.valid) return 'The admin key’s signature in this answer doesn’t hold.'
  if (op.kind === 'new-words') {
    if (read.op.kind !== 'update' || read.op.reset !== op.reset || read.signerIsNewKey) return 'This answer is for another operation.'
    const nk = read.newKeySignature
    if (!nk || nk === 'missing' || !nk.valid) return 'The new words’ signature in this answer is missing or doesn’t hold.'
    if (read.op.key?.toLowerCase() === read.signer.key.toLowerCase()) return 'This answer keeps the admin key it has: it makes no new words.'
    return null
  }
  const sameKey = (k: KeyRef) => read.op.key?.toLowerCase() === k.key.toLowerCase() && read.op.verifier?.toLowerCase() === k.verifier.toLowerCase()
  // the key a slot's operation expects: zero in the answer for an empty slot
  const sameWas = (was: KeyRef | null) => {
    const w = read.op.was
    if (!w) return false
    return was ? w.key.toLowerCase() === was.key.toLowerCase() && w.verifier.toLowerCase() === was.verifier.toLowerCase() : BigInt(w.key) === 0n && BigInt(w.verifier) === 0n
  }
  const same =
    read.op.kind === op.kind &&
    (op.kind === 'update' ? sameKey(op.key) && read.op.reset === op.reset : read.op.slot === op.slot && sameWas(op.was) && (op.kind === 'empty' || sameKey(op.key)))
  return same ? null : 'This answer is for another operation.'
}

/** A request's CBOR, for the board (ADMIN_SIGN): the bytes inside its QR text, checked. */
export async function requestCbor(text: string): Promise<Uint8Array> {
  return (await adminWasm()).requestCbor(text)
}

/** A setup code from its text (phone) or its bytes (board), read and checked. */
export async function readAdminKey(from: string | Uint8Array): Promise<AdminKeyRead> {
  const a = await adminWasm()
  return JSON.parse(typeof from === 'string' ? a.readAdminKey(from) : a.readAdminKeyCbor(from))
}

/** A phone's animated answer, put back together from its codes. */
export class AnswerReader {
  private constructor(private inner: AdminWasm.Answer) {}

  static async start(): Promise<AnswerReader> {
    return new AnswerReader(new (await adminWasm()).Answer())
  }

  /** One code's text; its progress, or an error for a code of another kind. */
  take(text: string): { have: number; of: number; codes: number; done: boolean } {
    return JSON.parse(this.inner.take(text))
  }

  read(): AnswerRead {
    return JSON.parse(this.inner.result())
  }

  /** The answer's bytes, as a board's answer is (`newKeyHalf`, `joinHalves`). */
  bytes(): Uint8Array {
    return this.inner.bytes()
  }

  call(): AnswerCall {
    return JSON.parse(this.inner.call())
  }
}

/** An answer's bytes, read; the call that applies it only when asked for: the current admin key's
 * half of an update whose new key signs elsewhere has none until the halves are joined. */
export async function readAnswer(cbor: Uint8Array): Promise<{ read: AnswerRead; bytes: Uint8Array; call(): AnswerCall }> {
  const a = await adminWasm()
  return { read: JSON.parse(a.describeAnswer(cbor)), bytes: cbor, call: () => JSON.parse(a.answerCall(cbor)) }
}

/** A board's answer (ADMIN_SIGNED), read and checked, and the call that applies it. */
export async function boardAnswer(cbor: Uint8Array): Promise<{ read: AnswerRead; call: AnswerCall }> {
  const a = await adminWasm()
  return { read: JSON.parse(a.describeAnswer(cbor)), call: JSON.parse(a.answerCall(cbor)) }
}

/** The texts of the QR codes in a grey picture (one byte a pixel). */
export async function scanGrey(grey: Uint8Array, width: number, height: number): Promise<string[]> {
  return (await adminWasm()).scan(grey, width, height)
}
