// Putting a Safe's settings back (lib/safe-undo.ts, lib/takeover.ts, lib/safe-undo-flows.ts): from
// the queue and from the Safe's screen, removing a module (disableModule), removing a guard
// (setGuard(0), and setModuleGuard(0) on a Safe v1.5.0) and Safe's default fallback handler for the
// Safe's version, at its canonical address with its code checked by hash, pass the takeover rule;
// a site gets none of them, and nothing else that calls the Safe itself passes from anywhere:
// enableModule, a guard or module guard that isn't zero, another handler, no handler. Each holds
// inside a MultiSend batch too. The Safe's screen plans the call (the module before it in the list,
// the handler of the Safe's version) and signs nothing but such a call.
//
// The handlers' runtime code isn't in this repository (Safe's contracts are LGPL-3.0): stand-ins
// here hash, by this file's keccak256, to the code hash safe-deployments lists for each release;
// every other input hashes as viem's keccak256 does. e2e/safe-undo.spec.ts puts the default
// handler back with the real code, on a fork of Sepolia.

import { readFileSync } from 'node:fs'
import { type Address, type Hex, createPublicClient, custom, decodeFunctionData, encodeAbiParameters, encodeFunctionData, getAddress, parseAbi, zeroAddress } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Ctx } from '../src/lib/chain'
import { CHAINS } from '../src/lib/chains'
import { CODE, RpcFail, plan } from '../src/lib/dapp'
import { type AdminDeviceRecord, putSetting } from '../src/lib/db'
import type { Env } from '../src/lib/flows'
import { Refused } from '../src/lib/keylog'
import { SENTINEL } from '../src/lib/owner-calls'
import { ERC20_ABI, MULTISEND, type SafeTx, batchTx, decode, putsBack, safeTx } from '../src/lib/safe'
import { DEFAULT_HANDLERS } from '../src/lib/safe-settings'
import { DEFAULT_HANDLER, UNDO_ABI, checkUndos, removesGuard, settingCall, undoCalls, undoOf } from '../src/lib/safe-undo'
import { planUndo, signUndo } from '../src/lib/safe-undo-flows'
import { type Origin, refuseTakeover, selfCallRefusal, takeoverRefusal } from '../src/lib/takeover'
import { directCore, freshDb } from './helpers'

const H = vi.hoisted(() => ({
  /** stand-in code → the release's code hash in safe-deployments v1.37.68 */
  stand: {
    '0x5afe0130': '0x03e69f7ce809e81687c69b19a7d7cca45b6d551ffdec73d9bb87178476de1abf',
    '0x5afe0141': '0x7c6007a5d711cea8dfd5d91f5940ec29c7f200fe511eb1fc1397b367af3c42f9',
    '0x5afe0150': '0x3c6a85bcf7b563daa624b884b4e9a1b9fa5371edde7be945d998071a48f28bbc',
  } as Record<string, `0x${string}`>,
}))

vi.mock('viem', async (importOriginal) => {
  const v = await importOriginal<typeof import('viem')>()
  const keccak256 = ((x: unknown, to?: unknown) => (typeof x === 'string' && H.stand[x.toLowerCase()]) || (v.keccak256 as (a: unknown, b?: unknown) => unknown)(x, to)) as typeof v.keccak256
  return { ...v, keccak256 }
})

const SAFE = getAddress('0x7e3ad4Cd7d0f546c22aA19635066cfA859fD12c1')
const OWNER = getAddress('0x4896d2dA92365388A0f9FA553c23dD50361d986a')
const OTHER = getAddress('0x1FD721fE2C564fFcf6Ef60ac7514fca1FeA056A2')
const FEE = getAddress('0x00000000000000000000000000000000000Fee01')
const STRANGER = getAddress('0x5555555555555555555555555555555555555555')
const MODULE_A = getAddress('0x3325428adb409c239e88ca472f50b0efe00e98b4')
const MODULE_B = getAddress('0x00000000000000000000000000000000000b0b0b')
const H130 = getAddress('0xf48f2B2d2a534e402487b3ee7C18c33Aec0Fe5e4')
const H130_EIP155 = getAddress('0x017062a1dE2FE6b99BE3d9d37841FeD19F573804')
const H141 = getAddress('0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99')
const H150 = getAddress('0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4')

