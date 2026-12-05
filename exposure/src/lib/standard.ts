// Recognising the standard owner: SphincsOwnerAccount of nconsigny/SPHINCS- (61b63f1, MIT; vendored
// unchanged in contracts/src/vendor/sphincs-minus/), a Safe owner that checks a stateless
// hash-based signature with a shared verifier. Its key (pkSeed, pkRoot), the verifier and a frame
// module are immutables in its code; there is no admin, no upgrade and no way to change them. It
// signs for a Safe only through isValidSignature, which STATICCALLs the verifier. A nonzero frame
// module adds a second path, EIP-8141 frame transactions verified by that module's code, which this
// check doesn't analyse.
//
// Its address depends on whoever deployed it, so the check recognises it by its code: the runtime
// code without its CBOR metadata, with the immutables' words zeroed, has the keccak256 of a known
// build. Two builds are known: Winterlock's (contracts/foundry.toml at b039c1e) and upstream's own
// (its foundry.toml at 61b63f1). The verifier it names must have the code of a known build of a
// leanSphincs verifier, compared the same way. test/standard.test.ts checks these tables against
// test/vectors/standard-owner.json, where each build's code and the Sepolia deployments it matches
// are recorded; test/live.test.ts re-reads those deployments when EXPOSURE_LIVE=1.

import { type Address, type Hex, getAddress, keccak256 } from 'viem'
import type { WinterlockKeyType } from './winterlock'

export type StandardBuild = 'winterlock' | 'upstream'

export interface StandardOwnerBuild {
  build: StandardBuild
  /** bytes of runtime code without the CBOR metadata */
  length: number
  /** keccak256 of that code with the immutables' words zeroed */
  codeHash: Hex
  /** byte offsets of each immutable's 32-byte words */
  immutables: { pkSeed: readonly number[]; pkRoot: readonly number[]; verifier: readonly number[]; frameModule: readonly number[] }
}

export const STANDARD_OWNER_BUILDS: readonly StandardOwnerBuild[] = [
  {
    build: 'winterlock',
    length: 1692,
    codeHash: '0x1536456f3873e6a9ff2d4abe44c2b5c209232d603956e7db34be60448c5a2e4a',
    immutables: { pkSeed: [524, 840, 1244], pkRoot: [151, 880, 1280], verifier: [332, 988, 1316], frameModule: [473, 1133] },
  },
  {
    build: 'upstream',
    length: 1409,
    codeHash: '0x357c06b5d0d053faa42c1b505bf9f3221a7ac831e39b686c13cf39edf4620a68',
    immutables: { pkSeed: [150, 340, 585, 1236], pkRoot: [375, 620, 1133, 1274], verifier: [413, 658, 732, 1361], frameModule: [210, 283, 528] },
  },
]

export interface StatelessVerifier {
  name: string
  /** the signature scheme it verifies; how the keys were made is the signer's matter, not the verifier's */
  scheme: WinterlockKeyType
  build: StandardBuild
  length: number
  /** keccak256 of its runtime code without the CBOR metadata */
  codeHash: Hex
}

/** Known builds of the leanSphincs verifiers: `verify(bytes32 pkSeed, bytes32 pkRoot, bytes32 message, bytes sig)`. */
export const STATELESS_VERIFIERS: readonly StatelessVerifier[] = [
  { name: 'LeanSphincsAsm', scheme: 'leanSphincs', build: 'winterlock', length: 4068, codeHash: '0x784b4f1ba9f51f92a0686e72c15622a07fd2c04f5d1693bebfb495ad18df4fe5' },
  { name: 'LeanSphincsFAsm', scheme: 'leanSphincs-f', build: 'winterlock', length: 3878, codeHash: '0xb59b6b76b48e044cf44e6932e23214a38182eb7e15227823efcabf4f633a71ae' },
  { name: 'LeanSphincsFAsm', scheme: 'leanSphincs-f', build: 'upstream', length: 3701, codeHash: '0x0b8fcb8c92f8fa67f8c9a0218b460268f360fa043146ec4f4da643539f99178f' },
  { name: 'LeanSphincsAsm', scheme: 'leanSphincs', build: 'upstream', length: 3827, codeHash: '0x202febe038b47f47ce154774d95e2b34183c815c80f3186b34bc3fbd9b8e1e42' },
]

const hex = (h: string) => h.slice(2).toLowerCase()

/** Runtime code without its CBOR metadata (its length is in the last two bytes), or null if the
 * code doesn't end in metadata. */
export function stripMetadata(code: Hex): string | null {
  const c = hex(code)
  if (c.length < 4 || c.length % 2) return null
  const n = Number.parseInt(c.slice(-4), 16)
  const start = c.length - 4 - 2 * n
  // a CBOR map of one to three entries
  if (n < 1 || start < 0 || !/^a[1-3]$/.test(c.slice(start, start + 2))) return null
  return c.slice(0, start)
}

export interface StandardOwner {
  build: StandardBuild
  /** the stateless public key as the contracts take it: P (pkSeed's high half) ‖ root (pkRoot's) */
  key: Hex
  verifier: Address
  frameModule: Address
}

/** The standard owner in `code`: its build, key, verifier and frame module, or null if the code
 * isn't a known build of SphincsOwnerAccount. */
export function standardOwnerOf(code: Hex): StandardOwner | null {
  const c = stripMetadata(code)
  if (c === null) return null
  for (const b of STANDARD_OWNER_BUILDS) {
    if (c.length !== b.length * 2) continue
    const words: Record<keyof StandardOwnerBuild['immutables'], string> = { pkSeed: '', pkRoot: '', verifier: '', frameModule: '' }
    let masked = c
    let consistent = true
    for (const [name, offsets] of Object.entries(b.immutables) as [keyof StandardOwnerBuild['immutables'], readonly number[]][]) {
      for (const o of offsets) {
        const w = c.slice(2 * o, 2 * o + 64)
        if (words[name] === '') words[name] = w
        else if (words[name] !== w) consistent = false
        masked = masked.slice(0, 2 * o) + '0'.repeat(64) + masked.slice(2 * o + 64)
      }
    }
    if (!consistent || keccak256(`0x${masked}`) !== b.codeHash) continue
    // the constructor refuses a key with a low half set; an address word has 12 zero bytes first
    if (!/0{32}$/.test(words.pkSeed) || !/0{32}$/.test(words.pkRoot)) return null
    if (!/^0{24}/.test(words.verifier) || !/^0{24}/.test(words.frameModule)) return null
    return {
      build: b.build,
      key: `0x${words.pkSeed.slice(0, 32)}${words.pkRoot.slice(0, 32)}`,
      verifier: getAddress(`0x${words.verifier.slice(24)}`),
      frameModule: getAddress(`0x${words.frameModule.slice(24)}`),
    }
  }
  return null
}

/** The known verifier build whose code `code` is, or null. */
export function statelessVerifierOf(code: Hex): StatelessVerifier | null {
  const c = stripMetadata(code)
  if (c === null) return null
  const h = keccak256(`0x${c}`)
  return STATELESS_VERIFIERS.find((v) => v.length * 2 === c.length && v.codeHash === h) ?? null
}
