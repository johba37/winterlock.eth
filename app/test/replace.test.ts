// Replace and cancel at a Safe nonce (lib/replace.ts): the keys left at a nonce, counted from the
// records the signing path writes and reads; the limit across a transaction, its replacement and a
// cancel; a second browser of the same owner, whose keys are its own; the nonces offered; and the
// room in the relayer's queue.

import { IDBFactory } from 'fake-indexeddb'
import { type Address, toHex } from 'viem'
import { describe, expect, it } from 'vitest'
import { ADMIN_KEYS, type AdminDeviceRecord, type TreeRecord, all, openDb, putTree, treeId, usesOf, writeStrict } from '../src/lib/db'
import { type Core, Refused, recordThenSign } from '../src/lib/keylog'
import type { Queues } from '../src/lib/queues'
import { choicesFrom, keysLeft, recheck, refusal, roomFor } from '../src/lib/replace'
import { type SafeTx, cancelTx, contractSignature, encodeForCore, safeTx } from '../src/lib/safe'
import type { ServiceTx } from '../src/lib/service'
import { StaleLog, staleLogCheck } from '../src/lib/stale'
import { directCore, freshDb, hexBytes, rand, randAddress, wasm } from './helpers'

const CHAIN = 11155111

/** A browser's device key in `slot` of `owner`, with its key tree for `safe` (nonces 5 to 12). */
async function browser(db: IDBDatabase, core: Core, owner: Address, safe: Address, slot: number): Promise<{ device: AdminDeviceRecord; tree: TreeRecord }> {
  const seed = rand(32)
  const k = await core.call<{ publicKey: Uint8Array; keptLeaves: Uint8Array }>('newDeviceKey', { seed })
  const device: AdminDeviceRecord = {
    id: 'this',
    kind: 'admin',
    keys: ADMIN_KEYS,
    owner,
    firstAdmin: { verifier: randAddress(), key: toHex(rand(32)) },
    adminDevice: 'browser',
    seed: toHex(seed),
    publicKey: toHex(k.publicKey),
    keptLeaves: toHex(k.keptLeaves),
    slot,
    setting: slot,
    createdAt: 0,
  }
  const salt = rand(32)
  const built = await core.call<{ cache: Uint8Array; root: Uint8Array }>('adminBuildTree', {
    seed,
    chain: CHAIN,
    owner: hexBytes(owner),
    safe: hexBytes(safe),
    slot,
    setting: slot,
    start: 5,
    salt,
    height: 4,
  })
  const tree: TreeRecord = {
    id: treeId(CHAIN, safe, toHex(built.root)),
    chain: CHAIN,
    safe,
    owner,
    device: slot,
    generation: slot,
    start: 5,
    height: 4,
    salt: toHex(salt),
    root: toHex(built.root),
    cache: toHex(built.cache),
    createdAt: 0,
    relayerFirst: true,
  }
  await putTree(db, tree)
  return { device, tree }
}

const hashOf = (safe: Address, t: SafeTx) => toHex(wasm.safe_tx_hash(BigInt(CHAIN), hexBytes(safe), encodeForCore(t)))

/** Signs `t` as the app does (record, then sign): the signature as a queue holds it. */
async function sign(db: IDBDatabase, core: Core, b: { device: AdminDeviceRecord; tree: TreeRecord }, t: SafeTx) {
  const hash = hashOf(b.tree.safe, t)
  const s = await recordThenSign(db, core, b.device, b.tree, encodeForCore(t), Number(t.nonce), hash)
  return { ...s, hash, signature: contractSignature(b.device.owner, s.data) }
}

async function left(db: IDBDatabase, tree: TreeRecord, nonce: number) {
  return keysLeft(tree, await usesOf(db, tree.chain, tree.safe, tree.root), nonce)
}

const qtx = (safe: Address, nonce: number, hash: string, confirmations: { owner: Address; signature: string }[], more: Partial<ServiceTx> = {}): ServiceTx =>
  ({ safe, nonce, safeTxHash: hash, isExecuted: false, confirmations, ...more }) as unknown as ServiceTx

