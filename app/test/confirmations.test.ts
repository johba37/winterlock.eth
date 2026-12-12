// A queue's confirmations checked as the Safe checks them (src/lib/confirmations.ts): one test per
// kind of lie a queue can tell (a wrong hash, a forged confirmation, a removed owner, a duplicate),
// then each signature type on its own. The chain is a stand-in that answers eth_getCode and the
// eth_calls the checks make: a contract owner's isValidSignature in both of Safe's forms, and the
// Safe's approvedHashes. No network.

import { type Address, concat, createPublicClient, custom, decodeFunctionData, encodeFunctionResult, getAddress, keccak256, parseAbi, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Ctx, SafeState } from '../src/lib/chain'
import { CHAINS } from '../src/lib/chains'
import { type Listed, asksByHash, checkConfirmations, safeTxData } from '../src/lib/confirmations'
import { type Hex, putSetting } from '../src/lib/db'
import { collect, queue, safeTxHash } from '../src/lib/flows'
import { contractSignature, pack, safeTx, toService } from '../src/lib/safe'
import { directCore, freshDb } from './helpers'

const core = directCore()
const CHAIN = CHAINS[0].id
const SAFE = getAddress('0x00000000000000000000000000000000000005af')
/** a contract owner (a Winterlock owner, say) and one with no code */
const CONTRACT = getAddress('0x00000000000000000000000000000000000000c1')
const NO_CODE = getAddress('0x00000000000000000000000000000000000000c2')
const alice = privateKeyToAccount(generatePrivateKey())
const bob = privateKeyToAccount(generatePrivateKey())
/** an owner removed from the Safe before these were read */
const removed = privateKeyToAccount(generatePrivateKey())
const stranger = privateKeyToAccount(generatePrivateKey())

/** The contract owner's signature data for a SafeTx: the stand-in accepts this and nothing else. */
const goodData = (hash: Hex) => keccak256(concat(['0xc1', hash]))

const ABI = parseAbi([
  'function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)',
  'function isValidSignature(bytes data, bytes signature) view returns (bytes4)',
  'function approvedHashes(address owner, bytes32 hash) view returns (uint256)',
])

/** The chain: CONTRACT has code and checks its signature in either form; the Safe approved
 * `approved` hashes for alice. Records the calls it answered. */
function chain(approved: Hex[] = []) {
  const calls: { to: string; fn: string }[] = []
  const ctx: Ctx = {
    chain: CHAINS[0],
    rpcUrl: 'test',
    client: createPublicClient({
      transport: custom({
        async request({ method, params }) {
          const p = params as any[]
          if (method === 'eth_getCode') return getAddress(p[0]) === CONTRACT || getAddress(p[0]) === SAFE ? '0x6000' : '0x'
          if (method !== 'eth_call') throw new Error(`unexpected ${method}`)
          const to = getAddress(p[0].to)
          if (to !== CONTRACT && to !== SAFE) return '0x'
          const d = decodeFunctionData({ abi: ABI, data: p[0].data })
          calls.push({ to, fn: `${d.functionName}(${typeof d.args[0] === 'string' && d.args[0].length === 66 ? 'bytes32' : d.functionName === 'approvedHashes' ? 'address' : 'bytes'})` })
          if (d.functionName === 'approvedHashes') {
            const [owner, h] = d.args as [Address, Hex]
            return encodeFunctionResult({ abi: ABI, functionName: 'approvedHashes', result: getAddress(owner) === alice.address && approved.includes(h) ? 1n : 0n })
          }
          const [first, sig] = d.args as [Hex, Hex]
          // the hash form gets the SafeTx hash; the data form the 66 bytes whose keccak it is
          const hash = first.length === 66 ? first : keccak256(first)
          if (sig.toLowerCase() !== goodData(hash)) throw new Error('execution reverted')
          return first.length === 66 ? '0x1626ba7e00000000000000000000000000000000000000000000000000000000' : '0x20c13b0b00000000000000000000000000000000000000000000000000000000'
        },
      }),
    }) as unknown as Ctx['client'],
  }
  return { ctx, calls }
}

