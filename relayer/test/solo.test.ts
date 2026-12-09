// The app's own Safe for a member (app/src/lib/solo.ts) and the relayer's computation of a Safe to
// create (src/safe-create.ts): the same parameters, the same address, and the same proxy code as
// the relayer reads from Safe's factory. The fork test checks the address against the factory itself.

import { getAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { PROXY_CREATION_CODE, SOLO_SALT_NONCE, soloCreation, soloSafe } from '../../app/src/lib/solo.ts'
import { SAFE_141, parseCreation, safeAddress } from '../src/safe-create.ts'

describe('the app’s own Safe for a member', () => {
  it('is the Safe the relayer would create for its parameters', () => {
    for (const owner of ['0x4896d2dA92365388A0f9FA553c23dD50361d986a', '0x0000000000000000000000000000000000000001'].map((a) => getAddress(a))) {
      const c = soloCreation(owner)
      expect(c.singleton).toBe(SAFE_141.singletonL2)
      expect(c.fallbackHandler).toBe(SAFE_141.fallbackHandler)
      const parsed = parseCreation(c)
      expect(parsed).toEqual({ owners: [owner], threshold: 1, saltNonce: SOLO_SALT_NONCE })
      expect(safeAddress(parsed, PROXY_CREATION_CODE)).toBe(soloSafe(owner))
    }
  })
})
