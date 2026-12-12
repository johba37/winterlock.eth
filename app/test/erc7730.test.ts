// ERC-7730 clear signing (lib/erc7730.ts): the bundled registry's subset, a call and a typed message
// read with it, and the refusals: another address or chain, a function the descriptor lacks,
// arguments that don't decode or aren't encoded the usual way, a value a descriptor says must match,
// a map without the key, a delegatecall, calls nested too deep.

import { readFileSync } from 'node:fs'
import { type AbiFunction, type AbiParameter, type Hex, encodeFunctionData, getAddress, hashTypedData, parseAbi, parseAbiItem, parseEther, toFunctionSelector } from 'viem'
import { describe, expect, it } from 'vitest'
import { enabledChains } from '../src/lib/chains'
import { type Descriptor, type Reading, type Registry, type TypedData, MAX_DEPTH, encodeType, readCall, readTyped, registry, registryName, registryOwner, tidy, typedNode } from '../src/lib/erc7730'
import { randAddress } from './helpers'

const SEPOLIA = 11155111
const SAFE = getAddress('0x5afe00000000000000000000000000000000cafe')
/** WETH on Sepolia, in the registry (registry/weth/calldata-weth.json) */
const WETH = getAddress('0xfff9976782d46cc05630d1f6ebab18b2324d6b14')
/** Permit2, the same address on every chain (registry/uniswap) */
const PERMIT2 = getAddress('0x000000000022d473030f116ddee9f6b43ac78ba3')

const read = (r: ReturnType<typeof readCall>): Reading => {
  if (!('reading' in r)) throw new Error(`not read: ${r.why} ${r.detail ?? ''}`)
  return r.reading
}
const line = (r: Reading, label: string) => r.lines.find((l) => l.label === label)?.shown