const STATE: SafeState = { nonce: 4, threshold: 2, owners: [CONTRACT, NO_CODE, alice.address, bob.address], version: '1.4.1' }
const TX = safeTx({ to: getAddress('0x00000000000000000000000000000000000000b0'), value: 10n ** 16n, nonce: 4n })
const HASH = await safeTxHash(core, CHAIN, SAFE, TX)

const contractConf = (owner: Address, data: Hex): Listed => ({ owner, signature: contractSignature(owner, Uint8Array.from(Buffer.from(data.slice(2), 'hex'))) })
const ecdsa = async (who: typeof alice, hash: Hex = HASH, label: Address = who.address): Promise<Listed> => ({ owner: label, signature: await who.sign({ hash }) })
/** eth_sign: the Ethereum message prefix over the hash, v raised by 4 (Safe's form) */
async function ethSign(who: typeof alice, hash: Hex = HASH): Promise<Listed> {
  const s = Buffer.from((await who.signMessage({ message: { raw: hash } })).slice(2), 'hex')
  s[64] += 4
  return { owner: who.address, signature: toHex(s) }
}
/** an approved hash: r = the owner, v = 1 */
const approvedConf = (owner: Address): Listed => ({ owner, signature: concat([`0x${owner.slice(2).padStart(64, '0')}`, toHex(new Uint8Array(32)), '0x01']) })

const check = (ctx: Ctx, listed: Listed[], hash: Hex = HASH, state = STATE, tx = TX) => checkConfirmations(ctx, SAFE, tx, hash, HASH, state, listed)

describe('a queue’s lies', () => {
  it('a wrong hash: fields that don’t hash to it count nothing, even with signatures over that hash', async () => {
    const { ctx, calls } = chain()
    const other = await safeTxHash(core, CHAIN, SAFE, { ...TX, value: 1n })
    const c = await check(ctx, [contractConf(CONTRACT, goodData(other)), await ecdsa(alice, other)], other)
    expect(c.hashOk).toBe(false)
    expect(c.sigs).toEqual([])
    expect(c.list.map((x) => [x.counts, x.why])).toEqual([
      [false, 'wrong-hash'],
      [false, 'wrong-hash'],
    ])
    // nothing was asked of the chain for them
    expect(calls).toEqual([])
  })

  it('a forged confirmation: an ECDSA signature that recovers to no signer, a contract signature its signer refuses', async () => {
    const { ctx } = chain()
    const c = await check(ctx, [await ecdsa(stranger, HASH, alice.address), contractConf(CONTRACT, keccak256('0x01')), await ecdsa(alice, keccak256('0x02'))])
    expect(c.list.map((x) => [x.counts, x.why])).toEqual([
      [false, 'invalid'],
      [false, 'invalid'],
      [false, 'invalid'],
    ])
    // the signer is what the signature recovers to, never the queue's label
    expect(c.list[0].signer).toBe(stranger.address)
    expect(c.sigs).toEqual([])
  })

  it('a removed signer: a valid signature by a key the Safe no longer lists doesn’t count', async () => {
    const { ctx } = chain()
    const c = await check(ctx, [await ecdsa(removed), contractConf(getAddress('0x00000000000000000000000000000000000000c3'), goodData(HASH)), await ecdsa(alice)])
    expect(c.list.map((x) => [x.counts, x.why])).toEqual([
      [false, 'not-owner'],
      [false, 'not-owner'],
      [true, undefined],
    ])
    expect(c.sigs.map((s) => s.owner)).toEqual([alice.address])
  })

  it('a duplicate: the same confirmation twice, or two of one signer, count once', async () => {
    const { ctx } = chain()
    const a = await ecdsa(alice)
    const c = await check(ctx, [a, { ...a, held: ['service'] }, await ethSign(alice), contractConf(CONTRACT, goodData(HASH)), contractConf(CONTRACT, goodData(HASH))])
    expect(c.list.map((x) => [x.counts, x.why])).toEqual([
      [true, undefined],
      [false, 'duplicate'],
      [false, 'duplicate'],
      [true, undefined],
      [false, 'duplicate'],
    ])
    expect(c.sigs).toHaveLength(2)
    expect(c.threshold).toBe(2)
  })
})

