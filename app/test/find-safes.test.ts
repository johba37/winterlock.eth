// Find your Safes (src/lib/find-safes.ts): the relayer's list asked under its queue's base, its
// failures said for the chain; Safe's service asked only while it is switched on; each list's pages
// followed only on its own base; the chain searched back in ranges the endpoint takes, with
// what it searched reported (its blocks, the time they span, and why it stopped, as a known reason:
// never the endpoint's own words); each address offered only once getOwners lists the owner, with
// its owners, threshold and ETH balance as the chain says. "Add" adds a Safe this browser's keys are
// enrolled for, and opens the join flow for any other. The RPC, the relayer and Safe's service are
// stand-ins behind fetch. No network.

import { type Address, bytesToHex, concat, decodeFunctionData, encodeFunctionResult, getAddress, numberToHex, pad, parseAbi, toHex } from 'viem'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addSafe, askToJoin, joinedSafes } from '../src/lib/admin-join'
import { ctxFor, forgetContexts } from '../src/lib/chain'
import { CHAINS } from '../src/lib/chains'
import { type Hex, type TreeRecord, putSetting, putTree, treeId } from '../src/lib/db'
import { ADDED_OWNER, ENROLLED, HOW, addChoice, findByRelayer, findByService, findOnChain, joinPath, ownerSafes, relayerList, serviceList, serviceSafes } from '../src/lib/find-safes'
import { SAFE_SERVICE_ID, ServiceOff, setServiceOn } from '../src/lib/services'
import { soloSafe } from '../src/lib/solo'
import { deviceWithTree, directCore, freshDb, hexBytes, randAddress } from './helpers'

const CHAIN = CHAINS[0]
/** Sepolia's: Safe's service serves it */
const SERVICE = CHAIN.service!
const RPC = 'http://rpc.test'
const OWNER = randAddress()
const TEAM = randAddress()
const JOINED = randAddress()
/** a Safe that added the owner once and removed it since */
const LEFT = randAddress()
const NOT_SAFE = randAddress()
const OWN = soloSafe(OWNER)
/** the other owner of each Safe that lists the owner */
const SECOND = randAddress()
const HEAD = 120_000n
/** seconds a block, in the stand-in's timestamps */
const BLOCK_SECONDS = 12
/** what each Safe holds */
const BALANCE = 10n ** 18n
/** Sepolia's publicnode.com's answer to a search without an address, on 2026-12-12 */
const ALLNODES = 'Please specify an address in your request or, to remove restrictions, order a dedicated full node here: https://www.allnodes.com'

const SAFE_READS = parseAbi(['function nonce() view returns (uint256)', 'function getThreshold() view returns (uint256)', 'function getOwners() view returns (address[])', 'function VERSION() view returns (string)'])

interface Chain {
  /** the widest range eth_getLogs takes */
  maxRange: bigint
  /** refuses a search without an address, as Sepolia's publicnode.com does */
  needsAddress: boolean
  /** the oldest block it keeps logs for */
  oldest: bigint
  logs: { address: Address; topics: string[]; block: bigint }[]
  asked: { method: string; params: any[] }[]
  fetched: string[]
}

