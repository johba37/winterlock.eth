// The standard owner live on Sepolia (D16; decisions.md, "2026-12-05: the standard owner in the app"), with Safe's
// hosted Transaction Service and no API key in the app. One Chromium profile, s1, is member S's device. A fresh test
// Safe has two owners, an ECDSA test key and S's standard owner, threshold 2:
//   - s1 sets up the standard owner with the phrase typed again; its gas account deploys it;
//   - s1 proposes a transfer, signed by the standard owner (a 4,757-byte entry at the service);
//   - the ECDSA key confirms at the service; s1 executes, packing both signatures itself;
//   - the ECDSA key proposes a second transfer; s1 confirms it with the standard owner and executes.
//
// Each step runs once; a finished step is skipped on a re-run (state in E2E_DIR/standard-state.json).
// Spending stops past MAX_SPEND.

import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Address, type Hex, getAddress, parseAbi, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import * as app from './app'
import * as chain from './chain'
import { log, redact } from './env'

const MAX_SPEND = 2n * 10n ** 15n // 0.002 ETH from the funding account, value moved included
const GAS_FUNDING = 5n * 10n ** 14n // member S's gas account
const SAFE_FUNDING = 10n ** 14n
const TRANSFER = '0.00001'
const SERVICE = 'https://api.safe.global/tx-service/sep/api'
const SIG_F = 4660

interface State {
  done: string[]
  startBalance?: string
  ecdsaKey?: Hex
  ecdsa?: Address
  words?: string[]
  owner?: Address
  standard?: Address
  gas?: Address
  safe?: Address
  hashes: Record<string, string>
  txs: { step: string; what: string; hash: string; gasUsed?: string }[]
  notes: Record<string, unknown>
}

const file = () => join(app.dir(), 'standard-state.json')
function load(): State {
  return existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) : { done: [], hashes: {}, txs: [], notes: {} }
}
function save(st: State) {
  writeFileSync(file(), JSON.stringify(st, null, 1))
}

async function record(st: State, step: string, what: string, hash: string) {
  const r = await chain.receipt(hash as Hex)
  st.txs.push({ step, what, hash, gasUsed: r.gasUsed.toString() })
  log(`  ${what}: ${hash} (${r.gasUsed} gas)`)
}

async function spent(st: State) {
  const s = BigInt(st.startBalance!) - (await chain.balance(chain.funder().address))
  if (s > MAX_SPEND) throw new Error(`spent ${s} wei, over this run's ${MAX_SPEND}: stopping`)
  return s
}

function step(name: string, f: (st: State, baseURL: string) => Promise<void>) {
  test(name, async ({ baseURL }) => {
    const st = load()
    if (st.done.includes(name)) {
      log(`${name}: done before, skipped`)
      return
    }
    log(`${name}:`)
    try {
      await f(st, baseURL!)
    } catch (e) {
      throw new Error(redact(String((e as Error)?.stack ?? e)))
    }
    st.done.push(name)
    st.notes.spentWei = (await spent(st)).toString()
    save(st)
  })
}

/** The service's record of a transaction, once it has `n` confirmations. */
async function serviceTx(hash: string, n: number, tries = 20): Promise<any> {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(`${SERVICE}/v2/multisig-transactions/${hash}/`)
    if (r.status === 200) {
      const j = await r.json()
      if ((j.confirmations ?? []).length >= n) return j
    }
    await new Promise((res) => setTimeout(res, 3000))
  }
  throw new Error(`the service doesn't show ${n} confirmation(s) of ${hash}`)
}

