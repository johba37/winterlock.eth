// A chain for unit tests (#62): Safes, AdminOwners, code at the canonical addresses the app checks,
// blocks, logs and transactions, answering the JSON-RPC methods the app asks (eth_chainId,
// eth_blockNumber, eth_call, eth_getCode, eth_getStorageAt, eth_getBalance, eth_getLogs,
// eth_getTransactionByHash, eth_getBlockByNumber). A test sets one up in a few lines and reaches it
// two ways:
//   - `ctx()`: a Ctx over a viem custom transport, for code that takes one;
//   - `rpcUrl`, answered through `stubNetwork` (fetch): the app's own client (chain.ts, ctxFor and
//     its monotonic client) reads it as it reads a node, for the flows that make their own Ctx.
//     The URL is new for each stand-in, so ctxFor's cache never hands one test's chain to another.
//
// What it models, and how:
//   - a Safe (addSafe): owners, threshold, nonce, version, modules, guard, module guard, fallback
//     handler, approved hashes; getTransactionHash is EIP-712's SafeTx hash, computed here with
//     viem, not the core's; the storage slots the app reads (threshold, nonce, guard, handler,
//     module guard) follow from these fields;
//   - an AdminOwner (addAdminOwner): its code is the ERC-1167 proxy to the core's OWNER_CODE, so the
//     app recognizes it; storage words 0 to 7 and each tree's word are written from the fields as
//     AdminOwner keeps them (core admin_owner.rs: word 0 the admin key's verifier and the counter,
//     word 1 the key, words 2s and 2s + 1 slot s, a tree's word at 2^255 + 2^8 * safe + slot); its
//     isValidSignature (both forms Safe asks) accepts a transaction signature whose WOTS signature
//     and path give an enrolled tree's root, for that tree's slot while the slot's setting is the
//     tree's: the core's verification (admin_tree_signature_use), not the Solidity contract;
//   - code at the canonical addresses: MultiSendCallOnly v1.4.1 (its real code, from the signer's
//     vectors), Safe's v1.4.1 proxy factory (its proxyCreationCode answered), Safe's
//     CompatibilityFallbackHandler v1.4.1's address (stand-in code: its code hash isn't the real
//     one, so a test of putting the handler back mocks DEFAULT_HANDLER, as safe-undo.test.ts does);
//   - blocks: `mine()` moves the head on; a read at an older block sees the state as it was then;
//     a read past the head is refused as a node does ("header not found");
//   - logs and transactions: added by the test, or by `execute`, which uses a Safe's nonce as an
//     execution does (ExecutionSuccess, the transaction's input).
// Faults: `fail` makes a method (or some of its calls) fail, `intercept` answers in place of the
// stand-in (wrong data), `down` makes the RPC URL unreachable. `asked` lists every request.

import { readFileSync } from 'node:fs'
import {
  type Address,
  BaseError,
  type Hex,
  type PublicClient,
  bytesToHex,
  concat,
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  getAddress,
  hashTypedData,
  hexToBytes,
  isAddressEqual,
  keccak256,
  numberToHex,
  padHex,
  parseAbi,
  toBytes,
  toHex,
  zeroAddress,
} from 'viem'
import { vi } from 'vitest'
import { type Ctx, adminOwnerProxy } from '../src/lib/chain'
import { chainById } from '../src/lib/chains'
import type { Core } from '../src/lib/keylog'
import { MULTISEND, type SafeTx, execCalldata } from '../src/lib/safe'
import { SLOTS } from '../src/lib/safe-settings'
import { PROXY_CREATION_CODE, SAFE_141 } from '../src/lib/solo'

// --- the network: fetch, answered by stand-ins ---

/** Something on the network a stand-in answers: a chain's RPC URL, a relayer, a queue. */
export interface Endpoint {
  handles(url: string): boolean
  handle(url: string, init?: RequestInit): Promise<Response>
}

const urlOf = (u: string | URL | Request) => (typeof u === 'string' ? u : u instanceof URL ? u.href : u.url)

/** Answers the app's fetch with `endpoints`, the first that handles a URL; any other URL throws.
 * Stubbed with vi.stubGlobal: the test's afterEach(() => vi.unstubAllGlobals()) undoes it. Returns
 * the URLs asked, in order. */
