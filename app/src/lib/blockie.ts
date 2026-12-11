// The address pictures Etherscan and Safe's app draw, so a member knows a Safe again across apps:
// ethereum-blockies (github.com/ethereum/blockies, blockies.js; WTFPL), written out so the app needs
// no package. An xorshift generator, seeded with the lowercase address, picks a colour, a
// background colour and a spot colour, then an 8x8 grid whose left half is mirrored to the right.
// The same as exposure/src/page/blockie.ts, whose test checks it against the original's vectors
// (exposure/test/blockie.test.ts); keep the two alike.

export interface Blockie {
  color: string
  bgcolor: string
  spotcolor: string
  /** 64 cells, row by row: 0 background, 1 colour, 2 spot colour. */
  cells: number[]
}

export function blockie(address: string): Blockie {
  const seed = address.toLowerCase()
  // the original keeps these as plain numbers, not int32: the shifts truncate, the sums don't
  const r = [0, 0, 0, 0]
  for (let i = 0; i < seed.length; i++) r[i % 4] = (r[i % 4] << 5) - r[i % 4] + seed.charCodeAt(i)
  const rand = () => {
    const t = r[0] ^ (r[0] << 11)
    r[0] = r[1]
    r[1] = r[2]
    r[2] = r[3]
    r[3] = r[3] ^ (r[3] >> 19) ^ t ^ (t >> 8)
    return (r[3] >>> 0) / ((1 << 31) >>> 0)
  }
  const colour = () => {
    const h = Math.floor(rand() * 360)
    const s = rand() * 60 + 40
    const l = (rand() + rand() + rand() + rand()) * 25
    return `hsl(${h},${s}%,${l}%)`
  }
  const color = colour()
  const bgcolor = colour()
  const spotcolor = colour()
  const cells: number[] = []
  for (let y = 0; y < 8; y++) {
    const half: number[] = []
    for (let x = 0; x < 4; x++) half.push(Math.floor(rand() * 2.3))
    cells.push(...half, ...[...half].reverse())
  }
  return { color, bgcolor, spotcolor, cells }
}