const SELF = parseAbi(['function enableModule(address module)'])
const call = (fn: 'disableModule' | 'setGuard' | 'setModuleGuard' | 'setFallbackHandler', ...args: Address[]) => encodeFunctionData({ abi: UNDO_ABI, functionName: fn, args } as never) as Hex
const disable = call('disableModule', SENTINEL, MODULE_A)
const guardOff = call('setGuard', zeroAddress)
const moduleGuardOff = call('setModuleGuard', zeroAddress)
const handler141 = call('setFallbackHandler', H141)
const enableModule = encodeFunctionData({ abi: SELF, functionName: 'enableModule', args: [STRANGER] })
const transfer = encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [OTHER, 5n] })
const tx = (f: Partial<SafeTx>) => safeTx({ to: SAFE, nonce: 3n, ...f })
const ALLOWED = { disableModule: disable, 'setGuard(0)': guardOff, 'setModuleGuard(0)': moduleGuardOff, 'setFallbackHandler(default)': handler141 }

describe('the calls that put a setting back, by their shape', () => {
  it('Safe’s default handlers as safe-deployments lists them, and as the settings line knows them', () => {
    expect(DEFAULT_HANDLER).toEqual({
      '1.3.0': { address: H130, codeHash: H.stand['0x5afe0130'] },
      '1.4.1': { address: H141, codeHash: H.stand['0x5afe0141'] },
      '1.5.0': { address: H150, codeHash: H.stand['0x5afe0150'] },
    })
    for (const [v, d] of Object.entries(DEFAULT_HANDLER)) expect(DEFAULT_HANDLERS[d.address.toLowerCase()]).toBe(v)
  })

  it('a module removed, a guard or module guard set to zero, a default handler', () => {
    expect(undoOf({ to: SAFE, value: 0n, data: disable }, SAFE)).toEqual({ kind: 'module', prev: SENTINEL, module: MODULE_A })
    expect(undoOf({ to: SAFE, value: 0n, data: guardOff }, SAFE)).toEqual({ kind: 'guard' })
    expect(undoOf({ to: SAFE, value: 0n, data: moduleGuardOff }, SAFE)).toEqual({ kind: 'module-guard' })
    for (const h of [H130, H141, H150]) expect(undoOf({ to: SAFE, value: 0n, data: call('setFallbackHandler', h) }, SAFE)).toEqual({ kind: 'handler', handler: h })
  })

  it('not a guard or module guard that isn’t zero, another handler, no handler, or enableModule', () => {
    for (const data of [call('setGuard', STRANGER), call('setModuleGuard', STRANGER), call('setFallbackHandler', STRANGER), call('setFallbackHandler', zeroAddress), enableModule])
      expect(undoOf({ to: SAFE, value: 0n, data }, SAFE)).toBeNull()
    // Safe's 1.3.0 handler by its other deployment: not the canonical address
    expect(undoOf({ to: SAFE, value: 0n, data: call('setFallbackHandler', H130_EIP155) }, SAFE)).toBeNull()
  })

  it('only to the Safe itself, with no ETH, in Solidity’s exact encoding', () => {
    expect(undoOf({ to: OTHER, value: 0n, data: disable }, SAFE)).toBeNull()
    expect(undoOf({ to: SAFE, value: 1n, data: guardOff }, SAFE)).toBeNull()
    expect(undoOf({ to: SAFE, value: 0n, data: `${guardOff}00` }, SAFE)).toBeNull()
    // an address argument with bits above its 20 bytes
    expect(undoOf({ to: SAFE, value: 0n, data: `${guardOff.slice(0, 10)}ff${guardOff.slice(12)}` as Hex }, SAFE)).toBeNull()
    expect(settingCall({ to: SAFE, value: 0n, data: call('setGuard', STRANGER) }, SAFE)).toEqual({ fn: 'setGuard', guard: STRANGER })
  })

  it('in a transaction or each call of a batch; removing a guard is held to sign', () => {
    expect(undoCalls(tx({ data: guardOff }), SAFE)).toEqual([{ kind: 'guard' }])
    const batch = batchTx([{ to: OTHER, value: 1n, data: '0x' }, { to: SAFE, value: 0n, data: disable }, { to: SAFE, value: 0n, data: moduleGuardOff }], 3n)
    expect(undoCalls(batch, SAFE)).toEqual([{ kind: 'module', prev: SENTINEL, module: MODULE_A }, { kind: 'module-guard' }])
    expect(removesGuard(batch, SAFE)).toBe(true)
    expect(removesGuard(tx({ data: guardOff }), SAFE)).toBe(true)
    expect(removesGuard(tx({ data: disable }), SAFE)).toBe(false)
    expect(removesGuard(tx({ data: call('setGuard', STRANGER) }), SAFE)).toBe(false)
    expect(removesGuard(tx({ data: handler141 }), SAFE)).toBe(false)
  })
})

