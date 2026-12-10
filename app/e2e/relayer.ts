// The relayer's build as a process for a test, against a local chain: its own fee account, anvil's
// second default account as its sender, its database in memory. Its output is kept, to print when
// a test fails. The relayer is in its own repository (winterlock-eth/relayer, private for now):
// RELAYER_BUILD names its dist/relayer.js (npm run build there); unset, a checkout of it next to
// this repository's, ../relayer. Without the build, the tests that need it skip.

import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Address } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { type LocalChain, freePort } from './local'

const here = dirname(fileURLToPath(import.meta.url))
export const RELAYER_BUILD = process.env.RELAYER_BUILD || join(here, '..', '..', '..', 'relayer', 'dist', 'relayer.js')
// anvil's second default account (a public test key, local chains only)
const SENDER_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'

/** its sending account */
export const RELAYER_SENDER = privateKeyToAccount(SENDER_KEY).address

export const haveRelayerBuild = () => existsSync(RELAYER_BUILD)

export class TestRelayer {
  url = ''
  log = ''
  feeAccount: Address = privateKeyToAccount(generatePrivateKey()).address
  private proc?: ChildProcess

  /** `env`: more of its settings, e.g. a test network's free setups and first balance */
  async start(chain: LocalChain, env: Record<string, string> = {}) {
    // a fee account that exists, as the relayer's own does
    await chain.send(this.feeAccount, '0x', 1n)
    const port = await freePort()
    this.url = `http://127.0.0.1:${port}`
    this.proc = spawn(process.execPath, [RELAYER_BUILD, 'serve'], {
      env: {
        PATH: process.env.PATH,
        RELAYER_ENV_FILE: '/nonexistent',
        RELAYER_SENDER_KEY: SENDER_KEY,
        RELAYER_FEE_ACCOUNT: this.feeAccount,
        RELAYER_RPC_11155111: chain.url,
        RELAYER_DB: ':memory:',
        RELAYER_HOST: '127.0.0.1',
        RELAYER_PORT: String(port),
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    this.proc.stdout!.on('data', (d) => (this.log += d))
    this.proc.stderr!.on('data', (d) => (this.log += d))
    for (let i = 0; ; i++) {
      if (await fetch(`${this.url}/`).then((r) => r.ok, () => false)) break
      if (i > 100) throw new Error(`the relayer didn’t start: ${this.log}`)
      await new Promise((r) => setTimeout(r, 100))
    }
  }

  /** GET a path of its API, as JSON. */
  async get(path: string) {
    return (await fetch(`${this.url}${path}`)).json()
  }

  async post(path: string, body: unknown) {
    const r = await fetch(`${this.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const j = await r.json()
    if (!r.ok) throw new Error(`the relayer: ${j.error ?? r.status}`)
    return j
  }

  stop() {
    this.proc?.kill()
  }
}
