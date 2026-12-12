// The two queues (#47): the merge of their lists, the stale-log check's rule (the relayer's queue
// must answer; Safe's service only for a tree made before the rule), a signature that only the
// relayer's queue holds, and the chain scan of the Safe's executions.

import { IDBFactory } from 'fake-indexeddb'
import { type Address, type Hex, encodeAbiParameters, parseAbiParameters, toHex } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type TreeRecord, all, openDb, writeStrict } from '../src/lib/db'
import { type Core, Refused, recordThenSign } from '../src/lib/keylog'
import { type Queues, merge, postProposal, roomAt, withData } from '../src/lib/queues'
import { contractSignature, encodeForCore, execCalldata, pack, safeTx } from '../src/lib/safe'
import { EXECUTION_FAILURE, EXECUTION_SUCCESS, SAFE_MULTISIG_TRANSACTION, keepCursor, scanSince } from '../src/lib/scan'
import { Service, ServiceError, type ServiceTx } from '../src/lib/service'
import { StaleLog, type StaleSources, sources, staleLogCheck } from '../src/lib/stale'
import { ChainStandIn } from './chain-stand-in'
import { deviceWithTree, freshDb, hexBytes, randAddress, wasm } from './helpers'

const STORES = ['device', 'certs', 'trees', 'uses', 'stateless', 'safes', 'settings', 'checked', 'held']

async function copyDb(from: IDBDatabase): Promise<IDBDatabase> {
  const to = await openDb(new IDBFactory())
  for (const s of STORES) {
    const rows = await all<unknown>(from, s)
    if (rows.length) await writeStrict(to, s, rows)
  }
  return to
}

function sign(db: IDBDatabase, core: Core, device: any, tree: TreeRecord, nonce: number, value: bigint) {
  const t = safeTx({ to: randAddress(), value, nonce: BigInt(nonce) })
  const h = toHex(wasm.safe_tx_hash(BigInt(tree.chain), hexBytes(tree.safe), encodeForCore(t)))
  return recordThenSign(db, core, device, tree, encodeForCore(t), nonce, h).then((s) => ({ ...s, tx: t, hash: h }))
}

const qtx = (safe: Address, nonce: number, hash: string, confirmations: { owner: Address; signature: string }[], more: Partial<ServiceTx> = {}): ServiceTx =>
  ({ safe, nonce, safeTxHash: hash, isExecuted: false, confirmations, ...more }) as unknown as ServiceTx

/** Queues whose reads give `relayer` and `service`, or throw where they are null. */
function fakeQueues(relayer: ServiceTx[] | null, service: ServiceTx[] | null, keepsQueue = true, serviceOff = false): Queues {
  const read = (txs: ServiceTx[] | null, name: string) =>
    ({
      inRange: async () => {
        if (!txs) throw new ServiceError(`${name} didn’t answer (fetch failed)`)
        return txs
      },
    }) as any
  return {
    chainId: 11155111,
    relayerUrl: 'https://relayer.example',
    relayer: keepsQueue ? { read: read(relayer, 'The relayer’s queue'), write: null as any } : null,
    service: serviceOff ? null : { read: read(service, 'Safe’s Transaction Service'), write: null as any },
  }
}

describe('the merge of two queues', () => {
  it('one transaction per SafeTx hash, the union of the confirmations, each with where it is held', () => {
    const safe = randAddress()
    const a = randAddress()
    const b = randAddress()
    const h1 = toHex(new Uint8Array(32).fill(1))
    const h2 = toHex(new Uint8Array(32).fill(2))
    const out = merge([
      { source: 'relayer', txs: [qtx(safe, 4, h1, [{ owner: a, signature: '0xaa' }, { owner: a, signature: '0xab' }]), qtx(safe, 5, h2, [{ owner: b, signature: '0xbb' }])] },
      { source: 'service', txs: [qtx(safe, 4, h1.toUpperCase().replace('0X', '0x'), [{ owner: a, signature: '0xAA' }], { isExecuted: true, transactionHash: '0xee' as any })] },
    ])
    expect(out.map((t) => [Number(t.nonce), t.held])).toEqual([
      [4, ['relayer', 'service']],
      [5, ['relayer']],
    ])
    expect(out[0].confirmations!.map((c) => [c.signature, c.held])).toEqual([
      ['0xaa', ['relayer', 'service']],
      ['0xab', ['relayer']],
    ])
    // an execution either queue saw
    expect(out[0].isExecuted).toBe(true)
    expect(out[0].transactionHash).toBe('0xee')
  })
})

