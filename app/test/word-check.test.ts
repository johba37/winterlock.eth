// The check of the 12 words written down (lib/word-check.ts): three distinct positions, each with
// four distinct choices, the right word and three of the person's own other words, shuffled by the
// randomness it is given.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Random, cryptoRandom, wordCheck } from '../src/lib/word-check'

const WORDS = ['winter', 'frost', 'ridge', 'cabin', 'harbor', 'valley', 'orbit', 'snow', 'north', 'timber', 'canyon', 'river']

/** A seeded source (a linear congruential generator), so each run is the same. */
function seeded(seed: number): Random {
  let x = seed >>> 0
  return (n) => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    return x % n
  }
}

/** Every question's shape, whatever the randomness gave. */
function checkShape(words: string[], qs: ReturnType<typeof wordCheck>) {
  expect(qs).toHaveLength(3)
  const positions = qs.map((q) => q.position)
  expect(new Set(positions).size).toBe(3)
  expect([...positions].sort((a, b) => a - b)).toEqual(positions)
  for (const q of qs) {
    expect(q.position).toBeGreaterThanOrEqual(1)
    expect(q.position).toBeLessThanOrEqual(words.length)
    expect(q.answer).toBe(words[q.position - 1])
    expect(q.choices).toHaveLength(4)
    expect(new Set(q.choices).size).toBe(4)
    expect(q.choices.filter((c) => c === q.answer)).toHaveLength(1)
    // the decoys: the person's own words at other positions, never the answer
    for (const d of q.choices.filter((c) => c !== q.answer)) {
      expect(d).not.toBe(q.answer)
      expect(words.some((w, i) => w === d && i !== q.position - 1)).toBe(true)
    }
  }
}

afterEach(() => vi.restoreAllMocks())

describe('the check of the 12 words', () => {
  it('asks three distinct positions, each with four distinct choices from the phrase', () => {
    for (let seed = 0; seed < 500; seed++) checkShape(WORDS, wordCheck(WORDS, seeded(seed)))
  })

  it('takes its decoys from the phrase, never the answer, when the phrase repeats a word', () => {
    const twice = [...WORDS.slice(0, 11), 'winter']
    for (let seed = 0; seed < 500; seed++) checkShape(twice, wordCheck(twice, seeded(seed)))
  })

  it('reaches every position and puts the answer in every place among the choices', () => {
    const positions = new Set<number>()
    const places = new Set<number>()
    for (let seed = 0; seed < 500; seed++)
      for (const q of wordCheck(WORDS, seeded(seed))) {
        positions.add(q.position)
        places.add(q.choices.indexOf(q.answer))
      }
    expect([...positions].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect([...places].sort()).toEqual([0, 1, 2, 3])
  })

  it('draws from the source it is given, the same source the same check', () => {
    const a = wordCheck(WORDS, seeded(7))
    expect(wordCheck(WORDS, seeded(7))).toEqual(a)
    // the lowest choice every time: Fisher–Yates from the end, so the order is fixed
    const low: Random = () => 0
    const qs = wordCheck(WORDS, low)
    expect(qs.map((q) => q.position)).toEqual([2, 3, 4])
    checkShape(WORDS, qs)
  })

  it('uses crypto.getRandomValues by default, and refuses its biased tail', () => {
    const spy = vi.spyOn(crypto, 'getRandomValues')
    checkShape(WORDS, wordCheck(WORDS))
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
    // 2^32 is 4 mod 12: the four highest values would favour 0 to 3, so they are drawn again
    const values = [2 ** 32 - 1, 2 ** 32 - 4, 25]
    vi.spyOn(crypto, 'getRandomValues').mockImplementation((a: any) => {
      a[0] = values.shift()!
      return a
    })
    expect(cryptoRandom(12)).toBe(1)
    expect(values).toHaveLength(0)
  })

  it('says so when a phrase has too few different words', () => {
    expect(() => wordCheck(['a', 'a', 'a', 'b', 'b', 'b'], seeded(1))).toThrow(/too few different words/)
  })
})
