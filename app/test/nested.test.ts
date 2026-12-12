// Safe's nested transaction envelope (src/lib/nested.ts): the fields Safe's app sends after an
// approveHash, checked against the approved hash with the core and taken off the call; and the
// same fields after an execTransaction on another Safe, checked against the call and taken off it. The sample is the call Safe{Wallet} v1.105.0
// sent on Sepolia on 2026-11-16 for a transfer of 0.0001 ETH from a test Safe. No network.

import { type Address, concat, encodeAbiParameters, encodeFunctionData, getAddress, parseAbiParameters, size } from 'viem'
import { describe, expect, it } from 'vitest'
import { CODE, RpcFail, approvedOf, withoutExecFields } from '../src/lib/dapp'
import { type Hex } from '../src/lib/db'
import { safeTxHash } from '../src/lib/flows'
import { APPROVE_HASH, NESTED_MAGIC, approveCall, approvedHashSignature, envelopes, splitApprove } from '../src/lib/nested'
import { ERC20_ABI, type SafeTx, decode, execCalldata, safeTx, splitExec } from '../src/lib/safe'
import { directCore } from './helpers'

const CHAIN = 11155111
// the Safe that approves, and the Safe whose transaction it approves (the sample's)
const SAFE = getAddress('0x6c315c5c9aDbFE50217B976a70BA54Cd11EC04EA')
const TEAM = getAddress('0x590F45fc1F05f832De93425d789a95fdd8EfFE3E')
const HASH = '0xedea4d55863dd6cf81e98f36d12cc5d1594a0ddfdd732fd2c6f99aaa6c6cb004' as Hex
const TRANSFER = safeTx({ to: getAddress('0x1fD721fE2c564FfCf6ef60Ac7514FCA1FEa056A2'), value: 10n ** 14n, nonce: 0n })
const SAMPLE = ('0x' +
  'd4d9bdcdedea4d55863dd6cf81e98f36d12cc5d1594a0ddfdd732fd2c6f99aaa6c6cb004fb4e87b00000000000000000' +
  '000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000' +
  '000000000000000100000000000000000000000000000000000000000000000000000000000000200000000000000000' +
  '000000000000000000000000000000000000000000aa36a7000000000000000000000000590f45fc1f05f832de93425d' +
  '789a95fdd8effe3e00000000000000000000000000000000000000000000000000000000000000000000000000000000' +
  '000000001fd721fe2c564ffcf6ef60ac7514fca1fea056a2000000000000000000000000000000000000000000000000' +
  '00005af3107a400000000000000000000000000000000000000000000000000000000000000001800000000000000000' +
  '000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' +
  '000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' +
  '000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' +
  '000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' +
  '000000000000000000000000000000000000000000000000') as Hex

const core = directCore()
const hashOf = (chain: number) => (safe: Address, tx: SafeTx) => safeTxHash(core, chain, safe, tx)
const call = (data: Hex, to: Address = TEAM, value = 0n) => ({ to, value, data })

const ENVELOPES = parseAbiParameters(
  '(uint256 chainId, address safe, uint256 nonce, address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver)[]',
)
const envelope = (tx: SafeTx, safe: Address = TEAM, chainId = BigInt(CHAIN)) => ({ chainId, safe, ...tx })
/** approveHash(hash) followed by Safe's payload for these envelopes. */
const withEnvelopes = (hash: Hex, list: ReturnType<typeof envelope>[]): Hex => concat([APPROVE_HASH, hash, NESTED_MAGIC, encodeAbiParameters(ENVELOPES, [list])])

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(RpcFail)
    expect((e as RpcFail).code).toBe(CODE.params)
    return (e as RpcFail).message
  }
  throw new Error('not refused')
}

describe('the envelope after approveHash', () => {
  it('splits Safe’s call into the hash and the fields that follow', () => {
    expect(size(SAMPLE)).toBe(552)
    const s = splitApprove(SAMPLE)!
    expect(s.hash).toBe(HASH)
    expect(size(s.rest)).toBe(516)
    expect(envelopes(s.rest)).toEqual([{ chainId: BigInt(CHAIN), safe: TEAM, tx: TRANSFER }])
    expect(splitApprove(approveCall(HASH))).toEqual({ hash: HASH, rest: '0x' })
    expect(splitApprove('0xa9059cbb')).toBeNull()
    expect(splitApprove(`${APPROVE_HASH}00`)).toBeNull()
  })

  it('encodes the way Safe’s app does', () => {
    expect(withEnvelopes(HASH, [envelope(TRANSFER)])).toBe(SAMPLE)
  })

  it('reads nothing from other bytes after the hash', () => {
    expect(envelopes('0x')).toBeNull()
    expect(envelopes('0x00')).toBeNull()
    expect(envelopes(NESTED_MAGIC)).toBeNull()
    expect(envelopes(`${NESTED_MAGIC}00ff`)).toBeNull()
    // an empty list, and an operation that is neither a call nor a delegate call
    expect(envelopes(concat([NESTED_MAGIC, encodeAbiParameters(ENVELOPES, [[]])]))).toBeNull()
    expect(envelopes(concat([NESTED_MAGIC, encodeAbiParameters(ENVELOPES, [[{ ...envelope(TRANSFER), operation: 2 }]])]))).toBeNull()
  })

  it('the approved-hash signature is r = the owner, s = 0, v = 1', () => {
    expect(approvedHashSignature(SAFE)).toBe(`0x${'00'.repeat(12)}${SAFE.slice(2).toLowerCase()}${'00'.repeat(32)}01`)
  })
})

