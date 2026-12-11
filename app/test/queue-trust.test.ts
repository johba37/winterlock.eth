// Two queues that disagree, and the lists the app chooses from (src/lib/queues.ts's mergeChecked,
// src/lib/queue-trust.ts): of two listings under one SafeTx hash, the fields that hash to it; the
// next free nonce, the nonces a replacement or a cancel can take, and a queued cancel to confirm,
// each from transactions whose fields hash to their hash and whose confirmations the checks count
// (confirmations.ts). The chain is a stand-in that answers the Safe's reads; the owners sign with
// ECDSA, which the checks recover here. No network.

import { type Address, decodeFunctionData, encodeFunctionResult, getAddress, parseAbi, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cancelSignable } from '../src/lib/admin-flows'
import type { Ctx } from '../src/lib/chain'
import { CHAINS } from '../src/lib/chains'
import type { RelayerTerms } from '../src/lib/relayer'
import { type Hex, putSetting } from '../src/lib/db'
import { collect, listingHash, nextNonce, queue, queuedCancel, safeTxHash } from '../src/lib/flows'
import { type Checked, cancelToConfirm, forNonces, nextFree } from '../src/lib/queue-trust'
import { type Queues, merge, mergeChecked, pending, transaction } from '../src/lib/queues'
import { choicesFrom } from '../src/lib/replace'
import { type SafeTx, cancelTx, safeTx, toService } from '../src/lib/safe'
import type { ServiceTx, Source } from '../src/lib/service'
import { directCore, freshDb } from './helpers'

const core = directCore()
const CHAIN = CHAINS[0].id
const SAFE = getAddress('0x00000000000000000000000000000000000005af')
const TO = getAddress('0x00000000000000000000000000000000000000b0')
const alice = privateKeyToAccount(generatePrivateKey())
const bob = privateKeyToAccount(generatePrivateKey())
const stranger = privateKeyToAccount(generatePrivateKey())
const hashOf = listingHash(core, CHAIN, SAFE)

const hash = (t: SafeTx) => safeTxHash(core, CHAIN, SAFE, t)
type Conf = { owner: Address; signature: Hex }
/** A queue's row: `t`'s fields listed under `h` (by default their own hash). */
const row = async (t: SafeTx, confirmations: Conf[] = [], h?: Hex): Promise<ServiceTx> =>
  ({ safe: SAFE, ...toService(t), safeTxHash: h ?? (await hash(t)), isExecuted: false, confirmations: confirmations.map((c) => ({ ...c, signatureType: 'EOA' })) }) as unknown as ServiceTx
const signed = async (who: typeof alice, h: Hex, label: Address = who.address): Promise<Conf> => ({ owner: label, signature: await who.sign({ hash: h }) })

const HONEST = safeTx({ to: TO, value: 10n ** 16n, nonce: 4n })
/** the same hash's fields as a queue that lies tells them: another amount, another recipient */
const LIE_VALUE = { ...HONEST, value: 10n ** 18n }
const LIE_TO = { ...HONEST, to: getAddress('0x00000000000000000000000000000000000000b1') }

