// A device key's stateless signatures within its budget: record the digest, then sign, over
// IndexedDB (fake-indexeddb here) and the core's budget machine (device/src/stateless.rs).

import { toHex } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { type StatelessRecord, all, signaturesOf, writeStrict } from '../src/lib/db'
import { Refused, budgetLockName, encodeDigests, recordStatelessThen } from '../src/lib/keylog'
import { deviceWithTree, freshDb, hexBytes, rand } from './helpers'

const BUDGET = 20_000

async function setup() {
  const { db } = await freshDb()
  const { core, device, tree } = await deviceWithTree(db)
  const key = { seed: hexBytes(device.seed), keptLeaves: hexBytes(device.keptLeaves), publicKey: hexBytes(device.publicKey) }
  const at = (message: Uint8Array) => ({ chain: tree.chain, owner: hexBytes(device.owner), safe: hexBytes(tree.safe), slot: device.slot, setting: device.setting, message })
  const digestOf = (message: Uint8Array) => core.call<Uint8Array>('adminMessageDigest', at(message))
  const sign = (message: Uint8Array) => async (records: Uint8Array) => core.call<Uint8Array>('adminSignMessage', { ...key, ...at(message), records })
  const signMessage = async (message: Uint8Array) =>
    recordStatelessThen(db, core, device, await digestOf(message), { kind: 'message', chain: tree.chain, detail: 'test' }, sign(message))
  return { db, core, device, key, at, digestOf, sign, signMessage }
}

/** `n` records of other digests for the device's key, as an earlier session would have left them. */
function filler(publicKey: string, n: number): StatelessRecord[] {
  return Array.from({ length: n }, () => ({ kind: 'message' as const, signer: 'device' as const, chain: 1, detail: '', at: 0, key: publicKey.toLowerCase() as `0x${string}`, digest: toHex(rand(32)) }))
}