describe('each signature by its type', () => {
  it('a contract signature: the signer must have code, and answers as the Safe’s version asks it', async () => {
    const { ctx, calls } = chain()
    const c = await check(ctx, [contractConf(NO_CODE, goodData(HASH)), contractConf(CONTRACT, goodData(HASH))])
    expect(c.list.map((x) => [x.counts, x.why, x.kind])).toEqual([
      [false, 'no-code', 'contract'],
      [true, undefined, 'contract'],
    ])
    // Safe v1.4.1 asks isValidSignature(bytes, bytes) with the 66 bytes
    expect(calls).toEqual([{ to: CONTRACT, fn: 'isValidSignature(bytes)' }])
    const v15 = chain()
    expect((await check(v15.ctx, [contractConf(CONTRACT, goodData(HASH))], HASH, { ...STATE, version: '1.5.0' })).sigs).toHaveLength(1)
    expect(v15.calls).toEqual([{ to: CONTRACT, fn: 'isValidSignature(bytes32)' }])
  })

  it('an approved hash counts only when the Safe holds the approval on chain', async () => {
    expect((await check(chain().ctx, [approvedConf(alice.address)])).list[0]).toMatchObject({ counts: false, why: 'not-approved', kind: 'approved-hash' })
    expect((await check(chain([HASH]).ctx, [approvedConf(alice.address)])).list[0]).toMatchObject({ counts: true, kind: 'approved-hash', signer: alice.address })
    expect((await check(chain([HASH]).ctx, [approvedConf(stranger.address)])).list[0]).toMatchObject({ counts: false, why: 'not-owner' })
  })

  it('ECDSA and eth_sign recover here; other forms aren’t read', async () => {
    const { ctx } = chain()
    const c = await check(ctx, [await ecdsa(alice), await ethSign(bob), { owner: bob.address, signature: '0x1234' }, { owner: bob.address, signature: null }, { owner: bob.address, signature: toHex(new Uint8Array(65)) }])
    expect(c.list.map((x) => [x.counts, x.why, x.kind])).toEqual([
      [true, undefined, 'ecdsa'],
      [true, undefined, 'eth-sign'],
      [false, 'unreadable', undefined],
      [false, 'unreadable', undefined],
      [false, 'unreadable', undefined],
    ])
  })

  it('the signatures that count make a blob in the signers’ order, ECDSA as is, contract data at its offset', async () => {
    const { ctx } = chain()
    const c = await check(ctx, [await ecdsa(bob), contractConf(CONTRACT, goodData(HASH)), await ecdsa(alice)])
    const owners = c.sigs.map((s) => s.owner)
    expect(owners).toEqual([...owners].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)))
    expect(c.sigs.find((s) => s.owner === CONTRACT)).toMatchObject({ contract: true })
    expect(pack(c.sigs).length).toBe(2 + 2 * (65 * 3 + 32 + 32))
  })

  it('the 66 bytes hash to the core’s SafeTx hash; v1.5.0 on asks by hash', () => {
    expect(keccak256(safeTxData(CHAIN, SAFE, TX))).toBe(HASH)
    expect(asksByHash('1.4.1')).toBe(false)
    expect(asksByHash('1.3.0')).toBe(false)
    expect(asksByHash('?')).toBe(false)
    expect(asksByHash('1.5.0')).toBe(true)
  })
})