export function stubNetwork(...endpoints: Endpoint[]): { asked: string[] } {
  const asked: string[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = urlOf(input)
    asked.push(url)
    const e = endpoints.find((x) => x.handles(url))
    if (!e) throw new Error(`unexpected fetch ${url}`)
    return e.handle(url, init)
  })
  return { asked }
}

/** A JSON answer. */
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)), { status, headers: { 'content-type': 'application/json', ...headers } })

// --- errors as a node gives them ---

/** A JSON-RPC error: a revert is code 3. A viem BaseError whose details are its message: viem passes
 * an unknown code's BaseError through as it is, and wraps a known code's (-32000, say) keeping the
 * details in its message, as it does a node's error over HTTP. */
export class RpcError extends BaseError {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: Hex,
  ) {
    super(message, { name: 'RpcError', details: message } as never)
  }
}

export const revert = (data: Hex = '0x') => new RpcError(3, 'execution reverted', data)

// --- what the chain holds ---

export interface KeyWord {
  verifier: Address
  key: Hex
}

/** A Safe's state, as the stand-in's Safe answers it. */
export interface SafeSpec {
  address: Address
  owners: Address[]
  threshold: number
  nonce: number
  version: string
  modules: Address[]
  guard: Address
  moduleGuard: Address
  fallbackHandler: Address
  /** approvedHashes: `${owner}:${hash}`, lower case */
  approved: string[]
  balance: bigint
}

/** A tree an AdminOwner holds for (safe, slot): its word's fields. `root` may be longer than the
 * 24 bytes the word keeps (a TreeRecord's root): the word takes its first 24. */
export interface TreeSpec {
  safe: Address
  slot: number
  root: Hex
  setting: number
  start: number
  height: number
}

/** An AdminOwner's state, as its storage words and isValidSignature answer it. */
export interface OwnerSpec {
  address: Address
  admin: KeyWord
  /** admin operations applied */
  counter: number
  /** slots 1 to 3 (index 0 unused): the key and the operation that set it, or null */
  slots: ((KeyWord & { setting: number }) | null)[]
  trees: TreeSpec[]
}

export interface LogSpec {
  address: Address
  topics: Hex[]
  data: Hex
  blockNumber: bigint
  transactionHash: Hex
  logIndex: number
}

export interface TxSpec {
  hash: Hex
  from: Address
  to: Address | null
  input: Hex
  value: bigint
  blockNumber: bigint
}

interface State {
  code: Map<string, Hex>
  balances: Map<string, bigint>
  /** raw words a test wrote, over what the fields give */
  storage: Map<string, Map<string, Hex>>
  safes: Map<string, SafeSpec>
  owners: Map<string, OwnerSpec>
}

/** A contract a test writes in JavaScript: its answer to a call's data. */
export type CallHandler = (data: Hex, from: Address | undefined, chain: ChainStandIn) => Hex | Promise<Hex>

/** Answers a request in place of the stand-in, or undefined to leave it to the stand-in. */
export type Intercept = (method: string, params: any[]) => unknown | Promise<unknown>

const lower = (a: string) => a.toLowerCase()
const word = (n: bigint | number) => numberToHex(BigInt(n), { size: 32 })
const bytesN = (n: bigint | number, size: number) => numberToHex(BigInt(n), { size })
const addressWord = (a: Address) => padHex(a, { size: 32 })

const SAFE_TX_TYPES = {
  SafeTx: [
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'data', type: 'bytes' },
    { name: 'operation', type: 'uint8' },
    { name: 'safeTxGas', type: 'uint256' },
    { name: 'baseGas', type: 'uint256' },
    { name: 'gasPrice', type: 'uint256' },
    { name: 'gasToken', type: 'address' },
    { name: 'refundReceiver', type: 'address' },
    { name: 'nonce', type: 'uint256' },
  ],
} as const

/** A SafeTx's hash as a Safe of v1.3.0 or later computes it (EIP-712), computed with viem. */
export function safeTxHashOf(chainId: number, safe: Address, tx: SafeTx): Hex {
  return hashTypedData({ domain: { chainId, verifyingContract: safe }, types: SAFE_TX_TYPES, primaryType: 'SafeTx', message: tx })
}

