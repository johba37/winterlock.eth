// Approvals and what can take a Safe over (lib/approvals.ts, lib/takeover.ts, lib/safe-settings.ts)
// on a local fork of Sepolia, with the relayer's build running against it and Safe's service played
// by fake-service.ts. The member's own Safe (lib/solo.ts):
//   - a site asks for an unlimited USDC approval: the panel says so in words, its warning before the
//     button that changes the amount, and the balance box lists the allowance; the member changes
//     the amount, the relayer quotes the changed call, and the Safe's allowance on the chain is the
//     new amount
//   - a site's EIP-2612 permit and Permit2 permit show as the approvals they are, their two dates
//     labelled and the typed data folded; the unlimited one is held to sign; rejected here (#80)
//   - the spender is named as a transfer's recipient is (#92, #87): no name and no code; a
//     look-alike of an address book entry; then its own entry's name
//   - another site asks to approve 2^256 - 2, as a call and as a permit: more than the token's total
//     supply, so unlimited in practice: the same warning, and the permit is held to sign (#89); a
//     permit for more than the wallet holds gets a line and no hold
//   - the Safe's screen and the join screen: its modules, guard and fallback handler, the defaults,
//     then a guard written into its storage
//   - from the queue: a call that enables a module and a refund to a stranger are refused with their
//     reasons and no button to confirm; a cancel as Safe's app makes it isn't refused, and is
//     offered signed to pay the relayer (#75)
// The sites' requests are put in the panel's queue directly (lib/dapp-ext.ts, enqueue), as the
// extension's content script would: the extension itself is e2e/extension-dapp.spec.ts's.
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
const USDC = getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238')
const PERMIT2 = getAddress('0x000000000022D473030F116dDEE9F6B43aC78BA3')
const SPENDER = getAddress('0x1fd721fe2c564ffcf6ef60ac7514fca1fea056a2')
/** the spender's ends, another middle: a look-alike of it */
const LOOKALIKE = getAddress('0x1fd7210000000000000000000000000000a056a2')
const HOLD = 2_000
const STRANGER = getAddress('0x5555555555555555555555555555555555555555')
const GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8'
const MAX = 2n ** 256n - 1n
const TOKEN = parseAbi(['function approve(address spender, uint256 amount) returns (bool)', 'function allowance(address owner, address spender) view returns (uint256)'])
const MODULES = parseAbi(['function enableModule(address module)'])

const snap = async (p: Page, name: string) => {
  if (!process.env.E2E_DIR) return
  // from the top: a full-page shot of a scrolled page shows the sticky title in its middle
  await p.evaluate(() => scrollTo(0, 0))
  await shot(p, `${process.env.E2E_DIR}/shots`, `guards-${name}`)
}

/** A site's request in the panel's queue, as the extension's content script puts it there; its
 * answer is kept in the page under `key`. `want` is built in the page from `spec`. */
async function ask(p: Page, safe: Address, key: string, spec: { tx?: { to: Address; data: Hex }; typed?: unknown }, origin = 'https://dapp.test') {
  await p.evaluate(
    async ({ safe, key, spec, origin }) => {
      const m = await import('/src/lib/dapp-ext.ts' as string)
      const site = { origin, chain: 11155111, safe, at: Date.now() }
      const want = spec.tx
        ? { kind: 'tx', call: { to: spec.tx.to, value: 0n, data: spec.tx.data } }
        : { kind: 'message', method: 'eth_signTypedData_v4', ...m.typedMessage([safe, JSON.stringify(spec.typed)], safe, 11155111) }
      const w = window as any
      w.answers ??= {}
      m.enqueue({ origin: site.origin, tabId: null }, site, want).then(
        (r: unknown) => (w.answers[key] = { result: r }),
        (e: any) => (w.answers[key] = { error: { code: e.code, message: e.message } }),
      )
    },
    { safe, key, spec, origin },
  )
  // the queue lives in the page: a hash change, not a reload
  await p.evaluate(() => (location.hash = '#/dapp'))
  await expect(tid(p, 'dapp-ask')).toBeVisible()
}

const answerOf = (p: Page, key: string) => p.evaluate((k) => (window as any).answers?.[k] ?? null, key)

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