function stubFetch(c: Chain, service: (url: string) => Response) {
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = String(input)
    c.fetched.push(url)
    if (url.replace(/\/$/, '') !== RPC) return service(url)
    const { id, method, params } = JSON.parse(String(init!.body))
    c.asked.push({ method, params })
    const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { status: 200 })
    const fail = (message: string) => new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32701, message } }), { status: 200 })
    if (method === 'eth_chainId') return ok(toHex(CHAIN.id))
    if (method === 'eth_blockNumber') return ok(toHex(HEAD))
    if (method === 'eth_getCode') return ok([TEAM, JOINED, LEFT, OWN, NOT_SAFE].map((a) => a.toLowerCase()).includes(params[0].toLowerCase()) ? '0x6000' : '0x')
    if (method === 'eth_getLogs') {
      const f = params[0]
      const from = BigInt(f.fromBlock)
      const to = BigInt(f.toBlock)
      if (!f.address && c.needsAddress) return fail(ALLNODES)
      if (to - from + 1n > c.maxRange) return fail(`exceed maximum block range: ${c.maxRange}`)
      if (from < c.oldest) return fail('pruned history unavailable')
      return ok(
        c.logs
          .filter((l) => l.block >= from && l.block <= to && (!f.address || l.address.toLowerCase() === f.address.toLowerCase()) && f.topics.every((t: string | null, i: number) => !t || l.topics[i]?.toLowerCase() === t.toLowerCase()))
          .map((l) => ({ address: l.address.toLowerCase(), topics: l.topics, data: '0x', blockNumber: toHex(l.block) })),
      )
    }
    if (method === 'eth_getBlockByNumber') return ok({ number: params[0], hash: pad(params[0], { size: 32 }), timestamp: toHex(BigInt(params[0]) * BigInt(BLOCK_SECONDS)), transactions: [] })
    if (method === 'eth_getBalance') return ok(toHex(BALANCE))
    if (method === 'eth_call') {
      const to = getAddress(params[0].to)
      if (to === NOT_SAFE) return fail('execution reverted')
      const d = decodeFunctionData({ abi: SAFE_READS, data: params[0].data })
      const owners = to === LEFT ? [randAddress()] : [OWNER, SECOND]
      const result = { nonce: 3n, getThreshold: 1n, getOwners: owners, VERSION: '1.4.1' }[d.functionName]
      return ok(encodeFunctionResult({ abi: SAFE_READS, functionName: d.functionName, result } as never))
    }
    return fail(`unexpected ${method}`)
  })
}

const topic = (a: Address) => pad(a, { size: 32 }).toLowerCase()

async function setup(c: Partial<Chain> = {}, service: (url: string) => Response = () => new Response('{}', { status: 404 })) {
  const chain: Chain = { maxRange: 50_000n, needsAddress: false, oldest: 0n, logs: [], asked: [], fetched: [], ...c }
  stubFetch(chain, service)
  const { db } = await freshDb()
  await putSetting(db, `rpc:${CHAIN.id}`, RPC)
  return { chain, env: { db } }
}

beforeEach(() => forgetContexts())
afterEach(() => vi.unstubAllGlobals())
const step = () => {}

describe('Safe’s service: signers → Safes', () => {
  const list = (addresses: string[], next: string | null = null) => new Response(JSON.stringify({ count: addresses.length, next, previous: null, results: addresses.map((address) => ({ address, owners: [], threshold: 1, nonce: 0 })) }), { status: 200 })

  it('asks its v2 list for the signer, follows its pages on its own URL only, and offers what getOwners confirms', async () => {
    const base = `${CHAIN.service}/v2/owners/${OWNER}/safes/`
    const { chain, env } = await setup({}, (url) =>
      url === `${base}?limit=100`
        ? list([TEAM, LEFT], `${base}?limit=100&offset=2`)
        : url === `${base}?limit=100&offset=2`
          ? list([NOT_SAFE, randAddress()], 'https://elsewhere.example/next')
          : new Response('{}', { status: 404 }),
    )
    const [r] = await findByService(env, OWNER, step)
    expect(r.error).toBeUndefined()
    expect(chain.fetched.filter((u) => u !== `${RPC}/`)).toEqual([`${base}?limit=100`, `${base}?limit=100&offset=2`])
    const by = Object.fromEntries(r.found.map((f) => [f.safe, f]))
    expect(by[TEAM]).toMatchObject({ listed: true, how: ['service'], have: false })
    // listed by the service, but its owners on chain don't include the owner: not offered
    expect(by[LEFT]).toMatchObject({ listed: false, problem: 'It doesn’t list your Winterlock signer now.' })
    expect(by[NOT_SAFE].listed).toBe(false)
    expect(r.found.filter((f) => f.listed)).toHaveLength(1)
  })

  it('switched off: refused before anything is sent', async () => {
    const { chain, env } = await setup({}, () => list([TEAM]))
    await setServiceOn(env.db, SAFE_SERVICE_ID, false)
    await expect(findByService(env, OWNER, step)).rejects.toBeInstanceOf(ServiceOff)
    await expect(serviceSafes(env.db, serviceList(CHAIN), OWNER)).rejects.toBeInstanceOf(ServiceOff)
    expect(chain.fetched).toEqual([])
  })

  it('a service that answers something else: said for the chain', async () => {
    const { env } = await setup({}, () => new Response('nope', { status: 500 }))
    const [r] = await findByService(env, OWNER, step)
    expect(r.error).toMatch(/HTTP 500/)
    expect(r.found).toEqual([])
  })
})

