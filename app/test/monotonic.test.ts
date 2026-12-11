// The app's chain client (lib/chain.ts, monotonicClient) against a stand-in public RPC whose
// answers come from two nodes in turn, one two blocks behind the other: the head never moves back,
// reads of the latest state read the highest block seen, and the node that hasn't it yet is asked
// again until the other answers. A Safe created at block 12 never disappears once seen.

import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { monotonicClient } from '../src/lib/chain'

const SAFE = '0x00000000000000000000000000000000000000aa'
const CREATED = 12
let server: Server
let url = ''
let turn = 0
const asked: { method: string; block?: string }[] = []

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const { id, method, params } = JSON.parse(body)
      // node A is at block 12, node B at block 10; they answer in turn
      const head = turn++ % 2 === 0 ? 12 : 10
      const reply = (r: object) => res.end(JSON.stringify({ jsonrpc: '2.0', id, ...r }))
      if (method === 'eth_chainId') return reply({ result: '0xaa36a7' })
      if (method === 'eth_blockNumber') return reply({ result: `0x${head.toString(16)}` })
      if (method === 'eth_getCode') {
        const tag = params[1]
        asked.push({ method, block: tag })
        const at = tag === 'latest' ? head : Number(BigInt(tag))
        if (at > head) return reply({ error: { code: -32000, message: 'header not found' } })
        return reply({ result: params[0] === SAFE && at >= CREATED ? '0x6080' : '0x' })
      }
      // a transaction's run before signing (lib/balance-changes.ts): the block is its second parameter
      if (method === 'eth_simulateV1' || method === 'debug_traceCall') {
        asked.push({ method, block: params[1] })
        const at = params[1] === 'latest' ? head : Number(BigInt(params[1]))
        if (at > head) return reply({ error: { code: -32000, message: 'header not found' } })
        return reply({ result: [] })
      }
      reply({ error: { code: -32601, message: 'method not found' } })
    })
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => server.close())

describe('the app’s chain client', () => {
  it('reads the highest block seen, and asks again where a node lags', async () => {
    const c = monotonicClient(url, 10)
    turn = 0
    // the first head comes from node A: block 12
    expect(await c.getBlockNumber({ cacheTime: 0 })).toBe(12n)
    // node B says 10 next: the head stays at 12
    expect(await c.getBlockNumber({ cacheTime: 0 })).toBe(12n)
    for (let i = 0; i < 6; i++) expect(await c.getCode({ address: SAFE })).toBe('0x6080')
    // every read was at block 12, never at "latest"
    expect(asked.every((a) => a.block === '0xc')).toBe(true)
  })

  it('runs a transaction before signing at that block too, asking again where a node lags', async () => {
    const c = monotonicClient(url, 10)
    turn = 0
    expect(await c.getBlockNumber({ cacheTime: 0 })).toBe(12n)
    asked.length = 0
    for (const method of ['eth_simulateV1', 'debug_traceCall']) for (let i = 0; i < 3; i++) await c.request({ method, params: [{}, 'latest', {}] } as never)
    expect(asked.length).toBeGreaterThanOrEqual(6)
    expect(asked.every((a) => a.block === '0xc')).toBe(true)
  })

  it('gives up after a few tries with the node’s error', async () => {
    const c = monotonicClient(url, 1, 2)
    await expect(c.getCode({ address: SAFE, blockNumber: 99n })).rejects.toThrow(/header not found/)
  })
})
