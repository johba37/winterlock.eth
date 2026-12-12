// The checks on a transfer's recipient in the Send screen, before anything is signed, and the
// member's small address book. All of it is local: the member's own records in this profile's
// database, the Safe's earlier transfers from the relayer's queue (which already holds them), and
// reads of the chain for the recipient's code (and, for tokens, whether it answers as a wallet).
//
//   - a token sent to its own contract is refused: most tokens keep it there for good
//   - an address that only looks like one the member knows (a look-alike, below) needs "hold to
//     send anyway"
//   - a first transfer to an address gets a notice, with a way to add it to the address book
//   - a recipient with code is judged by whether it can handle what is sent (recipient-wallets.ts):
//     ETH it doesn't take is refused, and tokens or ETH to a contract the app doesn't recognise as
//     a wallet get a warning and "hold to send anyway"; a token's contract is named as one
//
// Apart from the two refusals, these are warnings only. An address that passes them is not thereby
// checked in any other way.
//
// The screens show an address in groups of 4 hex digits, the first 8 and the last 8 in bold
// (addressGroups): the parts to compare first. The look-alike warning says how many characters a
// look-alike shares at each end, or that all the bold ones are the same (howAlike), above both
// addresses with the characters that differ marked; the check itself fires from 3 at each end. It
// compares them case aside, and the comparison shows them in lower case: the checksum's capitals
// would look like differences.
//
// Storage, in the settings store (each profile has its own database):
//   addressbook:<address>   an entry of the address book: { address, name, at }
//   recipients:<address>    a recipient of a transfer signed here: { address, chain, safe, at }

import { type Address, getAddress } from 'viem'
import { joinedSafes } from './admin-join'
import { type Ctx, safeState } from './chain'
import { type TokenAt, type WalletKind, hasCode, isDelegation, recogniseWallet, tokenAt } from './recipient-wallets'
import { all, putSetting, remove } from './db'
import { type Env, payees } from './flows'
import { Refused } from './keylog'
import { queuesFor } from './queues'
import { decode, fromService } from './safe'
import { soloSafe } from './solo'

// --- look-alikes ---

/** At least this many hex digits the same at the start and at the end. */
export const LOOK_ALIKE_ENDS = 3
/** At most this many of the 40 hex digits different. */
export const LOOK_ALIKE_DIFFER = 4

export interface LookAlike {
  /** hex digits the same at the start, and at the end */
  lead: number
  trail: number
  /** hex digits that differ, of 40 */
  differ: number
}

/**
 * Whether two different addresses look alike. They do when
 *   - their first 3 and their last 3 hex digits are the same (letter case aside), or
 *   - at most 4 of their 40 hex digits differ.
 *
 * Why these numbers: people compare the ends of an address. Winterlock's short forms show 6 to 8
 * hex digits at each end, other wallets and explorers as few as 4. A look-alike that doesn't share
 * at least 3 digits at each end doesn't get past even a quick glance at both ends, so it isn't the
 * danger here. Matching k digits costs whoever makes one about 16^k tries, so 10 or 12 are within
 * reach; the check fires well below that. Two unrelated addresses share their first 3 and last 3
 * digits with a chance of 16^-6, about 1 in 17 million: against a history of 1,000 addresses, a
 * new recipient is flagged by chance about once in 17,000 transfers. The second rule catches an
 * address typed with a few wrong digits, wherever they are.
 */
export function lookAlike(a: string, b: string): LookAlike | null {
  const x = a.toLowerCase().replace(/^0x/, '')
  const y = b.toLowerCase().replace(/^0x/, '')
  if (x.length !== 40 || y.length !== 40 || x === y) return null
  let lead = 0
  while (lead < 40 && x[lead] === y[lead]) lead++
  let trail = 0
  while (trail < 40 && x[39 - trail] === y[39 - trail]) trail++
  let differ = 0
  for (let i = 0; i < 40; i++) if (x[i] !== y[i]) differ++
  return (lead >= LOOK_ALIKE_ENDS && trail >= LOOK_ALIKE_ENDS) || differ <= LOOK_ALIKE_DIFFER ? { lead, trail, differ } : null
}

// --- how the screens show an address, and a look-alike ---

/** Hex digits in bold at each end of an address as the screens show it: the parts to compare first. */
export const ADDRESS_BOLD = 8
/** Hex digits per group. */
export const ADDRESS_GROUP = 4

/** An address as the screens show it: checksummed, after "0x" in groups of 4 hex digits, the
 * first and last ADDRESS_BOLD in bold. `at`: where the group starts among the 40 digits. */
