// The shapes the check reads into and reports. Plain data, no DOM: another checker can render
// them its own way, or use explain.ts for this check's sentences.

import type { Address, Hex } from 'viem'
import type { Token } from './chains'

/** A signature by an owner that Safe's Transaction Service holds for this Safe. */
export interface SignatureSeen {
  source: 'transaction' | 'message'
  /** The service's signatureType: EOA, ETH_SIGN, SECP256R1, CONTRACT_SIGNATURE or APPROVED_HASH. */
  signatureType: string
  /** The SafeTx hash or the message hash. */
  hash: Hex
  nonce?: number
  executed?: boolean
}

/** One owner's signatures at the service, by signature type. */
export interface OwnerSignatures {
  byType: Record<string, number>
  /** The first one found whose type shows the public key (see EXPOSING_TYPES). */
  example?: SignatureSeen
}

/** A key of a combined owner: the verifier it names, which `verifierKind` describes when the check
 * knows it (null otherwise), the key, and its generation. */
export interface CombinedKey {
  verifier: Address
  verifierKind: { name: string; scheme: 'leanSphincs' | 'leanSphincs-f' } | null
  key: Hex
  generation: number
}

/** A key of an AdminOwner: the verifier it names, which `verifierKind` describes when the check
 * knows it (null otherwise), and the key. */
export interface AdminKey {
  verifier: Address
  verifierKind: { name: string; scheme: 'leanSphincs' | 'leanSphincs-f' } | null
  key: Hex
}

/** What the check found about an owner, before it is classified. */
export type OwnerFacts =
  /** No code: an ECDSA key (or a contract not deployed yet). `signatures` is undefined when the
   * service wasn't read, null when it couldn't be. `published`: its private key is published, in
   * the list of that name (devkeys.ts). */
  | { kind: 'key'; nonce: number; signatures?: OwnerSignatures | null; published?: string }
  /** An EOA with an EIP-7702 delegation: still an ECDSA key, and it signed the delegation. */
  | { kind: 'delegated-key'; nonce: number; delegate: Address; published?: string }
  /** A Winterlock owner: owner v3 (either stateless key type), or the earlier owners v2 and v1. */
  | { kind: 'winterlock'; version: 1 | 2 | 3; keyType: 'leanSphincs' | 'leanSphincs-f'; memberKey: Hex }
  /** A combined owner (combined.ts): the implementation of its build and the WOTS verifier that
   * implementation pins; its main key now, which an update may have replaced, with the checker it
   * names for claims (zero when none) and its count of updates; and its active device keys (devices
   * 1 to 3). Each key's `verifierKind` names its verifier when the check knows it. */
  | {
      kind: 'combined'
      implementation: Address
      wotsVerifier: string
      main: CombinedKey & { checker: Address; updates: number }
      devices: (CombinedKey & { device: number })[]
    }
  /** An AdminOwner (admin.ts): the proxy's target, AdminOwner's code, and the WOTS verifier that code
   * pins; its admin key now, with the count of admin operations applied; and its filled device slots
   * (1 to 3), each with its setting, the number of the operation that filled it. Each key's
   * `verifierKind` names its verifier when the check knows it. */
  | {
      kind: 'admin'
      code: Address
      wotsVerifier: string
      admin: AdminKey & { operations: number }
      slots: (AdminKey & { slot: number; setting: number })[]
    }
  /** The standard owner, SphincsOwnerAccount of SPHINCs- (standard.ts): a stateless key checked by
   * the verifier it names, which is `verifierKind` when its code is a known leanSphincs verifier's
   * (null otherwise), and a frame module (zero when there is none). */
  | {
      kind: 'standard'
      build: 'winterlock' | 'upstream'
      key: Hex
      verifier: Address
      verifierKind: { name: string; scheme: 'leanSphincs' | 'leanSphincs-f' } | null
      frameModule: Address
    }
  /** Safe's passkey signer: a P-256 key whose public key (x, y) is in the contract's code. */
  | { kind: 'passkey'; factoryVersion: string; x: bigint; y: bigint }
  /** Safe's shared passkey signer: the P-256 public key is in the Safe's storage, if configured. */
  | { kind: 'passkey-shared'; configured: boolean; x: bigint; y: bigint }
  | { kind: 'safe'; report: SafeReport }
  /** A Safe already on the path from the looked-up Safe: not read again. */
  | { kind: 'cycle' }
  /** A Safe nested deeper than the depth limit, or past the cap on Safes read. */
  | { kind: 'not-read'; why: 'depth' | 'safes-cap' }
  | { kind: 'contract'; size: number; codeHash: Hex }
  /** The RPC didn't answer for this owner. */
  | { kind: 'unread'; error: string }