const STORES = ['device', 'certs', 'trees', 'uses', 'stateless', 'safes', 'settings', 'checked', 'held']
async function copyDb(from: IDBDatabase): Promise<IDBDatabase> {
  const to = await openDb(new IDBFactory())
  for (const s of STORES) {
    const rows = await all<unknown>(from, s)
    if (rows.length) await writeStrict(to, s, rows)
  }
  return to
}

describe('the keys left at a nonce', () => {
  it('counts the nonce’s two keys in the tree’s uses; null outside the tree', () => {
    const tree = { start: 5, height: 4 } // nonces 5 to 12, keys 0 to 15
    expect(keysLeft(tree, [], 5)).toBe(2)
    expect(keysLeft(tree, [{ keyIndex: 4 }], 7)).toBe(1)
    expect(keysLeft(tree, [{ keyIndex: 5 }], 7)).toBe(1)
    expect(keysLeft(tree, [{ keyIndex: 4 }, { keyIndex: 5 }], 7)).toBe(0)
    expect(keysLeft(tree, [{ keyIndex: 4 }, { keyIndex: 5 }], 8)).toBe(2)
    expect(keysLeft(tree, [{ keyIndex: 15 }], 12)).toBe(1)
    expect(keysLeft(tree, [], 4)).toBeNull()
    expect(keysLeft(tree, [], 13)).toBeNull()
  })

  it('a transaction, its replacement, then a cancel: 2, 1, 0, and the cancel is refused with nothing recorded', async () => {
    const { db } = await freshDb()
    const core = directCore()
    const safe = randAddress()
    const a = await browser(db, core, randAddress(), safe, 1)
    expect(await left(db, a.tree, 7)).toBe(2)
    const t1 = safeTx({ to: randAddress(), value: 1n, nonce: 7n })
    const first = await sign(db, core, a, t1)
    expect(first.slot).toBe(0)
    expect(await left(db, a.tree, 7)).toBe(1)
    // the replacement: the last key
    const second = await sign(db, core, a, safeTx({ to: randAddress(), value: 2n, nonce: 7n }))
    expect(second.slot).toBe(1)
    expect(await left(db, a.tree, 7)).toBe(0)
    // the choice refuses the cancel and a third transfer before any signing
    const c = choicesFrom(5, [7, 7], a.tree, await usesOf(db, CHAIN, safe, a.tree.root))
    expect(refusal(c, 7, 'cancel')).toBe('This browser has used both its one-time keys for nonce 7: it can sign no other transaction there.')
    expect(refusal(c, 7, 'replace')).toMatch(/nonce 7: it can sign no other transaction there/)
    expect(() => recheck(c, 7, 1, 'cancel')).toThrow(Refused)
    // and the core refuses it if asked anyway: the log keeps two uses at nonce 7
    await expect(sign(db, core, a, cancelTx(safe, 7n))).rejects.toThrow(/both keys for nonce 7/)
    expect((await usesOf(db, CHAIN, safe, a.tree.root)).map((u) => u.keyIndex)).toEqual([4, 5])
    // the first transaction again: the same key's same signature, no key used
    const again = await sign(db, core, a, t1)
    expect([again.slot, again.already, again.signature]).toEqual([0, true, first.signature])
    expect(await left(db, a.tree, 7)).toBe(0)
    expect(await left(db, a.tree, 8)).toBe(2)
  })

  it('a replacement after someone else’s proposal, then a cancel: both keys, then none', async () => {
    const { db } = await freshDb()
    const core = directCore()
    const safe = randAddress()
    const a = await browser(db, core, randAddress(), safe, 1)
    // another owner's proposal at nonce 6: this browser hasn't signed there
    let c = choicesFrom(5, [6], a.tree, [])
    expect(c.options.map((o) => [o.nonce, o.next, o.left])).toEqual([
      [6, false, 2],
      [7, true, 2],
    ])
    expect(refusal(c, 6, 'replace')).toBeNull()
    await sign(db, core, a, safeTx({ to: randAddress(), value: 9n, nonce: 6n }))
    c = choicesFrom(5, [6, 6], a.tree, await usesOf(db, CHAIN, safe, a.tree.root))
    expect(refusal(c, 6, 'cancel')).toBeNull()
    recheck(c, 6, 1, 'cancel')
    const cancel = await sign(db, core, a, cancelTx(safe, 6n))
    expect(cancel.slot).toBe(1)
    expect(await left(db, a.tree, 6)).toBe(0)
  })

  it('a second browser of the same signer has keys of its own; its signatures in the queue don’t make this browser’s log stale, a copy’s do', async () => {
    const core = directCore()
    const owner = randAddress()
    const safe = randAddress()
    const dbA = (await freshDb()).db
    const dbB = (await freshDb()).db
    const a = await browser(dbA, core, owner, safe, 1)
    const b = await browser(dbB, core, owner, safe, 2)
    const copyA = await copyDb(dbA)
    // A proposes and replaces at nonce 7: both its keys
    const t1 = await sign(dbA, core, a, safeTx({ to: randAddress(), value: 1n, nonce: 7n }))
    const t2 = await sign(dbA, core, a, safeTx({ to: randAddress(), value: 2n, nonce: 7n }))
    expect(await left(dbA, a.tree, 7)).toBe(0)
    // B, the same owner in slot 2, has both of its own
    expect(await left(dbB, b.tree, 7)).toBe(2)
    const cancel = await sign(dbB, core, b, cancelTx(safe, 7n))
    expect(cancel.slot).toBe(0)
    expect(await left(dbB, b.tree, 7)).toBe(1)
    expect(await left(dbA, a.tree, 7)).toBe(0)
    // the queue holds all three, each a confirmation of the same owner
    const queue = [
      qtx(safe, 7, t1.hash, [{ owner, signature: t1.signature }]),
      qtx(safe, 7, t2.hash, [{ owner, signature: t2.signature }]),
      qtx(safe, 7, cancel.hash, [{ owner, signature: cancel.signature }]),
    ]
    const src = { queues: async () => [{ source: 'relayer' as const, txs: queue }], executionInput: async () => undefined }
    // A's check finds its two and passes; B's finds its one and passes
    await expect(staleLogCheck(dbA, core, a.tree, src)).resolves.toEqual({ signatures: 2, executions: 0 })
    await expect(staleLogCheck(dbB, core, b.tree, src)).resolves.toEqual({ signatures: 1, executions: 0 })
    // a copy of A from before: its log still shows 2 keys at nonce 7, and the check refuses it
    expect(await left(copyA, a.tree, 7)).toBe(2)
    await expect(staleLogCheck(copyA, core, a.tree, src)).rejects.toBeInstanceOf(StaleLog)
    await expect(staleLogCheck(copyA, core, a.tree, src)).rejects.toThrow(/nonce 7/)
  })
})