describe('the merge, as the checked-queues recording found it (#69)', () => {
  const safe = randAddress()
  const a = randAddress()
  const me = randAddress()
  const h1 = toHex(new Uint8Array(32).fill(1))
  const h2 = toHex(new Uint8Array(32).fill(2))
  const at = (min: number) => new Date(Date.UTC(2026, 11, 12, 0, min)).toISOString()
  const conf = (owner: Address, signature: Hex, min: number) => ({ owner, signature, submissionDate: at(min) })
  // Safe's service: a's signature, a stranger's under a's name, a's again; another hash at the same nonce, later
  const service = [qtx(safe, 0, h1, [conf(a, '0xaa', 1), conf(a, '0x55', 2), conf(a, '0xaa', 3)], { submissionDate: at(1) }), qtx(safe, 0, h2, [], { submissionDate: at(5) })]

  it('a signature a queue lists twice, listed the same by the other queue: each copy held by both, none only by the relayer', () => {
    const [t] = merge([
      { source: 'relayer', txs: [service[0]] },
      { source: 'service', txs: [service[0]] },
    ])
    expect(t.confirmations!.map((c) => [c.signature, c.held])).toEqual([
      ['0xaa', ['relayer', 'service']],
      ['0x55', ['relayer', 'service']],
      ['0xaa', ['relayer', 'service']],
    ])
  })

  it('after a confirm: the list and the queue’s order as before, the new signature last; the copy stays', () => {
    const before = merge([
      { source: 'relayer', txs: [service[0]] },
      { source: 'service', txs: service },
    ])
    // the relayer's queue holds the transaction itself now, from the confirm (later), with this browser's signature only
    const mine = conf(me, '0xee', 9)
    const after = merge([
      { source: 'relayer', txs: [qtx(safe, 0, h1, [mine], { submissionDate: at(9) })] },
      { source: 'service', txs: [{ ...service[0], confirmations: [...service[0].confirmations!, mine] }, service[1]] },
    ])
    expect(before.map((t) => t.safeTxHash)).toEqual([h1, h2])
    expect(after.map((t) => t.safeTxHash)).toEqual([h1, h2])
    expect(after[0].submissionDate).toBe(at(1))
    expect(before[0].confirmations!.map((c) => c.signature)).toEqual(['0xaa', '0x55', '0xaa'])
    expect(after[0].confirmations!.map((c) => [c.signature, c.held])).toEqual([
      ['0xaa', ['service']],
      ['0x55', ['service']],
      ['0xaa', ['service']],
      ['0xee', ['relayer', 'service']],
    ])
  })
})

describe('lists, page after page', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('the pending list follows `next`, also when a page holds fewer rows than its limit', async () => {
    const base = 'https://relayer.example/queue/11155111/api'
    const safe = randAddress()
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url)
      const second = new URL(url).searchParams.get('offset') === '3'
      const rows = (second ? [3, 4] : [0, 1, 2]).map((i) => qtx(safe, 7 + (i % 2), toHex(new Uint8Array(32).fill(i + 1)), []))
      const next = second ? null : `${base}/v2/safes/${safe}/multisig-transactions/?executed=false&nonce__gte=7&limit=100&ordering=nonce&offset=3`
      return new Response(JSON.stringify({ count: 5, next, previous: null, results: rows }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const got = await new Service(base, 'The relayer’s queue').pending(safe, 7)
    expect(got).toHaveLength(5)
    expect(asked).toHaveLength(2)
    expect(asked[1]).toContain('/queue/11155111/api/v2/safes/')
    expect(got.map((t) => Number(t.nonce))).toEqual([7, 7, 7, 8, 8])
  })
})

