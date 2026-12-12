// The warning list that comes with the app (lib/warnlist-bundled.ts): the lookup in a sorted file,
// with a small fixture (test/fixtures/warnlist.txt); reading the app's own file, once per page,
// with fetch stubbed (Node can't fetch the app's URL); the bundled list beside an updated one, with
// whole shared hosts left out and the same matching rule; the allowlist; the copy committed in
// src/data/ (made by scripts/update-warnlist.mjs, read here through the file system); and the sites
// the app relies on, which must not be on it.

import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { BUNDLED, SHARED_HOSTS, activeLists, allow, indexLists, listHits, siteHits, unallow } from '../src/lib/warning-lists'
import { PHISHDESTROY, sortedHosts } from '../src/lib/warnlist-bundled'
import { putSetting } from '../src/lib/db'
import { freshDb, randAddress } from './helpers'

const FIXTURE = readFileSync(new URL('./fixtures/warnlist.txt', import.meta.url), 'utf8')
const DATA = readFileSync(new URL('../src/data/phishdestroy.txt', import.meta.url), 'utf8')
const META = JSON.parse(readFileSync(new URL('../src/data/phishdestroy.json', import.meta.url), 'utf8'))
/** A plain host in lower case, as scripts/update-warnlist.mjs keeps them. */
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const HOST = new RegExp(`^(?=.{1,253}$)(?:${LABEL}\\.)+${LABEL}$`)

describe('the lookup in a sorted file', () => {
  it('finds each line whole, and nothing else', () => {
    const s = sortedHosts(FIXTURE)
    expect(s.size).toBe(6)
    for (const h of FIXTURE.trim().split('\n')) expect(s.has(h)).toBe(true)
    for (const h of ['', 'a', 'zzz', 'listed.exampl', 'listed.example.', 'listed.examplf', 'app.listed.example', 'Listed.example', 'eth', 'scam.eth.limo\n'])
      expect(s.has(h)).toBe(false)
  })

  it('a file with CRLF line ends, without the last newline, or empty', () => {
    const crlf = sortedHosts(FIXTURE.replace(/\n/g, '\r\n'))
    expect(crlf.size).toBe(6)
    expect(['eth.limo', 'xn--bcher-kva.example'].map((h) => crlf.has(h))).toEqual([true, true])
    expect(crlf.has('eth.limo\r')).toBe(false)
    const open = sortedHosts(FIXTURE.trimEnd())
    expect(open.size).toBe(6)
    expect(open.has('xn--bcher-kva.example')).toBe(true)
    expect(open.has('xn--bcher-kva.exampl')).toBe(false)
    expect(sortedHosts('').has('eth.limo')).toBe(false)
  })
})

