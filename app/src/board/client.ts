// The app's side of the board's USB link (PROTOCOL.md): every request, with its own id, and the
// board's answers and errors. It agrees with the Python client (tools/board_client.py) byte for
// byte; the tests check its frames against that client's.
//
// The board is AdminOwner's admin device: ADMIN_INFO and ADMIN_SIGN carry the same CBOR as the
// admin phone's codes (core admin::AdminKeyInfo, Request, Response). SETUP and RECOVER take the
// role as a last byte, always 1 (admin device). Since STATUS level 4, ADMIN_NEW_KEY carries a
// request whose ask is an update as the new key (core admin::Ask::AsNewKey): the board signs the
// update of another owner's admin key to its own key, and from then on serves that owner only
// (STATUS's `adopted`). A board that firmware 0.2.0 or older set up as a
// member's signer (24 words) reports damaged storage with its member key and the admin flag clear,
// refuses every request and only erases; the member's requests (GAS_KEY, TREES, ENROL, SIGN) are
// gone with STATUS level 3.
//
// Since level 6 the board moves the admin key to new words it makes itself: ADMIN_NEW_WORDS carries
// a request whose ask is UpdateToNewWords and the app's randomness; the member writes down and checks
// the words, and the answer is the whole update, signed by the admin key and by the new words (the
// phone's answer for the same request). The move is then pending (STATUS `moving`) until the app sends
// ADMIN_FINISH, once a chain holds the new key under that number, or ADMIN_ABANDON, once a chain used
// the number for another operation. While pending, the same request signs it again, and every other
// request is refused.
//
// Some requests wait for the member on the board: setup and recovery (minutes, at the member's
// pace) and an admin signature (the member confirms, then a few seconds on the chip). They have no
// timeout: the caller shows progress and may cancel (an AbortSignal sends CANCEL). Once the member
// has confirmed on the board, the board finishes the job and answers with its result, cancelled or
// not.
//
// While the board computes it doesn't read the port, and bytes sent then may be lost: the short
// requests (STATUS, ADMIN_INFO, CANCEL) are retried after a timeout.

import { type Address, type Hex, getAddress, hexToBytes, toHex } from 'viem'
import { Deframer, type Frame, Reader, T, Writer, encode } from './frame'
import type { Transport } from './transport'

export const ERROR_CODES: Record<number, string> = {
  1: 'unknown type',
  2: 'bad payload',
  3: 'bad version',
  4: 'busy',
  5: 'locked',
  6: 'not set up',
  7: 'already set up',
  8: 'rejected',
  9: 'cancelled',
  10: 'refused',
  11: 'storage failed',
  12: 'storage full',
  13: 'storage damaged',
}

export const CODE = { BUSY: 4, LOCKED: 5, NOT_SET_UP: 6, ALREADY_SET_UP: 7, REJECTED: 8, CANCELLED: 9, REFUSED: 10, DAMAGED: 13 } as const

/** Where a request failed: the board's error code, or the link. */
export type Failure = number | 'timeout' | 'disconnected' | 'restarted'

export class BoardError extends Error {
  constructor(
    readonly code: Failure,
    readonly text: string,
  ) {
    super(BoardError.say(code, text))
  }

  static say(code: Failure, text: string): string {
    switch (code) {
      case CODE.LOCKED:
        return 'The board is locked: enter your PIN on the board.'
      case CODE.REJECTED:
        return 'Rejected on the board: nothing was signed.'
      case CODE.CANCELLED:
        return 'Cancelled: the board signed nothing.'
      case CODE.BUSY:
        return 'The board is busy with another request: finish or reject it on the board.'
      case 'timeout':
        return `The board doesn’t answer (${text}). Check the cable, or restart the board.`
      case 'disconnected':
        return `The board’s link closed (${text}).`
      case 'restarted':
        return 'The board restarted: whatever it was doing was dropped. Enter the PIN on the board, then try again.'
      case CODE.REFUSED:
        if (MOVING.test(text)) return 'The board is moving your admin key to new words it made, and signs nothing else until that move is finished or abandoned. Open “Move your admin key” and choose “New words on this board”: Winterlock reads the chains and tells you whether to finish or abandon it on the board.'
        return `The board says: ${text} (${ERROR_CODES[code]}).`
      default:
        return `The board says: ${text} (${ERROR_CODES[code] ?? `error ${code}`}).`
    }
  }
}

