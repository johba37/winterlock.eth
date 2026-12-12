// The moment a site's request that appeared by itself waits before its acting buttons act
// (lib/click-guard.ts, #90).
import { describe, expect, it } from 'vitest'
import { GUARD_MS, ignored } from '../src/lib/click-guard'

describe('a request that appeared by itself (#90)', () => {
  const shown = 10_000

  it('ignores a press for GUARD_MS after it appears, by pointer or keyboard', () => {
    expect(GUARD_MS).toBe(1000)
    for (const at of [0, 1, 500, 999]) {
      expect(ignored(shown + at, shown, shown + at - 50)).toBe(true)
      // the keyboard's Enter or Space: no pointerdown of its own
      expect(ignored(shown + at, shown, null)).toBe(true)
    }
  })

  it('takes a press begun after it appeared, once the moment is over', () => {
    expect(ignored(shown + 1000, shown, shown + 900)).toBe(false)
    expect(ignored(shown + 5000, shown, shown + 4900)).toBe(false)
    expect(ignored(shown + 1000, shown, null)).toBe(false)
  })

  it('ignores a press begun before it appeared, however long it was held', () => {
    expect(ignored(shown + 1500, shown, shown - 1)).toBe(true)
    expect(ignored(shown + 60_000, shown, shown - 200)).toBe(true)
  })
})
