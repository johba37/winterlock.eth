// The queues' lists where the app chooses for the member rather than shows: the next free nonce
// (flows.ts's nextNonce), the nonces a replacement or a cancel can take (replace.ts's nonceChoices)
// and a queued cancel to confirm (flows.ts's queuedCancel). Each reads the list as the queue screen
// does (flows.ts's queue): every transaction's fields hashed here by the core, every listed
// confirmation checked against the chain (confirmations.ts). On top of those checks:
//   - a transaction whose fields don't hash to the SafeTx hash it is listed under counts nowhere;
//   - one with a confirmation that counts sets the next free nonce, at any nonce: only an owner
//     can make one;
//   - one without (none listed, or none that the checks accept) counts only up to the nonce just
//     after the Safe's nonce and the transactions with one. A transaction a queue made up can then
//     push a new proposal up by one nonce at most, and only while the member sees it pending in
//     the list; one further ahead changes nothing. A proposal that its proposer left unsigned (a
//     delegate's at Safe's service, say) still holds its nonce when it is the next one;
//   - a queued cancel is confirmed, in place of proposing another, only if its fields hash to its
//     hash and a confirmation of it counts. One that no owner's confirmation backs is only the
//     queue's word: the member's own cancel is proposed instead. So is one whose refund this browser
//     wouldn't sign (takeover.ts: a refund to anyone but the relayer's fee account, in a currency it
//     quotes; admin-flows.ts's cancelSignable).
// The relayer's room at a nonce (queues.ts's roomAt) reads that queue's own list unchecked: it
// foretells what the relayer's queue will take, which the relayer decides anyway.

import type { Hex } from './db'
import type { QueueItem } from './flows'

/** What these rules read of a transaction from the queues, as flows.ts's queue checked it. */
export type Checked = Pick<QueueItem, 'tx' | 'hash' | 'hashOk' | 'confirmations'>

const nonceOf = (i: Checked) => Number(i.tx.nonce)

/** The transactions that count for the nonces from the Safe's nonce `safeNonce` on (the rules
 * above). */
export function forNonces<T extends Checked>(safeNonce: number, items: T[]): T[] {
  const ok = items.filter((i) => i.hashOk && nonceOf(i) >= safeNonce)
  const reach = Math.max(safeNonce, ...ok.filter((i) => i.confirmations > 0).map((i) => nonceOf(i) + 1))
  return ok.filter((i) => i.confirmations > 0 || nonceOf(i) <= reach)
}

/** The next free nonce: after the Safe's nonce, the transactions that count for it, and any in
 * `also`. */
export function nextFree(safeNonce: number, items: Checked[], also: number[] = []): number {
  return Math.max(safeNonce, ...forNonces(safeNonce, items).map((i) => nonceOf(i) + 1), ...also.filter((n) => n >= safeNonce).map((n) => n + 1))
}

/** Of the cancels listed at `nonce`, the one to confirm, or null: one whose fields hash to its hash
 * and a confirmation of which counts; the one without refund fields (`plain`, as Safe's app makes
 * it) first, else the first listed. */
export function cancelToConfirm(cancels: Checked[], nonce: number, plain: Hex): Hex | null {
  const ok = cancels.filter((c) => c.hashOk && c.confirmations > 0 && nonceOf(c) === nonce)
  const c = ok.find((x) => x.hash.toLowerCase() === plain.toLowerCase()) ?? ok[0]
  return c ? (c.hash.toLowerCase() as Hex) : null
}