describe('the relayer: signers → Safes, under its queue’s base', () => {
  // a relayer URL of its own for each test: the app keeps a relayer's terms for ten minutes
  let n = 0
  let RELAYER = ''
  let QUEUE = ''
  beforeEach(() => {
    RELAYER = `http://relayer-${++n}.test`
    QUEUE = `${RELAYER}/queue/${CHAIN.id}/api`
  })
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  const list = (addresses: string[], next: string | null = null) => json({ count: addresses.length, next, previous: null, results: addresses.map((address) => ({ address })) })
  /** the relayer's terms (GET /): its queue on CHAIN, or none */
  const terms = (queue = true) => json({ chains: [{ chainId: CHAIN.id, name: CHAIN.name, currencies: {}, ...(queue ? { queue: `/queue/${CHAIN.id}/api` } : {}) }], feeAccount: randAddress(), feeUsd: '0', usdDecimals: 6 })
  /** the relayer at RELAYER: its terms, and `owners` for anything else */
  const relayer = (owners: (url: string) => Response, served = true) => (url: string) => (url === `${RELAYER}/` ? terms(served) : url.startsWith(`${RELAYER}/`) ? owners(url) : new Response('{}', { status: 404 }))

  async function withRelayer(owners: (url: string) => Response, served = true) {
    const s = await setup({}, relayer(owners, served))
    await putSetting(s.env.db, 'relayer', RELAYER)
    return s
  }

  it('asks its list for the signer under its queue’s base, follows its pages there only, and offers what getOwners confirms; Safe’s service switched off doesn’t stop it', async () => {
    const base = `${QUEUE}/v2/owners/${OWNER}/safes/`
    const { chain, env } = await withRelayer((url) =>
      url === `${base}?limit=100`
        ? list([TEAM, LEFT], `${base}?limit=100&offset=2`)
        : url === `${base}?limit=100&offset=2`
          ? list([NOT_SAFE], `${CHAIN.service}/v2/owners/${OWNER}/safes/?limit=100&offset=3`)
          : new Response('{}', { status: 404 }),
    )
    await setServiceOn(env.db, SAFE_SERVICE_ID, false)
    const [r] = await findByRelayer(env, OWNER, step)
    expect(r.error).toBeUndefined()
    expect(chain.fetched.filter((u) => u !== `${RPC}/`)).toEqual([`${RELAYER}/`, `${base}?limit=100`, `${base}?limit=100&offset=2`])
    const by = Object.fromEntries(r.found.map((f) => [f.safe, f]))
    expect(by[TEAM]).toMatchObject({ listed: true, how: ['relayer'], have: false })
    expect(by[LEFT]).toMatchObject({ listed: false, problem: 'It doesn’t list your Winterlock signer now.' })
    expect(by[NOT_SAFE].listed).toBe(false)
    expect(chain.fetched.some((u) => u.startsWith(SERVICE))).toBe(false)
  })

  it('the same parser for both lists: each base’s own pages, a next link on the other base not followed', async () => {
    const svc = `${CHAIN.service}/v2/owners/${OWNER}/safes/`
    const rel = `${QUEUE}/v2/owners/${OWNER}/safes/`
    const { chain, env } = await setup({}, (url) =>
      url === `${RELAYER}/`
        ? terms()
        : url === `${svc}?limit=100`
          ? list([TEAM], `${rel}?limit=100&offset=1`)
          : url === `${rel}?limit=100`
            ? list([JOINED], `${rel}?limit=100&offset=1`)
            : url === `${rel}?limit=100&offset=1`
              ? list([LEFT], `${svc}?limit=100&offset=1`)
              : new Response('{}', { status: 404 }),
    )
    await putSetting(env.db, 'relayer', RELAYER)
    expect(await serviceSafes(env.db, serviceList(CHAIN), OWNER)).toEqual([TEAM])
    const at = await relayerList(env.db, CHAIN)
    expect(at).toEqual({ base: QUEUE, name: 'The relayer', service: 'relayer' })
    expect(await serviceSafes(env.db, at!, OWNER)).toEqual([JOINED, LEFT])
    expect(chain.fetched).toEqual([`${svc}?limit=100`, `${RELAYER}/`, `${rel}?limit=100`, `${rel}?limit=100&offset=1`])
  })

  it('an unknown signer: an empty list, no error', async () => {
    const { env } = await withRelayer(() => list([]))
    const [r] = await findByRelayer(env, OWNER, step)
    expect(r.found).toEqual([])
    expect(r.error).toBeUndefined()
  })

  it.each([
    [404, 'This relayer doesn’t list Safes by signer.'],
    [429, 'The relayer is busy: try again later.'],
    [400, 'The relayer doesn’t serve Sepolia.'],
    [500, 'The relayer answered HTTP 500.'],
  ])('it answers %i: said for the chain', async (status, line) => {
    const { env } = await withRelayer(() => json({ error: 'no' }, status))
    const [r] = await findByRelayer(env, OWNER, step)
    expect(r).toMatchObject({ chain: CHAIN, found: [], error: line })
  })

  it('it doesn’t answer: said for the chain', async () => {
    const { env } = await withRelayer(() => {
      throw new TypeError('Failed to fetch')
    })
    const [r] = await findByRelayer(env, OWNER, step)
    expect(r).toMatchObject({ found: [], error: 'The relayer didn’t answer (Failed to fetch).' })
  })

  it('it answers something other than a list: said for the chain', async () => {
    const { env } = await withRelayer(() => json({ nope: true }))
    const [r] = await findByRelayer(env, OWNER, step)
    expect(r.error).toBe('The relayer answered something other than a list of Safes.')
  })

  it('its terms name no queue on the chain: said, and its list isn’t asked', async () => {
    const { chain, env } = await withRelayer(() => list([TEAM]), false)
    const [r] = await findByRelayer(env, OWNER, step)
    expect(r).toMatchObject({ found: [], error: 'The relayer doesn’t serve Sepolia.' })
    expect(chain.fetched).toEqual([`${RELAYER}/`])
  })

  it('a Safe it lists is said to be listed by the relayer', () => {
    expect(HOW.relayer).toBe('listed by the relayer')
    expect(HOW.service).toBe('listed by Safe’s service')
  })
})

