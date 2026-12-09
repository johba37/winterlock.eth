// A local chain for the relayer's tests: anvil with the combined owner's contracts at their pinned
// addresses and a Safe v1.4.1 release (app/e2e/local_chain.py), Safe's SimulateTxAccessor, a
// 6-decimal test token in USDC's place, and members whose owners sign with the app's own core
// (its WebAssembly, app/src/wasm: `npm run wasm` in app/ builds it).
//
// Needs Foundry's anvil, Safe v1.4.1's build (contracts/setup.sh; SAFE_141_BUILD names another) and
// the signer's virtualenv (WINTERLOCK_PYTHON names its python).

import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  padHex,
  parseAbi,
  toHex,
  zeroAddress,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import * as admin from '../../app/src/wasm/admin.js'
import * as wasm from '../../app/src/wasm/core.js'
import { TEST_TOKEN_CODE } from '../../app/e2e/test-token.ts'
import { ERC20_ABI, SAFE_ABI, type SafeTx, encodeForCore, execCalldata, pack } from '../../app/src/lib/safe.ts'
import { SIMULATOR_141 } from '../src/config.ts'

const here = dirname(fileURLToPath(import.meta.url))
export const REPO = resolve(here, '../..')

wasm.initSync({ module: readFileSync(resolve(REPO, 'app/src/wasm/core_bg.wasm')) })

/** anvil's default accounts 0 to 2 (public test keys, local chains only) */
export const ANVIL_KEYS = [
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3f09f4c02c4d6f8d',
] as const

const SAFE_141_BUILD = process.env.SAFE_141_BUILD ?? resolve(REPO, 'contracts/lib/safe-smart-account-v1.4.1/build/forge-out')

const FACTORY_ABI = parseAbi(['function deployAndEnroll(address verifier, bytes32 key, address safe, bytes32 root, uint8 height, uint64 start, bytes signature) returns (address owner)'])
const PROXY_FACTORY_ABI = parseAbi(['function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address proxy)', 'event ProxyCreation(address indexed proxy, address singleton)'])
const SETUP_ABI = parseAbi(['function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)'])

function foundryTool(name: string): string {
  const p = resolve(homedir(), '.foundry/bin', name)
  return existsSync(p) ? p : name
}

async function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const a = s.address()
      s.close(() => (a && typeof a === 'object' ? ok(a.port) : fail(new Error('no port'))))
    })
  })
}

export interface Contracts {
  ownerFactory: Address
  keyVerifier: Address
  singleton: Address
  proxyFactory: Address
  fallbackHandler: Address
  simulator: Address
  token: Address
}

/** Sepolia's contracts: Safe v1.4.1's canonical deployments (safe-deployments), the combined owner's
 * pinned factory and key verifier (core/src/combined.rs), and Circle's USDC. */
export const SEPOLIA: Contracts = {
  ownerFactory: '0xAac3ef1FA8e9F5bCd2Ec9B781A40688dbE2eC9c9',
  keyVerifier: '0x065259C4799A415065184B1e4d622517859A2adf',
  singleton: '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762',
  proxyFactory: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67',
  fallbackHandler: '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99',
  simulator: '0x3d4BA2E0884aa488718476ca2FB8Efc291A46199',
  token: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
}

export class LocalChain {
  readonly url: string
  readonly client: PublicClient
  readonly wallets: WalletClient[]
  contracts!: Contracts
  private constructor(
    url: string,
    private readonly proc: ChildProcess | null,
    keys: readonly Hex[] = ANVIL_KEYS,
  ) {
    this.url = url
    this.client = createPublicClient({ transport: http(this.url, { timeout: 60_000 }) }) as PublicClient
    this.wallets = keys.map((k) => createWalletClient({ transport: http(this.url, { timeout: 60_000 }), account: privateKeyToAccount(k) }))
  }

  /** A real chain (Sepolia) at `url`, with `key`'s funded account as the deployer: nothing is spawned
   * or written directly, and every transaction costs real (test) ETH. */
  static live(url: string, key: Hex): LocalChain {
    const c = new LocalChain(url, null, [key])
    c.contracts = { ...SEPOLIA }
    return c
  }

