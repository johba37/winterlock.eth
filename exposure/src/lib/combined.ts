// Recognising a combined owner (contracts/src/safe/CombinedOwner.sol; the app's owner since
// 2026-12-07): a port of first_main_key_of in core/src/combined.rs. A member's owner is a 97-byte
// ERC-1167 clone of the pinned implementation followed by its first main key's verifier (20 bytes)
// and key (32 bytes), at the address the pinned factory gives that verifier and key (CREATE2,
// salt = the key). The implementation and the factory are CREATE2 deployments of pinned creation
// code, so the address check pins the code.
//
// Unlike owner v3, the code doesn't settle what signs: an update signed by the main key replaces
// the main key (verifier and key) and can name a checker, a contract whose answer counts as the main
// key's signature (an EIP-8141 claim); the main key certifies up to three device keys, each with a
// verifier of its own. Their one-time keys are checked by the implementation's WOTS verifier, which
// the implementation pins. So the check reads mainKey() and devices(1..3) and judges each verifier.
// Two builds: the app's since 2026-12-07, whose one-time keys WotsVerifierD6 v3 checks, and the
// first, with the shared WOTS verifier, for the owners the published app makes (2826e6a).
// It knows the key verifiers the app's owners name, CREATE2 deployments of pinned creation code
// (test/combined.test.ts derives their addresses): LeanSphincsFVerifier since 2026-12-08, and before
// it the adapter of the leanSphincs-f verifier, which the published app's owners name.

import { type Address, type Hex, getAddress, getContractAddress, isAddressEqual, keccak256 } from 'viem'
import type { OwnerFacts } from './types'
import type { WinterlockKeyType } from './winterlock'

/** A build of the combined owner: its implementation, its factory, and the WOTS verifier the
 * implementation pins for one-time keys. */
export interface CombinedBuild {
  implementation: Address
  factory: Address
  wotsVerifier: { name: string; address: Address }
}

/** The pinned contracts (core/src/combined.rs), the same on every chain: the current build first,
 * on WotsVerifierD6 v3, then the first build (2026-12-06, the published app's owners). A build on
 * WotsVerifierD6's first version (implementation 0x60F7…89aC) served only test runs and isn't known. */
export const COMBINED_BUILDS: readonly CombinedBuild[] = [
  {
    implementation: '0xCD9685C872d2a9BBB66d45177504f0e7F4dA1106',
    factory: '0xAac3ef1FA8e9F5bCd2Ec9B781A40688dbE2eC9c9',
    wotsVerifier: { name: 'WotsVerifierD6', address: '0xE26788f72565bFf28a5Cc7a34a82585203E8e6d2' },
  },
  {
    implementation: '0x85c416d75C20258Eb33450417AA54c81E86C74cC',
    factory: '0x5625B9e35a443A6c4D9c39c42E8b7A3105128d53',
    wotsVerifier: { name: 'SharedWotsVerifier', address: '0x272138c7D3b508bd510bE5166fbE2461561e410D' },
  },
]
export const COMBINED_IMPLEMENTATION: Address = COMBINED_BUILDS[0].implementation
export const COMBINED_FACTORY: Address = COMBINED_BUILDS[0].factory

export interface CombinedVerifier {
  name: string
  scheme: WinterlockKeyType
}

/** The verifiers a combined owner's keys can name that this check knows, by address. */
export const COMBINED_VERIFIERS: Readonly<Record<string, CombinedVerifier>> = {
  // LeanSphincsFVerifier (core/src/combined.rs KEY_VERIFIER_F), the app's key verifier since 2026-12-08
  '0x065259c4799a415065184b1e4d622517859a2adf': { name: 'LeanSphincsFVerifier', scheme: 'leanSphincs-f' },
  // StatelessVerifierAdapter over LeanSphincsFAsm, the key verifier before (the published app's, 2826e6a)
  '0xdba932c1d13f052770414c47d6d6c35a2348529f': { name: 'StatelessVerifierAdapter for LeanSphincsFAsm', scheme: 'leanSphincs-f' },
}

/** The known verifier at `verifier`, or null. */
export function combinedVerifierOf(verifier: Address): CombinedVerifier | null {
  return COMBINED_VERIFIERS[verifier.toLowerCase()] ?? null
}