describe('a device key’s budget', () => {
  it('records the digest durably, then signs', async () => {
    const { db, device, digestOf, signMessage } = await setup()
    const m = rand(32)
    const spy = vi.spyOn(db, 'transaction')
    const data = await signMessage(m)
    const write = spy.mock.calls.find((c) => c[0] === 'stateless' && c[1] === 'readwrite')
    expect(write?.[2]).toEqual({ durability: 'strict' })
    spy.mockRestore()
    expect(data.length).toBeGreaterThan(0)
    const recs = await signaturesOf(db, device.publicKey)
    expect(recs.map((r) => [r.kind, r.signer, r.digest])).toEqual([['message', 'device', toHex(await digestOf(m))]])
  })

  it('the same digest right after: the same signature, nothing recorded again', async () => {
    const { db, device, signMessage } = await setup()
    const m = rand(32)
    const a = await signMessage(m)
    const b = await signMessage(m)
    expect(toHex(b)).toBe(toHex(a))
    expect(await signaturesOf(db, device.publicKey)).toHaveLength(1)
    // another message in between: the first again counts again
    await signMessage(rand(32))
    await signMessage(m)
    expect(await signaturesOf(db, device.publicKey)).toHaveLength(3)
  })

  it('the core signs nothing whose digest isn’t the last recorded', async () => {
    const { digestOf, sign } = await setup()
    const m = rand(32)
    await expect(sign(m)(new Uint8Array())).rejects.toThrow(/record it first/)
    const other = rand(32)
    await expect(sign(m)(other)).rejects.toThrow(/record it first/)
    // recorded, but not last: a repeat is only the digest just recorded
    const d = await digestOf(m)
    await expect(sign(m)(encodeDigests([{ digest: toHex(d) }, { digest: toHex(other) }] as StatelessRecord[]))).rejects.toThrow(/record it first/)
    expect((await sign(m)(encodeDigests([{ digest: toHex(other) }, { digest: toHex(d) }] as StatelessRecord[]))).length).toBeGreaterThan(0)
  })

  it('the enrolment counts against the same budget', async () => {
    const { db } = await freshDb()
    const { core, device, tree } = await deviceWithTree(db)
    const at = { chain: tree.chain, owner: hexBytes(device.owner), safe: hexBytes(tree.safe), slot: device.slot, setting: device.setting, root: hexBytes(tree.root), height: tree.height, start: tree.start }
    const key = { seed: hexBytes(device.seed), keptLeaves: hexBytes(device.keptLeaves), publicKey: hexBytes(device.publicKey) }
    const digest = await core.call<Uint8Array>('adminEnrollDigest', at)
    await expect(core.call('adminEnrollCall', { ...key, ...at, records: new Uint8Array() })).rejects.toThrow(/record it first/)
    const call = await recordStatelessThen(db, core, device, digest, { kind: 'tree-cert', chain: tree.chain, detail: 'test' }, (records) =>
      core.call<Uint8Array>('adminEnrollCall', { ...key, ...at, records }),
    )
    expect(call.length).toBeGreaterThan(0)
    expect((await signaturesOf(db, device.publicKey)).map((r) => [r.kind, r.digest])).toEqual([['tree-cert', toHex(digest)]])
  })

  it('a record whose digest isn’t 32 bytes is damage: nothing signs', async () => {
    const { db, device, signMessage } = await setup()
    await signMessage(rand(32))
    await writeStrict(db, 'stateless', [{ ...filler(device.publicKey, 1)[0], digest: toHex(rand(31)) }])
    // exact words: the refusal of a damaged signature record
    await expect(signMessage(rand(32))).rejects.toThrow(/damaged: a record’s digest isn’t 32 bytes/)
    expect(await signaturesOf(db, device.publicKey)).toHaveLength(2)
  })

  it('a record of the key without a digest is damage too: nothing signs', async () => {
    const { db, device, signMessage } = await setup()
    await signMessage(rand(32))
    const { digest: _, ...noDigest } = filler(device.publicKey, 1)[0]
    await writeStrict(db, 'stateless', [noDigest])
    // exact words: as above
    await expect(signMessage(rand(32))).rejects.toThrow(/damaged: a record’s digest isn’t 32 bytes/)
    expect(await signaturesOf(db, device.publicKey)).toHaveLength(2)
  })

  it('runs under the key’s own lock', async () => {
    const { db, core, device, digestOf, sign } = await setup()
    const names: string[] = []
    const locks = { request: (name: string, _o: unknown, f: () => unknown) => (names.push(name), f()) } as unknown as LockManager
    const m = rand(32)
    await recordStatelessThen(db, core, device, await digestOf(m), { kind: 'message', chain: 1, detail: 'test' }, sign(m), locks)
    expect(names).toEqual([budgetLockName(device)])
    expect(names[0]).toBe(`winterlock-budget-${device.publicKey.toLowerCase()}`)
  })

  it('only the key’s own records count', async () => {
    const { db, device, signMessage } = await setup()
    await writeStrict(db, 'stateless', [...filler(toHex(rand(32)), 3), { kind: 'message', signer: 'device', chain: 1, detail: 'before the budget', at: 0 }])
    await signMessage(rand(32))
    expect(await signaturesOf(db, device.publicKey)).toHaveLength(1)
    expect(await all(db, 'stateless')).toHaveLength(5)
  })

  it('at the budget: refused before anything is recorded, pointing to a new device key', async () => {
    const { db, device, signMessage, digestOf, sign } = await setup()
    await writeStrict(db, 'stateless', filler(device.publicKey, BUDGET - 1))
    const last = rand(32)
    await signMessage(last) // the 20,000th
    const m = rand(32)
    await expect(signMessage(m)).rejects.toThrow(Refused)
    // exact words: the refusal past the key's rated signatures
    await expect(signMessage(m)).rejects.toThrow(/20,000 signatures it is rated for.*take this browser’s key out of slot 2/)
    expect(await signaturesOf(db, device.publicKey)).toHaveLength(BUDGET)
    // the last one's repeat is still the same signature: it isn't a new one
    expect((await signMessage(last)).length).toBeGreaterThan(0)
    // a record past the budget (not written by these rules): nothing signs from it
    const recs = await signaturesOf(db, device.publicKey)
    const over = encodeDigests([...recs, { digest: toHex(await digestOf(m)) } as StatelessRecord])
    await expect(sign(m)(over)).rejects.toThrow(/damaged/)
  }, 120_000)
})