const SAFE_READS = parseAbi([
  'function nonce() view returns (uint256)',
  'function getThreshold() view returns (uint256)',
  'function getOwners() view returns (address[])',
  'function isOwner(address owner) view returns (bool)',
  'function VERSION() view returns (string)',
  'function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)',
  'function domainSeparator() view returns (bytes32)',
  'function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)',
  'function approvedHashes(address owner, bytes32 hash) view returns (uint256)',
])
const IS_VALID = parseAbi(['function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)'])
const IS_VALID_DATA = parseAbi(['function isValidSignature(bytes data, bytes signature) view returns (bytes4)'])
const FACTORY = parseAbi(['function proxyCreationCode() pure returns (bytes)'])
const MAGIC_HASH = '0x1626ba7e'
const MAGIC_DATA = '0x20c13b0b'
const SENTINEL: Address = '0x0000000000000000000000000000000000000001'
export const EXECUTION_SUCCESS = keccak256(toBytes('ExecutionSuccess(bytes32,uint256)'))

/** SafeProxy v1.4.1's runtime code: the part of the factory's proxyCreationCode it deploys. */
export const SAFE_PROXY_CODE: Hex = bytesToHex(hexToBytes(PROXY_CREATION_CODE).slice(0x119, 0x119 + 0xab))
/** MultiSendCallOnly v1.4.1's runtime code at its canonical address (Sourcify, the signer's vectors). */
export const MULTISEND_CODE = JSON.parse(readFileSync(new URL('../../signer/tests/vectors/safe_libs_canonical.json', import.meta.url), 'utf8')).MultiSendCallOnly as Hex
/** Code that stands for a contract the stand-in doesn't model (its hash is no real contract's). */
export const SOME_CODE: Hex = '0x6080604052348015600f57600080fd5b50'

let made = 0

export interface ChainOptions {
  /** the chain's id (Sepolia's by default: the app's chain list must know it) */
  chainId?: number
  /** the core, for an AdminOwner's code and its signature check */
  core?: Core
  /** the head block at the start */
  head?: bigint
  /** put code at the canonical addresses (true by default) */
  canonical?: boolean
}

export class ChainStandIn implements Endpoint {
  readonly id: number
  readonly rpcUrl: string
  /** every request, in order */
  readonly asked: { method: string; params: any[] }[] = []
  /** the RPC URL doesn't answer at all (fetch fails) */
  down = false
  /** eth_getLogs refuses a range of more blocks than this, as a free RPC tier does */
  maxLogRange?: bigint
  /** eth_getLogs refuses a range that ends past this block ("not synced that far") */
  logsUpTo?: bigint

  head: bigint
  private readonly genesis: bigint
  private state: State = { code: new Map(), balances: new Map(), storage: new Map(), safes: new Map(), owners: new Map() }
  private readonly history = new Map<bigint, State>()
  private readonly contracts = new Map<string, CallHandler>()
  private readonly ownerChecks = new Map<string, (hash: Hex, signature: Hex) => boolean | undefined | Promise<boolean | undefined>>()
  private readonly intercepts: Intercept[] = []
  readonly logs: LogSpec[] = []
  readonly txs = new Map<string, TxSpec>()
  private ownerCode?: Promise<Hex>

  constructor(private readonly o: ChainOptions = {}) {
    this.id = o.chainId ?? 11155111
    chainById(this.id)
    this.rpcUrl = `http://rpc-${++made}.chain-stand-in.test`
    this.head = o.head ?? 100n
    this.genesis = BigInt(Math.floor(Date.now() / 1000)) - 12n * this.head
    if (o.canonical !== false) {
      this.setCode(MULTISEND.address, MULTISEND_CODE)
      this.setCode(SAFE_141.factory, SOME_CODE)
      this.setContract(SAFE_141.factory, (data) => {
        decodeFunctionData({ abi: FACTORY, data })
        return encodeFunctionResult({ abi: FACTORY, functionName: 'proxyCreationCode', result: PROXY_CREATION_CODE })
      })
      this.setCode(SAFE_141.fallbackHandler, SOME_CODE)
      this.setCode(SAFE_141.singletonL2, SOME_CODE)
    }
  }

