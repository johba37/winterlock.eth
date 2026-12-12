// What the readable block adds to a Safe transaction (lib/readable.ts): the calls the app's decoder
// leaves raw, at the top, in a batch and in another Safe's executed transaction, each read with the
// registry or named by its selector; a delegatecall never read with a descriptor; and ENS names over
// the chain's RPC only, on a chain with ENS (lib/ens.ts), never following an offchain lookup.

import { type Address, type Hex, decodeFunctionData, encodeAbiParameters, encodeFunctionData, erc20Abi, getAddress, parseAbi, parseEther, zeroAddress } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { chainById } from '../src/lib/chains'
import { ENS_RESOLVER, ensName, forgetNames } from '../src/lib/ens'
import { registry } from '../src/lib/erc7730'
import { addressesOfTx, callKey, callNames, namedInline, notOfCalls, parts, undescribed } from '../src/lib/readable'
import { bundledSelectors } from '../src/lib/selectors'
import { NOT_DECODED, batchTx, decode, execCalldata, safeTx } from '../src/lib/safe'
import { randAddress } from './helpers'

const SEPOLIA = 11155111
const SAFE = getAddress('0x5afe00000000000000000000000000000000cafe')
const OTHER_SAFE = getAddress('0x5afe00000000000000000000000000000000beef')
const WETH = getAddress('0xfff9976782d46cc05630d1f6ebab18b2324d6b14')
const BOB = getAddress('0x000000000000000000000000000000000000b0b0')
const deposit = encodeFunctionData({ abi: parseAbi(['function deposit() payable']), functionName: 'deposit' })
const transfer = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [BOB, 5n] })

describe('the parts of a transaction', () => {
  it('a batch: the calls the decoder reads aren’t parts; the others are read or named', async () => {
    const [reg, list] = await Promise.all([registry(), bundledSelectors()])
    const somewhere = randAddress()
    const t = batchTx(
      [
        { to: WETH, value: parseEther('0.1'), data: deposit },
        { to: WETH, value: 0n, data: transfer },
        { to: somewhere, value: 0n, data: '0xdeadbeef' },
        { to: somewhere, value: 0n, data: encodeFunctionData({ abi: parseAbi(['function deposit() payable']), functionName: 'deposit' }) },
      ],
      3n,
    )
    const ps = parts(reg, list, SEPOLIA, SAFE, t)
    expect(ps.map((p) => p.where)).toEqual(['Call 1 of the batch', 'Call 3 of the batch', 'Call 4 of the batch'])
    expect(ps[0].result).toMatchObject({ reading: { intent: 'Wrap', who: 'WETH' } })
    expect(ps[0].guesses).toEqual([])
    expect(ps[1]).toMatchObject({ result: { why: 'none' }, guesses: [] })
    // a contract the registry doesn't bind, with a selector the bundled list names: a guess
    expect(ps[2]).toMatchObject({ result: { why: 'none' }, guesses: [{ signature: 'deposit()' }] })
    // the same on another chain: nothing bundled for it
    expect(parts(reg, list, 1, SAFE, t)[0].result).toEqual({ why: 'none' })
  })

  it('a delegatecall is never read with a descriptor; another Safe’s executed transaction is', async () => {
    const [reg, list] = await Promise.all([registry(), bundledSelectors()])
    const dc = parts(reg, list, SEPOLIA, SAFE, safeTx({ to: WETH, value: 0n, data: deposit, operation: 1, nonce: 0n }))
    expect(dc).toHaveLength(1)
    expect(dc[0]).toMatchObject({ operation: 1, result: { why: 'no-fit' } })
    const inner = safeTx({ to: WETH, value: 1n, data: deposit, nonce: 0n })
    const exec = safeTx({ to: OTHER_SAFE, data: execCalldata(inner, '0x'), nonce: 4n })
    const ps = parts(reg, list, SEPOLIA, SAFE, exec)
    expect(ps.map((p) => p.where)).toEqual(['The executed transaction'])
    // the executed call is made by the other Safe
    expect(ps[0].result).toMatchObject({ reading: { intent: 'Wrap' } })
    // a transfer the decoder reads has no parts, but its addresses are named
    expect(parts(reg, list, SEPOLIA, SAFE, safeTx({ to: WETH, data: transfer, nonce: 0n }))).toEqual([])
    expect(addressesOfTx(safeTx({ to: WETH, data: transfer, nonce: 0n }), SAFE).sort()).toEqual([BOB, WETH].sort())
    expect(addressesOfTx(exec, SAFE).sort()).toEqual([OTHER_SAFE, WETH].sort())
  })

  it('a call to the Safe itself names the module, guard or fallback handler it sets', () => {
    const SETTINGS = parseAbi(['function disableModule(address prevModule, address module)', 'function setGuard(address guard)', 'function setFallbackHandler(address handler)'])
    const self = (data: Hex) => addressesOfTx(safeTx({ to: SAFE, data, nonce: 0n }), SAFE)
    expect(self(encodeFunctionData({ abi: SETTINGS, functionName: 'disableModule', args: ['0x0000000000000000000000000000000000000001', BOB] }))).toEqual([BOB])
    expect(self(encodeFunctionData({ abi: SETTINGS, functionName: 'setGuard', args: [WETH] }))).toEqual([WETH])
    expect(self(encodeFunctionData({ abi: SETTINGS, functionName: 'setGuard', args: ['0x0000000000000000000000000000000000000000'] }))).toEqual([])
    expect(self(encodeFunctionData({ abi: SETTINGS, functionName: 'setFallbackHandler', args: [BOB] }))).toEqual([BOB])
  })

  it('the names shown beside their address already: a transfer’s recipient, a described contract', async () => {
    const [reg, list] = await Promise.all([registry(), bundledSelectors()])
    const carol = randAddress()
    const t = batchTx(
      [
        { to: WETH, value: parseEther('0.1'), data: deposit },
        { to: WETH, value: 0n, data: transfer },
        { to: carol, value: 1n, data: '0x' },
      ],
      3n,
    )
    const readings = parts(reg, list, SEPOLIA, SAFE, t).flatMap((p) => ('reading' in p.result ? [p.result.reading] : []))
    const inline = namedInline(t, SAFE, readings)
    // the recipients' ENS names show over them; the token they move doesn't get one there
    expect([...inline.ens].sort()).toEqual([BOB.toLowerCase(), carol.toLowerCase()].sort())
    // WETH's name heads the description of the deposit
    expect([...inline.registry]).toEqual([WETH.toLowerCase()])
    // in another Safe's executed transaction too; nothing without a transaction or a reading
    const exec = safeTx({ to: OTHER_SAFE, data: execCalldata(safeTx({ to: WETH, data: transfer, nonce: 0n }), '0x'), nonce: 4n })
    expect([...namedInline(exec, SAFE, []).ens]).toEqual([BOB.toLowerCase()])
    expect(namedInline(undefined, SAFE, [])).toEqual({ ens: new Set(), registry: new Set() })
  })
})

