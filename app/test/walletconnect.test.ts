// WalletConnect's dapps in the app (lib/walletconnect.ts) against a stand-in WalletKit, in Node: a
// dapp that doesn't offer Sepolia is refused, connecting waits for the member, who picks the Safe; a
// request waits in the same queue as a site's and gets the member's answer; and a request the member
// approved before the page closed is never asked again: the dapp gets the kept answer, or an error.

import { type Address, toHex } from 'viem'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { freshDb } from './helpers'

const SAFE = '0x7e3ad4Cd7d0f546c22aA19635066cfA859fD12c1' as Address
const CHAIN = 'eip155:11155111'
const TOPIC = 'a'.repeat(64)
const DAPP = { name: 'A dapp', url: 'https://dapp.example', description: '', icons: [] }

/** WalletKit as far as the app uses it: what the app answered is kept for the test. */
class FakeKit {
  handlers: Record<string, (x: any) => void> = {}
  sessions: Record<string, any> = {}
  proposals: Record<number, any> = {}
  requests: any[] = []
  answers: { topic: string; response: any }[] = []
  approved: any[] = []
  rejected: { id: number; reason: { code: number; message: string } }[] = []
  on(e: string, f: (x: any) => void) {
    this.handlers[e] = f
  }
  getActiveSessions() {
    return this.sessions
  }
  getPendingSessionProposals() {
    return this.proposals
  }
  getPendingSessionRequests() {
    return this.requests
  }
  async respondSessionRequest(a: { topic: string; response: any }) {
    this.answers.push(a)
    this.requests = this.requests.filter((r) => r.id !== a.response.id)
  }
  async approveSession(a: { id: number; namespaces: any; sessionProperties: Record<string, string> }) {
    this.approved.push(a)
    const p = this.proposals[a.id]
    delete this.proposals[a.id]
    this.sessions[TOPIC] = { topic: TOPIC, namespaces: a.namespaces, sessionProperties: a.sessionProperties, peer: { metadata: p.proposer.metadata }, expiry: 1 }
  }
  async rejectSession(a: { id: number; reason: { code: number; message: string } }) {
    this.rejected.push(a)
    delete this.proposals[a.id]
  }
  async pair() {}
  async disconnectSession() {}
  /** A session for SAFE on Sepolia. */
  connected() {
    this.sessions[TOPIC] = { topic: TOPIC, namespaces: { eip155: { chains: [CHAIN], accounts: [`${CHAIN}:${SAFE}`], methods: [], events: [] } }, peer: { metadata: DAPP }, expiry: 1 }
  }
  request(id: number, method: string, params: unknown[], chainId = CHAIN) {
    return { id, topic: TOPIC, params: { request: { method, params }, chainId } }
  }
}

let kit: FakeKit
vi.mock('@reown/walletkit', () => ({ WalletKit: { init: async () => kit } }))
vi.mock('@walletconnect/core', () => ({
  Core: class {
    eventClient = {}
    verify = {}
    echoClient = {}
  },
}))

let fakeLocks = false

/** Web Locks for one page: another page holds WalletConnect's until `release`. */
function otherPageHolds() {
  fakeLocks = true
  let release = () => {}
  const locks = {
    request: (name: string, opts: { ifAvailable?: boolean }, cb: (l: unknown) => unknown) =>
      opts.ifAvailable
        ? Promise.resolve(cb(null))
        : new Promise(() => {
            release = () => void cb({ name })
          }),
  }
  vi.stubGlobal('navigator', { locks })
  return () => release()
}

async function load() {
  vi.resetModules()
  vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', 'test-project')
  // each test is a page of its own: no Web Lock held by an earlier one
  if (!fakeLocks) vi.stubGlobal('navigator', {})
  const dx = await import('../src/lib/dapp-ext')
  const wc = await import('../src/lib/walletconnect')
  const st = await import('../src/lib/wc-state')
  const db = await import('../src/lib/db')
  const env = { db: (await freshDb()).db } as any
  return { dx, wc, st, db, env }
}

const until = async (f: () => boolean) => {
  for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5))
  expect(f()).toBe(true)
}

beforeEach(() => {
  kit = new FakeKit()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  fakeLocks = false
})

