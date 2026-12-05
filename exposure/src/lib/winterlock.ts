// Recognising a Winterlock owner: a port of member_key_of in core/src/owner.rs, for owner v3 and
// the earlier owners v2 and v1. Each is a 77-byte ERC-1167 clone of its version's pinned
// implementation with the member key (32 bytes) appended, at the address its version's pinned
// factory gives that key (CREATE2, salt = the key). The implementation and the factory are
// themselves CREATE2 deployments of pinned creation code, so the address check pins the code.
// Their signatures are hash-based only: one-time WOTS keys and a stateless leanSphincs key, with no
// admin, no upgrade and no other signature path (contracts/src/safe/WinterlockOwner.sol; for v2,
// the same file at 1add437, for v1 at 357c25f).
// - v3 (since 2026-12-05): one source for both stateless key types, leanSphincs and leanSphincs-f,
//   each with its own implementation and factory: the core's pinned contracts, tested against
//   core/tests/vectors/owner.json and, for leanSphincs-f, contracts/test/fixtures/owner-f-core.json.
// - v2 (2026-11-06 to 2026-12-04): leanSphincs only; its pins are kept in test/vectors/owner-v2.json.
// - v1: derived from the creation code the Python signer pinned for v1
//   (git show d2dda10:signer/winterlock_signer/contracts.json), salts
//   "Winterlock.safe-owner.implementation.v1" and "Winterlock.safe-owner.factory.v1", the same
//   parameters and stateless verifier; these are the addresses docs/decisions.md records for the
//   live Sepolia run of 2026-11-05. test/winterlock.test.ts re-derives them
//   (test/vectors/owner-v1.json).

import { type Address, type Hex, getContractAddress, isAddressEqual, keccak256 } from 'viem'

/** The stateless key type a Winterlock owner's member key is of. */
export type WinterlockKeyType = 'leanSphincs' | 'leanSphincs-f'

export interface WinterlockVersion {
  version: 1 | 2 | 3
  keyType: WinterlockKeyType
  implementation: Address
  factory: Address
}

/** The pinned v3 contracts for leanSphincs keys (core/src/owner.rs), the same on every chain. */
export const WINTERLOCK_IMPLEMENTATION: Address = '0x2761Cc821AB7B69FCe4B19097976577E78D80514'
export const WINTERLOCK_FACTORY: Address = '0xb146298CaD008c528d000BC13cF363797058e623'

export const WINTERLOCK_VERSIONS: readonly WinterlockVersion[] = [
  { version: 3, keyType: 'leanSphincs', implementation: WINTERLOCK_IMPLEMENTATION, factory: WINTERLOCK_FACTORY },
  { version: 3, keyType: 'leanSphincs-f', implementation: '0xdD73D630Ec2c943d5A8B4bF4a3EDc939DE793F66', factory: '0x4685EDe7A4F5778c58223619fb0A5d52dc302e9a' },
  { version: 2, keyType: 'leanSphincs', implementation: '0x114caAB223BaccD9BcA92C28ABBCf1edC0C3bCdf', factory: '0x90835a46Fb205B7f038B0EE46e798ead45a6fA7F' },
  { version: 1, keyType: 'leanSphincs', implementation: '0xC4Aa38F766020e66136cd6cb1c547CeCAd175f2e', factory: '0x13D4cB5F9A9D076dB123CE8Eb5f404e2FA01fEa5' },
]

const OWNER_CODE_BYTES = 77
const KEY_OFFSET = 0x2d
const CLONE_HEAD = '363d3d373d3d3d363d73'
const CLONE_TAIL = '5af43d82803e903d91602b57fd5bf3'
const INIT_HEAD = '3d81600a3d39f3'

const hex = (h: string) => h.slice(2).toLowerCase()

/** A stateless public key as the contracts take it: 32 bytes, both halves nonzero. */
function validKey(key: Hex): boolean {
  const k = hex(key)
  return k.length === 64 && !/^0{32}/.test(k) && !/0{32}$/.test(k)
}

/** The 77 bytes of code a member's owner has: the ERC-1167 proxy, then the key. */
export function proxyRuntime(implementation: Address, key: Hex): Hex {
  return `0x${CLONE_HEAD}${hex(implementation)}${CLONE_TAIL}${hex(key)}`
}

/** Solady LibClone.initCode(implementation, abi.encodePacked(key)). */
export function proxyInitCode(implementation: Address, key: Hex): Hex {
  if (!validKey(key)) throw new Error('a stateless key is 32 bytes with both halves nonzero')
  return `0x61${(KEY_OFFSET + 32).toString(16).padStart(4, '0')}${INIT_HEAD}${hex(proxyRuntime(implementation, key))}`
}

/** WinterlockOwnerFactory.predict(key) with a version's pinned contracts (v3 for leanSphincs unless told). */
export function ownerAddress(key: Hex, v: WinterlockVersion = WINTERLOCK_VERSIONS[0]): Address {
  return getContractAddress({
    opcode: 'CREATE2',
    from: v.factory,
    salt: key,
    bytecodeHash: keccak256(proxyInitCode(v.implementation, key)),
  })
}

/** The Winterlock owner in `code` at `address`, of any version: its version, key type and member
 * key, or null if the code isn't exactly a pinned version's owner for that address. */
export function winterlockOwnerOf(address: Address, code: Hex): { version: 1 | 2 | 3; keyType: WinterlockKeyType; memberKey: Hex } | null {
  const c = hex(code)
  if (c.length !== OWNER_CODE_BYTES * 2) return null
  const key: Hex = `0x${c.slice(KEY_OFFSET * 2)}`
  if (!validKey(key)) return null
  for (const v of WINTERLOCK_VERSIONS) {
    if (c === hex(proxyRuntime(v.implementation, key)) && isAddressEqual(ownerAddress(key, v), address)) return { version: v.version, keyType: v.keyType, memberKey: key }
  }
  return null
}

/** member_key_of (core/src/owner.rs): the member key if `code` is a v3 owner for leanSphincs keys at `address`. */
export function memberKeyOf(address: Address, code: Hex): Hex | null {
  const o = winterlockOwnerOf(address, code)
  return o?.version === 3 && o.keyType === 'leanSphincs' ? o.memberKey : null
}