export type OwnerClass = 'exposed' | 'not-known' | 'hash-based' | 'unknown'

export interface OwnerReport {
  address: Address
  facts: OwnerFacts
  class: OwnerClass
}

export type VerdictKind = 'exposed' | 'exposed-as-owners-sign' | 'protected' | 'cannot-tell'

export type CannotTellReason =
  /** The proxy or the singleton isn't one of Safe's official contracts. */
  | 'unofficial-safe'
  /** The threshold is 0: the Safe was never set up. */
  | 'no-threshold'
  /** Elliptic-curve owners plus owners this check couldn't classify reach the threshold. */
  | 'unknown-owners'
  /** A module can act without the owners; this version doesn't analyse modules. */
  | 'modules'

export interface Verdict {
  kind: VerdictKind
  threshold: number
  owners: number
  exposed: number
  /** Elliptic-curve owners (their signatures rest on elliptic curves): exposed plus not known to be exposed. */
  vulnerable: number
  unknown: number
  hashBased: number
  /** Why the answer is "can't tell"; empty otherwise. */
  reasons: CannotTellReason[]
  /** Enabled modules, counted for every verdict (a verdict of exposed stands with them). */
  modules: number
}

/** What would change the verdict, as facts; explain.ts words them. */
export type Change =
  /** With `count` of these `of` elliptic-curve or unclassified owners hash-based, the
   * threshold could no longer be reached by them alone. */
  | { type: 'replace-owners'; count: number; of: number }
  /** The same with the owners as they are and a threshold of `to` of `owners`. */
  | { type: 'raise-threshold'; to: number; owners: number }
  /** The modules would need removing, or checking by other means. */
  | { type: 'modules'; count: number }
  /** Exposed as owners sign: `more` further exposed keys would reach the threshold. */
  | { type: 'more-exposed'; exposed: number; more: number }
  /** Protected: what would undo it. */
  | { type: 'margin'; addOwners: number; threshold: number }
  /** The check reads only Safes on Safe's official contracts. */
  | { type: 'official-safe' }

export type Limit =
  | { type: 'service-cap'; safe: Address; list: 'transactions' | 'messages'; read: number; total: number; pages: number; pageSize: number }
  | { type: 'service-unavailable'; safe: Address; reason: 'not-indexed' | 'rate-limited' | 'failed'; detail: string }
  | { type: 'depth'; safe: Address; owner: Address; maxDepth: number }
  | { type: 'safes-cap'; safe: Address; owner: Address; maxSafes: number }
  | { type: 'cycle'; safe: Address; owner: Address }
  | { type: 'modules-page'; safe: Address; shown: number }

/** An executed transaction of the Safe that carries at least one key signature, as Safe's
 * Transaction Service lists it. */
export interface SignedTransaction {
  nonce: number
  /** False when the transaction failed inside the Safe: its calls, owner changes included,
   * did not happen. */
  successful: boolean
  /** The owners that signed it with a key (see EXPOSING_TYPES), in lower case. */
  signers: string[]
  /** The owners its calls remove from this Safe (removeOwner, swapOwner, also inside a
   * multiSend), in lower case. */
  removed: string[]
}