async function post(path: string, body: unknown) {
  const r = await fetch(`${SERVICE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (r.status !== 200 && r.status !== 201) throw new Error(`the service answers ${r.status}: ${(await r.text()).slice(0, 300)}`)
}

const SAFE = parseAbi([
  'function nonce() view returns (uint256)',
  'function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)',
])

test.describe.serial('the standard owner live on Sepolia', () => {
  test.skip(!process.env.E2E_DIR || !process.env.WINTERLOCK_ENV_FILE, 'needs E2E_DIR and WINTERLOCK_ENV_FILE')

  step('00 setup', async (st) => {
    const b = await chain.balance(chain.funder().address)
    log(`  funding account ${chain.funder().address}: ${b} wei`)
    if (b < MAX_SPEND) throw new Error('the funding account holds too little for this run')
    st.startBalance = b.toString()
    st.ecdsaKey ??= generatePrivateKey() // a throwaway testnet key, kept in the scratch directory only
    st.ecdsa = privateKeyToAccount(st.ecdsaKey).address
    save(st)
  })

  step('01 create member S on s1, fund its gas account', async (st, base) => {
    const s1 = await app.open('s1', base)
    const { words, owner } = await app.createMember(s1)
    st.words = words // a throwaway testnet phrase, kept in the scratch directory only
    st.owner = owner as Address
    save(st)
    await app.setRpc(s1)
    st.gas = await app.gasAddress(s1)
    await app.close(s1)
    const r = await chain.fund(st.gas!, GAS_FUNDING)
    st.txs.push({ step: '01', what: 'fund member S’s gas account', hash: r.hash, gasUsed: r.gasUsed.toString() })
  })

  step('02 s1 sets up the standard owner; its gas account deploys it', async (st, base) => {
    const s1 = await app.open('s1', base)
    const p = s1.page
    await p.goto('/#/standard')
    await app.screens(s1, '30-standard-setup')
    await p.getByTestId('phrase-input').fill(st.words!.join(' '))
    await p.getByTestId('standard-submit').click()
    await expect(p.getByTestId('standard-report').or(p.getByTestId('error')).first()).toBeVisible({ timeout: 10 * 60_000 })
    if (await p.getByTestId('error').isVisible()) throw new Error(`the app says: ${await p.getByTestId('error').textContent()}`)
    const lines = await p.getByTestId('standard-report').locator('p').allTextContents()
    log(`  ${lines.join(' | ')}`)
    await app.screens(s1, '31-standard-report')
    const [rec] = await app.idb(s1, 'device')
    st.standard = getAddress(rec.standard.address)
    save(st)
    const deploy = lines.join(' ').match(/0x[0-9a-fA-F]{64}/)?.[0]
    if (deploy) await record(st, '02', 'standard owner deployed through the deterministic deployment proxy (gas account)', deploy)
    const code = await chain.client().getCode({ address: st.standard! })
    expect(code && code.length > 2).toBe(true)
    st.notes.standardRuntimeBytes = (code!.length - 2) / 2
    await p.goto('/#/')
    await expect(p.getByTestId('standard-11155111')).toHaveAttribute('data-deployed', 'true', { timeout: 60_000 })
    await app.screens(s1, '32-home-standard')
    await app.close(s1)
  })

  step('03 a fresh Safe: the ECDSA key and the standard owner, threshold 2', async (st) => {
    const r = await chain.createSafeOf([st.ecdsa!, st.standard!], 2n, BigInt(Date.now()))
    st.safe = r.safe
    st.txs.push({ step: '03', what: 'create the Safe (v1.4.1 SafeL2), owners: ECDSA test key and S’s standard owner, 2 of 2', hash: r.hash, gasUsed: r.gasUsed.toString() })
    save(st)
    const f = await chain.fund(r.safe, SAFE_FUNDING)
    st.txs.push({ step: '03', what: 'fund the Safe', hash: f.hash, gasUsed: f.gasUsed.toString() })
    log(`  Safe ${r.safe}`)
    const w = await chain.waitIndexed(st.safe!, [st.ecdsa!, st.standard!])
    log(`  indexed after ${w.polls} poll(s)`)
  })

  step('04 s1 proposes with the standard owner; the ECDSA key confirms; s1 executes', async (st, base) => {
    const s1 = await app.open('s1', base)
    await app.join(s1, st.safe!)
    await expect(s1.page.getByTestId('standard-here')).toBeVisible({ timeout: 60_000 })
    await expect(s1.page.getByTestId('tree-panel')).toHaveCount(0)
    await app.screens(s1, '33-safe-standard')
    const h = st.hashes.transfer1 ?? (await app.proposeEth(s1, st.safe!, chain.funder().address, TRANSFER))
    st.hashes.transfer1 = h
    save(st)
    log(`  proposed ${h} (no API key in the app)`)
    const rec = await serviceTx(h, 1)
    const mine = rec.confirmations.find((c: any) => getAddress(c.owner) === st.standard)
    expect((mine.signature.length - 2) / 2).toBe(65 + 32 + SIG_F)
    st.notes.serviceEntryBytes = (mine.signature.length - 2) / 2
    const sig = await privateKeyToAccount(st.ecdsaKey!).sign({ hash: h as Hex })
    await post(`/v1/multisig-transactions/${h}/confirmations/`, { signature: sig })
    await serviceTx(h, 2)
    const tx = await app.executeTx(s1, st.safe!, h)
    await record(st, '04', 'execTransaction: standard owner (s1) proposed, ECDSA confirmed, s1 executed', tx)
    await app.close(s1)
  })

  step('05 the ECDSA key proposes; s1 confirms with the standard owner and executes', async (st, base) => {
    let h = st.hashes.transfer2 as Hex | undefined
    if (!h) {
      const c = chain.client()
      const nonce = await c.readContract({ address: st.safe!, abi: SAFE, functionName: 'nonce' })
      const to = chain.funder().address
      const value = 10n ** 13n
      h = await c.readContract({ address: st.safe!, abi: SAFE, functionName: 'getTransactionHash', args: [to, value, '0x', 0, 0n, 0n, 0n, zeroAddress, zeroAddress, nonce] })
      const signature = await privateKeyToAccount(st.ecdsaKey!).sign({ hash: h })
      await post(`/v2/safes/${st.safe}/multisig-transactions/`, {
        to,
        value: value.toString(),
        data: null,
        operation: 0,
        safeTxGas: '0',
        baseGas: '0',
        gasPrice: '0',
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: Number(nonce),
        contractTransactionHash: h,
        sender: st.ecdsa,
        signature,
        origin: null,
      })
      st.hashes.transfer2 = h
      save(st)
    }
    const s1 = await app.open('s1', base)
    log(`  ${await app.confirmTx(s1, st.safe!, h)}`)
    await serviceTx(h, 2)
    const tx = await app.executeTx(s1, st.safe!, h)
    await record(st, '05', 'execTransaction: ECDSA proposed, standard owner (s1) confirmed and executed', tx)
    await app.close(s1)
  })

  step('06 report', async (st) => {
    log(`  Safe ${st.safe}; standard owner ${st.standard}; WinterlockOwner (not in the Safe) ${st.owner}`)
    for (const t of st.txs) log(`  ${t.step} ${t.what}: ${t.hash}${t.gasUsed ? ` (${t.gasUsed} gas)` : ''}`)
    log(`  notes ${JSON.stringify(st.notes)}`)
  })
})