// --- ENS ---

const REVERSE = parseAbi(['function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)'])

function client(answer: (to: Address, data: Hex) => Hex | Error) {
  const request = vi.fn(async ({ method, params }: { method: string; params: any[] }) => {
    if (method !== 'eth_call') throw new Error(`unexpected ${method}`)
    const r = answer(params[0].to, params[0].data)
    if (r instanceof Error) throw r
    return r
  })
  return { request }
}

const named = (name: string) => encodeAbiParameters([{ type: 'string' }, { type: 'address' }, { type: 'address' }], [name, zeroAddress, zeroAddress])

describe('a description or a guess wins over “can’t say” (#76, #78 point 2)', () => {
  it('a batch: the described call loses its “Not decoded”; a guessed one keeps it, and its guess is named', async () => {
    const [reg, list] = await Promise.all([registry(), bundledSelectors()])
    const somewhere = getAddress('0x00000000000000000000000000000000000c0ffe')
    const poke = '0x07512ff00000000000000000000000000000000000000000000000000000000000000003' as Hex
    const t = batchTx(
      [
        { to: WETH, value: parseEther('0.01'), data: deposit },
        { to: somewhere, value: 0n, data: deposit },
        { to: somewhere, value: 0n, data: poke },
        { to: WETH, value: 0n, data: transfer },
      ],
      0n,
    )
    const ps = parts(reg, list, SEPOLIA, SAFE, t)
    const names = callNames(ps)
    expect(names.get(callKey(WETH, parseEther('0.01'), deposit))).toEqual({ described: true, guesses: [] })
    expect(names.get(callKey(somewhere, 0n, deposit))).toEqual({ described: false, guesses: ['deposit()'] })
    expect(names.get(callKey(somewhere, 0n, poke))).toEqual({ described: false, guesses: [] })
    // a lookup the member switched on names the third (4byte.directory): a guess too
    const looked = callNames(ps, { [poke]: [{ signature: 'pokeTheBear(uint256)', args: [{ type: 'uint256', value: '3' }] }] })
    expect(looked.get(callKey(somewhere, 0n, poke))).toEqual({ described: false, guesses: ['pokeTheBear(uint256)'] })
    const d = decode(t, SAFE)
    expect(d.warnings).toContain(`Call 1: ${NOT_DECODED}`)
    const kept = undescribed(d, looked)
    expect(kept).not.toContain(`Call 1: ${NOT_DECODED}`)
    expect(kept).toContain(`Call 2: ${NOT_DECODED}`)
    expect(kept).toContain(`Call 3: ${NOT_DECODED}`)
    // nothing read yet: all of decode's warnings
    expect(undescribed(d, new Map())).toEqual(d.warnings)
    // the calls' own go under each call: none of them is left for the whole transaction (#87)
    expect(notOfCalls(d, kept)).toEqual([])
    const refund = decode({ ...t, gasPrice: 1n }, SAFE)
    expect(notOfCalls(refund, undescribed(refund, looked))).toEqual(['Refund fields are set: the Safe pays whoever executes it'])
    // not a batch: all of them
    const one = decode(safeTx({ to: somewhere, value: 0n, data: poke, nonce: 0n }), SAFE)
    expect(notOfCalls(one, one.warnings)).toEqual([NOT_DECODED])
  })

  it('a single described call: no “Not decoded” left', async () => {
    const [reg, list] = await Promise.all([registry(), bundledSelectors()])
    const t = safeTx({ to: WETH, value: parseEther('0.01'), data: deposit, nonce: 0n })
    const d = decode(t, SAFE)
    expect(d.warnings).toEqual([NOT_DECODED])
    expect(undescribed(d, callNames(parts(reg, list, SEPOLIA, SAFE, t)))).toEqual([])
  })
})