describe('two queues that list different fields under one SafeTx hash', () => {
  const lists = (relayer: ServiceTx, service: ServiceTx): { source: Source; txs: ServiceTx[] }[] => [
    { source: 'relayer', txs: [relayer] },
    { source: 'service', txs: [service] },
  ]

  it('honest and lying, in either order: the fields that hash to the hash, with both queues’ confirmations', async () => {
    const h = await hash(HONEST)
    const a = await signed(alice, h)
    const b = await signed(bob, h)
    for (const [first, second] of [
      [await row(HONEST, [a], h), await row(LIE_VALUE, [b], h)],
      [await row(LIE_VALUE, [a], h), await row(HONEST, [b], h)],
    ]) {
      const [t] = await mergeChecked(lists(first, second), hashOf)
      expect(BigInt(t.value)).toBe(HONEST.value)
      expect(await hashOf(t)).toBe(h)
      expect(t.held).toEqual(['relayer', 'service'])
      expect(t.confirmations!.map((c) => c.signature)).toEqual([a.signature, b.signature])
    }
    // the first queue's fields, as before, when no core's hash is asked for
    const [plain] = merge(lists(await row(LIE_VALUE, [], h), await row(HONEST, [], h)))
    expect(BigInt(plain.value)).toBe(LIE_VALUE.value)
  })

  it('both lying: the first queue’s fields stay, and they don’t hash to it', async () => {
    const h = await hash(HONEST)
    const [t] = await mergeChecked(lists(await row(LIE_VALUE, [], h), await row(LIE_TO, [], h)), hashOf)
    expect(BigInt(t.value)).toBe(LIE_VALUE.value)
    expect(await hashOf(t)).not.toBe(h)
  })

  it('both honest: the same fields, nothing to choose', async () => {
    const h = await hash(HONEST)
    const asked: ServiceTx[] = []
    const [t] = await mergeChecked(lists(await row(HONEST, [], h), await row(HONEST, [], h)), async (x) => (asked.push(x), hashOf(x)))
    expect(await hashOf(t)).toBe(h)
    expect(asked).toEqual([])
  })

  it('a listing whose data the relayer’s queue let go isn’t chosen; the other’s fields are', async () => {
    const h = await hash(HONEST)
    const dropped = { ...(await row(LIE_VALUE, [], h)), data: null, dataDropped: true } as ServiceTx
    const [t] = await mergeChecked(lists(dropped, await row(HONEST, [], h)), hashOf)
    expect(t.dataDropped).toBeUndefined()
    expect(BigInt(t.value)).toBe(HONEST.value)
  })

  it('the reads: the pending list and one transaction by hash keep the fields that hash, in nonce order', async () => {
    const h = await hash(HONEST)
    const later = await row(safeTx({ to: TO, value: 1n, nonce: 3n }))
    const relayer = [await row(LIE_VALUE, [], h)]
    const service = [await row(HONEST, [], h), later]
    const q: Queues = {
      chainId: CHAIN,
      relayerUrl: 'https://relayer.example',
      relayer: { read: { pending: async () => relayer, transaction: async () => relayer[0] } as any, write: null as any },
      service: { read: { pending: async () => service, transaction: async () => service[0] } as any, write: null as any },
    }
    const list = (await pending(q, SAFE, 3, hashOf)).value
    expect(list.map((t) => [Number(t.nonce), BigInt(t.value)])).toEqual([
      [3, 1n],
      [4, HONEST.value],
    ])
    expect(BigInt((await transaction(q, h, hashOf)).value.value)).toBe(HONEST.value)
    expect(BigInt((await transaction(q, h)).value.value)).toBe(LIE_VALUE.value)
  })
})

// --- the rules, on transactions as the checks left them ---

const item = (nonce: number, more: Partial<Checked> = {}): Checked => ({
  tx: safeTx({ to: TO, value: BigInt(nonce), nonce: BigInt(nonce) }),
  hash: toHex(new Uint8Array(32).fill(nonce)),
  hashOk: true,
  confirmations: 1,
  ...more,
})

