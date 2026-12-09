// The wording: what each verdict says, and what it must never say.

import { describe, expect, it } from 'vitest'
import * as explain from '../src/lib/explain'
import { FINDING_ORDER, accountFindings } from '../src/lib/findings'
import { changesFor, classify, verdictOf } from '../src/lib/model'
import type { AccountReport, Limit, OwnerClass, OwnerFacts, Rotation, RotationKind, SafeReport, Verdict } from '../src/lib/types'

const SAFE = '0x1111111111111111111111111111111111111111'

function report(threshold: number, classes: OwnerClass[], modules = 0, official = true): SafeReport {
  const verdict = verdictOf({ threshold, classes, modules, official })
  return {
    verdict,
    changes: changesFor(verdict),
    official: { proxy: official, singleton: true },
    owners: [],
    threshold,
  } as unknown as SafeReport
}

const CASES: [string, SafeReport][] = [
  ['exposed', report(1, ['exposed', 'hash-based'])],
  ['exposed with a module', report(1, ['exposed'], 1)],
  ['exposed as owners sign', report(2, ['exposed', 'not-known', 'hash-based'])],
  ['protected', report(2, ['exposed', 'hash-based', 'hash-based'])],
  ['protected, no vulnerable owner', report(1, ['hash-based'])],
  ['unknown owners', report(2, ['exposed', 'unknown', 'hash-based'])],
  ['modules', report(1, ['hash-based'], 2)],
  ['unofficial', report(1, ['exposed'], 0, false)],
]

const FACTS: OwnerFacts[] = [
  { kind: 'key', nonce: 2 },
  { kind: 'key', nonce: 0, signatures: { byType: { EOA: 1 }, example: { source: 'transaction', signatureType: 'EOA', hash: '0x00', nonce: 4, executed: true } } },
  { kind: 'key', nonce: 0, signatures: { byType: {} } },
  { kind: 'key', nonce: 0, signatures: null },
  { kind: 'delegated-key', nonce: 1, delegate: SAFE },
  { kind: 'key', nonce: 0, published: 'Hardhat’s and Anvil’s default accounts' },
  { kind: 'delegated-key', nonce: 3, delegate: SAFE, published: 'Hardhat’s and Anvil’s default accounts' },
  { kind: 'admin', code: '0xa07154557F38ccbd43aB113aEb7A84E355328B11', wotsVerifier: 'WotsVerifierD6', admin: { verifier: '0x065259C4799A415065184B1e4d622517859A2adf', verifierKind: { name: 'LeanSphincsFVerifier', scheme: 'leanSphincs-f' }, key: '0x9c2800e7a865db33e356df53961c0ec0f66a064f6449de048ca8e1eb1aad3ff7', operations: 1 }, slots: [{ slot: 1, verifier: '0x065259C4799A415065184B1e4d622517859A2adf', verifierKind: { name: 'LeanSphincsFVerifier', scheme: 'leanSphincs-f' }, key: '0x580a94021dfd586b2537f1002eea21bdb6a451466d33cb0171146eba471b8d42', setting: 1 }] },
  { kind: 'admin', code: '0xa07154557F38ccbd43aB113aEb7A84E355328B11', wotsVerifier: 'WotsVerifierD6', admin: { verifier: '0x065259C4799A415065184B1e4d622517859A2adf', verifierKind: { name: 'LeanSphincsFVerifier', scheme: 'leanSphincs-f' }, key: '0x9c2800e7a865db33e356df53961c0ec0f66a064f6449de048ca8e1eb1aad3ff7', operations: 0 }, slots: [] },
  { kind: 'standard', build: 'winterlock', key: '0x9c2800e7a865db33e356df53961c0ec0f66a064f6449de048ca8e1eb1aad3ff7', verifier: SAFE, verifierKind: { name: 'LeanSphincsFAsm', scheme: 'leanSphincs-f' }, frameModule: '0x0000000000000000000000000000000000000000' },
  { kind: 'standard', build: 'upstream', key: '0x9c2800e7a865db33e356df53961c0ec0f66a064f6449de048ca8e1eb1aad3ff7', verifier: SAFE, verifierKind: null, frameModule: '0x0000000000000000000000000000000000000000' },
  { kind: 'standard', build: 'upstream', key: '0x9c2800e7a865db33e356df53961c0ec0f66a064f6449de048ca8e1eb1aad3ff7', verifier: SAFE, verifierKind: { name: 'LeanSphincsFAsm', scheme: 'leanSphincs-f' }, frameModule: SAFE },
  { kind: 'passkey', factoryVersion: '0.2.1', x: 1n, y: 2n },
  { kind: 'passkey-shared', configured: true, x: 1n, y: 2n },
  { kind: 'passkey-shared', configured: false, x: 0n, y: 0n },
  { kind: 'cycle' },
  { kind: 'not-read', why: 'depth' },
  { kind: 'contract', size: 12, codeHash: '0x00' },
  { kind: 'unread', error: 'timeout' },
]

