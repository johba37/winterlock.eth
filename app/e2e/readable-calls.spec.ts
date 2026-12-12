// What a transaction's calls and a site's typed message are meant to do (screens/readable.tsx), on a
// local fork of Sepolia with the relayer's build running against it and Safe's service played by
// fake-service.ts:
//   - the transaction screen: a batch from the other owner of a 2-of-2 Safe, with a WETH deposit
//     the bundled ERC-7730 registry reads, a call the bundled selector list names as a guess, a
//     call nothing names (shown raw), and a transfer to an address with an ENS name, read over the
//     member's RPC only; then 4byte.directory switched on in Settings: asked with two bytes of the
//     selector, its name shown as a guess;
//   - the requests of a site: a call the registry reads, and Permit2's typed message, the token's
//     symbol read from the chain, in the fold under the permit's summary; the spender by its ENS
//     name in the summary (#87).
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { type Page, expect, test } from './fixtures'
import { type Address, encodeAbiParameters, encodeFunctionData, erc20Abi, getAddress, parseAbi, parseEther, toFunctionSelector, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { batchTx } from '../src/lib/safe'
import { newWords, pairHere, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { LocalChain, shot, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SEPOLIA = 11155111
const WETH = getAddress('0xfff9976782d46cc05630d1f6ebab18b2324d6b14')
const PERMIT2 = getAddress('0x000000000022d473030f116ddee9f6b43ac78ba3')
const UNIVERSAL_RESOLVER = '0xeeeeeeee14d718c2b47d9923deab1335e144eeee'
const BOB = getAddress('0x000000000000000000000000000000000000b0b0')
const NOBODY = getAddress('0x0000000000000000000000000000000000c0ffee')
/** a function no bundled list names, which the stand-in for 4byte.directory knows */
const POKE = 'pokeTheBear(uint256)'

/** The member's RPC answers BOB's ENS name; everything else goes to the fork. Returns what was asked
 * of the Universal Resolver. */
async function ensOnRpc(p: Page, rpc: string): Promise<string[]> {
  const asked: string[] = []
  const name = encodeAbiParameters([{ type: 'string' }, { type: 'address' }, { type: 'address' }], ['alice.eth', zeroAddress, zeroAddress])
  await p.route(
    (u) => u.origin === new URL(rpc).origin,
    async (r) => {
      const body = r.request().method() === 'POST' ? JSON.parse(r.request().postData() ?? 'null') : null
      if (body && !Array.isArray(body) && body.method === 'eth_call' && String(body.params?.[0]?.to).toLowerCase() === UNIVERSAL_RESOLVER) {
        const data = String(body.params[0].data)
        asked.push(data)
        if (data.toLowerCase().includes(BOB.slice(2).toLowerCase()))
          return r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: name }) })
      }
      return r.continue()
    },
  )
  return asked
}

