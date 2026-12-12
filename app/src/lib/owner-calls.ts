// The calls that change who controls a Safe (Safe's OwnerManager: the Safe calls itself), read and
// made, and what the owners and threshold become (#40). Pure: lib/owners.ts checks a change against
// the chain.

import { type Address, type Hex, decodeFunctionData, encodeFunctionData, getAddress, isAddressEqual, parseAbi, zeroAddress } from 'viem'

/** The first entry of Safe's linked list of owners: the "previous owner" of the first owner. */
export const SENTINEL: Address = '0x0000000000000000000000000000000000000001'

export const OWNER_ABI = parseAbi([
  'function addOwnerWithThreshold(address owner, uint256 _threshold)',
  'function removeOwner(address prevOwner, address owner, uint256 _threshold)',
  'function swapOwner(address prevOwner, address oldOwner, address newOwner)',
  'function changeThreshold(uint256 _threshold)',
])

/** A change of owners or threshold, as Safe's calls carry it. */
export type OwnerChange =
  | { kind: 'add'; owner: Address; threshold: number }
  | { kind: 'remove'; prevOwner: Address; owner: Address; threshold: number }
  | { kind: 'swap'; prevOwner: Address; oldOwner: Address; newOwner: Address }
  | { kind: 'threshold'; threshold: number }

/** The owner before `owner` in Safe's list (getOwners' order), or the sentinel for the first. */
export function prevOwnerOf(owners: Address[], owner: Address): Address {
  const i = owners.findIndex((o) => isAddressEqual(o, owner))
  if (i < 0) throw new Error(`${owner} isn’t a signer of this Safe.`)
  return i === 0 ? SENTINEL : owners[i - 1]
}

/** The call (from the Safe to itself) for a change; the previous owner is worked out from `owners`. */
export function ownerChangeData(
  owners: Address[],
  c: { kind: 'add'; owner: Address; threshold: number } | { kind: 'remove'; owner: Address; threshold: number } | { kind: 'swap'; oldOwner: Address; newOwner: Address } | { kind: 'threshold'; threshold: number },
): Hex {
  switch (c.kind) {
    case 'add':
      return encodeFunctionData({ abi: OWNER_ABI, functionName: 'addOwnerWithThreshold', args: [getAddress(c.owner), BigInt(c.threshold)] })
    case 'remove':
      return encodeFunctionData({ abi: OWNER_ABI, functionName: 'removeOwner', args: [prevOwnerOf(owners, c.owner), getAddress(c.owner), BigInt(c.threshold)] })
    case 'swap':
      return encodeFunctionData({ abi: OWNER_ABI, functionName: 'swapOwner', args: [prevOwnerOf(owners, c.oldOwner), getAddress(c.oldOwner), getAddress(c.newOwner)] })
    case 'threshold':
      return encodeFunctionData({ abi: OWNER_ABI, functionName: 'changeThreshold', args: [BigInt(c.threshold)] })
  }
}

/** A call's change of owners or threshold, if it is one (its exact encoding, nothing after it). */
export function decodeOwnerChange(data: Hex): OwnerChange | null {
  let d
  try {
    d = decodeFunctionData({ abi: OWNER_ABI, data })
  } catch {
    return null
  }
  // nothing after the arguments, and nothing in them Solidity's encoding wouldn't give
  if ((encodeFunctionData({ abi: OWNER_ABI, functionName: d.functionName, args: d.args } as never) as Hex).toLowerCase() !== data.toLowerCase()) return null
  const n = (v: bigint) => (v > 1_000_000n ? Number.MAX_SAFE_INTEGER : Number(v))
  switch (d.functionName) {
    case 'addOwnerWithThreshold':
      return { kind: 'add', owner: getAddress(d.args[0]), threshold: n(d.args[1]) }
    case 'removeOwner':
      return { kind: 'remove', prevOwner: getAddress(d.args[0]), owner: getAddress(d.args[1]), threshold: n(d.args[2]) }
    case 'swapOwner':
      return { kind: 'swap', prevOwner: getAddress(d.args[0]), oldOwner: getAddress(d.args[1]), newOwner: getAddress(d.args[2]) }
    case 'changeThreshold':
      return { kind: 'threshold', threshold: n(d.args[0]) }
  }
}

/** The owners (in getOwners' order) and threshold after the change, or why the Safe refuses it
 * (OwnerManager's checks, with its error codes). */
export function afterChange(safe: Address, owners: Address[], threshold: number, c: OwnerChange): { owners: Address[]; threshold: number } | { fails: string } {
  const has = (a: Address) => owners.some((o) => isAddressEqual(o, a))
  const usable = (a: Address) => !isAddressEqual(a, zeroAddress) && !isAddressEqual(a, SENTINEL) && !isAddressEqual(a, safe)
  const linked = (prev: Address, owner: Address) => has(owner) && isAddressEqual(prevOwnerOf(owners, owner), prev)
  const thresholdOk = (t: number, count: number) => (t > count ? `a threshold of ${t} is more than the ${count} signers (GS201)` : t < 1 ? 'a threshold of 0 (GS202)' : null)
  switch (c.kind) {
    case 'add': {
      if (!usable(c.owner)) return { fails: `${c.owner} can’t be a signer (GS203)` }
      if (has(c.owner)) return { fails: `${c.owner} is a signer already (GS204)` }
      const bad = thresholdOk(c.threshold, owners.length + 1)
      return bad ? { fails: bad } : { owners: [getAddress(c.owner), ...owners], threshold: c.threshold }
    }
    case 'remove': {
      if (!linked(c.prevOwner, c.owner)) return { fails: `${c.owner} isn’t a signer, or ${c.prevOwner} isn’t the one before it (GS205)` }
      const bad = thresholdOk(c.threshold, owners.length - 1)
      return bad ? { fails: bad } : { owners: owners.filter((o) => !isAddressEqual(o, c.owner)), threshold: c.threshold }
    }
    case 'swap': {
      if (!usable(c.newOwner)) return { fails: `${c.newOwner} can’t be a signer (GS203)` }
      if (has(c.newOwner)) return { fails: `${c.newOwner} is a signer already (GS204)` }
      if (!linked(c.prevOwner, c.oldOwner)) return { fails: `${c.oldOwner} isn’t a signer, or ${c.prevOwner} isn’t the one before it (GS205)` }
      return { owners: owners.map((o) => (isAddressEqual(o, c.oldOwner) ? getAddress(c.newOwner) : o)), threshold }
    }
    case 'threshold': {
      const bad = thresholdOk(c.threshold, owners.length)
      return bad ? { fails: bad } : { owners, threshold: c.threshold }
    }
  }
}
