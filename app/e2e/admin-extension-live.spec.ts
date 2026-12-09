// The extension's AdminOwner path live on Sepolia, with the live relayer and Safe's hosted
// Transaction Service (no API key in the app). The phone is android/testtool's `phone` example on
// a throwaway admin seed; the browser is a persistent profile in E2E_DIR.
//
//   setup     the browser set up under the phone's admin key and paired as slot 1's device
//   safe      a 1-of-1 SafeL2 v1.4.1 of the owner, made by script and funded
//   join      the browser joins it; the relayer deploys the owner, sets slot 1 and enrols the tree
//   transfer  a transfer back to the funder, proposed at Safe's service with the owner's 1.8 KB
//             EIP-1271 signature, then handed to the relayer, which executes it
//   second    a 2-of-3 SafeL2 v1.4.1 of the same owner and two throwaway ECDSA keys (nothing sent)
//
// Each step runs once; a finished step is skipped on a re-run (state in E2E_DIR/ext-live.json,
// mode 600: it holds the throwaway seed). Needs E2E_DIR, WINTERLOCK_ENV_FILE (the funder, as
// live.spec.ts), RELAYER_URL (the live relayer) and the phone:
//   cargo build --release -p winterlock-admin-tool --example phone

import { expect, test } from '@playwright/test'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Address, type Hex, getAddress, parseEther } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { havePhone, newAdminSeed, setUpBrowser, tid } from './admin'
import * as app from './app'
import * as chain from './chain'
import { log } from './env'

const SEPOLIA = 11155111
const MAX_SPEND = 2n * 10n ** 16n // 0.02 ETH from the funder, value moved included
const SAFE_FUNDING = 5n * 10n ** 15n
const TRANSFER = '0.0001'

interface State {
  done: string[]
  startBalance?: string
  seed?: string
  owner?: Address
  safe?: Address
  second?: Address
  ecdsa?: Address[]
  ecdsaKeys?: Hex[]
  setupId?: string
  proposal?: string
  txs: { step: string; what: string; hash: string; gasUsed?: string }[]
}

const file = () => join(app.dir(), 'ext-live.json')
const load = (): State => (existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) : { done: [], txs: [] })
function save(s: State) {
  writeFileSync(file(), JSON.stringify(s, null, 1))
  chmodSync(file(), 0o600)
}

test.describe.configure({ mode: 'serial' })

