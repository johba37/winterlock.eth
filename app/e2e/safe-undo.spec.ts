// Putting a Safe's settings back (lib/safe-undo.ts, lib/takeover.ts, screens/safe-undo.tsx) on a
// local fork of Sepolia, with the relayer's build running against it and Safe's service played by
// fake-service.ts. The member's own Safe (lib/solo.ts), created at once:
//   - two modules enabled on the fork (the Safe impersonated): the Safe's screen lists both, each
//     with "Remove this module". The one the bundled registry names is removed: the check names it,
//     the relayer quotes, the member signs and sends, and on the chain the other one is left
//   - a guard written into the Safe's storage (code that accepts every call): "Remove the guard"
//     says what a guard can do and is held to sign; a short press sends nothing; on the chain the
//     guard is gone
//   - a fallback handler that isn't Safe's: Safe's CompatibilityFallbackHandler 1.4.1 put back
//   - from the queue, four entries at the Safe's next nonce, none paying the relayer: the queue says
//     only one of them can be executed, and tags the two removals plainly, the two takeovers in red.
//     The wallet needs one signature, so each removal is offered signed again to pay the relayer in
//     place of Confirm (#75): the guard's is held to sign, and the member keeps it unsigned. Reject
//     signs a cancel there with the first key; the module's removal then warns that it competes
//     with that cancel, and signed again with the second key, as a hold, it is executed. A guard
//     set to a stranger and another fallback handler are refused with their reasons
//   - a site asking to remove a module: refused in the panel's list, and refused at once through the
//     site's provider, which the panel then shows until the member dismisses it
// The Safe's screen and the queue's refusals say the same list of what Winterlock signs.
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { type Page, expect, test } from './fixtures'
import { type Address, type Hex, encodeFunctionData, getAddress, pad, parseAbi, parseEther, zeroAddress } from 'viem'
import { newWords, pairHere, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { LocalChain, SAFE_ABI, shot, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SEPOLIA = 11155111
const SENTINEL = '0x0000000000000000000000000000000000000001'
// a contract the bundled ERC-7730 registry names on Sepolia, enabled here as a module
const NAMED = getAddress('0x3325428adb409c239e88ca472f50b0efe00e98b4')
const PLAIN = getAddress('0x00000000000000000000000000000000000b0b0b')
const GUARD = getAddress('0x0000000000000000000000000000000000006a7d')
const STRANGER = getAddress('0x5555555555555555555555555555555555555555')
const HANDLER_141 = getAddress('0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99')
const GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8'
const HANDLER_SLOT = '0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5'
const SETTINGS = parseAbi([
  'function enableModule(address module)',
  'function disableModule(address prevModule, address module)',
  'function setGuard(address guard)',
  'function setFallbackHandler(address handler)',
  'function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)',
])

const snap = async (p: Page, name: string) => {
  if (process.env.E2E_DIR) await shot(p, `${process.env.E2E_DIR}/shots`, `undo-${name}`)
}

/** Presses the hold button `id` for `ms` milliseconds. */
async function press(p: Page, id: string, ms: number) {
  const b = tid(p, id)
  await b.scrollIntoViewIfNeeded()
  const box = (await b.boundingBox())!
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await p.mouse.down()
  await p.waitForTimeout(ms)
  await p.mouse.up()
}

test.describe('Putting a Safe’s settings back', () => {
  const chain = new LocalChain()
  const relayer = new TestRelayer()

  test.beforeAll(async () => {
    test.skip(!FORK || !haveRelayerBuild(), 'needs E2E_FORK_URL and the relayer’s build')
    await chain.fork(FORK!)
    await relayer.start(chain, { RELAYER_FREE_SETUPS_11155111: '1' })
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  /** A call from the Safe to itself, made on the fork as the Safe: what another wallet or a module
   * could have done. */
  async function asSafe(safe: Address, data: Hex) {
    const c = chain.client()
    await c.request({ method: 'anvil_impersonateAccount' as any, params: [safe] as any })
    const hash = (await c.request({ method: 'eth_sendTransaction' as any, params: [{ from: safe, to: safe, data, gas: '0x100000' }] as any })) as Hex
    const r = await c.waitForTransactionReceipt({ hash })
    await c.request({ method: 'anvil_stopImpersonatingAccount' as any, params: [safe] as any })
    expect(r.status).toBe('success')
  }
  const modulesOf = async (safe: Address) => (await chain.client().readContract({ address: safe, abi: SETTINGS, functionName: 'getModulesPaginated', args: [SENTINEL, 10n] }))[0]
  const slot = async (safe: Address, s: Hex) => getAddress(`0x${(await chain.client().getStorageAt({ address: safe, slot: s }))!.slice(-40)}`)

  test('a module, the guard and the fallback handler put back from the Safe’s screen; the queue’s and a site’s', async ({ page, baseURL }) => {
    test.setTimeout(900_000)
    await page.setViewportSize({ width: 430, height: 820 })
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    await svc.install(page)
    await useLocalRpc(page, baseURL!, chain.url)
    await useRelayer(page, baseURL!, relayer.url)
    await newWords(page, baseURL!)
    await pairHere(page, 1)

    // the member's own Safe, created at once, then funded
    await page.goto(`${baseURL}/#/`)
    await tid(page, 'make-own').click()
    await expect(tid(page, 'to-create')).toBeVisible({ timeout: 30_000 })
    const safe = getAddress((await tid(page, 'safe-address').getAttribute('data-value'))!)
    await tid(page, 'create-now').click()
    await expect(tid(page, 'to-create')).toHaveCount(0, { timeout: 300_000 })
    await chain.setBalance(safe, parseEther('0.05'))
    await expect(tid(page, 'safe-settings')).toHaveAttribute('data-state', 'default', { timeout: 30_000 })

    // two modules, enabled elsewhere: the Safe's list starts with the latest
    await asSafe(safe, encodeFunctionData({ abi: SETTINGS, functionName: 'enableModule', args: [NAMED] }))
    await asSafe(safe, encodeFunctionData({ abi: SETTINGS, functionName: 'enableModule', args: [PLAIN] }))
    expect(await modulesOf(safe)).toEqual([PLAIN, NAMED])
    await page.reload()
    await expect(tid(page, 'safe-settings')).toHaveAttribute('data-state', 'other', { timeout: 30_000 })
    await expect(tid(page, 'safe-module')).toHaveCount(2)
    await expect(tid(page, 'undo-module')).toHaveCount(2)
    await expect(tid(page, 'settings-heading')).toHaveAttribute('data-kinds', 'module')
    // one list of what Winterlock signs, here and in the queue's refusals below
    const signed: string = await page.evaluate(async () => (await import('/src/lib/takeover.ts' as string)).SIGNED_SELF_CALLS)
    await expect(tid(page, 'undo-rule')).toHaveText(signed)
    // folded under its name (#91)
    await expect(tid(page, 'undo-rule')).toBeHidden()
    await expect(tid(page, 'undo-rule-fold').locator('summary')).toHaveText('What Winterlock signs of a Safe’s calls to itself')
    // the module the registry names is named in the list too; its owner, a company, not as its name (#80)
    await expect(page.locator(`[data-testid="safe-module"][data-address="${NAMED}"] [data-testid="undo-names"]`)).toHaveAttribute('data-registry', 'Ekubo DCA Orders')
    await expect(page.locator(`[data-testid="safe-module"][data-address="${NAMED}"] [data-testid="undo-names"]`)).toHaveAttribute('data-owner', 'Ekubo Protocol')
    await expect(page.locator(`[data-testid="safe-module"][data-address="${PLAIN}"] [data-testid="undo-names"]`)).toHaveCount(0)
    await snap(page, '1-modules')

    // the named one removed: its name in the check, then signed and sent
    await page.locator(`[data-testid="undo-module"][data-address="${NAMED}"]`).click()
    await expect(tid(page, 'undo-what')).toContainText(`Removes the module ${NAMED}`, { timeout: 30_000 })
    await expect(tid(page, 'undo-what').getByTestId('undo-names')).toContainText('Ekubo DCA Orders in the registry, which names Ekubo Protocol as its owner')
    await expect(tid(page, 'relayer-cost')).toBeVisible({ timeout: 120_000 })
    await expect(tid(page, 'undo-hold')).toHaveCount(0)
    // the rule isn't repeated under the check
    await expect(tid(page, 'undo-rule')).toHaveCount(0)
    await expect(tid(page, 'undo-panel')).toHaveAttribute('data-state', 'check')
    await snap(page, '2-module-check')
    await tid(page, 'undo-sign').click()
    await expect(tid(page, 'done')).toContainText('The relayer sent it: executed.', { timeout: 300_000 })
    await expect(tid(page, 'undo-panel')).toHaveAttribute('data-state', 'executed')
    expect(await modulesOf(safe)).toEqual([PLAIN])
    await page.getByRole('button', { name: 'Back to the Safe' }).click()
    await expect(tid(page, 'safe-module')).toHaveCount(1, { timeout: 30_000 })
    await expect(tid(page, 'safe-module')).toHaveAttribute('data-address', PLAIN)

    // a guard that lets everything through, written into the Safe's storage
    await chain.client().request({ method: 'anvil_setCode' as any, params: [GUARD, '0x00'] as any })
    await chain.client().request({ method: 'anvil_setStorageAt' as any, params: [safe, GUARD_SLOT, pad(GUARD, { size: 32 })] as any })
    await page.reload()
    await expect(tid(page, 'safe-guard')).toContainText(GUARD, { timeout: 30_000 })
    await tid(page, 'undo-guard').click()
    await expect(tid(page, 'undo-what')).toContainText('Removes the Safe’s guard', { timeout: 30_000 })
    await expect(tid(page, 'guard-line')).toHaveText('A guard can restrict what the Safe does, for example with limits or a delay. Removing it lifts whatever it enforced.')
    await expect(tid(page, 'undo-hold').locator('[data-s="rest"]')).toHaveText('Hold to sign and send', { timeout: 120_000 })
    await expect(tid(page, 'undo-hold-why')).toBeVisible()
    await expect(tid(page, 'undo-sign')).toHaveCount(0)
    await snap(page, '3-guard-hold')
    // a short press sends nothing
    await press(page, 'undo-hold', 300)
    await page.waitForTimeout(1_000)
    await expect(tid(page, 'done')).toHaveCount(0)
    expect(await slot(safe, GUARD_SLOT)).toBe(GUARD)
    await press(page, 'undo-hold', 2_000)
    await expect(tid(page, 'done')).toContainText('The relayer sent it: executed.', { timeout: 300_000 })
    expect(await slot(safe, GUARD_SLOT)).toBe(zeroAddress)
    await page.getByRole('button', { name: 'Back to the Safe' }).click()
    await expect(tid(page, 'safe-guard')).toHaveCount(0, { timeout: 30_000 })

    // another fallback handler: Safe's own put back
    await chain.client().request({ method: 'anvil_setStorageAt' as any, params: [safe, HANDLER_SLOT, pad(STRANGER, { size: 32 })] as any })
    await page.reload()
    await expect(tid(page, 'safe-handler')).toContainText(STRANGER, { timeout: 30_000 })
    await tid(page, 'undo-handler').click()
    await expect(tid(page, 'undo-what')).toContainText(`Makes ${HANDLER_141} the Safe’s fallback handler: Safe’s CompatibilityFallbackHandler 1.4.1`, { timeout: 30_000 })
    await expect(tid(page, 'relayer-cost')).toBeVisible({ timeout: 120_000 })
    await snap(page, '4-handler-check')
    await tid(page, 'undo-sign').click()
    await expect(tid(page, 'done')).toContainText('The relayer sent it: executed.', { timeout: 300_000 })
    expect(await slot(safe, HANDLER_SLOT)).toBe(HANDLER_141)
    await page.getByRole('button', { name: 'Back to the Safe' }).click()
    await expect(tid(page, 'safe-handler')).toHaveCount(0, { timeout: 30_000 })

    // from the queue, as Safe's app or another wallet would propose them
    const nonce = await chain.nonceOf(safe)
    async function queued(data: Hex) {
      const t = { to: safe, value: 0n, data, operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress }
      const hash = await chain.client().readContract({
        address: safe,
        abi: SAFE_ABI,
        functionName: 'getTransactionHash',
        args: [t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas, t.gasPrice, t.gasToken, t.refundReceiver, BigInt(nonce)],
      })
      svc.add(safe, { ...t, value: '0', safeTxGas: '0', baseGas: '0', gasPrice: '0', data, nonce }, hash)
      return hash
    }
    const removeModule = await queued(encodeFunctionData({ abi: SETTINGS, functionName: 'disableModule', args: [SENTINEL, PLAIN] }))
    const removeGuard = await queued(encodeFunctionData({ abi: SETTINGS, functionName: 'setGuard', args: [zeroAddress] }))
    const setGuard = await queued(encodeFunctionData({ abi: SETTINGS, functionName: 'setGuard', args: [STRANGER] }))
    const setHandler = await queued(encodeFunctionData({ abi: SETTINGS, functionName: 'setFallbackHandler', args: [STRANGER] }))

    // the queue: four entries at one nonce, only one of which can be executed; the removals' tags
    // aren't red, the takeovers' are
    // the Safe's screen is open already: read again
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/waiting`)
    await page.reload()
    await expect(tid(page, 'queue-competing')).toHaveAttribute('data-n', '4', { timeout: 60_000 })
    await expect(tid(page, 'queue-competing')).toHaveAttribute('data-nonce', String(nonce))
    const entry = (h: Hex) => page.locator(`[data-testid="queue-item"][data-hash="${h}" i]`)
    await expect(entry(removeModule).getByTestId('self-tag')).toHaveAttribute('data-tone', 'plain')
    await expect(entry(removeGuard).getByTestId('self-tag')).toHaveAttribute('data-tone', 'plain')
    await expect(entry(setGuard).getByTestId('self-tag')).toHaveAttribute('data-tone', 'red')
    await expect(entry(setHandler).getByTestId('self-tag')).toHaveAttribute('data-tone', 'red')
    await snap(page, '5-queue')

    // the guard's removal pays the relayer nothing: no Confirm, but the same change offered signed
    // to pay the relayer, as a hold (a guard); kept unsigned
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${removeGuard}`)
    await expect(tid(page, 'guard-line')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('This changes who or what controls the Safe')).toHaveCount(0)
    await expect(tid(page, 'resign-offer')).toHaveAttribute('data-signed', 'false', { timeout: 60_000 })
    await expect(tid(page, 'confirm')).toHaveCount(0)
    await expect(page.locator('[data-testid="hold-confirm"], [data-testid="last-key-hold"]')).toHaveCount(0)
    await expect(tid(page, 'takeover-refused')).toHaveCount(0)
    await expect(tid(page, 'nonce-keys')).toBeVisible()
    await tid(page, 'resign').click()
    await expect(tid(page, 'resign-keys')).toHaveAttribute('data-left', '2', { timeout: 120_000 })
    // the panel says which key it uses: the keys line above it doesn't say it again
    await expect(tid(page, 'nonce-keys')).toHaveCount(0)
    await expect(tid(page, 'resign-panel')).toHaveAttribute('data-nonce', String(nonce))
    await expect(tid(page, 'hold-resign').locator('[data-s="rest"]')).toHaveText('Hold to sign and send')
    await expect(tid(page, 'resign-sign')).toHaveCount(0)
    await expect(tid(page, 'reject')).toHaveCount(0)
    await tid(page, 'resign-keep').click()
    // Reject: a cancel at the nonce, proposed with the first key there
    await tid(page, 'reject').click()
    await tid(page, 'reject-sign').click()
    await expect(tid(page, 'rejected')).toContainText(`Proposed a cancel at nonce ${nonce}, signed with your first one-time key`, { timeout: 120_000 })
    const cancel = (await tid(page, 'rejected').getAttribute('data-hash')) as Hex

    // the module's removal: it competes with the cancel this browser signed, and signed again to
    // pay the relayer it uses the second and last key there, as a hold; then it is executed
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${removeModule}`)
    await expect(tid(page, 'tx-summary')).toContainText(`Removes the module ${PLAIN}`, { timeout: 30_000 })
    await expect(tid(page, 'self-tag')).toHaveAttribute('data-tone', 'plain')
    await expect(tid(page, 'competes-line')).toHaveAttribute('data-hashes', cancel.toLowerCase(), { timeout: 60_000 })
    await expect(tid(page, 'competes')).toContainText('Only one transaction per nonce is executed')
    // named by what it is, and linked (#91)
    await expect(tid(page, 'signed-at-link')).toHaveText('your cancel', { timeout: 60_000 })
    await expect(tid(page, 'signed-at-link')).toHaveAttribute('href', `#/safe/${SEPOLIA}/${safe}/tx/${cancel.toLowerCase()}`)
    // with Reject open, only what applies to the cancel: no competing box, one keys line (#91, #93)
    await tid(page, 'reject').click()
    await expect(tid(page, 'reject-panel')).toBeVisible()
    await expect(tid(page, 'competes')).toHaveCount(0)
    await expect(tid(page, 'nonce-keys')).toHaveCount(0)
    await expect(tid(page, 'keys-notice')).toHaveCount(1)
    await tid(page, 'tx-foot').getByRole('button', { name: 'Keep it' }).click()
    await expect(tid(page, 'competes')).toBeVisible()
    await expect(tid(page, 'resign-offer')).toHaveAttribute('data-signed', 'false')
    await expect(tid(page, 'resign')).toHaveText('Sign a copy that pays the relayer…')
    await expect(tid(page, 'confirm')).toHaveCount(0)
    await tid(page, 'resign').click()
    await expect(tid(page, 'resign-keys')).toHaveAttribute('data-left', '1', { timeout: 120_000 })
    await expect(tid(page, 'resign-keys')).toContainText(`second and last one-time key for nonce ${nonce}`)
    await expect(tid(page, 'last-key-hold').locator('[data-s="rest"]')).toHaveText('Hold to sign and send')
    await expect(tid(page, 'resign-sign')).toHaveCount(0)
    await snap(page, '6-queue-resign')
    await press(page, 'last-key-hold', 300)
    await page.waitForTimeout(1_000)
    await expect(tid(page, 'done')).toHaveCount(0)
    await press(page, 'last-key-hold', 2_000)
    await expect(tid(page, 'done')).toContainText('The relayer sent it: executed.', { timeout: 300_000 })
    // done: its copy was executed at the nonce; no keys line, no "used up" (#91)
    await expect(tid(page, 'copy-done')).toHaveText(`Done: its copy that pays the relayer was executed at nonce ${nonce}.`)
    await expect(page.locator('[data-testid="nonce-keys"], [data-testid="keys-notice"], [data-testid="nonce-used"], [data-testid="last-key-hold"]')).toHaveCount(0)
    expect(await modulesOf(safe)).toEqual([])
    expect(await chain.nonceOf(safe)).toBe(nonce + 1)
    // after a reload too: its copy, found by its receipt, named in place of "used up" (#91)
    await page.reload()
    await expect(tid(page, 'own-done')).toHaveText(`Done: your copy of it that pays the relayer was executed at nonce ${nonce}.`, { timeout: 60_000 })
    await expect(tid(page, 'own-done')).toHaveAttribute('data-kind', 'copy')
    await expect(page.locator('[data-testid="nonce-keys"], [data-testid="nonce-used"], [data-testid="reject"], [data-testid="replace"]')).toHaveCount(0)
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${cancel}`)
    await expect(tid(page, 'nonce-used')).toBeVisible({ timeout: 60_000 })
    await expect(tid(page, 'own-done')).toHaveCount(0)

    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${setGuard}`)
    await expect(tid(page, 'takeover-refused')).toContainText(`Winterlock doesn’t sign this. It calls the Safe itself (setGuard to ${STRANGER}).`, { timeout: 30_000 })
    // the reason first; the rule folded under it, all of it (#91)
    await expect(tid(page, 'takeover-refused')).not.toContainText(signed)
    await expect(tid(page, 'takeover-rule')).toContainText(signed)
    await expect(tid(page, 'takeover-rule').locator('p')).toBeHidden()
    // the module removal's copy took its nonce: said as it is, not as done (#91)
    await expect(tid(page, 'own-done')).toHaveText(`Instead of this one, your other transaction was executed at nonce ${nonce}.`, { timeout: 60_000 })
    await expect(tid(page, 'own-done')).toHaveAttribute('data-kind', 'other')
    await expect(tid(page, 'sig-count')).toBeVisible()
    await expect(tid(page, 'confirm')).toHaveCount(0)
    await expect(page.locator('[data-testid="hold-confirm"], [data-testid="last-key-hold"]')).toHaveCount(0)
    await snap(page, '7-queue-guard-refused')

    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${setHandler}`)
    await expect(tid(page, 'takeover-refused')).toContainText(`It calls the Safe itself (setFallbackHandler to ${STRANGER}).`, { timeout: 30_000 })
    await expect(tid(page, 'confirm')).toHaveCount(0)

    // a site asks to remove the module: refused
    await page.evaluate(
      async ({ safe, data }) => {
        const m = await import('/src/lib/dapp-ext.ts' as string)
        const site = { origin: 'https://dapp.test', chain: 11155111, safe, at: Date.now() }
        const w = window as any
        m.enqueue({ origin: site.origin, tabId: null }, site, { kind: 'tx', call: { to: safe, value: 0n, data } }).then(
          (r: unknown) => (w.answer = { result: r }),
          (e: any) => (w.answer = { error: { code: e.code, message: e.message } }),
        )
      },
      { safe, data: encodeFunctionData({ abi: SETTINGS, functionName: 'disableModule', args: [SENTINEL, PLAIN] }) },
    )
    await page.evaluate(() => (location.hash = '#/dapp'))
    await expect(tid(page, 'dapp-ask')).toBeVisible()
    await expect(tid(page, 'error')).toContainText('Winterlock doesn’t sign this. It calls the Safe itself (disableModule).', { timeout: 30_000 })
    await expect(tid(page, 'error')).toContainText('Winterlock signs no such call for a site or dapp')
    await snap(page, '8-site-refused')
    await tid(page, 'dapp-reject').click()
    await expect.poll(() => page.evaluate(() => (window as any).answer ?? null)).toEqual({ error: { code: 4001, message: 'The user rejected the request.' } })

    // the same through the site's provider, as a connected site asks: refused at once, before the
    // panel's list, and the panel says so on the Safe's screen until the member dismisses it
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await expect(tid(page, 'safe-settings')).toHaveAttribute('data-state', 'default', { timeout: 30_000 })
    const answer = await page.evaluate(
      async ({ safe, data }) => {
        const m = await import('/src/lib/dapp-ext.ts' as string)
        const site = { origin: 'https://dapp.test', chain: 11155111, safe, at: Date.now() }
        try {
          return { result: await m.answerSite({}, { origin: site.origin, tabId: 1 }, site, 'eth_sendTransaction', [{ from: safe, to: safe, data }]) }
        } catch (e: any) {
          return { error: { code: e.code } }
        }
      },
      { safe, data: encodeFunctionData({ abi: SETTINGS, functionName: 'disableModule', args: [SENTINEL, PLAIN] }) },
    )
    expect(answer).toEqual({ error: { code: 4001 } })
    const refused = tid(page, 'dapp-refused')
    await expect(refused).toHaveCount(1)
    await expect(refused).toHaveAttribute('data-origin', 'https://dapp.test')
    await expect(refused).toHaveAttribute('data-method', 'eth_sendTransaction')
    await expect(refused).toHaveAttribute('data-self', 'disableModule')
    // in words, its function's name in the title (#91)
    await expect(refused.getByTestId('dapp-refused-asked')).toContainText('itself to remove a module')
    await expect(refused.getByTestId('dapp-refused-asked')).toHaveAttribute('title', 'disableModule')
    await expect(refused).toHaveAttribute('data-safe', safe)
    await expect(refused).toHaveAttribute('data-count', '1')
    await expect(refused.getByTestId('dapp-refused-why')).toBeHidden()
    await refused.getByTestId('dapp-refused-fold').locator('summary').click()
    await expect(refused.getByTestId('dapp-refused-why')).toBeVisible()
    await expect(refused.getByTestId('dapp-refused-why')).toHaveAttribute('data-why', 'self')
    await expect(tid(page, 'dapp-ask')).toHaveCount(0)
    await expect(tid(page, 'dapp-bar')).toHaveCount(0)
    await snap(page, '9-site-refused-at-once')
    await tid(page, 'dapp-refused-dismiss').click()
    await expect(refused).toHaveCount(0)
    expect(await modulesOf(safe)).toEqual([])
  })
})
