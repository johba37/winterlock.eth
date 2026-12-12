// Warning lists: published lists of sites and addresses that someone has reported, checked here in
// this browser, with no lookup sent anywhere. A listed site that connects or asks for something, and
// a listed address among a transfer's recipient or a transaction's decoded calls, get a warning
// that names the list and its date, and "hold to continue" before the member goes on. The member
// can stop the warnings for one site or address (the allowlist), and the warning links to where a
// false listing is reported: to the list's publisher, and in an issue to Winterlock.
//
// The warning is the list's statement, never Winterlock's own: Winterlock hasn't checked a listing.
// A site or address that no list names is not thereby checked in any way.
//
// Lists reach the app in two ways:
//   - bundled: BUNDLED, below. PhishDestroy's "Primary" feed of reported sites (domains only, MIT):
//     a copy of one commit of theirs in src/data/, with its source, commit, date and license next to
//     it (lib/warnlist-bundled.ts). Its sites are looked up in a sorted file that loads on the first
//     check of a site, not indexed as an updated list's are. Before each release, a maintainer runs
//     scripts/update-warnlist.mjs with their latest commit and commits what it writes: the build
//     reads only the committed copy, and the app fetches nothing for it. Another bundled list must
//     come from a public source under MIT, Apache-2.0 or CC0, with its source, commit and license
//     next to it.
//   - updated: copies an update would keep in the setting 'warnlist:updated'. Nothing downloads
//     them yet: there is no update source, and none until one is chosen and named in Settings and on
//     the privacy page (services.ts). The tests put lists there.
//
// No blanket warnings: a list entry that names a whole shared host (an IPFS or ENS gateway, a
// hosting platform where anyone publishes, SHARED_HOSTS) is dropped, since it would warn about every
// site there. A site there can still be listed under its own name.
//
// Storage, in the settings store (each profile has its own database):
//   warnlist:updated                    updated copies of lists (WarningList[])
//   warnlist:allow:<kind>:<value>       the allowlist: a site's host or an address, { kind, value, at }

import { type Address, getAddress } from 'viem'
import { all, putSetting, remove, setting } from './db'
import type { Decoded } from './safe'
import { type HostSet, PHISHDESTROY } from './warnlist-bundled'

/** A warning list, as an update keeps it (a bundled list is a BundledList). */
export interface WarningList {
  /** its name, as the warnings name it: "… is on the <name> warning list" */
  name: string
  /** the day this copy of it was made, YYYY-MM-DD */
  date: string
  /** where it is published (https) */
  source?: string
  /** where a false listing is reported to it (https), if it has such a place */
  dispute?: string
  /** its license, as an SPDX identifier */
  license?: string
  /** sites: a host covers itself and the hosts under it */
  domains: string[]
  addresses: string[]
}

/** The lists bundled with this version (see the top of this file). */
export const BUNDLED: BundledList[] = [PHISHDESTROY]

/** Where a false listing is reported to Winterlock, so that the copy it carries can leave the entry
 * out: a public issue from the repository's template (.github/ISSUE_TEMPLATE/false-listing.yml). */
export const FALSE_LISTING_ISSUE = 'https://github.com/winterlock-eth/winterlock/issues/new?template=false-listing.yml'

/** Hosts under which anyone can publish a site. A list entry naming one of them whole is dropped. */
export const SHARED_HOSTS = new Set([
  'eth.limo',
  'eth.link',
  'ipfs.io',
  'dweb.link',
  'cf-ipfs.com',
  'w3s.link',
  'nftstorage.link',
  '4everland.io',
  'github.io',
  'gitlab.io',
  'pages.dev',
  'workers.dev',
  'vercel.app',
  'netlify.app',
  'web.app',
  'firebaseapp.com',
  'herokuapp.com',
])

const UPDATED = 'warnlist:updated'
const ALLOW = 'warnlist:allow:'

/** A site's host from an origin, a URL or a bare host: lower case, punycode, no trailing dot; null
 * if it has none. */
