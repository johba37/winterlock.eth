// How the member's click signs at a nonce, from this browser's key log there (lib/last-key.ts): a
// click while a key is to spare or for the same hash again, a hold for the last key, nothing when
// no key is left for it. The key log is stand-in uses of one tree.

import { describe, expect, it } from 'vitest'
import { keysAt, signStep } from '../src/lib/last-key'

// nonces 3 to 10, two keys each: nonce n's keys are 2·(n − 3) and the one after it
const tree = { start: 3, height: 4 }
const H1 = `0x${'a1'.repeat(32)}`
const H2 = `0x${'b2'.repeat(32)}`
const H3 = `0x${'c3'.repeat(32)}`
const use = (keyIndex: number, hash: string) => ({ keyIndex, hash: hash as `0x${string}` })

describe('this browser’s keys at a nonce, and how a signature there is asked for', () => {
  it('no key used at the nonce: a click, whatever is signed', () => {
    // uses at the nonces before and after don't count
    const k = keysAt(tree, [use(0, H1), use(1, H2), use(4, H3)], 4)
    expect(k).toEqual({ nonce: 4, left: 2, signed: [] })
    expect(signStep(k, H1)).toBe('click')
    expect(signStep(k)).toBe('click')
  })

  it('one key used: the last one is a hold; the same hash again is a click', () => {
    const k = keysAt(tree, [use(2, H1)], 4)
    expect(k).toEqual({ nonce: 4, left: 1, signed: [H1] })
    expect(signStep(k, H2)).toBe('hold')
    // a cancel whose hash isn't known yet counts as a new transaction
    expect(signStep(k)).toBe('hold')
    // the key that signed it signs it again: the same signature, no key used
    expect(signStep(k, H1)).toBe('click')
    expect(signStep(k, H1.toUpperCase().replace('0X', '0x'))).toBe('click')
    // the second key of the nonce counts the same as the first
    expect(signStep(keysAt(tree, [use(3, H1)], 4), H2)).toBe('hold')
  })

  it('both keys used: none for another transaction; either hash again is a click', () => {
    const k = keysAt(tree, [use(2, H1), use(3, H2)], 4)
    expect(k).toEqual({ nonce: 4, left: 0, signed: [H1, H2] })
    expect(signStep(k, H3)).toBe('none')
    expect(signStep(k)).toBe('none')
    expect(signStep(k, H1)).toBe('click')
    expect(signStep(k, H2)).toBe('click')
  })

  it('a nonce outside the tree, or no tree: can’t be told, the button stays as it is', () => {
    expect(keysAt(tree, [], 2)).toEqual({ nonce: 2, left: null, signed: [] })
    expect(keysAt(tree, [], 11).left).toBeNull()
    expect(signStep(keysAt(tree, [], 11), H1)).toBeNull()
    expect(signStep(null, H1)).toBeNull()
  })
})