describe('room at a nonce, with the limits the relayer’s terms name', () => {
  const safe = randAddress()
  const me = randAddress()
  const other = randAddress()
  const LIMITS = { perNonce: 5, perOwnerPerNonce: 2, cancelsApart: true, cancelsPerOwnerPerNonce: 1 }
  const at = (proposer: Address, i: number, more: Partial<ServiceTx> = {}) =>
    qtx(safe, 4, toHex(new Uint8Array(32).fill(i)), [], { proposer, to: randAddress(), value: '1', data: null, operation: 0, ...more } as Partial<ServiceTx>)
  const cancelAt = (proposer: Address, i: number) => at(proposer, i, { to: safe, value: '0', data: null })
  function queues(there: ServiceTx[], limits: Queues['limits']): Queues {
    return {
      chainId: 11155111,
      relayerUrl: 'https://relayer.example',
      relayer: { read: { atNonce: async () => there } as any, write: null as any },
      limits,
      service: { read: null as any, write: null as any },
    }
  }
  const proposal = safeTx({ to: randAddress(), value: 1n, nonce: 4n })
  const cancel = safeTx({ to: safe, nonce: 4n })
  const fresh = toHex(new Uint8Array(32).fill(99))

  it('two of one signer fill its share; the others still have room, and a cancel too', async () => {
    const there = [at(me, 1), at(me, 2)]
    await expect(roomAt(queues(there, LIMITS), safe, proposal, fresh, me)).rejects.toThrow(/2 proposals of yours at nonce 4.*a rejection still has room/)
    await roomAt(queues(there, LIMITS), safe, proposal, fresh, other)
    await roomAt(queues(there, LIMITS), safe, cancel, fresh, me)
  })

  it('five at the nonce fill it, cancels apart; one cancel of each signer', async () => {
    const there = [at(other, 1), at(other, 2), at(randAddress(), 3), at(randAddress(), 4), at(randAddress(), 5), cancelAt(other, 6)]
    await expect(roomAt(queues(there, LIMITS), safe, proposal, fresh, me)).rejects.toThrow(/holds 5 transactions at nonce 4.*a rejection still has room/)
    await roomAt(queues(there, LIMITS), safe, cancel, fresh, me)
    await expect(roomAt(queues(there, LIMITS), safe, cancel, fresh, other)).rejects.toThrow(/a rejection of yours at nonce 4 already: confirm that one/)
  })

  it('the same transaction there already is a confirmation: always room', async () => {
    const there = [at(me, 1), at(me, 2)]
    await roomAt(queues(there, LIMITS), safe, proposal, toHex(new Uint8Array(32).fill(2)), me)
  })

  it('a relayer whose terms name no limits: 5 a nonce, cancels counted', async () => {
    const there = [at(me, 1), at(me, 2), at(me, 3), at(me, 4)]
    await roomAt(queues(there, null), safe, proposal, fresh, me)
    await expect(roomAt(queues([...there, cancelAt(other, 5)], null), safe, cancel, fresh, me)).rejects.toThrow(/holds 5 transactions at nonce 4/)
  })
})

describe('a transaction whose data the relayer’s queue let go', () => {
  const safe = randAddress()
  const h = toHex(new Uint8Array(32).fill(3))
  const conf = { owner: randAddress(), signature: '0x01' }
  it('the merge takes the data from Safe’s service when it has it', () => {
    const [t] = merge([
      { source: 'relayer', txs: [qtx(safe, 2, h, [conf], { data: null, dataDropped: true })] },
      { source: 'service', txs: [qtx(safe, 2, h, [], { data: '0xabcd' })] },
    ])
    expect(t.dataDropped).toBeUndefined()
    expect(t.data).toBe('0xabcd')
    expect(t.confirmations).toHaveLength(1)
    expect(withData(t)).toBe(t)
  })
  it('kept by no queue: confirming or sending it is refused with the reason', () => {
    const [t] = merge([{ source: 'relayer', txs: [qtx(safe, 2, h, [conf], { data: null, dataDropped: true })] }])
    expect(() => withData(t)).toThrow(/No queue holds this transaction’s data any more/)
  })
})