const LIMITS: Limit[] = [
  { type: 'service-cap', safe: SAFE, list: 'transactions', read: 1000, total: 2989, pages: 5, pageSize: 200 },
  { type: 'service-unavailable', safe: SAFE, reason: 'not-indexed', detail: 'HTTP 404' },
  { type: 'service-unavailable', safe: SAFE, reason: 'rate-limited', detail: 'HTTP 429' },
  { type: 'depth', safe: SAFE, owner: SAFE, maxDepth: 3 },
  { type: 'safes-cap', safe: SAFE, owner: SAFE, maxSafes: 10 },
  { type: 'cycle', safe: SAFE, owner: SAFE },
  { type: 'modules-page', safe: SAFE, shown: 10 },
]

const ROTATION_KINDS: RotationKind[] = ['rotating', 'replaced', 'reusing', 'unused', 'no-keys', 'unknown']

function rotation(kind: RotationKind, o: Partial<Rotation> = {}, official = true): SafeReport {
  return { rotation: { kind, keyOwners: 3, exposedOwners: 0, signed: 3, streak: 3, complete: true, ...o }, official: { proxy: official, singleton: true } } as unknown as SafeReport
}

const ROTATIONS: [string, SafeReport][] = [
  ['rotating, all of them', rotation('rotating')],
  ['rotating, the one transaction', rotation('rotating', { signed: 1, streak: 1 })],
  ['rotating, after earlier reuse', rotation('rotating', { signed: 5, streak: 2 })],
  ['rotating, the latest part read', rotation('rotating', { signed: 1000, streak: 1000, complete: false })],
  ['replaced once', rotation('replaced', { signed: 4, streak: 1 })],
  ['replaced in another way', rotation('replaced', { signed: 4, streak: 0 })],
  ['reusing', rotation('reusing', { exposedOwners: 2, streak: 0 })],
  ['reusing, one owner, after rotating', rotation('reusing', { exposedOwners: 1, streak: 2 })],
  ['reusing, settled by the chain', rotation('reusing', { exposedOwners: 2, signed: null, streak: null, complete: false })],
  ['unused', rotation('unused', { signed: 0, streak: 0 })],
  ['no keys', rotation('no-keys', { keyOwners: 0, signed: null, streak: null })],
  ['unknown, service not read', rotation('unknown', { signed: null, streak: null })],
  ['unknown, not official', rotation('unknown', {}, false)],
]

function everything(): string[] {
  const out = [explain.BACKGROUND, ...explain.scopeNotes(1), explain.PRIVATE_KEY_KNOWN.label, explain.PRIVATE_KEY_KNOWN.meaning]
  for (const [, r] of CASES) {
    out.push(explain.verdictTitle(r.verdict.kind), ...explain.verdictText(r), ...r.changes.map((c) => explain.changeText(c, r.verdict)))
  }
  for (const c of ['exposed', 'not-known', 'hash-based', 'unknown'] as OwnerClass[]) out.push(explain.classLabel(c), explain.classMeaning(c))
  for (const f of FACTS) out.push(explain.ownerKind(f), explain.ownerEvidence(f, 11155111), explain.accountKind(f), explain.signerKind(f), explain.signerNote(f, 11155111), explain.keyKind(f)?.label ?? '-')
  for (const l of LIMITS) out.push(explain.limitText(l))
  for (const k of ROTATION_KINDS) out.push(explain.rotationTitle(k), explain.rotationMeaning(k))
  for (const [, r] of ROTATIONS) out.push(explain.rotationText(r))
  for (const a of ACCOUNTS) out.push(...explain.accountText(a), ...explain.accountScopeNotes(a), explain.accountLine(a))
  for (const a of ACCOUNTS) for (const f of accountFindings(a)) out.push(explain.findingTitle(f.id), explain.findingLine(f, 1, 'account'))
  for (const [, r] of CASES) out.push(explain.verdictLine(r))
  for (const id of FINDING_ORDER) out.push(explain.findingTitle(id))
  for (const count of [1, 2]) out.push(explain.findingLine({ id: 'same-key', items: [{ address: SAFE, via: [], count }] }, 11155111, 'account'))
  return out
}

