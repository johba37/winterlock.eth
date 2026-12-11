// Recognising AdminOwner (contracts/src/safe/AdminOwner.sol, whose header is the reference; the
// browser extension's owner since release 0.1.0): a port of owner_init_code and owner_address in
// core/src/admin.rs. A member's owner is a 45-byte ERC-1167 proxy to AdminOwner's code, at the
// address the deterministic deployment proxy gives its creation code (CREATE2, salt
// keccak256("Winterlock.owner.v1")). That creation code stores the first admin key, so the address
// follows from that key; AdminOwner's own address is a CREATE2 deployment of pinned creation code,
// so the proxy's target pins the code.
//
// The code doesn't settle what signs. The admin key only manages keys: it fills and empties the
// three device slots, and can replace itself. A slot's key signs a Safe's messages and enrols trees
// of one-time keys, which AdminOwner checks with WotsVerifierD6 at its pinned address. So the check
// reads the admin key and the slots from storage (AdminOwner has no view functions) and judges each
// key's verifier: the owner is hash-based when the admin key and every filled slot name a verifier
// the check knows (KEY_VERIFIERS). The check knows only AdminOwner among Winterlock's owners; the
// earlier ones (WinterlockOwner, the combined owner) were on test networks only and left the
// repository in December 2026 (tag pre-cleanup-2026-12).

import { type Address, type Hex, getAddress, getContractAddress, keccak256, pad, toHex } from 'viem'
import type { KeyType, OwnerFacts } from './types'

/** AdminOwner's code (core/src/admin.rs OWNER_CODE), the same on every chain. */
export const ADMIN_OWNER_CODE: Address = '0xE84aFA7209adE375D34b3BC64c03158Cf3e71eA8'
/** The WOTS verifier AdminOwner's code pins for one-time keys (contracts/src/safe/AdminOwner.sol;
 * contracts/script/DeployAdminOwner.s.sol deploys it). */
export const ADMIN_WOTS_VERIFIER = { name: 'WotsVerifierD6', address: '0xE26788f72565bFf28a5Cc7a34a82585203E8e6d2' as Address }
/** The deterministic deployment proxy, which deploys every member's owner. */
export const ADMIN_DEPLOYER: Address = '0x4e59b44847b379578588920cA78FbF26c0B4956C'
/** keccak256("Winterlock.owner.v1") */
export const ADMIN_OWNER_SALT: Hex = '0xe318ddfecec1af0d9ef6fde54b90fa01fcef2b7aa008155d58545e9d5c82e1aa'
/** Slots 1 to 3 hold device keys. */
export const ADMIN_SLOTS = [1, 2, 3] as const

export interface KeyVerifier {
  name: string
  scheme: KeyType
}

/** The verifiers an AdminOwner's keys can name that this check knows, by address: CREATE2
 * deployments of pinned creation code (test/admin.test.ts derives their addresses). */
export const KEY_VERIFIERS: Readonly<Record<string, KeyVerifier>> = {
  // LeanSphincsFVerifier (core/src/admin.rs VERIFIER_F), the extension's key verifier
  '0x065259c4799a415065184b1e4d622517859a2adf': { name: 'LeanSphincsFVerifier', scheme: 'leanSphincs-f' },
  // StatelessVerifierAdapter over upstream's LeanSphincsFAsm: the same leanSphincs-f keys, the key
  // verifier the earlier app named
  '0xdba932c1d13f052770414c47d6d6c35a2348529f': { name: 'StatelessVerifierAdapter for LeanSphincsFAsm', scheme: 'leanSphincs-f' },
}

/** The known verifier at `verifier`, or null. */
export function keyVerifierOf(verifier: Address): KeyVerifier | null {
  return KEY_VERIFIERS[verifier.toLowerCase()] ?? null
}

const CLONE_HEAD = '363d3d373d3d3d363d73'
const CLONE_TAIL = '5af43d82803e903d91602b57fd5bf3'
const hex = (h: string) => h.slice(2).toLowerCase()

/** The 45 bytes of code every member's owner has: the ERC-1167 proxy to AdminOwner's code. */
export function adminOwnerRuntime(code: Address = ADMIN_OWNER_CODE): Hex {
  return `0x${CLONE_HEAD}${hex(code)}${CLONE_TAIL}`
}

/** The creation code of the owner whose first admin key is (verifier, key): it stores them in words
 * 0 and 1, then returns the proxy. */
export function adminOwnerInitCode(verifier: Address, key: Hex, code: Address = ADMIN_OWNER_CODE): Hex {
  // 7f [verifier][12 zero bytes] 6000 55   7f [key] 6001 55   602d 80 6053 6000 39 6000 f3   [the proxy]
  return `0x7f${hex(verifier)}${'00'.repeat(12)}6000557f${hex(key)}600155602d8060536000396000f3${hex(adminOwnerRuntime(code))}`
}

/** The owner's address for its first admin key, the same on every chain. */
export function adminOwnerAddress(verifier: Address, key: Hex): Address {
  return getContractAddress({ opcode: 'CREATE2', from: ADMIN_DEPLOYER, salt: ADMIN_OWNER_SALT, bytecodeHash: keccak256(adminOwnerInitCode(verifier, key)) })
}

/** Whether `code` is a member's owner: the proxy to AdminOwner's pinned code. */
export function isAdminOwner(code: Hex): boolean {
  return hex(code) === hex(adminOwnerRuntime())
}

/** The storage words the check reads: 0 and 1 (the admin key), and 2s and 2s + 1 for slot s. */
export const ADMIN_WORDS = [0, 1, ...ADMIN_SLOTS.flatMap((s) => [2 * s, 2 * s + 1])].map((w) => pad(toHex(w), { size: 32 }))

type AdminFacts = OwnerFacts & { kind: 'admin' }

/** The facts from the storage words in ADMIN_WORDS' order. */
export function adminFactsOf(words: readonly Hex[]): AdminFacts {
  const verifierOf = (w: Hex) => getAddress(`0x${hex(w).padStart(64, '0').slice(0, 40)}`)
  const low = (w: Hex) => Number(BigInt(w) & 0xffffffn)
  const key = (w: Hex) => pad(w, { size: 32 })
  const admin = verifierOf(words[0])
  const slots: AdminFacts['slots'] = []
  for (const [i, s] of ADMIN_SLOTS.entries()) {
    const head = words[2 + 2 * i]
    const setting = low(head)
    // an empty slot has setting 0; a filled one, the number of the operation that filled it
    if (setting === 0) continue
    const verifier = verifierOf(head)
    slots.push({ slot: s, verifier, verifierKind: keyVerifierOf(verifier), key: key(words[3 + 2 * i]), setting })
  }
  return {
    kind: 'admin',
    code: ADMIN_OWNER_CODE,
    wotsVerifier: ADMIN_WOTS_VERIFIER.name,
    admin: { verifier: admin, verifierKind: keyVerifierOf(admin), key: key(words[1]), operations: low(words[0]) },
    slots,
  }
}

/** The keys whose verifier the check doesn't know: 0 is the admin key, 1 to 3 the slots. */
export function adminUnknowns(f: AdminFacts): number[] {
  return [...(f.admin.verifierKind ? [] : [0]), ...f.slots.filter((s) => !s.verifierKind).map((s) => s.slot)]
}

/** Whether an AdminOwner signs with hash-based keys only, as far as the check can tell. */
export function adminHashBased(f: AdminFacts): boolean {
  return adminUnknowns(f).length === 0
}