describe('writes: the relayer’s queue first', () => {
  const tx = safeTx({ to: randAddress(), nonce: 3n })
  const hash = toHex(new Uint8Array(32).fill(7))
  function writers(relayer: (() => Promise<void>)[], service: () => Promise<void>) {
    const calls: string[] = []
    const q: Queues = {
      chainId: 11155111,
      relayerUrl: 'https://relayer.example',
      relayer: { read: null as any, write: { propose: async () => (calls.push('relayer'), relayer.shift()!()), confirm: async () => {} } },
      service: { read: null as any, write: { propose: async () => (calls.push('service'), service()), confirm: async () => {} } },
    }
    return { q, calls }
  }

  it('asks again when the relayer says to wait (busy, 503), then copies to Safe’s service; its refusal is a note', async () => {
    const { q, calls } = writers(
      [
        async () => {
          throw new ServiceError('The relayer’s queue: HTTP 503: busy', 503, 1)
        },
        async () => {},
      ],
      async () => {
        throw new ServiceError('Safe’s Transaction Service: HTTP 422', 422)
      },
    )
    const steps: string[] = []
    const r = await postProposal(q, randAddress(), tx, hash, randAddress(), '0x01', (s) => steps.push(s))
    expect(calls).toEqual(['relayer', 'relayer', 'service'])
    expect(steps.some((s) => s.includes('wait 1 seconds (busy)'))).toBe(true)
    expect(r.mirror).toMatch(/didn’t take it .*HTTP 422.*The relayer’s queue holds it/)
  })

  it('Safe’s service switched off: the relayer’s queue alone, and the note says why there is no copy', async () => {
    const { q, calls } = writers([async () => {}], async () => {})
    const steps: string[] = []
    const r = await postProposal({ ...q, service: null }, randAddress(), tx, hash, randAddress(), '0x01', (s) => steps.push(s))
    expect(calls).toEqual(['relayer'])
    expect(steps.some((s) => s.includes('Safe’s Transaction Service'))).toBe(false)
    expect(r.mirror).toMatch(/switched off in Settings: it got no copy.*The relayer’s queue holds it/)
  })

  it('a refusal by the relayer’s queue stops the flow: Safe’s service gets nothing', async () => {
    const { q, calls } = writers(
      [
        async () => {
          throw new ServiceError('The relayer’s queue didn’t take the proposal: HTTP 409: the queue holds 5 transactions', 409)
        },
      ],
      async () => {},
    )
    await expect(postProposal(q, randAddress(), tx, hash, randAddress(), '0x01', () => {})).rejects.toThrow(/HTTP 409.*gave the signature to no one else/)
    expect(calls).toEqual(['relayer'])
  })
})