/** The Safe's signing history as far as the service was read. */
export interface SigningHistory {
  transactions: SignedTransaction[]
  /** False when the service holds more transactions than were read, or stopped answering. */
  complete: boolean
}

/** Whether a Safe replaces the owners that sign, or keeps them.
 * - rotating: no owner is exposed, and the latest transactions each removed the owners that
 *   signed them.
 * - replaced: no owner is exposed, but that isn't the Safe's habit: only its latest transaction
 *   removed its signers, or they were removed in another way.
 * - reusing: an owner whose public key is known is still an owner.
 * - unused: no owner is exposed, and no executed transaction with a key signature was found.
 * - no-keys: no owner is a plain key, so there is nothing to replace.
 * - unknown: the signing history couldn't be read, or this isn't an official Safe. */
export type RotationKind = 'rotating' | 'replaced' | 'reusing' | 'unused' | 'no-keys' | 'unknown'

export interface Rotation {
  kind: RotationKind
  /** Owners that are plain ECDSA keys, with or without an EIP-7702 delegation. */
  keyOwners: number
  /** Owners of any kind whose public key is known. */
  exposedOwners: number
  /** Executed transactions with a key signature that were read; null when none could be. */
  signed: number | null
  /** How many of the latest of them, in a row, removed every owner that signed them. */
  streak: number | null
  /** False when `signed` and `streak` cover only the latest part of the history. */
  complete: boolean
}

export interface ServiceSummary {
  transactions: { read: number; total: number }
  messages: { read: number; total: number }
  requests: number
  pageSize: number
  maxPages: number
}

export interface Balances {
  native: bigint
  tokens: { token: Token; balance: bigint | null }[]
}

export interface SafeReport {
  chainId: number
  address: Address
  /** The block every chain read was made at. */
  block: bigint
  singleton: Address
  /** The official version, when both the proxy and the singleton are official. */
  version: string | null
  l2: boolean
  official: { proxy: boolean; singleton: boolean }
  threshold: number
  nonce: bigint | null
  owners: OwnerReport[]
  modules: Address[]
  /** False when more modules are enabled than were listed. */
  modulesComplete: boolean
  guard: Address | null
  moduleGuard: Address | null
  fallbackHandler: Address | null
  /** Read for the looked-up Safe only. */
  balances: Balances | null
  verdict: Verdict
  /** Whether the owners that sign are replaced; see RotationKind. */
  rotation: Rotation
  changes: Change[]
  /** This Safe's own limits; nested Safes carry theirs (allLimits collects them). */
  limits: Limit[]
  /** Null when no owner needed the service (every key already shown exposed by the chain). */
  service: ServiceSummary | null
  depth: number
}

/** An address that isn't a Safe, read as one signer, the way a Safe's owner is read: a key, a
 * delegated key, a Winterlock or standard owner, a passkey signer, or a contract the check
 * doesn't recognise. */
/** The Safes Safe's Transaction Service lists with an address among their owners: the service's
 * word, not read on the chain. */
export interface SignsFor {
  safes: { address: Address; threshold: number; owners: number }[]
  /** How many the service lists: more than safes.length past one page. */
  total: number
  /** Set when the service couldn't be read; safes is then empty. */
  error?: { reason: 'not-indexed' | 'rate-limited' | 'failed'; detail: string }
}

export interface AccountReport {
  chainId: number
  address: Address
  /** The block every chain read was made at. */
  block: bigint
  facts: OwnerFacts
  class: OwnerClass
  balances: Balances | null
  /** For a key (delegated or not), when a service was given: the Safes it is an owner of. */
  signsFor?: SignsFor
}

/** What checkAddress found: a Safe, with the whole report, or another address. */
export type AddressReport = { kind: 'safe'; report: SafeReport } | { kind: 'account'; report: AccountReport }
