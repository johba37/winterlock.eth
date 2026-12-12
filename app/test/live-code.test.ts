// Live, skipped unless LIVE_CODE=1: the code the app relies on, read on every configured chain
// (chains.ts) over its default endpoint. Safe v1.4.1's contracts against the app's own pins: the
// SafeL2 singleton and the proxy factory's proxyCreationCode (solo.ts), MultiSendCallOnly
// (safe.ts), the default fallback handlers (safe-undo.ts), and SimulateTxAccessor, which the
// relayer's quote calls. And our three contracts, at the addresses the core names (AdminOwner's code
// and the leanSphincs-f verifier) and the D6 verifier's (README.md), against the bytes their proofs
// are about (check-proofs.py): on the chains they are deployed on.
//
//   LIVE_CODE=1 npx vitest run test/live-code.test.ts
//
// Read-only: eth_getCode and one eth_call per chain. OP Sepolia's endpoint can answer empty code
// for a while from a lagging node, so an empty answer is asked again before it counts.

import { readFileSync } from 'node:fs'
import { type Address, type Hex, bytesToHex, createPublicClient, getAddress, http, keccak256, parseAbi } from 'viem'
import { describe, expect, it } from 'vitest'
import production from '../../contracts/production.json'
import { CHAINS, type ChainConfig } from '../src/lib/chains'
import { MULTISEND } from '../src/lib/safe'
import { DEFAULT_HANDLER } from '../src/lib/safe-undo'
import { PROXY_CREATION_CODE, SAFE_141 } from '../src/lib/solo'
import { directCore } from './helpers'

/** keccak256 of the runtime code, as safe-global/safe-deployments lists it for v1.4.1 */
const SAFE_L2_HASH: Hex = '0xb1f926978a0f44a2c0ec8fe822418ae969bd8c3f18d61e5103100339894f81ff'
const SIMULATE_TX_ACCESSOR = { address: getAddress('0x3d4BA2E0884aa488718476ca2FB8Efc291A46199'), codeHash: '0x91f82615581fc73b190b83d72e883608b25e392f72322035df1b13d51766cf8d' as Hex }
/** The D6 verifier (README.md, check-proofs.py): AdminOwner's code names it. */
const WOTS_D6 = getAddress(production.contracts.WotsVerifierD6.address)
// To check our contracts on all three mainnets after deployment also set LIVE_MAINNET_CODE=1.

const proved = (path: string): Hex => `0x${readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').trim()}` as Hex

async function codeAt(c: ChainConfig, address: Address): Promise<Hex> {
  const client = createPublicClient({ transport: http(c.defaultRpc) })
  for (let i = 0; ; i++) {
    const code = (await client.getCode({ address })) ?? '0x'
    if (code !== '0x' || i >= 4) return code
    await new Promise((r) => setTimeout(r, 3_000))
  }
}

describe.skipIf(!process.env.LIVE_CODE)('the code the app relies on, on every configured chain (live)', () => {
  for (const c of CHAINS) {
    it(`${c.name} (${c.id}): Safe v1.4.1 as the app pins it`, async () => {
      const client = createPublicClient({ transport: http(c.defaultRpc) })
      expect(await client.getChainId()).toBe(c.id)
      expect(keccak256(await codeAt(c, SAFE_141.singletonL2))).toBe(SAFE_L2_HASH)
      expect(keccak256(await codeAt(c, MULTISEND.address))).toBe(MULTISEND.codeHash)
      expect(keccak256(await codeAt(c, SIMULATE_TX_ACCESSOR.address))).toBe(SIMULATE_TX_ACCESSOR.codeHash)
      for (const [version, h] of Object.entries(DEFAULT_HANDLER)) expect(keccak256(await codeAt(c, h.address)), `handler ${version}`).toBe(h.codeHash)
      expect(await codeAt(c, SAFE_141.factory)).not.toBe('0x')
      const pcc = await client.readContract({ address: SAFE_141.factory, abi: parseAbi(['function proxyCreationCode() pure returns (bytes)']), functionName: 'proxyCreationCode' })
      expect(pcc.toLowerCase()).toBe(PROXY_CREATION_CODE.toLowerCase())
    })

    it.skipIf(c.mainnet && process.env.LIVE_MAINNET_CODE !== '1')(`${c.name} (${c.id}): AdminOwner's code and the two verifiers, the bytes their proofs are about`, async () => {
      const { code, verifierF } = await directCore().call<{ code: Uint8Array; verifierF: Uint8Array }>('adminContracts')
      const ours: [string, Address, Hex][] = [
        ['AdminOwner', getAddress(bytesToHex(code)), proved('formal/owner-evm/AdminOwner.runtime.hex')],
        ['LeanSphincsFVerifier', getAddress(bytesToHex(verifierF)), proved('formal/lsf/LeanSphincsFVerifier.runtime.hex')],
        ['WotsVerifierD6', WOTS_D6, proved('formal/wots/test/WotsVerifierD6.runtime.hex')],
      ]
      for (const [name, address, bytes] of ours) expect((await codeAt(c, address)).toLowerCase(), `${name} at ${address}`).toBe(bytes.toLowerCase())
    })
  }
})