describe('one page at a time', () => {
  it('waits while another page runs it, and takes over once that page closes', async () => {
    const release = otherPageHolds()
    const { wc, st, env } = await load()
    kit.connected()
    await wc.start(env)
    expect(st.wcState().status).toBe('elsewhere')
    expect(kit.handlers.session_request).toBeUndefined()
    await expect(wc.pair(`wc:${'b'.repeat(64)}@2?relay-protocol=irn&symKey=${'c'.repeat(64)}`)).rejects.toThrow(wc.ELSEWHERE)
    release()
    await until(() => st.wcState().status === 'on')
    expect(st.wcState().sessions).toHaveLength(1)
  })
})

describe('connecting', () => {
  it('refuses a dapp that doesn’t offer Sepolia at once, and says so', async () => {
    const { dx, wc, st, env } = await load()
    await wc.start(env)
    kit.handlers.session_proposal({ id: 7, params: { id: 7, proposer: { metadata: DAPP }, optionalNamespaces: { eip155: { chains: ['eip155:1'], methods: ['eth_sendTransaction'], events: [] } } } })
    expect(kit.rejected).toEqual([{ id: 7, reason: { code: 5100, message: expect.stringContaining('chain 11155111') } }])
    expect(dx.asks()).toEqual([])
    expect(st.wcState().log[0].text).toMatch(/^Refused to connect/)
  })

  it('waits for the member, who picks the Safe the dapp sees', async () => {
    const { dx, wc, st, db, env } = await load()
    await wc.start(env)
    const params = { id: 8, proposer: { metadata: DAPP }, optionalNamespaces: { eip155: { chains: [CHAIN], methods: ['eth_sendTransaction', 'wallet_sendCalls', 'eth_call'], events: ['accountsChanged'] } } }
    kit.proposals[8] = params
    kit.handlers.session_proposal({ id: 8, params })
    const [a] = dx.asks()
    expect(a).toMatchObject({ origin: 'https://dapp.example', tabId: null, site: null, want: { kind: 'connect' }, via: { name: 'A dapp', url: 'https://dapp.example', id: 8 } })
    await dx.connectSite(env.db, a, SAFE)
    expect(dx.asks()).toEqual([])
    const ns = kit.approved[0].namespaces.eip155
    expect(ns.accounts).toEqual([`${CHAIN}:${SAFE}`])
    // batches aren't offered: the panel refuses them
    expect(ns.methods).toEqual(['eth_call', 'eth_sendTransaction', 'eth_signTypedData_v4', 'personal_sign', 'wallet_switchEthereumChain'])
    expect(st.wcState().sessions).toMatchObject([{ topic: TOPIC, chain: 11155111, safe: SAFE, dapp: { name: 'A dapp' } }])
    expect(await db.setting(env.db, 'wc:on')).toBe(true)
    // the tab sites stay as they were
    expect(await dx.sites(env.db)).toEqual([])
  })

  it('restores only the approved chain even when the dapp required another chain too', async () => {
    const { dx, wc, st, env } = await load()
    const { chainById } = await import('../src/lib/chains')
    chainById(421614).enabled = true
    await wc.start(env)
    const params = { id: 8, proposer: { metadata: DAPP }, requiredNamespaces: { eip155: { chains: ['eip155:1', 'eip155:421614'] } }, optionalNamespaces: { eip155: { chains: [CHAIN] } } }
    kit.proposals[8] = params
    kit.handlers.session_proposal({ id: 8, params })
    const [a] = dx.asks()
    expect(dx.connectionChain(a)).toBe(421614)
    await dx.connectSite(env.db, a, SAFE)
    expect(st.wcState().sessions).toMatchObject([{ chain: 421614, safe: SAFE }])
    const reopened = await load()
    await reopened.wc.start(reopened.env)
    expect(reopened.st.wcState().sessions).toEqual([])
  })

  it('tells the dapp no when the member rejects', async () => {
    const { dx, wc, env } = await load()
    await wc.start(env)
    const params = { id: 9, proposer: { metadata: DAPP }, requiredNamespaces: { eip155: { chains: [CHAIN], methods: [], events: [] } } }
    kit.proposals[9] = params
    kit.handlers.session_proposal({ id: 9, params })
    dx.reject(dx.asks()[0])
    await until(() => kit.rejected.length === 1)
    expect(kit.rejected[0]).toEqual({ id: 9, reason: { code: 5000, message: 'User rejected.' } })
  })
})