/** An entry in the address book, through Settings: the queue lives in the page, so a hash change.
 * `hold`: the entry looks like another, and is added with the hold. */
async function addToBook(p: Page, address: Address, name: string, hold = false) {
  await p.evaluate(() => (location.hash = '#/settings'))
  const before = await tid(p, 'book-entry').count()
  await tid(p, 'book-address-input').fill(address)
  await tid(p, 'book-name-input').fill(name)
  await tid(p, 'book-save').click()
  if (hold) await press(p, 'book-save-anyway', HOLD)
  await expect(tid(p, 'book-entry')).toHaveCount(before + 1)
}

test.describe('Approvals and what can take a Safe over', () => {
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

  test('an approval changed before signing, permits shown, the Safe’s settings, refusals from the queue', async ({ page, baseURL }) => {
    test.setTimeout(900_000)
    // the side panel's own size
    await page.setViewportSize({ width: 360, height: 864 })
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    await svc.install(page)
    await useLocalRpc(page, baseURL!, chain.url)
    await useRelayer(page, baseURL!, relayer.url)
    await newWords(page, baseURL!)
    await pairHere(page, 1)
    await page.goto(`${baseURL}/#/`)
    await tid(page, 'make-own').click()
    await expect(tid(page, 'to-create')).toBeVisible({ timeout: 30_000 })
    const safe = getAddress((await tid(page, 'safe-address').getAttribute('data-value'))!)
    await chain.setBalance(safe, parseEther('0.05'))

    // a site asks for an unlimited approval: said in words, with its warning
    await ask(page, safe, 'approve', { tx: { to: USDC, data: encodeFunctionData({ abi: TOKEN, functionName: 'approve', args: [SPENDER, MAX] }) } })
    const summary = tid(page, 'dapp-ask').getByTestId('tx-summary')
    await expect(summary).toHaveAttribute('data-unlimited', 'yes')
    await expect(summary).toContainText('an unlimited amount of USDC', { timeout: 30_000 })
    // the spender, short, the whole address on hover; under the summary, what Winterlock knows of
    // it, as of a transfer's recipient: no name, and no code (#92, point 1)
    await expect(summary.locator(`[data-address="${SPENDER}"]`)).toHaveText('0x1FD721…A056A2')
    const spender = tid(page, 'dapp-ask').getByTestId('spender')
    await expect(spender).toHaveAttribute('data-source', 'none', { timeout: 30_000 })
    await expect(spender).toHaveAttribute('data-code', 'account')
    await expect(spender).toHaveText(
      'Winterlock knows no name for the spender: it isn’t in your address book or the registry, and it has no ENS name. It has no code: an ordinary account, so whoever holds its key can use the allowance.',
    )
    await expect(tid(page, 'spender-name')).toHaveCount(0)
    // the member's own wallet is "your wallet" (#80, point 10)
    await expect(summary).toContainText('from your wallet')
    // the warning comes before the button that answers it (#80, point 3)
    const warning = tid(page, 'approval-warning')
    await expect(warning).toHaveText('Unlimited allowance: the spender may take all of this token your wallet holds now or receives later, until the allowance is changed')
    expect(await warning.evaluate((w) => !!(w.compareDocumentPosition(document.querySelector('[data-testid="approval-change"]')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true)
    // under "Change the amount", the amount in the member's words, not "the call's" (#92, point 4)
    await expect(tid(page, 'approval-edit-note')).toHaveText(
      'A new amount replaces only the amount the site asked for, here in this browser. With a lower amount the site’s next step may fail, or it asks again. The relayer then quotes the transaction again before you sign.',
    )
    await expect(tid(page, 'decode-warning')).toHaveCount(0)
    await expect(tid(page, 'create-first')).toBeVisible({ timeout: 60_000 })
    await tid(page, 'create-safe').click()
    await expect(tid(page, 'relayer-cost')).toHaveAttribute('data-nonce', '0', { timeout: 300_000 })
    // the balance box lists the allowance beside the fee (#80, point 1)
    const allowance = tid(page, 'balance-change-allowance')
    await expect(allowance).toHaveAttribute('data-unlimited', 'yes', { timeout: 60_000 })
    await expect(allowance).toHaveAttribute('data-spender', SPENDER)
    await expect(allowance).toContainText('Allows 0x1FD721…A056A2 to take: unlimited USDC')
    await expect(tid(page, 'balance-change-fee')).toBeVisible()
    await snap(page, '1-unlimited')

    // the member changes the amount: the call is quoted again, with the new amount only
    await tid(page, 'approval-change').click()
    await tid(page, 'approval-amount-input').fill('1.5')
    await tid(page, 'approval-apply').click()
    await expect(summary).toHaveAttribute('data-unlimited', 'no')
    await expect(summary).toContainText('1.5 USDC')
    await expect(tid(page, 'approval-changed')).toContainText('The request asked for an unlimited amount.')
    await expect(tid(page, 'approval-warning')).toHaveCount(0)
    // putting the site's amount back is a link, not a button as large as "Change the amount" (#80, point 8)
    await expect(tid(page, 'approval-reset')).toHaveClass(/link/)
    await expect(tid(page, 'relayer-cost')).toHaveAttribute('data-nonce', '0', { timeout: 120_000 })
    await expect(tid(page, 'balance-change-allowance')).toHaveAttribute('data-unlimited', 'no', { timeout: 60_000 })
    await expect(tid(page, 'balance-change-allowance')).toHaveAttribute('data-amount', '1500000')
    await expect(tid(page, 'balance-change-allowance')).toContainText('to take: 1.5 USDC')
    await snap(page, '2-changed')
    await tid(page, 'sign-send').click()
    await expect.poll(() => answerOf(page, 'approve'), { timeout: 300_000 }).not.toBeNull()
    expect((await answerOf(page, 'approve')).result).toMatch(/^0x[0-9a-f]{64}$/)
    await expect.poll(() => chain.client().readContract({ address: USDC, abi: TOKEN, functionName: 'allowance', args: [safe, SPENDER] }), { timeout: 60_000 }).toBe(1_500_000n)

    // another site asks to approve 2^256 - 2: not the largest number, but more than all USDC that
    // exists, so unlimited in practice, with the same warning (#89). Another site's, as this one's
    // rejections count towards holding the site back (lib/quiet.ts)
    const OTHER = 'https://other.test'
    const ALMOST = MAX - 1n
    await ask(page, safe, 'approve-supply', { tx: { to: USDC, data: encodeFunctionData({ abi: TOKEN, functionName: 'approve', args: [SPENDER, ALMOST] }) } }, OTHER)
    await expect(summary).toHaveAttribute('data-unlimited-by', 'supply', { timeout: 30_000 })
    await expect(summary).toHaveAttribute('data-unlimited', 'yes')
    // the request's own lines: the panel may also show the last answer's transaction (#79)
    const asked = tid(page, 'dapp-ask')
    await expect(asked.getByTestId('approval-amount')).toHaveText('a practically unlimited amount of USDC (more than all of this token that exists)')
    await expect(asked.getByTestId('approval-warning')).toHaveText('Unlimited allowance: the spender may take all of this token your wallet holds now or receives later, until the allowance is changed')
    await expect(asked.getByTestId('decode-warning')).toHaveCount(0)
    // the balance box lists it as unlimited in practice, with no line for what the wallet holds
    const supplyLine = asked.getByTestId('balance-change-allowance')
    await expect(supplyLine).toHaveAttribute('data-unlimited-by', 'supply', { timeout: 300_000 })
    await expect(supplyLine).toContainText('to take: practically unlimited USDC (more than all of this token that exists)')
    await expect(asked.getByTestId('balance-change-above-held')).toHaveCount(0)
    await snap(page, '2b-supply')
    await tid(page, 'dapp-reject').click()
    await expect.poll(() => answerOf(page, 'approve-supply')).toEqual({ error: { code: 4001, message: 'The user rejected the request.' } })
    // the same as a permit: held to sign, Reject first, as an unlimited permit is
    const almostPermit = {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        Permit: [
          { name: 'owner', type: 'address' },
          { name: 'spender', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
      primaryType: 'Permit',
      domain: { name: 'USDC', version: '2', chainId: SEPOLIA, verifyingContract: USDC },
      message: { owner: safe, spender: SPENDER, value: ALMOST.toString(), nonce: '0', deadline: '1893456000' },
    }
    await ask(page, safe, 'permit-supply', { typed: almostPermit }, OTHER)
    await expect(tid(page, 'permit')).toHaveAttribute('data-unlimited-by', 'supply', { timeout: 30_000 })
    await expect(tid(page, 'permit')).toContainText('a practically unlimited amount of USDC (more than all of this token that exists)')
    await expect(tid(page, 'permit-warning')).toHaveText('Unlimited allowance: the spender may take all of this token your wallet holds now or receives later, until the allowance is changed')
    await expect(tid(page, 'dapp-buttons')).toHaveAttribute('data-hold', 'unlimited')
    await expect(tid(page, 'dapp-sign')).toHaveCount(0)
    await expect(tid(page, 'dapp-sign-hold')).toHaveClass(/secondary/)
    await expect(tid(page, 'dapp-reject')).not.toHaveClass(/secondary/)
    await expect(tid(page, 'permit-no-change')).toBeVisible()
    await expect(tid(page, 'permit-above-held')).toHaveCount(0)
    await snap(page, '2c-permit-supply')
    await tid(page, 'dapp-reject').click()
    await expect.poll(() => answerOf(page, 'permit-supply')).toEqual({ error: { code: 4001, message: 'The user rejected the request.' } })

    // a site's permits: shown as approvals, nothing refused; the member rejects them here
    const permit = {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        Permit: [
          { name: 'owner', type: 'address' },
          { name: 'spender', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
      primaryType: 'Permit',
      domain: { name: 'USDC', version: '2', chainId: SEPOLIA, verifyingContract: USDC },
      message: { owner: safe, spender: SPENDER, value: MAX.toString(), nonce: '0', deadline: '1893456000' },
    }
    // an address book entry the spender only looks like: the recipients' look-alike warning (#92)
    await addToBook(page, LOOKALIKE, 'Dex')
    await ask(page, safe, 'permit', { typed: permit })
    const alike = tid(page, 'spender-look-alike')
    await expect(alike).toHaveAttribute('data-address', LOOKALIKE, { timeout: 30_000 })
    await expect(alike.locator('p').first()).toHaveText(
      'The spender only looks like “Dex” in your address book: it starts with the same 6 characters after 0x and ends with the same 6, but it is another address: the marked characters differ. An address can be made to look like one you know. Compare every character before you sign.',
    )
    await expect(alike.getByTestId('look-alike-compare').locator('mark').first()).toBeVisible()
    await expect(tid(page, 'spender')).toHaveAttribute('data-source', 'none')
    await expect(tid(page, 'permit')).toHaveAttribute('data-kind', 'eip2612')
    await expect(tid(page, 'permit')).toHaveAttribute('data-unlimited', 'yes')
    await expect(tid(page, 'permit')).toContainText('an unlimited amount of USDC', { timeout: 30_000 })
    await expect(tid(page, 'permit')).toContainText('from your wallet')
    // its two dates, labelled (#80, point 5)
    await expect(tid(page, 'permit-signature-until')).toHaveText('until 2030-01-01 00:00 UTC')
    await expect(tid(page, 'permit-allowance-ends')).toHaveText('never on its own (it stays until it is changed)')
    // an unlimited permit: held to sign, Sign not the first button, and why its amount can't change (#80, point 2)
    await expect(tid(page, 'dapp-sign')).toHaveCount(0)
    await expect(tid(page, 'dapp-buttons')).toHaveAttribute('data-hold', 'unlimited')
    await expect(tid(page, 'dapp-sign-hold')).toHaveClass(/secondary/)
    await expect(tid(page, 'permit-no-change')).toBeVisible()
    // the typed data, with its 78-digit number, is folded; unfolded, the number is "unlimited" (#80, point 7)
    await expect(tid(page, 'typed-raw')).not.toHaveAttribute('open')
    await expect(page.getByText('115792089237316195423570985008687907853269984665640564039457584007913129639935')).toBeHidden()
    await snap(page, '3-permit')
    await tid(page, 'typed-raw').locator('summary').click()
    await expect(tid(page, 'typed-raw').locator('[data-testid="typed-value"][data-field="value"]')).toHaveAttribute('data-kind', 'unlimited')
    await tid(page, 'dapp-reject').click()
    await expect.poll(() => answerOf(page, 'permit')).toEqual({ error: { code: 4001, message: 'The user rejected the request.' } })

    const single = {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        PermitSingle: [
          { name: 'details', type: 'PermitDetails' },
          { name: 'spender', type: 'address' },
          { name: 'sigDeadline', type: 'uint256' },
        ],
        PermitDetails: [
          { name: 'token', type: 'address' },
          { name: 'amount', type: 'uint160' },
          { name: 'expiration', type: 'uint48' },
          { name: 'nonce', type: 'uint48' },
        ],
      },
      primaryType: 'PermitSingle',
      domain: { name: 'Permit2', chainId: SEPOLIA, verifyingContract: PERMIT2 },
      message: { details: { token: USDC, amount: '2500000', expiration: '1900000000', nonce: '0' }, spender: SPENDER, sigDeadline: '1893456000' },
    }
    // the spender's own entry: its name in the summary, and where the name comes from (#92, #87)
    await addToBook(page, SPENDER, 'Swap', true)
    await ask(page, safe, 'permit2', { typed: single })
    await expect(tid(page, 'spender-name')).toHaveText('“Swap”', { timeout: 30_000 })
    await expect(tid(page, 'spender')).toHaveAttribute('data-source', 'book')
    await expect(tid(page, 'spender')).toHaveText('The spender is “Swap” in your address book. It has no code: an ordinary account, so whoever holds its key can use the allowance.')
    await expect(tid(page, 'spender-look-alike')).toHaveCount(0)
    await expect(tid(page, 'permit')).toHaveAttribute('data-kind', 'permit2')
    await expect(tid(page, 'permit')).toHaveAttribute('data-unlimited', 'no')
    await expect(tid(page, 'permit')).toContainText('2.5 USDC', { timeout: 30_000 })
    // more than the wallet holds now: one line, and Sign as usual, no hold (#89)
    await expect(tid(page, 'permit-above-held')).toHaveText('More than your wallet holds now: the spender may also take what it receives later, up to this amount.')
    await expect(tid(page, 'permit-above-held')).toHaveAttribute('data-token', USDC)
    await expect(tid(page, 'dapp-sign')).toBeEnabled()
    await expect(tid(page, 'dapp-buttons')).not.toHaveAttribute('data-hold', /./)
    // one line before Sign; the rest folded with the EIP-1271 note (#92, point 3)
    await expect(tid(page, 'permit-line')).toHaveText('A permit is a signature, not a transaction: once signed, it can be used until its deadline without asking you again.')
    await expect(tid(page, 'permit-no-change')).toHaveCount(0)
    await expect(tid(page, 'permit-facts')).toBeHidden()
    await expect(tid(page, 'permit-facts')).toHaveText('No queue shows it, since it isn’t a transaction.')
    await expect(tid(page, 'dapp-signature-note')).not.toHaveAttribute('open')
    // one summary, both dates labelled; the typed data and the registry's reading folded (#80, point 5)
    await expect(tid(page, 'permit-allowance-ends')).toHaveText('2030-03-17 17:46 UTC')
    await expect(tid(page, 'permit-signature-until')).toHaveText('until 2030-01-01 00:00 UTC')
    await expect(tid(page, 'typed-raw')).toHaveAttribute('data-read', 'yes', { timeout: 30_000 })
    await expect(tid(page, 'readable')).toBeHidden()
    await expect(tid(page, 'dapp-sign')).toBeInViewport()
    await snap(page, '4-permit2')
    // unfolded: Permit2 by its own name at the head of the description, the registry's owner in its
    // tip (#80, point 6); the block doesn't name it again
    await tid(page, 'typed-raw').locator('summary').click()
    const name = tid(page, 'readable-message').getByTestId('readable-registry-name').first()
    await expect(name.locator('strong')).toHaveText('Permit2')
    await expect(name).toContainText('which names Uniswap as its owner')
    await expect(tid(page, 'readable').locator(`[data-testid="readable-name"][data-address="${PERMIT2}"]`)).toHaveCount(0)
    await snap(page, '4-permit2-open')
    await tid(page, 'dapp-reject').click()
    await expect.poll(() => answerOf(page, 'permit2')).not.toBeNull()

    // the Safe's screen and the join screen: no module, no guard, Safe's fallback handler
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await expect(tid(page, 'safe-settings')).toHaveAttribute('data-state', 'default', { timeout: 30_000 })
    await expect(tid(page, 'safe-settings')).toContainText('Safe’s CompatibilityFallbackHandler 1.4.1')
    await page.goto(`${baseURL}/#/join/${safe}`)
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 30_000 })
    await expect(tid(page, 'safe-settings')).toHaveAttribute('data-state', 'default')
    // a guard written into its storage is said plainly, on both
    await chain.client().request({ method: 'anvil_setStorageAt' as any, params: [safe, GUARD_SLOT, pad(STRANGER, { size: 32 })] as any })
    await page.reload()
    await expect(tid(page, 'safe-settings')).toHaveAttribute('data-state', 'other', { timeout: 30_000 })
    await expect(tid(page, 'safe-guard')).toContainText(STRANGER)
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await expect(tid(page, 'safe-settings')).toHaveAttribute('data-state', 'other', { timeout: 30_000 })
    await snap(page, '5-guard')
    await chain.client().request({ method: 'anvil_setStorageAt' as any, params: [safe, GUARD_SLOT, pad('0x0', { size: 32 })] as any })

    // from the queue: what Winterlock didn't build, as Safe's app or another wallet would propose it
    const nonce = await chain.nonceOf(safe)
    async function queued(f: { to: Address; value?: bigint; data?: Hex; gasPrice?: bigint; baseGas?: bigint; refundReceiver?: Address }) {
      const t = { to: f.to, value: f.value ?? 0n, data: f.data ?? '0x', operation: 0, safeTxGas: 0n, baseGas: f.baseGas ?? 0n, gasPrice: f.gasPrice ?? 0n, gasToken: zeroAddress, refundReceiver: f.refundReceiver ?? zeroAddress }
      const hash = await chain.client().readContract({
        address: safe,
        abi: SAFE_ABI,
        functionName: 'getTransactionHash',
        args: [t.to, t.value, t.data as Hex, t.operation, t.safeTxGas, t.baseGas, t.gasPrice, t.gasToken, t.refundReceiver, BigInt(nonce)],
      })
      svc.add(safe, { ...t, value: t.value.toString(), safeTxGas: '0', baseGas: t.baseGas.toString(), gasPrice: t.gasPrice.toString(), data: t.data === '0x' ? null : (t.data as Hex), nonce }, hash)
      return hash
    }
    const module = await queued({ to: safe, data: encodeFunctionData({ abi: MODULES, functionName: 'enableModule', args: [STRANGER] }) })
    const refund = await queued({ to: STRANGER, value: 1n, gasPrice: 10n ** 9n, baseGas: 60_000n, refundReceiver: STRANGER })
    const cancel = await queued({ to: safe })

    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${module}`)
    await expect(tid(page, 'takeover-refused')).toContainText('Winterlock doesn’t sign this. It calls the Safe itself (enableModule).', { timeout: 30_000 })
    await expect(tid(page, 'sig-count')).toBeVisible()
    await expect(tid(page, 'confirm')).toHaveCount(0)
    await expect(tid(page, 'reject')).toBeVisible()
    await snap(page, '6-module-refused')

    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${refund}`)
    await expect(tid(page, 'takeover-refused')).toContainText(`Its gas refund pays ${STRANGER}, in ETH.`, { timeout: 30_000 })
    await expect(tid(page, 'confirm')).toHaveCount(0)

    // a cancel as Safe's app makes it, paying the relayer nothing: not refused, and as the wallet
    // needs one signature, offered signed to pay the relayer in place of Confirm (#75); nothing is
    // signed here
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${cancel}`)
    await expect(tid(page, 'sig-count')).toBeVisible({ timeout: 30_000 })
    await expect(tid(page, 'takeover-refused')).toHaveCount(0)
    await expect(tid(page, 'resign-offer')).toHaveAttribute('data-signed', 'false', { timeout: 60_000 })
    await expect(tid(page, 'confirm')).toHaveCount(0)
    await expect(tid(page, 'sig-count')).toHaveAttribute('data-valid', '0')
  })
})