export function hostOf(s: string): string | null {
  const t = s.trim()
  if (!t) return null
  for (const u of t.includes('://') ? [t] : [`https://${t}`]) {
    try {
      const h = new URL(u).hostname.replace(/\.$/, '').toLowerCase()
      if (h && /^[a-z0-9.-]+$/.test(h) && !h.startsWith('.') && !h.includes('..')) return h
    } catch {
      /* the next form */
    }
  }
  return null
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const https = (s: unknown): string | undefined => {
  if (typeof s !== 'string') return undefined
  try {
    return new URL(s).protocol === 'https:' ? s : undefined
  } catch {
    return undefined
  }
}

/** A list as the app uses it, or null if it isn't one: its name and date set, its sites as hosts of
 * two labels or more and not a whole shared host, its addresses as 40 hex digits (lower case).
 * Entries that are neither are dropped. */
export function checkList(x: unknown): WarningList | null {
  if (!x || typeof x !== 'object') return null
  const l = x as Record<string, unknown>
  if (typeof l.name !== 'string' || !l.name.trim() || l.name.length > 80 || /[\u0000-\u001f\u007f]/.test(l.name)) return null
  if (typeof l.date !== 'string' || !DATE.test(l.date)) return null
  const domains = (Array.isArray(l.domains) ? l.domains : [])
    .map((d) => (typeof d === 'string' ? hostOf(d) : null))
    .filter((h): h is string => !!h && h.includes('.') && !SHARED_HOSTS.has(h))
  const addresses = (Array.isArray(l.addresses) ? l.addresses : []).filter((a): a is string => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a)).map((a) => a.toLowerCase())
  const source = https(l.source)
  const dispute = https(l.dispute)
  return {
    name: l.name.trim(),
    date: l.date,
    ...(source ? { source } : {}),
    ...(dispute ? { dispute } : {}),
    ...(typeof l.license === 'string' && l.license.length <= 40 ? { license: l.license } : {}),
    domains: [...new Set(domains)],
    addresses: [...new Set(addresses)],
  }
}

/** A list as a warning names it: everything but its entries. */
export type ListMeta = Omit<WarningList, 'domains' | 'addresses'> & { domainCount: number; addressCount: number }

/** A list bundled with this version, as a warning names it, and its sites, which load on the first
 * check of a site (lib/warnlist-bundled.ts). It names no addresses. */
export interface BundledList extends ListMeta {
  sites: () => Promise<HostSet>
}

const metaOf = ({ sites: _, ...meta }: BundledList): ListMeta => meta

/** The lists, ready for lookups. */
export interface ListIndex {
  lists: ListMeta[]
  domains: Map<string, number[]>
  addresses: Map<string, number[]>
  /** the bundled lists' sites, looked up where they are rather than copied into `domains` */
  sites: { list: number; hosts: HostSet }[]
}

/** `lists` (updated copies, checked here), after the bundled lists with their sites loaded. */
export function indexLists(lists: WarningList[], bundled: { list: ListMeta; hosts: HostSet }[] = []): ListIndex {
  const ix: ListIndex = { lists: [], domains: new Map(), addresses: new Map(), sites: [] }
  for (const b of bundled) {
    ix.sites.push({ list: ix.lists.length, hosts: b.hosts })
    ix.lists.push(b.list)
  }
  const put = (m: Map<string, number[]>, k: string, i: number) => {
    const had = m.get(k)
    if (!had) m.set(k, [i])
    else if (!had.includes(i)) had.push(i)
  }
  for (const raw of lists) {
    const l = checkList(raw)
    if (!l) continue
    const i = ix.lists.length
    const { domains, addresses, ...meta } = l
    ix.lists.push({ ...meta, domainCount: domains.length, addressCount: addresses.length })
    for (const d of domains) put(ix.domains, d, i)
    for (const a of addresses) put(ix.addresses, a, i)
  }
  return ix
}