test.describe('readable calls', () => {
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

  test('the transaction screen and a site’s requests', async ({ page: p, baseURL }) => {
    test.setTimeout(600_000)
    // the side panel's width (#78)
    await p.setViewportSize({ width: 360, height: 760 })
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    await svc.install(p)
    await useLocalRpc(p, baseURL!, chain.url)
    await useRelayer(p, baseURL!, relayer.url)
    const ensAsked = await ensOnRpc(p, chain.url)
    const fourByte: string[] = []
    await p.route('https://www.4byte.directory/**', (r) => {
      fourByte.push(r.request().url())
      const hex = toFunctionSelector(`function ${POKE}`)
      return r.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify({ count: 1, next: null, results: [{ id: 7, text_signature: POKE, hex_signature: hex }] }),
      })
    })
    const { owner } = await newWords(p, baseURL!)
    await pairHere(p, 1)

    // the other owner proposes a batch at Safe's service
    const other = privateKeyToAccount(generatePrivateKey())
    const safe: Address = await chain.createSafe([owner, other.address], 51n, 2n)
    const poke = encodeFunctionData({ abi: parseAbi([`function ${POKE}`]), functionName: 'pokeTheBear', args: [3n] })
    const t = batchTx(
      [
        { to: WETH, value: parseEther('0.1'), data: '0xd0e30db0' },
        { to: NOBODY, value: 0n, data: '0xd0e30db0' },
        { to: NOBODY, value: 0n, data: poke },
        { to: WETH, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [BOB, parseEther('0.05')] }) },
      ],
      0n,
    )
    const hash = await chain.hashOf(safe, t.to, t.value, t.data, t.operation, 0)
    svc.add(safe, { to: t.to, value: '0', data: t.data, operation: 1, safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: 0 }, hash)

    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${hash}`)
    await expect(tid(p, 'tx-summary').first()).toBeVisible({ timeout: 60_000 })
    const block = tid(p, 'readable')
    await expect(block).toBeVisible({ timeout: 30_000 })
    // each call's description or guess is with the call in the list (#78), not in the block below
    const calls = p.getByTestId('batch-call')
    const parts = p.getByTestId('readable-part')
    await expect(parts).toHaveCount(3)
    await expect(block.getByTestId('readable-part')).toHaveCount(0)
    for (const i of [0, 1, 2]) await expect(calls.nth(i).getByTestId('readable-part')).toHaveCount(1)
    await expect(calls.nth(3).getByTestId('readable-part')).toHaveCount(0)
    // the deposit, read with the registry's WETH descriptor
    await expect(parts.nth(0)).toHaveAttribute('data-read', 'yes')
    await expect(parts.nth(0).getByTestId('readable-intent')).toHaveText('Wrap')
    await expect(parts.nth(0)).toContainText('0.1 ETH')
    // where descriptions come from: once on the screen, in the block (#78)
    await expect(p.getByTestId('readable-source')).toHaveCount(1)
    await expect(block.getByTestId('readable-source')).toBeVisible()
    // the same function at an address the registry doesn't bind: a guess from the bundled list
    await expect(parts.nth(1)).toHaveAttribute('data-read', 'no')
    await expect(parts.nth(1).getByTestId('readable-why')).toHaveAttribute('data-why', 'none')
    await expect(parts.nth(1).getByTestId('readable-guess')).toContainText('deposit()')
    await expect(parts.nth(1).getByTestId('readable-guess')).toContainText('this is a guess at the function’s name, not what the contract does')
    // nothing names the third: its selector, and the raw call stays in the decoded batch
    const sel = poke.slice(0, 10)
    await expect(parts.nth(2).getByTestId('readable-unnamed')).toContainText(sel)
    await expect(p.getByTestId('batch-call').nth(2)).toContainText('raw call')
    // the batch's jargon is folded (#79)
    await expect(tid(p, 'batch-how').locator('p')).toBeHidden()
    // a description wins, in the call list at the top too (#76, #78): the deposit isn't "can't say",
    // and its "Not decoded" is gone; the guessed one says its guess; the third stays raw
    await expect(calls.nth(0).getByTestId('tx-summary')).toHaveAttribute('data-named', 'described')
    await expect(calls.nth(1).getByTestId('tx-summary')).toHaveAttribute('data-named', 'guess')
    await expect(calls.nth(2).getByTestId('tx-summary')).not.toHaveAttribute('data-named', /./)
    await expect(p.locator('[data-testid="decode-warning"][data-not-decoded="yes"]')).toHaveCount(2)
    // each under its own call, as on a site's batch (#87)
    for (const [i, n] of [[0, 0], [1, 1], [2, 1], [3, 0]]) await expect(calls.nth(i).locator('[data-testid="decode-warning"][data-not-decoded="yes"]')).toHaveCount(n)
    // the described deposit's fold: its data is only the selector, said on the call's line already (#87)
    await calls.nth(0).getByTestId('raw-call').locator('summary').click()
    await expect(calls.nth(0).getByTestId('raw-call')).toContainText('function 0xd0e30db0.')
    await expect(calls.nth(0).getByTestId('raw-call-data')).toHaveCount(0)
    // the recipient's ENS name, over the member's RPC, over the recipient; the registry's name for
    // WETH at the head of its description; the block doesn't name them again
    await expect(calls.nth(3).locator(`[data-testid="tx-to"][data-address="${BOB}"]`)).toContainText('alice.eth')
    await expect(parts.nth(0).getByTestId('readable-registry-name')).toContainText('WETH')
    await expect(block.getByTestId('readable-name')).toHaveCount(0)
    expect(ensAsked.length).toBeGreaterThan(0)
    expect(fourByte).toEqual([])
    if (process.env.E2E_DIR) await shot(p, `${process.env.E2E_DIR}/shots`, 'readable-tx')

    // 4byte.directory, switched on: asked with the selector's first two bytes only
    await p.goto(`${baseURL}/#/settings`)
    await expect(tid(p, 'service-switch-selector-names')).not.toBeChecked()
    await expect(tid(p, 'service-selector-names')).toContainText('Off until you switch it on.')
    await tid(p, 'service-switch-selector-names').check()
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${hash}`)
    await expect(tid(p, 'readable-part').nth(2).getByTestId('readable-guess')).toContainText(POKE, { timeout: 30_000 })
    await expect(tid(p, 'readable-part').nth(2).getByTestId('readable-guess')).toContainText('4byte.directory, where anyone can add a name')
    // its value, with what kind of value it is (#78)
    await expect(tid(p, 'readable-part').nth(2).getByTestId('guess-value')).toHaveAttribute('data-type', 'uint256')
    await expect(tid(p, 'readable-part').nth(2).getByTestId('guess-value').locator('code')).toHaveText('3')
    expect(fourByte).toEqual([`https://www.4byte.directory/api/v1/signatures/?hex_signature=${sel.slice(0, 6)}`])
    // its 4byte guess names the third in the call list too (#78)
    await expect(tid(p, 'batch-call').nth(2).getByTestId('tx-summary')).toHaveAttribute('data-named', 'guess')

    // a site's transaction: the panel's request screen reads it too
    await p.goto(`${baseURL}/#/`)
    await p.evaluate(
      async ({ safe, weth }) => {
        const { enqueue } = await import('/src/lib/dapp-ext.ts' as string)
        const site = { origin: 'https://dapp.example', chain: 11155111, safe, at: Date.now() }
        enqueue({ origin: site.origin, tabId: null }, site, { kind: 'tx', call: { to: weth, value: 10n ** 17n, data: '0xd0e30db0' } }).catch(() => {})
        location.hash = '#/dapp'
      },
      { safe, weth: WETH },
    )
    await expect(tid(p, 'dapp-ask')).toBeVisible()
    await expect(tid(p, 'tx-summary').getByTestId('readable-intent')).toHaveText('Wrap', { timeout: 30_000 })
    await expect(tid(p, 'tx-summary')).toHaveAttribute('data-named', 'described')
    await expect(tid(p, 'readable-source')).toHaveCount(1)
    await tid(p, 'dapp-reject').click()

    // a call nothing describes: no note on where descriptions come from (#87); from another site, as
    // three rejections within two minutes would quiet this one (lib/quiet.ts)
    await p.evaluate(
      async ({ safe, to, data }) => {
        const { enqueue } = await import('/src/lib/dapp-ext.ts' as string)
        const site = { origin: 'https://other.example', chain: 11155111, safe, at: Date.now() }
        enqueue({ origin: site.origin, tabId: null }, site, { kind: 'tx', call: { to, value: 0n, data } }).catch(() => {})
        location.hash = '#/dapp'
      },
      { safe, to: NOBODY, data: poke },
    )
    await expect(tid(p, 'readable-why')).toHaveAttribute('data-why', 'none', { timeout: 30_000 })
    await expect(tid(p, 'readable-source')).toHaveCount(0)
    await tid(p, 'dapp-reject').click()

    // the same four calls as a site's wallet_sendCalls: each described or guessed with its call, and
    // what they would move (#78)
    await p.goto(`${baseURL}/#/`)
    await p.evaluate(
      async ({ safe, calls }) => {
        const { enqueue } = await import('/src/lib/dapp-ext.ts' as string)
        const site = { origin: 'https://dapp.example', chain: 11155111, safe, at: Date.now() }
        enqueue({ origin: site.origin, tabId: null }, site, { kind: 'calls', calls: calls.map((c: any) => ({ ...c, value: BigInt(c.value) })) }).catch(() => {})
        location.hash = '#/dapp'
      },
      { safe, calls: [{ to: WETH, value: String(parseEther('0.1')), data: '0xd0e30db0' }, { to: NOBODY, value: '0', data: '0xd0e30db0' }, { to: NOBODY, value: '0', data: poke }, { to: WETH, value: '0', data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [BOB, parseEther('0.05')] }) }] },
    )
    const asked = p.getByTestId('ask-call')
    await expect(asked).toHaveCount(4)
    await expect(asked.nth(0).getByTestId('tx-summary')).toHaveAttribute('data-named', 'described', { timeout: 30_000 })
    await expect(asked.nth(0).getByTestId('readable-intent')).toHaveText('Wrap')
    await expect(asked.nth(1).getByTestId('tx-summary')).toHaveAttribute('data-named', 'guess')
    await expect(asked.nth(0).locator('[data-testid="decode-warning"][data-not-decoded="yes"]')).toHaveCount(0)
    await expect(asked.nth(1).locator('[data-testid="decode-warning"][data-not-decoded="yes"]')).toHaveCount(1)
    await expect(tid(p, 'readable-source')).toHaveCount(1)
    await expect(tid(p, 'balance-changes')).toBeVisible({ timeout: 30_000 })
    // the Safe short, whole in its title, as on a single request (#87)
    await expect(tid(p, 'dapp-account').locator('code')).toHaveAttribute('title', safe)
    // one sentence before "Add to batch", the fee and the site's answer folded under it (#87)
    await expect(tid(p, 'batch-state')).toBeVisible()
    await expect(tid(p, 'calls-fee-later')).toBeHidden()
    await tid(p, 'batch-more').locator('summary').click()
    await expect(tid(p, 'calls-fee-later')).toBeVisible()
    await expect(tid(p, 'calls-site-waits')).toBeVisible()
    if (process.env.E2E_DIR) await shot(p, `${process.env.E2E_DIR}/shots`, 'readable-site-batch')
    await tid(p, 'dapp-reject').click()

    // and Permit2's typed message: the allowance in WETH, its symbol from the chain
    const typed = {
      domain: { name: 'Permit2', chainId: SEPOLIA, verifyingContract: PERMIT2 },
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
      message: { details: { token: WETH, amount: '250000000000000000', expiration: '1900000000', nonce: '0' }, spender: BOB, sigDeadline: '1900000000' },
    }
    await p.evaluate(
      async ({ safe, json }) => {
        const { enqueue, typedMessage } = await import('/src/lib/dapp-ext.ts' as string)
        const site = { origin: 'https://dapp.example', chain: 11155111, safe, at: Date.now() }
        enqueue({ origin: site.origin, tabId: null }, site, { kind: 'message', method: 'eth_signTypedData_v4', ...typedMessage([safe, json], safe, 11155111) }).catch(() => {})
        location.hash = '#/dapp'
      },
      { safe, json: JSON.stringify(typed) },
    )
    // the spender by its ENS name, in the permit's summary with its short address, and where the
    // name comes from under it (#87, point 1)
    await expect(tid(p, 'permit').getByTestId('spender-name')).toHaveText('alice.eth', { timeout: 30_000 })
    await expect(tid(p, 'permit').locator(`[data-address="${BOB}"]`).first()).toHaveText('0x000000…00b0b0')
    await expect(tid(p, 'spender')).toHaveAttribute('data-source', 'ens')
    await expect(tid(p, 'spender')).toContainText('The spender’s ENS name is alice.eth, which whoever controls the address chooses.')
    // the registry's reading is in the fold under the permit's summary (#80)
    await expect(tid(p, 'typed-raw')).toHaveAttribute('data-read', 'yes', { timeout: 30_000 })
    await tid(p, 'typed-raw').locator('summary').click()
    const message = tid(p, 'readable').getByTestId('readable-message')
    await expect(message).toBeVisible()
    await expect(message.getByTestId('readable-intent')).toHaveText('Authorize spending of token', { timeout: 30_000 })
    // Permit2 by the contract's own name, never its owner's as the name (#80)
    await expect(message).toContainText('Permit2 at')
    await expect(message).not.toContainText('Uniswap: Permit2')
    await expect(message).toContainText('0.25 WETH', { timeout: 30_000 })
    // one date format on the screen (#78)
    await expect(message).toContainText('2030-03-17 17:46 UTC')
    await expect(message).toContainText('alice.eth')
    await tid(p, 'dapp-reject').click()
  })
})
