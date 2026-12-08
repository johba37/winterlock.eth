// The admin key's side, in the page: requests to the admin device, its answers, and the QR codes
// between them, through the admin crate's WebAssembly (android/testtool, admin_bg.wasm), which only
// the admin screens load. The messages are the core's (winterlock_core::admin): a phone and a board
// get the same request and give the same answer, so the app checks both the same way.
//
// The admin key signs at most one operation per number (the owner's proof takes that as given), and
// a phone keeps nothing between sessions, so the app keeps the owner's list of operations (db.ts,
// ops) and asks for each number once.

import { getAddress } from 'viem'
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
  op: { kind: 'set' | 'empty' | 'update'; slot?: number; verifier?: Hex; key?: Hex; reset?: boolean }
  signer: { verifier: Hex; key: Hex; isFirstAdminKey: boolean }
  signature: { bytes: number; valid: boolean }
  newKeySignature: null | 'missing' | { bytes: number; valid: boolean }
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
      return a.makeRequest(owner, String(number), 'set', op.slot, op.key.verifier, op.key.key, false)
    case 'empty':
      return a.makeRequest(owner, String(number), 'empty', op.slot, '', '', false)
    case 'update':
      return a.makeRequest(owner, String(number), 'update', 0, op.key.verifier, op.key.key, op.reset)
  }
}

/** Whether an answer is for this operation: the same owner, number and operation. */
export function answers(read: AnswerRead, owner: Hex, number: number, op: OpRecord['op']): string | null {
  if (read.owner.toLowerCase() !== owner.toLowerCase()) return 'This answer is for another owner.'
  if (read.number !== String(number)) return `This answer is for operation ${read.number}, not ${number}.`
  if (!read.signature.valid) return 'The admin key’s signature in this answer doesn’t hold.'
  const sameKey = (k: KeyRef) => read.op.key?.toLowerCase() === k.key.toLowerCase() && read.op.verifier?.toLowerCase() === k.verifier.toLowerCase()
  const same =
    read.op.kind === op.kind &&
    (op.kind === 'update' ? sameKey(op.key) && read.op.reset === op.reset : read.op.slot === op.slot && (op.kind === 'empty' || sameKey(op.key)))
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

  call(): AnswerCall {
    return JSON.parse(this.inner.call())
  }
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
