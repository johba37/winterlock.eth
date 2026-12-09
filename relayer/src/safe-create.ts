// A Safe that isn't deployed yet, created in a setup (setup.ts): a Safe v1.4.1 (SafeL2) through
// Safe's proxy factory, whose address follows from its parameters (CREATE2), so it can hold funds
// before it exists. The relayer takes only Safe's own release contracts, and builds the Safe's
// `setup` call itself from the owners, the threshold and the fallback handler: no setup call to
// another contract (`to`, `data`), no modules, no payment from the Safe at its creation.

import { type Address, type Hex, type PublicClient, concat, encodeFunctionData, encodePacked, getAddress, getContractAddress, isAddressEqual, keccak256, pad, parseAbi, zeroAddress } from 'viem'
import { Refused } from './errors.ts'
import * as p from './parse.ts'

/** Safe v1.4.1's release, at the same addresses on every chain that has it. */
export const SAFE_141 = {
  singletonL2: getAddress('0x29fcB43b46531BcA003ddC8FCB67FFE91900C762'),
  factory: getAddress('0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67'),
  fallbackHandler: getAddress('0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99'),
} as const

/** The most owners the relayer creates a Safe with. */
export const MAX_OWNERS = 10

const FACTORY_ABI = parseAbi([
  'function createProxyWithNonce(address _singleton, bytes initializer, uint256 saltNonce) returns (address proxy)',
  'function proxyCreationCode() pure returns (bytes)',
])
const SETUP_ABI = parseAbi(['function setup(address[] _owners, uint256 _threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)'])

export interface SafeCreation {
  owners: Address[]
  threshold: number
  saltNonce: bigint
}

/** The parameters of a Safe to create, as a setup asks for it: Safe's release only. */
export function parseCreation(x: unknown): SafeCreation {
  const b = p.obj(x, 'safeCreation')
  const singleton = p.address(b.singleton, 'safeCreation.singleton')
  if (!isAddressEqual(singleton, SAFE_141.singletonL2)) throw new Refused(`the relayer creates Safes of Safe’s SafeL2 v1.4.1 only (${SAFE_141.singletonL2})`)
  const handler = p.address(b.fallbackHandler, 'safeCreation.fallbackHandler')
  if (!isAddressEqual(handler, SAFE_141.fallbackHandler)) throw new Refused(`the relayer creates Safes with Safe’s v1.4.1 fallback handler only (${SAFE_141.fallbackHandler})`)
  if (!Array.isArray(b.owners) || b.owners.length === 0 || b.owners.length > MAX_OWNERS) throw new Refused(`safeCreation.owners must list 1 to ${MAX_OWNERS} owners`)
  const owners = b.owners.map((o, i) => p.address(o, `safeCreation.owners[${i}]`))
  if (new Set(owners.map((o) => o.toLowerCase())).size !== owners.length) throw new Refused('safeCreation.owners lists an owner twice')
  const threshold = Number(p.uint(b.threshold, 'safeCreation.threshold'))
  if (!(threshold >= 1 && threshold <= owners.length)) throw new Refused(`safeCreation.threshold must be 1 to ${owners.length}`)
  return { owners, threshold, saltNonce: p.uint(b.saltNonce, 'safeCreation.saltNonce') }
}

/** The Safe's `setup` call: the owners, the threshold and the fallback handler, nothing else. */
export function initializer(c: SafeCreation): Hex {
  return encodeFunctionData({ abi: SETUP_ABI, functionName: 'setup', args: [c.owners, BigInt(c.threshold), zeroAddress, '0x', SAFE_141.fallbackHandler, zeroAddress, 0n, zeroAddress] })
}

/** The factory's call that creates the Safe. */
export function createSafeData(c: SafeCreation): Hex {
  return encodeFunctionData({ abi: FACTORY_ABI, functionName: 'createProxyWithNonce', args: [SAFE_141.singletonL2, initializer(c), c.saltNonce] })
}

/** The Safe's address: SafeProxyFactory v1.4.1's CREATE2, with the salt keccak256(keccak256(initializer) ‖ saltNonce)
 * and the proxy's creation code followed by the singleton. */
export function safeAddress(c: SafeCreation, proxyCreationCode: Hex): Address {
  const salt = keccak256(encodePacked(['bytes32', 'uint256'], [keccak256(initializer(c)), c.saltNonce]))
  return getContractAddress({ opcode: 'CREATE2', from: SAFE_141.factory, salt, bytecode: concat([proxyCreationCode, pad(SAFE_141.singletonL2, { size: 32 })]) })
}

const creationCodes = new Map<number, Hex>()

/** The factory's proxy creation code on this chain (read once): null if the factory isn't there. */
export async function proxyCreationCode(client: PublicClient, chain: number): Promise<Hex | null> {
  const known = creationCodes.get(chain)
  if (known) return known
  const code = await client.getCode({ address: SAFE_141.factory })
  if (!code || code === '0x') return null
  const c = await client.readContract({ address: SAFE_141.factory, abi: FACTORY_ABI, functionName: 'proxyCreationCode' })
  creationCodes.set(chain, c)
  return c
}