describe('the chain: Enrolled and AddedOwner events, searched back from the latest block', () => {
  const enrolled = (safe: Address, block: bigint) => ({ address: OWNER, topics: [ENROLLED, topic(safe), topic(randAddress())], block })
  const addedTo = (safe: Address, block: bigint) => ({ address: safe, topics: [ADDED_OWNER, topic(OWNER)], block })

  it('finds the Safes the signer enrolled keys for, those that added it, and its own Safe; offers those that list it now', async () => {
    const { chain, env } = await setup({ logs: [enrolled(JOINED, 100n), addedTo(TEAM, 90_000n), addedTo(LEFT, 5n), addedTo(JOINED, 99n), { address: randAddress(), topics: [ADDED_OWNER, topic(randAddress())], block: 7n }] })
    await addSafe(env.db, CHAIN.id, JOINED)
    const [r] = await findOnChain(env, OWNER, step)
    const by = Object.fromEntries(r.found.map((f) => [f.safe, f]))
    expect(Object.keys(by).sort()).toEqual([JOINED, TEAM, LEFT, OWN].sort())
    expect(by[JOINED]).toMatchObject({ how: ['enrolled', 'added'], listed: true, have: true })
    expect(by[TEAM]).toMatchObject({ how: ['added'], listed: true, have: false })
    expect(by[LEFT]).toMatchObject({ listed: false })
    expect(by[OWN]).toMatchObject({ how: ['own'], solo: true, listed: true })
    // the whole chain: no time to read
    expect(r.enrolled).toEqual({ from: 0n, to: HEAD, complete: true })
    expect(r.added).toEqual({ from: 0n, to: HEAD, complete: true })
    expect(chain.asked.filter((a) => a.method === 'eth_getBlockByNumber')).toEqual([])
    // 120,001 blocks in ranges of 50,000: three requests each
    expect(chain.asked.filter((a) => a.method === 'eth_getLogs')).toHaveLength(6)
  })

  it('an endpoint that refuses a search without an address: the Enrolled search still runs, and the result says so as a known reason, not in the endpoint’s words', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const { env } = await setup({ needsAddress: true, logs: [enrolled(JOINED, 100n), addedTo(TEAM, 90_000n)] })
    const [r] = await findOnChain(env, OWNER, step)
    // the member's own Safe has code here: it follows from the owner, no search needed
    expect(r.found.map((f) => f.safe)).toEqual([JOINED, OWN])
    expect(r.added).toMatchObject({ complete: false, refused: true, stopped: 'needs-address' })
    expect(r.added!.seconds).toBeUndefined()
    expect(r.enrolled?.complete).toBe(true)
    // the advertisement only in the developer log
    expect(JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))).not.toMatch(/allnodes|dedicated/)
    expect(debug.mock.calls.flat().join(' ')).toContain('allnodes')
    debug.mockRestore()
  })

  it('each Safe offered with its owners, threshold and ETH balance, as the chain says; an address whose reads revert: not a Safe', async () => {
    const { env } = await setup({ logs: [addedTo(TEAM, 90_000n), addedTo(LEFT, 90_001n), addedTo(NOT_SAFE, 90_002n)] })
    const [r] = await findOnChain(env, OWNER, step)
    const by = Object.fromEntries(r.found.map((f) => [f.safe, f]))
    expect(by[TEAM]).toMatchObject({ listed: true, owners: [OWNER, SECOND], threshold: 1, balance: BALANCE })
    // read, but not offered: its owners said, its balance not read
    expect(by[LEFT]).toMatchObject({ listed: false, threshold: 1 })
    expect(by[LEFT].balance).toBeUndefined()
    expect(by[NOT_SAFE]).toMatchObject({ listed: false, problem: 'It doesn’t answer as a Safe does.' })
  })

  it('narrower ranges when the endpoint refuses wide ones; it stops where the endpoint keeps no older logs, and says where', async () => {
    const { chain, env } = await setup({ maxRange: 10_000n, oldest: 110_001n, logs: [addedTo(TEAM, 115_000n), addedTo(LEFT, 50n)] })
    const [r] = await findOnChain(env, OWNER, step)
    expect(r.found.map((f) => f.safe)).toEqual([TEAM, OWN])
    expect(r.added).toMatchObject({ to: HEAD, complete: false, stopped: 'too-old' })
    // as far back as ranges of at least 500 blocks reach
    expect(r.added!.from >= 110_001n && r.added!.from < 110_001n + 500n).toBe(true)
    // the time it covered, from its first and last block's timestamps
    expect(r.added!.seconds).toBe(Number(HEAD - r.added!.from) * BLOCK_SECONDS)
    expect(chain.asked.filter((a) => a.method === 'eth_getBlockByNumber').map((a) => BigInt(a.params[0])).sort()).toEqual([...new Set([r.added!.from, r.enrolled!.from, HEAD])].sort())
    // bounded: no search asks more than 40 times
    expect(chain.asked.filter((a) => a.method === 'eth_getLogs').length).toBeLessThanOrEqual(80)
    expect(r.added!.capped).toBeUndefined()
  })

  it('a search that reaches its own limit of requests says so, rather than blaming the endpoint', async () => {
    const { env } = await setup({ maxRange: 500n, logs: [] })
    const [r] = await findOnChain(env, OWNER, step)
    expect(r.added).toMatchObject({ to: HEAD, complete: false, capped: true, stopped: '40 requests' })
  })
})