  get live(): boolean {
    return this.proc === null
  }

  /** A fresh anvil with the contracts deployed. */
  static async start(): Promise<LocalChain> {
    const c = await LocalChain.spawn([])
    await c.deploy()
    return c
  }

  /** anvil on a fork of Sepolia at `url`, on mainnet's rules (Osaka): the real Safe v1.4.1 release,
   * the pinned owner contracts as deployed there, and Circle's USDC as the token. */
  static async fork(url: string, hardfork = process.env.RELAYER_FORK_HARDFORK ?? 'osaka'): Promise<LocalChain> {
    const c = await LocalChain.spawn(['--fork-url', url, '--hardfork', hardfork])
    c.contracts = { ...SEPOLIA }
    return c
  }

  private static async spawn(args: string[]): Promise<LocalChain> {
    const port = await freePort()
    const proc = spawn(foundryTool('anvil'), ['--port', String(port), '--silent', ...args], { stdio: 'ignore' })
    const c = new LocalChain(`http://127.0.0.1:${port}`, proc)
    for (let i = 0; ; i++) {
      try {
        await c.client.getChainId()
        return c
      } catch (e) {
        if (i > 300) {
          proc.kill()
          throw e
        }
        await new Promise((r) => setTimeout(r, 100))
      }
    }
  }

  stop() {
    this.proc?.kill()
  }

  get deployer(): WalletClient {
    return this.wallets[0]
  }

  async send(w: WalletClient, to: Address, data: Hex = '0x', value = 0n): Promise<Hex> {
    const hash = await w.sendTransaction({ account: w.account!, chain: null, to, data, value })
    const r = await this.client.waitForTransactionReceipt({ hash })
    if (r.status !== 'success') throw new Error(`transaction ${hash} reverted`)
    return hash
  }

  async create(w: WalletClient, code: Hex): Promise<Address> {
    const hash = await w.sendTransaction({ account: w.account!, chain: null, data: code, to: null } as never)
    const r = await this.client.waitForTransactionReceipt({ hash })
    if (!r.contractAddress) throw new Error('deployment failed')
    return getAddress(r.contractAddress)
  }

  private async deploy() {
    const python = process.env.WINTERLOCK_PYTHON ?? resolve(REPO, 'signer/.venv/bin/python')
    if (!existsSync(python)) throw new Error(`no Python signer virtualenv at ${python}: set WINTERLOCK_PYTHON`)
    const r = spawnSync(python, ['-I', resolve(REPO, 'app/e2e/local_chain.py'), this.url], { encoding: 'utf8', timeout: 600_000, env: { ...process.env, SAFE_141_BUILD } })
    if (r.status !== 0) throw new Error(`local_chain.py exited ${r.status}: ${r.stderr}`)
    const out = JSON.parse(r.stdout.trim().split('\n').at(-1)!)
    this.contracts = {
      ownerFactory: getAddress(out.factory),
      keyVerifier: getAddress(out.keyVerifier),
      singleton: getAddress(out.safe.singleton),
      proxyFactory: getAddress(out.safe.factory),
      fallbackHandler: getAddress(out.safe.fallback_handler),
      simulator: await this.simulator(),
      token: await this.create(this.deployer, TEST_TOKEN_CODE),
    }
  }

  /** Safe's SimulateTxAccessor, which local_chain.py puts at its canonical address. */
  private async simulator(): Promise<Address> {
    const { codeHash } = JSON.parse(readFileSync(resolve(REPO, 'app/e2e/simulate_tx_accessor.json'), 'utf8'))
    const code = await this.client.getCode({ address: SIMULATOR_141 })
    if (!code || keccak256(code) !== codeHash) throw new Error('local_chain.py didn’t put Safe’s SimulateTxAccessor in place')
    return SIMULATOR_141
  }