/** A listing that a warning shows. */
export interface Hit {
  kind: 'site' | 'address'
  /** the site's host, or the address (checksummed) */
  value: string
  /** what the list names: the host itself or one above it, or the address */
  entry: string
  list: ListMeta
}

/** The listings of a site, by its host or a host above it (never a single label). */
export function siteHits(ix: ListIndex, site: string): Hit[] {
  const host = hostOf(site)
  if (!host) return []
  const out: Hit[] = []
  const labels = host.split('.')
  for (let i = 0; i <= labels.length - 2; i++) {
    const entry = labels.slice(i).join('.')
    if (!SHARED_HOSTS.has(entry)) for (const s of ix.sites) if (s.hosts.has(entry)) out.push({ kind: 'site', value: host, entry, list: ix.lists[s.list] })
    for (const n of ix.domains.get(entry) ?? []) out.push({ kind: 'site', value: host, entry, list: ix.lists[n] })
  }
  return out
}

/** The listings of addresses, each address once. */
export function addressHits(ix: ListIndex, addresses: string[]): Hit[] {
  const out: Hit[] = []
  const seen = new Set<string>()
  for (const a of addresses) {
    const k = a.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    for (const n of ix.addresses.get(k) ?? []) out.push({ kind: 'address', value: getAddress(a), entry: getAddress(a), list: ix.lists[n] })
  }
  return out
}

/** Every address a decoded transaction calls or pays, or makes an owner: the addresses the lists
 * are checked against. The Safe's calls to itself name no other address. */
export function targetsOf(d: Decoded): Address[] {
  switch (d.kind) {
    case 'eth':
      return [d.to]
    case 'erc20':
      return [d.token, d.to]
    case 'allowance':
      return [d.token, d.spender]
    case 'approval':
      return d.approval.kind === 'all' ? [d.approval.collection, d.approval.operator] : [d.approval.token, d.approval.spender]
    case 'batch':
      return d.calls.flatMap((c) => targetsOf(c.decoding.decoded))
    case 'exec':
      return [d.to, ...targetsOf(d.inner.decoded)]
    case 'approve':
      return [d.to]
    case 'raw':
      return [d.to]
    case 'owners':
      return d.change.kind === 'add' ? [d.change.owner] : d.change.kind === 'swap' ? [d.change.newOwner] : []
    default:
      return []
  }
}

/** The lists an update kept, as kept: indexLists checks them. */
async function updatedLists(db: IDBDatabase): Promise<WarningList[]> {
  const updated = await setting<unknown>(db, UPDATED).catch(() => undefined)
  return Array.isArray(updated) ? (updated as WarningList[]) : []
}

/** The lists in use, as Settings names them: the bundled ones (their sites not loaded) and those an
 * update kept. */
export async function activeLists(db: IDBDatabase): Promise<ListMeta[]> {
  return [...BUNDLED.map(metaOf), ...indexLists(await updatedLists(db)).lists]
}

// --- what the lists check, as Settings says it ---

export const TEXTS = {
  /** what a warning list is */
  purpose: 'Warning lists name sites and addresses that people have reported for phishing, scams or stolen funds.',
  none: 'This version carries no warning list yet and downloads none, so nothing is checked against one.',
  sitesAll: 'A site that connects or asks you for something is checked against the lists below.',
  sitesSome: (names: string) => `A site that connects or asks you for something is checked against the lists below that name sites: ${names}.`,
  sitesNone: 'None of the lists below names a site, so sites aren’t checked against them.',
  addressesToo: 'So are the address you send to and the addresses a site’s request or a queued transaction calls.',
  addressesAll: 'The address you send to and the addresses a site’s request or a queued transaction calls are checked against the lists below.',
  addressesSome: (names: string) => `The address you send to and the addresses a site’s request or a queued transaction calls are checked against the lists below that name addresses: ${names}.`,
  addressesNone: (one: boolean) =>
    one
      ? 'The list below names no addresses, so the address you send to isn’t checked against it.'
      : 'None of the lists below names an address, so the address you send to isn’t checked against them.',
  /** what a recipient is checked against in any case (lib/recipients.ts) */
  recipients: 'A recipient is compared with your address book and the addresses you sent to before: one that only looks like one of them gets a warning.',
  local: 'The check runs in this browser: nothing is sent anywhere for it. A warning names its list; Winterlock hasn’t checked the listings itself. No warning doesn’t mean a site or address is safe.',
}

