// Warning lists (lib/warning-lists.ts): the list format and what is dropped from it, the lookups of
// sites and addresses, the addresses a decoded transaction names, the lists in use and the
// allowlist. Tested with a test list where an update would keep it; the bundled list has its own
// tests (warnlist-bundled.test.ts).

import { readFileSync } from 'node:fs'
import { type Address, encodeFunctionData } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { putSetting } from '../src/lib/db'
import { ERC20_ABI, type Decoded, batchTx, decode, safeTx } from '../src/lib/safe'
import { BUNDLED, FALSE_LISTING_ISSUE, SHARED_HOSTS, TEXTS, activeLists, addressHits, allow, allowlist, checkList, coverage, hostOf, indexLists, listHits, siteHits, targetsOf, unallow } from '../src/lib/warning-lists'
import { freshDb, randAddress } from './helpers'

const BAD = randAddress()
const TEST_LIST = {
  name: 'Test list',
  date: '2026-12-01',
  source: 'https://lists.example/test.json',
  dispute: 'https://lists.example/dispute',
  license: 'CC0-1.0',
  domains: ['listed.example', 'https://Other.Example/path', 'scam.eth.limo', 'eth.limo', 'github.io', 'localhost', '', 42],
  addresses: [BAD, '0x1234', 7],
}

describe('the list format', () => {
  it('PhishDestroy’s list is bundled; a false listing is reported to Winterlock in an issue from the repository’s template', () => {
    expect(BUNDLED.map((l) => l.name)).toEqual(['PhishDestroy'])
    expect(FALSE_LISTING_ISSUE).toBe('https://github.com/winterlock-eth/winterlock/issues/new?template=false-listing.yml')
    const form = readFileSync(new URL('../../.github/ISSUE_TEMPLATE/false-listing.yml', import.meta.url), 'utf8')
    for (const id of ['listed', 'list', 'date', 'why']) expect(form).toContain(`id: ${id}\n`)
    expect(form).toContain('Only the list’s publisher can take an entry off their list.')
    expect(form).toContain('Winterlock can leave the entry out of the copy of the list it carries.')
  })

  it('keeps hosts of two labels or more, never a whole shared host; addresses as 40 hex digits', () => {
    const l = checkList(TEST_LIST)!
    expect(l.domains).toEqual(['listed.example', 'other.example', 'scam.eth.limo'])
    expect(l.addresses).toEqual([BAD.toLowerCase()])
    expect(l).toMatchObject({ name: 'Test list', date: '2026-12-01', dispute: 'https://lists.example/dispute', license: 'CC0-1.0' })
    for (const h of ['eth.limo', 'ipfs.io', 'dweb.link', 'github.io', 'vercel.app']) expect(SHARED_HOSTS.has(h)).toBe(true)
  })

  it('refuses a list without a name or a date; links only over https', () => {
    expect(checkList({ ...TEST_LIST, name: '' })).toBeNull()
    expect(checkList({ ...TEST_LIST, name: 'a\nb' })).toBeNull()
    expect(checkList({ ...TEST_LIST, date: 'yesterday' })).toBeNull()
    expect(checkList(null)).toBeNull()
    const l = checkList({ ...TEST_LIST, dispute: 'http://lists.example/dispute', source: 'javascript:alert(1)' })!
    expect(l.dispute).toBeUndefined()
    expect(l.source).toBeUndefined()
  })

  it('reads a site’s host from an origin, a URL or a bare host', () => {
    expect(hostOf('https://App.Listed.Example:8443')).toBe('app.listed.example')
    expect(hostOf('listed.example.')).toBe('listed.example')
    expect(hostOf('https://bücher.example/x')).toBe('xn--bcher-kva.example')
    expect(hostOf('Uniswap')).toBe('uniswap')
    expect(hostOf('')).toBeNull()
    expect(hostOf('https://[::1]/')).toBeNull()
  })
})