describe('requests', () => {
  it('answers reads and the chain itself, and refuses another chain', async () => {
    const { wc, env } = await load()
    kit.connected()
    await wc.start(env)
    kit.handlers.session_request(kit.request(1, 'eth_chainId', []))
    kit.handlers.session_request(kit.request(2, 'eth_accounts', []))
    kit.handlers.session_request(kit.request(3, 'eth_chainId', [], 'eip155:1'))
    kit.handlers.session_request(kit.request(4, 'wallet_sendCalls', [{ calls: [] }]))
    await until(() => kit.answers.length === 4)
    const by = (id: number) => kit.answers.find((x) => x.response.id === id)!.response
    expect(by(1).result).toBe(toHex(11155111))
    expect(by(2).result).toEqual([SAFE])
    expect(by(3).error.code).toBe(5100)
    expect(by(4).error.code).toBe(4200)
  })

  it('puts a message in the member’s queue and gives the dapp what the member signed', async () => {
    const { dx, wc, db, env } = await load()
    kit.connected()
    await wc.start(env)
    kit.requests.push(kit.request(5, 'personal_sign', [toHex('hello'), SAFE]))
    kit.handlers.session_request(kit.requests[0])
    await until(() => dx.asks().length === 1)
    const a = dx.asks()[0]
    expect(a).toMatchObject({ tabId: null, site: { chain: 11155111, safe: SAFE }, want: { kind: 'message', method: 'personal_sign', view: { text: 'hello' } }, via: { topic: TOPIC, id: 5 } })
    await dx.begin(a)
    expect(await db.setting(env.db, 'wc:started')).toEqual({ '5': {} })
    a.done('0x1234')
    await until(() => kit.answers.length === 1)
    expect(kit.answers[0]).toEqual({ topic: TOPIC, response: { id: 5, jsonrpc: '2.0', result: '0x1234' } })
    await new Promise((r) => setTimeout(r, 20))
    expect(await db.setting(env.db, 'wc:started')).toEqual({})
  })

  it('drops a request the member hasn’t approved when the dapp stops waiting, not one being signed', async () => {
    const { dx, wc, env } = await load()
    kit.connected()
    await wc.start(env)
    kit.handlers.session_request(kit.request(10, 'personal_sign', [toHex('one'), SAFE]))
    kit.handlers.session_request(kit.request(11, 'personal_sign', [toHex('two'), SAFE]))
    await until(() => dx.asks().length === 2)
    await dx.begin(dx.asks()[1])
    kit.handlers.session_request_expire({ id: 10 })
    kit.handlers.session_request_expire({ id: 11 })
    await until(() => dx.asks().length === 1)
    expect(dx.asks()[0].via?.id).toBe(11)
  })

  it('never asks again for a request approved before the page closed', async () => {
    const { dx, wc, db, env } = await load()
    kit.connected()
    // the page closed while 12 was being signed, and after 13 was answered but before the dapp had it
    await db.putSetting(env.db, 'wc:started', { '12': {}, '13': { out: { result: '0xabcd' } }, '99': {} })
    kit.requests.push(kit.request(12, 'personal_sign', [toHex('again?'), SAFE]), kit.request(13, 'eth_sendTransaction', [{ from: SAFE, to: SAFE, value: '0x1' }]))
    await wc.start(env)
    await until(() => kit.answers.length === 2)
    const by = (id: number) => kit.answers.find((x) => x.response.id === id)!.response
    expect(by(12).error).toMatchObject({ code: -32000, message: expect.stringContaining('closed while this request was being signed') })
    expect(by(13).result).toBe('0xabcd')
    expect(dx.asks()).toEqual([])
    await new Promise((r) => setTimeout(r, 20))
    // 99 is no longer at the relay: forgotten with the others
    expect(await db.setting(env.db, 'wc:started')).toEqual({})
  })

  it('forgets a session’s waiting requests when the dapp disconnects', async () => {
    const { dx, wc, st, env } = await load()
    kit.connected()
    await wc.start(env)
    kit.handlers.session_request(kit.request(14, 'personal_sign', [toHex('bye'), SAFE]))
    await until(() => dx.asks().length === 1)
    delete kit.sessions[TOPIC]
    kit.handlers.session_delete({ topic: TOPIC })
    await until(() => kit.answers.length === 1)
    expect(kit.answers[0].response.error).toEqual({ code: 4900, message: 'the dapp disconnected' })
    expect(st.wcState().sessions).toEqual([])
    expect(st.wcState().log[0].text).toBe('The dapp disconnected.')
  })
})
