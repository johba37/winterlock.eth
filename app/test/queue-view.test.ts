// What the queue's screens say about a transaction's listed signatures (src/lib/queue-view.ts, #69):
// who each one is from and who the queue lists it as, whether that claim is false, the counts by
// kind, the valid ones only the relayer's queue holds, the warning before Confirm, and the
// transactions that count at a nonce. On confirmations as the checks (confirmations.ts) leave them.

import { getAddress, toHex } from 'viem'
import { describe, expect, it } from 'vitest'
import type { CheckedConfirmation } from '../src/lib/confirmations'
import type { Checked } from '../src/lib/queue-trust'
import { type HideableEntry, countingAt, countingOnlyAtRelayer, hideable, invalidListed, listedCounts, listedHash, notRelayableCase, signatureView, splitHidden } from '../src/lib/queue-view'
import { hiddenHashes, hideEntry, unhideEntry } from '../src/lib/queue-hidden'
import { freshDb } from './helpers'
import { safeTx } from '../src/lib/safe'
import { safeName, shortAddress } from '../src/lib/wallet-view'

const me = getAddress('0x41907ae2fea2f4477962e0889e378b16dd57f145')
const alice = getAddress('0x09e55759548f593688ff226f0b3c91023321f364')
const stranger = getAddress('0x8cc64337ae3f3c0192d47f7e53c911627a77b338')
const owners = [me, alice]
const sig = '0x00' as const

const view = (c: Partial<CheckedConfirmation>) => signatureView({ signature: sig, counts: false, held: ['service'], ...c }, owners, me)

describe('a listed signature, as the screens show it', () => {
  it('one that counts: "you" or "another owner", no claim to question', () => {
    expect(view({ owner: me, signer: me, kind: 'contract', counts: true })).toMatchObject({ who: 'you', verdict: 'counts', valid: true, forged: false, reason: null })
    expect(view({ owner: alice, signer: alice, kind: 'ecdsa', counts: true })).toMatchObject({ who: 'owner', verdict: 'counts', valid: true, forged: false })
  })

  it('a copy of a valid one: valid, a duplicate, not forged', () => {
    expect(view({ owner: alice, signer: alice, kind: 'ecdsa', why: 'duplicate' })).toMatchObject({ who: 'owner', verdict: 'duplicate', valid: true, forged: false, reason: 'duplicate' })
  })

  it('a stranger’s under another owner’s name: the stranger shown, listed as that owner, forged', () => {
    const v = view({ owner: alice, signer: stranger, kind: 'ecdsa', why: 'invalid' })
    expect(v).toMatchObject({ shown: stranger, who: 'other', listedAs: alice, listedRole: 'owner', verdict: 'not-valid', valid: false, forged: true, reason: 'other-signer' })
  })

  it('a forged contract signature under the member’s own owner: never "you"; listed as theirs, forged', () => {
    const v = view({ owner: me, signer: me, kind: 'contract', why: 'invalid' })
    expect(v).toMatchObject({ shown: me, role: 'you', who: 'your-owner-address', listedRole: 'you', forged: true, reason: 'contract-refuses' })
    // no owner contract there yet: the same, for another reason
    expect(view({ owner: me, signer: me, kind: 'contract', why: 'no-code' })).toMatchObject({ who: 'your-owner-address', forged: true, reason: 'no-code' })
  })

  it('a signature listed under an address that isn’t an owner: not valid, not a forged owner’s', () => {
    expect(view({ owner: stranger, signer: stranger, kind: 'ecdsa', why: 'not-owner' })).toMatchObject({ who: 'other', verdict: 'not-valid', forged: false, reason: 'not-owner' })
  })

  it('one no signer can be recovered from, and fields under another hash: named by the queue only', () => {
    expect(view({ owner: alice, why: 'invalid', kind: 'ecdsa' })).toMatchObject({ shown: alice, who: 'named', forged: true, reason: 'no-signer' })
    expect(view({ owner: alice, why: 'wrong-hash' })).toMatchObject({ who: 'named', verdict: 'not-checked', valid: false, forged: false, reason: 'wrong-hash' })
  })

  it('where it is held: both queues, one, or this device', () => {
    expect(view({ held: ['relayer', 'service'] }).held).toBe('both')
    expect(view({ held: ['relayer'] }).held).toBe('relayer')
    expect(view({ held: undefined, here: true }).held).toBe('here')
  })
})

