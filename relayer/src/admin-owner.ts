// AdminOwner as the relayer needs it (core/src/admin.rs, admin_owner.rs): a member's owner is an
// ERC-1167 proxy to AdminOwner's code, created through the deterministic deployment proxy from its
// first admin key, so its address follows from that key alone; and the calls of a first setup.

import { type Address, type Hex, concat, getAddress, getContractAddress, pad, parseAbi, size, slice, toHex } from 'viem'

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
export const MULTICALL3_ABI = parseAbi(['struct Call3 { address target; bool allowFailure; bytes callData; }', 'function aggregate3(Call3[] calls) payable returns ((bool success, bytes returnData)[] returnData)'])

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

/** The tree an enroll call enrols: its height and first nonce (words 3 and 4). */
export const enrollTree = (data: Hex) => ({ height: Number(BigInt(slice(data, 100, 132))), start: BigInt(slice(data, 132, 164)) })

/** The slot a setSlot call sets (its first argument). */
export const setSlotSlot = (data: Hex): number => Number(BigInt(slice(data, 4, 36)))

// AdminOwner's storage (AdminOwner.sol): word 0 holds the counter in its low three bytes; a slot s
// holds its setting in the low three bytes of word 2s; the tree of (safe, s) is the word at
// 2^255 + 2^8 · safe + s: root (24 bytes) | setting (3) | first nonce (4) | height (1).
export const COUNTER_WORD: Hex = toHex(0, { size: 32 })
export const slotWord = (slot: number): Hex => toHex(2 * slot, { size: 32 })
export const treeWord = (safe: Address, slot: number): Hex => toHex((1n << 255n) + (BigInt(safe) << 8n) + BigInt(slot), { size: 32 })
export const low24 = (w: bigint): number => Number(w & 0xffffffn)

/** A tree's word read: the setting it was enrolled under, its first nonce and height; the nonces
 * it covers are start to start + 2^(height - 1) - 1. */
export function readTree(w: bigint) {
  const height = Number(w & 0xffn)
  const start = (w >> 8n) & 0xffffffffn
  return { setting: low24(w >> 40n), start, height, end: height ? start + (1n << BigInt(height - 1)) : start }
}
