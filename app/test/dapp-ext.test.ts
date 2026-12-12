// The side panel's answers to pages (lib/dapp-ext.ts), in Node: messages and their hashes, what a
// site gets before and after it is connected, the queue the member approves from, reads passed to
// the RPC with their errors, and that a panel answers only its own window's top frames.

import { type Address, encodeFunctionData, hashMessage, hashTypedData, parseAbi, toHex } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CODE, RpcFail } from '../src/lib/dapp'
import { CHANGED, DAPP, answer, asks, connectSite, disconnect, dismissRefused, personalMessage, refusedAsks, reject, rpcError, sites, startDapps, typedMessage } from '../src/lib/dapp-ext'
import type { AdminDeviceRecord } from '../src/lib/db'
import type { Env } from '../src/lib/flows'
import { freshDb } from './helpers'
// the bar for a waiting request and the way back (#76): imported apart, to keep the line above as it was
import { asksFor, enqueue, openFrom } from '../src/lib/dapp-ext'
// what the member's answer did, said in the panel (#79): imported apart, as above
import { answerExit, lastAnswer, leaveAnswer, noteAnswer } from '../src/lib/dapp-ext'
// a request opens by itself unless the member is busy (#90): imported apart, as above
import { setBusyCheck } from '../src/lib/dapp-ext'

const SAFE = '0x7e3ad4Cd7d0f546c22aA19635066cfA859fD12c1' as Address
const OTHER = '0x1FD721fE2C564fFcf6Ef60ac7514fca1FeA056A2' as Address
const SITE = 'https://app.example'
const DEV = { owner: '0x4896d2dA92365388A0f9FA553c23dD50361d986a' } as unknown as AdminDeviceRecord

const PERMIT = {
  types: {
    EIP712Domain: [
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' },
    ],
    Permit: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
    ],
  },
  primaryType: 'Permit',
  domain: { name: 'USDC', version: '2', chainId: 11155111, verifyingContract: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' },
  message: { owner: SAFE, spender: OTHER, value: '1000000', nonce: '0', deadline: '1893456000' },
} as const

async function env(): Promise<Env> {
  return { db: (await freshDb()).db } as unknown as Env
}

/** The request's failure, as the page gets it. */
async function failure(p: Promise<unknown>) {
  try {
    await p
  } catch (e) {
    return rpcError(e)
  }
  throw new Error('it was answered')
}

afterEach(() => {
  for (const a of [...asks()]) a.fail(new RpcFail(4900, 'test over'))
  for (const r of [...refusedAsks()]) dismissRefused(r.id)
  vi.unstubAllGlobals()
  delete (globalThis as any).chrome
  delete (globalThis as any).location
})

describe('messages', () => {
  it('personal_sign: text as bytes or as a string, in either order, for the site’s Safe only', () => {
    const text = 'Sign in to app.example\nNonce: 42'
    const bytes = toHex(new TextEncoder().encode(text))
    expect(personalMessage([bytes, SAFE], SAFE)).toEqual({ hash: hashMessage({ raw: bytes }), view: { text } })
    expect(personalMessage([SAFE, bytes], SAFE).hash).toBe(hashMessage({ raw: bytes }))
    expect(personalMessage(['hello', SAFE.toLowerCase()], SAFE)).toEqual({ hash: hashMessage('hello'), view: { text: 'hello' } })
    // bytes that aren't text are shown as bytes
    expect(personalMessage(['0xff00fe', SAFE], SAFE).view).toEqual({ hex: '0xff00fe' })
    // hidden characters are shown as a mark, never raw
    expect(personalMessage(['a‮b', SAFE], SAFE).view.text).toBe('a·b')
    expect(() => personalMessage([bytes, OTHER], SAFE)).toThrow(/not this site’s Safe/)
  })

  it('eth_signTypedData_v4: EIP-712’s hash, on the site’s chain only', () => {
    const { hash, view } = typedMessage([SAFE, JSON.stringify(PERMIT)], SAFE, 11155111)
    expect(hash).toBe(hashTypedData(PERMIT as any))
    expect(view.typed?.primaryType).toBe('Permit')
    expect(view.typed?.domain).toContainEqual(['chainId', '11155111'])
    expect(view.typed?.message).toContain('"spender"')
    expect(typedMessage([SAFE, PERMIT], SAFE, 11155111).hash).toBe(hash)
    expect(() => typedMessage([SAFE, { ...PERMIT, domain: { ...PERMIT.domain, chainId: 1 } }], SAFE, 11155111)).toThrow(/for chain 1, not 11155111/)
    expect(() => typedMessage([OTHER, PERMIT], SAFE, 11155111)).toThrow(/not this site’s Safe/)
    expect(() => typedMessage([SAFE, '{'], SAFE, 11155111)).toThrow(/not JSON/)
  })
})