test('the extension under AdminOwner, live on Sepolia', async ({ baseURL }) => {
  test.setTimeout(1_800_000)
  test.skip(!process.env.RELAYER_URL || !havePhone(), 'needs RELAYER_URL and the phone example')
  const relayer = process.env.RELAYER_URL!
  const s = load()
  const funder = chain.funder().address
  if (!s.startBalance) {
    s.startBalance = (await chain.balance(funder)).toString()
    save(s)
  }
  const spent = async () => BigInt(s.startBalance!) - (await chain.balance(funder))
  const step = async (name: string, body: () => Promise<void>) => {
    if (s.done.includes(name)) return log(`${name}: done before`)
    if ((await spent()) > MAX_SPEND) throw new Error(`spent more than ${MAX_SPEND} wei; stopping`)
    await body()
    s.done.push(name)
    save(s)
    log(`${name}: done`)
  }
  const d = await app.open('ext', baseURL!)
  const page = d.page
  try {
    await step('setup', async () => {
      s.seed = newAdminSeed()
      save(s)
      s.owner = await setUpBrowser(page, baseURL!, s.seed)
      await page.goto(`${baseURL}/#/settings`)
      await tid(page, 'relayer-edit').click()
      await tid(page, 'relayer-input').fill(relayer)
      await tid(page, 'relayer-save').click()
      await expect(tid(page, 'relayer-url')).toHaveText(relayer)
      log(`owner ${s.owner}`)
    })

    await step('safe', async () => {
      const r = await chain.createSafeOf([s.owner!], 1n, BigInt(Date.now()))
      s.safe = r.safe
      s.txs.push({ step: 'safe', what: 'a 1-of-1 SafeL2 v1.4.1 of the owner', hash: r.hash, gasUsed: r.gasUsed.toString() })
      save(s)
      const f = await chain.fund(s.safe, SAFE_FUNDING)
      s.txs.push({ step: 'safe', what: 'funding', hash: f.hash, gasUsed: f.gasUsed.toString() })
      log(`safe ${s.safe}`)
    })

    await step('join', async () => {
      await page.goto(`${baseURL}/#/join/${s.safe}`)
      await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 120_000 })
      await tid(page, 'join-ask').click()
      await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 600_000 })
      s.setupId = await page.evaluate(
        (k) =>
          new Promise<string>((res) => {
            const r = indexedDB.open('winterlock')
            r.onsuccess = () => {
              const g = r.result.transaction('settings', 'readonly').objectStore('settings').get(k)
              g.onsuccess = () => res(g.result.value.id)
            }
          }),
        `adminSetup:${SEPOLIA}:${s.safe!.toLowerCase()}`,
      )
      const setup = await (await fetch(`${relayer}/setup/${s.setupId}`)).json()
      log(`setup ${s.setupId}: ${setup.status}, paid ${setup.paid}, transactions ${JSON.stringify(setup.txHashes)}`)
      for (const h of (setup.txHashes ?? []) as string[]) s.txs.push({ step: 'join', what: 'the relayer’s setup (owner, slot 1, tree)', hash: h })
    })

    await step('transfer', async () => {
      await chain.waitIndexed(s.safe!, [s.owner!])
      await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${s.safe}`)
      await expect(tid(page, 'tree-state')).toHaveAttribute('data-left', '512', { timeout: 60_000 })
      await tid(page, 'new-transfer').click()
      await tid(page, 'to-input').fill(funder)
      await tid(page, 'amount-input').fill(TRANSFER)
      await tid(page, 'review').click()
      await expect(tid(page, 'relayer-cost')).toBeVisible({ timeout: 120_000 })
      log(`relayer cost: ${await tid(page, 'relayer-cost').innerText()}`)
      await tid(page, 'sign-propose').click()
      await expect(tid(page, 'done')).toBeVisible({ timeout: 300_000 })
      s.proposal = (await tid(page, 'done').getAttribute('data-hash'))!
      save(s)
      log(`proposed at Safe's service: ${s.proposal}`)
      // the proposal as Safe's service holds it
      const svc = await (await fetch(`https://api.safe.global/tx-service/sep/api/v2/multisig-transactions/${s.proposal}/`)).json()
      log(`service: nonce ${svc.nonce}, ${svc.confirmations?.length} confirmation(s), signature ${(svc.confirmations?.[0]?.signature?.length - 2) / 2} bytes, type ${svc.confirmations?.[0]?.signatureType}`)
      await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${s.safe}/tx/${s.proposal}`)
      await expect(tid(page, 'sig-count')).toHaveAttribute('data-valid', '1', { timeout: 120_000 })
      await tid(page, 'execute').click()
      await expect(tid(page, 'done')).toContainText('The relayer sent it: executed', { timeout: 600_000 })
      log(`executed: ${await tid(page, 'done').innerText()}`)
    })

    await step('second', async () => {
      s.ecdsaKeys = [generatePrivateKey(), generatePrivateKey()]
      s.ecdsa = s.ecdsaKeys.map((k) => privateKeyToAccount(k).address)
      save(s)
      const r = await chain.createSafeOf([s.owner!, ...s.ecdsa], 2n, BigInt(Date.now()))
      s.second = r.safe
      s.txs.push({ step: 'second', what: 'a 2-of-3 SafeL2 v1.4.1: the owner and two ECDSA keys', hash: r.hash, gasUsed: r.gasUsed.toString() })
      log(`second safe ${s.second}`)
    })
  } finally {
    await app.close(d)
    save(s)
  }
  log(`spent ${await spent()} wei from the funder`)
  expect(getAddress(s.safe!)).toBeTruthy()
  expect(parseEther(TRANSFER)).toBeGreaterThan(0n)
})
