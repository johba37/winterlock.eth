// The browser specs' copy of Sepolia, without the network (#57): an anvil state (--dump-state, then
// --load-state in local.ts) with Sepolia's chain id and, at Sepolia's addresses, what the specs and
// the relayer's build use there:
//   - Winterlock's verifiers, deployed through the deterministic deployment proxy from their pinned
//     creation code (signer/winterlock_signer/contracts.json), as local_chain.py deploys them; and
//     AdminOwner's code at the address the core pins, from the bytes its proof is about
//     (formal/owner-evm/AdminOwner.runtime.hex; AdminOwner has no constructor);
//   - Safe's v1.4.1 release, Multicall3, Permit2, WETH and Circle's USDC, as copied once from
//     Sepolia (sepolia-copy.json, written by sepolia-copy.ts): byte for byte, since the app and the
//     relayer check Safe's code by its hash and derive Safes' addresses from it;
//   - Safe's SimulateTxAccessor (simulate_tx_accessor.json);
//   - a stand-in for Chainlink's ETH/USD feed (below): a fixed price, updated at the block's time.
// Spends nothing and reads nothing from the network.
//
// Rebuilt when one of its inputs changes (this file and the files above, anvil's version), so it
// doesn't drift from the contracts; Playwright's global setup and LocalChain.fork call ensureState.
// By hand: `npm run e2e:state` (node e2e/sepolia-state.ts) in app/.

import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { type Address, type Hex, concat, createPublicClient, createWalletClient, getAddress, getContractAddress, http, keccak256, toHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../..')
const ANVIL = process.env.ANVIL ?? join(homedir(), '.foundry/bin/anvil')
/** where the state is kept: git-ignored, one per checkout */
export const STATE = join(here, '.state', 'sepolia.json')
// anvil's first default account: a public test key, local chains only
const ANVIL_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const DEPLOYER = getAddress('0x4e59b44847b379578588920cA78FbF26c0B4956C')
/** the D6 WOTS verifier, whose address AdminOwner's code pins (local_chain.py) */
const WOTS_VERIFIER_D6 = getAddress('0xE26788f72565bFf28a5Cc7a34a82585203E8e6d2')
/** Chainlink's ETH/USD feed on Sepolia, which the relayer reads (its config.ts) */
const ETH_USD_FEED = getAddress('0x694AA1769357215DE4FAC081bf1f309aDC325306')

// The feed's stand-in, built from this source with solc 0.8.28 (optimizer on, 200 runs, evm
// prague, no metadata hash); its runtime code:
//
// // SPDX-License-Identifier: MIT
// pragma solidity 0.8.28;
//
// // A stand-in for Chainlink's ETH/USD feed on Sepolia, for the app's local runs: a fixed price,
// // updated at the block's time, so the relayer's age check passes however old the saved state is.
// contract EthUsdFeed {
//     int256 public constant PRICE = 3000e8;
//     uint8 public constant decimals = 8;
//     string public constant description = "ETH / USD (stand-in)";
//     uint256 public constant version = 4;
//
//     function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
//         return (1, PRICE, block.timestamp, block.timestamp, 1);
//     }
//
//     function latestAnswer() external pure returns (int256) {
//         return PRICE;
//     }
// }
const FEED_CODE: Hex =
  '0x608060405234801561000f575f5ffd5b5060043610610060575f3560e01c8063313ce5671461006457806350d25bcd1461008357806354fd4d50146100985780637284e416146100a05780638d859f3e146100e0578063feaf968c146100ec575b5f5ffd5b61006c600881565b60405160ff90911681526020015b60405180910390f35b6445d964b8005b60405190815260200161007a565b61008a600481565b6100d360405180604001604052806014815260200173455448202f2055534420287374616e642d696e2960601b81525081565b60405161007a919061011f565b61008a6445d964b80081565b6040805160018082526445d964b8006020830152429282018390526060820192909252608081019190915260a00161007a565b602081525f82518060208401528060208501604085015e5f604082850101526040601f19601f8301168401019150509291505056fea164736f6c634300081c000a'

const INPUTS = {
  copy: join(here, 'sepolia-copy.json'),
  simulator: join(here, 'simulate_tx_accessor.json'),
  pinned: join(repo, 'signer/winterlock_signer/contracts.json'),
  adminOwner: join(repo, 'formal/owner-evm/AdminOwner.runtime.hex'),
  core: join(repo, 'app/src/wasm/core_bg.wasm'),
  self: fileURLToPath(import.meta.url),
}

interface Copied {
  name: string
  address: Address
  codeHash: Hex
  code: Hex
  storage: Record<Hex, Hex>
}
interface Copy {
  block: { number: number; baseFee: string; gasLimit: string }
  contracts: Copied[]
  /** Winterlock's contracts as on Sepolia, to compare with what the repository builds */
  built: { name: string; address: Address; codeHash: Hex }[]
}

/** The block of the copy: the state starts there, with its base fee and gas limit. */
const copy = (): Copy => JSON.parse(readFileSync(INPUTS.copy, 'utf8'))

/** anvil's options for this chain, when the state is built and when it is loaded: Sepolia's chain
 * id and its block's base fee and gas limit, on Osaka (mainnet's rules, as LocalChain.fork). */
export function anvilArgs(): string[] {
  const b = copy().block
  return ['--chain-id', '11155111', '--hardfork', 'osaka', '--base-fee', BigInt(b.baseFee).toString(), '--gas-limit', BigInt(b.gasLimit).toString(), '--silent']
}

function inputsHash(): string {
  const h = createHash('sha256')
  for (const [k, f] of Object.entries(INPUTS)) h.update(`${k}\0`).update(readFileSync(f)).update('\0')
  h.update(execFileSync(ANVIL, ['--version'], { encoding: 'utf8' }))
  return h.digest('hex')
}

/** The state's file, built first if it is missing or its inputs changed. */
export async function ensureState(): Promise<string> {
  const want = inputsHash()
  const mark = `${STATE}.inputs`
  if (existsSync(STATE) && existsSync(mark) && readFileSync(mark, 'utf8') === want) return STATE
  await buildState(STATE)
  writeFileSync(mark, want)
  return STATE
}

function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port
      s.close(() => res(p))
    })
  })
}

