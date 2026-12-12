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
//     wallet, which takes a hold to send anyway.
//   - a token's contract: a contract none of the above fits is asked whether it answers as an
//     ERC-20 token (decimals() and balanceOf(the Safe)): the member may have put the token's address
//     where the recipient's goes. If the Safe holds some of it, or the app knows the token (the
//     relayer's USDC), the screens say so and suggest choosing the token under "What" (tokenAt);
//     ETH refused by it comes with a button that switches the form to the token (TokenRefused).
//     A token's symbol is its contract's own word, and anyone can send the Safe a token: only a
//     token the app knows by its address is named as "the {symbol} token"; any other is "a token
//     that calls itself {symbol}".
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
import { chainErrorReason } from './chain-errors'
import { Refused } from './keylog'
import { ERC20_ABI, SAFE_ABI } from './safe'

/** A token's contract as a recipient, as the screens name it: by its symbol only if the app knows
 * its address (a symbol is the contract's own word). */
const tokenName = (t: TokenAt) => (t.appKnows && t.symbol ? `the ${t.symbol} token` : t.symbol ? `a token that calls itself ${t.symbol}` : 'a token')

/** Whether the screens suggest sending the token instead: the app knows it, or the Safe holds some. */
export const suggestToken = (t: TokenAt) => t.appKnows || t.held > 0n

export const TEXTS = {
  /** a token's contract, in the review: not a wallet */
  tokenContract: (t: TokenAt) => `This address is the contract of ${tokenName(t)}, not a wallet.`,
  /** what to do instead, in the review of tokens sent to a token's contract (suggestToken): a token
   * the app knows, or one the Safe holds */
  chooseToken: (t: TokenAt) =>
    t.appKnows
      ? `To send ${t.symbol ?? 'that token'}, choose it under “What” (if it isn’t there, choose “An ERC-20 token” and give this address), and put the recipient’s address under “To”.`
      : 'To send that token, choose “An ERC-20 token” under “What” and give this address, and put the recipient’s address under “To”.',
  /** ETH refused by a token's contract, before the review */
  ethToToken: (t: TokenAt) => `That address is the contract of ${tokenName(t)}, not a wallet, and it doesn’t take ETH.`,
  /** after it, for a token to suggest: the button (sendInstead) that switches the form to it */
  tokenInstead: 'The button below puts that token under “What”. The amount stays as typed, now in that token: check it. Then put the recipient’s address under “To”.',
  /** the button: the token by its symbol only if the app knows its address */
  sendInstead: (t: TokenAt) => (t.appKnows && t.symbol ? `Send ${t.symbol} instead` : 'Send that token instead'),
  /** ETH refused by another contract, before the review */
  ethNotTaken: (contract: boolean) =>
    `${contract ? 'The recipient is a contract that' : 'The recipient’s delegated code'} doesn’t take this ETH: sent now, the transfer would fail.`,
  /** the test run failed for a reason that isn't the recipient's (chain-errors.ts) */
  ethRunFailed: {
    endpoint: 'A test run of this transfer didn’t finish: your RPC endpoint didn’t answer as asked. Try again, or set another endpoint in Settings → Networks.',
    funds: 'A test run of this transfer failed: the balance isn’t enough for it.',
  },
  checkAddress: 'Check the address you meant to send to.',
}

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

/** A recipient contract that answers as an ERC-20 token: its address, its symbol as it gives it (if
 * a plain one), its decimals, the Safe's balance in it, and whether the app knows its address. */
export interface TokenAt {
  address: Address
  symbol?: string
  decimals: number
  held: bigint
  /** the app knows the address (the relayer's USDC): only then is it named by its symbol */
  appKnows: boolean
}

/** A symbol the screens show as it is: letters, digits and a few signs, at most 16. */
const PLAIN_SYMBOL = /^[\p{L}\p{N}._$-]{1,16}$/u

/** Whether the contract at `to` answers as an ERC-20 token, decimals() and balanceOf(`safe`); null
 * if it doesn't. `known`: the addresses of tokens the app knows (the relayer's USDC on the chain). */
export async function tokenAt(ctx: Ctx, to: Address, safe: Address, known: readonly string[] = []): Promise<TokenAt | null> {
  try {
    const [decimals, held, symbol] = await Promise.all([
      ctx.client.readContract({ address: to, abi: ERC20_ABI, functionName: 'decimals' }),
      ctx.client.readContract({ address: to, abi: ERC20_ABI, functionName: 'balanceOf', args: [safe] }),
      ctx.client.readContract({ address: to, abi: ERC20_ABI, functionName: 'symbol' }).catch(() => undefined),
    ])
    if (typeof held !== 'bigint') return null
    return {
      address: getAddress(to),
      ...(typeof symbol === 'string' && PLAIN_SYMBOL.test(symbol) ? { symbol } : {}),
      decimals: Number(decimals),
      held,
      appKnows: known.some((k) => k.toLowerCase() === to.toLowerCase()),
    }
  } catch {
    return null
  }
}

/** ETH refused by the contract of a token to suggest (suggestToken): the screen offers to send the
 * token instead (TEXTS.sendInstead). */
export class TokenRefused extends Refused {
  constructor(
    message: string,
    readonly token: TokenAt,
  ) {
    super(message)
  }
}

/**
 * Refuses an ETH transfer that the recipient's code doesn't take. `fails` is why the Safe's call
 * failed, as the Send screen already ran it (safeCallFails), not a second call; `recipient` is the
 * recipient check (lib/recipients.ts), for whether the recipient has code and is a token's
 * contract. The failure counts as the recipient's only while the Safe holds the amount, else it may
 * be the balance. Nothing is refused when any of this can't be read: the review then says the call
 * fails, as before. The call's own words aren't shown (chain-errors.ts).
 */
export async function refuseEthNotTaken(ctx: Ctx, safe: Address, amount: bigint, fails: string | null, recipient: Promise<{ code: boolean; contract: boolean; token?: TokenAt }>): Promise<void> {
  if (!fails) return
  const r = await recipient.catch(() => null)
  if (!r?.code) return
  const held = await ctx.client.getBalance({ address: safe }).catch(() => null)
  if (held === null || held < amount) return
  // the recipient's refusal, or another reason (the endpoint, the balance): said as it is
  const reason = chainErrorReason(fails)
  if (reason === 'endpoint' || reason === 'funds') throw new Refused(TEXTS.ethRunFailed[reason])
  if (r.token && suggestToken(r.token)) throw new TokenRefused(`${TEXTS.ethToToken(r.token)} ${TEXTS.tokenInstead}`, r.token)
  if (r.token) throw new Refused(`${TEXTS.ethToToken(r.token)} ${TEXTS.checkAddress}`)
  throw new Refused(`${TEXTS.ethNotTaken(r.contract)} ${TEXTS.checkAddress}`)
}