  // --- set up ---

  /** A Safe; the fields not given are a fresh v1.4.1 Safe's (Safe's fallback handler, no module,
   * no guard). Returns the live record: change its fields to change the Safe from this block on. */
  addSafe(s: Partial<SafeSpec> & { owners: Address[] }): SafeSpec {
    const spec: SafeSpec = {
      address: getAddress(s.address ?? toHex(crypto.getRandomValues(new Uint8Array(20)))),
      threshold: 1,
      nonce: 0,
      version: '1.4.1',
      modules: [],
      guard: zeroAddress,
      moduleGuard: zeroAddress,
      fallbackHandler: SAFE_141.fallbackHandler,
      approved: [],
      balance: 0n,
      ...s,
      owners: s.owners.map((a) => getAddress(a)),
    }
    this.state.safes.set(lower(spec.address), spec)
    return spec
  }

  /** The Safe at `address`, live (this block's). */
  safe(address: Address): SafeSpec {
    const s = this.state.safes.get(lower(address))
    if (!s) throw new Error(`no Safe at ${address} in this stand-in`)
    return s
  }

  /** An AdminOwner at `address` (any address: its code is the proxy to the core's OWNER_CODE).
   * `slots` by slot number. Returns the live record. */
  addAdminOwner(o: { address: Address; admin?: KeyWord; counter: number; slots?: { [slot: number]: (KeyWord & { setting: number }) | null }; trees?: TreeSpec[] }): OwnerSpec {
    if (!this.o.core) throw new Error('an AdminOwner needs the core (ChainOptions.core)')
    const slots: OwnerSpec['slots'] = [null, null, null, null]
    for (const [k, v] of Object.entries(o.slots ?? {})) slots[Number(k)] = v
    const spec: OwnerSpec = {
      address: getAddress(o.address),
      admin: o.admin ?? { verifier: getAddress(`0x${'a1'.repeat(20)}`), key: `0x${'a2'.repeat(32)}` },
      counter: o.counter,
      slots,
      trees: (o.trees ?? []).map((t) => ({ ...t, safe: getAddress(t.safe) })),
    }
    this.state.owners.set(lower(spec.address), spec)
    return spec
  }

  /** The AdminOwner at `address`, live. */
  owner(address: Address): OwnerSpec {
    const s = this.state.owners.get(lower(address))
    if (!s) throw new Error(`no AdminOwner at ${address} in this stand-in`)
    return s
  }

  /** In place of the owner's own signature check: true or false, or undefined to leave it to it. */
  ownerCheck(address: Address, f: (hash: Hex, signature: Hex) => boolean | undefined | Promise<boolean | undefined>) {
    this.ownerChecks.set(lower(address), f)
  }

  setCode(address: Address, code: Hex) {
    this.state.code.set(lower(address), code)
  }

  setBalance(address: Address, wei: bigint) {
    const s = this.state.safes.get(lower(address))
    if (s) s.balance = wei
    else this.state.balances.set(lower(address), wei)
  }

  /** A raw storage word, over what a Safe's or an owner's fields give. */
  setStorage(address: Address, slot: Hex | bigint, value: Hex) {
    const k = lower(address)
    const m = this.state.storage.get(k) ?? new Map<string, Hex>()
    m.set(typeof slot === 'bigint' ? word(slot) : lower(padHex(slot, { size: 32 })), padHex(value, { size: 32 }))
    this.state.storage.set(k, m)
  }

  /** A contract written in JavaScript at `address` (not kept per block). */
  setContract(address: Address, call: CallHandler) {
    this.contracts.set(lower(address), call)
    if (!this.state.code.has(lower(address))) this.setCode(address, SOME_CODE)
  }

  // --- faults ---

  /** Answers requests in place of the stand-in while `f` gives something other than undefined;
   * `f` may throw an RpcError. Returns a function that takes it away. */
  intercept(f: Intercept): () => void {
    this.intercepts.push(f)
    return () => this.intercepts.splice(this.intercepts.indexOf(f), 1)
  }

