// A queue that lies (lib/confirmations.ts), on a local fork of Sepolia with the relayer's build
// running against it and Safe's service played by fake-service.ts. A 2-of-2 Safe of this browser's
// owner and an ordinary key; Safe's service lists at nonce 0:
//   - a transfer with the ordinary key's signature, a contract signature in this owner's name (no
//     owner contract on the chain yet), an ECDSA signature by a stranger under the ordinary key's
//     name, and the ordinary key's signature again: the screens count 1 of 2, and say why each
//     other one doesn't count;
//   - a transaction whose fields don't hash to the hash it is listed under: what it does isn't
//     shown, and this browser offers nothing to sign.
// The screens (#69): each signature says who the queue lists it as and whether that claim is false
// (never "you" for a forged one under this browser's owner), a warning sits before Confirm, the
// entry under another hash says a valid transaction is pending at its nonce, the team Safe is named
// with its short address, and the key tree, missing here, stays a panel with its Join link.
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { expect, test } from './fixtures'
import { type Address, type Hex, parseEther, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { contractSignature } from '../src/lib/safe'
import { newWords, pairHere, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SEPOLIA = 11155111
const ZERO = '0x0000000000000000000000000000000000000000' as Address

test.describe('AdminOwner: a queue’s confirmations, checked here', () => {
  const chain = new LocalChain()
  const relayer = new TestRelayer()

  test.beforeAll(async () => {
    test.skip(!FORK || !haveRelayerBuild(), 'needs E2E_FORK_URL and the relayer’s build')
    await chain.fork(FORK!)
    await relayer.start(chain)
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  test('forged, removed and duplicate confirmations don’t count; fields under another hash aren’t shown', async ({ browser, baseURL }) => {
    test.setTimeout(600_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const p = await (await browser.newContext()).newPage()
    await svc.install(p)
    await useLocalRpc(p, baseURL!, chain.url)
    await useRelayer(p, baseURL!, relayer.url)
    const { owner } = await newWords(p, baseURL!)
    await pairHere(p, 1)

    const alice = privateKeyToAccount(generatePrivateKey())
    const stranger = privateKeyToAccount(generatePrivateKey())
    const safe: Address = await chain.createSafe([owner, alice.address], 51n, 2n)
    const fields = { to: BOB, value: String(parseEther('0.01')), data: null, operation: 0, safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: ZERO, refundReceiver: ZERO, nonce: 0 }
    const h1 = (await chain.hashOf(safe, BOB, parseEther('0.01'), '0x', 0, 0)) as Hex
    const t1 = svc.add(safe, fields, h1)
    const confirm = (who: Address, signature: Hex, signatureType = 'EOA') => t1.confirmations.push({ owner: who, signature, signatureType, submissionDate: new Date().toISOString() })
    const good = await alice.sign({ hash: h1 })
    confirm(alice.address, good)
    confirm(owner, contractSignature(owner, crypto.getRandomValues(new Uint8Array(64))), 'CONTRACT_SIGNATURE')
    confirm(alice.address, await stranger.sign({ hash: h1 }))
    confirm(alice.address, good)
    // the same fields as a transfer of 0.02, under another hash
    const h2 = toHex(crypto.getRandomValues(new Uint8Array(32)))
    svc.add(safe, { ...fields, value: String(parseEther('0.02')) }, h2)

    // the queue: 1 of 2, three listed that don't count; the other one not decoded
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/waiting`)
    const one = p.locator(`[data-testid="queue-item"][data-hash="${h1}"]`)
    await expect(one.getByTestId('queue-count')).toHaveAttribute('data-valid', '1', { timeout: 60_000 })
    await expect(one.getByTestId('queue-count')).toContainText('1 of 2 signatures')
    await expect(one.getByTestId('not-counted')).toHaveAttribute('data-n', '3')
    // by kind: two not valid, both listed under an owner, and a copy (#69)
    await expect(one.getByTestId('not-counted')).toHaveAttribute('data-invalid', '2')
    await expect(one.getByTestId('not-counted')).toHaveAttribute('data-forged', '2')
    await expect(one.getByTestId('not-counted')).toHaveAttribute('data-duplicate', '1')
    const two = p.locator('[data-testid="queue-item"]').filter({ has: p.getByTestId('queue-hash-differs') })
    await expect(two).toHaveCount(1)
    await expect(two).not.toContainText('0.02')
    await expect(two.getByTestId('queue-count')).toHaveAttribute('data-valid', '0')
    // its link opens the hash the queue listed it under
    await expect(two).toHaveAttribute('href', `#/safe/${SEPOLIA}/${safe}/tx/${h2}`)
    // the transfer that counts at its nonce, named on it
    await expect(two.getByTestId('queue-valid-pending')).toHaveAttribute('data-n', '1')
    // a team Safe's home: named with its short address; no key tree here, so its panel with the Join
    // link, and no key tree line under its details
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await expect(p.locator('.screen-bar h1')).toHaveText(`Safe ${safe.slice(0, 6)}…${safe.slice(-4)}`)
    await expect(tid(p, 'tree-panel').getByTestId('go-join-safe')).toBeVisible()
    await expect(tid(p, 'safe-details').getByTestId('tree-state')).toHaveCount(0)

    // the transaction: each signature with what the checks found
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/waiting`)
    await one.click()
    await expect(tid(p, 'sig-count')).toHaveAttribute('data-valid', '1', { timeout: 60_000 })
    await expect(tid(p, 'sig-count')).toHaveAttribute('data-threshold', '2')
    const sigs = tid(p, 'signature')
    await expect(sigs).toHaveCount(4)
    expect(await sigs.evaluateAll((l) => l.map((e) => [e.getAttribute('data-counts'), e.getAttribute('data-why')]))).toEqual([
      ['true', null],
      ['false', 'no-code'],
      ['false', 'invalid'],
      ['false', 'duplicate'],
    ])
    await expect(sigs.nth(2)).toContainText(stranger.address)
    // who the queue listed each as, and whether that claim is false; the forged one under this
    // browser's owner isn't "you" (#69)
    const attrs = (name: string) => sigs.evaluateAll((l, n) => l.map((e) => e.getAttribute(n)), name)
    expect(await attrs('data-valid')).toEqual(['true', 'false', 'false', 'true'])
    expect(await attrs('data-forged')).toEqual(['false', 'true', 'true', 'false'])
    expect(await attrs('data-who')).toEqual(['owner', 'your-owner-address', 'other', 'owner'])
    expect(await attrs('data-listed-role')).toEqual(['owner', 'you', 'owner', 'owner'])
    expect(await attrs('data-listed-as')).toEqual([alice.address, owner, alice.address, alice.address])
    expect(await attrs('data-signer')).toEqual([alice.address, owner, stranger.address, alice.address])
    await expect(sigs.nth(1).getByTestId('signature-detail')).toBeVisible()
    await expect(sigs.nth(0).getByTestId('signature-detail')).toHaveCount(0)
    // a warning before Confirm, which stays
    await expect(tid(p, 'forged-warning-line')).toHaveAttribute('data-n', '2')
    await expect(tid(p, 'forged-warning-line')).toHaveAttribute('data-all', 'false')
    await expect(tid(p, 'confirm')).toBeVisible()
    await expect(tid(p, 'execute')).toHaveCount(0)

    // the one under another hash: not shown, nothing to sign
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/waiting`)
    await two.click()
    await expect(tid(p, 'hash-differs')).toBeVisible({ timeout: 60_000 })
    await expect(tid(p, 'tx')).not.toContainText('0.02')
    await expect(tid(p, 'confirm')).toHaveCount(0)
    await expect(tid(p, 'execute')).toHaveCount(0)
    // no Reject, no Replace, and the valid transfer pending at its nonce named, with its link
    await expect(tid(p, 'valid-pending')).toHaveAttribute('data-hash', h1, { timeout: 60_000 })
    await expect(tid(p, 'reject')).toHaveCount(0)
    await expect(tid(p, 'replace')).toHaveCount(0)
    await expect(tid(p, 'forged-warning')).toHaveCount(0)

    // Hide (#88): only on the entry the app judged broken, kept in this browser, shown again on asking
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/waiting`)
    const entry = (h: string) => p.locator('li.entry').filter({ has: p.locator(`[data-testid="queue-item"][href$="/tx/${h}"]`) })
    await expect(one.getByTestId('queue-count')).toHaveAttribute('data-valid', '1', { timeout: 60_000 })
    await expect(entry(h1).getByTestId('queue-hide')).toHaveCount(0)
    await expect(tid(p, 'queue-show-hidden')).toHaveCount(0)
    await entry(h2).getByTestId('queue-hide').click()
    await expect(two).toHaveCount(0)
    await expect(tid(p, 'queue-show-hidden')).toHaveAttribute('data-n', '1')
    await p.reload()
    await expect(one.getByTestId('queue-count')).toHaveAttribute('data-valid', '1', { timeout: 60_000 })
    await expect(two).toHaveCount(0)
    await tid(p, 'queue-show-hidden').click()
    await expect(two).toHaveCount(1)
    await entry(h2).getByTestId('queue-unhide').click()
    await expect(tid(p, 'queue-show-hidden')).toHaveCount(0)
    await expect(entry(h2).getByTestId('queue-hide')).toBeVisible()
  })
})