  /** A Safe v1.4.1 (SafeL2) of `owners` and `threshold`. */
  async safe(owners: Address[], threshold: number, salt = BigInt(Date.now())): Promise<Address> {
    const c = this.contracts
    const setup = encodeFunctionData({ abi: SETUP_ABI, functionName: 'setup', args: [owners, BigInt(threshold), zeroAddress, '0x', c.fallbackHandler, zeroAddress, 0n, zeroAddress] })
    const { result } = await this.client.simulateContract({ account: this.deployer.account!, address: c.proxyFactory, abi: PROXY_FACTORY_ABI, functionName: 'createProxyWithNonce', args: [c.singleton, setup, salt] })
    await this.send(this.deployer, c.proxyFactory, encodeFunctionData({ abi: PROXY_FACTORY_ABI, functionName: 'createProxyWithNonce', args: [c.singleton, setup, salt] }))
    return getAddress(result)
  }

  /** Gives `to` `amount` of the token: the deployer sends it (the test token's deployer, or on a real
   * chain the funded account); on a fork, the token's balance mapping is written directly (its slot
   * found by trying). */
  async tokens(to: Address, amount: bigint) {
    if (this.live || this.contracts.token !== SEPOLIA.token) {
      await this.send(this.deployer, this.contracts.token, encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [to, amount] }))
      return
    }
    const want = (await this.tokenBalance(to)) + amount
    for (let slot = 0n; slot < 20n; slot++) {
      const key = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [to, slot]))
      const before = await this.client.getStorageAt({ address: this.contracts.token, slot: key })
      await this.client.request({ method: 'anvil_setStorageAt' as never, params: [this.contracts.token, key, padHex(toHex(want), { size: 32 })] as never })
      if ((await this.tokenBalance(to)) === want) return
      await this.client.request({ method: 'anvil_setStorageAt' as never, params: [this.contracts.token, key, before ?? padHex('0x0', { size: 32 })] as never })
    }
    throw new Error('the token’s balance slot was not found')
  }

  async tokenBalance(of: Address): Promise<bigint> {
    return this.client.readContract({ address: this.contracts.token, abi: ERC20_ABI, functionName: 'balanceOf', args: [of] })
  }

  async nonce(safe: Address): Promise<bigint> {
    return this.client.readContract({ address: safe, abi: SAFE_ABI, functionName: 'nonce' })
  }

  /** Mines a block whose base fee is `wei`. */
  async baseFee(wei: bigint) {
    await this.client.request({ method: 'anvil_setNextBlockBaseFeePerGas' as never, params: [toHex(wei)] as never })
    await this.client.request({ method: 'evm_mine' as never, params: [] as never })
  }

  /** execTransaction sent by `w`, as anyone could. */
  async execute(w: WalletClient, safe: Address, tx: SafeTx, signatures: Hex): Promise<Hex> {
    return this.send(w, safe, execCalldata(tx, signatures))
  }
}

const bytes = (h: Hex) => Uint8Array.from(Buffer.from(h.slice(2), 'hex'))

function build(b: { done(): number; total(): number; step(n: number): number; finish(): any }) {
  while (b.done() < b.total()) b.step(64)
  return b.finish()
}

/**
 * A member: a main key (leanSphincs-f, from a phrase's seed), its combined owner, and per Safe a key
 * tree of the main key (device 0) enrolled by the owner factory's deployAndEnroll. Signs as the app
 * does: the core picks the one-time key from the uses so far and signs only a recorded use.
 */
export class Member {
  readonly seed: Uint8Array
  readonly key: Hex
  readonly owner: Address
  private readonly main: any
  private trees = new Map<string, { root: Uint8Array; cache: Uint8Array; salt: Uint8Array; start: number; height: number; uses: Uint8Array[] }>()

  constructor(seed = crypto.getRandomValues(new Uint8Array(32))) {
    this.seed = seed
    this.main = build(wasm.KeyBuilder.member(seed))
    this.key = toHex(this.main.public_key())
    this.owner = getAddress(toHex(this.main.owner()))
  }

