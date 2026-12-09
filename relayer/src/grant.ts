// A first balance for a member's Safe on a test network (a chain's `grant`, config.ts), so that
// someone trying Winterlock needs no faucet: USDC from the relayer's sending account, given with
// the Safe's first setup (setup.ts). The sending account signs USDC's transferWithAuthorization
// (EIP-3009) to the Safe, and the setup's Multicall3 transaction makes that call, allowed to fail:
// a setup never fails for its first balance. Anyone who saw the authorization could make the call
// too, and it would still pay that Safe.
//
// Once: the authorization's nonce follows from the Safe (grantNonce), so USDC itself takes at most
// one for a Safe from this sending account; the relayer gives one for an owner too (its database),
// at most `perDay` a day on a chain, and only while the sending account holds them all. The sending
// account must be a plain account: one with code would have USDC check its signature as a contract's.

import { type Address, type Hex, type Log, type PublicClient, concat, decodeEventLog, encodeFunctionData, getAddress, isAddressEqual, keccak256, parseAbi, parseSignature, stringToHex } from 'viem'
import type { Chain, Relayer } from './relayer.ts'

const DAY_MS = 24 * 3600 * 1000

export const USDC_3009_ABI = parseAbi([
  'function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)',
  'function authorizationState(address authorizer, bytes32 nonce) view returns (bool)',
  'function balanceOf(address) view returns (uint256)',
  'function name() view returns (string)',
  'function version() view returns (string)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
])

const TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
} as const

/** The authorization's nonce for a Safe's first balance: one per Safe. */
export const grantNonce = (safe: Address): Hex => keccak256(concat([stringToHex('Winterlock first balance'), getAddress(safe)]))

export interface Grant {
  /** in USDC's millionths */
  usdc: bigint
  /** USDC's transferWithAuthorization, signed by the sending account */
  call: Hex
}

/**
 * The first balance a setup for `owner` and `safe` gives, or null: none on this chain, the owner or
 * the Safe has had one (or has one on its way), the day's are given, USDC has taken the Safe's
 * authorization already, or the sending account holds too little USDC for it and those on their way.
 * `client` reads at the setup's block.
 */
export async function grantFor(r: Relayer, chain: Chain, client: PublicClient, owner: Address, safe: Address, now = Date.now()): Promise<Grant | null> {
  const { config: c } = chain
  if (!c.grant) return null
  if (r.store.grantedTo(c.id, owner, safe)) return null
  if (r.store.grantsSince(c.id, now - DAY_MS) >= c.grant.perDay) return null
  const from = r.sender.address
  const nonce = grantNonce(safe)
  const read = <T>(functionName: 'authorizationState' | 'balanceOf' | 'name' | 'version', args?: readonly unknown[]) =>
    client.readContract({ address: c.usdc, abi: USDC_3009_ABI, functionName, args } as never) as Promise<T>
  const [used, balance, name, version, code] = await Promise.all([
    read<boolean>('authorizationState', [from, nonce]),
    read<bigint>('balanceOf', [from]),
    read<string>('name'),
    read<string>('version'),
    client.getCode({ address: from }),
  ])
  if (used || balance < c.grant.usdc + r.store.grantsInFlight(c.id)) return null
  // a sending account with code (an EIP-7702 delegation): USDC would check the signature as that
  // code's (ERC-1271), not as the key's
  if (code && code !== '0x') return null
  // valid as long as the relayer may send the setup, and an hour more
  const validBefore = BigInt(Math.floor(now / 1000) + r.config.maxWaitSeconds + 3600)
  const message = { from, to: getAddress(safe), value: c.grant.usdc, validAfter: 0n, validBefore, nonce }
  const sig = parseSignature(await r.sender.signTypedData({ domain: { name, version, chainId: c.id, verifyingContract: c.usdc }, types: TYPES, primaryType: 'TransferWithAuthorization', message }))
  const v = sig.v !== undefined ? Number(sig.v) : sig.yParity + 27
  const call = encodeFunctionData({ abi: USDC_3009_ABI, functionName: 'transferWithAuthorization', args: [from, message.to, message.value, 0n, validBefore, nonce, v, sig.r, sig.s] })
  return { usdc: c.grant.usdc, call }
}

/** Whether an included setup's logs show its first balance: USDC's Transfer of `usdc` from the
 * sending account to the Safe. */
export function grantGiven(logs: Log[], token: Address, from: Address, safe: Address, usdc: bigint): boolean {
  for (const log of logs) {
    if (!isAddressEqual(log.address, token)) continue
    try {
      const e = decodeEventLog({ abi: USDC_3009_ABI, data: log.data, topics: log.topics })
      if (e.eventName === 'Transfer' && isAddressEqual(e.args.from, from) && isAddressEqual(e.args.to, safe) && e.args.value === usdc) return true
    } catch {
      // another of USDC's events
    }
  }
  return false
}