describe('“Add”: added where this browser’s keys are enrolled, the join flow otherwise', () => {
  const core = directCore()

  /** The owner's storage word for a tree (core admin_owner.rs, TreeWord): root (24) ‖ setting (3) ‖
   * start (4) ‖ height (1). */
  const treeWord = (t: { root: Hex; setting: number; start: number; height: number }) =>
    concat([`0x${t.root.slice(2, 50)}`, numberToHex(t.setting, { size: 3 }), numberToHex(t.start, { size: 4 }), numberToHex(t.height, { size: 1 })])

  /** An RPC whose owner holds `word` in the tree slot of (safe, slot), and nothing elsewhere. */
  async function chainWith(owner: Address, safe: Address, slot: number, word: Hex | null, fail = false) {
    const key = bytesToHex(await core.call<Uint8Array>('adminTreeStorageKey', { safe: hexBytes(safe), slot }))
    const asked: string[] = []
    vi.stubGlobal('fetch', async (_input: string, init?: RequestInit) => {
      const { id, method, params } = JSON.parse(String(init!.body))
      asked.push(method)
      const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { status: 200 })
      if (method === 'eth_chainId') return ok(toHex(CHAIN.id))
      if (method === 'eth_blockNumber') return ok(toHex(HEAD))
      if (method === 'eth_getStorageAt') {
        if (fail) return new Response('busy', { status: 503 })
        const mine = params[0].toLowerCase() === owner.toLowerCase() && params[1].toLowerCase() === key.toLowerCase()
        return ok(mine && word ? word : pad('0x', { size: 32 }))
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: `unexpected ${method}` } }), { status: 200 })
    })
    return asked
  }

  async function browser() {
    const { db } = await freshDb()
    await putSetting(db, `rpc:${CHAIN.id}`, RPC)
    const s = await deviceWithTree(db, core)
    return { env: { db, core }, ...s }
  }

  const onChain = (t: TreeRecord, setting = t.generation) => treeWord({ root: t.root, setting, start: t.start, height: t.height })

  it('its tree enrolled for the Safe on the chain: added', async () => {
    const { env, device, tree } = await browser()
    await chainWith(device.owner, tree.safe, device.slot, onChain(tree))
    expect(await addChoice(env, device, CHAIN.id, tree.safe)).toBe('add')
  })

  it('no tree of this browser for the Safe: the join flow, without reading the chain', async () => {
    const { env, device } = await browser()
    const other = randAddress()
    const asked = await chainWith(device.owner, other, device.slot, null)
    expect(await addChoice(env, device, CHAIN.id, other)).toBe('join')
    expect(asked).toEqual([])
  })

  it('a tree made, but the signer holds none for the Safe (a setup not sent, or refused): the join flow', async () => {
    const { env, device, tree } = await browser()
    await chainWith(device.owner, tree.safe, device.slot, null)
    expect(await addChoice(env, device, CHAIN.id, tree.safe)).toBe('join')
  })

  it('the signer holds another tree for this slot, or one under an earlier setting: the join flow', async () => {
    const { env, device, tree } = await browser()
    await chainWith(device.owner, tree.safe, device.slot, treeWord({ root: toHex(crypto.getRandomValues(new Uint8Array(32))), setting: device.setting, start: tree.start, height: tree.height }))
    expect(await addChoice(env, device, CHAIN.id, tree.safe)).toBe('join')
    forgetContexts()
    await chainWith(device.owner, tree.safe, device.slot, onChain(tree, device.setting - 1))
    expect(await addChoice(env, device, CHAIN.id, tree.safe)).toBe('join')
  })

  it('only this browser’s trees count: one of another slot or setting, or another signer, is no tree here', async () => {
    const { env, device, tree } = await browser()
    const safe = randAddress()
    const asked = await chainWith(device.owner, safe, device.slot, null)
    await putTree(env.db, { ...tree, id: `${tree.id}-slot`, safe, device: device.slot + 1 })
    await putTree(env.db, { ...tree, id: `${tree.id}-setting`, safe, generation: device.setting - 1 })
    await putTree(env.db, { ...tree, id: `${tree.id}-owner`, safe, owner: randAddress() })
    expect(await addChoice(env, device, CHAIN.id, safe)).toBe('join')
    expect(asked).toEqual([])
  })

  it('the chain doesn’t answer: no choice (the screen shows the error)', async () => {
    const { env, device, tree } = await browser()
    await chainWith(device.owner, tree.safe, device.slot, onChain(tree), true)
    await expect(addChoice(env, device, CHAIN.id, tree.safe)).rejects.toThrow()
  })

  it('the member’s own Safe, joined after it exists (as Add opens it): listed as theirs', async () => {
    const { env, device, tree } = await browser()
    const own = soloSafe(device.owner)
    // its tree and enroll call made already: the join goes on to the relayer, which isn't there
    const t = { ...tree, id: treeId(CHAIN.id, own, tree.root), safe: own }
    await putTree(env.db, t)
    await putSetting(env.db, `enroll:${t.id}`, '0x1234')
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (String(input).replace(/\/$/, '') !== RPC) return new Response('not here', { status: 503 })
      const { id, method, params } = JSON.parse(String(init!.body))
      const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { status: 200 })
      if (method === 'eth_chainId') return ok(toHex(CHAIN.id))
      if (method === 'eth_blockNumber') return ok(toHex(HEAD))
      if (method === 'eth_getCode') return ok('0x6000')
      if (method === 'eth_getStorageAt') return ok(pad('0x', { size: 32 }))
      if (method === 'eth_call') {
        const d = decodeFunctionData({ abi: SAFE_READS, data: params[0].data })
        const result = { nonce: 0n, getThreshold: 1n, getOwners: [device.owner], VERSION: '1.4.1' }[d.functionName]
        return ok(encodeFunctionResult({ abi: SAFE_READS, functionName: d.functionName, result } as never))
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: `unexpected ${method}` } }), { status: 200 })
    })
    await expect(askToJoin(env, device, await ctxFor(env.db, CHAIN.id), own, () => {})).rejects.toThrow()
    expect(await joinedSafes(env.db)).toEqual([expect.objectContaining({ chain: CHAIN.id, safe: own, solo: true })])
  })

  it('the join flow’s route names the Safe and its chain', () => {
    const safe = randAddress()
    expect(joinPath(CHAIN.id, safe.toLowerCase() as Address)).toBe(`/join/${safe}/${CHAIN.id}`)
  })
})