  /** Builds and enrols a key tree for `safe` (the first creates the owner), sent by the deployer. The
   * app's trees are of height 10 (flows.ts, TREE_HEIGHT), which the quote assumes. */
  async enrol(chain: LocalChain, safe: Address, height = 4, start = 0) {
    const chainId = BigInt(await chain.client.getChainId())
    const salt = crypto.getRandomValues(new Uint8Array(32))
    const tb = new wasm.TreeBuilder(this.seed, chainId, bytes(this.owner), bytes(safe), 0, 0, BigInt(start), salt, height)
    const cache = build(tb) as Uint8Array
    const root = wasm.tree_root(cache)
    const signature = this.main.certify_tree(chainId, bytes(this.owner), bytes(safe), 0, 0, root, height, BigInt(start)) as Uint8Array
    const data = encodeFunctionData({
      abi: FACTORY_ABI,
      functionName: 'deployAndEnroll',
      args: [chain.contracts.keyVerifier, this.key, safe, padHex(toHex(root), { size: 32, dir: 'right' }), height, BigInt(start), toHex(signature)],
    })
    await chain.send(chain.deployer, chain.contracts.ownerFactory, data)
    this.trees.set(safe.toLowerCase(), { root, cache, salt, start, height, uses: [] })
  }

  /** The owner's signature data for `tx` of `safe`. */
  sign(chainId: number, safe: Address, tx: SafeTx): Uint8Array {
    const t = this.trees.get(safe.toLowerCase())
    if (!t) throw new Error('no key tree for that Safe')
    const enc = encodeForCore(tx)
    const hash = wasm.safe_tx_hash(BigInt(chainId), bytes(safe), enc)
    const all = () => Uint8Array.from(t.uses.flatMap((u) => [...u]))
    const pick = wasm.pick_use(BigInt(chainId), bytes(safe), t.root, BigInt(t.start), t.height, tx.nonce, hash, all())
    if (pick[1] === 0) {
      const use = new Uint8Array(40)
      use.set(pick.slice(2, 10), 0)
      use.set(hash, 8)
      t.uses.push(use)
    }
    return wasm.sign_transaction(this.seed, BigInt(chainId), bytes(this.owner), bytes(safe), 0, 0, BigInt(t.start), t.salt, t.cache, all(), enc)
  }
}

/** Safe's signatures blob of these members' signatures of `tx`. */
export function signatures(chainId: number, safe: Address, tx: SafeTx, members: Member[]): Hex {
  return pack(members.map((m) => ({ owner: m.owner, data: m.sign(chainId, safe, tx), contract: true })))
}

/**
 * A member of the redesigned owner (AdminOwner): an admin key from a 12-word seed, held by the
 * phone (android/testtool's `phone` example: cargo build --release -p winterlock-admin-tool
 * --example phone), and this browser's device key in slot 1, put there by operation 1. Per Safe a
 * key tree of the device key, which it enrols itself. Signs as the app does.
 */
export class AdminMember {
  static readonly PHONE = resolve(REPO, 'target/release/examples/phone')
  static available = () => existsSync(AdminMember.PHONE) && existsSync(resolve(REPO, 'app/src/wasm/admin_bg.wasm'))

  readonly slot = 1
  /** the operation that puts the device key in its slot: the owner's first */
  readonly setting = 1
  readonly adminSeed = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex')
  readonly deviceSeed = crypto.getRandomValues(new Uint8Array(32))
  readonly firstAdmin: { verifier: Address; key: Hex }
  readonly owner: Address
  readonly deviceKey: Hex
  private readonly kept: Uint8Array
  private trees = new Map<string, { root: Uint8Array; cache: Uint8Array; salt: Uint8Array; start: number; height: number; uses: Uint8Array[] }>()

  constructor() {
    adminWasm()
    const read = JSON.parse(admin.readAdminKey(this.phone('setup')[0]))
    if (!read.ownerMatches) throw new Error('the phone’s owner doesn’t follow from its key')
    this.firstAdmin = { verifier: getAddress(read.verifier), key: read.key }
    this.owner = getAddress(read.owner)
    const k = build(wasm.KeyBuilder.device(this.deviceSeed))
    this.deviceKey = toHex(k.public_key())
    this.kept = k.kept_leaves()
  }

