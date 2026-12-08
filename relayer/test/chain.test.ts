import { type PublicClient, createPublicClient, custom } from 'viem'
import { describe, expect, it } from 'vitest'
import { at } from '../src/chain.ts'

const A = '0x000000000000000000000000000000000000bEEF'

describe('a view pinned to a block', () => {
  it('reads the latest state at that block, and leaves pending counts and other calls alone', async () => {
    const seen: [string, unknown][] = []
    const answers: { [m: string]: string } = { eth_getCode: '0x', eth_getTransactionCount: '0x1', eth_call: '0x', eth_getBalance: '0x0', eth_blockNumber: '0x11' }
    const base = createPublicClient({
      transport: custom({
        request: async ({ method, params }: { method: string; params?: unknown }) => {
          seen.push([method, params])
          return answers[method] ?? null
        },
      }),
    }) as PublicClient
    const v = at(base, 0x10n)
    await v.getCode({ address: A })
    await v.getTransactionCount({ address: A, blockTag: 'pending' })
    await v.getTransactionCount({ address: A })
    await v.getBalance({ address: A, blockNumber: 0x0fn })
    await v.call({ to: A, data: '0x' })
    await v.getBlockNumber({ cacheTime: 0 })
    expect(seen).toEqual([
      ['eth_getCode', [A, '0x10']],
      ['eth_getTransactionCount', [A, 'pending']],
      ['eth_getTransactionCount', [A, '0x10']],
      ['eth_getBalance', [A, '0xf']],
      ['eth_call', [{ to: A, data: '0x' }, '0x10']],
      ['eth_blockNumber', undefined],
    ])
  })
})

describe('a pinned view on a node behind the others', () => {
  it('asks again while the node hasn’t the block, and gives up after its tries', async () => {
    let calls = 0
    const behind = (until: number) =>
      createPublicClient({
        transport: custom({
          request: async () => {
            if (++calls <= until) throw new Error('header not found')
            return '0x01'
          },
        }, { retryCount: 0 }),
      }) as PublicClient
    expect(await at(behind(2), 0x10n, 1).getCode({ address: A })).toBe('0x01')
    expect(calls).toBe(3)
    calls = 0
    await expect(at(behind(10), 0x10n, 1, 3).getCode({ address: A })).rejects.toThrow(/header not found/)
    expect(calls).toBe(3)
  })
})