export function addressGroups(address: string): { text: string; at: number; bold: boolean }[] {
  const h = getAddress(address).slice(2)
  const out: { text: string; at: number; bold: boolean }[] = []
  for (let at = 0; at < 40; at += ADDRESS_GROUP) out.push({ text: h.slice(at, at + ADDRESS_GROUP), at, bold: at < ADDRESS_BOLD || at >= 40 - ADDRESS_BOLD })
  return out
}

export const TEXTS = {
  /** the look-alike warning, before sending; `how` from howAlike */
  lookAlike: (label: string, how: string) =>
    `This address only looks like ${label}: ${how} It may be a typing error, or an address someone made so that you copy it by mistake. Compare every character before you send.`,
  /** the look-alike warning, before adding to the address book */
  bookLookAlike: (label: string, how: string) =>
    `This address only looks like ${label}: ${how} It may be a typing error, or an address someone made so that you copy it by mistake. Compare every character before you add it: once it is in your address book, Winterlock no longer warns that it looks like another address.`,
  /** the same ends: all the bold characters, or some (both stand above the comparison, where the
   * characters that differ are marked) */
  sameBold: 'all the bold characters at both ends are the same, but it is another address: the marked characters differ.',
  sameEnds: (start: number, end: number) => `it starts with the same ${start} characters after 0x and ends with the same ${end}, but it is another address: the marked characters differ.`,
  /** a few characters different */
  fewDiffer: (n: number) => `only ${n} of their 40 characters after 0x ${n === 1 ? 'differs' : 'differ'}.`,
}

/** How a look-alike matches: all the bold characters at its ends (addressGroups), the characters it
 * shares at each end, or a few characters. The screens show it above the comparison of the two
 * addresses, the characters that differ marked. */
export function howAlike(k: LookAlike): string {
  if (k.lead >= LOOK_ALIKE_ENDS && k.trail >= LOOK_ALIKE_ENDS) return k.lead >= ADDRESS_BOLD && k.trail >= ADDRESS_BOLD ? TEXTS.sameBold : TEXTS.sameEnds(k.lead, k.trail)
  return TEXTS.fewDiffer(k.differ)
}

// --- the address book ---

const BOOK = 'addressbook:'
const SENT = 'recipients:'
/** The longest name the address book keeps. */
export const NAME_MAX = 60

export interface BookEntry {
  address: Address
  name: string
  at: number
}

/** The settings whose keys start with `prefix`, as their values. */
async function prefixed<T>(db: IDBDatabase, prefix: string): Promise<T[]> {
  const rows = await all<{ key: string; value: T }>(db, 'settings', IDBKeyRange.bound(prefix, `${prefix}￿`))
  return rows.map((r) => r.value)
}

/** A name as the address book keeps it: one line, no control characters, at most NAME_MAX. */
export function bookName(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX)
}

/** The address book, by name. */
export async function addressBook(db: IDBDatabase): Promise<BookEntry[]> {
  return (await prefixed<BookEntry>(db, BOOK)).sort((a, b) => a.name.localeCompare(b.name) || a.address.localeCompare(b.address))
}

/** Adds an address to the address book, or renames it there. */
export async function putBookEntry(db: IDBDatabase, address: string, name: string): Promise<BookEntry> {
  const e: BookEntry = { address: getAddress(address), name: bookName(name), at: Date.now() }
  await putSetting(db, `${BOOK}${e.address.toLowerCase()}`, e)
  return e
}

export function removeBookEntry(db: IDBDatabase, address: string): Promise<void> {
  return remove(db, 'settings', `${BOOK}${address.toLowerCase()}`)
}

// --- recipients this browser signed a transfer to ---

export interface SentTo {
  address: Address
  chain: number
  safe: Address
  at: number
}

/** Keeps that a transfer to `to` from `safe` was signed here. */
export function recordRecipient(db: IDBDatabase, chain: number, safe: Address, to: Address): Promise<void> {
  const r: SentTo = { address: getAddress(to), chain, safe: getAddress(safe), at: Date.now() }
  return putSetting(db, `${SENT}${r.address.toLowerCase()}`, r)
}

export function sentTo(db: IDBDatabase): Promise<SentTo[]> {
  return prefixed<SentTo>(db, SENT)
}

/** How long the Send screen waits for the relayer's queue to list the Safe's earlier transfers. */
export const HISTORY_WAIT_MS = 8_000

/**
 * The recipients of the Safe's executed transactions that the relayer's queue holds: ETH, tokens,
 * and the calls of a batch. Transactions whose data the queue let go are left out. Throws if the
 * relayer keeps no queue on the chain or doesn't answer in time.
 */