const OWNER_CODE_BYTES = 45 + 20 + 32
const ARGS_OFFSET = 0x2d
const CLONE_HEAD = '363d3d373d3d3d363d73'
const CLONE_TAIL = '5af43d82803e903d91602b57fd5bf3'
const INIT_HEAD = '3d81600a3d39f3'

const hex = (h: string) => h.slice(2).toLowerCase()

/** The 97 bytes of code a member's owner has: the ERC-1167 proxy, then the first main key's verifier and key. */
export function combinedRuntime(implementation: Address, verifier: Address, key: Hex): Hex {
  return `0x${CLONE_HEAD}${hex(implementation)}${CLONE_TAIL}${hex(verifier)}${hex(key)}`
}

/** CombinedOwnerFactory.predict(verifier, key) with a build's contracts (the current one unless given). */
export function combinedOwnerAddress(verifier: Address, key: Hex, build: CombinedBuild = COMBINED_BUILDS[0]): Address {
  const init: Hex = `0x61${OWNER_CODE_BYTES.toString(16).padStart(4, '0')}${INIT_HEAD}${hex(combinedRuntime(build.implementation, verifier, key))}`
  return getContractAddress({ opcode: 'CREATE2', from: build.factory, salt: key, bytecodeHash: keccak256(init) })
}

/** The first main key (verifier, key) and the build if `code` is a combined owner of a pinned
 * implementation at `address`, or null. An update since doesn't change the code: the main key now is
 * mainKey()'s. */
export function combinedOwnerOf(address: Address, code: Hex): { verifier: Address; key: Hex; build: CombinedBuild } | null {
  const c = hex(code)
  if (c.length !== OWNER_CODE_BYTES * 2) return null
  const verifier = getAddress(`0x${c.slice(ARGS_OFFSET * 2, ARGS_OFFSET * 2 + 40)}`)
  const key: Hex = `0x${c.slice(ARGS_OFFSET * 2 + 40)}`
  if (/^0x0{40}$/.test(verifier) || /^0x0{64}$/.test(key)) return null
  const build = COMBINED_BUILDS.find((b) => c === hex(combinedRuntime(b.implementation, verifier, key)))
  if (!build || !isAddressEqual(combinedOwnerAddress(verifier, key, build), address)) return null
  return { verifier, key, build }
}

/** CombinedOwner's views that the check reads (contracts/src/safe/ICombinedOwner.sol). */
export const COMBINED_ABI = [
  {
    type: 'function',
    name: 'mainKey',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { name: 'verifier', type: 'address' },
      { name: 'key', type: 'bytes32' },
      { name: 'checker', type: 'address' },
      { name: 'updates', type: 'uint64' },
      { name: 'generation', type: 'uint16' },
    ],
  },
  {
    type: 'function',
    name: 'devices',
    stateMutability: 'view',
    inputs: [{ name: 'device', type: 'uint8' }],
    outputs: [
      { name: 'verifier', type: 'address' },
      { name: 'key', type: 'bytes32' },
      { name: 'generation', type: 'uint16' },
      { name: 'active', type: 'bool' },
    ],
  },
] as const

/** Devices 1 to 3 hold device keys; device 0 is the main key. */
export const COMBINED_DEVICES = [1, 2, 3] as const

/** What keeps a combined owner from being judged hash-based: the keys in use whose verifier the
 * check doesn't know (0 is the main key, 1 to 3 devices), and whether it names a checker. With
 * neither, every signature it accepts is a hash-based key's. */
export function combinedUnknowns(f: OwnerFacts & { kind: 'combined' }): { verifiers: number[]; checker: boolean } {
  const verifiers = [...(f.main.verifierKind ? [] : [0]), ...f.devices.filter((d) => !d.verifierKind).map((d) => d.device)]
  return { verifiers, checker: !/^0x0{40}$/.test(f.main.checker) }
}

/** Whether a combined owner signs with hash-based keys only, as far as the check can tell. */
export function combinedHashBased(f: OwnerFacts & { kind: 'combined' }): boolean {
  const u = combinedUnknowns(f)
  return u.verifiers.length === 0 && !u.checker
}
