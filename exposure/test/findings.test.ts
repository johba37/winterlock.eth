// The findings a result lists (src/lib/findings.ts) and their lines (explain.findingLine).

import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import * as explain from '../src/lib/explain'
import { accountFindings, safeFindings } from '../src/lib/findings'
import { changesFor, classify, verdictOf } from '../src/lib/model'
import type { AccountReport, OwnerFacts, SafeReport } from '../src/lib/types'

const a = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address
const KEY: OwnerFacts = { kind: 'key', nonce: 115 }
const SIGNED_AT_SERVICE: OwnerFacts = { kind: 'key', nonce: 0, signatures: { byType: { EOA: 2, CONTRACT_SIGNATURE: 1 } } }
const QUIET: OwnerFacts = { kind: 'key', nonce: 0, signatures: { byType: {} } }
const KEY_VERIFIER_F = '0x065259C4799A415065184B1e4d622517859A2adf'
const LSF = { name: 'LeanSphincsFVerifier', scheme: 'leanSphincs-f' } as const
const WL: OwnerFacts = {
  kind: 'admin',
  code: '0xa07154557F38ccbd43aB113aEb7A84E355328B11',
  wotsVerifier: 'WotsVerifierD6',
  admin: { verifier: KEY_VERIFIER_F, verifierKind: LSF, key: `0x${'11'.repeat(32)}`, operations: 1 },
  slots: [{ slot: 1, verifier: KEY_VERIFIER_F, verifierKind: LSF, key: `0x${'12'.repeat(32)}`, setting: 1 }],
}
const ZERO = '0x0000000000000000000000000000000000000000'

function safe(address: Address, owners: OwnerFacts[], o: { threshold?: number; modules?: number; official?: boolean } = {}): SafeReport {
  const reports = owners.map((facts, i) => ({ address: a(0x100 * (address === a(1) ? 1 : 2) + i), facts, class: classify(facts) }))
  const official = o.official ?? true
  const verdict = verdictOf({ threshold: o.threshold ?? 1, classes: reports.map((r) => r.class), modules: o.modules ?? 0, official })
  return {
    chainId: 11155111,
    address,
    owners: reports,
    threshold: o.threshold ?? 1,
    modules: Array.from({ length: o.modules ?? 0 }, (_, i) => a(0x900 + i)),
    official: { proxy: official, singleton: true },
    verdict,
    changes: changesFor(verdict),
  } as unknown as SafeReport
}

function account(facts: OwnerFacts): AccountReport {
  return { chainId: 11155111, address: a(7), block: 1n, facts, class: classify(facts), balances: null }
}