describe('the Safe’s queue screen and a transaction’s signatures, from two queues that lie', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('counts only what the checks find, out of the threshold read on chain', async () => {
    const SAFE_ABI_READS = parseAbi(['function nonce() view returns (uint256)', 'function getThreshold() view returns (uint256)', 'function getOwners() view returns (address[])', 'function VERSION() view returns (string)'])
    const RPC = 'http://rpc.test'
    const RELAYER = 'https://relayer.test'
    const QUEUE = `${RELAYER}/queue/${CHAIN}/api`
    const SERVICE = CHAINS[0].service
    // a 2-of-2 Safe of alice and bob
    const owners = [alice.address, bob.address]
    const other = safeTx({ to: getAddress('0x00000000000000000000000000000000000000b1'), value: 5n, nonce: 5n })
    const row = (t: typeof TX, hash: Hex, confirmations: Listed[]) => ({
      safe: SAFE,
      ...toService(t),
      safeTxHash: hash,
      isExecuted: false,
      confirmations: confirmations.map((c) => ({ owner: c.owner, signature: c.signature, signatureType: 'EOA' })),
    })
    const a = await ecdsa(alice)
    // the relayer's queue: alice's, a forgery under bob's name, alice's again
    const relayerRows = [row(TX, HASH, [a, await ecdsa(stranger, HASH, bob.address), a])]
    // Safe's service: the same with a removed owner's signature, and fields under another hash
    const serviceRows = [row(TX, HASH, [await ecdsa(removed)]), row(other, HASH.replace(/.$/, (c) => (c === '0' ? '1' : '0')) as Hex, [await ecdsa(alice, await safeTxHash(core, CHAIN, SAFE, other))])]
    const page = (rows: unknown[]) => new Response(JSON.stringify({ count: rows.length, next: null, previous: null, results: rows }), { status: 200 })
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = String(input)
      if (url.replace(/\/$/, "") === RPC) {
        const { id, method, params } = JSON.parse(String(init!.body))
        const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { status: 200 })
        if (method === 'eth_chainId') return ok(toHex(CHAIN))
        if (method === 'eth_blockNumber') return ok('0x10')
        if (method === 'eth_getCode') return ok(getAddress(params[0]) === SAFE ? '0x6000' : '0x')
        const d = decodeFunctionData({ abi: SAFE_ABI_READS, data: params[0].data })
        const result = { nonce: 4n, getThreshold: 2n, getOwners: owners, VERSION: '1.4.1' }[d.functionName]
        return ok(encodeFunctionResult({ abi: SAFE_ABI_READS, functionName: d.functionName, result } as never))
      }
      if (url === `${RELAYER}/`) return new Response(JSON.stringify({ chains: [{ chainId: CHAIN, name: 'Sepolia', currencies: {}, queue: `/queue/${CHAIN}/api` }], feeAccount: alice.address, feeUsd: '0', usdDecimals: 6 }), { status: 200 })
      if (url.startsWith(`${QUEUE}/v2/safes/`)) return page(relayerRows)
      if (url.startsWith(`${QUEUE}/v2/multisig-transactions/`)) return new Response(JSON.stringify(relayerRows[0]), { status: 200 })
      if (url.startsWith(`${SERVICE}/v2/safes/`)) return page(serviceRows)
      if (url.startsWith(`${SERVICE}/v2/multisig-transactions/`)) return new Response(JSON.stringify(serviceRows[0]), { status: 200 })
      throw new Error(`unexpected fetch ${url}`)
    })
    const { db } = await freshDb()
    await putSetting(db, `rpc:${CHAIN}`, RPC)
    await putSetting(db, 'relayer', RELAYER)
    const env = { db, core }

    const q = await queue(env, { owner: bob.address }, CHAIN, SAFE, 4)
    expect(q.away).toEqual([])
    const [first, second] = q.items
    expect(first).toMatchObject({ hash: HASH, hashOk: true, confirmations: 1, mine: false, held: ['relayer', 'service'] })
    // the forgery, the duplicate and the removed owner's
    expect(first.notCounted).toBe(3)
    expect(second).toMatchObject({ hashOk: false, confirmations: 0, notCounted: 1 })

    const c = await collect(env, CHAIN, SAFE, HASH)
    expect(c.hashOk).toBe(true)
    expect(c.threshold).toBe(2)
    expect(c.sigs.map((s) => s.owner)).toEqual([alice.address])
    expect(c.checked.map((x) => [x.signer, x.counts, x.why])).toEqual([
      [alice.address, true, undefined],
      [stranger.address, false, 'invalid'],
      [alice.address, false, 'duplicate'],
      [removed.address, false, 'not-owner'],
    ])
    // a forged ECDSA signature isn't a valid signature of anyone the Safe lists
    expect(c.refused).toEqual([stranger.address, removed.address])
  })
})