describe('the nonces offered', () => {
  const tree = { start: 5, height: 4 }

  it('the open nonces in order, then the next free one; executed and earlier ones left out', () => {
    const c = choicesFrom(6, [9, 6, 6, 4], tree, [{ keyIndex: 2 }, { keyIndex: 3 }, { keyIndex: 8 }])
    expect(c.next).toBe(10)
    expect(c.options.map((o) => [o.nonce, o.next, o.pending, o.left])).toEqual([
      [6, false, 2, 0],
      [9, false, 1, 1],
      [10, true, 0, 2],
    ])
    expect(choicesFrom(6, [], tree, []).options.map((o) => [o.nonce, o.next])).toEqual([[6, true]])
    // no tree here: no keys anywhere
    expect(choicesFrom(6, [6], null, []).options.map((o) => o.left)).toEqual([null, null])
  })

  it('refuses a used nonce, a gap, a cancel with nothing pending, a nonce outside the tree, no keys, no room', () => {
    const c = choicesFrom(6, [6, 8, 12], tree, [{ keyIndex: 2 }, { keyIndex: 3 }])
    c.options.find((o) => o.nonce === 8)!.room = 'The relayer’s queue holds 2 proposals of yours at nonce 8, its most for one signer.'
    expect(refusal(c, 5, 'replace')).toBe('Nonce 5 is used already (the Safe is at nonce 6).')
    expect(refusal(c, 7, 'replace')).toMatch(/^Nothing is pending at nonce 7, and it isn’t the next free one \(13\)/)
    expect(refusal(c, 13, 'cancel')).toBe('Nothing is pending at nonce 13: there is nothing to cancel.')
    expect(refusal(c, 13, 'replace')).toMatch(/outside this browser’s key tree/)
    expect(refusal(c, 6, 'replace')).toMatch(/used both its one-time keys for nonce 6/)
    expect(refusal(c, 8, 'replace')).toMatch(/2 proposals of yours at nonce 8/)
    // a cancel doesn't count against the proposals
    expect(refusal(c, 8, 'cancel')).toBeNull()
    expect(refusal(c, 12, 'replace')).toBeNull()
    recheck(c, 12, 2, 'replace')
    expect(() => recheck(c, 12, 1, 'replace')).toThrow(/changed since the screen showed them: 2 left now/)
  })

  it('a 1-of-1 Safe’s transaction signed again to pay the relayer (#75): at an open nonce with a key left, no room needed', () => {
    const c = choicesFrom(6, [6, 8, 12], tree, [{ keyIndex: 2 }, { keyIndex: 3 }])
    c.options.find((o) => o.nonce === 8)!.room = 'The relayer’s queue holds 2 proposals of yours at nonce 8, its most for one owner.'
    // handed to the relayer at once: its queue's room doesn't matter
    expect(refusal(c, 8, 'resign')).toBeNull()
    expect(refusal(c, 12, 'resign')).toBeNull()
    expect(refusal(c, 13, 'resign')).toBe('Nothing is pending at nonce 13: there is nothing to sign again.')
    expect(refusal(c, 6, 'resign')).toMatch(/used both its one-time keys for nonce 6/)
    expect(refusal(c, 5, 'resign')).toBe('Nonce 5 is used already (the Safe is at nonce 6).')
    expect(() => recheck(c, 12, 1, 'resign')).toThrow(/changed since the screen showed them: 2 left now/)
  })
})