const ACCOUNTS: AccountReport[] = FACTS.filter((f) => !['safe', 'cycle', 'not-read'].includes(f.kind)).map((facts) => ({
  chainId: 1,
  address: SAFE,
  block: 1n,
  facts,
  class: classify(facts),
  balances: null,
}))

describe('wording', () => {
  it('every case says something', () => {
    for (const s of everything()) expect(s.trim().length).toBeGreaterThan(0)
    for (const [, r] of CASES) expect(explain.verdictText(r).length).toBeGreaterThan(0)
  })

  it("never calls anything safe, except to say that not knowing isn't safe", () => {
    for (const s of everything()) {
      const lower = s.replace(/Safe’s|Safes?\b/g, '')
      expect(lower.replace('doesn’t make it safe', '')).not.toMatch(/\bsafe\b|\bsecure\b|\bquantum-proof\b|\bquantum-safe\b/i)
    }
    expect(explain.classMeaning('not-known')).toMatch(/That doesn’t make it safe/)
  })

  it('no score, no countdown', () => {
    for (const s of everything()) expect(s).not.toMatch(/\bscore\b|\d+\s*%|\byears?\b|\bdays? left\b|\bby 20\d\d\b/i)
  })

  it("names both kinds of attacker, and doesn't say whether one exists", () => {
    expect(explain.BACKGROUND).toMatch(/with a quantum computer or with a better classical attack on elliptic curves/)
    expect(explain.BACKGROUND).toMatch(/doesn’t say whether such an attacker exists; it says which keys would be open to one/)
    expect(explain.BACKGROUND).not.toMatch(/exists today|no computer|nobody can/i)
  })

  it('speaks of elliptic-curve keys, not of quantum-vulnerable ones', () => {
    for (const s of everything()) expect(s).not.toMatch(/quantum-vulnerable/i)
    for (const [, r] of CASES) for (const s of explain.verdictText(r)) expect(s).not.toMatch(/quantum/i)
    for (const c of ['exposed', 'not-known', 'hash-based', 'unknown'] as const) expect(explain.classMeaning(c)).not.toMatch(/quantum/i)
  })

  it('a plain address: what each kind says, and the step for a key that has signed', () => {
    const text = (kind: string, nonce?: number) => {
      const a = ACCOUNTS.find((x) => x.facts.kind === kind && (nonce === undefined || (x.facts as { nonce: number }).nonce === nonce))!
      return explain.accountText(a).join(' ')
    }
    expect(text('key', 2)).toMatch(/has sent 2 transactions on Ethereum, and its public key can be computed/)
    expect(text('key', 2)).toMatch(/What would change this: holding the funds at an address whose key has never signed\./)
    // a fact, not an instruction, and no word on urgency
    expect(text('key', 2)).toMatch(/This check doesn’t say whether that is needed today\.$/)
    expect(text('key', 2)).not.toMatch(/\bmove\b|\bshould\b|\bmust\b|\bnow\b/i)
    expect(text('delegated-key')).toMatch(/What would change this: holding the funds at an address whose key has never signed\./)
    expect(text('key', 0)).toMatch(/The key’s public key is still known if it ever signed elsewhere/)
    expect(text('key', 0)).toMatch(/If it is a Safe or another smart account, it isn’t deployed on Ethereum: choose its network/)
    expect(text('delegated-key')).toMatch(/Signing the delegation made its public key known/)
    expect(text('admin')).toMatch(/^This address is made to be one of a Safe’s owners, not a wallet of its own\. Its code is a proxy to Winterlock’s AdminOwner/)
    expect(text('contract')).toMatch(/a smart account other than Safe, or another contract/)
    // with a frame module a standard owner is an account of its own where EIP-8141 is live
    const standard = ACCOUNTS.filter((x) => x.facts.kind === 'standard')
    const framed = standard.find((x) => x.facts.kind === 'standard' && !/^0x0{40}$/.test(x.facts.frameModule))!
    const plain = standard.find((x) => x.facts.kind === 'standard' && /^0x0{40}$/.test(x.facts.frameModule) && x.facts.verifierKind)!
    expect(explain.accountText(plain)[0]).toMatch(/^This address is made to be one of a Safe’s owners, not a wallet of its own\. Its code is the SPHINCS- project’s standard owner/)
    expect(explain.accountText(framed)[0]).toMatch(/^Its code is the SPHINCS- project’s standard owner/)
    expect(explain.accountText(framed)[0]).toMatch(/It also has a frame module/)
    for (const a of ACCOUNTS) expect(explain.accountText(a).join(' ')).not.toMatch(/quantum/i)
  })

  it('rotation: what each state says', () => {
    const text = Object.fromEntries(ROTATIONS.map(([name, r]) => [name, explain.rotationText(r)]))
    expect(text['rotating, all of them']).toMatch(/^All 3 transactions this Safe has executed with key signatures removed the owners that signed them\. No key that has signed for this Safe is an owner today\./)
    expect(text['rotating, the one transaction']).toMatch(/^The one transaction this Safe has executed with key signatures removed the owners that signed it\./)
    expect(text['rotating, after earlier reuse']).toMatch(/^The latest 2 transactions with key signatures each removed the owners that signed them\. Before that, signers stayed owners after they had signed\./)
    expect(text['rotating, the latest part read']).toMatch(/^The latest 1000 transactions with key signatures each removed the owners that signed them; older transactions weren’t read\./)
    expect(text['replaced once']).toMatch(/^The latest transaction with key signatures removed the owners that signed it, and no owner is known to be exposed today\. The transactions before it left their signers as owners\./)
    expect(text['replaced in another way']).toMatch(/the latest transaction with key signatures didn’t remove its signers itself/)
    expect(text['reusing']).toBe('2 owners whose public key is known are still owners of this Safe.')
    expect(text['reusing, one owner, after rotating']).toBe('1 owner whose public key is known is still an owner of this Safe. The latest 2 transactions with key signatures each removed the owners that signed them.')
    expect(text['reusing, settled by the chain']).toBe('2 owners whose public key is known are still owners of this Safe.')
    expect(text['unused']).toMatch(/no executed transaction of this Safe with a key signature/)
    expect(text['no keys']).toBe('None of its owners is a plain key, so there is no key to replace.')
    expect(text['unknown, service not read']).toMatch(/couldn’t be read/)
    expect(text['unknown, not official']).toMatch(/isn’t made of Safe’s official contracts/)
  })

  it('rotating never reads as protected: it names the window that stays open', () => {
    for (const [name, r] of ROTATIONS) {
      const t = explain.rotationText(r)
      expect(t).not.toMatch(/protected|can’t be attacked|no risk/i)
      if (name.startsWith('rotating')) expect(t).toMatch(/From the moment an owner signs until the transaction is included, its public key is known while it can still sign; replacing it doesn’t close that window\.$/)
    }
    expect(explain.rotationText(rotation('replaced', { signed: 4, streak: 1 }))).toMatch(/The next signature exposes a key again, unless that transaction also removes its signers\.$/)
  })

  it('reusing under a protected verdict says the exposed key can’t reach the threshold', () => {
    const r = { ...rotation('reusing', { exposedOwners: 1, streak: 0 }), verdict: { kind: 'protected' } } as unknown as SafeReport
    expect(explain.rotationText(r)).toBe('1 owner whose public key is known is still an owner of this Safe. It can’t reach the threshold without a hash-based owner.')
    const two = { ...rotation('reusing', { exposedOwners: 2, streak: 0 }), verdict: { kind: 'protected' } } as unknown as SafeReport
    expect(explain.rotationText(two)).toMatch(/They can’t reach the threshold without a hash-based owner\.$/)
  })

  it('the legend names the three states a reader meets most', () => {
    expect(explain.ROTATION_LEGEND.map(explain.rotationTitle)).toEqual(['Rotates its keys', 'Keys replaced, not rotated', 'Reuses its keys'])
  })

  it("the user's example: with 2 of these 3 owners hash-based", () => {
    const r = report(2, ['exposed', 'exposed', 'not-known'])
    expect(explain.changeText(r.changes[0], r.verdict)).toBe(
      'With 2 of these 3 elliptic-curve owners hash-based instead, the threshold of 2 could no longer be reached without a hash-based owner.',
    )
  })

  it('one owner, or all of them', () => {
    const one = report(1, ['exposed', 'hash-based', 'hash-based'])
    expect(explain.changeText(one.changes[0], one.verdict)).toBe(
      'With this elliptic-curve owner hash-based instead, the threshold of 1 could no longer be reached without a hash-based owner.',
    )
    expect(explain.verdictText(one)[0]).toBe(
      'This Safe needs 1 of its 3 owners to sign. 1 owner is exposed: the public key behind it is already known. An attacker able to derive private keys from public keys could sign as that owner and move the Safe’s funds without any owner signing.',
    )
    const all = report(1, ['exposed', 'not-known'])
    expect(explain.changeText(all.changes[0], all.verdict)).toMatch(/^With all 2 of these elliptic-curve owners hash-based instead/)
  })

  it("an owner the check can't classify", () => {
    const r = report(1, ['unknown'], 2)
    expect(explain.verdictText(r)).toEqual([
      'This Safe needs its only owner to sign. No owner is known to sign with an elliptic-curve key, but this check can’t classify 1 owner. If it can be signed for with elliptic-curve keys, the threshold could be reached that way; if not, it couldn’t.',
      '2 modules are enabled. A module can move funds without the owners’ signatures, and this check doesn’t analyse modules.',
    ])
    expect(explain.changeText(r.changes[0], r.verdict)).toMatch(/^With this unclassified owner hash-based instead/)
  })

  it('the threshold in words', () => {
    expect(explain.verdictText(report(2, ['not-known', 'not-known']))[0]).toBe(
      'This Safe needs all 2 of its owners to sign. 2 owners sign with elliptic-curve keys, enough to reach that threshold. None of them is known to be exposed today. Each signature makes its key’s public key known, so as these owners sign, the Safe becomes open to an attacker able to derive private keys from public keys.',
    )
    expect(explain.verdictText(report(1, ['hash-based']))[0]).toBe('This Safe needs its only owner to sign. No owner signs with an elliptic-curve key, so every signature that counts comes from a hash-based owner. No module is enabled.')
    expect(explain.verdictText(report(2, ['exposed', 'hash-based', 'hash-based']))[0]).toBe(
      'This Safe needs 2 of its 3 owners to sign. Only 1 owner signs with an elliptic-curve key, fewer than 2, so every set of 2 signatures includes a hash-based owner. No module is enabled.',
    )
  })

  it('protected says it covers who can sign, nothing more', () => {
    expect(explain.verdictText(CASES[3][1]).join(' ')).toMatch(/This covers who can sign for the Safe, nothing more/)
  })

  it('a margin with no vulnerable owner leaves out the threshold', () => {
    const v = { threshold: 1 } as Verdict
    expect(explain.changeText({ type: 'margin', addOwners: 1, threshold: 0 }, v)).toBe('It would no longer be protected with 1 more elliptic-curve owner or an enabled module.')
    expect(explain.changeText({ type: 'margin', addOwners: 2, threshold: 1 }, v)).toBe(
      'It would no longer be protected with 2 more elliptic-curve owners, a threshold of 1 or lower or an enabled module.',
    )
  })

  it('amounts in token units', () => {
    expect(explain.amount(1_500_000n, 6)).toBe('1.5')
    expect(explain.amount(1_234_567_000_000n, 6)).toBe('1,234,567')
    expect(explain.amount(10n ** 18n + 1n, 18)).toBe('1')
    expect(explain.amount(1n, 18)).toBe('less than 0.000001')
    expect(explain.amount(0n, 18)).toBe('0')
  })
})