describe('ENS names', () => {
  it('only on a chain with ENS, through its RPC, one eth_call to the Universal Resolver', async () => {
    forgetNames()
    const c = client(() => named('alice.eth'))
    const arb = { chain: chainById(42161), rpcUrl: 'http://rpc', client: c as any }
    expect(ENS_RESOLVER[42161]).toBeUndefined()
    expect(await ensName(arb, BOB)).toBeNull()
    expect(c.request).not.toHaveBeenCalled()
    const sep = { chain: chainById(SEPOLIA), rpcUrl: 'http://rpc', client: c as any }
    expect(await ensName(sep, BOB)).toBe('alice.eth')
    expect(c.request).toHaveBeenCalledTimes(1)
    const [{ params }] = c.request.mock.calls[0]
    expect(params[0].to).toBe(ENS_RESOLVER[SEPOLIA])
    expect(decodeFunctionData({ abi: REVERSE, data: params[0].data }).args).toEqual([BOB.toLowerCase(), 60n])
    // asked once while the app runs
    expect(await ensName(sep, BOB)).toBe('alice.eth')
    expect(c.request).toHaveBeenCalledTimes(1)
  })

  it('no name, a revert (an offchain lookup included, not followed) and no answer', async () => {
    forgetNames()
    const sep = (c: ReturnType<typeof client>) => ({ chain: chainById(SEPOLIA), rpcUrl: 'http://rpc', client: c as any })
    expect(await ensName(sep(client(() => named(''))), BOB)).toBeNull()
    const lookup = client(() => new Error('execution reverted: OffchainLookup'))
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    expect(await ensName(sep(lookup), randAddress())).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
    // the RPC away: no name now, asked again next time
    const away = client(() => new Error('fetch failed'))
    const a = randAddress()
    expect(await ensName(sep(away), a)).toBeNull()
    expect(await ensName(sep(away), a)).toBeNull()
    expect(away.request).toHaveBeenCalledTimes(2)
    // a name not in its normalized form (ENSIP-15) shows no name: hidden characters, capitals, spaces
    for (const n of ['a‮b.eth', 'Uniswap.eth', 'uniswap router.eth']) expect(await ensName(sep(client(() => named(n))), randAddress())).toBeNull()
    expect(await ensName(sep(client(() => named('uniswap-router.eth'))), randAddress())).toBe('uniswap-router.eth')
  })
})
