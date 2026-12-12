// A Safe's owners and threshold (#40): the calls that change them, read back; what the owners and
// threshold become, or why the Safe refuses (OwnerManager's checks); and what the member is told.

import { type Address, type Hex, bytesToHex, concat, getAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { adminOwnerProxy } from '../src/lib/chain'
import { SENTINEL, afterChange, decodeOwnerChange, ownerChangeData, prevOwnerOf } from '../src/lib/owner-calls'
import { explainOwnerChange } from '../src/lib/owners'
import { decode, safeTx } from '../src/lib/safe'

const a = (n: number) => getAddress(`0x${n.toString(16).padStart(40, '0')}`)
const SAFE = a(0x5afe)
const [A, B, C, D] = [a(0xa1), a(0xb2), a(0xc3), a(0xd4)]

describe('the calls that change owners', () => {
  it('works out the previous owner from getOwners’ order', () => {
    expect(prevOwnerOf([A, B, C], A)).toBe(SENTINEL)
    expect(prevOwnerOf([A, B, C], C)).toBe(B)
    expect(() => prevOwnerOf([A, B], D)).toThrow(/isn’t an owner/)
  })

  it('reads each call back as it was made', () => {
    const owners = [A, B, C]
    expect(decodeOwnerChange(ownerChangeData(owners, { kind: 'add', owner: D, threshold: 2 }))).toEqual({ kind: 'add', owner: D, threshold: 2 })
    expect(decodeOwnerChange(ownerChangeData(owners, { kind: 'remove', owner: B, threshold: 1 }))).toEqual({ kind: 'remove', prevOwner: A, owner: B, threshold: 1 })
    expect(decodeOwnerChange(ownerChangeData(owners, { kind: 'swap', oldOwner: A, newOwner: D }))).toEqual({ kind: 'swap', prevOwner: SENTINEL, oldOwner: A, newOwner: D })
    expect(decodeOwnerChange(ownerChangeData(owners, { kind: 'threshold', threshold: 3 }))).toEqual({ kind: 'threshold', threshold: 3 })
  })

  it('anything else, or bytes after the arguments, isn’t an owner change', () => {
    const add = ownerChangeData([A], { kind: 'add', owner: B, threshold: 2 })
    expect(decodeOwnerChange(concat([add, '0x00']))).toBeNull()
    expect(decodeOwnerChange('0xa9059cbb')).toBeNull()
    // setGuard is the Safe's too, but not an owner change: decode keeps it as a Safe setting
    expect(decodeOwnerChange('0xe19a9dd9000000000000000000000000000000000000000000000000000000000000dead')).toBeNull()
  })

  it('a Safe transaction to itself that changes owners decodes as one; with ETH it doesn’t', () => {
    const data = ownerChangeData([A], { kind: 'add', owner: B, threshold: 2 })
    const d = decode(safeTx({ to: SAFE, value: 0n, data, nonce: 0n }), SAFE)
    expect(d.decoded).toEqual({ kind: 'owners', change: { kind: 'add', owner: B, threshold: 2 } })
    // exact words: the warning before signing an owner change
    expect(d.warnings).toContain('This changes who controls the Safe')
    expect(decode(safeTx({ to: SAFE, value: 1n, data, nonce: 0n }), SAFE).decoded.kind).toBe('self')
    // the same call to another address is that address's business
    expect(decode(safeTx({ to: C, value: 0n, data, nonce: 0n }), SAFE).decoded.kind).toBe('raw')
  })
})

describe('the owners and threshold after a change (OwnerManager’s checks)', () => {
  const owners = [A, B]
  it('adds at the head of the list, as Safe does', () => {
    expect(afterChange(SAFE, owners, 1, { kind: 'add', owner: C, threshold: 2 })).toEqual({ owners: [C, A, B], threshold: 2 })
  })
  it('refuses what the Safe refuses', () => {
    expect(afterChange(SAFE, owners, 1, { kind: 'add', owner: B, threshold: 1 })).toMatchObject({ fails: expect.stringMatching(/GS204/) })
    expect(afterChange(SAFE, owners, 1, { kind: 'add', owner: SAFE, threshold: 1 })).toMatchObject({ fails: expect.stringMatching(/GS203/) })
    expect(afterChange(SAFE, owners, 1, { kind: 'add', owner: C, threshold: 4 })).toMatchObject({ fails: expect.stringMatching(/GS201/) })
    expect(afterChange(SAFE, owners, 1, { kind: 'threshold', threshold: 0 })).toMatchObject({ fails: expect.stringMatching(/GS202/) })
    expect(afterChange(SAFE, owners, 1, { kind: 'remove', prevOwner: SENTINEL, owner: B, threshold: 1 })).toMatchObject({ fails: expect.stringMatching(/GS205/) })
    expect(afterChange(SAFE, owners, 2, { kind: 'remove', prevOwner: A, owner: B, threshold: 2 })).toMatchObject({ fails: expect.stringMatching(/GS201/) })
  })
  it('removes, swaps in place, and changes the threshold', () => {
    expect(afterChange(SAFE, owners, 2, { kind: 'remove', prevOwner: A, owner: B, threshold: 1 })).toEqual({ owners: [A], threshold: 1 })
    expect(afterChange(SAFE, owners, 2, { kind: 'swap', prevOwner: SENTINEL, oldOwner: A, newOwner: C })).toEqual({ owners: [C, B], threshold: 2 })
    expect(afterChange(SAFE, owners, 2, { kind: 'threshold', threshold: 1 })).toEqual({ owners, threshold: 1 })
  })
})

describe('what the member is told', () => {
  const ownerCode = new Uint8Array(20).fill(0x11)
  const proxy = adminOwnerProxy(bytesToHex(ownerCode))
  const codes: Record<string, Hex> = { [A.toLowerCase()]: proxy, [B.toLowerCase()]: proxy, [D.toLowerCase()]: '0x6080' }
  const ctx = { chain: { name: 'Sepolia' }, client: { getCode: async ({ address }: { address: Address }) => codes[address.toLowerCase()] } } as never
  const core = { call: async () => ({ code: ownerCode }) } as never
  const explain = (owners: Address[], threshold: number, change: Parameters<typeof explainOwnerChange>[4], me = A) => explainOwnerChange(ctx, core, SAFE, { owners, threshold }, change, me)

  it('a new owner without code: may be a Winterlock owner not created here yet; compare it', async () => {
    const v = await explain([A], 1, { kind: 'add', owner: C, threshold: 2 })
    expect(v.after).toEqual({ owners: [C, A], threshold: 2 })
    expect(v.kinds.get(A.toLowerCase())).toBe('you')
    expect(v.kinds.get(C.toLowerCase())).toBe('no-code')
    // exact words: the warning before adding an address with no code
    expect(v.warnings.join(' ')).toMatch(/has no code on Sepolia.*first and last 8 characters/)
    // exact words: the warning before raising the threshold to every owner
    expect(v.warnings.join(' ')).toMatch(/Every owner must sign from now on \(2 of 2\)/)
  })

  it('a Winterlock owner added: no warning about it; another contract: one', async () => {
    expect((await explain([A], 1, { kind: 'add', owner: B, threshold: 1 })).warnings).toEqual(['Any one owner alone can move everything the Safe holds from now on.'])
    // exact words: the warning before adding a contract that isn't a Winterlock owner
    expect((await explain([A], 1, { kind: 'add', owner: D, threshold: 1 })).warnings.join(' ')).toMatch(/a contract, but not a Winterlock owner/)
  })

  it('removing one’s own owner, and leaving no Winterlock owner', async () => {
    const v = await explain([A, D], 1, { kind: 'remove', prevOwner: SENTINEL, owner: A, threshold: 1 })
    // exact words: the warning before removing your own owner
    expect(v.warnings.join(' ')).toMatch(/Your own owner leaves this Safe/)
    // exact words: the warning before removing the last Winterlock owner
    expect(v.warnings.join(' ')).toMatch(/No Winterlock owner is left/)
  })

  it('a change the Safe would refuse says so, with nothing after it', async () => {
    const v = await explain([A, B], 2, { kind: 'threshold', threshold: 3 })
    expect(v.fails).toMatch(/GS201/)
    expect(v.after).toBeUndefined()
  })
})