describe('the takeover rule: a site, the queue, the Safe’s screen', () => {
  it('a site gets none of them, alone or in a batch', () => {
    for (const [name, data] of Object.entries(ALLOWED)) {
      const r = takeoverRefusal(tx({ data }), SAFE, 'dapp', null)
      expect(r?.rule, name).toBe('self')
      expect(r?.text).toMatch(/for a dapp: owners and threshold change on the Safe’s Owners screen, and modules, guards and the fallback handler are put back on the Safe’s screen\.$/)
      expect(takeoverRefusal(batchTx([{ to: OTHER, value: 1n, data: '0x' }, { to: SAFE, value: 0n, data }], 3n), SAFE, 'dapp', null)?.rule, name).toBe('batch-self')
      expect(selfCallRefusal({ to: SAFE, value: 0n, data }, SAFE, false)).not.toBeNull()
    }
    expect(takeoverRefusal(tx({ data: disable }), SAFE, 'dapp', null)?.text).toMatch(/^It calls the Safe itself \(disableModule\)\./)
  })

  it('and a site’s request is refused at once, alone or in a batch', () => {
    const ctx = { chain: 11155111, safe: SAFE, batches: true }
    for (const [name, data] of Object.entries(ALLOWED)) {
      for (const [m, p] of [
        ['eth_sendTransaction', [{ to: SAFE, data }]],
        ['wallet_sendCalls', [{ calls: [{ to: OTHER, value: '0x1' }, { to: SAFE, data }] }]],
      ] as const) {
        let e: unknown
        try {
          plan(m, p, undefined, ctx)
        } catch (x) {
          e = x
        }
        expect(e, `${name} ${m}`).toBeInstanceOf(RpcFail)
        expect((e as RpcFail).code).toBe(CODE.rejected)
        expect((e as RpcFail).message).toMatch(/calls the Safe itself/)
      }
    }
  })

  for (const origin of ['queue', 'screen'] as Origin[]) {
    it(`from the ${origin}: the four pass, alone and in a batch`, () => {
      for (const [name, data] of Object.entries(ALLOWED)) {
        expect(takeoverRefusal(tx({ data }), SAFE, origin, null), name).toBeNull()
        expect(takeoverRefusal(batchTx([{ to: OTHER, value: 1n, data: '0x' }, { to: SAFE, value: 0n, data }], 3n), SAFE, origin, null), name).toBeNull()
      }
      expect(takeoverRefusal(batchTx([{ to: SAFE, value: 0n, data: disable }, { to: SAFE, value: 0n, data: guardOff }, { to: SAFE, value: 0n, data: handler141 }], 3n), SAFE, origin, null)).toBeNull()
    })

    it(`from the ${origin}: anything else to the Safe itself is refused, with what it sets`, () => {
      const text = (data: Hex) => takeoverRefusal(tx({ data }), SAFE, origin, null)?.text
      const tail = 'Winterlock signs no such call, apart from a cancel, a change of owners or threshold, removing a module or a guard, and putting back Safe’s default fallback handler.'
      expect(text(enableModule)).toBe(`It calls the Safe itself (enableModule). A call to the Safe itself can enable a module, set a guard or a fallback handler, or add an owner. ${tail}`)
      expect(text(call('setGuard', STRANGER))).toMatch(new RegExp(`^It calls the Safe itself \\(setGuard to ${STRANGER}\\)\\.`))
      expect(text(call('setModuleGuard', STRANGER))).toMatch(new RegExp(`^It calls the Safe itself \\(setModuleGuard to ${STRANGER}\\)\\.`))
      expect(text(call('setFallbackHandler', STRANGER))).toMatch(new RegExp(`^It calls the Safe itself \\(setFallbackHandler to ${STRANGER}\\)\\.`))
      expect(text(call('setFallbackHandler', zeroAddress))).toBe(
        `It calls the Safe itself (setFallbackHandler to none). Without a fallback handler the Safe answers no message checks (EIP-1271), so sites can’t check its signatures. A call to the Safe itself can enable a module, set a guard or a fallback handler, or add an owner. ${tail}`,
      )
      // with ETH, or another encoding: not the call that puts the setting back
      expect(takeoverRefusal(tx({ data: guardOff, value: 1n }), SAFE, origin, null)?.rule).toBe('self')
      expect(takeoverRefusal(tx({ data: `${disable}00` }), SAFE, origin, null)?.rule).toBe('self')
      const batch = takeoverRefusal(batchTx([{ to: SAFE, value: 0n, data: disable }, { to: SAFE, value: 0n, data: call('setFallbackHandler', STRANGER) }], 3n), SAFE, origin, null)
      expect(batch?.rule).toBe('batch-self')
      expect(batch?.text).toBe(
        `Call 2 of the batch calls the Safe itself (setFallbackHandler to ${STRANGER}). A call to the Safe itself can enable a module, set a guard or a fallback handler, or add an owner. Winterlock signs no such call in a batch, apart from a cancel, removing a module or a guard, and putting back Safe’s default fallback handler.`,
      )
      expect(takeoverRefusal(batchTx([{ to: SAFE, value: 0n, data: enableModule }], 3n), SAFE, origin, null)?.rule).toBe('batch-self')
    })
  }
})

