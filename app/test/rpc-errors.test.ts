// An RPC endpoint's refusal mapped to a known reason (src/lib/rpc-errors.ts): never its own words on
// the screen, a third party's advertisement among them (Sepolia's publicnode.com, 2026-12-12); the
// words go to console.debug only. The endpoints' answers below are the ones the providers give, as
// JSON-RPC errors or HTTP failures through viem, the way the app's client meets them. No network.

import { HttpRequestError, RpcRequestError, TimeoutError, createPublicClient, http, parseAbi } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEXTS, chainTrouble, fromEndpoint, plainErrors, reverted, rpcReason } from '../src/lib/rpc-errors'

const ALLNODES = 'Please specify an address in your request or, to remove restrictions, order a dedicated full node here: https://www.allnodes.com'
const URL_WITH_KEY = 'https://rpc.example/v2/secret-key'

/** The error viem's client throws when the endpoint answers `error` to a request. */
async function refusalOf(error: { code: number; message: string; data?: unknown }, method = 'eth_getLogs'): Promise<unknown> {
  vi.stubGlobal('fetch', async (_input: string, init?: RequestInit) => {
    const { id } = JSON.parse(String(init!.body))
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, error }), { status: 200 })
  })
  const client = createPublicClient({ transport: http(URL_WITH_KEY, { retryCount: 0 }) })
  try {
    await client.request({ method, params: [{ fromBlock: '0x0', toBlock: '0x1' }] } as never)
  } catch (e) {
    return e
  }
  throw new Error('no refusal')
}

/** The error viem's client throws when the endpoint answers HTTP `status`. */
async function httpFailure(status: number, body = 'nope'): Promise<unknown> {
  vi.stubGlobal('fetch', async () => new Response(body, { status }))
  const client = createPublicClient({ transport: http(URL_WITH_KEY, { retryCount: 0 }) })
  return client.getBlockNumber().then(
    () => {
      throw new Error('no failure')
    },
    (e) => e,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('an endpoint’s refusal: a known reason, its words in the developer log only', () => {
  it('publicnode.com’s answer to a search across all contracts, with its advertisement: needs an address; the screen’s text has none of its words', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const e = await refusalOf({ code: -32701, message: ALLNODES })
    expect(rpcReason(e)).toBe('needs-address')
    const shown = chainTrouble(e)
    expect(shown).toBe(TEXTS.refused('needs-address'))
    expect(shown).not.toMatch(/allnodes|dedicated|order|https?:/i)
    // kept for a developer, without the endpoint's path (which may hold a key)
    const logged = debug.mock.calls.map((c) => c.join(' ')).join('\n')
    expect(logged).toContain('allnodes')
    expect(logged).not.toContain('secret-key')
  })

  it.each([
    ['pruned history unavailable', 'too-old'],
    ['missing trie node 0x1234 (path )', 'too-old'],
    ['exceed maximum block range: 50000', 'range'],
    ['query returned more than 10000 results. Try with this block range [0x1, 0x2].', 'range'],
    ['Log response size exceeded. You can make eth_getLogs requests with up to a 2K block range and no limit on the response size', 'range'],
    ['eth_getLogs is limited to a 10,000 range', 'range'],
    ['block range is too wide', 'range'],
    ['Your app has exceeded its compute units per second capacity.', 'rate-limited'],
    ['rate limit exceeded', 'rate-limited'],
    ['daily request count exceeded, request rate limited', 'rate-limited'],
    ['something we haven’t seen: visit https://ads.example', 'other'],
  ])('“%s”: %s', async (message, reason) => {
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    const e = await refusalOf({ code: -32000, message })
    expect(rpcReason(e)).toBe(reason)
    expect(chainTrouble(e)).not.toContain(message)
  })

  it('HTTP 429: rate-limited; 503 and no answer at all: unreachable; another 4xx: other', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    expect(rpcReason(await httpFailure(429, 'Too Many Requests'))).toBe('rate-limited')
    expect(rpcReason(await httpFailure(503))).toBe('unreachable')
    expect(rpcReason(new HttpRequestError({ url: URL_WITH_KEY, details: 'Failed to fetch' }))).toBe('unreachable')
    expect(rpcReason(new TimeoutError({ body: {}, url: URL_WITH_KEY }))).toBe('unreachable')
    expect(rpcReason(await httpFailure(403, 'Forbidden: buy a plan at https://ads.example'))).toBe('other')
  })

  it('viem’s own error, made by hand, with the words in its details', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    const e = new RpcRequestError({ body: {}, error: { code: -32005, message: 'pruned history unavailable' }, url: URL_WITH_KEY })
    expect(fromEndpoint(e)).toBe(true)
    expect(rpcReason(e)).toBe('too-old')
  })
})

describe('the app’s own sentences stay as they are', () => {
  it('an Error of the app’s: shown as it is, nothing logged', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const e = new Error('The relayer doesn’t serve Sepolia.')
    expect(fromEndpoint(e)).toBe(false)
    expect(chainTrouble(e)).toBe('The relayer doesn’t serve Sepolia.')
    expect(debug).not.toHaveBeenCalled()
  })

  it('plainErrors: an endpoint’s error becomes the app’s sentence; the app’s own errors pass as they are (their class kept)', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    const e = await refusalOf({ code: -32701, message: ALLNODES })
    await expect(plainErrors(() => Promise.reject(e))).rejects.toThrow(TEXTS.refused('needs-address'))
    class Mine extends Error {}
    const mine = new Mine('mine')
    await expect(plainErrors(() => Promise.reject(mine))).rejects.toBe(mine)
    expect(await plainErrors(async () => 7)).toBe(7)
  })
})

describe('a contract that answers, but not as asked', () => {
  const ABI = parseAbi(['function getOwners() view returns (address[])'])
  const read = async (answer: (id: number) => Response) => {
    vi.stubGlobal('fetch', async (_input: string, init?: RequestInit) => answer(JSON.parse(String(init!.body)).id))
    const client = createPublicClient({ transport: http(URL_WITH_KEY, { retryCount: 0 }) })
    return client.readContract({ address: '0x0000000000000000000000000000000000000001', abi: ABI, functionName: 'getOwners' }).then(
      () => null,
      (e) => e,
    )
  }

  it('a revert, whatever reason it gives, or no data: reverted; an endpoint’s refusal isn’t', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    const revert = await read((id) => new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 3, message: 'execution reverted: claim at https://ads.example', data: '0x' } })))
    expect(reverted(revert)).toBe(true)
    const empty = await read((id) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result: '0x' })))
    expect(reverted(empty)).toBe(true)
    const refused = await read((id) => new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32005, message: 'rate limit exceeded' } })))
    expect(reverted(refused)).toBe(false)
    expect(rpcReason(refused)).toBe('rate-limited')
  })
})