describe('the counts and lines over a transaction’s signatures', () => {
  const recording = [
    view({ owner: alice, signer: alice, kind: 'ecdsa', counts: true }),
    view({ owner: alice, signer: stranger, kind: 'ecdsa', why: 'invalid' }),
    view({ owner: alice, signer: alice, kind: 'ecdsa', why: 'duplicate' }),
  ]

  it('by kind: the forged one and the copy', () => {
    expect(listedCounts(recording)).toEqual({ invalid: 1, forged: 1, duplicate: 1, unchecked: 0 })
  })

  it('the warning before Confirm: any listed signature that isn’t valid; "all" when none is', () => {
    expect(invalidListed(recording)).toEqual({ n: 1, all: false })
    const madeUp = [view({ owner: alice, signer: stranger, kind: 'ecdsa', why: 'invalid' }), view({ owner: me, signer: me, kind: 'contract', why: 'invalid' })]
    expect(invalidListed(madeUp)).toEqual({ n: 2, all: true })
    expect(invalidListed([recording[0], recording[2]])).toBeNull()
    expect(invalidListed([])).toBeNull()
  })

  it('only the relayer’s queue holds it: named only where it counts, since only then Safe’s app shows fewer', () => {
    expect(countingOnlyAtRelayer(recording)).toEqual([])
    const mine = view({ owner: me, signer: me, kind: 'contract', counts: true, held: ['relayer'] })
    const forgedThere = view({ owner: alice, signer: stranger, kind: 'ecdsa', why: 'invalid', held: ['relayer'] })
    expect(countingOnlyAtRelayer([...recording, mine, forgedThere]).map((v) => v.shown)).toEqual([me])
  })
})

describe('the transactions that count at a nonce', () => {
  const item = (nonce: number, fill: number, more: Partial<Checked> = {}): Checked => ({
    tx: safeTx({ to: alice, value: 1n, nonce: BigInt(nonce) }),
    hash: toHex(new Uint8Array(32).fill(fill)),
    hashOk: true,
    confirmations: 1,
    ...more,
  })

  it('a valid one beside an entry under another hash; none where only that entry is', () => {
    const valid = item(0, 1)
    const broken = item(0, 2, { hashOk: false, confirmations: 0 })
    const elsewhere = item(1, 3, { hashOk: false, confirmations: 0 })
    expect(countingAt(0, [valid, broken, elsewhere], 0)).toEqual([valid.hash])
    expect(countingAt(0, [valid, broken, elsewhere], 1)).toEqual([])
  })
})

describe('a Safe’s name', () => {
  it('the member’s own is their Winterlock Wallet; a team Safe carries its short address', () => {
    const safe = getAddress('0x53fb196d5db15238b987b328c35f6b9650e701e8')
    expect(shortAddress(safe)).toBe('0x53fB19…E701e8')
    expect(safeName(false, safe)).toBe('Safe 0x53fB19…E701e8')
    expect(safeName(false, safe.toLowerCase())).toBe('Safe 0x53fB19…E701e8')
    expect(safeName(true, safe)).toBe('Winterlock Wallet')
  })
})

describe('which line a fully signed transaction that pays the relayer nothing gets (#69, #75)', () => {
  const at = (atService: boolean, oneOwner: boolean, keysLeft: number | null | undefined, resign = false) => notRelayableCase({ atService, oneOwner, keysLeft, resign })

  it('a Safe with more than one owner: where it is, whatever this browser’s keys', () => {
    for (const keys of [0, 1, 2, null, undefined]) {
      expect(at(true, false, keys)).toBe('service')
      expect(at(false, false, keys)).toBe('relayer-only')
    }
  })

  it('a one-owner Safe with no key left at the nonce: its own lines, never "another owner"', () => {
    expect(at(true, true, 0)).toBe('one-owner')
    expect(at(false, true, 0)).toBe('one-owner-relayer-only')
  })

  it('a one-owner Safe with a key left, its keys not read yet, or the nonce outside its tree: none', () => {
    for (const keys of [1, 2, null, undefined]) {
      expect(at(true, true, keys)).toBeNull()
      expect(at(false, true, keys)).toBeNull()
    }
  })

  it('none while a copy that pays the relayer can be signed: its offer says it', () => {
    for (const [service, one] of [[true, true], [false, true], [true, false], [false, false]] as const) expect(at(service, one, 1, true)).toBeNull()
  })
})