describe('the next free nonce, from the checked lists', () => {
  it('a transaction whose fields don’t hash to its hash counts nowhere, signed or not', () => {
    expect(nextFree(4, [item(4), item(5, { hashOk: false })])).toBe(5)
    expect(nextFree(4, [item(4, { hashOk: false })])).toBe(4)
  })

  it('one with a confirmation that counts sets it at any nonce', () => {
    expect(nextFree(4, [item(4), item(9)])).toBe(10)
  })

  it('one without holds only the nonce just after the Safe’s and the signed ones: a made-up one pushes by one at most', () => {
    // the next nonce
    expect(nextFree(4, [item(4, { confirmations: 0 })])).toBe(5)
    expect(nextFree(4, [item(4), item(5, { confirmations: 0 })])).toBe(6)
    // further ahead: nothing
    expect(nextFree(4, [item(4), item(9, { confirmations: 0 })])).toBe(5)
    expect(nextFree(4, [item(5, { confirmations: 0 })])).toBe(4)
    expect(nextFree(4, [item(4, { confirmations: 0 }), item(5, { confirmations: 0 }), item(6, { confirmations: 0 })])).toBe(5)
    // below a signed one it still counts as pending there
    expect(forNonces(4, [item(4, { confirmations: 0 }), item(6)]).map((i) => Number(i.tx.nonce))).toEqual([4, 6])
  })

  it('used nonces count nowhere; proposals made here (`also`) count', () => {
    expect(nextFree(6, [item(4), item(5)])).toBe(6)
    expect(nextFree(4, [item(4)], [3, 7])).toBe(8)
  })

  it('the nonces a replacement or a cancel can take: none that only a made-up or mis-hashed transaction holds', () => {
    const checked = [item(4), item(4, { hashOk: false }), item(5, { confirmations: 0 }), item(6, { hashOk: false }), item(9, { confirmations: 0 })]
    const c = choicesFrom(
      4,
      forNonces(4, checked).map((i) => Number(i.tx.nonce)),
      { start: 0, height: 6 },
      [],
    )
    expect(c.options.map((o) => [o.nonce, o.next, o.pending])).toEqual([
      [4, false, 1],
      [5, false, 1],
      [6, true, 0],
    ])
  })
})

describe('a queued cancel to confirm, from the checked list', () => {
  const PLAIN = toHex(new Uint8Array(32).fill(0xcc))
  it('refuses one whose fields don’t hash to its hash, and one whose confirmations don’t count', () => {
    expect(cancelToConfirm([item(4, { hash: PLAIN, hashOk: false })], 4, PLAIN)).toBeNull()
    expect(cancelToConfirm([item(4, { hash: PLAIN, confirmations: 0 })], 4, PLAIN)).toBeNull()
  })
  it('takes the plain one first, else the first listed; only at the nonce asked', () => {
    const refund = item(4, { hash: toHex(new Uint8Array(32).fill(0xaa)) })
    expect(cancelToConfirm([refund, item(4, { hash: PLAIN })], 4, PLAIN)).toBe(PLAIN)
    expect(cancelToConfirm([refund, item(4, { hash: PLAIN, confirmations: 0 })], 4, PLAIN)).toBe(refund.hash)
    expect(cancelToConfirm([refund], 5, PLAIN)).toBeNull()
  })
})

// --- through the flows, with two queues that lie ---