// Safe v1.4.1's MultiSendCallOnly at its address, from Sourcify (the Python signer's vectors)
const MULTISEND_CODE = JSON.parse(readFileSync(new URL('../../signer/tests/vectors/safe_libs_canonical.json', import.meta.url), 'utf8')).MultiSendCallOnly as Hex

const SAFE_READS = parseAbi([
  'function nonce() view returns (uint256)',
  'function getThreshold() view returns (uint256)',
  'function getOwners() view returns (address[])',
  'function VERSION() view returns (string)',
  'function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)',
  'function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)',
])

/** A chain with the Safe on it: its version (null: VERSION() reverts), modules, code at addresses,
 * and why its own call fails, if it does. */
interface Chain {
  version?: string | null
  modules?: Address[]
  code?: Record<string, Hex>
  fails?: string
}

class RpcError extends Error {}

/** The chain's answer to a JSON-RPC request; `asked` gets each method. */
function answer(c: Chain, asked: string[], method: string, params: any[]): unknown {
  asked.push(method)
  if (method === 'eth_chainId') return '0xaa36a7'
  if (method === 'eth_blockNumber') return '0x10'
  if (method === 'eth_getCode') {
    const a = (params[0] as string).toLowerCase()
    if (a === SAFE.toLowerCase()) return '0x6080'
    if (a === MULTISEND.address.toLowerCase()) return MULTISEND_CODE
    return c.code?.[a] ?? '0x'
  }
  if (method === 'eth_call') {
    const q = params[0] as { to: string; from?: string; data: Hex }
    if (q.to.toLowerCase() !== SAFE.toLowerCase()) throw new RpcError(`unexpected call to ${q.to}`)
    // the Safe's own call, made as the Safe (chain.ts, safeCallFails)
    if (q.from?.toLowerCase() === SAFE.toLowerCase()) {
      if (c.fails) throw new RpcError(`execution reverted: ${c.fails}`)
      return '0x'
    }
    const d = decodeFunctionData({ abi: SAFE_READS, data: q.data })
    const word = (types: { type: string }[], values: unknown[]) => encodeAbiParameters(types, values as never)
    switch (d.functionName) {
      case 'nonce':
        return word([{ type: 'uint256' }], [3n])
      case 'getThreshold':
        return word([{ type: 'uint256' }], [1n])
      case 'getOwners':
        return word([{ type: 'address[]' }], [[OTHER]])
      case 'VERSION':
        if (c.version === null) throw new RpcError('execution reverted')
        return word([{ type: 'string' }], [c.version ?? '1.4.1'])
      case 'getModulesPaginated': {
        const list = c.modules ?? []
        const start = (d.args[0] as Address).toLowerCase()
        const from = start === SENTINEL.toLowerCase() ? 0 : list.findIndex((m) => m.toLowerCase() === start) + 1
        const page = list.slice(from, from + Number(d.args[1]))
        const next = from + page.length < list.length ? page[page.length - 1] : SENTINEL
        return word([{ type: 'address[]' }, { type: 'address' }], [page, next])
      }
    }
  }
  throw new RpcError(`unexpected ${method}`)
}