export async function earlierRecipients(db: IDBDatabase, chain: number, safe: Address, upTo: number): Promise<Address[]> {
  if (upTo <= 0) return []
  const q = await queuesFor(db, chain)
  if (!q.relayer) throw new Error('The relayer keeps no queue on this chain.')
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => no(new Error('The relayer’s queue didn’t answer in time.')), HISTORY_WAIT_MS)
  })
  try {
    const txs = await Promise.race([q.relayer.read.inRange(safe, 0, upTo), late])
    const out = new Map<string, Address>()
    for (const t of txs) {
      if (!t.isExecuted || t.isSuccessful === false || t.dataDropped) continue
      try {
        for (const p of payees(decode(fromService(t), safe, true).decoded)) out.set(p.to.toLowerCase(), getAddress(p.to))
      } catch {
        /* a transaction the app can't read: no recipient from it */
      }
    }
    return [...out.values()]
  } finally {
    clearTimeout(timer)
  }
}

// --- the checks ---

/** An address the member's own records know, with how a sentence names it. */
export interface Known {
  address: Address
  /** 'book' and 'own' are the member's own choices; 'sent' is history */
  kind: 'book' | 'own' | 'sent'
  /** in a sentence: "“Bob” in your address book", "your Winterlock Wallet", "an earlier recipient" */
  label: string
}

export interface RecipientCheck {
  to: Address
  /** the recipient as the member's records know it, if they do */
  known?: Known
  /** addresses the member knows that the recipient only looks like */
  lookAlikes: (Known & LookAlike)[]
  /** no transfer to it that this browser knows of, and not in the address book or among the member's Safes */
  firstTime: boolean
  /** it has code: a contract, or an account with an EIP-7702 delegation */
  code: boolean
  /** it has code that isn't an EIP-7702 delegation */
  contract: boolean
  /** a recipient with code: what it was recognised as, if anything */
  wallet?: WalletKind
  /** a recipient with code that isn't recognised as a wallet: what it takes stays there unless it
   * has code to send it on */
  unrecognised: boolean
  /** why the Safe's earlier transfers in the relayer's queue weren't read, if they weren't */
  historyAway?: string
  /** why the recipient's code wasn't read (so `code`, `contract` and `unrecognised` say nothing), if it wasn't */
  codeAway?: string
  /** an unrecognised contract that answers as an ERC-20 token: the member may have meant to send it */
  token?: TokenAt
}

/** Whether the review's warnings (a look-alike, an unrecognised contract, `listed`: a warning list
 * names the recipient or the token) need "hold to send anyway". */
export function needsHold(c: Pick<RecipientCheck, 'lookAlikes' | 'unrecognised'> | null, listed: boolean): boolean {
  return listed || !!c?.lookAlikes.length || !!c?.unrecognised
}

/** Refuses a transfer of a token to the token's own contract: most tokens keep it there for good. */
export function refuseTokenToItself(to: Address, token?: Address): void {
  if (token && to.toLowerCase() === token.toLowerCase())
    throw new Refused('That is the token’s own contract: most tokens keep what is sent there for good, and nobody can get it back. Check the address you meant to send to.')
}

const RANK: Record<Known['kind'], number> = { book: 0, own: 1, sent: 2 }

/**
 * Everything the member's records know, for a transfer from `safe`: the address book, the member's
 * Safes and owner contract, the recipients of transfers signed here, and the Safe's earlier
 * transfers in the relayer's queue. One entry per address, the member's own choices first.
 */
export async function knownAddresses(env: Env, ctx: Ctx, p: { chain: number; safe: Address; owner: Address }): Promise<{ known: Known[]; historyAway?: string }> {
  const out = new Map<string, Known>()
  const add = (k: Known) => {
    const had = out.get(k.address.toLowerCase())
    if (!had || RANK[k.kind] < RANK[had.kind]) out.set(k.address.toLowerCase(), k)
  }
  const own = soloSafe(p.owner)
  add({ address: own, kind: 'own', label: 'your Winterlock Wallet' })
  add({ address: getAddress(p.owner), kind: 'own', label: 'your Winterlock signer contract' })
  for (const s of await joinedSafes(env.db)) add({ address: getAddress(s.safe), kind: 'own', label: s.safe.toLowerCase() === own.toLowerCase() ? 'your Winterlock Wallet' : 'one of your Safes' })
  for (const e of await addressBook(env.db)) add({ address: e.address, kind: 'book', label: e.name ? `“${e.name}” in your address book` : 'an address in your address book' })
  for (const r of await sentTo(env.db)) add({ address: r.address, kind: 'sent', label: 'an earlier recipient' })
  let historyAway: string | undefined
  try {
    const nonce = await safeState(ctx, p.safe)
      .then((s) => s.nonce)
      .catch(() => 0)
    for (const a of await earlierRecipients(env.db, p.chain, p.safe, nonce)) add({ address: a, kind: 'sent', label: 'an earlier recipient' })
  } catch (e) {
    historyAway = e instanceof Error ? e.message : String(e)
  }
  return { known: [...out.values()], historyAway }
}