/** The lists' names, as a sentence lists them. */
const names = (ls: Pick<ListMeta, 'name'>[]) => (ls.length < 2 ? (ls[0]?.name ?? '') : `${ls.slice(0, -1).map((l) => l.name).join(', ')} and ${ls[ls.length - 1].name}`)

/** What the lists in use check, from their contents, as Settings says it: sites only if a list names
 * a site, addresses only if a list names an address; and what a recipient is compared with in any
 * case. A list that ships with addresses changes the sentences by itself. */
export function coverage(lists: Pick<ListMeta, 'name' | 'domainCount' | 'addressCount'>[]): string[] {
  if (!lists.length) return [TEXTS.purpose, TEXTS.none, TEXTS.recipients]
  const sites = lists.filter((l) => l.domainCount > 0)
  const addresses = lists.filter((l) => l.addressCount > 0)
  const out = [TEXTS.purpose]
  out.push(sites.length === lists.length ? TEXTS.sitesAll : sites.length ? TEXTS.sitesSome(names(sites)) : TEXTS.sitesNone)
  if (addresses.length === lists.length) out.push(sites.length === lists.length ? TEXTS.addressesToo : TEXTS.addressesAll)
  else out.push(addresses.length ? TEXTS.addressesSome(names(addresses)) : TEXTS.addressesNone(lists.length === 1))
  out.push(TEXTS.recipients, TEXTS.local)
  return out
}

// --- the allowlist ---

export interface Allowed {
  kind: Hit['kind']
  value: string
  at: number
}

const allowKey = (kind: Hit['kind'], value: string) => `${ALLOW}${kind}:${value.toLowerCase()}`

export async function allowlist(db: IDBDatabase): Promise<Allowed[]> {
  const rows = await all<{ key: string; value: Allowed }>(db, 'settings', IDBKeyRange.bound(ALLOW, `${ALLOW}￿`))
  return rows.map((r) => r.value).sort((a, b) => a.value.localeCompare(b.value))
}

/** Stops the warnings about this site (its host, not the hosts beside it) or this address. */
export function allow(db: IDBDatabase, h: Pick<Hit, 'kind' | 'value'>): Promise<void> {
  return putSetting(db, allowKey(h.kind, h.value), { kind: h.kind, value: h.value, at: Date.now() } satisfies Allowed)
}

/** Warns about it again. */
export function unallow(db: IDBDatabase, kind: Hit['kind'], value: string): Promise<void> {
  return remove(db, 'settings', allowKey(kind, value))
}

/** The listings of a site and of addresses that the member hasn't allowed. */
export async function listHits(db: IDBDatabase, p: { site?: string | null; addresses?: string[] }): Promise<Hit[]> {
  // a site is looked up in the bundled lists too, whose sites load on the first such check
  const bundled = p.site ? await Promise.all(BUNDLED.map(async (b) => ({ list: metaOf(b), hosts: await b.sites() }))) : []
  const ix = indexLists(await updatedLists(db), bundled)
  if (!ix.lists.length) return []
  const hits = [...(p.site ? siteHits(ix, p.site) : []), ...addressHits(ix, p.addresses ?? [])]
  if (!hits.length) return hits
  const ok = new Set((await allowlist(db)).map((a) => `${a.kind}:${a.value.toLowerCase()}`))
  return hits.filter((h) => !ok.has(`${h.kind}:${h.value.toLowerCase()}`))
}