describe('the stale-log check over the queues (the relayer first)', () => {
  it('finds a signature that only the relayer’s queue holds', async () => {
    const { db } = await freshDb()
    const { core, device, tree } = await deviceWithTree(db)
    const copy = await copyDb(db)
    const s = await sign(db, core, device, tree, 5, 1n)
    const relayer = [qtx(tree.safe, 5, s.hash, [{ owner: device.owner, signature: contractSignature(device.owner, s.data) }])]
    const q = fakeQueues(relayer, [])
    const src = (d: IDBDatabase): StaleSources => ({ ...sources(null as any, d, q, { ...tree, relayerFirst: true }, tree.safe, 1n, 5), scan: undefined })
    await expect(staleLogCheck(db, core, tree, src(db))).resolves.toEqual({ signatures: 1, executions: 0 })
    await expect(staleLogCheck(copy, core, tree, src(copy))).rejects.toBeInstanceOf(StaleLog)
    await expect(staleLogCheck(copy, core, tree, src(copy))).rejects.toThrow(/the relayer’s queue \(nonce 5\)/)
  })

  it('refuses when the relayer’s queue doesn’t answer, or the relayer keeps none', async () => {
    const { db } = await freshDb()
    const { core, tree } = await deviceWithTree(db)
    const t = { ...tree, relayerFirst: true }
    for (const q of [fakeQueues(null, []), fakeQueues([], [], false)]) {
      const src = { ...sources(null as any, db, q, t, tree.safe, 1n, 5), scan: undefined }
      await expect(staleLogCheck(db, core, t, src)).rejects.toBeInstanceOf(Refused)
    }
    await expect(staleLogCheck(db, core, t, { ...sources(null as any, db, fakeQueues(null, []), t, tree.safe, 1n, 5), scan: undefined })).rejects.toThrow(/signs nothing until the relayer answers/)
  })

  it('goes on without Safe’s service for a tree made under the rule, not for one made before', async () => {
    const { db } = await freshDb()
    const { core, tree } = await deviceWithTree(db)
    const q = fakeQueues([], null)
    const under = { ...tree, relayerFirst: true }
    await expect(staleLogCheck(db, core, under, { ...sources(null as any, db, q, under, tree.safe, 1n, 5), scan: undefined })).resolves.toEqual({ signatures: 0, executions: 0 })
    await expect(staleLogCheck(db, core, tree, { ...sources(null as any, db, q, tree, tree.safe, 1n, 5), scan: undefined })).rejects.toThrow(/from before the relayer kept a queue.*Try again once Safe’s service answers/)
  })

  it('Safe’s service switched off: a tree made under the rule goes on, one made before is refused with the switch named', async () => {
    const { db } = await freshDb()
    const { core, tree } = await deviceWithTree(db)
    const q = fakeQueues([], [], true, true)
    const under = { ...tree, relayerFirst: true }
    await expect(staleLogCheck(db, core, under, { ...sources(null as any, db, q, under, tree.safe, 1n, 5), scan: undefined })).resolves.toEqual({ signatures: 0, executions: 0 })
    await expect(staleLogCheck(db, core, tree, { ...sources(null as any, db, q, tree, tree.safe, 1n, 5), scan: undefined })).rejects.toThrow(/switched off in Settings.*Switch the service on to sign with this key tree/)
  })

  it('finds a signature in an execution that only the chain scan sees, and keeps the scan’s cursor only when it passes', async () => {
    const { db } = await freshDb()
    const { core, device, tree } = await deviceWithTree(db)
    const copy = await copyDb(db)
    const s = await sign(db, core, device, tree, 5, 3n)
    const blob = pack([{ owner: device.owner, data: s.data, contract: true }])
    const kept: string[] = []
    const src = (d: string): StaleSources => ({
      queues: async () => [{ source: 'relayer', txs: [] }],
      executionInput: async () => undefined,
      scan: async () => ({ executions: [{ txHash: '0x01', block: 10n, signatures: blob }], complete: true, next: { block: '10', nonce: 6 }, keep: async () => void kept.push(d) }),
    })
    await expect(staleLogCheck(copy, core, tree, src('copy'))).rejects.toThrow(/found by the scan of the Safe’s logs/)
    await expect(staleLogCheck(db, core, tree, src('db'))).resolves.toEqual({ signatures: 1, executions: 1, scanComplete: true })
    expect(kept).toEqual(['db'])
  })
})