/** A chain context answering from `c`, as the takeover checks read it. */
function ctxOf(c: Chain, asked: string[] = []): Ctx {
  const client = createPublicClient({
    transport: custom(
      {
        async request({ method, params }) {
          return answer(c, asked, method, (params ?? []) as any[])
        },
      },
      { retryCount: 0 },
    ),
  })
  return { chain: CHAINS[0], rpcUrl: 'test', client: client as unknown as Ctx['client'] }
}

describe('what the rule reads from the chain', () => {
  const code141 = { [H141.toLowerCase()]: '0x5afe0141' as Hex }
  const at = (origin: Origin, data: Hex, c: Chain, asked: string[] = []) => refuseTakeover(ctxOf(c, asked), SAFE, tx({ data }), origin)

  it('a module’s removal reads nothing', async () => {
    const asked: string[] = []
    await expect(at('queue', disable, {}, asked)).resolves.toBeUndefined()
    expect(asked).toEqual([])
  })

  it('a guard’s removal: a Safe version that has one', async () => {
    for (const version of ['1.3.0', '1.4.1', '1.5.0']) await expect(at('queue', guardOff, { version })).resolves.toBeUndefined()
    await expect(at('queue', guardOff, { version: '1.2.0' })).rejects.toThrow(/this Safe says it is v1\.2\.0/)
    // a Safe whose version can't be read: an error, not a refusal (the queue's screen shows none)
    const failed = at('screen', guardOff, { version: null })
    await expect(failed).rejects.toThrow('The app couldn’t read the Safe’s version from the chain. Try again.')
    await expect(failed).rejects.not.toBeInstanceOf(Refused)
  })

  it('a module guard’s removal: only on Safe v1.5.0', async () => {
    await expect(at('queue', moduleGuardOff, { version: '1.5.0' })).resolves.toBeUndefined()
    await expect(at('queue', moduleGuardOff, { version: '1.4.1' })).rejects.toThrow('Winterlock doesn’t sign this. Safe v1.4.1 has no module guard (Safe v1.5.0 has one): its fallback handler would get the call to setModuleGuard.')
  })

  it('the default handler: the one of the Safe’s version, with that release’s code at its address', async () => {
    await expect(at('queue', handler141, { version: '1.4.1', code: code141 })).resolves.toBeUndefined()
    await expect(at('screen', call('setFallbackHandler', H150), { version: '1.5.0', code: { [H150.toLowerCase()]: '0x5afe0150' } })).resolves.toBeUndefined()
    await expect(at('queue', call('setFallbackHandler', H130), { version: '1.3.0', code: { [H130.toLowerCase()]: '0x5afe0130' } })).resolves.toBeUndefined()
    // wrong code at the default address, or none
    await expect(at('queue', handler141, { version: '1.4.1', code: { [H141.toLowerCase()]: '0x5afe0150' } })).rejects.toThrow(
      `The code at ${H141} isn’t Safe’s CompatibilityFallbackHandler 1.4.1: the app won’t make it the Safe’s fallback handler.`,
    )
    await expect(at('queue', handler141, { version: '1.4.1', code: { [H141.toLowerCase()]: '0x6080604052' } })).rejects.toThrow(/isn’t Safe’s CompatibilityFallbackHandler 1\.4\.1/)
    await expect(at('queue', handler141, { version: '1.4.1' })).rejects.toThrow(`There is no CompatibilityFallbackHandler at ${H141} on Sepolia`)
    // another release's handler
    await expect(at('queue', call('setFallbackHandler', H130), { version: '1.4.1', code: code141 })).rejects.toThrow(
      `Winterlock doesn’t sign this. It sets the fallback handler to ${H130}, Safe’s CompatibilityFallbackHandler 1.3.0: the default for this Safe’s version, v1.4.1, is the one at ${H141}.`,
    )
    // a version whose default Winterlock doesn't know
    await expect(at('queue', handler141, { version: '1.1.1', code: code141 })).rejects.toThrow(Refused)
  })

  it('in a batch, each call as alone, and MultiSendCallOnly’s code', async () => {
    const b = (data: Hex) => batchTx([{ to: OTHER, value: 1n, data: '0x' }, { to: SAFE, value: 0n, data: disable }, { to: SAFE, value: 0n, data }], 3n)
    await expect(refuseTakeover(ctxOf({ version: '1.4.1', code: code141 }), SAFE, b(handler141), 'queue')).resolves.toBeUndefined()
    await expect(refuseTakeover(ctxOf({ version: '1.4.1', code: { [H141.toLowerCase()]: '0x00' } }), SAFE, b(handler141), 'screen')).rejects.toThrow(/isn’t Safe’s CompatibilityFallbackHandler/)
    await expect(refuseTakeover(ctxOf({ version: '1.4.1' }), SAFE, b(moduleGuardOff), 'queue')).rejects.toThrow(/has no module guard/)
    await expect(refuseTakeover(ctxOf({ version: '1.4.1' }), SAFE, b(call('setGuard', STRANGER)), 'queue')).rejects.toThrow(/^Winterlock doesn’t sign this\. Call 3 of the batch/)
  })

  it('a site’s: refused before anything is read', async () => {
    const asked: string[] = []
    for (const data of Object.values(ALLOWED)) await expect(at('dapp', data, { version: '1.4.1', code: code141 }, asked)).rejects.toThrow(/^Winterlock doesn’t sign this\. It calls the Safe itself/)
    expect(asked).toEqual([])
  })

  it('checkUndos alone: nothing to read for none, or for modules only', async () => {
    const asked: string[] = []
    await checkUndos(ctxOf({}, asked), SAFE, [])
    await checkUndos(ctxOf({}, asked), SAFE, [{ kind: 'module', prev: SENTINEL, module: MODULE_A }])
    expect(asked).toEqual([])
  })
})

