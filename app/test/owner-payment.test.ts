// ETH or tokens to a Winterlock owner contract are refused before a key signs: AdminOwner has no
// receive function, its fallback isn't payable, and it can't move tokens. The first wired board
// signed 0.01 ETH to its own owner contract (2026-11-15): valid on-chain, never executable. Another
// member's owner is recognized by its code, the ERC-1167 proxy to AdminOwner's code.

import { type Address, bytesToHex, createPublicClient, custom, encodeFunctionData } from 'viem'
import { describe, expect, it } from 'vitest'
import { type Ctx, isOwnerContract } from '../src/lib/chain'
import { CHAINS } from '../src/lib/chains'
import { type Env, payees, refusePaymentToOwner } from '../src/lib/flows'
import { ERC20_ABI, batchTx, decode, safeTx } from '../src/lib/safe'
import { directCore } from './helpers'

const SAFE = '0x00000000000000000000000000000000000000b0' as Address
const OWN = '0x00000000000000000000000000000000000000a1' as Address
const OTHER_OWNER = '0x00000000000000000000000000000000000000a2' as Address
const PERSON = '0x00000000000000000000000000000000000000c3' as Address
const TOKEN = '0x00000000000000000000000000000000000000d4' as Address
const CLONE = '0x00000000000000000000000000000000000000e5' as Address
const EARLIER = '0x00000000000000000000000000000000000000f6' as Address

const core = directCore()
const OWNER_CODE = bytesToHex((await core.call<{ code: Uint8Array }>('adminContracts')).code).slice(2)
/** The ERC-1167 proxy to `to`, written out here rather than taken from the app. */
const proxy = (to: string) => `0x363d3d373d3d3d363d73${to}5af43d82803e903d91602b57fd5bf3`

/** OTHER_OWNER holds an AdminOwner (the proxy to AdminOwner's code), CLONE a proxy to another
 * contract, EARLIER the earlier setup's owner (another code), TOKEN a token; the rest nothing. */
const ctx: Ctx = {
  chain: CHAINS[0],
  rpcUrl: 'test',
  client: createPublicClient({
    transport: custom({
      async request({ method, params }) {
        if (method !== 'eth_getCode') throw new Error(`unexpected ${method}`)
        const a = (params as [string])[0].toLowerCase()
        if (a === OTHER_OWNER) return proxy(OWNER_CODE)
        if (a === CLONE) return proxy('11'.repeat(20))
        return a === EARLIER ? '0x3d602d80600a3d3981f3' : a === TOKEN ? '0x02' : '0x'
      },
    }),
  }) as unknown as Ctx['client'],
}
const env = { core } as unknown as Env

const eth = (to: Address, value = 10n ** 16n) => safeTx({ to, value, nonce: 4n })
const tokenTo = (to: Address) => safeTx({ to: TOKEN, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [to, 5n] }), nonce: 4n })
const refused = (tx: ReturnType<typeof eth>) => refusePaymentToOwner(env, ctx, SAFE, tx, OWN)

describe('payments to a Winterlock owner contract', () => {
  it('ETH to the member’s own owner contract: refused (the first wired board’s nonce 4)', async () => {
    // exact words: the refusal of ETH to the owner contract
    await expect(refused(eth(OWN))).rejects.toThrow(/your owner contract\. It can’t receive ETH, so the transaction could never execute/)
  })

  it('an empty call to it, without ETH, reverts as well: refused', async () => {
    await expect(refused(eth(OWN, 0n))).rejects.toThrow(/can’t receive ETH/)
  })

  it('tokens to it: refused, they would stay there', async () => {
    // exact words: the refusal of tokens to the owner contract
    await expect(refused(tokenTo(OWN))).rejects.toThrow(/tokens .* your owner contract\. It can’t move them/)
  })

  it('ETH to another member’s owner contract (a co-owner of the Safe): refused', async () => {
    await expect(isOwnerContract(ctx, env.core, OTHER_OWNER)).resolves.toBe(true)
    // exact words: the refusal of a payment to another member's owner contract
    await expect(refused(eth(OTHER_OWNER))).rejects.toThrow(/another member’s Winterlock owner contract/)
  })

  it('a call in a batch: refused', async () => {
    const b = batchTx([{ to: PERSON, value: 1n, data: '0x' }, { to: OWN, value: 1n, data: '0x' }], 4n)
    expect(payees(decode(b, SAFE).decoded).map((p) => p.to.toLowerCase())).toEqual([PERSON, OWN])
    await expect(refused(b)).rejects.toThrow(/your owner contract/)
  })

  it('ETH and tokens to anyone else: allowed', async () => {
    await expect(refused(eth(PERSON))).resolves.toBeUndefined()
    await expect(refused(tokenTo(PERSON))).resolves.toBeUndefined()
    await expect(refused(eth(TOKEN))).resolves.toBeUndefined()
  })

  it('a proxy to another contract, or the earlier setup’s owner, isn’t an AdminOwner: allowed', async () => {
    await expect(isOwnerContract(ctx, env.core, CLONE)).resolves.toBe(false)
    await expect(isOwnerContract(ctx, env.core, EARLIER)).resolves.toBe(false)
    await expect(refused(eth(CLONE))).resolves.toBeUndefined()
  })

  it('a call with data and no ETH to the owner contract: allowed (the Safe may call its owner)', async () => {
    await expect(refused(safeTx({ to: OWN, data: '0x12345678', nonce: 4n }))).resolves.toBeUndefined()
  })
})