  /** The phone: `setup`, or `sign` with a request on stdin. The seed goes in the environment. */
  private phone(what: 'setup' | 'sign', input = ''): string[] {
    const out = spawnSync(AdminMember.PHONE, [what], { env: { PATH: process.env.PATH, ADMIN_SEED: this.adminSeed }, input, encoding: 'utf8' })
    if (out.status !== 0) throw new Error(`the phone exited ${out.status}: ${out.stderr}`)
    return out.stdout.trim().split('\n')
  }

  /** Operation 1, signed on the phone: slot 1 holds the device key. */
  setSlotCall(): Hex {
    return this.operationCall(1, this.slot, this.deviceKey)
  }

  /** Operation `number`, signed on the phone: slot `slot` holds `key`. */
  operationCall(number: number, slot: number, key: Hex): Hex {
    const verifierF = toHex(wasm.admin_contracts().slice(20))
    const request = admin.makeRequest(this.owner, String(number), 'set', slot, verifierF, key, false)
    const answer = new admin.Answer()
    for (const part of this.phone('sign', request)) if (JSON.parse(answer.take(part)).done) break
    return JSON.parse(answer.call()).call
  }

  /** A new key tree for `safe` and its enroll call, signed by the device key. The member signs with
   * the last tree made: one made after the enrolled one is never enrolled. */
  enrollCall(chainId: number, safe: Address, height = 4, start = 0): Hex {
    const salt = crypto.getRandomValues(new Uint8Array(32))
    const tb = wasm.TreeBuilder.admin(this.deviceSeed, BigInt(chainId), bytes(this.owner), bytes(safe), this.slot, this.setting, BigInt(start), salt, height)
    const cache = build(tb) as Uint8Array
    const root = wasm.tree_root(cache)
    const key = wasm.StatelessKey.device_from_cache(this.deviceSeed, this.kept, bytes(this.deviceKey))
    const call = key.admin_enroll_call(BigInt(chainId), bytes(this.owner), bytes(safe), this.slot, this.setting, root, height, BigInt(start))
    this.trees.set(safe.toLowerCase(), { root, cache, salt, start, height, uses: [] })
    return toHex(call)
  }

  /** What the app asks the relayer for: the owner's first setup for `safe`. */
  setupRequest(chainId: number, safe: Address, height = 4) {
    return { chainId, safe, firstAdmin: this.firstAdmin, operations: [this.setSlotCall()], enroll: this.enrollCall(chainId, safe, height) }
  }

  /** The owner's signature data for `tx` of `safe`. */
  sign(chainId: number, safe: Address, tx: SafeTx): Uint8Array {
    const t = this.trees.get(safe.toLowerCase())
    if (!t) throw new Error('no key tree for that Safe')
    const enc = encodeForCore(tx)
    const hash = wasm.safe_tx_hash(BigInt(chainId), bytes(safe), enc)
    const all = () => Uint8Array.from(t.uses.flatMap((u) => [...u]))
    const pick = wasm.pick_use(BigInt(chainId), bytes(safe), t.root, BigInt(t.start), t.height, tx.nonce, hash, all())
    if (pick[1] === 0) {
      const use = new Uint8Array(40)
      use.set(pick.slice(2, 10), 0)
      use.set(hash, 8)
      t.uses.push(use)
    }
    return wasm.admin_sign_transaction(this.deviceSeed, BigInt(chainId), bytes(this.owner), bytes(safe), this.slot, this.setting, BigInt(t.start), t.salt, t.cache, all(), enc)
  }
}

let adminLoaded = false
function adminWasm() {
  if (!adminLoaded) admin.initSync({ module: readFileSync(resolve(REPO, 'app/src/wasm/admin_bg.wasm')) })
  adminLoaded = true
}