describe('hiding a queue entry: only one the app judged broken or forged, never a valid one (#88)', () => {
  const SAFE = getAddress('0x458bf69f636d9b38d61a79444132cd040569d771')
  const h = (n: number) => toHex(n, { size: 32 })
  const entry = (n: number, e: Partial<HideableEntry> = {}): HideableEntry => ({ hashOk: true, hash: h(n), service: { safeTxHash: h(n) }, confirmations: 0, signatures: [], ...e })
  const counts = view({ owner: alice, signer: alice, kind: 'ecdsa', counts: true })
  const copy = view({ owner: alice, signer: alice, kind: 'ecdsa', why: 'duplicate' })
  const forgedSig = view({ owner: alice, signer: stranger, kind: 'ecdsa', why: 'invalid' })
  const strangers = view({ owner: stranger, signer: stranger, kind: 'ecdsa', why: 'not-owner' })
  // valid entries: fields that hash, and a valid signature or none listed
  const valid = [
    entry(1),
    entry(2, { confirmations: 1, signatures: [counts] }),
    entry(3, { confirmations: 1, signatures: [counts, forgedSig, copy] }),
    entry(4, { confirmations: 1, signatures: [forgedSig, counts] }),
  ]
  // broken (fields under another hash) and forged (only signatures that aren't valid)
  const judged = [
    entry(5, { hashOk: false, hash: h(55), service: { safeTxHash: h(5) } }),
    entry(6, { signatures: [forgedSig] }),
    entry(7, { signatures: [forgedSig, strangers] }),
  ]

  it('offered on a broken or forged entry only', () => {
    for (const e of valid) expect(hideable(e)).toBe(false)
    for (const e of judged) expect(hideable(e)).toBe(true)
  })

  it('a broken entry is kept under the hash it is listed under', () => {
    expect(listedHash(judged[0])).toBe(h(5))
  })

  it('a valid entry is shown even where its hash is kept as hidden', () => {
    const all = [...valid, ...judged]
    const kept = new Set(all.map(listedHash))
    const { shown, hidden } = splitHidden(all, kept)
    expect(shown).toEqual(valid)
    expect(hidden).toEqual(judged)
    // a forged entry that gets a valid signature shows again
    const signedSince = { ...judged[1], confirmations: 1, signatures: [forgedSig, counts] }
    expect(splitHidden([signedSince], kept).shown).toEqual([signedSince])
  })

  it('the store refuses a valid entry, keeps a judged one by chain and Safe, and shows it again', async () => {
    const { db } = await freshDb()
    for (const e of valid) await expect(hideEntry(db, 11155111, SAFE, e)).rejects.toThrow('Only an entry that is broken or forged can be hidden.')
    expect([...(await hiddenHashes(db, 11155111, SAFE))]).toEqual([])
    await hideEntry(db, 11155111, SAFE, judged[0])
    await hideEntry(db, 11155111, SAFE, judged[1])
    expect([...(await hiddenHashes(db, 11155111, SAFE))].sort()).toEqual([h(5), h(6)].sort())
    // another chain, another Safe: nothing hidden there
    expect((await hiddenHashes(db, 421614, SAFE)).size).toBe(0)
    expect((await hiddenHashes(db, 11155111, alice)).size).toBe(0)
    await unhideEntry(db, 11155111, SAFE, h(5).toUpperCase().replace('0X', '0x'))
    expect([...(await hiddenHashes(db, 11155111, SAFE))]).toEqual([h(6)])
  })
})