describe('a site’s requests', () => {
  it('the chain and no account before it connects; the member connects it once', async () => {
    const e = await env()
    expect(await answer(e, DEV, SITE, 1, 'eth_chainId', [])).toBe('0xaa36a7')
    expect(await answer(e, DEV, SITE, 1, 'net_version', [])).toBe('11155111')
    expect(await answer(e, DEV, SITE, 1, 'eth_accounts', [])).toEqual([])
    expect(await failure(answer(e, DEV, SITE, 1, 'personal_sign', ['0x00', SAFE]))).toMatchObject({ code: 4100 })
    // asking for accounts waits for the member; asked twice, one approval answers both
    const first = answer(e, DEV, SITE, 1, 'eth_requestAccounts', [])
    const second = answer(e, DEV, SITE, 1, 'eth_requestAccounts', [])
    await vi.waitFor(() => expect(asks()).toHaveLength(2))
    expect(asks()[0]).toMatchObject({ origin: SITE, tabId: 1, want: { kind: 'connect' } })
    await connectSite(e.db, asks()[0], SAFE)
    expect(await first).toEqual([SAFE])
    expect(await second).toEqual([SAFE])
    expect(asks()).toHaveLength(0)
    expect(await answer(e, DEV, SITE, 1, 'eth_accounts', [])).toEqual([SAFE])
    expect(await answer(e, DEV, SITE, 1, 'eth_requestAccounts', [])).toEqual([SAFE])
    // another site sees nothing
    expect(await answer(e, DEV, 'https://other.example', 2, 'eth_accounts', [])).toEqual([])
    // the member disconnects it
    await disconnect(e.db, SITE)
    expect(await sites(e.db)).toEqual([])
    expect(await answer(e, DEV, SITE, 1, 'eth_accounts', [])).toEqual([])
  })

  it('Sepolia only, and nothing before the browser is set up', async () => {
    const e = await env()
    expect(await answer(e, DEV, SITE, 1, 'wallet_switchEthereumChain', [{ chainId: '0xaa36a7' }])).toBeNull()
    expect(await failure(answer(e, DEV, SITE, 1, 'wallet_switchEthereumChain', [{ chainId: '0x1' }]))).toMatchObject({ code: CODE.unknownChain })
    expect(await answer(e, null, SITE, 1, 'eth_accounts', [])).toEqual([])
    expect(await failure(answer(e, null, SITE, 1, 'eth_requestAccounts', []))).toMatchObject({ code: 4100 })
  })

  it('transactions and messages wait for the member; what isn’t supported says so', async () => {
    const e = await env()
    const c = answer(e, DEV, SITE, 1, 'eth_requestAccounts', [])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    await connectSite(e.db, asks()[0], SAFE)
    await c
    const tx = answer(e, DEV, SITE, 1, 'eth_sendTransaction', [{ from: SAFE, to: OTHER, value: '0x2386f26fc10000', data: '0x' }])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    expect(asks()[0].want).toEqual({ kind: 'tx', call: { to: OTHER, value: 10n ** 16n, data: '0x' } })
    reject(asks()[0])
    expect(await failure(tx)).toEqual({ code: CODE.rejected, message: 'The user rejected the request.' })
    const msg = answer(e, DEV, SITE, 1, 'personal_sign', [toHex('hi'), SAFE])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    expect(asks()[0].want).toMatchObject({ kind: 'message', method: 'personal_sign', hash: hashMessage('hi') })
    asks()[0].done('0xsig')
    expect(await msg).toBe('0xsig')
    // a transaction from another account, or one that changes the Safe's owners: refused at once
    expect(await failure(answer(e, DEV, SITE, 1, 'eth_sendTransaction', [{ from: OTHER, to: OTHER }]))).toMatchObject({ code: CODE.params })
    expect(await failure(answer(e, DEV, SITE, 1, 'eth_sign', [SAFE, '0x00']))).toMatchObject({ code: CODE.unsupported })
    // EIP-5792's batch needs calls (lib/batch.ts)
    expect(await failure(answer(e, DEV, SITE, 1, 'wallet_sendCalls', [{ calls: [] }]))).toMatchObject({ code: CODE.params })
    expect(await failure(answer(e, DEV, SITE, 1, 'eth_signTransaction', [{}]))).toMatchObject({ code: CODE.unsupported })
    expect(asks()).toHaveLength(0)
  })

  it('a request refused before it waits is kept for the member until dismissed; the site gets the same refusal', async () => {
    const e = await env()
    const c = answer(e, DEV, SITE, 1, 'eth_requestAccounts', [])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    await connectSite(e.db, asks()[0], SAFE)
    await c
    const disable = encodeFunctionData({ abi: parseAbi(['function disableModule(address prevModule, address module)']), functionName: 'disableModule', args: ['0x0000000000000000000000000000000000000001', OTHER] })
    const removal = () => answer(e, DEV, SITE, 1, 'eth_sendTransaction', [{ from: SAFE, to: SAFE, data: disable }])
    expect(await failure(removal())).toEqual({
      code: CODE.rejected,
      message: 'the transaction calls the Safe itself (disableModule). A call to the Safe itself can change its owners, threshold, modules, guard or fallback handler: refused to a site or dapp',
    })
    expect(asks()).toHaveLength(0)
    expect(refusedAsks()).toMatchObject([{ origin: SITE, safe: SAFE, chain: 11155111, method: 'eth_sendTransaction', self: { where: 'the transaction', what: 'disableModule' }, code: CODE.rejected, count: 1 }])
    // the same again counts up; another one is kept too
    await failure(removal())
    expect(await failure(answer(e, DEV, SITE, 1, 'eth_sign', [SAFE, '0x00']))).toMatchObject({ code: CODE.unsupported })
    expect(refusedAsks().map((r) => [r.method, r.count, r.self?.what])).toEqual([
      ['eth_sendTransaction', 2, 'disableModule'],
      ['eth_sign', 1, undefined],
    ])
    // not kept: what doesn't ask the member, what the member rejects, a site not connected
    expect(await failure(answer(e, DEV, SITE, 1, 'eth_unknownMethod', []))).toMatchObject({ code: CODE.unsupported })
    const tx = answer(e, DEV, SITE, 1, 'eth_sendTransaction', [{ from: SAFE, to: OTHER, value: '0x1' }])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    reject(asks()[0])
    await failure(tx)
    expect(await failure(answer(e, DEV, 'https://other.example', 2, 'eth_sendTransaction', [{ to: SAFE, data: disable }]))).toMatchObject({ code: 4100 })
    expect(refusedAsks()).toHaveLength(2)
    // the member dismisses one
    dismissRefused(refusedAsks()[0].id)
    expect(refusedAsks().map((r) => r.method)).toEqual(['eth_sign'])
    // at most five are kept, the latest
    for (let i = 1; i <= 6; i++) await failure(answer(e, DEV, SITE, 1, 'eth_sendTransaction', [{ from: `0x${String(i).padStart(40, '0')}`, to: OTHER }]))
    expect(refusedAsks()).toHaveLength(5)
    expect(refusedAsks().at(-1)?.message).toContain('0x0000000000000000000000000000000000000006')
  })

  it('reads go to the member’s RPC as they are, errors and their data included', async () => {
    const e = await env()
    const sent: any[] = []
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      const q = JSON.parse(init.body)
      sent.push(q)
      if (q.method === 'eth_call') return new Response(JSON.stringify({ jsonrpc: '2.0', id: q.id, error: { code: 3, message: 'execution reverted', data: '0x08c379a0' } }))
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: q.id, result: '0x10' }))
    })
    expect(await answer(e, DEV, SITE, 1, 'eth_blockNumber', [])).toBe('0x10')
    expect(await failure(answer(e, DEV, SITE, 1, 'eth_call', [{ to: OTHER, data: '0x' }, 'latest']))).toEqual({ code: 3, message: 'execution reverted', data: '0x08c379a0' })
    expect(sent.map((q) => q.method)).toEqual(['eth_blockNumber', 'eth_call'])
    expect(sent[1].params).toEqual([{ to: OTHER, data: '0x' }, 'latest'])
  })
})

