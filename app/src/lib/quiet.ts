// Sites that flood the member with requests (lib/dapp-ext.ts). Two rules, kept in this panel's
// memory only, so they start afresh when it opens:
//
//   - at most QUIET.waitingPerSite of a site's requests wait for the member at once: another one
//     is refused at once, with EIP-1474's "limit exceeded" (-32005);
//   - once the member has rejected QUIET.rejects of a site's requests within QUIET.withinMs, the
//     site is quieted for QUIET.forMs: its requests that need the member are refused at once
//     (4001), without being shown. A bar says so, and the member can allow them again sooner.
// The site hears "the user", EIP-1193's word, not "the member" (#81).
//
// A site is its origin as lib/dapp-ext.ts names it: the browser's word for a page, a WalletConnect
// dapp's own URL or name.

import { RpcFail } from './dapp'

export const QUIET = { waitingPerSite: 4, rejects: 3, withinMs: 120_000, forMs: 300_000 }

/** EIP-1474's "limit exceeded". */
export const LIMIT_EXCEEDED = -32005

interface State {
  /** when the member rejected its recent requests */
  rejected: number[]
  /** quieted until then */
  until?: number
}

const bySite = new Map<string, State>()
const watchers = new Set<() => void>()

export function watchQuiet(f: () => void): () => void {
  watchers.add(f)
  return () => watchers.delete(f)
}
const notify = () => {
  for (const f of watchers) f()
}

/** The member rejected one of the site's requests: the third within two minutes quiets it. */
export function noteRejected(origin: string, now = Date.now()) {
  const s = bySite.get(origin) ?? { rejected: [] }
  if (s.until !== undefined && s.until > now) return
  s.until = undefined
  s.rejected = [...s.rejected.filter((t) => now - t < QUIET.withinMs), now]
  if (s.rejected.length >= QUIET.rejects) {
    s.until = now + QUIET.forMs
    s.rejected = []
  }
  bySite.set(origin, s)
  if (s.until !== undefined) notify()
}

/** Why a new request of the site is refused at once, or null. `waiting`: how many of its requests
 * wait for the member now. */
export function quietRefusal(origin: string, waiting: number, now = Date.now()): RpcFail | null {
  const until = bySite.get(origin)?.until
  if (until !== undefined && until > now) {
    const minutes = Math.max(1, Math.ceil((until - now) / 60_000))
    return new RpcFail(4001, `the user rejected ${QUIET.rejects} of this site’s requests within two minutes: Winterlock refuses its requests for ${minutes} more minute${minutes === 1 ? '' : 's'}`)
  }
  if (waiting >= QUIET.waitingPerSite) {
    return new RpcFail(LIMIT_EXCEEDED, `${waiting} of this site’s requests are waiting for the user already: ask again once they are answered`)
  }
  return null
}

/** The sites quieted now, and until when. */
export function quietSites(now = Date.now()): { origin: string; until: number }[] {
  const out: { origin: string; until: number }[] = []
  for (const [origin, s] of bySite) {
    if (s.until !== undefined && s.until > now) out.push({ origin, until: s.until })
  }
  return out.sort((a, b) => a.until - b.until)
}

/** The member lets the site ask again now. */
export function allowAgain(origin: string) {
  bySite.delete(origin)
  notify()
}
