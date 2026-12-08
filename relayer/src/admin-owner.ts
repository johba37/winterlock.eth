// AdminOwner as the relayer needs it (core/src/admin.rs, admin_owner.rs): a member's owner is an
// ERC-1167 proxy to AdminOwner's code, created through the deterministic deployment proxy from its
// first admin key, so its address follows from that key alone; and the calls of a first setup.

import { type Address, type Hex, concat, getAddress, getContractAddress, pad, size, slice } from 'viem'

/** Arachnid's deterministic deployment proxy: calldata is salt ‖ creation code. */
export const DEPLOYER: Address = '0x4e59b44847b379578588920cA78FbF26c0B4956C'
/** keccak256("Winterlock.owner.v1") */
export const OWNER_SALT: Hex = '0xe318ddfecec1af0d9ef6fde54b90fa01fcef2b7aa008155d58545e9d5c82e1aa'
/** AdminOwner's code (core/src/admin.rs, OWNER_CODE). NOT FINAL: it moves with the contract's bytes;
 * test/admin-owner.test.ts checks it against the core. */
export const OWNER_CODE: Address = '0xa07154557F38ccbd43aB113aEb7A84E355328B11'

/** The owner's operations and its enrolment (core/src/admin_owner.rs). */
export const SELECTOR = { setSlot: '0xc9e164a0', update: '0xa272d2cb', enroll: '0x811adf4f' } as const

/** Multicall3, at its address on every chain that has it: a first setup is one transaction. */
export const MULTICALL3: Address = '0xcA11bde05977b3631167028862bE2a173976CA11'

export interface KeyRef {
  verifier: Address
  key: Hex
}

/** ERC-1167's runtime for `code`. */
export const proxyRuntime = (code: Address): Hex => concat(['0x363d3d373d3d3d363d73', code, '0x5af43d82803e903d91602b57fd5bf3'])

/** A member's owner's creation code: the first admin key into storage words 0 and 1, then the proxy. */
export function ownerInitCode(first: KeyRef): Hex {
  return concat([
    '0x7f',
    pad(first.verifier, { dir: 'right', size: 32 }),
    '0x6000557f',
    pad(first.key, { size: 32 }),
    '0x600155602d8060536000396000f3',
    proxyRuntime(OWNER_CODE),
  ])
}

/** The owner whose first admin key is `first`, on every chain. */
export function ownerAddress(first: KeyRef): Address {
  return getContractAddress({ opcode: 'CREATE2', from: DEPLOYER, salt: OWNER_SALT, bytecode: ownerInitCode(first) })
}

/** The deployment proxy's calldata that creates that owner. */
export const createOwnerData = (first: KeyRef): Hex => concat([OWNER_SALT, ownerInitCode(first)])

/** Whether `code` is a member's owner: the proxy to AdminOwner's code. */
export const isAdminOwnerCode = (code: Hex | undefined): boolean => !!code && code.toLowerCase() === proxyRuntime(OWNER_CODE).toLowerCase()

/** The Safe an enroll call names (its first argument), or null if `data` isn't one. */
export function enrollSafe(data: Hex): Address | null {
  if (size(data) < 4 + 6 * 32 || slice(data, 0, 4) !== SELECTOR.enroll) return null
  const word = slice(data, 4, 36)
  if (BigInt(slice(word, 0, 12)) !== 0n) return null
  return getAddress(slice(word, 12, 32))
}

/** The slot an enroll call names. */
export const enrollSlot = (data: Hex): number => Number(BigInt(slice(data, 36, 68)))