describe('the bar for a waiting request (#76, point 5)', () => {
  it('says what a request asks for', () => {
    expect(asksFor({ kind: 'connect' })).toBe('asks to connect')
    expect(asksFor({ kind: 'tx', call: { to: OTHER, value: 0n, data: '0x' } })).toBe('asks for a transaction')
    expect(asksFor({ kind: 'calls', calls: [{ to: OTHER, value: 0n, data: '0x' }] })).toBe('asks for a transaction')
    expect(asksFor({ kind: 'calls', calls: [{ to: OTHER, value: 0n, data: '0x' }, { to: SAFE, value: 0n, data: '0x' }] })).toBe('asks for 2 calls in one transaction')
  })

  it('opened from a screen, the panel goes back to that screen once the requests are answered', () => {
    const loc = { protocol: 'chrome-extension:', hash: '#/safe/11155111/0x7e3a/send' }
    ;(globalThis as any).location = loc
    // the member is filling the Send screen's form
    setBusyCheck(() => true)
    try {
      const one = enqueue({ origin: SITE, tabId: null }, null, { kind: 'connect' }).catch(() => {})
      // on a busy screen the panel stays: the bar says a site waits
      expect(loc.hash).toBe('#/safe/11155111/0x7e3a/send')
      openFrom(loc.hash)
      loc.hash = '#/dapp'
      asks()[0].fail(new RpcFail(CODE.rejected, 'no'))
      expect(loc.hash).toBe('#/safe/11155111/0x7e3a/send')
      return one
    } finally {
      setBusyCheck(() => false)
    }
  })

  it('on a screen where the member isn’t busy, the request opens by itself, and the panel comes back (#90)', () => {
    const at = `#/safe/11155111/${SAFE}`
    const loc = { protocol: 'chrome-extension:', hash: at }
    ;(globalThis as any).location = loc
    const one = enqueue({ origin: SITE, tabId: null }, null, { kind: 'connect' }).catch(() => {})
    expect(loc.hash).toBe('#/dapp')
    // a second one while the first is shown: the panel stays on the requests
    const two = enqueue({ origin: SITE, tabId: null }, null, { kind: 'connect' }).catch(() => {})
    asks()[0].fail(new RpcFail(CODE.rejected, 'no'))
    expect(loc.hash).toBe('#/dapp')
    asks()[0].fail(new RpcFail(CODE.rejected, 'no'))
    expect(loc.hash).toBe(at)
    return Promise.all([one, two])
  })

  it('opened by the request from the home, it goes back home', () => {
    const loc = { protocol: 'chrome-extension:', hash: '#/' }
    ;(globalThis as any).location = loc
    const one = enqueue({ origin: SITE, tabId: null }, null, { kind: 'connect' }).catch(() => {})
    expect(loc.hash).toBe('#/dapp')
    asks()[0].fail(new RpcFail(CODE.rejected, 'no'))
    expect(loc.hash).toBe('#/')
    return one
  })
})

