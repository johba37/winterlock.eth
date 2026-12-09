// The check's sentences, separate from the page so that another checker can reuse them or write
// its own. Plain strings: no markup. The typographic apostrophe is deliberate.

import { type Address, formatUnits, isAddressEqual } from 'viem'
import { chainById } from './chains'
import { adminHashBased, adminUnknowns } from './admin'
import { COMBINED_IMPLEMENTATION, combinedHashBased, combinedUnknowns } from './combined'
import { nameOf } from './known'
import type { Finding, FindingId } from './findings'
import { exposingCount, nestedClass } from './model'
import type { AccountReport, AdminKey, Change, CombinedKey, Limit, OwnerClass, OwnerFacts, RotationKind, SafeReport, Verdict, VerdictKind } from './types'

export const BACKGROUND =
  'An attacker who could derive a private key from its public key, with a quantum computer or with a better classical attack on elliptic curves, could sign for that key. This check doesn’t say whether such an attacker exists; it says which keys would be open to one. An ECDSA key, the kind almost every wallet uses, is open to such an attack only once its public key is known, and its public key becomes known when it signs.'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

type Combined = OwnerFacts & { kind: 'combined' }

/** The schemes of a combined owner's keys in use, for a short line. */
function combinedSchemes(f: Combined): string {
  return [...new Set([f.main, ...f.devices].map((k) => k.verifierKind?.scheme).filter(Boolean))].join(', ')
}

/** What a combined owner's code and state show (combined.ts). */
function combinedEvidence(f: Combined): string {
  const by = (k: CombinedKey) => (k.verifierKind ? `checked by ${k.verifierKind.name} (${k.verifierKind.scheme})` : `checked by ${k.verifier}, a verifier this check doesn’t know`)
  const m = f.main
  const which = isAddressEqual(f.implementation, COMBINED_IMPLEMENTATION) ? '' : ' (its first build, of 6 December 2026)'
  const out = [
    `Its code is a Winterlock combined owner of the pinned implementation${which}. Its main key, ${m.key.slice(0, 10)}…, is ${m.updates === 0 ? 'the one it was created with' : `the one it was updated to (${plural(m.updates, 'update')})`}, ${by(m)}.`,
    f.devices.length === 0
      ? 'It has no device keys.'
      : `${f.devices.length === 1 ? 'One device key' : `${f.devices.length} device keys`}: ${f.devices.map((d) => `device ${d.device}, ${by(d)}`).join('; ')}. Their one-time keys are checked by the implementation’s WOTS verifier, ${f.wotsVerifier}.`,
  ]
  const u = combinedUnknowns(f)
  if (u.checker) out.push(`Its main key names a checker, ${m.checker}: the checker’s answer counts as the main key’s signature, and this check doesn’t analyse it.`)
  if (u.verifiers.length > 0) out.push('The check can’t tell what the signatures of a key with an unknown verifier rest on.')
  if (!u.checker && u.verifiers.length === 0) out.push('It names no checker, so it signs with hash-based keys only.')
  return out.join(' ')
}
type Admin = OwnerFacts & { kind: 'admin' }

/** The schemes of an AdminOwner's keys in use, for a short line. */
function adminSchemes(f: Admin): string {
  return [...new Set([f.admin, ...f.slots].map((k) => k.verifierKind?.scheme).filter(Boolean))].join(', ')
}

/** What an AdminOwner's code and storage show (admin.ts). */
function adminEvidence(f: Admin): string {
  const by = (k: AdminKey) => (k.verifierKind ? `checked by ${k.verifierKind.name} (${k.verifierKind.scheme})` : `checked by ${k.verifier}, a verifier this check doesn’t know`)
  const a = f.admin
  const out = [
    `Its code is a proxy to Winterlock’s AdminOwner at the pinned address. Its admin key, ${a.key.slice(0, 10)}…, only manages the owner’s keys (${plural(a.operations, 'admin operation')} so far), ${by(a)}.`,
    f.slots.length === 0
      ? 'No device slot holds a key, so it signs nothing for a Safe yet.'
      : `${f.slots.length === 1 ? 'One device slot holds a key' : `${f.slots.length} device slots hold keys`}: ${f.slots.map((s) => `slot ${s.slot}, ${by(s)}`).join('; ')}. The one-time keys of their trees are checked by ${f.wotsVerifier}, which AdminOwner’s code pins.`,
  ]
  if (adminUnknowns(f).length > 0) out.push('The check can’t tell what the signatures of a key with an unknown verifier rest on.')
  else out.push('It signs with hash-based keys only.')
  return out.join(' ')
}
const isAre = (n: number) => (n === 1 ? 'is' : 'are')
/** "2 owners sign with elliptic-curve keys", "1 owner signs with an elliptic-curve key". */
const curveOwners = (n: number, orUnclassified = false) =>
  `${plural(n, 'owner')} ${
    n === 1
      ? `signs with an elliptic-curve key${orUnclassified ? ' or is unclassified' : ''}`
      : `sign with elliptic-curve keys${orUnclassified ? ' or are unclassified' : ''}`
  }`

