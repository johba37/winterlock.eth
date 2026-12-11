// Whether a transfer's recipient with code can handle what is sent, for the recipient checks in
// the New transfer screen (lib/recipients.ts). More and more accounts have code: Safes, ERC-4337
// accounts, accounts with an EIP-7702 delegation. So "the recipient is a contract" says little on
// its own; what matters is whether the code handles what is sent.
//
//   - ETH: whether the transfer goes through. The Send screen runs the Safe's call before the
//     review (chain.ts, safeCallFails). If it fails while the recipient has code and the Safe holds
//     the amount, the recipient refused the ETH: refused here, with a sentence that says so
//     (refuseEthNotTaken). The relayer wouldn't quote it either. A contract that takes the ETH may
//     still have no code to send it on (Safe's singleton takes ETH, and nobody can move it from
//     there): it is asked whether it is a wallet, as for tokens, and gets the same warning if not.
//   - tokens: an ERC-20 transfer to a contract can't be refused, and the tokens stay there unless
//     its code can send them on. Recognised as accounts that can (recogniseWallet):
//       - a Safe, of any version: getThreshold() and getOwners() answer, with at least one owner
//         and a threshold from 1 to the number of owners (Safe's OwnerManager has both in every
//         version). Safe's singleton itself has no owners, so it isn't recognised.
//       - an ERC-4337 account: entryPoint() answers with an address whose getNonce(account, 0)
//         answers (the EntryPoint's nonce method in ERC-4337). ERC-4337 asks an account only for
//         validateUserOp, which can't be called from outside: an account that doesn't answer
//         entryPoint() isn't recognised.
//       - an account with an EIP-7702 delegation (code 0xef0100 and the delegate's address): its
//         own key still signs ordinary transactions.
//       - the member's own Safes and owner contract, by the member's records, with nothing read.
//         A payment to an owner contract is refused before the review anyway (flows.ts,
//         refusePaymentToOwner).
//     A contract none of these fits gets the warning that the app couldn't recognise it as a
//     wallet.
//
// What this can't know:
//   - A recognised account can still be one that nobody controls: a Safe whose owners' keys are
//     lost, or whose owners are themselves contracts that can't sign; an ERC-4337 account whose
//     key is lost; an account with a delegation whose key nobody holds any more.
//   - The answers come from the recipient's own code: a contract can answer like a Safe or an
//     ERC-4337 account without being one.
//   - An unrecognised contract may handle tokens or ETH fine: a wallet of another kind, or a
//     contract made to take them and pass them on.
//
// These are warnings only. A recipient the app recognises is not thereby checked in any other way.

import { type Address, getAddress, isAddress, parseAbi, zeroAddress } from 'viem'
import type { Ctx } from './chain'
import { Refused } from './keylog'
import { SAFE_ABI } from './safe'

/** What a recipient with code was recognised as. */
export type WalletKind = 'safe' | 'erc4337' | 'eip7702' | 'own'

const ERC4337_ABI = parseAbi(['function entryPoint() view returns (address)', 'function getNonce(address sender, uint192 key) view returns (uint256)'])

/** An account with an EIP-7702 delegation: its code is 0xef0100 and the delegate's address. */
export const isDelegation = (code: string) => /^0xef0100[0-9a-f]{40}$/i.test(code)

/** Whether `code` is there at all. */
export const hasCode = (code: string | undefined): code is string => !!code && code !== '0x'

/** Whether the contract at `to` answers as a Safe: getThreshold() and getOwners(), with at least
 * one owner and a threshold from 1 to the number of owners. */
export async function answersAsSafe(ctx: Ctx, to: Address): Promise<boolean> {
  try {
    const [threshold, owners] = await Promise.all([
      ctx.client.readContract({ address: to, abi: SAFE_ABI, functionName: 'getThreshold' }),
      ctx.client.readContract({ address: to, abi: SAFE_ABI, functionName: 'getOwners' }),
    ])
    return Array.isArray(owners) && owners.length > 0 && typeof threshold === 'bigint' && threshold >= 1n && threshold <= BigInt(owners.length)
  } catch {
    return false
  }
}

/** Whether the contract at `to` answers as an ERC-4337 account: entryPoint() gives an address
 * whose getNonce(to, 0) answers. */
export async function answersAsErc4337(ctx: Ctx, to: Address): Promise<boolean> {
  try {
    const ep = await ctx.client.readContract({ address: to, abi: ERC4337_ABI, functionName: 'entryPoint' })
    if (typeof ep !== 'string' || !isAddress(ep) || getAddress(ep) === zeroAddress || getAddress(ep) === getAddress(to)) return false
    const n = await ctx.client.readContract({ address: getAddress(ep), abi: ERC4337_ABI, functionName: 'getNonce', args: [to, 0n] })
    return typeof n === 'bigint'
  } catch {
    return false
  }
}

/** What the code `code` at `to` is recognised as: an account that can send tokens on, or null. */
export async function recogniseWallet(ctx: Ctx, to: Address, code: string): Promise<Exclude<WalletKind, 'own'> | null> {
  if (isDelegation(code)) return 'eip7702'
  const [safe, erc4337] = await Promise.all([answersAsSafe(ctx, to), answersAsErc4337(ctx, to)])
  return safe ? 'safe' : erc4337 ? 'erc4337' : null
}

/**
 * Refuses an ETH transfer that the recipient's code doesn't take. `fails` is why the Safe's call
 * failed, as the Send screen already ran it (safeCallFails), not a second call; `recipient` is the
 * recipient check (lib/recipients.ts), for whether the recipient has code. The failure counts as
 * the recipient's only while the Safe holds the amount, else it may be the balance. Nothing is
 * refused when any of this can't be read: the review then says the call fails, as before.
 */
export async function refuseEthNotTaken(ctx: Ctx, safe: Address, amount: bigint, fails: string | null, recipient: Promise<{ code: boolean; contract: boolean }>): Promise<void> {
  if (!fails) return
  const r = await recipient.catch(() => null)
  if (!r?.code) return
  const held = await ctx.client.getBalance({ address: safe }).catch(() => null)
  if (held === null || held < amount) return
  throw new Refused(
    `${r.contract ? 'The recipient is a contract that' : 'The recipient’s delegated code'} doesn’t take this ETH: sent now, the transfer would fail (${fails}). Check the address you meant to send to.`,
  )
}