describe('the Safe’s screen', () => {
  afterEach(() => vi.unstubAllGlobals())
  let n = 0

  /** A browser whose RPC is the chain `c` and whose relayer's terms name FEE; `asked` gets the
   * RPC's methods and the relayer's paths. */
  async function browser(c: Chain) {
    const { db } = await freshDb()
    // a URL of its own: the app keeps one client per URL
    const rpc = `https://rpc-${++n}.test`
    await putSetting(db, 'rpc:11155111', rpc)
    await putSetting(db, 'relayer', 'https://relayer.test')
    const asked: string[] = []
    const json = { 'content-type': 'application/json' }
    vi.stubGlobal('fetch', async (u: string | URL | Request, init?: { body?: string }) => {
      const url = typeof u === 'string' ? u : u instanceof URL ? u.href : u.url
      if (url.replace(/\/$/, '') === rpc) {
        const q = JSON.parse(init!.body!)
        try {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: q.id, result: answer(c, asked, q.method, q.params ?? []) }), { headers: json })
        } catch (e) {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: q.id, error: { code: 3, message: (e as Error).message } }), { headers: json })
        }
      }
      asked.push(url)
      if (url === 'https://relayer.test/') return new Response(JSON.stringify({ chains: [{ chainId: 11155111, name: 'Sepolia', currencies: { ETH: null } }], feeAccount: FEE, feeUsd: '0', usdDecimals: 6 }))
      return new Response(JSON.stringify({ detail: 'Not found.' }), { status: 404 })
    })
    const env = { db, core: directCore() } as Env
    const dev = { owner: OWNER, slot: 1 } as unknown as AdminDeviceRecord
    return { env, dev, asked }
  }
  const step = () => {}

  it('a module’s removal names the module before it in the Safe’s list', async () => {
    const { env } = await browser({ modules: [MODULE_B, MODULE_A] })
    const a = await planUndo(env, 11155111, SAFE, { kind: 'module', module: MODULE_A }, step)
    expect(a.undo).toEqual({ kind: 'module', prev: MODULE_B, module: MODULE_A })
    expect(a.call).toEqual({ to: SAFE, value: 0n, data: call('disableModule', MODULE_B, MODULE_A) })
    expect(a.fails).toBeNull()
    expect(a.threshold).toBe(1)
    const b = await planUndo(env, 11155111, SAFE, { kind: 'module', module: MODULE_B }, step)
    expect(b.undo).toEqual({ kind: 'module', prev: SENTINEL, module: MODULE_B })
    await expect(planUndo(env, 11155111, SAFE, { kind: 'module', module: STRANGER }, step)).rejects.toThrow(`${STRANGER} isn’t a module of this Safe now.`)
  })

  it('past the first page of modules', async () => {
    const many = Array.from({ length: 120 }, (_, i) => getAddress(`0x${(i + 16).toString(16).padStart(40, '0')}`))
    const { env } = await browser({ modules: many })
    const p = await planUndo(env, 11155111, SAFE, { kind: 'module', module: many[101] }, step)
    expect(p.undo).toEqual({ kind: 'module', prev: many[100], module: many[101] })
  })

  it('the guard, the module guard where the Safe has one, the handler of the Safe’s version', async () => {
    const { env } = await browser({ version: '1.5.0', code: { [H150.toLowerCase()]: '0x5afe0150' } })
    expect((await planUndo(env, 11155111, SAFE, { kind: 'guard' }, step)).call.data).toBe(guardOff)
    expect((await planUndo(env, 11155111, SAFE, { kind: 'module-guard' }, step)).call.data).toBe(moduleGuardOff)
    const h = await planUndo(env, 11155111, SAFE, { kind: 'handler' }, step)
    expect(h.undo).toEqual({ kind: 'handler', handler: H150 })
    expect(h.version).toBe('1.5.0')
    const old = await browser({ version: '1.4.1', code: { [H141.toLowerCase()]: '0x00' } })
    await expect(planUndo(old.env, 11155111, SAFE, { kind: 'module-guard' }, step)).rejects.toThrow(/has no module guard/)
    await expect(planUndo(old.env, 11155111, SAFE, { kind: 'handler' }, step)).rejects.toThrow(/isn’t Safe’s CompatibilityFallbackHandler 1\.4\.1/)
    const unknown = await browser({ version: '1.1.1' })
    await expect(planUndo(unknown.env, 11155111, SAFE, { kind: 'handler' }, step)).rejects.toThrow('Winterlock knows no default fallback handler for Safe v1.1.1: it knows those of v1.3.0, v1.4.1 and v1.5.0.')
  })

  it('a call the Safe would refuse now is said, and not quoted', async () => {
    const { env } = await browser({ modules: [MODULE_A], fails: 'GS103' })
    const p = await planUndo(env, 11155111, SAFE, { kind: 'module', module: MODULE_A }, step)
    expect(p.fails).toMatch(/GS103/)
  })

  it('signs nothing but a setting put back', async () => {
    const { env, dev, asked } = await browser({})
    for (const t of [tx({ data: enableModule }), tx({ data: call('setGuard', STRANGER) }), tx({ data: call('setFallbackHandler', zeroAddress) }), tx({ to: OTHER, value: 1n }), tx({ to: OTHER, data: transfer }), batchTx([{ to: SAFE, value: 0n, data: disable }], 3n)]) {
      await expect(signUndo(env, dev, 11155111, SAFE, t, step)).rejects.toThrow('The Safe’s screen signs only the removal of a module or a guard, or Safe’s default fallback handler put back.')
    }
    expect(asked).toEqual([])
  })

  it('refuses a refund that isn’t the relayer’s, before any key is used', async () => {
    const { env, dev } = await browser({})
    await expect(signUndo(env, dev, 11155111, SAFE, tx({ data: disable, gasPrice: 5n, refundReceiver: STRANGER }), step)).rejects.toThrow(/^Winterlock doesn’t sign this\. Its gas refund pays 0x5555/)
  })

  it('passes a setting put back on to the usual signing', async () => {
    for (const [data, c] of [
      [disable, {}],
      [guardOff, { version: '1.4.1' }],
      [handler141, { version: '1.4.1', code: { [H141.toLowerCase()]: '0x5afe0141' as Hex } }],
    ] as [Hex, Chain][]) {
      const { env, dev, asked } = await browser(c)
      // it gets as far as this browser's key on the Safe: the test's owner isn't one of its owners
      await expect(signUndo(env, dev, 11155111, SAFE, tx({ data, gasPrice: 5n, refundReceiver: FEE }), step)).rejects.toThrow(`Your owner ${OWNER} isn’t an owner of this Safe.`)
      expect(asked).toContain('https://relayer.test/')
    }
  })
})