describe('the flows, from two queues that lie', () => {
  afterEach(() => vi.unstubAllGlobals())

  const SAFE_READS = parseAbi(['function nonce() view returns (uint256)', 'function getThreshold() view returns (uint256)', 'function getOwners() view returns (address[])', 'function VERSION() view returns (string)'])
  const RPC = 'http://rpc.queue-trust.test'
  const RELAYER = 'https://relayer.queue-trust.test'
  const QUEUE = `${RELAYER}/queue/${CHAIN}/api`
  const SERVICE = CHAINS[0].service

  /** A 2-of-2 Safe of alice and bob at nonce 4, the relayer's queue listing `relayer` and Safe's
   * service `service`. */
  async function stub(relayer: ServiceTx[], service: ServiceTx[]) {
    const page = (rows: ServiceTx[], url: URL) => {
      const from = url.searchParams.get('nonce__gte')
      const at = url.searchParams.get('nonce')
      const list = rows.filter((r) => (from === null || Number(r.nonce) >= Number(from)) && (at === null || Number(r.nonce) === Number(at)))
      return new Response(JSON.stringify({ count: list.length, next: null, previous: null, results: list }), { status: 200 })
    }
    const one = (rows: ServiceTx[], url: URL) => {
      const h = url.pathname.split('/').filter(Boolean).pop()!.toLowerCase()
      const r = rows.find((x) => x.safeTxHash.toLowerCase() === h)
      return r ? new Response(JSON.stringify(r), { status: 200 }) : new Response(JSON.stringify({ detail: 'Not found.' }), { status: 404 })
    }
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = String(input)
      if (url.replace(/\/$/, '') === RPC) {
        const { id, method, params } = JSON.parse(String(init!.body))
        const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { status: 200 })
        if (method === 'eth_chainId') return ok(toHex(CHAIN))
        if (method === 'eth_blockNumber') return ok('0x10')
        if (method === 'eth_getCode') return ok(getAddress(params[0]) === SAFE ? '0x6000' : '0x')
        const d = decodeFunctionData({ abi: SAFE_READS, data: params[0].data })
        const result = { nonce: 4n, getThreshold: 2n, getOwners: [alice.address, bob.address], VERSION: '1.4.1' }[d.functionName]
        return ok(encodeFunctionResult({ abi: SAFE_READS, functionName: d.functionName, result } as never))
      }
      if (url === `${RELAYER}/`) return new Response(JSON.stringify({ chains: [{ chainId: CHAIN, name: 'Sepolia', currencies: {}, queue: `/queue/${CHAIN}/api` }], feeAccount: alice.address, feeUsd: '0', usdDecimals: 6 }), { status: 200 })
      const u = new URL(url)
      if (url.startsWith(`${QUEUE}/v2/safes/`)) return page(relayer, u)
      if (url.startsWith(`${QUEUE}/v2/multisig-transactions/`)) return one(relayer, u)
      if (url.startsWith(`${SERVICE}/v2/safes/`)) return page(service, u)
      if (url.startsWith(`${SERVICE}/v2/multisig-transactions/`)) return one(service, u)
      throw new Error(`unexpected fetch ${url}`)
    })
    const { db } = await freshDb()
    await putSetting(db, `rpc:${CHAIN}`, RPC)
    await putSetting(db, 'relayer', RELAYER)
    return { db, core }
  }

  it('an honest transaction that one queue lies about: listed with its fields, its confirmations counted, by hash too', async () => {
    const h = await hash(HONEST)
    const a = await signed(alice, h)
    const env = await stub([await row(LIE_VALUE, [a], h)], [await row(HONEST, [], h)])
    const [it_] = (await queue(env, { owner: bob.address }, CHAIN, SAFE, 4)).items
    expect(it_).toMatchObject({ hash: h, hashOk: true, confirmations: 1, mine: false, held: ['relayer', 'service'] })
    expect(it_.tx.value).toBe(HONEST.value)
    const c = await collect(env, CHAIN, SAFE, h)
    expect(c.hashOk).toBe(true)
    expect(c.sigs.map((s) => s.owner)).toEqual([alice.address])
  })

  it('the next free nonce: neither a mis-hashed transaction nor a made-up one far ahead pushes it; an unsigned one at the next nonce takes it', async () => {
    const h4 = await hash(HONEST)
    const at = (n: bigint) => safeTx({ to: TO, value: 7n, nonce: n })
    // nonce 7: alice's signature, over the hash the fields are listed under, not theirs
    const wrong = toHex(new Uint8Array(32).fill(7))
    const misHashed = await row(at(7n), [await signed(alice, wrong)], wrong)
    // nonce 9: the fields hash right; a stranger's signature under bob's name
    const h9 = await hash(at(9n))
    const madeUp = await row(at(9n), [await signed(stranger, h9, bob.address)])
    const relayer = [await row(HONEST, [await signed(alice, h4)]), misHashed, madeUp]
    let env = await stub(relayer, [])
    expect(await nextNonce(env, CHAIN, SAFE, 4)).toBe(5)
    // at nonce 5, nobody's signature: it holds nonce 5
    env = await stub(relayer, [await row(at(5n))])
    expect(await nextNonce(env, CHAIN, SAFE, 4)).toBe(6)
    // with the checks left out, as before, the made-up one would have pushed it to 10
    expect(Math.max(4, ...relayer.map((t) => Number(t.nonce) + 1))).toBe(10)
  })

  it('a queued cancel: one whose fields don’t hash to its hash, or that no owner’s confirmation backs, isn’t confirmed', async () => {
    const plain = cancelTx(SAFE, 4n)
    const hp = await hash(plain)
    const withRefund = safeTx({ to: SAFE, nonce: 4n, gasPrice: 1n, baseGas: 50_000n, refundReceiver: alice.address })
    const hr = await hash(withRefund)
    // the plain cancel, listed with another recipient's fields, signed by alice over its real hash
    const lying = await row({ ...plain, to: TO }, [await signed(alice, hp)], hp)
    let env = await stub([lying], [])
    expect(await queuedCancel(env, CHAIN, SAFE, 4)).toBeNull()
    // the plain cancel with no signature, and with a forged one: no
    env = await stub([await row(plain)], [await row(plain, [await signed(stranger, hp, alice.address)])])
    expect(await queuedCancel(env, CHAIN, SAFE, 4)).toBeNull()
    // the cancel with a refund, signed by bob: that one; and the plain one first once alice signed it
    env = await stub([await row(plain), await row(withRefund, [await signed(bob, hr)])], [])
    expect(await queuedCancel(env, CHAIN, SAFE, 4)).toBe(hr)
    env = await stub([await row(withRefund, [await signed(bob, hr)])], [await row(plain, [await signed(alice, hp)])])
    expect(await queuedCancel(env, CHAIN, SAFE, 4)).toBe(hp)
    // the lying listing of the plain cancel, with the other queue's honest one: the honest fields
    env = await stub([lying], [await row(plain)])
    expect(await queuedCancel(env, CHAIN, SAFE, 4)).toBe(hp)
  })

  it('a queued cancel whose refund this browser wouldn’t sign is left, and the member’s own is proposed instead', async () => {
    const FEE = getAddress('0x00000000000000000000000000000000000000fe')
    const terms = { chains: [{ chainId: CHAIN, name: 'Sepolia', currencies: { ETH: null } }], feeAccount: FEE, feeUsd: '0', usdDecimals: 6 } as unknown as RelayerTerms
    let asked = 0
    const signable = cancelSignable({ chain: CHAINS[0] } as unknown as Ctx, SAFE, async () => {
      asked++
      return terms
    })
    const toAlice = safeTx({ to: SAFE, nonce: 4n, gasPrice: 1n, baseGas: 50_000n, refundReceiver: alice.address })
    const toFee = safeTx({ to: SAFE, nonce: 4n, gasPrice: 1n, baseGas: 50_000n, refundReceiver: FEE })
    const [ha, hf, hp] = [await hash(toAlice), await hash(toFee), await hash(cancelTx(SAFE, 4n))]
    // an owner's cancel whose refund goes to someone other than the relayer's fee account: left
    let env = await stub([await row(toAlice, [await signed(bob, ha)])], [])
    expect(await queuedCancel(env, CHAIN, SAFE, 4)).toBe(ha)
    expect(await queuedCancel(env, CHAIN, SAFE, 4, signable)).toBeNull()
    // next to one whose refund goes to the fee account: that one
    env = await stub([await row(toAlice, [await signed(bob, ha)]), await row(toFee, [await signed(alice, hf)])], [])
    expect(await queuedCancel(env, CHAIN, SAFE, 4, signable)).toBe(hf)
    // the plain cancel pays no refund: it passes, and the terms are read once for all of them
    env = await stub([await row(toAlice, [await signed(bob, ha)])], [await row(cancelTx(SAFE, 4n), [await signed(alice, hp)])])
    expect(await queuedCancel(env, CHAIN, SAFE, 4, signable)).toBe(hp)
    expect(asked).toBe(1)
    // a relayer that doesn't answer: a cancel paying a refund can't be checked, so it is left too
    const away = cancelSignable({ chain: CHAINS[0] } as unknown as Ctx, SAFE, async () => {
      throw new Error('down')
    })
    expect(await away(toFee)).toBe(false)
    expect(await away(cancelTx(SAFE, 4n))).toBe(true)
  })
})
