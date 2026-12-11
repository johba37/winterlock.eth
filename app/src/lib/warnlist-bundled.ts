// The warning list that comes with this version (lib/warning-lists.ts, BUNDLED): PhishDestroy's
// "Primary" feed of reported sites, domains only, from https://github.com/phishdestroy/destroylist
// (MIT). scripts/update-warnlist.mjs makes the copy from one commit of theirs:
//   - src/data/phishdestroy.txt: the hosts, one per line, in byte order;
//   - src/data/phishdestroy.json: its source, commit, date, license and count, which Settings and
//     the warnings show without loading the hosts;
//   - public/third-party/phishdestroy-destroylist.txt: their license, shipped with the app.
// Nothing is fetched at run time. The hosts are a chunk of their own, loaded on the first check of
// a site and kept for the page; they are looked up in that one string, by binary search, without
// a string or a set entry for each host.

import meta from '../data/phishdestroy.json'
import type { BundledList } from './warning-lists'

/** Hosts, looked up whole. */
export interface HostSet {
  readonly size: number
  has(host: string): boolean
}

/** The hosts in `text`, one per line in byte order (a line may end in "\r"). */
export function sortedHosts(text: string): HostSet {
  let n = 0
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++
  if (text.length && !text.endsWith('\n')) n++
  // where each line starts, and one past the last line's end ("\n" included)
  const starts = new Uint32Array(n + 1)
  for (let k = 1, i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts[k++] = i + 1
  starts[n] = text.endsWith('\n') ? text.length : text.length + 1
  /** `host` against line `i`: negative, zero or positive as it sorts before, with or after it. */
  const compare = (host: string, i: number): number => {
    const a = starts[i]
    let b = starts[i + 1] - 1
    if (b > a && text.charCodeAt(b - 1) === 13) b--
    const m = Math.min(host.length, b - a)
    for (let j = 0; j < m; j++) {
      const d = host.charCodeAt(j) - text.charCodeAt(a + j)
      if (d) return d
    }
    return host.length - (b - a)
  }
  return {
    size: n,
    has(host: string) {
      let lo = 0
      let hi = n - 1
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1
        const d = compare(host, mid)
        if (!d) return true
        if (d < 0) hi = mid - 1
        else lo = mid + 1
      }
      return false
    },
  }
}

let loading: Promise<HostSet> | null = null

/** PhishDestroy's hosts, loaded once per page. */
function phishDestroyHosts(): Promise<HostSet> {
  return (loading ??= import('../data/phishdestroy.txt?raw').then(
    (m) => sortedHosts(m.default),
    (e) => {
      loading = null
      throw e
    },
  ))
}

export const PHISHDESTROY: BundledList = {
  name: meta.name,
  date: meta.date,
  source: meta.source,
  dispute: meta.dispute,
  license: meta.license,
  domainCount: meta.hosts,
  addressCount: 0,
  sites: phishDestroyHosts,
}