describe('the answer, said in the panel (#79)', () => {
  const site = { origin: SITE, chain: 11155111, safe: SAFE, at: 0 }
  const call = { to: OTHER, value: 0n, data: '0x' as const }
  afterEach(() => leaveAnswer(true))

  it('from the home: the panel stays to say what the answer did, then goes to the request’s Safe, not the home', async () => {
    const loc = { protocol: 'chrome-extension:', hash: '#/' }
    ;(globalThis as any).location = loc
    const one = enqueue({ origin: SITE, tabId: null }, site, { kind: 'tx', call })
    expect(loc.hash).toBe('#/dapp')
    const a = asks()[0]
    noteAnswer(a, { kind: 'proposed', hash: '0x01', nonce: 3, slot: 0 })
    a.done('0x01')
    expect(await one).toBe('0x01')
    expect(asks()).toEqual([])
    expect(loc.hash).toBe('#/dapp')
    expect(lastAnswer()).toMatchObject({ origin: SITE, chain: 11155111, safe: SAFE, outcome: { kind: 'proposed', nonce: 3 } })
    expect(answerExit(lastAnswer()!)).toBe(`#/safe/11155111/${SAFE}`)
    leaveAnswer()
    expect(lastAnswer()).toBeNull()
    expect(loc.hash).toBe(`#/safe/11155111/${SAFE}`)
  })

  it('opened from a screen: back to that screen', async () => {
    const loc = { protocol: 'chrome-extension:', hash: '#/settings' }
    ;(globalThis as any).location = loc
    const one = enqueue({ origin: SITE, tabId: null }, site, { kind: 'tx', call })
    openFrom(loc.hash)
    loc.hash = '#/dapp'
    const a = asks()[0]
    noteAnswer(a, { kind: 'signed' })
    a.done('0x02')
    await one
    expect(loc.hash).toBe('#/dapp')
    expect(answerExit(lastAnswer()!)).toBe('#/settings')
    leaveAnswer()
    expect(loc.hash).toBe('#/settings')
  })

  it('opened from another Safe’s screen: to the Safe that answered; from its own Safe’s screen, back there (#87)', async () => {
    const elsewhere = `#/safe/11155111/${OTHER}/tx/0x${'ab'.repeat(32)}`
    const own = `#/safe/11155111/${SAFE.toLowerCase()}/tx/0x${'cd'.repeat(32)}`
    for (const [from, exit] of [
      [elsewhere, `#/safe/11155111/${SAFE}`],
      [`#/safe/1/${SAFE}`, `#/safe/11155111/${SAFE}`],
      [own, own],
    ]) {
      const loc = { protocol: 'chrome-extension:', hash: from }
      ;(globalThis as any).location = loc
      const one = enqueue({ origin: SITE, tabId: null }, site, { kind: 'tx', call })
      openFrom(loc.hash)
      loc.hash = '#/dapp'
      const a = asks()[0]
      noteAnswer(a, { kind: 'signed' })
      a.done('0x03')
      await one
      expect(answerExit(lastAnswer()!)).toBe(exit)
      leaveAnswer()
      expect(loc.hash).toBe(exit)
    }
  })

  it('kept over the next request; gone once the member answers or rejects that one, not when its site goes', async () => {
    const loc = { protocol: 'chrome-extension:', hash: '#/' }
    ;(globalThis as any).location = loc
    const one = enqueue({ origin: SITE, tabId: null }, site, { kind: 'tx', call })
    const two = enqueue({ origin: SITE, tabId: null }, site, { kind: 'tx', call }).catch((e) => e)
    const three = enqueue({ origin: SITE, tabId: null }, site, { kind: 'tx', call }).catch((e) => e)
    const [a, b, c] = asks()
    noteAnswer(a, { kind: 'batched', calls: 1 })
    a.done({ batched: true })
    await one
    expect(lastAnswer()?.id).toBe(a.id)
    // the third's site goes while the second is shown: the word stays
    c.fail(new RpcFail(4900, 'the tab closed'))
    await three
    expect(lastAnswer()?.id).toBe(a.id)
    // the member rejects the second (as reject does, without counting it against the site, which
    // would quiet it for the tests after this one): the word goes, and with none waiting the panel goes home
    b.fail(new RpcFail(CODE.rejected, 'the member rejected the request'))
    await two
    expect(lastAnswer()).toBeNull()
    expect(loc.hash).toBe('#/')
  })
})

