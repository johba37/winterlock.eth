// The check of a written copy of the 12 words: a few positions, each asking "Word #n" with four
// choices, the right word and decoys drawn from the person's own other words, so that it checks the
// order as well as the words.

/** A whole number from 0 to n − 1, each equally likely. */
export type Random = (n: number) => number

/** crypto.getRandomValues, without the bias of a plain remainder. */
export function cryptoRandom(n: number): number {
  const r = new Uint32Array(1)
  const limit = 2 ** 32 - (2 ** 32 % n)
  do crypto.getRandomValues(r)
  while (r[0] >= limit)
  return r[0] % n
}

/** One question of the check: the word at `position` (from 1), among `choices`. */
export interface WordQuestion {
  position: number
  answer: string
  choices: string[]
}

/** `xs` in a random order (Fisher–Yates). */
function shuffled<T>(xs: T[], random: Random): T[] {
  const out = [...xs]
  for (let i = out.length - 1; i > 0; i--) {
    const j = random(i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** `count` questions at distinct positions of `words`, in order, each with `size` distinct choices:
 * the word there and decoys from the phrase's other positions, never the word itself, shuffled. */
export function wordCheck(words: string[], random: Random = cryptoRandom, count = 3, size = 4): WordQuestion[] {
  const positions = shuffled(
    words.map((_, i) => i),
    random,
  )
    .slice(0, count)
    .sort((a, b) => a - b)
  return positions.map((at) => {
    const answer = words[at]
    // the other positions' words, once each, without the answer (a phrase may repeat a word)
    const others = [...new Set(words.filter((w, i) => i !== at && w !== answer))]
    if (others.length < size - 1) throw new Error('These words have too few different words for the check.')
    const decoys = shuffled(others, random).slice(0, size - 1)
    return { position: at + 1, answer, choices: shuffled([answer, ...decoys], random) }
  })
}