  /** `method` fails (those of its calls `when` picks), with `message`. */
  fail(method: string, message = 'the stand-in fails this', when: (params: any[]) => boolean = () => true): () => void {
    return this.intercept((m, p) => {
      if (m === method && when(p)) throw new RpcError(-32050, message)
      return undefined
    })
  }

  // --- blocks ---

  /** Moves the head on by `n` blocks: the state so far is what reads at the blocks before see. */
  mine(n = 1): bigint {
    const snap = structuredClone(this.state)
    for (let i = 0n; i < BigInt(n); i++) this.history.set(this.head + i, snap)
    this.head += BigInt(n)
    return this.head
  }

  timestampOf(block: bigint): bigint {
    return this.genesis + 12n * block
  }

  private blockOf(tag: unknown): bigint {
    if (tag === undefined || tag === null || tag === 'latest' || tag === 'pending' || tag === 'safe' || tag === 'finalized') return this.head
    if (tag === 'earliest') return 0n
    if (typeof tag === 'object' && tag && 'blockNumber' in tag) return BigInt((tag as { blockNumber: Hex }).blockNumber)
    return BigInt(tag as Hex)
  }

  /** The state at `tag`; a block past the head is refused as a node refuses it. */
  private at(tag: unknown): State {
    const b = this.blockOf(tag)
    if (b > this.head) throw new RpcError(-32000, 'header not found')
    if (b === this.head) return this.state
    const h = this.history.get(b)
    if (h) return h
    // before the first block mined: the state as the stand-in was set up
    const first = [...this.history.keys()].sort((x, y) => (x < y ? -1 : 1))[0]
    return first !== undefined ? this.history.get(first)! : this.state
  }

  // --- executions, logs, transactions ---

  addLog(l: Omit<LogSpec, 'logIndex' | 'blockNumber'> & { logIndex?: number; blockNumber?: bigint }): LogSpec {
    const log = { ...l, blockNumber: l.blockNumber ?? this.head, logIndex: l.logIndex ?? this.logs.length }
    this.logs.push(log)
    return log
  }

  addTransaction(t: Partial<TxSpec> & { to: Address | null; input: Hex }): TxSpec {
    const tx: TxSpec = { hash: toHex(crypto.getRandomValues(new Uint8Array(32))), from: getAddress(`0x${'e0'.repeat(20)}`), value: 0n, blockNumber: this.head, ...t }
    this.txs.set(lower(tx.hash), tx)
    return tx
  }

  /** An execution of `tx` on the Safe in a new block, as execTransaction does it: the nonce used,
   * ExecutionSuccess logged, the transaction's input with `signatures`. The signatures aren't
   * checked. Returns the chain transaction's hash. */
  execute(safe: Address, tx: SafeTx, signatures: Hex): Hex {
    const s = this.safe(safe)
    if (BigInt(s.nonce) !== tx.nonce) throw new Error(`the Safe is at nonce ${s.nonce}, not ${tx.nonce}`)
    this.mine()
    s.nonce++
    const t = this.addTransaction({ to: s.address, input: execCalldata(tx, signatures) })
    this.addLog({ address: s.address, topics: [EXECUTION_SUCCESS, safeTxHashOf(this.id, s.address, tx)], data: word(0), transactionHash: t.hash })
    return t.hash
  }

  // --- reads ---

  private codeOf(st: State, a: string): Hex {
    const k = lower(a)
    if (st.code.has(k)) return st.code.get(k)!
    if (st.safes.has(k)) return SAFE_PROXY_CODE
    return '0x'
  }

  private async codeAt(st: State, a: string): Promise<Hex> {
    if (st.owners.has(lower(a)) && !st.code.has(lower(a))) {
      this.ownerCode ??= this.o.core!.call<{ code: Uint8Array }>('adminContracts').then((c) => adminOwnerProxy(bytesToHex(c.code)))
      return this.ownerCode
    }
    return this.codeOf(st, a)
  }