describe('findings', () => {
  it('a Safe: keys that signed on the chain or at the service, and its modules', () => {
    const r = safe(a(1), [KEY, SIGNED_AT_SERVICE, QUIET, WL], { threshold: 2, modules: 2 })
    const f = safeFindings(r)
    expect(f.map((x) => x.id)).toEqual(['signed-on-chain', 'signed-in-public', 'another-way-in'])
    expect(f[0].items).toEqual([{ address: a(0x100), via: [], count: 115 }])
    expect(f[1].items).toEqual([{ address: a(0x101), via: [], count: 2 }])
    expect(f[2].items).toEqual([{ address: a(1), via: [], way: 'modules', count: 2 }])
    expect(f.map((x) => explain.findingLine(x, 11155111, 'safe'))).toEqual([
      '1 owner has sent transactions on Sepolia; its public key can be computed from them.',
      '1 owner has signed for this Safe at Safe’s Transaction Service, where anyone can read the signatures.',
      '2 modules are enabled, and the check doesn’t analyse what they can do.',
    ])
  })

  it('a nested Safe: its findings come up, with the way down', () => {
    const inner = safe(a(2), [KEY, KEY])
    const outer = safe(a(1), [{ kind: 'safe', report: inner }, KEY, WL], { threshold: 2 })
    const f = safeFindings(outer)
    expect(f).toHaveLength(1)
    expect(f[0].items.map((i) => i.via)).toEqual([[a(0x100)], [a(0x100)], []])
    expect(explain.findingLine(f[0], 11155111, 'safe')).toBe('3 owners, 2 of them in nested Safes, have sent transactions on Sepolia; their public keys can be computed from them.')
    const only = safeFindings(safe(a(1), [{ kind: 'safe', report: safe(a(2), [KEY]) }, WL]))
    expect(explain.findingLine(only[0], 11155111, 'safe')).toBe('1 owner of a nested Safe has sent transactions on Sepolia; its public key can be computed from them.')
  })

  it("an unofficial Safe stops there; owners the check can't classify", () => {
    expect(safeFindings(safe(a(1), [KEY], { official: false }))).toEqual([{ id: 'another-way-in', items: [{ address: a(1), via: [], way: 'unofficial-safe' }] }])
    const r = safe(a(1), [{ kind: 'contract', size: 12, codeHash: '0x00' }, { kind: 'cycle' }, WL], { threshold: 2 })
    const f = safeFindings(r)
    expect(f.map((x) => x.id)).toEqual(['another-way-in'])
    expect(explain.findingLine(f[0], 1, 'safe')).toBe('2 owners are contracts the check doesn’t recognise or couldn’t read.')
  })

  it('passkeys are written in; a hash-based Safe has no findings', () => {
    const f = safeFindings(safe(a(1), [{ kind: 'passkey', factoryVersion: '0.2.1', x: 1n, y: 2n }, WL]))
    expect(f.map((x) => x.id)).toEqual(['written-in'])
    expect(explain.findingLine(f[0], 1, 'safe')).toBe('1 owner is a passkey: its elliptic-curve public key is stored on the chain.')
    expect(safeFindings(safe(a(1), [WL, WL], { threshold: 2 }))).toEqual([])
  })

  it('a plain address', () => {
    expect(accountFindings(account(KEY)).map((x) => explain.findingLine(x, 11155111, 'account'))).toEqual([
      '115 transactions sent on Sepolia; its public key can be computed from any of them.',
    ])
    expect(accountFindings(account(QUIET))).toEqual([])
    const delegated = accountFindings(account({ kind: 'delegated-key', nonce: 3, delegate: a(9) }))
    expect(delegated.map((x) => x.id)).toEqual(['signed-on-chain', 'another-way-in'])
    expect(explain.findingLine(delegated[1], 1, 'account')).toBe('An EIP-7702 delegation runs its delegate’s code for the key.')
    const standard = accountFindings(account({ kind: 'standard', build: 'upstream', key: `0x${'22'.repeat(32)}`, verifier: a(5), verifierKind: null, frameModule: a(6) }))
    expect(explain.findingLine(standard[0], 1, 'account')).toBe('Its verifier isn’t one the check knows. A frame module can sign for it through EIP-8141 transactions.')
    expect(accountFindings(account({ kind: 'standard', build: 'winterlock', key: `0x${'22'.repeat(32)}`, verifier: a(5), verifierKind: { name: 'LeanSphincsFAsm', scheme: 'leanSphincs-f' }, frameModule: ZERO }))).toEqual([])
    expect(accountFindings(account(WL))).toEqual([])
  })

  it('a published private key: the first finding, with its list', () => {
    const dev: OwnerFacts = { kind: 'key', nonce: 48745, published: 'Hardhat’s and Anvil’s default accounts' }
    const fs = accountFindings(account(dev))
    expect(fs.map((f) => f.id)).toEqual(['private-key-known', 'signed-on-chain'])
    expect(explain.findingLine(fs[0], 11155111, 'account')).toBe('Its private key is published, as one of Hardhat’s and Anvil’s default accounts: anyone can sign for it.')
    expect(explain.accountLine(account(dev))).toBe('One elliptic-curve key signs for this account, and its private key is published: anyone can sign for it.')
    expect(explain.stateLabel(dev, 'exposed')).toBe('Private key known')
    expect(explain.stateLabel(KEY, 'exposed')).toBe('Exposed')
  })

  it('a key that is an owner of Safes: the same key elsewhere, after how it became known', () => {
    const r = { ...account(KEY), signsFor: { safes: [{ address: a(11), threshold: 1, owners: 3 }, { address: a(8), threshold: 2, owners: 2 }], total: 2 } }
    const fs = accountFindings(r)
    expect(fs.map((f) => f.id)).toEqual(['signed-on-chain', 'same-key'])
    expect(fs[1].items.map((i) => i.address)).toEqual([a(11), a(8)])
    expect(explain.findingLine(fs[1], 11155111, 'account')).toBe('It is also an owner of 2 Safes on Sepolia, by Safe’s Transaction Service. Whatever is known of its public key is known there too.')
    // past one page, the service's count
    const many = accountFindings({ ...r, signsFor: { ...r.signsFor, total: 340 } })
    expect(explain.findingLine(many[1], 11155111, 'account')).toMatch(/^It is also an owner of 340 Safes on Sepolia/)
    // none listed, or the service unread: no finding
    expect(accountFindings({ ...r, signsFor: { safes: [], total: 0, error: { reason: 'failed', detail: 'HTTP 500' } } }).map((f) => f.id)).toEqual(['signed-on-chain'])
  })
})

describe('the short answers', () => {
  it('one sentence per verdict', () => {
    expect(explain.verdictLine(safe(a(1), [KEY]))).toBe('This Safe has one owner, and its public key is known.')
    expect(explain.verdictLine(safe(a(1), [KEY, KEY, WL], { threshold: 1 }))).toBe('This Safe needs 1 of its 3 owners, and 2 owners’ public keys are known: enough to reach the threshold.')
    expect(explain.verdictLine(safe(a(1), [QUIET, QUIET, WL], { threshold: 2 }))).toBe(
      'This Safe needs 2 of its 3 owners. Its elliptic-curve owners can reach that alone, and each one’s public key becomes known when it signs.',
    )
    expect(explain.verdictLine(safe(a(1), [KEY, WL, WL], { threshold: 2 }))).toBe('This Safe needs 2 of its 3 owners, and every set of owners that reaches the threshold includes a hash-based owner.')
    expect(explain.verdictLine(safe(a(1), [WL]))).toBe('This Safe has one owner, and it is hash-based.')
    expect(explain.verdictLine(safe(a(1), [WL], { modules: 1 }))).toBe('1 module is enabled, which can act without the owners.')
    expect(explain.verdictLine(safe(a(1), [KEY], { official: false }))).toBe('This contract answers like a Safe, but isn’t made of Safe’s official contracts.')
  })

  it('one sentence per kind of address', () => {
    expect(explain.accountLine(account(KEY))).toBe('One elliptic-curve key signs for this account, and its public key is known.')
    expect(explain.accountLine(account(QUIET))).toBe('No code and no transaction on Sepolia: a key that hasn’t signed here, or an account not deployed on Sepolia.')
    expect(explain.accountLine(account(WL))).toBe('A Winterlock AdminOwner: a Safe owner that signs with hash-based keys only.')
  })
})
