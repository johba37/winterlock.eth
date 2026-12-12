// The tokens a Safe is known to hold (lib/held-tokens.ts, #76 point 3): the ones seen here, kept
// per Safe, the last seen first, and read from the chain, only those it holds some of.

import { type Address, type PublicClient, createPublicClient, custom, decodeFunctionData, encodeFunctionResult, getAddress, toHex } from 'viem'
import { describe, expect, it } from 'vitest'
import type { Ctx } from '../src/lib/chain'
import { chainById } from '../src/lib/chains'
import { SEEN_MAX, heldTokens, mergeSeen } from '../src/lib/held-tokens'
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

describe('what the Safe holds of them, read from the chain', () => {
  it('lists the tokens it holds some of, with their own symbols, and leaves out the rest and what is shown elsewhere', async () => {
    const tokens: Record<string, { symbol?: string; decimals?: number; balance: bigint }> = {
      [A.toLowerCase()]: { symbol: 'TST', decimals: 6, balance: 100_000_000n },
      [B.toLowerCase()]: { symbol: 'WETH', decimals: 18, balance: 0n },
      [C.toLowerCase()]: { symbol: 'USDC', decimals: 6, balance: 5n },
      [token(7).toLowerCase()]: { symbol: '‮evil', decimals: 18, balance: 1n },
    }
    const request = async ({ method, params }: { method: string; params?: any }) => {
      if (method === 'eth_chainId') return toHex(11155111)
      if (method !== 'eth_call') throw new Error(`no ${method}`)
      const { to, data } = params[0] as { to: Address; data: `0x${string}` }
      const t = tokens[to.toLowerCase()]
      if (!t) throw Object.assign(new Error('execution reverted'), { code: 3, data: '0x' })
      const d = decodeFunctionData({ abi: ERC20_ABI, data })
      const v = { symbol: t.symbol, decimals: t.decimals, balanceOf: t.balance }[d.functionName as 'symbol']
      return encodeFunctionResult({ abi: ERC20_ABI, functionName: d.functionName as 'symbol', result: v as never })
    }
    const ctx: Ctx = { chain: chainById(11155111), rpcUrl: 'https://rpc.example', client: createPublicClient({ transport: custom({ request }, { retryCount: 0 }) }) as PublicClient }
    const held = await heldTokens(ctx, SAFE, [A, B, C, token(7), token(8)], [C])
    expect(held).toEqual([
      { token: A, symbol: 'TST', decimals: 6, balance: 100_000_000n },
      // a symbol that isn't plain text isn't shown
      { token: token(7), symbol: 'tokens', decimals: 18, balance: 1n },
    ])
  })
})