describe('lookups', () => {
  const ix = indexLists([TEST_LIST as never, { name: 'Second list', date: '2026-11-30', domains: ['listed.example'], addresses: [] }])

  it('a listed host and the hosts under it, by every list that names it', () => {
    expect(siteHits(ix, 'https://listed.example').map((h) => [h.value, h.entry, h.list.name])).toEqual([
      ['listed.example', 'listed.example', 'Test list'],
      ['listed.example', 'listed.example', 'Second list'],
    ])
    expect(siteHits(ix, 'https://app.listed.example').map((h) => [h.value, h.entry])).toEqual([
      ['app.listed.example', 'listed.example'],
      ['app.listed.example', 'listed.example'],
    ])
    expect(siteHits(ix, 'https://notlisted.example')).toEqual([])
    expect(siteHits(ix, 'https://example')).toEqual([])
  })

  it('no blanket warning for a gateway: only the site the list names under it', () => {
    expect(siteHits(ix, 'https://winterlock.eth.limo')).toEqual([])
    expect(siteHits(ix, 'https://scam.eth.limo').map((h) => h.entry)).toEqual(['scam.eth.limo'])
    expect(siteHits(ix, 'https://someone.github.io')).toEqual([])
  })

  it('addresses, letter case aside, each once', () => {
    const hits = addressHits(ix, [BAD.toLowerCase(), BAD, randAddress()])
    expect(hits.map((h) => [h.kind, h.value, h.list.name])).toEqual([['address', BAD, 'Test list']])
    expect(ix.lists[0]).toMatchObject({ domainCount: 3, addressCount: 1 })
  })
})

describe('the addresses a decoded transaction names', () => {
  const safe = randAddress()
  const [to, token, spender, owner, other] = [randAddress(), randAddress(), randAddress(), randAddress(), randAddress()]

  it('payees, tokens, spenders, a batch’s calls, a new signer; nothing for a cancel or the Safe’s own settings', () => {
    const transfer = { to: token, value: 0n, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [to, 1n] }) }
    const approve = { to: token, value: 0n, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [spender, 1n] }) }
    expect(targetsOf(decode(safeTx({ to, value: 1n, nonce: 0n }), safe).decoded)).toEqual([to])
    expect(targetsOf(decode(safeTx({ ...transfer, nonce: 0n }), safe).decoded)).toEqual([token, to])
    expect(targetsOf(decode(safeTx({ ...approve, nonce: 0n }), safe).decoded)).toEqual([token, spender])
    expect(targetsOf(decode(batchTx([transfer, { to: other, value: 2n, data: '0x' }], 0n), safe).decoded)).toEqual([token, to, other])
    expect(targetsOf(decode(safeTx({ to: other, data: '0x12345678', nonce: 0n }), safe).decoded)).toEqual([other])
    expect(targetsOf({ kind: 'cancel' })).toEqual([])
    expect(targetsOf({ kind: 'owners', change: { kind: 'add', owner, threshold: 1 } } as Decoded)).toEqual([owner])
    expect(targetsOf({ kind: 'owners', change: { kind: 'swap', prevOwner: other, oldOwner: other, newOwner: owner } } as Decoded)).toEqual([owner])
    expect(targetsOf({ kind: 'owners', change: { kind: 'remove', prevOwner: other, owner, threshold: 1 } } as Decoded)).toEqual([])
  })

  it('the spender of increaseAllowance and Permit2’s approve, and setApprovalForAll’s operator (#92)', () => {
    expect(targetsOf({ kind: 'approval', approval: { kind: 'erc20', how: 'increase', token, spender, amount: 1n } })).toEqual([token, spender])
    expect(targetsOf({ kind: 'approval', approval: { kind: 'permit2', token, spender, amount: 1n, expiration: 0n } })).toEqual([token, spender])
    expect(targetsOf({ kind: 'approval', approval: { kind: 'all', collection: token, operator: spender, approved: true } })).toEqual([token, spender])
  })
})