describe('the bundled registry', () => {
  it('names its source, commit and license, and covers every enabled chain (and the L2 test networks while they are off)', async () => {
    const reg = await registry()
    expect(reg.source).toBe('https://github.com/ethereum/clear-signing-erc7730-registry')
    expect(reg.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(reg.license).toBe('CC0-1.0')
    // a chain switched on in chains.ts needs scripts/erc7730-extract.mjs run again, unless it is one
    // of these: Sepolia, Arbitrum Sepolia and OP Sepolia (the script's default chains)
    expect(reg.chains).toEqual([SEPOLIA, 421614, 11155420])
    for (const c of enabledChains()) expect(reg.chains).toContain(c.id)
    for (const k of [...Object.keys(reg.calldata), ...Object.keys(reg.eip712)]) expect(reg.chains).toContain(Number(k.split(':')[0]))
    for (const i of [...Object.values(reg.calldata), ...Object.values(reg.eip712).flat()]) expect(reg.descriptors[i]).toBeDefined()
    const sel = JSON.parse(readFileSync(new URL('../src/data/selectors.json', import.meta.url), 'utf8'))
    expect(sel).toMatchObject({ source: reg.source, commit: reg.commit, license: 'CC0-1.0' })
  })

  it.each(['testnets', 'mainnets'])('checks every calldata format on %s and refuses unsupported fields', async (networks) => {
    const live = networks === 'mainnets'
    const reg: Registry = live ? JSON.parse(readFileSync(new URL('../src/data/erc7730-mainnets.json', import.meta.url), 'utf8')) : await registry()
    if (live) {
      const { source, commit, license } = await registry()
      expect(reg).toMatchObject({ source, commit, license, chains: [1, 10, 42161] })
      for (const id of reg.chains) expect(registryName(reg, id, PERMIT2)).toBe('Permit2')
      for (const k of [...Object.keys(reg.calldata), ...Object.keys(reg.eip712)]) expect(reg.chains).toContain(Number(k.split(':')[0]))
      for (const i of Object.values(reg.eip712).flat()) expect(reg.descriptors[i]).toBeDefined()
    }
    const fill = (p: AbiParameter): unknown => {
      const arr = /^(.*)\[(\d*)\]$/.exec(p.type)
      if (arr) return arr[2] ? Array.from({ length: Number(arr[2]) }, () => fill({ ...p, type: arr[1] } as AbiParameter)) : [fill({ ...p, type: arr[1] } as AbiParameter)]
      if (p.type === 'tuple') return (p as { components: readonly AbiParameter[] }).components.map(fill)
      if (p.type === 'address') return SAFE
      if (p.type === 'bool') return false
      if (p.type === 'string') return 'x'
      if (p.type === 'bytes') return '0x'
      const b = /^bytes(\d+)$/.exec(p.type)
      if (b) return `0x${'00'.repeat(Number(b[1]))}`
      return 1n
    }
    let read = 0
    let total = 0
    for (const [key, i] of Object.entries(reg.calldata)) {
      const chain = Number(key.split(':')[0])
      const to = getAddress(key.split(':')[1])
      for (const sig of Object.keys(reg.descriptors[i].display.formats)) {
        const fn = parseAbiItem(`function ${tidy(sig)}`) as AbiFunction
        const data = encodeFunctionData({ abi: [fn], functionName: fn.name, args: fn.inputs.map(fill) } as never)
        const r = readCall(reg, chain, { from: SAFE, to, value: 1n, data })
        total++
        if ('reading' in r) read++
        // made-up arguments may not fit (an empty slice, arrays of other lengths); a path never fails
        else {
          // Production descriptors also restrict values to lists or interpret packed amount/date fields.
          const why = live ? /out of range|differ in length|isn’t one the description allows|(?:a date|an amount) that isn’t a number/ : /out of range|differ in length/
          expect(r, `${key} ${sig}`).toMatchObject({ why: 'no-fit', detail: expect.stringMatching(why) })
        }
      }
    }
    expect(total).toBeGreaterThan(100)
    // most read even with made-up arguments; the rest refuse rather than show half a description
    expect(read / total).toBeGreaterThan(0.95)
  })

  it('names the contracts it describes', async () => {
    const reg = await registry()
    expect(registryName(reg, SEPOLIA, WETH)).toBe('WETH')
    // the contract's own name, never its owner's in its place (#80): the owner is a detail beside it
    expect(registryName(reg, SEPOLIA, PERMIT2)).toBe('Permit2')
    expect(registryOwner(reg, SEPOLIA, PERMIT2)).toMatch(/Uniswap/)
    expect(registryOwner(reg, SEPOLIA, WETH)).toBeUndefined()
    expect(registryName(reg, SEPOLIA, randAddress())).toBeUndefined()
    expect(registryName(reg, 1, WETH)).toBeUndefined()
  })
})

describe('a call', () => {
  const WETH_ABI = parseAbi(['function deposit() payable', 'function withdraw(uint256 wad)', 'function approve(address,uint256)'])

  it('read with the descriptor bound to its address on its chain', async () => {
    const reg = await registry()
    const wrap = read(readCall(reg, SEPOLIA, { from: SAFE, to: WETH, value: parseEther('0.25'), data: encodeFunctionData({ abi: WETH_ABI, functionName: 'deposit' }) }))
    expect(wrap).toMatchObject({ intent: 'Wrap', who: 'WETH', to: WETH, key: 'deposit()', warnings: [] })
    expect(line(wrap, 'Amount')).toEqual({ kind: 'amount', amount: parseEther('0.25'), token: null, meta: undefined, over: undefined })
    const unwrap = read(readCall(reg, SEPOLIA, { from: SAFE, to: WETH, value: 0n, data: encodeFunctionData({ abi: WETH_ABI, functionName: 'withdraw', args: [5n] }) }))
    expect(unwrap.intent).toBe('Unwrap')
    // the token is the contract called (@.to): its symbol and decimals come from the chain
    expect(line(unwrap, 'Amount')).toMatchObject({ kind: 'amount', amount: 5n, token: WETH })
  })

  it('not read: another address, another chain, a function the descriptor lacks', async () => {
    const reg = await registry()
    const deposit = encodeFunctionData({ abi: WETH_ABI, functionName: 'deposit' })
    expect(readCall(reg, SEPOLIA, { from: SAFE, to: randAddress(), value: 1n, data: deposit })).toEqual({ why: 'none' })
    expect(readCall(reg, 1, { from: SAFE, to: WETH, value: 1n, data: deposit })).toEqual({ why: 'none' })
    expect(readCall(reg, SEPOLIA, { from: SAFE, to: WETH, value: 0n, data: encodeFunctionData({ abi: WETH_ABI, functionName: 'approve', args: [SAFE, 1n] }) })).toEqual({ why: 'no-format' })
    expect(readCall(reg, SEPOLIA, { from: SAFE, to: WETH, value: 1n, data: '0x' })).toEqual({ why: 'no-format' })
  })

  it('bytes after the arguments are named; arguments that don’t decode, or aren’t encoded the usual way, refuse the reading', async () => {
    const reg = await registry()
    const data = encodeFunctionData({ abi: WETH_ABI, functionName: 'withdraw', args: [5n] })
    expect(read(readCall(reg, SEPOLIA, { from: SAFE, to: WETH, value: 0n, data: `${data}beef` as Hex })).warnings).toEqual(['2 more bytes follow the arguments: the description doesn’t cover them.'])
    expect(readCall(reg, SEPOLIA, { from: SAFE, to: WETH, value: 0n, data: data.slice(0, 20) as Hex })).toMatchObject({ why: 'no-fit' })
    // deposit() with a word after it is fine (more bytes); a bool that isn't 0 or 1 is not
    const BOOL = '0x' + toFunctionSelector('function f(bool b)').slice(2) + '02'.padStart(64, '0')
    const one = synthetic({ 'f(bool b)': { intent: 'F', fields: [{ path: 'b', label: 'B' }] } })
    expect(readCall(one, SEPOLIA, { from: SAFE, to: C, value: 0n, data: BOOL as Hex })).toMatchObject({ why: 'no-fit' })
  })
})

// --- a registry of our own, for the parts of the format the bundled one may not use ---

const C = getAddress('0x00000000000000000000000000000000000c0ffe')
const D = getAddress('0x00000000000000000000000000000000000d0ffe')

function synthetic(formats: Descriptor['display']['formats'], extra: { metadata?: Descriptor['metadata']; definitions?: Descriptor['display']['definitions'] } = {}, more: Record<string, Descriptor> = {}): Registry {
  const descriptors: Descriptor[] = [{ metadata: extra.metadata ?? { owner: 'Test', contractName: 'Thing' }, display: { formats, definitions: extra.definitions } }, ...Object.values(more)]
  const calldata: Record<string, number> = { [`${SEPOLIA}:${C.toLowerCase()}`]: 0 }
  Object.keys(more).forEach((a, i) => {
    calldata[`${SEPOLIA}:${a.toLowerCase()}`] = i + 1
  })
  return { source: 'test', commit: '0'.repeat(40), license: 'CC0-1.0', chains: [SEPOLIA], calldata, eip712: {}, descriptors }
}

describe('the format', () => {
  const ABI = parseAbi([
    'struct Order { address token; uint256 amount; uint8 kind; }',
    'function place(Order order, bytes path, uint256 deadline, uint256 wait, uint256 bps)',
    'function multi(address[] tokens, uint256[] amounts)',
    'function call(address target, uint256 value, bytes data)',
  ])
  const SIG = {
    place: 'place((address token,uint256 amount,uint8 kind) order, bytes path, uint256 deadline,uint256 wait,uint256 bps)',
    multi: 'multi(address[] tokens,uint256[] amounts)',
    call: 'call(address target,uint256 value,bytes data)',
  }
  const T1 = getAddress('0x1111111111111111111111111111111111111111')
  const T2 = getAddress('0x2222222222222222222222222222222222222222')
  const place = (kind: number, amount = 7n) =>
    encodeFunctionData({ abi: ABI, functionName: 'place', args: [{ token: T1, amount, kind }, `0x${T2.slice(2)}00ff` as Hex, 1_700_000_000n, 8250n, 1234n] })

  it('paths, slices, definitions, enums, constants, visibility, units, dates and durations', () => {
    const reg = synthetic(
      {
        [SIG.place]: {
          intent: { Action: 'Place', Kind: 'Order' },
          fields: [
            { path: 'order.amount', $ref: '$.display.definitions.amount', params: { tokenPath: 'order.token' } },
            { path: 'order.kind', label: 'Kind', format: 'enum', params: { $ref: '$.metadata.enums.kind' }, visible: { ifNotIn: ['0'] } },
            { path: 'path.[0:20]', label: 'Out', format: 'addressName' },
            { path: '#.path.[-2:]', label: 'Tail', format: 'raw' },
            { path: 'deadline', label: 'Deadline', format: 'date', params: { encoding: 'timestamp' } },
            { path: 'wait', label: 'Wait', format: 'duration' },
            { path: 'bps', label: 'Fee', format: 'unit', params: { base: '%', decimals: 2 } },
            { path: '@.from', label: 'From', format: 'addressName' },
            { path: 'order.token', label: 'Hidden', visible: 'never' },
          ],
        },
      },
      {
        metadata: { owner: 'Test', contractName: 'Thing', enums: { kind: { '1': 'Limit', '2': 'Market' } } },
        definitions: { amount: { label: 'Amount', format: 'tokenAmount', params: { threshold: '0xff', message: 'All of it' } } },
      },
    )
    const r = read(readCall(reg, SEPOLIA, { from: SAFE, to: C, value: 0n, data: place(2) }))
    expect(r.intent).toBe('Action: Place, Kind: Order')
    expect(r.who).toBe('Thing')
    expect(r.lines.map((l) => l.label)).toEqual(['Amount', 'Kind', 'Out', 'Tail', 'Deadline', 'Wait', 'Fee', 'From'])
    expect(line(r, 'Amount')).toEqual({ kind: 'amount', amount: 7n, token: T1, meta: undefined, over: undefined })
    expect(line(r, 'Kind')).toEqual({ kind: 'text', text: 'Market (2)' })
    expect(line(r, 'Out')).toEqual({ kind: 'address', address: T2 })
    expect(line(r, 'Tail')).toEqual({ kind: 'text', text: '0x00ff' })
    expect(line(r, 'Deadline')).toEqual({ kind: 'text', text: '2023-11-14 22:13 UTC' })
    expect(line(r, 'Wait')).toEqual({ kind: 'text', text: '02:17:30' })
    expect(line(r, 'Fee')).toEqual({ kind: 'text', text: '12.34 %' })
    expect(line(r, 'From')).toEqual({ kind: 'address', address: SAFE })
    // ifNotIn hides kind 0; an amount at the threshold shows its message
    const r0 = read(readCall(reg, SEPOLIA, { from: SAFE, to: C, value: 0n, data: place(0, 255n) }))
    expect(r0.lines.map((l) => l.label)).not.toContain('Kind')
    expect(line(r0, 'Amount')).toMatchObject({ over: 'All of it' })
    // an enum value the descriptor doesn't list says so
    expect(line(read(readCall(reg, SEPOLIA, { from: SAFE, to: C, value: 0n, data: place(9) })), 'Kind')).toEqual({ kind: 'text', text: '9 (not in the description’s list)' })
  })

  it('refused: a value that must match and doesn’t, a path that isn’t there, a map without the key', () => {
    const must = synthetic({ [SIG.place]: { intent: 'Place', fields: [{ path: 'order.kind', visible: { mustMatch: [1] } }, { path: 'order.amount', label: 'Amount' }] } })
    expect(read(readCall(must, SEPOLIA, { from: SAFE, to: C, value: 0n, data: place(1) })).lines.map((l) => l.label)).toEqual(['Amount'])
    expect(readCall(must, SEPOLIA, { from: SAFE, to: C, value: 0n, data: place(2) })).toEqual({ why: 'no-fit', detail: 'order.kind isn’t one the description allows' })
    const missing = synthetic({ [SIG.place]: { intent: 'Place', fields: [{ path: 'order.price', label: 'Price' }] } })
    expect(readCall(missing, SEPOLIA, { from: SAFE, to: C, value: 0n, data: place(1) })).toEqual({ why: 'no-fit', detail: 'no field price' })
    const maps = synthetic(
      { [SIG.place]: { intent: 'Place', fields: [{ path: 'order.amount', label: 'Amount', format: 'tokenAmount', params: { token: { map: '$.metadata.maps.under', keyPath: 'order.token' } } }] } },
      { metadata: { maps: { under: { values: { [T1.toLowerCase()]: T2 } } } } },
    )
    expect(line(read(readCall(maps, SEPOLIA, { from: SAFE, to: C, value: 0n, data: place(1) })), 'Amount')).toMatchObject({ token: T2 })
    maps.descriptors[0].metadata.maps = { under: { values: {} } }
    expect(readCall(maps, SEPOLIA, { from: SAFE, to: C, value: 0n, data: place(1) })).toMatchObject({ why: 'no-fit' })
  })

  it('a group under a path: its fields and their parameters are read under it', () => {
    const reg = synthetic({
      [SIG.place]: {
        intent: 'Place',
        fields: [{ path: '#.order', fields: [{ path: 'amount', label: 'Amount', format: 'tokenAmount', params: { tokenPath: 'token' } }, { path: '#.bps', label: 'Fee' }] }],
      },
    })
    const r = read(readCall(reg, SEPOLIA, { from: SAFE, to: C, value: 0n, data: place(1) }))
    expect(r.lines).toEqual([
      { label: 'Amount', shown: { kind: 'amount', amount: 7n, token: T1, meta: undefined, over: undefined }, depth: 0 },
      { label: 'Fee', shown: { kind: 'text', text: '1,234' }, depth: 0 },
    ])
  })

  it('arrays: each element, a bundled group in step, parameters by index, a native currency address', () => {
    const NATIVE = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE'
    const reg = synthetic(
      {
        [SIG.multi]: {
          intent: 'Many',
          fields: [
            {
              iteration: 'bundled',
              fields: [
                { path: 'tokens.[]', label: 'Token', format: 'tokenTicker' },
                { path: 'amounts.[]', label: 'Amount', format: 'tokenAmount', params: { tokenPath: 'tokens.[]', nativeCurrencyAddress: '$.metadata.constants.eth' } },
              ],
            },
          ],
        },
      },
      { metadata: { constants: { eth: NATIVE } } },
    )
    const data = encodeFunctionData({ abi: ABI, functionName: 'multi', args: [[T1, NATIVE], [3n, 4n]] })
    const r = read(readCall(reg, SEPOLIA, { from: SAFE, to: C, value: 0n, data }))
    expect(r.lines.map((l) => [l.label, l.shown.kind])).toEqual([
      ['Token 1', 'ticker'],
      ['Amount 1', 'amount'],
      ['Token 2', 'ticker'],
      ['Amount 2', 'amount'],
    ])
    expect(r.lines[1].shown).toMatchObject({ token: T1, amount: 3n })
    expect(r.lines[3].shown).toMatchObject({ token: null, amount: 4n })
    // a bundled group's arrays must have the same length
    const uneven = encodeFunctionData({ abi: ABI, functionName: 'multi', args: [[T1], [3n, 4n]] })
    expect(readCall(reg, SEPOLIA, { from: SAFE, to: C, value: 0n, data: uneven })).toMatchObject({ why: 'no-fit' })
  })

  it('embedded calldata: read with the callee’s own descriptor, raw past the fixed depth', () => {
    const inner = encodeFunctionData({ abi: parseAbi(['function deposit() payable']), functionName: 'deposit' })
    const callFormat = { intent: 'Call', fields: [{ path: 'data', label: 'Then', format: 'calldata', params: { calleePath: 'target', amountPath: 'value' } }] }
    const reg = synthetic({ [SIG.call]: callFormat }, {}, { [D]: { metadata: { owner: 'Inner' }, display: { formats: { 'deposit()': { intent: 'Wrap', fields: [{ path: '@.value', label: 'Amount', format: 'amount' }, { path: '@.from', label: 'By', format: 'addressName' }] } } } } })
    const once = encodeFunctionData({ abi: ABI, functionName: 'call', args: [D, 9n, inner] })
    const r = read(readCall(reg, SEPOLIA, { from: SAFE, to: C, value: 0n, data: once }))
    const then = line(r, 'Then')
    expect(then?.kind).toBe('call')
    const nested = (then as { kind: 'call'; reading: Reading }).reading
    expect(nested).toMatchObject({ intent: 'Wrap', who: 'Inner', to: D })
    expect(line(nested, 'Amount')).toMatchObject({ amount: 9n, token: null })
    // the embedded call is made by the contract called
    expect(line(nested, 'By')).toEqual({ kind: 'address', address: C })
    // an embedded call to an address nothing describes stays raw, named by `guess` if it can
    const elsewhere = encodeFunctionData({ abi: ABI, functionName: 'call', args: [T1, 0n, inner] })
    expect(line(read(readCall(reg, SEPOLIA, { from: SAFE, to: C, value: 0n, data: elsewhere }, 0, () => 'deposit()')), 'Then')).toMatchObject({
      kind: 'raw-call',
      to: T1,
      why: 'The bundled ERC-7730 registry doesn’t describe this contract. Its selector fits deposit() in the bundled list (a guess).',
    })
    // C calling itself, over and over: read to MAX_DEPTH levels, then raw
    let data: Hex = inner
    for (let i = 0; i < MAX_DEPTH + 1; i++) data = encodeFunctionData({ abi: ABI, functionName: 'call', args: [C, 0n, data] })
    let depth = 0
    let s = line(read(readCall(reg, SEPOLIA, { from: SAFE, to: C, value: 0n, data })), 'Then')
    while (s?.kind === 'call') {
      depth++
      s = line(s.reading, 'Then')
    }
    expect(depth).toBe(MAX_DEPTH - 1)
    expect(s).toMatchObject({ kind: 'raw-call', why: `Calls nested deeper than ${MAX_DEPTH} levels aren’t read.` })
  })

  it('a descriptor with two formats for one selector is refused; a sender address stands for the caller', () => {
    const two = synthetic({ 'f(uint256 a)': { intent: 'A' }, 'f(uint256 b)': { intent: 'B' } })
    expect(readCall(two, SEPOLIA, { from: SAFE, to: C, value: 0n, data: encodeFunctionData({ abi: parseAbi(['function f(uint256)']), functionName: 'f', args: [1n] }) })).toMatchObject({ why: 'no-fit' })
    const sender = synthetic({ 'g(address to)': { intent: 'G', fields: [{ path: 'to', label: 'To', format: 'addressName', params: { senderAddress: '0x0000000000000000000000000000000000000000' } }] } })
    const data = encodeFunctionData({ abi: parseAbi(['function g(address)']), functionName: 'g', args: ['0x0000000000000000000000000000000000000000'] })
    expect(line(read(readCall(sender, SEPOLIA, { from: SAFE, to: C, value: 0n, data })), 'To')).toEqual({ kind: 'address', address: SAFE, sender: true })
  })

  it('format keys are read as ERC-7730 writes them, spaces or not', () => {
    expect(tidy('transfer(address _to, uint256 _value)')).toBe('transfer(address _to,uint256 _value)')
    expect(tidy('open(uint256 a,(address[] beneficiaries, uint16 x) config)')).toBe('open(uint256 a,(address[] beneficiaries,uint16 x) config)')
  })
})

// --- EIP-712 messages ---

const PERMIT_TYPES = {
  EIP712Domain: [
    { name: 'name', type: 'string' },
    { name: 'chainId', type: 'uint256' },
    { name: 'verifyingContract', type: 'address' },
  ],
  PermitSingle: [
    { name: 'details', type: 'PermitDetails' },
    { name: 'spender', type: 'address' },
    { name: 'sigDeadline', type: 'uint256' },
  ],
  PermitDetails: [
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint160' },
    { name: 'expiration', type: 'uint48' },
    { name: 'nonce', type: 'uint48' },
  ],
}

function permit(over: Partial<TypedData> = {}, amount = '1000000'): TypedData {
  return {
    domain: { name: 'Permit2', chainId: SEPOLIA, verifyingContract: PERMIT2 },
    types: PERMIT_TYPES,
    primaryType: 'PermitSingle',
    message: { details: { token: WETH, amount, expiration: '1700000000', nonce: '0' }, spender: SAFE.toLowerCase(), sigDeadline: '1700000000' },
    ...over,
  }
}

describe('a typed message', () => {
  it('Permit2’s PermitSingle on Sepolia, read with the registry’s descriptor', async () => {
    const reg = await registry()
    expect(encodeType('PermitSingle', PERMIT_TYPES)).toBe('PermitSingle(PermitDetails details,address spender,uint256 sigDeadline)PermitDetails(address token,uint160 amount,uint48 expiration,uint48 nonce)')
    const r = read(readTyped(reg, SEPOLIA, SAFE, permit()))
    expect(r.intent).toBe('Authorize spending of token')
    expect(r.to).toBe(PERMIT2)
    expect(r.lines.map((l) => l.label)).toEqual(['Spender', 'Amount allowance', 'Approval expires'])
    expect(line(r, 'Spender')).toEqual({ kind: 'address', address: SAFE })
    expect(line(r, 'Amount allowance')).toMatchObject({ kind: 'amount', amount: 1000000n, token: WETH, over: undefined })
    expect(line(r, 'Approval expires')).toEqual({ kind: 'text', text: '2023-11-14 22:13 UTC' })
    const all = read(readTyped(reg, SEPOLIA, SAFE, permit({}, (2n ** 160n - 1n).toString())))
    expect(line(all, 'Amount allowance')).toMatchObject({ over: 'Unlimited' })
  })

  it('not read: another chain, no verifying contract, a domain the descriptor doesn’t accept, another type, a value of the wrong type', async () => {
    const reg = await registry()
    expect(readTyped(reg, SEPOLIA, SAFE, permit({ domain: { name: 'Permit2', chainId: 1, verifyingContract: PERMIT2 } }))).toEqual({ why: 'none' })
    expect(readTyped(reg, SEPOLIA, SAFE, permit({ domain: { name: 'Permit2', verifyingContract: PERMIT2 } }))).toEqual({ why: 'none' })
    expect(readTyped(reg, SEPOLIA, SAFE, permit({ domain: { name: 'Permit2', chainId: SEPOLIA } }))).toEqual({ why: 'none' })
    expect(readTyped(reg, SEPOLIA, SAFE, permit({ domain: { name: 'Permit3', chainId: SEPOLIA, verifyingContract: PERMIT2 } }))).toEqual({ why: 'no-format' })
    expect(readTyped(reg, SEPOLIA, SAFE, permit({ domain: { name: 'Permit2', chainId: SEPOLIA, verifyingContract: randAddress() } }))).toEqual({ why: 'none' })
    const renamed = { ...PERMIT_TYPES, PermitDetails: PERMIT_TYPES.PermitDetails.map((f) => (f.name === 'nonce' ? { ...f, name: 'n' } : f)) }
    expect(readTyped(reg, SEPOLIA, SAFE, permit({ types: renamed }))).toEqual({ why: 'no-format' })
    const bad = permit()
    ;(bad.message as any).spender = 'not an address'
    expect(readTyped(reg, SEPOLIA, SAFE, bad)).toMatchObject({ why: 'no-fit' })
  })

  it('a bool that is neither true nor false: the reading refuses it, as the message’s hash does', () => {
    const types = { Thing: [{ name: 'on', type: 'bool' }] }
    expect(typedNode('Thing', { on: true }, types)).toBeDefined()
    for (const v of ['true', 1, 'yes', null]) {
      expect(() => typedNode('Thing', { on: v }, types)).toThrow()
      expect(() => hashTypedData({ domain: { chainId: SEPOLIA }, types, primaryType: 'Thing', message: { on: v } } as never)).toThrow()
    }
  })

  it('a domain separator the descriptor names must match', () => {
    const reg: Registry = {
      ...synthetic({}),
      calldata: {},
      eip712: { [`${SEPOLIA}:${PERMIT2.toLowerCase()}`]: [0] },
    }
    const key = encodeType('PermitSingle', PERMIT_TYPES)
    reg.descriptors[0] = { metadata: {}, display: { formats: { [key]: { intent: 'Permit', fields: [{ path: 'spender', label: 'Spender', format: 'addressName' }] } } }, context: { eip712: { domainSeparator: '0x' + '00'.repeat(32) } } }
    expect(readTyped(reg, SEPOLIA, SAFE, permit())).toEqual({ why: 'no-format' })
    delete reg.descriptors[0].context
    expect(read(readTyped(reg, SEPOLIA, SAFE, permit())).intent).toBe('Permit')
  })
})