describe('the Safes that list the signer a device’s words make, before the advice to erase it: the relayer’s list, then Safe’s service’s', () => {
  const RELAYER = 'http://relayer-owner-safes.test'
  const QUEUE = `${RELAYER}/queue/${CHAIN.id}/api`
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  const list = (addresses: string[]) => json({ count: addresses.length, next: null, previous: null, results: addresses.map((address) => ({ address })) })
  const terms = json({ chains: [{ chainId: CHAIN.id, name: CHAIN.name, currencies: {}, queue: `/queue/${CHAIN.id}/api` }], feeAccount: randAddress(), feeUsd: '0', usdDecimals: 6 })
  /** the relayer's list and Safe's service's, each by its answer */
  async function lists(relayer: () => Response, service: () => Response) {
    const s = await setup({}, (url) => (url === `${RELAYER}/` ? terms.clone() : url.startsWith(`${QUEUE}/v2/owners/${OWNER}/safes/`) ? relayer() : url.startsWith(`${CHAIN.service}/v2/owners/${OWNER}/safes/`) ? service() : new Response('{}', { status: 404 })))
    await putSetting(s.env.db, 'relayer', RELAYER)
    return s
  }
  const asked = (c: Chain, base: string) => c.fetched.filter((u) => u.startsWith(base))

  it('a Safe that lists it now: listed, named with its chain; the relayer’s answer is enough, and Safe’s service isn’t asked', async () => {
    const { chain, env } = await lists(
      () => list([TEAM, LEFT]),
      () => list([]),
    )
    expect(await ownerSafes(env, OWNER)).toEqual({ kind: 'listed', safes: [{ chain: CHAIN, safe: TEAM }] })
    expect(asked(chain, SERVICE)).toEqual([])
  })

  it('the relayer knows none, Safe’s service names one that lists it: listed', async () => {
    const { env } = await lists(
      () => list([]),
      () => list([LEFT, TEAM]),
    )
    expect(await ownerSafes(env, OWNER)).toEqual({ kind: 'listed', safes: [{ chain: CHAIN, safe: TEAM }] })
  })

  it('none: Safe’s service answered on every chain, and no Safe either list names lists it now; the relayer’s trouble doesn’t matter', async () => {
    const { env } = await lists(
      () => json({ error: 'no' }, 404),
      () => list([LEFT]),
    )
    expect(await ownerSafes(env, OWNER)).toEqual({ kind: 'none' })
  })

  it('failed: Safe’s service didn’t answer, even though the relayer’s list is empty (it knows only the Safes it served)', async () => {
    const { env } = await lists(
      () => list([]),
      () => json({ error: 'down' }, 500),
    )
    const r = await ownerSafes(env, OWNER)
    expect(r.kind).toBe('failed')
    expect(r.kind === 'failed' && r.why).toEqual([`${CHAIN.name}: Safe’s Transaction Service answered HTTP 500.`])
  })

  it('failed: Safe’s service switched off in Settings; not asked', async () => {
    const { chain, env } = await lists(
      () => list([]),
      () => list([TEAM]),
    )
    await setServiceOn(env.db, SAFE_SERVICE_ID, false)
    const r = await ownerSafes(env, OWNER)
    expect(r).toMatchObject({ kind: 'failed', why: [expect.stringMatching(/switched off in Settings/)] })
    expect(asked(chain, SERVICE)).toEqual([])
  })

  it('failed: a Safe a list names can’t be read on the chain', async () => {
    const { env } = await lists(
      () => list([NOT_SAFE]),
      () => list([]),
    )
    const r = await ownerSafes(env, OWNER)
    expect(r).toMatchObject({ kind: 'failed', why: [expect.stringContaining(NOT_SAFE)] })
  })
})