/** The checks on a transfer's recipient `to`, from `safe` (`token`: the token sent, if not ETH;
 * `tokens`: the tokens the app knows on the chain, such as the relayer's USDC). */
export async function checkRecipient(env: Env, ctx: Ctx, p: { chain: number; safe: Address; owner: Address; to: Address; token?: Address; tokens?: readonly string[] }): Promise<RecipientCheck> {
  refuseTokenToItself(p.to, p.token)
  const to = getAddress(p.to)
  let codeAway: string | undefined
  const [{ known, historyAway }, code] = await Promise.all([
    knownAddresses(env, ctx, p),
    ctx.client.getCode({ address: to }).catch((e: unknown) => {
      codeAway = e instanceof Error ? e.message.split('\n')[0] : String(e)
      return undefined
    }),
  ])
  const exact = known.find((k) => k.address.toLowerCase() === to.toLowerCase())
  // the member's own choices settle it; an address known only from history may itself be a look-alike
  const lookAlikes =
    exact && exact.kind !== 'sent'
      ? []
      : known
          .filter((k) => k.address.toLowerCase() !== to.toLowerCase())
          .flatMap((k) => {
            const m = lookAlike(to, k.address)
            return m ? [{ ...k, ...m }] : []
          })
          .sort((a, b) => RANK[a.kind] - RANK[b.kind])
  // a recipient with code is asked whether it is a wallet: tokens can't be refused, and a contract
  // that takes ETH may have no code to send it on; the member's own Safes and owner contract are
  // known without asking
  const wallet: WalletKind | null = !hasCode(code) ? null : exact?.kind === 'own' ? 'own' : await recogniseWallet(ctx, to, code)
  // a contract that isn't a wallet may be a token's: its address where the recipient's goes
  const token = hasCode(code) && !wallet ? await tokenAt(ctx, to, p.safe, p.tokens) : null
  return {
    to,
    known: exact,
    lookAlikes,
    firstTime: !exact,
    code: hasCode(code),
    contract: hasCode(code) && !isDelegation(code),
    ...(wallet ? { wallet } : {}),
    unrecognised: hasCode(code) && !wallet,
    ...(historyAway ? { historyAway } : {}),
    ...(codeAway ? { codeAway } : {}),
    ...(token ? { token } : {}),
  }
}

/** An address about to go into the address book, compared with what the book and this browser
 * already know (the book, the member's Safes, earlier recipients): an entry is never compared again
 * (sending to it gives no look-alike warning), so a look-alike is caught here or not at all. */
export async function bookLookAlikes(db: IDBDatabase, address: string): Promise<(Known & LookAlike)[]> {
  const to = getAddress(address)
  const known: Known[] = [
    ...(await addressBook(db)).map((e): Known => ({ address: e.address, kind: 'book', label: e.name ? `“${e.name}” in your address book` : 'an address in your address book' })),
    ...(await joinedSafes(db)).map((s): Known => ({ address: getAddress(s.safe), kind: 'own', label: 'one of your Safes' })),
    ...(await sentTo(db)).map((r): Known => ({ address: r.address, kind: 'sent', label: 'an earlier recipient' })),
  ]
  // one entry per address, the member's own choices first (as knownAddresses keeps them)
  const by = new Map<string, Known>()
  for (const k of known) {
    const had = by.get(k.address.toLowerCase())
    if (!had || RANK[k.kind] < RANK[had.kind]) by.set(k.address.toLowerCase(), k)
  }
  known.splice(0, known.length, ...by.values())
  const same = (k: Known) => k.address.toLowerCase() === to.toLowerCase()
  // the member's own choices settle it; an address known only from history may itself be a look-alike
  if (known.some((k) => same(k) && k.kind !== 'sent')) return []
  return known.filter((k) => !same(k)).flatMap((k) => {
    const m = lookAlike(to, k.address)
    return m ? [{ ...k, ...m }] : []
  })
}