describe('the words for them on the queue and the transaction’s screen (#75)', () => {
  const CONTROL = 'This changes who or what controls the Safe'
  it('a setting put back isn’t flagged as a change of control; anything else that calls the Safe is', () => {
    for (const data of Object.values(ALLOWED)) {
      expect(putsBack(tx({ data }), SAFE)).toBe(true)
      expect(decode(tx({ data }), SAFE).warnings).toEqual([])
    }
    // Safe's other 1.3.0 handler: the settings line knows it as a default, the takeover rule refuses it
    for (const data of [enableModule, call('setGuard', STRANGER), call('setModuleGuard', STRANGER), call('setFallbackHandler', STRANGER), call('setFallbackHandler', zeroAddress), call('setFallbackHandler', H130_EIP155)]) {
      expect(putsBack(tx({ data }), SAFE)).toBe(false)
      expect(decode(tx({ data }), SAFE).warnings).toEqual([CONTROL])
    }
  })

  it('plain where the takeover rule passes the call’s shape, and only there', () => {
    const calls = [...Object.values(ALLOWED), enableModule, call('setGuard', STRANGER), call('setModuleGuard', STRANGER), call('setFallbackHandler', STRANGER), call('setFallbackHandler', zeroAddress), call('setFallbackHandler', H130_EIP155)]
    for (const data of calls) expect(putsBack(tx({ data }), SAFE)).toBe(undoOf(tx({ data }), SAFE) !== null)
  })

  it('only to the Safe itself, with no ETH, as a call, in Solidity’s exact encoding', () => {
    expect(putsBack(tx({ data: disable, value: 1n }), SAFE)).toBe(false)
    expect(putsBack(tx({ data: disable, operation: 1 }), SAFE)).toBe(false)
    expect(putsBack(tx({ to: OTHER, data: disable }), SAFE)).toBe(false)
    expect(putsBack(tx({ data: `${disable}00` as Hex }), SAFE)).toBe(false)
    expect(decode(tx({ data: `${disable}00` as Hex }), SAFE).warnings).toEqual([CONTROL])
  })

  it('in a batch, each call as alone', () => {
    const batch = batchTx([{ to: SAFE, value: 0n, data: disable }, { to: SAFE, value: 0n, data: enableModule }], 3n)
    expect(decode(batch, SAFE).warnings).toEqual([`Call 2: ${CONTROL}`])
  })
})
