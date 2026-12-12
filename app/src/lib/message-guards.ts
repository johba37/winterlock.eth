// What Winterlock checks in a message a site asks the member to sign (lib/dapp-ext.ts), in this
// browser, when the request arrives:
//   - refused, with its reason and no way past it:
//       typed data whose primary type is a Safe's own (SafeTx, SafeMessage, or SafeOp of Safe's
//       4337 module), whatever contract it names;
//       typed data that names one of the member's own accounts as the contract that checks it
//       (verifyingContract): the site's Safe, the member's other Safes, the owner contract;
//       a personal_sign whose bytes are a hash this browser knows for the member's accounts (a
//       transaction it signed or keeps, a digest its key signed), or that start like one of the
//       owner contract's own messages;
//   - warned, and held to sign: a personal_sign of 32 bytes, the length of a hash.
//
// The site hears why a request was refused (closeRefused: -32602, "Winterlock doesn't sign this:
// …", or a sentence of its own for the site's developers), unless the reason rests on what this browser knows: that an address other than the site's
// own Safe is the member's, or that a hash is one it signed. Then the site hears an ordinary
// rejection (4001), so that asking can't tell it which addresses and hashes are the member's. The
// site's own Safe is the address it is connected to: naming it tells the site nothing new (#81).
//
// Why: a Safe answers an app's EIP-1271 question about a hash with its owners' signatures of that
// hash as a SafeMessage (Safe's CompatibilityFallbackHandler). A Safe with the member's Safe as an
// owner asks it that question about its own SafeTx when it checks a contract signature. So typed
// data that is another Safe's transaction, signed here as a message, could count as the member's
// Safe's confirmation of that transaction.
//
// The owner contract's own messages (AdminOwner.sol: a slot setting, an update, a tree, a message)
// are not EIP-712 types. Each is keccak256 of ABI words whose first word is a domain word of its own
// (OWNER_DOMAINS), and this browser's key signs a site's hash only inside a message's digest (the
// core's adminMessageDigest). An EIP-712 hash is keccak256 of 0x1901 and two words, so no typed
// data hashes to one of them; personal_sign bytes in their form are refused all the same.

import { type Address, type Hex, bytesToHex, getAddress, hexToBytes, isAddress, isAddressEqual, isHex } from 'viem'
import { joinedSafes } from './admin-join'
import { CODE, RpcFail, USER_REJECTED } from './dapp'
import type { Ask, Site } from './dapp-ext'
import { type DappTxRecord, type HeldRecord, type StatelessRecord, type UseRecord, all, getAdminDevice, setting } from './db'
import { noteRejected } from './quiet'
import { soloSafe } from './solo'

/** What the checks found in a message request. */
export interface MessageCheck {
  /** why Winterlock doesn't sign it: the member can only close the request */
  refused?: string
  /** what the site hears with -32602 where it isn't "Winterlock doesn't sign this: {refused}": a
   * sentence for the site's developers */
  told?: string
  /** a personal_sign of 32 bytes, the length of a hash: a warning, and hold to sign */
  hashLike?: boolean
  /** the reason rests on what this browser knows (the member's accounts, hashes it signed or
   * holds), not on the request alone: the site hears only an ordinary rejection, so that asking
   * can't tell it which addresses and hashes are the member's */
  privately?: true
}

/** The first word of each of the owner contract's own messages (AdminOwner.sol; the core's
 * SLOT_DOMAIN, UPDATE_DOMAIN, TREE_DOMAIN and MESSAGE_DOMAIN): keccak256 of "Winterlock.owner.slot.v2",
 * ".update.v1", ".tree.v1" and ".message.v1". */
export const OWNER_DOMAINS: Hex[] = [
  '0xe08121938a3990a04d2dcd90d2c7926d8a0c03277465ab70f93c6d2b17d682e4',
  '0x063e6325ca3bcc3aa2243aab7d437c235d02f6987f2aaa720d0c12cc17633a00',
  '0x30af24ad8fc6629885e3754df8208ea74d61a763c4c53ddf7a188ca391b7ded4',
  '0x8160f159f7e9b3a2b056683d91123182ba9a8aaad7545487da29f367ce66e11a',
]

/** Typed data with these primary types is refused, whatever contract it names: in plain words, the
 * site's Safe as the member knows it, `it`: "your wallet" or "this Safe" (#94 point 2). */