/** The board's refusal of another operation under a number its log holds (board.rs, NUMBER_USED):
 * it signs only the one it signed under that number. */
/** The board's refusal while a move to new words it made is pending (core admin::MOVING). */
const MOVING = /is moving to new words/
export const boardMoving = (e: unknown): boolean => e instanceof BoardError && e.code === CODE.REFUSED && MOVING.test(e.text)
export const numberUsed = (e: unknown): boolean => e instanceof BoardError && e.code === CODE.REFUSED && /already used for a different operation/.test(e.text)
/** The board's refusal to sign as the new key for another owner (core admin::SIGNED_FOR_OWN,
 * ADOPTED_ONCE): it has signed for its own owner, or it became another owner's admin key already. */
export function adoptRefused(e: unknown): 'signed-for-own' | 'adopted-once' | null {
  if (!(e instanceof BoardError) || e.code !== CODE.REFUSED) return null
  if (/has signed for its own owner/.test(e.text)) return 'signed-for-own'
  if (/already became another owner's admin key/.test(e.text)) return 'adopted-once'
  return null
}

export type BoardState = 'blank' | 'locked' | 'unlocked' | 'damaged'
const STATES: BoardState[] = ['blank', 'locked', 'unlocked', 'damaged']

/** SETUP's and RECOVER's role byte: 1, AdminOwner's admin device (12 words). Up to firmware 0.2.0
 * a board could also be a member's signer (0, 24 words); such a board is now damaged until it is
 * erased. */
const ADMIN_ROLE = 1

/** The first STATUS level with the admin device's messages (firmware 0.2.0). */
export const ADMIN_LEVEL = 2
/** The first STATUS level with ADMIN_NEW_KEY and the adopted owner in STATUS. */
export const NEW_KEY_LEVEL = 4
/** The first STATUS level whose slot operations name the key they expect (AdminOwner's second
 * version, firmware 0.4.0): a board below it can't read the slot requests this version makes. */
export const SLOT_EXPECT_LEVEL = 5
/** The first STATUS level with the move to new words the board makes itself (ADMIN_NEW_WORDS). */
export const MOVE_LEVEL = 6

export interface BoardStatus {
  /** the level: 1 up to firmware 0.1.8, 2 for 0.2.0 (the admin device's messages), 3 since (admin
   * devices only) */
  protocol: number
  version: string
  state: BoardState
  busy: boolean
  testHooks: boolean
  recovered: boolean
  /** set up as an admin device: key and owner are then the admin key and its AdminOwner */
  admin: boolean
  /** the board's key: the admin key, or on a member's board of firmware 0.2.0 or older (damaged
   * now) its member key; null while blank */
  key: Hex | null
  owner: Address | null
  storageUsed: number
  storageSize: number
  statelessSignatures: number
  /** The owner the board adopted (level 4): it signed the update of that owner's admin key to its
   * own key, as the new key, under `number`, and serves that owner only from then on. Its admin key
   * is that owner's only once the update is applied on a chain (the owner's admin key word holds
   * the board's key); `owner` above stays the one the board's key makes. null if none. */
  adopted: { owner: Address; number: number } | null
  /** The move to new words the board signed and waits to finish or abandon (level 6): its number,
   * the new words' key and the update's reset. null if none. */
  moving: { number: number; key: Hex; reset: boolean } | null
}

export interface Identity {
  /** the admin key */
  key: Hex
  owner: Address
  recovered: boolean
}

export interface Waiting {
  signal?: AbortSignal
}

const hex = (b: Uint8Array) => toHex(b)
const isZero = (b: Uint8Array) => b.every((x) => x === 0)

export function parseStatus(p: Uint8Array): BoardStatus {
  const r = new Reader(p)
  const protocol = r.u8()
  const version = r.text()
  const state = STATES[r.u8()]
  if (!state) throw new Error('the board reports an unknown state')
  const busy = r.u8() === 1
  const flags = r.u8()
  const mk = r.take(32)
  const owner = r.take(20)
  // a member's board's key trees (2): always 0 since level 3
  r.u16()
  const [storageUsed, storageSize, statelessSignatures] = [r.u32(), r.u32(), r.u32()]
  // level 4: the adopted owner and its update's number, zeros if none
  let adopted: BoardStatus['adopted'] = null
  if (protocol >= NEW_KEY_LEVEL) {
    const [o, n] = [r.take(20), r.u32()]
    if (flags & 8) adopted = { owner: getAddress(hex(o)), number: n }
  }
  // level 6: the pending move to new words, zeros if none
  let moving: BoardStatus['moving'] = null
  if (protocol >= MOVE_LEVEL) {
    const [n, k, reset] = [r.u32(), r.take(32), r.u8()]
    if (flags & 16) moving = { number: n, key: hex(k), reset: reset === 1 }
  }
  const s: BoardStatus = {
    protocol,
    version,
    state,
    busy,
    testHooks: (flags & 1) !== 0,
    recovered: (flags & 2) !== 0,
    admin: (flags & 4) !== 0,
    key: isZero(mk) ? null : hex(mk),
    owner: isZero(owner) ? null : getAddress(hex(owner)),
    storageUsed,
    storageSize,
    statelessSignatures,
    adopted,
    moving,
  }
  r.end()
  return s
}

export function parseIdentity(p: Uint8Array): Identity {
  const r = new Reader(p)
  const id = { key: hex(r.take(32)), owner: getAddress(hex(r.take(20))), recovered: r.u8() === 1 }
  r.end()
  return id
}

/** ADMIN_INFO's and ADMIN_SIGNED's payload: a length (2), then that many bytes of CBOR. */
export function parseSized(p: Uint8Array): Uint8Array {
  const r = new Reader(p)
  const out = r.take(r.u16())
  r.end()
  return out
}

/** ADMIN_SIGN's payload: the request's CBOR with its length. */
export function adminSignPayload(cbor: Uint8Array): Uint8Array {
  if (cbor.length > 0xffff) throw new Error('an admin request is at most 65,535 bytes')
  return new Writer().u16(cbor.length).bytes(cbor).out()
}

/** ADMIN_NEW_WORDS's payload: the request's CBOR with its length, then the app's randomness. */
export function newWordsPayload(cbor: Uint8Array, appRandom: Uint8Array): Uint8Array {
  if (appRandom.length !== 32) throw new Error('the app’s randomness is 32 bytes')
  return new Writer().bytes(adminSignPayload(cbor)).bytes(appRandom).out()
}

/** ADMIN_FINISH's payload: the pending move's number and the new words' key. */
export function finishPayload(number: number, key: Hex): Uint8Array {
  const k = hexToBytes(key)
  if (k.length !== 32) throw new Error('a key is 32 bytes')
  return new Writer().u32(number).bytes(k).out()
}

/** ADMIN_ABANDON's payload: the pending move's number. */
export function abandonPayload(number: number): Uint8Array {
  return new Writer().u32(number).out()
}

/** SETUP's payload: the app's randomness and the role byte. */
export function setupPayload(appRandom: Uint8Array): Uint8Array {
  if (appRandom.length !== 32) throw new Error('the app’s randomness is 32 bytes')
  return new Writer().bytes(appRandom).u8(ADMIN_ROLE).out()
}

export function parseError(p: Uint8Array): { code: number; text: string } {
  const r = new Reader(p)
  return { code: r.u8(), text: r.text() }
}

export function parseScreen(p: Uint8Array): string[] {
  const r = new Reader(p)
  const n = r.u8()
  return Array.from({ length: n }, () => r.text())
}

interface Pending {
  type: number
  answer: number
  resolve(f: Frame): void
  reject(e: Error): void
}

type Listener<A> = (a: A) => void

export class BoardClient {
  private d = new Deframer()
  private pending = new Map<number, Pending>()
  private nextId = 1
  private quiet: ReturnType<typeof setTimeout> | undefined
  private open = false
  private booted = new Set<Listener<BoardStatus>>()
  private closedL = new Set<Listener<string>>()
  /** Frames that answered no request of this client (another client's, or late ones). */
  strays = 0

  constructor(readonly transport: Transport) {}

  async connect() {
    await this.transport.open({ data: (b) => this.data(b), closed: (why) => this.closed(why) })
    this.open = true
  }

  get connected() {
    return this.open
  }

  /** A request of this client is waiting for its answer. */
  get busy() {
    return this.pending.size > 0
  }

  /** The bootloader's text and anything else that wasn't a frame, for diagnostics. */
  get noise() {
    return this.d.noise
  }

  onBooted(f: Listener<BoardStatus>) {
    this.booted.add(f)
    return () => this.booted.delete(f)
  }

  onClosed(f: Listener<string>) {
    this.closedL.add(f)
    return () => this.closedL.delete(f)
  }

  async close() {
    if (!this.open) return
    await this.transport.close()
    this.closed('closed by the app')
  }

  private closed(why: string) {
    if (!this.open) return
    this.open = false
    clearTimeout(this.quiet)
    for (const p of this.pending.values()) p.reject(new BoardError('disconnected', why))
    this.pending.clear()
    for (const f of this.closedL) f(why)
  }

  private data(b: Uint8Array) {
    this.d.push(b)
    this.drain()
  }

  private drain() {
    let f: Frame | null
    while ((f = this.d.next())) this.frame(f)
    clearTimeout(this.quiet)
    // a frame that started and stopped for 500 ms is given up (the Python client's pause)
    if (this.d.held())
      this.quiet = setTimeout(() => {
        const before = this.d.held()
        this.d.stalled()
        if (this.d.held() !== before) this.drain()
      }, 500)
  }

  private frame(f: Frame) {
    if (f.type === T.EV_BOOTED) {
      // the board started again: whatever it was doing is gone
      for (const p of this.pending.values()) p.reject(new BoardError('restarted', 'the board restarted'))
      this.pending.clear()
      let s: BoardStatus
      try {
        s = parseStatus(f.payload)
      } catch {
        return
      }
      for (const l of this.booted) l(s)
      return
    }
    const p = this.pending.get(f.id)
    if (!p) {
      this.strays++
      return
    }
    this.pending.delete(f.id)
    if (f.type === T.A_ERROR) {
      let e = { code: 0, text: 'an error the app can’t read' }
      try {
        e = parseError(f.payload)
      } catch {
        /* keep the generic one */
      }
      p.reject(new BoardError(e.code, e.text))
    } else if (f.type !== p.answer) {
      p.reject(new Error(`the board answered request type ${p.type} with type ${f.type}`))
    } else p.resolve(f)
  }

  private id(): number {
    const id = this.nextId
    this.nextId = (this.nextId % 0xffff) + 1
    return id
  }

  /** Sends a request and waits for its answer (no timeout unless one is given). */
  async request(type: number, payload: Uint8Array, answer: number, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<Frame> {
    if (!this.open) throw new BoardError('disconnected', 'no board connected')
    opts.signal?.throwIfAborted()
    const id = this.id()
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    const done = new Promise<Frame>((resolve, reject) => {
      this.pending.set(id, { type, answer, resolve, reject })
      if (opts.timeoutMs) {
        timer = setTimeout(() => {
          if (this.pending.delete(id)) reject(new BoardError('timeout', `no answer in ${opts.timeoutMs! / 1000} s`))
        }, opts.timeoutMs)
      }
      if (opts.signal) {
        onAbort = () => {
          void this.cancelWhile(id)
        }
        opts.signal.addEventListener('abort', onAbort, { once: true })
      }
    })
    try {
      await this.transport.write(encode(type, id, payload))
      return await done
    } finally {
      clearTimeout(timer)
      this.pending.delete(id)
      if (onAbort) opts.signal!.removeEventListener('abort', onAbort)
    }
  }

  /** CANCEL until the request `id` is answered (the board may be computing and miss a frame). */
  private async cancelWhile(id: number) {
    for (let i = 0; i < 20 && this.pending.has(id) && this.open; i++) {
      try {
        await this.cancel()
        return
      } catch {
        /* the board missed it: again */
      }
    }
  }

  /**
   * A short request: a timeout, and retries (each with a new id), after a timeout or after the
   * board restarted while it waited. Many ESP32 boards reset when their port opens, so the first
   * STATUS can meet BOOTED. Every short request only reads, or cancels, so asking again is safe.
   */
  private async short(type: number, payload: Uint8Array, answer: number, timeoutMs = 4000, tries = 3): Promise<Frame> {
    let last: unknown
    for (let i = 0; i < tries; i++) {
      try {
        return await this.request(type, payload, answer, { timeoutMs })
      } catch (e) {
        last = e
        if (!(e instanceof BoardError && (e.code === 'timeout' || e.code === 'restarted'))) throw e
      }
    }
    throw last
  }

  async status(): Promise<BoardStatus> {
    return parseStatus((await this.short(T.STATUS, new Uint8Array(), T.A_STATUS)).payload)
  }

  /** Setup on the board as an admin device, with the app's 32 random bytes; the member goes through
   * it on the board (12 words). The identity is the admin key and its AdminOwner. */
  async setup(appRandom: Uint8Array, w: Waiting = {}): Promise<Identity> {
    return parseIdentity((await this.request(T.SETUP, setupPayload(appRandom), T.A_IDENTITY, w)).payload)
  }

  /** Recovery: the member enters the 12 words and a PIN on the board. */
  async recover(w: Waiting = {}): Promise<Identity> {
    return parseIdentity((await this.request(T.RECOVER, Uint8Array.of(ADMIN_ROLE), T.A_IDENTITY, w)).payload)
  }

  /** An admin device's key: core admin::AdminKeyInfo's CBOR, as the phone's setup code carries it. */
  async adminInfo(): Promise<Uint8Array> {
    return parseSized((await this.short(T.ADMIN_INFO, new Uint8Array(), T.A_ADMIN_INFO)).payload)
  }

  /** An admin request (core admin::Request's CBOR), signed once the member confirms on the board:
   * the response's CBOR (admin::Response). */
  async adminSign(request: Uint8Array, w: Waiting = {}): Promise<Uint8Array> {
    return parseSized((await this.request(T.ADMIN_SIGN, adminSignPayload(request), T.A_ADMIN_SIGNED, w)).payload)
  }

  /** An update as the new key (level 4): `request` is an admin request's CBOR whose ask is
   * AsNewKey. The board shows it, the member confirms, and the answer is the board's half of the
   * update, signed by its key as the new key (ADMIN_SIGNED, core admin::Response). Join it with the
   * current admin key's half (core admin::join_update) for the call. Before level 4 the board
   * refuses the type as unknown. */
  async adminNewKey(request: Uint8Array, w: Waiting = {}): Promise<Uint8Array> {
    return parseSized((await this.request(T.ADMIN_NEW_KEY, adminSignPayload(request), T.A_ADMIN_SIGNED, w)).payload)
  }

  /** The move to new words on the board itself (level 6): `request` is an admin request's CBOR whose
   * ask is UpdateToNewWords. The member checks the operation, writes down and checks the new words,
   * waits for their key and confirms; the answer is the update signed by the admin key and by the new
   * words (core admin::Response). While that move is pending, the same request signs it again with no
   * new words, and `appRandom` is then unused. */
  async adminNewWords(request: Uint8Array, appRandom: Uint8Array, w: Waiting = {}): Promise<Uint8Array> {
    return parseSized((await this.request(T.ADMIN_NEW_WORDS, newWordsPayload(request, appRandom), T.A_ADMIN_SIGNED, w)).payload)
  }

  /** Finishes the pending move under `number` once a chain holds `key` as the owner's admin key under
   * it: the member confirms, and the board signs with the new words from then on. At once if it
   * already does. */
  async adminFinish(number: number, key: Hex, w: Waiting = {}): Promise<BoardStatus> {
    return parseStatus((await this.request(T.ADMIN_FINISH, finishPayload(number, key), T.A_STATUS, w)).payload)
  }

  /** Abandons the pending move under `number` once a chain used the number for another operation:
   * the member confirms, and the board keeps its key. At once if nothing is pending. */
  async adminAbandon(number: number, w: Waiting = {}): Promise<BoardStatus> {
    return parseStatus((await this.request(T.ADMIN_ABANDON, abandonPayload(number), T.A_STATUS, w)).payload)
  }

  /** Cancels the request the board is working on, if any. */
  async cancel(): Promise<void> {
    await this.short(T.CANCEL, new Uint8Array(), T.A_DONE, 3000, 2)
  }

  // --- test builds only (the firmware's test hooks) ---

  /** Presses buttons ("L", "R", "B" for both) and returns the screen's text after them. */
  async testButtons(events: string): Promise<string[]> {
    const ev = Uint8Array.from(events, (c) => ({ L: 1, R: 2, B: 3 })[c as 'L' | 'R' | 'B'] ?? 0)
    return parseScreen((await this.request(T.TEST_BUTTONS, ev, T.A_SCREEN, { timeoutMs: 600_000 })).payload)
  }

  async testScreen(): Promise<string[]> {
    return parseScreen((await this.short(T.TEST_SCREEN, new Uint8Array(), T.A_SCREEN)).payload)
  }
}
