// What a result found, grouped the way the page links to it (DESIGN.md, "Findings and their
// pages"): how each public key became known, and the ways in the check can't judge. Pure
// functions of a report; explain.ts words them.

import type { Address } from 'viem'
import { adminUnknowns } from './admin'
import { combinedUnknowns } from './combined'
import { exposingCount } from './model'
import type { AccountReport, OwnerFacts, SafeReport } from './types'

export type FindingId = 'private-key-known' | 'signed-on-chain' | 'signed-in-public' | 'written-in' | 'same-key' | 'another-way-in'

/** The findings in the order a result lists them. */
export const FINDING_ORDER: readonly FindingId[] = ['private-key-known', 'signed-on-chain', 'signed-in-public', 'written-in', 'same-key', 'another-way-in']

export type Way =
  /** Modules are enabled on this Safe. */
  | 'modules'
  /** This contract answers like a Safe but isn't made of Safe's official contracts. */
  | 'unofficial-safe'
  /** A signer the check doesn't recognise, couldn't read, or didn't follow. */
  | 'unknown-signer'
  /** A key with an EIP-7702 delegation: the delegate's code runs for it. */
  | 'delegation'
  /** A standard owner with a frame module: EIP-8141 transactions can sign for it. */
  | 'frame-module'
  /** A standard owner whose verifier isn't a known build, or a combined owner's or an AdminOwner's key whose verifier the check doesn't know. */
  | 'unknown-verifier'
  /** A combined owner that names a checker: its answer counts as the main key's signature. */
  | 'checker'

export interface FindingItem {
  /** The signer; for a Safe-wide way in, the Safe; for same-key, a Safe the key is an owner of. */
  address: Address
  /** The Safes between it and the account looked up, outermost first; empty at the top. */
  via: Address[]
  /** signed-on-chain: transactions sent; signed-in-public: signatures at Safe's service; modules: how
   * many; same-key: how many Safes the service lists in all. */
  count?: number
  way?: Way
  /** private-key-known: the list the private key is published in. */
  source?: string
}

export interface Finding {
  id: FindingId
  items: FindingItem[]
}

type Collect = (id: FindingId, item: FindingItem) => void

/** One signer's findings, whether it is a Safe's owner or the address looked up. */
function signerFindings(address: Address, facts: OwnerFacts, via: Address[], add: Collect) {
  switch (facts.kind) {
    case 'key': {
      if (facts.published) add('private-key-known', { address, via, source: facts.published })
      if (facts.nonce > 0) add('signed-on-chain', { address, via, count: facts.nonce })
      else {
        const n = facts.signatures ? exposingCount(facts.signatures.byType) : 0
        if (n > 0) add('signed-in-public', { address, via, count: n })
      }
      break
    }
    case 'delegated-key':
      if (facts.published) add('private-key-known', { address, via, source: facts.published })
      add('signed-on-chain', { address, via, count: facts.nonce })
      add('another-way-in', { address, via, way: 'delegation' })
      break
    case 'passkey':
      add('written-in', { address, via })
      break
    case 'passkey-shared':
      if (facts.configured) add('written-in', { address, via })
      else add('another-way-in', { address, via, way: 'unknown-signer' })
      break
    case 'standard':
      if (!facts.verifierKind) add('another-way-in', { address, via, way: 'unknown-verifier' })
      if (!/^0x0{40}$/.test(facts.frameModule)) add('another-way-in', { address, via, way: 'frame-module' })
      break
    case 'safe':
      safeFindingsInto(facts.report, [...via, address], add)
      break
    case 'combined': {
      const u = combinedUnknowns(facts)
      if (u.verifiers.length > 0) add('another-way-in', { address, via, way: 'unknown-verifier' })
      if (u.checker) add('another-way-in', { address, via, way: 'checker' })
      break
    }
    case 'admin':
      if (adminUnknowns(facts).length > 0) add('another-way-in', { address, via, way: 'unknown-verifier' })
      break
    case 'winterlock':
      break
    case 'cycle':
    case 'not-read':
    case 'contract':
    case 'unread':
      add('another-way-in', { address, via, way: 'unknown-signer' })
      break
  }
}

function safeFindingsInto(r: SafeReport, via: Address[], add: Collect) {
  if (!r.official.proxy || !r.official.singleton) {
    // the check stops at an unofficial Safe: its owners may not mean what they mean in a Safe
    add('another-way-in', { address: r.address, via, way: 'unofficial-safe' })
    return
  }
  for (const o of r.owners) signerFindings(o.address, o.facts, via, add)
  if (r.modules.length > 0) add('another-way-in', { address: r.address, via, way: 'modules', count: r.modules.length })
}

function grouped(fill: (add: Collect) => void): Finding[] {
  const by = new Map<FindingId, FindingItem[]>()
  fill((id, item) => by.set(id, [...(by.get(id) ?? []), item]))
  return FINDING_ORDER.filter((id) => by.has(id)).map((id) => ({ id, items: by.get(id)! }))
}

/** A Safe's findings, its nested Safes' included. */
export function safeFindings(r: SafeReport): Finding[] {
  return grouped((add) => safeFindingsInto(r, [], add))
}

/** The findings for an address that isn't a Safe: a key's include the Safes it is an owner of. */
export function accountFindings(r: AccountReport): Finding[] {
  return grouped((add) => {
    signerFindings(r.address, r.facts, [], add)
    for (const s of r.signsFor?.safes ?? []) add('same-key', { address: s.address, via: [], count: r.signsFor!.total })
  })
}