const SAFE_TYPES: { [primaryType: string]: (it: string) => string } = {
  SafeTx: (it) =>
    `It is a Safe transaction in the form of a message (SafeTx). If ${it} is a signer of another Safe, this signature could approve a transaction of that Safe. Winterlock signs transactions only as transactions.`,
  SafeMessage: (it) => `It is a Safe’s own kind of message (SafeMessage). If ${it} is a signer of another Safe, this signature could count as that Safe’s signature of a message.`,
  SafeOp: (it) => `It is an operation of Safe’s 4337 module in the form of a message (SafeOp). If ${it} is a signer of another Safe, this signature could approve an operation of that Safe.`,
}

/** The refusal of typed data addressed to one of the member's own accounts (#81), in plain words.
 * `it`: the account as the member knows it ("your wallet", "this Safe", "your owner"), `whose` its
 * possessive; `address`: for an account other than the site's Safe, which the site knows already.
 * On the screen in data-testid="dapp-refusal-reason" (not the bar of requests refused before the
 * panel, data-testid="dapp-refused"). */
export const TEXTS = {
  ownAccount: (it: string, whose: string, address?: Address) =>
    `It names ${it}${address ? ` (${address})` : ''} as the contract that checks it (its verifyingContract). A signature on it could be used as ${whose} own approval, of a transaction for example. Winterlock gives such a signature only on its own screens, never to a site.`,
  /** the same refusal as the site hears it, for the site's Safe (-32602): for its developers */
  toSite: 'The typed data names the connected account as its verifyingContract. Winterlock doesn’t sign such data for a site.',
}

/** The site's own Safe, then the member's other accounts, as the refusal names them. */
const SITE_SAFE = { wallet: ['your wallet', 'your wallet’s'], safe: ['this Safe', 'this Safe’s'] } as const
const OTHER_ACCOUNT: Record<'owner' | 'wallet' | 'joined', readonly [string, string]> = {
  owner: ['your Winterlock signer contract', 'your Winterlock signer contract’s'],
  wallet: ['your Winterlock Wallet', 'your Winterlock Wallet’s'],
  joined: ['one of your Safes', 'that Safe’s'],
}
const HASH_SIGNED = 'These 32 bytes are the hash of a transaction this browser signed or holds for one of your Safes. Winterlock doesn’t sign such a hash as a message.'
const DIGEST_SIGNED = 'These 32 bytes are a hash this browser’s key signed for your Winterlock signer contract. Winterlock doesn’t sign such a hash as a message.'
const OWNER_FORM = 'These bytes have the form of your Winterlock signer contract’s own messages (a change of keys, a key tree or a Safe message). Winterlock signs those only on its own screens.'

/** The member's own accounts, each with what it is: the site's Safe, the owner contract, the
 * member's own Safe and the Safes they joined (on any chain: the addresses are the same on every
 * chain). `wallet`: whether the site's Safe is the member's own Safe. */
async function ownAccounts(db: IDBDatabase, safe: Address): Promise<{ accounts: [Address, 'site' | keyof typeof OTHER_ACCOUNT][]; wallet: boolean }> {
  const out: [Address, 'site' | keyof typeof OTHER_ACCOUNT][] = [[getAddress(safe), 'site']]
  const dev = await getAdminDevice(db)
  const wallet = !!dev && isAddressEqual(soloSafe(getAddress(dev.owner)), safe)
  if (dev) {
    out.push([getAddress(dev.owner), 'owner'])
    out.push([soloSafe(getAddress(dev.owner)), 'wallet'])
  }
  for (const s of await joinedSafes(db)) out.push([getAddress(s.safe), 'joined'])
  return { accounts: out, wallet }
}

/** What the checks found in typed data: refused, and whether the reason is the site's to hear. */
async function typedCheck(db: IDBDatabase, safe: Address, td: { primaryType: string; domain?: { verifyingContract?: unknown } }): Promise<MessageCheck | null> {
  const { accounts, wallet } = await ownAccounts(db, safe)
  const safeType = Object.hasOwn(SAFE_TYPES, td.primaryType) ? SAFE_TYPES[td.primaryType] : undefined
  if (safeType) return { refused: safeType(SITE_SAFE[wallet ? 'wallet' : 'safe'][0]) }
  const vc = td.domain?.verifyingContract
  if (typeof vc !== 'string' || !isAddress(vc, { strict: false })) return null
  const own = accounts.find(([a]) => isAddressEqual(a, vc))
  if (!own) return null
  // the site's own Safe: the site knows it, and hears why
  if (own[1] === 'site') {
    const [it, whose] = SITE_SAFE[wallet ? 'wallet' : 'safe']
    return { refused: TEXTS.ownAccount(it, whose), told: TEXTS.toSite }
  }
  const [it, whose] = OTHER_ACCOUNT[own[1]]
  return { refused: TEXTS.ownAccount(it, whose, getAddress(vc)), privately: true }
}