describe('reading the packaged file', () => {
  it('reads the app’s own file once per page, and again after a failure; nothing else', async () => {
    const fetched: string[] = []
    let status = 404
    vi.stubGlobal('fetch', async (url: string) => {
      fetched.push(String(url))
      return new Response(status === 200 ? FIXTURE : 'not found', { status })
    })
    try {
      await expect(PHISHDESTROY.sites()).rejects.toThrow('404')
      status = 200
      const [a, b] = await Promise.all([PHISHDESTROY.sites(), PHISHDESTROY.sites()])
      expect(a).toBe(b)
      expect(await PHISHDESTROY.sites()).toBe(a)
      expect([a.size, a.has('listed.example'), a.has('notlisted.example')]).toEqual([6, true, false])
      expect(fetched.length).toBe(2)
      for (const u of fetched) expect(u).toMatch(/^\/[^/].*phishdestroy\.txt$/)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('a bundled list beside an updated one', () => {
  const meta = { name: 'Fixture', date: '2026-12-01', dispute: 'https://lists.example/appeal', domainCount: 6, addressCount: 0 }
  const updated = { name: 'Updated list', date: '2026-12-02', domains: ['listed.example'], addresses: [] }
  const ix = indexLists([updated], [{ list: meta, hosts: sortedHosts(FIXTURE) }])

  it('a listed host and the hosts under it; the bundled list first', () => {
    expect(siteHits(ix, 'https://listed.example').map((h) => [h.value, h.entry, h.list.name])).toEqual([
      ['listed.example', 'listed.example', 'Fixture'],
      ['listed.example', 'listed.example', 'Updated list'],
    ])
    expect(siteHits(ix, 'https://a.b.other.example:8443/x').map((h) => [h.value, h.entry, h.list.name])).toEqual([['a.b.other.example', 'other.example', 'Fixture']])
    expect(siteHits(ix, 'https://bücher.example').map((h) => [h.value, h.list.dispute])).toEqual([['xn--bcher-kva.example', 'https://lists.example/appeal']])
    expect(siteHits(ix, 'https://notlisted.example')).toEqual([])
    expect(siteHits(ix, 'https://example')).toEqual([])
    expect(ix.lists.map((l) => l.name)).toEqual(['Fixture', 'Updated list'])
  })

  it('no blanket warning for a whole shared host the file names: only a site under it that it names', () => {
    for (const h of ['eth.limo', 'github.io']) expect(SHARED_HOSTS.has(h)).toBe(true)
    expect(siteHits(ix, 'https://eth.limo')).toEqual([])
    expect(siteHits(ix, 'https://winterlock.eth.limo')).toEqual([])
    expect(siteHits(ix, 'https://someone.github.io')).toEqual([])
    expect(siteHits(ix, 'https://scam.eth.limo').map((h) => h.entry)).toEqual(['scam.eth.limo'])
    expect(siteHits(ix, 'https://www.scam.eth.limo').map((h) => h.entry)).toEqual(['scam.eth.limo'])
  })
})

describe('PhishDestroy’s list, as bundled', () => {
  const first = DATA.slice(0, DATA.indexOf('\n'))
  const last = DATA.slice(DATA.lastIndexOf('\n', DATA.length - 2) + 1, -1)

  it('named, dated and counted without loading its sites; nothing else in BUNDLED', () => {
    expect(BUNDLED).toEqual([PHISHDESTROY])
    expect(PHISHDESTROY).toMatchObject({
      name: 'PhishDestroy',
      date: META.date,
      source: 'https://github.com/phishdestroy/destroylist',
      dispute: 'https://phishdestroy.io/appeals/',
      license: 'MIT',
      domainCount: META.hosts,
      addressCount: 0,
    })
  })

  it('Settings names it first, then the updated lists', async () => {
    const { db } = await freshDb()
    const lists = await activeLists(db)
    expect(lists).toEqual([{ name: 'PhishDestroy', date: META.date, source: META.source, dispute: META.dispute, license: 'MIT', domainCount: META.hosts, addressCount: 0 }])
    expect('sites' in lists[0]).toBe(false)
    await putSetting(db, 'warnlist:updated', [{ name: 'Updated list', date: '2026-12-02', domains: ['listed.example'], addresses: [] }, { name: '' }])
    expect((await activeLists(db)).map((l) => [l.name, l.domainCount])).toEqual([
      ['PhishDestroy', META.hosts],
      ['Updated list', 1],
    ])
  })

  it('a listed site, and a site under it, warned about until allowed here; an address check doesn’t load the sites', async () => {
    const { db } = await freshDb()
    // the committed copy, read through the file system in place of the app's own URL
    const load = vi.spyOn(PHISHDESTROY, 'sites').mockImplementation(async () => sortedHosts(DATA))
    expect(await listHits(db, { addresses: [randAddress()] })).toEqual([])
    expect(load).not.toHaveBeenCalled()
    const hits = await listHits(db, { site: `https://${first}` })
    expect(load).toHaveBeenCalled()
    expect(hits.map((h) => [h.kind, h.value, h.entry, h.list.name, h.list.date, h.list.dispute])).toEqual([['site', first, first, 'PhishDestroy', META.date, META.dispute]])
    expect((await listHits(db, { site: `https://wl-test-sub.${last}` })).map((h) => [h.value, h.entry])).toEqual([[`wl-test-sub.${last}`, last]])
    expect(await listHits(db, { site: 'https://wl-test-not-listed.example' })).toEqual([])
    await allow(db, hits[0])
    expect(await listHits(db, { site: `https://${first}` })).toEqual([])
    await unallow(db, 'site', first)
    expect((await listHits(db, { site: `https://${first}` })).length).toBe(1)
    load.mockRestore()
  })
})

describe('the copy committed in src/data', () => {
  it('names its source, commit, date and license; its count is the file’s', () => {
    expect(META).toMatchObject({ name: 'PhishDestroy', source: 'https://github.com/phishdestroy/destroylist', license: 'MIT', dispute: 'https://phishdestroy.io/appeals/' })
    expect(META.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(META.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(META.date).toMatch(/^20\d\d-\d\d-\d\d$/)
    const notice = readFileSync(new URL('../public/third-party/phishdestroy-destroylist.txt', import.meta.url), 'utf8')
    expect(notice).toContain(`Commit: ${META.commit}`)
    expect(notice).toContain('MIT License')
    // exact words: the bundled list's license notice
    expect(notice).toContain('Permission is hereby granted, free of charge')
  })

  it('one plain host per line, each once, in byte order; a plausible count', () => {
    expect(DATA.endsWith('\n')).toBe(true)
    const hosts = DATA.slice(0, -1).split('\n')
    expect(hosts.length).toBe(META.hosts)
    expect(hosts.length).toBeGreaterThan(100_000)
    expect(hosts.length).toBeLessThan(5_000_000)
    let bad = 0
    let unordered = 0
    for (let i = 0; i < hosts.length; i++) {
      if (!HOST.test(hosts[i]) || /^[0-9]+$/.test(hosts[i].slice(hosts[i].lastIndexOf('.') + 1))) bad++
      if (i && !(hosts[i - 1] < hosts[i])) unordered++
    }
    expect([bad, unordered]).toEqual([0, 0])
    const s = sortedHosts(DATA)
    expect(s.size).toBe(META.hosts)
    for (const i of [0, 1, 1000, hosts.length >> 1, hosts.length - 1]) expect(s.has(hosts[i])).toBe(true)
  })

  it('doesn’t name the sites the app and its tests rely on, nor a host above them', () => {
    const s = sortedHosts(DATA)
    const sites = [
      'app.safe.global',
      'safe-transaction-sepolia.safe.global',
      'app.uniswap.org',
      'etherscan.io',
      'sepolia.etherscan.io',
      'github.com',
      'ipfs.io',
      'eth.limo',
      'winterlock.eth.limo',
      'cloudflare-ipfs.com',
      'vercel.app',
      'pages.dev',
      'netlify.app',
      'walletconnect.com',
      'relay.walletconnect.org',
      'relayer.offbearin.gs',
      'ethereum-sepolia-rpc.publicnode.com',
      'www.4byte.directory',
      'listed.example',
    ]
    const listed = sites.flatMap((site) => {
      const labels = site.split('.')
      return labels.slice(0, -1).map((_, i) => labels.slice(i).join('.')).filter((h) => s.has(h))
    })
    expect(listed).toEqual([])
  })
})
