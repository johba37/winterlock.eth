// The member's own Safe (lib/solo.ts): Safe's proxy creation code as pinned, and the address of a
// fixed owner's Safe, pinned too (a change would leave funds sent to the old address behind). The
// relayer's tests check it against the relayer's own computation (relayer/test/solo.test.ts), and
// the fork tests against Safe's factory itself (e2e/admin-solo.spec.ts).

import { getAddress, keccak256 } from 'viem'
import { describe, expect, it } from 'vitest'
import { PROXY_CREATION_CODE, SAFE_141, SOLO_SALT_NONCE, creationAddress, isSoloSafe, soloCreation, soloSafe } from '../src/lib/solo'

const OWNER = getAddress('0x4896d2dA92365388A0f9FA553c23dD50361d986a')

describe('the member’s own Safe', () => {
  it('pins Safe’s v1.4.1 proxy creation code', () => {
    expect((PROXY_CREATION_CODE.length - 2) / 2).toBe(486)
    expect(keccak256(PROXY_CREATION_CODE)).toBe('0x1856e0ee08399d74e0ea0b03adca210aeade6f748969ac023cdcb4dd62dcaf5f')
  })

  it('is the 1-of-1 SafeL2 of the signer, at its pinned address', () => {
    const c = soloCreation(OWNER)
    expect(c).toEqual({ singleton: SAFE_141.singletonL2, owners: [OWNER], threshold: 1, fallbackHandler: SAFE_141.fallbackHandler, saltNonce: SOLO_SALT_NONCE.toString() })
    const own = soloSafe(OWNER)
    expect(own).toBe('0x7e3ad4Cd7d0f546c22aA19635066cfA859fD12c1')
    expect(isSoloSafe(own.toLowerCase() as `0x${string}`, OWNER)).toBe(true)
    // another owner or another salt: another Safe
    expect(soloSafe(getAddress('0x0000000000000000000000000000000000000001'))).not.toBe(own)
    expect(creationAddress({ ...c, saltNonce: '0' })).not.toBe(own)
  })
})
