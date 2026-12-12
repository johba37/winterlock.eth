// What the queue's screens (safe-home.tsx, transaction.tsx) say about a transaction's listed
// signatures once they are checked (confirmations.ts), kept apart from the screens so it is tested
// (#69): who each signature is from and who the queue lists it as, whether that claim is false, the
// counts by kind, the valid ones that only the relayer's queue holds, and the transactions that
// count at a nonce (queue-trust.ts). The screens word it.

import { type Address, getAddress } from 'viem'
import type { CheckedConfirmation } from './confirmations'
import type { Hex } from './db'
import { type Checked, forNonces } from './queue-trust'

/** Who an address is to the member: their owner, another owner of the Safe, or neither. */
export type Role = 'you' | 'owner' | 'other'

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function roleOf(a: string | null | undefined, owners: readonly string[], me: string): Role | null {
  if (!a) return null
  if (same(a, me)) return 'you'
  return owners.some((o) => same(o, a)) ? 'owner' : 'other'
}

/** What the checks found for one listed signature, as the screens show it. */
export type Verdict = 'counts' | 'duplicate' | 'not-valid' | 'not-checked'

/** Why a listed signature isn't valid, or why it doesn't count, in the screens' terms:
 *   - 'contract-refuses': the owner contract it names doesn't take it for this transaction;
 *   - 'other-signer': it recovers to an address other than the owner the queue names;
 *   - 'no-signer': no address can be recovered from it;
 *   - the others as confirmations.ts's Refusal. */
export type Reason = 'duplicate' | 'wrong-hash' | 'unreadable' | 'not-owner' | 'no-code' | 'not-approved' | 'contract-refuses' | 'other-signer' | 'no-signer'

/** What a signature's line says the shown address is: 'you' and 'owner' only for one that is
 * valid; the member's own owner's address, or another owner's, on one that isn't (never "you":
 * a newcomer would read it as their own browser's mistake). */
export type Who = 'you' | 'owner' | 'other' | 'named' | 'your-owner-address' | 'owner-address'

export interface SignatureView {
  /** the address shown: the signer the signature names or recovers to, else the queue's label */
  shown: string
  /** whether `shown` comes from the signature itself (false: only the queue names it) */
  fromSignature: boolean
  /** who `shown` is to the member */
  role: Role | null
  /** the owner the queue lists it under (its label), if it gives one */
  listedAs: Address | null
  listedRole: Role | null
  verdict: Verdict
  /** it counts, or it is another copy of an owner's signature that counts */
  valid: boolean
  /** the queue lists it as the signature of an owner of the Safe (the member's own included), and
   * it isn't a valid one: the queue's claim is false */
  forged: boolean
  /** which queues hold it; 'here' for the one this device keeps (flows.ts's held record) */
  held: 'relayer' | 'service' | 'both' | 'here' | null
  who: Who
  /** why it doesn't count; null for one that counts */
  reason: Reason | null
}

function reasonOf(c: CheckedConfirmation): Reason | null {
  if (c.counts) return null
  switch (c.why) {
    case 'invalid':
      return c.kind === 'contract' ? 'contract-refuses' : c.signer ? 'other-signer' : 'no-signer'
    case 'not-owner':
      return c.signer ? 'not-owner' : 'no-signer'
    case undefined:
      return 'unreadable'
    default:
      return c.why
  }
}

function whoOf(fromSignature: boolean, role: Role | null, valid: boolean): Who {
  if (!fromSignature) return 'named'
  if (role === null || role === 'other') return 'other'
  if (valid) return role
  return role === 'you' ? 'your-owner-address' : 'owner-address'
}

export function signatureView(c: CheckedConfirmation, owners: readonly string[], me: string): SignatureView {
  const shown = c.signer ?? c.owner ?? ''
  const verdict: Verdict = c.counts ? 'counts' : c.why === 'duplicate' ? 'duplicate' : c.why === 'wrong-hash' ? 'not-checked' : 'not-valid'
  const listedAs = c.owner ? getAddress(c.owner) : null
  const listedRole = roleOf(listedAs, owners, me)
  const r = !!c.held?.includes('relayer')
  const s = !!c.held?.includes('service')
  const role = roleOf(shown, owners, me)
  const valid = verdict === 'counts' || verdict === 'duplicate'
  return {
    shown,
    fromSignature: !!c.signer,
    role,
    listedAs,
    listedRole,
    verdict,
    valid,
    forged: verdict === 'not-valid' && !!listedAs && owners.some((o) => same(o, listedAs)),
    held: c.here ? 'here' : r && s ? 'both' : r ? 'relayer' : s ? 'service' : null,
    who: whoOf(!!c.signer, role, valid),
    reason: reasonOf(c),
  }
}

