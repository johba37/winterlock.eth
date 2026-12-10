// Requests per minute, per client address and per Safe: a quote costs the relayer a simulation.
// In memory; a restart forgets them.

export class RateLimit {
  private hits = new Map<string, number[]>()

  constructor(private readonly windowMs = 60_000) {}

  /** Counts a request under `key` if fewer than `max` came in the window; false if over. */
  take(key: string, max: number, now = Date.now()): boolean {
    const since = now - this.windowMs
    const list = (this.hits.get(key) ?? []).filter((t) => t > since)
    if (list.length >= max) {
      this.hits.set(key, list)
      return false
    }
    list.push(now)
    this.hits.set(key, list)
    return true
  }

  /** Whether a request under `key` would be taken now, without counting it. */
  room(key: string, max: number, now = Date.now()): boolean {
    const since = now - this.windowMs
    return (this.hits.get(key) ?? []).filter((t) => t > since).length < max
  }

  /** Forgets keys with no recent requests. */
  sweep(now = Date.now()) {
    const since = now - this.windowMs
    for (const [k, list] of this.hits) if (!list.some((t) => t > since)) this.hits.delete(k)
  }
}