describe('room in the relayer’s queue for another proposal', () => {
  const safe = randAddress()
  const me = randAddress()
  const other = randAddress()
  const LIMITS = { perNonce: 5, perOwnerPerNonce: 2, cancelsApart: true, cancelsPerOwnerPerNonce: 1 }
  const at = (proposer: Address, i: number, more: Partial<ServiceTx> = {}) =>
    qtx(safe, 4, toHex(new Uint8Array(32).fill(i)), [], { proposer, to: randAddress(), value: '1', data: null, operation: 0, ...more } as Partial<ServiceTx>)
  function queues(there: ServiceTx[]): Queues {
    return {
      chainId: CHAIN,
      relayerUrl: 'https://relayer.example',
      relayer: { read: { atNonce: async () => there } as any, write: null as any },
      limits: LIMITS,
      service: null,
    }
  }

  it('the signer’s two proposals fill its share, whichever browser made them; a cancel of theirs doesn’t count', async () => {
    expect(await roomFor(queues([at(me, 1)]), safe, 4, me)).toBeNull()
    expect(await roomFor(queues([at(me, 1), at(me, 2)]), safe, 4, me)).toMatch(/2 proposals of yours at nonce 4/)
    expect(await roomFor(queues([at(me, 1), at(me, 2)]), safe, 4, other)).toBeNull()
    expect(await roomFor(queues([at(me, 1), at(me, 2, { to: safe, value: '0' })]), safe, 4, me)).toBeNull()
  })

  it('a relayer that keeps no queue: no room', async () => {
    expect(await roomFor({ ...queues([]), relayer: null }, safe, 4, me)).toMatch(/keeps no queue/)
  })
})