export interface ListedCounts {
  /** listed signatures that aren't valid (forged, from a non-owner, not approved, …) */
  invalid: number
  /** of those, the ones listed under an owner of the Safe */
  forged: number
  /** copies of an owner's signature that counts already */
  duplicate: number
  /** not checked: the fields don't hash to the hash they are listed under */
  unchecked: number
}

export function listedCounts(views: readonly SignatureView[]): ListedCounts {
  return {
    invalid: views.filter((v) => v.verdict === 'not-valid').length,
    forged: views.filter((v) => v.forged).length,
    duplicate: views.filter((v) => v.verdict === 'duplicate').length,
    unchecked: views.filter((v) => v.verdict === 'not-checked').length,
  }
}

/** The signatures that count and that only the relayer's queue holds: co-owners who use Safe's app
 * don't see them, so it shows fewer there. One that doesn't count changes nothing there. */
export function countingOnlyAtRelayer(views: readonly SignatureView[]): SignatureView[] {
  return views.filter((v) => v.verdict === 'counts' && v.held === 'relayer')
}

/** Before Confirm: whether to warn that the queue listed signatures for it that aren't valid, and
 * whether none it listed is valid. */
export function invalidListed(views: readonly SignatureView[]): { n: number; all: boolean } | null {
  const n = views.filter((v) => v.verdict === 'not-valid').length
  if (!n) return null
  return { n, all: !views.some((v) => v.valid) }
}

/** Which line a fully signed transaction that pays the relayer nothing gets (transaction.tsx's
 * data-testid="not-relayable", data-case), or null for none:
 *   - 'service', 'relayer-only': a Safe with more than one owner; Safe's service has it (Safe's app
 *     can execute it), or only the relayer's queue does;
 *   - 'one-owner', 'one-owner-relayer-only': a Safe whose one owner is this browser's, with no
 *     one-time key left at the nonce to sign a copy that pays the relayer (#75);
 *   - null while a copy can be signed (`resign`: its offer says it), and on a one-owner Safe whose
 *     keys at the nonce are any other way (some left, not read yet, or outside the key tree). */
export type NotRelayableCase = 'service' | 'relayer-only' | 'one-owner' | 'one-owner-relayer-only'
export function notRelayableCase(p: { atService: boolean; oneOwner: boolean; keysLeft: number | null | undefined; resign: boolean }): NotRelayableCase | null {
  if (p.resign) return null
  if (!p.oneOwner) return p.atService ? 'service' : 'relayer-only'
  if (p.keysLeft !== 0) return null
  return p.atService ? 'one-owner' : 'one-owner-relayer-only'
}

/** What the hiding rule reads of a queue entry (flows.ts's QueueItem). */
export interface HideableEntry {
  /** its fields hash to the hash it is listed under */
  hashOk: boolean
  hash: Hex
  /** the hash it is listed under (the queue's), which `hash` is where `hashOk` */
  service: { safeTxHash: string }
  /** the owners whose signature counts */
  confirmations: number
  signatures: readonly SignatureView[]
}

/** The hash an entry is listed under: what Hide keeps, and what its link opens. */
export const listedHash = (e: Pick<HideableEntry, 'hashOk' | 'hash' | 'service'>): string => (e.hashOk ? e.hash : e.service.safeTxHash).toLowerCase()

/**
 * Whether the app judged an entry broken or forged, the only entries Hide is offered on (#88):
 *   - broken: its fields don't hash to the hash it is listed under ("This entry is broken or
 *     forged"), so nothing here shows or signs it;
 *   - forged: it lists signatures, at least one of them not valid, and none valid, and no owner's
 *     signature counts ("None of the signatures the queue lists for it is valid").
 * An entry whose fields hash and that has a valid signature, or lists none, is never one: it is a
 * transaction the Safe's owners can still sign and execute.
 */
export function hideable(e: HideableEntry): boolean {
  if (!e.hashOk) return true
  return e.confirmations === 0 && e.signatures.some((v) => v.verdict === 'not-valid') && !e.signatures.some((v) => v.valid)
}

/** The entries to show and those hidden, in their order. `hidden`: the listed hashes this browser
 * hides (queue-hidden.ts), lower case. An entry is hidden only while it is still hideable: one that
 * gets a valid signature, or fields that hash, shows again whatever was kept. */
export function splitHidden<T extends HideableEntry>(items: readonly T[], hidden: ReadonlySet<string>): { shown: T[]; hidden: T[] } {
  const out = { shown: [] as T[], hidden: [] as T[] }
  for (const it of items) (hidden.has(listedHash(it)) && hideable(it) ? out.hidden : out.shown).push(it)
  return out
}

/** The SafeTx hashes of the transactions that count at `nonce` (queue-trust.ts's forNonces), from
 * the Safe's nonce `safeNonce`: what a cancel or a replacement there would also replace. */
export function countingAt(safeNonce: number, items: Checked[], nonce: number): Hex[] {
  return forNonces(safeNonce, items)
    .filter((i) => Number(i.tx.nonce) === nonce)
    .map((i) => i.hash)
}