describe('a rejection, said in the panel (#92)', () => {
  // a site of its own: rejections count against a site (lib/quiet.ts)
  const origin = 'https://rejected.example'
  const site = { origin, chain: 11155111, safe: SAFE, at: 0 }
  afterEach(() => leaveAnswer(true))

  it('a transaction or a signature rejected: the panel says so, and what the site was told; a connection rejected: back at once', async () => {
    const loc = { protocol: 'chrome-extension:', hash: '#/' }
    ;(globalThis as any).location = loc
    const one = enqueue({ origin, tabId: null }, site, { kind: 'tx', call: { to: OTHER, value: 0n, data: '0x' } }).catch((e) => e)
    reject(asks()[0])
    expect(await one).toMatchObject({ code: CODE.rejected })
    expect(loc.hash).toBe('#/dapp')
    expect(lastAnswer()).toMatchObject({ origin, outcome: { kind: 'rejected' } })
    leaveAnswer()
    expect(loc.hash).toBe(`#/safe/11155111/${SAFE}`)
    loc.hash = '#/'
    const two = enqueue({ origin, tabId: null }, null, { kind: 'connect' }).catch((e) => e)
    reject(asks()[0])
    expect(await two).toMatchObject({ code: CODE.rejected })
    expect(lastAnswer()).toBeNull()
    expect(loc.hash).toBe('#/')
  })
})