describe('a request’s approveHash with the fields', () => {
  it('the sample’s fields hash to the approved hash: the approval and what it approves', async () => {
    expect(await approvedOf([call(SAMPLE)], CHAIN, SAFE, hashOf(CHAIN))).toEqual({ safe: TEAM, hash: HASH, tx: TRANSFER, plain: approveCall(HASH) })
  })

  it('refuses fields for another chain, for another Safe, or that don’t hash to the approved hash', async () => {
    // exact words: the refusal of an approved hash for another chain
    expect(await refusal(approvedOf([call(SAMPLE)], 1, SAFE, hashOf(1)))).toMatch(/is for chain 11155111, not 1: refused/)
    // exact words: the refusal of an approved hash for another Safe
    expect(await refusal(approvedOf([call(SAMPLE, SAFE)], CHAIN, TEAM, hashOf(CHAIN)))).toMatch(/is for the Safe 0x590F.*, not the one called/)
    const more = withEnvelopes(HASH, [envelope({ ...TRANSFER, value: 10n ** 18n })])
    // exact words: the refusal of a batch that doesn't hash to the approved hash
    expect(await refusal(approvedOf([call(more)], CHAIN, SAFE, hashOf(CHAIN)))).toMatch(/doesn’t hash to the approved hash: refused/)
    const delegate = withEnvelopes(HASH, [envelope({ ...TRANSFER, operation: 1 })])
    expect(await refusal(approvedOf([call(delegate)], CHAIN, SAFE, hashOf(CHAIN)))).toMatch(/doesn’t hash/)
  })

  it('leaves everything else as the dapp sent it', async () => {
    const none = (calls: ReturnType<typeof call>[]) => approvedOf(calls, CHAIN, SAFE, hashOf(CHAIN))
    // no fields, bytes that aren't Safe's payload, a value, a batch, the Safe itself
    expect(await none([call(approveCall(HASH))])).toBeUndefined()
    expect(await none([call(`${approveCall(HASH)}00`)])).toBeUndefined()
    expect(await none([call(concat([approveCall(HASH), NESTED_MAGIC, '0x1234']))])).toBeUndefined()
    expect(await none([call(SAMPLE, TEAM, 1n)])).toBeUndefined()
    expect(await none([call(SAMPLE), call(SAMPLE)])).toBeUndefined()
    expect(await approvedOf([call(SAMPLE)], CHAIN, TEAM, hashOf(CHAIN))).toBeUndefined()
  })

  it('takes the first envelope: the transaction whose hash is approved', async () => {
    const inner = safeTx({ to: SAFE, value: 5n, nonce: 9n })
    const two = withEnvelopes(HASH, [envelope(TRANSFER), envelope(inner, SAFE)])
    expect((await approvedOf([call(two)], CHAIN, SAFE, hashOf(CHAIN)))?.tx).toEqual(TRANSFER)
  })
})

