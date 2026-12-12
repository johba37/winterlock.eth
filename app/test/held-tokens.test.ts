// The tokens a Safe is known to hold (lib/held-tokens.ts, #76 point 3, #83): the ones seen here,
// kept per Safe, the last seen first, those the app ships with and its registry's, and read from
// the chain, only those it holds some of.

import { type Address, type PublicClient, createPublicClient, custom, decodeFunctionData, encodeFunctionResult, getAddress, toHex } from 'viem'
import { describe, expect, it } from 'vitest'
import type { Ctx } from '../src/lib/chain'
import { chainById } from '../src/lib/chains'
import { REGISTRY_TOKENS_MAX, SEEN_MAX, heldTokens, knownTokens, knownTokensIn, mergeSeen } from '../src/lib/held-tokens'
import type { Registry } from '../src/lib/erc7730'
import { ERC20_ABI } from '../src/lib/safe'

const SAFE = getAddress('0x68521c87Cb9B4F5F59316568a0A8b6B14fF46c0B')
const A = getAddress('0x47550C2cC0512C1735C87c339d3D135dd8308cEb')
const B = getAddress('0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14')
const C = getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238')
const token = (i: number) => getAddress(`0x${i.toString(16).padStart(40, '0')}`)

describe('the tokens seen', () => {
  it('keeps each once, the last seen first, in checksummed form, and drops what isn’t an address', () => {
    expect(mergeSeen([A, B], [B.toLowerCase() as Address])).toEqual([B, A])
    expect(mergeSeen([], [C, 'nonsense' as Address, C])).toEqual([C])
  })

  it(`keeps at most ${SEEN_MAX}: the oldest go`, () => {
    const many = Array.from({ length: SEEN_MAX + 5 }, (_, i) => token(i + 1))
    const kept = mergeSeen([], many)
    expect(kept).toHaveLength(SEEN_MAX)
    expect(kept[0]).toBe(token(1))
    expect(mergeSeen(kept, [token(99)])[0]).toBe(token(99))
    expect(mergeSeen(kept, [token(99)])).toHaveLength(SEEN_MAX)
  })
})

describe('the tokens the app knows without having seen them', () => {
  it('are the chain’s WETH first, then the tokens its registry describes, each once: not its other contracts', async () => {
    const sepolia = await knownTokens(11155111)
    expect(sepolia[0]).toBe(B)
    // LBTC (transfer, approve) and tBTC (approveAndCall) are tokens to the registry
    expect(sepolia).toContain(getAddress('0x731efa688f3679688cf60a3993b8658138953ed6'))
    expect(sepolia).toContain(getAddress('0x517f2982701695d4e52f1ecfbef3ba31df470161'))
    // Permit2's approve isn't a token's, and Safe's singleton isn't one
    expect(sepolia).not.toContain(getAddress('0x000000000022d473030f116ddee9f6b43ac78ba3'))
    expect(sepolia).not.toContain(getAddress('0x41675c099f32341bf84bfc5382af534df5c7461a'))
    expect(new Set(sepolia).size).toBe(sepolia.length)
    expect(sepolia.length).toBeLessThan(10)
    // a chain without a WETH entry or registry tokens: none
    expect(await knownTokens(999999)).toEqual([])
    expect((await knownTokens(1))[0]).toBe('0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2')
  })

  it(`reads at most ${REGISTRY_TOKENS_MAX} of a registry's tokens on a chain, after its WETH`, () => {
    const erc20 = { metadata: {}, display: { formats: { 'transfer(address to, uint256 amount)': {} } } }
    const many = Array.from({ length: REGISTRY_TOKENS_MAX + 15 }, (_, i) => token(i + 1))
    const reg = {
      source: '',
      commit: '',
      license: '',
      chains: [11155111],
      calldata: Object.fromEntries(many.map((t) => [`11155111:${t.toLowerCase()}`, 0])),
      eip712: {},
      descriptors: [erc20],
    } as unknown as Registry
    const known = knownTokensIn(reg, 11155111)
    expect(known).toHaveLength(REGISTRY_TOKENS_MAX + 1)
    expect(known[0]).toBe(B)
    expect(known.slice(1)).toEqual(many.slice(0, REGISTRY_TOKENS_MAX))
    // no registry: the WETH alone
    expect(knownTokensIn(null, 11155111)).toEqual([B])
  })
})

describe('what the Safe holds of them, read from the chain', () => {
  it('lists the tokens it holds some of, with their own symbols, and leaves out the rest and what is shown elsewhere', async () => {
    const tokens: Record<string, { symbol?: string; decimals?: number; balance: bigint }> = {
      [A.toLowerCase()]: { symbol: 'TST', decimals: 6, balance: 100_000_000n },
      [B.toLowerCase()]: { symbol: 'WETH', decimals: 18, balance: 0n },
      [C.toLowerCase()]: { symbol: 'USDC', decimals: 6, balance: 5n },
      [token(7).toLowerCase()]: { symbol: '‮evil', decimals: 18, balance: 1n },
    }
    const asked: { to: string; fn: string }[] = []
    const request = async ({ method, params }: { method: string; params?: any }) => {
      if (method === 'eth_chainId') return toHex(11155111)
      if (method !== 'eth_call') throw new Error(`no ${method}`)
      const { to, data } = params[0] as { to: Address; data: `0x${string}` }
      const t = tokens[to.toLowerCase()]
      const d = decodeFunctionData({ abi: ERC20_ABI, data })
      asked.push({ to: to.toLowerCase(), fn: d.functionName })
      if (!t) throw Object.assign(new Error('execution reverted'), { code: 3, data: '0x' })
      const v = { symbol: t.symbol, decimals: t.decimals, balanceOf: t.balance }[d.functionName as 'symbol']
      return encodeFunctionResult({ abi: ERC20_ABI, functionName: d.functionName as 'symbol', result: v as never })
    }
    const ctx: Ctx = { chain: chainById(11155111), rpcUrl: 'https://rpc.example', client: createPublicClient({ transport: custom({ request }, { retryCount: 0 }) }) as PublicClient }
    const held = await heldTokens(ctx, SAFE, [A, B, C, token(7), token(8)], [C])
    // only a token it holds some of is asked for its symbol and decimals
    const labelled = asked.filter((x) => x.fn !== 'balanceOf').map((x) => x.to)
    expect(new Set(labelled)).toEqual(new Set([A.toLowerCase(), token(7).toLowerCase()]))
    expect(asked.filter((x) => x.fn === 'balanceOf').map((x) => x.to)).not.toContain(C.toLowerCase())
    expect(held).toEqual([
      { token: A, symbol: 'TST', decimals: 6, balance: 100_000_000n },
      // a symbol that isn't plain text isn't shown
      { token: token(7), symbol: 'tokens', decimals: 18, balance: 1n },
    ])
  })
})