/** Why typed data is refused, or null. `td` is what typedMessage (lib/dapp-ext.ts) has read. */
export async function typedRefusal(db: IDBDatabase, safe: Address, td: { primaryType: string; domain?: { verifyingContract?: unknown } }): Promise<string | null> {
  return (await typedCheck(db, safe, td))?.refused ?? null
}

/** Why personal_sign's bytes are refused, or null. */
export async function bytesRefusal(db: IDBDatabase, bytes: Uint8Array): Promise<string | null> {
  if (bytes.length >= 32) {
    const first = bytesToHex(bytes.slice(0, 32))
    if (OWNER_DOMAINS.includes(first)) return OWNER_FORM
  }
  if (bytes.length !== 32) return null
  const h = bytesToHex(bytes)
  const same = (x: unknown) => typeof x === 'string' && x.toLowerCase() === h
  if ((await all<UseRecord>(db, 'uses')).some((u) => same(u.hash))) return HASH_SIGNED
  if ((await all<HeldRecord>(db, 'held')).some((r) => same(r.safeTxHash))) return HASH_SIGNED
  if ((await all<DappTxRecord>(db, 'dapp')).some((r) => same(r.safeTxHash))) return HASH_SIGNED
  if (await setting(db, `direct:${h}`)) return HASH_SIGNED
  if ((await all<StatelessRecord>(db, 'stateless')).some((r) => same(r.digest))) return DIGEST_SIGNED
  return null
}

/** personal_sign's message as bytes, read as personalMessage (lib/dapp-ext.ts) reads it, after it
 * has checked the parameters: hex is the bytes, anything else UTF-8 text. */
export function personalBytes(ps: unknown[], safe: Address): Uint8Array {
  const named = (v: unknown) => typeof v === 'string' && isAddress(v, { strict: false }) && isAddressEqual(v, safe)
  const m = String(named(ps[1]) ? ps[0] : ps[1])
  return isHex(m) && m.length % 2 === 0 ? hexToBytes(m) : new TextEncoder().encode(m)
}

/** The checks of a message request whose parameters lib/dapp-ext.ts has read and found sound. */
export async function messageCheck(db: IDBDatabase, site: Site, method: 'personal_sign' | 'eth_signTypedData_v4', ps: unknown[]): Promise<MessageCheck> {
  if (method === 'eth_signTypedData_v4') {
    const td = typeof ps[1] === 'string' ? JSON.parse(ps[1]) : ps[1]
    return (await typedCheck(db, site.safe, td)) ?? {}
  }
  const bytes = personalBytes(ps, site.safe)
  const refused = await bytesRefusal(db, bytes)
  return { ...(refused ? { refused, ...(knownHere(refused) ? { privately: true as const } : {}) } : {}), ...(bytes.length === 32 ? { hashLike: true } : {}) }
}

/** Whether a refusal of personal_sign bytes rests on what this browser knows (a hash it signed or
 * holds), rather than on the bytes alone. */
const knownHere = (why: string) => why === HASH_SIGNED || why === DIGEST_SIGNED

/** The member closes a refused request (screens/message-guards.tsx), and the panel goes straight
 * on: no answer's screen, as the refusal has said what happens. A site that may hear the reason hears
 * why, with -32602 (`told`, or the reason). One refused for what this browser knows (`privately`) is
 * answered as the member's Reject is (4001, and one more rejection towards holding the site back,
 * lib/quiet.ts), so that the site can't tell them apart; but not noted as the member's answer. */
export function closeRefused(a: Ask, check: MessageCheck) {
  if (check.privately) {
    a.fail(new RpcFail(CODE.rejected, USER_REJECTED))
    noteRejected(a.origin)
    return
  }
  a.fail(new RpcFail(CODE.params, check.told ?? `Winterlock doesn’t sign this: ${check.refused}`))
}
