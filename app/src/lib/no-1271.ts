// Winterlock's own list of dapps known not to accept EIP-1271 signatures, which are the only
// signatures a Safe gives: a message signed for one of them costs the member time and works
// nowhere. Each entry rests on the dapp's own public docs or issue tracker, cited in `source`, and
// says when that was last checked. A dapp that isn't listed may refuse a Safe's signature too: the
// list only saves a signature where it is known not to work.
//
// The list is empty: by 2026-12-11 no dapp's own docs or issues were found that say plainly that it
// doesn't accept EIP-1271 signatures. Add an entry only with such a source.

/** A dapp that, by its own public word, doesn't accept EIP-1271 signatures. */
export interface No1271 {
  /** the dapp's name */
  name: string
  /** the hosts it answers on; their subdomains count too */
  hosts: string[]
  /** what the source says, in a few words of Winterlock's own */
  note: string
  /** the dapp's own docs or issue that says it */
  source: string
  /** when the source was last read: YYYY-MM-DD */
  lastChecked: string
}

export const NO_1271: No1271[] = []

/** The list's entry for a site's origin (a URL), or null. A WalletConnect dapp's URL is its own
 * word: the entry then says only what that dapp claims to be. */
export function no1271For(origin: string, list: No1271[] = NO_1271): No1271 | null {
  let host: string
  try {
    host = new URL(origin).hostname.toLowerCase()
  } catch {
    return null
  }
  return list.find((e) => e.hosts.some((h) => host === h.toLowerCase() || host.endsWith(`.${h.toLowerCase()}`))) ?? null
}