describe('the chain scan', () => {
  const MULTISIG = parseAbiParameters('address, uint256, bytes, uint8, uint256, uint256, uint256, address, address, bytes, bytes')

  /** A chain whose logs of `safe` are `logs` and whose transactions are `txs`; eth_getLogs refuses a
   * range of more than `maxRange` blocks, and one that ends past `refuseAbove`. `calls`: the
   * ranges asked. */
  function fakeCtx(safe: Address, logs: ReturnType<typeof log>[], txs: Record<string, { to: Address; input: Hex }> = {}, maxRange = 1_000_000n, refuseAbove?: bigint) {
    const chain = new ChainStandIn({ head: 1_000_000n })
    chain.maxLogRange = maxRange
    chain.logsUpTo = refuseAbove
    for (const l of logs) chain.addLog({ address: safe, topics: l.topics, data: l.data, blockNumber: BigInt(l.blockNumber), transactionHash: l.transactionHash, logIndex: Number(l.logIndex) })
    for (const [hash, t] of Object.entries(txs)) chain.addTransaction({ hash: hash as Hex, to: t.to, input: t.input })
    const calls: [bigint, bigint][] = []
    chain.intercept((method, params) => {
      if (method === 'eth_getLogs') calls.push([BigInt(params[0].fromBlock), BigInt(params[0].toBlock)])
      return undefined
    })
    return { calls, ctx: chain.ctx() }
  }
  const log = (topic: Hex, block: number, tx: Hex, index: number, data: Hex = toHex(new Uint8Array(64))) => ({
    topics: [topic],
    data,
    blockNumber: toHex(block),
    transactionHash: tx,
    logIndex: toHex(index),
  })
  const hash = (n: number) => toHex(new Uint8Array(32).fill(n))

  it('reads SafeL2’s signatures from its event, a plain Safe’s from the input, and reports a nested one without them', async () => {
    const { db } = await freshDb()
    const { tree } = await deviceWithTree(db, undefined, 5)
    const safe = tree.safe as Address
    const sigL2 = '0x' + '11'.repeat(70)
    const event = encodeAbiParameters(MULTISIG, [randAddress(), 0n, '0x', 0, 0n, 0n, 0n, randAddress(), randAddress(), sigL2 as any, '0x'])
    const plainSig = ('0x' + '22'.repeat(65)) as `0x${string}`
    const plainInput = execCalldata(safeTx({ to: randAddress(), nonce: 6n }), plainSig)
    const { ctx } = fakeCtx(
      safe,
      [
        log(SAFE_MULTISIG_TRANSACTION, 100, hash(1), 0, event),
        log(EXECUTION_SUCCESS, 100, hash(1), 1),
        log(EXECUTION_FAILURE, 120, hash(2), 0),
        log(EXECUTION_SUCCESS, 130, hash(3), 4),
      ],
      { [hash(2)]: { to: safe, input: plainInput }, [hash(3)]: { to: randAddress(), input: '0x1234' } },
    )
    // the Safe is at nonce 8: three executions since the tree's first nonce, 5
    const sc = await scanSince(ctx, db, tree, safe, 200n, 8)
    expect(sc.complete).toBe(true)
    expect(sc.next).toEqual({ block: '200', nonce: 8 })
    expect(sc.executions.map((e) => [e.txHash, e.signatures])).toEqual([
      [hash(1), sigL2],
      [hash(2), plainSig],
      [hash(3), null],
    ])
  })

  it('goes on from its cursor, and keeps none when it found fewer executions than nonces used', async () => {
    const { db } = await freshDb()
    const { tree } = await deviceWithTree(db, undefined, 5)
    const safe = tree.safe as Address
    const { ctx, calls } = fakeCtx(safe, [log(EXECUTION_SUCCESS, 300, hash(4), 0)], {}, 5_000n)
    await keepCursor(db, tree, { block: '250', nonce: 6 })
    // nonce 6 to 8 used since block 250, one execution found: not complete
    const partial = await scanSince(ctx, db, tree, safe, 20_000n, 8)
    expect(partial).toMatchObject({ complete: false, next: null })
    // the RPC's range limit: halved until it took one
    expect(calls[0]).toEqual([251n, 10_250n])
    expect(calls.some(([f, t]) => t - f + 1n <= 5_000n)).toBe(true)
    // one nonce used since: complete, and the next cursor
    const done = await scanSince(ctx, db, tree, safe, 20_000n, 7)
    expect(done).toMatchObject({ complete: true, next: { block: '20000', nonce: 7 } })
    // nothing new past its block
    expect(await scanSince(ctx, db, { ...tree }, safe, 250n, 7)).toMatchObject({ executions: [], complete: true, next: null })
  })

  it('stopped early, it keeps a cursor where it got, its nonce counted from what it found', async () => {
    const { db } = await freshDb()
    const { tree } = await deviceWithTree(db, undefined, 5)
    const safe = tree.safe as Address
    const { ctx } = fakeCtx(safe, [log(EXECUTION_SUCCESS, 300, hash(4), 0)], {}, 1_000_000n, 5_000n)
    await keepCursor(db, tree, { block: '250', nonce: 6 })
    const sc = await scanSince(ctx, db, tree, safe, 20_000n, 8)
    expect(sc.complete).toBe(false)
    expect(sc.executions).toHaveLength(1)
    expect(sc.next!.nonce).toBe(7)
    expect(BigInt(sc.next!.block)).toBeGreaterThan(300n)
    expect(BigInt(sc.next!.block)).toBeLessThanOrEqual(5_000n)
  })
})