describe('the panel’s listener', () => {
  it('answers its own window’s top frames, with the browser’s origin', async () => {
    const e = await env()
    let listener: (m: unknown, sender: unknown, reply: (r: unknown) => void) => unknown = () => undefined
    const told: number[] = []
    ;(globalThis as any).location = { protocol: 'chrome-extension:', hash: '' }
    ;(globalThis as any).chrome = {
      runtime: { onMessage: { addListener: (f: any) => (listener = f), removeListener: () => {} } },
      tabs: {
        getCurrent: async () => undefined,
        query: async () => [{ id: 5 }, { id: 6 }],
        sendMessage: async (id: number, m: { type: string }) => {
          if (m.type === CHANGED) told.push(id)
        },
        onRemoved: { addListener: () => {}, removeListener: () => {} },
        onUpdated: { addListener: () => {}, removeListener: () => {} },
      },
      windows: { getCurrent: async () => ({ id: 1 }) },
    }
    const stop = await startDapps(e, () => DEV)
    // a panel that opens tells the pages
    await vi.waitFor(() => expect(told).toEqual([5, 6]))
    const ask = (sender: object) =>
      new Promise((ok) => {
        const kept = listener({ type: DAPP, method: 'eth_chainId', params: [] }, sender, ok)
        if (kept !== true) ok('not answered here')
      })
    expect(await ask({ tab: { id: 5, windowId: 1 }, frameId: 0, origin: SITE })).toEqual({ result: '0xaa36a7' })
    expect(await ask({ tab: { id: 9, windowId: 2 }, frameId: 0, origin: SITE })).toBe('not answered here')
    expect(await ask({ tab: { id: 5, windowId: 1 }, frameId: 3, origin: SITE })).toBe('not answered here')
    expect(await ask({ frameId: 0, origin: SITE })).toBe('not answered here')
    // the origin is the browser's, from the sender
    const pending = new Promise((ok) => listener({ type: DAPP, method: 'eth_requestAccounts' }, { tab: { id: 5, windowId: 1 }, frameId: 0, url: `${SITE}/swap?x=1` }, ok))
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    expect(asks()[0].origin).toBe(SITE)
    // the panel closing tells the page
    stop()
    expect(await pending).toEqual({ error: { code: 4900, message: 'Winterlock’s side panel closed' } })
  })
})