function exited(p: ChildProcess): Promise<number | null> {
  return new Promise((res) => (p.exitCode !== null ? res(p.exitCode) : p.once('exit', (c) => res(c))))
}

/** Builds the state into `out` (replaced whole once written). */
export async function buildState(out = STATE) {
  const c = copy()
  mkdirSync(dirname(out), { recursive: true })
  const tmp = `${out}.${process.pid}.tmp`
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const proc = spawn(ANVIL, ['--port', String(port), '--number', String(c.block.number), '--dump-state', tmp, ...anvilArgs()], { stdio: 'ignore' })
  try {
    const client = createPublicClient({ transport: http(url) })
    for (let i = 0; ; i++) {
      try {
        await client.getChainId()
        break
      } catch {
        if (i > 100) throw new Error('anvil didn’t start')
        await new Promise((r) => setTimeout(r, 100))
      }
    }
    const rpc = (method: string, params: unknown[]) => client.request({ method: method as any, params: params as any })
    const setCode = (a: Address, code: Hex) => rpc('anvil_setCode', [a, code])
    const codeHashAt = async (a: Address) => keccak256((await client.getCode({ address: a })) ?? '0x')
    const chain = { id: 11155111, name: 'anvil', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [url] } } }
    const wallet = createWalletClient({ account: privateKeyToAccount(ANVIL_KEY), transport: http(url), chain })

    // Winterlock's verifiers, through the deterministic deployment proxy (anvil has it at its address)
    const pinned = JSON.parse(readFileSync(INPUTS.pinned, 'utf8'))
    const core = await import(pathToFileURL(join(repo, 'app/src/wasm/core.js')).href)
    core.initSync({ module: readFileSync(INPUTS.core) })
    const pins: Uint8Array = core.admin_contracts()
    const ownerCode = getAddress(toHex(pins.slice(0, 20)))
    const keyVerifier = getAddress(toHex(pins.slice(20, 40)))
    const verifiers: [string, string, Address][] = [
      ['LeanSphincsFVerifier', 'Winterlock.leansphincs-f-verifier.v1', keyVerifier],
      ['WotsVerifierD6', 'Winterlock.wots-verifier-d6.v3', WOTS_VERIFIER_D6],
    ]
    for (const [name, saltText, want] of verifiers) {
      const salt = keccak256(toHex(saltText))
      const init = pinned[name].creation_code as Hex
      const at = getContractAddress({ opcode: 'CREATE2', from: DEPLOYER, salt, bytecode: init })
      if (at !== want) throw new Error(`${name}'s pinned creation code gives ${at}, not ${want}: re-pin the core`)
      const hash = await wallet.sendTransaction({ to: DEPLOYER, data: concat([salt, init]) })
      if ((await client.waitForTransactionReceipt({ hash })).status !== 'success') throw new Error(`${name}: the deployment reverted`)
    }
    // AdminOwner's code where the deployment proxy puts it (core/src/admin.rs OWNER_CODE)
    await setCode(ownerCode, `0x${readFileSync(INPUTS.adminOwner, 'utf8').trim()}`)
    // what Sepolia has at Winterlock's addresses, against what was built here: told, not refused,
    // since the repository leads (a new version is deployed there after it is merged)
    for (const b of c.built) {
      const got = await codeHashAt(b.address)
      if (got !== b.codeHash) console.warn(`sepolia-state: ${b.name} at ${b.address} differs from Sepolia's (copied at block ${c.block.number})`)
    }

    // Safe's SimulateTxAccessor, and what was copied from Sepolia
    const sim = JSON.parse(readFileSync(INPUTS.simulator, 'utf8'))
    for (const x of [{ name: 'SimulateTxAccessor', address: sim.address, code: sim.code, codeHash: sim.codeHash, storage: {} }, ...c.contracts] as Copied[]) {
      if (keccak256(x.code) !== x.codeHash) throw new Error(`${x.name}: its code doesn’t match its hash`)
      await setCode(x.address, x.code)
      for (const [slot, value] of Object.entries(x.storage)) await rpc('anvil_setStorageAt', [x.address, slot, value])
    }
    await setCode(ETH_USD_FEED, FEED_CODE)
    await rpc('evm_mine', [])
  } finally {
    proc.kill('SIGTERM')
    await exited(proc)
  }
  if (!existsSync(tmp)) throw new Error('anvil wrote no state')
  renameSync(tmp, out)
  rmSync(`${out}.inputs`, { force: true })
}

// Playwright's global setup (playwright.config.ts): the state before the workers start, when the
// specs run on it
export default async function globalSetup() {
  if ((process.env.E2E_FORK_URL ?? 'state') === 'state') await ensureState()
}

// node e2e/sepolia-state.ts: builds it now
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  buildState(STATE).then(
    () => {
      writeFileSync(`${STATE}.inputs`, inputsHash())
      console.log(`the state: ${STATE}`)
    },
    (e) => {
      console.error(e)
      process.exit(1)
    },
  )
}