  /** The storage words a Safe's or an owner's fields give. */
  private derived(st: State, a: string): Map<string, Hex> {
    const m = new Map<string, Hex>()
    const s = st.safes.get(lower(a))
    if (s) {
      m.set(word(4), word(s.threshold))
      m.set(word(5), word(s.nonce))
      m.set(lower(SLOTS.guard), addressWord(s.guard))
      m.set(lower(SLOTS.fallbackHandler), addressWord(s.fallbackHandler))
      m.set(lower(SLOTS.moduleGuard), addressWord(s.moduleGuard))
    }
    const o = st.owners.get(lower(a))
    if (o) for (const [k, v] of ownerWords(o)) m.set(k, v)
    return m
  }

  private storageAt(st: State, a: string, slot: Hex): Hex {
    const k = lower(padHex(slot, { size: 32 }))
    return st.storage.get(lower(a))?.get(k) ?? this.derived(st, a).get(k) ?? word(0)
  }

  /** eth_call's answer: a revert throws (RpcError, code 3). */
  async call(to: Address, data: Hex, tag?: unknown, from?: Address): Promise<Hex> {
    const st = this.at(tag)
    const k = lower(to)
    const js = this.contracts.get(k)
    if (js) return js(data, from, this)
    const safe = st.safes.get(k)
    if (safe) return this.safeCall(safe, data)
    const owner = st.owners.get(k)
    if (owner) return this.ownerCall(owner, data)
    // a call to an account without code succeeds and gives nothing
    if (this.codeOf(st, k) === '0x') return '0x'
    throw revert()
  }