export function shortAddress(a: Address): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`
}

export function verdictTitle(kind: VerdictKind): string {
  switch (kind) {
    case 'exposed':
      return 'Exposed'
    case 'exposed-as-owners-sign':
      return 'Exposed as owners sign'
    case 'protected':
      return 'Protected by hash-based owners'
    case 'cannot-tell':
      return 'Can’t tell'
  }
}

export function classLabel(c: OwnerClass): string {
  switch (c) {
    case 'exposed':
      return 'Exposed'
    case 'not-known':
      return 'Not known to be exposed'
    case 'hash-based':
      return 'Hash-based'
    case 'unknown':
      return 'Can’t tell'
  }
}

/** The red signal's legend: a state results don't show yet (findings/private-key-known.html). */
export const PRIVATE_KEY_KNOWN = {
  label: 'Private key known',
  meaning: 'The key itself is public, such as a development tool’s default account: anyone can sign for it. The check knows some of these lists; keys from generators whose randomness was too weak aren’t among them yet.',
}

/** A signer's state as the result names it: its class, unless its private key is published. */
export function stateLabel(f: OwnerFacts, c: OwnerClass): string {
  if ((f.kind === 'key' || f.kind === 'delegated-key') && f.published) return PRIVATE_KEY_KNOWN.label
  return classLabel(c)
}

export function classMeaning(c: OwnerClass): string {
  switch (c) {
    case 'exposed':
      return 'Signs with an elliptic-curve key, and its public key is already known.'
    case 'not-known':
      return 'Signs with an elliptic-curve key, and no signature by it was found here. That doesn’t make it safe: it may have signed on another network, for another Safe or off-chain, and its public key would then be known.'
    case 'hash-based':
      return 'Signs with hash-based keys only, which don’t rest on elliptic curves.'
    case 'unknown':
      return 'A contract this check doesn’t recognise or couldn’t read, so it can’t say how it signs.'
  }
}

function needs(v: Verdict): string {
  if (v.owners === 1) return 'This Safe needs its only owner to sign.'
  if (v.threshold === v.owners) return `This Safe needs all ${v.owners} of its owners to sign.`
  return `This Safe needs ${v.threshold} of its ${v.owners} owners to sign.`
}

/** The verdict in a few sentences. */
export function verdictText(r: SafeReport): string[] {
  const v = r.verdict
  const out: string[] = []
  const modules = v.modules > 0 ? `${plural(v.modules, 'module')} ${isAre(v.modules)} also enabled, which can act without the owners’ signatures; this check doesn’t analyse modules.` : ''
  const owners = (n: number) => `${plural(n, 'owner')} ${isAre(n)}`
  switch (v.kind) {
    case 'exposed': {
      const e = v.exposed
      out.push(
        `${needs(v)} ${owners(e)} exposed: ${e === 1 ? 'the public key behind it is' : 'the public keys behind them are'} already known. An attacker able to derive private keys from public keys could sign as ${e === 1 ? 'that owner' : e === v.threshold ? 'them' : `${v.threshold} of them`} and move the Safe’s funds without any owner signing.`,
      )
      if (modules) out.push(modules)
      break
    }
    case 'exposed-as-owners-sign': {
      const none = v.vulnerable === 1 ? 'It isn’t' : 'None of them is'
      out.push(
        `${needs(v)} ${curveOwners(v.vulnerable)}, enough to reach that threshold. ${v.exposed === 0 ? none : owners(v.exposed)} known to be exposed today. Each signature makes its key’s public key known, so as these owners sign, the Safe becomes open to an attacker able to derive private keys from public keys.`,
      )
      if (modules) out.push(modules)
      break
    }
    case 'protected': {
      const reach = v.vulnerable + v.unknown
      out.push(
        reach === 0
          ? `${needs(v)} No owner signs with an elliptic-curve key, so every signature that counts comes from a hash-based owner. No module is enabled.`
          : `${needs(v)} Only ${curveOwners(reach, v.unknown > 0)}, fewer than ${v.threshold}, so every set of ${v.threshold} signatures includes a hash-based owner. No module is enabled.`,
        'An attacker able to derive private keys from public keys couldn’t reach the threshold with elliptic-curve keys alone. This covers who can sign for the Safe, nothing more: see what the check couldn’t see below.',
      )
      break
    }
    case 'cannot-tell':
      for (const reason of v.reasons) {
        if (reason === 'unofficial-safe') {
          const which = !r.official.proxy && !r.official.singleton ? 'its proxy and its singleton are' : !r.official.proxy ? 'its proxy is' : 'its singleton is'
          out.push(`This contract answers like a Safe, but ${which} not among Safe’s official contracts on this network, so its owners and threshold may not mean what they mean in a Safe. The check stops there.`)
        } else if (reason === 'no-threshold') {
          out.push('Its threshold is 0: the Safe was never set up.')
        } else if (reason === 'unknown-owners') {
          const vulnerable = v.vulnerable === 0 ? 'No owner is known to sign with an elliptic-curve key' : `${curveOwners(v.vulnerable)}, fewer than ${v.threshold}`
          out.push(
            `${needs(v)} ${vulnerable}, but this check can’t classify ${plural(v.unknown, 'owner')}. If ${v.unknown === 1 ? 'it' : 'they'} can be signed for with elliptic-curve keys, the threshold could be reached that way; if not, it couldn’t.`,
          )
        } else if (reason === 'modules') {
          out.push(`${plural(v.modules, 'module')} ${isAre(v.modules)} enabled. A module can move funds without the owners’ signatures, and this check doesn’t analyse modules.`)
        }
      }
      break
  }
  return out
}

export function rotationTitle(kind: RotationKind): string {
  switch (kind) {
    case 'rotating':
      return 'Rotates its keys'
    case 'replaced':
      return 'Keys replaced, not rotated'
    case 'reusing':
      return 'Reuses its keys'
    case 'unused':
      return 'No key has signed yet'
    case 'no-keys':
      return 'No plain keys to rotate'
    case 'unknown':
      return 'Can’t tell'
  }
}

/** What each state means, for a legend; the three a reader meets most. */
export const ROTATION_LEGEND: readonly RotationKind[] = ['rotating', 'replaced', 'reusing']

export function rotationMeaning(kind: RotationKind): string {
  switch (kind) {
    case 'rotating':
      return 'No owner is exposed, and the latest transactions each removed the owners that signed them, in the same transaction. A key signs once and is an owner no longer.'
    case 'replaced':
      return 'No owner is exposed, because exposed owners were removed. But they stayed owners for a time after signing, or only the latest transaction removed its signers.'
    case 'reusing':
      return 'An owner whose public key is known is still an owner.'
    case 'unused':
      return 'No owner is exposed, and no executed transaction with a key signature was found.'
    case 'no-keys':
      return 'No owner is a plain key, so there is no key to replace.'
    case 'unknown':
      return 'The signing history couldn’t be read, or the contract isn’t one of Safe’s official ones.'
  }
}

/** The Safe's rotation state in a few sentences. */
export function rotationText(r: SafeReport): string {
  const { kind, exposedOwners: e, signed, streak, complete } = r.rotation
  const s = streak ?? 0
  const latest = (n: number) => (n === 1 ? 'The latest transaction with key signatures removed the owners that signed it' : `The latest ${n} transactions with key signatures each removed the owners that signed them`)
  switch (kind) {
    case 'rotating': {
      const window = 'From the moment an owner signs until the transaction is included, its public key is known while it can still sign; replacing it doesn’t close that window.'
      if (s !== signed) return `${latest(s)}. Before that, signers stayed owners after they had signed. No key that has signed for this Safe is an owner today. ${window}`
      const all = !complete
        ? `${latest(s)}; older transactions weren’t read.`
        : s === 1
          ? 'The one transaction this Safe has executed with key signatures removed the owners that signed it.'
          : `All ${s} transactions this Safe has executed with key signatures removed the owners that signed them.`
      return `${all} No key that has signed for this Safe is an owner today. ${window}`
    }
    case 'replaced':
      return s === 0
        ? 'No owner is known to be exposed today, but the latest transaction with key signatures didn’t remove its signers itself: they were removed later, or in another way. Until then their public keys were known while they could still sign.'
        : `${latest(1)}, and no owner is known to be exposed today. The transactions before it left their signers as owners. The next signature exposes a key again, unless that transaction also removes its signers.`
    case 'reusing': {
      const still = `${plural(e, 'owner')} whose public key is known ${e === 1 ? 'is still an owner' : 'are still owners'} of this Safe.`
      // a protected Safe: the exposed key matters less, and the sentence says why
      const reach = r.verdict?.kind === 'protected' ? ` ${e === 1 ? 'It' : 'They'} can’t reach the threshold without a hash-based owner.` : ''
      return `${still}${reach}${s > 0 ? ` ${latest(s)}.` : ''}`
    }
    case 'unused':
      return 'No owner is known to be exposed, and Safe’s Transaction Service lists no executed transaction of this Safe with a key signature. There is no signing history to judge yet.'
    case 'no-keys':
      return 'None of its owners is a plain key, so there is no key to replace.'
    case 'unknown':
      return r.official.proxy && r.official.singleton
        ? 'The Safe’s signing history at Safe’s Transaction Service couldn’t be read, so the check can’t say whether this Safe replaces the owners that sign.'
        : 'This contract isn’t made of Safe’s official contracts, so the check doesn’t judge its signing history.'
  }
}

export function ownerKind(f: OwnerFacts): string {
  switch (f.kind) {
    case 'key':
      return 'Key (ECDSA)'
    case 'delegated-key':
      return 'Key (ECDSA) with EIP-7702 delegation'
    case 'winterlock':
      return 'Winterlock owner'
    case 'combined':
      return 'Winterlock combined owner'
    case 'admin':
      return 'Winterlock AdminOwner'
    case 'standard':
      return 'Standard owner (SphincsOwnerAccount)'
    case 'passkey':
      return 'Passkey signer (P-256)'
    case 'passkey-shared':
      return 'Shared passkey signer (P-256)'
    case 'safe':
      return `Safe, ${f.report.threshold} of ${f.report.owners.length}`
    case 'cycle':
      return 'Safe'
    case 'not-read':
      return 'Safe'
    case 'contract':
      return 'Contract'
    case 'unread':
      return 'Not read'
  }
}

/** Why the owner has its class. */
export function ownerEvidence(f: OwnerFacts, chainId: number): string {
  const chain = chainById(chainId)?.name ?? `chain ${chainId}`
  switch (f.kind) {
    case 'key': {
      const parts: string[] = []
      if (f.published) parts.push(`Its private key is published, as one of ${f.published}: anyone can sign for it.`)
      if (f.nonce > 0) parts.push(`Has sent ${plural(f.nonce, 'transaction')} on ${chain}: its public key can be computed from any of them.`)
      const n = f.signatures ? exposingCount(f.signatures.byType) : 0
      const ex = f.signatures?.example
      if (n > 0 && ex) {
        const what = ex.source === 'transaction' ? `transaction${ex.nonce !== undefined ? ` at nonce ${ex.nonce}` : ''}${ex.executed ? ', executed' : ', queued'}` : 'message'
        const shows = ex.signatureType === 'SECP256R1' ? 'which includes its public key' : 'from which its public key can be computed'
        parts.push(`Safe’s Transaction Service holds ${plural(n, 'signature')} by it for this Safe (one on a ${what}), ${shows}.`)
      }
      if (f.nonce === 0 && n === 0) {
        parts.push(`Has sent no transaction on ${chain}.`)
        if (f.signatures === null) parts.push('Safe’s Transaction Service couldn’t be read, so its signatures there weren’t checked.')
        else if (f.signatures) parts.push('Safe’s Transaction Service holds no signature by it for this Safe.')
        parts.push('No code at this address: a plain key, or a contract not deployed yet.')
      }
      return parts.join(' ')
    }
    case 'delegated-key':
      return `A key with an EIP-7702 delegation to ${f.delegate}${nameOf(f.delegate) ? ` (${nameOf(f.delegate)})` : ''}. Signing the delegation made its public key known, and the key can still sign on its own.${f.published ? ` Its private key is published, as one of ${f.published}: anyone can sign for it.` : ''}`
    case 'winterlock': {
      const which =
        f.version === 3
          ? ` for ${f.keyType} keys`
          : f.version === 2
            ? ' (the version before December 2026)'
            : ' (the earlier version, without device keys)'
      return `Its code is a Winterlock owner v${f.version} of the pinned implementation${which}, with member key ${f.memberKey.slice(0, 10)}…; it signs with hash-based keys only.`
    }
    case 'combined':
      return combinedEvidence(f)
    case 'admin':
      return adminEvidence(f)
    case 'standard': {
      const what = `Its code is the SPHINCS- project’s standard owner, SphincsOwnerAccount (${f.build === 'winterlock' ? 'Winterlock’s build' : 'the project’s own build'}), with key ${f.key.slice(0, 10)}…`
      if (!f.verifierKind) return `${what}. The verifier it calls, ${f.verifier}, isn’t one this check knows, so the check can’t tell what its signatures rest on.`
      if (!/^0x0{40}$/.test(f.frameModule))
        return `${what}, checked by a known verifier. It also has a frame module, ${f.frameModule}, through which EIP-8141 transactions can sign for it, and this check doesn’t analyse that module.`
      return `${what}: it signs only with that hash-based key, which its verifier (${f.verifierKind.name}, a ${f.verifierKind.scheme} verifier) checks, and it has no frame module.`
    }
    case 'passkey':
      return `Safe’s passkey signer (${f.factoryVersion}): its P-256 public key is stored on-chain, in the contract’s code. P-256 is an elliptic curve, as open to this attack as ECDSA’s.`
    case 'passkey-shared':
      return f.configured
        ? 'Safe’s shared passkey signer, set up for this Safe: its P-256 public key is stored on-chain, in the Safe’s storage. P-256 is an elliptic curve, as open to this attack as ECDSA’s.'
        : 'Safe’s shared passkey signer, with no key set up for this Safe: it can’t sign until a Safe transaction sets one.'
    case 'safe': {
      const r = f.report
      return `A Safe${r.version ? ` ${r.version}` : ''} that needs ${r.threshold} of its ${plural(r.owners.length, 'owner')}. Read in turn, its own verdict is “${verdictTitle(r.verdict.kind)}”, and it counts here as “${classLabel(nestedClass(r.verdict.kind))}”.`
    }
    case 'cycle':
      return 'A Safe already on the path being checked: Safes that own each other. Not read again, so it counts as “Can’t tell”.'
    case 'not-read':
      return f.why === 'depth' ? 'A Safe nested deeper than the check follows. Not read.' : 'A Safe past the number of Safes the check reads. Not read.'
    case 'contract':
      return `A contract this check doesn’t recognise (${f.size} bytes of code).`
    case 'unread':
      return `The RPC endpoint didn’t answer for this owner (${f.error}).`
  }
}

// a fact, not an instruction: nearly every key has sent transactions, and the check doesn't say
// how close an attack is
const MOVE = 'What would change this: holding the funds at an address whose key has never signed. That key’s public key stays unknown until it signs. This check doesn’t say whether that is needed today.'

/** The answer for an address that isn't a Safe, in a few sentences; its title is the class's label. */
export function accountText(r: AccountReport): string[] {
  const chain = chainById(r.chainId)?.name ?? `chain ${r.chainId}`
  const f = r.facts
  switch (f.kind) {
    case 'key':
      if (f.published)
        return [
          `This address is a key (ECDSA) whose private key is published, as one of ${f.published}. Anyone can sign for it: that needs no attack on elliptic curves.`,
          MOVE,
        ]
      if (f.nonce > 0)
        return [
          `This address is a key (ECDSA), the kind almost every wallet signs with. It has sent ${plural(f.nonce, 'transaction')} on ${chain}, and its public key can be computed from any of them: an attacker able to derive private keys from public keys could sign for it.`,
          MOVE,
        ]
      return [
        `This address has no code and has sent no transaction on ${chain}. If it is a Safe or another smart account, it isn’t deployed on ${chain}: choose its network. If it is a key (ECDSA), the kind almost every wallet signs with, ${chain} doesn’t show its public key.`,
        'The key’s public key is still known if it ever signed elsewhere: a transaction on another network, a signed message or permit, a Safe confirmation. The first time it signs, it is exposed.',
      ]
    case 'delegated-key':
      return [
        `This address is a key (ECDSA) with an EIP-7702 delegation to ${f.delegate}${nameOf(f.delegate) ? ` (${nameOf(f.delegate)})` : ''}. Signing the delegation made its public key known, and the key can still sign for the address on its own, whatever the delegate’s code allows.${f.published ? ` Its private key is published, as one of ${f.published}: anyone can sign for it.` : ''}`,
        MOVE,
      ]
    case 'winterlock':
    case 'combined':
    case 'admin':
    case 'standard':
    case 'passkey':
    case 'passkey-shared': {
      // a standard owner with a frame module is an account of its own where EIP-8141 is live
      const ownerOnly = f.kind !== 'standard' || /^0x0{40}$/.test(f.frameModule)
      return [`${ownerOnly ? 'This address is made to be one of a Safe’s owners, not a wallet of its own. ' : ''}${ownerEvidence(f, r.chainId)}`]
    }
    case 'contract':
      return [`This address is a contract this check doesn’t recognise (${f.size} bytes of code): a smart account other than Safe, or another contract. Who can sign for it depends on that code, which the check doesn’t read.`]
    case 'unread':
      return [`The RPC endpoint didn’t answer for this address (${f.error}). Try again, or set another RPC endpoint for this network.`]
    default:
      return [ownerEvidence(f, r.chainId)]
  }
}

/** What the check couldn't see, for an address that isn't a Safe. */
export function accountScopeNotes(r: AccountReport): string[] {
  const chain = chainById(r.chainId)?.name ?? `chain ${r.chainId}`
  if (r.facts.kind === 'key' || r.facts.kind === 'delegated-key')
    return [
      `It looks for signatures in one place only: transactions sent on ${chain}. A key has the same address on every network, so a key that signed on another network or off-chain (a sign-in, a permit, a Safe confirmation) is exposed even when nothing here shows it.`,
      'It covers who can sign for this address, and nothing else: not token approvals it has given to other contracts.',
    ]
  return ['It reads Safes, keys and the Safe owners it recognises. Who can sign for another contract depends on its code, which the check doesn’t read.']
}

/** What would change the verdict, in sentences. */
export function changeText(c: Change, v: Verdict): string {
  switch (c.type) {
    case 'replace-owners': {
      const who = v.unknown === 0 ? 'elliptic-curve' : v.vulnerable === 0 ? 'unclassified' : 'elliptic-curve or unclassified'
      const which = c.of === 1 ? `this ${who} owner` : c.count === c.of ? `all ${c.of} of these ${who} owners` : `${c.count} of these ${c.of} ${who} owners`
      return `With ${which} hash-based instead, the threshold of ${v.threshold} could no longer be reached without a hash-based owner.`
    }
    case 'raise-threshold':
      return `Or, with the owners as they are, a threshold of ${c.to} of ${c.owners} would need a hash-based owner’s signature on every transaction.`
    case 'modules':
      return `The ${c.count === 1 ? 'module would need' : `${c.count} modules would need`} removing, or checking by other means: this check doesn’t analyse what a module can do.`
    case 'more-exposed':
      return `${c.exposed === 0 ? 'None' : c.exposed} of the ${v.threshold} keys needed ${c.exposed === 1 ? 'is' : 'are'} known to be exposed today; ${c.more} more would make this Safe Exposed.`
    case 'margin': {
      const parts = [`${plural(c.addOwners, 'more elliptic-curve owner', 'more elliptic-curve owners')}`]
      if (c.threshold >= 1) parts.push(`a threshold of ${c.threshold} or lower`)
      parts.push('or an enabled module')
      return `It would no longer be protected with ${parts.length === 3 ? `${parts[0]}, ${parts[1]} ${parts[2]}` : `${parts[0]} ${parts[1]}`}.`
    }
    case 'official-safe':
      return 'This check reads only Safes made of Safe’s official contracts.'
  }
}

export function limitText(l: Limit): string {
  switch (l.type) {
    case 'service-cap':
      return `Safe’s Transaction Service holds ${plural(l.total, l.list === 'transactions' ? 'transaction' : 'message')} for ${shortAddress(l.safe)}; the check read ${l.read} (${plural(l.pages, 'page')} of ${l.pageSize}). Signatures on the rest weren’t checked.`
    case 'service-unavailable':
      if (l.detail === 'not asked') return `Safe’s Transaction Service wasn’t asked about ${shortAddress(l.safe)}, so signatures there weren’t checked.`
      return l.reason === 'not-indexed'
        ? `Safe’s Transaction Service has no record of ${shortAddress(l.safe)}, so signatures there weren’t checked.`
        : l.reason === 'rate-limited'
          ? `Safe’s Transaction Service turned down further requests (too many) while reading ${shortAddress(l.safe)}, so its signatures there weren’t all checked. Try again in a minute.`
          : `Safe’s Transaction Service couldn’t be read for ${shortAddress(l.safe)} (${l.detail}), so signatures there weren’t checked.`
    case 'depth':
      return `${shortAddress(l.owner)}, a Safe that owns ${shortAddress(l.safe)}, is nested deeper than the ${l.maxDepth} levels the check follows. It wasn’t read.`
    case 'safes-cap':
      return `${shortAddress(l.owner)}, a Safe that owns ${shortAddress(l.safe)}, wasn’t read: the check reads at most ${l.maxSafes} Safes.`
    case 'cycle':
      return `${shortAddress(l.owner)} owns ${shortAddress(l.safe)} and is already on the path: Safes that own each other. It counts as “Can’t tell”.`
    case 'modules-page':
      return `${shortAddress(l.safe)} has more than ${l.shown} modules; the check listed the first ${l.shown}.`
  }
}

/** What the check never covers, whatever the Safe; without a chain, in general terms. */
export function scopeNotes(chainId?: number): string[] {
  const chain = chainId === undefined ? 'the Safe’s network' : (chainById(chainId)?.name ?? `chain ${chainId}`)
  return [
    'It covers who can sign for this Safe, and nothing else: not what its modules, guard or fallback handler can do, nor token approvals the Safe has given to other contracts.',
    `It looks for signatures in two places only: transactions sent on ${chain}, and this Safe’s transactions and messages at Safe’s Transaction Service. A key has the same address on every network, so a key that signed on another network, for another Safe or off-chain (a sign-in, a permit) is exposed even when nothing here shows it.`,
    'It takes Safe’s Transaction Service at its word: it doesn’t verify the signatures the service lists.',
  ]
}

/** A token amount in its own units, without trailing zeros. */
export function amount(value: bigint, decimals: number, max = 6): string {
  const [i, f = ''] = formatUnits(value, decimals).split('.')
  const int = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const frac = f.slice(0, max).replace(/0+$/, '')
  if (!frac && f.length > 0 && /[1-9]/.test(f) && i === '0') return `less than 0.${'0'.repeat(max - 1)}1`
  return frac ? `${int}.${frac}` : int
}

// --- the short forms: one sentence for the answer, one line per finding (DESIGN.md) ---

/** The answer for a Safe in one sentence; verdictText has the full reasoning. */
export function verdictLine(r: SafeReport): string {
  const v = r.verdict
  const needs = v.owners === 1 ? 'This Safe has one owner' : v.threshold === v.owners ? `This Safe needs all ${v.owners} of its owners` : `This Safe needs ${v.threshold} of its ${v.owners} owners`
  switch (v.kind) {
    case 'exposed':
      if (v.owners === 1) return `${needs}, and its public key is known.`
      return `${needs}, and ${v.exposed === 1 ? '1 owner’s public key is' : `${v.exposed} owners’ public keys are`} known: enough to reach the threshold.`
    case 'exposed-as-owners-sign':
      return `${needs}. Its elliptic-curve owners can reach that alone, and each one’s public key becomes known when it signs.`
    case 'protected':
      if (v.owners === 1) return `${needs}, and it is hash-based.`
      return `${needs}, and every set of owners that reaches the threshold includes a hash-based owner.`
    case 'cannot-tell': {
      const reason = v.reasons[0]
      if (reason === 'unofficial-safe') return 'This contract answers like a Safe, but isn’t made of Safe’s official contracts.'
      if (reason === 'no-threshold') return 'Its threshold is 0: the Safe was never set up.'
      if (reason === 'unknown-owners') return `${needs}, and the check can’t classify ${plural(v.unknown, 'owner')} that could make the difference.`
      return `${plural(v.modules, 'module')} ${isAre(v.modules)} enabled, which can act without the owners.`
    }
  }
}

/** The answer for an address that isn't a Safe, in one sentence; accountText has the rest. */
export function accountLine(r: AccountReport): string {
  const chain = chainById(r.chainId)?.name ?? `chain ${r.chainId}`
  const f = r.facts
  switch (f.kind) {
    case 'key':
      if (f.published) return 'One elliptic-curve key signs for this account, and its private key is published: anyone can sign for it.'
      return f.nonce > 0
        ? 'One elliptic-curve key signs for this account, and its public key is known.'
        : `No code and no transaction on ${chain}: a key that hasn’t signed here, or an account not deployed on ${chain}.`
    case 'delegated-key':
      if (f.published) return 'One elliptic-curve key signs for this account and its private key is published: anyone can sign for it. An EIP-7702 delegation adds its delegate’s code.'
      return 'One elliptic-curve key signs for this account and its public key is known; an EIP-7702 delegation adds its delegate’s code.'
    case 'winterlock':
      return 'A Winterlock owner: a Safe owner that signs with hash-based keys only.'
    case 'combined':
      return r.class === 'hash-based' ? 'A Winterlock combined owner: a Safe owner that signs with hash-based keys only.' : 'A Winterlock combined owner with a verifier or checker the check can’t judge.'
    case 'admin':
      return r.class === 'hash-based' ? 'A Winterlock AdminOwner: a Safe owner that signs with hash-based keys only.' : 'A Winterlock AdminOwner with a verifier the check can’t judge.'
    case 'standard':
      return r.class === 'hash-based' ? 'A standard owner: a Safe owner that signs with one hash-based key.' : 'A standard owner whose verifier or frame module the check can’t judge.'
    case 'passkey':
      return 'A passkey signer: its elliptic-curve public key is stored on the chain.'
    case 'passkey-shared':
      return f.configured ? 'A shared passkey signer: its elliptic-curve public key is stored on the chain.' : 'A shared passkey signer with no key set up: it can’t sign until one is.'
    case 'contract':
      return 'A contract the check doesn’t recognise: who can sign for it depends on its code.'
    case 'unread':
      return 'The RPC endpoint didn’t answer for this address.'
    default:
      return ownerEvidence(f, r.chainId)
  }
}

export function findingTitle(id: FindingId): string {
  switch (id) {
    case 'private-key-known':
      return 'Private key known'
    case 'signed-on-chain':
      return 'Signed on the chain'
    case 'signed-in-public':
      return 'Signed in public, off the chain'
    case 'written-in':
      return 'Written in at setup'
    case 'same-key':
      return 'Same key elsewhere'
    case 'another-way-in':
      return 'Another way in'
  }
}

/** "1 owner has", "3 owners, 2 of them in nested Safes, have". */
function owners(items: Finding['items'], has: [string, string]): string {
  const k = items.length
  const nested = items.filter((i) => i.via.length > 0).length
  const where = nested === 0 ? '' : nested === k ? (k === 1 ? ' of a nested Safe' : ' of nested Safes') : `, ${nested} of them in nested Safes,`
  return `${plural(k, 'owner')}${where} ${k === 1 ? has[0] : has[1]}`
}

/** A finding in one line. `top` is what was looked up: a Safe, or another address. */
export function findingLine(f: Finding, chainId: number, top: 'safe' | 'account'): string {
  const chain = chainById(chainId)?.name ?? `chain ${chainId}`
  const items = f.items
  switch (f.id) {
    case 'private-key-known': {
      const lists = [...new Set(items.map((i) => i.source).filter(Boolean))].join('; ')
      if (top === 'account') return `Its private key is published, as one of ${lists}: anyone can sign for it.`
      return `${items.length === 1 ? '1 owner’s private key is' : `${items.length} owners’ private keys are`} published, as one of ${lists}: anyone can sign for ${items.length === 1 ? 'it' : 'them'}.`
    }
    case 'signed-on-chain':
      if (top === 'account') return `${plural(items[0].count ?? 0, 'transaction')} sent on ${chain}; its public key can be computed from any of them.`
      return `${owners(items, ['has', 'have'])} sent transactions on ${chain}; ${items.length === 1 ? 'its public key' : 'their public keys'} can be computed from them.`
    case 'signed-in-public':
      return `${owners(items, ['has', 'have'])} signed for this Safe at Safe’s Transaction Service, where anyone can read the signatures.`
    case 'written-in':
      if (top === 'account') return 'Its elliptic-curve public key is stored on the chain.'
      return `${owners(items, ['is a passkey', 'are passkeys'])}: ${items.length === 1 ? 'its elliptic-curve public key is' : 'their elliptic-curve public keys are'} stored on the chain.`
    case 'same-key': {
      const n = items[0]?.count ?? items.length
      return `It is also an owner of ${plural(n, 'Safe')} on ${chain}, by Safe’s Transaction Service. Whatever is known of its public key is known there too.`
    }
    case 'another-way-in': {
      const parts: string[] = []
      const of = (w: string) => items.filter((i) => i.way === w)
      const modules = of('modules').reduce((n, i) => n + (i.count ?? 0), 0)
      if (modules > 0) parts.push(`${plural(modules, 'module')} ${isAre(modules)} enabled, and the check doesn’t analyse what ${modules === 1 ? 'it' : 'they'} can do.`)
      if (of('unofficial-safe').length > 0) parts.push(of('unofficial-safe').some((i) => i.via.length > 0) ? 'A nested Safe isn’t made of Safe’s official contracts.' : 'It isn’t made of Safe’s official contracts.')
      const unknown = of('unknown-signer').length
      if (unknown > 0) parts.push(top === 'account' ? 'Its code isn’t one the check recognises.' : `${plural(unknown, 'owner')} ${unknown === 1 ? 'is a contract' : 'are contracts'} the check doesn’t recognise or couldn’t read.`)
      if (of('delegation').length > 0) parts.push('An EIP-7702 delegation runs its delegate’s code for the key.')
      if (of('unknown-verifier').length > 0) parts.push('Its verifier isn’t one the check knows.')
      if (of('checker').length > 0) parts.push('A checker can answer for its main key, and the check doesn’t analyse it.')
      if (of('frame-module').length > 0) parts.push('A frame module can sign for it through EIP-8141 transactions.')
      return parts.join(' ')
    }
  }
}

// --- the signing picture's labels (DESIGN.md: no "ECDSA" outside the evidence) ---

/** What the address looked up is, for the result's heading. */
export function accountKind(f: OwnerFacts): string {
  switch (f.kind) {
    case 'key':
      return f.nonce > 0 ? 'Key account' : 'Address with no code'
    case 'delegated-key':
      return 'Key account with a delegation'
    case 'winterlock':
      return `Winterlock owner v${f.version}`
    case 'combined':
      return 'Winterlock combined owner'
    case 'admin':
      return 'Winterlock AdminOwner'
    case 'standard':
      return 'Standard owner'
    case 'passkey':
      return 'Passkey signer'
    case 'passkey-shared':
      return 'Shared passkey signer'
    case 'safe':
      return 'Safe'
    case 'cycle':
    case 'not-read':
      return 'Safe, not read'
    case 'contract':
      return 'Contract'
    case 'unread':
      return 'Address, not read'
  }
}

/** A signer in the picture: what it is. */
export function signerKind(f: OwnerFacts): string {
  switch (f.kind) {
    case 'key':
      return 'Key'
    case 'delegated-key':
      return 'Key with a delegation'
    case 'safe':
      return `Safe, ${f.report.threshold} of ${f.report.owners.length}`
    default:
      return accountKind(f)
  }
}

/** A signer in the picture: the one fact that decides its signal. */
export function signerNote(f: OwnerFacts, chainId: number): string {
  const chain = chainById(chainId)?.name ?? `chain ${chainId}`
  switch (f.kind) {
    case 'key': {
      if (f.published) return `Private key published, as one of ${f.published}`
      if (f.nonce > 0) return `Sent ${plural(f.nonce, 'transaction')} on ${chain}`
      const n = f.signatures ? exposingCount(f.signatures.byType) : 0
      if (n > 0) return `Signed at Safe’s Transaction Service`
      if (f.signatures === null) return `No transaction on ${chain}; Safe’s Transaction Service couldn’t be read`
      return `No signature found on ${chain}`
    }
    case 'delegated-key':
      return f.published ? `Private key published, as one of ${f.published}` : `Signed its delegation on ${chain}`
    case 'winterlock':
      return `Signs with hash-based keys (${f.keyType})`
    case 'combined':
      return combinedHashBased(f) ? `Signs with hash-based keys (${combinedSchemes(f)})` : 'A verifier or checker can’t be judged'
    case 'admin':
      return adminHashBased(f) ? `Signs with hash-based keys (${adminSchemes(f)})` : 'A verifier can’t be judged'
    case 'standard':
      return f.verifierKind && /^0x0{40}$/.test(f.frameModule) ? `Signs with one hash-based key (${f.verifierKind.scheme})` : 'Its verifier or frame module can’t be judged'
    case 'passkey':
      return 'Its public key is stored on the chain'
    case 'passkey-shared':
      return f.configured ? 'Its public key is stored on the chain' : 'No key set up for this Safe'
    case 'safe':
      return `Its own answer: ${verdictTitle(f.report.verdict.kind)}`
    case 'cycle':
      return 'Already on the path: not read again'
    case 'not-read':
      return f.why === 'depth' ? 'Nested deeper than the check follows' : 'Past the number of Safes the check reads'
    case 'contract':
      return `${f.size} bytes of code the check doesn’t recognise`
    case 'unread':
      return 'The RPC endpoint didn’t answer'
  }
}

/** The key below the line: which kind, or null when the signer is a contract with signers of its own or code the check can't read. */
export function keyKind(f: OwnerFacts): { glyph: 'ec' | 'hash'; label: string } | null {
  switch (f.kind) {
    case 'key':
    case 'delegated-key':
      return { glyph: 'ec', label: 'Elliptic-curve key' }
    case 'passkey':
    case 'passkey-shared':
      return f.kind === 'passkey-shared' && !f.configured ? null : { glyph: 'ec', label: 'Passkey, elliptic-curve' }
    case 'winterlock':
      return { glyph: 'hash', label: 'Hash-based keys' }
    case 'combined':
      return combinedHashBased(f) ? { glyph: 'hash', label: 'Hash-based keys' } : null
    case 'admin':
      return adminHashBased(f) ? { glyph: 'hash', label: 'Hash-based keys' } : null
    case 'standard':
      return f.verifierKind ? { glyph: 'hash', label: 'Hash-based key' } : null
    default:
      return null
  }
}
