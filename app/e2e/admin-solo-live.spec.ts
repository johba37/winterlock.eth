// A member without a team Safe, live on Sepolia with the live relayer (lib/solo.ts): a fresh browser
// from setup to a sent transfer, with no screen of Safe's app on the way. The browser is a
// persistent profile in E2E_DIR.
//
//   setup  the admin key in this browser: 12 new words, three checked; the pairing signed here
//   own    the home's own Safe: its address, known before it exists
//   fund   the funder sends it a little ETH, at its address
//   first  a transfer back to the funder: the relayer creates the Safe, the owner, slot 1 and the
//          tree in one transaction, quotes the transfer with that debt, and the transfer, signed
//          here, goes to the relayer at once (no proposal at Safe's service)
//
// Each step runs once; a finished step is skipped on a re-run (state in E2E_DIR/solo-live.json,
// mode 600: it holds the throwaway words). Needs E2E_DIR, WINTERLOCK_ENV_FILE (the funder, as
// live.spec.ts) and RELAYER_URL (a relayer that creates Safes in setups).

import { expect, test } from './fixtures'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Address, getAddress, parseAbi, parseEther } from 'viem'
import { soloSafe } from '../src/lib/solo'
import { newWords, pairHere, tid, useRelayer } from './admin'
import * as app from './app'
import * as chain from './chain'
import { log } from './env'

const SEPOLIA = 11155111
const MAX_SPEND = 10n ** 16n // 0.01 ETH from the funder, value moved included
const FUNDING = 2n * 10n ** 15n
const TRANSFER = '0.0001'

interface State {
  done: string[]
  startBalance?: string
  words?: string[]
  owner?: Address
  safe?: Address
  txs: { step: string; what: string; hash: string; gasUsed?: string }[]
}

const file = () => join(app.dir(), 'solo-live.json')
const load = (): State => (existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) : { done: [], txs: [] })
function save(s: State) {
  writeFileSync(file(), JSON.stringify(s, null, 1))
  chmodSync(file(), 0o600)
}

test.describe.configure({ mode: 'serial' })

test('a Safe of one’s own, live on Sepolia', async ({ baseURL }) => {
  test.setTimeout(1_800_000)
  test.skip(!process.env.RELAYER_URL, 'needs RELAYER_URL')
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
  const d = await app.open('solo', baseURL!)
  const page = d.page
  try {
    await step('setup', async () => {
      await useRelayer(page, baseURL!, relayer)
      const r = await newWords(page, baseURL!)
      s.words = r.words
      s.owner = r.owner
      save(s)
      await pairHere(page, 1)
      log(`signer ${s.owner}`)
    })

    await step('own', async () => {
      await page.goto(`${baseURL}/#/owner`)
      await tid(page, 'make-own').click()
      await expect(tid(page, 'to-create')).toBeVisible({ timeout: 60_000 })
      s.safe = getAddress((await tid(page, 'safe-address').getAttribute('data-value'))!)
      expect(s.safe).toBe(soloSafe(s.owner!))
      expect(await chain.client().getCode({ address: s.safe })).toBeUndefined()
      save(s)
      log(`own safe ${s.safe} (not deployed)`)
    })

    await step('fund', async () => {
      const f = await chain.fund(s.safe!, FUNDING)
      s.txs.push({ step: 'fund', what: 'ETH to the Safe’s address, before it exists', hash: f.hash, gasUsed: f.gasUsed.toString() })
    })

    await step('first', async () => {
      await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${s.safe}`)
      await expect(tid(page, 'safe-balance')).toHaveAttribute('data-wei', FUNDING.toString(), { timeout: 120_000 })
      await tid(page, 'new-transfer').click()
      await tid(page, 'to-input').fill(funder)
      await tid(page, 'amount-input').fill(TRANSFER)
      await tid(page, 'review').click()
      // a re-run after the Safe was created: it is quoted at once, its setup's debt included
      await expect(tid(page, 'create-first').or(tid(page, 'relayer-cost')).first()).toBeVisible({ timeout: 120_000 })
      if (await tid(page, 'create-first').isVisible()) {
        await tid(page, 'create-safe').click()
        await expect(tid(page, 'relayer-cost')).toContainText('including the creation of your wallet and the first set-up of your Winterlock signer', { timeout: 600_000 })
      } else log('the Safe exists already (an earlier run created it): quoted at once')
      await expect(tid(page, 'relayer-cost')).toContainText('first set-up of your Winterlock signer')
      log(`relayer cost: ${await tid(page, 'relayer-cost').innerText()}`)
      const abi = parseAbi(['function getOwners() view returns (address[])', 'function getThreshold() view returns (uint256)'])
      expect(await chain.client().readContract({ address: s.safe!, abi, functionName: 'getOwners' })).toEqual([s.owner])
      expect(await chain.client().readContract({ address: s.safe!, abi, functionName: 'getThreshold' })).toBe(1n)
      await tid(page, 'sign-send').click()
      await expect(tid(page, 'done')).toContainText('The relayer sent it: executed', { timeout: 600_000 })
      const hash = (await tid(page, 'done').getAttribute('data-hash'))!
      const tx = (await tid(page, 'done').getAttribute('data-tx'))!
      s.txs.push({ step: 'first', what: 'the transfer, sent by the relayer', hash: tx })
      const seen = await (await fetch(`${relayer}/transactions/${hash}`)).json()
      log(`transfer ${hash}: ${seen.status}, paid ${seen.payment} wei, debt ${seen.debt ?? '?'}`)
      // the setup, as the relayer reports it
      const setup = await page.evaluate(
        (k) =>
          new Promise<any>((res) => {
            const r = indexedDB.open('winterlock')
            r.onsuccess = () => {
              const g = r.result.transaction('settings', 'readonly').objectStore('settings').get(k)
              g.onsuccess = () => res(g.result?.value)
            }
          }),
        `adminSetup:${SEPOLIA}:${s.safe!.toLowerCase()}`,
      )
      const v = await (await fetch(`${relayer}/setup/${setup.id}`)).json()
      log(`setup ${setup.id}: ${v.status}, paid ${v.paid}, gas cost ${v.gasCost}, transaction ${v.txHash}`)
      if (v.txHash) s.txs.push({ step: 'first', what: 'the relayer’s setup (Safe, signer, slot 1, tree)', hash: v.txHash })
    })
  } finally {
    await app.close(d)
    save(s)
  }
  log(`spent ${await spent()} wei from the funder`)
  expect(parseEther(TRANSFER)).toBeGreaterThan(0n)
})