  private safeCall(s: SafeSpec, data: Hex): Hex {
    let d
    try {
      d = decodeFunctionData({ abi: SAFE_READS, data })
    } catch {
      throw revert()
    }
    const r = (result: unknown) => encodeFunctionResult({ abi: SAFE_READS, functionName: d.functionName, result } as never)
    switch (d.functionName) {
      case 'nonce':
        return r(BigInt(s.nonce))
      case 'getThreshold':
        return r(BigInt(s.threshold))
      case 'getOwners':
        return r(s.owners)
      case 'isOwner':
        return r(s.owners.some((o) => isAddressEqual(o, d.args[0])))
      case 'VERSION':
        return r(s.version)
      case 'domainSeparator':
        return r(keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }], [keccak256(toBytes('EIP712Domain(uint256 chainId,address verifyingContract)')), BigInt(this.id), s.address])))
      case 'getTransactionHash': {
        const [to, value, txData, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, nonce] = d.args
        return r(safeTxHashOf(this.id, s.address, { to, value, data: txData, operation: operation as 0 | 1, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, nonce }))
      }
      case 'getModulesPaginated': {
        const [start, size] = d.args
        const from = isAddressEqual(start, SENTINEL) ? 0 : s.modules.findIndex((m) => isAddressEqual(m, start)) + 1
        const page = s.modules.slice(from, from + Number(size))
        const next = from + page.length < s.modules.length ? page[page.length - 1] : SENTINEL
        return r([page, next])
      }
      case 'approvedHashes':
        return r(s.approved.includes(`${lower(d.args[0])}:${lower(d.args[1])}`) ? 1n : 0n)
    }
    throw revert()
  }

  private async ownerCall(o: OwnerSpec, data: Hex): Promise<Hex> {
    const selector = data.slice(0, 10)
    let hash: Hex
    let signature: Hex
    let magic: Hex
    try {
      if (selector === MAGIC_HASH) {
        ;[hash, signature] = decodeFunctionData({ abi: IS_VALID, data }).args
        magic = MAGIC_HASH
      } else if (selector === MAGIC_DATA) {
        const [d, sig] = decodeFunctionData({ abi: IS_VALID_DATA, data }).args
        // Safe passes the 66 bytes it hashes: 0x1901, its domain separator, the SafeTx's struct hash
        if (hexToBytes(d).length !== 66) throw revert()
        hash = keccak256(d)
        signature = sig
        magic = MAGIC_DATA
      } else throw revert()
    } catch {
      throw revert()
    }
    if (!(await this.accepts(o, hash, signature))) throw revert()
    return padHex(magic, { size: 32, dir: 'right' })
  }

  /** Whether the owner takes `signature` (its signature data) for `hash`, at this block. */
  async accepts(o: OwnerSpec, hash: Hex, signature: Hex): Promise<boolean> {
    const own = await this.ownerChecks.get(lower(o.address))?.(hash, signature)
    if (own !== undefined) return own
    for (const t of o.trees) {
      const s = o.slots[t.slot]
      if (!s || s.setting !== t.setting) continue
      const use = await this.o.core!.call<{ hash: Uint8Array } | null>('adminTreeSignatureUse', {
        data: hexToBytes(signature),
        chain: this.id,
        owner: hexToBytes(o.address),
        safe: hexToBytes(t.safe),
        slot: t.slot,
        setting: t.setting,
        start: t.start,
        height: t.height,
        root: hexToBytes(t.root).slice(0, 24),
      })
      if (use && lower(toHex(use.hash)) === lower(hash)) return true
    }
    return false
  }

  /** The Safe at `address` as it is now, if there is one. */
  safeNow(address: Address): SafeSpec | undefined {
    return this.state.safes.get(lower(address))
  }

  /** The AdminOwner at `address` as it is now, if there is one. */
  ownerNow(address: Address): OwnerSpec | undefined {
    return this.state.owners.get(lower(address))
  }

  private getLogs(filter: { address?: Address | Address[]; topics?: (Hex | Hex[] | null)[]; fromBlock?: Hex; toBlock?: Hex; blockHash?: Hex }): unknown[] {
    const from = this.blockOf(filter.fromBlock ?? 'latest')
    const to = this.blockOf(filter.toBlock ?? 'latest')
    if (this.maxLogRange !== undefined && to - from + 1n > this.maxLogRange) throw new RpcError(-32005, 'range too large')
    if (this.logsUpTo !== undefined && to > this.logsUpTo) throw new RpcError(-32000, 'not synced that far')
    const addrs = filter.address === undefined ? null : (Array.isArray(filter.address) ? filter.address : [filter.address]).map(lower)
    return this.logs
      .filter((l) => l.blockNumber >= from && l.blockNumber <= to && l.blockNumber <= this.head)
      .filter((l) => !addrs || addrs.includes(lower(l.address)))
      .filter((l) =>
        (filter.topics ?? []).every((t, i) => t === null || (Array.isArray(t) ? t.map(lower).includes(lower(l.topics[i] ?? '')) : lower(t) === lower(l.topics[i] ?? ''))),
      )
      .map((l) => ({
        address: l.address,
        topics: l.topics,
        data: l.data,
        blockNumber: toHex(l.blockNumber),
        blockHash: this.blockHash(l.blockNumber),
        transactionHash: l.transactionHash,
        transactionIndex: '0x0',
        logIndex: toHex(l.logIndex),
        removed: false,
      }))
  }

  private blockHash(b: bigint): Hex {
    return keccak256(concat([toHex(this.rpcUrl), word(b)]))
  }

  private block(b: bigint) {
    if (b > this.head) return null
    const zero = '0x0'
    return {
      number: toHex(b),
      hash: this.blockHash(b),
      parentHash: b > 0n ? this.blockHash(b - 1n) : word(0),
      timestamp: toHex(this.timestampOf(b)),
      nonce: '0x0000000000000000',
      difficulty: zero,
      gasLimit: toHex(30_000_000n),
      gasUsed: zero,
      miner: zeroAddress,
      extraData: '0x',
      logsBloom: `0x${'00'.repeat(256)}`,
      transactionsRoot: word(0),
      stateRoot: word(0),
      receiptsRoot: word(0),
      sha3Uncles: word(0),
      size: zero,
      baseFeePerGas: toHex(1_000_000_000n),
      transactions: [],
      uncles: [],
    }
  }

  private transaction(h: Hex) {
    const t = this.txs.get(lower(h))
    if (!t || t.blockNumber > this.head) return null
    return {
      hash: t.hash,
      from: t.from,
      to: t.to,
      input: t.input,
      value: toHex(t.value),
      nonce: '0x0',
      gas: toHex(1_000_000n),
      gasPrice: toHex(1_000_000_000n),
      blockNumber: toHex(t.blockNumber),
      blockHash: this.blockHash(t.blockNumber),
      transactionIndex: '0x0',
      type: '0x0',
      chainId: toHex(this.id),
      v: '0x1b',
      r: word(1),
      s: word(1),
    }
  }

  // --- the JSON-RPC methods ---

  /** One request, as an EIP-1193 provider takes it. */
  async request({ method, params = [] }: { method: string; params?: any }): Promise<unknown> {
    const p = (Array.isArray(params) ? params : [params]) as any[]
    this.asked.push({ method, params: p })
    for (const f of [...this.intercepts]) {
      const r = await f(method, p)
      if (r !== undefined) return r
    }
    switch (method) {
      case 'eth_chainId':
        return toHex(this.id)
      case 'net_version':
        return String(this.id)
      case 'eth_blockNumber':
        return toHex(this.head)
      case 'eth_getCode':
        return this.codeAt(this.at(p[1]), p[0])
      case 'eth_getStorageAt':
        return this.storageAt(this.at(p[2]), p[0], p[1])
      case 'eth_getBalance': {
        const st = this.at(p[1])
        return toHex(st.safes.get(lower(p[0]))?.balance ?? st.balances.get(lower(p[0])) ?? 0n)
      }
      case 'eth_getTransactionCount':
        this.at(p[1])
        return '0x0'
      case 'eth_call': {
        const c = p[0] as { to: Address; data?: Hex; input?: Hex; from?: Address }
        return this.call(c.to, c.data ?? c.input ?? '0x', p[1], c.from)
      }
      case 'eth_getLogs':
        return this.getLogs(p[0])
      case 'eth_getTransactionByHash':
        return this.transaction(p[0])
      case 'eth_getBlockByNumber':
        return this.block(this.blockOf(p[0]))
    }
    throw new RpcError(-32601, `the method ${method} does not exist/is not available`)
  }

  /** A Ctx over a viem custom transport, for code that takes one (not the app's monotonic client). */
  ctx(): Ctx {
    const client = createPublicClient({ transport: custom({ request: (q: { method: string; params?: unknown }) => this.request(q as never) }, { retryCount: 0 }) }) as PublicClient
    return { chain: chainById(this.id), rpcUrl: this.rpcUrl, client }
  }

  /** The methods asked, in order. */
  methods(): string[] {
    return this.asked.map((a) => a.method)
  }

  // --- the RPC URL, through fetch ---

  handles(url: string): boolean {
    return url.replace(/\/$/, '') === this.rpcUrl
  }

  async handle(_url: string, init?: RequestInit): Promise<Response> {
    if (this.down) throw new TypeError('fetch failed')
    const body = JSON.parse(String(init?.body))
    const one = async (q: { id: number; method: string; params?: unknown[] }) => {
      try {
        return { jsonrpc: '2.0', id: q.id, result: (await this.request(q)) ?? null }
      } catch (e) {
        if (e instanceof RpcError) return { jsonrpc: '2.0', id: q.id, error: { code: e.code, message: e.shortMessage, ...(e.data ? { data: e.data } : {}) } }
        throw e
      }
    }
    return json(Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body))
  }
}

/** An AdminOwner's storage words, as its fields give them (core admin_owner.rs). */
export function ownerWords(o: OwnerSpec): Map<string, Hex> {
  const m = new Map<string, Hex>()
  const keyWord = (k: KeyWord, low: number) => concat([k.verifier, bytesN(0, 9), bytesN(low, 3)])
  m.set(word(0), keyWord(o.admin, o.counter))
  m.set(word(1), padHex(o.admin.key, { size: 32 }))
  for (let s = 1; s <= 3; s++) {
    const slot = o.slots[s]
    m.set(word(2 * s), slot ? keyWord(slot, slot.setting) : word(0))
    m.set(word(2 * s + 1), slot ? padHex(slot.key, { size: 32 }) : word(0))
  }
  for (const t of o.trees) {
    const key = lower(concat(['0x80', bytesN(0, 10), t.safe, bytesN(t.slot, 1)]))
    m.set(key, concat([bytesToHex(hexToBytes(t.root).slice(0, 24)), bytesN(t.setting, 3), bytesN(t.start, 4), bytesN(t.height, 1)]))
  }
  return m
}
