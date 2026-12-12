// The same QR strings that the camera reads, passed to a separate, disposable offline
// process. Each invocation restarts the phone. Neither test key enters the browser.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getAddress, parseEther } from 'viem'
import { type Page, expect } from './fixtures'
import { PHONE, deviceRecord, havePhone, newAdminSeed, paste, phoneWithLog, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

export async function companionJourney(page: Page, baseURL: string) {
  if (!havePhone() || !haveRelayerBuild()) throw new Error('The companion journey needs the phone and relayer builds.')
  page.setDefaultTimeout(45_000)
  // A web reload discards the vault session. An extension reload retains it.
  const reload = page.reload.bind(page)
  const dir = mkdtempSync(join(tmpdir(), 'companion-'))
  const seed = newAdminSeed()
  const cold = (input = '') => execFileSync(PHONE, [input ? 'cold-sign' : 'cold-setup'], {
    env: { PATH: process.env.PATH, ADMIN_SEED: seed, COMPANION_DIR: dir }, input,
  }).toString().trim()
  const chain = new LocalChain()
  const relayer = new TestRelayer()
  const request = async (action: string) => {
    const qr = tid(page, 'companion-request')
    await expect(qr).toHaveAttribute('data-action', action, { timeout: 30_000 })
    return (await qr.getAttribute('data-value'))!
  }
  try {
    await chain.fork('state')
    await relayer.start(chain)
    await new FakeService(chain.client() as any, await chain.client().getBlockNumber()).install(page)
    await useLocalRpc(page, baseURL, chain.url)
    await useRelayer(page, baseURL, relayer.url)
    await page.goto(`${baseURL}/#/`)
    await tid(page, 'go-setup').click()
    await tid(page, 'companion-phone').click()
    await paste(page, 'key-reader', cold())
    await tid(page, 'key-next').click()
    const pairing = (await tid(page, 'request-qr').getAttribute('data-value'))!
    const reply = phoneWithLog(seed, join(dir, 'admin.log'), ['sign'], pairing)
    if ('refused' in reply) throw new Error(reply.refused)
    await paste(page, 'answer-reader', reply.parts.join('\n'))
    await expect(tid(page, 'owner-device')).toContainText('Companion only', { timeout: 30_000 })
    await expect(tid(page, 'go-move-admin')).toHaveCount(0)
    const dev = await deviceRecord(page)
    expect(dev).toMatchObject({ adminDevice: 'phone', txDevice: 'phone' })
    for (const field of ['seed', 'adminSeed', 'keptLeaves', 'sealed']) expect(dev).not.toHaveProperty(field)
    await tid(page, 'make-own').click()
    await expect(tid(page, 'to-create')).toBeVisible({ timeout: 30_000 })
    const safe = getAddress((await tid(page, 'safe-address').getAttribute('data-value'))!)
    await chain.setBalance(safe, parseEther('0.05'))
    await reload()
    const before = await chain.client().getBalance({ address: BOB })
    async function review() {
      await tid(page, 'new-transfer').click()
      await tid(page, 'to-input').fill(BOB)
      await tid(page, 'amount-input').fill('0.01')
      await tid(page, 'review').click()
    }
    await review()
    await tid(page, 'create-safe').click()
    const enroll = cold(await request('enroll'))
    await paste(page, 'companion-reader', enroll)
    await expect(tid(page, 'relayer-cost')).toHaveAttribute('data-nonce', '0', { timeout: 60_000 })
    await tid(page, 'sign-send').click()
    await request('sign')
    // An enrollment replay must never count as a transaction.
    await paste(page, 'companion-reader', enroll)
    await expect(tid(page, 'reader-refused')).toContainText('different request')
    await tid(page, 'companion-cancel').click()
    expect(await chain.client().getBalance({ address: BOB })).toBe(before)
    await page.goto(`${baseURL}/#/safe/11155111/${safe}`)
    await reload()
    await review()
    await tid(page, 'sign-send').click()
    const tx = await request('sign')
    const signature = cold(tx)
    expect(cold(tx) === signature).toBe(true)
    await paste(page, 'companion-reader', signature)
    await expect(tid(page, 'done')).toContainText('executed', { timeout: 60_000 })
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.01'))
    const records = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((ok) => {
        const r = indexedDB.open('winterlock')
        r.onsuccess = () => ok(r.result)
      })
      const read = (store: string) => new Promise<any[]>((ok) => {
        const g = db.transaction(store).objectStore(store).getAll()
        g.onsuccess = () => ok(g.result)
      })
      const result = { trees: await read('trees'), uses: await read('uses') }
      db.close()
      return result
    })
    expect(records.uses).toHaveLength(1)
    expect(records.trees).toHaveLength(1)
    for (const field of ['salt', 'cache', 'sealed']) expect(records.trees[0]).not.toHaveProperty(field)
  } finally {
    relayer.stop()
    chain.stop()
    rmSync(dir, { recursive: true, force: true })
  }
}
