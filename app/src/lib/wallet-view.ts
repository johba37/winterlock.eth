// What the screens of a member's own Winterlock Wallet (lib/solo.ts) show first: the choices that
// follow from the wallet's balances and its owners, kept apart from the screens so they are tested.

import { getAddress, isAddress } from 'viem'

/** The names this file gives (#69), in one place for the wording read. */
const TEXTS = {
  wallet: 'Winterlock Wallet',
  /** a team Safe, with its short address */
  team: (short: string) => `Safe ${short}`,
}

/** The asset a new transfer's form starts on: ETH if the Safe holds some, else the relayer's USDC if
 * it holds some, else ETH. A balance not read yet counts as none. */
export function defaultAsset(eth: bigint | null, usdc: bigint | null): 'eth' | 'usdc' {
  if (eth !== null && eth > 0n) return 'eth'
  if (usdc !== null && usdc > 0n) return 'usdc'
  return 'eth'
}

/** Whether a Safe's screens use the Winterlock Wallet's short layout: the member's own Safe while it
 * has one owner and a threshold of 1. A team Safe, or the own Safe once it has more owners, keeps
 * the full one. */
export function plainWallet(own: boolean, threshold: number | undefined): boolean {
  return own && threshold === 1
}

/** Whether the home shows the row of what waits ("2 waiting · Review"): while something is pending,
 * or a queue didn't answer. */
export function showWaiting(pending: number, queueAway: boolean): boolean {
  return pending > 0 || queueAway
}

/** Whether this browser's one-time keys for a Safe run low, so the home shows its key tree: a
 * tenth of the tree's nonces left, or 16, whichever is more. */
export function keysLow(left: number, capacity: number): boolean {
  return left <= Math.max(16, Math.floor(capacity / 10))
}

/** An address in short, as the switcher shows it: 0x53fB19…E701e8. Six characters at each end at
 * least: address poisoning makes look-alikes with the same four. */
export const shortAddress = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`

/** A Safe's name in the title, the switcher and the address label: the member's own Safe is their
 * Winterlock Wallet; a team Safe is "Safe" with its short address, so that several of them don't
 * look alike (#69). */
export function safeName(own: boolean, safe: string): string {
  return own ? TEXTS.wallet : TEXTS.team(shortAddress(isAddress(safe, { strict: false }) ? getAddress(safe) : safe))
}
