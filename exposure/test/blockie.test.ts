// The address pictures against vectors from the original ethereum-blockies (test/vectors/blockies.json,
// made by running its blockies.js as published).

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { blockie } from '../src/page/blockie'

const { vectors } = JSON.parse(readFileSync(new URL('vectors/blockies.json', import.meta.url), 'utf8')) as {
  vectors: { address: string; color: string; bgcolor: string; spotcolor: string; cells: string }[]
}

describe('blockie', () => {
  it('draws what the original draws', () => {
    expect(vectors.length).toBeGreaterThanOrEqual(10)
    for (const v of vectors) {
      const b = blockie(v.address)
      expect({ color: b.color, bgcolor: b.bgcolor, spotcolor: b.spotcolor, cells: b.cells.join('') }).toEqual({
        color: v.color,
        bgcolor: v.bgcolor,
        spotcolor: v.spotcolor,
        cells: v.cells,
      })
    }
  })

  it('is the same for any case of the address, and mirrored', () => {
    const a = '0xA8B1581F7DDF0DE335828Ba68aEBb4C0D53A1Cc5'
    expect(blockie(a)).toEqual(blockie(a.toLowerCase()))
    const { cells } = blockie(a)
    for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) expect(cells[y * 8 + x]).toBe(cells[y * 8 + 7 - x])
  })
})