describe('execTransaction on another Safe', () => {
  const SIGS = approvedHashSignature(SAFE)
  const PLAIN = execCalldata(TRANSFER, SIGS)
  const withFields = (tx: SafeTx, safe: Address = TEAM, chainId = BigInt(CHAIN)) => concat([PLAIN, NESTED_MAGIC, encodeAbiParameters(ENVELOPES, [[envelope(tx, safe, chainId)]])])
  const fails = (f: () => unknown): string => {
    try {
      f()
    } catch (e) {
      expect(e).toBeInstanceOf(RpcFail)
      expect((e as RpcFail).code).toBe(CODE.params)
      return (e as RpcFail).message
    }
    throw new Error('not refused')
  }

  it('reads the transaction and the signatures from the call, in Solidity’s own encoding', () => {
    expect(size(PLAIN)).toBe(4 + 10 * 32 + 32 + 32 + 96)
    expect(splitExec(PLAIN)).toEqual({ tx: { ...TRANSFER, nonce: 0n }, signatures: SIGS, plain: PLAIN, rest: '0x' })
    expect(splitExec(`${PLAIN}abcd`)?.rest).toBe('0xabcd')
    expect(splitExec(approveCall(HASH))).toBeNull()
    expect(splitExec('0x6a761202')).toBeNull()
    // another offset for the data: what a contract would still take, not what the encoder gives
    const moved = `0x${PLAIN.slice(2, 10 + 2 * 64)}${'0'.repeat(61)}160${PLAIN.slice(10 + 3 * 64)}` as Hex
    expect(size(moved)).toBe(size(PLAIN))
    expect(splitExec(moved)).toBeNull()
    // an address with bytes above it
    expect(splitExec(`0x6a761202ff${PLAIN.slice(12)}` as Hex)).toBeNull()
  })

  it('takes Safe’s fields off the call when they say what it executes', () => {
    expect(withoutExecFields([call(withFields(TRANSFER))], CHAIN, SAFE)).toEqual([call(PLAIN)])
    // the envelope's nonce isn't in the call: any is taken
    expect(withoutExecFields([call(withFields({ ...TRANSFER, nonce: 7n }))], CHAIN, SAFE)).toEqual([call(PLAIN)])
  })

  it('refuses fields for another chain or Safe, or of another transaction', () => {
    // exact words: the refusal of exec fields for another chain
    expect(fails(() => withoutExecFields([call(withFields(TRANSFER, TEAM, 1n))], CHAIN, SAFE))).toMatch(/is for chain 1, not 11155111: refused/)
    // exact words: the refusal of exec fields for another Safe
    expect(fails(() => withoutExecFields([call(withFields(TRANSFER, SAFE))], CHAIN, SAFE))).toMatch(/is for the Safe .*, not the one called/)
    for (const other of [{ value: 1n }, { to: SAFE }, { data: '0x00' as Hex }, { operation: 1 as const }, { gasPrice: 1n }, { refundReceiver: SAFE }]) {
      // exact words: the refusal of exec fields that aren't the executed ones
      expect(fails(() => withoutExecFields([call(withFields({ ...TRANSFER, ...other }))], CHAIN, SAFE))).toMatch(/isn’t the one the call executes: refused/)
    }
  })

  it('leaves everything else as the dapp sent it', () => {
    const same = (calls: ReturnType<typeof call>[], safe: Address = SAFE) => expect(withoutExecFields(calls, CHAIN, safe)).toBe(calls)
    same([call(PLAIN)])
    same([call(`${PLAIN}00` as Hex)])
    same([call(concat([PLAIN, NESTED_MAGIC, '0x1234']))])
    same([call(withFields(TRANSFER), TEAM, 1n)])
    same([call(withFields(TRANSFER)), call(withFields(TRANSFER))])
    same([call(withFields(TRANSFER))], TEAM)
    same([call(SAMPLE)])
  })

  it('shows what the other Safe’s transaction does, one level deep', () => {
    const d = decode(safeTx({ to: TEAM, data: PLAIN, nonce: 4n }), SAFE)
    expect(d.decoded).toEqual({ kind: 'exec', to: TEAM, inner: { decoded: { kind: 'eth', to: TRANSFER.to, value: 10n ** 14n }, warnings: [] }, signatures: 65 })
    expect(d.warnings).toEqual(['This executes a transaction of another Safe: check that one too'])
    // a token transfer inside, and its warnings passed on
    const token = safeTx({ to: SAFE, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [TEAM, 5n] }), gasPrice: 1n, nonce: 0n })
    const t = decode(safeTx({ to: TEAM, data: execCalldata(token, SIGS), nonce: 4n }), SAFE)
    expect(t.decoded).toMatchObject({ kind: 'exec', inner: { decoded: { kind: 'erc20', token: SAFE, to: TEAM, amount: 5n } } })
    // exact words: the warning before signing: refund fields pay whoever executes
    expect(t.warnings).toContain('The executed transaction: Refund fields are set: the Safe pays whoever executes it')
    // with the fields still after it, with a value, on the Safe itself: not read
    for (const tx of [safeTx({ to: TEAM, data: withFields(TRANSFER), nonce: 4n }), safeTx({ to: TEAM, data: PLAIN, value: 1n, nonce: 4n }), safeTx({ to: SAFE, data: PLAIN, nonce: 4n })]) {
      expect(decode(tx, SAFE).decoded.kind).toBe('raw')
    }
    // the executed transaction's own approveHash or execTransaction isn't read
    for (const inner of [approveCall(HASH), PLAIN]) {
      const deep = decode(safeTx({ to: TEAM, data: execCalldata(safeTx({ to: SAFE, data: inner, nonce: 0n }), SIGS), nonce: 4n }), TRANSFER.to)
      expect(deep.decoded).toMatchObject({ kind: 'exec', inner: { decoded: { kind: 'raw' } } })
    }
  })
})