describe('the lists in use and the allowlist', () => {
  // the bundled list's sites are read from the app's own file, which Node can't fetch: none here
  beforeEach(() => void vi.spyOn(BUNDLED[0], 'sites').mockResolvedValue({ size: 0, has: () => false }))

  it('with no updated list, only the bundled list is in use, and it names neither', async () => {
    const { db } = await freshDb()
    expect((await activeLists(db)).map((l) => l.name)).toEqual(['PhishDestroy'])
    expect(await listHits(db, { site: 'https://listed.example', addresses: [BAD] })).toEqual([])
  })

  it('an updated copy is used; a site or address allowed here isn’t warned about until warned again; per database', async () => {
    const { db } = await freshDb()
    await putSetting(db, 'warnlist:updated', [TEST_LIST, { name: 'broken' }])
    expect((await activeLists(db)).map((l) => l.name)).toEqual(['PhishDestroy', 'Test list'])
    const hits = await listHits(db, { site: 'https://app.listed.example', addresses: [BAD, randAddress()] })
    expect(hits.map((h) => [h.kind, h.value])).toEqual([
      ['site', 'app.listed.example'],
      ['address', BAD],
    ])
    await allow(db, hits[0])
    await allow(db, { kind: 'address', value: BAD.toLowerCase() as Address })
    expect(await listHits(db, { site: 'https://app.listed.example', addresses: [BAD] })).toEqual([])
    // the host beside it is still warned about
    expect((await listHits(db, { site: 'https://www.listed.example' })).map((h) => h.value)).toEqual(['www.listed.example'])
    expect((await allowlist(db)).map((a) => [a.kind, a.value])).toEqual([
      ['address', BAD.toLowerCase()],
      ['site', 'app.listed.example'],
    ])
    await unallow(db, 'address', BAD)
    expect((await listHits(db, { addresses: [BAD] })).map((h) => h.value)).toEqual([BAD])
    // another profile's database
    const other = (await freshDb()).db
    await putSetting(other, 'warnlist:updated', [TEST_LIST])
    expect((await listHits(other, { site: 'https://app.listed.example' })).length).toBe(1)
  })
})

describe('what Settings says the lists check, from their contents', () => {
  const sites = { name: 'Sites', domainCount: 10, addressCount: 0 }
  const addresses = { name: 'Addresses', domainCount: 0, addressCount: 3 }
  const both = { name: 'Both', domainCount: 2, addressCount: 2 }

  it('the list this version carries names sites and no addresses: recipients aren’t checked against it, and the text says what they are compared with', async () => {
    const { db } = await freshDb()
    const lists = await activeLists(db)
    expect(lists).toEqual([expect.objectContaining({ name: 'PhishDestroy', addressCount: 0 })])
    expect(lists[0].domainCount).toBeGreaterThan(0)
    const text = coverage(lists)
    expect(text).toEqual([TEXTS.purpose, TEXTS.sitesAll, TEXTS.addressesNone(true), TEXTS.recipients, TEXTS.local])
    expect(text.join(' ')).toContain('so the address you send to isn’t checked against it')
    expect(text.join(' ')).toContain('your address book')
  })

  it('a list with addresses changes it by itself; only the lists that name addresses are said to check them', () => {
    expect(coverage([both])).toEqual([TEXTS.purpose, TEXTS.sitesAll, TEXTS.addressesToo, TEXTS.recipients, TEXTS.local])
    expect(coverage([sites, both])).toEqual([TEXTS.purpose, TEXTS.sitesAll, TEXTS.addressesSome('Both'), TEXTS.recipients, TEXTS.local])
    expect(coverage([sites, addresses, both])).toEqual([TEXTS.purpose, TEXTS.sitesSome('Sites and Both'), TEXTS.addressesSome('Addresses and Both'), TEXTS.recipients, TEXTS.local])
    expect(coverage([addresses])).toEqual([TEXTS.purpose, TEXTS.sitesNone, TEXTS.addressesAll, TEXTS.recipients, TEXTS.local])
    expect(coverage([sites, { ...sites, name: 'More sites' }])).toEqual([TEXTS.purpose, TEXTS.sitesAll, TEXTS.addressesNone(false), TEXTS.recipients, TEXTS.local])
    expect(TEXTS.addressesSome('Addresses, Sites and Both')).toContain('Addresses, Sites and Both')
  })

  it('no list at all: nothing is checked against one, recipients still are compared', () => {
    expect(coverage([])).toEqual([TEXTS.purpose, TEXTS.none, TEXTS.recipients])
  })
})
